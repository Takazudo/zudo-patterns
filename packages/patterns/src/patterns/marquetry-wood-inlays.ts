import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'panelSize', label: 'Panel Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'grain', label: 'Wood Grain', min: 0.4, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'pictures', label: 'Pictures (stars to scenes)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const luminance = (color: string) => contrastRatio(color, '#000000');

/** Path data with absolute M, L, Q, C and Z. */
function shape(data: string): { trace: Trace; box: readonly [number, number, number] } {
  const steps = [...data.matchAll(/([MLQCZ])([^MLQCZ]*)/g)].map(([, name, rest]) => ({ name, at: (rest.match(/-?[\d.]+/g) ?? []).map(Number) }));
  const xs = steps.flatMap(({ at }) => at.filter((_, i) => i % 2 === 0));
  const ys = steps.flatMap(({ at }) => at.filter((_, i) => i % 2 === 1));
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return {
    box: [(x0 + x1) / 2, (y0 + y1) / 2, Math.hypot(x1 - x0, y1 - y0) / 2],
    trace: (ctx) => {
      for (const { name, at } of steps) {
        if (name === 'M') ctx.moveTo(at[0], at[1]);
        else if (name === 'L') ctx.lineTo(at[0], at[1]);
        else if (name === 'Q') ctx.quadraticCurveTo(at[0], at[1], at[2], at[3]);
        else if (name === 'C') ctx.bezierCurveTo(at[0], at[1], at[2], at[3], at[4], at[5]);
        else ctx.closePath();
      }
    },
  };
}

// ── Wood ────────────────────────────────────────────────────────────────────

interface Shop {
  ctx: Ctx;
  /** Natural woods from maple to ebony. */
  woods: string[];
  /** Veneers dyed in the other colours of the palette. */
  dyed: string[];
  light: string;
  dark: string;
  shade: string;
  grain: number;
  rand: Rand;
  /** Screen pixels per unit of the current drawing scale. */
  scale: number;
}

/**
 * One piece of veneer. Light falls on the fibres, so the same wood gets lighter
 * or darker with the direction of its grain. `box` is a circle around the piece.
 */
function piece(shop: Shop, wood: string, angle: number, [cx, cy, r]: readonly [number, number, number], trace: Trace) {
  const { ctx, light, dark, grain, rand, scale } = shop;
  const [bow, start, wide] = rolls(rand, 3);
  const gleam = Math.cos(2 * (angle - 0.7)) * 0.13;
  const tone = lerpColor(wood, gleam > 0 ? light : dark, Math.abs(gleam));
  ctx.beginPath();
  trace(ctx);
  ctx.fillStyle = tone;
  ctx.fill();
  if (r * scale > 12) {
    ctx.save();
    ctx.clip();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    const pitch = Math.max(2.6 / scale, mix(0.034, 0.055, wide) * (r < 0.3 ? 0.8 : 1));
    const bend = (bow - 0.5) * r * 0.55;
    const pores = (color: string, width: number, offset: number, every: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(0.55 / scale, width);
      ctx.beginPath();
      const edge = r + Math.abs(bend) * 0.4;
      for (let y = -edge + (start + offset) * pitch, i = 0; y < edge; y += pitch * every * (0.7 + ((i * 7 + 3) % 5) * 0.16), i++) {
        const half = Math.sqrt(Math.max(0.05, 1 - (y / edge) ** 2)) * r;
        ctx.moveTo(-half, y);
        ctx.bezierCurveTo(-half * 0.35, y + bend, half * 0.3, y - bend * (0.3 + ((i * 3) % 4) * 0.2), half, y + bend * 0.5);
      }
      ctx.stroke();
    };
    pores(withAlpha(dark, 0.16 * grain), pitch * 0.62, 0.3, 2.7);
    pores(withAlpha(dark, 0.5 * grain), pitch * 0.14, 0, 1);
    pores(withAlpha(light, 0.42 * grain), pitch * 0.12, 0.55, 1.7);
    ctx.restore();
  }
  ctx.beginPath();
  trace(ctx);
  ctx.strokeStyle = withAlpha(dark, 0.85);
  ctx.lineWidth = Math.max(0.65 / scale, 0.008);
  ctx.lineJoin = 'round';
  ctx.stroke();
}

function facet(shop: Shop, wood: string, angle: number, points: readonly Dot[]) {
  const [cx, cy] = [0, 1].map((axis) => points.reduce((sum, point) => sum + point[axis], 0) / points.length);
  const r = Math.max(...points.map(([x, y]) => Math.hypot(x - cx, y - cy)));
  piece(shop, wood, angle, [cx, cy, r], (ctx) => {
    points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
  });
}

const polar = (angle: number, r: number): Dot => [Math.cos(angle) * r, Math.sin(angle) * r];

// ── Pictures, two units wide and high ───────────────────────────────────────

/** `w` and a number is a natural wood, `d` a dyed one; then the grain direction in degrees. */
type Part = readonly [wood: string, grain: number, data: string];
type Scene = readonly { wood: string; angle: number; form: ReturnType<typeof shape> }[];
const scene = (parts: readonly Part[]): Scene => parts.map(([wood, grain, data]) => ({ wood, angle: (grain * Math.PI) / 180, form: shape(data) }));
const leaf = (x: number, y: number, long: number, turn: number): string => {
  const [c, s] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  const at = (u: number, v: number) => `${(x + (u * c - v * s) * long).toFixed(3)} ${(y + (u * s + v * c) * long).toFixed(3)}`;
  return `M${at(0, 0)} C${at(0.25, -0.36)} ${at(0.7, -0.3)} ${at(1, 0)} C${at(0.7, 0.3)} ${at(0.25, 0.36)} ${at(0, 0)} Z`;
};
/** A leaf in two halves with opposite grain. */
const leaves = (wood: string, other: string, x: number, y: number, long: number, turn: number): Part[] => {
  const [c, s] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  const at = (u: number, v: number) => `${(x + (u * c - v * s) * long).toFixed(3)} ${(y + (u * s + v * c) * long).toFixed(3)}`;
  return [
    [wood, turn + 40, `M${at(0, 0)} C${at(0.25, -0.36)} ${at(0.7, -0.3)} ${at(1, 0)} Z`],
    [other, turn - 40, `M${at(0, 0)} C${at(0.25, 0.36)} ${at(0.7, 0.3)} ${at(1, 0)} Z`],
  ];
};
const disc = (x: number, y: number, r: number): string => {
  const k = r * 0.552;
  return `M${x + r} ${y} C${x + r} ${y + k} ${x + k} ${y + r} ${x} ${y + r} C${x - k} ${y + r} ${x - r} ${y + k} ${x - r} ${y} C${x - r} ${y - k} ${x - k} ${y - r} ${x} ${y - r} C${x + k} ${y - r} ${x + r} ${y - k} ${x + r} ${y} Z`;
};

