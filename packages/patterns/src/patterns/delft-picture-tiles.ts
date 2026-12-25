import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHsl,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, hasWarmth, nearestHue, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'sceneMix', label: 'Different Scenes', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'wear', label: 'Cracks and Chips', min: 0.15, max: 1, step: 0.05, defaultValue: 0.45 },
  granularityParam({ min: 0.7 }),
];

type Ctx = CanvasRenderingContext2D;
type Coords = readonly number[];
const TAU = Math.PI * 2;

/** Three strengths of the one ink: a loaded brush, a thinned one and a pale wash */
type Tone = 0 | 1 | 2 | 3;
const FULL: Tone = 0;
const HALF: Tone = 1;
const PALE: Tone = 2;
const GLAZE: Tone = 3;

/** Paints in a square from -1 to 1. `own` makes every tile a little different, as if done by hand. */
class Brush {
  constructor(
    readonly ctx: Ctx,
    readonly tones: readonly string[],
    /** Pixels of one drawing unit */
    readonly scale: number,
    readonly own: Rand,
  ) {}

  private loose(coords: Coords, amount = 0.012): number[] {
    return coords.map((value) => value + (this.own() - 0.5) * amount);
  }

  /** Whether marks of this width still show */
  shows(size: number) {
    return size * this.scale > 0.55;
  }

  /** A stroke that starts loaded and runs out: `coords` are x, y pairs on its way. */
  line(tone: Tone, wide: number, coords: Coords) {
    const { ctx, scale } = this;
    // On tiles of a few pixels only the strongest strokes stay.
    if (scale < 14 && tone !== FULL) return;
    const at = this.loose(coords);
    const count = at.length / 2;
    const width = Math.max(wide, 0.9 / scale);
    ctx.fillStyle = this.tones[tone];
    const steps = scale > 60 ? 6 : scale > 24 ? 4 : 2;
    const points: number[] = [];
    const get = (i: number, axis: number) => at[Math.max(0, Math.min(count - 1, i)) * 2 + axis];
    for (let i = 0; i < count - 1; i++) {
      for (let k = 0; k < steps; k++) {
        const t = k / steps;
        for (const axis of [0, 1]) {
          const [a, b, c, d] = [get(i - 1, axis), get(i, axis), get(i + 1, axis), get(i + 2, axis)];
          points.push(b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a))));
        }
      }
    }
    points.push(get(count - 1, 0), get(count - 1, 1));
    const n = points.length / 2;
    const swell = 0.8 + this.own() * 0.4;
    const left: number[] = [];
    const right: number[] = [];
    for (let i = 0; i < n; i++) {
      const [px, py] = [points[Math.max(0, i - 1) * 2], points[Math.max(0, i - 1) * 2 + 1]];
      const [qx, qy] = [points[Math.min(n - 1, i + 1) * 2], points[Math.min(n - 1, i + 1) * 2 + 1]];
      const length = Math.hypot(qx - px, qy - py) || 1;
      const t = i / (n - 1);
      const half = (width / 2) * swell * Math.min(1, 0.55 + t * 4) * (1 - 0.6 * t * t);
      const [nx, ny] = [(-(qy - py) / length) * half, ((qx - px) / length) * half];
      left.push(points[i * 2] + nx, points[i * 2 + 1] + ny);
      right.push(points[i * 2] - nx, points[i * 2 + 1] - ny);
    }
    ctx.beginPath();
    ctx.moveTo(left[0], left[1]);
    for (let i = 1; i < n; i++) ctx.lineTo(left[i * 2], left[i * 2 + 1]);
    for (let i = n - 1; i >= 0; i--) ctx.lineTo(right[i * 2], right[i * 2 + 1]);
    ctx.closePath();
    ctx.fill();
  }

  /** Several strokes of one kind */
  lines(tone: Tone, wide: number, ...all: Coords[]) {
    for (const coords of all) this.line(tone, wide, coords);
  }

  private trace(at: Coords) {
    const { ctx } = this;
    const n = at.length / 2;
    const mid = (i: number, axis: number) => (at[(i % n) * 2 + axis] + at[((i + 1) % n) * 2 + axis]) / 2;
    ctx.beginPath();
    ctx.moveTo(mid(n - 1, 0), mid(n - 1, 1));
    for (let i = 0; i < n; i++) ctx.quadraticCurveTo(at[i * 2], at[i * 2 + 1], mid(i, 0), mid(i, 1));
    ctx.closePath();
  }

  /** Soft closed patch of ink around the given points */
  patch(tone: Tone, coords: Coords) {
    this.trace(this.loose(coords));
    this.ctx.fillStyle = this.tones[tone];
    this.ctx.fill();
  }

  /** Closed patch with straight sides */
  slab(tone: Tone, coords: Coords) {
    const { ctx } = this;
    const at = this.loose(coords);
    ctx.fillStyle = this.tones[tone];
    ctx.beginPath();
    for (let i = 0; i < at.length; i += 2) ctx.lineTo(at[i], at[i + 1]);
    ctx.closePath();
    ctx.fill();
  }

  /** Straight-sided patch with a brushed outline */
  box(tone: Tone, coords: Coords, wide = 0.03) {
    this.slab(tone, coords);
    for (let i = 0; i < coords.length; i += 2) {
      const j = (i + 2) % coords.length;
      this.line(FULL, wide, [coords[i], coords[i + 1], coords[j], coords[j + 1]]);
    }
  }

  /** Soft patch with an outline */
  form(tone: Tone, coords: Coords, wide = 0.034) {
    const { ctx, scale } = this;
    this.trace(this.loose(coords));
    ctx.fillStyle = this.tones[tone];
    ctx.fill();
    ctx.strokeStyle = this.tones[FULL];
    ctx.lineWidth = Math.max(wide, 0.9 / scale);
    ctx.stroke();
  }

  dot(tone: Tone, x: number, y: number, r: number) {
    const { ctx, scale } = this;
    ctx.fillStyle = this.tones[tone];
    ctx.beginPath();
    ctx.arc(x, y, Math.max(r, 0.5 / scale), 0, TAU);
    ctx.fill();
  }

  /** Sponged tree top or bush */
  foliage(x: number, y: number, r: number) {
    for (let i = 0; i < 9; i++) {
      const [turn, far] = [(i / 9) * TAU + this.own() * 0.6, i === 0 ? 0 : 0.35 + this.own() * 0.65];
      this.dot(i % 3 === 0 ? FULL : HALF, x + Math.cos(turn) * r * far, y + Math.sin(turn) * r * far * 0.8, r * (0.3 + this.own() * 0.22));
    }
  }
}

