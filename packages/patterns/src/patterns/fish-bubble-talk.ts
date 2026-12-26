import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bubbleSize', label: 'Bubble Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'chatter', label: 'Chatter', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'reef', label: 'Reef', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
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

// ── What they talk about: each thing fits into a circle of radius 1 ─────────

type Word = (pen: Pen, color: string, mark: string) => void;

const SANDWICH: Word = (pen, _, mark) => {
  const { look } = pen;
  const crust = near(look, 32, 0.6);
  const crumb = light(look, near(look, 40, 0.85), 0.4);
  const slice = (y: number) => {
    pen.poly(crust, [[-0.72, y + 0.12], [0.02, y - 0.3], [0.74, y + 0.06], [0.7, y + 0.2], [-0.04, y + 0.5], [-0.7, y + 0.26]]);
    pen.facet(crumb, [-0.72, y + 0.12], [0.02, y - 0.3], [0.74, y + 0.06], [-0.02, y + 0.36]);
  };
  slice(0.22);
  pen.curve(near(look, 110, 0.55), 0.16, [[-0.7, 0.24], [-0.5, 0.42], [-0.34, 0.36], [-0.04, 0.6], [0.2, 0.42], [0.42, 0.42], [0.72, 0.2]]);
  pen.poly(near(look, 5, 0.52), [[-0.68, 0.16], [-0.02, 0.44], [0.7, 0.12], [0.68, 0.24], [-0.02, 0.56], [-0.66, 0.28]]);
  pen.poly(near(look, 47, 0.82), [[-0.72, 0.06], [-0.02, 0.36], [0.72, 0.02], [0.4, 0.3], [0.24, 0.5], [0.12, 0.38], [-0.3, 0.3]]);
  slice(-0.18);
  pen.line(mark, 0.05, [0.1, -0.12], [0.2, -0.86]);
  pen.ball(near(look, 5, 0.52), 0.2, -0.78, 0.13);
};
const STORM: Word = (pen) => {
  const { look } = pen;
  pen.poly(near(look, 47, 0.84), [[0.02, 0.1], [0.3, 0.1], [0.14, 0.4], [0.32, 0.4], [-0.14, 0.92], [0.0, 0.54], [-0.16, 0.54]]);
  pen.blob(lerpColor(near(look, 220, 0.42), look.ink, 0.12), [[-0.7, 0.18], [-0.74, -0.1], [-0.5, -0.26], [-0.36, -0.56], [-0.02, -0.62], [0.2, -0.46], [0.5, -0.46], [0.6, -0.18], [0.76, 0.0], [0.64, 0.2], [0, 0.24]]);
  for (const x of [-0.46, 0.5]) pen.line(near(look, 205, 0.7), 0.08, [x, 0.42], [x - 0.08, 0.64]);
};
const CARROT: Word = (pen) => {
  const { look } = pen;
  for (const [x, y] of [[0.2, -0.86], [0.5, -0.8], [0.74, -0.52]]) pen.limb(near(look, 120, 0.48), [[0.3, -0.34], [x, y]], [0.05, 0.1]);
  pen.limb(near(look, 18, 0.58), [[0.28, -0.32], [-0.1, 0.14], [-0.62, 0.7]], [0.25, 0.19, 0.03]);
  for (const [x, y] of [[0.2, -0.04], [-0.06, 0.06], [-0.18, 0.34]]) pen.line(deep(look, near(look, 18, 0.58), 0.35), 0.05, [x - 0.09, y - 0.08], [x + 0.02, y + 0.04]);
};
const ROCKET: Word = (pen, color, mark) => {
  const { look } = pen;
  pen.at(0, 0, 1, (p) => {
    p.blob(near(look, 47, 0.84), [[-0.16, 0.5], [0.16, 0.5], [0.1, 0.8], [0, 0.96], [-0.1, 0.8]]);
    for (const s of [-1, 1]) p.poly(mark, [[s * 0.2, 0.1], [s * 0.48, 0.42], [s * 0.44, 0.62], [s * 0.18, 0.46]]);
    p.blob(color, [[0, -0.88], [0.24, -0.5], [0.27, 0.0], [0.18, 0.48], [-0.18, 0.48], [-0.27, 0.0], [-0.24, -0.5]]);
    p.ball(near(look, 205, 0.8), 0, -0.24, 0.13);
  }, 0.6);
};
const MOON: Word = (pen) => {
  const { look } = pen;
  const gold = near(look, 47, 0.86);
  pen.form(gold, (c) => {
    c.arc(-0.06, 0, 0.66, 0.7, TAU - 0.7);
    c.quadraticCurveTo(-0.02, 0, 0.44, 0.425);
    c.closePath();
  });
  for (const [x, y, r] of [[0.52, -0.1, 0.12], [0.3, 0.12, 0.07]]) pen.disc(gold, x, y, r);
};
const UMBRELLA: Word = (pen, color, mark) => {
  const { look } = pen;
  pen.stroke(look.ink, 0.08, (c) => {
    c.moveTo(0, -0.66);
    c.lineTo(0, 0.6);
    c.arc(-0.14, 0.6, 0.14, 0, Math.PI);
  });
  const shell: Trace = (c) => {
    c.arc(0, 0.02, 0.72, Math.PI, 0);
    for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.54 - i * 0.36, -0.16, 0.36 - i * 0.36, 0.02);
    c.closePath();
  };
  pen.form(color, shell);
  pen.clip(shell, () => {
    for (const s of [-1, 1]) pen.facet(mark, [0, -0.72], [s * 0.36, 0.1], [s * 0.76, 0.1], [s * 0.6, -0.5]);
  });
};
const SOCK: Word = (pen, color, mark) => {
  const shape = blobOf([[-0.34, -0.76], [0.14, -0.76], [0.14, -0.1], [0.26, 0.12], [0.66, 0.3], [0.62, 0.62], [0.2, 0.68], [-0.26, 0.42], [-0.36, 0.0]]);
  pen.form(color, shape);
  pen.clip(shape, () => {
    for (const y of [-0.44, -0.18, 0.08]) pen.line(mark, 0.12, [-0.6, y], [0.4, y]);
    pen.disc(mark, 0.62, 0.5, 0.2, 0.26);
    pen.flat(light(pen.look, color, 0.5), -0.5, -0.9, 0.9, 0.26);
  });
};
const HOUSE: Word = (pen, color, mark) => {
  const { look } = pen;
  pen.box(mark, 0.24, -0.72, 0.16, 0.4);
  pen.box(light(look, near(look, 40, 0.85), 0.4), -0.46, -0.12, 0.92, 0.7);
  pen.poly(color, [[-0.66, -0.08], [0, -0.74], [0.66, -0.08]]);
  pen.box(mark, -0.1, 0.16, 0.24, 0.42);
  pen.box(near(look, 47, 0.84), 0.22, 0.12, 0.16, 0.18);
  pen.box(near(look, 47, 0.84), -0.36, 0.12, 0.16, 0.18);
};
const HEART: Word = (pen, color) => {
  pen.blob(color, [[0, 0.68], [-0.5, 0.2], [-0.66, -0.2], [-0.42, -0.52], [-0.12, -0.46], [0, -0.26], [0.12, -0.46], [0.42, -0.52], [0.66, -0.2], [0.5, 0.2]]);
  pen.disc(light(pen.look, color, 0.6), -0.34, -0.22, 0.09, 0.15, 0.5);
};
const HAT: Word = (pen, color, mark) => {
  pen.ball(color, 0, 0.36, 0.76, 0.2);
  pen.blob(color, [[-0.4, 0.34], [-0.38, -0.36], [-0.1, -0.5], [0.12, -0.42], [0.36, -0.5], [0.4, 0.34], [0, 0.42]]);
  pen.curve(mark, 0.16, [[-0.4, 0.16], [0, 0.26], [0.4, 0.16]]);
  pen.limb(light(pen.look, mark, 0.4), [[0.3, 0.12], [0.5, -0.3], [0.44, -0.66]], [0.05, 0.11, 0.02]);
};
const CACTUS: Word = (pen, color, mark) => {
  const { look } = pen;
  const green = near(look, 140, 0.5);
  pen.limb(green, [[0, 0.3], [0, -0.6]], [0.2, 0.18]);
  for (const s of [-1, 1]) pen.limb(green, [[s * 0.14, 0.02 - s * 0.1], [s * 0.44, 0 - s * 0.1], [s * 0.46, -0.34 - s * 0.1]], [0.09, 0.1, 0.09]);
  for (const [x, y] of [[-0.06, -0.5], [0.08, -0.3], [-0.06, -0.1], [0.08, 0.1], [0.46, -0.3], [-0.46, -0.1]]) pen.line(look.pale, 0.04, [x - 0.05, y - 0.05], [x + 0.05, y + 0.05]);
  pen.ball(near(look, 5, 0.6), 0, -0.76, 0.13);
  pen.poly(color, [[-0.36, 0.26], [0.36, 0.26], [0.26, 0.72], [-0.26, 0.72]]);
  pen.line(mark, 0.1, [-0.3, 0.44], [0.3, 0.44]);
};
const CUPCAKE: Word = (pen, color, mark) => {
  const { look } = pen;
  pen.poly(color, [[-0.46, 0.08], [0.46, 0.08], [0.32, 0.66], [-0.32, 0.66]]);
  for (const x of [-0.2, 0, 0.2]) pen.line(mark, 0.06, [x * 1.2, 0.12], [x, 0.62]);
  pen.blob(look.pale, [[-0.56, 0.1], [-0.52, -0.14], [-0.3, -0.24], [-0.24, -0.46], [0, -0.64], [0.24, -0.46], [0.3, -0.24], [0.52, -0.14], [0.56, 0.1], [0, 0.16]]);
  pen.ball(near(look, 5, 0.5), 0.02, -0.7, 0.14);
};
const ARGUMENTS: readonly Word[] = [HEART, MOON, HAT, UMBRELLA, CUPCAKE, SOCK, CARROT, HOUSE];

