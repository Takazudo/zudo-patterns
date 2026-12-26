import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boxSize', label: 'Box Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'paradox', label: 'Paradox (possible to impossible)', min: 0, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cats', label: 'Cats (few to many)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Motifs shrink more slowly than the granularity grows and hardly below `smallest`
 * pixels, so they stay readable. The backing scale is taken out here, so the
 * oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  // At least seven tenths of the full size, so that the granularity still works on small pictures
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.7, smallest));
}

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
  const all = [bg, ...fgColors];
  // A palette without any contrast gets black or white as its second tone
  const flat = all.every((color) => contrastRatio(color, bg) < 1.4);
  const byLight = (flat ? [...all, contrastingColor(bg, ['#ffffff', '#111111'])] : all).sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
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
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.96, 0.76, 0.6, 0.86, 0.68]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e', '#cfc6bd'] : tones([0.08, 0.3, 0.02, 0.4, 0.18, 0.5]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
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

/** Points along a smooth line, with a width at each of them. */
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
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
    ctx.fill();
  }
  poly(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string | CanvasGradient, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const trace = (more: number) => {
      ctx.beginPath();
      spots.forEach(([x, y, w], i) => ctx.lineTo(x + Math.sin(heading[i]) * (w + more), y - Math.cos(heading[i]) * (w + more)));
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1 + more, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * (w + more), y + Math.cos(heading[i]) * (w + more));
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0 + more, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
      ctx.fill();
    };
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = color.startsWith('#') ? deep(look, color, 0.72) : look.ink;
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: (ctx: Ctx) => void) {
    const { ctx } = this;
    ctx.strokeStyle = this.flatColor ?? color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  /** Ornament inside an outline */
  clip(trace: (ctx: Ctx) => void, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

// ── Boxes made of small cubes, seen along the diagonal. Then depth cannot be seen, and a joint can lie. ─────────

type Spot = readonly [number, number, number];
interface Cube {
  at: Spot;
  /** In front of the cat inside */
  front?: boolean;
  /** Comes nearer, or goes further away, than it can */
  lie?: number;
}
interface Cell {
  corners: readonly (readonly [number, number])[];
  /** 0 top, 1 left, 2 right */
  face: number;
  front: boolean;
}
interface Build {
  cells: Cell[];
  edges: { from: readonly [number, number]; to: readonly [number, number]; front: boolean }[];
}
const SLOPE = Math.sqrt(3) / 2;
/** Places on the grid where all points along a line of sight are the same */
const flatten = ([x, y, z]: Spot): readonly [number, number] => [x - z, y - z];
const onPage = ([a, b]: readonly [number, number]): Dot => [(a - b) * SLOPE, (a + b) / 2];
const FACES = [
  [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
  [[0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1]],
  [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]],
] as const;
const HALVES = [[[0, 1, 2], [0, 2, 3]], [[0, 1, 2], [0, 2, 3]], [[0, 1, 2], [0, 2, 3]]] as const;

/** Finds what is seen in every small triangle, and where a line belongs. `loop` is the way round of a frame that ends where it began. */
function assemble(cubes: readonly Cube[], loop = 0): Build {
  const cyclic = loop > 0;
  const far = (i: number, k: number) => cyclic && Math.abs(i - k) > cubes.length / 2;
  const depth = cubes.map(({ at: [x, y, z], lie = 0 }) => x + y + z + lie);
  const seen = new Map<string, { index: number; face: number; corners: (readonly [number, number])[]; plane: number }>();
  for (const [index, { at }] of cubes.entries()) for (const [face, quad] of FACES.entries()) {
    const points = quad.map(([dx, dy, dz]) => flatten([at[0] + dx, at[1] + dy, at[2] + dz]));
    for (const half of HALVES[face]) {
      const corners = half.map((k) => points[k]);
      const key = `${corners[0][0] + corners[1][0] + corners[2][0]},${corners[0][1] + corners[1][1] + corners[2][1]}`;
      const now = seen.get(key);
      // Round the frame every joint looks right on its own
      const nearer = !now || depth[index] + (now && far(index, now.index) && index < now.index ? loop * 3 : 0) > depth[now.index] + (far(index, now.index) && now.index < index ? loop * 3 : 0);
      if (nearer) seen.set(key, { index, face, corners, plane: at[face === 0 ? 2 : face === 1 ? 1 : 0] });
    }
  }
  const sides = new Map<string, { from: readonly [number, number]; to: readonly [number, number]; cells: { index: number; face: number; plane: number }[] }>();
  const cells: Cell[] = [];
  for (const { index, face, corners, plane } of seen.values()) {
    cells.push({ corners, face, front: cubes[index].front ?? false });
    for (let k = 0; k < 3; k++) {
      const [p, q] = [corners[k], corners[(k + 1) % 3]];
      const key = [p.join(), q.join()].sort().join(' ');
      const side = sides.get(key) ?? { from: p, to: q, cells: [] };
      side.cells.push({ index, face, plane });
      sides.set(key, side);
    }
  }
  const edges: Build['edges'] = [];
  for (const { from, to, cells: [a, b] } of sides.values()) {
    const joined = b && a.face === b.face && (a.plane === b.plane || (far(a.index, b.index) && Math.abs(a.plane - b.plane) === loop));
    if (!joined) edges.push({ from, to, front: Boolean(cubes[a.index].front || (b && cubes[b.index].front)) });
  }
  return { cells, edges };
}
const beam = (from: Spot, axis: 0 | 1 | 2, long: number, extra: Omit<Cube, 'at'> = {}): Cube[] => Array.from({ length: long }, (_, i) => ({ at: from.map((value, k) => value + (k === axis ? i : 0)) as unknown as Spot, ...extra }));
const block = (from: Spot, size: Spot): Cube[] => {
  const result: Cube[] = [];
  for (let x = 0; x < size[0]; x++) for (let y = 0; y < size[1]; y++) for (let z = 0; z < size[2]; z++) if (x === size[0] - 1 || y === size[1] - 1 || z === size[2] - 1) result.push({ at: [from[0] + x, from[1] + y, from[2] + z] });
  return result;
};
/** A frame of twelve beams. With a lie the post at the back passes in front of the rail before it. */
function crate(nx: number, ny: number, nz: number, lies: boolean): Cube[] {
  const [x, y, z] = [nx - 1, ny - 1, nz - 1];
  return [
    ...beam([0, 0, 0], 0, nx),
    ...beam([0, 0, 0], 1, ny),
    ...beam([0, 0, z], 0, nx),
    ...beam([0, 0, z], 1, ny),
    ...beam([x, 0, 0], 2, nz),
    ...beam([0, y, 0], 2, nz),
    ...beam([0, 0, 1], 2, nz - 2, lies ? { lie: 60, front: true } : {}),
    ...beam([0, y, 0], 0, nx, { front: !lies }),
    ...beam([x, 0, 0], 1, ny, { front: true }),
    ...beam([0, y, z], 0, nx, { front: true }),
    ...beam([x, 0, z], 1, ny, { front: true }),
    ...beam([x, y, 1], 2, nz - 2, lies ? { lie: -60 } : { front: true }),
  ];
}
/** Goes round and comes back to a place that is `loop` nearer to us */
function frame(way: readonly (readonly [0 | 1 | 2, number])[], lies: boolean): Build {
  const cubes: Cube[] = [];
  const at = [0, 0, 0];
  for (const [axis, long] of way) for (let i = 0; i < Math.abs(long); i++) {
    cubes.push({ at: [at[0], at[1], at[2]] });
    at[axis] += Math.sign(long);
  }
  return assemble(lies ? cubes : cubes.slice(0, -2), lies ? at[0] : 0);
}
/** Two floors. The posts start at the front below and arrive at the back above. */
function belvedere(nx: number, ny: number, high: number, lies: boolean): Cube[] {
  const y = ny - 1;
  const ring = (z: number, front: boolean) => [...beam([0, 0, z], 0, nx), ...beam([0, 0, z], 1, ny), ...beam([0, y, z], 0, nx, { front }), ...beam([nx - 1, 0, z], 1, ny, { front })];
  const posts = lies
    ? [...beam([y + 1, y, 1], 2, high + y - 1, { lie: -0.5, front: true }), ...beam([nx - 1, y, 1], 2, high + y - 1, { lie: -0.5, front: true }), ...beam([0, 0, 1], 2, high - 1), ...beam([nx - 1 - y - 1, 0, 1], 2, Math.max(1, high - y - 1))]
    : [...beam([0, y, 1], 2, high - 1, { front: true }), ...beam([nx - 1, y, 1], 2, high - 1, { front: true }), ...beam([0, 0, 1], 2, high - 1), ...beam([nx - 1, 0, 1], 2, high - 1)];
  return [...ring(0, false), ...ring(high, true).map((cube) => (lies && cube.front ? { ...cube, lie: 30 } : cube)), ...posts];
}

type Pose = 'sit' | 'side' | 'back' | 'loaf' | 'curl' | 'walk' | 'stretch' | 'belly' | 'hang' | 'peek' | 'reach' | 'drape' | 'leap' | 'lick';
interface Place {
  at: Spot;
  poses: readonly Pose[];
  size: number;
  turn?: number;
  mirror?: boolean;
  /** Before all beams, not between them */
  outside?: boolean;
  /** Only with enough cats */
  extra?: boolean;
}
interface Model {
  /** Honest or not */
  builds: readonly [Build, Build];
  places: readonly Place[];
  /** Middle of the drawing, in cubes, and the size of a cube */
  middle: Dot;
  scale: number;
  tunnel?: boolean;
}
function model(make: (lies: boolean) => Build, places: readonly Place[], tunnel = false): Model {
  const builds = [make(false), make(true)] as const;
  const points = builds[1].cells.flatMap(({ corners }) => corners.map(onPage));
  const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
  const [left, right, top, low] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return { builds, places, middle: [(left + right) / 2, (top + low) / 2], scale: Math.min(1.32 / (right - left), 1.2 / (low - top)), tunnel };
}
const MODELS: readonly Model[] = [
  model((lies) => assemble(crate(10, 6, 8, lies)), [
    { at: [4.6, 2.8, 1], poses: ['sit', 'loaf', 'lick'], size: 4.7 },
    { at: [7.5, 0.6, 8], poses: ['back', 'curl', 'side'], size: 4.2, extra: true },
  ]),
  model((lies) => frame([[0, 8], [1, 8], [2, 8]], lies), [
    { at: [8.5, 5.2, 1], poses: ['drape', 'side'], size: 4.4, outside: true },
    { at: [5.6, 4.8, 0], poses: ['hang'], size: 4, outside: true, extra: true },
  ]),
  model((lies) => assemble(belvedere(10, 5, 8, lies)), [
    { at: [4.2, 2.2, 1], poses: ['walk', 'stretch', 'loaf'], size: 4.8 },
    { at: [6.6, 2.4, 9], poses: ['curl', 'back', 'lick'], size: 4, outside: true, extra: true },
  ]),
  // Is the small cube missing, or is it there?
  model((lies) => assemble(lies ? block([0, 0, 0], [8, 8, 8]).filter(({ at: [x, y, z] }) => x < 4 || y < 4 || z < 4).concat(beam([3, 3, 4], 2, 4), beam([4, 3, 4], 0, 4).flatMap(({ at: [x, y, z] }) => [0, 1, 2, 3].map((k): Cube => ({ at: [x, y, z + k] }))), beam([3, 4, 4], 1, 4).flatMap(({ at: [x, y, z] }) => [0, 1, 2, 3].map((k): Cube => ({ at: [x, y, z + k] }))), beam([4, 4, 3], 0, 4).flatMap(({ at: [x, y, z] }) => [0, 1, 2, 3].map((k): Cube => ({ at: [x, y + k, z] })))) : block([0, 0, 0], [8, 8, 8])), [
    { at: [6, 6.2, 4], poses: ['sit', 'lick', 'loaf'], size: 4, outside: true },
    { at: [3, 8, 4.6], poses: ['side'], size: 3.6, turn: -Math.PI * 2 / 3, outside: true },
    { at: [8, 1.6, 4.2], poses: ['back', 'curl'], size: 3.2, turn: Math.PI * 2 / 3, outside: true, extra: true },
  ]),
  model((lies) => frame([[0, 9], [1, 5], [0, -4], [2, 5]], lies), [
    { at: [4.6, 0.6, 1], poses: ['side', 'sit', 'lick'], size: 4.2, outside: true },
    { at: [7, 5.5, 1], poses: ['loaf', 'drape'], size: 3.8, outside: true, extra: true },
  ]),
  // In on the left, and out above itself
  model(() => assemble(block([0, 0, 0], [9, 6, 5])), [], true),
  model((lies) => assemble(crate(6, 9, 9, lies)), [
    { at: [2.6, 4.6, 1], poses: ['reach', 'sit', 'hang'], size: 5.4 },
    { at: [0.6, 6.4, 9], poses: ['curl', 'loaf', 'back'], size: 3.6, extra: true },
  ]),
  model((lies) => frame([[0, 5], [1, 3], [0, 3], [1, 5], [2, 8]], lies), [
    { at: [8.5, 6.4, 1], poses: ['back', 'side'], size: 3.9, outside: true },
    { at: [3.4, 0.5, 1], poses: ['peek', 'loaf'], size: 4, outside: true, extra: true },
  ]),
  model((lies) => frame([[0, 4], [1, 9], [0, 5], [2, 9]], lies), [
    { at: [4.4, 5.6, 1], poses: ['stretch', 'loaf', 'curl'], size: 4.2, outside: true },
    { at: [9.5, 9.4, 6], poses: ['peek', 'hang'], size: 4, outside: true, extra: true },
  ]),
];

function drawBuild(pen: Pen, { cells, edges }: Build, tones: readonly string[], line: string, frontOnly: boolean) {
  const { ctx } = pen;
  for (const [face, tone] of tones.entries()) {
    ctx.beginPath();
    for (const { corners, face: own, front } of cells) {
      if (own !== face || (frontOnly && !front)) continue;
      ctx.moveTo(...onPage(corners[0]));
      ctx.lineTo(...onPage(corners[1]));
      ctx.lineTo(...onPage(corners[2]));
      ctx.closePath();
    }
    ctx.fillStyle = tone;
    ctx.strokeStyle = tone;
    ctx.lineWidth = 0.7 / pen.pixel;
    ctx.fill();
    ctx.stroke();
  }
  ctx.beginPath();
  for (const { from, to, front } of edges) if (!frontOnly || front) {
    ctx.moveTo(...onPage(from));
    ctx.lineTo(...onPage(to));
  }
  ctx.strokeStyle = line;
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(0.13, 1.3 / pen.pixel);
  ctx.stroke();
}

// ── Cats, about one unit tall, feet at y = 0, those in profile look right ─────────

interface Coat {
  fur: string;
  mark: string;
  belly: string;
  eye: string;
  nose: string;
  line: string;
  /** 0 one colour, 1 stripes, 2 patches, 3 white chest and socks, 4 dark face and paws */
  kind: number;
  collar: string | null;
}
type Mood = 'awake' | 'asleep' | 'wide' | 'proud';

/** The head seen from the front, with a radius of `r` */
function catHead(pen: Pen, coat: Coat, x: number, y: number, r: number, mood: Mood, tilt = 0) {
  pen.at(x, y, r, (p) => {
    const { fur, mark, belly, eye, nose, line, kind } = coat;
    const { look } = p;
    const head = (c: Ctx) => {
      c.moveTo(-0.92, -1.08);
      c.quadraticCurveTo(-0.6, -0.96, -0.38, -0.76);
      c.quadraticCurveTo(0, -0.86, 0.38, -0.76);
      c.quadraticCurveTo(0.6, -0.96, 0.92, -1.08);
      c.bezierCurveTo(1.14, -0.5, 1.2, 0.72, 0, 0.78);
      c.bezierCurveTo(-1.2, 0.72, -1.14, -0.5, -0.92, -1.08);
      c.closePath();
    };
    p.form(fur, head);
    p.clip(head, () => {
      if (kind === 4) p.disc(mark, 0, 0.22, 0.62, 0.62);
      if (kind === 2) p.disc(mark, 0.66, -0.5, 0.62, 0.72, 0.3);
      if (kind === 3) p.blob(belly, [[0, -0.5], [0.3, 0.1], [0.72, 0.46], [0, 1], [-0.72, 0.46], [-0.3, 0.1]], 0);
      if (kind === 4 || kind === 3) for (const side of [-1, 1]) p.disc(mark, side * 0.84, -0.92, 0.26, 0.34);
      if (kind === 1) {
        for (const dx of [-0.24, 0, 0.24]) p.limb(mark, [[dx, -0.86], [dx * 0.7, -0.44]], [0.07, 0.025], 0);
        for (const side of [-1, 1]) for (const dy of [0.02, 0.26]) p.limb(mark, [[side * 1.1, dy], [side * 0.72, dy + 0.05]], [0.06, 0.02], 0);
      }
      if (kind !== 4) p.disc(belly, 0, 0.42, 0.36, 0.26);
    });
    for (const side of [-1, 1]) p.facet(nose, [side * 0.8, -0.88], [side * 0.86, -0.58], [side * 0.54, -0.72]);
    const over = kind === 4 ? distinct(mark, [look.pale, look.ink], 60) : line;
    for (const side of [-1, 1]) {
      const ex = side * 0.42;
      if (mood === 'asleep') p.arc(over, 0.09, ex, -0.04, 0.17, 0.2, Math.PI - 0.2);
      else if (mood === 'proud') p.arc(over, 0.09, ex, 0.12, 0.17, Math.PI + 0.2, -0.2);
      else {
        const wide = mood === 'wide' ? 1.22 : 1;
        p.disc(eye, ex, 0.02, 0.2 * wide, 0.17 * wide);
        p.disc(look.ink, ex, 0.02, mood === 'wide' ? 0.13 : 0.06, 0.15 * wide);
        p.arc(over, 0.05, ex, 0.02, 0.2 * wide, Math.PI, TAU);
      }
      p.curve(over, 0.055, [[0, 0.38], [side * 0.1, 0.5], [side * 0.26, 0.46]]);
      for (const dy of [-0.06, 0.08]) p.line(line, 0.035, [side * 0.56, 0.36 + dy], [side * 1.24, 0.3 + dy * 3]);
    }
    p.poly(nose, [[-0.11, 0.25], [0.11, 0.25], [0, 0.37]], 0.03);
  }, tilt, false, Math.max(0.07, pen.rim / r));
}
/** Markings inside the outline of a body */
function dapple(pen: Pen, coat: Coat, trace: (ctx: Ctx) => void, spots: readonly Dot[], angle = 0) {
  if (coat.kind !== 1 && coat.kind !== 2) return;
  pen.clip(trace, () => {
    for (const [i, [x, y]] of spots.entries()) {
      if (coat.kind === 1) pen.limb(coat.mark, [polar(0.15, angle - 0.25, x, y), [x, y], polar(-0.13, angle + 0.25, x, y)], [0.012, 0.028, 0.012], 0);
      else if (i % 3 === 0) pen.disc(coat.mark, x, y, 0.17, 0.13, i);
    }
  });
}
const paws = (pen: Pen, { fur, belly, mark, kind }: Coat, ...spots: Dot[]) => {
  for (const [x, y] of spots) pen.ball(kind === 3 ? belly : kind === 4 ? mark : fur, x, y, 0.075, 0.05);
};
const tail = (pen: Pen, { fur, mark, kind }: Coat, points: readonly Dot[]) => {
  pen.limb(fur, points, [0.055, 0.052, 0.046, 0.036]);
  if (kind) pen.limb(kind === 3 ? fur : mark, points.slice(-2), [0.03, 0.036], 0);
};
const chest = (pen: Pen, { belly, kind }: Coat, trace: (ctx: Ctx) => void, x: number, y: number, rx: number, ry: number) => {
  if (kind === 3) pen.clip(trace, () => pen.disc(belly, x, y, rx, ry));
};
const band = (pen: Pen, { collar }: Coat, from: Dot, to: Dot) => {
  if (!collar) return;
  pen.curve(collar, 0.045, [from, [(from[0] + to[0]) / 2, Math.max(from[1], to[1]) + 0.03], to]);
  pen.ball(near(pen.look, 48, 0.8), (from[0] + to[0]) / 2, Math.max(from[1], to[1]) + 0.06, 0.028);
};

const CATS: Record<Pose, (pen: Pen, coat: Coat, mood: Mood) => void> = {
  sit: (pen, coat, mood) => {
    tail(pen, coat, [[0.2, -0.06], [0.4, -0.05], [0.46, -0.2], [0.38, -0.32]]);
    const body = (c: Ctx) => traceSmooth(c, [[-0.28, 0], [-0.3, -0.2], [-0.18, -0.52], [0, -0.62], [0.18, -0.52], [0.3, -0.2], [0.28, 0]]);
    pen.form(coat.fur, body);
    dapple(pen, coat, body, [[-0.24, -0.24], [0.24, -0.24], [-0.2, -0.38], [0.2, -0.38], [0.26, -0.1], [-0.26, -0.1]]);
    chest(pen, coat, body, 0, -0.34, 0.12, 0.24);
    for (const x of [-0.07, 0.07]) pen.limb(coat.fur, [[x, -0.3], [x, -0.04]], [0.055, 0.052], pen.rim * 0.8);
    paws(pen, coat, [-0.08, -0.03], [0.08, -0.03]);
    band(pen, coat, [-0.15, -0.54], [0.15, -0.54]);
    catHead(pen, coat, 0, -0.76, 0.27, mood);
  },
  side: (pen, coat, mood) => {
    tail(pen, coat, [[-0.24, -0.06], [-0.44, 0.0], [-0.54, 0.16], [-0.46, 0.3]]);
    const body = (c: Ctx) => traceSmooth(c, [[-0.32, 0], [-0.34, -0.24], [-0.16, -0.5], [0.1, -0.62], [0.24, -0.44], [0.22, -0.16], [0.24, 0]]);
    pen.form(coat.fur, body);
    dapple(pen, coat, body, [[-0.3, -0.3], [-0.2, -0.42], [-0.32, -0.16], [-0.08, -0.54]], 0.8);
    chest(pen, coat, body, 0.24, -0.4, 0.1, 0.2);
    pen.arc(coat.line, 0.02, -0.12, -0.14, 0.15, 3.2, 5.4);
    pen.limb(coat.fur, [[0.14, -0.36], [0.17, -0.04]], [0.06, 0.05], pen.rim * 0.8);
    paws(pen, coat, [0.2, -0.03], [-0.08, -0.03]);
    band(pen, coat, [0.0, -0.58], [0.26, -0.5]);
    catHead(pen, coat, 0.16, -0.76, 0.26, mood, 0.06);
  },
  back: (pen, coat) => {
    const body = (c: Ctx) => traceSmooth(c, [[-0.28, 0], [-0.3, -0.2], [-0.2, -0.5], [0, -0.62], [0.2, -0.5], [0.3, -0.2], [0.28, 0]]);
    pen.form(coat.fur, body);
    dapple(pen, coat, body, [[0, -0.5], [0, -0.38], [0, -0.26], [0, -0.14]]);
    if (coat.collar) pen.curve(coat.collar, 0.045, [[-0.15, -0.55], [0, -0.51], [0.15, -0.55]]);
    pen.form(coat.fur, (c) => {
      c.moveTo(-0.25, -1.04);
      c.quadraticCurveTo(-0.16, -0.98, -0.1, -0.95);
      c.quadraticCurveTo(0, -0.98, 0.1, -0.95);
      c.quadraticCurveTo(0.16, -0.98, 0.25, -1.04);
      c.bezierCurveTo(0.31, -0.86, 0.3, -0.56, 0, -0.55);
      c.bezierCurveTo(-0.3, -0.56, -0.31, -0.86, -0.25, -1.04);
    });
    if (coat.kind === 1) for (const x of [-0.07, 0, 0.07]) pen.limb(coat.mark, [[x, -0.9], [x, -0.76]], [0.018, 0.008], 0);
    tail(pen, coat, [[0.06, -0.06], [0.14, 0.14], [0.06, 0.34], [0.2, 0.46]]);
  },
  loaf: (pen, coat, mood) => {
    const body = (c: Ctx) => traceSmooth(c, [[-0.46, -0.02], [-0.48, -0.24], [-0.26, -0.44], [0.2, -0.44], [0.46, -0.24], [0.44, -0.02], [0, 0.02]]);
    pen.form(coat.fur, body);
    dapple(pen, coat, body, [[-0.38, -0.24], [-0.26, -0.34], [-0.12, -0.38], [-0.42, -0.1], [0.4, -0.2]]);
    tail(pen, coat, [[-0.42, -0.08], [-0.3, 0.0], [-0.1, 0.0], [0.02, -0.04]]);
    chest(pen, coat, body, 0.2, -0.06, 0.16, 0.12);
    catHead(pen, coat, 0.18, -0.46, 0.27, mood);
  },
  curl: (pen, coat) => {
    const body = (c: Ctx) => c.ellipse(0, -0.24, 0.48, 0.27, 0, 0, TAU);
    pen.form(coat.fur, body);
    dapple(pen, coat, body, [[-0.3, -0.34], [-0.14, -0.42], [0.04, -0.44], [-0.4, -0.2]], 0.3);
    catHead(pen, coat, 0.2, -0.22, 0.23, 'asleep', 0.35);
    tail(pen, coat, [[-0.44, -0.16], [-0.3, 0.0], [0.02, 0.0], [0.26, -0.02]]);
  },
  walk: (pen, coat, mood) => {
    tail(pen, coat, [[-0.38, -0.4], [-0.56, -0.52], [-0.52, -0.76], [-0.64, -0.88]]);
    const far = { ...coat, fur: coat.line === coat.fur ? coat.fur : lerpColor(coat.fur, coat.line, 0.2) };
    pen.limb(far.fur, [[-0.24, -0.26], [-0.16, -0.12], [-0.2, -0.03]], [0.07, 0.045, 0.045]);
    pen.limb(far.fur, [[0.26, -0.28], [0.36, -0.14], [0.42, -0.05]], [0.06, 0.045, 0.045]);
    const body = (c: Ctx) => traceSmooth(c, [[-0.42, -0.24], [-0.4, -0.44], [-0.1, -0.46], [0.24, -0.5], [0.38, -0.36], [0.28, -0.2], [-0.1, -0.2]]);
    pen.form(coat.fur, body);
    dapple(pen, coat, body, [[-0.3, -0.4], [-0.16, -0.4], [-0.02, -0.42], [0.12, -0.44]], 1.5);
    pen.limb(coat.fur, [[-0.32, -0.3], [-0.38, -0.14], [-0.34, -0.03]], [0.09, 0.05, 0.045]);
    pen.limb(coat.fur, [[0.22, -0.3], [0.18, -0.14], [0.22, -0.03]], [0.07, 0.048, 0.045]);
    paws(pen, coat, [-0.3, -0.03], [0.25, -0.03]);
    catHead(pen, coat, 0.42, -0.6, 0.24, mood, 0.05);
  },
  stretch: (pen, coat) => {
    tail(pen, coat, [[-0.36, -0.52], [-0.44, -0.72], [-0.34, -0.9], [-0.42, -1.02]]);
    const body = (c: Ctx) => traceSmooth(c, [[-0.46, -0.36], [-0.36, -0.58], [-0.12, -0.44], [0.16, -0.26], [0.32, -0.1], [0.14, -0.06], [-0.18, -0.22]]);
    pen.limb(coat.fur, [[-0.36, -0.36], [-0.3, -0.18], [-0.36, -0.03]], [0.1, 0.055, 0.045]);
    pen.form(coat.fur, body);
    dapple(pen, coat, body, [[-0.32, -0.48], [-0.2, -0.42], [-0.08, -0.36], [0.04, -0.28]], 1.9);
    for (const dy of [0, 0.02]) pen.limb(coat.fur, [[0.14, -0.14], [0.36, -0.05 + dy], [0.62, -0.04 + dy]], [0.07, 0.05, 0.05]);
    paws(pen, coat, [-0.32, -0.03], [0.62, -0.03]);
    catHead(pen, coat, 0.3, -0.32, 0.24, 'proud', -0.1);
  },
  belly: (pen, coat) => {
    tail(pen, coat, [[-0.4, -0.12], [-0.58, -0.04], [-0.7, -0.12], [-0.76, -0.26]]);
    const body = (c: Ctx) => traceSmooth(c, [[-0.46, -0.06], [-0.44, -0.28], [-0.1, -0.38], [0.24, -0.32], [0.3, -0.06], [-0.1, 0.0]]);
    pen.form(coat.fur, body);
    pen.disc(coat.belly, -0.08, -0.26, 0.26, 0.09);
    for (const [x, d] of [[-0.36, -0.1], [-0.2, 0.06], [0.08, -0.05], [0.2, 0.08]]) {
      pen.limb(coat.fur, [[x, -0.26], [x + d * 0.4, -0.44], [x + d + 0.05, -0.52]], [0.065, 0.045, 0.045]);
      paws(pen, coat, [x + d + 0.07, -0.53]);
    }
    catHead(pen, coat, 0.46, -0.2, 0.24, 'proud', 2.5);
  },
  hang: (pen, coat) => {
    // The edge is at y = 0, everything else hangs below
    tail(pen, coat, [[0.02, 0.74], [0.14, 0.92], [0.06, 1.06], [0.16, 1.16]]);
    for (const side of [-1, 1]) pen.limb(coat.fur, [[side * 0.12, 0.62], [side * 0.17, 0.82], [side * 0.13, 0.94]], [0.085, 0.055, 0.045]);
    const body = (c: Ctx) => traceSmooth(c, [[-0.17, 0.2], [0.17, 0.2], [0.2, 0.5], [0.17, 0.76], [-0.17, 0.76], [-0.2, 0.5]]);
    pen.form(coat.fur, body);
    pen.disc(coat.belly, 0, 0.52, 0.1, 0.2);
    dapple(pen, coat, body, [[-0.2, 0.4], [0.2, 0.4], [-0.2, 0.56], [0.2, 0.56]]);
    for (const side of [-1, 1]) pen.limb(coat.fur, [[side * 0.13, 0.32], [side * 0.22, 0.14], [side * 0.2, -0.02]], [0.06, 0.05, 0.05]);
    paws(pen, coat, [-0.2, -0.03], [0.2, -0.03]);
    catHead(pen, coat, 0, 0.2, 0.25, 'wide');
  },
  peek: (pen, coat) => {
    catHead(pen, coat, 0, -0.14, 0.29, 'wide');
    paws(pen, coat, [-0.3, 0.02], [0.3, 0.02]);
  },
  reach: (pen, coat) => {
    tail(pen, coat, [[-0.1, -0.1], [-0.32, -0.02], [-0.44, -0.12], [-0.42, -0.28]]);
    for (const x of [-0.12, 0.12]) pen.limb(coat.fur, [[x, -0.24], [x * 1.3, -0.12], [x, -0.03]], [0.1, 0.06, 0.05]);
    const body = (c: Ctx) => traceSmooth(c, [[-0.2, -0.12], [-0.19, -0.44], [-0.14, -0.76], [0.14, -0.76], [0.19, -0.44], [0.2, -0.12]]);
    pen.form(coat.fur, body);
    pen.disc(coat.belly, 0, -0.42, 0.1, 0.24);
    dapple(pen, coat, body, [[-0.2, -0.3], [0.2, -0.3], [-0.2, -0.5], [0.2, -0.5]]);
    pen.limb(coat.fur, [[-0.12, -0.66], [-0.26, -0.82], [-0.24, -1.06]], [0.06, 0.05, 0.045]);
    pen.limb(coat.fur, [[0.12, -0.66], [0.3, -0.84], [0.32, -1.14]], [0.06, 0.05, 0.045]);
    paws(pen, coat, [-0.12, -0.03], [0.12, -0.03], [-0.24, -1.07], [0.32, -1.15]);
    catHead(pen, coat, 0, -0.84, 0.25, 'wide');
  },
  drape: (pen, coat) => {
    tail(pen, coat, [[-0.4, -0.12], [-0.54, 0.08], [-0.48, 0.32], [-0.58, 0.44]]);
    const body = (c: Ctx) => traceSmooth(c, [[-0.48, -0.04], [-0.46, -0.24], [-0.1, -0.3], [0.26, -0.28], [0.4, -0.1], [0.2, 0.0], [-0.2, 0.02]]);
    for (const [x, long] of [[-0.3, 0.24], [0.16, 0.28]]) {
      pen.limb(coat.fur, [[x, -0.08], [x + 0.02, long * 0.5], [x, long]], [0.07, 0.05, 0.045]);
      paws(pen, coat, [x, long]);
    }
    pen.form(coat.fur, body);
    dapple(pen, coat, body, [[-0.36, -0.2], [-0.22, -0.24], [-0.08, -0.26], [0.06, -0.26]], 1.5);
    catHead(pen, coat, 0.4, -0.2, 0.24, 'asleep', 0.12);
  },
  leap: (pen, coat) => {
    tail(pen, coat, [[-0.4, -0.3], [-0.58, -0.24], [-0.74, -0.34], [-0.84, -0.26]]);
    pen.limb(coat.fur, [[-0.32, -0.26], [-0.52, -0.1], [-0.66, -0.02]], [0.09, 0.05, 0.045]);
    const body = (c: Ctx) => traceSmooth(c, [[-0.44, -0.22], [-0.38, -0.42], [0, -0.52], [0.32, -0.58], [0.38, -0.38], [0.1, -0.26], [-0.2, -0.18]]);
    pen.form(coat.fur, body);
    dapple(pen, coat, body, [[-0.28, -0.4], [-0.14, -0.44], [0, -0.48], [0.14, -0.5]], 1.4);
    for (const dy of [0, 0.1]) {
      pen.limb(coat.fur, [[0.28, -0.44], [0.5, -0.46 + dy], [0.68, -0.52 + dy]], [0.065, 0.048, 0.045]);
      paws(pen, coat, [0.7, -0.53 + dy]);
    }
    catHead(pen, coat, 0.36, -0.72, 0.24, 'wide');
  },
  lick: (pen, coat) => {
    tail(pen, coat, [[-0.22, -0.06], [-0.42, -0.02], [-0.5, -0.16], [-0.42, -0.28]]);
    const body = (c: Ctx) => traceSmooth(c, [[-0.28, 0], [-0.3, -0.2], [-0.18, -0.52], [0, -0.62], [0.18, -0.52], [0.3, -0.2], [0.28, 0]]);
    pen.form(coat.fur, body);
    dapple(pen, coat, body, [[-0.24, -0.24], [0.24, -0.24], [-0.2, -0.38], [0.26, -0.1]]);
    chest(pen, coat, body, 0, -0.34, 0.12, 0.24);
    pen.limb(coat.fur, [[-0.07, -0.3], [-0.07, -0.04]], [0.055, 0.052], pen.rim * 0.8);
    paws(pen, coat, [-0.08, -0.03]);
    catHead(pen, coat, 0.0, -0.76, 0.26, 'asleep', 0.14);
    pen.limb(coat.fur, [[0.14, -0.44], [0.27, -0.42], [0.15, -0.56]], [0.055, 0.05, 0.05]);
    paws(pen, coat, [0.11, -0.58]);
    pen.blob(coat.nose, [[0.0, -0.64], [0.06, -0.63], [0.07, -0.57], [0.01, -0.58]], 0.014);
  },
};

/** What a cat can lose under a box */
const TOYS: readonly ((pen: Pen, color: (index: number) => string) => void)[] = [
  // Wool
  (pen, color) => {
    const wool = color(0);
    pen.curve(wool, 0.022, [[0.08, -0.01], [0.24, 0.02], [0.34, -0.03], [0.46, 0.01]]);
    pen.ball(wool, 0, -0.11, 0.115);
    for (const [a, b] of [[-0.6, 1.4], [0.5, 2.5], [2.2, 4.4]]) pen.arc(light(pen.look, wool, 0.45), 0.014, a * 0.02, -0.11, 0.07, a, b);
  },
  // A mouse on wheels
  (pen, color) => {
    const { look } = pen;
    pen.curve(color(1), 0.016, [[-0.13, -0.04], [-0.24, -0.02], [-0.28, -0.1]]);
    pen.blob(color(0), [[-0.15, -0.02], [-0.12, -0.12], [0, -0.14], [0.14, -0.06], [0.17, -0.02]]);
    pen.ball(color(1), 0.02, -0.14, 0.04);
    pen.disc(look.ink, 0.1, -0.075, 0.012);
    for (const x of [-0.08, 0.08]) pen.ball(look.ink, x, -0.01, 0.028);
  },
  // Supper
  (pen, color) => {
    const { look } = pen;
    pen.ball(near(look, 25, 0.42), 0, -0.09, 0.12, 0.035);
    for (const x of [-0.05, 0.02, 0.06]) pen.disc(near(look, 25, 0.55), x, -0.105, 0.026, 0.018);
    pen.poly(color(0), [[-0.13, -0.085], [0.13, -0.085], [0.16, 0], [-0.16, 0]]);
    pen.blob(look.pale, [[-0.06, -0.045], [0, -0.065], [0.04, -0.045], [0.08, -0.065], [0.08, -0.025], [0.04, -0.045], [0, -0.025]], 0);
  },
  // Paper
  (pen) => {
    const { look } = pen;
    pen.poly(look.pale, [[-0.1, -0.02], [-0.11, -0.13], [-0.02, -0.18], [0.08, -0.15], [0.12, -0.05], [0.04, 0]]);
    for (const points of [[[-0.11, -0.13], [0, -0.09], [0.04, 0]], [[0, -0.09], [0.08, -0.15]]] as Dot[][]) pen.line(lerpColor(look.pale, look.ink, 0.35), 0.01, ...points);
  },
];

export const impossibleBoxCats: PatternGenerator = {
  name: 'impossible-box-cats',
  displayName: 'Impossible Box Cats',
  description: 'Cats have moved into boxes that cannot exist. The post at the back stands in front, a corner goes in and out, one cat walks in on the left and comes out above itself, and one has found a floor that is a wall.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const [places, order] = [forkPlaces(rand), forkRand(rand)];
    const [slideX, slideY, firstModel, firstColor, firstCoat, firstToy] = rolls(order, 6);
    const boxSize = getParam(options, paramDefs, 'boxSize');
    const paradox = getParam(options, paramDefs, 'paradox');
    const crowd = getParam(options, paramDefs, 'cats');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), boxSize * 0.42, 118);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const ground = look.single ? lerpColor(bg, brights[0], night ? 0.1 : 0.08) : lerpColor(bg, near(look, 345, night ? 0.24 : 0.82), night ? 0.3 : 0.42);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);

    // The floor can be read as steps, too
    const tile = 0.24;
    const [tileX, tileY] = [tile * SLOPE * 2, tile * 1.5];
    ctx.fillStyle = ground;
    ctx.fillRect(-halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (const [side, by] of [[-1, 0.035], [1, 0.075]] as const) {
      ctx.fillStyle = lerpColor(ground, night ? pale : ink, by);
      ctx.beginPath();
      for (let row = Math.floor((-halfY - 1) / tileY); row * tileY < halfY + 1; row++) for (let col = Math.floor((-halfX - 1) / tileX); col * tileX < halfX + 1; col++) {
        const [x, y] = [(col + (wrap(row, 2) ? 0.5 : 0)) * tileX, row * tileY];
        ctx.moveTo(x, y);
        ctx.lineTo(x + side * tile * SLOPE, y - tile / 2);
        ctx.lineTo(x + side * tile * SLOPE, y + tile / 2);
        ctx.lineTo(x, y + tile);
        ctx.closePath();
      }
      ctx.fill();
    }

    const shown = brights.filter((color) => contrastRatio(color, ground) >= 1.3);
    const pool = shown.length > 1 ? shown : [...shown, night ? pale : ink, lerpColor(ink, pale, 0.5)];
    const wood = look.single ? brights[0] : near(look, 34, 0.62);
    const card = look.single ? brights[1] : lerpColor(near(look, 28, 0.55), lerpColor(ink, pale, 0.6), 0.25);
    const paints = [wood, pool[0], card, pool[1 % pool.length], wood, pool[2 % pool.length], pool[3 % pool.length]];
    const shade = lerpColor(ground, night ? '#000000' : ink, night ? 0.34 : 0.13);
    const ginger = look.single ? brights[0] : near(look, 24, 0.56);
    const coats: readonly (readonly [string, string, number])[] = [
      [ginger, deep(look, ginger, 0.32), 1],
      [ink, lerpColor(ink, pale, 0.16), 3],
      [pale, look.single ? brights[0] : ginger, 2],
      [lerpColor(ink, pale, 0.56), lerpColor(ink, pale, 0.34), 1],
      [lerpColor(pale, ginger, 0.18), lerpColor(ink, look.single ? pale : ginger, 0.24), 4],
      [lerpColor(ink, pale, 0.14), ink, 0],
      [lerpColor(ink, pale, 0.44), lerpColor(ink, pale, 0.7), 3],
    ];
    const [stepX, stepY] = [1.5, 1.3];
    const [cols, rows] = [Math.ceil(halfX / stepX) + 2, Math.ceil(halfY / stepY) + 2];
    for (let row = -rows; row <= rows; row++) for (let col = -cols; col <= cols; col++) {
      const own = rolls(places(col, row), 16);
      const x = (col + slideX - 0.5 + (wrap(row, 2) ? 0.5 : 0)) * stepX + (own[0] - 0.5) * 0.08;
      const y = (row + slideY - 0.5) * stepY + (own[1] - 0.5) * 0.08;
      if (Math.abs(x) > halfX + 1.05 || Math.abs(y) > halfY + 1) continue;
      const serial = col + row * 2 + Math.floor(firstColor * 7);
      const color = (index: number) => pool[wrap(serial + index, pool.length)];
      pen.at(x + stepX / 2, y + 0.46 + own[2] * 0.08, 1, (p) => {
        p.disc(shade, 0.02, 0, 0.17, 0.035);
        TOYS[wrap(col + row * 3 + Math.floor(firstToy * TOYS.length), TOYS.length)](p, color);
      });
      const { builds, places: seats, middle, scale, tunnel } = MODELS[wrap(col * 4 + row * 7 + Math.floor(firstModel * MODELS.length), MODELS.length)];
      const build = builds[own[3] * 0.98 < paradox ? 1 : 0];
      const paint = distinct(ground, [paints[wrap(serial * 3, paints.length)], wood, ink], 50);
      const tones = [light(look, paint, 0.5), paint, deep(look, paint, 0.42)];
      const line = distinct(paint, [ink, deep(look, paint, 0.85), pale], 50);
      const coatOf = (index: number): Coat => {
        const list = coats.filter(([fur]) => contrastRatio(fur, ground) >= 1.15 || contrastRatio(fur, ink) > 1.3);
        const [fur, mark, kind] = list[wrap(col * 2 + row * 3 + index * 4 + Math.floor(firstCoat * list.length), list.length)];
        const edge = distinct(fur, [ink, pale], 90);
        return {
          fur,
          mark,
          kind,
          belly: kind === 3 ? pale : light(look, fur, 0.4),
          eye: distinct(kind === 4 ? mark : fur, [near(look, wrap(index + col, 2) ? 55 : 120, 0.78), pale, ink], 60),
          nose: look.single ? lerpColor(ink, pale, 0.7) : near(look, 355, 0.66),
          line: edge,
          collar: own[12 + (index % 3)] < 0.45 ? distinct(fur, [color(index + 1), color(index + 2), pale], 80) : null,
        };
      };
      const moodAt = (roll: number): Mood => pick(['awake', 'proud', 'wide', 'awake', 'asleep'] as const, roll);
      pen.at(x, y + 0.02, scale, (p) => {
        p.disc(shade, 0.02 / scale, 0.55 / scale, 0.5 / scale, 0.11 / scale);
        p.at(-middle[0], -middle[1], 1, (q) => {
          const cat = (place: Place, index: number) => {
            const [px, py] = onPage(flatten(place.at));
            const pose = place.poses[Math.floor(own[5 + index] * place.poses.length)];
            q.at(px, py, place.size, (c) => CATS[pose](c, coatOf(index), moodAt(own[8 + index])), place.turn ?? 0, own[10 + (index % 2)] < 0.5, 0.024);
          };
          const guests = seats.filter(({ extra }, index) => !extra || (own[14] * 0.9 + index * 0.02) < crowd);
          // The rim follows the size of the cats, not of the cubes
          if (tunnel) {
            const coat = coatOf(0);
            drawBuild(q, build, tones, line, false);
            const dark = deep(look, paint, 0.82);
            // Printed on the side: this way up, and handle with care
            const print = deep(look, tones[2], 0.5);
            const onSide = (u: number, v: number): Dot => onPage(flatten([9, u, v]));
            for (const u of [4.4, 3.2]) {
              q.line(print, 0.16, onSide(u, 1.3), onSide(u, 3.4));
              q.line(print, 0.16, onSide(u + 0.45, 2.8), onSide(u, 3.5), onSide(u - 0.45, 2.8));
            }
            q.line(print, 0.16, onSide(4.9, 0.8), onSide(2.7, 0.8));
            q.facet(print, onSide(2, 3.4), onSide(0.8, 3.4), onSide(1.2, 2.3), onSide(1.6, 2.3));
            q.line(print, 0.16, onSide(1.4, 2.4), onSide(1.4, 1.4));
            q.line(print, 0.16, onSide(1.9, 1.3), onSide(0.9, 1.3));
            const door = [[1.2, 6, 0.4], [7.6, 6, 0.4], [7.6, 6, 4.2], [1.2, 6, 4.2]] as const;
            q.poly(dark, door.map((spot) => onPage(flatten(spot))), 0.13);
            const hatch = [[2.2, 1, 5], [8, 1, 5], [8, 4.8, 5], [2.2, 4.8, 5]] as const;
            q.poly(dark, hatch.map((spot) => onPage(flatten(spot))), 0.13);
            const [ox, oy] = onPage(flatten([5.2, 3.2, 5]));
            q.at(ox, oy + 0.4, 4.6, (c) => {
              c.clip((t) => t.rect(-1, -2, 2, 2.06), () => {
                c.limb(coat.fur, [[0.02, 0.2], [0, -0.3]], [0.22, 0.2]);
                if (coat.kind === 3) c.disc(coat.belly, 0, -0.1, 0.11, 0.2);
              });
              band(c, coat, [-0.17, -0.24], [0.17, -0.24]);
              for (const side of [-1, 1]) c.limb(coat.fur, [[side * 0.17, -0.1], [side * 0.3, 0.02], [side * 0.32, 0.12]], [0.055, 0.05, 0.05]);
              paws(c, coat, [-0.32, 0.13], [0.32, 0.13]);
              catHead(c, coat, 0, -0.5, 0.28, 'wide', own[10] < 0.5 ? 0.16 : -0.16);
            }, 0, false, 0.024);
            // The same cat, still on its way in
            const [ix, iy] = onPage(flatten([3.9, 6.6, 0]));
            q.at(ix, iy, 4.4, (c) => {
              for (const [dx, dy] of [[0.12, -0.04], [-0.16, 0.05]]) {
                c.limb(coat.fur, [[dx + 0.06, -0.3], [dx + 0.05, -0.14], [dx, dy]], [0.13, 0.065, 0.05]);
                paws(c, coat, [dx - 0.02, dy]);
              }
              const rump = (t: Ctx) => traceSmooth(t, [[-0.3, -0.24], [-0.2, -0.52], [0.1, -0.62], [0.32, -0.56], [0.36, -0.28], [0.1, -0.12]]);
              c.form(coat.fur, rump);
              dapple(c, coat, rump, [[-0.14, -0.42], [0.02, -0.48], [0.18, -0.52]], 1.2);
              tail(c, coat, [[-0.2, -0.44], [-0.4, -0.56], [-0.42, -0.8], [-0.56, -0.92]]);
            }, 0, false, 0.024);
            return;
          }
          drawBuild(q, build, tones, line, false);
          for (const place of guests) if (!place.outside) cat(place, seats.indexOf(place));
          drawBuild(q, build, tones, line, true);
          for (const place of guests) if (place.outside) cat(place, seats.indexOf(place));
        });
      }, 0, false, 0.13);
    }
    ctx.restore();
  },
};
