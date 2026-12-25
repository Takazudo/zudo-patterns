import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  createNoise2D,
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
  { type: 'slider', key: 'panelSize', label: 'Panel Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'hills', label: 'Hills', min: 0.25, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'flock', label: 'Flock', min: 0.35, max: 1, step: 0.05, defaultValue: 0.8 },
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
  meadow: string;
  /** Glass without and with sky in it. */
  glass: string;
  sky: string;
  grid: string;
  metal: string;
  wool: string;
  fleece: string;
  face: string;
  wood: string;
  gold: string;
  leaf: string;
  shade: string;
}

// ── Sheep, about 1 long, feet on y = 0, facing right ────────────────────────

const POSES = ['graze', 'look', 'sleep', 'chew', 'leap', 'sit', 'behind', 'call', 'back', 'roll', 'reach', 'lamb'] as const;
type SheepPose = (typeof POSES)[number];

function sheepHead(ctx: Ctx, { face, fleece, pale, ink }: Paint, mood: 'side' | 'front' | 'asleep' | 'call') {
  if (mood === 'front') {
    for (const s of [-1, 1]) disc(ctx, face, s * 0.2, -0.05, 0.1, 0.045, s * 0.3);
    shape(ctx, face, [[-0.12, -0.12], [0, -0.17], [0.12, -0.12], [0.1, 0.08], [0.05, 0.18], [-0.05, 0.18], [-0.1, 0.08]]);
    for (const [x, y, r] of [[-0.08, -0.14, 0.06], [0.01, -0.18, 0.075], [0.09, -0.14, 0.06]]) disc(ctx, fleece, x, y, r);
    for (const s of [-1, 1]) {
      disc(ctx, pale, s * 0.055, -0.01, 0.034, 0.038);
      disc(ctx, ink, s * 0.05, -0.005, 0.017);
    }
    curve(ctx, pale, 0.013, [[-0.035, 0.11], [0, 0.13], [0.035, 0.11]]);
    return;
  }
  shape(ctx, face, [[-0.1, -0.12], [0.04, -0.15], [0.14, -0.06], [0.26, 0.06], [0.24, 0.13], [0.14, 0.13], [0, 0.08], [-0.1, 0.03]]);
  if (mood === 'call') poly(ctx, ink, [[0.14, 0.06], [0.27, 0.05], [0.2, 0.13]]);
  for (const [x, y, r] of [[-0.06, -0.12, 0.07], [0.03, -0.15, 0.06]]) disc(ctx, fleece, x, y, r);
  disc(ctx, face, -0.08, -0.02, 0.1, 0.042, 0.5);
  if (mood === 'side' || mood === 'call') {
    disc(ctx, pale, 0.08, -0.03, 0.032, 0.036);
    disc(ctx, ink, 0.09, -0.028, 0.016);
  } else curve(ctx, pale, 0.014, [[0.05, -0.03], [0.08, -0.012], [0.11, -0.03]]);
}

/** Curly coat: a ring of puffs around a full middle. */
function coat(ctx: Ctx, { wool, fleece }: Paint, x: number, y: number, rx: number, ry: number, turn = 0) {
  place(ctx, x, y, 1, () => {
    const puffs = 11;
    for (const [color, dy, grow] of [[wool, 0.03, 1.02], [fleece, 0, 1]] as const) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.ellipse(0, dy, rx, ry, 0, 0, TAU);
      for (let i = 0; i < puffs; i++) {
        const a = (i / puffs) * TAU;
        const [px, py] = [Math.cos(a) * rx * 0.9, Math.sin(a) * ry * 0.88 + dy];
        ctx.moveTo(px + 0.1 * grow, py);
        ctx.arc(px, py, 0.1 * grow, 0, TAU);
      }
      ctx.fill();
    }
    ctx.strokeStyle = wool;
    ctx.lineWidth = 0.022;
    ctx.lineCap = 'round';
    for (const [px, py] of [[-0.18, -0.06], [0.04, -0.12], [0.16, 0.03], [-0.04, 0.08]]) {
      ctx.beginPath();
      ctx.arc(px * (rx / 0.36), py * (ry / 0.23), 0.045, Math.PI * 0.9, Math.PI * 2.1);
      ctx.stroke();
    }
  }, turn);
}

