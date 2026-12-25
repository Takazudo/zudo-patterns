import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'hedgeSize', label: 'Hedge Size', type: 'slider', min: 0.85, max: 1.15, step: 0.01, defaultValue: 1 },
  { key: 'order', label: 'Order (how well it is clipped)', type: 'slider', min: 0.2, max: 1, step: 0.01, defaultValue: 0.85 },
  { key: 'escapes', label: 'Escapes', type: 'slider', min: 0.2, max: 1, step: 0.01, defaultValue: 0.55 },
  granularityParam({ min: 0.8 }),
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

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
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
  /** A smooth patch without a rim */
  patch(color: Paint, points: readonly Dot[]) {
    this.blob(color, points, 0);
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
  stone: string;
  clay: string;
  water: string;
  cream: string;
  red: string;
  gold: string;
  wood: string;
  /** 1 is clipped yesterday, 0 has not been clipped all summer */
  order: number;
}

// ── Leaves ──────────────────────────────────────────────────────────────────

const grain = (i: number, j: number) => mod(Math.sin(i * 127.1 + j * 311.7) * 43758.5453, 1);

/** Corners of a closed smooth outline at even distances */
function evenly(points: readonly Dot[], step: number, smooth = true): Dot[] {
  const dense: Dot[] = [];
  const n = points.length;
  points.forEach((b, i) => {
    const [a, c, d] = [points[(i + n - 1) % n], points[(i + 1) % n], points[(i + 2) % n]];
    for (let s = 0; s < 8; s++) {
      const t = s / 8;
      const at = (k: 0 | 1) => smooth ? 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t) : mix(b[k], c[k], t);
      dense.push([at(0), at(1)]);
    }
  });
  const result: Dot[] = [dense[0]];
  for (const [x, y] of dense) {
    const [px, py] = result[result.length - 1];
    if (Math.hypot(x - px, y - py) >= step) result.push([x, y]);
  }
  return result;
}

/** One clipped mass of small leaves: lit from the top left, dark below, with a leafy edge */
function bush(pen: Pen, kit: Kit, color: string, outline: readonly Dot[], smooth = true, seed = 1) {
  const { ctx, look, flatColor } = pen;
  const extent = (k: 0 | 1) => Math.max(...outline.map((dot) => dot[k])) - Math.min(...outline.map((dot) => dot[k]));
  const size = Math.min(extent(0), extent(1));
  const step = Math.max(Math.min(0.034, size * 0.16), 2.6 / pen.pixel);
  const rough = (mix(0.032, 0.007, kit.order) + step * 0.12) * Math.min(1, size / 0.22);
  const edge = evenly(outline, step, smooth);
  const n = edge.length;
  const leafy = edge.map(([x, y], i): Dot => {
    const [a, b] = [edge[(i + n - 1) % n], edge[(i + 1) % n]];
    const far = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const out = (i % 2 ? 1 : -0.35) * rough * (0.4 + grain(i, seed) * 1.2);
    return [x + ((b[1] - a[1]) / far) * out, y - ((b[0] - a[0]) / far) * out];
  });
  // Outlines may run either way round. Only the leaves on the edge notice.
  const [xs, ys] = [leafy.map(([x]) => x), leafy.map(([, y]) => y)];
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const trace = pen.pixel > 60 ? traceSmooth : traceStraight;
  pen.form(color, (c) => trace(c, leafy));
  if (flatColor) return;
  const slant = Math.min((x1 - x0) * 0.12, (y1 - y0) * 0.25);
  const shade = ctx.createLinearGradient((x0 + x1) / 2 - slant, y0, (x0 + x1) / 2 + slant, y1);
  shade.addColorStop(0, withAlpha(light(look, color, 0.4), 0.75));
  shade.addColorStop(0.38, withAlpha(color, 0));
  shade.addColorStop(1, withAlpha(deep(look, color, 0.62), 0.85));
  pen.clip((c) => trace(c, leafy), () => {
    pen.form(shade, (c) => c.rect(x0, y0, x1 - x0, y1 - y0), 0);
    const gap = Math.max(0.046, 3.6 / pen.pixel);
    const dabs: Dot[][][] = [[], []];
    for (let j = 0; j * gap < y1 - y0; j++) for (let i = 0; i * gap < x1 - x0; i++) {
      const [a, b, c] = [grain(i + seed, j), grain(j, i + seed + 9), grain(i * 3 + seed, j * 5 + 2)];
      const [x, y] = [x0 + (i + a) * gap, y0 + (j + b) * gap];
      const lit = 1 - (y - y0) / (y1 - y0) - ((x - x0) / (x1 - x0)) * 0.35 + (c - 0.5) * 0.8;
      if (lit > 0.3 && lit < 0.5) continue;
      const turn = a * TAU;
      const [u, v] = [Math.cos(turn) * gap * 0.46, Math.sin(turn) * gap * 0.46];
      dabs[lit >= 0.5 ? 0 : 1].push([[x - u, y - v], [x + v * 0.42, y - u * 0.42], [x + u, y + v], [x - v * 0.42, y + u * 0.42]]);
    }
    for (const [k, tone] of [light(look, color, 0.36), deep(look, color, 0.5)].entries()) pen.form(tone, (c) => dabs[k].forEach((dab) => traceStraight(c, dab)), 0);
  });
  // Shoots that nobody has cut
  const wild: [Dot, Dot][] = [];
  for (let i = 0; i < n; i += 2) if (grain(i, seed + 4) > 0.74 + kit.order * 0.36) {
    const [x, y] = leafy[i];
    const a = -Math.PI / 2 + (grain(seed, i) - 0.5) * 1.6;
    wild.push([[x, y], polar(x, y, 0.1, a)]);
  }
  if (wild.length > 0) {
    pen.lines(deep(look, color, 0.3), 0.014, wild);
    pen.form(light(look, color, 0.2), (c) => wild.forEach(([[x, y], [ex, ey]]) => {
      for (const t of [0.5, 1]) for (const s of [-1, 1]) {
        const [px, py] = [mix(x, ex, t), mix(y, ey, t)];
        traceStraight(c, [[px, py], [px + s * 0.035, py - 0.012], [px + s * 0.04, py - 0.04], [px + s * 0.008, py - 0.022]]);
      }
    }), 0.012);
  }
}

/** The outline of a limb that is thicker or thinner along its way */
function tube(points: readonly Dot[], widths: readonly number[]): Dot[] {
  const spots = sampleLimb(points, widths, 5);
  const side = (s: number) => spots.map(({ x, y, w, a }) => polar(x, y, w, a + (s * Math.PI) / 2));
  const cap = ({ x, y, w, a }: Spot, turn: number) => [-0.9, 0, 0.9].map((by) => polar(x, y, w, a + turn + by));
  return [...side(-1), ...cap(spots[spots.length - 1], 0), ...side(1).reverse(), ...cap(spots[0], Math.PI)];
}
const oval = (x: number, y: number, rx: number, ry = rx): Dot[] => Array.from({ length: 10 }, (_, i): Dot => [x + Math.cos((i / 10) * TAU) * rx, y + Math.sin((i / 10) * TAU) * ry]);

// ── Animals ─────────────────────────────────────────────────────────────────

/** A part of an animal: its outline, and how far it lies in the shade */
type Part = readonly [outline: Dot[], shade: number];
interface Beast {
  parts: readonly Part[];
  eyes: readonly Dot[];
  /** Half the width of its feet, for the box it stands in */
  stand: number;
  basin?: boolean;
  before?: (pen: Pen, kit: Kit) => void;
  after?: (pen: Pen, kit: Kit) => void;
  /** Stands in front of its neighbours, as long as it has not run away */
  front?: (pen: Pen, kit: Kit) => void;
}
const T = (points: readonly Dot[], widths: readonly number[], shade = 0): Part => [tube(points, widths), shade];
const B = (points: Dot[], shade = 0): Part => [points, shade];

const fallen = (pen: Pen, kit: Kit, spots: readonly Dot[]) => pen.form(light(pen.look, kit.green, 0.15), (c) => spots.forEach(([x, y], i) => {
  const a = grain(i, 3) * TAU;
  c.moveTo(x, y);
  c.ellipse(x, y, 0.038, 0.017, a, 0, TAU);
}), 0.012);

