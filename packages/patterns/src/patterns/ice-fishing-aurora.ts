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
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lakeSize', label: 'Lake Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'aurora', label: 'Aurora', min: 0.4, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'fishers', label: 'Fishers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.8 },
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


/** Joints of someone in a thick coat, 1 tall, facing right, feet on y = 0. */
interface Stance {
  hip: Dot;
  neck: Dot;
  /** Elbow and hand, the arm behind the body first. */
  arms: readonly [readonly [Dot, Dot], readonly [Dot, Dot]];
  /** Knee and foot, the leg behind first. */
  legs: readonly [readonly [Dot, Dot], readonly [Dot, Dot]];
  nod?: number;
  mood?: 'awake' | 'asleep' | 'happy';
}

const SIT: Stance = { hip: [-0.06, -0.36], neck: [0.0, -0.66], arms: [[[0.18, -0.5], [0.3, -0.52]], [[0.12, -0.44], [0.27, -0.45]]], legs: [[[0.24, -0.36], [0.27, 0]], [[0.2, -0.33], [0.2, 0.02]]], nod: 0.16 };
const DOZE: Stance = { hip: [-0.06, -0.36], neck: [0.07, -0.64], arms: [[[0.16, -0.44], [0.2, -0.36]], [[0.08, -0.42], [0.2, -0.36]]], legs: [[[0.24, -0.36], [0.29, 0]], [[0.2, -0.33], [0.24, 0.02]]], nod: 0.55, mood: 'asleep' };
const DRINK: Stance = { hip: [-0.06, -0.36], neck: [-0.04, -0.67], arms: [[[0.12, -0.44], [0.26, -0.42]], [[0.17, -0.55], [0.14, -0.73]]], legs: [[[0.24, -0.36], [0.27, 0]], [[0.2, -0.33], [0.2, 0.02]]], nod: -0.16, mood: 'happy' };
const JIG: Stance = { hip: [0, -0.42], neck: [0.05, -0.72], arms: [[[0.2, -0.6], [0.32, -0.62]], [[0.16, -0.52], [0.3, -0.56]]], legs: [[[-0.05, -0.2], [-0.08, 0]], [[0.07, -0.2], [0.1, 0.01]]], nod: 0.2 };
const DRILL: Stance = { hip: [-0.1, -0.4], neck: [0.06, -0.68], arms: [[[0.2, -0.6], [0.37, -0.7]], [[0.18, -0.46], [0.33, -0.48]]], legs: [[[-0.16, -0.2], [-0.24, 0]], [[0.04, -0.22], [0.08, 0.01]]], nod: 0.24 };
const HAUL: Stance = { hip: [-0.14, -0.38], neck: [-0.2, -0.68], arms: [[[0.0, -0.66], [0.16, -0.74]], [[-0.02, -0.56], [0.14, -0.66]]], legs: [[[0.04, -0.22], [0.12, 0]], [[-0.1, -0.18], [-0.24, 0.01]]], nod: -0.2, mood: 'happy' };
const PEER: Stance = { hip: [-0.24, -0.34], neck: [0.12, -0.27], arms: [[[0.2, -0.14], [0.14, 0]], [[0.12, -0.12], [0.06, 0.02]]], legs: [[[-0.2, -0.02], [-0.44, -0.02]], [[-0.14, 0.02], [-0.4, 0.03]]], nod: 0.7 };
const BRAG: Stance = { hip: [0, -0.42], neck: [0, -0.73], arms: [[[-0.2, -0.62], [-0.36, -0.68]], [[0.2, -0.62], [0.36, -0.68]]], legs: [[[-0.07, -0.2], [-0.1, 0]], [[0.07, -0.2], [0.09, 0.01]]], mood: 'happy' };
const HAULER: Stance = { hip: [-0.04, -0.42], neck: [0.08, -0.7], arms: [[[-0.1, -0.52], [-0.24, -0.4]], [[0.16, -0.5], [0.24, -0.42]]], legs: [[[-0.12, -0.2], [-0.24, -0.03]], [[0.1, -0.22], [0.12, 0]]], nod: 0.1 };
const WAVE: Stance = { hip: [0, -0.42], neck: [0, -0.73], arms: [[[0.14, -0.5], [0.12, -0.38]], [[0.2, -0.74], [0.26, -0.92]]], legs: [[[-0.07, -0.2], [-0.1, 0]], [[0.07, -0.2], [0.09, 0.01]]], mood: 'happy' };

