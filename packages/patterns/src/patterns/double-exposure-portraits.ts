import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, pictureTest, type Point, type Rand, traceClosedPath } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'headSize', label: 'Head Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'sceneMix', label: 'Scene (low in the neck to the whole head)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'spill', label: 'Spill (behind the head)', min: 0.15, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Pair = readonly [number, number];
type Shape = readonly Pair[];

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const ease = (t: number) => t * t * (3 - 2 * t);

// ── Heads ───────────────────────────────────────────────────────────────────
// Every head looks to the right. The distance from crown to chin is about 1.

/** Forehead, nose, lips, chin and throat, from the hairline to the chest. */
const FACES: readonly Shape[] = [
  [
    [0.24, -0.47], [0.335, -0.36], [0.375, -0.22], [0.367, -0.125], [0.352, -0.078], [0.382, -0.01], [0.447, 0.062], [0.472, 0.092],
    [0.446, 0.12], [0.378, 0.134], [0.386, 0.165], [0.418, 0.195], [0.404, 0.22], [0.37, 0.231], [0.4, 0.25], [0.4, 0.284],
    [0.357, 0.31], [0.352, 0.342], [0.374, 0.388], [0.35, 0.438], [0.285, 0.466], [0.19, 0.468], [0.115, 0.49], [0.072, 0.56],
    [0.066, 0.68], [0.09, 0.79],
  ],
  [
    [0.25, -0.47], [0.34, -0.37], [0.37, -0.25], [0.394, -0.165], [0.358, -0.095], [0.408, 0], [0.494, 0.072], [0.515, 0.108],
    [0.478, 0.138], [0.39, 0.146], [0.392, 0.176], [0.416, 0.206], [0.398, 0.23], [0.368, 0.238], [0.396, 0.258], [0.392, 0.29],
    [0.36, 0.318], [0.366, 0.36], [0.4, 0.405], [0.384, 0.462], [0.306, 0.498], [0.2, 0.5], [0.135, 0.53], [0.11, 0.6],
    [0.105, 0.7], [0.125, 0.79],
  ],
  [
    [0.23, -0.48], [0.34, -0.38], [0.388, -0.24], [0.378, -0.135], [0.358, -0.085], [0.384, -0.02], [0.44, 0.052], [0.478, 0.088],
    [0.462, 0.122], [0.392, 0.134], [0.41, 0.162], [0.452, 0.194], [0.438, 0.222], [0.392, 0.236], [0.434, 0.258], [0.428, 0.298],
    [0.374, 0.324], [0.362, 0.354], [0.382, 0.394], [0.356, 0.442], [0.288, 0.468], [0.19, 0.47], [0.115, 0.49], [0.074, 0.56],
    [0.07, 0.68], [0.095, 0.79],
  ],
];

const BUST: Shape = [
  [0.175, 0.86], [0.3, 0.925], [0.385, 1.01], [0.415, 1.085], [0.385, 1.135], [0.1, 1.17], [-0.3, 1.17], [-0.71, 1.13], [-0.75, 1.08], [-0.72, 0.97],
  [-0.63, 0.86], [-0.47, 0.785], [-0.335, 0.7], [-0.28, 0.59], [-0.275, 0.46],
];
const SKULL: Shape = [[-0.335, 0.3], [-0.44, 0.14], [-0.495, -0.05], [-0.47, -0.26], [-0.36, -0.44], [-0.17, -0.555], [0.05, -0.565]];

const ring = (x: number, y: number, rx: number, ry: number, lobes: number, depth: number): Pair[] =>
  Array.from({ length: lobes * 4 }, (_, i): Pair => {
    const a = (i / (lobes * 4)) * TAU;
    const r = 1 - depth + depth * Math.abs(Math.sin((a * lobes) / 2));
    return [x + Math.cos(a) * rx * r, y + Math.sin(a) * ry * r];
  });

const CAP: Shape = [[0.27, -0.44], [0.12, -0.3], [-0.05, 0.1], [-0.2, 0.36], [-0.36, 0.3], [-0.475, 0.12], [-0.53, -0.07], [-0.505, -0.3], [-0.385, -0.49], [-0.17, -0.605], [0.08, -0.605], [0.21, -0.54]];

