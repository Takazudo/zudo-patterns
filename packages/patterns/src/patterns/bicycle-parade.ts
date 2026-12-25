import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bikeSize', label: 'Bike Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bikeMix', label: 'Bike Types', min: 3, max: 8, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'cargo', label: 'Cargo', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  points.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.closePath();
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  points.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.stroke();
}

/** One smooth bend from the first point to the last. */
function bend(ctx: Ctx, color: string, width: number, [x0, y0]: Dot, [cx, cy]: Dot, [x1, y1]: Dot) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.quadraticCurveTo(cx, cy, x1, y1);
  ctx.stroke();
}

function rect(ctx: Ctx, color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
  ctx.fill();
}

// ── Bicycles: sizes in metres, the ground is y = 0, all of them ride to the right

interface Wheel {
  x: number;
  r: number;
  tyre?: number;
}

type Tube = readonly [Dot, Dot] | readonly [Dot, Dot, Dot];

interface Bike {
  wheels: readonly Wheel[];
  tubes: readonly Tube[];
  /** The handlebar in the colour of the metal parts. */
  bar: readonly Dot[];
  /** Where the hands hold it. */
  grips: readonly Dot[];
  saddles: readonly Dot[];
  cranks: readonly Dot[];
  /** The wheel that the chain drives, or none when the cranks sit on the wheel. */
  drive: Wheel | null;
  /** How far the rider leans forward. */
  lean: number;
  /** Reach of the bicycle to the back and to the front. */
  span: Dot;
  basket: Dot | null;
  rack: Dot | null;
  rider: boolean;
  guards: boolean;
}

const KINDS = ['city', 'racer', 'penny', 'cargo', 'tandem', 'folder', 'trike', 'cruiser'] as const;
type Kind = (typeof KINDS)[number];

