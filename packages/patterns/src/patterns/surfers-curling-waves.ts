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
  { type: 'slider', key: 'waveSize', label: 'Wave Size', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'foam', label: 'Foam', min: 0.25, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'surfers', label: 'Surfers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type P = readonly [number, number];

/** Height of a wave of average size, and the distance between two in a row, in picture heights. */
const HIGH = 0.33;
const APART = 2.95;
const ROW = 0.345;
/** Body height of a grown-up. */
const BODY = 0.165;

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: P, b: P, t: number): P => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const range = (from: number, to: number, steps: number) => Array.from({ length: steps + 1 }, (_, i) => mix(from, to, i / steps));

interface Colors {
  bg: string;
  light: string;
  ink: string;
  foam: string;
  foamShade: string;
  /** Flat water between the waves, and the lines on it. */
  sea: string;
  swell: string;
  seaLine: string;
  /** From the lit crest to the deep foot, one list for each kind of water. */
  waters: string[][];
  deep: string;
  /** The line around people and boards in front of a wave. */
  riderCut?: string;
  brights: string[];
  skins: string[];
  hairs: string[];
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

function stroke(ctx: Ctx, color: string, width: number, trace: () => void) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  trace();
  ctx.stroke();
}

function polyline(ctx: Ctx, points: readonly P[]) {
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
}

function fill(ctx: Ctx, color: string, points: readonly P[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  polyline(ctx, points);
  ctx.closePath();
  ctx.fill();
}

/** A smooth curve through the points, `t` from 0 to 1. */
function curve(points: readonly P[], t: number): P {
  const at = Math.max(0, Math.min(0.9999, t)) * (points.length - 1);
  const i = Math.floor(at);
  const f = at - i;
  const [a, b, c, d] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(points.length - 1, i + 2)]];
  const axis = (k: 0 | 1) =>
    0.5 * (2 * b[k] + (c[k] - a[k]) * f + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * f * f + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * f * f * f);
  return [axis(0), axis(1)];
}

// ── People: 1 is the height of a grown-up, the board lies at y = 0 ──────────

/** Two joints of a limb: elbow and hand, or knee and foot. */
type Limb = readonly [number, number, number, number];
interface Pose {
  hip: P;
  neck: P;
  head: P;
  arms: readonly [Limb, Limb];
  legs: readonly [Limb, Limb];
}

const RIDING: Pose[] = [
  // Arms wide
  { hip: [-0.02, -0.4], neck: [0.05, -0.74], head: [0.09, -0.9], arms: [[0.24, -0.8, 0.44, -0.78], [-0.16, -0.72, -0.36, -0.82]], legs: [[0.2, -0.26, 0.24, 0], [-0.22, -0.24, -0.24, 0]] },
  // Tucked low, to fit in the tube
  { hip: [-0.14, -0.26], neck: [0.12, -0.48], head: [0.24, -0.6], arms: [[0.3, -0.36, 0.48, -0.34], [0.02, -0.34, -0.2, -0.44]], legs: [[0.16, -0.3, 0.18, 0], [-0.32, -0.2, -0.2, 0]] },
  // Leaning back into the wave, a hand in the water
  { hip: [-0.2, -0.32], neck: [-0.42, -0.58], head: [-0.48, -0.74], arms: [[-0.6, -0.46, -0.76, -0.34], [-0.24, -0.74, -0.04, -0.88]], legs: [[0.06, -0.28, 0.2, 0], [-0.26, -0.12, -0.16, 0]] },
  // Ten toes on the nose, chest out
  { hip: [0.3, -0.44], neck: [0.2, -0.78], head: [0.2, -0.95], arms: [[0.04, -0.7, -0.12, -0.56], [0.06, -0.62, -0.06, -0.46]], legs: [[0.34, -0.22, 0.36, 0], [0.24, -0.22, 0.27, 0]] },
  // Handstand
  { hip: [0.0, -0.66], neck: [0.02, -0.32], head: [0.07, -0.19], arms: [[0.17, -0.2, 0.14, 0], [-0.12, -0.2, -0.12, 0]], legs: [[0.14, -0.86, 0.02, -1.06], [-0.18, -0.82, -0.4, -0.9]] },
  // Cheering
  { hip: [-0.02, -0.42], neck: [0.0, -0.76], head: [0.02, -0.92], arms: [[0.19, -0.92, 0.27, -1.12], [-0.17, -0.92, -0.27, -1.12]], legs: [[0.17, -0.24, 0.2, 0], [-0.18, -0.24, -0.22, 0]] },
  // Bending far forward for speed
  { hip: [-0.2, -0.4], neck: [0.14, -0.56], head: [0.28, -0.62], arms: [[0.0, -0.44, -0.24, -0.66], [0.24, -0.4, 0.46, -0.24]], legs: [[0.14, -0.3, 0.18, 0], [-0.24, -0.22, -0.28, 0]] },
  // A turn off the top, shoulders twisted
  { hip: [0.02, -0.34], neck: [0.24, -0.62], head: [0.28, -0.78], arms: [[0.44, -0.66, 0.5, -0.86], [0.08, -0.52, -0.16, -0.66]], legs: [[0.24, -0.2, 0.2, 0], [-0.18, -0.26, -0.18, 0]] },
];
const AIR: Pose = { hip: [-0.04, -0.3], neck: [0.1, -0.6], head: [0.18, -0.74], arms: [[0.3, -0.76, 0.46, -0.94], [0.16, -0.36, 0.3, -0.06]], legs: [[0.2, -0.3, 0.2, 0], [-0.26, -0.26, -0.18, 0]] };
const FALLING: Pose[] = [
  { hip: [0, 0], neck: [0.12, 0.3], head: [0.2, 0.44], arms: [[0.34, 0.22, 0.5, 0.36], [-0.1, 0.32, -0.26, 0.5]], legs: [[0.22, -0.12, 0.36, -0.34], [-0.16, -0.16, -0.3, -0.38]] },
  { hip: [0, 0], neck: [-0.26, -0.18], head: [-0.4, -0.26], arms: [[-0.26, -0.4, -0.16, -0.58], [-0.36, 0.02, -0.56, 0.08]], legs: [[0.18, -0.2, 0.42, -0.24], [0.2, 0.08, 0.38, 0.22]] },
];
const SITTING: Pose[] = [
  // Hands on the thighs, looking out for the next wave
  { hip: [-0.06, -0.08], neck: [-0.04, -0.44], head: [0.0, -0.6], arms: [[0.06, -0.26, 0.17, -0.1], [-0.12, -0.24, 0.02, -0.08]], legs: [[0.22, -0.06, 0.26, 0.2], [0.14, -0.02, 0.12, 0.2]] },
  // Waving
  { hip: [-0.06, -0.08], neck: [-0.06, -0.44], head: [-0.03, -0.6], arms: [[0.12, -0.56, 0.18, -0.78], [-0.16, -0.24, -0.02, -0.08]], legs: [[0.22, -0.06, 0.26, 0.2], [0.14, -0.02, 0.12, 0.2]] },
  // Leaning back on both hands
  { hip: [-0.02, -0.08], neck: [-0.18, -0.4], head: [-0.2, -0.56], arms: [[-0.28, -0.24, -0.34, -0.04], [-0.24, -0.22, -0.28, -0.04]], legs: [[0.24, -0.1, 0.32, 0.18], [0.18, -0.04, 0.2, 0.2]] },
  // Shading the eyes
  { hip: [-0.06, -0.08], neck: [-0.02, -0.44], head: [0.02, -0.6], arms: [[0.18, -0.46, 0.13, -0.62], [-0.12, -0.24, 0.02, -0.08]], legs: [[0.22, -0.06, 0.26, 0.2], [0.14, -0.02, 0.12, 0.2]] },
];
const PADDLING: Pose = { hip: [-0.16, -0.1], neck: [0.18, -0.17], head: [0.32, -0.27], arms: [[0.36, -0.14, 0.4, 0.1], [0.38, -0.34, 0.54, -0.18]], legs: [[-0.4, -0.08, -0.62, -0.1], [-0.38, -0.12, -0.58, -0.2]] };
const RESTING: Pose = { hip: [-0.04, -0.09], neck: [-0.38, -0.12], head: [-0.52, -0.17], arms: [[-0.48, -0.3, -0.6, -0.17], [-0.5, -0.06, -0.62, -0.1]], legs: [[0.16, -0.34, 0.26, -0.06], [0.24, -0.1, 0.46, -0.07]] };

