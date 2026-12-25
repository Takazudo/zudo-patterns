import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bandHeight', label: 'Band Height', min: 0.8, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'figures', label: 'Figures (loose to crowded)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'borders', label: 'Border Width', min: 0.7, max: 1.6, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;
type Ctx = CanvasRenderingContext2D;

interface Glaze {
  /** Figure colour, and the ground that also draws the scratched lines. */
  fig: string;
  ground: string;
  /** Two added colours that stand out from both. */
  wine: string;
  pale: string;
  /** Scratched line width in the current scale. */
  lw: number;
  /** Fine lines are left out when figures get too small for them. */
  fine: boolean;
}

/** Fill a part of a figure and keep it apart from what lies behind it with a scratched rim. */
function part(ctx: Ctx, g: Glaze, trace: () => void, fill = g.fig, rim = 1) {
  ctx.beginPath();
  trace();
  if (rim > 0) {
    ctx.strokeStyle = g.ground;
    ctx.lineWidth = g.lw * 2 * rim;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();
  }
  ctx.fillStyle = fill;
  ctx.fill();
}

function scratch(ctx: Ctx, g: Glaze, trace: () => void, width = 1, color = g.ground) {
  if (!g.fine) return;
  ctx.beginPath();
  trace();
  ctx.strokeStyle = color;
  ctx.lineWidth = g.lw * width;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke();
}

/** Bar with round ends. */
function bar(ctx: Ctx, g: Glaze, color: string, width: number, trace: () => void, rim = 1) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [paint, w] of [[g.ground, width + g.lw * 2 * rim], [color, width]] as const) {
    ctx.beginPath();
    trace();
    ctx.strokeStyle = paint;
    ctx.lineWidth = w;
    ctx.stroke();
  }
}

const disc = (ctx: Ctx, x: number, y: number, rx: number, ry = rx, turn = 0) => {
  ctx.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
};

type Spot = [number, number];
/** Angles: 0 hangs straight down, 90 points forward, 180 up. */
const reach = ([x, y]: Spot, angle: number, long: number): Spot => [x + Math.sin(angle * DEG) * long, y + Math.cos(angle * DEG) * long];

/** Limb with round ends and a muscle on either side. Every limb winds the same way, so limbs join into one shape. */
function bone(ctx: Ctx, [ax, ay]: Spot, [bx, by]: Spot, wa: number, wb: number, back = 0, front = back) {
  const long = Math.hypot(bx - ax, by - ay) || 1;
  const [ux, uy] = [(bx - ax) / long, (by - ay) / long];
  const turn = Math.atan2(uy, ux);
  const at = (t: number, side: number): Spot => [ax + ux * long * t - uy * side, ay + uy * long * t + ux * side];
  ctx.moveTo(...at(0, wa));
  ctx.bezierCurveTo(...at(0.3, wa + back), ...at(0.68, wb + back * 0.5), ...at(1, wb));
  ctx.arc(bx, by, wb, turn + Math.PI / 2, turn - Math.PI / 2, true);
  ctx.bezierCurveTo(...at(0.68, -wb - front * 0.5), ...at(0.3, -wa - front), ...at(0, -wa));
  ctx.arc(ax, ay, wa, turn - Math.PI / 2, turn - Math.PI * 1.5, true);
  ctx.closePath();
}

// ── People. Feet at y = 0, 1 tall, moving right. ────────────────────────────

interface Pose {
  lean: number;
  /** Thigh and shin, then toe angles. */
  near: [number, number, number];
  far: [number, number, number];
  /** Upper arm and forearm. */
  front: [number, number];
  rear: [number, number];
}

const RUN: readonly Pose[] = [
  { lean: 10, near: [82, -12, 60], far: [-24, -58, 20], front: [62, 140], rear: [-68, 8] },
  { lean: 14, near: [48, 14, 95], far: [-48, -100, -20], front: [40, 112], rear: [-100, -28] },
  { lean: 4, near: [96, 6, 90], far: [-6, -76, 10], front: [118, 172], rear: [-112, -18] },
  { lean: 12, near: [66, -30, 45], far: [-38, -46, 45], front: [80, 128], rear: [-52, 30] },
];

function legPoints(hip: Spot, [thigh, shin]: readonly number[]): [Spot, Spot] {
  const knee = reach(hip, thigh, 0.235);
  return [knee, reach(knee, shin, 0.235)];
}

function traceLeg(ctx: Ctx, hip: Spot, angles: readonly number[]) {
  const [knee, ankle] = legPoints(hip, angles);
  bone(ctx, hip, knee, 0.058, 0.034, 0.018, 0.028);
  bone(ctx, knee, ankle, 0.034, 0.017, 0.022, 0.002);
  bone(ctx, ankle, reach(ankle, angles[2], 0.075), 0.019, 0.011, 0.004);
}

function traceArm(ctx: Ctx, shoulder: Spot, [upper, fore]: readonly number[]): Spot {
  const elbow = reach(shoulder, upper, 0.15);
  const wrist = reach(elbow, fore, 0.135);
  bone(ctx, shoulder, elbow, 0.031, 0.021, 0.008);
  bone(ctx, elbow, wrist, 0.022, 0.013, 0.008);
  bone(ctx, wrist, reach(wrist, fore + 8, 0.045), 0.015, 0.008, 0.003);
  bone(ctx, wrist, reach(wrist, fore + 48, 0.03), 0.008, 0.005);
  return wrist;
}

function traceTorso(ctx: Ctx) {
  ctx.moveTo(-0.108, -0.295);
  ctx.bezierCurveTo(-0.1, -0.2, -0.052, -0.16, -0.05, -0.1);
  ctx.bezierCurveTo(-0.056, -0.04, -0.088, -0.01, -0.066, 0.05);
  ctx.lineTo(0.052, 0.05);
  ctx.bezierCurveTo(0.06, 0, 0.044, -0.06, 0.046, -0.1);
  ctx.bezierCurveTo(0.056, -0.16, 0.1, -0.2, 0.108, -0.295);
  ctx.quadraticCurveTo(0.05, -0.335, 0, -0.335);
  ctx.quadraticCurveTo(-0.05, -0.335, -0.108, -0.295);
  ctx.closePath();
}

/** Profile with a straight nose. The chin may carry a pointed beard. */
function drawHead(ctx: Ctx, g: Glaze, skin: string, hair: string, style: 'beard' | 'youth' | 'bun' | 'helmet') {
  if (style === 'bun') part(ctx, g, () => disc(ctx, -0.082, -0.022, 0.034, 0.028, 0.4), hair);
  part(ctx, g, () => {
    ctx.moveTo(-0.05, 0.03);
    ctx.bezierCurveTo(-0.08, -0.05, -0.03, -0.088, 0.014, -0.082);
    ctx.bezierCurveTo(0.044, -0.079, 0.056, -0.055, 0.057, -0.036);
    ctx.lineTo(0.087, 0.004);
    ctx.lineTo(0.064, 0.013);
    ctx.lineTo(0.07, 0.027);
    ctx.lineTo(0.06, 0.036);
    ctx.bezierCurveTo(0.062, 0.062, 0.04, 0.074, 0.016, 0.066);
    ctx.lineTo(-0.03, 0.07);
    ctx.closePath();
  }, skin);
  if (style === 'helmet') {
    part(ctx, g, () => {
      ctx.moveTo(-0.01, -0.085);
      ctx.bezierCurveTo(-0.02, -0.15, -0.12, -0.17, -0.17, -0.09);
      ctx.bezierCurveTo(-0.2, -0.03, -0.17, 0.05, -0.2, 0.1);
      ctx.bezierCurveTo(-0.12, 0.06, -0.12, -0.02, -0.07, -0.05);
      ctx.closePath();
    }, g.wine);
    scratch(ctx, g, () => {
      for (let i = 0; i < 6; i++) {
        const a = -0.1 - i * 0.36;
        ctx.moveTo(-0.07 + Math.cos(a - 1.2) * 0.055, -0.03 + Math.sin(a - 1.2) * 0.055);
        ctx.lineTo(-0.07 + Math.cos(a - 1.2) * 0.1, -0.03 + Math.sin(a - 1.2) * 0.1);
      }
    }, 0.8);
    part(ctx, g, () => {
      ctx.moveTo(-0.075, 0.075);
      ctx.bezierCurveTo(-0.09, -0.03, -0.075, -0.1, 0.0, -0.105);
      ctx.bezierCurveTo(0.055, -0.1, 0.072, -0.06, 0.07, -0.03);
      ctx.lineTo(0.078, 0.02);
      ctx.lineTo(0.055, 0.0);
      ctx.lineTo(0.02, 0.0);
      ctx.lineTo(0.05, 0.085);
      ctx.quadraticCurveTo(0.0, 0.05, -0.075, 0.075);
      ctx.closePath();
    });
    scratch(ctx, g, () => {
      ctx.moveTo(-0.07, -0.04);
      ctx.quadraticCurveTo(0, -0.055, 0.066, -0.045);
    });
    part(ctx, g, () => disc(ctx, 0.036, -0.012, 0.017, 0.01), g.ground, 0);
    part(ctx, g, () => disc(ctx, 0.04, -0.012, 0.007), g.fig, 0);
    return;
  }
  part(ctx, g, () => {
    ctx.moveTo(0.05, -0.05);
    ctx.bezierCurveTo(0.045, -0.092, -0.01, -0.1, -0.045, -0.076);
    ctx.bezierCurveTo(-0.09, -0.045, -0.085, 0.02, -0.07, 0.07);
    ctx.lineTo(-0.03, 0.062);
    ctx.bezierCurveTo(-0.025, 0.03, -0.02, 0.01, 0.0, -0.005);
    ctx.bezierCurveTo(0.012, -0.03, 0.03, -0.045, 0.05, -0.05);
  }, hair, 0.6);
  if (style === 'beard') {
    part(ctx, g, () => {
      ctx.moveTo(-0.018, 0.018);
      ctx.bezierCurveTo(0.0, 0.05, 0.03, 0.03, 0.062, 0.036);
      ctx.bezierCurveTo(0.075, 0.07, 0.09, 0.09, 0.105, 0.125);
      ctx.bezierCurveTo(0.05, 0.12, 0.0, 0.09, -0.018, 0.018);
    }, hair, 0.6);
  }
  bar(ctx, g, style === 'bun' ? g.fig === hair ? g.wine : g.fig : g.wine, 0.013, () => {
    ctx.moveTo(-0.076, -0.03);
    ctx.quadraticCurveTo(-0.02, -0.075, 0.05, -0.054);
  }, 0.6);
  part(ctx, g, () => disc(ctx, 0.034, -0.014, 0.016, 0.0095), skin === g.fig ? g.ground : g.fig, 0);
  part(ctx, g, () => disc(ctx, 0.037, -0.014, 0.007), skin, 0);
}

