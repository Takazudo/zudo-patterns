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
  type TossItem,
  type TossTier,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'circleSize', label: 'Circle Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stoneAge', label: 'Stone Age (cracks and moss)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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

/**
 * A tossed layout for things that reach far out of their circle: it also returns
 * what stands up to `pad` units outside the picture. The large motif closest to
 * the middle of the picture moves to `focus`, so every picture has a main one.
 */
function wideToss(rand: Rand, view: { width: number; height: number; unit: number; pad: number; focus: Dot }, tiers: readonly TossTier[], gap = 0.01): TossItem[] {
  const { width, height, unit, focus } = view;
  const pad = view.pad + tiers[0].radius * 2;
  const [w, h] = [width + 2 * pad * unit, height + 2 * pad * unit];
  const items = tossLayout(rand, { width: w, height: h, granularity: Math.min(w, h) / unit, tiers, gap });
  const far = ({ x, y }: TossItem) => Math.hypot(x - w / 2, y - h / 2);
  const main = items.filter((item) => item.tier === 0).reduce<TossItem | undefined>((best, item) => (best && far(best) <= far(item) ? best : item), undefined);
  const [dx, dy] = main ? [width / 2 + focus[0] * unit - main.x, height / 2 + focus[1] * unit - main.y] : [-pad * unit, -pad * unit];
  return items.map((item) => ({ ...item, x: item.x + dx, y: item.y + dy }));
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
const WALK: Pose = { hip: [0, -0.46], neck: [0.04, -0.77], arms: [[[-0.07, -0.6], [-0.12, -0.47]], [[0.14, -0.6], [0.24, -0.52]]], legs: [[[-0.04, -0.23], [-0.17, -0.01]], [[0.09, -0.25], [0.13, 0]]] };
const SIT: Pose = { hip: [0, -0.05], neck: [-0.03, -0.37], arms: [[[0.08, -0.24], [0.2, -0.26]], [[0.09, -0.2], [0.24, -0.2]]], legs: [[[0.16, -0.16], [0.28, 0]], [[0.18, -0.1], [0.32, 0.01]]] };
const POINT: Pose = { hip: [0, -0.46], neck: [0.02, -0.77], arms: [[[-0.12, -0.62], [-0.06, -0.48]], [[0.17, -0.74], [0.32, -0.82]]], legs: [[[-0.05, -0.23], [-0.09, 0]], [[0.06, -0.23], [0.08, 0]]], nod: -0.1 };
const LIE: Pose = { hip: [0.04, -0.03], neck: [-0.28, -0.07], arms: [[[-0.38, -0.16], [-0.44, -0.04]], [[-0.1, -0.13], [0.04, -0.09]]], legs: [[[0.28, -0.05], [0.5, 0.0]], [[0.22, -0.2], [0.36, 0.01]]], nod: -Math.PI / 2 + 0.25 };
const CARRY: Pose = { hip: [0, -0.46], neck: [-0.02, -0.78], arms: [[[0.1, -0.58], [0.24, -0.6]], [[0.12, -0.55], [0.27, -0.56]]], legs: [[[-0.05, -0.23], [-0.12, 0]], [[0.06, -0.24], [0.1, 0]]] };

interface Paint extends Tones {
  moor: string;
  stone: string;
  lit: string;
  dim: string;
  moss: string;
  leaf: string;
  heather: string;
  fleece: string;
  wool: string;
  face: string;
  gold: string;
  wood: string;
  shade: string;
}

// ── Stones: outlines for a stone that is 1 high and 1 wide, foot on y = 0 ────

const OUTLINES: readonly (readonly Dot[])[] = [
  [[-0.5, 0.02], [-0.53, -0.4], [-0.47, -0.84], [-0.28, -1], [0.1, -0.94], [0.4, -0.82], [0.5, -0.45], [0.49, 0.02]],
  [[-0.5, 0.02], [-0.5, -0.38], [-0.37, -0.76], [-0.08, -1], [0.18, -0.86], [0.42, -0.44], [0.5, 0.02]],
  [[-0.5, 0.02], [-0.46, -0.5], [-0.49, -0.9], [-0.24, -1], [-0.02, -0.87], [0.16, -0.74], [0.42, -0.7], [0.52, -0.34], [0.49, 0.02]],
  [[-0.4, 0.02], [-0.46, -0.32], [-0.55, -0.66], [-0.4, -0.95], [0.02, -1.01], [0.42, -0.93], [0.54, -0.62], [0.43, -0.28], [0.4, 0.02]],
  [[-0.5, 0.02], [-0.55, -0.3], [-0.42, -0.66], [-0.3, -0.92], [0.04, -1], [0.3, -0.98], [0.46, -0.7], [0.45, -0.36], [0.53, 0.02]],
];
const BEAM: readonly Dot[] = [[-0.5, 0.02], [-0.49, -0.94], [-0.3, -1], [0.3, -0.99], [0.48, -0.95], [0.5, 0.02]];

interface Stone {
  x: number;
  y: number;
  w: number;
  h: number;
  outline: Dot[];
  lean: number;
  /** Which marks it carries: 0 to 1 each. */
  marks: number[];
  /** Whom it talks to: -1 left, 1 right, 0 nobody. */
  chat: number;
}

function makeStone(rand: Rand, x: number, y: number, w: number, h: number, beam = false): Stone {
  const [kind, tilt, ...marks] = rolls(rand, 10);
  const wobble = forkRand(rand);
  const outline = (beam ? BEAM : pick(OUTLINES, kind)).map(([px, py]): Dot => [(px + (wobble() - 0.5) * (beam ? 0.04 : 0.1)) * w, (py + (py < -0.1 ? (wobble() - 0.5) * (beam ? 0.02 : 0.08) : wobble() * 0)) * h]);
  return { x, y, w, h, outline, lean: (tilt - 0.5) * (beam ? 0.02 : 0.12), marks, chat: 0 };
}

/** Grass blades around the foot of something. */
function tufts(ctx: Ctx, color: string, x: number, y: number, wide: number, tall: number, seed: number) {
  const count = 7;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(0.9, tall * 0.16);
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const px = x + (t - 0.5) * wide;
    const lean = Math.sin(i * 2.4 + seed * 9) * tall * 0.45;
    ctx.moveTo(px, y + tall * 0.12);
    ctx.quadraticCurveTo(px + lean * 0.2, y - tall * 0.5, px + lean, y - tall * (0.55 + 0.45 * Math.abs(Math.sin(i * 1.7 + seed * 5))));
  }
  ctx.stroke();
}

