import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  createRandom,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, pictureTest, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stampSize', label: 'Stamp Size', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'inkWear', label: 'Ink Wear', min: 0.15, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'wobble', label: 'Wobble', min: 0.15, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Pair = readonly [number, number];
/** Two handles and an end point. */
type Curve = readonly [number, number, number, number, number, number];

// ── Knife work ──────────────────────────────────────────────────────────────

/** Follow curves with a knife: short straight cuts that miss the drawn line by a hair. */
function knife(rand: Rand, start: Pair, curves: readonly Curve[], miss = 0.011, steps = 7): Point[] {
  const points: Point[] = [];
  let [x, y] = start;
  for (const [ax, ay, bx, by, ex, ey] of curves) {
    for (let i = 0; i < steps; i++) {
      const t = i / steps;
      const [p, q, r, s] = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
      const slip = i === 0 ? 0.3 : 1;
      points.push({
        x: p * x + q * ax + r * bx + s * ex + (rand() - 0.5) * 2 * miss * slip,
        y: p * y + q * ay + r * by + s * ey + (rand() - 0.5) * 2 * miss * slip,
      });
    }
    [x, y] = [ex, ey];
  }
  return points;
}

const mirrored = (curves: readonly Curve[], start: Pair): Curve[] => {
  // The same outline on the left side, walked back to the start.
  const ends = [start, ...curves.map((c): Pair => [c[4], c[5]])];
  return curves
    .map((c, i): Curve => [-c[2], c[3], -c[0], c[1], -ends[i][0], ends[i][1]])
    .reverse();
};

const loop = (rand: Rand, x: number, y: number, rx: number, ry = rx, count = 16, miss = 0.012): Point[] =>
  Array.from({ length: count }, (_, i) => {
    const a = (i / count) * TAU;
    const slip = 1 + ((rand() - 0.5) * 2 * miss) / Math.max(0.05, rx);
    return { x: x + Math.cos(a) * rx * slip, y: y + Math.sin(a) * ry * slip };
  });

/** One push of the gouge: it enters at a point, widens and leaves with a blunt end. */
function gouge(rand: Rand, x0: number, y0: number, x1: number, y1: number, width: number, bend = 0): Point[] {
  const [dx, dy] = [x1 - x0, y1 - y0];
  const [nx, ny] = [-dy, dx];
  const length = Math.hypot(dx, dy) || 1;
  const [ux, uy] = [nx / length, ny / length];
  const at = (t: number, side: number) => {
    const bow = 4 * t * (1 - t) * bend;
    const w = (width / 2) * side * Math.min(1, t * 1.7 + 0.08) * (0.85 + rand() * 0.3);
    return { x: x0 + dx * t + nx * bow + ux * w, y: y0 + dy * t + ny * bow + uy * w };
  };
  return [at(0, 0), at(0.35, 1), at(0.75, 1), at(1, 0.8), at(1, -0.8), at(0.75, -1), at(0.35, -1)];
}

/** What is left standing on the block, and what was cut out of it again. */
interface Block {
  ink: Point[][];
  cut: Point[][];
  /** Standing bits inside a cut, such as the pupil of an eye. */
  dots: Point[][];
}