// ── Scenes, all standing on a ground line near y = 0.5 ──────────────────────

type Scene = (b: Brush) => void;

const meadow = (b: Brush) => {
  b.patch(PALE, [-0.68, 0.5, -0.4, 0.42, 0, 0.45, 0.42, 0.41, 0.68, 0.5, 0.42, 0.6, 0, 0.62, -0.4, 0.61]);
  b.lines(FULL, 0.03, [-0.66, 0.5, -0.3, 0.47, 0.05, 0.5], [0.12, 0.49, 0.4, 0.46, 0.66, 0.51]);
  b.lines(HALF, 0.03, [-0.4, 0.58, -0.1, 0.55, 0.14, 0.58], [0.24, 0.57, 0.38, 0.55, 0.5, 0.57]);
};
const tuft = (b: Brush, x: number, y: number) =>
  b.lines(FULL, 0.024, [x, y, x - 0.03, y - 0.05, x - 0.07, y - 0.08], [x, y, x + 0.005, y - 0.11], [x, y, x + 0.04, y - 0.05, x + 0.08, y - 0.07]);

const water = (b: Brush, y = 0.42) => {
  b.patch(PALE, [-0.7, y + 0.06, -0.3, y - 0.02, 0.3, y - 0.02, 0.7, y + 0.06, 0.4, y + 0.2, -0.4, y + 0.2]);
  b.lines(FULL, 0.028, [-0.68, y + 0.04, -0.56, y, -0.46, y + 0.04, -0.34, y], [0.32, y + 0.02, 0.46, y + 0.05, 0.56, y, 0.68, y + 0.04]);
  b.lines(HALF, 0.034, [-0.46, y + 0.12, -0.26, y + 0.08, -0.06, y + 0.12, 0.12, y + 0.08], [0.1, y + 0.17, 0.26, y + 0.13, 0.42, y + 0.16]);
};

const clouds = (b: Brush, x: number, y: number) =>
  b.lines(HALF, 0.03, [x, y, x + 0.07, y - 0.06, x + 0.15, y - 0.03, x + 0.24, y - 0.06, x + 0.3, y], [x + 0.06, y + 0.06, x + 0.2, y + 0.05]);

const gulls = (b: Brush, x: number, y: number) =>
  b.lines(FULL, 0.022, [x - 0.07, y - 0.03, x - 0.03, y - 0.05, x, y, x + 0.04, y - 0.05, x + 0.08, y - 0.02]);

const windmill: Scene = (b) => {
  clouds(b, 0.32, -0.42);
  meadow(b);
  b.foliage(-0.46, 0.36, 0.11);
  b.box(GLAZE, [0.3, 0.46, 0.3, 0.32, 0.42, 0.22, 0.54, 0.32, 0.54, 0.46], 0.026);
  b.slab(HALF, [0.27, 0.33, 0.42, 0.2, 0.57, 0.33]);
  b.box(GLAZE, [-0.2, 0.48, -0.11, -0.12, 0.11, -0.12, 0.2, 0.48], 0.036);
  b.slab(HALF, [0.02, 0.47, 0.02, -0.11, 0.1, -0.11, 0.19, 0.47]);
  b.patch(FULL, [-0.15, -0.1, -0.13, -0.27, 0, -0.35, 0.13, -0.27, 0.15, -0.1, 0, -0.12]);
  b.slab(FULL, [-0.05, 0.48, -0.05, 0.36, 0.03, 0.36, 0.03, 0.48]);
  b.lines(FULL, 0.034, [-0.27, 0.2, 0, 0.21, 0.27, 0.2]);
  b.lines(FULL, 0.022, [-0.22, 0.2, -0.17, 0.3], [0.22, 0.2, 0.17, 0.3], [-0.26, 0.13, 0.26, 0.13]);
  const turn = 0.3 + b.own() * 0.9;
  const { ctx } = b;
  for (let i = 0; i < 4; i++) {
    ctx.save();
    ctx.translate(0, -0.2);
    ctx.rotate(turn + (i * TAU) / 4);
    b.slab(PALE, [0.13, 0.015, 0.54, 0.015, 0.54, 0.13, 0.13, 0.13]);
    b.line(FULL, 0.04, [0, 0, 0.3, 0.004, 0.57, 0]);
    b.line(FULL, 0.022, [0.13, 0.13, 0.54, 0.13]);
    for (let k = 0; k < 5; k++) b.line(FULL, 0.02, [0.13 + k * 0.1025, 0, 0.13 + k * 0.1025, 0.13]);
    ctx.restore();
  }
  b.dot(FULL, 0, -0.2, 0.045);
};

const ship: Scene = (b) => {
  water(b, 0.36);
  gulls(b, 0.5, -0.34);
  gulls(b, -0.52, -0.2);
  b.lines(FULL, 0.034, [-0.2, 0.2, -0.2, -0.5], [0.1, 0.2, 0.1, -0.62], [0.32, 0.16, 0.33, -0.3]);
  b.line(FULL, 0.03, [-0.4, 0.14, -0.62, -0.02]);
  const sail = (x: number, y: number, w: number, h: number) => {
    b.form(GLAZE, [x - w, y, x - w * 0.4, y + 0.01, x + w * 0.5, y + 0.01, x + w, y, x + w * 1.24, y + h * 0.5, x + w * 1.1, y + h, x + w * 0.2, y + h * 0.88, x - w * 0.86, y + h, x - w * 0.66, y + h * 0.5], 0.03);
    b.patch(HALF, [x + w * 0.4, y + h * 0.08, x + w * 0.95, y + h * 0.05, x + w * 1.14, y + h * 0.5, x + w, y + h * 0.88, x + w * 0.5, y + h * 0.8, x + w * 0.72, y + h * 0.45]);
  };
  sail(-0.2, -0.4, 0.11, 0.2);
  sail(-0.2, -0.18, 0.15, 0.25);
  sail(0.1, -0.5, 0.12, 0.22);
  sail(0.1, -0.25, 0.17, 0.32);
  sail(0.33, -0.18, 0.09, 0.22);
  b.slab(HALF, [-0.4, 0.05, -0.62, -0.02, -0.38, 0.14]);
  for (const [x, y] of [[-0.2, -0.5], [0.1, -0.62], [0.33, -0.3]]) b.patch(FULL, [x, y, x - 0.08, y - 0.03, x - 0.18, y + 0.01, x - 0.08, y + 0.05, x, y + 0.05]);
  b.form(FULL, [-0.5, 0.12, -0.3, 0.2, 0.1, 0.21, 0.34, 0.14, 0.38, 0.02, 0.54, 0.0, 0.5, 0.2, 0.42, 0.38, 0.1, 0.42, -0.3, 0.4, -0.42, 0.28]);
  b.lines(GLAZE, 0.022, [-0.38, 0.24, 0, 0.3, 0.46, 0.2]);
  for (let i = 0; i < 5; i++) b.dot(GLAZE, -0.22 + i * 0.13, 0.34 - Math.abs(i - 2) * 0.004, 0.02);
  b.lines(FULL, 0.03, [-0.56, 0.4, -0.4, 0.44, -0.26, 0.39, -0.1, 0.44, 0.06, 0.4, 0.24, 0.44, 0.4, 0.39, 0.54, 0.43]);
};

