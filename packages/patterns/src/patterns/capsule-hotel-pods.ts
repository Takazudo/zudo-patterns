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
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'podSize', label: 'Pod Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bustle', label: 'Bustle (fast asleep to wide awake)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'curtains', label: 'Closed Curtains', min: 0.1, max: 0.8, step: 0.05, defaultValue: 0.3 },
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

/** The same hue at another lightness. */
function relight(color: string, lightness: number): string {
  const { h, s } = rgbToHsl(...hexToRgb(color));
  return rgbToHex(...hslToRgb(h, Math.min(s, 48), lightness));
}

/**
 * Inside of one pod. Its unit is one cell of the wall, (0, 0) is the middle of
 * the opening, `a` and `b` are half its width and height. The mattress is at
 * `bed`.
 */
interface Pod extends Tones {
  ctx: Ctx;
  a: number;
  b: number;
  bed: number;
  wall: string;
  /** Bedding and things that stand out from the wall */
  one: string;
  two: string;
  lamp: string;
  rand: Rand;
  /** Draw later, over all pods, still in this pod's place */
  over: (draw: () => void) => void;
}

const SIT: Pose = { hip: [0, -0.07], neck: [0.01, -0.4], arms: [[[0.11, -0.24], [0.24, -0.29]], [[0.12, -0.21], [0.25, -0.26]]], legs: [[[0.24, -0.17], [0.08, -0.02]], [[0.26, -0.13], [0.14, -0.01]]], nod: 0.2 };
const LEAN: Pose = { hip: [0, -0.08], neck: [-0.17, -0.36], arms: [[[-0.02, -0.26], [0.1, -0.36]], [[-0.02, -0.22], [0.11, -0.32]]], legs: [[[0.2, -0.3], [0.32, -0.02]], [[0.24, -0.26], [0.4, -0.02]]], nod: 0.05 };
const BELLY: Pose = { hip: [-0.36, -0.09], neck: [-0.06, -0.21], arms: [[[0.06, -0.04], [0.2, -0.08]], [[0.02, -0.04], [0.16, -0.05]]], legs: [[[-0.6, -0.08], [-0.66, -0.32]], [[-0.62, -0.07], [-0.8, -0.26]]], nod: 0.1 };
const JUMP: Pose = { hip: [0, -0.42], neck: [0.05, -0.74], arms: [[[-0.1, -0.86], [0.02, -1.02]], [[0.2, -0.84], [0.32, -1.0]]], legs: [[[-0.14, -0.3], [-0.28, -0.4]], [[0.14, -0.28], [0.08, -0.08]]], nod: -0.1 };
const LUNGE: Pose = { hip: [0, -0.4], neck: [0.1, -0.71], arms: [[[0.24, -0.72], [0.4, -0.8]], [[0.25, -0.62], [0.42, -0.7]]], legs: [[[-0.14, -0.24], [-0.3, 0]], [[0.16, -0.26], [0.16, 0]]], nod: 0 };
const TOAST: Pose = { hip: [0, -0.07], neck: [0.01, -0.4], arms: [[[0.1, -0.24], [0.2, -0.2]], [[0.16, -0.38], [0.28, -0.52]]], legs: [[[0.24, -0.17], [0.08, -0.02]], [[0.26, -0.13], [0.14, -0.01]]], nod: -0.15 };
const CLIMB: Pose = { hip: [-0.02, -0.46], neck: [0.03, -0.77], arms: [[[0.14, -0.84], [0.12, -0.99]], [[0.12, -0.66], [0.17, -0.8]]], legs: [[[0.13, -0.36], [0.1, -0.16]], [[-0.01, -0.22], [0.05, 0]]], nod: -0.3 };

function guest(pod: Pod, pose: Pose, x: number, y: number, size: number, face: number, rand: Rand, asleep = false): Look {
  const { ctx } = pod;
  const look = dress(pod, pod.wall, rand);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size * face, size);
  figure(ctx, look, pose, asleep);
  ctx.restore();
  return look;
}

/** Head on a pillow under a blanket, lying across the pod. `face` is the side of the feet. */
function sleeper(pod: Pod, x: number, long: number, face: number, rand: Rand, bent = 0.3) {
  const { ctx, bed, one, two, pale } = pod;
  const look = dress(pod, pod.wall, rand);
  ctx.save();
  ctx.translate(x, bed);
  ctx.scale(face, 1);
  ctx.fillStyle = pale;
  ctx.beginPath();
  ctx.roundRect(-0.2, -0.13, 0.3, 0.14, 0.06);
  ctx.fill();
  ctx.save();
  ctx.translate(-0.04, -0.145);
  ctx.rotate(-1.25);
  ctx.scale(0.95, 0.95);
  drawHead(ctx, look, true);
  ctx.restore();
  // Blanket over shoulder, knees and feet
  ctx.fillStyle = one;
  ctx.beginPath();
  ctx.moveTo(0.04, 0.02);
  ctx.bezierCurveTo(0.03, -0.2, 0.14, -0.21, 0.24, -0.19);
  ctx.bezierCurveTo(long * 0.5, -0.17 - bent * 0.1, long * 0.6, -0.18 - bent * 0.45, long * 0.72, -0.16 - bent * 0.2);
  ctx.bezierCurveTo(long * 0.85, -0.12, long * 0.96, -0.2, long, -0.1);
  ctx.lineTo(long, 0.02);
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.fillStyle = two;
  for (let i = 0; i < 6; i++) {
    const at = 0.2 + i * 0.16;
    ctx.beginPath();
    ctx.moveTo(at, 0.03);
    ctx.quadraticCurveTo(at + 0.05, -0.16, at + 0.01, -0.45);
    ctx.lineTo(at + 0.055, -0.45);
    ctx.quadraticCurveTo(at + 0.1, -0.16, at + 0.05, 0.03);
    ctx.fill();
  }
  ctx.restore();
  ctx.fillStyle = pale;
  ctx.beginPath();
  ctx.moveTo(0.035, 0.02);
  ctx.bezierCurveTo(0.02, -0.21, 0.1, -0.23, 0.16, -0.2);
  ctx.quadraticCurveTo(0.12, -0.1, 0.14, 0.02);
  ctx.fill();
  ctx.restore();
}

function kitten(pod: Pod, x: number, y: number, size: number, face: number, pose: CatPose, roll: number, hat?: string) {
  const { ctx, wall, ink, pale } = pod;
  const coat = contrastingColor(wall, [pick([ink, pale, pod.rich ? lerpColor(pod.hue(28), pale, 0.15) : ink], roll), pale, ink], 1.7);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size * face, size);
  cat(ctx, coat, lerpColor(coat, contrastingColor(coat, [pale, ink], 2), 0.4), contrastingColor(coat, [ink, pale], 2.6), pose);
  if (hat) {
    const [hx, hy] = pose === 'sleep' ? [0.3, -0.42] : [0.07, -0.92];
    poly(ctx, hat, [[hx - 0.13, hy], [hx + 0.13, hy], [hx + 0.02, hy - 0.36]]);
    disc(ctx, pale, hx + 0.02, hy - 0.37, 0.05);
  }
  ctx.restore();
}

