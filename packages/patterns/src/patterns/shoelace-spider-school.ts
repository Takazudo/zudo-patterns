import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'laceSize', label: 'Lace Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bowKinds', label: 'Bow Kinds', min: 2, max: 8, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'pupils', label: 'Pupils', min: 0.6, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;

type Ctx = CanvasRenderingContext2D;

type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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

/** Tinted glass in a coloured frame, on a head with a radius of one */
function spectacles(pen: Pen, color: string, dx = 0, y = -0.08, gap = 0.44, r = 0.3) {
  for (const s of [-1, 1]) {
    pen.disc(withAlpha(near(pen.look, 200, 0.75), 0.35), dx + s * gap, y, r);
    pen.arc(color, 0.09, dx + s * gap, y, r, 0, TAU);
  }
  pen.line(color, 0.09, [dx - gap + r, y], [dx + gap - r, y]);
}

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** The strong tones of a picture, with a grey step for each when there is one colour only */
interface Tones {
  line: string;
  white: string;
  red: string;
  gold: string;
  blue: string;
  green: string;
  plum: string;
  coral: string;
  bright: readonly string[];
}
function tonesOf(look: Look): Tones {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const [red, gold, blue, green, plum, coral] = single
    ? [by(0.45), by(0.86), by(0.3), by(0.6), by(0.38), by(0.74)]
    : [near(look, 4, 0.5), near(look, 44, 0.7), near(look, 210, 0.42), near(look, 155, 0.48), near(look, 300, 0.44), near(look, 18, 0.66)];
  return {
    line: lerpColor(ink, single ? ink : near(look, 230, 0.2), 0.25),
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.45),
    red, gold, blue, green, plum, coral,
    bright: [red, gold, blue, coral, green, plum],
  };
}

/** A small friendly face for things: eyes, cheeks and a mouth around (x, y) */
function thingFace(pen: Pen, on: string, x: number, y: number, size: number, mood: 'smile' | 'laugh' | 'sleep' | 'open' | 'wink' | 'cross' = 'smile') {
  const { look } = pen;
  const line = distinct(on, [look.ink, look.pale], 90);
  for (const s of [-1, 1]) {
    const ex = x + s * size * 0.42;
    if (mood === 'laugh') pen.arc(line, size * 0.11, ex, y + size * 0.08, size * 0.15, Math.PI * 1.1, TAU - 0.3);
    else if (mood === 'sleep') pen.arc(line, size * 0.11, ex, y - size * 0.06, size * 0.15, 0.3, Math.PI - 0.3);
    else if (mood === 'wink' && s > 0) pen.line(line, size * 0.11, [ex - size * 0.14, y], [ex + size * 0.14, y - size * 0.03]);
    else pen.disc(line, ex, y, size * 0.11, size * 0.14);
    if (mood === 'cross') pen.line(line, size * 0.1, [ex - s * size * 0.2, y - size * 0.18], [ex + s * size * 0.16, y - size * 0.32]);
    pen.disc(withAlpha(look.single ? look.ink : near(look, 5, 0.6), look.single ? 0.2 : 0.55), x + s * size * 0.72, y + size * 0.26, size * 0.15, size * 0.1);
  }
  if (mood === 'laugh') pen.form(line, (c) => {
    c.moveTo(x - size * 0.2, y + size * 0.2);
    c.quadraticCurveTo(x, y + size * 0.26, x + size * 0.2, y + size * 0.2);
    c.quadraticCurveTo(x, y + size * 0.62, x - size * 0.2, y + size * 0.2);
  }, 0);
  else if (mood === 'open') pen.disc(line, x, y + size * 0.34, size * 0.11, size * 0.14);
  else if (mood === 'cross') pen.arc(line, size * 0.1, x, y + size * 0.48, size * 0.16, Math.PI * 1.2, Math.PI * 1.8);
  else pen.arc(line, size * 0.1, x, y + size * 0.14, size * 0.18, 0.2 * Math.PI, 0.8 * Math.PI);
}

// ── Laces ─────────

