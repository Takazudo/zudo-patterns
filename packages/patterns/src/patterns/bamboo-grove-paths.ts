import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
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
  forkRand,
  hasWarmth,
  nearestHue,
  traceClosedPath,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stemWidth', label: 'Stem Width', min: 0.6, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'density', label: 'Density of the Grove', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const TAU = Math.PI * 2;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const glow = (color: string) => contrastRatio(color, '#000000');

function rect(ctx: Ctx, color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  if (r === 0) ctx.rect(x, y, w, h);
  else ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const [x, y] of points) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[], cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const [x, y] of points) ctx.lineTo(x, y);
  ctx.stroke();
}

/** Smooth open path through all points. */
function traceCurve(ctx: Ctx, points: readonly Dot[]) {
  const last = points.length - 1;
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 0; i < last; i++) {
    const [before, from, to, after] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(last, i + 2)]];
    ctx.bezierCurveTo(
      from[0] + (to[0] - before[0]) / 6,
      from[1] + (to[1] - before[1]) / 6,
      to[0] - (after[0] - from[0]) / 6,
      to[1] - (after[1] - from[1]) / 6,
      to[0],
      to[1],
    );
  }
}

function curve(ctx: Ctx, color: string, width: number, points: readonly Dot[], cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  traceCurve(ctx, points);
  ctx.stroke();
}

/** Closed smooth shape through all points. */
function shape(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  traceClosedPath(ctx, points.map(([x, y]) => ({ x, y })));
  ctx.fill();
}

interface Tones {
  bg: string;
  /** Foregrounds that can be told apart from the background. */
  pool: string[];
  /** More than two usable foregrounds. */
  rich: boolean;
  night: boolean;
  ink: string;
  pale: string;
  /** Colours for clothes and things: with one foreground, its tints. */
  brights: string[];
  skins: string[];
  hairs: string[];
  /** The palette's colour closest to a hue. */
  hue: (degrees: number) => string;
}

function toneSet(bg: string, fgColors: readonly string[]): Tones {
  const visible = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.3);
  const pool = visible.length > 0 ? visible : [contrastingColor(bg, [...fgColors, '#808080'], 1.5)];
  const palest = [bg, ...pool].reduce((best, color) => (glow(color) > glow(best) ? color : best));
  const darkest = [bg, ...pool].reduce((best, color) => (glow(color) < glow(best) ? color : best));
  const rich = pool.length > 2;
  const ink = lerpColor(darkest, '#000000', 0.2);
  const pale = lerpColor(palest, '#ffffff', 0.35);
  const natural = rich && hasWarmth([bg, ...fgColors]);
  return {
    bg,
    pool,
    rich,
    night: glow(bg) < 4.6,
    ink,
    pale,
    brights: rich ? pool : [pool[0], lerpColor(bg, pool[0], 0.55), pale],
    skins: natural
      ? ([[27, 66, 80], [25, 58, 68], [22, 48, 50], [18, 42, 34]] as const).map(([h, s, l]) => rgbToHex(...hslToRgb(h, s, l)))
      : rich
        ? [0.08, 0.26, 0.46, 0.66].map((share) => lerpColor(palest, darkest, share))
        : [pale, lerpColor(pale, ink, 0.8)],
    hairs: natural ? [ink, lerpColor(ink, nearestHue(pool, 25), 0.38), lerpColor(nearestHue(pool, 32), ink, 0.12), lerpColor(pale, ink, 0.25)] : [ink, lerpColor(ink, pale, 0.22)],
    hue: (degrees) => (rich ? nearestHue(pool, degrees) : pool[0]),
  };
}

interface Look {
  skin: string;
  hair: string;
  top: string;
  low: string;
  shoe: string;
  ink: string;
  /** 0 to 1: haircut, skirt or trousers. */
  style: number;
}

/** Clothes that stand out from the backdrop, and skin that stands out from the clothes. */
function dress(tones: Tones, backdrop: string, rand: Rand): Look {
  const [skinRoll, hairRoll, topRoll, lowRoll, style] = [rand(), rand(), rand(), rand(), rand()];
  const { brights, pale, ink, skins, hairs } = tones;
  const top = contrastingColor(backdrop, [pick(brights, topRoll), pick(brights, (topRoll + 0.37) % 1), pale, ink], 1.6);
  const first = Math.floor(skinRoll * skins.length);
  const order = skins.map((_, i) => skins[(first + i) % skins.length]);
  const apart = order.filter((skin) => contrastRatio(skin, top) >= 1.4);
  const skin = contrastingColor(backdrop, apart.length > 0 ? apart : order, 1.3);
  return {
    skin,
    hair: contrastingColor(skin, [pick(hairs, hairRoll), ink, pale], 1.5),
    top,
    low: contrastingColor(top, [pick(brights, lowRoll), ink, pale], 1.4),
    shoe: contrastingColor(backdrop, [ink, pale], 1.5),
    ink,
    style,
  };
}

/** Joints of a figure that is 1 tall, faces right and stands on y = 0. */
interface Pose {
  hip: Dot;
  neck: Dot;
  /** Elbow and hand; the arm behind the body first. */
  arms: readonly (readonly [Dot, Dot])[];
  /** Knee and foot; the leg behind first. */
  legs: readonly (readonly [Dot, Dot])[];
  /** Turn of the head, forwards positive. */
  nod?: number;
}