function book(pod: Pod, x: number, y: number, s: number, cover: string) {
  poly(pod.ctx, cover, [[x - s, y - s * 0.6], [x, y - s * 0.1], [x + s, y - s * 0.6], [x + s, y + s * 0.3], [x, y + s * 0.75], [x - s, y + s * 0.3]]);
  poly(pod.ctx, pod.pale, [[x - s * 0.84, y - s * 0.68], [x, y - s * 0.22], [x + s * 0.84, y - s * 0.68], [x + s * 0.84, y + s * 0.12], [x, y + s * 0.52], [x - s * 0.84, y + s * 0.12]]);
}

function garland({ ctx, one, two, pale, ink, wall }: Pod, x0: number, x1: number, y: number, sag: number) {
  const at = (t: number): Dot => [mix(x0, x1, t), y + Math.sin(t * Math.PI) * sag];
  curve(ctx, contrastingColor(wall, [pale, ink], 1.5), 0.01, [at(0), at(0.25), at(0.5), at(0.75), at(1)]);
  for (let i = 0; i < 7; i++) {
    const [x, fy] = at((i + 0.5) / 7);
    poly(ctx, [one, two, pale][i % 3], [[x - 0.045, fy], [x + 0.045, fy], [x, fy + 0.1]]);
  }
}

type Scene = (pod: Pod) => void;

// ── One cell ────────────────────────────────────────────────────────────────

const reading: Scene = (pod) => {
  const look = guest(pod, LEAN, -0.02, pod.bed, 0.62, 1, pod.rand);
  book(pod, 0.07, pod.bed - 0.21, 0.075, contrastingColor(look.top, [pod.one, pod.two, pod.ink], 1.4));
};

/** The scarf has grown out of the pod and hangs down over the next one. */
const knitting: Scene = (pod) => {
  const { ctx, bed, one, two, pale, ink, wall } = pod;
  guest(pod, SIT, -0.14, bed, 0.64, 1, pod.rand);
  const wool = contrastingColor(wall, [one, two, pale], 1.4);
  for (let i = 0; i < 6; i++) poly(ctx, i % 2 ? wool : pale, [[0.0 + i * 0.045, bed - 0.16 + i * 0.02], [0.045 + i * 0.045, bed - 0.14 + i * 0.02], [0.045 + i * 0.045, bed - 0.02 + i * 0.008], [0.0 + i * 0.045, bed - 0.04 + i * 0.008]]);
  for (const lean of [0.05, -0.02]) line(ctx, contrastingColor(wall, [ink, pale], 2), 0.012, [[-0.05, bed - 0.27 + lean], [0.09, bed - 0.13 - lean]]);
  for (const [x, r] of [[0.24, 0.075], [0.13, 0.055]]) {
    disc(ctx, wool, x, bed - r, r);
    for (const turn of [0.3, 1.4]) curve(ctx, lerpColor(wool, ink, 0.35), 0.009, [[x - Math.cos(turn) * r * 0.8, bed - r - Math.sin(turn) * r * 0.8], [x + 0.012, bed - r + 0.012], [x + Math.cos(turn) * r * 0.8, bed - r + Math.sin(turn) * r * 0.8]]);
  }
  pod.over(() => {
    const at = (n: number): Dot => [0.1 + Math.sin(n * 0.42) * 0.03, bed + 0.02 + (n / 14) * 0.62];
    for (let i = 0; i < 14; i++) {
      const [[x0, y0], [x1, y1]] = [at(i), at(i + 1.05)];
      poly(ctx, Math.floor(i / 2) % 2 ? pale : wool, [[x0 - 0.075, y0], [x0 + 0.075, y0], [x1 + 0.075, y1], [x1 - 0.075, y1]]);
    }
  });
};

const noodles: Scene = (pod) => {
  const { ctx, bed, one, two, pale, ink, wall } = pod;
  guest(pod, SIT, -0.12, bed, 0.66, 1, pod.rand);
  const bowl = contrastingColor(wall, [one, two, pale], 1.4);
  ctx.fillStyle = bowl;
  ctx.beginPath();
  ctx.arc(0.09, bed - 0.19, 0.1, 0, Math.PI);
  ctx.fill();
  for (let i = 0; i < 5; i++) curve(ctx, pale, 0.012, [[0.02 + i * 0.03, bed - 0.19], [0.035 + i * 0.022, bed - 0.27], [0.0 + i * 0.012, bed - 0.33]]);
  line(ctx, ink, 0.01, [[0.04, bed - 0.3], [0.2, bed - 0.38]]);
  line(ctx, ink, 0.01, [[0.02, bed - 0.28], [0.2, bed - 0.33]]);
  for (const x of [0.12, 0.19]) curve(ctx, withAlpha(pale, 0.6), 0.018, [[x, bed - 0.42], [x + 0.03, bed - 0.48], [x - 0.02, bed - 0.55], [x + 0.02, bed - 0.62]]);
};

const strumming: Scene = (pod) => {
  const { ctx, bed, wall, pale, ink } = pod;
  guest(pod, SIT, -0.08, bed, 0.66, 1, pod.rand);
  const wood = contrastingColor(wall, [pod.rich ? pod.hue(28) : pod.one, pod.two, pale], 1.5);
  ctx.save();
  ctx.translate(-0.01, bed - 0.17);
  ctx.rotate(-0.42);
  disc(ctx, wood, -0.03, 0, 0.085, 0.075);
  disc(ctx, wood, 0.06, 0, 0.062, 0.056);
  rect(ctx, lerpColor(wood, ink, 0.45), 0.08, -0.014, 0.2, 0.028);
  rect(ctx, lerpColor(wood, ink, 0.45), 0.27, -0.026, 0.06, 0.052, 0.01);
  disc(ctx, lerpColor(wood, ink, 0.65), 0.012, 0, 0.026);
  ctx.restore();
  for (const [x, y] of [[0.2, bed - 0.5], [0.3, bed - 0.38], [0.06, bed - 0.58]]) {
    disc(ctx, pale, x, y, 0.024, 0.018, -0.4);
    line(ctx, pale, 0.01, [[x + 0.02, y], [x + 0.02, y - 0.085], [x + 0.06, y - 0.07]]);
  }
};

const jungle: Scene = (pod) => {
  const { ctx, bed, a, wall, one, two, ink, pale } = pod;
  const leaf = contrastingColor(wall, [pod.hue(130), lerpColor(pod.hue(130), ink, 0.4), pale], 1.4);
  for (const [x, turn, long] of [[-a * 0.9, 0.9, 0.42], [-a * 0.7, 0.35, 0.5], [a * 0.95, -1.0, 0.45], [a * 0.8, -0.4, 0.55], [a * 0.6, -0.1, 0.4]]) {
    ctx.save();
    ctx.translate(x, bed);
    ctx.rotate(turn);
    ctx.fillStyle = turn > 0 ? leaf : lerpColor(leaf, ink, 0.2);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(-0.13, -long * 0.6, 0, -long);
    ctx.quadraticCurveTo(0.13, -long * 0.6, 0, 0);
    ctx.fill();
    line(ctx, lerpColor(leaf, pale, 0.35), 0.009, [[0, 0], [0, -long * 0.9]]);
    ctx.restore();
  }
  guest(pod, SIT, -0.14, bed, 0.62, 1, pod.rand);
  poly(ctx, one, [[0.1, bed - 0.12], [0.28, bed - 0.12], [0.25, bed], [0.13, bed]]);
  for (const [dx, dy] of [[0.14, -0.26], [0.24, -0.27], [0.19, -0.34]]) {
    line(ctx, leaf, 0.012, [[0.19, bed - 0.11], [dx, bed + dy]]);
    for (let k = 0; k < 5; k++) disc(ctx, two, dx + Math.cos((k / 5) * TAU) * 0.024, bed + dy + Math.sin((k / 5) * TAU) * 0.024, 0.018);
    disc(ctx, pale, dx, bed + dy, 0.016);
  }
};