// ── Bubbles ─────────

/** A bubble of glass, radius 1 */
function drawBubble(pen: Pen, glass: string, draw?: (pen: Pen) => void) {
  const { look } = pen;
  const skin = blobOf([[0, -1], [0.72, -0.72], [1.02, 0.02], [0.7, 0.72], [-0.02, 0.98], [-0.74, 0.7], [-0.99, -0.03], [-0.7, -0.74]]);
  pen.form(withAlpha(glass, 0.5), skin, 0);
  if (draw) pen.at(0, 0.02, 0.72, draw, 0, false, 0.06);
  pen.stroke(light(look, glass, 0.7), 0.06, skin);
  if (pen.pixel < 6) return;
  pen.arc(look.pale, 0.1, 0, 0, 0.8, Math.PI * 1.1, Math.PI * 1.42);
  pen.disc(look.pale, -0.2, -0.8, 0.06);
  pen.arc(look.pale, 0.05, 0, 0, 0.82, 0.25, 0.75);
}

// ── Who is talking: about 1 long, looks to the right, the mouth is given beside each ─────────

interface Tones {
  main: string;
  belly: string;
  fin: string;
  mark: string;
}

function drawEye(pen: Pen, x: number, y: number, r: number, mood: 'cross' | 'calm' | 'wide' = 'calm', lid = '') {
  const { look } = pen;
  pen.ball(look.pale, x, y, r, r, 0, 0.008);
  pen.disc(look.ink, x + r * 0.25, y + r * 0.05, r * 0.56);
  pen.disc(look.pale, x + r * 0.42, y - r * 0.18, r * 0.18);
  if (mood !== 'wide' && lid) {
    const turn = mood === 'cross' ? 0.5 : -0.1;
    pen.form(lid, (c) => {
      c.arc(x, y, r * 1.08, Math.PI + turn, TAU + turn);
      c.closePath();
    }, 0.008);
  }
}

