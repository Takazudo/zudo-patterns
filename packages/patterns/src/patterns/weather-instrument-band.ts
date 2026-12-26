import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dialSize', label: 'Dial Size', min: 0.85, max: 1.12, step: 0.03, defaultValue: 1 },
  { type: 'slider', key: 'instrumentKinds', label: 'Instrument Kinds', min: 4, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'weather', label: 'Weather', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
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
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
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
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string, more: number) => {
      ctx.fillStyle = fill;
      ctx.beginPath();
      spots.forEach(([x, y, w], i) => ctx.lineTo(x + Math.sin(heading[i]) * (w + more), y - Math.cos(heading[i]) * (w + more)));
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1 + more, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * (w + more), y + Math.cos(heading[i]) * (w + more));
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0 + more, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
      ctx.fill();
    };
    if (rim > 0) paint(deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
    paint(color, 0);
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

// ── The plane ─────────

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

/** Corners of a star, or of a cog with a high `inner` */
const starDots = (x: number, y: number, r: number, inner = 0.45, points = 5, turn = -Math.PI / 2): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, turn + (i * Math.PI) / points, x, y));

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

/** The things that most scenes need, in colours of the palette that differ from each other */
interface Paints {
  look: Look;
  white: string;
  line: string;
  red: string;
  blue: string;
  green: string;
  gold: string;
  pink: string;
  wood: string;
  /** Strong colours in turn, at least five */
  pool: readonly string[];
}

function paintsOf(look: Look): Paints {
  const { ink, pale, single, brights } = look;
  const flat = fewHues(look);
  const at = (hue: number, level: number, alone: number) => (single ? lerpColor(ink, pale, alone) : near(look, hue, flat ? alone : level));
  const pool = Array.from({ length: Math.max(6, brights.length) }, (_, i) => toned(look, brights[i % brights.length], [0.5, 0.68, 0.36, 0.6, 0.78, 0.44][i % 6]));
  return {
    look,
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.45),
    line: lerpColor(ink, single ? ink : near(look, 230, 0.2), 0.25),
    red: at(4, 0.44, 0.4),
    blue: at(215, 0.4, 0.3),
    green: at(140, 0.46, 0.52),
    gold: at(44, 0.7, 0.74),
    pink: at(350, 0.72, 0.82),
    wood: at(28, 0.42, 0.46),
    pool,
  };
}

// ── A player is about 1.9 tall, its feet are at y = 0.9 ─────────────────

const WIDE = 1.66;
const HIGH = 2.1;
const DOWN = 0.94;

interface Set {
  look: Look;
  p: Paints;
  brass: string;
  rim: string;
  dial: string;
  mark: string;
  hot: string;
  cold: string;
  glass: string;
  color: string;
  limb: string;
}
type Song = 'gay' | 'sad' | 'high' | 'dizzy' | 'tipsy' | 'calm';

function face(pen: Pen, { mark, hot }: Set, x: number, y: number, r: number, song: Song, nose = true) {
  pen.at(x, y, r, (f) => {
    for (const s of [-1, 1]) {
      f.disc(withAlpha(hot, 0.45), s * 0.66, 0.24, 0.2, 0.14);
      if (song === 'gay' || song === 'high') f.arc(mark, 0.13, s * 0.4, -0.06, 0.18, Math.PI * 1.08, Math.PI * 1.92);
      else if (song === 'calm' || song === 'tipsy') f.arc(mark, 0.12, s * 0.4, -0.16, 0.17, Math.PI * 0.1, Math.PI * 0.9);
      else if (song === 'dizzy') {
        f.curve(mark, 0.075, Array.from({ length: 12 }, (_, i) => polar(0.02 + i * 0.019, i * 1.05, s * 0.42, -0.1)));
      } else {
        f.disc(mark, s * 0.38, -0.06, 0.1, 0.14);
        f.line(mark, 0.09, [s * 0.62, -0.26], [s * 0.26, -0.42]);
      }
    }
    if (nose) f.ball(hot, 0, 0.1, 0.12);
    if (song === 'gay') f.form(mark, (c) => {
      c.moveTo(-0.34, 0.34);
      c.quadraticCurveTo(0, 0.42, 0.34, 0.34);
      c.quadraticCurveTo(0.26, 0.76, 0, 0.76);
      c.quadraticCurveTo(-0.26, 0.76, -0.34, 0.34);
    });
    else if (song === 'high') f.disc(mark, 0, 0.56, 0.2, 0.28);
    else if (song === 'sad') f.arc(mark, 0.11, 0, 0.82, 0.3, Math.PI * 1.15, Math.PI * 1.85);
    else if (song === 'dizzy') f.curve(mark, 0.1, [[-0.36, 0.52], [-0.18, 0.42], [0, 0.54], [0.18, 0.42], [0.36, 0.52]]);
    else f.arc(mark, 0.11, 0, 0.28, 0.3, Math.PI * 0.15, Math.PI * 0.85);
  });
}

