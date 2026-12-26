import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sceneSize', label: 'Scene Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'trick', label: 'Tricks', min: 0.7, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tourists', label: 'More Tourists', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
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

// ── Far away: everything stands on y = 0 and is 1 high ─────────

function drawSpire(pen: Pen, wall: string, roof: string) {
  const dark = deep(pen.look, wall, 0.5);
  for (const [y, half, high] of [[0, 0.24, 0.26], [-0.26, 0.18, 0.22], [-0.48, 0.12, 0.16]]) {
    pen.box(wall, -half, y - high, half * 2, high);
    pen.box(roof, -half - 0.04, y - high - 0.03, half * 2 + 0.08, 0.05, 0.02);
    for (const k of [-1, 0, 1]) pen.form(dark, boxOf(k * half * 0.6 - half * 0.16, y - high * 0.66, half * 0.32, high * 0.5, [half * 0.16, half * 0.16, 0, 0]), 0);
  }
  const cap = polyOf([[-0.14, -0.66], [0.14, -0.66], [0.012, -1], [-0.012, -1]]);
  pen.form(roof, cap);
  pen.clip(cap, () => {
    for (const y of [-0.66, -0.76, -0.86, -0.95]) pen.line(wall, 0.035, [-0.2, y], [0.2, y - 0.07]);
  });
}

function drawLeaning(pen: Pen, wall: string, trim: string) {
  const dark = deep(pen.look, wall, 0.5);
  for (const k of range(0, 5)) {
    const y = -k * 0.155;
    pen.box(wall, -0.13, y - 0.13, 0.26, 0.13);
    pen.box(trim, -0.155, y - 0.155, 0.31, 0.032, 0.01);
    for (const i of [-1.5, -0.5, 0.5, 1.5]) pen.form(dark, boxOf(i * 0.062 - 0.018, y - 0.1, 0.036, 0.085, [0.018, 0.018, 0, 0]), 0);
  }
  pen.form(trim, (c) => {
    c.arc(0, -0.93, 0.11, Math.PI, 0);
    c.closePath();
  });
}

/** From -0.5 to 0.5, the road lies on y = 0 */
function drawViaduct(pen: Pen, wall: string) {
  pen.form(wall, (c) => {
    c.moveTo(-0.5, -0.035);
    c.lineTo(0.5, -0.035);
    c.lineTo(0.5, 0.2);
    for (let k = 4; k >= 0; k--) {
      const x = -0.4 + k * 0.2;
      c.lineTo(x + 0.075, 0.2);
      c.lineTo(x + 0.075, 0.1);
      c.arc(x, 0.1, 0.075, 0, Math.PI, true);
      c.lineTo(x - 0.075, 0.2);
    }
    c.lineTo(-0.5, 0.2);
    c.closePath();
  });
  pen.line(light(pen.look, wall, 0.5), 0.018, [-0.5, -0.03], [0.5, -0.03]);
}

function drawMountain(pen: Pen, rock: string) {
  const { look } = pen;
  const shape = polyOf([[-0.95, 0], [-0.6, -0.34], [-0.42, -0.3], [-0.12, -0.92], [0.03, -1], [0.14, -0.86], [0.4, -0.44], [0.52, -0.5], [0.95, 0]]);
  pen.form(rock, shape);
  pen.clip(shape, () => {
    pen.facet(deep(look, rock, 0.22), [0.03, -1], [0.14, -0.86], [0.4, -0.44], [0.52, -0.5], [0.95, 0], [0.2, 0], [0.1, -0.4]);
    pen.poly(light(look, rock, 0.85), [[-0.3, -0.56], [-0.18, -0.6], [-0.1, -0.5], [0.0, -0.62], [0.1, -0.52], [0.2, -0.62], [0.36, -0.55], [0.1, -1.1], [-0.1, -1.1]], 0);
  });
}