const BEASTS: readonly Beast[] = [
  // An elephant drinks from the fountain.
  {
    parts: [
      T([[-0.3, -0.36], [-0.27, 0]], [0.09, 0.08], 0.3), T([[0.18, -0.36], [0.22, 0]], [0.08, 0.075], 0.3),
      T([[-0.46, -0.56], [-0.58, -0.44], [-0.57, -0.26]], [0.035, 0.022, 0.034]),
      B([[-0.52, -0.5], [-0.42, -0.74], [-0.1, -0.84], [0.2, -0.78], [0.34, -0.58], [0.3, -0.34], [0, -0.26], [-0.38, -0.27]]),
      T([[-0.38, -0.4], [-0.41, 0]], [0.12, 0.09]), T([[0.1, -0.4], [0.08, 0]], [0.11, 0.09]),
      T([[0.5, -0.66], [0.72, -0.56], [0.8, -0.34], [0.9, -0.24], [1.0, -0.28]], [0.13, 0.085, 0.06, 0.05, 0.04]),
      B([[0.26, -0.84], [0.42, -0.97], [0.6, -0.88], [0.66, -0.68], [0.56, -0.52], [0.38, -0.48], [0.26, -0.6]]),
      B([[0.2, -0.88], [0.34, -0.84], [0.4, -0.64], [0.32, -0.42], [0.14, -0.46], [0.06, -0.7]], -0.12),
    ],
    eyes: [[0.53, -0.76]],
    stand: 0.52,
    after: (pen, kit) => {
      pen.curve(deep(pen.look, kit.cream, 0.6), 0.055, [[0.56, -0.58], [0.66, -0.5], [0.72, -0.56]]);
      pen.curve(kit.cream, 0.034, [[0.56, -0.58], [0.66, -0.5], [0.72, -0.56]]);
    },
    front: (pen, kit) => {
      pen.at(1.08, 0.02, 0.46, (own) => drawBasin(own, kit, 1));
      pen.lines(light(pen.look, kit.water, 0.4), 0.022, [[[1.02, -0.24], [1.05, 0]], [[0.97, -0.22], [0.96, 0]], [[1.07, -0.24], [1.13, 0]]]);
    },
  },
  // A peacock loses leaves.
  {
    parts: [
      ...Array.from({ length: 11 }, (_, i): Part => {
        const a = mix(-Math.PI * 0.99, -Math.PI * 0.01, i / 10);
        const long = 0.8 + Math.sin((i / 10) * Math.PI) * 0.12;
        return T([[0, -0.26], polar(0, -0.26, long * 0.55, a), polar(0, -0.26, long, a)], [0.03, 0.085, 0.1], i % 2 ? 0.14 : -0.04);
      }),
      T([[-0.06, -0.12], [-0.07, 0]], [0.03, 0.03], 0.2), T([[0.07, -0.12], [0.08, 0]], [0.03, 0.03], 0.2),
      B([[-0.17, -0.2], [-0.15, -0.44], [-0.02, -0.56], [0.13, -0.46], [0.17, -0.22], [0, -0.06]], -0.1),
      T([[0, -0.44], [0.05, -0.62], [0.02, -0.76]], [0.1, 0.06, 0.055], -0.1), [oval(0.03, -0.8, 0.085, 0.08), -0.1],
    ],
    eyes: [[0.055, -0.82]],
    stand: 0.26,
    after: (pen, kit) => {
      for (let i = 0; i <= 10; i++) {
        const a = mix(-Math.PI * 0.99, -Math.PI * 0.01, i / 10);
        const [x, y] = polar(0, -0.26, 0.8 + Math.sin((i / 10) * Math.PI) * 0.12, a);
        for (let k = 0; k < 5; k++) pen.ball(pick(kit.brights, (i % 3) / 3), ...polar(x, y, 0.036, (k / 5) * TAU), 0.029, 0.029, 0, 0.012);
        pen.disc(kit.gold, x, y, 0.024);
      }
      pen.poly(kit.gold, [[0.1, -0.83], [0.19, -0.785], [0.1, -0.76]], 0.016);
      for (const dx of [-0.05, 0.01, 0.07]) {
        pen.line(deep(pen.look, kit.green, 0.4), 0.014, [0.03, -0.87], [0.03 + dx, -0.97]);
        pen.disc(kit.gold, 0.03 + dx, -0.98, 0.02);
      }
      fallen(pen, kit, [[-0.62, -0.02], [0.5, -0.1], [0.76, 0.02], [-0.86, -0.2], [0.92, -0.16], [-0.44, 0.03]]);
    },
  },
  // A green dog with the gardener's hat
  {
    parts: [
      T([[-0.36, -0.44], [-0.54, -0.24], [-0.72, -0.16]], [0.09, 0.05, 0.04], 0.3), T([[0.26, -0.42], [0.46, -0.26], [0.64, -0.3]], [0.07, 0.045, 0.045], 0.3),
      T([[-0.46, -0.52], [-0.62, -0.66], [-0.58, -0.86]], [0.055, 0.045, 0.03]),
      T([[-0.38, -0.46], [0, -0.45], [0.28, -0.52]], [0.15, 0.14, 0.15]),
      T([[-0.36, -0.42], [-0.4, -0.18], [-0.26, 0]], [0.12, 0.06, 0.05]), T([[0.26, -0.44], [0.3, -0.18], [0.44, -0.02]], [0.1, 0.055, 0.05]),
      T([[0.26, -0.56], [0.42, -0.72]], [0.14, 0.11]),
      B([[0.34, -0.8], [0.48, -0.89], [0.62, -0.8], [0.8, -0.73], [0.82, -0.62], [0.62, -0.58], [0.42, -0.58], [0.32, -0.68]]),
      B([[0.36, -0.86], [0.48, -0.82], [0.44, -0.62], [0.34, -0.52], [0.26, -0.64]], 0.16),
    ],
    eyes: [[0.6, -0.76]],
    stand: 0.4,
    after: (pen, kit) => {
      pen.disc(pen.look.ink, 0.82, -0.7, 0.036, 0.03);
      drawHat(pen, kit, 0.82, -0.5, 0.5, 0.25);
    },
  },
  // A giraffe
  {
    parts: [
      T([[-0.22, -0.46], [-0.18, 0]], [0.055, 0.038], 0.3), T([[0.1, -0.46], [0.15, 0]], [0.05, 0.036], 0.3),
      T([[-0.36, -0.56], [-0.44, -0.4], [-0.42, -0.26]], [0.03, 0.016, 0.032]),
      B([[-0.38, -0.5], [-0.28, -0.64], [-0.02, -0.7], [0.2, -0.66], [0.22, -0.48], [0.06, -0.4], [-0.26, -0.38]]),
      T([[-0.28, -0.48], [-0.3, 0]], [0.07, 0.04]), T([[0.06, -0.48], [0.04, 0]], [0.065, 0.04]),
      T([[0.1, -0.58], [0.26, -0.86], [0.4, -1.14]], [0.11, 0.075, 0.06]),
      B([[0.31, -1.2], [0.42, -1.27], [0.54, -1.2], [0.7, -1.1], [0.7, -1.02], [0.54, -1.03], [0.38, -1.08]]),
      B([[0.36, -1.22], [0.24, -1.29], [0.2, -1.23], [0.32, -1.16]], 0.1),
    ],
    eyes: [[0.51, -1.16]],
    stand: 0.34,
    after: (pen, kit) => {
      for (const x of [0.39, 0.46]) {
        pen.line(deep(pen.look, kit.green, 0.45), 0.022, [x, -1.25], [x - 0.01, -1.36]);
        pen.disc(kit.red, x - 0.01, -1.37, 0.03);
      }
      for (const [x, y, r] of [[-0.24, -0.54, 0.06], [-0.08, -0.6, 0.055], [-0.1, -0.47, 0.05], [0.08, -0.56, 0.06], [0.18, -0.72, 0.045], [0.24, -0.84, 0.04], [0.31, -0.97, 0.036], [0.37, -1.08, 0.03]]) pen.blob(light(pen.look, kit.gold, 0.1), Array.from({ length: 6 }, (_, i): Dot => polar(x, y, r * (0.86 + grain(i, 7) * 0.3), (i / 6) * TAU)), 0.012);
      pen.curve(deep(pen.look, kit.green, 0.3), 0.016, [[0.7, -1.06], [0.82, -1.04], [0.9, -1.1]]);
      fallen(pen, kit, [[0.86, -1.12], [0.92, -1.06], [0.8, -1.0]]);
    },
  },
  // A rabbit has found the flowers.
  {
    parts: [
      [oval(-0.44, -0.18, 0.1), 0.1],
      T([[0.13, -0.78], [0.02, -1.0], [-0.06, -1.2]], [0.06, 0.075, 0.03], 0.24), T([[0.2, -0.8], [0.22, -1.04], [0.18, -1.24]], [0.06, 0.075, 0.03]),
      B([[-0.3, -0.02], [-0.42, -0.24], [-0.32, -0.48], [-0.08, -0.6], [0.14, -0.52], [0.26, -0.26], [0.22, -0.02]]),
      B([[-0.34, -0.02], [-0.38, -0.22], [-0.2, -0.34], [0, -0.22], [0, -0.03]], -0.1),
      B([[0.02, -0.6], [0.08, -0.78], [0.24, -0.84], [0.38, -0.72], [0.38, -0.58], [0.22, -0.5], [0.08, -0.5]]),
      T([[0.16, -0.36], [0.32, -0.4], [0.4, -0.46]], [0.06, 0.045, 0.04]),
    ],
    eyes: [[0.25, -0.7]],
    stand: 0.36,
    after: (pen, kit) => {
      pen.disc(kit.red, 0.385, -0.67, 0.028, 0.022);
      pen.curve(deep(pen.look, kit.green, 0.4), 0.02, [[0.42, -0.44], [0.46, -0.56], [0.42, -0.66]]);
      drawBloom(pen, kit, 0.43, -0.6, 0.075, kit.red);
      drawBloom(pen, kit, 0.52, -0.5, 0.06, kit.gold);
    },
  },
  // A swan has moved into the basin.
  {
    parts: [
      T([[0.26, -0.24], [0.44, -0.5], [0.28, -0.76], [0.36, -0.98], [0.5, -0.98]], [0.12, 0.075, 0.06, 0.058, 0.06]),
      B([[-0.52, -0.32], [-0.7, -0.52], [-0.42, -0.46], [-0.1, -0.48], [0.24, -0.38], [0.4, -0.2], [0.24, 0.02], [-0.28, 0.02], [-0.5, -0.12]]),
      B([[-0.4, -0.36], [-0.56, -0.62], [-0.24, -0.6], [0.06, -0.46], [0.16, -0.26], [0, -0.14], [-0.26, -0.18]], -0.14),
    ],
    eyes: [[0.5, -1.0]],
    stand: 0.62,
    basin: true,
    after: (pen, kit) => {
      pen.poly(kit.gold, [[0.56, -1.03], [0.74, -0.93], [0.56, -0.92]], 0.018);
      pen.disc(pen.look.ink, 0.57, -1.02, 0.026);
    },
  },
  // A bear scratches its back.
  {
    before: (pen, kit) => drawColumn(pen, kit, -0.38, 1.1),
    parts: [
      [oval(-0.16, -0.07, 0.12, 0.08), 0.1], [oval(0.18, -0.07, 0.12, 0.08), 0.1],
      T([[-0.2, -0.6], [-0.36, -0.78], [-0.3, -0.98]], [0.09, 0.075, 0.07], 0.16),
      B([[-0.22, -0.06], [-0.31, -0.3], [-0.26, -0.62], [0, -0.74], [0.24, -0.62], [0.32, -0.3], [0.24, -0.06], [0, -0.02]]),
      [oval(-0.15, -1.06, 0.075), 0.12], [oval(0.18, -1.06, 0.075), 0],
      [oval(0.02, -0.92, 0.215, 0.195), -0.05],
      T([[0.22, -0.58], [0.4, -0.42], [0.3, -0.28]], [0.09, 0.07, 0.07]), [oval(0.08, -0.86, 0.1, 0.078), -0.35],
    ],
    eyes: [[-0.03, -0.97], [0.13, -0.97]],
    stand: 0.4,
    after: (pen) => {
      pen.disc(pen.look.ink, 0.09, -0.9, 0.036, 0.027);
      pen.arc(pen.look.ink, 0.018, 0.09, -0.87, 0.045, 0.5, 2.6);
    },
  },
  // A snail, which nobody has seen move
  {
    parts: [
      T([[0.44, -0.2], [0.5, -0.5], [0.44, -0.72]], [0.05, 0.022, 0.02], 0.2), T([[0.54, -0.24], [0.66, -0.5], [0.68, -0.7]], [0.05, 0.022, 0.02]),
      T([[-0.68, -0.05], [-0.2, -0.08], [0.3, -0.1], [0.54, -0.22], [0.58, -0.34]], [0.02, 0.08, 0.1, 0.12, 0.1]),
      [oval(-0.12, -0.46, 0.42, 0.4), -0.05],
    ],
    eyes: [[0.43, -0.74], [0.69, -0.72]],
    stand: 0.54,
    after: (pen, kit) => {
      const spiral = Array.from({ length: 28 }, (_, i): Dot => polar(-0.12, -0.45, 0.35 * (1 - i / 29), 0.6 + i * 0.52));
      pen.curve(deep(pen.look, kit.green, 0.66), 0.05, spiral);
      pen.curve(light(pen.look, kit.green, 0.4), 0.016, spiral.map(([x, y]): Dot => [x + 0.012, y + 0.026]));
      pen.arc(pen.look.ink, 0.02, 0.58, -0.26, 0.06, 0.4, 2.2);
      for (let i = 0; i < 4; i++) drawBloom(pen, kit, ...polar(-0.12, -0.46, 0.41, -2.5 + i * 0.62), 0.05, pick(kit.brights, (i % 3) / 3));
    },
  },
  // A cat stretches and has pushed a ball out of its pot.
  {
    parts: [
      T([[-0.44, -0.68], [-0.62, -0.88], [-0.52, -1.1], [-0.36, -1.06]], [0.06, 0.055, 0.05, 0.035]),
      T([[-0.3, -0.54], [-0.3, -0.26], [-0.24, 0]], [0.1, 0.055, 0.055], 0.3),
      T([[0.24, -0.24], [0.46, -0.1], [0.72, -0.07]], [0.08, 0.055, 0.055], 0.3),
      T([[-0.36, -0.62], [-0.08, -0.5], [0.18, -0.32], [0.32, -0.22]], [0.18, 0.15, 0.15, 0.13]),
      T([[-0.4, -0.56], [-0.46, -0.26], [-0.4, 0]], [0.13, 0.06, 0.06]),
      T([[0.24, -0.2], [0.46, -0.03], [0.68, 0]], [0.09, 0.055, 0.055]),
      B([[0.24, -0.5], [0.24, -0.72], [0.38, -0.6]], 0.1), B([[0.46, -0.6], [0.62, -0.68], [0.6, -0.46]]),
      [oval(0.42, -0.42, 0.2, 0.17), -0.06],
    ],
    eyes: [],
    stand: 0.56,
    after: (pen, kit) => {
      for (const x of [0.36, 0.52]) pen.arc(pen.look.ink, 0.022, x, -0.43, 0.036, 0.2, Math.PI - 0.2);
      pen.poly(kit.red, [[0.42, -0.385], [0.47, -0.385], [0.445, -0.36]], 0.012);
      for (const s of [-1, 1]) pen.lines(kit.cream, 0.012, [[[0.445 + s * 0.08, -0.36], [0.445 + s * 0.2, -0.38]], [[0.445 + s * 0.08, -0.34], [0.445 + s * 0.19, -0.32]]]);
    },
  },
  // A whale blows water, which was not planned.
  {
    before: (pen, kit) => {
      for (const s of [-1, 1]) for (const wide of [0.16, 0.34]) pen.curve(kit.water, 0.032, [[0.16, -0.56], [0.16 + s * wide * 0.4, -0.96 + wide * 0.2], [0.16 + s * wide, -0.98 + wide * 0.5], [0.16 + s * wide * 1.24, -0.6 + wide * 0.2]]);
    },
    parts: [
      B([[-0.62, -0.5], [-0.86, -0.7], [-0.9, -0.88], [-0.7, -0.82], [-0.58, -0.64]], 0.1), B([[-0.66, -0.54], [-0.54, -0.8], [-0.36, -0.86], [-0.42, -0.66], [-0.56, -0.52]]),
      T([[-0.3, -0.22], [-0.54, -0.32], [-0.62, -0.58]], [0.19, 0.1, 0.06]),
      B([[-0.46, -0.26], [-0.26, -0.48], [0.1, -0.62], [0.46, -0.56], [0.68, -0.32], [0.6, -0.08], [0.2, 0.0], [-0.24, -0.04]]),
      B([[0.08, -0.16], [0.2, -0.2], [0.14, 0.02], [-0.06, 0.1], [-0.08, 0.02]], 0.2),
    ],
    eyes: [[0.42, -0.34]],
    stand: 0.62,
    basin: true,
    after: (pen, kit) => {
      pen.curve(deep(pen.look, kit.green, 0.66), 0.026, [[0.68, -0.28], [0.54, -0.18], [0.36, -0.2]]);
      pen.dots(kit.water, 0.026, [[-0.3, -0.84], [0.62, -0.84], [-0.02, -1.0], [0.36, -1.02], [0.7, -0.7]]);
    },
  },
  // A horse rears.
  {
    parts: [
      T([[-0.38, -0.42], [-0.6, -0.36], [-0.68, -0.1]], [0.06, 0.09, 0.035], 0.1),
      T([[0.12, -0.66], [0.36, -0.54], [0.32, -0.34]], [0.08, 0.05, 0.045], 0.3), T([[-0.2, -0.38], [0.0, -0.2], [-0.06, 0]], [0.1, 0.05, 0.05], 0.3),
      ...Array.from({ length: 5 }, (_, i): Part => [oval(...between([0.0, -0.84], [0.22, -1.2], i / 4), 0.07), 0.18]),
      T([[-0.28, -0.42], [-0.06, -0.58], [0.14, -0.74]], [0.18, 0.17, 0.155]),
      T([[-0.3, -0.4], [-0.16, -0.18], [-0.26, 0]], [0.13, 0.06, 0.055]),
      T([[0.18, -0.74], [0.42, -0.72], [0.46, -0.52]], [0.09, 0.055, 0.048]),
      T([[0.12, -0.78], [0.2, -1.0], [0.3, -1.14]], [0.14, 0.11, 0.095]),
      T([[0.28, -1.15], [0.44, -1.08], [0.56, -0.96]], [0.1, 0.08, 0.06]), B([[0.2, -1.2], [0.2, -1.36], [0.3, -1.24]], 0),
    ],
    eyes: [[0.4, -1.13]],
    stand: 0.3,
    after: (pen, kit) => {
      pen.curve(kit.red, 0.03, [[0.34, -1.22], [0.44, -1.02], [0.36, -1.02]]);
      pen.disc(pen.look.ink, 0.6, -0.96, 0.018);
    },
  },
  // Something from the Jurassic, clipped after a good lunch
  {
    parts: [
      T([[-0.18, -0.32], [-0.14, 0]], [0.08, 0.065], 0.3), T([[0.2, -0.32], [0.24, 0]], [0.08, 0.065], 0.3),
      ...Array.from({ length: 6 }, (_, i): Part => B([[-0.36 + i * 0.14, -0.4 - Math.sin((i / 5) * Math.PI) * 0.18], [-0.27 + i * 0.13, -0.58 - Math.sin((i / 5) * Math.PI) * 0.2], [-0.2 + i * 0.14, -0.4 - Math.sin((i / 5) * Math.PI) * 0.18]], 0.16)),
      T([[-0.28, -0.32], [-0.58, -0.18], [-0.84, -0.2], [-0.98, -0.34]], [0.16, 0.09, 0.05, 0.02]),
      B([[-0.4, -0.3], [-0.28, -0.5], [0, -0.6], [0.26, -0.52], [0.38, -0.34], [0.22, -0.2], [-0.2, -0.17]]),
      T([[-0.26, -0.3], [-0.3, 0]], [0.1, 0.075]), T([[0.14, -0.3], [0.1, 0]], [0.1, 0.075]),
      T([[0.26, -0.4], [0.5, -0.62], [0.54, -0.92], [0.62, -1.06]], [0.13, 0.085, 0.065, 0.06]),
      B([[0.54, -1.1], [0.64, -1.18], [0.78, -1.12], [0.88, -1.04], [0.8, -0.98], [0.62, -1.0]]),
    ],
    eyes: [[0.69, -1.09]],
    stand: 0.42,
    after: (pen, kit) => {
      pen.curve(pen.look.ink, 0.018, [[0.87, -1.03], [0.78, -1.02], [0.72, -1.04]]);
      drawBloom(pen, kit, 0.9, -0.95, 0.055, kit.gold);
    },
  },
  // A hen takes two small pots for a walk.
  {
    parts: [
      B([[-0.4, -0.44], [-0.66, -0.66], [-0.6, -0.8], [-0.44, -0.76], [-0.28, -0.6], [-0.2, -0.44]], 0.12),
      B([[-0.42, -0.44], [-0.2, -0.5], [0.04, -0.56], [0.14, -0.8], [0.28, -0.88], [0.4, -0.76], [0.4, -0.46], [0.24, -0.18], [-0.08, -0.12], [-0.32, -0.22]]),
      B([[-0.26, -0.42], [0.04, -0.46], [0.16, -0.34], [0.02, -0.22], [-0.18, -0.26]], -0.14),
    ],
    eyes: [[0.3, -0.76]],
    stand: 0.42,
    after: (pen, kit) => {
      pen.poly(kit.gold, [[0.38, -0.8], [0.5, -0.73], [0.38, -0.69]], 0.016);
      for (const [x, y] of [[0.2, -0.91], [0.27, -0.95], [0.34, -0.9]]) pen.ball(kit.red, x, y, 0.044, 0.044, 0, 0.014);
      pen.ball(kit.red, 0.39, -0.65, 0.03, 0.045, 0, 0.012);
      pen.lines(deep(pen.look, kit.gold, 0.25), 0.03, [[[-0.02, -0.14], [-0.03, 0]], [[0.12, -0.14], [0.13, 0]], [[-0.03, 0], [0.06, 0]], [[0.13, 0], [0.22, 0]]]);
      for (const x of [-0.42, -0.68]) {
        bush(pen, kit, light(pen.look, kit.green, 0.2), oval(x, -0.24, 0.1, 0.09), true, 5);
        bush(pen, kit, light(pen.look, kit.green, 0.2), oval(x + 0.07, -0.34, 0.06), true, 6);
        pen.disc(pen.look.ink, x + 0.09, -0.35, 0.014);
        pen.poly(kit.gold, [[x + 0.12, -0.36], [x + 0.17, -0.33], [x + 0.12, -0.31]], 0.01);
        pen.poly(kit.clay, [[x - 0.09, -0.15], [x + 0.09, -0.15], [x + 0.06, 0], [x - 0.06, 0]]);
      }
    },
  },
  // A hedgehog was the easiest one.
  {
    parts: [
      B(Array.from({ length: 34 }, (_, i): Dot => polar(-0.1, -0.32, i % 2 ? 0.4 : 0.52, (i / 34) * TAU)), 0),
      B([[0.12, -0.44], [0.3, -0.46], [0.5, -0.3], [0.7, -0.22], [0.62, -0.1], [0.3, -0.04], [0.1, -0.08]], -0.24),
      [oval(0.2, -0.46, 0.075), -0.1], T([[-0.24, 0.0], [-0.16, 0.0]], [0.05, 0.05], 0.2), T([[0.2, 0.0], [0.3, 0.0]], [0.05, 0.05], 0.2),
    ],
    eyes: [[0.42, -0.3]],
    stand: 0.5,
    after: (pen, kit) => {
      pen.disc(pen.look.ink, 0.7, -0.21, 0.04, 0.035);
      for (const [x, y] of [[-0.26, -0.74], [-0.02, -0.8]]) {
        pen.ball(kit.red, x, y, 0.09, 0.085, 0, 0.016);
        pen.line(deep(pen.look, kit.wood, 0.4), 0.018, [x, y - 0.07], [x + 0.02, y - 0.12]);
      }
    },
  },
  // A penguin feels cold on principle.
  {
    parts: [
      T([[-0.24, -0.6], [-0.4, -0.44], [-0.46, -0.24]], [0.07, 0.06, 0.03], 0.16),
      B([[-0.2, -0.03], [-0.3, -0.34], [-0.22, -0.66], [0, -0.8], [0.22, -0.66], [0.3, -0.34], [0.2, -0.03]]),
      B([[-0.12, -0.06], [-0.17, -0.34], [-0.08, -0.6], [0.06, -0.66], [0.18, -0.56], [0.22, -0.32], [0.14, -0.06]], -0.55),
      T([[0.22, -0.62], [0.36, -0.44], [0.44, -0.26]], [0.07, 0.06, 0.03]), [oval(0.02, -0.92, 0.19, 0.175), 0],
    ],
    eyes: [[0.0, -0.95], [0.13, -0.95]],
    stand: 0.32,
    after: (pen, kit) => {
      pen.poly(kit.gold, [[0.03, -0.91], [0.18, -0.88], [0.06, -0.85]], 0.016);
      pen.curve(deep(pen.look, kit.red, 0.5), 0.12, [[-0.17, -0.77], [0.02, -0.71], [0.2, -0.77]]);
      pen.curve(kit.red, 0.088, [[-0.17, -0.77], [0.02, -0.71], [0.2, -0.77]]);
      pen.blob(kit.red, [[0.12, -0.76], [0.2, -0.74], [0.24, -0.48], [0.13, -0.47]], 0.016);
      for (const x of [-0.1, 0.12]) pen.ball(kit.gold, x, -0.01, 0.1, 0.035);
    },
  },
];