interface Look {
  skin: string;
  hair: string;
  suit: string;
  trim: string;
  outfit: number;
  style: number;
}

function newLook(rand: Rand, colors: Colors): Look {
  const [skin, hair, suit, trim, outfit, style] = rolls(rand, 6);
  const body = pick(colors.skins, skin);
  const cloth = contrastingColor(body, [pick(colors.brights, suit), ...colors.brights, colors.ink, colors.light], 1.5);
  return {
    skin: body,
    hair: contrastingColor(body, [pick(colors.hairs, hair), ...colors.hairs], 1.4),
    suit: cloth,
    trim: contrastingColor(cloth, [pick([colors.light, ...colors.brights], trim), colors.light, colors.ink], 1.7),
    outfit: Math.floor(outfit * 4),
    style: Math.floor(style * 5),
  };
}

function drawFigure(ctx: Ctx, pose: Pose, look: Look, cut: string, colors: Colors, px: number, { hideLegs = false, back = -1 } = {}) {
  const { skin, suit, trim, hair, outfit, style } = look;
  const { hip, neck, head, arms, legs } = pose;
  const sleeved = outfit === 0 || outfit === 2;
  const legged = outfit === 0;
  type Piece = [color: string, width: number, points: P[]];
  const arm = ([ex, ey, hx, hy]: Limb): Piece[] => {
    const elbow: P = [ex, ey];
    return [
      [skin, 0.085, [neck, elbow, [hx, hy]]],
      ...(sleeved ? ([[suit, 0.1, [neck, elbow, between(elbow, [hx, hy], legged ? 0.7 : 0.1)]]] as Piece[]) : []),
    ];
  };
  const leg = ([kx, ky, fx, fy]: Limb): Piece[] => {
    const knee: P = [kx, ky];
    return [
      [skin, 0.105, [hip, knee, [fx, fy]]],
      [skin, 0.075, [[fx, fy], [fx + (Math.abs(fy) < 0.02 ? 0.07 : 0.03), fy + (Math.abs(fy) < 0.02 ? 0 : -0.05)]]],
      ...(outfit === 1 ? [] : ([[suit, 0.135, legged ? [hip, knee, between(knee, [fx, fy], 0.72)] : [hip, between(hip, knee, 0.72)]]] as Piece[])),
    ];
  };
  const shoulder = between(neck, hip, 0.12);
  const body: Piece[] = [[outfit === 3 ? skin : suit, 0.19, [shoulder, hip]]];
  if (outfit === 3) body.push([suit, 0.18, [between(shoulder, hip, 0.86), hip]]);
  if (outfit !== 3) body.push([trim, 0.045, [between(shoulder, hip, 0.1), between(shoulder, hip, 0.9)]]);
  if (outfit === 1) body.push([trim, 0.19, [between(shoulder, hip, 0.55), between(shoulder, hip, 0.62)]]);
  body.push([skin, 0.08, [neck, head]]);
  const order: Piece[] = [...arm(arms[1]), ...(hideLegs ? [] : leg(legs[1])), ...body.slice(0, 1), ...(hideLegs ? [] : leg(legs[0])), ...body.slice(1), ...arm(arms[0])];

  const [hx, hy] = head;
  const up = Math.atan2(hy - neck[1], hx - neck[0]) + Math.PI / 2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const gap = Math.max(0.05, px * 1.2);
  for (const [, width, points] of order) stroke(ctx, cut, width + gap, () => polyline(ctx, points));
  disc(ctx, cut, hx, hy, 0.105 + gap / 2);
  // Hair that flies behind the head goes under it.
  ctx.save();
  ctx.translate(hx, hy);
  ctx.rotate(up);
  ctx.scale(-back, 1);
  if (style === 1 || style === 3) {
    const tail = () => {
      ctx.moveTo(-0.05, -0.07);
      ctx.quadraticCurveTo(-0.2, -0.1, style === 1 ? -0.3 : -0.22, style === 1 ? 0.02 : 0.14);
    };
    stroke(ctx, cut, 0.1 + gap, tail);
    stroke(ctx, hair, 0.1, tail);
  }
  if (style === 2) disc(ctx, hair, -0.02, -0.05, 0.15, 0.135);
  ctx.restore();
  for (const [color, width, points] of order.slice(0, -arm(arms[0]).length)) stroke(ctx, color, width, () => polyline(ctx, points));
  ctx.save();
  ctx.translate(hx, hy);
  ctx.rotate(up);
  ctx.scale(-back, 1);
  disc(ctx, skin, 0, 0, 0.1);
  ctx.fillStyle = hair;
  ctx.beginPath();
  if (style === 4) {
    // A cap with a peak
    ctx.fillStyle = suit;
    ctx.arc(0, 0, 0.108, Math.PI * 1.02, Math.PI * 1.95);
    ctx.lineTo(0.18, -0.02);
    ctx.lineTo(0.06, -0.015);
    ctx.closePath();
  } else {
    ctx.arc(0, 0, 0.108, Math.PI * 0.72, Math.PI * 1.86);
    ctx.quadraticCurveTo(0.0, -0.035, -0.03, 0.015);
    ctx.closePath();
  }
  ctx.fill();
  if (px < 0.045) {
    const line = contrastingColor(skin, [colors.ink, colors.light], 2.5);
    disc(ctx, line, 0.052, 0.0, 0.0135);
    stroke(ctx, line, 0.013, () => ctx.arc(0.045, 0.03, 0.032, 0.15, 1.7));
  }
  ctx.restore();
  for (const [color, width, points] of arm(arms[0])) stroke(ctx, color, width, () => polyline(ctx, points));
}

