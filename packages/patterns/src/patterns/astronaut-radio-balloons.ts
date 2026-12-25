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
  { type: 'slider', key: 'suitSize', label: 'Suit Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'chatter', label: 'Chatter', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'floating', label: 'Floating', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const TAU = Math.PI * 2;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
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

interface Paint extends Tones {
  space: string;
  line: string;
  paper: string;
  steel: string;
  glass: string;
  red: string;
  orange: string;
  yellow: string;
  green: string;
  blue: string;
  violet: string;
  brown: string;
}

/** Draws everything twice: first a little larger as the outline, then in its colours. */
function inked(ctx: Ctx, color: string, grow: number, draw: (pen: Pen) => void) {
  draw({
    line: (_, w, points, cap) => line(ctx, color, w + grow * 2, points, cap),
    curve: (_, w, points, cap) => curve(ctx, color, w + grow * 2, points, cap),
    disc: (_, x, y, rx, ry = rx, turn = 0) => disc(ctx, color, x, y, rx + grow, ry + grow, turn),
    shape: (_, points) => {
      shape(ctx, color, points);
      ctx.strokeStyle = color;
      ctx.lineWidth = grow * 2;
      ctx.lineJoin = 'round';
      ctx.stroke();
    },
    poly: (_, points) => {
      poly(ctx, color, points);
      ctx.strokeStyle = color;
      ctx.lineWidth = grow * 2;
      ctx.lineJoin = 'round';
      ctx.stroke();
    },
    detail: false,
  });
  draw({
    line: (c, w, points, cap) => line(ctx, c, w, points, cap),
    curve: (c, w, points, cap) => curve(ctx, c, w, points, cap),
    disc: (c, x, y, rx, ry, turn) => disc(ctx, c, x, y, rx, ry, turn),
    shape: (c, points) => shape(ctx, c, points),
    poly: (c, points) => poly(ctx, c, points),
    detail: true,
  });
}

interface Pen {
  line: (color: string, width: number, points: readonly Dot[], cap?: CanvasLineCap) => void;
  curve: (color: string, width: number, points: readonly Dot[], cap?: CanvasLineCap) => void;
  disc: (color: string, x: number, y: number, rx: number, ry?: number, turn?: number) => void;
  shape: (color: string, points: readonly Dot[]) => void;
  poly: (color: string, points: readonly Dot[]) => void;
  /** Only in the second pass: things without an outline of their own. */
  detail: boolean;
}

const plate = (x: number, y: number, w: number, h: number): Dot[] => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];

// ── Messages: drawings about 1 wide around (0, 0), on paper ─────────────────

type Message = (ctx: Ctx, paint: Paint) => void;