function drawStone(ctx: Ctx, paint: Paint, stone: Stone, age: number, front = true) {
  const { stone: base, lit, dim, moss, ink, pale, leaf } = paint;
  const { x, y, w, h, outline, lean, marks, chat } = stone;
  const [tone, crackRoll, mossRoll, carve, cups, lichen, side] = marks;
  const color = lerpColor(base, tone < 0.5 ? dim : lit, Math.abs(tone - 0.5) * 0.5);
  const trace = () => traceShape(ctx, outline);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(lean);
  ctx.fillStyle = color;
  ctx.beginPath();
  trace();
  ctx.fill();
  within(ctx, trace, () => {
    // The low sun reaches the left side only
    const top = -h;
    shape(ctx, dim, [[w * 0.7, 0], [w * 0.7, top * 1.1], [w * 0.2, top * 1.05], [w * 0.3, top * 0.72], [w * 0.2, top * 0.4], [w * 0.28, 0], [w * 0.4, h * 0.1]]);
    shape(ctx, lit, [[-w * 0.8, h * 0.1], [-w * 0.8, top * 1.15], [w * 0.12, top * 1.12], [-w * 0.12, top * 0.9], [-w * 0.24, top * 0.62], [-w * 0.2, top * 0.34], [-w * 0.32, h * 0.04]]);
    if (h > 24) {
      const fine = Math.max(0.9, h * 0.014);
      // Layers of the rock
      ctx.globalAlpha = 0.5;
      for (const [k, at] of [0.24, 0.5, 0.74].entries()) curve(ctx, dim, fine, [[-w * (0.3 - k * 0.12), top * at], [-w * 0.02, top * (at + 0.03)], [w * 0.2, top * (at - 0.02)]]);
      ctx.globalAlpha = 1;
      if (carve < 0.42) {
        const r = Math.min(w * 0.27, h * 0.2);
        const spiral = Array.from({ length: 22 }, (_, i): Dot => {
          const a = i * 0.62 + tone * 6;
          return [w * 0.02 + Math.cos(a) * r * (i / 21), top * 0.62 + Math.sin(a) * r * (i / 21)];
        });
        if (chat === 0) {
          curve(ctx, lit, Math.max(1, h * 0.022), spiral.map(([px, py]): Dot => [px + h * 0.01, py + h * 0.012]));
          curve(ctx, lerpColor(dim, ink, 0.5), Math.max(1, h * 0.02), spiral);
        }
      } else if (cups < 0.6 && chat === 0) {
        for (const [cx, cy, r] of [[-0.08, 0.7, 0.07], [0.14, 0.6, 0.05], [-0.02, 0.48, 0.055], [0.1, 0.34, 0.04]]) {
          disc(ctx, lit, w * cx + h * 0.008, top * cy + h * 0.012, h * r, h * r * 0.9);
          disc(ctx, lerpColor(dim, ink, 0.4), w * cx, top * cy, h * r, h * r * 0.86);
        }
      }
      if (crackRoll < age && chat === 0) {
        const from = side < 0.5 ? -0.1 : 0.22;
        const crack: Dot[] = [[w * from, top * 1.05], [w * (from + 0.08), top * 0.86], [w * (from - 0.03), top * 0.72], [w * (from + 0.07), top * 0.56]];
        line(ctx, lerpColor(dim, ink, 0.62), Math.max(1, h * 0.02), crack);
        line(ctx, lerpColor(dim, ink, 0.62), Math.max(0.8, h * 0.012), [crack[2], [w * (from - 0.14), top * 0.6]]);
      }
      // Lichen
      for (let i = 0; i < 6; i++) if ((lichen * 7 + i * 0.37) % 1 < age) disc(ctx, i % 2 ? lerpColor(paint.gold, pale, 0.3) : lerpColor(lit, pale, 0.5), w * (Math.sin(i * 2.1 + lichen * 9) * 0.36), top * (0.18 + ((i * 0.31 + lichen) % 1) * 0.72), h * 0.018 * (1 + (i % 3) * 0.4), h * 0.015);
    }
    if (mossRoll < age * 1.25) {
      const deep = h * (0.1 + age * 0.16);
      const cap: Dot[] = [[-w * 0.7, top * 1.2], [w * 0.75, top * 1.2]];
      for (let i = 0; i <= 6; i++) cap.push([w * (0.66 - i * 0.21), top * (side < 0.5 ? 0.98 - i * 0.012 : 0.86 + i * 0.03) + deep * (i % 2 ? 0.25 : 0.95) * (0.7 + 0.3 * Math.sin(i + tone * 8))]);
      shape(ctx, moss, cap);
      if (h > 40) for (let i = 0; i < 5; i++) disc(ctx, lerpColor(moss, pale, 0.35), w * (0.36 - i * 0.17), top * (0.95 - (i % 2) * 0.05), h * 0.012);
    }
    shape(ctx, lerpColor(moss, dim, 0.3), [[-w * 0.7, h * 0.1], [-w * 0.55, -h * 0.05], [-w * 0.2, -h * (0.03 + age * 0.05)], [w * 0.1, -h * 0.04], [w * 0.4, -h * (0.05 + age * 0.09)], [w * 0.7, h * 0.1]]);
  });
  if (chat !== 0 && h > 20) {
    // A sleepy old face that turns to its neighbour
    const fx = chat * w * 0.1;
    const fy = -h * 0.66;
    const mark = lerpColor(dim, ink, 0.72);
    const e = Math.min(w * 0.17, h * 0.1);
    for (const s of [-1, 1]) {
      disc(ctx, pale, fx + s * e * 1.05, fy, e * 0.56, e * 0.5);
      disc(ctx, ink, fx + s * e * 1.05 + chat * e * 0.22, fy + e * 0.02, e * 0.26, e * 0.3);
      ctx.fillStyle = lerpColor(color, dim, 0.4);
      ctx.beginPath();
      ctx.ellipse(fx + s * e * 1.05, fy, e * 0.62, e * 0.56, 0, Math.PI, TAU);
      ctx.fill();
      curve(ctx, moss, e * 0.34, [[fx + s * e * 0.45, fy - e * 0.72], [fx + s * e * 1.05, fy - e * 1.02], [fx + s * e * 1.7, fy - e * 0.72]]);
    }
    shape(ctx, lerpColor(color, lit, 0.5), [[fx - e * 0.12 + chat * e * 0.1, fy + e * 0.1], [fx + chat * e * 0.62, fy + e * 1.02], [fx + chat * e * 0.1, fy + e * 1.2], [fx - chat * e * 0.24, fy + e * 0.9]]);
    if (chat > 0) {
      disc(ctx, mark, fx + chat * e * 0.1, fy + e * 1.9, e * 0.62, e * 0.5);
      disc(ctx, lerpColor(mark, lit, 0.3), fx + chat * e * 0.1, fy + e * 2.16, e * 0.34, e * 0.18);
    }
    else curve(ctx, mark, Math.max(1, e * 0.18), [[fx - e * 0.6, fy + e * 1.65], [fx - e * 0.05, fy + e * 1.95], [fx + e * 0.5, fy + e * 1.7]]);
    for (const [dx, dy, r] of [[-0.86, 2.4, 0.34], [-0.3, 2.78, 0.42], [0.34, 2.8, 0.4], [0.9, 2.4, 0.32]]) disc(ctx, moss, fx + dx * e, fy + dy * e, r * e);
  }
  ctx.restore();
  if (front && h > 14) tufts(ctx, leaf, x, y + h * 0.01, w * 1.1, h * 0.13, tone);
}

// ── Sheep and other company, feet on y = 0, facing right ────────────────────

type SheepPose = 'graze' | 'look' | 'lie' | 'stare';