const SCENES: readonly Scene[] = [
  // Songbird on a branch
  scene([
    ['w4', 5, 'M-1.1 0.6 C-0.5 0.46 0.2 0.62 1.1 0.44 L1.1 0.55 C0.2 0.74 -0.5 0.58 -1.1 0.74 Z'],
    ...leaves('d1', 'd1', -0.72, 0.58, 0.42, -118),
    ...leaves('d1', 'd1', 0.62, 0.52, 0.4, 62),
    ...leaves('d1', 'd1', -0.42, 0.62, 0.36, 100),
    ['d0', 38, 'M0.42 0.2 L0.98 0.72 L0.72 0.82 L0.34 0.36 Z'],
    ['w5', 42, 'M0.42 0.2 L1.04 0.6 L0.98 0.72 Z'],
    ['d0', -20, 'M-0.66 -0.34 C-0.56 -0.7 -0.14 -0.72 0.02 -0.4 C0.14 -0.16 0.36 -0.04 0.52 0.28 C0.4 0.44 0.1 0.5 -0.12 0.46 C-0.44 0.4 -0.6 0.16 -0.58 -0.12 C-0.58 -0.24 -0.66 -0.26 -0.66 -0.34 Z'],
    ['w1', 62, 'M-0.58 -0.12 C-0.5 -0.28 -0.34 -0.2 -0.26 0 C-0.14 0.28 0.12 0.4 0.4 0.4 C0.24 0.48 0.06 0.5 -0.12 0.46 C-0.44 0.4 -0.6 0.16 -0.58 -0.12 Z'],
    ['w4', 28, 'M-0.2 -0.24 C0.06 -0.34 0.3 -0.06 0.62 0.36 C0.3 0.34 -0.12 0.24 -0.2 -0.24 Z'],
    ['w2', 40, 'M-0.2 -0.24 C-0.1 0.02 0.14 0.2 0.62 0.36 C0.3 0.34 -0.12 0.24 -0.2 -0.24 Z'],
    ['w3', 0, 'M-0.64 -0.46 L-0.92 -0.34 L-0.62 -0.3 Z'],
    ['w0', 0, disc(-0.42, -0.42, 0.075)],
    ['w5', 0, disc(-0.43, -0.42, 0.04)],
    ['w5', 90, 'M-0.08 0.46 L-0.02 0.46 L-0.04 0.6 L-0.1 0.6 Z'],
    ['w5', 90, 'M0.1 0.47 L0.16 0.46 L0.14 0.62 L0.08 0.62 Z'],
  ]),
  // Two pears
  scene([
    ['w3', 0, 'M-1.1 0.62 L1.1 0.62 L1.1 1.1 L-1.1 1.1 Z'],
    ['w5', 80, 'M0.6 -0.12 L0.64 -0.42 L0.72 -0.42 L0.68 -0.1 Z'],
    ['d3', 100, 'M0.64 -0.12 C0.48 -0.12 0.48 0.08 0.38 0.24 C0.2 0.46 0.26 0.76 0.62 0.76 Z'],
    ['w4', 70, 'M0.64 -0.12 C0.8 -0.12 0.8 0.08 0.88 0.24 C1.04 0.46 0.98 0.76 0.62 0.76 Z'],
    ['w5', 80, 'M-0.24 -0.52 C-0.24 -0.7 -0.18 -0.82 -0.1 -0.92 L-0.02 -0.86 C-0.12 -0.76 -0.14 -0.66 -0.16 -0.52 Z'],
    ...leaves('d1', 'd1', -0.16, -0.7, 0.62, 14),
    ['w1', 105, 'M-0.2 -0.56 C-0.46 -0.56 -0.46 -0.24 -0.62 0.02 C-0.92 0.4 -0.78 0.86 -0.24 0.86 C-0.32 0.4 -0.3 -0.1 -0.2 -0.56 Z'],
    ['w2', 75, 'M-0.2 -0.56 C0.04 -0.56 0.06 -0.24 0.2 0.02 C0.48 0.4 0.32 0.86 -0.24 0.86 C-0.32 0.4 -0.3 -0.1 -0.2 -0.56 Z'],
    ['d0', 60, 'M0.09 -0.18 C0.12 -0.1 0.15 -0.05 0.2 0.02 C0.48 0.4 0.32 0.86 -0.24 0.86 C0.06 0.74 0.2 0.3 0.09 -0.18 Z'],
    ['w5', 0, 'M-0.3 0.86 L-0.24 0.78 L-0.18 0.86 Z'],
  ]),
  // Sailing boat
  scene([
    ['w1', 0, disc(0.62, -0.52, 0.2)],
    ['d2', 4, 'M-1.1 0.34 C-0.8 0.26 -0.5 0.42 -0.1 0.34 C0.3 0.26 0.7 0.42 1.1 0.32 L1.1 1.1 L-1.1 1.1 Z'],
    ['w5', 90, 'M-0.05 -0.84 L0.02 -0.84 L0.02 0.4 L-0.05 0.4 Z'],
    ['w0', 74, 'M0.06 -0.78 C0.3 -0.56 0.42 -0.36 0.5 -0.16 L0.06 -0.2 Z'],
    ['w1', 60, 'M0.06 -0.18 L0.51 -0.14 C0.6 0.04 0.62 0.12 0.62 0.24 L0.06 0.24 Z'],
    ['d0', 110, 'M-0.09 -0.7 C-0.2 -0.4 -0.38 -0.12 -0.6 0.06 L-0.09 0.02 Z'],
    ['w1', 124, 'M-0.09 0.05 L-0.62 0.08 C-0.68 0.16 -0.7 0.2 -0.74 0.24 L-0.09 0.24 Z'],
    ['d0', 0, 'M0.02 -0.92 L0.3 -0.86 L0.02 -0.79 Z'],
    ['w4', 0, 'M-0.74 0.33 L0.76 0.31 C0.68 0.5 0.6 0.58 0.5 0.66 L-0.5 0.66 C-0.62 0.58 -0.7 0.46 -0.74 0.33 Z'],
    ['w2', 0, 'M-0.74 0.33 L0.76 0.31 L0.71 0.41 L-0.7 0.42 Z'],
    ['w1', 6, 'M-1.1 0.56 C-0.86 0.46 -0.64 0.68 -0.36 0.6 C-0.08 0.52 0.1 0.7 0.4 0.62 C0.7 0.54 0.86 0.66 1.1 0.58 L1.1 0.68 C0.86 0.76 0.7 0.64 0.4 0.72 C0.1 0.8 -0.08 0.62 -0.36 0.7 C-0.64 0.78 -0.86 0.56 -1.1 0.66 Z'],
    ['d1', -5, 'M-1.1 0.82 C-0.7 0.72 -0.4 0.92 0 0.82 C0.4 0.72 0.7 0.92 1.1 0.82 L1.1 1.1 L-1.1 1.1 Z'],
    ['w5', 0, 'M-0.86 -0.5 Q-0.76 -0.62 -0.66 -0.5 Q-0.56 -0.62 -0.46 -0.5 Q-0.56 -0.55 -0.66 -0.43 Q-0.76 -0.55 -0.86 -0.5 Z'],
  ]),
  // Fish
  scene([
    ['d1', 80, 'M-0.96 1.1 C-1 0.7 -0.76 0.5 -0.88 0.2 C-0.62 0.5 -0.86 0.74 -0.74 1.1 Z'],
    ['d1', 95, 'M0.7 1.1 C0.9 0.8 0.66 0.66 0.86 0.4 C1 0.7 0.86 0.84 0.94 1.1 Z'],
    ['d0', 150, 'M0.48 -0.02 C0.7 -0.4 0.86 -0.5 1 -0.52 C0.94 -0.3 0.9 -0.14 0.9 0.02 L0.5 0.02 Z'],
    ['d0', 30, 'M0.48 0.06 C0.7 0.44 0.86 0.54 1 0.56 C0.94 0.34 0.9 0.18 0.9 0.02 L0.5 0.02 Z'],
    ['w4', 60, 'M-0.4 -0.38 C-0.2 -0.78 0.16 -0.74 0.34 -0.62 C0.26 -0.5 0.26 -0.38 0.28 -0.28 Z'],
    ['w4', 120, 'M-0.22 0.42 C-0.12 0.66 0.06 0.7 0.2 0.64 C0.14 0.54 0.14 0.44 0.16 0.36 Z'],
    ['w2', 90, 'M-0.92 0.02 C-0.8 -0.3 -0.6 -0.46 -0.44 -0.5 C-0.32 -0.2 -0.32 0.22 -0.44 0.5 C-0.62 0.46 -0.82 0.3 -0.92 0.02 Z'],
    ['w1', 0, 'M-0.44 -0.5 C-0.36 -0.52 -0.28 -0.52 -0.2 -0.52 C-0.08 -0.2 -0.08 0.22 -0.2 0.52 C-0.28 0.53 -0.36 0.52 -0.44 0.5 C-0.32 0.22 -0.32 -0.2 -0.44 -0.5 Z'],
    ['w3', 35, 'M-0.2 -0.52 C-0.1 -0.5 0 -0.48 0.08 -0.44 C0.18 -0.16 0.18 0.2 0.08 0.45 C0 0.49 -0.1 0.52 -0.2 0.52 C-0.08 0.22 -0.08 -0.2 -0.2 -0.52 Z'],
    ['w1', 0, 'M0.08 -0.44 C0.16 -0.4 0.22 -0.36 0.3 -0.3 C0.38 -0.1 0.38 0.12 0.3 0.32 C0.22 0.38 0.16 0.42 0.08 0.45 C0.18 0.2 0.18 -0.16 0.08 -0.44 Z'],
    ['w3', -35, 'M0.3 -0.3 C0.4 -0.22 0.48 -0.12 0.54 0.02 C0.48 0.14 0.4 0.24 0.3 0.32 C0.38 0.12 0.38 -0.1 0.3 -0.3 Z'],
    ['w0', 0, disc(-0.62, -0.08, 0.11)],
    ['w5', 0, disc(-0.64, -0.08, 0.055)],
    ['w0', 0, disc(-0.92, -0.5, 0.07)],
    ['w0', 0, disc(-0.78, -0.76, 0.05)],
  ]),
  // Vase of tulips
  scene([
    ['w3', 0, 'M-1.1 0.72 L1.1 0.72 L1.1 1.1 L-1.1 1.1 Z'],
    ['d1', 90, 'M-0.03 -0.4 L0.03 -0.4 L0.03 0.2 L-0.03 0.2 Z'],
    ['d1', 70, 'M-0.44 -0.24 C-0.3 0 -0.1 0.1 -0.04 0.24 L0.02 0.2 C-0.06 0.02 -0.26 -0.08 -0.38 -0.28 Z'],
    ['d1', 110, 'M0.44 -0.24 C0.3 0 0.1 0.1 0.04 0.24 L-0.02 0.2 C0.06 0.02 0.26 -0.08 0.38 -0.28 Z'],
    ...leaves('d1', 'd1', -0.02, 0.18, 0.74, -168),
    ...leaves('d1', 'd1', 0.02, 0.18, 0.74, -12),
    ['d0', 100, 'M-0.2 -0.86 L-0.08 -0.68 L0 -0.92 L0 -0.36 C-0.2 -0.36 -0.26 -0.6 -0.2 -0.86 Z'],
    ['w2', 80, 'M0.2 -0.86 L0.08 -0.68 L0 -0.92 L0 -0.36 C0.2 -0.36 0.26 -0.6 0.2 -0.86 Z'],
    ['d3', 60, 'M-0.74 -0.56 L-0.6 -0.46 L-0.58 -0.7 L-0.42 -0.24 C-0.6 -0.18 -0.74 -0.34 -0.74 -0.56 Z'],
    ['w1', 30, 'M-0.34 -0.62 L-0.44 -0.48 L-0.58 -0.7 L-0.42 -0.24 C-0.28 -0.28 -0.26 -0.46 -0.34 -0.62 Z'],
    ['d3', 120, 'M0.74 -0.56 L0.6 -0.46 L0.58 -0.7 L0.42 -0.24 C0.6 -0.18 0.74 -0.34 0.74 -0.56 Z'],
    ['w1', 150, 'M0.34 -0.62 L0.44 -0.48 L0.58 -0.7 L0.42 -0.24 C0.28 -0.28 0.26 -0.46 0.34 -0.62 Z'],
    ['w5', 90, 'M-0.2 0.18 L0 0.18 L0 0.88 L-0.18 0.88 C-0.4 0.7 -0.36 0.44 -0.2 0.3 Z'],
    ['w4', 60, 'M0.2 0.18 L0 0.18 L0 0.88 L0.18 0.88 C0.4 0.7 0.36 0.44 0.2 0.3 Z'],
    ['w1', 0, 'M-0.32 0.54 L0 0.42 L0.32 0.54 L0 0.68 Z'],
  ]),
  // Mountains under the moon
  scene([
    ['w0', 20, disc(0.46, -0.56, 0.24)],
    ['w3', 70, 'M-1.1 0.2 L-0.72 -0.24 L-0.62 0.5 L-1.1 0.5 Z'],
    ['w4', 110, 'M-0.72 -0.24 L-0.3 0.3 L-0.62 0.5 Z'],
    ['w2', 60, 'M-0.62 0.5 L-0.12 -0.66 L0.04 0.5 Z'],
    ['w5', 118, 'M-0.12 -0.66 L0.44 0.24 L0.42 0.5 L0.04 0.5 Z'],
    ['w0', 60, 'M-0.12 -0.66 L-0.3 -0.24 L-0.18 -0.32 L-0.1 -0.2 L-0.06 -0.4 Z'],
    ['w1', 118, 'M-0.12 -0.66 L-0.06 -0.4 L0.02 -0.26 L0.1 -0.32 Z'],
    ['w3', 60, 'M0.24 0.5 L0.66 -0.12 L0.72 0.5 Z'],
    ['w4', 120, 'M0.66 -0.12 L1.1 0.36 L1.1 0.5 L0.72 0.5 Z'],
    ['d2', 0, 'M-1.1 0.5 L1.1 0.5 L1.1 1.1 L-1.1 1.1 Z'],
    ['w1', 0, 'M0.16 0.6 L0.76 0.6 L0.66 0.68 L0.26 0.68 Z'],
    ['w1', 0, 'M0.3 0.76 L0.62 0.76 L0.54 0.83 L0.38 0.83 Z'],
    ['d1', 90, 'M-0.92 0.9 L-0.7 0.2 L-0.7 0.9 Z'],
    ['w5', 90, 'M-0.48 0.9 L-0.7 0.2 L-0.7 0.9 Z'],
    ['d1', 90, 'M-0.58 0.98 L-0.4 0.44 L-0.4 0.98 Z'],
    ['w5', 90, 'M-0.22 0.98 L-0.4 0.44 L-0.4 0.98 Z'],
  ]),
  // Owl
  scene([
    ['w4', 4, 'M-1.1 0.66 C-0.4 0.58 0.3 0.74 1.1 0.6 L1.1 0.74 C0.3 0.88 -0.4 0.72 -1.1 0.8 Z'],
    ...leaves('d1', 'd1', 0.7, 0.66, 0.4, -70),
    ...leaves('d1', 'd1', -0.76, 0.72, 0.38, -110),
    ['w3', 100, 'M-0.06 0.6 L0.2 0.6 L0.12 1 L0 1.06 Z'],
    ['w3', 90, 'M-0.42 -0.76 C-0.2 -0.64 0.2 -0.64 0.42 -0.76 C0.5 -0.5 0.52 0 0.48 0.3 C0.42 0.6 0.2 0.72 0 0.72 C-0.2 0.72 -0.42 0.6 -0.48 0.3 C-0.52 0 -0.5 -0.5 -0.42 -0.76 Z'],
    ['w1', 90, 'M0 -0.08 C0.2 -0.08 0.32 0.1 0.3 0.34 C0.26 0.6 0.12 0.7 0 0.7 C-0.12 0.7 -0.26 0.6 -0.3 0.34 C-0.32 0.1 -0.2 -0.08 0 -0.08 Z'],
    ['w4', 0, 'M-0.2 0.14 L-0.1 0.26 L0 0.14 L0.1 0.26 L0.2 0.14 L0.2 0.2 L0.1 0.33 L0 0.21 L-0.1 0.33 L-0.2 0.2 Z'],
    ['w4', 0, 'M-0.18 0.38 L-0.09 0.49 L0 0.38 L0.09 0.49 L0.18 0.38 L0.18 0.44 L0.09 0.56 L0 0.45 L-0.09 0.56 L-0.18 0.44 Z'],
    ['w5', 75, 'M-0.47 -0.1 C-0.3 0.06 -0.26 0.4 -0.36 0.62 C-0.6 0.46 -0.58 0.1 -0.47 -0.1 Z'],
    ['w5', 105, 'M0.47 -0.1 C0.3 0.06 0.26 0.4 0.36 0.62 C0.6 0.46 0.58 0.1 0.47 -0.1 Z'],
    ['w1', 45, disc(-0.21, -0.36, 0.21)],
    ['w1', 135, disc(0.21, -0.36, 0.21)],
    ['d3', 0, disc(-0.19, -0.36, 0.13)],
    ['d3', 0, disc(0.19, -0.36, 0.13)],
    ['w5', 0, disc(-0.18, -0.36, 0.07)],
    ['w5', 0, disc(0.18, -0.36, 0.07)],
    ['d0', 90, 'M-0.08 -0.28 L0.08 -0.28 L0 -0.08 Z'],
  ]),
  // Tree of diamonds
  scene([
    ['d1', 0, 'M-1.1 0.76 C-0.4 0.6 0.4 0.6 1.1 0.76 L1.1 1.1 L-1.1 1.1 Z'],
    ['w4', 90, 'M-0.08 0.72 C-0.02 0.3 -0.06 0 -0.02 -0.5 L0.04 -0.5 C0.04 0 0.02 0.3 0.12 0.72 Z'],
    ['w4', 60, 'M0 0.3 L0.44 -0.14 L0.48 -0.1 L0.02 0.4 Z'],
    ['w4', 120, 'M0 0.18 L-0.44 -0.24 L-0.48 -0.2 L-0.02 0.28 Z'],
    ...([[0, -0.72], [-0.3, -0.5], [0.3, -0.48], [-0.56, -0.28], [0.58, -0.22], [0, -0.32], [-0.28, -0.12], [0.3, -0.06], [-0.62, 0.12], [0.62, 0.18]] as const).flatMap(([x, y], i): Part[] => [
      [i % 3 === 0 ? 'd0' : i % 3 === 1 ? 'w2' : 'd3', 65, `M${x} ${y - 0.21} L${x} ${y + 0.21} L${x - 0.14} ${y} Z`],
      [i % 3 === 0 ? 'w4' : i % 3 === 1 ? 'w3' : 'w1', 115, `M${x} ${y - 0.21} L${x} ${y + 0.21} L${x + 0.14} ${y} Z`],
    ]),
  ]),
  // Swan
  scene([
    ['w1', 0, disc(0.6, -0.56, 0.18)],
    ['d2', 2, 'M-1.1 0.4 C-0.4 0.32 0.4 0.32 1.1 0.4 L1.1 1.1 L-1.1 1.1 Z'],
    ['d1', 88, 'M0.8 0.46 C0.74 0.1 0.78 -0.16 0.9 -0.36 L0.93 -0.34 C0.84 -0.1 0.84 0.14 0.87 0.46 Z'],
    ['w4', 90, 'M0.86 -0.42 C0.94 -0.44 0.98 -0.3 0.94 -0.16 C0.88 -0.12 0.82 -0.3 0.86 -0.42 Z'],
    ['w0', 70, 'M-0.36 0.2 C-0.14 -0.1 -0.42 -0.26 -0.4 -0.48 C-0.38 -0.62 -0.5 -0.62 -0.56 -0.54 C-0.6 -0.46 -0.66 -0.44 -0.72 -0.46 C-0.72 -0.72 -0.42 -0.86 -0.28 -0.66 C-0.14 -0.44 -0.06 -0.24 -0.16 0 L-0.1 0.2 Z'],
    ['d0', 10, 'M-0.6 -0.58 L-0.88 -0.4 L-0.7 -0.44 C-0.64 -0.44 -0.6 -0.48 -0.58 -0.52 Z'],
    ['w5', 0, disc(-0.5, -0.64, 0.035)],
    ['w0', 12, 'M-0.44 0.18 C-0.1 -0.04 0.4 0 0.78 -0.08 C0.74 0.36 0.4 0.62 0 0.62 C-0.36 0.62 -0.52 0.42 -0.44 0.18 Z'],
    ['w1', 28, 'M-0.12 0.2 C0.06 -0.12 0.4 -0.22 0.8 -0.24 C0.72 0.14 0.5 0.36 0.2 0.4 C0 0.42 -0.14 0.34 -0.12 0.2 Z'],
    ['w2', 40, 'M0.1 0.28 C0.24 0.06 0.46 -0.02 0.72 -0.06 C0.62 0.2 0.42 0.34 0.1 0.28 Z'],
    ['w1', 0, 'M-0.8 0.74 L-0.1 0.7 L0.7 0.74 L-0.1 0.79 Z'],
    ['w1', 0, 'M-0.4 0.88 L0.3 0.85 L0.9 0.88 L0.3 0.92 Z'],
  ]),
];

