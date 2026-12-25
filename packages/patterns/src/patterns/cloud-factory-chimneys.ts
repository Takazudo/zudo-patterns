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
  { type: 'slider', key: 'cloudSize', label: 'Cloud Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'output', label: 'Output', min: 0.4, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'workers', label: 'Workers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.7 }),
];

type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const TAU = Math.PI * 2;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const wrap = (value: number, count: number) => ((value % count) + count) % count;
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

/** Outline of an ellipse, or a part of it. */
function hoop(ctx: Ctx, color: string, width: number, x: number, y: number, rx: number, ry = rx, from = 0, to = TAU) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, from, to);
  ctx.stroke();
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
function traceCurve(ctx: Ctx, points: readonly Dot[], join = false) {
  const last = points.length - 1;
  if (join) ctx.lineTo(points[0][0], points[0][1]);
  else ctx.moveTo(points[0][0], points[0][1]);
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

function traceShape(ctx: Ctx, points: readonly Dot[]) {
  traceClosedPath(ctx, points.map(([x, y]) => ({ x, y })));
}

/** Closed smooth shape through all points. */
function shape(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  traceShape(ctx, points);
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

/** Paint only inside the shape that `trace` draws. */
function within(ctx: Ctx, trace: () => void, draw: () => void) {
  ctx.save();
  ctx.beginPath();
  trace();
  ctx.clip();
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

interface Extras {
  asleep?: boolean;
  /** Bobble hat, brimmed hat, headscarf or hood. */
  hat?: 'bobble' | 'brim' | 'cap' | 'wrap';
  hatColor?: string;
  scarf?: string;
}

function drawHead(ctx: Ctx, look: Look, { asleep, hat, hatColor = look.top }: Extras) {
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
  if (style > 0.84 && !hat) disc(ctx, hair, -0.06, -0.125, 0.045);
  const trim = lerpColor(hatColor, ink, 0.28);
  if (hat === 'bobble') {
    ctx.fillStyle = hatColor;
    ctx.beginPath();
    ctx.moveTo(-0.108, -0.035);
    ctx.bezierCurveTo(-0.12, -0.2, 0.09, -0.2, 0.094, -0.045);
    ctx.closePath();
    ctx.fill();
    line(ctx, trim, 0.04, [[-0.1, -0.042], [0.088, -0.05]]);
    disc(ctx, trim, -0.015, -0.178, 0.038);
  } else if (hat === 'brim') {
    disc(ctx, hatColor, 0, -0.06, 0.175, 0.035, -0.04);
    rect(ctx, hatColor, -0.085, -0.165, 0.165, 0.11, [0.06, 0.06, 0, 0]);
    line(ctx, trim, 0.026, [[-0.082, -0.078], [0.078, -0.082]], 'butt');
  } else if (hat === 'cap') {
    ctx.fillStyle = hatColor;
    ctx.beginPath();
    ctx.moveTo(-0.105, -0.03);
    ctx.bezierCurveTo(-0.115, -0.17, 0.088, -0.17, 0.09, -0.05);
    ctx.closePath();
    ctx.fill();
    line(ctx, trim, 0.026, [[0.02, -0.045], [0.15, -0.035]]);
  } else if (hat === 'wrap') {
    shape(ctx, hatColor, [[0.075, -0.07], [0.02, -0.125], [-0.09, -0.1], [-0.125, 0], [-0.13, 0.12], [-0.03, 0.12], [-0.02, 0.06], [-0.035, -0.02], [0.02, -0.055]]);
  }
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

function figure(ctx: Ctx, look: Look, pose: Pose, extras: Extras = {}) {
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
  drawHead(ctx, look, extras);
  ctx.restore();
  if (extras.scarf) {
    line(ctx, extras.scarf, 0.06, [[neck[0] - 0.045, neck[1] - 0.005], [neck[0] + 0.05, neck[1] + 0.005]]);
    line(ctx, extras.scarf, 0.05, [[neck[0] - 0.03, neck[1]], [neck[0] - 0.13, neck[1] + 0.09]]);
  }
  arm(arms[arms.length - 1], top);
}

const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], arms: [[[-0.1, -0.6], [-0.08, -0.46]], [[0.11, -0.6], [0.14, -0.46]]], legs: [[[-0.05, -0.23], [-0.07, 0]], [[0.05, -0.23], [0.06, 0]]] };
const POINT: Pose = { hip: [0, -0.46], neck: [0.02, -0.77], arms: [[[-0.12, -0.62], [-0.06, -0.48]], [[0.17, -0.74], [0.32, -0.82]]], legs: [[[-0.05, -0.23], [-0.09, 0]], [[0.06, -0.23], [0.08, 0]]], nod: -0.1 };
const CHEER: Pose = { hip: [0, -0.46], neck: [0, -0.78], arms: [[[-0.16, -0.84], [-0.2, -1.0]], [[0.17, -0.84], [0.22, -1.0]]], legs: [[[-0.07, -0.23], [-0.11, 0]], [[0.07, -0.23], [0.1, 0]]], nod: -0.12 };
const STOOP: Pose = { hip: [-0.08, -0.48], neck: [0.2, -0.6], arms: [[[0.24, -0.42], [0.36, -0.34]], [[0.3, -0.42], [0.42, -0.3]]], legs: [[[-0.1, -0.25], [-0.12, 0]], [[-0.02, -0.25], [0.04, 0]]], nod: 0.4 };
const CARRY: Pose = { hip: [0, -0.46], neck: [-0.02, -0.78], arms: [[[0.1, -0.58], [0.24, -0.6]], [[0.12, -0.55], [0.27, -0.56]]], legs: [[[-0.05, -0.23], [-0.12, 0]], [[0.06, -0.24], [0.1, 0]]] };
const HOLD: Pose = { hip: [0, -0.46], neck: [0, -0.78], arms: [[[-0.1, -0.6], [-0.05, -0.46]], [[0.13, -0.62], [0.19, -0.8]]], legs: [[[-0.05, -0.23], [-0.08, 0]], [[0.05, -0.23], [0.08, 0]]] };

interface Paint extends Tones {
  sky: string;
  white: string;
  shade: string;
  storm: string;
  stormLit: string;
  drop: string;
  bolt: string;
  brick: string;
  mortar: string;
  brass: string;
  iron: string;
  steel: string;
  wood: string;
  pipe: string;
  cloth: string;
}

// ── Clouds: 1 wide, their base on y = 0 ─────────────────────────────────────

type Cloud = (ctx: Ctx, paint: Paint) => void;

/** Round heaps on a flat base, lit from the upper left. */
function heap(ctx: Ctx, puffs: readonly (readonly [number, number, number])[], lit: string, shade: string, soft: string) {
  const [first, last] = [puffs[0], puffs[puffs.length - 1]];
  const group = (color: string, grow: number, dx: number, dy: number) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const [x, y, r] of puffs) {
      ctx.moveTo(x + dx + r * grow, y + dy);
      ctx.arc(x + dx, y + dy, r * grow, 0, TAU);
    }
    ctx.fill();
  };
  group(shade, 1, 0, 0);
  rect(ctx, shade, first[0], -0.16, last[0] - first[0], 0.16);
  group(soft, 0.92, -0.012, -0.02);
  group(lit, 0.78, -0.03, -0.045);
}