interface Lace {
  base: string;
  second: string;
  /** 0 bands across, 1 a stripe along, 2 fine bands, 3 a measuring tape, 4 sausages */
  style: number;
  edge: string;
}

/** A thick lace along a line. The line may be closed. */
function lace(pen: Pen, trace: (ctx: Ctx) => void, w: number, { base, second, style, edge }: Lace) {
  const { ctx, pixel } = pen;
  const pass = (color: string, wide: number, dash: number[] = [], shift = 0) => {
    ctx.beginPath();
    trace(ctx);
    ctx.setLineDash(dash);
    ctx.lineDashOffset = shift;
    ctx.strokeStyle = color;
    ctx.lineWidth = wide;
    ctx.stroke();
  };
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  pass(edge, w + Math.max(0.026, 2.2 / pixel));
  pass(base, w);
  if (style === 0) pass(second, w, [w * 0.8, w * 0.8]);
  else if (style === 1) pass(second, w * 0.36);
  else if (style === 2) pass(second, w, [w * 0.34, w * 0.5]);
  else if (style === 3) {
    pass(second, w * 0.98, [w * 0.12, w * 0.5]);
    pass(base, w * 0.42);
  } else {
    pass(second, w, [w * 0.24, w * 2.1]);
    pass(edge, w, [w * 0.1, w * 2.24], -w * 0.07);
  }
  ctx.setLineDash([]);
}

const loopOf = (angle: number, long: number, wide: number, curl = 0) => (c: Ctx) => {
  const at = (along: number, across: number) => {
    const [x, y] = polar(along, angle + curl * along);
    return [x - Math.sin(angle) * across, y + Math.cos(angle) * across] as const;
  };
  c.moveTo(0, 0);
  c.bezierCurveTo(...at(long * 0.5, -wide * 1.2), ...at(long * 1.12, -wide * 1.25), ...at(long, 0));
  c.bezierCurveTo(...at(long * 0.94, wide * 1.2), ...at(long * 0.4, wide * 1.1), 0, 0);
};

const BOWS = 8;
/** Bows, about one unit wide around their knot */
function bow(pen: Pen, kind: number, w: number, tone: Lace, { gold }: Tones) {
  const loop = (angle: number, long: number, wide: number, thick = w) => lace(pen, loopOf(angle, long, wide), thick, tone);
  const tail = (points: readonly Dot[]) => {
    lace(pen, (c) => traceSmooth(c, points, false), w, tone);
    const [x, y] = points[points.length - 1];
    pen.ball(gold, x, y, w * 0.42);
  };
  const knot = (x: number, y: number, size = 1) => {
    pen.box(tone.base, x - w * 0.85 * size, y - w * 0.75 * size, w * 1.7 * size, w * 1.5 * size, w * 0.5);
    pen.flat(tone.second, x - w * 0.2 * size, y - w * 0.7 * size, w * 0.4 * size, w * 1.4 * size);
  };
  if (kind === 0) {
    tail([[0, 0], [-0.14, 0.2], [-0.32, 0.31]]);
    tail([[0, 0], [0.14, 0.2], [0.32, 0.31]]);
    for (const a of [Math.PI + 0.22, -0.22]) loop(a, 0.52, 0.19);
  } else if (kind === 1) {
    // Rabbit ears
    tail([[0, 0], [-0.18, 0.12], [-0.38, 0.13]]);
    tail([[0, 0], [0.18, 0.12], [0.38, 0.13]]);
    for (const a of [-1.57 - 0.5, -1.57 + 0.5]) loop(a, 0.5, 0.14);
  } else if (kind === 2) {
    // Double
    for (const a of [Math.PI + 0.55, -0.55, Math.PI - 0.35, 0.35]) loop(a, 0.46, 0.13);
  } else if (kind === 3) {
    // A flower
    for (let i = 0; i < 5; i++) loop(-1.57 + (i / 5) * TAU, 0.38, 0.15);
  } else if (kind === 4) {
    // A butterfly
    for (const a of [Math.PI - 0.6, 0.6]) loop(a, 0.32, 0.12);
    for (const a of [Math.PI + 0.42, -0.42]) loop(a, 0.52, 0.19);
    for (const s of [-1, 1]) {
      pen.curve(tone.edge, 0.022, [[0, -0.05], [s * 0.06, -0.22], [s * 0.14, -0.3]]);
      pen.ball(gold, s * 0.14, -0.3, 0.032);
    }
  } else if (kind === 5) {
    // One loop only, and proud of it
    tail([[0, 0], [-0.2, 0.08], [-0.34, 0.24], [-0.5, 0.2]]);
    tail([[0, 0], [0.16, 0.14], [0.36, 0.12], [0.46, 0.26]]);
    loop(-1.57, 0.44, 0.27);
  } else if (kind === 6) {
    // Four bows too many
    for (let i = 0; i < 8; i++) loop((i / 8) * TAU + 0.39, i % 2 ? 0.42 : 0.47, 0.1, w * 0.82);
  } else {
    // Two on top of each other
    for (const [y, k] of [[0.13, 0.5], [-0.13, 0.36]] as const) pen.at(0, y, 1, (p) => {
      for (const a of [Math.PI + 0.12, -0.12]) lace(p, loopOf(a, k, k * 0.32), w * 0.9, tone);
    });
    knot(0, 0.13, 0.9);
    knot(0, -0.13, 0.9);
    return;
  }
  knot(0, 0, kind === 6 ? 1.25 : 1);
}

