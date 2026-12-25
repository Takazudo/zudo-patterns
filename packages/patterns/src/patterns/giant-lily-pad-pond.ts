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
  tossLayout,
  traceClosedPath,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'padSize', label: 'Pad Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crowding', label: 'Crowding', min: 0.45, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.35, max: 1, step: 0.05, defaultValue: 0.85 },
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


interface Paint extends Tones {
  water: string;
  gleam: string;
  leaf: string;
  under: string;
  thorn: string;
  petal: string;
  gold: string;
  wood: string;
  frog: string;
  shade: string;
}

/** The pond is seen from a slant: north and south shrink by this much. */
const SLANT = 0.6;

// ── Guests, about 1 tall, feet on y = 0, facing right ───────────────────────

const LISTEN: Pose = { hip: [0, -0.46], neck: [0, -0.78], arms: [[[-0.1, -0.6], [-0.08, -0.46]], [[0.11, -0.6], [0.12, -0.46]]], legs: [[[-0.05, -0.23], [-0.07, 0]], [[0.05, -0.23], [0.06, 0]]] };
const SIT: Pose = { hip: [0, -0.24], neck: [0, -0.56], arms: [[[0.1, -0.4], [0.24, -0.4]], [[0.12, -0.38], [0.27, -0.46]]], legs: [[[0.17, -0.25], [0.18, 0]], [[0.2, -0.24], [0.22, 0]]] };
const LEAP: Pose = { hip: [0, -0.5], neck: [0.08, -0.8], arms: [[[-0.1, -0.84], [-0.2, -0.98]], [[0.24, -0.86], [0.34, -0.98]]], legs: [[[-0.18, -0.46], [-0.34, -0.34]], [[0.2, -0.46], [0.36, -0.32]]], nod: -0.1 };
const PADDLE: Pose = { hip: [-0.02, -0.08], neck: [0.06, -0.39], arms: [[[0.14, -0.3], [0.24, -0.36]], [[0.1, -0.2], [0.22, -0.14]]], legs: [[[0.14, -0.18], [0.24, 0]], [[0.17, -0.12], [0.3, 0.01]]] };
const ANGLE: Pose = { hip: [0, -0.06], neck: [-0.03, -0.38], arms: [[[0.1, -0.26], [0.22, -0.22]], [[0.12, -0.22], [0.25, -0.24]]], legs: [[[0.15, -0.16], [0.27, 0]], [[0.18, -0.09], [0.3, 0.05]]] };
const LAZE: Pose = { hip: [0, -0.18], neck: [-0.2, -0.42], arms: [[[-0.1, -0.24], [0.04, -0.3]], [[-0.06, -0.26], [0.1, -0.34]]], legs: [[[0.18, -0.24], [0.4, -0.1]], [[0.2, -0.2], [0.42, -0.06]]], nod: -0.25 };

function strawHat(ctx: Ctx, [x, y]: Dot, color: string, band: string, nod = 0) {
  place(ctx, x + 0.012, y - 0.045, 1, () => {
    disc(ctx, color, 0, -0.145, 0.18, 0.045);
    rect(ctx, color, -0.085, -0.235, 0.165, 0.095, [0.06, 0.06, 0, 0]);
    rect(ctx, band, -0.085, -0.172, 0.165, 0.03);
  }, nod);
}

/** Frog from the front; `open` is how far it sings. */
function frog(ctx: Ctx, body: string, belly: string, ink: string, pale: string, open: number) {
  const dark = lerpColor(body, ink, 0.28);
  for (const s of [-1, 1]) {
    shape(ctx, dark, [[s * 0.24, -0.3], [s * 0.5, -0.28], [s * 0.56, -0.06], [s * 0.3, 0]]);
    for (const dx of [0.36, 0.48, 0.6]) line(ctx, dark, 0.055, [[s * 0.42, -0.04], [s * dx, 0.03]]);
    line(ctx, body, 0.09, [[s * 0.2, -0.3], [s * 0.2, -0.02]]);
    for (const dx of [0.1, 0.2, 0.3]) line(ctx, body, 0.045, [[s * 0.2, -0.03], [s * dx, 0.04]]);
  }
  shape(ctx, body, [[-0.3, -0.04], [-0.36, -0.36], [-0.3, -0.62], [0, -0.72], [0.3, -0.62], [0.36, -0.36], [0.3, -0.04]]);
  shape(ctx, belly, [[-0.2, -0.04], [-0.24, -0.26], [0, -0.38], [0.24, -0.26], [0.2, -0.04]]);
  for (const s of [-1, 1]) {
    disc(ctx, body, s * 0.2, -0.74, 0.12);
    disc(ctx, pale, s * 0.2, -0.76, 0.08);
    disc(ctx, ink, s * 0.18, -0.76, 0.04);
  }
  if (open > 0.3) {
    disc(ctx, ink, 0, -0.48, 0.13, 0.07 + open * 0.07);
    disc(ctx, belly, 0, -0.44 + open * 0.05, 0.07, 0.03);
  } else curve(ctx, ink, 0.035, [[-0.2, -0.52], [0, -0.45], [0.2, -0.52]]);
}