/** Lift a figure so that its lowest foot stands on the ground line. */
function footing(hip: Spot, pose: Pose): number {
  const lows = [pose.near, pose.far].map((leg) => {
    const [, ankle] = legPoints(hip, leg);
    return Math.max(ankle[1] + 0.016, reach(ankle, leg[2], 0.075)[1] + 0.01);
  });
  return -Math.max(...lows);
}

const DISC_SHIELD = 0.155;

function drawShield(ctx: Ctx, g: Glaze, x: number, y: number, r: number, emblem: number) {
  part(ctx, g, () => disc(ctx, x, y, r), g.fig, 1.4);
  part(ctx, g, () => disc(ctx, x, y, r * 0.84), emblem < 0.5 ? g.wine : g.pale, 0);
  const sign = g.fig;
  if (emblem < 0.25 || emblem >= 0.75) {
    // Whirl of three legs or blades
    part(ctx, g, () => {
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * TAU + emblem * 5;
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + Math.cos(a - 0.7) * r * 0.5, y + Math.sin(a - 0.7) * r * 0.5, x + Math.cos(a) * r * 0.74, y + Math.sin(a) * r * 0.74);
        ctx.quadraticCurveTo(x + Math.cos(a + 0.5) * r * 0.4, y + Math.sin(a + 0.5) * r * 0.4, x, y);
      }
    }, sign, 0);
  } else {
    part(ctx, g, () => {
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * TAU;
        const d = i % 2 ? r * 0.3 : r * 0.72;
        if (i === 0) ctx.moveTo(x + d, y);
        else ctx.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d);
      }
      ctx.closePath();
    }, sign, 0);
  }
}

function drawRunner(ctx: Ctx, g: Glaze, random: Rand, index: number) {
  const pose = RUN[wrapIndex(index, RUN.length)];
  const [armed, emblem, beard] = [random(), random(), random()];
  const soldier = armed < 0.42;
  const hip: Spot = [0, 0];
  ctx.save();
  ctx.translate(0, footing(hip, pose));
  const spin = pose.lean * DEG;
  const turn = ([x, y]: Spot): Spot => [x * Math.cos(spin) - y * Math.sin(spin), x * Math.sin(spin) + y * Math.cos(spin)];
  const shoulderFront = turn([0.085, -0.285]);
  const shoulderRear = turn([-0.088, -0.285]);
  part(ctx, g, () => traceArm(ctx, shoulderRear, pose.rear));
  part(ctx, g, () => traceLeg(ctx, [-0.012, 0], pose.far));
  ctx.save();
  ctx.rotate(spin);
  part(ctx, g, () => bone(ctx, [0, -0.3], [0.012, -0.4], 0.034, 0.028));
  part(ctx, g, () => traceTorso(ctx));
  scratch(ctx, g, () => {
    ctx.moveTo(-0.07, -0.2);
    ctx.quadraticCurveTo(-0.03, -0.17, 0, -0.2);
    ctx.quadraticCurveTo(0.03, -0.17, 0.07, -0.2);
    ctx.moveTo(0, -0.29);
    ctx.lineTo(0, -0.1);
    for (const y of [-0.15, -0.125]) {
      ctx.moveTo(-0.028, y);
      ctx.lineTo(0.028, y);
    }
  });
  ctx.restore();
  part(ctx, g, () => traceLeg(ctx, [0.012, 0], pose.near));
  scratch(ctx, g, () => {
    const [knee, ankle] = legPoints([0.012, 0], pose.near);
    ctx.arc(knee[0], knee[1], 0.02, 0.4, 2.9);
    const calf: Spot = [(knee[0] * 2 + ankle[0]) / 3, (knee[1] * 2 + ankle[1]) / 3];
    ctx.moveTo(calf[0] - 0.008, calf[1]);
    ctx.lineTo((calf[0] + ankle[0]) / 2 - 0.004, (calf[1] + ankle[1]) / 2);
  });
  ctx.save();
  ctx.rotate(spin);
  // Short kilt
  part(ctx, g, () => {
    ctx.moveTo(-0.056, -0.105);
    ctx.lineTo(0.052, -0.105);
    ctx.bezierCurveTo(0.075, -0.04, 0.11, 0.02, 0.105, 0.075);
    ctx.quadraticCurveTo(0.0, 0.115, -0.105, 0.075);
    ctx.bezierCurveTo(-0.105, 0.01, -0.07, -0.04, -0.056, -0.105);
    ctx.closePath();
  }, soldier ? g.pale : g.wine);
  scratch(ctx, g, () => {
    for (const k of [-0.7, -0.35, 0, 0.35, 0.7]) {
      ctx.moveTo(k * 0.05, -0.09);
      ctx.lineTo(k * 0.1, 0.085);
    }
  }, 0.9, soldier ? g.fig : g.ground);
  ctx.save();
  ctx.translate(0.02, -0.445);
  ctx.rotate(-spin * 0.7);
  drawHead(ctx, g, g.fig, g.fig, soldier ? 'helmet' : beard < 0.45 ? 'beard' : 'youth');
  ctx.restore();
  ctx.restore();
  if (soldier) {
    const elbow = reach(shoulderFront, 70, 0.1);
    drawShield(ctx, g, elbow[0] + 0.01, elbow[1] + 0.03, DISC_SHIELD, emblem);
  } else part(ctx, g, () => traceArm(ctx, shoulderFront, pose.front));
  ctx.restore();
}

