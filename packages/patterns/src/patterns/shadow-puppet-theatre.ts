import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'puppetSize', label: 'Puppet Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cutwork', label: 'Cutwork', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'lampLight', label: 'Lamp Light', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
/** A point of an outline. A third value of 1 makes a sharp corner. */
type Pt = readonly [number, number, 1?];

/** One scene on a screen, as shares of the canvas's short side. A screen is one short side high. */
const SCENE = 1.9;
const SLOTS = [-0.78, -0.4, 0, 0.4, 0.78];
/** Where the feet stand, and the banana log that holds the sticks. */
const FEET = 0.262;
const LOG = 0.33;

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function trace(ctx: Ctx, points: readonly Pt[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[wrapIndex(i, n)] : points[Math.max(0, Math.min(n - 1, i))]);
  const lean = (i: number): [number, number] => (at(i)[2] ? [0, 0] : [(at(i + 1)[0] - at(i - 1)[0]) / 6, (at(i + 1)[1] - at(i - 1)[1]) / 6]);
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, la, lb] = [at(i), at(i + 1), lean(i), lean(i + 1)];
    ctx.bezierCurveTo(a[0] + la[0], a[1] + la[1], b[0] - lb[0], b[1] - lb[1], b[0], b[1]);
  }
  if (closed) ctx.closePath();
}

const mirrored = (half: readonly Pt[]): Pt[] => [...half, ...[...half].reverse().map(([x, y, corner]): Pt => [-x, y, corner])];
const moved = (points: readonly Pt[], dx: number, dy: number, scale = 1): Pt[] => points.map(([x, y, corner]) => [x * scale + dx, y * scale + dy, corner]);

/** Cuts and paints leather. A far puppet leaves only a soft shape in one tint. */
interface Knife {
  shape: (points: readonly Pt[], color?: string) => void;
  limb: (points: readonly Pt[], wide: number, color?: string) => void;
  wire: (points: readonly Pt[], wide: number) => void;
  glass: (points: readonly Pt[], color: string) => void;
  dots: (points: readonly Pt[], size: number, closed?: boolean) => void;
  /** A field of fine holes that fills an outline. */
  lace: (points: readonly Pt[], step: number) => void;
  cut: (points: readonly Pt[], color?: string) => void;
  slit: (points: readonly Pt[], wide: number) => void;
  round: (x: number, y: number, r: number, color: string) => void;
  /** Sizes below this are not worth cutting. */
  fine: number;
}

interface Tints {
  ink: string;
  light: string;
  glass: string[];
  gold: string;
  skin: string;
}

function knife(ctx: Ctx, tints: Tints, fine: number, cutwork: number, far?: { tint: string; spread: number }, rim = 1): Knife {
  const { ink, light } = tints;
  const fill = (points: readonly Pt[], color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    trace(ctx, points);
    ctx.fill();
  };
  const stroke = (points: readonly Pt[], color: string, wide: number, closed = false) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(wide, fine);
    ctx.beginPath();
    trace(ctx, points, closed);
    ctx.stroke();
  };
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (far) {
    const none = () => {};
    const line = (points: readonly Pt[], wide: number) => stroke(points, far.tint, wide + far.spread);
    return {
      shape: (points) => {
        fill(points, far.tint);
        if (far.spread > 0) stroke(points, far.tint, far.spread, true);
      },
      limb: line,
      wire: line,
      glass: none,
      dots: none,
      lace: none,
      cut: none,
      slit: none,
      round: none,
      fine,
    };
  }
  return {
    shape: (points, color) => {
      stroke(points, light, 0.028 * rim, true);
      stroke(points, ink, 0.015 * rim, true);
      fill(points, color ?? ink);
    },
    limb: (points, wide, color) => {
      stroke(points, light, wide + 0.014 * rim);
      stroke(points, ink, wide);
      if (color && wide > fine * 2.4) stroke(points, color, wide * 0.52);
    },
    wire: (points, wide) => stroke(points, ink, wide),
    glass: fill,
    dots: (points, size, closed = false) => {
      const wide = Math.max(size * mix(0.45, 1.22, cutwork), fine * 1.05);
      ctx.strokeStyle = light;
      ctx.lineWidth = wide;
      ctx.setLineDash([0.0001, Math.max(wide * mix(5, 1.5, cutwork), fine * 2.6)]);
      ctx.beginPath();
      trace(ctx, points, closed);
      ctx.stroke();
      ctx.setLineDash([]);
    },
    lace: (points, step) => {
      const gap = Math.max(step * mix(2.5, 0.8, cutwork), fine * 3.4);
      const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
      const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      ctx.save();
      ctx.beginPath();
      trace(ctx, points);
      ctx.clip();
      ctx.strokeStyle = light;
      ctx.lineWidth = Math.max(step * mix(0.32, 0.46, cutwork), fine);
      ctx.setLineDash([0.0001, gap]);
      ctx.beginPath();
      for (let i = 0; top + i * gap * 0.62 < bottom; i++) {
        const y = top + (i + 0.5) * gap * 0.62;
        ctx.moveTo(left + (i % 2) * gap * 0.5, y);
        ctx.lineTo(right, y);
      }
      ctx.stroke();
      ctx.restore();
    },
    cut: (points, color = light) => fill(points, color),
    slit: (points, wide) => stroke(points, light, wide),
    round: (x, y, r, color) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fill();
    },
    fine,
  };
}

interface Role {
  own: number[];
  a: string;
  b: string;
  c: string;
  tints: Tints;
}

const leaf = (x: number, y: number, angle: number, long: number, wide: number): Pt[] => {
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const at = (u: number, v: number, corner?: 1): Pt => [x + c * u * long - s * v * wide, y + s * u * long + c * v * wide, corner];
  return [at(0, 0, 1), at(0.35, 0.5), at(0.7, 0.36), at(1, 0, 1), at(0.7, -0.36), at(0.35, -0.5)];
};

/** A jointed arm with bands, long fingers and a rod down to the hand of the player. */
function drawArm(k: Knife, x: number, y: number, up: number, low: number, long: number, wide: number, color: string, band: string, rod = true): [number, number] {
  const elbow: Pt = [x + Math.cos(up) * long, y + Math.sin(up) * long];
  const hand: Pt = [elbow[0] + Math.cos(low) * long * 0.92, elbow[1] + Math.sin(low) * long * 0.92];
  if (rod) k.wire([[hand[0], hand[1]], [hand[0] * 0.75, 0.16]], 0.009);
  k.limb([[x, y], elbow], wide, color);
  k.limb([elbow, hand], wide * 0.84, color);
  for (const turn of [-0.42, -0.05, 0.36]) {
    const [c, s] = [Math.cos(low + turn), Math.sin(low + turn)];
    k.wire([hand, [hand[0] + c * wide * 1.1, hand[1] + s * wide * 1.1], [hand[0] + c * wide * 1.9 - s * wide * 0.35, hand[1] + s * wide * 1.9 + c * wide * 0.35]], wide * 0.36);
  }
  if (wide > k.fine * 3) {
    for (const [from, to, t] of [[[x, y], elbow, 0.5], [elbow, hand, 0.82]] as const) {
      const [px, py] = [mix(from[0], to[0], t), mix(from[1], to[1], t)];
      const angle = Math.atan2(to[1] - from[1], to[0] - from[0]) + Math.PI / 2;
      const [c, s] = [Math.cos(angle) * wide * 0.62, Math.sin(angle) * wide * 0.62];
      k.limb([[px - c, py - s], [px + c, py + s]], wide * 0.72, band);
    }
  }
  k.dots([[elbow[0], elbow[1]], [elbow[0] + 0.0001, elbow[1]]], wide * 0.4);
  return [hand[0], hand[1]];
}