function sheep(ctx: Ctx, paint: Paint, pose: SheepPose) {
  const { face, ink, leaf, gold } = paint;
  const legs = (list: readonly (readonly [number, number])[], top = -0.3, foot = -0.02) => {
    for (const [i, [x0, x1]] of list.entries()) {
      line(ctx, i < 2 ? lerpColor(face, ink, 0.3) : face, 0.065, [[x0, top], [x1, foot]]);
    }
  };
  const standing: readonly (readonly [number, number])[] = [[-0.16, -0.16], [0.22, 0.22], [-0.24, -0.24], [0.14, 0.14]];
  switch (pose) {
    case 'graze':
      legs(standing);
      place(ctx, 0.42, -0.16, 1, () => sheepHead(ctx, paint, 'side'), 0.75);
      coat(ctx, paint, -0.02, -0.45, 0.36, 0.22);
      for (const [x, y] of [[0.6, -0.06], [0.68, -0.09], [0.54, -0.1]]) line(ctx, leaf, 0.025, [[x, 0], [x + 0.02, y]]);
      break;
    case 'look':
      legs(standing);
      coat(ctx, paint, -0.02, -0.46, 0.36, 0.23);
      place(ctx, 0.34, -0.62, 1.08, () => sheepHead(ctx, paint, 'front'));
      break;
    case 'sleep':
      coat(ctx, paint, -0.05, -0.2, 0.4, 0.2);
      place(ctx, 0.36, -0.12, 1, () => sheepHead(ctx, paint, 'asleep'), 0.2);
      line(ctx, face, 0.06, [[0.1, -0.02], [0.3, -0.01]]);
      for (const [x, y, r] of [[0.52, -0.38, 0.024], [0.6, -0.5, 0.034], [0.72, -0.64, 0.046]]) disc(ctx, paint.pale, x, y, r);
      break;
    case 'chew':
      line(ctx, face, 0.06, [[0.14, -0.03], [0.34, -0.02]]);
      line(ctx, face, 0.06, [[-0.2, -0.02], [-0.02, -0.01]]);
      coat(ctx, paint, -0.05, -0.22, 0.4, 0.21);
      place(ctx, 0.34, -0.42, 1, () => sheepHead(ctx, paint, 'side'));
      line(ctx, leaf, 0.02, [[0.54, -0.34], [0.66, -0.38]]);
      disc(ctx, gold, 0.68, -0.39, 0.035);
      break;
    case 'leap':
      legs([[-0.18, -0.34], [0.2, 0.38], [-0.26, -0.44], [0.12, 0.3]], -0.44, -0.22);
      coat(ctx, paint, -0.02, -0.58, 0.36, 0.21, -0.12);
      place(ctx, 0.4, -0.78, 1, () => sheepHead(ctx, paint, 'side'), -0.15);
      disc(ctx, paint.shade, 0, 0, 0.36, 0.05);
      break;
    case 'sit':
      coat(ctx, paint, 0, -0.38, 0.27, 0.35);
      for (const s of [-1, 1]) {
        line(ctx, face, 0.07, [[s * 0.14, -0.1], [s * 0.32, -0.04]]);
        disc(ctx, ink, s * 0.35, -0.05, 0.045, 0.055);
        line(ctx, face, 0.055, [[s * 0.2, -0.5], [s * 0.12, -0.34]]);
      }
      place(ctx, 0, -0.78, 1.1, () => sheepHead(ctx, paint, 'front'));
      break;
    case 'behind':
      for (const x of [-0.12, 0.12]) line(ctx, face, 0.07, [[x, -0.24], [x, -0.02]]);
      disc(ctx, face, 0, -0.7, 0.11, 0.1);
      for (const s of [-1, 1]) disc(ctx, face, s * 0.17, -0.72, 0.09, 0.04, s * 0.35);
      coat(ctx, paint, 0, -0.42, 0.26, 0.25);
      disc(ctx, paint.wool, 0, -0.4, 0.07, 0.1);
      break;
    case 'call':
      legs(standing);
      coat(ctx, paint, -0.02, -0.46, 0.36, 0.23);
      place(ctx, 0.36, -0.74, 1, () => sheepHead(ctx, paint, 'call'), -0.5);
      for (const r of [0.12, 0.2]) {
        ctx.strokeStyle = paint.pale;
        ctx.lineWidth = 0.022;
        ctx.beginPath();
        ctx.arc(0.58, -0.86, r, -0.95, 0.15);
        ctx.stroke();
      }
      break;
    case 'back':
      legs(standing);
      coat(ctx, paint, -0.02, -0.46, 0.36, 0.23);
      place(ctx, 0.2, -0.7, 1, () => sheepHead(ctx, paint, 'side'), 0.1, -1);
      break;
    case 'roll':
      for (const [x, y, turn] of [[-0.2, -0.5, -0.09], [0.12, -0.56, 0.1], [-0.08, -0.58, 0.08], [0.24, -0.48, 0.1]]) {
        curve(ctx, face, 0.05, [[x, -0.26], [x + turn * 0.3, y * 0.78], [x + turn, y]]);
        line(ctx, ink, 0.055, [[x + turn * 0.9, y + 0.01], [x + turn * 1.15, y - 0.025]]);
      }
      coat(ctx, paint, 0, -0.2, 0.38, 0.2);
      place(ctx, 0.42, -0.14, 1.05, () => sheepHead(ctx, paint, 'side'), -0.35);
      break;
    case 'reach':
      line(ctx, face, 0.07, [[-0.1, -0.24], [-0.14, -0.02]]);
      line(ctx, face, 0.07, [[0.0, -0.24], [0.02, -0.02]]);
      line(ctx, face, 0.055, [[0.16, -0.62], [0.34, -0.58], [0.38, -0.7]]);
      coat(ctx, paint, 0.02, -0.5, 0.33, 0.21, -0.95);
      place(ctx, 0.2, -0.92, 1, () => sheepHead(ctx, paint, 'side'), -0.5);
      break;
    case 'lamb':
      legs(standing);
      coat(ctx, paint, -0.02, -0.46, 0.36, 0.23);
      place(ctx, 0.4, -0.62, 1, () => sheepHead(ctx, paint, 'side'));
      place(ctx, -0.62, 0, 0.56, () => {
        for (const x of [-0.14, 0.14]) line(ctx, face, 0.08, [[x, -0.34], [x, -0.02]]);
        coat(ctx, paint, 0, -0.46, 0.24, 0.19);
        place(ctx, 0.28, -0.62, 1.15, () => sheepHead(ctx, paint, 'side'), 0.1);
      });
      break;
  }
}

// ── People and small scenes, 1 tall ─────────────────────────────────────────

const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], arms: [[[-0.1, -0.6], [-0.08, -0.46]], [[0.12, -0.6], [0.22, -0.5]]], legs: [[[-0.05, -0.23], [-0.07, 0]], [[0.05, -0.23], [0.06, 0]]] };
const PUZZLED: Pose = { hip: [0, -0.46], neck: [0, -0.78], arms: [[[-0.14, -0.62], [-0.04, -0.5]], [[0.17, -0.8], [0.07, -0.93]]], legs: [[[-0.05, -0.23], [-0.08, 0]], [[0.05, -0.23], [0.07, 0]]], nod: -0.25 };
const CLIMB: Pose = { hip: [0, -0.46], neck: [0.05, -0.77], arms: [[[0.14, -0.72], [0.22, -0.84]], [[0.16, -0.62], [0.24, -0.68]]], legs: [[[0.0, -0.22], [0.0, 0]], [[0.14, -0.34], [0.16, -0.16]]], nod: -0.2 };
const SIT: Pose = { hip: [0, -0.05], neck: [-0.03, -0.37], arms: [[[0.08, -0.24], [0.2, -0.26]], [[0.09, -0.2], [0.24, -0.2]]], legs: [[[0.16, -0.16], [0.28, 0]], [[0.18, -0.1], [0.32, 0.01]]] };
const STOOP: Pose = { hip: [-0.08, -0.48], neck: [0.2, -0.6], arms: [[[0.24, -0.42], [0.36, -0.4]], [[0.3, -0.44], [0.42, -0.36]]], legs: [[[-0.1, -0.25], [-0.12, 0]], [[-0.02, -0.25], [0.04, 0]]], nod: 0.4 };
const SLEEP: Pose = { hip: [0.04, -0.03], neck: [-0.28, -0.07], arms: [[[-0.38, -0.16], [-0.44, -0.04]], [[-0.1, -0.13], [0.04, -0.09]]], legs: [[[0.28, -0.05], [0.5, 0.0]], [[0.22, -0.2], [0.36, 0.01]]], nod: -Math.PI / 2 + 0.25 };

