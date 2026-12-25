import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'leafSize', label: 'Leaf Size', type: 'slider', min: 0.8, max: 1.2, step: 0.01, defaultValue: 1 },
  { key: 'appetite', label: 'Appetite', type: 'slider', min: 0.25, max: 1, step: 0.01, defaultValue: 0.65 },
  { key: 'guests', label: 'Guests', type: 'slider', min: 0.4, max: 1, step: 0.01, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];


const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const mod = (value: number, by: number) => ((value % by) + by) % by;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (x: number, y: number, r: number, angle: number): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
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
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  // Equal colours get black or white as their second tone.
  if (contrastRatio(pale, ink) < 1.8) {
    if (lightness(pale) > 5) ink = lerpColor(ink, '#000000', 0.85);
    else pale = lerpColor(pale, '#ffffff', 0.85);
  }
  const strong = fgColors.filter((color) => contrastRatio(color, ink) >= 1.12 && contrastRatio(color, pale) >= 1.12);
  return {
    bg,
    ink,
    pale,
    brights: strong.length > 0 ? strong : [0.62, 0.34, 0.8].map((by) => lerpColor(ink, pale, by)),
    single: strong.length === 0,
    night: bg === ink || (bg !== pale && lightness(bg) < contrastRatio(bg, '#ffffff')),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp01(Math.log(lightness(color) / lightness(ink)) / span);
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette colour closest to a hue, at a given brightness */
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

function traceStraight(ctx: Ctx, points: readonly Dot[]) {
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
}

/** The same points on the other side of the vertical axis, in reverse, to close a symmetric outline */
const mirrored = (points: readonly Dot[]): Dot[] => [...points, ...[...points].reverse().filter(([x]) => x !== 0).map(([x, y]): Dot => [-x, y])];

interface Spot {
  x: number;
  y: number;
  /** Half width */
  w: number;
  /** Heading */
  a: number;
}

/** Points along a smooth line, with half a width and a heading at each of them. */
function sampleLimb(points: readonly Dot[], widths: readonly number[], steps: number): Spot[] {
  const at = <T,>(list: readonly T[], i: number) => list[Math.max(0, Math.min(list.length - 1, i))];
  const result: Spot[] = [];
  const last = points.length - 1;
  const add = (x: number, y: number, w: number) => result.push({ x, y, w, a: 0 });
  for (let i = 0; i < last; i++) {
    const [a, b, c, d] = [at(points, i - 1), at(points, i), at(points, i + 1), at(points, i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      const w = (i + t) * ((widths.length - 1) / last);
      add(spline(0), spline(1), mix(at(widths, Math.floor(w)), at(widths, Math.floor(w) + 1), w % 1));
    }
  }
  add(points[last][0], points[last][1], at(widths, widths.length - 1));
  result.forEach((spot, i) => {
    const [a, b] = [result[Math.max(0, i - 1)], result[Math.min(result.length - 1, i + 1)]];
    spot.a = Math.atan2(b.y - a.y, b.x - a.x);
  });
  return result;
}

/** The outline of a limb between two of its spots, round at the ends that are free. */
function traceLimb(ctx: Ctx, spots: readonly Spot[], more = 0, roundStart = true, roundEnd = true) {
  spots.forEach(({ x, y, w, a }, i) => {
    const [px, py] = [x + Math.sin(a) * (w + more), y - Math.cos(a) * (w + more)];
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  });
  const end = spots[spots.length - 1];
  if (roundEnd) ctx.arc(end.x, end.y, end.w + more, end.a - Math.PI / 2, end.a + Math.PI / 2);
  for (let i = spots.length - 1; i >= 0; i--) {
    const { x, y, w, a } = spots[i];
    ctx.lineTo(x - Math.sin(a) * (w + more), y + Math.cos(a) * (w + more));
  }
  const start = spots[0];
  if (roundStart) ctx.arc(start.x, start.y, start.w + more, start.a + Math.PI / 2, start.a + Math.PI * 1.5);
  ctx.closePath();
}

type Paint = string | CanvasGradient;

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.03,
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor));
    ctx.restore();
  }
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.1 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
    ctx.fill();
  }
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceStraight(ctx, points), rim);
  }
  blob(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim, edge);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), 0);
  }
  /** Many small discs of one colour */
  dots(color: Paint, r: number, spots: readonly Dot[]) {
    this.form(
      color,
      (ctx) => {
        for (const [x, y] of spots) {
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, TAU);
        }
      },
      0,
    );
  }
  facet(color: Paint, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths along the line, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 70 ? 7 : 4);
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = deep(look, color, 0.72);
      ctx.beginPath();
      traceLimb(ctx, spots, Math.max(rim, 1.1 / pixel) / 2);
      ctx.fill();
    }
    ctx.fillStyle = flatColor ?? color;
    ctx.beginPath();
    traceLimb(ctx, spots);
    ctx.fill();
  }
  line(color: Paint, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))));
  }
  /** Many short lines of one colour */
  lines(color: Paint, width: number, list: readonly (readonly [Dot, Dot])[]) {
    this.stroke(color, width, (ctx) => {
      for (const [from, to] of list) {
        ctx.moveTo(...from);
        ctx.lineTo(...to);
      }
    });
  }
  curve(color: Paint, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: Paint, width: number, x: number, y: number, r: number, from: number, to: number) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: Paint, width: number, trace: (ctx: Ctx) => void) {
    const { ctx } = this;
    ctx.strokeStyle = this.flatColor ?? color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  clip(trace: (ctx: Ctx) => void, draw: () => void, rule: CanvasFillRule = 'nonzero') {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip(rule);
    draw();
    ctx.restore();
  }
}

interface Kit {
  brights: readonly string[];
  green: string;
  dark: string;
  cream: string;
  red: string;
  gold: string;
  blue: string;
  wood: string;
}

// ── Leaves ──────────────────────────────────────────────────────────────────

interface Vein {
  from: Dot;
  to: Dot;
  width: number;
}
interface Leaf {
  /** Stem at (0, 1), tip near (0, -1) */
  outline: Dot[];
  veins: Vein[];
  /** Half axes of the ellipse that a guest can walk along */
  walk: Dot;
}


