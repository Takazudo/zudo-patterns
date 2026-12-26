import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'mushroomSize', label: 'Mushroom Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'threads', label: 'Threads', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'news', label: 'News', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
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

// ── Mushrooms: 1 high, stand on y = 0 ─────────

type Mushroom = (pen: Pen, cap: string, stem: string, mark: string) => void;

const stemOf = (pen: Pen, stem: string, wide: number, top: number, foot = 1.35) => {
  pen.blob(stem, [[-wide, top], [wide, top], [wide * 0.92, top * 0.5], [wide * foot, 0.02], [0, 0.05], [-wide * foot, 0.02], [-wide * 0.92, top * 0.5]]);
  pen.line(deep(pen.look, stem, 0.2), 0.022, [wide * 0.4, top * 0.7], [wide * 0.45, top * 0.25]);
};
const TOADSTOOL: Mushroom = (pen, _, stem) => {
  const { look } = pen;
  const red = near(look, 5, 0.5);
  stemOf(pen, stem, 0.11, -0.6, 1.5);
  pen.blob(light(look, stem, 0.3), [[-0.17, -0.5], [0.17, -0.5], [0.23, -0.36], [0.08, -0.4], [-0.08, -0.4], [-0.23, -0.36]]);
  pen.blob(light(look, stem, 0.3), [[-0.4, -0.56], [0, -0.62], [0.4, -0.56], [0.2, -0.48], [-0.2, -0.48]]);
  const cap: Trace = (c) => {
    c.moveTo(-0.48, -0.54);
    c.bezierCurveTo(-0.42, -1.12, 0.42, -1.12, 0.48, -0.54);
    c.quadraticCurveTo(0, -0.66, -0.48, -0.54);
    c.closePath();
  };
  pen.form(red, cap);
  pen.clip(cap, () => {
    for (const [x, y, r] of [[-0.2, -0.82, 0.075], [0.06, -0.92, 0.06], [0.24, -0.76, 0.07], [0.02, -0.7, 0.05], [-0.36, -0.62, 0.05], [0.4, -0.6, 0.04]]) pen.disc(look.pale, x, y, r, r * 0.8);
  });
};
const BOLETE: Mushroom = (pen, _, stem) => {
  const { look } = pen;
  const brown = near(look, 25, 0.42);
  pen.blob(stem, [[-0.13, -0.5], [0.13, -0.5], [0.22, -0.18], [0.18, 0.03], [-0.18, 0.03], [-0.22, -0.18]]);
  for (const x of [-0.08, 0.02, 0.11]) pen.line(deep(look, stem, 0.18), 0.02, [x * 0.8, -0.4], [x * 1.2, -0.1]);
  pen.blob(near(look, 55, 0.78), [[-0.38, -0.52], [0, -0.58], [0.38, -0.52], [0.24, -0.43], [-0.24, -0.43]]);
  pen.blob(brown, [[-0.44, -0.55], [-0.36, -0.84], [0, -0.98], [0.36, -0.84], [0.44, -0.55], [0, -0.52]]);
  pen.disc(light(look, brown, 0.35), -0.16, -0.8, 0.12, 0.05, -0.4);
};
const CHANTERELLE: Mushroom = (pen) => {
  const { look } = pen;
  const gold = near(look, 44, 0.74);
  pen.blob(gold, [[-0.1, 0.03], [-0.1, -0.3], [-0.24, -0.6], [-0.46, -0.84], [-0.2, -0.78], [0, -0.9], [0.2, -0.76], [0.44, -0.86], [0.26, -0.56], [0.11, -0.28], [0.1, 0.03]]);
  for (const k of [-0.24, -0.1, 0.05, 0.2]) pen.curve(deep(look, gold, 0.3), 0.022, [[k * 0.3, -0.2], [k * 0.6, -0.48], [k * 1.3, -0.72]]);
};
const INKCAP: Mushroom = (pen, _, stem, mark) => {
  const { look } = pen;
  stemOf(pen, stem, 0.06, -0.5, 1.4);
  const bell = blobOf([[0, -1], [0.17, -0.88], [0.22, -0.6], [0.26, -0.3], [0.12, -0.34], [0, -0.29], [-0.12, -0.34], [-0.26, -0.3], [-0.22, -0.6], [-0.17, -0.88]]);
  pen.form(light(look, stem, 0.1), bell);
  pen.clip(bell, () => {
    pen.disc(near(look, 28, 0.5), 0, -1.0, 0.16, 0.1);
    pen.flat(deep(look, mark, 0.55), -0.4, -0.38, 0.8, 0.2);
    for (const [x, y] of [[-0.12, -0.78], [0.08, -0.7], [-0.04, -0.58], [0.14, -0.52], [-0.15, -0.5]]) pen.curve(near(look, 28, 0.5), 0.024, [[x - 0.05, y], [x, y + 0.04], [x + 0.05, y]]);
  });
};
const PARASOL: Mushroom = (pen, cap, stem) => {
  const { look } = pen;
  stemOf(pen, stem, 0.045, -0.78, 2);
  pen.ball(light(look, stem, 0.3), 0, -0.58, 0.1, 0.035);
  const shape: Trace = (c) => {
    c.moveTo(-0.54, -0.68);
    c.bezierCurveTo(-0.3, -0.92, -0.14, -0.88, 0, -1);
    c.bezierCurveTo(0.14, -0.88, 0.3, -0.92, 0.54, -0.68);
    c.quadraticCurveTo(0, -0.8, -0.54, -0.68);
    c.closePath();
  };
  pen.form(light(look, cap, 0.35), shape);
  pen.clip(shape, () => {
    for (const [x, y] of [[-0.36, -0.77], [-0.22, -0.83], [-0.1, -0.86], [0.04, -0.93], [0.16, -0.83], [0.28, -0.82], [0.42, -0.74], [0, -0.82]]) pen.disc(deep(look, cap, 0.3), x, y, 0.036, 0.02);
  });
};
const MOREL: Mushroom = (pen, _, stem) => {
  const { look } = pen;
  const brown = near(look, 30, 0.5);
  stemOf(pen, stem, 0.13, -0.45, 1.2);
  const head = blobOf([[0, -1], [0.2, -0.88], [0.29, -0.62], [0.25, -0.38], [0, -0.32], [-0.25, -0.38], [-0.29, -0.62], [-0.2, -0.88]]);
  pen.form(brown, head);
  pen.clip(head, () => {
    for (let r = 0; r < 5; r++) for (let k = -2; k < 3; k++) pen.disc(deep(look, brown, 0.5), (k + (r % 2) * 0.5) * 0.14, -0.9 + r * 0.13, 0.045, 0.052);
  });
};
const PUFFBALL: Mushroom = (pen, _, stem) => {
  const { look } = pen;
  pen.blob(light(look, stem, 0.4), [[0, -0.66], [0.32, -0.56], [0.42, -0.28], [0.26, -0.02], [0, 0.03], [-0.26, -0.02], [-0.42, -0.28], [-0.32, -0.56]]);
  for (const [x, y] of [[-0.16, -0.46], [0.04, -0.54], [0.2, -0.4], [-0.02, -0.34], [-0.24, -0.26], [0.16, -0.2]]) pen.disc(deep(look, stem, 0.18), x, y, 0.03);
};
const CROWD: Mushroom = (pen, cap, stem, mark) => {
  for (const [x, y, s] of [[-0.24, -0.62, 0.8], [0.26, -0.7, 0.85], [0.02, -0.94, 1], [-0.36, -0.34, 0.6], [0.38, -0.36, 0.62]]) {
    pen.limb(stem, [[x * 0.4, 0.02], [x * 0.9, y * 0.6], [x, y + 0.04]], [0.05, 0.042, 0.036]);
    pen.form(cap, (c) => {
      c.ellipse(x, y + 0.05, 0.19 * s, 0.17 * s, 0, Math.PI, 0);
      c.closePath();
    });
    pen.disc(mark, x, y - 0.04 * s, 0.05 * s, 0.03 * s);
  }
};
const CORAL: Mushroom = (pen, cap) => {
  const tip = light(pen.look, cap, 0.5);
  for (const [x, y] of [[-0.42, -0.5], [0.42, -0.52], [-0.24, -0.78], [0.24, -0.8], [0, -0.92]]) {
    pen.limb(cap, [[x * 0.2, 0], [x * 0.8, y * 0.55], [x, y]], [0.09, 0.065, 0.045]);
    pen.limb(cap, [[x * 0.86, y * 0.65], [x + 0.12 * Math.sign(x || 1), y * 0.88]], [0.05, 0.035]);
    pen.disc(tip, x, y, 0.045);
    pen.disc(tip, x + 0.12 * Math.sign(x || 1), y * 0.88, 0.035);
  }
};
const KINDS: readonly (readonly [Mushroom, number])[] = [[TOADSTOOL, 1], [CHANTERELLE, 0.72], [PARASOL, 1.15], [BOLETE, 0.86], [CROWD, 0.78], [INKCAP, 0.95], [PUFFBALL, 0.6], [MOREL, 0.84], [CORAL, 0.62]];

