import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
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
import { contrastingColor, forkPlaces, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'houseSize', label: 'House Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'icing', label: 'Icing (thin to thick)', min: 0.4, max: 1.4, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'sweets', label: 'Sweets (few to many)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
/** Distance between two streets, as a share of the short side for houses of size 1. */
const STREET = 0.72;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const wrap = (i: number, n: number) => ((i % n) + n) % n;

interface Paint {
  ink: string;
  dough: string;
  baked: string;
  crumb: string;
  icing: string;
  shine: string;
  shadow: string;
  /** Sweet colours that stand out from the dough. */
  candy: string[];
  glass: string;
  leaf: string;
  /** Icing width factor and share of sweets, from the controls. */
  thick: number;
  sweets: number;
  /** Pixels in one unit of the current drawing. */
  px: number;
}

function atLightness(color: string, lightness: number, saturation: number): string {
  const { h, s } = rgbToHsl(...hexToRgb(color));
  return rgbToHex(...hslToRgb(h, s < 8 ? s : Math.min(s, saturation), lightness));
}

function trace(ctx: Ctx, points: readonly Dot[], close = false) {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  if (close) ctx.closePath();
}

function fillShape(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx, points, true);
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[], cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace(ctx, points);
  ctx.stroke();
}

function disc(ctx: Ctx, x: number, y: number, rx: number, ry: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
  ctx.fill();
}

const rect = (x: number, y: number, w: number, h: number): Dot[] => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];

/** Points at even distances along a path. */
function walk(points: readonly Dot[], step: number, start = 0): Dot[] {
  const list: Dot[] = [];
  let left = start;
  for (let i = 1; i < points.length; i++) {
    const [[ax, ay], [bx, by]] = [points[i - 1], points[i]];
    const length = Math.hypot(bx - ax, by - ay);
    while (left <= length && length > 0) {
      list.push([lerp(ax, bx, left / length), lerp(ay, by, left / length)]);
      left += step;
    }
    left -= length;
  }
  return list;
}

// ── Dough, icing and sweets ─────────────────────────────────────────────────

/** A slab of gingerbread with a soft, darker rim. */
function slab(ctx: Ctx, points: readonly Dot[], paint: Paint, tone = paint.dough) {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.fillStyle = paint.baked;
  ctx.strokeStyle = paint.baked;
  ctx.lineWidth = 0.028;
  ctx.beginPath();
  trace(ctx, points, true);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = tone;
  ctx.fill();
  ctx.clip();
  for (const [width, alpha] of [[0.12, 0.16], [0.075, 0.24], [0.035, 0.4]]) {
    ctx.strokeStyle = withAlpha(paint.baked, alpha);
    ctx.lineWidth = width;
    ctx.stroke();
  }
  ctx.restore();
}

/** A raised line of icing: shadow, body and highlight. */
function pipe(ctx: Ctx, points: readonly Dot[], width: number, paint: Paint, color = paint.icing) {
  const w = Math.max(width * paint.thick, 1.3 / paint.px);
  const move = (dx: number, dy: number): Dot[] => points.map(([x, y]) => [x + dx * w, y + dy * w]);
  if (paint.px > 90) line(ctx, paint.shadow, w, move(0.22, 0.3));
  line(ctx, color, w, points);
  if (paint.px > 130) line(ctx, paint.shine, w * 0.26, move(-0.14, -0.2));
}

/** Dots of icing along a path. */
function beads(ctx: Ctx, points: readonly Dot[], width: number, paint: Paint, color = paint.icing) {
  const r = Math.max(width * paint.thick * 0.5, 0.9 / paint.px);
  for (const [x, y] of walk(points, r * 2.5)) {
    if (paint.px > 90) disc(ctx, x + r * 0.25, y + r * 0.35, r, r, paint.shadow);
    disc(ctx, x, y, r, r, color);
    if (paint.px > 130) disc(ctx, x - r * 0.3, y - r * 0.32, r * 0.3, r * 0.3, paint.shine);
  }
}

/** Icing that lies on an edge and runs down in drops. `from` and `to` are its ends. */
function drip(ctx: Ctx, from: Dot, to: Dot, height: number, paint: Paint, rand: Rand, color = paint.icing) {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const count = Math.max(2, Math.round(length / (height * 1.15)));
  const h = height * (0.55 + 0.5 * paint.thick);
  const at = (t: number, drop: number): Dot => [lerp(from[0], to[0], t), lerp(from[1], to[1], t) + drop];
  const path = (shift: number) => {
    ctx.beginPath();
    ctx.moveTo(from[0] - h * 0.15, from[1] - h * 0.32 + shift);
    ctx.lineTo(to[0] + h * 0.15, to[1] - h * 0.32 + shift);
    ctx.lineTo(...at(1, h * 0.2 + shift));
    for (let i = count - 1; i >= 0; i--) {
      const long = h * (0.35 + drops[i] * 0.85);
      const [a, b, c] = [(i + 0.86) / count, (i + 0.5) / count, (i + 0.14) / count];
      ctx.bezierCurveTo(...at(a, h * 0.2 + shift), ...at(a - 0.06 / count, long + shift), ...at(b, long + shift));
      ctx.bezierCurveTo(...at(c + 0.06 / count, long + shift), ...at(c, h * 0.2 + shift), ...at(i / count, h * 0.2 + shift));
    }
    ctx.closePath();
  };
  const drops = rolls(rand, count);
  if (paint.px > 70) {
    path(h * 0.16);
    ctx.fillStyle = paint.shadow;
    ctx.fill();
  }
  path(0);
  ctx.fillStyle = color;
  ctx.fill();
  if (paint.px > 130) line(ctx, paint.shine, h * 0.13, [at(0.02, -h * 0.12), at(0.98, -h * 0.12)]);
}

type Sweet = (ctx: Ctx, r: number, color: string, paint: Paint) => void;

