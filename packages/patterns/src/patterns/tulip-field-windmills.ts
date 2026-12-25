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
  enterVisibleFrame,
  forkPlaces,
  forkRand,
  hasWarmth,
  nearestHue,
  traceClosedPath,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stripeWidth', label: 'Stripe Width', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'canals', label: 'Canals', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0.35, max: 1, step: 0.05, defaultValue: 0.8 },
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

/** The same hue at another lightness. Greys stay grey. */
function relight(color: string, lightness: number, most = 62): string {
  const { h, s } = rgbToHsl(...hexToRgb(color));
  return rgbToHex(...hslToRgb(h, Math.min(s, most), lightness));
}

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
    ctx.bezierCurveTo(from[0] + (to[0] - before[0]) / 6, from[1] + (to[1] - before[1]) / 6, to[0] - (after[0] - from[0]) / 6, to[1] - (after[1] - from[1]) / 6, to[0], to[1]);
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

/** Draw something of its own size at a spot. */
function place(ctx: Ctx, x: number, y: number, size: number, draw: () => void, turn = 0, mirror = 1) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size * mirror, size);
  draw();
  ctx.restore();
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
  if (style > 0.55 && style < 0.78) rect(ctx, hair, -0.115, -0.07, 0.13, 0.2, 0.06);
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
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.beginPath();
  if (asleep) {
    ctx.lineWidth = 0.012;
    ctx.arc(0.045, 0, 0.018, 0.15 * Math.PI, 0.85 * Math.PI);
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
  if (arms.length > 1) arm(arms[0], lerpColor(top, look.ink, 0.22));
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

/** Wading heron, 1 tall. */
function heron(ctx: Ctx, coat: string, dark: string, beak: string) {
  for (const x of [-0.03, 0.05]) line(ctx, dark, 0.025, [[x, -0.36], [x + 0.01, 0]]);
  shape(ctx, coat, [[-0.32, -0.32], [-0.12, -0.54], [0.1, -0.56], [0.15, -0.42], [0, -0.32]]);
  curve(ctx, coat, 0.075, [[0.08, -0.48], [0.18, -0.62], [0.06, -0.76], [0.14, -0.9]]);
  poly(ctx, beak, [[0.17, -0.95], [0.42, -0.88], [0.16, -0.87]]);
  disc(ctx, coat, 0.15, -0.91, 0.06, 0.05);
  curve(ctx, dark, 0.03, [[0.17, -0.95], [0.04, -0.94], [-0.08, -0.88]]);
}


interface Paint extends Tones {
  leaf: string;
  stem: string;
  wood: string;
  water: string;
  brick: string;
  roof: string;
  white: string;
  dark: string;
  flowers: readonly string[];
}

/** Tulip with its foot on (0, 0), 1 tall. */
function tulip(ctx: Ctx, color: string, { stem, leaf, ink, pale }: Paint, lean: number, open: number) {
  const top: Dot = [lean * 0.14, -0.66];
  curve(ctx, stem, 0.05, [[0, 0], [lean * 0.02, -0.34], top]);
  for (const side of [-1, 1]) {
    ctx.fillStyle = side < 0 ? stem : leaf;
    ctx.beginPath();
    ctx.moveTo(0, -0.02);
    ctx.quadraticCurveTo(side * 0.24, -0.22, side * (0.2 + lean * side * 0.05), -0.6);
    ctx.quadraticCurveTo(side * 0.05, -0.36, 0, -0.02);
    ctx.fill();
  }
  ctx.save();
  ctx.translate(top[0], top[1]);
  ctx.rotate(lean * 0.22);
  bloom(ctx, color, ink, pale, open);
  ctx.restore();
}

/** The cup of a tulip above its stem, about 0.36 tall. */
function bloom(ctx: Ctx, color: string, ink: string, pale: string, open: number) {
  const wide = 0.13 + open * 0.035;
  ctx.fillStyle = lerpColor(color, ink, 0.24);
  ctx.beginPath();
  ctx.moveTo(-wide * 0.7, -0.16);
  ctx.quadraticCurveTo(-wide * 0.5, -0.3, -wide * 0.42, -0.37);
  ctx.quadraticCurveTo(0, -0.26, wide * 0.42, -0.37);
  ctx.quadraticCurveTo(wide * 0.5, -0.3, wide * 0.7, -0.16);
  ctx.fill();
  for (const side of [-1, 1]) {
    ctx.fillStyle = side < 0 ? color : lerpColor(color, ink, 0.1);
    ctx.beginPath();
    ctx.moveTo(0, 0.01);
    ctx.bezierCurveTo(side * wide * 1.25, 0.0, side * wide * 1.35, -0.2, side * wide * (0.86 + open * 0.4), -0.36);
    ctx.quadraticCurveTo(side * wide * 0.1, -0.24, 0, 0.01);
    ctx.fill();
  }
  ctx.fillStyle = lerpColor(color, pale, 0.22);
  ctx.beginPath();
  ctx.moveTo(0, 0.01);
  ctx.bezierCurveTo(-wide * 0.95, -0.05, -wide * 0.55, -0.25, 0, -0.335);
  ctx.bezierCurveTo(wide * 0.55, -0.25, wide * 0.95, -0.05, 0, 0.01);
  ctx.fill();
}

/** Windmill, 1 tall up to its cap, foot on y = 0, with four lattice sails. */
function windmill(ctx: Ctx, paint: Paint, turn: number, roll: number, trim: string) {
  const { brick, roof, white, dark, wood, pale, ink } = paint;
  const body = roll < 0.4 ? brick : roll < 0.7 ? roof : white;
  const lit = lerpColor(body, pale, 0.2);
  const shade = lerpColor(body, ink, 0.3);
  const seam = lerpColor(body, ink, 0.2);
  // Tail poles behind
  line(ctx, dark, 0.014, [[0.06, -0.92], [0.33, -0.3]]);
  line(ctx, dark, 0.012, [[-0.02, -0.92], [0.33, -0.3]]);
  poly(ctx, brick, [[-0.185, 0], [-0.165, -0.3], [0.165, -0.3], [0.185, 0]]);
  poly(ctx, lerpColor(brick, ink, 0.28), [[0.06, 0], [0.055, -0.3], [0.165, -0.3], [0.185, 0]]);
  for (let i = 1; i < 6; i++) line(ctx, lerpColor(brick, pale, 0.25), 0.006, [[-0.18 + i * 0.003, -i * 0.05], [0.18 - i * 0.003, -i * 0.05]], 'butt');
  poly(ctx, body, [[-0.155, -0.3], [-0.092, -0.86], [0.092, -0.86], [0.155, -0.3]]);
  poly(ctx, lit, [[-0.155, -0.3], [-0.092, -0.86], [-0.045, -0.86], [-0.075, -0.3]]);
  poly(ctx, shade, [[0.06, -0.3], [0.036, -0.86], [0.092, -0.86], [0.155, -0.3]]);
  for (let i = 1; i < 7; i++) {
    const y = -0.3 - i * 0.08;
    const half = 0.155 - i * 0.009;
    line(ctx, seam, 0.006, [[-half, y], [half, y]], 'butt');
  }
  for (const [x, y] of [[-0.01, -0.44], [0, -0.7]]) {
    rect(ctx, white, x - 0.03, y - 0.04, 0.06, 0.075);
    rect(ctx, dark, x - 0.02, y - 0.03, 0.04, 0.055);
  }
  rect(ctx, trim, -0.045, -0.15, 0.09, 0.15, [0.045, 0.045, 0, 0]);
  line(ctx, white, 0.01, [[0, -0.14], [0, 0]], 'butt');
  // Gallery on struts
  for (const side of [-1, 1]) line(ctx, dark, 0.014, [[side * 0.17, -0.2], [side * 0.255, -0.3]]);
  rect(ctx, wood, -0.27, -0.315, 0.54, 0.025);
  line(ctx, white, 0.011, [[-0.265, -0.385], [0.265, -0.385]], 'butt');
  for (let i = 0; i <= 8; i++) line(ctx, white, 0.009, [[-0.265 + i * 0.06625, -0.385], [-0.265 + i * 0.06625, -0.31]], 'butt');
  // Cap
  ctx.fillStyle = trim;
  ctx.beginPath();
  ctx.moveTo(-0.115, -0.85);
  ctx.bezierCurveTo(-0.13, -0.98, -0.04, -1.03, 0.02, -1.02);
  ctx.bezierCurveTo(0.1, -1.0, 0.15, -0.93, 0.125, -0.85);
  ctx.closePath();
  ctx.fill();
  line(ctx, white, 0.018, [[-0.115, -0.853], [0.125, -0.853]]);
  ctx.save();
  ctx.translate(-0.005, -0.92);
  ctx.rotate(turn);
  for (let i = 0; i < 4; i++) {
    ctx.rotate(Math.PI / 2);
    ctx.fillStyle = withAlpha(pale, i % 2 ? 0.92 : 0.5);
    ctx.fillRect(0.012, -0.5, 0.085, 0.26);
    ctx.strokeStyle = dark;
    ctx.lineWidth = 0.008;
    ctx.beginPath();
    for (let k = 0; k <= 9; k++) {
      ctx.moveTo(-0.025, -0.5 + k * 0.042);
      ctx.lineTo(0.1, -0.5 + k * 0.042);
    }
    for (const x of [0.055, 0.098]) {
      ctx.moveTo(x, -0.5);
      ctx.lineTo(x, -0.122);
    }
    ctx.stroke();
    line(ctx, wood, 0.02, [[0, 0], [0, -0.52]], 'butt');
  }
  disc(ctx, trim, 0, 0, 0.032);
  disc(ctx, white, 0, 0, 0.014);
  ctx.restore();
}

/** White lift bridge over a canal that runs away from the viewer, 1 wide. */
function liftBridge(ctx: Ctx, { white, dark, wood }: Paint) {
  curve(ctx, dark, 0.05, [[-0.6, 0.03], [0, -0.08], [0.6, 0.03]]);
  curve(ctx, wood, 0.06, [[-0.6, -0.01], [0, -0.12], [0.6, -0.01]]);
  for (const x of [-0.5, -0.25, 0, 0.25, 0.5]) line(ctx, white, 0.022, [[x, -0.02 - (0.25 - x * x) * 0.36], [x, -0.22 - (0.25 - x * x) * 0.36]], 'butt');
  curve(ctx, white, 0.026, [[-0.6, -0.17], [0, -0.32], [0.6, -0.17]]);
  for (const x of [-0.36, -0.22]) line(ctx, white, 0.045, [[x, -0.06], [x, -0.84]], 'butt');
  line(ctx, white, 0.04, [[-0.4, -0.82], [-0.18, -0.82]]);
  line(ctx, white, 0.04, [[-0.66, -0.72], [0.36, -0.94]]);
  line(ctx, white, 0.03, [[-0.68, -0.7], [-0.62, -0.62]]);
  line(ctx, dark, 0.012, [[0.36, -0.92], [0.32, -0.16]], 'butt');
}

function cottage(ctx: Ctx, { roof, white, dark, brick }: Paint, trim: string) {
  rect(ctx, brick, 0.18, -0.92, 0.1, 0.25);
  rect(ctx, white, -0.44, -0.4, 0.88, 0.4);
  poly(ctx, roof, [[-0.54, -0.36], [-0.34, -0.8], [0.34, -0.8], [0.54, -0.36]]);
  for (const x of [-0.27, 0.25]) {
    rect(ctx, dark, x - 0.09, -0.3, 0.18, 0.17);
    line(ctx, white, 0.022, [[x, -0.3], [x, -0.13]], 'butt');
    for (const s of [-1, 1]) rect(ctx, trim, x + s * 0.13 - 0.035, -0.31, 0.07, 0.19);
  }
  rect(ctx, trim, -0.08, -0.27, 0.15, 0.27);
}

function duck(ctx: Ctx, coat: string, beak: string, dark: string) {
  shape(ctx, coat, [[-0.5, -0.34], [-0.2, -0.24], [0.14, -0.3], [0.32, -0.14], [0.16, 0.02], [-0.24, 0.02]]);
  disc(ctx, coat, 0.24, -0.42, 0.16);
  poly(ctx, beak, [[0.37, -0.46], [0.58, -0.38], [0.36, -0.34]]);
  disc(ctx, dark, 0.28, -0.46, 0.03);
}

const STAND: Pose = { hip: [0, -0.46], neck: [0.01, -0.78], arms: [[[-0.1, -0.6], [-0.09, -0.46]], [[0.11, -0.6], [0.12, -0.46]]], legs: [[[-0.03, -0.22], [-0.04, 0]], [[0.04, -0.22], [0.05, 0]]] };
const STROLL: Pose = { hip: [0, -0.46], neck: [0.03, -0.77], arms: [[[-0.1, -0.62], [-0.14, -0.48]], [[0.12, -0.6], [0.2, -0.52]]], legs: [[[0.0, -0.22], [-0.14, -0.03]], [[0.07, -0.24], [0.13, 0]]] };
const BEND: Pose = { hip: [-0.08, -0.5], neck: [0.2, -0.56], arms: [[[0.24, -0.36], [0.3, -0.16]], [[0.3, -0.36], [0.38, -0.14]]], legs: [[[-0.1, -0.26], [-0.14, 0]], [[-0.02, -0.26], [0.02, 0]]], nod: 0.5 };
const PEDAL: Pose = { hip: [-0.13, -0.66], neck: [0.02, -0.98], arms: [[[0.12, -0.86], [0.2, -0.76]], [[0.14, -0.82], [0.23, -0.74]]], legs: [[[0.06, -0.56], [0.04, -0.3]], [[0.04, -0.5], [-0.03, -0.18]]] };
const SHOOT: Pose = { hip: [0, -0.44], neck: [0.05, -0.74], arms: [[[0.16, -0.7], [0.19, -0.84]], [[0.18, -0.66], [0.21, -0.82]]], legs: [[[-0.02, -0.22], [-0.1, 0]], [[0.09, -0.24], [0.12, 0]]] };
const PUZZLE: Pose = { hip: [0, -0.46], neck: [0, -0.78], arms: [[[-0.14, -0.62], [-0.04, -0.5]], [[0.17, -0.8], [0.06, -0.97]]], legs: [[[-0.05, -0.22], [-0.07, 0]], [[0.05, -0.22], [0.07, 0]]], nod: 0.14 };
const PAINT: Pose = { hip: [0, -0.46], neck: [0.02, -0.77], arms: [[[-0.02, -0.58], [0.12, -0.56]], [[0.18, -0.68], [0.31, -0.74]]], legs: [[[-0.03, -0.22], [-0.05, 0]], [[0.05, -0.22], [0.06, 0]]] };
const PULL: Pose = { hip: [0, -0.46], neck: [-0.02, -0.77], arms: [[[0.1, -0.86], [0.2, -0.98]], [[0.12, -0.8], [0.24, -0.94]]], legs: [[[0.05, -0.24], [0.13, 0]], [[-0.05, -0.22], [-0.09, 0]]], nod: -0.3 };
const REST: Pose = { hip: [0, -0.05], neck: [-0.1, -0.35], arms: [[[-0.2, -0.2], [-0.24, -0.01]], [[0.04, -0.18], [0.16, -0.2]]], legs: [[[0.18, -0.2], [0.3, 0]], [[0.2, -0.16], [0.34, 0.02]]] };
const PUSH: Pose = { hip: [0, -0.45], neck: [0.08, -0.74], arms: [[[0.14, -0.54], [0.26, -0.44]], [[0.15, -0.52], [0.28, -0.42]]], legs: [[[-0.03, -0.22], [-0.16, -0.02]], [[0.08, -0.24], [0.11, 0]]] };

type Scene = (ctx: Ctx, paint: Paint, look: Look, other: Look, bright: string) => void;

function bunch(ctx: Ctx, paint: Paint, x: number, y: number, size: number, colors: readonly string[]) {
  for (const [i, dx] of [-0.32, 0, 0.32, -0.16, 0.16].entries()) place(ctx, x + dx * size, y + (i > 2 ? 0.04 : -0.02) * size, size, () => bloom(ctx, colors[i % colors.length], paint.ink, paint.pale, 0.2), dx * 0.5);
}

function bicycle(ctx: Ctx, { ink, pale, dark }: Paint, frame: string) {
  for (const x of [-0.27, 0.27]) {
    ctx.strokeStyle = withAlpha(pale, 0.9);
    ctx.lineWidth = 0.009;
    ctx.beginPath();
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI;
      ctx.moveTo(x - Math.cos(a) * 0.18, -0.19 - Math.sin(a) * 0.18);
      ctx.lineTo(x + Math.cos(a) * 0.18, -0.19 + Math.sin(a) * 0.18);
    }
    ctx.stroke();
    ctx.strokeStyle = ink;
    ctx.lineWidth = 0.034;
    ctx.beginPath();
    ctx.arc(x, -0.19, 0.175, 0, TAU);
    ctx.stroke();
  }
  line(ctx, frame, 0.034, [[-0.27, -0.19], [-0.15, -0.44], [0.17, -0.46], [0.0, -0.19], [-0.27, -0.19]]);
  line(ctx, frame, 0.034, [[0.0, -0.19], [-0.17, -0.55]]);
  line(ctx, frame, 0.034, [[0.27, -0.19], [0.17, -0.58]]);
  curve(ctx, dark, 0.03, [[0.16, -0.58], [0.2, -0.68], [0.24, -0.74]]);
  line(ctx, dark, 0.05, [[-0.23, -0.57], [-0.1, -0.57]]);
}

