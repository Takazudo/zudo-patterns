import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'animalSize', label: 'Animal Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bones', label: 'Bones (fine to sturdy)', min: 0.6, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'findings', label: 'Findings', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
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
      pen.curve(mark, 0.034, [[neck[0] - side * 0.1, neck[1] + 0.02], [middle[0] - side * 0.045, middle[1]], [x0 - side * 0.09, hip[1] + 0.07]]);
      pen.line(mark, 0.02, [neck[0] - 0.1, neck[1] + 0.13], [neck[0] + 0.14, neck[1] + 0.13]);
    }
  });
  person.wear?.(pen, neck);
  pen.at(neck[0] + Math.sin(tilt) * 0.12 + side * 0.012 * (face ? 1 : 0), neck[1] - Math.cos(tilt) * (0.055 + 0.066 * crown), 0.092 * crown, (p) => drawPersonHead(p, person), tilt, false, 0.08);
  if (!face) drawArm(1);
  drawArm(0);
  person.hold?.(pen);
}

// ── What was swallowed: about 1 across ─────────

type Find = (pen: Pen, color: string, mark: string) => void;

const SLIPPER: Find = (pen, color, mark) => {
  const { look } = pen;
  pen.form(look.pale, boxOf(-0.55, 0.14, 1.1, 0.13, 0.065));
  pen.blob(mark, [[-0.5, 0.15], [-0.46, 0.0], [-0.1, 0.02], [0.2, 0.15]]);
  const upper = blobOf([[-0.08, 0.16], [-0.12, -0.12], [0.06, -0.26], [0.34, -0.14], [0.54, 0.05], [0.52, 0.16]]);
  pen.form(color, upper);
  pen.clip(upper, () => {
    for (const x of [-0.05, 0.13, 0.31, 0.49]) pen.line(mark, 0.045, [x, -0.3], [x, 0.2]);
    for (const y of [-0.1, 0.05]) pen.line(mark, 0.045, [-0.2, y], [0.6, y]);
  });
  pen.ball(look.pale, 0.08, -0.25, 0.12);
};
const BELL: Find = (pen, color, mark) => {
  const { look } = pen;
  pen.box(mark, -0.12, 0.2, 0.24, 0.2, 0.04);
  pen.form(color, (c) => {
    c.arc(0, 0.2, 0.44, Math.PI, 0);
    c.closePath();
  });
  pen.arc(light(look, color, 0.7), 0.06, 0, 0.2, 0.31, Math.PI * 1.12, Math.PI * 1.42);
  pen.limb(mark, [[0.1, 0.24], [0.42, 0.3], [0.58, 0.14]], [0.05, 0.05, 0.09]);
  for (const s of [-1, 1]) for (const r of [0.62, 0.78]) pen.arc(color, 0.045, 0, 0.1, r, s < 0 ? Math.PI * 1.06 : -Math.PI * 0.2, s < 0 ? Math.PI * 1.2 : -Math.PI * 0.06);
};
const CUP: Find = (pen, color, mark) => {
  pen.arc(color, 0.12, 0.42, -0.04, 0.2, -1.5, 1.7);
  const bowl = polyOf([[-0.42, -0.32], [0.42, -0.32], [0.32, 0.2], [0.16, 0.34], [-0.16, 0.34], [-0.32, 0.2]]);
  pen.form(color, bowl);
  pen.clip(bowl, () => pen.line(mark, 0.13, [-0.5, -0.06], [0.5, -0.06]));
  pen.ball(light(pen.look, color, 0.6), 0, -0.32, 0.42, 0.09);
};
const CLOCK: Find = (pen, color, mark) => {
  const { look } = pen;
  for (const s of [-1, 1]) {
    pen.line(mark, 0.11, [s * 0.2, 0.3], [s * 0.36, 0.56]);
    pen.ball(mark, s * 0.3, -0.46, 0.22, 0.16, s * 0.6);
    for (const r of [0.2, 0.34]) pen.arc(color, 0.05, s * 0.52, -0.52, r, s > 0 ? -1.25 : Math.PI - 0.35, s > 0 ? 0.35 : Math.PI + 1.25);
  }
  pen.ball(color, 0, 0, 0.47);
  pen.disc(look.pale, 0, 0, 0.35);
  for (const k of range(0, 11)) pen.line(look.ink, 0.035, polar(0.3, (k * TAU) / 12), polar(k % 3 ? 0.27 : 0.23, (k * TAU) / 12));
  pen.line(look.ink, 0.06, [0, -0.02], [0, -0.21]);
  pen.line(look.ink, 0.06, [0, 0], [0.13, 0.07]);
};
const DUCK: Find = (pen, color, mark) => {
  const { look } = pen;
  pen.blob(color, [[-0.52, -0.12], [-0.3, 0.02], [0.05, -0.06], [0.42, 0.04], [0.4, 0.34], [0, 0.42], [-0.38, 0.3]]);
  pen.ball(color, 0.24, -0.2, 0.27);
  pen.blob(mark, [[0.44, -0.24], [0.66, -0.2], [0.68, -0.1], [0.44, -0.08]]);
  pen.disc(look.ink, 0.32, -0.25, 0.05);
  pen.curve(deep(look, color, 0.4), 0.05, [[-0.26, 0.12], [-0.06, 0.24], [0.16, 0.14]]);
};
const WOOL: Find = (pen, color, mark) => {
  const ball = ballOf(0, 0, 0.46);
  pen.form(color, ball);
  pen.clip(ball, () => {
    for (const k of [-0.36, -0.12, 0.12, 0.36]) pen.curve(mark, 0.05, [[-0.5, k + 0.24], [0, k - 0.1], [0.5, k - 0.2]]);
    for (const k of [-0.2, 0.05, 0.3]) pen.curve(deep(pen.look, color, 0.35), 0.04, [[k - 0.3, -0.5], [k, 0], [k - 0.1, 0.5]]);
  });
};
const CAKE: Find = (pen, color, mark) => {
  const { look } = pen;
  const gold = near(look, 45, 0.8);
  for (const x of [-0.26, 0, 0.26]) {
    pen.line(look.pale, 0.08, [x, -0.2], [x, -0.44]);
    pen.blob(gold, [[x, -0.68], [x + 0.075, -0.52], [x, -0.46], [x - 0.075, -0.52]], 0.02);
  }
  pen.box(color, -0.5, 0.06, 1, 0.38, 0.05);
  pen.box(color, -0.38, -0.22, 0.76, 0.3, 0.05);
  for (const [y, x0, n] of [[-0.2, -0.38, 4], [0.09, -0.5, 5]] as const) for (let k = 0; k < n; k++) pen.disc(mark, x0 + ((k + 0.5) * -x0 * 2) / n, y, (-x0 / n) * 1.04, 0.1);
  pen.line(look.pale, 0.09, [-0.66, 0.47], [0.66, 0.47]);
};
const BULB: Find = (pen, color, mark) => {
  const { look } = pen;
  const gold = light(look, near(look, 47, 0.86), 0.25);
  for (const k of range(0, 6)) pen.line(gold, 0.055, polar(0.52, Math.PI * (0.9 + k * 0.2), 0, -0.14), polar(0.7, Math.PI * (0.9 + k * 0.2), 0, -0.14));
  pen.blob(gold, [[0, -0.54], [0.34, -0.4], [0.36, -0.06], [0.17, 0.2], [-0.17, 0.2], [-0.36, -0.06], [-0.34, -0.4]]);
  pen.curve(deep(look, color, 0.2), 0.045, [[-0.08, 0.18], [-0.14, -0.12], [0, -0.02], [0.14, -0.12], [0.08, 0.18]]);
  pen.box(mark, -0.16, 0.2, 0.32, 0.26, 0.05);
};
/** A mouse who has settled down there, with a lamp and a book */
const GUEST: Find = (pen, color, mark) => {
  const { look } = pen;
  const gold = near(look, 47, 0.86);
  const fur = lerpColor(near(look, 28, 0.62), look.pale, 0.62);
  const ear = lerpColor(fur, near(look, 5, 0.6), 0.45);
  pen.disc(withAlpha(gold, 0.28), 0.42, -0.3, 0.42);
  pen.line(mark, 0.045, [0.42, 0.45], [0.42, -0.3]);
  pen.poly(gold, [[0.3, -0.5], [0.54, -0.5], [0.64, -0.26], [0.2, -0.26]]);
  pen.blob(color, [[-0.56, 0.42], [-0.6, -0.1], [-0.52, -0.42], [-0.2, -0.46], [-0.1, -0.1], [-0.08, 0.42]]);
  pen.box(color, -0.5, 0.1, 0.68, 0.34, 0.1);
  pen.blob(fur, [[-0.34, 0.14], [-0.38, -0.12], [-0.22, -0.24], [-0.08, -0.1], [0.0, 0.14]]);
  pen.limb(fur, [[-0.1, 0.12], [0.16, 0.12], [0.2, 0.34]], [0.07, 0.06, 0.05]);
  pen.curve(fur, 0.05, [[-0.4, 0.1], [-0.72, 0.2], [-0.78, -0.02], [-0.92, -0.06]]);
  for (const x of [-0.42, -0.15]) {
    pen.ball(fur, x, -0.48, 0.15);
    pen.disc(ear, x, -0.48, 0.09);
  }
  pen.blob(fur, [[-0.4, -0.28], [-0.24, -0.44], [-0.08, -0.35], [0.1, -0.22], [-0.08, -0.16], [-0.34, -0.14]]);
  pen.disc(look.ink, -0.14, -0.3, 0.035);
  pen.disc(near(look, 5, 0.5), 0.1, -0.22, 0.045);
  pen.poly(look.pale, [[-0.02, -0.04], [0.14, -0.12], [0.24, 0.02], [0.08, 0.1]]);
};
const APPLES: Find = (pen, color) => {
  const { look } = pen;
  for (const [x, y, k] of [[0.11, -0.72, 0], [0.02, 0, 1], [-0.06, 0.74, 2]] as const) {
    const skin = k === 1 ? near(look, 100, 0.6) : color;
    pen.blob(skin, [[x, y - 0.24], [x + 0.26, y - 0.28], [x + 0.32, y + 0.04], [x + 0.12, y + 0.3], [x - 0.12, y + 0.3], [x - 0.32, y + 0.04], [x - 0.26, y - 0.28]]);
    pen.line(look.pale, 0.06, [x, y - 0.22], [x + 0.06, y - 0.4]);
    pen.disc(light(look, skin, 0.6), x - 0.14, y - 0.08, 0.06, 0.1, 0.4);
  }
};
const ROOM: Find = (pen, color, mark) => {
  const { look } = pen;
  const gold = near(look, 47, 0.86);
  pen.disc(withAlpha(gold, 0.3), 0.5, -0.12, 0.3);
  pen.line(mark, 0.04, [0.5, -0.5], [0.5, -0.24]);
  pen.poly(gold, [[0.42, -0.24], [0.58, -0.24], [0.68, -0.06], [0.32, -0.06]]);
  pen.box(color, -0.56, -0.22, 0.86, 0.46, 0.12);
  pen.box(light(look, color, 0.3), -0.5, 0.04, 0.74, 0.2, 0.05);
  for (const x of [-0.6, 0.18]) pen.box(color, x, -0.04, 0.16, 0.34, 0.07);
  pen.box(mark, -0.38, -0.12, 0.22, 0.2, 0.05);
};
const MEDAL: Find = (pen, color, mark) => {
  const { look } = pen;
  pen.poly(color, [[-0.34, -0.5], [-0.08, -0.5], [0.1, 0.06], [-0.1, 0.1]]);
  pen.poly(mark, [[0.34, -0.5], [0.08, -0.5], [-0.1, 0.06], [0.1, 0.1]]);
  pen.ball(near(look, 47, 0.82), 0, 0.26, 0.3);
  pen.form(look.pale, (c) => {
    for (const k of range(0, 9)) c.lineTo(...polar(k % 2 ? 0.085 : 0.2, -Math.PI / 2 + (k * Math.PI) / 5, 0, 0.26));
    c.closePath();
  }, 0);
};