// ── The staff: about 1 across, the ground or the line at y = 0 ─────────

interface Staff {
  gold: string;
  red: string;
  green: string;
  grey: string;
  rose: string;
  glow: string;
}

function smallEye(pen: Pen, x: number, y: number, r = 0.05) {
  pen.disc(pen.look.pale, x, y, r);
  pen.disc(pen.look.ink, x + r * 0.25, y, r * 0.55);
}
/** The receiver is an acorn cup */
function drawReceiver(pen: Pen, wood: string, x: number, y: number, turn: number) {
  pen.at(x, y, 1, (p) => {
    p.limb(wood, [[0, -0.14], [0.05, 0], [0, 0.14]], [0.03, 0.03, 0.03]);
    for (const s of [-1, 1]) p.ball(wood, -0.03, s * 0.15, 0.075, 0.055);
  }, turn);
}

/** The exchange: a truffle with a headset and too many plugs */
function drawTruffle(pen: Pen, { gold, red, glow }: Staff, skin: string) {
  const { look } = pen;
  pen.disc(withAlpha(glow, 0.2), 0, -0.02, 0.74);
  pen.blob(skin, [[-0.5, 0.1], [-0.54, -0.16], [-0.36, -0.38], [-0.12, -0.42], [0.1, -0.5], [0.36, -0.36], [0.5, -0.14], [0.52, 0.12], [0.34, 0.32], [0.06, 0.4], [-0.26, 0.36]]);
  for (const [x, y] of [[-0.36, -0.22], [-0.16, -0.34], [0.1, -0.4], [0.34, -0.24], [0.42, 0.02], [-0.42, 0.06], [-0.3, 0.24], [0.3, 0.22]]) pen.form(light(look, skin, 0.16), polyOf(range(0, 5).map((k) => polar(0.062, (k * TAU) / 6, x, y))), 0);
  for (const s of [-1, 1]) {
    pen.ball(look.pale, s * 0.13, -0.1, 0.085, 0.085, 0, 0.016);
    pen.disc(look.ink, s * 0.13 + 0.02, -0.08, 0.045);
  }
  pen.arc(look.ink, 0.03, 0, 0.05, 0.08, 0.4, Math.PI - 0.4);
  pen.stroke(red, 0.06, (c) => c.ellipse(0, -0.08, 0.42, 0.42, 0, Math.PI * 1.02, Math.PI * 1.98));
  for (const s of [-1, 1]) pen.ball(red, s * 0.41, -0.05, 0.075, 0.11);
  pen.curve(red, 0.03, [[-0.4, 0.04], [-0.32, 0.18], [-0.12, 0.17]]);
  pen.ball(look.ink, -0.1, 0.17, 0.045, 0.035, 0, 0);
  // A board of lights
  pen.box(deep(look, skin, 0.5), -0.24, 0.23, 0.48, 0.22, 0.04);
  for (let k = 0; k < 8; k++) pen.disc(k % 3 ? glow : red, -0.17 + (k % 4) * 0.115, 0.3 + Math.floor(k / 4) * 0.085, 0.026);
  for (const s of [-1, 1]) {
    pen.limb(skin, [[s * 0.44, 0.14], [s * 0.6, 0.06], [s * 0.68, -0.08]], [0.05, 0.045, 0.045]);
    pen.box(gold, s * 0.68 - 0.045, -0.24, 0.09, 0.14, 0.02);
  }
}