/** Everybody is packed in: hood or hat, scarf, mittens and big boots. */
function bundled(ctx: Ctx, look: Look, stance: Stance, trim: string, scarf: string) {
  const { hip, neck, arms, legs, nod = 0, mood = 'awake' } = stance;
  const { skin, hair, top, low, ink, style } = look;
  const shade = lerpColor(top, ink, 0.25);
  const hat = contrastingColor(skin, [scarf, low, top, ink], 1.6);
  const band = contrastingColor(hat, [trim, low, ink], 1.4);
  const shoulder: Dot = [neck[0], neck[1] + 0.09];
  const arm = ([elbow, hand]: readonly [Dot, Dot], color: string) => {
    line(ctx, color, 0.125, [shoulder, elbow, between(elbow, hand, 0.72)]);
    line(ctx, trim, 0.13, [between(elbow, hand, 0.72), between(elbow, hand, 0.78)], 'butt');
    disc(ctx, scarf, hand[0], hand[1], 0.06, 0.055);
  };
  arm(arms[0], shade);
  for (const [i, [knee, foot]] of legs.entries()) {
    line(ctx, i === 0 ? lerpColor(low, ink, 0.25) : low, 0.14, [hip, knee, [foot[0], foot[1] - 0.09]]);
    rect(ctx, look.shoe, foot[0] - 0.075, foot[1] - 0.1, 0.2, 0.1, [0.05, 0.07, 0.03, 0.03]);
  }
  const [dx, dy] = [neck[0] - hip[0], neck[1] - hip[1]];
  const long = Math.hypot(dx, dy) || 1;
  const [ux, uy] = [dx / long, dy / long];
  const side = (along: number, half: number): Dot => [hip[0] + ux * along - uy * half, hip[1] + uy * along + ux * half];
  shape(ctx, top, [side(long * 0.95, 0.1), side(long * 0.55, 0.17), side(-0.07, 0.195), side(-0.1, 0), side(-0.07, -0.195), side(long * 0.55, -0.17), side(long * 0.95, -0.1)]);
  line(ctx, trim, 0.055, [side(-0.055, 0.165), side(-0.085, 0), side(-0.055, -0.165)]);
  line(ctx, shade, 0.016, [side(long * 0.7, -0.05), side(-0.04, -0.06)], 'butt');
  for (const t of [0.55, 0.25]) disc(ctx, trim, ...side(long * t, -0.09), 0.018);
  ctx.save();
  ctx.translate(neck[0], neck[1]);
  ctx.rotate(nod);
  curve(ctx, scarf, 0.075, [[-0.05, 0.03], [-0.17, 0.05], [-0.25, 0.0 + style * 0.12]]);
  if (style < 0.45) {
    // Fur hood
    disc(ctx, top, -0.03, -0.12, 0.165, 0.17);
    disc(ctx, trim, 0.03, -0.11, 0.142, 0.152);
    disc(ctx, skin, 0.045, -0.105, 0.098, 0.108);
  } else {
    disc(ctx, skin, 0.02, -0.11, 0.112, 0.118);
    disc(ctx, skin, 0.13, -0.09, 0.024, 0.02);
    if (style < 0.75) {
      // Pompom hat
      ctx.fillStyle = hat;
      ctx.beginPath();
      ctx.ellipse(0.005, -0.15, 0.132, 0.14, -0.08, Math.PI, TAU);
      ctx.fill();
      line(ctx, band, 0.055, [[-0.115, -0.135], [0.125, -0.155]]);
      disc(ctx, band, -0.01, -0.305, 0.05);
      line(ctx, hair, 0.05, [[-0.085, -0.1], [-0.085, -0.03]]);
    } else {
      // Hat with ear flaps
      rect(ctx, hat, -0.125, -0.27, 0.25, 0.14, [0.08, 0.08, 0.02, 0.02]);
      rect(ctx, band, -0.01, -0.235, 0.145, 0.085, 0.025);
      rect(ctx, band, -0.13, -0.17, 0.085, 0.19, 0.04);
    }
  }
  line(ctx, scarf, 0.09, [[-0.08, 0.015], [0.07, 0.025]]);
  const ex = style < 0.45 ? 0.085 : 0.075;
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.lineWidth = 0.014;
  ctx.lineCap = 'round';
  ctx.beginPath();
  if (mood === 'awake') {
    ctx.ellipse(ex, -0.115, 0.014, 0.019, 0, 0, TAU);
    ctx.fill();
  } else {
    if (mood === 'asleep') ctx.arc(ex, -0.12, 0.022, 0.1 * Math.PI, 0.9 * Math.PI);
    else ctx.arc(ex, -0.105, 0.022, 1.1 * Math.PI, 1.9 * Math.PI);
    ctx.stroke();
  }
  ctx.beginPath();
  if (mood === 'happy') ctx.arc(ex - 0.005, -0.075, 0.03, 0.05 * Math.PI, 0.8 * Math.PI);
  else ctx.arc(ex + 0.002, -0.066, 0.02, 0.2 * Math.PI, 0.8 * Math.PI);
  ctx.stroke();
  ctx.restore();
  arm(arms[1], top);
}

interface Coat {
  back: string;
  belly: string;
  ink: string;
  collar: string;
}

/** Sledge dog, about 1 long, facing right, feet on y = 0. */
function dog(ctx: Ctx, coat: Coat, pose: 'stand' | 'sit' | 'curl') {
  const { back, belly, ink, collar } = coat;
  const head = (x: number, y: number, asleep = false) => {
    poly(ctx, back, [[x - 0.12, y - 0.06], [x - 0.1, y - 0.25], [x - 0.01, y - 0.11]]);
    poly(ctx, back, [[x + 0.0, y - 0.1], [x + 0.05, y - 0.25], [x + 0.1, y - 0.07]]);
    disc(ctx, back, x, y, 0.135, 0.125);
    shape(ctx, belly, [[x - 0.06, y + 0.02], [x + 0.04, y - 0.05], [x + 0.14, y - 0.01], [x + 0.25, y + 0.03], [x + 0.22, y + 0.09], [x + 0.06, y + 0.12]]);
    disc(ctx, ink, x + 0.245, y + 0.035, 0.03, 0.025);
    if (asleep) line(ctx, ink, 0.018, [[x + 0.04, y - 0.01], [x + 0.1, y]]);
    else disc(ctx, ink, x + 0.075, y - 0.025, 0.02);
  };
  if (pose === 'curl') {
    shape(ctx, back, [[-0.44, -0.08], [-0.34, -0.28], [-0.04, -0.36], [0.26, -0.28], [0.38, -0.08], [0.2, 0.02], [-0.26, 0.02]]);
    head(0.16, -0.17, true);
    curve(ctx, belly, 0.12, [[-0.34, -0.04], [-0.06, 0.01], [0.24, -0.02], [0.34, -0.08]]);
    return;
  }
  if (pose === 'sit') {
    curve(ctx, back, 0.09, [[-0.2, -0.06], [-0.38, -0.04], [-0.46, -0.16]]);
    shape(ctx, back, [[-0.24, 0], [-0.26, -0.24], [-0.08, -0.46], [0.08, -0.56], [0.18, -0.4], [0.12, -0.1], [0.06, 0]]);
    line(ctx, belly, 0.075, [[0.12, -0.36], [0.13, -0.04]]);
    line(ctx, belly, 0.05, [[0.12, -0.03], [0.18, -0.02]]);
    disc(ctx, back, -0.1, -0.12, 0.15, 0.13);
    line(ctx, collar, 0.06, [[0.0, -0.54], [0.16, -0.46]]);
    head(0.1, -0.66);
    return;
  }
  for (const [x, dx, tone] of [[-0.24, -0.08, ink], [0.18, 0.08, ink], [-0.3, 0.02, back], [0.12, -0.02, belly]] as const) line(ctx, tone === ink ? lerpColor(back, ink, 0.4) : tone, 0.075, [[x, -0.32], [x + dx * 0.4, -0.17], [x + dx, -0.03]]);
  curve(ctx, back, 0.09, [[-0.34, -0.46], [-0.46, -0.6], [-0.36, -0.72], [-0.26, -0.64]]);
  shape(ctx, back, [[-0.38, -0.46], [-0.1, -0.53], [0.2, -0.56], [0.28, -0.42], [0.18, -0.28], [-0.1, -0.29], [-0.34, -0.28]]);
  shape(ctx, belly, [[-0.2, -0.34], [0.1, -0.4], [0.26, -0.44], [0.22, -0.28], [0, -0.26]]);
  line(ctx, collar, 0.05, [[-0.2, -0.53], [-0.06, -0.38], [0.24, -0.4]]);
  line(ctx, collar, 0.05, [[0.1, -0.56], [0.24, -0.4]]);
  head(0.32, -0.62);
}