const skater: Scene = (b) => {
  b.patch(PALE, [-0.68, 0.48, -0.2, 0.42, 0.3, 0.43, 0.68, 0.5, 0.3, 0.61, -0.3, 0.61]);
  b.lines(HALF, 0.026, [-0.6, 0.52, -0.2, 0.55, 0.1, 0.53], [0.02, 0.6, 0.3, 0.57, 0.5, 0.58]);
  // Far bank with a small church
  b.lines(HALF, 0.03, [-0.66, 0.24, -0.44, 0.22, -0.3, 0.24], [0.36, 0.25, 0.5, 0.23, 0.66, 0.25]);
  b.slab(HALF, [-0.6, 0.23, -0.6, 0.12, -0.54, 0.02, -0.48, 0.12, -0.48, 0.23]);
  b.slab(HALF, [-0.48, 0.23, -0.48, 0.15, -0.34, 0.15, -0.34, 0.23]);
  b.foliage(0.52, 0.16, 0.08);
  // Back leg, then the leg that glides
  b.line(FULL, 0.085, [0.05, 0.16, 0.22, 0.28, 0.42, 0.26]);
  b.line(FULL, 0.09, [-0.02, 0.16, -0.1, 0.34, -0.06, 0.48]);
  b.lines(FULL, 0.03, [-0.22, 0.5, -0.17, 0.53, 0.06, 0.52], [0.36, 0.18, 0.46, 0.28, 0.5, 0.38]);
  // Coat with flying tails
  b.form(HALF, [-0.16, -0.22, 0.02, -0.26, 0.12, -0.12, 0.16, 0.06, 0.34, 0.12, 0.16, 0.24, -0.02, 0.2, -0.13, 0.18, -0.14, 0]);
  b.line(FULL, 0.026, [-0.09, -0.18, -0.08, 0, -0.04, 0.18]);
  // Arms: one ahead, one behind
  b.line(FULL, 0.075, [-0.08, -0.17, -0.26, -0.06, -0.4, -0.14]);
  b.line(FULL, 0.075, [0.06, -0.16, 0.2, -0.06, 0.36, -0.12]);
  // Scarf
  b.line(FULL, 0.07, [-0.12, -0.25, 0.06, -0.25, 0.24, -0.34, 0.4, -0.3]);
  // Head and broad hat
  b.form(GLAZE, [-0.17, -0.44, -0.04, -0.46, 0.01, -0.36, -0.03, -0.27, -0.13, -0.26, -0.19, -0.3, -0.25, -0.34, -0.19, -0.38], 0.026);
  b.patch(HALF, [0.03, -0.45, 0.05, -0.32, -0.02, -0.26, -0.05, -0.36, -0.04, -0.45]);
  b.patch(FULL, [-0.3, -0.42, -0.08, -0.47, 0.12, -0.4, 0.06, -0.46, 0.04, -0.62, -0.1, -0.66, -0.18, -0.6, -0.16, -0.47]);
  b.dot(FULL, -0.135, -0.365, 0.013);
};

const bird: Scene = (b) => {
  b.line(FULL, 0.05, [-0.62, 0.42, -0.3, 0.3, 0.1, 0.32, 0.38, 0.22, 0.62, 0.26]);
  b.lines(FULL, 0.03, [-0.3, 0.3, -0.36, 0.16, -0.48, 0.1], [0.32, 0.24, 0.42, 0.1, 0.5, 0.04], [-0.06, 0.31, 0.04, 0.44, 0.02, 0.56]);
  const leaf = (x: number, y: number, dx: number, dy: number, tone: Tone) => {
    b.patch(tone, [x, y, x + dx * 0.5 - dy * 0.35, y + dy * 0.5 + dx * 0.35, x + dx, y + dy, x + dx * 0.5 + dy * 0.35, y + dy * 0.5 - dx * 0.35]);
  };
  for (const [x, y, dx, dy] of [
    [-0.48, 0.1, -0.12, -0.1],
    [-0.4, 0.13, 0.03, -0.17],
    [0.5, 0.04, 0.12, -0.1],
    [0.44, 0.1, -0.04, -0.16],
    [0.02, 0.56, -0.13, 0.04],
    [0.03, 0.5, 0.15, 0.05],
    [-0.5, 0.37, -0.05, 0.16],
    [0.48, 0.24, 0.1, 0.13],
  ]) leaf(x, y, dx, dy, b.own() < 0.5 ? FULL : HALF);
  // Long tail, body, wing and head
  b.lines(FULL, 0.06, [0.12, 0.12, 0.36, 0.3, 0.56, 0.56], [0.1, 0.16, 0.28, 0.36, 0.42, 0.6]);
  b.line(HALF, 0.06, [0.12, 0.14, 0.32, 0.33, 0.5, 0.6]);
  b.form(PALE, [-0.38, -0.3, -0.24, -0.42, -0.08, -0.34, 0.04, -0.16, 0.2, 0.04, 0.2, 0.18, 0.02, 0.24, -0.16, 0.16, -0.27, -0.02, -0.29, -0.16, -0.38, -0.2], 0.036);
  b.patch(FULL, [-0.1, -0.2, 0.04, -0.16, 0.2, 0.02, 0.34, 0.24, 0.14, 0.18, -0.06, 0.06, -0.14, -0.08]);
  b.lines(GLAZE, 0.022, [-0.04, -0.1, 0.08, 0.0, 0.2, 0.13], [-0.06, -0.02, 0.04, 0.08, 0.15, 0.15]);
  b.patch(HALF, [-0.36, -0.32, -0.24, -0.41, -0.12, -0.34, -0.2, -0.3]);
  b.slab(FULL, [-0.36, -0.3, -0.52, -0.25, -0.36, -0.21]);
  b.dot(FULL, -0.27, -0.28, 0.026);
  b.lines(FULL, 0.024, [-0.24, 0.02, -0.18, 0.06], [-0.22, -0.08, -0.16, -0.03], [-0.16, 0.1, -0.1, 0.13]);
  b.lines(FULL, 0.028, [-0.06, 0.2, -0.08, 0.33], [0.04, 0.22, 0.05, 0.33]);
};