/** Wet cat with its shoulders up to its ears. */
function sorryCat(ctx: Ctx, coat: string, light: string, { ink, pale, gleam }: Paint) {
  const dark = lerpColor(coat, ink, 0.3);
  ctx.strokeStyle = gleam;
  ctx.lineWidth = 0.03;
  for (const r of [0.55, 0.72]) {
    ctx.beginPath();
    ctx.ellipse(0, 0.04, r, r * 0.3, 0, 0, TAU);
    ctx.stroke();
  }
  curve(ctx, dark, 0.1, [[-0.24, -0.08], [-0.5, -0.06], [-0.48, -0.26], [-0.6, -0.34]]);
  for (const [x, y] of [[-0.5, -0.3], [-0.6, -0.4], [-0.42, -0.16]]) line(ctx, dark, 0.03, [[x, y], [x - 0.08, y - 0.03]]);
  shape(ctx, coat, [[-0.3, 0.02], [-0.36, -0.3], [-0.2, -0.56], [0.12, -0.62], [0.28, -0.42], [0.3, -0.1], [0.24, 0.02]]);
  for (const [x, y] of [[-0.34, -0.36], [-0.3, -0.48], [-0.36, -0.22], [0.29, -0.3], [0.3, -0.16]]) line(ctx, coat, 0.04, [[x, y], [x + Math.sign(x) * 0.08, y + 0.05]]);
  for (const x of [0.04, 0.18]) line(ctx, light, 0.09, [[x, -0.3], [x, -0.01]]);
  // Head with flat ears
  for (const s of [-1, 1]) poly(ctx, dark, [[0.06 + s * 0.12, -0.78], [0.06 + s * 0.4, -0.76], [0.06 + s * 0.2, -0.62]]);
  shape(ctx, coat, [[-0.18, -0.6], [-0.12, -0.8], [0.06, -0.86], [0.24, -0.8], [0.3, -0.6], [0.2, -0.46], [-0.08, -0.46]]);
  shape(ctx, light, [[-0.06, -0.52], [0.06, -0.6], [0.18, -0.52], [0.12, -0.45], [0, -0.45]]);
  for (const s of [-1, 1]) {
    disc(ctx, pale, 0.06 + s * 0.1, -0.66, 0.07, 0.078);
    disc(ctx, ink, 0.06 + s * 0.09, -0.65, 0.034, 0.046);
    line(ctx, ink, 0.026, [[0.06 + s * 0.04, -0.77], [0.06 + s * 0.18, -0.73]]);
  }
  curve(ctx, ink, 0.022, [[0.0, -0.47], [0.06, -0.5], [0.12, -0.47]]);
  poly(ctx, ink, [[0.03, -0.555], [0.09, -0.555], [0.06, -0.525]]);
  for (const [x, y] of [[-0.24, -0.72], [0.38, -0.66], [0.36, -0.9]]) disc(ctx, gleam, x, y, 0.025, 0.04);
}

function duck(ctx: Ctx, coat: string, beak: string, ink: string) {
  shape(ctx, coat, [[-0.5, -0.36], [-0.3, -0.26], [0, -0.32], [0.24, -0.36], [0.34, -0.14], [0.1, 0], [-0.24, 0], [-0.42, -0.14]]);
  shape(ctx, lerpColor(coat, ink, 0.2), [[-0.3, -0.2], [0, -0.27], [0.16, -0.18], [-0.04, -0.08]]);
  curve(ctx, coat, 0.15, [[0.2, -0.24], [0.28, -0.42], [0.28, -0.56]]);
  disc(ctx, coat, 0.31, -0.62, 0.13, 0.12);
  poly(ctx, beak, [[0.41, -0.68], [0.62, -0.6], [0.41, -0.55]]);
  disc(ctx, ink, 0.35, -0.65, 0.024);
}

function turtle(ctx: Ctx, shell: string, skin: string, ink: string) {
  for (const [x, y] of [[-0.42, 0], [0.32, 0.02]]) shape(ctx, skin, [[x - 0.12, y - 0.12], [x + 0.08, y - 0.14], [x + 0.14, y], [x - 0.1, y + 0.02]]);
  curve(ctx, skin, 0.15, [[0.38, -0.18], [0.58, -0.26], [0.68, -0.38]]);
  disc(ctx, skin, 0.7, -0.42, 0.12, 0.1);
  disc(ctx, ink, 0.74, -0.45, 0.022);
  line(ctx, ink, 0.018, [[0.74, -0.38], [0.8, -0.4]]);
  ctx.fillStyle = shell;
  ctx.beginPath();
  ctx.ellipse(0, -0.1, 0.56, 0.42, 0, Math.PI, TAU);
  ctx.fill();
  rect(ctx, lerpColor(shell, ink, 0.3), -0.6, -0.14, 1.2, 0.09, 0.04);
  for (const [x, y, r] of [[-0.3, -0.26, 0.11], [0, -0.34, 0.13], [0.3, -0.26, 0.11]]) disc(ctx, lerpColor(shell, ink, 0.22), x, y, r, r * 0.8);
}

function dragonfly(ctx: Ctx, body: string, wing: string) {
  for (const [dx, dy] of [[-0.5, -0.34], [0.5, -0.34], [-0.42, 0.06], [0.42, 0.06]]) shape(ctx, withAlpha(wing, 0.75), [[0, -0.1], [dx * 0.6, dy - 0.08], [dx, dy], [dx * 0.6, dy + 0.1]]);
  line(ctx, body, 0.06, [[0, -0.18], [0, 0.6]]);
  disc(ctx, body, 0, -0.12, 0.08, 0.13);
  disc(ctx, body, 0, -0.3, 0.09, 0.07);
}

/** Open water lily, about 2 wide, from the same slant. */
function lily(ctx: Ctx, petal: string, { pale, gold, ink }: Paint) {
  const lit = lerpColor(petal, pale, 0.45);
  const edge = lerpColor(petal, ink, 0.2);
  const ring = (count: number, long: number, wide: number, lift: number, color: string, shift: number) => {
    const order = Array.from({ length: count }, (_, i) => ((i + shift) / count) * TAU).sort((a, b) => Math.sin(a) - Math.sin(b));
    for (const a of order) {
      const [dx, dy] = [Math.cos(a), Math.sin(a) * SLANT];
      const tip: Dot = [dx * long, dy * long - lift];
      const [nx, ny] = [-Math.sin(a) * wide, Math.cos(a) * wide * SLANT];
      const mid: Dot = [dx * long * 0.55, dy * long * 0.55 - lift * 0.45];
      for (const [tone, grow] of [[edge, 1.16], [color, 1]] as const) {
        ctx.fillStyle = tone;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.quadraticCurveTo(mid[0] + nx * 1.5 * grow, mid[1] + ny * 1.5 * grow, tip[0] * grow ** 0.4, tip[1] * grow ** 0.4);
        ctx.quadraticCurveTo(mid[0] - nx * 1.5 * grow, mid[1] - ny * 1.5 * grow, 0, 0);
        ctx.fill();
      }
    }
  };
  ring(11, 1, 0.24, 0.12, petal, 0);
  ring(9, 0.8, 0.22, 0.32, lerpColor(petal, lit, 0.5), 0.5);
  ring(7, 0.52, 0.18, 0.5, lit, 0.2);
  disc(ctx, gold, 0, -0.3, 0.2, 0.15);
  for (const [x, y] of [[-0.12, -0.38], [0, -0.42], [0.12, -0.38], [-0.06, -0.3], [0.08, -0.3]]) line(ctx, lerpColor(gold, pale, 0.4), 0.05, [[x, y], [x * 1.2, y - 0.08]]);
}