/** A smooth closed line as many short steps */
function dense(points: readonly Dot[], steps: number): Dot[] {
  const n = points.length;
  const result: Dot[] = [];
  for (let i = 0; i < n; i++) {
    const [a, b, c, d] = [points[(i - 1 + n) % n], points[i], points[(i + 1) % n], points[(i + 2) % n]];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      result.push([spline(0), spline(1)]);
    }
  }
  return result;
}
/** Side veins of a long leaf: they leave the midrib in pairs and point to the tip. */
const feathered = (count: number, reach: (t: number) => number, rise = 0.3): Vein[] => [
  { from: [0, 1.02], to: [0, -0.92], width: 0.05 },
  ...Array.from({ length: count }, (_, i) => (i + 0.6) / count).flatMap((t) => [-1, 1].map((s): Vein => ({ from: [0, 0.86 - t * 1.55], to: [s * reach(t), 0.86 - t * 1.55 - rise * (0.6 + reach(t))], width: 0.026 }))),
];
const fanned = (centre: Dot, angles: readonly number[], far: (a: number) => number): Vein[] => angles.map((a) => ({ from: centre, to: polar(centre[0], centre[1], far(a), a), width: 0.036 }));

const LEAVES: readonly (() => Leaf)[] = [
  // Beech
  () => ({ outline: dense(mirrored([[0, -1], [0.2, -0.82], [0.27, -0.74], [0.42, -0.5], [0.47, -0.42], [0.56, -0.14], [0.59, -0.05], [0.58, 0.22], [0.58, 0.31], [0.46, 0.58], [0.42, 0.66], [0.2, 0.88], [0, 0.96]]), 5), veins: feathered(7, (t) => 0.52 * Math.sin((0.12 + t * 0.8) * Math.PI)), walk: [0.58, 0.96] }),
  // Lime
  () => ({ outline: dense(mirrored([[0, -1.02], [0.12, -0.78], [0.4, -0.52], [0.66, -0.16], [0.74, 0.24], [0.6, 0.62], [0.32, 0.8], [0.1, 0.74], [0, 0.62]]), 7), veins: feathered(5, (t) => 0.66 * Math.sin((0.24 + t * 0.7) * Math.PI) ** 0.8, 0.34), walk: [0.72, 0.92] }),
  // Oak
  () => ({ outline: dense(mirrored([[0, -1.02], [0.2, -0.97], [0.27, -0.8], [0.22, -0.66], [0.44, -0.62], [0.52, -0.44], [0.33, -0.28], [0.54, -0.2], [0.63, 0], [0.4, 0.16], [0.5, 0.26], [0.52, 0.44], [0.28, 0.52], [0.3, 0.68], [0.16, 0.82], [0, 0.94]]), 5), veins: feathered(4, (t) => [0.3, 0.5, 0.48, 0.24][Math.min(3, Math.floor(t * 4))], 0.18), walk: [0.55, 0.96] }),
  // Maple
  () => {
    const lobes: readonly [number, number][] = [[-Math.PI / 2, 1.28], [-0.72, 1.12], [-Math.PI + 0.72, 1.12], [0.12, 0.8], [Math.PI - 0.12, 0.8]];
    const right: Dot[] = [[0, -1.02], [0.09, -0.74], [0.24, -0.62], [0.2, -0.36], [0.46, -0.56], [0.58, -0.44], [0.86, -0.5], [0.76, -0.24], [0.8, -0.08], [0.48, 0.1], [0.72, 0.18], [0.8, 0.38], [0.56, 0.44], [0.46, 0.6], [0.16, 0.5], [0, 0.56]];
    return { outline: dense(mirrored(right), 4), veins: [{ from: [0, 1.02], to: [0, 0.3], width: 0.05 }, ...fanned([0, 0.32], lobes.map(([a]) => a), (a) => (lobes.find(([b]) => b === a)?.[1] ?? 1) * 0.94)], walk: [0.7, 0.86] };
  },
  // Nasturtium
  () => ({ outline: dense(Array.from({ length: 18 }, (_, i): Dot => polar(0, -0.06, i % 2 ? 0.86 : 0.9, (i / 18) * TAU)), 6), veins: [{ from: [0, 1.02], to: [0, 0.1], width: 0.05 }, ...fanned([0, 0.06], Array.from({ length: 9 }, (_, i) => -Math.PI / 2 + (i / 9) * TAU), (a) => 0.84 - Math.sin(a) * 0.1)], walk: [0.86, 0.9] }),
  // Willow
  () => ({ outline: dense(mirrored([[0, -1.2], [0.14, -0.82], [0.27, -0.36], [0.31, 0.06], [0.26, 0.48], [0.12, 0.84], [0, 1]]), 8), veins: feathered(9, (t) => 0.28 * Math.sin((0.1 + t * 0.85) * Math.PI), 0.34), walk: [0.3, 1.08] }),
  // Ginkgo
  () => ({ outline: dense(mirrored([[0, -0.36], [0.06, -0.72], [0.26, -0.86], [0.42, -0.8], [0.58, -0.76], [0.74, -0.56], [0.9, -0.42], [0.96, -0.12], [0.6, 0.04], [0.28, 0.32], [0.06, 0.7], [0, 0.74]]), 6), veins: [{ from: [0, 1.02], to: [0, 0.6], width: 0.05 }, ...fanned([0, 0.62], [-2.72, -2.42, -2.14, -1.88, -1.26, -1.0, -0.72, -0.42], (a) => 1.36 - Math.abs(a + Math.PI / 2) * 0.24)], walk: [0.92, 0.72] }),
  // Chestnut
  () => {
    const angles = [-Math.PI / 2, -0.98, -2.16, -0.36, -2.78];
    const long = [1.5, 1.32, 1.32, 1.02, 1.02];

    const fingers = [4, 2, 0, 1, 3].flatMap((k): Dot[] => [polar(0, 0.5, 0.16, angles[k] - 0.26), polar(0, 0.5, long[k] * 0.62, angles[k] - 0.2), polar(0, 0.5, long[k] * 0.86, angles[k] - 0.13), polar(0, 0.5, long[k], angles[k]), polar(0, 0.5, long[k] * 0.86, angles[k] + 0.13), polar(0, 0.5, long[k] * 0.62, angles[k] + 0.2), polar(0, 0.5, 0.16, angles[k] + 0.26)]);
    return { outline: dense([...fingers, [0, 0.6]], 5), veins: [{ from: [0, 1.02], to: [0, 0.5], width: 0.05 }, ...angles.map((a, k): Vein => ({ from: [0, 0.5], to: polar(0, 0.5, long[k] * 0.93, a), width: 0.036 }))], walk: [0.82, 0.98] };
  },
];

const segmentDistance = ([x, y]: Dot, a: Dot, b: Dot) => {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const t = clamp01(((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1));
  return Math.hypot(x - a[0] - dx * t, y - a[1] - dy * t);
};
function inside([x, y]: Dot, outline: readonly Dot[]): boolean {
  let odd = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const [[ax, ay], [bx, by]] = [outline[i], outline[j]];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) odd = !odd;
  }
  return odd;
}