/** Horned moor sheep, about 1 long. */
function sheep(ctx: Ctx, { fleece, wool, face, ink, pale, stone }: Paint, pose: SheepPose, dab: string) {
  const down = pose === 'lie' ? 0.17 : 0;
  if (pose !== 'lie') for (const [x, tone] of [[-0.2, 0.2], [0.2, 0.2], [-0.27, 0], [0.13, 0]]) line(ctx, lerpColor(face, wool, tone), 0.062, [[x, -0.24], [x + 0.01, -0.02]]);
  const cy = -0.42 + down;
  const puffs = 12;
  for (const [color, dy, grow] of [[wool, 0.035, 1], [fleece, 0, 0.98]] as const) {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i < puffs; i++) {
      const a = (i / puffs) * TAU;
      const [x, y] = [Math.cos(a) * 0.3 * grow - 0.03, cy + dy + Math.sin(a) * 0.17 * grow];
      ctx.moveTo(x + 0.11, y);
      ctx.arc(x, y, 0.11, 0, TAU);
    }
    ctx.ellipse(-0.03, cy + dy, 0.32, 0.2, 0, 0, TAU);
    ctx.fill();
  }
  disc(ctx, dab, -0.2, cy - 0.12, 0.085, 0.065, -0.4);
  for (const [x, y] of [[-0.02, 0.02], [0.12, -0.09], [-0.14, 0.09]]) hoop(ctx, wool, 0.02, x, cy + y, 0.045, 0.045, 0.2, Math.PI * 1.1);
  const horn = lerpColor(stone, pale, 0.45);
  const head = (x: number, y: number, turn: number) => place(ctx, x, y, 1, () => {
    shape(ctx, face, [[-0.1, -0.1], [0.03, -0.12], [0.13, -0.02], [0.24, 0.09], [0.2, 0.17], [0.1, 0.15], [-0.03, 0.09], [-0.11, 0.02]]);
    disc(ctx, pale, 0.07, -0.005, 0.03, 0.034);
    disc(ctx, ink, 0.08, 0, 0.016);
    curve(ctx, horn, 0.055, [[-0.01, -0.09], [-0.13, -0.15], [-0.18, -0.02], [-0.08, 0.06], [-0.01, 0.01]]);
  }, turn);
  if (pose === 'graze') head(0.34, -0.24 + down, 0.62);
  else if (pose === 'stare') {
    shape(ctx, face, [[0.2, -0.7], [0.32, -0.74], [0.44, -0.7], [0.4, -0.52], [0.32, -0.43], [0.24, -0.52]]);
    for (const s of [-1, 1]) {
      disc(ctx, pale, 0.32 + s * 0.052, -0.62, 0.028, 0.034);
      disc(ctx, ink, 0.32 + s * 0.047, -0.615, 0.015);
      curve(ctx, horn, 0.05, [[0.32 + s * 0.07, -0.72], [0.32 + s * 0.2, -0.76], [0.32 + s * 0.23, -0.62], [0.32 + s * 0.15, -0.58]]);
    }
  } else head(0.34, -0.56 + down, 0.06);
}

/** Owl on y = 0, 1 high. */
function owl(ctx: Ctx, body: string, { pale, ink, gold, bg }: Paint, awake: boolean) {
  const wing = lerpColor(body, ink, 0.3);
  shape(ctx, body, [[-0.28, -0.98], [0, -0.9], [0.28, -0.98], [0.34, -0.6], [0.3, -0.2], [0, 0], [-0.3, -0.2], [-0.34, -0.6]]);
  for (const s of [-1, 1]) shape(ctx, wing, [[s * 0.33, -0.62], [s * 0.4, -0.3], [s * 0.2, -0.02], [s * 0.16, -0.36]]);
  for (const [y, n] of [[-0.42, 3], [-0.31, 2], [-0.2, 3]]) for (let i = 0; i < n; i++) hoop(ctx, lerpColor(body, pale, 0.6), 0.025, (i - (n - 1) / 2) * 0.1, y, 0.035, 0.035, 0, Math.PI);
  for (const s of [-1, 1]) {
    disc(ctx, lerpColor(body, pale, 0.75), s * 0.14, -0.7, 0.15);
    if (awake) {
      disc(ctx, gold, s * 0.13, -0.7, 0.085);
      disc(ctx, contrastingColor(gold, [ink, bg], 2), s * 0.12, -0.7, 0.045);
    } else hoop(ctx, ink, 0.03, s * 0.13, -0.72, 0.065, 0.05, 0.1 * Math.PI, 0.9 * Math.PI);
  }
  poly(ctx, gold, [[-0.05, -0.64], [0.05, -0.64], [0, -0.52]]);
}

function dog(ctx: Ctx, color: string, patch: string, ink: string) {
  for (const x of [-0.22, 0.18, -0.15, 0.24]) line(ctx, color, 0.075, [[x, -0.25], [x + 0.01, -0.03]]);
  shape(ctx, color, [[-0.32, -0.42], [0, -0.44], [0.27, -0.46], [0.29, -0.24], [0, -0.21], [-0.3, -0.2]]);
  shape(ctx, patch, [[-0.14, -0.45], [0.08, -0.45], [0.05, -0.3], [-0.1, -0.29]]);
  curve(ctx, color, 0.07, [[-0.3, -0.38], [-0.44, -0.5], [-0.42, -0.66]]);
  shape(ctx, color, [[0.17, -0.46], [0.2, -0.68], [0.36, -0.7], [0.44, -0.58], [0.57, -0.54], [0.55, -0.45], [0.38, -0.43]]);
  shape(ctx, patch, [[0.2, -0.7], [0.28, -0.72], [0.27, -0.52], [0.18, -0.5]]);
  disc(ctx, ink, 0.57, -0.53, 0.03);
  disc(ctx, ink, 0.4, -0.61, 0.022);
}

function hiker(ctx: Ctx, look: Look, pose: Pose, pack: string, trim: string, extras: Extras = {}) {
  const [nx, ny] = pose.neck;
  rect(ctx, pack, nx - 0.24, ny + 0.02, 0.19, 0.28, 0.06);
  rect(ctx, lerpColor(pack, look.ink, 0.28), nx - 0.25, ny + 0.14, 0.09, 0.12, 0.03);
  line(ctx, trim, 0.07, [[nx - 0.23, ny - 0.01], [nx - 0.07, ny - 0.01]]);
  figure(ctx, look, pose, extras);
}

// ── What happens inside a circle. About 2 wide and 1 high, ground on y = 0. ─

interface Kit {
  looks: Look[];
  bright: string;
  other: string;
}
type Scene = (ctx: Ctx, paint: Paint, kit: Kit) => void;