const BIKES: Record<Kind, Bike> = {
  // Low, curved frame that is easy to step through.
  city: {
    wheels: [{ x: -0.53, r: 0.34 }, { x: 0.53, r: 0.34 }],
    tubes: [
      [[-0.05, -0.29], [-0.25, -0.92]],
      [[-0.05, -0.29], [-0.53, -0.34]],
      [[-0.185, -0.72], [-0.53, -0.34]],
      [[0.385, -0.74], [0.16, -0.36], [-0.05, -0.29]],
      [[0.365, -0.84], [0.13, -0.5], [-0.12, -0.5]],
      [[0.34, -0.96], [0.4, -0.7]],
      [[0.4, -0.7], [0.45, -0.46], [0.53, -0.34]],
    ],
    bar: [[0.34, -0.94], [0.32, -1.06], [0.3, -1.08], [0.14, -1.03]],
    grips: [[0.16, -1.035]],
    saddles: [[-0.27, -0.97]],
    cranks: [[-0.05, -0.29]],
    drive: { x: -0.53, r: 0.34 },
    lean: 0.08,
    span: [-0.88, 0.9],
    basket: [0.58, -0.76],
    rack: [-0.56, -0.74],
    rider: true,
    guards: true,
  },
  // Diamond frame, thin tyres and a dropped bar.
  racer: {
    wheels: [{ x: -0.5, r: 0.34, tyre: 0.026 }, { x: 0.5, r: 0.34, tyre: 0.026 }],
    tubes: [
      [[-0.08, -0.28], [-0.23, -0.92]],
      [[-0.08, -0.28], [-0.5, -0.34]],
      [[-0.21, -0.83], [-0.5, -0.34]],
      [[-0.21, -0.83], [0.325, -0.86]],
      [[-0.08, -0.28], [0.355, -0.74]],
      [[0.32, -0.9], [0.36, -0.7]],
      [[0.36, -0.7], [0.41, -0.46], [0.5, -0.34]],
    ],
    bar: [[0.32, -0.9], [0.41, -0.94], [0.5, -0.935], [0.555, -0.89], [0.55, -0.8], [0.5, -0.75], [0.42, -0.745]],
    grips: [[0.52, -0.92]],
    saddles: [[-0.24, -0.98]],
    cranks: [[-0.08, -0.28]],
    drive: { x: -0.5, r: 0.34 },
    lean: 0.37,
    span: [-0.85, 0.86],
    basket: null,
    rack: null,
    rider: true,
    guards: false,
  },
  // A tall front wheel with the cranks on its hub and a small wheel behind.
  penny: {
    wheels: [{ x: -0.66, r: 0.2, tyre: 0.028 }, { x: 0.24, r: 0.66, tyre: 0.028 }],
    tubes: [
      [[0.15, -1.44], [-0.6, -1.24], [-0.66, -0.2]],
      [[0.16, -1.44], [0.24, -0.66]],
    ],
    bar: [[0.16, -1.44], [0.19, -1.53], [0.3, -1.52], [0.33, -1.46]],
    grips: [[0.32, -1.48]],
    saddles: [[-0.06, -1.47]],
    cranks: [[0.24, -0.66]],
    drive: null,
    lean: 0.1,
    span: [-0.88, 0.92],
    basket: null,
    rack: null,
    rider: false,
    guards: false,
  },
  // A long bicycle with a box between the bar and a small front wheel.
  cargo: {
    wheels: [{ x: -0.95, r: 0.34 }, { x: 0.93, r: 0.24 }],
    tubes: [
      [[-0.48, -0.29], [-0.66, -0.92]],
      [[-0.48, -0.29], [-0.95, -0.34]],
      [[-0.62, -0.76], [-0.95, -0.34]],
      [[-0.61, -0.72], [-0.1, -0.8]],
      [[-0.48, -0.29], [-0.08, -0.66]],
      [[-0.12, -0.95], [-0.05, -0.55]],
      [[-0.48, -0.29], [-0.05, -0.2], [0.66, -0.22]],
      [[-0.05, -0.55], [-0.04, -0.3], [0.02, -0.215]],
      [[0.66, -0.22], [0.84, -0.26], [0.84, -0.56]],
      [[0.84, -0.56], [0.88, -0.36], [0.93, -0.24]],
    ],
    bar: [[-0.12, -0.94], [-0.14, -1.06], [-0.17, -1.08], [-0.33, -1.03]],
    grips: [[-0.31, -1.035]],
    saddles: [[-0.68, -0.97]],
    cranks: [[-0.48, -0.29]],
    drive: { x: -0.95, r: 0.34 },
    lean: 0.08,
    span: [-1.3, 1.18],
    basket: null,
    rack: null,
    rider: true,
    guards: true,
  },
  // Two saddles, two bars and two pairs of cranks on one long frame.
  tandem: {
    wheels: [{ x: -0.9, r: 0.34 }, { x: 0.9, r: 0.34 }],
    tubes: [
      [[-0.44, -0.29], [-0.62, -0.92]],
      [[0.3, -0.29], [0.12, -0.92]],
      [[-0.44, -0.29], [-0.9, -0.34]],
      [[-0.59, -0.8], [-0.9, -0.34]],
      [[-0.59, -0.8], [0.73, -0.87]],
      [[-0.44, -0.29], [0.3, -0.29]],
      [[0.15, -0.81], [-0.44, -0.29]],
      [[0.3, -0.29], [0.755, -0.74]],
      [[0.72, -0.95], [0.765, -0.7]],
      [[0.765, -0.7], [0.81, -0.46], [0.9, -0.34]],
    ],
    bar: [[0.72, -0.94], [0.7, -1.06], [0.68, -1.08], [0.53, -1.03]],
    grips: [[-0.22, -1.03], [0.55, -1.035]],
    saddles: [[-0.64, -0.97], [0.1, -0.97]],
    cranks: [[-0.44, -0.29], [0.3, -0.29]],
    drive: { x: -0.9, r: 0.34 },
    lean: 0.09,
    span: [-1.25, 1.25],
    basket: null,
    rack: [-0.94, -0.74],
    rider: true,
    guards: true,
  },
  // Small wheels, one thick beam and long posts.
  folder: {
    wheels: [{ x: -0.47, r: 0.21 }, { x: 0.47, r: 0.21 }],
    tubes: [
      [[-0.07, -0.27], [-0.27, -0.92]],
      [[-0.07, -0.27], [-0.47, -0.21]],
      [[-0.155, -0.52], [-0.47, -0.21]],
      [[-0.12, -0.42], [0.12, -0.44], [0.36, -0.52]],
      [[0.3, -0.98], [0.375, -0.42]],
      [[0.375, -0.42], [0.4, -0.3], [0.47, -0.21]],
    ],
    bar: [[0.3, -0.96], [0.29, -1.05], [0.2, -1.06], [0.13, -1.03]],
    grips: [[0.15, -1.035]],
    saddles: [[-0.29, -0.97]],
    cranks: [[-0.07, -0.27]],
    drive: { x: -0.47, r: 0.21 },
    lean: 0.1,
    span: [-0.72, 0.72],
    basket: [0.52, -0.56],
    rack: [-0.52, -0.5],
    rider: true,
    guards: true,
  },
  // A stand on two wheels in front, pushed by one wheel behind.
  trike: {
    wheels: [{ x: -0.72, r: 0.34 }, { x: 0.62, r: 0.29 }],
    tubes: [
      [[-0.26, -0.29], [-0.44, -0.92]],
      [[-0.26, -0.29], [-0.72, -0.34]],
      [[-0.38, -0.72], [-0.72, -0.34]],
      [[-0.26, -0.29], [0.02, -0.4], [0.2, -0.44]],
      [[-0.36, -0.62], [-0.05, -0.62], [0.2, -0.56]],
    ],
    bar: [[0.2, -0.88], [0.08, -0.98], [-0.08, -1.0]],
    grips: [[-0.06, -1.0]],
    saddles: [[-0.46, -0.97]],
    cranks: [[-0.26, -0.29]],
    drive: { x: -0.72, r: 0.34 },
    lean: 0.08,
    span: [-1.08, 1.12],
    basket: null,
    rack: null,
    rider: true,
    guards: true,
  },
  // Fat tyres, swept tubes and a small trailer.
  cruiser: {
    wheels: [{ x: 0.12, r: 0.34, tyre: 0.07 }, { x: 1.18, r: 0.34, tyre: 0.07 }, { x: -0.95, r: 0.22 }],
    tubes: [
      [[0.58, -0.29], [0.4, -0.84]],
      [[0.58, -0.29], [0.12, -0.34]],
      [[0.44, -0.72], [0.2, -0.66], [0.12, -0.34]],
      [[0.44, -0.72], [0.76, -0.92], [0.98, -0.82]],
      [[0.47, -0.6], [0.74, -0.76], [1.0, -0.72]],
      [[0.58, -0.29], [0.86, -0.4], [1.02, -0.68]],
      [[0.96, -0.94], [1.04, -0.64]],
      [[1.04, -0.64], [1.09, -0.44], [1.18, -0.34]],
    ],
    bar: [[0.96, -0.92], [0.94, -1.08], [0.9, -1.12], [0.7, -1.04]],
    grips: [[0.72, -1.045]],
    saddles: [[0.38, -0.9]],
    cranks: [[0.58, -0.29]],
    drive: { x: 0.12, r: 0.34 },
    lean: 0.02,
    span: [-1.48, 1.54],
    basket: null,
    rack: null,
    rider: true,
    guards: true,
  },
};

interface Paint {
  frame: string;
  second: string;
  third: string;
  /** Tyres, cranks and the bar. */
  metal: string;
  rim: string;
  saddle: string;
  /** Colour behind the bicycle. */
  halo: string;
  spoke: string;
}