const FAIR = [[-0.36, -0.13, 0.13], [-0.2, -0.25, 0.17], [0.05, -0.31, 0.21], [0.24, -0.2, 0.17], [0.38, -0.115, 0.115]] as const;
const fairCloud: Cloud = (ctx, { white, shade }) => heap(ctx, FAIR, white, shade, lerpColor(white, shade, 0.4));

const towerCloud: Cloud = (ctx, { white, shade }) => heap(ctx, [[-0.33, -0.14, 0.14], [-0.24, -0.33, 0.15], [-0.05, -0.5, 0.19], [0.14, -0.36, 0.18], [0.02, -0.22, 0.2], [0.33, -0.16, 0.16]], white, shade, lerpColor(white, shade, 0.4));

/** Combed into streaks with a hook at the end. */
const streakCloud: Cloud = (ctx, { white, shade }) => {
  for (const [i, [x, y, long]] of ([[-0.34, -0.02, 0.62], [-0.46, -0.11, 0.86], [-0.3, -0.2, 0.74], [-0.42, -0.29, 0.6], [-0.2, -0.37, 0.5]] as const).entries()) {
    const points: Dot[] = [[x, y], [x + long * 0.4, y - 0.035], [x + long * 0.8, y - 0.02], [x + long, y - 0.09], [x + long * 0.93, y - 0.14], [x + long * 0.87, y - 0.1]];
    curve(ctx, shade, 0.05, points.map(([a, b]): Dot => [a + 0.008, b + 0.018]));
    curve(ctx, white, i % 2 ? 0.05 : 0.04, points);
  }
};

/** Rolled flat and stacked. */
const sheetCloud: Cloud = (ctx, { white, shade }) => {
  for (const [x, y, w] of [[-0.44, -0.09, 0.8], [-0.34, -0.2, 0.84], [-0.48, -0.31, 0.72], [-0.2, -0.41, 0.5]]) {
    rect(ctx, shade, x, y + 0.012, w, 0.085, 0.043);
    rect(ctx, white, x, y, w * 0.97, 0.072, 0.036);
  }
};

/** Smooth lenses, like a pile of plates. */
const lensCloud: Cloud = (ctx, { white, shade }) => {
  for (const [y, w] of [[-0.08, 0.46], [-0.17, 0.4], [-0.255, 0.3], [-0.325, 0.18]]) {
    disc(ctx, shade, 0.01, y, w, 0.085 * (0.6 + w));
    disc(ctx, white, -0.015, y - 0.02, w * 0.95, 0.07 * (0.6 + w));
  }
};

/** Small tufts in rows. */
const fleeceCloud: Cloud = (ctx, { white, shade }) => {
  for (const [row, count] of [4, 5, 4, 3].entries()) for (let k = 0; k < count; k++) {
    const [x, y, r] = [(k - (count - 1) / 2) * 0.2 + (row - 1.5) * 0.04, -0.07 - row * 0.125, 0.088 - row * 0.008];
    disc(ctx, shade, x, y, r, r * 0.8);
    disc(ctx, white, x - 0.012, y - 0.016, r * 0.84, r * 0.64);
  }
};

const stormCloud: Cloud = (ctx, { storm, stormLit, bolt, drop }) => {
  for (const [x, s] of [[-0.18, 1], [0.2, 0.8]]) poly(ctx, bolt, ([[0, -0.04], [0.09, -0.04], [0.04, 0.09], [0.11, 0.09], [-0.05, 0.3], [0, 0.14], [-0.07, 0.14]] as Dot[]).map(([a, b]): Dot => [x + a * s, b * s]));
  for (const x of [-0.36, 0.02, 0.36]) line(ctx, drop, 0.022, [[x, 0.05], [x - 0.03, 0.13]]);
  heap(ctx, [[-0.4, -0.13, 0.13], [-0.25, -0.27, 0.16], [-0.04, -0.24, 0.2], [0.15, -0.3, 0.17], [0.3, -0.18, 0.16], [0.42, -0.1, 0.1]], lerpColor(storm, stormLit, 0.35), lerpColor(storm, '#000000', 0.18), storm);
};

const rainCloud: Cloud = (ctx, { white, shade, storm, drop }) => {
  for (const [i, x] of [-0.32, -0.17, -0.02, 0.13, 0.28].entries()) for (const y of [0.05, 0.17]) {
    const [dx, dy] = [x - (y > 0.1 ? 0.07 : 0), y + (i % 2) * 0.05];
    shape(ctx, drop, [[dx + 0.008, dy - 0.04], [dx + 0.022, dy + 0.012], [dx, dy + 0.03], [dx - 0.022, dy + 0.01]]);
  }
  heap(ctx, FAIR, lerpColor(shade, white, 0.3), lerpColor(shade, storm, 0.45), lerpColor(shade, storm, 0.12));
};

/** Wound up like a pastry. */
const curlCloud: Cloud = (ctx, { white, shade }) => {
  const coil = (x: number, y: number, r: number, way: number): Dot[] => Array.from({ length: 24 }, (_, i) => {
    const t = i / 23;
    const a = Math.PI * 0.5 - way * t * TAU * 1.55;
    return [x + Math.cos(a) * r * (1 - t * 0.78) * way * way, y + Math.sin(a) * r * (1 - t * 0.78)];
  });
  for (const [x, y, r, way] of [[-0.24, -0.17, 0.16, -1], [0.09, -0.24, 0.23, 1], [0.35, -0.12, 0.11, 1]]) {
    disc(ctx, shade, x + 0.01, y + 0.012, r * 1.12);
    disc(ctx, white, x, y, r * 1.08);
    curve(ctx, lerpColor(shade, white, 0.1), r * 0.16, coil(x, y, r * 0.82, way));
  }
  rect(ctx, white, -0.34, -0.09, 0.72, 0.09, 0.045);
};

/** A special order. */
const whaleCloud: Cloud = (ctx, { white, shade, iron, storm }) => {
  for (const s of [-1, 1]) disc(ctx, shade, 0.44 + s * 0.05, -0.4 - (s > 0 ? 0.02 : 0), 0.075, 0.035, s * 0.5);
  curve(ctx, shade, 0.075, [[0.24, -0.12], [0.4, -0.2], [0.44, -0.36]]);
  heap(ctx, [[-0.33, -0.14, 0.14], [-0.17, -0.2, 0.19], [0.03, -0.19, 0.18], [0.21, -0.12, 0.12]], white, shade, lerpColor(white, shade, 0.4));
  disc(ctx, iron, -0.33, -0.17, 0.018);
  curve(ctx, lerpColor(shade, storm, 0.3), 0.015, [[-0.45, -0.1], [-0.36, -0.085], [-0.27, -0.11]]);
};

const CLOUDS: readonly Cloud[] = [fairCloud, stormCloud, streakCloud, lensCloud, fleeceCloud, rainCloud, curlCloud, sheetCloud, towerCloud, whaleCloud];

// ── Parts of machines ───────────────────────────────────────────────────────