function drawFloating(pen: Pen, color: string, mark: string) {
  const { look } = pen;
  const skin = blobOf([[0, -1], [0.34, -0.86], [0.4, -0.58], [0.2, -0.32], [0.08, -0.22], [-0.08, -0.22], [-0.2, -0.32], [-0.4, -0.58], [-0.34, -0.86]]);
  for (const s of [-1, 1]) pen.line(look.ink, 0.014, [s * 0.1, -0.26], [s * 0.065, -0.1]);
  pen.form(color, skin);
  pen.clip(skin, () => {
    for (const s of [-1, 1]) pen.form(mark, blobOf([[s * 0.1, -1.05], [s * 0.24, -0.85], [s * 0.27, -0.58], [s * 0.12, -0.24], [s * 0.05, -0.24], [s * 0.12, -0.6]]), 0);
  });
  pen.box(near(look, 32, 0.5), -0.08, -0.11, 0.16, 0.11, 0.02);
}

function drawSail(pen: Pen, color: string, mark: string) {
  const { look } = pen;
  pen.line(look.ink, 0.03, [0, -0.1], [0, -0.96]);
  const sail = blobOf([[0.03, -0.94], [0.34, -0.7], [0.44, -0.42], [0.34, -0.2], [0.03, -0.18], [0.14, -0.5]]);
  pen.form(color, sail);
  pen.clip(sail, () => {
    for (const y of [-0.74, -0.46]) pen.line(mark, 0.09, [-0.1, y], [0.6, y + 0.03]);
  });
  pen.form(mark, polyOf([[-0.04, -0.86], [-0.04, -0.2], [-0.26, -0.2]]));
  pen.blob(deep(look, near(look, 28, 0.45), 0.1), [[-0.42, -0.14], [0, -0.1], [0.44, -0.15], [0.28, 0.03], [-0.28, 0.03]]);
}

const CLOUD: readonly Dot[] = [[-0.44, 0.03], [-0.47, -0.12], [-0.33, -0.21], [-0.26, -0.36], [-0.08, -0.4], [0.03, -0.5], [0.22, -0.44], [0.28, -0.29], [0.44, -0.2], [0.46, -0.04], [0.36, 0.05]];

// ── Close by ─────────

/** Where the mouth of somebody is, in the measure of the person */
function mouthOf([x, y]: Dot, tilt: number, crown = 1): Dot {
  const [mx, my] = [0.0248 * crown, 0.0535 * crown];
  return [x + Math.sin(tilt) * 0.12 + 0.012 + mx * Math.cos(tilt) - my * Math.sin(tilt), y - Math.cos(tilt) * (0.055 + 0.066 * crown) + mx * Math.sin(tilt) + my * Math.cos(tilt)];
}

/** Two fingers that hold something exactly at 0, the hand comes from the left */
function drawPinch(pen: Pen, skin: string) {
  pen.limb(skin, [[-2.3, -0.2], [-1.4, -0.3]], [0.62, 0.66], 0.16);
  for (const [x, y] of [[-0.62, -1.62], [-0.5, -1.98]]) pen.limb(skin, [[-1.5, -0.9], [x - 0.3, y], [x + 0.5, y + 0.35]], [0.3, 0.28, 0.24], 0.16);
  pen.ball(skin, -1.35, -0.5, 0.78, 0.72, 0, 0.16);
  pen.limb(skin, [[-1.2, -1.0], [-0.42, -1.25], [0.12, -0.72], [0.04, -0.14]], [0.32, 0.3, 0.27, 0.22], 0.16);
  pen.limb(skin, [[-1.2, 0.0], [-0.6, 0.24], [-0.14, 0.02]], [0.32, 0.29, 0.22], 0.16);
}

const SUNHAT = (color: string, band: string) => (pen: Pen) => {
  pen.ball(color, 0, -0.62, 1.5, 0.34, -0.06);
  pen.blob(color, [[-0.86, -0.62], [-0.76, -1.24], [0, -1.42], [0.76, -1.24], [0.86, -0.62], [0, -0.46]]);
  pen.curve(band, 0.2, [[-0.84, -0.74], [0, -0.62], [0.84, -0.74]]);
};
const PEAKED = (color: string, peak: string) => (pen: Pen) => {
  pen.blob(color, [[-0.98, -0.34], [-0.86, -1.02], [0, -1.24], [0.86, -1.02], [0.98, -0.34], [0, -0.56]]);
  pen.limb(peak, [[0.4, -0.5], [1.5, -0.36]], [0.16, 0.1]);
};
const RUCKSACK = (color: string, mark: string) => (pen: Pen) => {
  pen.blob(color, [[-0.07, -0.76], [-0.2, -0.75], [-0.24, -0.6], [-0.22, -0.46], [-0.06, -0.46]]);
  pen.box(mark, -0.215, -0.6, 0.1, 0.1, 0.02);
};

