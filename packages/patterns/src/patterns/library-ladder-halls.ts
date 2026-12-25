import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hslToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHex,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  forkPlaces,
  forkRand,
  hasWarmth,
  nearestHue,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hallSize', label: 'Hall Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'clutter', label: 'Clutter (tidy to flying pages)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'readers', label: 'Readers', min: 0.35, max: 1, step: 0.05, defaultValue: 0.85 },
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

type CatPose = 'sit' | 'sleep' | 'walk';
/** About 1 tall when it sits, paws on y = 0, facing right. */
function cat(ctx: Ctx, coat: string, mark: string, eye: string, pose: CatPose) {
  const face = (x: number, y: number, asleep: boolean) => {
    poly(ctx, coat, [[x - 0.23, y - 0.05], [x - 0.21, y - 0.34], [x - 0.02, y - 0.18]]);
    poly(ctx, coat, [[x + 0.23, y - 0.05], [x + 0.21, y - 0.34], [x + 0.02, y - 0.18]]);
    disc(ctx, coat, x, y, 0.24, 0.2);
    disc(ctx, mark, x, y + 0.09, 0.1, 0.075);
    if (asleep) {
      ctx.strokeStyle = eye;
      ctx.lineWidth = 0.03;
      ctx.lineCap = 'round';
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(x + side * 0.1, y - 0.02, 0.045, 0.1 * Math.PI, 0.9 * Math.PI);
        ctx.stroke();
      }
    } else for (const side of [-1, 1]) disc(ctx, eye, x + side * 0.1, y - 0.01, 0.032, 0.042);
    disc(ctx, eye, x, y + 0.055, 0.024, 0.017);
  };
  if (pose === 'sit') {
    curve(ctx, coat, 0.1, [[-0.2, -0.07], [-0.46, -0.08], [-0.52, -0.3], [-0.42, -0.42]]);
    ctx.fillStyle = coat;
    ctx.beginPath();
    ctx.moveTo(-0.3, 0);
    ctx.bezierCurveTo(-0.4, -0.35, -0.12, -0.45, -0.08, -0.68);
    ctx.lineTo(0.2, -0.66);
    ctx.bezierCurveTo(0.2, -0.4, 0.26, -0.2, 0.24, 0);
    ctx.fill();
    disc(ctx, mark, 0.12, -0.42, 0.085, 0.14);
    face(0.07, -0.76, false);
  } else if (pose === 'sleep') {
    disc(ctx, coat, 0, -0.2, 0.5, 0.24);
    curve(ctx, mark, 0.09, [[-0.42, -0.12], [-0.2, -0.03], [0.1, -0.05], [0.2, -0.08]]);
    face(0.3, -0.26, true);
  } else {
    curve(ctx, coat, 0.09, [[-0.42, -0.42], [-0.62, -0.5], [-0.62, -0.78], [-0.76, -0.84]]);
    for (const [x, end] of [[-0.36, -0.42], [-0.22, -0.16], [0.2, 0.12], [0.32, 0.4]]) curve(ctx, coat, 0.1, [[x, -0.32], [(x + end) / 2, -0.16], [end, -0.05]]);
    ctx.fillStyle = coat;
    ctx.beginPath();
    ctx.roundRect(-0.48, -0.54, 0.92, 0.32, 0.16);
    ctx.fill();
    face(0.5, -0.62, false);
  }
}

// ── Measures. One hall is about 1 high; its floor is y = 0 and up is negative. ──

const HALF = 0.44;
const SPRING = -0.6;
const PIER = 0.32;
const SLAB = 0.12;
const PITCH_X = HALF * 2 + PIER;
const PITCH_Y = HALF - SPRING + SLAB;
/** Height of the eye, where all lines into the depth meet. */
const EYE = -0.27;
const GALLERY = -0.355;
const BAYS = 4;
/** Shrinking with depth, in bays. */
const shrink = (depth: number) => 1 / (1 + 0.46 * depth);

interface Hall extends Tones {
  ctx: Ctx;
  wall: string;
  vault: string;
  stone: string;
  wood: string;
  shelf: string;
  lamp: string;
  shade: string;
  floor: string;
  rail: string;
  /** Pixels per unit */
  px: number;
  /** From a place in the hall to the picture. Each hall has its own vanishing point. */
  at: (x: number, y: number, depth: number) => Dot;
}

const viewFrom = (side: number) => (x: number, y: number, depth: number): Dot => {
  const s = shrink(depth);
  return [side + (x - side) * s, EYE + (y - EYE) * s];
};