function drawBeetle(pen: Pen, { gold, green }: Staff) {
  const { look } = pen;
  for (const x of [-0.24, 0, 0.2]) pen.line(look.ink, 0.045, [x, -0.14], [x * 1.4, 0]);
  pen.ball(green, -0.06, -0.26, 0.34, 0.22, -0.1);
  pen.curve(deep(look, green, 0.45), 0.03, [[0.2, -0.42], [0, -0.32], [-0.36, -0.24]]);
  pen.disc(light(look, green, 0.6), -0.14, -0.38, 0.1, 0.035, -0.2);
  pen.ball(deep(look, green, 0.45), 0.32, -0.36, 0.15);
  smallEye(pen, 0.37, -0.4, 0.055);
  pen.arc(look.pale, 0.022, 0.38, -0.27, 0.05, Math.PI * 1.15, Math.PI * 1.85);
  for (const x of [0.28, 0.38]) pen.curve(look.ink, 0.026, [[x, -0.49], [x + 0.03, -0.62], [x + 0.12, -0.66]]);
  drawReceiver(pen, gold, 0.22, -0.4, 0.15);
  // Wrong number
  pen.line(look.pale, 0.03, [0.62, -0.62], [0.74, -0.7]);
  pen.line(look.pale, 0.03, [0.64, -0.5], [0.8, -0.5]);
  pen.line(look.pale, 0.03, [0.62, -0.38], [0.74, -0.3]);
}

function drawAnt(pen: Pen, body: string, hat: string, tool?: string) {
  for (const [x, a] of [[-0.02, -0.12], [0.04, 0.04], [0.1, 0.18]]) pen.line(body, 0.036, [x, -0.22], [a, -0.1], [a * 1.35, 0]);
  pen.ball(body, -0.24, -0.26, 0.17, 0.12, -0.3);
  pen.ball(body, 0.03, -0.26, 0.1, 0.08);
  pen.ball(body, 0.2, -0.4, 0.12, 0.11);
  smallEye(pen, 0.25, -0.41, 0.036);
  pen.form(hat, (c) => {
    c.arc(0.19, -0.45, 0.13, Math.PI * 0.98, Math.PI * 0.02);
    c.closePath();
  });
  pen.line(hat, 0.036, [0.06, -0.45], [0.38, -0.45]);
  if (tool) {
    pen.line(body, 0.036, [0.08, -0.28], [0.24, -0.24], [0.34, -0.32]);
    pen.line(tool, 0.045, [0.3, -0.2], [0.42, -0.5]);
    pen.arc(tool, 0.045, 0.44, -0.55, 0.06, 0.4, 4.6);
  }
}

/** Two ants and a line that is not in order */
function drawRepair(pen: Pen, { gold, red, grey, glow }: Staff) {
  const wood = near(pen.look, 32, 0.6);
  for (const x of [-0.04, 0.12]) pen.line(wood, 0.035, [x, 0], [x + 0.06, -0.72]);
  for (let k = 0; k < 6; k++) pen.line(wood, 0.026, [-0.03 + k * 0.01, -0.08 - k * 0.11], [0.13 + k * 0.01, -0.08 - k * 0.11]);
  pen.at(0.04, -0.52, 0.78, (p) => drawAnt(p, red, gold, grey), -0.25);
  pen.at(-0.42, 0, 0.8, (p) => drawAnt(p, red, gold), 0, true);
  for (const k of range(0, 6)) pen.line(glow, 0.03, polar(0.07, (k * TAU) / 7 + 0.3, 0.44, -0.92), polar(0.15 + (k % 2) * 0.06, (k * TAU) / 7 + 0.3, 0.44, -0.92));
}

