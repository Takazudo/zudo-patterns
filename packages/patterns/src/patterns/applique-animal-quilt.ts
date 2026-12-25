import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'blockSize', label: 'Block Size', min: 0.85, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'animals', label: 'Animal Blocks', min: 0.5, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'quilting', label: 'Quilting Lines', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Trace = () => void;

interface Tone {
  mid: string;
  light: string;
  deep: string;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

function paint(ctx: Ctx, color: string, draw: Trace) {
  ctx.fillStyle = color;
  ctx.beginPath();
  draw();
  ctx.fill();
}

function stroke(ctx: Ctx, color: string, width: number, draw: Trace) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  draw();
  ctx.stroke();
}

function clipped(ctx: Ctx, outline: Trace, draw: Trace) {
  ctx.save();
  ctx.beginPath();
  outline();
  ctx.clip();
  draw();
  ctx.restore();
}

/** Filled shape with a gap line around it, so neighbours of one colour stay apart. */
function cut(ctx: Ctx, color: string, gap: string, draw: Trace, width = 0.045) {
  stroke(ctx, gap, width, draw);
  paint(ctx, color, draw);
}

function disc(ctx: Ctx, color: string, x: number, y: number, r: number) {
  paint(ctx, color, () => ctx.arc(x, y, r, 0, TAU));
}

/** [x, y], or [x, y, 1] for a sharp corner. */
type Knot = readonly [number, number, 1?];

/** Closed curve through the knots. Curves break at corners. */
function spline(ctx: Ctx, knots: readonly Knot[]) {
  const count = knots.length;
  ctx.moveTo(knots[0][0], knots[0][1]);
  for (let i = 0; i < count; i++) {
    const [a, b] = [knots[i], knots[(i + 1) % count]];
    const [before, after] = [knots[(i - 1 + count) % count], knots[(i + 2) % count]];
    const [ax, ay] = a[2] ? [(b[0] - a[0]) / 3, (b[1] - a[1]) / 3] : [(b[0] - before[0]) / 6, (b[1] - before[1]) / 6];
    const [bx, by] = b[2] ? [(b[0] - a[0]) / 3, (b[1] - a[1]) / 3] : [(after[0] - a[0]) / 6, (after[1] - a[1]) / 6];
    ctx.bezierCurveTo(a[0] + ax, a[1] + ay, b[0] - bx, b[1] - by, b[0], b[1]);
  }
  ctx.closePath();
}
type Knots = readonly Knot[];

// ── Animals ─────────────────────────────────────────────────────────────────
// Cloth pieces from back to front. `cloth`: 0 main, 1 second, 2 pale, 3 dark, 4 main in shade.

interface Piece {
  cloth: 0 | 1 | 2 | 3 | 4;
  knots: Knots;
}

interface Animal {
  pieces: readonly Piece[];
  eye: readonly [number, number];
  /** Half width and height, and the middle, of the whole animal. */
  box: readonly [number, number, number, number];
  lines?: (ctx: Ctx) => void;
}

const round = (x: number, y: number, rx: number, ry = rx): Knots =>
  Array.from({ length: 8 }, (_, i): Knot => [x + Math.cos((i / 8) * TAU) * rx, y + Math.sin((i / 8) * TAU) * ry]);

const hare: Animal = {
  box: [0.74, 0.94, 0.01, -0.14],
  eye: [0.47, -0.35],
  pieces: [
    { cloth: 2, knots: round(-0.62, 0.46, 0.14) },
    { cloth: 4, knots: [[0.4, -0.46, 1], [0.32, -0.8], [0.42, -1.08], [0.53, -1.06], [0.58, -0.8], [0.52, -0.46, 1]] },
    { cloth: 0, knots: [[-0.6, 0.42], [-0.5, 0.04], [-0.18, -0.2], [0.12, -0.28], [0.36, -0.14], [0.42, 0.2], [0.38, 0.6], [0.54, 0.74, 1], [0.18, 0.78, 1], [0.14, 0.52], [0.0, 0.62], [-0.04, 0.78, 1], [-0.4, 0.77], [-0.58, 0.66]] },
    { cloth: 1, knots: [[-0.54, 0.42], [-0.34, 0.15], [-0.06, 0.27], [-0.02, 0.53], [0.18, 0.65], [0.16, 0.78, 1], [-0.38, 0.79], [-0.54, 0.64]] },
    { cloth: 0, knots: [[0.3, -0.42, 1], [0.1, -0.7], [0.0, -1.0], [0.1, -1.08], [0.3, -0.86], [0.44, -0.46, 1]] },
    { cloth: 1, knots: [[0.31, -0.52, 1], [0.15, -0.74], [0.08, -0.97], [0.2, -0.86], [0.36, -0.56, 1]] },
    { cloth: 0, knots: [[0.1, -0.32], [0.22, -0.52], [0.46, -0.55], [0.68, -0.38], [0.74, -0.25], [0.58, -0.12], [0.3, -0.08], [0.12, -0.16]] },
    { cloth: 2, knots: round(0.62, -0.2, 0.1, 0.075) },
  ],
  lines: (ctx) => {
    for (const [y, end] of [[-0.21, -0.26], [-0.18, -0.13]]) {
      ctx.moveTo(0.64, y);
      ctx.lineTo(0.9, end);
    }
  },
};

