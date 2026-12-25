import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  hslToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHex,
  rgbToHsl,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bottleSize', label: 'Bottle Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'layers', label: 'Sand Layers', min: 6, max: 16, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'pictures', label: 'Pictures (some to all)', min: 0.4, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Trace = (ctx: Ctx) => void;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const luminance = (color: string) => contrastRatio(color, '#000000');

// ── Colours ─────────────────────────────────────────────────────────────────

/** k black, w white, r red, o orange, y yellow, g green, e deep green, b blue, s sky, p pink, v violet, n brown. */
type Role = 'k' | 'w' | 'r' | 'o' | 'y' | 'g' | 'e' | 'b' | 's' | 'p' | 'v' | 'n';

/** Wished hue, and how deep the colour is when a palette has only tints to offer. */
const ROLES: readonly [Role, number, number][] = [
  ['r', 4, 0.6],
  ['y', 46, 0.18],
  ['g', 140, 0.5],
  ['b', 215, 0.74],
  ['o', 28, 0.36],
  ['p', 335, 0.28],
  ['v', 280, 0.62],
  ['s', 195, 0.22],
  ['e', 150, 0.8],
  ['n', 24, 0.76],
];

function far(a: string, b: string): number {
  const [p, q] = [hexToRgb(a), hexToRgb(b)];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

/** Degrees between a colour and a hue; a grey is far from all of them. */
function hueGap(color: string, hue: number): number {
  const { h, s } = rgbToHsl(...hexToRgb(color));
  return s < 15 ? 180 : Math.min(Math.abs(h - hue), 360 - Math.abs(h - hue));
}

/** The same hue at the lightness of a pastel, without going grey. */
function paler(color: string): string {
  const { h, s, l } = rgbToHsl(...hexToRgb(color));
  return rgbToHex(...hslToRgb(h, s, Math.max(l, 74)));
}

function sands(all: readonly string[], light: string, dark: string): Record<Role, string> {
  // A blue black counts as black, not as the palette's blue.
  const chroma = (color: string) => Math.max(...hexToRgb(color)) - Math.min(...hexToRgb(color));
  const strongest = Math.max(...all.map(chroma));
  const vivid = all.filter((color) => chroma(color) >= Math.max(28, strongest * 0.3));
  const pool = vivid.length > 0 ? vivid : all;
  const colors: Partial<Record<Role, string>> = { k: lerpColor(dark, light, 0.05), w: lerpColor(light, dark, 0.03) };
  let unused = pool;
  for (const [role, hue, depth] of ROLES) {
    const [any, own] = [nearestHue(pool, hue), nearestHue(unused, hue)];
    const near = hueGap(own, hue) < 45 ? own : any;
    const others = unused.filter((color) => color !== near);
    unused = others.length > 0 ? others : pool;
    let color = lerpColor(near, lerpColor(light, dark, depth), hueGap(near, hue) < 45 ? 0 : 0.65);
    // Orange may be mixed from red and yellow.
    if (role === 'o' && hueGap(own, hue) >= 45 && colors.r && colors.y) color = lerpColor(colors.r, colors.y, 0.5);
    if (role === 'n' || role === 'e') color = lerpColor(color, dark, 0.45);
    if (role === 's' || role === 'p') color = paler(color);
    const taken = Object.values(colors);
    for (let i = 0; i < 4 && taken.some((other) => far(other, color) < 42); i++) {
      color = lerpColor(color, depth < 0.5 ? light : dark, 0.22);
    }
    colors[role] = color;
  }
  return colors as Record<Role, string>;
}

/** Path data with absolute M, L, Q, C and Z. */
function pathOf(data: string): Trace {
  const steps = [...data.matchAll(/([MLQCZ])([^MLQCZ]*)/g)].map(([, name, rest]) => ({ name, at: (rest.match(/-?[\d.]+/g) ?? []).map(Number) }));
  return (ctx) => {
    for (const { name, at } of steps) {
      if (name === 'M') ctx.moveTo(at[0], at[1]);
      else if (name === 'L') ctx.lineTo(at[0], at[1]);
      else if (name === 'Q') ctx.quadraticCurveTo(at[0], at[1], at[2], at[3]);
      else if (name === 'C') ctx.bezierCurveTo(at[0], at[1], at[2], at[3], at[4], at[5]);
      else ctx.closePath();
    }
  };
}

const disc = (x: number, y: number, rx: number, ry = rx): string => {
  const [k, m] = [rx * 0.552, ry * 0.552];
  return `M${x + rx} ${y} C${x + rx} ${y + m} ${x + k} ${y + ry} ${x} ${y + ry} C${x - k} ${y + ry} ${x - rx} ${y + m} ${x - rx} ${y} C${x - rx} ${y - m} ${x - k} ${y - ry} ${x} ${y - ry} C${x + k} ${y - ry} ${x + rx} ${y - m} ${x + rx} ${y} Z`;
};
// ── Glass ───────────────────────────────────────────────────────────────────

/** Half the breadth at some heights, from the base at 0 to the lip at 1. Sand reaches up to `full`. */
interface Form {
  points: readonly Dot[];
  full: number;
  /** Room for a picture between these heights. */
  view: Dot;
}
const FORMS: readonly Form[] = [
  // Round flask
  { points: [[0, 0.24], [0.02, 0.29], [0.18, 0.37], [0.38, 0.375], [0.56, 0.27], [0.67, 0.12], [0.73, 0.085], [0.9, 0.085], [0.91, 0.115], [1, 0.115]], full: 0.62, view: [0.17, 0.53] },
  // Straight bottle
  { points: [[0, 0.21], [0.02, 0.235], [0.6, 0.235], [0.7, 0.19], [0.77, 0.085], [0.9, 0.08], [0.91, 0.11], [1, 0.11]], full: 0.7, view: [0.22, 0.6] },
  // Wide jar
  { points: [[0, 0.32], [0.02, 0.35], [0.66, 0.35], [0.75, 0.31], [0.8, 0.22], [0.9, 0.22], [0.91, 0.25], [1, 0.25]], full: 0.74, view: [0.2, 0.62] },
  // Amphora
  { points: [[0, 0.15], [0.03, 0.18], [0.24, 0.31], [0.44, 0.335], [0.6, 0.23], [0.72, 0.095], [0.9, 0.08], [0.91, 0.11], [1, 0.11]], full: 0.64, view: [0.24, 0.56] },
  // Cone
  { points: [[0, 0.36], [0.03, 0.385], [0.3, 0.3], [0.58, 0.16], [0.7, 0.085], [0.9, 0.08], [0.91, 0.11], [1, 0.11]], full: 0.62, view: [0.12, 0.46] },
  // Gourd
  { points: [[0, 0.2], [0.03, 0.25], [0.2, 0.33], [0.36, 0.28], [0.46, 0.185], [0.56, 0.22], [0.66, 0.2], [0.76, 0.09], [0.9, 0.08], [0.91, 0.11], [1, 0.11]], full: 0.72, view: [0.08, 0.38] },
  // Broad flask
  { points: [[0, 0.36], [0.03, 0.41], [0.26, 0.44], [0.46, 0.4], [0.6, 0.24], [0.68, 0.11], [0.74, 0.095], [0.9, 0.095], [0.91, 0.125], [1, 0.125]], full: 0.6, view: [0.16, 0.5] },
];
const SAMPLES = 44;

/** Half the breadth at each of the sampled heights, on a smooth line through the points. */
function profile({ points }: Form): number[] {
  return Array.from({ length: SAMPLES + 1 }, (_, i) => {
    const t = i / SAMPLES;
    let k = 0;
    while (k < points.length - 2 && points[k + 1][0] < t) k++;
    const [p0, p1, p2, p3] = [points[Math.max(0, k - 1)], points[k], points[k + 1], points[Math.min(points.length - 1, k + 2)]];
    const u = (t - p1[0]) / (p2[0] - p1[0]);
    const slope = (a: Dot, b: Dot) => ((b[1] - a[1]) / Math.max(0.02, b[0] - a[0])) * (p2[0] - p1[0]);
    const [m1, m2] = [slope(p0, p2), slope(p1, p3)].map((m) => Math.max(-0.14, Math.min(0.14, m)));
    return Math.max(0.05, (2 * u ** 3 - 3 * u ** 2 + 1) * p1[1] + (u ** 3 - 2 * u ** 2 + u) * m1 + (-2 * u ** 3 + 3 * u ** 2) * p2[1] + (u ** 3 - u ** 2) * m2);
  });
}
const PROFILES = FORMS.map(profile);

/** Outline of a bottle up to `top`, with the walls moved in by `inset`. */
function traceBottle(ctx: Ctx, half: readonly number[], inset: number, top = 1, floor = inset) {
  const last = Math.round(top * SAMPLES);
  const first = Math.ceil(floor * SAMPLES);
  ctx.moveTo(0, -floor);
  for (let i = first; i <= last; i++) ctx.lineTo(half[i] - inset, -Math.max(floor, i / SAMPLES));
  for (let i = last; i >= first; i--) ctx.lineTo(-half[i] + inset, -Math.max(floor, i / SAMPLES));
  ctx.closePath();
}

// ── Sand ────────────────────────────────────────────────────────────────────

/** Height of a layer's upper edge at `x`. */
type Edge = (x: number) => number;

interface Shelf {
  ctx: Ctx;
  sand: Record<Role, string>;
  light: string;
  dark: string;
  bg: string;
  wood: string;
  shade: string;
  night: boolean;
  /** Screen pixels per unit of a bottle. */
  unitScale: number;
  /** Size of a grain, at least one screen pixel. */
  grain: number;
}

const REACH = 0.48;

/** Loose grains along a line that was just traced: dots of its own colour that stray into the next one. */
function strayGrains(ctx: Ctx, color: string, grain: number, trace: () => void) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  for (const [size, gap, shift] of grain > 0.0122 ? ([[1, 2.3, 0]] as const) : ([[1, 2.3, 0], [0.8, 5.1, 2]] as const)) {
    ctx.lineWidth = grain * size;
    ctx.setLineDash([0.0001, grain * gap]);
    ctx.save();
    ctx.translate(0, -grain * shift * 0.6);
    ctx.beginPath();
    trace();
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

/** Fill everything below an edge. */
function pour(shelf: Shelf, color: string, edge: Edge) {
  const { ctx, grain } = shelf;
  const steps = shelf.unitScale < 90 ? 40 : 72;
  const line = () => {
    for (let i = 0; i <= steps; i++) {
      const x = -REACH + (i / steps) * REACH * 2;
      if (i === 0) ctx.moveTo(x, -edge(x));
      else ctx.lineTo(x, -edge(x));
    }
  };
  ctx.fillStyle = color;
  ctx.beginPath();
  line();
  ctx.lineTo(REACH, 0.02);
  ctx.lineTo(-REACH, 0.02);
  ctx.closePath();
  ctx.fill();
  strayGrains(ctx, color, grain, line);
}

function shapeIn(shelf: Shelf, color: string, trace: Trace) {
  const { ctx, grain } = shelf;
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx);
  ctx.fill();
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  // The shape may be drawn at its own scale, so undo that for the grains.
  const { a, b } = ctx.getTransform();
  const scale = Math.hypot(a, b) / shelf.unitScale;
  ctx.lineWidth = (grain * 0.9) / scale;
  ctx.setLineDash([0.0001, (grain * 2.2) / scale]);
  ctx.stroke();
  ctx.restore();
}

const wavy = (rand: Rand, base: number, height: number): Edge => {
  const [p1, p2, f1, f2] = rolls(rand, 4);
  return (x) => base + height * (0.65 * Math.sin(x * mix(6, 11, f1) + p1 * TAU) + 0.35 * Math.sin(x * mix(15, 24, f2) + p2 * TAU));
};
const zigzag = (base: number, height: number, pitch: number, shift: number): Edge => (x) => base + height * (Math.abs((((x / pitch + shift) % 1) + 1) % 1 * 2 - 1) - 0.5) * 2;
const scallop = (base: number, height: number, pitch: number, shift: number): Edge => (x) => base + height * (Math.abs(Math.sin((x / pitch + shift) * Math.PI)) - 0.5) * 2;
/** Dents that a stick made from above, sharp at the tip. */
const poked = (edge: Edge, spots: readonly number[], depth: number, wide: number): Edge => (x) =>
  edge(x) - spots.reduce((sum, spot) => sum + Math.exp(-Math.abs(x - spot) / wide), 0) * depth;

// ── Pictures, one unit high with their feet at y = 0 ────────────────────────

const CAMEL = pathOf(
  'M-0.68 -0.8 C-0.68 -0.88 -0.58 -0.92 -0.5 -0.9 L-0.47 -0.97 L-0.43 -0.89 C-0.36 -0.86 -0.37 -0.78 -0.41 -0.71 C-0.43 -0.6 -0.37 -0.5 -0.29 -0.56 C-0.23 -0.62 -0.2 -0.66 -0.18 -0.7 C-0.13 -0.82 -0.1 -0.98 0 -0.98 C0.1 -0.98 0.11 -0.8 0.18 -0.7 C0.26 -0.66 0.4 -0.68 0.47 -0.55 C0.52 -0.47 0.53 -0.36 0.55 -0.24 L0.51 -0.22 C0.49 -0.3 0.48 -0.34 0.46 -0.38 L0.44 -0.22 L0.47 0 L0.38 0 L0.35 -0.2 L0.31 -0.32 L0.27 -0.18 L0.28 0 L0.2 0 L0.18 -0.18 L0.18 -0.31 C0.08 -0.28 -0.02 -0.28 -0.1 -0.31 L-0.12 -0.18 L-0.1 0 L-0.18 0 L-0.2 -0.18 L-0.21 -0.33 L-0.27 -0.18 L-0.26 0 L-0.34 0 L-0.35 -0.18 L-0.31 -0.36 C-0.42 -0.38 -0.5 -0.46 -0.52 -0.58 C-0.54 -0.66 -0.52 -0.7 -0.54 -0.74 C-0.6 -0.72 -0.66 -0.74 -0.68 -0.8 Z',
);
const BLANKET = pathOf('M-0.17 -0.74 C-0.12 -0.86 -0.09 -1 0 -1 C0.1 -1 0.12 -0.84 0.18 -0.74 L0.15 -0.46 L0.09 -0.4 L0.03 -0.46 L-0.03 -0.4 L-0.09 -0.46 L-0.15 -0.42 Z');
const TRUNK = pathOf('M-0.06 0 C0.02 -0.26 0.02 -0.5 -0.02 -0.78 L0.05 -0.78 C0.1 -0.5 0.1 -0.24 0.07 0 Z');
const FRONDS = pathOf(
  'M0.01 -0.78 C-0.14 -0.98 -0.36 -0.94 -0.48 -0.7 C-0.32 -0.78 -0.18 -0.78 -0.06 -0.74 C-0.24 -0.72 -0.36 -0.58 -0.34 -0.4 C-0.24 -0.56 -0.12 -0.66 0.02 -0.72 C0.16 -0.66 0.28 -0.56 0.38 -0.4 C0.4 -0.58 0.28 -0.72 0.1 -0.74 C0.22 -0.78 0.36 -0.78 0.52 -0.7 C0.4 -0.94 0.18 -0.98 0.04 -0.8 C0.1 -0.94 0.12 -1.02 0.06 -1.14 C-0.04 -1.02 -0.02 -0.9 0.01 -0.78 Z',
);
const BIRD = pathOf('M-0.6 -0.3 C-0.36 -0.42 -0.16 -0.34 0 -0.1 C0.16 -0.34 0.36 -0.42 0.6 -0.3 C0.4 -0.28 0.2 -0.16 0.08 0.06 C0.04 0.12 -0.04 0.12 -0.08 0.06 C-0.2 -0.16 -0.4 -0.28 -0.6 -0.3 Z');
const CACTUS = pathOf('M-0.1 0 L-0.1 -0.3 L-0.2 -0.3 C-0.36 -0.3 -0.38 -0.42 -0.38 -0.62 C-0.38 -0.74 -0.24 -0.74 -0.24 -0.62 L-0.24 -0.46 L-0.1 -0.46 L-0.1 -0.86 C-0.1 -1.04 0.1 -1.04 0.1 -0.86 L0.1 -0.58 L0.24 -0.58 L0.24 -0.74 C0.24 -0.86 0.38 -0.86 0.38 -0.74 C0.38 -0.54 0.36 -0.42 0.2 -0.42 L0.1 -0.42 L0.1 0 Z');
const HULL = pathOf('M-0.5 -0.2 L0.52 -0.2 C0.44 -0.06 0.36 0 0.26 0 L-0.3 0 C-0.4 0 -0.46 -0.08 -0.5 -0.2 Z');
const SAILS = pathOf('M0.02 -1 C0.26 -0.78 0.4 -0.5 0.42 -0.27 L0.02 -0.27 Z M-0.04 -0.86 L-0.04 -0.27 L-0.4 -0.27 C-0.34 -0.48 -0.2 -0.7 -0.04 -0.86 Z');
const FISH = pathOf('M-0.6 -0.5 C-0.36 -0.86 0.1 -0.86 0.32 -0.54 C0.42 -0.66 0.5 -0.76 0.64 -0.8 C0.58 -0.6 0.58 -0.42 0.64 -0.2 C0.5 -0.24 0.42 -0.36 0.32 -0.46 C0.1 -0.14 -0.36 -0.14 -0.6 -0.5 Z');
const DOMES = pathOf(
  'M-0.8 0 L-0.8 -0.4 L-0.62 -0.4 C-0.62 -0.58 -0.5 -0.62 -0.46 -0.74 C-0.42 -0.62 -0.3 -0.58 -0.3 -0.4 L-0.24 -0.4 L-0.24 -0.52 C-0.24 -0.76 -0.06 -0.82 0 -1 C0.06 -0.82 0.24 -0.76 0.24 -0.52 L0.24 -0.34 L0.42 -0.34 L0.42 -0.78 L0.5 -0.94 L0.58 -0.78 L0.58 -0.34 L0.82 -0.34 L0.82 0 Z',
);
const DOORS = pathOf('M-0.1 0 L-0.1 -0.2 Q0 -0.34 0.1 -0.2 L0.1 0 Z M-0.54 -0.06 L-0.54 -0.2 Q-0.46 -0.3 -0.38 -0.2 L-0.38 -0.06 Z M0.62 -0.06 L0.62 -0.16 Q0.68 -0.24 0.74 -0.16 L0.74 -0.06 Z M0.47 -0.5 L0.47 -0.62 L0.53 -0.62 L0.53 -0.5 Z M-0.08 -0.44 L-0.08 -0.52 Q0 -0.62 0.08 -0.52 L0.08 -0.44 Z');

type Painter = (shelf: Shelf, frame: { low: number; high: number; half: number; sky: string }, rand: Rand) => void;

function put(shelf: Shelf, color: string, trace: Trace, x: number, y: number, size: number, flip = false, turn = 0) {
  const { ctx } = shelf;
  ctx.save();
  ctx.translate(x, -y);
  ctx.rotate(turn);
  ctx.scale(flip ? -size : size, size);
  shapeIn(shelf, color, trace);
  ctx.restore();
}

/** The colour if it shows on `ground`, else the next one that does. */
const seen = (shelf: Shelf, ground: string, ...wishes: Role[]): string => contrastingColor(ground, [...wishes.map((role) => shelf.sand[role]), shelf.sand.k, shelf.sand.w], 1.7);

/** A disc for the sun or the moon. */
function sun(shelf: Shelf, sky: string, wishes: readonly Role[], x: number, y: number, size: number) {
  const color = contrastingColor(sky, ([...wishes, 'w', 'y', 'r', 'v', 'k'] as Role[]).map((role) => shelf.sand[role]), 1.32);
  put(shelf, color, pathOf(disc(0, 0, 0.5)), x, y, size);
}

/** Two dunes with a lit side, from `low` up to about a third of the picture. */
function dunes(shelf: Shelf, low: number, rise: number, rand: Rand, near: Role, far: Role): Edge {
  const [a, b] = rolls(rand, 2);
  const [c1, c2] = [mix(-0.22, 0.1, a), mix(-0.05, 0.2, b)];
  pour(shelf, shelf.sand[far], (x) => low + rise * (0.5 + 0.7 * Math.exp(-((x - c1) ** 2) / 0.02)));
  const front: Edge = (x) => low + rise * (0.1 + 0.62 * Math.exp(-((x - c2) ** 2) / 0.05));
  pour(shelf, shelf.sand[near], front);
  return front;
}

const PAINTERS: readonly Painter[] = [
  // Caravan
  (shelf, { low, high, half, sky }, rand) => {
    const [sunX, flip, wide] = rolls(rand, 3);
    const tall = high - low;
    sun(shelf, sky, ['y', 'o'], mix(-0.4, 0.4, sunX) * half, low + tall * 0.8, tall * 0.3);
    const ground = dunes(shelf, low, tall * 0.34, rand, 'y', 'o');
    const size = Math.min(tall * 0.62, half * 0.95);
    const back = flip < 0.5;
    const camel = (x: number, s: number, cloth: Role) => {
      const y = ground(x) - s * 0.06;
      put(shelf, seen(shelf, shelf.sand.y, 'n', 'k'), CAMEL, x, y, s, back);
      put(shelf, seen(shelf, shelf.sand.n, cloth, 'w'), BLANKET, x, y, s, back);
    };
    camel((back ? 1 : -1) * half * 0.42, size, 'r');
    camel((back ? -1 : 1) * half * mix(0.44, 0.56, wide), size * 0.66, 'b');
  },
  // Oasis
  (shelf, { low, high, half, sky }, rand) => {
    const [sunX, lean] = rolls(rand, 2);
    const tall = high - low;
    sun(shelf, sky, ['r', 'o', 'y'], mix(-0.3, 0.3, sunX) * half, low + tall * 0.62, tall * 0.34);
    dunes(shelf, low, tall * 0.26, rand, 'y', 'o');
    const palm = (x: number, y: number, s: number, flip: boolean) => {
      put(shelf, seen(shelf, sky, 'n', 'k'), TRUNK, x, y, s, flip);
      put(shelf, seen(shelf, sky, 'g', 'e'), FRONDS, x, y, s, flip);
    };
    palm(-half * 0.44, low + tall * 0.12, tall * 0.86, lean < 0.5);
    palm(half * 0.42, low + tall * 0.14, tall * 0.66, lean < 0.5);
    pour(shelf, shelf.sand.b, (x) => low + tall * 0.13 - Math.abs(x) * 0.12);
    pour(shelf, shelf.sand.s, (x) => low + tall * 0.075 - Math.abs(x) * 0.1);
  },
  // Birds above hills
  (shelf, { low, high, half, sky }, rand) => {
    const tall = high - low;
    sun(shelf, sky, ['o', 'r'], mix(-0.3, 0.3, rand()) * half, low + tall * 0.42, tall * 0.42);
    pour(shelf, shelf.sand.v, (x) => low + tall * (0.3 + 0.1 * Math.sin(x * 18 + 1)));
    pour(shelf, shelf.sand.e, (x) => low + tall * (0.17 + 0.07 * Math.sin(x * 14 + 4)));
    for (const [x, y, s] of [[-0.52, 0.8, 0.4], [0.02, 0.66, 0.52], [0.5, 0.86, 0.38], [0.52, 0.52, 0.3]]) {
      put(shelf, seen(shelf, sky, 'k', 'b'), BIRD, x * half, low + tall * y, s * tall * 0.86, false, (rand() - 0.5) * 0.4);
    }
  },
  // Boat on the waves
  (shelf, { low, high, half, sky }, rand) => {
    const [side, sunX] = rolls(rand, 2);
    const tall = high - low;
    sun(shelf, sky, ['y', 'o'], (sunX < 0.5 ? -0.55 : 0.55) * half, low + tall * 0.82, tall * 0.24);
    const x = (side - 0.5) * half * 0.3;
    put(shelf, seen(shelf, sky, 'w', 'r'), SAILS, x, low + tall * 0.27, tall * 0.72);
    put(shelf, seen(shelf, sky, 'r', 'n'), HULL, x, low + tall * 0.27, tall * 0.72);
    const pitch = half * 0.42;
    pour(shelf, shelf.sand.b, scallop(low + tall * 0.24, tall * 0.045, pitch, 0));
    pour(shelf, shelf.sand.s, scallop(low + tall * 0.12, tall * 0.045, pitch, 0.5));
    pour(shelf, shelf.sand.w, scallop(low + tall * 0.02, tall * 0.045, pitch, 0));
  },
  // Snowy peaks
  (shelf, { low, high, half, sky }, rand) => {
    const [moonX, shift] = rolls(rand, 2);
    const tall = high - low;
    sun(shelf, sky, ['w', 'y'], mix(-0.5, 0.5, moonX) * half, low + tall * 0.84, tall * 0.2);
    const pitch = half * 0.92;
    pour(shelf, shelf.sand.v, zigzag(low + tall * 0.42, tall * 0.26, pitch, shift + 0.5));
    pour(shelf, shelf.sand.w, zigzag(low + tall * 0.36, tall * 0.34, pitch, shift));
    pour(shelf, shelf.sand.b, (x) => Math.min(zigzag(low + tall * 0.36, tall * 0.34, pitch, shift)(x), low + tall * 0.5 + tall * 0.05 * Math.sin((x / pitch) * TAU * 3)));
    pour(shelf, shelf.sand.e, zigzag(low + tall * 0.1, tall * 0.05, half * 0.2, 0));
  },
  // Cactus in the evening
  (shelf, { low, high, half, sky }, rand) => {
    const tall = high - low;
    sun(shelf, sky, ['r', 'o'], mix(-0.2, 0.2, rand()) * half, low + tall * 0.5, tall * 0.56);
    const ground = dunes(shelf, low, tall * 0.24, rand, 'o', 'n');
    for (const [x, s] of [[-0.34, 0.8], [0.44, 0.56], [0.02, 0.34]]) put(shelf, seen(shelf, shelf.sand.r, 'e', 'k'), CACTUS, x * half, ground(x * half) - tall * 0.04, tall * s, x > 0);
  },
  // Desert town
  (shelf, { low, high, half, sky }, rand) => {
    const tall = high - low;
    const night = rand() < 0.5;
    sun(shelf, sky, [night ? 'w' : 'y', 'o'], half * 0.5 * (night ? 1 : -1), low + tall * 0.84, tall * 0.22);
    pour(shelf, shelf.sand.o, (x) => low + tall * (0.32 + 0.12 * Math.sin(x * 12)));
    const s = Math.min(tall * 0.72, half * 1.05);
    const wall = seen(shelf, sky, 'w', 'n', 'v');
    put(shelf, wall, DOMES, 0, low + tall * 0.12, s);
    put(shelf, contrastingColor(wall, [shelf.sand.b, shelf.sand.k, shelf.sand.w], 2), DOORS, 0, low + tall * 0.12, s);
    pour(shelf, shelf.sand.y, (x) => low + tall * (0.15 + 0.03 * Math.sin(x * 20)));
  },
  // Fish in the weeds
  (shelf, { low, high, half, sky }, rand) => {
    const tall = high - low;
    const flip = rand() < 0.5;
    for (const [x, h] of [[-0.74, 0.62], [-0.56, 0.42], [0.6, 0.55], [0.78, 0.74]]) {
      const [cx, w] = [x * half, half * 0.05];
      put(shelf, seen(shelf, sky, 'e', 'g'), pathOf(`M${cx - w} 0 C${cx - w * 3} ${-tall * h * 0.35} ${cx + w * 2} ${-tall * h * 0.6} ${cx} ${-tall * h} C${cx + w * 5} ${-tall * h * 0.6} ${cx} ${-tall * h * 0.35} ${cx + w} 0 Z`), 0, low, 1);
    }
    for (const [x, y, s, color] of [[0.02, 0.4, 0.84, 'o'], [-0.2, 0.18, 0.42, 'y'], [0.3, 0.76, 0.4, 'r']] as const) {
      const size = Math.min(s * half * 1.15, s * tall * 0.9);
      const skin = seen(shelf, sky, color, 'r');
      put(shelf, skin, FISH, x * half, low + tall * y - size * 0.1, size, flip);
      put(shelf, contrastingColor(skin, [shelf.sand.w, shelf.sand.k], 1.7), pathOf(`${disc(-0.36, -0.54, 0.07)} M-0.14 -0.76 L-0.04 -0.77 Q0.04 -0.5 -0.04 -0.23 L-0.14 -0.24 Q-0.06 -0.5 -0.14 -0.76 Z`), x * half, low + tall * y - size * 0.1, size, flip);
    }
    pour(shelf, shelf.sand.y, (x) => low + tall * (0.07 + 0.035 * Math.sin(x * 24)));
  },
];

const SKIES: readonly (readonly [Role, Role])[] = [
  ['s', 'p'],
  ['p', 'o'],
  ['b', 's'],
  ['w', 's'],
  ['y', 'w'],
  ['s', 'w'],
];

// ── Bottles ─────────────────────────────────────────────────────────────────

interface Fill {
  layers: number;
  pictures: number;
}

/** A bottle with its base at the origin, one unit high. */
function drawBottle(shelf: Shelf, kind: number, picture: number, fill: Fill, rand: Rand) {
  const { ctx, sand, light, dark, bg, night, shade, wood } = shelf;
  const [asPicture, skyRoll, pokeRoll, stopper, tie, first] = rolls(rand, 6);
  const stripeRand = forkPlaces(rand);
  const pictureRand = stripeRand(0);
  const [form, half] = [FORMS[kind], PROFILES[kind]];
  const wall = 0.022;
  const widest = Math.max(...half);
  // Shadow on the board
  ctx.fillStyle = withAlpha(shade, 0.34);
  ctx.beginPath();
  ctx.ellipse(0.05, 0.004, widest * 1.12, 0.032, 0, 0, TAU);
  ctx.fill();
  const glass = lerpColor(bg, sand.s, night ? 0.32 : 0.35);
  ctx.fillStyle = lerpColor(glass, light, 0.2);
  ctx.beginPath();
  traceBottle(ctx, half, 0, 1, 0);
  ctx.fill();

  ctx.save();
  ctx.beginPath();
  traceBottle(ctx, half, wall, 0.97);
  ctx.clip();
  ctx.fillStyle = lerpColor(glass, night ? dark : light, 0.45);
  ctx.fillRect(-0.5, -1, 1, 1);
  const full = form.full;
  const heap: Edge = (x) => full + 0.035 - Math.abs(x) * 0.22;
  const isPicture = asPicture < fill.pictures;
  const order: Role[] = ['r', 'y', 'b', 'w', 'o', 'g', 'p', 'k', 's', 'v', 'n'];
  let step = Math.floor(first * order.length);
  const nextColor = (under: string): string => {
    for (let i = 0; i < order.length; i++) {
      step += 4;
      const color = sand[order[step % order.length]];
      if (contrastRatio(color, under) > 1.45) return color;
    }
    return contrastingColor(under, [sand.k, sand.w], 1.4);
  };
  const [low, high] = isPicture ? form.view : [full, full];
  const pitch = full / fill.layers;
  let last = bg;
  /** Layers between two heights, some of them poked with a stick. */
  const stripes = (from: number, to: number, place: number) => {
    const count = Math.max(1, Math.round((to - from) / pitch));
    const each = (to - from) / count;
    const own = stripeRand(1, place);
    const [mode, shift, tight] = rolls(own, 3);
    const spots = Array.from({ length: 9 }, (_, i) => (i - 4 + shift * 0.6) * mix(0.09, 0.13, tight));
    for (let i = 0; i < count; i++) {
      const layerRand = stripeRand(2, place, i);
      const [kindOfEdge] = rolls(layerRand, 1);
      const base = to - i * each;
      let edge: Edge;
      if (i === 0 && to === full) edge = heap;
      else if (mode < 0.3 && i % 3 === 1) edge = zigzag(base, each * 0.42, 0.085, shift);
      else if (mode < 0.5 && i % 3 === 1) edge = scallop(base, each * 0.36, 0.1, shift);
      else edge = wavy(layerRand, base, each * mix(0.1, 0.24, kindOfEdge));
      const deep = pokeRoll < 0.72 ? each * 1.7 * Math.sin(((i + 0.4) / count) * Math.PI) : 0;
      if (i > 0 && deep > 0) edge = poked(edge, i % 2 && mode > 0.5 ? spots : spots.map((spot) => spot + 0.0), deep, 0.011);
      const color = nextColor(last);
      last = color;
      pour(shelf, color, edge);
    }
  };
  stripes(isPicture ? high : 0, full, 0);
  if (isPicture) {
    const [upper, lower] = pick(SKIES, skyRoll);
    const tall = high - low;
    const sky = sand[lower];
    pour(shelf, sand[upper], wavy(pictureRand, high, tall * 0.02));
    pour(shelf, lerpColor(sand[upper], sky, 0.5), wavy(pictureRand, high - tall * 0.22, tall * 0.03));
    pour(shelf, sky, wavy(pictureRand, high - tall * 0.44, tall * 0.03));
    const breadth = half[Math.round(mix(low, high, 0.4) * SAMPLES)] - wall;
    PAINTERS[picture % PAINTERS.length]({ ...shelf }, { low, high, half: breadth, sky: lerpColor(sand[upper], sky, 0.5) }, pictureRand);
    last = sand.y;
    stripes(0, low, 1);
  }
  // Grains all over
  const dots = shelf.unitScale > 90 ? 260 : 0;
  const sprinkle = stripeRand(3);
  for (const tone of [withAlpha(light, 0.4), withAlpha(dark, 0.3)]) {
    ctx.fillStyle = tone;
    ctx.beginPath();
    for (let i = 0; i < dots / 2; i++) {
      const [a, b] = rolls(sprinkle, 2);
      ctx.rect((a * 2 - 1) * widest, -b * full, shelf.grain * 0.7, shelf.grain * 0.7);
    }
    ctx.fill();
  }
  // Round body: darker towards both walls
  const round = ctx.createLinearGradient(-widest, 0, widest, 0);
  round.addColorStop(0, withAlpha(shade, 0.42));
  round.addColorStop(0.2, withAlpha(shade, 0.06));
  round.addColorStop(0.7, withAlpha(shade, 0));
  round.addColorStop(1, withAlpha(shade, 0.4));
  ctx.fillStyle = round;
  ctx.fillRect(-0.5, -1, 1, 1);
  ctx.restore();

  // Reflections that follow the wall
  const strip = (inner: number, outer: number, from: number, to: number, side: number, alpha: number) => {
    const [i0, i1] = [Math.round(from * SAMPLES), Math.round(to * SAMPLES)];
    ctx.fillStyle = withAlpha(light, alpha);
    ctx.beginPath();
    for (let i = i0; i <= i1; i++) ctx.lineTo(side * half[i] * outer, -i / SAMPLES);
    for (let i = i1; i >= i0; i--) {
      const swell = Math.sin(((i - i0) / (i1 - i0)) * Math.PI);
      ctx.lineTo(side * half[i] * mix(outer, inner, swell), -i / SAMPLES);
    }
    ctx.fill();
  };
  strip(0.62, 0.8, 0.12, form.full + 0.02, -1, 0.5);
  strip(0.84, 0.88, 0.08, form.full, 1, 0.4);
  strip(0.2, 0.7, form.full + 0.14, 0.9, -1, 0.6);
  // Outline of the glass, inside and outside
  ctx.strokeStyle = night ? lerpColor(glass, light, 0.55) : lerpColor(sand.b, dark, 0.3);
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(0.011, shelf.grain * 1.0);
  ctx.beginPath();
  traceBottle(ctx, half, 0, 1, 0);
  ctx.stroke();
  // Cork, or a glass ball
  const neck = half[Math.round(0.86 * SAMPLES)];
  if (stopper < 0.7 || neck > 0.15) {
    const cork = lerpColor(wood, light, 0.32);
    ctx.fillStyle = cork;
    ctx.beginPath();
    ctx.moveTo(-neck * 0.72, -0.93);
    ctx.lineTo(-neck * 1.02, -1.09);
    ctx.quadraticCurveTo(0, -1.12, neck * 1.02, -1.09);
    ctx.lineTo(neck * 0.72, -0.93);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = lerpColor(cork, dark, 0.4);
    ctx.beginPath();
    for (const [x, y] of [[-0.5, -1.05], [0.1, -1.03], [0.5, -1.07], [-0.1, -1.075]]) ctx.rect(x * neck, y, 0.012, 0.009);
    ctx.fill();
  } else {
    const ball = sand[pick(['r', 'b', 'v', 'g'] as Role[], tie)];
    ctx.fillStyle = lerpColor(glass, light, 0.4);
    ctx.beginPath();
    ctx.rect(-neck * 0.7, -1.02, neck * 1.4, 0.08);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = ball;
    ctx.beginPath();
    ctx.arc(0, -1.075, Math.max(0.075, neck * 0.7), 0, TAU);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = withAlpha(light, 0.7);
    ctx.beginPath();
    ctx.ellipse(-0.025, -1.1, 0.02, 0.013, -0.5, 0, TAU);
    ctx.fill();
  }
  if (tie < 0.5) {
    // Cord round the neck
    const cord = contrastingColor(glass, [sand[pick(['r', 'n', 'y', 'v'] as Role[], tie * 2)], sand.k], 1.5);
    const y = -0.82;
    const n = half[Math.round(0.82 * SAMPLES)] + 0.008;
    ctx.strokeStyle = cord;
    ctx.lineCap = 'round';
    ctx.lineWidth = 0.022;
    ctx.beginPath();
    ctx.moveTo(-n, y);
    ctx.quadraticCurveTo(0, y + 0.02, n, y);
    ctx.moveTo(-n, y + 0.028);
    ctx.quadraticCurveTo(0, y + 0.048, n, y + 0.028);
    ctx.stroke();
    ctx.lineWidth = 0.016;
    ctx.beginPath();
    ctx.moveTo(0.02, y + 0.03);
    ctx.bezierCurveTo(-0.12, y - 0.03, -0.12, y + 0.1, 0.02, y + 0.03);
    ctx.bezierCurveTo(0.16, y - 0.03, 0.16, y + 0.1, 0.02, y + 0.03);
    ctx.moveTo(0.02, y + 0.03);
    ctx.lineTo(-0.02, y + 0.14);
    ctx.moveTo(0.02, y + 0.03);
    ctx.lineTo(0.07, y + 0.13);
    ctx.stroke();
  }
}

// ── Things between the bottles, standing on the origin, one unit high ───────

/** A heap of sand; `size` is its height. */
function drawHeap(shelf: Shelf, x: number, y: number, w: number, h: number, color: string, rand: Rand) {
  const { ctx, light, dark, grain } = shelf;
  const slope = () => {
    ctx.moveTo(x - w, y);
    ctx.quadraticCurveTo(x - w * 0.3, y - h * 0.55, x, y - h);
    ctx.quadraticCurveTo(x + w * 0.3, y - h * 0.55, x + w, y);
  };
  ctx.fillStyle = color;
  ctx.beginPath();
  slope();
  ctx.closePath();
  ctx.fill();
  strayGrains(ctx, color, grain, slope);
  ctx.fillStyle = withAlpha(dark, 0.22);
  ctx.beginPath();
  ctx.moveTo(x, y - h);
  ctx.quadraticCurveTo(x + w * 0.3, y - h * 0.55, x + w, y);
  ctx.lineTo(x + w * 0.1, y);
  ctx.quadraticCurveTo(x + w * 0.16, y - h * 0.5, x, y - h);
  ctx.fill();
  for (const tone of [withAlpha(light, 0.55), withAlpha(dark, 0.35)]) {
    ctx.fillStyle = tone;
    ctx.beginPath();
    for (let i = 0; i < 26; i++) {
      const [a, b] = rolls(rand, 2);
      const t = Math.sqrt(a);
      ctx.rect(x + (b * 2 - 1) * w * t * 0.8, y - h * (1 - t) * 0.95 - 0.01, grain * 0.8, grain * 0.8);
    }
    ctx.fill();
  }
}

type Tool = (shelf: Shelf, color: string, second: string, rand: Rand) => void;
const TOOLS: readonly { width: number; draw: Tool }[] = [
  // Bowl of sand with a spoon
  {
    width: 0.44,
    draw: (shelf, color, second, rand) => {
      const { ctx, light, dark, sand, wood } = shelf;
      const pot = contrastingColor(color, [second, sand.w, sand.b], 1.4);
      ctx.save();
      ctx.translate(0.06, -0.16);
      ctx.rotate(0.62);
      ctx.fillStyle = lerpColor(wood, light, 0.2);
      ctx.beginPath();
      ctx.roundRect(-0.013, -0.36, 0.026, 0.4, 0.012);
      ctx.fill();
      ctx.restore();
      drawHeap(shelf, -0.01, -0.13, 0.17, 0.11, color, rand);
      ctx.fillStyle = pot;
      ctx.beginPath();
      ctx.moveTo(-0.2, -0.15);
      ctx.lineTo(0.2, -0.15);
      ctx.bezierCurveTo(0.19, -0.04, 0.1, 0, 0.08, 0);
      ctx.lineTo(-0.08, 0);
      ctx.bezierCurveTo(-0.1, 0, -0.19, -0.04, -0.2, -0.15);
      ctx.fill();
      ctx.fillStyle = lerpColor(pot, dark, 0.28);
      ctx.beginPath();
      ctx.moveTo(0.06, -0.15);
      ctx.lineTo(0.2, -0.15);
      ctx.bezierCurveTo(0.19, -0.04, 0.1, 0, 0.08, 0);
      ctx.lineTo(0.02, 0);
      ctx.bezierCurveTo(0.08, -0.04, 0.08, -0.1, 0.06, -0.15);
      ctx.fill();
      ctx.fillStyle = lerpColor(pot, light, 0.45);
      ctx.beginPath();
      ctx.roundRect(-0.21, -0.165, 0.42, 0.024, 0.012);
      ctx.fill();
    },
  },
  // Funnel in a small bottle
  {
    width: 0.3,
    draw: (shelf, color, second, rand) => {
      const { ctx, light, dark, sand, bg } = shelf;
      const metal = lerpColor(light, dark, 0.25);
      const jar = () => {
        ctx.beginPath();
        ctx.moveTo(-0.1, 0);
        ctx.lineTo(0.1, 0);
        ctx.quadraticCurveTo(0.115, 0, 0.115, -0.02);
        ctx.lineTo(0.115, -0.2);
        ctx.quadraticCurveTo(0.11, -0.26, 0.05, -0.28);
        ctx.lineTo(0.05, -0.34);
        ctx.lineTo(-0.05, -0.34);
        ctx.lineTo(-0.05, -0.28);
        ctx.quadraticCurveTo(-0.11, -0.26, -0.115, -0.2);
        ctx.lineTo(-0.115, -0.02);
        ctx.quadraticCurveTo(-0.115, 0, -0.1, 0);
        ctx.closePath();
      };
      jar();
      ctx.fillStyle = lerpColor(bg, sand.s, 0.35);
      ctx.fill();
      ctx.save();
      ctx.clip();
      pour(shelf, color, (x) => 0.2 - Math.abs(x) * 0.6);
      pour(shelf, second, (x) => 0.1 + 0.012 * Math.sin(x * 40));
      pour(shelf, sand.w, (x) => 0.05 + 0.01 * Math.sin(x * 30 + 2));
      ctx.fillStyle = color;
      ctx.fillRect(-0.007, -0.32, 0.014, 0.14);
      ctx.restore();
      ctx.strokeStyle = shelf.night ? lerpColor(bg, light, 0.6) : lerpColor(sand.b, dark, 0.3);
      ctx.lineWidth = 0.01;
      jar();
      ctx.stroke();
      ctx.fillStyle = withAlpha(light, 0.6);
      ctx.fillRect(-0.09, -0.2, 0.018, 0.15);
      drawHeap(shelf, 0, -0.52, 0.13, 0.06, color, rand);
      ctx.fillStyle = metal;
      ctx.beginPath();
      ctx.moveTo(-0.16, -0.54);
      ctx.lineTo(0.16, -0.54);
      ctx.lineTo(0.03, -0.38);
      ctx.lineTo(0.022, -0.3);
      ctx.lineTo(-0.022, -0.3);
      ctx.lineTo(-0.03, -0.38);
      ctx.fill();
      ctx.fillStyle = lerpColor(metal, dark, 0.35);
      ctx.beginPath();
      ctx.moveTo(0.07, -0.54);
      ctx.lineTo(0.16, -0.54);
      ctx.lineTo(0.03, -0.38);
      ctx.lineTo(0.022, -0.3);
      ctx.lineTo(0.004, -0.3);
      ctx.lineTo(0.008, -0.38);
      ctx.fill();
      ctx.fillStyle = lerpColor(metal, light, 0.6);
      ctx.beginPath();
      ctx.roundRect(-0.17, -0.555, 0.34, 0.022, 0.011);
      ctx.fill();
    },
  },
  // Three heaps
  {
    width: 0.5,
    draw: (shelf, color, second, rand) => {
      drawHeap(shelf, 0.13, 0, 0.13, 0.13, second, rand);
      drawHeap(shelf, -0.1, 0, 0.17, 0.2, color, rand);
      drawHeap(shelf, 0.06, 0.004, 0.08, 0.07, shelf.sand.w, rand);
    },
  },
  // Stick and spoon in a cup
  {
    width: 0.26,
    draw: (shelf, color, second) => {
      const { ctx, light, dark, wood, sand } = shelf;
      const metal = lerpColor(light, dark, 0.22);
      const rod = (x: number, turn: number, long: number, fill: string, end: () => void) => {
        ctx.save();
        ctx.translate(x, -0.12);
        ctx.rotate(turn);
        ctx.fillStyle = fill;
        ctx.fillRect(-0.009, -long, 0.018, long);
        ctx.translate(0, -long);
        end();
        ctx.restore();
      };
      rod(-0.03, -0.22, 0.32, lerpColor(wood, light, 0.25), () => {
        ctx.beginPath();
        ctx.moveTo(-0.009, 0);
        ctx.lineTo(0, -0.05);
        ctx.lineTo(0.009, 0);
        ctx.fill();
      });
      rod(0, 0.05, 0.3, metal, () => {
        ctx.beginPath();
        ctx.ellipse(0, -0.045, 0.036, 0.058, 0, 0, TAU);
        ctx.fill();
        ctx.fillStyle = lerpColor(metal, dark, 0.3);
        ctx.beginPath();
        ctx.ellipse(0.004, -0.043, 0.024, 0.043, 0, 0, TAU);
        ctx.fill();
      });
      rod(0.04, 0.3, 0.26, sand.r, () => {
        ctx.fillStyle = metal;
        ctx.fillRect(-0.013, -0.03, 0.026, 0.035);
        ctx.fillStyle = sand.n;
        ctx.beginPath();
        ctx.moveTo(-0.013, -0.03);
        ctx.quadraticCurveTo(-0.024, -0.06, 0, -0.1);
        ctx.quadraticCurveTo(0.024, -0.06, 0.013, -0.03);
        ctx.fill();
      });
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(-0.1, -0.2);
      ctx.lineTo(0.1, -0.2);
      ctx.lineTo(0.08, 0);
      ctx.lineTo(-0.08, 0);
      ctx.fill();
      ctx.fillStyle = contrastingColor(color, [second, sand.w, sand.k], 1.4);
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        ctx.moveTo(-0.092 + i * 0.046, -0.13);
        ctx.lineTo(-0.069 + i * 0.046, -0.09);
        ctx.lineTo(-0.046 + i * 0.046, -0.13);
      }
      ctx.fill();
      ctx.fillStyle = withAlpha(dark, 0.22);
      ctx.beginPath();
      ctx.moveTo(0.04, -0.2);
      ctx.lineTo(0.1, -0.2);
      ctx.lineTo(0.08, 0);
      ctx.lineTo(0.03, 0);
      ctx.fill();
    },
  },
];