/** A board seen from the side and a little from above, `long` from tail to nose. */
function drawBoard(ctx: Ctx, paint: readonly number[], long: number, cut: string, colors: Colors, px: number, { flip = false } = {}) {
  const [a, b, design, tip] = paint;
  const main = pick([...colors.brights, colors.light], a);
  const other = contrastingColor(main, [pick([colors.light, ...colors.brights], b), colors.light, colors.ink], 1.6);
  const half = long / 2;
  const thick = 0.062;
  const trace = () => {
    ctx.moveTo(-half, -0.01);
    ctx.bezierCurveTo(-half * 0.9, -thick * 1.1, half * 0.5, -thick * 1.2, half, -thick * (0.7 + tip * 0.6));
    ctx.bezierCurveTo(half * 0.8, thick * 0.7, -half * 0.8, thick * 0.9, -half, -0.01);
    ctx.closePath();
  };
  const fin = () => {
    const s = flip ? -1 : 1;
    ctx.moveTo(-half * 0.86, s * 0.02);
    ctx.quadraticCurveTo(-half * 0.9, s * 0.12, -half * 1.0, s * 0.15);
    ctx.quadraticCurveTo(-half * 0.72, s * 0.14, -half * 0.62, s * 0.02);
    ctx.closePath();
  };
  ctx.lineJoin = 'round';
  ctx.strokeStyle = cut;
  ctx.lineWidth = Math.max(0.05, px * 1.2);
  for (const part of [fin, trace]) {
    ctx.beginPath();
    part();
    ctx.stroke();
  }
  ctx.fillStyle = colors.ink;
  ctx.beginPath();
  fin();
  ctx.fill();
  ctx.fillStyle = main;
  ctx.beginPath();
  trace();
  ctx.fill();
  ctx.save();
  ctx.clip();
  if (design < 0.34) stroke(ctx, other, 0.028, () => polyline(ctx, [[-half, 0], [half, -0.02]]));
  else if (design < 0.67) {
    stroke(ctx, other, 0.07, () => {
      for (const x of [0.36, 0.56]) polyline(ctx, [[half * x, -0.12], [half * x, 0.12]]);
    });
  } else fill(ctx, other, [[half * 0.3, -0.12], [half * 1.1, -0.12], [half * 1.1, 0.12], [half * 0.55, 0.12]]);
  ctx.restore();
}

/** Boards are mostly about as long as their rider is tall. */
const boardLength = (roll: number) => 0.92 + roll * 0.42;

function drawDog(ctx: Ctx, rand: Rand, cut: string, colors: Colors, px: number) {
  const [coat, scarf, tongue] = rolls(rand, 3);
  const fur = contrastingColor(cut, [pick([...colors.hairs, colors.light], coat), colors.light, colors.ink], 1.4);
  const patch = contrastingColor(fur, [colors.light, colors.ink], 1.6);
  const cloth = contrastingColor(fur, [pick(colors.brights, scarf), ...colors.brights, colors.light], 1.5);
  const legs = () => {
    for (const [x, foot] of [[-0.2, -0.26], [-0.13, -0.15], [0.14, 0.12], [0.2, 0.25]]) polyline(ctx, [[x, -0.24], [foot, -0.02]]);
  };
  const tail = () => {
    ctx.moveTo(-0.22, -0.32);
    ctx.quadraticCurveTo(-0.36, -0.36, -0.36, -0.52);
  };
  const trunk = () => polyline(ctx, [[-0.16, -0.29], [0.14, -0.32]]);
  const neck = () => polyline(ctx, [[0.15, -0.34], [0.23, -0.5]]);
  ctx.lineCap = 'round';
  const gap = Math.max(0.05, px * 1.2);
  const parts: [() => void, number][] = [[legs, 0.075], [tail, 0.06], [trunk, 0.21], [neck, 0.15]];
  for (const [part, width] of parts) stroke(ctx, cut, width + gap, part);
  disc(ctx, cut, 0.27, -0.56, 0.12 + gap / 2);
  disc(ctx, cut, 0.4, -0.53, 0.07 + gap / 2, 0.055 + gap / 2);
  for (const [part, width] of parts) stroke(ctx, fur, width, part);
  disc(ctx, patch, -0.06, -0.33, 0.09, 0.07);
  stroke(ctx, cloth, 0.07, () => polyline(ctx, [[0.12, -0.42], [0.27, -0.42]]));
  fill(ctx, cloth, [[0.12, -0.42], [0.24, -0.42], [0.2, -0.27]]);
  disc(ctx, fur, 0.27, -0.56, 0.115);
  disc(ctx, fur, 0.39, -0.53, 0.075, 0.055);
  disc(ctx, colors.ink, 0.45, -0.55, 0.026);
  disc(ctx, contrastingColor(fur, [colors.ink, colors.light], 2), 0.31, -0.6, 0.018);
  // Ears stream back in the wind.
  fill(ctx, patch, [[0.24, -0.65], [0.02, -0.68], [0.06, -0.55], [0.2, -0.56]]);
  if (tongue > 0.3) disc(ctx, pick(colors.brights, 0), 0.4, -0.465, 0.026, 0.045, 0.2);
}

