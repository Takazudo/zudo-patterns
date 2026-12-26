import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'flourishSize', label: 'Flourish Size', min: 0.6, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'loopTurns', label: 'Loops', min: 3, max: 9, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'writers', label: 'Writers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
];
const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Motifs shrink more slowly than the granularity grows and hardly below `smallest`
 * pixels, so they stay readable. The backing scale is taken out here, so the
 * oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  // At least seven tenths of the full size, so that the granularity still works on small pictures
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.7, smallest));
}

// ── Colours ─────────

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
  skins: string[];
  hairs: string[];
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const all = [bg, ...fgColors];
  // A palette without any contrast gets black or white as its second tone
  const flat = all.every((color) => contrastRatio(color, bg) < 1.4);
  const byLight = (flat ? [...all, contrastingColor(bg, ['#ffffff', '#111111'])] : all).sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  const warm = hasWarmth(fgColors) && !single;
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37'] : tones([0.98, 0.72, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette's colour closest to a hue, at a given brightness */
const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

/** The first colour that is easy to tell from `base`, by hue or by brightness */
function distinct(base: string, candidates: readonly string[], far = 105): string {
  const [r, g, b] = hexToRgb(base);
  const distance = (color: string) => {
    const [r2, g2, b2] = hexToRgb(color);
    return Math.hypot(r - r2, g - g2, b - b2);
  };
  return candidates.find((color) => distance(color) >= far) ?? contrastingColor(base, candidates);
}

// ── Drawing ─────────

/** Adds a smooth line through the points, closed or open. */
function traceSmooth(ctx: Ctx, points: readonly Dot[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[Math.max(0, Math.min(n - 1, i))]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** Points along a smooth line, with a width at each of them. */
function sampleLimb(points: readonly Dot[], widths: readonly number[], steps: number): [number, number, number][] {
  const at = <T,>(list: readonly T[], i: number) => list[Math.max(0, Math.min(list.length - 1, i))];
  const result: [number, number, number][] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [at(points, i - 1), at(points, i), at(points, i + 1), at(points, i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      result.push([spline(0), spline(1), mix(at(widths, i), at(widths, i + 1), t)]);
    }
  }
  const last = points.length - 1;
  result.push([points[last][0], points[last][1], at(widths, last)]);
  return result;
}

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.03,
  ) {}
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string | CanvasGradient, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: (ctx: Ctx) => void) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  /** Ornament inside an outline */
  clip(trace: (ctx: Ctx) => void, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}

/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}

/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}
const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

type Tone = (hue: number, level: number, plain?: number) => string;
/** Tints by hue and brightness. A palette with few hues takes `plain` as the brightness, so that parts still differ. */
function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

interface Desk {
  papers: readonly string[];
  inks: readonly string[];
  skins: readonly string[];
  white: string;
  line: string;
  gold: string;
  red: string;
  glass: string;
  pool: readonly string[];
  /** Points per loop */
  steps: number;
}

const WIDE = 3.02;
const HIGH = 1.5;
const LONG = 1.74;

// ── Nobody can read it ─────────