/** Two legs with boots, two arms with small hands */
function limbs(pen: Pen, s: Set, from: Dot, wide: number, feet: readonly [Dot, Dot], hands: readonly [Dot, Dot], shoulder: Dot) {
  for (const i of [0, 1]) {
    const side = i ? 1 : -1;
    const hip: Dot = [from[0] + side * wide, from[1]];
    const knee: Dot = [(hip[0] + feet[i][0]) / 2 + side * 0.06, (hip[1] + feet[i][1]) / 2];
    pen.limb(s.limb, [hip, knee, feet[i]], [0.05, 0.045, 0.045]);
    pen.blob(s.color, [[feet[i][0] - 0.09, feet[i][1] - 0.08], [feet[i][0] + 0.09, feet[i][1] - 0.08], [feet[i][0] + (side > 0 ? 0.2 : 0.11), feet[i][1] + 0.05], [feet[i][0] - (side < 0 ? 0.2 : 0.11), feet[i][1] + 0.05]]);
    const root: Dot = [side * shoulder[0], shoulder[1]];
    const mid: Dot = [(root[0] + hands[i][0]) / 2 + side * 0.1, (root[1] + hands[i][1]) / 2 + 0.06];
    pen.limb(s.limb, [root, mid, hands[i]], [0.045, 0.042, 0.042]);
    pen.ball(s.limb, ...hands[i], 0.078);
  }
}

function scale(pen: Pen, s: Set, x: number, y: number, r: number, a0: number, a1: number, count: number) {
  pen.arc(s.cold, r * 0.13, x, y, r * 0.87, a0, mix(a0, a1, 0.4));
  pen.arc(s.hot, r * 0.13, x, y, r * 0.87, mix(a0, a1, 0.66), a1);
  for (let i = 0; i <= count; i++) {
    const a = mix(a0, a1, i / count);
    pen.line(s.mark, r * (i % 4 ? 0.035 : 0.07), polar(r * 0.93, a, x, y), polar(r * (i % 4 ? 0.78 : 0.66), a, x, y));
  }
}

function needle(pen: Pen, s: Set, x: number, y: number, r: number, a: number) {
  const side = polar(r * 0.075, a + Math.PI / 2);
  pen.poly(s.hot, [polar(r, a, x, y), [x + side[0], y + side[1]], polar(r * 0.26, a + Math.PI, x, y), [x - side[0], y - side[1]]]);
}

function dialOf(pen: Pen, s: Set, x: number, y: number, r: number) {
  pen.ball(s.rim, x, y, r);
  pen.ball(s.brass, x, y, r * 0.95);
  pen.ball(s.dial, x, y, r * 0.8);
}

const horn = (pen: Pen, s: Set) => {
  // The mouthpiece is at 0, the bell looks to the right
  pen.box(s.brass, 0, -0.035, 0.36, 0.07, 0.03);
  pen.arc(s.rim, 0.05, 0.2, 0.08, 0.075, 0, TAU);
  for (let i = 0; i < 3; i++) pen.box(s.color, 0.12 + i * 0.07, -0.12, 0.045, 0.1, 0.01);
  pen.poly(s.brass, [[0.34, -0.04], [0.46, -0.08], [0.6, -0.22], [0.6, 0.22], [0.46, 0.08], [0.34, 0.04]]);
  pen.ball(s.rim, 0.6, 0, 0.055, 0.22);
};
const rattle = (pen: Pen, s: Set, up = 1) => {
  pen.line(s.rim, 0.05, [0, 0.08], [0, -0.16 * up]);
  pen.ball(s.color, 0, -0.27 * up, 0.13, 0.16);
  pen.arc(s.dial, 0.03, 0, -0.27 * up, 0.12, 0.3, Math.PI - 0.3);
};
const drumstick = (pen: Pen, s: Set) => {
  pen.line(s.mark, 0.075, [0, 0.05], [0.02, -0.34]);
  pen.line(s.dial, 0.045, [0, 0.05], [0.02, -0.34]);
  pen.ball(s.dial, 0.02, -0.36, 0.055);
};