/** A woman in a long pleated dress. Her hands reach the hands of the next dancers at `span`. */
function drawDancer(ctx: Ctx, g: Glaze, random: Rand, index: number, span: number) {
  const [swayPick, hemPick, bow, skip] = [random(), random(), random(), random()];
  const sway = (swayPick - 0.5) * 0.16;
  const face = index % 3 === 1 ? -1 : 1;
  const lift = index % 2 ? 0.09 : -0.06;
  const dress = index % 2 ? g.wine : g.fig;
  const line = dress === g.fig ? g.ground : g.fig;
  const y0 = -0.03 * skip;
  const shoulder = -0.79 + y0;
  // Linked arms
  for (const side of [-1, 1]) {
    const hand: Spot = [(side * span) / 2, -0.62 + (side > 0 ? lift : -lift) + 0.015];
    const from: Spot = [side * 0.075 + sway * 0.4, shoulder + 0.02];
    const elbow: Spot = [(from[0] + hand[0]) / 2, Math.max(from[1], hand[1]) + 0.04];
    part(ctx, g, () => {
      bone(ctx, from, elbow, 0.026, 0.018, 0.004);
      bone(ctx, elbow, hand, 0.018, 0.012, 0.004);
    }, g.pale);
  }
  for (const [x, up] of [[-0.05, 0], [0.09, 0.02 + skip * 0.03]]) {
    part(ctx, g, () => bone(ctx, [face * x, -0.03 - up], [face * (x + 0.085), -0.012 - up * 0.4], 0.02, 0.012), g.pale);
  }
  part(ctx, g, () => bone(ctx, [sway * 0.45, shoulder], [sway * 0.5 + face * 0.01, shoulder - 0.09], 0.028, 0.024), g.pale);
  // Skirt with a swinging hem
  const hem = -0.045 + y0 * 0.3;
  const [left, right] = [-0.17 + sway * -0.7, 0.17 + sway * -0.7];
  part(ctx, g, () => {
    ctx.moveTo(-0.052 + sway * 0.2, -0.56);
    ctx.bezierCurveTo(-0.1, -0.42, left - 0.02, -0.2, left, hem - 0.01);
    for (let i = 0; i < 6; i++) {
      const [a, b] = [left + ((right - left) * i) / 6, left + ((right - left) * (i + 1)) / 6];
      ctx.quadraticCurveTo((a + b) / 2, hem + 0.032, b, hem - (i === 5 ? 0.01 : 0));
    }
    ctx.bezierCurveTo(right + 0.02, -0.2, 0.1, -0.42, 0.052 + sway * 0.2, -0.56);
    ctx.closePath();
  }, dress);
  scratch(ctx, g, () => {
    for (let i = 1; i < 6; i++) {
      const t = i / 6;
      ctx.moveTo(-0.045 + 0.09 * t + sway * 0.2, -0.53);
      ctx.bezierCurveTo(-0.08 + 0.16 * t, -0.4, left + (right - left) * t, -0.24, left + (right - left) * t, hem - 0.075);
    }
  }, 1, line);
  // Hem band
  const hemBand = hemPick < 0.5 ? g.pale : dress === g.wine ? g.fig : g.wine;
  bar(ctx, { ...g, ground: line }, hemBand, 0.022, () => {
    ctx.moveTo(left + 0.008, hem - 0.055);
    ctx.quadraticCurveTo((left + right) / 2, hem - 0.035, right - 0.008, hem - 0.055);
  }, 0.6);
  // Folded bodice
  part(ctx, g, () => {
    ctx.moveTo(-0.09 + sway * 0.45, shoulder);
    ctx.quadraticCurveTo(sway * 0.45, shoulder + 0.045, 0.09 + sway * 0.45, shoulder);
    ctx.bezierCurveTo(0.085 + sway * 0.3, -0.7, 0.05 + sway * 0.2, -0.62, 0.075 + sway * 0.2, -0.53);
    ctx.quadraticCurveTo(sway * 0.2, -0.5, -0.075 + sway * 0.2, -0.53);
    ctx.bezierCurveTo(-0.05 + sway * 0.2, -0.62, -0.085 + sway * 0.3, -0.7, -0.09 + sway * 0.45, shoulder);
  }, dress === g.fig ? g.wine : g.fig);
  scratch(ctx, g, () => {
    for (const [x, y] of [[-0.035, -0.7], [0.03, -0.7], [0, -0.66], [-0.03, -0.62], [0.03, -0.62], [0, -0.57]]) disc(ctx, x + sway * 0.3, y, 0.006);
  }, 0.9);
  bar(ctx, g, g.pale, 0.014, () => {
    ctx.moveTo(-0.056 + sway * 0.2, -0.595);
    ctx.quadraticCurveTo(sway * 0.2, -0.58, 0.056 + sway * 0.2, -0.595);
  }, 0.5);
  ctx.save();
  ctx.translate(sway * 0.5 + face * 0.014, shoulder - 0.125);
  ctx.scale(face, 1);
  ctx.rotate((bow - 0.4) * 0.4);
  drawHead(ctx, g, g.pale, g.fig, 'bun');
  ctx.restore();
}

// ── Horses and a chariot ────────────────────────────────────────────────────

function traceHorse(ctx: Ctx) {
  ctx.moveTo(0.08, -0.66);
  ctx.bezierCurveTo(0.14, -0.78, 0.2, -0.96, 0.35, -0.985);
  ctx.lineTo(0.372, -1.045);
  ctx.lineTo(0.402, -0.97);
  ctx.bezierCurveTo(0.45, -0.925, 0.5, -0.83, 0.548, -0.765);
  ctx.bezierCurveTo(0.572, -0.728, 0.55, -0.695, 0.515, -0.7);
  ctx.bezierCurveTo(0.49, -0.705, 0.47, -0.728, 0.45, -0.75);
  ctx.bezierCurveTo(0.42, -0.765, 0.392, -0.79, 0.376, -0.815);
  ctx.bezierCurveTo(0.34, -0.75, 0.335, -0.64, 0.325, -0.55);
  ctx.bezierCurveTo(0.32, -0.43, 0.23, -0.375, 0.12, -0.38);
  ctx.bezierCurveTo(0.0, -0.385, -0.1, -0.43, -0.2, -0.44);
  ctx.bezierCurveTo(-0.3, -0.42, -0.4, -0.43, -0.44, -0.53);
  ctx.bezierCurveTo(-0.46, -0.64, -0.4, -0.71, -0.3, -0.71);
  ctx.bezierCurveTo(-0.18, -0.71, -0.04, -0.635, 0.08, -0.66);
  ctx.closePath();
}

const GALLOP: readonly { fore: [number, number][]; hind: [number, number][] }[] = [
  { fore: [[78, 8], [58, -22]], hind: [[-16, 14], [4, 34]] },
  { fore: [[96, 34], [70, -6]], hind: [[-28, 2], [-8, 22]] },
  { fore: [[60, -30], [22, 0]], hind: [[-4, 26], [-34, -6]] },
];

function drawHorse(ctx: Ctx, g: Glaze, pose: (typeof GALLOP)[number], coat: string) {
  const leg = (root: Spot, [upper, lower]: [number, number], hind: boolean) => {
    const joint = reach(root, upper, hind ? 0.25 : 0.215);
    const fetlock = reach(joint, lower, hind ? 0.235 : 0.2);
    const toe = reach(fetlock, lower + 28, 0.05);
    part(ctx, g, () => {
      bone(ctx, root, joint, hind ? 0.085 : 0.062, 0.028, hind ? 0.02 : 0.01);
      bone(ctx, joint, fetlock, 0.028, 0.016, 0.004);
      bone(ctx, fetlock, toe, 0.017, 0.024);
    }, coat);
    scratch(ctx, g, () => {
      const [a, b] = [reach(fetlock, lower + 100, 0.022), reach(fetlock, lower - 60, 0.022)];
      ctx.moveTo(...a);
      ctx.lineTo(...b);
      disc(ctx, joint[0], joint[1], 0.012);
    }, 0.9);
  };
  leg([0.24, -0.47], pose.fore[1], false);
  leg([-0.31, -0.53], pose.hind[1], true);
  // Tail
  part(ctx, g, () => {
    ctx.moveTo(-0.42, -0.66);
    ctx.bezierCurveTo(-0.58, -0.7, -0.6, -0.5, -0.56, -0.34);
    ctx.bezierCurveTo(-0.54, -0.24, -0.58, -0.14, -0.66, -0.1);
    ctx.bezierCurveTo(-0.52, -0.08, -0.46, -0.2, -0.475, -0.34);
    ctx.bezierCurveTo(-0.49, -0.46, -0.5, -0.56, -0.42, -0.58);
    ctx.closePath();
  }, coat);
  part(ctx, g, () => traceHorse(ctx), coat);
  leg([0.2, -0.46], pose.fore[0], false);
  leg([-0.35, -0.55], pose.hind[0], true);
  part(ctx, g, () => disc(ctx, 0.2, -0.49, 0.062), coat, 0);
  part(ctx, g, () => disc(ctx, -0.345, -0.57, 0.082), coat, 0);
  // Mane: a crest with scratched locks
  part(ctx, g, () => {
    ctx.moveTo(0.07, -0.66);
    ctx.bezierCurveTo(0.12, -0.8, 0.18, -0.98, 0.36, -1.0);
    ctx.bezierCurveTo(0.28, -0.93, 0.22, -0.82, 0.19, -0.7);
    ctx.closePath();
  }, g.wine, 0.8);
  scratch(ctx, g, () => {
    for (let i = 0; i < 9; i++) {
      const t = i / 8;
      const [x, y] = [0.1 + t * 0.2 + Math.sin(t * Math.PI) * -0.02, -0.7 - t * 0.27];
      ctx.moveTo(x, y);
      ctx.lineTo(x + 0.07 - t * 0.02, y + 0.03 + t * 0.03);
    }
  }, 0.8);
  // Bridle, chest band, muscles, eye
  bar(ctx, g, g.pale, 0.014, () => {
    ctx.moveTo(0.402, -0.94);
    ctx.quadraticCurveTo(0.42, -0.86, 0.395, -0.8);
    ctx.moveTo(0.415, -0.87);
    ctx.lineTo(0.508, -0.8);
    ctx.quadraticCurveTo(0.5, -0.74, 0.475, -0.735);
  }, 0.4);
  bar(ctx, g, g.pale, 0.02, () => {
    ctx.moveTo(0.1, -0.64);
    ctx.quadraticCurveTo(0.22, -0.57, 0.326, -0.58);
  }, 0.6);
  scratch(ctx, g, () => {
    ctx.moveTo(0.13, -0.56);
    ctx.bezierCurveTo(0.12, -0.45, 0.2, -0.4, 0.27, -0.44);
    ctx.moveTo(-0.22, -0.62);
    ctx.bezierCurveTo(-0.2, -0.52, -0.24, -0.46, -0.3, -0.43);
    for (const x of [-0.12, -0.06, 0.0]) {
      ctx.moveTo(x, -0.56);
      ctx.quadraticCurveTo(x + 0.02, -0.5, x + 0.01, -0.45);
    }
  });
  part(ctx, g, () => disc(ctx, 0.432, -0.895, 0.02, 0.013, 0.7), g.ground, 0);
  part(ctx, g, () => disc(ctx, 0.435, -0.892, 0.009), g.fig, 0);
}