function drawGull(ctx: Ctx, rand: Rand, flying: boolean, cut: string, colors: Colors, px: number) {
  const [flap, beak] = rolls(rand, 2);
  const white = contrastingColor(cut, [colors.light, colors.bg, colors.ink], 1.12);
  const wing = lerpColor(white, colors.ink, 0.35);
  const gold = contrastingColor(white, [nearestHue(colors.brights, 42), ...colors.brights], 1.3);
  const gap = Math.max(0.05, px * 1.2);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (flying) {
    const lift = 0.16 + flap * 0.2;
    const wings: P[][] = [-1, 1].map((s) => [[0, 0.03], [s * 0.22, -lift], [s * 0.6, -lift * 0.7 + 0.03], [s * 0.26, -lift + 0.12], [s * 0.04, 0.14]]);
    for (const shape of wings) {
      ctx.strokeStyle = cut;
      ctx.lineWidth = gap;
      ctx.beginPath();
      polyline(ctx, shape);
      ctx.closePath();
      ctx.stroke();
    }
    disc(ctx, cut, 0, 0.08, 0.07 + gap / 2, 0.15 + gap / 2);
    for (const shape of wings) {
      fill(ctx, wing, shape);
      fill(ctx, colors.ink, [between(shape[1], shape[2], 0.6), shape[2], between(shape[3], shape[2], 0.5)]);
    }
    disc(ctx, white, 0, 0.08, 0.07, 0.15);
    disc(ctx, white, 0, -0.07, 0.055);
    fill(ctx, gold, [[-0.025, -0.1], [0.025, -0.1], [0, -0.19]]);
    return;
  }
  const body = () => {
    ctx.moveTo(-0.34, -0.18);
    ctx.quadraticCurveTo(-0.1, 0.06, 0.12, -0.04);
    ctx.quadraticCurveTo(0.22, -0.12, 0.2, -0.34);
    ctx.arc(0.13, -0.36, 0.075, 0, Math.PI, true);
    ctx.quadraticCurveTo(0.06, -0.22, -0.06, -0.21);
    ctx.closePath();
  };
  ctx.beginPath();
  body();
  ctx.strokeStyle = cut;
  ctx.lineWidth = gap;
  ctx.stroke();
  ctx.fillStyle = white;
  ctx.fill();
  fill(ctx, wing, [[-0.32, -0.17], [-0.06, -0.21], [0.08, -0.16], [-0.02, -0.08]]);
  fill(ctx, colors.ink, [[-0.38, -0.2], [-0.2, -0.19], [-0.24, -0.13]]);
  fill(ctx, gold, [[0.19, -0.4], [0.33, -0.36 + beak * 0.02], [0.19, -0.33]]);
  disc(ctx, colors.ink, 0.15, -0.39, 0.014);
}

/** Drops and a crown of spray around (0, 0). */
function drawSplash(ctx: Ctx, rand: Rand, wide: number, colors: Colors, px: number) {
  for (let i = 0; i < 9; i++) {
    const [r, high, size] = rolls(rand, 3);
    const side = (i / 8 - 0.5) * 2;
    const radius = 0.022 + size * 0.032;
    if (radius < px * 0.6) continue;
    disc(ctx, colors.foam, side * wide * (0.7 + r * 0.5), -(1 - side * side) * wide * (0.35 + high * 0.6) - 0.02, radius);
  }
  for (let i = -2; i <= 2; i++) disc(ctx, colors.foam, i * wide * 0.34, 0, wide * 0.24, wide * (0.17 - Math.abs(i) * 0.03));
}

// ── Waves: 1 is the height of the crest above the trough, y points up in the tables ──

const OUTER: P[] = [[-1.55, 0], [-1.16, 0.05], [-0.8, 0.2], [-0.46, 0.5], [-0.16, 0.84], [0.2, 1.0], [0.54, 0.94], [0.79, 0.74], [0.9, 0.47]];
const INNER: P[] = [[1.0, -0.02], [0.72, 0.03], [0.4, 0.13], [0.12, 0.3], [0.0, 0.52], [0.1, 0.71], [0.32, 0.81], [0.6, 0.74], [0.88, 0.46]];
/** The shoulder of the wave beside the tube, where people ride. */
const TOP: P[] = [[0.1, 0.92], [0.6, 0.86], [1.05, 0.66], [1.5, 0.4], [1.95, 0.17], [2.4, 0.02]];
const FOOT: P[] = [[0.05, 0.1], [0.55, 0.0], [1.05, -0.04], [1.5, -0.04], [1.95, -0.02], [2.4, 0]];

interface Wave {
  size: number;
  curl: number;
  tones: string[];
  rand: Rand;
}

const flipY = ([x, y]: P): P => [x, -y];