function drawPlayer(pen: Pen, s: Set, kind: number, spin: number) {
  const { brass, rim, dial, mark, hot, cold, glass, color, p } = s;
  if (kind === 0) {
    // The barometer has sunk into its own puddle
    pen.disc(cold, 0, 0.88, 0.76, 0.16);
    for (const [x, y, r] of [[-0.3, 0.84, 0.2], [0.34, 0.9, 0.16]]) pen.arc(dial, 0.03, x, y, r, 0.3, 2.2);
    pen.limb(s.limb, [[-0.42, 0.1], [-0.68, 0.36], [-0.5, 0.58]], [0.045, 0.042, 0.042]);
    pen.limb(s.limb, [[0.42, 0.1], [0.7, 0.36], [0.5, 0.58]], [0.045, 0.042, 0.042]);
    pen.arc(rim, 0.07, 0, -0.62, 0.11, 0, TAU);
    dialOf(pen, s, 0, 0.06, 0.62);
    scale(pen, s, 0, 0.06, 0.5, Math.PI * 0.82, Math.PI * 2.18, 16);
    needle(pen, s, 0, 0.09, 0.42, Math.PI * 0.86);
    face(pen, s, 0, 0.08, 0.3, 'sad');
    for (const side of [-1, 1]) {
      pen.form(cold, drop(side * 0.2, 0.34, 0.085));
      pen.ball(s.limb, side * 0.5, 0.58, 0.078);
    }
    // A handkerchief
    pen.poly(color, [[0.44, 0.52], [0.72, 0.46], [0.76, 0.74], [0.5, 0.78]]);
    pen.disc(dial, 0.6, 0.62, 0.05);
  } else if (kind === 1) {
    // Round and round
    limbs(pen, s, [0, 0.42], 0.13, [[-0.2, DOWN - 0.06], [0.2, DOWN - 0.06]], [[-0.6, -0.02], [0.6, 0.2]], [0.22, 0.2]);
    pen.poly(rim, [[-0.07, -0.6], [0.07, -0.6], [0.1, 0], [-0.1, 0]]);
    pen.blob(brass, [[0, -0.2], [0.34, 0], [0.34, 0.34], [0, 0.54], [-0.34, 0.34], [-0.34, 0]]);
    pen.ball(dial, 0, 0.16, 0.28);
    face(pen, s, 0, 0.14, 0.24, 'dizzy');
    for (const r of [0.78, 0.68]) for (const a of [0.12, Math.PI + 0.12]) pen.curve(withAlpha(mark, 0.6), 0.028, Array.from({ length: 7 }, (_, i): Dot => [Math.cos(a + i * 0.13) * r, -0.62 + Math.sin(a + i * 0.13) * r * 0.36]));
    const arms = [0, 1, 2, 3].map((i) => spin + (i * TAU) / 4 + 0.35).sort((a, b) => Math.sin(a) - Math.sin(b));
    arms.forEach((a, i) => {
      const [x, y] = [Math.cos(a) * 0.58, -0.62 + Math.sin(a) * 0.2];
      pen.line(mark, 0.085, [0, -0.62], [x, y]);
      pen.line(brass, 0.05, [0, -0.62], [x, y]);
      pen.at(x, y, 0.2, (c) => {
        c.form(i % 2 ? color : hot, (k) => {
          k.arc(0, 0, 1, -Math.PI / 2, Math.PI / 2);
          k.closePath();
        });
        c.ball(deep(s.look, i % 2 ? color : hot, 0.4), 0, 0, 0.32, 1);
      }, 0, Math.sin(a) > 0);
    });
    pen.ball(rim, 0, -0.64, 0.12);
  } else if (kind === 2) {
    // The gauge has had a drop too much
    limbs(pen, s, [0, 0.56], 0.13, [[-0.24, DOWN - 0.06], [0.16, DOWN - 0.06]], [[-0.56, 0.32], [0.44, -0.6]], [0.24, 0.05]);
    pen.box(glass, -0.27, -0.56, 0.54, 1.16, 0.1);
    pen.form(cold, (c) => {
      c.moveTo(-0.25, -0.24);
      c.quadraticCurveTo(-0.12, -0.34, 0, -0.24);
      c.quadraticCurveTo(0.12, -0.14, 0.25, -0.24);
      c.lineTo(0.25, 0.5);
      c.quadraticCurveTo(0.25, 0.58, 0.17, 0.58);
      c.lineTo(-0.17, 0.58);
      c.quadraticCurveTo(-0.25, 0.58, -0.25, 0.5);
      c.closePath();
    });
    for (let i = 0; i < 9; i++) pen.line(mark, i % 2 ? 0.022 : 0.034, [0.26, -0.46 + i * 0.115], [i % 2 ? 0.17 : 0.1, -0.46 + i * 0.115]);
    pen.ball(dial, -0.03, 0.06, 0.24);
    face(pen, s, -0.03, 0.05, 0.22, 'tipsy');
    pen.poly(brass, [[-0.44, -0.8], [0.44, -0.8], [0.29, -0.54], [-0.29, -0.54]]);
    pen.ball(rim, 0, -0.8, 0.44, 0.07);
    pen.box(brass, -0.31, 0.52, 0.62, 0.14, 0.04);
    // Cheers
    pen.at(0.46, -0.66, 1, (g) => {
      g.poly(glass, [[-0.15, -0.24], [0.17, -0.24], [0.12, 0.08], [-0.1, 0.08]]);
      g.facet(cold, [-0.13, -0.12], [0.145, -0.12], [0.11, 0.07], [-0.09, 0.07]);
      g.form(cold, drop(0.02, -0.42, 0.075));
    }, 0.3);
    for (const [x, y, r] of [[-0.42, -0.24, 0.055], [-0.52, -0.42, 0.08]]) pen.ball(glass, x, y, r);
  } else if (kind === 3) {
    // The high note was too high
    limbs(pen, s, [0, 0.7], 0.12, [[-0.24, DOWN - 0.05], [0.24, DOWN - 0.05]], [[-0.5, -0.36], [0.5, -0.36]], [0.2, 0.02]);
    pen.box(brass, -0.25, -0.62, 0.5, 1.1, 0.22);
    for (let i = 0; i < 9; i++) for (const side of [-1, 1]) pen.line(mark, i % 3 ? 0.022 : 0.036, [side * 0.22, -0.46 + i * 0.09], [side * (i % 3 ? 0.15 : 0.11), -0.46 + i * 0.09]);
    pen.box(dial, -0.09, -0.66, 0.18, 1.0, 0.09);
    pen.box(hot, -0.055, -0.72, 0.11, 1.1, 0.05);
    pen.poly(hot, starDots(0, -0.76, 0.27, 0.5, 9));
    pen.poly(p.gold, starDots(0, -0.76, 0.14, 0.5, 9));
    for (const [x, y] of [[-0.32, -0.94], [0.34, -0.9], [-0.42, -0.68], [0.44, -0.66]]) pen.form(hot, drop(x, y, 0.06));
    pen.ball(hot, 0, 0.46, 0.36);
    pen.ball(dial, 0, 0.47, 0.28);
    face(pen, s, 0, 0.42, 0.25, 'high');
  } else if (kind === 4) {
    // The vane conducts, as he always points somewhere
    limbs(pen, s, [0, 0.42], 0.12, [[-0.2, DOWN - 0.06], [0.24, DOWN - 0.06]], [[-0.6, -0.1], [0.56, -0.2]], [0.22, 0.18]);
    pen.line(mark, 0.05, [0.56, -0.2], [0.76, -0.5]);
    pen.line(dial, 0.026, [0.56, -0.2], [0.76, -0.5]);
    pen.box(rim, -0.05, -0.5, 0.1, 0.5, 0.02);
    pen.box(brass, -0.66, -0.44, 1.2, 0.075, 0.02);
    pen.poly(hot, [[0.52, -0.55], [0.8, -0.4], [0.52, -0.25]]);
    pen.poly(hot, [[-0.8, -0.56], [-0.58, -0.5], [-0.58, -0.3], [-0.8, -0.24], [-0.7, -0.4]]);
    // A cock of tin
    pen.blob(color, [[-0.34, -0.96], [-0.2, -0.78], [0, -0.74], [0.12, -0.96], [0.26, -0.98], [0.32, -0.82], [0.2, -0.56], [0, -0.46], [-0.2, -0.54]]);
    pen.blob(hot, [[0.1, -0.96], [0.12, -1.08], [0.19, -1.0], [0.26, -1.08], [0.3, -0.94], [0.2, -0.92]]);
    pen.poly(p.gold, [[0.3, -0.9], [0.44, -0.84], [0.3, -0.8]]);
    pen.disc(mark, 0.22, -0.88, 0.032);
    pen.arc(mark, 0.035, 0, -0.7, 0.12, 0.2, 2.6);
    pen.ball(brass, 0, 0.18, 0.36);
    pen.ball(dial, 0, 0.2, 0.28);
    face(pen, s, 0, 0.18, 0.25, 'gay');
    pen.poly(mark, [[0, 0.52], [-0.17, 0.44], [-0.17, 0.62]]);
    pen.poly(mark, [[0, 0.52], [0.17, 0.44], [0.17, 0.62]]);
  } else if (kind === 5) {
    // The weather house: one comes out for rain, one for sun
    limbs(pen, s, [0, 0.62], 0.24, [[-0.28, DOWN - 0.05], [0.28, DOWN - 0.05]], [[-0.66, 0.3], [0.66, 0.3]], [0.42, 0.18]);
    const wood = distinct(color, [p.wood, brass], 60);
    pen.box(wood, -0.46, -0.32, 0.92, 0.98, 0.03);
    for (const side of [-1, 1]) {
      pen.form(deep(s.look, wood, 0.7), (c) => {
        c.moveTo(side * 0.24 - 0.16, 0.62);
        c.lineTo(side * 0.24 - 0.16, 0.34);
        c.arc(side * 0.24, 0.34, 0.16, Math.PI, 0);
        c.lineTo(side * 0.24 + 0.16, 0.62);
        c.closePath();
      });
      const paint = side < 0 ? cold : p.gold;
      pen.poly(paint, [[side * 0.24, 0.36], [side * 0.24 + 0.12, 0.64], [side * 0.24 - 0.12, 0.64]]);
      pen.ball(dial, side * 0.24, 0.35, 0.07);
      if (side < 0) pen.form(hot, (c) => {
        c.arc(-0.24, 0.3, 0.15, Math.PI, 0);
        c.closePath();
      });
      else pen.ball(hot, 0.24, 0.29, 0.1, 0.035);
    }
    pen.ball(dial, 0, -0.14, 0.31);
    face(pen, s, 0, -0.15, 0.27, 'gay');
    pen.poly(color, [[0, -0.92], [0.7, -0.3], [0.58, -0.2], [0, -0.7], [-0.58, -0.2], [-0.7, -0.3]]);
    pen.box(hot, 0.3, -0.86, 0.14, 0.28, 0.02);
    for (const side of [-1, 1]) pen.at(side * 0.66, 0.28, 1, (r) => rattle(r, s));
  } else if (kind === 6) {
    // The drum with the week's curve is its own drum
    limbs(pen, s, [0, 0.56], 0.26, [[-0.32, DOWN - 0.05], [0.32, DOWN - 0.05]], [[-0.62, -0.5], [0.58, -0.62]], [0.46, 0.08]);
    pen.box(brass, -0.5, -0.36, 1, 0.98, 0.08);
    pen.box(dial, -0.48, -0.24, 0.96, 0.74, 0.02);
    pen.clip((c) => c.rect(-0.47, -0.23, 0.94, 0.72), () => {
      for (let i = 1; i < 6; i++) pen.line(withAlpha(cold, 0.5), 0.018, [-0.5, -0.24 + i * 0.125], [0.5, -0.24 + i * 0.125]);
      for (let i = 1; i < 8; i++) pen.line(withAlpha(cold, 0.5), 0.018, [-0.48 + i * 0.12, -0.24], [-0.48 + i * 0.12, 0.5]);
      pen.line(hot, 0.045, [-0.5, -0.1], [-0.38, -0.16], [-0.3, 0.38], [-0.18, 0.42], [0.18, 0.42], [0.28, 0.3], [0.36, -0.14], [0.5, -0.06]);
    });
    face(pen, s, 0, 0.08, 0.27, 'gay');
    pen.ball(rim, 0, -0.38, 0.52, 0.15);
    pen.ball(light(s.look, brass, 0.6), 0, -0.39, 0.44, 0.105);
    pen.at(-0.62, -0.5, 1, (d) => drumstick(d, s), 1.0);
    pen.at(0.58, -0.62, 1, (d) => drumstick(d, s), -1.1);
    for (const a of [-2.2, -1.57, -0.94]) pen.line(mark, 0.03, polar(0.34, a, 0, -0.44), polar(0.46, a, 0, -0.44));
  } else if (kind === 7) {
    // A glass ball for the sun, and dark glasses
    limbs(pen, s, [0, 0.62], 0.2, [[-0.28, DOWN - 0.05], [0.28, DOWN - 0.05]], [[-0.64, -0.3], [0.7, 0.1]], [0.48, 0.12]);
    pen.arc(mark, 0.15, 0, 0.02, 0.55, 0.05, Math.PI - 0.05);
    pen.arc(brass, 0.11, 0, 0.02, 0.55, 0.05, Math.PI - 0.05);
    for (let i = 0; i < 9; i++) pen.line(mark, 0.026, polar(0.52, 0.3 + i * 0.318, 0, 0.02), polar(0.59, 0.3 + i * 0.318, 0, 0.02));
    pen.box(rim, -0.28, 0.52, 0.56, 0.14, 0.04);
    pen.ball(glass, 0, -0.02, 0.48);
    pen.disc(withAlpha(dial, 0.8), -0.2, -0.28, 0.12, 0.07);
    face(pen, s, 0, 0.02, 0.32, 'gay', false);
    for (const side of [-1, 1]) pen.box(mark, side * 0.17 - 0.14, -0.14, 0.28, 0.19, 0.07);
    pen.line(mark, 0.04, [-0.42, -0.1], [0.42, -0.1]);
    for (const side of [-1, 1]) pen.line(dial, 0.03, [side * 0.17 - 0.06, -0.02], [side * 0.17 + 0.02, -0.1]);
    // Its own small sun on a stick
    pen.at(-0.64, -0.36, 1, (r) => {
      r.poly(p.gold, starDots(0, -0.24, 0.24, 0.62, 10));
      r.ball(hot, 0, -0.24, 0.11);
      r.line(rim, 0.05, [0, 0.12], [0, -0.02]);
    });
    pen.at(0.7, 0.08, 1, (r) => rattle(r, s));
  } else if (kind === 8) {
    // The storm glass, crystals up to the chin
    limbs(pen, s, [0, 0.6], 0.18, [[-0.24, DOWN - 0.05], [0.24, DOWN - 0.05]], [[-0.3, 0.42], [0.42, 0.34]], [0.34, 0.06]);
    const bottle: Dot[] = [[0, -0.66], [0.13, -0.6], [0.16, -0.42], [0.36, -0.1], [0.4, 0.34], [0.26, 0.62], [-0.26, 0.62], [-0.4, 0.34], [-0.36, -0.1], [-0.16, -0.42], [-0.13, -0.6]];
    pen.blob(glass, bottle);
    pen.clip((c) => traceSmooth(c, bottle), () => {
      pen.flat(light(s.look, cold, 0.3), -0.5, -0.14, 1, 1);
      for (let i = 0; i < 6; i++) pen.at(-0.34 + i * 0.136, 0.66, 0.28 + (i % 2) * 0.1, (f) => {
        f.line(dial, 0.12, [0, 0], [0, -1]);
        for (let k = 1; k < 4; k++) f.line(dial, 0.09, [-0.3 + k * 0.06, -0.24 * k - 0.16], [0, -0.24 * k], [0.3 - k * 0.06, -0.24 * k - 0.16]);
      }, (i - 2.5) * 0.12);
    });
    pen.ball(dial, 0, 0.08, 0.27);
    face(pen, s, 0, 0.07, 0.24, 'calm');
    pen.box(p.wood, -0.13, -0.84, 0.26, 0.22, 0.04);
    pen.box(brass, -0.4, 0.55, 0.8, 0.12, 0.04);
    // A squeeze box
    pen.at(0.06, 0.42, 1, (a) => {
      for (let i = 0; i < 6; i++) a.poly(i % 2 ? color : dial, [[-0.27 + i * 0.09, -0.12], [-0.18 + i * 0.09, -0.12 - (i % 2) * 0.03], [-0.18 + i * 0.09, 0.14 + (i % 2) * 0.03], [-0.27 + i * 0.09, 0.14]]);
      a.box(hot, -0.44, -0.15, 0.17, 0.32, 0.03);
      a.box(hot, 0.27, -0.15, 0.17, 0.32, 0.03);
    });
    pen.ball(s.limb, -0.36, 0.44, 0.07);
    pen.ball(s.limb, 0.44, 0.44, 0.07);
  } else if (kind === 9) {
    // The windsock is all lungs
    limbs(pen, s, [-0.18, 0.42], 0.1, [[-0.36, DOWN - 0.06], [0.04, DOWN - 0.06]], [[-0.62, 0.36], [0.24, 0.28]], [0.2, 0.2]);
    pen.box(rim, -0.23, -0.72, 0.09, 1.2, 0.03);
    const shape: Dot[] = [[-0.34, -0.8], [0.1, -0.84], [0.5, -0.74], [0.78, -0.62], [0.8, -0.44], [0.44, -0.34], [0.08, -0.22], [-0.34, -0.16]];
    pen.blob(dial, shape, 0);
    pen.clip((c) => traceSmooth(c, shape), () => {
      for (let i = 0; i < 4; i++) pen.flat(hot, -0.12 + i * 0.28, -1, 0.14, 1);
    });
    pen.ctx.save();
    pen.stroke(mark, pen.rim, (c) => traceSmooth(c, shape));
    pen.ctx.restore();
    pen.ball(brass, -0.32, -0.48, 0.13, 0.34);
    pen.ball(deep(s.look, brass, 0.7), -0.33, -0.48, 0.07, 0.27);
    pen.ball(brass, -0.18, 0.2, 0.34);
    pen.ball(dial, -0.18, 0.21, 0.27);
    face(pen, s, -0.18, 0.18, 0.24, 'calm');
    pen.at(-0.04, 0.3, 0.92, (h) => horn(h, s), -0.1);
    pen.ball(s.limb, 0.18, 0.36, 0.07);
    for (const y of [-0.68, -0.48, -0.28]) pen.line(cold, 0.035, [-0.8, y], [-0.54, y]);
  } else if (kind === 10) {
    // The balloon goes up with the tune
    pen.blob(color, [[0, -0.96], [0.42, -0.78], [0.52, -0.38], [0.28, -0.02], [0, 0.1], [-0.28, -0.02], [-0.52, -0.38], [-0.42, -0.78]]);
    pen.poly(color, [[0, 0.08], [0.08, 0.18], [-0.08, 0.18]]);
    pen.disc(withAlpha(dial, 0.7), -0.26, -0.74, 0.1, 0.06);
    pen.ball(dial, 0, -0.38, 0.33);
    face(pen, s, 0, -0.4, 0.29, 'high');
    for (const side of [-1, 1]) {
      pen.limb(s.limb, [[side * 0.45, -0.24], [side * 0.62, -0.06], [side * 0.56, 0.12]], [0.045, 0.042, 0.042]);
      pen.ball(s.limb, side * 0.56, 0.12, 0.075);
      pen.at(side * 0.56, 0.14, 1, (r) => rattle(r, s, -1));
      pen.line(mark, 0.024, [0, 0.18], [side * 0.18, 0.46]);
      pen.limb(s.limb, [[side * 0.13, 0.72], [side * 0.22, 0.82], [side * 0.2, 0.92]], [0.04, 0.04, 0.04]);
    }
    pen.box(brass, -0.26, 0.44, 0.52, 0.32, 0.05);
    pen.ball(dial, -0.09, 0.6, 0.11);
    pen.line(hot, 0.03, [-0.09, 0.6], [-0.03, 0.53]);
    for (let i = 0; i < 3; i++) pen.flat(i % 2 ? hot : mark, 0.07, 0.51 + i * 0.075, 0.13, 0.04);
  } else {
    // Wheel barometer, long neck and round belly: it has always been a banjo
    limbs(pen, s, [0, 0.6], 0.18, [[-0.26, DOWN - 0.05], [0.26, DOWN - 0.05]], [[-0.34, -0.42], [0.42, 0.26]], [0.44, 0.1]);
    pen.poly(color, [[-0.13, -0.9], [0, -1.02], [0.13, -0.9], [0.11, -0.2], [-0.11, -0.2]]);
    for (let i = 0; i < 5; i++) pen.line(brass, 0.032, [-0.1, -0.76 + i * 0.12], [0.1, -0.76 + i * 0.12]);
    for (const side of [-1, 1]) for (const y of [-0.92, -0.8]) pen.ball(p.gold, side * 0.17, y, 0.05);
    pen.ball(color, 0, 0.16, 0.56);
    dialOf(pen, s, 0, 0.16, 0.5);
    scale(pen, s, 0, 0.16, 0.4, Math.PI * 0.9, Math.PI * 2.1, 12);
    face(pen, s, 0, 0.18, 0.26, 'gay');
    for (let i = 0; i < 3; i++) pen.line(mark, 0.016, [-0.05 + i * 0.05, -0.9], [-0.05 + i * 0.05, -0.22]);
    pen.ball(s.limb, -0.2, -0.42, 0.078);
    pen.ball(s.limb, 0.4, 0.32, 0.078);
    for (const y of [0.2, 0.36, 0.52]) pen.arc(mark, 0.03, 0.34, y - 0.04, 0.32, -0.25, 0.25);
  }
}