const stargazing: Scene = (pod) => {
  const { ctx, bed, one, two, pale, ink, wall, lamp } = pod;
  for (const [x, y, r] of [[0.2, -0.24, 0.034], [0.02, -0.29, 0.022], [-0.22, -0.2, 0.026], [0.28, -0.08, 0.02]]) {
    ctx.fillStyle = lamp;
    ctx.beginPath();
    for (let k = 0; k < 10; k++) ctx.lineTo(x + Math.cos((k / 10) * TAU - Math.PI / 2) * r * (k % 2 ? 0.42 : 1), y + Math.sin((k / 10) * TAU - Math.PI / 2) * r * (k % 2 ? 0.42 : 1));
    ctx.fill();
  }
  guest(pod, SIT, -0.18, bed, 0.64, 1, pod.rand);
  const leg = contrastingColor(wall, [ink, pale], 1.8);
  for (const dx of [-0.08, 0, 0.08]) line(ctx, leg, 0.013, [[0.13, bed - 0.22], [0.13 + dx, bed]]);
  ctx.save();
  ctx.translate(0.12, bed - 0.27);
  ctx.rotate(-0.5);
  rect(ctx, one, -0.15, -0.034, 0.2, 0.068, 0.012);
  rect(ctx, two, 0.04, -0.046, 0.18, 0.092, 0.014);
  rect(ctx, pale, 0.2, -0.054, 0.028, 0.108, 0.01);
  ctx.restore();
};

const dozing: Scene = (pod) => {
  const { ctx, bed, one, pale } = pod;
  // Curled up, with only a tuft of hair and a teddy to be seen
  const look = dress(pod, pod.wall, pod.rand);
  rect(ctx, pale, -0.33, bed - 0.15, 0.32, 0.16, 0.07);
  ctx.save();
  ctx.translate(-0.14, bed - 0.17);
  ctx.rotate(-1.1);
  drawHead(ctx, look, true);
  ctx.restore();
  shape(ctx, one, [[-0.06, bed + 0.02], [-0.07, bed - 0.16], [0.06, bed - 0.27], [0.22, bed - 0.3], [0.34, bed - 0.16], [0.34, bed + 0.02]]);
  ctx.strokeStyle = lerpColor(one, pod.ink, 0.22);
  ctx.lineWidth = 0.014;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(0.02, bed - 0.1);
  ctx.quadraticCurveTo(0.14, bed - 0.2, 0.24, bed - 0.12);
  ctx.moveTo(0.1, bed - 0.02);
  ctx.quadraticCurveTo(0.2, bed - 0.1, 0.3, bed - 0.04);
  ctx.stroke();
};

const catNap: Scene = (pod) => {
  const { ctx, bed, one, two } = pod;
  const [roll, second] = rolls(pod.rand, 2);
  disc(ctx, one, 0, bed - 0.045, 0.3, 0.08);
  disc(ctx, lerpColor(one, pod.ink, 0.25), 0, bed - 0.065, 0.24, 0.05);
  kitten(pod, 0, bed - 0.03, 0.42, roll < 0.5 ? 1 : -1, 'sleep', roll);
  disc(ctx, two, -0.24, bed - 0.3, 0.035);
  line(ctx, two, 0.008, [[-0.24, bed - 0.3], [-0.24, -0.4]]);
  if (second < 0.6) kitten(pod, 0.16, bed - 0.02, 0.24, -1, 'sit', second);
};

const gaming: Scene = (pod) => {
  const { ctx, bed, ink, pale, one, two } = pod;
  const screen = lerpColor(pale, two, 0.3);
  poly(ctx, withAlpha(pale, 0.22), [[0.27, bed - 0.42], [0.27, bed - 0.12], [-0.2, bed - 0.02], [-0.2, bed - 0.6]]);
  guest(pod, SIT, -0.16, bed, 0.64, 1, pod.rand);
  rect(ctx, one, -0.02, bed - 0.2, 0.1, 0.05, 0.02);
  rect(ctx, ink, 0.2, bed - 0.46, 0.15, 0.36, 0.02);
  rect(ctx, screen, 0.215, bed - 0.44, 0.09, 0.32, 0.01);
  rect(ctx, one, 0.225, bed - 0.22, 0.03, 0.03);
  rect(ctx, one, 0.262, bed - 0.32, 0.03, 0.03);
  disc(ctx, ink, 0.25, bed - 0.38, 0.015);
};

const SMALL_AWAKE: readonly Scene[] = [reading, knitting, noodles, strumming, jungle, stargazing, gaming, catNap];
const SMALL_ASLEEP: readonly Scene[] = [dozing, dozing, catNap];

// ── Two cells wide ──────────────────────────────────────────────────────────

const night: Scene = (pod) => {
  const { ctx, bed, a, lamp, one, two } = pod;
  const [side, kind] = rolls(pod.rand, 2);
  const face = side < 0.5 ? 1 : -1;
  sleeper(pod, -face * (a - 0.32), a * 1.62, face, pod.rand, 0.2 + kind * 0.4);
  if (kind < 0.4) kitten(pod, face * a * 0.42, bed - 0.19, 0.2, face, 'sleep', side);
  // Mobile with moon and stars
  const x = -face * a * 0.3;
  line(ctx, lamp, 0.009, [[x - 0.16, -0.27], [x + 0.16, -0.27]]);
  for (const [i, dx] of [-0.15, 0, 0.15].entries()) {
    line(ctx, lamp, 0.006, [[x + dx, -0.27], [x + dx, -0.2 + (i % 2) * 0.05]]);
    disc(ctx, [one, lamp, two][i], x + dx, -0.18 + (i % 2) * 0.05, 0.034);
  }
};

const tooTall: Scene = (pod) => {
  const { ctx, bed, a, pale, one, two } = pod;
  const look = dress(pod, pod.wall, pod.rand);
  rect(ctx, pale, -a + 0.02, bed - 0.15, 0.32, 0.15, 0.06);
  line(ctx, look.top, 0.19, [[-a + 0.36, bed - 0.1], [-a + 0.86, bed - 0.09]]);
  line(ctx, look.low, 0.12, [[-a + 0.92, bed - 0.09], [a + 0.1, bed - 0.08]]);
  line(ctx, look.top, 0.065, [[-a + 0.42, bed - 0.14], [-a + 0.62, bed - 0.24], [-a + 0.78, bed - 0.16]]);
  disc(ctx, look.skin, -a + 0.8, bed - 0.16, 0.034);
  ctx.save();
  ctx.translate(-a + 0.21, bed - 0.16);
  ctx.rotate(-1.2);
  drawHead(ctx, look);
  ctx.restore();
  // The feet do not fit in
  pod.over(() => {
    const [x, y] = [a - 0.12, bed - 0.08];
    line(ctx, look.low, 0.115, [[x, y], [x + 0.3, y + 0.02]]);
    for (const [dy, c] of [[-0.03, one], [0.075, two]] as const) {
      line(ctx, c, 0.085, [[x + 0.24, y + dy], [x + 0.42, y + dy + 0.02]]);
      line(ctx, c, 0.08, [[x + 0.42, y + dy + 0.02], [x + 0.44, y + dy - 0.1]]);
      line(ctx, pale, 0.03, [[x + 0.32, y + dy - 0.035], [x + 0.32, y + dy + 0.05]], 'butt');
    }
  });
};