/** A dial without any numbers. */
function gauge(ctx: Ctx, { iron, brass, white, drop, brick }: Paint, x: number, y: number, r: number, value: number) {
  disc(ctx, brass, x, y, r);
  disc(ctx, white, x, y, r * 0.8);
  hoop(ctx, drop, r * 0.16, x, y, r * 0.56, r * 0.56, 0.85 * Math.PI, 1.6 * Math.PI);
  hoop(ctx, brick, r * 0.16, x, y, r * 0.56, r * 0.56, 1.72 * Math.PI, 2.15 * Math.PI);
  const a = Math.PI * (0.85 + value * 1.3);
  line(ctx, iron, r * 0.15, [[x - Math.cos(a) * r * 0.16, y - Math.sin(a) * r * 0.16], [x + Math.cos(a) * r * 0.62, y + Math.sin(a) * r * 0.62]]);
  disc(ctx, iron, x, y, r * 0.15);
}

function cog(ctx: Ctx, color: string, hub: string, x: number, y: number, r: number, teeth: number, turn: number) {
  const points: Dot[] = [];
  for (let k = 0; k < teeth; k++) for (const [da, far] of [[-0.3, 0.82], [-0.18, 1], [0.18, 1], [0.3, 0.82]]) {
    const a = ((k + da) / teeth) * TAU + turn;
    points.push([x + Math.cos(a) * r * far, y + Math.sin(a) * r * far]);
  }
  poly(ctx, color, points);
  for (let k = 0; k < 4; k++) disc(ctx, hub, x + Math.cos(turn + k * 1.571) * r * 0.46, y + Math.sin(turn + k * 1.571) * r * 0.46, r * 0.17);
  disc(ctx, hub, x, y, r * 0.16);
}

function valve(ctx: Ctx, color: string, iron: string, x: number, y: number, r: number, turn: number) {
  for (let k = 0; k < 3; k++) line(ctx, color, r * 0.18, [[x - Math.cos(turn + k * 1.047) * r, y - Math.sin(turn + k * 1.047) * r], [x + Math.cos(turn + k * 1.047) * r, y + Math.sin(turn + k * 1.047) * r]]);
  hoop(ctx, color, r * 0.3, x, y, r);
  disc(ctx, iron, x, y, r * 0.26);
}

/** A pipe with collars at its bends. */
function pipe(ctx: Ctx, color: string, iron: string, points: readonly Dot[], w: number) {
  line(ctx, lerpColor(color, iron, 0.28), w, points, 'butt');
  line(ctx, color, w * 0.72, points.map(([x, y]): Dot => [x - w * 0.1, y - w * 0.1]), 'butt');
  line(ctx, lerpColor(color, '#ffffff', 0.45), w * 0.13, points.map(([x, y]): Dot => [x - w * 0.22, y - w * 0.22]), 'butt');
  for (const [i, [x, y]] of points.entries()) {
    const [a, b] = i === 0 ? [points[0], points[1]] : [points[i - 1], points[i]];
    const flat = Math.abs(b[0] - a[0]) > Math.abs(b[1] - a[1]);
    if (i === 0 || i === points.length - 1) rect(ctx, lerpColor(color, iron, 0.45), x - (flat ? w * 0.18 : w * 0.7), y - (flat ? w * 0.7 : w * 0.18), flat ? w * 0.36 : w * 1.4, flat ? w * 1.4 : w * 0.36, w * 0.08);
  }
}

function crate(ctx: Ctx, { wood, iron, white }: Paint, x: number, y: number, w: number, h: number) {
  rect(ctx, lerpColor(wood, iron, 0.45), x - w / 2, y - h, w, h);
  for (let k = 0; k < 3; k++) rect(ctx, wood, x - w / 2, y - h + k * (h / 3) + h * 0.03, w, h / 3 - h * 0.05);
  line(ctx, lerpColor(wood, white, 0.3), w * 0.07, [[x - w * 0.43, y - h * 0.05], [x + w * 0.43, y - h * 0.95]], 'butt');
  for (const s of [-1, 1]) rect(ctx, lerpColor(wood, white, 0.16), x + s * w * 0.46 - w * 0.04, y - h, w * 0.08, h);
}

/** Bricks in rows, with a few lighter ones. */
function bricks(ctx: Ctx, { brick, mortar, white }: Paint, x: number, y: number, w: number, h: number) {
  rect(ctx, brick, x, y, w, h);
  const row = 0.045;
  for (let j = 1; j * row < h - 0.005; j++) line(ctx, mortar, 0.006, [[x, y + j * row], [x + w, y + j * row]], 'butt');
  for (let j = 0; j * row < h - 0.01; j++) for (let k = 0; k * 0.12 < w; k++) {
    const at = x + (k + (j % 2) * 0.5) * 0.12;
    if (at > x + 0.01 && at < x + w - 0.01) line(ctx, mortar, 0.006, [[at, y + j * row], [at, y + Math.min(h, (j + 1) * row)]], 'butt');
    if ((j * 5 + k * 3) % 7 === 0 && at + 0.12 < x + w && (j + 1) * row <= h) rect(ctx, lerpColor(brick, white, 0.18), at + 0.004, y + j * row + 0.004, 0.112, row - 0.008);
  }
}

// ── Stations along the line. 1 is the width of a station, the floor is y = 0. ─

interface Shift {
  paint: Paint;
  rolls: number[];
  /** Draws cloud `n` of this station, `w` wide with its base in the middle at (x, y). */
  cloud: (kind: Cloud, x: number, y: number, w: number) => void;
  /** Somebody at work; `n` decides whether this one has come today. */
  worker: (n: number, x: number, y: number, h: number, pose: Pose, mirror?: number) => boolean;
  busy: (n: number) => boolean;
}

type Station = (ctx: Ctx, shift: Shift) => void;

/** Brick hall with chimneys that puff. */
const boilerHouse: Station = (ctx, { paint, rolls: r, cloud, worker, busy }) => {
  const { iron, brass, pipe: tube, white, bolt, cloth, mortar } = paint;
  const kind = pick([fairCloud, towerCloud, fleeceCloud, curlCloud], r[0]);
  for (const [k, [x, h, w]] of ([[-0.2, 0.74, 0.085], [0.1, 0.62, 0.075]] as const).entries()) {
    bricks(ctx, paint, x - w * 0.8, -h, w * 1.6, h);
    rect(ctx, mortar, x - w * 1.05, -h - 0.03, w * 2.1, 0.045, 0.01);
    rect(ctx, white, x - w * 0.8, -h + 0.07, w * 1.6, 0.045);
    if (busy(k)) {
      for (const [q, s] of [0.09, 0.13, 0.18].entries()) cloud(fairCloud, x + 0.02 + q * q * 0.035, -h - 0.01 - q * 0.055, s);
      cloud(k ? pick([rainCloud, streakCloud, lensCloud], r[1]) : kind, x + (k ? 0.3 : 0.05), -h - 0.17 + (k ? 0.03 : 0), 0.42);
    }
  }
  bricks(ctx, paint, -0.44, -0.4, 0.72, 0.4);
  poly(ctx, cloth, [[-0.48, -0.39], [-0.48, -0.44], [-0.3, -0.54], [-0.3, -0.44], [-0.1, -0.54], [-0.1, -0.44], [0.1, -0.54], [0.1, -0.44], [0.32, -0.44], [0.32, -0.39]]);
  for (const x of [-0.34, -0.14]) {
    disc(ctx, mortar, x, -0.27, 0.075);
    disc(ctx, bolt, x, -0.27, 0.055);
    line(ctx, mortar, 0.012, [[x - 0.055, -0.27], [x + 0.055, -0.27]]);
    line(ctx, mortar, 0.012, [[x, -0.325], [x, -0.215]]);
  }
  gauge(ctx, paint, 0.1, -0.27, 0.075, r[2]);
  rect(ctx, iron, -0.36, -0.15, 0.2, 0.15, [0.08, 0.08, 0, 0]);
  disc(ctx, bolt, -0.26, -0.045, 0.055, 0.045);
  disc(ctx, paint.brick, -0.26, -0.035, 0.03, 0.03);
  pipe(ctx, tube, iron, [[0.27, -0.1], [0.4, -0.1], [0.4, -0.3]], 0.065);
  valve(ctx, brass, iron, 0.4, -0.2, 0.05, r[3] * 3);
  worker(0, 0.02, 0, 0.33, { ...STAND, arms: [[[-0.1, -0.6], [-0.06, -0.46]], [[0.18, -0.68], [0.32, -0.66]]] });
};