const POSES = [
  [1.95, 1.1, 0.95, -0.55],
  [2.45, 0.75, 0.55, -1.15],
  [2.1, 2.5, 0.8, 0.15],
  [2.7, 3.6, 1.15, 0.35],
] as const;

/** The slim face of the noble figures: forehead and nose make one long line. */
function drawFace(k: Knife, { tints }: Role, color: string) {
  k.shape([[-0.03, -0.745], [0.035, -0.745], [0.04, -0.68], [-0.035, -0.68]], color);
  k.shape(
    [[-0.035, -0.725], [-0.07, -0.78], [-0.06, -0.85], [0, -0.885], [0.055, -0.872], [0.11, -0.825], [0.195, -0.752, 1], [0.186, -0.735, 1], [0.13, -0.745], [0.137, -0.727], [0.118, -0.719], [0.122, -0.703], [0.095, -0.687], [0.05, -0.697], [0.01, -0.707]],
    color,
  );
  k.glass([[0.036, -0.822], [0.08, -0.815], [0.118, -0.784, 1], [0.076, -0.79]], tints.ink);
  if (k.fine < 0.012) {
    k.round(0.081, -0.803, 0.0075, tints.light);
    k.wire([[0.018, -0.843], [0.07, -0.845], [0.118, -0.812]], 0.008);
    k.wire([[0.1, -0.721], [0.122, -0.725]], 0.006);
  }
}

function drawEarring(k: Knife, color: string) {
  k.shape([[-0.015, -0.785], [-0.055, -0.83], [-0.13, -0.865], [-0.185, -0.92, 1], [-0.17, -0.83], [-0.115, -0.77], [-0.05, -0.752]], color);
  k.dots([[-0.04, -0.785], [-0.1, -0.82], [-0.155, -0.868]], 0.013);
}

function drawHero(k: Knife, role: Role) {
  const { own, a, b, c, tints } = role;
  const [backUp, backLow, frontUp, frontLow] = pick(POSES, own[0]);
  const body = own[1] < 0.35 ? undefined : tints.gold;
  const skin = own[1] < 0.35 ? tints.ink : tints.gold;
  k.wire([[0, -0.6], [0.015, 0.16]], 0.016);
  drawArm(k, -0.12, -0.645, backUp, backLow, 0.2, 0.036, skin, b);
  k.shape([[-0.07, -0.34], [0.01, -0.33], [-0.02, -0.2], [-0.045, -0.1], [-0.048, -0.038], [0.03, -0.014], [0.035, 0, 1], [-0.1, 0, 1], [-0.105, -0.1], [-0.1, -0.2]], body);
  k.shape([[0, -0.34], [0.08, -0.33], [0.115, -0.2], [0.115, -0.1], [0.13, -0.038], [0.215, -0.014], [0.22, 0, 1], [0.085, 0, 1], [0.065, -0.1], [0.035, -0.2]], body);
  k.dots([[-0.098, -0.052], [-0.05, -0.05]], 0.015);
  k.dots([[0.078, -0.052], [0.122, -0.05]], 0.015);
  k.shape(
    [[-0.06, -0.49, 1], [0.065, -0.49, 1], [0.11, -0.4], [0.15, -0.3], [0.135, -0.19, 1], [0.065, -0.235], [0, -0.185, 1], [-0.06, -0.25], [-0.13, -0.16, 1], [-0.21, -0.1], [-0.3, -0.125, 1], [-0.215, -0.2], [-0.15, -0.32], [-0.105, -0.41]],
    a,
  );
  k.glass([[-0.27, -0.125, 1], [-0.2, -0.13], [-0.12, -0.21], [-0.05, -0.29], [0, -0.23, 1], [0.065, -0.275], [0.128, -0.225, 1], [0.135, -0.28], [0.06, -0.33], [-0.06, -0.33], [-0.15, -0.26]], b);
  k.dots([[-0.25, -0.128], [-0.16, -0.2], [-0.08, -0.28], [0, -0.265], [0.12, -0.255]], 0.014);
  k.lace([[-0.07, -0.46, 1], [0.07, -0.46, 1], [0.12, -0.35], [0.06, -0.345], [-0.06, -0.345], [-0.135, -0.29], [-0.1, -0.4]], 0.026);
  k.lace([[-0.24, -0.1, 1], [-0.19, -0.105], [-0.12, -0.18], [-0.05, -0.265], [-0.07, -0.235], [-0.14, -0.15]], 0.02);
  k.shape([[0.015, -0.48, 1], [0.08, -0.48, 1], [0.11, -0.33], [0.095, -0.19, 1], [0.062, -0.13, 1], [0.03, -0.19, 1], [0.04, -0.33]], c);
  k.dots([[0.052, -0.45], [0.075, -0.32], [0.063, -0.17]], 0.018);
  k.shape([[-0.15, -0.655], [-0.09, -0.69], [-0.01, -0.705], [0.07, -0.695], [0.145, -0.66], [0.115, -0.615], [0.075, -0.56], [0.066, -0.48, 1], [-0.06, -0.48, 1], [-0.06, -0.56], [-0.105, -0.615]], body);
  k.shape([[-0.075, -0.505, 1], [0.08, -0.505, 1], [0.08, -0.465, 1], [-0.075, -0.465, 1]], b);
  k.dots([[-0.055, -0.485], [0.065, -0.485]], 0.015);
  k.slit([[-0.1, -0.64], [-0.02, -0.56], [0.055, -0.52]], 0.01);
  k.shape([[-0.1, -0.69], [0, -0.71], [0.09, -0.69], [0.06, -0.625], [0, -0.59], [-0.06, -0.625]], c);
  k.dots([[-0.065, -0.66], [0, -0.62], [0.06, -0.66]], 0.015);
  drawFace(k, role, skin === tints.ink ? tints.skin : tints.gold);
  if (own[2] < 0.55) {
    k.shape(
      [[0.06, -0.878, 1], [0, -0.905], [-0.032, -0.94], [-0.02, -0.985], [0.035, -1], [0.09, -0.965, 1], [0.075, -1.035], [0, -1.065], [-0.085, -1.035], [-0.135, -0.96], [-0.145, -0.86], [-0.115, -0.775], [-0.06, -0.73, 1], [-0.055, -0.81], [-0.02, -0.87]],
      undefined,
    );
    k.dots([[0.06, -1.005], [0, -1.03], [-0.07, -1.005], [-0.105, -0.94], [-0.112, -0.86], [-0.085, -0.785]], 0.02);
  } else {
    k.shape(
      [[0.07, -0.875, 1], [0.07, -0.915, 1], [0.03, -0.935, 1], [0.045, -0.965, 1], [0.01, -0.985, 1], [0.015, -1.02], [-0.03, -1.11, 1], [-0.07, -1.02], [-0.065, -0.985, 1], [-0.095, -0.965, 1], [-0.085, -0.935, 1], [-0.12, -0.905, 1], [-0.11, -0.82], [-0.06, -0.75, 1], [-0.05, -0.84]],
      b,
    );
    k.dots([[0.05, -0.898], [-0.03, -0.888], [-0.095, -0.88]], 0.016);
    k.dots([[0.025, -0.952], [-0.07, -0.952]], 0.014);
    k.dots([[-0.028, -1.0], [-0.028, -1.06]], 0.018);
  }
  drawEarring(k, c);
  drawArm(k, 0.12, -0.64, frontUp, frontLow, 0.2, 0.036, skin, b);
}