/** Small round tooth marks along a line, bulging to one side of its direction */
function nibble(points: readonly Dot[], tooth: number, side = 1): Dot[] {
  const result: Dot[] = [];
  let from = points[0];
  let far = 0;
  for (let i = 1; i < points.length; i++) {
    far += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    if (far < tooth && i < points.length - 1) continue;
    const to = points[i];
    const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
    result.push(from);
    for (const t of [0.12, 0.3, 0.5, 0.7, 0.88]) {
      const out = Math.sin(t * Math.PI) ** 0.7 * 0.24 * side;
      result.push([from[0] + dx * t + dy * out, from[1] + dy * t - dx * out]);
    }
    from = to;
    far = 0;
  }
  result.push(from);
  return result;
}

interface Eaten {
  outline: Dot[];
  holes: Dot[][];
  /** The largest hole: centre and radius */
  window?: { x: number; y: number; r: number; path: Dot[] };
}

/** Eat holes and bites into a leaf. Holes stop at the veins, because those are tough. */
function eat(leaf: Leaf, rand: Rand, appetite: number, bites: readonly number[], fine: number): Eaten {
  let { outline } = leaf;
  // Bites into the rim, at the given places along the walk
  for (const angle of bites) {
    const [size] = rolls(rand, 1);
    const spot: Dot = [Math.cos(angle) * leaf.walk[0], Math.sin(angle) * leaf.walk[1] * 0.98];
    let nearest = 0;
    outline.forEach((point, i) => {
      if (Math.hypot(point[0] - spot[0], point[1] - spot[1]) < Math.hypot(outline[nearest][0] - spot[0], outline[nearest][1] - spot[1])) nearest = i;
    });
    const centre = outline[nearest];
    const reach = mix(0.17, 0.32, size) * mix(0.75, 1.1, appetite);
    const near = (i: number) => {
      const point = outline[mod(i, outline.length)];
      return Math.hypot(point[0] - centre[0], point[1] - centre[1]) < reach;
    };
    let [a, b] = [nearest, nearest];
    while (near(a - 1) && nearest - a < outline.length / 3) a--;
    while (near(b + 1) && b - nearest < outline.length / 3) b++;
    const [enter, leave] = [outline[mod(a - 1, outline.length)], outline[mod(b + 1, outline.length)]];
    const [from, to] = [Math.atan2(enter[1] - centre[1], enter[0] - centre[0]), Math.atan2(leave[1] - centre[1], leave[0] - centre[0])];
    // Turn through the inside of the leaf
    let turn = mod(to - from, TAU);
    if (!inside(polar(centre[0], centre[1], reach * 0.8, from + turn / 2), leaf.outline)) turn -= TAU;
    const arc: Dot[] = Array.from({ length: 23 }, (_, i) => {
      const t = i / 22;
      const wobble = 1 + Math.sin(t * 9 + size * 20) * 0.09;
      const heading = from + turn * t;
      let r = reach * wobble;
      const rib = leaf.veins[0];
      while (r > reach * 0.35 && segmentDistance(polar(centre[0], centre[1], r, heading), rib.from, rib.to) < 0.06) r *= 0.9;
      return polar(centre[0], centre[1], r, heading);
    });
    const dent = nibble(arc, 0.1, Math.sign(turn));
    const rest = Array.from({ length: outline.length - (b - a + 1) }, (_, i) => outline[mod(b + 1 + i, outline.length)]);
    outline = [...rest, ...dent];
  }

  const holes: Dot[][] = [];
  let best: Eaten['window'];
  const taken: { x: number; y: number; r: number }[] = [];
  const wanted = Math.round(mix(2, 34, appetite) * fine);
  const [heartX, heartY] = rolls(rand, 2);
  for (let i = 0; i < 70; i++) {
    const [rx, ry, big, turnRoll] = rolls(rand, 4);
    if (holes.length >= wanted) continue;
    const centre: Dot = [(rx - 0.5) * 1.7, (ry - 0.5) * 1.9];
    // Lace on one side, whole leaf on the other
    const hunger = 1 - Math.hypot(centre[0] - (heartX - 0.5) * 0.8, centre[1] - (heartY - 0.6) * 1.1) * 0.55;
    const top = mix(0.07, 0.3, big * big * (0.4 + appetite * 0.7)) * mix(0.75, 1.15, hunger);
    if (hunger < 0.25 || !inside(centre, outline)) continue;
    const free = (point: Dot) => {
      if (!inside(point, outline)) return false;
      for (const { from, to, width } of leaf.veins) if (segmentDistance(point, from, to) < width * 0.5 + 0.026) return false;
      for (const { x, y, r } of taken) if (Math.hypot(point[0] - x, point[1] - y) < r + 0.035) return false;
      return true;
    };
    if (!free(centre)) continue;
    const rays = 26;
    const radii = Array.from({ length: rays }, (_, k) => {
      const a = turnRoll * TAU + (k / rays) * TAU;
      let r = 0;
      while (r < top && free(polar(centre[0], centre[1], r + 0.05, a))) r += 0.02;
      return r;
    });
    const smooth = radii.map((r, k) => Math.min(r + 0.012, (radii[mod(k - 1, rays)] + r * 2 + radii[(k + 1) % rays]) / 4));
    const area = smooth.reduce((sum, r) => sum + r, 0) / rays;
    if (area < 0.042) continue;
    // Small holes are plain and round, large ones show the bites.
    const ringOf = smooth.map((r, k): Dot => polar(centre[0], centre[1], area < 0.1 ? mix(r, Math.min(...smooth), 0.7) : Math.max(0.03, r), turnRoll * TAU + (k / rays) * TAU));
    const path = area < 0.1 ? ringOf : nibble([...ringOf, ringOf[0]], Math.max(0.085, area * 0.5));
    holes.push(path);
    taken.push({ x: centre[0], y: centre[1], r: Math.max(...smooth) });
    if (area > 0.135 && (!best || area > best.r)) best = { x: centre[0], y: centre[1], r: area, path };
  }
  return { outline, holes, window: best };
}