const READ: Record<'stand' | 'chair' | 'climb' | 'belly' | 'dangle' | 'lounge' | 'nap' | 'reach' | 'floor', Pose> = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], arms: [[[0.05, -0.6], [0.2, -0.66]], [[0.09, -0.58], [0.22, -0.64]]], legs: [[[-0.03, -0.24], [-0.05, 0]], [[0.03, -0.24], [0.04, 0]]], nod: 0.25 },
  chair: { hip: [0, -0.3], neck: [0.02, -0.63], arms: [[[0.1, -0.46], [0.24, -0.5]], [[0.12, -0.44], [0.26, -0.48]]], legs: [[[0.22, -0.31], [0.2, 0]], [[0.25, -0.3], [0.26, 0]]], nod: 0.25 },
  climb: { hip: [-0.02, -0.46], neck: [0.03, -0.77], arms: [[[0.16, -0.72], [0.22, -0.84]], [[-0.1, -0.62], [-0.2, -0.72]]], legs: [[[0.13, -0.34], [0.13, -0.14]], [[-0.01, -0.22], [0.06, 0]]], nod: -0.25 },
  belly: { hip: [-0.36, -0.08], neck: [-0.06, -0.2], arms: [[[0.06, -0.04], [0.2, -0.08]], [[0.02, -0.04], [0.16, -0.05]]], legs: [[[-0.6, -0.07], [-0.66, -0.3]], [[-0.62, -0.06], [-0.78, -0.24]]], nod: 0.1 },
  dangle: { hip: [0, -0.05], neck: [0.02, -0.38], arms: [[[0.1, -0.22], [0.24, -0.26]], [[0.12, -0.2], [0.26, -0.24]]], legs: [[[0.2, -0.05], [0.16, 0.24]], [[0.23, -0.04], [0.26, 0.22]]], nod: 0.25 },
  lounge: { hip: [0, -0.08], neck: [-0.27, -0.25], arms: [[[-0.08, -0.28], [0.03, -0.4]], [[-0.1, -0.24], [0.04, -0.36]]], legs: [[[0.2, -0.3], [0.3, 0]], [[0.24, -0.25], [0.42, 0]]], nod: -0.35 },
  nap: { hip: [0, -0.3], neck: [0.17, -0.52], arms: [[[0.3, -0.4], [0.44, -0.4]], [[0.22, -0.38], [0.4, -0.39]]], legs: [[[0.22, -0.31], [0.2, 0]], [[0.25, -0.3], [0.26, 0]]], nod: 0.95 },
  reach: { hip: [0, -0.46], neck: [0.03, -0.78], arms: [[[0.16, -0.84], [0.26, -0.98]], [[0.14, -0.72], [0.28, -0.82]]], legs: [[[-0.04, -0.24], [-0.09, 0]], [[0.03, -0.24], [0.04, 0]]], nod: -0.3 },
  floor: { hip: [0, -0.07], neck: [0.02, -0.4], arms: [[[0.12, -0.24], [0.26, -0.28]], [[0.14, -0.22], [0.28, -0.26]]], legs: [[[0.24, -0.16], [0.06, -0.01]], [[0.26, -0.12], [0.12, 0]]], nod: 0.25 },
};

/** Open book seen from its reader's side. */
function openBook(ctx: Ctx, cover: string, page: string, x: number, y: number, size: number, turn = 0) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size, size);
  poly(ctx, cover, [[-0.55, -0.34], [0, -0.06], [0.55, -0.34], [0.55, 0.12], [0, 0.4], [-0.55, 0.12]]);
  poly(ctx, page, [[-0.46, -0.36], [0, -0.14], [0.46, -0.36], [0.46, 0.02], [0, 0.26], [-0.46, 0.02]]);
  line(ctx, cover, 0.05, [[0, -0.12], [0, 0.26]], 'butt');
  ctx.restore();
}

/** Books lying on each other, the lowest on y = 0. Returns the height. */
function pile(hall: Hall, x: number, count: number, wide: number, rand: Rand): number {
  let y = 0;
  for (let i = 0; i < count; i++) {
    const [color, shift, thick, length] = rolls(rand, 4);
    const h = wide * (0.15 + thick * 0.1);
    const w = wide * (0.82 + length * 0.3);
    const left = x - w / 2 + (shift - 0.5) * wide * 0.22;
    const cover = contrastingColor(hall.floor, [pick(hall.brights, color), hall.pale, hall.ink], 1.4);
    rect(hall.ctx, cover, left, y - h, w, h * 0.94, h * 0.2);
    rect(hall.ctx, hall.pale, left + w * 0.86, y - h * 0.8, w * 0.14, h * 0.55);
    y -= h;
  }
  return -y;
}

function reader(hall: Hall, pose: Pose, x: number, y: number, size: number, face: number, backdrop: string, rand: Rand, asleep = false) {
  const { ctx } = hall;
  const look = dress(hall, backdrop, rand);
  const cover = contrastingColor(look.top, [pick(hall.brights, rand()), hall.ink, hall.pale], 1.6);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size * face, size);
  figure(ctx, look, pose, asleep);
  const [hx, hy] = pose.arms[pose.arms.length - 1][1];
  if (!asleep && pose !== READ.climb && pose !== READ.reach) openBook(ctx, cover, hall.pale, hx + 0.03, hy - 0.03, 0.24, 0.12);
  ctx.restore();
}

function deskLamp(hall: Hall, x: number, y: number, s: number) {
  const { ctx } = hall;
  const { lamp, shade, rail } = hall;
  poly(ctx, withAlpha(lamp, 0.42), [[x - 0.03 * s, y - 0.052 * s], [x + 0.03 * s, y - 0.052 * s], [x + 0.075 * s, y], [x - 0.075 * s, y]]);
  line(ctx, rail, 0.009 * s, [[x, y], [x, y - 0.06 * s]], 'butt');
  rect(ctx, rail, x - 0.02 * s, y - 0.008 * s, 0.04 * s, 0.01 * s);
  ctx.fillStyle = shade;
  ctx.beginPath();
  ctx.roundRect(x - 0.045 * s, y - 0.082 * s, 0.09 * s, 0.034 * s, [0.03 * s, 0.03 * s, 0.006 * s, 0.006 * s]);
  ctx.fill();
  rect(ctx, lamp, x - 0.04 * s, y - 0.05 * s, 0.08 * s, 0.007 * s);
}

