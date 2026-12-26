import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'nestSize', label: 'Nest Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'treasure', label: 'Treasure', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'magpies', label: 'Magpies', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── Cut stones: 1 is the half height, seen from above with a flat table ─────────

const ring = (n: number, rx: number, ry: number, from = 0): Dot[] => range(0, n - 1).map((k) => [Math.cos(from + (k * TAU) / n) * rx, Math.sin(from + (k * TAU) / n) * ry]);
const CUTS: readonly (readonly Dot[])[] = [
  ring(10, 1, 1, 0.3),
  [[-0.52, -1], [0.52, -1], [0.78, -0.74], [0.78, 0.74], [0.52, 1], [-0.52, 1], [-0.78, 0.74], [-0.78, -0.74]],
  [[0, -1.12], [0.3, -0.6], [0.62, -0.08], [0.7, 0.4], [0.44, 0.84], [0, 1], [-0.44, 0.84], [-0.7, 0.4], [-0.62, -0.08], [-0.3, -0.6]],
  ring(6, 1, 1, Math.PI / 6),
  [[0, 1], [-0.72, 0.3], [-1, -0.28], [-0.78, -0.76], [-0.36, -0.82], [0, -0.5], [0.36, -0.82], [0.78, -0.76], [1, -0.28], [0.72, 0.3]],
  ring(12, 1.12, 0.8),
  [[-0.94, -0.72], [0, -0.94], [0.94, -0.72], [0.74, 0.16], [0, 1], [-0.74, 0.16]],
];
/** Every facet has one flat tone, by the way it looks to the light */
function drawStone(pen: Pen, color: string, cut: number, turn = 0) {
  const { look } = pen;
  const outline = nth(CUTS, cut);
  const table = outline.map(([x, y]): Dot => [x * 0.52, y * 0.52]);
  const tones = [deep(look, color, 0.42), deep(look, color, 0.16), light(look, color, 0.12), light(look, color, 0.5)];
  pen.poly(color, outline);
  outline.forEach((a, k) => {
    const next = (k + 1) % outline.length;
    const b = outline[next];
    const face = -Math.cos(Math.atan2(a[1] + b[1], a[0] + b[0]) + turn - Math.PI * 0.27);
    const tone = Math.round(clamp((face + 1) / 2 + (k % 2 ? 0.12 : -0.08)) * 3);
    pen.facet(tones[tone], a, b, table[next], table[k]);
  });
  pen.facet(light(look, color, 0.2), ...table);
  const half = Math.ceil(table.length / 2);
  pen.facet(light(look, color, 0.72), ...table.slice(half - 1, half + 2), [table[half][0] * 0.1, table[half][1] * 0.1]);
}
/** A stone from the side, as in a ring or a drop */
function drawBrilliant(pen: Pen, color: string) {
  const { look } = pen;
  const [a, b, c, d, e]: Dot[] = [[-1, -0.3], [-0.6, -0.8], [0.6, -0.8], [1, -0.3], [0, 0.95]];
  pen.poly(color, [a, b, c, d, e]);
  pen.facet(light(look, color, 0.6), a, b, [-0.4, -0.3]);
  pen.facet(light(look, color, 0.35), b, [0, -0.8], [-0.4, -0.3]);
  pen.facet(light(look, color, 0.75), [0, -0.8], [0.4, -0.3], [-0.4, -0.3]);
  pen.facet(deep(look, color, 0.12), c, d, [0.4, -0.3]);
  pen.facet(light(look, color, 0.25), a, [-0.4, -0.3], e);
  pen.facet(deep(look, color, 0.2), [0.4, -0.3], d, e);
}
function drawSpark(pen: Pen, x: number, y: number, r: number) {
  pen.form(pen.look.pale, (c) => {
    for (let k = 0; k < 8; k++) c.lineTo(...polar(k % 2 ? r * 0.26 : r, (k * TAU) / 8, x, y));
    c.closePath();
  }, 0);
}

// ── What else shines: about 1 around the middle ─────────