function carvePear(rand: Rand): Block {
  const right: Curve[] = [
    [0.2, -0.62, 0.28, -0.44, 0.32, -0.24],
    [0.38, 0, 0.68, 0.14, 0.66, 0.5],
    [0.64, 0.84, 0.32, 0.98, 0, 0.93],
  ];
  const body = knife(rand, [0, -0.6], [...right, ...mirrored(right, [0, -0.6])]);
  const core = knife(rand, [0, 0.04], [[0.24, 0.14, 0.3, 0.56, 0, 0.72], [-0.3, 0.56, -0.24, 0.14, 0, 0.04]]);
  const cut = [core];
  for (let i = 0; i < 6; i++) {
    const t = i / 5;
    cut.push(gouge(rand, 0.44 - Math.abs(t - 0.6) * 0.16, 0.12 + t * 0.56, 0.6 - Math.abs(t - 0.55) * 0.34, 0.14 + t * 0.6, 0.045, 0.1));
  }
  for (let i = 0; i < 4; i++) cut.push(gouge(rand, -0.2 - i * 0.075, -0.2 + i * 0.13, -0.28 - i * 0.085, 0.02 + i * 0.16, 0.04, 0.08));
  return {
    ink: [
      body,
      knife(rand, [-0.05, -0.56], [[-0.04, -0.74, -0.02, -0.86, 0.06, -1], [0.1, -0.99, 0.12, -0.98, 0.14, -0.95], [0.06, -0.84, 0.05, -0.72, 0.05, -0.56]], 0.006, 4),
      knife(rand, [0.1, -0.78], [[0.24, -1.02, 0.52, -1.04, 0.72, -0.86], [0.54, -0.68, 0.28, -0.64, 0.1, -0.78]], 0.01, 5),
    ],
    cut: [...cut, gouge(rand, 0.2, -0.79, 0.58, -0.86, 0.035, -0.05)],
    dots: [knife(rand, [-0.08, 0.3], [[-0.16, 0.4, -0.14, 0.52, -0.07, 0.54], [-0.02, 0.48, -0.03, 0.36, -0.08, 0.3]], 0.006, 4), knife(rand, [0.08, 0.3], [[0.16, 0.4, 0.14, 0.52, 0.07, 0.54], [0.02, 0.48, 0.03, 0.36, 0.08, 0.3]], 0.006, 4)],
  };
}

function carveFish(rand: Rand): Block {
  const body = knife(rand, [0.98, 0.02], [
    [0.8, -0.34, 0.42, -0.52, 0.06, -0.48],
    [-0.24, -0.44, -0.44, -0.2, -0.6, -0.08],
    [-0.72, -0.24, -0.84, -0.4, -1.02, -0.5],
    [-0.94, -0.2, -0.94, 0.2, -1.02, 0.5],
    [-0.84, 0.4, -0.72, 0.24, -0.6, 0.08],
    [-0.4, 0.24, -0.2, 0.46, 0.1, 0.48],
    [0.44, 0.5, 0.82, 0.34, 0.98, 0.02],
  ]);
  const cut: Point[][] = [
    gouge(rand, 0.5, -0.38, 0.48, 0.4, 0.06, -0.16),
    loop(rand, 0.7, -0.1, 0.085),
    gouge(rand, 0.94, 0.08, 0.76, 0.1, 0.035, 0.1),
  ];
  for (let col = 0; col < 5; col++) {
    const x = 0.28 - col * 0.17;
    const reach = 0.36 - col * 0.055;
    const count = 5 - (col >> 1);
    for (let i = 0; i < count; i++) {
      const y = (((i + 0.5) / count) * 2 - 1) * reach;
      cut.push(gouge(rand, x + 0.055, y - 0.07, x + 0.055, y + 0.07, 0.042, 0.42));
    }
  }
  for (const y of [-0.3, -0.12, 0.08, 0.28]) cut.push(gouge(rand, -0.68, y * 0.3, -0.92, y * 1.15, 0.036));
  return {
    ink: [
      body,
      knife(rand, [0.34, -0.44], [[0.2, -0.68, -0.02, -0.8, -0.26, -0.76], [-0.18, -0.64, -0.16, -0.52, -0.2, -0.38]], 0.01, 5),
      knife(rand, [0.2, 0.44], [[0.1, 0.6, -0.02, 0.7, -0.2, 0.72], [-0.14, 0.6, -0.12, 0.5, -0.1, 0.38]], 0.01, 5),
    ],
    cut: [...cut, gouge(rand, 0.1, -0.5, -0.1, -0.7, 0.03), gouge(rand, -0.02, -0.48, -0.18, -0.62, 0.03)],
    dots: [loop(rand, 0.71, -0.1, 0.036, 0.036, 8, 0.004)],
  };
}