function globe(hall: Hall, x: number, y: number, r: number, rand: Rand) {
  const { ctx, wood, rail, pale } = hall;
  const [turn, lean] = rolls(rand, 2);
  const sea = contrastingColor(hall.floor, [hall.rich ? lerpColor(hall.hue(205), hall.pale, 0.25) : pale, hall.pool[0]], 1.35);
  const land = contrastingColor(sea, [hall.hue(110), hall.ink, pale], 1.5);
  line(ctx, wood, r * 0.16, [[x - r * 0.6, y], [x, y - r * 0.6], [x + r * 0.6, y]]);
  line(ctx, wood, r * 0.18, [[x, y - r * 0.2], [x, y - r * 0.9]]);
  const cy = y - r * 1.75;
  disc(ctx, sea, x, cy, r);
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, cy, r, 0, TAU);
  ctx.clip();
  ctx.translate(x + (turn - 0.5) * r * 0.7, cy);
  ctx.rotate(0.3);
  ctx.fillStyle = land;
  ctx.beginPath();
  ctx.ellipse(-r * 0.35, -r * 0.42, r * 0.42, r * 0.3, 0.4, 0, TAU);
  ctx.ellipse(-r * 0.12, r * 0.24, r * 0.22, r * 0.44, -0.25, 0, TAU);
  ctx.moveTo(r * 0.9, -r * 0.2);
  ctx.ellipse(r * 0.62, -r * 0.2, r * 0.34, r * 0.5, 0.2, 0, TAU);
  ctx.fill();
  ctx.restore();
  ctx.strokeStyle = rail;
  ctx.lineWidth = r * 0.13;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(x, cy, r * 1.12, -0.35 * Math.PI + lean * 0.2, 0.62 * Math.PI + lean * 0.2);
  ctx.stroke();
}

/** One side wall of a bay: two storeys of books that run into the depth. */
function bookWall(hall: Hall, side: number, bay: number, rand: Rand) {
  const { ctx, shelf, wood, px, at } = hall;
  const x = side * HALF;
  const quad = (color: string, y0: number, y1: number, d0: number, d1: number) =>
    poly(ctx, color, [at(x, y0, d0), at(x, y0, d1), at(x, y1, d1), at(x, y1, d0)]);
  quad(shelf, 0, SPRING, bay, bay + 1);
  const small = px * shrink(bay) < 150;
  for (const [floor, top, shelves] of [[-0.02, GALLERY + 0.03, small ? 2 : 4], [GALLERY - 0.03, SPRING + 0.01, small ? 2 : 3]]) {
    const pitch = (floor - top) / shelves;
    for (let row = 0; row < shelves; row++) {
      const base = floor - row * pitch;
      let depth = bay + 0.1;
      let color = '';
      let left = 0;
      while (depth < bay + 0.94) {
        const [tone, thick, tall, run] = rolls(rand, 4);
        if (left <= 0) {
          color = lerpColor(contrastingColor(shelf, [pick(hall.brights, tone), hall.pale], 1.25), shelf, bay * 0.09);
          left = 1 + Math.floor(run * 4);
        }
        left--;
        const step = Math.min((small ? 0.17 : 0.07) + thick * 0.06, bay + 0.95 - depth);
        if (run > 0.07) quad(color, base, base - pitch * (0.62 + tall * 0.24), depth, depth + step * 0.88);
        depth += step;
      }
      quad(wood, base + 0.006, base - 0.004, bay, bay + 1);
    }
  }
}

function gallery(hall: Hall, side: number, bay: number) {
  const { ctx, stone, wood, rail, px, at } = hall;
  const [wall, edge] = [side * HALF, side * (HALF - 0.085)];
  const [near, far] = [bay, bay + 1];
  // Seen from below: the underside, then the front edge with its rail.
  poly(ctx, lerpColor(wood, hall.ink, 0.35), [at(wall, GALLERY, near), at(edge, GALLERY, near), at(edge, GALLERY, far), at(wall, GALLERY, far)]);
  poly(ctx, stone, [at(edge, GALLERY, near), at(edge, GALLERY, far), at(edge, GALLERY - 0.024, far), at(edge, GALLERY - 0.024, near)]);
  const s = shrink(bay + 0.5);
  const top = GALLERY - 0.095;
  if (px * s > 130) {
    for (let i = 0; i < 9; i++) {
      const depth = near + (i + 0.5) / 9;
      line(ctx, rail, Math.max(0.006 * s, 0.8 / px), [at(edge, GALLERY - 0.02, depth), at(edge, top, depth)], 'butt');
    }
  }
  poly(ctx, rail, [at(edge, top, near), at(edge, top, far), at(edge, top - 0.014, far), at(edge, top - 0.014, near)]);
}

/** Desk at a depth, its reader behind it and a green lamp on it. */
function desk(hall: Hall, x: number, depth: number, face: number, taken: boolean, asleep: boolean, rand: Rand) {
  const { ctx, wood, ink, pale } = hall;
  const s = shrink(depth);
  const [cx, floor] = hall.at(x, 0, depth);
  const person = forkRand(rand);
  const [papers, tone] = rolls(rand, 2);
  if (taken) reader(hall, asleep ? READ.nap : READ.chair, cx - face * 0.055 * s, floor - 0.012 * s, 0.2 * s, face, hall.floor, person, asleep);
  const top = floor - 0.078 * s;
  const [w, back] = [0.125 * s, 0.024 * s];
  poly(ctx, lerpColor(wood, pale, 0.22), [[cx - w, top], [cx - w * 0.88, top - back], [cx + w * 0.88, top - back], [cx + w, top]]);
  rect(ctx, wood, cx - w, top, w * 2, 0.02 * s);
  for (const side of [-1, 1]) rect(ctx, lerpColor(wood, ink, 0.25), cx + side * w * 0.84 - 0.009 * s, top + 0.02 * s, 0.018 * s, 0.06 * s);
  disc(ctx, withAlpha(hall.lamp, 0.55), cx + face * 0.055 * s, top - back * 0.45, 0.07 * s, 0.012 * s);
  deskLamp(hall, cx + face * 0.06 * s, top - back * 0.3, s);
  if (papers < 0.7) {
    const h = 0.012 * s;
    for (let i = 0; i < 3; i++) rect(ctx, i === 1 ? pale : contrastingColor(wood, [pick(hall.brights, (tone + i * 0.3) % 1), pale], 1.4), cx - face * 0.08 * s - 0.028 * s, top - back * 0.3 - h * (i + 1), 0.056 * s, h * 0.9);
  }
}