interface Shine {
  gold: string;
  silver: string;
  gems: string[];
}
type Thing = (pen: Pen, shine: Shine, own: number) => void;
const drawSpoon: Thing = (pen, { silver }) => {
  pen.limb(silver, [[0, 1.05], [0, 0.4], [0, -0.35]], [0.17, 0.09, 0.08]);
  pen.ball(silver, 0, -0.68, 0.33, 0.44);
  pen.disc(deep(pen.look, silver, 0.22), 0.02, -0.68, 0.22, 0.32);
  pen.disc(pen.look.pale, -0.08, -0.8, 0.06, 0.13, 0.3);
};
const drawCrown: Thing = (pen, { gold, gems }, own) => {
  const { look } = pen;
  pen.poly(gold, [[-0.8, 0.55], [-0.95, -0.4], [-0.45, 0.02], [0, -0.7], [0.45, 0.02], [0.95, -0.4], [0.8, 0.55]]);
  pen.flat(deep(look, gold, 0.25), -0.8, 0.28, 1.6, 0.27);
  for (const [x, y] of [[-0.95, -0.46], [0, -0.78], [0.95, -0.46]]) pen.ball(look.pale, x, y, 0.14);
  for (const k of [-1, 0, 1]) pen.ball(nth(gems, k + 1 + Math.floor(own * 9)), k * 0.46, 0.4, 0.12, 0.12, 0, 0.04);
};
const drawRing: Thing = (pen, { gold, gems }, own) => {
  pen.form(gold, (c) => {
    c.arc(0, 0.4, 0.62, 0, TAU);
    c.arc(0, 0.4, 0.42, 0, TAU, true);
  });
  pen.arc(light(pen.look, gold, 0.6), 0.06, 0, 0.4, 0.53, 2.4, 3.8);
  pen.at(0, -0.52, 0.5, (p) => drawBrilliant(p, pick(gems, own)), 0, false, 0.07);
};
/** The bell of a bicycle */
const drawBell: Thing = (pen, { silver, gems }) => {
  const { look } = pen;
  pen.box(look.ink, -0.24, 0.4, 0.48, 0.34, 0.08, 0);
  pen.form(silver, (c) => {
    c.arc(0, 0.42, 0.86, Math.PI, 0);
    c.closePath();
  });
  pen.arc(look.pale, 0.09, 0, 0.42, 0.64, Math.PI * 1.12, Math.PI * 1.45);
  pen.ball(gems[0], 0, -0.46, 0.13);
  pen.limb(deep(look, silver, 0.4), [[0.5, 0.52], [0.96, 0.3]], [0.07, 0.07]);
  pen.ball(gems[0], 1.02, 0.26, 0.13);
};
const drawTooth: Thing = (pen, { gold }) => {
  pen.blob(gold, [[-0.62, -0.5], [-0.3, -0.72], [0, -0.58], [0.3, -0.72], [0.62, -0.5], [0.58, 0], [0.44, 0.75], [0.24, 0.8], [0.02, 0.22], [-0.2, 0.8], [-0.42, 0.75], [-0.58, 0]]);
  pen.disc(pen.look.pale, -0.32, -0.34, 0.1, 0.2, 0.3);
};
const drawKey: Thing = (pen, { gold }) => {
  pen.form(gold, [(c) => {
    c.arc(0, -0.6, 0.4, 0, TAU);
    c.arc(0, -0.6, 0.2, 0, TAU, true);
  }, boxOf(-0.09, -0.22, 0.18, 1.25, 0.04), boxOf(0.05, 0.6, 0.34, 0.15), boxOf(0.05, 0.86, 0.26, 0.15)]);
};
const drawWatch: Thing = (pen, { gold }) => {
  const { look } = pen;
  pen.arc(gold, 0.09, 0, -0.86, 0.16);
  pen.ball(gold, 0, 0, 0.74);
  pen.disc(look.pale, 0, 0, 0.55);
  for (const k of range(0, 11)) pen.disc(look.ink, ...polar(0.44, (k * TAU) / 12), 0.034);
  pen.line(look.ink, 0.07, [0.2, -0.26], [0, 0], [-0.26, -0.12]);
};
const THINGS: readonly Thing[] = [drawCrown, drawSpoon, drawRing, drawTooth, drawBell, drawKey, drawWatch, drawRing, drawSpoon];

function drawPearls(pen: Pen, points: readonly Dot[], r: number, color = pen.look.pale) {
  const line = sampleLimb(points, points.map(() => 1), 14);
  let last: Dot = [99, 99];
  for (const [x, y] of line) {
    if (Math.hypot(x - last[0], y - last[1]) < r * 1.95) continue;
    pen.ball(color, x, y, r, r, 0, r * 0.35);
    last = [x, y];
  }
}

// ── Magpies: 1 high, stand on y = 0 and look to the right ─────────

