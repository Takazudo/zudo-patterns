import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'catSize', label: 'Cat Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tilt', label: 'Tilt', min: 6, max: 30, step: 1, defaultValue: 16 },
  { type: 'slider', key: 'circus', label: 'Circus (acts and props)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.75 }),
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
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

// ── Cats. One unit is about as high as a cat that sits. ─────────

interface Fur {
  base: string;
  mark: string;
  second: string;
  belly: string;
  /** Ears, paws and the end of the tail */
  tips: string;
  kind: 'plain' | 'tabby' | 'patches' | 'spots' | 'mask' | 'bib';
  eye: string;
  pink: string;
  line: string;
  shade: string;
}

function paw(pen: Pen, fur: Fur, x: number, y: number, r = 0.062, turn = 0) {
  pen.at(x, y, r, (p) => {
    p.form(fur.tips, (c) => c.ellipse(0.15, 0, 1.32, 0.86, 0, 0, TAU), 0.17, fur.line);
    for (const k of [0.45, 0.95]) p.line(fur.tips === fur.line ? pen.look.pale : fur.line, 0.13, [k, 0.02], [k + 0.08, 0.56]);
  }, turn);
}

// ── Cats cut from flat paper. Heights in a field run from -1 to 1. ─────────

/** The colours of one field */
interface Inks {
  field: string;
  /** The two halves of a cat */
  cat: string;
  half: string;
  /** Props: the loud one, the other one, and the one that stands out most */
  loud: string;
  other: string;
  strong: string;
  /** A tone that hardly leaves the field */
  hush: string;
  eye: string;
}

interface Stage {
  ctx: Ctx;
  inks: Inks;
  /** Pixels per unit */
  pixel: number;
  /** Extra props, from 0 to 1 */
  circus: number;
}

function cut({ ctx }: Stage, color: string, ...points: Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const point of points) ctx.lineTo(...point);
  ctx.closePath();
  ctx.fill();
}

function disc({ ctx }: Stage, color: string, x: number, y: number, r: number, from = 0, to = TAU) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, from, to);
  ctx.fill();
}