/** Spiral stair around a pole, from the floor to `top`; one turn is 0.42 high. */
function spiralStair(hall: Hall, x: number, y: number, top: number, turn: number, climber: Rand | null) {
  const { ctx, wood, rail, ink, px } = hall;
  const steps = 26;
  const [rx, ry] = [0.13, 0.034];
  const place = (i: number): { a: number; y: number } => ({ a: turn + (i / 13) * TAU, y: y - ((i + 1) / steps) * top });
  const spot = (a: number, height: number, r = 1): Dot => [x + Math.cos(a) * rx * r, height + Math.sin(a) * ry * r];
  const treads = (front: boolean) => {
    for (let i = 0; i < steps; i++) {
      const { a, y: h } = place(i);
      const next = a + TAU / 13;
      if (Math.sin(a + 0.24) > 0 !== front) continue;
      const tone = front ? wood : lerpColor(wood, ink, 0.4);
      poly(ctx, lerpColor(tone, ink, 0.3), [spot(a, h), spot(next, h), spot(next, h + 0.018), spot(a, h + 0.018)]);
      poly(ctx, lerpColor(tone, hall.pale, front ? 0.18 : 0.05), [[x, h], spot(a, h), spot(next, h)]);
      if (px > 200) line(ctx, rail, Math.max(0.005, 0.8 / px), [spot(a + 0.24, h), spot(a + 0.24, h - 0.082)], 'butt');
    }
    ctx.strokeStyle = rail;
    ctx.lineWidth = 0.012;
    ctx.lineCap = 'butt';
    ctx.beginPath();
    let on = false;
    for (let i = 0; i <= steps * 6; i++) {
      const a = turn + (i / 6 / 13) * TAU;
      const visible = Math.sin(a) > 0 === front;
      const [rx1, ry1] = spot(a, y - (i / 6 / steps) * top - 0.09);
      if (visible && on) ctx.lineTo(rx1, ry1);
      else ctx.moveTo(rx1, ry1);
      on = visible;
    }
    ctx.stroke();
  };
  treads(false);
  rect(ctx, rail, x - 0.013, y - top - 0.1, 0.026, top + 0.1);
  disc(ctx, rail, x, y - top - 0.11, 0.022);
  if (climber) {
    const step = Array.from({ length: steps }, (_, i) => i).filter((i) => i > 5 && i < 19 && Math.sin(place(i).a + 0.24) > 0.7)[0] ?? 9;
    const { a, y: h } = place(step);
    reader(hall, READ.stand, x + Math.cos(a) * rx * 0.55, h + 0.012, 0.185, -Math.sin(a) > 0 ? 1 : -1, hall.wall, climber);
  }
  treads(true);
}

/** A little house made of open and closed books, with its builder. */
function bookHouse(hall: Hall, x: number, y: number, face: number, rand: Rand) {
  const { ctx, pale, ink } = hall;
  const [first, second] = rolls(rand, 2);
  const builder = forkRand(rand);
  const color = (shift: number) => contrastingColor(hall.floor, [pick(hall.brights, (first + shift) % 1), pale, ink], 1.5);
  ctx.save();
  ctx.translate(x, y);
  // Books as bricks, with a doorway
  const [brick, h] = [0.058, 0.021];
  for (let row = 0; row < 7; row++) {
    for (let i = 0; i < 3 + (row % 2); i++) {
      const left = (i - 1.5 - (row % 2) * 0.5) * brick;
      const [from, to] = [Math.max(-1.5 * brick, left), Math.min(1.5 * brick, left + brick)];
      if (row < 4 && from < 0.02 && to > -0.02) {
        if (from < -0.02) rect(ctx, color(row * 0.23 + i * 0.41), from, -(row + 1) * h, -0.02 - from, h * 0.88, 0.003);
        if (to > 0.02) rect(ctx, color(row * 0.37 + i * 0.19), 0.02, -(row + 1) * h, to - 0.021, h * 0.88, 0.003);
      } else rect(ctx, color(row * 0.31 + i * 0.27 + second), from, -(row + 1) * h, to - from - 0.002, h * 0.88, 0.003);
    }
  }
  rect(ctx, hall.lamp, -0.02, -4 * h, 0.04, 4 * h);
  const eaves = -7 * h;
  for (const [i, tone] of [color(0.5), pale, color(0.15)].entries()) {
    const grow = 1 - i * 0.2;
    poly(ctx, tone, [[-0.115 * grow, eaves + 0.012], [0, eaves - 0.075 * grow], [0.115 * grow, eaves + 0.012], [0.09 * grow, eaves + 0.012], [0, eaves - 0.052 * grow], [-0.09 * grow, eaves + 0.012]]);
  }
  poly(ctx, hall.shelf, [[-0.055, eaves + 0.012], [0, eaves - 0.03], [0.055, eaves + 0.012]]);
  ctx.restore();
  reader(hall, READ.reach, x - face * 0.165, y, 0.19, face, hall.floor, builder);
}