function carveSprig(rand: Rand): Block {
  const ink: Point[][] = [gouge(rand, 0.06, 1.02, 0, -0.62, 0.075, 0.04).reverse()];
  const cut: Point[][] = [];
  const leaf = (x: number, y: number, a: number, size: number) => {
    const [c, s] = [Math.cos(a), Math.sin(a)];
    const at = (u: number, v: number): Pair => [x + (u * c - v * s) * size, y + (u * s + v * c) * size];
    const curve = (p: Pair, q: Pair, e: Pair): Curve => [...p, ...q, ...e];
    ink.push(knife(rand, at(0, 0), [curve(at(0.24, -0.34), at(0.68, -0.32), at(1, 0)), curve(at(0.68, 0.32), at(0.24, 0.34), at(0, 0))], 0.009, 5));
    const [x0, y0] = at(0.9, 0);
    const [x1, y1] = at(0.16, 0);
    cut.push(gouge(rand, x0, y0, x1, y1, 0.032));
    for (const u of [0.4, 0.62]) {
      for (const side of [-1, 1]) {
        const [p, q] = [at(u + 0.12, side * 0.16), at(u, side * 0.04)];
        cut.push(gouge(rand, p[0], p[1], q[0], q[1], 0.026));
      }
    }
  };
  leaf(0, -0.52, -Math.PI / 2 + 0.05, 0.5);
  for (const [i, y] of [-0.3, 0.08, 0.46].entries()) {
    leaf(0.02, y, -0.52, 0.56 + i * 0.05);
    leaf(0.02, y + 0.12, Math.PI + 0.52, 0.56 + i * 0.05);
  }
  return { ink, cut, dots: [] };
}

function carveSun(rand: Rand): Block {
  const ink = [loop(rand, 0, 0, 0.56, 0.56, 26)];
  const rays = 14;
  for (let i = 0; i < rays; i++) {
    const a = (i / rays) * TAU + (rand() - 0.5) * 0.05;
    const long = i % 2 === 0 ? 1 : 0.84;
    const wide = i % 2 === 0 ? 0.17 : 0.11;
    const at = (r: number, b: number) => ({ x: Math.cos(a + b) * r, y: Math.sin(a + b) * r });
    ink.push([at(0.63, -wide), at(0.8, -wide * 0.62), at(long, 0), at(0.8, wide * 0.62), at(0.63, wide)]);
  }
  const cut = [
    gouge(rand, -0.32, -0.14, -0.1, -0.12, 0.05, -0.28),
    gouge(rand, 0.32, -0.14, 0.1, -0.12, 0.05, 0.28),
    gouge(rand, -0.21, 0.16, 0.21, 0.16, 0.06, 0.26),
    gouge(rand, 0.02, -0.1, -0.04, 0.07, 0.035, -0.12),
  ];
  for (let i = 0; i < 9; i++) {
    const a = 0.35 + (i / 8) * 2.4;
    cut.push(gouge(rand, Math.cos(a) * 0.38, Math.sin(a) * 0.38, Math.cos(a) * 0.51, Math.sin(a) * 0.51, 0.032));
  }
  for (const side of [-1, 1]) for (let i = 0; i < 3; i++) cut.push(gouge(rand, side * (0.3 + i * 0.055), 0.02, side * (0.27 + i * 0.055), 0.12, 0.028));
  return { ink, cut, dots: [] };
}