function drawLady(k: Knife, role: Role) {
  const { own, a, b, c, tints } = role;
  const [backUp, backLow, frontUp, frontLow] = pick(POSES, own[0] * 0.75);
  k.wire([[0, -0.6], [0.015, 0.16]], 0.016);
  drawArm(k, -0.1, -0.645, backUp, backLow, 0.185, 0.032, tints.gold, c);
  k.shape([[0.05, -0.05], [0.12, -0.035], [0.2, -0.012], [0.205, 0, 1], [0.03, 0, 1]], tints.gold);
  k.shape([[-0.06, -0.5, 1], [0.06, -0.5, 1], [0.105, -0.41], [0.11, -0.25], [0.14, -0.025, 1], [0, -0.012], [-0.15, -0.018, 1], [-0.29, 0, 1], [-0.19, -0.11], [-0.13, -0.26], [-0.115, -0.41]], a);
  k.glass([[-0.27, -0.006, 1], [-0.19, -0.08], [-0.155, -0.14], [0, -0.115], [0.122, -0.14], [0.134, -0.035, 1], [0, -0.022], [-0.15, -0.026]], b);
  k.lace([[-0.085, -0.45, 1], [0.08, -0.45, 1], [0.1, -0.25], [0.115, -0.165, 1], [0, -0.14], [-0.145, -0.165, 1], [-0.115, -0.26], [-0.105, -0.4]], 0.03);
  k.dots([[-0.2, -0.05], [-0.12, -0.075], [0, -0.066], [0.12, -0.085]], 0.022);
  k.shape([[0.0, -0.49, 1], [0.06, -0.49, 1], [0.1, -0.32], [0.075, -0.13, 1], [0.045, -0.08, 1], [0.02, -0.13, 1], [0.035, -0.32]], c);
  k.dots([[0.035, -0.45], [0.067, -0.31], [0.048, -0.13]], 0.016);
  k.shape([[-0.125, -0.655], [-0.08, -0.69], [0, -0.705], [0.07, -0.69], [0.12, -0.655], [0.085, -0.6], [0.06, -0.5, 1], [-0.06, -0.5, 1], [-0.09, -0.6]], tints.gold);
  k.glass([[-0.1, -0.612], [0, -0.6], [0.095, -0.615], [0.063, -0.5, 1], [-0.06, -0.5, 1]], b);
  k.dots([[-0.075, -0.575], [0, -0.563], [0.075, -0.578]], 0.014);
  k.shape([[-0.07, -0.51, 1], [0.072, -0.51, 1], [0.072, -0.475, 1], [-0.07, -0.475, 1]], c);
  k.dots([[-0.06, -0.672], [0, -0.648], [0.06, -0.672]], 0.014);
  k.shape([[-0.04, -0.77], [-0.08, -0.72], [-0.15, -0.71], [-0.205, -0.76], [-0.2, -0.83], [-0.14, -0.87], [-0.07, -0.85]]);
  k.dots([[-0.09, -0.755], [-0.15, -0.75], [-0.165, -0.8], [-0.12, -0.83]], 0.018);
  drawFace(k, role, tints.skin);
  k.shape([[0.075, -0.87, 1], [0.03, -0.915], [-0.05, -0.92], [-0.105, -0.87], [-0.1, -0.79], [-0.06, -0.745, 1], [-0.05, -0.82], [0, -0.868]]);
  k.shape([[0.08, -0.875, 1], [0.07, -0.94, 1], [0.035, -0.92, 1], [0.01, -0.985, 1], [-0.025, -0.925, 1], [-0.065, -0.95, 1], [-0.07, -0.89, 1], [0, -0.898]], b);
  k.dots([[0.06, -0.898], [0, -0.92], [-0.055, -0.908]], 0.014);
  for (const [x, y] of [[-0.19, -0.71], [-0.215, -0.66], [-0.205, -0.61]]) k.shape(leaf(x, y, 1.6, 0.055, 0.04), c);
  const [hx, hy] = drawArm(k, 0.1, -0.64, frontUp, frontLow, 0.185, 0.032, tints.gold, c);
  // A flower in the raised hand
  if (own[3] < 0.6) {
    k.wire([[hx, hy], [hx + 0.02, hy - 0.09]], 0.01);
    for (let i = 0; i < 5; i++) k.shape(leaf(hx + 0.02, hy - 0.1, -Math.PI / 2 + (i - 2) * 0.62, 0.075, 0.045), i % 2 ? a : c);
  }
}