type Hand = (t: number, turns: number, high: number) => Dot;
const swell = (t: number, from: number, to: number) => Math.max(0, Math.min(1, (t - from) / (to - from)));
const ease = (t: number) => t * t * (3 - 2 * t);
/** Handwritings from (0, …) to the tip of the quill at (LONG, 0) */
const HANDS: readonly Hand[] = [
  // A spindle of loops
  (t, n, a) => {
    const [p, r] = [t * n * TAU, a * Math.sin(Math.PI * t) ** 0.7];
    return [LONG * t - Math.sin(p) * r * 0.62, Math.cos(p) * r - r * 0.1];
  },
  // Loops that lose their courage
  (t, n, a) => {
    const [p, r] = [t * n * TAU, a * (1.08 - t) * swell(1 - t, 0, 0.08)];
    return [LONG * t ** 0.8 + 0.2 * (1 - t) - Math.sin(p) * r * 0.7, -Math.cos(p) * r];
  },
  // A chain of eights
  (t, n, a) => {
    const p = t * Math.ceil(n / 2) * TAU;
    const r = a * Math.sin(Math.PI * t) ** 0.4;
    return [LONG * t - Math.sin(p * 2) * r * 0.62, Math.sin(p) * r];
  },
  // A snail first, then waves
  (t, n, a) => {
    if (t < 0.55) {
      const u = t / 0.55;
      const p = (1 - u) * (n * 0.55) * TAU + Math.PI / 2;
      const r = a * 1.05 * u;
      return [0.5 + Math.cos(p) * r, Math.sin(p) * r];
    }
    const u = (t - 0.55) / 0.45;
    return [mix(0.5, LONG, u) + Math.sin(u * TAU * 2) * 0.1 * (1 - u), Math.cos(u * TAU * 1.5) * a * 1.05 * (1 - u) ** 1.4];
  },
  // A flower
  (t, n, a) => {
    if (t < 0.72) {
      const u = t / 0.72;
      const p = u * TAU + Math.PI / 2;
      const petals = Math.max(4, n);
      const r = a * (0.72 + 0.42 * Math.cos(p * petals - (Math.PI / 2) * petals + Math.PI));
      return [0.62 + Math.cos(p) * r, Math.sin(p) * r];
    }
    const u = (t - 0.72) / 0.28;
    return [mix(0.62, LONG, ease(u)), mix(a * 0.3, 0, u) + Math.sin(u * Math.PI) * a * 0.75];
  },
  // Great ovals like a ball of wool
  (t, n, a) => {
    if (t < 0.74) {
      const p = (t / 0.74) * TAU * 4 + 1.2;
      const [x, y] = [Math.cos(p) * a * (0.8 + t * 0.5), Math.sin(p) * a * 0.62];
      const s = n * 0.08 + (t / 0.74) * 1.1;
      return [0.68 + x * Math.cos(s) - y * Math.sin(s), x * Math.sin(s) + y * Math.cos(s)];
    }
    const u = (t - 0.74) / 0.26;
    return [mix(0.86, LONG, u) - Math.sin(u * TAU) * 0.18, Math.cos(u * TAU) * a * 0.42 * (1 - u) + a * 0.36 * (1 - u)];
  },
  // Out, back below, and out again, with loops on the way
  (t, n, a) => {
    if (t < 0.6) {
      const u = t / 0.6;
      const [p, r] = [u * (n - 1) * TAU, a * 0.62 * Math.sin(Math.PI * u) ** 0.5];
      return [0.1 + 1.5 * u - Math.sin(p) * r * 0.6, -a * 0.3 - Math.cos(p) * r];
    }
    const u = (t - 0.6) / 0.4;
    return [u < 0.5 ? mix(1.6, 0.1, ease(u * 2)) : mix(0.1, LONG, ease(u * 2 - 1)), u < 0.5 ? mix(-a * 0.3, a * 0.72, ease(u * 2)) + Math.sin(u * TAU) * a * 0.16 : mix(a * 0.72, 0, u * 2 - 1) + Math.sin((u * 2 - 1) * Math.PI) * a * 0.3];
  },
  // Up and down hills, with a curl on each
  (t, n, a) => {
    const p = t * n * TAU;
    const r = a * (0.5 + 0.5 * Math.sin(t * Math.PI));
    return [LONG * t - Math.sin(p) * r * 0.5, (Math.sin(t * TAU * 1.5) * 0.5 - Math.cos(p) * 0.6) * r * Math.min(1, (1 - t) * 8)];
  },
];