const fox: Animal = {
  box: [0.86, 0.86, -0.01, -0.06],
  eye: [0.42, -0.36],
  pieces: [
    { cloth: 0, knots: [[-0.06, 0.76], [-0.5, 0.79], [-0.86, 0.52], [-0.86, 0.1], [-0.62, -0.26, 1], [-0.44, 0.08], [-0.48, 0.36], [-0.3, 0.5], [-0.04, 0.52]] },
    { cloth: 2, knots: [[-0.62, -0.26, 1], [-0.45, 0.04], [-0.56, 0.02, 1], [-0.64, 0.14, 1], [-0.74, 0.04, 1], [-0.86, 0.12, 1], [-0.79, -0.08]] },
    { cloth: 0, knots: [[0.14, -0.26], [0.36, -0.06], [0.42, 0.24], [0.38, 0.6], [0.54, 0.76, 1], [-0.3, 0.79], [-0.44, 0.56], [-0.32, 0.16], [-0.08, -0.18]] },
    { cloth: 1, knots: [[-0.36, 0.5], [-0.24, 0.22], [0.02, 0.28], [0.06, 0.54], [0.22, 0.68], [0.2, 0.79, 1], [-0.26, 0.79], [-0.38, 0.66]] },
    { cloth: 2, knots: [[0.12, -0.12, 1], [0.38, -0.08], [0.42, 0.2], [0.34, 0.42, 1], [0.24, 0.3, 1], [0.18, 0.36, 1], [0.12, 0.14]] },
    { cloth: 0, knots: [[-0.08, -0.36], [-0.12, -0.88, 1], [0.12, -0.66], [0.22, -0.66], [0.34, -0.92, 1], [0.44, -0.58], [0.62, -0.34], [0.86, -0.18, 1], [0.6, -0.07], [0.3, -0.02], [0.02, -0.12]] },
    { cloth: 2, knots: [[0.86, -0.18, 1], [0.56, -0.24], [0.34, -0.22], [0.08, -0.28, 1], [0.04, -0.1], [0.3, -0.01], [0.6, -0.06]] },
    { cloth: 1, knots: [[-0.05, -0.6, 1], [-0.07, -0.76, 1], [0.05, -0.62, 1]] },
    { cloth: 1, knots: [[0.27, -0.64, 1], [0.32, -0.78, 1], [0.38, -0.6, 1]] },
    { cloth: 3, knots: round(0.83, -0.18, 0.055, 0.045) },
  ],
};

const bear: Animal = {
  box: [1.06, 0.74, 0.12, 0.01],
  eye: [0.88, -0.35],
  pieces: [
    { cloth: 4, knots: [[-0.56, -0.02, 1], [-0.22, 0.0, 1], [-0.24, 0.36], [-0.12, 0.62], [-0.14, 0.7, 1], [-0.5, 0.7, 1], [-0.52, 0.4]] },
    { cloth: 4, knots: [[0.36, 0.0, 1], [0.74, -0.04, 1], [0.72, 0.36], [0.86, 0.62], [0.84, 0.7, 1], [0.48, 0.7, 1], [0.46, 0.4]] },
    { cloth: 0, knots: round(0.66, -0.58, 0.12) },
    { cloth: 0, knots: [[-0.92, 0.02], [-0.8, -0.36], [-0.42, -0.52], [0.0, -0.5], [0.34, -0.6], [0.6, -0.46], [0.68, -0.1], [0.56, 0.18], [0.1, 0.24], [-0.4, 0.24], [-0.84, 0.28]] },
    { cloth: 0, knots: [[-0.92, -0.04], [-0.48, -0.04], [-0.48, 0.38], [-0.34, 0.62], [-0.36, 0.71, 1], [-0.8, 0.71, 1], [-0.88, 0.4]] },
    { cloth: 0, knots: [[0.18, -0.1], [0.56, -0.1], [0.54, 0.38], [0.68, 0.62], [0.66, 0.71, 1], [0.24, 0.71, 1], [0.24, 0.4]] },
    { cloth: 1, knots: [[-0.5, -0.5], [0.0, -0.49], [0.14, -0.52], [0.16, -0.2], [-0.16, -0.06], [-0.48, -0.2]] },
    { cloth: 0, knots: [[0.5, -0.46], [0.72, -0.62], [0.94, -0.48], [1.16, -0.27], [1.16, -0.13], [1.0, -0.07], [0.78, -0.04], [0.54, -0.14]] },
    { cloth: 2, knots: [[0.98, -0.36], [1.17, -0.26], [1.17, -0.12], [1.0, -0.06], [0.9, -0.18]] },
    { cloth: 1, knots: round(0.66, -0.57, 0.06) },
    { cloth: 3, knots: round(1.15, -0.24, 0.055, 0.045) },
  ],
};

const whale: Animal = {
  box: [1.36, 0.78, -0.14, -0.08],
  eye: [0.78, 0.0],
  pieces: [
    { cloth: 1, knots: [[0.52, -0.5, 1], [0.44, -0.74], [0.22, -0.8], [0.12, -0.66, 1], [0.12, -0.86], [0.36, -0.9], [0.52, -0.78], [0.62, -0.9], [0.86, -0.88], [0.92, -0.68, 1], [0.8, -0.8], [0.62, -0.74], [0.58, -0.5, 1]] },
    { cloth: 0, knots: [[-0.9, 0.08], [-1.16, -0.06], [-1.36, -0.18], [-1.5, -0.5, 1], [-1.26, -0.44], [-1.1, -0.28, 1], [-1.06, -0.54], [-0.86, -0.74, 1], [-0.78, -0.42], [-0.8, -0.12]] },
    { cloth: 0, knots: [[1.18, 0.1], [1.06, -0.32], [0.6, -0.54], [0.0, -0.48], [-0.56, -0.2], [-0.98, -0.12], [-0.98, 0.1], [-0.4, 0.42], [0.4, 0.58], [1.0, 0.44]] },
    { cloth: 2, knots: [[1.18, 0.12], [0.8, 0.24], [0.2, 0.2], [-0.5, 0.28, 1], [-0.3, 0.46], [0.4, 0.59], [1.0, 0.45]] },
    { cloth: 1, knots: [[0.42, 0.26], [0.36, 0.54], [0.08, 0.78, 1], [0.08, 0.5], [0.18, 0.24]] },
  ],
  lines: (ctx) => {
    for (const [x0, y0, x1, y1] of [[1.02, 0.28, 0.6, 0.36], [0.96, 0.38, 0.56, 0.46], [-0.1, 0.34, 0.06, 0.38]]) {
      ctx.moveTo(x0, y0);
      ctx.quadraticCurveTo((x0 + x1) / 2, y1 + 0.02, x1, y1);
    }
  },
};