function drawPike(pen: Pen, { main, belly, fin, mark }: Tones) {
  const { look } = pen;
  pen.blob(fin, [[-0.42, 0], [-0.6, -0.16], [-0.66, -0.14], [-0.58, 0.0], [-0.66, 0.15], [-0.6, 0.16]]);
  pen.blob(fin, [[-0.34, -0.06], [-0.36, -0.2], [-0.2, -0.19], [-0.16, -0.07]]);
  pen.blob(fin, [[-0.3, 0.05], [-0.3, 0.18], [-0.18, 0.15], [-0.14, 0.05]]);
  const body = blobOf([[-0.46, -0.005], [-0.3, -0.07], [0, -0.115], [0.2, -0.105], [0.36, -0.055], [0.56, -0.03], [0.6, 0.0], [0.5, 0.014], [0.58, 0.05], [0.54, 0.075], [0.34, 0.095], [0, 0.11], [-0.3, 0.06]]);
  pen.form(main, body);
  pen.clip(body, () => {
    pen.blob(belly, [[-0.5, 0.04], [0, 0.06], [0.4, 0.04], [0.7, 0.02], [0.6, 0.2], [-0.5, 0.2]], 0);
    for (let k = 0; k < 13; k++) pen.disc(mark, -0.38 + k * 0.045, -0.045 + 0.045 * Math.sin(k * 2.4), 0.017, 0.012);
  });
  pen.curve(look.ink, 0.011, [[0.52, 0.013], [0.42, 0.022], [0.34, 0.05]]);
  pen.blob(fin, [[0.1, 0.08], [0.02, 0.18], [0.12, 0.17], [0.18, 0.09]]);
  drawEye(pen, 0.27, -0.055, 0.036, 'cross', deep(look, main, 0.2));
}

function drawRound(pen: Pen, { main, belly, fin, mark }: Tones, high: number, pattern: 'bars' | 'spots' | 'spikes' | 'plain', mood: 'cross' | 'calm' | 'wide') {
  const { look } = pen;
  pen.blob(fin, [[-0.36, 0], [-0.56, -0.22], [-0.64, -0.16], [-0.55, 0.0], [-0.64, 0.18], [-0.56, 0.22]]);
  pen.blob(fin, [[-0.2, -high * 0.8], [-0.12, -high * 1.4], [0.1, -high * 1.35], [0.14, -high * 0.9]]);
  pen.blob(fin, [[-0.12, high * 0.8], [-0.18, high * 1.35], [0.02, high * 1.25], [0.06, high * 0.9]]);
  if (pattern === 'spikes') for (const k of range(0, 13)) {
    const a = 0.45 + (k / 13) * 5.4;
    const [x, y] = polar(1, a);
    pen.poly(fin, [[x * 0.38 - y * 0.03, y * high * 0.92 + x * 0.03], [x * 0.48, y * high * 1.24], [x * 0.38 + y * 0.03, y * high * 0.92 - x * 0.03]]);
  }
  const body = blobOf([[-0.42, 0], [-0.24, -high * 0.8], [0.06, -high], [0.3, -high * 0.72], [0.42, -high * 0.1], [0.36, high * 0.42], [0.1, high], [-0.22, high * 0.8]]);
  pen.form(main, body);
  pen.clip(body, () => {
    pen.disc(belly, 0.1, high * 1.05, 0.44, high * 0.72);
    if (pattern === 'bars') for (const x of [-0.24, -0.04, 0.16]) pen.curve(mark, 0.065, [[x - 0.03, -high * 1.1], [x + 0.03, 0], [x - 0.03, high * 1.1]]);
    if (pattern === 'spots' || pattern === 'spikes') for (const [x, y, r] of [[-0.2, -0.3, 0.05], [-0.04, -0.6, 0.06], [-0.28, 0.1, 0.035], [-0.02, -0.1, 0.045], [0.12, -0.72, 0.035]]) pen.disc(mark, x, y * high, r);
  });
  pen.blob(fin, [[-0.02, high * 0.1], [-0.2, high * 0.16], [-0.2, high * 0.55], [-0.02, high * 0.42]]);
  pen.ball(deep(look, main, 0.25), 0.41, high * 0.12, 0.04, 0.052);
  pen.disc(deep(look, main, 0.75), 0.42, high * 0.12, 0.022, 0.032);
  drawEye(pen, 0.25, -high * 0.24, 0.062, mood, deep(look, main, 0.2));
}