const pizza: Message = (ctx, { yellow, red, orange, green }) => {
  poly(ctx, yellow, [[-0.4, -0.26], [0.4, -0.26], [0.02, 0.46]]);
  curve(ctx, orange, 0.15, [[-0.42, -0.28], [0, -0.38], [0.42, -0.28]]);
  for (const [x, y, r] of [[-0.14, -0.12, 0.085], [0.16, -0.1, 0.08], [0.01, 0.12, 0.075]]) disc(ctx, red, x, y, r);
  for (const [x, y] of [[0.02, -0.1], [-0.08, 0.04], [0.11, 0.06]]) line(ctx, green, 0.035, [[x, y], [x + 0.05, y - 0.03]]);
  line(ctx, yellow, 0.06, [[-0.1, 0.18], [-0.1, 0.36]]);
};
const socks: Message = (ctx, { red, blue, paper }) => {
  for (const [dx, dy, color, a] of [[-0.18, 0.02, blue, -0.12], [0.2, -0.02, red, 0.14]] as const) place(ctx, dx, dy, 1, () => {
    line(ctx, color, 0.24, [[0, -0.32], [0, 0.18], [0.16, 0.28]]);
    for (const y of [-0.22, -0.06, 0.1]) line(ctx, paper, 0.055, [[-0.12, y], [0.12, y]], 'butt');
    line(ctx, color, 0.27, [[0, -0.4], [0, -0.33]], 'butt');
  }, a);
};
const whale: Message = (ctx, { blue, line: ink, paper }) => {
  curve(ctx, blue, 0.11, [[0.24, 0.12], [0.42, 0.0], [0.44, -0.18]]);
  for (const s of [-1, 1]) disc(ctx, blue, 0.44 + s * 0.09, -0.24, 0.11, 0.05, s * 0.5);
  shape(ctx, blue, [[-0.5, 0.06], [-0.42, -0.16], [-0.12, -0.24], [0.2, -0.06], [0.34, 0.12], [0.1, 0.28], [-0.32, 0.28]]);
  shape(ctx, lerpColor(blue, paper, 0.65), [[-0.48, 0.12], [-0.2, 0.14], [0.06, 0.24], [-0.12, 0.29], [-0.36, 0.27]]);
  disc(ctx, ink, -0.32, 0.01, 0.034);
  for (const s of [-1, 1]) curve(ctx, blue, 0.045, [[-0.2, -0.27], [-0.2 + s * 0.05, -0.4], [-0.2 + s * 0.16, -0.36]]);
};
const home: Message = (ctx, { red, orange, line: ink, paper, yellow, green }) => {
  rect(ctx, orange, -0.28, -0.06, 0.56, 0.4);
  rect(ctx, ink, 0.12, -0.42, 0.1, 0.22);
  poly(ctx, red, [[-0.4, -0.04], [0, -0.38], [0.4, -0.04]]);
  rect(ctx, ink, -0.2, 0.08, 0.15, 0.26, [0.07, 0.07, 0, 0]);
  rect(ctx, yellow, 0.05, 0.06, 0.15, 0.14);
  line(ctx, paper, 0.02, [[0.125, 0.06], [0.125, 0.2]], 'butt');
  line(ctx, green, 0.06, [[-0.44, 0.35], [0.44, 0.35]]);
};
const leakingPipe: Message = (ctx, { steel, blue, line: ink, red }) => {
  line(ctx, steel, 0.17, [[-0.46, -0.18], [0.12, -0.18], [0.12, 0.12]], 'butt');
  for (const [x, y, w, h] of [[-0.3, -0.29, 0.08, 0.22], [0.0, 0.05, 0.24, 0.08]]) rect(ctx, ink, x, y, w, h, 0.02);
  hoop(ctx, red, 0.05, -0.1, -0.38, 0.13, 0.05);
  line(ctx, red, 0.05, [[-0.1, -0.36], [-0.1, -0.26]]);
  for (const [x, y, s] of [[0.12, 0.26, 1], [0.05, 0.42, 0.7], [0.21, 0.44, 0.8]]) shape(ctx, blue, [[x, y - 0.1 * s], [x + 0.055 * s, y + 0.02 * s], [x, y + 0.07 * s], [x - 0.055 * s, y + 0.02 * s]]);
  curve(ctx, blue, 0.04, [[0.21, -0.2], [0.34, -0.22], [0.44, -0.08]]);
};
/** It goes on and on. */
const longSigh: Message = (ctx, { line: ink, blue }) => {
  const points: Dot[] = Array.from({ length: 34 }, (_, i) => {
    const t = i / 33;
    return [-0.56 + t * 1.05 + Math.sin(t * TAU * 3) * 0.06, -0.12 + Math.sin(t * TAU * 3 + 1.2) * 0.16 * (1 - t * 0.55) + t * 0.12];
  });
  curve(ctx, ink, 0.05, points);
  for (const [x, y, r] of [[0.36, 0.26, 0.1], [0.5, 0.21, 0.075], [0.45, 0.33, 0.07]]) disc(ctx, blue, x, y, r);
  curve(ctx, ink, 0.035, [[-0.4, 0.26], [-0.2, 0.31], [0.0, 0.25], [0.18, 0.29]]);
};
const teaCup: Message = (ctx, { green, line: ink, brown, paper }) => {
  hoop(ctx, green, 0.07, 0.3, 0.08, 0.13, 0.12);
  rect(ctx, green, -0.3, -0.08, 0.58, 0.4, [0.02, 0.02, 0.2, 0.2]);
  disc(ctx, brown, -0.01, -0.07, 0.27, 0.06);
  line(ctx, paper, 0.05, [[-0.2, 0.08], [-0.17, 0.2]]);
  for (const x of [-0.14, 0.02, 0.18]) curve(ctx, ink, 0.04, [[x, -0.18], [x + 0.05, -0.27], [x - 0.03, -0.35], [x + 0.03, -0.44]]);
};
const catNap: Message = (ctx, { orange, line: ink, violet }) => {
  disc(ctx, violet, 0, 0.26, 0.48, 0.13);
  shape(ctx, orange, [[-0.36, 0.16], [-0.22, -0.12], [0.12, -0.18], [0.36, 0.02], [0.34, 0.2], [0, 0.26]]);
  curve(ctx, orange, 0.1, [[0.32, 0.14], [0.1, 0.26], [-0.12, 0.22]]);
  disc(ctx, orange, -0.24, 0.05, 0.17, 0.14);
  for (const x of [-0.35, -0.14]) poly(ctx, orange, [[x - 0.06, 0.0], [x, -0.2], [x + 0.07, 0.0]]);
  for (const x of [-0.31, -0.18]) hoop(ctx, ink, 0.025, x, 0.04, 0.035, 0.03, 0.1 * Math.PI, 0.9 * Math.PI);
  for (const x of [0.04, 0.16]) line(ctx, lerpColor(orange, ink, 0.3), 0.035, [[x, -0.14], [x + 0.03, 0.0]]);
};
const flower: Message = (ctx, { red, yellow, green, brown }) => {
  curve(ctx, green, 0.05, [[0, 0.16], [0.03, 0.02], [0, -0.1]]);
  for (const s of [-1, 1]) disc(ctx, green, s * 0.12, 0.07, 0.11, 0.05, s * -0.5);
  for (let k = 0; k < 7; k++) disc(ctx, red, Math.cos(k * 0.898) * 0.14, -0.22 + Math.sin(k * 0.898) * 0.14, 0.085);
  disc(ctx, yellow, 0, -0.22, 0.085);
  poly(ctx, brown, [[-0.2, 0.18], [0.2, 0.18], [0.14, 0.46], [-0.14, 0.46]]);
  line(ctx, brown, 0.08, [[-0.2, 0.18], [0.2, 0.18]]);
};
const snail: Message = (ctx, { violet, yellow, line: ink }) => {
  curve(ctx, yellow, 0.14, [[-0.42, 0.28], [0, 0.29], [0.28, 0.26], [0.38, 0.02]]);
  for (const s of [-1, 1]) line(ctx, yellow, 0.035, [[0.38, -0.02], [0.38 + s * 0.07, -0.18]]);
  disc(ctx, violet, -0.06, 0.02, 0.27);
  curve(ctx, ink, 0.04, Array.from({ length: 16 }, (_, i): Dot => [-0.06 + Math.cos(i * 0.6) * 0.21 * (1 - i / 17), 0.02 + Math.sin(i * 0.6) * 0.21 * (1 - i / 17)]));
  disc(ctx, ink, 0.41, 0.0, 0.022);
};
const rainyDay: Message = (ctx, { red, line: ink, blue, paper }) => {
  curve(ctx, ink, 0.045, [[0, -0.2], [0, 0.26], [0.07, 0.35], [0.14, 0.28]]);
  for (let k = 0; k < 4; k++) {
    ctx.fillStyle = k % 2 ? paper : red;
    ctx.beginPath();
    ctx.moveTo(0, -0.36);
    ctx.quadraticCurveTo(mix(-0.42, 0.42, k / 4), -0.32, mix(-0.42, 0.42, k / 4), 0.0);
    ctx.quadraticCurveTo(mix(-0.42, 0.42, (k + 0.5) / 4), -0.09, mix(-0.42, 0.42, (k + 1) / 4), 0.0);
    ctx.quadraticCurveTo(mix(-0.42, 0.42, (k + 1) / 4), -0.32, 0, -0.36);
    ctx.fill();
  }
  hoop(ctx, red, 0.03, 0, 0.0, 0.42, 0.355, Math.PI, TAU);
  for (const [x, y] of [[-0.42, 0.2], [-0.24, 0.32], [0.32, 0.24], [0.44, 0.38], [-0.4, 0.42]]) line(ctx, blue, 0.04, [[x, y], [x - 0.03, y + 0.09]]);
};
const lostKey: Message = (ctx, { yellow, line: ink, blue }) => {
  hoop(ctx, yellow, 0.1, -0.22, -0.02, 0.15);
  line(ctx, yellow, 0.09, [[-0.06, 0.0], [0.42, 0.06]]);
  for (const x of [0.25, 0.38]) line(ctx, yellow, 0.08, [[x, 0.06], [x - 0.02, 0.2]]);
  for (const [x, y] of [[-0.42, -0.3], [0.1, -0.32], [0.42, -0.24]]) line(ctx, ink, 0.035, [[x, y], [x * 0.9, y + 0.1]]);
  curve(ctx, blue, 0.035, [[-0.3, 0.34], [-0.1, 0.29], [0.1, 0.36], [0.3, 0.3]]);
};
const bathDuck: Message = (ctx, { yellow, orange, line: ink, blue, paper }) => {
  shape(ctx, yellow, [[-0.42, -0.06], [-0.24, 0.02], [0.06, -0.02], [0.3, 0.04], [0.3, 0.22], [0, 0.32], [-0.3, 0.24]]);
  disc(ctx, yellow, 0.18, -0.16, 0.18);
  poly(ctx, orange, [[0.32, -0.2], [0.5, -0.13], [0.32, -0.08]]);
  disc(ctx, ink, 0.22, -0.2, 0.03);
  curve(ctx, orange, 0.035, [[-0.2, 0.08], [-0.06, 0.18], [0.08, 0.1]]);
  curve(ctx, blue, 0.07, [[-0.5, 0.3], [-0.3, 0.25], [-0.1, 0.32], [0.1, 0.25], [0.3, 0.32], [0.5, 0.26]]);
  for (const [x, y, r] of [[-0.3, -0.24, 0.07], [-0.14, -0.36, 0.05], [-0.42, -0.36, 0.045]]) {
    disc(ctx, blue, x, y, r);
    disc(ctx, paper, x - r * 0.2, y - r * 0.2, r * 0.6);
  }
};
const iceCream: Message = (ctx, { orange, red, paper, brown, violet }) => {
  poly(ctx, orange, [[-0.17, 0.02], [0.17, 0.02], [0, 0.48]]);
  line(ctx, brown, 0.022, [[-0.09, 0.05], [0.06, 0.3]]);
  line(ctx, brown, 0.022, [[0.09, 0.05], [-0.06, 0.3]]);
  disc(ctx, violet, -0.11, -0.07, 0.16);
  disc(ctx, red, 0.12, -0.08, 0.16);
  disc(ctx, lerpColor(orange, paper, 0.55), 0, -0.27, 0.16);
  disc(ctx, red, 0.02, -0.45, 0.05);
};
const sheepJump: Message = (ctx, { line: ink, paper, green, brown, steel }) => {
  for (const x of [-0.12, 0.2]) line(ctx, brown, 0.06, [[x, 0.42], [x, 0.12]]);
  for (const y of [0.2, 0.32]) line(ctx, brown, 0.045, [[-0.24, y], [0.32, y]]);
  line(ctx, green, 0.05, [[-0.46, 0.43], [0.46, 0.43]]);
  for (const [x, y] of [[-0.2, 0.08], [0.18, 0.02]]) line(ctx, ink, 0.05, [[x, y - 0.14], [x + 0.08, y + 0.02]]);
  const wool = lerpColor(steel, paper, 0.6);
  for (const [x, y] of [[-0.2, -0.16], [-0.08, -0.26], [0.08, -0.27], [0.18, -0.16], [0.05, -0.08], [-0.1, -0.07]]) disc(ctx, wool, x, y, 0.11);
  disc(ctx, ink, 0.29, -0.23, 0.09, 0.075, 0.4);
};
const friedEgg: Message = (ctx, { line: ink, paper, yellow, steel }) => {
  line(ctx, ink, 0.1, [[0.26, 0.1], [0.52, 0.28]]);
  disc(ctx, ink, -0.04, 0, 0.38, 0.33);
  disc(ctx, steel, -0.04, 0, 0.32, 0.27);
  shape(ctx, paper, [[-0.26, -0.02], [-0.14, -0.18], [0.06, -0.14], [0.2, -0.02], [0.08, 0.16], [-0.14, 0.14]]);
  disc(ctx, yellow, -0.04, -0.01, 0.095);
};
const tangle: Message = (ctx, { red, line: ink }) => {
  curve(ctx, red, 0.05, Array.from({ length: 40 }, (_, i): Dot => [Math.sin(i * 0.83) * 0.36 * Math.cos(i * 0.21), Math.cos(i * 0.61) * 0.3]));
  curve(ctx, red, 0.05, [[0.1, 0.24], [0.32, 0.4], [0.5, 0.3]]);
  disc(ctx, ink, 0.5, 0.3, 0.035);
};
const clock: Message = (ctx, { blue, paper, line: ink, yellow }) => {
  for (const s of [-1, 1]) {
    disc(ctx, yellow, s * 0.2, -0.33, 0.11, 0.09, s * 0.5);
    line(ctx, ink, 0.05, [[s * 0.2, 0.3], [s * 0.27, 0.4]]);
    for (const q of [0.45, 0.53]) hoop(ctx, ink, 0.025, 0, 0, q, q, s > 0 ? -0.2 : Math.PI - 0.2, s > 0 ? 0.2 : Math.PI + 0.2);
  }
  disc(ctx, blue, 0, 0.02, 0.34);
  disc(ctx, paper, 0, 0.02, 0.26);
  line(ctx, ink, 0.045, [[0, -0.14], [0, 0.02], [0.11, 0.09]]);
  for (let k = 0; k < 4; k++) disc(ctx, ink, Math.cos(k * 1.571) * 0.21, 0.02 + Math.sin(k * 1.571) * 0.21, 0.02);
};
/** Talks a lot and says little. */
const scribble: Message = (ctx, { line: ink, red }) => {
  for (const [row, long] of [0.94, 0.8, 0.52].entries()) curve(ctx, row === 1 ? red : ink, 0.05, Array.from({ length: Math.round(long * 15) }, (_, i): Dot => [-0.46 + i * 0.07, -0.24 + row * 0.24 + (i % 2 ? 0.05 : -0.05)]));
};