function drawGiant(k: Knife, role: Role) {
  const { own, a, b, c, tints } = role;
  const skin = c;
  k.wire([[0.02, -0.6], [0.02, 0.16]], 0.02);
  const [bx, by] = drawArm(k, -0.19, -0.67, -2.35, -1.45, 0.2, 0.066, skin, tints.gold, false);
  k.shape([[bx - 0.035, by + 0.08, 1], [bx + 0.03, by + 0.09, 1], [bx + 0.075, by - 0.12], [bx + 0.07, by - 0.2], [bx, by - 0.235], [bx - 0.08, by - 0.19], [bx - 0.075, by - 0.1]], b);
  k.dots([[bx - 0.045, by - 0.18], [bx + 0.045, by - 0.18]], 0.018);
  k.dots([[bx - 0.045, by - 0.12], [bx + 0.045, by - 0.12]], 0.018);
  k.dots([[bx - 0.025, by - 0.05], [bx + 0.03, by - 0.05]], 0.018);
  k.shape([[-0.17, -0.36], [0, -0.34], [-0.05, -0.2], [-0.12, -0.065], [0, -0.022], [0.005, 0, 1], [-0.22, 0, 1], [-0.235, -0.14], [-0.22, -0.26]], skin);
  k.shape([[0, -0.36], [0.17, -0.34], [0.24, -0.2], [0.21, -0.065], [0.33, -0.022], [0.335, 0, 1], [0.12, 0, 1], [0.105, -0.14], [0.05, -0.22]], skin);
  k.dots([[-0.215, -0.07], [-0.13, -0.066]], 0.02);
  k.dots([[0.125, -0.07], [0.205, -0.066]], 0.02);
  k.shape([[-0.17, -0.47, 1], [0.18, -0.47, 1], [0.24, -0.33], [0.2, -0.21, 1], [0.1, -0.27], [0.02, -0.2, 1], [-0.09, -0.27], [-0.21, -0.19, 1], [-0.25, -0.33]], a);
  k.lace([[-0.16, -0.43, 1], [0.17, -0.43, 1], [0.22, -0.33], [0.19, -0.245, 1], [0.1, -0.3], [0.02, -0.23, 1], [-0.09, -0.3], [-0.2, -0.225, 1], [-0.225, -0.33]], 0.034);
  k.dots([[-0.2, -0.2], [-0.09, -0.283], [0.02, -0.213], [0.1, -0.283], [0.192, -0.222]], 0.012);
  k.dots([[-0.17, -0.63], [-0.13, -0.55], [0, -0.52], [0.15, -0.55], [0.19, -0.63]], 0.013);
  k.shape([[-0.24, -0.68], [-0.12, -0.745], [0.06, -0.745], [0.2, -0.68], [0.225, -0.57], [0.19, -0.46, 1], [-0.17, -0.46, 1], [-0.2, -0.56]], skin);
  k.shape([[-0.19, -0.5, 1], [0.21, -0.5, 1], [0.21, -0.445, 1], [-0.19, -0.445, 1]], b);
  k.dots([[-0.15, -0.472], [0.17, -0.472]], 0.024);
  k.shape([[-0.17, -0.715], [0.02, -0.75], [0.16, -0.71], [0.1, -0.63], [0, -0.6], [-0.1, -0.63]], tints.gold);
  k.dots([[-0.11, -0.68], [0, -0.635], [0.11, -0.68]], 0.02);
  // Wild hair, open mouth and round eyes
  k.shape([[0.1, -0.97], [0.06, -1.06], [-0.02, -1.03], [-0.07, -1.09], [-0.13, -1.01], [-0.21, -1.03], [-0.21, -0.93], [-0.29, -0.89], [-0.23, -0.82], [-0.27, -0.74], [-0.17, -0.72], [-0.09, -0.71], [-0.03, -0.8], [0, -0.92]]);
  k.dots([[0.03, -1.0], [-0.07, -1.02], [-0.15, -0.96], [-0.2, -0.88], [-0.19, -0.79]], 0.02);
  k.shape(
    [[-0.05, -0.73], [-0.1, -0.84], [-0.05, -0.95], [0.05, -0.985], [0.14, -0.945], [0.17, -0.905], [0.25, -0.93], [0.295, -0.875], [0.25, -0.835], [0.215, -0.832], [0.245, -0.795, 1], [0.13, -0.79, 1], [0.215, -0.745, 1], [0.15, -0.7], [0.06, -0.7]],
    skin,
  );
  k.cut([[0.2, -0.8, 1], [0.225, -0.795, 1], [0.212, -0.77, 1]], tints.light);
  k.cut([[0.165, -0.766, 1], [0.19, -0.752, 1], [0.196, -0.79, 1]], tints.light);
  k.round(0.105, -0.888, 0.047, tints.ink);
  k.round(0.105, -0.888, 0.037, tints.light);
  k.round(0.115, -0.885, 0.018, tints.ink);
  k.wire([[0.05, -0.95], [0.11, -0.955], [0.165, -0.925]], 0.016);
  k.shape([[0.11, -0.965, 1], [0.08, -1.03, 1], [0.03, -0.995, 1], [-0.02, -1.055, 1], [-0.055, -0.98, 1], [-0.11, -0.99, 1], [-0.09, -0.92, 1], [0, -0.96]], tints.gold);
  k.dots([[0.08, -0.985], [0, -0.985], [-0.07, -0.95]], 0.016);
  k.round(-0.05, -0.82, 0.032, tints.ink);
  k.round(-0.05, -0.82, 0.02, tints.gold);
  drawArm(k, 0.18, -0.665, own[0] < 0.5 ? 1.2 : 0.85, own[0] < 0.5 ? 0.1 : -0.5, 0.2, 0.066, skin, tints.gold);
}

function drawJester(k: Knife, role: Role) {
  const { own, a, b, c, tints } = role;
  k.wire([[0, -0.4], [0.01, 0.16]], 0.016);
  drawArm(k, -0.11, -0.49, 2.2, own[0] < 0.5 ? 0.9 : 1.6, 0.16, 0.044, tints.ink, c);
  k.shape([[-0.13, -0.2], [-0.03, -0.2], [-0.05, -0.07], [0.02, -0.02], [0.025, 0, 1], [-0.13, 0, 1], [-0.14, -0.1]]);
  k.shape([[0.03, -0.2], [0.13, -0.2], [0.12, -0.07], [0.2, -0.02], [0.205, 0, 1], [0.05, 0, 1], [0.04, -0.1]]);
  k.shape([[-0.12, -0.57], [0.04, -0.585], [0.13, -0.5], [0.205, -0.37], [0.17, -0.22], [0.02, -0.17], [-0.17, -0.19], [-0.25, -0.31], [-0.18, -0.46]]);
  const checks: Pt[] = [[-0.225, -0.36, 1], [-0.05, -0.31], [0.2, -0.35, 1], [0.185, -0.23], [0.13, -0.13, 1], [0, -0.115], [-0.17, -0.13, 1], [-0.245, -0.25]];
  k.shape(checks, a);
  for (const [x, y] of [[-0.18, -0.29], [-0.08, -0.26], [0.02, -0.255], [0.12, -0.28], [-0.13, -0.205], [-0.03, -0.18], [0.07, -0.18]]) {
    k.glass([[x - 0.028, y - 0.026, 1], [x + 0.028, y - 0.026, 1], [x + 0.028, y + 0.026, 1], [x - 0.028, y + 0.026, 1]], b);
    k.round(x, y, Math.max(0.01, k.fine), tints.light);
  }
  k.dots([[-0.22, -0.345], [-0.05, -0.3], [0.19, -0.335]], 0.02);
  k.slit([[0.05, -0.43], [0.09, -0.41], [0.12, -0.43]], 0.009);
  k.dots([[-0.1, -0.53], [0, -0.49], [0.08, -0.53]], 0.018);
  k.shape([[-0.09, -0.6], [-0.13, -0.7], [-0.08, -0.8], [0.02, -0.83], [0.11, -0.79], [0.14, -0.73], [0.185, -0.715], [0.18, -0.675], [0.145, -0.67], [0.165, -0.625], [0.1, -0.57], [0, -0.56]], tints.skin);
  k.wire([[0.155, -0.632], [0.1, -0.612], [0.055, -0.64]], 0.013);
  k.round(0.085, -0.725, 0.028, tints.ink);
  k.round(0.092, -0.73, 0.013, tints.light);
  k.wire([[0.03, -0.765], [0.08, -0.782], [0.12, -0.768]], 0.012);
  k.shape([[0.05, -0.825, 1], [0, -0.85], [-0.02, -0.92], [-0.07, -0.93], [-0.09, -0.88], [-0.13, -0.82], [-0.15, -0.72], [-0.11, -0.66, 1], [-0.07, -0.75], [-0.03, -0.805]]);
  k.dots([[0, -0.832], [-0.075, -0.79], [-0.115, -0.72]], 0.018);
  k.shape(leaf(-0.05, -0.69, 2.4, 0.07, 0.05), c);
  drawArm(k, 0.09, -0.49, own[1] < 0.5 ? 0.3 : 0.75, own[1] < 0.5 ? -0.75 : -0.1, 0.17, 0.046, tints.ink, c);
}