function drawHead(ctx: Ctx, look: Look, asleep = false) {
  const { skin, hair, ink, style } = look;
  if (style > 0.55 && style < 0.78) {
    ctx.fillStyle = hair;
    ctx.beginPath();
    ctx.roundRect(-0.115, -0.07, 0.13, 0.2, 0.06);
    ctx.fill();
  }
  disc(ctx, skin, 0, 0, 0.088, 0.097);
  disc(ctx, skin, 0.086, 0.018, 0.02, 0.017);
  ctx.fillStyle = hair;
  ctx.beginPath();
  ctx.moveTo(0.082, -0.05);
  ctx.bezierCurveTo(0.09, -0.15, -0.06, -0.155, -0.1, -0.075);
  ctx.bezierCurveTo(-0.13, -0.01, -0.105, 0.06, -0.07, 0.07);
  ctx.bezierCurveTo(-0.045, 0.05, -0.05, 0.01, -0.035, -0.015);
  ctx.bezierCurveTo(-0.01, -0.035, 0.05, -0.03, 0.082, -0.05);
  ctx.fill();
  if (style > 0.84) disc(ctx, hair, -0.06, -0.125, 0.045);
  if (style < 0.16) {
    // Short beard
    ctx.beginPath();
    ctx.ellipse(0.02, 0.055, 0.07, 0.055, 0, -0.1, Math.PI * 0.95);
    ctx.fill();
  }
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.beginPath();
  if (asleep) {
    ctx.lineWidth = 0.012;
    ctx.arc(0.045, 0.0, 0.018, 0.15 * Math.PI, 0.85 * Math.PI);
    ctx.stroke();
  } else {
    ctx.ellipse(0.045, 0.004, 0.011, 0.015, 0, 0, TAU);
    ctx.fill();
  }
}

function figure(ctx: Ctx, look: Look, pose: Pose, asleep = false) {
  const { hip, neck, arms, legs, nod = 0 } = pose;
  const { skin, top, low, shoe, style } = look;
  const skirt = style > 0.5 && style < 0.9;
  const shoulder: Dot = [neck[0], neck[1] + 0.055];
  const arm = ([elbow, hand]: readonly [Dot, Dot], color: string) => {
    line(ctx, skin, 0.046, [between(elbow, hand, 0.4), hand]);
    line(ctx, color, 0.066, [shoulder, elbow, between(elbow, hand, 0.5)]);
  };
  const shade = lerpColor(top, look.ink, 0.22);
  if (arms.length > 1) arm(arms[0], shade);
  for (const [i, [knee, foot]] of legs.entries()) {
    const tone = i === 0 && legs.length > 1 ? lerpColor(low, look.ink, 0.18) : low;
    line(ctx, skirt ? skin : tone, skirt ? 0.052 : 0.082, [hip, knee, [foot[0], foot[1] - 0.045]]);
    line(ctx, shoe, 0.05, [[foot[0], foot[1] - 0.025], [foot[0] + 0.055, foot[1] - 0.025]]);
  }
  line(ctx, skin, 0.055, [neck, [neck[0] + 0.012, neck[1] - 0.06]]);
  const [dx, dy] = [neck[0] - hip[0], neck[1] - hip[1]];
  const long = Math.hypot(dx, dy) || 1;
  const [nx, ny] = [-dy / long, dx / long];
  ctx.fillStyle = top;
  ctx.strokeStyle = top;
  ctx.lineWidth = 0.05;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const [at, half] of [[shoulder, 0.07], [hip, 0.055], [hip, -0.055], [shoulder, -0.07]] as const) ctx.lineTo(at[0] + nx * half, at[1] + ny * half);
  ctx.closePath();
  ctx.stroke();
  ctx.fill();
  if (skirt) {
    const middle = between(legs[0][0], legs[legs.length - 1][0], 0.5);
    const [sx, sy] = [middle[0] - hip[0], middle[1] - hip[1]];
    const s = Math.hypot(sx, sy) || 1;
    const [px, py] = [-sy / s, sx / s];
    const wide = 0.12 + Math.abs(legs[0][0][0] - legs[legs.length - 1][0][0]) * 0.5;
    const end: Dot = [hip[0] + sx * 1.12, hip[1] + sy * 1.12];
    poly(ctx, low, [[hip[0] + px * 0.082 - (sx / s) * 0.04, hip[1] + py * 0.082 - (sy / s) * 0.04], [end[0] + px * wide, end[1] + py * wide], [end[0] - px * wide, end[1] - py * wide], [hip[0] - px * 0.082 - (sx / s) * 0.04, hip[1] - py * 0.082 - (sy / s) * 0.04]]);
  }
  ctx.save();
  ctx.translate(neck[0] + 0.012, neck[1] - 0.045);
  ctx.rotate(nod);
  ctx.translate(0.008, -0.085);
  drawHead(ctx, look, asleep);
  ctx.restore();
  arm(arms[arms.length - 1], top);
}

/** Rows of stems from the front to the back of a grove. */
const DEPTHS = 8;
/** How much smaller things look in a row. */
const shrink = (row: number) => 1 / (1 + 0.5 * row);
const HORIZON = 0.05;
const FRONT = 0.53;
const groundAt = (size: number) => HORIZON + (FRONT - HORIZON) * size;
const GROVE = 2.0;
/** Where the crowns of a grove hide the ground of the one behind it. */
const TOP = -0.49;