const PICNIC: Scene = (ctx, { pale, wood, gold, ink }, { looks, bright, other }) => {
  // Checked cloth in the slant of the ground
  const at = (u: number, v: number): Dot => [(u - 0.5) * 1.5 + (v - 0.5) * 0.3, (v - 0.5) * 0.56];
  poly(ctx, pale, [at(0, 0), at(1, 0), at(1, 1), at(0, 1)]);
  for (let i = 0; i < 7; i++) for (let j = 0; j < 5; j++) if ((i + j) % 2 === 0) poly(ctx, bright, [at(i / 7, j / 5), at((i + 1) / 7, j / 5), at((i + 1) / 7, (j + 1) / 5), at(i / 7, (j + 1) / 5)]);
  place(ctx, -0.62, -0.08, 0.92, () => figure(ctx, looks[0], SIT, { hat: 'brim', hatColor: gold }));
  place(ctx, 0.62, -0.05, 0.92, () => figure(ctx, looks[1], SIT), 0, -1);
  rect(ctx, wood, -0.12, -0.3, 0.3, 0.2, [0.02, 0.02, 0.06, 0.06]);
  hoop(ctx, wood, 0.03, 0.03, -0.3, 0.12, 0.13, Math.PI, TAU);
  for (const x of [-0.04, 0.04, 0.12]) line(ctx, lerpColor(wood, ink, 0.4), 0.014, [[x, -0.28], [x, -0.12]]);
  disc(ctx, gold, -0.2, 0.08, 0.13, 0.055);
  disc(ctx, other, 0.24, 0.1, 0.05);
  disc(ctx, other, 0.33, 0.12, 0.05);
  rect(ctx, other, 0.06, -0.02, 0.06, 0.16, 0.02);
};

const DANCE: Scene = (ctx, _paint, { looks, bright, other }) => {
  const count = 6;
  const spots = Array.from({ length: count }, (_, i): Dot => [Math.cos((i / count) * TAU + 0.4) * 0.72, Math.sin((i / count) * TAU + 0.4) * 0.3 + 0.1]);
  const order = spots.map((_, i) => i).sort((a, b) => spots[a][1] - spots[b][1]);
  for (const i of order) {
    const [x, y] = spots[i];
    const next = spots[(i + 1) % count];
    const lift = -0.52;
    curve(ctx, looks[i % looks.length].skin, 0.045, [[x, y + lift], [(x + next[0]) / 2, (y + next[1]) / 2 + lift + 0.1], [next[0], next[1] + lift]]);
  }
  for (const i of order) {
    const look = looks[i % looks.length];
    const [x, y] = spots[i];
    const kick: Pose = { hip: [0, -0.46], neck: [0, -0.78], arms: [[[-0.14, -0.66], [-0.24, -0.6]], [[0.14, -0.66], [0.24, -0.6]]], legs: [[[-0.05, -0.23], [-0.07, 0]], i % 2 ? [[0.12, -0.32], [0.22, -0.14]] : [[0.05, -0.23], [0.06, 0]]] };
    place(ctx, x, y, 0.86, () => figure(ctx, { ...look, top: i % 3 === 0 ? bright : i % 3 === 1 ? other : look.top }, kick, i % 2 ? { hat: 'wrap', hatColor: other } : {}), 0, x > 0 ? -1 : 1);
  }
};

const FLOCK: Scene = (ctx, paint, { bright }) => {
  for (const [x, y, pose, flip] of [[-0.62, -0.12, 'look', 1], [0.55, -0.14, 'lie', -1], [0.0, 0.06, 'lie', 1], [-0.72, 0.26, 'graze', 1], [0.66, 0.24, 'stare', -1]] as const) place(ctx, x, y, 0.62, () => sheep(ctx, paint, pose, bright), 0, flip);
};

const MAP: Scene = (ctx, paint, { looks, bright, other }) => {
  const { pale, leaf, gold } = paint;
  place(ctx, -0.34, 0.02, 1, () => hiker(ctx, looks[0], CARRY, bright, other, { hat: 'bobble', hatColor: other }));
  place(ctx, 0.34, 0.04, 1, () => hiker(ctx, looks[1], POINT, other, bright, { hat: 'brim', hatColor: gold }), 0, -1);
  poly(ctx, pale, [[-0.18, -0.72], [0.02, -0.66], [0.16, -0.72], [0.18, -0.44], [0.03, -0.38], [-0.16, -0.44]]);
  line(ctx, leaf, 0.02, [[-0.1, -0.62], [0.0, -0.52], [0.12, -0.58]]);
  line(ctx, bright, 0.02, [[-0.1, -0.5], [0.0, -0.46], [0.12, -0.5]]);
  place(ctx, 0.95, 0.12, 0.62, () => dog(ctx, pale, paint.wood, paint.ink), 0, -1);
};

const HIDE: Scene = (ctx, paint, { looks, bright, other }) => {
  // One counts with the hands on the eyes, one tiptoes away
  place(ctx, -0.4, 0.05, 0.86, () => figure(ctx, looks[0], { ...STAND, arms: [[[0.12, -0.7], [0.07, -0.88]], [[0.15, -0.68], [0.09, -0.86]]], nod: 0.3 }, { hat: 'cap', hatColor: bright }), 0, -1);
  place(ctx, 0.5, 0.1, 0.8, () => figure(ctx, looks[1], { ...WALK, neck: [0.1, -0.74], arms: [[[0.16, -0.58], [0.1, -0.44]], [[0.22, -0.6], [0.3, -0.7]]] }, { hat: 'bobble', hatColor: other, scarf: bright }));
  place(ctx, 0.02, -0.16, 0.44, () => sheep(ctx, paint, 'stare', other));
};

const NAP: Scene = (ctx, paint, { looks, bright, other }) => {
  poly(ctx, bright, [[-0.72, -0.14], [0.6, -0.16], [0.76, 0.16], [-0.66, 0.18]]);
  place(ctx, 0.04, 0.04, 1.06, () => figure(ctx, looks[0], LIE, { asleep: true }));
  rect(ctx, other, -0.62, -0.26, 0.24, 0.3, 0.08);
  disc(ctx, paint.gold, -0.36, -0.24, 0.17, 0.08, -0.7);
  place(ctx, 0.3, -0.12, 0.3, () => owl(ctx, paint.wood, paint, false));
  place(ctx, 0.92, 0.12, 0.6, () => sheep(ctx, paint, 'graze', other), 0, -1);
};

const PAINTER: Scene = (ctx, paint, { looks, bright, other }) => {
  const { wood, pale, moss, stone, gold } = paint;
  for (const [a, b] of [[-0.12, -0.3], [0.2, 0.38], [0.04, 0.06]]) line(ctx, wood, 0.035, [[0.04, -0.98], [b === 0.06 ? a : a, -0.4], [b, 0.06]]);
  rect(ctx, pale, -0.24, -0.92, 0.56, 0.44, 0.02);
  poly(ctx, moss, [[-0.21, -0.51], [-0.21, -0.62], [0.29, -0.6], [0.29, -0.51]]);
  for (const [x, h] of [[-0.12, 0.2], [0.03, 0.24], [0.17, 0.17]]) rect(ctx, stone, x, -0.56 - h, 0.09, h, [0.03, 0.04, 0, 0]);
  place(ctx, -0.5, 0.08, 1.02, () => figure(ctx, looks[0], { ...STAND, arms: [[[0.0, -0.58], [0.14, -0.58]], [[0.16, -0.68], [0.3, -0.76]]] }, { hat: 'brim', hatColor: bright }));
  disc(ctx, wood, -0.34, -0.5, 0.11, 0.075, -0.3);
  for (const [x, y, c] of [[-0.39, -0.51, bright], [-0.33, -0.54, gold], [-0.28, -0.5, other]] as const) disc(ctx, c, x, y, 0.024);
  place(ctx, 0.86, 0.1, 0.58, () => sheep(ctx, paint, 'look', bright), 0, -1);
};

