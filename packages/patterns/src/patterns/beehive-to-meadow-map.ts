import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'plotSize', label: 'Plot Size', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'flowers', label: 'Flowers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'flights', label: 'Bee Flights', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

function trace(ctx: Ctx, points: readonly Dot[]) {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
}

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx, points);
  ctx.closePath();
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[], cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace(ctx, points);
  ctx.stroke();
}

function oval(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

interface Paints {
  pale: string;
  ink: string;
  shade: string;
  path: string;
  grass: string;
  leaf: string;
  leafDark: string;
  leafLight: string;
  soil: string;
  straw: string;
  water: string;
  wood: string;
  honey: string;
  skins: readonly string[];
}

// ── Plots ───────────────────────────────────────────────────────────────────

/** One side of a plot: the line half way to a neighbour. Points inside have `nx * x + ny * y < d`. */
interface Side {
  nx: number;
  ny: number;
  d: number;
}

interface Plot {
  x: number;
  y: number;
  sides: readonly Side[];
  rand: Rand;
  kind: number;
  col: number;
  row: number;
  yard: boolean;
}

/** The outline of a plot, moved inward by `inset`. Its rows can so follow its shape. */
function outline(plot: Pick<Plot, 'sides'>, inset: number): Dot[] {
  let points: Dot[] = [[-2, -2], [2, -2], [2, 2], [-2, 2]];
  for (const { nx, ny, d } of plot.sides) {
    const limit = d - inset;
    const next: Dot[] = [];
    points.forEach(([x, y], i) => {
      const [px, py] = points[(i + points.length - 1) % points.length];
      const here = nx * x + ny * y - limit;
      const before = nx * px + ny * py - limit;
      if (here > 0 !== before > 0) {
        const t = before / (before - here);
        next.push([mix(px, x, t), mix(py, y, t)]);
      }
      if (here <= 0) next.push([x, y]);
    });
    points = next;
    if (points.length < 3) return [];
  }
  return points;
}

/** How far a spot lies inside the plot. */
const depthOf = (plot: Plot, x: number, y: number) => plot.sides.reduce((least, { nx, ny, d }) => Math.min(least, d - nx * x - ny * y), 9);

/** Rounds the corners with short curves. */
function rounded(points: readonly Dot[], radius: number): Dot[] {
  return points.flatMap(([x, y], i): Dot[] => {
    const [px, py] = points[(i + points.length - 1) % points.length];
    const [qx, qy] = points[(i + 1) % points.length];
    const before = Math.hypot(px - x, py - y) || 1;
    const after = Math.hypot(qx - x, qy - y) || 1;
    const a = Math.min(0.46, radius / before);
    const b = Math.min(0.46, radius / after);
    const [ax, ay] = [mix(x, px, a), mix(y, py, a)];
    const [bx, by] = [mix(x, qx, b), mix(y, qy, b)];
    return [0, 0.25, 0.5, 0.75, 1].map((t) => {
      const u = 1 - t;
      return [ax * u * u + 2 * x * u * t + bx * t * t, ay * u * u + 2 * y * u * t + by * t * t];
    });
  });
}

/** Even steps along a closed outline. */
function along(points: readonly Dot[], step: number): { x: number; y: number; angle: number }[] {
  const result: { x: number; y: number; angle: number }[] = [];
  let left = 0;
  points.forEach(([x, y], i) => {
    const [qx, qy] = points[(i + 1) % points.length];
    const d = Math.hypot(qx - x, qy - y);
    const angle = Math.atan2(qy - y, qx - x);
    while (left < d) {
      result.push({ x: mix(x, qx, left / d), y: mix(y, qy, left / d), angle });
      left += step;
    }
    left -= d;
  });
  return result;
}

// ── Flowers ─────────────────────────────────────────────────────────────────

interface Bloom {
  x: number;
  y: number;
  r: number;
  turn: number;
}

interface FlowerColors {
  petal: string;
  deep: string;
  heart: string;
}

interface FlowerKind {
  hue: number;
  heart: number;
  /** Radius, and the distance to the next plant. */
  size: number;
  gap: number;
  mode: 'scatter' | 'rows' | 'contour';
  ground: 'grass' | 'soil' | 'straw';
  pale?: boolean;
  draw: (ctx: Ctx, blooms: readonly Bloom[], colors: FlowerColors, fine: boolean) => void;
}

function petals(ctx: Ctx, blooms: readonly Bloom[], color: string, count: number, at: number, long: number, broad: number, shift = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const { x, y, r, turn } of blooms) {
    for (let i = 0; i < count; i++) {
      const a = turn + ((i + shift) / count) * TAU;
      const [cx, cy] = [x + Math.cos(a) * r * at, y + Math.sin(a) * r * at];
      ctx.moveTo(cx + Math.cos(a) * r * long, cy + Math.sin(a) * r * long);
      ctx.ellipse(cx, cy, r * long, r * broad, a, 0, TAU);
    }
  }
  ctx.fill();
}

function rounds(ctx: Ctx, blooms: readonly Bloom[], color: string, size: number, dx = 0, dy = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const { x, y, r } of blooms) {
    ctx.moveTo(x + dx * r + size * r, y + dy * r);
    ctx.arc(x + dx * r, y + dy * r, size * r, 0, TAU);
  }
  ctx.fill();
}

/** Flowers of a few pixels: eight corners look round and cost far less than an arc. */
function dots(ctx: Ctx, blooms: readonly Bloom[], color: string, size: number) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const { x, y, r } of blooms) {
    const [a, b] = [r * size, r * size * 0.42];
    trace(ctx, [[x - b, y - a], [x + b, y - a], [x + a, y - b], [x + a, y + b], [x + b, y + a], [x - b, y + a], [x - a, y + b], [x - a, y - b]]);
    ctx.closePath();
  }
  ctx.fill();
}