/** Two people with a very large comb. */
const combing: Station = (ctx, { paint, rolls: r, cloud, worker }) => {
  const { wood, iron, brass } = paint;
  for (const x of [-0.32, 0.32]) line(ctx, wood, 0.035, [[x, -0.02], [x * 0.86, -0.22]]);
  rect(ctx, lerpColor(wood, iron, 0.2), -0.42, -0.25, 0.84, 0.045, 0.01);
  cloud(streakCloud, -0.02, -0.25, 0.86);
  cloud(fairCloud, -0.27, -0.27, 0.34);
  if (worker(0, 0.36, -0.0, 0.36, { ...STOOP, arms: [[[0.2, -0.7], [0.3, -0.78]], [[0.24, -0.74], [0.36, -0.82]]], neck: [0.12, -0.74], hip: [-0.05, -0.47], nod: 0.1 }, -1)) place(ctx, 0.12, -0.35, 1, () => {
    line(ctx, brass, 0.03, [[-0.13, -0.02], [0.13, 0.03]]);
    for (let k = 0; k < 8; k++) line(ctx, brass, 0.012, [[-0.12 + k * 0.034, -0.015 + k * 0.006], [-0.14 + k * 0.034, 0.075 + k * 0.006]]);
    line(ctx, wood, 0.03, [[0.1, 0.02], [0.17, 0.05]]);
  });
  if (worker(1, -0.44, 0, 0.34, HOLD)) place(ctx, -0.36, -0.29, 1, () => {
    rect(ctx, wood, -0.02, -0.02, 0.13, 0.04, 0.02);
    for (let k = 0; k < 5; k++) line(ctx, iron, 0.01, [[0.02 + k * 0.02, 0.015], [0.02 + k * 0.02, 0.06]]);
  }, r[0] * 0.6);
};

/** Puffy in, flat out. */
const press: Station = (ctx, { paint, rolls: r, cloud, worker, busy }) => {
  const { iron, steel, brass, brick, white } = paint;
  for (const x of [-0.27, 0.27]) rect(ctx, steel, x - 0.035, -0.78, 0.07, 0.78);
  rect(ctx, steel, -0.36, -0.84, 0.72, 0.1, 0.02);
  for (const x of [-0.27, 0, 0.27]) disc(ctx, brass, x, -0.79, 0.02);
  rect(ctx, brass, -0.035, -0.92, 0.07, 0.48);
  for (let k = 0; k < 7; k++) line(ctx, iron, 0.012, [[-0.035, -0.72 + k * 0.04], [0.035, -0.74 + k * 0.04]], 'butt');
  line(ctx, brick, 0.04, [[-0.2, -0.93], [0.2, -0.93]]);
  for (const x of [-0.2, 0.2]) disc(ctx, brick, x, -0.93, 0.04);
  rect(ctx, iron, -0.3, -0.05, 0.6, 0.05);
  cloud(sheetCloud, 0, -0.05, 0.62);
  if (busy(0)) for (const s of [-1, 1]) cloud(fairCloud, s * 0.33, -0.25, 0.17);
  rect(ctx, brick, -0.24, -0.45, 0.48, 0.09, 0.015);
  for (let k = 0; k < 6; k++) line(ctx, white, 0.03, [[-0.21 + k * 0.08, -0.37], [-0.17 + k * 0.08, -0.44]], 'butt');
  gauge(ctx, paint, 0.27, -0.55, 0.06, r[0]);
  worker(0, -0.41, 0, 0.35, { ...CHEER, arms: [[[0.12, -0.86], [0.24, -0.98]], [[0.14, -0.82], [0.28, -0.92]]] });
  line(ctx, iron, 0.02, [[-0.31, -0.33], [-0.27, -0.42]]);
};

/** A funnel that knows what is what: sun, rain or snow. */
const sorter: Station = (ctx, { paint, rolls: r, cloud, worker, busy }) => {
  const { iron, brass, tube, drop, bolt, white, cloth } = { ...paint, tube: paint.pipe };
  if (busy(0)) for (const [kind, x, y, w] of [[fairCloud, -0.17, -0.76, 0.26], [rainCloud, 0.12, -0.8, 0.26], [lensCloud, -0.02, -0.92, 0.24]] as const) cloud(kind, x, y, w);
  for (const [i, x] of [-0.3, 0, 0.3].entries()) {
    pipe(ctx, tube, iron, [[x * 0.4, -0.48], [x, -0.36], [x, -0.24]], 0.07);
    crate(ctx, paint, x, 0, 0.24, 0.17);
    cloud([fairCloud, rainCloud, fleeceCloud][i], x, -0.15, 0.22);
    disc(ctx, white, x, -0.085, 0.05);
    if (i === 0) {
      disc(ctx, bolt, x, -0.085, 0.022);
      for (let k = 0; k < 8; k++) line(ctx, bolt, 0.008, [[x + Math.cos(k * 0.785) * 0.03, -0.085 + Math.sin(k * 0.785) * 0.03], [x + Math.cos(k * 0.785) * 0.042, -0.085 + Math.sin(k * 0.785) * 0.042]]);
    } else if (i === 1) shape(ctx, drop, [[x, -0.122], [x + 0.024, -0.078], [x, -0.055], [x - 0.024, -0.078]]);
    else for (const t of [0, 1.05, 2.1]) line(ctx, drop, 0.01, [[x - Math.cos(t) * 0.036, -0.085 - Math.sin(t) * 0.036], [x + Math.cos(t) * 0.036, -0.085 + Math.sin(t) * 0.036]]);
  }
  poly(ctx, lerpColor(cloth, iron, 0.2), [[-0.34, -0.74], [0.34, -0.74], [0.14, -0.46], [-0.14, -0.46]]);
  poly(ctx, cloth, [[-0.34, -0.74], [0.2, -0.74], [0.06, -0.46], [-0.14, -0.46]]);
  rect(ctx, brass, -0.38, -0.78, 0.76, 0.06, 0.02);
  gauge(ctx, paint, 0, -0.61, 0.075, r[0]);
  worker(0, 0.15, 0, 0.32, POINT);
  worker(1, -0.15, 0, 0.32, HOLD, -1);
};