const MESSAGES: readonly Message[] = [pizza, whale, home, socks, leakingPipe, longSigh, catNap, teaCup, snail, sheepJump, bathDuck, flower, rainyDay, iceCream, friedEgg, clock, lostKey, tangle, scribble];

// ── Balloons: half axes rx and ry around (0, 0) ─────────────────────────────

type Voice = 'calm' | 'shout' | 'shiver' | 'whisper' | 'dream' | 'chain' | 'radio' | 'proud';
const VOICES: readonly Voice[] = ['radio', 'calm', 'shout', 'dream', 'shiver', 'chain', 'whisper', 'proud'];

function balloonEdge(voice: Voice, rx: number, ry: number, roll: number): Dot[] {
  const ring = (count: number, far: (i: number, a: number) => number): Dot[] => Array.from({ length: count }, (_, i) => {
    const a = (i / count) * TAU + roll;
    const f = far(i, a);
    // A little squarer than an ellipse, so that pictures have room
    const q = 1 / (Math.abs(Math.cos(a)) ** 2.6 + Math.abs(Math.sin(a)) ** 2.6) ** (1 / 2.6);
    return [Math.cos(a) * rx * f * q, Math.sin(a) * ry * f * q];
  });
  if (voice === 'shout') return ring(30, (i) => (i % 2 ? 0.92 : 1.2 + 0.16 * Math.sin(i * 2.4 + roll * 5)));
  if (voice === 'radio') return ring(44, (i) => (i % 2 ? 0.95 : 1.07));
  if (voice === 'shiver') return ring(60, (_, a) => 1 + 0.05 * Math.sin(a * 11));
  return ring(36, () => 1);
}

/** The balloon with its tail towards (tx, ty). */
function balloon(ctx: Ctx, paint: Paint, voice: Voice, rx: number, ry: number, tx: number, ty: number, w: number, roll: number, message: () => void) {
  const { line: ink, paper } = paint;
  const far = Math.hypot(tx, ty) || 1;
  const [ux, uy] = [tx / far, ty / far];
  const rim = 1 / Math.hypot(ux / rx, uy / ry);
  const [nx, ny] = [-uy, ux];
  const at = (along: number, side: number): Dot => [ux * along + nx * side, uy * along + ny * side];
  const edge = balloonEdge(voice, rx, ry, roll * 0.3);
  const smooth = voice !== 'shout' && voice !== 'radio';
  const outline = () => {
    if (smooth) traceShape(ctx, edge);
    else {
      for (const [x, y] of edge) ctx.lineTo(x, y);
      ctx.closePath();
    }
  };
  const base = Math.min(rx, ry);
  const puffs = voice === 'dream' ? Array.from({ length: 11 }, (_, i): Dot => [Math.cos((i / 11) * TAU + roll) * rx * 0.8, Math.sin((i / 11) * TAU + roll) * ry * 0.76]) : [];
  const second: Dot | undefined = voice === 'chain' ? [(ux > 0 ? 1 : -1) * rx * 0.72, ry * 1.02] : undefined;
  const tail: Dot[] = voice === 'radio' ? [at(rim * 0.8, -base * 0.26), at(mix(rim, far, 0.45), -base * 0.02), at(mix(rim, far, 0.36), base * 0.12), at(far, 0), at(mix(rim, far, 0.62), base * 0.24), at(mix(rim, far, 0.66), base * 0.06), at(rim * 0.8, base * 0.3)] : [at(rim * 0.8, -base * 0.24), at(mix(rim, far, 0.55), -base * 0.1), at(far, 0), at(mix(rim, far, 0.45), base * 0.13), at(rim * 0.8, base * 0.26)];
  const beads = [[0.12, 0.17], [0.45, 0.12], [0.8, 0.08]].map(([t, r]) => [...at(mix(rim * 1.05, far, t), 0), r * base] as const);
  const paint2 = (color: string, grow: number) => {
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(0.01, grow * 2);
    ctx.lineJoin = smooth ? 'round' : 'miter';
    if (voice === 'dream') {
      for (const [x, y] of puffs) disc(ctx, color, x, y, base * 0.36 + grow);
      disc(ctx, color, 0, 0, rx * 0.86, ry * 0.86);
    }
    if (second) disc(ctx, color, second[0], second[1], rx * 0.62 + grow, ry * 0.52 + grow);
    if (voice === 'dream' || voice === 'whisper') for (const [x, y, r] of beads) disc(ctx, color, x, y, r + grow);
    else if (!second) {
      ctx.beginPath();
      if (voice === 'radio') for (const [x, y] of tail) ctx.lineTo(x, y);
      else {
        ctx.moveTo(...tail[0]);
        ctx.quadraticCurveTo(...tail[1], ...tail[2]);
        ctx.quadraticCurveTo(...tail[3], ...tail[4]);
      }
      ctx.closePath();
      ctx.fill();
      if (grow > 0) ctx.stroke();
    } else for (const [x, y, r] of beads.slice(1)) disc(ctx, color, x + second[0] * 0.3, y + second[1] * 0.3, r + grow);
    if (voice !== 'dream') {
      ctx.fillStyle = color;
      ctx.beginPath();
      outline();
      ctx.fill();
      if (grow > 0) ctx.stroke();
    }
  };
  if (voice === 'proud') {
    ctx.beginPath();
    traceShape(ctx, edge.map(([x, y]): Dot => [x * 1.13, y * 1.15]));
    ctx.fillStyle = ink;
    ctx.fill();
    ctx.beginPath();
    traceShape(ctx, edge.map(([x, y]): Dot => [x * 1.085, y * 1.1]));
    ctx.fillStyle = paint.yellow;
    ctx.fill();
  }
  if (voice === 'whisper') {
    // A row of dots instead of a line
    paint2(paint.space, w * 1.3);
    paint2(paper, 0);
    ctx.strokeStyle = ink;
    ctx.lineWidth = w * 1.15;
    ctx.lineCap = 'round';
    ctx.setLineDash([0.001, w * 2.5]);
    ctx.beginPath();
    outline();
    ctx.stroke();
    ctx.setLineDash([]);
    for (const [x, y, r] of beads) hoop(ctx, ink, w * 0.8, x, y, r);
  } else {
    paint2(ink, w);
    paint2(paper, 0);
  }
  if (second) curve(ctx, ink, w * 0.9, [0, 1, 2, 3, 4, 5, 6].map((k): Dot => [second[0] - rx * 0.36 + k * rx * 0.12, second[1] + ry * 0.12 + (k % 2 ? 0.07 : -0.07) * ry]));
  message();
}