// ── Patients: the film is 1 high ─────────

interface Patient {
  /** Width of the film */
  wide: number;
  /** See-through parts, the far side first */
  far: readonly Trace[];
  flesh: readonly Trace[];
  /** Ears that hang in front */
  ears?: readonly Trace[];
  spine: readonly Dot[];
  bead: number;
  /** Ribs: from and to along the spine, length, bow, both sides */
  ribs?: readonly [number, number, number, number, boolean?];
  limbs?: readonly (readonly Dot[])[];
  farLimbs?: readonly (readonly Dot[])[];
  /** Head bones and small ones */
  skull: readonly Trace[];
  extra?: readonly (readonly Dot[])[];
  eye: Dot;
  shut?: boolean;
  finds: readonly (readonly [Find, number, number, number, number])[];
}

/** Four legs, a back and a belly, facing right */
function fourLegs(back: number, long: number, fat: readonly [number, number, number], foot: number, thick: number, hoof: boolean) {
  const hind = -long;
  const fore = long * 0.78;
  const legs = (dx: number): Dot[][] => [
    [[fore + dx, back + 0.0], [fore + 0.035 + dx, mix(back, foot, 0.4)], [fore + 0.005 + dx, mix(back, foot, 0.7)], [fore + 0.02 + dx, foot - 0.02]],
    [[hind + dx + 0.01, back - 0.02], [hind + 0.09 + dx, mix(back, foot, 0.36)], [hind - 0.02 + dx, mix(back, foot, 0.68)], [hind + 0.03 + dx, foot - 0.02]],
  ];
  const skin = (dx: number): Trace[] => legs(dx).flatMap((leg, i) => {
    const end = leg[3];
    const shoe = hoof ? polyOf([[end[0] - thick * 0.6, foot - 0.045], [end[0] + thick * 0.6, foot - 0.045], [end[0] + thick * 0.95, foot + 0.02], [end[0] - thick * 0.7, foot + 0.02]]) : limbOf([[end[0], foot], [end[0] + thick * 1.6, foot + 0.004]], [thick * 0.62, thick * 0.52]);
    return [limbOf(leg, [thick * (i ? 2.3 : 1.7), thick * 1.35, thick * 0.8, thick * 0.66]), shoe];
  });
  return {
    flesh: [limbOf([[hind, back], [-0.02, back + 0.02], [fore, back]], fat, 8), ...skin(0)],
    far: skin(0.1),
    limbs: legs(0),
    farLimbs: legs(0.1),
  };
}