function drawWave(ctx: Ctx, wave: Wave, foam: number, surfers: number, colors: Colors, px: number) {
  const { rand, tones, curl } = wave;
  const [there, along, height, bob, stunt, poseRoll, boardRoll] = rolls(rand, 7);
  const [bandRand, foamRand, lookRand, sprayRand] = [forkRand(rand), forkRand(rand), forkRand(rand), forkRand(rand)];
  const paint = rolls(rand, 4);
  const steps = px > 0.02 ? 16 : 30;
  // A young wave leans over less than one that is about to break.
  const lean = (points: P[]): P[] =>
    points.map(([x, y], i) => {
      const late = Math.max(0, i / (points.length - 1) - 0.55) / 0.45;
      return flipY([x - (1 - curl) * late * 0.22, y + (1 - curl) * late * 0.26]);
    });
  const [outer, inner] = [lean(OUTER), lean(INNER)];
  const [top, foot] = [TOP, FOOT].map((points) => points.map(flipY));
  const on = (s: number, k: number): P => between(curve(outer, s), curve(inner, s), k);
  const wall = (u: number, k: number): P => between(curve(top, u), curve(foot, u), k);

  // The shoulder: bands that run from the calm end into the tube
  const cuts = [0, 0.1, 0.25, 0.42, 0.58, 0.76, 1].map((k, i) => (i && i < 6 ? k + (bandRand() - 0.5) * 0.06 : k));
  const side = range(0, 1, steps);
  const whole = [...side.map((u) => wall(u, 0)), ...side.map((u) => wall(1 - u, 1))];
  ctx.lineJoin = 'round';
  stroke(ctx, colors.sea, Math.max(0.04, px * 1.5), () => polyline(ctx, whole));
  for (let i = 0; i < 6; i++) fill(ctx, tones[i], [...side.map((u) => wall(u, cuts[i])), ...side.map((u) => wall(1 - u, i < 5 ? cuts[i + 1] + 0.01 : 1))]);
  // Streaks of foam drawn up the face
  ctx.lineCap = 'round';
  for (let i = 0; i < 9; i++) {
    const [k, from, long, shade] = rolls(foamRand, 4);
    if (i > foam * 9) continue;
    const u0 = 0.1 + from * 0.6;
    stroke(ctx, withAlpha(colors.foam, 0.35 + shade * 0.4), Math.max(0.012, px * 0.8), () => polyline(ctx, range(u0, u0 + 0.1 + long * 0.2, 6).map((u) => wall(u, 0.12 + k * 0.8))));
  }

  // Inside of the tube, darker the deeper
  const hollow = (k: number): P[] => {
    const rim = range(0.2, 1, steps).map((s) => curve(inner, s));
    const [tip, low] = [rim[rim.length - 1], rim[0]];
    const mouth = range(0, 1, 10).map((t) => between(between(tip, [0.9, -0.1], t), between([0.9, -0.1], low, t), t));
    const centre: P = [0.32, -0.46];
    return [...rim, ...mouth].map((p) => between(p, centre, k));
  };
  fill(ctx, tones[5], hollow(-0.06));
  fill(ctx, colors.deep, hollow(0));
  if (px < 0.03) {
    for (const [k, tone] of [[0.24, 0.24], [0.52, 0.12]]) stroke(ctx, lerpColor(colors.deep, tones[4], tone + 0.24), 0.035, () => polyline(ctx, hollow(k).slice(0, steps + 1)));
  }

  // ── The rider on the shoulder
  const rides = there < surfers * 0.98;
  const uEnd = 0.36 + along * 0.2;
  const level = 0.36 + height * 0.3;
  const track = (u: number): P => wall(u, level + Math.sin((u - uEnd) * 13 + bob * 2 - 1) * 0.13);
  const scale = BODY / (HIGH * wave.size);
  const unit = px / scale;
  const cut = colors.riderCut ?? tones[4];
  const flies = stunt < 0.13;
  const falls = !flies && stunt > 0.86;
  const drawRider = () => {
    const [x, y] = flies ? wall(uEnd - 0.06, -0.42) : track(uEnd);
    const [bx, by] = flies ? [x - 0.2, y + 0.06] : track(uEnd - 0.03);
    const tilt = Math.atan2(y - by, x - bx) * 0.9;
    if (!flies) {
      const line = range(0.13, uEnd, 18).map(track);
      const lower = line.map(([lx, ly], i): P => [lx, ly + 0.012 + (i / 18) ** 2 * 0.06]);
      fill(ctx, colors.foam, [...line, ...lower.reverse()]);
    }
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    if (falls) {
      const upset = drawFalling(boardRoll);
      upset();
    } else {
      ctx.rotate(tilt);
      if (!flies) {
        // Water thrown up by the tail
        for (let i = 0; i < 8; i++) {
          const [far, high, size] = rolls(sprayRand, 3);
          const r = 0.02 + size * 0.05;
          if (r > unit * 0.6) disc(ctx, colors.foam, -0.42 - far * 0.4, -0.02 - high * 0.3 * (0.3 + far), r);
        }
      }
      drawBoard(ctx, paint, boardLength(boardRoll), cut, colors, unit);
      if (!flies) for (const [dx, r] of [[-0.44, 0.08], [-0.3, 0.06], [-0.56, 0.06]]) disc(ctx, colors.foam, dx, 0.05, r, r * 0.8);
      ctx.translate(0, -0.05);
      ctx.rotate(-tilt * 0.45);
      drawFigure(ctx, flies ? AIR : pick(RIDING, poseRoll), newLook(lookRand, colors), cut, colors, unit);
    }
    ctx.restore();
  };
  const drawFalling = (roll: number) => () => {
    ctx.save();
    ctx.translate(0.5, -0.62);
    ctx.rotate(-0.9 + roll * 0.7);
    drawBoard(ctx, paint, boardLength(boardRoll), cut, colors, unit);
    ctx.restore();
    ctx.save();
    ctx.translate(-0.06, -0.34);
    ctx.rotate(roll * 0.5 - 0.25);
    drawFigure(ctx, pick(FALLING, poseRoll), newLook(lookRand, colors), cut, colors, unit);
    ctx.restore();
    ctx.translate(0.05, 0.18);
    drawSplash(ctx, sprayRand, 0.36, colors, unit);
  };

  // ── The breaking part, over the tube
  const body = range(0, 1, steps);
  const outline = [...body.map((s) => on(s, 0)), ...body.map((s) => on(1 - s, 1))];
  stroke(ctx, colors.sea, Math.max(0.05, px * 1.5), () => polyline(ctx, body.map((s) => on(s, 0))));
  fill(ctx, tones[2], outline);
  const ribs = [0, 0.12, 0.26, 0.4, 0.56, 0.7, 0.85, 1].map((k, i) => (i && i < 7 ? k + (bandRand() - 0.5) * 0.06 : k));
  const order = [0, 2, 1, 3, 1, 3, 5];
  for (let i = 0; i < 7; i++) fill(ctx, tones[order[i]], [...body.map((s) => on(s, ribs[i])), ...body.map((s) => on(1 - s, Math.min(1, ribs[i + 1] + 0.012)))]);
  for (let i = 0; i < 6; i++) {
    const [k, from, long] = rolls(foamRand, 3);
    if (i > foam * 6) continue;
    const s0 = 0.14 + from * 0.4;
    stroke(ctx, withAlpha(colors.foam, 0.6), Math.max(0.012, px * 0.8), () => polyline(ctx, range(s0, s0 + 0.14 + long * 0.2, 8).map((s) => on(s, 0.12 + k * 0.76))));
  }

  // Foam cap: bumps on the crest, fingers that reach over the tube
  const cap = (s: number) => Math.max(0, (s - 0.5) / 0.5) ** 1.5 * 0.8 + 0.1;
  const rim = range(0.42, 1, steps);
  const crest = [...rim.map((s) => on(s, -0.05)), ...rim.map((s) => on(1.42 - s, s > 1 - 0.0001 ? 0 : cap(1.42 - s)))];
  const count = Math.round(5 + foam * 7);
  const fingers: [P, number, number, number, number][] = [];
  for (let i = 0; i < 12; i++) {
    const [long, thick, bend, off] = rolls(foamRand, 4);
    if (i >= count) continue;
    const s = 0.6 + ((i + 0.3 + off * 0.4) / count) * 0.4;
    const [p, q] = [on(s, cap(s) - 0.12), on(Math.min(1, s + 0.03), cap(s) - 0.12)];
    const ahead = Math.atan2(q[1] - p[1], q[0] - p[0]);
    fingers.push([p, ahead + 0.7 - bend * 0.5, (0.12 + long * 0.2) * (0.6 + foam * 0.5) * (0.55 + (s - 0.6) * 1.5), 0.036 + thick * 0.024, 0.4 + bend * 0.6]);
  }
  const finger = ([[x, y], turn, long, thick, hook]: (typeof fingers)[number], grow: number) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    ctx.beginPath();
    ctx.moveTo(-0.03, -thick - grow);
    ctx.quadraticCurveTo(long * 0.6, -thick * 0.5 - grow, long, hook * long * 0.5 - thick * 0.55 - grow * 0.4);
    ctx.arc(long, hook * long * 0.5, thick * 0.62 + grow * 0.7, -1.2, 2);
    ctx.quadraticCurveTo(long * 0.5, thick * 0.9 + grow, -0.03, thick + grow);
    ctx.fill();
    ctx.restore();
  };
  ctx.fillStyle = colors.foamShade;
  for (const one of fingers) finger(one, 0.016);
  ctx.fillStyle = colors.foamShade;
  ctx.save();
  ctx.translate(0.012, 0.03);
  fill(ctx, colors.foamShade, crest);
  ctx.restore();
  fill(ctx, colors.foam, crest);
  for (const one of fingers) finger(one, 0);
  const bumps = Math.round(6 + foam * 6);
  for (let i = 0; i < 12; i++) {
    const [size, off] = rolls(foamRand, 2);
    if (i >= bumps) continue;
    const s = 0.44 + ((i + off * 0.6) / bumps) * 0.54;
    const [x, y] = on(s, 0.0);
    disc(ctx, colors.foam, x, y, (0.035 + size * 0.045) * (0.6 + foam * 0.5));
  }
  for (let i = 0; i < 16; i++) {
    const [far, turn, size] = rolls(foamRand, 3);
    if (i > foam * 16) continue;
    const [x, y] = on(i % 3 ? 0.98 : 0.45 + turn * 0.3, i % 3 ? 0.5 : -0.2 - far * 0.8);
    const r = 0.012 + size * 0.02;
    if (r > px * 0.6) disc(ctx, colors.foam, i % 3 ? x - 0.12 + turn * 0.26 : x, i % 3 ? y + 0.04 + far * 0.34 : y - far * 0.1, r);
  }

  // The lip lands in a heap of foam.
  const heap = Math.round(5 + foam * 6);
  const puff: [number, number, number][] = [];
  for (let i = 0; i < 11; i++) {
    const [size, off] = rolls(foamRand, 2);
    if (i >= heap) continue;
    const t = i / (heap - 1);
    puff.push([0.34 + t * 0.78 + off * 0.05, 0.02 - Math.sin(t * Math.PI) * 0.05 * (0.5 + foam), (0.055 + size * 0.05) * (0.6 + foam * 0.6)]);
  }
  for (const [x, y, r] of puff) disc(ctx, colors.foamShade, x, y - 0.018, r * 1.1);
  if (rides) drawRider();
  for (const [x, y, r] of puff) disc(ctx, colors.foam, x, y + 0.012, r);
}