function drawHall(hall: Hall, mirror: number, rand: Rand, crowd: number, clutter: number) {
  const { ctx, wall, vault, stone, floor, lamp, pale, px, at } = hall;
  const [kind, guest, look, pane, coffers] = rolls(rand, 5);
  const books = forkRand(rand);
  const people = forkRand(rand);
  const things = forkRand(rand);
  ctx.save();
  ctx.scale(mirror, 1);

  const arch = (depth: number, inset = 0, reverse = false) => {
    const s = shrink(depth);
    const [cx, cy] = at(0, SPRING, depth);
    const r = (HALF - inset) * s;
    if (reverse) {
      ctx.lineTo(cx + r, at(0, 0, depth)[1]);
      ctx.lineTo(cx + r, cy);
      ctx.arc(cx, cy, r, 0, Math.PI, true);
      ctx.lineTo(cx - r, at(0, 0, depth)[1]);
    } else {
      ctx.lineTo(cx - r, at(0, 0, depth)[1]);
      ctx.lineTo(cx - r, cy);
      ctx.arc(cx, cy, r, Math.PI, TAU);
      ctx.lineTo(cx + r, at(0, 0, depth)[1]);
    }
  };

  // ── End wall with a tall window
  const end = BAYS;
  ctx.fillStyle = lerpColor(wall, lamp, 0.25);
  ctx.beginPath();
  arch(end);
  ctx.fill();
  const s = shrink(end);
  const [, sill] = at(0, -0.3, end);
  const [, spring] = at(0, SPRING, end);
  const half = 0.24 * s;
  const [middle] = at(0, 0, end);
  const muntin = Math.max(0.01 * s, 0.8 / px);
  if (pane < 0.6) {
    // One wide window, or three narrow ones
    const panes: Dot[] = pane < 0.35 ? [[0, half]] : [[-half * 0.95, half * 0.4], [0, half * 0.42], [half * 0.95, half * 0.4]];
    for (const [i, [x, r]] of panes.entries()) {
      const top = spring - (i === 1 ? half * 0.35 : 0);
      ctx.fillStyle = lamp;
      ctx.beginPath();
      ctx.moveTo(middle + x - r, sill);
      ctx.lineTo(middle + x - r, top);
      ctx.arc(middle + x, top, r, Math.PI, TAU);
      ctx.lineTo(middle + x + r, sill);
      ctx.fill();
      const bars = panes.length > 1 ? [0] : [-half / 3, half / 3];
      for (const bar of bars) line(ctx, wall, muntin, [[middle + x + bar, sill], [middle + x + bar, top - r]], 'butt');
      for (let k = 0; k < 4; k++) line(ctx, wall, muntin, [[middle + x - r, mix(sill, top, k / 3)], [middle + x + r, mix(sill, top, k / 3)]], 'butt');
    }
  } else {
    // Round window over a shelf
    const [cy, r] = [spring - half * 0.05, half * 1.05];
    disc(ctx, lamp, middle, cy, r);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI;
      line(ctx, wall, muntin, [[middle - Math.cos(a) * r, cy - Math.sin(a) * r], [middle + Math.cos(a) * r, cy + Math.sin(a) * r]], 'butt');
    }
    disc(ctx, wall, middle, cy, r * 0.34);
    disc(ctx, hall.shade, middle, cy, r * 0.25);
  }
  rect(ctx, hall.wood, middle - 0.1 * s, at(0, -0.2, end)[1], 0.2 * s, 0.2 * s);
  rect(ctx, lerpColor(hall.wood, hall.ink, 0.4), middle - 0.004 * s, at(0, -0.2, end)[1], 0.008 * s, 0.2 * s);

  for (let bay = BAYS - 1; bay >= 0; bay--) {
    const haze = 0.1 + bay * 0.05;
    // Floor, tiles and runner
    const ground = lerpColor(floor, lamp, haze);
    poly(ctx, ground, [at(-HALF, 0, bay), at(HALF, 0, bay), at(HALF, 0, bay + 1), at(-HALF, 0, bay + 1)]);
    const tile = lerpColor(ground, hall.wood, 0.3);
    for (let row = 0; row < 2; row++) {
      for (let i = row; i < 8; i += 2) {
        const [l, r] = [-HALF + i * 0.11, -HALF + (i + 1) * 0.11];
        poly(ctx, tile, [at(l, 0, bay + row / 2), at(r, 0, bay + row / 2), at(r, 0, bay + (row + 1) / 2), at(l, 0, bay + (row + 1) / 2)]);
      }
    }
    poly(ctx, hall.rail, [at(-0.075, 0, bay), at(0.075, 0, bay), at(0.075, 0, bay + 1), at(-0.075, 0, bay + 1)]);
    poly(ctx, hall.shade, [at(-0.062, 0, bay), at(0.062, 0, bay), at(0.062, 0, bay + 1), at(-0.062, 0, bay + 1)]);
    // Vault with coffers
    ctx.fillStyle = lerpColor(vault, lamp, haze);
    ctx.beginPath();
    const [near, far] = [shrink(bay), shrink(bay + 1)];
    ctx.arc(...at(0, SPRING, bay), HALF * near, Math.PI, TAU);
    ctx.arc(...at(0, SPRING, bay + 1), HALF * far, TAU, Math.PI, true);
    ctx.fill();
    const coffer = lerpColor(vault, hall.ink, 0.16 - bay * 0.02);
    const corner = (a: number, depth: number) => at(Math.cos(a) * HALF, SPRING + Math.sin(a) * HALF, depth);
    const panels = coffers < 0.4 ? 7 : coffers < 0.7 ? 11 : 0;
    if (panels === 0) {
      // Painted night sky
      for (let i = 0; i < 14; i++) {
        const [x, y] = corner(Math.PI * (1.04 + ((i * 0.618) % 1) * 0.92), bay + 0.14 + ((i * 0.377) % 1) * 0.72);
        const r = (0.012 + (i % 3) * 0.005) * shrink(bay + 0.5);
        poly(ctx, lamp, [[x, y - r], [x + r * 0.3, y - r * 0.3], [x + r, y], [x + r * 0.3, y + r * 0.3], [x, y + r], [x - r * 0.3, y + r * 0.3], [x - r, y], [x - r * 0.3, y - r * 0.3]]);
      }
    }
    for (let i = 0; i < panels; i++) {
      const [a0, a1] = [Math.PI * (1 + (i + 0.16) / panels), Math.PI * (1 + (i + 0.84) / panels)];
      poly(ctx, coffer, [corner(a0, bay + 0.2), corner((a0 + a1) / 2, bay + 0.2), corner(a1, bay + 0.2), corner(a1, bay + 0.8), corner(a0, bay + 0.8)]);
    }
    for (const side of [-1, 1]) {
      bookWall(hall, side, bay, books);
      const own = forkRand(people);
      const [there, where] = rolls(own, 2);
      if (there < crowd * 0.62 && bay < 3) {
        const depth = bay + 0.35 + where * 0.4;
        const [gx, gy] = at(side * (HALF - 0.045), GALLERY - 0.022, depth);
        reader(hall, READ.stand, gx, gy, 0.18 * shrink(depth), -side, hall.shelf, own);
      }
      gallery(hall, side, bay);
    }
    // Rib with its pillars
    ctx.fillStyle = lerpColor(stone, lamp, haze * 0.8);
    ctx.beginPath();
    arch(bay);
    arch(bay, 0.034, true);
    ctx.fill();
    // Hanging lamp under each rib
    const [lx, top] = at(0, SPRING - HALF + 0.03, bay + 0.5);
    const q = shrink(bay + 0.5);
    line(ctx, hall.rail, Math.max(0.006 * q, 0.8 / px), [[lx, top], [lx, top + 0.12 * q]], 'butt');
    poly(ctx, withAlpha(lamp, 0.13), [[lx - 0.04 * q, top + 0.14 * q], [lx + 0.04 * q, top + 0.14 * q], at(0.3, 0, bay + 0.5), at(-0.3, 0, bay + 0.5)]);
    if (bay > 0) disc(ctx, withAlpha(lamp, 0.35), lx, top + 0.15 * q, 0.075 * q);
    disc(ctx, bay > 0 ? pale : lamp, lx, top + 0.145 * q, 0.036 * q);
    poly(ctx, hall.rail, [[lx - 0.014 * q, top + 0.1 * q], [lx + 0.014 * q, top + 0.1 * q], [lx + 0.045 * q, top + 0.13 * q], [lx - 0.045 * q, top + 0.13 * q]]);

    for (const side of [-1, 1]) {
      const own = forkRand(people);
      const [there, nap] = rolls(own, 2);
      const seat = forkRand(own);
      // The front of one side stays free for the stair or the things on the floor.
      if (bay === 0) continue;
      desk(hall, side * 0.235, bay + 0.1, -side, there < crowd, nap < 0.16 || (bay === 1 && side > 0 && guest < 0.35), seat);
    }
  }

  // ── The front of the hall: a stair, and something on the floor
  const climber = forkRand(people);
  const [climbs] = rolls(climber, 1);
  const floorGuest = forkRand(people);
  const third = forkRand(people);
  if (kind < 0.62) spiralStair(hall, -HALF + 0.17, -0.035, 0.6, look * TAU, climbs < crowd ? climber : null);
  else {
    pile(hall, -HALF + 0.13, 0, 0.1, things);
    ctx.save();
    ctx.translate(-HALF + 0.15, -0.03);
    const high = pile(hall, 0, 7, 0.13, things);
    if (climbs < crowd) reader(hall, READ.dangle, -0.01, -high - 0.002, 0.2, 1, wall, climber);
    ctx.restore();
  }
  if (guest < 0.3) bookHouse(hall, HALF - 0.14, -0.035, 1, floorGuest);
  else if (guest < 0.7) {
    globe(hall, HALF - 0.15, -0.03, 0.082, things);
    if (climbs < crowd * 0.9) reader(hall, READ.stand, HALF - 0.31, -0.028, 0.2, 1, hall.floor, floorGuest);
  } else {
    // Armchair by a lamp
    const seat = contrastingColor(hall.floor, [pick(hall.brights, look), hall.ink, pale], 1.5);
    const x = HALF - 0.17;
    rect(ctx, lerpColor(seat, hall.ink, 0.25), x + 0.02, -0.17, 0.075, 0.14, 0.03);
    rect(ctx, seat, x - 0.075, -0.085, 0.15, 0.055, 0.02);
    reader(hall, READ.chair, x + 0.012, -0.028, 0.2, -1, seat, floorGuest, look < 0.3);
    rect(ctx, seat, x - 0.06, -0.1, 0.125, 0.034, 0.015);
  }
  if (clutter > 0.45) {
    ctx.save();
    ctx.translate(-0.13, -0.012);
    pile(hall, 0, 3, 0.085, things);
    ctx.restore();
  }
  if (look < crowd * 0.9) reader(hall, look < 0.45 ? READ.belly : READ.floor, 0.06, -0.008, 0.21, look < 0.3 ? 1 : -1, hall.floor, third);
  ctx.restore();
}