function drawDeer(k: Knife, { own, a, b, c, tints }: Role) {
  const lift = mix(-0.03, 0.05, own[0]);
  k.wire([[-0.04, -0.4], [-0.02, 0.16]], 0.016);
  const leg = (points: Pt[], color?: string) => {
    k.limb([points[0], points[1]], 0.05, color);
    k.limb([points[1], points[2]], 0.032, color);
    k.wire([points[2], [points[2][0] + 0.035, points[2][1] + 0.004]], 0.026);
  };
  leg([[-0.2, -0.33], [-0.13, -0.18], [-0.19, 0]], b);
  leg([[0.13, -0.32], [0.29, -0.24 - lift], [0.25, -0.09 - lift]], b);
  for (const [points, wide] of [
    [[[0.27, -0.72], [0.22, -0.84], [0.24, -0.98], [0.32, -1.08]], 0.022],
    [[[0.235, -0.82], [0.31, -0.88], [0.36, -0.97]], 0.018],
    [[[0.23, -0.92], [0.16, -0.97], [0.14, -1.05]], 0.018],
    [[[0.245, -0.72], [0.14, -0.8], [0.08, -0.93], [0.09, -1.02]], 0.02],
    [[[0.12, -0.83], [0.03, -0.86], [0, -0.93]], 0.016],
  ] as [Pt[], number][]) k.wire(points, wide);
  k.shape([[-0.32, -0.43], [-0.36, -0.5], [-0.41, -0.48], [-0.39, -0.4], [-0.32, -0.37]], c);
  k.shape(
    [[-0.32, -0.42], [-0.21, -0.485], [0, -0.45], [0.13, -0.5], [0.19, -0.6], [0.21, -0.7], [0.28, -0.755], [0.36, -0.725], [0.45, -0.665], [0.455, -0.63], [0.38, -0.622], [0.325, -0.6], [0.29, -0.49], [0.23, -0.36], [0.12, -0.295], [-0.06, -0.295], [-0.2, -0.29], [-0.31, -0.33]],
    a,
  );
  k.glass([[-0.26, -0.33], [-0.1, -0.345], [0.08, -0.345], [0.19, -0.38], [0.12, -0.31], [-0.06, -0.31], [-0.2, -0.305]], tints.skin);
  k.dots([[-0.28, -0.44], [-0.19, -0.46], [0, -0.425], [0.13, -0.465], [0.21, -0.58], [0.24, -0.69]], 0.018);
  for (const [x, y, r] of [[-0.2, -0.385, 0.052], [0.13, -0.4, 0.048]]) {
    for (let i = 0; i < 6; i++) k.cut(leaf(x, y, (i / 6) * TAU, r, r * 0.55), i % 2 ? tints.light : c);
    k.round(x, y, r * 0.24, tints.ink);
  }
  k.lace([[-0.13, -0.445], [0, -0.42], [0.09, -0.44], [0.07, -0.37], [-0.03, -0.355], [-0.13, -0.365]], 0.03);
  k.lace([[0.2, -0.57], [0.23, -0.67], [0.29, -0.69], [0.32, -0.63], [0.29, -0.55]], 0.024);
  k.shape([[0.17, -0.545], [0.31, -0.51], [0.3, -0.465], [0.145, -0.505]], b);
  k.dots([[0.19, -0.52], [0.285, -0.493]], 0.015);
  k.shape(leaf(0.24, -0.72, 3.5, 0.13, 0.07), b);
  k.glass([[0.31, -0.71], [0.35, -0.705], [0.37, -0.68, 1], [0.33, -0.68]], tints.ink);
  k.round(0.44, -0.65, 0.012, tints.ink);
  leg([[-0.25, -0.35], [-0.31, -0.18], [-0.27, 0]], a);
  leg([[0.16, -0.34], [0.15, -0.17], [0.17, 0]], a);
}

function drawBird(k: Knife, { own, a, b, c, tints }: Role) {
  const lift = mix(0.85, 1.1, own[0]);
  k.wire([[0.02, -0.4], [0.02, 0.36]], 0.016);
  // The tail sweeps up behind in long feathers with a cut eye at each end
  for (let i = 0; i < 6; i++) {
    const angle = Math.PI + 0.02 + i * 0.235 * lift;
    const long = 0.47 - Math.abs(i - 2.5) * 0.026;
    const [c1, s1] = [Math.cos(angle), Math.sin(angle)];
    const tip: Pt = [-0.08 + c1 * long, -0.47 + s1 * long];
    k.limb([[-0.06, -0.47], [-0.08 + c1 * long * 0.5 + 0.02, -0.45 + s1 * long * 0.42], tip], 0.03, i % 2 ? b : a);
    k.shape(leaf(tip[0] - c1 * 0.09, tip[1] - s1 * 0.09, angle, 0.19, 0.115), i % 2 ? a : b);
    k.round(tip[0], tip[1], 0.031, tints.ink);
    k.round(tip[0], tip[1], 0.021, tints.light);
    k.round(tip[0], tip[1], 0.009, c);
  }
  k.wire([[0.03, -0.38], [0.02, -0.27], [0.07, -0.26]], 0.016);
  k.wire([[0.09, -0.39], [0.1, -0.27], [0.15, -0.26]], 0.016);
  k.limb([[-0.09, -0.245], [0.05, -0.255], [0.23, -0.245]], 0.03, tints.gold);
  for (const [x, turn] of [[0.17, -1.9], [0.2, -1.5], [0.235, -1.1]]) {
    const end: Pt = [x + Math.cos(turn) * 0.13, -0.73 + Math.sin(turn) * 0.13];
    k.wire([[0.2, -0.72], end], 0.012);
    k.shape(leaf(end[0], end[1] + 0.012, turn, 0.055, 0.04), c);
  }
  k.shape([[0.27, -0.7, 1], [0.38, -0.665], [0.4, -0.63, 1], [0.27, -0.64, 1]], tints.gold);
  k.shape([[-0.16, -0.5], [-0.02, -0.55], [0.1, -0.61], [0.13, -0.7], [0.2, -0.745], [0.27, -0.72], [0.295, -0.66], [0.27, -0.55], [0.18, -0.42], [0.04, -0.365], [-0.1, -0.4]], a);
  k.dots([[0.16, -0.585], [0.21, -0.57], [0.25, -0.585]], 0.018);
  k.lace([[0.13, -0.545], [0.26, -0.555], [0.22, -0.46], [0.1, -0.385], [0, -0.385], [0.1, -0.44]], 0.026);
  k.round(0.215, -0.685, 0.024, tints.light);
  k.round(0.222, -0.685, 0.013, tints.ink);
  k.shape([[0.15, -0.5], [0.05, -0.565], [-0.08, -0.6], [-0.22, -0.7, 1], [-0.19, -0.6], [-0.25, -0.6, 1], [-0.18, -0.51], [-0.22, -0.49, 1], [-0.1, -0.43], [0.05, -0.42]], b);
  k.dots([[0.09, -0.49], [-0.02, -0.53], [-0.14, -0.6]], 0.02);
  k.dots([[0.07, -0.455], [-0.05, -0.475], [-0.15, -0.525]], 0.016);
}