const drop = (x: number, y: number, r: number) => (c: Ctx) => {
  c.moveTo(x, y - r * 1.7);
  c.bezierCurveTo(x + r * 0.4, y - r * 0.8, x + r, y - r * 0.4, x + r, y + r * 0.1);
  c.arc(x, y + r * 0.1, r, 0, Math.PI);
  c.bezierCurveTo(x - r, y - r * 0.4, x - r * 0.4, y - r * 0.8, x, y - r * 1.7);
  c.closePath();
};

/** What is in the air: notes, drops, suns, a cloud */
function drawAir(pen: Pen, s: Set, kind: number) {
  const { hot, cold, mark, dial, p } = s;
  if (kind === 0) {
    pen.line(s.color, 0.17, [0.36, -0.1], [0.36, -1.1]);
    pen.ball(s.color, 0.06, 0, 0.36, 0.28);
    pen.blob(s.color, [[0.3, -1.12], [0.7, -0.86], [0.78, -0.42], [0.62, -0.66], [0.32, -0.76]]);
  } else if (kind === 1) {
    for (const x of [-0.52, 0.52]) {
      pen.line(hot, 0.15, [x + 0.24, 0], [x + 0.24, -1]);
      pen.ball(hot, x, 0.04, 0.3, 0.24);
    }
    pen.poly(hot, [[-0.36, -1.12], [0.84, -1.12], [0.84, -0.84], [-0.36, -0.84]]);
  } else if (kind === 2) for (const [x, y, r] of [[-0.4, -0.5, 0.34], [0.42, -0.2, 0.42], [-0.24, 0.5, 0.28]]) pen.form(cold, drop(x, y, r));
  else if (kind === 3) {
    pen.poly(p.gold, starDots(0, -0.2, 0.98, 0.66, 12));
    pen.ball(light(s.look, p.gold, 0.4), 0, -0.2, 0.5);
    for (const side of [-1, 1]) pen.arc(mark, 0.07, side * 0.18, -0.24, 0.09, Math.PI, TAU);
    pen.arc(mark, 0.07, 0, -0.14, 0.2, 0.3, Math.PI - 0.3);
  } else {
    pen.blob(dial, [[-0.9, 0.1], [-0.72, -0.34], [-0.34, -0.34], [0, -0.76], [0.44, -0.46], [0.82, -0.3], [0.9, 0.12], [0.3, 0.24], [-0.4, 0.24]]);
    for (const x of [-0.5, 0, 0.5]) pen.form(cold, drop(x, 0.62, 0.15));
  }
}