const goose: Animal = {
  box: [0.78, 0.98, 0.04, -0.02],
  eye: [0.4, -0.78],
  pieces: [
    { cloth: 1, knots: [[-0.04, 0.44, 1], [0.04, 0.44, 1], [0.06, 0.76], [0.26, 0.88, 1], [-0.1, 0.92, 1], [-0.02, 0.76]] },
    { cloth: 1, knots: [[0.16, 0.42, 1], [0.24, 0.42, 1], [0.27, 0.72], [0.48, 0.84, 1], [0.12, 0.88, 1], [0.2, 0.72]] },
    { cloth: 1, knots: [[0.48, -0.86, 1], [0.8, -0.72, 1], [0.5, -0.66, 1]] },
    { cloth: 0, knots: [[-0.74, -0.06, 1], [-0.36, 0.0], [0.0, -0.08], [0.12, -0.3], [0.1, -0.6], [0.18, -0.86], [0.4, -0.93], [0.56, -0.79], [0.5, -0.62], [0.38, -0.5], [0.44, -0.2], [0.5, 0.2], [0.34, 0.46], [0.0, 0.58], [-0.34, 0.46], [-0.58, 0.2]] },
    { cloth: 2, knots: [[-0.6, 0.06, 1], [-0.2, 0.04], [0.18, 0.06], [0.24, 0.24], [0.04, 0.4], [-0.3, 0.34]] },
    { cloth: 3, knots: [[0.08, -0.42, 1], [0.38, -0.52, 1], [0.4, -0.42, 1], [0.1, -0.32, 1]] },
  ],
  lines: (ctx) => {
    for (const [x0, y0, x1, y1] of [[-0.42, 0.14, 0.06, 0.16], [-0.32, 0.24, 0.06, 0.25]]) {
      ctx.moveTo(x0, y0);
      ctx.quadraticCurveTo((x0 + x1) / 2, y0 + 0.06, x1, y1);
    }
  },
};

const elephant: Animal = {
  box: [1.0, 0.72, 0.1, 0.02],
  eye: [0.72, -0.24],
  pieces: [
    { cloth: 4, knots: [[-0.44, 0.1, 1], [-0.16, 0.1, 1], [-0.16, 0.7, 1], [-0.44, 0.7, 1]] },
    { cloth: 4, knots: [[0.34, 0.1, 1], [0.62, 0.1, 1], [0.62, 0.7, 1], [0.34, 0.7, 1]] },
    { cloth: 0, knots: [[-0.84, 0.16], [-0.76, -0.34], [-0.36, -0.58], [0.16, -0.56], [0.5, -0.4], [0.56, 0.0], [0.5, 0.22], [0.42, 0.72, 1], [0.1, 0.72, 1], [0.08, 0.34], [-0.36, 0.34], [-0.44, 0.72, 1], [-0.76, 0.72, 1], [-0.76, 0.4]] },
    { cloth: 1, knots: [[-0.5, -0.54], [-0.1, -0.6], [0.14, -0.55, 1], [0.12, -0.12, 1], [-0.1, -0.04], [-0.46, -0.1, 1]] },
    { cloth: 2, knots: [[0.72, -0.02, 1], [0.86, 0.0, 1], [1.1, 0.02, 1], [0.92, 0.14], [0.76, 0.12]] },
    { cloth: 0, knots: [[0.34, -0.44], [0.6, -0.6], [0.88, -0.44], [0.96, -0.1], [0.92, 0.24], [0.96, 0.42], [1.1, 0.32, 1], [1.16, 0.46], [0.96, 0.62], [0.78, 0.46], [0.76, 0.12], [0.6, 0.06], [0.42, 0.02]] },
    { cloth: 1, knots: [[0.24, -0.44], [0.46, -0.5], [0.6, -0.26], [0.52, 0.08], [0.3, 0.2], [0.14, -0.06]] },
  ],
};

const fish: Animal = {
  box: [1.06, 0.56, 0.0, 0.0],
  eye: [0.68, -0.08],
  pieces: [
    { cloth: 1, knots: [[-0.6, 0.0, 1], [-0.86, -0.38], [-1.06, -0.44, 1], [-0.96, 0.0], [-1.06, 0.44, 1], [-0.86, 0.38]] },
    { cloth: 1, knots: [[-0.2, -0.34, 1], [0.04, -0.58], [0.4, -0.5, 1], [0.46, -0.32, 1]] },
    { cloth: 1, knots: [[-0.1, 0.34, 1], [0.0, 0.56, 1], [0.3, 0.4, 1]] },
    { cloth: 0, knots: [[-0.7, 0.0], [-0.3, -0.36], [0.24, -0.44], [0.76, -0.24], [1.0, 0.04], [0.74, 0.28], [0.22, 0.42], [-0.32, 0.32]] },
    { cloth: 2, knots: [[0.52, -0.36], [0.78, -0.23], [1.0, 0.04], [0.76, 0.27], [0.5, 0.36], [0.62, 0.0]] },
    { cloth: 1, knots: [[0.3, 0.02, 1], [0.06, 0.18], [-0.06, 0.1], [0.06, -0.02]] },
  ],
};

const bird: Animal = {
  box: [0.86, 0.66, -0.06, 0.02],
  eye: [0.46, -0.3],
  pieces: [
    { cloth: 1, knots: [[-0.38, 0.04, 1], [-0.92, -0.3, 1], [-0.86, -0.06], [-0.9, 0.1, 1], [-0.36, 0.28, 1]] },
    { cloth: 3, knots: [[0.68, -0.32, 1], [0.94, -0.2, 1], [0.66, -0.12, 1]] },
    { cloth: 0, knots: [[-0.52, 0.06], [-0.1, -0.16], [0.18, -0.46], [0.5, -0.56], [0.74, -0.34], [0.68, 0.02], [0.44, 0.38], [0.04, 0.52], [-0.34, 0.36]] },
    { cloth: 2, knots: [[0.7, -0.06], [0.46, 0.37], [0.06, 0.51], [0.2, 0.26], [0.48, 0.12]] },
    { cloth: 1, knots: [[-0.46, 0.08, 1], [-0.08, -0.12], [0.24, -0.08], [0.22, 0.16], [-0.06, 0.28]] },
  ],
  lines: (ctx) => {
    for (const x of [0.02, 0.2]) {
      ctx.moveTo(x, 0.5);
      ctx.lineTo(x + 0.03, 0.68);
      ctx.lineTo(x + 0.14, 0.68);
    }
  },
};