const flowerHead = (b: Brush, kind: number, x: number, y: number, r: number) => {
  if (kind === 0) {
    // Tulip
    b.form(PALE, [x - r * 0.8, y - r * 0.9, x - r * 0.2, y - r * 0.2, x, y - r * 1.2, x + r * 0.2, y - r * 0.2, x + r * 0.8, y - r * 0.9, x + r * 0.9, y + r * 0.5, x, y + r * 1.1, x - r * 0.9, y + r * 0.5], 0.026);
    b.patch(FULL, [x + r * 0.2, y - r * 0.3, x + r * 0.75, y - r * 0.8, x + r * 0.8, y + r * 0.4, x + r * 0.1, y + r * 0.9]);
  } else if (kind === 1) {
    // Daisy
    for (let i = 0; i < 8; i++) {
      const [c, s] = [Math.cos((i / 8) * TAU), Math.sin((i / 8) * TAU)];
      b.line(i % 2 ? FULL : HALF, r * 0.55, [x + c * r * 0.35, y + s * r * 0.35, x + c * r * 0.8, y + s * r * 0.8, x + c * r * 1.15, y + s * r * 1.15]);
    }
    b.dot(GLAZE, x, y, r * 0.42);
    b.dot(FULL, x, y, r * 0.24);
  } else {
    // Rose
    b.dot(HALF, x, y, r * 1.05);
    b.lines(FULL, 0.034, [x - r, y, x - r * 0.5, y + r * 0.9, x + r * 0.5, y + r * 0.9, x + r, y], [x - r * 0.5, y, x, y - r * 0.6, x + r * 0.5, y, x, y + r * 0.35], [x - r * 0.9, y - r * 0.3, x - r * 0.2, y - r * 1.05, x + r * 0.7, y - r * 0.7]);
  }
};

const vase: Scene = (b) => {
  b.lines(FULL, 0.034, [-0.46, 0.56, 0, 0.58, 0.46, 0.56]);
  b.line(HALF, 0.05, [-0.3, 0.61, 0.06, 0.62, 0.32, 0.6]);
  const stems: Coords[] = [[0, -0.52], [-0.28, -0.4], [0.28, -0.42], [-0.44, -0.12], [0.44, -0.14]];
  for (const [x, y] of stems) b.line(FULL, 0.028, [x * 0.12, 0.08, x * 0.5, (y + 0.1) * 0.5, x, y]);
  for (const side of [-1, 1]) {
    b.patch(FULL, [side * 0.04, 0.06, side * 0.24, -0.02, side * 0.36, 0.14, side * 0.24, 0.1]);
    b.patch(HALF, [side * 0.03, 0.02, side * 0.12, -0.2, side * 0.2, -0.24, side * 0.14, -0.06]);
  }
  const first = Math.floor(b.own() * 3);
  stems.forEach(([x, y], i) => flowerHead(b, (first + i) % 3, x, y, i === 0 ? 0.14 : 0.115));
  flowerHead(b, (first + 1) % 3, 0, -0.17, 0.12);
  b.form(GLAZE, [-0.13, 0.04, 0.13, 0.04, 0.09, 0.14, 0.27, 0.24, 0.24, 0.44, 0.13, 0.58, -0.13, 0.58, -0.24, 0.44, -0.27, 0.24, -0.09, 0.14], 0.036);
  b.patch(HALF, [0.08, 0.18, 0.24, 0.26, 0.21, 0.42, 0.11, 0.54, 0.05, 0.54, 0.13, 0.36]);
  b.lines(FULL, 0.03, [-0.21, 0.24, 0, 0.27, 0.21, 0.24], [-0.17, 0.48, 0, 0.51, 0.17, 0.48]);
  for (let i = -1; i <= 1; i++) b.dot(FULL, i * 0.11, 0.375 - Math.abs(i) * 0.012, 0.034);
};

const house: Scene = (b) => {
  clouds(b, -0.6, -0.36);
  meadow(b);
  b.line(FULL, 0.05, [0.44, 0.48, 0.43, 0.2, 0.46, 0.02]);
  b.foliage(0.45, -0.06, 0.2);
  b.foliage(-0.5, 0.4, 0.09);
  const x = -0.08;
  // Stepped gable
  const front: Coords = [x - 0.28, 0.5, x - 0.28, -0.16, x - 0.2, -0.16, x - 0.2, -0.3, x - 0.11, -0.3, x - 0.11, -0.44, x + 0.11, -0.44, x + 0.11, -0.3, x + 0.2, -0.3, x + 0.2, -0.16, x + 0.28, -0.16, x + 0.28, 0.5];
  b.box(PALE, front, 0.036);
  b.slab(FULL, [x - 0.06, 0.5, x - 0.06, 0.27, x + 0.06, 0.27, x + 0.06, 0.5]);
  for (const [wx, wy] of [[-0.18, 0.26], [0.18, 0.26], [-0.16, 0], [0.16, 0], [0, 0], [0, -0.28]]) {
    b.slab(HALF, [x + wx - 0.05, wy - 0.07, x + wx + 0.05, wy - 0.07, x + wx + 0.05, wy + 0.08, x + wx - 0.05, wy + 0.08]);
    b.lines(FULL, 0.02, [x + wx, wy - 0.07, x + wx, wy + 0.08], [x + wx - 0.05, wy, x + wx + 0.05, wy]);
  }
  b.lines(FULL, 0.028, [x - 0.29, 0.14, x, 0.13, x + 0.29, 0.14], [x - 0.22, -0.16, x + 0.22, -0.16]);
  b.slab(FULL, [x + 0.14, -0.3, x + 0.14, -0.5, x + 0.2, -0.5, x + 0.2, -0.24]);
  b.lines(HALF, 0.03, [x + 0.18, -0.54, x + 0.24, -0.6, x + 0.2, -0.66]);
};