/** Thick on the way down and thin on the way up */
function flourish(pen: Pen, desk: Desk, ink: string, hand: number, turns: number, high: number, thick: number, shaky = 0) {
  const { ctx, pixel } = pen;
  const n = turns * desk.steps;
  const at = (i: number): Dot => {
    const [x, y] = HANDS[hand](i / n, turns, high);
    return shaky ? [x + Math.sin((i / desk.steps) * 19) * shaky, y + Math.sin((i / desk.steps) * 31 + 1) * shaky] : [x, y];
  };
  ctx.strokeStyle = ink;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const smallest = 1.7 / pixel;
  let last = at(0);
  for (let i = 1; i <= n; i += 2) {
    const [middle, next] = [at(i), at(Math.min(n, i + 1))];
    const [dx, dy] = [next[0] - last[0], next[1] - last[1]];
    const down = Math.max(0, dy / (Math.hypot(dx, dy) || 1));
    ctx.lineWidth = Math.max(smallest, thick * (0.3 + 0.7 * down));
    ctx.beginPath();
    ctx.moveTo(...last);
    ctx.quadraticCurveTo(2 * middle[0] - (last[0] + next[0]) / 2, 2 * middle[1] - (last[1] + next[1]) / 2, ...next);
    ctx.stroke();
    last = next;
  }
}

function quill(pen: Pen, desk: Desk, x: number, y: number, size: number, tone: string, turn: number) {
  pen.at(x, y, size, (p) => {
    p.poly(desk.gold, [[0, 0], [0.05, -0.12], [-0.03, -0.13]], 0.02);
    p.blob(tone, [[0.02, -0.2], [0.16, -0.36], [0.2, -0.62], [0.1, -0.9], [-0.04, -0.74], [-0.07, -0.44]]);
    p.curve(desk.white, 0.024, [[0.01, -0.12], [0.05, -0.5], [0.08, -0.8]]);
    for (const h of [-0.36, -0.5, -0.64]) p.line(deep(p.look, tone, 0.3), 0.022, [0.05, h], [0.15, h - 0.08]);
  }, turn);
}