function carveBird(rand: Rand): Block {
  const body = knife(rand, [0.98, -0.42], [
    [0.88, -0.48, 0.82, -0.5, 0.78, -0.52],
    [0.7, -0.76, 0.34, -0.78, 0.26, -0.48],
    [0.18, -0.24, -0.1, -0.24, -0.38, -0.12],
    [-0.62, -0.02, -0.82, -0.12, -1.04, -0.28],
    [-0.98, -0.1, -0.96, 0, -0.9, 0.1],
    [-0.98, 0.14, -1, 0.16, -1.02, 0.24],
    [-0.8, 0.26, -0.62, 0.24, -0.46, 0.3],
    [-0.2, 0.56, 0.34, 0.6, 0.58, 0.22],
    [0.74, -0.02, 0.78, -0.18, 0.78, -0.36],
    [0.86, -0.38, 0.92, -0.4, 0.98, -0.42],
  ], 0.009, 5);
  const wing = knife(rand, [0.3, -0.12], [[0.34, 0.2, 0.02, 0.34, -0.5, 0.12], [-0.3, 0.06, -0.24, 0.02, -0.18, -0.04], [0, -0.16, 0.2, -0.16, 0.3, -0.12]], 0.008, 5);
  const cut = [
    loop(rand, 0.55, -0.5, 0.07, 0.07, 12, 0.006),
    // The wing is a line cut around it; its inside stays.
    ...wing.map((point, i) => {
      const next = wing[(i + 1) % wing.length];
      const [dx, dy] = [next.x - point.x, next.y - point.y];
      const length = Math.hypot(dx, dy) || 1;
      const [nx, ny] = [(-dy / length) * 0.02, (dx / length) * 0.02];
      return [{ x: point.x + nx, y: point.y + ny }, { x: next.x + nx, y: next.y + ny }, { x: next.x - nx, y: next.y - ny }, { x: point.x - nx, y: point.y - ny }];
    }),
  ];
  for (let i = 0; i < 4; i++) cut.push(gouge(rand, 0.18 - i * 0.13, -0.04 + i * 0.012, 0.06 - i * 0.13, 0.16 - i * 0.012, 0.036, 0.1));
  for (let i = 0; i < 3; i++) cut.push(gouge(rand, -0.6, 0.02 + i * 0.07, -0.9, -0.08 + i * 0.12, 0.03));
  for (let i = 0; i < 5; i++) cut.push(gouge(rand, 0.44 - i * 0.12, 0.3 + (i % 2) * 0.05, 0.38 - i * 0.12, 0.38 + (i % 2) * 0.03, 0.03));
  for (let i = 0; i < 3; i++) cut.push(gouge(rand, 0.4 + i * 0.09, -0.26 + i * 0.02, 0.38 + i * 0.09, -0.12 + i * 0.02, 0.03));
  const legs = [[0.12, 0.44, 0.04, 0.86], [0.3, 0.4, 0.26, 0.86]].flatMap(([x0, y0, x1, y1]) => [
    gouge(rand, x0, y0, x1, y1, 0.05),
    gouge(rand, x1 - 0.1, y1 + 0.05, x1 + 0.14, y1, 0.045),
  ]);
  return { ink: [body, ...legs], cut, dots: [loop(rand, 0.56, -0.5, 0.03, 0.03, 8, 0.003)] };
}

function carveFlower(rand: Rand): Block {
  const ink = [gouge(rand, 0.02, 1.02, 0, -0.1, 0.08, 0.05).reverse()];
  const cut: Point[][] = [];
  const petals = 8;
  for (let i = 0; i < petals; i++) {
    const a = (i / petals) * TAU + 0.2;
    const at = (r: number, b: number): Pair => [Math.cos(a + b) * r, -0.36 + Math.sin(a + b) * r];
    const curve = (p: Pair, q: Pair, e: Pair): Curve => [...p, ...q, ...e];
    ink.push(knife(rand, at(0.17, 0), [curve(at(0.36, -0.52), at(0.62, -0.4), at(0.64, 0)), curve(at(0.62, 0.4), at(0.36, 0.52), at(0.17, 0))], 0.009, 5));
    const [p, q] = [at(0.52, 0), at(0.27, 0)];
    cut.push(gouge(rand, p[0], p[1], q[0], q[1], 0.045));
  }
  ink.push(loop(rand, 0, -0.36, 0.14, 0.14, 12, 0.008));
  ink.push(knife(rand, [0.03, 0.78], [[0.1, 0.4, 0.4, 0.24, 0.66, 0.26], [0.62, 0.52, 0.4, 0.78, 0.03, 0.78]], 0.01, 6));
  ink.push(knife(rand, [0, 0.92], [[-0.1, 0.56, -0.38, 0.42, -0.62, 0.44], [-0.58, 0.68, -0.36, 0.92, 0, 0.92]], 0.01, 6));
  cut.push(gouge(rand, 0.54, 0.35, 0.16, 0.66, 0.035, 0.08), gouge(rand, -0.5, 0.53, -0.14, 0.81, 0.035, -0.08));
  cut.push(loop(rand, 0, -0.36, 0.05, 0.05, 8, 0.004));
  return { ink, cut, dots: [] };
}