function drawLeaf(pen: Pen, leaf: Leaf, eaten: Eaten, color: string, shadow: string | undefined, behind?: () => void) {
  const { look } = pen;
  const trace = (c: Ctx) => {
    for (const path of [eaten.outline, ...eaten.holes]) traceStraight(c, path);
  };
  const { ctx } = pen;
  if (shadow) {
    ctx.save();
    ctx.translate(0.05, 0.075);
    ctx.beginPath();
    trace(ctx);
    ctx.fillStyle = shadow;
    ctx.fill('evenodd');
    ctx.restore();
  }
  behind?.();
  pen.limb(deep(look, color, 0.25), [[0.03, 1.2], [0, 1.06], [0, 0.86]], [0.04, 0.026, 0.024]);
  ctx.beginPath();
  trace(ctx);
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(0.03, 1.8 / pen.pixel);
  ctx.strokeStyle = deep(look, color, 0.66);
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill('evenodd');
  pen.clip(trace, () => {
    // One half lies in the shade
    pen.facet(withAlpha(look.ink, 0.13), [0, -1.4], [1.3, -1.4], [1.3, 1.3], [0, 1.3]);
    const pale = light(look, color, 0.42);
    for (const { from, to, width } of leaf.veins) pen.curve(pale, width, [from, [mix(from[0], to[0], 0.55), mix(from[1], to[1], 0.5) + 0.012], to]);
    if (pen.pixel > 90) {
      const small: [Dot, Dot][] = leaf.veins.slice(1).flatMap(({ from, to }) => [0.35, 0.6, 0.82].flatMap((t) => [-1, 1].map((s): [Dot, Dot] => {
        const [x, y] = between(from, to, t);
        const a = Math.atan2(to[1] - from[1], to[0] - from[0]) + s * 0.8;
        return [[x, y], polar(x, y, 0.1 * (1.2 - t * 0.5), a)];
      })));
      pen.lines(lerpColor(color, pale, 0.6), 0.01, small);
    }
    // Fresh edges are paler
    pen.stroke(light(look, color, 0.4), 0.02, trace);
  }, 'evenodd');
}

// ── Guests ──────────────────────────────────────────────────────────────────

type Skin = 'bands' | 'spots' | 'hairy' | 'horned' | 'thorny' | 'striped' | 'tufts' | 'eyed' | 'checks' | 'plain';
const SKINS: readonly Skin[] = ['bands', 'spots', 'hairy', 'horned', 'striped', 'thorny', 'eyed', 'tufts', 'checks', 'plain'];
interface Guest {
  skin: Skin;
  color: string;
  other: string;
  accent: string;
  mood: 'open' | 'happy' | 'chew' | 'asleep';
  wear: number;
}

const FACE = 1.28;
function drawFace(pen: Pen, kit: Kit, guest: Guest, x: number, y: number, r: number, turn: number, flip: boolean) {
  pen.at(x, y, r * FACE, (face) => {
    const { look } = face;
    const { color, skin, accent, mood, wear } = guest;
    const head = skin === 'hairy' || skin === 'tufts' ? deep(look, color, 0.55) : light(look, color, 0.12);
    const mark = contrastingColor(head, [look.ink, look.pale], 3);
    // Feelers, horns or tufts
    for (const s of [-0.35, 0.3]) {
      if (skin === 'tufts') for (const d of [-0.12, 0, 0.12]) face.line(accent, 0.09, [s, -0.7], [s * 2 + d, -1.75]);
      else face.curve(deep(look, color, 0.6), 0.12, [[s, -0.75], [s * 1.35, -1.2], [s * 2 + 0.1, -1.45]]);
      face.ball(accent, s * 2 + 0.1, skin === 'tufts' ? -1.7 : -1.48, 0.17, 0.17, 0, 0.08);
    }
    face.ball(head, 0, 0, 1, 0.96, 0, 0.14);
    face.disc(light(look, head, 0.3), -0.36, -0.5, 0.26, 0.16, -0.5);
    for (const [ex, er] of [[-0.12, 0.27], [0.5, 0.25]]) {
      if (mood === 'asleep') face.arc(mark, 0.1, ex, -0.12, er * 0.75, 0.3, 2.84);
      else if (mood === 'happy') face.arc(mark, 0.1, ex, 0.02, er * 0.75, Math.PI * 1.1, Math.PI * 1.9);
      else {
        face.ball(look.pale, ex, -0.12, er, er * 1.1, 0, 0.06);
        face.disc(look.ink, ex + 0.07, -0.08, er * 0.55);
        face.disc(look.pale, ex + 0.12, -0.19, er * 0.2);
      }
      if (wear < 0.12) face.stroke(kit.dark, 0.08, (c) => c.arc(ex, -0.12, er * 1.2, 0, TAU));
    }
    face.disc(withAlpha(kit.red, 0.5), -0.44, 0.3, 0.17, 0.12);
    if (mood === 'chew') {
      face.ball(look.ink, 0.36, 0.42, 0.2, 0.17, 0, 0);
      face.disc(kit.green, 0.44, 0.38, 0.13, 0.09);
    } else face.arc(mark, 0.1, 0.22, 0.24, 0.3, 0.35, 2.6);
    if (wear > 0.8) {
      face.blob(kit.red, [[-0.75, -0.72], [-0.5, -1.2], [0.1, -1.3], [0.55, -0.98], [0.62, -0.66], [0, -0.86]], 0.1);
      face.ball(kit.red, -0.05, -1.36, 0.13, 0.13, 0, 0.08);
    }
  }, turn, flip);
}