/** A big laughing fish seen through the ice, about 1 long. */
function deepFish(ctx: Ctx, body: string, light: string, dark: string, kind: number) {
  const long = kind < 0.36;
  const back = long ? 0.13 : kind < 0.7 ? 0.25 : 0.19;
  poly(ctx, body, [[-0.3, 0.0], [-0.56, -0.2], [-0.5, 0.0], [-0.57, 0.19]]);
  if (kind < 0.7 && !long) shape(ctx, body, [[-0.2, -back * 0.7], [-0.06, -back * 1.45], [0.14, -back * 1.2], [0.2, -back * 0.7]]);
  else for (const x of [-0.24, -0.1, 0.04]) poly(ctx, body, [[x, -back * 0.6], [x - 0.03, -back * 1.35], [x + 0.1, -back * 0.7]]);
  shape(ctx, body, [[-0.36, 0.01], [-0.16, -back * 0.86], [0.14, -back], [0.38, -back * 0.62], [0.47, 0.0], [0.36, back * 0.62], [0.12, back], [-0.16, back * 0.8]]);
  shape(ctx, light, [[-0.26, 0.05], [0, back * 0.42], [0.28, back * 0.34], [0.38, back * 0.5], [0.12, back * 0.92], [-0.14, back * 0.74]]);
  for (let i = 0; i < 4; i++) {
    ctx.strokeStyle = light;
    ctx.lineWidth = 0.014;
    ctx.beginPath();
    ctx.arc(0.02 - i * 0.085, -back * 0.18, back * (0.44 - i * 0.055), -0.42 * Math.PI, 0.3 * Math.PI);
    ctx.stroke();
  }
  // Mouth wide open with laughter
  ctx.fillStyle = dark;
  ctx.beginPath();
  ctx.moveTo(0.462, -0.02);
  ctx.quadraticCurveTo(0.36, 0.015, 0.262, -0.02);
  ctx.bezierCurveTo(0.27, back * 0.62, 0.44, back * 0.62, 0.462, -0.02);
  ctx.fill();
  disc(ctx, light, 0.355, back * 0.33, 0.05, 0.022);
  ctx.strokeStyle = dark;
  ctx.lineWidth = 0.022;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(0.285, -back * 0.38, 0.038, 1.08 * Math.PI, 1.92 * Math.PI);
  ctx.stroke();
  shape(ctx, body, [[0.1, back * 0.2], [0.02, back * 0.62], [-0.1, back * 0.72], [-0.06, back * 0.24]]);
}

/** A smaller fish out of the water, 1 long, head to the right. */
function catchFish(ctx: Ctx, body: string, light: string, ink: string) {
  poly(ctx, body, [[-0.28, 0], [-0.52, -0.17], [-0.46, 0], [-0.52, 0.17]]);
  shape(ctx, body, [[-0.32, 0], [-0.06, -0.17], [0.28, -0.13], [0.46, 0], [0.28, 0.13], [-0.06, 0.16]]);
  shape(ctx, light, [[-0.18, 0.05], [0.1, 0.03], [0.4, 0.03], [0.24, 0.12], [-0.04, 0.14]]);
  disc(ctx, ink, 0.3, -0.035, 0.028);
}

interface Kit extends Tones {
  ice: string;
  deep: string;
  snow: string;
  shadow: string;
  wood: string;
  metal: string;
  lamp: string;
  red: string;
}

/** Round hole with a rim of slush; 1 is its width. */
function hole(ctx: Ctx, { deep, ink, snow, shadow, ice }: Kit) {
  disc(ctx, shadow, 0.02, 0.05, 0.68, 0.27);
  disc(ctx, snow, 0, 0, 0.66, 0.26);
  disc(ctx, lerpColor(deep, ink, 0.62), 0, 0.0, 0.48, 0.17);
  ctx.strokeStyle = ice;
  ctx.lineWidth = 0.028;
  ctx.beginPath();
  ctx.ellipse(0, 0.025, 0.32, 0.095, 0, 0.15 * Math.PI, 0.7 * Math.PI);
  ctx.stroke();
}

function stool(ctx: Ctx, { wood, ink }: Kit) {
  for (const x of [-0.15, -0.02, 0.08]) line(ctx, lerpColor(wood, ink, 0.3), 0.04, [[-0.04 + x * 0.6, -0.26], [-0.04 + x, 0.01]]);
  line(ctx, wood, 0.07, [[-0.2, -0.28], [0.12, -0.28]]);
}

function thermos(ctx: Ctx, { red, metal, snow }: Kit, x: number, y: number) {
  rect(ctx, red, x - 0.055, y - 0.24, 0.11, 0.24, 0.02);
  rect(ctx, metal, x - 0.05, y - 0.31, 0.1, 0.09, 0.02);
  line(ctx, snow, 0.02, [[x - 0.055, y - 0.17], [x + 0.055, y - 0.17]], 'butt');
}