function drawChariot(ctx: Ctx, g: Glaze, random: Rand, index: number) {
  const [beard, crown] = [random(), random()];
  const pose = GALLOP[wrapIndex(index, GALLOP.length)];
  const other = GALLOP[wrapIndex(index + 1, GALLOP.length)];
  ctx.save();
  ctx.translate(0.36, 0);
  const lean = 12 * DEG;
  // Charioteer in a long pale robe
  const root: Spot = [-1.02, -0.3];
  ctx.save();
  ctx.translate(...root);
  ctx.rotate(lean);
  part(ctx, g, () => bone(ctx, [0, -0.42], [0.012, -0.5], 0.032, 0.026));
  part(ctx, g, () => {
    ctx.moveTo(-0.1, -0.43);
    ctx.quadraticCurveTo(0, -0.47, 0.1, -0.43);
    ctx.bezierCurveTo(0.09, -0.33, 0.05, -0.29, 0.055, -0.24);
    ctx.bezierCurveTo(0.08, -0.12, 0.11, -0.04, 0.12, 0.08);
    ctx.lineTo(-0.12, 0.08);
    ctx.bezierCurveTo(-0.11, -0.04, -0.08, -0.12, -0.055, -0.24);
    ctx.bezierCurveTo(-0.05, -0.29, -0.09, -0.33, -0.1, -0.43);
  }, g.pale);
  scratch(ctx, g, () => {
    for (const k of [-0.7, -0.35, 0, 0.35, 0.7]) {
      ctx.moveTo(k * 0.05, -0.22);
      ctx.lineTo(k * 0.11, 0.06);
      ctx.moveTo(k * 0.06, -0.4);
      ctx.lineTo(k * 0.05, -0.27);
    }
  }, 1, g.fig);
  bar(ctx, g, g.wine, 0.02, () => {
    ctx.moveTo(-0.05, -0.25);
    ctx.lineTo(0.05, -0.25);
  }, 0.5);
  ctx.save();
  ctx.translate(0.022, -0.555);
  ctx.rotate(-lean * 0.8);
  drawHead(ctx, g, g.fig, g.fig, beard < 0.6 ? 'beard' : crown < 0.5 ? 'youth' : 'helmet');
  ctx.restore();
  ctx.restore();
  // Reins and goad
  scratch(ctx, { ...g, fine: true }, () => {
    ctx.moveTo(-0.68, -0.68);
    ctx.quadraticCurveTo(-0.2, -0.72, 0.38, -0.82);
    ctx.moveTo(-0.68, -0.66);
    ctx.quadraticCurveTo(-0.2, -0.66, 0.42, -0.78);
  }, 1.3, g.fig);
  // Far horse, then the near one
  ctx.save();
  ctx.translate(0.1, -0.03);
  drawHorse(ctx, g, other, lerpColor(g.fig, g.ground, 0.16));
  ctx.restore();
  bar(ctx, g, g.fig, 0.026, () => {
    ctx.moveTo(-0.9, -0.24);
    ctx.quadraticCurveTo(-0.3, -0.26, 0.1, -0.64);
  });
  drawHorse(ctx, g, pose, g.fig);
  // Car and wheel
  part(ctx, g, () => {
    ctx.moveTo(-1.2, -0.25);
    ctx.lineTo(-0.76, -0.25);
    ctx.bezierCurveTo(-0.7, -0.4, -0.72, -0.56, -0.82, -0.6);
    ctx.bezierCurveTo(-0.9, -0.6, -0.9, -0.5, -0.86, -0.44);
    ctx.bezierCurveTo(-0.94, -0.36, -1.08, -0.36, -1.2, -0.33);
    ctx.closePath();
  }, g.wine);
  scratch(ctx, g, () => {
    ctx.moveTo(-1.16, -0.29);
    ctx.lineTo(-0.8, -0.29);
    ctx.moveTo(-0.83, -0.54);
    ctx.quadraticCurveTo(-0.77, -0.48, -0.8, -0.34);
  });
  const [wx, wy, wr] = [-0.98, -0.215, 0.2];
  part(ctx, g, () => {
    disc(ctx, wx, wy, wr);
    ctx.moveTo(wx + wr * 0.8, wy);
    ctx.arc(wx, wy, wr * 0.8, 0, TAU, true);
  });
  const roll = index * 0.7 + 0.3;
  for (let i = 0; i < 4; i++) {
    const a = roll + (i / 4) * TAU;
    part(ctx, g, () => bone(ctx, [wx, wy], [wx + Math.cos(a) * wr * 0.84, wy + Math.sin(a) * wr * 0.84], 0.013, 0.02), g.fig, 0.5);
  }
  part(ctx, g, () => disc(ctx, wx, wy, 0.034), g.fig, 0.6);
  part(ctx, g, () => disc(ctx, wx, wy, 0.014), g.pale, 0);
  // Arms on top of the reins
  part(ctx, g, () => {
    const shoulder: Spot = [-0.85, -0.7];
    const elbow = reach(shoulder, 38, 0.13);
    bone(ctx, shoulder, elbow, 0.03, 0.02, 0.006);
    bone(ctx, elbow, [-0.66, -0.675], 0.02, 0.014, 0.004);
  });
  ctx.restore();
}

// ── Ship ────────────────────────────────────────────────────────────────────

function drawDolphin(ctx: Ctx, g: Glaze, x: number, y: number, s: number, turn: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(s, s);
  const own = { ...g, lw: g.lw / s };
  part(ctx, own, () => {
    ctx.moveTo(1, 0.12);
    ctx.bezierCurveTo(0.8, 0.0, 0.76, -0.12, 0.56, -0.24);
    ctx.bezierCurveTo(0.36, -0.36, 0.2, -0.38, 0.06, -0.37);
    ctx.lineTo(-0.1, -0.6);
    ctx.lineTo(-0.2, -0.32);
    ctx.bezierCurveTo(-0.5, -0.22, -0.7, 0.0, -0.8, 0.2);
    ctx.lineTo(-1.08, 0.22);
    ctx.lineTo(-0.9, 0.38);
    ctx.lineTo(-0.92, 0.66);
    ctx.lineTo(-0.66, 0.36);
    ctx.bezierCurveTo(-0.4, 0.16, -0.1, 0.12, 0.14, 0.13);
    ctx.lineTo(0.1, 0.36);
    ctx.lineTo(0.36, 0.14);
    ctx.bezierCurveTo(0.6, 0.14, 0.8, 0.16, 1, 0.12);
  });
  part(ctx, own, () => disc(ctx, 0.56, -0.06, 0.05), g.ground, 0);
  scratch(ctx, own, () => {
    ctx.moveTo(-0.6, 0.12);
    ctx.bezierCurveTo(-0.3, -0.04, 0.2, -0.06, 0.4, 0.04);
  });
  ctx.restore();
}