/** The tree of life opens and closes a play: gate, guardians, branches and birds in the shape of a leaf. */
function drawTree(k: Knife, { own, a, b, c, tints }: Role) {
  const { ink, light, gold } = tints;
  const edge: Pt[] = [[0.16, 0, 1], [0.185, -0.08], [0.31, -0.18], [0.4, -0.35], [0.375, -0.56], [0.255, -0.75], [0.13, -0.92], [0.055, -1.09], [0, -1.3, 1]];
  const inset = (amount: number): Pt[] => edge.map(([x, y, corner]) => [x * (1 - amount * 1.15), -0.56 + (y + 0.56) * (1 - amount * 0.8), corner]);
  k.wire([[0, -0.1], [0, 0.16]], 0.024);
  for (let i = 0; i < 9; i++) {
    const at = edge[1 + (i % 8)];
    if (i > 6) continue;
    const turn = mix(0.5, -1.35, i / 7);
    for (const side of [1, -1]) k.shape(leaf(side * at[0] * 0.96, at[1], side > 0 ? turn : Math.PI - turn, 0.1, 0.085), i % 2 ? b : c);
  }
  k.shape(mirrored(edge));
  k.glass(mirrored(inset(0.09)), gold);
  k.glass(mirrored(inset(0.13)), ink);
  k.glass(mirrored(inset(0.15)), lerpColor(a, ink, 0.25));
  k.dots(mirrored(inset(0.045)), 0.019, true);
  const both = (draw: (side: number) => void) => [1, -1].forEach(draw);
  // Branches with leaves and blossoms
  k.wire([[0, -0.3], [0.006, -0.6], [0, -1.02]], 0.045);
  k.slit([[0, -0.36], [0.004, -0.6], [0, -0.98]], 0.008);
  for (let i = 0; i < 6; i++) {
    const y = -0.42 - i * 0.105;
    const reach = [0.24, 0.235, 0.2, 0.155, 0.11, 0.07][i];
    both((side) => {
      const end: Pt = [side * reach, y - 0.05];
      k.wire([[0, y + 0.03], [side * reach * 0.55, y - 0.035], end, [side * reach * 0.94, y + 0.012]], 0.02);
      const color = [b, c, gold][wrapIndex(i + Math.floor(own[0] * 3), 3)];
      for (const [t, turn] of [[0.35, -1.9], [0.62, -1.2], [0.6, 1.3], [0.95, -0.7], [1, 0.4]]) {
        const [x0, y0] = [side * reach * t, y - 0.02 - 0.03 * t];
        k.cut(leaf(x0, y0, side > 0 ? turn : Math.PI - turn, 0.062, 0.05), t > 0.9 ? light : color);
      }
      if (i % 2 === 0 && reach > 0.1) {
        k.round(side * reach * 0.98, y - 0.052, 0.03, ink);
        k.round(side * reach * 0.98, y - 0.052, 0.023, c);
        k.round(side * reach * 0.98, y - 0.052, 0.009, light);
      }
    });
  }
  for (let i = 0; i < 5; i++) k.cut(leaf(0, -1.02, -Math.PI / 2 + (i - 2) * 0.55, 0.085, 0.05), i % 2 ? c : light);
  // Gate and steps
  k.glass([[-0.11, -0.05, 1], [0.11, -0.05, 1], [0.11, -0.21, 1], [-0.11, -0.21, 1]], ink);
  for (const [y, wide] of [[-0.205, 0.17], [-0.275, 0.115]]) {
    k.glass([[-wide, y, 1], [-wide * 0.55, y - 0.03], [0, y - 0.085, 1], [wide * 0.55, y - 0.03], [wide, y, 1], [wide * 0.8, y + 0.016], [-wide * 0.8, y + 0.016]], ink);
    k.glass([[-wide * 0.8, y - 0.004, 1], [-wide * 0.4, y - 0.03], [0, y - 0.07, 1], [wide * 0.4, y - 0.03], [wide * 0.8, y - 0.004, 1]], b);
    k.dots([[-wide * 0.7, y + 0.006], [wide * 0.7, y + 0.006]], 0.012);
  }
  both((side) => {
    k.glass([[side * 0.008, -0.055, 1], [side * 0.048, -0.055, 1], [side * 0.048, -0.17, 1], [side * 0.008, -0.18, 1]], gold);
    k.dots([[side * 0.028, -0.075], [side * 0.028, -0.155]], 0.014);
    k.glass([[side * 0.068, -0.055, 1], [side * 0.092, -0.055, 1], [side * 0.092, -0.19, 1], [side * 0.068, -0.19, 1]], c);
    // Two guardians turned to the gate
    const beast: Pt[] = [[0.13, -0.05, 1], [0.13, -0.13], [0.125, -0.175], [0.15, -0.205], [0.185, -0.2], [0.195, -0.165], [0.235, -0.14], [0.255, -0.19], [0.275, -0.2], [0.265, -0.13], [0.245, -0.09], [0.24, -0.05, 1], [0.21, -0.05, 1], [0.2, -0.09], [0.16, -0.09], [0.155, -0.05, 1]];
    k.cut(beast.map(([x, y, corner]): Pt => [side * x, y + 0.002, corner]), light);
    k.round(side * 0.147, -0.18, 0.007, ink);
  });
  k.dots([[-0.17, -0.03], [0.17, -0.03]], 0.018);
  // Birds in the branches
  both((side) => {
    const bird: Pt[] = [[0.03, 0], [0.075, -0.03], [0.1, -0.075], [0.13, -0.07], [0.155, -0.058, 1], [0.128, -0.045], [0.115, -0.005], [0.07, 0.022], [0.0, 0.04, 1], [-0.045, 0.075, 1], [-0.01, 0.02]];
    k.cut(bird.map(([x, y, corner]): Pt => [side * (0.04 + x * 0.9), -0.65 + y * 0.9 - own[1] * 0.02, corner]), light);
  });
}

function drawSwallow(k: Knife, body: string, wing: string, down: number) {
  k.wire([[0, 0], [-0.03, down]], 0.007);
  k.shape([[0.13, -0.03, 1], [0.08, -0.055], [0.02, -0.03], [-0.06, 0], [-0.17, -0.02, 1], [-0.11, 0.02], [-0.16, 0.07, 1], [-0.05, 0.05], [0.05, 0.03]], body);
  k.shape([[0.045, -0.02], [0, -0.08], [-0.06, -0.17, 1], [-0.065, -0.08], [-0.03, 0]], wing);
  k.dots([[0.01, -0.035], [-0.045, -0.12]], 0.012);
}

const PUPPETS = [drawHero, drawLady, drawGiant, drawJester, drawDeer, drawBird, drawTree] as const;
const SCALES = [0.55, 0.55, 0.54, 0.57, 0.54, 0.57, 0.49];
const [HERO, LADY, GIANT, JESTER, DEER, BIRD, TREE] = [0, 1, 2, 3, 4, 5, 6];

/** Who plays on the left and on the right of the lamp. */
const CASTS = [
  [LADY, HERO, GIANT, JESTER],
  [JESTER, HERO, BIRD, LADY],
  [DEER, LADY, HERO, GIANT],
  [GIANT, JESTER, HERO, BIRD],
  [HERO, DEER, LADY, HERO],
  [BIRD, HERO, GIANT, DEER],
  [LADY, JESTER, DEER, HERO],
] as const;