/** Hair and beards. Together with a face they give one silhouette. */
const HEADS: readonly { face: number; hair: readonly Shape[] }[] = [
  // Bun
  { face: 0, hair: [CAP, ring(-0.47, -0.55, 0.2, 0.19, 5, 0.07)] },
  // Quiff and beard
  {
    face: 1,
    hair: [
      [[0.3, -0.3], [0.1, -0.2], [-0.1, 0.2], [-0.25, 0.4], [-0.36, 0.28], [-0.46, 0.12], [-0.505, -0.06], [-0.49, -0.3], [-0.38, -0.5], [-0.2, -0.61], [0.02, -0.66], [0.16, -0.72], [0.31, -0.72], [0.42, -0.62], [0.42, -0.5], [0.345, -0.4]],
      [[0.368, 0.318], [0.425, 0.35], [0.462, 0.43], [0.46, 0.54], [0.425, 0.64], [0.36, 0.735], [0.35, 0.735], [0.285, 0.655], [0.19, 0.585], [0.09, 0.51], [0, 0.38], [-0.05, 0.16], [0.03, 0.08], [0.14, 0.27], [0.27, 0.33]],
    ],
  },
  // Round curls
  { face: 2, hair: [ring(-0.19, -0.27, 0.56, 0.52, 13, 0.075)] },
  // Bob with a fringe
  {
    face: 0,
    hair: [
      [[-0.1, -0.645], [0.1, -0.63], [0.26, -0.55], [0.36, -0.4], [0.395, -0.235], [0.38, -0.2], [0.22, -0.19], [0.15, 0], [0.16, 0.2], [0.21, 0.375], [0.19, 0.425], [0, 0.44], [-0.3, 0.45], [-0.55, 0.5], [-0.605, 0.47], [-0.585, 0.3], [-0.6, 0.02], [-0.585, -0.25], [-0.48, -0.46], [-0.31, -0.59]],
    ],
  },
  // Ponytail
  {
    face: 0,
    hair: [
      CAP,
      [[-0.42, -0.44], [-0.5, -0.56], [-0.66, -0.62], [-0.84, -0.53], [-0.945, -0.32], [-0.93, -0.08], [-0.86, 0.12], [-0.88, 0.32], [-0.99, 0.48], [-0.82, 0.46], [-0.7, 0.32], [-0.665, 0.12], [-0.7, -0.08], [-0.7, -0.26], [-0.62, -0.36], [-0.5, -0.33]],
    ],
  },
  // Long waves
  {
    face: 2,
    hair: [
      [[0.28, -0.45], [0.2, -0.26], [0.02, 0.1], [0, 0.4], [-0.06, 0.7], [-0.2, 0.92], [-0.42, 1], [-0.62, 0.96], [-0.74, 0.8], [-0.7, 0.62], [-0.6, 0.48], [-0.64, 0.3], [-0.66, 0.12], [-0.57, -0.06], [-0.575, -0.28], [-0.46, -0.5], [-0.25, -0.63], [0.02, -0.65], [0.2, -0.57]],
    ],
  },
];

/** Points in clockwise order, so overlapping parts add up to one clip area. */
function clockwise(shape: Shape): Point[] {
  let area = 0;
  shape.forEach(([x, y], i) => {
    const [nx, ny] = shape[(i + 1) % shape.length];
    area += x * ny - nx * y;
  });
  const points = shape.map(([x, y]) => ({ x, y }));
  return area >= 0 ? points : points.reverse();
}

const SILHOUETTES: readonly Point[][][] = HEADS.map(({ face, hair }) => [
  clockwise([...SKULL, ...FACES[face], ...BUST]),
  ...hair.map(clockwise),
]);

function traceHead(ctx: Ctx, index: number) {
  ctx.beginPath();
  for (const part of SILHOUETTES[index]) traceClosedPath(ctx, part);
}

// ── Scenes ──────────────────────────────────────────────────────────────────

interface Scene {
  ctx: Ctx;
  /** Tone from 0 (nearly the head's own colour) to 1 (strongest). */
  tone: (t: number) => string;
  accent: string;
  paper: string;
  /** How far up the scene climbs, 0.2 to 1. */
  mix: number;
  /** How far it leaves the head at the back. */
  spill: number;
  /** Pixels per head. */
  size: number;
  numbers: number[];
  /** Rise of the ground from the throat to the back of the head. */
  slope: number;
  /** Outside the head only what spills is drawn. */
  outside: boolean;
}

/** 0 near the back and the neck, 1 at the face, where the picture opens up. */
const openness = (x: number, y: number) => ease(clamp((x * 0.9 - y * 0.5 + 0.16) / 0.52, 0, 1));