function drawWheel(ctx: Ctx, { x, r, tyre = 0.042 }: Wheel, { metal, rim, spoke, halo }: Paint, turn: number, px: number) {
  const y = -r;
  const count = r / px < 13 ? 6 : r > 0.5 ? 20 : r < 0.25 ? 10 : 14;
  ctx.lineCap = 'butt';
  ctx.strokeStyle = spoke;
  ctx.lineWidth = Math.max(0.007, px * 0.7);
  ctx.beginPath();
  for (let i = 0; i < count; i++) {
    // Each spoke leaves the hub at a slant, as on a real wheel.
    const angle = turn + (i / count) * TAU;
    const hub = angle + (i % 2 ? 1 : -1) * 1.1;
    ctx.moveTo(x + Math.cos(hub) * 0.03, y + Math.sin(hub) * 0.03);
    ctx.lineTo(x + Math.cos(angle) * (r - tyre), y + Math.sin(angle) * (r - tyre));
  }
  ctx.stroke();
  for (const [color, width, inset] of [[halo, tyre * 1.9, tyre / 2], [metal, Math.max(tyre, px * 1.1), tyre / 2], [rim, Math.max(tyre * 0.42, px * 0.7), tyre * 1.22]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.arc(x, y, r - inset, 0, TAU);
    ctx.stroke();
  }
  disc(ctx, metal, x, y, 0.038);
  disc(ctx, rim, x, y, 0.017);
}

function drawTubes(ctx: Ctx, tubes: readonly Tube[], width: number, color: string) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const tube of tubes) {
    ctx.moveTo(...tube[0]);
    if (tube.length === 2) ctx.lineTo(...tube[1]);
    else ctx.quadraticCurveTo(...tube[1], ...tube[2]);
  }
  ctx.stroke();
}

interface Person {
  skin: string;
  hair: string;
  shirt: string;
  sleeve: string;
  legs: string;
  farLeg: string;
  shoe: string;
  hat: string;
  scarf: string;
}

/** The middle joint of a limb with two bones. `way` tells to which side it folds. */
function joint([x0, y0]: Dot, [x1, y1]: Dot, a: number, b: number, way: 1 | -1): Dot {
  const d = Math.min(Math.hypot(x1 - x0, y1 - y0), (a + b) * 0.999);
  const along = (a * a - b * b + d * d) / (2 * d);
  const out = Math.sqrt(Math.max(0, a * a - along * along)) * way;
  const [ux, uy] = [(x1 - x0) / Math.hypot(x1 - x0, y1 - y0), (y1 - y0) / Math.hypot(x1 - x0, y1 - y0)];
  return [x0 + ux * along - uy * out, y0 + uy * along + ux * out];
}

const pedalAt = ([x, y]: Dot, angle: number, arm = 0.165): Dot => [x + Math.cos(angle) * arm, y + Math.sin(angle) * arm];

function drawLeg(ctx: Ctx, saddle: Dot, pedal: Dot, color: string, shoe: string, halo: string) {
  const hip: Dot = [saddle[0] + 0.03, saddle[1] - 0.05];
  const foot: Dot = [pedal[0] - 0.02, pedal[1] - 0.05];
  const knee = joint(hip, foot, 0.46, 0.46, -1);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  line(ctx, halo, 0.17, [hip, knee, foot]);
  line(ctx, color, 0.135, [hip, knee]);
  line(ctx, color, 0.105, [knee, foot]);
  line(ctx, shoe, 0.075, [[foot[0] - 0.03, foot[1] + 0.02], [foot[0] + 0.12, foot[1] + 0.03]]);
}

function drawRiderTop(ctx: Ctx, saddle: Dot, grip: Dot, lean: number, person: Person, style: number, halo: string) {
  const { skin, hair, shirt, sleeve, hat, scarf } = person;
  const hip: Dot = [saddle[0] + 0.01, saddle[1] - 0.06];
  const tall = 0.53;
  const shoulder: Dot = [hip[0] + lean, hip[1] - Math.sqrt(tall * tall - lean * lean)];
  const [sx, sy] = shoulder;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  line(ctx, halo, 0.31, [hip, [mix(hip[0], sx, 0.9), mix(hip[1], sy, 0.9)]]);
  line(ctx, shirt, 0.235, [[hip[0], hip[1] - 0.03], [mix(hip[0], sx, 0.86), mix(hip[1], sy, 0.86)]]);
  const head: Dot = [sx + 0.05 + lean * 0.24, sy - 0.2 + lean * 0.12];
  const [hx, hy] = head;
  if (style < 0.42) {
    // A scarf that flies behind.
    ctx.fillStyle = scarf;
    ctx.beginPath();
    ctx.moveTo(sx - 0.02, sy - 0.1);
    ctx.quadraticCurveTo(sx - 0.24, sy - 0.2, sx - 0.44, sy - 0.06);
    ctx.lineTo(sx - 0.42, sy + 0.05);
    ctx.quadraticCurveTo(sx - 0.24, sy - 0.08, sx, sy);
    ctx.fill();
  }
  line(ctx, skin, 0.085, [[sx + 0.02, sy - 0.02], [hx - 0.01, hy + 0.04]]);
  line(ctx, style < 0.42 ? scarf : sleeve, 0.075, [[sx - 0.045, sy - 0.04], [sx + 0.075, sy - 0.05]]);
  disc(ctx, halo, hx, hy, 0.155);
  if (style > 0.7) disc(ctx, hair, hx - 0.115, hy + 0.045, 0.075, 0.09);
  disc(ctx, skin, hx, hy, 0.12, 0.125);
  poly(ctx, skin, [[hx + 0.1, hy - 0.03], [hx + 0.155, hy + 0.025], [hx + 0.1, hy + 0.04]]);
  ctx.fillStyle = hair;
  ctx.beginPath();
  ctx.arc(hx - 0.005, hy - 0.008, 0.132, Math.PI * 0.72, Math.PI * 1.84);
  ctx.quadraticCurveTo(hx - 0.01, hy - 0.06, hx - 0.05, hy + 0.08);
  ctx.fill();
  if (style < 0.3 || style > 0.62) {
    // A helmet or a cap.
    ctx.fillStyle = hat;
    ctx.beginPath();
    ctx.arc(hx - 0.005, hy - 0.035, 0.145, Math.PI * 0.98, Math.PI * 2.02);
    ctx.fill();
    line(ctx, hat, 0.03, [[hx + 0.1, hy - 0.035], [hx + 0.185, hy - 0.025]]);
  }
  disc(ctx, hair, hx + 0.065, hy - 0.004, 0.015, 0.02);
  const start: Dot = [mix(hip[0], sx, 0.9), mix(hip[1], sy, 0.9)];
  const elbow = joint(start, grip, 0.31, 0.31, 1);
  line(ctx, sleeve, 0.09, [start, elbow, [mix(elbow[0], grip[0], 0.82), mix(elbow[1], grip[1], 0.82)]]);
  disc(ctx, skin, grip[0], grip[1], 0.05);
}