function drawShip(ctx: Ctx, g: Glaze, random: Rand, index: number) {
  const [emblem, tilt, jump] = [random(), random(), random()];
  const billow = 0.05 + tilt * 0.05;
  ctx.save();
  ctx.translate(0, -0.07);
  // Mast, sail, ropes
  scratch(ctx, { ...g, fine: true }, () => {
    ctx.moveTo(-0.46, -0.9);
    ctx.lineTo(-0.74, -0.34);
    ctx.moveTo(0.02, -0.96);
    ctx.lineTo(0.78, -0.34);
    ctx.moveTo(0.02, -0.96);
    ctx.lineTo(-0.66, -0.3);
  }, 1.2, g.fig);
  bar(ctx, g, g.fig, 0.03, () => {
    ctx.moveTo(0.02, -0.94);
    ctx.lineTo(0.02, -0.2);
  });
  const sail = () => {
    ctx.moveTo(-0.46, -0.9);
    ctx.quadraticCurveTo(0, -0.93, 0.5, -0.9);
    ctx.quadraticCurveTo(0.5 + billow * 1.6, -0.62, 0.42 + billow, -0.42);
    ctx.quadraticCurveTo(0.22 + billow, -0.35, 0.03 + billow, -0.42);
    ctx.quadraticCurveTo(-0.18 + billow, -0.35, -0.38 + billow, -0.42);
    ctx.quadraticCurveTo(-0.44 + billow * 1.4, -0.64, -0.46, -0.9);
  };
  part(ctx, g, sail, g.pale);
  ctx.save();
  ctx.beginPath();
  sail();
  ctx.clip();
  ctx.fillStyle = index % 2 ? g.wine : g.fig;
  if (index % 2) {
    for (const x of [-0.4, -0.12, 0.16, 0.44]) ctx.fillRect(x + billow * 0.6, -1, 0.13, 0.7);
  } else {
    ctx.beginPath();
    const [cx, cy, r] = [0.06 + billow, -0.66, 0.15];
    if (emblem < 0.5) {
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * TAU;
        const d = i % 2 ? r * 0.55 : r * 1.12;
        if (i === 0) ctx.moveTo(cx + d, cy);
        else ctx.lineTo(cx + Math.cos(a) * d, cy + Math.sin(a) * d);
      }
    } else {
      disc(ctx, cx, cy, r);
      ctx.moveTo(cx + r * 0.62, cy);
      ctx.arc(cx, cy, r * 0.62, 0, TAU, true);
      disc(ctx, cx, cy, r * 0.32);
    }
    ctx.fill();
  }
  ctx.restore();
  scratch(ctx, { ...g }, () => {
    for (const y of [-0.77, -0.58]) {
      ctx.moveTo(-0.46 + billow * 0.6, y);
      ctx.quadraticCurveTo(0.05, y - 0.03, 0.5 + billow, y);
    }
  }, 0.8, lerpColor(g.pale, g.fig, 0.5));
  bar(ctx, g, g.fig, 0.026, () => {
    ctx.moveTo(-0.52, -0.9);
    ctx.quadraticCurveTo(0, -0.935, 0.56, -0.9);
  });
  // Rowers and their oars
  const beat = 0.06 + jump * 0.1;
  for (let i = 0; i < 7; i++) {
    const x = -0.5 + i * 0.165;
    part(ctx, g, () => {
      bone(ctx, [x, -0.2], [x + 0.02, -0.33], 0.04, 0.045);
      bone(ctx, [x + 0.02, -0.32], [x + 0.1, -0.27], 0.02, 0.012);
    });
    part(ctx, g, () => disc(ctx, x + 0.03, -0.395, 0.036, 0.04));
    part(ctx, g, () => {
      ctx.moveTo(x + 0.055, -0.41);
      ctx.lineTo(x + 0.09, -0.388);
      ctx.lineTo(x + 0.06, -0.37);
      ctx.closePath();
    }, g.fig, 0);
  }
  for (let i = 0; i < 7; i++) {
    const x = -0.44 + i * 0.165;
    bar(ctx, g, g.fig, 0.015, () => {
      ctx.moveTo(x, -0.2);
      ctx.lineTo(x - beat, 0.05);
    }, 0.6);
  }
  // Curled stern
  bar(ctx, g, g.fig, 0.05, () => {
    ctx.moveTo(-0.72, -0.18);
    ctx.bezierCurveTo(-0.98, -0.28, -0.98, -0.68, -0.8, -0.66);
    ctx.bezierCurveTo(-0.7, -0.64, -0.74, -0.54, -0.8, -0.56);
  });
  part(ctx, g, () => {
    ctx.moveTo(-0.9, -0.34);
    ctx.bezierCurveTo(-0.82, -0.1, -0.62, -0.03, -0.42, -0.03);
    ctx.lineTo(0.68, -0.03);
    ctx.lineTo(1.04, -0.07);
    ctx.lineTo(0.84, -0.14);
    ctx.bezierCurveTo(0.8, -0.24, 0.84, -0.36, 0.94, -0.44);
    ctx.bezierCurveTo(0.82, -0.44, 0.74, -0.4, 0.7, -0.3);
    ctx.quadraticCurveTo(0.68, -0.24, 0.6, -0.235);
    ctx.lineTo(-0.56, -0.235);
    ctx.bezierCurveTo(-0.7, -0.24, -0.78, -0.3, -0.8, -0.42);
    ctx.closePath();
  });
  bar(ctx, g, g.wine, 0.028, () => {
    ctx.moveTo(-0.68, -0.18);
    ctx.quadraticCurveTo(-0.5, -0.155, -0.3, -0.155);
    ctx.lineTo(0.56, -0.155);
  }, 0.6);
  scratch(ctx, g, () => {
    for (let i = 0; i < 9; i++) disc(ctx, -0.48 + i * 0.13, -0.09, 0.012);
  });
  part(ctx, g, () => disc(ctx, 0.72, -0.16, 0.052, 0.034, -0.1), g.pale, 0);
  part(ctx, g, () => disc(ctx, 0.73, -0.16, 0.022), g.fig, 0);
  // Steering oar
  bar(ctx, g, g.fig, 0.022, () => {
    ctx.moveTo(-0.68, -0.3);
    ctx.lineTo(-0.84, 0.02);
  });
  ctx.restore();
  drawDolphin(ctx, g, 1.2, -0.3 - jump * 0.12, 0.13, -0.3 + tilt * 0.3);
}

// ── Lions and owls ──────────────────────────────────────────────────────────

const PROWL: readonly { legs: [number, number][]; head: number; tail: number }[] = [
  { legs: [[28, 4], [-22, -4], [22, -26], [-18, -40]], head: 0, tail: 1 },
  { legs: [[74, 0], [-8, 2], [14, -22], [-24, -44]], head: -0.18, tail: 1.2 },
  { legs: [[16, 0], [-30, -10], [28, -18], [-8, -34]], head: 0.34, tail: 0.7 },
];

