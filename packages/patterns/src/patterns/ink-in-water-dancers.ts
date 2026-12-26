import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dancerSize', label: 'Dancer Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spread', label: 'Spread of the Ink', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'stage', label: 'Stage (drops, echoes, fish)', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const nth = <T,>(list: readonly T[], index: number): T => list[wrapIndex(index, list.length)];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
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

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const all = [bg, ...fgColors];
  // A palette without any contrast gets black or white as its second tone
  const flat = all.every((color) => contrastRatio(color, bg) < 1.4);
  const byLight = (flat ? [...all, contrastingColor(bg, ['#ffffff', '#111111'])] : all).sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  return {
    bg,
    ink,
    pale,
    brights: single ? [0.62, 0.34, 0.8].map((by) => lerpColor(ink, pale, by)) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp(Math.log(lightness(color) / lightness(ink)) / span, 0, 1);
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette's colour closest to a hue, at a given brightness */
const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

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
}

// ── Ink ─────────

interface Ink {
  /** The thin cloud, painted in see-through layers */
  cloud: string;
  /** Body, threads and rolled edges */
  solid: string;
}

interface Kit {
  look: Look;
  inks: Ink[];
  water: string;
  gold: string;
  /** Strength of one layer of cloud */
  thin: number;
  spread: number;
}

/** A spiral that rolls in from its outer end */
const curl = (x: number, y: number, r: number, start: number, turns: number, side: number): Dot[] =>
  Array.from({ length: Math.ceil(turns * 9) + 1 }, (_, i) => {
    const t = i / Math.ceil(turns * 9);
    return polar(r * (1 - t * 0.86), start + side * t * turns * TAU, x, y);
  });

interface Fold {
  at: Dot;
  axis: number;
  long: number;
  /** Half width at the hem */
  wide: number;
  /** Turn on the way to the hem */
  sway: number;
  /** Which end of the hem rolls up: -1, 1, or 0 for both */
  roll: number;
  /** Half width where it starts, as a part of `wide` */
  root?: number;
}

/** One fold of cloud: three flat steps of tone, a thin rolled edge and two threads */
function drawFold(pen: Pen, kit: Kit, ink: Ink, { at: [x, y], axis, long, wide, sway, roll, root = 0.08 }: Fold, strength = 1) {
  const spot = (u: number, v: number): Dot => {
    const angle = axis + sway * u * 0.62;
    return [x + Math.cos(angle) * u * long - Math.sin(angle) * v * wide, y + Math.sin(angle) * u * long + Math.cos(angle) * v * wide];
  };
  for (const [k, end, more] of [[1, 1, 0.8], [0.74, 0.9, 1], [0.44, 0.76, 1.25]] as const) {
    pen.blob(withAlpha(ink.cloud, kit.thin * more * strength), [spot(0, -root), spot(0.34 * end, -Math.max(root, 0.26 * k)), spot(0.66 * end, -Math.max(root, 0.62 * k)), spot(0.9 * end, -k), spot(1.04 * end, -0.78 * k), spot(1.02 * end, -0.3 * k), spot(1.1 * end, 0.12 * k), spot(1.02 * end, 0.66 * k), spot(0.86 * end, 0.98 * k), spot(0.6 * end, Math.max(root, 0.6 * k)), spot(0.3 * end, Math.max(root, 0.24 * k)), spot(0, root)], 0);
  }
  const edge = withAlpha(ink.solid, 0.85 * strength);
  pen.curve(edge, 0.011, [spot(0.9, -1), spot(1.04, -0.78), spot(1.02, -0.3), spot(1.1, 0.12), spot(1.02, 0.66), spot(0.86, 0.98)]);
  pen.curve(withAlpha(ink.solid, 0.45 * strength), 0.007, [spot(0.12, 0), spot(0.5, 0.16), spot(0.92, 0.16)]);
  pen.curve(withAlpha(ink.solid, 0.35 * strength), 0.006, [spot(0.2, -0.05), spot(0.5, -0.3), spot(0.86, -0.42)]);
  for (const side of [-1, 1]) {
    if (roll === -side) continue;
    const r = Math.min(wide * 0.34, long * 0.13);
    const [cx, cy] = spot(0.9 - r / long, side * (1 - (r * 0.3) / wide));
    const out = axis + sway * 0.56;
    pen.disc(withAlpha(ink.cloud, kit.thin * 1.6 * strength), cx, cy, r * 1.04);
    pen.curve(edge, 0.011, curl(cx, cy, r, out + side * 0.5, 1.55, side));
  }
}