/** Clouds are light, so they are tied to weights. */
const tying: Station = (ctx, { paint, rolls: r, cloud, worker, busy }) => {
  const { iron, brass, wood, brick } = paint;
  const spots = [[-0.3, -0.62, 0.36, fairCloud], [0.05, -0.8, 0.34, pick([curlCloud, whaleCloud], r[0])], [0.34, -0.58, 0.32, pick([fleeceCloud, lensCloud, towerCloud], r[1])]] as const;
  for (const [i, [x, y, w, kind]] of spots.entries()) {
    if (i > 0 && !busy(i)) continue;
    const foot = x * 0.92 + 0.02;
    for (const dx of [-0.08, 0.08]) curve(ctx, wood, 0.013, [[x + dx, y - 0.03], [x + dx * 0.4, y + 0.16], [foot, -0.13]]);
    cloud(kind, x, y, w);
    curve(ctx, wood, 0.013, [[x - 0.09, y + 0.0], [x - 0.085, y - w * 0.2], [x - 0.075, y - w * 0.36]]);
    curve(ctx, wood, 0.013, [[x + 0.08, y + 0.0], [x + 0.085, y - w * 0.2], [x + 0.075, y - w * 0.36]]);
    poly(ctx, i % 2 ? brick : iron, [[foot - 0.055, -0.1], [foot + 0.055, -0.1], [foot + 0.075, 0], [foot - 0.075, 0]]);
    hoop(ctx, brass, 0.016, foot, -0.12, 0.024);
  }
  if (worker(0, -0.12, 0, 0.35, { ...CHEER, arms: [[[-0.12, -0.9], [-0.22, -1.04]], [[-0.04, -0.94], [-0.14, -1.08]]] })) line(ctx, wood, 0.013, [[-0.19, -0.37], [-0.2, -0.62]]);
  worker(1, 0.19, 0, 0.33, { ...STOOP, arms: [[[0.24, -0.4], [0.34, -0.26]], [[0.28, -0.38], [0.38, -0.24]]] });
};

/** Thunder is tested behind bars, in rubber boots. */
const stormCage: Station = (ctx, { paint, rolls: r, cloud, worker }) => {
  const { iron, steel, brass, bolt, white, cloth } = paint;
  rect(ctx, lerpColor(iron, steel, 0.2), -0.42, -0.06, 0.66, 0.06);
  cloud(stormCloud, -0.09, -0.36, 0.5);
  for (let k = 0; k <= 6; k++) line(ctx, steel, 0.014, [[-0.4 + k * 0.103, -0.06], [-0.4 + k * 0.103, -0.68]], 'butt');
  rect(ctx, brass, -0.43, -0.72, 0.68, 0.05, 0.02);
  hoop(ctx, brass, 0.022, -0.09, -0.75, 0.045);
  line(ctx, steel, 0.02, [[-0.41, -0.36], [0.23, -0.36]], 'butt');
  // A coil that jumps with joy
  line(ctx, iron, 0.05, [[0.36, 0], [0.36, -0.42]], 'butt');
  for (let k = 0; k < 7; k++) line(ctx, brass, 0.022, [[0.31, -0.1 - k * 0.042], [0.41, -0.115 - k * 0.042]]);
  disc(ctx, brass, 0.36, -0.46, 0.065);
  for (const a of [-2.5, -1.4, -0.5]) line(ctx, bolt, 0.014, [[0.36 + Math.cos(a) * 0.08, -0.46 + Math.sin(a) * 0.08], [0.36 + Math.cos(a + 0.25) * 0.12, -0.46 + Math.sin(a + 0.25) * 0.12], [0.36 + Math.cos(a) * 0.17, -0.46 + Math.sin(a) * 0.17]]);
  gauge(ctx, paint, -0.32, -0.55, 0.055, 0.6 + r[0] * 0.4);
  if (worker(0, 0.13, 0, 0.33, { ...HOLD, arms: [[[0.1, -0.62], [0.16, -0.84]], [[0.13, -0.62], [0.18, -0.86]]] })) {
    line(ctx, iron, 0.012, [[0.19, -0.25], [0.19, -0.44]]);
    for (let k = 0; k < 4; k++) {
      ctx.fillStyle = k % 2 ? white : cloth;
      ctx.beginPath();
      ctx.moveTo(0.19, -0.52);
      ctx.quadraticCurveTo(0.19 + mix(-0.17, 0.17, k / 4), -0.51, 0.19 + mix(-0.15, 0.15, k / 4), -0.42);
      ctx.lineTo(0.19 + mix(-0.15, 0.15, (k + 1) / 4), -0.42);
      ctx.quadraticCurveTo(0.19 + mix(-0.17, 0.17, (k + 1) / 4), -0.51, 0.19, -0.52);
      ctx.fill();
    }
  }
};

/** Fleece shoots from the wall into a net. */
const netCatch: Station = (ctx, { paint, rolls: r, cloud, worker, busy }) => {
  const { iron, brass, wood, pipe: tube, white } = paint;
  pipe(ctx, tube, iron, [[-0.46, 0], [-0.46, -0.7], [-0.3, -0.7]], 0.13);
  poly(ctx, brass, [[-0.31, -0.78], [-0.2, -0.84], [-0.2, -0.56], [-0.31, -0.62]]);
  valve(ctx, paint.brick, iron, -0.46, -0.32, 0.07, r[0] * 3);
  gauge(ctx, paint, -0.46, -0.52, 0.05, r[1]);
  for (const [i, [x, y, s]] of ([[-0.08, -0.62, 0.16], [0.06, -0.72, 0.13], [0.12, -0.54, 0.15]] as const).entries()) if (busy(i)) cloud(fairCloud, x, y, s);
  const bag: Dot[] = [[0.03, -0.44], [0.1, -0.2], [0.24, -0.13], [0.38, -0.2], [0.45, -0.44]];
  for (const [kind, x, y, w] of [[fairCloud, 0.24, -0.16, 0.24], [fleeceCloud, 0.15, -0.26, 0.2], [curlCloud, 0.32, -0.27, 0.22], [fairCloud, 0.24, -0.36, 0.32]] as const) cloud(kind, x, y, w);
  for (let k = 0; k < 6; k++) {
    curve(ctx, wood, 0.011, bag.map(([x, y]): Dot => [mix(x, 0.24, k * 0.19), mix(y, y < -0.4 ? -0.42 : y, 0.5)]));
    curve(ctx, wood, 0.011, [[0.05 + k * 0.015, -0.4 + k * 0.045], [0.24, -0.34 + k * 0.042], [0.43 - k * 0.015, -0.4 + k * 0.045]]);
  }
  line(ctx, lerpColor(wood, white, 0.3), 0.03, [[0.0, -0.45], [0.48, -0.45]]);
  for (const x of [0.0, 0.48]) line(ctx, iron, 0.022, [[x, 0], [x, -0.46]]);
  worker(0, -0.13, 0, 0.35, { ...CHEER, arms: [[[0.14, -0.88], [0.24, -1.06]], [[0.18, -0.84], [0.33, -1.0]]] });
};