// scheme-mode: semantic — bg tints the chart, foregrounds for brass, scales and sound boxes
export const weatherInstrumentBand: PatternGenerator = {
  name: 'weather-instrument-band',
  displayName: 'Weather Instrument Band',
  description:
    'The weather instruments have formed a band: the barometer sinks in the sad song, the wind cups play round and round, the rain gauge drinks, and the thermometer cannot hold the high note.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dialSize = getParam(options, paramDefs, 'dialSize');
    const instrumentKinds = Math.round(getParam(options, paramDefs, 'instrumentKinds'));
    const weather = getParam(options, paramDefs, 'weather');

    const look = lookOf(bg, fgColors);
    const p = paintsOf(look);
    const { white, line, gold, red, blue, pool } = p;
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.262, 72);
    const [slideX, slideY, first, tint] = rolls(forkRand(rand), 4);
    const kinds = deckOf(rand, 12);
    const placeAt = forkPlaces(rand);
    const chart = single ? lerpColor(bg, night ? pale : ink, 0.06) : lerpColor(bg, near(look, tint < 0.5 ? 210 : 165, night ? 0.24 : 0.8), 0.5);
    const { pen, hx, hy } = openScene(options, ctx, look, unit, 0.02);

    // Lines of the same pressure, every other strip a little darker
    const level = (x: number, j: number) => j * 0.46 + slideY * 2.76 + Math.sin(x * 0.9 + slideX * TAU) * 0.42 + Math.sin(x * 0.47 + j * 0.42) * 0.3;
    const step = 0.16;
    const points = Math.ceil((hx * 2 + 0.6) / step) + 1;
    pen.flat(chart, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    const shade = lerpColor(chart, night ? pale : ink, 0.08);
    const isobar = lerpColor(chart, single ? ink : near(look, 215, night ? 0.6 : 0.36), night && single ? 0 : 0.5);
    const isoline = night && single ? lerpColor(chart, pale, 0.25) : isobar;
    const track = (j: number) => Array.from({ length: points }, (_, i): Dot => [-hx - 0.3 + i * step, level(-hx - 0.3 + i * step, j)]);
    for (const j of repeats(slideY * 2.76, 0.46, hy, 1.4)) {
      const here = track(j);
      if (wrap(j, 2)) {
        ctx.fillStyle = shade;
        ctx.beginPath();
        for (const point of here) ctx.lineTo(...point);
        for (const point of track(j + 1).reverse()) ctx.lineTo(...point);
        ctx.fill();
      }
      pen.line(isoline, 0.03, ...here);
      if (wrap(j, 6) === 2) {
        // A front with its teeth
        const front = lerpColor(chart, wrap(j, 12) === 2 ? blue : red, 0.75);
        pen.line(front, 0.055, ...here);
        const from = slideX * 0.6;
        for (const i of repeats(from, 0.6, hx)) {
          const x = from + i * 0.6;
          const y = level(x, j);
          if (wrap(j, 12) === 2) pen.facet(front, [x - 0.13, level(x - 0.13, j)], [x + 0.13, level(x + 0.13, j)], [x, y + 0.2]);
          else {
            ctx.fillStyle = front;
            ctx.beginPath();
            ctx.arc(x, y, 0.13, Math.PI, TAU);
            ctx.fill();
          }
        }
      }
    }

    const brass = distinct(chart, [gold, light(look, gold, 0.4), deep(look, gold, 0.3)], 60);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * 0.8 + 0.5];
    const setOf = (n: number): Set => {
      const color = distinct(chart, [pool[wrap(n, pool.length)], pool[wrap(n + 1, pool.length)], red, line], 70);
      return {
        look, p, brass, color,
        rim: deep(look, brass, 0.4),
        dial: white,
        mark: line,
        hot: distinct(white, [red, line], 90),
        cold: distinct(white, [blue, line], 70),
        glass: lerpColor(white, blue, 0.28),
        limb: distinct(chart, [deep(look, brass, 0.25), light(look, brass, 0.4), line], 80),
      };
    };
    const rows = repeats(offY, HIGH, hy, 1.4);
    for (const row of rows) {
      const y = offY + row * HIGH;
      const shift = offX + wrap(row, 2) * WIDE * 0.5;
      for (const col of repeats(shift, WIDE, hx, 1.2)) {
        const x = shift + col * WIDE;
        const own = rolls(placeAt(row, col), 8);
        const n = col + row * 5 + Math.floor(first * 12);
        // Between the heads
        for (const k of [0, 1]) if (own[k] <= weather) pen.at(x + WIDE * 0.5 + (own[2 + k] - 0.5) * 0.16, y + (k ? 0.52 : -0.72) + (own[4 + k] - 0.5) * 0.16, k ? 0.17 : 0.24, (a) => drawAir(a, setOf(n + k + 1), wrap(n * 2 + k * 3 + row, 5)), (own[6] - 0.5) * 0.5);
        const kind = dealt(kinds, wrap(n, instrumentKinds));
        pen.disc(withAlpha(ink, 0.2), x, y + DOWN, 0.5 * dialSize, 0.07);
        const s = setOf(n * 3 + row);
        // The feet stay where they are
        pen.at(x, y + DOWN * (1 - dialSize), dialSize, (c) => drawPlayer(c, s, kind, own[7] * TAU), kind === 0 || kind === 5 ? 0 : (own[6] - 0.5) * 0.18);
      }
    }
    ctx.restore();
  },
};