/** Gongs, drums and metal bars in front of the stage. */
function drawBand(ctx: Ctx, from: number, tints: Tints, thin: number, own: number[]) {
  const y = 0.485;
  const k = knife(ctx, tints, thin, 0.7, undefined, 0.42);
  const color = (i: number) => pick(tints.glass, (own[1] + i * 0.37) % 1);
  const gong = (x: number, cy: number, r: number, c: string) => {
    k.round(x, cy, r, c);
    k.round(x, cy, r * 0.72, lerpColor(c, tints.ink, 0.3));
    k.round(x, cy, r * 0.3, tints.light);
  };
  for (let i = 0; i < 5; i++) {
    const x = from + (i + 0.5) * (SCENE / 5);
    const kind = Math.floor(own[0] * 4 + i) % 4;
    const c = color(i);
    if (kind === 0) {
      // Two gongs hang in a carved frame
      k.limb([[x - 0.12, y], [x - 0.12, y - 0.085]], 0.014, tints.gold);
      k.limb([[x + 0.12, y], [x + 0.12, y - 0.085]], 0.014, tints.gold);
      k.limb([[x - 0.145, y - 0.088], [x, y - 0.1], [x + 0.145, y - 0.088]], 0.018, c);
      gong(x - 0.05, y - 0.042, 0.04, tints.gold);
      gong(x + 0.058, y - 0.045, 0.034, tints.gold);
    } else if (kind === 1) {
      // Pot gongs in a rack
      k.shape([[x - 0.15, y, 1], [x + 0.15, y, 1], [x + 0.16, y - 0.034, 1], [x - 0.16, y - 0.034, 1]], c);
      k.dots([[x - 0.135, y - 0.016], [x + 0.135, y - 0.016]], 0.009);
      for (let j = 0; j < 5; j++) {
        const px = x - 0.12 + j * 0.06;
        k.glass([[px - 0.025, y - 0.034, 1], [px - 0.022, y - 0.058], [px, y - 0.066], [px + 0.022, y - 0.058], [px + 0.025, y - 0.034, 1]], tints.gold);
        k.round(px, y - 0.066, 0.008, tints.light);
      }
    } else if (kind === 2) {
      // A long drum on its stand
      k.wire([[x - 0.06, y], [x - 0.03, y - 0.04]], 0.012);
      k.wire([[x + 0.06, y], [x + 0.03, y - 0.04]], 0.012);
      k.shape([[x - 0.12, y - 0.03, 1], [x - 0.04, y - 0.014], [x + 0.05, y - 0.014], [x + 0.115, y - 0.034, 1], [x + 0.115, y - 0.076, 1], [x + 0.05, y - 0.096], [x - 0.04, y - 0.096], [x - 0.12, y - 0.08, 1]], c);
      for (let j = 0; j < 5; j++) k.slit([[x - 0.1 + j * 0.042, y - 0.022], [x - 0.079 + j * 0.042, y - 0.088]], 0.005);
      k.glass([[x - 0.126, y - 0.03], [x - 0.112, y - 0.055], [x - 0.126, y - 0.08], [x - 0.14, y - 0.055]], tints.light);
    } else {
      // Metal bars over a carved box
      k.shape([[x - 0.15, y, 1], [x + 0.13, y, 1], [x + 0.15, y - 0.05, 1], [x + 0.1, y - 0.036], [x - 0.12, y - 0.036], [x - 0.17, y - 0.05, 1]], c);
      for (let j = 0; j < 7; j++) k.glass([[x - 0.12 + j * 0.034, y - 0.046, 1], [x - 0.096 + j * 0.034, y - 0.046, 1], [x - 0.096 + j * 0.034, y - 0.066, 1], [x - 0.12 + j * 0.034, y - 0.066, 1]], tints.gold);
      k.dots([[x - 0.12, y - 0.016], [x + 0.11, y - 0.016]], 0.009);
    }
  }
}

function drawLamp(ctx: Ctx, x: number, tints: Tints, thin: number, warm: string) {
  const k = knife(ctx, tints, thin, 0.6, undefined, 0.42);
  for (const dx of [-0.045, 0.045]) k.wire([[x + dx, -0.42], [x + dx, -0.235]], 0.005);
  k.shape([[x - 0.085, -0.24, 1], [x + 0.085, -0.24, 1], [x + 0.05, -0.2], [x + 0.014, -0.186], [x, -0.168, 1], [x - 0.014, -0.186], [x - 0.05, -0.2]], tints.gold);
  k.dots([[x - 0.055, -0.224], [x + 0.055, -0.224]], 0.01);
  k.cut([[x - 0.03, -0.245], [x - 0.032, -0.28], [x + 0.004, -0.345, 1], [x + 0.03, -0.285], [x + 0.028, -0.245]], warm);
  k.cut([[x - 0.015, -0.245], [x - 0.017, -0.268], [x + 0.002, -0.305, 1], [x + 0.016, -0.268], [x + 0.014, -0.245]], tints.light);
}