// ── Cargo ────────────────────────────────────────────────────────────────────

/** A dog that looks over the rim of a basket. The rim is y = 0. */
function drawPassengerDog(ctx: Ctx, coat: string, ear: string, dark: string, scarf: string) {
  ctx.lineCap = 'round';
  line(ctx, coat, 0.15, [[-0.02, 0.05], [0.0, -0.14]]);
  line(ctx, scarf, 0.055, [[-0.07, -0.07], [0.08, -0.06]]);
  disc(ctx, coat, 0.01, -0.2, 0.1, 0.09);
  rect(ctx, coat, 0.03, -0.215, 0.145, 0.075, 0.035);
  disc(ctx, dark, 0.17, -0.2, 0.021);
  disc(ctx, dark, 0.055, -0.225, 0.014);
  ctx.fillStyle = ear;
  ctx.beginPath();
  ctx.ellipse(-0.06, -0.19, 0.04, 0.085, 0.25, 0, TAU);
  ctx.fill();
}

function drawBouquet(ctx: Ctx, width: number, leaf: string, colors: readonly string[], heart: string, own: readonly number[]) {
  ctx.lineCap = 'round';
  const count = 6;
  for (let i = 0; i < count; i++) {
    const t = (i + 0.5) / count - 0.5;
    const [x, y] = [t * width * 1.25, -0.1 - own[i % own.length] * 0.13 - (0.25 - t * t) * 0.2];
    bend(ctx, leaf, 0.022, [t * width * 0.6, 0.02], [t * width * 0.8, y * 0.5], [x, y]);
    ctx.fillStyle = leaf;
    ctx.beginPath();
    ctx.ellipse(t * width * 0.9 + 0.03, y * 0.45, 0.05, 0.022, -0.7, 0, TAU);
    ctx.fill();
    const color = colors[(i + Math.floor(own[0] * 7)) % colors.length];
    for (let q = 0; q < 5; q++) disc(ctx, color, x + Math.cos((q / 5) * TAU) * 0.034, y + Math.sin((q / 5) * TAU) * 0.034, 0.031);
    disc(ctx, heart, x, y, 0.022);
  }
}

function drawLoad(ctx: Ctx, width: number, tones: { leaf: string; colors: readonly string[]; pale: string; ink: string; warm: string }, own: readonly number[]) {
  const { leaf, colors, pale, ink, warm } = tones;
  if (own[0] < 0.36) {
    const coat = pick([pale, lerpColor(warm, ink, 0.2), lerpColor(ink, pale, 0.25)], own[1]);
    drawPassengerDog(ctx, coat, lerpColor(coat, ink, 0.4), ink, pick(colors, own[2]));
  } else if (own[0] < 0.74) {
    drawBouquet(ctx, width, leaf, colors, warm, own.slice(1));
  } else {
    // Bread, leek and a parcel.
    ctx.lineCap = 'round';
    line(ctx, lerpColor(warm, pale, 0.25), 0.075, [[-width * 0.22, 0.02], [-width * 0.34, -0.3]]);
    line(ctx, lerpColor(warm, pale, 0.25), 0.075, [[-width * 0.05, 0.02], [-width * 0.12, -0.34]]);
    for (const dx of [0.1, 0.2, 0.3]) line(ctx, leaf, 0.035, [[width * 0.12, 0.02], [width * dx, -0.24]]);
    rect(ctx, pick(colors, own[2]), width * 0.12, -0.13, width * 0.34, 0.16, 0.015);
  }
}

function drawBasket(ctx: Ctx, width: number, high: number, color: string, weave: string, halo: string) {
  const body: Dot[] = [[-width / 2, 0], [width / 2, 0], [width * 0.4, high], [-width * 0.4, high]];
  ctx.lineJoin = 'round';
  line(ctx, halo, 0.06, [...body, body[0]]);
  poly(ctx, color, body);
  ctx.lineCap = 'butt';
  for (const t of [0.36, 0.68]) line(ctx, weave, 0.02, [[-width * mix(0.5, 0.4, t), high * t], [width * mix(0.5, 0.4, t), high * t]]);
  for (let i = 1; i < 5; i++) line(ctx, weave, 0.016, [[mix(-0.5, 0.5, i / 5) * width, 0], [mix(-0.4, 0.4, i / 5) * width, high]]);
  ctx.lineCap = 'round';
  line(ctx, weave, 0.045, [[-width * 0.5, 0], [width * 0.5, 0]]);
}

/** A dog that runs along, standing on the origin. */
function drawRunningDog(ctx: Ctx, coat: string, ear: string, dark: string, collar: string, low: boolean) {
  const lift = low ? 0.16 : 0.27;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  line(ctx, ear, 0.06, [[-0.2, -lift], [-0.33, -lift * 0.5], [-0.42, -0.03]]);
  line(ctx, ear, 0.06, [[0.18, -lift], [0.32, -lift * 0.55], [0.4, -0.02]]);
  bend(ctx, coat, 0.045, [-0.28, -lift - 0.08], [-0.42, -lift - 0.1], [-0.46, -lift - 0.26]);
  rect(ctx, coat, -0.32, -lift - 0.13, 0.62, 0.17, 0.085);
  line(ctx, coat, 0.065, [[-0.23, -lift], [-0.3, -lift * 0.45], [-0.18, -0.02]]);
  line(ctx, coat, 0.065, [[0.22, -lift], [0.2, -lift * 0.45], [0.1, -0.04]]);
  line(ctx, coat, 0.12, [[0.24, -lift - 0.05], [0.33, -lift - 0.2]]);
  line(ctx, collar, 0.04, [[0.235, -lift - 0.14], [0.34, -lift - 0.09]]);
  disc(ctx, coat, 0.36, -lift - 0.24, 0.092, 0.08);
  rect(ctx, coat, 0.38, -lift - 0.255, 0.135, 0.068, 0.03);
  disc(ctx, dark, 0.51, -lift - 0.24, 0.02);
  disc(ctx, dark, 0.4, -lift - 0.265, 0.013);
  ctx.fillStyle = ear;
  ctx.beginPath();
  ctx.ellipse(0.29, -lift - 0.22, 0.04, 0.085, 0.6, 0, TAU);
  ctx.fill();
}