const FLOWERS: readonly FlowerKind[] = [
  // Sunflowers.
  {
    hue: 46, heart: 25, size: 0.03, gap: 0.064, mode: 'rows', ground: 'soil',
    draw: (ctx, blooms, { petal, deep, heart }, fine) => {
      if (fine) petals(ctx, blooms, deep, 12, 0.66, 0.36, 0.15, 0.5);
      petals(ctx, blooms, petal, fine ? 12 : 7, 0.62, 0.38, fine ? 0.15 : 0.26);
      rounds(ctx, blooms, heart, 0.42);
      if (fine) rounds(ctx, blooms, lerpColor(heart, petal, 0.45), 0.2);
    },
  },
  // Lavender: dense rounded rows.
  {
    hue: 280, heart: 280, size: 0.019, gap: 0.021, mode: 'rows', ground: 'grass',
    draw: (ctx, blooms, { petal, deep }, fine) => {
      rounds(ctx, blooms, deep, 1, 0, 0.25);
      rounds(ctx, blooms, petal, 0.86);
      if (!fine) return;
      rounds(ctx, blooms, lerpColor(petal, '#ffffff', 0.45), 0.2, -0.3, -0.35);
      rounds(ctx, blooms, lerpColor(petal, '#ffffff', 0.45), 0.16, 0.25, -0.05);
      rounds(ctx, blooms, deep, 0.14, -0.1, 0.3);
    },
  },
  // Poppies.
  {
    hue: 8, heart: 0, size: 0.024, gap: 0.05, mode: 'scatter', ground: 'straw',
    draw: (ctx, blooms, { petal, deep, heart }, fine) => {
      petals(ctx, blooms, deep, 4, 0.5, 0.5, 0.52, 0.5);
      petals(ctx, blooms, petal, 4, 0.46, 0.46, 0.44);
      rounds(ctx, blooms, heart, 0.26);
      if (fine) petals(ctx, blooms, heart, 8, 0.44, 0.05, 0.05);
    },
  },
  // Daisies.
  {
    hue: 0, heart: 46, size: 0.021, gap: 0.045, mode: 'scatter', ground: 'grass', pale: true,
    draw: (ctx, blooms, { petal, heart }, fine) => {
      petals(ctx, blooms, petal, fine ? 11 : 6, 0.62, 0.38, fine ? 0.13 : 0.25);
      rounds(ctx, blooms, heart, 0.33);
    },
  },
  // Tulips, seen a little from the side.
  {
    hue: 345, heart: 0, size: 0.024, gap: 0.04, mode: 'rows', ground: 'soil',
    draw: (ctx, blooms, { petal, deep }) => {
      ctx.fillStyle = petal;
      ctx.beginPath();
      for (const { x, y, r } of blooms) {
        ctx.moveTo(x - r * 0.62, y - r * 0.95);
        ctx.lineTo(x - r * 0.24, y - r * 0.5);
        ctx.lineTo(x, y - r * 1.05);
        ctx.lineTo(x + r * 0.24, y - r * 0.5);
        ctx.lineTo(x + r * 0.62, y - r * 0.95);
        ctx.bezierCurveTo(x + r * 0.85, y + r * 0.5, x - r * 0.85, y + r * 0.5, x - r * 0.62, y - r * 0.95);
      }
      ctx.fill();
      ctx.fillStyle = deep;
      ctx.beginPath();
      for (const { x, y, r } of blooms) {
        ctx.moveTo(x, y - r * 0.85);
        ctx.quadraticCurveTo(x + r * 0.5, y - r * 0.3, x, y + r * 0.16);
        ctx.quadraticCurveTo(x - r * 0.12, y - r * 0.3, x, y - r * 0.85);
      }
      ctx.fill();
    },
  },
  // Cornflowers.
  {
    hue: 222, heart: 285, size: 0.024, gap: 0.05, mode: 'scatter', ground: 'straw',
    draw: (ctx, blooms, { petal, deep, heart }, fine) => {
      ctx.fillStyle = petal;
      ctx.beginPath();
      const count = fine ? 9 : 6;
      for (const { x, y, r, turn } of blooms) {
        for (let i = 0; i < count; i++) {
          const a = turn + (i / count) * TAU;
          const p = (d: number, off: number): Dot => [x + Math.cos(a + off) * r * d, y + Math.sin(a + off) * r * d];
          trace(ctx, [p(0.2, 0), p(0.96, -0.27), p(0.78, -0.1), p(1.04, 0), p(0.78, 0.1), p(0.96, 0.27)]);
          ctx.closePath();
        }
      }
      ctx.fill();
      rounds(ctx, blooms, deep, 0.36);
      if (fine) petals(ctx, blooms, heart, 6, 0.2, 0.09, 0.09);
    },
  },
  // Roses in rounds that follow the hedge.
  {
    hue: 350, heart: 20, size: 0.022, gap: 0.045, mode: 'contour', ground: 'grass',
    draw: (ctx, blooms, { petal, deep, heart }, fine) => {
      rounds(ctx, blooms, deep, 0.98, 0.06, 0.1);
      petals(ctx, blooms, petal, 5, 0.42, 0.5, 0.46);
      if (!fine) return;
      ctx.strokeStyle = deep;
      ctx.lineCap = 'round';
      ctx.lineWidth = blooms.length > 0 ? blooms[0].r * 0.13 : 0.001;
      ctx.beginPath();
      for (const { x, y, r, turn } of blooms) {
        for (const [d, from, long] of [[0.62, 0, 1.7], [0.6, 2.6, 1.9], [0.38, 1.2, 2.4], [0.36, 4.4, 1.8]]) {
          ctx.moveTo(x + Math.cos(turn + from) * r * d, y + Math.sin(turn + from) * r * d);
          ctx.arc(x, y, r * d, turn + from, turn + from + long);
        }
      }
      ctx.stroke();
      rounds(ctx, blooms, heart, 0.16);
    },
  },
  // Clover.
  {
    hue: 325, heart: 325, size: 0.019, gap: 0.043, mode: 'scatter', ground: 'grass',
    draw: (ctx, blooms, { petal, deep }, fine) => {
      rounds(ctx, blooms, deep, 0.94, 0.04, 0.1);
      petals(ctx, blooms, petal, fine ? 9 : 5, 0.6, 0.34, 0.19);
      petals(ctx, blooms, lerpColor(petal, '#ffffff', 0.4), 6, 0.26, 0.26, 0.14, 0.5);
    },
  },
  // Pansies.
  {
    hue: 262, heart: 48, size: 0.024, gap: 0.047, mode: 'contour', ground: 'soil',
    draw: (ctx, blooms, { petal, deep, heart }, fine) => {
      const upright = blooms.map((bloom) => ({ ...bloom, turn: -Math.PI / 2 }));
      petals(ctx, upright, deep, 5, 0.52, 0.46, 0.44, 0.5);
      petals(ctx, upright, petal, 5, 0.48, 0.44, 0.4);
      if (fine) petals(ctx, upright, deep, 5, 0.3, 0.2, 0.08);
      rounds(ctx, upright, heart, 0.2);
    },
  },
  // Rape in blossom: a dense carpet.
  {
    hue: 55, heart: 45, size: 0.0125, gap: 0.0205, mode: 'scatter', ground: 'grass',
    draw: (ctx, blooms, { petal, deep }, fine) => {
      rounds(ctx, blooms, deep, 0.9, 0.1, 0.3);
      if (fine) petals(ctx, blooms, petal, 4, 0.48, 0.42, 0.4);
      else rounds(ctx, blooms, petal, 0.9);
    },
  },
  // Marigolds.
  {
    hue: 26, heart: 15, size: 0.023, gap: 0.046, mode: 'rows', ground: 'soil',
    draw: (ctx, blooms, { petal, deep, heart }, fine) => {
      petals(ctx, blooms, deep, fine ? 12 : 7, 0.66, 0.32, 0.2, 0.5);
      petals(ctx, blooms, petal, fine ? 10 : 6, 0.42, 0.34, 0.18);
      rounds(ctx, blooms, heart, 0.2);
    },
  },
];