// scheme-mode: semantic — puppets in the darkest tone with every foreground as coloured leather, lit screen from the warmest colour
export const shadowPuppetTheatre: PatternGenerator = {
  name: 'shadow-puppet-theatre',
  displayName: 'Shadow Puppet Theatre',
  description:
    'Leather shadow puppets play on a screen lit by an oil lamp: slim heroes with long noses, a queen, a giant, a jester, a deer, a peacock and the tree of life, cut with fine holes. Wayang kulit, Java, Indonesia.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const puppetSize = getParam(options, paramDefs, 'puppetSize');
    const cutwork = getParam(options, paramDefs, 'cutwork');
    const lampLight = getParam(options, paramDefs, 'lampLight');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const unit = Math.min(width, height) / granularity;
    const thin = 1 / unit;
    const seen = pictureTest(options, { unit });

    // ── Colours ──
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const tones = [bg, ...fgColors].sort((a, b) => contrastRatio(a, '#ffffff') - contrastRatio(b, '#ffffff'));
    const [pale, ink] = [tones[0], tones[tones.length - 1]];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = visible.length > 0 ? visible : fgColors;
    const single = new Set(pool).size === 1;
    const strong = single ? [lerpColor(ink, pale, 0.45), lerpColor(ink, pale, 0.62), lerpColor(ink, pale, 0.3)] : withoutColor(withoutColor(pool, ink), pale);
    // Leather lets the light through, so a dark colour glows a little brighter than its paint
    const glass = strong.map((color) => lerpColor(color, pale, contrastRatio(color, ink) < 2.4 ? 0.3 : 0.08));
    const flame = single ? lerpColor(pale, ink, 0.3) : nearestHue(strong, 38);
    const gold = single ? lerpColor(pale, ink, 0.18) : lerpColor(flame, pale, 0.3);
    const light = lerpColor(pale, flame, 0.06);
    const tints: Tints = { ink, light, glass, gold, skin: lerpColor(gold, pale, 0.45) };
    const glow = [
      light,
      lerpColor(pale, flame, mix(0.42, 0.22, lampLight)),
      lerpColor(pale, flame, mix(0.95, 0.6, lampLight)),
      lerpColor(flame, single ? ink : lerpColor(nearestHue(strong, 14), ink, 0.35), mix(0.62, night ? 0.4 : 0.26, lampLight) * (single ? 0.55 : 1)),
    ];
    const cloth = single ? strong[0] : nearestHue(strong, 8);
    const dusk = lerpColor(ink, cloth, single ? 0 : 0.4);
    const trim = contrastingColor(cloth, [gold, pale, ink], 1.5);

    ctx.fillStyle = ink;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [shiftRoll, castRoll] = rolls(place(0), 2);
    const shift = (shiftRoll - 0.5) * 0.7;

    const rows = Math.ceil(halfY - 0.3);
    const cols = Math.ceil(halfX / SCENE) + 1;
    for (let row = -rows; row <= rows; row++) {
      ctx.save();
      ctx.translate(0, row);
      const scenes = Array.from({ length: cols * 2 + 1 }, (_, i) => {
        const col = i - cols;
        const x = (col + wrapIndex(row, 2) * 0.5) * SCENE + shift;
        const random = place(1, col, row);
        const cast = CASTS[wrapIndex(Math.floor(castRoll * CASTS.length) + col * 2 + row * 3, CASTS.length)];
        const tree = wrapIndex(col + row + Math.floor(castRoll * 40), 2) === 0;
        return { x, cast, tree, own: rolls(random, 8), roles: SLOTS.map(() => rolls(random, 8)) };
      }).filter(({ x }) => Math.abs(x) < halfX + SCENE);

      // Screens with the glow of a lamp in the middle of each scene
      for (const { x } of scenes) {
        const reach = mix(0.86, 1.18, lampLight);
        const shade = ctx.createRadialGradient(x, -0.2, 0.03, x, -0.1, reach);
        shade.addColorStop(0, glow[0]);
        shade.addColorStop(0.3, glow[1]);
        shade.addColorStop(0.66, glow[2]);
        shade.addColorStop(1, glow[3]);
        ctx.fillStyle = shade;
        ctx.fillRect(x - SCENE / 2 - thin, -0.5, SCENE + thin * 2, 1);
      }

      const roleOf = (roll: number[], seat: number): Role => {
        const at = Math.floor(roll[4] * glass.length) + seat;
        return { own: roll, a: glass[wrapIndex(at, glass.length)], b: glass[wrapIndex(at + 1, glass.length)], c: glass[wrapIndex(at + 2, glass.length)], tints };
      };
      const perform = (kind: number, x: number, y: number, size: number, facing: number, role: Role, far?: { tint: string; spread: number }) => {
        if (!seen(x, row + y - size * 0.4, size * 0.95)) return;
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(size * facing, size);
        PUPPETS[kind](knife(ctx, tints, thin / size, cutwork, far), role);
        ctx.restore();
      };

      // Puppets held away from the screen: larger, soft and without detail
      const blur = [[0.06, 0.08], [0.038, 0.16], [0.018, 0.24], [0, 0.32]];
      for (const [spread, depth] of blur) {
        for (const { x, cast, roles } of scenes) {
          for (const slot of [0, 3]) {
            const kind = cast[(slot + 2) % 4];
            const at = x + (slot === 0 ? -0.62 : 0.58) + (roles[slot][5] - 0.5) * 0.12;
            const size = SCALES[kind] * mix(1.16, 1.3, roles[slot][6]);
            perform(kind, at, FEET + 0.05, size, slot === 0 ? 1 : -1, roleOf(roles[slot], slot), { tint: lerpColor(glow[2], dusk, depth), spread });
          }
        }
      }

      for (const { x, cast, tree, own, roles } of scenes) {
        if (!tree && seen(x, row - 0.25, 0.25)) drawLamp(ctx, x, tints, thin, flame);
        SLOTS.forEach((dx, slot) => {
          const role = roleOf(roles[slot], slot);
          const at = x + dx + (roles[slot][5] - 0.5) * 0.05;
          if (slot === 2) {
            if (tree) perform(TREE, x, FEET + 0.035, SCALES[TREE] * Math.min(1.1, puppetSize), 1, role);
            else perform(pick([JESTER, DEER, LADY].filter((kind) => kind !== cast[1] && kind !== cast[2]), own[2]), x, FEET + 0.02, SCALES[JESTER] * 0.72 * puppetSize, own[3] < 0.5 ? 1 : -1, role);
            return;
          }
          const kind = cast[slot > 2 ? slot - 1 : slot];
          const high = kind === BIRD ? -0.04 : 0;
          perform(kind, at, FEET + high + (roles[slot][7] - 0.5) * 0.024, SCALES[kind] * puppetSize, slot < 2 ? 1 : -1, role);
        });
      }

      for (const { x, cast, tree, own } of scenes) {
        for (const side of tree ? [] : [-1, 1]) {
          if (cast[side < 0 ? 1 : 2] === DEER) continue;
          const [bx, by] = [x + side * mix(0.17, 0.2, own[4]), mix(-0.32, -0.24, side > 0 ? own[5] : own[6])];
          if (!seen(bx, row + by, 0.1)) continue;
          ctx.save();
          ctx.translate(bx, by);
          ctx.scale(-0.55 * side, 0.55);
          drawSwallow(knife(ctx, tints, thin / 0.55, cutwork, undefined, 0.7), pick(glass, own[side > 0 ? 6 : 5]), pick(glass, own[7]), (LOG - by) / 0.55);
          ctx.restore();
        }
      }

      // Banana log, players' floor with the instruments, and the valance
      const leafy = single ? lerpColor(ink, pale, 0.22) : lerpColor(nearestHue(strong, 110), ink, 0.35);
      ctx.fillStyle = ink;
      ctx.fillRect(-halfX, LOG - 0.008, halfX * 2, 0.5 - LOG + 0.008 + thin);
      ctx.fillStyle = leafy;
      ctx.fillRect(-halfX, LOG, halfX * 2, 0.042);
      ctx.fillStyle = lerpColor(leafy, pale, 0.28);
      ctx.fillRect(-halfX, LOG + 0.004, halfX * 2, Math.max(0.007, thin));
      ctx.fillStyle = lerpColor(ink, cloth, 0.3);
      ctx.fillRect(-halfX, LOG + 0.052, halfX * 2, 0.5 - LOG - 0.052 + thin);
      for (const { x, own } of scenes) drawBand(ctx, x - SCENE / 2, tints, thin, own);

      const wave = 0.095;
      const first = Math.floor((-halfX - shift) / wave) - 1;
      const count = Math.ceil((halfX * 2) / wave) + 3;
      ctx.fillStyle = withAlpha(ink, 0.25);
      ctx.fillRect(-halfX, -0.5, halfX * 2, 0.115);
      for (const [color, drop] of [[ink, 0.012], [trim, 0.006], [cloth, 0]] as const) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.rect(-halfX, -0.5 - thin, halfX * 2, 0.07 + thin);
        for (let i = 0; i < count; i++) {
          const cx = shift + (first + i + 0.5) * wave;
          ctx.moveTo(cx + wave / 2, -0.432);
          ctx.ellipse(cx, -0.432, wave / 2 + drop * 0.3, 0.033 + drop, 0, 0, Math.PI);
        }
        ctx.fill();
      }
      const k = knife(ctx, tints, thin, 0.8, undefined, 0.42);
      for (let i = 0; i < count; i++) {
        const cx = shift + (first + i + 0.5) * wave;
        const second = glass[wrapIndex(first + i, glass.length)];
        k.glass([[cx, -0.487, 1], [cx + 0.03, -0.458, 1], [cx, -0.429, 1], [cx - 0.03, -0.458, 1]], contrastingColor(cloth, [second, gold, ink], 1.35));
        k.round(cx, -0.458, Math.max(0.008, thin), light);
        k.round(cx - wave / 2, -0.458, Math.max(0.006, thin), trim);
        k.wire([[cx - wave / 2, -0.43], [cx - wave / 2, -0.405]], 0.006);
        k.round(cx - wave / 2, -0.4, 0.009, trim);
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
