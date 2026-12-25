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
import {
  contrastingColor,
  forkPlaces,
  hasWarmth,
  nearestHue,
  traceClosedPath,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'archSize', label: 'Arch Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'clarity', label: 'Clarity (milky to clear)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'skaters', label: 'Skaters (few to many)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const wrap = (i: number, n: number) => ((i % n) + n) % n;

interface Paint {
  ink: string;
  pale: string;
  white: string;
  gold: string;
  /** From the deep core of the ice at 0 to its white rims at 1. */
  ice: (light: number) => string;
  cloths: string[];
  skins: string[];
  hair: string;
  night: boolean;
  clarity: number;
  /** How strongly the floor mirrors. */
  mirror: number;
  /** Pixels in one unit. */
  px: number;
}

// ── Shapes ──────────────────────────────────────────────────────────────────

function trace(ctx: Ctx, points: readonly Dot[], close = false) {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  if (close) ctx.closePath();
}

function poly(ctx: Ctx, color: string | CanvasGradient, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx, points, true);
  ctx.fill();
}

/** A smooth closed shape through the points. */
function soft(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  traceClosedPath(ctx, points.map(([x, y]) => ({ x, y })));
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

function disc(ctx: Ctx, x: number, y: number, rx: number, ry: number, color: string, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

function shade(ctx: Ctx, y0: number, y1: number, stops: readonly (readonly [number, string])[]) {
  const gradient = ctx.createLinearGradient(0, y0, 0, y1);
  for (const [at, color] of stops) gradient.addColorStop(at, color);
  return gradient;
}

// ── Measures of one hall: the ledge above is at 0, the floor ends at TALL ────

const TALL = 0.86;
const BAY = 0.58;
const BEAM = 0.062;
const SPRING = 0.36;
/** Where the back wall meets the floor, and where the great columns stand. */
const [HORIZON, STAND] = [0.575, 0.745];
const SHAFT = 0.068;

/** Thickness of the arch stones. */
const STONE = 0.062;

type ArchKind = 'round' | 'pointed' | 'ogee';

/** The inner line of an arch of the half width 1, from the left foot over the top to the right foot. */
function archLine(kind: ArchKind, steps: number): Dot[] {
  const half = Array.from({ length: steps / 2 + 1 }, (_, i): Dot => {
    const t = i / (steps / 2);
    if (kind === 'round') return [-Math.cos((t * Math.PI) / 2), -Math.sin((t * Math.PI) / 2)];
    if (kind === 'pointed') {
      const reach = Math.acos(0.55 / 1.55);
      return [0.55 - 1.55 * Math.cos(t * reach), -1.55 * Math.sin(t * reach) * 0.74];
    }
    const bend = t < 0.7 ? 1 - Math.cos((t / 0.7) * Math.PI * 0.42) : lerp(1 - Math.cos(Math.PI * 0.42), 1, (t - 0.7) / 0.3);
    const rise = t < 0.7 ? Math.sin((t / 0.7) * Math.PI * 0.42) * 0.86 : 0.833 + 0.27 * ((t - 0.7) / 0.3) ** 1.7;
    return [-1 + bend, -rise];
  });
  return [...half, ...half.slice(0, -1).reverse().map(([x, y]): Dot => [-x, y])];
}

/** The same line moved outwards. */
function outer(points: readonly Dot[], by: number): Dot[] {
  return points.map(([x, y], i) => {
    const [ax, ay] = points[Math.max(0, i - 1)];
    const [bx, by2] = points[Math.min(points.length - 1, i + 1)];
    const long = Math.hypot(bx - ax, by2 - ay) || 1;
    return [x + ((by2 - ay) / long) * by, y - ((bx - ax) / long) * by];
  });
}

// ── Skaters: feet on (0, 0), head at -1, they glide to the right ────────────

interface Dress {
  coat: string;
  scarf: string;
  legs: string;
  skin: string;
  hair: string;
  hat: number;
  skirt: boolean;
}

function drawSkater(ctx: Ctx, d: Dress, pose: number, paint: Paint, px: number) {
  const { ink, white } = paint;
  const dark = (color: string, t = 0.25) => lerpColor(color, ink, t);
  if (px < 14) {
    line(ctx, d.legs, 0.13, pose === 2 ? [[0, -0.4], [0, 0]] : [[-0.34, -0.06], [0, -0.42], [0.12, 0]], 'butt');
    line(ctx, d.coat, 0.26, [[0, -0.36], [0.05, -0.74]], 'butt');
    line(ctx, d.coat, 0.1, pose === 2 ? [[0.04, -0.7], [0.03, -1.12]] : [[-0.36, -0.64], [0.04, -0.68], [0.36, -0.6]], 'butt');
    disc(ctx, 0.09, -0.87, 0.115, 0.12, d.skin);
    line(ctx, d.scarf, 0.12, [[-0.03, -0.97], [0.2, -0.97]], 'butt');
    return;
  }
  const boot = contrastingColor(paint.ice(0.7), [ink, d.legs], 2);
  const leg = (points: readonly Dot[], color: string) => {
    line(ctx, color, 0.085, points);
    const [x, y] = points[points.length - 1];
    const [kx, ky] = points[points.length - 2];
    const turn = Math.atan2(y - ky, x - kx) - Math.PI / 2;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    soft(ctx, boot, [[-0.05, -0.07], [0.05, -0.07], [0.12, 0], [-0.05, 0.02]]);
    line(ctx, white, 0.02, [[-0.07, 0.045], [0.13, 0.045], [0.15, 0.025]]);
    ctx.restore();
  };
  const spin = pose === 2;
  if (spin) {
    leg([[0.02, -0.42], [0.12, -0.26], [0.02, -0.16]], dark(d.legs));
    leg([[0, -0.42], [0, -0.22], [0, -0.05]], d.legs);
  } else if (pose === 1) {
    // One leg stretched far behind
    leg([[-0.04, -0.42], [-0.28, -0.42], [-0.56, -0.46]], dark(d.legs));
    leg([[0.02, -0.42], [0.09, -0.22], [0.03, -0.05]], d.legs);
  } else {
    leg([[-0.03, -0.42], [-0.16, -0.24], [-0.36, -0.12]], dark(d.legs));
    leg([[0.03, -0.42], [0.15, -0.24], [0.12, -0.05]], d.legs);
  }
  ctx.save();
  ctx.translate(0, -0.42);
  ctx.rotate(pose === 1 ? 0.62 : spin ? 0 : 0.24);
  ctx.translate(0, 0.42);
  // Scarf that flies behind
  soft(ctx, dark(d.scarf, 0.12), [[-0.04, -0.72], [-0.24, -0.76], [-0.42, -0.68], [-0.5, -0.74], [-0.46, -0.6], [-0.24, -0.66], [-0.04, -0.64]]);
  line(ctx, dark(d.coat, 0.3), 0.075, spin ? [[-0.04, -0.68], [-0.15, -0.84], [-0.05, -1.08]] : [[-0.03, -0.66], [-0.2, -0.58], [-0.34, -0.64]]);
  if (d.skirt) soft(ctx, dark(d.coat, 0.14), [[-0.09, -0.52], [0.09, -0.52], [0.2, -0.34], [0.06, -0.3], [-0.08, -0.32], [-0.26, -0.34]]);
  soft(ctx, d.coat, [[-0.1, -0.7], [0.02, -0.74], [0.11, -0.68], [0.12, -0.5], [0.12, -0.38], [-0.12, -0.38], [-0.11, -0.52]]);
  if (px > 50) {
    line(ctx, contrastingColor(d.coat, [white, ink], 1.5), 0.028, [[-0.115, -0.39], [0.115, -0.39]], 'butt');
    line(ctx, dark(d.coat), 0.016, [[0.05, -0.68], [0.055, -0.42]]);
  }
  // Head with a warm hat
  disc(ctx, 0.03, -0.86, 0.105, 0.11, d.skin);
  soft(ctx, d.skin, [[0.12, -0.89], [0.16, -0.85], [0.11, -0.83]]);
  soft(ctx, d.hair, [[-0.02, -0.96], [-0.09, -0.9], [-0.1, -0.76], [-0.02, -0.74], [0, -0.86]]);
  if (d.hat === 0) {
    soft(ctx, d.scarf, [[-0.1, -0.9], [-0.06, -1.02], [0.06, -1.04], [0.15, -0.93], [0.03, -0.925]]);
    disc(ctx, 0.01, -1.06, 0.045, 0.045, contrastingColor(d.scarf, [white, ink], 1.4));
  } else if (d.hat === 1) {
    soft(ctx, contrastingColor(d.hair, [white, d.scarf, ink], 1.4), [[-0.12, -0.92], [-0.09, -1.03], [0.09, -1.03], [0.15, -0.92], [0.02, -0.9]]);
  } else {
    soft(ctx, d.coat, [[0.13, -0.95], [0, -1.02], [-0.12, -0.95], [-0.13, -0.8], [-0.06, -0.72], [-0.04, -0.86], [0.03, -0.94]]);
  }
  if (px > 40) disc(ctx, 0.085, -0.86, 0.015, 0.019, contrastingColor(d.skin, [ink, white], 2));
  soft(ctx, d.scarf, [[-0.09, -0.76], [0.02, -0.75], [0.12, -0.77], [0.12, -0.69], [0, -0.67], [-0.1, -0.69]]);
  line(ctx, d.coat, 0.08, spin ? [[0.04, -0.68], [0.17, -0.84], [0.04, -1.1]] : pose === 1 ? [[0.04, -0.66], [0.2, -0.78], [0.36, -0.92]] : [[0.04, -0.66], [0.18, -0.54], [0.33, -0.6]]);
  const hand: Dot = spin ? [0.03, -1.13] : pose === 1 ? [0.39, -0.945] : [0.36, -0.61];
  disc(ctx, hand[0], hand[1], 0.042, 0.042, d.scarf);
  ctx.restore();
}

// ── Ice sculptures: they stand on (0, 0) and are about 1 high ───────────────

/** Facets of cut ice: light values with their corners, dark ones first. */
type Facet = readonly [number, readonly Dot[]];

function cutIce(ctx: Ctx, paint: Paint, facets: readonly Facet[], px: number) {
  const { ice, night, clarity } = paint;
  const lift = (night ? 0.12 : 0) + (1 - clarity) * 0.2;
  for (const [light, points] of facets) poly(ctx, withAlpha(ice(light + lift), 1 - clarity * 0.22), points);
  ctx.strokeStyle = withAlpha(ice(1), 0.85);
  ctx.lineWidth = Math.max(0.009, 0.7 / px);
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const [, points] of facets) trace(ctx, points, true);
  ctx.stroke();
}

const PLINTH: readonly Facet[] = [
  [0.36, [[-0.34, 0], [-0.3, -0.2], [0.02, -0.2], [0.04, 0]]],
  [0.24, [[0.04, 0], [0.02, -0.2], [0.3, -0.2], [0.34, 0]]],
  [0.7, [[-0.34, -0.2], [-0.24, -0.27], [0.24, -0.27], [0.34, -0.2]]],
];

function drawSwan(ctx: Ctx, paint: Paint, px: number) {
  cutIce(ctx, paint, [
    ...PLINTH,
    [0.3, [[-0.36, -0.42], [-0.2, -0.27], [0.14, -0.27], [0.02, -0.44]]],
    [0.46, [[0.02, -0.44], [0.14, -0.27], [0.32, -0.36], [0.36, -0.5], [0.2, -0.56]]],
    [0.56, [[0.2, -0.56], [0.36, -0.5], [0.4, -0.66], [0.3, -0.7]]],
    [0.42, [[0.3, -0.7], [0.4, -0.66], [0.36, -0.86], [0.26, -0.86]]],
    [0.66, [[0.26, -0.86], [0.36, -0.86], [0.36, -1], [0.3, -1.05], [0.22, -0.96]]],
    [0.78, [[0.3, -1.05], [0.36, -1], [0.46, -0.98], [0.44, -1.06], [0.36, -1.1]]],
    [0.06, [[0.46, -0.98], [0.44, -1.06], [0.6, -0.96]]],
    [0.6, [[-0.36, -0.42], [0.02, -0.44], [-0.1, -0.62], [-0.44, -0.56]]],
    [0.4, [[-0.44, -0.56], [-0.1, -0.62], [-0.14, -0.78], [-0.56, -0.76]]],
    [0.74, [[-0.56, -0.76], [-0.14, -0.78], [-0.08, -0.94], [-0.52, -0.98]]],
    [0.52, [[0.02, -0.44], [0.2, -0.56], [0.1, -0.72], [-0.1, -0.62]]],
    [0.84, [[-0.1, -0.62], [0.1, -0.72], [-0.08, -0.94], [-0.14, -0.78]]],
    [0.5, [[-0.36, -0.42], [-0.44, -0.56], [-0.6, -0.5]]],
  ], px);
  if (px > 60) disc(ctx, 0.365, -1.045, 0.017, 0.017, paint.ice(0));
}

function drawStag(ctx: Ctx, paint: Paint, px: number) {
  const { ice } = paint;
  const antler = (points: readonly Dot[]) => line(ctx, withAlpha(ice(0.96), 0.95), Math.max(0.022, 1 / px), points);
  // Head thrown up and one foot raised
  antler([[0.24, -1.05], [0.12, -1.16], [-0.02, -1.2], [-0.1, -1.32]]);
  antler([[0.12, -1.16], [0.14, -1.34]]);
  antler([[0, -1.19], [0.02, -1.36]]);
  antler([[0.28, -1.06], [0.36, -1.2], [0.32, -1.4]]);
  antler([[0.36, -1.2], [0.5, -1.3], [0.52, -1.42]]);
  cutIce(ctx, paint, [
    ...PLINTH,
    [0.22, [[-0.17, -0.55], [-0.2, -0.42], [-0.14, -0.27], [-0.1, -0.27], [-0.14, -0.42], [-0.08, -0.54]]],
    [0.22, [[0.14, -0.55], [0.26, -0.47], [0.2, -0.36], [0.24, -0.35], [0.32, -0.48], [0.22, -0.6]]],
    [0.44, [[-0.32, -0.66], [-0.3, -0.42], [-0.26, -0.27], [-0.21, -0.27], [-0.23, -0.42], [-0.16, -0.54]]],
    [0.44, [[0.06, -0.54], [0.09, -0.41], [0.08, -0.27], [0.13, -0.27], [0.15, -0.41], [0.18, -0.56]]],
    [0.4, [[-0.32, -0.66], [-0.16, -0.54], [0.06, -0.53], [0, -0.66]]],
    [0.72, [[-0.32, -0.66], [-0.26, -0.75], [0.02, -0.73], [0, -0.66]]],
    [0.56, [[0, -0.66], [0.06, -0.53], [0.22, -0.58], [0.24, -0.7], [0.02, -0.73]]],
    [0.82, [[0.02, -0.73], [0.13, -0.86], [0.2, -0.84], [0.15, -0.71]]],
    [0.46, [[0.15, -0.71], [0.2, -0.84], [0.28, -0.88], [0.24, -0.7]]],
    [0.6, [[0.13, -0.86], [0.18, -1.02], [0.3, -0.94], [0.28, -0.88], [0.2, -0.84]]],
    [0.86, [[0.18, -1.02], [0.25, -1.08], [0.35, -1.03], [0.3, -0.94]]],
    [0.68, [[0.3, -0.94], [0.35, -1.03], [0.47, -0.97], [0.45, -0.92]]],
    [0.74, [[0.18, -1.02], [0.07, -1.05], [0.12, -0.98]]],
    [0.9, [[-0.32, -0.66], [-0.4, -0.68], [-0.33, -0.74], [-0.26, -0.75]]],
  ], px);
}

/** A fountain that froze while it ran. */
function drawFountain(ctx: Ctx, paint: Paint, px: number) {
  const { ice } = paint;
  for (const [reach, tall] of [[0.44, 0.9], [0.3, 1.04], [0.16, 1.12]]) {
    for (const s of [-1, 1]) {
      const arc = Array.from({ length: 12 }, (_, i): Dot => {
        const t = i / 11;
        return [s * reach * t, -0.62 - (tall - 0.62) * Math.sin(Math.min(1, t * 1.5) * Math.PI * 0.62) + t ** 3 * (tall - 0.5)];
      });
      line(ctx, withAlpha(ice(0.62), 0.9), Math.max(0.045, 1 / px), arc);
      line(ctx, withAlpha(ice(1), 0.9), Math.max(0.014, 0.7 / px), arc);
    }
  }
  cutIce(ctx, paint, [
    ...PLINTH,
    [0.4, [[-0.08, -0.27], [-0.05, -0.62], [0.05, -0.62], [0.08, -0.27]]],
    [0.62, [[-0.52, -0.42], [-0.36, -0.3], [0, -0.28], [0, -0.42]]],
    [0.34, [[0, -0.42], [0, -0.28], [0.36, -0.3], [0.52, -0.42]]],
    [0.8, [[-0.52, -0.42], [-0.3, -0.47], [0.3, -0.47], [0.52, -0.42]]],
    [0.7, [[-0.2, -0.64], [-0.1, -0.56], [0.1, -0.56], [0.2, -0.64]]],
  ], px);
  for (const [x, long] of [[-0.44, 0.12], [-0.3, 0.09], [-0.36, 0.17], [0.36, 0.14], [0.44, 0.1], [0.28, 0.08]]) {
    poly(ctx, withAlpha(ice(0.92), 0.9), [[x - 0.025, -0.42], [x + 0.025, -0.42], [x, -0.42 + long]]);
  }
}

function drawThrone(ctx: Ctx, paint: Paint, px: number) {
  cutIce(ctx, paint, [
    [0.3, [[-0.5, 0], [-0.44, -0.12], [0.44, -0.12], [0.5, 0]]],
    [0.72, [[-0.44, -0.12], [-0.36, -0.17], [0.36, -0.17], [0.44, -0.12]]],
    [0.46, [[-0.27, -0.45], [-0.3, -0.96], [0, -1.02], [0, -0.45]]],
    [0.62, [[0, -0.45], [0, -1.02], [0.3, -0.96], [0.27, -0.45]]],
    [0.86, [[-0.3, -0.96], [-0.22, -1.2], [-0.12, -1.02]]],
    [0.92, [[-0.12, -1.02], [0, -1.36], [0.12, -1.02]]],
    [0.74, [[0.12, -1.02], [0.22, -1.2], [0.3, -0.96]]],
    [0.8, [[-0.32, -0.45], [-0.24, -0.52], [0.24, -0.52], [0.32, -0.45]]],
    [0.36, [[-0.32, -0.45], [0.32, -0.45], [0.3, -0.17], [-0.3, -0.17]]],
    [0.58, [[-0.42, -0.17], [-0.42, -0.66], [-0.3, -0.62], [-0.3, -0.17]]],
    [0.24, [[0.42, -0.17], [0.42, -0.66], [0.3, -0.62], [0.3, -0.17]]],
  ], px);
}

/** Steps that climb to the right, 1 wide and about 0.8 high. */
function drawStairs(ctx: Ctx, paint: Paint, px: number) {
  const { ice, night } = paint;
  const steps = 7;
  const base = night ? 0.1 : 0;
  const rim = Math.max(0.008, 0.8 / px);
  for (let i = steps - 1; i >= 0; i--) {
    const [x, y] = [-0.5 + i * 0.125, -(i + 1) * 0.105];
    poly(ctx, shade(ctx, y, 0, [[0, ice(0.62 + base)], [1, ice(0.32 + base)]]), [[x, y], [0.5, y], [0.5, 0], [x, 0]]);
    poly(ctx, ice(0.86), [[x, y], [0.5, y], [0.5, y - 0.03], [x + 0.03, y - 0.03]]);
    line(ctx, ice(1), rim, [[x, 0], [x, y], [0.5, y]], 'butt');
  }
  // Balusters and a rail
  for (let i = 0; i <= steps; i++) {
    const [x, y] = [-0.47 + i * 0.125, -Math.min(steps, i + 0.6) * 0.105];
    poly(ctx, withAlpha(ice(0.8), 0.9), [[x - 0.014, y], [x - 0.02, y - 0.09], [x, y - 0.17], [x + 0.02, y - 0.09], [x + 0.014, y]]);
  }
  line(ctx, ice(0.5), 0.045, [[-0.52, -0.24], [0.41, -1], [0.52, -1]]);
  line(ctx, ice(1), rim * 1.6, [[-0.52, -0.255], [0.41, -1.015], [0.52, -1.015]]);
  disc(ctx, -0.52, -0.27, 0.045, 0.045, ice(0.9));
  poly(ctx, ice(0.42 + base), [[-0.55, 0], [-0.545, -0.23], [-0.495, -0.23], [-0.49, 0]]);
}

/** Hangs from (0, 0), about 1 high. */
function drawChandelier(ctx: Ctx, paint: Paint, px: number) {
  const { ice, gold, white } = paint;
  const glow = ctx.createRadialGradient(0, 0.62, 0, 0, 0.62, 0.8);
  const shine = lerpColor(gold, white, 0.72);
  glow.addColorStop(0, withAlpha(shine, 0.75));
  glow.addColorStop(1, withAlpha(shine, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(-0.8, -0.2, 1.6, 1.6);
  line(ctx, ice(0.3), Math.max(0.018, 1 / px), [[0, 0], [0, 0.5]]);
  for (const [y, r, n] of [[0.5, 0.42, 9], [0.7, 0.28, 7]]) {
    ctx.strokeStyle = ice(0.45);
    ctx.lineWidth = Math.max(0.03, 1 / px);
    ctx.beginPath();
    ctx.ellipse(0, y, r, r * 0.24, 0, 0, TAU);
    ctx.stroke();
    for (let i = 0; i < n; i++) {
      const a = ((i + 0.5) / n) * Math.PI;
      const [x, z] = [Math.cos(a) * r, y + Math.sin(a) * r * 0.24];
      const long = 0.2 + 0.09 * Math.sin(i * 2.6);
      poly(ctx, withAlpha(ice(0.72), 0.95), [[x - 0.034, z], [x, z - 0.02], [x, z + long]]);
      poly(ctx, withAlpha(ice(0.98), 0.95), [[x + 0.034, z], [x, z - 0.02], [x, z + long]]);
      if (n === 9 && i % 2 === 0) {
        disc(ctx, x, z - 0.08, 0.026, 0.05, shine);
        line(ctx, ice(0.98), 0.026, [[x, z], [x, z - 0.05]], 'butt');
      }
    }
  }
  poly(ctx, ice(0.95), [[-0.05, 0.86], [0, 0.82], [0.05, 0.86], [0, 1.08]]);
}

// ── The hall behind the great arches ────────────────────────────────────────

interface Hall {
  /** Row and first and last bay. */
  row: number;
  from: number;
  to: number;
  far: ArchKind;
  tints: readonly string[];
  /** Which bay the row of sculptures, stairs and lamps begins with. */
  start: number;
  skaters: number;
}

/** How far two colours are apart, 0 to 441. */
function distance(a: string, b: string): number {
  const [p, q] = [hexToRgb(a), hexToRgb(b)];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

type Place = (...at: number[]) => Rand;

/** `behind`: the picture seen through a block of ice, without its mirror images. */
function drawHall(ctx: Ctx, hall: Hall, paint: Paint, place: Place, behind: boolean) {
  const { ice, night, px, white } = paint;
  const { row, from, to } = hall;
  const [x0, x1] = [from * BAY - 0.1, (to + 1) * BAY + 0.1];
  const wall = night ? [0.2, 0.42] : [0.6, 0.82];
  poly(ctx, shade(ctx, 0, HORIZON, [[0, ice(wall[0])], [1, ice(wall[1])]]), [[x0, -0.05], [x1, -0.05], [x1, HORIZON + 0.01], [x0, HORIZON + 0.01]]);

  // ── Far arcade: openings full of light, two for each bay
  const half = BAY / 4;
  const open = half * 0.72;
  const arch = archLine(hall.far, 12);
  const [sill, spring] = [HORIZON, HORIZON - 0.2];
  const openings: Dot[][] = [];
  for (let i = from * 2; i < (to + 1) * 2; i++) {
    const x = (i + 0.5) * half * 2;
    openings.push([[x - open, sill], ...arch.map(([ax, ay]): Dot => [x + ax * open, spring + ay * open]), [x + open, sill]]);
  }
  const light = shade(ctx, spring - open, sill, [[0, ice(night ? 0.62 : 0.97)], [1, ice(night ? 0.92 : 1)]]);
  const arcade = (mirrored: boolean) => {
    ctx.save();
    if (mirrored) {
      ctx.translate(0, HORIZON * 1.72);
      ctx.scale(1, -0.72);
    }
    for (const [i, opening] of openings.entries()) {
      const tint = hall.tints[wrap(i + from * 2 + row, hall.tints.length)];
      ctx.fillStyle = light;
      ctx.beginPath();
      trace(ctx, opening, true);
      ctx.fill();
      poly(ctx, withAlpha(tint, night ? 0.22 : 0.16), opening);
      line(ctx, ice(night ? 0.62 : 0.42), 0.0105, opening, 'butt');
      line(ctx, ice(1), 0.0045, outer(opening, 0.011), 'butt');
      if (mirrored || px < 150) continue;
      // Window bars
      const mid = (opening[0][0] + opening[opening.length - 1][0]) / 2;
      line(ctx, ice(night ? 0.5 : 0.62), 0.0055, [[mid, spring - open * 0.96], [mid, sill]], 'butt');
      line(ctx, ice(night ? 0.5 : 0.62), 0.0055, [[mid - open, spring], [mid + open, spring]], 'butt');
    }
    ctx.restore();
  };
  arcade(false);
  if (px > 150) {
    // Seams between the blocks of the wall
    ctx.strokeStyle = withAlpha(ice(1), night ? 0.16 : 0.45);
    ctx.lineWidth = Math.max(0.0032, 0.7 / px);
    ctx.beginPath();
    for (let j = 1; j < 4; j++) {
      const y = 0.06 + j * 0.078;
      trace(ctx, [[x0, y], [x1, y]]);
      for (let i = Math.floor(x0 / 0.21); i < x1 / 0.21; i++) trace(ctx, [[(i + (j % 2) * 0.5) * 0.21, y], [(i + (j % 2) * 0.5) * 0.21, y - 0.078]]);
    }
    ctx.stroke();
  }

  // ── Floor like a mirror
  poly(ctx, shade(ctx, HORIZON, TALL, [[0, ice(night ? 0.5 : 0.8)], [1, ice(night ? 0.2 : 0.5)]]), [[x0, HORIZON], [x1, HORIZON], [x1, TALL], [x0, TALL]]);
  ctx.save();
  ctx.globalAlpha = 0.95 * paint.mirror;
  if (px > 60) arcade(true);
  ctx.restore();
  poly(ctx, shade(ctx, HORIZON, TALL, [[0, withAlpha(ice(0.6), 0.12)], [0.62, withAlpha(ice(night ? 0.24 : 0.54), 0.62)], [1, withAlpha(ice(night ? 0.18 : 0.48), 0.94)]]), [[x0, HORIZON], [x1, HORIZON], [x1, TALL], [x0, TALL]]);
  line(ctx, withAlpha(ice(1), 0.8), 0.005, [[x0, HORIZON], [x1, HORIZON]], 'butt');
  if (px > 110) {
    // Lines of the skates
    ctx.strokeStyle = withAlpha(ice(1), night ? 0.42 : 0.75);
    ctx.lineWidth = Math.max(0.0034, 0.7 / px);
    ctx.beginPath();
    for (let i = from; i <= to; i++) {
      for (let k = 0; k < 6; k++) {
        const [a, b, c, d] = rolls(place(30, row, i, k), 4);
        const [x, y] = [(i + a) * BAY, lerp(HORIZON + 0.05, TALL - 0.02, b)];
        const wide = 0.06 + c * 0.13;
        ctx.moveTo(x + wide * Math.cos(d * TAU), y + wide * 0.24 * Math.sin(d * TAU));
        ctx.ellipse(x, y, wide, wide * 0.24, 0, d * TAU, d * TAU + 2.2 + c * 3);
      }
    }
    ctx.stroke();
  }

  // ── Shafts of cold light
  for (let i = from - 1; i <= to; i++) {
    const [there, lean, wide] = rolls(place(31, row, i), 3);
    if (there > 0.7) continue;
    const x = (i + 0.5) * BAY;
    const w = 0.07 + wide * 0.06;
    poly(ctx, shade(ctx, 0.08, TALL, [[0, withAlpha(white, night ? 0.3 : 0.5)], [1, withAlpha(white, 0)]]), [[x, 0], [x + w, 0], [x + w * 2 + 0.3 + lean * 0.16, TALL], [x + 0.26 + lean * 0.16, TALL]]);
  }

  // ── What stands in each bay
  const stand = (x: number, y: number, size: number, draw: () => void) => {
    for (const mirrored of [true, false]) {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(size, mirrored ? size * -0.6 : size);
      if (mirrored) ctx.globalAlpha = 0.3 * paint.mirror;
      if (!mirrored || (!behind && px > 60)) draw();
      ctx.restore();
    }
  };
  for (let i = from; i <= to; i++) {
    const [flip, lean, size, which] = rolls(place(32, row, i), 4);
    const kind = wrap(i + row * 2 + hall.start, 6);
    const x = (i + 0.5) * BAY + (lean - 0.5) * 0.08;
    const s = flip < 0.5 ? 1 : -1;
    if (kind % 3 === 0 || kind === 5) {
      const scale = (kind < 5 ? 0.33 : 0.3) + size * 0.02;
      stand(x, 0.64, scale, () => {
        ctx.scale(s, 1);
        if (kind < 5) drawSwan(ctx, paint, px * scale);
        else (which < 0.5 ? drawFountain : drawStag)(ctx, paint, px * scale);
      });
    } else if (kind === 2) {
      stand(x + s * 0.05, 0.625, 0.36, () => {
        ctx.scale(s, 1);
        drawStairs(ctx, paint, px * 0.36);
      });
    } else {
      if (kind === 4) stand((i + 0.5) * BAY, 0.63, 0.25, () => drawThrone(ctx, paint, px * 0.25));
      ctx.save();
      ctx.translate((i + 0.5) * BAY, 0.05);
      ctx.scale(0.25, 0.25);
      drawChandelier(ctx, paint, px * 0.25);
      ctx.restore();
    }
  }
  for (let i = from; i <= to; i++) drawSkaters(ctx, hall, i, false, paint, place, behind);
}

function drawSkaters(ctx: Ctx, hall: Hall, bay: number, front: boolean, paint: Paint, place: Place, behind = false) {
  const { row } = hall;
  const seats: readonly Dot[] = front ? [[0.24, 0.815], [0.7, 0.84]] : [[0.2, 0.632], [0.78, 0.655], [0.42, 0.7]];
  for (const [k, [sx, sy]] of seats.entries()) {
    const [there, dx, dy, pose, way, a, b, c, d, pair] = rolls(place(front ? 34 : 33, row, bay, k), 10);
    if (there > (0.1 + hall.skaters * 0.85) * (front ? 0.5 : 1)) continue;
    const [x, y] = [(bay + sx + (dx - 0.5) * 0.16) * BAY, sy + (dy - 0.5) * 0.02];
    const size = lerp(0.115, 0.2, (y - 0.63) / 0.21);
    const { cloths, skins, ice, night } = paint;
    const dress = (shift: number): Dress => {
      const skin = pick(skins, (c + shift * 0.37) % 1);
      const around = ice(night ? 0.4 : 0.8);
      const stands = (color: string) => contrastRatio(color, skin) >= 1.35 && contrastRatio(color, around) >= 1.35 && skins.every((tone) => distance(color, tone) > 58);
      const coat = cloths
        .map((_, n) => cloths[wrap(Math.floor(a * cloths.length) + shift + k + n, cloths.length)])
        .flatMap((color) => [color, lerpColor(color, paint.white, 0.4), lerpColor(color, paint.ink, 0.35)])
        .find(stands) ?? contrastingColor(skin, [paint.ink, paint.white], 1.5);
      return {
        coat,
        scarf: contrastingColor(coat, [cloths[wrap(Math.floor(b * cloths.length) + shift * 2, cloths.length)], ...cloths, paint.white, paint.ink], 1.4),
        legs: contrastingColor(around, [lerpColor(coat, paint.ink, 0.55), paint.ink], 1.6),
        skin,
        hair: paint.hair,
        hat: Math.floor(((d + shift * 0.4) % 1) * 3),
        skirt: (d * 7 + shift) % 2 < 1,
      };
    };
    const s = way < 0.5 ? 1 : -1;
    const people: [Dress, number, number][] = [[dress(0), 0, Math.floor(pose * 3)]];
    if (pair < 0.3) people.unshift([dress(1), 0.62, 0]);
    if (pair < 0.3) people[1][2] = 0;
    for (const mirrored of behind || paint.px < 60 ? [false] : [true, false]) {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(size * s, mirrored ? size * -0.7 : size);
      if (mirrored) ctx.globalAlpha = 0.33 * paint.mirror;
      else disc(ctx, 0, 0.03, 0.3, 0.045, withAlpha(paint.ice(0), 0.35));
      for (const [clothes, off, how] of people) {
        ctx.save();
        ctx.translate(off, 0);
        drawSkater(ctx, clothes, how, paint, size * paint.px);
        ctx.restore();
      }
      ctx.restore();
    }
  }
}

// ── The great arches: blocks of clear ice ───────────────────────────────────

interface Block {
  points: Dot[];
  /** How this block bends the light: an index into the shifts. */
  bend: number;
  /** Side of the block that faces the light, 0 dark to 1 light. */
  face: number;
  bubbles: number;
  roll: number;
}

function arcadeBlocks(row: number, from: number, to: number, kind: ArchKind, place: Place, fine: boolean): Block[] {
  const blocks: Block[] = [];
  const open = BAY / 2 - SHAFT;
  const line18 = archLine(kind, 18);
  for (let i = from; i <= to + 1; i++) {
    // Column between two arches, with three cut faces
    const x = i * BAY;
    const stream = place(40, row, i);
    const [a, b, twist] = rolls(stream, 3);
    const cuts = [SPRING + 0.035, SPRING + 0.13 + a * 0.05, SPRING + 0.245 + b * 0.05, STAND - 0.045];
    const lean = (twist - 0.5) * 0.02;
    for (let k = 0; k < 3; k++) {
      const [y0, y1] = [cuts[k], cuts[k + 1]];
      const w = SHAFT * (0.8 + k * 0.05);
      const edges = [-1, -0.42, 0.46, 1];
      for (let f = 0; f < 3; f++) {
        const [l, r] = [edges[f], edges[f + 1]];
        const jog = f === 1 ? lean * (k - 1) : 0;
        blocks.push({
          points: [[x + l * w + (f > 0 ? jog : 0), y0], [x + r * w + (f < 2 ? jog : 0), y0], [x + r * w + (f < 2 ? -jog : 0), y1], [x + l * w + (f > 0 ? -jog : 0), y1]],
          bend: (f + k) % 3,
          face: [0.75, 0.5, 0.15][f],
          bubbles: f === 1 ? 5 : 1,
          roll: stream(),
        });
      }
    }
    // Capital and foot, cut like gems
    for (const [y0, y1, w0, w1] of [[SPRING - 0.012, SPRING + 0.035, 1.12, 0.78], [STAND - 0.045, STAND, 0.92, 1.3]]) {
      const [t, l] = [SHAFT * w0, SHAFT * w1];
      blocks.push({ points: [[x - t, y0], [x - t * 0.2, y0], [x - l * 0.5, y1], [x - l, y1]], bend: 1, face: 0.8, bubbles: 0, roll: a });
      blocks.push({ points: [[x - t * 0.2, y0], [x + t * 0.5, y0], [x + l * 0.4, y1], [x - l * 0.5, y1]], bend: 2, face: 0.55, bubbles: 1, roll: b });
      blocks.push({ points: [[x + t * 0.5, y0], [x + t, y0], [x + l, y1], [x + l * 0.4, y1]], bend: 0, face: 0.1, bubbles: 0, roll: twist });
    }
  }
  for (let i = from; i <= to; i++) {
    const x = (i + 0.5) * BAY;
    const inner = line18.map(([ax, ay]): Dot => [x + ax * open, SPRING - 0.012 + ay * open]);
    const rim = outer(inner, STONE);
    const span = fine ? 2 : 3;
    const stream = place(41, row, i);
    for (let k = 0; k < 18; k += span) {
      const at = (list: readonly Dot[]) => list.slice(k, k + span + 1);
      blocks.push({ points: [...at(rim), ...at(inner).reverse()], bend: (k / span) % 3, face: k < 9 ? 0.75 - k * 0.03 : 0.45 - (k - 9) * 0.04, bubbles: 2, roll: stream() });
    }
  }
  return blocks;
}

function drawBlock(ctx: Ctx, block: Block, paint: Paint) {
  const { ice, night, clarity, px } = paint;
  const { points, face, roll } = block;
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
  const milk = 1 - clarity;
  // Milky ice hides what is behind it. Clear ice only tints it.
  poly(ctx, withAlpha(ice(lerp(night ? 0.42 : 0.62, night ? 0.6 : 0.84, face) + milk * 0.2), 0.06 + milk * 0.92), points);
  // Deeper core
  const core = points.map(([x, y]): Dot => [lerp(cx, x, 0.56), lerp(cy, y, 0.72)]);
  poly(ctx, withAlpha(ice(night ? 0.06 : 0.2), 0.1 + (1 - face) * 0.2), core);
  if (px > 130) {
    // Light that runs along the inside of the near edge, and a crack
    const n = points.length;
    line(ctx, withAlpha(ice(1), 0.3 + face * 0.45), 0.0062, [core[n - 1], core[0], core[1]]);
    if (roll > 0.62) {
      const [a, b] = [lerp(x0, x1, 0.2 + roll * 0.3), lerp(y0, y1, roll * 0.5)];
      line(ctx, withAlpha(ice(1), 0.55), Math.max(0.0022, 0.6 / px), [[a, b], [a + (x1 - x0) * 0.16, b + (y1 - y0) * 0.17], [a + (x1 - x0) * 0.1, b + (y1 - y0) * 0.33]]);
    }
    const count = Math.round(block.bubbles * (0.8 + milk * 1.6));
    for (let k = 0; k < count; k++) {
      const [u, v] = [(roll * 7.3 + k * 0.618) % 1, (roll * 3.1 + k * 0.383) % 1];
      const [x, y] = [lerp(lerp(cx, x0, 0.62), lerp(cx, x1, 0.62), u), lerp(lerp(cy, y0, 0.78), lerp(cy, y1, 0.78), v)];
      const r = 0.0022 + ((roll * 11 + k * 0.37) % 1) * 0.0042;
      disc(ctx, x, y, r, r * 1.15, withAlpha(ice(1), 0.55));
      disc(ctx, x + r * 0.2, y + r * 0.2, r * 0.62, r * 0.7, withAlpha(ice(night ? 0.3 : 0.55), 0.7));
    }
  }
}

function drawArcade(ctx: Ctx, hall: Hall, kind: ArchKind, paint: Paint, place: Place) {
  const { ice, night, px, clarity } = paint;
  const { row, from, to } = hall;
  const fine = px > 130;
  const [x0, x1] = [from * BAY - 0.1, (to + 1) * BAY + 0.1];
  const open = BAY / 2 - SHAFT;

  // ── Mirror image of the columns on the floor in front
  for (let i = from; i <= to + 1; i++) {
    const x = i * BAY;
    const w = SHAFT;
    poly(ctx, shade(ctx, STAND, TALL, [[0, withAlpha(ice(night ? 0.62 : 0.94), 0.75)], [1, withAlpha(ice(night ? 0.4 : 0.8), 0.1)]]), [[x - w * 1.2, STAND], [x + w * 1.2, STAND], [x + w, STAND + 0.035], [x + w * 0.85, TALL], [x - w * 0.85, TALL], [x - w, STAND + 0.035]]);
    line(ctx, withAlpha(ice(night ? 0.1 : 0.3), 0.35), 0.006, [[x - w * 0.3, STAND + 0.03], [x - w * 0.34, STAND + 0.06], [x - w * 0.26, TALL]], 'butt');
    line(ctx, withAlpha(ice(1), 0.5), 0.005, [[x + w * 0.4, STAND + 0.03], [x + w * 0.44, STAND + 0.07], [x + w * 0.38, TALL]], 'butt');
  }

  // ── Wall of blocks above the arches
  const arch = archLine(kind, 18);
  ctx.save();
  ctx.beginPath();
  trace(ctx, [
    [x1, BEAM * 0.5],
    [x0, BEAM * 0.5],
    [x0, SPRING],
    ...Array.from({ length: to - from + 1 }, (_, n) => (from + n + 0.5) * BAY).flatMap((x) => [
      [x - open - STONE, SPRING] as const,
      ...outer(arch.map(([ax, ay]): Dot => [x + ax * open, SPRING - 0.012 + ay * open]), STONE - 0.002),
      [x + open + STONE, SPRING] as const,
    ]),
    [x1, SPRING],
  ], true);
  ctx.clip();
  ctx.save();
  if (fine && clarity > 0.35) {
    ctx.translate(0.035, 0.05);
    drawHall(ctx, hall, paint, place, true);
  }
  ctx.restore();
  ctx.fillStyle = shade(ctx, 0, SPRING, [[0, withAlpha(ice(night ? 0.2 : 0.44), 0.8)], [1, withAlpha(ice(night ? 0.36 : 0.62), 0.4 + (1 - clarity) * 0.5)]]);
  ctx.fillRect(x0, 0, x1 - x0, SPRING);
  // Glassy blocks with cut edges: the upper and left ones catch the light.
  const [bw, bh, cut] = [0.172, 0.094, 0.0145];
  for (let j = 0; j < 4 && fine; j++) {
    for (let i = Math.floor(x0 / bw) - 1; i < x1 / bw; i++) {
      const [tone, crack] = rolls(place(42, row, i, j), 2);
      const [l, t] = [(i + (j % 2) * 0.5) * bw + 0.0015, BEAM * 0.7 + j * bh + 0.0015];
      const [rr, b] = [l + bw - 0.003, t + bh - 0.003];
      const [il, it, ir, ib] = [l + cut, t + cut, rr - cut, b - cut];
      poly(ctx, withAlpha(ice(0.98), 0.62), [[l, t], [rr, t], [ir, it], [il, it]]);
      poly(ctx, withAlpha(ice(0.86), 0.5), [[l, t], [il, it], [il, ib], [l, b]]);
      poly(ctx, withAlpha(ice(0.28), 0.42), [[rr, t], [rr, b], [ir, ib], [ir, it]]);
      poly(ctx, withAlpha(ice(0.14), 0.46), [[l, b], [il, ib], [ir, ib], [rr, b]]);
      poly(ctx, withAlpha(ice(tone), 0.16), [[il, it], [ir, it], [ir, ib], [il, ib]]);
      poly(ctx, withAlpha(ice(1), 0.13 + tone * 0.16), [[lerp(il, ir, tone * 0.5), it], [lerp(il, ir, tone * 0.5 + 0.2), it], [lerp(il, ir, tone * 0.5 + 0.08), ib], [lerp(il, ir, tone * 0.5 - 0.12), ib]]);
      if (crack < 0.35) line(ctx, withAlpha(ice(1), 0.6), Math.max(0.0024, 0.6 / px), [[lerp(il, ir, 0.4 + crack), it + 0.008], [lerp(il, ir, 0.5 + crack), lerp(it, ib, 0.5)], [lerp(il, ir, 0.44 + crack), ib - 0.008]]);
    }
  }
  ctx.restore();

  // ── Columns and arch stones: the hall shows through them, shifted
  const blocks = arcadeBlocks(row, from, to, kind, place, fine);
  const bends: Dot[] = [[0.085, 0.014], [-0.075, -0.024], [0.035, 0.045]];
  if (clarity > 0.15 && fine) {
    for (const [k, [dx, dy]] of bends.entries()) {
      ctx.save();
      ctx.beginPath();
      for (const block of blocks) if (block.bend === k) trace(ctx, block.points, true);
      ctx.clip();
      ctx.translate(dx, dy);
      drawHall(ctx, hall, paint, place, true);
      ctx.restore();
    }
  }
  for (const block of blocks) drawBlock(ctx, block, paint);
  // Bright cut edges, with a dark line beside them
  for (const [tone, width, dx] of [[withAlpha(ice(night ? 0 : 0.12), 0.55), Math.max(0.0075, 1.1 / px), 0.002], [ice(1), Math.max(0.0042, 0.8 / px), 0]] as const) {
    ctx.strokeStyle = tone;
    ctx.lineWidth = width;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const block of blocks) trace(ctx, block.points.map(([x, y]): Dot => [x + dx, y + dx]), true);
    ctx.stroke();
  }
  if (px > 200) {
    // Sparks on a few corners
    for (const [n, block] of blocks.entries()) {
      if (n % 7 !== 3) continue;
      const [x, y] = block.points[0];
      const r = 0.011 + block.roll * 0.01;
      poly(ctx, paint.white, Array.from({ length: 8 }, (_, i): Dot => {
        const d = i % 2 ? r * 0.2 : r;
        return [x + Math.cos((i / 8) * TAU) * d, y + Math.sin((i / 8) * TAU) * d];
      }));
    }
  }

  // ── Ledge above with icicles
  poly(ctx, shade(ctx, 0, BEAM, [[0, ice(night ? 0.55 : 0.86)], [0.45, ice(night ? 0.34 : 0.62)], [1, ice(night ? 0.2 : 0.45)]]), [[x0, 0], [x1, 0], [x1, BEAM], [x0, BEAM]]);
  line(ctx, ice(1), 0.0085, [[x0, 0.002], [x1, 0.002]], 'butt');
  line(ctx, withAlpha(ice(1), 0.7), 0.004, [[x0, BEAM * 0.55], [x1, BEAM * 0.55]], 'butt');
  const pitch = fine ? 0.034 : 0.06;
  for (let i = Math.floor(x0 / pitch); i < x1 / pitch; i++) {
    const [a, b, c] = rolls(place(43, row, i), 3);
    const [x, long, w] = [(i + a) * pitch, 0.018 + b ** 3 * 0.11, 0.0075 + c * 0.006];
    poly(ctx, withAlpha(ice(night ? 0.55 : 0.72), 0.92), [[x - w, BEAM - 0.004], [x + w, BEAM - 0.004], [x + w * 0.2, BEAM + long]]);
    poly(ctx, withAlpha(ice(1), 0.95), [[x - w, BEAM - 0.004], [x - w * 0.1, BEAM - 0.004], [x + w * 0.2, BEAM + long]]);
  }
}

/** The same hue at another lightness, stronger than a mix with white would be. A grey stays grey. */
function freshen(color: string, lightness: number): string {
  const { h, s } = rgbToHsl(...hexToRgb(color));
  return rgbToHex(...hslToRgb(h, s < 12 ? s : Math.max(s, 58), lightness * 100));
}

// scheme-mode: semantic — nearest blue for the ice, the other colours for the skaters
export const icePalaceHalls: PatternGenerator = {
  name: 'ice-palace-halls',
  displayName: 'Ice Palace Halls',
  description:
    'Halls of a palace of ice, one above the other: clear columns and arches with cut edges, bubbles and bright rims bend what stands behind them. Frozen swans, stairs, icicle chandeliers, and small skaters on a mirror floor. Winter, crystal.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const archSize = getParam(options, paramDefs, 'archSize');
    const clarity = getParam(options, paramDefs, 'clarity');
    const skaters = getParam(options, paramDefs, 'skaters');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    // ── Colours
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = visible.length > 0 ? visible : fgColors;
    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const colors = withoutColor(withoutColor(pool, ink), pale);
    const blue = nearestHue(colors, 208);
    const warm = hasWarmth(colors);
    const white = lerpColor(pale, '#ffffff', 0.7);
    const [core, body] = [freshen(lerpColor(blue, ink, night ? 0.66 : 0.3), night ? 0.17 : 0.33), freshen(blue, night ? 0.5 : 0.63)];
    const others = withoutColor(colors, blue);
    const unit = (Math.min(width, height) / granularity) * archSize;
    const paint: Paint = {
      ink,
      pale,
      white,
      gold: nearestHue(colors, 46),
      ice: (light) => (light < 0.5 ? lerpColor(core, body, Math.max(0, light) * 2) : lerpColor(body, white, Math.min(1, light) * 2 - 1)),
      cloths: [...others, ...(others.length < 3 ? [ink, white] : [])],
      skins: warm ? ['#f3cfae', '#d9a476', '#a96f47', '#7a4b30'] : [lerpColor(pale, colors[0], 0.14), lerpColor(pale, ink, 0.24)],
      hair: warm ? '#3a2a22' : lerpColor(ink, colors[0], 0.15),
      night,
      clarity,
      mirror: 0.15 + clarity * 0.95,
      px: unit,
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [shiftX, shiftY, kindRoll] = rolls(place(0), 3);
    // The picture's middle always falls into the open part of a hall.
    const top = -TALL * lerp(0.42, 0.66, shiftY);
    for (let row = Math.floor((-halfY - top) / TALL); row <= Math.floor((halfY - top) / TALL); row++) {
      const [slide, kind, far] = rolls(place(1, row), 3);
      const dx = (shiftX + slide) * BAY;
      const [from, to] = [Math.floor((-halfX - dx) / BAY - 0.12), Math.floor((halfX - dx) / BAY + 0.12)];
      const kinds: ArchKind[] = ['round', 'pointed', 'ogee'];
      const hall: Hall = {
        row,
        from,
        to,
        far: pick(kinds, far),
        start: Math.floor(kindRoll * 6),
        tints: others.length > 1 ? [nearestHue(others, 300), nearestHue(others, 170), blue] : [blue],
        skaters,
      };
      ctx.save();
      ctx.translate(dx, top + row * TALL);
      ctx.beginPath();
      ctx.rect(-halfX - dx - 0.01, 0, halfX * 2 + 0.02, TALL + 0.002);
      ctx.clip();
      drawHall(ctx, hall, paint, place, false);
      drawArcade(ctx, hall, kinds[wrap(row + Math.floor(kindRoll * 3) + (kind < 0.2 ? 1 : 0), 3)], paint, place);
      for (let i = from - 1; i <= to + 1; i++) drawSkaters(ctx, hall, i, true, paint, place);
      ctx.restore();
    }
    ctx.restore();
  },
};