/** Small stories, 1 is one person tall, feet on y = 0. */
const SCENES: readonly Scene[] = [
  (ctx, paint, look, _, bright) => {
    rect(ctx, paint.wood, 0.26, -0.62, 0.2, 0.15, 0.02);
    bunch(ctx, paint, 0.36, -0.62, 0.4, paint.flowers);
    bicycle(ctx, paint, contrastingColor(paint.leaf, [bright, paint.white], 1.4));
    figure(ctx, look, PEDAL);
  },
  (ctx, paint, look, _, bright) => {
    figure(ctx, look, BEND);
    shape(ctx, paint.white, [[0.0, -0.7], [0.12, -0.8], [0.26, -0.78], [0.3, -0.66], [0.12, -0.64]]);
    poly(ctx, paint.wood, [[0.5, -0.18], [0.84, -0.18], [0.78, 0.02], [0.56, 0.02]]);
    bunch(ctx, paint, 0.67, -0.16, 0.42, [bright]);
  },
  (ctx, paint, look, other) => {
    // Two carry a long basket of blooms between them
    ctx.save();
    ctx.translate(-0.42, 0);
    figure(ctx, look, STROLL);
    ctx.restore();
    ctx.save();
    ctx.translate(0.44, 0);
    figure(ctx, other, STROLL);
    ctx.restore();
    poly(ctx, paint.wood, [[-0.26, -0.5], [0.36, -0.5], [0.3, -0.33], [-0.2, -0.33]]);
    bunch(ctx, paint, -0.1, -0.48, 0.36, paint.flowers);
    bunch(ctx, paint, 0.2, -0.48, 0.36, paint.flowers);
  },
  (ctx, paint, look, other) => {
    figure(ctx, look, SHOOT);
    rect(ctx, paint.ink, 0.17, -0.92, 0.13, 0.09, 0.02);
    disc(ctx, paint.white, 0.3, -0.875, 0.03);
    ctx.save();
    ctx.translate(0.86, 0);
    ctx.scale(-1, 1);
    figure(ctx, other, STAND);
    ctx.restore();
    bunch(ctx, paint, 0.74, -0.46, 0.4, paint.flowers);
  },
  (ctx, paint, look, _, bright) => {
    line(ctx, paint.wood, 0.03, [[0.42, 0], [0.5, -0.96]]);
    line(ctx, paint.wood, 0.03, [[0.7, 0], [0.54, -0.96]]);
    rect(ctx, paint.white, 0.33, -0.92, 0.4, 0.34);
    for (const [i, color] of [bright, ...paint.flowers].slice(0, 4).entries()) rect(ctx, color, 0.35, -0.74 + i * 0.037, 0.36, 0.034);
    line(ctx, paint.wood, 0.04, [[0.34, -0.56], [0.74, -0.56]]);
    figure(ctx, look, PAINT);
    disc(ctx, paint.wood, 0.14, -0.56, 0.08, 0.05);
  },
  (ctx, paint, look, _, bright) => {
    line(ctx, paint.white, 0.01, [[0.24, -0.96], [1.0, -1.72]], 'butt');
    poly(ctx, bright, [[1.0, -1.98], [1.2, -1.76], [1.0, -1.42], [0.82, -1.74]]);
    poly(ctx, lerpColor(bright, paint.pale, 0.4), [[1.0, -1.98], [1.2, -1.76], [1.0, -1.72]]);
    curve(ctx, bright, 0.02, [[1.0, -1.42], [1.08, -1.3], [0.98, -1.2], [1.08, -1.08]]);
    ctx.save();
    ctx.scale(0.8, 0.8);
    figure(ctx, look, PULL);
    ctx.restore();
  },
  (ctx, paint, look, _, bright) => {
    poly(ctx, bright, [[0.38, -0.46], [0.96, -0.46], [0.84, -0.16], [0.5, -0.16]]);
    bunch(ctx, paint, 0.56, -0.44, 0.42, paint.flowers);
    bunch(ctx, paint, 0.8, -0.44, 0.42, paint.flowers);
    line(ctx, paint.wood, 0.035, [[0.26, -0.42], [0.62, -0.2], [0.86, -0.14]]);
    disc(ctx, paint.ink, 0.9, -0.1, 0.1);
    disc(ctx, paint.white, 0.9, -0.1, 0.045);
    line(ctx, paint.wood, 0.035, [[0.54, -0.16], [0.52, 0]]);
    figure(ctx, look, PUSH);
  },
  (ctx, paint, look, other, bright) => {
    poly(ctx, bright, [[-0.5, -0.02], [0.8, -0.02], [0.94, 0.09], [-0.64, 0.09]]);
    for (const x of [-0.3, 0, 0.3, 0.6]) line(ctx, paint.white, 0.024, [[x, -0.02], [x * 1.12, 0.09]], 'butt');
    ctx.save();
    ctx.translate(-0.3, 0.03);
    figure(ctx, look, REST);
    ctx.translate(0.96, 0);
    ctx.scale(-1, 1);
    figure(ctx, other, REST);
    ctx.restore();
    disc(ctx, paint.white, 0.18, 0.02, 0.09, 0.03);
    rect(ctx, paint.wood, 0.1, -0.12, 0.17, 0.12, 0.02);
  },
  (ctx, paint, look) => {
    figure(ctx, look, STROLL);
    // A dog that wants to go back to the flowers
    line(ctx, paint.dark, 0.012, [[0.2, -0.52], [0.58, -0.3]], 'butt');
    const coat = contrastingColor(paint.leaf, [paint.wood, paint.white, paint.ink], 1.4);
    for (const x of [0.6, 0.66, 0.86, 0.91]) line(ctx, coat, 0.04, [[x, -0.16], [x, -0.02]]);
    line(ctx, coat, 0.13, [[0.63, -0.21], [0.87, -0.22]]);
    curve(ctx, coat, 0.03, [[0.92, -0.25], [1.0, -0.32], [0.98, -0.4]]);
    disc(ctx, coat, 0.57, -0.33, 0.075, 0.065);
    line(ctx, coat, 0.055, [[0.55, -0.31], [0.48, -0.3]]);
    disc(ctx, paint.ink, 0.465, -0.305, 0.016);
    disc(ctx, lerpColor(coat, paint.ink, 0.35), 0.62, -0.32, 0.03, 0.055);
  },
];

