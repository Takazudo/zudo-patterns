import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs = [
  { key: 'geckoSize', label: 'Gecko Size', type: 'slider', min: 0.75, max: 1.45, step: 0.05, defaultValue: 1 },
  { key: 'spots', label: 'Spots', type: 'slider', min: 0.1, max: 1, step: 0.05, defaultValue: 0.7 },
  { key: 'chase', label: 'Chase', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
] satisfies ParamDef[];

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

/** Where a leg or an arm bends: two bones of given length between two ends. `side` picks the way it bends. */
function joint(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const far = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1e-6;
  const reach = clamp(far, Math.abs(upper - lower) + 1e-3, upper + lower);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  const [ux, uy] = [(to[0] - from[0]) / far, (to[1] - from[1]) / far];
  return [from[0] + ux * along - uy * out, from[1] + uy * along + ux * out];
}

const lightness = (color: string) => contrastRatio(color, '#000000');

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
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, boxOf(x, y, w, h, r), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, polyOf(points), rim);
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, blobOf(points), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, ballOf(x, y, rx, ry, turn), rim);
  }
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim?: number) {
    this.form(color, limbOf(points, widths, this.pixel > 70 ? 6 : 3), rim);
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

// ── A gecko from above, one unit from the nose to the tip of the tail ─────────

/** How a gecko lies on the wall */
interface Bend {
  /** Turn of the whole spine in radians: along a ring round a lamp */
  round: number;
  wave: number;
  phase: number;
  /** How far the tip of the tail rolls in */
  curl: number;
  /** Which legs are in front, 0 or 1 */
  step: number;
}

interface Skin {
  color: string;
  mark: string;
  extra: string;
  soft: string;
  eye: string;
}

/** Half widths of head, neck, belly and tail */
const WIDTHS: readonly Dot[] = [[0, 0.002], [0.005, 0.018], [0.014, 0.031], [0.03, 0.044], [0.07, 0.062], [0.115, 0.058], [0.165, 0.04], [0.23, 0.052], [0.32, 0.066], [0.41, 0.055], [0.485, 0.034], [0.55, 0.035], [0.63, 0.037], [0.76, 0.025], [0.9, 0.011], [1, 0.003]];
const WIDE = sampleLimb(WIDTHS, [0], 6);
function halfWidth(s: number): number {
  const i = Math.max(1, WIDE.findIndex(([x]) => x >= s));
  const [a, b] = [WIDE[i - 1], WIDE[i]];
  return mix(a[1], b[1], clamp((s - a[0]) / Math.max(1e-6, b[0] - a[0])));
}

class Gecko {
  private readonly points: Dot[] = [];
  private readonly angles: number[] = [];
  readonly body: Trace;
  /** The same outline with a tail that is thick enough for a shadow */
  readonly shadow: Trace;
  /** `part` is the piece of the spine that is there: a gecko can lose its tail */
  constructor(readonly bend: Bend, private readonly steps: number, readonly part: Dot = [0, 1]) {
    const { round, wave, phase, curl } = bend;
    const angleAt = (s: number) => -round * (s - 0.35) + wave * (Math.sin(s * 7.2 + phase) - Math.sin(0.35 * 7.2 + phase)) + curl * clamp((s - 0.58) / 0.42) ** 2;
    let [x, y] = [0, 0];
    for (let k = 0; k <= steps; k++) {
      const a = angleAt(k / steps);
      this.angles.push(a);
      this.points.push([x, y]);
      const half = angleAt((k + 0.5) / steps);
      x -= Math.cos(half) / steps;
      y -= Math.sin(half) / steps;
    }
    const [cx, cy] = this.spot(0.35, 0);
    this.points = this.points.map(([px, py]): Dot => [px - cx, py - cy]);
    // A round nose needs more points than the rest
    const stops = [0, 0.004, 0.01, 0.018, 0.03, 0.045, ...Array.from({ length: steps + 1 }, (_, k) => k / steps).filter((s) => s > 0.055)].filter((s) => s >= part[0] && s <= part[1]);
    const side = (v: number) => stops.map((s) => this.spot(s, v));
    this.body = polyOf([...side(1), ...side(-1).reverse()]);
    const wide = (v: number) => stops.map((s) => this.spot(s, v * Math.max(1, 0.021 / halfWidth(s))));
    this.shadow = polyOf([...wide(1), ...wide(-1).reverse()]);
  }
  heading(s: number): number {
    return this.angles[Math.round(clamp(s) * this.steps)];
  }
  /** A place on the skin: along the spine and across it, where 1 is the edge */
  spot(s: number, across: number): Dot {
    const t = clamp(s) * this.steps;
    const i = Math.min(this.steps - 1, Math.floor(t));
    const [x, y] = between(this.points[i], this.points[i + 1], t - i);
    const a = mix(this.angles[i], this.angles[i + 1], t - i);
    const out = halfWidth(clamp(s)) * across;
    return [x - Math.sin(a) * out, y + Math.cos(a) * out];
  }
  /** Shoulder, elbow, hand, and where the hand points: front left, front right, hind left, hind right */
  readonly legs = () => [[0.215, -1, 0], [0.215, 1, 1], [0.445, -1, 1], [0.445, 1, 0]].map(([s, side, when]) => {
    const root = this.spot(s, side * 0.6);
    const a = this.heading(s);
    const front = s < 0.3;
    const ahead = when === this.bend.step;
    const along = front ? (ahead ? 0.105 : -0.005) : ahead ? 0.03 : -0.085;
    const out = side * (front ? (ahead ? 0.13 : 0.155) : ahead ? 0.15 : 0.13);
    const hand: Dot = [root[0] + Math.cos(a) * along - Math.sin(a) * out, root[1] + Math.sin(a) * along + Math.cos(a) * out];
    const elbow = joint(root, hand, 0.086, 0.09, front ? side : -side);
    return { root, elbow, hand, point: a + side * (front ? 0.75 : ahead ? 1.1 : 1.9) };
  });
}

/** Ten real kinds of spotted skin. `amount` makes the marks larger and more. */
function drawSkin(pen: Pen, gecko: Gecko, kind: number, { mark, extra, soft }: Skin, amount: number, own: number) {
  const big = 0.55 + amount * 0.6;
  const dot = (color: string, s: number, v: number, r: number, long = 1) => {
    const a = gecko.heading(s);
    pen.disc(color, ...gecko.spot(s, v), r * long, r, a);
  };
  const across = (color: string, s: number, width: number, lean = 0) => pen.stroke(color, width, (c) => {
    c.moveTo(...gecko.spot(s + lean, -1.05));
    c.quadraticCurveTo(...gecko.spot(s, 0), ...gecko.spot(s + lean, 1.05));
  });
  const rows = (from: number, to: number, gap: number, draw: (s: number, k: number) => void) => {
    const count = Math.round(((to - from) / gap) * (0.5 + amount * 0.6));
    for (let k = 0; k < count; k++) draw(mix(from, to, (k + 0.5) / count), k);
  };
  if (kind === 0) rows(0.02, 0.97, 0.05, (s, k) => {
    // Rows of round dots with a pale ring
    const r = halfWidth(s) * 0.24 * big;
    for (const v of k % 2 ? [-0.62, 0, 0.62] : [-0.34, 0.34]) {
      dot(extra, s, v, r * 1.5);
      dot(mark, s, v, r);
    }
  });
  else if (kind === 1) rows(0.02, 0.98, 0.042, (s, k) => {
    // Leopard: uneven dark blotches
    for (const j of [0, 1, 2]) {
      const roll = frac(own * 13.7 + k * 0.618 + j * 0.37);
      dot(j === 1 ? extra : mark, s + (roll - 0.5) * 0.02, (j - 1) * 0.66 + (roll - 0.5) * 0.4, halfWidth(s) * (0.14 + roll * 0.18) * big, 1.5);
    }
  });
  else if (kind === 2) rows(0.1, 0.98, 0.085, (s, k) => {
    // Broad bands with dots between them
    across(mark, s, 0.034 * big * (0.4 + 9 * halfWidth(s)), k % 2 ? 0.008 : -0.008);
    for (const v of [-0.6, 0, 0.6]) dot(extra, s + 0.045, v, halfWidth(s) * 0.13 * big);
  });
  else if (kind === 3) rows(0.04, 0.94, 0.075, (s, k) => {
    // Rings
    const r = halfWidth(s) * 0.4 * big;
    for (const v of k % 2 ? [-0.52, 0.52] : [0]) {
      pen.stroke(mark, r * 0.42, (c) => c.arc(...gecko.spot(s, v), r * (k % 2 ? 0.75 : 1), 0, TAU));
      dot(extra, s, v, r * 0.3);
    }
  });
  else if (kind === 4) rows(0.13, 0.97, 0.052, (s, k) => {
    // Arrows along the back
    const a = 0.03;
    pen.stroke(k % 2 ? extra : mark, 0.0125 * big, (c) => {
      c.moveTo(...gecko.spot(s + a, -1));
      c.lineTo(...gecko.spot(s, 0));
      c.lineTo(...gecko.spot(s + a, 1));
    });
  });
  else if (kind === 5) {
    // Long lines with a chain of dots between them
    for (const v of [-0.55, 0.55]) pen.stroke(mark, 0.011 * big, (c) => {
      for (let k = 0; k <= 20; k++) c[k ? 'lineTo' : 'moveTo'](...gecko.spot(0.1 + k * 0.043, v));
    });
    rows(0.12, 0.92, 0.042, (s) => dot(extra, s, 0, halfWidth(s) * 0.21 * big));
  } else if (kind === 6) rows(0.15, 0.56, 0.055, (s, k) => {
    // Day gecko: drops on a bright back
    for (const v of k % 2 ? [-0.45, 0.45] : [0]) dot(mark, s, v, 0.0135 * big, 1.9);
    dot(soft, s + 0.02, 0.92, 0.007);
    dot(soft, s + 0.02, -0.92, 0.007);
  });
  else if (kind === 7) rows(0.03, 0.95, 0.062, (s, k) => {
    // Fields with narrow lines between them
    for (const side of [-1, 1]) {
      const [a, b] = [s - 0.024 * big, s + 0.024 * big];
      const lean = 0.008 * (k % 2 ? 1 : -1);
      pen.facet(k % 3 ? mark : extra, gecko.spot(a + lean, side * 0.1), gecko.spot(b, side * 0.14), gecko.spot(b - lean, side * 0.82), gecko.spot(a, side * 0.9));
    }
  });
  else if (kind === 8) rows(0.03, 0.96, 0.035, (s, k) => {
    // Fine double dots, and a few large eyes
    for (const v of [-0.7, -0.25, 0.25, 0.7]) dot(k % 2 ? mark : extra, s, v + (k % 2) * 0.12, halfWidth(s) * 0.09 * big);
    if (k % 6 === 4 && s < 0.6) {
      dot(mark, s, 0, halfWidth(s) * 0.46 * big);
      dot(soft, s, 0, halfWidth(s) * 0.28 * big);
      dot(mark, s, 0, halfWidth(s) * 0.12 * big);
    }
  });
  else rows(0.05, 0.96, 0.08, (s, k) => {
    // Small flowers
    const r = halfWidth(s) * 0.36 * big;
    const [x, y] = gecko.spot(s, k % 2 ? 0.38 : -0.38);
    for (let i = 0; i < 5; i++) pen.disc(k % 2 ? mark : extra, ...polar(r * 0.7, (i / 5) * TAU + k, x, y), r * 0.42);
    pen.disc(soft, x, y, r * 0.32);
    dot(mark, s, k % 2 ? -0.6 : 0.6, r * 0.24);
  });
}

/** The colour itself, only moved when it is too dark or too light */
function vivid(look: Look, color: string, low: number, high: number): string {
  const span = Math.log(lightness(look.pale) / lightness(look.ink));
  const now = span < 0.05 ? low : Math.log(lightness(color) / lightness(look.ink)) / span;
  return now >= low && now <= high ? color : toned(look, color, clamp(now, low, high));
}

type Face = 'open' | 'asleep' | 'aside';

/** `under` shows the belly of a gecko behind glass */
function drawGecko(pen: Pen, gecko: Gecko, kind: number, skin: Skin, amount: number, own: number, face: Face, under = false) {
  const { look } = pen;
  const { color, mark, soft } = skin;
  const small = pen.pixel < 110;
  const edge = deep(look, color, 0.72);
  const thick = Math.max(pen.rim, 1.2 / pen.pixel);
  if (gecko.part[0] > 0) {
    // Only a tail that still wriggles
    pen.form(color, gecko.body);
    pen.clip(gecko.body, () => drawSkin(pen, gecko, kind, skin, amount, own));
    pen.disc(near(look, 5, 0.52), ...gecko.spot(gecko.part[0] + 0.004, 0), 0.008, 0.03, gecko.heading(gecko.part[0]));
    const outside = gecko.bend.curl > 0 ? 1 : -1;
    for (const v of [2.6, 4.4]) pen.curve(look.ink, 0.007, [0.7, 0.76, 0.82].map((s) => gecko.spot(s, v * outside)));
    return;
  }
  const legs = gecko.legs();
  // Feet first: five toes with round pads
  const toes = small ? [-0.8, 0, 0.8] : [-1.15, -0.55, 0, 0.55, 1.15];
  const pad = under ? 0.0165 : 0.0135;
  for (const rim of [true, false]) {
    const tone = rim ? edge : under ? soft : light(look, color, 0.16);
    const more = rim ? thick : 0;
    for (const { hand, point } of legs) {
      pen.stroke(tone, 0.0115 + more, (c) => {
        for (const a of toes) {
          c.moveTo(...hand);
          c.lineTo(...polar(0.046, point + a, ...hand));
        }
      });
      if (!small) pen.form(tone, (c) => {
        for (const a of toes) ballOf(...polar(0.048, point + a, ...hand), pad + more / 2)(c);
      }, 0);
    }
  }
  for (const { root, elbow, hand } of legs) pen.limb(color, [root, elbow, hand], [0.03, 0.021, 0.015]);
  if (!small && !under) for (const { elbow, hand, root } of legs) for (const [p, r] of [[between(root, elbow, 0.75), 0.009], [between(elbow, hand, 0.45), 0.0075]] as const) pen.disc(mark, ...p, r);
  pen.form(color, gecko.body);
  if (under) {
    pen.clip(gecko.body, () => {
      pen.stroke(soft, 0.05, (c) => {
        for (let k = 0; k <= 16; k++) c[k ? 'lineTo' : 'moveTo'](...gecko.spot(0.06 + k * 0.045, 0));
      });
    });
    pen.stroke(edge, 0.007, (c) => {
      c.moveTo(...gecko.spot(0.075, -0.72));
      c.quadraticCurveTo(...gecko.spot(0.0, 0), ...gecko.spot(0.075, 0.72));
    });
    pen.disc(near(look, 350, 0.62), ...gecko.spot(0.3, 0), 0.016);
    return;
  }
  pen.clip(gecko.body, () => drawSkin(pen, gecko, kind, skin, amount, own));
  // Head: large eyes at the sides
  const a = gecko.heading(0.07);
  for (const side of [-1, 1]) {
    const [x, y] = gecko.spot(0.068, side * 0.78);
    if (face === 'asleep') {
      pen.ball(light(look, color, 0.2), x, y, 0.024, 0.02, a);
      pen.line(edge, 0.006, gecko.spot(0.05, side * 0.95), gecko.spot(0.088, side * 0.95));
      continue;
    }
    pen.ball(skin.eye, x, y, 0.026, 0.0225, a);
    const [px, py] = polar(0.006, face === 'aside' ? a + 1.4 : a, x, y);
    pen.disc(look.ink, px, py, 0.0155, small ? 0.012 : 0.0075, a);
    if (!small) pen.disc(look.pale, px - 0.005, py - 0.006, 0.004);
  }
  if (!small) for (const v of [-0.4, 0.4]) pen.disc(edge, ...gecko.spot(0.012, v), 0.0032);
}

// ── What hangs on the wall ─────────────────────

function drawMoth(pen: Pen, wing: string, spot: string, flap: number) {
  const { look } = pen;
  const { ink } = look;
  const dark = distinct(wing, [look.pale, spot], 90);
  for (const s of [-1, 1]) {
    pen.form(deep(look, wing, 0.22), blobOf([[0, 0.05], [s * 0.3 * flap, 0.1], [s * 0.36 * flap, 0.36], [s * 0.16 * flap, 0.44], [s * 0.03, 0.22]]));
    pen.form(wing, blobOf([[0, -0.1], [s * 0.26 * flap, -0.36], [s * 0.56 * flap, -0.34], [s * 0.5 * flap, -0.02], [s * 0.26 * flap, 0.14], [0, 0.1]]));
    pen.disc(dark, s * 0.36 * flap, -0.16, 0.085 * flap, 0.085);
    pen.disc(spot, s * 0.36 * flap, -0.16, 0.045 * flap, 0.045);
    pen.curve(ink, 0.025, [[s * 0.02, -0.24], [s * 0.09, -0.38], [s * 0.2, -0.44]]);
  }
  pen.ball(deep(look, wing, 0.55), 0, 0.03, 0.062, 0.25);
}

function drawLamp(pen: Pen, kind: number, glow: string, metal: string, glass: string) {
  const { look } = pen;
  const { pale } = look;
  if (kind === 1) {
    // Glass petals
    pen.form(glass, Array.from({ length: 9 }, (_, k) => ballOf(...polar(0.098, (k / 9) * TAU), 0.05, 0.043, (k / 9) * TAU)));
    for (let k = 0; k < 9; k++) pen.line(deep(look, glass, 0.35), 0.004, polar(0.05, (k / 9) * TAU), polar(0.125, (k / 9) * TAU));
    pen.ball(metal, 0, 0, 0.066);
    pen.ball(glow, 0, 0, 0.05);
  } else if (kind === 2) {
    // A star of folded paper
    const points = Array.from({ length: 16 }, (_, k) => polar(k % 2 ? 0.085 : 0.155, (k / 16) * TAU));
    pen.poly(glass, points);
    for (let k = 0; k < 8; k++) pen.facet(light(look, glass, 0.4), [0, 0], points[k * 2], points[k * 2 + 1]);
    pen.ball(glow, 0, 0, 0.055);
  } else {
    // A dome with a metal ring
    pen.ball(metal, 0, 0, 0.142);
    pen.ball(glow, 0, 0, 0.115);
    pen.arc(light(look, metal, 0.4), 0.006, 0, 0, 0.13);
    for (let k = 0; k < 4; k++) pen.disc(deep(look, metal, 0.5), ...polar(0.13, (k / 4) * TAU + 0.5), 0.0065);
    pen.arc(deep(look, glow, 0.12), 0.007, 0, 0, 0.085);
    pen.arc(deep(look, glow, 0.12), 0.007, 0, 0, 0.055);
  }
  pen.disc(pale, -0.022, -0.024, 0.026, 0.019, -0.7);
}

function drawClock(pen: Pen, wood: string, colors: readonly string[], own: readonly number[]) {
  const { look } = pen;
  const { ink, pale } = look;
  // Case with a pendulum
  pen.box(deep(look, wood, 0.12), -0.075, 0.08, 0.15, 0.24, [0, 0, 0.05, 0.05]);
  pen.box(deep(look, wood, 0.55), -0.055, 0.12, 0.11, 0.175, [0, 0, 0.035, 0.035], 0);
  const swing = (own[0] - 0.5) * 0.07;
  pen.line(near(look, 45, 0.7), 0.008, [0, 0.1], [swing, 0.235]);
  pen.ball(near(look, 45, 0.7), swing, 0.245, 0.027);
  pen.form(wood, [ballOf(0, 0, 0.17), polyOf([[-0.05, -0.15], [0, -0.215], [0.05, -0.15]])]);
  pen.ball(pale, 0, 0, 0.138);
  for (let k = 0; k < 12; k++) {
    const p = polar(0.115, (k / 12) * TAU);
    if (k % 3) pen.disc(ink, ...p, 0.005);
    else drawMark(pen, nth(colors, k / 3), p, 0.014);
  }
  const [hour, minute] = [own[1] * TAU, own[2] * TAU];
  pen.line(ink, 0.012, polar(-0.02, hour), polar(0.06, hour));
  pen.line(ink, 0.008, polar(-0.025, minute), polar(0.095, minute));
  pen.disc(near(look, 5, 0.5), 0, 0, 0.012);
}

function drawMark(pen: Pen, color: string, [x, y]: Dot, r: number) {
  pen.poly(color, [[x, y - r], [x + r, y], [x, y + r], [x - r, y]], 0);
}

function drawPicture(pen: Pen, kind: number, metal: string, colors: readonly string[]) {
  const { look } = pen;
  const { ink, pale } = look;
  const [a, b] = colors;
  const [fx, fy] = kind % 2 ? [0.165, 0.205] : [0.215, 0.165];
  pen.line(ink, 0.005, [-fx * 0.6, -fy], [0, -fy - 0.07], [fx * 0.6, -fy]);
  pen.disc(ink, 0, -fy - 0.07, 0.009);
  // A carved frame
  const lobes: Trace[] = [];
  for (const [n, long, turn] of [[Math.round(fx * 32), fx, 0], [Math.round(fy * 32), fy, 1]] as const) for (let k = 0; k <= n; k++) for (const s of [-1, 1]) {
    const t = mix(-long, long, k / n);
    lobes.push(turn ? ballOf(s * fx, t, 0.019) : ballOf(t, s * fy, 0.019));
  }
  pen.form(metal, [...lobes, boxOf(-fx, -fy, fx * 2, fy * 2)]);
  pen.box(light(look, metal, 0.4), -fx + 0.016, -fy + 0.016, (fx - 0.016) * 2, (fy - 0.016) * 2, 0.004, 0);
  const [ix, iy] = [fx - 0.032, fy - 0.032];
  const inside = boxOf(-ix, -iy, ix * 2, iy * 2);
  const base = near(look, 205, 0.76);
  pen.form(kind === 1 || kind === 3 ? toned(look, a, 0.72) : base, inside);
  pen.clip(inside, () => {
    if (kind === 0) {
      // Mountains and a sun
      pen.disc(near(look, 45, 0.76), ix * 0.42, -iy * 0.36, 0.036);
      for (const [x, y, r, c] of [[-0.09, -0.06, 0.15, near(look, 265, 0.5)], [0.09, -0.025, 0.13, near(look, 215, 0.42)]] as const) {
        pen.facet(c, [x - r, 0.14], [x, y], [x + r, 0.14]);
        pen.facet(pale, [x - r * 0.18, y + 0.036], [x, y], [x + r * 0.18, y + 0.036], [x, y + 0.026]);
      }
      pen.disc(near(look, 135, 0.5), 0, 0.17, 0.26, 0.08);
    } else if (kind === 1) {
      // Portrait of an ancestor
      const skin = near(look, 135, 0.56);
      pen.form(toned(look, b, 0.36), blobOf([[-0.12, 0.19], [-0.085, 0.075], [0, 0.05], [0.085, 0.075], [0.12, 0.19]]));
      pen.facet(pale, [-0.026, 0.062], [0.026, 0.062], [0, 0.12]);
      pen.poly(near(look, 5, 0.52), [[0, 0.075], [-0.036, 0.056], [-0.036, 0.096]], pen.rim * 0.7);
      pen.poly(near(look, 5, 0.52), [[0, 0.075], [0.036, 0.056], [0.036, 0.096]], pen.rim * 0.7);
      pen.blob(skin, [[-0.062, -0.05], [0, -0.075], [0.062, -0.05], [0.07, 0.01], [0.032, 0.052], [-0.032, 0.052], [-0.07, 0.01]]);
      for (const s of [-1, 1]) {
        pen.ball(near(look, 45, 0.8), s * 0.053, -0.034, 0.024, 0.024);
        pen.disc(ink, s * 0.053, -0.034, 0.007, 0.017);
      }
      pen.curve(ink, 0.006, [[-0.045, 0.012], [0, 0.03], [0.045, 0.012]]);
      pen.box(toned(look, b, 0.3), -0.045, -0.15, 0.09, 0.085, 0.006);
      pen.box(toned(look, b, 0.3), -0.072, -0.076, 0.144, 0.016, 0.008);
    } else if (kind === 2) {
      // A ship
      pen.flat(near(look, 210, 0.44), -0.3, 0.045, 0.6, 0.2);
      pen.poly(near(look, 20, 0.42), [[-0.1, 0.02], [0.1, 0.02], [0.07, 0.072], [-0.075, 0.072]]);
      pen.line(ink, 0.007, [0, 0.02], [0, -0.115]);
      pen.poly(pale, [[0.008, -0.105], [0.085, 0.0], [0.008, 0.0]]);
      pen.poly(near(look, 5, 0.56), [[-0.008, -0.085], [-0.068, 0.0], [-0.008, 0.0]]);
      for (const [y, d] of [[0.085, 0], [0.11, 0.03]]) pen.curve(pale, 0.006, [-0.18, -0.12, -0.06, 0, 0.06, 0.12, 0.18].map((x, i): Dot => [x + d, y + (i % 2) * 0.012]));
    } else {
      // Flowers in a vase
      pen.flat(toned(look, b, 0.4), -0.3, 0.1, 0.6, 0.2);
      for (const [x, y, c] of [[-0.062, -0.06, near(look, 350, 0.62)], [0.0, -0.11, near(look, 45, 0.72)], [0.062, -0.052, near(look, 275, 0.6)], [0.012, -0.03, near(look, 15, 0.6)]] as const) {
        pen.curve(near(look, 135, 0.4), 0.007, [[0, 0.04], [x * 0.6, y * 0.4], [x, y]]);
        for (let k = 0; k < 6; k++) pen.disc(c, ...polar(0.021, (k / 6) * TAU, x, y), 0.0165);
        pen.disc(pale, x, y, 0.011);
      }
      pen.blob(toned(look, a, 0.44), [[-0.026, 0.025], [0.026, 0.025], [0.048, 0.085], [0.03, 0.135], [-0.03, 0.135], [-0.048, 0.085]]);
      pen.line(pale, 0.008, [-0.042, 0.085], [0.042, 0.085]);
    }
  });
}

/** A window at night. `inside` draws the visitor on the other side of the glass. */
function drawWindow(pen: Pen, paint: string, visitor: (pen: Pen) => void) {
  const { look } = pen;
  const { pale } = look;
  const [ix, iy] = [0.2, 0.245];
  const night = near(look, 220, 0.24);
  const opening = (grow: number): Trace => (c) => {
    c.moveTo(-ix - grow, iy + grow);
    c.lineTo(-ix - grow, -iy * 0.42);
    c.bezierCurveTo(-ix - grow, -iy * 1.18 - grow * 1.3, ix + grow, -iy * 1.18 - grow * 1.3, ix + grow, -iy * 0.42);
    c.lineTo(ix + grow, iy + grow);
    c.closePath();
  };
  pen.form(paint, opening(0.032));
  pen.form(night, opening(0));
  pen.clip(opening(0), () => {
    pen.disc(near(look, 48, 0.86), 0.105, -0.15, 0.04);
    for (const [x, y] of [[-0.13, -0.13], [-0.05, -0.19], [0.15, -0.05], [-0.16, 0.02], [0.04, -0.13]]) pen.disc(pale, x, y, 0.0045);
    const leaf = near(look, 140, 0.36);
    for (const [x, y, a] of [[-0.21, 0.24, -0.9], [-0.16, 0.26, -1.4], [-0.1, 0.27, -1.0], [0.2, 0.25, -2.2], [0.14, 0.27, -1.7]]) pen.at(x, y, 0.15, (p) => p.form(leaf, (c) => {
      c.moveTo(0, 0);
      c.quadraticCurveTo(0.5, -0.36, 1, 0);
      c.quadraticCurveTo(0.5, 0.36, 0, 0);
    }, 0.03), a);
    visitor(pen);
    // Light on the glass
    for (const [x, wide] of [[-0.12, 0.05], [-0.045, 0.02]]) pen.facet(withAlpha(pale, 0.2), [x, 0.3], [x + wide, 0.3], [x + wide + 0.26, -0.3], [x + 0.26, -0.3]);
  });
  pen.box(paint, -ix - 0.06, iy + 0.02, ix * 2 + 0.12, 0.036, 0.008);
}

// scheme-mode: semantic — a warm wall, skins in all colours, lamps near the light end
export const geckoCeilingChases: PatternGenerator = {
  name: 'gecko-ceiling-chases',
  displayName: 'Gecko Ceiling Chases',
  description:
    'Spotted geckos chase each other round the lamps, over wallpaper, picture frames and a clock without numbers. Moths dance in the round pools of light, shadows grow long, one tail has come off, and one gecko sticks to the window from the other side of the glass.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const geckoSize = getParam(options, paramDefs, 'geckoSize');
    const spots = getParam(options, paramDefs, 'spots');
    const chase = getParam(options, paramDefs, 'chase');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 8);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const level = (day: number, dark: number) => (night ? dark : day);
    // Geckos shrink more slowly than the slider grows, so toes and eyes stay readable.
    const short = Math.min(width, height) / getOversampleScale(options);
    const unit = Math.max(short / granularity ** 0.62, Math.min(short, 84)) * 0.76 * geckoSize;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.0042);

    const glow = near(look, 48, 0.93);
    const metal = near(look, 42, 0.6);
    const [colW, rowH] = [0.9, 0.79];
    const shift: Dot = [(scene[0] - 0.5) * colW, (scene[1] - 0.5) * rowH];
    const walls = [near(look, 40, level(0.83, 0.26)), near(look, scene[2] < 0.5 ? 200 : 150, level(0.78, 0.22))];

    // ── Two wallpapers, with a moulding between them
    const bandH = rowH * 2;
    const bandTop = (b: number) => shift[1] + (b + 0.25) * bandH - rowH * 0.5;
    for (let b = Math.floor((-h - shift[1]) / bandH) - 1; bandTop(b) < h; b++) {
      const top = bandTop(b);
      if (top + bandH < -h) continue;
      const wall = nth(walls, b);
      const [faint, line] = [deep(look, wall, level(0.07, 0.16)), level(0, 1) ? light(look, wall, 0.12) : deep(look, wall, 0.17)];
      pen.flat(wall, -w, top, w * 2, bandH + 0.01);
      const design = Math.floor(frac(scene[3] + b * 0.38) * 3);
      if (design === 0) {
        // Stripes with a chain of leaves
        for (let i = Math.floor(-w / 0.15) - 1; i * 0.15 < w; i++) {
          pen.flat(faint, i * 0.15, top, 0.075, bandH);
          for (let k = 0; k * 0.1 < bandH; k++) for (const s of [-1, 1]) pen.disc(line, i * 0.15 + 0.1125 + s * 0.012, top + (k + 0.5) * 0.1, 0.014, 0.0065, s * -0.8);
        }
      } else if (design === 1) {
        // Pointed arches
        const [dx, dy] = [0.17, bandH / 10];
        pen.stroke(line, 0.007, (c) => {
          for (let i = Math.floor(-w / dx) - 1; i * dx < w + dx; i++) for (let k = 0; k < 10; k++) {
            const [x, y] = [(i + (k % 2) / 2) * dx, top + k * dy];
            c.moveTo(x, y);
            c.bezierCurveTo(x + dx * 0.02, y + dy * 0.6, x + dx * 0.48, y + dy * 0.4, x + dx * 0.5, y + dy);
            c.moveTo(x, y);
            c.bezierCurveTo(x - dx * 0.02, y + dy * 0.6, x - dx * 0.48, y + dy * 0.4, x - dx * 0.5, y + dy);
          }
        });
        for (let i = Math.floor(-w / dx) - 1; i * dx < w + dx; i++) for (let k = 0; k < 10; k++) for (const [ox, oy, r] of [[0, 0.98, 0.02], [-0.022, 1.06, 0.012], [0.022, 1.06, 0.012]]) pen.disc(line, (i + (k % 2) / 2) * dx + ox, top + (k + oy) * dy, r * 0.7, r);
      } else {
        // Sprigs
        const [dx, dy] = [0.2, bandH / 14];
        for (let i = Math.floor(-w / dx) - 1; i * dx < w + dx; i++) for (let k = 0; k < 14; k++) {
          const [x, y] = [(i + (k % 2) / 2) * dx, top + (k + 0.5) * dy];
          for (let q = 0; q < 5; q++) pen.disc(line, ...polar(0.016, (q / 5) * TAU + k, x, y), 0.0115);
          pen.disc(wall, x, y, 0.008);
          for (const s of [-1, 1]) pen.disc(faint, x + s * 0.045, y + 0.022, 0.024, 0.01, s * 0.6);
        }
      }
    }

    // ── Places: lamps, pictures, a clock, windows, and free walls for the large geckos
    interface Spot { i: number; j: number; x: number; y: number; own: number[]; kind: 'lamp' | 'picture' | 'clock' | 'window' | 'hero' }
    const all: Spot[] = [];
    const turn = Math.floor(scene[4] * 8);
    for (let j = Math.floor((-h - shift[1]) / rowH) - 2; j * rowH + shift[1] < h + rowH * 1.6; j++) for (let i = Math.floor((-w - shift[0]) / colW) - 2; i * colW + shift[0] < w + colW * 1.6; i++) {
      const own = rolls(place(1, j, i), 30);
      const n = wrapIndex(i * 3 + j * 2 + turn, 8);
      all.push({
        i, j, own,
        x: (i + (wrapIndex(j, 2) ? 0.5 : 0) + (own[0] - 0.5) * 0.05) * colW + shift[0],
        y: (j + (own[1] - 0.5) * 0.05) * rowH + shift[1],
        kind: n % 3 === 0 ? 'lamp' : n === 1 || n === 5 ? 'hero' : n === 4 ? 'window' : n === 7 ? 'clock' : 'picture',
      });
    }
    const lamps = all.filter(({ kind }) => kind === 'lamp');
    const seen = all.filter(({ x, y }) => Math.abs(x) < w + 0.56 && Math.abs(y) < h + 0.56);
    // Pools of light
    for (const { x, y } of lamps) if (Math.abs(x) < w + 0.62 && Math.abs(y) < h + 0.62) for (const [r, by] of [[0.6, 0.26], [0.44, 0.3], [0.28, 0.4]]) pen.disc(withAlpha(glow, by * level(1, 0.55)), x, y, r);
    // Mouldings
    for (let b = Math.floor((-h - shift[1]) / bandH) - 1; bandTop(b) - 0.05 < h; b++) {
      const y = bandTop(b);
      if (y + 0.06 < -h) continue;
      const wood = near(look, 30, level(0.6, 0.42));
      pen.flat(withAlpha(ink, 0.2), -w, y + 0.03, w * 2, 0.022);
      pen.flat(wood, -w, y - 0.03, w * 2, 0.06);
      pen.flat(light(look, wood, 0.4), -w, y - 0.024, w * 2, 0.011);
      pen.flat(deep(look, wood, 0.4), -w, y + 0.018, w * 2, 0.008);
      for (let i = Math.floor(-w / 0.05) - 1; i * 0.05 < w; i++) pen.disc(deep(look, wood, 0.24), (i + 0.5) * 0.05, y + 0.003, 0.0165, 0.0085);
    }

    /** Light falls from the next lamp, so shadows point away from it and grow with the distance. */
    const shadeAt = (x: number, y: number): Dot => {
      let [best, far] = [[x - 0.4, y - 0.4] as Dot, 9];
      for (const lamp of lamps) {
        const d = Math.hypot(lamp.x - x, lamp.y - y);
        if (d < far && d > 0.01) [best, far] = [[lamp.x, lamp.y], d];
      }
      const by = clamp(far * 0.2, 0.035, 0.11) / Math.max(0.01, far);
      return [(x - best[0]) * by, (y - best[1]) * by];
    };
    const shade = withAlpha(ink, level(0.24, 0.42));
    /** One shape for the whole way of the shadow */
    const castShadow = (traces: readonly Trace[], [dx, dy]: Dot, x: number, y: number, size: number, angle: number) => pen.form(shade, (c) => {
      for (const t of [0.17, 0.33, 0.5, 0.67, 0.83, 1]) {
        c.save();
        c.translate(x + dx * t, y + dy * t);
        c.rotate(angle);
        c.scale(size, size);
        for (const trace of traces) trace(c);
        c.restore();
      }
    }, 0);
    const putGecko = (x: number, y: number, size: number, angle: number, bend: Bend, roll: readonly number[], face: Face = 'open', part: Dot = [0, 1], home = y) => {
      const reach = size * 0.75;
      if (Math.abs(x) > w + reach || Math.abs(y) > h + reach) return;
      const gecko = new Gecko(bend, unit * size > 130 ? 40 : 20, part);
      const kind = Math.floor(roll[0] * 10);
      const wall = nth(walls, Math.floor((home - bandTop(0)) / bandH));
      const color = vivid(look, distinct(wall, [pick(brights, roll[1]), pick(brights, frac(roll[1] + 0.37)), pick(brights, frac(roll[1] + 0.71))], 100), level(0.4, 0.55) + roll[2] * 0.06, level(0.62, 0.76));
      const tones = [toned(look, pick(brights, roll[3]), 0.3), toned(look, color, 0.3), ink];
      const skin: Skin = {
        color,
        mark: roll[4] < 0.55 ? distinct(color, tones, 90) : distinct(color, [toned(look, pick(brights, roll[3]), 0.84), pale], 90),
        extra: distinct(color, [toned(look, pick(brights, roll[5]), roll[4] < 0.55 ? 0.8 : 0.34), pale, ink], 90),
        soft: light(look, color, 0.55),
        eye: distinct(color, [near(look, 45, 0.82), pale], 90),
      };
      const legs = gecko.legs().map(({ root, elbow, hand }) => limbOf([root, elbow, hand], [0.028, 0.02, 0.03], 2));
      const [dx, dy] = shadeAt(x, y);
      const close = clamp(size / 0.42, 0.35, 1);
      castShadow(part[0] > 0 ? [gecko.shadow] : [gecko.shadow, ...legs], [dx * close, dy * close], x, y, size, angle);
      pen.at(x, y, size, (p) => drawGecko(p, gecko, kind, skin, spots, roll[6], face), angle, false, 0.0085);
    };
    const putMoth = (x: number, y: number, size: number, angle: number, roll: number) => {
      if (Math.abs(x) > w + size || Math.abs(y) > h + size) return;
      const [dx, dy] = shadeAt(x, y);
      const flap = 0.65 + frac(roll * 7) * 0.35;
      pen.at(x + dx * 0.7, y + dy * 0.7, size, (p) => p.form(shade, [blobOf([[0, -0.1], [-0.26 * flap, -0.36], [-0.5 * flap, -0.3], [-0.36 * flap, 0.36], [0, 0.25], [0.36 * flap, 0.36], [0.5 * flap, -0.3], [0.26 * flap, -0.36]])], 0), angle);
      pen.at(x, y, size, (p) => drawMoth(p, pick([near(look, 40, 0.82), near(look, 200, 0.72), near(look, 340, 0.76), near(look, 280, 0.6)], roll), pick(brights, frac(roll * 13)), flap), angle, false, 0.035);
    };

    // ── Things on the wall
    for (const { x, y, own, kind } of seen) {
      const [dx, dy] = shadeAt(x, y);
      const colors = [pick(brights, own[2]), pick(brights, own[3])];
      const lean = (own[4] - 0.5) * 0.22;
      if (kind === 'lamp') pen.at(x, y, 1, (p) => drawLamp(p, Math.floor(own[5] * 3), glow, metal, toned(look, colors[0], 0.7)), own[4]);
      else if (kind === 'picture') {
        const what = Math.floor(own[5] * 4);
        castShadow([what % 2 ? boxOf(-0.18, -0.22, 0.36, 0.44) : boxOf(-0.23, -0.18, 0.46, 0.36)], [dx * 0.6, dy * 0.6], x, y, 1, lean);
        pen.at(x, y, 1, (p) => drawPicture(p, what, metal, colors), lean);
      } else if (kind === 'clock') {
        castShadow([ballOf(0, 0, 0.17), boxOf(-0.075, 0.08, 0.15, 0.24, 0.05)], [dx * 0.7, dy * 0.7], x, y - 0.04, 1, 0);
        pen.at(x, y - 0.04, 1, (p) => drawClock(p, near(look, 18, 0.42), brights, own.slice(6)));
      } else if (kind === 'window') pen.at(x, y, 1, (p) => drawWindow(p, distinct(walls[0], [light(look, pale, 0.5), near(look, 20, 0.4)], 40), (q) => {
        const gecko = new Gecko({ round: 0.5 - own[6], wave: 0.32, phase: own[7] * 3, curl: own[8] < 0.5 ? 3.4 : -3.4, step: 1 }, 40);
        const color = near(look, own[9] < 0.5 ? 140 : 25, 0.7);
        q.at(0.0, 0.0, 0.44, (g) => drawGecko(g, gecko, 0, { color, mark: ink, extra: pale, soft: light(look, color, 0.72), eye: pale }, 0, 0, 'open', true), -Math.PI / 2 + (own[10] - 0.5) * 0.5, false, 0.0085);
      }));
    }
    // ── Moths and geckos
    for (const { x, y, own, kind, i, j } of seen) {
      const more = place(2, j, i);
      const way = own[11] < 0.5 ? 1 : -1;
      if (kind === 'lamp') {
        const count = 2 + Math.round(chase * 1.6 + own[12] * 0.7);
        const r = 0.285;
        for (let k = 0; k < 5; k++) {
          const roll = rolls(more, 8);
          const phi = (k / count) * TAU + own[13] * TAU + (roll[7] - 0.5) * 0.2;
          const size = 0.45 - 0.035 * (count - 2) + (roll[6] - 0.5) * 0.05;
          if (k < count) putGecko(...polar(r, phi, x, y), size, phi + (Math.PI / 2) * way, { round: (size / r) * way, wave: 0.2, phase: roll[5] * 6, curl: way * (roll[4] < 0.5 ? 1.2 : -2.4), step: k % 2 }, roll, roll[3] < 0.08 ? 'asleep' : 'open');
          if (k < 1 + chase * 3) putMoth(...polar(0.165 + roll[2] * 0.025, phi + 0.9, x, y), 0.066, roll[1] * TAU, roll[0]);
        }
      } else if (kind === 'hero') {
        const roll = rolls(more, 12);
        const angle = (own[14] < 0.5 ? -0.5 : Math.PI + 0.5) + (own[15] - 0.5) * 1.3;
        const size = 0.92 + own[16] * 0.1;
        const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
        const lost = own[17] < 0.3;
        const body: Bend = { round: (own[18] - 0.5) * 1.2, wave: 0.5, phase: own[19] * 6, curl: way * (2.6 + own[20] * 2.4), step: own[21] < 0.5 ? 0 : 1 };
        if (lost) putGecko(x - cos * 0.1 - sin * 0.05, y - sin * 0.1 + cos * 0.05, size, angle + 0.25 * way, { ...body, curl: -body.curl * 0.8 }, roll, 'open', [0.6, 1], y + sin * 0.06);
        putGecko(x + cos * 0.06, y + sin * 0.06, size, angle, body, roll, lost ? 'aside' : 'open', lost ? [0, 0.585] : [0, 1]);
        // What it is after: a moth in front of the nose, or a small one that is faster
        const front: Dot = [x + cos * size * 0.56, y + sin * size * 0.56];
        if (own[22] < 0.65) {
          if (own[23] < 0.6) pen.curve(near(look, 350, 0.62), 0.013, [between([x, y], front, 0.7), between([x - sin * 0.02, y + cos * 0.02], front, 0.84), front]);
          putMoth(...front, 0.105, angle + Math.PI / 2 + (roll[8] - 0.5), roll[9]);
        }
        else putGecko(...front, 0.2, angle + (roll[8] - 0.5) * 0.6, { round: 0, wave: 0.45, phase: 1, curl: -way * 2, step: 1 }, rolls(more, 8));
        for (const [k, s] of [-1, 1].entries()) if (k < 1 + chase * 1.2) {
          const babies = rolls(more, 10);
          const spot: Dot = [x - sin * s * 0.3 - cos * 0.12, y + cos * s * 0.3 - sin * 0.12];
          if (babies[8] < 0.55) putGecko(...spot, 0.24, angle + (babies[9] - 0.5) * 1.2 + (lost ? 2 : 0), { round: babies[7] - 0.5, wave: 0.4, phase: babies[6] * 6, curl: s * 3, step: k }, babies, babies[5] < 0.2 ? 'asleep' : 'open');
          else putMoth(...spot, 0.085, babies[9] * TAU, babies[7]);
        }
      } else for (let k = 0; k < 3; k++) {
        const roll = rolls(more, 9);
        if (k > 1 + chase * 1.3) continue;
        const phi = own[14] * TAU + (k / 3) * TAU + (roll[8] - 0.5) * 0.5;
        const r = kind === 'clock' ? 0.27 : 0.31;
        if (k === 2 && roll[7] < 0.5) putMoth(...polar(r * 1.05, phi, x, y), 0.09, roll[6] * TAU, roll[5]);
        else putGecko(...polar(r, phi, x, y), 0.4 + roll[7] * 0.1, phi + (Math.PI / 2) * way + (roll[6] - 0.5) * 0.5, { round: way * 0.9, wave: 0.38, phase: roll[5] * 6, curl: way * (roll[4] < 0.5 ? 2.8 : -2.8), step: k % 2 }, roll, roll[3] < 0.14 ? 'asleep' : roll[3] < 0.4 ? 'aside' : 'open');
      }
    }
    ctx.restore();
  },
};