/** A straight or bent bar with cut ends */
function bar({ ctx, pixel }: Stage, color: string, width: number, ...points: Dot[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(width, 1 / pixel);
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  ctx.miterLimit = 3;
  ctx.beginPath();
  for (const point of points) ctx.lineTo(...point);
  ctx.stroke();
}

function hoop({ ctx, pixel }: Stage, color: string, width: number, x: number, y: number, r: number, from = 0, to = TAU) {
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(width, 1 / pixel);
  ctx.lineCap = 'butt';
  ctx.beginPath();
  ctx.arc(x, y, r, from, to);
  ctx.stroke();
}

function rays(stage: Stage, color: string, x: number, y: number, near: number, far: number, count: number, from = 0, to = TAU) {
  const step = (to - from) / count;
  for (let i = 0; i < count; i++) {
    const a = from + (i + 0.5) * step;
    cut(stage, color, polar(near, a - step * 0.12, x, y), polar(far, a - step * 0.27, x, y), polar(far, a + step * 0.27, x, y), polar(near, a + step * 0.12, x, y));
  }
}

function placed(stage: Stage, x: number, y: number, size: number, turn: number, draw: (stage: Stage) => void, mirror = false) {
  const { ctx } = stage;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(mirror ? -size : size, size);
  draw({ ...stage, pixel: stage.pixel * size });
  ctx.restore();
}

type Mood = 'proud' | 'shout' | 'calm' | 'strain';
type Hat = 'top' | 'cone' | 'none';

const FACE: readonly Dot[] = [[-1, -0.1], [-0.96, -1.3], [-0.36, -0.82], [0.36, -0.82], [0.96, -1.3], [1, -0.1], [0.72, 0.55], [0.24, 0.84], [-0.24, 0.84], [-0.72, 0.55]];

/** A head with a radius of about one, its middle at the origin */
function face(stage: Stage, mood: Mood, hat: Hat) {
  const { inks: { cat, half, eye, loud, strong }, pixel } = stage;
  cut(stage, cat, ...FACE);
  cut(stage, half, [0, -0.82], ...FACE.slice(3, 8), [0, 0.84]);
  if (pixel > 16) for (const s of [-1, 1]) cut(stage, loud, [s * 0.86, -1.02], [s * 0.82, -0.62], [s * 0.54, -0.79]);
  for (const s of [-1, 1]) {
    if (mood === 'calm') bar(stage, eye, 0.13, [s * 0.18, -0.04], [s * 0.42, 0.1], [s * 0.7, -0.08]);
    else {
      cut(stage, eye, [s * 0.14, 0.06], [s * 0.34, -0.24], [s * 0.76, -0.34], [s * 0.6, 0.04]);
      if (pixel > 11) cut(stage, s < 0 ? cat : half, [s * 0.4, -0.3], [s * 0.54, -0.32], [s * 0.5, 0.08], [s * 0.38, 0.08]);
    }
  }
  cut(stage, loud, [-0.17, 0.2], [0.17, 0.2], [0, 0.4]);
  if (mood === 'shout') cut(stage, loud, [-0.34, 0.46], [0.34, 0.46], [0.2, 0.78], [-0.2, 0.78]);
  else if (pixel > 20) bar(stage, eye, 0.06, [-0.3, mood === 'strain' ? 0.62 : 0.5], [0, mood === 'strain' ? 0.5 : 0.62], [0.3, mood === 'strain' ? 0.62 : 0.5]);
  if (pixel > 17) for (const s of [-1, 1]) for (const k of [0, 1]) bar(stage, s < 0 ? cat : half, 0.045, [s * 0.7, 0.26 + k * 0.14], [s * 1.5, 0.12 + k * 0.32]);
  if (hat === 'top') {
    cut(stage, strong, [-0.62, -0.74], [-0.54, -1.72], [0.66, -1.86], [0.62, -0.8]);
    cut(stage, loud, [-0.6, -0.92], [-0.58, -1.16], [0.63, -1.22], [0.62, -0.98]);
    cut(stage, strong, [-1.02, -0.62], [-1, -0.8], [1, -0.92], [1.02, -0.74]);
  } else if (hat === 'cone') {
    cut(stage, loud, [-0.5, -0.72], [0.12, -2.05], [0.5, -0.76]);
    cut(stage, strong, [-0.29, -1.17], [-0.12, -1.53], [0.25, -1.55], [0.36, -1.2]);
  }
}

interface Pose {
  hip: Dot;
  neck: Dot;
  /** Half widths of the body at both ends */
  wide?: readonly [number, number];
  /** Where the paws are, and to which side the joint bends */
  arms?: readonly (readonly [paw: Dot, side: number])[];
  legs?: readonly (readonly [paw: Dot, side: number])[];
  tail?: readonly Dot[];
  head?: Dot;
  r?: number;
  turn?: number;
  mood?: Mood;
  hat?: Hat;
  dress?: 'stripes' | 'coat' | 'ruff';
}

function acrobat(stage: Stage, { hip, neck, wide = [0.12, 0.1], arms = [], legs = [], tail, head, r = 0.17, turn = 0, mood = 'proud', hat = 'none', dress }: Pose) {
  const { inks: { cat, half, loud, other, strong, field }, ctx } = stage;
  const long = Math.hypot(neck[0] - hip[0], neck[1] - hip[1]);
  const [ux, uy] = [(neck[0] - hip[0]) / long, (neck[1] - hip[1]) / long];
  /** Along the body from hip to neck, and across it */
  const at = (t: number, across: number): Dot => [hip[0] + ux * long * t - uy * across, hip[1] + uy * long * t + ux * across];
  const thick = Math.min(...wide) * 0.72 + 0.022;
  if (tail) {
    ctx.beginPath();
    traceSmooth(ctx, [at(0.08, 0), ...tail], false);
    ctx.strokeStyle = cat;
    ctx.lineWidth = thick * 0.72;
    ctx.lineCap = 'butt';
    ctx.stroke();
    // Rings on the tail
    ctx.setLineDash([thick * 0.34, thick * 0.9]);
    ctx.strokeStyle = half;
    ctx.stroke();
    ctx.setLineDash([]);
  }
  const limb = (from: Dot, [to, side]: readonly [Dot, number], color: string, length: number) => {
    const joint = elbow(from, to, length, length, side);
    bar(stage, color, thick, from, joint, to);
    disc(stage, color, ...joint, thick / 2);
    const lean = Math.atan2(to[1] - joint[1], to[0] - joint[0]);
    placed(stage, to[0], to[1], 1, lean, (s) => cut(s, dress === 'coat' ? strong : color === cat ? half : cat, [-thick * 0.35, -thick * 0.62], [thick * 0.5, -thick * 0.62], [thick * 0.5, thick * 0.62], [-thick * 0.35, thick * 0.62]));
  };
  const reach = (from: Dot, to: Dot) => Math.max(0.19, Math.hypot(to[0] - from[0], to[1] - from[1]) * 0.52);
  legs.forEach((leg, i) => {
    const from = at(0.1, wide[0] * (i % 2 ? 0.55 : -0.55));
    limb(from, leg, i % 2 ? half : cat, reach(from, leg[0]));
  });
  const armOf = (i: number) => {
    const from = at(0.88, wide[1] * (i % 2 ? 0.8 : -0.8));
    limb(from, arms[i], i % 2 ? half : cat, reach(from, arms[i][0]));
  };
  arms.forEach((_, i) => i % 2 && armOf(i));
  // The body: two halves that meet on the axis
  cut(stage, cat, at(-0.06, -wide[0]), at(1.04, -wide[1]), at(1.04, 0), at(-0.06, 0));
  cut(stage, half, at(-0.06, wide[0]), at(1.04, wide[1]), at(1.04, 0), at(-0.06, 0));
  const w = (t: number) => mix(wide[0], wide[1], t);
  if (dress === 'stripes') for (const t of [0.12, 0.38, 0.64, 0.9]) cut(stage, loud, at(t, -w(t)), at(t + 0.12, -w(t + 0.12)), at(t + 0.12, w(t + 0.12)), at(t, w(t)));
  if (dress === 'coat') {
    cut(stage, loud, at(-0.3, -wide[0] * 1.5), at(1.04, -wide[1] * 1.08), at(1.04, -wide[1] * 0.2), at(0.3, 0), at(-0.18, -wide[0] * 0.3));
    cut(stage, loud, at(-0.3, wide[0] * 1.5), at(1.04, wide[1] * 1.08), at(1.04, wide[1] * 0.2), at(0.3, 0), at(-0.18, wide[0] * 0.3));
    for (const t of [0.42, 0.64]) disc(stage, field, ...at(t, wide[1] * 0.42), 0.02);
  }
  arms.forEach((_, i) => i % 2 || armOf(i));
  const [hx, hy] = head ?? at(1 + (r * 0.8) / long, 0);
  if (dress === 'ruff') placed(stage, ...at(1.02, 0), wide[1] + 0.09, Math.atan2(uy, ux) + Math.PI / 2, (s) => {
    for (let k = 0; k < 6; k++) cut(s, k % 2 ? loud : other, [-1 + k / 3, -0.18], [-1 + (k + 1) / 3, -0.18], [-1.12 + (k + 0.5) * 0.373, 0.42]);
  });
  placed(stage, hx, hy, r, turn, (s) => face(s, mood, hat));
}

// ── Acts ─────────

interface Act {
  /** Lies on the field before the grain */
  ground?: (stage: Stage) => void;
  play: (stage: Stage) => void;
}

/** A band across the field, `low` and `high` at its edges. It goes on beyond them, because small cats leave room at the sides. */
const slab = (stage: Stage, color: string, low: number, high: number, thick: number, wide = 1.1) => {
  const [a, b] = [mix(low, high, -0.2), mix(low, high, 1.2)];
  cut(stage, color, [-wide * 1.4, a], [wide * 1.4, b], [wide * 1.4, b + thick], [-wide * 1.4, a + thick]);
};

const SQUARE_ACTS: readonly Act[] = [
  // A strong cat lifts a circle
  {
    ground: (s) => cut(s, s.inks.hush, [-1.1, 1.1], [-1.1, -0.2], [1.1, 1.1]),
    play: (s) => {
      const { strong, loud } = s.inks;
      slab(s, loud, 0.8, 0.8, 0.4);
      acrobat(s, { hip: [0, 0.36], neck: [0, 0.0], wide: [0.13, 0.27], arms: [[[-0.4, -0.38], -1], [[0.4, -0.38], 1]], legs: [[[-0.27, 0.77], 1], [[0.27, 0.77], -1]], tail: [[0.3, 0.42], [0.52, 0.5], [0.6, 0.3], [0.5, 0.16]], head: [0, -0.13], r: 0.175, mood: 'strain', dress: 'stripes' });
      disc(s, strong, 0, -0.68, 0.4);
      disc(s, s.inks.other, 0, -0.68, 0.4, -0.9, 0.7);
      disc(s, strong, 0, -0.68, 0.27);
    },
  },
  // Through a ring of rays
  {
    ground: (s) => rays(s, s.inks.loud, 0.02, -0.02, 0.3, 1.9, 15),
    play: (s) => {
      const { strong, other } = s.inks;
      // The ring from the side: its far half behind the cat, its near half in front
      const ring = (color: string, width: number, more: number, from: number) => placed(s, 0.02, -0.02, 1, 0.2, ({ ctx, pixel }) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(width, 1 / pixel);
        ctx.lineCap = 'butt';
        ctx.beginPath();
        ctx.ellipse(0, 0, 0.3 + more, 0.74 + more, 0, from, from + Math.PI);
        ctx.stroke();
      });
      if (s.circus > 0.5) ring(other, 0.05, 0.1, -Math.PI / 2);
      ring(strong, 0.12, 0, -Math.PI / 2);
      acrobat(s, { hip: [-0.36, 0.16], neck: [0.36, -0.14], wide: [0.19, 0.17], arms: [[[0.9, -0.56], 1], [[0.98, 0], -1]], legs: [[[-0.92, 0.42], 1], [[-0.76, 0.66], 1]], tail: [[-0.68, 0.0], [-0.88, -0.24], [-0.74, -0.5], [-0.54, -0.46]], head: [0.6, -0.32], r: 0.27, turn: 0.1, dress: 'stripes' });
      ring(strong, 0.12, 0, Math.PI / 2);
      if (s.circus > 0.5) ring(other, 0.05, 0.1, Math.PI / 2);
    },
  },
  // On a bar
  {
    ground: (s) => disc(s, s.inks.hush, 0.35, -0.3, 0.62),
    play: (s) => {
      const { loud, strong, other } = s.inks;
      cut(s, strong, [-0.02, 0.62], [0.34, 1.1], [-0.4, 1.1]);
      slab(s, loud, 0.78, 0.26, 0.17);
      acrobat(s, { hip: [0.02, 0.06], neck: [0.06, -0.3], wide: [0.13, 0.1], arms: [[[-0.52, -0.42], -1], [[0.5, -0.56], 1]], legs: [[[0.02, 0.5], -1], [[0.46, 0.12], -1]], tail: [[-0.24, 0.2], [-0.5, 0.14], [-0.6, -0.1]], r: 0.19, turn: 0.12, hat: 'cone' });
      disc(s, other, -0.54, -0.62, 0.32, Math.PI * 0.92, Math.PI * 1.92);
      disc(s, strong, -0.54, -0.62, 0.32, Math.PI * 1.25, Math.PI * 1.58);
      bar(s, strong, 0.035, [-0.52, -0.38], [-0.55, -0.66]);
    },
  },
  // The ringmaster
  {
    ground: (s) => cut(s, s.inks.hush, [-1.1, 1.1], [-1.1, 0.5], [1.1, 0.86], [1.1, 1.1]),
    play: (s) => {
      const { loud, other, strong } = s.inks;
      const mouth: Dot = [0, -0.27];
      for (const [k, a] of [-0.62, -0.32, -0.02].entries()) if (k === 1 || s.circus > 0.3) cut(s, k === 1 ? strong : other, polar(0.5, a - 0.05, ...mouth), polar(1.8, a - 0.1, ...mouth), polar(1.8, a + 0.1, ...mouth), polar(0.5, a + 0.05, ...mouth));
      acrobat(s, { hip: [-0.46, 0.34], neck: [-0.42, -0.1], wide: [0.15, 0.17], arms: [[[0.02, -0.18], -1], [[-0.86, 0.22], 1]], legs: [[[-0.68, 0.84], 1], [[-0.2, 0.86], -1]], tail: [[-0.76, 0.5], [-0.96, 0.36], [-0.88, 0.1]], head: [-0.4, -0.3], r: 0.25, turn: -0.16, mood: 'shout', hat: 'top', dress: 'coat' });
      cut(s, loud, [-0.22, -0.23], [0.42, -0.72], [0.62, -0.18], [-0.18, -0.13]);
      cut(s, strong, [0.36, -0.7], [0.44, -0.76], [0.68, -0.16], [0.6, -0.14]);
    },
  },
  // Juggler
  {
    ground: (s) => cut(s, s.inks.hush, [-1.1, 1.1], [0, -0.1], [1.1, 1.1]),
    play: (s) => {
      const { loud, other, strong } = s.inks;
      const count = 3 + Math.round(s.circus * 4);
      for (let i = 0; i < count; i++) {
        const a = Math.PI * (1.06 + (0.88 * i) / (count - 1));
        disc(s, [loud, strong, other][i % 3], ...polar(0.68, a, 0, 0.06), i % 3 ? 0.1 : 0.14);
      }
      slab(s, strong, 0.92, 0.84, 0.4);
      acrobat(s, { hip: [0, 0.46], neck: [0, 0.1], wide: [0.15, 0.12], arms: [[[-0.5, 0.06], 1], [[0.5, 0.04], -1]], legs: [[[-0.2, 0.86], 1], [[0.2, 0.84], -1]], tail: [[0.3, 0.6], [0.58, 0.6], [0.66, 0.38]], r: 0.2, dress: 'ruff', hat: 'none' });
    },
  },
  // On the ball
  {
    ground: (s) => rays(s, s.inks.hush, 0, 0.42, 0.5, 2.2, 13),
    play: (s) => {
      const { loud, other, strong } = s.inks;
      disc(s, loud, 0, 0.52, 0.48);
      disc(s, strong, 0, 0.52, 0.48, -0.5, 0.35);
      disc(s, other, 0, 0.52, 0.48, Math.PI - 0.5, Math.PI + 0.35);
      acrobat(s, { hip: [-0.24, -0.2], neck: [0.24, -0.28], wide: [0.13, 0.12], arms: [[[0.14, 0.05], 1], [[0.34, 0.1], -1]], legs: [[[-0.3, 0.12], 1], [[-0.12, 0.05], -1]], tail: [[-0.42, -0.3], [-0.6, -0.52], [-0.44, -0.74], [-0.24, -0.66]], head: [0.42, -0.46], r: 0.2, hat: 'cone' });
    },
  },
  // A very small cat holds up the whole poster
  {
    play: (s) => {
      const { loud, other, strong, hush } = s.inks;
      cut(s, strong, [-1.5, -1.8], [1.5, -1.8], [1.5, -0.212], [-1.5, 0.628]);
      disc(s, loud, 0.3, -0.5, 0.46);
      cut(s, other, [-0.86, -0.98], [-0.52, -1.02], [0.16, 0.12], [-0.16, 0.2]);
      bar(s, hush, 0.05, [-0.5, 0.2], [1.5, -0.375]);
      acrobat(s, { hip: [-0.12, 0.74], neck: [-0.12, 0.56], wide: [0.07, 0.07], arms: [[[-0.28, 0.32], -1], [[0.04, 0.24], 1]], legs: [[[-0.24, 0.96], 1], [[0, 0.96], -1]], tail: [[0.06, 0.82], [0.2, 0.8], [0.24, 0.66]], head: [-0.12, 0.45], r: 0.115, mood: 'strain' });
      slab(s, loud, 0.97, 0.97, 0.2);
    },
  },
  // The star of the poster
  {
    ground: (s) => rays(s, s.inks.loud, 0, 0.25, 0.2, 2.2, 16),
    play: (s) => {
      const { loud, other } = s.inks;
      placed(s, 0, 1.02, 1, 0, (p) => {
        for (let k = 0; k < 8; k++) cut(p, k % 2 ? loud : other, polar(0.3, Math.PI + (k * Math.PI) / 8), polar(0.86, Math.PI + (k * Math.PI) / 8), polar(0.98, Math.PI + ((k + 0.5) * Math.PI) / 8), polar(0.86, Math.PI + ((k + 1) * Math.PI) / 8), polar(0.3, Math.PI + ((k + 1) * Math.PI) / 8));
      });
      placed(s, 0.02, 0.18, 0.58, -0.08, (p) => face(p, 'proud', 'top'));
    },
  },
  // One wheel
  {
    ground: (s) => cut(s, s.inks.hush, [-1.1, -1.1], [0.5, -1.1], [-0.4, 1.1], [-1.1, 1.1]),
    play: (s) => {
      const { loud, strong } = s.inks;
      slab(s, strong, 0.7, 0.98, 0.1);
      hoop(s, loud, 0.09, 0.02, 0.5, 0.29);
      for (let k = 0; k < 4; k++) bar(s, loud, 0.025, polar(0.27, (k * Math.PI) / 4 + 0.2, 0.02, 0.5), polar(-0.27, (k * Math.PI) / 4 + 0.2, 0.02, 0.5));
      bar(s, strong, 0.05, [0.02, 0.5], [-0.02, 0.06]);
      acrobat(s, { hip: [-0.02, 0.0], neck: [0.04, -0.34], wide: [0.14, 0.11], arms: [[[-0.46, -0.52], -1], [[0.54, -0.3], 1]], legs: [[[-0.1, 0.44], 1], [[0.15, 0.58], -1]], tail: [[-0.26, 0.04], [-0.5, -0.04], [-0.52, -0.24]], r: 0.2, turn: 0.1, dress: 'stripes', hat: 'cone' });
    },
  },
  // Trapeze
  {
    ground: (s) => disc(s, s.inks.loud, -0.1, 0.12, 0.72),
    play: (s) => {
      const { strong, other } = s.inks;
      for (const x of [-0.34, 0.34]) bar(s, strong, 0.03, [x + 0.85, -2.02], [x, -0.52]);
      acrobat(s, { hip: [-0.02, -0.18], neck: [-0.14, 0.24], wide: [0.13, 0.11], arms: [[[0.2, 0.74], -1], [[-0.56, 0.66], 1]], legs: [[[0.16, -0.55], -1], [[-0.16, -0.55], 1]], tail: [[0.26, -0.18], [0.5, -0.02], [0.44, 0.22]], head: [-0.19, 0.42], r: 0.2, turn: Math.PI + 0.25 });
      bar(s, other, 0.075, [-0.44, -0.55], [0.44, -0.49]);
      if (s.circus > 0.4) disc(s, strong, 0.24, 0.9, 0.13);
    },
  },
  // Three on each other
  {
    ground: (s) => cut(s, s.inks.loud, [-0.75, 1.1], [0.1, -1.1], [0.95, 1.1]),
    play: (s) => {
      const base = (k: number): Pose => ({ hip: [0, -0.34], neck: [0, -0.66], wide: [0.17, 0.14], arms: [[[-0.3, -1.06], -1], [[0.3, -1.06], 1]], legs: [[[k ? -0.4 : -0.2, -0.02], 1], [[k ? 0.4 : 0.2, -0.02], -1]], tail: k % 2 ? [[-0.3, -0.24], [-0.56, -0.3], [-0.6, -0.54]] : [[0.3, -0.24], [0.56, -0.3], [0.6, -0.54]], r: 0.2, mood: k ? 'proud' : 'strain', hat: k === 2 ? 'cone' : 'none', dress: k ? 'ruff' : 'stripes' });
      slab(s, s.inks.strong, 0.92, 0.92, 0.3);
      placed(s, 0, 0.92, 0.72, 0, (p) => acrobat(p, base(0)));
      placed(s, 0, 0.14, 0.54, 0, (p) => acrobat(p, base(1)));
      placed(s, 0, -0.45, 0.38, 0, (p) => acrobat(p, { ...base(2), arms: [[[-0.52, -0.94], -1], [[0.52, -0.94], 1]] }));
    },
  },
];