// ── Between the waves ───────────────────────────────────────────────────────

function drawFloater(ctx: Ctx, rand: Rand, colors: Colors, px: number) {
  const [kind, pose, long, tilt] = rolls(rand, 4);
  const paint = rolls(rand, 4);
  const extra = forkRand(rand);
  const look = newLook(forkRand(rand), colors);
  const cut = colors.sea;
  const length = boardLength(long);
  const ripple = (wide: number) => {
    stroke(ctx, colors.foam, Math.max(0.03, px), () => {
      ctx.moveTo(-wide, 0.03);
      ctx.quadraticCurveTo(0, 0.12, wide, 0.02);
      ctx.moveTo(-wide * 0.6, 0.13);
      ctx.quadraticCurveTo(0, 0.19, wide * 0.5, 0.12);
    });
  };
  /** What lies below the waterline shows through faintly, or not at all. */
  const wade = (level: number, below: number, draw: () => void) => {
    for (const [top, high, alpha] of [[-2, 2 + level, 1], [level, 2, below]]) {
      if (alpha === 0) continue;
      ctx.save();
      ctx.beginPath();
      ctx.rect(-2, top, 4, high);
      ctx.clip();
      ctx.globalAlpha = alpha;
      draw();
      ctx.restore();
    }
  };
  const board = (size: number, x = 0, y = 0, turn = 0, flip = false) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    drawBoard(ctx, paint, length * size, cut, colors, px, { flip });
    ctx.restore();
  };
  const person = (what: Pose, x = 0, y = 0, hideLegs = false) => {
    ctx.save();
    ctx.translate(x, y);
    drawFigure(ctx, what, look, cut, colors, px, { hideLegs });
    ctx.restore();
  };
  if (kind < 0.4) {
    // Sitting astride: the tail sinks, the nose points up.
    wade(0.06, 0.3, () => {
      board(1, 0, 0, -0.13 - tilt * 0.08);
      person(pick(SITTING, pose));
    });
    ripple(0.52);
  } else if (kind < 0.6) {
    wade(0.06, 0.3, () => {
      board(1);
      person(pose < 0.6 ? PADDLING : RESTING);
    });
    ripple(0.62);
  } else if (kind < 0.76) {
    board(1);
    drawDog(ctx, extra, cut, colors, px);
    ripple(0.6);
  } else if (kind < 0.86) {
    // Just came up: a head, a waving arm and a board on its back
    board(0.9, 0.42, -0.02, 0.08, true);
    wade(0.08, 0, () =>
      person({ hip: [0, 0.1], neck: [0, -0.18], head: [0.02, -0.33], arms: [[-0.16, -0.3, -0.18, -0.54], [0.18, -0.12, 0.34, -0.2]], legs: [[0, 0.1, 0, 0.1], [0, 0.1, 0, 0.1]] }, -0.3, 0.16, true),
    );
    ripple(0.6);
  } else if (kind < 0.94) {
    // Diving under: only the legs and the tail of the board are left.
    wade(0.1, 0, () => {
      board(1, 0.14, 0.02, 0.75);
      person({ hip: [-0.06, -0.12], neck: [0.1, 0.1], head: [0.12, 0.2], arms: [[0.1, 0.1, 0.2, 0.2], [0.1, 0.1, 0.2, 0.2]], legs: [[-0.12, -0.4, -0.02, -0.62], [-0.24, -0.34, -0.34, -0.52]] }, 0.1, 0.12);
    });
    ctx.save();
    ctx.translate(0.14, 0.1);
    drawSplash(ctx, extra, 0.34, colors, px);
    ctx.restore();
  } else {
    if (pose < 0.5) board(1);
    ctx.save();
    ctx.translate(0.06, pose < 0.5 ? -0.03 : 0.06);
    drawGull(ctx, extra, false, cut, colors, px);
    ctx.restore();
    ripple(0.5);
  }
}

