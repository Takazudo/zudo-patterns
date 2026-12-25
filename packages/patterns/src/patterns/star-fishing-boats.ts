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
  { type: 'slider', key: 'boatSize', label: 'Boat Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'starCatch', label: 'Star Catch', min: 0.35, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'night', label: 'Night', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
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
const SIT: Pose = { hip: [0, -0.05], neck: [-0.03, -0.37], arms: [[[0.08, -0.24], [0.2, -0.26]], [[0.09, -0.2], [0.24, -0.2]]], legs: [[[0.16, -0.16], [0.28, 0]], [[0.18, -0.1], [0.32, 0.01]]] };
const POINT: Pose = { hip: [0, -0.46], neck: [0.02, -0.77], arms: [[[-0.12, -0.62], [-0.06, -0.48]], [[0.17, -0.74], [0.32, -0.82]]], legs: [[[-0.05, -0.23], [-0.09, 0]], [[0.06, -0.23], [0.08, 0]]], nod: -0.1 };
const CHEER: Pose = { hip: [0, -0.46], neck: [0, -0.78], arms: [[[-0.16, -0.84], [-0.2, -1.0]], [[0.17, -0.84], [0.22, -1.0]]], legs: [[[-0.07, -0.23], [-0.11, 0]], [[0.07, -0.23], [0.1, 0]]], nod: -0.12 };
const HOLD: Pose = { hip: [0, -0.46], neck: [0, -0.78], arms: [[[-0.1, -0.6], [-0.05, -0.46]], [[0.13, -0.62], [0.19, -0.8]]], legs: [[[-0.05, -0.23], [-0.08, 0]], [[0.05, -0.23], [0.08, 0]]] };

interface Paint extends Tones {
  sea: string;
  gold: string;
  warm: string;
  white: string;
  wood: string;
  plank: string;
  rope: string;
  red: string;
  teal: string;
  violet: string;
  moon: string;
  crater: string;
}

/** Light around something that shines, in flat rings. */
function halo(ctx: Ctx, color: string, x: number, y: number, r: number, strength = 1) {
  for (const [share, alpha] of [[1, 0.13], [0.72, 0.17], [0.46, 0.24]]) disc(ctx, withAlpha(color, alpha * strength), x, y, r * share);
}

function star(ctx: Ctx, color: string, x: number, y: number, r: number, turn = 0, points = 5, inner = 0.5) {
  const path = Array.from({ length: points * 2 }, (_, i): Dot => {
    const a = (i / (points * 2)) * TAU - Math.PI / 2 + turn;
    return [x + Math.cos(a) * r * (i % 2 ? inner : 0.88), y + Math.sin(a) * r * (i % 2 ? inner : 0.88)];
  });
  poly(ctx, color, path);
  ctx.strokeStyle = color;
  ctx.lineWidth = r * 0.24;
  ctx.lineJoin = 'round';
  ctx.stroke();
}

/** Two dots and a smile, for things that do not mind being caught. */
function smile(ctx: Ctx, color: string, x: number, y: number, r: number) {
  for (const s of [-1, 1]) disc(ctx, color, x + s * r * 0.42, y - r * 0.12, r * 0.12, r * 0.15);
  hoop(ctx, color, r * 0.12, x, y + r * 0.02, r * 0.3, r * 0.26, 0.15 * Math.PI, 0.85 * Math.PI);
}

// ── What bites: about 1 wide around (0, 0) ──────────────────────────────────

type Catch = (ctx: Ctx, paint: Paint) => void;

const goldStar: Catch = (ctx, { gold, warm, ink }) => {
  halo(ctx, warm, 0, 0, 0.95);
  star(ctx, gold, 0, 0, 0.5, 0.12);
  smile(ctx, ink, 0.01, 0.0, 0.26);
};
const ringPlanet: Catch = (ctx, { gold, warm, violet, white, ink }) => {
  halo(ctx, warm, 0, 0, 0.8, 0.8);
  place(ctx, 0, 0, 1, () => {
    hoop(ctx, gold, 0.075, 0, 0, 0.56, 0.16, Math.PI, TAU);
    disc(ctx, violet, 0, 0, 0.33);
    within(ctx, () => ctx.arc(0, 0, 0.33, 0, TAU), () => {
      for (const [y, w] of [[-0.16, 0.07], [0.02, 0.09], [0.2, 0.06]]) line(ctx, lerpColor(violet, white, 0.35), w, [[-0.4, y], [0.4, y]], 'butt');
      disc(ctx, withAlpha(ink, 0.2), 0.16, 0.1, 0.34);
    });
    hoop(ctx, gold, 0.075, 0, 0, 0.56, 0.16, 0, Math.PI);
  }, -0.35);
};
const comet: Catch = (ctx, { gold, warm, white, ink }) => {
  halo(ctx, warm, 0.22, 0, 0.6);
  for (const [y, long, w] of [[-0.14, 0.75, 0.08], [0, 1.05, 0.13], [0.14, 0.62, 0.08]]) curve(ctx, y ? warm : lerpColor(warm, white, 0.5), w, [[0.2, y * 0.8], [0.2 - long * 0.5, y * 1.2 + 0.05], [0.2 - long, y * 1.5 - 0.04]]);
  star(ctx, gold, 0.24, 0, 0.32, 0.2);
  smile(ctx, ink, 0.25, 0.01, 0.17);
};
/** A comet that has noticed that it is a fish. */
const cometFish: Catch = (ctx, { gold, warm, teal, white, ink }) => {
  halo(ctx, warm, 0.05, 0, 0.75, 0.7);
  for (const s of [-1, 0, 1]) curve(ctx, s ? warm : gold, 0.075, [[-0.25, s * 0.08], [-0.5, s * 0.17 + 0.03], [-0.78, s * 0.26 - 0.03]]);
  shape(ctx, teal, [[0.5, 0.0], [0.3, -0.21], [-0.05, -0.24], [-0.34, 0], [-0.05, 0.24], [0.3, 0.21]]);
  poly(ctx, gold, [[-0.02, -0.2], [0.18, -0.4], [0.24, -0.18]]);
  for (const x of [-0.12, 0.02, 0.16]) hoop(ctx, lerpColor(teal, white, 0.4), 0.03, x - 0.08, 0, 0.09, 0.14, -0.4 * Math.PI, 0.4 * Math.PI);
  disc(ctx, white, 0.33, -0.05, 0.065);
  disc(ctx, ink, 0.345, -0.05, 0.034);
  curve(ctx, ink, 0.022, [[0.47, 0.06], [0.4, 0.09], [0.34, 0.07]]);
};
/** Stars that hold hands. */
const starSign: Catch = (ctx, { gold, warm, white }) => {
  const dots: Dot[] = [[0.5, -0.05], [0.2, -0.26], [-0.18, -0.2], [-0.52, -0.34], [-0.36, 0.02], [-0.56, 0.3], [-0.14, 0.18], [0.24, 0.2], [0.5, -0.05]];
  halo(ctx, warm, 0, 0, 0.75, 0.7);
  line(ctx, withAlpha(white, 0.75), 0.026, dots);
  for (const [i, [x, y]] of dots.slice(0, 8).entries()) star(ctx, i % 3 ? white : gold, x, y, i % 3 ? 0.07 : 0.11, i);
  star(ctx, gold, 0.27, -0.03, 0.05);
};
const jelly: Catch = (ctx, { violet, warm, white, gold, ink }) => {
  halo(ctx, warm, 0, 0, 0.8, 0.7);
  for (const [i, x] of [-0.22, -0.08, 0.08, 0.22].entries()) curve(ctx, i % 2 ? gold : lerpColor(violet, white, 0.45), 0.045, [[x, 0.02], [x + 0.06, 0.2], [x - 0.05, 0.36], [x + 0.03, 0.54]]);
  ctx.fillStyle = violet;
  ctx.beginPath();
  ctx.moveTo(-0.38, 0.06);
  ctx.bezierCurveTo(-0.42, -0.56, 0.42, -0.56, 0.38, 0.06);
  ctx.quadraticCurveTo(0.25, -0.05, 0.13, 0.06);
  ctx.quadraticCurveTo(0, -0.05, -0.13, 0.06);
  ctx.quadraticCurveTo(-0.25, -0.05, -0.38, 0.06);
  ctx.fill();
  for (const [x, y, r] of [[-0.2, -0.24, 0.045], [0.05, -0.32, 0.06], [0.22, -0.2, 0.04]]) star(ctx, white, x, y, r);
  smile(ctx, ink, 0, -0.1, 0.17);
};
const swirl: Catch = (ctx, { violet, warm, gold, white }) => {
  halo(ctx, warm, 0, 0, 0.85, 0.7);
  for (const [k, color] of [violet, gold, lerpColor(violet, white, 0.5), warm].entries()) curve(ctx, color, 0.085, Array.from({ length: 12 }, (_, i): Dot => {
    const t = i / 11;
    const a = (k / 4) * TAU + t * 3.6;
    return [Math.cos(a) * (0.06 + t * 0.44), Math.sin(a) * (0.06 + t * 0.34)];
  }));
  disc(ctx, white, 0, 0, 0.11, 0.09);
};
const littleMoon: Catch = (ctx, { moon, crater, warm, ink }) => {
  halo(ctx, warm, 0, 0, 0.8);
  disc(ctx, moon, 0, 0, 0.38);
  for (const [x, y, r] of [[-0.18, -0.16, 0.07], [0.2, -0.2, 0.05], [0.24, 0.12, 0.07], [-0.22, 0.18, 0.05]]) disc(ctx, crater, x, y, r, r * 0.85);
  for (const s of [-1, 1]) hoop(ctx, ink, 0.028, s * 0.11, 0, 0.05, 0.045, 0.1 * Math.PI, 0.9 * Math.PI);
  hoop(ctx, ink, 0.025, 0, 0.1, 0.06, 0.05, 0.1 * Math.PI, 0.9 * Math.PI);
};
/** Everybody pulls up one of these now and then. */
const oldBoot: Catch = (ctx, { wood, plank, gold, warm, ink }) => {
  halo(ctx, warm, -0.08, -0.36, 0.42, 0.9);
  star(ctx, gold, -0.12, -0.36, 0.17, 0.3);
  star(ctx, gold, 0.06, -0.33, 0.12, -0.3);
  shape(ctx, wood, [[-0.26, -0.28], [0.16, -0.28], [0.15, 0.02], [0.4, 0.08], [0.5, 0.24], [0.44, 0.33], [-0.24, 0.33], [-0.27, 0.02]]);
  line(ctx, ink, 0.06, [[-0.24, 0.35], [0.45, 0.35]]);
  line(ctx, plank, 0.05, [[-0.26, -0.27], [0.16, -0.27]]);
  for (const y of [-0.14, -0.04]) line(ctx, plank, 0.03, [[0.0, y], [0.14, y + 0.03]]);
};
const starRay: Catch = (ctx, { teal, white, warm, gold, ink }) => {
  halo(ctx, warm, 0, 0, 0.75, 0.7);
  curve(ctx, teal, 0.045, [[0, 0.2], [0.06, 0.42], [-0.04, 0.6]]);
  shape(ctx, teal, [[0, -0.32], [0.2, -0.18], [0.56, 0.06], [0.24, 0.1], [0, 0.26], [-0.24, 0.1], [-0.56, 0.06], [-0.2, -0.18]]);
  for (const [x, y] of [[-0.3, 0.02], [0.3, 0.02], [-0.14, 0.09], [0.14, 0.09]]) star(ctx, x > 0 ? gold : white, x, y, 0.055);
  smile(ctx, ink, 0, -0.1, 0.2);
};
const CATCHES: readonly Catch[] = [goldStar, ringPlanet, cometFish, starSign, comet, jelly, littleMoon, starRay, swirl, oldBoot];

// ── On board ────────────────────────────────────────────────────────────────

function cat(ctx: Ctx, color: string, eye: string, x: number, y: number, s: number, mirror = 1) {
  place(ctx, x, y, s, () => {
    curve(ctx, color, 0.12, [[-0.24, -0.08], [-0.52, -0.12], [-0.54, -0.42], [-0.42, -0.5]]);
    shape(ctx, color, [[-0.28, 0], [-0.3, -0.3], [-0.05, -0.56], [0.14, -0.5], [0.2, 0]]);
    disc(ctx, color, 0.1, -0.68, 0.22, 0.19);
    for (const dx of [-0.05, 0.25]) poly(ctx, color, [[dx - 0.08, -0.78], [dx, -1.0], [dx + 0.09, -0.78]]);
    for (const dx of [0.06, 0.2]) disc(ctx, eye, dx, -0.69, 0.032, 0.04);
  }, 0, mirror);
}

/** A net full of light, hung from (0, 0). */
function haul(ctx: Ctx, paint: Paint, size: number, count: number) {
  const { warm, gold, rope, violet, white } = paint;
  place(ctx, 0, 0, size, () => {
    halo(ctx, warm, 0, 0.55, 0.85);
    const spots: Dot[] = [[0, 0.78], [-0.2, 0.62], [0.2, 0.62], [0, 0.5], [-0.17, 0.36], [0.17, 0.38], [0, 0.24]];
    for (const [i, [x, y]] of spots.slice(0, count).entries()) star(ctx, [gold, white, gold, lerpColor(violet, white, 0.35)][i % 4], x, y, 0.15, i * 0.7);
    const bag: Dot[] = [[0, 0], [-0.24, 0.28], [-0.4, 0.66], [-0.2, 0.96], [0.2, 0.96], [0.4, 0.66], [0.24, 0.28]];
    ctx.strokeStyle = rope;
    ctx.lineWidth = 0.032;
    ctx.beginPath();
    traceShape(ctx, bag);
    ctx.stroke();
    for (const t of [-0.6, -0.2, 0.2, 0.6]) curve(ctx, rope, 0.02, [[0, 0.02], [t * 0.38, 0.4], [t * 0.56, 0.68], [t * 0.2, 0.98]]);
    for (const [y, w] of [[0.28, 0.23], [0.46, 0.33], [0.64, 0.39], [0.82, 0.33]]) curve(ctx, rope, 0.02, [[-w, y], [0, y + 0.07], [w, y]]);
  });
}

/** Rod from the hands at (x, y), with a catch on the line. */
function rod(ctx: Ctx, paint: Paint, x: number, y: number, tip: Dot, drop: number, bite: Catch, size: number) {
  curve(ctx, paint.plank, 0.016, [[x - 0.05, y + 0.05], [mix(x, tip[0], 0.55), mix(y, tip[1], 0.72)], tip]);
  line(ctx, paint.rope, 0.008, [tip, [tip[0], tip[1] + drop - size * 0.4]]);
  place(ctx, tip[0], tip[1] + drop, size, () => bite(ctx, paint));
}

function lantern(ctx: Ctx, { warm, gold, ink }: Paint, x: number, y: number, s: number) {
  halo(ctx, warm, x, y, s * 3.4);
  rect(ctx, gold, x - s * 0.42, y - s * 0.5, s * 0.84, s, s * 0.2);
  for (const dy of [-0.56, 0.5]) rect(ctx, ink, x - s * 0.54, y + dy * s - s * 0.08, s * 1.08, s * 0.18, s * 0.05);
  hoop(ctx, ink, s * 0.1, x, y - s * 0.72, s * 0.24);
}

interface Trip {
  paint: Paint;
  rolls: number[];
  colors: string[];
  /** Somebody on board; the clothes come from `n`. */
  crew: (n: number, x: number, y: number, h: number, pose: Pose, mirror?: number) => void;
  bites: Catch[];
  /** How many stars a net holds. */
  load: number;
}

/** 1 long, floats on y = 0, the bow is on the right. */
type Vessel = (ctx: Ctx, trip: Trip) => void;

const ROD_ARMS: Pose = { ...STAND, arms: [[[0.1, -0.62], [0.24, -0.66]], [[0.14, -0.56], [0.28, -0.62]]] };
const ROD_SIT: Pose = { ...SIT, arms: [[[0.1, -0.24], [0.22, -0.32]], [[0.12, -0.2], [0.26, -0.28]]] };

function planks(ctx: Ctx, { ink, white }: Paint, color: string, trim: string, points: readonly Dot[]) {
  shape(ctx, color, points);
  within(ctx, () => traceShape(ctx, points), () => {
    for (const y of [-0.09, -0.03, 0.03]) line(ctx, lerpColor(color, ink, 0.24), 0.01, [[-0.6, y], [0.6, y]], 'butt');
    line(ctx, lerpColor(color, white, 0.14), 0.02, [[-0.6, -0.135], [0.6, -0.135]], 'butt');
  });
  curve(ctx, trim, 0.032, points.slice(0, 4));
}

const rowingBoat: Vessel = (ctx, { paint, rolls: r, colors, crew, bites, load }) => {
  crew(0, -0.12, -0.12, 0.42, ROD_SIT);
  cat(ctx, paint.ink, paint.gold, -0.36, -0.14, 0.17);
  planks(ctx, paint, colors[0], colors[1], [[-0.52, -0.22], [-0.3, -0.14], [0.2, -0.13], [0.54, -0.26], [0.42, 0.02], [0.2, 0.12], [-0.3, 0.12], [-0.46, 0.0]]);
  line(ctx, paint.plank, 0.02, [[-0.06, -0.2], [-0.34, 0.1]]);
  rod(ctx, paint, 0.0, -0.24, [0.6, -0.66], 0.24, bites[0], 0.24);
  bucketOf(ctx, paint, 0.25, -0.12, 0.13, Math.ceil(load / 2), r[1]);
};

/** A pail of stars. */
function bucketOf(ctx: Ctx, { warm, gold, white, rope, ink }: Paint, x: number, y: number, s: number, count: number, roll: number) {
  halo(ctx, warm, x, y - s * 0.9, s * 1.5);
  for (const [i, [dx, dy]] of ([[-0.25, -0.98], [0.25, -1.0], [0, -1.24], [0.05, -0.9]] as Dot[]).slice(0, count).entries()) star(ctx, i % 3 === 1 ? white : gold, x + dx * s, y + dy * s, s * 0.32, roll * 6 + i);
  poly(ctx, rope, [[x - s * 0.5, y - s * 0.9], [x + s * 0.5, y - s * 0.9], [x + s * 0.38, y], [x - s * 0.38, y]]);
  line(ctx, lerpColor(rope, ink, 0.35), s * 0.09, [[x - s * 0.47, y - s * 0.62], [x + s * 0.47, y - s * 0.62]], 'butt');
}

const trawler: Vessel = (ctx, { paint, colors, crew, load }) => {
  const { ink, white, gold, warm, plank, rope } = paint;
  line(ctx, plank, 0.028, [[-0.1, -0.12], [-0.1, -0.9]]);
  line(ctx, plank, 0.022, [[-0.1, -0.52], [-0.5, -0.84]]);
  line(ctx, rope, 0.008, [[-0.1, -0.88], [-0.5, -0.84], [-0.5, -0.72]]);
  line(ctx, rope, 0.008, [[-0.1, -0.88], [0.48, -0.24]]);
  place(ctx, -0.5, -0.73, 1, () => haul(ctx, paint, 0.4, load));
  rect(ctx, white, 0.02, -0.5, 0.3, 0.36, 0.02);
  rect(ctx, colors[1], -0.01, -0.55, 0.36, 0.06, 0.015);
  halo(ctx, warm, 0.18, -0.36, 0.2, 0.8);
  for (const x of [0.07, 0.19]) rect(ctx, gold, x, -0.43, 0.09, 0.11, 0.015);
  rect(ctx, colors[2], 0.1, -0.72, 0.1, 0.18);
  rect(ctx, ink, 0.09, -0.74, 0.12, 0.04);
  crew(0, -0.24, -0.13, 0.4, { ...POINT, arms: [[[-0.12, -0.62], [-0.06, -0.48]], [[-0.12, -0.84], [-0.3, -0.92]]] });
  planks(ctx, paint, colors[0], white, [[-0.52, -0.19], [-0.3, -0.15], [0.22, -0.16], [0.56, -0.3], [0.44, 0.04], [0.2, 0.13], [-0.36, 0.13], [-0.48, 0.02]]);
  for (const x of [-0.24, 0.0, 0.24]) {
    disc(ctx, ink, x, -0.02, 0.042);
    disc(ctx, lerpColor(paint.rope, ink, 0.2), x, -0.02, 0.02);
  }
};

const patchSail: Vessel = (ctx, { paint, rolls: r, colors, crew, bites }) => {
  const { plank, white, rope, ink } = paint;
  line(ctx, plank, 0.028, [[0.02, -0.1], [0.02, -1.08]]);
  ctx.fillStyle = colors[1];
  ctx.beginPath();
  ctx.moveTo(0.06, -1.04);
  ctx.quadraticCurveTo(0.44, -0.66, 0.46, -0.3);
  ctx.lineTo(0.06, -0.26);
  ctx.fill();
  ctx.fillStyle = white;
  ctx.beginPath();
  ctx.moveTo(-0.02, -0.98);
  ctx.quadraticCurveTo(-0.32, -0.66, -0.42, -0.32);
  ctx.lineTo(-0.02, -0.28);
  ctx.fill();
  // Patches with stitches
  for (const [x, y, s, color, a] of [[0.2, -0.56, 0.13, colors[2], 0.2], [0.12, -0.8, 0.09, white, -0.2], [-0.17, -0.45, 0.12, colors[0], -0.15]] as const) place(ctx, x, y, s, () => {
    rect(ctx, color, -0.5, -0.5, 1, 1, 0.08);
    for (const k of [-0.3, 0, 0.3]) for (const side of [-0.5, 0.5]) line(ctx, ink, 0.06, [[k, side - 0.1], [k, side + 0.1]]);
  }, a);
  star(ctx, paint.gold, 0.2, -0.4, 0.05, r[0] * 3);
  line(ctx, rope, 0.008, [[0.02, -1.06], [0.52, -0.24]]);
  crew(0, -0.33, -0.13, 0.38, { ...ROD_SIT }, -1);
  planks(ctx, paint, colors[0], colors[2], [[-0.54, -0.25], [-0.3, -0.15], [0.2, -0.14], [0.54, -0.25], [0.42, 0.02], [0.2, 0.12], [-0.3, 0.12], [-0.44, 0.02]]);
  rod(ctx, paint, -0.43, -0.25, [-0.72, -0.56], 0.22, bites[0], 0.23);
  cat(ctx, white, ink, 0.4, -0.18, 0.17, -1);
};

/** Folded from a chart. The cat is the captain. */
const paperBoat: Vessel = (ctx, { paint, colors, bites, rolls: r }) => {
  const { white, sea, ink, plank, rope } = paint;
  const fold = lerpColor(white, sea, 0.24);
  poly(ctx, fold, [[-0.18, -0.2], [0.02, -0.62], [0.2, -0.2]]);
  poly(ctx, white, [[-0.18, -0.2], [0.02, -0.62], [0.04, -0.2]]);
  cat(ctx, ink, paint.gold, 0.26, -0.2, 0.3);
  poly(ctx, white, [[-0.56, -0.3], [0.56, -0.3], [0.36, 0.1], [-0.36, 0.1]]);
  poly(ctx, fold, [[-0.56, -0.3], [0.0, -0.1], [0.0, 0.1], [-0.36, 0.1]]);
  poly(ctx, lerpColor(white, sea, 0.1), [[0.56, -0.3], [0.0, -0.1], [0.0, 0.1], [0.36, 0.1]]);
  for (const [x, y] of [[0.16, -0.04], [0.28, -0.12], [0.24, 0.02], [0.4, -0.16]]) star(ctx, colors[0], x, y, 0.022, r[0]);
  line(ctx, colors[0], 0.008, [[0.16, -0.04], [0.28, -0.12], [0.24, 0.02]]);
  line(ctx, plank, 0.016, [[0.3, -0.26], [0.52, -0.62]]);
  line(ctx, rope, 0.008, [[0.52, -0.62], [0.56, -0.5]]);
  place(ctx, 0.57, -0.42, 0.24, () => bites[0](ctx, paint));
};

const bathTub: Vessel = (ctx, { paint, colors, crew, bites, rolls: r }) => {
  const { white, sea, gold, plank } = paint;
  line(ctx, plank, 0.022, [[0.26, -0.2], [0.26, -0.98]]);
  shape(ctx, colors[1], [[0.27, -0.95], [0.42, -0.9], [0.58, -0.97], [0.56, -0.68], [0.42, -0.62], [0.27, -0.68]]);
  for (const x of [0.35, 0.44, 0.52]) line(ctx, colors[2], 0.03, [[x, -0.93 + Math.abs(x - 0.44) * 0.2], [x, -0.66]], 'butt');
  crew(0, -0.06, -0.12, 0.44, ROD_SIT);
  shape(ctx, white, [[-0.5, -0.32], [0.44, -0.32], [0.42, -0.08], [0.24, 0.12], [-0.28, 0.12], [-0.46, -0.08]]);
  shape(ctx, lerpColor(white, sea, 0.22), [[0.2, -0.3], [0.44, -0.32], [0.42, -0.08], [0.24, 0.12], [-0.1, 0.12], [0.16, -0.02]]);
  line(ctx, white, 0.06, [[-0.54, -0.33], [0.48, -0.33]]);
  curve(ctx, gold, 0.03, [[-0.46, -0.34], [-0.47, -0.52], [-0.36, -0.56], [-0.33, -0.48]]);
  for (const [x, y, s] of [[-0.3, -0.38, 0.06], [-0.2, -0.4, 0.045], [0.32, -0.39, 0.055], [0.22, -0.37, 0.04]]) disc(ctx, lerpColor(white, paint.pale, 0.6), x, y, s);
  star(ctx, colors[0], -0.12, -0.1, 0.07, r[0]);
  rod(ctx, paint, 0.06, -0.25, [0.72, -0.72], 0.3, bites[0], 0.27);
};

/** Long and narrow, three in a row. */
const longCanoe: Vessel = (ctx, { paint, colors, crew, load }) => {
  const { plank, warm, gold, white } = paint;
  crew(0, -0.36, -0.08, 0.36, SIT);
  crew(1, -0.06, -0.08, 0.36, ROD_SIT);
  crew(2, 0.24, -0.08, 0.36, { ...SIT, arms: [[[0.12, -0.4], [0.24, -0.5]], [[0.14, -0.38], [0.28, -0.48]]] });
  // One big landing net
  line(ctx, plank, 0.02, [[0.28, -0.2], [0.62, -0.46]]);
  place(ctx, 0.72, -0.52, 1, () => {
    halo(ctx, warm, 0, 0.06, 0.2);
    for (const [x, y] of ([[-0.04, 0.05], [0.05, 0.08], [0.0, 0.13], [0.02, 0.0]] as Dot[]).slice(0, Math.max(1, load - 2))) star(ctx, x > 0 ? white : gold, x, y, 0.045, x * 40);
    curve(ctx, paint.rope, 0.01, [[-0.1, 0], [-0.07, 0.14], [0, 0.2], [0.07, 0.14], [0.1, 0]]);
    curve(ctx, paint.rope, 0.008, [[-0.05, 0.02], [-0.02, 0.18]]);
    curve(ctx, paint.rope, 0.008, [[0.05, 0.02], [0.02, 0.18]]);
    curve(ctx, paint.rope, 0.008, [[-0.09, 0.08], [0, 0.11], [0.09, 0.08]]);
    hoop(ctx, plank, 0.016, 0, 0, 0.11, 0.035);
  });
  planks(ctx, paint, colors[0], colors[1], [[-0.66, -0.3], [-0.46, -0.13], [0.42, -0.12], [0.66, -0.3], [0.52, 0.0], [0.3, 0.09], [-0.36, 0.09], [-0.54, 0.0]]);
  for (let k = 0; k < 7; k++) poly(ctx, k % 2 ? colors[1] : colors[2], [[-0.36 + k * 0.11, -0.07], [-0.31 + k * 0.11, -0.02], [-0.36 + k * 0.11, 0.03], [-0.41 + k * 0.11, -0.02]]);
  line(ctx, plank, 0.018, [[-0.2, -0.2], [-0.4, 0.09]]);
};

/** Somebody lives here, and hangs up stars to dry. */
const houseBoat: Vessel = (ctx, { paint, colors, crew, rolls: r }) => {
  const { gold, warm, white, ink, plank, rope } = paint;
  rect(ctx, ink, 0.12, -0.78, 0.07, 0.2);
  for (const [k, s] of [0.045, 0.06, 0.075].entries()) disc(ctx, withAlpha(white, 0.5 - k * 0.1), 0.17 + k * 0.06, -0.84 - k * 0.09, s);
  rect(ctx, colors[1], -0.24, -0.5, 0.5, 0.4);
  for (const y of [-0.42, -0.34, -0.26, -0.18]) line(ctx, lerpColor(colors[1], ink, 0.2), 0.008, [[-0.24, y], [0.26, y]], 'butt');
  poly(ctx, colors[2], [[-0.31, -0.48], [-0.2, -0.68], [0.22, -0.68], [0.33, -0.48]]);
  halo(ctx, warm, 0.02, -0.32, 0.3, 0.8);
  for (const x of [-0.18, 0.09]) {
    rect(ctx, gold, x, -0.4, 0.11, 0.13, [0.05, 0.05, 0, 0]);
    line(ctx, ink, 0.01, [[x + 0.055, -0.4], [x + 0.055, -0.27]]);
  }
  rect(ctx, lerpColor(colors[2], ink, 0.3), -0.035, -0.36, 0.1, 0.26, [0.05, 0.05, 0, 0]);
  line(ctx, plank, 0.02, [[-0.46, -0.12], [-0.46, -0.66]]);
  curve(ctx, rope, 0.008, [[-0.46, -0.64], [-0.36, -0.58], [-0.22, -0.62]]);
  for (const [k, x] of [-0.41, -0.33, -0.26].entries()) {
    halo(ctx, warm, x, -0.52, 0.08, 0.8);
    star(ctx, k % 2 ? white : gold, x, -0.52, 0.042, r[0] + k);
  }
  crew(0, 0.4, -0.13, 0.36, { ...ROD_ARMS, arms: [[[0.1, -0.64], [0.2, -0.8]], [[0.12, -0.6], [0.22, -0.72]]] });
  planks(ctx, paint, colors[0], white, [[-0.58, -0.2], [-0.3, -0.13], [0.3, -0.13], [0.6, -0.22], [0.5, 0.04], [0.3, 0.12], [-0.38, 0.12], [-0.52, 0.02]]);
  cat(ctx, ink, gold, 0.02, -0.67, 0.16, -1);
  for (const x of [-0.3, 0, 0.3]) {
    hoop(ctx, white, 0.022, x, -0.0, 0.045);
    hoop(ctx, colors[2], 0.022, x, 0, 0.045, 0.045, 0.2, 0.9);
  }
};

const raft: Vessel = (ctx, { paint, colors, crew, bites, load }) => {
  const { plank, wood, rope, white, ink } = paint;
  poly(ctx, colors[1], [[-0.42, -0.08], [-0.2, -0.52], [0.04, -0.08]]);
  poly(ctx, lerpColor(colors[1], ink, 0.3), [[-0.27, -0.08], [-0.2, -0.52], [-0.12, -0.08]]);
  line(ctx, plank, 0.018, [[-0.2, -0.5], [-0.2, -0.6]]);
  poly(ctx, colors[2], [[-0.2, -0.6], [-0.05, -0.56], [-0.2, -0.52]]);
  crew(0, 0.12, -0.08, 0.44, ROD_ARMS);
  lantern(ctx, paint, -0.48, -0.17, 0.07);
  for (let k = 0; k < 6; k++) {
    disc(ctx, k % 2 ? wood : lerpColor(wood, white, 0.14), -0.45 + k * 0.18, 0.0, 0.092, 0.085);
    hoop(ctx, lerpColor(wood, ink, 0.3), 0.012, -0.45 + k * 0.18, 0.0, 0.045);
  }
  line(ctx, plank, 0.04, [[-0.56, -0.08], [0.56, -0.08]]);
  for (const x of [-0.36, 0.36]) line(ctx, rope, 0.022, [[x, -0.1], [x + 0.02, 0.08]]);
  bucketOf(ctx, paint, 0.44, -0.09, 0.13, Math.ceil(load / 2), 0.4);
  rod(ctx, paint, 0.23, -0.35, [0.74, -0.86], 0.34, bites[0], 0.27);
};

/** Looks up from below. */
const submarine: Vessel = (ctx, { paint, colors, crew, bites }) => {
  const { gold, warm, ink, white, rope } = paint;
  curve(ctx, ink, 0.035, [[0.06, -0.4], [0.06, -0.72], [0.16, -0.76]], 'butt');
  halo(ctx, warm, 0.19, -0.76, 0.14, 0.8);
  disc(ctx, gold, 0.18, -0.76, 0.04);
  crew(0, -0.08, -0.26, 0.34, { ...HOLD, arms: [[[0.1, -0.62], [0.24, -0.7]], [[0.13, -0.62], [0.28, -0.74]]] });
  rect(ctx, lerpColor(colors[0], ink, 0.16), -0.2, -0.42, 0.32, 0.2, 0.04);
  line(ctx, colors[1], 0.035, [[-0.21, -0.42], [0.13, -0.42]]);
  shape(ctx, colors[0], [[-0.52, -0.08], [-0.34, -0.25], [0.24, -0.27], [0.52, -0.14], [0.56, 0.02], [0.3, 0.14], [-0.34, 0.14]]);
  poly(ctx, colors[1], [[-0.46, -0.06], [-0.66, -0.24], [-0.64, 0.08]]);
  for (const x of [-0.24, 0.0, 0.24]) {
    disc(ctx, colors[1], x, -0.09, 0.075);
    halo(ctx, warm, x, -0.09, 0.09, 0.6);
    disc(ctx, gold, x, -0.09, 0.052);
  }
  line(ctx, lerpColor(colors[0], white, 0.3), 0.018, [[-0.3, -0.21], [0.2, -0.23]]);
  line(ctx, colors[1], 0.028, [[0.42, -0.16], [0.6, -0.38], [0.75, -0.36]]);
  disc(ctx, colors[1], 0.6, -0.38, 0.026);
  line(ctx, rope, 0.008, [[0.74, -0.34], [0.74, -0.28]]);
  place(ctx, 0.75, -0.18, 0.22, () => bites[0](ctx, paint));
};

/** A bird with pedals. */
const swanBoat: Vessel = (ctx, { paint, colors, crew, load, rolls: r }) => {
  const { white, sea, gold, ink, red } = paint;
  const dark = lerpColor(white, sea, 0.25);
  crew(0, -0.16, -0.16, 0.4, SIT);
  crew(1, 0.06, -0.16, 0.38, { ...CHEER, hip: [0, -0.05], neck: [0, -0.37], arms: [[[0.14, -0.46], [0.18, -0.6]], [[0.16, -0.42], [0.26, -0.54]]], legs: SIT.legs });
  curve(ctx, white, 0.12, [[0.36, -0.08], [0.5, -0.3], [0.38, -0.56], [0.46, -0.74]]);
  disc(ctx, white, 0.5, -0.76, 0.1, 0.085);
  poly(ctx, red, [[0.58, -0.8], [0.74, -0.7], [0.56, -0.7]]);
  disc(ctx, ink, 0.52, -0.785, 0.017);
  star(ctx, gold, 0.47, -0.88, 0.05);
  shape(ctx, white, [[-0.56, -0.36], [-0.4, -0.2], [0.1, -0.18], [0.44, -0.2], [0.48, -0.02], [0.28, 0.13], [-0.3, 0.13], [-0.5, -0.04]]);
  shape(ctx, dark, [[-0.44, -0.2], [-0.1, -0.14], [0.14, -0.12], [0.02, 0.0], [-0.16, 0.05], [-0.34, -0.02]]);
  for (const [x, y] of [[-0.26, 0.0], [-0.12, 0.02]]) curve(ctx, white, 0.018, [[x - 0.08, y - 0.1], [x, y - 0.02], [x + 0.08, y - 0.08]]);
  bucketOf(ctx, paint, -0.4, -0.22, 0.13, Math.ceil(load / 2), r[0]);
  line(ctx, colors[0], 0.026, [[0.42, -0.24], [0.52, -0.2]]);
};

const steamTug: Vessel = (ctx, { paint, colors, crew, load }) => {
  const { white, ink, gold, warm, rope } = paint;
  for (const [k, s] of [0.06, 0.085, 0.11].entries()) disc(ctx, withAlpha(white, 0.55 - k * 0.12), -0.13 - k * 0.1, -0.8 - k * 0.09, s);
  rect(ctx, colors[1], -0.17, -0.72, 0.15, 0.34);
  rect(ctx, white, -0.17, -0.64, 0.15, 0.06);
  rect(ctx, ink, -0.19, -0.75, 0.19, 0.05);
  rect(ctx, white, -0.02, -0.52, 0.28, 0.4, 0.02);
  rect(ctx, colors[2], -0.05, -0.57, 0.34, 0.06, 0.02);
  halo(ctx, warm, 0.13, -0.4, 0.17, 0.8);
  disc(ctx, gold, 0.13, -0.38, 0.065);
  hoop(ctx, colors[2], 0.018, 0.13, -0.38, 0.07);
  crew(0, 0.37, -0.15, 0.36, { ...POINT, arms: [[[0.1, -0.62], [0.2, -0.76]], [[0.14, -0.64], [0.26, -0.8]]] });
  planks(ctx, paint, colors[0], colors[1], [[-0.54, -0.2], [-0.3, -0.17], [0.24, -0.17], [0.56, -0.28], [0.46, 0.03], [0.22, 0.13], [-0.38, 0.13], [-0.52, 0.0]]);
  for (const x of [-0.42, -0.16, 0.1, 0.36]) hoop(ctx, ink, 0.032, x, 0.0, 0.045);
  // The net trails behind
  curve(ctx, rope, 0.012, [[-0.5, -0.2], [-0.6, -0.26], [-0.66, -0.2]]);
  place(ctx, -0.67, -0.22, 1, () => haul(ctx, paint, 0.24, load));
};

const VESSELS: readonly Vessel[] = [rowingBoat, trawler, bathTub, patchSail, submarine, houseBoat, paperBoat, raft, swanBoat, longCanoe, steamTug];

/** The moon lies at anchor and lends out berths. */
function moonHarbour(ctx: Ctx, trip: Trip) {
  const { paint, colors, crew, bites } = trip;
  const { moon, crater, warm, gold, plank, wood, ink, white, red } = paint;
  halo(ctx, warm, 0, -0.2, 0.86, 0.8);
  disc(ctx, moon, 0, -0.14, 0.52);
  within(ctx, () => ctx.arc(0, -0.14, 0.52, 0, TAU), () => {
    disc(ctx, lerpColor(moon, crater, 0.4), 0.2, 0.06, 0.56);
    disc(ctx, moon, -0.05, -0.2, 0.53);
  });
  for (const [x, y, r] of [[-0.3, -0.34, 0.06], [-0.12, -0.5, 0.045], [0.28, -0.4, 0.07], [0.06, -0.3, 0.05], [-0.36, -0.08, 0.05]]) {
    disc(ctx, crater, x, y, r, r * 0.8);
    disc(ctx, lerpColor(crater, ink, 0.2), x + r * 0.15, y + r * 0.12, r * 0.7, r * 0.5);
  }
  // A lamp on the summit, a door, windows
  poly(ctx, white, [[-0.06, -0.62], [-0.04, -0.86], [0.04, -0.86], [0.06, -0.62]]);
  for (const y of [-0.68, -0.79]) line(ctx, red, 0.035, [[-0.05, y], [0.05, y]], 'butt');
  halo(ctx, warm, 0, -0.91, 0.2);
  rect(ctx, gold, -0.035, -0.94, 0.07, 0.08);
  poly(ctx, red, [[-0.06, -0.94], [0, -1.0], [0.06, -0.94]]);
  rect(ctx, wood, 0.02, -0.18, 0.13, 0.2, [0.065, 0.065, 0, 0]);
  disc(ctx, gold, 0.12, -0.08, 0.012);
  for (const x of [-0.16, 0.24]) {
    disc(ctx, wood, x, -0.14, 0.055);
    disc(ctx, gold, x, -0.14, 0.04);
  }
  // Jetty with a small boat, a ladder and a watchman
  for (const x of [-0.64, -0.48, 0.5, 0.66]) line(ctx, lerpColor(plank, ink, 0.3), 0.026, [[x, -0.02], [x, 0.14]]);
  line(ctx, plank, 0.045, [[-0.72, 0.0], [0.74, 0.0]], 'butt');
  crew(0, 0.52, -0.02, 0.32, ROD_ARMS);
  rod(ctx, paint, 0.6, -0.22, [0.84, -0.5], 0.24, bites[0], 0.2);
  crew(1, -0.4, -0.02, 0.32, CHEER);
  lantern(ctx, paint, -0.66, -0.12, 0.055);
  cat(ctx, ink, gold, -0.2, -0.02, 0.15);
  rect(ctx, colors[0], 0.32, -0.13, 0.1, 0.11, 0.01);
}

// scheme-mode: semantic — sea and stars are mixed from the palette
export const starFishingBoats: PatternGenerator = {
  name: 'star-fishing-boats',
  displayName: 'Star Fishing Boats',
  description:
    'Little boats drift on the waves of the night and fish for stars with rods, nets and buckets. Cats sit on deck, comets jump like fish, somebody has caught a whole planet, and the moon serves as a harbour with a jetty.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;
    const boatSize = getParam(options, paramDefs, 'boatSize');
    const starCatch = getParam(options, paramDefs, 'starCatch');
    const dusk = getParam(options, paramDefs, 'night');
    const granularity = getParam(options, paramDefs, 'granularity');
    const plan = forkRand(rand);
    const layoutRand = forkRand(rand);
    const deckRand = forkRand(rand);
    const rowAt = forkPlaces(rand);
    const mistAt = forkPlaces(rand);

    const short = Math.min(width, height);
    const unit = short / Math.min(granularity, short / 72);
    const [cx, cy] = [width / 2, height / 2];
    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue, brights } = tones;
    const one = pool[0];
    const tint = (share: number) => lerpColor(bg, one, share);
    const dark = (night ? 0 : 7) + (1 - dusk) * 16;
    const deep = (degrees: number, lightness: number) => relight(hue(degrees), lightness + dark, 52);
    const sea = rich ? deep(225, 20) : night ? tint(0.05 + (1 - dusk) * 0.1) : lerpColor(one, ink, dusk * 0.4);
    const paint: Paint = {
      ...tones,
      sea,
      gold: rich ? relight(hue(46), 62, 95) : night ? lerpColor(one, pale, 0.35) : lerpColor(bg, pale, 0.4),
      warm: rich ? relight(hue(44), 66, 92) : night ? one : bg,
      white: rich ? pale : night ? lerpColor(one, pale, 0.75) : pale,
      wood: rich ? relight(hue(18), 33, 46) : night ? tint(0.34) : lerpColor(one, bg, 0.26),
      plank: rich ? relight(hue(32), 56, 46) : night ? tint(0.62) : lerpColor(one, bg, 0.66),
      rope: rich ? lerpColor(pale, hue(40), 0.3) : night ? tint(0.85) : lerpColor(bg, one, 0.14),
      red: rich ? relight(hue(6), 54, 74) : night ? tint(0.5) : lerpColor(one, bg, 0.42),
      teal: rich ? relight(hue(178), 48, 52) : night ? tint(0.58) : lerpColor(one, bg, 0.54),
      violet: rich ? relight(hue(290), 54, 52) : night ? tint(0.46) : lerpColor(one, bg, 0.4),
      moon: rich ? lerpColor(pale, relight(hue(46), 76, 80), 0.36) : night ? lerpColor(one, pale, 0.5) : lerpColor(bg, pale, 0.5),
      crater: rich ? lerpColor(pale, relight(hue(40), 50, 40), 0.55) : night ? tint(0.7) : lerpColor(bg, one, 0.25),
    };
    const { white, gold, warm, violet, teal, red } = paint;
    /** Neighbouring rows differ a little, so the sea stays calm but readable. */
    const deeps = rich
      ? [deep(225, 17), lerpColor(deep(225, 25), deep(262, 26), night ? 0.8 : 0.35), deep(205, 27), lerpColor(deep(215, 30), deep(275, 30), night ? 0.8 : 0.45), deep(212, 21)]
      : night
        ? [0.03, 0.09, 0.15, 0.1, 0.06].map((share) => tint(share + (1 - dusk) * 0.12))
        : [0.55, 0.3, 0.12, 0.28, 0.45].map((share) => lerpColor(one, ink, share * mix(0.5, 1, dusk)));
    const crest = (color: string) => lerpColor(color, rich ? lerpColor(white, hue(205), 0.3) : night ? one : bg, night ? 0.24 : 0.27);

    // ── Rows of waves
    const step = 0.105 * unit;
    const oy = cy + (plan() - 0.5) * step;
    const first = Math.floor(-oy / step) - 2;
    const last = Math.ceil((height - oy) / step) + 8;
    const swell = new Map<number, number[]>();
    const phases = (row: number) => {
      let values = swell.get(row);
      if (!values) {
        values = rolls(rowAt(0, row), 6);
        swell.set(row, values);
      }
      return values;
    };
    const top = (row: number, x: number) => {
      const [a, b, c, d] = phases(row);
      const u = (x - cx) / unit;
      return oy + row * step + unit * (0.0135 * Math.sin(u * (16 + a * 6) + b * TAU) + 0.012 * Math.sin(u * (7 + c * 3) + d * TAU));
    };

    /** Boats are wider than tall, so the plane is flattened. */
    const lie = 0.76;
    const items = wideToss(layoutRand, { width, height: height / lie, unit, pad: 0.4, focus: [(plan() - 0.5) * 0.34, 0.1 + (plan() - 0.5) * 0.08] }, [
      { radius: 0.192, jitter: 0.1 },
      { radius: 0.082, jitter: 0.24, fill: 0.95 },
      { radius: 0.036, jitter: 0.3, fill: 0.9 },
    ], 0.01).map((item) => ({ ...item, y: cy + (item.y - height / lie / 2) * lie }));
    const deal = (count: number) => {
      const order = Array.from({ length: count }, (_, i) => i);
      const cards = rolls(deckRand, count);
      for (let i = count - 1; i > 0; i--) {
        const k = Math.floor(cards[i] * (i + 1));
        [order[i], order[k]] = [order[k], order[i]];
      }
      return order;
    };
    const [fleet, fish] = [deal(VESSELS.length), deal(CATCHES.length)];
    const near = (tier: number) => items.filter((item) => item.tier === tier).sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy));
    const afloat = new Map<number, (() => void)[]>();
    /** Something that swims behind the crest of the next row. */
    const launch = (x: number, y: number, draw: (x: number, water: number, lean: number) => void) => {
      const row = Math.round((y - oy) / step);
      const water = top(row, x);
      const lean = Math.atan2(top(row, x + unit * 0.06) - top(row, x - unit * 0.06), unit * 0.12);
      afloat.set(row, [...(afloat.get(row) ?? []), () => draw(x, water, lean)]);
    };

    let voyage = 0;
    for (const [n, item] of near(0).entries()) {
      const own = item.rand;
      const values = rolls(own, 12);
      const looks = Array.from({ length: 3 }, () => ({ look: dress(tones, sea, own), hat: own(), kind: own(), scarf: own() }));
      const harbour = n % 13 === 2;
      const vessel = VESSELS[fleet[(harbour ? 0 : voyage++) % VESSELS.length]];
      if (item.x < -unit * 0.7 || item.x > width + unit * 0.7) continue;
      const main = contrastingColor(sea, [pick([...brights, paint.wood, red], values[0]), pick(brights, (values[0] + 0.4) % 1), red, white], 1.8);
      const second = contrastingColor(main, [pick([white, ...brights], values[1]), white, violet, paint.wood], 1.5);
      const trip: Trip = {
        paint,
        rolls: values.slice(2),
        colors: [main, second, contrastingColor(second, [pick(brights, values[2]), red, teal, white, paint.wood], 1.4)],
        bites: [CATCHES[fish[n % CATCHES.length]]],
        load: Math.max(2, Math.round(7 * starCatch * (0.75 + values[3] * 0.4))),
        crew: (k, x, y, h, pose, mirror = 1) => {
          const { look, hat, kind, scarf } = looks[k];
          const color = contrastingColor(look.top, [pick(brights, hat), gold, white], 1.4);
          place(ctx, x, y, h, () => figure(ctx, look, pose, { hat: pick(['bobble', 'brim', 'cap'] as const, kind), hatColor: color, scarf: scarf < 0.5 ? contrastingColor(look.top, [pick(brights, scarf * 2), white], 1.4) : undefined }), 0, mirror);
          // The catch lights every face from the front
          disc(ctx, withAlpha(warm, 0.16), x + mirror * h * 0.12, y + (pose.neck[1] - 0.12) * h, h * 0.24);
        },
      };
      const s = item.r * (harbour ? 1.62 : 1.78) * boatSize;
      launch(item.x, item.y + item.r * 0.5, (x, water, lean) => place(ctx, x, water + unit * (harbour ? -0.022 : 0.012), s, () => (harbour ? moonHarbour(ctx, trip) : vessel(ctx, trip)), harbour ? 0 : lean * 0.6, values[4] < 0.5 && !harbour ? -1 : 1));
    }
    for (const [n, item] of near(1).entries()) {
      const [kind, turn, flip, shade] = rolls(item.rand, 4);
      if (item.x < -unit * 0.3 || item.x > width + unit * 0.3) continue;
      const s = item.r * 1.55;
      const mirror = flip < 0.5 ? -1 : 1;
      if (kind > 0.35 + starCatch * 0.65) continue;
      if (kind < 0.34) launch(item.x, item.y + item.r * 0.5, (x, water) => {
        // A comet leaps out of the water
        const color = shade < 0.5 ? comet : cometFish;
        const r = item.r;
        for (let k = 0; k < 6; k++) {
          const a = Math.PI * (1.02 + k * 0.09);
          star(ctx, k % 2 ? gold : white, x - mirror * Math.cos(a) * -r * 0.95, water + Math.sin(a) * r * 0.9, r * (0.045 + k * 0.012), k);
        }
        place(ctx, x + mirror * r * 0.18, water - r * 0.95, s * 0.9, () => color(ctx, paint), mirror * (0.15 + turn * 0.3), mirror);
        for (const side of [-1, 1]) for (const q of [0.3, 0.55]) line(ctx, lerpColor(sea, white, 0.6), Math.max(1, r * 0.05), [[x - mirror * r * 0.75 + side * r * q * 0.5, water], [x - mirror * r * 0.75 + side * r * q * 0.8, water - r * (0.42 - q * 0.3)]]);
      });
      else if (kind < 0.5) launch(item.x, item.y + item.r * 0.5, (x, water, lean) => place(ctx, x, water, s * 0.95, () => {
        // Buoy with a lamp
        line(ctx, paint.plank, 0.05, [[0, -0.3], [0, -0.75]]);
        poly(ctx, red, [[-0.28, 0.12], [-0.16, -0.4], [0.16, -0.4], [0.28, 0.12]]);
        poly(ctx, white, [[-0.235, -0.08], [-0.2, -0.24], [0.2, -0.24], [0.235, -0.08]]);
        lantern(ctx, paint, 0, -0.78, 0.2);
      }, lean + (turn - 0.5) * 0.3));
      else launch(item.x, item.y + item.r * 0.35, (x, water) => place(ctx, x, water - item.r * 0.22, s * 0.95, () => CATCHES[fish[(n + 4) % CATCHES.length]](ctx, paint), (turn - 0.5) * 0.5, mirror));
    }
    if (unit * 0.036 > 4) for (const item of near(2)) {
      const [kind, turn, size] = rolls(item.rand, 3);
      if (kind > 0.3 + starCatch * 0.7) continue;
      launch(item.x, item.y, (x, water) => {
        const r = item.r * mix(0.42, 0.72, size);
        halo(ctx, warm, x, water - r * 0.5, r * 2.1, 0.8);
        star(ctx, kind < 0.3 ? white : kind < 0.42 ? lerpColor(violet, white, 0.4) : gold, x, water - r * 0.5, r, turn * 2);
      });
    }

    ctx.fillStyle = deeps[wrap(first, 5)];
    ctx.fillRect(0, 0, width, height);
    const dx = Math.max(3, unit * 0.014);
    for (let row = first; row <= last; row++) {
      for (const draw of afloat.get(row) ?? []) draw();
      if (top(row, cx) > height + unit * 0.05) continue;
      const [, , , , tone, glint] = phases(row);
      const color = deeps[wrap(row, 5)];
      const edge: Dot[] = [];
      for (let x = -dx; x <= width + dx; x += dx) edge.push([x, top(row, x)]);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(-dx, height + 2);
      for (const [x, y] of edge) ctx.lineTo(x, y);
      ctx.lineTo(width + dx * 2, height + 2);
      ctx.fill();
      line(ctx, crest(color), Math.max(1, unit * 0.006), edge);
      // Short strokes of light, and mist between the rows
      const cell = 0.3 * unit;
      for (let i = Math.floor(-cx / cell) - 1; i <= (width - cx) / cell + 1; i++) {
        const [a, b, c, d] = rolls(mistAt(i, row), 4);
        const x = cx + (i + a) * cell;
        const w = unit * mix(0.04, 0.09, c);
        const y = top(row, x) + step * mix(0.3, 0.62, d);
        curve(ctx, lerpColor(color, crest(color), 0.62), Math.max(0.9, unit * 0.0042), [[x - w, y], [x - w * 0.4, y - unit * 0.006], [x + w * 0.2, y + unit * 0.004], [x + w, y - unit * 0.004]]);
        if (b < 0.2) for (const [k, share] of [1, 0.66].entries()) rect(ctx, withAlpha(rich ? lerpColor(white, hue(tone < 0.5 ? 215 : 280), 0.25) : white, night ? 0.13 : 0.17), x - unit * 0.17 * share + k * unit * 0.05, top(row, x) - unit * (0.004 + k * 0.022), unit * 0.34 * share, unit * 0.026, unit * 0.013);
        if (glint > 0.4 && c > 0.72) star(ctx, withAlpha(gold, 0.55), x + w * 1.3, y, unit * 0.0065, a);
      }
    }
  },
};