function drawBeast(pen: Pen, kit: Kit, beast: Beast, color: string, seed: number) {
  const { look } = pen;
  beast.before?.(pen, kit);
  beast.parts.forEach(([outline, shade], i) => bush(pen, kit, shade > 0 ? deep(look, color, shade) : light(look, color, -shade), outline, outline.length < 22 || outline.length === 34, seed + i * 7));
  for (const [x, y] of beast.eyes) {
    pen.ball(look.pale, x, y, 0.042, 0.042, 0, 0.016);
    pen.disc(look.ink, x + 0.01, y, 0.024);
  }
  beast.after?.(pen, kit);
}

// ── Garden ──────────────────────────────────────────────────────────────────

function drawBloom(pen: Pen, kit: Kit, x: number, y: number, r: number, color: string) {
  for (let i = 0; i < 5; i++) pen.ball(color, ...polar(x, y, r * 0.62, (i / 5) * TAU - 0.4), r * 0.48, r * 0.48, 0, r * 0.2);
  pen.disc(kit.gold, x, y, r * 0.36);
}

/** A square planter with knobs, as in every garden that takes itself seriously. Its top is y = 0. */
function drawBox(pen: Pen, kit: Kit, half: number, color: string, empty: boolean) {
  const { look } = pen;
  const high = 0.2;
  if (empty) {
    pen.ball(deep(look, kit.wood, 0.7), 0, 0, half * 0.94, 0.045);
    for (const [x, r] of [[-0.6, 0.05], [-0.2, 0.07], [0.3, 0.055], [0.7, 0.045]]) pen.ball(deep(look, kit.wood, 0.5), x * half, -0.02, r, r * 0.7);
  }
  pen.box(color, -half, 0, half * 2, high, 0.012);
  pen.stroke(light(look, color, 0.4), 0.018, (c) => c.rect(-half + 0.075, 0.045, half * 2 - 0.15, high - 0.09));
  for (const s of [-1, 1]) {
    pen.box(light(look, color, 0.25), s * half - 0.035, -0.035, 0.07, high + 0.06, 0.01);
    pen.ball(light(look, color, 0.25), s * half, -0.065, 0.042);
  }
}