function strawHat(ctx: Ctx, [x, y]: Dot, color: string, band: string, nod = 0) {
  place(ctx, x + 0.012, y - 0.045, 1, () => {
    disc(ctx, color, 0, -0.145, 0.18, 0.045);
    rect(ctx, color, -0.085, -0.235, 0.165, 0.095, [0.06, 0.06, 0, 0]);
    rect(ctx, band, -0.085, -0.172, 0.165, 0.03);
  }, nod);
}

function bee(ctx: Ctx, x: number, y: number, size: number, { gold, ink, pale }: Paint, turn = 0) {
  place(ctx, x, y, size, () => {
    disc(ctx, withAlpha(pale, 0.85), -0.1, -0.5, 0.26, 0.4, -0.3);
    disc(ctx, withAlpha(pale, 0.85), 0.24, -0.46, 0.22, 0.36, 0.4);
    disc(ctx, gold, 0, 0, 0.6, 0.4);
    for (const dx of [-0.24, 0.06]) line(ctx, ink, 0.15, [[dx, -0.28], [dx, 0.28]], 'butt');
    disc(ctx, ink, 0.5, -0.04, 0.2, 0.22);
  }, turn);
}

type Scene = (ctx: Ctx, paint: Paint, looks: readonly Look[], bright: string, other: string) => void;

const SCENES: readonly Scene[] = [
  // Beehives and their keeper
  (ctx, paint, looks, bright, other) => {
    const { wood, ink, pale, gold } = paint;
    for (const [i, [x, color]] of ([[-0.6, bright], [-0.12, gold], [0.36, other]] as const).entries()) {
      for (const dx of [-0.14, 0.14]) line(ctx, wood, 0.045, [[x + dx, -0.12], [x + dx, 0]]);
      rect(ctx, color, x - 0.2, -0.5, 0.4, 0.4, 0.02);
      line(ctx, lerpColor(color, ink, 0.3), 0.02, [[x - 0.2, -0.3], [x + 0.2, -0.3]], 'butt');
      rect(ctx, wood, x - 0.24, -0.57, 0.48, 0.08, 0.02);
      rect(ctx, ink, x - 0.09, -0.17, 0.18, 0.035);
      bee(ctx, x + 0.1 - i * 0.08, -0.8 - (i % 2) * 0.16, 0.07, paint, 0.3 - i * 0.4);
    }
    place(ctx, 0.95, 0, 1, () => {
      figure(ctx, { ...looks[0], top: pale, low: pale, style: 0.2 }, STAND);
      strawHat(ctx, STAND.neck, gold, ink);
      rect(ctx, withAlpha(ink, 0.3), -0.09, -0.98, 0.21, 0.2, 0.05);
    }, 0, -1);
    bee(ctx, 0.62, -0.92, 0.07, paint, -0.2);
  },
  // Picnic with a kettle on sun power
  (ctx, paint, looks, bright, other) => {
    const { pale, ink, gold } = paint;
    shape(ctx, bright, [[-0.86, 0.02], [-0.6, -0.14], [0.64, -0.14], [0.88, 0.04], [0.5, 0.12], [-0.5, 0.12]]);
    for (const x of [-0.4, 0, 0.4]) line(ctx, lerpColor(bright, pale, 0.55), 0.05, [[x - 0.06, -0.12], [x + 0.06, 0.1]], 'butt');
    place(ctx, -0.48, 0, 0.95, () => figure(ctx, looks[0], SIT));
    place(ctx, 0.52, 0, 0.95, () => figure(ctx, looks[1], SIT), 0, -1);
    strawHat(ctx, [0.54, -0.35], gold, other);
    rect(ctx, pale, -0.1, -0.22, 0.2, 0.2, 0.05);
    curve(ctx, ink, 0.03, [[-0.08, -0.22], [0, -0.32], [0.08, -0.22]]);
    curve(ctx, ink, 0.02, [[0.08, -0.04], [0.4, 0.09], [0.95, 0.06], [1.2, -0.2]]);
    for (const dx of [0, 0.06]) curve(ctx, withAlpha(pale, 0.8), 0.024, [[dx, -0.36], [dx + 0.05, -0.44], [dx - 0.01, -0.54]]);
  },
  // Haircut
  (ctx, paint, looks, bright) => {
    const { fleece, face, ink, wool, pale } = paint;
    place(ctx, 0.42, 0, 0.9, () => {
      for (const x of [-0.2, 0.18]) line(ctx, face, 0.065, [[x, -0.3], [x, -0.02]]);
      shape(ctx, lerpColor(pale, bright, 0.25), [[-0.34, -0.42], [-0.2, -0.58], [0.16, -0.58], [0.3, -0.44], [0.16, -0.28], [-0.24, -0.28]]);
      disc(ctx, fleece, 0.1, -0.6, 0.13, 0.08);
      place(ctx, 0.36, -0.62, 1, () => sheepHead(ctx, paint, 'front'));
    });
    place(ctx, -0.32, 0, 1, () => figure(ctx, looks[0], STOOP));
    rect(ctx, ink, 0.06, -0.44, 0.16, 0.06, 0.02);
    for (const [x, y, r] of [[0.0, 0.02, 0.12], [0.16, 0.05, 0.1], [-0.12, 0.06, 0.09], [0.3, 0.05, 0.08]]) {
      disc(ctx, wool, x, y + 0.015, r, r * 0.62);
      disc(ctx, fleece, x, y, r, r * 0.6);
    }
  },
  // Dog that thinks it is in charge
  (ctx, { ink, pale, gold }, _, bright) => {
    line(ctx, ink, 0.09, [[-0.26, -0.24], [-0.3, -0.03]]);
    line(ctx, ink, 0.09, [[0.16, -0.3], [0.18, -0.03]]);
    curve(ctx, ink, 0.1, [[-0.36, -0.36], [-0.56, -0.44], [-0.62, -0.62]]);
    disc(ctx, pale, -0.63, -0.65, 0.05);
    shape(ctx, ink, [[-0.42, -0.34], [-0.26, -0.5], [0.1, -0.54], [0.28, -0.5], [0.24, -0.26], [-0.2, -0.22]]);
    shape(ctx, pale, [[0.1, -0.52], [0.28, -0.54], [0.28, -0.26], [0.12, -0.24]]);
    disc(ctx, ink, 0.32, -0.66, 0.16, 0.14);
    shape(ctx, pale, [[0.36, -0.76], [0.4, -0.62], [0.58, -0.6], [0.56, -0.52], [0.34, -0.54]]);
    for (const [x, y] of [[0.2, -0.78], [0.36, -0.8]]) poly(ctx, ink, [[x, y], [x + 0.04, y - 0.16], [x + 0.13, y + 0.02]]);
    disc(ctx, gold, 0.34, -0.68, 0.024);
    disc(ctx, ink, 0.58, -0.6, 0.03);
    line(ctx, bright, 0.055, [[0.18, -0.52], [0.32, -0.49]]);
  },
  // Technician on a ladder with a cable
  (ctx, { wood, ink, gold, pale }, looks, bright) => {
    for (const x of [0.12, 0.34]) line(ctx, wood, 0.035, [[x - 0.06, 0.02], [x + 0.06, -1.2]]);
    for (let y = -0.1; y > -1.15; y -= 0.15) line(ctx, wood, 0.026, [[0.08 - y * 0.1, y], [0.29 - y * 0.1, y]]);
    place(ctx, 0.02, -0.26, 0.95, () => {
      figure(ctx, looks[0], CLIMB);
      ctx.fillStyle = gold;
      ctx.beginPath();
      ctx.ellipse(0.064, -0.93, 0.11, 0.1, -0.2, Math.PI, TAU);
      ctx.fill();
      line(ctx, gold, 0.022, [[-0.05, -0.925], [0.2, -0.95]]);
    });
    rect(ctx, bright, -0.5, -0.2, 0.32, 0.2, 0.03);
    curve(ctx, ink, 0.026, [[-0.44, -0.2], [-0.34, -0.3], [-0.24, -0.2]]);
    ctx.strokeStyle = ink;
    ctx.lineWidth = 0.03;
    for (const r of [0.1, 0.15]) {
      ctx.beginPath();
      ctx.ellipse(-0.72, -0.02, r, r * 0.5, 0, 0, TAU);
      ctx.stroke();
    }
    disc(ctx, pale, -0.34, -0.1, 0.03);
  },
  // Flowers for the sheep's hair
  (ctx, paint, looks, bright, other) => {
    place(ctx, 0.3, 0, 0.95, () => {
      sheep(ctx, paint, 'look');
      for (let i = 0; i < 6; i++) disc(ctx, [bright, paint.gold, other][i % 3], 0.2 + i * 0.056, -0.8 - Math.sin((i / 5) * Math.PI) * 0.05, 0.035);
    });
    place(ctx, -0.36, 0, 0.84, () => {
      figure(ctx, looks[0], STAND);
      for (const [dx, dy, color] of [[0.24, -0.62, bright], [0.3, -0.56, paint.gold], [0.18, -0.6, other]] as const) {
        line(ctx, paint.leaf, 0.018, [[0.23, -0.46], [dx, dy]]);
        disc(ctx, color, dx, dy, 0.04);
      }
    });
  },
];