const DOG = fourLegs(-0.02, 0.36, [0.14, 0.145, 0.17], 0.4, 0.05, false);
const GOAT = fourLegs(0.0, 0.33, [0.15, 0.18, 0.17], 0.42, 0.042, true);
const ELEPHANT = fourLegs(-0.06, 0.34, [0.24, 0.28, 0.25], 0.4, 0.085, false);
const PIG = fourLegs(0.04, 0.3, [0.22, 0.25, 0.22], 0.4, 0.045, true);
const GIRAFFE = fourLegs(0.12, 0.17, [0.085, 0.095, 0.1], 0.45, 0.026, true);

const PATIENTS: readonly Patient[] = [
  // A dog with a slipper
  {
    wide: 1.36,
    ...DOG,
    flesh: [...DOG.flesh, limbOf([[0.24, -0.08], [0.34, -0.22]], [0.13, 0.095]), blobOf([[0.28, -0.34], [0.36, -0.43], [0.47, -0.4], [0.53, -0.32], [0.65, -0.29], [0.67, -0.22], [0.55, -0.165], [0.36, -0.17]]), limbOf([[-0.44, -0.08], [-0.57, -0.2], [-0.56, -0.38]], [0.05, 0.035, 0.022])],
    spine: [[0.37, -0.27], [0.27, -0.14], [0.12, -0.11], [-0.15, -0.115], [-0.38, -0.1], [-0.54, -0.18], [-0.56, -0.36]],
    bead: 0.021,
    ribs: [0.22, 0.52, 0.2, 0.35],
    ears: [blobOf([[0.33, -0.41], [0.4, -0.36], [0.38, -0.24], [0.33, -0.13], [0.24, -0.12], [0.22, -0.22], [0.26, -0.35]])],
    skull: [blobOf([[0.37, -0.34], [0.42, -0.385], [0.49, -0.36], [0.53, -0.3], [0.62, -0.27], [0.62, -0.245], [0.5, -0.24], [0.4, -0.25]]), limbOf([[0.42, -0.215], [0.52, -0.195], [0.6, -0.212]], [0.014, 0.012, 0.009]), ballOf(0.65, -0.272, 0.018)],
    eye: [0.46, -0.32],
    finds: [[SLIPPER, -0.05, 0.02, 0.3, -0.2]],
  },
  // A pelican with a bicycle bell
  {
    wide: 0.98,
    far: [limbOf([[-0.04, 0.24], [-0.02, 0.42]], [0.022, 0.016]), limbOf([[-0.02, 0.43], [0.08, 0.44]], [0.022, 0.018])],
    flesh: [
      blobOf([[-0.42, 0.2], [-0.34, 0.0], [-0.1, -0.08], [0.08, 0.02], [0.1, 0.2], [-0.04, 0.3], [-0.26, 0.28]]),
      limbOf([[0.0, 0.06], [0.05, -0.08], [-0.05, -0.2], [-0.02, -0.33]], [0.1, 0.065, 0.05, 0.055]),
      ballOf(0.0, -0.35, 0.078, 0.072),
      blobOf([[0.04, -0.34], [0.25, -0.29], [0.42, -0.25], [0.42, -0.1], [0.27, 0.0], [0.12, -0.06], [0.04, -0.2]]),
      limbOf([[0.04, -0.36], [0.46, -0.27]], [0.03, 0.016]),
      limbOf([[-0.14, 0.24], [-0.12, 0.42]], [0.025, 0.018]),
      limbOf([[-0.12, 0.43], [-0.02, 0.44]], [0.024, 0.02]),
    ],
    spine: [[-0.02, -0.31], [-0.05, -0.2], [0.03, -0.08], [-0.02, 0.03], [-0.18, 0.05], [-0.36, 0.16]],
    bead: 0.015,
    ribs: [0.5, 0.82, 0.15, 0.3],
    limbs: [[[-0.14, 0.16], [-0.1, 0.28], [-0.13, 0.42]], [[0.0, 0.05], [-0.14, 0.14], [0.0, 0.19], [-0.24, 0.21]]],
    farLimbs: [[[-0.04, 0.2], [0.0, 0.3], [-0.02, 0.42]]],
    skull: [ballOf(0.0, -0.355, 0.056, 0.05), limbOf([[0.04, -0.365], [0.45, -0.275]], [0.017, 0.007]), limbOf([[0.03, -0.32], [0.24, -0.265], [0.43, -0.25]], [0.008, 0.007, 0.006])],
    eye: [0.012, -0.365],
    finds: [[BELL, 0.25, -0.13, 0.17, 0.1]],
  },
  // A snake with a whole set of cups
  {
    wide: 1.46,
    far: [],
    flesh: [
      limbOf([[-0.64, 0.4], [-0.44, 0.3], [-0.2, 0.31], [0.12, 0.31], [0.44, 0.3], [0.61, 0.14], [0.46, -0.02], [0.14, -0.03], [-0.2, -0.03], [-0.5, -0.08], [-0.54, -0.28], [-0.36, -0.36], [-0.2, -0.34]], [0.012, 0.045, 0.08, 0.125, 0.12, 0.075, 0.12, 0.12, 0.115, 0.07, 0.055, 0.05, 0.05], 9),
      blobOf([[-0.26, -0.42], [-0.12, -0.43], [0.02, -0.37], [0.03, -0.31], [-0.1, -0.27], [-0.25, -0.28]]),
    ],
    spine: [[-0.62, 0.38], [-0.44, 0.29], [-0.2, 0.3], [0.12, 0.31], [0.44, 0.3], [0.61, 0.14], [0.46, -0.02], [0.14, -0.03], [-0.2, -0.03], [-0.5, -0.08], [-0.54, -0.28], [-0.36, -0.36], [-0.22, -0.35]],
    bead: 0.012,
    ribs: [0.12, 0.88, 0.058, 0.4, true],
    skull: [blobOf([[-0.23, -0.39], [-0.12, -0.41], [0.0, -0.36], [0.0, -0.335], [-0.12, -0.335], [-0.22, -0.34]]), limbOf([[-0.2, -0.315], [-0.1, -0.3], [0.0, -0.315]], [0.01, 0.009, 0.007])],
    extra: [[[0.03, -0.34], [0.09, -0.33], [0.13, -0.36]], [[0.09, -0.33], [0.13, -0.31]]],
    eye: [-0.09, -0.372],
    finds: [[CUP, 0.12, 0.31, 0.17, 0.1], [CUP, 0.42, 0.29, 0.17, -0.15], [CUP, 0.45, -0.02, 0.17, 0.2], [CUP, 0.14, -0.03, 0.17, -0.1], [CUP, -0.18, -0.03, 0.17, 0.15]],
  },
  // A goat with an alarm clock
  {
    wide: 1.22,
    ...GOAT,
    flesh: [...GOAT.flesh, limbOf([[0.24, -0.08], [0.34, -0.26]], [0.12, 0.07]), blobOf([[0.29, -0.36], [0.38, -0.39], [0.47, -0.33], [0.55, -0.22], [0.52, -0.17], [0.4, -0.18], [0.3, -0.24]]), limbOf([[0.31, -0.33], [0.2, -0.29]], [0.03, 0.014]), limbOf([[0.45, -0.17], [0.44, -0.09]], [0.026, 0.006]), limbOf([[-0.42, -0.1], [-0.49, -0.19], [-0.47, -0.25]], [0.04, 0.03, 0.014])],
    spine: [[0.36, -0.28], [0.28, -0.13], [0.14, -0.1], [-0.12, -0.12], [-0.36, -0.1], [-0.48, -0.2]],
    bead: 0.02,
    ribs: [0.24, 0.62, 0.23, 0.35],
    skull: [blobOf([[0.32, -0.33], [0.39, -0.36], [0.46, -0.31], [0.53, -0.225], [0.5, -0.21], [0.41, -0.235], [0.33, -0.27]]), limbOf([[0.36, -0.235], [0.44, -0.195], [0.51, -0.185]], [0.013, 0.011, 0.008]), limbOf([[0.38, -0.36], [0.33, -0.44], [0.24, -0.46]], [0.022, 0.016, 0.005])],
    eye: [0.42, -0.31],
    finds: [[CLOCK, -0.06, 0.03, 0.24, -0.12]],
  },
  // A goldfish who is just proud
  {
    wide: 1.12,
    far: [],
    flesh: [
      blobOf([[0.42, -0.06], [0.3, -0.2], [0.06, -0.24], [-0.16, -0.12], [-0.26, 0.0], [-0.14, 0.14], [0.08, 0.24], [0.3, 0.2], [0.41, 0.06]]),
      blobOf([[-0.2, 0.0], [-0.34, -0.22], [-0.5, -0.32], [-0.46, -0.12], [-0.38, 0.0], [-0.47, 0.14], [-0.5, 0.34], [-0.33, 0.22]]),
      blobOf([[0.18, -0.2], [0.02, -0.4], [-0.2, -0.36], [-0.14, -0.16], [0.02, -0.16]]),
      blobOf([[0.08, 0.2], [-0.06, 0.37], [-0.18, 0.32], [-0.08, 0.14]]),
    ],
    spine: [[0.2, -0.03], [0.02, -0.01], [-0.16, 0.0], [-0.3, 0.0]],
    bead: 0.017,
    ribs: [0.02, 0.86, 0.13, 0.5, true],
    skull: [blobOf([[0.4, -0.06], [0.31, -0.16], [0.18, -0.16], [0.17, -0.02], [0.2, 0.12], [0.31, 0.12], [0.395, 0.04]])],
    extra: [
      ...[[-0.44, -0.24], [-0.4, -0.14], [-0.4, 0.14], [-0.44, 0.26]].map((end): Dot[] => [[-0.31, 0], end as unknown as Dot]),
      ...[-0.12, -0.05, 0.02, 0.09].map((x): Dot[] => [[x, -0.19], [x - 0.05, -0.32]]),
    ],
    eye: [0.29, -0.05],
    shut: true,
    finds: [[MEDAL, 0.14, 0.13, 0.2, 0.1]],
  },
  // An ostrich with a bulb that burns
  {
    wide: 0.84,
    far: [limbOf([[-0.02, 0.1], [0.08, 0.24], [0.02, 0.42]], [0.05, 0.026, 0.014]), limbOf([[0.02, 0.44], [0.1, 0.445]], [0.018, 0.014])],
    flesh: [
      blobOf([[-0.34, 0.0], [-0.3, -0.12], [-0.12, -0.18], [0.1, -0.12], [0.16, 0.0], [0.06, 0.12], [-0.14, 0.14], [-0.3, 0.1]]),
      blobOf([[-0.26, -0.08], [-0.38, -0.14], [-0.4, 0.0], [-0.36, 0.1], [-0.24, 0.06]]),
      limbOf([[0.08, -0.02], [0.18, -0.12], [0.16, -0.26], [0.19, -0.38]], [0.07, 0.055, 0.055, 0.032], 8),
      blobOf([[0.14, -0.4], [0.2, -0.455], [0.27, -0.42], [0.36, -0.395], [0.26, -0.365], [0.17, -0.355]]),
      limbOf([[-0.12, 0.1], [-0.04, 0.24], [-0.1, 0.42]], [0.055, 0.028, 0.015]),
      limbOf([[-0.1, 0.44], [-0.01, 0.445]], [0.019, 0.015]),
    ],
    spine: [[0.19, -0.37], [0.16, -0.26], [0.17, -0.12], [0.06, -0.05], [-0.12, -0.09], [-0.32, -0.04]],
    bead: 0.013,
    ribs: [0.5, 0.86, 0.14, 0.3],
    limbs: [[[-0.14, 0.02], [-0.04, 0.23], [-0.1, 0.42]]],
    farLimbs: [[[-0.03, 0.02], [0.08, 0.23], [0.02, 0.42]]],
    skull: [ballOf(0.21, -0.405, 0.044, 0.036), limbOf([[0.24, -0.405], [0.34, -0.393]], [0.012, 0.005])],
    eye: [0.22, -0.412],
    finds: [[BULB, 0.165, -0.2, 0.15, 0.1]],
  },
  // A duck who has swallowed a duck
  {
    wide: 0.98,
    far: [],
    flesh: [
      blobOf([[-0.44, 0.0], [-0.3, 0.02], [-0.06, -0.06], [0.2, -0.04], [0.33, 0.1], [0.24, 0.29], [-0.02, 0.35], [-0.27, 0.28], [-0.4, 0.14]]),
      limbOf([[0.2, 0.04], [0.21, -0.12], [0.2, -0.24]], [0.1, 0.075, 0.08]),
      ballOf(0.21, -0.28, 0.115, 0.105),
      blobOf([[0.29, -0.31], [0.42, -0.28], [0.45, -0.24], [0.4, -0.215], [0.29, -0.22]]),
      limbOf([[-0.02, 0.32], [0.0, 0.42]], [0.025, 0.018]),
      limbOf([[0.0, 0.43], [0.1, 0.44]], [0.024, 0.02]),
    ],
    spine: [[0.17, -0.2], [0.18, -0.08], [0.1, 0.02], [-0.08, 0.03], [-0.26, 0.09], [-0.38, 0.06]],
    bead: 0.016,
    ribs: [0.36, 0.76, 0.2, 0.3],
    limbs: [[[-0.05, 0.18], [0.03, 0.28], [0.0, 0.41]]],
    skull: [ballOf(0.2, -0.29, 0.08, 0.072), limbOf([[0.27, -0.29], [0.42, -0.255]], [0.02, 0.012])],
    eye: [0.225, -0.3],
    finds: [[DUCK, -0.03, 0.17, 0.24, 0]],
  },
  // A cat with a ball of wool
  {
    wide: 0.94,
    far: [limbOf([[0.16, 0.08], [0.24, 0.26], [0.22, 0.42]], [0.05, 0.036, 0.03])],
    flesh: [
      limbOf([[-0.12, 0.26], [-0.06, 0.08], [0.06, -0.08]], [0.18, 0.16, 0.11], 8),
      limbOf([[0.1, 0.02], [0.15, 0.24], [0.13, 0.41]], [0.065, 0.04, 0.032]),
      limbOf([[0.13, 0.43], [0.2, 0.435]], [0.03, 0.025]),
      limbOf([[-0.14, 0.32], [0.02, 0.37], [-0.08, 0.43], [0.05, 0.435]], [0.12, 0.07, 0.03, 0.026]),
      limbOf([[-0.26, 0.38], [-0.38, 0.38], [-0.4, 0.2], [-0.33, 0.04], [-0.39, -0.08]], [0.04, 0.036, 0.034, 0.03, 0.022]),
      blobOf([[0.02, -0.3], [0.03, -0.44], [0.12, -0.36], [0.2, -0.36], [0.28, -0.44], [0.3, -0.3], [0.3, -0.2], [0.18, -0.12], [0.05, -0.17]]),
    ],
    spine: [[0.12, -0.18], [0.04, -0.08], [-0.05, 0.03], [-0.17, 0.18], [-0.24, 0.35], [-0.37, 0.37], [-0.4, 0.2], [-0.33, 0.04], [-0.385, -0.06]],
    bead: 0.016,
    ribs: [0.12, 0.36, 0.17, 0.35],
    limbs: [[[0.06, -0.02], [0.13, 0.12], [0.14, 0.26], [0.13, 0.41]], [[-0.2, 0.3], [0.03, 0.35], [-0.09, 0.42], [0.04, 0.435]]],
    farLimbs: [[[0.15, 0.04], [0.22, 0.16], [0.24, 0.28], [0.22, 0.41]]],
    skull: [blobOf([[0.06, -0.25], [0.09, -0.34], [0.18, -0.36], [0.27, -0.31], [0.275, -0.23], [0.2, -0.2], [0.1, -0.2]]), limbOf([[0.1, -0.175], [0.18, -0.16], [0.26, -0.185]], [0.011, 0.01, 0.008])],
    extra: [[[0.27, -0.24], [0.38, -0.26]], [[0.27, -0.22], [0.38, -0.21]]],
    eye: [0.205, -0.285],
    finds: [[WOOL, -0.04, 0.14, 0.22, 0]],
  },
  // An elephant with somebody who has moved in
  {
    wide: 1.5,
    ...ELEPHANT,
    flesh: [
      ...ELEPHANT.flesh,
      blobOf([[0.26, -0.28], [0.4, -0.4], [0.56, -0.34], [0.6, -0.18], [0.54, -0.04], [0.36, -0.02], [0.26, -0.12]]),
      limbOf([[0.54, -0.2], [0.63, -0.04], [0.62, 0.16], [0.56, 0.28], [0.66, 0.33]], [0.075, 0.058, 0.042, 0.034, 0.026], 8),
      limbOf([[-0.55, -0.12], [-0.62, 0.02], [-0.61, 0.14]], [0.022, 0.014, 0.018]),
    ],
    spine: [[0.36, -0.22], [0.24, -0.25], [0.0, -0.28], [-0.28, -0.25], [-0.5, -0.18], [-0.61, 0.0]],
    bead: 0.026,
    ribs: [0.14, 0.66, 0.34, 0.3],
    ears: [blobOf([[0.36, -0.36], [0.4, -0.22], [0.36, -0.06], [0.25, 0.02], [0.16, -0.1], [0.18, -0.28], [0.27, -0.38]])],
    skull: [blobOf([[0.38, -0.26], [0.44, -0.35], [0.53, -0.3], [0.56, -0.18], [0.5, -0.12], [0.4, -0.12]]), limbOf([[0.4, -0.09], [0.48, -0.06], [0.54, -0.08]], [0.018, 0.017, 0.012]), limbOf([[0.53, -0.13], [0.6, -0.03], [0.7, -0.04]], [0.018, 0.015, 0.006])],
    eye: [0.48, -0.23],
    finds: [[GUEST, -0.13, -0.02, 0.36, 0]],
  },
  // A pig with a cake
  {
    wide: 1.12,
    ...PIG,
    flesh: [...PIG.flesh, blobOf([[0.2, -0.2], [0.33, -0.27], [0.45, -0.18], [0.52, -0.1], [0.52, 0.02], [0.4, 0.06], [0.22, 0.04]]), blobOf([[0.28, -0.22], [0.27, -0.36], [0.4, -0.3], [0.4, -0.2]]), limbOf([[-0.48, -0.02], [-0.53, -0.08], [-0.49, -0.13], [-0.45, -0.09], [-0.5, -0.05]], [0.014, 0.013, 0.012, 0.011, 0.008])],
    spine: [[0.28, -0.1], [0.14, -0.13], [-0.08, -0.15], [-0.3, -0.1], [-0.47, -0.02]],
    bead: 0.021,
    ribs: [0.1, 0.62, 0.28, 0.3],
    skull: [blobOf([[0.25, -0.14], [0.34, -0.2], [0.42, -0.13], [0.5, -0.075], [0.49, -0.045], [0.38, -0.05], [0.27, -0.06]]), limbOf([[0.29, -0.03], [0.4, -0.005], [0.49, -0.015]], [0.015, 0.014, 0.01])],
    eye: [0.36, -0.13],
    finds: [[CAKE, -0.1, 0.05, 0.26, 0]],
  },
  // A tortoise who lives very well
  {
    wide: 1.24,
    far: [limbOf([[-0.18, 0.24], [-0.16, 0.38]], [0.05, 0.045]), limbOf([[0.24, 0.24], [0.28, 0.38]], [0.05, 0.045])],
    flesh: [
      (c) => {
        c.moveTo(-0.46, 0.24);
        c.bezierCurveTo(-0.46, -0.42, 0.34, -0.42, 0.34, 0.24);
        c.closePath();
      },
      limbOf([[-0.5, 0.25], [0.38, 0.25]], [0.034, 0.034]),
      limbOf([[-0.32, 0.26], [-0.32, 0.4]], [0.06, 0.055]),
      limbOf([[0.12, 0.26], [0.14, 0.4]], [0.06, 0.055]),
      limbOf([[0.3, 0.18], [0.42, 0.08], [0.46, -0.06]], [0.06, 0.05, 0.05]),
      blobOf([[0.4, -0.1], [0.44, -0.2], [0.55, -0.19], [0.59, -0.1], [0.52, -0.04], [0.42, -0.03]]),
      limbOf([[-0.48, 0.26], [-0.56, 0.32]], [0.026, 0.008]),
    ],
    spine: [[0.46, -0.08], [0.41, 0.08], [0.31, 0.08], [0.16, -0.16], [-0.06, -0.225], [-0.28, -0.16], [-0.42, 0.08], [-0.54, 0.3]],
    bead: 0.014,
    ribs: [0.28, 0.82, 0.07, 0],
    limbs: [[[0.18, 0.18], [0.1, 0.28], [0.14, 0.39]], [[-0.26, 0.18], [-0.35, 0.28], [-0.32, 0.39]]],
    farLimbs: [[[0.24, 0.24], [0.28, 0.38]], [[-0.18, 0.24], [-0.16, 0.38]]],
    skull: [blobOf([[0.42, -0.1], [0.45, -0.175], [0.54, -0.165], [0.57, -0.1], [0.5, -0.07]])],
    eye: [0.51, -0.125],
    finds: [[ROOM, -0.08, 0.09, 0.36, 0]],
  },
  // A giraffe who ate three apples too fast
  {
    wide: 0.84,
    ...GIRAFFE,
    flesh: [...GIRAFFE.flesh, limbOf([[0.1, 0.1], [0.16, -0.06], [0.2, -0.22], [0.23, -0.37]], [0.075, 0.06, 0.056, 0.036], 8), blobOf([[0.18, -0.4], [0.24, -0.45], [0.31, -0.41], [0.39, -0.35], [0.37, -0.315], [0.27, -0.33], [0.2, -0.35]]), limbOf([[0.2, -0.4], [0.12, -0.41]], [0.018, 0.008]), limbOf([[0.24, -0.43], [0.23, -0.475]], [0.009, 0.014]), limbOf([[-0.24, 0.08], [-0.29, 0.18], [-0.28, 0.28]], [0.018, 0.01, 0.015])],
    spine: [[0.235, -0.38], [0.2, -0.22], [0.16, -0.06], [0.09, 0.06], [-0.06, 0.07], [-0.2, 0.08], [-0.285, 0.18]],
    bead: 0.014,
    ribs: [0.52, 0.76, 0.11, 0.3],
    skull: [blobOf([[0.2, -0.39], [0.25, -0.43], [0.31, -0.395], [0.375, -0.345], [0.35, -0.335], [0.27, -0.355]]), limbOf([[0.26, -0.342], [0.31, -0.325], [0.36, -0.322]], [0.007, 0.006, 0.005])],
    eye: [0.275, -0.395],
    finds: [[APPLES, 0.185, -0.15, 0.15, 0.02]],
  },
];