function woodOf(shop: Shop, name: string, dye: number): string {
  const index = Number(name.slice(1));
  // Leaves stay green and water blue; the other dyes change from panel to panel.
  if (name[0] === 'd') return shop.dyed[index === 1 || index === 2 ? index : (index + dye * 3) % 6 < 3 ? 0 : 3];
  return shop.woods[index];
}

/** A picture on a sunburst or book-matched ground that fills the square from -1.1 to 1.1. */
function drawScene(shop: Shop, picture: Scene, ground: number, dye: number) {
  const { woods } = shop;
  const pale = [woods[1], lerpColor(woods[1], woods[0], 0.6), lerpColor(woods[1], woods[2], 0.35)];
  if (ground < 0.55) {
    const rays = 15;
    for (let i = 0; i < rays; i++) {
      const [a, b] = [Math.PI + (i / rays) * Math.PI, Math.PI + ((i + 1) / rays) * Math.PI];
      facet(shop, pale[(i * 2) % 3], (a + b) / 2, [[0, 1.0], [Math.cos(a) * 2.6, 1 + Math.sin(a) * 2.6], [Math.cos(b) * 2.6, 1 + Math.sin(b) * 2.6]]);
    }
  } else {
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
      facet(shop, pale[sx === sy ? 0 : 2], Math.atan2(sy, sx) + 0.25 * sx * sy, [[0, 0], [sx * 1.2, 0], [sx * 1.2, sy * 1.2], [0, sy * 1.2]]);
    }
  }
  for (const { wood, angle, form } of picture) piece(shop, woodOf(shop, wood, dye), angle, form.box, form.trace);
}