function steam(ctx: Ctx, color: string, x: number, y: number) {
  for (const dx of [-0.025, 0.03]) curve(ctx, withAlpha(color, 0.8), 0.02, [[x + dx, y], [x + dx + 0.03, y - 0.05], [x + dx - 0.02, y - 0.1], [x + dx + 0.02, y - 0.16]]);
}

/** Tiny hut on runners with a stove pipe, 1 wide. */
function hut(ctx: Ctx, kit: Kit, paint: string, smoke: number) {
  const { ink, snow, lamp, wood, metal, pale } = kit;
  const dark = lerpColor(paint, ink, 0.32);
  for (let i = 0; i < 4; i++) disc(ctx, withAlpha(pale, 0.5 - i * 0.09), 0.3 + smoke * 0.08 * i * i, -1.16 - i * 0.12, 0.055 + i * 0.025, 0.05 + i * 0.02);
  rect(ctx, metal, 0.24, -1.06, 0.09, 0.3);
  rect(ctx, metal, 0.21, -1.1, 0.15, 0.05, 0.015);
  line(ctx, lerpColor(wood, ink, 0.4), 0.06, [[-0.52, 0], [0.5, 0], [0.58, -0.08]]);
  rect(ctx, paint, -0.42, -0.62, 0.84, 0.6);
  for (const x of [-0.28, -0.14, 0, 0.14, 0.28]) line(ctx, dark, 0.014, [[x, -0.62], [x, -0.02]], 'butt');
  poly(ctx, dark, [[-0.5, -0.6], [-0.4, -0.84], [0.42, -0.84], [0.5, -0.6]]);
  shape(ctx, snow, [[-0.54, -0.64], [-0.42, -0.86], [0, -0.93], [0.42, -0.87], [0.53, -0.65], [0.36, -0.7], [0.18, -0.63], [-0.06, -0.71], [-0.3, -0.63]]);
  rect(ctx, dark, -0.3, -0.5, 0.28, 0.48, [0.03, 0.03, 0, 0]);
  rect(ctx, lamp, -0.25, -0.45, 0.18, 0.2, 0.02);
  disc(ctx, lamp, -0.06, -0.2, 0.018);
  rect(ctx, lamp, 0.1, -0.48, 0.22, 0.2, 0.02);
  line(ctx, dark, 0.022, [[0.21, -0.48], [0.21, -0.28]], 'butt');
  line(ctx, dark, 0.022, [[0.1, -0.38], [0.32, -0.38]], 'butt');
  shape(ctx, snow, [[-0.6, 0.05], [-0.48, -0.09], [-0.36, -0.02], [0.1, 0.0], [0.4, -0.07], [0.58, 0.05], [0, 0.09]]);
}

type Spot = (ctx: Ctx, kit: Kit, look: Look, rand: Rand) => void;

/** Rod from a hand to its tip, and the line down into the hole at `x`. */
function rod(ctx: Ctx, kit: Kit, hand: Dot, tip: Dot, x: number, y = 0.02) {
  line(ctx, kit.wood, 0.034, [hand, between(hand, tip, 0.4)]);
  curve(ctx, kit.ink, 0.02, [hand, between(hand, tip, 0.6), tip]);
  line(ctx, kit.snow, 0.011, [tip, [x, y]], 'butt');
}