/** Wool comes from somewhere. */
const spinning: Station = (ctx, { paint, rolls: r, cloud, worker, busy }) => {
  const { iron, wood, white, shade, brick } = paint;
  const [wx, wy] = [0.02, -0.3];
  hoop(ctx, wood, 0.04, wx, wy, 0.2);
  for (let k = 0; k < 8; k++) line(ctx, wood, 0.016, [[wx, wy], [wx + Math.cos(k * 0.785 + r[0]) * 0.2, wy + Math.sin(k * 0.785 + r[0]) * 0.2]]);
  disc(ctx, brick, wx, wy, 0.045);
  for (const s of [-1, 1]) line(ctx, iron, 0.035, [[wx, wy], [wx + s * 0.14, 0]]);
  if (busy(0)) cloud(curlCloud, -0.3, -0.52, 0.34);
  curve(ctx, white, 0.022, [[-0.24, -0.5], [-0.12, -0.44], [wx - 0.12, wy - 0.16]]);
  curve(ctx, white, 0.022, [[wx + 0.2, wy], [0.3, -0.42], [0.36, -0.3]]);
  // The supplier waits for her turn
  for (const x of [0.28, 0.33, 0.43, 0.48]) line(ctx, iron, 0.02, [[x, 0], [x, -0.1]]);
  heap(ctx, [[0.28, -0.15, 0.06], [0.33, -0.21, 0.07], [0.42, -0.22, 0.07], [0.48, -0.15, 0.065], [0.38, -0.14, 0.08]].map(([x, y, q]) => [x, y, q] as const), white, shade, lerpColor(white, shade, 0.4));
  disc(ctx, iron, 0.26, -0.24, 0.045, 0.036, 0.5);
  line(ctx, iron, 0.02, [[0.29, -0.27], [0.33, -0.285]]);
  disc(ctx, white, 0.25, -0.25, 0.009);
  worker(0, -0.26, 0, 0.34, { ...STAND, arms: [[[-0.02, -0.92], [0.0, -1.1]], [[0.16, -0.7], [0.36, -0.86]]] });
  cloud(fleeceCloud, -0.44, 0, 0.18);
};

/** A pail of evening red for the last order of the day. */
const painting: Station = (ctx, { paint, rolls: r, cloud, worker }) => {
  const { iron, wood, brass, brick, bolt } = paint;
  for (const x of [-0.18, 0.4]) {
    line(ctx, wood, 0.026, [[x - 0.06, 0], [x, -0.42]]);
    line(ctx, wood, 0.026, [[x + 0.06, 0], [x, -0.42]]);
  }
  rect(ctx, wood, -0.28, -0.44, 0.78, 0.035);
  cloud(r[0] < 0.5 ? fairCloud : towerCloud, 0.16, -0.44, 0.62);
  within(ctx, () => {
    ctx.rect(-0.2, -1, 0.34, 0.57);
  }, () => place(ctx, 0, 0, 1, () => cloud(r[0] < 0.5 ? fairCloud : towerCloud, 0.16, -0.44, 0.62)));
  curve(ctx, brick, 0.045, [[-0.08, -0.53], [0.06, -0.56], [0.2, -0.51], [0.38, -0.55]]);
  curve(ctx, bolt, 0.045, [[-0.06, -0.605], [0.06, -0.635], [0.18, -0.59], [0.32, -0.625]]);
  curve(ctx, paint.cloth, 0.045, [[-0.02, -0.68], [0.08, -0.705], [0.17, -0.67], [0.25, -0.69]]);
  if (worker(0, -0.36, 0, 0.36, { ...POINT, arms: [[[-0.12, -0.62], [-0.06, -0.46]], [[0.2, -0.92], [0.42, -1.2]]] })) {
    line(ctx, wood, 0.018, [[-0.22, -0.42], [-0.1, -0.53]]);
    rect(ctx, brick, -0.12, -0.6, 0.12, 0.05, 0.02);
  }
  poly(ctx, brass, [[0.05, -0.14], [0.21, -0.14], [0.19, 0], [0.07, 0]]);
  disc(ctx, brick, 0.13, -0.14, 0.08, 0.022);
  hoop(ctx, iron, 0.01, 0.13, -0.14, 0.08, 0.09, Math.PI, TAU);
  worker(1, 0.32, 0, 0.32, CARRY, -1);
};

/** Ready to go. */
const packing: Station = (ctx, { paint, rolls: r, cloud, worker, busy }) => {
  const { iron, brick, brass, wood } = paint;
  for (const [i, [x, y, w]] of ([[-0.28, 0, 0.3], [0.05, 0, 0.3], [-0.12, -0.24, 0.3]] as const).entries()) {
    if (i === 2 && !busy(0)) continue;
    cloud(CLOUDS[Math.floor(r[i] * 7) % 7 === 1 ? 0 : [0, 3, 4, 6, 7, 8, 0][Math.floor(r[i] * 7) % 7]], x, y - 0.18, 0.28);
    crate(ctx, paint, x, y, w, 0.22);
  }
  // A crane with a hook
  rect(ctx, brick, 0.36, -0.86, 0.05, 0.86);
  for (let k = 0; k < 7; k++) line(ctx, iron, 0.01, [[0.36, -0.08 - k * 0.11], [0.41, -0.14 - k * 0.11]], 'butt');
  line(ctx, brick, 0.045, [[0.46, -0.84], [-0.2, -0.84]], 'butt');
  line(ctx, brick, 0.016, [[0.385, -0.98], [-0.16, -0.85]]);
  line(ctx, brick, 0.016, [[0.385, -0.98], [0.46, -0.85]]);
  rect(ctx, iron, 0.4, -0.84, 0.1, 0.12);
  line(ctx, iron, 0.012, [[-0.12, -0.83], [-0.12, -0.68]]);
  cloud(pick([whaleCloud, fairCloud, lensCloud], r[3]), -0.12, -0.52, 0.32);
  for (const s of [-1, 1]) line(ctx, wood, 0.012, [[-0.12, -0.7], [-0.12 + s * 0.1, -0.55]]);
  hoop(ctx, brass, 0.018, -0.12, -0.69, 0.02);
  worker(0, 0.27, 0, 0.34, { ...POINT, arms: [[[-0.12, -0.62], [-0.18, -0.48]], [[0.12, -0.92], [0.22, -1.06]]] }, -1);
};

/** Every rain cloud has to pass the flower test. */
const rainTest: Station = (ctx, { paint, rolls: r, cloud, worker }) => {
  const { iron, brass, wood, brick, bolt, steel, pipe: tube, cloth } = paint;
  pipe(ctx, tube, iron, [[0.4, 0], [0.4, -0.86], [0.12, -0.86], [0.12, -0.74]], 0.08);
  cloud(rainCloud, 0.08, -0.5, 0.52);
  valve(ctx, brick, iron, 0.4, -0.42, 0.06, r[0] * 3);
  for (const [i, x] of [-0.12, 0.06, 0.24].entries()) {
    const h = 0.12 + ((r[1] + i * 0.37) % 1) * 0.1;
    curve(ctx, lerpColor(tube, iron, 0.4), 0.02, [[x, -0.1], [x + 0.01, -0.1 - h * 0.5], [x, -0.1 - h]]);
    for (let k = 0; k < 6; k++) disc(ctx, [brick, bolt, cloth][i], x + Math.cos(k * 1.047) * 0.036, -0.1 - h + Math.sin(k * 1.047) * 0.036, 0.024);
    disc(ctx, brass, x, -0.1 - h, 0.02);
  }
  rect(ctx, steel, -0.26, -0.13, 0.62, 0.11, [0.02, 0.02, 0.06, 0.06]);
  rect(ctx, lerpColor(steel, iron, 0.3), -0.29, -0.15, 0.68, 0.035, 0.015);
  for (const x of [-0.16, 0.26]) disc(ctx, iron, x, -0.012, 0.025, 0.018);
  if (worker(0, -0.38, 0, 0.35, HOLD)) {
    rect(ctx, wood, -0.36, -0.35, 0.09, 0.12, 0.01);
    for (const y of [-0.32, -0.29, -0.26]) line(ctx, paint.white, 0.01, [[-0.345, y], [-0.285, y]]);
  }
};