/** Half axes 1 and about 0.2, the water at y = 0 */
function drawBasin(pen: Pen, kit: Kit, half: number) {
  const { look } = pen;
  pen.form(kit.stone, (c) => {
    c.moveTo(-half, -0.02);
    c.bezierCurveTo(-half * 0.92, 0.36, -half * 0.4, 0.32, -half * 0.34, 0.5);
    c.lineTo(half * 0.34, 0.5);
    c.bezierCurveTo(half * 0.4, 0.32, half * 0.92, 0.36, half, -0.02);
  });
  pen.ball(light(look, kit.stone, 0.4), 0, -0.02, half * 1.05, half * 0.17);
  pen.disc(kit.water, 0, -0.01, half * 0.92, half * 0.12);
  pen.lines(light(look, kit.water, 0.6), 0.02, [[[-half * 0.5, 0], [-half * 0.2, 0]], [[half * 0.1, 0.03], [half * 0.5, 0.03]]]);
  pen.lines(deep(look, kit.stone, 0.3), 0.022, [-0.6, -0.3, 0, 0.3, 0.6].map((x): [Dot, Dot] => [[x * half, 0.18], [x * half * 0.86, 0.29 - Math.abs(x) * 0.06]]));
}

function drawColumn(pen: Pen, kit: Kit, x: number, high: number) {
  const { look } = pen;
  pen.box(kit.stone, x - 0.09, -high, 0.18, high, 0);
  pen.lines(deep(look, kit.stone, 0.25), 0.014, [-0.045, 0, 0.045].map((dx): [Dot, Dot] => [[x + dx, -high + 0.06], [x + dx, -0.06]]));
  for (const y of [-high - 0.05, -0.05]) pen.box(light(look, kit.stone, 0.35), x - 0.13, y, 0.26, 0.06, 0.01);
}