const LAYERS = [
  { y: -0.13, tone: 0.22, reach: 0.34 },
  { y: 0.16, tone: 0.45, reach: 0.5 },
  { y: 0.48, tone: 0.72, reach: 0.24 },
  { y: 0.82, tone: 1, reach: 0 },
] as const;

/** Where the ground of a layer runs: high at the back of the head, low at the throat. */
const ridge = (scene: Scene, layer: number) => {
  const { y } = LAYERS[layer];
  const shift = (0.6 - scene.mix) * (0.75 - layer * 0.12);
  const [p, q] = [scene.numbers[layer] * TAU, scene.numbers[layer + 4] * TAU];
  const { slope } = scene;
  return (x: number) => {
    const along = Math.max(x, -0.42) * slope + Math.min(0, x + 0.42) * 0.12;
    return y + shift + along + 0.16 * openness(x, y + shift) + Math.sin(x * 5 + p) * 0.022 + Math.sin(x * 11 + q) * 0.011;
  };
};

/** Left end of a layer: inside the head everything is covered, outside a tongue runs out. */
const reachOf = (scene: Scene, layer: number) => (LAYERS[layer].reach === 0 ? -0.8 : -0.52 - LAYERS[layer].reach * (0.2 + scene.spill * 1.1));

function groundPath(scene: Scene, layer: number, top: (x: number) => number) {
  const { ctx, outside } = scene;
  const end = reachOf(scene, layer);
  ctx.beginPath();
  if (outside) {
    ctx.moveTo(end, top(end));
    for (let i = 1; i <= 24; i++) {
      const x = end + ((0 - end) * i) / 24;
      ctx.lineTo(x, top(x));
    }
    for (let i = 24; i >= 1; i--) {
      const t = i / 24;
      const x = end + (0 - end) * t;
      ctx.lineTo(x, top(x) + 0.15 * t ** 0.62);
    }
  } else {
    ctx.moveTo(-1.1, 1.3);
    for (let i = 0; i <= 40; i++) {
      const x = -1.1 + i * 0.045;
      ctx.lineTo(x, top(x));
    }
    ctx.lineTo(0.7, 1.3);
  }
  ctx.closePath();
}

const fract = (value: number) => value - Math.floor(value);
/** Repeatable number for a small thing in a scene, so the inside and the spill agree. */
const spot = (scene: Scene, a: number, b: number) => fract(Math.sin(scene.numbers[8] * 311.7 + a * 127.1 + b * 74.7) * 43758.5453);

function pine(ctx: Ctx, x: number, y: number, h: number, lean: number) {
  const half = h * 0.2;
  ctx.moveTo(x - h * 0.018, y + 0.012);
  ctx.lineTo(x - h * 0.018, y - h * 0.1);
  const tiers = 5;
  for (let i = 0; i < tiers; i++) {
    const w = half * (1 - i / tiers) ** 0.85;
    ctx.lineTo(x - w - h * 0.012, y - h * (0.09 + (i / tiers) * 0.84));
    ctx.lineTo(x - w * 0.42 + lean * (i / tiers), y - h * (0.09 + ((i + 0.86) / tiers) * 0.84));
  }
  ctx.lineTo(x + lean, y - h);
  for (let i = tiers - 1; i >= 0; i--) {
    const w = half * (1 - i / tiers) ** 0.85;
    ctx.lineTo(x + w * 0.42 + lean * (i / tiers), y - h * (0.09 + ((i + 0.86) / tiers) * 0.84));
    ctx.lineTo(x + w + h * 0.012, y - h * (0.075 + (i / tiers) * 0.84));
  }
  ctx.lineTo(x + h * 0.018, y - h * 0.1);
  ctx.lineTo(x + h * 0.018, y + 0.012);
  ctx.closePath();
}

function forest(scene: Scene) {
  const { ctx, tone, outside } = scene;
  LAYERS.forEach((layer, index) => {
    if (outside && layer.reach === 0) return;
    const top = ridge(scene, index);
    const end = reachOf(scene, index);
    const step = 0.074 + index * 0.012;
    ctx.fillStyle = tone(layer.tone);
    groundPath(scene, index, top);
    ctx.fill();
    ctx.beginPath();
    for (let i = Math.floor(-1.5 / step); i <= 0.6 / step; i++) {
      const [a, b, c] = [spot(scene, i, index), spot(scene, i, index + 10), spot(scene, i, index + 20)];
      const x = (i + a * 0.7) * step;
      if (x < end + 0.03 || (outside && x > 0.06)) continue;
      const y = top(x);
      const edge = x < -0.5 ? clamp((x - end) / Math.max(0.1, -0.5 - end), 0.25, 1) : 1;
      const h = (0.16 + b * b * 0.3) * (1 - 0.72 * openness(x, y)) * edge * (1.04 - index * 0.06);
      pine(ctx, x, y, h, (c - 0.5) * 0.02);
    }
    ctx.fill();
  });
}