const STROLL: Pose = { hip: [0, -0.46], neck: [0.03, -0.77], arms: [[[-0.1, -0.6], [-0.14, -0.45]], [[0.15, -0.62], [0.2, -0.76]]], legs: [[[0, -0.23], [-0.13, -0.02]], [[0.06, -0.23], [0.12, 0]]] };
const SWEEP: Pose = { hip: [-0.02, -0.46], neck: [0.1, -0.75], arms: [[[0.24, -0.6], [0.34, -0.5]], [[0.12, -0.52], [0.24, -0.4]]], legs: [[[-0.06, -0.23], [-0.13, 0]], [[0.08, -0.24], [0.1, 0]]], nod: 0.25 };
const GAZE: Pose = { hip: [0, -0.46], neck: [-0.02, -0.77], arms: [[[0.12, -0.7], [0.2, -0.86]], [[-0.12, -0.6], [-0.06, -0.46]]], legs: [[[-0.05, -0.23], [-0.06, 0]], [[0.05, -0.23], [0.06, 0]]], nod: -0.45 };
const SEATED: Pose = { hip: [-0.05, -0.3], neck: [0.02, -0.61], arms: [[[0.14, -0.48], [0.24, -0.54]], [[0.12, -0.44], [0.2, -0.5]]], legs: [[[0.18, -0.29], [0.16, 0]], [[0.22, -0.28], [0.22, 0]]] };

function umbrella(ctx: Ctx, color: string, rib: string, ring: string, x: number, y: number, r: number, tilt: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(tilt);
  line(ctx, rib, 0.028, [[0, 0.02], [0.03, 0.56]]);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(-r, 0.06);
  ctx.bezierCurveTo(-r * 0.7, -r * 0.62, r * 0.7, -r * 0.62, r, 0.06);
  for (let i = 5; i > -1; i--) ctx.quadraticCurveTo(((i + 0.5) / 3 - 1) * r, 0.0, (i / 3 - 1) * r, 0.06);
  ctx.fill();
  ctx.strokeStyle = ring;
  ctx.lineWidth = 0.035;
  ctx.beginPath();
  ctx.moveTo(-r * 0.78, -0.09);
  ctx.quadraticCurveTo(0, -r * 0.36, r * 0.78, -0.09);
  ctx.stroke();
  for (const t of [-0.67, -0.34, 0, 0.34, 0.67]) line(ctx, rib, 0.012, [[t * 0.1, -r * 0.42], [t * r * 0.62, -r * 0.22], [t * r, 0.045]]);
  line(ctx, rib, 0.045, [[0, -r * 0.46], [0, -r * 0.4]]);
  ctx.restore();
}

type PandaPose = 'eat' | 'roll' | 'walk' | 'climb';
/** About 1 tall when it sits, on y = 0. */
function panda(ctx: Ctx, coat: string, dark: string, food: string, pose: PandaPose) {
  const face = (x: number, y: number, turn = 0) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    for (const side of [-1, 1]) disc(ctx, dark, side * 0.215, -0.2, 0.095);
    disc(ctx, coat, 0, 0, 0.3, 0.26);
    for (const side of [-1, 1]) {
      disc(ctx, dark, side * 0.12, -0.01, 0.062, 0.085, side * 0.45);
      disc(ctx, coat, side * 0.11, -0.025, 0.02);
    }
    disc(ctx, dark, 0, 0.075, 0.04, 0.027);
    curve(ctx, dark, 0.016, [[-0.055, 0.115], [0, 0.14], [0.055, 0.115]]);
    ctx.restore();
  };
  if (pose === 'walk') {
    for (const [x, end] of [[-0.32, -0.38], [0.34, 0.4], [-0.16, -0.1], [0.2, 0.14]]) line(ctx, dark, 0.19, [[x, -0.34], [end, -0.09]]);
    disc(ctx, coat, -0.04, -0.46, 0.5, 0.3);
    shape(ctx, dark, [[0.12, -0.74], [0.36, -0.72], [0.42, -0.3], [0.2, -0.24]]);
    face(0.52, -0.62, 0.1);
    return;
  }
  if (pose === 'climb') {
    // Seen from behind, arms and legs round a stem at x = 0
    disc(ctx, coat, 0.02, -0.34, 0.3, 0.38);
    for (const [y, to] of [[-0.12, -0.04], [-0.56, -0.7]]) for (const side of [-1, 1]) line(ctx, dark, 0.17, [[side * 0.22, y], [side * 0.05, to]]);
    line(ctx, dark, 0.16, [[-0.18, -0.58], [0.2, -0.58]]);
    face(0.06, -0.88, 0.22);
    return;
  }
  const body = () => {
    disc(ctx, coat, 0, -0.36, 0.36, 0.37);
    line(ctx, dark, 0.2, [[-0.22, -0.56], [0.22, -0.56]]);
    for (const side of [-1, 1]) {
      disc(ctx, dark, side * 0.27, -0.12, 0.17, 0.14, side * 0.3);
      disc(ctx, lerpColor(dark, coat, 0.35), side * 0.31, -0.11, 0.075, 0.07);
    }
    face(0, -0.84, pose === 'roll' ? 0.25 : -0.08);
    line(ctx, dark, 0.15, [[-0.27, -0.55], [-0.24, -0.36], [-0.02, -0.42]]);
    line(ctx, food, 0.06, [[-0.14, -0.34], [0.12, -0.72]]);
    for (const [dx, dy] of [[0.12, -0.14], [0.02, -0.17], [0.16, -0.05]]) shape(ctx, food, [[0.11, -0.71], [0.11 + dx * 0.6 - 0.02, -0.71 + dy * 0.6 - 0.01], [0.11 + dx, -0.71 + dy], [0.11 + dx * 0.6 + 0.02, -0.71 + dy * 0.6 + 0.02]]);
    line(ctx, dark, 0.15, [[0.27, -0.55], [0.26, -0.4], [0.04, -0.54]]);
  };
  if (pose === 'roll') {
    ctx.save();
    ctx.translate(0.3, -0.34);
    ctx.rotate(-1.35);
    ctx.translate(0, 0.36);
    body();
    ctx.restore();
  } else body();
}