// ── Stars and fields of diamonds ────────────────────────────────────────────

/** A star whose points are split into a light and a dark wedge. */
function drawStar(shop: Shop, points: number, reach: number, waist: number, tones: readonly [string, string], turn: number) {
  for (let i = 0; i < points; i++) {
    const a = turn + (i / points) * TAU;
    const tip = polar(a, reach);
    facet(shop, tones[0], a - 0.12, [[0, 0], polar(a - Math.PI / points, waist), tip]);
    facet(shop, tones[1], a + 0.12, [[0, 0], polar(a + Math.PI / points, waist), tip]);
  }
}

/** A geometric design in the circle of radius 1. */
function drawStarwork(shop: Shop, kind: number, dye: number, spin: number) {
  const { woods, dyed } = shop;
  const color = (i: number) => dyed[(i + dye) % dyed.length];
  if (kind < 0.36) {
    // Compass
    const rays = 32;
    for (let i = 0; i < rays; i++) {
      const [a, b] = [(i / rays) * TAU, ((i + 1) / rays) * TAU];
      facet(shop, i % 2 === 0 ? woods[1] : woods[2], (a + b) / 2, [[0, 0], polar(a, 1.06), polar(b, 1.06)]);
    }
    drawStar(shop, 8, 0.78, 0.3, [color(0), woods[4]], Math.PI / 8);
    drawStar(shop, 8, 0.96, 0.26, [woods[0], woods[5]], 0);
    piece(shop, color(1), 0.6, [0, 0, 0.15], (ctx) => ctx.arc(0, 0, 0.14, 0, TAU));
  } else if (kind < 0.7) {
    // Rosette of diamonds
    const count = spin < 0.5 ? 8 : 12;
    piece(shop, woods[1], 0.4, [0, 0, 1.06], (ctx) => ctx.arc(0, 0, 1.06, 0, TAU));
    const rings = [[0, 0.42, 0.2], [0.21, 0.76, 0.5], [0.52, 1.0, 0.8]] as const;
    rings.forEach(([inner, outer, waist], ring) => {
      for (let i = 0; i < count; i++) {
        const a = ((i + (ring % 2) / 2) / count) * TAU;
        const half = Math.PI / count;
        const [left, right] = [polar(a - half, waist), polar(a + half, waist)];
        const [from, tip] = [polar(a, inner), polar(a, outer)];
        facet(shop, ring === 1 ? woods[5] : color(ring), a - 0.5, [from, left, tip]);
        facet(shop, ring === 1 ? woods[3] : lerpColor(color(ring), woods[0], 0.45), a + 0.5, [from, right, tip]);
      }
    });
  } else {
    // Tumbling blocks
    const s = 0.2;
    const [w, h] = [s * Math.sqrt(3), s];
    ctxClip(shop.ctx, (ctx) => ctx.arc(0, 0, 1.06, 0, TAU), () => {
      for (let row = -5; row <= 5; row++) {
        for (let col = -4; col <= 4; col++) {
          const [x, y] = [(col + (row & 1) / 2) * w, row * h * 1.5];
          if (Math.hypot(x, y) > 1.32) continue;
          facet(shop, woods[0], 0, [[x, y - h], [x + w / 2, y - h / 2], [x, y], [x - w / 2, y - h / 2]]);
          facet(shop, (row + col * 2 + 40) % 5 === 0 ? color(0) : woods[2], 1.05, [[x - w / 2, y - h / 2], [x, y], [x, y + h], [x - w / 2, y + h / 2]]);
          facet(shop, woods[4], 2.1, [[x + w / 2, y - h / 2], [x, y], [x, y + h], [x + w / 2, y + h / 2]]);
        }
      }
    });
  }
}