function city(scene: Scene) {
  const { ctx, tone, accent, outside, size } = scene;
  LAYERS.forEach((layer, index) => {
    if (outside && layer.reach === 0) return;
    const top = ridge(scene, index);
    const end = reachOf(scene, index);
    const step = 0.098 + index * 0.014;
    ctx.fillStyle = tone(layer.tone);
    groundPath(scene, index, top);
    ctx.fill();
    const lit: number[][] = [];
    ctx.beginPath();
    for (let i = Math.floor(-1.5 / step); i <= 0.6 / step; i++) {
      const [a, b, c, d] = [spot(scene, i, index), spot(scene, i, index + 10), spot(scene, i, index + 20), spot(scene, i, index + 30)];
      const x = (i + a * 0.25) * step;
      if (x < end + 0.04 || (outside && x > 0.06)) continue;
      const base = top(x);
      const edge = x < -0.5 ? clamp((x - end) / Math.max(0.1, -0.5 - end), 0.2, 1) : 1;
      const h = (0.14 + b * b * 0.42) * (1 - 0.7 * openness(x, base)) * edge * (1.05 - index * 0.07);
      const w = step * (0.72 + c * 0.24);
      const [l, r, t, foot] = [x - w / 2, x + w / 2, base - h, base + 0.07];
      ctx.moveTo(l, foot);
      ctx.lineTo(l, t);
      if (d < 0.25) {
        ctx.lineTo(x, t - w * 0.62);
      } else if (d < 0.45) {
        ctx.lineTo(l + w * 0.2, t);
        ctx.lineTo(l + w * 0.2, t - w * 0.3);
        ctx.lineTo(r - w * 0.2, t - w * 0.3);
        ctx.lineTo(r - w * 0.2, t);
      } else if (d < 0.6) {
        ctx.lineTo(x - 0.004, t);
        ctx.lineTo(x, t - 0.075);
        ctx.lineTo(x + 0.004, t);
      } else if (d < 0.72) {
        ctx.lineTo(r, t - w * 0.45);
      }
      ctx.lineTo(r, t);
      ctx.lineTo(r, foot);
      ctx.closePath();
      const [px, py] = [0.026, 0.036];
      for (let row = 0; row < Math.floor((h - 0.03) / py); row++) {
        const cols = Math.floor((w - 0.018) / px);
        for (let col = 0; col < cols; col++) {
          if (spot(scene, i * 37 + row, index * 7 + col + 50) > 0.5) continue;
          lit.push([x + (col - (cols - 1) / 2) * px, t + 0.03 + row * py]);
        }
      }
    }
    ctx.fill();
    if (size < 90) return;
    ctx.fillStyle = index === 0 ? tone(0) : index === 1 ? lerpColor(accent, tone(layer.tone), 0.45) : accent;
    ctx.beginPath();
    for (const [x, y] of lit) ctx.rect(x - 0.0065, y - 0.0095, 0.013, 0.019);
    ctx.fill();
  });
}