type Mind = 'proud' | 'busy' | 'happy' | 'wide';
/** One octopus around (0, 0); its writing arm ends at (-0.62, 0.02) */
function octopus(pen: Pen, desk: Desk, skin: string, mind: Mind, prop: number, feathers: readonly string[]) {
  const { look } = pen;
  const { white, line, gold, red, glass, pool } = desk;
  const pale = light(look, skin, 0.45);
  const shade = deep(look, skin, 0.16);
  const arm = (points: readonly Dot[], color = skin) => {
    pen.limb(color, points, points.map((_, i) => mix(0.088, 0.03, i / (points.length - 1))));
    // Suckers
    for (const p of points.slice(1, -1)) pen.disc(pale, p[0], p[1] + 0.025, 0.022);
  };
  arm([[0.12, 0.1], [0.36, 0.2], [0.52, 0.42], [0.42, 0.56], [0.32, 0.46]], shade);
  arm([[-0.12, 0.1], [-0.34, 0.26], [-0.46, 0.46], [-0.34, 0.56], [-0.26, 0.46]], shade);
  arm([[0.04, 0.12], [0.16, 0.36], [0.1, 0.56], [0.24, 0.62]], shade);
  arm([[-0.04, 0.12], [-0.12, 0.38], [-0.04, 0.58], [-0.16, 0.64]], shade);
  // The other arms have handwritings of their own
  arm([[0.14, 0.04], [0.4, 0.02], [0.54, -0.2], [0.6, -0.48]]);
  arm([[0.12, 0.08], [0.32, 0.34], [0.58, 0.28], [0.72, 0.16]]);
  if (prop === 0) {
    pen.box(glass, 0.62, -0.0, 0.24, 0.2, 0.04);
    pen.box(line, 0.65, 0.06, 0.18, 0.12, 0.03, 0);
    pen.box(gold, 0.66, -0.07, 0.16, 0.08, 0.02, 0.02);
  } else if (prop === 1) {
    pen.form(red, (c) => c.roundRect(0.64, -0.02, 0.2, 0.2, [0, 0, 0.07, 0.07]));
    pen.arc(red, 0.03, 0.86, 0.07, 0.055, -1.5, 1.5);
    pen.curve(pale, 0.026, [[0.7, -0.08], [0.76, -0.16], [0.7, -0.24]]);
  } else {
    pen.at(0.76, 0.08, 1, (p) => {
      p.box(white, -0.13, -0.16, 0.26, 0.3, 0.01, 0.022);
      for (const [i, y] of [-0.09, -0.01].entries()) p.line(pool[1], 0.026, [-0.08, y], [i ? 0.03 : 0.08, y]);
      p.ball(desk.red, 0.06, 0.07, 0.04, 0.04, 0, 0);
    }, 0.2);
  }
  // Head
  pen.blob(skin, [[0, -0.66], [0.26, -0.56], [0.36, -0.32], [0.26, -0.08], [0.2, 0.1], [0, 0.16], [-0.2, 0.1], [-0.26, -0.08], [-0.36, -0.32], [-0.26, -0.56]]);
  for (const [x, y, r] of [[0.18, -0.46, 0.045], [0.25, -0.34, 0.03], [-0.2, -0.48, 0.035]]) pen.disc(pale, x, y, r);
  arm([[-0.15, 0.1], [-0.36, 0.17], [-0.51, 0.02], [-0.57, -0.13]]);
  for (const s of [-1, 1]) {
    if (mind === 'happy') pen.arc(line, 0.034, s * 0.12 - 0.02, -0.18, 0.06, Math.PI + 0.1, TAU - 0.1);
    else if (mind === 'proud') pen.arc(line, 0.034, s * 0.12 - 0.02, -0.22, 0.06, 0.1, Math.PI - 0.1);
    else {
      pen.disc(white, s * 0.12 - 0.02, -0.2, 0.085, 0.09);
      pen.disc(line, s * 0.12 - (mind === 'busy' ? 0.05 : 0.02), mind === 'busy' ? -0.17 : -0.2, 0.044, 0.05);
    }
    pen.disc(lerpColor(skin, look.single ? look.ink : red, 0.4), s * 0.22 - 0.01, -0.08, 0.05, 0.034);
  }
  if (mind === 'wide') pen.disc(line, -0.02, -0.02, 0.035, 0.045);
  else pen.arc(line, 0.03, -0.02, -0.07, 0.07, 0.3, Math.PI - 0.3);
  if (mind === 'busy') for (const s of [-1, 1]) pen.stroke(line, 0.024, (c) => c.arc(s * 0.12 - 0.02, -0.2, 0.105, 0, TAU));
  quill(pen, desk, -0.62, 0.02, 0.78, feathers[0], 0.42);
  quill(pen, desk, 0.66, -0.46, 0.4, feathers[1], -0.3);
}

function crab(pen: Pen, desk: Desk, skin: string, feather: string) {
  const { white, line } = desk;
  const shade = deep(pen.look, skin, 0.2);
  for (const s of [-1, 1]) for (const [i, y] of [0.1, 0.2, 0.28].entries()) pen.line(shade, 0.045, [s * 0.24, y], [s * (0.42 - i * 0.03), y + 0.06], [s * (0.46 - i * 0.05), y + 0.24]);
  pen.limb(skin, [[-0.2, 0.06], [-0.42, 0.08], [-0.54, -0.06]], [0.05, 0.045, 0.05]);
  pen.limb(skin, [[0.2, 0.06], [0.42, 0.0], [0.42, -0.2]], [0.05, 0.045, 0.05]);
  quill(pen, desk, -0.62, 0.02, 0.78, feather, 0.42);
  for (const [x, y, turn] of [[-0.55, -0.12, -0.5], [0.42, -0.28, 0.2]] as const) pen.at(x, y, 1, (p) => p.form(skin, (c) => {
    c.arc(0, 0, 0.12, -1.1, Math.PI + 1.1);
    c.lineTo(0, 0.0);
    c.closePath();
  }), turn);
  for (const s of [-1, 1]) {
    pen.line(shade, 0.04, [s * 0.1, -0.08], [s * 0.12, -0.24]);
    pen.ball(white, s * 0.12, -0.28, 0.075);
    pen.disc(line, s * 0.12 - 0.02, -0.265, 0.038);
  }
  pen.blob(skin, [[0, -0.14], [0.26, -0.08], [0.36, 0.1], [0.2, 0.28], [-0.2, 0.28], [-0.36, 0.1], [-0.26, -0.08]]);
  pen.curve(line, 0.03, [[-0.1, 0.14], [-0.04, 0.1], [0.04, 0.15], [0.1, 0.1]]);
}