/** A thread of ink that ends in a small roll */
function wisp(pen: Pen, ink: Ink, from: Dot, mid: Dot, to: Dot, r: number, side: number, width = 0.011) {
  const heading = Math.atan2(to[1] - mid[1], to[0] - mid[0]);
  const [cx, cy] = polar(r, heading + (side * Math.PI) / 2, ...to);
  pen.curve(withAlpha(ink.solid, 0.8), width, [from, mid, ...curl(cx, cy, r, heading - (side * Math.PI) / 2, 1.3, side)]);
}

// ── Dancers ─────────

type Limb = readonly [Dot, Dot];

interface Pose {
  hip: Dot;
  chest: Dot;
  head: Dot;
  arms: readonly [Limb, Limb];
  legs: readonly Limb[];
  /** Direction, opening, length and turn of the skirt */
  skirt: { axis: number; fan: number; long: number; sway: number; folds: number; flat?: boolean };
  /** Length of the cloud that hangs from the arms */
  sleeve?: number;
  /** Direction of a long thin cloud that is left behind */
  train?: number;
}

const DOWN = Math.PI / 2;

const POSES = {
  arabesque: {
    hip: [-0.02, 0.02], chest: [0.12, -0.24], head: [0.22, -0.43],
    arms: [[[0.34, -0.34], [0.58, -0.5]], [[-0.06, -0.38], [-0.27, -0.42]]],
    legs: [[[0.02, 0.34], [0.03, 0.7]], [[-0.36, -0.02], [-0.72, -0.18]]],
    skirt: { axis: DOWN + 0.62, fan: 2.6, long: 0.52, sway: 0.5, folds: 6 },
    train: DOWN + 0.5,
  },
  leap: {
    hip: [0, 0.02], chest: [0.05, -0.25], head: [0.1, -0.45],
    arms: [[[0.25, -0.42], [0.42, -0.66]], [[-0.14, -0.4], [-0.32, -0.58]]],
    legs: [[[0.35, 0.06], [0.76, 0.12]], [[-0.34, 0.1], [-0.74, 0.04]]],
    skirt: { axis: DOWN + 0.35, fan: 2.8, long: 0.5, sway: 0.7, folds: 6 },
    train: Math.PI - 0.5,
  },
  spin: {
    hip: [0, 0], chest: [0, -0.27], head: [0, -0.47],
    arms: [[[0.23, -0.48], [0.07, -0.74]], [[-0.23, -0.48], [-0.07, -0.74]]],
    legs: [[[0.01, 0.34], [0, 0.74]], [[0.25, 0.22], [0.03, 0.36]]],
    skirt: { axis: DOWN, fan: TAU, long: 0.58, sway: 0.5, folds: 9, flat: true },
  },
  bow: {
    hip: [-0.12, -0.06], chest: [0.14, -0.14], head: [0.3, 0.02],
    arms: [[[0.3, 0.16], [0.46, 0.36]], [[0.02, -0.38], [-0.16, -0.6]]],
    legs: [[[0.12, 0.26], [0.04, 0.58]], [[-0.2, 0.3], [-0.5, 0.58]]],
    skirt: { axis: DOWN + 0.62, fan: 2.5, long: 0.62, sway: 0.3, folds: 7 },
    train: Math.PI - 0.7,
  },
  backbend: {
    hip: [0.06, 0], chest: [-0.03, -0.27], head: [-0.2, -0.4],
    arms: [[[-0.24, -0.56], [-0.52, -0.58]], [[0.18, -0.4], [0.42, -0.52]]],
    legs: [[[0.04, 0.34], [-0.04, 0.7]], [[0.32, 0.26], [0.52, 0.56]]],
    skirt: { axis: DOWN - 0.45, fan: 1.9, long: 0.6, sway: -0.6, folds: 6 },
    sleeve: 0.24,
  },
  ruffles: {
    hip: [0, -0.06], chest: [0.02, -0.32], head: [0.1, -0.51],
    arms: [[[0.25, -0.52], [0.2, -0.8]], [[-0.22, -0.26], [-0.07, -0.1]]],
    legs: [],
    skirt: { axis: DOWN + 0.2, fan: 1.55, long: 0.78, sway: 0.9, folds: 7 },
    train: DOWN + 0.5,
  },
  dive: {
    hip: [0, 0.04], chest: [0.04, -0.24], head: [0.03, -0.43],
    arms: [[[0.17, -0.56], [0.1, -0.86]], [[-0.1, -0.56], [0.0, -0.86]]],
    legs: [[[0.05, 0.38], [0.14, 0.74]], [[-0.08, 0.36], [-0.12, 0.72]]],
    skirt: { axis: DOWN, fan: 1.7, long: 0.66, sway: 0.4, folds: 6 },
    train: DOWN + 0.2,
  },
  melt: {
    hip: [0, 0.1], chest: [0.05, -0.13], head: [0.18, -0.24],
    arms: [[[0.24, 0.06], [0.32, 0.34]], [[-0.13, 0.04], [-0.24, 0.32]]],
    legs: [],
    skirt: { axis: DOWN, fan: 2.7, long: 0.68, sway: 0.15, folds: 8 },
  },
  swan: {
    hip: [-0.14, 0.18], chest: [0.12, 0.04], head: [0.32, 0.05],
    arms: [[[0.42, 0.24], [0.66, 0.3]], [[-0.04, -0.26], [-0.26, -0.5]]],
    legs: [[[0.24, 0.34], [0.72, 0.4]], [[-0.3, 0.4], [0.02, 0.44]]],
    skirt: { axis: Math.PI + 0.2, fan: 2.3, long: 0.56, sway: 0.5, folds: 6 },
    sleeve: 0.36,
  },
  reach: {
    hip: [0, 0], chest: [-0.02, -0.28], head: [0.06, -0.47],
    arms: [[[0.24, -0.38], [0.5, -0.34]], [[-0.22, -0.46], [-0.4, -0.7]]],
    legs: [[[0.05, 0.36], [0.02, 0.72]], [[-0.2, 0.3], [-0.42, 0.6]]],
    skirt: { axis: DOWN + 0.3, fan: 2, long: 0.6, sway: 0.8, folds: 6 },
    sleeve: 0.22,
  },
} satisfies Record<string, Pose>;