const fish: Scene = (b) => {
  water(b, 0.4);
  b.form(PALE, [-0.5, -0.02, -0.34, -0.24, -0.06, -0.3, 0.2, -0.2, 0.38, -0.02, 0.6, -0.2, 0.56, 0.04, 0.62, 0.24, 0.36, 0.12, 0.12, 0.18, -0.12, 0.2, -0.36, 0.14], 0.038);
  b.patch(HALF, [-0.3, -0.22, -0.04, -0.28, 0.2, -0.18, 0.4, 0, 0.16, -0.04, -0.1, -0.1]);
  b.patch(FULL, [-0.22, -0.26, -0.06, -0.46, 0.14, -0.42, 0.18, -0.2, 0, -0.27]);
  b.patch(FULL, [-0.08, 0.17, 0.04, 0.34, 0.14, 0.3, 0.12, 0.17]);
  b.lines(FULL, 0.028, [-0.3, -0.2, -0.22, -0.04, -0.28, 0.13], [0.42, 0, 0.5, -0.06, 0.58, -0.13], [0.42, 0.04, 0.5, 0.08, 0.58, 0.16]);
  for (let col = 0; col < 5; col++) {
    for (let row = 0; row < 2; row++) {
      const [x, y] = [-0.12 + col * 0.1, -0.03 + row * 0.1 - (col > 3 ? 0.02 : 0)];
      b.line(FULL, 0.022, [x - 0.02, y - 0.05, x + 0.03, y, x - 0.02, y + 0.05]);
    }
  }
  b.dot(GLAZE, -0.38, -0.06, 0.045);
  b.dot(FULL, -0.38, -0.06, 0.026);
  b.lines(FULL, 0.026, [-0.5, 0.0, -0.44, 0.04, -0.4, 0.04]);
  b.lines(HALF, 0.032, [-0.2, 0.42, -0.28, 0.32, -0.26, 0.26], [0.26, 0.42, 0.34, 0.32, 0.32, 0.26]);
  for (const [x, y] of [[-0.56, -0.22], [-0.62, -0.36], [-0.52, -0.42]]) b.dot(HALF, x, y, 0.026);
};

const tulip: Scene = (b) => {
  b.lines(FULL, 0.03, [-0.42, 0.6, -0.1, 0.57, 0.16, 0.6, 0.42, 0.57]);
  b.patch(HALF, [-0.2, 0.6, 0, 0.5, 0.2, 0.6, 0, 0.64]);
  b.line(FULL, 0.05, [0.02, 0.56, -0.02, 0.3, 0.02, -0.02]);
  for (const side of [-1, 1]) {
    b.form(HALF, [side * 0.02, 0.52, side * 0.14, 0.3, side * 0.36, 0.02, side * 0.5, -0.1, side * 0.42, 0.16, side * 0.26, 0.42, side * 0.08, 0.56], 0.032);
    b.line(GLAZE, 0.022, [side * 0.08, 0.46, side * 0.24, 0.26, side * 0.4, 0.02]);
  }
  b.form(PALE, [-0.26, -0.5, -0.08, -0.42, 0, -0.66, 0.08, -0.42, 0.26, -0.5, 0.29, -0.2, 0.16, 0.0, 0, 0.05, -0.16, 0.0, -0.29, -0.2], 0.038);
  b.patch(FULL, [0.1, -0.36, 0.25, -0.47, 0.27, -0.2, 0.14, -0.02, 0.04, 0.02, 0.12, -0.16]);
  b.form(GLAZE, [0, -0.62, 0.1, -0.36, 0.1, -0.1, 0, 0.03, -0.1, -0.1, -0.1, -0.36], 0.028);
  b.lines(FULL, 0.024, [0, -0.02, 0.01, -0.2, 0, -0.42], [-0.05, -0.08, -0.05, -0.28], [-0.2, -0.1, -0.21, -0.26, -0.19, -0.38], [-0.15, -0.06, -0.15, -0.24]);
  gulls(b, -0.48, -0.36);
  b.lines(HALF, 0.032, [0.44, -0.36, 0.48, -0.42, 0.54, -0.42], [0.46, -0.36, 0.56, -0.34]);
};

const cow: Scene = (b) => {
  clouds(b, 0.2, -0.44);
  meadow(b);
  for (const [x, lean] of [[-0.2, -0.02], [-0.1, 0.02], [0.24, -0.02], [0.34, 0.02]]) b.line(FULL, 0.06, [x, 0.16, x + lean, 0.34, x + lean, 0.5]);
  b.line(FULL, 0.03, [0.42, -0.14, 0.52, -0.02, 0.5, 0.2]);
  b.patch(FULL, [0.47, 0.18, 0.54, 0.18, 0.52, 0.32, 0.47, 0.28]);
  b.form(GLAZE, [-0.28, -0.18, -0.08, -0.16, 0.16, -0.17, 0.42, -0.2, 0.46, 0.02, 0.4, 0.22, 0.2, 0.2, 0, 0.26, -0.22, 0.2, -0.32, 0], 0.036);
  b.patch(FULL, [-0.14, -0.17, 0.06, -0.17, 0.08, 0, -0.06, 0.08, -0.17, -0.02]);
  b.patch(FULL, [0.2, -0.18, 0.4, -0.2, 0.44, 0.02, 0.34, 0.12, 0.24, 0.02]);
  b.patch(HALF, [-0.2, 0.12, 0, 0.16, 0.12, 0.13, 0.02, 0.24, -0.16, 0.2]);
  b.form(GLAZE, [-0.56, -0.12, -0.5, -0.3, -0.36, -0.34, -0.2, -0.24, -0.24, 0, -0.38, -0.02, -0.52, 0.04, -0.62, 0.0], 0.034);
  b.patch(FULL, [-0.36, -0.33, -0.2, -0.24, -0.24, -0.1, -0.36, -0.14]);
  b.lines(FULL, 0.034, [-0.44, -0.32, -0.54, -0.4, -0.52, -0.5], [-0.34, -0.33, -0.28, -0.42, -0.32, -0.5]);
  b.patch(HALF, [-0.24, -0.28, -0.1, -0.32, -0.12, -0.24, -0.22, -0.2]);
  b.dot(FULL, -0.45, -0.18, 0.024);
  b.lines(FULL, 0.024, [-0.6, -0.02, -0.55, -0.03]);
  tuft(b, -0.5, 0.5);
  tuft(b, 0.14, 0.53);
};