// scheme-mode: semantic — frames, clothes and flowers in foreground colours, the ground as tints on bg
export const bicycleParade: PatternGenerator = {
  name: 'bicycle-parade',
  displayName: 'Bicycle Parade',
  description:
    'A loose parade of bicycles seen from the side: city bike, racer, cargo bike, tandem, penny-farthing, folding bike, tricycle stand and cruiser with a trailer, with baskets, flowers, dogs and riders on uneven ground.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bikeSize = getParam(options, paramDefs, 'bikeSize');
    const bikeMix = getParam(options, paramDefs, 'bikeMix');
    const cargo = getParam(options, paramDefs, 'cargo');
    const granularity = getParam(options, paramDefs, 'granularity');

    const unit = Math.min(width, height) / granularity;
    const place = forkPlaces(rand);
    const scene = rolls(forkRand(rand), 24);

    // ── Colours ──
    const all = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [all[0], all[all.length - 1]];
    const night = contrastRatio(bg, '#000000') < contrastRatio(bg, '#ffffff');
    const chroma = (color: string) => Math.max(...hexToRgb(color)) - Math.min(...hexToRgb(color));
    const seen = fgColors.filter((color) => contrastRatio(color, bg) >= 1.7);
    const base = seen.length > 0 ? seen : [night ? pale : ink];
    const single = new Set(base).size < 2;
    const lively = [...base].sort((p, q) => chroma(q) - chroma(p)).filter((color, i, list) => i < Math.max(2, list.length - 1));
    const colors = single ? [base[0], lerpColor(base[0], bg, 0.34)] : lively;
    const metal = contrastingColor(bg, [night ? pale : ink, night ? ink : pale], 3);
    const leaf = nearestHue(colors, 135);
    const warm = nearestHue(colors, 42);
    const lands = [0.13, 0.22, 0.16, 0.26].map((share, i) => lerpColor(bg, colors[(i * 2 + Math.floor(scene[0] * colors.length)) % colors.length], share));
    const skins = hasWarmth([bg, ...fgColors]) ? ['#f2c8a2', '#d79a6b', '#9a6241', '#6b4430'] : [lerpColor(pale, base[0], 0.2)];
    const load = { leaf, colors, pale, ink, warm };

    // ── Rows: a big one and a small one by turns ──
    const [BIG, SMALL] = [0.262 * bikeSize, 0.186 * bikeSize];
    const [bigStep, smallStep] = [1.98 * BIG + 0.015, 1.98 * SMALL + 0.025];
    const period = bigStep + smallStep;
    const start = 0.5 - smallStep - 0.03;
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const order = KINDS.map((kind, i) => ({ kind, key: scene[2 + i] }))
      .sort((p, q) => p.key - q.key)
      .map(({ kind }) => kind);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.fillStyle = lands[3];
    ctx.fillRect(-halfW, -halfH, halfW * 2, halfH * 2);

    const drawBike = (kind: Kind, own: readonly number[], halo: string, m: number) => {
      const bike = BIKES[kind];
      const px = 1 / (unit * m);
      const frames = colors.filter((color) => contrastRatio(color, halo) >= 1.45);
      const frame = pick(frames.length > 0 ? frames : colors, own[0]);
      const second = pick(withoutColor(colors, frame), own[1]);
      const paint: Paint = {
        frame,
        second,
        third: pick(withoutColor([...colors, pale], second), own[2]),
        metal,
        rim: lerpColor(halo, metal, 0.42),
        saddle: contrastingColor(frame, [lerpColor(warm, ink, 0.4), metal], 1.2),
        halo,
        spoke: lerpColor(halo, metal, 0.6),
      };
      const turn = own[3] * TAU;
      const pedalTurn = mix(-0.5, 1.2, own[4]);
      const thick = kind === 'racer' ? 0.042 : kind === 'folder' ? 0.062 : 0.052;
      const loaded = own[5] < cargo;
      const riders = bike.rider && own[6] < 0.52;
      const person = (roll: readonly number[]): Person => {
        const shirt = pick(withoutColor([...colors, pale], frame), roll[0]);
        const trousers = [lerpColor(ink, leaf, 0.3), lerpColor(ink, warm, 0.3), ink, second, metal].filter((color) => contrastRatio(color, shirt) >= 1.5 && contrastRatio(color, halo) >= 1.6);
        const legs = trousers.length > 0 ? pick(trousers, roll[1]) : metal;
        return {
          skin: pick(skins, roll[2]),
          hair: pick([ink, lerpColor(ink, warm, 0.42), lerpColor(ink, pale, 0.12)], roll[3]),
          shirt: contrastRatio(shirt, halo) < 1.15 ? second : shirt,
          sleeve: lerpColor(shirt, ink, 0.16),
          legs,
          farLeg: lerpColor(legs, halo, 0.34),
          shoe: contrastingColor(legs, [pale, metal, frame], 1.4),
          hat: pick(withoutColor(colors, shirt), roll[4]),
          scarf: contrastingColor(shirt, [pick(colors, roll[5]), ...colors, pale], 1.3),
        };
      };
      const people = bike.saddles.map((_, i) => person(rolls(place(11, Math.floor(own[7] * 1e6), i), 7)));

      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (kind === 'cruiser') line(ctx, metal, 0.03, [[0.12, -0.34], [-0.2, -0.3], [-0.52, -0.3]]);
      bike.wheels.forEach((wheel, i) => drawWheel(ctx, wheel, paint, turn + i, px));
      if (bike.guards) {
        for (const wheel of bike.wheels.slice(0, 2)) {
          if (kind === 'trike' && wheel.x > 0) continue;
          ctx.strokeStyle = second;
          ctx.lineWidth = 0.034;
          ctx.beginPath();
          ctx.arc(wheel.x, -wheel.r, wheel.r + 0.042, Math.PI * (wheel.x === bike.drive?.x ? 1.0 : 1.12), Math.PI * (wheel.x === bike.drive?.x ? 1.68 : 1.72));
          ctx.stroke();
        }
      }
      // The far leg, the far crank and the chain stand behind the frame.
      if (riders) bike.saddles.forEach((saddle, i) => drawLeg(ctx, saddle, pedalAt(bike.cranks[i], pedalTurn + Math.PI), people[i].farLeg, people[i].farLeg, halo));
      for (const crank of bike.cranks) {
        const far = pedalAt(crank, pedalTurn + Math.PI);
        line(ctx, paint.spoke, 0.03, [crank, far]);
        line(ctx, paint.spoke, 0.045, [[far[0] - 0.05, far[1]], [far[0] + 0.05, far[1]]]);
      }
      const { drive } = bike;
      if (drive) {
        const [cx, cy] = bike.cranks[0];
        for (const [a, b] of [[-0.082, -0.04], [0.082, 0.04]] as const) line(ctx, metal, Math.max(0.012, px * 0.8), [[cx, cy + a], [drive.x, -drive.r + b]]);
        if (bike.cranks.length > 1) for (const dy of [-0.075, 0.075]) line(ctx, metal, Math.max(0.012, px * 0.8), [[cx, cy + dy], [bike.cranks[1][0], cy + dy]]);
      }
      // The frame.
      drawTubes(ctx, bike.tubes, thick + 0.05, halo);
      drawTubes(ctx, bike.tubes, thick, frame);
      drawTubes(ctx, bike.tubes.slice(0, 1), thick * 0.5, lerpColor(frame, pale, 0.3));
      for (const wheel of bike.wheels) disc(ctx, metal, wheel.x, -wheel.r, 0.032);

      // Saddles on their posts.
      const drawSaddle = ([sx, sy]: Dot) => {
        line(ctx, metal, 0.03, [[sx + 0.012, sy + 0.05], [sx + 0.004, sy]]);
        ctx.fillStyle = paint.saddle;
        ctx.beginPath();
        ctx.moveTo(sx - 0.14, sy - 0.045);
        ctx.quadraticCurveTo(sx - 0.02, sy - 0.02, sx + 0.17, sy - 0.03);
        ctx.quadraticCurveTo(sx + 0.17, sy + 0.008, sx + 0.04, sy + 0.012);
        ctx.quadraticCurveTo(sx - 0.04, sy + 0.05, sx - 0.13, sy + 0.03);
        ctx.closePath();
        ctx.fill();
      };
      if (!riders) bike.saddles.forEach(drawSaddle);
      // The bar with its grip.
      line(ctx, halo, 0.075, bike.bar);
      line(ctx, metal, 0.032, bike.bar);
      if (kind === 'tandem') {
        line(ctx, metal, 0.032, [[0.12, -0.9], [0.0, -1.06], [-0.24, -1.03]]);
      }
      for (const [gx, gy] of bike.grips) if (kind !== 'racer') line(ctx, second, 0.052, [[gx - 0.05, gy + 0.012], [gx + 0.04, gy - 0.012]]);
      if (kind === 'city' || kind === 'cruiser' || kind === 'tandem') {
        const [lx, ly] = kind === 'city' ? [0.415, -0.88] : kind === 'tandem' ? [0.8, -0.88] : [1.05, -0.86];
        poly(ctx, metal, [[lx, ly - 0.03], [lx + 0.075, ly - 0.055], [lx + 0.075, ly + 0.055], [lx, ly + 0.03]]);
        disc(ctx, lerpColor(warm, pale, 0.4), lx + 0.08, ly, 0.02, 0.05);
      }

      // What the bicycle carries.
      const stuff = rolls(place(12, Math.floor(own[7] * 1e6)), 16);
      if (kind === 'cargo') {
        ctx.save();
        ctx.translate(0.4, -0.72);
        if (loaded) drawLoad(ctx, 0.62, load, [stuff[0], ...stuff.slice(1)]);
        ctx.translate(-0.24, 0.02);
        if (loaded && stuff[0] < 0.36) {
          ctx.translate(0.02, 0);
          drawBouquet(ctx, 0.26, leaf, colors, warm, stuff.slice(3));
        }
        ctx.restore();
        const box: Dot[] = [[0.02, -0.72], [0.82, -0.72], [0.72, -0.27], [0.08, -0.27]];
        line(ctx, halo, 0.07, [...box, box[0]]);
        poly(ctx, second, box);
        for (const t of [0.34, 0.67]) line(ctx, lerpColor(second, ink, 0.24), 0.018, [[mix(0.02, 0.08, t), mix(-0.72, -0.27, t)], [mix(0.82, 0.72, t), mix(-0.72, -0.27, t)]]);
        line(ctx, contrastingColor(second, [pale, ink], 1.6), 0.04, [[0.02, -0.72], [0.82, -0.72]]);
      } else if (kind === 'trike') {
        const trim = contrastingColor(second, [pale, ink], 1.6);
        // A parasol over the stand.
        line(ctx, metal, 0.03, [[0.62, -0.8], [0.62, -1.52]]);
        if (loaded) {
          ctx.save();
          ctx.translate(0.4, -0.88);
          drawBouquet(ctx, 0.34, leaf, colors, warm, stuff);
          ctx.translate(0.46, 0);
          drawBouquet(ctx, 0.3, leaf, colors, warm, stuff.slice(5));
          ctx.restore();
        }
        for (let i = 0; i < 6; i++) {
          const [a, b] = [mix(-0.5, 0.5, i / 6), mix(-0.5, 0.5, (i + 1) / 6)];
          ctx.fillStyle = i % 2 ? pale : second;
          ctx.beginPath();
          ctx.moveTo(0.62, -1.62);
          ctx.quadraticCurveTo(0.62 + a * 0.8, -1.56, 0.62 + a, -1.36);
          ctx.lineTo(0.62 + b, -1.36);
          ctx.quadraticCurveTo(0.62 + b * 0.8, -1.56, 0.62, -1.62);
          ctx.fill();
          ctx.beginPath();
          ctx.arc(0.62 + (a + b) / 2, -1.362, (b - a) / 2, 0, Math.PI);
          ctx.fill();
        }
        rect(ctx, halo, 0.14, -0.92, 0.96, 0.52, 0.06);
        rect(ctx, second, 0.18, -0.86, 0.88, 0.42, 0.04);
        rect(ctx, trim, 0.14, -0.9, 0.96, 0.055, 0.02);
        for (let i = 0; i < 4; i++) disc(ctx, trim, 0.31 + i * 0.205, -0.65, 0.05);
        drawWheel(ctx, bike.wheels[1], paint, turn, px);
      } else if (kind === 'cruiser') {
        // The trailer.
        ctx.save();
        ctx.translate(-0.94, -0.62);
        if (loaded) drawLoad(ctx, 0.6, load, stuff);
        ctx.restore();
        const tub: Dot[] = [[-1.4, -0.62], [-0.5, -0.62], [-0.58, -0.28], [-1.3, -0.28]];
        line(ctx, halo, 0.07, [...tub, tub[0]]);
        poly(ctx, second, tub);
        line(ctx, contrastingColor(second, [pale, ink], 1.6), 0.045, [[-1.4, -0.62], [-0.5, -0.62]]);
        drawWheel(ctx, bike.wheels[2], paint, turn, px);
        line(ctx, metal, 0.022, [[-1.32, -0.62], [-1.32, -1.24]]);
        poly(ctx, paint.third, [[-1.32, -1.24], [-1.66, -1.14], [-1.32, -1.03]]);
      } else if (kind === 'penny') {
        // A small step on the backbone.
        line(ctx, metal, 0.03, [[-0.62, -0.66], [-0.74, -0.66]]);
      } else if (kind === 'racer') {
        line(ctx, second, 0.07, [[0.07, -0.5], [0.17, -0.6]]);
        line(ctx, pale, 0.035, [[0.185, -0.615], [0.2, -0.63]]);
      }
      if (bike.basket && loaded) {
        const [bx, by] = bike.basket;
        ctx.save();
        ctx.translate(bx, by - 0.24);
        drawLoad(ctx, 0.34, load, stuff);
        drawBasket(ctx, 0.38, 0.25, lerpColor(warm, pale, 0.28), lerpColor(warm, ink, 0.34), halo);
        ctx.restore();
      }
      if (bike.rack) {
        const [rx, ry] = bike.rack;
        line(ctx, metal, 0.026, [[rx - 0.22, ry], [rx + 0.3, ry]]);
        line(ctx, metal, 0.02, [[rx - 0.12, ry], [bike.wheels[0].x, -bike.wheels[0].r]]);
        if (stuff[8] < cargo) {
          if (stuff[9] < 0.45) {
            rect(ctx, halo, rx - 0.21, ry - 0.02, 0.36, 0.34, 0.06);
            rect(ctx, paint.third, rx - 0.18, ry, 0.3, 0.29, [0.02, 0.02, 0.06, 0.06]);
            rect(ctx, lerpColor(paint.third, ink, 0.25), rx - 0.18, ry, 0.3, 0.1, [0.02, 0.02, 0.05, 0.05]);
          } else {
            rect(ctx, paint.third, rx - 0.17, ry - 0.21, 0.34, 0.2, 0.025);
            rect(ctx, contrastingColor(paint.third, [pale, ink], 1.6), rx - 0.02, ry - 0.21, 0.04, 0.2);
            if (stuff[10] < 0.5) rect(ctx, second, rx - 0.12, ry - 0.34, 0.24, 0.13, 0.02);
          }
        }
      }
      // Balloons tied to the frame of a bicycle without a rider.
      if (!riders && kind !== 'trike' && kind !== 'penny' && stuff[11] < cargo * 0.42) {
        const [sx, sy] = bike.saddles[0];
        [[-0.2, -0.52, 0.12], [0.04, -0.62, 0.13], [-0.08, -0.4, 0.11]].forEach(([dx, dy, r], i) => {
          bend(ctx, metal, Math.max(0.01, px * 0.7), [sx, sy + 0.02], [sx + dx * 0.3, sy + dy * 0.5], [sx + dx, sy + dy + r]);
          disc(ctx, colors[(i + Math.floor(stuff[12] * 6)) % colors.length], sx + dx, sy + dy, r, r * 1.14);
          disc(ctx, pale, sx + dx + r * 0.34, sy + dy - r * 0.42, r * 0.17);
        });
      }

      // The near crank, then the near side of the riders.
      for (const crank of bike.cranks) {
        disc(ctx, halo, crank[0], crank[1], 0.112);
        disc(ctx, metal, crank[0], crank[1], kind === 'penny' ? 0.055 : 0.092);
        if (kind !== 'penny') disc(ctx, second, crank[0], crank[1], 0.056);
        const near = pedalAt(crank, pedalTurn);
        line(ctx, metal, 0.036, [crank, near]);
        line(ctx, metal, 0.052, [[near[0] - 0.055, near[1]], [near[0] + 0.055, near[1]]]);
      }
      if (riders) {
        bike.saddles.forEach((saddle, i) => {
          const style = rolls(place(13, Math.floor(own[7] * 1e6), i), 1)[0];
          drawRiderTop(ctx, saddle, bike.grips[i], bike.lean, people[i], style, halo);
          drawSaddle(saddle);
          drawLeg(ctx, saddle, pedalAt(bike.cranks[i], pedalTurn), people[i].legs, people[i].shoe, halo);
        });
      }
    };

    for (let r = Math.floor((-halfH - start) / period) * 2 - 2; ; r++) {
      const big = ((r % 2) + 2) % 2 === 0;
      const level = start + Math.floor(r / 2) * period + (big ? 0 : smallStep);
      const m = big ? BIG : SMALL;
      if (level - 2 * m > halfH) break;
      const depth = big ? smallStep : bigStep;
      if (level + depth + 0.05 < -halfH) continue;
      const own = rolls(place(1, r), 8);
      const ground = (x: number) => level + 0.013 * Math.sin(x * 2.3 + own[0] * TAU) + 0.007 * Math.sin(x * 6.1 + own[1] * TAU);
      const land = lands[((r % 4) + 4) % 4];
      const behind = lands[(((r - 1) % 4) + 4) % 4];

      // The land below this row, with its uneven edge.
      const step = 0.03;
      const [from, to] = [Math.floor(-halfW / step) - 1, Math.ceil(halfW / step) + 1];
      const edge = Array.from({ length: to - from + 1 }, (_, i): Dot => [(from + i) * step, ground((from + i) * step)]);
      poly(ctx, land, [...edge, [to * step, level + depth + 0.06], [from * step, level + depth + 0.06]]);

      // Grass and flowers behind the bicycles.
      const herbs = m * 0.42;
      for (let i = Math.floor((-halfW - herbs) / herbs); i <= Math.ceil((halfW + herbs) / herbs); i++) {
        const mine = rolls(place(2, r, i), 8);
        const x = (i + mine[0]) * herbs;
        ctx.save();
        ctx.translate(x, ground(x) + 0.003);
        ctx.scale(m, m);
        ctx.lineCap = 'round';
        const green = lerpColor(behind, leaf, single ? 0.5 : 0.72);
        if (mine[1] < 0.42) {
          const tall = mix(0.2, 0.5, mine[2]);
          bend(ctx, green, 0.024, [0, 0], [0.01, -tall * 0.6], [(mine[3] - 0.5) * 0.12, -tall]);
          for (const way of [-1, 1]) {
            ctx.fillStyle = green;
            ctx.beginPath();
            ctx.ellipse(way * 0.055, -tall * 0.36, 0.065, 0.022, way * -0.6, 0, TAU);
            ctx.fill();
          }
          const petal = lerpColor(behind, pick(colors, mine[4]), 0.85);
          for (let q = 0; q < 5; q++) disc(ctx, petal, (mine[3] - 0.5) * 0.12 + Math.cos((q / 5) * TAU) * 0.044, -tall + Math.sin((q / 5) * TAU) * 0.044, 0.036);
          disc(ctx, pale, (mine[3] - 0.5) * 0.12, -tall, 0.026);
        } else {
          for (const [dx, h] of [[-0.07, 0.13], [0, 0.21], [0.07, 0.15]] as const) bend(ctx, green, 0.024, [dx * 0.4, 0], [dx * 0.5, -h * 0.6], [dx * 1.4, -h * mix(0.7, 1.3, mine[2])]);
        }
        ctx.restore();
      }
      ctx.lineJoin = 'round';
      line(ctx, metal, Math.max(0.0055, 1.1 / unit), edge);

      // Bicycles stand in line from the middle outwards, each with its own length.
      const slotAt = (i: number) => {
        const mine = rolls(place(3, r, i), 12);
        const kind = order[(((i + Math.floor(r / 2) * 5 + (big ? 0 : 3)) % bikeMix) + bikeMix) % bikeMix];
        const dog = mine[8] < 0.34 * cargo + 0.06;
        const [back, front] = BIKES[kind].span;
        return { mine, kind, dog, back, front, gap: mix(0.16, 0.34, mine[9]) + (dog ? 1.02 : 0) };
      };
      const put = (i: number, x: number, slot: ReturnType<typeof slotAt>) => {
        if (x + slot.front * m < -halfW - m * 1.2 || x + slot.back * m > halfW + m * 0.4) return;
        const slope = (ground(x + 0.5 * m) - ground(x - 0.5 * m)) / m;
        ctx.save();
        ctx.translate(x, (ground(x + 0.5 * m) + ground(x - 0.5 * m)) / 2 - 0.004);
        ctx.rotate(Math.atan(slope));
        ctx.scale(m, m);
        drawBike(slot.kind, slot.mine, behind, m);
        ctx.restore();
        if (slot.dog) {
          const dx = x + (slot.front + 0.6) * m;
          const [coatRoll, collarRoll, shape] = rolls(place(4, r, i), 3);
          const coat = contrastingColor(behind, [pick([pale, lerpColor(warm, ink, 0.24), lerpColor(ink, pale, 0.2)], coatRoll), metal], 1.35);
          ctx.save();
          ctx.translate(dx, ground(dx) - 0.004 - m * 0.05);
          ctx.scale(m, m);
          drawRunningDog(ctx, coat, lerpColor(coat, contrastRatio(coat, ink) > 3 ? ink : pale, 0.34), contrastingColor(coat, [ink, pale], 2.5), contrastingColor(coat, [pick(colors, collarRoll), ...colors], 1.3), shape < 0.45);
          ctx.restore();
        }
      };
      const middle = (own[2] - 0.5) * 0.36 - (big ? 0 : 0.1);
      const center = slotAt(0);
      put(0, middle, center);
      for (let i = 1, x = middle, last = center; x < halfW + 3 * m; i++) {
        const slot = slotAt(i);
        x += (last.front + last.gap - slot.back) * m;
        put(i, x, slot);
        last = slot;
      }
      for (let i = -1, x = middle, last = center; x > -halfW - 3 * m; i--) {
        const slot = slotAt(i);
        x -= (slot.front + slot.gap - last.back) * m;
        put(i, x, slot);
        last = slot;
      }
    }
    ctx.restore();
  },
};
