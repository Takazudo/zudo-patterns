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
  createNoise2D,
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
  { type: 'slider', key: 'terraceSize', label: 'Terrace Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'flooded', label: 'Flooded Fields', min: 0.1, max: 0.95, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'village', label: 'Village Life', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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

/** Screen height of one unit of ground depth: the land is seen from a slope opposite. */
const FLAT = 0.62;
/** Height of one terrace wall. */
const RISE = 0.04;
const HILL_X = 1.5;
const HILL_Y = 1.36;
const PLOT = 0.18;
/** Hills end in a flat top for the village. */
const PLATEAU = 0.8;

interface Hill {
  x: number;
  y: number;
  r: number;
  tall: number;
  own: Rand;
}

/** One paddy field between two dikes. */
interface Plot {
  x: number;
  y: number;
  level: number;
  outline: readonly Dot[];
  wet: boolean;
  /** Dry ground on a hilltop, for houses. */
  yard: boolean;
  age: number;
  col: number;
  row: number;
  size: number;
  own: Rand;
}

const BEND: Pose = { hip: [-0.08, -0.52], neck: [0.2, -0.56], arms: [[[0.26, -0.36], [0.32, -0.12]], [[0.3, -0.34], [0.36, -0.08]]], legs: [[[-0.1, -0.26], [-0.14, 0]], [[-0.02, -0.26], [0.02, 0]]], nod: 0.5 };
const HOE: Pose = { hip: [0, -0.46], neck: [0.07, -0.76], arms: [[[0.2, -0.62], [0.3, -0.7]], [[0.14, -0.56], [0.24, -0.56]]], legs: [[[-0.05, -0.22], [-0.12, 0]], [[0.06, -0.22], [0.07, 0]]], nod: 0.2 };
const CARRY: Pose = { hip: [0, -0.46], neck: [0.03, -0.77], arms: [[[0.14, -0.66], [0.2, -0.8]], [[-0.12, -0.64], [-0.02, -0.78]]], legs: [[[0.02, -0.22], [-0.14, -0.03]], [[0.07, -0.24], [0.13, 0]]] };
const LEAD: Pose = { hip: [0, -0.46], neck: [0.05, -0.77], arms: [[[-0.13, -0.6], [-0.26, -0.5]], [[0.13, -0.56], [0.24, -0.6]]], legs: [[[0.02, -0.22], [-0.14, -0.03]], [[0.08, -0.24], [0.14, 0]]] };
const RIDE: Pose = { hip: [0, -0.1], neck: [-0.02, -0.4], arms: [[[0.1, -0.24], [0.2, -0.36]], [[0.08, -0.26], [0.19, -0.33]]], legs: [[[0.15, -0.04], [0.16, 0.16]], [[0.13, -0.02], [0.13, 0.18]]] };

/** Farmer with a wide cone hat, 1 tall. */
function farmer(ctx: Ctx, look: Look, pose: Pose, hat: string, band: string) {
  figure(ctx, look, pose);
  const { neck, nod = 0 } = pose;
  ctx.save();
  ctx.translate(neck[0] + 0.012, neck[1] - 0.045);
  ctx.rotate(nod);
  poly(ctx, hat, [[-0.21, -0.1], [0.0, -0.265], [0.23, -0.09], [0.12, -0.075], [-0.1, -0.08]]);
  line(ctx, band, 0.018, [[-0.095, -0.165], [0.11, -0.165]], 'butt');
  ctx.restore();
}

/** Palm about 1 tall, foot on y = 0. */
function palm(ctx: Ctx, trunk: string, leaf: string, light: string, lean: number, nut?: string) {
  const top: Dot = [lean * 0.26, -0.72];
  curve(ctx, trunk, 0.045, [[0, 0], [lean * 0.03, -0.32], top]);
  line(ctx, trunk, 0.075, [[-0.01, -0.01], [0.01, -0.01]]);
  for (const [i, [dx, dy, drop]] of ([[-0.3, -0.2, 0.2], [0.3, -0.2, 0.2], [-0.14, -0.27, 0.05], [0.16, -0.27, 0.06], [-0.36, -0.05, 0.27], [0.36, -0.05, 0.27], [-0.2, 0.02, 0.3], [0.2, 0.02, 0.3]] as const).entries()) {
    const tip: Dot = [top[0] + dx, top[1] + dy + drop];
    const mid: Dot = [top[0] + dx * 0.55, top[1] + dy * 0.9 - 0.02];
    ctx.fillStyle = i % 2 ? light : leaf;
    ctx.beginPath();
    ctx.moveTo(top[0], top[1]);
    ctx.quadraticCurveTo(mid[0], mid[1] - 0.05, tip[0], tip[1]);
    // Ragged lower edge
    for (const t of [0.8, 0.6, 0.4, 0.2]) {
      const [ex, ey] = [mix(mix(top[0], mid[0], t), mix(mid[0], tip[0], t), t), mix(mix(top[1], mid[1], t), mix(mid[1], tip[1], t), t)];
      ctx.lineTo(ex - dx * 0.03, ey + 0.1 - t * 0.02);
      ctx.lineTo(ex - dx * 0.12, ey + 0.035);
    }
    ctx.closePath();
    ctx.fill();
  }
  if (nut) for (const dx of [-0.035, 0.04]) disc(ctx, nut, top[0] + dx, top[1] + 0.035, 0.034);
}

/** Stilt house with a steep thatched roof, about 1 wide, stilts on y = 0. */
function hut(ctx: Ctx, wall: string, roof: string, dark: string, lamp: string) {
  const thatch = lerpColor(roof, dark, 0.32);
  for (const x of [-0.3, -0.1, 0.12, 0.32]) line(ctx, dark, 0.045, [[x, 0], [x, -0.2]], 'butt');
  rect(ctx, wall, -0.36, -0.48, 0.72, 0.31);
  for (const x of [-0.24, -0.12, 0.24]) line(ctx, lerpColor(wall, dark, 0.3), 0.016, [[x, -0.48], [x, -0.17]], 'butt');
  rect(ctx, lamp, -0.03, -0.42, 0.18, 0.25);
  line(ctx, dark, 0.05, [[-0.42, -0.17], [0.42, -0.17]], 'butt');
  for (const x of [0.02, 0.1]) line(ctx, dark, 0.022, [[x, -0.17], [x - 0.06, 0]]);
  poly(ctx, roof, [[-0.52, -0.42], [-0.3, -0.95], [0.3, -0.95], [0.52, -0.42]]);
  for (const x of [-0.36, -0.19, -0.02, 0.15, 0.32]) line(ctx, thatch, 0.018, [[x, -0.44], [x * 0.62, -0.92]]);
  line(ctx, thatch, 0.05, [[-0.33, -0.95], [0.33, -0.95]]);
  line(ctx, thatch, 0.045, [[-0.52, -0.42], [0.52, -0.42]]);
}

/** Water buffalo, about 1 long, facing right, feet on y = 0. */
function buffalo(ctx: Ctx, coat: string, horn: string, eye: string) {
  const shade = lerpColor(coat, '#000000', 0.25);
  for (const [x, tone] of [[-0.26, shade], [0.2, shade], [-0.36, coat], [0.1, coat]] as const) line(ctx, tone, 0.095, [[x, -0.25], [x, -0.03]]);
  shape(ctx, coat, [[-0.46, -0.42], [-0.34, -0.6], [-0.05, -0.62], [0.16, -0.66], [0.3, -0.54], [0.26, -0.28], [0, -0.2], [-0.3, -0.2], [-0.45, -0.26]]);
  curve(ctx, coat, 0.03, [[-0.44, -0.46], [-0.53, -0.32], [-0.5, -0.16]]);
  shape(ctx, coat, [[0.22, -0.6], [0.4, -0.6], [0.5, -0.44], [0.58, -0.3], [0.48, -0.24], [0.36, -0.36], [0.24, -0.4]]);
  disc(ctx, shade, 0.54, -0.28, 0.05, 0.045);
  curve(ctx, horn, 0.05, [[0.36, -0.6], [0.26, -0.7], [0.1, -0.74], [0.0, -0.68]]);
  curve(ctx, horn, 0.045, [[0.41, -0.6], [0.44, -0.74], [0.34, -0.84]]);
  disc(ctx, coat, 0.27, -0.5, 0.07, 0.035, -0.4);
  disc(ctx, eye, 0.44, -0.47, 0.02);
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

function duck(ctx: Ctx, coat: string, beak: string, dark: string) {
  shape(ctx, coat, [[-0.5, -0.34], [-0.2, -0.24], [0.14, -0.3], [0.32, -0.14], [0.16, 0.02], [-0.24, 0.02]]);
  disc(ctx, coat, 0.24, -0.42, 0.16);
  poly(ctx, beak, [[0.37, -0.46], [0.58, -0.38], [0.36, -0.34]]);
  disc(ctx, dark, 0.28, -0.46, 0.03);
}

function cutHalf(outline: readonly Dot[], mx: number, my: number, nx: number, ny: number): Dot[] {
  const kept: Dot[] = [];
  for (let i = 0; i < outline.length; i++) {
    const [a, b] = [outline[i], outline[(i + 1) % outline.length]];
    const da = (a[0] - mx) * nx + (a[1] - my) * ny;
    const db = (b[0] - mx) * nx + (b[1] - my) * ny;
    if (da <= 0) kept.push(a);
    if (da < 0 !== db < 0 && da !== db) kept.push(between(a, b, da / (da - db)));
  }
  return kept;
}

/** Height samples on a grid; `col` and `row` place it on the plane. */
interface Relief {
  step: number;
  col: number;
  row: number;
  cols: number;
  rows: number;
  heights: Float64Array;
}

/**
 * Closed outlines of everything at or above each of the heights 1 / parts, 2 / parts, 3 / parts and so on.
 * The inside is on the same side of every outline. The outermost samples count as low ground.
 */
function outlines({ step, col, row, cols, rows, heights }: Relief, parts: number): Dot[][][] {
  const next: Map<number, number>[] = [];
  const high = (at: number, value: number) => {
    const i = at % cols;
    return i > 0 && i < cols - 1 && at >= cols && at < cols * (rows - 1) && heights[at] * parts >= value;
  };
  for (let j = 0; j < rows - 1; j++) {
    for (let i = 0; i < cols - 1; i++) {
      const at = j * cols + i;
      const corners = [at, at + 1, at + cols + 1, at + cols];
      const [a, b, c, d] = [heights[at], heights[at + 1], heights[at + cols + 1], heights[at + cols]];
      const rim = i === 0 || j === 0 || i === cols - 2 || j === rows - 2;
      const last = Math.floor(Math.max(a, b, c, d) * parts);
      for (let value = rim ? 1 : Math.max(1, Math.ceil(Math.min(a, b, c, d) * parts)); value <= last; value++) {
        const inside = corners.map((corner) => high(corner, value));
        const edges = [at * 2, (at + 1) * 2 + 1, (at + cols) * 2, at * 2 + 1];
        const links = (next[value] ??= new Map());
        for (let e = 0; e < 4; e++) {
          if (!inside[e] || inside[(e + 1) % 4]) continue;
          let first = e;
          while (inside[(first + 3) % 4]) first = (first + 3) % 4;
          links.set(edges[e], edges[(first + 3) % 4]);
        }
      }
    }
  }
  return Array.from(next, (links, value) => {
    const loops: Dot[][] = [];
    if (!links) return loops;
    let rim = false;
    const place = (edge: number): Dot => {
      const at = edge >> 1;
      const down = edge & 1;
      const other = at + (down ? cols : 1);
      const [a, b] = [heights[at], heights[other]];
      const t = high(at, value) !== high(other, value) && a !== b ? clamp((value / parts - a) / (b - a), 0, 1) : 0.5;
      const [i, j] = [at % cols, Math.floor(at / cols)];
      if (i === 0 || j === 0 || i >= cols - 2 || j >= rows - 2) rim = true;
      return [(col + i + (down ? 0 : t)) * step, (row + j + (down ? t : 0)) * step];
    };
    while (links.size > 0) {
      const start = links.keys().next().value as number;
      const loop: Dot[] = [];
      let edge = start;
      rim = false;
      do {
        loop.push(place(edge));
        const to = links.get(edge) as number;
        links.delete(edge);
        edge = to;
      } while (edge !== start && links.has(edge));
      // Specks would look like pillars; an outline that the canvas cuts off is never one
      const size = loop.reduce((sum, [x, y], i) => sum + (x * loop[(i + 1) % loop.length][1] - loop[(i + 1) % loop.length][0] * y) / 2, 0);
      if (loop.length > 5 && (rim || Math.abs(size) > (value % parts ? 0.002 : 0.03))) loops.push(loop);
    }
    return loops;
  });
}

/** Smooth closed outlines on the screen, lifted by a height. */
function traceLoops(ctx: Ctx, loops: readonly Dot[][], lift: number) {
  for (const loop of loops) {
    const n = loop.length;
    const middle = (i: number): Dot => between(loop[i % n], loop[(i + 1) % n], 0.5);
    const [sx, sy] = middle(n - 1);
    ctx.moveTo(sx, sy * FLAT - lift);
    for (let i = 0; i < n; i++) {
      const [mx, my] = middle(i);
      ctx.quadraticCurveTo(loop[i][0], loop[i][1] * FLAT - lift, mx, my * FLAT - lift);
    }
    ctx.closePath();
  }
}

// scheme-mode: tonal
export const riceTerraceMirrors: PatternGenerator = {
  name: 'rice-terrace-mirrors',
  displayName: 'Rice Terrace Mirrors',
  description:
    'Rice terraces wind round the hills and step down with low earth walls. Flooded fields mirror clouds and palms, green ones show every age of rice, and farmers, buffaloes, ducks and stilt houses share the slopes.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;
    const terraceSize = getParam(options, paramDefs, 'terraceSize');
    const flooded = getParam(options, paramDefs, 'flooded');
    const village = getParam(options, paramDefs, 'village');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const hillAt = forkPlaces(rand);
    const plotAt = forkPlaces(rand);
    const cloudAt = forkPlaces(rand);
    const mistAt = forkPlaces(rand);
    const bend = createNoise2D(forkRand(rand));
    const soil = createNoise2D(forkRand(rand));

    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue } = tones;
    const unit = (0.84 * terraceSize * Math.min(width, height)) / granularity;
    const turn = Math.floor(whole() * 60);
    const thin = (w: number) => Math.max(w, 0.8 / unit);
    /** Clouds, rings on the water and dike edges would be smaller than a pixel or two. */
    const tiny = unit < 60;

    const sky = rich ? relight(hue(205), night ? 58 : 76) : night ? lerpColor(bg, pool[0], 0.72) : lerpColor(bg, pool[0], 0.12);
    const skies = rich
      ? [sky, lerpColor(sky, pale, 0.35), lerpColor(sky, relight(hue(night ? 280 : 20), night ? 62 : 84), 0.7)]
      : [sky, lerpColor(sky, pale, 0.4), lerpColor(sky, pool[0], 0.1)];
    const leaf = rich ? hue(125) : lerpColor(bg, pool[0], night ? 0.3 : 0.62);
    const sun = rich ? hue(50) : lerpColor(bg, pool[0], night ? 0.5 : 0.32);
    const dim = night ? 0.3 : 0;
    const crops = (rich ? [lerpColor(leaf, sun, 0.5), lerpColor(leaf, sun, 0.22), leaf, lerpColor(leaf, ink, 0.22), lerpColor(sun, leaf, 0.12)] : [lerpColor(leaf, sun, 0.6), lerpColor(leaf, sun, 0.3), leaf, lerpColor(leaf, ink, 0.2), sun]).map(
      (color) => lerpColor(color, ink, dim),
    );
    const earth = rich ? lerpColor(relight(hue(28), 42), leaf, 0.25) : lerpColor(leaf, ink, 0.45);
    const wall = lerpColor(earth, ink, night ? 0.45 : 0.25);
    const wallLit = lerpColor(wall, rich ? sun : pale, 0.28);
    const wallDark = lerpColor(wall, ink, 0.4);
    const rim = lerpColor(rich ? lerpColor(sun, leaf, 0.35) : leaf, pale, night ? 0.25 : 0.42);
    const grass = lerpColor(lerpColor(rim, leaf, 0.25), ink, night ? 0.25 : 0);
    const straw = rich ? lerpColor(hue(45), pale, 0.35) : pale;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];

    const top = 17;
    /** Everything within this distance of the canvas is worked out, because it decides where the edges of visible fields lie. */
    const reach = 0.9;
    const [left, right] = [-halfW - reach, halfW + reach];
    const [north, south] = [-halfH / FLAT - reach, (halfH + top * RISE) / FLAT + 0.4];
    const near: Hill[] = [];
    for (let row = Math.floor(north / HILL_Y) - 1; row <= Math.ceil(south / HILL_Y) + 1; row++) {
      for (let col = Math.floor(left / HILL_X) - 1; col <= Math.ceil(right / HILL_X) + 1; col++) {
        const own = hillAt(col, row);
        const [a, b, c, d] = rolls(own, 4);
        near.push({ x: (col + (row & 1 ? 0.25 : -0.25) + (a - 0.5) * 0.36) * HILL_X, y: (row + (b - 0.5) * 0.36) * HILL_Y, r: 1.0 + c * 0.3, tall: 10 + d * 4, own });
      }
    }
    const warp = (x: number, y: number): Dot => [x + bend(x * 1.5, y * 1.5) * 0.13, y + bend(x * 1.5 + 40, y * 1.5) * 0.13];
    const rough = (x: number, y: number) => 0.55 + bend(x * 0.8 - 30, y * 0.8) * 0.5 + bend(x * 2.3, y * 2.3 + 70) * 0.38;
    // Heights on a grid that is fixed to the plane, not to the canvas
    const step = Math.max(0.022, 5.8 / unit);
    const [col0, row0] = [Math.floor(left / step), Math.floor(north / step)];
    const [cols, rows] = [Math.ceil(right / step) + 1 - col0, Math.ceil(south / step) + 1 - row0];
    const heights = new Float64Array(cols * rows);
    const reachOf = near.map(({ r }) => r + 0.3);
    for (let j = 0; j < rows; j++) {
      const y = (row0 + j) * step;
      const line = near.filter((hill, i) => Math.abs(hill.y - y) < reachOf[i]);
      for (let i = 0; i < cols; i++) {
        const x = (col0 + i) * step;
        const [wx, wy] = warp(x, y);
        let h = rough(x, y);
        for (const hill of line) {
          const q = 1 - ((wx - hill.x) ** 2 + (wy - hill.y) ** 2) / (hill.r * hill.r);
          if (q > 0) h += hill.tall * Math.min(PLATEAU, q * (0.4 + 0.6 * q));
        }
        heights[j * cols + i] = h;
      }
    }
    const ground = (x: number, y: number) => {
      const [gx, gy] = [clamp(x / step - col0, 0, cols - 1.001), clamp(y / step - row0, 0, rows - 1.001)];
      const [i, j] = [Math.floor(gx), Math.floor(gy)];
      const at = j * cols + i;
      return mix(mix(heights[at], heights[at + 1], gx - i), mix(heights[at + cols], heights[at + cols + 1], gx - i), gy - j);
    };
    const levelAt = (x: number, y: number) => Math.max(0, Math.floor(ground(x, y)));
    const slope = (x: number, y: number): Dot => {
      const e = 0.01;
      return [(ground(x + e, y) - ground(x - e, y)) / (2 * e), (ground(x, y + e) - ground(x, y - e)) / (2 * e)];
    };
    const screen = (x: number, y: number, level: number): Dot => [x, y * FLAT - level * RISE];
    /** Whether land in front hides this spot. */
    const seen = (x: number, y: number, level: number) => {
      const base = y * FLAT - level * RISE;
      for (let t = 0.03; t < 1; t += 0.04) if ((y + t) * FLAT - levelAt(x, y + t) * RISE < base) return false;
      return true;
    };

    const margin = Math.floor((reach - 0.15) / step);
    const inner: Relief = { step, col: col0 + margin, row: row0 + margin, cols: cols - margin * 2, rows: rows - margin, heights: new Float64Array((cols - margin * 2) * (rows - margin)) };
    for (let j = 0; j < inner.rows; j++) inner.heights.set(heights.subarray((j + margin) * cols + margin, (j + margin + 1) * cols - margin), j * inner.cols);
    /** Rows of rice follow the terrace, as long as they can be seen. */
    const parts = unit > 240 ? 6 : unit > 205 ? 3 : 1;
    const contours = outlines(inner, parts);

    // Fields: places on the middle line of their terrace, so that the dikes between them run across it
    interface Site {
      x: number;
      y: number;
      level: number;
      rank: number;
      col: number;
      row: number;
      own: Rand;
      kept: boolean;
    }
    const sites: Site[] = [];
    const [siteCol0, siteCol1] = [Math.ceil(left / PLOT), Math.floor(right / PLOT) - 1];
    const [siteRow0, siteRow1] = [Math.ceil(north / PLOT), Math.floor(south / PLOT) - 1];
    const siteCols = siteCol1 - siteCol0 + 1;
    for (let row = siteRow0; row <= siteRow1; row++) {
      for (let col = siteCol0; col <= siteCol1; col++) {
        const own = plotAt(col, row);
        const [a, b, rank] = rolls(own, 3);
        let [x, y] = [(col + a) * PLOT, (row + b) * PLOT];
        const level = levelAt(x, y);
        for (let i = 0; i < 4; i++) {
          const [gx, gy] = slope(x, y);
          const steep = gx * gx + gy * gy;
          if (steep < 4) break;
          const move = clamp((level + 0.5 - ground(x, y)) / steep, -0.03, 0.03);
          x += gx * move;
          y += gy * move;
        }
        sites.push({ x, y, level, rank, col, row, own, kept: true });
      }
    }
    /** Fields on the same terrace, nearer than a distance. */
    const around = (site: Site, distance: number) => {
      const found: Site[] = [];
      for (let row = Math.max(siteRow0, site.row - 4); row <= Math.min(siteRow1, site.row + 4); row++) {
        for (let col = Math.max(siteCol0, site.col - 4); col <= Math.min(siteCol1, site.col + 4); col++) {
          const other = sites[(row - siteRow0) * siteCols + col - siteCol0];
          if (other !== site && other.level === site.level && Math.hypot(other.x - site.x, other.y - site.y) < distance) found.push(other);
        }
      }
      return found;
    };
    for (const site of sites) site.kept = around(site, 0.155).every((other) => other.rank < site.rank);
    const plots: Plot[][] = [];
    for (const site of sites) {
      const { x, y, level, col, row, own } = site;
      if (!site.kept || Math.abs(x) > halfW + 0.4 || Math.abs(y * FLAT - level * RISE) > halfH + 0.35) continue;
      let outline: Dot[] = [[x - 0.34, y - 0.34], [x + 0.34, y - 0.34], [x + 0.34, y + 0.34], [x - 0.34, y + 0.34]];
      let size = 0.34;
      for (const other of around(site, 0.68)) {
        if (!other.kept) continue;
        const [dx, dy] = [other.x - x, other.y - y];
        outline = cutHalf(outline, x + dx / 2, y + dy / 2, dx, dy);
        size = Math.min(size, Math.hypot(dx, dy) / 2);
      }
      const [wetRoll, ageRoll] = rolls(own, 2);
      const yard = near.some((hill) => Math.hypot(warp(x, y)[0] - hill.x, warp(x, y)[1] - hill.y) < hill.r * 0.27);
      const wet = !yard && wetRoll * 0.6 + (soil(x * 1.3, y * 1.3) * 0.5 + 0.5) * 0.4 < flooded;
      const age = clamp(soil(x * 0.9 + 50, y * 0.9) * 0.62 + 0.5 + (ageRoll - 0.5) * 0.35, 0, 0.999);
      (plots[level] ??= []).push({ x, y, level, outline, wet, yard, age, col, row, size, own });
    }

    // Paths from the hilltops down to the valley
    interface Track {
      points: readonly Dot[];
      levels: readonly number[];
    }
    const tracks: Track[] = near.map((hill) => {
      const start = hill.own() * 1.2 - 0.6;
      let [x, y] = [hill.x + start * 0.1, hill.y + 0.02];
      const points: Dot[] = [];
      const levels: number[] = [];
      for (let i = 0; i < 70; i++) {
        points.push([x, y]);
        levels.push(levelAt(x, y));
        if (levels[i] === 0 && i > 5) break;
        const [gx, gy] = slope(x, y);
        const g = Math.hypot(gx, gy) + 2;
        const swing = Math.sin(i * 0.3 + start * 9) * 0.7;
        const [dx, dy] = [(-gx / g) * 0.6 + swing, (-gy / g) * 0.6 + 0.8];
        const d = Math.hypot(dx, dy) || 1;
        x += (dx / d) * 0.028;
        y += (dy / d) * 0.028;
      }
      return { points, levels };
    });

    // Things that stand on the land
    interface Thing {
      x: number;
      y: number;
      level: number;
      /** What it covers on the screen: left, top, right, bottom. */
      box: readonly [number, number, number, number];
      /** The higher one stays where two would overlap. */
      rank: number;
      /** The water that mirrors it. */
      pool?: Plot;
      draw: (flip: number) => void;
    }
    const crowd: Thing[] = [];
    const TREE = [0.3, 0.95, 0.5] as const;
    const add = (x: number, y: number, size: number, [room, from, to]: readonly [number, number, number], rank: number, draw: () => void, mirror = 1, pool?: Plot) => {
      if (Math.abs(x) > halfW + 0.3) return;
      const level = levelAt(x, y);
      const [sx, sy] = screen(x, y, level);
      if (sy < -halfH - 0.1 || sy > halfH + 0.4 || !seen(x, y, level)) return;
      crowd.push({
        x,
        y,
        level,
        box: [sx - room * size, sy - from * size, sx + room * size, sy - to * size],
        rank,
        pool: pool?.wet && pool.level === level && unit > 120 ? pool : undefined,
        draw: (flip) => {
          ctx.save();
          ctx.translate(sx, sy);
          ctx.scale(size * mirror, size * flip);
          draw();
          ctx.restore();
        },
      });
    };
    const trunk = rich ? lerpColor(hue(28), ink, 0.5) : lerpColor(pool[0], ink, 0.4);
    const [frond, frondLit] = [lerpColor(leaf, ink, night ? 0.35 : 0.42), lerpColor(leaf, night ? sun : ink, night ? 0.12 : 0.18)];
    const coat = lerpColor(ink, rich ? hue(260) : pool[0], night ? 0.45 : 0.25);
    const backdrop = lerpColor(sky, leaf, 0.4);
    const person = (own: Rand, pose: Pose, extra?: (look: Look) => void) => {
      const look = dress(tones, backdrop, own);
      return () => {
        farmer(ctx, look, pose, contrastingColor(backdrop, [straw, pale], 1.15), lerpColor(straw, ink, 0.4));
        extra?.(look);
      };
    };
    const palmOf = (own: Rand) => {
      const [lean, nuts] = rolls(own, 2);
      return () => palm(ctx, trunk, frond, frondLit, lean * 2 - 1, nuts < 0.5 && rich ? hue(28) : undefined);
    };

    const jobs = ['plant', 'heron', 'plough', 'ducks', 'plant', 'palm', 'ride', 'hoe', 'plant', 'palm', 'heron', 'carry'] as const;
    /** Where somebody stands in the water. */
    const rings: { x: number; y: number; level: number; size: number }[] = [];
    const beak = rich ? hue(35) : ink;
    const band = lerpColor(straw, ink, 0.4);
    const sprouts = () => {
      line(ctx, crops[0], 0.035, [[0.35, -0.02], [0.36, -0.18]]);
      line(ctx, crops[1], 0.03, [[0.37, -0.03], [0.44, -0.16]]);
    };
    for (const plot of plots.flat()) {
      if (!plot) continue;
      const { x, y, col, row, own, wet, yard, size, level } = plot;
      const [roll, side, extra, rank] = rolls(own, 4);
      const mirror = side < 0.5 ? -1 : 1;
      if (yard || roll > village * 0.75 || size < 0.08) continue;
      const job = jobs[(((col * 5 + row * 7 + turn) % 12) + 12) % 12];
      const child = forkRand(own);
      const look = dress(tones, backdrop, forkRand(own));
      const ring = (dx = 0, dy = 0, wide = 0.05) => rings.push({ x: x + dx, y: y + dy, level, size: wide });
      if (job === 'palm') {
        add(x + mirror * size * 0.5, y - 0.02, 0.27 + extra * 0.09, TREE, rank, palmOf(child), 1, plot);
      } else if (wet && job === 'plant') {
        ring(mirror * 0.02);
        add(x, y, 0.105, [0.4, 1, 0.1], rank + 1, person(child, BEND, sprouts), mirror, plot);
      } else if (wet && job === 'plough' && size > 0.1) {
        ring(mirror * 0.07, 0, 0.085);
        add(x, y, 0.105, [1.2, 1.1, 0], rank + 1.5, () => {
          line(ctx, trunk, 0.035, [[-0.4, -0.5], [0.2, -0.28], [0.8, -0.5]]);
          line(ctx, trunk, 0.05, [[-0.42, -0.6], [-0.26, 0]]);
          ctx.save();
          ctx.translate(-0.68, 0);
          farmer(ctx, look, HOE, straw, band);
          ctx.translate(1.35, 0.02);
          ctx.scale(1.35, 1.35);
          buffalo(ctx, coat, pale, night ? pale : ink);
          ctx.restore();
        }, mirror, plot);
      } else if (job === 'ride' && size > 0.09) {
        if (wet) ring(0, 0, 0.09);
        add(x, y, 0.15, [0.5, 1.1, 0], rank + 1.5, () => {
          buffalo(ctx, coat, pale, pale);
          ctx.translate(-0.06, -0.6);
          ctx.scale(0.62, 0.62);
          line(ctx, straw, 0.03, [[0.1, -0.44], [0.32, -0.32]]);
          farmer(ctx, look, RIDE, straw, band);
        }, mirror, plot);
      } else if (wet && job === 'heron') {
        ring(0, 0, 0.03);
        add(x, y, 0.1, [0.35, 1, 0], rank + 0.5, () => heron(ctx, pale, ink, beak), mirror, plot);
      } else if (wet && job === 'ducks') {
        add(x, y, 0.04, [2.6, 0.7, 0], rank + 0.5, () => {
          for (const [dx, dy, big] of [[-3.6, 0.1, 0.72], [-2.5, -0.25, 0.72], [-1.4, 0.15, 0.72], [0, 0, 1]]) {
            ctx.save();
            ctx.translate(dx + 1.6, dy);
            ctx.scale(big, big);
            duck(ctx, pale, beak, ink);
            ctx.restore();
          }
        }, mirror, plot);
      } else if (!wet && job !== 'heron') {
        const pose = job === 'carry' || job === 'ducks' ? LEAD : HOE;
        add(x, y, 0.105, [0.4, 1, 0.1], rank + 1, person(child, pose, () => {
          if (pose === HOE) {
            line(ctx, trunk, 0.032, [[0.18, -0.48], [0.36, -0.95]]);
            line(ctx, ink, 0.05, [[0.34, -0.94], [0.48, -0.86]]);
          } else shape(ctx, straw, [[-0.4, -0.5], [-0.26, -0.56], [-0.13, -0.5], [-0.17, -0.32], [-0.36, -0.32]]);
        }), mirror);
      }
    }
    for (const hill of near) {
      const { own } = hill;
      const [first, second] = rolls(own, 2);
      const homes = Math.round(village * (2.4 + first * 2.6));
      for (let i = 0; i < 6; i++) {
        const [dx, dy, size, tint, lean] = rolls(own, 5);
        const [x, y] = [hill.x + (((i * 2) % 6) - 2.4 + (i > 2 ? 1 : 0)) * 0.135 + (dx - 0.5) * 0.05, hill.y + (i > 2 ? 0.13 : -0.12) + dy * 0.05];
        const tree = palmOf(own);
        if ((i * 5 + Math.floor(second * 6)) % 6 < homes) {
          const roof = rich ? lerpColor(hue(38), ink, 0.12 + tint * 0.22) : lerpColor(pool[0], pale, night ? 0.1 : 0.2);
          const light = rich ? lerpColor(hue(48), pale, 0.35) : pale;
          add(x, y, 0.17 + size * 0.05, [0.5, 0.95, 0], 9 + lean, () => hut(ctx, lerpColor(roof, pale, 0.45), roof, lerpColor(trunk, ink, 0.4), light), lean < 0.5 ? -1 : 1);
        } else if (lean < 0.8) add(x, y - 0.02, 0.28 + size * 0.09, TREE, 8 + lean, tree);
      }
    }
    for (const { points, levels } of tracks) {
      for (let i = 10; i < points.length; i += 15) {
        const own = plotAt(Math.round(points[i][0] * 97), Math.round(points[i][1] * 89) + 5000);
        const [roll, side, rank] = rolls(own, 3);
        const load = (look: Look) => {
          line(ctx, trunk, 0.03, [[-0.5, -0.74], [0, -0.82], [0.52, -0.74]]);
          for (const bx of [-0.48, 0.5]) {
            line(ctx, look.ink, 0.012, [[bx, -0.74], [bx, -0.36]]);
            shape(ctx, straw, [[bx - 0.14, -0.38], [bx + 0.14, -0.38], [bx + 0.09, -0.2], [bx - 0.09, -0.2]]);
          }
        };
        const walker = person(own, CARRY, load);
        if (roll < village * 0.8) add(points[i][0], points[i][1], 0.105, [0.6, 1.1, 0], rank + 2, walker, side < 0.5 ? -1 : 1);
      }
    }
    const overlap = ({ box: a }: Thing, { box: b }: Thing) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
    const things: Thing[] = [];
    crowd.sort((a, b) => a.box[0] - b.box[0]);
    const widest = Math.max(0, ...crowd.map(({ box }) => box[2] - box[0]));
    for (const [i, one] of crowd.entries()) {
      let free = true;
      for (let k = i - 1; free && k >= 0 && crowd[k].box[0] > one.box[0] - widest; k--) free = crowd[k].rank <= one.rank || !overlap(one, crowd[k]);
      for (let k = i + 1; free && k < crowd.length && crowd[k].box[0] < one.box[2]; k++) free = crowd[k].rank <= one.rank || !overlap(one, crowd[k]);
      if (free) things.push(one);
    }

    const mirrored = things.filter(({ pool }) => pool);

    // Clouds and the sun or moon, one sky that all wet fields mirror together
    const CLOUD_X = 0.52;
    const CLOUD_Y = 0.24;
    const cloudCell = (col: number, row: number, disk: boolean) => {
      const [a, b, c, d, e] = rolls(cloudAt(col, row), 5);
      const [x, y] = [(col + 0.2 + a * 0.6 + (row & 1 ? 0.5 : 0)) * CLOUD_X, (row + 0.25 + b * 0.5) * CLOUD_Y];
      if (e < 0.1) {
        if (disk) {
          ctx.moveTo(x + 0.065, y);
          ctx.ellipse(x, y, 0.065, 0.05, 0, 0, TAU);
        }
        return;
      }
      if (disk || e > 0.82) return;
      const w = 0.1 + c * 0.1;
      ctx.moveTo(x + w, y);
      ctx.ellipse(x, y, w, 0.016, 0, 0, TAU);
      for (const [dx, r] of unit < 150 ? [[0.02, 0.05]] : [[-0.42, 0.032], [0.02, 0.05], [0.42, 0.03 + d * 0.012]]) {
        ctx.moveTo(x + dx * w + r * 1.3, y + 0.008);
        ctx.ellipse(x + dx * w, y + 0.008, r * 1.3, r * 0.85, 0, 0, TAU);
      }
    };

    const tracePlots = (list: readonly Plot[]) => {
      ctx.beginPath();
      for (const { outline, level } of list) {
        for (const [i, [px, py]] of outline.entries()) {
          if (i === 0) ctx.moveTo(px, py * FLAT - level * RISE);
          else ctx.lineTo(px, py * FLAT - level * RISE);
        }
        ctx.closePath();
      }
    };
    ctx.fillStyle = crops[2];
    ctx.fillRect(-halfW, -halfH, halfW * 2, halfH * 2);
    for (let level = 0; level * parts < Math.max(1, contours.length); level++) {
      const lift = level * RISE;
      const loops = contours[level * parts] ?? [];
      if (level > 0) {
        ctx.fillStyle = withAlpha(ink, night ? 0.4 : 0.24);
        ctx.beginPath();
        ctx.save();
        ctx.translate(0.012, 0.016);
        traceLoops(ctx, loops, lift - RISE);
        ctx.restore();
        ctx.fill();
        // Walls that face the viewer, lit from the left
        for (let band = -1; band < 6; band++) {
          ctx.fillStyle = band < 0 ? wall : band < 3 ? lerpColor(wallLit, wall, band / 2.5) : lerpColor(wall, wallDark, (band - 2.5) / 2.5);
          ctx.beginPath();
          for (const loop of loops) {
            for (let i = 0; i < loop.length; i++) {
              const [[ax, ay], [bx, by]] = [loop[i], loop[(i + 1) % loop.length]];
              const long = Math.hypot(bx - ax, by - ay) || 1;
              const [nx, ny] = [(by - ay) / long, (ax - bx) / long];
              if (ny <= 0 || (band >= 0 && Math.min(5, Math.floor((nx + 1) * 3)) !== band)) continue;
              ctx.moveTo(ax, ay * FLAT - lift);
              ctx.lineTo(bx, by * FLAT - lift);
              ctx.lineTo(bx, by * FLAT - lift + RISE);
              ctx.lineTo(ax, ay * FLAT - lift + RISE);
              ctx.closePath();
            }
          }
          ctx.fill();
        }
        if (RISE * unit > 14) {
          ctx.strokeStyle = withAlpha(ink, 0.22);
          ctx.lineWidth = thin(0.004);
          ctx.beginPath();
          traceLoops(ctx, loops, lift - RISE * 0.55);
          ctx.stroke();
        }
      }
      const cutOut = () => {
        ctx.save();
        if (level === 0) return;
        ctx.beginPath();
        traceLoops(ctx, loops, lift);
        ctx.clip();
      };
      if (level > 0) {
        ctx.fillStyle = crops[2];
        ctx.beginPath();
        traceLoops(ctx, loops, lift);
        ctx.fill();
      }
      cutOut();
      const fields = plots[level] ?? [];
      const dry = fields.filter(({ wet }) => !wet);
      const pools = fields.filter(({ wet }) => wet);
      for (const [i, color] of crops.entries()) {
        const list = dry.filter(({ age, yard }) => !yard && Math.floor(age * crops.length) === i);
        if (list.length === 0) continue;
        tracePlots(list);
        ctx.fillStyle = color;
        ctx.fill();
      }
      if (parts > 1) {
        // Without the cut-out, which these lines never leave and which makes them slow
        ctx.restore();
        ctx.strokeStyle = withAlpha(ink, night ? 0.3 : 0.17);
        ctx.lineWidth = thin(0.007);
        for (let part = 1; part < parts; part++) {
          for (const loop of contours[level * parts + part] ?? []) {
            ctx.beginPath();
            traceLoops(ctx, [loop], lift);
            ctx.stroke();
          }
        }
        cutOut();
      }
      const yards = dry.filter(({ yard }) => yard);
      if (yards.length > 0) {
        tracePlots(yards);
        ctx.fillStyle = grass;
        ctx.fill();
      }
      if (pools.length > 0) {
        for (const [i, color] of skies.entries()) {
          const list = pools.filter(({ age }) => Math.floor(age * 29) % skies.length === i);
          if (list.length === 0) continue;
          tracePlots(list);
          ctx.fillStyle = color;
          ctx.fill();
        }
      }
      if (pools.length > 0 && !tiny) {
        ctx.save();
        tracePlots(pools);
        ctx.clip();
        const cells = new Set<string>();
        for (const { x, y } of pools) {
          const [sx, sy] = screen(x, y, level);
          for (let j = -2; j <= 2; j++) for (let i = -2; i <= 1; i++) cells.add(`${Math.floor(sx / CLOUD_X) + i},${Math.floor(sy / CLOUD_Y) + j}`);
        }
        for (const [disk, color] of [[false, withAlpha(pale, night ? 0.6 : 0.85)], [true, rich ? lerpColor(hue(48), pale, night ? 0.6 : 0.3) : pale]] as const) {
          ctx.fillStyle = color;
          ctx.beginPath();
          for (const cell of cells) {
            const [col, row] = cell.split(',').map(Number);
            cloudCell(col, row, disk);
          }
          ctx.fill();
        }
        ctx.strokeStyle = pale;
        ctx.lineWidth = thin(0.005);
        ctx.beginPath();
        for (const { x, y, level: at, size } of rings) {
          if (at !== level) continue;
          const [sx, sy] = screen(x, y, level);
          for (const r of [0.7, 1.15, 1.65]) {
            ctx.moveTo(sx + size * r, sy);
            ctx.ellipse(sx, sy, size * r, size * r * 0.42, 0, 0, TAU);
          }
        }
        ctx.stroke();
        ctx.restore();
      }
      if (fields.length > 0) {
        tracePlots(fields);
        if (!tiny) {
          ctx.strokeStyle = wall;
          ctx.lineWidth = thin(0.014);
          ctx.stroke();
        }
        ctx.strokeStyle = rim;
        ctx.lineWidth = thin(0.007);
        ctx.stroke();
      }
      ctx.strokeStyle = lerpColor(straw, earth, 0.35);
      ctx.lineWidth = thin(0.026);
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (const { points, levels } of tracks) {
        for (let i = 0; i < points.length - 1; i++) {
          if (levels[i] !== level && levels[i + 1] !== level) continue;
          ctx.moveTo(points[i][0], points[i][1] * FLAT - lift);
          ctx.lineTo(points[i + 1][0], points[i + 1][1] * FLAT - lift);
        }
      }
      ctx.stroke();
      ctx.restore();
      for (const { x, y, box, pool, draw } of mirrored) {
        if (pool?.level !== level) continue;
        // As far as the water reaches; a plain box is much quicker to cut than the terrace
        const [sx, sy] = screen(x, y, level);
        let far = 0;
        while (far < 0.3 && [box[0], sx, box[2]].every((px) => levelAt(px, y + far + 0.015) === level)) far += 0.015;
        ctx.save();
        ctx.beginPath();
        ctx.rect(box[0] - 0.1, sy, box[2] - box[0] + 0.2, far * FLAT);
        ctx.clip();
        tracePlots([pool]);
        ctx.clip();
        ctx.globalAlpha = 0.38;
        draw(-0.85);
        ctx.restore();
      }
      if (level > 0) {
        ctx.strokeStyle = rim;
        ctx.lineWidth = thin(0.014);
        ctx.beginPath();
        traceLoops(ctx, loops, lift);
        ctx.stroke();
        for (const { points, levels } of tracks) {
          for (let i = 0; i < points.length - 1; i++) {
            if (levels[i] !== level || levels[i + 1] !== level - 1) continue;
            const [x, y] = between(points[i], points[i + 1], 0.5);
            for (let s = 0; s < 3; s++) rect(ctx, s % 2 ? lerpColor(straw, earth, 0.6) : lerpColor(straw, earth, 0.2), x - 0.022, y * FLAT - lift + (s * RISE) / 3, 0.044, RISE / 3);
          }
        }
      }
    }

    things.sort((a, b) => a.y - b.y);
    for (const { draw } of things) draw(1);

    // Mist drifts low over the valleys, all of it with one wind
    const MIST = 0.85;
    for (let row = Math.floor(-halfH / MIST) - 1; row <= Math.ceil(halfH / MIST); row++) {
      for (let col = Math.floor(-halfW / MIST) - 2; col <= Math.ceil(halfW / MIST) + 1; col++) {
        const [a, b, c, d, e] = rolls(mistAt(col, row), 5);
        const [x, y] = [(col + a) * MIST, (row + b) * MIST];
        const low = levelAt(x, (y + 0.1) / FLAT);
        if (low > 5 || e > 0.8) continue;
        const long = 0.3 + c * 0.2;
        ctx.fillStyle = withAlpha(lerpColor(pale, sky, night ? 0.35 : 0.1), night ? 0.55 : 0.78);
        ctx.beginPath();
        for (const [dx, dy, share, thick] of [[-0.12, 0, 0.7, 0.015], [0.2, -0.042, 0.42, 0.011], [0.3, 0.04, 0.46, 0.01], [-0.5 + d * 0.3, 0.07, 0.2, 0.007]]) {
          ctx.roundRect(x + (dx - share) * long, y + dy - thick, share * long * 2, thick * 2, thick);
        }
        ctx.fill();
      }
    }

    ctx.restore();
  },
};

/** The same hue at another lightness. */
function relight(color: string, lightness: number): string {
  const { h, s } = rgbToHsl(...hexToRgb(color));
  return rgbToHex(...hslToRgb(h, Math.min(s, 56), lightness));
}
