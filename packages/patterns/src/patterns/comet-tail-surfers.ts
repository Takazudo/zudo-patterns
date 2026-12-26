import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cometSize', label: 'Comet Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tails', label: 'Tails (short to long)', min: 0.7, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'surfers', label: 'Surfers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const frac = (value: number) => value - Math.floor(value);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
const lightness = (color: string) => contrastRatio(color, '#000000');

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
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  // A palette of equal colours gets black or white as its second tone.
  if (contrastRatio(pale, ink) < 2) [pale, ink] = night ? ['#ffffff', ink] : [pale, '#000000'];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  const warm = hasWarmth(fgColors) && !single;
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#2a2224', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp(Math.log(lightness(color) / lightness(ink)) / span);
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette's colour closest to a hue, at a given brightness */
const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

/** How different two colours are, by hue or by brightness */
function apart(one: string, other: string): number {
  const [a, b] = [hexToRgb(one), hexToRgb(other)];
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** The first colour that is easy to tell from `base` */
const distinct = (base: string, candidates: readonly string[], far = 105) => candidates.find((color) => apart(base, color) >= far) ?? contrastingColor(base, candidates);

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

/** Points along a smooth line, with a half width at each of them. */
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

/** Outline of an arm, a neck or a tail: half widths at each point, round ends */
const limbOf = (points: readonly Dot[], widths: readonly number[], steps = 6): Trace => (ctx) => {
  const spots = sampleLimb(points, widths, points.length < 3 ? 1 : steps);
  const last = spots.length - 1;
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  spots.forEach(([x, y, w], i) => {
    const [px, py] = [x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w];
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  });
  const [x1, y1, w1] = spots[last];
  ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
  for (let i = last; i >= 0; i--) {
    const [x, y, w] = spots[i];
    ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
  }
  const [x0, y0, w0] = spots[0];
  ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
  ctx.closePath();
};

const blobOf = (points: readonly Dot[]): Trace => (ctx) => traceSmooth(ctx, points);

const ballOf = (x: number, y: number, rx: number, ry = rx, turn = 0): Trace => (ctx) => {
  ctx.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
};

const polyOf = (points: readonly Dot[]): Trace => (ctx) => {
  points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point)));
  ctx.closePath();
};