function drawCrab(pen: Pen, { main, belly, mark }: Tones) {
  const { look } = pen;
  for (const s of [-1, 1]) {
    for (const k of [0, 1, 2]) pen.limb(main, [[s * 0.2, 0.0 + k * 0.03], [s * (0.36 + k * 0.03), -0.06 + k * 0.07], [s * (0.42 + k * 0.02), 0.14 + k * 0.02]], [0.026, 0.022, 0.01]);
    pen.limb(main, [[s * 0.22, -0.08], [s * 0.38, -0.16], [s * 0.34, -0.28]], [0.032, 0.03, 0.03]);
    pen.blob(main, [[s * 0.32, -0.26], [s * 0.22, -0.36], [s * 0.26, -0.5], [s * 0.33, -0.39], [s * 0.42, -0.5], [s * 0.45, -0.36], [s * 0.38, -0.27]]);
    pen.line(main, 0.026, [s * 0.08, -0.12], [s * 0.09, -0.24]);
    drawEye(pen, s * 0.09, -0.25, 0.042, 'wide');
  }
  pen.blob(main, [[-0.28, -0.04], [-0.17, -0.16], [0.17, -0.16], [0.28, -0.04], [0.18, 0.1], [-0.18, 0.1]]);
  for (const [x, y] of [[-0.14, -0.09], [0.0, -0.12], [0.15, -0.08]]) pen.disc(mark, x, y, 0.022);
  pen.disc(deep(look, main, 0.7), 0, 0.01, 0.018);
  pen.disc(belly, 0, 0.075, 0.13, 0.022);
}

function drawOctopus(pen: Pen, { main, belly, mark }: Tones) {
  const { look } = pen;
  for (const [i, x] of [-0.42, -0.3, -0.17, -0.05, 0.07, 0.19, 0.31, 0.42].entries()) {
    const s = Math.sign(x);
    const arm: Dot[] = [[x * 0.45, 0.02], [x * 0.85, 0.2], [x * 1.05 + s * 0.06, 0.3 - (i % 2) * 0.05], [x * 1.2 + s * 0.1, 0.2 - (i % 3) * 0.04], [x * 1.12 + s * 0.02, 0.15]];
    pen.limb(i % 2 ? main : deep(look, main, 0.14), arm, [0.07, 0.055, 0.042, 0.03, 0.014]);
    if (pen.pixel > 90) for (const t of [0.35, 0.62]) pen.disc(belly, ...between(arm[1], arm[2], t), 0.014);
  }
  pen.blob(main, [[0, -0.52], [0.24, -0.42], [0.29, -0.2], [0.2, 0.02], [0.24, 0.12], [0, 0.17], [-0.24, 0.12], [-0.2, 0.02], [-0.29, -0.2], [-0.24, -0.42]]);
  for (const [x, y, r] of [[-0.12, -0.4, 0.035], [0.06, -0.44, 0.025], [0.17, -0.34, 0.03], [-0.02, -0.33, 0.018]]) pen.disc(mark, x, y, r);
  for (const s of [-1, 1]) drawEye(pen, s * 0.11, -0.12, 0.066, 'cross', deep(look, main, 0.2));
  pen.ball(deep(look, main, 0.65), 0, 0.03, 0.05, 0.036, 0, 0.012);
}

function drawTurtle(pen: Pen, { main, belly, fin, mark }: Tones) {
  const { look } = pen;
  for (const [x, y, a, b] of [[-0.3, 0.06, -0.44, 0.18], [0.2, 0.06, 0.02, 0.28]]) pen.limb(belly, [[x, y], [a, b]], [0.06, 0.03]);
  pen.limb(belly, [[0.26, -0.02], [0.38, -0.06]], [0.07, 0.07]);
  pen.blob(belly, [[0.36, -0.16], [0.5, -0.17], [0.58, -0.08], [0.56, 0.0], [0.42, 0.02], [0.34, -0.04]]);
  const shell = blobOf([[-0.4, 0.06], [-0.32, -0.14], [-0.08, -0.26], [0.18, -0.2], [0.32, 0.0], [0.28, 0.08], [-0.1, 0.12]]);
  pen.form(main, shell);
  pen.clip(shell, () => {
    for (const [x, y] of [[-0.24, -0.02], [-0.06, -0.13], [0.12, -0.02], [-0.06, 0.08], [0.26, -0.16], [-0.24, -0.22]]) pen.form(mark, polyOf(range(0, 5).map((k) => polar(0.082, (k * Math.PI) / 3, x, y))), 0.01);
  });
  pen.limb(fin, [[0.08, 0.06], [0.2, 0.2], [0.14, 0.34]], [0.055, 0.055, 0.02]);
  drawEye(pen, 0.47, -0.09, 0.036, 'calm', deep(look, belly, 0.25));
  pen.curve(look.ink, 0.01, [[0.57, -0.035], [0.51, -0.015], [0.46, -0.025]]);
}