function drawWorm(pen: Pen, { rose, red, gold }: Staff) {
  const { look } = pen;
  const body: Dot[] = [[-0.56, -0.06], [-0.36, -0.12], [-0.14, -0.06], [0.08, -0.1], [0.2, -0.28], [0.26, -0.46]];
  pen.limb(rose, body, [0.05, 0.08, 0.085, 0.09, 0.09, 0.1]);
  for (const [x, y] of [[-0.42, -0.11], [-0.24, -0.09], [-0.04, -0.07], [0.12, -0.16]]) pen.line(deep(look, rose, 0.25), 0.022, [x, y - 0.07], [x + 0.02, y + 0.06]);
  smallEye(pen, 0.3, -0.48, 0.042);
  pen.arc(look.ink, 0.02, 0.32, -0.42, 0.04, 0.3, 1.9);
  pen.blob(red, [[0.15, -0.53], [0.18, -0.64], [0.36, -0.62], [0.38, -0.52], [0.26, -0.55]]);
  pen.line(look.ink, 0.034, [0.32, -0.53], [0.46, -0.5]);
  pen.curve(look.ink, 0.024, [[0.18, -0.36], [0.02, -0.26], [-0.1, -0.2]]);
  pen.box(near(look, 28, 0.5), -0.28, -0.26, 0.26, 0.2, 0.03);
  pen.poly(look.pale, [[-0.25, -0.24], [-0.06, -0.24], [-0.06, -0.36], [-0.25, -0.36]]);
  pen.line(gold, 0.02, [-0.25, -0.36], [-0.155, -0.29], [-0.06, -0.36]);
}

function drawLadybird(pen: Pen, { red, gold, grey }: Staff) {
  const { look } = pen;
  for (const x of [-0.2, 0, 0.18]) pen.line(look.ink, 0.045, [x, -0.1], [x * 1.3, 0]);
  const back: Trace = (c) => {
    c.arc(-0.04, -0.08, 0.32, Math.PI, 0);
    c.closePath();
  };
  pen.form(red, back);
  pen.clip(back, () => {
    for (const [x, y] of [[-0.2, -0.18], [-0.04, -0.3], [0.1, -0.16], [-0.08, -0.12], [0.2, -0.32]]) pen.disc(look.ink, x, y, 0.046);
  });
  pen.ball(look.ink, 0.32, -0.2, 0.14, 0.13, 0, 0);
  smallEye(pen, 0.36, -0.22, 0.048);
  pen.arc(gold, 0.045, 0.31, -0.22, 0.17, Math.PI * 1.05, Math.PI * 1.9);
  pen.ball(gold, 0.24, -0.17, 0.05, 0.07);
  pen.poly(look.pale, [[0.46, -0.12], [0.7, -0.18], [0.74, 0.02], [0.5, 0.06]]);
  for (const y of [-0.08, -0.02]) pen.line(grey, 0.018, [0.53, y], [0.68, y - 0.035]);
}

function drawWoodlouse(pen: Pen, { grey, gold, red }: Staff) {
  const { look } = pen;
  for (let k = 0; k < 7; k++) pen.line(look.ink, 0.03, [-0.36 + k * 0.11, -0.08], [-0.4 + k * 0.12, 0]);
  const back = blobOf([[-0.46, -0.04], [-0.36, -0.24], [-0.04, -0.33], [0.28, -0.26], [0.44, -0.1], [0.4, -0.03]]);
  pen.form(grey, back);
  pen.clip(back, () => {
    for (let k = 0; k < 6; k++) pen.curve(deep(look, grey, 0.35), 0.024, [[-0.34 + k * 0.13, -0.4], [-0.28 + k * 0.13, -0.18], [-0.32 + k * 0.13, 0]]);
  });
  smallEye(pen, 0.38, -0.13, 0.036);
  for (const s of [0, 0.05]) pen.curve(look.ink, 0.022, [[0.42, -0.14], [0.54, -0.2 - s], [0.62, -0.16 - s * 2]]);
  pen.box(near(look, 32, 0.66), -0.24, -0.62, 0.36, 0.3, 0.02);
  pen.line(red, 0.036, [-0.06, -0.62], [-0.06, -0.33]);
  pen.line(red, 0.036, [-0.23, -0.47], [0.11, -0.47]);
  pen.ball(gold, -0.06, -0.47, 0.035);
}