function drawLion(ctx: Ctx, g: Glaze, random: Rand, index: number) {
  const pose = PROWL[wrapIndex(index, PROWL.length)];
  const tuft = random();
  const paw = (root: Spot, [upper, lower]: [number, number], hind: boolean) => {
    const joint = reach(root, upper, 0.22);
    const drop = Math.max(0.06, -0.045 - joint[1]) / Math.max(0.5, Math.cos(lower * DEG));
    const ankle = upper > 60 ? reach(joint, lower, 0.17) : reach(joint, lower, drop);
    part(ctx, g, () => {
      bone(ctx, root, joint, hind ? 0.1 : 0.075, 0.042, 0.012);
      bone(ctx, joint, ankle, 0.042, 0.03, 0.004);
      bone(ctx, ankle, [ankle[0] + 0.07, ankle[1] + 0.012], 0.034, 0.03);
    });
    scratch(ctx, g, () => {
      for (const k of [0.05, 0.075]) {
        ctx.moveTo(ankle[0] + k, ankle[1] + 0.036);
        ctx.lineTo(ankle[0] + k - 0.004, ankle[1] + 0.006);
      }
    });
  };
  // Tail
  bar(ctx, g, g.fig, 0.036, () => {
    ctx.moveTo(-0.5, -0.56);
    ctx.bezierCurveTo(-0.78, -0.62, -0.62, -0.92 * pose.tail, -0.78, -0.94 * pose.tail);
    ctx.bezierCurveTo(-0.9, -0.94 * pose.tail, -0.92, -0.8 * pose.tail, -0.84, -0.78 * pose.tail);
  });
  part(ctx, g, () => {
    const [x, y] = [-0.83, -0.78 * pose.tail];
    ctx.moveTo(x - 0.03, y - 0.03);
    ctx.quadraticCurveTo(x - 0.05, y + 0.1, x + 0.1 + tuft * 0.04, y + 0.1);
    ctx.quadraticCurveTo(x + 0.07, y, x - 0.03, y - 0.03);
  }, g.wine);
  paw([0.2, -0.42], pose.legs[1], false);
  paw([-0.36, -0.44], pose.legs[3], true);
  part(ctx, g, () => {
    ctx.moveTo(0.34, -0.64);
    ctx.bezierCurveTo(0.1, -0.68, -0.1, -0.56, -0.3, -0.61);
    ctx.bezierCurveTo(-0.46, -0.65, -0.56, -0.56, -0.52, -0.42);
    ctx.bezierCurveTo(-0.46, -0.32, -0.28, -0.34, -0.18, -0.36);
    ctx.bezierCurveTo(-0.04, -0.34, 0.1, -0.26, 0.26, -0.28);
    ctx.bezierCurveTo(0.4, -0.32, 0.44, -0.5, 0.34, -0.64);
  });
  paw([0.26, -0.42], pose.legs[0], false);
  paw([-0.38, -0.46], pose.legs[2], true);
  scratch(ctx, g, () => {
    ctx.moveTo(-0.22, -0.56);
    ctx.bezierCurveTo(-0.2, -0.46, -0.24, -0.4, -0.3, -0.37);
    for (const x of [-0.12, -0.05, 0.02]) {
      ctx.moveTo(x, -0.52);
      ctx.quadraticCurveTo(x + 0.02, -0.45, x + 0.01, -0.39);
    }
  });
  ctx.save();
  ctx.translate(0.38, -0.62);
  ctx.rotate(pose.head);
  // Mane with a ragged edge and rows of locks
  part(ctx, g, () => {
    const teeth = 15;
    for (let i = 0; i < teeth; i++) {
      const a = 0.5 + (i / (teeth - 1)) * 4.4;
      const d = 0.27 + Math.sin(i * 0.5) * 0.015;
      const [mx, my] = [Math.cos(a) * d * 0.98 - 0.02, Math.sin(a) * d * 1.02];
      if (i === 0) ctx.moveTo(mx, my);
      else {
        const b = a - 2.2 / teeth;
        ctx.quadraticCurveTo(Math.cos(b) * d * 0.82 - 0.02, Math.sin(b) * d * 0.86, mx, my);
      }
    }
    ctx.lineTo(0.12, -0.02);
    ctx.closePath();
  }, g.wine);
  scratch(ctx, g, () => {
    for (const [d, count] of [[0.2, 11], [0.145, 8]]) {
      for (let i = 0; i < count; i++) {
        const a = 0.8 + (i / (count - 1)) * 3.8;
        ctx.moveTo(Math.cos(a) * d - 0.02, Math.sin(a) * d);
        ctx.lineTo(Math.cos(a + 0.14) * (d + 0.045) - 0.02, Math.sin(a + 0.14) * (d + 0.045));
      }
    }
  });
  part(ctx, g, () => disc(ctx, -0.02, -0.15, 0.046, 0.05, -0.5));
  // Roaring head in profile
  part(ctx, g, () => {
    ctx.moveTo(0.06, 0.13);
    ctx.bezierCurveTo(0.14, 0.17, 0.22, 0.16, 0.25, 0.1);
    ctx.lineTo(0.12, 0.05);
    ctx.closePath();
  });
  part(ctx, g, () => {
    ctx.moveTo(0.12, 0.05);
    ctx.quadraticCurveTo(0.2, 0.05, 0.26, 0.09);
    ctx.quadraticCurveTo(0.22, 0.12, 0.13, 0.09);
    ctx.closePath();
  }, g.pale, 0.4);
  part(ctx, g, () => {
    ctx.moveTo(-0.05, 0.08);
    ctx.bezierCurveTo(-0.1, -0.06, -0.02, -0.16, 0.08, -0.15);
    ctx.bezierCurveTo(0.14, -0.14, 0.16, -0.1, 0.22, -0.085);
    ctx.bezierCurveTo(0.28, -0.08, 0.3, -0.02, 0.27, 0.02);
    ctx.bezierCurveTo(0.22, 0.05, 0.16, 0.0, 0.1, 0.06);
    ctx.bezierCurveTo(0.1, 0.12, 0.0, 0.16, -0.05, 0.08);
  }, g.fig, 0.8);
  scratch(ctx, g, () => {
    ctx.moveTo(0.25, -0.06);
    ctx.lineTo(0.225, -0.03);
    for (const y of [-0.035, -0.012]) {
      ctx.moveTo(0.2, y);
      ctx.lineTo(0.14, y + 0.006);
    }
    ctx.moveTo(0.02, 0.02);
    ctx.quadraticCurveTo(-0.02, 0.08, 0.04, 0.1);
  });
  part(ctx, g, () => disc(ctx, 0.095, -0.08, 0.024, 0.015, 0.2), g.ground, 0);
  part(ctx, g, () => disc(ctx, 0.1, -0.08, 0.011), g.fig, 0);
  ctx.restore();
}

function drawOwl(ctx: Ctx, g: Glaze, random: Rand, index: number) {
  const [spread, tilt] = [random(), random()];
  const open = index % 3 === 2;
  for (const x of [-0.03, 0.13]) {
    bar(ctx, g, g.pale, 0.04, () => {
      ctx.moveTo(x, -0.16);
      ctx.lineTo(x + 0.01, -0.02);
      ctx.moveTo(x - 0.06, -0.015);
      ctx.lineTo(x + 0.09, -0.015);
    }, 0.6);
  }
  if (open) {
    for (const side of [-1, 1]) {
      part(ctx, g, () => {
        ctx.moveTo(side * 0.14, -0.62);
        ctx.bezierCurveTo(side * 0.3, -0.86, side * 0.56, -0.86 - spread * 0.08, side * 0.72, -0.7 - spread * 0.1);
        for (let i = 0; i < 5; i++) {
          const x = 0.72 - i * 0.115;
          ctx.quadraticCurveTo(side * (x + 0.02), -0.36 - i * 0.02, side * (x - 0.1), -0.42 + i * 0.03);
        }
        ctx.closePath();
      });
      scratch(ctx, g, () => {
        for (let i = 0; i < 5; i++) {
          ctx.moveTo(side * (0.24 + i * 0.095), -0.66 - Math.sin(i * 0.7) * 0.04);
          ctx.lineTo(side * (0.22 + i * 0.1), -0.46 + (4 - i) * 0.01);
        }
        ctx.moveTo(side * 0.16, -0.6);
        ctx.bezierCurveTo(side * 0.3, -0.72, side * 0.5, -0.74, side * 0.64, -0.67);
      });
    }
  } else {
    // Tail
    part(ctx, g, () => {
      ctx.moveTo(-0.2, -0.36);
      ctx.lineTo(-0.44, -0.05);
      ctx.lineTo(-0.28, -0.03);
      ctx.lineTo(-0.02, -0.2);
      ctx.closePath();
    });
  }
  part(ctx, g, () => {
    ctx.moveTo(-0.14, -0.7);
    ctx.bezierCurveTo(-0.3, -0.52, -0.3, -0.24, -0.08, -0.13);
    ctx.bezierCurveTo(0.12, -0.08, 0.28, -0.24, 0.26, -0.46);
    ctx.bezierCurveTo(0.26, -0.58, 0.22, -0.66, 0.18, -0.72);
    ctx.closePath();
  });
  part(ctx, g, () => {
    for (let row = 0; row < 5; row++) {
      for (let k = 0; k < 4; k++) {
        const x = (open ? -0.14 : 0.0) + k * 0.075 + (row % 2) * 0.036;
        const y = -0.56 + row * 0.085;
        if (x > 0.23 - Math.abs(row - 1) * 0.035) continue;
        disc(ctx, x, y, 0.014, 0.022, 0.2);
      }
    }
  }, g.ground, 0);
  if (!open) {
    part(ctx, g, () => {
      ctx.moveTo(-0.1, -0.64);
      ctx.bezierCurveTo(-0.34, -0.56, -0.4, -0.26, -0.34, -0.08);
      ctx.bezierCurveTo(-0.16, -0.16, 0.02, -0.34, 0.0, -0.54);
      ctx.bezierCurveTo(-0.01, -0.6, -0.05, -0.64, -0.1, -0.64);
    }, g.wine);
    scratch(ctx, g, () => {
      ctx.moveTo(-0.26, -0.5);
      ctx.quadraticCurveTo(-0.12, -0.46, 0.0, -0.5);
      for (const [x, y] of [[-0.21, -0.44], [-0.13, -0.42], [-0.05, -0.42]]) {
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x - 0.08, y + 0.14, x - 0.11, y + 0.24);
      }
    });
  }
  // Head turned to the viewer
  ctx.save();
  ctx.translate(0.03, -0.79);
  ctx.rotate((tilt - 0.5) * 0.3);
  part(ctx, g, () => {
    ctx.moveTo(-0.22, -0.13);
    ctx.quadraticCurveTo(0, -0.24, 0.22, -0.13);
    ctx.bezierCurveTo(0.3, 0.06, 0.16, 0.17, 0, 0.17);
    ctx.bezierCurveTo(-0.16, 0.17, -0.3, 0.06, -0.22, -0.13);
  });
  for (const x of [-0.105, 0.105]) {
    part(ctx, g, () => disc(ctx, x, -0.01, 0.096), g.pale, 0);
    part(ctx, g, () => disc(ctx, x, -0.01, 0.058), g.wine, 0);
    part(ctx, g, () => disc(ctx, x, -0.01, 0.034), g.fig, 0);
  }
  part(ctx, g, () => {
    ctx.moveTo(-0.035, 0.0);
    ctx.lineTo(0.035, 0.0);
    ctx.lineTo(0, 0.11);
    ctx.closePath();
  }, g.ground, 0);
  scratch(ctx, g, () => {
    ctx.moveTo(-0.19, -0.12);
    ctx.quadraticCurveTo(-0.06, -0.14, 0, -0.03);
    ctx.quadraticCurveTo(0.06, -0.14, 0.19, -0.12);
  }, 1.2);
  ctx.restore();
}