function drawSeahorse(pen: Pen, { main, belly, fin, mark }: Tones) {
  pen.blob(fin, [[-0.12, -0.12], [-0.3, -0.16], [-0.32, 0.0], [-0.26, 0.1], [-0.12, 0.08]]);
  pen.form(main, [limbOf([[0.02, -0.34], [-0.08, -0.22], [-0.02, 0.0], [-0.06, 0.2], [-0.02, 0.38], [0.1, 0.42], [0.14, 0.33], [0.07, 0.3]], [0.075, 0.085, 0.13, 0.085, 0.05, 0.034, 0.024, 0.012], 7), blobOf([[-0.06, -0.44], [0.06, -0.48], [0.14, -0.4], [0.32, -0.36], [0.33, -0.31], [0.14, -0.29], [0.02, -0.27], [-0.07, -0.34]])]);
  for (const [i, y] of [-0.14, -0.06, 0.02, 0.1, 0.18].entries()) pen.line(belly, 0.02, [0.09 - Math.abs(i - 2) * 0.014, y], [-0.03, y + 0.012]);
  for (const [x, y] of [[-0.03, -0.5], [0.05, -0.54], [-0.08, -0.45]]) pen.limb(mark, [[x * 0.6 + 0.01, -0.43], [x, y]], [0.024, 0.014]);
  drawEye(pen, 0.07, -0.385, 0.038, 'calm', deep(pen.look, main, 0.2));
  pen.disc(mark, 0.0, -0.3, 0.022);
}

function drawAngler(pen: Pen, { main, belly, fin, mark }: Tones, glow: string) {
  const { look } = pen;
  pen.blob(fin, [[-0.32, 0], [-0.52, -0.18], [-0.58, 0.0], [-0.52, 0.18]]);
  pen.curve(deep(look, main, 0.3), 0.022, [[0.04, -0.26], [0.16, -0.48], [0.4, -0.46], [0.46, -0.3]]);
  pen.disc(withAlpha(glow, 0.3), 0.46, -0.25, 0.16);
  pen.ball(glow, 0.46, -0.25, 0.055);
  const body = blobOf([[-0.38, 0], [-0.24, -0.22], [0.04, -0.29], [0.3, -0.2], [0.4, -0.06], [0.26, 0.02], [0.4, 0.1], [0.32, 0.24], [0.04, 0.28], [-0.24, 0.2]]);
  pen.form(main, body);
  pen.clip(body, () => {
    pen.disc(belly, 0.08, 0.32, 0.36, 0.17);
    for (const [x, y] of [[-0.16, -0.1], [-0.04, -0.2], [-0.2, 0.06], [-0.02, -0.04]]) pen.disc(mark, x, y, 0.026);
  });
  for (const [x, y, s] of [[0.37, -0.045, 1], [0.32, -0.02, 1], [0.36, 0.085, -1], [0.31, 0.06, -1]]) pen.facet(look.pale, [x - 0.018, y], [x + 0.018, y], [x, y + s * 0.045]);
  pen.blob(fin, [[-0.06, 0.06], [-0.22, 0.08], [-0.2, 0.2], [-0.04, 0.16]]);
  drawEye(pen, 0.17, -0.12, 0.06, 'wide');
}

function drawJelly(pen: Pen, { main, belly, fin, mark }: Tones) {
  const { look } = pen;
  for (const [i, x] of [-0.2, -0.1, 0, 0.1, 0.2].entries()) pen.curve(i % 2 ? fin : belly, 0.03, range(0, 5).map((k) => [x + 0.04 * Math.sin(k * 1.7 + i), 0.0 + k * 0.1]));
  const bell: Trace = (c) => {
    c.moveTo(-0.32, 0.03);
    c.bezierCurveTo(-0.36, -0.5, 0.36, -0.5, 0.32, 0.03);
    for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.24 - i * 0.16, 0.12, 0.16 - i * 0.16, 0.03);
    c.closePath();
  };
  pen.form(main, bell);
  pen.clip(bell, () => {
    for (const x of [-0.2, 0, 0.2]) pen.disc(mark, x, -0.3 + Math.abs(x) * 0.5, 0.045, 0.06);
  });
  for (const s of [-1, 1]) pen.disc(look.ink, s * 0.09, -0.06, 0.024, 0.03);
  pen.disc(deep(look, main, 0.65), 0, 0.005, 0.02);
}

function drawEel(pen: Pen, { main, belly, mark }: Tones, rock: string) {
  const body = limbOf([[-0.1, 0.36], [-0.16, 0.12], [0.0, -0.08], [0.02, -0.24], [0.16, -0.32]], [0.095, 0.095, 0.09, 0.085, 0.075], 8);
  pen.form(main, body);
  pen.clip(body, () => {
    for (const [x, y] of [[-0.14, 0.24], [-0.16, 0.08], [-0.05, 0.0], [0.03, -0.14], [-0.03, 0.12], [0.05, -0.26], [-0.02, -0.12]]) pen.disc(mark, x, y, 0.022);
  });
  pen.blob(main, [[0.06, -0.4], [0.2, -0.42], [0.38, -0.34], [0.3, -0.29], [0.36, -0.24], [0.2, -0.2], [0.06, -0.24]]);
  pen.disc(belly, 0.2, -0.235, 0.09, 0.02, 0.1);
  drawEye(pen, 0.2, -0.355, 0.034, 'wide');
  pen.blob(rock, [[-0.44, 0.44], [-0.36, 0.22], [-0.14, 0.26], [0.06, 0.2], [0.3, 0.3], [0.34, 0.44]]);
}