const boxOf = (x: number, y: number, w: number, h: number, r: number | number[] = 0): Trace => (ctx) => ctx.roundRect(x, y, w, h, r);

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
  /** One shape made of one or more outlines: the rim goes round all of them together. */
  form(color: string | CanvasGradient, traces: Trace | readonly Trace[], rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    const list = typeof traces === 'function' ? [traces] : traces;
    if (rim > 0) {
      // Round corners cost much and do not show on small things
      ctx.lineJoin = pixel < 60 ? 'bevel' : 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      for (const trace of list) {
        ctx.beginPath();
        trace(ctx);
        ctx.stroke();
      }
    }
    ctx.fillStyle = color;
    for (const trace of list) {
      ctx.beginPath();
      trace(ctx);
      ctx.fill();
    }
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, ballOf(x, y, rx, ry, turn), rim);
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, boxOf(x, y, w, h, r), rim);
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, blobOf(points), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, polyOf(points), rim);
  }
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim?: number) {
    this.form(color, limbOf(points, widths, this.pixel > 110 ? 7 : 4), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.form(color, boxOf(x, y, w, h, r), 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.form(color, ballOf(x, y, rx, ry, turn), 0);
  }
  facet(color: string, ...points: Dot[]) {
    this.form(color, polyOf(points), 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point))));
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from = 0, to = TAU) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: Trace) {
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
  clip(traces: Trace | readonly Trace[], draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    for (const trace of typeof traces === 'function' ? [traces] : traces) trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

/** Pixels per short side. Things shrink more slowly than the slider grows, so faces stay readable. */
const unitOf = (short: number, granularity: number, smallest: number) => Math.max(short / (granularity > 1 ? granularity ** 0.64 : granularity), Math.min(short, smallest));

// ── People: a grown-up is 1 high and stands on y = 0 ─────────

type Hair = 'short' | 'bob' | 'bun' | 'curls' | 'long' | 'tail' | 'braids' | 'bald';
interface Person {
  skin: string;
  hair: string;
  cut: Hair;
  top: string;
  mark: string;
  legs: string;
  shoes: string;
  /** Width of the body */
  wide?: number;
  /** Size of the head, larger for children */
  crown?: number;
  hip?: Dot;
  neck?: Dot;
  tilt?: number;
  /** The hand closer to the viewer first */
  hands?: readonly [Dot, Dot];
  feet?: readonly [Dot, Dot];
  /** Which way the elbows and the knees bend */
  elbows?: readonly [number, number];
  knees?: readonly [number, number];
  face?: -1 | 0 | 1;
  mood?: 'smile' | 'shut' | 'oh';
  cloth?: 'plain' | 'stripes' | 'dots' | 'coat' | 'apron' | 'suit';
  /** Length of a skirt or a long coat */
  skirt?: number;
  short?: boolean;
  glasses?: string;
  beard?: boolean;
  hat?: (pen: Pen) => void;
  /** Between the body and the head */
  wear?: (pen: Pen, neck: Dot) => void;
  /** Behind and in front of everything */
  under?: (pen: Pen) => void;
  hold?: (pen: Pen) => void;
}

/** Skin, hair and clothes of somebody, from three numbers between 0 and 1 */
function lookFor(look: Look, a: number, b: number, c: number): Pick<Person, 'skin' | 'hair' | 'cut' | 'top' | 'mark' | 'legs' | 'shoes'> {
  const tone = Math.min(look.skins.length - 1, Math.floor(a * look.skins.length));
  const skin = look.skins[tone];
  const dark = lightness(skin) < 6;
  const top = distinct(skin, [toned(look, pick(look.brights, b), 0.5), toned(look, pick(look.brights, b), 0.28), toned(look, pick(look.brights, b), 0.85)], 95);
  const legs = distinct(top, [toned(look, pick(look.brights, frac(b + 0.38)), 0.3), toned(look, pick(look.brights, frac(b + 0.38)), 0.72)], 70);
  return {
    skin,
    hair: look.hairs[Math.floor(c * (dark ? 3 : look.hairs.length)) % look.hairs.length],
    cut: pick(dark ? (['short', 'bun', 'curls', 'braids', 'bald', 'curls', 'tail'] as const) : (['bob', 'short', 'tail', 'long', 'braids', 'bun', 'short'] as const), frac(c * 7.3 + a)),
    top,
    mark: distinct(top, [look.pale, look.ink], 110),
    legs,
    shoes: deep(look, pick(look.brights, frac(b + 0.7)), 0.62),
  };
}

/** Elbow or knee between two ends */
function jointOf(from: Dot, to: Dot, a: number, b: number, bend: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const along = far >= a + b ? (far * a) / (a + b) : (a * a - b * b + far * far) / (2 * far);
  const out = far >= a + b ? 0 : Math.sqrt(Math.max(0, a * a - along * along));
  return [from[0] + (dx * along) / far - (dy / far) * out * bend, from[1] + (dy * along) / far + (dx / far) * out * bend];
}

/** In radii of the head */
function drawPersonHead(pen: Pen, { skin, hair, cut, face = 1, mood = 'smile', glasses, beard, hat }: Person) {
  const { look } = pen;
  const shade = deep(look, skin, 0.24);
  const strands = pen.pixel > 14;
  if (cut === 'bob') pen.blob(hair, [[-1.08 - face * 0.12, -0.3], [-0.7, -1.08], [0, -1.18], [0.7, -1.08], [1.08 - face * 0.12, -0.3], [1.06 - face * 0.2, 0.55], [0.6 - face * 0.2, 0.78], [-0.6 - face * 0.2, 0.78], [-1.06 - face * 0.2, 0.55]]);
  if (cut === 'long') pen.blob(hair, [[-1.05 - face * 0.12, -0.3], [-0.7, -1.08], [0, -1.18], [0.7, -1.08], [1.05 - face * 0.12, -0.3], [1.1 - face * 0.3, 1.2], [0.6 - face * 0.35, 1.9], [-0.6 - face * 0.35, 1.9], [-1.1 - face * 0.3, 1.2]]);
  if (cut === 'bun') pen.ball(hair, -face * 0.5, -1.22, 0.46, 0.42);
  if (cut === 'tail') pen.limb(hair, [[-(face || 1) * 0.6, -0.75], [-(face || 1) * 1.35, -0.7], [-(face || 1) * 1.5, 0.1], [-(face || 1) * 1.3, 0.8]], [0.24, 0.3, 0.26, 0.08]);
  if (cut === 'curls') pen.form(hair, range(0, 8).map((i) => ballOf(...polar(0.88, Math.PI * (0.93 + i * 0.1425), -face * 0.08, -0.16), 0.38)));
  if (!face) for (const s of [-1, 1]) pen.ball(skin, s * 0.92, 0.06, 0.19, 0.24);
  pen.blob(skin, [[0, -1], [0.7, -0.74], [0.9 + face * 0.02, 0], [0.68 + face * 0.08, 0.64], [face * 0.16, 0.98], [-0.66 + face * 0.08, 0.62], [-0.9 + face * 0.02, 0], [-0.7, -0.74]]);
  const at = face * 0.27;
  if (strands) for (const s of [-1, 1]) pen.disc(lerpColor(skin, near(look, 5, 0.55), 0.3), at + s * 0.5, 0.36, 0.17, 0.12);
  if (beard) pen.blob(hair, [[at - 0.62, 0.2], [at - 0.28, 0.36], [at, 0.32], [at + 0.28, 0.36], [at + 0.56, 0.2], [at + 0.5, 0.86], [at * 0.6, 1.22], [at - 0.66, 0.84]]);
  for (const s of [-1, 1]) {
    const x = at + s * 0.34;
    if (mood === 'shut') pen.arc(look.ink, 0.09, x, -0.06, 0.13, 0.2, Math.PI - 0.2);
    else pen.disc(look.ink, x, 0, 0.1, 0.125);
    if (strands) pen.line(deep(look, hair, 0.2), 0.08, [x - 0.14, -0.3 - s * 0.01], [x + 0.14, -0.3 + s * 0.01]);
  }
  if (glasses) {
    for (const s of [-1, 1]) {
      pen.disc(withAlpha(lerpColor(glasses, look.pale, 0.35), 0.4), at + s * 0.36, 0.01, 0.27);
      pen.arc(glasses, 0.1, at + s * 0.36, 0.01, 0.28);
    }
    pen.line(glasses, 0.1, [at - 0.08, -0.02], [at + 0.08, -0.02]);
  }
  pen.curve(shade, 0.1, [[at + face * 0.06, 0.1], [at + (face || 1) * 0.12, 0.26], [at - (face || 1) * 0.02, 0.3]]);
  if (mood === 'oh') pen.disc(deep(look, skin, 0.62), at, 0.58, 0.12, 0.14);
  else pen.arc(deep(look, skin, 0.62), 0.09, at, 0.4, 0.22, 0.45, Math.PI - 0.45);
  if (face) pen.ball(skin, -face * 0.5, 0.1, 0.17, 0.22);
  if (cut === 'bald') for (const s of face ? [-face] : [-1, 1]) pen.blob(hair, ([[0.64, -0.36], [0.92, -0.3], [0.99, 0.02], [0.92, 0.32], [0.76, 0.2], [0.72, -0.06]] as Dot[]).map(([x, y]): Dot => [x * s, y]));
  else if (cut === 'curls') pen.form(hair, range(0, 4).map((i) => ballOf((i - 2) * 0.36 - face * 0.1, -0.74 + Math.abs(i - 2) * 0.13, 0.27)), 0);
  else if (face) pen.blob(hair, ([[-0.95, 0.2], [-1.03, -0.4], [-0.6, -1.03], [0.15, -1.15], [0.8, -0.88], [0.94, -0.32], [0.62, -0.55], [0.1, -0.56], [-0.32, -0.36], [-0.44, -0.08], [-0.72, -0.1]] as Dot[]).map(([x, y]): Dot => [x * face, y]));
  else pen.blob(hair, [[-0.96, 0.0], [-1.03, -0.45], [-0.6, -1.05], [0, -1.16], [0.6, -1.05], [1.03, -0.45], [0.96, 0.0], [0.78, -0.36], [0.25, -0.6], [-0.35, -0.48], [-0.8, -0.3]]);
  if (cut === 'braids') for (const s of [-1, 1]) {
    pen.limb(hair, [[s * 0.86, 0.2], [s * 1.12, 0.8], [s * 1.0, 1.5]], [0.2, 0.21, 0.15]);
    pen.line(look.pale, 0.12, [s * 1.18, 1.28], [s * 0.88, 1.22]);
  }
  hat?.(pen);
}

function drawPersonHand(pen: Pen, skin: string, [x, y]: Dot, heading: number, side: number) {
  pen.at(x, y, 0.034, (p) => {
    if (p.pixel > 5) for (const k of [-1, 0, 1]) p.limb(skin, [[0.3, k * 0.42], [1.35 - Math.abs(k) * 0.12, k * 0.44]], [0.27, 0.23], 0.16);
    p.limb(skin, [[-0.1, -side * 0.5], [0.45, -side * 1.15]], [0.3, 0.24], 0.16);
    p.ball(skin, 0, 0, 0.86, 0.76, 0, 0.16);
    if (p.pixel > 5) p.disc(skin, 0.4, 0, 0.5, 0.62);
  }, heading);
}

function drawPerson(pen: Pen, person: Person) {
  const { skin, top, mark, legs, shoes, wide = 1, crown = 1, hip = [0, -0.46], neck = [0, -0.76], tilt = 0, face = 1, cloth = 'plain', skirt = 0, short = false } = person;
  const { look } = pen;
  const side = face || 1;
  const { hands = [[neck[0] + side * 0.02 - 0.02 - 0.09 * wide * (face ? 0 : 1), -0.42], [neck[0] + (face ? side * 0.1 : 0.11 * wide), -0.42]] as const, feet = [[hip[0] - 0.06, 0], [hip[0] + 0.07, 0]] as const, elbows = face ? [side, side] : [1, -1], knees = [-side, -side] } = person;
  person.under?.(pen);
  const drawArm = (i: 0 | 1) => {
    const from: Dot = [neck[0] + (face ? (i ? side * 0.05 : -side * 0.035) : i ? 0.085 * wide : -0.085 * wide), neck[1] + 0.055];
    const elbow = jointOf(from, hands[i], 0.153, 0.143, elbows[i]);
    const heading = Math.atan2(hands[i][1] - elbow[1], hands[i][0] - elbow[0]);
    const color = i && face ? deep(look, top, 0.13) : top;
    drawPersonHand(pen, skin, hands[i], heading, side * (i ? 1 : -1));
    if (short) pen.limb(skin, [from, elbow, hands[i]], [0.03, 0.027, 0.022]);
    pen.limb(color, short ? [from, between(from, elbow, 0.72)] : [from, elbow, between(elbow, hands[i], 0.86)], short ? [0.043, 0.042] : [0.042, 0.037, 0.031]);
  };
  const drawLeg = (i: 0 | 1) => {
    const from: Dot = [hip[0] + (i ? 0.036 : -0.036) * wide, hip[1] + 0.01];
    const foot = feet[i];
    const ankle: Dot = [foot[0], foot[1] - 0.035];
    const knee = jointOf(from, ankle, 0.212, 0.206, knees[i]);
    const toe = Math.abs(foot[1]) < 0.02 ? 0 : Math.atan2(ankle[1] - knee[1], ankle[0] - knee[0]) - Math.PI / 2;
    pen.at(foot[0], foot[1] - 0.022, 1, (p) => p.blob(shoes, [[-0.042, -0.026], [0.016, -0.03], [0.07, -0.006], [0.078, 0.02], [-0.044, 0.022]]), toe, side < 0);
    pen.limb((i === 1) === (side > 0) && face ? deep(look, legs, 0.14) : legs, [from, knee, ankle], [0.06 * Math.sqrt(wide), 0.045, 0.034]);
  };
  if (face) drawArm(1);
  drawLeg(side > 0 ? 1 : 0);
  drawLeg(side > 0 ? 0 : 1);
  const middle = between(hip, neck, 0.42);
  const body = [limbOf([[hip[0], hip[1] - 0.005], [middle[0] + (wide - 1) * side * 0.05, middle[1]], [neck[0], neck[1] + 0.075]], [0.078 * wide, 0.082 * wide + (wide - 1) * 0.03, 0.074 * Math.sqrt(wide)], 6)];
  if (skirt) body.push(polyOf([[hip[0] - 0.07 * wide, hip[1] - 0.06], [hip[0] + 0.07 * wide, hip[1] - 0.06], [hip[0] + 0.1 * wide + skirt * 0.16, hip[1] + skirt], [hip[0] - 0.1 * wide - skirt * 0.16, hip[1] + skirt]]));
  pen.limb(skin, [neck, [neck[0], neck[1] - 0.06]], [0.036, 0.034]);
  pen.form(top, body);
  if (cloth !== 'plain') pen.clip(body, () => {
    const [x0, y0] = [hip[0], hip[1] + skirt];
    if (cloth === 'stripes') for (let y = neck[1]; y < y0 + 0.08; y += 0.062) pen.line(mark, 0.022, [x0 - 0.4, y], [x0 + 0.4, y]);
    else if (cloth === 'dots') for (let k = 0; k < 40; k++) pen.disc(mark, x0 + ((k % 5) - 2 + (Math.floor(k / 5) % 2) * 0.5) * 0.062, y0 - Math.floor(k / 5) * 0.052, 0.012);
    else if (cloth === 'coat') {
      const line = (dx: number): Dot[] => [[neck[0] + side * 0.02 + dx, neck[1]], [middle[0] + side * 0.03 + dx, middle[1]], [x0 + side * 0.03 + dx, y0 + 0.1]];
      pen.curve(deep(look, top, 0.4), 0.01, line(0));
      for (const t of [0.3, 0.52, 0.74]) pen.disc(mark, ...between([neck[0] + side * 0.045, neck[1]], [x0 + side * 0.05, hip[1]], t), 0.011);
    } else if (cloth === 'apron') pen.blob(mark, [[neck[0] + side * 0.015, neck[1] + 0.09], [neck[0] + side * 0.09, neck[1] + 0.1], [x0 + side * 0.16, hip[1] - 0.05], [x0 + side * 0.18, y0 + 0.12], [x0 - side * 0.03, y0 + 0.12], [x0 - side * 0.02, hip[1] - 0.05]], 0);
    else {
      pen.line(mark, 0.05, [neck[0] - 0.2, mix(neck[1], hip[1], 0.48)], [neck[0] + 0.2, mix(neck[1], hip[1], 0.42)]);
      pen.line(mark, 0.012, [neck[0] + side * 0.03, neck[1]], [mix(neck[0], hip[0], 0.6) + side * 0.04, mix(neck[1], hip[1], 0.6)]);
    }
  });
  person.wear?.(pen, neck);
  pen.at(neck[0] + Math.sin(tilt) * 0.12 + side * 0.012 * (face ? 1 : 0), neck[1] - Math.cos(tilt) * (0.055 + 0.066 * crown), 0.092 * crown, (p) => drawPersonHead(p, person), tilt, false, 0.08);
  if (!face) drawArm(1);
  drawArm(0);
  person.hold?.(pen);
}

// ── Comets: the head is at 0, the tail runs to the left ─────────

interface Tail {
  /** Middle of the tail and half its width, from the head (0) to the end (1) */
  at: (t: number) => Dot;
  wide: (t: number) => number;
}
const tailOf = (long: number, swing: number, phase: number, r: number): Tail => ({
  at: (t) => [-t * long, swing * (Math.sin(phase + t * 3.6) - Math.sin(phase)) * (0.35 + t * 0.65)],
  wide: (t) => r * (0.66 + 1.75 * t ** 0.85),
});
/** A place on the upper edge and the slope there */
function crestOf(tail: Tail, t: number): [number, number, number] {
  const top = (s: number): Dot => [tail.at(s)[0], tail.at(s)[1] - tail.wide(s)];
  const [a, b] = [top(t + 0.03), top(t - 0.03)];
  return [...top(t), Math.atan2(b[1] - a[1], b[0] - a[0])];
}

/** A wave that is about to break, moving to the right: 1 high */
const BREAKER: readonly Dot[] = [[-1.25, 0.3], [-0.6, -0.34], [-0.1, -0.86], [0.45, -0.98], [0.86, -0.62], [0.84, -0.3], [0.62, -0.5], [0.34, -0.5], [0.2, -0.16], [0.6, 0.3]];

function drawComet(pen: Pen, tail: Tail, r: number, colors: readonly string[], rock: string) {
  const { look } = pen;
  const n = colors.length;
  const ends = [0.9, 0.98, 0.8, 0.9, 0.7];
  const crests = [[0.87, 1.2], [0.7, 0.92]].map(([t, big]) => {
    const [x, y, slope] = crestOf(tail, t);
    return [x, y + r * 0.1, slope, r * big] as const;
  });
  // Bands from below to the crest, each one runs out in a long tip
  for (let k = n - 1; k >= 0; k--) {
    const end = ends[k];
    const offset = (t: number): Dot => {
      const [x, y] = tail.at(t);
      return [x, y + ((k + 0.5) / n - 0.5) * 2 * tail.wide(t)];
    };
    const points = range(0, 7).map((i) => offset((i / 7) * end));
    const widths = range(0, 7).map((i) => (tail.wide((i / 7) * end) / n) * (k === n - 1 ? 1.05 : 1.4));
    const [[px, py], [lx, ly]] = [points[6], points[7]];
    const q = widths[7];
    const slope = (ly - py) / (px - lx);
    const waves = k ? [] : crests.map(([x, y, slope, big]) => blobOf(BREAKER.map(([dx, dy]) => polar(Math.hypot(dx, dy) * big, Math.atan2(dy, dx) + slope, x, y))));
    pen.form(colors[k], [...waves, limbOf([...points, [lx - q * 2.2, ly + q * 2.2 * slope - q * 0.35], [lx - q * 4.6, ly + q * 4.6 * slope - q * 1.5]], [...widths, q * 0.62, q * 0.02], pen.pixel > 90 ? 6 : 4)], k ? 0 : 0.004);
    pen.curve(light(look, colors[k], 0.45), r * 0.055, range(2, 6).map((i) => {
      const [x, y] = offset((i / 7) * end + 0.03 * k);
      return [x, y - q * (k ? 0.2 : -0.1)];
    }));
  }
  // The waves break behind the riders
  for (const [x, y, slope, big] of crests) pen.at(x, y, big, (p) => {
    p.curve(look.pale, 0.12, [[-0.2, -0.6], [0.2, -0.82], [0.6, -0.72], [0.78, -0.46]]);
    for (const [dx, dy, s] of [[1.1, -0.86, 0.11], [1.32, -0.5, 0.07], [0.74, -1.18, 0.08], [1.05, -0.2, 0.06]]) p.disc(look.pale, dx, dy, s);
  }, slope);
  pen.ball(withAlpha(colors[0], 0.35), 0, 0, r * 1.5, r * 1.5, 0, 0);
  pen.ball(light(look, colors[1], 0.3), 0, 0, r * 1.16, r * 1.16, 0, 0);
  pen.ball(rock, 0, 0, r * 0.92, r * 0.88, 0.3, 0.006);
  pen.disc(light(look, rock, 0.35), r * 0.24, -r * 0.3, r * 0.5, r * 0.36, 0.6);
  for (const [x, y, s] of [[-0.3, 0.3, 0.2], [0.3, 0.2, 0.13], [-0.35, -0.25, 0.12], [0.02, -0.42, 0.1], [0.05, 0.62, 0.1]]) pen.disc(deep(look, rock, 0.28), x * r, y * r, s * r, s * r * 0.8, 0.3);
}

// ── Who rides there ─────────

/** A surfboard on y = 0, its nose to the right */
function drawBoard(pen: Pen, color: string, mark: string, long = 0.42) {
  pen.blob(deep(pen.look, color, 0.4), [[-long * 0.72, 0.03], [-long * 0.86, 0.1], [-long * 0.6, 0.04]], 0.008);
  const shape = blobOf([[-long, 0.0], [-long * 0.8, -0.028], [0, -0.03], [long * 0.8, -0.032], [long * 1.08, -0.075], [long * 0.86, 0.018], [0, 0.034], [-long * 0.8, 0.026]]);
  pen.form(color, shape);
  pen.clip(shape, () => {
    pen.line(mark, 0.018, [-long, 0.004], [long * 1.1, -0.02]);
    for (const x of [0.45, 0.56]) pen.line(mark, 0.03, [long * x, -0.1], [long * (x + 0.04), 0.1]);
  });
}

/** A round glass around the head */
const glassOf = (pen: Pen, tint: string) => {
  pen.disc(withAlpha(tint, 0.16), 0, -0.05, 1.42);
  pen.arc(light(pen.look, tint, 0.55), 0.11, 0, -0.05, 1.42);
  pen.arc(pen.look.pale, 0.13, 0, -0.05, 1.14, -0.95, -0.35);
};

function drawDog(pen: Pen, fur: string, suit: string, mark: string, tint: string) {
  const { look } = pen;
  const dark = deep(look, fur, 0.45);
  pen.limb(fur, [[-0.24, -0.3], [-0.36, -0.4], [-0.34, -0.52]], [0.035, 0.028, 0.016]);
  for (const [x0, y0, x1, y1] of [[-0.14, -0.24, -0.2, -0.33], [0.2, -0.3, 0.36, -0.42]]) pen.limb(deep(look, suit, 0.2), [[x0, y0], [x1, y1]], [0.045, 0.034]);
  pen.limb(suit, [[-0.18, -0.26], [-0.08, -0.14], [-0.02, -0.03]], [0.07, 0.045, 0.036]);
  pen.limb(fur, [[-0.02, -0.035], [0.05, -0.03]], [0.034, 0.028]);
  const body = limbOf([[-0.18, -0.28], [0.02, -0.33], [0.18, -0.4]], [0.105, 0.11, 0.1]);
  pen.form(suit, body);
  pen.clip(body, () => {
    for (const x of [-0.2, -0.08, 0.04, 0.16]) pen.line(mark, 0.035, [x, -0.6], [x + 0.04, -0.1]);
  });
  pen.limb(suit, [[0.17, -0.34], [0.32, -0.27], [0.42, -0.31]], [0.05, 0.038, 0.032]);
  pen.ball(fur, 0.44, -0.315, 0.036);
  pen.at(0.27, -0.55, 0.125, (p) => {
    p.blob(dark, [[-0.6, -0.7], [-1.15, -0.5], [-1.2, 0.3], [-0.85, 0.5], [-0.6, 0]], 0.08);
    p.blob(fur, [[-0.75, -0.6], [0, -0.95], [0.6, -0.55], [1.25, -0.1], [1.25, 0.35], [0.5, 0.65], [-0.4, 0.7], [-0.85, 0.2]], 0.08);
    p.ball(look.ink, 1.24, -0.05, 0.19, 0.16);
    p.arc(look.ink, 0.1, 0.72, 0.05, 0.36, 0.5, 2.0);
    p.arc(look.ink, 0.11, 0.2, -0.24, 0.17, Math.PI * 1.1, Math.PI * 1.9);
    p.ball(suit, -0.35, 0.86, 0.6, 0.2, -0.1, 0.08);
    p.at(0.1, 0, 1.12, (g) => glassOf(g, tint));
  }, -0.08);
}

type Act = 'carver' | 'paddler' | 'family' | 'dog' | 'reader' | 'handstand' | 'tandem' | 'splits' | 'granny' | 'sleeper';

// scheme-mode: semantic — a sky from the blue end of the palette, tails, suits and boards in all colours
export const cometTailSurfers: PatternGenerator = {
  name: 'comet-tail-surfers',
  displayName: 'Comet Tail Surfers',
  description:
    'Surfers ride the tails of comets: one sits and paddles, a family shares one long tail and a dog has the best balance of all. A lifeguard watches from the moon, and somebody has lost a board that now circles a small planet.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cometSize = getParam(options, paramDefs, 'cometSize');
    const tails = getParam(options, paramDefs, 'tails');
    const surfers = getParam(options, paramDefs, 'surfers');
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 8);

    const look = lookOf(bg, fgColors);
    const { brights, pale, night, ink } = look;
    const unit = unitOf(Math.min(width, height) / getOversampleScale(options), getParam(options, paramDefs, 'granularity'), 90);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.004);

    const sky = night ? lerpColor(bg, near(look, 240, 0.22), 0.4) : lerpColor(lerpColor(near(look, 225, 0.36), near(look, 285, 0.36), 0.25), bg, look.single ? 0.55 : 0.08);
    const gold = near(look, 47, 0.82);
    const rock = lerpColor(near(look, 220, 0.4), near(look, 20, 0.4), 0.35);
    const tint = near(look, 195, 0.75);
    const shift = Math.floor(scene[2] * 16);
    const colorOf = (i: number, level: number) => toned(look, nth(brights, i + shift), level);

    pen.flat(sky, -w, -h, w * 2, h * 2);
    const size = 0.92 * cometSize;
    const [stepX, stepY] = [size * 1.16, size * 0.46];
    const reachX = Math.ceil(w / stepX) + 2;
    const reachY = Math.ceil(h / stepY) + 2;

    // Stars, and far away planets
    const grain = 0.115;
    for (let row = Math.floor(-h / grain) - 1; row <= h / grain + 1; row++) for (let q = Math.floor(-w / grain) - 1; q <= w / grain + 1; q++) {
      const own = rolls(place(1, q, row), 5);
      if (own[0] > 0.5) continue;
      const [x, y] = [(q + own[1]) * grain, (row + own[2]) * grain];
      const big = own[3] < 0.12;
      pen.disc(night ? (big ? gold : pale) : big ? deep(look, gold, 0.1) : pale, x, y, big ? 0.0085 : 0.003 + own[3] * 0.0035);
    }

    const ACTS: readonly Act[] = ['carver', 'family', 'paddler', 'granny', 'dog', 'handstand', 'reader', 'tandem', 'splits', 'sleeper'];
    for (let row = -reachY; row <= reachY; row++) for (let q = -reachX; q <= reachX; q++) {
      const own = rolls(place(2, q, row), 16);
      const x = (q + scene[0] + wrapIndex(row * 2, 5) * 0.2 + (own[0] - 0.5) * 0.1) * stepX + size * 0.4;
      const y = (row + scene[1] + (own[1] - 0.5) * 0.16) * stepY;
      if (x < -w - size * 0.3 || x > w + size * 1.6 || Math.abs(y) > h + size * 0.55) continue;
      const other = wrapIndex(q + row * 2 + shift, 5) === 0;
      const act = nth(ACTS, q * 3 + row * 7 + shift);
      const long = size * (0.94 + own[2] * 0.12) * tails * (act === 'family' ? 1.12 : 1);
      const r = size * 0.075;
      const tail = tailOf(long, size * (0.075 + own[3] * 0.045), 0.3 + own[4] * 2.6, r);
      const hue = Math.floor(own[5] * 8);
      const set = [colorOf(hue, 0.82), colorOf(hue + 1, 0.62), colorOf(hue + 2, 0.5), colorOf(hue + 3, night ? 0.4 : 0.38)];
      if (other) {
        // A lifeguard on a moon, and a planet with a board of its own
        pen.at(x - size * 0.02, y - size * 0.02, size * 1.25, (p) => {
        const moon = light(look, gold, 0.45);
        p.disc(withAlpha(moon, 0.22), 0, 0, 0.14);
        p.ball(moon, 0, 0, 0.1, 0.1, 0, 0.005);
        for (const [cx, cy, cr] of [[-0.04, 0.03, 0.022], [0.035, 0.05, 0.015], [0.05, -0.015, 0.012], [-0.055, -0.03, 0.012]]) p.disc(deep(look, moon, 0.16), cx, cy, cr);
        p.at(0, -0.095, 0.24, (g) => {
          const wood = near(look, 28, 0.5);
          for (const s of [-1, 1]) g.line(wood, 0.035, [s * 0.1, -0.42], [s * 0.2, 0.02]);
          g.line(wood, 0.03, [-0.15, -0.2], [0.15, -0.2]);
          g.box(wood, -0.16, -0.46, 0.34, 0.05, 0.015);
          g.line(wood, 0.035, [-0.14, -0.46], [-0.17, -0.78]);
          drawPerson(g, {
            ...lookFor(look, own[12], 0, own[13]), top: near(look, 5, 0.5), mark: pale, legs: near(look, 5, 0.5), cloth: 'suit', face: 1, hip: [-0.03, -0.55], neck: [-0.04, -0.85], feet: [[0.17, -0.22], [0.2, -0.24]], hands: [[0.13, -0.98], [0.14, -0.5]], mood: 'oh', hat: (f) => glassOf(f, tint),
            hold: (f) => {
              f.box(ink, 0.05, -1.01, 0.16, 0.055, 0.015);
              f.arc(near(look, 5, 0.5), 0.05, 0.28, -0.2, 0.1);
              for (const a of [0.4, 1.97, 3.54, 5.11]) f.arc(pale, 0.05, 0.28, -0.2, 0.1, a, a + 0.5);
            },
          });
        }, 0, own[14] < 0.5, 0.012);
      }, 0, false, 0.006);
        pen.at(x - size * 0.62, y + size * 0.0, size * 1.25, (p) => {
        const [color, mark] = [colorOf(hue + 5, 0.55), colorOf(hue + 6, 0.75)];
        const orbit = (from: number, to: number) => p.stroke(light(look, sky, 0.6), 0.005, (c) => c.ellipse(0, 0, 0.17, 0.05, -0.3, from, to));
        orbit(Math.PI, TAU);
        const ball = ballOf(0, 0, 0.082);
        p.form(color, ball, 0.005);
        p.clip(ball, () => {
          for (const [dy, thick] of [[-0.04, 0.018], [0.005, 0.028], [0.05, 0.014]]) p.curve(mark, thick, [[-0.1, dy + 0.02], [0, dy], [0.1, dy - 0.03]]);
        });
        orbit(0, Math.PI);
        p.at(0.05, 0.028, 0.2, (g) => drawBoard(g, gold, near(look, 5, 0.5), 0.34), -0.34);
        // The owner is looking for it
        p.at(-0.03, -0.072, 0.17, (g) => drawPerson(g, { ...lookFor(look, own[13], own[12], own[14]), face: 1, cloth: 'dots', hands: [[0.12, -0.92], [0.1, -0.44]], hat: (f) => glassOf(f, tint) }), -0.25, false, 0.012);
      }, 0, false, 0.006);
        continue;
      }
      pen.at(x, y, 1, (p) => {
        drawComet(p, tail, r, set.slice(0, own[6] < 0.4 ? 3 : 4), lerpColor(rock, colorOf(hue + 5, 0.4), 0.45));
        const person = (k: number): Person => {
          const one = lookFor(look, own[7 + k], own[(8 + k * 2) % 16], own[(9 + k) % 16]);
          // A suit that shows against the skin and against the tail
          const suit = [one.top, ...range(4, 9).flatMap((i) => [colorOf(hue + i + k, 0.34), colorOf(hue + i + k, 0.62)])].find((color) => apart(color, one.skin) > 90 && apart(color, set[0]) > 95) ?? one.top;
          return { ...one, top: suit, legs: suit, mark: distinct(suit, [pale, ink], 120), cloth: nth(['stripes', 'dots', 'suit'] as const, Math.floor(own[10] * 3) + k), wide: [1, 1.35, 0.9, 1.15][Math.floor(own[(11 + k) % 16] * 4)], hat: (g) => glassOf(g, tint) };
        };
        const board = (k: number): [string, string] => {
          const color = colorOf(hue + 4 + k, 0.7);
          return [color, distinct(color, [pale, ink], 130)];
        };
        const ride = (t: number, big: number, draw: (g: Pen) => void, lean = 0, lift = 0) => {
          const [cx, cy, slope] = crestOf(tail, t);
          p.at(cx, cy - size * (0.008 + lift), size * big, draw, slope * 0.8 + lean, false, 0.006);
        };
        const tall = 0.3;
        if (own[15] > surfers * 1.05) return;
        if (act === 'carver' || act === 'granny') ride(0.42, tall, (g) => {
          drawBoard(g, ...board(0));
          const one = person(0);
          drawPerson(g, { ...one, face: 1, hair: act === 'granny' ? light(look, one.hair, 0.8) : one.hair, cut: act === 'granny' ? 'bun' : one.cut, glasses: act === 'granny' ? near(look, 200, 0.5) : undefined, feet: [[-0.2, -0.03], [0.17, -0.03]], hip: [-0.06, -0.33], neck: [0.03, -0.6], tilt: 0.05, hands: [[-0.27, -0.66], [0.36, -0.6]], elbows: [-1, 1] });
        }, -0.1);
        else if (act === 'paddler') ride(0.45, tall, (g) => {
          drawBoard(g, ...board(0), 0.5);
          drawPerson(g, {
            ...person(0), face: 1, hip: [-0.06, -0.1], neck: [-0.03, -0.41], feet: [[0.32, -0.03], [0.35, -0.04]], hands: [[0.1, -0.2], [0.2, -0.34]],
            hold: (f) => {
              const [color, mark] = board(1);
              f.line(mark, 0.025, [-0.02, -0.06], [0.3, -0.48]);
              for (const s of [-1, 1]) f.at(s < 0 ? -0.06 : 0.34, s < 0 ? -0.005 : -0.53, 1, (e) => e.ball(color, 0, 0, 0.09, 0.04), -0.92);
            },
          });
        });
        else if (act === 'family') {
          for (const [t, big, k] of [[0.2, 0.17, 2], [0.38, 0.2, 1], [0.6, 0.3, 0], [0.84, 0.28, 3]]) ride(t, big, (g) => {
            drawBoard(g, ...board(k), 0.4);
            const small = k === 1 || k === 2;
            drawPerson(g, { ...person(k), skin: person(0).skin, hair: person(0).hair, crown: small ? 1.45 : 1, face: k === 1 ? 0 : k === 3 ? 1 : 1, mood: k === 2 ? 'oh' : 'smile', feet: [[-0.17, -0.03], [0.17, -0.03]], hip: [0, -0.36], neck: [0.02, -0.64], hands: small ? [[-0.3, -0.86], [0.3, -0.84]] : [[-0.26, -0.5], [0.33, -0.64]], elbows: [1, -1] });
          });
        } else if (act === 'dog') ride(0.42, tall * 1.15, (g) => {
          drawBoard(g, ...board(0));
          const [suit, mark] = board(2);
          g.at(0, -0.02, 1, (f) => drawDog(f, near(look, 32, 0.66), suit, mark, tint));
        }, -0.06);
        else if (act === 'handstand') ride(0.45, tall, (g) => {
          drawBoard(g, ...board(0));
          drawPerson(g, { ...person(0), face: 1, hip: [0.02, -0.56], neck: [0.0, -0.27], tilt: Math.PI - 0.35, hands: [[-0.1, -0.05], [0.14, -0.05]], elbows: [-1, -1], feet: [[-0.2, -0.86], [0.26, -0.84]], knees: [1, 1] });
        });
        else if (act === 'reader') ride(0.45, tall, (g) => {
          drawBoard(g, ...board(0));
          const one = person(0);
          drawPerson(g, {
            ...one, hair: light(look, one.hair, 0.85), cut: 'bald', beard: true, wide: 1.3, face: 1, feet: [[-0.1, -0.03], [0.1, -0.03]], neck: [0, -0.77], hands: [[0.12, -0.6], [0.3, -0.62]],
            hold: (f) => {
              f.poly(pale, [[0.08, -0.76], [0.21, -0.72], [0.34, -0.77], [0.34, -0.52], [0.21, -0.47], [0.08, -0.51]]);
              for (const y2 of [-0.69, -0.64, -0.59]) f.line(deep(look, pale, 0.4), 0.01, [0.11, y2], [0.18, y2 + 0.02]);
              f.poly(near(look, 200, 0.6), [[0.23, -0.69], [0.32, -0.725], [0.32, -0.62], [0.23, -0.59]], 0);
            },
          });
        }, 0.04);
        else if (act === 'tandem') ride(0.42, tall, (g) => {
          drawBoard(g, ...board(0), 0.58);
          drawPerson(g, { ...person(0), face: 1, feet: [[-0.34, -0.03], [-0.12, -0.03]], hip: [-0.22, -0.36], neck: [-0.18, -0.64], hands: [[0.05, -0.62], [0.06, -0.58]], tilt: 0.06 });
          const [color, mark] = board(1);
          drawPerson(g, {
            ...person(3), face: 1, feet: [[0.1, -0.03], [0.34, -0.03]], hip: [0.2, -0.33], neck: [0.24, -0.61], hands: [[0.42, -0.66], [0.5, -0.4]],
            hold: (f) => {
              f.line(ink, 0.016, [0.42, -0.54], [0.42, -1.14]);
              const shell: Trace = (c) => {
                c.moveTo(0.1, -1.0);
                c.quadraticCurveTo(0.42, -1.42, 0.74, -1.0);
                for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.66 - i * 0.16, -1.06, 0.58 - i * 0.16, -1.0);
                c.closePath();
              };
              f.form(color, shell);
              f.clip(shell, () => {
                for (const s of [-1, 1]) f.facet(mark, [0.42, -1.24], [0.42 + s * 0.2, -0.95], [0.42 + s * 0.36, -0.95]);
              });
            },
          });
        });
        else if (act === 'splits') {
          ride(0.4, tall, (g) => {
            drawBoard(g, ...board(0));
            drawPerson(g, { ...person(0), face: 0, wide: 1.45, feet: [[-0.23, -0.03], [0.23, -0.03]], hip: [0, -0.32], neck: [0, -0.61], hands: [[-0.3, -0.8], [0.3, -0.8]], elbows: [1, -1], knees: [1, -1] });
          }, -0.05);
          ride(0.72, tall * 0.62, (g) => {
            drawBoard(g, ...board(2));
            drawPerson(g, { ...person(2), crown: 1.45, face: 1, hip: [-0.02, -0.12], neck: [0.0, -0.42], feet: [[0.26, -0.03], [0.3, -0.03]], hands: [[0.2, -0.12], [0.24, -0.14]], mood: 'oh' });
          });
        } else ride(0.45, tall, (g) => {
          drawBoard(g, ...board(0), 0.56);
          drawPerson(g, { ...person(0), face: 1, mood: 'shut', hip: [0.1, -0.1], neck: [-0.17, -0.18], tilt: -0.9, feet: [[0.46, -0.1], [0.42, -0.02]], hands: [[-0.36, -0.36], [-0.3, -0.1]], elbows: [1, 1], knees: [-1, -1] });
        });
      });
    }
    ctx.restore();
  },
};