const sharedBed: Scene = (pod) => {
  const { ctx, bed, a, one, two, ink, pale, wall } = pod;
  // The dog has the whole bed, its person the edge
  const coat = contrastingColor(wall, [pod.rich ? pod.hue(30) : pale, pale, ink], 1.5);
  const dark = contrastingColor(coat, [ink, pale], 2.5);
  guest(pod, SIT, -a + 0.2, bed, 0.62, 1, pod.rand);
  shape(ctx, one, [[-0.3, bed + 0.02], [-0.3, bed - 0.07], [0.2, bed - 0.1], [a - 0.06, bed - 0.08], [a - 0.04, bed + 0.02]]);
  ctx.fillStyle = coat;
  ctx.beginPath();
  ctx.ellipse(0.28, bed - 0.16, 0.36, 0.13, 0, 0, TAU);
  ctx.fill();
  curve(ctx, coat, 0.055, [[0.58, bed - 0.16], [0.7, bed - 0.22], [0.72, bed - 0.34]]);
  for (const [x, dx] of [[0.02, -0.12], [0.16, 0.04], [0.44, 0.02], [0.54, 0.12]]) curve(ctx, coat, 0.06, [[x, bed - 0.24], [x + dx * 0.5, bed - 0.36], [x + dx, bed - 0.42]]);
  disc(ctx, coat, -0.14, bed - 0.16, 0.12, 0.1);
  rect(ctx, coat, -0.34, bed - 0.17, 0.18, 0.09, 0.04);
  disc(ctx, dark, -0.33, bed - 0.14, 0.025);
  curve(ctx, dark, 0.012, [[-0.2, bed - 0.19], [-0.17, bed - 0.17], [-0.14, bed - 0.19]]);
  shape(ctx, lerpColor(coat, ink, 0.35), [[-0.1, bed - 0.24], [-0.02, bed - 0.16], [-0.03, bed - 0.04], [-0.09, bed - 0.06]]);
  disc(ctx, two, 0.28, bed - 0.12, 0.18, 0.06);
};

const railway: Scene = (pod) => {
  const { ctx, bed, a, one, two, pale, ink, wall } = pod;
  const wood = contrastingColor(wall, [ink, pale], 1.6);
  guest(pod, BELLY, -0.02, bed, 0.72, 1, pod.rand);
  // A toy train on its bridge
  const x = 0.42;
  rect(ctx, wood, 0.2, bed - 0.12, a - 0.24, 0.02);
  for (let i = 0; i < 4; i++) rect(ctx, wood, 0.24 + i * 0.16, bed - 0.12, 0.018, 0.12);
  rect(ctx, one, x, bed - 0.24, 0.14, 0.09, 0.02);
  rect(ctx, one, x, bed - 0.31, 0.06, 0.09, 0.01);
  rect(ctx, two, x + 0.1, bed - 0.3, 0.022, 0.07);
  for (const [i, c] of [two, pale].entries()) rect(ctx, c, x - 0.13 - i * 0.12, bed - 0.21, 0.1, 0.06, 0.01);
  for (const dx of [-0.22, -0.18, -0.11, -0.06, 0.03, 0.1]) disc(ctx, ink, x + dx, bed - 0.14, 0.02);
  for (const [dx, dy, r] of [[0.12, 0.36, 0.028], [0.17, 0.42, 0.038], [0.25, 0.46, 0.05]]) disc(ctx, withAlpha(pale, 0.75), x + dx, bed - dy, r);
};

const feast: Scene = (pod) => {
  const { ctx, bed, one, two, pale, ink, wall } = pod;
  guest(pod, TOAST, -0.5, bed, 0.64, 1, forkRand(pod.rand));
  guest(pod, SIT, 0.5, bed, 0.64, -1, forkRand(pod.rand));
  const tray = contrastingColor(wall, [ink, pale], 1.6);
  rect(ctx, tray, -0.24, bed - 0.1, 0.48, 0.03, 0.01);
  for (const dx of [-0.2, 0.17]) rect(ctx, tray, dx, bed - 0.08, 0.03, 0.08);
  rect(ctx, one, -0.045, bed - 0.25, 0.09, 0.15, 0.03);
  rect(ctx, pale, -0.02, bed - 0.3, 0.04, 0.06, 0.01);
  for (const side of [-1, 1]) {
    ctx.fillStyle = side < 0 ? two : pale;
    ctx.beginPath();
    ctx.arc(side * 0.14, bed - 0.15, 0.05, 0, Math.PI);
    ctx.fill();
  }
  rect(ctx, pale, -0.3, bed - 0.38, 0.035, 0.05, 0.008);
};

const WIDE_AWAKE: readonly Scene[] = [tooTall, railway, feast, sharedBed];
const WIDE_ASLEEP: readonly Scene[] = [night, sharedBed, night];

// ── Two by two cells ────────────────────────────────────────────────────────

const pillowFight: Scene = (pod) => {
  const { ctx, bed, a, b, one, two, pale } = pod;
  const [turn] = rolls(pod.rand, 1);
  const pillow = (x: number, y: number, s: number, angle: number, color: string) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.scale(s, s);
    shape(ctx, color, [[-0.5, -0.36], [0, -0.3], [0.5, -0.36], [0.44, 0], [0.5, 0.36], [0, 0.3], [-0.5, 0.36], [-0.44, 0]]);
    curve(ctx, lerpColor(color, pod.ink, 0.22), 0.04, [[-0.3, -0.12], [-0.12, 0], [-0.26, 0.14]]);
    ctx.restore();
  };
  guest(pod, LUNGE, -0.42, bed, 0.84, 1, forkRand(pod.rand));
  guest(pod, JUMP, 0.4, bed - 0.16, 0.84, -1, forkRand(pod.rand));
  pillow(0.03, bed - 0.58, 0.3, 0.5, pale);
  pillow(0.1, bed - 1.02, 0.3, -0.7, one);
  pillow(-0.62, bed - 0.05, 0.26, 0.1, two);
  for (let i = 0; i < 22; i++) {
    const [x, y, spin] = rolls(pod.rand, 3);
    const [fx, fy] = [(x - 0.5) * a * 1.7, -b * 0.85 + y * (bed + b * 0.8)];
    ctx.save();
    ctx.translate(fx, fy);
    ctx.rotate(spin * TAU + turn);
    ctx.fillStyle = pale;
    ctx.beginPath();
    ctx.moveTo(-0.04, 0);
    ctx.quadraticCurveTo(0, -0.026, 0.04, 0.0);
    ctx.quadraticCurveTo(0, 0.018, -0.04, 0);
    ctx.fill();
    ctx.restore();
  }
};