const swan: Scene = (b) => {
  water(b, 0.36);
  for (const [x, h] of [[0.52, 0.5], [0.58, 0.36], [0.46, 0.34]]) {
    b.line(FULL, 0.026, [x, 0.42, x + 0.01, 0.42 - h * 0.6, x + 0.04, 0.42 - h]);
    b.line(FULL, 0.06, [x + 0.035, 0.45 - h, x + 0.045, 0.34 - h]);
  }
  b.form(GLAZE, [-0.3, 0.3, -0.34, 0.12, -0.22, 0.02, 0.0, 0.06, 0.2, -0.04, 0.42, -0.16, 0.38, 0.1, 0.26, 0.32, 0, 0.4], 0.036);
  b.patch(HALF, [-0.16, 0.16, 0.02, 0.1, 0.22, 0.0, 0.36, -0.08, 0.32, 0.12, 0.16, 0.26, -0.06, 0.28]);
  b.lines(FULL, 0.026, [-0.12, 0.14, 0.06, 0.16, 0.24, 0.04, 0.38, -0.08], [-0.08, 0.22, 0.08, 0.23, 0.24, 0.13, 0.35, 0.04], [0, 0.3, 0.12, 0.3, 0.26, 0.2]);
  // Neck as a pale stroke inside a dark one
  const neck: Coords = [-0.24, 0.16, -0.4, 0.0, -0.32, -0.2, -0.24, -0.38, -0.34, -0.5, -0.46, -0.42];
  const { ctx } = b;
  for (const [tone, wide] of [[FULL, 0.15], [GLAZE, 0.08]] as const) {
    ctx.strokeStyle = b.tones[tone];
    ctx.lineWidth = wide;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(neck[0], neck[1]);
    ctx.bezierCurveTo(-0.52, -0.08, -0.14, -0.24, -0.26, -0.44);
    ctx.quadraticCurveTo(-0.32, -0.54, -0.42, -0.44);
    ctx.stroke();
  }
  b.slab(FULL, [-0.47, -0.45, -0.6, -0.34, -0.42, -0.37]);
  b.dot(FULL, -0.4, -0.44, 0.022);
  b.lines(FULL, 0.03, [-0.44, 0.4, -0.2, 0.44, 0.04, 0.41, 0.3, 0.44]);
  clouds(b, 0.0, -0.42);
};

const angler: Scene = (b) => {
  water(b, 0.36);
  b.foliage(0.54, 0.14, 0.11);
  b.line(FULL, 0.03, [0.54, 0.34, 0.54, 0.2]);
  b.lines(FULL, 0.026, [-0.02, 0.02, -0.3, -0.26, -0.56, -0.42]);
  b.line(HALF, 0.018, [-0.56, -0.42, -0.58, 0, -0.56, 0.36]);
  b.form(HALF, [-0.04, -0.12, 0.1, -0.16, 0.22, -0.06, 0.26, 0.2, 0.0, 0.22, -0.04, 0.06], 0.034);
  b.line(FULL, 0.07, [0.1, -0.06, 0.06, 0.08, -0.12, 0.04]);
  b.form(GLAZE, [-0.03, -0.3, 0.12, -0.32, 0.16, -0.2, 0.06, -0.13, -0.03, -0.16, -0.08, -0.21, -0.03, -0.25], 0.026);
  b.patch(HALF, [0.09, -0.31, 0.17, -0.28, 0.17, -0.16, 0.08, -0.12, 0.09, -0.22]);
  b.dot(FULL, 0.015, -0.225, 0.013);
  b.patch(FULL, [-0.16, -0.27, 0.05, -0.32, 0.28, -0.26, 0.18, -0.31, 0.14, -0.46, 0, -0.46, -0.03, -0.32]);
  b.form(FULL, [-0.46, 0.14, -0.2, 0.22, 0.2, 0.22, 0.48, 0.12, 0.4, 0.34, 0.2, 0.4, -0.2, 0.4, -0.38, 0.34]);
  b.line(GLAZE, 0.022, [-0.36, 0.25, 0, 0.3, 0.38, 0.23]);
  b.lines(FULL, 0.028, [-0.5, 0.4, -0.3, 0.44, -0.1, 0.41, 0.1, 0.45, 0.34, 0.41, 0.5, 0.44]);
  gulls(b, 0.42, -0.4);
};

const kite: Scene = (b) => {
  meadow(b);
  tuft(b, 0.42, 0.5);
  b.line(HALF, 0.02, [-0.12, 0, 0.06, -0.12, 0.28, -0.36]);
  b.box(PALE, [0.22, -0.3, 0.26, -0.6, 0.52, -0.62, 0.5, -0.38], 0.034);
  b.slab(FULL, [0.26, -0.6, 0.52, -0.62, 0.37, -0.48]);
  b.slab(FULL, [0.22, -0.3, 0.5, -0.38, 0.37, -0.48]);
  b.line(FULL, 0.024, [0.22, -0.3, 0.3, -0.16, 0.24, -0.06, 0.34, 0.06, 0.3, 0.18]);
  for (const [x, y] of [[0.28, -0.18], [0.27, -0.04], [0.33, 0.08]]) b.slab(FULL, [x - 0.06, y - 0.03, x + 0.06, y + 0.03, x + 0.06, y - 0.03, x - 0.06, y + 0.03]);
  // Running child
  b.line(FULL, 0.07, [-0.3, 0.2, -0.42, 0.32, -0.56, 0.3]);
  b.line(FULL, 0.07, [-0.24, 0.2, -0.14, 0.34, -0.18, 0.5]);
  b.line(FULL, 0.04, [-0.2, 0.5, -0.08, 0.5]);
  b.form(HALF, [-0.36, -0.08, -0.22, -0.1, -0.16, 0.06, -0.12, 0.24, -0.38, 0.27, -0.42, 0.1], 0.034);
  b.line(FULL, 0.06, [-0.26, -0.02, -0.18, 0.05, -0.08, -0.02]);
  b.line(FULL, 0.06, [-0.32, 0, -0.46, 0.06, -0.54, 0.0]);
  b.form(GLAZE, [-0.36, -0.28, -0.24, -0.32, -0.17, -0.24, -0.12, -0.19, -0.18, -0.14, -0.22, -0.1, -0.33, -0.1, -0.39, -0.18], 0.026);
  b.dot(FULL, -0.205, -0.215, 0.013);
  b.patch(FULL, [-0.44, -0.24, -0.4, -0.38, -0.24, -0.4, -0.12, -0.28, -0.26, -0.29, -0.34, -0.22]);
  clouds(b, -0.6, -0.42);
};

/** The first two are always there, so the smallest mix still reads as picture tiles. */
const SCENES: readonly Scene[] = [windmill, ship, tulip, bird, house, fish, vase, skater, swan, cow, angler, kite];

// ── Corners: a quarter of an ornament that four tiles complete ──────────────