// scheme-mode: semantic — waves are tones of the bluest and the most teal colour, boards and suits use the rest
export const surfersCurlingWaves: PatternGenerator = {
  name: 'surfers-curling-waves',
  displayName: 'Surfers in Curling Waves',
  description:
    'Rows of big curling waves with dark tubes, striped faces and fingers of white foam, where surfers ride, jump, fall, paddle and sit waiting, with a dog on a board and a gull. Surf, ocean, beach, sea, summer.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const waveSize = getParam(options, paramDefs, 'waveSize');
    const foam = getParam(options, paramDefs, 'foam');
    const surfers = getParam(options, paramDefs, 'surfers');
    const granularity = getParam(options, paramDefs, 'granularity');

    const place = forkPlaces(rand);
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const light = byLight[0];
    const ink = byLight[byLight.length - 1];
    const dark = contrastRatio(bg, '#000000') < 4.5;
    const single = fgColors.every((color) => color === fgColors[0]);
    // The darkest colour is often a blue black, which would make the sea look like slate.
    const seas = single ? fgColors : withoutColor(fgColors, ink);
    const blue = nearestHue(seas, 212);
    const teal = nearestHue(seas, 172);
    const shallows = lerpColor(blue, teal, 0.6);
    const water = (base: string) =>
      dark
        ? [lerpColor(base, light, 0.3), base, lerpColor(base, bg, 0.24), lerpColor(base, bg, 0.42), lerpColor(base, bg, 0.56), lerpColor(base, bg, 0.7)]
        : contrastRatio(base, '#ffffff') > 5
          ? [lerpColor(base, light, 0.54), lerpColor(base, light, 0.36), lerpColor(base, light, 0.22), lerpColor(base, light, 0.1), base, lerpColor(base, ink, 0.25)]
          : [lerpColor(base, light, 0.5), lerpColor(base, light, 0.28), base, lerpColor(base, ink, 0.14), lerpColor(base, ink, 0.28), lerpColor(base, ink, 0.42)];
    const rest = single ? fgColors : withoutColor(withoutColor(fgColors, blue), teal);
    const brights = rest.length > 0 ? rest : fgColors;
    const colors: Colors = {
      bg,
      light,
      ink,
      foam: light,
      foamShade: lerpColor(light, blue, dark ? 0.34 : 0.24),
      sea: dark ? lerpColor(bg, blue, 0.16) : lerpColor(light, shallows, 0.24),
      swell: dark ? lerpColor(bg, blue, 0.27) : lerpColor(light, shallows, 0.38),
      seaLine: dark ? lerpColor(bg, blue, 0.46) : lerpColor(light, shallows, 0.62),
      waters: [water(blue), water(single ? blue : teal), water(lerpColor(blue, teal, 0.5))],
      deep: dark ? lerpColor(bg, '#000000', 0.35) : lerpColor(blue, ink, 0.72),
      riderCut: single ? (dark ? bg : light) : undefined,
      brights,
      skins: hasWarmth(fgColors) ? ['#f0c39c', '#d99a6c', '#a9683f', '#7a4527'] : [lerpColor(light, brights[0], 0.2), lerpColor(light, ink, 0.4), lerpColor(light, brights[0], 0.45)],
      hairs: hasWarmth(fgColors) ? [ink, nearestHue(brights, 40), nearestHue(brights, 14)] : [ink, light],
    };

    const unit = Math.min(width, height) / granularity;
    const reachX = width / 2 / unit;
    const reachY = height / 2 / unit;
    const px = 1 / unit;
    const base = place(0);
    const [shiftY, facing] = [base(), base() < 0.5 ? -1 : 1];
    ctx.fillStyle = colors.sea;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit * facing, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const rowHeight = ROW * waveSize;
    const apart = APART * HIGH * waveSize;
    const lineOf = (row: number) => {
      const [shiftX, phase, tide] = rolls(place(1, row), 3);
      const y0 = (row + shiftY) * rowHeight;
      return { shiftX, phase, tide, y0, ground: (x: number) => y0 + Math.sin(x * 3.1 + phase * TAU) * 0.016 + Math.sin(x * 7.3 + phase * 9) * 0.006 };
    };
    const waveAt = (row: number, col: number) => {
      const own = place(4, row, col);
      const [jitter, size, curl, tone] = rolls(own, 4);
      const { shiftX, tide } = lineOf(row);
      return {
        x: (col + (shiftX - 0.5) * 0.4 + (row & 1) * 0.5 + (jitter - 0.5) * 0.24) * apart,
        size: waveSize * (0.88 + size * 0.24),
        curl: 0.62 + curl * 0.38,
        tones: pick(colors.waters, (tone + tide) % 1),
        rand: forkRand(own),
      };
    };
    const firstCol = Math.floor((-reachX - 2.6 * HIGH * waveSize) / apart) - 2;
    for (let row = Math.floor(-reachY / rowHeight) - 1; (row - 1.4) * rowHeight < reachY; row++) {
      const { phase, tide, y0, ground } = lineOf(row);
      // Flat water in front of this row's waves, and a low swell that crosses it
      const ends = Math.ceil(reachX * 8) + 1;
      const edge = range(-ends / 8, ends / 8, ends * 2);
      const rise = (x: number) => ground(x + 0.5) + rowHeight * (0.3 + tide * 0.2) + Math.sin(x * 5.2 + phase * 20) * 0.022;
      const below = y0 + rowHeight * 1.3;
      for (const [color, level] of [[colors.sea, (x: number) => ground(x) - 0.012], [colors.swell, rise]] as const) {
        fill(ctx, color, [...edge.map((x): P => [x, level(x)]), [ends / 8, below], [-ends / 8, below]]);
      }
      stroke(ctx, colors.foam, Math.max(0.005, px), () => polyline(ctx, edge.map((x): P => [x, rise(x)])));
      for (let i = 0; i < 7; i++) {
        const [level, wave, start] = rolls(place(2, row, i), 3);
        const y = y0 + 0.02 + ((i + level * 0.6) / 7) * rowHeight;
        const beat = 0.34 + wave * 0.24;
        stroke(ctx, i % 3 ? colors.seaLine : colors.foam, Math.max(0.0045, px * 0.9), () => {
          for (let k = Math.floor((-reachX - start) / beat) - 1; k * beat + start < reachX + beat; k++) {
            const x = k * beat + start;
            const [there, long] = rolls(place(3, row, i, k), 2);
            if (there > 0.4 + foam * 0.5) continue;
            const w = beat * (0.35 + long * 0.45);
            ctx.moveTo(x, y);
            ctx.bezierCurveTo(x + w * 0.25, y - 0.012, x + w * 0.35, y - 0.012, x + w * 0.5, y);
            ctx.bezierCurveTo(x + w * 0.65, y + 0.012, x + w * 0.75, y + 0.012, x + w, y);
          }
        });
      }
      for (let col = firstCol; (col - 1.6) * apart < reachX; col++) {
        const wave = waveAt(row, col);
        const scale = HIGH * wave.size;
        if (wave.x + 2.6 * scale < -reachX || wave.x - 1.8 * scale > reachX || y0 - 1.9 * scale > reachY) continue;
        ctx.save();
        ctx.translate(wave.x, ground(wave.x) + 0.004);
        ctx.scale(scale, scale);
        drawWave(ctx, wave, foam, surfers, colors, px / scale);
        ctx.restore();
      }
      // People who wait, rest or paddle back out, where the next row of waves is low
      for (let col = firstCol; (col - 1.6) * apart < reachX; col++) {
        const [left, right] = [waveAt(row + 1, col), waveAt(row + 1, col + 1)];
        const [from, to] = [left.x + 1.62 * HIGH * left.size, right.x - 0.72 * HIGH * right.size];
        const own = place(5, row, col);
        const [there, jx, jy, small, look] = rolls(own, 5);
        const size = BODY * (small < 0.2 ? 0.76 : 1);
        const x = mix(from, to, 0.5) + (jx - 0.5) * Math.max(0, to - from - size * 0.7);
        const y = y0 + rowHeight * (0.22 + jy * 0.4);
        if (there > 0.15 + surfers * 0.85 || Math.abs(x) > reachX + 0.2 || y - size > reachY) continue;
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(look < 0.5 ? -size : size, size);
        drawFloater(ctx, forkRand(own), colors, px / size);
        ctx.restore();
      }
    }
    // Gulls glide over it all.
    const field = 0.62;
    for (let row = Math.floor((-reachY - 0.1) / field) - 1; (row - 1) * field < reachY; row++) {
      for (let col = Math.floor((-reachX - 0.1) / field) - 1; (col - 1) * field < reachX; col++) {
        const own = place(6, row, col);
        const [there, jx, jy, turn, size] = rolls(own, 5);
        if (there > 0.34) continue;
        const wide = 0.075 + size * 0.05;
        ctx.save();
        ctx.translate((col + jx * 0.7) * field, (row + jy * 0.7) * field);
        ctx.rotate((turn - 0.5) * 0.9);
        ctx.scale(wide, wide);
        drawGull(ctx, forkRand(own), true, colors.waters[0][4], colors, px / wide);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