const SWEETS: readonly Sweet[] = [
  (ctx, r, color, { ink, shine }) => {
    disc(ctx, r * 0.1, r * 0.14, r, r, lerpColor(color, ink, 0.45));
    disc(ctx, 0, 0, r, r * 0.96, color);
    disc(ctx, -r * 0.3, -r * 0.36, r * 0.3, r * 0.2, withAlpha(shine, 0.75));
  },
  (ctx, r, color, { icing, ink }) => {
    // Peppermint
    disc(ctx, r * 0.1, r * 0.14, r, r, lerpColor(color, ink, 0.45));
    disc(ctx, 0, 0, r, r, icing);
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU;
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(Math.cos(a - 0.35) * r * 0.6, Math.sin(a - 0.35) * r * 0.6, Math.cos(a) * r, Math.sin(a) * r);
      ctx.arc(0, 0, r, a, a + 0.55);
      ctx.quadraticCurveTo(Math.cos(a + 0.2) * r * 0.6, Math.sin(a + 0.2) * r * 0.6, 0, 0);
    }
    ctx.fill();
  },
  (ctx, r, color, { ink, shine }) => {
    // Gumdrop with sugar
    ctx.fillStyle = lerpColor(color, ink, 0.4);
    ctx.beginPath();
    ctx.roundRect(-r * 0.96, r * 0.42, r * 2, r * 0.55, r * 0.25);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(-r * 0.95, r * 0.75);
    ctx.bezierCurveTo(-r * 0.95, -r * 1.35, r * 0.95, -r * 1.35, r * 0.95, r * 0.75);
    ctx.closePath();
    ctx.fill();
    for (const [x, y] of [[-0.45, 0.3], [0.1, 0.45], [0.5, 0.2], [-0.1, -0.1], [0.28, -0.35], [-0.38, -0.3]]) disc(ctx, x * r, y * r, r * 0.1, r * 0.1, withAlpha(shine, 0.8));
  },
  (ctx, r, color, { ink, shine }) => {
    // Square chew
    ctx.fillStyle = lerpColor(color, ink, 0.45);
    ctx.beginPath();
    ctx.roundRect(-r * 0.78, -r * 0.72, r * 1.7, r * 1.7, r * 0.3);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(-r * 0.88, -r * 0.88, r * 1.7, r * 1.7, r * 0.3);
    ctx.fill();
    line(ctx, withAlpha(shine, 0.7), r * 0.18, [[-r * 0.5, -r * 0.55], [r * 0.3, -r * 0.55]]);
  },
];

function placeSweet(ctx: Ctx, x: number, y: number, r: number, kind: number, color: string, paint: Paint) {
  ctx.save();
  ctx.translate(x, y);
  if (r * paint.px < 3) disc(ctx, 0, 0, r, r, color);
  else SWEETS[kind % SWEETS.length](ctx, r, color, paint);
  ctx.restore();
}

/** A striped sugar stick along a path. */
function candyStick(ctx: Ctx, points: readonly Dot[], width: number, color: string, paint: Paint) {
  line(ctx, lerpColor(paint.icing, paint.ink, 0.35), width * 1.16, points.map(([x, y]) => [x + width * 0.08, y + width * 0.06]));
  line(ctx, paint.icing, width, points);
  const marks = walk(points, width * 0.85, width * 0.4);
  ctx.strokeStyle = color;
  ctx.lineWidth = width * 0.36;
  ctx.lineCap = 'butt';
  ctx.beginPath();
  for (let i = 1; i < marks.length; i++) {
    const [[ax, ay], [bx, by]] = [marks[i - 1], marks[i]];
    const length = Math.hypot(bx - ax, by - ay) || 1;
    const [tx, ty] = [(bx - ax) / length, (by - ay) / length];
    const w = width * 0.5;
    ctx.moveTo(ax - ty * w - tx * w * 0.45, ay + tx * w - ty * w * 0.45);
    ctx.lineTo(ax + ty * w + tx * w * 0.45, ay - tx * w + ty * w * 0.45);
  }
  ctx.stroke();
}

/** A cane that stands on (0, 0) and hooks to the right. */
const canePath = (h: number, hook: number): Dot[] => [
  [0, 0],
  [0, -h + hook],
  ...Array.from({ length: 9 }, (_, i): Dot => {
    const a = Math.PI + (i / 8) * Math.PI * 1.08;
    return [hook + Math.cos(a) * hook, -h + hook + Math.sin(a) * hook];
  }),
];

// ── Houses: 1 wide, standing on y = 0 ───────────────────────────────────────

interface House {
  front: readonly Dot[];
  /** Edges that carry a band of roof with sweets on it. */
  verge?: readonly Dot[][];
  /** Roof faces covered with sugar tiles. */
  plane?: readonly Dot[][];
  windows: readonly (readonly [number, number, number, number, ('arch' | 'round' | 'square')?])[];
  door: readonly [number, number, number];
  chimney?: readonly [number, number];
  steeple?: number;
  awning?: boolean;
  unfinished?: boolean;
}

const bell = (half: number, low: number, high: number): Dot[] =>
  Array.from({ length: 21 }, (_, i) => {
    const t = i / 10 - 1;
    const s = Math.abs(t);
    const y = s > 0.55 ? lerp(low, low - (high - low) * 0.34, Math.sin(((1 - s) / 0.45) * (Math.PI / 2))) : lerp(low + (low - high) * -0.34, high, Math.cos((s / 0.55) * (Math.PI / 2)));
    return [t * half, y];
  });