function sea(scene: Scene) {
  const { ctx, tone, outside, size } = scene;
  LAYERS.forEach((layer, index) => {
    if (outside && layer.reach === 0) return;
    const level = ridge(scene, index);
    const end = reachOf(scene, index) - (outside ? 0.12 * scene.spill : 0);
    const long = 0.215 + index * 0.03;
    const phase = scene.numbers[index] * long;
    const waves: { x: number; y: number; w: number; h: number }[] = [];
    for (let i = Math.floor(-1.5 / long); i <= 0.7 / long; i++) {
      const x = i * long + phase;
      const y = level(x);
      if (x < end || (outside && x > 0.1)) continue;
      const fade = x < -0.5 ? clamp((x - end) / Math.max(0.1, -0.5 - end), 0.2, 1) : 1;
      waves.push({ x, y, w: long, h: long * 0.62 * (1 - 0.72 * openness(x, y)) * fade * (0.85 + spot(scene, i, index) * 0.3) });
    }
    // Every wave breaks towards the back of the head.
    const crest = ({ x, y, w, h }: (typeof waves)[number], tilt: number) => {
      const at = (u: number, v: number): [number, number] => [x - u * w, y + tilt * u + v * h];
      ctx.bezierCurveTo(...at(0.26, 0), ...at(0.3, -1), ...at(0.74, -1));
      ctx.bezierCurveTo(...at(1.02, -1), ...at(1.08, -0.66), ...at(0.93, -0.5));
      ctx.bezierCurveTo(...at(0.94, -0.7), ...at(0.76, -0.76), ...at(0.7, -0.55));
      ctx.bezierCurveTo(...at(0.62, -0.2), ...at(0.8, 0), ...at(1, 0));
    };
    ctx.fillStyle = tone(layer.tone);
    ctx.beginPath();
    const order = [...waves].reverse();
    order.forEach((wave, i) => {
      if (i === 0) ctx.moveTo(wave.x, wave.y);
      crest(wave, level(wave.x - wave.w) - wave.y);
    });
    const [right, left] = [order[0]?.x ?? 0, (order.at(-1)?.x ?? 0) - long];
    if (outside) {
      for (let i = 1; i <= 24; i++) {
        const x = left + ((right - left) * i) / 24;
        ctx.lineTo(x, level(x) + 0.15 * (i / 24) ** 0.62);
      }
    } else {
      ctx.lineTo(left, 1.3);
      ctx.lineTo(right, 1.3);
    }
    ctx.closePath();
    ctx.fill();
    if (size < 70) return;
    // Two paler swells follow the back of each wave.
    ctx.lineCap = 'round';
    for (const k of [0, 1]) {
      ctx.strokeStyle = tone(layer.tone - (k === 0 ? 0.45 : 0.25));
      ctx.lineWidth = k === 0 ? 0.014 : 0.009;
      ctx.beginPath();
      for (const { x, y, w, h } of waves) {
        const at = (u: number, v: number): [number, number] => [x - u * w, y + (level(x - w) - y) * u + v * h];
        const inset = 0.2 + k * 0.24;
        ctx.moveTo(...at(0.16 + k * 0.06, inset * 0.6 - 0.02));
        ctx.bezierCurveTo(...at(0.34, inset * 0.5), ...at(0.4, -1 + inset), ...at(0.74 - k * 0.05, -1 + inset * 0.9));
      }
      ctx.stroke();
    }
  });
  if (outside) return;
  // A small boat rides on the second swell.
  const x = -0.2 + scene.numbers[9] * 0.1;
  const y = ridge(scene, 0)(x) - 0.07;
  ctx.fillStyle = scene.paper;
  ctx.beginPath();
  ctx.moveTo(x + 0.008, y - 0.2);
  ctx.quadraticCurveTo(x + 0.11, y - 0.1, x + 0.1, y - 0.025);
  ctx.lineTo(x + 0.008, y - 0.025);
  ctx.closePath();
  ctx.moveTo(x - 0.008, y - 0.17);
  ctx.quadraticCurveTo(x - 0.05, y - 0.08, x - 0.075, y - 0.025);
  ctx.lineTo(x - 0.008, y - 0.025);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = tone(1);
  ctx.beginPath();
  ctx.moveTo(x - 0.1, y - 0.012);
  ctx.lineTo(x + 0.13, y - 0.012);
  ctx.quadraticCurveTo(x + 0.1, y + 0.04, x + 0.05, y + 0.04);
  ctx.lineTo(x - 0.06, y + 0.04);
  ctx.closePath();
  ctx.fill();
}

interface Limb {
  from: Point;
  to: Point;
  bend: Point;
  a: number;
  b: number;
  depth: number;
}