/** `second` colours every other fold. The folds behind the legs come first, those in front last. */
function drawDancer(pen: Pen, kit: Kit, pose: Pose, ink: Ink, second = ink, strength = 1) {
  const { hip, chest, head, arms, legs, skirt, sleeve = 0, train } = pose;
  const reach = skirt.long * mix(0.82, 1.18, kit.spread);
  const fan = skirt.flat ? TAU : skirt.fan * mix(0.7, 1.12, kit.spread);
  const folds = Array.from({ length: skirt.folds }, (_, i): Fold => {
    const t = skirt.flat ? i / skirt.folds : i / (skirt.folds - 1);
    const turn = skirt.flat ? t * TAU + 0.35 : skirt.axis + (t - 0.5) * fan;
    // A plate seen from the side
    const [dx, dy] = skirt.flat ? [Math.cos(turn), Math.sin(turn) * 0.3 + 0.1] : [Math.cos(turn), Math.sin(turn)];
    const long = reach * Math.hypot(dx, dy) * (0.86 + 0.14 * Math.cos(i * 2.4 + 0.6));
    return {
      at: hip, axis: Math.atan2(dy, dx), long,
      wide: skirt.flat ? reach * mix(0.3, 0.2, Math.abs(dx)) : reach * clamp((fan / skirt.folds) * 0.72, 0.17, 0.4),
      sway: skirt.flat ? skirt.sway * (dy > 0.1 ? 1 : -1) * 0.5 : skirt.sway * (0.6 + kit.spread * 0.8),
      roll: skirt.flat ? Math.sign(dx) || 1 : t < 0.25 ? -1 : t > 0.75 ? 1 : i % 2 ? 1 : -1,
    };
  });
  const front = (fold: Fold, i: number) => (skirt.flat ? Math.sin(((i / skirt.folds) * TAU + 0.35)) > 0 : i % 2 === 1);
  if (train !== undefined) for (const k of [0, 1]) {
    drawFold(pen, kit, k ? second : ink, { at: hip, axis: train + k * 0.3, long: reach * (1.75 - k * 0.3), wide: reach * 0.36, sway: skirt.sway * 1.5, roll: k ? 1 : -1 }, strength * 0.6);
  }
  folds.forEach((fold, i) => !front(fold, i) && drawFold(pen, kit, i % 4 < 2 ? ink : second, fold, strength));
  const body = lerpColor(kit.water, ink.solid, strength);
  const thread = { cloud: ink.cloud, solid: body };
  for (const [knee, foot] of legs) {
    pen.limb(body, [hip, knee, foot], [0.045, 0.03, 0.009], 0);
    const heading = Math.atan2(foot[1] - knee[1], foot[0] - knee[0]);
    if (strength === 1) wisp(pen, thread, foot, polar(0.08, heading, ...foot), polar(0.16, heading + 0.35, ...foot), 0.03, 1, 0.009);
  }
  folds.forEach((fold, i) => front(fold, i) && drawFold(pen, kit, i % 4 < 2 ? ink : second, fold, strength));
  // Body, then arms as threads and hands as drops
  const lean = Math.atan2(chest[1] - hip[1], chest[0] - hip[0]);
  pen.limb(body, [hip, between(hip, chest, 0.45), chest], [0.056, 0.042, 0.062], 0);
  pen.limb(body, [chest, between(chest, head, 0.7)], [0.024, 0.02], 0);
  arms.forEach(([elbowAt, hand], i) => {
    const shoulder = polar(0.05, lean + (i ? -1 : 1) * DOWN, ...between(chest, head, 0.12));
    if (sleeve) for (const k of [0.95, 0.68, 0.4, 0.12]) {
      drawFold(pen, kit, k === 0.4 ? second : ink, { at: k < 0.5 ? between(shoulder, elbowAt, k * 2) : between(elbowAt, hand, k * 2 - 1), axis: DOWN + (skirt.axis - DOWN) * 0.4, long: sleeve * (0.75 + k * 0.6) * mix(0.8, 1.2, kit.spread), wide: 0.11, root: 0.72, sway: skirt.sway * 1.3, roll: i ? -1 : 1 }, strength * 0.9);
    }
    pen.limb(body, [shoulder, elbowAt, hand], [0.026, 0.019, 0.01], 0);
    const heading = Math.atan2(hand[1] - elbowAt[1], hand[0] - elbowAt[0]);
    pen.disc(body, ...polar(0.012, heading, ...hand), 0.03, 0.015, heading);
    if (strength === 1) wisp(pen, thread, polar(0.03, heading, ...hand), polar(0.1, heading - 0.2, ...hand), polar(0.17, heading + 0.3, ...hand), 0.032, i ? -1 : 1, 0.009);
  });
  const face = Math.atan2(head[1] - chest[1], head[0] - chest[0]);
  pen.disc(body, ...head, 0.082, 0.07, face);
  pen.disc(body, ...polar(0.1, face - 0.75, ...head), 0.036);
  if (strength === 1) pen.arc(withAlpha(kit.water, 0.5), 0.012, ...head, 0.05, face + 0.6, face + 1.7);
}