const HOUSES: readonly House[] = [
  { front: [[-0.42, 0], [-0.42, -0.6], [0, -1.04], [0.42, -0.6], [0.42, 0]], verge: [[[-0.52, -0.5], [0, -1.06], [0.52, -0.5]]], windows: [[-0.24, -0.36, 0.19, 0.2], [0.24, -0.36, 0.19, 0.2], [0, -0.74, 0.17, 0.17, 'round']], door: [0, 0.2, 0.36], chimney: [0.29, -0.78] },
  { front: [[-0.33, 0], [-0.33, -0.92], [0, -1.36], [0.33, -0.92], [0.33, 0]], verge: [[[-0.43, -0.8], [0, -1.38], [0.43, -0.8]]], windows: [[-0.15, -0.66, 0.17, 0.22, 'arch'], [0.15, -0.66, 0.17, 0.22, 'arch'], [0, -1.03, 0.16, 0.16, 'round'], [0.17, -0.28, 0.17, 0.18]], door: [-0.13, 0.2, 0.36] },
  { front: [[-0.46, 0], [0, -1.12], [0.46, 0]], verge: [[[-0.52, -0.02], [0, -1.16], [0.52, -0.02]]], windows: [[0, -0.6, 0.2, 0.22, 'arch'], [-0.24, -0.2, 0.13, 0.13, 'round'], [0.24, -0.2, 0.13, 0.13, 'round']], door: [0, 0.2, 0.34] },
  { front: [[-0.42, 0], [-0.42, -0.5], [-0.3, -0.82], [0, -1.0], [0.3, -0.82], [0.42, -0.5], [0.42, 0]], verge: [[[-0.52, -0.42], [-0.35, -0.84], [0, -1.04], [0.35, -0.84], [0.52, -0.42]]], windows: [[0, -0.7, 0.24, 0.18], [-0.29, -0.3, 0.14, 0.18], [0.29, -0.3, 0.14, 0.18]], door: [0, 0.32, 0.36] },
  { front: [[-0.42, 0], [-0.42, -0.62], [-0.3, -0.62], [-0.3, -0.8], [-0.18, -0.8], [-0.18, -0.98], [-0.08, -0.98], [-0.08, -1.12], [0.08, -1.12], [0.08, -0.98], [0.18, -0.98], [0.18, -0.8], [0.3, -0.8], [0.3, -0.62], [0.42, -0.62], [0.42, 0]], windows: [[-0.24, -0.4, 0.17, 0.2, 'arch'], [0, -0.68, 0.17, 0.2, 'arch'], [0.24, -0.4, 0.17, 0.2, 'arch']], door: [0, 0.2, 0.34] },
  { front: [[-0.44, 0], [-0.44, -0.5], [-0.16, -0.5], [-0.16, -0.98], [0.16, -0.98], [0.16, -0.5], [0.44, -0.5], [0.44, 0]], plane: [[[-0.5, -0.46], [-0.4, -0.68], [-0.15, -0.68], [-0.15, -0.46]], [[0.15, -0.46], [0.15, -0.68], [0.4, -0.68], [0.5, -0.46]], [[-0.23, -0.94], [0, -1.46], [0.23, -0.94]]], windows: [[-0.29, -0.28, 0.14, 0.22, 'arch'], [0.29, -0.28, 0.14, 0.22, 'arch'], [0, -0.78, 0.18, 0.18, 'round'], [0, -0.52, 0.12, 0.16, 'arch']], door: [0, 0.19, 0.32], steeple: -1.46 },
  { front: [[-0.4, 0], ...bell(0.4, -0.56, -1.08), [0.4, 0]], verge: [bell(0.45, -0.56, -1.1)], windows: [[-0.22, -0.36, 0.17, 0.2, 'arch'], [0.22, -0.36, 0.17, 0.2, 'arch'], [0, -0.76, 0.19, 0.19, 'round']], door: [0, 0.2, 0.36] },
  { front: [[-0.44, 0], [-0.44, -0.44], [0.44, -0.44], [0.44, 0]], plane: [[[-0.54, -0.4], [-0.36, -0.84], [0.36, -0.84], [0.54, -0.4]]], windows: [[-0.27, -0.25, 0.18, 0.18], [0.27, -0.25, 0.18, 0.18]], door: [0, 0.2, 0.35], chimney: [-0.2, -0.82] },
  { front: [[-0.28, 0], [-0.28, -0.84], [0.28, -0.84], [0.28, 0]], plane: [[[-0.37, -0.8], [0, -1.4], [0.37, -0.8]]], windows: [[0, -0.64, 0.18, 0.22, 'arch'], [0.14, -0.3, 0.12, 0.12, 'round']], door: [-0.09, 0.2, 0.34], steeple: -1.4 },
  { front: [[-0.46, 0], [-0.46, -0.52], [-0.23, -0.84], [0, -0.52], [0.23, -0.84], [0.46, -0.52], [0.46, 0]], verge: [[[-0.54, -0.44], [-0.23, -0.87], [0, -0.56], [0.23, -0.87], [0.54, -0.44]]], windows: [[-0.23, -0.58, 0.14, 0.14, 'round'], [0.23, -0.58, 0.14, 0.14, 'round'], [-0.25, -0.26, 0.17, 0.18], [0.27, -0.26, 0.17, 0.18]], door: [0.01, 0.19, 0.34] },
  { front: [[-0.42, 0], [-0.42, -0.66], [0, -1.1], [0.42, -0.66], [0.42, 0]], windows: [[-0.25, -0.38, 0.17, 0.2], [0.25, -0.38, 0.17, 0.2], [0, -0.74, 0.17, 0.17, 'round']], door: [0, 0.2, 0.36], unfinished: true },
  { front: [[-0.4, 0], [-0.4, -0.72], [0, -1.12], [0.4, -0.72], [0.4, 0]], verge: [[[-0.5, -0.63], [0, -1.15], [0.5, -0.63]]], windows: [[-0.16, -0.68, 0.17, 0.2], [0.16, -0.68, 0.17, 0.2], [0.17, -0.2, 0.3, 0.22]], door: [-0.21, 0.19, 0.34], awning: true },
];

function windowPath(ctx: Ctx, w: number, h: number, kind: string) {
  ctx.beginPath();
  if (kind === 'round') ctx.arc(0, 0, w / 2, 0, TAU);
  else if (kind === 'arch') {
    ctx.moveTo(-w / 2, h / 2);
    ctx.lineTo(-w / 2, -h / 2 + w / 2);
    ctx.arc(0, -h / 2 + w / 2, w / 2, Math.PI, TAU);
    ctx.lineTo(w / 2, h / 2);
    ctx.closePath();
  } else ctx.roundRect(-w / 2, -h / 2, w, h, 0.012);
}

/** Icing on an outline that is in the current path. */
function pipeOutline(ctx: Ctx, width: number, paint: Paint) {
  const w = Math.max(width * paint.thick, 1.3 / paint.px);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = paint.shadow;
  ctx.lineWidth = w * 1.5;
  ctx.stroke();
  ctx.strokeStyle = paint.icing;
  ctx.lineWidth = w;
  ctx.stroke();
}