/** Olive sprig that grows from (0, 0) upwards, 1 tall. */
function drawSprig(ctx: Ctx, g: Glaze, bend: number) {
  bar(ctx, g, g.fig, 0.03, () => {
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(bend * 0.4, -0.5, bend * 0.2, -0.9);
  }, 0);
  part(ctx, g, () => {
    for (let i = 0; i < 7; i++) {
      const t = 0.24 + i * 0.12;
      const [x, y] = [2 * t * (1 - t) * bend * 0.4 + t * t * bend * 0.2, -t * 0.9 - t * (1 - t) * 0.1];
      const angle = i === 6 ? 180 : i % 2 ? 128 : -128;
      bone(ctx, reach([x, y], angle, 0.04), reach([x, y], angle, 0.24), 0.012, 0.006, 0.05);
    }
  }, g.fig, 0);
}

function drawRosette(ctx: Ctx, g: Glaze, r: number) {
  part(ctx, g, () => {
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU;
      disc(ctx, Math.cos(a) * r * 0.66, Math.sin(a) * r * 0.66, r * 0.33, r * 0.19, a);
    }
  }, g.fig, 0);
  part(ctx, g, () => disc(ctx, 0, 0, r * 0.26), g.wine, 0);
}

// ── Borders between the bands ───────────────────────────────────────────────

type Edge = 'key' | 'tongues' | 'rays' | 'lotus' | 'waves';
const EDGES: readonly Edge[] = ['key', 'tongues', 'key', 'lotus', 'waves', 'rays'];

function drawEdge(ctx: Ctx, g: Glaze, kind: Edge, top: number, h: number, from: number, to: number) {
  const pitch = { key: 1, tongues: 0.42, rays: 0.62, lotus: 1.05, waves: 1.15 }[kind] * h;
  const cells = (draw: (x: number, i: number) => void) => {
    for (let i = Math.floor(from / pitch) - 1; i * pitch <= to + pitch; i++) draw(i * pitch, i);
  };
  ctx.fillStyle = g.ground;
  ctx.fillRect(from, top, to - from, h);
  if (kind === 'key') {
    ctx.strokeStyle = g.fig;
    ctx.lineWidth = h * 0.13;
    ctx.lineJoin = 'miter';
    ctx.lineCap = 'butt';
    ctx.beginPath();
    let first = true;
    cells((x) => {
      const at = (u: number, v: number) => {
        if (first) ctx.moveTo(x + u * h, top + v * h);
        else ctx.lineTo(x + u * h, top + v * h);
        first = false;
      };
      for (const [u, v] of [[0, 0.84], [0, 0.16], [0.75, 0.16], [0.75, 0.62], [0.36, 0.62], [0.36, 0.4], [0.53, 0.4]]) at(u, v);
      ctx.moveTo(x + 0.75 * h, top + 0.62 * h);
      ctx.moveTo(x, top + 0.84 * h);
      ctx.lineTo(x + h, top + 0.84 * h);
      ctx.moveTo(x + h, top + 0.84 * h);
      first = true;
    });
    ctx.stroke();
  } else if (kind === 'tongues') {
    cells((x, i) => {
      ctx.fillStyle = i % 2 ? g.fig : g.wine;
      ctx.beginPath();
      ctx.moveTo(x - pitch * 0.42, top);
      ctx.lineTo(x + pitch * 0.42, top);
      ctx.lineTo(x + pitch * 0.42, top + h * 0.62);
      ctx.arc(x, top + h * 0.62, pitch * 0.42, 0, Math.PI);
      ctx.closePath();
      ctx.fill();
    });
  } else if (kind === 'rays') {
    ctx.fillStyle = g.fig;
    ctx.beginPath();
    cells((x) => {
      ctx.moveTo(x - pitch * 0.42, top + h);
      ctx.quadraticCurveTo(x - pitch * 0.06, top + h * 0.5, x, top + h * 0.08);
      ctx.quadraticCurveTo(x + pitch * 0.06, top + h * 0.5, x + pitch * 0.42, top + h);
      ctx.closePath();
    });
    ctx.fill();
  } else if (kind === 'lotus') {
    cells((x, i) => {
      const up = i % 2 ? 1 : -1;
      const base = top + h * (0.5 + up * 0.4);
      ctx.fillStyle = i % 2 ? g.fig : g.wine;
      ctx.beginPath();
      for (const turn of [-1.05, -0.55, 0, 0.55, 1.05]) {
        const long = h * (turn === 0 ? 0.82 : Math.abs(turn) > 1 ? 0.5 : 0.7);
        const a = turn + (up > 0 ? 180 * DEG : 0);
        bone(ctx, [x, base], [x + Math.sin(a) * long * (up > 0 ? -1 : 1), base + Math.cos(a) * long], h * 0.02, h * 0.03, h * 0.075);
      }
      ctx.fill();
      ctx.strokeStyle = g.fig;
      ctx.lineWidth = h * 0.05;
      ctx.beginPath();
      ctx.moveTo(x, base);
      ctx.quadraticCurveTo(x + pitch * 0.5, top + h * 0.5 + up * h * 0.52, x + pitch, top + h * (0.5 - up * 0.4));
      ctx.stroke();
    });
  } else {
    // Running dog: a wave that curls over
    ctx.fillStyle = g.fig;
    ctx.beginPath();
    cells((x) => {
      ctx.moveTo(x - pitch * 0.02, top + h);
      ctx.bezierCurveTo(x + pitch * 0.1, top + h * 0.5, x + pitch * 0.16, top + h * 0.12, x + pitch * 0.5, top + h * 0.12);
      ctx.bezierCurveTo(x + pitch * 0.8, top + h * 0.12, x + pitch * 0.86, top + h * 0.56, x + pitch * 0.62, top + h * 0.6);
      ctx.bezierCurveTo(x + pitch * 0.48, top + h * 0.6, x + pitch * 0.46, top + h * 0.44, x + pitch * 0.58, top + h * 0.42);
      ctx.bezierCurveTo(x + pitch * 0.5, top + h * 0.3, x + pitch * 0.32, top + h * 0.4, x + pitch * 0.36, top + h * 0.6);
      ctx.bezierCurveTo(x + pitch * 0.4, top + h * 0.86, x + pitch * 0.72, top + h * 0.94, x + pitch * 1.02, top + h * 0.98);
      ctx.lineTo(x + pitch * 1.02, top + h);
      ctx.closePath();
    });
    ctx.fill();
  }
}