// ── Astronauts: 1 tall, the hips at (0, 0) ──────────────────────────────────

interface Float {
  arms: readonly (readonly [Dot, Dot])[];
  legs: readonly (readonly [Dot, Dot])[];
  /** Which hand holds something. */
  holds?: 0 | 1;
}
const FLOATS: readonly Float[] = [
  { arms: [[[-0.24, -0.3], [-0.36, -0.42]], [[0.24, -0.28], [0.36, -0.4]]], legs: [[[-0.14, 0.18], [-0.22, 0.38]], [[0.14, 0.18], [0.23, 0.37]]] },
  { arms: [[[-0.22, -0.16], [-0.3, -0.02]], [[0.23, -0.2], [0.3, -0.36]]], legs: [[[-0.1, 0.2], [-0.24, 0.32]], [[0.13, 0.15], [0.06, 0.36]]], holds: 1 },
  { arms: [[[-0.24, -0.26], [-0.16, -0.44]], [[0.24, -0.26], [0.16, -0.44]]], legs: [[[-0.16, 0.12], [0.0, 0.26]], [[0.18, 0.1], [0.22, 0.32]]] },
  { arms: [[[-0.22, -0.32], [-0.26, -0.52]], [[0.22, -0.12], [0.16, 0.02]]], legs: [[[-0.07, 0.2], [-0.1, 0.42]], [[0.08, 0.19], [0.2, 0.34]]] },
  { arms: [[[-0.2, -0.12], [-0.08, -0.08]], [[0.2, -0.12], [0.1, -0.06]]], legs: [[[-0.2, 0.08], [-0.08, 0.22]], [[0.2, 0.08], [0.08, 0.24]]], holds: 1 },
  { arms: [[[-0.25, -0.2], [-0.4, -0.14]], [[0.25, -0.2], [0.4, -0.26]]], legs: [[[-0.06, 0.2], [-0.2, 0.3]], [[0.12, 0.17], [0.26, 0.2]]], holds: 0 },
  { arms: [[[-0.23, -0.14], [-0.14, -0.02]], [[0.25, -0.32], [0.32, -0.5]]], legs: [[[-0.12, 0.19], [-0.09, 0.4]], [[0.2, 0.06], [0.16, 0.27]]] },
];

interface Suit {
  cloth: string;
  trim: string;
  boot: string;
  look: Look;
}

type Held = (pen: Pen, paint: Paint, x: number, y: number) => void;
const HELD: readonly Held[] = [
  // Lunch box
  (pen, { red, line: ink, yellow }, x, y) => {
    pen.curve(ink, 0.025, [[x - 0.05, y + 0.03], [x, y - 0.02], [x + 0.05, y + 0.03]]);
    pen.poly(red, plate(x - 0.1, y + 0.03, 0.2, 0.13));
    if (pen.detail) pen.line(yellow, 0.02, [[x - 0.1, y + 0.08], [x + 0.1, y + 0.08]], 'butt');
  },
  // Spanner
  (pen, { steel }, x, y) => {
    pen.line(steel, 0.035, [[x - 0.02, y + 0.06], [x + 0.06, y - 0.14]]);
    for (const [dx, dy] of [[0.03, -0.2], [0.11, -0.17]]) pen.line(steel, 0.032, [[x + 0.06, y - 0.14], [x + dx, y + dy]]);
  },
  // Watering can
  (pen, { green, blue }, x, y) => {
    pen.line(green, 0.026, [[x + 0.06, y + 0.1], [x + 0.17, y + 0.02]]);
    pen.poly(green, [[x - 0.07, y + 0.01], [x + 0.06, y + 0.01], [x + 0.08, y + 0.14], [x - 0.09, y + 0.14]]);
    if (pen.detail) for (const [dx, dy] of [[0.2, 0.02], [0.23, 0.06], [0.24, -0.01]]) pen.disc(blue, x + dx, y + dy, 0.014);
  },
  // A sandwich for later
  (pen, { yellow, green, red, brown }, x, y) => {
    pen.poly(lerpColor(brown, yellow, 0.6), [[x - 0.08, y + 0.04], [x + 0.08, y + 0.04], [x, y - 0.1]]);
    if (pen.detail) {
      pen.line(green, 0.02, [[x - 0.06, y + 0.012], [x + 0.06, y + 0.012]]);
      pen.line(red, 0.016, [[x - 0.045, y - 0.014], [x + 0.045, y - 0.014]]);
    }
  },
];