const catParty: Scene = (pod) => {
  const { ctx, bed, a, b, one, two, pale, lamp, wall } = pod;
  garland(pod, -a * 0.86, a * 0.86, -b * 0.6, 0.12);
  const [first] = rolls(pod.rand, 1);
  kitten(pod, -0.52, bed, 0.5, 1, 'sit', first, one);
  kitten(pod, 0.54, bed, 0.48, -1, 'sit', (first + 0.36) % 1, two);
  kitten(pod, -0.06, bed - 0.3, 0.42, 1, 'sit', (first + 0.7) % 1, lamp);
  // Cake, right in front of the guest of honour
  const cake = contrastingColor(wall, [pale, one], 1.3);
  rect(ctx, one, -0.24, bed - 0.16, 0.44, 0.16, 0.03);
  rect(ctx, cake, -0.17, bed - 0.29, 0.3, 0.14, 0.03);
  ctx.fillStyle = cake;
  ctx.beginPath();
  for (let i = 0; i < 5; i++) ctx.arc(-0.2 + i * 0.09, bed - 0.15, 0.045, 0, Math.PI);
  ctx.fill();
  for (let i = 0; i < 3; i++) {
    rect(ctx, two, -0.11 + i * 0.08, bed - 0.37, 0.018, 0.08);
    disc(ctx, lamp, -0.101 + i * 0.08, bed - 0.4, 0.014, 0.024);
  }
  for (const [x, y, c] of [[-0.62, -0.36, two], [0.6, -0.4, one], [0.42, -0.55, pale]] as const) {
    curve(ctx, contrastingColor(wall, [pale, pod.ink], 1.4), 0.007, [[x, y], [x + 0.03, y + 0.2], [x - 0.02, y + 0.42]]);
    disc(ctx, c, x, y, 0.09, 0.11);
    disc(ctx, withAlpha(pale, 0.6), x - 0.03, y - 0.04, 0.02, 0.03);
  }
  for (let i = 0; i < 16; i++) {
    const [x, y, tone] = rolls(pod.rand, 3);
    rect(ctx, pick([one, two, pale, lamp], tone), (x - 0.5) * a * 1.6, -b * 0.7 + y * b * 1.1, 0.03, 0.018, 0.004);
  }
};

const astronaut: Scene = (pod) => {
  const { ctx, a, b, bed, one, two, pale, ink, lamp, wall } = pod;
  const [turn] = rolls(pod.rand, 1);
  for (let i = 0; i < 18; i++) {
    const [x, y, r] = rolls(pod.rand, 3);
    disc(ctx, lamp, (x - 0.5) * a * 1.8, (y - 0.55) * b * 1.7, 0.008 + r * 0.012);
  }
  disc(ctx, one, a * 0.52, -b * 0.42, 0.2);
  ctx.strokeStyle = two;
  ctx.lineWidth = 0.035;
  ctx.beginPath();
  ctx.ellipse(a * 0.52, -b * 0.42, 0.32, 0.08, -0.35, -0.35, Math.PI + 0.35);
  ctx.stroke();
  curve(ctx, two, 0.022, [[-a * 0.95, bed - 0.1], [-0.5, 0.2], [-0.42, -0.12], [-0.16, 0.06]]);
  const suit = contrastingColor(wall, [pale, one], 1.6);
  const shade = lerpColor(suit, ink, 0.2);
  ctx.save();
  ctx.translate(-0.06, 0.02);
  ctx.rotate(-0.45 + turn * 0.5);
  ctx.scale(1.08, 1.08);
  rect(ctx, shade, -0.27, -0.16, 0.2, 0.36, 0.05);
  for (const [points, w] of [[[[-0.06, 0.18], [-0.16, 0.36], [-0.32, 0.42]], 0.13], [[[0.05, 0.18], [0.12, 0.38], [0.04, 0.54]], 0.13], [[[-0.06, -0.08], [-0.26, -0.18], [-0.32, -0.36]], 0.105]] as [Dot[], number][]) line(ctx, shade, w, points);
  rect(ctx, suit, -0.16, -0.17, 0.32, 0.4, 0.1);
  line(ctx, suit, 0.105, [[0.1, -0.08], [0.28, 0.0], [0.38, -0.14]]);
  rect(ctx, two, -0.09, 0.0, 0.18, 0.11, 0.02);
  for (const [i, c] of [one, lamp, pale].entries()) disc(ctx, c, -0.05 + i * 0.05, 0.055, 0.015);
  disc(ctx, one, 0.38, -0.15, 0.055);
  disc(ctx, one, -0.32, -0.37, 0.055);
  disc(ctx, one, -0.34, 0.42, 0.07, 0.055);
  disc(ctx, one, 0.03, 0.56, 0.065, 0.06);
  disc(ctx, suit, 0.02, -0.32, 0.2, 0.19);
  disc(ctx, ink, 0.06, -0.32, 0.15, 0.135);
  const look = dress(pod, ink, pod.rand);
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(0.06, -0.32, 0.135, 0.12, 0, 0, TAU);
  ctx.clip();
  ctx.translate(0.06, -0.29);
  drawHead(ctx, look);
  ctx.restore();
  curve(ctx, withAlpha(pale, 0.7), 0.02, [[-0.04, -0.37], [-0.01, -0.42], [0.05, -0.43]]);
  ctx.restore();
  // Things that float along
  rect(ctx, two, -a * 0.6, -b * 0.5, 0.13, 0.17, 0.02);
  disc(ctx, one, a * 0.62, 0.22, 0.05);
  disc(ctx, one, a * 0.7, 0.18, 0.02);
};

const campfireTale: Scene = (pod) => {
  const { ctx, bed, a, b, one, two, pale, lamp, ink, wall } = pod;
  // Two friends under a blanket tent, a torch and a monstrous shadow
  poly(ctx, one, [[-a * 0.96, bed], [-0.05, -b * 0.82], [0.05, -b * 0.82], [a * 0.96, bed]]);
  for (let i = -2; i < 3; i++) poly(ctx, two, [[i * 0.32 - 0.05, bed], [0, -b * 0.8], [i * 0.32 + 0.05, bed]]);
  poly(ctx, lerpColor(lamp, one, 0.15), [[-a * 0.66, bed], [0, -b * 0.6], [a * 0.66, bed]]);
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(-a * 0.66, bed);
  ctx.lineTo(0, -b * 0.6);
  ctx.lineTo(a * 0.66, bed);
  ctx.clip();
  const shadow = lerpColor(lamp, ink, 0.32);
  shape(ctx, shadow, [[-0.24, bed], [-0.2, -0.05], [-0.24, -0.3], [-0.1, -0.2], [0.06, -0.2], [0.18, -0.32], [0.17, -0.02], [0.26, bed]]);
  ctx.restore();
  const inside: Pod = { ...pod, wall: lamp };
  guest(inside, SIT, -0.4, bed, 0.72, 1, forkRand(pod.rand));
  guest(inside, TOAST, 0.42, bed, 0.72, -1, forkRand(pod.rand));
  rect(ctx, contrastingColor(lamp, [ink, pale], 2), -0.03, bed - 0.13, 0.06, 0.13, 0.015);
  poly(ctx, contrastingColor(lamp, [ink, pale], 2), [[-0.05, bed - 0.19], [0.05, bed - 0.19], [0.03, bed - 0.12], [-0.03, bed - 0.12]]);
  poly(ctx, withAlpha(pale, 0.65), [[-0.045, bed - 0.19], [0.045, bed - 0.19], [0.14, bed - 0.48], [-0.14, bed - 0.48]]);
  garland({ ...pod, wall }, -a * 0.9, a * 0.9, -b * 0.62, 0.02);
};