type Subject = 'chariots' | 'ships' | 'runners' | 'dancers' | 'lions' | 'owls';
/** Height of the band, and the space one figure needs in figure heights. */
const PLAN: Record<Subject, { tall: number; pitch: number; head: number }> = {
  chariots: { tall: 0.43, pitch: 1.98, head: 1.1 },
  ships: { tall: 0.46, pitch: 2.42, head: 1.06 },
  runners: { tall: 0.33, pitch: 0.86, head: 1.06 },
  dancers: { tall: 0.33, pitch: 0.6, head: 1.05 },
  lions: { tall: 0.24, pitch: 1.62, head: 1.05 },
  owls: { tall: 0.22, pitch: 1.16, head: 1.04 },
};

// scheme-mode: semantic — darkest colour as glaze, the warmest foreground as clay, two added colours for details
export const greekVaseFriezes: PatternGenerator = {
  name: 'greek-vase-friezes',
  displayName: 'Greek Vase Friezes',
  description:
    'Bands of dark figures as on ancient Greek pottery: runners, horses with chariots, a rowing ship, dancers, owls and lions with fine scratched lines, between key, tongue and lotus borders.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bandHeight = getParam(options, paramDefs, 'bandHeight');
    const figures = getParam(options, paramDefs, 'figures');
    const borders = getParam(options, paramDefs, 'borders');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    const unit = Math.min(width, height) / granularity;
    const seen = pictureTest(options, { unit });
    const thin = 1 / unit;
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];

    const tones = [bg, ...fgColors].sort((a, b) => contrastRatio(a, '#ffffff') - contrastRatio(b, '#ffffff'));
    const [light, dark] = [tones[0], tones[tones.length - 1]];
    const middle = tones.filter((color) => contrastRatio(color, dark) >= 2.6 && color !== light);
    const clay = middle.length > 0 ? nearestHue(middle, 18) : bg === light ? light : lerpColor(light, dark, 0.2);
    /** The first colour that can be told from both glaze and clay. */
    const between = (a: string, b: string, choices: readonly string[], fallback: number) =>
      choices.find((color) => contrastRatio(color, a) >= 1.35 && contrastRatio(color, b) >= 1.35) ?? lerpColor(a, b, fallback);
    const wines = [nearestHue(fgColors, 352), nearestHue(fgColors, 320), nearestHue(fgColors, 220), ...withoutColor(fgColors, clay)];
    const glaze = (fig: string, ground: string): Glaze => {
      const pale = between(fig, ground, [light, clay], fig === dark ? 0.72 : 0.3);
      return { fig, ground, pale, wine: between(fig, ground, withoutColor(wines, pale), 0.42), lw: 0.0032, fine: true };
    };
    const black = glaze(dark, clay);
    const red = glaze(clay, dark);
    const white = glaze(dark, light);

    const heroes: Subject[] = place(0)() < 0.5 ? ['chariots', 'ships'] : ['ships', 'chariots'];
    const middles: Subject[] = place(1)() < 0.5 ? ['runners', 'dancers'] : ['dancers', 'runners'];
    const lows: Subject[] = place(2)() < 0.5 ? ['lions', 'owls'] : ['owls', 'lions'];
    const order: Subject[] = [heroes[0], lows[0], middles[0], heroes[1], lows[1], middles[1]];
    // A tall band lies in the middle, whole, somewhere between the upper and the lower edge
    const start = place(3)() < 0.5 ? 0 : 3;
    const lift = (place(4)() - 0.5) * 0.42;
    const edgeShift = Math.floor(place(5)() * EDGES.length);
    const swap = place(6)() < 0.5;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    const heightOf = (i: number) => {
      const { tall } = PLAN[order[wrapIndex(start + i, order.length)]];
      return tall * bandHeight * (0.94 + place(7, i)() * 0.12);
    };
    const edgeOf = (i: number) => (wrapIndex(i, 2) ? 0.075 : 0.06) * borders;

    const drawBand = (i: number, top: number, tall: number) => {
      const slot = wrapIndex(start + i, order.length);
      const subject = order[slot];
      const { pitch, head } = PLAN[subject];
      const base = slot % 3 === 1 ? red : slot % 3 === 2 && swap ? white : black;
      const s = (tall * 0.88) / head;
      const g: Glaze = { ...base, lw: Math.max(0.0135, (thin * 0.75) / s), fine: s * unit > 42 };
      ctx.fillStyle = g.ground;
      ctx.fillRect(-halfW - 0.1, top, halfW * 2 + 0.2, tall);
      const floor = top + tall * 0.95;
      const random = place(8, i);
      const dir = random() < 0.5 ? 1 : -1;
      const slide = random() - 0.5;
      const shuffle = Math.floor(random() * 12);
      const loose = subject === 'dancers' ? 1 : 1.32 - 0.36 * figures;
      const step = pitch * s * loose;

      ctx.strokeStyle = g.fig;
      ctx.lineWidth = Math.max(0.005, thin);
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.moveTo(-halfW - 0.1, floor + ctx.lineWidth);
      ctx.lineTo(halfW + 0.1, floor + ctx.lineWidth);
      ctx.stroke();
      if (subject === 'ships') drawEdge(ctx, { ...g, ground: g.ground }, 'waves', floor - tall * 0.07, tall * 0.12, -halfW - 0.1, halfW + 0.1);

      const count = Math.ceil(halfW / step) + 2;
      for (let k = -count; k <= count; k++) {
        const x = (k + slide) * step;
        if (!seen(x, floor - tall / 2, step * 0.75 + 0.05)) continue;
        const own = place(9, i, k);
        const extra = own();
        ctx.save();
        ctx.translate(x, floor);
        ctx.scale(s * dir, s);
        const nth = wrapIndex(k * dir + shuffle, 12);
        if (subject === 'chariots') drawChariot(ctx, g, own, nth);
        else if (subject === 'ships') drawShip(ctx, g, own, nth);
        else if (subject === 'runners') drawRunner(ctx, g, own, nth);
        else if (subject === 'dancers') drawDancer(ctx, g, own, nth, pitch * loose);
        else if (subject === 'lions') {
          if (nth % 2) ctx.scale(-1, 1);
          drawLion(ctx, g, own, nth);
        } else {
          if (extra < 0.4) ctx.scale(-1, 1);
          drawOwl(ctx, g, own, nth);
        }
        ctx.restore();
        // Rosettes and sprigs in the gaps, as the old painters did
        const mote = place(10, i, k);
        const [kind, size, high] = [mote(), mote(), mote()];
        if (subject === 'dancers' || subject === 'ships') continue;
        ctx.save();
        ctx.translate(x + step * 0.5, floor);
        ctx.scale(s, s);
        if (subject === 'owls' || (subject === 'lions' && kind < 0.5)) {
          ctx.scale(0.62, 0.62 + size * 0.2);
          drawSprig(ctx, g, kind < 0.5 ? 1 : -1);
        } else if (figures > 0.42) {
          ctx.translate(0, subject === 'runners' ? -0.94 + high * 0.08 : -0.82 - high * 0.1);
          drawRosette(ctx, g, 0.05 + size * 0.02);
        }
        ctx.restore();
      }
    };

    const drawBorder = (i: number, top: number, h: number) => {
      const kind = EDGES[wrapIndex(i + edgeShift, EDGES.length)];
      const g = i % 2 ? { ...white, wine: white.wine } : { ...black, ground: bg === dark ? clay : bg };
      const own = g.ground === light || g.ground === clay ? g : white;
      drawEdge(ctx, own, kind, top + h * 0.14, h * 0.72, -halfW - 0.1, halfW + 0.1);
      ctx.fillStyle = own.ground;
      ctx.fillRect(-halfW - 0.1, top - 0.001, halfW * 2 + 0.2, h * 0.145);
      ctx.fillRect(-halfW - 0.1, top + h * 0.855, halfW * 2 + 0.2, h * 0.146);
      ctx.fillStyle = own.fig;
      const rule = Math.max(h * 0.07, thin);
      ctx.fillRect(-halfW - 0.1, top, halfW * 2 + 0.2, rule);
      ctx.fillRect(-halfW - 0.1, top + h - rule, halfW * 2 + 0.2, rule);
    };

    let y = lift - heightOf(0) / 2;
    for (let i = 0; y < halfH; i++) {
      drawBand(i, y, heightOf(i));
      y += heightOf(i);
      drawBorder(i, y, edgeOf(i));
      y += edgeOf(i);
    }
    y = lift - heightOf(0) / 2;
    for (let i = -1; y > -halfH; i--) {
      y -= edgeOf(i);
      drawBorder(i, y, edgeOf(i));
      y -= heightOf(i);
      drawBand(i, y, heightOf(i));
    }
    ctx.restore();
  },
};
