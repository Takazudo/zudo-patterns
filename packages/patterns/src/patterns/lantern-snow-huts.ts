import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hutSize', label: 'Hut Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'evening', label: 'Evening', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim?: number) {
    this.form(color, limbOf(points, widths, this.pixel > 110 ? 7 : 4), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.form(color, boxOf(x, y, w, h, r), 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.form(color, ballOf(x, y, rx, ry, turn), 0);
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

interface Winter {
  snow: string;
  shade: string;
  hut: string;
  glow: string;
  red: string;
  wood: string;
  fir: string;
  white: string;
}

// ── Things ─────────

/** A clay stove with a grid and rice cakes, 1 wide, stands on y = 0 */
function drawStove(pen: Pen, { glow, red, wood }: Winter, puff: number) {
  const { look } = pen;
  const clay = near(look, 18, 0.42);
  pen.blob(clay, [[-0.44, -0.52], [0.44, -0.52], [0.36, -0.2], [0.3, 0], [-0.3, 0], [-0.36, -0.2]]);
  pen.disc(red, 0, -0.2, 0.15, 0.09);
  pen.disc(glow, 0, -0.18, 0.09, 0.05);
  pen.box(deep(look, clay, 0.5), -0.52, -0.62, 1.04, 0.1, 0.04);
  const rice = light(look, near(look, 45, 0.94), 0.6);
  pen.box(rice, -0.46, -0.78, 0.36, 0.18, 0.07);
  pen.disc(near(look, 32, 0.6), -0.28, -0.76, 0.1, 0.03);
  // One of them swells up
  pen.form(rice, [boxOf(0.06, -0.78, 0.38, 0.18, 0.07), ballOf(0.25, -0.8 - puff * 0.16, 0.17 + puff * 0.06, 0.1 + puff * 0.2)]);
  pen.disc(wood, 0.25, -0.72, 0.1, 0.03);
}
/** A snow rabbit with ears of leaves, 1 long */
function drawSnowRabbit(pen: Pen, { white, fir, red }: Winter) {
  const { look } = pen;
  for (const [x, turn] of [[-0.02, -2.1], [0.16, -1.75]]) pen.at(x, -0.5, 0.42, (p) => {
    p.form(fir, (c) => {
      c.moveTo(0, 0);
      c.quadraticCurveTo(0.5, -0.4, 1.1, 0);
      c.quadraticCurveTo(0.5, 0.4, 0, 0);
    });
    p.line(light(look, fir, 0.5), 0.05, [0.1, 0], [0.85, 0]);
  }, turn);
  pen.form(white, (c) => {
    c.moveTo(-0.52, 0);
    c.bezierCurveTo(-0.62, -0.5, -0.1, -0.66, 0.2, -0.54);
    c.bezierCurveTo(0.46, -0.44, 0.58, -0.2, 0.52, 0);
    c.closePath();
  });
  pen.disc(red, 0.32, -0.3, 0.055);
  pen.disc(withAlpha(red, 0.35), 0.38, -0.16, 0.07, 0.04);
}
/** The cat who will not leave, 1 wide, a loaf */
function drawCat(pen: Pen, fur: string, mark: string) {
  const { look } = pen;
  const body = blobOf([[-0.5, 0], [-0.52, -0.3], [-0.24, -0.5], [0.16, -0.46], [0.46, -0.26], [0.46, 0]]);
  pen.form(fur, body);
  pen.clip(body, () => {
    for (const k of [-0.36, -0.2, -0.04]) pen.limb(mark, [[k, -0.6], [k + 0.03, -0.24]], [0.045, 0.012], 0);
  });
  pen.limb(fur, [[-0.42, -0.06], [-0.1, 0.01], [0.16, -0.05]], [0.075, 0.07, 0.05]);
  pen.form(fur, [ballOf(0.3, -0.52, 0.27, 0.22), polyOf([[0.08, -0.62], [0.08, -0.9], [0.28, -0.72]]), polyOf([[0.32, -0.72], [0.52, -0.9], [0.53, -0.6]])]);
  for (const k of [0.18, 0.42]) pen.arc(look.ink, 0.032, k, -0.55, 0.055, 0.2, Math.PI - 0.2);
  pen.disc(near(look, 8, 0.6), 0.3, -0.47, 0.03, 0.022);
  for (const s of [-1, 1]) for (const k of [0, 0.05]) pen.line(look.ink, 0.014, [0.3 + s * 0.16, -0.46 + k], [0.3 + s * 0.36, -0.48 + k * 2]);
}
/** A badger as a guest with good manners, 1 high */
function drawBadger(pen: Pen, { red }: Winter, rice: string) {
  const { look } = pen;
  const fur = near(look, 28, 0.42);
  const face = light(look, fur, 0.62);
  pen.blob(deep(look, fur, 0.25), [[-0.2, -0.1], [-0.56, -0.02], [-0.62, -0.22], [-0.3, -0.3]]);
  pen.blob(fur, [[0, -0.62], [0.3, -0.4], [0.34, -0.06], [0.1, 0], [-0.2, 0], [-0.34, -0.1], [-0.26, -0.44]]);
  pen.disc(face, 0.06, -0.24, 0.17, 0.2);
  pen.form(fur, [ballOf(0.04, -0.74, 0.27, 0.23), ballOf(-0.18, -0.92, 0.08), ballOf(0.24, -0.93, 0.08)]);
  pen.disc(face, 0.08, -0.68, 0.17, 0.13);
  for (const k of [-0.06, 0.18]) {
    pen.disc(deep(look, fur, 0.55), k, -0.76, 0.085, 0.06, k < 0 ? -0.4 : 0.4);
    pen.disc(look.pale, k + 0.01, -0.77, 0.03);
  }
  pen.disc(look.ink, 0.1, -0.67, 0.04, 0.028);
  pen.limb(red, [[-0.2, -0.53], [0.05, -0.49], [0.27, -0.54]], [0.05, 0.06, 0.05]);
  pen.ball(rice, 0.32, -0.4, 0.12, 0.08);
  for (const s of [0.2, 0.36]) pen.limb(fur, [[0.14, -0.4], [s, -0.32]], [0.05, 0.045]);
}
/** A round paper lantern, 1 high, hangs from 0 */
function drawLantern(pen: Pen, color: string, dark: string) {
  const round = ballOf(0, 0.52, 0.42, 0.38);
  pen.form(color, round);
  pen.disc(light(pen.look, color, 0.5), 0, 0.54, 0.22, 0.24);
  for (const k of [0.32, 0.44, 0.58, 0.72]) pen.arc(deep(pen.look, color, 0.25), 0.02, 0, k - 0.5, Math.hypot(0.42, 0.5) * 0.86, Math.PI * 0.32, Math.PI * 0.68);
  pen.box(dark, -0.18, 0.08, 0.36, 0.1, 0.03);
  pen.box(dark, -0.18, 0.86, 0.36, 0.1, 0.03);
}
function drawFir(pen: Pen, { fir, white, wood }: Winter, levels: number) {
  pen.box(wood, -0.05, -0.16, 0.1, 0.18, 0.01);
  for (let k = 0; k < levels; k++) {
    const y = -0.12 - k * (0.78 / levels);
    const wide = 0.4 * (1 - k / (levels + 0.6));
    const tall = 1.28 / levels;
    pen.blob(fir, [[-wide, y], [-wide * 0.35, y - tall * 0.5], [0, y - tall], [wide * 0.35, y - tall * 0.5], [wide, y], [wide * 0.4, y + 0.035], [-wide * 0.4, y + 0.035]]);
    pen.blob(white, [[-wide * 0.94, y - 0.02], [-wide * 0.3, y - tall * 0.54], [0, y - tall * 1.02], [wide * 0.34, y - tall * 0.5], [wide * 0.6, y - 0.09], [wide * 0.26, y - 0.13], [0, y - 0.07], [-wide * 0.4, y - 0.12]], 0.01);
  }
}
/** A hole in the snow with a candle, 1 wide */
function drawCandle(pen: Pen, { shade, glow, white, red }: Winter) {
  pen.form(white, (c) => {
    c.moveTo(-0.62, 0);
    c.bezierCurveTo(-0.6, -1.1, 0.6, -1.1, 0.62, 0);
    c.closePath();
  }, 0.04, shade);
  pen.form(glow, (c) => {
    c.moveTo(-0.34, 0);
    c.bezierCurveTo(-0.34, -0.74, 0.34, -0.74, 0.34, 0);
    c.closePath();
  }, 0);
  pen.box(pen.look.pale, -0.07, -0.22, 0.14, 0.22, 0.02, 0);
  pen.blob(red, [[0, -0.5], [0.07, -0.32], [0, -0.22], [-0.07, -0.32]], 0);
}

// ── Clothes for the snow, on the head ─────────

function drawCap(pen: Pen, color: string, mark: string) {
  pen.form(color, (c) => {
    c.moveTo(-1.08, -0.18);
    c.bezierCurveTo(-1.1, -1.5, 1.1, -1.5, 1.08, -0.18);
    c.closePath();
  });
  pen.limb(mark, [[-1.02, -0.26], [0, -0.42], [1.02, -0.26]], [0.17, 0.17, 0.17]);
  pen.ball(mark, 0, -1.32, 0.32);
}
function drawHood(pen: Pen, color: string, mark: string) {
  pen.form(color, (c) => {
    c.arc(0, -0.08, 1.24, 0.75 * Math.PI, 0.25 * Math.PI);
    c.arc(0, 0.06, 0.86, 0.2 * Math.PI, 0.8 * Math.PI, true);
    c.closePath();
  });
  pen.arc(mark, 0.16, 0, 0.06, 0.92, 0.82 * Math.PI, 0.18 * Math.PI);
}

const SIT: Pick<Person, 'hip' | 'neck' | 'feet'> = { hip: [-0.02, -0.1], neck: [0.0, -0.4], feet: [[0.27, 0], [0.31, -0.01]] };

type Scene = 'cakes' | 'invite' | 'cat' | 'tea' | 'shadow' | 'guest' | 'blanket' | 'stretch';

// scheme-mode: semantic — blue evening snow, warm light in the doors, coats in all strong colours
export const lanternSnowHuts: PatternGenerator = {
  name: 'lantern-snow-huts',
  displayName: 'Lantern Snow Huts',
  description:
    'A field of round snow huts on a winter evening. In each of them glows a small stove with rice cakes on a grid, children in thick coats invite you in, a cat will not leave, snow rabbits stand guard and warm light falls on the blue snow.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hutSize = getParam(options, paramDefs, 'hutSize');
    const evening = getParam(options, paramDefs, 'evening');
    const visitors = getParam(options, paramDefs, 'visitors');
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 8);

    const look = lookOf(bg, fgColors);
    const { brights, pale, night, ink, single } = look;
    const level = (day: number, dark: number) => (night ? dark : day);
    const unit = unitOf(Math.min(width, height) / getOversampleScale(options), getParam(options, paramDefs, 'granularity'), 90);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.004);

    const blue = lerpColor(near(look, 215, 0.5), near(look, 245, 0.5), 0.25);
    const snow = lerpColor(toned(look, blue, level(0.74, 0.5) - evening * level(0.28, 0.2)), bg, single ? 0.15 : 0.04);
    const shade = deep(look, snow, 0.24);
    const hut = light(look, snow, level(0.74, 0.66));
    const glow = light(look, near(look, 47, 0.84), 0.2);
    const winter: Winter = { snow, shade, hut, glow, red: near(look, 6, 0.5), wood: near(look, 25, 0.36), fir: near(look, 155, level(0.36, 0.34)), white: light(look, snow, 0.82) };
    const { red, wood, white } = winter;
    /** Lamplight on the snow */
    const shine = lerpColor(white, near(look, 42, 0.86), 0.5);
    const shift = Math.floor(scene[2] * 30);
    const colorOf = (i: number, bright = 0.55) => toned(look, nth(brights, i + shift), bright);
    const rice = light(look, near(look, 45, 0.94), 0.6);

    pen.flat(snow, -w - 0.1, -h - 0.1, w * 2 + 0.2, h * 2 + 0.2);
    const [stepX, stepY] = [0.86, 0.68];
    const [r0, r1] = [Math.floor(-h / stepY - scene[0]) - 1, Math.ceil(h / stepY - scene[0]) + 1];
    const SCENES: readonly Scene[] = ['cakes', 'cat', 'invite', 'shadow', 'guest', 'tea', 'blanket', 'stretch'];

    /** Somebody in a thick coat. `a`, `b`, `c` say who. */
    const somebody = (p: Pen, x: number, y: number, size: number, own: readonly number[], pose: Partial<Person>, left = false, old = false) => {
      const one = lookFor(look, own[0], own[1], own[2]);
      const warm = distinct(one.skin, [toned(look, pick(brights, frac(own[1] + 0.45)), 0.42), toned(look, pick(brights, frac(own[1] + 0.45)), 0.72)], 90);
      const hood = own[2] < 0.45;
      if (p.pixel * size < 13) {
        // Too small for a face
        const [nx, ny] = pose.neck ?? [0, -0.7];
        p.at(x, y, size, (f) => {
          f.limb(one.legs, [pose.hip ?? [0, -0.4], pose.feet?.[0] ?? [0.04, 0]], [0.08, 0.06], 0);
          f.limb(one.top, [[nx, ny], pose.hip ?? [0, -0.36]], [0.1, 0.13]);
          f.disc(warm, nx, ny - 0.19, 0.15);
          f.disc(one.skin, nx + 0.02, ny - 0.15, 0.1);
        }, 0, left, 0.018);
        return;
      }
      p.at(x, y, size, (f) => drawPerson(f, {
        ...one,
        face: 1,
        crown: old ? 1.15 : 1.45,
        wide: 1.22,
        cloth: 'coat',
        hair: old ? light(look, one.hair, 0.8) : one.hair,
        cut: old ? 'bun' : one.cut === 'bald' ? 'short' : one.cut,
        glasses: old ? near(look, 45, 0.6) : undefined,
        hat: old ? undefined : (g) => (hood ? drawHood(g, warm, pale) : drawCap(g, warm, one.mark)),
        wear: (g, [nx, ny]) => g.limb(warm, [[nx - 0.055, ny - 0.0], [nx, ny + 0.02], [nx + 0.06, ny - 0.005]], [0.03, 0.034, 0.03]),
        ...pose,
      }), 0, left, 0.018);
    };

    /** The shell, the open door and what is in it: half a width is 1, stands on y = 0 */
    const drawHut = (n: Pen, inside: (n: Pen) => void, seed: readonly number[], detail: number) => {
      const dome: Trace = (c) => {
        c.moveTo(-1.12, 0.02);
        c.bezierCurveTo(-1.12, -0.8, -0.8, -1.56, 0, -1.56);
        c.bezierCurveTo(0.8, -1.56, 1.12, -0.8, 1.12, 0.02);
        c.quadraticCurveTo(0, 0.1, -1.12, 0.02);
        c.closePath();
      };
      const arch = (wide: number, tall: number): Trace => (c) => {
        c.moveTo(-wide, 0.05);
        c.bezierCurveTo(-wide * 1.02, -tall * 0.78, -wide * 0.72, -tall, 0, -tall);
        c.bezierCurveTo(wide * 0.72, -tall, wide * 1.02, -tall * 0.78, wide, 0.05);
        c.closePath();
      };
      n.form(hut, dome, 0.022, deep(look, shade, 0.3));
      if (detail > 0) n.clip(dome, () => {
        n.blob(lerpColor(hut, snow, 0.55), [[0.4, -1.7], [1.3, -1.4], [1.4, 0.3], [0.66, 0.3], [0.92, -0.5], [0.76, -1.1]], 0);
        n.blob(white, [[-0.86, -0.86], [-0.6, -1.22], [-0.2, -1.44], [-0.3, -1.3], [-0.62, -1.02]], 0);
        for (let k = 0; k < 9; k++) {
          const own = frac(seed[k % seed.length] * (5.3 + k));
          n.arc(lerpColor(hut, snow, 0.7), 0.018, -0.95 + k * 0.24, -0.35 - own * 0.9, 0.1, 0.5, 2.1);
        }
      });
      n.form(light(look, glow, 0.35), arch(0.86, 1.24), 0.02, lerpColor(shade, glow, 0.3));
      n.form(glow, arch(0.76, 1.13), 0);
      const room = arch(0.76, 1.13);
      n.clip(room, () => {
        n.flat(lerpColor(glow, near(look, 25, 0.6), 0.32), -1, -0.2, 2, 0.4);
        n.disc(light(look, glow, 0.55), 0, -0.55, 0.42, 0.42);
        inside(n);
      });
    };

    for (let row = r0; row <= r1; row++) {
      const base = (row + scene[0]) * stepY;
      if (base - 0.66 > h || base + 0.2 < -h) continue;
      const offset = scene[3] + wrapIndex(row, 2) * 0.5 + wrapIndex(row * 3, 7) * 0.03;

      // Snow banks, the further the lighter
      for (const [lift, by] of [[-0.44, 0.2], [-0.24, 0.1], [-0.07, 0]]) {
        const crest = (x: number) => base + lift + 0.02 * Math.sin(x * 2.7 + row * 1.9 + lift * 20 + scene[1] * 6) + 0.009 * Math.sin(x * 6.3 + lift * 40);
        const from = Math.floor(-w / 0.05) - 1;
        const to = Math.ceil(w / 0.05) + 1;
        const bank: Trace = (c) => {
          c.moveTo(from * 0.05, base + stepY * 0.5);
          for (let k = from; k <= to; k++) c.lineTo(k * 0.05, crest(k * 0.05));
          c.lineTo(to * 0.05, base + stepY * 0.5);
          c.closePath();
        };
        pen.form(light(look, snow, by * 1.1), bank, 0);
        pen.stroke(light(look, snow, by * 1.1 + 0.35), 0.006, (c) => {
          for (let k = from; k <= to; k++) if (k === from) c.moveTo(k * 0.05, crest(k * 0.05));
          else c.lineTo(k * 0.05, crest(k * 0.05));
        });
      }

      const from = Math.floor(-w / stepX - offset) - 1;
      const to = Math.ceil(w / stepX - offset) + 1;
      const xOf = (q: number, part: number) => (q + offset + part + (rolls(place(1, q, row), 1)[0] - 0.5) * 0.06) * stepX;

      // Far away
      for (let q = from; q <= to; q++) {
        const own = rolls(place(2, q, row), 8);
        if (Math.abs(xOf(q, 0.5)) < w + stepX) for (const [part, y, tall] of [[0.18, -0.42, 0.2], [0.33, -0.405, 0.15], [0.86, -0.4, 0.17], [0.72, -0.43, 0.13]]) pen.at(xOf(q, part + (own[3] - 0.5) * 0.04), base + y, tall, (p) => drawFir(p, winter, 3), 0, false, 0.02);
        const [x, y] = [xOf(q, 0.02), base - 0.415];
        if (Math.abs(x) > w + 0.2) continue;
        pen.disc(withAlpha(shine, 0.5), x, y + 0.012, 0.15, 0.035);
        pen.at(x, y, 0.088, (n) => drawHut(n, (p) => {
          p.disc(lerpColor(glow, wood, 0.75), -0.3, -0.2, 0.2, 0.34);
          p.disc(lerpColor(glow, wood, 0.75), -0.3, -0.58, 0.19);
          p.disc(lerpColor(glow, wood, 0.75), 0.36, -0.12, 0.2, 0.28);
          p.disc(lerpColor(glow, wood, 0.75), 0.36, -0.44, 0.18);
        }, own, 0), 0, false, 0.05);
      }

      // Half way
      for (let q = from; q <= to; q++) {
        const own = rolls(place(3, q, row), 14);
        const [x, y] = [xOf(q, 0.5), base - 0.185];
        if (Math.abs(x) > w + 0.5) continue;
        pen.at(x - 0.235, y - 0.02, 0.26, (p) => drawFir(p, winter, 4), 0, false, 0.016);
        pen.disc(withAlpha(shine, 0.5), x, y + 0.02, 0.21, 0.05);
        pen.at(x, y, 0.145 * hutSize, (n) => drawHut(n, (p) => {
          p.at(0.02, 0.02, 0.42, (s) => drawStove(s, winter, own[9]), 0, false, 0.05);
          somebody(p, -0.5, 0.02, 0.74, own.slice(0, 3), { ...SIT, hands: [[0.2, -0.28], [0.22, -0.32]], mood: 'shut' });
          if (own[4] < visitors) somebody(p, 0.54, 0.02, 0.74, own.slice(5, 8), { ...SIT, hands: [[0.2, -0.3], [0.22, -0.34]] }, true);
        }, own, 1), 0, false, 0.03);
        // On the way to it
        if (own[10] < visitors) somebody(pen, x + 0.115, y + 0.05, 0.125, own.slice(11, 14), { hands: [[0.2, -0.86], [0.12, -0.5]], feet: [[0.07, 0], [-0.09, 0]], mood: 'oh' }, true);
      }

      // A string of lanterns between two poles
      for (let q = from; q <= to; q++) {
        const [a, b] = [xOf(q, 0.29), xOf(q, 0.71)];
        const y = base - 0.425;
        if (b < -w - 0.2 || a > w + 0.2) continue;
        for (const x of [a, b]) {
          pen.limb(wood, [[x, base + 0.0], [x, y - 0.02]], [0.007, 0.005]);
          pen.ball(white, x, y - 0.024, 0.012, 0.008);
        }
        const sag = (t: number): Dot => [mix(a, b, t), y + 0.05 * t * (1 - t) * 2];
        pen.curve(ink, 0.003, range(0, 6).map((k) => sag(k / 6)));
        for (const k of [1, 2, 3, 4]) {
          const [x, ly] = sag(k / 5);
          pen.disc(withAlpha(glow, 0.3), x, ly + 0.03, 0.036);
          pen.at(x, ly, 0.052, (p) => drawLantern(p, k % 2 ? red : near(look, 38, 0.66), ink), 0, false, 0.05);
        }
      }

      // The path in front, with footsteps
      for (let i = Math.floor(-w / 0.05) - 1; i <= w / 0.05 + 1; i++) {
        const y = base + 0.075 + 0.02 * Math.sin(i * 0.05 * 3.1 + row * 2) + (wrapIndex(i, 2) ? 0.008 : -0.008);
        pen.disc(shade, i * 0.05, y, 0.013, 0.0065);
      }

      for (let q = from; q <= to; q++) {
        const own = rolls(place(4, q, row), 24);
        const x = xOf(q, 0);
        if (Math.abs(x) > w + 0.7) continue;
        const what = nth(SCENES, q * 3 + row * 5 + shift);
        const y = base + 0.02;
        // The light on the snow
        pen.form(withAlpha(shine, 0.55), blobOf([[x - 0.16, y - 0.01], [x + 0.16, y - 0.01], [x + 0.28, y + 0.07], [x + 0.12, y + 0.11], [x - 0.14, y + 0.11], [x - 0.28, y + 0.07]]), 0);
        const who = (k: number) => own.slice(k * 3, k * 3 + 3);
        const more = own[21] < visitors;
        const flip = own[22] < 0.5;
        const stove = (p: Pen, sx = 0, puff = own[20]) => p.at(sx, 0.04, 0.42, (s) => drawStove(s, winter, puff), 0, false, 0.04);
        const cup = (g: Pen, cx: number, cy: number) => g.box(red, cx - 0.03, cy - 0.05, 0.06, 0.06, 0.015);

        pen.at(x, y, 0.235 * hutSize, (n) => drawHut(n, (p) => {
          // A shelf in the snow with small lights
          p.box(light(look, glow, 0.6), -0.36, -0.86, 0.72, 0.05, 0.02, 0.012);
          for (const k of [-0.24, 0, 0.24]) {
            p.box(rice, k - 0.025, -0.95, 0.05, 0.09, 0.01, 0.008);
            p.disc(red, k, -0.98, 0.018, 0.032);
          }
          if (what === 'cakes') {
            stove(p, 0, 1);
            somebody(p, -0.47, 0.03, 0.82, who(0), { ...SIT, mood: 'oh', hands: [[0.24, -0.42], [0.17, -0.42]], hold: (g) => {
              g.line(wood, 0.014, [0.22, -0.42], [0.42, -0.44]);
              g.line(wood, 0.014, [0.22, -0.4], [0.42, -0.41]);
            } });
            somebody(p, 0.5, 0.03, 0.82, who(1), { ...SIT, hands: [[0.12, -0.62], [0.2, -0.3]], mood: 'smile' }, true);
          } else if (what === 'invite') {
            stove(p, 0.12);
            if (more) somebody(p, 0.54, 0.03, 0.8, who(1), { ...SIT, hands: [[0.2, -0.28], [0.18, -0.26]], mood: 'shut' }, true, true);
          } else if (what === 'cat') {
            stove(p, -0.38);
            p.at(0.2, 0.05, 0.92, (g) => drawCat(g, near(look, 34, 0.66), near(look, 20, 0.45)), 0, false, 0.022);
          } else if (what === 'tea') {
            stove(p, 0.02);
            somebody(p, -0.47, 0.03, 0.88, who(0), { ...SIT, hands: [[0.26, -0.44], [0.2, -0.4]], hold: (g) => {
              g.blob(ink, [[0.22, -0.52], [0.36, -0.52], [0.38, -0.42], [0.2, -0.42]], 0);
              g.line(ink, 0.02, [0.37, -0.47], [0.44, -0.52]);
              g.arc(ink, 0.014, 0.29, -0.52, 0.055, Math.PI, 0);
            } }, false, true);
            somebody(p, 0.5, 0.03, 0.8, who(1), { ...SIT, hands: [[0.24, -0.36], [0.2, -0.34]], hold: (g) => cup(g, 0.25, -0.36) }, true);
          } else if (what === 'shadow') {
            // Two hands make a rabbit on the wall
            const dark = lerpColor(glow, wood, 0.55);
            p.at(0.2, -0.36, 0.74, (g) => {
              g.form(dark, [ballOf(0, -0.3, 0.2, 0.17), limbOf([[-0.05, -0.42], [-0.12, -0.72]], [0.055, 0.04]), limbOf([[0.06, -0.42], [0.12, -0.74]], [0.055, 0.04]), ballOf(-0.06, 0.05, 0.24, 0.26)], 0);
              g.disc(glow, 0.07, -0.32, 0.03);
            });
            somebody(p, -0.46, 0.03, 0.82, who(0), { ...SIT, hands: [[0.28, -0.5], [0.24, -0.55]], mood: 'smile' });
            somebody(p, 0.5, 0.05, 0.72, who(1), { ...SIT, hands: [[0.16, -0.24], [0.2, -0.22]], mood: 'oh' }, true);
            p.box(rice, -0.03, -0.1, 0.06, 0.14, 0.01, 0.012);
            p.disc(red, 0, -0.15, 0.024, 0.045);
          } else if (what === 'guest') {
            stove(p, 0.0);
            p.at(-0.42, 0.04, 0.74, (g) => drawBadger(g, winter, rice), 0, false, 0.024);
            somebody(p, 0.5, 0.03, 0.8, who(1), { ...SIT, hands: [[0.24, -0.4], [0.2, -0.36]], hold: (g) => g.ball(rice, 0.28, -0.43, 0.06, 0.04) }, true);
          } else if (what === 'blanket') {
            for (const [k, s, tall] of [[0, -0.5, 0.8], [1, 0.0, 0.86], [2, 0.5, 0.8]]) somebody(p, s, -0.02 - (k === 1 ? 0.1 : 0), tall, who(k), { ...SIT, neck: [0, -0.42], hands: [[0.12, -0.3], [-0.1, -0.3]], mood: k === 1 ? 'shut' : 'smile' }, k === 2);
            const cover = colorOf(q + row, 0.52);
            const cloth = blobOf([[-0.6, -0.26], [0.6, -0.26], [0.74, -0.04], [0.8, 0.12], [-0.8, 0.12], [-0.74, -0.04]]);
            p.form(cover, cloth);
            p.clip(cloth, () => {
              for (let k = -4; k < 5; k++) for (const s of [0, 1]) p.disc(light(look, cover, 0.55), k * 0.2 + s * 0.1, -0.13 + s * 0.12, 0.034);
            });
            p.box(wood, -0.56, -0.32, 1.12, 0.07, 0.02);
            for (const k of [-0.1, 0.04, -0.03]) p.ball(near(look, 30, 0.62), k + 0.02, k === -0.03 ? -0.44 : -0.36, 0.06, 0.052);
          } else {
            stove(p, 0, 0.3);
            somebody(p, -0.45, 0.03, 0.84, who(0), { ...SIT, neck: [-0.06, -0.4], tilt: -0.2, hands: [[0.16, -0.66], [0.1, -0.3]], mood: 'oh', hold: (g) => g.line(wood, 0.016, [0.14, -0.64], [0.3, -0.76]) });
            p.limb(rice, [[-0.2, -0.62], [-0.02, -0.5], [0.09, -0.32]], [0.06, 0.02, 0.05]);
            somebody(p, 0.5, 0.03, 0.8, who(1), { ...SIT, hands: [[0.16, -0.34], [0.14, -0.3]], mood: 'shut' }, true);
          }
        }, own, 2), 0, flip, 0.022);

        const side = flip ? -1 : 1;
        // In front of the hut
        if (what === 'invite') {
          somebody(pen, x - side * 0.075, y + 0.02, 0.2 * hutSize, who(0), { face: 1, hands: [[-0.12, -0.42], [0.3, -0.86]], feet: [[0.07, 0], [-0.07, 0]], mood: 'smile' }, flip);
        }
        if (what === 'cat' && more) {
          // Wanted to sit there
          somebody(pen, x - side * 0.17, y + 0.035, 0.19 * hutSize, who(2), { hands: [[0.12, -0.42], [0.02, -0.4]], elbows: [1, 1], feet: [[0.05, 0], [-0.06, 0]], mood: 'oh' }, flip);
        }
        const guard = x + 0.23 * hutSize + 0.05;
        pen.disc(shade, guard, y + 0.045, 0.062, 0.012);
        pen.at(guard, y + 0.045, 0.105, (p) => drawSnowRabbit(p, winter), 0, true, 0.03);
      }

      // Between the huts
      for (let q = from; q <= to; q++) {
        const own = rolls(place(5, q, row), 14);
        let x = xOf(q, 0.5);
        if (Math.abs(x) > w + 0.4) continue;
        const y = base + 0.06;
        for (const [dx, dy, s] of [[-0.075, -0.085, 0.036], [0.03, -0.095, 0.034], [-0.17, 0.06, 0.05], [0.19, 0.055, 0.046]]) {
          pen.disc(withAlpha(shine, 0.45), x + dx, y + dy, s * 1.5, s * 0.6);
          pen.at(x + dx, y + dy, s, (p) => drawCandle(p, winter), 0, false, 0.05);
        }
        if (own[0] > visitors) continue;
        const act = wrapIndex(q * 2 + row * 3 + shift, 4);
        const flip = own[1] < 0.5;
        const who = (k: number) => own.slice(2 + k * 3, 5 + k * 3);
        x += 0.055;
        const s = flip ? -1 : 1;
        if (act === 0) {
          // Pulls a sledge with the little one
          somebody(pen, x + s * 0.1, y, 0.19, who(0), { hands: [[-0.16, -0.44], [-0.12, -0.42]], neck: [0.08, -0.72], feet: [[0.13, 0], [-0.13, -0.01]] }, flip);
          pen.at(x - s * 0.08, y, 0.17, (p) => {
            p.line(wood, 0.02, [0.72, -0.36], [0.4, -0.1]);
            p.limb(red, [[-0.36, -0.03], [0.3, -0.03], [0.44, -0.14]], [0.028, 0.03, 0.02]);
            p.box(wood, -0.32, -0.14, 0.62, 0.06, 0.02);
          }, 0, flip, 0.02);
          somebody(pen, x - s * 0.1, y - 0.022, 0.15, who(1), { ...SIT, hands: [[0.2, -0.66], [-0.16, -0.62]], mood: 'smile' }, flip);
        } else if (act === 1) {
          // Makes one more snow rabbit
          somebody(pen, x - s * 0.06, y, 0.18, who(0), { hip: [-0.06, -0.2], neck: [0.05, -0.46], feet: [[0.06, 0], [-0.12, 0]], knees: [1, 1], hands: [[0.27, -0.26], [0.22, -0.22]], tilt: 0.2, mood: 'smile' }, flip);
          pen.at(x + s * 0.05, y + 0.005, 0.1, (p) => drawSnowRabbit(p, winter), 0, !flip, 0.03);
        } else if (act === 2) {
          // Brings something hot
          somebody(pen, x - s * 0.02, y, 0.22, who(0), { hands: [[0.24, -0.5], [0.2, -0.48]], feet: [[0.1, 0], [-0.08, 0]], skirt: 0.2, hold: (g) => {
            g.box(wood, 0.1, -0.5, 0.34, 0.03, 0.01);
            for (const k of [0.18, 0.3, 0.4]) g.ball(rice, k, -0.53, 0.05, 0.034);
          } }, flip, true);
          somebody(pen, x + s * 0.13, y + 0.005, 0.17, who(1), { hands: [[0.24, -0.7], [0.2, -0.66]], feet: [[0.06, 0], [-0.07, 0]], mood: 'oh' }, !flip);
        } else {
          // Two with a lantern on a stick
          somebody(pen, x - s * 0.08, y, 0.19, who(0), { hands: [[0.24, -0.6], [0.14, -0.5]], feet: [[0.11, 0], [-0.1, 0]], hold: (g) => {
            g.line(wood, 0.018, [0.1, -0.48], [0.52, -0.92]);
            g.at(0.52, -0.92, 0.3, (f) => drawLantern(f, red, ink), 0, false, 0.05);
          } }, flip);
          somebody(pen, x + s * 0.11, y + 0.01, 0.16, who(1), { hands: [[0.14, -0.86], [0.12, -0.44]], feet: [[0.09, 0], [-0.08, 0]] }, !flip);
        }
      }
    }

    // It snows a little
    for (let i = Math.floor(-w / 0.1) - 1; i <= w / 0.1 + 1; i++) for (let j = Math.floor(-h / 0.1) - 1; j <= h / 0.1 + 1; j++) {
      const own = rolls(place(6, i, j), 4);
      if (own[3] < 0.4) pen.disc(withAlpha(pale, 0.85), (i + own[0]) * 0.1, (j + own[1]) * 0.1, 0.0022 + own[2] * 0.0032);
    }
    ctx.restore();
  },
};