function growLimbs(scene: Scene): Limb[] {
  const limbs: Limb[] = [];
  const reach = 0.62 + scene.mix * 0.6;
  const grow = (x: number, y: number, angle: number, length: number, thick: number, depth: number, id: number) => {
    const [a, b] = [spot(scene, id, 1) - 0.5, spot(scene, id, 2) - 0.5];
    const to = { x: x + Math.cos(angle) * length, y: y + Math.sin(angle) * length };
    const bend = { x: (x + to.x) / 2 - Math.sin(angle) * a * length * 0.4, y: (y + to.y) / 2 + Math.cos(angle) * a * length * 0.4 };
    limbs.push({ from: { x, y }, to, bend, a: thick, b: thick * 0.66, depth });
    if (depth >= 5) return;
    const parts = depth === 0 ? [-0.62, -0.1, 0.4] : [-0.52 + b * 0.3, 0.44 + a * 0.3];
    parts.forEach((turn, i) => {
      const next = angle + turn;
      // Branches that would cross the face stay short.
      const open = openness(to.x + Math.cos(next) * 0.15, to.y + Math.sin(next) * 0.15);
      const back = to.x < -0.36 ? 0.72 + scene.spill * 0.5 : 1;
      grow(to.x, to.y, next, length * (0.72 + b * 0.16) * (1 - open * 0.55) * back, thick * 0.62, depth + 1, id * 3 + i + 1);
    });
  };
  grow(-0.1, 1.2, -Math.PI / 2 - 0.12, 0.47 * reach, 0.115, 0, 1);
  return limbs;
}

function tree(scene: Scene) {
  const { ctx, tone, accent, size, outside } = scene;
  if (!outside) {
    // Low bushes at the shoulders ground the tree.
    for (const index of [2, 3]) {
      ctx.fillStyle = tone(index === 2 ? 0.3 : 0.62);
      const top = ridge(scene, index);
      ctx.beginPath();
      ctx.moveTo(-1.1, 1.3);
      for (let i = 0; i <= 60; i++) {
        const x = -1.1 + i * 0.03;
        ctx.lineTo(x, top(x) + 0.12 - Math.abs(Math.sin((x + scene.numbers[index]) * (13 - index))) * 0.055);
      }
      ctx.lineTo(0.7, 1.3);
      ctx.closePath();
      ctx.fill();
    }
  }
  const limbs = growLimbs(scene);
  const leaves: { x: number; y: number; a: number; s: number; k: number }[] = [];
  limbs.forEach((limb, i) => {
    if (limb.depth < 2) return;
    for (let k = 0; k < 5; k++) {
      const t = (k + spot(scene, i, k + 3)) / 5;
      const [x, y] = [
        (1 - t) ** 2 * limb.from.x + 2 * t * (1 - t) * limb.bend.x + t * t * limb.to.x,
        (1 - t) ** 2 * limb.from.y + 2 * t * (1 - t) * limb.bend.y + t * t * limb.to.y,
      ];
      const away = Math.atan2(limb.to.y - limb.from.y, limb.to.x - limb.from.x) + (k % 2 === 0 ? 0.9 : -0.9) + (spot(scene, i, k + 13) - 0.5) * 0.6;
      leaves.push({ x, y, a: away, s: 0.05 + spot(scene, i, k + 23) * 0.035, k: spot(scene, i, k + 33) });
    }
  });
  const kinds = [tone(0.42), tone(0.72), accent];
  kinds.forEach((color, kind) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const { x, y, a, s, k } of leaves) {
      if ((k < 0.42 ? 0 : k < 0.8 ? 1 : 2) !== kind) continue;
      const [c, n] = [Math.cos(a) * s, Math.sin(a) * s];
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + c * 0.5 - n * 0.42, y + n * 0.5 + c * 0.42, x + c, y + n);
      ctx.quadraticCurveTo(x + c * 0.5 + n * 0.42, y + n * 0.5 - c * 0.42, x, y);
    }
    ctx.fill();
  });
  ctx.fillStyle = tone(1);
  const least = 0.7 / size;
  for (const { from, to, bend, a, b, depth } of limbs) {
    if (outside && depth === 0) continue;
    const angle = Math.atan2(to.y - from.y, to.x - from.x);
    const [nx, ny] = [-Math.sin(angle), Math.cos(angle)];
    const [p, q] = [Math.max(least, a / 2), Math.max(least, b / 2)];
    ctx.beginPath();
    ctx.moveTo(from.x + nx * p, from.y + ny * p);
    ctx.quadraticCurveTo(bend.x + (nx * (p + q)) / 2, bend.y + (ny * (p + q)) / 2, to.x + nx * q, to.y + ny * q);
    ctx.arc(to.x, to.y, q, angle + Math.PI / 2, angle - Math.PI / 2, true);
    ctx.quadraticCurveTo(bend.x - (nx * (p + q)) / 2, bend.y - (ny * (p + q)) / 2, from.x - nx * p, from.y - ny * p);
    ctx.closePath();
    ctx.fill();
  }
}

const SCENES = [forest, city, sea, tree] as const;