const bigSleep: Scene = (pod) => {
  const { ctx, bed, a, b, lamp, pale } = pod;
  // One tiny sleeper in the largest bed, moon at the window
  disc(ctx, lerpColor(pod.ink, pod.hue(230), 0.35), 0, -b * 0.34, 0.36);
  disc(ctx, lamp, 0.06, -b * 0.38, 0.17);
  disc(ctx, lerpColor(pod.ink, pod.hue(230), 0.35), 0.14, -b * 0.43, 0.15);
  for (const [x, y] of [[-0.2, -b * 0.5], [-0.12, -b * 0.2], [0.22, -b * 0.2]]) disc(ctx, pale, x, y, 0.014);
  rect(ctx, pale, -0.4, -b * 0.34 - 0.012, 0.8, 0.024);
  rect(ctx, pale, -0.012, -b * 0.34 - 0.36, 0.024, 0.72);
  sleeper(pod, -a * 0.58, a * 1.42, 1, pod.rand, 0.9);
  kitten(pod, a * 0.35, bed - 0.3, 0.26, -1, 'sleep', 0.1);
};

const BIG_AWAKE: readonly Scene[] = [pillowFight, catParty, astronaut, campfireTale];
const BIG_ASLEEP: readonly Scene[] = [bigSleep, astronaut];

// ── Shadow plays on a closed curtain ────────────────────────────────────────

/** A hand that makes a rabbit, about 0.8 high. */
function shadowRabbit(ctx: Ctx, dark: string, lit: string, x: number, y: number, s: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  shape(ctx, dark, [[-0.14, 0.6], [-0.15, 0.3], [-0.22, 0.12], [-0.12, -0.06], [0.08, -0.1], [0.27, 0.02], [0.3, 0.12], [0.16, 0.19], [0.08, 0.3], [0.08, 0.6]]);
  disc(ctx, dark, -0.13, -0.24, 0.055, 0.2, -0.22);
  disc(ctx, dark, 0.02, -0.26, 0.052, 0.2, 0.12);
  disc(ctx, lit, 0.1, 0.02, 0.024);
  ctx.restore();
}

function shadowDinosaur(ctx: Ctx, dark: string, lit: string, x: number, y: number, s: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  shape(ctx, dark, [[-0.42, 0.3], [-0.24, 0.12], [-0.12, -0.02], [0.04, -0.1], [0.14, -0.06], [0.16, 0.12], [0.06, 0.24], [-0.12, 0.26], [-0.26, 0.26]]);
  curve(ctx, dark, 0.14, [[0.04, 0.02], [0.06, -0.12], [0.1, -0.26]]);
  ctx.fillStyle = dark;
  ctx.beginPath();
  ctx.roundRect(0.0, -0.42, 0.36, 0.13, 0.05);
  ctx.roundRect(0.0, -0.33, 0.28, 0.08, 0.03);
  ctx.fill();
  for (const dx of [-0.1, 0.06]) line(ctx, dark, 0.075, [[dx, 0.2], [dx + 0.02, 0.4], [dx + 0.08, 0.4]]);
  line(ctx, dark, 0.035, [[0.14, 0.0], [0.22, 0.05], [0.25, 0.0]]);
  for (const [px, py] of [[-0.05, -0.3], [-0.06, -0.18], [-0.12, -0.06], [-0.23, 0.05], [-0.34, 0.17]]) poly(ctx, dark, [[px, py - 0.05], [px + 0.1, py + 0.02], [px + 0.02, py + 0.08]]);
  disc(ctx, lit, 0.13, -0.36, 0.02);
  ctx.restore();
}

function closedCurtain(pod: Pod, roll: number) {
  const { ctx, a, b, bed, one, lamp, ink, rand } = pod;
  const lit = lerpColor(one, lamp, 0.62);
  rect(ctx, lit, -a - 0.1, -b - 0.1, a * 2 + 0.2, b * 2 + 0.2);
  const dark = lerpColor(one, ink, 0.55);
  const shadow: Look = { skin: dark, hair: dark, top: dark, low: dark, shoe: dark, ink: dark, style: rand() };
  const play = (pose: Pose, x: number, size: number, face: number) => {
    ctx.save();
    ctx.translate(x, bed + 0.06);
    ctx.scale(size * face, size);
    figure(ctx, shadow, pose);
    ctx.restore();
  };
  const big = Math.min(a, b) > 0.6;
  const size = big ? 0.98 : 0.68;
  const cushion = (x: number, y: number, turn: number) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    ctx.scale(size * 0.34, size * 0.34);
    shape(ctx, dark, [[-0.5, -0.36], [0, -0.3], [0.5, -0.36], [0.44, 0], [0.5, 0.36], [0, 0.3], [-0.5, 0.36], [-0.44, 0]]);
    ctx.restore();
  };
  if (a > 0.6 && !big && roll < 0.55) {
    shadowRabbit(ctx, dark, lit, -0.4, 0.02, 0.78);
    shadowDinosaur(ctx, dark, lit, 0.4, 0.02, 0.78);
  } else if (roll < 0.26) shadowRabbit(ctx, dark, lit, -0.02, 0.06, size * 1.15);
  else if (roll < 0.5) shadowDinosaur(ctx, dark, lit, 0.02, 0, size * 1.1);
  else if (roll < 0.76 && a > 0.6) {
    // Pillow fight behind the curtain
    play(LUNGE, -0.4, size, 1);
    play(JUMP, 0.42, size, -1);
    cushion(-0.4 + size * 0.5, bed + 0.06 - size * 0.76, 0.4);
    cushion(0.42 - size * 0.26, bed + 0.06 - size * 1.12, -0.5);
  } else {
    play(SIT, a > 0.6 ? -0.3 : -0.1, size * 1.05, 1);
    ctx.save();
    ctx.translate(a > 0.6 ? 0.42 : 0.2, bed + 0.06);
    ctx.scale(-0.36 * size * 1.4, 0.36 * size * 1.4);
    cat(ctx, dark, dark, dark, 'sit');
    ctx.restore();
  }
  // Folds lie over the picture
  const folds = Math.round(a * 14);
  for (let i = 0; i <= folds; i++) {
    const x = -a - 0.02 + (i / folds) * (a * 2 + 0.04);
    ctx.fillStyle = withAlpha(ink, 0.16);
    ctx.beginPath();
    ctx.moveTo(x, -b);
    ctx.quadraticCurveTo(x + 0.03, 0, x - 0.005, b);
    ctx.lineTo(x + 0.035, b);
    ctx.quadraticCurveTo(x + 0.055, 0, x + 0.025, -b);
    ctx.fill();
  }
  rect(ctx, one, -a, -b, a * 2, 0.075);
}