const turtle: Animal = {
  box: [0.92, 0.56, 0.06, 0.02],
  eye: [0.82, -0.18],
  pieces: [
    { cloth: 1, knots: [[-0.52, 0.2, 1], [-0.2, 0.2, 1], [-0.26, 0.54, 1], [-0.58, 0.54, 1]] },
    { cloth: 1, knots: [[0.18, 0.2, 1], [0.5, 0.2, 1], [0.54, 0.54, 1], [0.24, 0.54, 1]] },
    { cloth: 1, knots: [[-0.6, 0.14, 1], [-0.86, 0.3, 1], [-0.56, 0.32, 1]] },
    { cloth: 1, knots: [[0.46, 0.24], [0.6, -0.1], [0.7, -0.34], [0.92, -0.32], [1.0, -0.14], [0.86, 0.02], [0.76, 0.24], [0.54, 0.34]] },
    { cloth: 0, knots: [[-0.68, 0.26, 1], [-0.6, -0.14], [-0.28, -0.48], [0.12, -0.5], [0.46, -0.2], [0.58, 0.26, 1]] },
    { cloth: 2, knots: [[-0.22, -0.36, 1], [0.1, -0.38, 1], [0.24, -0.1, 1], [-0.04, 0.08, 1], [-0.34, -0.1, 1]] },
  ],
};

const SQUARE: readonly Animal[] = [hare, fox, whale, goose, bear, elephant];
const LONG: readonly Animal[] = [whale, bear, fish, elephant, turtle];
const TALL: readonly Animal[] = [goose, hare];
const LITTLE: readonly Animal[] = [bird, fish, turtle, hare];

// ── Echo quilting ───────────────────────────────────────────────────────────

const FIELD = 60;
const REACH = 2.3;

/** How far each point of a grid lies from an animal, in the animal's own units. */
function distanceField(animal: Animal): Float64Array {
  const points: number[] = [];
  for (const { knots } of animal.pieces) {
    for (let i = 0; i < knots.length; i++) {
      const [ax, ay] = knots[i];
      const [bx, by] = knots[(i + 1) % knots.length];
      const steps = Math.ceil(Math.hypot(bx - ax, by - ay) / 0.09);
      for (let k = 0; k < steps; k++) points.push(ax + ((bx - ax) * k) / steps - animal.box[2], ay + ((by - ay) * k) / steps - animal.box[3]);
    }
  }
  const field = new Float64Array((FIELD + 1) ** 2);
  for (let j = 0; j <= FIELD; j++) {
    for (let i = 0; i <= FIELD; i++) {
      const [x, y] = [(i / FIELD) * 2 * REACH - REACH, (j / FIELD) * 2 * REACH - REACH];
      let best = Infinity;
      for (let k = 0; k < points.length; k += 2) best = Math.min(best, (x - points[k]) ** 2 + (y - points[k + 1]) ** 2);
      field[j * (FIELD + 1) + i] = Math.sqrt(best);
    }
  }
  return field;
}

/** Lines of equal distance, joined into runs so that dashes flow along them. */
function contour(field: Float64Array, level: number): number[][] {
  const at = (i: number, j: number) => field[j * (FIELD + 1) + i] - level;
  const step = (2 * REACH) / FIELD;
  const joints = new Map<number, number[]>();
  const place = (edge: number): [number, number] => {
    const [i, j] = [(edge >> 1) % (FIELD + 1), Math.floor((edge >> 1) / (FIELD + 1))];
    const a = at(i, j);
    const t = a / (a - (edge & 1 ? at(i, j + 1) : at(i + 1, j)));
    return [(i + (edge & 1 ? 0 : t)) * step - REACH, (j + (edge & 1 ? t : 0)) * step - REACH];
  };
  const join = (a: number, b: number) => {
    for (const [from, to] of [[a, b], [b, a]]) {
      const known = joints.get(from);
      if (known) known.push(to);
      else joints.set(from, [to]);
    }
  };
  for (let j = 0; j < FIELD; j++) {
    for (let i = 0; i < FIELD; i++) {
      const [a, b, c, d] = [at(i, j) > 0, at(i + 1, j) > 0, at(i + 1, j + 1) > 0, at(i, j + 1) > 0];
      const node = (j * (FIELD + 1) + i) * 2;
      const crossed: number[] = [];
      if (a !== b) crossed.push(node);
      if (b !== c) crossed.push(node + 3);
      if (c !== d) crossed.push(node + (FIELD + 1) * 2);
      if (d !== a) crossed.push(node + 1);
      for (let k = 0; k + 1 < crossed.length; k += 2) join(crossed[k], crossed[k + 1]);
    }
  }
  const runs: number[][] = [];
  const seen = new Set<number>();
  const follow = (first: number) => {
    const run: number[] = [];
    let edge: number | undefined = first;
    while (edge !== undefined && !seen.has(edge)) {
      seen.add(edge);
      run.push(...place(edge));
      edge = joints.get(edge)?.find((next) => !seen.has(next));
    }
    if (joints.get(first)?.length === 2) run.push(run[0], run[1]);
    if (run.length > 6) runs.push(run);
  };
  for (const [edge, next] of joints) if (next.length === 1 && !seen.has(edge)) follow(edge);
  for (const edge of joints.keys()) if (!seen.has(edge)) follow(edge);
  return runs;
}

// ── Printed cloth ───────────────────────────────────────────────────────────