/** The pieces that stand in line, about 0.75 units high on y = 0 */
type Piece = (pen: Pen, kit: Kit, color: string, seed: number) => void;
const pot = (pen: Pen, kit: Kit, half = 0.13) => {
  pen.poly(kit.clay, [[-half, -0.16], [half, -0.16], [half * 0.72, 0], [-half * 0.72, 0]]);
  pen.box(light(pen.look, kit.clay, 0.2), -half * 1.14, -0.2, half * 2.28, 0.06, 0.01);
};
const cone: Piece = (pen, kit, color, seed) => {
  pot(pen, kit);
  pen.line(deep(pen.look, kit.wood, 0.3), 0.045, [0, -0.2], [0, -0.28]);
  bush(pen, kit, color, [[0, -0.88], [0.21, -0.26], [-0.21, -0.26]], false, seed);
};
const balls: Piece = (pen, kit, color, seed) => {
  pot(pen, kit);
  pen.line(deep(pen.look, kit.wood, 0.5), 0.055, [0, -0.2], [0, -0.7]);
  pen.line(kit.wood, 0.035, [0, -0.2], [0, -0.7]);
  bush(pen, kit, color, oval(0, -0.4, 0.17, 0.155), true, seed);
  bush(pen, kit, color, oval(0, -0.68, 0.125, 0.115), true, seed + 3);
  bush(pen, kit, color, oval(0, -0.88, 0.08, 0.075), true, seed + 5);
};
const spiral: Piece = (pen, kit, color, seed) => {
  pot(pen, kit);
  pen.line(deep(pen.look, kit.wood, 0.3), 0.045, [0, -0.18], [0, -0.8]);
  for (let i = 0; i < 4; i++) {
    const [y, w] = [-0.32 - i * 0.155, 0.21 - i * 0.042];
    bush(pen, kit, color, tube([[-w, y + 0.045], [0, y + 0.02], [w, y - 0.055]], [0.05, 0.07, 0.045]), true, seed + i);
  }
  bush(pen, kit, color, oval(0.01, -0.91, 0.055, 0.075), true, seed + 8);
};
const urn: Piece = (pen, kit, color, seed) => {
  const { look } = pen;
  pen.box(kit.stone, -0.13, -0.28, 0.26, 0.28, 0.005);
  pen.box(light(look, kit.stone, 0.35), -0.16, -0.31, 0.32, 0.05, 0.005);
  pen.form(kit.stone, (c) => {
    c.moveTo(-0.17, -0.56);
    c.bezierCurveTo(-0.15, -0.38, -0.05, -0.4, -0.05, -0.31);
    c.lineTo(0.05, -0.31);
    c.bezierCurveTo(0.05, -0.4, 0.15, -0.38, 0.17, -0.56);
  });
  bush(pen, kit, color, [[-0.19, -0.58], [-0.15, -0.74], [0, -0.82], [0.15, -0.74], [0.19, -0.58], [0, -0.54]], true, seed);
  for (const [i, [x, y]] of ([[-0.11, -0.64], [0.02, -0.76], [0.13, -0.66], [0.01, -0.62]] as Dot[]).entries()) drawBloom(pen, kit, x, y, 0.055, pick(kit.brights, (i % 3) / 3));
};
const fountain: Piece = (pen, kit) => {
  const { look } = pen;
  pen.at(0, -0.16, 0.34, (own) => drawBasin(own, kit, 1));
  pen.box(kit.stone, -0.045, -0.46, 0.09, 0.3, 0.02);
  pen.at(0, -0.46, 0.19, (own) => drawBasin(own, kit, 1));
  pen.box(kit.stone, -0.022, -0.66, 0.044, 0.2, 0.01);
  pen.ball(light(look, kit.stone, 0.35), 0, -0.67, 0.045);
  for (const s of [-1, 1]) {
    pen.curve(kit.water, 0.02, [[0, -0.72], [s * 0.07, -0.86], [s * 0.15, -0.74], [s * 0.16, -0.5]]);
    pen.curve(kit.water, 0.02, [[0, -0.72], [s * 0.03, -0.92], [s * 0.08, -0.84], [s * 0.1, -0.52]]);
    pen.curve(kit.water, 0.018, [[s * 0.18, -0.46], [s * 0.24, -0.42], [s * 0.27, -0.2]]);
  }
  pen.dots(kit.water, 0.014, [[-0.2, -0.78], [0.21, -0.8], [0, -0.98], [0.29, -0.36], [-0.3, -0.34]]);
};
const PIECES: readonly Piece[] = [cone, balls, urn, spiral];

// ── Gardeners ───────────────────────────────────────────────────────────────

interface Person {
  skin: string;
  hair: string;
  shirt: string;
  trousers: string;
  apron: string;
}

function drawHat(pen: Pen, kit: Kit, x: number, y: number, turn: number, size: number) {
  pen.at(x, y, size, (own) => {
    own.ball(kit.gold, 0, 0, 1, 0.27, 0, 0.07);
    own.form(kit.gold, (c) => {
      c.moveTo(-0.56, -0.05);
      c.bezierCurveTo(-0.5, -0.78, 0.5, -0.78, 0.56, -0.05);
      c.quadraticCurveTo(0, 0.12, -0.56, -0.05);
    }, 0.07);
    own.curve(kit.red, 0.14, [[-0.54, -0.14], [0, 0], [0.54, -0.14]]);
  }, turn);
}

interface Work {
  hip?: Dot;
  chest?: Dot;
  head?: Dot;
  feet?: readonly [Dot, Dot];
  hands: readonly [Dot, Dot];
  mouth?: 'smile' | 'oh' | 'flat';
  hat?: boolean;
  behind?: (pen: Pen) => void;
  tool?: (pen: Pen) => void;
}