function drawCentipede(pen: Pen, { gold, green, red, rose }: Staff) {
  const { look } = pen;
  for (let k = 0; k < 7; k++) {
    const x = -0.62 + k * 0.17;
    const y = -0.16 + 0.03 * Math.sin(k * 1.4);
    for (const s of [-0.03, 0.05]) pen.line(look.ink, 0.024, [x + s, y], [x + s * 2, 0]);
    pen.ball(k % 2 ? gold : light(look, gold, 0.35), x, y, 0.105, 0.09);
    if (k < 6 && k % 2 === 0) pen.box([red, green, rose][k / 2], x - 0.085, y - 0.25, 0.17, 0.16, 0.02);
  }
  pen.ball(gold, 0.54, -0.24, 0.13);
  smallEye(pen, 0.59, -0.26, 0.045);
  pen.arc(look.ink, 0.02, 0.59, -0.2, 0.05, 0.4, 1.8);
  for (const x of [0.5, 0.58]) pen.curve(look.ink, 0.024, [[x, -0.36], [x + 0.02, -0.48], [x + 0.1, -0.52]]);
}

function drawCricket(pen: Pen, { green, gold }: Staff) {
  const { look } = pen;
  const dark = deep(look, green, 0.3);
  pen.limb(green, [[-0.36, -0.2], [0, -0.26], [0.2, -0.32]], [0.05, 0.11, 0.1]);
  pen.limb(dark, [[-0.02, -0.22], [-0.24, -0.5], [-0.42, 0]], [0.05, 0.035, 0.014]);
  for (const [a, b] of [[0.06, 0.02], [0.18, 0.26]]) pen.line(dark, 0.03, [a, -0.22], [b, 0]);
  pen.ball(green, 0.3, -0.38, 0.14, 0.12);
  pen.arc(look.ink, 0.026, 0.33, -0.38, 0.05, Math.PI * 1.1, Math.PI * 1.9);
  for (const s of [0, 0.1]) pen.curve(dark, 0.022, [[0.32 - s, -0.48], [0.2 - s, -0.68], [-0.06 - s, -0.74]]);
  // Listens at the line
  pen.poly(gold, [[0.36, -0.28], [0.44, -0.32], [0.66, -0.1], [0.5, 0.04]]);
}

function drawMole(pen: Pen, { rose, glow, grey }: Staff) {
  const { look } = pen;
  const fur = lerpColor(near(look, 280, 0.42), look.ink, 0.15);
  pen.disc(withAlpha(glow, 0.25), 0.5, -0.26, 0.26);
  pen.blob(fur, [[-0.4, 0], [-0.42, -0.24], [-0.2, -0.46], [0.1, -0.44], [0.3, -0.3], [0.44, -0.2], [0.34, -0.08], [0.24, 0]]);
  pen.ball(rose, 0.44, -0.2, 0.055);
  pen.arc(look.pale, 0.026, 0.18, -0.29, 0.045, 0.3, Math.PI - 0.3);
  for (const k of [-1, 0, 1]) pen.limb(rose, [[0.08, -0.06], [0.2, -0.02 + k * 0.045]], [0.05, 0.022]);
  pen.blob(grey, [[-0.02, -0.42], [0.06, -0.54], [0.24, -0.46], [0.27, -0.35]]);
  pen.ball(glow, 0.26, -0.42, 0.055);
}

// ── Above the ground nobody has any idea ─────────

function drawHedgehog(pen: Pen, { rose }: Staff) {
  const { look } = pen;
  const spikes = near(look, 25, 0.36);
  pen.form(spikes, (c) => {
    c.moveTo(0.18, 0);
    for (let k = 0; k <= 22; k++) c.lineTo(...polar(k % 2 ? 0.4 : 0.33, -0.55 - (k / 22) * 2.6, -0.06, 0.0));
    c.lineTo(-0.38, 0);
    c.closePath();
  });
  pen.blob(light(look, near(look, 32, 0.6), 0.4), [[0.12, 0.01], [0.14, -0.24], [0.28, -0.22], [0.46, -0.08], [0.42, 0.0]]);
  pen.disc(look.ink, 0.46, -0.08, 0.036);
  pen.disc(look.ink, 0.28, -0.13, 0.024);
  pen.disc(rose, 0.33, -0.05, 0.03);
}

type Job = 'beetle' | 'repair' | 'worm' | 'ladybird' | 'woodlouse' | 'centipede' | 'cricket' | 'mole';