function drawHermit(pen: Pen, { main, belly, mark }: Tones, shell: string) {
  const { look } = pen;
  for (const k of [0, 1, 2]) pen.limb(main, [[0.06 + k * 0.06, 0.08], [0.12 + k * 0.1, 0.04], [0.14 + k * 0.11, 0.2]], [0.03, 0.026, 0.01]);
  pen.blob(main, [[0.04, -0.06], [0.2, -0.14], [0.32, -0.04], [0.28, 0.1], [0.06, 0.12]]);
  pen.blob(shell, [[-0.38, 0.14], [-0.42, -0.12], [-0.26, -0.34], [-0.02, -0.34], [0.12, -0.16], [0.1, 0.08], [-0.1, 0.18]]);
  pen.curve(deep(look, shell, 0.4), 0.026, [[0.06, 0.02], [-0.06, -0.24], [-0.28, -0.2], [-0.28, 0.0], [-0.14, 0.03], [-0.1, -0.08], [-0.17, -0.1]]);
  for (const [x, y] of [[-0.34, 0.06], [0.03, -0.22], [-0.16, -0.3]]) pen.disc(mark, x, y, 0.022);
  for (const x of [0.17, 0.26]) {
    pen.line(main, 0.026, [x, -0.1], [x + 0.02, -0.2]);
    drawEye(pen, x + 0.02, -0.21, 0.034, 'calm', belly);
  }
  pen.disc(deep(look, main, 0.7), 0.29, 0.0, 0.016);
}

type Speaker = 'pike' | 'school' | 'crab' | 'diver' | 'octopus' | 'puffer' | 'seahorse' | 'turtle' | 'angler' | 'jelly' | 'eel' | 'hermit' | 'striped';