// ── The class ─────────

interface Pupil {
  body: string;
  mark: string;
  cap: string;
  line: string;
  mood: Parameters<typeof thingFace>[5];
  style: number;
}
type Legs = readonly (readonly [knee: Dot, foot: Dot])[];
const mirrored = (legs: Legs): Legs => [...legs, ...legs.map(([a, b]) => [[-a[0], a[1]], [-b[0], b[1]]] as const)];
/** Legs on the ground, holding on above, and pulling to the right */
const STANDS = mirrored([[[-1.1, -0.5], [-1.75, 0.75]], [[-1.2, -0.1], [-1.4, 1.0]], [[-0.95, 0.4], [-0.95, 1.15]], [[-1.2, -0.8], [-2.0, 0.3]]]);
const HANGS = mirrored([[[-0.7, -1.5], [-0.12, -2.1]], [[-1.4, -0.7], [-1.7, -1.3]], [[-1.4, 0.3], [-1.9, 0.0]], [[-1.0, 0.95], [-0.8, 1.55]]]);
const PULLS: Legs = [[[1.0, -0.9], [2.0, -0.55]], [[1.2, -0.2], [2.05, -0.3]], [[1.1, 0.3], [2.0, -0.05]], [[0.8, 0.9], [1.2, 1.2]], [[-0.4, 0.95], [-0.1, 1.25]], [[-1.0, 0.8], [-1.0, 1.25]], [[-1.4, 0.4], [-1.6, 1.2]], [[-1.2, -0.7], [-1.9, -0.2]]];

/** A round spider with a radius of one */
function spider(pen: Pen, { body, mark, cap, line, mood, style }: Pupil, legs: Legs, glasses = false) {
  const { look } = pen;
  for (const [knee, foot] of legs) {
    pen.limb(deep(look, body, 0.18), [[Math.sign(foot[0]) * 0.6, knee[1] * 0.3], knee, foot], [0.13, 0.11, 0.08], 0.05);
    pen.ball(mark, foot[0], foot[1], 0.14, 0.12, 0, 0.05);
  }
  const round = (c: Ctx) => c.arc(0, 0, 1, 0, TAU);
  pen.form(body, round);
  pen.clip(round, () => {
    const way = wrap(style, 4);
    if (way === 0) for (const y of [0.55, 0.85]) pen.flat(mark, -1, y, 2, 0.16);
    else if (way === 1) for (let i = 0; i < 9; i++) pen.disc(mark, ...polar(0.8, i * 0.4 - 0.05), 0.12);
    else if (way === 2) pen.stroke(mark, 0.16, (c) => {
      for (let i = 0; i <= 8; i++) c.lineTo(-1 + i * 0.25, i % 2 ? 0.56 : 0.8);
    });
    else for (let i = 0; i < 7; i++) pen.facet(mark, [-1.05 + i * 0.3, 1.05], [-0.9 + i * 0.3, 0.5], [-0.75 + i * 0.3, 1.05]);
  });
  thingFace(pen, body, 0, 0.0, 0.85, mood);
  const dark = distinct(body, [look.ink, look.pale], 90);
  for (const s of [-1, 1]) pen.disc(dark, s * 0.18, -0.3, 0.06);
  if (glasses) spectacles(pen, line, 0, 0, 0.36, 0.28);
  else {
    // A school cap
    pen.form(cap, (c) => {
      c.moveTo(-0.72, -0.62);
      c.bezierCurveTo(-0.7, -1.45, 0.7, -1.45, 0.72, -0.62);
      c.quadraticCurveTo(0, -0.86, -0.72, -0.62);
    });
    pen.blob(deep(look, cap, 0.3), [[0.2, -0.76], [0.72, -0.66], [1.12, -0.46], [0.72, -0.5], [0.3, -0.6]]);
    pen.ball(mark, 0, -1.22, 0.11);
  }
}