/** Places at equal distances along a smooth line, with the direction there */
function stepsAlong(points: readonly Dot[], gap: number): [number, number, number][] {
  const line = sampleLimb(points, [0], 8);
  const result: [number, number, number][] = [];
  let left = 0;
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (; left < long; left += gap) result.push([mix(a[0], b[0], left / long), mix(a[1], b[1], left / long), Math.atan2(b[1] - a[1], b[0] - a[0])]);
    left -= long;
  }
  return result;
}

interface Tones {
  film: string;
  flesh: string;
  rim: string;
  bone: string;
  dim: string;
}

function drawPatient(pen: Pen, patient: Patient, { film, flesh, rim, bone, dim }: Tones, sturdy: number, found: boolean, colors: readonly [string, string][]) {
  const { spine, bead, ribs, limbs = [], farLimbs = [], extra = [] } = patient;
  pen.form(lerpColor(film, flesh, 0.55), patient.far, 0.01, lerpColor(film, rim, 0.6));
  pen.form(flesh, patient.flesh, 0.014, rim);
  const long = (color: string, list: readonly (readonly Dot[])[], thick: number) => {
    pen.stroke(color, thick, (c) => {
      for (const line of list) line.forEach((point, i) => (i ? c.lineTo(...point) : c.moveTo(...point)));
    });
    pen.form(color, (c) => {
      for (const line of list) line.forEach(([x, y], i) => {
        // Bones are thicker at both ends
        for (const s of [-1, 1]) if (i < line.length - 1 || s > 0) ballOf(x + s * thick * 0.42, y + (i % 2 ? 0 : s * thick * 0.25), thick * 0.74)(c);
      });
    }, 0);
  };
  long(dim, farLimbs, bead * 0.95 * sturdy);
  const beads = stepsAlong(spine, bead * 1.75);
  if (ribs) {
    const [from, to, reach, bow, both] = ribs;
    const some = beads.filter((_, i) => i >= from * beads.length && i <= to * beads.length && i % 2 === 0);
    pen.stroke(both ? bone : lerpColor(film, bone, 0.84), bead * 0.66 * sturdy, (c) => some.forEach(([x, y, turn], i) => {
      const t = some.length > 1 ? i / (some.length - 1) : 0;
      const size = reach * (0.72 + 0.4 * Math.sin(Math.PI * Math.min(1, t * 0.9 + 0.16)));
      for (const s of both ? [-1, 1] : [1]) {
        // Everybody looks to the right and the spine starts at the head, so the belly is on the left hand
        const down = turn - s * Math.PI * 0.5;
        const back = turn;
        const [mx, my] = [x + Math.cos(down) * size * 0.55 + Math.cos(back) * size * bow * 0.7, y + Math.sin(down) * size * 0.55 + Math.sin(back) * size * bow * 0.7];
        c.moveTo(x, y);
        c.quadraticCurveTo(mx, my, x + Math.cos(down) * size + Math.cos(back) * size * bow * (both ? 1 : -0.1), y + Math.sin(down) * size + Math.sin(back) * size * bow * (both ? 1 : -0.1));
      }
    }));
  }
  long(bone, limbs, bead * 1.15 * sturdy);
  if (extra.length) pen.stroke(bone, 0.011 * sturdy, (c) => {
    for (const line of extra) line.forEach((point, i) => (i ? c.lineTo(...point) : c.moveTo(...point)));
  });
  pen.form(bone, (c) => beads.forEach(([x, y, turn]) => ballOf(x, y, bead * 0.66, bead * (0.8 + 0.3 * sturdy), turn)(c)), 0);
  if (patient.ears) pen.form(lerpColor(flesh, rim, 0.3), patient.ears, 0.014, rim);
  pen.form(bone, patient.skull, 0.006, film);
  const [ex, ey] = patient.eye;
  if (patient.shut) pen.arc(film, 0.014, ex, ey - 0.012, 0.034, Math.PI * 1.12, Math.PI * 1.88);
  else {
    pen.disc(film, ex, ey, bead * 1.0);
    pen.disc(bone, ex + bead * 0.34, ey - bead * 0.34, bead * 0.36);
  }
  if (found) patient.finds.forEach(([draw, x, y, size, turn], i) => pen.at(x, y, size, (p) => draw(p, ...colors[i % colors.length]), turn, false, 0.035));
}