function astronaut(ctx: Ctx, paint: Paint, suit: Suit, pose: Float, held: Held, mood: number, w: number) {
  const { line: ink, steel, glass, red, yellow, green, paper } = paint;
  const { cloth, trim, boot, look } = suit;
  const shade = lerpColor(cloth, ink, 0.17);
  inked(ctx, ink, w, (pen) => {
    // Backpack and aerial
    pen.line(steel, 0.018, [[0.13, -0.3], [0.17, -0.6]]);
    pen.disc(red, 0.17, -0.61, 0.024);
    pen.poly(steel, [[-0.17, -0.32], [0.17, -0.32], [0.18, 0.0], [-0.18, 0.0]]);
    for (const [i, [knee, foot]] of pose.legs.entries()) {
      pen.line(i ? cloth : shade, 0.135, [[i ? 0.06 : -0.06, 0.0], knee, foot]);
      const [dx, dy] = [foot[0] - knee[0], foot[1] - knee[1]];
      const long = Math.hypot(dx, dy) || 1;
      const [ux, uy] = [dx / long, dy / long];
      pen.line(boot, 0.15, [foot, [foot[0] + ux * 0.045, foot[1] + uy * 0.045]]);
      if (pen.detail) {
        pen.line(trim, 0.034, [[foot[0] - ux * 0.06 - uy * 0.055, foot[1] - uy * 0.06 + ux * 0.055], [foot[0] - ux * 0.06 + uy * 0.055, foot[1] - uy * 0.06 - ux * 0.055]], 'butt');
        pen.line(shade, 0.02, [[knee[0] - 0.045, knee[1]], [knee[0] + 0.045, knee[1]]]);
      }
    }
    pen.shape(cloth, [[-0.13, -0.29], [0.13, -0.29], [0.155, -0.12], [0.13, 0.05], [0, 0.085], [-0.13, 0.05], [-0.155, -0.12]]);
    if (pen.detail) {
      pen.line(trim, 0.036, [[-0.135, 0.015], [0.135, 0.015]], 'butt');
      pen.poly(steel, plate(-0.085, -0.19, 0.17, 0.125));
      for (const [k, x] of [-0.05, 0, 0.05].entries()) pen.disc([red, yellow, green][k], x, -0.155, 0.017);
      pen.line(ink, 0.014, [[-0.055, -0.1], [-0.02, -0.115], [0.015, -0.09], [0.055, -0.105]]);
    }
    for (const [i, [elbow, hand]] of pose.arms.entries()) {
      if (pose.holds === i) held(pen, paint, hand[0], hand[1]);
      const s = i ? 1 : -1;
      pen.line(i ? cloth : shade, 0.115, [[s * 0.12, -0.23], elbow, hand]);
      const [dx, dy] = [hand[0] - elbow[0], hand[1] - elbow[1]];
      const long = Math.hypot(dx, dy) || 1;
      const [ux, uy] = [dx / long, dy / long];
      const palm: Dot = [hand[0] + ux * 0.045, hand[1] + uy * 0.045];
      pen.disc(boot, palm[0], palm[1], 0.052);
      for (const q of [-0.55, 0, 0.55]) pen.line(boot, 0.03, [palm, [palm[0] + (ux * Math.cos(q) - uy * Math.sin(q)) * 0.072, palm[1] + (uy * Math.cos(q) + ux * Math.sin(q)) * 0.072]]);
      pen.line(boot, 0.03, [palm, [palm[0] - uy * s * 0.066, palm[1] + ux * s * 0.066]]);
      if (pen.detail) pen.line(trim, 0.03, [[hand[0] - ux * 0.03 - uy * 0.05, hand[1] - uy * 0.03 + ux * 0.05], [hand[0] - ux * 0.03 + uy * 0.05, hand[1] - uy * 0.03 - ux * 0.05]], 'butt');
    }
    pen.disc(cloth, 0, -0.42, 0.19, 0.178);
    for (const s of [-1, 1]) pen.disc(trim, s * 0.19, -0.42, 0.032, 0.052);
  });
  // Face behind tinted glass
  disc(ctx, ink, 0, -0.415, 0.156, 0.142);
  disc(ctx, glass, 0, -0.415, 0.144, 0.13);
  within(ctx, () => ctx.ellipse(0, -0.415, 0.144, 0.13, 0, 0, TAU), () => {
    const { skin, hair, style } = look;
    if (style > 0.5) disc(ctx, hair, 0, -0.39, 0.118, 0.12);
    disc(ctx, skin, 0, -0.405, 0.094, 0.1);
    shape(ctx, hair, style < 0.3 ? [[-0.1, -0.42], [-0.085, -0.5], [0, -0.525], [0.085, -0.5], [0.1, -0.42], [0.045, -0.47], [-0.04, -0.47]] : [[-0.104, -0.4], [-0.09, -0.5], [0, -0.53], [0.09, -0.5], [0.104, -0.4], [0.06, -0.455], [-0.05, -0.475]]);
    for (const s of [-1, 1]) {
      if (mood > 0.8) hoop(ctx, ink, 0.012, s * 0.038, -0.404, 0.018, 0.016, 0.1 * Math.PI, 0.9 * Math.PI);
      else disc(ctx, ink, s * 0.038, -0.404, 0.0125, 0.0165);
      disc(ctx, withAlpha(red, 0.3), s * 0.062, -0.372, 0.021, 0.014);
    }
    if (mood < 0.35) disc(ctx, ink, 0, -0.352, 0.018, 0.022);
    else hoop(ctx, ink, 0.012, 0, -0.368, 0.026, 0.02, 0.12 * Math.PI, 0.88 * Math.PI);
  });
  line(ctx, withAlpha(paper, 0.8), 0.017, [[-0.105, -0.46], [-0.075, -0.5]]);
  line(ctx, withAlpha(paper, 0.8), 0.017, [[-0.117, -0.43], [-0.115, -0.437]]);
}

// ── What else is up here: about 1 wide around (0, 0) ────────────────────────

type Thing = (ctx: Ctx, paint: Paint, w: number, color: string) => void;