/** Curtain pushed aside, along the edge of the opening. */
function openCurtain({ ctx, a, b, one, ink }: Pod, side: number) {
  const w = Math.min(0.2, a * 0.34);
  for (let i = 0; i < 3; i++) {
    const x = side * (a + 0.02 - (i * w) / 3);
    ctx.fillStyle = lerpColor(one, ink, 0.1 + (i % 2) * 0.16);
    ctx.beginPath();
    ctx.moveTo(x, -b);
    ctx.lineTo(x - side * w * 0.42, -b);
    ctx.quadraticCurveTo(x - side * w * 0.1, b * 0.2, x - side * w * 0.44, b);
    ctx.lineTo(x, b);
    ctx.fill();
  }
}

/** Blocks of 4 by 2 cells, each filled without gaps: column, row, width, height. */
const PLANS: readonly (readonly (readonly [number, number, number, number])[])[] = [
  [[0, 0, 2, 2], [2, 0, 2, 1], [2, 1, 1, 1], [3, 1, 1, 1]],
  [[0, 0, 2, 1], [2, 0, 1, 1], [3, 0, 1, 1], [0, 1, 1, 1], [1, 1, 2, 1], [3, 1, 1, 1]],
  [[0, 0, 1, 1], [0, 1, 1, 1], [1, 0, 2, 2], [3, 0, 1, 1], [3, 1, 1, 1]],
  [[0, 0, 1, 1], [1, 0, 1, 1], [2, 0, 2, 1], [0, 1, 2, 1], [2, 1, 1, 1], [3, 1, 1, 1]],
];
/** Way for the ladder between two blocks */
const AISLE = 0.36;
const PITCH_X = 4 + AISLE;