/** A drop on its way down: the heavy tip first, a thread and two small rolls behind it */
function fallingDrop(pen: Pen, kit: Kit, ink: Ink, size: number, tail: number) {
  for (const side of [-1, 1]) drawFold(pen, kit, ink, { at: [0, size * 0.3], axis: -DOWN + side * 0.42, long: size * 1.9, wide: size * 0.5, sway: side * 0.7, roll: side });
  pen.curve(withAlpha(ink.solid, 0.75), 0.012, curl(size * 0.32, -tail, size * 0.3, 0.9, 1.2, 1).reverse().concat([[-size * 0.1, -tail * 0.5], [0, 0]]));
  pen.blob(ink.solid, [[0, -size * 0.5], [size * 0.2, size * 0.16], [size * 0.27, size * 0.45], [0, size * 0.72], [-size * 0.27, size * 0.45], [-size * 0.2, size * 0.16]], 0);
  pen.arc(withAlpha(kit.water, 0.6), size * 0.08, 0, size * 0.42, size * 0.14, 0.2, 1.4);
}

function goldFish(pen: Pen, kit: Kit) {
  const { look, gold } = kit;
  const fin = light(look, gold, 0.3);
  for (const [a, b, c] of [[-0.62, -0.3, -0.14], [-0.72, 0.02, 0.04], [-0.56, 0.3, 0.16]] as const) {
    pen.blob(withAlpha(fin, 0.8), [[-0.2, 0], [-0.36, b * 0.5 - 0.06], [a, b - 0.06], [a - 0.05, b + 0.03], [-0.4, c * 0.8 + 0.06]], 0.008);
    pen.curve(gold, 0.01, [[-0.22, 0], [-0.4, b * 0.55], [a + 0.04, b]]);
  }
  pen.blob(withAlpha(fin, 0.85), [[-0.14, -0.1], [-0.12, -0.27], [0.02, -0.25], [0.1, -0.11]], 0.01);
  pen.blob(gold, [[0.28, 0.01], [0.2, -0.09], [0.02, -0.145], [-0.16, -0.07], [-0.24, 0], [-0.15, 0.09], [0.04, 0.135], [0.2, 0.08]], 0.016);
  pen.blob(light(look, gold, 0.55), [[0.18, 0.08], [0.04, 0.125], [-0.12, 0.085], [0.02, 0.06]], 0);
  for (const [x, y] of [[-0.02, -0.05], [-0.1, -0.02], [-0.02, 0.03], [0.05, -0.09]] as const) pen.arc(deep(look, gold, 0.3), 0.01, x, y, 0.035, -1.2, 1.2);
  pen.blob(withAlpha(fin, 0.9), [[0.06, 0.06], [-0.02, 0.2], [-0.1, 0.17], [-0.02, 0.05]], 0.01);
  pen.ball(look.pale, 0.17, -0.03, 0.032, 0.032, 0, 0.01);
  pen.disc(look.ink, 0.178, -0.03, 0.017);
  pen.arc(deep(look, gold, 0.6), 0.01, 0.23, 0.02, 0.03, 0.6, 2.4);
}