// scheme-mode: semantic — water from the blue-green end of the palette, fish and bubbles in all colours
export const fishBubbleTalk: PatternGenerator = {
  name: 'fish-bubble-talk',
  displayName: 'Fish Bubble Talk',
  description:
    'Under water everybody talks in real bubbles. A pike complains, a school says the same thing forty times, a crab blows a very small one, a diver has only one word and it is a sandwich, and an octopus argues in eight bubbles at once.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bubbleSize = getParam(options, paramDefs, 'bubbleSize');
    const chatter = getParam(options, paramDefs, 'chatter');
    const reef = getParam(options, paramDefs, 'reef');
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

    const sea = lerpColor(near(look, 200, level(0.46, 0.26)), near(look, 160, level(0.5, 0.26)), 0.5);
    const water = lerpColor(sea, bg, single ? 0.45 : level(0.06, 0.3));
    // One layer of the reef behind the other, like cut paper
    const layers = [water, lerpColor(water, near(look, 205, level(0.4, 0.3)), 0.42), lerpColor(water, near(look, 150, level(0.42, 0.3)), 0.5)];
    const stone = (row: number, by: number) => (night ? light(look, nth(layers, row), by * 0.5) : deep(look, nth(layers, row), by));
    const glass = light(look, water, night ? 0.35 : 0.72);
    const glow = near(look, 47, 0.86);
    const shift = Math.floor(scene[2] * 24);
    const colorOf = (i: number, bright = 0.55) => toned(look, nth(brights, i + shift), bright);
    const tonesOf = (i: number): Tones => {
      const main = [colorOf(i), colorOf(i, 0.4), colorOf(i + 1), colorOf(i + 1, 0.76), colorOf(i + 2)].find((color) => apart(color, water) > 90) ?? colorOf(i, night ? 0.75 : 0.34);
      return { main, belly: light(look, main, 0.55), fin: deep(look, main, 0.24), mark: distinct(main, [colorOf(i + 3, 0.78), pale, ink], 100) };
    };

    pen.flat(nth(layers, Math.floor(-h / 0.53 - scene[0]) - 2), -w, -h, w * 2, h * 2);
    const [stepX, stepY] = [0.58, 0.53];
    const reachX = Math.ceil(w / stepX) + 1;
    const [r0, r1] = [Math.floor(-h / stepY - scene[0]) - 1, Math.ceil(h / stepY - scene[0]) + 1];
    const spotOf = (q: number, row: number): Dot => [(q + scene[1] + wrapIndex(row, 2) * 0.5) * stepX, (row + scene[0]) * stepY];

    /** Where the reef of a row begins */
    const floorAt = (x: number, row: number) => (row + scene[0] + 0.36) * stepY - (0.35 + reef * 0.65) * (0.05 * Math.sin(x * 3.1 + row * 2.3 + scene[4] * 6) + 0.035 * Math.sin(x * 7.3 + row * 1.1) + 0.014 * Math.sin(x * 17 + row * 4));

    const SPEAKERS: readonly Speaker[] = ['pike', 'octopus', 'diver', 'school', 'crab', 'puffer', 'turtle', 'eel', 'jelly', 'striped', 'seahorse', 'angler', 'hermit'];
    for (let row = r0; row <= r1; row++) {
      const layer = nth(layers, row);
      const rise = (x: number) => floorAt(x, row);
      // Weeds and corals grow out of their own layer
      for (let i = Math.floor(-w / 0.15) - 2; i <= w / 0.15 + 2; i++) {
        const own = rolls(place(2, i, row), 8);
        const x = (i + own[0] * 0.7) * 0.15;
        const y = rise(x) + 0.03;
        if (own[1] > reef * 0.8 || y - 0.4 > h || y < -h) continue;
        const kind = Math.floor(own[2] * 3);
        const big = 0.7 + own[3] * 0.6;
        if (kind === 0) for (const k of [-1, 0, 1]) pen.form(layer, limbOf(range(0, 5).map((s) => [x + k * 0.03 + Math.sin(s * 1.5 + own[4] * 6 + k) * 0.018, y - (0.2 + 0.05 * k) * big * (s / 5)]), [0.011, 0.018, 0.014, 0.018, 0.012, 0.002], 4), 0);
        else if (kind === 1) for (const k of [-2, -1, 0, 1, 2]) pen.form(layer, limbOf([[x, y], [x + k * 0.022 * big, y - 0.055 * big], [x + k * 0.034 * big, y - (0.13 - Math.abs(k) * 0.02) * big]], [0.017, 0.013, 0.011], 4), 0);
        else pen.form(layer, [ballOf(x, y - 0.04 * big, 0.055 * big, 0.06 * big), ballOf(x + 0.05 * big, y - 0.01, 0.04 * big)], 0);
      }
      const xs = range(Math.floor(-w / 0.03) - 1, Math.ceil(w / 0.03) + 1).map((i) => i * 0.03);
      pen.form(layer, (c) => {
        c.moveTo(-w - 0.1, h + 0.1);
        for (const x of xs) c.lineTo(x, rise(x));
        c.lineTo(w + 0.1, h + 0.1);
        c.closePath();
      }, 0);
      pen.stroke(light(look, layer, level(0.16, 0.1)), 0.005, (c) => xs.forEach((x, i) => (i ? c.lineTo(x, rise(x)) : c.moveTo(x, rise(x)))));
    }

    for (let row = r0; row <= r1; row++) {
      for (let q = -reachX; q <= reachX; q++) {
        const own = rolls(place(3, q, row), 24);
        const [cx, cy] = spotOf(q, row);
        const who = nth(SPEAKERS, q * 5 + row * 6 + shift);
        const x = cx + (own[0] - 0.5) * 0.06;
        // Some of them have to stand on something
        const y = who === 'crab' ? floorAt(x, row) - 0.15 : who === 'hermit' ? floorAt(x, row) - 0.2 : who === 'eel' ? floorAt(x, row) - 0.27 : cy + (own[1] - 0.5) * 0.05;
        if (Math.abs(x) > w + 0.6 || Math.abs(y) > h + 0.5) continue;
        // Loose bubbles
        for (let k = 0; k < 4; k++) if (own[8 + k] < chatter * 0.7) pen.at(x + (own[12 + k] - 0.5) * stepX * 0.95, y + (own[16 + k] - 0.5) * stepY * 0.95, 0.007 + own[20 + k] * 0.009, (g) => drawBubble(g, glass), 0, false, 0.1);
        const flip = own[2] < 0.5;
        const tones = tonesOf(q * 2 + row);
        const [color, mark] = [colorOf(q + row * 2 + 1, 0.55), colorOf(q + row * 2 + 3, 0.72)];
        const talks = own[3] < chatter * 1.05;
        const p = pen;
        const side = flip ? -1 : 1;
        // Small bubbles lead from the mouth to the large one
        const say = (from: Dot, to: Dot, r: number, word: Word, a = color, b = mark, count = 3) => {
          if (!talks) return;
          const size = r * bubbleSize;
          const [x1, y1] = [x + from[0] * side, y + from[1]];
          const [x2, y2] = [x + to[0] * side, y + to[1]];
          const far = Math.hypot(x2 - x1, y2 - y1);
          for (let k = 0; k < count; k++) {
            const t = ((k + 0.7) / (count + 0.2)) * Math.max(0.1, 1 - (size * 0.95) / far);
            pen.at(mix(x1, x2, t) + Math.sin(k * 2.2 + own[4] * 6) * 0.014, mix(y1, y2, t), size * (0.09 + 0.055 * k), (g) => drawBubble(g, glass), 0, false, 0.05);
          }
          pen.at(x2, y2, size, (g) => drawBubble(g, glass, (f) => word(f, a, b)), 0, false, 0.05);
        };
        const swim = (dx: number, dy: number, size: number, draw: (g: Pen) => void, turn = 0) => p.at(x + dx * side, y + dy, size, draw, turn * side, flip, 0.012);
        if (who === 'pike') {
          swim(-0.03, 0.1, 0.42, (g) => drawPike(g, { ...tones, main: near(look, 110, 0.5), belly: light(look, near(look, 110, 0.5), 0.55), fin: near(look, 25, 0.44), mark: light(look, near(look, 60, 0.75), 0.2) }), -0.06);
          say([0.23, 0.08], [0.15, -0.14], 0.115, STORM);
        } else if (who === 'school') {
          // The same thing, again and again
          for (let r2 = 0; r2 < 4; r2++) for (let k = 0; k < 5; k++) {
            const one = rolls(place(4, q * 8 + k, row * 8 + r2), 3);
            const [fx, fy] = [-0.24 + k * 0.112 + (r2 % 2) * 0.05 + (one[0] - 0.5) * 0.025, -0.16 + r2 * 0.105 + (one[1] - 0.5) * 0.02];
            if (Math.abs((k - 2) * (r2 - 1.5)) > 2.9) continue;
            swim(fx, fy, 0.085, (g) => drawRound(g, tones, 0.2, 'plain', 'wide'));
            if (talks) p.at(x + (fx + 0.052) * side, y + fy - 0.034, 0.024 * bubbleSize, (g) => drawBubble(g, glass, (f) => HEART(f, near(look, 5, 0.5), pale)), 0, false, 0.07);
          }
        } else if (who === 'crab') {
          swim(0, 0.1, 0.36, (g) => drawCrab(g, { ...tones, main: near(look, 5, 0.52), belly: light(look, near(look, 5, 0.52), 0.5), mark: light(look, near(look, 5, 0.52), 0.6) }));
          if (talks) p.at(x + 0.012, y + 0.075, 0.016, (g) => drawBubble(g, glass), 0, false, 0.08);
          if (talks) p.at(x + 0.02, y - 0.06, 0.028 * bubbleSize, (g) => drawBubble(g, glass, (f) => f.disc(near(look, 47, 0.7), 0, 0, 0.35)), 0, false, 0.08);
        } else if (who === 'diver') {
          const someone = lookFor(look, own[5], own[6], own[7]);
          const brass = near(look, 40, 0.66);
          const suit = [near(look, 5, 0.46), colorOf(q + 2, 0.34), colorOf(q + 3, 0.34), brass].find((one) => apart(one, water) > 90 && apart(one, someone.skin) > 72) ?? someone.top;
          swim(-0.08, 0.2, 0.34, (g) => drawPerson(g, {
            ...someone, top: suit, legs: suit, shoes: near(look, 47, 0.75), mark: pale, cloth: 'suit', face: 1, mood: 'oh', cut: 'short', hip: [-0.05, -0.32], neck: [0.02, -0.62], feet: [[-0.42, -0.2], [-0.3, -0.04]], knees: [-1, -1], hands: [[0.24, -0.4], [0.3, -0.62]], elbows: [1, 1],
            under: (f) => {
              f.box(near(look, 47, 0.7), -0.24, -0.66, 0.12, 0.32, 0.05);
              for (const [fx, fy, turn] of [[-0.44, -0.19, 2.5], [-0.32, -0.02, 2.9]]) f.at(fx, fy, 1, (e) => e.blob(near(look, 47, 0.75), [[0, -0.03], [0.2, -0.07], [0.24, 0.05], [0, 0.03]]), turn);
            },
            hat: (f) => {
              f.disc(withAlpha(glass, 0.12), 0, -0.06, 1.4);
              f.arc(brass, 0.24, 0, -0.06, 1.45);
              f.ball(brass, 0, -1.6, 0.28, 0.2);
              for (const a of [0.5, 1.3, 2.1, 2.7, 3.6, 5.8]) f.disc(deep(look, brass, 0.5), ...polar(1.45, a, 0, -0.06), 0.08);
            },
          }), 0.25);
          say([0.05, -0.02], [0.17, -0.13], 0.125, SANDWICH, color, mark, 2);
        } else if (who === 'octopus') {
          swim(0, 0.13, 0.4, (g) => drawOctopus(g, tones));
          if (talks) for (let k = 0; k < 8; k++) {
            const a = Math.PI * (0.93 + (k * 1.14) / 7);
            const reach = k % 2 ? 0.235 : 0.2;
            const [bx, by] = [x + Math.cos(a) * reach * 1.12, y + 0.075 + Math.sin(a) * reach * 1.18];
            p.at(mix(x, bx, 0.69), mix(y + 0.075, by, 0.69), 0.011, (g) => drawBubble(g, glass), 0, false, 0.1);
            p.at(bx, by, 0.05 * bubbleSize, (g) => drawBubble(g, glass, (f) => nth(ARGUMENTS, k + q)(f, colorOf(k + 1, 0.55), colorOf(k + 3, 0.75))), 0, false, 0.05);
          }
        } else if (who === 'puffer') {
          swim(-0.04, 0.1, 0.32, (g) => drawRound(g, { ...tones, main: near(look, 47, 0.74), belly: pale, fin: near(look, 25, 0.5), mark: near(look, 25, 0.46) }, 0.31, 'spikes', 'wide'));
          say([0.1, 0.1], [0.14, -0.14], 0.11, CACTUS);
        } else if (who === 'striped') {
          swim(-0.05, 0.09, 0.32, (g) => drawRound(g, tones, 0.25, 'bars', 'calm'), -0.1);
          say([0.09, 0.08], [0.14, -0.13], 0.11, CUPCAKE);
        } else if (who === 'seahorse') {
          swim(-0.08, 0.1, 0.36, (g) => drawSeahorse(g, tones));
          say([0.04, -0.02], [0.14, -0.15], 0.105, CARROT);
        } else if (who === 'turtle') {
          swim(-0.04, 0.11, 0.36, (g) => drawTurtle(g, { ...tones, main: near(look, 145, 0.42), belly: light(look, near(look, 100, 0.72), 0.2), fin: light(look, near(look, 100, 0.62), 0.05), mark: near(look, 60, 0.6) }), -0.12);
          say([0.17, 0.06], [0.13, -0.13], 0.115, ROCKET, near(look, 5, 0.55), near(look, 215, 0.45));
        } else if (who === 'angler') {
          swim(-0.05, 0.12, 0.34, (g) => drawAngler(g, { ...tones, main: near(look, 280, 0.42), belly: light(look, near(look, 280, 0.42), 0.45), fin: near(look, 280, 0.3), mark: light(look, near(look, 280, 0.42), 0.3) }, glow));
          say([0.08, 0.12], [0.18, -0.13], 0.105, MOON);
        } else if (who === 'jelly') {
          swim(-0.06, 0.05, 0.36, (g) => drawJelly(g, tones), 0.12);
          say([-0.04, 0.05], [0.15, -0.08], 0.105, UMBRELLA);
        } else if (who === 'eel') {
          swim(-0.06, 0.16, 0.36, (g) => drawEel(g, tones, stone(row, 0.24)));
          say([0.06, 0.055], [0.15, -0.13], 0.11, SOCK);
        } else {
          swim(-0.03, 0.14, 0.36, (g) => drawHermit(g, { ...tones, main: near(look, 15, 0.55), belly: near(look, 15, 0.4), mark: pale }, colorOf(q + row + 2, 0.72)));
          say([0.08, 0.13], [0.13, -0.12], 0.11, HOUSE);
        }
      }
    }
    ctx.restore();
  },
};