function ctxClip(ctx: Ctx, trace: Trace, draw: () => void) {
  ctx.save();
  ctx.beginPath();
  trace(ctx);
  ctx.clip();
  draw();
  ctx.restore();
}

/** A band of diamonds or teeth from (0, 0) to (long, 0), `deep` high, laid in the current direction. */
function drawBand(shop: Shop, long: number, deep: number, kind: number, tones: readonly string[]) {
  const count = Math.max(2, Math.round(long / (deep * (kind < 0.7 ? 1.7 : 0.9))));
  const step = long / count;
  facet(shop, tones[0], 0, [[0, 0], [long, 0], [long, deep], [0, deep]]);
  for (let i = 0; i < count; i++) {
    const x = i * step;
    if (kind < 0.4) {
      facet(shop, tones[1], 0.6, [[x, deep / 2], [x + step / 2, 0], [x + step / 2, deep]]);
      facet(shop, tones[2], 2.4, [[x + step, deep / 2], [x + step / 2, 0], [x + step / 2, deep]]);
    } else if (kind < 0.7) {
      facet(shop, tones[1], 1.2, [[x, deep], [x + step / 2, 0], [x + step, deep]]);
    } else {
      facet(shop, tones[1 + (i % 2)], i % 2 ? 0.8 : 2.3, [[x + step * 0.5, 0], [x + step * 1.2, 0], [x + step * 0.5, deep], [x - step * 0.2, deep]]);
    }
  }
}

// ── Furniture ───────────────────────────────────────────────────────────────

interface Plan {
  picture: Scene | null;
  star: number;
  ground: number;
  band: number;
  dye: number;
  frame: number;
}

/** `half` is the side of the square that just holds the design: pictures fill a square, stars a circle. */
function drawDesign(shop: Shop, plan: Plan, half: number) {
  const { ctx } = shop;
  ctx.save();
  ctx.scale(half, half);
  const inner = { ...shop, scale: shop.scale * half };
  if (plan.picture) drawScene(inner, plan.picture, plan.ground, plan.dye);
  else drawStarwork(inner, plan.star, plan.dye, plan.ground);
  ctx.restore();
}

const at = (shop: Shop, size: number): Shop => ({ ...shop, scale: shop.scale * size });