// scheme-mode: semantic — bg for the wall, foregrounds for the padded rims, bedding and clothes, the palest tone for shells
export const capsuleHotelPods: PatternGenerator = {
  name: 'capsule-hotel-pods',
  displayName: 'Capsule Hotel Pods',
  description:
    'A wall of round padded sleeping pods, each a tiny world of its own: a reader, a knitter, a cat party, an astronaut, somebody too tall, a pillow fight and shadow plays on closed curtains, with ladders and slippers.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;
    const podSize = getParam(options, paramDefs, 'podSize');
    const bustle = getParam(options, paramDefs, 'bustle');
    const curtains = getParam(options, paramDefs, 'curtains');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const blockAt = forkPlaces(rand);
    const podAt = forkPlaces(rand);
    const aisleAt = forkPlaces(rand);
    const planeAt = forkPlaces(rand);

    const tones = toneSet(bg, fgColors);
    const { pool, rich, ink, pale, hue } = tones;
    const dusk = tones.night;
    const unit = (0.285 * podSize * Math.min(width, height)) / granularity;
    const [slide, lift, deal, turn] = rolls(whole, 4);
    const wall = lerpColor(bg, rich ? relight(hue(205), dusk ? 34 : 70) : pool[0], rich ? (dusk ? 0.35 : 0.62) : 0.24);
    const shell = dusk ? lerpColor(pale, bg, 0.22) : lerpColor(pale, bg, 0.2);
    const lamp = rich ? lerpColor(hue(46), pale, 0.45) : pale;

    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [ox, oy] = [(slide - 0.5) * PITCH_X, (lift - 0.5) * 1.2];
    ctx.translate(ox, oy);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const [left, right, top, bottom] = [-halfW - ox, halfW - ox, -halfH - oy, halfH - oy];

    /** Things that leave their pod are drawn over all pods. */
    const outside: (() => void)[] = [];
    const trace = (a: number, b: number, grow: number) => {
      ctx.beginPath();
      ctx.roundRect(-a - grow, -b - grow, (a + grow) * 2, (b + grow) * 2, Math.min(a, b) * 0.86 + grow);
    };

    const drawPod = (cx: number, cy: number, w: number, h: number, order: number, own: Rand) => {
      const [shut, awake, shade, tone, second, swing] = rolls(own, 6);
      const inside = forkRand(own);
      if (cx + w / 2 < left - 0.4 || cx - w / 2 > right + 0.4 || cy + h / 2 < top - 0.7 || cy - h / 2 > bottom + 0.2) return;
      const [a, b] = [w / 2 - 0.135, h / 2 - 0.135];
      const color = pool[(order * 2 + Math.floor(tone * 2)) % pool.length];
      const others = withoutColor(pool, color);
      const wallColor = rich ? lerpColor(lerpColor(color, pale, dusk ? 0.1 : 0.35), ink, dusk ? 0.4 : 0.1) : lerpColor(bg, pool[0], [0.2, 0.42, 0.66][Math.floor(shade * 3)]);
      const one = contrastingColor(wallColor, [pick(others, second), ...others, pale, ink], 1.45);
      const two = contrastingColor(wallColor, [...withoutColor(others, one).filter((c) => c !== one), pale, ink], 1.3);
      const pod: Pod = { ...tones, ctx, a, b, bed: b * 0.62, wall: wallColor, one, two, lamp, rand: inside,
        over: (draw) => outside.push(() => {
          ctx.save();
          ctx.translate(cx, cy);
          draw();
          ctx.restore();
        }),
      };
      ctx.save();
      ctx.translate(cx, cy);
      // Shell and padded rim
      trace(a, b, 0.125);
      ctx.fillStyle = lerpColor(wall, ink, 0.3);
      ctx.save();
      ctx.translate(0.014, 0.03);
      trace(a, b, 0.118);
      ctx.fill();
      ctx.restore();
      trace(a, b, 0.118);
      ctx.fillStyle = shell;
      ctx.fill();
      const rim = rich ? color : lerpColor(bg, pool[0], 0.72);
      ctx.lineCap = 'butt';
      trace(a, b, 0.042);
      ctx.strokeStyle = lerpColor(rim, ink, 0.35);
      ctx.lineWidth = 0.088;
      ctx.stroke();
      const perimeter = 4 * (a + b) - (8 - TAU) * Math.min(a, b) * 0.86;
      const cushions = Math.max(8, Math.round(perimeter / 0.2));
      const step = (4 * (a + 0.042 + b + 0.042) - (8 - TAU) * (Math.min(a, b) * 0.86 + 0.042)) / cushions;
      ctx.lineCap = 'round';
      ctx.setLineDash([step - 0.086, 0.086]);
      ctx.strokeStyle = rim;
      ctx.lineWidth = 0.076;
      ctx.stroke();
      if (unit > 90) {
        trace(a, b, 0.056);
        ctx.setLineDash([step * 0.4, step * 0.6 + ((TAU - 8) * 0.014 + 8 * 0.014) / cushions]);
        ctx.strokeStyle = lerpColor(rim, pale, 0.42);
        ctx.lineWidth = 0.014;
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // The lit room behind the opening
      ctx.save();
      trace(a, b, 0);
      ctx.clip();
      ctx.fillStyle = lerpColor(wallColor, ink, 0.32);
      ctx.fillRect(-a, -b, a * 2, b * 2);
      ctx.save();
      ctx.translate(0, -b * 0.07);
      trace(a * 0.88, b * 0.84, 0);
      ctx.restore();
      const light = ctx.createRadialGradient(0, -b * 0.8, 0.02, 0, -b * 0.6, Math.hypot(a, b) * 1.1);
      light.addColorStop(0, lerpColor(wallColor, lamp, 0.62));
      light.addColorStop(0.55, lerpColor(wallColor, lamp, 0.2));
      light.addColorStop(1, wallColor);
      ctx.fillStyle = light;
      ctx.fill();
      rect(ctx, lamp, -a * 0.28, -b * 0.93, a * 0.56, 0.04, 0.02);
      // Mattress
      poly(ctx, lerpColor(pale, wallColor, 0.18), [[-a * 0.86, pod.bed - 0.035], [a * 0.86, pod.bed - 0.035], [a * 1.05, b * 0.86], [-a * 1.05, b * 0.86]]);
      rect(ctx, lerpColor(pale, ink, 0.2), -a, b * 0.86, a * 2, b * 0.3);
      const big = w > 1 && h > 1;
      const closed = shut < curtains * (big ? 0.35 : 0.8);
      const list = big ? (awake < bustle ? BIG_AWAKE : BIG_ASLEEP) : w > 1 ? (awake < bustle ? WIDE_AWAKE : WIDE_ASLEEP) : awake < bustle ? SMALL_AWAKE : SMALL_ASLEEP;
      const scene = list[(order * (big ? 1 : 3) + Math.floor(deal * 24)) % list.length];
      if (closed) closedCurtain(pod, (awake * 5) % 1);
      else {
        scene(pod);
        if (swing < 0.55 && !big) openCurtain(pod, swing < 0.28 ? -1 : 1);
      }
      ctx.restore();
      ctx.restore();

      if (closed) return;
      const free = forkRand(own);
      if (w === 1 && swing > 0.8) {
        // Slippers on the edge below the opening
        const pair = contrastingColor(shell, [pick(pool, free()), ink], 1.6);
        outside.push(() => {
          for (const dx of [-0.12, 0.03]) {
            rect(ctx, lerpColor(pair, ink, 0.3), cx + dx, cy + b + 0.062, 0.12, 0.025, 0.012);
            ctx.fillStyle = pair;
            ctx.beginPath();
            ctx.arc(cx + dx + 0.082, cy + b + 0.068, 0.038, Math.PI, TAU);
            ctx.fill();
          }
        });
      }
    };

    const rows: number[] = [];
    for (let row = Math.floor(top / 2) - 1; row * 2 < bottom + 1; row++) rows.push(row);
    const blocks: number[] = [];
    for (let block = Math.floor(left / PITCH_X) - 1; block * PITCH_X < right + 1; block++) blocks.push(block);
    for (const row of rows) {
      for (const block of blocks) {
        const own = blockAt(block, row);
        const [plan, flipX, flipY] = rolls(own, 3);
        // Blocks with a big pod and blocks without one take turns.
        const pieces = PLANS[((((block + row) % 2) + 2) % 2 === 0 ? 0 : 1) + (plan < 0.5 ? 0 : 2)];
        for (const [i, [c, r, w, h]] of pieces.entries()) {
          const x = block * PITCH_X + (flipX < 0.5 ? c : 4 - c - w) + w / 2;
          const y = row * 2 + (flipY < 0.5 ? r : 2 - r - h) + h / 2;
          const order = (((block * 5 + row * 3) * 7 + i + Math.floor(turn * 40)) % 840 + 840) % 840;
          drawPod(x, y, w, h, order, podAt(block, row, i));
        }
        // Small lamps and signs where four round corners meet
        for (let c = 1; c < 4; c++) {
          for (let r = 0; r < 2; r++) {
            const taken = pieces.some(([pc, pr, w, h]) => c > pc && c < pc + w && (flipY < 0.5 ? r : 2 - r) >= pr && (flipY < 0.5 ? r : 2 - r) <= pr + h && r > 0 && h > 1);
            if (taken) continue;
            const [x, y] = [block * PITCH_X + (flipX < 0.5 ? c : 4 - c), row * 2 + r];
            const seam = pieces.every(([pc, , w]) => c <= pc || c >= pc + w);
            if (!seam && r > 0) continue;
            disc(ctx, lerpColor(wall, ink, 0.3), x, y + 0.008, 0.052);
            disc(ctx, (c + r) % 2 ? lamp : shell, x, y, 0.042);
          }
        }
      }
    }

    // ── Ladders between the blocks
    const rung = contrastingColor(wall, [rich ? lerpColor(hue(40), ink, 0.15) : pale, pale, ink], 1.7);
    for (const block of blocks) {
      const x = block * PITCH_X - AISLE / 2;
      if (x < left - 0.4 || x > right + 0.4) continue;
      rect(ctx, lerpColor(wall, ink, 0.14), x - AISLE / 2 + 0.03, top - 0.1, AISLE - 0.06, bottom - top + 0.2);
      const step = 0.2;
      for (let i = Math.floor(top / step); i * step < bottom + step; i++) rect(ctx, lerpColor(rung, ink, 0.18), x - 0.11, i * step, 0.22, 0.028, 0.01);
      for (const side of [-1, 1]) rect(ctx, rung, x + side * 0.115 - 0.019, top - 0.1, 0.038, bottom - top + 0.2);
      for (const row of rows) {
        const own = aisleAt(block, row);
        const [there, high, face] = rolls(own, 3);
        const climber = forkRand(own);
        if (there > bustle * 0.95) continue;
        const y = Math.round((row * 2 + 0.7 + high * 1.1) / step) * step;
        outside.push(() => {
          const look = dress(tones, lerpColor(wall, ink, 0.14), climber);
          ctx.save();
          ctx.translate(x + (face < 0.5 ? -0.04 : 0.04), y);
          ctx.scale(face < 0.5 ? 0.82 : -0.82, 0.82);
          figure(ctx, look, CLIMB);
          ctx.restore();
        });
      }
    }
    for (const draw of outside) draw();

    // ── Paper planes sail from pod to pod
    for (const row of rows) {
      for (const block of blocks) {
        const [there, px, py, face, dip] = rolls(planeAt(block, row), 5);
        if (there > bustle * 0.8) continue;
        const dir = face < 0.5 ? 1 : -1;
        const [x, y] = [(block + px) * PITCH_X, (row + py) * 2];
        const trail = contrastingColor(wall, [pale, ink], 1.4);
        ctx.setLineDash([0.05, 0.05]);
        curve(ctx, trail, 0.016, [[x - dir * 0.95, y + 0.1], [x - dir * 0.7, y + 0.18 + dip * 0.1], [x - dir * 0.4, y + 0.02], [x - dir * 0.12, y + 0.05]], 'butt');
        ctx.setLineDash([]);
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(dir * 0.17, 0.17);
        ctx.rotate(-0.2);
        poly(ctx, lerpColor(pale, ink, 0.3), [[1, -0.1], [-0.5, 0.2], [-0.35, 0.65]]);
        poly(ctx, pale, [[1, -0.1], [-0.95, -0.5], [-0.5, 0.2]]);
        poly(ctx, lerpColor(pale, ink, 0.14), [[1, -0.1], [-0.5, 0.2], [-0.75, 0.5]]);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