/** Plots that hold something other than one flower. */
type Special = 'orchard' | 'pond' | 'cabbages' | 'pasture' | 'cottage';
const SPECIALS: readonly Special[] = ['orchard', 'pond', 'cabbages', 'pasture', 'cottage'];

// ── Things that stand in the plots ──────────────────────────────────────────

function drawTree(ctx: Ctx, x: number, y: number, r: number, paints: Paints, dots: string | undefined, turn: number, fine: boolean) {
  oval(ctx, withAlpha(paints.shade, 0.24), x + r * 0.42, y + r * 0.5, r * 1.02, r * 0.92);
  const lumps = (grow: number, dx: number, dy: number, color: string, count: number) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const a = turn + (i / count) * TAU;
      const [cx, cy] = [x + dx * r + Math.cos(a) * r * grow * 0.58, y + dy * r + Math.sin(a) * r * grow * 0.58];
      ctx.moveTo(cx + r * grow * 0.48, cy);
      ctx.arc(cx, cy, r * grow * 0.48, 0, TAU);
    }
    ctx.moveTo(x + dx * r + r * grow * 0.6, y + dy * r);
    ctx.arc(x + dx * r, y + dy * r, r * grow * 0.6, 0, TAU);
    ctx.fill();
  };
  lumps(1, 0, 0, paints.leafDark, 7);
  lumps(0.76, -0.12, -0.14, paints.leaf, 6);
  if (!fine) return;
  lumps(0.4, -0.24, -0.28, paints.leafLight, 5);
  if (!dots) return;
  for (let i = 0; i < 9; i++) {
    const a = turn * 3 + i * 2.4;
    const d = r * 0.86 * Math.sqrt((i + 0.6) / 9);
    oval(ctx, dots, x + Math.cos(a) * d, y + Math.sin(a) * d, r * 0.13);
  }
}

/** An old straw hive: a dome of rings with a dark door. */
function drawSkep(ctx: Ctx, x: number, y: number, s: number, paints: Paints, px: number) {
  const dark = lerpColor(paints.honey, paints.shade, 0.5);
  const light = lerpColor(paints.honey, paints.pale, 0.45);
  oval(ctx, withAlpha(paints.shade, 0.28), x + s * 0.3, y + s * 0.12, s * 0.95, s * 0.34);
  poly(ctx, lerpColor(paints.wood, paints.shade, 0.35), [[x - s * 0.8, y], [x + s * 0.8, y], [x + s * 0.72, y + s * 0.2], [x - s * 0.72, y + s * 0.2]]);
  const rings = 6;
  for (let i = 0; i < rings; i++) {
    const t = i / (rings - 0.4);
    const w = s * 0.7 * Math.cos(t * Math.PI * 0.44) ** 0.75;
    const cy = y - s * 0.1 - i * s * 0.2;
    ctx.fillStyle = dark;
    ctx.beginPath();
    ctx.roundRect(x - w - s * 0.03, cy - s * 0.13, (w + s * 0.03) * 2, s * 0.27, s * 0.13);
    ctx.fill();
    ctx.fillStyle = paints.honey;
    ctx.beginPath();
    ctx.roundRect(x - w, cy - s * 0.11, w * 2, s * 0.2, s * 0.1);
    ctx.fill();
    line(ctx, light, Math.max(px, s * 0.05), [[x - w * 0.72, cy - s * 0.05], [x + w * 0.1, cy - s * 0.05]]);
  }
  oval(ctx, paints.honey, x, y - s * 1.24, s * 0.12, s * 0.09);
  ctx.fillStyle = paints.ink;
  ctx.beginPath();
  ctx.arc(x, y - s * 0.12, s * 0.18, Math.PI, TAU);
  ctx.rect(x - s * 0.18, y - s * 0.13, s * 0.36, s * 0.15);
  ctx.fill();
}

/** A wooden hive with drawers and a roof. */
function drawBox(ctx: Ctx, x: number, y: number, s: number, color: string, paints: Paints) {
  oval(ctx, withAlpha(paints.shade, 0.28), x + s * 0.24, y + s * 0.04, s * 0.72, s * 0.24);
  const side = lerpColor(color, paints.shade, 0.34);
  for (const lx of [-0.42, 0.36]) poly(ctx, paints.ink, [[x + lx * s, y - s * 0.12], [x + (lx + 0.1) * s, y - s * 0.12], [x + (lx + 0.1) * s, y + s * 0.08], [x + lx * s, y + s * 0.08]]);
  for (const [low, high] of [[0.08, 0.5], [0.53, 0.92]]) {
    poly(ctx, color, [[x - s * 0.5, y - s * low], [x - s * 0.5, y - s * high], [x + s * 0.34, y - s * high], [x + s * 0.34, y - s * low]]);
    poly(ctx, side, [[x + s * 0.34, y - s * low], [x + s * 0.34, y - s * high], [x + s * 0.56, y - s * (high + 0.1)], [x + s * 0.56, y - s * (low + 0.1)]]);
    line(ctx, side, s * 0.05, [[x - s * 0.2, y - s * mix(low, high, 0.62)], [x + s * 0.04, y - s * mix(low, high, 0.62)]]);
  }
  poly(ctx, paints.ink, [[x - s * 0.32, y - s * 0.1], [x - s * 0.32, y - s * 0.2], [x + s * 0.16, y - s * 0.2], [x + s * 0.16, y - s * 0.1]]);
  poly(ctx, paints.pale, [[x - s * 0.58, y - s * 0.92], [x - s * 0.36, y - s * 1.14], [x + s * 0.64, y - s * 1.14], [x + s * 0.42, y - s * 0.92]]);
  poly(ctx, lerpColor(paints.pale, paints.shade, 0.3), [[x - s * 0.58, y - s * 0.92], [x + s * 0.42, y - s * 0.92], [x + s * 0.42, y - s * 0.84], [x - s * 0.58, y - s * 0.84]]);
}

