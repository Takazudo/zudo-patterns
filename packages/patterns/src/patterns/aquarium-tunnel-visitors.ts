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
  { type: 'slider', key: 'tunnelSize', label: 'Tunnel Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'seaLife', label: 'Sea Life', min: 0.35, max: 1, step: 0.05, defaultValue: 0.8 },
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

/** The same hue at another lightness. Greys stay grey. */
function relight(color: string, lightness: number): string {
  const { h, s } = rgbToHsl(...hexToRgb(color));
  return rgbToHex(...hslToRgb(h, s < 10 ? s : Math.max(38, Math.min(72, s)), lightness));
}

// ── Animals, about 1 long around (0, 0) ─────────────────────────────────────

interface Coat {
  back: string;
  belly: string;
  mark: string;
  dark: string;
}

type Animal = (ctx: Ctx, coat: Coat, rand: Rand) => void;

/** Ray from below, head up: this is the side that visitors see. */
const ray: Animal = (ctx, { back, belly, mark, dark }) => {
  const wings = (s: number, dy: number) => {
    ctx.beginPath();
    ctx.moveTo(-0.07 * s, -0.27 * s + dy);
    ctx.quadraticCurveTo(0, -0.24 * s + dy, 0.07 * s, -0.27 * s + dy);
    ctx.bezierCurveTo(0.17 * s, -0.24 * s + dy, 0.33 * s, -0.12 * s + dy, 0.54 * s, 0.05 * s + dy);
    ctx.bezierCurveTo(0.36 * s, 0.03 * s + dy, 0.2 * s, 0.1 * s + dy, 0.09 * s, 0.27 * s + dy);
    ctx.quadraticCurveTo(0, 0.31 * s + dy, -0.09 * s, 0.27 * s + dy);
    ctx.bezierCurveTo(-0.2 * s, 0.1 * s + dy, -0.36 * s, 0.03 * s + dy, -0.54 * s, 0.05 * s + dy);
    ctx.bezierCurveTo(-0.33 * s, -0.12 * s + dy, -0.17 * s, -0.24 * s + dy, -0.07 * s, -0.27 * s + dy);
    ctx.fill();
  };
  curve(ctx, back, 0.022, [[0, 0.24], [0.03, 0.42], [-0.02, 0.6], [0.05, 0.78]]);
  for (const side of [-1, 1]) curve(ctx, back, 0.05, [[side * 0.06, -0.24], [side * 0.075, -0.31], [side * 0.045, -0.36]]);
  ctx.fillStyle = back;
  wings(1, 0);
  ctx.fillStyle = belly;
  wings(0.87, 0.005);
  ctx.strokeStyle = mark;
  ctx.lineWidth = 0.012;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const side of [-1, 1]) {
    for (let i = 0; i < 5; i++) {
      ctx.moveTo(side * (0.06 + i * 0.004), -0.055 + i * 0.03);
      ctx.quadraticCurveTo(side * 0.09, -0.06 + i * 0.03, side * (0.125 - i * 0.008), -0.035 + i * 0.03);
    }
  }
  ctx.stroke();
  curve(ctx, dark, 0.014, [[-0.075, -0.145], [0, -0.115], [0.075, -0.145]]);
  for (const side of [-1, 1]) disc(ctx, dark, side * 0.05, -0.19, 0.014, 0.017);
};

const shark: Animal = (ctx, { back, belly, mark, dark }) => {
  const body = () => {
    ctx.beginPath();
    ctx.moveTo(0.5, -0.02);
    ctx.bezierCurveTo(0.38, -0.11, 0.2, -0.13, 0.04, -0.125);
    ctx.bezierCurveTo(-0.14, -0.12, -0.28, -0.05, -0.37, -0.035);
    ctx.quadraticCurveTo(-0.45, -0.1, -0.52, -0.24);
    ctx.quadraticCurveTo(-0.45, -0.08, -0.43, 0.0);
    ctx.quadraticCurveTo(-0.46, 0.07, -0.5, 0.13);
    ctx.quadraticCurveTo(-0.42, 0.09, -0.36, 0.02);
    ctx.bezierCurveTo(-0.2, 0.07, 0.0, 0.12, 0.2, 0.1);
    ctx.bezierCurveTo(0.34, 0.09, 0.44, 0.06, 0.5, -0.02);
  };
  ctx.fillStyle = lerpColor(back, dark, 0.22);
  ctx.beginPath();
  ctx.moveTo(0.02, 0.06);
  ctx.quadraticCurveTo(-0.06, 0.17, -0.16, 0.21);
  ctx.quadraticCurveTo(-0.12, 0.1, -0.1, 0.05);
  ctx.fill();
  ctx.fillStyle = back;
  ctx.beginPath();
  ctx.moveTo(0.12, -0.11);
  ctx.quadraticCurveTo(0.0, -0.18, -0.06, -0.29);
  ctx.quadraticCurveTo(-0.07, -0.18, -0.05, -0.1);
  ctx.moveTo(-0.24, -0.06);
  ctx.lineTo(-0.32, -0.12);
  ctx.lineTo(-0.3, -0.04);
  ctx.fill();
  body();
  ctx.fill();
  ctx.save();
  body();
  ctx.clip();
  ctx.fillStyle = belly;
  ctx.beginPath();
  ctx.moveTo(0.52, 0.0);
  ctx.bezierCurveTo(0.3, 0.02, 0.0, 0.06, -0.36, 0.0);
  ctx.lineTo(-0.4, 0.2);
  ctx.lineTo(0.5, 0.2);
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = back;
  ctx.beginPath();
  ctx.moveTo(0.22, 0.045);
  ctx.quadraticCurveTo(0.12, 0.2, -0.02, 0.29);
  ctx.quadraticCurveTo(0.02, 0.14, 0.08, 0.05);
  ctx.fill();
  ctx.strokeStyle = mark;
  ctx.lineWidth = 0.009;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let i = 0; i < 4; i++) {
    ctx.moveTo(0.27 - i * 0.022, -0.055);
    ctx.quadraticCurveTo(0.25 - i * 0.022, -0.02, 0.265 - i * 0.022, 0.02);
  }
  ctx.stroke();
  curve(ctx, dark, 0.01, [[0.45, 0.025], [0.4, 0.045], [0.34, 0.04]]);
  disc(ctx, dark, 0.385, -0.035, 0.013);
};