/** Blots that have become animals */
function blot(pen: Pen, desk: Desk, ink: string, what: number) {
  const { white } = desk;
  const eye = (x: number, y: number) => {
    pen.disc(white, x, y, 0.036);
    pen.disc(ink, x + 0.008, y, 0.017);
  };
  if (what === 0) {
    // A mouse with a tail of ink
    pen.curve(ink, 0.03, [[-0.14, 0.02], [-0.3, 0.05], [-0.34, -0.08], [-0.44, -0.06]]);
    pen.blob(ink, [[-0.18, 0.04], [-0.1, -0.12], [0.06, -0.12], [0.24, 0.03], [0.05, 0.08]], 0);
    pen.disc(ink, 0.03, -0.13, 0.055);
    eye(0.12, -0.03);
  } else if (what === 1) {
    pen.blob(ink, [[-0.12, 0], [0.04, -0.1], [0.22, 0], [0.04, 0.1]], 0);
    pen.facet(ink, [-0.08, 0], [-0.24, -0.1], [-0.24, 0.1]);
    eye(0.12, -0.02);
  } else if (what === 2) {
    pen.blob(ink, [[-0.2, -0.02], [0.02, -0.08], [0.1, -0.18], [0.22, -0.12], [0.16, 0.04], [0, 0.1]], 0);
    pen.facet(ink, [0.2, -0.15], [0.32, -0.1], [0.2, -0.08]);
    pen.facet(ink, [-0.04, -0.04], [-0.2, -0.26], [0.06, -0.08]);
    for (const x of [-0.02, 0.06]) pen.line(ink, 0.022, [x, 0.06], [x, 0.18]);
    eye(0.13, -0.1);
  } else if (what === 3) {
    // A spider with friendly legs
    for (const s of [-1, 1]) for (const a of [-0.5, 0, 0.5]) pen.line(ink, 0.024, [0, 0], polar(0.2, a, 0, 0).map((v, i) => (i ? v : v * s)) as [number, number]);
    pen.disc(ink, 0, 0, 0.12);
    for (const s of [-1, 1]) eye(s * 0.05, -0.02);
  } else {
    for (let i = 0; i < 9; i++) pen.disc(ink, ...polar(0.11 + (i % 3) * 0.025, (i / 9) * TAU), 0.045);
    pen.disc(ink, 0, 0, 0.13);
    for (const s of [-1, 1]) eye(s * 0.05, -0.02);
    pen.arc(white, 0.02, 0, 0.03, 0.04, 0.3, Math.PI - 0.3);
  }
}