function carveMushroom(rand: Rand): Block {
  const cap = knife(rand, [-0.86, 0.06], [[-0.84, -0.6, -0.36, -0.94, 0, -0.94], [0.36, -0.94, 0.84, -0.6, 0.86, 0.06], [0.5, 0.2, -0.5, 0.2, -0.86, 0.06]]);
  const stem = knife(rand, [-0.2, 0.2], [[-0.18, 0.5, -0.24, 0.72, -0.34, 0.9], [-0.1, 1, 0.1, 1, 0.34, 0.9], [0.24, 0.72, 0.18, 0.5, 0.2, 0.2], [0.1, 0.24, -0.1, 0.24, -0.2, 0.2]], 0.01, 5);
  const cut = [loop(rand, -0.36, -0.42, 0.13, 0.1), loop(rand, 0.12, -0.6, 0.15, 0.11), loop(rand, 0.46, -0.26, 0.12, 0.1), loop(rand, -0.04, -0.2, 0.09, 0.07, 12), loop(rand, -0.62, -0.1, 0.06, 0.06, 10)];
  for (let i = -5; i <= 5; i++) cut.push(gouge(rand, i * 0.055, 0.08, i * 0.12, 0.13 - Math.abs(i) * 0.012, 0.026));
  for (let i = 0; i < 4; i++) cut.push(gouge(rand, -0.1 + i * 0.07, 0.34 + (i % 2) * 0.08, -0.12 + i * 0.085, 0.76 + (i % 2) * 0.06, 0.03));
  return { ink: [cap, stem], cut, dots: [] };
}

const CARVERS = [carvePear, carveFish, carveSprig, carveSun, carveBird, carveFlower, carveMushroom] as const;

/** Small one-cut stamps for the narrow rows. */
const SMALL: readonly ((rand: Rand) => Block)[] = [
  (rand) => ({ ink: [loop(rand, 0, 0, 0.75, 0.75, 13, 0.05)], cut: [loop(rand, 0.05, -0.02, 0.26, 0.26, 9, 0.03)], dots: [] }),
  (rand) => ({ ink: [[{ x: 0, y: -0.95 }, { x: 0.62, y: 0.04 }, { x: 0.02, y: 0.94 }, { x: -0.6, y: -0.03 }]], cut: [gouge(rand, 0, 0.5, 0, -0.5, 0.2)], dots: [] }),
  (rand) => ({ ink: [knife(rand, [0, -0.95], [[0.7, -0.4, 0.5, 0.6, 0, 0.95], [-0.5, 0.6, -0.7, -0.4, 0, -0.95]], 0.03, 5)], cut: [gouge(rand, 0, -0.6, 0, 0.62, 0.14)], dots: [] }),
  (rand) => ({ ink: [gouge(rand, -0.95, 0.4, 0.05, -0.55, 0.42), gouge(rand, 0.95, 0.4, -0.05, -0.55, 0.42)], cut: [], dots: [] }),
];

// ── Printing ────────────────────────────────────────────────────────────────