/** Tiny print over a box around (0, 0); lengths in blocks. */
function drawPrint(ctx: Ctx, kind: number, halfX: number, halfY: number, color: string, px: number, scale: number) {
  const step = Math.max(0.105 * scale, 8 / px);
  const [cols, rows] = [Math.ceil(halfX / step), Math.ceil(halfY / step)];
  if (kind === 0 || px < 30) return;
  if (kind === 3) {
    // Check
    ctx.globalAlpha = 0.5;
    paint(ctx, color, () => {
      for (let i = -cols; i <= cols; i++) ctx.rect((i - 0.25) * step, -halfY, step * 0.5, halfY * 2);
    });
    paint(ctx, color, () => {
      for (let j = -rows; j <= rows; j++) ctx.rect(-halfX, (j - 0.25) * step, halfX * 2, step * 0.5);
    });
    ctx.globalAlpha = 1;
    return;
  }
  if (kind === 4) {
    stroke(ctx, color, step * 0.22, () => {
      for (let i = -cols; i <= cols; i++) {
        ctx.moveTo(i * step, -halfY);
        ctx.lineTo(i * step, halfY);
      }
    });
    return;
  }
  paint(ctx, color, () => {
    for (let j = -rows; j <= rows; j++) {
      for (let i = -cols; i <= cols; i++) {
        const [x, y] = [(i + (Math.abs(j) % 2) * 0.5) * step, j * step * 0.86];
        if (kind === 1) {
          ctx.moveTo(x + step * 0.17, y);
          ctx.arc(x, y, step * 0.17, 0, TAU);
        } else {
          // Sprig: a flower on every second place, a pair of leaves on the others
          if ((i + j) % 2 === 0) {
            for (let k = 0; k < 4; k++) {
              const t = (k / 4) * TAU + j;
              ctx.moveTo(x + Math.cos(t) * step * 0.17 + step * 0.13, y + Math.sin(t) * step * 0.17);
              ctx.arc(x + Math.cos(t) * step * 0.17, y + Math.sin(t) * step * 0.17, step * 0.13, 0, TAU);
            }
          } else {
            for (const s of [-1, 1]) {
              ctx.moveTo(x, y + step * 0.1);
              ctx.ellipse(x + s * step * 0.15, y, step * 0.17, step * 0.07, s * -0.7, 0, TAU);
            }
          }
        }
      }
    }
  });
}

// ── Block plans on a field of 4 by 4 ────────────────────────────────────────

type Rect = readonly [number, number, number, number];
const PLANS: readonly (readonly Rect[])[] = [
  [[0, 0, 2, 2], [2, 0, 1, 1], [3, 0, 1, 1], [2, 1, 2, 1], [0, 2, 1, 1], [0, 3, 1, 1], [1, 2, 1, 2], [2, 2, 2, 2]],
  [[0, 0, 1, 1], [1, 0, 2, 2], [3, 0, 1, 1], [0, 1, 1, 1], [3, 1, 1, 1], [0, 2, 2, 1], [0, 3, 1, 1], [1, 3, 1, 1], [2, 2, 2, 2]],
  [[0, 0, 2, 1], [2, 0, 2, 2], [0, 1, 2, 2], [0, 3, 1, 1], [1, 3, 1, 1], [2, 2, 1, 1], [3, 2, 1, 1], [2, 3, 2, 1]],
  [[0, 0, 1, 2], [1, 0, 2, 2], [3, 0, 1, 1], [3, 1, 1, 1], [0, 2, 2, 2], [2, 2, 2, 1], [2, 3, 1, 1], [3, 3, 1, 1]],
];