type Trick = 'pinch' | 'waterfall' | 'moon' | 'mountain' | 'puddle' | 'leaning' | 'icecream' | 'boat' | 'palm' | 'sun' | 'balloon' | 'dog';

// scheme-mode: semantic — sky, meadow and far hills in the colours nearest to them, clothes in all colours
export const forcedPerspectiveTourists: PatternGenerator = {
  name: 'forced-perspective-tourists',
  displayName: 'Forced Perspective Tourists',
  description:
    'Tourists play with distance: one holds a tower between two fingers, one drinks from a waterfall and one wears the moon as a hat. A child leads a mountain on a string, and the friend with the camera lies in a puddle for the picture.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const sceneSize = getParam(options, paramDefs, 'sceneSize');
    const trick = getParam(options, paramDefs, 'trick');
    const tourists = getParam(options, paramDefs, 'tourists');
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
    const pen = new Pen(ctx, look, unit, 0.003);

    const size = 0.52 * sceneSize;
    const [stepX, stepY] = [size * 1.06, size * 0.98];
    const shift = Math.floor(scene[2] * 24);
    const gold = near(look, 47, 0.84);
    const water = near(look, 205, level(0.74, 0.5));
    const colorOf = (i: number, bright = 0.58) => toned(look, nth(brights, i + shift), bright);
    // Three kinds of weather
    const DAYS = [[205, 150, 215], [8, 48, 330], [165, 12, 265]].map(([sky, land, far]) => {
      const air = lerpColor(near(look, sky, level(0.84, 0.24)), bg, single ? 0.45 : level(0.3, 0.3));
      const meadow = lerpColor(lerpColor(near(look, land, level(0.74, 0.38)), near(look, 48, level(0.84, 0.42)), 0.3), bg, single ? 0.3 : level(0.3, 0.12));
      return { air, meadow, far: lerpColor(near(look, far, level(0.62, 0.36)), air, 0.42), path: light(look, meadow, level(0.5, 0.22)) };
    });
    const cloud = lerpColor(pale, near(look, 205, 0.8), level(0.08, 0.45));

    const TRICKS: readonly Trick[] = ['pinch', 'moon', 'mountain', 'icecream', 'leaning', 'waterfall', 'puddle', 'balloon', 'boat', 'palm', 'sun', 'dog'];
    const [r0, r1] = [Math.floor(-h / stepY - scene[0]) - 1, Math.ceil(h / stepY - scene[0]) + 1];
    const reach = Math.ceil(w / stepX) + 1;
    for (let row = r0; row <= r1; row++) {
      const base = (row + scene[0]) * stepY + size * 0.36;
      if (base - size > h || base + size * 0.3 < -h) continue;
      const day = nth(DAYS, row + shift);
      pen.at(0, base, size, (land) => {
        const half = w / size;
        const edge = 0.23;
        // A bank of clouds covers the feet of the row above
        const from = Math.floor(-half / edge) - 1;
        const to = Math.ceil(half / edge) + 1;
        const bank = (lift: number, seed: number): Trace => (c) => {
          c.moveTo(from * edge, 0);
          for (let i = from; i <= to; i++) {
            const own = rolls(place(seed, i, row), 2);
            c.arc((i + own[0] * 0.3) * edge, -0.8 - lift + own[1] * 0.04, edge * (0.66 + own[1] * 0.16), Math.PI, 0);
          }
          c.lineTo(to * edge, 0);
          c.closePath();
        };
        land.form(cloud, bank(0.02, 1), 0.007);
        land.form(day.air, bank(-0.055, 1), 0);
        // Far hills, then the plain in front of them
        const hill = (x: number, k: number) => -0.36 - 0.035 - 0.03 * Math.sin(x * 2.9 + row * 2 + k * 2) - 0.02 * Math.sin(x * 6.1 + row + k);
        for (const k of [1, 0]) land.form(k ? lerpColor(day.far, day.air, 0.45) : day.far, (c) => {
          c.moveTo(-half - 0.1, 0);
          for (let x = -half - 0.1; x < half + 0.15; x += 0.05) c.lineTo(x, hill(x, k) - k * 0.035);
          c.lineTo(half + 0.1, 0);
          c.closePath();
        }, 0);
        // Small trees far away
        for (let i = Math.floor(-half / 0.09) - 1; i <= half / 0.09 + 1; i++) {
          const own = rolls(place(4, i, row), 4);
          if (own[0] > 0.55) continue;
          const [x, tall] = [(i + own[1]) * 0.09, 0.03 + own[2] * 0.035];
          const leaf = lerpColor(day.far, near(look, 140, level(0.5, 0.42)), 0.5);
          land.line(deep(look, leaf, 0.3), 0.005, [x, -0.36], [x, -0.36 - tall]);
          land.disc(leaf, x, -0.36 - tall, tall * (own[3] < 0.5 ? 0.3 : 0.52), tall * 0.62);
        }
        land.flat(day.meadow, -half - 0.1, -0.36, half * 2 + 0.2, 0.75);
        for (let i = Math.floor(-half / 0.16) - 1; i <= half / 0.16 + 1; i++) {
          const own = rolls(place(2, i, row), 5);
          const [x, y] = [(i + own[0]) * 0.16, -0.32 + own[1] * 0.3];
          const s = 0.4 + (y + 0.36) * 2.2;
          land.disc(own[2] < 0.5 ? day.path : deep(look, day.meadow, 0.1), x, y, 0.07 * s, 0.009 * s);
          if (own[3] < 0.5 && y > -0.2) for (const k of [-1, 0, 1]) land.disc(k ? colorOf(i, 0.7) : pale, x + k * 0.012 * s, y - 0.012 * s - (k ? 0 : 0.006), 0.007 * s);
        }

        // Others walk about in the distance
        for (let i = Math.floor(-half / 0.22) - 1; i <= half / 0.22 + 1; i++) {
          const own = rolls(place(5, i, row), 6);
          if (own[0] > tourists * 0.75) continue;
          const y = -0.33 + own[1] * 0.09;
          const step = own[4] < 0.5 ? 0.12 : 0.06;
          land.at((i + own[2]) * 0.22, y, 0.1 + (y + 0.33) * 0.7, (g) => drawPerson(g, { ...lookFor(look, own[3], own[4], own[5]), face: own[2] < 0.5 ? 1 : -1, feet: [[-step, 0], [step, 0]], short: true }), 0, false, 0.03);
        }

        for (let q = -reach; q <= reach; q++) {
          const x = (q + scene[1] + wrapIndex(row, 2) * 0.5) * 1.06;
          if (Math.abs(x) > half + 0.85) continue;
          const own = rolls(place(3, q, row), 14);
          const act = nth(TRICKS, q * 5 + row * 3 + shift);
          const hue = q * 3 + row;
          land.at(x, 0, 1, (p) => {
            const who = (k: number): Person => {
              const one = lookFor(look, own[k], own[k + 1], own[k + 2]);
              const [hat, band] = [colorOf(hue + k + 2, 0.72), colorOf(hue + k + 4, 0.4)];
              return { ...one, face: 1, short: own[k + 3] < 0.7, cloth: nth(['stripes', 'dots', 'plain', 'dots'] as const, Math.floor(own[k + 2] * 8)), wide: [1, 1.3, 0.92, 1.12][Math.floor(own[k + 3] * 4)], hat: own[k + 1] < 0.36 ? SUNHAT(hat, band) : own[k + 1] < 0.6 ? PEAKED(hat, band) : undefined };
            };
            const far = (dx: number, dy: number, s: number, draw: (g: Pen) => void, turn = 0) => p.at(dx, dy, s, draw, turn, false, 0.018);
            const close = (dx: number, dy: number, s: number, one: Person, turn = 0, mirror = false) => p.at(dx, dy, s, (g) => drawPerson(g, one), turn, mirror, 0.007);
            const wall = lerpColor(colorOf(hue, 0.76), day.air, 0.12);
            const roof = lerpColor(colorOf(hue + 2, 0.46), day.air, 0.12);
            const bag = RUCKSACK(colorOf(hue + 5, 0.5), colorOf(hue + 6, 0.7));
            const shade = (dx: number, dy: number, wide: number) => p.disc(deep(look, day.meadow, 0.2), dx, dy, wide, 0.014);
            if (own[13] > trick) {
              // Just walking
              shade(0, 0.03, 0.12);
              close(0, 0.03, 0.62, { ...who(0), under: bag, feet: [[-0.12, 0], [0.12, 0]] });
            } else if (act === 'pinch') {
              far(0.18, -0.335, 0.3, (g) => drawSpire(g, wall, roof));
              const one = who(0);
              close(-0.2, 0.36, 1, { ...one, wide: 1, hands: [[0.27, -0.965], [0.07, -0.5]], elbows: [-1, 1], mood: 'smile', tilt: -0.05 });
              p.at(0.18, -0.632, 0.036, (g) => drawPinch(g, one.skin), 0.2, false, 0.16);
            } else if (act === 'waterfall') {
              const rock = lerpColor(near(look, 25, level(0.5, 0.4)), day.air, 0.25);
              const cliff = polyOf([[-0.03, -0.36], [0.0, -0.52], [-0.03, -0.7], [0.12, -0.72], [0.28, -0.69], [0.42, -0.71], [0.45, -0.52], [0.52, -0.36]]);
              p.form(rock, cliff);
              p.clip(cliff, () => {
                for (const [a, b] of [[0.2, 0.24], [0.31, 0.3], [0.4, 0.42]]) p.line(deep(look, rock, 0.3), 0.008, [a, -0.7], [b, -0.36]);
                p.flat(lerpColor(near(look, 110, level(0.55, 0.42)), day.air, 0.15), -0.05, -0.74, 0.6, 0.055);
              });
              const [neck, tilt] = [[0, -0.74] as Dot, -0.85];
              const mouth = mouthOf(neck, tilt);
              const [mx, my, s] = [0.075, -0.4, 0.95];
              close(mx - mouth[0] * s, my - mouth[1] * s, s, { ...who(0), hat: undefined, neck, tilt, mood: 'oh', hands: [[-0.13, -0.5], [0.16, -0.62]], elbows: [1, 1] });
              p.form(water, (c) => {
                c.moveTo(0.015, -0.714);
                c.lineTo(0.135, -0.718);
                c.quadraticCurveTo(0.118, -0.6, mx + 0.016, my);
                c.lineTo(mx - 0.016, my);
                c.quadraticCurveTo(0.03, -0.6, 0.015, -0.714);
                c.closePath();
              }, 0.004);
              for (const k of [-1, 0, 1]) p.curve(pale, 0.006, [[0.075 + k * 0.036, -0.7], [0.075 + k * 0.026, -0.56], [mx + k * 0.007, my - 0.025]]);
              for (const [dx, dy, r2] of [[0.034, -0.016, 0.009], [0.052, 0.012, 0.006], [0.03, 0.03, 0.005]]) p.disc(water, mx + dx, my + dy, r2);
            } else if (act === 'moon') {
              shade(0, 0.03, 0.12);
              const moon = lerpColor(light(look, gold, 0.55), day.air, 0.08);
              p.ball(moon, 0.008, -0.72, 0.115, 0.115);
              for (const [dx, dy, r2] of [[-0.05, -0.03, 0.024], [0.045, 0.01, 0.018], [0.02, -0.065, 0.014], [-0.01, 0.045, 0.012]]) p.disc(deep(look, moon, 0.14), 0.008 + dx, -0.72 + dy, r2);
              close(0, 0.03, 0.66, { ...who(0), hat: undefined, cut: 'short', hands: [[-0.18, -1.0], [0.2, -1.0]], elbows: [1, -1], feet: [[-0.13, 0], [0.11, 0]] });
            } else if (act === 'mountain') {
              const rock = lerpColor(near(look, 265, level(0.5, 0.42)), day.air, 0.2);
              far(0.25, -0.35, 0.3, (g) => drawMountain(g, rock));
              const ring = near(look, 5, 0.5);
              p.curve(ring, 0.014, [[0.165, -0.555], [0.25, -0.54], [0.345, -0.562]]);
              p.ball(gold, 0.238, -0.522, 0.018);
              p.curve(ring, 0.007, [[0.17, -0.552], [0.02, -0.4], [-0.135, -0.3]]);
              shade(-0.24, 0.02, 0.09);
              const one = who(0);
              close(-0.24, 0.02, 0.5, { ...one, crown: 1.45, face: -1, wide: 1, hands: [[0.21, -0.64], [-0.2, -0.46]], elbows: [1, -1], feet: [[-0.2, 0], [0.16, -0.03]], neck: [-0.03, -0.74], under: undefined });
              if (own[12] < tourists) {
                shade(-0.47, -0.02, 0.09);
                close(-0.47, -0.02, 0.6, { ...who(6), face: 1, mood: 'oh', hands: [[0.1, -0.88], [0.12, -0.86]] });
              }
            } else if (act === 'puddle') {
              // One lifts a bridge, the friend finds the best place for the picture
              const stone = lerpColor(colorOf(hue, 0.7), day.air, 0.2);
              for (const s of [-1, 1]) p.form(lerpColor(day.far, day.meadow, 0.4), polyOf([[s * 0.27 - 0.33, -0.345], [s * 0.27 - 0.23, -0.52], [s * 0.27 - 0.2, -0.585], [s * 0.27 - 0.11, -0.585], [s * 0.27 - 0.07, -0.5], [s * 0.27 + 0.03, -0.345]]), 0.004);
              p.at(-0.16, -0.665, 0.52, (g) => drawViaduct(g, stone), 0, false, 0.012);
              shade(-0.16, -0.02, 0.1);
              close(-0.16, -0.02, 0.6, { ...who(0), face: 0, hat: undefined, hands: [[-0.2, -0.93], [0.2, -0.93]], elbows: [1, -1], feet: [[-0.16, 0], [0.16, 0]], knees: [1, -1], hip: [0, -0.42], neck: [0, -0.72], mood: 'oh' });
              p.ball(water, 0.3, 0.005, 0.27, 0.055, 0, 0.004);
              for (const [dx, r2] of [[0.08, 0.05], [0.47, 0.06]]) p.stroke(pale, 0.005, (c) => c.ellipse(dx, 0.02, r2, r2 * 0.24, 0, 0.3, 2.6));
              close(0.32, 0.0, 0.6, {
                ...who(6), face: -1, hip: [0.12, -0.09], neck: [-0.14, -0.17], tilt: -0.12, feet: [[0.5, -0.02], [0.47, -0.16]], knees: [1, 1], hands: [[-0.31, -0.24], [-0.26, -0.18]], elbows: [-1, -1], hat: undefined,
                hold: (g) => {
                  g.box(ink, -0.4, -0.33, 0.1, 0.085, 0.015);
                  g.ball(near(look, 200, 0.6), -0.405, -0.288, 0.022, 0.03);
                },
              });
              for (const [dx, dy] of [[0.07, -0.04], [0.03, -0.075], [0.57, -0.03], [0.61, -0.07], [0.54, -0.09]]) p.ball(water, dx, dy, 0.01, 0.014, 0, 0.002);
            } else if (act === 'leaning') {
              far(0.2, -0.335, 0.46, (g) => drawLeaning(g, light(look, wall, 0.35), roof), 0.17);
              shade(-0.1, 0.02, 0.13);
              close(-0.1, 0.02, 0.66, { ...who(0), under: bag, hat: PEAKED(colorOf(hue + 4, 0.6), pale), hip: [-0.05, -0.43], neck: [0.09, -0.71], tilt: 0.12, hands: [[0.4, -0.74], [0.385, -0.64]], elbows: [1, 1], feet: [[-0.26, 0], [0.04, 0]], mood: 'oh' });
              if (own[12] < tourists) {
                shade(0.48, 0.04, 0.09);
                close(0.48, 0.04, 0.6, { ...who(6), face: -1, hands: [[-0.09, -0.86], [-0.12, -0.84]], hold: (g) => g.box(ink, -0.17, -0.93, 0.1, 0.08, 0.015) });
              }
            } else if (act === 'icecream') {
              const [cx, cy] = [0.17, -0.545];
              p.at(cx, cy, 0.27, (g) => {
                g.form(cloud, blobOf(CLOUD));
                g.curve(lerpColor(cloud, day.air, 0.55), 0.03, [[-0.3, -0.06], [-0.1, -0.02], [0.05, -0.08], [0.25, -0.04]]);
              }, 0, false, 0.02);
              const cone = near(look, 35, 0.62);
              const shape = polyOf([[cx - 0.068, cy + 0.004], [cx + 0.068, cy + 0.004], [cx + 0.004, cy + 0.2]]);
              shade(-0.03, 0.03, 0.12);
              close(-0.03, 0.03, 0.68, {
                ...who(0), hat: undefined, tilt: 0.05, mood: 'oh', hands: [[0.28, -0.69], [0.12, -0.46]], elbows: [-1, 1],
                under: bag,
              });
              p.form(cone, shape, 0.004);
              p.clip(shape, () => {
                for (const k of range(-4, 4)) for (const s of [-1, 1]) p.line(deep(look, cone, 0.3), 0.005, [cx + k * 0.03 - 0.1 * s, cy], [cx + k * 0.03 + 0.1 * s, cy + 0.2]);
              });
              for (const k of [0, 1, 2]) p.limb(who(0).skin, [[cx - 0.02, cy + 0.075 + k * 0.021], [cx + 0.028, cy + 0.072 + k * 0.021]], [0.0095, 0.009], 0.003);
            } else if (act === 'boat') {
              p.form(water, blobOf([[-0.02, -0.335], [0.1, -0.35], [0.4, -0.352], [0.54, -0.335], [0.42, -0.295], [0.12, -0.29]]), 0.003);
              far(0.31, -0.318, 0.24, (g) => drawSail(g, light(look, colorOf(hue + 1, 0.76), 0.2), colorOf(hue + 2, 0.5)));
              const [neck, tilt] = [[0.02, -0.75] as Dot, 0.02];
              const mouth = mouthOf(neck, tilt);
              const [mx, my, s] = [-0.09, -0.42, 1];
              close(mx - mouth[0] * s, my - mouth[1] * s, s, { ...who(0), neck, tilt, mood: 'oh', hands: [[-0.04, -0.46], [0.1, -0.44]], under: undefined });
              for (const [dy, a, b] of [[-0.03, 0.02, 0.24], [0.0, 0.03, 0.27], [0.03, 0.02, 0.22]]) p.curve(pale, 0.008, [[mx + a, my + dy * 0.4], [mix(mx + a, b, 0.5), my + dy - 0.01], [b, my + dy * 1.2 + 0.012]]);
            } else if (act === 'palm') {
              const friend = who(6);
              const [hx, hy, s] = [0.19, -0.335, 0.92];
              const one = who(0);
              close(-0.14, 0.33, s, { ...one, hands: [[(hx - 0.045 + 0.14) / s, (hy + 0.03 - 0.33) / s], [0.07, -0.47]], elbows: [-1, 1], tilt: 0.1 });
              // The friend stands far behind, and exactly on the palm
              p.at(hx, hy - 0.004, 0.24, (g) => drawPerson(g, { ...friend, face: 0, hands: [[-0.24, -0.92], [0.13, -0.46]], elbows: [1, -1], feet: [[-0.07, 0], [0.07, 0]] }), 0, false, 0.014);
              for (const k of [0, 1, 2]) p.limb(one.skin, [[hx - 0.03, hy + 0.024 + k * 0.004], [hx + 0.07 - k * 0.012, hy + 0.012 + k * 0.014]], [0.0125, 0.011], 0.004);
              p.limb(one.skin, [[hx - 0.05, hy + 0.02], [hx - 0.035, hy - 0.02]], [0.0125, 0.01], 0.004);
            } else if (act === 'sun') {
              const [sx, sy] = [0.17, -0.71];
              p.disc(withAlpha(gold, 0.3), sx, sy, 0.13);
              for (const k of range(0, 11)) p.line(gold, 0.012, polar(0.1, (k * TAU) / 12, sx, sy), polar(0.13, (k * TAU) / 12, sx, sy));
              p.ball(gold, sx, sy, 0.085);
              for (const s of [-1, 1]) p.arc(deep(look, gold, 0.3), 0.007, sx, sy + 0.02 * s, 0.06, s > 0 ? 0.5 : Math.PI + 0.5, s > 0 ? 2.2 : Math.PI + 2.2);
              shade(0, 0.03, 0.12);
              const one = who(0);
              close(0, 0.03, 0.68, { ...one, hands: [[0.22, -0.87], [-0.17, -0.5]], elbows: [1, 1], glasses: colorOf(hue + 3, 0.5), under: bag, feet: [[-0.12, 0], [0.1, 0]] });
              p.limb(one.skin, [[0.152, -0.575], [0.169, -0.626]], [0.01, 0.008], 0.004);
            } else if (act === 'balloon') {
              far(0.1, -0.49, 0.34, (g) => drawFloating(g, colorOf(hue, 0.55), light(look, colorOf(hue + 2, 0.75), 0.2)));
              shade(-0.05, 0.03, 0.1);
              p.curve(ink, 0.004, [[0.1, -0.492], [0.09, -0.42], [0.072, -0.35]]);
              close(-0.05, 0.03, 0.52, { ...who(0), crown: 1.42, wide: 1, tilt: -0.12, hands: [[0.235, -0.73], [-0.16, -0.62]], elbows: [1, 1], mood: 'smile', feet: [[-0.12, 0], [0.1, 0]] });
              if (own[12] < tourists) {
                shade(-0.36, 0.01, 0.1);
                close(-0.36, 0.01, 0.64, { ...who(6), under: bag, hands: [[0.12, -0.44], [0.16, -0.7]], elbows: [1, 1] });
              }
            } else {
              // A dog has found a very long stick
              const [bx, by] = [0.0, -0.425];
              p.at(bx, by, 0.66, (g) => drawViaduct(g, lerpColor(colorOf(hue, 0.72), day.air, 0.1)), 0, false, 0.01);
              const fur = near(look, 32, 0.68);
              const dark = deep(look, fur, 0.45);
              p.form(fur, blobOf([[-0.17, 0.4], [-0.16, -0.12], [-0.1, -0.3], [0.06, -0.32], [0.13, -0.12], [0.15, 0.4]]), 0.005);
              p.limb(near(look, 5, 0.5), [[-0.13, -0.24], [0, -0.2], [0.12, -0.25]], [0.022, 0.026, 0.022], 0.005);
              p.ball(gold, 0, -0.165, 0.022, 0.022, 0, 0.004);
              p.form(fur, blobOf([[-0.12, -0.6], [0, -0.64], [0.12, -0.6], [0.14, -0.46], [0.1, -0.36], [0, -0.32], [-0.1, -0.36], [-0.14, -0.46]]), 0.005);
              for (const s of [-1, 1]) p.form(dark, blobOf([[s * 0.09, -0.62], [s * 0.18, -0.6], [s * 0.2, -0.46], [s * 0.16, -0.4], [s * 0.12, -0.5]]), 0.005);
              const deck = lerpColor(colorOf(hue, 0.72), day.air, 0.1);
              p.form(deck, polyOf([[-0.17, by - 0.023], [0.17, by - 0.023], [0.17, by + 0.022], [-0.17, by + 0.022]]), 0.005);
              p.flat(deck, -0.18, by - 0.02, 0.36, 0.04);
              p.line(light(look, deck, 0.5), 0.011, [-0.18, by - 0.02], [0.18, by - 0.02]);
              p.form(light(look, fur, 0.55), blobOf([[0, -0.52], [0.05, -0.49], [0.075, -0.44], [0.04, -0.41], [0, -0.425], [-0.04, -0.41], [-0.075, -0.44], [-0.05, -0.49]]), 0.004);
              p.ball(ink, 0, -0.485, 0.026, 0.019, 0, 0);
              for (const s of [-1, 1]) {
                p.disc(ink, s * 0.062, -0.535, 0.0135, 0.016);
                p.disc(pale, s * 0.062 + 0.004, -0.541, 0.0045);
              }
              if (own[12] < tourists + 0.3) {
                shade(0.4, 0.03, 0.1);
                close(0.4, 0.03, 0.64, { ...who(0), face: -1, under: undefined, mood: 'oh', hands: [[-0.15, -0.66], [0.16, -0.5]], elbows: [-1, 1] });
              }
            }
          });
        }
      }, 0, false, 0.006);
    }
    ctx.restore();
  },
};