/** Round segments along a line. `feet` tells on which side of the line the ground is. */
function drawCaterpillar(pen: Pen, kit: Kit, guest: Guest, points: readonly Dot[], r: number, feet: number, faceTurn = 0) {
  const { look } = pen;
  const { skin, color, other, accent } = guest;
  const fine = sampleLimb(points, [r], 14);
  const lengths = [0];
  for (let i = 1; i < fine.length; i++) lengths.push(lengths[i - 1] + Math.hypot(fine[i].x - fine[i - 1].x, fine[i].y - fine[i - 1].y));
  const total = lengths[lengths.length - 1];
  const count = Math.max(5, Math.round(total / (r * 1.12)));
  const body = Array.from({ length: count + 1 }, (_, i) => {
    let k = lengths.findIndex((far) => far >= (i / count) * total - 1e-6);
    if (k < 0) k = fine.length - 1;
    return { ...fine[k], w: r * mix(0.72, 1, Math.min(1, i / 2.5)) };
  });
  const detail = pen.pixel * r > 5;
  const out = (spot: Spot, far: number, along = 0): Dot => [spot.x + Math.sin(spot.a) * feet * far + Math.cos(spot.a) * along, spot.y - Math.cos(spot.a) * feet * far + Math.sin(spot.a) * along];
  const shoe = deep(look, color, 0.5);
  body.forEach((spot, i) => {
    if (i === count) return;
    // Small feet towards the ground: real legs in front, stubby ones behind
    const back = i < count - 3;
    if (!(back && i % 2 === 0)) pen.limb(shoe, [out(spot, -spot.w * 0.7), out(spot, -spot.w * (back ? 1.3 : 1.42), spot.w * 0.12)], [spot.w * (back ? 0.3 : 0.17), spot.w * (back ? 0.26 : 0.12)], r * 0.12);
  });
  if (skin === 'hairy' && detail) for (const [i, spot] of body.entries()) pen.lines(i % 2 ? other : color, r * 0.13, Array.from({ length: 7 }, (_, k): [Dot, Dot] => {
    const a = spot.a - (Math.PI / 2) * feet + (k - 3) * 0.42;
    return [[spot.x, spot.y], polar(spot.x, spot.y, spot.w * (1.75 + ((k + i) % 3) * 0.2), a)];
  }));
  if (skin === 'horned') pen.limb(accent, [out(body[0], body[0].w * 0.6), out(body[0], r * 1.7, -r * 0.6), out(body[0], r * 2.5, -r * 1.5)], [r * 0.3, r * 0.2, r * 0.05]);
  for (const [i, spot] of body.entries()) {
    if (i === count) continue;
    const { x, y, w, a } = spot;
    const tone = skin === 'bands' ? [color, other, accent][i % 3] : skin === 'checks' && i % 2 ? other : color;
    if (skin === 'thorny' && detail) for (const lean of [-0.5, 0.5]) pen.poly(accent, [out(spot, w * 0.8, w * (lean - 0.22)), out(spot, w * 1.65, w * lean * 1.5), out(spot, w * 0.8, w * (lean + 0.22))], r * 0.1);
    pen.ball(tone, x, y, w * 0.94, w, a, r * 0.16);
    if (!detail) continue;
    pen.clip((c) => c.ellipse(x, y, w * 0.94, w, a, 0, TAU), () => {
      pen.disc(withAlpha(look.ink, 0.13), ...out(spot, -w * 0.8), w * 1.1, w * 0.62, a);
      if (skin === 'spots') {
        pen.disc(other, ...out(spot, w * 0.16), w * 0.42);
        pen.disc(accent, ...out(spot, w * 0.16), w * 0.18);
      } else if (skin === 'striped') {
        pen.disc(other, ...out(spot, w * 0.6), w * 1.2, w * 0.17, a);
        pen.disc(accent, ...out(spot, w * 0.02), w * 1.2, w * 0.14, a);
      } else if (skin === 'horned') pen.line(kit.cream, w * 0.2, out(spot, -w * 0.5, w * 0.6), out(spot, w * 0.75, -w * 0.5));
      else if (skin === 'checks') pen.disc(i % 2 ? color : other, ...out(spot, w * 0.45), w * 0.36, w * 0.3, a);
      else if (skin === 'thorny') pen.disc(other, ...out(spot, -w * 0.1), w * 0.24);
      else if (skin === 'eyed') pen.disc(light(look, color, 0.4), ...out(spot, w * 0.62), w * 0.7, w * 0.24, a);
      else if (skin === 'plain') pen.dots(other, w * 0.11, [out(spot, w * 0.36, w * 0.3), out(spot, w * 0.5, -w * 0.25), out(spot, w * 0.02, 0)]);
      pen.disc(withAlpha(look.pale, 0.36), ...out(spot, w * 0.62, -w * 0.15), w * 0.38, w * 0.16, a);
    });
    if (skin === 'tufts' && i % 2 === 1 && i < count - 1) for (const d of [-0.28, 0, 0.28]) pen.limb(accent, [out(spot, w * 0.6, w * d), out(spot, w * 1.75, w * d * 2)], [w * 0.2, w * 0.13], r * 0.1);
    // False eyes to scare the birds
    if (skin === 'eyed' && i === count - 1) {
      pen.disc(look.pale, ...out(spot, w * 0.2), w * 0.52);
      pen.disc(accent, ...out(spot, w * 0.2), w * 0.4);
      pen.disc(look.ink, ...out(spot, w * 0.2), w * 0.24);
    }
  }
  const last = body[count];
  const [hx, hy] = out(last, r * 0.3, r * 0.1);
  drawFace(pen, kit, guest, hx, hy, r, (feet > 0 ? last.a : last.a + Math.PI) + faceTurn, feet < 0);
}

// ── The house ───────────────────────────────────────────────────────────────

function drawCup(pen: Pen, kit: Kit, color: string, x: number, y: number, s: number) {
  pen.at(x, y, s, (cup) => {
    cup.ball(light(cup.look, color, 0.4), 0, 0.02, 0.74, 0.14, 0, 0.06);
    cup.stroke(deep(cup.look, color, 0.6), 0.22, (c) => c.arc(0.5, -0.42, 0.2, -1.3, 1.6));
    cup.stroke(color, 0.12, (c) => c.arc(0.5, -0.42, 0.2, -1.3, 1.6));
    cup.form(color, (c) => {
      c.moveTo(-0.5, -0.72);
      c.bezierCurveTo(-0.5, -0.1, -0.25, 0, 0, 0);
      c.bezierCurveTo(0.25, 0, 0.5, -0.1, 0.5, -0.72);
      c.closePath();
    }, 0.07);
    cup.ball(light(cup.look, kit.green, 0.25), 0, -0.72, 0.5, 0.12, 0, 0.06);
    cup.dots(kit.cream, 0.08, [[-0.24, -0.4], [0.02, -0.3], [0.26, -0.42]]);
  });
}