/** One unit high, stands on y = 0 and looks to the right */
function drawGardener(pen: Pen, kit: Kit, { skin, hair, shirt, trousers, apron }: Person, { hip = [0, -0.4], chest = [0.01, -0.68], head = [0.03, -0.86], feet = [[-0.07, 0], [0.09, 0]], hands, mouth = 'smile', hat = true, behind, tool }: Work) {
  const { look } = pen;
  behind?.(pen);
  const arm = (from: Dot, to: Dot, color: string, bend: number) => {
    const [mx, my] = between(from, to, 0.5);
    const far = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
    const elbow: Dot = [mx - ((to[1] - from[1]) / far) * bend, my + ((to[0] - from[0]) / far) * bend];
    pen.ball(skin, to[0], to[1], 0.034, 0.034, 0, 0.012);
    pen.limb(color, [from, elbow, between(elbow, to, 0.8)], [0.05, 0.042, 0.038], 0.014);
  };
  arm([chest[0] + 0.04, chest[1] + 0.02], hands[0], deep(look, shirt, 0.22), 0.05);
  for (const [i, [fx, fy]] of feet.entries()) {
    const color = i ? trousers : deep(look, trousers, 0.2);
    const knee: Dot = [(hip[0] + fx) / 2 + 0.035, (hip[1] + fy) / 2];
    pen.blob(deep(look, kit.wood, 0.55), [[fx - 0.045, fy - 0.08], [fx + 0.035, fy - 0.08], [fx + 0.05, fy - 0.045], [fx + 0.1, fy - 0.02], [fx + 0.09, fy + 0.012], [fx - 0.045, fy + 0.012]], 0.012);
    pen.limb(color, [[hip[0] + (i ? 0.02 : -0.02), hip[1]], knee, [fx, fy - 0.075]], [0.07, 0.055, 0.045], 0.014);
  }
  pen.limb(shirt, [hip, between(hip, chest, 0.6), chest], [0.095, 0.1, 0.085], 0.014);
  const down = Math.atan2(hip[1] - chest[1], hip[0] - chest[0]);
  pen.at(...between(chest, hip, 0.2), 1, (own) => own.blob(apron, [[0.0, -0.045], [0.085, -0.04], [0.105, 0.1], [0.11, 0.33], [-0.02, 0.33], [-0.03, 0.1]], 0.012), down - Math.PI / 2);
  // Head: small, simple features
  const [hx, hy] = head;
  pen.limb(skin, [[chest[0] + 0.01, chest[1] - 0.05], [hx - 0.005, hy + 0.05]], [0.035, 0.032], 0.012);
  pen.ball(hair, hx - 0.022, hy + 0.008, 0.088, 0.09, 0, 0.012);
  pen.ball(skin, hx + 0.012, hy + 0.004, 0.08, 0.084, 0, 0.012);
  pen.patch(hair, [[hx - 0.075, hy + 0.01], [hx - 0.06, hy - 0.08], [hx + 0.02, hy - 0.086], [hx + 0.01, hy - 0.04], [hx - 0.04, hy - 0.025]]);
  pen.dots(look.ink, 0.0095, [[hx + 0.022, hy - 0.004], [hx + 0.068, hy - 0.004]]);
  pen.disc(withAlpha(kit.red, 0.35), hx + 0.012, hy + 0.03, 0.017, 0.012);
  if (mouth === 'oh') pen.disc(deep(look, kit.red, 0.4), hx + 0.05, hy + 0.045, 0.011, 0.015);
  else if (mouth === 'smile') pen.arc(look.ink, 0.0095, hx + 0.046, hy + 0.026, 0.022, 0.4, Math.PI - 0.4);
  else pen.line(look.ink, 0.0095, [hx + 0.028, hy + 0.044], [hx + 0.066, hy + 0.044]);
  if (hat) drawHat(pen, kit, hx + 0.004, hy - 0.055, -0.08, 0.15);
  tool?.(pen);
  arm([chest[0] - 0.02, chest[1] + 0.03], hands[1], shirt, 0.06);
}

function drawShears(pen: Pen, kit: Kit, x: number, y: number, turn: number) {
  pen.at(x, y, 0.2, (own) => {
    for (const s of [-1, 1]) {
      own.line(deep(own.look, kit.wood, 0.4), 0.16, [-0.7, s * 0.34], [0, 0]);
      own.poly(light(own.look, kit.stone, 0.4), [[-0.04, -s * 0.09], [0.4, -s * 0.36], [1.15, -s * 0.4], [0.1, s * 0.1]], 0.06);
    }
    own.ball(kit.gold, 0, 0, 0.1, 0.1, 0, 0.05);
  }, turn);
}

type Job = (pen: Pen, kit: Kit, who: Person) => void;

/** After the runaway */
const chase: Job = (pen, kit, who) => {
  drawGardener(pen, kit, who, { hip: [0.0, -0.42], chest: [0.12, -0.66], head: [0.2, -0.82], feet: [[-0.3, -0.12], [0.24, -0.01]], hands: [[0.42, -0.74], [0.36, -0.52]], mouth: 'oh', hat: false });
  drawHat(pen, kit, -0.12, -1.02, -0.5, 0.15);
  pen.lines(pen.look.ink, 0.012, [[[-0.36, -0.5], [-0.22, -0.52]], [[-0.4, -0.36], [-0.24, -0.38]]]);
};
/** With a net, which is meant for butterflies */
const catcher: Job = (pen, kit, who) => drawGardener(pen, kit, who, {
  hip: [0.0, -0.41], chest: [0.08, -0.67], head: [0.13, -0.85], feet: [[-0.24, -0.04], [0.2, 0]], hands: [[0.34, -0.8], [0.22, -0.74]], mouth: 'flat',
  tool: (own) => {
    own.line(deep(own.look, kit.wood, 0.2), 0.026, [0.12, -0.68], [0.52, -1.02]);
    own.blob(withAlpha(kit.cream, 0.75), [[0.46, -1.0], [0.6, -1.18], [0.7, -1.1], [0.84, -0.86], [0.74, -0.8]], 0);
    own.lines(deep(own.look, kit.cream, 0.4), 0.009, [[[0.52, -1.06], [0.76, -0.84]], [[0.6, -1.12], [0.8, -0.86]], [[0.56, -0.96], [0.74, -1.04]], [[0.64, -0.88], [0.8, -0.96]]]);
    own.stroke(deep(own.look, kit.wood, 0.2), 0.024, (c) => c.ellipse(0.585, -1.08, 0.13, 0.05, -0.75, 0, TAU));
  },
});
const JOBS: readonly Job[] = [
  // On the ladder with the shears
  (pen, kit, who) => drawGardener(pen, kit, who, {
    hip: [-0.02, -0.72], chest: [0.02, -1.0], head: [0.05, -1.18], feet: [[-0.1, -0.32], [0.06, -0.32]], hands: [[0.24, -1.1], [0.22, -1.02]],
    behind: (own) => {
      for (const [color, wide] of [[deep(own.look, kit.wood, 0.6), 0.046], [kit.wood, 0.026]] as const) own.lines(color, wide, [[[-0.19, 0], [-0.1, -0.86]], [[0.15, 0], [0.08, -0.86]], ...[0.16, 0.32, 0.48, 0.64].map((y): [Dot, Dot] => [[-0.19 + y * 0.105, -y], [0.15 - y * 0.08, -y]])]);
    },
    tool: (own) => drawShears(own, kit, 0.32, -1.1, -0.35),
  }),
  // A cart full of cuttings
  (pen, kit, who) => drawGardener(pen, kit, who, {
    hip: [0, -0.41], chest: [0.05, -0.68], feet: [[-0.15, -0.02], [0.12, 0]], hands: [[0.25, -0.42], [0.22, -0.4]],
    behind: (own) => {
      bush(own, { ...kit, order: 0.3 }, light(own.look, kit.green, 0.12), [[0.32, -0.36], [0.4, -0.52], [0.56, -0.58], [0.74, -0.5], [0.8, -0.36]], true, 3);
      own.poly(kit.red, [[0.28, -0.4], [0.84, -0.4], [0.72, -0.18], [0.4, -0.18]]);
      own.line(deep(own.look, kit.wood, 0.4), 0.03, [0.2, -0.41], [0.5, -0.2]);
      own.line(deep(own.look, kit.wood, 0.4), 0.03, [0.44, -0.18], [0.42, -0.01]);
      own.ball(deep(own.look, kit.stone, 0.6), 0.74, -0.09, 0.09);
      own.disc(kit.stone, 0.74, -0.09, 0.045);
    },
  }),
  // Rakes the gravel
  (pen, kit, who) => drawGardener(pen, kit, who, {
    hands: [[0.2, -0.5], [0.12, -0.62]], mouth: 'flat',
    tool: (own) => {
      own.line(deep(own.look, kit.wood, 0.2), 0.024, [0.04, -0.76], [0.42, -0.04]);
      own.lines(deep(own.look, kit.stone, 0.5), 0.017, [[[0.36, -0.07], [0.52, 0.0]], ...[0, 1, 2, 3].map((i): [Dot, Dot] => [[0.37 + i * 0.045, -0.06 + i * 0.02], [0.36 + i * 0.045, -0.01 + i * 0.02]])]);
    },
  }),
  // Sweeps up after the peacock
  (pen, kit, who) => drawGardener(pen, kit, who, {
    chest: [0.05, -0.67], head: [0.08, -0.84], hands: [[0.24, -0.46], [0.16, -0.58]], mouth: 'flat',
    tool: (own) => {
      own.line(deep(own.look, kit.wood, 0.2), 0.024, [0.08, -0.72], [0.36, -0.16]);
      own.poly(kit.gold, [[0.31, -0.19], [0.4, -0.15], [0.5, 0.01], [0.3, 0.01]], 0.014);
      fallen(own, kit, [[0.56, -0.02], [0.64, -0.05], [0.62, 0.0], [0.7, -0.01]]);
    },
  }),
  // Waters everything, just in case
  (pen, kit, who) => drawGardener(pen, kit, who, {
    hands: [[0.24, -0.54], [0.18, -0.5]],
    tool: (own) => {
      own.stroke(kit.red, 0.026, (c) => c.arc(0.27, -0.5, 0.075, Math.PI, TAU));
      own.box(kit.red, 0.18, -0.5, 0.18, 0.17, 0.015, 0.014);
      own.curve(kit.red, 0.034, [[0.36, -0.38], [0.44, -0.42], [0.52, -0.54]]);
      own.poly(kit.red, [[0.48, -0.56], [0.55, -0.52], [0.59, -0.57], [0.52, -0.62]], 0.012);
      own.lines(kit.water, 0.014, [0, 1, 2, 3].map((i): [Dot, Dot] => [[0.57 + i * 0.022, -0.52 + i * 0.06], [0.585 + i * 0.026, -0.47 + i * 0.06]]));
    },
  }),
  // Measures. Three millimetres too much.
  (pen, kit, who) => drawGardener(pen, kit, who, {
    chest: [0.03, -0.67], head: [0.07, -0.85], hands: [[0.3, -0.86], [0.26, -0.5]], mouth: 'flat',
    tool: (own) => {
      own.box(kit.gold, 0.28, -0.98, 0.045, 0.66, 0.004, 0.012);
      own.lines(own.look.ink, 0.01, Array.from({ length: 9 }, (_, i): [Dot, Dot] => [[0.282, -0.94 + i * 0.07], [0.282 + (i % 2 ? 0.016 : 0.028), -0.94 + i * 0.07]]));
    },
  }),
  // It was here a minute ago.
  (pen, kit, who) => drawGardener(pen, kit, who, { hands: [[0.24, -0.62], [-0.04, -0.98]], mouth: 'oh', tool: (own) => drawShears(own, kit, 0.28, -0.52, 1.3) }),
];