// scheme-mode: semantic — bg tints the leather, foregrounds for laces and spiders
export const shoelaceSpiderSchool: PatternGenerator = {
  name: 'shoelace-spider-school',
  displayName: 'Shoelace Spider School',
  description:
    'Today the spiders learn the bow on an enormous shoe. Eight legs make four bows too many, somebody has laced the teacher in, a beetle only wanted to pass, and the left shoe has sausages for a substitute.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const laceSize = getParam(options, paramDefs, 'laceSize');
    const bows = getParam(options, paramDefs, 'bowKinds');
    const pupils = getParam(options, paramDefs, 'pupils');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const tones = tonesOf(look);
    const { line, white, red, gold, blue, green, plum, coral, bright } = tones;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33, 90);
    const own = forkRand(rand);
    const [slideX, slideY, firstBow, firstShoe, firstLace] = rolls(own, 5);
    const bowDeck = deckOf(own, BOWS);
    const cellAt = forkPlaces(rand);
    const { pen, hx, hy } = openScene(options, ctx, look, unit, 0.012);
    const by = (level: number) => lerpColor(ink, pale, level);

    const [shoeW, step] = [1.78, 0.97];
    const gap = 0.6;
    const w = 0.135 * laceSize;
    const [offX, offY] = [(slideX - 0.5) * shoeW, (slideY - 0.5) * step];
    const dark = single ? by(0.1) : lerpColor(line, ink, 0.35);
    const leathers = single ? [by(0.55), by(0.7), by(0.45), by(0.62)] : [near(look, 200, 0.52), near(look, 24, 0.5), near(look, 160, 0.5), near(look, 330, 0.5)];
    const laces: readonly Omit<Lace, 'edge'>[] = [
      { base: white, second: red, style: 0 },
      { base: gold, second: line, style: 2 },
      { base: coral, second: lerpColor(red, ink, 0.2), style: 4 },
      { base: white, second: blue, style: 1 },
      { base: gold, second: line, style: 3 },
      { base: white, second: green, style: 0 },
      { base: coral, second: white, style: 2 },
    ];
    const skins = [plum, blue, green, coral, gold, red];

    for (const col of repeats(offX, shoeW, hx)) {
      const x0 = offX + col * shoeW;
      const shoe = lerpColor(leathers[wrap(col + Math.floor(firstShoe * 4), 4)], bg, night ? 0.18 : 0.08);
      const plain = laces[wrap(col + Math.floor(firstLace * 7), 7)];
      const tone: Lace = { ...plain, edge: deep(look, plain.base, 0.8) };
      const shift = offY + wrap(col, 2) * step * 0.5;
      // The tongue of the shoe lies deep in the dark
      pen.flat(dark, x0 - shoeW / 2 - 0.01, -hy - 0.1, shoeW + 0.02, hy * 2 + 0.2);
      pen.flat(lerpColor(dark, shoe, 0.16), x0 - gap * 0.72, -hy - 0.1, gap * 1.44, hy * 2 + 0.2);
      for (const s of [-1, 1]) {
        const inner = s * gap;
        const outer = s * (shoeW / 2);
        pen.flat(shoe, Math.min(inner, outer) + x0, -hy - 0.1, Math.abs(outer - inner), hy * 2 + 0.2);
        pen.line(deep(look, shoe, 0.6), 0.02, [x0 + inner, -hy - 0.1], [x0 + inner, hy + 0.1]);
        // The edge with its seam, then the pale sole between two shoes
        pen.flat(deep(look, shoe, 0.2), x0 + (s < 0 ? inner - 0.17 : inner), -hy - 0.1, 0.17, hy * 2 + 0.2);
        for (const i of repeats(shift, 0.09, hy)) pen.line(light(look, shoe, 0.6), 0.013, [x0 + inner + s * 0.205, shift + i * 0.09], [x0 + inner + s * 0.205, shift + i * 0.09 + 0.05]);
        pen.flat(white, x0 + (s < 0 ? outer : outer - 0.045), -hy - 0.1, 0.045, hy * 2 + 0.2);
        for (const i of repeats(shift, 0.11, hy)) pen.line(line, 0.012, [x0 + outer, shift + i * 0.11], [x0 + outer - s * 0.045, shift + i * 0.11]);
      }

      const rows = repeats(shift, step, hy, 1);
      const eyelet = gap + 0.085;
      for (const row of rows) for (const s of [-1, 1]) {
        pen.ball(gold, x0 + s * eyelet, shift + row * step - step / 2, 0.078);
        pen.disc(dark, x0 + s * eyelet, shift + row * step - step / 2, 0.044);
      }
      // The net: one diagonal under, one over, and they change places
      for (const row of rows) {
        const y = shift + row * step;
        const flip = wrap(row, 2) ? 1 : -1;
        for (const s of [flip, -flip]) lace(pen, (c) => {
          c.moveTo(x0 + s * eyelet, y - step / 2 + 0.01);
          c.bezierCurveTo(x0 + s * gap * 0.5, y - step * 0.2, x0 - s * gap * 0.5, y + step * 0.2, x0 - s * eyelet, y + step / 2 - 0.01);
        }, w, tone);
      }

    }

    const crossings = repeats(offX, shoeW, hx).flatMap((col) => {
      const shift = offY + wrap(col, 2) * step * 0.5;
      return repeats(shift, step, hy, 1).map((row) => ({ row, col, x0: offX + col * shoeW, y: shift + row * step }));
    });
    const shoeOf = (col: number) => lerpColor(leathers[wrap(col + Math.floor(firstShoe * 4), 4)], bg, night ? 0.18 : 0.08);
    for (const who of [0, 1]) {
      for (const { row, col, x0, y } of crossings) {
        const place = row * 3 + col * 2;
        const shoe = shoeOf(col);
        const plain = laces[wrap(col + Math.floor(firstLace * 7), 7)];
        const tone: Lace = { ...plain, edge: deep(look, plain.base, 0.8) };
        const roll = rolls(cellAt(row, col), 8);
        const pupil = (at: number, behind: string, mood: Pupil['mood']): Pupil => {
          const body = distinct(behind, [skins[wrap(at, 6)], skins[wrap(at + 2, 6)], white], 75);
          return { body, mark: distinct(body, [bright[wrap(at + 3, 6)], white, gold], 90), cap: distinct(body, [[red, blue, gold, green][wrap(at, 4)], white], 90), line, mood, style: at };
        };
        const kind = bowDeck[wrap(place + Math.floor(firstBow * BOWS), BOWS)] % bows;
        const caught = wrap(place, 7) === 0;

        if (who === 0) {
          if (caught) {
          // Somebody has laced the teacher in
          pen.at(x0, y, 1, (p) => {
            p.at(0, -0.03, 0.27, (q) => spider(q, { ...pupil(place, dark, 'open'), body: distinct(dark, [plum, white], 60) }, mirrored([[[-1.4, -0.9], [-2.2, -0.9]], [[-1.5, -0.3], [-2.3, -0.2]], [[-1.4, 0.5], [-2.2, 0.6]], [[-1.2, 1.1], [-1.9, 1.4]]]), true), 0.06, false, 0.05);
            for (const [a, b, bend] of [[-0.26, -0.18, 0.03], [0.1, 0.18, 0.08]] as const) lace(p, (c) => {
              c.moveTo(-0.27, a);
              c.quadraticCurveTo(0, (a + b) / 2 + bend, 0.27, b);
            }, w * 0.8, tone);
            p.at(0.1, 0.23, 0.42, (q) => bow(q, 0, w * 1.5, tone, tones));
          });
        } else pen.at(x0, y + ([1, 5].includes(kind) ? 0.09 : 0), [1, 3, 5, 6].includes(kind) ? 0.84 : 1, (p) => bow(p, kind, w * 0.92, tone, tones), (roll[0] - 0.5) * 0.16);
          continue;
        }

        // ── In the dark between two crossings ─────────
        const ty = y + step / 2;
        if (roll[1] < pupils) pen.at(x0, ty, 1, (p) => {
          const mood = pick(['smile', 'laugh', 'open', 'smile', 'wink'] as const, roll[2]);
          const me = pupil(place + 1, dark, mood);
          if (wrap(place, 3) === 0) {
            // Holds the end of a lace
            const side = roll[3] < 0.5 ? -1 : 1;
            p.at(0, 0.03, 0.142, (q) => spider(q, { ...me, mood: 'open' }, PULLS), side * 0.05, side < 0, 0.07);
            lace(p, (c) => {
              c.moveTo(side * 0.27, -0.05);
              c.quadraticCurveTo(side * 0.36, 0.08, side * 0.3, 0.2);
            }, w * 0.6, tone);
          } else {
            p.line(lerpColor(dark, pale, 0.7), 0.012, [0, -0.36], [0, -0.1]);
            p.at(0, 0.02, 0.145, (q) => spider(q, me, HANGS), (roll[3] - 0.5) * 0.3, false, 0.07);
          }
        });

        // ── On the leather ─────────
        const side = wrap(row + col, 2) ? 1 : -1;
        const ex = x0 + side * (shoeW / 2);
        const what = wrap(place, 5);
        pen.at(ex, y + step * 0.12, 1, (p) => {
          if (what === 0) {
            // A beetle, only passing through
            const shell = distinct(shoe, [red, green, white], 80);
            p.at(0, 0, 0.17, (q) => {
              for (const s of [-1, 1]) for (const k of [-0.5, 0.05, 0.6]) q.limb(line, [[s * 0.6, k], [s * 1.1, k - 0.1], [s * 1.3, k + 0.25]], [0.08, 0.07, 0.05], 0);
              q.ball(line, 0, -0.95, 0.5, 0.44);
              for (const s of [-1, 1]) {
                q.curve(line, 0.08, [[s * 0.2, -1.3], [s * 0.4, -1.6], [s * 0.7, -1.66]]);
                q.disc(white, s * 0.2, -1.02, 0.13);
                q.disc(line, s * 0.2, -1.06, 0.06);
              }
              q.ball(shell, 0, 0.1, 0.92, 1.05);
              q.clip((c) => c.ellipse(0, 0.1, 0.92, 1.05, 0, 0, TAU), () => {
                for (const y2 of [-0.5, 0.05, 0.6]) q.flat(distinct(shell, [gold, white], 80), -1, y2, 2, 0.26);
              });
              q.line(line, 0.07, [0, -0.9], [0, 1.1]);
              // With a suitcase
              q.box(gold, 1.12, 0.3, 0.8, 0.62, 0.1);
              q.arc(line, 0.08, 1.52, 0.3, 0.2, Math.PI, TAU);
            }, (roll[4] - 0.5) * 0.5, false, 0.07);
          } else if (roll[5] < pupils) p.at(0, 0, 0.128, (q) => spider(q, pupil(place + 4, shoe, pick(['laugh', 'smile', 'wink', 'sleep'] as const, roll[6])), STANDS), (roll[4] - 0.5) * 0.3, false, 0.07);
        });
      }
    }
    ctx.restore();
  },
};