/** Drawn from the corner at 0,0 into the tile. Everything is mirrored along the diagonal. */
const mirrored = (b: Brush, tone: Tone, wide: number, coords: Coords) => {
  b.line(tone, wide, coords);
  b.line(tone, wide, coords.map((_, i) => coords[i % 2 ? i - 1 : i + 1]));
};
const CORNERS: readonly ((b: Brush) => void)[] = [
  // Ox head: two horns that curl out of a rounded stem
  (b) => {
    b.patch(FULL, [0.02, 0.02, 0.15, 0.03, 0.2, 0.2, 0.03, 0.15]);
    b.patch(FULL, [0.15, 0.15, 0.28, 0.22, 0.31, 0.31, 0.22, 0.28]);
    mirrored(b, FULL, 0.06, [0.17, 0.12, 0.32, 0.12, 0.38, 0.05]);
    mirrored(b, HALF, 0.045, [0.05, 0.06, 0.2, 0.04, 0.27, 0.04]);
    b.dot(FULL, 0.4, 0.12, 0.028);
    b.dot(FULL, 0.12, 0.4, 0.028);
  },
  // Quarter of a flower
  (b) => {
    for (const turn of [0, 0.25, 0.5]) {
      const [c, s] = [Math.cos(turn * Math.PI), Math.sin(turn * Math.PI)];
      const [px, py] = [-s, c];
      const petal = (r0: number, r1: number, w: number) => [c * r0, s * r0, c * (r0 + r1) * 0.5 + px * w, s * (r0 + r1) * 0.5 + py * w, c * r1 + px * w * 0.7, s * r1 + py * w * 0.7, c * r1 - px * w * 0.7, s * r1 - py * w * 0.7, c * (r0 + r1) * 0.5 - px * w, s * (r0 + r1) * 0.5 - py * w];
      b.patch(turn === 0.25 ? FULL : HALF, petal(0.07, 0.31, 0.11));
      b.line(turn === 0.25 ? GLAZE : FULL, 0.024, [c * 0.12, s * 0.12, c * 0.26, s * 0.26]);
    }
    b.patch(FULL, [0, 0, 0.11, 0, 0.09, 0.09, 0, 0.11]);
    mirrored(b, FULL, 0.026, [0.26, 0.12, 0.36, 0.15, 0.4, 0.1]);
  },
  // Spider's head: fine curls around a dot
  (b) => {
    b.patch(FULL, [0, 0, 0.13, 0.01, 0.12, 0.12, 0.01, 0.13]);
    b.line(FULL, 0.05, [0.08, 0.08, 0.2, 0.2, 0.34, 0.34]);
    b.dot(FULL, 0.34, 0.34, 0.05);
    mirrored(b, FULL, 0.036, [0.14, 0.12, 0.3, 0.17, 0.37, 0.1, 0.3, 0.05, 0.26, 0.1]);
    mirrored(b, HALF, 0.034, [0.2, 0.2, 0.32, 0.25, 0.42, 0.22]);
  },
  // Lily with a dark ground, reserved in white
  (b) => {
    b.slab(FULL, [0, 0, 0.46, 0, 0.4, 0.1, 0.28, 0.14, 0.24, 0.24, 0.14, 0.28, 0.1, 0.4, 0, 0.46]);
    b.patch(GLAZE, [0.04, 0.04, 0.12, 0.05, 0.19, 0.19, 0.05, 0.12]);
    mirrored(b, GLAZE, 0.04, [0.11, 0.06, 0.2, 0.08, 0.3, 0.04]);
    b.dot(FULL, 0.31, 0.31, 0.032);
  },
];

const FRAMES: readonly ((b: Brush) => void)[] = [
  () => undefined,
  // Double ring
  (b) => {
    const { ctx, scale } = b;
    ctx.strokeStyle = b.tones[FULL];
    for (const [r, wide] of [[0.86, 0.026], [0.79, 0.014]]) {
      if (wide < 0.02 && !b.shows(wide)) continue;
      ctx.lineWidth = Math.max(wide, 0.9 / scale);
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, TAU);
      ctx.stroke();
    }
  },
  // Bracketed frame with a point in the middle of each side
  (b) => {
    const { ctx, scale } = b;
    ctx.strokeStyle = b.tones[FULL];
    ctx.lineWidth = Math.max(0.026, 0.9 / scale);
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      const [c, s] = [Math.cos((i * TAU) / 4), Math.sin((i * TAU) / 4)];
      const to = (x: number, y: number): [number, number] => [x * c - y * s, x * s + y * c];
      if (i === 0) ctx.moveTo(...to(-0.6, -0.72));
      ctx.bezierCurveTo(...to(-0.3, -0.86), ...to(-0.12, -0.8), ...to(0, -0.93));
      ctx.bezierCurveTo(...to(0.12, -0.8), ...to(0.3, -0.86), ...to(0.6, -0.72));
      ctx.quadraticCurveTo(...to(0.6, -0.6), ...to(0.72, -0.6));
    }
    ctx.closePath();
    ctx.stroke();
  },
];

/** Corner kinds that fit beside each frame */
const LOOKS: readonly (readonly [frame: number, corner: number])[] = [
  [0, 0],
  [1, 1],
  [0, 2],
  [1, 3],
  [2, 0],
  [0, 1],
];