const STATIONS: readonly Station[] = [boilerHouse, boilerHouse, boilerHouse, press, stormCage, combing, sorter, netCatch, tying, spinning, packing, painting, rainTest];

function stork(ctx: Ctx, { white, iron, brick, wood }: Paint, load: () => void) {
  for (const y of [-0.02, 0.03]) line(ctx, brick, 0.022, [[-0.2, y], [-0.55, y + 0.05]]);
  poly(ctx, iron, [[-0.18, -0.06], [-0.38, -0.1], [-0.36, 0.02], [-0.16, 0.05]]);
  shape(ctx, white, [[-0.24, -0.02], [-0.06, -0.1], [0.16, -0.08], [0.26, 0], [0.1, 0.09], [-0.12, 0.07]]);
  curve(ctx, white, 0.065, [[0.18, -0.02], [0.32, -0.04], [0.42, -0.12]]);
  disc(ctx, white, 0.45, -0.13, 0.058, 0.05);
  poly(ctx, brick, [[0.48, -0.16], [0.76, -0.06], [0.47, -0.1]]);
  disc(ctx, iron, 0.465, -0.14, 0.012);
  shape(ctx, white, [[0.1, -0.05], [0.06, -0.34], [-0.1, -0.56], [-0.22, -0.52], [-0.18, -0.26], [-0.12, -0.05]]);
  for (const [x, y] of [[-0.1, -0.57], [-0.18, -0.55], [-0.24, -0.48], [-0.24, -0.38]]) line(ctx, iron, 0.055, [[x + 0.05, y + 0.12], [x, y]]);
  curve(ctx, wood, 0.012, [[0.72, -0.07], [0.68, 0.02], [0.66, 0.1]]);
  place(ctx, 0.66, 0.1, 1, load);
}

function balloon(ctx: Ctx, { wood, iron }: Paint, colors: readonly string[], load: () => void) {
  for (const [i, [w0, w1]] of ([[1, 0.62], [0.62, 0.22], [0.22, -0.22], [-0.22, -0.62], [-0.62, -1]] as const).entries()) {
    ctx.fillStyle = colors[i % 2];
    ctx.beginPath();
    ctx.moveTo(0, -1.0);
    ctx.bezierCurveTo(w0 * 0.42, -1.0, w0 * 0.48, -0.55, w0 * 0.1, -0.24);
    ctx.lineTo(w1 * 0.1, -0.24);
    ctx.bezierCurveTo(w1 * 0.48, -0.55, w1 * 0.42, -1.0, 0, -1.0);
    ctx.fill();
  }
  curve(ctx, colors[2], 0.03, [[-0.33, -0.62], [0, -0.56], [0.33, -0.62]], 'butt');
  for (const s of [-1, 1]) line(ctx, iron, 0.012, [[s * 0.09, -0.24], [s * 0.1, -0.1]]);
  load();
  rect(ctx, wood, -0.12, -0.12, 0.24, 0.15, [0.01, 0.01, 0.04, 0.04]);
  for (const y of [-0.08, -0.03]) line(ctx, lerpColor(wood, iron, 0.4), 0.012, [[-0.12, y], [0.12, y]], 'butt');
}