/** What one fisher does; the hole is to the right. Everything is measured in fishers. */
const SPOTS: readonly Spot[] = [
  (ctx, kit, look, rand) => {
    place(ctx, 0.66, 0.02, 0.44, () => hole(ctx, kit));
    stool(ctx, kit);
    rod(ctx, kit, SIT.arms[0][1], [0.68, -0.66], 0.66);
    bundled(ctx, look, SIT, kit.snow, pick([kit.red, kit.lamp], rand()));
    thermos(ctx, kit, -0.36, 0.04);
  },
  (ctx, kit, look) => {
    place(ctx, 0.66, 0.02, 0.44, () => hole(ctx, kit));
    stool(ctx, kit);
    line(ctx, kit.wood, 0.03, [[0.5, 0], [0.56, -0.2], [0.62, 0]]);
    rod(ctx, kit, [0.4, -0.14], [0.76, -0.34], 0.68);
    bundled(ctx, look, DOZE, kit.snow, kit.red);
    // Snow has settled on the sleeper
    shape(ctx, kit.snow, [[-0.1, -0.85], [0.02, -0.95], [0.18, -0.9], [0.2, -0.85], [0.05, -0.86]]);
  },
  (ctx, kit, look) => {
    place(ctx, 0.62, 0.05, 0.4, () => hole(ctx, kit));
    rect(ctx, kit.wood, -0.25, -0.28, 0.36, 0.29, 0.02);
    for (const y of [-0.19, -0.1]) line(ctx, lerpColor(kit.wood, kit.ink, 0.35), 0.016, [[-0.25, y], [0.11, y]], 'butt');
    bundled(ctx, look, DRINK, kit.snow, kit.lamp);
    rect(ctx, kit.metal, 0.11, -0.79, 0.1, 0.1, 0.02);
    steam(ctx, kit.snow, 0.17, -0.82);
    thermos(ctx, kit, 0.3, -0.34);
  },
  (ctx, kit, look) => {
    place(ctx, 0.52, 0.04, 0.44, () => hole(ctx, kit));
    rod(ctx, kit, JIG.arms[0][1], [0.62, -0.98], 0.52);
    bundled(ctx, look, JIG, kit.snow, kit.red);
    rect(ctx, kit.metal, -0.44, -0.2, 0.22, 0.2, [0.01, 0.01, 0.04, 0.04]);
    for (const [x, turn] of [[-0.38, -1.3], [-0.28, -1.8]]) place(ctx, x, -0.24, 0.22, () => catchFish(ctx, kit.lamp, kit.snow, kit.ink), turn);
  },
  (ctx, kit, look) => {
    disc(ctx, kit.snow, 0.42, 0.02, 0.2, 0.07);
    const steel = lerpColor(kit.metal, kit.ink, 0.15);
    line(ctx, steel, 0.035, [[0.4, -0.02], [0.35, -0.46], [0.27, -0.5], [0.31, -0.7], [0.4, -0.72], [0.38, -0.88]]);
    for (let i = 0; i < 4; i++) line(ctx, steel, 0.035, [[0.33, -0.06 - i * 0.08], [0.45, -0.1 - i * 0.08]]);
    disc(ctx, kit.red, 0.38, -0.89, 0.055, 0.045);
    bundled(ctx, look, DRILL, kit.snow, kit.lamp);
    for (const [x, y, r] of [[0.26, 0.01, 0.07], [0.56, 0.02, 0.08], [0.48, -0.04, 0.05], [0.3, -0.05, 0.03]]) disc(ctx, kit.snow, x, y, r, r * 0.65);
  },
  (ctx, kit, look, rand) => {
    place(ctx, 0.5, 0.05, 0.62, () => hole(ctx, kit));
    line(ctx, kit.snow, 0.012, [[0.34, -0.98], [0.5, -0.5]], 'butt');
    line(ctx, kit.wood, 0.034, [HAUL.arms[1][1], [0.2, -0.78]]);
    curve(ctx, kit.ink, 0.022, [[0.18, -0.76], [0.28, -0.94], [0.34, -0.98]]);
    const scale = pick([kit.red, kit.lamp, kit.metal], rand());
    ctx.save();
    ctx.beginPath();
    ctx.rect(-1, -2, 3, 2.05);
    ctx.clip();
    place(ctx, 0.5, -0.17, 0.74, () => catchFish(ctx, scale, kit.snow, kit.ink), -Math.PI / 2 + 0.12);
    ctx.restore();
    for (const [x, y, r] of [[0.28, -0.1, 0.03], [0.72, -0.12, 0.034], [0.22, -0.2, 0.02], [0.78, -0.24, 0.022]]) disc(ctx, kit.snow, x, y, r);
    bundled(ctx, look, HAUL, kit.snow, kit.lamp);
  },
  (ctx, kit, look) => {
    place(ctx, 0.36, 0.04, 0.5, () => hole(ctx, kit));
    bundled(ctx, look, PEER, kit.snow, kit.red);
    line(ctx, kit.wood, 0.034, [[-0.6, 0.06], [-0.1, 0.1]]);
  },
  (ctx, kit, look, rand) => {
    place(ctx, 0.72, 0.06, 0.4, () => hole(ctx, kit));
    place(ctx, 0, -0.66, 0.74, () => catchFish(ctx, pick([kit.red, kit.lamp, kit.metal], rand()), kit.snow, kit.ink));
    bundled(ctx, look, BRAG, kit.snow, kit.red);
    place(ctx, 0, -0.55, 0.6, () => catchFish(ctx, pick([kit.red, kit.lamp, kit.metal], rand()), kit.snow, kit.ink));
    for (const x of [-0.34, 0.34]) disc(ctx, kit.red, x, -0.6, 0.058);
  },
  (ctx, kit, look) => {
    line(ctx, kit.ink, 0.014, [[-0.24, -0.4], [-0.56, -0.14]], 'butt');
    line(ctx, kit.wood, 0.045, [[-1.12, 0.03], [-0.6, 0.03], [-0.52, -0.06]]);
    rect(ctx, kit.wood, -1.08, -0.12, 0.5, 0.05);
    rect(ctx, kit.red, -1.02, -0.32, 0.22, 0.21, 0.02);
    for (const [x, turn] of [[-0.74, -0.2], [-0.66, 0.1]]) place(ctx, x, -0.17, 0.3, () => catchFish(ctx, kit.metal, kit.snow, kit.ink), turn);
    bundled(ctx, look, HAULER, kit.snow, kit.lamp);
  },
  (ctx, kit, look) => {
    place(ctx, 0.62, 0.05, 0.42, () => hole(ctx, kit));
    line(ctx, kit.wood, 0.03, [[0.42, 0], [0.62, -0.4]]);
    line(ctx, kit.snow, 0.01, [[0.62, -0.4], [0.62, 0.02]], 'butt');
    poly(ctx, kit.red, [[0.62, -0.4], [0.84, -0.34], [0.62, -0.27]]);
    bundled(ctx, look, WAVE, kit.snow, kit.red);
  },
];

function sledge(ctx: Ctx, kit: Kit, look: Look, coat: Coat, second: Coat) {
  const { wood, ink, red, lamp, snow } = kit;
  line(ctx, ink, 0.016, [[0.3, -0.26], [1.42, -0.24]], 'butt');
  for (const [i, x] of [0.74, 1.42].entries()) place(ctx, x, 0, 0.58, () => dog(ctx, i ? second : coat, i ? 'stand' : 'sit'));
  line(ctx, wood, 0.045, [[-0.6, 0.03], [0.2, 0.03], [0.34, -0.1], [0.3, -0.2]]);
  line(ctx, wood, 0.04, [[-0.5, 0], [-0.56, -0.44]]);
  line(ctx, wood, 0.04, [[-0.2, 0], [-0.2, -0.14]]);
  line(ctx, wood, 0.04, [[0.08, 0], [0.08, -0.14]]);
  rect(ctx, wood, -0.52, -0.18, 0.72, 0.055, 0.02);
  rect(ctx, red, -0.48, -0.42, 0.32, 0.25, 0.05);
  rect(ctx, lamp, -0.13, -0.34, 0.24, 0.17, 0.03);
  for (const x of [-0.38, -0.26]) line(ctx, snow, 0.022, [[x, -0.42], [x, -0.18]], 'butt');
  place(ctx, -0.88, 0, 1, () => bundled(ctx, look, JIG, snow, red));
}