interface Plumage {
  coal: string;
  white: string;
  blue: string;
  green: string;
  beak: string;
  /** The line around a bird, light on a dark ground */
  edge: string;
}
interface Magpie {
  /** Turn of the whole bird, of the tail and of the head */
  lean?: number;
  tail?: number;
  head?: number;
  open?: boolean;
  eye?: 'open' | 'shut' | 'proud' | 'wide';
  /** Where the tip of the wing goes */
  wing?: Dot;
  /** On the head, in the plane of the head: its middle is 0, its radius 1 */
  hat?: (pen: Pen) => void;
  /** In front of the breast */
  wear?: (pen: Pen) => void;
  hold?: (pen: Pen) => void;
}
function drawMagpie(pen: Pen, { coal, white, blue, green, beak, edge }: Plumage, { lean = 0, tail = 0, head = 0, open, eye = 'open', wing, hat, wear, hold }: Magpie) {
  const { look } = pen;
  for (const [a, b] of [[-0.02, -0.06], [0.1, 0.08]]) {
    pen.limb(look.ink, [[a, -0.3], [b, -0.03]], [0.03, 0.02], 0);
    for (const k of [-0.06, 0.01, 0.08]) pen.line(look.ink, 0.024, [b, -0.03], [b + k, 0]);
  }
  pen.at(0, -0.3, 1, (b) => {
    const [tx, ty] = polar(0.92, Math.PI - 0.42 - tail, -0.16, -0.1);
    const middle = between([-0.16, -0.1], [tx, ty], 0.5);
    const tailShape = limbOf([[-0.12, -0.1], middle, [tx, ty]], [0.07, 0.075, 0.095], 6);
    const trunk = blobOf([[0.36, -0.4], [0.33, -0.14], [0.14, 0.05], [-0.1, 0.06], [-0.27, -0.06], [-0.2, -0.24], [0.0, -0.42], [0.2, -0.52]]);
    const [hx, hy] = [0.3, -0.52];
    b.form(coal, [tailShape, trunk, ballOf(hx, hy, 0.18, 0.165)], 0.05, edge);
    b.limb(green, [[-0.26, -0.06], middle, between(middle, [tx, ty], 0.85)], [0.02, 0.034, 0.04], 0);
    b.limb(blue, [between([-0.16, -0.12], middle, 0.4), between(middle, [tx, ty], 0.2), between(middle, [tx, ty], 0.95)].map(([x, y]): Dot => [x + 0.012, y - 0.045]), [0.01, 0.018, 0.022], 0);
    b.blob(white, [[0.29, -0.2], [0.18, -0.02], [-0.02, 0.04], [-0.16, 0.0], [-0.04, -0.14], [0.14, -0.24]], 0);
    if (!wing) {
      b.blob(coal, [[0.17, -0.4], [0.2, -0.24], [0.02, -0.12], [-0.34, 0.0], [-0.2, -0.2], [0, -0.38]], 0.02);
      b.blob(blue, [[0.08, -0.22], [-0.06, -0.1], [-0.32, -0.01], [-0.2, -0.16]], 0);
      b.blob(white, [[0.16, -0.38], [0.14, -0.27], [-0.02, -0.22], [-0.1, -0.26], [0.02, -0.38]], 0);
    }
    wear?.(b);
    b.at(hx, hy, 0.175, (f) => {
      if (open) {
        f.poly(beak, [[0.75, -0.3], [1.95, -0.52], [0.9, 0.1]], 0.08);
        f.poly(beak, [[0.8, 0.1], [1.7, 0.42], [0.6, 0.5]], 0.08);
      } else f.blob(beak, [[0.75, -0.34], [1.5, -0.24], [2.0, 0.14], [1.3, 0.26], [0.7, 0.38]], 0.08);
      f.disc(coal, 0.2, 0, 0.8, 0.82);
      if (eye === 'shut') f.arc(white, 0.13, 0.34, -0.22, 0.25, 0.25, Math.PI - 0.25);
      else {
        f.disc(white, 0.34, -0.18, eye === 'wide' ? 0.38 : 0.3);
        f.disc(look.ink, 0.44, -0.16, eye === 'wide' ? 0.15 : 0.17);
        if (eye === 'proud') f.form(blue, (c) => {
          c.arc(0.34, -0.18, 0.36, Math.PI * 0.95, Math.PI * 1.98);
          c.closePath();
        }, 0);
      }
      hat?.(f);
    }, head);
    if (wing) {
      const [wx, wy] = [wing[0], wing[1] + 0.3];
      const from: Dot = [0.06, -0.28];
      const bend: Dot = [mix(from[0], wx, 0.5) - (wy - from[1]) * 0.16, mix(from[1], wy, 0.5) + (wx - from[0]) * 0.22];
      const way = Math.atan2(wy - bend[1], wx - bend[0]);
      const fingers = [-0.5, -0.1, 0.34].map((k) => limbOf([bend, polar(0.02, way, wx, wy), polar(0.1, way + k, wx, wy)], [0.05, 0.045, 0.022], 4));
      b.form(coal, [limbOf([from, bend, [wx, wy]], [0.1, 0.085, 0.05], 5), ...fingers], 0.035, edge);
      b.limb(white, [from, between(from, bend, 0.75)], [0.062, 0.03], 0);
      b.limb(blue, [bend, [wx, wy]], [0.026, 0.018], 0);
    }
    hold?.(b);
  }, lean, false, 0.03);
}
/** On the way home, the middle of the body at 0 */
function drawFlying(pen: Pen, { coal, white, blue, green, beak, edge }: Plumage, load: (pen: Pen) => void) {
  const { look } = pen;
  const wingOf = (s: number): Dot[] => [[0.16, s * 0.05], [0.24, s * 0.4], [0.06, s * 0.86], [-0.16, s * 0.94], [-0.24, s * 0.6], [-0.2, s * 0.1]];
  const [high, low] = [wingOf(-1), wingOf(0.72)];
  const tail = limbOf([[-0.2, 0], [-0.6, 0.03], [-1.06, 0.0]], [0.07, 0.08, 0.11], 6);
  pen.form(coal, [blobOf(low), tail, ballOf(0, 0, 0.36, 0.17), ballOf(0.36, -0.06, 0.17), blobOf(high)], 0.05, edge);
  for (const [s, sign] of [[1, -1], [0.72, 1]]) for (const k of [0, 1, 2, 3]) pen.limb(white, [[-0.14 + k * 0.09, sign * s * (0.5 + k * 0.02)], [-0.17 + k * 0.085, sign * s * (0.84 - k * 0.03)]], [0.022, 0.034], 0);
  for (const s of [-1, 0.72]) pen.limb(blue, [[-0.14, s * 0.2], [0.04, s * 0.32], [0.16, s * 0.3]], [0.03, 0.05, 0.03], 0);
  pen.limb(green, [[-0.3, 0], [-0.6, 0.03], [-1, 0]], [0.02, 0.036, 0.05], 0);
  pen.disc(white, 0.02, 0.06, 0.24, 0.09, -0.1);
  load(pen);
  pen.blob(beak, [[0.48, -0.12], [0.62, -0.09], [0.72, -0.02], [0.6, 0.0], [0.47, 0.0]], 0.02);
  pen.disc(white, 0.41, -0.09, 0.05);
  pen.disc(look.ink, 0.425, -0.085, 0.028);
}