/** Stone lamp, 1 tall. */
function stoneLamp(ctx: Ctx, stone: string, shade: string, light: string) {
  rect(ctx, shade, -0.2, -0.09, 0.4, 0.09, 0.02);
  poly(ctx, stone, [[-0.075, -0.09], [-0.06, -0.46], [0.06, -0.46], [0.075, -0.09]]);
  poly(ctx, shade, [[-0.17, -0.47], [-0.12, -0.55], [0.12, -0.55], [0.17, -0.47]]);
  rect(ctx, stone, -0.135, -0.76, 0.27, 0.22);
  rect(ctx, light, -0.075, -0.725, 0.15, 0.145, 0.03);
  ctx.fillStyle = shade;
  ctx.beginPath();
  ctx.moveTo(-0.29, -0.755);
  ctx.quadraticCurveTo(-0.08, -0.8, -0.05, -0.91);
  ctx.lineTo(0.05, -0.91);
  ctx.quadraticCurveTo(0.08, -0.8, 0.29, -0.755);
  ctx.closePath();
  ctx.fill();
  disc(ctx, stone, 0, -0.945, 0.05, 0.06);
}

/** Tea house on short posts, about 1 wide, on y = 0. */
function teaHouse(ctx: Ctx, wood: string, roof: string, paper: string, cloth: string, ink: string) {
  for (const x of [-0.4, 0, 0.4]) line(ctx, ink, 0.035, [[x, 0], [x, -0.12]], 'butt');
  rect(ctx, paper, -0.42, -0.52, 0.84, 0.42);
  // Round window and sliding doors
  rect(ctx, wood, -0.42, -0.52, 0.36, 0.42);
  disc(ctx, paper, -0.235, -0.33, 0.115);
  line(ctx, wood, 0.016, [[-0.235, -0.45], [-0.235, -0.21]]);
  line(ctx, wood, 0.016, [[-0.35, -0.33], [-0.12, -0.33]]);
  for (const x of [0.06, 0.18, 0.3]) line(ctx, wood, 0.014, [[x, -0.52], [x, -0.12]], 'butt');
  for (const y of [-0.42, -0.32, -0.22]) line(ctx, wood, 0.012, [[-0.06, y], [0.42, y]], 'butt');
  for (const x of [-0.42, -0.06, 0.42]) line(ctx, ink, 0.03, [[x, -0.54], [x, -0.08]], 'butt');
  rect(ctx, ink, -0.5, -0.12, 1, 0.05, 0.01);
  for (const x of [-0.03, 0.075, 0.18, 0.285]) rect(ctx, cloth, x, -0.52, 0.095, 0.14, [0, 0, 0.02, 0.02]);
  ctx.fillStyle = roof;
  ctx.beginPath();
  ctx.moveTo(-0.64, -0.48);
  ctx.quadraticCurveTo(-0.38, -0.62, -0.26, -0.9);
  ctx.lineTo(0.26, -0.9);
  ctx.quadraticCurveTo(0.38, -0.62, 0.64, -0.48);
  ctx.closePath();
  ctx.fill();
  const dark = lerpColor(roof, ink, 0.4);
  for (const x of [-0.4, -0.2, 0, 0.2, 0.4]) curve(ctx, dark, 0.014, [[x * 0.6, -0.89], [x * 0.85, -0.66], [x * 1.35, -0.5]]);
  line(ctx, dark, 0.07, [[-0.27, -0.91], [0.27, -0.91]]);
  line(ctx, dark, 0.04, [[-0.63, -0.485], [0.63, -0.485]]);
}

function traceLeaf(ctx: Ctx, x: number, y: number, angle: number, long: number, wide: number) {
  const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
  const [mx, my] = [x + dx * long * 0.35, y + dy * long * 0.35];
  ctx.moveTo(x, y);
  ctx.quadraticCurveTo(mx - dy * wide, my + dx * wide, x + dx * long, y + dy * long);
  ctx.quadraticCurveTo(mx + dy * wide, my - dx * wide, x, y);
}

