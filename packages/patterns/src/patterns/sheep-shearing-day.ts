import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sheepSize', label: 'Sheep Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wool', label: 'Wool', min: 0.4, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'farm', label: 'Farm', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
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

interface Fleece {
  wool: string;
  /** The curls on it */
  curl: string;
  edge: string;
  face: string;
  bare: string;
  wood: string;
  steel: string;
}

/** Curls, the sign of wool */
function traceCurl(c: Ctx, x: number, y: number, r: number, from: number, way: number) {
  const steps = 13;
  for (let k = 0; k <= steps; k++) {
    const [px, py] = polar(r * (1 - (k / steps) * 0.86), from + way * (k / steps) * 7.4, x, y);
    if (k) c.lineTo(px, py);
    else c.moveTo(px, py);
  }
}
/** A cloud of wool: puffs with one line around all of them and a curl on each */
function drawWool(pen: Pen, { wool, curl, edge }: Fleece, puffs: readonly (readonly [number, number, number])[], rim = 0.02) {
  pen.form(wool, puffs.map(([x, y, r]) => ballOf(x, y, r, r)), rim, edge);
  pen.stroke(curl, rim * 0.85, (c) => puffs.forEach(([x, y, r], k) => {
    if (pen.pixel * r > 7) traceCurl(c, x, y, r * 0.62, k * 2.4, k % 2 ? 1 : -1);
    else {
      c.moveTo(x + r * 0.4, y);
      c.arc(x, y, r * 0.4, 0, 4.4);
    }
  }));
}
/** Puffs around an oval */
const puffsOf = (n: number, x: number, y: number, rx: number, ry: number, r: number): [number, number, number][] => [
  ...range(0, n - 1).map((k): [number, number, number] => {
    const [px, py] = polar(1, (k * TAU) / n);
    return [x + px * rx, y + py * ry, r * (k % 2 ? 1 : 1.12)];
  }),
  [x - rx * 0.36, y, r * 1.35],
  [x + rx * 0.36, y, r * 1.35],
];

// ── Sheep: 1 long, stand on y = 0 and look to the right ─────────