// scheme-mode: semantic — sky, clouds and machines are mixed from the palette
export const cloudFactoryChimneys: PatternGenerator = {
  name: 'cloud-factory-chimneys',
  displayName: 'Cloud Factory Chimneys',
  description:
    'A factory where chimneys puff fleecy, streaky and thundery clouds, which workers comb, press, sort and tie. Pipes, belts, cogs and dials keep the line running, while storks and balloons carry the finished clouds away.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;
    const cloudSize = getParam(options, paramDefs, 'cloudSize');
    const output = getParam(options, paramDefs, 'output');
    const workers = getParam(options, paramDefs, 'workers');
    const granularity = getParam(options, paramDefs, 'granularity');
    const plan = forkRand(rand);
    const stationAt = forkPlaces(rand);
    const skyAt = forkPlaces(rand);
    const deckAt = forkPlaces(rand);

    const short = Math.min(width, height);
    const unit = short / Math.min(granularity, short / 72);
    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue, brights } = tones;
    const one = pool[0];
    const tint = (share: number) => lerpColor(bg, one, share);
    const sky = rich ? lerpColor(relight(hue(188), night ? 21 : 70, night ? 42 : 46), hue(night ? 270 : 200), 0.12) : night ? tint(0.05) : lerpColor(one, bg, 0.5);
    const white = rich ? lerpColor(pale, '#ffffff', 0.3) : night ? lerpColor(one, pale, 0.5) : lerpColor(bg, pale, 0.6);
    const iron = rich ? lerpColor(ink, hue(230), 0.14) : night ? lerpColor(bg, ink, 0.4) : lerpColor(one, ink, 0.35);
    const brick = rich ? relight(hue(8), night ? 48 : 46, 68) : night ? tint(0.42) : lerpColor(one, bg, 0.14);
    const paint: Paint = {
      ...tones,
      sky,
      white,
      shade: lerpColor(white, rich ? relight(hue(210), night ? 46 : 52, 45) : night ? bg : one, night ? 0.4 : 0.34),
      storm: rich ? lerpColor(relight(hue(255), night ? 46 : 36, 34), ink, 0.1) : night ? tint(0.4) : lerpColor(one, ink, 0.05),
      stormLit: rich ? pale : night ? one : bg,
      drop: rich ? relight(hue(205), night ? 58 : 44, 72) : night ? tint(0.75) : one,
      bolt: rich ? hue(46) : night ? pale : lerpColor(bg, one, 0.08),
      brick,
      mortar: lerpColor(brick, rich || night ? iron : ink, 0.3),
      brass: rich ? relight(hue(40), night ? 56 : 54, 72) : night ? tint(0.74) : lerpColor(one, bg, 0.62),
      iron,
      steel: rich ? lerpColor(lerpColor(pale, ink, 0.42), hue(210), 0.2) : night ? tint(0.32) : lerpColor(one, bg, 0.3),
      wood: rich ? relight(hue(26), night ? 38 : 40, 48) : night ? tint(0.5) : lerpColor(one, bg, 0.24),
      pipe: rich ? relight(hue(165), night ? 40 : 40, 45) : night ? tint(0.6) : lerpColor(one, bg, 0.36),
      cloth: rich ? relight(hue(285), night ? 52 : 40, 42) : night ? tint(0.55) : lerpColor(one, ink, 0.1),
    };
    const { steel, brass, pipe: tube } = paint;
    const faint = lerpColor(sky, white, night ? 0.09 : 0.32);

    // Rows of floors, one above the other
    const pitch = 0.56 * unit;
    const wide = 0.45 * unit;
    const oy = height / 2 + (0.17 + (plan() - 0.5) * 0.14) * unit;
    const ox = width / 2 + (plan() - 0.5) * wide;
    const [rowFrom, rowTo] = [Math.floor(-oy / pitch) - 1, Math.ceil((height - oy) / pitch) + 1];

    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);
    // Far away: more wheels, and clouds that got loose
    for (let j = rowFrom; j <= rowTo; j++) for (let i = Math.floor(-ox / wide / 1.3) - 1; i <= (width - ox) / wide / 1.3 + 1; i++) {
      const [a, b, c, d] = rolls(skyAt(i, j), 4);
      const [x, y] = [ox + (i + a) * wide * 1.3, oy + (j - 0.25 - b * 0.5) * pitch];
      const flat: Paint = { ...paint, white: faint, shade: lerpColor(faint, sky, 0.35) };
      if (c < 0.42) cog(ctx, lerpColor(sky, iron, night ? 0.35 : 0.13), sky, x, y, unit * mix(0.07, 0.15, d), 12, c * 9);
      else place(ctx, x, y, unit * mix(0.2, 0.4, d), () => pick([fairCloud, streakCloud, lensCloud, fleeceCloud], c)(ctx, flat));
    }

    const make = (kind: Cloud, x: number, y: number, w: number) => place(ctx, x, y, w * cloudSize, () => kind(ctx, paint));
    const crew = (own: Rand) => {
      const look = dress(tones, sky, own);
      const cap = contrastingColor(sky, [pick([brass, brick, white], own()), brass, iron], 1.5);
      return { look: { ...look, low: contrastingColor(look.top, [paint.storm, iron, white], 1.4) }, cap };
    };

    for (let j = rowFrom; j <= rowTo; j++) {
      const y = oy + j * pitch;
      const shift = wrap(j, 2) * 0.5 + (wrap(j, 3) - 1) * 0.12;
      const [from, to] = [Math.floor(-ox / wide - shift) - 1, Math.ceil((width - ox) / wide - shift) + 1];
      const belt = 0.03 * unit;

      // Pipes that climb to the floor above, and lamps that hang from it
      for (let i = from; i <= to; i++) {
        const [there, style, turn] = rolls(forkRand(stationAt(i, j)), 3);
        const x = ox + (i + shift) * wide;
        if (there < 0.5) {
          const color = pick([tube, brass, brick], style);
          const w = unit * 0.03;
          pipe(ctx, color, iron, style < 0.5 ? [[x, y], [x, y - pitch * 0.46], [x + w * 1.4, y - pitch * 0.46], [x + w * 1.4, y - pitch]] : [[x, y], [x, y - pitch]], w);
          valve(ctx, color === brick ? brass : brick, iron, x, y - pitch * 0.26, unit * 0.022, turn * 3);
        } else if (there > 0.76) {
          line(ctx, iron, Math.max(0.8, unit * 0.005), [[x, y - pitch], [x, y - pitch * 0.72]]);
          poly(ctx, withAlpha(paint.bolt, night ? 0.16 : 0.24), [[x - unit * 0.02, y - pitch * 0.68], [x + unit * 0.02, y - pitch * 0.68], [x + unit * 0.09, y - pitch * 0.3], [x - unit * 0.09, y - pitch * 0.3]]);
          disc(ctx, paint.bolt, x, y - pitch * 0.67, unit * 0.013);
          poly(ctx, brick, [[x - unit * 0.01, y - pitch * 0.74], [x + unit * 0.01, y - pitch * 0.74], [x + unit * 0.034, y - pitch * 0.68], [x - unit * 0.034, y - pitch * 0.68]]);
        }
      }

      // The belt on its girder
      const girder = 0.045 * unit;
      rect(ctx, lerpColor(steel, iron, 0.4), -2, y + belt, width + 4, girder);
      const beam = girder * 1.1;
      for (let k = Math.floor(-ox / beam); k * beam + ox < width + beam; k++) line(ctx, lerpColor(steel, white, 0.18), Math.max(1, unit * 0.007), [[ox + k * beam, y + belt + (wrap(k, 2) ? girder : 0)], [ox + (k + 1) * beam, y + belt + (wrap(k, 2) ? 0 : girder)]]);
      for (const dy of [belt, belt + girder]) line(ctx, steel, Math.max(1.4, unit * 0.011), [[-2, y + dy], [width + 2, y + dy]], 'butt');
      rect(ctx, iron, -2, y - unit * 0.002, width + 4, belt * 0.92);
      const roller = 0.042 * unit;
      for (let k = Math.floor(-ox / roller); k * roller + ox < width + roller; k++) disc(ctx, wrap(k, 4) ? steel : brass, ox + k * roller, y + belt * 0.45, belt * 0.3);

      // Stations, each with its own share of the line
      for (let i = from; i <= to; i++) {
        const own = stationAt(i, j);
        own();
        const values = rolls(own, 6);
        const there = rolls(own, 8);
        const people = forkRand(own);
        const looks = [crew(people), crew(people), crew(people)];
        const x = ox + (i + shift + 0.5) * wide;
        // Every deck holds all stations, so neighbours differ
        const count = STATIONS.length;
        const deck = Math.floor((i + j * 4) / count);
        const mixed = Array.from({ length: count }, (_, n) => n);
        const cards = rolls(deckAt(deck, 0), count);
        for (let n = count - 1; n > 0; n--) {
          const k = Math.floor(cards[n] * (n + 1));
          [mixed[n], mixed[k]] = [mixed[k], mixed[n]];
        }
        place(ctx, x, y, wide, () => STATIONS[mixed[wrap(i + j * 4, count)]](ctx, {
          paint,
          rolls: values,
          cloud: make,
          busy: (n) => there[n] < output,
          worker: (n, wx, wy, h, pose, mirror = 1) => {
            if (there[4 + n] > workers) return false;
            place(ctx, wx, wy, h, () => figure(ctx, looks[n].look, pose, { hat: 'cap', hatColor: looks[n].cap }), 0, mirror);
            return true;
          },
        }));
        // Something always rides on the belt between two stations
        if (there[7] < output) make(pick([fairCloud, fleeceCloud, lensCloud, curlCloud, sheetCloud], values[5]), ox + (i + shift + 1) * wide, y - unit * 0.003, unit * 0.1);
      }
    }

    // ── Delivery through the air, in front of everything
    const fleet = 0.92 * unit;
    for (let j = rowFrom; j <= rowTo; j++) for (let i = Math.floor(-ox / fleet) - 1; i <= (width - ox) / fleet + 1; i++) {
      const own = skyAt(i + 999, j);
      const [there, kind, a, b, c] = rolls(own, 5);
      if (there > 0.3 + output * 0.35) continue;
      const [x, y] = [ox + (i + wrap(j, 2) * 0.5 + 0.2 + a * 0.6) * fleet, oy + (j - 0.71 - b * 0.05) * pitch];
      const load = pick([fairCloud, curlCloud, lensCloud, whaleCloud], c);
      if (kind < 0.55) place(ctx, x, y, unit * 0.17, () => stork(ctx, paint, () => {
        make(load, 0, 0.26, 0.44);
        for (const s of [-1, 1]) line(ctx, paint.wood, 0.012, [[0, 0], [s * 0.1, 0.12]]);
      }), 0, a < 0.5 ? 1 : -1);
      else {
        const [first, second] = [contrastingColor(sky, [pick(brights, b), brick], 1.6), white];
        place(ctx, x, y + unit * 0.1, unit * 0.26, () => balloon(ctx, paint, [first, second, contrastingColor(first, [brass, iron], 1.4)], () => make(load, 0, -0.08, 0.34)));
      }
    }
  },
};