const whaleShark: Animal = (ctx, { back, belly, dark }) => {
  const body = () => {
    ctx.beginPath();
    ctx.moveTo(0.5, -0.07);
    ctx.bezierCurveTo(0.42, -0.16, 0.2, -0.17, 0.0, -0.15);
    ctx.bezierCurveTo(-0.18, -0.13, -0.32, -0.05, -0.4, -0.03);
    ctx.quadraticCurveTo(-0.47, -0.14, -0.56, -0.24);
    ctx.quadraticCurveTo(-0.5, -0.06, -0.47, 0.01);
    ctx.quadraticCurveTo(-0.5, 0.08, -0.52, 0.12);
    ctx.quadraticCurveTo(-0.44, 0.08, -0.39, 0.03);
    ctx.bezierCurveTo(-0.2, 0.09, 0.05, 0.16, 0.26, 0.14);
    ctx.bezierCurveTo(0.42, 0.13, 0.51, 0.06, 0.5, -0.07);
  };
  ctx.fillStyle = back;
  ctx.beginPath();
  ctx.moveTo(-0.02, -0.14);
  ctx.quadraticCurveTo(-0.12, -0.2, -0.16, -0.27);
  ctx.quadraticCurveTo(-0.17, -0.18, -0.15, -0.11);
  ctx.fill();
  body();
  ctx.fill();
  ctx.save();
  body();
  ctx.clip();
  ctx.fillStyle = belly;
  ctx.beginPath();
  ctx.moveTo(0.52, 0.02);
  ctx.bezierCurveTo(0.26, 0.05, 0.0, 0.08, -0.4, 0.01);
  ctx.lineTo(-0.4, 0.25);
  ctx.lineTo(0.55, 0.25);
  ctx.fill();
  ctx.beginPath();
  for (let row = 0; row < 4; row++) {
    for (let i = 0; i < 15; i++) {
      const x = 0.44 - i * 0.056 - (row % 2) * 0.028;
      const y = -0.125 + row * 0.042 + (1 - Math.abs(x)) * -0.012 + Math.max(0, -x) * 0.12;
      const r = 0.0105 - i * 0.0003;
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
  }
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = lerpColor(back, dark, 0.15);
  ctx.beginPath();
  ctx.moveTo(0.2, 0.08);
  ctx.quadraticCurveTo(0.12, 0.24, 0.0, 0.31);
  ctx.quadraticCurveTo(0.02, 0.18, 0.06, 0.09);
  ctx.fill();
  curve(ctx, dark, 0.012, [[0.5, -0.02], [0.44, 0.0], [0.38, -0.005]]);
  disc(ctx, dark, 0.4, -0.03, 0.012);
};

const turtle: Animal = (ctx, { back, belly, mark, dark }) => {
  const skin = lerpColor(belly, back, 0.35);
  const flipper = (points: Dot[]) => shape(ctx, skin, points);
  flipper([[0.17, -0.12], [0.24, -0.3], [0.1, -0.46], [-0.02, -0.5], [0.03, -0.36], [0.05, -0.18]]);
  flipper([[0.17, 0.12], [0.24, 0.3], [0.1, 0.46], [-0.02, 0.5], [0.03, 0.36], [0.05, 0.18]]);
  flipper([[-0.2, -0.13], [-0.32, -0.26], [-0.42, -0.24], [-0.36, -0.13], [-0.26, -0.06]]);
  flipper([[-0.2, 0.13], [-0.32, 0.26], [-0.42, 0.24], [-0.36, 0.13], [-0.26, 0.06]]);
  disc(ctx, skin, 0.38, 0, 0.12, 0.085);
  disc(ctx, dark, 0.42, -0.045, 0.014);
  disc(ctx, dark, 0.42, 0.045, 0.014);
  const shell: Dot[] = [[0.3, 0], [0.2, -0.18], [0, -0.24], [-0.2, -0.17], [-0.34, 0], [-0.2, 0.17], [0, 0.24], [0.2, 0.18]];
  shape(ctx, dark, shell.map(([x, y]) => [x * 1.05, y * 1.06] as const));
  shape(ctx, back, shell);
  const plate = mark;
  for (const x of [-0.17, 0, 0.16]) poly(ctx, plate, [[x + 0.07, 0], [x + 0.035, -0.065], [x - 0.035, -0.065], [x - 0.07, 0], [x - 0.035, 0.065], [x + 0.035, 0.065]]);
  for (const side of [-1, 1]) for (const x of [-0.13, -0.01, 0.11]) poly(ctx, plate, [[x + 0.05, side * 0.085], [x + 0.045, side * 0.15], [x - 0.04, side * 0.17], [x - 0.055, side * 0.085]]);
};

const jelly: Animal = (ctx, { back, belly, mark }, rand) => {
  const [sway] = rolls(rand, 1);
  for (const [i, x] of [-0.17, -0.09, 0, 0.09, 0.17].entries()) {
    const w = (sway - 0.5) * 0.3;
    curve(ctx, i % 2 ? belly : mark, i === 2 ? 0.05 : 0.022, [[x, 0], [x + 0.05 + w * 0.3, 0.2], [x - 0.05 + w * 0.6, 0.4], [x + 0.03 + w, 0.56 + (i % 2) * 0.1]]);
  }
  ctx.fillStyle = back;
  ctx.beginPath();
  ctx.moveTo(-0.27, 0.03);
  ctx.bezierCurveTo(-0.28, -0.38, 0.28, -0.38, 0.27, 0.03);
  for (let i = 0; i < 6; i++) ctx.quadraticCurveTo(0.225 - i * 0.09, 0.08, 0.18 - i * 0.09, 0.03);
  ctx.fill();
  ctx.fillStyle = belly;
  ctx.beginPath();
  ctx.ellipse(0, -0.1, 0.17, 0.11, 0, Math.PI, TAU);
  ctx.fill();
};

/** Flat reef fish with bands. */
const bandFish: Animal = (ctx, { back, belly, mark, dark }, rand) => {
  const [tall] = rolls(rand, 1);
  const h = 0.2 + tall * 0.14;
  ctx.fillStyle = mark;
  ctx.beginPath();
  ctx.moveTo(-0.28, 0);
  ctx.lineTo(-0.5, -0.19);
  ctx.quadraticCurveTo(-0.43, 0, -0.5, 0.19);
  ctx.closePath();
  ctx.moveTo(0.12, -h * 0.8);
  ctx.quadraticCurveTo(-0.12, -h * 1.75, -0.24, -h * 1.1);
  ctx.lineTo(-0.2, -h * 0.4);
  ctx.moveTo(0.06, h * 0.8);
  ctx.quadraticCurveTo(-0.12, h * 1.6, -0.22, h * 1.0);
  ctx.lineTo(-0.2, h * 0.4);
  ctx.fill();
  const body = () => {
    ctx.beginPath();
    ctx.moveTo(0.42, 0.01);
    ctx.bezierCurveTo(0.24, -h * 1.35, -0.18, -h * 1.25, -0.34, 0);
    ctx.bezierCurveTo(-0.18, h * 1.25, 0.24, h * 1.35, 0.42, 0.01);
  };
  body();
  ctx.fillStyle = back;
  ctx.fill();
  ctx.save();
  body();
  ctx.clip();
  for (const x of [0.12, -0.08, -0.26]) rect(ctx, belly, x - 0.035, -0.5, 0.07, 1);
  ctx.restore();
  disc(ctx, belly, 0.28, -0.03, 0.042);
  disc(ctx, dark, 0.285, -0.03, 0.022);
};

const HEROES: readonly Animal[] = [ray, shark, turtle, whaleShark];

// ── The tunnel. Its floor is y = 0, its opening 2 · HALF wide, up is negative. ──

const HALF = 0.76;
const CURB = -0.13;
const RISE = 0.8;
const PITCH_X = HALF * 2 + 0.14;
const PITCH_Y = 1.1;
const EYE = -0.33;
/** Ribs and their distance in depth */
const RIBS = 6;
const STEP = 1.55;
const shrink = (depth: number) => 1 / (1 + 0.3 * depth);

const LOOK: Pose = { hip: [0, -0.46], neck: [-0.01, -0.78], arms: [[[-0.07, -0.6], [-0.03, -0.44]], [[0.07, -0.6], [0.06, -0.44]]], legs: [[[-0.03, -0.24], [-0.06, 0]], [[0.03, -0.24], [0.05, 0]]], nod: -0.5 };
const POINT: Pose = { hip: [0, -0.46], neck: [-0.01, -0.78], arms: [[[-0.07, -0.6], [-0.03, -0.44]], [[0.13, -0.84], [0.29, -1.0]]], legs: [[[-0.03, -0.24], [-0.06, 0]], [[0.03, -0.24], [0.05, 0]]], nod: -0.55 };
const PRESS: Pose = { hip: [-0.06, -0.45], neck: [0.06, -0.76], arms: [[[0.16, -0.78], [0.27, -0.88]], [[0.14, -0.64], [0.27, -0.7]]], legs: [[[-0.08, -0.23], [-0.17, 0]], [[0.0, -0.23], [-0.03, 0]]], nod: 0.08 };
const PHOTO: Pose = { hip: [0, -0.46], neck: [-0.02, -0.78], arms: [[[0.12, -0.74], [0.2, -0.95]], [[0.13, -0.7], [0.22, -0.92]]], legs: [[[-0.04, -0.24], [-0.08, 0]], [[0.03, -0.24], [0.05, 0]]], nod: -0.4 };
const STROLL: Pose = { hip: [0, -0.46], neck: [0.01, -0.78], arms: [[[-0.09, -0.62], [-0.05, -0.48]], [[0.1, -0.62], [0.17, -0.5]]], legs: [[[-0.05, -0.25], [-0.16, -0.03]], [[0.09, -0.25], [0.12, 0]]], nod: -0.25 };
const RIDE: Pose = { hip: [0, -0.06], neck: [0.0, -0.38], arms: [[[0.12, -0.32], [0.2, -0.5]], [[0.12, -0.44], [0.24, -0.6]]], legs: [[[0.12, -0.02], [0.1, 0.18]], [[0.14, -0.01], [0.14, 0.2]]], nod: -0.4 };

interface Sea {
  /** Water at the glass, further away and at the bright end */
  deep: string;
  mid: string;
  light: string;
  coats: string[];
}

// scheme-mode: semantic — blues and greens of the palette for the water, bg and the palest tone for light, foregrounds for fish and clothes
export const aquariumTunnelVisitors: PatternGenerator = {
  name: 'aquarium-tunnel-visitors',
  displayName: 'Aquarium Tunnel Visitors',
  description:
    'Glass tunnels under a big aquarium: rays, sharks, a whale shark, turtles and shoals pass over the ribs, ripples of light run across the floor, and visitors point, stare, take pictures and press their noses to the glass.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;
    const tunnelSize = getParam(options, paramDefs, 'tunnelSize');
    const seaLife = getParam(options, paramDefs, 'seaLife');
    const visitors = getParam(options, paramDefs, 'visitors');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const tunnelAt = forkPlaces(rand);
    const outsideAt = forkPlaces(rand);

    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue } = tones;
    const [slide, lift, turn, tint] = rolls(whole, 4);
    const unit = (1.0 * tunnelSize * Math.min(width, height)) / granularity;
    const seaOf = (degrees: number): Sea => {
      const blue = hue(degrees);
      const mid = relight(blue, night ? 50 : 47);
      return {
        deep: relight(blue, rich ? 23 : 27),
        mid: rich ? mid : relight(blue, 45),
        light: lerpColor(relight(blue, 80), pale, rich ? 0.15 : 0.4),
        coats: pool.filter((color) => contrastRatio(color, mid) >= 1.35 && contrastRatio(color, ink) >= 1.7),
      };
    };
    const seas = [205, tint < 0.5 ? 175 : 235, 205, tint < 0.5 ? 250 : 170].map(seaOf);
    const steel = lerpColor(ink, seas[0].deep, 0.35);

    ctx.fillStyle = seas[0].deep;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [ox, oy] = [(slide - 0.5) * 0.5, 0.45 + (lift - 0.5) * 0.06];
    ctx.translate(ox, oy);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const [left, right, top, bottom] = [-halfW - ox, halfW - ox, -halfH - oy, halfH - oy];
    const thin = (w: number) => Math.max(w, 0.8 / unit);
    const heroTurn = Math.floor(turn * HEROES.length);

    const coatOf = (sea: Sea, fade: number, roll: number, natural: boolean): Coat => {
      const back = natural || sea.coats.length === 0 ? lerpColor(sea.deep, ink, 0.35) : pick(sea.coats, roll);
      const toWater = (color: string) => lerpColor(color, sea.light, fade);
      return {
        back: toWater(back),
        belly: toWater(natural ? lerpColor(pale, sea.light, 0.2) : contrastingColor(back, [pale, ink], 1.5)),
        mark: toWater(natural ? lerpColor(sea.deep, sea.light, 0.45) : lerpColor(back, ink, 0.35)),
        dark: toWater(ink),
      };
    };
    const put = (animal: Animal, coat: Coat, x: number, y: number, size: number, angle: number, mirror: number, own: Rand) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      ctx.scale(size * mirror, size);
      animal(ctx, coat, own);
      ctx.restore();
    };
    /** Little fish that follow each other along a curve. */
    const shoal = (path: (t: number) => Dot, count: number, spread: number, size: (t: number) => number, color: string, shine: string, own: Rand) => {
      for (let i = 0; i < count; i++) {
        const [t, off, wag] = rolls(own, 3);
        const [x, y] = path(t);
        const [nx, ny] = path(Math.min(1, t + 0.02));
        const a = Math.atan2(ny - y, nx - x) + (wag - 0.5) * 0.35;
        const s = size(t);
        const o = (off - 0.5) * 2 * spread * s * 9 * Math.sin(Math.PI * (0.12 + t * 0.76));
        const [px, py] = [x - Math.sin(a) * o, y + Math.cos(a) * o];
        ctx.fillStyle = i % 3 ? color : shine;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(a);
        ctx.beginPath();
        ctx.moveTo(s, 0);
        ctx.quadraticCurveTo(s * 0.2, -s * 0.55, -s * 0.6, -s * 0.05);
        ctx.lineTo(-s * 1.15, -s * 0.4);
        ctx.lineTo(-s * 0.98, 0);
        ctx.lineTo(-s * 1.15, s * 0.4);
        ctx.lineTo(-s * 0.6, s * 0.05);
        ctx.quadraticCurveTo(s * 0.2, s * 0.55, s, 0);
        ctx.fill();
        ctx.restore();
      }
    };

    for (let row = Math.floor(top / PITCH_Y); (row - 1) * PITCH_Y < bottom; row++) {
      const y0 = row * PITCH_Y;
      const shift = (((row % 2) + 2) % 2) * 0.5 * PITCH_X;
      for (let col = Math.floor((left - shift) / PITCH_X) - 1; col * PITCH_X + shift - PITCH_X < right; col++) {
        const x0 = col * PITCH_X + shift;
        if (x0 + PITCH_X / 2 < left - 0.15 || x0 - PITCH_X / 2 > right + 0.15) continue;
        const own = tunnelAt(col, row);
        const [look, heroSide, second, theme] = rolls(own, 4);
        const animals = forkRand(own);
        const crowd = forkRand(own);
        const water = forkRand(own);
        const sea = seas[(((col + row * 2) % 4) + 4) % 4];
        const vx = (look - 0.5) * 0.36;
        const at = (x: number, y: number, depth: number): Dot => {
          const s = shrink(depth);
          return [vx + (x - vx) * s, EYE + (y - EYE) * s];
        };
        const vault = (angle: number, depth: number, grow = 1): Dot => at(Math.cos(angle) * HALF * grow, CURB + Math.sin(angle) * RISE * grow, depth);
        const traceArch = (depth: number, inset = 0, reverse = false) => {
          const s = shrink(depth);
          const [cx, cy] = at(0, CURB, depth);
          const floor = at(0, 0, depth)[1];
          const [rx, ry] = [(HALF - inset) * s, (RISE - inset) * s];
          if (reverse) {
            ctx.lineTo(cx + rx, floor);
            ctx.lineTo(cx + rx, cy);
            ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI, true);
            ctx.lineTo(cx - rx, floor);
          } else {
            ctx.lineTo(cx - rx, floor);
            ctx.lineTo(cx - rx, cy);
            ctx.ellipse(cx, cy, rx, ry, 0, Math.PI, TAU);
            ctx.lineTo(cx + rx, floor);
          }
        };

        ctx.save();
        ctx.translate(x0, y0);

        // ── Open water between the tunnels
        const out = outsideAt(col, row);
        for (const side of [-1, 1]) {
          const [tone, high, kind] = rolls(out, 3);
          const x = side * (PITCH_X / 2 - 0.12);
          const weed = lerpColor(sea.deep, hue(140), rich ? 0.4 : 0.25);
          for (let i = 0; i < 3; i++) {
            const base = side * PITCH_X * 0.5 + (i - 1) * 0.05;
            const tall = 0.5 + high * 0.3 - Math.abs(i - 1) * 0.14;
            curve(ctx, weed, 0.026, [[base, 0], [base + 0.02, -tall * 0.35], [base - 0.03, -tall * 0.7], [base + 0.015, -tall]]);
          }
          put(bandFish, coatOf(sea, 0.12, tone, false), x, -0.78 - kind * 0.15, 0.11 + kind * 0.05, (kind - 0.5) * 0.4, side, out);
          shoal((t) => [x - side * 0.1 + t * side * 0.26, -0.72 + high * 0.14 + Math.sin(t * 3) * 0.03], 9, 0.16, () => 0.013, lerpColor(sea.deep, sea.light, 0.5), sea.light, forkRand(out));
        }

        // ── Water behind the glass
        ctx.save();
        ctx.beginPath();
        traceArch(0);
        ctx.clip();
        const [ex, ey] = at(0, CURB - RISE * 0.45, 9);
        const depths = ctx.createRadialGradient(ex, ey, 0.05, ex, ey, 1.05);
        depths.addColorStop(0, sea.light);
        depths.addColorStop(0.28, lerpColor(sea.light, sea.mid, 0.55));
        depths.addColorStop(0.6, sea.mid);
        depths.addColorStop(1, sea.deep);
        ctx.fillStyle = depths;
        ctx.fillRect(-1, -1.1, 2, 1.2);
        // Shafts of light
        for (let i = 0; i < 6; i++) {
          const [from, wide] = rolls(water, 2);
          const a = Math.PI * (1.12 + ((i + from * 0.6) / 6) * 0.76);
          poly(ctx, withAlpha(sea.light, 0.13), [vault(a, 8), vault(a + 0.05 + wide * 0.05, 8), vault(a + 0.07 + wide * 0.1, 0, 1.3), vault(a - 0.03 - wide * 0.06, 0, 1.3)]);
        }

        // Reef along both sides
        for (const side of [-1, 1]) {
          for (let i = 6; i >= 0; i--) {
            const [tone, tall, kind, wide] = rolls(water, 4);
            const depth = i * 1.1 + 0.2;
            const s = shrink(depth);
            const [x, y] = at(side * (HALF + 0.0), CURB + 0.03, depth);
            const base = sea.coats.length > 0 ? pick(sea.coats, tone) : sea.mid;
            const color = lerpColor(lerpColor(base, sea.deep, 0.3), sea.light, Math.min(0.75, depth * 0.1));
            const h = (0.13 + tall * 0.12) * s;
            const inward = -side;
            if (kind < 0.35) for (let k = 0; k < 4; k++) curve(ctx, color, 0.024 * s, [[x + inward * k * 0.035 * s, y], [x + inward * (k * 0.045 - 0.01) * s, y - h * 0.5], [x + inward * (k * 0.06 - 0.03) * s, y - h * (0.8 + (k % 2) * 0.3)]]);
            else if (kind < 0.7) shape(ctx, color, [[x - 0.1 * s, y], [x - 0.13 * s, y - h * 0.6], [x - 0.02 * s, y - h * 0.85], [x + 0.05 * s, y - h * 1.0], [x + (0.12 + wide * 0.05) * s, y - h * 0.5], [x + 0.11 * s, y]]);
            else for (let k = 0; k < 5; k++) line(ctx, color, 0.02 * s, [[x + inward * 0.03 * s, y], [x + (inward * 0.03 + (k - 2) * 0.05) * s, y - h * (1.25 - Math.abs(k - 2) * 0.2)]]);
          }
        }

        // Far shoals, then single animals, then the big one close to the glass
        for (let i = 0; i < 3; i++) {
          const school = forkRand(animals);
          const [from, way, deepness, there] = rolls(school, 4);
          if (i > 0 && there > seaLife * 0.95) continue;
          const start = Math.PI * (1.1 + from * 0.35);
          const long = Math.PI * (0.32 + way * 0.25);
          const depth = i === 0 ? 1.2 + deepness * 0.8 : 3.4 + deepness * 2.5;
          const path = (t: number) => vault(start + long * (way < 0.5 ? t : 1 - t), depth + t * 1.4, 0.97 + Math.sin(t * 5) * 0.05);
          const color = lerpColor(i === 0 && sea.coats.length > 0 ? pick(sea.coats, deepness) : sea.deep, sea.light, i === 0 ? 0.18 : 0.5);
          const small = unit < 260;
          shoal(path, small ? 16 : 20 + Math.round(26 * seaLife), 0.55, (t) => 0.026 * shrink(depth + t * 1.4) * (small ? 1.5 : 1) * 1.25, color, lerpColor(pale, sea.light, 0.2), forkRand(school));
        }
        for (let i = 0; i < 6; i++) {
          const fish = forkRand(animals);
          const [angle, far, tone, kind, face, size] = rolls(fish, 6);
          if (i / 6 > seaLife + 0.05) continue;
          const depth = 5.2 - i * 0.75 + far * 0.6;
          const a = Math.PI * (i % 2 ? 1.08 + angle * 0.34 : 1.92 - angle * 0.34);
          const [x, y] = vault(a, depth, 0.98);
          const animal = kind < 0.2 ? jelly : kind < 0.34 ? turtle : kind < 0.46 ? shark : kind < 0.56 ? ray : bandFish;
          const s = shrink(depth) * (animal === bandFish ? 0.17 : 0.34) * (0.85 + size * 0.4);
          put(animal, coatOf(sea, Math.min(0.62, depth * 0.115), tone, animal === shark || animal === ray), x, y, s, animal === jelly ? 0.1 : (tone - 0.5) * 0.7, face < 0.5 ? 1 : -1, fish);
        }
        const big = forkRand(animals);
        const [ha, hs, ht] = rolls(big, 3);
        const hero = HEROES[(((heroTurn + col + row * 3) % 4) + 4) % 4];
        const [hx, hy] = vault(Math.PI * (heroSide < 0.5 ? 1.33 + ha * 0.1 : 1.67 - ha * 0.1), 1.05, 0.88);
        const heroSize = (hero === whaleShark ? 0.98 : hero === shark ? 0.84 : hero === ray ? 0.68 : 0.58) * (0.94 + hs * 0.14);
        const facing = heroSide < 0.5 ? 1 : -1;
        put(hero, coatOf(sea, 0, ht, hero !== turtle), hx, hy, heroSize, hero === ray ? facing * 0.6 : facing * (-0.12 + ht * 0.3), facing, big);
        const next = HEROES[(((heroTurn + col + row * 3 + 1 + Math.floor(second * 3)) % 4) + 4) % 4];
        const mate = forkRand(animals);
        if (second < seaLife) {
          const [mx, my] = vault(Math.PI * (heroSide < 0.5 ? 1.8 : 1.2), 1.7, 0.95);
          put(next, coatOf(sea, 0.16, second, next !== turtle), mx, my, 0.5 * shrink(1.7) * (next === whaleShark ? 1.5 : 1.15), -facing * 0.3, -facing, mate);
        }
        for (let i = 0; i < 9; i++) {
          const [bx, by, br] = rolls(water, 3);
          ctx.strokeStyle = withAlpha(pale, 0.6);
          ctx.lineWidth = thin(0.004);
          ctx.beginPath();
          ctx.arc(-0.55 + bx * 1.1, -0.35 - by * 0.5, 0.006 + br * 0.012, 0, TAU);
          ctx.stroke();
        }

        // ── Floor with its curbs
        const ground = lerpColor(steel, sea.mid, 0.3);
        const run = [0, 1.5, 3, 5, 8.5];
        for (let i = 0; i + 1 < run.length; i++) {
          const [near, far] = [run[i], run[i + 1]];
          poly(ctx, lerpColor(ground, sea.light, 0.05 + i * 0.13), [at(-HALF, 0, near), at(HALF, 0, near), at(HALF, 0, far), at(-HALF, 0, far)]);
          for (const side of [-1, 1]) {
            poly(ctx, lerpColor(steel, sea.light, i * 0.13), [at(side * HALF, 0, near), at(side * HALF, CURB, near), at(side * HALF, CURB, far), at(side * HALF, 0, far)]);
            poly(ctx, lerpColor(sea.light, pale, 0.4), [at(side * HALF, CURB * 0.32, near), at(side * HALF, CURB * 0.18, near), at(side * HALF, CURB * 0.18, far), at(side * HALF, CURB * 0.32, far)]);
          }
        }
        // The bright way out
        ctx.fillStyle = night ? lerpColor(pale, sea.light, 0.15) : lerpColor(bg, pale, 0.3);
        ctx.beginPath();
        traceArch(8.5);
        ctx.fill();

        // ── Ribs and rails of the glass
        for (let i = RIBS - 1; i >= 0; i--) {
          const depth = i * STEP;
          const haze = Math.min(0.62, i * 0.13);
          const s = shrink(depth);
          for (let k = 1; k < 6; k++) {
            const a = Math.PI * (1 + k / 6);
            line(ctx, withAlpha(lerpColor(steel, sea.light, haze), 0.6), thin(0.007 * s), [vault(a, depth), vault(a, depth + STEP)], 'butt');
          }
          if (i === 0) continue;
          ctx.fillStyle = lerpColor(steel, sea.light, haze);
          ctx.beginPath();
          traceArch(depth, -0.014);
          traceArch(depth, 0.026, true);
          ctx.fill();
          ctx.strokeStyle = lerpColor(sea.light, pale, 0.45);
          ctx.lineWidth = thin(0.0055 * s);
          ctx.beginPath();
          const [cx, cy] = at(0, CURB, depth);
          ctx.ellipse(cx, cy, (HALF - 0.029) * s, (RISE - 0.029) * s, 0, Math.PI * 1.02, Math.PI * 1.98);
          ctx.stroke();
        }

        // ── A net of light on the floor
        const net: Dot[][] = [];
        for (let i = 0; i < 11; i++) {
          net.push(Array.from({ length: 10 }, (_, k) => {
            const [dx, dy] = rolls(water, 2);
            const depth = Math.max(0, i * 0.24 + i * i * 0.045 + (dy - 0.5) * 0.3 * (1 + i * 0.25) + (k % 2) * 0.12 - 0.1);
            return at(((k + (dx - 0.5) * 0.8) / 9 - 0.5) * HALF * 2, 0, depth);
          }));
        }
        ctx.strokeStyle = withAlpha(lerpColor(sea.light, pale, 0.5), 0.42);
        ctx.lineCap = 'round';
        const jump = unit < 170 ? 2 : 1;
        for (let i = 0; i + jump < net.length; i += jump) {
          ctx.lineWidth = thin(0.011 / (1 + i * 0.16));
          ctx.beginPath();
          traceCurve(ctx, net[i]);
          for (let k = i % 2; k < 10; k += 2) {
            const [from, to] = [net[i][k], net[i + jump][Math.min(9, k + 1 - (i % 2) * 2 < 0 ? 0 : k + 1 - (i % 2) * 2)]];
            ctx.moveTo(...from);
            ctx.quadraticCurveTo((from[0] + to[0]) / 2 + 0.012, (from[1] + to[1]) / 2, ...to);
          }
          ctx.stroke();
        }

        // ── Visitors, the far ones first
        const visitor = (pose: Pose, x: number, depth: number, size: number, face: number, people: Rand, rise = 0) => {
          const s = shrink(depth) * size;
          const [px, py] = at(x, 0, depth);
          const haze = Math.min(0.5, depth * 0.09);
          const shadow = lerpColor(sea.deep, ink, 0.55);
          const worn = dress(tones, shadow, people);
          const dim = (color: string, share: number) => lerpColor(lerpColor(color, shadow, share), sea.light, haze);
          const look: Look = { ...worn, skin: dim(worn.skin, 0.38), top: dim(worn.top, 0.52), low: dim(worn.low, 0.66), hair: dim(worn.hair, 0.6), shoe: dim(ink, 0.3), ink: dim(ink, 0) };
          const rim = lerpColor(sea.light, pale, 0.5);
          const edge: Look = { ...look, skin: rim, top: rim, low: rim, hair: rim, shoe: rim, ink: rim };
          if (rise === 0) disc(ctx, withAlpha(ink, 0.3), px, py + 0.004, s * 0.24, s * 0.035);
          for (const [who, dx, dy] of [[edge, -0.016 * face, -0.02], [look, 0, 0]] as const) {
            ctx.save();
            ctx.translate(px + dx * s, py - rise * s + dy * s);
            ctx.scale(s * face, s);
            figure(ctx, who, pose);
            if (who === look && size > 0.3) {
              const [bx, by] = pose.neck;
              for (let i = 0; i < 3; i++) curve(ctx, withAlpha(rim, 0.55), 0.012, [[bx - 0.075, by + 0.1 + i * 0.085], [bx - 0.03, by + 0.075 + i * 0.085], [bx + 0.02, by + 0.1 + i * 0.085], [bx + 0.065, by + 0.08 + i * 0.085]]);
            }
            if (pose === PHOTO) rect(ctx, who === look ? pale : rim, 0.17, -1.03, 0.045, 0.1, 0.01);
            ctx.restore();
          }
        };
        const guests: { depth: number; draw: () => void }[] = [];
        for (let i = 0; i < 9; i++) {
          const person = forkRand(crowd);
          const [there, where, dx, kind, face, size] = rolls(person, 6);
          const [one, two] = [forkRand(person), forkRand(person)];
          if (i > 2 && there > visitors) continue;
          const depth = 0.15 + i * 0.62 + where * 0.4;
          const side = (i + (theme < 0.5 ? 0 : 1)) % 2 ? 1 : -1;
          const small = 0.86 + size * 0.14;
          if (i % 3 === 0) {
            // At the glass
            const child = kind < 0.45;
            guests.push({ depth, draw: () => visitor(PRESS, side * (HALF - (child ? 0.15 : 0.2)), depth, child ? 0.22 : 0.36 * small, side, one) });
          } else {
            const x = side * (0.14 + dx * 0.26);
            const way = face < 0.5 ? 1 : -1;
            guests.push({
              depth,
              draw: () => {
                visitor(kind < 0.3 ? POINT : kind < 0.55 ? LOOK : kind < 0.75 ? PHOTO : STROLL, x, depth, 0.37 * small, way, one);
                if (kind < 0.3) visitor(LOOK, x + way * 0.11, depth, 0.21, way, two);
                else if (kind > 0.8) visitor(RIDE, x - way * 0.02, depth, 0.21, way, two, 1.36);
              },
            });
          }
        }
        guests.sort((a, b) => b.depth - a.depth);
        for (const guest of guests) guest.draw();

        ctx.restore();

        // ── Front ring of the tunnel
        ctx.fillStyle = steel;
        ctx.beginPath();
        traceArch(0, -0.035);
        traceArch(0, 0.012, true);
        ctx.fill();
        ctx.strokeStyle = lerpColor(sea.light, pale, 0.4);
        ctx.lineWidth = thin(0.008);
        ctx.beginPath();
        traceArch(0, 0.008);
        ctx.stroke();
        ctx.fillStyle = lerpColor(steel, sea.light, 0.5);
        for (let i = 0; i < 13; i++) {
          const a = Math.PI * (1.03 + (i / 12) * 0.94);
          ctx.beginPath();
          ctx.arc(Math.cos(a) * (HALF + 0.013), CURB + Math.sin(a) * (RISE + 0.013), 0.007, 0, TAU);
          ctx.fill();
        }
        ctx.restore();
      }
      // Slab between two rows, with sea bed on its upper side
      rect(ctx, steel, left - 0.1, y0, right - left + 0.2, 0.055);
      rect(ctx, lerpColor(steel, seas[0].light, 0.55), left - 0.1, y0, right - left + 0.2, thin(0.008));
    }
    ctx.restore();
  },
};