/** The wall between two halls: a tall shelf with a rolling ladder. Its middle is x = 0. */
function drawPier(hall: Hall, rand: Rand, crowd: number, clutter: number) {
  const { ctx, stone, wood, shelf, pale, ink, px } = hall;
  const [lean, high, guest, ladder, seat] = rolls(rand, 5);
  const books = forkRand(rand);
  const people = forkRand(rand);
  const [w, top] = [PIER * 0.8, -0.74];
  rect(ctx, wood, -w / 2 - 0.02, top - 0.025, w + 0.04, -top + 0.025, 0.006);
  rect(ctx, lerpColor(wood, pale, 0.25), -w / 2 - 0.032, top - 0.045, w + 0.064, 0.026, 0.004);
  const rows = 6;
  const pitch = (-top - 0.03) / rows;
  const climbing = seat < 0.72;
  const niche = climbing ? -1 : 1 + Math.floor(high * 3);
  for (let row = 0; row < rows; row++) {
    const base = -0.03 - row * pitch;
    const height = pitch - 0.016;
    rect(ctx, shelf, -w / 2, base - height, w, height);
    if (row === niche) {
      const [curl] = rolls(people, 1);
      const own = forkRand(people);
      rect(ctx, lerpColor(shelf, hall.lamp, 0.35), -w / 2, base - height, w, height);
      if (curl < crowd) reader(hall, READ.floor, -0.05, base, 0.19, 1, lerpColor(shelf, hall.lamp, 0.35), own);
      else globe(hall, 0, base, 0.033, own);
      continue;
    }
    let x = -w / 2 + 0.004;
    while (x < w / 2 - 0.012) {
      const [tone, thick, tall, tilt, band] = rolls(books, 5);
      const b = Math.min((px < 220 ? 0.03 : 0.016) + thick * 0.016, w / 2 - 0.004 - x);
      const h = height * (0.66 + tall * 0.28);
      const color = contrastingColor(shelf, [pick(hall.brights, tone), pale], 1.3);
      if (tilt < 0.06) {
        x += b;
        continue;
      }
      rect(ctx, color, x, base - h, b * 0.92, h, 0.002);
      if (band < 0.55 && px > 220) rect(ctx, contrastingColor(color, [pale, ink], 1.5), x + b * 0.12, base - h * (0.62 + band * 0.4), b * 0.68, h * 0.09);
      x += b;
    }
  }
  // Rail and ladder
  rect(ctx, hall.rail, -PIER / 2 + 0.004, top + 0.05, PIER - 0.008, 0.012, 0.006);
  const own = forkRand(people);
  const side = lean < 0.5 ? 1 : -1;
  ctx.save();
  // Without a climber the ladder has rolled to the edge of the shelf.
  ctx.translate(climbing ? 0 : side * 0.1, 0);
  ctx.scale(side, 1);
  const [foot, head]: [Dot, Dot] = climbing ? [[-0.12 - ladder * 0.02, 0], [0.045, top + 0.045]] : [[-0.03, 0], [-0.01, top + 0.045]];
  const wide = climbing ? 0.078 : 0.06;
  const rung = contrastingColor(wood, [pale, stone, ink], 1.6);
  for (let i = 1; i < 15; i++) {
    const [x, y] = between(foot, head, i / 15);
    line(ctx, rung, 0.009, [[x, y], [x + wide, y]], 'butt');
  }
  for (const dx of [0, wide]) line(ctx, rung, 0.014, [[foot[0] + dx, foot[1]], [head[0] + dx, head[1]]]);
  if (climbing && high < crowd + 0.1) {
    const t = Math.round((0.3 + high * 0.34) * 15) / 15;
    const [x, y] = between(foot, head, t);
    reader(hall, READ.climb, x + wide * 0.45, y, 0.21, 1, wood, own);
  }
  ctx.restore();
  // On top of the shelf
  const above = forkRand(people);
  const [who] = rolls(above, 1);
  ctx.save();
  ctx.translate(0, top - 0.045);
  if (guest < 0.42) {
    const coat = contrastingColor(stone, [ink, pale, hall.pool[0]], 2);
    ctx.translate(-0.02, 0);
    ctx.scale(0.125 * -side, 0.125);
    cat(ctx, coat, lerpColor(coat, contrastingColor(coat, [pale, ink], 2), 0.35), contrastingColor(coat, [hall.lamp, ink, pale], 2.2), who < 0.35 ? 'sleep' : who < 0.7 ? 'sit' : 'walk');
  } else if (guest < 0.42 + crowd * 0.4) reader(hall, who < 0.4 ? READ.lounge : READ.belly, who < 0.4 ? 0 : 0.06, 0, 0.21, side, stone, above);
  else if (clutter > 0.5) globe(hall, 0, 0, 0.045, above);
  else pile(hall, 0, 4, 0.1, above);
  ctx.restore();
}