/** Round table top seen from above, radius 1. */
function drawTable(base: Shop, plan: Plan) {
  const { ctx, woods, dyed, dark, shade } = base;
  const rim = woods[plan.frame < 0.5 ? 5 : 3];
  ctx.fillStyle = withAlpha(shade, 0.35);
  ctx.beginPath();
  ctx.arc(0.05, 0.1, 1.02, 0, TAU);
  ctx.fill();
  ctx.fillStyle = lerpColor(rim, dark, 0.5);
  ctx.beginPath();
  ctx.arc(0, 0.035, 1, 0, TAU);
  ctx.fill();
  const wedges = 24;
  for (let i = 0; i < wedges; i++) {
    const [a, b] = [(i / wedges) * TAU, ((i + 1) / wedges) * TAU];
    const mid = (a + b) / 2;
    piece(base, i % 2 ? rim : lerpColor(rim, woods[2], 0.2), mid, [Math.cos(mid) * 0.93, Math.sin(mid) * 0.93, 0.15], (c) => {
      c.arc(0, 0, 1, a, b);
      c.arc(0, 0, 0.86, b, a, true);
      c.closePath();
    });
  }
  const teeth = 28;
  piece(base, woods[0], 0, [0, 0, 0.86], (c) => c.arc(0, 0, 0.86, 0, TAU));
  const tones = [dyed[plan.dye % dyed.length], woods[4]];
  for (let i = 0; i < teeth; i++) {
    const [a, mid, b] = [i, i + 0.5, i + 1].map((v) => (v / teeth) * TAU);
    if (plan.band < 0.5) {
      facet(base, tones[0], mid + 0.6, [polar(a, 0.79), polar(mid, 0.72), polar(mid, 0.86)]);
      facet(base, tones[1], mid - 0.6, [polar(b, 0.79), polar(mid, 0.72), polar(mid, 0.86)]);
    } else facet(base, tones[i % 2], mid, [polar(a, 0.72), polar(mid, 0.86), polar(b, 0.72)]);
  }
  ctxClip(ctx, (c) => c.arc(0, 0, 0.72, 0, TAU), () => drawDesign(base, plan, plan.picture ? 0.66 : 0.68));
  ctx.strokeStyle = woods[5];
  ctx.lineWidth = 0.018;
  ctx.beginPath();
  ctx.arc(0, 0, 0.72, 0, TAU);
  ctx.stroke();
}

/** Box seen from the front and above: the lid with its picture, and the front with a lock. */
function drawBox(base: Shop, plan: Plan, w: number, h: number) {
  const { ctx, woods, dyed, light, dark, shade } = base;
  const [frame, edge] = plan.frame < 0.5 ? [woods[4], woods[1]] : [woods[2], woods[5]];
  const deep = 0.27;
  ctx.fillStyle = withAlpha(shade, 0.35);
  ctx.beginPath();
  ctx.roundRect(-w + 0.06, -h + 0.1, w * 2 + 0.03, h * 2 + deep + 0.04, 0.05);
  ctx.fill();
  ctx.fillStyle = dark;
  for (const x of [-w + 0.05, w - 0.2]) ctx.fillRect(x, h + deep - 0.02, 0.15, 0.06);
  const front = lerpColor(frame, dark, 0.3);
  facet(base, front, 0, [[-w, h], [w, h], [w, h + deep], [-w, h + deep]]);
  ctx.save();
  ctx.translate(-w + 0.05, h + 0.09);
  drawBand(base, w * 2 - 0.1, 0.13, plan.band, [lerpColor(edge, dark, 0.2), lerpColor(dyed[plan.dye % dyed.length], dark, 0.2), front]);
  ctx.restore();
  ctx.fillStyle = withAlpha(dark, 0.6);
  ctx.fillRect(-w, h + 0.05, w * 2, 0.014);
  // Frame of the lid, mitred at the corners
  const b = 0.16;
  facet(base, frame, 0, [[-w, -h], [w, -h], [w - b, -h + b], [-w + b, -h + b]]);
  facet(base, frame, 0, [[-w, h], [w, h], [w - b, h - b], [-w + b, h - b]]);
  facet(base, frame, Math.PI / 2, [[-w, -h], [-w + b, -h + b], [-w + b, h - b], [-w, h]]);
  facet(base, frame, Math.PI / 2, [[w, -h], [w - b, -h + b], [w - b, h - b], [w, h]]);
  const [iw, ih] = [w - b, h - b];
  const deepBand = 0.13;
  const tones = [edge, dyed[plan.dye % dyed.length], woods[plan.frame < 0.5 ? 5 : 3]];
  for (const [x, y, turn, long] of [[-iw, -ih, 0, iw * 2], [iw, ih, Math.PI, iw * 2], [iw, -ih + deepBand, Math.PI / 2, ih * 2 - deepBand * 2], [-iw, ih - deepBand, -Math.PI / 2, ih * 2 - deepBand * 2]] as const) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    drawBand(base, long, deepBand, plan.band, tones);
    ctx.restore();
  }
  const [pw, ph] = [iw - deepBand, ih - deepBand];
  ctxClip(ctx, (c) => c.rect(-pw, -ph, pw * 2, ph * 2), () => {
    if (!plan.picture) facet(base, woods[1], 0.3, [[-pw, -ph], [pw, -ph], [pw, ph], [-pw, ph]]);
    if (!plan.picture) {
      // Fans fill the corners round the star
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
        const from = Math.atan2(-sy, -sx) - Math.PI / 4;
        for (let i = 0; i < 5; i++) {
          const [p, q] = [polar(from + (i / 5) * (Math.PI / 2), 0.42), polar(from + ((i + 1) / 5) * (Math.PI / 2), 0.42)];
          facet(base, i % 2 ? woods[3] : dyed[plan.dye % dyed.length], from + (i / 5) * 1.57, [[sx * pw, sy * ph], [sx * pw + p[0], sy * ph + p[1]], [sx * pw + q[0], sy * ph + q[1]]]);
        }
      }
      ctx.save();
      ctxClip(ctx, (c) => c.arc(0, 0, Math.min(pw, ph) * 0.98, 0, TAU), () => drawDesign(base, plan, Math.min(pw, ph) * 0.94));
      ctx.restore();
    } else drawDesign(base, plan, Math.max(pw, ph) * 0.96);
  });
  ctx.strokeStyle = dark;
  ctx.lineWidth = Math.max(0.012, 0.8 / base.scale);
  ctx.strokeRect(-pw, -ph, pw * 2, ph * 2);
  // Lock plate with a keyhole
  const metal = lerpColor(light, woods[2], 0.4);
  ctx.fillStyle = metal;
  ctx.beginPath();
  ctx.moveTo(-0.075, h - 0.03);
  ctx.lineTo(0.075, h - 0.03);
  ctx.lineTo(0.075, h + 0.11);
  ctx.quadraticCurveTo(0.06, h + 0.19, 0, h + 0.21);
  ctx.quadraticCurveTo(-0.06, h + 0.19, -0.075, h + 0.11);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = dark;
  ctx.beginPath();
  ctx.arc(0, h + 0.085, 0.025, 0, TAU);
  ctx.rect(-0.01, h + 0.085, 0.02, 0.06);
  ctx.fill();
}