type Act = (pen: Pen, kit: Kit, first: Ink, second: Ink) => void;

const solo = (pose: Pose, turn = 0, x = 0, y = 0, size = 1): Act => (pen, kit, first, second) => pen.at(x, y, size, (p) => drawDancer(p, kit, pose, first, second), turn);

const ACTS: Act[] = [
  solo(POSES.arabesque, 0, 0.08, 0),
  // Two colours meet and turn around each other
  (pen, kit, first, second) => {
    for (const [ink, side] of [[first, 1], [second, -1]] as const) {
      pen.curve(withAlpha(ink.solid, 0.55), 0.012, Array.from({ length: 26 }, (_, i) => [side * Math.cos(i * 0.42) * (0.3 + i * 0.012), 0.86 - i * 0.066]));
    }
    pen.at(-0.24, 0.02, 0.9, (p) => drawDancer(p, kit, { ...POSES.reach, skirt: { ...POSES.reach.skirt, sway: 1.1, axis: DOWN + 0.2 } }, first), -0.08);
    pen.at(0.24, 0.02, 0.9, (p) => drawDancer(p, kit, { ...POSES.reach, skirt: { ...POSES.reach.skirt, sway: 1.1, axis: DOWN + 0.2 } }, second), 0.08, true);
  },
  solo(POSES.leap, -0.12, 0, 0.02),
  solo(POSES.bow, 0, 0.04, 0.08),
  solo(POSES.spin),
  // One melts too early
  (pen, kit, first, second) => {
    drawDancer(pen, kit, POSES.melt, first, second);
    for (const [x, y, long, r] of [[-0.42, 0.5, 0.3, 0.05], [-0.12, 0.74, 0.22, 0.035], [0.2, 0.7, 0.32, 0.045], [0.46, 0.46, 0.24, 0.03]] as const) {
      pen.limb(withAlpha(first.solid, 0.75), [[x, y - 0.1], [x + 0.02, y + long * 0.4], [x, y + long]], [0.006, 0.009, r * 0.5], 0);
      pen.disc(first.solid, x, y + long, r * 0.62, r * 0.8);
    }
  },
  solo(POSES.ruffles, 0, 0, -0.04, 1.02),
  // The last act has a visitor
  (pen, kit, first, second) => {
    pen.at(-0.1, -0.02, 1, (p) => drawDancer(p, kit, POSES.backbend, first, second));
    pen.at(0.42, 0.3, 1.05, (p) => goldFish(p, kit), -0.16);
    drawFold(pen, kit, first, { at: [-0.05, -0.02], axis: DOWN - 0.4, long: 0.58, wide: 0.14, sway: -0.3, roll: 1 });
  },
  solo(POSES.swan, 0, 0.02, 0.02, 1.02),
  solo(POSES.dive, Math.PI - 0.5, 0, 0.02),
  solo({ ...POSES.leap, arms: POSES.spin.arms }, 0.24, 0, 0.02, 0.96),
];