// ── Nests: half a width is 1, they stand on y = 0, the rim is at -0.55 ─────────

function drawTwigs(pen: Pen, woods: readonly string[], seed: readonly number[]) {
  const bowl = blobOf([[-1.02, -0.52], [-0.6, -0.42], [0, -0.38], [0.6, -0.42], [1.02, -0.52], [0.9, -0.14], [0.5, 0.08], [0, 0.12], [-0.5, 0.08], [-0.9, -0.14]]);
  pen.form(woods[0], bowl);
  const lines = pen.pixel < 40 ? 7 : 13;
  for (let k = 0; k < lines; k++) {
    const own = frac(seed[k % seed.length] * (3.7 + k));
    const t = k / (lines - 1);
    const y = -0.44 + t * 0.48;
    const wide = 1.04 - t * t * 0.52;
    const tilt = (own - 0.5) * 0.2;
    pen.limb(woods[1 + (k % (woods.length - 1))], [[-wide - own * 0.14, y - 0.06 + tilt], [-wide * 0.4, y + 0.09], [wide * 0.4, y + 0.09], [wide + (1 - own) * 0.14, y - 0.06 - tilt]], [0.022, 0.04, 0.04, 0.022], 0.018);
  }
  for (let k = 0; k < 6; k++) {
    const own = seed[(k + 3) % seed.length];
    const x = -0.85 + k * 0.34;
    pen.limb(woods[1 + ((k + 1) % (woods.length - 1))], [[x - 0.2, -0.3 + own * 0.1], [x + 0.26, -0.5 + own * 0.42]], [0.03, 0.02], 0.018);
  }
}

type Act = 'quarrel' | 'polish' | 'market' | 'window' | 'crown' | 'home' | 'loupe' | 'bell' | 'mirror' | 'scales';