interface Sheep {
  coat: 'full' | 'bare' | 'half' | 'crest' | 'poodle' | 'pullover';
  mood?: 'calm' | 'shut' | 'wide' | 'proud';
  horns?: boolean;
  color?: string;
  /** On the head, whose middle is 0 and whose radius is about 1 */
  hat?: (pen: Pen) => void;
}
function drawSheepHead(pen: Pen, fleece: Fleece, { coat, mood = 'calm', horns, color, hat }: Sheep) {
  const { look } = pen;
  const { face, wood } = fleece;
  for (const s of [-1, 1]) pen.blob(face, [[s * 0.5, -0.36], [s * 1.0, -0.42], [s * 1.36, -0.08], [s * 1.0, 0.06], [s * 0.56, -0.04]], 0.1);
  pen.blob(face, [[0, -0.82], [0.56, -0.62], [0.62, -0.1], [0.46, 0.62], [0, 0.9], [-0.46, 0.62], [-0.62, -0.1], [-0.56, -0.62]], 0.1);
  const low = contrastRatio(face, look.pale) > 3 ? look.pale : look.ink;
  for (const s of [-1, 1]) {
    const x = s * 0.27;
    if (mood === 'shut') pen.arc(low, 0.1, x, -0.2, 0.15, 0.2, Math.PI - 0.2);
    else {
      pen.disc(look.pale, x, -0.16, mood === 'wide' ? 0.25 : 0.2, mood === 'wide' ? 0.27 : 0.2);
      pen.disc(look.ink, x + 0.05, -0.13, 0.1);
      if (mood === 'proud') pen.form(deep(look, face, 0.35), (c) => {
        c.arc(x, -0.16, 0.22, Math.PI, 0);
        c.closePath();
      }, 0);
    }
  }
  for (const s of [-1, 1]) pen.disc(low, s * 0.13, 0.4, 0.05, 0.07);
  pen.arc(low, 0.07, 0, 0.5, 0.17, 0.3, Math.PI - 0.3);
  if (coat === 'crest') pen.blob(color ?? wood, [[-0.42, -0.6], [-0.86, -1.2], [-0.5, -1.16], [-0.42, -1.74], [-0.1, -1.36], [0.16, -1.96], [0.3, -1.38], [0.66, -1.62], [0.56, -1.08], [0.9, -1.0], [0.42, -0.56]], 0.1);
  else if (coat === 'poodle') drawWool(pen, fleece, [[-0.4, -0.9, 0.42], [0.4, -0.9, 0.42], [-0.28, -1.5, 0.42], [0.28, -1.5, 0.42], [0, -2.0, 0.4]], 0.09);
  else if (coat !== 'bare') drawWool(pen, fleece, [[-0.36, -0.7, 0.32], [0.36, -0.7, 0.32], [0, -0.86, 0.36]], 0.09);
  if (horns) for (const s of [-1, 1]) {
    pen.form(near(look, 42, 0.74), limbOf([[s * 0.4, -0.66], [s * 1.0, -1.06], [s * 1.56, -0.5], [s * 1.36, 0.12], [s * 0.94, 0.06], [s * 0.98, -0.3]], [0.24, 0.26, 0.24, 0.19, 0.13, 0.06], 5), 0.1);
    pen.stroke(deep(look, near(look, 42, 0.74), 0.4), 0.06, (c) => [[1.0, -1.3, 1.02, -0.86], [1.38, -0.96, 1.2, -0.7], [1.74, -0.4, 1.4, -0.4]].forEach(([a, b, d, e]) => {
      c.moveTo(s * a, b);
      c.lineTo(s * d, e);
    }));
  }
  hat?.(pen);
}
function drawSheep(pen: Pen, fleece: Fleece, sheep: Sheep) {
  const { look } = pen;
  const { coat, color } = sheep;
  const { face, bare } = fleece;
  for (const [x, back] of [[-0.2, 1], [0.24, 1], [-0.3, 0], [0.14, 0]]) {
    pen.limb(back ? deep(look, face, 0.25) : face, [[x, -0.34], [x + 0.01, -0.03]], [0.04, 0.034], 0.018);
  }
  const slim = blobOf([[-0.4, -0.52], [-0.2, -0.66], [0.14, -0.64], [0.34, -0.74], [0.42, -0.56], [0.28, -0.32], [-0.06, -0.26], [-0.34, -0.3]]);
  const full = pen.pixel < 34 ? puffsOf(8, -0.02, -0.5, 0.31, 0.17, 0.14) : puffsOf(11, -0.02, -0.5, 0.33, 0.19, 0.12);
  if (coat === 'full' || coat === 'crest') drawWool(pen, fleece, full);
  else {
    pen.ball(bare, -0.42, -0.5, 0.05, 0.04, -0.5);
    pen.form(bare, slim);
    pen.stroke(deep(look, bare, 0.24), 0.014, (c) => {
      for (const [x, y] of [[-0.26, -0.5], [-0.12, -0.56], [-0.02, -0.42], [0.12, -0.52], [-0.2, -0.38], [0.2, -0.4]]) {
        c.moveTo(x, y);
        c.lineTo(x - 0.035, y + 0.03);
      }
    });
    if (coat === 'half') drawWool(pen, fleece, full.filter(([x]) => x < -0.02));
    if (coat === 'poodle') {
      drawWool(pen, fleece, [[0.24, -0.62, 0.13], [0.3, -0.44, 0.13], [0.14, -0.5, 0.13]]);
      drawWool(pen, fleece, [[-0.46, -0.6, 0.08]]);
      for (const x of [-0.29, 0.15]) drawWool(pen, fleece, [[x, -0.13, 0.075]]);
    }
    if (coat === 'pullover') {
      const knit = color ?? look.brights[0];
      pen.form(knit, slim);
      pen.clip(slim, () => {
        for (const x of [-0.26, -0.1, 0.06, 0.22]) pen.flat(distinct(knit, [look.pale, look.ink], 110), x, -0.9, 0.06, 0.8);
      });
    }
  }
  pen.at(0.42, -0.68, 0.15, (p) => drawSheepHead(p, fleece, sheep), 0.08, false, 0.1);
}
/** The dog has borrowed a fleece */
function drawDog(pen: Pen, fleece: Fleece) {
  const { look } = pen;
  const fur = near(look, 28, 0.5);
  const dark = deep(look, fur, 0.4);
  for (const x of [-0.3, -0.18, 0.14, 0.26]) pen.limb(fur, [[x, -0.34], [x, -0.03]], [0.045, 0.045], 0.018);
  pen.limb(fur, [[-0.38, -0.5], [-0.56, -0.62], [-0.6, -0.8]], [0.045, 0.04, 0.02], 0.018);
  drawWool(pen, fleece, puffsOf(10, -0.04, -0.5, 0.31, 0.17, 0.12));
  // Tied with a bow
  pen.at(0.38, -0.68, 0.17, (p) => {
    p.blob(fur, [[-0.6, -0.6], [0.1, -0.86], [0.6, -0.5], [1.3, -0.16], [1.3, 0.26], [0.6, 0.5], [-0.1, 0.66], [-0.62, 0.2]]);
    p.blob(look.pale, [[0.7, -0.1], [1.26, -0.1], [1.26, 0.24], [0.6, 0.46], [0.3, 0.2]], 0);
    p.ball(look.ink, 1.28, -0.12, 0.16, 0.13, 0, 0);
    p.disc(look.pale, 0.4, -0.3, 0.17);
    p.disc(look.ink, 0.46, -0.27, 0.1);
    p.arc(look.ink, 0.07, 0.9, 0.16, 0.24, 0.3, 2.4);
    p.blob(near(look, 6, 0.58), [[0.72, 0.36], [0.98, 0.34], [0.98, 0.7], [0.78, 0.74]], 0.05);
    p.blob(dark, [[-0.56, -0.46], [-0.24, -0.5], [-0.26, 0.2], [-0.5, 0.66], [-0.8, 0.3]]);
    drawWool(p, fleece, [[-0.4, -0.82, 0.32], [0.1, -0.94, 0.34], [-0.14, -1.2, 0.3]], 0.09);
  }, 0, false, 0.09);
}