function drawKeeper(ctx: Ctx, x: number, y: number, h: number, way: number, paints: Paints, skin: string) {
  const suit = lerpColor(paints.pale, '#ffffff', 0.4);
  const fold = lerpColor(paints.pale, paints.shade, 0.35);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(h * way, h);
  oval(ctx, withAlpha(paints.shade, 0.28), 0.12, 0, 0.3, 0.09);
  line(ctx, fold, 0.13, [[-0.07, -0.34], [-0.08, -0.03]]);
  line(ctx, suit, 0.13, [[0.07, -0.34], [0.09, -0.03]]);
  line(ctx, suit, 0.3, [[0, -0.6], [0, -0.4]]);
  line(ctx, fold, 0.1, [[-0.1, -0.64], [-0.2, -0.42]]);
  line(ctx, suit, 0.1, [[0.1, -0.64], [0.32, -0.52]]);
  // A smoker calms the bees.
  poly(ctx, paints.ink, [[0.3, -0.62], [0.42, -0.62], [0.42, -0.4], [0.3, -0.4]]);
  poly(ctx, paints.ink, [[0.3, -0.62], [0.42, -0.62], [0.5, -0.76]]);
  for (const [sx, sy, r] of [[0.56, -0.88, 0.07], [0.66, -1.03, 0.1], [0.6, -1.23, 0.13]]) oval(ctx, withAlpha('#ffffff', 0.6), sx, sy, r);
  oval(ctx, skin, 0.02, -0.83, 0.11);
  oval(ctx, withAlpha(paints.ink, 0.42), 0.02, -0.8, 0.155, 0.15);
  oval(ctx, paints.honey, 0, -0.93, 0.29, 0.075);
  ctx.beginPath();
  ctx.arc(0, -0.94, 0.14, Math.PI, TAU);
  ctx.fill();
  ctx.restore();
}

function drawBee(ctx: Ctx, x: number, y: number, s: number, angle: number, paints: Paints) {
  const body = (dx: number, dy: number, shadow: boolean) => {
    ctx.save();
    ctx.translate(x + dx, y + dy);
    ctx.rotate(angle);
    ctx.scale(s, s);
    if (shadow) {
      oval(ctx, withAlpha(paints.shade, 0.3), 0, 0, 0.75, 0.42);
      ctx.restore();
      return;
    }
    const wing = lerpColor(paints.pale, '#ffffff', 0.6);
    for (const side of [-1, 1]) {
      oval(ctx, paints.ink, 0.02, side * 0.56, 0.46, 0.27, side * 1.15);
      oval(ctx, wing, 0.02, side * 0.56, 0.39, 0.2, side * 1.15);
      oval(ctx, paints.ink, -0.22, side * 0.42, 0.3, 0.19, side * 0.8);
      oval(ctx, wing, -0.22, side * 0.42, 0.24, 0.13, side * 0.8);
    }
    oval(ctx, paints.ink, -0.14, 0, 0.67, 0.42);
    oval(ctx, paints.honey, -0.14, 0, 0.58, 0.34);
    for (const t of [-0.46, -0.18, 0.1]) {
      const half = 0.36 * Math.sqrt(1 - ((t + 0.14) / 0.64) ** 2);
      line(ctx, paints.ink, 0.15, [[t, -half], [t, half]], 'butt');
    }
    oval(ctx, paints.ink, 0.5, 0, 0.25, 0.27);
    for (const side of [-1, 1]) line(ctx, paints.ink, 0.07, [[0.62, side * 0.1], [0.92, side * 0.26]]);
    ctx.restore();
  };
  body(s * 0.5, s * 0.95, true);
  body(0, 0, false);
}

function drawCottage(ctx: Ctx, x: number, y: number, s: number, roof: string, paints: Paints) {
  oval(ctx, withAlpha(paints.shade, 0.26), x + s * 0.3, y + s * 0.06, s * 1.2, s * 0.32);
  poly(ctx, paints.pale, [[x - s, y], [x - s, y - s * 0.5], [x + s, y - s * 0.5], [x + s, y]]);
  poly(ctx, lerpColor(paints.pale, paints.shade, 0.22), [[x - s, y - s * 0.42], [x - s, y - s * 0.55], [x + s, y - s * 0.55], [x + s, y - s * 0.42]]);
  poly(ctx, roof, [[x - s * 1.12, y - s * 0.48], [x - s * 0.82, y - s * 1.24], [x + s * 0.82, y - s * 1.24], [x + s * 1.12, y - s * 0.48]]);
  poly(ctx, lerpColor(roof, '#ffffff', 0.25), [[x - s * 0.82, y - s * 1.24], [x + s * 0.82, y - s * 1.24], [x + s * 0.76, y - s * 1.36], [x - s * 0.76, y - s * 1.36]]);
  for (const t of [0.3, 0.62]) line(ctx, lerpColor(roof, paints.shade, 0.3), s * 0.045, [[x - s * mix(1.1, 0.84, t), y - s * mix(0.48, 1.24, t)], [x + s * mix(1.1, 0.84, t), y - s * mix(0.48, 1.24, t)]], 'butt');
  poly(ctx, paints.wood, [[x - s * 0.15, y], [x - s * 0.15, y - s * 0.38], [x + s * 0.17, y - s * 0.38], [x + s * 0.17, y]]);
  for (const wx of [-0.62, 0.6]) poly(ctx, paints.ink, [[x + (wx - 0.15) * s, y - s * 0.12], [x + (wx - 0.15) * s, y - s * 0.36], [x + (wx + 0.15) * s, y - s * 0.36], [x + (wx + 0.15) * s, y - s * 0.12]]);
  poly(ctx, lerpColor(paints.pale, paints.shade, 0.35), [[x + s * 0.4, y - s * 1.1], [x + s * 0.4, y - s * 1.62], [x + s * 0.62, y - s * 1.62], [x + s * 0.62, y - s * 1.1]]);
}

function drawSheep(ctx: Ctx, x: number, y: number, s: number, way: number, paints: Paints) {
  oval(ctx, withAlpha(paints.shade, 0.24), x + s * 0.12, y + s * 0.34, s * 0.75, s * 0.3);
  for (const lx of [-0.34, -0.14, 0.18, 0.36]) line(ctx, paints.ink, s * 0.11, [[x + lx * s, y + s * 0.1], [x + lx * s, y + s * 0.42]], 'butt');
  const wool = lerpColor(paints.pale, '#ffffff', 0.35);
  for (const [dx, dy, r] of [[-0.42, 0, 0.3], [-0.14, -0.16, 0.33], [0.2, -0.14, 0.32], [0.42, 0.02, 0.27], [0, 0.1, 0.36], [-0.28, 0.12, 0.26], [0.26, 0.12, 0.26]]) oval(ctx, wool, x + dx * s, y + dy * s, r * s);
  oval(ctx, paints.ink, x + way * s * 0.72, y - s * 0.12, s * 0.2, s * 0.16, way * 0.5);
}