/** Clear height of a shelf; a unit is about 0.88 of the canvas's short side. */
const CLEAR = 0.6;
const BOARD = 0.036;

// scheme-mode: semantic — bg for the wall, all foreground colours and their tints for sand, glass and wood
export const sandBottlePictures: PatternGenerator = {
  name: 'sand-bottle-pictures',
  displayName: 'Sand Bottle Pictures',
  description:
    'Glass bottles filled with layers of coloured sand that form pictures: camels, dunes, palms, birds, boats, peaks and zigzags poked with a stick, on shelves with funnels, spoons and little heaps. Desert souvenir, sand art.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bottleSize = getParam(options, paramDefs, 'bottleSize');
    const layers = Math.round(getParam(options, paramDefs, 'layers'));
    const pictures = getParam(options, paramDefs, 'pictures');
    const granularity = getParam(options, paramDefs, 'granularity');

    const all = [bg, ...fgColors];
    const light = all.reduce((best, color) => (luminance(color) > luminance(best) ? color : best));
    const deepest = all.reduce((best, color) => (luminance(color) < luminance(best) ? color : best));
    const dark = contrastRatio(light, deepest) < 4 ? lerpColor(deepest, '#000000', 0.68) : deepest;
    const night = contrastRatio(bg, light) > contrastRatio(bg, dark);
    const sand = sands(all, light, dark);
    const plain = (Math.min(width, height) / granularity) * 0.88;
    // Tiny bottles get a little larger, and fewer, so their pictures stay readable.
    const unit = plain * Math.max(1, Math.min(1.4, (210 / plain) ** 0.6));
    const wood = lerpColor(lerpColor(sand.y, sand.n, 0.68), light, 0.1);
    const places = forkPlaces(rand);
    const [startX, startY, startKind, startPicture] = rolls(places(0), 4);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pitch = CLEAR * mix(1, bottleSize, 0.8) + BOARD;
    const rows = Math.ceil(halfY / pitch) + 1;
    const wallTone = lerpColor(bg, night ? light : dark, 0.05);
    for (let row = -rows; row <= rows; row++) {
      const floor = (row + 0.36 + startY * 0.3) * pitch;
      if (floor < -halfY - 0.1 || floor - pitch > halfY) continue;
      // Wall with arched shadows, and the board
      ctx.fillStyle = wallTone;
      const arch = 0.5;
      ctx.beginPath();
      for (let i = Math.floor(-halfX / arch) - 1; i <= halfX / arch + 1; i++) {
        const x = (i + (row & 1) * 0.5) * arch;
        ctx.moveTo(x + 0.03, floor);
        ctx.lineTo(x + 0.03, floor - pitch * 0.55);
        ctx.bezierCurveTo(x + 0.03, floor - pitch * 0.86, x + arch - 0.03, floor - pitch * 0.86, x + arch - 0.03, floor - pitch * 0.55);
        ctx.lineTo(x + arch - 0.03, floor);
      }
      ctx.fill();
      ctx.fillStyle = withAlpha(lerpColor(dark, '#000000', night ? 0.6 : 0), 0.3);
      ctx.fillRect(-halfX, floor + BOARD, halfX * 2, 0.02);
      ctx.fillStyle = wood;
      ctx.fillRect(-halfX, floor - 0.012, halfX * 2, BOARD + 0.012);
      ctx.fillStyle = lerpColor(wood, light, 0.35);
      ctx.fillRect(-halfX, floor - 0.012, halfX * 2, 0.013);
      ctx.fillStyle = lerpColor(wood, dark, 0.35);
      ctx.fillRect(-halfX, floor + BOARD - 0.006, halfX * 2, 0.006);
      ctx.strokeStyle = lerpColor(wood, dark, 0.22);
      ctx.lineWidth = Math.max(0.0018, 0.6 / unit);
      const streaks = places(3, row);
      ctx.beginPath();
      for (let i = 0; i < 2; i++) {
        const y = floor + 0.008 + i * 0.01 + streaks() * 0.004;
        ctx.moveTo(-halfX, y);
        ctx.lineTo(halfX, y);
      }
      ctx.stroke();

      const start = (startX - 0.5 + (row & 1) * 0.45) * 0.4;
      for (const side of [-1, 1]) {
        let x = start;
        for (let i = side > 0 ? 0 : 1; i < 3000 && Math.abs(x) < halfX + 0.3; i++) {
          const own = places(1, row, side * i);
          const [asTool, toolRoll, tone, second, tall, gap] = rolls(own, 6);
          const slot = side * i + row * 3;
          const isTool = ((slot % 3) + 3) % 3 === 0 ? asTool < 0.85 : asTool < 0.08;
          const kind = (((slot * 3 + Math.floor(startKind * FORMS.length)) % FORMS.length) + FORMS.length) % FORMS.length;
          const size = (isTool ? 0.42 : mix(0.44, 0.53, tall)) * bottleSize;
          const tool = pick(TOOLS, toolRoll);
          const w = (isTool ? tool.width : Math.max(...PROFILES[kind]) * 2) * size + mix(0.016, 0.034, gap);
          const middle = x + (side * w) / 2;
          if (Math.abs(middle) < halfX + w) {
            const shelf: Shelf = { ctx, sand, light, dark, bg, wood, shade: lerpColor(dark, '#000000', night ? 0.6 : 0), night, unitScale: unit * size, grain: Math.max(0.0095, 1.1 / (unit * size)) };
            ctx.save();
            ctx.translate(middle, floor - 0.006);
            ctx.scale(size, size);
            if (isTool) {
              const roles: Role[] = ['r', 'y', 'b', 'o', 'g', 'v', 'p'];
              const at = Math.floor(tone * roles.length);
              tool.draw(shelf, sand[roles[at]], sand[roles[(at + 1 + Math.floor(second * 5)) % roles.length]], own);
            } else {
              const picture = (((slot + Math.floor(slot / 3) * 2 + Math.floor(startPicture * PAINTERS.length)) % PAINTERS.length) + PAINTERS.length) % PAINTERS.length;
              drawBottle(shelf, kind, picture, { layers, pictures }, own);
            }
            ctx.restore();
          }
          x += side * w;
        }
      }
    }
    ctx.restore();
  },
};