// ── Tools ─────────

function drawWheel(pen: Pen, { wood, edge }: Fleece, thread: string) {
  const { look } = pen;
  for (const [a, b] of [[-0.24, -0.4], [0.24, 0.4]]) pen.limb(wood, [[a * 0.3, -0.62], [b, 0]], [0.035, 0.03], 0.016);
  pen.box(wood, -0.52, -0.3, 1.02, 0.07, 0.02, 0.016);
  pen.arc(deep(look, wood, 0.72), 0.12, 0, -0.62, 0.42);
  pen.arc(wood, 0.085, 0, -0.62, 0.42);
  for (const k of range(0, 7)) pen.line(wood, 0.03, [0, -0.62], polar(0.4, (k * TAU) / 8 + 0.2, 0, -0.62));
  pen.ball(light(look, wood, 0.4), 0, -0.62, 0.07, 0.07, 0, 0.016);
  pen.limb(wood, [[0.48, -0.28], [0.52, -0.68]], [0.024, 0.02], 0.016);
  pen.box(thread, 0.41, -0.62, 0.2, 0.16, 0.05, 0.016);
  pen.line(edge, 0.016, [0.5, -0.56], [0.02, -1.04]);
}
function drawSkein(pen: Pen, color: string) {
  const { look } = pen;
  pen.blob(color, [[0, -0.04], [0.2, 0.2], [0.24, 0.7], [0.08, 1.0], [-0.08, 1.0], [-0.24, 0.7], [-0.2, 0.2]]);
  for (const k of [-0.1, 0, 0.1]) pen.curve(k ? deep(look, color, 0.25) : light(look, color, 0.4), 0.04, [[k * 0.4, 0.08], [k * 1.2, 0.5], [k * 0.4, 0.92]]);
  pen.box(look.pale, -0.23, 0.42, 0.46, 0.13, 0.03);
}
function drawYarnBall(pen: Pen, color: string) {
  const { look } = pen;
  pen.ball(color, 0, 0, 1);
  for (const k of [-0.5, 0, 0.5]) {
    pen.arc(deep(look, color, 0.28), 0.12, k * 1.3 - 0.7, k, 1.1, -0.7, 0.5);
    pen.arc(light(look, color, 0.4), 0.1, k, 1.1 + Math.abs(k) * 0.3, 1.1, -2.1, -1.1);
  }
}
/** Shears made of one piece of steel, the hand at 0 */
function drawShears(pen: Pen, { steel }: Fleece) {
  for (const s of [-1, 1]) {
    pen.poly(steel, [[0.12, s * 0.03], [0.62, s * 0.005], [0.2, s * 0.13]], 0.022);
    pen.curve(deep(pen.look, steel, 0.5), 0.05, [[0.16, s * 0.08], [-0.02, s * 0.12], [-0.12, 0]]);
  }
}
function drawBasket(pen: Pen, fleece: Fleece) {
  const { look } = pen;
  drawWool(pen, fleece, [[-0.26, -0.5, 0.2], [0.26, -0.5, 0.2], [0, -0.66, 0.24]]);
  const shape = polyOf([[-0.46, -0.46], [0.46, -0.46], [0.36, 0], [-0.36, 0]]);
  pen.form(fleece.wood, shape);
  for (const y of [-0.36, -0.24, -0.12]) pen.line(light(look, fleece.wood, 0.4), 0.03, [-0.42 - y * -0.12, y], [0.42 - y * 0.12, y]);
  pen.limb(light(look, fleece.wood, 0.25), [[-0.48, -0.46], [0.48, -0.46]], [0.045, 0.045]);
}