/** Eight-sided tray with a raised rim and two handles. */
function drawTray(base: Shop, plan: Plan, w: number, h: number) {
  const { ctx, woods, dyed, light, dark, shade } = base;
  const cut = 0.26;
  const octagon = (grow: number): Dot[] => {
    const [a, b, c] = [w + grow, h + grow, cut + grow * 0.41];
    return [[-a + c, -b], [a - c, -b], [a, -b + c], [a, b - c], [a - c, b], [-a + c, b], [-a, b - c], [-a, -b + c]];
  };
  const outer = octagon(0);
  const inner = octagon(-0.13);
  const trace = (points: readonly Dot[], dx = 0, dy = 0) => {
    ctx.beginPath();
    points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x + dx, y + dy) : ctx.lineTo(x + dx, y + dy)));
    ctx.closePath();
  };
  const rim = woods[plan.frame < 0.5 ? 3 : 5];
  // Handles
  for (const side of [-1, 1]) {
    for (const [color, dy, line] of [[withAlpha(shade, 0.35), 0.07, 0.09], [dark, 0, 0.1], [lerpColor(light, woods[2], 0.45), 0, 0.065]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = line;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(side * w * 0.98, -0.24 + dy);
      ctx.bezierCurveTo(side * (w + 0.24), -0.26 + dy, side * (w + 0.24), 0.26 + dy, side * w * 0.98, 0.24 + dy);
      ctx.stroke();
    }
  }
  trace(outer, 0.05, 0.1);
  ctx.fillStyle = withAlpha(shade, 0.35);
  ctx.fill();
  for (let i = 0; i < 8; i++) {
    const j = (i + 1) % 8;
    const angle = Math.atan2(outer[j][1] - outer[i][1], outer[j][0] - outer[i][0]);
    facet(base, i > 6 || i < 2 ? lerpColor(rim, light, 0.16) : i > 2 && i < 6 ? lerpColor(rim, dark, 0.2) : rim, angle, [outer[i], outer[j], inner[j], inner[i]]);
  }
  ctx.save();
  trace(inner);
  ctx.clip();
  facet(base, woods[1], 0.1, inner);
  const color = dyed[plan.dye % dyed.length];
  if (plan.picture) drawDesign(base, plan, Math.max(w, h) * 0.9);
  else {
    // Field of diamonds round a star
    const [dw, dh] = [0.23, 0.36];
    for (let row = -7; row <= 7; row++) {
      for (let col = -9; col <= 9; col++) {
        if ((row + col) & 1) continue;
        const [x, y] = [(col * dw) / 2, (row * dh) / 2];
        if (Math.abs(x) > w + 0.1 || Math.abs(y) > h + 0.15) continue;
        const special = (((row - col) / 2 + 60) % 3 | 0) === 0;
        facet(base, special ? color : woods[1], 1.1, [[x, y - dh / 2], [x, y + dh / 2], [x - dw / 2, y]]);
        facet(base, special ? woods[5] : woods[3], 2.0, [[x, y - dh / 2], [x, y + dh / 2], [x + dw / 2, y]]);
      }
    }
    const r = Math.min(w, h) * 0.72;
    ctxClip(ctx, (c) => c.arc(0, 0, r, 0, TAU), () => drawDesign(base, { ...plan, star: plan.star * 0.7 }, r * 0.97));
    ctx.strokeStyle = woods[5];
    ctx.lineWidth = 0.03;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, TAU);
    ctx.stroke();
  }
  // Shadow of the rim
  trace(inner);
  ctx.strokeStyle = withAlpha(dark, 0.4);
  ctx.lineWidth = 0.07;
  ctx.stroke();
  ctx.restore();
}

/** Small tile with a star. */
function drawCoaster(base: Shop, plan: Plan) {
  const { ctx, woods, shade } = base;
  const sides = plan.frame < 0.5 ? 6 : 8;
  const ring = (r: number) => Array.from({ length: sides }, (_, i) => polar(((i + 0.5) / sides) * TAU, r));
  const [outer, inner] = [ring(1), ring(0.84)];
  ctx.fillStyle = withAlpha(shade, 0.35);
  ctx.beginPath();
  outer.forEach(([x, y]) => ctx.lineTo(x + 0.08, y + 0.14));
  ctx.fill();
  outer.forEach((point, i) => {
    const j = (i + 1) % sides;
    facet(base, woods[plan.band < 0.5 ? 4 : 2], Math.atan2(outer[j][1] - point[1], outer[j][0] - point[0]), [point, outer[j], inner[j], inner[i]]);
  });
  facet(base, woods[1], 0.5, inner);
  ctxClip(ctx, (c) => c.arc(0, 0, 0.77, 0, TAU), () => drawDesign(base, { ...plan, picture: null, star: plan.star * 0.7 }, 0.74));
}

function drawKnife({ ctx, light, dark, shade, woods }: Shop, handle: string) {
  const body = () => {
    ctx.beginPath();
    ctx.moveTo(-0.13, 0);
    ctx.bezierCurveTo(-0.2, 0.3, -0.12, 0.7, -0.15, 0.95);
    ctx.quadraticCurveTo(0, 1.08, 0.15, 0.95);
    ctx.bezierCurveTo(0.12, 0.7, 0.2, 0.3, 0.13, 0);
    ctx.closePath();
  };
  const blade = () => {
    ctx.beginPath();
    ctx.moveTo(-0.075, -0.1);
    ctx.lineTo(-0.075, -0.66);
    ctx.lineTo(0.075, -0.98);
    ctx.lineTo(0.075, -0.1);
    ctx.closePath();
  };
  ctx.save();
  ctx.translate(0.07, 0.11);
  ctx.fillStyle = withAlpha(shade, 0.35);
  body();
  ctx.fill();
  blade();
  ctx.fill();
  ctx.restore();
  ctx.strokeStyle = dark;
  ctx.lineWidth = 0.025;
  ctx.lineJoin = 'round';
  blade();
  ctx.fillStyle = lerpColor(light, dark, 0.22);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = light;
  ctx.beginPath();
  ctx.moveTo(-0.075, -0.66);
  ctx.lineTo(0.075, -0.98);
  ctx.lineTo(0.075, -0.86);
  ctx.lineTo(-0.075, -0.54);
  ctx.fill();
  body();
  ctx.fillStyle = handle;
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = lerpColor(handle, light, 0.45);
  ctx.beginPath();
  ctx.ellipse(-0.06, 0.45, 0.035, 0.36, 0.04, 0, TAU);
  ctx.fill();
  ctx.beginPath();
  ctx.roundRect(-0.12, -0.14, 0.24, 0.2, 0.04);
  ctx.fillStyle = lerpColor(woods[2], light, 0.35);
  ctx.fill();
  ctx.stroke();
}