const satellite: Thing = (ctx, { line: ink, blue, steel, red, yellow, paper }, w, color) => inked(ctx, ink, w, (pen) => {
  pen.line(steel, 0.045, [[-0.3, 0], [0.3, 0]]);
  for (const s of [-1, 1]) {
    pen.poly(blue, plate(s * 0.4 - 0.18, -0.15, 0.36, 0.3));
    if (pen.detail) {
      for (const x of [-0.06, 0.06]) pen.line(lerpColor(blue, paper, 0.45), 0.016, [[s * 0.4 + x, -0.15], [s * 0.4 + x, 0.15]], 'butt');
      pen.line(lerpColor(blue, paper, 0.45), 0.016, [[s * 0.4 - 0.18, 0], [s * 0.4 + 0.18, 0]], 'butt');
    }
  }
  pen.line(steel, 0.03, [[0, -0.2], [0, -0.32]]);
  pen.shape(paper, [[-0.18, -0.4], [0, -0.28], [0.18, -0.4], [0.08, -0.24], [-0.08, -0.24]]);
  pen.disc(red, 0, -0.42, 0.03);
  pen.poly(color, plate(-0.14, -0.2, 0.28, 0.4));
  if (pen.detail) {
    pen.disc(yellow, 0, -0.05, 0.065);
    pen.line(steel, 0.03, [[-0.09, 0.1], [0.09, 0.1]]);
  }
});
const lunchBox: Thing = (ctx, { line: ink, red, yellow, green, brown, paper, steel }, w, color) => inked(ctx, ink, w, (pen) => {
  pen.poly(lerpColor(color, ink, 0.12), [[-0.42, -0.02], [-0.34, -0.36], [0.34, -0.36], [0.42, -0.02]]);
  if (pen.detail) pen.poly(lerpColor(color, paper, 0.3), [[-0.34, -0.05], [-0.28, -0.3], [0.28, -0.3], [0.34, -0.05]]);
  pen.disc(red, 0.23, -0.07, 0.11);
  pen.line(green, 0.03, [[0.23, -0.17], [0.27, -0.22]]);
  pen.poly(lerpColor(brown, yellow, 0.6), [[-0.32, 0.0], [-0.02, 0.0], [-0.14, -0.21]]);
  if (pen.detail) pen.line(green, 0.03, [[-0.27, -0.05], [-0.06, -0.05]]);
  pen.shape(yellow, [[0.0, 0.0], [0.02, -0.16], [0.08, -0.22], [0.09, -0.1], [0.12, 0.0]]);
  pen.poly(color, plate(-0.42, 0, 0.84, 0.3));
  if (pen.detail) {
    pen.line(steel, 0.05, [[-0.08, 0.03], [0.08, 0.03]]);
    pen.disc(paper, 0, 0.17, 0.065);
    pen.line(lerpColor(color, ink, 0.25), 0.02, [[-0.36, 0.24], [0.36, 0.24]]);
  }
});
const moon: Thing = (ctx, { line: ink, yellow, paper, red, brown }, w, color) => {
  inked(ctx, ink, w, (pen) => {
    pen.line(brown, 0.025, [[0.1, -0.36], [0.13, -0.66]]);
    pen.poly(color === yellow ? red : color, [[0.13, -0.66], [0.36, -0.58], [0.12, -0.5]]);
    pen.disc(lerpColor(yellow, paper, 0.5), 0, 0, 0.42);
  });
  const crater = lerpColor(lerpColor(yellow, paper, 0.4), brown, 0.3);
  for (const [x, y, r] of [[-0.2, -0.16, 0.09], [0.16, -0.2, 0.06], [0.22, 0.1, 0.09], [-0.12, 0.2, 0.07], [-0.3, 0.06, 0.04], [0.02, 0.02, 0.04]]) {
    disc(ctx, crater, x, y, r, r * 0.85);
    hoop(ctx, ink, 0.012, x, y, r, r * 0.85, Math.PI, 1.7 * Math.PI);
  }
};
const capsule: Thing = (ctx, { line: ink, paper, orange, glass, steel, red }, w, color) => inked(ctx, ink, w, (pen) => {
  pen.shape(orange, [[-0.2, 0.36], [-0.1, 0.62], [0, 0.48], [0.1, 0.64], [0.2, 0.36]]);
  pen.poly(steel, [[-0.24, 0.28], [0.24, 0.28], [0.32, 0.4], [-0.32, 0.4]]);
  pen.poly(paper, [[-0.4, 0.28], [-0.2, -0.26], [0.2, -0.26], [0.4, 0.28]]);
  pen.shape(color, [[-0.2, -0.26], [-0.12, -0.44], [0, -0.5], [0.12, -0.44], [0.2, -0.26]]);
  pen.line(steel, 0.03, [[0, -0.5], [0, -0.62]]);
  pen.disc(red, 0, -0.64, 0.035);
  if (pen.detail) {
    pen.line(color, 0.06, [[-0.35, 0.18], [0.35, 0.18]], 'butt');
    pen.disc(ink, 0, -0.04, 0.14);
    pen.disc(glass, 0, -0.04, 0.11);
    pen.line(paper, 0.022, [[-0.05, -0.05], [0.0, -0.1]]);
  }
});
/** Somebody had to come along. */
const spaceCat: Thing = (ctx, paint, w, color) => {
  const { line: ink, paper, orange, glass, red } = paint;
  inked(ctx, ink, w, (pen) => {
    pen.curve(orange, 0.07, [[0.3, 0.16], [0.46, 0.08], [0.44, -0.12], [0.54, -0.2]]);
    for (const [x, y, dx, dy] of [[-0.1, 0.24, -0.1, 0.18], [0.2, 0.24, 0.1, 0.16], [-0.16, 0.1, -0.2, 0.06], [0.06, 0.26, 0.0, 0.2]]) pen.line(paper, 0.1, [[x, y], [x + dx, y + dy]]);
    pen.shape(paper, [[-0.2, 0.0], [0.1, -0.04], [0.32, 0.08], [0.3, 0.28], [0, 0.32], [-0.2, 0.22]]);
    if (pen.detail) pen.line(color, 0.05, [[0.1, -0.02], [0.08, 0.3]], 'butt');
    pen.disc(paper, -0.16, -0.16, 0.29, 0.27);
  });
  disc(ctx, ink, -0.17, -0.16, 0.245, 0.225);
  disc(ctx, glass, -0.17, -0.16, 0.225, 0.205);
  disc(ctx, orange, -0.17, -0.11, 0.15, 0.13);
  for (const s of [-1, 1]) poly(ctx, orange, [[-0.17 + s * 0.05, -0.2], [-0.17 + s * 0.12, -0.33], [-0.17 + s * 0.15, -0.13]]);
  for (const s of [-1, 1]) disc(ctx, ink, -0.17 + s * 0.06, -0.12, 0.018, 0.024);
  poly(ctx, red, [[-0.19, -0.08], [-0.15, -0.08], [-0.17, -0.055]]);
  line(ctx, withAlpha(paper, 0.8), 0.025, [[-0.33, -0.24], [-0.28, -0.3]]);
};
const armChair: Thing = (ctx, { line: ink, yellow, brown, paper }, w, color) => inked(ctx, ink, w, (pen) => {
  const dark = lerpColor(color, ink, 0.18);
  for (const x of [-0.26, 0.26]) pen.line(brown, 0.05, [[x, 0.26], [x * 1.08, 0.38]]);
  pen.shape(dark, [[-0.3, -0.2], [-0.2, -0.42], [0.2, -0.42], [0.3, -0.2], [0.3, 0.16], [-0.3, 0.16]]);
  pen.shape(color, [[-0.26, 0.04], [0.26, 0.04], [0.28, 0.16], [0.24, 0.27], [-0.24, 0.27], [-0.28, 0.16]]);
  for (const s of [-1, 1]) pen.shape(color, [[s * 0.24, -0.08], [s * 0.4, -0.1], [s * 0.44, 0.06], [s * 0.4, 0.27], [s * 0.24, 0.27]]);
  if (pen.detail) {
    for (const [x, y] of [[-0.12, -0.24], [0.02, -0.3], [0.14, -0.22], [-0.02, -0.12]]) pen.disc(lerpColor(dark, ink, 0.3), x, y, 0.016);
    pen.poly(yellow, [[-0.14, -0.06], [0.08, -0.1], [0.12, 0.08], [-0.1, 0.1]]);
    pen.line(paper, 0.02, [[-0.08, -0.03], [0.05, 0.05]]);
  }
});
/** Listens day and night. */
const dishPlanet: Thing = (ctx, { line: ink, green, brown, steel, paper, red, orange }, w, color) => inked(ctx, ink, w, (pen) => {
  pen.line(steel, 0.04, [[-0.04, -0.1], [0.0, -0.26]]);
  pen.line(steel, 0.026, [[0.03, -0.32], [0.24, -0.5]]);
  pen.disc(red, 0.25, -0.51, 0.035);
  pen.shape(paper, [[-0.24, -0.5], [-0.12, -0.24], [0.1, -0.14], [0.26, -0.2], [0.04, -0.34]]);
  pen.disc(green, 0, 0.16, 0.36, 0.33);
  if (pen.detail) {
    pen.shape(brown, [[-0.24, 0.1], [-0.08, 0.04], [0.04, 0.16], [-0.1, 0.28], [-0.26, 0.24]]);
    pen.disc(brown, 0.2, 0.28, 0.08, 0.06);
  }
  pen.poly(orange, [[0.18, -0.12], [0.36, -0.02], [0.3, 0.12], [0.12, 0.02]]);
  pen.poly(color, [[0.14, -0.14], [0.32, -0.22], [0.42, 0.02]]);
});
/** The sock has to be somewhere. */
const washer: Thing = (ctx, { line: ink, paper, steel, blue, glass, red, yellow }, w, color) => inked(ctx, ink, w, (pen) => {
  pen.line(red, 0.1, [[0.3, 0.02], [0.44, 0.0], [0.5, 0.1]]);
  pen.poly(paper, plate(-0.34, -0.4, 0.68, 0.8));
  if (pen.detail) {
    pen.poly(lerpColor(paper, steel, 0.4), plate(-0.34, -0.4, 0.68, 0.16));
    pen.poly(color, plate(-0.28, -0.36, 0.2, 0.08));
    for (const x of [0.08, 0.2]) pen.disc(yellow, x, -0.32, 0.035);
    pen.disc(ink, 0, 0.09, 0.245);
    pen.disc(steel, 0, 0.09, 0.225);
    pen.disc(glass, 0, 0.09, 0.17);
    pen.curve(blue, 0.07, [[-0.14, 0.12], [-0.05, 0.08], [0.05, 0.14], [0.14, 0.1]]);
    pen.line(color, 0.06, [[-0.03, 0.02], [0.02, 0.1]]);
  }
});
const THINGS: readonly Thing[] = [satellite, lunchBox, moon, capsule, spaceCat, armChair, dishPlanet, washer];