// scheme-mode: semantic — grass, hedges, soil, water and every kind of flower take the palette colour nearest to their natural hue
export const beehiveToMeadowMap: PatternGenerator = {
  name: 'beehive-to-meadow-map',
  displayName: 'Beehive to Meadow Map',
  description:
    'Meadows, fields and gardens seen from high above: rounded plots with one kind of flower each, between hedges and small paths, joined by the dotted flight loops of bees from a few hives. Spring, honey, patchwork.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const plotSize = getParam(options, paramDefs, 'plotSize');
    const flowers = getParam(options, paramDefs, 'flowers');
    const flights = getParam(options, paramDefs, 'flights');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.min(width, height) / granularity;
    const px = 1 / unit;

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const bright = withoutColor(withoutColor(fgColors, ink), pale);
    const night = contrastRatio(bg, '#000000') < 4;
    const shade = lerpColor(ink, '#000000', 0.45);
    const green = nearestHue(bright, 125);
    const earth = nearestHue(bright, 26);
    const honey = nearestHue(bright, 44);
    const toGround = (color: string, day: number, dark: number) => (night ? lerpColor(color, ink, dark) : lerpColor(color, pale, day));
    const paints: Paints = {
      pale,
      ink,
      shade,
      path: night ? lerpColor(lerpColor(earth, ink, 0.55), pale, 0.12) : lerpColor(lerpColor(honey, earth, 0.35), pale, 0.74),
      grass: toGround(green, 0.5, 0.5),
      leaf: night ? lerpColor(green, ink, 0.18) : lerpColor(green, ink, 0.1),
      leafDark: night ? lerpColor(green, shade, 0.66) : lerpColor(green, ink, 0.5),
      leafLight: lerpColor(green, pale, 0.38),
      soil: night ? lerpColor(earth, ink, 0.72) : lerpColor(lerpColor(lerpColor(earth, honey, 0.35), ink, 0.5), pale, 0.24),
      straw: toGround(lerpColor(honey, earth, 0.2), 0.52, 0.62),
      water: night ? lerpColor(nearestHue(bright, 200), ink, 0.35) : lerpColor(nearestHue(bright, 200), pale, 0.25),
      wood: lerpColor(earth, ink, 0.3),
      honey: lerpColor(honey, pale, 0.08),
      skins: hasWarmth(fgColors) ? ['#f2c9a0', '#c98d5f', '#8a5a3c', '#e8b48a'] : [lerpColor(pale, ink, 0.12), lerpColor(pale, ink, 0.45)],
    };
    const greens = [paints.grass, lerpColor(paints.grass, honey, 0.16), lerpColor(paints.grass, night ? pale : ink, 0.08), lerpColor(paints.grass, nearestHue(bright, 185), 0.2)];

    // ── The plots of an endless land: the cells around loosely placed middles ──
    const step = 0.33 * plotSize;
    const rise = step * 0.9;
    const middles = forkPlaces(rand);
    const lands = forkPlaces(rand);
    const first = forkRand(rand);
    const [hx, hy] = rolls(first, 2);
    const middleOf = (col: number, row: number): Dot => {
      const own = middles(col, row);
      const [a, b] = rolls(own, 2);
      if (col === 0 && row === 0) return [(hx - 0.5) * 0.36, (hy - 0.5) * 0.12];
      return [(col + (row % 2 === 0 ? 0 : 0.5) + (a - 0.5) * 0.62) * step, (row + (b - 0.5) * 0.58) * rise];
    };
    const halfW = width / 2 / unit;
    const halfH = height / 2 / unit;
    const margin = 0.95;
    const plots: Plot[] = [];
    const [cols, rows] = [Math.ceil((halfW + margin) / step) + 1, Math.ceil((halfH + margin) / rise) + 1];
    const spots = new Map<number, Dot>();
    const spotKey = (col: number, row: number) => (row + 32768) * 65536 + col + 32768;
    for (let row = -rows - 2; row <= rows + 2; row++) for (let col = -cols - 3; col <= cols + 3; col++) spots.set(spotKey(col, row), middleOf(col, row));
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const [x, y] = spots.get(spotKey(col, row))!;
        const own = lands(col, row);
        const [yardRoll, kindRoll] = rolls(own, 2);
        const hero = col === 0 && row === 0;
        const yard = hero || (yardRoll < 0.085 && Math.hypot(x, y) > 0.7);
        const seen = Math.abs(x) < halfW + step && Math.abs(y) < halfH + step;
        const sides: Side[] = [];
        for (let j = -2; seen && j <= 2; j++) {
          for (let i = -3; i <= 3; i++) {
            if (i === 0 && j === 0) continue;
            const [qx, qy] = spots.get(spotKey(col + i, row + j))!;
            const far = Math.hypot(qx - x, qy - y);
            // The home yard is a little larger than its neighbours.
            const share = hero ? 0.56 : col + i === 0 && row + j === 0 ? 0.44 : 0.5;
            sides.push({ nx: (qx - x) / far, ny: (qy - y) / far, d: far * share });
          }
        }
        // Only the sides that touch the plot are kept, which makes every later test cheap.
        const all = outline({ sides }, 0);
        const touching = sides.filter(({ nx, ny, d }) => all.some(([px0, py0]) => nx * px0 + ny * py0 > d - 1e-6));
        // Neighbours never grow the same thing: the lattice shifts the choice by a fixed step.
        const kind = (((col * 5 + row * 7 + Math.floor(kindRoll * 3) * 3) % 16) + 16) % 16;
        plots.push({ x, y, sides: touching, rand: own, kind, col, row, yard });
      }
    }
    const visible = plots.filter((plot) => plot.sides.length > 0);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.fillStyle = paints.path;
    ctx.fillRect(-halfW, -halfH, halfW * 2, halfH * 2);

    const lane = 0.013;
    const upright: { y: number; draw: () => void }[] = [];
    for (const plot of visible) {
      const { x: ox, y: oy, rand: own } = plot;
      const base = rolls(own, 8);
      const placing = forkRand(own);
      const shape = rounded(outline(plot, lane), 0.055 * plotSize);
      if (shape.length < 3) continue;
      const special = plot.yard ? undefined : SPECIALS[plot.kind - FLOWERS.length];
      const flower = FLOWERS[plot.kind % FLOWERS.length];
      const isFlower = !plot.yard && !special;
      const grass = pick(greens, base[0]);
      const ground = isFlower && flower.ground !== 'grass' ? (flower.ground === 'soil' ? paints.soil : paints.straw) : special === 'cabbages' ? paints.soil : grass;
      ctx.save();
      ctx.translate(ox, oy);
      ctx.fillStyle = withAlpha(shade, 0.2);
      ctx.beginPath();
      trace(ctx, shape.map(([x, y]): Dot => [x + 0.004, y + 0.007]));
      ctx.closePath();
      ctx.fill();
      ctx.save();
      ctx.beginPath();
      trace(ctx, shape);
      ctx.closePath();
      ctx.fillStyle = ground;
      ctx.fill();
      ctx.clip();

      const reach = 0.36 * plotSize + 0.1;
      const turn = base[1] * Math.PI;
      const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
      const turned = (u: number, v: number): Dot => [u * cos - v * sin, u * sin + v * cos];
      const stripes = (gap: number, w: number, color: string) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = w;
        ctx.lineCap = 'butt';
        ctx.beginPath();
        for (let v = -Math.ceil(reach / gap) * gap; v <= reach; v += gap) trace(ctx, [turned(-reach, v), turned(reach, v)]);
        ctx.stroke();
      };
      const tufts = (count: number, color: string) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(px, 0.0032);
        ctx.lineCap = 'round';
        ctx.beginPath();
        for (let i = 0; i < count; i++) {
          const [a, b, c] = rolls(placing, 3);
          const [x, y] = [(a * 2 - 1) * reach * 0.8, (b * 2 - 1) * reach * 0.8];
          const s = mix(0.006, 0.011, c);
          if (depthOf(plot, x, y) < lane + 0.02) continue;
          ctx.moveTo(x - s * 0.7, y - s * 0.7);
          ctx.lineTo(x, y);
          ctx.lineTo(x, y - s);
          ctx.moveTo(x, y);
          ctx.lineTo(x + s * 0.7, y - s * 0.75);
        }
        ctx.stroke();
      };
      const mark = lerpColor(ground, night ? pale : ink, 0.18);
      if (unit > 90 && ground === grass) tufts(26, mark);

      if (isFlower) {
        const pool = nearestHue(bright, flower.hue);
        const petal = flower.pale ? contrastingColor(ground, [lerpColor(pale, '#ffffff', 0.5), pool, ink], 1.5) : contrastingColor(ground, [pool, lerpColor(pool, night || flower.ground === 'soil' || flower.size < 0.015 ? pale : ink, 0.4), pale, ink], flower.hue > 40 && flower.hue < 60 ? 1.12 : 1.4);
        const colors: FlowerColors = {
          petal,
          deep: lerpColor(lerpColor(petal, earth, flower.pale ? 0 : 0.25), flower.pale ? pool : shade, 0.3),
          heart: contrastingColor(petal, [flower.heart === 0 ? ink : nearestHue(withoutColor(bright, pool), flower.heart), ink, pale], 1.7),
        };
        const size = flower.size * mix(0.86, 1.1, flowers);
        const gap = Math.max(flower.gap * mix(1.55, 0.92, flowers), 3 * px);
        const blooms: Bloom[] = [];
        const put = (x: number, y: number, wobble: number) => {
          const [a, b, c, d] = rolls(placing, 4);
          const [px0, py0] = [x + (a - 0.5) * wobble, y + (b - 0.5) * wobble];
          if (depthOf(plot, px0, py0) > lane + 0.012 + size * 0.75) blooms.push({ x: px0, y: py0, r: size * mix(0.88, 1.12, c), turn: d * TAU });
        };
        if (flower.mode === 'rows') {
          const apart = Math.max(gap, size * 2.5);
          stripes(apart, apart * 0.42, lerpColor(ground, flower.ground === 'soil' ? paints.leaf : shade, flower.ground === 'soil' ? 0.55 : 0.2));
          for (let v = -Math.ceil(reach / apart) * apart; v <= reach; v += apart) for (let u = -Math.ceil(reach / gap) * gap; u <= reach; u += gap) put(...turned(u, v), gap * 0.16);
        } else if (flower.mode === 'contour') {
          const apart = gap * 1.12;
          for (let inset = lane + 0.012 + size; inset < reach; inset += apart) {
            const ring = outline(plot, inset);
            if (ring.length < 3) break;
            const path = rounded(ring, Math.max(0.01, 0.055 * plotSize - inset * 0.4));
            ctx.strokeStyle = lerpColor(ground, paints.leaf, 0.5);
            ctx.lineWidth = apart * 0.44;
            ctx.beginPath();
            trace(ctx, path);
            ctx.closePath();
            ctx.stroke();
            for (const { x, y } of along(path, gap)) put(x, y, gap * 0.1);
          }
        } else {
          const lift = gap * 0.87;
          for (let j = -Math.ceil(reach / lift); j * lift <= reach; j++) for (let i = -Math.ceil(reach / gap); i * gap <= reach; i++) put((i + (j % 2 === 0 ? 0 : 0.5)) * gap, j * lift, gap * 0.75);
        }
        blooms.sort((a, b) => a.y - b.y);
        const big = size * unit;
        if (big > 4.5 && flower.gap > 0.03) {
          petals(ctx, blooms, lerpColor(paints.leaf, shade, 0.12), 2, 0.95, 0.42, 0.2, 0.36);
          rounds(ctx, blooms, withAlpha(shade, 0.2), 0.92, 0.18, 0.3);
        }
        if (big > 3.4) flower.draw(ctx, blooms, colors, big > 6.5);
        else {
          dots(ctx, blooms, colors.petal, 1.12);
          if (big > 1.4 && flower.gap > 0.03) dots(ctx, blooms, colors.heart, 0.5);
        }
      } else if (special === 'pond') {
        const ring = (inset: number, color: string) => {
          const path = rounded(outline(plot, lane + inset), 0.1 * plotSize);
          if (path.length > 2) poly(ctx, color, path);
        };
        ring(0.018, lerpColor(paints.straw, shade, 0.12));
        ring(0.026, lerpColor(paints.water, pale, 0.3));
        ring(0.036, paints.water);
        ring(0.075, lerpColor(paints.water, ink, 0.12));
        const lily = contrastingColor(paints.water, [nearestHue(bright, 335), pale], 1.5);
        for (let i = 0; i < 16; i++) {
          const [a, b, c, d] = rolls(placing, 4);
          const [x, y] = [(a * 2 - 1) * reach * 0.6, (b * 2 - 1) * reach * 0.6];
          if (depthOf(plot, x, y) < lane + 0.062) continue;
          const s = mix(0.012, 0.02, c);
          ctx.fillStyle = contrastingColor(paints.water, [lerpColor(green, pale, 0.15), lerpColor(green, ink, 0.4), pale], 1.35);
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.arc(x, y, s, d * TAU, d * TAU + 5.5);
          ctx.fill();
          if (d < 0.4 && s * unit > 4) {
            petals(ctx, [{ x, y, r: s * 0.75, turn: a * 6 }], lily, 7, 0.55, 0.42, 0.18);
            oval(ctx, honey, x, y, s * 0.2);
          }
        }
        if (unit > 100) {
          const s = 0.03;
          for (const [dx, dy, way] of [[-0.02, -0.01, 1], [0.035, 0.03, 1], [-0.055, 0.035, 1]] as const) {
            line(ctx, withAlpha('#ffffff', 0.5), Math.max(px, s * 0.07), [[dx - s * 0.7, dy + s * 0.3], [dx + s * 0.6, dy + s * 0.3]]);
            oval(ctx, pale, dx, dy, s * 0.46, s * 0.27);
            poly(ctx, pale, [[dx - way * s * 0.3, dy - s * 0.1], [dx - way * s * 0.64, dy - s * 0.3], [dx - way * s * 0.4, dy + s * 0.1]]);
            oval(ctx, lerpColor(green, ink, 0.45), dx + way * s * 0.4, dy - s * 0.3, s * 0.18);
            poly(ctx, honey, [[dx + way * s * 0.54, dy - s * 0.36], [dx + way * s * 0.8, dy - s * 0.26], [dx + way * s * 0.54, dy - s * 0.2]]);
          }
        }
      } else if (special === 'cabbages') {
        const gap = 0.052;
        stripes(gap, gap * 0.22, lerpColor(ground, shade, 0.3));
        const heads: Bloom[] = [];
        const roots: Bloom[] = [];
        for (let v = -7; v <= 7; v++) {
          for (let u = -8; u <= 8; u++) {
            const [x, y] = turned(u * gap * 0.92, (v + 0.5) * gap);
            const [a, b] = rolls(placing, 2);
            if (depthOf(plot, x, y) < lane + 0.035) continue;
            (((v % 3) + 3) % 3 === 0 ? roots : heads).push({ x, y, r: 0.021 * mix(0.9, 1.1, a), turn: b * TAU });
          }
        }
        rounds(ctx, heads, withAlpha(shade, 0.25), 1, 0.2, 0.25);
        petals(ctx, heads, paints.leafDark, 6, 0.5, 0.52, 0.42);
        petals(ctx, heads, paints.leaf, 6, 0.42, 0.42, 0.34, 0.5);
        petals(ctx, heads, paints.leafLight, 5, 0.22, 0.28, 0.2);
        petals(ctx, roots, paints.leafDark, 7, 0.5, 0.5, 0.09);
        petals(ctx, roots, paints.leafLight, 7, 0.42, 0.42, 0.07, 0.5);
        rounds(ctx, roots, nearestHue(bright, 18), 0.3);
      }
      ctx.restore();

      // ── Hedges and fences along the paths ──
      const border = base[2];
      const gate = base[3] * TAU;
      const isOpen = (x: number, y: number) => {
        const off = Math.abs(((Math.atan2(y, x) - gate + Math.PI * 3) % TAU) - Math.PI);
        return off > 0.24;
      };
      const rimPath = rounded(outline(plot, lane + 0.004), 0.05 * plotSize);
      if (border < 0.52 || plot.yard) {
        const bushes = along(rimPath, unit > 260 ? 0.0165 : 0.021).filter(({ x, y }) => isOpen(x, y)).map(({ x, y, angle }, i): Bloom => ({ x, y, r: 0.0125 * (1 + 0.16 * Math.sin(i * 2.7)), turn: angle }));
        rounds(ctx, bushes, withAlpha(shade, 0.26), 1.05, 0.35, 0.5);
        rounds(ctx, bushes, paints.leafDark, 1);
        rounds(ctx, bushes, paints.leaf, 0.7, -0.12, -0.18);
        if (unit > 260) rounds(ctx, bushes, paints.leafLight, 0.26, -0.3, -0.38);
      } else if (border < 0.76) {
        const wood = contrastingColor(ground, [lerpColor(pale, earth, 0.12), paints.wood, ink], 1.5);
        const posts = along(rimPath, 0.036);
        ctx.strokeStyle = wood;
        ctx.lineWidth = Math.max(px, 0.0035);
        ctx.beginPath();
        posts.forEach(({ x, y }, i) => {
          const next = posts[(i + 1) % posts.length];
          if (!isOpen(x, y) || !isOpen(next.x, next.y)) return;
          for (const lift of [0.004, 0.011]) trace(ctx, [[x, y - lift], [next.x, next.y - lift]]);
        });
        ctx.stroke();
        ctx.lineWidth = Math.max(1.2 * px, 0.0055);
        ctx.lineCap = 'butt';
        ctx.beginPath();
        for (const { x, y } of posts) if (isOpen(x, y)) trace(ctx, [[x, y + 0.002], [x, y - 0.017]]);
        ctx.stroke();
      }
      ctx.restore();

      const stand = (y: number, draw: () => void) => upright.push({ y: oy + y, draw });
      const crowns = nearestHue(bright, base[4] < 0.5 ? 345 : 14);
      if (special === 'orchard') {
        const gap = 0.092;
        for (let v = -4; v <= 4; v++) {
          for (let u = -4; u <= 4; u++) {
            const [x, y] = turned((u + (v % 2 === 0 ? 0 : 0.5)) * gap, v * gap * 0.87);
            if (depthOf(plot, x, y) < lane + 0.05) continue;
            stand(y, () => drawTree(ctx, ox + x, oy + y, 0.037, paints, base[5] < 0.5 ? lerpColor(crowns, pale, 0.45) : crowns, u * 1.7 + v * 2.3, unit > 150));
          }
        }
      }
      // Single trees shade some of the corners.
      if (!plot.yard) {
        const corners = outline(plot, lane + 0.012);
        corners.forEach(([x, y], i) => {
          if ((base[6] * 7.3 + i * 0.37) % 1 < 0.17) stand(y + 0.02, () => drawTree(ctx, ox + x, oy + y, 0.032 + 0.012 * ((base[7] * 5 + i * 0.61) % 1), paints, undefined, i * 1.3 + base[7] * 9, unit > 150));
        });
      }
      if (special === 'pasture' && unit > 90) {
        for (let i = 0; i < 7; i++) {
          const [a, b, c] = rolls(placing, 3);
          const angle = i * 2.4 + a * 0.6;
          const d = 0.115 * plotSize * Math.sqrt((i + 0.4) / 7) * mix(0.9, 1.1, b);
          const [x, y] = [Math.cos(angle) * d, Math.sin(angle) * d];
          if (depthOf(plot, x, y) > lane + 0.035) stand(y, () => drawSheep(ctx, ox + x, oy + y, 0.025, c < 0.5 ? -1 : 1, paints));
        }
      }
      if (special === 'cottage' && unit > 90) {
        stand(0.02, () => drawCottage(ctx, ox, oy + 0.015, 0.058, contrastingColor(grass, [nearestHue(bright, 8), ink, pale], 1.6), paints));
        // A way of stones to the door, with a bed of flowers on each side.
        for (let i = 0; i < 5; i++) oval(ctx, paints.path, ox + 0.004 * Math.sin(i * 2), oy + 0.034 + i * 0.017, 0.0085, 0.0055);
        const bed: Bloom[] = [];
        for (let i = 0; i < 18; i++) {
          const x = (i % 2 === 0 ? -1 : 1) * (0.026 + 0.017 * (Math.floor(i / 2) % 3));
          const y = 0.045 + 0.017 * Math.floor(i / 6);
          if (depthOf(plot, x, y) > lane + 0.02) bed.push({ x: ox + x, y: oy + y, r: 0.0105, turn: i });
        }
        rounds(ctx, bed, paints.leafDark, 1.05, 0.05, 0.25);
        petals(ctx, bed, contrastingColor(paints.leafDark, [crowns, pale], 1.6), 5, 0.5, 0.42, 0.34);
        rounds(ctx, bed, honey, 0.28);
        for (const [x, y] of [[-0.09, 0.02], [0.092, -0.02]]) if (depthOf(plot, x, y) > lane + 0.03) stand(y, () => drawTree(ctx, ox + x, oy + y, 0.022, paints, crowns, x * 40, unit > 200));
      }
      if (plot.yard) {
        const hiveColors = [nearestHue(bright, 205), nearestHue(bright, 340), nearestHue(bright, 44), nearestHue(bright, 160)].map((color) => contrastingColor(grass, [lerpColor(color, pale, 0.12), lerpColor(color, pale, 0.55), pale], 1.35));
        stand(-0.005, () => drawSkep(ctx, ox, oy - 0.005, 0.066, paints, px));
        const at = [[-0.095, 0.03], [0.095, 0.022], [-0.045, 0.082], [0.12, -0.05], [-0.115, -0.05]];
        at.forEach(([x, y], i) => {
          if (i < 2 || depthOf(plot, x, y) > lane + 0.05) stand(y, () => drawBox(ctx, ox + x, oy + y, 0.05, hiveColors[(i + Math.floor(base[4] * 4)) % 4], paints));
        });
        if (unit > 90) stand(0.095, () => drawKeeper(ctx, ox + 0.045, oy + 0.095, 0.082, base[5] < 0.5 ? -1 : 1, paints, pick(paints.skins, base[6])));
      }
    }
    upright.sort((a, b) => a.y - b.y);
    for (const { draw } of upright) draw();

    // ── Flights: out of a hive, around a flower plot and home on another way ──
    const tours = forkPlaces(rand);
    const loops: { path: Dot[]; bees: number[] }[] = [];
    for (const plot of plots) {
      if (!plot.yard) continue;
      const home: Dot = [plot.x, plot.y - 0.02];
      const own = tours(plot.col, plot.row);
      const [startRoll] = rolls(own, 1);
      const most = 8;
      const count = Math.round(mix(1.6, most, flights));
      for (let i = 0; i < most; i++) {
        const [a, far, bulge, curlRoll, beeRoll] = rolls(own, 5);
        if (i >= count) continue;
        const angle = (startRoll + i * 0.382 + (a - 0.5) * 0.08) * TAU;
        const d = mix(0.3, 0.82, far);
        const goal: Dot = [home[0] + Math.cos(angle) * d, home[1] + Math.sin(angle) * d * 0.86];
        const side = i % 2 === 0 ? 1 : -1;
        const [nx, ny] = [-Math.sin(angle) * side, Math.cos(angle) * side];
        const swing = d * mix(0.24, 0.5, bulge);
        const curlSize = mix(0.035, 0.06, curlRoll);
        const path: Dot[] = [];
        const leg = (from: Dot, one: Dot, two: Dot, to: Dot) => {
          for (let k = 0; k < 24; k++) {
            const t = k / 24;
            const u = 1 - t;
            const w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
            path.push([from[0] * w[0] + one[0] * w[1] + two[0] * w[2] + to[0] * w[3], from[1] * w[0] + one[1] * w[1] + two[1] * w[2] + to[1] * w[3]]);
          }
        };
        const mid = (t: number, off: number): Dot => [mix(home[0], goal[0], t) + nx * off, mix(home[1], goal[1], t) + ny * off];
        // Out with a wide swing, one and a half turns over the flowers, and back on the other side.
        const [ux, uy] = [Math.cos(angle), Math.sin(angle)];
        const touch: Dot = [goal[0] + nx * curlSize, goal[1] + ny * curlSize];
        leg(home, mid(0.2, swing * 1.1), mid(0.72, swing * 1.2), touch);
        for (let k = 0; k <= 30; k++) {
          const turnBy = (k / 30) * TAU * 1.5;
          const r = curlSize * mix(1, 0.72, k / 30);
          path.push([goal[0] + (nx * Math.cos(turnBy) + ux * Math.sin(turnBy)) * r, goal[1] + (ny * Math.cos(turnBy) + uy * Math.sin(turnBy)) * r]);
        }
        const end = path[path.length - 1];
        leg(end, mid(0.78, -swing * 0.9), mid(0.3, -swing * 0.9), home);
        path.push(home);
        loops.push({ path, bees: far > 0.5 ? [mix(0.12, 0.3, beeRoll), mix(0.62, 0.9, beeRoll)] : [mix(0.2, 0.85, beeRoll)] });
      }
    }
    const spacing = Math.max(0.0185, 4.6 * px);
    const dotSize = Math.max(0.0042, 1 * px);
    const beeSize = Math.max(0.031, 4.4 * px);
    const trailDots: Dot[] = [];
    const bees: { x: number; y: number; angle: number }[] = [];
    for (const { path, bees: places } of loops) {
      if (!path.some(([x, y]) => Math.abs(x) < halfW + 0.05 && Math.abs(y) < halfH + 0.05)) continue;
      const steps = along(path, spacing).slice(0, -1);
      const flying = places.map((t) => Math.floor(t * steps.length));
      flying.forEach((k) => steps[k] && bees.push(steps[k]));
      steps.forEach(({ x, y }, k) => {
        if (k > 2 && !flying.some((f) => Math.abs(f - k) * spacing < beeSize)) trailDots.push([x, y]);
      });
    }
    const halo = night ? shade : ink;
    for (const [color, grow] of [[withAlpha(halo, 0.85), dotSize * 0.55], [lerpColor(pale, '#ffffff', 0.5), 0]] as const) {
      ctx.fillStyle = color;
      ctx.beginPath();
      for (const [x, y] of trailDots) {
        ctx.moveTo(x + dotSize + grow, y);
        ctx.arc(x, y, dotSize + grow, 0, TAU);
      }
      ctx.fill();
    }
    for (const { x, y, angle } of bees) drawBee(ctx, x, y, beeSize, angle, paints);
    ctx.restore();
  },
};