/** Offcuts of veneer that wait for their place. */
function drawOffcuts(shop: Shop, count: number) {
  const { ctx, woods, dyed, rand, shade } = shop;
  for (let i = 0; i < count; i++) {
    const [a, d, form, wood, turn, size, dyeing] = rolls(rand, 7);
    const s = mix(0.3, 0.46, size);
    const color = dyeing < 0.45 ? pick(dyed, wood) : woods[1 + Math.floor(wood * 5)];
    ctx.save();
    const spread = count === 1 ? 0 : 0.62;
    ctx.translate(Math.cos((i / count) * TAU + a) * spread * (0.6 + d * 0.5), Math.sin((i / count) * TAU + a) * spread * (0.6 + d * 0.5));
    ctx.rotate(turn * TAU);
    const parts = shape(
      form < 0.35
        ? `M0 ${-s} L${s * 0.55} 0 L0 ${s} L${-s * 0.55} 0 Z`
        : form < 0.6
          ? `M${-s} ${s * 0.4} L${s} ${s * 0.4} L${s * 0.1} ${-s * 0.6} Z`
          : form < 0.82
            ? leaf(-s, 0, s * 2, 0)
            : `M${-s} ${-s * 0.3} L${s} ${-s * 0.36} L${s * 0.9} ${s * 0.34} L${-s * 0.94} ${s * 0.3} Z`,
    );
    ctx.save();
    ctx.rotate(-turn * TAU);
    ctx.translate(0.05, 0.09);
    ctx.rotate(turn * TAU);
    ctx.fillStyle = withAlpha(shade, 0.35);
    ctx.beginPath();
    parts.trace(ctx);
    ctx.fill();
    ctx.restore();
    piece(shop, color, wood * 3, parts.box, parts.trace);
    ctx.restore();
  }
}

// scheme-mode: semantic — bg for the bench, wood tones and dyed veneers mixed from all foreground colours
export const marquetryWoodInlays: PatternGenerator = {
  name: 'marquetry-wood-inlays',
  displayName: 'Marquetry Wood Inlays',
  description:
    'Pictures and stars laid from thin veneer in diamonds and wedges: birds, pears, boats, an owl and sunbursts on boxes, round table tops and trays, each piece with its own wood grain. Inlay, intarsia, parquetry, woodwork.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const panelSize = getParam(options, paramDefs, 'panelSize');
    const grain = getParam(options, paramDefs, 'grain');
    const pictures = getParam(options, paramDefs, 'pictures');
    const granularity = getParam(options, paramDefs, 'granularity');

    const all = [bg, ...fgColors];
    const light = all.reduce((best, color) => (luminance(color) > luminance(best) ? color : best));
    const deepest = all.reduce((best, color) => (luminance(color) < luminance(best) ? color : best));
    const dark = contrastRatio(light, deepest) < 4 ? lerpColor(deepest, '#000000', 0.68) : deepest;
    const chroma = (color: string) => Math.max(...hexToRgb(color)) - Math.min(...hexToRgb(color));
    const strongest = Math.max(...fgColors.map(chroma));
    const vivid = fgColors.filter((color) => chroma(color) >= Math.max(28, strongest * 0.3));
    const middle = lerpColor(light, dark, 0.48);
    const timber = lerpColor(vivid.length > 0 ? nearestHue(vivid, 32) : middle, middle, 0.3);
    const woods = [0.06, 0.3, 0.62, 1.05, 1.45, 1.8].map((t) => (t < 1 ? lerpColor(light, timber, t) : lerpColor(timber, dark, t - 1)));
    const others = vivid.length > 1 ? withoutColor(vivid, nearestHue(vivid, 32)) : [timber];
    // Dyed wood keeps some of the timber's own colour.
    const dyed = [4, 130, 215, 285].map((hue, i) => {
      const near = nearestHue(others, hue);
      return others.length > 1 ? lerpColor(near, timber, 0.14) : lerpColor(near, i % 2 ? dark : light, 0.3 + i * 0.08);
    });
    const unit = Math.min(width, height) / granularity;
    const night = contrastRatio(bg, light) > contrastRatio(bg, dark);
    const shade = lerpColor(dark, '#000000', night ? 0.6 : 0);
    const places = forkPlaces(rand);
    const first = Math.floor(places(0)() * SCENES.length);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    // Bench of wide boards
    const board = unit * 0.36;
    const seam = lerpColor(bg, night ? light : dark, 0.13);
    ctx.strokeStyle = seam;
    const reach = Math.ceil(height / 2 / board) + 1;
    for (let row = -reach; row <= reach; row++) {
      const own = places(1, row);
      ctx.lineWidth = Math.max(1, unit * 0.004);
      ctx.beginPath();
      ctx.moveTo(-width / 2, row * board);
      ctx.lineTo(width / 2, row * board);
      ctx.stroke();
      ctx.lineWidth = Math.max(0.6, unit * 0.0016);
      ctx.beginPath();
      for (let i = 1; i < 7; i++) {
        const [phase, wave] = rolls(own, 2);
        const y = (row + i / 7) * board;
        const long = unit * 0.9;
        const from = Math.floor(-width / 2 / long) * long;
        ctx.moveTo(from, y);
        for (let x = from; x < width / 2; x += long) {
          const lift = Math.sin(phase * TAU + x / long) * board * 0.1 * wave;
          ctx.bezierCurveTo(x + long * 0.35, y + lift, x + long * 0.65, y - lift, x + long, y);
        }
      }
      ctx.stroke();
    }
    ctx.restore();

    const items = tossLayout(forkRand(rand), {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.27 * panelSize, jitter: 0.05 },
        { radius: 0.215 * panelSize, jitter: 0.06 },
        { radius: 0.115 * panelSize, jitter: 0.1 },
        { radius: 0.055, jitter: 0.25 },
      ],
    });
    for (const item of [...items].reverse()) {
      const { rand: own, tier } = item;
      const [kind, asPicture, star, ground, band, dye, frame, turn, tall] = rolls(own, 9);
      const cell = [Math.floor((item.x - width / 2) / unit / 0.5), Math.floor((item.y - height / 2) / unit / 0.5)];
      const choice = (((cell[0] * 2 + cell[1] * 5 + first) % SCENES.length) + SCENES.length) % SCENES.length;
      const plan: Plan = { picture: asPicture < pictures ? SCENES[choice] : null, star, ground, band, dye: Math.floor(dye * 4), frame };
      const shop: Shop = { ctx, woods, dyed, light, dark, shade, grain, rand: own, scale: item.r };
      ctx.save();
      ctx.translate(item.x, item.y);
      if (tier < 2) {
        ctx.rotate((turn - 0.5) * 0.3);
        if (kind < 0.34) {
          ctx.scale(item.r, item.r);
          drawTable(shop, plan);
        } else if (kind < 0.7) {
          const size = item.r * 0.92;
          ctx.scale(size, size);
          ctx.translate(0, -0.12);
          drawBox(at(shop, 0.92), plan, mix(0.82, 0.98, tall), mix(0.82, 0.7, tall));
        } else {
          const size = item.r * 0.94;
          ctx.scale(size, size);
          drawTray(at(shop, 0.94), plan, 0.94, mix(0.66, 0.78, tall));
        }
      } else if (tier === 2) {
        ctx.rotate(turn * TAU);
        ctx.scale(item.r, item.r);
        if (kind < 0.5) drawCoaster(shop, plan);
        else if (kind < 0.72) drawKnife(shop, dyed[plan.dye]);
        else drawOffcuts(shop, 5);
      } else if (item.r > 5) {
        ctx.scale(item.r * 1.3, item.r * 1.3);
        drawOffcuts(at(shop, 1.3), kind < 0.6 ? 1 : 2);
      }
      ctx.restore();
    }
  },
};