// scheme-mode: tonal
export const bambooGrovePaths: PatternGenerator = {
  name: 'bamboo-grove-paths',
  displayName: 'Bamboo Grove Paths',
  description:
    'Tall bamboo groves with light between the stems and winding paths that lead into the depth: stone lamps, a tea house, walkers under paper umbrellas, pandas with a snack and leaves drifting down.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;
    const stemWidth = getParam(options, paramDefs, 'stemWidth');
    const density = getParam(options, paramDefs, 'density');
    const visitors = getParam(options, paramDefs, 'visitors');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const groveAt = forkPlaces(rand);
    const stemAt = forkPlaces(rand);
    const crownAt = forkPlaces(rand);
    const driftAt = forkPlaces(rand);

    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue, brights } = tones;
    const unit = Math.min(width, height) / granularity;
    const [slide, turn] = rolls(whole, 2);
    const thin = (w: number) => Math.max(w, 0.8 / unit);

    const green = rich ? hue(120) : pool[0];
    const gold = rich ? hue(52) : lerpColor(bg, pool[0], 0.55);
    const haze = night
      ? rich ? lerpColor(relight(hue(165), 30), bg, 0.3) : lerpColor(bg, pool[0], 0.16)
      : rich ? lerpColor(lerpColor(pale, gold, 0.3), green, 0.1) : lerpColor(bg, pool[0], 0.1);
    const light = rich ? lerpColor(gold, pale, night ? 0.35 : 0.72) : pale;
    const moss = rich ? lerpColor(green, ink, night ? 0.55 : 0.3) : lerpColor(bg, pool[0], night ? 0.28 : 0.5);
    const path = rich ? lerpColor(relight(hue(35), night ? 46 : 78), light, 0.3) : lerpColor(bg, pale, night ? 0.45 : 0.8);
    // Stems of many ages: young ones blue green, old ones golden
    const stems = rich
      ? [green, lerpColor(green, gold, 0.3), lerpColor(green, hue(190), 0.3), lerpColor(green, gold, 0.6), lerpColor(green, ink, 0.2), lerpColor(gold, green, 0.2)]
      : night
        ? [0.9, 0.62, 0.78, 0.5, 1, 0.7].map((share) => lerpColor(bg, pool[0], share))
        : [1, 0.72, 0.86, 0.6, 0.95, 0.8].map((share) => lerpColor(bg, pool[0], share));
    const stone = lerpColor(lerpColor(ink, pale, night ? 0.5 : 0.62), haze, 0.15);
    const dark = lerpColor(ink, green, night ? 0.1 : 0.12);
    const lampLight = rich ? lerpColor(hue(45), pale, 0.3) : pale;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    ctx.lineJoin = 'round';

    interface Path {
      /** Middle of the path where things are `size` times as big as in front. */
      x: (size: number) => number;
    }
    const pathOf = (col: number, storey: number): Path => {
      const [a, b, c] = rolls(groveAt(col, storey), 3);
      const middle = (col + (storey & 1 ? 0.5 : 0) + (slide - 0.5) * 0.28 + (a - 0.5) * 0.12) * GROVE;
      const [swing, start] = [0.26 + b * 0.12, c < 0.5 ? 0 : Math.PI];
      return { x: (size) => middle + Math.sin(start + size * 5.2) * swing * Math.sqrt(size) };
    };

    const stem = (x: number, foot: number, top: number, w: number, size: number, lean: number, tone: number, joints: number) => {
      const fade = clamp((1 - size) * 1.05, 0, 0.8);
      const color = lerpColor(pick(stems, tone), haze, fade);
      const [lit, shade, knot] = [lerpColor(color, light, 0.42), lerpColor(color, lerpColor(ink, haze, fade), 0.3), lerpColor(color, lerpColor(ink, haze, fade), 0.55)];
      ctx.save();
      ctx.translate(x, foot);
      ctx.rotate(lean);
      const long = top - foot;
      const fat = w * unit > 5;
      rect(ctx, color, -w / 2, long, w, -long);
      rect(ctx, shade, w * 0.14, long, w * 0.36, -long);
      if (fat) rect(ctx, lit, -w * 0.36, long, w * 0.16, -long);
      const step = w * 1.4 + 0.09 * size + 0.035;
      for (const [color2, dy, thick, over] of [[knot, 0, w * 0.13 + 0.002, 1.0], [lit, -w * 0.12, w * 0.07, 1.14]] as const) {
        if (!fat && color2 === lit) continue;
        ctx.fillStyle = color2;
        ctx.beginPath();
        for (let y = -step * (0.25 + joints * 0.75); y > long; y -= step * (0.94 + (Math.abs(y * 7) % 0.14))) ctx.rect((-w / 2) * over, y + dy - thick / 2, w * over, thick);
        ctx.fill();
      }
      ctx.restore();
    };
    /** Fan of leaves that hang from one point. */
    const fan = (x: number, y: number, long: number, spread: number, count: number, own: Rand) => {
      for (let i = 0; i < count; i++) {
        const [a, b] = rolls(own, 2);
        traceLeaf(ctx, x, y, Math.PI / 2 + ((i + 0.5) / count - 0.5) * spread * 2 + (a - 0.5) * 0.3, long * (0.7 + b * 0.5), long * 0.13);
      }
    };

    const [storey0, storey1] = [Math.floor(-halfH - 0.7), Math.ceil(halfH + 0.6)];
    for (let storey = storey0; storey <= storey1; storey++) {
      ctx.save();
      ctx.translate(0, storey);
      const paths = new Map<number, Path>();
      for (let col = Math.floor(-halfW / GROVE) - 2; col <= Math.ceil(halfW / GROVE) + 1; col++) paths.set(col, pathOf(col, storey));
      const wall = ctx.createLinearGradient(0, -0.5, 0, 0.2);
      wall.addColorStop(0, lerpColor(haze, green, night ? 0.12 : 0.3));
      wall.addColorStop(1, haze);
      ctx.fillStyle = wall;
      ctx.fillRect(-halfW, TOP, halfW * 2, HORIZON + 0.1 - TOP);
      // Light at the end of every path
      for (const [, { x }] of paths) {
        const [gx, gy] = [x(0.2), -0.02];
        const shine = ctx.createRadialGradient(gx, gy, 0, gx, gy, 0.52);
        shine.addColorStop(0, withAlpha(light, night ? 0.75 : 1));
        shine.addColorStop(1, withAlpha(light, 0));
        ctx.fillStyle = shine;
        ctx.fillRect(gx - 0.55, TOP, 1.1, 1.1);
      }
      const floor = ctx.createLinearGradient(0, HORIZON, 0, FRONT);
      floor.addColorStop(0, lerpColor(moss, haze, 0.75));
      floor.addColorStop(0.45, lerpColor(moss, haze, 0.15));
      floor.addColorStop(1, lerpColor(moss, ink, 0.25));
      ctx.fillStyle = floor;
      ctx.fillRect(-halfW, groundAt(0.1), halfW * 2, 0.62);
      for (const [, { x }] of paths) {
        const [leftSide, rightSide]: [Dot[], Dot[]] = [[], []];
        for (let i = 0; i <= 26; i++) {
          const size = 0.1 + (i / 26) * 1.1;
          leftSide.push([x(size) - 0.24 * size, groundAt(size)]);
          rightSide.push([x(size) + 0.24 * size, groundAt(size)]);
        }
        const strip = [...leftSide, ...rightSide.reverse()];
        poly(ctx, path, strip);
        // Flat stones across the path
        for (let i = 0; i < 13; i++) {
          const size = 0.17 * 1.17 ** i;
          if (size > 1.15) break;
          line(ctx, lerpColor(path, moss, 0.3), 0.008 * size + 0.0015, [[x(size) - 0.235 * size, groundAt(size)], [x(size) + (((i * 7) % 5) - 2) * 0.02, groundAt(size) + 0.008 * size], [x(size) + 0.235 * size, groundAt(size)]]);
        }
      }

      // What stands between the stems, by row
      type Prop = { x: number; size: number; draw: () => void; tall: number; wide: number };
      const props: Prop[][] = Array.from({ length: DEPTHS }, () => []);
      const clearings: { x: number; wide: number; row: number }[] = [];
      const put = (row: number, x: number, size: number, tall: number, wide: number, mirror: number, draw: () => void, off = 0) => {
        props[row].push({
          x,
          size,
          tall,
          wide,
          draw: () => {
            ctx.save();
            ctx.translate(x, groundAt(size) + off);
            ctx.scale(tall * size * mirror, tall * size);
            draw();
            ctx.restore();
          },
        });
      };
      for (const [col, { x }] of paths) {
        const own = groveAt(col, storey + 9000);
        const taken: { at: number; half: number; row: number }[] = [];
        /** Whether nobody stands there yet; if so, the place is given away. */
        const claim = (at: number, half: number, row: number) => {
          if (taken.some((other) => Math.abs(other.row - row) < 4 && Math.abs(other.at - at) < other.half + half)) return false;
          taken.push({ at, half, row });
          return true;
        };
        const [houseSide, houseRoll, turnRoll] = rolls(own, 3);
        const side = houseSide < 0.5 ? -1 : 1;
        const deal = ((col * 2 + storey * 3 + Math.floor(turn * 30)) % 4 + 4) % 4;
        if (deal !== 3) {
          const size = 0.42;
          const at = x(size) + side * (0.24 * size + 0.24);
          clearings.push({ x: at, wide: 0.24, row: 2 });
          claim(at, 0.2, 2);
          put(2, at, size, 0.92, 1, side, () => teaHouse(ctx, lerpColor(dark, gold, rich ? 0.25 : 0.35), lerpColor(dark, haze, 0.2), lampLight, rich ? hue(10) : pool[0], dark));
        }
        for (const [i, row] of [1, 3, 5].entries()) {
          const size = shrink(row) * 1.04;
          const s = (i + (houseRoll < 0.5 ? 0 : 1)) % 2 ? 1 : -1;
          put(row, x(size) + s * 0.31 * size, size, 0.34, 0.3, 1, () => stoneLamp(ctx, stone, lerpColor(stone, ink, 0.35), lampLight));
        }
        const people = [0, 1, 2, 4].map((row, i) => ({ row, i, r: rolls(own, 5) }));
        for (const { row, i, r } of people) {
          const [come, off, mirror, kind, tint] = r;
          const size = row === 0 ? 0.86 : shrink(row) * 0.94;
          const child = forkRand(own);
          const look = dress(tones, lerpColor(path, moss, 0.4), child);
          const paper = pick(brights, tint);
          if (come > visitors * (i === 0 ? 1.05 : 0.9)) continue;
          const at = x(size) + (off - 0.5) * 0.24 * size;
          if (!claim(at, 0.12 * size, row)) continue;
          put(row, at, size, 0.34, 0.4, mirror < 0.5 ? -1 : 1, () => {
            const what = (Math.floor(kind * 4) + i + col + 40) % 4;
            if (what < 2) {
              umbrella(ctx, contrastingColor(haze, [rich ? hue(5 + tint * 40) : paper, paper], 1.5), ink, pale, 0.12, -1.2, 0.42, -0.1);
              figure(ctx, look, STROLL);
              if (what === 1) {
                ctx.translate(-0.3, 0);
                ctx.scale(0.62, 0.62);
                figure(ctx, { ...look, top: pick(brights, (tint + 0.4) % 1), style: 0.3 }, GAZE);
              }
            } else if (what === 2) {
              line(ctx, dark, 0.03, [[0.18, -0.72], [0.48, -0.12]]);
              poly(ctx, gold, [[0.42, -0.18], [0.52, -0.14], [0.66, 0], [0.36, 0]]);
              figure(ctx, look, SWEEP);
            } else {
              figure(ctx, look, GAZE);
              rect(ctx, ink, 0.17, -0.96, 0.13, 0.09, 0.02);
            }
          });
        }
        // Pandas away from the path
        for (const [i, row] of [0, 1, 1, 3].entries()) {
          const [come, off, mirror] = rolls(own, 3);
          const size = shrink(row) * (row === 0 ? 0.9 : 1);
          const s = i % 2 ? 1 : -1;
          if (come > 0.35 + visitors * 0.5) continue;
          const pose = (['eat', 'roll', 'walk', 'eat'] as const)[(i + col + storey + Math.floor(turnRoll * 4) + 40) % 4];
          const at = x(size) + s * (0.42 + (i === 2 ? 0.34 : 0) + off * 0.14) * (0.5 + size * 0.5);
          if (!claim(at, 0.15 * size, row)) continue;
          clearings.push({ x: at, wide: 0.13 * size, row });
          put(row, at, size, 0.27, 0.6, mirror < 0.5 ? -1 : 1, () => panda(ctx, pale, dark, rich ? hue(100) : lerpColor(pool[0], pale, 0.3), pose));
        }
        const [sit, off] = rolls(own, 2);
        const look = dress(tones, moss, forkRand(own));
        const bench = x(shrink(1)) - side * (0.42 + off * 0.1);
        if (sit < visitors * 0.85 && claim(bench, 0.1, 1)) {
          const size = shrink(1);
          const at = bench;
          clearings.push({ x: at, wide: 0.1, row: 1 });
          put(1, at, size * 1.05, 0.32, 0.4, side, () => {
            shape(ctx, stone, [[-0.36, 0.02], [-0.3, -0.24], [0, -0.3], [0.2, -0.22], [0.26, 0.02]]);
            figure(ctx, look, SEATED);
            line(ctx, gold, 0.035, [[0.08, -0.72], [0.36, -0.42]]);
          });
        }
      }

      for (let row = DEPTHS - 1; row >= 0; row--) {
        const near = shrink(row);
        const pitch = (0.2 / (0.35 + density * 0.65)) * near + 0.02;
        // Low fence along the path
        if (row < 6) {
          const rail = lerpColor(rich ? lerpColor(gold, dark, 0.35) : stems[1], haze, clamp((1 - near) * 0.9, 0, 0.7));
          const [from, to] = [shrink(row + 1), shrink(row) * (row === 0 ? 1.12 : 1)];
          for (const [, { x }] of paths) {
            for (const s of [-1, 1]) {
              const at = (size: number, up: number): Dot => [x(size) + s * 0.255 * size, groundAt(size) - up * size];
              const middle = (from + to) / 2;
              for (const up of [0.035, 0.065]) curve(ctx, rail, 0.009 * near + 0.001, [at(from, up), at(middle, up), at(to, up)]);
              for (const size of [from, middle]) line(ctx, rail, 0.012 * size + 0.001, [at(size, 0), at(size, 0.075)]);
            }
          }
        }
        const list: { x: number; size: number; draw: () => void }[] = props[row].filter(({ x }) => Math.abs(x) < halfW + 0.5);
        for (let col = Math.floor((-halfW - 0.3) / pitch); col <= Math.ceil((halfW + 0.3) / pitch); col++) {
          const own = stemAt(col, storey * 40 + row);
          const [a, b, c, tone, lean, joints, twig, guest] = rolls(own, 8);
          const x = (col + 0.12 + a * 0.76) * pitch;
          const size = near * (0.94 + b * 0.12);
          const w = 0.062 * stemWidth * near * (0.72 + c * 0.56) + 0.004;
          const free = row > 6 || [...paths.values()].every((path) => Math.abs(x - path.x(size)) > 0.27 * size + w * 0.6 + 0.012);
          if (!free || clearings.some((spot) => spot.row >= row && Math.abs(spot.x - x) < spot.wide + w * 0.6)) continue;
          const tilt = twig < 0.07 ? (lean - 0.5) * 0.5 : (lean - 0.5) * 0.07;
          list.push({
            x,
            size,
            draw: () => {
              const foot = groundAt(size);
              if (row < 5) {
                // Shadow away from the light
                ctx.fillStyle = withAlpha(ink, 0.2);
                ctx.beginPath();
                ctx.moveTo(x - w / 2, foot);
                ctx.lineTo(x + w / 2, foot);
                ctx.lineTo(x + w / 2 + 0.2 * size, foot + 0.1 * size);
                ctx.lineTo(x + 0.2 * size, foot + 0.1 * size);
                ctx.fill();
              }
              stem(x, foot, TOP, w, size, tilt, tone, joints);
              if (row > 0 && row < 5 && twig > 0.62) {
                const y = mix(-0.3, 0.0, guest);
                const s = lean < 0.5 ? -1 : 1;
                const color = lerpColor(pick(stems, (tone + 0.3) % 1), haze, clamp((1 - size) * 0.9, 0, 0.75));
                const tip: Dot = [x + s * 0.15 * size, y - 0.09 * size];
                line(ctx, color, 0.008 * size + 0.002, [[x, y], tip]);
                ctx.fillStyle = color;
                ctx.beginPath();
                fan(tip[0], tip[1], 0.13 * size, 0.9, 5, forkRand(own));
                ctx.fill();
              } else if (row === 1 && guest < 0.04 + visitors * 0.05 && Math.abs(tilt) < 0.03) {
                ctx.save();
                ctx.translate(x, foot - 0.3);
                ctx.scale(0.2, 0.2);
                panda(ctx, pale, dark, green, 'climb');
                ctx.restore();
              }
              if (row < 3 && c > 0.72) {
                // A shoot beside the stem
                const sx = x + (lean < 0.5 ? -1 : 1) * (w + 0.03 * size);
                const bark = rich ? lerpColor(hue(30), ink, 0.45) : lerpColor(stems[1], ink, 0.3);
                const t = 0.075 * size * (0.7 + b * 0.8);
                poly(ctx, bark, [[sx - t * 0.32, foot + 0.004], [sx, foot - t], [sx + t * 0.32, foot + 0.004]]);
                for (const k of [0.25, 0.55]) line(ctx, lerpColor(bark, light, 0.5), thin(t * 0.05), [[sx - t * 0.32 * (1 - k), foot - t * k], [sx, foot - t * (k - 0.12)], [sx + t * 0.32 * (1 - k), foot - t * k]]);
              }
            },
          });
        }
        list.sort((p, q) => p.size - q.size);
        for (const { draw } of list) draw();
        if (row === 5 || row === 3) {
          // Shafts of light
          for (const [col, { x }] of paths) {
            const own = groveAt(col, storey + 7000 + row);
            for (let i = 0; i < 3; i++) {
              const [a, b] = rolls(own, 2);
              const sx = x(0.3) + (i - 1) * 0.42 + (a - 0.5) * 0.3;
              const w = 0.05 + b * 0.09;
              const beam = ctx.createLinearGradient(0, -0.5, 0, 0.3);
              beam.addColorStop(0, withAlpha(light, night ? 0.2 : 0.34));
              beam.addColorStop(1, withAlpha(light, 0));
              ctx.fillStyle = beam;
              ctx.beginPath();
              ctx.moveTo(sx + 0.24, TOP);
              ctx.lineTo(sx + 0.24 + w * 0.7, TOP);
              ctx.lineTo(sx - 0.2 + w * 1.5, 0.32);
              ctx.lineTo(sx - 0.2, 0.32);
              ctx.fill();
            }
          }
        }
      }

      // The crowns close over the grove
      for (const [layer, [reach, size, fade, step]] of ([[0.17, 0.5, 0.5, 0.06], [0.1, 0.72, 0.18, 0.075], [0.03, 1, 0, 0.09]] as const).entries()) {
        for (let shade = 0; shade < 3; shade++) {
          ctx.fillStyle = lerpColor(lerpColor(stems[[1, 0, 4][shade]], ink, [0, 0.12, 0.3][shade] * (night ? 1.4 : 1)), haze, fade);
          ctx.beginPath();
          for (let col = Math.floor((-halfW - 0.3) / step); col <= Math.ceil((halfW + 0.3) / step); col++) {
            const own = crownAt(col, storey * 9 + layer * 3 + shade);
            const [a, b, c] = rolls(own, 3);
            const x = (col + a) * step;
            const y = -0.5 + b * (0.05 + reach) + Math.sin(x * 2.2 + storey * 2 + layer) * 0.03;
            fan(x, y, (0.13 + c * 0.05) * size, layer === 2 && b < 0.45 ? 2.6 : 1.05, layer === 0 ? 5 : 7, own);
          }
          ctx.fill();
        }
      }
      ctx.restore();
    }

    // Leaves that drift down everywhere
    const FALL = 0.26;
    for (const [part, color] of [rich ? gold : stems[1], rich ? lerpColor(green, gold, 0.4) : pale].entries()) {
      ctx.fillStyle = color;
      ctx.beginPath();
      for (let row = Math.floor(-halfH / FALL) - 1; row <= Math.ceil(halfH / FALL); row++) {
        for (let col = Math.floor(-halfW / FALL) - 1; col <= Math.ceil(halfW / FALL); col++) {
          const [a, b, c, d] = rolls(driftAt(col, row), 4);
          if (d < 0.5 === (part === 0)) traceLeaf(ctx, (col + a) * FALL, (row + b) * FALL, c * TAU, 0.032 + d * 0.016, 0.009);
        }
      }
      ctx.fill();
    }
    ctx.restore();
  },
};

/** The same hue at another lightness. */
function relight(color: string, lightness: number): string {
  const { h, s } = rgbToHsl(...hexToRgb(color));
  return rgbToHex(...hslToRgb(h, Math.min(s, 56), lightness));
}