const SCENES: readonly Scene[] = [PICNIC, DANCE, FLOCK, MAP, HIDE, NAP, PAINTER];

/** Path of what a body throws on the ground: seen from the side, 1 high. */
const BODY: readonly Dot[] = [[-0.1, 0], [-0.13, -0.5], [-0.11, -0.75], [-0.09, -0.98], [0.09, -0.98], [0.11, -0.75], [0.13, -0.5], [0.1, 0]];
const WOOLLY: readonly Dot[] = [[-0.3, 0], [-0.42, -0.42], [-0.2, -0.64], [0.25, -0.62], [0.55, -0.5], [0.34, -0.3], [0.22, 0]];

// scheme-mode: semantic — moor, stones and evening light are mixed from the palette
export const stoneCircleGatherings: PatternGenerator = {
  name: 'stone-circle-gatherings',
  displayName: 'Stone Circle Gatherings',
  description:
    'Old mossy stone circles on a green moor in low evening light, with carved spirals, capstones, sheep, hikers, a picnic, dancers and owls, and stones that lean over and chat when nobody looks.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;
    const circleSize = getParam(options, paramDefs, 'circleSize');
    const age = getParam(options, paramDefs, 'stoneAge');
    const visitors = getParam(options, paramDefs, 'visitors');
    const granularity = getParam(options, paramDefs, 'granularity');
    const plan = forkRand(rand);
    const layoutRand = forkRand(rand);
    const landAt = forkPlaces(rand);
    const grassAt = forkPlaces(rand);

    const short = Math.min(width, height);
    const unit = short / Math.min(granularity, short / 64);
    const [cx, cy] = [width / 2, height / 2];

    const tones = toneSet(bg, fgColors);
    const { pool, night, ink, pale, hue } = tones;
    // Greys and shades of one hue cannot tell stone from grass, so they use strong and weak tones instead
    const hues = pool.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 14).map(({ h }) => h);
    const rich = tones.rich && hues.some((a) => hues.some((b) => 180 - Math.abs(Math.abs(a - b) - 180) > 40));
    const one = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const tint = (share: number) => lerpColor(bg, one, share);
    const sun = rich ? lerpColor(hue(42), pale, 0.3) : pale;
    const moor = rich ? lerpColor(relight(hue(125), night ? 27 : 50, 42), sun, night ? 0.08 : 0.16) : night ? tint(0.17) : tint(0.34);
    const stone = rich ? lerpColor(lerpColor(pale, ink, night ? 0.42 : 0.34), hue(265), 0.14) : night ? tint(0.62) : tint(0.6);
    const paint: Paint = {
      ...tones,
      moor,
      stone,
      lit: rich ? lerpColor(lerpColor(stone, pale, 0.62), sun, 0.35) : night ? lerpColor(one, pale, 0.45) : lerpColor(bg, one, 0.1),
      dim: rich ? lerpColor(lerpColor(stone, ink, 0.4), hue(250), 0.14) : night ? tint(0.36) : one,
      moss: rich ? lerpColor(relight(hue(120), night ? 40 : 38, 50), sun, 0.14) : night ? tint(0.24) : tint(0.42),
      leaf: rich ? lerpColor(moor, relight(hue(130), night ? 16 : 24, 45), 0.62) : night ? tint(0.42) : tint(0.8),
      heather: rich ? lerpColor(relight(hue(310), night ? 50 : 52, 45), moor, 0.12) : night ? tint(0.5) : tint(0.92),
      fleece: rich ? lerpColor(pale, sun, 0.12) : pale,
      wool: rich ? lerpColor(pale, hue(265), 0.36) : night ? tint(0.6) : tint(0.32),
      face: lerpColor(ink, one, rich ? 0.06 : night ? 0 : 0.35),
      gold: rich ? hue(44) : night ? pale : lerpColor(bg, pale, 0.4),
      wood: rich ? relight(hue(26), night ? 40 : 36, 48) : lerpColor(one, ink, night ? 0.5 : 0.25),
      shade: withAlpha(rich ? lerpColor(ink, hue(240), 0.4) : night ? lerpColor(bg, '#000000', 0.5) : lerpColor(one, ink, 0.3), rich ? 0.4 : night ? 0.5 : 0.62),
    };
    const { leaf, heather } = paint;

    const onPicture = (x: number, y: number, r: number) => x > -r && x < width + r && y > -r && y < height + r;

    // ── The moor: low swells, one behind the other
    const greens = rich
      ? [moor, lerpColor(moor, relight(hue(140), night ? 22 : 40, 40), 0.5), lerpColor(moor, relight(hue(70), night ? 40 : 60, 45), 0.4), lerpColor(moor, heather, 0.22)]
      : [moor, lerpColor(moor, one, 0.09), lerpColor(moor, bg, 0.2), lerpColor(moor, one, 0.05)];
    const pitch = 0.27;
    const swell = (x: number, row: number) => {
      const at = Math.floor(x);
      const t = x - at;
      const soft = t * t * (3 - 2 * t);
      return mix(landAt(at, row)(), landAt(at + 1, row)(), soft);
    };
    for (let row = Math.floor(-cy / unit / pitch) - 2; row <= cy / unit / pitch + 2; row++) {
      const y0 = cy + row * pitch * unit;
      const stride = unit * 0.05;
      const crest: Dot[] = [];
      for (let i = Math.floor(-cx / stride) - 1; i <= cx / stride + 1; i++) crest.push([cx + i * stride, y0 - swell((i * stride) / unit / 0.62 + 0.31 * row, row) * unit * 0.24]);
      const tone = greens[Math.floor(landAt(row, 7777)() * greens.length)];
      const slope = ctx.createLinearGradient(0, y0 - unit * 0.24, 0, y0 + unit * 0.3);
      slope.addColorStop(0, lerpColor(tone, rich ? sun : night ? one : bg, night ? 0.24 : 0.42));
      slope.addColorStop(0.45, tone);
      slope.addColorStop(1, lerpColor(tone, leaf, 0.28));
      ctx.fillStyle = slope;
      ctx.beginPath();
      for (const point of crest) ctx.lineTo(...point);
      ctx.lineTo(width + 9, y0 + unit * 0.6);
      ctx.lineTo(-9, y0 + unit * 0.6);
      ctx.fill();
    }

    // ── The layout
    const reach = 0.325 * circleSize;
    const items = wideToss(layoutRand, { width, height, unit, pad: 0.7, focus: [(plan() - 0.5) * 0.7, (plan() - 0.3) * 0.2] }, [
      { radius: reach, jitter: 0.12 },
      { radius: 0.105, jitter: 0.2, fill: 0.95 },
      { radius: 0.045, jitter: 0.25, fill: 0.7 },
    ], 0.012);

    // Trodden paths from circle to circle
    const rings = items.filter((item) => item.tier === 0);
    const trail = rich ? lerpColor(moor, lerpColor(sun, paint.wood, 0.25), night ? 0.32 : 0.45) : night ? tint(0.3) : tint(0.12);
    for (const a of rings) {
      const others = rings.filter((b) => b !== a && b.x > a.x).map((b) => ({ b, far: Math.hypot(b.x - a.x, (b.y - a.y) * 1.4) })).filter(({ far }) => far < unit * reach * 4.6).sort((p, q) => p.far - q.far);
      for (const { b } of others.slice(0, 2)) {
        const bend = Math.sin(a.rotation * 3 + b.rotation) * unit * 0.12;
        const middle: Dot = [(a.x + b.x) / 2 + bend * 0.5, (a.y + b.y) / 2 + bend];
        curve(ctx, trail, unit * 0.026, [[a.x, a.y], [mix(a.x, middle[0], 0.55), mix(a.y, middle[1], 0.55) + bend * 0.5], middle, [mix(middle[0], b.x, 0.5), mix(middle[1], b.y, 0.5) - bend * 0.4], [b.x, b.y]]);
      }
    }
    for (const { x, y, r } of rings) {
      // Ditch, bank and trodden floor
      hoop(ctx, lerpColor(moor, leaf, 0.4), r * 0.1, x, y, r * 1.12, r * 0.65);
      hoop(ctx, lerpColor(moor, rich ? sun : night ? one : bg, night ? 0.18 : 0.42), r * 0.045, x, y - r * 0.035, r * 1.12, r * 0.65);
      disc(ctx, withAlpha(trail, 0.5), x, y, r * 0.98, r * 0.56);
      disc(ctx, withAlpha(trail, 0.8), x, y + r * 0.04, r * 0.62, r * 0.32);
    }

    // Grass, heather and cotton grass
    const cell = 0.075;
    if (unit * cell > 13) for (let j = Math.floor(-cy / unit / cell) - 1; j <= cy / unit / cell + 1; j++) for (let i = Math.floor(-cx / unit / cell) - 1; i <= cx / unit / cell + 1; i++) {
      const [there, dx, dy, kind, size] = rolls(grassAt(i, j), 5);
      const patch = swell(i * 0.16 + 40, 900 + Math.round(j * 0.14));
      const [x, y] = [cx + (i + dx) * cell * unit, cy + (j + dy) * cell * unit];
      if (there > 0.68 || rings.some((ring) => Math.hypot(x - ring.x, (y - ring.y) * 1.75) < ring.r * 0.9)) continue;
      const tall = unit * (0.014 + size * 0.016);
      if (patch > 0.56) {
        // A cushion of heather
        for (const [ox, oy, r] of [[-0.8, 0, 0.62], [0, -0.35, 0.8], [0.85, 0.02, 0.6]]) disc(ctx, lerpColor(heather, leaf, 0.42), x + ox * tall, y + oy * tall, r * tall, r * tall * 0.8);
        for (const [ox, oy] of [[-0.9, -0.3], [-0.3, -0.75], [0.35, -0.6], [0.9, -0.3], [0.1, -0.15]]) disc(ctx, heather, x + ox * tall, y + oy * tall, Math.max(0.8, tall * 0.2));
      } else if (kind < 0.72) tufts(ctx, leaf, x, y, tall * 1.3, tall * 1.1, kind * 9);
      else {
        line(ctx, leaf, Math.max(0.8, tall * 0.12), [[x, y], [x + tall * 0.2, y - tall * 1.4]]);
        disc(ctx, kind < 0.86 ? paint.fleece : rich ? paint.gold : pale, x + tall * 0.22, y - tall * 1.45, Math.max(0.9, tall * 0.26));
      }
    }

    // ── What stands on the moor. Shadows first, all in one coat.
    const things: { y: number; draw: () => void }[] = [];
    const cast: Dot[][] = [];
    const throwShadow = (points: readonly Dot[], x: number, y: number, size = 1, mirror = 1, lean = 0) => {
      if (!onPicture(x, y, unit * 0.6)) return;
      cast.push(points.map(([px, py]): Dot => {
        const [lx, ly] = [(px * Math.cos(lean) - py * Math.sin(lean)) * size * mirror, (px * Math.sin(lean) + py * Math.cos(lean)) * size];
        return [x + lx - ly * 1.3, y - ly * 0.46 + lx * 0.04];
      }));
    };
    const addStone = (stone: Stone, front = true) => {
      throwShadow(stone.outline, stone.x, stone.y, 1, 1, stone.lean);
      if (onPicture(stone.x, stone.y, stone.h * 1.4)) things.push({ y: stone.y, draw: () => drawStone(ctx, paint, stone, age, front) });
    };
    /** A capstone across two uprights. */
    const addCap = (a: Stone, b: Stone, own: Rand) => {
      const thick = Math.min(a.h, b.h) * 0.27;
      const [left, right] = a.x < b.x ? [a, b] : [b, a];
      const from: Dot = [left.x - left.w * 0.62, left.y - left.h * 0.95];
      const to: Dot = [right.x + right.w * 0.62, right.y - right.h * 0.95];
      const long = Math.hypot(to[0] - from[0], to[1] - from[1]);
      const beam = makeStone(own, 0, 0, long, thick, true);
      const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
      const [mx, my] = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
      const ground = (left.y + right.y) / 2;
      const up = ground - my;
      cast.push(beam.outline.map(([px, py]): Dot => [mx + px * Math.cos(angle) + (up - py) * 1.3, ground + px * Math.sin(angle) + (up - py) * 0.46]));
      things.push({ y: Math.max(a.y, b.y) + 0.5, draw: () => place(ctx, mx, my, 1, () => drawStone(ctx, paint, beam, age, false), angle) });
    };
    const bubble = (x: number, y: number, size: number, side: number, roll: number) => {
      const paper = lerpColor(pale, bg, night ? 0 : 0.2);
      const mark = contrastingColor(paper, [ink, one], 3);
      poly(ctx, paper, [[x - side * size * 0.3, y + size * 0.3], [x - side * size * 0.95, y + size * 1.25], [x + side * size * 0.15, y + size * 0.55]]);
      disc(ctx, paper, x, y, size, size * 0.74);
      const w = Math.max(1, size * 0.11);
      if (roll < 0.34) curve(ctx, mark, w, Array.from({ length: 14 }, (_, i): Dot => [x + Math.cos(i * 0.75) * size * 0.036 * i, y + Math.sin(i * 0.75) * size * 0.034 * i]));
      else if (roll < 0.67) for (const s of [-0.42, 0, 0.42]) disc(ctx, mark, x + s * size, y, size * 0.11);
      else place(ctx, x - size * 0.04, y + size * 0.34, size * 0.92, () => sheep(ctx, { ...paint, fleece: mark, wool: mark, face: mark, pale: paper, ink: mark, stone: mark }, 'look', mark));
    };

    const kinds = Math.floor(plan() * 7);
    const deck = Math.floor(plan() * SCENES.length);
    const nearest = [...rings].sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy));
    const person = unit * 0.115;
    const kitFor = (own: Rand): Kit => {
      const looks = [dress(tones, moor, own), dress(tones, moor, own), dress(tones, moor, own)];
      const roll = own();
      return {
        looks,
        bright: contrastingColor(moor, [pick(tones.brights, roll), pick(tones.brights, (roll + 0.4) % 1), pale, ink], 1.6),
        other: contrastingColor(moor, [pick(tones.brights, (roll + 0.62) % 1), pick(tones.brights, (roll + 0.25) % 1), ink, pale], 1.6),
      };
    };

    for (const ring of rings) {
      const { x, y } = ring;
      const own = forkRand(ring.rand);
      const [count, turn, there, sceneRoll, gossip, tall] = rolls(own, 6);
      const kit = kitFor(forkRand(own));
      const stoneRand = forkRand(own);
      const place0 = nearest.indexOf(ring);
      const kind = (kinds + place0 * 3) % 7;
      const [rx, ry] = [ring.r * 0.94, ring.r * 0.54];
      const base = ring.r * (0.4 + tall * 0.1);
      if (!onPicture(x, y, ring.r + base * 2.5)) continue;
      const crowd = place0 === 0 || there < visitors * 0.8;
      const centre = kind === 2 || kind === 5;
      const talk = !crowd || kind === 3;
      const stones: Stone[] = [];
      const make = (px: number, py: number, w: number, h: number) => {
        const stone = makeStone(stoneRand, px, py, w, h);
        stones.push(stone);
        return stone;
      };
      if (kind === 5) {
        // Horseshoe of capped pairs, open to the viewer
        for (let i = 0; i < 5; i++) {
          const a = Math.PI * (0.96 + (i / 4) * 1.08);
          const [px, py] = [x + Math.cos(a) * rx * 0.94, y + Math.sin(a) * ry * 0.9];
          const h = base * (0.95 + Math.sin((i / 4) * Math.PI) * 0.45);
          const half = h * (0.2 + 0.12 * Math.abs(Math.sin(a)));
          const dy = Math.cos(a) * h * 0.09;
          addCap(make(px - half, py - dy, h * 0.27, h), make(px + half, py + dy, h * 0.27, h), forkRand(stoneRand));
        }
      } else if (kind === 6) {
        // A spiral that grows from a pebble to a giant
        const steps = 13;
        for (let i = 0; i < steps; i++) {
          const t = i / (steps - 1);
          const a = turn * TAU + t * TAU * 1.35;
          const far = mix(0.3, 1, t ** 0.8);
          const h = base * mix(0.24, 1.25, t);
          make(x + Math.cos(a) * rx * far, y + Math.sin(a) * ry * far, h * mix(0.7, 0.46, t), h);
        }
      } else {
        const n = (kind === 1 ? 11 : 11) + Math.floor(count * 3);
        const gate = crowd && kind !== 1 && !centre && kind !== 3;
        const lost = kind === 4 ? 2 : -1;
        for (let i = 0; i < n; i++) {
          const a = (turn + i / n) * TAU;
          const [jitter, wide, high, fall] = rolls(stoneRand, 4);
          const even = kind === 1;
          const h = base * (even ? 1 : 0.78 + high * 0.5);
          const [px, py] = [x + Math.cos(a) * rx * (1 + (jitter - 0.5) * (even ? 0 : 0.08)), y + Math.sin(a) * ry];
          if (gate && Math.sin(a) > 0.86) continue;
          const fallen = kind === 4 && (i % 4 === lost || fall < age * 0.22);
          if (fallen) {
            const flat = make(px, py + h * 0.05, h * 1.05, h * 0.34);
            flat.lean = (wide - 0.5) * 0.24;
          } else make(px, py, h * (even ? 0.34 : 0.4 + wide * 0.2), h);
        }
        if (kind === 1) {
          const gaps = forkRand(stoneRand);
          for (let i = 0; i < n; i++) {
            const skip = gaps() < age * 0.32;
            const cap = forkRand(gaps);
            if (!skip) addCap(stones[i], stones[(i + 1) % n], cap);
          }
        }
        if (kind === 3) for (let i = 0; i < 6; i++) {
          const a = (turn + 0.05 + i / 6) * TAU;
          make(x + Math.cos(a) * rx * 0.46, y + Math.sin(a) * ry * 0.46, base * 0.32, base * 0.5);
        }
      }
      if (centre && kind === 2) make(x, y + ry * 0.12, base * 0.62, base * 1.55);

      // Neighbours at the front put their heads together
      if (talk && kind !== 1 && kind !== 5) {
        const upright = stones.filter((stone) => stone.h > stone.w * 1.2);
        const frontRow = [...upright].sort((a, b) => b.y - a.y).slice(0, 4).sort((a, b) => a.x - b.x);
        for (let i = 0; i + 1 < frontRow.length; i += 2) {
          const [left, right] = [frontRow[i], frontRow[i + 1]];
          left.lean = 0.16;
          right.lean = -0.17;
          left.chat = 1;
          right.chat = -1;
          left.w = Math.max(left.w, left.h * 0.5);
          const size = base * 0.27;
          things.push({ y: y + ry + 2, draw: () => bubble(left.x + base * 0.35, Math.min(left.y - left.h, right.y - right.h) - size * 1.1, size, 1, (gossip + i * 0.3) % 1) });
        }
      }
      for (const stone of stones) addStone(stone);
      // Owls sit where they see everything
      const post = stones[Math.floor(gossip * stones.length)];
      if (post && post.chat === 0 && kind !== 1 && kind !== 5 && post.h > post.w) {
        const s = base * 0.32;
        const [ox, oy] = [post.x + Math.sin(post.lean) * post.h, post.y - post.h * 0.97];
        things.push({ y: post.y + 0.3, draw: () => place(ctx, ox, oy, s, () => owl(ctx, contrastingColor(stone, [paint.wood, ink, pale], 1.5), paint, gossip < 0.6)) });
      }
      if (crowd && !centre && kind !== 3) {
        const scene = SCENES[(deck + place0 * 2 + (place0 > 6 ? Math.floor(sceneRoll * 5) : 0)) % SCENES.length];
        const size = Math.min(person * 1.12, ring.r * 0.42);
        const sy = y + ry * 0.16;
        for (const [dx, dy] of [[-0.45, 0], [0.45, 0.05]]) throwShadow(scene === FLOCK || scene === NAP ? WOOLLY : BODY, x + dx * size, sy + dy * size, size * (scene === FLOCK || scene === NAP ? 0.6 : 0.95));
        things.push({ y: sy + size * 0.2, draw: () => place(ctx, x, sy, size, () => scene(ctx, paint, kit)) });
      } else if (centre || kind === 3) {
        // Somebody rests against the tall stone or walks around it
        if (there < visitors) {
          const [px, py] = [x + base * 0.52, y + ry * 0.3];
          throwShadow(BODY, px, py, person);
          things.push({ y: py, draw: () => place(ctx, px, py, person, () => (gossip < 0.5 ? hiker(ctx, kit.looks[0], POINT, kit.bright, kit.other, { hat: 'bobble', hatColor: kit.other }) : figure(ctx, kit.looks[0], { ...STAND, arms: [[[0.14, -0.72], [0.26, -0.74]], [[0.15, -0.64], [0.28, -0.64]]] }, { hat: 'wrap', hatColor: kit.bright })), 0, -1) });
          const [qx, qy] = [x - base * 0.62, y + ry * 0.36];
          throwShadow(WOOLLY, qx, qy, person * 0.8);
          things.push({ y: qy, draw: () => place(ctx, qx, qy, person * 0.8, () => sheep(ctx, paint, 'look', kit.bright)) });
        }
      }
    }

    // ── Between the circles
    const between2 = items.filter((item) => item.tier === 1);
    for (const item of between2) {
      const { x, y, r } = item;
      const own = forkRand(item.rand);
      const [kind, flip, there, pose, second] = rolls(own, 5);
      const kit = kitFor(forkRand(own));
      const stoneRand = forkRand(own);
      if (!onPicture(x, y, r * 4)) continue;
      const mirror = flip < 0.5 ? 1 : -1;
      const foot = y + r * 0.5;
      if (kind < 0.2) {
        // Stone table
        const h = r * 0.95;
        const legs = [-0.72, 0.05, 0.7].map((dx, i) => makeStone(stoneRand, x + dx * r, foot - (i === 1 ? r * 0.2 : 0), r * 0.42, h * (i === 2 ? 0.86 : 1)));
        for (const stone of legs) addStone(stone);
        const slab = makeStone(stoneRand, x, foot - h * 0.86, r * 2.3, r * 0.56, true);
        slab.lean = 0.07 * mirror;
        cast.push(slab.outline.map(([px, py]): Dot => [x + px + (h * 0.86 - py) * 1.3, foot + (h * 0.86 - py) * 0.46]));
        things.push({ y: foot + 0.4, draw: () => {
          drawStone(ctx, paint, slab, age, false);
          if (there < visitors) place(ctx, x - r * 0.3, foot - h * 0.86 - r * 0.5, r * 0.62, () => (second < 0.5 ? sheep(ctx, paint, 'stare', kit.bright) : owl(ctx, paint.wood, paint, true)), 0, mirror);
        } });
      } else if (kind < 0.38) {
        // Two who meet every evening
        const [left, right] = [makeStone(stoneRand, x - r * 0.52, foot, r * 0.72, r * 1.7), makeStone(stoneRand, x + r * 0.52, foot + r * 0.06, r * 0.7, r * 1.45)];
        Object.assign(left, { lean: 0.15, chat: 1 });
        Object.assign(right, { lean: -0.16, chat: -1 });
        addStone(left);
        addStone(right);
        things.push({ y: foot + r * 0.1, draw: () => bubble(x + r * 0.55, foot - r * 2.15, r * 0.42, 1, second) });
      } else if (kind < 0.54) {
        const tall = makeStone(stoneRand, x, foot, r * 0.74, r * 1.9);
        addStone(tall);
        things.push({ y: foot + 0.3, draw: () => place(ctx, x + Math.sin(tall.lean) * tall.h, foot - tall.h * 0.96, r * 0.62, () => owl(ctx, contrastingColor(stone, [paint.wood, ink, pale], 1.5), paint, pose < 0.6)) });
      } else if (kind < 0.76 && there < visitors) {
        const poses = [WALK, POINT, WALK];
        const body = person * 1.02;
        throwShadow(BODY, x, foot, body);
        things.push({ y: foot, draw: () => place(ctx, x, foot, body, () => {
          line(ctx, paint.wood, 0.03, [[0.28, -0.6], [0.32, 0]]);
          hiker(ctx, kit.looks[0], pick(poses, pose), kit.bright, kit.other, { hat: second < 0.5 ? 'bobble' : 'brim', hatColor: kit.other });
        }, 0, mirror) });
        if (second < 0.6) {
          throwShadow(WOOLLY, x + mirror * r * 0.95, foot + r * 0.16, body * 0.55, mirror);
          things.push({ y: foot + r * 0.16, draw: () => place(ctx, x + mirror * r * 0.95, foot + r * 0.16, body * 0.58, () => dog(ctx, pale, paint.wood, ink), 0, mirror) });
        }
      } else {
        const s = r * 0.98;
        for (const [k, [dx, dy]] of ([[-0.6, -0.1], [0.62, 0.05], [0, 0.42]] as const).entries()) {
          if (k > 0 && (pose + k * 0.33) % 1 > visitors) continue;
          const pose2 = pick(['graze', 'look', 'lie', 'stare'] as const, (pose + k * 0.29) % 1);
          const m = k % 2 ? -mirror : mirror;
          throwShadow(WOOLLY, x + dx * r, foot + dy * r, s, m);
          things.push({ y: foot + dy * r, draw: () => place(ctx, x + dx * r, foot + dy * r, s, () => sheep(ctx, paint, pose2, kit.bright), 0, m) });
        }
      }
    }
    for (const item of items) {
      if (item.tier !== 2 || !onPicture(item.x, item.y, item.r * 4) || item.r < 6) continue;
      const { x, y, r } = item;
      const own = forkRand(item.rand);
      const [kind, flip, pose] = rolls(own, 3);
      const stoneRand = forkRand(own);
      if (kind < 0.4) addStone(makeStone(stoneRand, x, y + r * 0.4, r * 1.5, r * (0.8 + pose * 0.5)));
      else if (kind < 0.8) {
        const m = flip < 0.5 ? 1 : -1;
        throwShadow(WOOLLY, x, y + r * 0.4, r * 1.7, m);
        things.push({ y: y + r * 0.4, draw: () => place(ctx, x, y + r * 0.4, r * 1.75, () => sheep(ctx, paint, pick(['graze', 'graze', 'look', 'lie'] as const, pose), rich ? hue(flip * 360) : one), 0, m) });
      } else {
        // Gorse in flower
        throwShadow([[-0.8, 0], [-0.7, -0.6], [0, -1], [0.7, -0.6], [0.8, 0]], x, y + r * 0.4, r);
        things.push({ y: y + r * 0.4, draw: () => {
          for (const [dx, dy, s] of [[-0.6, -0.3, 0.55], [0.6, -0.3, 0.52], [0, -0.6, 0.66], [0, -0.2, 0.6]]) disc(ctx, leaf, x + dx * r, y + r * 0.4 + dy * r, s * r);
          for (let i = 0; i < 9; i++) disc(ctx, rich ? paint.gold : pale, x + Math.sin(i * 2.3 + pose * 9) * r * 0.85, y + r * (0.05 - ((i * 0.37) % 1) * 0.95), Math.max(0.9, r * 0.11));
        } });
      }
    }

    ctx.fillStyle = paint.shade;
    ctx.beginPath();
    for (const points of cast) {
      // One turning direction for all, or overlapping shadows would cut holes
      const area = points.reduce((sum, [x, y], i) => sum + x * points[(i + 1) % points.length][1] - points[(i + 1) % points.length][0] * y, 0);
      traceShape(ctx, area > 0 ? points : [...points].reverse());
    }
    ctx.fill();
    things.sort((a, b) => a.y - b.y);
    for (const { draw } of things) draw();
  },
};