interface Company {
  paint: Paint;
  looks: Look[];
  bright: string;
  other: string;
  rand: Rand;
}
type Guest = (ctx: Ctx, company: Company) => void;

const GUESTS: readonly Guest[] = [
  // Heron on one leg
  (ctx, { paint: { pale, ink, gold } }) => {
    const coat = lerpColor(pale, ink, 0.12);
    line(ctx, ink, 0.03, [[0.02, -0.5], [0.02, 0]]);
    for (const dx of [-0.08, 0.02, 0.12]) line(ctx, ink, 0.024, [[0.02, 0], [0.02 + dx, 0.03]]);
    line(ctx, ink, 0.03, [[-0.06, -0.5], [0.1, -0.4], [-0.06, -0.34]]);
    shape(ctx, coat, [[-0.44, -0.44], [-0.2, -0.72], [0.12, -0.8], [0.22, -0.6], [0.04, -0.46], [-0.2, -0.42]]);
    shape(ctx, lerpColor(coat, ink, 0.4), [[-0.5, -0.4], [-0.24, -0.62], [0.02, -0.66], [-0.1, -0.5]]);
    curve(ctx, coat, 0.1, [[0.12, -0.68], [0.28, -0.86], [0.12, -1.06], [0.22, -1.24]]);
    disc(ctx, coat, 0.24, -1.27, 0.09, 0.075);
    poly(ctx, gold, [[0.3, -1.32], [0.66, -1.22], [0.29, -1.21]]);
    curve(ctx, ink, 0.04, [[0.26, -1.33], [0.1, -1.34], [-0.08, -1.26]]);
    disc(ctx, ink, 0.27, -1.28, 0.016);
  },
  // Tea party
  (ctx, { paint, looks, bright, other }) => {
    const { pale, ink, wood, gold, petal } = paint;
    for (const [x, look, mirror] of [[-0.62, looks[0], 1], [0.62, looks[1], -1]] as const) place(ctx, x, 0, 1, () => {
      rect(ctx, wood, -0.12, -0.2, 0.24, 0.05);
      for (const dx of [-0.1, 0.08]) line(ctx, wood, 0.03, [[dx, -0.18], [dx, 0]]);
      line(ctx, wood, 0.03, [[-0.12, -0.2], [-0.15, -0.56]]);
      figure(ctx, look, SIT);
      rect(ctx, pale, 0.24, -0.51, 0.085, 0.07, 0.015);
    }, 0, mirror);
    strawHat(ctx, [-0.62, -0.56], gold, petal);
    poly(ctx, bright, [[-0.36, -0.4], [0.36, -0.4], [0.42, -0.04], [0.3, -0.09], [0.16, -0.02], [0, -0.08], [-0.16, -0.02], [-0.3, -0.09], [-0.42, -0.04]]);
    disc(ctx, lerpColor(bright, pale, 0.35), 0, -0.4, 0.38, 0.07);
    disc(ctx, other, -0.06, -0.5, 0.11, 0.09);
    curve(ctx, other, 0.035, [[0.02, -0.5], [0.1, -0.53], [0.13, -0.6]]);
    disc(ctx, ink, -0.06, -0.6, 0.025);
    rect(ctx, pale, 0.12, -0.52, 0.18, 0.1, 0.02);
    rect(ctx, petal, 0.12, -0.55, 0.18, 0.05, 0.02);
    disc(ctx, petal, 0.21, -0.58, 0.028);
  },
  // Gardener asleep
  (ctx, { paint, looks, bright }) => {
    const { gold, pale, ink, shade } = paint;
    disc(ctx, shade, 0, 0.03, 0.8, 0.1);
    place(ctx, 0.02, -0.06, 1, () => {
      const look = { ...looks[0], style: 0.2 };
      figure(ctx, look, { hip: [0, -0.02], neck: [-0.34, -0.06], arms: [[[-0.44, -0.02], [-0.52, -0.12]], [[-0.18, -0.16], [-0.04, -0.14]]], legs: [[[0.24, -0.02], [0.5, 0.02]], [[0.2, -0.24], [0.32, 0.02]]], nod: -Math.PI / 2 + 0.2 }, true);
    });
    disc(ctx, gold, -0.52, -0.22, 0.16, 0.06, -0.5);
    disc(ctx, gold, -0.55, -0.27, 0.08, 0.07, -0.5);
    rect(ctx, bright, 0.68, -0.26, 0.24, 0.26, 0.03);
    line(ctx, bright, 0.05, [[0.9, -0.1], [1.08, -0.28]]);
    curve(ctx, bright, 0.035, [[0.68, -0.22], [0.76, -0.4], [0.9, -0.24]]);
    disc(ctx, lerpColor(bright, ink, 0.3), 1.09, -0.3, 0.05, 0.03, -0.8);
    for (const [x, y, r] of [[-0.62, -0.44, 0.028], [-0.54, -0.56, 0.04], [-0.42, -0.7, 0.054]]) disc(ctx, pale, x, y, r);
  },
  // Frogs in a choir, with a conductor
  (ctx, { paint, rand }) => {
    const { frog: green, pale, ink, wood, gold } = paint;
    const belly = lerpColor(green, pale, 0.55);
    for (const [x, y, size] of [[-0.34, -0.2, 0.46], [0.02, -0.24, 0.5], [0.38, -0.2, 0.46], [-0.54, 0.02, 0.48], [-0.14, 0.02, 0.5], [0.24, 0.02, 0.5]]) place(ctx, x, y, size, () => frog(ctx, green, belly, ink, pale, 0.35 + rand() * 0.65));
    place(ctx, 0.78, 0.12, 0.56, () => {
      frog(ctx, lerpColor(green, ink, 0.2), belly, ink, pale, 0);
      line(ctx, green, 0.08, [[-0.26, -0.34], [-0.46, -0.62]]);
      line(ctx, wood, 0.04, [[-0.46, -0.62], [-0.78, -0.86]]);
      poly(ctx, gold, [[-0.12, -0.36], [0, -0.32], [0.12, -0.36], [0.12, -0.24], [0, -0.29], [-0.12, -0.24]]);
    });
  },
  // Cat that regrets it
  (ctx, { paint, rand }) => {
    const { ink, pale, wood, leaf } = paint;
    const roll = rand();
    const coat = contrastingColor(leaf, [pick([wood, ink, lerpColor(ink, pale, 0.55)], roll), pale], 1.6);
    sorryCat(ctx, coat, contrastingColor(coat, [pale, ink], 1.6), paint);
  },
  // Turtles in a pile
  (ctx, { paint: { ink, wood, leaf, frog: green, pale } }) => {
    const shell = contrastingColor(leaf, [wood, ink, pale], 1.6);
    const skin = lerpColor(green, pale, 0.35);
    turtle(ctx, shell, skin, ink);
    place(ctx, -0.1, -0.5, 0.62, () => turtle(ctx, lerpColor(shell, pale, 0.2), skin, ink));
    place(ctx, -0.12, -0.81, 0.36, () => turtle(ctx, shell, skin, ink));
  },
  // Child that jumps from pad to pad
  (ctx, { paint: { shade, gleam, gold }, looks, bright }) => {
    disc(ctx, shade, 0, 0, 0.26, 0.06);
    curve(ctx, gleam, 0.028, [[-0.66, -0.1], [-0.52, -0.4], [-0.34, -0.56]]);
    curve(ctx, gleam, 0.022, [[-0.54, -0.06], [-0.44, -0.24], [-0.32, -0.36]]);
    place(ctx, 0, -0.2, 0.86, () => {
      figure(ctx, looks[0], LEAP);
      strawHat(ctx, [0.02, -0.98], gold, bright, -0.3);
    });
  },
  // Reader in a deckchair under a parasol
  (ctx, { paint: { wood, pale, ink }, looks, bright, other }) => {
    line(ctx, wood, 0.035, [[-0.36, 0], [-0.28, -1.22]]);
    ctx.fillStyle = bright;
    ctx.beginPath();
    ctx.moveTo(-0.84, -0.94);
    ctx.quadraticCurveTo(-0.62, -1.4, -0.27, -1.36);
    ctx.quadraticCurveTo(0.16, -1.34, 0.3, -0.86);
    ctx.quadraticCurveTo(0.14, -0.96, 0.02, -0.88);
    ctx.quadraticCurveTo(-0.14, -1.0, -0.28, -0.9);
    ctx.quadraticCurveTo(-0.44, -1.02, -0.56, -0.92);
    ctx.quadraticCurveTo(-0.7, -1.02, -0.84, -0.94);
    ctx.fill();
    for (const [x0, x1] of [[-0.56, -0.92], [0.02, -0.88]]) curve(ctx, pale, 0.05, [[-0.28, -1.35], [mix(-0.28, x0, 0.75), -1.18], [x0, x1]]);
    line(ctx, wood, 0.04, [[-0.34, -0.52], [0.32, 0]]);
    line(ctx, wood, 0.04, [[-0.2, 0], [0.4, -0.24]]);
    curve(ctx, other, 0.07, [[-0.33, -0.5], [-0.06, -0.14], [0.38, -0.22]]);
    place(ctx, 0.04, -0.06, 0.92, () => figure(ctx, looks[0], LAZE));
    poly(ctx, pale, [[0.02, -0.46], [0.14, -0.42], [0.2, -0.32], [0.08, -0.36]]);
    line(ctx, ink, 0.018, [[0.02, -0.46], [0.08, -0.36]]);
  },
  // Traveller who waits with a suitcase
  (ctx, { paint: { ink, wood, gold }, looks, bright, other }) => {
    figure(ctx, looks[0], { ...LISTEN, arms: [[[-0.1, -0.6], [-0.12, -0.46]], [[0.14, -0.72], [0.09, -0.82]]] });
    disc(ctx, ink, 0.012, -0.945, 0.15, 0.032);
    rect(ctx, ink, -0.075, -1.05, 0.17, 0.11, [0.05, 0.05, 0, 0]);
    rect(ctx, bright, -0.075, -0.98, 0.17, 0.028);
    rect(ctx, wood, -0.52, -0.34, 0.42, 0.33, 0.04);
    rect(ctx, other, -0.44, -0.34, 0.05, 0.33);
    rect(ctx, other, -0.24, -0.34, 0.05, 0.33);
    curve(ctx, ink, 0.03, [[-0.38, -0.34], [-0.31, -0.42], [-0.24, -0.34]]);
    disc(ctx, gold, -0.31, -0.16, 0.05, 0.07);
  },
  // Paddler who uses the pad as a boat, with a dog in front
  (ctx, { paint, looks, bright }) => {
    const { wood, ink, pale, leaf } = paint;
    const coat = contrastingColor(leaf, [wood, pale, ink], 1.6);
    figure(ctx, looks[0], PADDLE);
    line(ctx, wood, 0.034, [[0.2, -0.52], [0.36, 0.2]]);
    shape(ctx, bright, [[0.3, 0.1], [0.41, 0.08], [0.5, 0.36], [0.37, 0.4]]);
    place(ctx, 0.66, 0.02, 0.62, () => {
      curve(ctx, coat, 0.08, [[-0.2, -0.1], [-0.42, -0.14], [-0.46, -0.36]]);
      shape(ctx, coat, [[-0.28, 0], [-0.28, -0.26], [-0.06, -0.54], [0.12, -0.6], [0.2, -0.4], [0.16, 0]]);
      disc(ctx, coat, 0.14, -0.72, 0.17, 0.15);
      shape(ctx, coat, [[0.18, -0.78], [0.38, -0.7], [0.36, -0.6], [0.18, -0.6]]);
      shape(ctx, lerpColor(coat, ink, 0.4), [[0.0, -0.84], [0.08, -0.78], [0.04, -0.54], [-0.08, -0.56]]);
      disc(ctx, ink, 0.38, -0.68, 0.035);
      disc(ctx, contrastingColor(coat, [ink, pale], 1.8), 0.2, -0.76, 0.022);
      line(ctx, coat, 0.09, [[0.1, -0.3], [0.13, -0.02]]);
    });
  },
  // Angler with an umbrella
  (ctx, { paint: { wood, ink, gold, pale }, looks, bright, other }) => {
    line(ctx, wood, 0.028, [[-0.14, -0.2], [-0.1, -1.06]]);
    ctx.fillStyle = other;
    ctx.beginPath();
    ctx.moveTo(-0.6, -0.78);
    ctx.quadraticCurveTo(-0.5, -1.16, -0.1, -1.18);
    ctx.quadraticCurveTo(0.32, -1.16, 0.42, -0.76);
    ctx.quadraticCurveTo(0.28, -0.86, 0.16, -0.78);
    ctx.quadraticCurveTo(0.02, -0.88, -0.1, -0.79);
    ctx.quadraticCurveTo(-0.24, -0.88, -0.36, -0.79);
    ctx.quadraticCurveTo(-0.48, -0.87, -0.6, -0.78);
    ctx.fill();
    figure(ctx, looks[0], ANGLE);
    curve(ctx, wood, 0.024, [[0.2, -0.22], [0.62, -0.5], [0.98, -0.62]]);
    line(ctx, contrastingColor(other, [pale, ink], 1.3), 0.012, [[0.98, -0.62], [1.0, 0.16]]);
    disc(ctx, bright, 1.0, 0.17, 0.045);
    rect(ctx, gold, -0.46, -0.2, 0.2, 0.2, 0.03);
  },
  // Snails in a race
  (ctx, { paint: { pale, ink, wood, leaf }, bright, other }) => {
    for (const [i, [x, y]] of ([[-0.2, -0.24], [0.24, -0.04], [-0.36, 0.14]] as const).entries()) place(ctx, x, y, 0.6, () => {
      const body = contrastingColor(leaf, [lerpColor(pale, wood, 0.25), lerpColor(pale, ink, 0.55)], 1.35);
      shape(ctx, body, [[-0.6, 0], [-0.3, -0.12], [0.2, -0.12], [0.36, -0.34], [0.52, -0.34], [0.52, -0.1], [0.36, 0.02]]);
      for (const dx of [0.4, 0.5]) line(ctx, body, 0.035, [[dx, -0.32], [dx + 0.06, -0.5]]);
      for (const dx of [0.46, 0.56]) disc(ctx, ink, dx, -0.52, 0.035);
      const shell = [bright, other, wood][i];
      disc(ctx, shell, -0.1, -0.3, 0.29);
      ctx.strokeStyle = contrastingColor(shell, [pale, ink], 1.7);
      ctx.lineWidth = 0.05;
      ctx.beginPath();
      for (let k = 0; k <= 22; k++) ctx.lineTo(-0.1 + Math.cos(k * 0.55) * k * 0.0105, -0.3 + Math.sin(k * 0.55) * k * 0.0105);
      ctx.stroke();
    });
    for (const x of [0.62, 0.7]) line(ctx, wood, 0.03, [[x + 0.1, x > 0.65 ? 0.12 : -0.32], [x + 0.1, x > 0.65 ? -0.42 : -0.82]]);
    rect(ctx, pale, 0.7, -0.8, 0.14, 0.4);
    for (const [x, y] of [[0, 0], [1, 1], [0, 2], [1, 3], [0, 4]]) rect(ctx, ink, 0.7 + x * 0.07, -0.8 + y * 0.08, 0.07, 0.08);
  },
  // Ducklings on tour
  (ctx, { paint: { pale, ink, gold, leaf } }) => {
    place(ctx, 0.3, -0.04, 0.72, () => duck(ctx, contrastingColor(leaf, [pale, ink], 1.35), gold, lerpColor(ink, pale, 0.2)));
    for (const [x, y] of [[-0.2, 0], [-0.46, 0.05], [-0.72, 0.0]]) place(ctx, x, y, 0.34, () => duck(ctx, lerpColor(gold, pale, 0.2), lerpColor(gold, ink, 0.3), ink));
  },
];