/** It floats away, with a seal and with wings */
function contract(pen: Pen, desk: Desk) {
  const { white, red, line } = desk;
  const grey = lerpColor(white, line, 0.4);
  for (const s of [-1, 1]) for (const [i, r] of [0.3, 0.22, 0.14].entries()) pen.ball(light(pen.look, desk.glass, 0.5), s * (0.24 + r * 0.6), -0.14 + i * 0.09, r * 0.62, 0.062, s * -0.45, 0.02);
  pen.blob(white, [[-0.2, -0.3], [0.02, -0.27], [0.22, -0.3], [0.2, 0.0], [0.23, 0.28], [0, 0.25], [-0.22, 0.28], [-0.2, 0]]);
  for (const y of [-0.18, -0.09, 0]) pen.line(grey, 0.026, [-0.13, y], [y < -0.1 ? 0.13 : 0.08, y]);
  pen.stroke(desk.inks[0], 0.026, (c) => {
    for (let i = 0; i <= 16; i++) c.lineTo(-0.07 + Math.cos(i * 0.8) * (0.015 + i * 0.0034), 0.12 + Math.sin(i * 0.8) * (0.01 + i * 0.0026));
  });
  for (const s of [-1, 1]) pen.poly(deep(pen.look, red, 0.2), [[0.1, 0.14], [0.1 + s * 0.09, 0.32], [0.1, 0.28]], 0.018);
  pen.ball(red, 0.1, 0.15, 0.075, 0.075, 0, 0.02);
}