function drawHouse(ctx: Ctx, house: House, paint: Paint, rand: Rand) {
  const { candy, icing, baked, dough, glass, ink, thick } = paint;
  const [one, two, tileRoll, trim, sweetKind, smoke, wreath] = rolls(rand, 7);
  const c1 = pick(candy, one);
  const c2 = contrastingColor(c1, [pick(withoutColor(candy, c1), two), icing], 1.2);
  const roofs = house.plane ?? [];
  const chocolate = lerpColor(baked, ink, 0.35);

  if (house.chimney) {
    const [x, y] = house.chimney;
    slab(ctx, rect(x - 0.065, y - 0.24, 0.13, 0.34), paint, lerpColor(dough, baked, 0.3));
    for (const [i, dy] of [-0.16, -0.08, 0].entries()) line(ctx, withAlpha(icing, 0.7), 0.009, [[x - 0.06, y + dy], [x + 0.06, y + dy], [x + (i % 2 ? 0.02 : -0.02), y + dy], [x + (i % 2 ? 0.02 : -0.02), y + dy - 0.07]]);
    drip(ctx, [x - 0.085, y - 0.24], [x + 0.085, y - 0.24], 0.055, paint, rand);
    // Cotton-candy smoke
    const puff = lerpColor(icing, c1, 0.14);
    for (const [dx, dy, r] of [[0.005, -0.31, 0.034], [0.035, -0.355, 0.045], [0.015, -0.42, 0.055], [0.07, -0.45, 0.05], [0.03 + smoke * 0.05, -0.51, 0.05]]) disc(ctx, x + dx, y + dy, r, r * 0.86, puff);
  }

  slab(ctx, house.front, paint);
  if (paint.px > 110) {
    for (let i = 0; i < 12; i++) {
      const [a, b] = rolls(rand, 2);
      disc(ctx, (a - 0.5) * 0.66, -0.06 - b * 0.44, 0.0065, 0.005, withAlpha(baked, 0.55));
    }
  } else rolls(rand, 24);

  // Icing along the walls, one of four hands.
  const inset: Dot[] = house.front.map(([x, y]) => [x * 0.89, y === 0 ? -0.03 : y * 0.955 + 0.008]);
  if (trim < 0.3) beads(ctx, inset, 0.026, paint);
  else if (trim < 0.62) pipe(ctx, inset, 0.017, paint);
  else {
    const [ground, wall] = [inset[0], inset[1]];
    for (const s of [1, -1]) {
      const side = (x: number) => x * s;
      const waves: Dot[] = Array.from({ length: 17 }, (_, i) => [side(lerp(ground[0], wall[0], i / 16) + 0.018 + 0.014 * Math.sin((i / 16) * TAU * 3)), lerp(ground[1], wall[1], i / 16)]);
      pipe(ctx, waves, 0.014, paint);
    }
  }
  if (house.front.length > 12 && !house.verge && !house.plane) {
    // Stepped gable: icing and a sweet on every step.
    for (let i = 1; i < house.front.length - 2; i++) {
      const [[ax, ay], [bx, by]] = [house.front[i], house.front[i + 1]];
      if (ay !== by) continue;
      drip(ctx, [ax - 0.012, ay - 0.004], [bx + 0.012, by - 0.004], 0.045, paint, rand);
      placeSweet(ctx, (ax + bx) / 2, ay - 0.045, 0.036, 2, i % 4 === 1 ? c1 : c2, paint);
    }
  }

  // ── Door
  const [dx, dw, dh] = house.door;
  const doorColor = contrastingColor(dough, [c1, chocolate, icing], 1.35);
  ctx.save();
  ctx.translate(dx, 0);
  windowPath(ctx, dw, dh * 2, 'arch');
  ctx.restore();
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(dx - dw / 2, 0);
  ctx.lineTo(dx - dw / 2, -dh + dw / 2);
  ctx.arc(dx, -dh + dw / 2, dw / 2, Math.PI, TAU);
  ctx.lineTo(dx + dw / 2, 0);
  ctx.fillStyle = doorColor;
  ctx.fill();
  pipeOutline(ctx, 0.026, paint);
  ctx.restore();
  for (const x of [-0.25, 0.25]) line(ctx, lerpColor(doorColor, ink, 0.35), 0.009, [[dx + x * dw, -0.02], [dx + x * dw, -dh * 0.84]]);
  if (wreath < 0.45 && !house.unfinished) {
    ctx.strokeStyle = paint.leaf;
    ctx.lineWidth = 0.022;
    ctx.beginPath();
    ctx.arc(dx, -dh * 0.62, dw * 0.24, 0, TAU);
    ctx.stroke();
    disc(ctx, dx, -dh * 0.62 + dw * 0.24, 0.014, 0.011, contrastingColor(paint.leaf, [c2, icing], 1.3));
  } else {
    // A small heart cut out of the dough.
    const y = -dh * 0.66;
    ctx.fillStyle = icing;
    ctx.beginPath();
    ctx.moveTo(dx, y + 0.03);
    ctx.bezierCurveTo(dx - 0.06, y - 0.01, dx - 0.025, y - 0.05, dx, y - 0.018);
    ctx.bezierCurveTo(dx + 0.025, y - 0.05, dx + 0.06, y - 0.01, dx, y + 0.03);
    ctx.fill();
  }
  disc(ctx, dx + dw * 0.33, -dh * 0.36, 0.014, 0.014, contrastingColor(doorColor, [icing, c2], 1.5));

  // ── Windows of melted sugar
  for (const [i, [x, y, w, h, kind = 'square']] of house.windows.entries()) {
    ctx.save();
    ctx.translate(x, y);
    windowPath(ctx, w, h, kind);
    ctx.fillStyle = glass;
    ctx.fill();
    ctx.save();
    ctx.clip();
    disc(ctx, 0, h * 0.4, w * 0.5, h * 0.42, lerpColor(glass, paint.shine, 0.45));
    ctx.restore();
    line(ctx, icing, 0.012 * Math.max(0.8, thick), [[0, -h / 2], [0, h / 2]], 'butt');
    line(ctx, icing, 0.012 * Math.max(0.8, thick), [[-w / 2, 0], [w / 2, 0]], 'butt');
    windowPath(ctx, w, h, kind);
    pipeOutline(ctx, 0.022, paint);
    if (kind !== 'round') {
      drip(ctx, [-w * 0.62, h / 2 + 0.012], [w * 0.62, h / 2 + 0.012], 0.036, paint, rand);
      if (kind === 'square' && w < 0.22 && Math.abs(x) + w < 0.46) {
        for (const s of [-1, 1]) {
          ctx.fillStyle = i % 2 ? c2 : c1;
          ctx.beginPath();
          ctx.roundRect(s * (w / 2 + 0.036) - 0.021, -h / 2, 0.042, h, 0.01);
          ctx.fill();
        }
      }
    }
    ctx.restore();
  }

  if (house.awning) {
    const [x, y, w] = [0.17, -0.355, 0.39];
    const stripes = 7;
    for (let i = 0; i < stripes; i++) {
      const [a, b] = [i / stripes - 0.5, (i + 1) / stripes - 0.5];
      ctx.fillStyle = i % 2 ? icing : c1;
      ctx.beginPath();
      ctx.moveTo(x + a * w * 0.86, y - 0.07);
      ctx.lineTo(x + b * w * 0.86, y - 0.07);
      ctx.lineTo(x + b * w, y + 0.02);
      ctx.arc(x + ((a + b) / 2) * w, y + 0.02, (w / stripes) * 0.5, 0, Math.PI);
      ctx.closePath();
      ctx.fill();
    }
  }

  // ── Roofs
  for (const plane of roofs) {
    const [left, right] = [Math.min(...plane.map(([x]) => x)), Math.max(...plane.map(([x]) => x))];
    const [top, low] = [Math.min(...plane.map(([, y]) => y)), Math.max(...plane.map(([, y]) => y))];
    slab(ctx, plane, paint, baked);
    ctx.save();
    ctx.beginPath();
    trace(ctx, plane, true);
    ctx.clip();
    const r = 0.052;
    const rows = Math.ceil((low - top) / (r * 1.25)) + 1;
    for (let j = 0; j <= rows; j++) {
      const y = low - 0.012 - j * r * 1.25;
      for (let i = -1; left + i * r * 2 < right + r * 2; i++) {
        const x = left + (i + (j % 2) * 0.5) * r * 2;
        const mode = Math.floor(tileRoll * 3);
        const color = mode === 0 ? (j % 2 ? c1 : c2) : mode === 1 ? (wrap(i + (j >> 1), 2) ? c1 : c2) : wrap(i * 2 + j, 5) === 0 ? c2 : c1;
        disc(ctx, x, y - r * 0.4 + 0.009, r * 0.97, r * 1.06, paint.shadow);
        disc(ctx, x, y - r * 0.4, r * 0.95, r, icing);
        disc(ctx, x, y - r * 0.46, r * 0.79, r * 0.84, color);
        if (paint.px > 150) disc(ctx, x - r * 0.24, y - r * 0.66, r * 0.2, r * 0.14, withAlpha(paint.shine, 0.6));
      }
    }
    ctx.restore();
    const [first, last] = [plane[0], plane[plane.length - 1]];
    drip(ctx, [Math.min(first[0], last[0]) - 0.01, low], [Math.max(first[0], last[0]) + 0.01, low], 0.06, paint, rand);
    const crest = plane.filter(([, y]) => y === top);
    if (crest.length > 1) {
      drip(ctx, [Math.min(...crest.map(([x]) => x)) - 0.02, top], [Math.max(...crest.map(([x]) => x)) + 0.02, top], 0.055, paint, rand);
      const along: Dot[] = [[Math.min(...crest.map(([x]) => x)) + 0.03, top - 0.03], [Math.max(...crest.map(([x]) => x)), top - 0.03]];
      for (const [i, [x, y]] of walk(along, lerp(0.17, 0.085, paint.sweets)).entries()) placeSweet(ctx, x, y - 0.014, 0.033, 2, i % 2 ? c1 : c2, paint);
    } else {
      pipe(ctx, [[plane[0][0], plane[0][1]], plane[1], [plane[2][0], plane[2][1]]], 0.026, paint);
    }
  }
  for (const verge of house.verge ?? []) {
    line(ctx, paint.shadow, 0.105, verge.map(([x, y]) => [x, y + 0.03]));
    line(ctx, baked, 0.1, verge);
    line(ctx, lerpColor(dough, baked, 0.35), 0.078, verge);
    // Icing snow on the slopes, with drops on the lower side.
    const w = 0.036 + 0.024 * thick;
    line(ctx, icing, w, verge.map(([x, y]) => [x, y - 0.018]));
    for (const [x, y] of walk(verge, 0.062, 0.03)) {
      const [long] = rolls(rand, 1);
      line(ctx, icing, 0.022 * (0.6 + 0.5 * thick), [[x, y - 0.01], [x, y + 0.012 + long * 0.034 * thick]]);
    }
    if (paint.px > 130) line(ctx, paint.shine, 0.009, verge.map(([x, y]) => [x, y - 0.036]));
    const kind = Math.floor(sweetKind * SWEETS.length);
    for (const [i, [x, y]] of walk(verge, lerp(0.2, 0.1, paint.sweets), 0.045).entries()) {
      placeSweet(ctx, x, y - 0.034, 0.036, kind, i % 2 ? c1 : c2, paint);
    }
  }
  if (house.steeple !== undefined) {
    const y = house.steeple;
    candyStick(ctx, [[0, y + 0.02], [0, y - 0.09]], 0.022, c1, paint);
    ctx.fillStyle = c2;
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + (i / 10) * TAU;
      const d = i % 2 ? 0.026 : 0.058;
      ctx.lineTo(Math.cos(a) * d, y - 0.12 + Math.sin(a) * d);
    }
    ctx.fill();
  }
  if (house.unfinished) {
    // Bare rafters of sugar sticks and the first half of the icing.
    for (const s of [-1, 1]) candyStick(ctx, [[s * 0.52, -0.54], [s * -0.05, -1.17]], 0.036, c1, paint);
    drip(ctx, [-0.44, -0.67], [-0.27, -0.84], 0.045, paint, rand);
  }
}