// scheme-mode: semantic — forest colours above, dark earth with glowing threads below, mushrooms and staff in all colours
export const mushroomRootTelegraph: PatternGenerator = {
  name: 'mushroom-root-telegraph',
  displayName: 'Mushroom Root Telegraph',
  description:
    'Below the forest the mushrooms send each other the news. Lights run along fine threads from cap to root to stump, a truffle is the exchange, a beetle has a wrong number and ants repair a line, while above the ground nobody has any idea.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const mushroomSize = getParam(options, paramDefs, 'mushroomSize');
    const threads = getParam(options, paramDefs, 'threads');
    const news = getParam(options, paramDefs, 'news');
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

    const air = lerpColor(lerpColor(near(look, 130, level(0.86, 0.34)), near(look, 48, level(0.9, 0.34)), 0.35), bg, single ? 0.5 : level(0.25, 0.1));
    const leaves = near(look, 145, level(0.52, 0.42));
    const grass = lerpColor(near(look, 130, level(0.58, 0.46)), near(look, 50, level(0.66, 0.5)), 0.4);
    const soil = lerpColor(lerpColor(near(look, 275, 0.16), near(look, 25, 0.16), 0.35), ink, night ? 0.35 : 0.1);
    const bark = near(look, 25, level(0.42, 0.32));
    const glow = light(look, near(look, 47, 0.86), 0.15);
    const line = light(look, near(look, 170, 0.68), 0.2);
    const staff: Staff = { gold: near(look, 45, 0.72), red: near(look, 5, 0.52), green: near(look, 150, 0.52), grey: light(look, near(look, 215, 0.6), 0.2), rose: light(look, near(look, 10, 0.68), 0.25), glow };
    const shift = Math.floor(scene[2] * 24);
    const colorOf = (i: number, bright = 0.55) => toned(look, nth(brights, i + shift), bright);
    const stem = lerpColor(pale, near(look, 45, 0.85), 0.2);

    const high = 0.66;
    const step = 0.215;
    const [r0, r1] = [Math.floor(-h / high - scene[0]) - 1, Math.ceil(h / high - scene[0]) + 1];
    const reach = Math.ceil(w / step) + 3;
    const JOBS: readonly Job[] = ['beetle', 'repair', 'worm', 'ladybird', 'centipede', 'mole', 'woodlouse', 'cricket'];

    for (let row = r0; row <= r1; row++) {
      const base = (row + scene[0]) * high;
      if (base - 0.45 > h || base + 0.4 < -h) continue;
      const ground = (x: number) => base + 0.02 * Math.sin(x * 3.7 + row * 2.1 + scene[1] * 6) + 0.012 * Math.sin(x * 9.1 + row);
      const xOf = (i: number) => (i + scene[3] + (rolls(place(1, i, row), 1)[0] - 0.5) * 0.3) * step;

      pen.flat(air, -w - 0.1, base - 0.36, w * 2 + 0.2, 0.4);
      const what = (i: number) => wrapIndex(i * 3 + row * 5 + shift, 14);
      // Trees, their roots come later
      for (let i = -reach; i <= reach; i++) {
        const own = rolls(place(3, i, row), 4);
        const x = xOf(i) + step * 0.5;
        if (own[0] < 0.45) {
          const thick = 0.016 + own[1] * 0.014;
          pen.form(lerpColor(bark, air, 0.55), limbOf([[x, base - 0.34], [x + 0.006, base - 0.1], [x, base + 0.04]], [thick, thick, thick * 1.5]), 0);
        }
      }
      for (let i = -reach; i <= reach; i++) if (what(i) === 3) {
        const [x, y] = [xOf(i), ground(xOf(i))];
        pen.blob(bark, [[x - 0.036, y - 0.34], [x + 0.036, y - 0.34], [x + 0.036, y - 0.1], [x + 0.09, y + 0.035], [x - 0.09, y + 0.035], [x - 0.036, y - 0.1]]);
        for (const k of [-1, 0, 1]) pen.line(deep(look, bark, 0.3), 0.005, [x + k * 0.016, y - 0.26 + k * 0.02], [x + k * 0.019, y - 0.12 + k * 0.03]);
        pen.ball(deep(look, bark, 0.55), x + 0.004, y - 0.15, 0.013, 0.018);
      }

      // The crowns grow into one roof, which also hides the earth of the row above
      const roof = (top: number, hem: number): Trace => (c) => {
        const edge = 0.085;
        const from = Math.floor(-w / edge) - 2;
        const to = Math.ceil(w / edge) + 2;
        c.moveTo(from * edge, base + hem);
        for (let i = from; i <= to; i++) {
          const own = rolls(place(2, i, row), 2);
          c.arc((i + own[0] * 0.4) * edge, base + top + own[1] * 0.02, edge * (0.66 + own[1] * 0.2), Math.PI, 0);
        }
        for (let i = to; i >= from; i--) {
          const own = rolls(place(12, i, row), 2);
          c.arc((i + own[0] * 0.4) * edge * 0.98, base + hem - own[1] * 0.02, edge * (0.6 + own[1] * 0.16), 0, Math.PI);
        }
        c.closePath();
      };
      pen.form(lerpColor(leaves, ink, 0.28), roof(-0.34, -0.312));
      pen.form(leaves, roof(-0.334, -0.336), 0);
      for (let i = Math.floor(-w / 0.11) - 1; i <= w / 0.11 + 1; i++) {
        const own = rolls(place(13, i, row), 3);
        const [x, y] = [(i + own[0]) * 0.11, base - 0.385 + own[1] * 0.045];
        pen.stroke(light(look, leaves, 0.3), 0.005, (c) => {
          for (const k of [0, 1, 2]) {
            c.moveTo(x + k * 0.017, y);
            c.arc(x + k * 0.017 - 0.0085, y, 0.0085, 0, Math.PI);
          }
        });
      }

      // The dark below
      const xs = range(Math.floor(-w / 0.025) - 1, Math.ceil(w / 0.025) + 1).map((i) => i * 0.025);
      pen.form(soil, (c) => {
        c.moveTo(-w - 0.1, base + 0.42);
        for (const x of xs) c.lineTo(x, ground(x));
        c.lineTo(w + 0.1, base + 0.42);
        c.closePath();
      }, 0);
      for (let i = Math.floor(-w / 0.06) - 1; i <= w / 0.06 + 1; i++) {
        const own = rolls(place(4, i, row), 5);
        pen.disc(light(look, soil, 0.07 + own[4] * 0.07), (i + own[0]) * 0.06, base + 0.06 + own[1] * 0.27, 0.005 + own[2] * 0.012, 0.004 + own[3] * 0.007, own[4] * 3);
      }

      // The net: from every foot to the knots, and from knot to knot
      const upper = (i: number): Dot => {
        const own = rolls(place(5, i, row), 2);
        return [xOf(i) + step * (0.42 + own[0] * 0.16), base + 0.115 + own[1] * 0.045];
      };
      const lower = (j: number): Dot => {
        const own = rolls(place(6, j, row), 2);
        return [xOf(j * 2) + step * (0.35 + own[0] * 0.3), base + 0.2 + own[1] * 0.02];
      };
      const wires: Dot[][] = [];
      const wire = (a: Dot, b: Dot, sag: number, own: number) => {
        const middle = between(a, b, 0.5);
        wires.push([a, [mix(a[0], b[0], 0.26) + sag * 0.2, mix(a[1], b[1], 0.3) + sag], [middle[0] + (own - 0.5) * 0.02, middle[1] + sag * (0.4 + own)], [mix(a[0], b[0], 0.76), mix(a[1], b[1], 0.72) + sag * 0.7], b]);
      };
      for (let i = -reach; i <= reach; i++) {
        const own = rolls(place(7, i, row), 6);
        const foot: Dot = [xOf(i), ground(xOf(i)) + 0.005];
        wire(foot, upper(i), 0.012, own[0]);
        if (own[1] < threads) wire(foot, upper(i - 1), 0.014, own[1]);
        if (own[2] < threads) wire(upper(i), upper(i + 1), 0.024, own[2]);
        if (own[3] < 0.35 + threads * 0.65) wire(upper(i), lower(Math.floor(i / 2)), 0.01, own[3]);
        if (i % 2 === 0) wire(lower(i / 2), lower(i / 2 + 1), 0.02, own[4]);
      }
      const trace: Trace = (c) => wires.forEach((points) => traceSmooth(c, points, false));
      if (unit > 130) pen.stroke(withAlpha(line, 0.16), 0.017, trace);
      pen.stroke(line, 0.0042, trace);
      // Fine hairs
      if (unit > 130) pen.stroke(lerpColor(soil, line, 0.55), 0.002, (c) => wires.forEach((points, k) => {
        for (const s of [1, 2, 3]) {
          const [x, y] = points[s];
          const [dx, dy] = polar(0.028, (k * 2.4 + s * 1.9) % TAU);
          c.moveTo(x, y);
          c.quadraticCurveTo(x + dx * 0.5 + 0.006, y + dy * 0.5, x + dx, y + Math.abs(dy) * 0.8 + 0.004);
        }
      }));
      // Lights on their way
      wires.forEach((points, k) => {
        const own = rolls(place(8, Math.round(points[0][0] * 1000), Math.round(points[4][0] * 1000), row), 4);
        for (let n = 0; n < 2; n++) {
          if (own[n] > news * 0.85) continue;
          const t = own[n + 2] * 3.99;
          const [x, y] = between(points[Math.floor(t)], points[Math.floor(t) + 1], frac(t));
          pen.disc(withAlpha(glow, 0.3), x, y, 0.017);
          pen.disc(k % 4 ? glow : light(look, staff.rose, 0.2), x, y, 0.0078);
        }
      });
      for (let i = -reach; i <= reach; i++) {
        const [x, y] = upper(i);
        pen.ball(line, x, y, 0.011, 0.0095, 0, 0.003);
        pen.disc(pale, x - 0.002, y - 0.002, 0.004);
      }
      // Roots of the trees join in
      for (let i = -reach; i <= reach; i++) if (what(i) === 3 || what(i) === 10) {
        const [x, y] = [xOf(i), ground(xOf(i))];
        for (const [dx, dy, thick] of [[-0.12, 0.09, 0.013], [-0.045, 0.15, 0.015], [0.05, 0.13, 0.014], [0.13, 0.08, 0.012]]) pen.limb(bark, [[x + dx * 0.3, y - 0.005], [x + dx * 0.6, y + dy * 0.4], [x + dx, y + dy]], [thick * 1.5, thick, 0.002]);
      }

      // The exchange and the staff
      for (let j = Math.floor(-reach / 2); j <= reach / 2; j++) {
        const [x, y] = lower(j);
        if (Math.abs(x) > w + 0.3) continue;
        const own = rolls(place(9, j, row), 4);
        if (wrapIndex(j + row * 2 + shift, 4) === 0) pen.at(x, y - 0.022, 0.15, (p) => drawTruffle(p, staff, near(look, 25, 0.34)), 0, false, 0.024);
        else pen.ball(glow, x, y, 0.013, 0.013, 0, 0.004);
        if (own[0] > 0.25 + news * 0.75) continue;
        const job = nth(JOBS, j * 3 + row * 2 + shift);
        const [ux, uy] = upper(j * 2 + 1);
        const [px, py] = [mix(x, ux, 0.88), Math.max(uy, y - 0.1) - 0.006];
        const flip = own[1] < 0.5;
        const at = (draw: (p: Pen) => void, size: number, dx = 0, dy = 0) => pen.at(px + dx, py + dy, size, draw, 0, flip, 0.024);
        if (job === 'beetle') at((p) => drawBeetle(p, staff), 0.13);
        else if (job === 'repair') at((p) => drawRepair(p, staff), 0.12, 0, 0.02);
        else if (job === 'worm') at((p) => drawWorm(p, staff), 0.14);
        else if (job === 'ladybird') at((p) => drawLadybird(p, staff), 0.13);
        else if (job === 'woodlouse') at((p) => drawWoodlouse(p, staff), 0.12);
        else if (job === 'centipede') at((p) => drawCentipede(p, staff), 0.13);
        else if (job === 'cricket') at((p) => drawCricket(p, staff), 0.13);
        else at((p) => drawMole(p, staff), 0.14, 0, 0.012);
      }

      // The forest floor
      pen.stroke(grass, 0.022, (c) => xs.forEach((x, k) => (k ? c.lineTo(x, ground(x)) : c.moveTo(x, ground(x)))));
      for (let i = Math.floor(-w / 0.05) - 1; i <= w / 0.05 + 1; i++) {
        const own = rolls(place(10, i, row), 4);
        const x = (i + own[0]) * 0.05;
        if (own[1] < 0.7) for (const k of [-1, 0, 1]) pen.line(own[2] < 0.5 ? grass : leaves, 0.004, [x + k * 0.004, ground(x)], [x + k * 0.011, ground(x) - 0.018 - own[3] * 0.018]);
      }

      for (let i = -reach; i <= reach; i++) {
        const x = xOf(i);
        if (Math.abs(x) > w + 0.25) continue;
        const own = rolls(place(11, i, row), 8);
        const y = ground(x) + 0.004;
        const kind = what(i);
        const flip = own[0] < 0.5;
        if (kind === 3) continue;
        if (kind === 10) {
          // A stump with shelves
          pen.box(bark, x - 0.052, y - 0.1, 0.104, 0.115, 0.008);
          pen.ball(light(look, bark, 0.55), x, y - 0.1, 0.052, 0.016);
          pen.stroke(deep(look, light(look, bark, 0.55), 0.3), 0.003, (c) => ballOf(x, y - 0.1, 0.03, 0.009)(c));
          for (const [dx, dy, s] of [[-0.052, -0.066, -1], [0.052, -0.052, 1], [-0.052, -0.03, -1]]) pen.form(colorOf(i, 0.68), (c) => {
            c.ellipse(x + dx, y + dy, 0.034, 0.017, 0, s < 0 ? Math.PI * 0.5 : -Math.PI * 0.5, s < 0 ? Math.PI * 1.5 : Math.PI * 0.5);
            c.closePath();
          });
          pen.at(x + 0.006, y - 0.105, 0.09, (p) => drawHedgehog(p, staff), 0, flip, 0.026);
          continue;
        }
        if (kind === 6) {
          const one = lookFor(look, own[1], own[2], own[3]);
          const cloth = colorOf(i + 1, 0.6);
          pen.poly(cloth, [[x - 0.1, y - 0.006], [x + 0.11, y - 0.006], [x + 0.12, y + 0.006], [x - 0.11, y + 0.006]]);
          pen.at(x - 0.02, y, 0.27, (p) => drawPerson(p, {
            ...one, face: 1, mood: 'shut', hip: [-0.06, -0.08], neck: [-0.09, -0.39], feet: [[0.3, 0], [0.34, -0.01]], hands: [[0.12, -0.34], [0.14, -0.3]], cloth: 'stripes', short: true,
            hold: (f) => {
              f.poly(near(look, 47, 0.8), [[0.1, -0.42], [0.26, -0.36], [0.12, -0.28]]);
              f.poly(near(look, 5, 0.55), [[0.11, -0.36], [0.25, -0.35], [0.12, -0.31]], 0);
            },
          }), 0, flip, 0.014);
          continue;
        }
        if (kind === 12) {
          const one = lookFor(look, own[4], own[5], own[6]);
          pen.at(x, y, 0.22, (p) => drawPerson(p, {
            ...one, face: 1, crown: 1.4, tilt: 0.25, hip: [-0.05, -0.42], neck: [0.05, -0.68], hands: [[0.22, -0.4], [0.18, -0.44]], skirt: own[7] < 0.5 ? 0.16 : 0, cloth: 'dots',
            hold: (f) => {
              f.line(leaves, 0.018, [0.22, -0.4], [0.27, -0.56]);
              for (const k of range(0, 4)) f.disc(pale, ...polar(0.035, (k * TAU) / 5, 0.275, -0.58), 0.024);
              f.disc(near(look, 47, 0.8), 0.275, -0.58, 0.02);
            },
          }), 0, flip, 0.016);
          continue;
        }
        const [draw, tall] = nth(KINDS, i * 4 + row * 2 + shift);
        const size = 0.215 * mushroomSize * tall * (0.88 + own[1] * 0.3);
        const cap = colorOf(i + Math.floor(own[2] * 3), 0.55);
        pen.at(x, y, size, (p) => draw(p, cap, stem, distinct(cap, [pale, ink], 120)), (own[3] - 0.5) * 0.12, flip, 0.02);
      }
    }
    ctx.restore();
  },
};