/** A bird in flight, seen from the side, flying to the left. */
function bird(ctx: Ctx, x: number, y: number, s: number, turn: number, pose: number) {
  const [c, n] = [Math.cos(turn) * s, Math.sin(turn) * s];
  const at = (u: number, v: number): [number, number] => [x + u * c - v * n, y + u * n + v * c];
  const lift = 0.45 + pose * 0.75;
  ctx.moveTo(...at(-0.62, 0.02));
  ctx.quadraticCurveTo(...at(-0.46, -0.13), ...at(-0.24, -0.11));
  ctx.quadraticCurveTo(...at(-0.2, -lift * 0.7), ...at(0.22, -lift));
  ctx.quadraticCurveTo(...at(0.16, -lift * 0.42), ...at(0.2, -0.08));
  ctx.quadraticCurveTo(...at(0.42, -0.04), ...at(0.78, -0.12));
  ctx.lineTo(...at(0.6, 0.02));
  ctx.lineTo(...at(0.76, 0.12));
  ctx.quadraticCurveTo(...at(0.4, 0.1), ...at(0.16, 0.12));
  ctx.quadraticCurveTo(...at(0.12, lift * 0.34), ...at(0.3, lift * 0.62));
  ctx.quadraticCurveTo(...at(-0.08, lift * 0.42), ...at(-0.16, 0.12));
  ctx.quadraticCurveTo(...at(-0.44, 0.14), ...at(-0.62, 0.02));
  ctx.closePath();
}

interface Portrait {
  x: number;
  y: number;
  size: number;
  flip: number;
  head: number;
  scene: number;
  numbers: number[];
}

