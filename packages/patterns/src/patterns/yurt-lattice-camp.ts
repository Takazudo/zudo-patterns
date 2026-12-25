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
  { type: 'slider', key: 'tentSize', label: 'Tent Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'building', label: 'Building', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'camp', label: 'Camp', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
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
const CHEER: Pose = { hip: [0, -0.46], neck: [0, -0.78], arms: [[[-0.16, -0.84], [-0.2, -1.0]], [[0.17, -0.84], [0.22, -1.0]]], legs: [[[-0.07, -0.23], [-0.11, 0]], [[0.07, -0.23], [0.1, 0]]], nod: -0.12 };
const STOOP: Pose = { hip: [-0.08, -0.48], neck: [0.2, -0.6], arms: [[[0.24, -0.42], [0.36, -0.34]], [[0.3, -0.42], [0.42, -0.3]]], legs: [[[-0.1, -0.25], [-0.12, 0]], [[-0.02, -0.25], [0.04, 0]]], nod: 0.4 };
const CARRY: Pose = { hip: [0, -0.46], neck: [-0.02, -0.78], arms: [[[0.1, -0.58], [0.24, -0.6]], [[0.12, -0.55], [0.27, -0.56]]], legs: [[[-0.05, -0.23], [-0.12, 0]], [[0.06, -0.24], [0.1, 0]]] };
const HOLD: Pose = { hip: [0, -0.46], neck: [0, -0.78], arms: [[[-0.1, -0.6], [-0.05, -0.46]], [[0.13, -0.62], [0.19, -0.8]]], legs: [[[-0.05, -0.23], [-0.08, 0]], [[0.05, -0.23], [0.08, 0]]] };

interface Paint extends Tones {
  steppe: string;
  worn: string;
  under: string;
  blade: string;
  felt: string;
  feltShade: string;
  slat: string;
  slatFar: string;
  red: string;
  blue: string;
  gold: string;
  wood: string;
  rope: string;
  metal: string;
  fire: string;
}

// ── A round tent: 1 wide, the middle of its floor at (0, 0) ─────────────────

const FLAT = 0.24;
const WALL = 0.34;
const CROWN = { r: 0.105, h: 0.63 };
const DOOR = 0.36;
/** A spot on a ring around the tent. Angle 0 faces the viewer. */
const ring = (angle: number, r: number, h: number): Dot => [Math.sin(angle) * r, Math.cos(angle) * r * FLAT - h];
const arc = (from: number, to: number, r: number, h: number, steps = 14): Dot[] => Array.from({ length: steps + 1 }, (_, i) => ring(mix(from, to, i / steps), r, h));

/**
 * One wall of crossing slats that bend round the tent. `open` is how far the
 * scissors are pulled apart: narrow and tall when shut, wide and low when open.
 */
function lattice(ctx: Ctx, color: string, pin: string | undefined, from: number, to: number, open: number, width: number, r = 0.5) {
  const high = WALL * mix(1.3, 1, open);
  const count = Math.max(2, Math.round(Math.abs(to - from) / 0.155));
  const span = (to - from) / count;
  const lean = 3;
  const slat = (start: number, way: number) => {
    const points: Dot[] = [];
    for (let i = 0; i <= 8; i++) {
      const at = start + (way * lean * i) / 8;
      if (at < -0.001 || at > count + 0.001) continue;
      points.push(ring(from + at * span, r, (high * i) / 8 * 1.04));
    }
    if (points.length > 1) line(ctx, color, width, points);
  };
  for (let k = -lean; k <= count; k++) slat(k, 1);
  for (let k = 0; k <= count + lean; k++) slat(k, -1);
  if (pin) for (let k = 0; k <= count * 2; k++) for (let j = 0; j < 6; j++) if ((k + j) % 2 === 0) {
    const [x, y] = ring(from + (k / 2) * span, r, (high * (j + 0.5)) / 6 * 1.04);
    if (j % 2 === (k % 2 ? 1 : 0)) disc(ctx, pin, x, y, width * 0.42);
  }
}

/** Poles from the wall up to the crown. */
function rafters(ctx: Ctx, color: string, from: number, to: number, width: number, share = 1) {
  const count = Math.round((Math.abs(to - from) / Math.PI) * 11);
  for (let k = 0; k <= count; k++) {
    if (((k * 7) % count) / count > share) continue;
    const a = mix(from, to, k / count);
    const [foot, bend, tip] = [ring(a, 0.5, WALL), ring(a, 0.44, WALL + 0.085), ring(a, CROWN.r, CROWN.h)];
    curve(ctx, color, width, [foot, bend, tip]);
  }
}

function crownRing(ctx: Ctx, color: string, dark: string, y = -CROWN.h) {
  for (let k = 0; k < 4; k++) {
    const a = k * 0.785 + 0.3;
    line(ctx, dark, 0.012, [[Math.cos(a) * CROWN.r, y + Math.sin(a) * CROWN.r * 0.34], [-Math.cos(a) * CROWN.r, y - Math.sin(a) * CROWN.r * 0.34]]);
  }
  hoop(ctx, color, 0.026, 0, y, CROWN.r, CROWN.r * 0.34);
  disc(ctx, dark, 0, y, 0.018, 0.012);
}

/** Two horns that roll outwards, cut from felt. */
function horns(ctx: Ctx, color: string, x: number, y: number, s: number, squeeze: number, flip = 1) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s * squeeze, s * flip);
  for (const side of [-1, 1]) curve(ctx, color, 0.15, [[0, 0.5], [side * 0.06, 0.05], [side * 0.3, -0.34], [side * 0.62, -0.26], [side * 0.6, 0.06], [side * 0.36, 0.08], [side * 0.36, -0.1]]);
  poly(ctx, color, [[0, -0.42], [0.13, -0.2], [0, 0.06], [-0.13, -0.2]]);
  line(ctx, color, 0.15, [[-0.2, 0.5], [0.2, 0.5]]);
  ctx.restore();
}

function wallFelt(ctx: Ctx, color: string, from: number, to: number, top = WALL + 0.012, bottom = 0) {
  poly(ctx, color, [...arc(from, to, 0.512, bottom), ...arc(to, from, 0.512, top)]);
}

function roofFelt(ctx: Ctx, color: string, from: number, to: number, r = CROWN.r) {
  const eaves = arc(from, to, 0.53, WALL - 0.02);
  const bend = (a: number): Dot => ring(a, 0.445, WALL + 0.1);
  const rim = arc(to, from, r, CROWN.h);
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const [x, y] of eaves) ctx.lineTo(x, y);
  ctx.quadraticCurveTo(...bend(to), ...rim[0]);
  for (const [x, y] of rim) ctx.lineTo(x, y);
  ctx.quadraticCurveTo(...bend(from), ...eaves[0]);
  ctx.fill();
}