function trace(ctx: Ctx, shapes: readonly Point[][]) {
  ctx.beginPath();
  for (const shape of shapes) {
    shape.forEach(({ x, y }, i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
  }
}

interface Print {
  x: number;
  y: number;
  r: number;
  turn: number;
  flip: number;
  color: string;
  /** The motif is cut out of a solid block instead of standing on it. */
  reversed: boolean;
  ghost: boolean;
  wear: number;
  rand: Rand;
  seed: number;
}

function fillAll(ctx: Ctx, shapes: readonly Point[][], color: string) {
  ctx.fillStyle = color;
  // Shapes may overlap, so each is filled on its own.
  for (const shape of shapes) {
    trace(ctx, [shape]);
    ctx.fill();
  }
}

function drawPrint(ctx: Ctx, block: Block, print: Print, bg: string) {
  const { x, y, r, turn, flip, color, reversed, ghost, wear, rand, seed } = print;
  const detail = r > 9;
  const plate = createRandom(seed);
  const frame = reversed
    ? Array.from({ length: 28 }, (_, i) => {
        const edge = Math.floor(i / 7);
        const t = ((i % 7) / 7) * 2 - 1;
        const slip = 1.16 + (plate() - 0.5) * 0.035;
        return [{ x: t * 1.16, y: -slip }, { x: slip, y: t * 1.16 }, { x: -t * 1.16, y: slip }, { x: -slip, y: -t * 1.16 }][edge];
      })
    : [];
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(r * flip, r);

  if (ghost) {
    // The block touched the paper twice: a pale first hit beside the full one.
    ctx.save();
    const a = rand() * TAU;
    ctx.translate(Math.cos(a) * 0.065, Math.sin(a) * 0.065);
    ctx.rotate((rand() - 0.5) * 0.06);
    fillAll(ctx, reversed ? [frame] : block.ink, lerpColor(bg, color, 0.36));
    ctx.restore();
  }
  const [ink, bare] = reversed ? [bg, color] : [color, bg];
  if (reversed) fillAll(ctx, [frame], color);
  fillAll(ctx, block.ink, ink);
  if (detail) {
    fillAll(ctx, block.cut, bare);
    fillAll(ctx, block.dots, ink);
    // Ridges the gouge left standing around the motif pick up ink too.
    const marks = createRandom(seed + 1);
    ctx.fillStyle = reversed ? bg : color;
    const count = reversed ? 26 : 13;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const a = ((i + marks()) / count) * TAU;
      const far = reversed ? 1.06 : 1.1 + marks() * 0.08;
      const square = reversed ? Math.min(1 / Math.max(Math.abs(Math.cos(a)), 1e-3), 1 / Math.max(Math.abs(Math.sin(a)), 1e-3)) : 1;
      const [px, py] = [Math.cos(a) * far * square, Math.sin(a) * far * square];
      const length = 0.07 + marks() * 0.09;
      const lean = a + (marks() - 0.5) * 0.9 + (reversed ? 0 : Math.PI / 2);
      const touches = marks() < (reversed ? 0.8 : 0.55);
      const shape = gouge(marks, px, py, px - Math.cos(lean) * length, py - Math.sin(lean) * length, reversed ? 0.03 : 0.024);
      if (!touches) continue;
      shape.forEach((point, k) => (k === 0 ? ctx.moveTo(point.x, point.y) : ctx.lineTo(point.x, point.y)));
      ctx.closePath();
    }
    ctx.fill();
  }

  // Ink that did not take: grain everywhere, dry spots, and one starved corner.
  const starved = rand() * TAU;
  const [sx, sy] = [Math.cos(starved), Math.sin(starved)];
  const span = reversed ? 1.16 : 1;
  const dry = Array.from({ length: 4 }, () => [(rand() * 2 - 1) * span, (rand() * 2 - 1) * span, 0.1 + rand() * 0.2]);
  const load = 0.5 + rand() * 0.7;
  const grain = Math.round(Math.min(620, 6 + r * 5) * wear * load);
  const least = 0.42 / r;
  const coarse = 0.7 + wear * 0.5;
  ctx.fillStyle = bg;
  ctx.beginPath();
  for (let i = 0; i < grain; i++) {
    const [u, v, w, z, k] = [rand(), rand(), rand(), rand(), rand()];
    let [px, py] = [(u * 2 - 1) * span, (v * 2 - 1) * span];
    if (i % 3 === 0) {
      const [along, across] = [span * (1.25 - 0.95 * Math.sqrt(u)), (v - 0.5) * 1.8 * span];
      [px, py] = [sx * along - sy * across, sy * along + sx * across];
    } else if (i % 3 === 1) {
      const [x0, y0, spread] = dry[i % 4];
      const far = spread * Math.sqrt(-Math.log(1 - u * 0.97));
      [px, py] = [x0 + Math.cos(v * TAU) * far, y0 + Math.sin(v * TAU) * far];
    }
    if (Math.abs(px) > span * 1.05 || Math.abs(py) > span * 1.05) continue;
    const size = Math.max(least, (0.006 + w ** 4 * 0.036) * coarse);
    ctx.moveTo(px + size, py);
    ctx.lineTo(px + size * (z - 0.4), py + size * (0.6 + k * 0.7));
    ctx.lineTo(px - size * (0.5 + z * 0.7), py + size * (k - 0.5));
    ctx.lineTo(px - size * (k - 0.5), py - size * (0.5 + z * 0.6));
    ctx.closePath();
  }
  ctx.fill();
  ctx.restore();
}

/** Rows of one cycle, from top to bottom: half height of the motif and room it takes. */
const ROWS = [
  { r: 0.158, tall: 0.385, wide: 0.375, kind: 'hero' },
  { r: 0.026, tall: 0.085, wide: 0.094, kind: 'small' },
  { r: 0.092, tall: 0.235, wide: 0.235, kind: 'support' },
  { r: 0.158, tall: 0.385, wide: 0.375, kind: 'hero' },
  { r: 0.092, tall: 0.235, wide: 0.235, kind: 'support' },
  { r: 0.026, tall: 0.085, wide: 0.094, kind: 'small' },
] as const;

// scheme-mode: semantic — bg is the paper, every print takes one foreground colour
export const carvedStampPrints: PatternGenerator = {
  name: 'carved-stamp-prints',
  displayName: 'Carved Stamp Prints',
  description:
    'Hand-carved block prints in loose rows: pears, fish, leaf sprigs, suns, birds, flowers and mushrooms with gouge marks, patchy ink, tilted and double-hit impressions. Linocut, rubber stamp, folk, textile.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stampSize = getParam(options, paramDefs, 'stampSize');
    const inkWear = getParam(options, paramDefs, 'inkWear');
    const wobble = getParam(options, paramDefs, 'wobble');
    const granularity = getParam(options, paramDefs, 'granularity');

    const unit = Math.min(width, height) / granularity;
    const place = forkPlaces(rand);
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.5);
    const pool = visible.length > 0 ? visible : fgColors;
    const layout = place(0);
    const slope = (layout() - 0.5) * 0.09;
    const cycle = ROWS.reduce((sum, row) => sum + row.tall, 0) * stampSize;
    const shift = layout() * cycle;
    const deck = Math.floor(layout() * CARVERS.length);
    const inPicture = pictureTest({ width, height }, { unit, angle: slope });
    const reachX = Math.hypot(width, height) / 2 / unit;
    const turns = Math.ceil(reachX / cycle) + 1;
    const [cos, sin] = [Math.cos(slope), Math.sin(slope)];

    for (let turn = -turns; turn <= turns; turn++) {
      let top = turn * cycle + shift;
      ROWS.forEach((row, index) => {
        const y = top + (row.tall * stampSize) / 2;
        top += row.tall * stampSize;
        const pitch = row.wide * stampSize;
        const cols = Math.ceil(reachX / pitch) + 1;
        const own = place(1, turn, index);
        const kinds = [0, 1].map(() => own());
        const phase = own();
        const paired = own() < 0.45;
        const first = Math.floor(own() * pool.length);
        const colors = [pool[first], pool[(first + 1 + Math.floor(own() * Math.max(1, pool.length - 1))) % pool.length]];
        const reversedRow = own() < 0.42 && row.kind !== 'small';
        const seeds = [own(), own()].map((value) => Math.floor(value * 4294967296));
        // Neighbouring rows and turns go on through the deck, so a motif does not follow itself.
        const step = deck + (((turn * ROWS.length + index) % 7) + 7) * 3;
        const carved = (which: number): Block =>
          row.kind === 'small'
            ? SMALL[Math.floor(kinds[which] * SMALL.length)](createRandom(seeds[which]))
            : CARVERS[(step + which * 2) % CARVERS.length](createRandom(seeds[which]));
        const blocks: (Block | undefined)[] = [];
        for (let col = -cols; col <= cols; col++) {
          const random = place(2, turn, index, col);
          const x = (col + phase) * pitch + (random() - 0.5) * pitch * 0.2 * wobble;
          const dy = (random() - 0.5) * row.tall * stampSize * 0.22 * wobble;
          const tilt = (random() - 0.5) * (0.06 + 0.5 * wobble);
          const [other, flip, twice, load] = [random(), random(), random(), random()];
          if (!inPicture(x, y + dy, row.r * stampSize * 1.75)) continue;
          const which = paired && (col & 1) !== 0 ? 1 : 0;
          const block = (blocks[which] ??= carved(which));
          const swap = other < 0.16 ? 1 : 0;
          drawPrint(ctx, block, {
            x: width / 2 + (x * cos - (y + dy) * sin) * unit,
            y: height / 2 + (x * sin + (y + dy) * cos) * unit,
            r: row.r * stampSize * unit * (reversedRow ? 0.9 : 1.06),
            turn: slope + tilt,
            flip: flip < 0.18 && row.kind !== 'small' ? -1 : 1,
            color: colors[((col & 1) + swap) & 1],
            reversed: reversedRow,
            ghost: twice < 0.08 + 0.3 * wobble,
            wear: inkWear * (0.55 + load * 0.9),
            rand: random,
            seed: seeds[which],
          }, bg);
        }
      });
    }
  },
};