// ── Gingerbread people: 1 tall, standing on y = 0 ───────────────────────────

type Job = 'wave' | 'carry' | 'build' | 'nibble' | 'walk' | 'pipe';
const JOBS: readonly Job[] = ['carry', 'nibble', 'wave', 'pipe', 'walk'];

const LIMBS: Record<Job, { arms: Dot[]; legs: Dot[] }> = {
  wave: { arms: [[-0.31, -0.3], [0.32, -0.74]], legs: [[-0.15, -0.06], [0.15, -0.06]] },
  carry: { arms: [[-0.24, -0.88], [0.24, -0.88]], legs: [[-0.19, -0.07], [0.14, -0.06]] },
  build: { arms: [[0.3, -0.56], [0.33, -0.72]], legs: [[-0.12, -0.06], [0.14, -0.15]] },
  nibble: { arms: [[-0.29, -0.34], [0.23, -0.56]], legs: [[-0.14, -0.06], [0.15, -0.06]] },
  walk: { arms: [[-0.3, -0.42], [0.32, -0.4]], legs: [[-0.23, -0.09], [0.2, -0.06]] },
  pipe: { arms: [[-0.05, -0.36], [0.31, -0.42]], legs: [[-0.15, -0.06], [0.14, -0.06]] },
};

function drawPerson(ctx: Ctx, job: Job, paint: Paint, rand: Rand) {
  const { baked, dough, icing, candy, ink } = paint;
  const [one, two, wear, prop] = rolls(rand, 4);
  const cloth = pick(candy, one);
  const other = contrastingColor(cloth, [pick(withoutColor(candy, cloth), two), icing], 1.3);
  const body = lerpColor(dough, paint.crumb, 0.35);
  const { arms, legs } = LIMBS[job];
  const joints: Dot[][] = [...arms.map((hand): Dot[] => [[0, -0.5], hand]), ...legs.map((foot): Dot[] => [[foot[0] * 0.3, -0.3], foot])];
  for (const [grow, color] of [[0.035, baked], [0, body]] as const) {
    for (const joint of joints) line(ctx, color, 0.17 + grow, joint);
    line(ctx, color, 0.25 + grow, [[0, -0.47], [0, -0.32]]);
    disc(ctx, 0, -0.75, 0.185 + grow / 2, 0.175 + grow / 2, color);
  }
  const fine = paint.px > 34;
  // Icing cuffs
  for (const [[ax, ay], [bx, by]] of joints as [Dot, Dot][]) {
    const length = Math.hypot(bx - ax, by - ay) || 1;
    const [tx, ty] = [(bx - ax) / length, (by - ay) / length];
    const [x, y] = [bx - tx * 0.015, by - ty * 0.015];
    const zig: Dot[] = [-0.075, -0.037, 0, 0.037, 0.075].map((s, i) => [x - ty * s + (i % 2 ? tx * 0.03 : 0), y + tx * s + (i % 2 ? ty * 0.03 : 0)]);
    line(ctx, icing, 0.024, zig);
  }
  // Clothes of coloured icing: an apron, a jumper or a scarf.
  if (wear < 0.4) {
    ctx.fillStyle = cloth;
    ctx.beginPath();
    ctx.moveTo(-0.085, -0.52);
    ctx.lineTo(0.085, -0.52);
    ctx.quadraticCurveTo(0.17, -0.34, 0.16, -0.24);
    ctx.quadraticCurveTo(0, -0.17, -0.16, -0.24);
    ctx.quadraticCurveTo(-0.17, -0.34, -0.085, -0.52);
    ctx.fill();
    if (fine) line(ctx, other, 0.02, [[-0.12, -0.27], [-0.04, -0.245], [0.04, -0.245], [0.12, -0.27]]);
  } else if (wear < 0.72) {
    line(ctx, cloth, 0.215, [[0, -0.48], [0, -0.31]]);
    for (const y of [-0.45, -0.37]) line(ctx, other, 0.022, [[-0.09, y], [-0.03, y + 0.025], [0.03, y], [0.09, y + 0.025]]);
  } else {
    for (const y of [-0.44, -0.34]) disc(ctx, 0, y, 0.026, 0.026, other);
  }
  line(ctx, cloth, 0.06, [[-0.1, -0.585], [0, -0.565], [0.1, -0.585]]);
  line(ctx, cloth, 0.05, [[0.06, -0.57], [0.1, -0.44]]);
  // Face
  for (const s of [-1, 1]) disc(ctx, s * 0.062, -0.775, 0.021, 0.024, ink);
  ctx.strokeStyle = icing;
  ctx.lineWidth = 0.022;
  ctx.beginPath();
  ctx.arc(0, -0.745, 0.075, 0.35, Math.PI - 0.35);
  ctx.stroke();
  for (const s of [-1, 1]) disc(ctx, s * 0.115, -0.72, 0.022, 0.016, other);
  if (two < 0.5) {
    ctx.fillStyle = other;
    ctx.beginPath();
    ctx.moveTo(-0.17, -0.84);
    ctx.quadraticCurveTo(-0.08, -1.05, 0.13, -1.06);
    ctx.quadraticCurveTo(0.09, -0.97, 0.17, -0.84);
    ctx.fill();
    line(ctx, icing, 0.055, [[-0.16, -0.85], [0, -0.875], [0.16, -0.85]]);
    disc(ctx, 0.14, -1.06, 0.045, 0.045, icing);
  } else if (fine) {
    line(ctx, icing, 0.02, [[-0.12, -0.87], [-0.07, -0.89], [-0.02, -0.87], [0.03, -0.895], [0.08, -0.87], [0.12, -0.88]]);
  }

  if (job === 'carry') {
    if (prop < 0.5) candyStick(ctx, [[-0.62, -0.97], [0.5, -0.97], [0.62, -1.02], [0.64, -1.14], [0.55, -1.2]], 0.1, contrastingColor(icing, [cloth, ink], 1.5), paint);
    else placeSweet(ctx, 0, -1.16, 0.25, 1, contrastingColor(icing, [other, cloth], 1.5), { ...paint, px: paint.px * 2 });
  } else if (job === 'nibble') {
    // Half a biscuit, with bites taken out.
    disc(ctx, 0.27, -0.63, 0.115, 0.115, baked);
    disc(ctx, 0.27, -0.63, 0.097, 0.097, cloth);
    for (const [x, y] of [[0.17, -0.7], [0.14, -0.62], [0.2, -0.75]]) disc(ctx, x, y, 0.045, 0.045, body);
  } else if (job === 'pipe' || job === 'build') {
    // Icing bag
    const [x, y] = job === 'build' ? [0.34, -0.72] : [0.33, -0.44];
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(job === 'build' ? -0.5 : 0.1);
    fillShape(ctx, cloth, [[-0.09, -0.2], [0.09, -0.2], [0.022, 0.11], [-0.022, 0.11]]);
    disc(ctx, 0, -0.21, 0.1, 0.04, other);
    fillShape(ctx, ink, [[-0.025, 0.1], [0.025, 0.1], [0.008, 0.17], [-0.008, 0.17]]);
    ctx.restore();
  }
}