/** A woven belt with a row of diamonds. */
function belt(ctx: Ctx, color: string, trim: string, h: number, wide: number) {
  poly(ctx, color, [...arc(-Math.PI / 2, Math.PI / 2, 0.515, h - wide / 2), ...arc(Math.PI / 2, -Math.PI / 2, 0.515, h + wide / 2)]);
  for (let k = -7; k <= 7; k++) {
    const a = k * 0.21;
    const [x, y] = ring(a, 0.515, h);
    const w = 0.036 * Math.cos(a);
    if (Math.abs(a) > DOOR * 0.8 && w > 0.004) poly(ctx, trim, [[x - w, y], [x, y - wide * 0.36], [x + w, y], [x, y + wide * 0.36]]);
  }
}

/** Two painted leaves in a frame that is a little higher than the wall. */
function door(ctx: Ctx, { ink, gold }: Paint, color: string, trim: string, ajar: boolean, x = 0, y = 0.5 * FLAT) {
  place(ctx, x, y, 1, () => {
    rect(ctx, trim, -0.125, -0.385, 0.25, 0.39, 0.012);
    rect(ctx, ink, -0.1, -0.35, 0.2, 0.345);
    for (const s of [-1, 1]) {
      if (ajar && s > 0) {
        poly(ctx, color, [[0.1, -0.35], [0.165, -0.315], [0.165, 0.035], [0.1, 0]]);
        continue;
      }
      const w = 0.094;
      rect(ctx, color, s > 0 ? 0.004 : -0.004 - w, -0.346, w, 0.338);
      const cx = s * (0.004 + w / 2);
      for (const cy of [-0.265, -0.095]) {
        poly(ctx, trim, [[cx - 0.034, cy], [cx, cy - 0.062], [cx + 0.034, cy], [cx, cy + 0.062]]);
        poly(ctx, color, [[cx - 0.017, cy], [cx, cy - 0.031], [cx + 0.017, cy], [cx, cy + 0.031]]);
      }
      disc(ctx, gold, s * 0.018, -0.18, 0.009);
    }
  });
}

/** Somebody at work next to a tent, about 0.42 tall. */
type Hand = (n: number, x: number, y: number, pose: Pose, mirror?: number, h?: number) => void;

interface Site {
  paint: Paint;
  /** Belt, ornament, door, door trim. */
  colors: string[];
  hand: Hand;
  roll: number;
  /** Width of a slat. */
  thin: number;
}

type Stage = (ctx: Ctx, site: Site) => void;

const HALF = Math.PI / 2;

/** Walls come in bundles and are pulled open like scissors. */
const unfolding: Stage = (ctx, { paint, colors, hand, thin }) => {
  const { slat, slatFar, wood, rope, gold } = paint;
  hoop(ctx, rope, 0.012, 0, 0, 0.5, 0.5 * FLAT);
  lattice(ctx, slatFar, undefined, HALF * 1.1, Math.PI * 1.45, 0.9, thin);
  door(ctx, paint, colors[2], colors[3], false, 0.02, 0.09);
  place(ctx, -0.36, 0.12, 1, () => {
    // A bundle that is still shut
    for (let k = 0; k < 6; k++) line(ctx, k % 2 ? slat : slatFar, thin * 1.2, [[-0.06 + k * 0.024, 0], [-0.075 + k * 0.03, -0.42]]);
    for (const y of [-0.1, -0.32]) line(ctx, rope, 0.02, [[-0.075, y], [0.075, y]]);
  }, -0.1);
  lattice(ctx, slat, gold, 0.42, 1.36, 0.45, thin * 1.15);
  hand(0, 0.54, 0.12, { ...STAND, arms: [[[0.14, -0.62], [0.26, -0.6]], [[0.12, -0.52], [0.24, -0.44]]] }, -1);
  place(ctx, -0.08, 0.2, 1, () => {
    for (let k = 0; k < 7; k++) line(ctx, k % 3 ? wood : slat, thin, [[-0.26 + k * 0.01, -0.01 - k * 0.012], [0.26 + (k % 3) * 0.02, 0.0 - k * 0.012]]);
  });
  hand(1, -0.2, 0.12, { ...STOOP }, 1);
};

/** The ring of walls stands; two people hold up the crown. */
const raisingCrown: Stage = (ctx, { paint, colors, hand, thin }) => {
  const { slat, slatFar, wood, gold, worn } = paint;
  disc(ctx, worn, 0, 0, 0.49, 0.49 * FLAT);
  lattice(ctx, slatFar, undefined, HALF, Math.PI * 1.5, 1, thin);
  for (const s of [-1, 1]) line(ctx, wood, 0.022, [[s * 0.05, 0.03], [s * 0.075, -CROWN.h]]);
  hand(0, -0.13, 0.02, { ...CHEER, arms: [[[0.12, -0.88], [0.2, -1.06]], [[0.16, -0.84], [0.26, -1.0]]] }, 1, 0.48);
  hand(1, 0.16, 0.02, { ...CHEER, arms: [[[0.12, -0.88], [0.2, -1.06]], [[0.16, -0.84], [0.26, -1.0]]] }, -1, 0.48);
  for (const a of [0.9, 2.2, -0.8, -2.1]) curve(ctx, slat, thin, [ring(a, 0.5, WALL), ring(a, 0.44, WALL + 0.085), ring(a, CROWN.r, CROWN.h)]);
  crownRing(ctx, colors[0], slat);
  lattice(ctx, slat, gold, -HALF, -DOOR * 0.72, 1, thin);
  lattice(ctx, slat, gold, DOOR * 0.72, HALF, 1, thin);
  door(ctx, paint, colors[2], colors[3], true);
};

/** All bones and no skin. */
const skeleton: Stage = (ctx, { paint, colors, hand, thin }) => {
  const { slat, slatFar, gold, worn, metal, fire, ink } = paint;
  disc(ctx, worn, 0, 0, 0.49, 0.49 * FLAT);
  lattice(ctx, slatFar, undefined, HALF, Math.PI * 1.5, 1, thin);
  rafters(ctx, slatFar, HALF, Math.PI * 1.5, thin);
  rect(ctx, metal, -0.06, -0.1, 0.12, 0.13, 0.02);
  rect(ctx, fire, -0.03, -0.05, 0.06, 0.05, 0.01);
  line(ctx, ink, 0.022, [[0.03, -0.1], [0.03, -0.72]]);
  crownRing(ctx, colors[0], slat);
  rafters(ctx, slat, -HALF, HALF, thin * 1.1);
  lattice(ctx, slat, gold, -HALF, -DOOR * 0.72, 1, thin);
  lattice(ctx, slat, gold, DOOR * 0.72, HALF, 1, thin);
  curve(ctx, colors[0], 0.022, arc(-HALF, -DOOR * 0.7, 0.505, WALL * 0.98));
  curve(ctx, colors[0], 0.022, arc(DOOR * 0.7, HALF, 0.505, WALL * 0.98));
  door(ctx, paint, colors[2], colors[3], false);
  hand(0, 0.64, 0.08, { ...CHEER, arms: [[[0.14, -0.84], [0.22, -0.98]], [[0.18, -0.8], [0.3, -0.9]]] }, -1);
};