/** Six arms, six orders */
function drawWaiter(pen: Pen, kit: Kit, guest: Guest) {
  const { look } = pen;
  const arm = (from: Dot, bend: Dot, hand: Dot) => {
    pen.limb(deep(look, guest.color, 0.4), [from, bend, hand], [0.045, 0.036, 0.03], 0.022);
    pen.disc(kit.cream, ...hand, 0.05);
  };
  // Tray high up on the right, notes on the left
  arm([0.16, -0.2], [0.5, -0.14], [0.56, -0.5]);
  pen.box(kit.gold, 0.26, -0.6, 0.62, 0.06, 0.03, 0.022);
  drawCup(pen, kit, kit.red, 0.42, -0.62, 0.2);
  pen.at(0.72, -0.72, 0.15, (own) => {
    own.blob(kit.green, [[0, -0.9], [0.5, -0.3], [0.4, 0.5], [0, 0.75], [-0.4, 0.5], [-0.5, -0.3]], 0.09);
    own.line(light(look, kit.green, 0.5), 0.09, [0, 0.6], [0, -0.6]);
  }, 0.3);
  arm([-0.16, -0.2], [-0.48, -0.24], [-0.52, -0.46]);
  drawCup(pen, kit, kit.blue, -0.55, -0.5, 0.21);
  arm([0.18, 0.12], [0.42, 0.18], [0.52, 0.0]);
  pen.box(kit.cream, 0.47, -0.14, 0.2, 0.25, 0.015, 0.022);
  pen.lines(kit.dark, 0.014, [-0.06, 0, 0.06].map((dy): [Dot, Dot] => [[0.51, dy - 0.02], [0.63, dy - 0.02]]));
  arm([-0.18, 0.12], [-0.42, 0.24], [-0.5, 0.08]);
  pen.line(kit.wood, 0.035, [-0.56, 0.2], [-0.46, -0.06]);
  drawCaterpillar(pen, kit, { ...guest, mood: 'happy', wear: 0.5 }, [[-0.42, 0.86], [-0.18, 0.9], [0.02, 0.76], [0.02, 0.4], [0, 0.05], [0.02, -0.34]], 0.2, -1, Math.PI / 2);
  // Apron and bow tie
  pen.blob(kit.cream, [[-0.16, 0.12], [0.18, 0.12], [0.22, 0.4], [0.16, 0.66], [-0.12, 0.66], [-0.18, 0.4]], 0.022);
  pen.box(kit.cream, -0.08, 0.34, 0.2, 0.14, 0.03, 0.016);
  for (const s of [-1, 1]) pen.poly(kit.red, [[0.01, -0.06], [s * 0.15 + 0.01, -0.14], [s * 0.15 + 0.01, 0.02]], 0.022);
  pen.ball(kit.red, 0.01, -0.06, 0.036, 0.036, 0, 0.018);
  arm([0.16, 0.42], [0.36, 0.52], [0.4, 0.36]);
  pen.form(kit.gold, (c) => {
    c.arc(0.42, 0.3, 0.09, Math.PI, 0);
    c.closePath();
  }, 0.02);
  pen.disc(kit.dark, 0.42, 0.2, 0.02);
  arm([-0.16, 0.42], [-0.36, 0.52], [-0.4, 0.4]);
  pen.poly(kit.red, [[-0.44, 0.4], [-0.32, 0.4], [-0.34, 0.66], [-0.4, 0.62], [-0.47, 0.68]], 0.018);
}

/** A butterfly in an armchair thinks of its youth. */
function drawRegular(pen: Pen, kit: Kit, guest: Guest) {
  const { look } = pen;
  const chair = distinct(guest.color, [kit.red, kit.blue, kit.gold], 100);
  const wing = guest.color;
  for (const x of [-0.38, 0.38]) pen.limb(kit.wood, [[x, 0.8], [x * 1.1, 0.96]], [0.05, 0.035], 0.022);
  pen.blob(chair, [[-0.42, 0.3], [-0.5, -0.12], [-0.36, -0.4], [0, -0.48], [0.36, -0.4], [0.5, -0.12], [0.42, 0.3]], 0.025);
  for (const s of [-1, 1]) {
    pen.blob(wing, [[s * 0.03, 0.02], [s * 0.2, -0.36], [s * 0.6, -0.66], [s * 0.84, -0.44], [s * 0.68, -0.08], [s * 0.3, 0.12]], 0.025);
    pen.blob(guest.other, [[s * 0.03, 0.1], [s * 0.4, 0.06], [s * 0.64, 0.24], [s * 0.52, 0.52], [s * 0.2, 0.42]], 0.025);
    pen.disc(guest.other, s * 0.58, -0.38, 0.13, 0.12);
    pen.disc(look.ink, s * 0.58, -0.38, 0.06);
    pen.disc(kit.cream, s * 0.42, 0.28, 0.08);
    pen.dots(kit.cream, 0.025, [[s * 0.74, -0.52], [s * 0.78, -0.4], [s * 0.72, -0.27]]);
  }
  pen.box(chair, -0.44, 0.48, 0.88, 0.34, 0.1, 0.025);
  pen.limb(deep(look, wing, 0.55), [[0, -0.12], [0, 0.2], [0.02, 0.56]], [0.1, 0.11, 0.06], 0.022);
  for (const s of [-1, 1]) {
    pen.box(light(look, chair, 0.12), s < 0 ? -0.58 : 0.38, 0.24, 0.2, 0.56, 0.09, 0.025);
    pen.limb(deep(look, wing, 0.55), [[s * 0.07, 0.1], [s * 0.24, 0.24], [s * 0.4, 0.2]], [0.026, 0.022, 0.022], 0.016);
    pen.limb(deep(look, wing, 0.55), [[s * 0.05, 0.54], [s * 0.18, 0.6], [s * 0.2, 0.86]], [0.03, 0.026, 0.026], 0.016);
  }
  drawFace(pen, kit, { ...guest, skin: 'plain', color: light(look, wing, 0.2), mood: 'happy', wear: 0.05 }, 0, -0.28, 0.17, 0, false);
  // The memory
  pen.dots(kit.cream, 0.035, [[0.26, -0.72]]);
  pen.dots(kit.cream, 0.05, [[0.36, -0.86]]);
  pen.blob(kit.cream, [[-0.62, -1.16], [-0.4, -1.42], [0, -1.36], [0.36, -1.44], [0.66, -1.2], [0.52, -0.96], [0.14, -0.98], [-0.2, -0.94], [-0.52, -0.96]], 0.02);
  drawCaterpillar(pen, kit, { ...guest, mood: 'open', wear: 0.5 }, [[-0.42, -1.1], [-0.2, -1.12], [0, -1.18], [0.2, -1.14]], 0.09, 1);
}

/** Today's leaves, with a bite where the taste is best */
function drawMenu(pen: Pen, kit: Kit, rand: Rand, leaves: readonly string[]) {
  const { look } = pen;
  for (const s of [-1, 1]) pen.limb(kit.wood, [[s * 0.44, -0.6], [s * 0.6, 0.98]], [0.045, 0.045], 0.024);
  pen.box(kit.wood, -0.62, -0.96, 1.24, 1.62, 0.07, 0.03);
  const board = deep(look, kit.green, look.single ? 0.8 : 0.66);
  pen.flat(board, -0.53, -0.87, 1.06, 1.44, 0.03);
  const kinds = rolls(rand, 6);
  for (let i = 0; i < 6; i++) {
    const [x, y] = [i % 2 ? 0.25 : -0.27, -0.6 + Math.floor(i / 2) * 0.42];
    const leaf = LEAVES[(Math.floor(kinds[0] * 8) + i) % LEAVES.length]();
    pen.at(x - 0.08, y, 0.17, (own) => drawLeaf(own, { ...leaf, veins: leaf.veins.slice(0, 1) }, { outline: leaf.outline, holes: [] }, leaves[Math.floor(kinds[i] * leaves.length)], undefined), 0.35);
    // The price in dewdrops
    pen.dots(light(look, kit.blue, 0.4), 0.028, Array.from({ length: 1 + Math.floor(kinds[i] * 3) }, (_, k): Dot => [x + 0.14, y - 0.09 + k * 0.085]));
  }
  pen.disc(light(look, kit.gold, 0.2), 0, -1.0, 0.09, 0.09);
}