const WIDE_ACTS: readonly Act[] = [
  // A row marches up a wedge
  {
    play: (s) => {
      const { loud, strong, other } = s.inks;
      cut(s, loud, [-2.8, 1.123], [2.8, -0.023], [2.8, 1.2], [-2.8, 1.2]);
      cut(s, strong, [-2.8, 1.086], [2.8, 0.564], [2.8, 1.2], [-2.8, 1.2]);
      for (let k = 0; k < 6; k++) {
        const x = -1.72 + k * 0.62 + k * k * 0.016;
        const step = k % 2 ? 0.1 : -0.1;
        placed(s, x, 0.91 - (x + 1.75) * 0.205, 0.7 + k * 0.085, -0.03, (p) => {
          acrobat(p, { hip: [-0.02, -0.36], neck: [0.03, -0.68], wide: [0.13, 0.1], arms: [[[0.28, -0.72 - step], 1], [[-0.2, -0.38 + step], 1]], legs: [[[0.14 + step, -0.02], -1], [[-0.16 - step, 0], -1]], tail: [[-0.24, -0.34], [-0.38, -0.5], [-0.32, -0.72]], r: 0.175, hat: k === 5 ? 'top' : 'none', dress: k % 2 ? 'stripes' : undefined });
          if (k === 5) bar(p, other, 0.045, [0.18, -0.4], [0.42, -1.16]);
          else if (k === 2) {
            cut(p, strong, [0.18, -0.6], [0.44, -0.66], [0.5, -0.36], [0.24, -0.3]);
            bar(p, other, 0.05, [0.19, -0.55], [0.45, -0.61]);
          }
        });
      }
    },
  },
  // Seesaw
  {
    ground: (s) => rays(s, s.inks.hush, 0, 0.7, 0.4, 3, 11, Math.PI, TAU),
    play: (s) => {
      const { loud, strong, other } = s.inks;
      cut(s, strong, [0.1, 0.42], [0.5, 1.1], [-0.3, 1.1]);
      cut(s, loud, [-1.86, 0.84], [1.8, 0.04], [1.84, 0.2], [-1.82, 1]);
      acrobat(s, { hip: [-1.18, 0.34], neck: [-1.14, -0.12], wide: [0.36, 0.3], arms: [[[-1.72, -0.46], -1], [[-0.56, -0.5], 1]], legs: [[[-1.5, 0.74], 1], [[-0.84, 0.6], -1]], tail: [[-1.6, 0.48], [-1.86, 0.3], [-1.8, 0.04]], head: [-1.12, -0.34], r: 0.3, dress: 'stripes' });
      acrobat(s, { hip: [1.42, -0.4], neck: [1.36, -0.6], wide: [0.075, 0.07], arms: [[[1.12, -0.78], -1], [[1.6, -0.84], 1]], legs: [[[1.28, -0.18], 1], [[1.62, -0.2], -1]], tail: [[1.6, -0.42], [1.74, -0.52]], r: 0.13, turn: -0.2, mood: 'shout' });
      if (s.circus > 0.35) for (const k of [0, 1, 2]) bar(s, other, 0.04, [1.26 + k * 0.16, 0.02 - k * 0.03], [1.24 + k * 0.17, -0.1 - (k % 2) * 0.05]);
    },
  },
  // Two on a rope
  {
    ground: (s) => cut(s, s.inks.loud, [-2.2, -1.1], [-0.3, -1.1], [1.3, 1.1], [-0.6, 1.1]),
    play: (s) => {
      const { strong, other } = s.inks;
      slab(s, strong, 0.94, 0.46, 0.055, 2.2);
      bar(s, other, 0.05, [-1.86, 0.32], [0.14, -0.16]);
      acrobat(s, { hip: [-0.9, 0.3], neck: [-0.86, -0.08], wide: [0.15, 0.12], arms: [[[-1.2, 0.17], -1], [[-0.5, 0.0], 1]], legs: [[[-1.1, 0.81], 1], [[-0.66, 0.72], -1]], tail: [[-1.16, 0.36], [-1.42, 0.5], [-1.54, 0.3]], r: 0.21, hat: 'cone', dress: 'ruff' });
      hoop(s, strong, 0.07, 1.12, 0.33, 0.23);
      bar(s, strong, 0.04, [1.12, 0.33], [1.1, 0]);
      acrobat(s, { hip: [1.1, -0.04], neck: [1.14, -0.34], wide: [0.12, 0.1], arms: [[[0.72, -0.5], -1], [[1.58, -0.48], 1]], legs: [[[1.0, 0.28], 1], [[1.24, 0.38], -1]], tail: [[0.86, 0.02], [0.66, -0.06]], r: 0.18, turn: 0.1 });
    },
  },
  // The cannon
  {
    ground: (s) => cut(s, s.inks.loud, [-1.2, 0.34], [2.2, -1.3], [2.2, 0.5]),
    play: (s) => {
      const { strong, other } = s.inks;
      cut(s, strong, [-1.9, 0.42], [-0.72, -0.12], [-0.5, 0.32], [-1.66, 0.88]);
      cut(s, other, [-0.86, -0.12], [-0.7, -0.2], [-0.42, 0.36], [-0.58, 0.44]);
      disc(s, other, -1.36, 0.7, 0.3);
      disc(s, strong, -1.36, 0.7, 0.13);
      acrobat(s, { hip: [0.36, -0.1], neck: [0.88, -0.32], wide: [0.13, 0.12], arms: [[[1.5, -0.68], 1], [[1.52, -0.42], 1]], legs: [[[-0.16, -0.02], 1], [[-0.1, 0.22], 1]], tail: [[0.14, 0.1], [0.04, 0.38], [0.24, 0.52]], head: [1.06, -0.42], r: 0.23, turn: 0.24, hat: 'none', dress: 'stripes' });
      if (s.circus > 0.35) for (const [x, y, r] of [[1.62, 0.42, 0.12], [1.3, 0.72, 0.08], [0.7, 0.74, 0.14]]) disc(s, r > 0.1 ? strong : other, x, y, r);
    },
  },
  // The longest cat, on three drums
  {
    ground: (s) => disc(s, s.inks.hush, 1.0, -0.3, 0.8),
    play: (s) => {
      const { loud, other, strong } = s.inks;
      for (const [k, x] of [-1.16, 0, 1.16].entries()) {
        cut(s, k === 1 ? strong : loud, [x - 0.36, 0.56], [x + 0.36, 0.56], [x + 0.26, 1.1], [x - 0.26, 1.1]);
        cut(s, other, [x - 0.4, 0.46], [x + 0.4, 0.46], [x + 0.37, 0.58], [x - 0.37, 0.58]);
      }
      acrobat(s, { hip: [-1.1, 0.16], neck: [1.0, 0.06], wide: [0.17, 0.16], arms: [[[0.98, 0.42], -1], [[1.3, 0.42], -1]], legs: [[[-1.3, 0.42], 1], [[-0.98, 0.42], 1]], tail: [[-1.5, 0.0], [-1.72, -0.34], [-1.5, -0.62], [-1.24, -0.52]], head: [1.26, -0.24], r: 0.3, mood: 'calm', dress: 'stripes' });
      placed(s, -0.04, -0.06, 0.52, 0, (p) => acrobat(p, { hip: [0, -0.36], neck: [0.02, -0.7], wide: [0.15, 0.12], arms: [[[-0.4, -1], -1], [[0.42, -1.02], 1]], legs: [[[-0.18, -0.02], 1], [[0.18, -0.02], -1]], tail: [[-0.3, -0.3], [-0.52, -0.46]], r: 0.22, hat: 'top' }));
    },
  },
];