/** The felt comes up on one side, the lattice shows on the other. */
const halfCovered: Stage = (ctx, { paint, colors, hand, thin }) => {
  const { slat, slatFar, gold, worn, felt, feltShade, rope } = paint;
  disc(ctx, worn, 0, 0, 0.49, 0.49 * FLAT);
  lattice(ctx, slatFar, undefined, HALF, Math.PI * 1.5, 1, thin);
  rafters(ctx, slatFar, HALF, Math.PI * 1.5, thin);
  crownRing(ctx, colors[0], slat);
  rafters(ctx, slat, -0.3, HALF, thin * 1.1);
  lattice(ctx, slat, gold, DOOR * 0.72, HALF, 1, thin);
  wallFelt(ctx, felt, -HALF, -DOOR * 0.6);
  wallFelt(ctx, feltShade, -HALF, -1.15);
  for (const a of [-1.0, -0.62]) {
    const [x, y] = ring(a, 0.512, WALL * 0.52);
    horns(ctx, colors[1], x, y, 0.15, Math.cos(a));
  }
  roofFelt(ctx, felt, -HALF, 0.12);
  roofFelt(ctx, feltShade, -HALF, -1.05);
  // The next piece is still rolled up
  curve(ctx, feltShade, 0.075, [ring(0.12, 0.54, WALL - 0.01), ring(0.14, 0.42, WALL + 0.11), ring(0.16, CROWN.r, CROWN.h)]);
  curve(ctx, felt, 0.05, [ring(0.12, 0.54, WALL - 0.005), ring(0.14, 0.42, WALL + 0.12), ring(0.16, CROWN.r, CROWN.h + 0.01)]);
  door(ctx, paint, colors[2], colors[3], false);
  curve(ctx, rope, 0.012, [[0.03, -0.5], [0.34, -0.44], [0.62, -0.2]]);
  hand(0, 0.66, 0.09, { ...POINT, hip: [0.06, -0.46], neck: [0.14, -0.76], arms: [[[0.02, -0.7], [-0.14, -0.68]], [[0.04, -0.62], [-0.12, -0.6]]] }, 1);
  hand(1, -0.62, 0.1, HOLD, 1);
};

function finish(ctx: Ctx, { paint, colors, roll }: Site, base: string, shade: string, ornament: string) {
  const { rope, gold, feltShade } = paint;
  wallFelt(ctx, base, -HALF, HALF);
  wallFelt(ctx, shade, 0.95, HALF);
  for (const a of [-1.2, -0.86, -0.52, 0.52, 0.86, 1.2]) {
    const [x, y] = ring(a, 0.512, WALL * 0.42);
    horns(ctx, ornament, x, y, 0.13, Math.cos(a));
  }
  belt(ctx, colors[0], gold, WALL * 0.86, 0.05);
  roofFelt(ctx, base, -HALF, HALF);
  roofFelt(ctx, shade, 0.8, HALF);
  // Cut felt on the roof: pointed panels with horns
  for (const a of [-1.1, -0.56, 0, 0.56, 1.1]) {
    const [left, right, tip] = [ring(a - 0.22, 0.515, WALL + 0.0), ring(a + 0.22, 0.515, WALL + 0.0), ring(a, 0.24, WALL + 0.2)];
    poly(ctx, ornament, [left, right, tip]);
    const [x, y] = ring(a, 0.45, WALL + 0.055);
    horns(ctx, base, x, y, 0.08, Math.cos(a));
  }
  curve(ctx, colors[0], 0.02, arc(-HALF, HALF, 0.53, WALL - 0.02, 20));
  for (const a of [-0.84, -0.28, 0.28, 0.84]) curve(ctx, rope, 0.009, [ring(a, 0.53, WALL), ring(a, 0.45, WALL + 0.09), ring(a, CROWN.r, CROWN.h)]);
  // Crown with a flap, pulled aside when the stove is on
  disc(ctx, paint.ink, 0, -CROWN.h, CROWN.r, CROWN.r * 0.34);
  crownRing(ctx, colors[0], gold);
  if (roll < 0.6) poly(ctx, feltShade, [[-CROWN.r * 1.1, -CROWN.h - 0.015], [0.0, -CROWN.h - 0.045], [0.02, -CROWN.h + 0.02], [-0.03, -CROWN.h + 0.09], [-0.13, -CROWN.h + 0.07]]);
}

const smoke = (ctx: Ctx, { ink, pale, steppe }: Paint) => {
  line(ctx, ink, 0.03, [[0.05, -CROWN.h], [0.05, -0.78]]);
  for (const [k, r] of [0.034, 0.048, 0.062, 0.078].entries()) disc(ctx, withAlpha(lerpColor(pale, steppe, 0.12), 0.85 - k * 0.14), 0.07 + k * k * 0.018, -0.83 - k * 0.075, r, r * 0.86);
};

const whiteTent: Stage = (ctx, site) => {
  const { paint, colors, hand, roll } = site;
  finish(ctx, site, paint.felt, paint.feltShade, colors[1]);
  smoke(ctx, paint);
  door(ctx, paint, colors[2], colors[3], roll > 0.5);
  hand(0, -0.62, 0.12, roll < 0.5 ? STAND : { ...WALK }, 1);
};

const darkTent: Stage = (ctx, site) => {
  const { paint, colors, hand } = site;
  const base = contrastingColor(paint.steppe, [colors[0] === paint.blue ? paint.red : paint.blue, paint.red], 1.4);
  const inner: Site = { ...site, colors: [paint.gold, colors[1], colors[2], colors[3]] };
  finish(ctx, inner, base, lerpColor(base, paint.ink, 0.22), paint.felt);
  door(ctx, paint, contrastingColor(base, [colors[2], paint.gold, paint.felt], 1.4), paint.felt, false);
  hand(0, 0.62, 0.12, HOLD, -1);
};

/** On warm days the hem goes up and air blows through the slats. */
const summerTent: Stage = (ctx, site) => {
  const { paint, colors, hand, thin } = site;
  const { slat, slatFar, gold, worn, felt, feltShade } = paint;
  disc(ctx, worn, 0, 0, 0.49, 0.49 * FLAT);
  lattice(ctx, slatFar, undefined, HALF, Math.PI * 1.5, 1, thin);
  lattice(ctx, slat, gold, -HALF, -DOOR * 0.72, 1, thin);
  lattice(ctx, slat, gold, DOOR * 0.72, HALF, 1, thin);
  finish(ctx, { ...site, paint: { ...paint } }, felt, feltShade, colors[1]);
  // Open the wall again below the belt
  for (const [a, b] of [[-HALF, -DOOR * 0.72], [DOOR * 0.72, HALF]]) {
    poly(ctx, worn, [...arc(a, b, 0.512, 0), ...arc(b, a, 0.512, WALL * 0.68)]);
    lattice(ctx, slat, gold, a, b, 1, thin);
    curve(ctx, feltShade, 0.06, arc(a, b, 0.52, WALL * 0.76));
    curve(ctx, felt, 0.042, arc(a, b, 0.522, WALL * 0.785));
  }
  belt(ctx, colors[0], gold, WALL * 0.92, 0.045);
  smoke(ctx, paint);
  door(ctx, paint, colors[2], colors[3], true);
  hand(0, 0.6, 0.13, { ...SIT }, -1);
};