// ── Garden of sweets, standing on y = 0 ─────────────────────────────────────

function drawFir(ctx: Ctx, color: string, paint: Paint, rand: Rand) {
  line(ctx, paint.baked, 0.09, [[0, 0], [0, -0.2]], 'butt');
  for (const [y, w, h] of [[-0.13, 0.34, 0.42], [-0.4, 0.27, 0.36], [-0.65, 0.19, 0.34]]) {
    fillShape(ctx, lerpColor(color, paint.ink, 0.25), [[-w, y + 0.02], [0, y - h], [w, y + 0.02]]);
    fillShape(ctx, color, [[-w * 0.94, y], [0, y - h], [w * 0.94, y]]);
    drip(ctx, [-w * 0.95, y], [w * 0.95, y], 0.075, paint, rand, color);
    drip(ctx, [-w * 0.62, y - h * 0.4], [w * 0.62, y - h * 0.4], 0.06, paint, rand);
  }
  for (const [x, y] of [[-0.16, -0.2], [0.12, -0.24], [0.02, -0.46], [-0.1, -0.5], [0.07, -0.75]]) {
    const [tone] = rolls(rand, 1);
    disc(ctx, x, y, 0.028, 0.028, pick(paint.candy, tone));
  }
}

function drawLollipop(ctx: Ctx, color: string, paint: Paint) {
  line(ctx, paint.icing, 0.05, [[0, 0], [0, -0.62]], 'butt');
  const r = 0.27;
  disc(ctx, 0.015, -0.74, r, r, lerpColor(color, paint.ink, 0.4));
  disc(ctx, 0, -0.76, r, r, color);
  ctx.strokeStyle = contrastingColor(color, [paint.icing, paint.ink], 1.4);
  ctx.lineWidth = 0.05;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let i = 0; i <= 44; i++) {
    const t = i / 44;
    const a = t * TAU * 2.6;
    ctx.lineTo(Math.cos(a) * r * 0.86 * t, -0.76 + Math.sin(a) * r * 0.86 * t);
  }
  ctx.stroke();
}