/** Fields without a cat: circles, bars and wedges alone */
const PAUSES: readonly ((stage: Stage) => void)[] = [
  (s) => {
    disc(s, s.inks.loud, 0.1, 0, 0.66);
    slab(s, s.inks.strong, 0.3, -0.5, 0.2);
  },
  (s) => rays(s, s.inks.loud, -1, 1, 0.3, 3, 7, -Math.PI / 2, 0),
  (s) => {
    for (const k of [0, 1, 2, 3]) slab(s, k % 2 ? s.inks.other : s.inks.loud, -0.8 + k * 0.48, -1.2 + k * 0.48, 0.24);
  },
  (s) => {
    cut(s, s.inks.strong, [-1.1, 1.1], [0.9, -0.8], [1.1, 1.1]);
    disc(s, s.inks.loud, -0.42, -0.42, 0.34);
  },
];

/** Left, top, width and height in a block of 7 × 4 */
const FIELDS: readonly (readonly [number, number, number, number])[] = [[0, 0, 3, 3], [3, 0, 2, 1], [5, 0, 1, 1], [6, 0, 1, 1], [3, 1, 2, 2], [5, 1, 2, 2], [0, 3, 2, 1], [2, 3, 1, 1], [3, 3, 2, 1], [5, 3, 1, 1], [6, 3, 1, 1]];
/** Colours of the fields, so that neighbours differ: paper, black, red, the other one */
const HUES = [0, 1, 3, 0, 2, 0, 2, 1, 0, 3, 1];
const [BLOCK_W, BLOCK_H] = [7, 4];