const WORKS: readonly Stage[] = [skeleton, halfCovered, raisingCrown, unfolding];
const HOMES: readonly Stage[] = [whiteTent, summerTent, darkTent];

// ── Animals: 1 long, feet on y = 0, looking right ───────────────────────────

function horse(ctx: Ctx, color: string, mane: string, ink: string, grazing: boolean, saddle?: string) {
  const far = lerpColor(color, ink, 0.22);
  for (const [x, dx] of [[-0.24, -0.03], [0.2, 0.05]]) line(ctx, far, 0.062, [[x, -0.4], [x + dx, -0.2], [x + dx - 0.01, -0.02]]);
  curve(ctx, mane, 0.075, [[-0.36, -0.55], [-0.46, -0.42], [-0.44, -0.2]]);
  shape(ctx, color, [[-0.37, -0.52], [-0.24, -0.64], [0.06, -0.6], [0.28, -0.62], [0.34, -0.46], [0.2, -0.33], [-0.1, -0.34], [-0.3, -0.32]]);
  for (const [x, dx] of [[-0.31, 0.02], [0.27, 0.0]]) {
    line(ctx, color, 0.066, [[x, -0.42], [x + dx - 0.02, -0.2], [x + dx, -0.02]]);
    line(ctx, ink, 0.06, [[x + dx, -0.03], [x + dx + 0.015, -0.02]], 'butt');
  }
  const head: Dot[] = grazing ? [[0.24, -0.6], [0.44, -0.4], [0.5, -0.2]] : [[0.22, -0.56], [0.38, -0.78], [0.44, -0.86]];
  curve(ctx, color, 0.16, head);
  const [hx, hy] = head[2];
  place(ctx, hx, hy, 1, () => {
    shape(ctx, color, [[-0.07, -0.05], [0.04, -0.08], [0.19, 0.02], [0.22, 0.08], [0.15, 0.11], [0.0, 0.07], [-0.08, 0.04]]);
    poly(ctx, color, [[-0.04, -0.05], [-0.01, -0.15], [0.03, -0.06]]);
    disc(ctx, ink, 0.055, -0.01, 0.014);
    disc(ctx, ink, 0.18, 0.055, 0.009);
  }, grazing ? 0.75 : 0.18);
  curve(ctx, mane, 0.065, head.map(([x, y], i): Dot => [x - (grazing ? -0.05 : 0.075) + (i === 2 ? 0.02 : 0), y - (grazing ? 0.055 : 0.03)]));
  if (saddle) {
    shape(ctx, saddle, [[-0.12, -0.62], [0.0, -0.6], [0.1, -0.64], [0.1, -0.44], [-0.1, -0.44]]);
    line(ctx, ink, 0.018, [[0.0, -0.46], [0.01, -0.3]]);
  }
}

function camel(ctx: Ctx, color: string, ink: string, load: string | undefined, trim: string) {
  const far = lerpColor(color, ink, 0.24);
  const tuft = lerpColor(color, ink, 0.4);
  for (const x of [-0.2, 0.22]) line(ctx, far, 0.06, [[x, -0.4], [x + 0.02, -0.2], [x, -0.02]]);
  curve(ctx, tuft, 0.035, [[-0.38, -0.52], [-0.46, -0.4], [-0.44, -0.3]]);
  curve(ctx, color, 0.12, [[0.26, -0.5], [0.44, -0.42], [0.52, -0.6], [0.5, -0.82]]);
  curve(ctx, tuft, 0.05, [[0.36, -0.38], [0.46, -0.36], [0.54, -0.46]]);
  shape(ctx, color, [[-0.4, -0.5], [-0.32, -0.64], [-0.24, -0.84], [-0.13, -0.86], [-0.06, -0.66], [0.03, -0.68], [0.12, -0.87], [0.22, -0.84], [0.3, -0.62], [0.34, -0.46], [0.2, -0.34], [-0.26, -0.34]]);
  for (const x of [-0.2, 0.16]) disc(ctx, tuft, x, -0.83, 0.065, 0.045);
  for (const x of [-0.3, 0.28]) {
    line(ctx, color, 0.066, [[x, -0.42], [x + 0.02, -0.2], [x, -0.03]]);
    line(ctx, tuft, 0.05, [[x - 0.01, -0.015], [x + 0.04, -0.015]]);
  }
  place(ctx, 0.5, -0.86, 1, () => {
    shape(ctx, color, [[-0.07, -0.05], [0.03, -0.09], [0.18, -0.04], [0.21, 0.03], [0.13, 0.08], [-0.04, 0.06]]);
    poly(ctx, tuft, [[-0.06, -0.04], [-0.04, -0.14], [0.02, -0.07]]);
    hoop(ctx, ink, 0.014, 0.05, -0.02, 0.02, 0.018, 0.1 * Math.PI, 0.9 * Math.PI);
    line(ctx, trim, 0.018, [[0.1, -0.06], [0.08, 0.07]]);
  });
  if (load) {
    disc(ctx, lerpColor(load, ink, 0.25), -0.03, -0.55, 0.13, 0.12);
    disc(ctx, load, -0.03, -0.55, 0.1, 0.09);
    hoop(ctx, trim, 0.02, -0.03, -0.55, 0.055, 0.05);
    line(ctx, trim, 0.024, [[-0.04, -0.68], [-0.02, -0.36]]);
  }
}

/** Dances with its wings up. */
function crane(ctx: Ctx, { felt, feltShade, ink, red }: Paint, leap: number) {
  for (const [x, dx] of [[-0.02, -0.1], [0.05, 0.12]]) line(ctx, ink, 0.024, [[x, -0.42], [x + dx * 0.6, -0.22], [x + dx * (1 - leap), -0.01 - leap * 0.12]]);
  shape(ctx, felt, [[-0.02, -0.56], [-0.2, -0.98], [-0.42, -1.04], [-0.38, -0.8], [-0.24, -0.6], [-0.1, -0.46]]);
  for (const [x, y] of [[-0.42, -1.04], [-0.44, -0.94], [-0.4, -0.84]]) line(ctx, ink, 0.045, [[x + 0.07, y + 0.05], [x, y]]);
  shape(ctx, feltShade, [[0.08, -0.54], [0.06, -0.96], [0.2, -1.1], [0.26, -0.9], [0.2, -0.6]]);
  shape(ctx, felt, [[-0.22, -0.46], [-0.06, -0.58], [0.14, -0.56], [0.18, -0.46], [0.04, -0.38], [-0.12, -0.38]]);
  for (const a of [0, 0.08, 0.16]) curve(ctx, ink, 0.035, [[-0.16, -0.46], [-0.26, -0.42 + a * 0.4], [-0.32, -0.32 + a]]);
  curve(ctx, felt, 0.05, [[0.14, -0.5], [0.28, -0.62], [0.26, -0.8], [0.32, -0.92]]);
  curve(ctx, ink, 0.04, [[0.27, -0.66], [0.26, -0.8], [0.31, -0.9]]);
  disc(ctx, felt, 0.33, -0.93, 0.045);
  disc(ctx, red, 0.32, -0.965, 0.03, 0.018);
  poly(ctx, ink, [[0.36, -0.95], [0.5, -0.99], [0.36, -0.91]]);
}