// scheme-mode: semantic — a brown from the warm colours for dough, the lightest colour for icing, all colours for sweets
export const gingerbreadHouseStreet: PatternGenerator = {
  name: 'gingerbread-house-street',
  displayName: 'Gingerbread House Street',
  description:
    'Streets of gingerbread houses with piped icing, sugar tiles, candy canes, lollipop trees and sugar snow, and gingerbread people who build, carry and nibble. Christmas, winter, biscuit town, sweets.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const houseSize = getParam(options, paramDefs, 'houseSize');
    const icingWidth = getParam(options, paramDefs, 'icing');
    const sweets = getParam(options, paramDefs, 'sweets');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    // ── Colours
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = visible.length > 0 ? visible : fgColors;
    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const colors = withoutColor(pool, ink);
    const blue = nearestHue(colors, 205);
    const spice = lerpColor(nearestHue(colors, 12), nearestHue(colors, 42), 0.5);
    let dough = lerpColor(spice, ink, night ? 0.36 : 0.32);
    if (contrastRatio(dough, pale) < 2.6) dough = lerpColor(dough, ink, 0.4);
    const sky = night ? lerpColor(bg, blue, 0.2) : atLightness(blue, 74, 42);
    const clear = colors.filter((color) => contrastRatio(color, dough) >= 1.3 && contrastRatio(color, pale) >= 1.2);
    const unit = Math.min(width, height) / granularity;
    const leafy = nearestHue(colors, 135);
    const paint: Paint = {
      ink,
      dough,
      baked: lerpColor(dough, ink, 0.4),
      crumb: lerpColor(dough, spice, 0.5),
      icing: lerpColor(pale, dough, 0.05),
      shine: lerpColor(pale, '#ffffff', 0.7),
      shadow: withAlpha(lerpColor(dough, ink, 0.7), 0.5),
      candy: clear.length > 0 ? clear : [lerpColor(dough, pale, 0.45), lerpColor(dough, ink, 0.6)],
      glass: contrastingColor(dough, [nearestHue(colors, 46), lerpColor(pale, dough, 0.3)], 1.6),
      leaf: contrastingColor(dough, [leafy, lerpColor(leafy, pale, 0.4), pale], 1.2),
      thick: icingWidth,
      sweets,
      px: unit,
    };
    const snowShade = lerpColor(paint.icing, blue, night ? 0.3 : 0.24);

    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const street = STREET * lerp(1, houseSize, 0.85);
    const [liftRoll, deckRoll] = rolls(place(0), 2);
    const lift = (0.36 + (liftRoll - 0.5) * 0.2) * street;
    const deck = Math.floor(deckRoll * HOUSES.length);
    const flat = (color: string, back: number) => lerpColor(sky, color, back);

    const first = Math.floor((-halfY - lift) / street);
    const last = Math.ceil((halfY - lift + street) / street);

    // Sugar falling through the air.
    const cell = 0.11;
    const flake = night ? lerpColor(sky, pale, 0.75) : pale;
    ctx.fillStyle = flake;
    ctx.beginPath();
    for (let j = Math.floor(-halfY / cell) - 1; j * cell < halfY; j++) {
      for (let i = Math.floor(-halfX / cell) - 1; i * cell < halfX; i++) {
        const [there, dx, dy, size] = rolls(place(1, i, j), 4);
        if (there > 0.6) continue;
        const r = Math.max(0.0035 + size * 0.0065, 0.8 / unit);
        const [x, y] = [(i + dx) * cell, (j + dy) * cell];
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, TAU);
      }
    }
    ctx.fill();

    for (let row = first; row <= last; row++) {
      const base = lift + row * street;
      const own = place(2, row);
      const [shift, wave] = rolls(own, 2);
      const ground = (x: number) => base + 0.012 * Math.sin(x * 4.1 + wave * TAU) + 0.006 * Math.sin(x * 9.7 + wave * 20);

      // Far trees and roofs as soft tints.
      const far = 0.21;
      for (let i = Math.floor(-halfX / far) - 2; i * far < halfX + far; i++) {
        const [dx, tall, kind] = rolls(place(3, row, i), 3);
        const [x, h] = [(i + dx) * far, 0.15 + tall * 0.16];
        const tint = flat(night ? pale : lerpColor(blue, dough, 0.2), night ? 0.16 : 0.26);
        if (kind < 0.62) for (const [y, w, t] of [[0, 0.36, 0.55], [0.32, 0.29, 0.5], [0.6, 0.2, 0.42]]) fillShape(ctx, tint, [[x - w * h, base - y * h], [x, base - (y + t) * h], [x + w * h, base - y * h]]);
        else fillShape(ctx, tint, [[x - 0.09, base], [x - 0.09, base - h * 0.55], [x, base - h * 1.05], [x + 0.09, base - h * 0.55], [x + 0.09, base]]);
      }

      // ── Houses, dealt from a shuffled order so neighbours differ
      const pitch = 0.475 * houseSize;
      const lots: { i: number; x: number; s: number; kind: number }[] = [];
      for (let i = Math.floor(-halfX / pitch - shift) - 2; i <= Math.ceil(halfX / pitch - shift) + 1; i++) {
        const [dx, size] = rolls(place(4, row, i), 2);
        const kind = wrap(deck + i * 5 + row * 7, HOUSES.length);
        lots.push({ i, kind, x: (i + shift + (dx - 0.5) * 0.16) * pitch, s: houseSize * (0.385 + size * 0.05) });
      }
      const near = (x: number, margin: number) => Math.abs(x) < halfX + margin;

      // Trees and canes stand between the houses, behind the people.
      for (const { i, x, s } of lots) {
        const [kind, tone, dx, size, bush] = rolls(place(5, row, i), 5);
        const px = x + pitch / 2 + (dx - 0.5) * 0.04;
        if (!near(px, 0.2)) continue;
        const stream = place(6, row, i);
        ctx.save();
        ctx.translate(px, ground(px) + 0.012);
        const scale = s * (0.62 + size * 0.24);
        ctx.scale(scale, scale);
        const view = { ...paint, px: unit * scale };
        const color = pick(paint.candy, tone);
        if (kind < 0.42) drawFir(ctx, contrastingColor(sky, [leafy, lerpColor(leafy, ink, 0.35), dough], 1.35), view, stream);
        else if (kind < 0.42 + 0.38 * sweets) drawLollipop(ctx, contrastingColor(sky, [color, dough], 1.4), view);
        else candyStick(ctx, canePath(0.78, 0.13).map(([cx, cy]): Dot => [(bush < 0.5 ? cx : -cx), cy]), 0.075, contrastingColor(paint.icing, [color, ink], 1.6), view);
        ctx.restore();
      }
      for (const { i, x, s, kind } of lots) {
        if (!near(x, 0.35)) continue;
        ctx.save();
        ctx.translate(x, ground(x) + 0.014);
        ctx.scale(s, s);
        drawHouse(ctx, HOUSES[kind], { ...paint, px: unit * s }, place(7, row, i));
        ctx.restore();
        if (HOUSES[kind].unfinished) {
          // Ladder and builder
          ctx.save();
          ctx.translate(x, ground(x) + 0.02);
          ctx.scale(s, s);
          const rail = contrastingColor(dough, [lerpColor(paint.icing, dough, 0.2), ink], 1.6);
          for (const dx of [0, 0.13]) line(ctx, rail, 0.026, [[0.52 + dx, 0], [0.34 + dx, -0.86]]);
          for (let k = 1; k < 8; k++) line(ctx, rail, 0.02, [[0.52 - k * 0.0215, -k * 0.105], [0.65 - k * 0.0215, -k * 0.105]]);
          ctx.translate(0.5, -0.42);
          ctx.scale(-0.44, 0.44);
          drawPerson(ctx, 'build', { ...paint, px: unit * s * 0.44 }, place(8, row, i));
          ctx.restore();
        }
      }

      // ── Street of icing that runs over its edge
      const kerb = base + 0.004;
      const edge = kerb + 0.105 * lerp(1, houseSize, 0.6);
      ctx.fillStyle = paint.icing;
      const slices: Dot[] = [];
      const step = 0.05;
      for (let k = Math.floor(-halfX / step) - 1; k <= Math.ceil(halfX / step) + 1; k++) slices.push([k * step, ground(k * step)]);
      const drops: Dot[] = [];
      const wide = 0.088;
      for (let k = Math.ceil(halfX / wide) + 1; k >= Math.floor(-halfX / wide) - 2; k--) {
        const long = 0.012 + place(9, row, k)() ** 2 * 0.06 * (0.5 + 0.5 * icingWidth);
        for (let a = 0; a <= 12; a++) {
          const t = a / 12;
          drops.push([(k + 1 - t) * wide, edge + long * Math.sin(t * Math.PI) ** 0.55]);
        }
      }
      ctx.save();
      ctx.translate(0.004, 0.014);
      fillShape(ctx, withAlpha(lerpColor(sky, ink, 0.6), 0.3), [...slices, ...drops]);
      ctx.restore();
      fillShape(ctx, snowShade, [...slices, ...drops]);
      fillShape(ctx, paint.icing, [...slices, ...drops.map(([x, y]): Dot => [x - 0.004, y - 0.013])]);
      // Drifts against the walls
      for (const { i, x } of lots) {
        const [dx, w] = rolls(place(10, row, i), 2);
        const at = x + (dx - 0.5) * pitch;
        disc(ctx, at, ground(at) + 0.012, 0.07 + w * 0.08, 0.016 + w * 0.01, paint.icing);
      }
      for (let k = Math.floor(-halfX / 0.068) - 1; k * 0.068 < halfX + 0.07; k++) {
        const [there, dx, dy, tone, kind, size] = rolls(place(11, row, k), 6);
        if (there > 0.25 + sweets * 0.6) continue;
        const x = (k + dx) * 0.068;
        const r = 0.0085 + size * 0.0075;
        placeSweet(ctx, x, kerb + 0.052 + dy * 0.044, r, Math.floor(kind * 4), contrastingColor(paint.icing, [pick(paint.candy, tone), dough], 1.3), paint);
      }

      // ── Gingerbread people
      for (const { i, x } of lots) {
        const [there, dx, job, flip, size] = rolls(place(12, row, i), 5);
        if (there > 0.72) continue;
        const at = x + (0.3 + dx * 0.4) * pitch;
        if (!near(at, 0.12)) continue;
        const s = houseSize * (0.155 + size * 0.03);
        ctx.save();
        ctx.translate(at, kerb + 0.05);
        disc(ctx, 0, 0, s * 0.3, s * 0.05, snowShade);
        ctx.scale(flip < 0.5 ? s : -s, s);
        drawPerson(ctx, JOBS[wrap(i + row * 2 + Math.floor(job * 2), JOBS.length)], { ...paint, px: unit * s }, place(13, row, i));
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