// scheme-mode: semantic — dusky sky, brown twigs, black and white birds, stones in all strong colours
export const magpieJewelNests: PatternGenerator = {
  name: 'magpie-jewel-nests',
  displayName: 'Magpie Jewel Nests',
  description:
    'Magpies collect everything that shines. Their nests are full of cut stones, rings, spoons, a crown, a bicycle bell and one false tooth of gold, while two of them quarrel, one polishes, one sells and a very elegant lady looks out of her window.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const nestSize = getParam(options, paramDefs, 'nestSize');
    const treasure = getParam(options, paramDefs, 'treasure');
    const magpies = getParam(options, paramDefs, 'magpies');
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

    const sky = lerpColor(lerpColor(near(look, 165, level(0.7, 0.3)), near(look, 215, level(0.72, 0.28)), 0.4), bg, single ? 0.4 : level(0.12, 0.1));
    const leaf = near(look, 150, level(0.46, 0.4));
    const farLeaf = lerpColor(sky, leaf, 0.28);
    const bark = near(look, 25, level(0.34, 0.24));
    const wood = lerpColor(near(look, 45, 0.62), near(look, 20, 0.5), 0.45);
    const woods = [deep(look, wood, 0.55), wood, light(look, wood, 0.3), deep(look, wood, 0.25)];
    const shift = Math.floor(scene[2] * 30);
    const gems = single ? [near(look, 0, 0.62), near(look, 0, 0.8), near(look, 0, 0.45)] : brights.map((color) => toned(look, color, 0.5));
    const shine: Shine = { gold: near(look, 45, 0.74), silver: light(look, near(look, 215, 0.72), 0.3), gems };
    const coal = lerpColor(near(look, 235, 0.12), ink, 0.45);
    const plumage: Plumage = { coal, white: pale, blue: near(look, 215, 0.46), green: near(look, 165, 0.5), beak: lerpColor(near(look, 235, 0.3), ink, 0.2), edge: night ? light(look, sky, 0.75) : deep(look, coal, 0.6) };
    const { gold, silver } = shine;
    const gemOf = (i: number) => nth(gems, i);

    pen.flat(sky, -w - 0.1, -h - 0.1, w * 2 + 0.2, h * 2 + 0.2);
    const [stepX, stepY] = [0.9, 0.59];
    const size = 0.225 * nestSize;
    const [r0, r1] = [Math.floor(-h / stepY - scene[0]) - 1, Math.ceil(h / stepY - scene[0]) + 1];
    const ACTS: readonly Act[] = ['quarrel', 'window', 'polish', 'crown', 'market', 'home', 'loupe', 'mirror', 'bell', 'scales'];

    // Leaves far away
    for (let i = Math.floor(-w / 0.2) - 1; i <= w / 0.2 + 1; i++) for (let j = Math.floor(-h / 0.2) - 1; j <= h / 0.2 + 1; j++) {
      const own = rolls(place(1, i, j), 4);
      if (own[3] < 0.35) continue;
      const [x, y] = [(i + own[0]) * 0.2, (j + own[1]) * 0.2];
      pen.at(x, y, 0.06 + own[2] * 0.04, (p) => p.form(farLeaf, (c) => {
        c.moveTo(-1, 0);
        c.quadraticCurveTo(0, -0.7, 1, 0);
        c.quadraticCurveTo(0, 0.7, -1, 0);
      }, 0), own[3] * 9);
    }

    for (let row = r0; row <= r1; row++) {
      const base = (row + scene[0]) * stepY;
      if (base - 0.7 > h || base + 0.35 < -h) continue;
      const bough = (x: number) => base + 0.022 * Math.sin(x * 2.6 + row * 2.4 + scene[1] * 6) + 0.008 * Math.sin(x * 8 + row);
      const thick = (x: number) => 0.021 + 0.005 * Math.sin(x * 5 + row * 3);
      const offset = scene[3] + wrapIndex(row, 2) * 0.5 + wrapIndex(row * 3, 5) * 0.04;

      // Glass drops on threads below the bough
      for (let i = Math.floor(-w / 0.153) - 2; i <= w / 0.153 + 2; i++) {
        const own = rolls(place(2, i, row), 4);
        const x = (i + own[0] * 0.5 + offset * 0.5) * 0.153;
        // Only where the row below has no nest
        const next = scene[3] + wrapIndex(row + 1, 2) * 0.5 + wrapIndex((row + 1) * 3, 5) * 0.04;
        if (Math.abs(frac(x / stepX - next + 0.5) - 0.5) < 0.24 || own[1] > treasure) continue;
        const long = 0.07 + own[2] * 0.13;
        const y = bough(x);
        pen.line(light(look, bark, 0.4), 0.003, [x, y], [x, y + long]);
        pen.ball(gold, x, y + long, 0.007, 0.007, 0, 0.003);
        const big = 0.034 + own[3] * 0.014;
        pen.at(x, y + long + big * 1.15, big, (p) => (own[2] > 0.6 ? drawStone(p, gemOf(i + shift), 0) : drawStone(p, gemOf(i + shift), 2)), 0, false, 0.08);
      }

      // The bough with its leaves
      const xs = range(Math.floor(-w / 0.04) - 2, Math.ceil(w / 0.04) + 2).map((k) => k * 0.04);
      for (let i = Math.floor(-w / 0.115) - 2; i <= w / 0.115 + 2; i++) {
        const own = rolls(place(3, i, row), 4);
        const x = (i + own[0]) * 0.115;
        const up = own[1] < 0.55 ? -1 : 1;
        const y = bough(x) + up * 0.012;
        const way = up * (0.6 + own[2] * 0.7);
        const [ex, ey] = polar(0.06, way, x, y);
        pen.limb(bark, [[x, y], [ex, ey]], [0.007, 0.004]);
        for (const [turn, far] of [[-0.8, 0.035], [0.7, 0.045], [0, 0.06]]) {
          const [lx, ly] = polar(far, way, x, y);
          pen.at(lx, ly, 0.052, (p) => {
            p.form(own[3] < 0.5 ? leaf : light(look, leaf, 0.22), (c) => {
              c.moveTo(0, 0);
              c.quadraticCurveTo(0.5, -0.42, 1, 0);
              c.quadraticCurveTo(0.5, 0.42, 0, 0);
            });
            p.line(deep(look, leaf, 0.3), 0.05, [0.1, 0], [0.75, 0]);
          }, way + turn, false, 0.07);
        }
      }
      pen.form(bark, (c) => {
        xs.forEach((x, k) => (k ? c.lineTo(x, bough(x) - thick(x)) : c.moveTo(x, bough(x) - thick(x))));
        for (const x of [...xs].reverse()) c.lineTo(x, bough(x) + thick(x + 1.7));
        c.closePath();
      });
      pen.stroke(light(look, bark, 0.2), 0.004, (c) => xs.forEach((x, k) => (k % 5 < 3 ? (k % 5 ? c.lineTo(x, bough(x) - 0.006) : c.moveTo(x, bough(x) - 0.006)) : undefined)));

      for (let q = Math.floor(-w / stepX - offset) - 1; q <= w / stepX - offset + 1; q++) {
        const own = rolls(place(4, q, row), 12);
        const x = (q + offset + (own[0] - 0.5) * 0.06) * stepX;
        if (Math.abs(x) > w + 0.62) continue;
        const act = nth(ACTS, q * 3 + row * 4 + shift);
        const flip = wrapIndex(row + shift, 2) === 1;
        const y = bough(x);
        const more = own[2] < magpies;
        const [gemA, gemB, gemC] = [gemOf(q + shift), gemOf(q + 2 + shift), gemOf(q + row + 4 + shift)];

        pen.at(x, y - 0.012, size, (n) => {
          const bird = (bx: number, by: number, pose: Magpie, left = false, big = 1) => n.at(bx, by, big, (p) => drawMagpie(p, plumage, pose), 0, left);
          const stone = (sx: number, sy: number, r: number, color: string, cut: number, turn = 0) => n.at(sx, sy, r, (p) => drawStone(p, color, cut, turn), turn, false, 0.07);
          /** Stones and things, higher in the middle */
          const heap = (tall: number) => {
            const SLOTS: readonly (readonly [number, number, number])[] = [[-0.3, -0.9, 1], [0.34, -0.92, 1], [0.02, -1.04, 0], [-0.68, -0.66, 0], [0.7, -0.66, 0], [-0.4, -0.62, 2], [0.42, -0.6, 2], [0.0, -0.66, 2], [-0.74, -0.46, 2], [0.76, -0.46, 2], [0.2, -0.42, 2], [-0.2, -0.42, 2]];
            SLOTS.forEach(([sx, sy, kind], k) => {
              const roll = rolls(place(5, q, row, k), 5);
              const up = -0.4 + (sy + 0.4) * tall;
              if (k > 6 ? false : roll[0] > treasure) return;
              const turn = (roll[1] - 0.5) * 0.9;
              if (kind === 1 || (kind === 0 && roll[2] < 0.5)) n.at(sx, up, 0.25, (p) => nth(THINGS, q * 4 + row * 2 + k * 5 + shift)(p, shine, roll[3]), turn, false, 0.07);
              else stone(sx, up, 0.2 + roll[4] * 0.06, gemOf(k + q + Math.floor(roll[3] * 3)), Math.floor(roll[2] * 70), turn);
            });
          };
          const sparks = (list: readonly (readonly [number, number, number])[]) => list.forEach(([sx, sy, r]) => drawSpark(n, sx, sy, r));

          if (act === 'window') {
            // A round house of twigs with a proper window
            for (let k = 0; k < 22; k++) {
              const a = (k / 22) * TAU + own[3];
              n.limb(woods[1 + (k % 3)], [polar(0.8, a, 0, -0.74), polar(1.02 + (k % 3) * 0.07, a + 0.3, 0, -0.74)], [0.04, 0.02], 0.018);
            }
            n.ball(woods[0], 0, -0.74, 0.92, 0.84);
            for (let k = 0; k < 36; k++) {
              const a = (k / 36) * TAU * 5 + own[4];
              const r = 0.62 + (k % 5) * 0.062;
              n.limb(woods[1 + (k % 3)], range(0, 3).map((j) => polar(r, a + j * 0.3, 0, -0.74)).map(([px, py]): Dot => [px, -0.74 + (py + 0.74) * 0.92]), [0.02, 0.036, 0.036, 0.02], 0.016);
            }
            const hole = ballOf(0, -0.76, 0.56, 0.54);
            n.form(light(look, gold, 0.35), hole);
            n.clip(hole, () => {
              n.flat(light(look, gold, 0.6), -0.6, -1.3, 1.2, 0.3);
              n.at(-0.14, -0.14, 0.86, (p) => drawMagpie(p, plumage, {
                eye: 'proud', wing: [0.5, -0.56], head: -0.12,
                wear: (f) => {
                  drawPearls(f, [[0.12, -0.36], [0.2, -0.27], [0.32, -0.27], [0.4, -0.36]], 0.032);
                  drawPearls(f, [[0.08, -0.32], [0.18, -0.17], [0.32, -0.17], [0.42, -0.31]], 0.032);
                },
                hat: (f) => {
                  f.ball(gemA, -0.1, -0.78, 1.25, 0.24, -0.12);
                  f.form(gemA, (c) => {
                    c.ellipse(-0.14, -0.82, 0.7, 0.56, -0.12, Math.PI, 0);
                    c.closePath();
                  });
                  f.limb(gemB, [[-0.5, -1.0], [-1.0, -1.5], [-1.6, -1.2]], [0.1, 0.22, 0.05]);
                },
                hold: (f) => {
                  f.line(gold, 0.03, [0.55, -0.24], [0.52, -0.44]);
                  for (const k of [0.42, 0.58]) f.arc(gold, 0.03, k, -0.54, 0.075);
                },
              }));
            });
            n.stroke(gold, 0.07, hole);
            // Curtains and a sill with stones
            for (const s of [-1, 1]) n.blob(gemC, [[s * 0.02, -1.31], [s * 0.34, -1.24], [s * 0.58, -0.86], [s * 0.53, -0.62], [s * 0.47, -0.88], [s * 0.26, -1.18]]);
            n.box(wood, -0.72, -0.28, 1.44, 0.12, 0.04);
            for (const k of [-2, -1, 0, 1, 2]) stone(k * 0.27, -0.12 + Math.abs(k) * -0.02, 0.11, gemOf(k + q + 9), k + 9);
            sparks([[0.92, -1.36, 0.14], [-0.98, -1.2, 0.1]]);
            if (more) bird(1.55, 0, { head: -0.35, open: true, eye: 'wide', wing: [0.42, -0.62], hold: (f) => f.at(0.52, -0.42, 0.13, (g) => drawStone(g, gemB, 4), 0, false, 0.09) }, true, 0.92);
            return;
          }

          if (act === 'market') {
            for (const s of [-1, 1]) n.limb(bark, [[s * 0.98, 0], [s * 0.98, -1.86]], [0.045, 0.04]);
          }
          // The back of the nest
          n.ball(woods[0], 0, -0.5, 1, 0.2);

          if (act === 'quarrel') {
            heap(0.62);
            bird(-0.98, -0.42, { lean: 0.12, tail: -0.1, head: 0.1, eye: 'wide', open: false });
            if (more) bird(0.98, -0.42, { lean: 0.12, tail: -0.1, head: 0.1, eye: 'wide' }, true);
            drawPearls(n, [[-0.38, -1.24], [-0.16, -1.32], [0.08, -1.2], [0.24, -1.3], [0.38, -1.24]], 0.056);
            n.at(0.02, -1.12, 0.13, (p) => drawStone(p, gemA, 2), 0, false, 0.08);
            for (const [a, b] of [[-0.2, -1.5], [0, -1.62], [0.2, -1.5]]) n.line(pale, 0.035, [a, b], [a * 1.6, b - 0.16]);
          } else if (act === 'polish') {
            heap(0.55);
            stone(0.44, -0.96, 0.42, gemA, 0);
            bird(-0.42, -0.5, { lean: 0.08, eye: 'shut', wing: [0.56, -0.62], hold: (f) => f.blob(gemB, [[0.44, -0.44], [0.6, -0.46], [0.7, -0.32], [0.62, -0.18], [0.5, -0.24], [0.42, -0.2]]) });
            sparks([[0.92, -1.4, 0.18], [0.6, -1.62, 0.1], [1.1, -1.06, 0.1]]);
            if (more) bird(1.62, 0, { head: -0.2, eye: 'proud', wear: (f) => f.poly(gemC, [[0.22, -0.34], [0.42, -0.34], [0.36, -0.2], [0.26, -0.2]]) }, true, 0.86);
          } else if (act === 'crown') {
            heap(1);
            bird(0.0, -0.98, { eye: 'proud', head: -0.1, tail: -0.25, wing: [0.5, -0.66], hat: (f) => f.at(0.02, -1.18, 0.72, (g) => drawCrown(g, shine, own[5]), -0.1, false, 0.09), hold: (f) => f.at(0.6, -0.34, 0.28, (g) => drawSpoon(g, shine, 0), 0.05, false, 0.08) });
            if (more) bird(1.68, 0, { lean: 0.42, head: 0.3, eye: 'wide', tail: 0.4 }, true, 0.88);
          } else if (act === 'market') {
            heap(0.7);
            bird(-0.3, -0.36, { open: true, wing: [0.5, -0.7], eye: 'open', wear: (f) => f.box(gemB, -0.02, -0.12, 0.26, 0.2, 0.04), hold: (f) => f.at(0.6, -0.5, 0.13, (g) => drawRing(g, shine, own[6]), 0, false, 0.09) });
          } else if (act === 'home') {
            heap(0.55);
            // Hungry for anything that shines
            for (const [cx, s] of [[-0.42, 0.52], [0.1, 0.58], [0.56, 0.5]]) bird(cx - 0.14, -0.42, { head: -0.6, open: true, eye: 'wide', tail: -0.9 }, false, s);
          } else if (act === 'loupe') {
            heap(0.5);
            n.at(0.42, -1.02, 0.36, (p) => drawTooth(p, shine, 0), 0.12, false, 0.06);
            sparks([[0.86, -1.4, 0.16], [0.7, -0.84, 0.09]]);
            bird(-0.6, -0.44, { lean: 0.14, wing: [0.5, -0.6], hold: (f) => {
              f.line(gold, 0.05, [0.5, -0.33], [0.42, -0.45]);
              f.ball(light(look, silver, 0.6), 0.36, -0.56, 0.145, 0.145, 0, 0);
              f.disc(ink, 0.39, -0.55, 0.075);
              f.disc(pale, 0.365, -0.58, 0.022);
              f.arc(gold, 0.045, 0.36, -0.56, 0.145);
            } });
            if (more) bird(1.6, 0, { eye: 'wide', open: true, head: -0.1, wing: [0.3, -0.92] }, true, 0.88);
          } else if (act === 'mirror') {
            heap(0.7);
            bird(-0.3, -0.62, { eye: 'proud', head: -0.05, wing: [0.56, -0.6], hat: (f) => {
              f.at(-0.3, -1.05, 0.4, (g) => drawStone(g, gemA, 4), -0.2, false, 0.12);
            }, wear: (f) => drawPearls(f, [[0.1, -0.36], [0.2, -0.25], [0.32, -0.25], [0.42, -0.36]], 0.034), hold: (f) => {
              f.line(gold, 0.05, [0.62, -0.24], [0.68, -0.44]);
              f.ball(gold, 0.72, -0.62, 0.13, 0.2, 0.2);
              f.disc(light(look, silver, 0.4), 0.72, -0.62, 0.09, 0.155, 0.2);
              f.disc(coal, 0.71, -0.6, 0.05, 0.06);
              f.line(pale, 0.02, [0.7, -0.72], [0.77, -0.66]);
            } });
            if (more) bird(1.62, 0, { eye: 'shut', open: true, tail: 0.2 }, false, 0.84);
          } else if (act === 'bell') {
            heap(0.55);
            n.at(0.48, -0.98, 0.36, (p) => drawBell(p, shine, 0), 0, false, 0.06);
            for (const r of [0.5, 0.64]) n.arc(pale, 0.035, 0.48, -0.94, r, -1.9, -1.24);
            bird(-0.42, -0.5, { eye: 'shut', open: true, lean: 0.06, wing: [0.66, -0.52] });
            if (more) bird(1.62, 0, { eye: 'wide', open: true, wing: [0.24, -0.98], lean: -0.14 }, true, 0.88);
          } else {
            heap(0.55);
            bird(-0.62, -0.42, { eye: 'open', wing: [0.52, -0.66], hold: (f) => {
              f.line(gold, 0.035, [0.55, -0.42], [0.55, -0.32]);
              f.line(gold, 0.04, [0.27, -0.26], [0.83, -0.36]);
              for (const [px, py] of [[0.27, -0.26], [0.83, -0.36]]) {
                f.line(gold, 0.018, [px - 0.13, py + 0.22], [px, py], [px + 0.13, py + 0.22]);
                f.form(gold, (c) => {
                  c.arc(px, py + 0.21, 0.15, 0, Math.PI);
                  c.closePath();
                });
              }
              f.at(0.27, -0.14, 0.1, (g) => drawStone(g, gemA, 3), 0, false, 0.1);
              f.at(0.83, -0.23, 0.08, (g) => drawStone(g, gemB, 0), 0, false, 0.1);
            } });
            if (more) bird(1.55, 0, { head: 0.1, eye: 'proud', wing: [0.4, -0.42], hold: (f) => f.box(gemC, 0.36, -0.14, 0.22, 0.2, 0.05) }, true, 0.88);
          }

          drawTwigs(n, woods, own);
          if (own[7] < treasure) drawPearls(n, [[-0.7, -0.46], [-0.58, -0.16], [-0.36, -0.08], [-0.2, -0.24], [-0.16, -0.44]], 0.045);
          n.at(0.52, -0.2, 0.15, (p) => drawStone(p, gemC, 2), 0.1, false, 0.08);

          if (act === 'market') {
            const stripes = 6;
            for (let k = 0; k < stripes; k++) {
              const [a, b] = [-1.2 + (k * 2.4) / stripes, -1.2 + ((k + 1) * 2.4) / stripes];
              n.form(k % 2 ? pale : gemA, (c) => {
                c.moveTo(a * 0.84, -2.08);
                c.lineTo(b * 0.84, -2.08);
                c.lineTo(b, -1.76);
                c.arc((a + b) / 2, -1.76, (b - a) / 2, 0, Math.PI);
                c.closePath();
              });
            }
            if (more) bird(1.62, 0, { eye: 'wide', head: -0.12, hold: (f) => {
              f.arc(gold, 0.025, 0.16, -0.08, 0.1, Math.PI, 0);
              f.box(gemC, 0.02, -0.08, 0.28, 0.2, 0.05);
            } }, true, 0.88);
          } else if (act === 'home') {
            n.at(-0.96, -1.6, 0.98, (p) => drawFlying(p, plumage, (f) => f.at(0.68, 0.02, 0.24, (g) => drawSpoon(g, shine, 0), 1.2, false, 0.08)), 0.2);
          }
        }, 0, flip, 0.022);
      }
    }
    ctx.restore();
  },
};