// scheme-mode: semantic — bg tints for stone and floor, foregrounds for vaults, books and clothes, a green for the lamps
export const libraryLadderHalls: PatternGenerator = {
  name: 'library-ladder-halls',
  displayName: 'Library Ladder Halls',
  description:
    'Vaulted old library halls that run into the depth: galleries, spiral stairs, rolling ladders, green desk lamps, globes and flying pages, with readers in every odd corner, a house of books and a cat on the top shelf.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;
    const hallSize = getParam(options, paramDefs, 'hallSize');
    const clutter = getParam(options, paramDefs, 'clutter');
    const readers = getParam(options, paramDefs, 'readers');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const hallAt = forkPlaces(rand);
    const pierAt = forkPlaces(rand);
    const pageAt = forkPlaces(rand);

    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue } = tones;
    const unit = (0.76 * hallSize * Math.min(width, height)) / granularity;
    const slide = (whole() - 0.5) * PITCH_X;
    const turn = Math.floor(whole() * pool.length);
    const lamp = rich ? lerpColor(hue(48), pale, 0.4) : pale;
    const wood = rich ? lerpColor(hue(24), ink, night ? 0.5 : 0.45) : lerpColor(bg, pool[0], night ? 0.45 : 0.75);
    const stone = lerpColor(bg, rich ? hue(night ? 225 : 35) : pool[0], night ? 0.2 : 0.14);
    const shelf = night ? lerpColor(bg, ink, 0.4) : lerpColor(ink, wood, 0.25);
    const shade = rich ? hue(140) : lerpColor(bg, pool[0], 0.6);
    const base: Hall = {
      ...tones,
      ctx,
      px: unit,
      wall: bg,
      vault: bg,
      stone,
      wood,
      shelf,
      lamp,
      shade,
      floor: lerpColor(bg, wood, night ? 0.3 : 0.24),
      at: viewFrom(0),
      rail: contrastingColor(shelf, [rich ? lerpColor(hue(44), pale, 0.15) : pale, pale, pool[0]], 2),
    };

    ctx.fillStyle = stone;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.translate(slide, 0.5);
    const cols = Math.ceil(width / 2 / unit / PITCH_X) + 1;
    const [top, bottom] = [-(height / 2 / unit) - 0.5, height / 2 / unit - 0.5];
    const rows: number[] = [];
    for (let row = Math.floor(top / PITCH_Y); row * PITCH_Y - PITCH_Y < bottom; row++) rows.push(row);
    const reach = width / 2 / unit + PITCH_X;
    for (const row of rows) {
      const y = row * PITCH_Y;
      // Floor slab below the halls, with a row of teeth
      rect(ctx, lerpColor(stone, ink, 0.14), -reach - 1, y, reach * 2 + 2, 0.026);
      rect(ctx, lerpColor(stone, pale, 0.5), -reach - 1, y, reach * 2 + 2, 0.008);
      ctx.fillStyle = lerpColor(stone, ink, 0.24);
      if (unit > 130) for (let i = Math.floor(-reach / 0.05); i * 0.05 < reach + 1; i++) ctx.fillRect(i * 0.05, y + 0.034, 0.026, 0.02);
      for (let col = -cols; col <= cols; col++) {
        const x = col * PITCH_X;
        if (Math.abs(x + slide) > reach) continue;
        const own = hallAt(col, row);
        const [mirror, tint, side] = rolls(own, 3);
        const color = pool[(((col * 2 + row * 3 + turn + (tint < 0.3 ? 1 : 0)) % pool.length) + pool.length) % pool.length];
        const share = rich ? (night ? 0.42 : 0.55) : night ? 0.26 : 0.34;
        const hall: Hall = { ...base, wall: lerpColor(bg, color, share * 0.8), vault: lerpColor(bg, color, share), at: viewFrom((side - 0.5) * 0.36) };
        ctx.save();
        ctx.translate(x, y);
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(-HALF, 0);
        ctx.lineTo(-HALF, SPRING);
        ctx.arc(0, SPRING, HALF, Math.PI, TAU);
        ctx.lineTo(HALF, 0);
        ctx.clip();
        drawHall(hall, mirror < 0.5 ? 1 : -1, own, readers, clutter);
        ctx.restore();
        // Keystone arch around the opening
        ctx.strokeStyle = lerpColor(stone, ink, 0.2);
        ctx.lineWidth = 0.02;
        ctx.beginPath();
        ctx.moveTo(-HALF, 0);
        ctx.lineTo(-HALF, SPRING);
        ctx.arc(0, SPRING, HALF, Math.PI, TAU);
        ctx.lineTo(HALF, 0);
        ctx.stroke();
        poly(ctx, lerpColor(stone, ink, 0.2), [[-0.03, SPRING - HALF + 0.03], [0.03, SPRING - HALF + 0.03], [0.045, SPRING - HALF - 0.05], [-0.045, SPRING - HALF - 0.05]]);
        ctx.translate(PITCH_X / 2, 0);
        drawPier(hall, pierAt(col, row), readers, clutter);
        ctx.restore();
      }
    }

    // ── Pages on the wind: each flock curls out of one hall into the next
    for (const row of rows) {
      for (let col = -cols; col <= cols; col++) {
        const own = pageAt(col, row);
        const [there, from, high, curl] = rolls(own, 4);
        const count = 13;
        for (let i = 0; i < count; i++) {
          const [side, up, spin, fold, size] = rolls(own, 5);
          if (there > clutter + 0.12 || i / count > clutter + 0.15 || (unit < 170 && i % 2 === 1)) continue;
          const t = i / count;
          const x = (col + from - 0.5) * PITCH_X + (t * 0.95 + (side - 0.5) * 0.07) * (curl < 0.5 ? 1 : -1);
          const y = row * PITCH_Y - 0.2 - high * 0.15 - Math.sin(t * 3.1) * 0.42 - Math.sin(t * 9) * 0.06 + (up - 0.5) * 0.09;
          const s = (0.026 + size * 0.018) * (0.6 + t * 0.7) * (unit < 170 ? 1.35 : 1);
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate((spin - 0.5) * 2.4);
          ctx.scale(s, s * (0.55 + fold * 0.45));
          ctx.fillStyle = pale;
          ctx.strokeStyle = lerpColor(pale, ink, 0.45);
          ctx.lineWidth = 0.12;
          ctx.beginPath();
          ctx.moveTo(-0.75, -0.9);
          ctx.quadraticCurveTo(0, -1.35, 0.75, -0.9);
          ctx.lineTo(0.75, 1);
          ctx.quadraticCurveTo(0, 0.55, -0.75, 1);
          ctx.closePath();
          ctx.stroke();
          ctx.fill();
          ctx.lineWidth = 0.13;
          ctx.beginPath();
          for (const line of [-0.5, -0.1, 0.3]) {
            ctx.moveTo(-0.45, line);
            ctx.quadraticCurveTo(0, line - 0.3, 0.45, line);
          }
          ctx.stroke();
          ctx.restore();
        }
      }
    }
    ctx.restore();
  },
};