// scheme-mode: semantic — hedges from the greens, stone, clay and clothes from the other colours, lawn and gravel in tints of the background
export const topiaryAnimalPark: PatternGenerator = {
  name: 'topiary-animal-park',
  displayName: 'Topiary Animal Park',
  description:
    'A formal garden with gravel paths, fountains, steps and hedges clipped as animals that behave like animals: an elephant drinks from the fountain, a peacock drops leaves, a whale blows water and gardeners chase a green dog.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hedgeSize = getParam(options, paramDefs, 'hedgeSize');
    const order = getParam(options, paramDefs, 'order');
    const escapes = getParam(options, paramDefs, 'escapes');
    // Animals shrink more slowly than the slider grows, so their outlines stay readable. An oversampled canvas keeps their size.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.7 * getOversampleScale(options);
    const unit = Math.min(width, height) / (granularity * 1.3);

    const look = lookOf(bg, fgColors);
    const { brights, night, ink, pale } = look;
    const place = forkPlaces(rand);
    const [shiftX, shiftY, start, startPiece, startJob, dress] = rolls(place(0), 6);
    const few = fewHues(look);
    const leaf = nearestHue(brights, 130);
    const grey = lerpColor(ink, pale, 0.55);
    const showy = few ? brights : withoutColor(brights, leaf);
    const kit: Kit = {
      brights: showy.map((color) => toned(look, color, 0.66)),
      green: toned(look, leaf, few ? (night ? 0.6 : 0.4) : night ? 0.56 : 0.48),
      stone: toned(look, lerpColor(grey, nearestHue(brights, 40), 0.12), night ? 0.62 : 0.74),
      clay: near(look, 16, 0.52),
      water: light(look, toned(look, nearestHue(brights, 205), 0.72), 0.25),
      cream: lerpColor(pale, nearestHue(brights, 45), 0.06),
      red: near(look, 4, 0.52),
      gold: near(look, 46, 0.78),
      wood: toned(look, lerpColor(nearestHue(brights, 28), grey, 0.35), 0.52),
      order,
    };
    const greens = [kit.green, toned(look, lerpColor(leaf, nearestHue(brights, 60), 0.4), few ? 0.5 : 0.56), toned(look, lerpColor(leaf, nearestHue(brights, 190), 0.4), few ? 0.46 : 0.5)];
    const lawn = night ? lerpColor(ink, toned(look, leaf, 0.36), 0.3) : lerpColor(bg, toned(look, leaf, 0.7), 0.24);
    const gravel = night ? lerpColor(ink, toned(look, nearestHue(brights, 45), 0.5), 0.26) : lerpColor(bg, toned(look, nearestHue(brights, 45), 0.76), 0.3);
    const wall = night ? lerpColor(ink, toned(look, leaf, 0.4), 0.52) : lerpColor(lawn, toned(look, leaf, 0.5), 0.5);
    const haze = lerpColor(lawn, wall, 0.42);
    const warm = hasWarmth(brights);
    const skins = warm ? ['#f0c8a4', '#c98f62', '#8a5a3a', '#e2ac7e'] : [0.86, 0.72, 0.8, 0.66].map((tone) => toned(look, near(look, 25, 0.6), tone));
    const cloth = [210, 280, 175, 340].map((hue) => near(look, hue, 0.5));

    ctx.fillStyle = lawn;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const pen = new Pen(ctx, look, unit, 0.0045);
    const seen = (x: number, y: number, reach: number) => Math.abs(x) < halfW + reach && Math.abs(y) < halfH + reach;

    const SLOT = 0.43;
    const ROW = 0.76;
    const cols = Math.ceil(halfW / SLOT) + 3;
    const rows = Math.ceil(halfH / ROW) + 2;
    const size = 0.4 * hedgeSize;

    for (let row = -rows; row <= rows; row++) {
      const Y = (row + shiftY) * ROW;
      if (!seen(0, Y - 0.15, 0.72)) continue;
      const slotX = (i: number) => (i + shiftX + (row % 2 ? 0.5 : 0)) * SLOT;
      const big = (i: number) => mod(i, 2) === 0;

      // ── An avenue of pleached trees and a clipped wall far behind
      const crowns: Dot[] = [];
      for (let i = -cols; i <= cols; i++) if (!big(i)) crowns.push([slotX(i), Y - 0.44]);
      pen.lines(lerpColor(haze, ink, 0.12), 0.014, crowns.map(([x, y]): [Dot, Dot] => [[x, y], [x, Y - 0.1]]));
      pen.form(haze, (c) => crowns.forEach(([x, y]) => traceSmooth(c, Array.from({ length: 18 }, (_, k): Dot => {
        const a = (k / 18) * TAU;
        const [cx, cy] = [Math.cos(a), Math.sin(a)];
        const r = k % 2 ? 1.04 : 0.97;
        return [x + Math.sign(cx) * Math.abs(cx) ** 0.6 * 0.15 * r, y + Math.sign(cy) * Math.abs(cy) ** 0.6 * 0.095 * r];
      }))), 0);
      pen.form(lerpColor(haze, lawn, 0.45), (c) => crowns.forEach(([x, y]) => {
        for (let k = 0; k < 16; k++) {
          const [px, py] = [x + (grain(k, row) - 0.5) * 0.25, y + (grain(row, k + 3) - 0.6) * 0.15];
          c.moveTo(px, py);
          c.ellipse(px, py, 0.009, 0.0045, grain(k, 5) * TAU, 0, TAU);
        }
      }), 0);
      const top: Dot[] = [];
      for (let i = -cols; i <= cols; i++) {
        const x = slotX(i);
        if (big(i)) top.push([x - SLOT * 0.62, Y - 0.2], [x - SLOT * 0.62, Y - 0.27], [x + SLOT * 0.62, Y - 0.27], [x + SLOT * 0.62, Y - 0.2]);
      }
      pen.poly(wall, [[-halfW - 1, Y], [-halfW - 1, Y - 0.2], ...top.filter(([x]) => Math.abs(x) < halfW + 1), [halfW + 1, Y - 0.2], [halfW + 1, Y]], 0.004);
      const knobs: Dot[] = [];
      for (let i = -cols; i <= cols; i++) if (big(i)) for (const s of [-1, 1]) knobs.push([slotX(i) + s * SLOT * 0.56, Y - 0.285]);
      pen.dots(wall, 0.024, knobs);
      const specks: [Dot, Dot][] = [];
      for (let i = -Math.ceil(halfW / 0.03) - 1; i <= halfW / 0.03 + 1; i++) for (let j = 0; j < 6; j++) {
        const [a, b] = [grain(i, j + row * 7), grain(j + row * 5, i)];
        const [x, y] = [(i + a) * 0.03, Y - 0.19 + (j + b) * 0.03];
        specks.push([[x, y], [x + 0.007, y - 0.005]]);
      }
      pen.lines(lerpColor(wall, lawn, 0.4), 0.0035, specks);

      // ── The path
      pen.flat(gravel, -halfW - 0.1, Y - 0.02, halfW * 2 + 0.2, 0.2);
      pen.line(lerpColor(gravel, ink, 0.28), 0.004, [-halfW - 0.1, Y - 0.02], [halfW + 0.1, Y - 0.02]);
      for (const [k, tone] of [lerpColor(gravel, ink, night ? 0.4 : 0.24), lerpColor(gravel, pale, night ? 0.3 : 0.6)].entries()) {
        const pebbles: Dot[] = [];
        for (let i = -Math.ceil(halfW / 0.022) - 1; i <= halfW / 0.022 + 1; i++) for (let j = 0; j < 3; j++) pebbles.push([(i + grain(i, j + k * 9 + row)) * 0.022, Y + (j + grain(j + k * 5, i + row)) * 0.058]);
        pen.dots(tone, 0.0028, pebbles);
      }

      interface Actor {
        x: number;
        y: number;
        draw: () => void;
      }
      const actors: Actor[] = [];
      for (let i = -cols; i <= cols; i++) {
        const own = place(1, row, i);
        const [nudge, wayRoll, escapeRoll, whoRoll, jobRoll, toneRoll, gardener, pace] = rolls(own, 8);
        const x = slotX(i) + (nudge - 0.5) * (1 - order) * 0.12;
        if (!seen(x, Y, 0.9)) continue;
        const color = greens[Math.floor(toneRoll * greens.length)];
        const seed = Math.floor(toneRoll * 900) + mod(i, 50);
        const way = wayRoll < 0.5 ? -1 : 1;
        if (!big(i)) {
          // Everything between the animals stands in line.
          const k = (i - 1) / 2 + row;
          const piece = mod(k, 2) ? PIECES[mod(row + Math.floor(startPiece * 4), 4)] : mod(k, 4) === 0 ? fountain : PIECES[mod(row + 1 + Math.floor(startPiece * 4), 4)];
          actors.push({ x, y: Y, draw: () => pen.at(x, Y + 0.012, 0.35, (item) => {
            item.disc(withAlpha(ink, 0.2), 0.04, 0.005, 0.24, 0.035);
            piece(item, kit, greens[mod(row, 3)], seed);
          }, 0, false, 0.013) });
          continue;
        }
        const step = [2, 4, 7, 8][Math.floor(startJob * 4)];
        const beast = BEASTS[mod(Math.floor(start * BEASTS.length) + (i / 2) * step + row * 5, BEASTS.length)];
        const runs = escapeRoll < escapes * 0.62;
        const person: Person = {
          skin: pick(skins, whoRoll),
          hair: warm ? pick(['#3a2a22', '#6e4a2c', '#b9b2a6', '#a5562f'], pace) : deep(look, near(look, 25, 0.5), 0.6),
          shirt: cloth[mod(Math.floor(whoRoll * 17) + Math.floor(dress * 4), cloth.length)],
          trousers: deep(look, near(look, 220, 0.4), 0.4),
          apron: kit.cream,
        };
        const work = (job: Job, px: number, py: number, mirror: boolean) => actors.push({ x: px, y: py, draw: () => pen.at(px, py, 0.29, (human) => {
          human.disc(withAlpha(ink, 0.22), 0.04, 0.004, 0.22, 0.03);
          job(human, kit, person);
        }, 0, mirror, 0.014) });
        const box = pick([kit.clay, toned(look, nearestHue(showy, 210), 0.5), kit.cream], startPiece);
        const planter = (pen2: Pen, empty: boolean) => beast.basin ? pen2.at(0, 0.02, 0.4, (basin) => drawBasin(basin, kit, beast.stand * 2.7)) : drawBox(pen2, kit, beast.stand, box, empty);
        const ground = Y + 0.012 - 0.2 * size;
        if (!runs) {
          actors.push({ x, y: Y, draw: () => pen.at(x, ground, size, (item) => {
            item.disc(withAlpha(ink, 0.2), 0.05, 0.21, beast.stand * 1.25, 0.05);
            if (!beast.basin) planter(item, false);
            drawBeast(item, kit, beast, color, seed);
            if (beast.basin) planter(item, false);
          }, 0, way < 0, 0.012) });
          if (beast.front) actors.push({ x, y: Y + 0.03, draw: () => pen.at(x, ground, size, (item) => beast.front?.(item, kit), 0, way < 0, 0.012) });
          if (gardener < 0.7) {
            const side = pace < 0.5 ? -1 : 1;
            work(JOBS[mod(Math.floor(jobRoll * 6) + Math.floor(startJob * 6), 6)], x + side * SLOT * 0.66, Y + 0.1, side > 0);
          }
          continue;
        }
        // It has climbed out, and somebody has noticed.
        actors.push({ x, y: Y, draw: () => pen.at(x, ground, size, (item) => {
          item.disc(withAlpha(ink, 0.2), 0.05, 0.21, beast.stand * 1.25, 0.05);
          planter(item, true);
        }, 0, way < 0, 0.012) });
        const front = Y + 0.115;
        actors.push({ x: x + way * 0.13, y: front, draw: () => {
          const trail = Array.from({ length: 12 }, (_, k): Dot => [x - way * (0.02 + grain(k, i) * 0.5), front + (grain(i, k) - 0.5) * 0.07]);
          pen.form(light(look, color, 0.1), (c) => trail.forEach(([lx, ly], k) => {
            c.moveTo(lx, ly);
            c.ellipse(lx, ly, 0.013, 0.006, grain(k, 2) * TAU, 0, TAU);
          }), 0.004);
          pen.at(x + way * 0.13, front, size * 0.96, (item) => {
            item.disc(withAlpha(ink, 0.24), 0, 0.012, beast.stand * 1.2, 0.045);
            drawBeast(item, kit, beast, color, seed);
          }, way * (pace - 0.62) * 0.16, way < 0, 0.012);
        } });
        work(gardener < 0.4 ? chase : gardener < 0.72 ? catcher : JOBS[6], x - way * SLOT * 0.84, front + 0.01, way < 0);
      }
      actors.sort((a, b) => a.y - b.y || a.x - b.x);
      for (const { draw } of actors) draw();

      // ── Low box hedges along the path, with steps down to the next terrace
      for (let i = -cols; i <= cols; i++) {
        const x = slotX(i);
        if (!seen(x, Y, 0.5)) continue;
        if (!big(i) && mod((i - 1) / 2 + row, 4) === 0) {
          for (let k = 0; k < 4; k++) pen.box(lerpColor(kit.stone, ink, k * 0.07), x - 0.1 - k * 0.014, Y + 0.17 + k * 0.022, 0.2 + k * 0.028, 0.024, 0.002, 0.004);
          for (const s of [-1, 1]) {
            pen.box(kit.stone, x + s * 0.155 - 0.026, Y + 0.155, 0.052, 0.1, 0.003);
            pen.box(light(look, kit.stone, 0.35), x + s * 0.155 - 0.032, Y + 0.145, 0.064, 0.016, 0.003);
            pen.at(x + s * 0.155, Y + 0.115, 0.12, (ball) => bush(ball, { ...kit, order: 0.9 }, kit.green, oval(0, 0, 0.32, 0.3), true, i), 0, false, 0.036);
          }
          continue;
        }
        if (!big(i)) continue;
        const half = (SLOT * 0.86) / 0.4;
        pen.at(x, Y + 0.225, 0.4, (hedge) => {
          bush(hedge, kit, deep(look, kit.green, 0.12), evenly([[-half, 0.03], [-half, -0.12], [half, -0.12], [half, 0.03]], 0.034, false), false, i + row * 3);
          for (const s of [-1, 1]) bush(hedge, kit, kit.green, oval(s * (half - 0.05), -0.14, 0.085, 0.08), true, i);
        }, 0, false, 0.0115);
      }
    }
  },
};