// scheme-mode: semantic — paper and black from the palette's ends, and two strong colours of it
export const constructivistCircusCats: PatternGenerator = {
  name: 'constructivist-circus-cats',
  displayName: 'Constructivist Circus Cats',
  description:
    'A circus of cats in bold slanting forms. One balances on a bar, one leaps through a ring of rays, a strong one lifts a circle, a row marches up a wedge, and a very small cat holds up the whole poster.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const catSize = getParam(options, paramDefs, 'catSize');
    const tilt = (getParam(options, paramDefs, 'tilt') * Math.PI) / 180;
    const circus = getParam(options, paramDefs, 'circus');

    const look = lookOf(bg, fgColors);
    const { ink, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.265, 52);
    const [slideX, slideY, firstSquare, firstWide, step] = rolls(forkRand(rand), 5);
    const speck = forkRand(rand);
    const specks = Array.from({ length: 260 }, () => [speck(), speck(), speck()] as const);
    const blockAt = forkPlaces(rand);

    const paper = night ? look.pale : bg;
    const black = night ? bg : ink;
    const red = single ? lerpColor(black, paper, 0.46) : near(look, 6, night ? 0.54 : 0.44);
    const gold = single ? lerpColor(black, paper, 0.74) : distinct(red, [near(look, 44, 0.68), near(look, 210, 0.62), ...look.brights, paper], 90);
    const flats = [paper, black, red, gold];
    const inksOf = (hue: number, swap: boolean): Inks => {
      const field = flats[hue];
      const onDark = hue === 1;
      const cat = onDark ? paper : hue === 2 && swap ? paper : black;
      const light = cat === paper;
      return {
        field,
        cat,
        half: lerpColor(cat, light ? black : paper, light ? 0.22 : 0.27),
        loud: hue === 2 ? (light ? black : paper) : red,
        other: hue === 3 ? paper : gold,
        strong: onDark ? gold : hue === 2 && light ? gold : black,
        hush: lerpColor(field, hue === 1 ? paper : black, hue === 1 ? 0.14 : 0.1),
        eye: light ? (hue === 2 ? black : red) : gold,
      };
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(-tilt);
    ctx.scale(unit, unit);
    // The picture's corners reach this far in the turned plane
    const [halfX, halfY] = [(width * Math.cos(tilt) + height * Math.sin(tilt)) / 2 / unit, (width * Math.sin(tilt) + height * Math.cos(tilt)) / 2 / unit];
    const [offX, offY] = [-1.5 + (slideX - 0.5) * 4.4, -1.5 + (slideY - 0.5) * 1.2];
    const stride = pick([1, 3, 4, 5], step);
    let [squares, wides] = [0, 0];

    for (let row = Math.floor((-halfY - offY) / BLOCK_H); row <= Math.floor((halfY - offY) / BLOCK_H); row++) {
      const shift = offX + wrap(row, 2) * 3;
      for (let col = Math.floor((-halfX - shift) / BLOCK_W); col <= Math.floor((halfX - shift) / BLOCK_W); col++) {
        const own = blockAt(row, col);
        const flip = wrap(col + row, 2) === 1;
        squares = (col + row * 3) * 8;
        wides = (col + row * 3) * 3;
        FIELDS.forEach(([left, top, w, h], i) => {
          const [mirrorRoll, playRoll, swapRoll, grainRoll] = rolls(own, 4);
          const wide = w > h;
          const turn = wide ? wides++ : squares++;
          const x = shift + col * BLOCK_W + left + w / 2;
          const y = offY + row * BLOCK_H + (flip ? BLOCK_H - top - h : top) + h / 2;
          // Fields outside the turned picture
          const [px, py] = [x * Math.cos(tilt) + y * Math.sin(tilt), -x * Math.sin(tilt) + y * Math.cos(tilt)];
          const reach = Math.hypot(w, h) / 2 + 0.05;
          if (Math.abs(px) - reach > width / 2 / unit || Math.abs(py) - reach > height / 2 / unit) return;

          const hue = night && HUES[i] < 2 && i !== 0 ? 1 - HUES[i] : HUES[i];
          const inks = inksOf(flip && i === 0 ? 2 : hue, swapRoll < 0.5);
          const acts = wide ? WIDE_ACTS : SQUARE_ACTS;
          const act = acts[wrap(turn * (wide ? 1 : stride) + Math.floor((wide ? firstWide : firstSquare) * acts.length), acts.length)];
          const half = h / 2;
          ctx.save();
          ctx.beginPath();
          ctx.rect(x - w / 2 - 0.004, y - h / 2 - 0.004, w + 0.008, h + 0.008);
          ctx.fillStyle = inks.field;
          ctx.fill();
          ctx.clip();
          ctx.translate(x, y);
          ctx.scale(mirrorRoll < 0.5 ? -half : half, half);
          const stage: Stage = { ctx, inks, pixel: unit * half, circus };
          const across = w / h;
          const empty = w === 1 && playRoll > 0.35 + circus * 0.7;
          if (!empty) act.ground?.(stage);
          else PAUSES[Math.floor(swapRoll * PAUSES.length)](stage);
          // Grain of the print, thicker towards one edge
          const size = Math.max(0.011 / half, 1 / stage.pixel);
          ctx.fillStyle = lerpColor(inks.hush, hue === 1 ? paper : black, 0.16);
          ctx.beginPath();
          const count = Math.min(specks.length, Math.round(stage.pixel * across * 1.6));
          for (let k = 0; k < count; k++) {
            const [a, b, c] = specks[wrap(k + Math.floor(grainRoll * specks.length), specks.length)];
            ctx.rect((a * 2 - 1) * across, 1 - b * b * 1.7, size * (0.6 + c), size * (0.6 + c));
          }
          ctx.fill();
          if (!empty) placed(stage, 0, 0.9, catSize, 0, (s) => placed(s, 0, -0.9, 1, 0, act.play));
          ctx.restore();
        });
        // Rules between the fields
        const [bx, by] = [shift + col * BLOCK_W, offY + row * BLOCK_H];
        const side = (t: number, thick: number) => (flip ? by + BLOCK_H - t - thick : by + t);
        ctx.fillStyle = black;
        ctx.fillRect(bx, side(2.97, 0.06), BLOCK_W, 0.06);
        ctx.fillStyle = red;
        ctx.fillRect(bx + 2.95, side(0, 3), 0.1, 3);
      }
    }
    ctx.restore();
  },
};