// scheme-mode: semantic — a dark film with pale bones in every palette, what was swallowed in all colours
export const animalXraySurprises: PatternGenerator = {
  name: 'animal-xray-surprises',
  displayName: 'Animal X-Ray Surprises',
  description:
    'X-ray pictures of animals who swallowed something: a slipper in the dog, a bicycle bell in the pelican, a whole set of cups in the snake and a clock that still rings in the goat. The goldfish has nothing at all and is just proud, and the vets hold everything to the light.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const animalSize = getParam(options, paramDefs, 'animalSize');
    const sturdy = getParam(options, paramDefs, 'bones');
    const findings = getParam(options, paramDefs, 'findings');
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

    const blue = near(look, 205, 0.42);
    const film = lerpColor(deep(look, blue, 0.72), ink, 0.1);
    const bone = lerpColor(pale, near(look, 200, 0.85), 0.14);
    const tones: Tones = { film, flesh: lerpColor(film, blue, 0.62), rim: lerpColor(film, light(look, blue, 0.35), 0.72), bone, dim: lerpColor(film, bone, 0.5) };
    const wall = lerpColor(bg, near(look, 185, night ? 0.3 : 0.78), night ? 0.42 : 0.34);
    const glow = night ? lerpColor(wall, light(look, near(look, 190, 0.7), 0.4), 0.42) : light(look, wall, 0.75);
    const metal = lerpColor(near(look, 210, night ? 0.6 : 0.4), wall, 0.2);

    const size = 0.36 * animalSize;
    const stepY = size * 1.36;
    const gap = size * 0.13;
    const WIDE = PATIENTS.map((patient) => patient.wide * size + gap);
    const vetWide = size * 0.98;
    // One round: all patients, and two vets between them
    const round = PATIENTS.length + 2;
    const total = WIDE.reduce((sum, one) => sum + one, 0) + vetWide * 2;
    const shift = Math.floor(scene[2] * round);
    const stride = [3, 5, 9, 11][Math.floor(scene[3] * 4)];
    const colorOf = (i: number): [string, string] => {
      const color = toned(look, nth(brights, i + shift), 0.62);
      return [color, distinct(color, [pale, near(look, 47, 0.84), ink], 120)];
    };

    pen.flat(wall, -w, -h, w * 2, h * 2);
    const [r0, r1] = [Math.floor(-h / stepY - scene[0]) - 1, Math.ceil(h / stepY - scene[0]) + 1];
    for (let row = r0; row <= r1; row++) {
      const top = (row + scene[0]) * stepY - size * 0.62;
      if (top > h || top + stepY < -h) continue;
      // The light box, the rail and the shelf where the vets stand
      pen.flat(glow, -w, top + size * 0.1, w * 2, size * 1.12);
      for (let x = Math.floor(-w / (size * 0.5)) - 1; x <= w / (size * 0.5) + 1; x++) pen.line(lerpColor(glow, wall, 0.55), 0.004, [x * size * 0.5, top + size * 0.1], [x * size * 0.5, top + size * 1.22]);
      pen.flat(metal, -w, top - size * 0.015, w * 2, size * 0.05);
      pen.flat(light(look, metal, 0.4), -w, top - size * 0.015, w * 2, size * 0.014);
      // Every row starts at another animal, so nobody hangs below their own picture
      const start = (scene[1] + row * 0.382) * total;
      const first = Math.floor((-w - start) / total) - 1;
      const last = Math.ceil((w - start) / total) + 1;
      for (let lap = first; lap <= last; lap++) {
        let x = start + lap * total;
        for (let k = 0; k < round; k++) {
          const slot = wrapIndex(k * stride + shift, round);
          const mine = slot < PATIENTS.length ? WIDE[slot] : vetWide;
          const middle = x + mine / 2;
          x += mine;
          if (Math.abs(middle) > w + mine) continue;
          const some = rolls(place(1, lap * round + k, row), 8);
          if (slot >= PATIENTS.length) {
            const second = slot > PATIENTS.length;
            const mirror = some[0] < 0.5;
            const [gown] = colorOf(row + lap + slot);
            const someone = lookFor(look, frac(some[1] * 0.6 + (second ? 0.4 : 0)), some[2], some[3]);
            const small = PATIENTS[second ? 6 : 4];
            pen.at(middle, top + size * 1.24, size * 1.14, (p) => drawPerson(p, {
              ...someone,
              top: light(look, gown, 0.72),
              mark: gown,
              cloth: 'coat',
              skirt: 0.2,
              wide: second ? 1.25 : 1,
              face: 1,
              neck: [-0.04, -0.76],
              hip: [-0.02, -0.46],
              tilt: second ? 0.12 : -0.22,
              mood: second ? 'smile' : 'oh',
              glasses: second ? near(look, 45, 0.62) : undefined,
              hands: second ? [[0.07, -0.55], [0.36, -0.6]] : [[0.12, -0.93], [0.41, -0.9]],
              wear: (g, neck) => {
                // Something to listen with
                g.curve(ink, 0.013, [[neck[0] - 0.05, neck[1] - 0.02], [neck[0] - 0.02, neck[1] + 0.14], [neck[0] + 0.07, neck[1] + 0.15], [neck[0] + 0.06, neck[1] - 0.01]]);
                g.ball(near(look, 47, 0.75), neck[0] + 0.03, neck[1] + 0.18, 0.022);
              },
              under: (g) => g.at(second ? 0.22 : 0.27, second ? -0.62 : -0.98, 0.27, (f) => {
                f.form(film, boxOf(-small.wide / 2, -0.5, small.wide, 1, 0.07), 0.012, tones.rim);
                drawPatient(f, small, tones, sturdy, some[4] < findings * 1.02, range(0, 2).map((i) => colorOf(slot + i + row)));
              }, second ? 0.08 : -0.06),
            }), 0, mirror, 0.006);
            continue;
          }
          const patient = PATIENTS[slot];
          const swing = (some[0] - 0.5) * 0.07;
          pen.at(middle, top, size, (p) => {
            const half = patient.wide / 2;
            p.flat(withAlpha(ink, night ? 0.35 : 0.16), -half + 0.025, 0.13, patient.wide, 1, 0.07);
            const sheet = boxOf(-half, 0.1, patient.wide, 1, 0.07);
            p.form(film, sheet, 0.012, tones.rim);
            // A notch and the mark of the side
            p.disc(glow, -half + 0.075, 0.17, 0.024);
            p.at(0, 0.6, 0.98, (f) => drawPatient(f, patient, tones, sturdy, patient.shut || some[4] < findings * 1.02, range(0, 2).map((i) => colorOf(slot * 2 + i * 3 + row))), 0, some[5] < 0.4);
            for (const s of [-1, 1]) {
              const x0 = s * half * 0.62;
              const [clip] = colorOf(slot + row + 1);
              p.poly(clip, [[x0 - 0.055, 0.17], [x0 + 0.055, 0.17], [x0 + 0.035, 0.05], [x0 - 0.035, 0.05]], 0.008);
              p.arc(ink, 0.014, x0, 0.02, 0.036, Math.PI * 0.75, Math.PI * 2.25);
            }
          }, swing);
        }
      }
    }
    ctx.restore();
  },
};