// scheme-mode: semantic — bg is the paper, each portrait mixes two or three foreground colours
export const doubleExposurePortraits: PatternGenerator = {
  name: 'double-exposure-portraits',
  displayName: 'Double Exposure Portraits',
  description:
    'Head-and-shoulder profiles filled with a second picture: pine forest, city skyline, rolling sea or a leafy tree that spills out behind the head, with birds flying off. Double exposure, silhouette, surreal collage.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const headSize = getParam(options, paramDefs, 'headSize');
    const sceneMix = getParam(options, paramDefs, 'sceneMix');
    const spill = getParam(options, paramDefs, 'spill');
    const granularity = getParam(options, paramDefs, 'granularity');

    const unit = Math.min(width, height) / granularity;
    const place = forkPlaces(rand);
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.35);
    const pool = [...new Set(visible.length > 0 ? visible : fgColors)];
    const night = contrastRatio(bg, '#000000') < 4;
    const ink = contrastingColor(bg, pool, 99);

    // Strong enough against the paper to stand there on its own.
    const strong = (color: string) => {
      let out = color;
      for (let i = 0; i < 8 && contrastRatio(out, bg) < 4.2; i++) out = lerpColor(out, night ? '#ffffff' : '#000000', 0.12);
      return out;
    };
    // A quiet tint that still draws a clear outline on the paper.
    const quiet = (color: string) => {
      let t = 0.34;
      while (t < 0.9 && contrastRatio(lerpColor(bg, color, t), bg) < 1.5) t += 0.06;
      return lerpColor(bg, color, t);
    };

    const drawPortrait = ({ x, y, size, flip, head, scene, numbers }: Portrait) => {
      const first = Math.floor(numbers[10] * pool.length);
      const main = pool[first];
      const second = pool[(first + 1 + Math.floor(numbers[11] * Math.max(1, pool.length - 1))) % pool.length];
      const deep = strong(second);
      const base = quiet(main);
      const others = pool.filter((color) => color !== second && color !== main && contrastRatio(color, base) >= 1.2);
      // A disc as dark as ink on light paper would read as a hole, not as a sun.
      const suns = others.filter((color) => contrastRatio(color, ink) >= 2.2);
      const choice = suns.length > 0 ? suns : others;
      const accent = choice.length > 0 ? choice[Math.floor(numbers[12] * choice.length)] : bg;
      const tone = (t: number) => lerpColor(lerpColor(base, main, 0.35), deep, clamp(t, 0, 1) ** 0.9);
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(size * flip, size);
      const shared = { ctx, tone, accent, paper: accent === bg ? deep : bg, mix: sceneMix, spill, size, numbers, slope: scene === 2 ? 0.16 : 0.4 };

      // A rim of paper keeps two heads apart where they overlap.
      ctx.strokeStyle = bg;
      ctx.lineWidth = 0.045;
      ctx.lineJoin = 'round';
      for (const part of SILHOUETTES[head]) {
        ctx.beginPath();
        traceClosedPath(ctx, part);
        ctx.stroke();
      }
      SCENES[scene]({ ...shared, outside: true });
      const light = ctx.createLinearGradient(-0.5, 0.5, 0.45, -0.1);
      light.addColorStop(0, lerpColor(base, main, 0.3));
      light.addColorStop(1, base);
      ctx.save();
      traceHead(ctx, head);
      ctx.fillStyle = light;
      ctx.fill();
      ctx.clip();
      ctx.fillStyle = lerpColor(base, main, 0.42);
      for (const part of SILHOUETTES[head].slice(1)) {
        ctx.beginPath();
        traceClosedPath(ctx, part);
        ctx.fill();
      }
      // A disc behind the scene, low sun or moon.
      const disc = { x: -0.2 + numbers[13] * 0.16, y: -0.2 + (0.6 - sceneMix) * 0.4, r: 0.15 + numbers[14] * 0.05 };
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(disc.x, disc.y, disc.r, 0, TAU);
      ctx.fill();
      SCENES[scene]({ ...shared, outside: false });
      // The second picture thins out towards the face.
      const veil = ctx.createRadialGradient(0.36, 0.02, 0.08, 0.36, 0.02, 0.52);
      veil.addColorStop(0, withAlpha(base, 1 - sceneMix * 0.45));
      veil.addColorStop(0.5, withAlpha(base, (1 - sceneMix * 0.6) * 0.7));
      veil.addColorStop(1, withAlpha(base, 0));
      ctx.fillStyle = veil;
      ctx.fillRect(-0.3, -0.6, 1, 1.2);
      ctx.restore();

      // The flock leaves from the crown and spreads out behind the head.
      const flock = 11;
      ctx.beginPath();
      for (let i = 0; i < flock; i++) {
        const [a, b, c] = [fract(numbers[i % 15] * 7.3 + i * 0.37), fract(numbers[(i + 3) % 15] * 5.1), fract(numbers[(i + 7) % 15] * 9.7)];
        const t = i / (flock - 1);
        if (t > 0.25 + spill * 0.8) continue;
        const px = -0.4 - t * 0.62 + (b - 0.5) * 0.1;
        const py = -0.56 - Math.sin(t * 2.4) * 0.14 + (i % 2 === 0 ? -0.06 : 0.07) * (0.6 + t) + (a - 0.5) * 0.1;
        bird(ctx, px, py, (0.085 - t * 0.035) * (0.8 + c * 0.4), 0.25 + (a - 0.5) * 0.7, c);
      }
      ctx.fillStyle = deep;
      ctx.fill();
      ctx.restore();
    };

    const layout = place(0);
    const [pitchX, pitchY] = [0.76 * unit * headSize, 0.99 * unit * headSize];
    const size = 0.485 * unit * headSize;
    const originX = width / 2 + (layout() - 0.5) * pitchX;
    const originY = height / 2 + (layout() - 0.5) * 0.06 * unit;
    const deck = Math.floor(layout() * 1000);
    const inPicture = pictureTest({ width, height }, { unit: 1 });
    const rows = Math.ceil(height / 2 / pitchY) + 1;
    const cols = Math.ceil(width / 2 / pitchX) + 2;
    for (let row = -rows; row <= rows; row++) {
      const slide = place(1, row)() * pitchX;
      for (let col = -cols; col <= cols; col++) {
        const random: Rand = place(2, row, col);
        const numbers = Array.from({ length: 16 }, () => random());
        const lift = ((((col + row) % 2) + 2) % 2) * 0.07 - 0.035;
        const flip = numbers[14] < 0.5 ? 1 : -1;
        // The face is close to the middle of a head's space and the hair reaches far back, so shift it.
        const px = originX + col * pitchX + (row === 0 ? 0 : slide) + 0.2 * size * flip;
        const py = originY + row * pitchY + (lift + (numbers[15] - 0.5) * 0.03) * unit;
        if (!inPicture(px - width / 2, py - height / 2, size * 1.4)) continue;
        // Neighbours go on through the deck, so two alike never stand side by side.
        const turn = deck + col + row * 2;
        drawPortrait({
          x: px,
          y: py - size * 0.25,
          size,
          flip,
          head: ((turn % HEADS.length) + HEADS.length) % HEADS.length,
          scene: (((turn + Math.floor(turn / 6)) % SCENES.length) + SCENES.length) % SCENES.length,
          numbers,
        });
      }
    }
  },
};