// scheme-mode: semantic — pads, water and guests are mixed from the palette
export const giantLilyPadPond: PatternGenerator = {
  name: 'giant-lily-pad-pond',
  displayName: 'Giant Lily Pad Pond',
  description:
    'Giant water lily pads with turned-up rims and thorny red undersides crowd a pond and carry guests: a heron, a tea party, a sleeping gardener, a frog choir, turtles, a cat that regrets it, and big flowers.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;
    const padSize = getParam(options, paramDefs, 'padSize');
    const crowding = getParam(options, paramDefs, 'crowding');
    const guests = getParam(options, paramDefs, 'guests');
    const granularity = getParam(options, paramDefs, 'granularity');
    const plan = forkRand(rand);
    const layoutRand = forkRand(rand);
    const waterAt = forkPlaces(rand);

    const short = Math.min(width, height);
    const unit = short / granularity;
    const [cx, cy] = [width / 2, height / 2];
    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue } = tones;
    const one = pool[0];
    const tint = (share: number) => lerpColor(bg, one, share);

    const leaf = rich ? relight(hue(120), night ? 44 : 50, 48) : night ? tint(0.78) : lerpColor(bg, pale, 0.2);
    const deepWater = rich ? lerpColor(relight(hue(205), night ? 17 : 27, 52), ink, 0.15) : night ? bg : one;
    const paint: Paint = {
      ...tones,
      water: contrastingColor(leaf, [deepWater, lerpColor(deepWater, ink, 0.5), lerpColor(deepWater, pale, 0.5)], 1.7),
      gleam: rich ? lerpColor(relight(hue(200), 70, 45), pale, 0.4) : night ? tint(0.6) : lerpColor(bg, pale, 0.4),
      leaf,
      under: rich ? lerpColor(relight(hue(350), night ? 44 : 42, 56), ink, 0.08) : night ? tint(0.36) : tint(0.62),
      thorn: rich ? lerpColor(hue(350), pale, 0.55) : pale,
      petal: rich ? lerpColor(hue(335), pale, 0.42) : pale,
      gold: rich ? hue(46) : night ? pale : tint(0.4),
      wood: rich ? relight(hue(28), night ? 34 : 36) : lerpColor(one, ink, night ? 0.6 : 0.15),
      frog: rich ? contrastingColor(leaf, [relight(hue(85), 70, 60), relight(hue(120), 26, 50), pale], 1.45) : night ? lerpColor(one, ink, 0.55) : tint(0.75),
      shade: withAlpha(rich ? lerpColor(ink, hue(205), 0.2) : night ? bg : one, 0.3),
    };
    const { water, gleam, under, thorn, shade } = paint;
    const greens = rich
      ? [leaf, lerpColor(leaf, relight(hue(80), night ? 56 : 62, 55), 0.55), lerpColor(leaf, relight(hue(165), night ? 36 : 40, 45), 0.5), lerpColor(leaf, pale, 0.18)]
      : [leaf, lerpColor(leaf, one, night ? 0.35 : 0.14), lerpColor(leaf, night ? bg : one, 0.22)];

    ctx.fillStyle = water;
    ctx.fillRect(0, 0, width, height);

    // ── Water: lazy ripples, weed and carp under the surface
    const wave = lerpColor(water, gleam, rich ? 0.2 : 0.24);
    const [gw, gh] = [0.24, 0.075];
    const [colMax, rowMax] = [Math.ceil(width / unit / 2 / gw) + 1, Math.ceil(height / unit / 2 / gh) + 1];
    for (let row = -rowMax; row <= rowMax; row++) {
      for (let col = -colMax; col <= colMax; col++) {
        const [there, dx, dy, long] = rolls(waterAt(col, row), 4);
        if (there > 0.72) continue;
        const [x, y, w] = [cx + (col + dx) * gw * unit, cy + (row + dy) * gh * unit, unit * (0.03 + long * 0.06)];
        curve(ctx, wave, Math.max(1, unit * 0.005), [[x - w, y], [x - w * 0.4, y - w * 0.1], [x + w * 0.3, y + w * 0.08], [x + w, y - w * 0.02]]);
      }
    }
    const carp = rich ? lerpColor(hue(18), water, 0.35) : lerpColor(water, night ? one : pale, 0.5);
    for (let row = -Math.ceil(rowMax / 5); row <= rowMax / 5; row++) {
      for (let col = -Math.ceil(colMax / 2); col <= colMax / 2; col++) {
        const [there, dx, dy, turn, size] = rolls(waterAt(col, row + 5000), 5);
        if (there > 0.6) continue;
        const [x, y] = [cx + (col + dx) * gw * 2 * unit, cy + (row + dy) * gh * 5 * unit];
        place(ctx, x, y, unit * (0.05 + size * 0.03), () => {
          const patch = rich ? lerpColor(pale, water, 0.35) : lerpColor(water, pale, 0.75);
          shape(ctx, carp, [[-0.7, 0.02], [-1.15, -0.24], [-1.0, 0.02], [-1.18, 0.3]]);
          shape(ctx, patch, [[0.9, 0.06], [0.6, -0.2], [0, -0.24], [-0.74, 0.0], [0, 0.22], [0.62, 0.24]]);
          shape(ctx, carp, [[0.7, -0.12], [0.36, -0.22], [0.2, 0.04], [0.5, 0.14]]);
          shape(ctx, carp, [[0, -0.22], [-0.4, -0.14], [-0.3, 0.1], [-0.02, 0.02]]);
          for (const s of [-1, 1]) shape(ctx, patch, [[0.34, s * 0.18], [0.2, s * 0.46], [0.06, s * 0.4], [0.16, s * 0.18]]);
        }, turn * TAU);
      }
    }

    // ── Pads: packed on the pond, then pressed flat by the slant
    const items = tossLayout(layoutRand, {
      width,
      height: height / SLANT,
      granularity: (granularity * Math.min(width, height / SLANT)) / short,
      gap: 0.004,
      tiers: [
        { radius: 0.235 * padSize, jitter: 0.12, fill: mix(0.55, 1, crowding) },
        { radius: 0.13 * padSize, jitter: 0.14, fill: mix(0.4, 1, crowding) },
        { radius: 0.06 * padSize, jitter: 0.25, fill: mix(0.25, 1, crowding) },
        { radius: 0.026 * padSize, jitter: 0.3, fill: crowding * 0.7 },
      ],
    }).map((item) => ({ ...item, y: item.y * SLANT }));
    items.sort((a, b) => a.y - b.y);

    const wall = lerpColor(under, ink, 0.1);
    /** Outline with its notch, as angle and share of the radius. */
    const outlineOf = (rand2: Rand, r: number, notch: number) => {
      const [w1, w2] = [rand2() * TAU, rand2() * TAU];
      const count = clamp(Math.round(r / 3), 16, 56);
      const gapAngle = 0.1;
      const list: [number, number][] = [[notch, 0.56]];
      for (let i = 0; i <= count; i++) {
        const a = notch + gapAngle + (i / count) * (TAU - gapAngle * 2);
        list.push([a, 1 + Math.sin(a * 5 + w1) * 0.012 + Math.sin(a * 3 + w2) * 0.016]);
      }
      return list;
    };

    const drawPad = (x: number, y: number, r: number, own: Rand, green: string) => {
      const [notchRoll, spin, wear, dew] = rolls(own, 4);
      const notch = Math.PI * (0.12 + notchRoll * 0.76) + (spin < 0.3 ? Math.PI : 0);
      const outline = outlineOf(own, r, notch);
      const lift = r * 0.115;
      const at = ([a, share]: [number, number], grow: number, up: number): Dot => [x + Math.cos(a) * r * share * grow, y + Math.sin(a) * r * share * grow * SLANT - up];
      const trace = (grow: number, up: number) => {
        ctx.beginPath();
        for (const point of outline) ctx.lineTo(...at(point, grow, up));
        ctx.closePath();
      };
      // Shadow and pushed-up water
      ctx.fillStyle = lerpColor(water, ink, 0.4);
      ctx.beginPath();
      ctx.ellipse(x + r * 0.05, y + r * 0.08, r * 1.03, r * 1.03 * SLANT, 0, 0, TAU);
      ctx.fill();
      if (r > 14) {
        ctx.strokeStyle = wave;
        ctx.lineWidth = Math.max(1, r * 0.022);
        ctx.beginPath();
        ctx.ellipse(x, y + r * 0.06, r * 1.1, r * 1.1 * SLANT, 0, 0.1 * Math.PI, 0.9 * Math.PI);
        ctx.stroke();
      }
      // Outer side of the rim, where it faces the viewer
      ctx.fillStyle = wall;
      for (let i = 0; i < outline.length; i++) {
        const [p, q] = [outline[i], outline[(i + 1) % outline.length]];
        const [a, b, c, d] = [at(p, 0.95, 0), at(q, 0.95, 0), at(q, 1.02, lift), at(p, 1.02, lift)];
        ctx.beginPath();
        for (const corner of [a, b, c, d]) ctx.lineTo(corner[0], corner[1]);
        ctx.closePath();
        ctx.fill();
      }
      if (r > 22) {
        for (let i = 1; i < outline.length; i += 2) {
          if (Math.sin(outline[i][0]) < 0.05) continue;
          line(ctx, lerpColor(under, thorn, 0.4), Math.max(0.8, r * 0.009), [at(outline[i], 0.955, 0), at(outline[i], 1.01, lift * 0.9)], 'butt');
          if (r > 45) for (const t of [0.35, 0.7]) disc(ctx, thorn, ...at(outline[i], 0.95 + 0.07 * t, lift * t), r * 0.0085);
        }
      }
      // Inside: the standing rim behind, then the floor with its ribs
      const inner = lerpColor(green, rich ? hue(75) : pale, 0.35);
      ctx.fillStyle = lerpColor(inner, under, rich ? 0.3 : 0.25);
      trace(1.02, lift);
      ctx.fill();
      ctx.save();
      trace(1.0, lift);
      ctx.clip();
      ctx.fillStyle = inner;
      trace(0.985, lift * 0.72);
      ctx.fill();
      ctx.fillStyle = lerpColor(green, ink, 0.3);
      trace(0.955, lift * 0.06);
      ctx.fill();
      ctx.fillStyle = green;
      trace(0.94, -lift * 0.04);
      ctx.fill();
      const rib = rich ? lerpColor(green, relight(hue(70), 78, 50), 0.62) : lerpColor(green, one, night ? 0 : 0.42);
      const ribs = r > 30 ? 16 : 9;
      const ribColor = rich || !night ? rib : lerpColor(green, bg, 0.4);
      if (r > 9) {
        for (let i = 0; i < ribs; i++) {
          const a = notch + ((i + 0.5) / ribs) * TAU;
          const fork = TAU / ribs / 4;
          const width1 = Math.max(0.9, r * 0.018);
          const root: Dot = [x + Math.cos(a) * r * 0.05, y + Math.sin(a) * r * 0.05 * SLANT];
          const split = at([a, 0.52], 1, 0);
          line(ctx, ribColor, width1, [root, split]);
          for (const s of [-1, 1]) curve(ctx, ribColor, width1 * 0.72, [split, at([a + s * fork * 0.7, 0.74], 1, 0), at([a + s * fork, 0.93], 1, 0)]);
        }
        if (r > 40) {
          ctx.strokeStyle = withAlpha(ribColor, 0.55);
          ctx.lineWidth = Math.max(0.8, r * 0.007);
          for (const share of [0.3, 0.52, 0.74]) {
            ctx.beginPath();
            for (let i = 0; i <= ribs * 2; i++) ctx.lineTo(...at([notch + (i / ribs / 2) * TAU, share + (i % 2 ? 0.02 : -0.02)], 1, 0));
            ctx.stroke();
          }
        }
        // Shade under the front rim, light on the far side
        ctx.fillStyle = withAlpha(pale, rich ? 0.16 : 0.12);
        ctx.beginPath();
        ctx.ellipse(x - r * 0.32, y - r * 0.24 * SLANT, r * 0.5, r * 0.4 * SLANT, -0.2, 0, TAU);
        ctx.fill();
        if (r > 34) for (let i = 0; i < 3; i++) {
          const a = dew * TAU + i * 2.1;
          const [px, py] = at([a, 0.62 + wear * 0.2], 1, 0);
          disc(ctx, withAlpha(paint.gleam, 0.85), px, py, r * 0.024, r * 0.017);
          disc(ctx, pale, px - r * 0.007, py - r * 0.005, r * 0.008);
        }
      }
      ctx.restore();
      ctx.strokeStyle = rich ? lerpColor(inner, pale, 0.35) : night ? one : lerpColor(one, bg, 0.25);
      ctx.lineWidth = Math.max(1, r * 0.022);
      ctx.lineJoin = 'round';
      trace(1.015, lift);
      ctx.stroke();
    };

    /** A pad on its edge, so the thorny underside shows. */
    const drawTipped = (x: number, y: number, r: number, own: Rand, green: string, mirror: number) => {
      const [turn] = rolls(own, 1);
      ctx.strokeStyle = gleam;
      ctx.lineWidth = Math.max(1, r * 0.02);
      for (const wide of [0.92, 1.1]) {
        ctx.beginPath();
        ctx.ellipse(x, y + r * 0.34, r * wide, r * wide * 0.3, 0, 0, TAU);
        ctx.stroke();
      }
      ctx.save();
      ctx.beginPath();
      ctx.rect(x - r * 2, y - r * 2, r * 4, r * 2.36);
      ctx.clip();
      place(ctx, x, y - r * 0.12, r, () => {
        const tall = 0.86;
        disc(ctx, lerpColor(green, ink, 0.12), 0.09, -0.05, 0.92, tall);
        disc(ctx, lerpColor(green, rich ? hue(75) : pale, 0.4), 0.06, -0.03, 0.92, tall);
        disc(ctx, under, 0, 0, 0.9, tall * 0.98);
        const ridge = lerpColor(under, thorn, 0.36);
        const dark = lerpColor(under, ink, 0.32);
        for (let i = 0; i < 14; i++) {
          const a = turn + (i / 14) * TAU;
          const at = (share: number, da = 0): Dot => [Math.cos(a + da) * share * 0.9, Math.sin(a + da) * share * tall * 0.98];
          for (const [color, wide, off] of [[dark, 0.075, 0.018], [ridge, 0.05, 0]] as const) {
            const down = ([px, py]: Dot): Dot => [px + off, py + off];
            line(ctx, color, wide, [down(at(0.04)), down(at(0.55))]);
            for (const s of [-1, 1]) line(ctx, color, wide * 0.66, [down(at(0.55)), down(at(0.76, s * 0.07)), down(at(0.96, s * 0.11))]);
          }
          for (const share of [0.2, 0.36, 0.52]) {
            const [px, py] = at(share);
            poly(ctx, thorn, [[px - 0.02, py + 0.014], [px + 0.02, py + 0.014], [px + 0.006, py - 0.05]]);
          }
          for (const s of [-1, 1]) {
            const [px, py] = at(0.8, s * 0.085);
            poly(ctx, thorn, [[px - 0.016, py + 0.01], [px + 0.016, py + 0.01], [px + 0.005, py - 0.042]]);
          }
        }
        for (const share of [0.38, 0.62, 0.82]) {
          ctx.strokeStyle = withAlpha(ridge, 0.7);
          ctx.lineWidth = 0.022;
          ctx.beginPath();
          ctx.ellipse(0, 0, share * 0.9, share * tall * 0.98, 0, 0, TAU);
          ctx.stroke();
        }
        curve(ctx, lerpColor(under, green, 0.6), 0.12, [[0, 0], [-0.08, 0.3], [0.05, 0.7]]);
      }, 0.16 * mirror, mirror);
      ctx.restore();
      line(ctx, gleam, Math.max(1, r * 0.028), [[x - r * 0.78, y + r * 0.35], [x + r * 0.8, y + r * 0.35]]);
      // Whoever caused it hangs on to the rim
      place(ctx, x + mirror * r * 0.1, y - r * 0.92, r * 0.36, () => frog(ctx, paint.frog, lerpColor(paint.frog, pale, 0.55), ink, pale, 0.9));
    };

    interface Seated {
      y: number;
      draw: () => void;
    }
    const seats: Seated[] = [];
    const deck = Math.floor(plan() * GUESTS.length);
    const toMiddle = ({ x, y }: { x: number; y: number }) => Math.hypot(x - cx, (y - cy) / SLANT) / unit;
    /** Close to the middle everybody is different. */
    const near = items.filter((item) => item.tier < 2 && toMiddle(item) < 0.62).sort((a, b) => toMiddle(a) - toMiddle(b));
    const tippedRank = 2 + Math.floor(plan() * 2);
    for (const item of items) {
      const { x, y, r, tier } = item;
      const own = forkRand(item.rand);
      const [kind, side, there, bright, green] = rolls(own, 5);
      const mirror = side < 0.5 ? 1 : -1;
      const rank = near.indexOf(item);
      const color = pick(greens, green);
      if (r < 2.4) continue;
      const lookRand = forkRand(own);
      const padRand = forkRand(own);
      if (tier === 3) {
        // Young leaves and duckweed
        disc(ctx, lerpColor(water, ink, 0.4), x + r * 0.1, y + r * 0.16, r, r * SLANT);
        disc(ctx, color, x, y, r, r * SLANT);
        poly(ctx, water, [[x, y], [x + Math.cos(kind * TAU) * r * 1.1, y + Math.sin(kind * TAU) * r * 1.1 * SLANT], [x + Math.cos(kind * TAU + 0.42) * r * 1.1, y + Math.sin(kind * TAU + 0.42) * r * 1.1 * SLANT]]);
        continue;
      }
      const bloomHere = tier === 2 && kind < 0.42;
      const tipped = tier === 1 && (rank === tippedRank || (rank < 0 && kind > 0.86));
      if (tipped) {
        seats.push({ y: y + r * 0.35, draw: () => drawTipped(x, y, r * 1.05, padRand, color, mirror) });
        continue;
      }
      if (bloomHere) {
        const petal = rich ? pick([paint.petal, lerpColor(paint.petal, pale, 0.75), lerpColor(hue(300), pale, 0.4), lerpColor(hue(46), pale, 0.4)], bright) : paint.petal;
        seats.push({ y: y + r * 0.3, draw: () => {
          for (const s of [-1, 1]) shape(ctx, lerpColor(color, ink, 0.2), [[x, y], [x + s * r * 0.7, y - r * 0.2], [x + s * r * 1.15, y + r * 0.16], [x + s * r * 0.5, y + r * 0.34]]);
          place(ctx, x, y, r * 1.02, () => lily(ctx, petal, paint));
        } });
        continue;
      }
      // Pressed together: a little larger than the space they got
      drawPad(x, y, r * 1.03, padRand, color);
      const looks = [dress(tones, color, lookRand), dress(tones, color, lookRand)];
      const brightOf = (roll: number) => contrastingColor(color, [pick(tones.brights, roll), pick(tones.brights, (roll + 0.4) % 1), pale, ink], 1.6);
      const company: Company = { paint: { ...paint, leaf: color }, looks, bright: brightOf(bright), other: brightOf((bright + 0.3) % 1), rand: forkRand(own) };
      if (tier === 2) {
        if (r < 9 || there > guests * 0.8) continue;
        const small = kind < 0.68 ? 0 : kind < 0.84 ? 1 : 2;
        seats.push({ y: y + 1, draw: () => {
          if (small === 0) place(ctx, x, y + r * 0.22, r * 1.05, () => frog(ctx, contrastingColor(color, [paint.frog, pale, ink], 1.4), lerpColor(paint.frog, pale, 0.55), ink, pale, bright), 0, mirror);
          else if (small === 1) place(ctx, x, y - r * 0.9, r * 1.1, () => dragonfly(ctx, contrastingColor(color, [rich ? hue(205) : one, ink], 1.6), gleam), 0.5 * mirror);
          else place(ctx, x, y + r * 0.2, r * 0.95, () => turtle(ctx, contrastingColor(color, [paint.wood, ink], 1.6), lerpColor(paint.frog, pale, 0.3), ink), 0, mirror);
        } });
        continue;
      }
      if (rank < 0 && there > guests * 0.92) continue;
      if (rank > 0 && there > 0.4 + guests * 0.75) continue;
      const which = rank >= 0 ? (deck + rank * 5) % GUESTS.length : Math.floor(kind * GUESTS.length);
      const size = Math.min(tier === 0 ? r * 0.72 : r * 1.0, unit * 0.18 * padSize);
      if (size < 9) continue;
      seats.push({ y: y + r * 0.1, draw: () => {
        disc(ctx, shade, x + size * 0.12, y + r * 0.13, size * 0.5, size * 0.12);
        place(ctx, x, y + r * 0.12, size, () => GUESTS[which](ctx, company), 0, mirror);
      } });
    }
    seats.sort((a, b) => a.y - b.y);
    for (const { draw } of seats) draw();
  },
};