function sheep(ctx: Ctx, wool: string, face: string) {
  for (const x of [-0.22, -0.1, 0.12, 0.22]) line(ctx, face, 0.06, [[x, -0.24], [x, -0.03]]);
  for (const [x, y, r] of [[-0.25, -0.38, 0.16], [-0.08, -0.48, 0.17], [0.12, -0.47, 0.16], [0.24, -0.36, 0.15], [0, -0.32, 0.2]]) disc(ctx, wool, x, y, r);
  shape(ctx, face, [[0.3, -0.52], [0.44, -0.5], [0.5, -0.36], [0.42, -0.3], [0.32, -0.38]]);
  line(ctx, face, 0.05, [[0.31, -0.49], [0.23, -0.46]]);
}

// scheme-mode: semantic — steppe, felt and slats are mixed from the palette
export const yurtLatticeCamp: PatternGenerator = {
  name: 'yurt-lattice-camp',
  displayName: 'Yurt Lattice Camp',
  description:
    'Round felt tents on a wide steppe, some still under construction: slats cross and open like scissors, roof poles meet in the crown ring, and felt gets its cut horn ornaments. Horses, two-humped camels, cranes and kettles complete the camp.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;
    const tentSize = getParam(options, paramDefs, 'tentSize');
    const building = getParam(options, paramDefs, 'building');
    const camp = getParam(options, paramDefs, 'camp');
    const granularity = getParam(options, paramDefs, 'granularity');
    const plan = forkRand(rand);
    const layoutRand = forkRand(rand);
    const deckRand = forkRand(rand);
    const groundAt = forkPlaces(rand);

    const short = Math.min(width, height);
    const unit = short / Math.min(granularity, short / 72);
    const [cx, cy] = [width / 2, height / 2];
    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue, brights } = tones;
    const one = pool[0];
    const tint = (share: number) => lerpColor(bg, one, share);
    const steppe = rich ? lerpColor(relight(hue(88), night ? 24 : 70, night ? 36 : 44), night ? hue(200) : bg, night ? 0.12 : 0.28) : night ? tint(0.1) : tint(0.3);
    const felt = rich ? lerpColor(pale, hue(45), 0.05) : night ? lerpColor(one, pale, 0.25) : lerpColor(bg, pale, 0.65);
    const paint: Paint = {
      ...tones,
      steppe,
      worn: rich ? lerpColor(steppe, relight(hue(36), night ? 40 : 62, 40), 0.55) : night ? tint(0.2) : tint(0.18),
      under: lerpColor(steppe, ink, night ? 0.38 : 0.24),
      blade: rich ? relight(hue(110), night ? 38 : 48, 42) : night ? tint(0.28) : tint(0.5),
      felt,
      feltShade: lerpColor(felt, rich ? lerpColor(hue(230), ink, 0.3) : night ? bg : one, night ? 0.28 : 0.2),
      slat: rich ? relight(hue(14), night ? 58 : 46, 72) : night ? tint(0.8) : one,
      slatFar: rich ? lerpColor(relight(hue(14), night ? 40 : 34, 50), steppe, 0.3) : night ? tint(0.42) : tint(0.62),
      red: rich ? relight(hue(4), night ? 52 : 45, 70) : night ? tint(0.45) : lerpColor(one, bg, 0.1),
      blue: rich ? relight(hue(212), night ? 48 : 36, 56) : night ? tint(0.3) : lerpColor(one, ink, 0.2),
      gold: rich ? relight(hue(44), night ? 62 : 58, 84) : night ? one : lerpColor(bg, one, 0.12),
      wood: rich ? relight(hue(26), night ? 40 : 38, 46) : night ? tint(0.5) : tint(0.75),
      rope: rich ? lerpColor(relight(hue(36), 48, 40), ink, 0.12) : night ? tint(0.6) : tint(0.7),
      metal: rich ? lerpColor(ink, pale, 0.28) : night ? tint(0.26) : lerpColor(one, ink, 0.15),
      fire: rich ? relight(hue(28), 58, 92) : night ? pale : bg,
    };
    const { worn, under, blade, red, blue, gold, wood, metal, fire } = paint;

    ctx.fillStyle = steppe;
    ctx.fillRect(0, 0, width, height);

    const lie = 0.84;
    const items = wideToss(layoutRand, { width, height: height / lie, unit, pad: 0.35, focus: [(plan() - 0.5) * 0.36, 0.03 + (plan() - 0.5) * 0.08] }, [
      { radius: 0.208, jitter: 0.08 },
      { radius: 0.104, jitter: 0.18, fill: 1 },
      { radius: 0.042, jitter: 0.3, fill: 0.7 },
    ], 0.01).map((item) => ({ ...item, y: cy + (item.y - height / lie / 2) * lie }));

    // ── Grass in the wind, flowers, bare patches
    const cell = 0.115 * unit;
    for (let j = Math.floor(-cy / cell) - 1; j <= cy / cell + 1; j++) for (let i = Math.floor(-cx / cell) - 1; i <= cx / cell + 1; i++) {
      const [dx, dy, kind, size, more] = rolls(groundAt(i, j), 5);
      const [x, y] = [cx + (i + dx) * cell, cy + (j + dy) * cell];
      const s = unit * mix(0.02, 0.036, size);
      if (kind < 0.2) shape(ctx, lerpColor(steppe, blade, 0.3), [[-2.6, 0.1], [-1, -0.8], [0.8, -0.6], [2.8, -0.2], [1.4, 0.7], [-1, 0.8]].map(([a, b]): Dot => [x + a * s, y + b * s]));
      else if (kind < 0.75) for (const [a, b] of [[-0.5, 0.75], [0, 1.1], [0.5, 0.8]]) curve(ctx, blade, Math.max(0.9, s * 0.13), [[x + a * s * 0.7, y], [x + (a * 0.9 + 0.1) * s, y - b * s * 0.6], [x + (a * 1.2 + 0.45) * s, y - b * s]]);
      else if (kind < 0.86) for (const [a, b] of [[-0.7, 0], [0.1, -0.5], [0.7, 0.15]]) {
        const petal = contrastingColor(steppe, [pick(brights, more), felt], 1.4);
        line(ctx, blade, Math.max(0.8, s * 0.1), [[x + a * s, y + b * s], [x + a * s, y + (b - 0.55) * s]]);
        for (const q of [0, 1, 2, 3]) disc(ctx, petal, x + (a + Math.cos(q * 1.57) * 0.18) * s, y + (b - 0.65 + Math.sin(q * 1.57) * 0.18) * s, s * 0.14);
      } else if (kind < 0.92) for (const [a, b, r] of [[-0.4, 0, 0.36], [0.3, 0.1, 0.26]]) {
        disc(ctx, under, x + (a + 0.1) * s, y + (b + 0.12) * s, r * s, r * s * 0.6);
        disc(ctx, lerpColor(paint.feltShade, steppe, 0.35), x + a * s, y + b * s, r * s, r * s * 0.65);
      }
    }

    const deal = (count: number) => {
      const order = Array.from({ length: count }, (_, i) => i);
      const cards = rolls(deckRand, count);
      for (let i = count - 1; i > 0; i--) {
        const k = Math.floor(cards[i] * (i + 1));
        [order[i], order[k]] = [order[k], order[i]];
      }
      return order;
    };
    const near = (tier: number) => items.filter((item) => item.tier === tier).sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy));
    const seen = ({ x, y }: TossItem, room: number) => x > -room && x < width + room && y > -room && y < height + room;
    const things: { y: number; draw: () => void }[] = [];

    /** People of the camp: bright coats, a sash, a hat. */
    const team = (own: Rand, count: number) => Array.from({ length: count }, () => ({ look: dress(tones, steppe, own), hat: own(), kind: own(), sash: own() }));
    type Member = ReturnType<typeof team>[number];
    const person = ({ look, hat, kind, sash }: Member, x: number, y: number, h: number, pose: Pose, mirror = 1) => place(ctx, x, y, h, () => {
      disc(ctx, under, 0.05, 0.005, 0.2, 0.045);
      figure(ctx, look, pose, { hat: pick(['wrap', 'bobble', 'brim', 'cap'] as const, kind), hatColor: contrastingColor(look.top, [pick(brights, hat), felt, ink], 1.4) });
      const [hx, hy] = pose.hip;
      line(ctx, contrastingColor(look.top, [pick(brights, sash), gold, felt], 1.5), 0.035, [[hx - 0.07, hy - 0.035], [hx + 0.07, hy - 0.035]], 'butt');
    }, 0, mirror);

    // ── Tents
    const [works, homes, scenes] = [deal(WORKS.length), deal(HOMES.length), deal(12)];
    const tents = near(0);
    // Paths from tent to tent
    for (const tent of tents) {
      const next = tents.map((other) => ({ ...other, far: (other.x - tent.x) ** 2 + (other.y - tent.y) ** 2 })).filter(({ far }) => far > 0 && far < unit * unit).sort((a, b) => a.far - b.far).slice(0, 2);
      for (const other of next) if (seen(tent, unit * 0.5) || seen(other, unit * 0.5)) {
        const [a, b]: Dot[] = [[tent.x, tent.y + tent.r * 0.8], [other.x, other.y + other.r * 0.8]];
        const bend = (tent.x > other.x ? 1 : -1) * 0.12;
        curve(ctx, lerpColor(steppe, worn, 0.7), unit * 0.032, [a, [mix(a[0], b[0], 0.5) + (b[1] - a[1]) * bend, mix(a[1], b[1], 0.5) - (b[0] - a[0]) * bend * 0.6], b]);
      }
    }
    let [built, started] = [0, 0];
    for (const [n, tent] of tents.entries()) {
      const [stageRoll, a, b, c, d, roll] = rolls(tent.rand, 6);
      const crew = team(tent.rand, 2);
      // Even steps, so that tents in work and finished ones take turns
      const inWork = (n * 0.618 + stageRoll * 0.24 + 0.1) % 1 < building * 0.92;
      const stage = inWork ? WORKS[works[started++ % WORKS.length]] : HOMES[homes[built++ % HOMES.length]];
      if (!seen(tent, unit * 0.4)) continue;
      const s = tent.r * 1.66 * tentSize;
      const y = tent.y + tent.r * 0.52;
      const first = contrastingColor(felt, [pick([red, blue, ...brights], a), red, blue, ink], 2);
      const doorColor = contrastingColor(felt, [pick([red, blue, gold, ...brights], b), blue, red, ink], 1.6);
      const site: Site = {
        paint,
        roll,
        thin: Math.max(0.0145, 1.1 / s),
        colors: [first, contrastingColor(felt, [pick([red, blue, ...brights], c), blue, ink], 1.9), doorColor, contrastingColor(doorColor, [pick([gold, felt, red], d), gold, felt, ink], 1.5)],
        hand: (k, x, py, pose, mirror = 1, h = 0.44) => person(crew[k], x, py, h, pose, mirror),
      };
      things.push({ y: y + s * 0.12, draw: () => place(ctx, tent.x, y, s, () => {
        disc(ctx, worn, 0.0, 0.01, 0.68, 0.68 * FLAT * 1.1);
        disc(ctx, under, 0.07, 0.025, 0.55, 0.55 * FLAT);
        stage(ctx, site);
      }) });
    }

    // ── Life around them
    const coat = (roll: number) => contrastingColor(steppe, [pick(rich ? [relight(hue(22), night ? 46 : 34, 50), relight(hue(30), night ? 66 : 58, 48), felt, ink] : [felt, wood, ink], roll), wood, felt], 1.45);
    for (const [n, item] of near(1).entries()) {
      const [there, a, b, flip] = rolls(item.rand, 4);
      const crew = team(item.rand, 3);
      if (there > camp || !seen(item, unit * 0.22)) continue;
      const { x, r } = item;
      const y = item.y + r * 0.62;
      const m = flip < 0.5 ? -1 : 1;
      const scene = scenes[n % scenes.length];
      const shadow = (dx: number, wide: number) => disc(ctx, under, x + dx * r * m, y, wide * r, wide * r * 0.17);
      const animal = (dx: number, dy: number, s: number, draw: () => void, mirror = m) => place(ctx, x + dx * r * m, y + dy * r, s * r, draw, 0, mirror);
      const folk = (k: number, dx: number, dy: number, h: number, pose: Pose, mirror = 1) => person(crew[k], x + dx * r * m, y + dy * r, h * r, pose, mirror * m);
      things.push({ y, draw: () => {
        if (scene === 0) {
          // Mare and foal
          shadow(-0.1, 0.8);
          animal(-0.22, -0.12, 1.5, () => horse(ctx, coat(a), contrastingColor(coat(a), [ink, felt], 1.5), ink, true));
          animal(0.6, 0.06, 0.82, () => horse(ctx, coat((a + 0.3) % 1), contrastingColor(coat((a + 0.3) % 1), [ink, wood, felt], 1.4), ink, false), -m);
        } else if (scene === 1) {
          shadow(0, 0.8);
          animal(-0.1, 0, 1.7, () => camel(ctx, coat(0.3), ink, contrastingColor(coat(0.3), [pick([red, blue, ...brights], a), red], 1.4), gold));
          folk(0, 0.92, 0.05, 0.95, { ...STAND, arms: [[[-0.12, -0.66], [-0.22, -0.74]], [[0.1, -0.6], [0.06, -0.46]]] }, -1);
        } else if (scene === 2) {
          // Kettle on three legs
          disc(ctx, under, x, y, r * 0.66, r * 0.13);
          place(ctx, x, y, r, () => {
            for (const dx of [-0.24, 0, 0.24]) line(ctx, wood, 0.05, [[dx - 0.1, -0.03], [dx + 0.1, -0.05]]);
            for (const [dx, h] of [[-0.16, 0.3], [0.02, 0.38], [0.17, 0.26]]) shape(ctx, fire, [[dx - 0.09, -0.04], [dx - 0.05, -h * 0.6], [dx, -h], [dx + 0.07, -h * 0.5], [dx + 0.08, -0.04]]);
            for (const s of [-1, 0, 1]) line(ctx, metal, 0.04, [[s * 0.42, 0], [0, -1.0]]);
            line(ctx, metal, 0.022, [[0, -0.98], [0, -0.7]]);
            hoop(ctx, metal, 0.03, 0, -0.62, 0.27, 0.16, Math.PI, TAU);
            shape(ctx, metal, [[-0.33, -0.6], [0.33, -0.6], [0.29, -0.36], [0, -0.26], [-0.29, -0.36]]);
            line(ctx, lerpColor(metal, pale, 0.35), 0.05, [[-0.33, -0.6], [0.33, -0.6]]);
            for (const [k, dx] of [-0.13, 0.03, 0.18].entries()) curve(ctx, withAlpha(felt, 0.9), 0.035, [[dx, -0.68], [dx + 0.05, -0.8 - k * 0.03], [dx - 0.03, -0.92], [dx + 0.04, -1.05]]);
          });
          folk(0, -0.78, 0.04, 1.2, { ...STAND, arms: [[[0.14, -0.66], [0.3, -0.64]], [[0.14, -0.58], [0.3, -0.56]]] });
          folk(1, 0.7, 0.1, 1.15, SIT, -1);
        } else if (scene === 3) {
          // Children wrestle, a friend counts
          disc(ctx, worn, x, y, r * 0.85, r * 0.3);
          disc(ctx, under, x, y, r * 0.5, r * 0.1);
          const grip: Pose = { hip: [-0.12, -0.42], neck: [0.12, -0.62], arms: [[[0.24, -0.5], [0.4, -0.56]], [[0.26, -0.44], [0.42, -0.42]]], legs: [[[-0.16, -0.22], [-0.3, 0]], [[0.02, -0.24], [0.04, 0]]], nod: 0.25 };
          folk(0, -0.32, 0, 1.15, grip);
          folk(1, 0.32, 0, 1.15, grip, -1);
          folk(2, 0.86, -0.2, 0.95, CHEER, -1);
        } else if (scene === 4) {
          shadow(0, 0.75);
          animal(-0.4, 0, 1.15, () => crane(ctx, paint, a * 0.6), 1);
          animal(0.42, 0.04, 1.15, () => crane(ctx, paint, b * 0.6), -1);
        } else if (scene === 5) {
          // Fresh paint
          disc(ctx, under, x, y, r * 0.8, r * 0.12);
          const color = contrastingColor(steppe, [pick([red, blue, ...brights], a), red], 1.6);
          place(ctx, x - r * 0.42 * m, y, r * 2.3, () => door(ctx, paint, color, contrastingColor(color, [gold, felt], 1.5), false, 0, 0), 0.05 * m);
          folk(0, 0.36, 0.05, 1.2, { ...POINT, arms: [[[-0.1, -0.6], [-0.14, -0.44]], [[0.16, -0.62], [0.32, -0.6]]] }, -1);
          for (const [k, dx] of [0.72, 0.9].entries()) {
            rect(ctx, metal, x + m * dx * r - r * 0.075, y - r * 0.14, r * 0.15, r * 0.17, 1);
            disc(ctx, k ? gold : red, x + m * dx * r, y - r * 0.14, r * 0.075, r * 0.03);
          }
        } else if (scene === 6) {
          // Felt is rolled until it holds
          disc(ctx, under, x, y, r * 0.95, r * 0.14);
          poly(ctx, paint.feltShade, [[x - r * 0.75, y - r * 0.04], [x + r * 0.05, y - r * 0.04], [x + r * 0.16, y + r * 0.16], [x - r * 0.86, y + r * 0.16]]);
          horns(ctx, blue, x - r * 0.4, y + r * 0.05, r * 0.2, 1.6, 0.6);
          disc(ctx, felt, x + r * 0.16, y - r * 0.12, r * 0.24);
          curve(ctx, paint.rope, r * 0.035, Array.from({ length: 12 }, (_, k): Dot => [x + r * 0.16 + Math.cos(k * 0.75) * r * 0.2 * (1 - k / 13), y - r * 0.12 + Math.sin(k * 0.75) * r * 0.2 * (1 - k / 13)]));
          person(crew[0], x + r * 0.72, y + r * 0.06, r * 1.15, { ...STOOP, arms: [[[0.24, -0.44], [0.34, -0.32]], [[0.28, -0.42], [0.38, -0.26]]] }, -1);
          person(crew[1], x - r * 0.62, y - r * 0.08, r * 1.1, HOLD);
        } else if (scene === 7) {
          // A song with two strings
          disc(ctx, under, x, y, r * 0.75, r * 0.12);
          rect(ctx, wood, x - r * 0.42, y - r * 0.26, r * 0.5, r * 0.26, r * 0.04);
          person(crew[0], x - r * 0.18, y - r * 0.24, r * 1.2, { ...SIT, arms: [[[0.12, -0.3], [0.2, -0.42]], [[0.12, -0.18], [0.24, -0.12]]] });
          place(ctx, x + r * 0.12, y - r * 0.34, r, () => {
            line(ctx, wood, 0.05, [[0, 0.1], [0.04, -0.62]]);
            poly(ctx, contrastingColor(wood, [gold, red], 1.4), [[-0.15, -0.12], [0.15, -0.1], [0.19, 0.2], [-0.19, 0.18]]);
            for (const dx of [-0.02, 0.03]) line(ctx, felt, 0.013, [[dx, 0.16], [dx + 0.03, -0.58]]);
            shape(ctx, wood, [[-0.02, -0.6], [0.06, -0.74], [0.18, -0.68], [0.16, -0.6], [0.07, -0.6]]);
            line(ctx, ink, 0.025, [[-0.14, 0.02], [0.34, 0.09]]);
          });
          person(crew[1], x + r * 0.66, y + r * 0.08, r * 1.1, { ...CHEER }, -1);
          person(crew[2], x - r * 0.86, y + r * 0.05, r * 0.85, { ...SIT }, 1);
        } else if (scene === 8) {
          // A small flock and somebody who counts it
          for (const [k, [dx, dy]] of ([[-0.6, -0.2], [0.05, -0.32], [-0.22, 0.08], [0.42, -0.02]] as Dot[]).entries()) {
            disc(ctx, under, x + dx * r, y + dy * r, r * 0.26, r * 0.06);
            place(ctx, x + dx * r, y + dy * r, r * 0.62, () => sheep(ctx, k === 2 ? contrastingColor(steppe, [ink, wood], 1.4) : felt, k === 2 ? wood : ink), 0, k % 2 ? 1 : -1);
          }
          person(crew[0], x + r * 0.9, y + r * 0.05, r * 1.15, POINT, -1);
        } else if (scene === 9) {
          // Rider with a catching pole
          shadow(0, 0.75);
          animal(0, 0, 1.6, () => {
            line(ctx, wood, 0.026, [[-0.2, -0.7], [0.62, -1.2]]);
            hoop(ctx, paint.rope, 0.018, 0.68, -1.16, 0.07, 0.09);
            horse(ctx, coat(b), contrastingColor(coat(b), [ink, felt], 1.5), ink, false, red);
            place(ctx, 0.02, -0.58, 0.68, () => {
              const { look } = crew[0];
              figure(ctx, look, { ...SIT, hip: [0, -0.06], arms: [[[0.1, -0.2], [0.2, -0.3]], [[0.12, -0.18], [0.24, -0.22]]], legs: [[[0.12, 0.08], [0.06, 0.32]], [[0.14, 0.1], [0.08, 0.34]]] }, { hat: 'brim', hatColor: contrastingColor(look.top, [gold, ink, felt], 1.4) });
            });
          });
        } else if (scene === 10) {
          // Carpets in the sun
          disc(ctx, under, x, y, r * 0.85, r * 0.1);
          for (const s of [-0.8, 0.8]) line(ctx, wood, r * 0.05, [[x + s * r, y], [x + s * r, y - r * 0.95]]);
          line(ctx, paint.rope, Math.max(1, r * 0.025), [[x - r * 0.8, y - r * 0.92], [x + r * 0.8, y - r * 0.92]]);
          for (const [k, [dx, w]] of ([[-0.36, 0.62], [0.34, 0.6]] as Dot[]).entries()) {
            const color = contrastingColor(steppe, [pick([red, blue, ...brights], (a + k * 0.45) % 1), k ? blue : red], 1.6);
            const trim = contrastingColor(color, [gold, felt], 1.5);
            place(ctx, x + dx * r, y - r * 0.92, r, () => {
              rect(ctx, color, -w / 2, 0, w, 0.66);
              for (const cy2 of [0.12, 0.54]) for (const cx2 of [-0.2, 0, 0.2]) poly(ctx, trim, [[cx2 - 0.07, cy2], [cx2, cy2 - 0.06], [cx2 + 0.07, cy2], [cx2, cy2 + 0.06]]);
              horns(ctx, trim, 0, 0.34, 0.24, 1);
              for (let q = 0; q < 8; q++) line(ctx, trim, 0.022, [[-w / 2 + 0.04 + q * (w - 0.08) / 7, 0.66], [-w / 2 + 0.04 + q * (w - 0.08) / 7, 0.74]]);
            });
          }
          person(crew[0], x + r * 0.02, y + r * 0.08, r * 1.05, HOLD, m);
        } else {
          // A cart with roof poles and the best chest
          disc(ctx, under, x, y, r * 0.85, r * 0.12);
          place(ctx, x, y, r, () => {
            for (let k = 0; k < 5; k++) line(ctx, k % 2 ? paint.slat : wood, 0.035, [[-0.85 + k * 0.03, -0.5 - k * 0.035], [0.72 + k * 0.03, -0.62 - k * 0.035]]);
            rect(ctx, red, -0.36, -0.78, 0.5, 0.34, 0.02);
            horns(ctx, gold, -0.11, -0.6, 0.2, 1);
            line(ctx, gold, 0.03, [[-0.36, -0.7], [0.14, -0.7]], 'butt');
            line(ctx, wood, 0.08, [[-0.62, -0.42], [0.95, -0.4]]);
            for (const dx of [-0.2]) {
              hoop(ctx, wood, 0.07, dx, -0.32, 0.29);
              for (let k = 0; k < 4; k++) line(ctx, wood, 0.032, [[dx - Math.cos(k * 0.785) * 0.28, -0.32 - Math.sin(k * 0.785) * 0.28], [dx + Math.cos(k * 0.785) * 0.28, -0.32 + Math.sin(k * 0.785) * 0.28]]);
              disc(ctx, metal, dx, -0.32, 0.06);
            }
          }, 0, m);
          folk(0, 0.66, 0.05, 1.05, { ...CARRY }, -1);
        }
      } });
    }

    // ── Odds and ends
    if (unit * 0.042 > 5) for (const item of near(2)) {
      const [kind, a, flip] = rolls(item.rand, 3);
      if (kind > 0.35 + camp * 0.65 || !seen(item, unit * 0.08)) continue;
      const { x, r } = item;
      const y = item.y + r * 0.6;
      things.push({ y, draw: () => {
        disc(ctx, under, x + r * 0.08, y, r * 0.6, r * 0.13);
        place(ctx, x, y, r * 1.7, () => {
          if (kind < 0.3) sheep(ctx, felt, ink);
          else if (kind < 0.48) {
            // Marmot, who was here first
            const fur = contrastingColor(steppe, [wood, lerpColor(wood, felt, 0.45), ink], 1.45);
            shape(ctx, fur, [[-0.2, 0], [-0.22, -0.3], [-0.1, -0.56], [0.1, -0.56], [0.2, -0.3], [0.2, 0]]);
            disc(ctx, fur, 0.02, -0.66, 0.17, 0.15);
            disc(ctx, lerpColor(fur, felt, 0.45), 0.03, -0.24, 0.11, 0.17);
            disc(ctx, ink, 0.1, -0.69, 0.024);
            disc(ctx, ink, 0.18, -0.64, 0.028, 0.022);
            line(ctx, fur, 0.06, [[0.12, -0.42], [0.2, -0.34]]);
          } else if (kind < 0.64) {
            // Saddle on a post
            line(ctx, wood, 0.08, [[-0.3, 0], [-0.3, -0.42]]);
            line(ctx, wood, 0.08, [[0.3, 0], [0.3, -0.42]]);
            line(ctx, wood, 0.08, [[-0.42, -0.44], [0.42, -0.44]]);
            const leather = contrastingColor(steppe, [pick([red, blue], a), red], 1.5);
            shape(ctx, leather, [[-0.3, -0.7], [-0.16, -0.56], [0.12, -0.56], [0.28, -0.72], [0.24, -0.2], [-0.22, -0.2]]);
            line(ctx, gold, 0.045, [[-0.2, -0.3], [0.21, -0.3]]);
          } else if (kind < 0.82) {
            // Milk pails
            for (const [dx, s] of [[-0.2, 1], [0.24, 0.8]]) {
              poly(ctx, wood, [[dx - 0.18 * s, -0.42 * s], [dx + 0.18 * s, -0.42 * s], [dx + 0.14 * s, 0], [dx - 0.14 * s, 0]]);
              disc(ctx, felt, dx, -0.42 * s, 0.18 * s, 0.055 * s);
              hoop(ctx, metal, 0.03, dx, -0.42 * s, 0.17 * s, 0.2 * s, Math.PI, TAU);
              line(ctx, metal, 0.035, [[dx - 0.165 * s, -0.24 * s], [dx + 0.165 * s, -0.24 * s]], 'butt');
            }
          } else {
            // Folded lattice, waiting
            for (let k = 0; k < 5; k++) {
              line(ctx, paint.slat, 0.05, [[-0.4 + k * 0.16, 0], [-0.24 + k * 0.16, -0.5]]);
              line(ctx, paint.slat, 0.05, [[-0.24 + k * 0.16, 0], [-0.4 + k * 0.16, -0.5]]);
            }
            for (let k = 0; k < 5; k++) disc(ctx, gold, -0.32 + k * 0.16, -0.25, 0.03);
          }
        }, 0, flip < 0.5 ? -1 : 1);
      } });
    }
    things.sort((p, q) => p.y - q.y);
    for (const { draw } of things) draw();
  },
};