const ECHOES: Pose[] = [POSES.spin, POSES.arabesque, POSES.ruffles, POSES.leap, POSES.backbend];

// scheme-mode: semantic
export const inkInWaterDancers: PatternGenerator = {
  name: 'ink-in-water-dancers',
  displayName: 'Ink in Water Dancers',
  description: 'Drops of ink fall into calm water and become dancers: a cloud is a skirt, a thread an arm, two colours turn around each other, one bows, one melts too early and a gold fish swims through the last act',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dancerSize = getParam(options, paramDefs, 'dancerSize');
    const spread = getParam(options, paramDefs, 'spread');
    const stage = getParam(options, paramDefs, 'stage');

    const look = lookOf(bg, fgColors);
    const { night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.345, 62);
    const [slideX, slideY, firstAct, firstInk, tilt] = rolls(forkRand(rand), 5);
    const actAt = forkPlaces(rand);
    const echoAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // ── Colours: ink is dark in light water and glows in dark water
    const water = toned(look, lerpColor(bg, near(look, 205, night ? 0.16 : 0.9), 0.35), night ? 0.12 : 0.95);
    const current = near(look, 205, night ? 0.5 : 0.55);
    const hues = single ? [brights[0], brights[1], brights[2]] : [...brights].sort((a, b) => lightness(a) - lightness(b)).slice(0, 5);
    const inks = hues.map((color): Ink => (night ? { cloud: toned(look, color, 0.72), solid: toned(look, color, 0.88) } : { cloud: toned(look, color, 0.46), solid: toned(look, color, 0.22) }));
    const kit: Kit = { look, inks, water, gold: near(look, 34, night ? 0.72 : 0.66), thin: night ? 0.24 : 0.25, spread };

    // ── Calm water in broad steps of tone, with slow light on it
    const [across, down] = [1.26, 1.62];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.5];
    const [from, to] = [Math.floor((-halfX - offX) / across) - 1, Math.ceil((halfX - offX) / across) + 1];
    const [top, bottom] = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 1];
    const swell = (level: number, phase: number) => Array.from({ length: (to - from + 1) * 4 }, (_, i): Dot => {
      const k = from * 4 + i;
      return [offX + (k * across) / 4, offY + level * down + 0.1 * Math.sin(k * 0.61 + phase) + 0.05 * Math.sin(k * 1.37 + phase * 2)];
    });
    pen.flat(water, -halfX, -halfY, halfX * 2, halfY * 2);
    for (let row = top; row <= bottom; row++) {
      for (const [level, thick, by] of [[-0.62, 0.62, 0.12], [-0.42, 0.24, 0.12]] as const) {
        pen.form(withAlpha(current, by), (c) => {
          const phase = row * 2.1 + slideX * 6 + level;
          const [upper, lower] = [swell(row + level, phase), swell(row + level + thick, phase + 1.3).reverse()];
          traceSmooth(c, [...upper, ...lower]);
        }, 0);
      }
    }

    const cells: { x: number; y: number; row: number; col: number }[] = [];
    for (let row = top; row <= bottom; row++) for (let col = from; col <= to; col++) {
      cells.push({ row, col, x: offX + (col + wrapIndex(row, 2) * 0.5) * across, y: offY + row * down + (wrapIndex(col, 2) - 0.5) * 0.22 });
    }
    const inkOf = (index: number) => nth(inks, index + Math.floor(firstInk * 5));
    // Between the dancers: echoes of them far behind, drops on their way down, small fish
    for (const { x, y, row, col } of cells) {
      const own = rolls(echoAt(row, col), 6);
      const id = col * 3 + row * 5 + Math.floor(tilt * 7);
      const [gapX, gapY] = [x + across * 0.5, y - 0.04 + (own[1] - 0.5) * 0.12];
      if (own[0] < stage) pen.at(gapX, gapY, 0.5, (p) => drawDancer(p, kit, nth(ECHOES, id), inkOf(id + 2), inkOf(id + 2), night ? 0.36 : 0.3), 0, own[2] < 0.5);
      if (own[3] >= stage) continue;
      if (wrapIndex(id, 7) === 3) pen.at(gapX + (own[4] - 0.5) * 0.2, y + 0.62, 0.42, (p) => goldFish(p, kit), (own[5] - 0.5) * 0.4, own[2] < 0.5);
      else pen.at(gapX + (own[4] < 0.5 ? -0.24 : 0.24), y - 0.56 + own[5] * 0.12, 1, (p) => fallingDrop(p, kit, inkOf(id), 0.085 + own[1] * 0.045, 0.3 + own[2] * 0.12));
    }
    for (const { x, y, row, col } of cells) {
      const own = rolls(actAt(row, col), 4);
      const id = col + row * 4 + Math.floor(firstAct * ACTS.length);
      const [a, b] = [inkOf(id), inkOf(id + 1 + Math.floor(own[1] * 2))];
      const doubled = own[2] < 0.6 || nth(ACTS, id) === ACTS[1];
      pen.at(x, y, 0.88 * dancerSize ** 0.9, (p) => nth(ACTS, id)(p, kit, a, doubled ? b : a), (own[3] - 0.5) * 0.14, own[0] < 0.5);
    }
    ctx.restore();
  },
};