// scheme-mode: semantic — space, suits and messages are mixed from the palette
export const astronautRadioBalloons: PatternGenerator = {
  name: 'astronaut-radio-balloons',
  displayName: 'Astronaut Radio Balloons',
  description:
    'Astronauts float upside down between satellites, moons and lunch boxes and chat by radio. Their jagged, wavy, dotted and chained balloons hold no words, only pizza, socks, whales, home, a leaking pipe and one very long sigh.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;
    const suitSize = getParam(options, paramDefs, 'suitSize');
    const chatter = getParam(options, paramDefs, 'chatter');
    const floating = getParam(options, paramDefs, 'floating');
    const granularity = getParam(options, paramDefs, 'granularity');
    const plan = forkRand(rand);
    const layoutRand = forkRand(rand);
    const deckRand = forkRand(rand);

    const short = Math.min(width, height);
    const unit = short / Math.min(granularity, short / 72);
    const [cx, cy] = [width / 2, height / 2];
    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue, brights } = tones;
    const one = pool[0];
    const tint = (share: number) => lerpColor(bg, one, share);
    const space = rich ? (night ? lerpColor(bg, relight(hue(262), 24, 50), 0.55) : lerpColor(bg, relight(hue(290), 66, 45), 0.46)) : night ? tint(0.06) : tint(0.3);
    const vivid = (degrees: number, light: number, dark: number, s = 72) => relight(hue(degrees), night ? dark : light, s);
    const grey = (share: number) => (night ? lerpColor(ink, one, share) : lerpColor(bg, one, 1 - share));
    const paint: Paint = {
      ...tones,
      space,
      line: rich ? lerpColor(ink, hue(250), night ? 0.05 : 0.16) : night ? lerpColor(bg, '#000000', 0.45) : lerpColor(one, ink, 0.3),
      paper: rich ? lerpColor(pale, '#ffffff', 0.35) : night ? lerpColor(one, pale, 0.55) : lerpColor(bg, pale, 0.65),
      steel: rich ? lerpColor(lerpColor(pale, ink, 0.34), hue(220), 0.18) : grey(0.62),
      glass: rich ? lerpColor(vivid(195, 72, 66, 55), pale, 0.15) : grey(0.78),
      red: rich ? vivid(4, 54, 58) : grey(0.36),
      orange: rich ? vivid(26, 58, 60, 86) : grey(0.52),
      yellow: rich ? vivid(46, 58, 62, 92) : grey(0.74),
      green: rich ? vivid(150, 42, 48, 48) : grey(0.44),
      blue: rich ? vivid(210, 50, 56, 66) : grey(0.4),
      violet: rich ? vivid(290, 48, 58, 48) : grey(0.48),
      brown: rich ? vivid(24, 34, 40, 48) : grey(0.3),
    };
    const { line: outline, paper, yellow } = paint;

    ctx.fillStyle = space;
    ctx.fillRect(0, 0, width, height);

    // ── Screen tone, as in a comic: dots that swell in slow waves
    const pitch = Math.max(unit * 0.021, 7);
    const [p1, p2, p3] = rolls(plan, 3).map((roll) => roll * TAU);
    const tone = (share: number) => (rich ? lerpColor(space, night ? hue(275) : relight(hue(290), 52, 45), share) : lerpColor(space, one, share));
    ctx.fillStyle = tone(night ? 0.2 : 0.3);
    ctx.beginPath();
    const rows = Math.ceil(cy / pitch / 0.87) + 1;
    for (let j = -rows; j <= rows; j++) for (let i = Math.floor(-cx / pitch) - 1; i <= cx / pitch + 1; i++) {
      const [x, y] = [cx + (i + (wrap(j, 2) ? 0.5 : 0)) * pitch, cy + j * pitch * 0.87];
      const [u, v] = [(x - cx) / unit, (y - cy) / unit];
      const wave = Math.sin(u * 3.1 + p1 + Math.sin(v * 2.6 + p2) * 1.2) + Math.sin(v * 4.3 - u * 1.7 + p3);
      const r = pitch * 0.46 * clamp((wave - 0.25) / 1.5, 0, 1) ** 0.6;
      if (r < 0.6) continue;
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
    ctx.fill();

    // ── Everybody floats at a place of their own
    const items = wideToss(layoutRand, { width, height, unit, pad: 0.35, focus: [(plan() - 0.5) * 0.3, (plan() - 0.5) * 0.1] }, [
      { radius: 0.2, jitter: 0.08 },
      { radius: 0.085, jitter: 0.2, fill: 0.95 },
      { radius: 0.034, jitter: 0.3, fill: 0.85 },
    ], 0.008);
    const deal = (count: number) => {
      const order = Array.from({ length: count }, (_, i) => i);
      const cards = rolls(deckRand, count);
      for (let i = count - 1; i > 0; i--) {
        const k = Math.floor(cards[i] * (i + 1));
        [order[i], order[k]] = [order[k], order[i]];
      }
      return order;
    };
    const [messages, voices, poses, things] = [deal(MESSAGES.length), deal(VOICES.length), deal(FLOATS.length), deal(THINGS.length)];
    const near = (tier: number) => items.filter((item) => item.tier === tier).sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy));
    const w = Math.max(1.1, unit * 0.0042);
    const seen = ({ x, y }: TossItem, room: number) => x > -room && x < width + room && y > -room && y < height + room;

    const crew = near(0).map((item, n) => {
      const own = item.rand;
      const [angleRoll, turnRoll, flipRoll, clothRoll, trimRoll, bootRoll, moodRoll, voiceRoll, heldRoll, talkRoll, hangRoll] = rolls(own, 11);
      const look = dress(tones, space, own);
      const cloth = contrastingColor(space, [pick([paper, paper, pick(brights, clothRoll)], (clothRoll * 5) % 1), paper], 1.5);
      const side = flipRoll < 0.5 ? -1 : 1;
      // The balloon stands above, to the left or the right
      const a = -Math.PI / 2 + side * mix(0.25, 1.25, angleRoll);
      const { x, y, r } = item;
      const body: Dot = [x - Math.cos(a) * r * 0.52, y - Math.sin(a) * r * 0.5];
      const lean = (turnRoll - 0.5) * 2;
      const turn = Math.abs(lean) > 0.78 && floating > 0.4 ? Math.PI + lean * 0.4 : -side * 0.15 + lean * 1.7 * floating;
      const s = r * 1.28 * suitSize;
      return {
        n, item, body, turn, s, side, moodRoll, voiceRoll, hangRoll, talks: talkRoll < chatter,
        balloon: [x + Math.cos(a) * r * 0.52, y + Math.sin(a) * r * 0.56] as Dot,
        // Middle of the helmet, turned with the body
        head: [body[0] + Math.sin(turn) * 0.42 * s, body[1] - Math.cos(turn) * 0.42 * s] as Dot,
        suit: {
          cloth,
          trim: contrastingColor(cloth, [pick(brights, trimRoll), pick(brights, (trimRoll + 0.4) % 1), paint.red, outline], 1.5),
          boot: contrastingColor(cloth, [pick(brights, bootRoll), paint.orange, paint.steel, outline], 1.3),
          look,
        },
        pose: FLOATS[poses[n % FLOATS.length]],
        held: pick(HELD, heldRoll),
      };
    });

    // ── Lines that hold everybody, more or less
    const anchors = near(1);
    for (const { body, turn, s, item, hangRoll, suit } of crew) {
      if (!seen(item, unit * 0.9)) continue;
      const from: Dot = [body[0] - Math.sin(turn) * -0.02 * s, body[1] + Math.cos(turn) * -0.12 * s];
      const goal = anchors.map((anchor, k) => ({ anchor, k, far: Math.hypot(anchor.x - from[0], anchor.y - from[1]) })).filter(({ far }) => far > unit * 0.2).sort((p, q) => p.far - q.far)[0];
      const to: Dot = goal && goal.far < unit * 0.62 && hangRoll < 0.85 ? [goal.anchor.x, goal.anchor.y] : [from[0] + Math.cos(hangRoll * 40) * unit * 0.3, from[1] + Math.sin(hangRoll * 40) * unit * 0.3];
      const curls = 2 + Math.floor(hangRoll * 3 + floating * 2);
      const curl = unit * mix(0.02, 0.034, floating);
      const long = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
      const [ux, uy] = [(to[0] - from[0]) / long, (to[1] - from[1]) / long];
      const steps = curls * 12;
      const cord = Array.from({ length: steps + 1 }, (_, i): Dot => {
        const t = i / steps;
        const a = t * curls * TAU;
        const swing = Math.sin(t * Math.PI) * unit * 0.05 * (hangRoll < 0.5 ? 1 : -1);
        const along = t * long - Math.sin(a) * curl;
        const across = (1 - Math.cos(a)) * curl + swing;
        return [from[0] + ux * along - uy * across, from[1] + uy * along + ux * across];
      });
      const color = contrastingColor(space, [suit.trim, yellow, paper], 1.6);
      curve(ctx, outline, unit * 0.0085 + w * 1.6, cord);
      curve(ctx, color, unit * 0.0085, cord);
      const end = cord[cord.length - 1];
      disc(ctx, outline, end[0], end[1], unit * 0.014 + w);
      disc(ctx, color, end[0], end[1], unit * 0.014);
    }

    // ── Small stuff that got loose
    if (unit * 0.034 > 4.5) for (const item of near(2)) {
      if (!seen(item, unit * 0.06)) continue;
      const [kind, turn, roll] = rolls(item.rand, 3);
      const color = contrastingColor(space, [pick(brights, roll), yellow, paper], 1.6);
      const spark = contrastingColor(space, [yellow, paper, outline], 1.7);
      place(ctx, item.x, item.y, item.r * 1.7, () => {
        if (kind < 0.42) {
          const r = 0.26 + roll * 0.24;
          poly(ctx, spark, Array.from({ length: 8 }, (_, i): Dot => [Math.cos(i * 0.785) * (i % 2 ? r * 0.3 : r), Math.sin(i * 0.785) * (i % 2 ? r * 0.3 : r)]));
        } else if (kind < 0.56) for (const [q, r] of [0.18, 0.34, 0.5].entries()) hoop(ctx, spark, 0.075, -0.3, 0, r, r, -0.7 + q * 0.06, 0.7 - q * 0.06);
        else inked(ctx, outline, w / (item.r * 1.7), (pen) => {
          if (kind < 0.68) {
            pen.curve(paint.orange, 0.12, [[-0.55, 0.12], [0, 0.2], [0.55, -0.12], [0.1, -0.18], [-0.3, -0.02]]);
            pen.disc(color, 0, 0, 0.32);
          } else if (kind < 0.78) {
            pen.poly(paint.steel, Array.from({ length: 6 }, (_, i): Dot => [Math.cos(i * 1.047) * 0.34, Math.sin(i * 1.047) * 0.34]));
            if (pen.detail) pen.disc(outline, 0, 0, 0.14);
          } else if (kind < 0.89) {
            pen.line(paint.green, 0.08, [[0, -0.28], [0.08, -0.44]]);
            pen.shape(paint.red, [[0, -0.24], [0.3, -0.26], [0.36, 0.08], [0.1, 0.36], [-0.1, 0.36], [-0.36, 0.08], [-0.3, -0.26]]);
          } else {
            pen.line(color, 0.26, [[0, -0.3], [0, 0.12], [0.18, 0.24]]);
            if (pen.detail) for (const y of [-0.24, -0.06]) pen.line(paper, 0.07, [[-0.13, y], [0.13, y]], 'butt');
          }
        });
      }, kind < 0.42 ? 0 : (turn - 0.5) * 4);
    }

    for (const [n, item] of anchors.entries()) {
      const [turn, colorRoll, talkRoll, voiceRoll] = rolls(item.rand, 4);
      if (!seen(item, unit * 0.2)) continue;
      const s = item.r * 1.86;
      if (talkRoll < chatter * 0.34) {
        // Somebody far away answers: only a balloon arrives
        const voice = pick(['radio', 'whisper', 'shiver'] as const, voiceRoll);
        place(ctx, item.x, item.y, 1, () => balloon(ctx, paint, voice, item.r * 0.86, item.r * 0.72, (turn < 0.5 ? -1 : 1) * item.r * 0.9, item.r * 1.0, w, turn, () => place(ctx, 0, 0, item.r * 1.12, () => MESSAGES[messages[(n * 2 + 11) % MESSAGES.length]](ctx, paint))));
      } else {
        const color = contrastingColor(space, [pick(brights, colorRoll), pick(brights, (colorRoll + 0.4) % 1), yellow, paper], 1.5);
        place(ctx, item.x, item.y, s, () => THINGS[things[n % THINGS.length]](ctx, paint, w / s, color), (turn - 0.5) * mix(0.3, 1.3, floating));
      }
    }

    for (const { n, item, body, turn, s, moodRoll, voiceRoll, talks, balloon: at, head, suit, pose, held, side } of crew) {
      if (!seen(item, unit * 0.32)) continue;
      const { r } = item;
      if (talks) {
        const voice = VOICES[voices[n % VOICES.length]];
        const [dx, dy] = [head[0] - at[0], head[1] - at[1]];
        const far = Math.hypot(dx, dy) || 1;
        // The tail stops short of the helmet
        const stop = Math.max(0.2, (far - s * 0.24) / far);
        const message = MESSAGES[messages[n % MESSAGES.length]];
        const wide = message === longSigh ? 1.22 : 1;
        const [rx, ry] = voice === 'shout' ? [r * 0.52 * wide, r * 0.42] : [r * 0.57 * wide, r * 0.46];
        place(ctx, at[0], at[1], 1, () => balloon(ctx, paint, voice, rx, ry, dx * stop, dy * stop, w * 1.15, voiceRoll, () => place(ctx, 0, 0, ry * 1.66 * wide, () => message(ctx, paint))));
      } else for (const [k, q] of [0.1, 0.16, 0.22].entries()) hoop(ctx, contrastingColor(space, [yellow, paper, outline], 1.6), w * 1.3, mix(head[0], at[0], 0.6), mix(head[1], at[1], 0.6), q * r, q * r, -Math.PI / 2 + side * 0.4 - 0.7 + k * 0.05, -Math.PI / 2 + side * 0.4 + 0.7 - k * 0.05);
      place(ctx, body[0], body[1], s, () => astronaut(ctx, paint, suit, pose, held, moodRoll, w / s), turn, side);
    }
  },
};