// scheme-mode: semantic — bg glaze, one blue (or the strongest colour) in several strengths for all brushwork
export const delftPictureTiles: PatternGenerator = {
  name: 'delft-picture-tiles',
  displayName: 'Delft Picture Tiles',
  description:
    'A wall of old Dutch tiles in blue and white, each with its own small brushed scene: windmill, ship, skater, bird, cow, tulip or flower vase, with corner ornaments and fine cracks in the glaze.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const sceneMix = getParam(options, paramDefs, 'sceneMix');
    const wear = getParam(options, paramDefs, 'wear');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const place = forkPlaces(rand);

    const strongest = fgColors.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const night = contrastRatio(bg, '#000000') < contrastRatio(bg, '#ffffff');
    const blues = fgColors.filter((color) => {
      const [r, g, b] = hexToRgb(color);
      const { h } = rgbToHsl(r, g, b);
      return contrastRatio(color, bg) >= 3 && Math.max(r, g, b) - Math.min(r, g, b) >= 48 && h > 175 && h < 265;
    });
    const side = (Math.min(width, height) / granularity / 3) * tileSize;
    const half = side / 2;
    // Thin strokes lose light on a dark wall, so small tiles take a brighter ink.
    const glow = 0.35 + 0.35 * Math.min(1, Math.max(0, (70 - half) / 40));
    const ink = blues.length > 0 ? lerpColor(nearestHue(blues, 218), strongest, night ? glow : 0.12) : strongest;
    const shade = night ? '#000000' : lerpColor(ink, '#000000', 0.35);
    const warm = fgColors.filter((color) => hasWarmth([color]));
    const clay = lerpColor(warm.length > 0 ? lerpColor(bg, nearestHue(warm, 18), 0.72) : lerpColor(bg, ink, 0.4), shade, 0.16);

    ctx.fillStyle = lerpColor(bg, shade, night ? 0.5 : 0.24);
    ctx.fillRect(0, 0, width, height);

    const [frame, corner] = LOOKS[Math.floor(whole() * LOOKS.length)];
    const order = [...SCENES.keys()];
    for (let i = order.length - 1; i > 2; i--) {
      const j = 2 + Math.floor(whole() * (i - 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const count = Math.round(2 + sceneMix * (SCENES.length - 2));
    // Neighbours take their scenes from different halves of the list, so no picture stands beside itself.
    // Along a row each half is dealt out like cards before a scene comes back.
    const parity = whole() < 0.5 ? 0 : 1;
    const deal = forkPlaces(whole);
    const dealHand = (list: number, row: number, hand: number, size: number) => {
      const own = deal(list, row, hand);
      const cards = Array.from({ length: size }, (_, i) => i);
      for (let i = size - 1; i > 0; i--) {
        const j = Math.floor(own() * (i + 1));
        [cards[i], cards[j]] = [cards[j], cards[i]];
      }
      return cards;
    };
    const dealt = new Map<string, number[]>();
    const sceneAt = (cx: number, cy: number) => {
      const list = (cx + cy + parity) & 1;
      const size = Math.ceil((count - list) / 2);
      const [turn, hand] = [Math.floor(cx / 2), Math.floor(Math.floor(cx / 2) / size)];
      const key = `${list},${cy},${hand}`;
      let cards = dealt.get(key);
      if (!cards) {
        cards = dealHand(list, cy, hand, size);
        const before = dealHand(list, cy, hand - 1, size)[size - 1];
        if (size > 2 && cards[0] === before) [cards[0], cards[1]] = [cards[1], cards[0]];
        dealt.set(key, cards);
      }
      return SCENES[order[list + 2 * cards[turn - hand * size]]];
    };

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const [nx, ny] = [Math.ceil(width / side / 2) + 1, Math.ceil(height / side / 2) + 1];
    for (let cy = -ny; cy <= ny; cy++) {
      for (let cx = -nx; cx <= nx; cx++) {
        const [x, y] = [width / 2 + cx * side, height / 2 + cy * side];
        if (x + half < 0 || x - half > width || y + half < 0 || y - half > height) continue;
        const own = place(cx, cy);
        const [flip, tone, tilt, dx, dy, plain, cracked, chipped] = Array.from({ length: 8 }, own);
        const glaze = night ? lerpColor(bg, ink, 0.03 + tone * 0.07) : lerpColor(bg, tone < 0.5 ? '#ffffff' : ink, Math.abs(tone - 0.5) * 0.13);
        const tones = [ink, lerpColor(glaze, ink, 0.52), lerpColor(glaze, ink, 0.2), glaze];

        ctx.save();
        ctx.translate(x + (dx - 0.5) * side * 0.012, y + (dy - 0.5) * side * 0.012);
        ctx.rotate((tilt - 0.5) * 0.018);
        ctx.scale(half, half);
        // The tile stands a little proud: a dark edge below, a light one above
        const edge = 0.978;
        const lift = 0.012 + tone * 0.014;
        ctx.fillStyle = lerpColor(glaze, shade, night ? 0.6 : 0.42);
        ctx.fillRect(-edge, -edge, edge * 2, edge * 2);
        ctx.fillStyle = lerpColor(glaze, '#ffffff', night ? 0.16 : 0.7);
        ctx.fillRect(-edge, -edge, edge * 2 - lift, edge * 2 - lift);
        ctx.fillStyle = glaze;
        ctx.fillRect(-edge + lift, -edge + lift, edge * 2 - lift * 2, edge * 2 - lift * 2);
        ctx.beginPath();
        ctx.rect(-edge, -edge, edge * 2, edge * 2);
        ctx.clip();

        const b = new Brush(ctx, tones, half, own);
        // On a wall of small tiles an empty one reads as a hole, not as a repair.
        const mended = half > 40 && plain < (wear - 0.5) * 0.07;
        if (!mended) {
          for (let i = 0; i < 4; i++) {
            ctx.save();
            ctx.rotate((i * TAU) / 4);
            ctx.translate(-edge, -edge);
            CORNERS[corner](b);
            ctx.restore();
          }
          FRAMES[frame](b);
          ctx.save();
          const fit = frame === 0 ? 1.12 : 1.02;
          ctx.scale(flip < 0.5 ? fit : -fit, fit);
          ctx.translate(0, frame === 0 ? 0 : -0.02);
          sceneAt(cx, cy)(b);
          ctx.restore();
        }

        // Fine cracks in the glaze, chips where the clay shows
        if (cracked < wear * 0.95 && b.shows(0.014)) {
          ctx.strokeStyle = lerpColor(glaze, shade, night ? 0.75 : 0.5);
          ctx.lineWidth = Math.max(0.009, 0.7 / half);
          ctx.beginPath();
          const runs = 1 + Math.floor(own() * 2.4 * wear);
          for (let run = 0; run < runs; run++) {
            const from = own() * TAU;
            let [px, py] = [Math.cos(from) * 1.3, Math.sin(from) * 1.3];
            let heading = from + Math.PI + (own() - 0.5) * 0.9;
            ctx.moveTo(px, py);
            const reach = 8 + Math.floor(own() * 14);
            for (let k = 0; k < reach; k++) {
              heading += (own() - 0.5) * 0.8;
              px += Math.cos(heading) * 0.12;
              py += Math.sin(heading) * 0.12;
              ctx.lineTo(px, py);
              if (own() < 0.16) {
                const away = heading + (own() < 0.5 ? 1 : -1) * (0.7 + own() * 0.5);
                ctx.lineTo(px + Math.cos(away) * 0.2, py + Math.sin(away) * 0.2);
                ctx.moveTo(px, py);
              }
            }
          }
          ctx.stroke();
        }
        const chips = chipped < wear * 0.7 ? 1 + Math.floor(own() * 3 * wear) : 0;
        for (let i = 0; i < chips; i++) {
          const [edgeAt, along, size, ragged] = [Math.floor(own() * 4), own() * 1.9 - 0.95, 0.05 + own() * 0.09 * wear, own()];
          ctx.save();
          ctx.rotate((edgeAt * TAU) / 4);
          ctx.translate(along, -edge);
          b.patch(GLAZE, [-size * 1.5, -0.03, size * 1.5, -0.03, size * 1.2, size * 0.7, 0, size * (1 + ragged * 0.4), -size * 1.2, size * 0.6]);
          ctx.fillStyle = clay;
          ctx.beginPath();
          ctx.moveTo(-size * 1.1, 0);
          ctx.lineTo(size * 1.1, 0);
          ctx.lineTo(size * 0.7, size * 0.5);
          ctx.lineTo(size * (ragged - 0.5) * 0.5, size * 0.85);
          ctx.lineTo(-size * 0.75, size * 0.45);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
        ctx.restore();
      }
    }
  },
};