// scheme-mode: semantic — a night sky, ice and lights mixed from the palette
export const iceFishingAurora: PatternGenerator = {
  name: 'ice-fishing-aurora',
  displayName: 'Ice Fishing Aurora',
  description:
    'Northern lights hang in folded curtains over a frozen lake. Fishers in thick coats sit on stools beside round holes, with tiny huts, sledge dogs and thermos flasks, while big fish laugh at them below the ice.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const lakeSize = getParam(options, paramDefs, 'lakeSize');
    const aurora = getParam(options, paramDefs, 'aurora');
    const fishers = getParam(options, paramDefs, 'fishers');
    const granularity = getParam(options, paramDefs, 'granularity');
    const plan = forkRand(rand);
    const lightAt = forkPlaces(rand);
    const siteAt = forkPlaces(rand);
    const iceAt = forkPlaces(rand);
    const fishAt = forkPlaces(rand);

    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    const unit = short / Math.min(granularity, Math.max(1, short / 46));

    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue } = tones;
    const one = pool[0];
    const tint = (share: number) => lerpColor(bg, one, share);
    const sky = rich ? lerpColor(ink, hue(228), night ? 0.24 : 0.3) : night ? bg : lerpColor(one, ink, 0.35);
    const ice = rich ? relight(hue(205), night ? 58 : 74, 42) : tint(night ? 0.46 : 0.2);
    const deep = rich ? relight(hue(212), night ? 26 : 38, 58) : tint(night ? 0.14 : 0.62);
    const kit: Kit = {
      ...tones,
      ice,
      deep,
      snow: rich ? lerpColor(pale, ice, night ? 0.16 : 0.08) : night ? pale : lerpColor(bg, pale, 0.6),
      shadow: lerpColor(ice, deep, 0.45),
      wood: rich ? relight(hue(28), 38) : lerpColor(one, ink, night ? 0.45 : 0.2),
      metal: rich ? lerpColor(relight(hue(212), 60, 22), pale, 0.2) : tint(night ? 0.7 : 0.45),
      lamp: rich ? hue(46) : night ? pale : lerpColor(bg, pale, 0.3),
      red: rich ? hue(6) : one,
    };
    const { snow, shadow } = kit;

    const horizon = height * clamp(mix(0.42, 0.2, clamp((granularity - 1) / 2.4, 0, 1)) - (lakeSize - 1) * 0.42, 0.14, 0.56);
    const deepness = height - horizon;
    const grow = (z: number) => 0.16 + 0.84 * z;

    // ── Sky, stars and the lights
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, horizon + 1);
    const starry = plan();
    for (let i = 0; i < Math.min(600, (width * horizon) / (unit * unit * 0.011)); i++) {
      const [x, y, size] = rolls(iceAt(i, 900), 3);
      disc(ctx, withAlpha(pale, 0.35 + size * 0.5), ((x + starry) % 1) * width, y * horizon * 0.96, Math.max(0.6, unit * (0.0012 + size ** 6 * 0.004)));
    }
    /** The ice in the distance is pale, and near the viewer one looks down into it. */
    const water = ctx.createLinearGradient(0, horizon, 0, height);
    water.addColorStop(0, lerpColor(ice, snow, 0.35));
    water.addColorStop(0.3, ice);
    water.addColorStop(1, lerpColor(ice, deep, 0.62));
    ctx.fillStyle = water;
    ctx.fillRect(0, horizon, width, deepness + 1);

    const lights = rich
      ? ([[150, 285], [175, 330], [120, 200], [285, 150]] as const).map((pair) => pair.map((degrees) => relight(hue(degrees), 62, 90)))
      : [[night ? one : bg, night ? one : bg], [night ? pale : lerpColor(bg, pale, 0.5), night ? one : bg]];
    const curtainLong = Math.max(unit * 1.7, height * 0.5);
    const curtains = Math.ceil(width / (curtainLong * 0.62)) + 1;
    const firstLight = Math.floor(plan() * lights.length);
    /** Soft noise along one curtain, 0 to 1. */
    const ripple = (curtain: number, layer: number, at: number) => {
      const k = Math.floor(at);
      const f = at - k;
      return mix(lightAt(curtain, layer, k)(), lightAt(curtain, layer, k + 1)(), f * f * (3 - 2 * f));
    };
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    for (let i = -1; i < curtains; i++) {
      const [dx, dy, fold, tall, phase, spread] = rolls(lightAt(i, 0), 6);
      const [base, top] = lights[(i + 1 + firstLight) % lights.length];
      const from = (i + dx * 0.5) * curtainLong * 0.62;
      const foot = horizon * (0.5 + dy * 0.3);
      const rise = horizon * (0.62 + tall * 0.5) * (0.62 + aurora * 0.42);
      const count = Math.ceil(clamp(curtainLong / 2, 160, 700));
      // Folds make the curtain run back over itself, where the rays add up
      const across = (t: number) => from + curtainLong * (t * 0.86 + 0.1 * Math.sin(t * TAU * (2.1 + fold) + phase * TAU) + 0.022 * Math.sin(t * TAU * 5.3 + phase * 9));
      for (let k = 0; k < count; k++) {
        const t = k / (count - 1);
        const turn = t * TAU;
        const x = across(t);
        const gap = Math.abs(across(t + 1 / count) - x);
        const strip = Math.max(2, gap * 2);
        if (x < -strip || x > width + strip) continue;
        const y = foot + horizon * (0.13 * Math.sin(turn * (1 + spread * 0.5) + phase * 5) + 0.085 * Math.cos(turn * (2.1 + fold) + phase * TAU));
        const ray = ripple(i, 1, t * 46) * 0.6 + ripple(i, 3, t * 120) * 0.4;
        const far = ripple(i, 2, t * 11);
        const high = rise * (0.6 + 0.25 * ray + 0.3 * far) * Math.sin(Math.PI * clamp(t * 1.02, 0.03, 0.97)) ** 0.5;
        const strong = aurora * (0.3 + 0.62 * ray) * Math.sin(Math.PI * clamp(t, 0.02, 0.98)) ** 0.7 * (rich ? 1.25 : 0.8) * Math.min(1, 2.1 / (gap + 0.9));
        const glowing = ctx.createLinearGradient(0, y - high, 0, y + horizon * 0.035);
        glowing.addColorStop(0, withAlpha(top, 0));
        glowing.addColorStop(0.42, withAlpha(top, Math.min(1, strong * 0.5)));
        glowing.addColorStop(0.84, withAlpha(base, Math.min(1, strong * 0.92)));
        glowing.addColorStop(0.95, withAlpha(lerpColor(base, pale, 0.45), Math.min(1, strong)));
        glowing.addColorStop(1, withAlpha(base, 0));
        ctx.fillStyle = glowing;
        ctx.fillRect(x - strip / 2, y - high, strip, Math.min(high + horizon * 0.035, horizon - (y - high)));
        if (k % 2) continue;
        const long = Math.min(deepness * 0.7, unit * 0.9) * (0.5 + 0.5 * ray);
        const mirror = ctx.createLinearGradient(0, horizon, 0, horizon + long);
        mirror.addColorStop(0, withAlpha(base, strong * 0.36));
        mirror.addColorStop(0.5, withAlpha(top, strong * 0.2));
        mirror.addColorStop(1, withAlpha(top, 0));
        ctx.fillStyle = mirror;
        ctx.fillRect(x - strip, horizon, strip * 2, long);
      }
    }
    ctx.restore();

    // ── Far shore
    const roll = plan() * TAU;
    const ridge = (x: number, swell: number, shift: number) => 0.5 + 0.5 * Math.sin((x / unit) * swell + roll + shift) * Math.cos((x / unit) * swell * 0.43 + shift * 2);
    for (const [color, high, swell, shift] of [[lerpColor(sky, ice, 0.38), 0.12, 3.2, 0], [lerpColor(sky, snow, rich ? 0.62 : 0.72), 0.055, 4.6, 2]] as const) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(0, horizon + 1);
      for (let x = 0; x <= width + 4; x += 4) ctx.lineTo(x, horizon - unit * (0.012 + high * ridge(x, swell, shift)));
      ctx.lineTo(width, horizon + 1);
      ctx.fill();
    }
    const fir = lerpColor(sky, ink, 0.4);
    const firStep = unit * 0.035;
    for (let i = 0; i * firStep < width; i++) {
      const [there, dx, size] = rolls(iceAt(i, 901), 3);
      const x = (i + dx) * firStep;
      if (there > 0.35 + 0.5 * ridge(x, 2.3, 4)) continue;
      const [s, y] = [unit * (0.03 + size * 0.04), horizon + unit * 0.004];
      poly(ctx, fir, [[x - s * 0.3, y], [x - s * 0.1, y - s * 0.42], [x - s * 0.21, y - s * 0.4], [x, y - s], [x + s * 0.21, y - s * 0.4], [x + s * 0.1, y - s * 0.42], [x + s * 0.3, y]]);
    }

    // ── Below the ice: fish that find all this very funny
    const onIce = (across: number, z: number): Dot => [width / 2 + across * unit * grow(z), horizon + deepness * z];
    const fishRows = Math.max(1, Math.round((deepness / unit) * 1.9));
    const fishColors = rich ? [hue(212), hue(8), hue(45), hue(280), hue(150)] : [lerpColor(one, ink, 0.2)];
    for (let row = 0; row < fishRows; row++) {
      const z = 0.36 + ((row + 0.5) / fishRows) * 0.62;
      const long = unit * 0.78 * grow(z);
      const step = long * 1.32;
      const [shift] = rolls(fishAt(row, 999), 1);
      for (let i = -1; i * step < width + step; i++) {
        const [dx, dy, kind, tone, side, turn, size] = rolls(fishAt(row, i), 7);
        const [x, y] = [(i + shift + dx * 0.35) * step, horizon + deepness * z + (dy - 0.5) * unit * 0.16];
        const base = lerpColor(deep, ink, rich ? 0.25 : night ? 0 : 0.2);
        const own = rich ? lerpColor(base, pick(fishColors, tone), 0.42) : base;
        const body = contrastingColor(lerpColor(ice, deep, 0.35), [own, lerpColor(own, ink, 0.4), lerpColor(own, ink, 0.75)], 1.7);
        const s = long * (0.8 + size * 0.3);
        const turned = (turn - 0.5) * 0.5;
        const mirror = side < 0.5 ? 1 : -1;
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(1, 0.78);
        // Blurred by the ice above it
        for (const [grown, alpha] of [[1.13, 0.16], [1.06, 0.24]]) {
          ctx.globalAlpha = alpha;
          place(ctx, 0, 0, s * grown, () => deepFish(ctx, body, body, body, kind), turned, mirror);
        }
        ctx.globalAlpha = 0.86;
        place(ctx, 0, 0, s, () => deepFish(ctx, body, lerpColor(body, ice, 0.42), lerpColor(body, rich || !night ? ink : pale, rich || !night ? 0.6 : 0.7), kind), turned, mirror);
        ctx.globalAlpha = 1;
        for (const [bx, by, r] of [[0.6, -0.06, 0.03], [0.68, -0.16, 0.022], [0.62, -0.25, 0.034]]) {
          ctx.strokeStyle = withAlpha(snow, 0.7);
          ctx.lineWidth = Math.max(1, s * 0.008);
          ctx.beginPath();
          ctx.arc(bx * s * mirror, by * s, r * s, 0, TAU);
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // ── Cracks, each a walk that forks, and snow that the wind has packed
    const crackStep = 0.62;
    const reachAcross = width / 2 / (unit * grow(0.1)) + 1;
    const bandsOfIce = Math.max(3, Math.round((deepness / unit) * 5));
    for (let row = 0; row < bandsOfIce; row++) {
      for (let i = -Math.ceil(reachAcross / crackStep); i <= reachAcross / crackStep; i++) {
        const own = iceAt(row, i, 3);
        const [there, dx, dz, aim] = rolls(own, 4);
        const z0 = (row + dz) / bandsOfIce;
        const x0 = (i + dx) * crackStep;
        const start = onIce(x0, z0);
        const visible = there < 0.4 && z0 > 0.16 && start[0] > -unit * 0.6 && start[0] < width + unit * 0.6;
        const walk = (across: number, z: number, angle: number, steps: number, wide: number, forks: number) => {
          const path: Dot[] = [onIce(across, z)];
          for (let k = 0; k < steps; k++) {
            const [bend, long, fork] = rolls(own, 3);
            angle += (bend - 0.5) * 1.3;
            across += Math.cos(angle) * (0.05 + long * 0.07);
            z += (Math.sin(angle) * (0.05 + long * 0.07) * unit * 0.6) / deepness;
            if (z < 0.015 || z > 1.05) break;
            path.push(onIce(across, z));
            if (forks > 0 && fork < 0.3) walk(across, z, angle + (fork < 0.15 ? 0.9 : -0.9), Math.ceil(steps * 0.5), wide * 0.6, forks - 1);
          }
          if (!visible || path.length < 2) return;
          const w = Math.max(0.8, unit * wide * grow(z));
          line(ctx, withAlpha(lerpColor(deep, ice, 0.3), 0.7), w * 1.5, path.map(([px, py]) => [px, py + w * 0.8] as const));
          line(ctx, withAlpha(snow, 0.92), w, path);
        };
        walk(x0, z0, aim * TAU, 7, 0.0055, 2);
      }
    }
    const drift = (x: number, y: number, s: number, kind: number) => {
      shape(ctx, shadow, [[x - s, y + s * 0.04], [x - s * 0.3, y - s * 0.1], [x + s * 0.5, y - s * 0.06], [x + s * 1.06, y + s * 0.06], [x + s * 0.3, y + s * 0.15], [x - s * 0.5, y + s * 0.13]]);
      shape(ctx, snow, [[x - s, y], [x - s * 0.55, y - s * (0.12 + kind * 0.08)], [x - s * 0.1, y - s * 0.12], [x + s * 0.35, y - s * (0.2 - kind * 0.08)], [x + s, y], [x + s * 0.3, y + s * 0.09], [x - s * 0.4, y + s * 0.07]]);
      for (const [dx, dy, w] of [[-0.3, -0.03, 0.3], [0.25, -0.05, 0.36], [0.05, 0.02, 0.4]]) curve(ctx, shadow, Math.max(0.8, s * 0.014), [[x + (dx - w / 2) * s, y + dy * s], [x + dx * s, y + (dy - 0.025) * s], [x + (dx + w / 2) * s, y + dy * s]]);
    };

    // ── Who is out on the ice tonight
    interface Prop {
      y: number;
      draw: () => void;
    }
    const props: Prop[] = [];
    const rows: number[] = [];
    if (granularity < 1.6) rows.push(0.07, 0.24, 0.5, 0.86);
    else {
      const many = Math.max(5, Math.round((deepness / unit) * 3.1));
      for (let i = 0; i < many; i++) rows.push(0.06 + (i / (many - 1)) * 0.86);
    }
    const deck = Math.floor(plan() * SPOTS.length);
    const slide = plan();
    const paints = rich ? withoutColor(pool, ice) : [one];
    let dealt = 0;
    for (const [row, z] of rows.entries()) {
      const size = unit * (granularity < 1.6 ? 0.39 : 0.34) * grow(z) * (row === rows.length - 1 ? 1.1 : 1);
      const step = size * 2.15;
      const [shift] = rolls(siteAt(row, 999), 1);
      let blocked = -Infinity;
      for (let i = -1; i * step < width + step; i++) {
        const own = siteAt(row, i);
        const [chance, dx, dy, side, extra, tone] = rolls(own, 6);
        const who = forkRand(own);
        const x = (i + ((shift + slide + row * 0.5) % 1) + (dx - 0.5) * 0.3) * step;
        const y = horizon + deepness * z + (dy - 0.5) * unit * 0.07;
        const mirror = side < 0.5 ? 1 : -1;
        const look = dress(tones, kit.ice, who);
        const small = size < 9;
        // Somebody always fishes close to the viewer
        const front = row === rows.length - 1;
        const kind = front && Math.abs(x - width / 2) < step * 0.75 ? chance * 0.3 : chance;
        if (x < blocked) continue;
        if (kind > 0.83 && !front && !small) {
          const color = pick(paints, tone);
          props.push({ y, draw: () => {
            disc(ctx, withAlpha(kit.lamp, rich ? 0.3 : 0.2), x, y + size * 0.06, size * 1.3, size * 0.3);
            place(ctx, x, y, size * 1.3, () => hut(ctx, kit, contrastingColor(kit.ice, [color, ink], 1.4), 0.6 + extra), 0, mirror);
          } });
        } else if (kind > 0.7 && (kind <= 0.83 || front) && !small) {
          const coats: Coat[] = [
            { back: lerpColor(ink, kit.metal, 0.35), belly: snow, ink, collar: kit.red },
            { back: rich ? lerpColor(kit.wood, snow, 0.12) : tint(0.8), belly: snow, ink, collar: kit.lamp },
          ];
          if (extra < 0.55) {
            blocked = x + size * 3.1;
            props.push({ y, draw: () => place(ctx, x + size * 0.4, y, size, () => sledge(ctx, kit, look, coats[tone < 0.5 ? 0 : 1], coats[tone < 0.5 ? 1 : 0]), 0, mirror) });
          } else {
            props.push({ y, draw: () => {
              drift(x, y + size * 0.05, size * 0.9, extra);
              place(ctx, x - size * 0.36, y, size * 0.62, () => dog(ctx, coats[0], 'curl'), 0, mirror);
              place(ctx, x + size * 0.4, y, size * 0.62, () => dog(ctx, coats[1], tone < 0.5 ? 'sit' : 'stand'), 0, -mirror);
            } });
          }
        } else if (kind < fishers * 0.84) {
          const spot = SPOTS[(deck + dealt * 3 + row) % SPOTS.length];
          dealt++;
          props.push({ y, draw: () => {
            disc(ctx, withAlpha(deep, 0.4), x, y + size * 0.02, size * 0.42, size * 0.09);
            place(ctx, x, y, size, () => spot(ctx, kit, look, who), 0, mirror);
          } });
        } else if (extra < 0.8) props.push({ y, draw: () => drift(x, y, size * (0.6 + tone * 0.5), extra) });
      }
    }
    props.sort((a, b) => a.y - b.y);
    for (const { draw } of props) draw();
    ctx.restore();
  },
};