interface Panel {
  /** Corners: bottom left, bottom right, top right, top left. */
  quad: [Dot, Dot, Dot, Dot];
  size: number;
}
const inside = ([a, b, c, d]: Panel['quad'], u: number, v: number): Dot => between(between(a, b, u), between(d, c, u), v);

// scheme-mode: semantic — meadow, glass and flock are mixed from the palette
export const solarFarmSheep: PatternGenerator = {
  name: 'solar-farm-sheep',
  displayName: 'Solar Farm Sheep',
  description:
    'Rows of solar panels bend over green hills and all turn to the same sun, with sheep grazing and dozing in their shade, beehives, a robot cleaner, a farmer asleep on a panel and one panel that looks the other way.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const panelSize = getParam(options, paramDefs, 'panelSize');
    const hills = getParam(options, paramDefs, 'hills');
    const flock = getParam(options, paramDefs, 'flock');
    const granularity = getParam(options, paramDefs, 'granularity');
    const plan = forkRand(rand);
    const tableAt = forkPlaces(rand);
    const sheepAt = forkPlaces(rand);
    const groundAt = forkPlaces(rand);
    const skyAt = forkPlaces(rand);
    const swell = createNoise2D(forkRand(rand));

    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    const unit = short / Math.min(granularity, Math.max(1, short / 60));

    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue } = tones;
    const one = pool[0];
    const tint = (share: number) => lerpColor(bg, one, share);
    const meadow = rich ? lerpColor(relight(hue(100), night ? 38 : 62, 48), relight(hue(75), night ? 42 : 68, 50), 0.4) : night ? tint(0.3) : tint(0.2);
    const glass = contrastingColor(meadow, [rich ? lerpColor(relight(hue(222), night ? 20 : 27, 58), ink, 0.1) : night ? tint(0.1) : one, lerpColor(one, ink, 0.6), pale], 1.7);
    const skyHigh = rich ? (night ? lerpColor(bg, hue(235), 0.32) : lerpColor(relight(hue(205), 70, 55), pale, 0.08)) : tint(night ? 0.0 : 0.12);
    const skyLow = rich ? (night ? lerpColor(relight(hue(32), 56, 50), bg, 0.3) : lerpColor(relight(hue(45), 90, 60), pale, 0.4)) : tint(night ? 0.2 : 0.02);
    const paint: Paint = {
      ...tones,
      meadow,
      glass,
      sky: rich ? lerpColor(relight(hue(205), night ? 58 : 74, 58), pale, 0.15) : night ? tint(0.7) : tint(0.36),
      grid: rich ? lerpColor(glass, pale, 0.62) : night ? tint(0.85) : lerpColor(bg, pale, 0.3),
      metal: rich ? lerpColor(pale, ink, 0.3) : night ? tint(0.65) : tint(0.6),
      wool: rich ? lerpColor(pale, relight(hue(250), 50, 25), 0.28) : night ? tint(0.62) : tint(0.3),
      fleece: pale,
      face: rich ? lerpColor(ink, hue(20), 0.14) : lerpColor(ink, one, night ? 0 : 0.2),
      wood: rich ? relight(hue(28), night ? 38 : 40) : lerpColor(one, ink, night ? 0.5 : 0.2),
      gold: rich ? hue(46) : night ? pale : lerpColor(bg, pale, 0.4),
      leaf: rich ? lerpColor(hue(120), ink, 0.2) : lerpColor(one, ink, night ? 0.5 : 0),
      shade: withAlpha(rich ? lerpColor(ink, hue(222), 0.35) : night ? bg : one, 0.34),
    };
    const { shade, metal, grid, leaf } = paint;

    // ── One camera: the higher the granularity, the higher it stands
    const horizon = height * mix(0.34, 0.2, clamp((granularity - 1) / 2.4, 0, 1));
    const deep = height - horizon;
    const vanish = width * (0.35 + plan() * 0.3);
    const back = (deep / unit) * 1.45;
    const near = (z: number) => 1 / (1 + z / back);
    const [reliefA, reliefB] = [plan() * 50, plan() * 50];
    /** Height of the land. It evens out in front, so the first row stays in the picture. */
    const land = (x: number, z: number) => hills * (0.34 * swell(x * 0.62 + reliefA, z * 0.42 + reliefB) + 0.12 * swell(x * 1.5 + 9, z * 0.9 + 4)) * clamp(0.35 + z * 0.6, 0.35, 1.15);
    const ground = (x: number, z: number): Dot => [vanish + x * unit * near(z), horizon + deep * near(z) - land(x, z) * unit * near(z)];
    const edges = (z: number): readonly [number, number] => [-vanish / (unit * near(z)) - 0.4, (width - vanish) / (unit * near(z)) + 0.4];

    // ── Sky and the one sun
    const air = ctx.createLinearGradient(0, 0, 0, horizon);
    air.addColorStop(0, skyHigh);
    air.addColorStop(1, skyLow);
    ctx.fillStyle = air;
    ctx.fillRect(0, 0, width, height);
    const [sunX, sunY] = [width * (0.24 + plan() * 0.52), horizon * (0.42 + plan() * 0.08)];
    const sunR = Math.min(unit * 0.085, horizon * 0.2);
    const gold = rich ? lerpColor(hue(46), pale, night ? 0.3 : 0.12) : night ? pale : lerpColor(one, bg, 0.35);
    // A one-hue palette would give a sun in the colour of the sky
    const skyRgb = hexToRgb(skyHigh);
    const stands = hexToRgb(gold).some((value, i) => Math.abs(value - skyRgb[i]) > 45);
    const sunColor = stands ? gold : contrastingColor(skyHigh, [pale, ink], 1.3);
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * TAU + 0.1;
      const far = sunR * (i % 2 ? 1.7 : 2.1);
      poly(ctx, withAlpha(sunColor, 0.55), [[sunX + Math.cos(a - 0.09) * sunR * 1.22, sunY + Math.sin(a - 0.09) * sunR * 1.22], [sunX + Math.cos(a) * far, sunY + Math.sin(a) * far], [sunX + Math.cos(a + 0.09) * sunR * 1.22, sunY + Math.sin(a + 0.09) * sunR * 1.22]]);
    }
    disc(ctx, withAlpha(sunColor, 0.25), sunX, sunY, sunR * 1.5);
    disc(ctx, sunColor, sunX, sunY, sunR);
    const cloud = rich ? lerpColor(skyHigh, pale, night ? 0.3 : 0.85) : night ? tint(0.4) : lerpColor(bg, pale, 0.5);
    for (let row = 0; row * unit * 0.2 < horizon * 0.75; row++) {
      for (let col = 0; col * unit * 0.62 < width + unit * 0.3; col++) {
        const [there, dx, dy, size] = rolls(skyAt(col, row), 4);
        const [x, y, s] = [(col + dx) * unit * 0.62, (row + 0.35 + dy * 0.3) * unit * 0.2, unit * (0.03 + size * 0.03)];
        if (there > 0.46 || Math.hypot(x - sunX, y - sunY) < sunR * 2.4 + s) continue;
        ctx.fillStyle = cloud;
        ctx.beginPath();
        for (const [bx, by, r] of [[-1.5, 0, 0.6], [-0.6, -0.4, 0.95], [0.5, -0.25, 0.8], [1.4, 0.05, 0.5]]) {
          ctx.moveTo(x + (bx + r) * s, y + by * s);
          ctx.arc(x + bx * s, y + by * s, r * s, 0, TAU);
        }
        ctx.rect(x - 1.6 * s, y - 0.1 * s, 3.2 * s, 0.6 * s);
        ctx.fill();
      }
    }

    // ── Rows from the horizon to the viewer: land, panels, flock
    const perTable = 4;
    const panelWide = 0.23 * panelSize;
    const panelHigh = 0.185 * panelSize;
    const post = 0.075;
    const gap = 0.42;
    const table = perTable * panelWide + gap;
    const depths: number[] = [];
    let step = 0.16;
    for (let row = 0; row < 36; row++) {
      depths.push(step);
      if (panelHigh * unit * near(step) < 4 && row > 2) break;
      step += 0.68 * (0.6 + panelSize * 0.4) + step * 0.16;
    }
    const greens = rich
      ? [meadow, lerpColor(meadow, relight(hue(140), night ? 30 : 50, 45), 0.35), lerpColor(meadow, relight(hue(60), night ? 50 : 76, 55), 0.35)]
      : [meadow, lerpColor(meadow, one, 0.1), lerpColor(meadow, bg, 0.22)];
    const blooms = rich ? [pale, paint.gold, hue(350), hue(280)] : [pale, night ? pale : one];
    const deck = Math.floor(plan() * 12);
    const oddX = width * (0.36 + plan() * 0.28);
    const sleepX = width * (0.2 + plan() * 0.6);
    const oddRow = depths.length > 1 ? 1 : 0;

    /** All panels lean towards the sun, so each place in the picture has its own angle. */
    const leanAt = (px: number) => clamp((sunX - px) / Math.max(width * 0.6, unit), -1, 1);
    const drawPanel = (panel: Panel) => {
      const { quad, size } = panel;
      const [mx] = inside(quad, 0.5, 0.5);
      const lean = leanAt(mx);
      const facing = Math.exp(-((lean / 0.42) ** 2));
      poly(ctx, lerpColor(glass, paint.sky, 0.1 + facing * 0.5), quad);
      if (size > 9) {
        // Light slides over the glass with the angle
        const at = 0.34 + lean * 0.7;
        for (const [from, wide, alpha] of [[at, 0.22, 0.42], [at + 0.3, 0.07, 0.32]]) {
          const u = (value: number) => clamp(value, 0, 1);
          const corners: Dot[] = [inside(quad, u(from), 0), inside(quad, u(from + wide), 0), inside(quad, u(from + wide + 0.3), 1), inside(quad, u(from + 0.3), 1)];
          poly(ctx, withAlpha(paint.sky, alpha * (0.6 + facing * 0.6)), corners);
        }
      }
      if (size > 15) {
        const [cols, rows] = size > 46 ? [6, 4] : [4, 3];
        ctx.strokeStyle = withAlpha(grid, size > 46 ? 0.62 : 0.5);
        ctx.lineWidth = Math.max(0.7, size * 0.012);
        ctx.lineCap = 'butt';
        ctx.beginPath();
        for (let i = 1; i < cols; i++) {
          ctx.moveTo(...inside(quad, i / cols, 0));
          ctx.lineTo(...inside(quad, i / cols, 1));
        }
        for (let i = 1; i < rows; i++) {
          ctx.moveTo(...inside(quad, 0, i / rows));
          ctx.lineTo(...inside(quad, 1, i / rows));
        }
        ctx.stroke();
      }
      ctx.strokeStyle = grid;
      ctx.lineWidth = Math.max(0.9, size * 0.032);
      ctx.lineJoin = 'miter';
      ctx.beginPath();
      for (const corner of quad) ctx.lineTo(...corner);
      ctx.closePath();
      ctx.stroke();
      if (facing > 0.93 && size > 24) {
        // Straight into the eyes
        const [gx, gy] = inside(quad, 0.66, 0.7);
        const r = size * 0.24;
        for (let i = 0; i < 4; i++) {
          const a = (i / 4) * Math.PI + 0.2;
          const [dx, dy, w] = [Math.cos(a) * r * (i % 2 ? 0.6 : 1.1), Math.sin(a) * r * (i % 2 ? 0.6 : 1.1), r * 0.09];
          poly(ctx, pale, [[gx + dx, gy + dy], [gx - Math.sin(a) * w, gy + Math.cos(a) * w], [gx - dx, gy - dy], [gx + Math.sin(a) * w, gy - Math.cos(a) * w]]);
        }
        disc(ctx, pale, gx, gy, r * 0.2);
      }
    };

    // Bare hills behind the last row close the gap to the sky
    for (const [k, share] of [0.25, 0.65].entries()) {
      const last = depths[depths.length - 1];
      const y = mix(horizon, ground(0, last * 1.6 + 1)[1], share);
      ctx.fillStyle = lerpColor(greens[k % greens.length], skyLow, 0.62 - k * 0.12);
      ctx.beginPath();
      ctx.moveTo(-4, height);
      const stride = Math.max(4, unit * 0.06);
      for (let x = -4; x <= width + stride; x += stride) ctx.lineTo(x, y - Math.abs(swell((x / unit) * 1.4 + k * 20, 70)) * unit * 0.08 * hills);
      ctx.lineTo(width + stride, height);
      ctx.fill();
    }

    for (const [index, z] of [...depths.entries()].reverse()) {
      const [lo, hi] = edges(z);
      const s = unit * near(z);
      const away = 1 - near(z);
      const fade = (color: string) => (rich || night ? lerpColor(color, skyLow, away * 0.42) : lerpColor(color, bg, away * 0.3));
      // Land in two steps, lighter where it faces the sun
      const behind = index + 1 < depths.length ? depths[index + 1] : z * 1.6 + 1;
      for (const [k, share] of [0.72, 0.34].entries()) {
        const zz = mix(z, behind, share);
        const [l, r] = edges(zz);
        const parts = Math.ceil((width / unit) * 10) + 8;
        const points = Array.from({ length: parts + 1 }, (_, i) => mix(l, r, i / parts));
        const base = fade(greens[(index * 2 + k) % greens.length]);
        const slope = ctx.createLinearGradient(0, 0, width, 0);
        const stops = Math.ceil((width / unit) * 14);
        for (let i = 0; i <= stops; i++) {
          const x = mix(l + 0.4, r - 0.4, i / stops);
          const rise = (land(x + 0.12, zz) - land(x - 0.12, zz)) / 0.24;
          const lit = rise * (ground(x, zz)[0] < sunX ? -1 : 1);
          slope.addColorStop(i / stops, lerpColor(base, lit > 0 ? (rich ? lerpColor(pale, paint.gold, 0.5) : pale) : rich ? leaf : one, clamp(Math.abs(lit) * 0.55, 0, 0.3)));
        }
        ctx.fillStyle = slope;
        ctx.beginPath();
        ctx.moveTo(-4, height + 4);
        for (const x of points) ctx.lineTo(...ground(x, zz));
        ctx.lineTo(width + 4, height + 4);
        ctx.fill();
        // Grass and flowers on this step
        const cell = 0.085;
        if (s * cell < 5) continue;
        for (let c = Math.floor(l / cell); c <= r / cell; c++) {
          const [there, dx, dz, kind, size] = rolls(groundAt(c, index * 2 + k), 5);
          if (there > 0.62) continue;
          const zf = mix(zz, z - 0.25, dz * 0.8);
          const [px, py] = ground((c + dx) * cell, zf);
          if (py > height + 4) continue;
          const f = unit * near(zf);
          if (kind < 0.5) {
            const tuft = fade(lerpColor(meadow, leaf, 0.4));
            const w = Math.max(0.9, f * 0.005);
            line(ctx, tuft, w, [[px - f * 0.009, py - f * 0.018], [px, py], [px + f * 0.002, py - f * 0.026]]);
            line(ctx, tuft, w, [[px, py], [px + f * 0.012, py - f * 0.017]]);
          } else {
            const color = fade(blooms[Math.floor(size * blooms.length)]);
            const tall = f * (0.02 + size * 0.018);
            if (f > 200) line(ctx, fade(leaf), Math.max(0.9, f * 0.004), [[px, py], [px, py - tall]]);
            disc(ctx, color, px, py - tall, Math.max(1, f * 0.0085));
            if (f > 260) disc(ctx, kind < 0.75 ? paint.gold : ink, px, py - tall, f * 0.0032);
          }
        }
      }

      // Tables of panels along the row
      const front: { y: number; draw: () => void }[] = [];
      const busy: number[] = [];
      const shift = (index % 2) * 0.5 + (deck % 4) * 0.13;
      const bodies = s * 0.2;
      for (let t = Math.floor(lo / table - shift) - 1; t <= hi / table - shift + 1; t++) {
        const x0 = (t + shift) * table;
        const own = tableAt(t, index);
        const [what, spot, swap, brightRoll, sceneRoll, there] = rolls(own, 6);
        const looks = [dress(tones, meadow, own), dress(tones, meadow, own)];
        const [ax] = ground(x0, z);
        const [bx] = ground(x0 + table, z);
        if (bx < -s * 0.3 || ax > width + s * 0.3) continue;
        const bright = contrastingColor(meadow, [pick(tones.brights, brightRoll), pick(tones.brights, (brightRoll + 0.4) % 1), ink], 1.6);
        const other = contrastingColor(meadow, [pick(tones.brights, (brightRoll + 0.6) % 1), pale, ink], 1.4);
        const panels: Panel[] = [];
        const feet: Dot[] = [];
        for (let i = 0; i < perTable; i++) {
          const corner = (x: number): [Dot, Dot, Dot] => {
            const [gx, gy] = ground(x, z);
            const lean = leanAt(gx);
            const low: Dot = [gx + lean * s * 0.012, gy - post * s];
            return [[gx, gy], low, [low[0] + lean * panelHigh * s * 0.42, low[1] - panelHigh * s * (0.94 - Math.abs(lean) * 0.16)]];
          };
          const [left, right] = [corner(x0 + (i + 0.02) * panelWide), corner(x0 + (i + 0.98) * panelWide)];
          panels.push({ quad: [left[1], right[1], right[2], left[2]], size: panelWide * s });
          feet.push(between(left[0], right[0], 0.5));
        }
        const [first, last] = [feet[0], feet[perTable - 1]];
        // Shadow on the grass, away from the sun
        const push = -leanAt((first[0] + last[0]) / 2) * s * 0.1;
        ctx.fillStyle = shade;
        ctx.beginPath();
        for (const [i, foot] of feet.entries()) if (i === 0) ctx.lineTo(foot[0] - panelWide * s * 0.5 + push * 0.3, foot[1] - s * 0.03);
        for (const foot of feet) ctx.lineTo(foot[0] + push * 0.3, foot[1] - s * 0.032);
        ctx.lineTo(last[0] + panelWide * s * 0.5 + push * 0.3, last[1] - s * 0.03);
        ctx.lineTo(last[0] + panelWide * s * 0.52 + push, last[1] + s * 0.05);
        for (const foot of [...feet].reverse()) ctx.lineTo(foot[0] + push, foot[1] + s * 0.052);
        ctx.lineTo(first[0] - panelWide * s * 0.48 + push, first[1] + s * 0.05);
        ctx.fill();
        // Posts
        for (const [i, { quad }] of panels.entries()) {
          const top = inside(quad, 0.5, 0.35);
          line(ctx, fade(lerpColor(metal, ink, 0.35)), Math.max(1, s * 0.011), [feet[i], top], 'butt');
          if (s > 150) line(ctx, fade(lerpColor(metal, ink, 0.45)), Math.max(1, s * 0.007), [[feet[i][0] + s * 0.05, feet[i][1]], top], 'butt');
        }
        const middleX = (first[0] + last[0]) / 2;
        const oddOne = index === oddRow && ax <= oddX && bx > oddX ? 1 + Math.floor(swap * 2) : -1;
        const naps = index === 0 && oddOne < 0 && ax <= sleepX && bx > sleepX;
        const role = naps ? 'nap' : what < 0.24 ? 'robot' : what < 0.62 ? 'shade' : what < 0.72 && index > 0 ? 'nap' : what < 0.84 ? 'upstairs' : 'none';
        // Sheep that found the shade lie under the glass
        if (role === 'shade' && bodies > 9 && spot < 0.3 + flock * 0.7) {
          for (const [k, i] of [0, 1, 2].entries()) {
            const foot = feet[(i + Math.floor(swap * 2)) % perTable];
            const pose: SheepPose = k === 1 ? 'chew' : 'sleep';
            if (k < 1 + flock * 2.4) front.push({ y: foot[1] + s * 0.012, draw: () => place(ctx, foot[0], foot[1] + s * 0.022, bodies * (0.92 - k * 0.06), () => sheep(ctx, paint, pose), 0, k % 2 ? -1 : 1) });
          }
        }
        for (const [i, panel] of panels.entries()) {
          if (i !== oddOne) {
            drawPanel({ ...panel });
            continue;
          }
          // This one looks the other way: frame, box and cable
          const [a, b, c, d] = panel.quad;
          const flip = (b[0] - a[0]) * 0.13;
          const quad: Panel['quad'] = [[a[0] + flip, a[1] + s * 0.012], [b[0] - flip * 0.2, b[1] - s * 0.02], [c[0] - (c[0] - b[0]) * 2.4 - flip * 0.2, c[1] - s * 0.03], [d[0] - (d[0] - a[0]) * 2.4 + flip, d[1] + s * 0.02]];
          const plate = contrastingColor(glass, [metal, pale, bg], 2);
          poly(ctx, plate, quad);
          const beam = lerpColor(plate, ink, 0.42);
          for (const v of [0.3, 0.72]) line(ctx, beam, Math.max(1.2, s * 0.012), [inside(quad, 0, v), inside(quad, 1, v)], 'butt');
          for (const u of [0.24, 0.76]) line(ctx, beam, Math.max(1.2, s * 0.012), [inside(quad, u, 0), inside(quad, u, 1)], 'butt');
          const [jx, jy] = inside(quad, 0.5, 0.52);
          rect(ctx, ink, jx - s * 0.018, jy - s * 0.014, s * 0.036, s * 0.028, s * 0.004);
          curve(ctx, ink, Math.max(1, s * 0.006), [[jx, jy + s * 0.01], [jx + s * 0.03, jy + s * 0.07], [jx - s * 0.01, jy + s * 0.12], [feet[i][0], feet[i][1]]]);
          ctx.strokeStyle = pale;
          ctx.lineWidth = Math.max(1, s * 0.008);
          ctx.beginPath();
          for (const corner of quad) ctx.lineTo(...corner);
          ctx.closePath();
          ctx.stroke();
          if (bodies > 9) {
            const [fx, fy] = feet[i];
            busy.push(fx);
            front.push({ y: fy + s * 0.06, draw: () => place(ctx, fx - s * 0.13, fy + s * 0.075, s * 0.165, () => figure(ctx, looks[0], PUZZLED)) });
            front.push({ y: fy + s * 0.07, draw: () => place(ctx, fx + s * 0.13, fy + s * 0.08, bodies, () => sheep(ctx, paint, 'call'), 0, -1) });
          }
        }
        // On top of the glass
        if (bodies > 9) {
          const i = Math.floor(spot * perTable);
          const { quad } = panels[i];
          if (role === 'robot' && i !== oddOne) {
            const clean = inside(quad, 0.5, 0.42);
            const start = inside(panels[Math.max(0, i - 1)].quad, 0.4, 0.42);
            line(ctx, withAlpha(pale, 0.42), panelHigh * s * 0.42, [start, clean], 'butt');
            busy.push(clean[0]);
            place(ctx, clean[0], clean[1] + s * 0.03, s * 0.1, () => {
              for (const x of [-0.3, 0.3]) disc(ctx, ink, x, -0.06, 0.15);
              rect(ctx, bright, -0.46, -0.62, 0.92, 0.5, 0.16);
              rect(ctx, pale, -0.16, -0.5, 0.52, 0.24, 0.1);
              for (const x of [0, 0.2]) disc(ctx, ink, x, -0.38, 0.05, 0.06);
              line(ctx, ink, 0.05, [[-0.2, -0.62], [-0.26, -0.92]]);
              disc(ctx, paint.gold, -0.27, -0.96, 0.08);
              rect(ctx, paint.wood, 0.5, -0.56, 0.12, 0.58, 0.05);
              for (const y of [-0.5, -0.36, -0.22, -0.08]) line(ctx, pale, 0.07, [[0.62, y], [0.78, y]]);
              for (const [x, y, r] of [[0.94, -0.6, 0.07], [1.08, -0.38, 0.05], [0.98, -0.18, 0.06], [1.16, -0.7, 0.04]]) disc(ctx, withAlpha(pale, 0.9), x, y, r);
            });
          } else if (role === 'nap' && i !== oddOne) {
            const at = inside(quad, 0.55, 0.36);
            busy.push(at[0]);
            const angle = Math.atan2(quad[1][1] - quad[0][1], quad[1][0] - quad[0][0]);
            const farmer = { ...looks[1], top: contrastingColor(glass, [bright, pale], 1.8), style: 0.2 };
            place(ctx, at[0], at[1], s * 0.22, () => {
              figure(ctx, farmer, SLEEP, true);
              disc(ctx, paint.gold, -0.44, -0.2, 0.17, 0.07, -0.6);
              disc(ctx, paint.gold, -0.48, -0.25, 0.085, 0.075, -0.6);
              for (const [x, y, r] of [[-0.6, -0.4, 0.028], [-0.52, -0.52, 0.04], [-0.4, -0.66, 0.054]]) disc(ctx, pale, x, y, r);
            }, angle);
          } else if (role === 'upstairs' && spot < flock) {
            const at = inside(quad, 0.5, 0.98);
            place(ctx, at[0], at[1], bodies * 0.86, () => sheep(ctx, paint, swap < 0.5 ? 'look' : 'call'), 0, spot < 0.5 ? 1 : -1);
          }
        }
        // In the gap after the table
        const [gx, gy] = ground(x0 + perTable * panelWide + gap * 0.5, z - 0.05);
        if (bodies > 10 && there < 0.86 && middleX < width + s) {
          const scene = SCENES[(((deck + t * 5 + index * 2) % SCENES.length) + SCENES.length) % SCENES.length];
          front.push({ y: gy + s * 0.01, draw: () => {
            disc(ctx, shade, gx, gy + s * 0.012, s * 0.12, s * 0.016);
            place(ctx, gx, gy + s * 0.012, s * 0.165, () => scene(ctx, paint, looks, bright, other), 0, sceneRoll < 0.5 ? 1 : -1);
          } });
        }
      }

      // The flock in front of the row
      if (bodies > 2.5) {
        const pitch = 0.3;
        for (let c = Math.floor(lo / pitch); c <= hi / pitch; c++) {
          const [there, dx, dz, side, swap, dark] = rolls(sheepAt(c, index), 6);
          if (there > flock * 0.8) continue;
          const zs = z - (0.05 + dz * 0.2) * (index > 0 ? z - depths[index - 1] : 0.9);
          const x = (c + dx) * pitch;
          // Leave room for what happens in the gaps
          const along = (((x / table - shift) % 1) + 1) % 1;
          if (Math.abs(along * table - perTable * panelWide - gap * 0.5) < 0.22) continue;
          const f = unit * near(zs);
          const [px, gy] = ground(x, zs);
          if (busy.some((at) => Math.abs(px - at) < f * 0.25)) continue;
          const py = Math.min(gy, height - f * 0.012);
          const pose = POSES[(((deck + c * 5 + index * 7 + Math.floor(swap * 3)) % POSES.length) + POSES.length) % POSES.length];
          if (bodies <= 7) {
            front.push({ y: py, draw: () => {
              disc(ctx, fade(paint.fleece), px, py - f * 0.09, f * 0.075, f * 0.052);
              disc(ctx, fade(paint.face), px + (side < 0.5 ? 1 : -1) * f * 0.075, py - f * 0.1, f * 0.03);
            } });
            continue;
          }
          const own = dark < 0.09 ? { ...paint, fleece: lerpColor(ink, pale, 0.2), wool: lerpColor(ink, pale, 0.05), face: contrastingColor(ink, [lerpColor(ink, pale, 0.5), pale], 1.6) } : paint;
          front.push({ y: py, draw: () => {
            disc(ctx, shade, px - leanAt(px) * f * 0.03, py, f * 0.09, f * 0.015);
            place(ctx, px, py, f * 0.2, () => sheep(ctx, own, pose), 0, side < 0.5 ? 1 : -1);
          } });
        }
      }
      front.sort((a, b) => a.y - b.y);
      for (const { draw } of front) draw();
    }

    // Bees on their way between the flowers
    for (let i = 0; i < Math.ceil(width / (unit * 0.5)); i++) {
      const [dx, dy, turn, there] = rolls(skyAt(i, 900), 4);
      if (there > 0.7 || unit < 90) continue;
      const [x, y] = [(i + dx) * unit * 0.5, mix(horizon + deep * 0.35, height * 0.94, dy)];
      const trail: Dot[] = Array.from({ length: 6 }, (_, k): Dot => [x - k * unit * 0.018, y + Math.sin(k * 1.3 + turn * 6) * unit * 0.012]);
      for (const [px, py] of trail.slice(1)) disc(ctx, withAlpha(ink, 0.5), px, py, Math.max(0.7, unit * 0.0022));
      bee(ctx, x, y, unit * 0.014, paint, (turn - 0.5) * 0.6);
    }
    ctx.restore();
  },
};