/** A row of tiny boots, one pair for each pair of feet */
function drawBoots(pen: Pen, kit: Kit, color: string, count: number) {
  for (let i = 0; i < count; i++) {
    const x = -0.92 + (i / (count - 1)) * 1.62;
    pen.at(x, 0.42 - (i % 2) * 0.05, 0.66, (boot) => {
      boot.blob(i % 4 < 2 ? color : kit.gold, [[-0.17, -1], [0.17, -1], [0.18, -0.42], [0.42, -0.34], [0.52, -0.16], [0.46, 0], [0.1, 0.01], [-0.18, 0]], 0.09);
      boot.box(kit.cream, -0.22, -1.1, 0.44, 0.2, 0.08, 0.08);
      boot.line(withAlpha(boot.look.pale, 0.6), 0.07, [-0.06, -0.78], [-0.06, -0.4]);
      boot.box(kit.dark, -0.2, -0.05, 0.7, 0.1, 0.03, 0);
    });
  }
}

/** Do not disturb */
function drawCocoon(pen: Pen, kit: Kit, color: string) {
  const { look } = pen;
  pen.limb(kit.wood, [[-0.9, -0.86], [-0.1, -0.98], [0.9, -0.84]], [0.05, 0.055, 0.04], 0.03);
  pen.line(kit.cream, 0.03, [0, -0.94], [0, -0.7]);
  pen.blob(color, [[0, -0.76], [0.3, -0.5], [0.4, 0], [0.26, 0.56], [0, 0.92], [-0.26, 0.56], [-0.4, 0], [-0.3, -0.5]], 0.05);
  pen.clip((c) => traceSmooth(c, [[0, -0.76], [0.3, -0.5], [0.4, 0], [0.26, 0.56], [0, 0.92], [-0.26, 0.56], [-0.4, 0], [-0.3, -0.5]]), () => {
    for (let i = 0; i < 6; i++) pen.curve(deep(look, color, 0.22), 0.035, [[-0.45, -0.4 + i * 0.24], [0, -0.3 + i * 0.24], [0.45, -0.44 + i * 0.24]]);
    pen.disc(withAlpha(look.pale, 0.35), -0.16, -0.1, 0.07, 0.4, 0.1);
  });
  for (const s of [-1, 1]) pen.arc(look.ink, 0.04, s * 0.13, -0.18, 0.07, 0.3, 2.84);
  pen.arc(look.ink, 0.035, 0, -0.02, 0.06, 0.3, 2.84);
}

function drawBlossom(pen: Pen, kit: Kit, color: string) {
  for (let i = 0; i < 6; i++) pen.ball(color, ...polar(0, 0, 0.55, (i / 6) * TAU), 0.4, 0.26, (i / 6) * TAU, 0.06);
  pen.ball(kit.gold, 0, 0, 0.27, 0.27, 0, 0.05);
}