// scheme-mode: semantic — dark inks of the palette on pale papers, octopuses in its brighter colours
export const octopusInkSignatures: PatternGenerator = {
  name: 'octopus-ink-signatures',
  displayName: 'Octopus Ink Signatures',
  description:
    'The octopus signs for everybody and nobody can read it: each arm has its own handwriting, a crab copies it badly, a contract flies away, blots become mice and fish, and one flourish has become a flower with a fish in it.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const flourishSize = getParam(options, paramDefs, 'flourishSize');
    const loopTurns = Math.round(getParam(options, paramDefs, 'loopTurns'));
    const writers = getParam(options, paramDefs, 'writers');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const tone = toneOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.232, 44);
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const place = forkPlaces(rand);
    const handDeck = deckOf(rand, HANDS.length);

    const base = lerpColor(tone(44, night ? 0.34 : 0.88, night ? 0.3 : 0.9), bg, 0.4);
    const sheet = (hue: number) => (night ? lerpColor(tone(hue, 0.42, 0.42), base, 0.45) : lerpColor(tone(hue, 0.9, 0.94), pale, 0.4));
    const papers = [sheet(200), sheet(335), sheet(45), sheet(150)];
    const far = (color: string) => distinct(papers[0], [color, night ? pale : ink], night ? 120 : 110);
    const desk: Desk = {
      papers,
      inks: ([[222, 0.2, 0.1], [6, 0.48, 0.36], [285, 0.36, 0.22], [160, 0.38, 0.3]] as const).map(([hue, level, plain]) => far(tone(hue, night ? 0.92 - level * 0.4 : level, night ? 1 - plain * 0.6 : plain))),
      skins: [tone(6, 0.6, 0.56), tone(290, 0.56, 0.44), tone(45, 0.74, 0.78), tone(190, 0.6, 0.62), tone(335, 0.7, 0.7)],
      white: pale,
      line: toned(look, ink, 0.05),
      gold: tone(45, 0.72, 0.8),
      red: tone(6, 0.52, 0.42),
      glass: tone(200, 0.8, 0.84),
      pool: [tone(6, 0.56, 0.5), tone(214, 0.46, 0.38), tone(45, 0.76, 0.84), tone(150, 0.5, 0.5), tone(300, 0.58, 0.6)],
      steps: unit > 90 ? 44 : unit > 50 ? 22 : 14,
    };
    const { pool, inks, skins } = desk;
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, options.width, options.height);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.026);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    const start = Math.floor(first * 80);
    const spots = repeats(offY, HIGH, hy, HIGH).flatMap((row) => {
      const shift = offX + wrap(row * 2, 5) * WIDE * 0.2;
      return repeats(shift, WIDE, hx, WIDE).map((col) => ({ row, col, x: shift + col * WIDE, y: offY + row * HIGH, n: col * 3 + row * 7 + start }));
    }).filter(({ x, y }) => see(x, y, 2));

    // Sheets of paper lie everywhere
    for (const { row, col, x, y, n } of spots) {
      const own = rolls(place(row, col), 5);
      const paper = papers[wrap(n, 4)];
      pen.at(x - 0.62 + own[0] * 0.2, y, 1, (p) => {
        p.box(withAlpha(toned(look, ink, 0.02), 0.12), -1.02, -0.58, 2.1, 1.24, 0.03, 0);
        p.box(paper, -1.06, -0.62, 2.1, 1.24, 0.03, 0);
        p.ctx.setLineDash([0.05, 0.07]);
        p.line(deep(look, paper, 0.24), 0.022, [-0.94, 0.46], [0.92, 0.46]);
        p.ctx.setLineDash([]);
      }, (own[1] - 0.5) * 0.24);
    }
    const writings = spots.map((spot) => {
      const { row, col, n } = spot;
      const own = rolls(place(row, col, 1), 6);
      return { ...spot, own, at: spot.x + 0.8, tint: inks[wrap(n, 4)], other: inks[wrap(n + 1, 4)], isCrab: wrap(col + row * 3 + start, 6) === 2, writes: own[0] < writers };
    });
    for (const { x, y, n, at, tint, other, isCrab, writes } of writings) {
      const hand = dealt(handDeck, n);
      const high = 0.5 * flourishSize;
      // From the left to the quill of the writer at (0.8, 0)
      pen.at(x + 0.18 - LONG, y, 1, (p) => {
        flourish(p, desk, tint, isCrab ? 0 : hand, loopTurns, high * (isCrab ? 0.8 : 1), 0.082 * (0.7 + flourishSize * 0.3), isCrab ? 0.04 : 0);
        if (hand === 4 && !isCrab) {
          // There is a fish in the flower
          const scale = pool[wrap(n, 5)];
          p.at(0.62, 0, 0.6 + flourishSize * 0.4, (q) => {
            q.poly(scale, [[-0.09, 0], [-0.24, -0.11], [-0.24, 0.11]], 0.022);
            q.ball(scale, 0.02, 0, 0.17, 0.11, 0, 0.022);
            q.disc(pale, 0.1, -0.02, 0.032);
            q.disc(desk.line, 0.105, -0.02, 0.016);
          });
        }
      });
      if (writes && !isCrab) pen.at(at + 0.66, y - 0.46, 0.3, (p) => p.at(LONG, 0, 1, (q) => flourish(q, desk, other, dealt(handDeck, n + 3) % 4, Math.max(3, loopTurns - 2), high, 0.12), 0, true));
    }
    for (const { row, col, x, y, n, own, at, tint, other, isCrab, writes } of writings) {
      if (writes) {
        pen.at(at, y, 1, (p) => {
          if (isCrab) crab(p, desk, pool[0], pool[wrap(n, 3) + 1]);
          else octopus(p, desk, skins[wrap(n + row, 5)], (['busy', 'proud', 'happy', 'wide'] as const)[wrap(n, 4)], wrap(n, 3), [pool[wrap(n + 1, 5)], pool[wrap(n + 3, 5)]]);
        });
      } else {
        // The pen lies about, and the ink has run
        quill(pen, desk, at - 0.62, y + 0.02, 0.78, pool[wrap(n + 1, 5)], 1.2);
        for (const [dx, dy, r] of [[0.1, 0.1, 0.2], [0.3, 0.02, 0.12], [-0.12, 0.2, 0.1], [0.26, 0.24, 0.09]]) pen.disc(tint, at + dx, y + dy, r);
      }
      pen.at(x - 1.36 + own[1] * 0.3, y + 0.62, 0.86, (p) => blot(p, desk, other, wrap(n, 5)), 0, own[2] < 0.5);
      if (wrap(col + row * 2 + start, 4) === 1) pen.at(at - 1.0, y - 0.6, 0.8, (p) => contract(p, desk), 0.24);
    }
    ctx.restore();
  },
};