/** Two stripes of nearly one colour would run together. */
function unlikeEarlier(color: string, at: number, all: readonly string[]): boolean {
  const [r, g, b] = hexToRgb(color);
  return all.slice(0, at).every((other) => {
    const [r2, g2, b2] = hexToRgb(other);
    return Math.hypot(r - r2, g - g2, b - b2) > 26;
  });
}

type Layout = 'along' | 'across' | 'slant' | 'bend' | 'patch' | 'wrong';
const LAYOUTS: readonly Layout[] = ['along', 'slant', 'across', 'bend', 'along', 'patch', 'slant', 'across'];

// scheme-mode: semantic — flowers take the palette's colours, land and sky are mixed from it
export const tulipFieldWindmills: PatternGenerator = {
  name: 'tulip-field-windmills',
  displayName: 'Tulip Field Windmills',
  description:
    'Tulip fields in long colour stripes run between canals to a wide horizon, with lattice windmills, cyclists, flower pickers, bridges, boats and herons, and one field where the stripes went wrong.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
    const canals = getParam(options, paramDefs, 'canals');
    const visitors = getParam(options, paramDefs, 'visitors');
    const granularity = getParam(options, paramDefs, 'granularity');
    const plan = forkRand(rand);
    const plotAt = forkPlaces(rand);
    const standAt = forkPlaces(rand);
    const flowerAt = forkPlaces(rand);
    const skyAt = forkPlaces(rand);

    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    const unit = short / Math.min(granularity, Math.max(1, short / 50));

    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue } = tones;
    const one = pool[0];
    const tint = (share: number) => lerpColor(bg, one, share);
    const leaf = rich ? lerpColor(hue(130), ink, night ? 0.3 : 0.12) : tint(night ? 0.3 : 0.78);
    const water = rich ? relight(hue(208), night ? 38 : 68, 45) : tint(night ? 0.14 : 0.26);
    const vivid = pool.filter((color) => contrastRatio(color, leaf) >= 1.25);
    const paint: Paint = {
      ...tones,
      leaf: rich ? lerpColor(leaf, hue(80), 0.25) : tint(night ? 0.42 : 0.62),
      stem: rich ? leaf : tint(night ? 0.36 : 0.85),
      wood: rich ? relight(hue(28), night ? 48 : 44) : lerpColor(one, ink, night ? 0.35 : 0.1),
      water,
      brick: rich ? lerpColor(relight(hue(14), night ? 46 : 42, 45), ink, 0.12) : lerpColor(one, ink, night ? 0.4 : 0.05),
      roof: rich ? lerpColor(relight(hue(35), 44, 50), ink, 0.12) : tint(night ? 0.6 : 0.7),
      white: rich ? lerpColor(pale, bg, night ? 0.12 : 0.05) : pale,
      dark: lerpColor(ink, rich ? hue(28) : one, 0.18),
      flowers: rich ? [...(vivid.length > 2 ? vivid : pool), pale, lerpColor(hue(8), pale, 0.45)].filter(unlikeEarlier) : night ? [one, bg, pale] : [pale, tint(0.52), tint(0.26)],
    };
    const { white, wood, dark, flowers } = paint;

    // ── One camera: the higher the granularity, the higher it stands
    const horizon = height * mix(0.44, 0.2, clamp((granularity - 1) / 2.4, 0, 1));
    const deep = height - horizon;
    const vanish = width * (0.28 + plan() * 0.44);
    const back = (deep / unit) * 1.15;
    const near = (z: number) => 1 / (1 + z / back);
    const project = (x: number, z: number): Dot => [vanish + x * unit * near(z), horizon + deep * near(z)];
    const edgeOf = (z: number): readonly [number, number] => [-vanish / (unit * near(z)), (width - vanish) / (unit * near(z))];

    // ── Sky
    const skyHigh = rich ? (night ? lerpColor(bg, hue(225), 0.32) : lerpColor(relight(hue(205), 74, 45), pale, 0.1)) : tint(night ? 0.05 : 0.16);
    const skyLow = rich ? (night ? lerpColor(bg, hue(20), 0.42) : lerpColor(relight(hue(40), 88), pale, 0.4)) : tint(night ? 0.16 : 0.03);
    const air = ctx.createLinearGradient(0, 0, 0, horizon);
    air.addColorStop(0, skyHigh);
    air.addColorStop(1, skyLow);
    ctx.fillStyle = air;
    ctx.fillRect(0, 0, width, horizon + 1);
    const [sunX, sunY] = [width * (0.15 + plan() * 0.7), horizon * (0.35 + plan() * 0.35)];
    disc(ctx, rich ? lerpColor(hue(46), pale, night ? 0.45 : 0.3) : night ? one : lerpColor(bg, pale, 0.7), sunX, sunY, Math.min(unit * 0.09, horizon * 0.26));
    const cloud = lerpColor(skyHigh, pale, night ? 0.2 : 0.75);
    const cloudStep = unit * 0.62;
    for (let row = 0; row * unit * 0.2 < horizon * 0.72; row++) {
      for (let col = -1; col * cloudStep < width + cloudStep; col++) {
        const [there, dx, dy, size] = rolls(skyAt(col, row), 4);
        if (there > 0.62) continue;
        const [x, y, s] = [(col + dx * 0.8 + (row & 1) * 0.5) * cloudStep, (row + 0.35 + dy * 0.4) * unit * 0.2, unit * (0.07 + size * 0.07)];
        for (const [tone, drop] of [[lerpColor(cloud, skyHigh, 0.4), 0.1], [cloud, 0]] as const) {
          ctx.fillStyle = tone;
          ctx.beginPath();
          ctx.rect(x - s * 1.6, y - s * 0.05 + drop * s, s * 3.2, s * 0.32);
          for (const [bx, by, r] of [[-1.55, 0.1, 0.3], [-0.95, -0.12, 0.5], [-0.15, -0.34, 0.68], [0.7, -0.14, 0.52], [1.45, 0.08, 0.32]]) {
            ctx.moveTo(x + bx * s + r * s, y + by * s + drop * s);
            ctx.arc(x + bx * s, y + by * s + drop * s, r * s, 0, TAU);
          }
          ctx.fill('nonzero');
        }
      }
    }
    // Geese on their way
    const goose = lerpColor(skyLow, ink, night ? 0.1 : 0.75);
    const flocks = Math.max(1, Math.round(width / unit / 1.6));
    for (let i = 0; i < flocks; i++) {
      const [dx, dy, side] = rolls(skyAt(i, 700), 3);
      const [x, y, s] = [((i + dx) / flocks) * width, horizon * (0.12 + dy * 0.4), unit * 0.022];
      for (let k = -3; k <= 3; k++) {
        const [px, py] = [x + (side < 0.5 ? 1 : -1) * Math.abs(k) * s * 1.7, y + k * s * 0.8];
        line(ctx, night ? pale : goose, Math.max(1, s * 0.2), [[px - s, py - s * 0.35], [px, py], [px + s, py - s * 0.35]]);
      }
    }

    // ── Land
    const plotLong = 1.05;
    const laps = Math.max(3, Math.ceil((back * 7) / plotLong));
    const green = rich ? lerpColor(leaf, hue(80), 0.35) : tint(night ? 0.34 : 0.5);
    const far = lerpColor(green, skyLow, 0.45);
    ctx.fillStyle = far;
    ctx.fillRect(0, horizon, width, deep + 1);
    // The farthest fields are only thin lines of colour
    for (let y = horizon + deep * 0.012, i = 0; y < horizon + deep * near(laps * plotLong) + 1; i++) {
      const thick = Math.max(1.2, (y - horizon) * 0.05);
      const [from, long, color] = rolls(skyAt(i, 600), 3);
      for (let x = (from - 1) * width * 0.5; x < width; x += width * (0.24 + long * 0.3)) {
        rect(ctx, lerpColor(flowers[(Math.floor(color * 7) + i) % flowers.length], far, 0.42), x, y, width * (0.14 + color * 0.3), thick);
      }
      y += thick * 1.3;
    }
    // Trees, towers and mills in the haze
    const haze = lerpColor(skyLow, rich ? leaf : one, night ? 0.35 : 0.5);
    for (let i = 0; i * unit * 0.055 < width; i++) {
      const [there, dx, size, kind] = rolls(skyAt(i, 800), 4);
      const [x, s] = [(i + dx) * unit * 0.055, unit * (0.022 + size * 0.02)];
      if (there > 0.72) continue;
      if (kind < 0.06) {
        rect(ctx, haze, x - s * 0.3, horizon - s * 2.2, s * 0.6, s * 2.3);
        poly(ctx, haze, [[x - s * 0.42, horizon - s * 2.2], [x, horizon - s * 4], [x + s * 0.42, horizon - s * 2.2]]);
      } else if (kind < 0.5) disc(ctx, haze, x, horizon - s * 0.3, s * 1.2, s * 0.8);
      else disc(ctx, haze, x, horizon - s * 0.7, s * 0.42, s * 1.1);
    }

    interface Prop {
      z: number;
      draw: () => void;
    }
    const props: Prop[] = [];
    const stand = (x: number, z: number, size: number, draw: () => void, mirror = 1) => {
      const [px, py] = project(x, z);
      const s = size * unit * near(z);
      if (px < -s * 1.4 || px > width + s * 1.4 || s < 4) return;
      props.push({ z, draw: () => place(ctx, px, py, s, draw, 0, mirror) });
    };

    // Rows of fields from the horizon to the viewer, parted by canals and paths
    const plotWide = 1.3;
    const strip = 0.11;
    const shiftX = plan();
    const deck = Math.floor(plan() * LAYOUTS.length);
    const farmhouses = plan();
    /** The field that went wrong lies close to the viewer, near the middle. */
    const wrongCol = Math.floor(((width * (0.42 + plan() * 0.16) - vanish) / (unit * near(plotLong * 0.4))) / plotWide - shiftX);
    let farmerX = width / 2;
    const bankWidth = 0.055;
    const grass = lerpColor(green, rich ? hue(80) : bg, 0.2);
    const path = rich ? lerpColor(relight(hue(35), night ? 56 : 80, 40), pale, 0.2) : night ? tint(0.5) : tint(0.08);
    const glint = lerpColor(water, pale, night ? 0.35 : 0.6);
    const ditch = (corners: readonly Dot[], wide: boolean) => {
      poly(ctx, water, corners);
      const [a, b, c, d] = corners;
      for (const [t, from, to] of wide ? [[0.3, 0.1, 0.35], [0.62, 0.45, 0.8], [0.42, 0.72, 0.9]] : [[0.5, 0.15, 0.6]]) {
        const [left, right] = [between(a, d, t), between(b, c, t)];
        line(ctx, glint, clamp(Math.abs(d[1] - a[1]) * 0.09, 0.8, unit * 0.008), [between(left, right, from), between(left, right, to)]);
      }
    };
    for (let row = laps - 1; row >= 0; row--) {
      // The front row runs on below the picture
      const z0 = row > 0 ? row * plotLong : -back * 0.12;
      const z1 = (row + 1) * plotLong;
      const [lo, hi] = edgeOf(z1);
      const [crossRoll, crossSide] = rolls(plotAt(row, 9000), 2);
      const wet = crossRoll < canals;
      const crossing = wet ? 0.13 : 0.03;
      // Between two rows: water or ditch at the back, a path with grass in front of it
      const back0 = z1 - crossing;
      const rowTop = back0 - 0.075;
      ctx.fillStyle = grass;
      const [, yTop] = project(0, z1);
      const [, yLow] = project(0, z0);
      ctx.fillRect(0, yTop, width, yLow - yTop + 1);
      const flat = (from: number, to: number): Dot[] => {
        const [[, a], [, b]] = [project(0, to), project(0, from)];
        return [[0, a], [width, a], [width, b], [0, b]];
      };
      if (wet) ditch(flat(back0, z1 - 0.012), true);
      poly(ctx, path, flat(rowTop + 0.012, back0 - 0.018));

      for (let col = Math.floor(lo / plotWide - shiftX) - 1; (col + shiftX) * plotWide < hi + plotWide; col++) {
        const own = plotAt(row, col);
        const [sideRoll, tone, order, slope, kindRoll] = rolls(own, 5);
        const channel = sideRoll < canals * 0.72;
        const [x0, x1] = [(col + shiftX) * plotWide + bankWidth + (channel ? 0.1 : 0.01), (col + 1 + shiftX) * plotWide - bankWidth];
        const corners = [project(x0, rowTop), project(x1, rowTop), project(x1, z0 + 0.03), project(x0, z0 + 0.03)];
        if (Math.max(corners[1][0], corners[2][0]) < -unit * 0.2 || Math.min(corners[0][0], corners[3][0]) > width + unit * 0.2) continue;
        const left = (col + shiftX) * plotWide;
        if (channel) ditch([project(left - 0.01, z1 - 0.012), project(left + 0.1, z1 - 0.012), project(left + 0.1, z0), project(left - 0.01, z0)], false);
        const wrong = row === 0 && col === wrongCol;
        const layout: Layout = wrong ? 'wrong' : LAYOUTS[(((deck + col * 3 + row * 5) % 8) + 8) % 8];
        const start = Math.floor(tone * flowers.length);
        const step = order < 0.5 || flowers.length < 4 ? 1 : 3;
        const fog = 0.55 * clamp(1 - near(z0) / 0.42, 0, 1);
        const colorOf = (i: number) => lerpColor(flowers[(((start + i * step) % flowers.length) + flowers.length) % flowers.length], far, fog);
        const soil = lerpColor(lerpColor(leaf, ink, night ? 0.25 : 0.2), far, fog);
        ctx.save();
        ctx.beginPath();
        for (const [x, y] of corners) ctx.lineTo(x, y);
        ctx.closePath();
        ctx.fillStyle = soil;
        ctx.fill();
        ctx.clip();
        const s = strip * stripeWidth;
        const [zFar, zNear] = [rowTop + 0.04, z0 - 0.01];
        const tilt = (slope < 0.5 ? -1 : 1) * (0.55 + slope * 0.7);
        /** Sideways shift of a stripe at a depth. */
        const sway = (z: number, i: number): number => {
          const t = (zFar - z) / (zFar - zNear);
          if (layout === 'slant') return (z - z0) * tilt;
          if (layout === 'bend') return Math.sin(t * Math.PI) * 0.2 * (slope < 0.5 ? -1 : 1);
          if (layout === 'wrong') return Math.sin(t * 13 + i * 0.9) * 0.085 * (0.25 + t) + Math.sin(t * 5 + i * 0.35) * 0.1 * t;
          return 0;
        };
        interface Bed {
          /** Middle of the bed along its length. */
          at: (t: number) => Dot;
          color: string;
          wide: number;
          long: number;
        }
        const beds: Bed[] = [];
        if (layout === 'across') {
          const count = Math.max(3, Math.round((zFar - zNear) / (s * 0.95)));
          for (let i = 0; i < count; i++) {
            const z = mix(zFar, zNear, (i + 0.5) / count);
            const half = ((zFar - zNear) / count) * 0.43;
            poly(ctx, colorOf(i), [project(x0 - 0.1, z + half), project(x1 + 0.1, z + half), project(x1 + 0.1, z - half), project(x0 - 0.1, z - half)]);
            beds.push({ at: (t) => [mix(x0, x1, t), z], color: colorOf(i), wide: half * 2, long: x1 - x0 });
          }
        } else if (layout === 'patch') {
          const [nx, nz] = [Math.max(3, Math.round((x1 - x0) / (s * 2))), Math.max(2, Math.round((zFar - zNear) / (s * 2.2)))];
          for (let j = 0; j < nz; j++) {
            for (let i = 0; i < nx; i++) {
              const [xa, xb] = [mix(x0, x1, (i + 0.05) / nx), mix(x0, x1, (i + 0.95) / nx)];
              const [za, zb] = [mix(zFar, zNear, (j + 0.06) / nz), mix(zFar, zNear, (j + 0.94) / nz)];
              poly(ctx, colorOf(i + j), [project(xa, za), project(xb, za), project(xb, zb), project(xa, zb)]);
              for (const t of [0.25, 0.75]) beds.push({ at: (u) => [mix(xa, xb, t), mix(za, zb, u)], color: colorOf(i + j), wide: (xb - xa) / 2, long: za - zb });
            }
          }
        } else {
          const count = Math.max(4, Math.round((x1 - x0) / s));
          const extra = layout === 'slant' ? Math.ceil((Math.abs(tilt) * plotLong) / s) + 1 : layout === 'along' ? 0 : 3;
          const pieces = layout === 'along' || layout === 'slant' ? 1 : 22;
          for (let i = -extra; i < count + extra; i++) {
            const middle = mix(x0, x1, (i + 0.5) / count);
            const half = ((x1 - x0) / count) * 0.43 * (layout === 'wrong' ? 0.9 : 1);
            const [one1, two]: [Dot[], Dot[]] = [[], []];
            for (let k = 0; k <= pieces; k++) {
              const z = mix(zFar, zNear, k / pieces);
              one1.push(project(middle - half + sway(z, i), z));
              two.push(project(middle + half + sway(z, i), z));
            }
            const color = colorOf(i);
            poly(ctx, color, [...one1, ...two.reverse()]);
            beds.push({ at: (t) => {
              const z = mix(zFar, zNear, t);
              return [middle + sway(z, i), z];
            }, color, wide: half * 2, long: zFar - zNear });
          }
        }
        // Rows of blooms, single flowers where they are big enough
        const size = unit * near((z0 + z1) / 2);
        const bulb = 0.032;
        if (bulb * size > 2 && beds.length > 0) {
          for (const [b, bed] of beds.entries()) {
            const lanes = Math.max(1, Math.round(bed.wide / 0.034));
            const count = Math.min(60, Math.round(bed.long / 0.036));
            const lightC = lerpColor(bed.color, pale, 0.34);
            const darkC = lerpColor(bed.color, ink, 0.22);
            const dabs: [Dot[], Dot[]] = [[], []];
            for (let k = 0; k < count; k++) {
              for (let lane = 0; lane < lanes; lane++) {
                const [jx, jz, pickC] = rolls(flowerAt(row, col, b * 100 + k, lane), 3);
                const [x, z] = bed.at((k + 0.5 + (jz - 0.5) * 0.5) / count);
                const across = ((lane + 0.5) / lanes - 0.5) * bed.wide * 0.92 + (jx - 0.5) * 0.012;
                const [px, py] = layout === 'across' ? project(x, z - across) : project(x + across, z);
                const r = bulb * unit * near(z);
                if (px < -r || px > width + r || py > height + r * 3) continue;
                if (r > 7) {
                  line(ctx, paint.stem, r * 0.13, [[px, py + r * 0.5], [px, py]], 'butt');
                  place(ctx, px, py + r * 0.2, r * 2.5, () => bloom(ctx, pickC < 0.3 ? lightC : bed.color, ink, pale, jx));
                } else if (pickC < 0.75) dabs[pickC < 0.4 ? 0 : 1].push([px, py]);
              }
            }
            for (const [i, color] of [lightC, darkC].entries()) {
              ctx.fillStyle = color;
              ctx.beginPath();
              for (const [px, py] of dabs[i]) {
                const r = (bulb * unit * (py - horizon)) / deep;
                if (r < 3) ctx.rect(px - r * 0.32, py - r * 0.42, r * 0.64, r * 0.84);
                else {
                  ctx.moveTo(px + r * 0.34, py);
                  ctx.ellipse(px, py, r * 0.34, r * 0.46, 0, 0, TAU);
                }
              }
              ctx.fill();
            }
          }
        }
        ctx.restore();

        // ── Who and what stands along the field
        const banks = standAt(row, col);
        const [millRoll, millX, millTurn, look2, trimRoll, homeX] = rolls(banks, 6);
        const trim = rich ? pick([hue(212), hue(130), hue(8)], trimRoll) : one;
        const trims = contrastingColor(white, [trim, ink], 1.8);
        const z = back0 - 0.045;
        const millHere = ((col * 2 + row * 3 + Math.floor(farmhouses * 4)) % 4 + 4) % 4 === 0;
        if (millHere && row < laps * 0.8) {
          const mx = mix(x0 + 0.2, x1 - 0.2, millX);
          stand(mx, back0 - 0.05, 0.86 + millRoll * 0.16, () => {
            shape(ctx, grass, [[-0.4, 0.01], [-0.2, -0.05], [0.2, -0.05], [0.42, 0.01], [0, 0.05]]);
            windmill(ctx, paint, millTurn * (Math.PI / 2), look2, trims);
          });
        } else if (millRoll < 0.3 && row > 0) stand(mix(x0 + 0.1, x1 - 0.1, homeX), z + 0.01, 0.24, () => cottage(ctx, paint, trims));
        if (channel) stand(left + 0.045, rowTop + 0.03, 0.3, () => liftBridge(ctx, paint));
        if (wet) {
          const [boat, bx, bird, wx] = rolls(banks, 4);
          const zWater = z1 - crossing * 0.62;
          if (boat < 0.32) stand(mix(x0, x1, bx), zWater, 0.34, () => {
            const cargo = [colorOf(0), colorOf(1), colorOf(2)];
            for (const [i, x] of [-0.24, -0.08, 0.08, 0.24].entries()) bunch(ctx, paint, x, -0.1, 0.26, [cargo[i % 3]]);
            ctx.fillStyle = dark;
            ctx.beginPath();
            ctx.moveTo(-0.52, -0.16);
            ctx.quadraticCurveTo(-0.44, 0.05, -0.28, 0.05);
            ctx.lineTo(0.32, 0.05);
            ctx.quadraticCurveTo(0.46, 0.04, 0.54, -0.17);
            ctx.quadraticCurveTo(0.3, -0.09, 0, -0.09);
            ctx.quadraticCurveTo(-0.3, -0.09, -0.52, -0.16);
            ctx.fill();
            curve(ctx, trims, 0.022, [[-0.49, -0.11], [0, -0.05], [0.5, -0.12]]);
            line(ctx, glint, 0.014, [[-0.62, 0.07], [0.62, 0.07]]);
          }, bx < 0.5 ? 1 : -1);
          else if (boat < 0.62) for (const d of [0, 0.075, 0.14]) stand(mix(x0, x1, bx) + d, zWater + d * 0.1, d ? 0.03 : 0.045, () => duck(ctx, d ? wood : white, rich ? hue(35) : dark, ink));
          if (bird < 0.4) stand(mix(x0, x1, wx), z1 - crossing * 0.8, 0.15, () => heron(ctx, lerpColor(white, water, 0.3), ink, rich ? hue(35) : wood), wx < 0.5 ? 1 : -1);
        }
        const people = forkRand(banks);
        for (let i = 0; i < 3; i++) {
          const [there, px, which, side, bright] = rolls(people, 5);
          const who = forkRand(people);
          const [look, other] = [dress(tones, green, who), dress(tones, green, who)];
          if (there > visitors * 0.72) continue;
          const scene = SCENES[(Math.floor(which * 3) + col * 2 + row * 4 + i * 4 + deck) % SCENES.length] ?? SCENES[Math.floor(which * SCENES.length)];
          const tall = 0.165;
          stand(mix(x0, x1, (i + 0.15 + px * 0.7) / 3), z - 0.012 - i * 0.02, tall, () => scene(ctx, paint, look, other, colorOf(Math.floor(bright * 5))), side < 0.5 ? 1 : -1);
        }
        if (wrong) {
          const farmer = dress(tones, green, forkRand(people));
          const spot = mix(x0, x1, crossSide < 0.5 ? 0.3 : 0.66);
          farmerX = project(spot, plotLong * 0.3)[0];
          stand(spot, plotLong * 0.3, 0.24, () => {
            disc(ctx, withAlpha(ink, 0.25), 0, 0.01, 0.2, 0.05);
            figure(ctx, farmer, PUZZLE);
            poly(ctx, paint.roof, [[-0.15, -0.96], [0.17, -1.0], [0.08, -1.03], [0.05, -1.12], [-0.08, -1.11], [-0.07, -1.0]]);
          });
        }
      }
      // What stands on this row goes over the land behind it, before the next row covers its feet
      props.sort((a, b) => b.z - a.z);
      for (const { draw } of props.filter(({ z }) => z > z0 + 0.01)) draw();
      const rest = props.filter(({ z }) => z <= z0 + 0.01);
      props.length = 0;
      props.push(...rest);
    }
    for (const { draw } of props) draw();

    // ── Tulips right in front of the viewer
    const tall = unit * 0.3;
    const pitch = tall * 0.21;
    for (const layer of [0, 1]) {
      for (let i = -1; i * pitch < width + pitch; i++) {
        const [dx, high, color, lean, open] = rolls(flowerAt(i, layer, 7777), 5);
        const x = (i + dx * 0.8) * pitch;
        // They grow in clumps and leave the view open to the field that went wrong
        const clump = 0.5 - Math.cos(((x - farmerX) / unit) * 3.3) * 0.5;
        const y = height + tall * (1.12 - clump ** 1.6 * 0.9 + layer * 0.12 - high * 0.14);
        if (y - tall * 1.1 > height) continue;
        const tint2 = flowers[Math.floor(color * flowers.length)];
        place(ctx, x, y, tall * (0.9 + high * 0.2), () => tulip(ctx, tint2, paint, lean * 2 - 1, open));
      }
    }
    ctx.restore();
  },
};