// scheme-mode: semantic — leaves in greens and all bright colours, guests in contrasting ones, the ground is a tint of the background
export const caterpillarLeafCafe: PatternGenerator = {
  name: 'caterpillar-leaf-cafe',
  displayName: 'Caterpillar Leaf Cafe',
  description:
    'Caterpillars with spots, stripes, hairs and horns eat their way through a cafe of leaves: round holes, lace edges, a menu of eight leaf types, waiters with six arms, a row of tiny boots and a butterfly who remembers it all.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const leafSize = getParam(options, paramDefs, 'leafSize');
    const appetite = getParam(options, paramDefs, 'appetite');
    const guests = getParam(options, paramDefs, 'guests');
    // Leaves shrink more slowly than the slider grows, so holes stay visible. An oversampled canvas keeps their size.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.75 * getOversampleScale(options);
    const unit = Math.min(width, height) / granularity;

    const look = lookOf(bg, fgColors);
    const { brights, night, single, ink, pale } = look;
    const place = forkPlaces(rand);
    const [startLeaf, startSkin, startExtra, tint] = rolls(place(0), 4);
    const greenHue = nearestHue(brights, 130);
    const ground = night ? lerpColor(ink, toned(look, greenHue, 0.3), 0.3) : lerpColor(bg, tint < 0.5 ? greenHue : nearestHue(brights, 45), 0.16);
    const far = lerpColor(ground, toned(look, greenHue, night ? 0.34 : 0.5), night ? 0.32 : 0.26);
    const kit: Kit = {
      brights: brights.map((color) => toned(look, color, night ? 0.62 : 0.5)),
      green: toned(look, greenHue, night ? 0.56 : 0.42),
      dark: lerpColor(ink, pale, 0.04),
      cream: lerpColor(pale, nearestHue(brights, 45), 0.05),
      red: near(look, 6, 0.46),
      gold: near(look, 45, 0.68),
      blue: near(look, 215, 0.5),
      wood: toned(look, lerpColor(nearestHue(brights, 38), nearestHue(brights, 14), 0.5), 0.34),
    };
    // Leaves are mostly green, with a few in the other colours.
    const greens = [kit.green, toned(look, lerpColor(greenHue, nearestHue(brights, 48), 0.4), night ? 0.66 : 0.55), toned(look, lerpColor(greenHue, nearestHue(brights, 200), 0.45), night ? 0.5 : 0.4)];
    const leaves = [greens[0], greens[1], pick(kit.brights, tint), greens[2], greens[0], pick(kit.brights, (tint + 0.45) % 1), greens[1]];

    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);

    // ── Leaves far behind, seen through the holes
    for (const { x, y, r, rotation, rand: own } of tossLayout(rand, { width, height, granularity, gap: -0.05, tiers: [{ radius: 0.24, jitter: 0.2 }, { radius: 0.13, jitter: 0.2 }] })) {
      const [kind, tone] = rolls(own, 2);
      const leaf = pick(LEAVES, kind)();
      const color = lerpColor(far, ground, tone * 0.5);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rotation);
      ctx.scale(r, r);
      const pen = new Pen(ctx, look, r, 0);
      pen.form(color, (c) => traceStraight(c, leaf.outline), 0);
      for (const { from, to, width: w } of leaf.veins) pen.line(lerpColor(color, ground, 0.55), w * 0.8, from, to);
      ctx.restore();
    }

    const guestOf = (index: number, own: Rand, leafColor: string): Guest => {
      const [a, b, c, wear] = rolls(own, 4);
      const color = distinct(leafColor, [a, a + 0.23, a + 0.46, a + 0.69].flatMap((roll) => [toned(look, pick(brights, roll % 1), 0.58), toned(look, pick(brights, roll % 1), 0.8)]).concat(kit.cream), 84);
      const pool = withoutColor(kit.brights, color);
      return {
        skin: SKINS[mod(index, SKINS.length)],
        color: single ? light(look, color, 0.4) : color,
        other: distinct(color, [toned(look, pick(pool, b), 0.76), toned(look, pick(pool, (b + 0.5) % 1), 0.24), kit.cream, ink], 120),
        accent: distinct(color, [toned(look, pick(pool, c), 0.62), kit.dark, kit.cream], 90),
        mood: b < 0.5 ? 'chew' : b < 0.75 ? 'open' : 'happy',
        wear,
      };
    };

    // ── Tables, staff and small things
    const shadow = withAlpha(ink, night ? 0.45 : 0.13);
    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: -0.016,
      tiers: [{ radius: 0.325 * leafSize, jitter: 0.08 }, { radius: 0.185 * leafSize, jitter: 0.08 }, { radius: 0.082, jitter: 0.15 }, { radius: 0.03, jitter: 0.2, fill: 0.27 }],
    });
    for (const { x, y, r, rotation, tier, rand: own } of items) {
      const [kindRoll, toneRoll, sideRoll, chance, turnRoll, extra] = rolls(own, 6);
      const upright = (turnRoll - 0.5) * 0.24;
      const boxed = (turn: number, size: number, draw: (pen: Pen) => void, rim = 0.024) => {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(turn);
        ctx.scale(sideRoll < 0.5 ? -size : size, size);
        draw(new Pen(ctx, look, size, rim));
        ctx.restore();
      };
      if (tier === 3) {
        // Crumbs and dew
        boxed(rotation, r, (pen) => kindRoll < 0.5
          ? pen.form(pick(greens, toneRoll), (c) => traceStraight(c, nibble(Array.from({ length: 13 }, (_, i): Dot => polar(0, 0, 0.62 + (i % 3) * 0.12, (i / 12) * TAU)), 0.4)), 0.12)
          : drawBlossom(pen, kit, pick(kit.brights, toneRoll)));
        continue;
      }
      if (tier === 2) {
        // More guests, fewer things that they have left behind
        const kind = extra < guests * 1.1 - 0.38 ? 3 + Math.floor(kindRoll * 2) : Math.floor(kindRoll * 3);
        const color = pick(kit.brights, toneRoll);
        const guest = guestOf(Math.floor(toneRoll * 10), own, ground);
        if (kind === 0) boxed(upright, r, (pen) => drawBoots(pen, kit, color, 6));
        else if (kind === 1) boxed(upright, r * 0.95, (pen) => drawCup(pen, kit, color, 0, 0.5, 1.2));
        else if (kind === 2) boxed(upright, r, (pen) => drawCocoon(pen, kit, light(look, color, 0.35)));
        else boxed(upright, r, (pen) => drawCaterpillar(pen, kit, guest, kind === 3 ? [[-0.8, 0.5], [-0.5, 0.44], [-0.1, -0.3], [0.2, 0.36], [0.5, 0.36]] : [[-0.8, 0.42], [-0.3, 0.36], [0.1, 0.42], [0.55, 0.3]], 0.25, 1));
        continue;
      }
      const index = Math.floor(kindRoll * 1000);
      if (tier === 1 && chance < 0.62) {
        const kind = (index + Math.floor(startExtra * 3)) % 3;
        const guest = guestOf(index + Math.floor(startSkin * 10), own, ground);
        if (kind === 0) boxed(upright, r * 0.95, (pen) => drawWaiter(pen, kit, guest));
        else if (kind === 1) boxed(upright, r * 0.86, (pen) => {
          ctx.translate(0, 0.24);
          drawRegular(pen, kit, guest);
        });
        else boxed(upright, r * 0.95, (pen) => drawMenu(pen, kit, own, leaves));
        continue;
      }
      const leaf = LEAVES[(index + Math.floor(startLeaf * LEAVES.length)) % LEAVES.length]();
      const color = pick(leaves, toneRoll);
      const guest = guestOf(index + Math.floor(startSkin * 10), own, color);
      const inner = guestOf(index + 3, own, color);
      const [second, meal] = rolls(own, 2);
      boxed(rotation, r * (tier ? 0.94 : 0.92), (pen) => {
        const right = mix(-0.9, 0.1, extra);
        const eaten = eat(leaf, place(1, index, Math.floor(meal * 1e6)), appetite, tier ? [right] : [right, right + 2.1, right + 3.5], Math.min(1, pen.pixel / 60));
        drawLeaf(pen, leaf, eaten, color, shadow, () => {
          // Somebody looks out of the largest hole.
          if (eaten.window && second < guests * 0.8) {
            const { x: wx, y: wy, r: wr, path } = eaten.window;
            pen.clip((c) => traceStraight(c, path), () => drawCaterpillar(pen, kit, { ...inner, wear: 0.5, mood: 'open' }, [[wx - 0.3, wy + 0.5], [wx - 0.12, wy + 0.3], [wx, wy + wr * 0.1]], Math.min(0.14, wr * 0.62), 1, Math.PI / 2 - rotation * (sideRoll < 0.5 ? -1 : 1) * 0.3));
          }
        });
        if (tier && extra > guests * 1.25 - 0.25) return;
        // The guest walks along the rim, towards the bite.
        const girth = tier ? 0.15 : 0.118;
        const steps = 7;
        const from = right + (tier ? 1.7 : 1.55);
        const rim = Array.from({ length: steps }, (_, i): Dot => {
          const a = mix(from, right + 0.3, i / (steps - 1));
          return [Math.cos(a) * (leaf.walk[0] + girth * 0.55), Math.sin(a) * (leaf.walk[1] + girth * 0.4)];
        });
        drawCaterpillar(pen, kit, guest, rim, girth, 1);
      });
    }
  },
};