// scheme-mode: semantic — bg and the palest colour for quiet cloths, animals and pieced blocks from fgColors
export const appliqueAnimalQuilt: PatternGenerator = {
  name: 'applique-animal-quilt',
  displayName: 'Applique Animal Quilt',
  description:
    'A soft patchwork quilt with animals cut from printed cloth: hare, fox, whale, goose, bear and elephant, ringed by echo quilting and running stitches between pinwheels, stars and flying geese borders.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const blockSize = getParam(options, paramDefs, 'blockSize');
    const animals = getParam(options, paramDefs, 'animals');
    const quilting = getParam(options, paramDefs, 'quilting');
    const granularity = getParam(options, paramDefs, 'granularity');
    const places = forkPlaces(rand);

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.4);
    const pool = [...new Set(withoutColor(visible.length ? visible : fgColors, bg))];
    const tone = (color: string): Tone => {
      const dark = contrastRatio(color, ink) < 1.6;
      const mid = dark ? lerpColor(color, pale, 0.12) : color;
      return { mid, light: lerpColor(mid, pale, 0.4), deep: lerpColor(mid, ink, dark ? 0.6 : 0.36) };
    };
    const dyes = pool.length < 4 ? pool.flatMap((color) => [color, lerpColor(color, bg, 0.34), lerpColor(color, bg, 0.62)]) : pool;
    const tones = dyes.map(tone);
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const cloth = (mid: string): Tone => ({ mid, light: lerpColor(mid, pale, 0.4), deep: lerpColor(mid, ink, contrastRatio(mid, ink) < 1.8 ? 0.6 : 0.3) });
    const paleTone = cloth(pale);
    const inkTone = cloth(contrastRatio(ink, bg) < 1.2 && night ? lerpColor(bg, pale, 0.1) : ink);
    const quiet = [cloth(bg), ...tones.map(({ mid }) => cloth(lerpColor(bg, mid, night ? 0.24 : 0.2))), ...(night ? [paleTone, cloth(lerpColor(pale, tones[0].mid, 0.2))] : [])];
    const shows = (list: readonly Tone[], base: Tone, ratio: number) => {
      const found = list.filter(({ mid }) => contrastRatio(mid, base.mid) >= ratio);
      return found.length ? found : [cloth(contrastingColor(base.mid, [ink, pale, bg], 2))];
    };

    /** Pixels in one small block. */
    const px = (Math.min(width, height) / granularity) * 0.27 * blockSize;
    const [halfX, halfY] = [width / 2 / px, height / 2 / px];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(px, px);
    const start = places(0);
    const [shiftX, shiftY] = [start() * 4, start() * 4];

    /** Hand-cut blocks: every corner of the field sits a little off its place. */
    const corner = (i: number, j: number): [number, number] => {
      const own = places(1, i, j);
      return [i - shiftX + (own() - 0.5) * 0.07, j - shiftY + (own() - 0.5) * 0.07];
    };
    const hair = 1 / px;
    const wide = 0.02;
    const fine = px > 84;
    const tiny = px < 30;

    const fields = new Map<Animal, Float64Array>();
    const contours = new Map<string, number[][]>();
    const echo = (animal: Animal, level: number) => {
      const key = `${animal.box.join()}:${level.toFixed(3)}`;
      let runs = contours.get(key);
      if (!runs) {
        const field = fields.get(animal) ?? distanceField(animal);
        fields.set(animal, field);
        runs = contour(field, level);
        contours.set(key, runs);
      }
      for (const run of runs) for (let i = 0; i < run.length; i += 2) (i ? ctx.lineTo(run[i], run[i + 1]) : ctx.moveTo(run[i], run[i + 1]));
    };

    const drawBlock = (x: number, y: number, w: number, h: number, look?: number[]) => {
      const [cx, cy] = [x + w / 2 - shiftX, y + h / 2 - shiftY];
      if (Math.abs(cx) > halfX + w / 2 + 0.1 || Math.abs(cy) > halfY + h / 2 + 0.1) return;
      const own = places(2, x, y);
      const rolls = Array.from({ length: 10 }, own);
      const [kindRoll, groundRoll, a, b, c, print, printB, side, animalRoll, frameRoll] = look ?? rolls;
      if (w * h > 1 && kindRoll >= animals) {
        // No animal here: small pieced blocks, all cut from the same three cloths
        const same = [1, ...rolls.slice(1)];
        for (let i = 0; i < w * h; i++) drawBlock(x + (i % w), y + Math.floor(i / w), 1, 1, same);
        return;
      }
      const edge: [number, number][] = [];
      for (let i = 0; i < w; i++) edge.push(corner(x + i, y));
      for (let j = 0; j < h; j++) edge.push(corner(x + w, y + j));
      for (let i = 0; i < w; i++) edge.push(corner(x + w - i, y + h));
      for (let j = 0; j < h; j++) edge.push(corner(x, y + h - j));
      const block = () => {
        edge.forEach(([ex, ey], i) => (i ? ctx.lineTo(ex, ey) : ctx.moveTo(ex, ey)));
        ctx.closePath();
      };
      const large = w * h > 1;
      const withAnimal = large ? kindRoll < animals : kindRoll < animals * 0.3;
      ctx.save();
      ctx.beginPath();
      block();
      ctx.clip();
      ctx.translate(cx, cy);
      const [hw, hh] = [w / 2 + 0.06, h / 2 + 0.06];

      if (withAnimal) {
        const vividGround = groundRoll > 0.72;
        const ground = vividGround ? pick(tones, a) : pick(quiet, a);
        const list = shows([...tones, ...(night ? [] : [inkTone])], ground, 1.6);
        const main = pick(list, b);
        const seconds = shows(tones, main, 1.25).filter((candidate) => candidate !== ground);
        const second = seconds.length ? pick(seconds, c) : cloth(main.light);
        const lightest = contrastRatio(pale, main.mid) >= 1.3 ? paleTone : cloth(lerpColor(main.mid, ground.mid, 0.6));
        const darkest = contrastingColor(main.mid, [ink, pale], 1.8);
        const cloths = [main, second, lightest, cloth(darkest), cloth(lerpColor(main.mid, main.deep, 0.6))];
        const animal = pick(w === h ? (large ? SQUARE : LITTLE) : w > h ? LONG : TALL, animalRoll);
        const frame = w === h && large && frameRoll < 0.75 ? 0.18 : 0;
        const room = [w / 2 - frame - (large ? 0.15 : 0.11), h / 2 - frame - (large ? 0.13 : 0.11)];
        const scale = Math.min(room[0] / animal.box[0], room[1] / animal.box[1]);
        paint(ctx, ground.mid, () => ctx.rect(-hw, -hh, hw * 2, hh * 2));

        ctx.save();
        ctx.scale(side < 0.5 ? -scale : scale, scale);
        ctx.translate(-animal.box[2], -animal.box[3]);
        const whole = () => animal.pieces.forEach(({ knots }) => spline(ctx, knots));

        const gap = Math.max(mix(0.21, 0.085, quilting), 6 * hair) / scale;
        const thread = contrastingColor(ground.mid, vividGround ? [pale, ink] : [second.mid, main.mid, ink], 1.5);
        const line = Math.max(0.017, 1.3 * hair) / scale;
        const [dent, puff] = [lerpColor(ground.mid, ground.deep, 0.5), lerpColor(ground.mid, ground.light, 0.55)];
        const farthest = Math.min(1.9, Math.hypot(w, h) / 2 / scale);
        ctx.save();
        ctx.translate(animal.box[2], animal.box[3]);
        for (let k = 0; k < (tiny ? 2 : 12) && gap * (k + 0.75) < farthest; k++) {
          const level = gap * (k + 0.75);
          if (fine) stroke(ctx, puff, gap * 0.34, () => echo(animal, level - gap * 0.5));
          stroke(ctx, dent, gap * 0.46, () => echo(animal, level));
          ctx.save();
          ctx.setLineDash([Math.max(0.06, 4 * hair) / scale, Math.max(0.045, 3.6 * hair) / scale]);
          ctx.lineCap = 'butt';
          ctx.lineWidth = line;
          ctx.strokeStyle = thread;
          ctx.beginPath();
          echo(animal, level);
          ctx.stroke();
          ctx.restore();
        }
        ctx.restore();
        ctx.restore();

        // Print of the ground cloth, kept faint so that the lines stay clear
        ctx.save();
        ctx.globalAlpha = 0.55;
        drawPrint(ctx, [1, 2, 1, 0][Math.floor(print * 4)], hw, hh, lerpColor(ground.mid, pick(shows(tones, ground, 1.2), c).mid, 0.42), px, 1.7);
        ctx.restore();

        ctx.save();
        ctx.scale(side < 0.5 ? -scale : scale, scale);
        ctx.translate(-animal.box[2], -animal.box[3]);
        const lift = 0.02 / scale;
        ctx.save();
        ctx.globalAlpha = 0.28;
        ctx.translate((side < 0.5 ? -1 : 1) * lift, lift * 1.6);
        paint(ctx, ink, whole);
        ctx.restore();
        stroke(ctx, ground.mid, Math.max(0.03, 2 * hair) / scale, whole);
        const printOf = [1 + Math.floor(print * 4), 1 + Math.floor(printB * 4), 0, 0, 1 + Math.floor(print * 4)];
        for (const piece of animal.pieces) {
          const tint = cloths[piece.cloth];
          const outline = () => spline(ctx, piece.knots);
          stroke(ctx, ground.mid, Math.max(0.022, 1.6 * hair) / scale, outline);
          paint(ctx, tint.mid, outline);
          const kind = printOf[piece.cloth];
          if (!tiny) clipped(ctx, outline, () => {
            if (kind > 0) {
              const motif = piece.cloth === 1 ? contrastingColor(tint.mid, [lightest.mid, tint.deep], 1.5) : contrastingColor(tint.mid, [lerpColor(tint.mid, lightest.mid, 0.72), tint.deep], 1.4);
              ctx.save();
              ctx.scale(1 / scale, 1 / scale);
              drawPrint(ctx, kind, w * 0.8 + 0.3, h * 0.8 + 0.3, motif, px, 1);
              ctx.restore();
            }
            // Turned edge: light above, shade below
            if (!fine) return;
            ctx.globalAlpha = 0.5;
            ctx.translate(-lift * 0.9, -lift * 1.1);
            stroke(ctx, tint.deep, 0.05 / scale, outline);
          });
          if (fine) {
            // Small stitches that hold the piece down
            ctx.save();
            ctx.beginPath();
            outline();
            ctx.clip();
            ctx.setLineDash([Math.max(0.028, 2.4 * hair) / scale, Math.max(0.03, 2.6 * hair) / scale]);
            ctx.lineCap = 'butt';
            ctx.strokeStyle = contrastingColor(tint.mid, [pale, ink], 1.7);
            ctx.lineWidth = Math.max(0.038, 2.4 * hair) / scale;
            ctx.beginPath();
            outline();
            ctx.stroke();
            ctx.restore();
          }
        }
        if (animal.lines) stroke(ctx, darkest, Math.max(0.018, 1.2 * hair) / scale, () => animal.lines?.(ctx));
        const [ex, ey] = animal.eye;
        disc(ctx, darkest, ex, ey, Math.max(0.04, (1.6 * hair) / scale));
        disc(ctx, contrastingColor(darkest, [pale, bg], 2), ex - 0.012, ey - 0.014, 0.013);
        ctx.restore();

        if (frame) {
          // Border of flying geese
          const [fa, fb] = [pick(shows(tones, ground, 1.25), c), vividGround ? paleTone : ground];
          const count = 4 * Math.max(w, h);
          const cell = (w + 0.0) / count;
          for (let turn = 0; turn < 4; turn++) {
            ctx.save();
            ctx.rotate((turn * Math.PI) / 2);
            ctx.translate(-w / 2, -h / 2);
            paint(ctx, lerpColor(fb.mid, fb.deep, 0.25), () => ctx.rect(-0.1, -0.1, w + 0.2, frame + 0.1));
            paint(ctx, turn % 2 ? fa.mid : main.mid, () => {
              for (let i = 1; i < count - 1; i++) {
                ctx.moveTo(i * cell, frame - 0.012);
                ctx.lineTo((i + 0.5) * cell, 0.035);
                ctx.lineTo((i + 1) * cell, frame - 0.012);
                ctx.closePath();
              }
            });
            paint(ctx, second.mid, () => ctx.rect(-0.1, -0.1, frame + 0.1, frame + 0.1));
            stroke(ctx, fb.deep, Math.max(0.01, hair), () => {
              ctx.moveTo(frame, frame);
              ctx.lineTo(w - frame, frame);
              ctx.moveTo(frame, 0);
              ctx.lineTo(frame, frame);
            });
            ctx.restore();
          }
        }
      } else {
        // Pieced block
        const light = groundRoll < 0.7 ? pick(quiet, a) : paleTone;
        const strong = pick(shows(tones, light, 1.5), b);
        const others = shows(tones, light, 1.25).filter((candidate) => candidate !== strong);
        const third = others.length ? pick(others, c) : cloth(lerpColor(strong.mid, light.mid, 0.5));
        const kind = Math.floor(animalRoll * 7);
        const seams: Trace[] = [];
        const tri = (color: string, ...corners: [number, number][]) => {
          const shape = () => {
            corners.forEach(([tx, ty], i) => (i ? ctx.lineTo(tx, ty) : ctx.moveTo(tx, ty)));
            ctx.closePath();
          };
          paint(ctx, color, shape);
          seams.push(shape);
        };
        ctx.save();
        ctx.scale(w * 1.12, h * 1.12);
        tri(light.mid, [-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]);
        if (kind === 0) {
          for (let i = 0; i < 4; i++) {
            ctx.save();
            ctx.rotate((i * Math.PI) / 2);
            tri(strong.mid, [0, 0], [0, -0.5], [0.5, -0.5]);
            tri(third.mid, [0, 0], [0.25, -0.25], [0.5, 0]);
            ctx.restore();
          }
        } else if (kind === 1) {
          // Star
          for (let i = 0; i < 4; i++) {
            ctx.save();
            ctx.rotate((i * Math.PI) / 2);
            tri(strong.mid, [-0.25, -0.25], [-0.25, -0.5], [0, -0.25]);
            tri(strong.mid, [0.25, -0.25], [0.25, -0.5], [0, -0.25]);
            tri(i % 2 ? light.mid : cloth(light.mid).light, [-0.25, -0.5], [0.25, -0.5], [0, -0.25]);
            ctx.restore();
          }
          tri(third.mid, [-0.25, -0.25], [0.25, -0.25], [0.25, 0.25], [-0.25, 0.25]);
          tri(light.mid, [0, -0.17], [0.17, 0], [0, 0.17], [-0.17, 0]);
        } else if (kind === 2) {
          // Nine patch
          for (let i = 0; i < 9; i++) {
            const [nx, ny] = [(i % 3) / 3 - 0.5, Math.floor(i / 3) / 3 - 0.5];
            tri(i === 4 ? third.mid : i % 2 ? light.mid : strong.mid, [nx, ny], [nx + 1 / 3, ny], [nx + 1 / 3, ny + 1 / 3], [nx, ny + 1 / 3]);
          }
        } else if (kind === 3) {
          // Log cabin
          const shades = [strong.mid, light.mid, third.mid, light.mid];
          for (let ring = 0; ring < 3; ring++) {
            const [o, n] = [0.5 - ring * 0.14, 0.36 - ring * 0.14];
            tri(lerpColor(shades[0], strong.deep, ring * 0.24), [-o, -o], [o, -o], [n, -n], [-n, -n]);
            tri(lerpColor(shades[2], third.deep, ring * 0.24), [o, -o], [o, o], [n, n], [n, -n]);
            tri(lerpColor(light.mid, light.deep, 0.12 + ring * 0.16), [o, o], [-o, o], [-n, n], [n, n]);
            tri(lerpColor(light.mid, light.deep, ring * 0.16), [-o, o], [-o, -o], [-n, -n], [-n, n]);
          }
          tri(strong.mid, [-0.08, -0.08], [0.08, -0.08], [0.08, 0.08], [-0.08, 0.08]);
        } else if (kind === 4) {
          // Flying geese
          for (let i = 0; i < 4; i++) {
            const ty = -0.5 + i * 0.25;
            tri(i % 2 ? third.mid : strong.mid, [-0.5, ty + 0.25], [0, ty], [0.5, ty + 0.25]);
          }
        } else if (kind === 5) {
          // Heart cut from cloth
          const outline = () => spline(ctx, [[0, -0.16, 1], [0.13, -0.3], [0.33, -0.2], [0.27, 0.08], [0, 0.32, 1], [-0.27, 0.08], [-0.33, -0.2], [-0.13, -0.3]]);
          paint(ctx, strong.mid, outline);
          clipped(ctx, outline, () => drawPrint(ctx, 1 + Math.floor(print * 4), 0.4, 0.4, contrastingColor(strong.mid, [lerpColor(strong.mid, pale, 0.7), strong.deep], 1.4), px, 1));
          ctx.save();
          ctx.setLineDash([0.04, 0.035]);
          ctx.scale(1.2, 1.2);
          stroke(ctx, third.mid, Math.max(0.014, hair), outline);
          ctx.restore();
        } else {
          // Dresden flower
          for (let i = 0; i < 10; i++) {
            ctx.save();
            ctx.rotate((i / 10) * TAU);
            const petal = () => spline(ctx, [[-0.035, -0.1, 1], [-0.11, -0.31], [0, -0.4], [0.11, -0.31], [0.035, -0.1, 1]]);
            paint(ctx, i % 2 ? strong.mid : third.mid, petal);
            stroke(ctx, light.mid, Math.max(0.014, hair), petal);
            ctx.restore();
          }
          disc(ctx, light.deep, 0, 0, 0.115);
          disc(ctx, paleTone.mid, 0, 0, 0.1);
        }
        if (kind < 5 && !tiny) {
          stroke(ctx, strong.deep, Math.max(0.009, 0.8 * hair), () => seams.forEach((shape) => shape()));
          ctx.save();
          ctx.globalAlpha = 0.4;
          drawPrint(ctx, [1, 2, 0, 1][Math.floor(printB * 4)], 0.5, 0.5, light.deep, px, 1.25);
          ctx.restore();
        }
        // Running stitches just inside the block
        if (!tiny) {
          ctx.save();
          ctx.setLineDash([Math.max(0.045, 3.6 * hair), Math.max(0.04, 3.4 * hair)]);
          ctx.lineCap = 'butt';
          ctx.strokeStyle = contrastingColor(light.mid, [strong.deep, ink, pale], 1.6);
          ctx.lineWidth = Math.max(0.012 + 0.01 * quilting, 1.1 * hair);
          ctx.beginPath();
          if (kind === 0 || kind === 2) {
            for (const s of [-1, 1]) {
              ctx.moveTo(-0.5, s * -0.5);
              ctx.lineTo(0.5, s * 0.5);
            }
            if (quilting > 0.5) ctx.rect(-0.25, -0.25, 0.5, 0.5);
          } else {
            ctx.rect(-0.4, -0.4, 0.8, 0.8);
            if (quilting > 0.5 && kind !== 5 && kind !== 6) ctx.rect(-0.2, -0.2, 0.4, 0.4);
          }
          ctx.stroke();
          ctx.restore();
        }
        ctx.restore();
      }
      ctx.restore();

      stroke(ctx, lerpColor(ink, bg, 0.12), Math.max(wide * 0.7, hair), block);
      if (tiny) return;

      // Padding: the block sinks towards its seams
      ctx.save();
      ctx.beginPath();
      block();
      ctx.clip();
      for (const [reach, alpha] of fine ? [[0.17, 0.07], [0.1, 0.09], [0.045, 0.14]] : [[0.13, 0.14]]) {
        ctx.globalAlpha = alpha;
        stroke(ctx, ink, reach, block);
      }
      ctx.globalAlpha = 0.3;
      ctx.translate(0.03, 0.035);
      stroke(ctx, pale, 0.018, block);
      ctx.restore();
    };

    const [firstI, lastI] = [Math.floor((-halfX + shiftX) / 4) - 1, Math.ceil((halfX + shiftX) / 4)];
    const [firstJ, lastJ] = [Math.floor((-halfY + shiftY) / 4) - 1, Math.ceil((halfY + shiftY) / 4)];
    for (let j = firstJ; j <= lastJ; j++) {
      for (let i = firstI; i <= lastI; i++) {
        const own = places(3, i, j);
        const plan = pick(PLANS, own());
        const [flipX, flipY] = [own() < 0.5, own() < 0.5];
        for (const [x, y, w, h] of plan) drawBlock(i * 4 + (flipX ? 4 - x - w : x), j * 4 + (flipY ? 4 - y - h : y), w, h);
      }
    }
    ctx.restore();
  },
};