type Act = 'shear' | 'pair' | 'haircut' | 'pile' | 'spin' | 'dog' | 'mirror' | 'skeins' | 'pullover' | 'sack' | 'winding' | 'carry';

// scheme-mode: semantic — green meadow, pale wool, clothes, skeins and pullovers in all strong colours
export const sheepShearingDay: PatternGenerator = {
  name: 'sheep-shearing-day',
  displayName: 'Sheep Shearing Day',
  description:
    'Shearing day on the farm. The wool runs through the meadow as one long cloud, from the sheep to the basket to the spinning wheel, while a child has fallen into the pile, the dog wears a borrowed fleece and a ram looks into the mirror.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const sheepSize = getParam(options, paramDefs, 'sheepSize');
    const woolly = getParam(options, paramDefs, 'wool');
    const farm = getParam(options, paramDefs, 'farm');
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

    const green = lerpColor(near(look, 130, level(0.66, 0.36)), near(look, 55, level(0.74, 0.38)), 0.3);
    const field = lerpColor(green, bg, single ? 0.4 : 0.12);
    const wool = lerpColor(pale, near(look, 45, 0.9), 0.1);
    const fleece: Fleece = {
      wool,
      curl: deep(look, lerpColor(wool, near(look, 35, 0.7), 0.35), 0.22),
      edge: deep(look, lerpColor(wool, near(look, 30, 0.5), 0.4), 0.5),
      face: lerpColor(near(look, 260, 0.22), ink, 0.35),
      bare: lerpColor(light(look, near(look, 10, 0.75), 0.45), wool, 0.25),
      wood: near(look, 28, level(0.42, 0.44)),
      steel: light(look, near(look, 215, 0.7), 0.3),
    };
    const { wood, steel } = fleece;
    const shift = Math.floor(scene[2] * 60);
    const colorOf = (i: number, bright = 0.52) => toned(look, nth(brights, i + shift), bright);

    pen.flat(field, -w - 0.1, -h - 0.1, w * 2 + 0.2, h * 2 + 0.2);
    const [stepX, stepY] = [0.6, 0.61];
    const [r0, r1] = [Math.floor(-h / stepY - scene[0]) - 1, Math.ceil(h / stepY - scene[0]) + 1];
    const ACTS: readonly Act[] = ['shear', 'dog', 'carry', 'pair', 'pile', 'mirror', 'winding', 'sack', 'spin', 'pullover', 'skeins', 'haircut'];
    /** Where the cloud of wool passes the middle of a scene */
    const PASS: Record<Act, number> = { shear: -0.12, mirror: -0.34, spin: -0.27, pile: -0.1, haircut: -0.13, skeins: -0.08, dog: -0.33, winding: -0.31, pair: -0.32, sack: -0.27, pullover: -0.32, carry: -0.36 };

    for (let row = r0; row <= r1; row++) {
      const base = (row + scene[0]) * stepY;
      if (base - 0.6 > h || base + 0.2 < -h) continue;
      const offset = scene[3] + wrapIndex(row, 2) * 0.5 + wrapIndex(row * 3, 7) * 0.04;
      const from = Math.floor(-w / stepX - offset) - 2;
      const to = Math.ceil(w / stepX - offset) + 2;
      const actOf = (q: number) => nth(ACTS, q * 5 + row * 3 + shift);
      const xOf = (q: number) => (q + offset + (rolls(place(1, q, row), 1)[0] - 0.5) * 0.06) * stepX;
      const flipOf = (q: number) => rolls(place(1, q, row), 2)[1] < 0.5;

      // The hill, with a hedge or a fence and sheep who still wait
      const crest = (x: number) => base - 0.385 + 0.02 * Math.sin(x * 2.9 + row * 2.2 + scene[1] * 6) + 0.008 * Math.sin(x * 7 + row);
      const near0 = Math.floor(-w / 0.05) - 1;
      const near1 = Math.ceil(w / 0.05) + 1;
      pen.form(light(look, field, 0.16), (c) => {
        c.moveTo(near0 * 0.05, base + 0.3);
        for (let k = near0; k <= near1; k++) c.lineTo(k * 0.05, crest(k * 0.05));
        c.lineTo(near1 * 0.05, base + 0.3);
        c.closePath();
      }, 0);
      pen.stroke(light(look, field, 0.45), 0.007, (c) => {
        for (let k = near0; k <= near1; k++) if (k === near0) c.moveTo(k * 0.05, crest(k * 0.05));
        else c.lineTo(k * 0.05, crest(k * 0.05));
      });
      pen.form(field, (c) => {
        c.moveTo(near0 * 0.05, base + 0.3);
        for (let k = near0; k <= near1; k++) c.lineTo(k * 0.05, base - 0.05 + 0.014 * Math.sin(k * 0.05 * 3.3 + row * 1.3));
        c.lineTo(near1 * 0.05, base + 0.3);
        c.closePath();
      }, 0);

      for (let i = Math.floor(-w / 0.11) - 1; i <= w / 0.11 + 1; i++) {
        const own = rolls(place(2, Math.floor(i / 6), row), 1);
        if (own[0] > farm * 0.8) continue;
        const [a, b] = [i * 0.11, (i + 1) * 0.11];
        for (const y of [0.028, 0.055]) pen.limb(wood, [[a, crest(a) - y], [b, crest(b) - y]], [0.005, 0.005], 0.003);
        pen.box(light(look, wood, 0.15), a - 0.007, crest(a) - 0.075, 0.014, 0.085, 0.004, 0.003);
      }
      for (let i = Math.floor(-w / 0.31) - 1; i <= w / 0.31 + 1; i++) {
        const own = rolls(place(3, i, row), 5);
        const x = (i + own[0] * 0.6) * 0.31;
        const y = crest(x) + 0.012;
        if (own[1] < 0.72) pen.at(x, y, 0.115, (p) => drawSheep(p, fleece, { coat: 'full', mood: own[2] < 0.4 ? 'shut' : 'calm' }), 0, own[3] < 0.5, 0.03);
        else if (own[4] < farm) {
          const leaf = near(look, 145, level(0.46, 0.4));
          pen.box(wood, x - 0.009, y - 0.08, 0.018, 0.09, 0.003);
          pen.form(leaf, [ballOf(x, y - 0.14, 0.06), ballOf(x - 0.045, y - 0.1, 0.045), ballOf(x + 0.045, y - 0.1, 0.045)]);
          for (const [dx, dy] of [[-0.03, -0.13], [0.02, -0.16], [0.045, -0.11], [-0.005, -0.1]]) pen.disc(near(look, 6, 0.55), x + dx, y + dy, 0.009);
        }
      }
      // Flowers and grass
      for (let i = Math.floor(-w / 0.075) - 1; i <= w / 0.075 + 1; i++) {
        const own = rolls(place(4, i, row), 5);
        const [x, y] = [(i + own[0]) * 0.075, base + 0.03 + own[1] * 0.17];
        if (own[2] < 0.3 + farm * 0.25) {
          for (const k of range(0, 4)) pen.disc(own[3] < 0.5 ? pale : colorOf(i, 0.72), ...polar(0.0068, (k * TAU) / 5, x, y), 0.0052);
          pen.disc(near(look, 45, 0.7), x, y, 0.004);
        } else for (const k of [-1, 0, 1]) pen.line(deep(look, field, 0.3), 0.004, [x + k * 0.003, y], [x + k * 0.01, y - 0.018]);
      }

      // The long cloud: up between the scenes, down where wool comes or goes
      const cloud: [number, number, number][] = [];
      const spot = (k: number): Dot => {
        const q = Math.floor(k / 2);
        const x = xOf(q);
        if (k % 2 === 0) return [x, base + PASS[actOf(q)]];
        return [(x + xOf(q + 1)) / 2, base - 0.3 - rolls(place(5, q, row), 1)[0] * 0.07];
      };
      for (let k = from * 2; k < to * 2; k++) {
        const [a, b] = [spot(k), spot(k + 1)];
        for (let s = 0; s < 6; s++) {
          const own = rolls(place(6, k, row, s), 2);
          const t = s / 6;
          const ease = t * t * (3 - 2 * t);
          const x = mix(a[0], b[0], t);
          if (Math.abs(x) > w + 0.15) continue;
          const side = s % 2 ? 1 : -1;
          const r = (0.024 + own[0] * 0.015) * (0.45 + woolly * 0.72);
          cloud.push([x, mix(a[1], b[1], ease) + side * r * 0.62, r]);
          cloud.push([x + 0.022, mix(a[1], b[1], ease) - side * r * 0.75, r * (0.82 + own[1] * 0.25)]);
        }
      }
      drawWool(pen, fleece, cloud, 0.0042);

      for (let q = from; q <= to; q++) {
        const own = rolls(place(7, q, row), 20);
        const x = xOf(q);
        if (Math.abs(x) > w + 0.45) continue;
        const act = actOf(q);
        const y = base + 0.02;
        const who = (k: number) => own.slice(k * 3, k * 3 + 3);
        const [dyeA, dyeB, dyeC] = [colorOf(q), colorOf(q + 1 + row), colorOf(q + 3)];

        pen.at(x, y, 1, (n) => {
          const person = (px: number, py: number, size: number, k: number, pose: Partial<Person>, left = false, old = false) => {
            const one = lookFor(look, ...(who(k) as [number, number, number]));
            n.at(px, py, size, (p) => drawPerson(p, {
              ...one,
              face: 1,
              hair: old ? light(look, one.hair, 0.8) : one.hair,
              cut: old ? (own[18] < 0.5 ? 'bun' : 'short') : one.cut,
              glasses: old ? near(look, 45, 0.6) : undefined,
              cloth: k ? 'stripes' : 'apron',
              ...pose,
            }), 0, left, 0.015);
          };
          const straw = (g: Pen) => {
            g.ball(near(look, 45, 0.74), 0, -0.62, 1.7, 0.24);
            g.form(near(look, 45, 0.74), (c) => {
              c.ellipse(0, -0.66, 0.86, 0.72, 0, Math.PI, 0);
              c.closePath();
            });
            g.limb(dyeB, [[-0.84, -0.76], [0, -0.82], [0.84, -0.76]], [0.12, 0.12, 0.12], 0);
          };
          const sheep = (sx: number, sy: number, size: number, which: Sheep, left = false) => n.at(sx, sy, size * sheepSize, (p) => drawSheep(p, fleece, which), 0, left, 0.02);
          const bits = (list: readonly (readonly [number, number, number])[]) => drawWool(n, fleece, list, 0.0045);

          if (act === 'shear') {
            sheep(0.06, 0, 0.32, { coat: 'half', mood: 'shut' });
            person(-0.17, 0, 0.37, 0, { hip: [-0.05, -0.45], neck: [0.13, -0.69], hands: [[0.38, -0.55], [0.3, -0.42]], feet: [[0.05, 0], [-0.16, 0]], tilt: 0.15, hat: straw, short: true, hold: (g) => g.at(0.41, -0.55, 0.34, (f) => drawShears(f, fleece), 0.15, false, 0.03) });
            bits([[-0.03, 0.01, 0.028], [0.03, 0.02, 0.026], [0.0, -0.02, 0.026], [-0.08, 0.02, 0.022]]);
          } else if (act === 'mirror') {
            // A handsome ram, now that one can see him
            n.box(wood, 0.13, -0.36, 0.13, 0.34, 0.06);
            n.box(light(look, steel, 0.45), 0.143, -0.345, 0.104, 0.31, 0.05, 0);
            n.clip(boxOf(0.143, -0.345, 0.104, 0.31, 0.05), () => n.at(0.19, -0.215, 0.045 * sheepSize, (p) => drawSheepHead(p, fleece, { coat: 'bare', horns: true, mood: 'proud' }), 0, true, 0.1));
            for (const s of [-1, 1]) n.limb(wood, [[0.195 + s * 0.05, -0.03], [0.195 + s * 0.085, 0.01]], [0.009, 0.008]);
            sheep(-0.13, 0, 0.36, { coat: 'bare', horns: true, mood: 'proud' });
          } else if (act === 'spin') {
            n.at(0.13, 0.005, 0.25, (p) => drawWheel(p, fleece, dyeA), 0, false, 0.02);
            n.box(wood, -0.17, -0.12, 0.13, 0.02, 0.005);
            for (const k of [-0.155, -0.055]) n.limb(wood, [[k, -0.105], [k, 0]], [0.007, 0.006]);
            person(-0.1, 0.005, 0.38, 0, { hip: [0, -0.34], neck: [0.02, -0.65], feet: [[0.2, 0], [0.24, -0.01]], hands: [[0.3, -0.62], [0.22, -0.5]], skirt: 0.24, mood: 'smile' }, false, own[17] < 0.5);
            bits([[0.02, -0.27, 0.022], [0.045, -0.25, 0.018], [0.0, -0.29, 0.024]]);
          } else if (act === 'pile') {
            bits([[-0.17, -0.02, 0.05], [0.17, -0.02, 0.05], [-0.09, -0.04, 0.055], [0.09, -0.04, 0.055], [-0.12, -0.1, 0.045], [0.12, -0.1, 0.045]]);
            // Only the legs and one hand are to be seen
            const one = lookFor(look, own[0], own[1], own[2]);
            for (const [a, b, d] of [[-0.02, -0.06, -0.24], [0.03, 0.05, -0.27]]) {
              n.limb(one.legs, [[a, -0.08], [(a + b) / 2 - 0.012, (d - 0.08) / 2], [b, d]], [0.019, 0.017, 0.014]);
              n.blob(one.shoes, [[b - 0.014, d + 0.004], [b + 0.014, d + 0.004], [b + 0.044, d - 0.014], [b + 0.036, d - 0.03], [b - 0.014, d - 0.024]]);
            }
            n.limb(one.top, [[0.09, -0.08], [0.12, -0.18]], [0.015, 0.013]);
            for (const k of [-0.7, -0.35, 0, 0.35]) n.limb(one.skin, [[0.121, -0.19], polar(0.027, -Math.PI / 2 + k + 0.15, 0.121, -0.19)], [0.0085, 0.0045], 0.003);
            bits([[-0.05, -0.1, 0.05], [0.04, -0.095, 0.05], [0, -0.03, 0.055], [0.1, -0.09, 0.036], [0.22, 0.0, 0.032], [-0.22, 0.0, 0.032]]);
            sheep(-0.24, 0.045, 0.2, { coat: 'bare', mood: 'wide' });
          } else if (act === 'haircut') {
            n.box(dyeB, -0.12, -0.075, 0.24, 0.022, 0.006);
            n.limb(steel, [[0, -0.06], [0, 0.005]], [0.012, 0.03]);
            sheep(0.0, -0.075, 0.28, { coat: own[16] < 0.5 ? 'crest' : 'poodle', mood: 'proud', color: dyeA });
            person(-0.2, 0.01, 0.38, 0, { neck: [0.05, -0.75], hands: [[0.32, -0.9], [0.27, -0.76]], feet: [[0.07, 0], [-0.1, 0]], hold: (g) => {
              g.at(0.35, -0.92, 0.24, (f) => drawShears(f, fleece), -0.3, false, 0.03);
              g.box(dyeC, 0.26, -0.82, 0.09, 0.025, 0.005, 0.01);
            } });
          } else if (act === 'dog') {
            person(-0.2, -0.02, 0.29, 1, { crown: 1.35, hands: [[0.26, -0.56], [0.2, -0.5]], feet: [[0.08, 0], [-0.07, 0]], mood: 'smile' });
            n.at(0.0, 0.01, 0.31 * sheepSize, (p) => drawDog(p, fleece), 0, false, 0.02);
            sheep(0.25, 0.04, 0.19, { coat: 'full', mood: 'wide' }, true);
          } else if (act === 'skeins') {
            for (const k of [-0.25, 0.25]) n.limb(wood, [[k, 0.01], [k, -0.39]], [0.009, 0.008]);
            n.curve(ink, 0.004, [[-0.25, -0.375], [0, -0.35], [0.25, -0.375]]);
            for (const [k, i] of [[-0.18, 0], [-0.09, 1], [0.0, 2], [0.09, 3], [0.18, 4]]) n.at(k, -0.352 - Math.abs(k) * 0.08, 0.135, (p) => drawSkein(p, colorOf(q + i)), (own[15] - 0.5) * 0.12, false, 0.04);
            person(-0.06, 0.03, 0.29, 1, { crown: 1.3, hands: [[0.14, -0.92], [-0.04, -0.94]], feet: [[0.06, 0], [-0.06, 0]], mood: 'smile', skirt: own[14] < 0.5 ? 0.18 : 0 });
            n.at(0.13, 0.03, 0.15, (p) => drawBasket(p, fleece), 0, false, 0.03);
          } else if (act === 'winding') {
            // One holds the skein, one winds
            n.box(wood, -0.215, -0.115, 0.13, 0.02, 0.005);
            for (const k of [-0.2, -0.1]) n.limb(wood, [[k, -0.1], [k, 0.01]], [0.007, 0.006]);
            person(-0.15, 0.01, 0.38, 0, { hip: [0, -0.32], neck: [0.02, -0.63], feet: [[0.2, 0], [0.24, -0.01]], hands: [[0.27, -0.52], [0.22, -0.6]], skirt: 0.24, mood: 'shut', hold: (g) => g.at(0.29, -0.58, 0.075, (f) => drawYarnBall(f, dyeA), 0, false, 0.12) }, false, true);
            person(0.17, 0.02, 0.29, 1, { crown: 1.35, hands: [[0.29, -0.56], [0.25, -0.66]], feet: [[0.06, 0], [-0.07, 0]], mood: 'oh' }, true);
            for (const k of [0, 0.006, 0.012]) n.curve(k === 0.006 ? light(look, dyeA, 0.3) : dyeA, 0.006, [[0.094, -0.15 - k], [0.085, -0.115 + k], [0.105, -0.13 + k], [0.105, -0.175 - k]], true);
            n.curve(dyeA, 0.004, [[-0.04, -0.21], [0.02, -0.17], [0.09, -0.18]]);
            n.at(0.0, 0.03, 0.028, (p) => drawYarnBall(p, dyeB), 0, false, 0.12);
          } else if (act === 'pair') {
            // Which one was which?
            person(0.0, -0.03, 0.29, 1, { crown: 1.35, face: 0, hands: [[-0.12, -0.44], [0.07, -0.66]], feet: [[0.06, 0], [-0.06, 0]], mood: 'oh', skirt: own[14] < 0.5 ? 0.18 : 0 });
            sheep(-0.18, 0.01, 0.31, { coat: 'full', mood: 'wide' });
            sheep(0.19, 0.02, 0.28, { coat: 'bare', mood: own[13] < 0.5 ? 'calm' : 'shut' }, true);
          } else if (act === 'sack') {
            person(0.0, -0.14, 0.32, 1, { crown: 1.3, hands: [[-0.24, -0.82], [0.24, -0.86]], face: 0, feet: [[0.06, 0], [-0.06, 0]], mood: 'smile' });
            bits([[-0.075, -0.2, 0.036], [0.075, -0.2, 0.036], [-0.02, -0.19, 0.036], [0.03, -0.2, 0.034]]);
            n.blob(light(look, near(look, 38, 0.62), 0.25), [[-0.12, -0.19], [0, -0.175], [0.12, -0.19], [0.14, -0.07], [0.11, 0.01], [-0.11, 0.01], [-0.14, -0.07]]);
            n.box(dyeB, -0.045, -0.13, 0.09, 0.07, 0.01, 0.003);
            n.line(pale, 0.004, [-0.03, -0.115], [0.03, -0.115], [0.03, -0.075], [-0.03, -0.075], [-0.03, -0.115]);
            sheep(-0.23, 0.02, 0.24, { coat: 'bare', mood: 'calm' });
            n.at(0.24, 0.015, 0.14, (p) => drawBasket(p, fleece), 0, false, 0.03);
          } else if (act === 'pullover') {
            // The first one is ready
            n.box(wood, -0.235, -0.115, 0.13, 0.02, 0.005);
            for (const k of [-0.22, -0.12]) n.limb(wood, [[k, -0.1], [k, 0.01]], [0.007, 0.006]);
            person(-0.17, 0.01, 0.38, 0, { hip: [0, -0.32], neck: [0.02, -0.63], feet: [[0.2, 0], [0.24, -0.01]], hands: [[0.24, -0.5], [0.2, -0.5]], skirt: 0.24, cloth: 'dots', hold: (g) => {
              g.blob(dyeB, [[0.16, -0.5], [0.34, -0.5], [0.36, -0.28], [0.26, -0.24], [0.15, -0.3]]);
              for (const [a, b] of [[0.12, 0.34], [0.36, 0.18]]) g.line(steel, 0.016, [a, -0.6], [b, -0.47]);
            } }, false, true);
            sheep(0.15, 0.01, 0.31, { coat: 'pullover', mood: 'proud', color: dyeA });
          } else {
            person(-0.04, 0, 0.38, 0, { hands: [[-0.2, -1.0], [0.2, -1.0]], face: 0, feet: [[0.13, 0], [-0.12, 0]], cloth: 'suit' });
            n.at(-0.04, -0.375, 0.2, (p) => drawBasket(p, fleece), 0, false, 0.025);
            sheep(0.2, 0.02, 0.24, { coat: 'bare', mood: 'wide' }, true);
            sheep(-0.24, 0.03, 0.18, { coat: 'full', mood: 'calm' });
          }
        }, 0, flipOf(q));
      }
    }
    ctx.restore();
  },
};
