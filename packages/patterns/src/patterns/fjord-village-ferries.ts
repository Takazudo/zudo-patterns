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
  forkPlaces,
  forkRand,
  hasWarmth,
  nearestHue,
  traceClosedPath,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fjordWidth', label: 'Fjord Width', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'steepness', label: 'Steepness', min: 0.4, max: 1.3, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'villages', label: 'Villages', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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

interface Paint extends Tones {
  sea: string;
  red: string;
  yellow: string;
  white: string;
  wood: string;
  turf: string;
  tree: string;
  roof: string;
  foam: string;
  shade: string;
}

/** A shape in the plane, pulled up by `h`: first the walls, then the top. */
function pulled(ctx: Ctx, points: readonly Dot[], h: number, wall: string, top: string, lift = 0) {
  const steps = Math.max(1, Math.ceil(h / 2));
  for (let i = 0; i <= steps; i++) poly(ctx, i === steps ? top : wall, points.map(([x, y]): Dot => [x, y - lift - (h * i) / steps]));
}

// ── Boats, seen from above. `s` is the length in pixels, `a` the course. ─────

type Boat = (ctx: Ctx, paint: Paint, s: number, a: number, color: string) => void;

/** Points of a hull that is 1 long, turned to the course. The ground plane is a little flattened. */
function hull(a: number, s: number, points: readonly Dot[]): Dot[] {
  const [cos, sin] = [Math.cos(a), Math.sin(a)];
  return points.map(([x, y]) => [(x * cos - y * sin) * s, (x * sin + y * cos) * s * 0.8]);
}
const POINTED: readonly Dot[] = [[-0.5, -0.1], [-0.42, -0.15], [0.2, -0.16], [0.38, -0.1], [0.5, 0], [0.38, 0.1], [0.2, 0.16], [-0.42, 0.15], [-0.5, 0.1]];
const BOTH_ENDS: readonly Dot[] = [[-0.5, 0], [-0.4, -0.11], [-0.24, -0.16], [0.24, -0.16], [0.4, -0.11], [0.5, 0], [0.4, 0.11], [0.24, 0.16], [-0.24, 0.16], [-0.4, 0.11]];
const box = (x0: number, x1: number, half: number): Dot[] => [[x0, -half], [x1, -half], [x1, half], [x0, half]];

/** Windows along the side of a cabin that faces the viewer. */
function windows(ctx: Ctx, color: string, a: number, s: number, x0: number, x1: number, half: number, lift: number, count: number) {
  const side = Math.cos(a) >= 0 ? half : -half;
  for (let i = 0; i < count; i++) {
    const at = (t: number) => hull(a, s, [[mix(x0, x1, t), side]])[0];
    const [p, q] = [at((i + 0.25) / count), at((i + 0.75) / count)];
    line(ctx, color, Math.max(1, s * 0.022), [[p[0], p[1] - lift], [q[0], q[1] - lift]], 'butt');
  }
}

const carFerry: Boat = (ctx, { white, ink, sea, red, yellow }, s, a, color) => {
  pulled(ctx, hull(a, s, BOTH_ENDS), s * 0.07, color, lerpColor(white, ink, 0.22));
  for (const [i, x] of [-0.36, -0.27, 0.27, 0.36].entries()) {
    const car = [red, yellow, white, color][i];
    pulled(ctx, hull(a, s, [[x - 0.035, -0.035], [x + 0.035, -0.035], [x + 0.035, 0.035], [x - 0.035, 0.035]]), s * 0.025, lerpColor(car, ink, 0.3), car, s * 0.07);
  }
  pulled(ctx, hull(a, s, box(-0.21, 0.21, 0.13)), s * 0.09, lerpColor(white, ink, 0.12), white, s * 0.07);
  windows(ctx, sea, a, s, -0.2, 0.2, 0.13, s * 0.11, 6);
  pulled(ctx, hull(a, s, box(-0.09, 0.09, 0.1)), s * 0.06, lerpColor(white, ink, 0.16), white, s * 0.16);
  windows(ctx, ink, a, s, -0.08, 0.08, 0.1, s * 0.19, 3);
  pulled(ctx, hull(a, s, box(-0.04, 0.03, 0.035)), s * 0.09, lerpColor(color, ink, 0.2), color, s * 0.22);
};

const mailSteamer: Boat = (ctx, { white, ink, sea, red, wood }, s, a, color) => {
  pulled(ctx, hull(a, s, POINTED), s * 0.085, lerpColor(ink, color, 0.3), lerpColor(wood, white, 0.55));
  pulled(ctx, hull(a, s, box(-0.36, 0.2, 0.1)), s * 0.07, lerpColor(white, ink, 0.12), white, s * 0.085);
  windows(ctx, sea, a, s, -0.34, 0.18, 0.1, s * 0.12, 7);
  pulled(ctx, hull(a, s, box(0.04, 0.17, 0.08)), s * 0.055, lerpColor(wood, ink, 0.1), white, s * 0.155);
  for (const x of [-0.08, -0.22]) {
    pulled(ctx, hull(a, s, Array.from({ length: 8 }, (_, i): Dot => [x + Math.cos((i / 8) * TAU) * 0.036, Math.sin((i / 8) * TAU) * 0.036])), s * 0.13, red, ink, s * 0.155);
    const [px, py] = hull(a, s, [[x, 0]])[0];
    for (const [k, r] of [0.035, 0.05, 0.066].entries()) disc(ctx, withAlpha(white, 0.75 - k * 0.15), px - s * 0.07 * (k + 0.6), py - s * (0.31 + k * 0.05), s * r);
  }
};

const trawler: Boat = (ctx, { white, ink, sea, wood, yellow }, s, a, color) => {
  pulled(ctx, hull(a, s, POINTED.map(([x, y]): Dot => [x, y * 1.35])), s * 0.1, color, lerpColor(wood, white, 0.4));
  pulled(ctx, hull(a, s, box(0.0, 0.22, 0.11)), s * 0.13, lerpColor(white, ink, 0.1), white, s * 0.1);
  windows(ctx, sea, a, s, 0.01, 0.21, 0.11, s * 0.18, 3);
  const [mx, my] = hull(a, s, [[-0.18, 0]])[0];
  line(ctx, ink, Math.max(1, s * 0.022), [[mx, my - s * 0.1], [mx, my - s * 0.48]]);
  const [bx, by] = hull(a, s, [[-0.46, 0]])[0];
  line(ctx, ink, Math.max(0.8, s * 0.014), [[mx, my - s * 0.46], [bx, by - s * 0.24]]);
  for (const [x, y] of [[-0.34, 0.05], [-0.28, -0.05], [-0.38, -0.03]]) {
    const [px, py] = hull(a, s, [[x, y]])[0];
    disc(ctx, yellow, px, py - s * 0.12, s * 0.035, s * 0.028);
  }
};

const sailBoat: Boat = (ctx, { white, ink, wood }, s, a, color) => {
  pulled(ctx, hull(a, s, POINTED), s * 0.06, white, wood);
  const lean = Math.cos(a) >= 0 ? 1 : -1;
  const base = -s * 0.06;
  line(ctx, ink, Math.max(1, s * 0.02), [[0, base], [0, -s * 0.98]]);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(-lean * s * 0.02, -s * 0.94);
  ctx.quadraticCurveTo(-lean * s * 0.3, -s * 0.46, -lean * s * 0.4, -s * 0.16);
  ctx.lineTo(-lean * s * 0.02, -s * 0.16);
  ctx.fill();
  ctx.fillStyle = white;
  ctx.beginPath();
  ctx.moveTo(lean * s * 0.03, -s * 0.84);
  ctx.quadraticCurveTo(lean * s * 0.3, -s * 0.44, lean * s * 0.38, -s * 0.16);
  ctx.lineTo(lean * s * 0.03, -s * 0.2);
  ctx.fill();
};

const rowBoat: Boat = (ctx, { wood, white, ink }, s, a, color) => {
  pulled(ctx, hull(a, s, BOTH_ENDS.map(([x, y]): Dot => [x * 0.8, y * 1.2])), s * 0.07, wood, lerpColor(wood, ink, 0.4));
  for (const side of [-1, 1]) {
    const [p, q] = hull(a, s, [[-0.02, side * 0.12], [-0.12, side * 0.5]]);
    line(ctx, white, Math.max(1, s * 0.03), [[p[0], p[1] - s * 0.1], q]);
  }
  disc(ctx, color, 0, -s * 0.15, s * 0.1, s * 0.12);
  disc(ctx, white, 0, -s * 0.3, s * 0.07);
};

const kayaks: Boat = (ctx, { white, ink, yellow }, s, a, color) => {
  for (const [k, [dx, dy]] of ([[0, 0], [-0.42, 0.3]] as const).entries()) place(ctx, dx * s, dy * s, 1, () => {
    const tone = k ? yellow : color;
    pulled(ctx, hull(a, s, [[-0.4, 0], [-0.1, -0.07], [0.1, -0.07], [0.4, 0], [0.1, 0.07], [-0.1, 0.07]]), s * 0.03, lerpColor(tone, ink, 0.3), tone);
    line(ctx, white, Math.max(1, s * 0.03), [[-s * 0.16, -s * 0.2], [s * 0.16, -s * 0.05]]);
    disc(ctx, ink, 0, -s * 0.1, s * 0.055, s * 0.07);
    disc(ctx, white, 0, -s * 0.2, s * 0.05);
  });
};

const ROUTE_BOATS: readonly Boat[] = [carFerry, mailSteamer];
const FREE_BOATS: readonly Boat[] = [sailBoat, trawler, rowBoat, kayaks];

/** A whale that surfaces wherever it likes. About 1 long. */
function whale(ctx: Ctx, paint: Paint, s: number, mirror: number) {
  const { sea, ink, foam, pale } = paint;
  const skin = lerpColor(contrastingColor(sea, [lerpColor(ink, sea, 0.25), lerpColor(pale, sea, 0.3)], 1.5), ink, 0.06);
  place(ctx, 0, 0, s, () => {
    ctx.fillStyle = skin;
    ctx.beginPath();
    ctx.moveTo(-0.36, 0.03);
    ctx.bezierCurveTo(-0.24, -0.16, 0.0, -0.3, 0.24, -0.27);
    ctx.bezierCurveTo(0.44, -0.25, 0.55, -0.12, 0.55, 0.03);
    ctx.fill();
    ctx.fillStyle = lerpColor(skin, pale, 0.72);
    ctx.beginPath();
    ctx.moveTo(0.18, 0.03);
    ctx.quadraticCurveTo(0.34, -0.08, 0.545, -0.05);
    ctx.lineTo(0.55, 0.03);
    ctx.fill();
    for (const x of [0.28, 0.36, 0.44]) line(ctx, skin, 0.012, [[x, 0.02], [x + 0.03, -0.045]]);
    hoop(ctx, pale, 0.014, 0.36, -0.115, 0.024, 0.02, 0.1 * Math.PI, 0.9 * Math.PI);
    poly(ctx, skin, [[-0.08, -0.17], [-0.12, -0.28], [0.02, -0.24]]);
    // Fluke
    line(ctx, skin, 0.07, [[-0.6, 0.02], [-0.62, -0.16]], 'butt');
    shape(ctx, skin, [[-0.62, -0.12], [-0.72, -0.28], [-0.86, -0.36], [-0.74, -0.38], [-0.62, -0.28], [-0.5, -0.38], [-0.38, -0.36], [-0.52, -0.28]]);
    // Spout
    for (const [dx, h] of [[-0.12, 0.2], [0, 0.27], [0.12, 0.2]]) curve(ctx, foam, 0.035, [[0.26, -0.28], [0.26 + dx * 0.4, -0.3 - h * 0.7], [0.26 + dx, -0.3 - h * 0.82], [0.26 + dx * 1.35, -0.3 - h * 0.6]]);
    for (const [x, w] of [[0.1, 0.5], [-0.6, 0.13]]) {
      hoop(ctx, foam, 0.022, x, 0.03, w, w * 0.16, 0.03 * Math.PI, 0.97 * Math.PI);
      hoop(ctx, withAlpha(foam, 0.5), 0.016, x, 0.06, w * 1.2, w * 0.2, 0.1 * Math.PI, 0.9 * Math.PI);
    }
  }, 0, mirror);
}

// ── Buildings: 1 wide, ground on y = 0 ──────────────────────────────────────

type House = (ctx: Ctx, paint: Paint, color: string) => void;

/** Gable towards the water, on posts, with a slip for the boat. */
const boatHouse: House = (ctx, { wood, ink, white, roof }, color) => {
  for (const x of [-0.36, -0.12, 0.12, 0.36]) line(ctx, wood, 0.07, [[x, -0.05], [x, 0.24]], 'butt');
  poly(ctx, color, [[-0.44, 0], [-0.44, -0.52], [0, -0.92], [0.44, -0.52], [0.44, 0]]);
  for (const x of [-0.3, -0.15, 0, 0.15, 0.3]) line(ctx, lerpColor(color, ink, 0.2), 0.018, [[x, -0.02], [x, -0.5]], 'butt');
  rect(ctx, lerpColor(ink, wood, 0.2), -0.2, -0.4, 0.4, 0.4);
  line(ctx, white, 0.045, [[-0.22, 0], [-0.22, -0.42], [0.22, -0.42], [0.22, 0]], 'butt');
  rect(ctx, white, -0.07, -0.7, 0.14, 0.14);
  rect(ctx, ink, -0.045, -0.675, 0.09, 0.09);
  line(ctx, roof, 0.11, [[-0.54, -0.46], [0, -0.96], [0.54, -0.46]]);
  line(ctx, white, 0.035, [[-0.5, -0.44], [0, -0.9], [0.5, -0.44]]);
};

/** Long side towards the water. */
const farmHouse: House = (ctx, { ink, white, roof, wood }, color) => {
  rect(ctx, color, -0.56, -0.44, 1.12, 0.46);
  for (const x of [-0.38, -0.12, 0.38]) {
    rect(ctx, white, x - 0.085, -0.34, 0.17, 0.19);
    rect(ctx, ink, x - 0.055, -0.31, 0.11, 0.13);
  }
  rect(ctx, wood, 0.06, -0.33, 0.16, 0.35);
  poly(ctx, roof, [[-0.66, -0.4], [-0.52, -0.84], [0.52, -0.84], [0.66, -0.4]]);
  line(ctx, lerpColor(roof, white, 0.3), 0.03, [[-0.6, -0.56], [0.6, -0.56]], 'butt');
  line(ctx, lerpColor(roof, white, 0.3), 0.03, [[-0.55, -0.7], [0.55, -0.7]], 'butt');
  rect(ctx, wood, 0.24, -1, 0.13, 0.22);
};

/** Grass on the roof and a goat that found out. */
const turfHut: House = (ctx, { wood, ink, turf, white, tree }) => {
  rect(ctx, wood, -0.44, -0.36, 0.88, 0.38);
  for (const y of [-0.28, -0.19, -0.1]) line(ctx, lerpColor(wood, ink, 0.4), 0.024, [[-0.44, y], [0.44, y]], 'butt');
  rect(ctx, ink, -0.1, -0.28, 0.2, 0.3);
  rect(ctx, white, 0.2, -0.28, 0.15, 0.13);
  poly(ctx, turf, [[-0.56, -0.3], [-0.4, -0.66], [0.4, -0.66], [0.56, -0.3]]);
  for (const x of [-0.4, -0.2, 0.02, 0.24, 0.42]) line(ctx, tree, 0.035, [[x, -0.36], [x + 0.03, -0.48]]);
  place(ctx, 0.05, -0.64, 0.42, () => goat(ctx, white, ink));
};

const lighthouse: House = (ctx, { white, red, ink, yellow }) => {
  shape(ctx, lerpColor(white, ink, 0.45), [[-0.5, 0.14], [-0.4, -0.06], [0, -0.12], [0.42, -0.05], [0.5, 0.14], [0, 0.22]]);
  poly(ctx, white, [[-0.24, 0], [-0.16, -1.2], [0.16, -1.2], [0.24, 0]]);
  for (const y of [-0.2, -0.62, -1.04]) poly(ctx, red, [[-0.227, y], [-0.205, y - 0.2], [0.205, y - 0.2], [0.227, y]]);
  rect(ctx, ink, -0.24, -1.26, 0.48, 0.08);
  rect(ctx, yellow, -0.13, -1.48, 0.26, 0.22);
  poly(ctx, red, [[-0.2, -1.46], [0, -1.7], [0.2, -1.46]]);
};

/** Racks where fish dry in the wind. */
const fishRack: House = (ctx, { wood, white, yellow }) => {
  for (const x of [-0.42, 0, 0.42]) for (const s of [-1, 1]) line(ctx, wood, 0.05, [[x, -0.66], [x + s * 0.12, 0]]);
  line(ctx, wood, 0.05, [[-0.52, -0.6], [0.52, -0.6]]);
  for (let i = 0; i < 9; i++) shape(ctx, i % 3 ? white : lerpColor(white, yellow, 0.5), [[-0.42 + i * 0.105, -0.6], [-0.46 + i * 0.105, -0.36], [-0.42 + i * 0.105, -0.22], [-0.38 + i * 0.105, -0.36]]);
};

function goat(ctx: Ctx, color: string, ink: string) {
  for (const x of [-0.24, -0.14, 0.12, 0.22]) line(ctx, lerpColor(color, ink, x === -0.14 || x === 0.12 ? 0.3 : 0), 0.08, [[x, -0.34], [x, -0.03]]);
  shape(ctx, color, [[-0.36, -0.44], [-0.28, -0.62], [0.1, -0.62], [0.28, -0.58], [0.28, -0.34], [0, -0.28], [-0.3, -0.3]]);
  shape(ctx, color, [[0.16, -0.56], [0.24, -0.86], [0.38, -0.92], [0.58, -0.78], [0.54, -0.7], [0.4, -0.7], [0.34, -0.5]]);
  curve(ctx, ink, 0.05, [[0.32, -0.9], [0.24, -1.06], [0.1, -1.08]]);
  poly(ctx, color, [[0.46, -0.72], [0.54, -0.72], [0.46, -0.54]]);
  disc(ctx, ink, 0.42, -0.81, 0.026);
  line(ctx, color, 0.06, [[-0.34, -0.52], [-0.44, -0.62]]);
}

const LEVELS = 9;
const AROUND: Dot[] = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];

// scheme-mode: semantic — sea, slopes and houses are mixed from the palette
export const fjordVillageFerries: PatternGenerator = {
  name: 'fjord-village-ferries',
  displayName: 'Fjord Village Ferries',
  description:
    'Deep fjords branch far inland between steep snowy mountains, seen from the air, with ferries and white wakes, red and yellow boat houses, waterfalls, goats, switchback roads, tunnels and a whale that ignores the timetable.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;
    const fjordWidth = getParam(options, paramDefs, 'fjordWidth');
    const steepness = getParam(options, paramDefs, 'steepness');
    const villages = getParam(options, paramDefs, 'villages');
    const granularity = getParam(options, paramDefs, 'granularity');
    const plan = forkRand(rand);
    const siteAt = forkPlaces(rand);
    const treeAt = forkPlaces(rand);
    const seaAt = forkPlaces(rand);
    const [first, second, warp] = [createNoise2D(forkRand(rand)), createNoise2D(forkRand(rand)), createNoise2D(forkRand(rand))];

    const short = Math.min(width, height);
    const unit = short / Math.min(granularity, short / 60);
    const [cx, cy] = [width / 2, height / 2];

    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue } = tones;
    const one = pool[0];
    const tint = (share: number) => lerpColor(bg, one, share);
    const sea = rich ? lerpColor(relight(hue(212), night ? 27 : 33, 62), ink, 0.06) : night ? tint(0.02) : lerpColor(one, ink, 0.12);
    const snow = rich ? lerpColor(pale, hue(215), 0.06) : night ? lerpColor(one, pale, 0.5) : pale;
    const paint: Paint = {
      ...tones,
      sea,
      red: rich ? relight(hue(6), night ? 56 : 46, 75) : night ? tint(0.9) : lerpColor(one, ink, 0.05),
      yellow: rich ? hue(44) : night ? pale : lerpColor(bg, one, 0.12),
      white: rich ? pale : night ? pale : lerpColor(bg, pale, 0.5),
      wood: rich ? relight(hue(24), night ? 34 : 32, 45) : night ? tint(0.4) : tint(0.78),
      turf: rich ? relight(hue(110), night ? 46 : 46, 45) : night ? tint(0.6) : tint(0.35),
      tree: rich ? lerpColor(relight(hue(140), night ? 22 : 24, 42), ink, 0.12) : night ? tint(0.12) : tint(0.86),
      roof: rich ? lerpColor(ink, hue(240), 0.18) : night ? tint(0.14) : lerpColor(one, ink, 0.35),
      foam: rich ? pale : night ? lerpColor(one, pale, 0.4) : pale,
      shade: withAlpha(ink, 0.3),
    };
    const { foam, tree } = paint;
    const green = (degrees: number, light: number, dark: number, s = 42) => relight(hue(degrees), night ? dark : light, s);
    const rock = rich ? lerpColor(lerpColor(pale, ink, night ? 0.5 : 0.42), hue(265), 0.24) : tint(night ? 0.5 : 0.5);
    /** Tops from the shore to the summit. */
    const tops = rich
      ? [lerpColor(relight(hue(42), night ? 62 : 74, 45), rock, 0.25), green(95, 58, 46, 45), green(125, 46, 38), green(140, 36, 31), lerpColor(green(130, 40, 34, 30), rock, 0.42), rock, lerpColor(rock, pale, 0.3), lerpColor(snow, rock, 0.24), snow]
      : [0.34, 0.24, 0.3, 0.36, 0.42, 0.48, 0.62, 0.84, 1].map((share, i) => (night ? (i === 8 ? snow : tint(share)) : i === 8 ? pale : lerpColor(bg, one, [0.3, 0.34, 0.42, 0.5, 0.44, 0.36, 0.26, 0.1, 0][i])));
    const cliff = rich ? lerpColor(ink, hue(250), 0.35) : lerpColor(one, ink, night ? 0.75 : 0.1);
    const walls = tops.map((color, i) => (rich ? lerpColor(color, cliff, i > 6 ? 0.34 : 0.46) : night ? lerpColor(color, bg, 0.52) : lerpColor(color, one, i > 6 ? 0.34 : 0.55)));

    // ── The land: distance from two sets of winding lines, along which the water runs
    const share = clamp(unit * 0.0095, 3.6, 6) / unit;
    const margin = 1.1;
    const coarse = Math.max(1, Math.round(0.02 / share));
    // The middle of the picture falls on a cell of the coarse grid, whatever the size of the canvas
    const [halfW, halfH] = [Math.ceil((width / 2 / unit + margin) / share / coarse) * coarse, Math.ceil((height / 2 / unit + margin) / share / coarse) * coarse];
    const cols = halfW * 2 + 1;
    const rows = halfH * 2 + 1;
    const [ox, oy] = [plan() * 40, plan() * 40];
    const reachOf = (noise: (x: number, y: number) => number, x: number, y: number) => {
      const e = 0.03;
      const n = noise(x, y);
      const [dx, dy] = [(noise(x + e, y) - n) / e, (noise(x, y + e) - n) / e];
      return Math.abs(n) / Math.sqrt(dx * dx + dy * dy + 0.35);
    };
    const thresholds = Array.from({ length: LEVELS }, (_, i) => (i === 0 ? 0 : (0.012 + i * 0.0205) * mix(1.25, 0.86, steepness)));
    /** Below 0 is water. On land it grows with the distance from the shore. */
    const landAt = (x: number, y: number) => {
      const [ux, uy] = [x + warp(x * 2.3 + 5, y * 2.3) * 0.05 + ox, y + warp(x * 2.3, y * 2.3 + 9) * 0.05 + oy];
      const far = Math.min(reachOf(first, ux * 1.12, uy * 1.12) / 1.12, (reachOf(second, ux * 1.7 + 30, uy * 1.7) / 1.7) * 1.35 + 0.012);
      const wide = 0.062 * fjordWidth * (1 + 0.45 * warp(ux * 1.1, uy * 1.1 + 20));
      const rough = warp(ux * 7, uy * 7) * 0.007 + warp(ux * 15, uy * 15) * 0.003;
      const e = far - wide + rough;
      return e < 0.01 ? e : e * (0.92 + 0.42 * warp(ux * 2.6 + 11, uy * 2.6)) + warp(ux * 4.6, uy * 4.6 + 4) * Math.min(0.026, e * 0.3);
    };
    const land = new Float32Array(cols * rows);
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) land[j * cols + i] = landAt((i - halfW) * share, (j - halfH) * share);
    const look = (x: number, y: number) => {
      const [gx, gy] = [clamp(x / share + halfW, 0, cols - 1.001), clamp(y / share + halfH, 0, rows - 1.001)];
      const [i, j] = [Math.floor(gx), Math.floor(gy)];
      const [u, v] = [gx - i, gy - j];
      const k = j * cols + i;
      return mix(mix(land[k], land[k + 1], u), mix(land[k + cols], land[k + cols + 1], u), v);
    };
    const levelOf = (e: number) => {
      let level = -1;
      while (level + 1 < LEVELS && e > thresholds[level + 1]) level++;
      return level;
    };
    /** Height of one level in units: the land is a stack of plates, seen from the south. */
    const rise = 0.021 * mix(0.45, 1.25, (steepness - 0.4) / 0.9);
    const heightAt = (x: number, y: number) => Math.max(0, levelOf(look(x, y)) + 0.35) * rise;
    const px = (x: number) => cx + x * unit;
    const py = (y: number, h = 0) => cy + (y - h) * unit;
    /** Whether a spot shows, or a slope in front of it hides it. */
    const shows = (x: number, y: number, h = heightAt(x, y)) => {
      for (let t = share; t < LEVELS * rise + 0.02; t += share * 1.4) if (heightAt(x, y + t) > t + h + 0.004) return false;
      return true;
    };
    const inView = (x: number, y: number, r: number) => x > -r && x < width + r && y > -r && y < height + r;

    const [i0, i1] = [Math.max(0, Math.floor(-width / 2 / unit / share + halfW) - 2), Math.min(cols - 1, Math.ceil(width / 2 / unit / share + halfW) + 2)];
    const [j0, j1] = [Math.max(0, Math.floor(-height / 2 / unit / share + halfH) - 2), Math.min(rows - 1, Math.ceil((height / 2 / unit + LEVELS * rise) / share + halfH) + 2)];
    // Where an outline goes on: from the crossing on one side of a cell to the crossing on another side
    const onward = new Int32Array(cols * rows * 2);
    const crossing = new Float32Array(cols * rows * 2);
    /** Outlines of all land above a height, as closed rings. The rim of the grid counts as water. */
    const contour = (level: number) => {
      onward.fill(-1);
      const starts: number[] = [];
      const over = (i: number, j: number) => (i <= i0 || i >= i1 || j <= j0 || j >= j1 ? -1 : land[j * cols + i] - level);
      const [corner, side] = [[0, 0, 0, 0], [0, 0, 0, 0]];
      for (let j = j0; j < j1; j++) {
        corner[1] = over(i0, j);
        corner[2] = over(i0, j + 1);
        for (let i = i0; i < i1; i++) {
          corner[0] = corner[1];
          corner[3] = corner[2];
          corner[1] = over(i + 1, j);
          corner[2] = over(i + 1, j + 1);
          const count = (corner[0] > 0 ? 1 : 0) + (corner[1] > 0 ? 1 : 0) + (corner[2] > 0 ? 1 : 0) + (corner[3] > 0 ? 1 : 0);
          if (count === 0 || count === 4) continue;
          const k = j * cols + i;
          side[0] = k * 2;
          side[1] = (k + 1) * 2 + 1;
          side[2] = (k + cols) * 2;
          side[3] = k * 2 + 1;
          for (let c = 0; c < 4; c++) {
            const [a, b] = [corner[c], corner[(c + 1) % 4]];
            if (!(a > 0 && b <= 0)) continue;
            crossing[side[c]] = c < 2 ? a / (a - b) : b / (b - a);
            let next = (c + 1) % 4;
            while (!(corner[next] <= 0 && corner[(next + 1) % 4] > 0)) next = (next + 1) % 4;
            onward[side[c]] = side[next];
            const [d, e] = [corner[next], corner[(next + 1) % 4]];
            crossing[side[next]] = next < 2 ? d / (d - e) : e / (e - d);
            starts.push(side[c]);
          }
        }
      }
      const rings: number[][] = [];
      for (const start of starts) {
        if (onward[start] < 0) continue;
        const ring: number[] = [];
        for (let at = start; onward[at] >= 0; ) {
          const k = at >> 1;
          const [i, j] = [k % cols, Math.floor(k / cols)];
          ring.push(px((i + (at & 1 ? 0 : crossing[at]) - halfW) * share), py((j + (at & 1 ? crossing[at] : 0) - halfH) * share));
          const next = onward[at];
          onward[at] = -1;
          at = next;
        }
        rings.push(ring);
      }
      return rings;
    };
    const fillRings = (rings: number[][], color: string, lift: number) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      for (const ring of rings) {
        ctx.moveTo(ring[0], ring[1] - lift);
        for (let k = 2; k < ring.length; k += 2) ctx.lineTo(ring[k], ring[k + 1] - lift);
        ctx.closePath();
      }
      ctx.fill();
    };

    // ── Water, brighter near the shore
    const shallow = rich ? relight(hue(195), night ? 42 : 56, 50) : night ? tint(0.16) : lerpColor(one, bg, 0.24);
    ctx.fillStyle = sea;
    ctx.fillRect(0, 0, width, height);
    for (const [depth, mixIn] of [[-0.036, 0.22], [-0.018, 0.5], [-0.007, 0.85]]) fillRings(contour(depth * mix(1, fjordWidth, 0.5)), lerpColor(sea, shallow, mixIn), 0);

    // ── Landings on shores that face the viewer
    interface Site { i: number; j: number; x: number; y: number; rand: Rand; big: boolean }
    const pitch = 0.36;
    const sites = new Map<string, Site>();
    const [sc, sr] = [Math.ceil((width / 2 / unit + 0.75) / pitch), Math.ceil((height / 2 / unit + 0.75) / pitch)];
    const shoreNear = (x: number, y: number, span: number): number | undefined => {
      let best: number | undefined;
      for (let t = -span; t <= span; t += share * 0.7) if (look(x, y + t) > 0 && look(x, y + t + share) <= 0 && look(x, y + t + 0.03) < 0 && (best === undefined || Math.abs(t) < Math.abs(best - y))) best = y + t;
      return best;
    };
    for (let j = -sr; j <= sr; j++) for (let i = -sc; i <= sc; i++) {
      const own = siteAt(i, j);
      const there = own();
      const spots = rolls(own, 28);
      const rest = forkRand(own);
      for (let k = 0; k < 28; k += 2) {
        const x = (i - 0.5 + spots[k]) * pitch;
        const y = shoreNear(x, (j - 0.5 + spots[k + 1]) * pitch, 0.07);
        if (y === undefined || !shows(x, y + 0.02, 0) || look(x, y + 0.05) > -0.018) continue;
        sites.set(`${i},${j}`, { i, j, x, y, rand: rest, big: there < villages });
        break;
      }
    }

    // ── Ferry routes: the shortest way by water between two landings
    const route = (a: Site, b: Site): Dot[] | undefined => {
      const cell = (x: number, y: number): [number, number] => [Math.round((x / share + halfW) / coarse), Math.round((y / share + halfH) / coarse)];
      const [wide, high] = [Math.floor(cols / coarse), Math.floor(rows / coarse)];
      const [start, goal] = [cell(a.x, a.y + 0.03), cell(b.x, b.y + 0.03)];
      const edge = Math.ceil(0.3 / share / coarse);
      const [x0, x1] = [Math.max(0, Math.min(start[0], goal[0]) - edge), Math.min(wide - 1, Math.max(start[0], goal[0]) + edge)];
      const [y0, y1] = [Math.max(0, Math.min(start[1], goal[1]) - edge), Math.min(high - 1, Math.max(start[1], goal[1]) + edge)];
      const w = x1 - x0 + 1;
      const from = new Int32Array(w * (y1 - y0 + 1)).fill(-1);
      const key = (x: number, y: number) => (y - y0) * w + x - x0;
      const queue = [key(...start)];
      from[queue[0]] = queue[0];
      const target = key(...goal);
      for (let head = 0; head < queue.length && from[target] < 0; head++) {
        const k = queue[head];
        const [x, y] = [(k % w) + x0, Math.floor(k / w) + y0];
        for (const [dx, dy] of AROUND) {
          const [nx, ny] = [x + dx, y + dy];
          if (nx < x0 || nx > x1 || ny < y0 || ny > y1) continue;
          const n = key(nx, ny);
          if (from[n] >= 0 || (n !== target && land[ny * coarse * cols + nx * coarse] > -0.016)) continue;
          from[n] = k;
          queue.push(n);
        }
      }
      if (from[target] < 0) return undefined;
      const way: Dot[] = [];
      for (let k = target; ; k = from[k]) {
        way.push([(((k % w) + x0) * coarse - halfW) * share, ((Math.floor(k / w) + y0) * coarse - halfH) * share]);
        if (k === from[k]) break;
      }
      way.reverse();
      // Iron out the corners of the grid
      let smooth = way;
      for (let pass = 0; pass < 8; pass++) smooth = smooth.map((point, i) => (i === 0 || i === smooth.length - 1 ? point : [(smooth[i - 1][0] + point[0] * 2 + smooth[i + 1][0]) / 4, (smooth[i - 1][1] + point[1] * 2 + smooth[i + 1][1]) / 4]));
      return smooth;
    };
    const boats: { y: number; draw: () => void }[] = [];
    const taken: Dot[] = [];
    const clear = (x: number, y: number, r: number) => taken.every(([tx, ty]) => (tx - x) ** 2 + (ty - y) ** 2 > r * r);
    const boatSize = unit * 0.125;
    const colorAt = (roll: number) => contrastingColor(sea, [pick(tones.brights, roll), pick(tones.brights, (roll + 0.4) % 1), paint.red, pale], 1.7);
    const served = new Set<Site>();
    for (const a of sites.values()) {
      const own = forkRand(a.rand);
      const choices = [[1, 0], [0, 1], [1, 1], [-1, 1]].map(([dx, dy]) => sites.get(`${a.i + dx},${a.j + dy}`)).filter((b): b is Site => b !== undefined && Math.hypot(b.x - a.x, b.y - a.y) > 0.16);
      for (const b of choices.slice(0, 3)) {
        const [t, flip, kind, colorRoll] = rolls(own, 4);
        if (!a.big && !b.big) continue;
        const way = route(a, b);
        if (!way || way.length < 6 || way.length * coarse * share > 1.5) continue;
        served.add(a).add(b);
        const dash = unit * 0.013;
        ctx.setLineDash([dash, dash * 0.9]);
        curve(ctx, withAlpha(foam, 0.7), Math.max(1, unit * 0.0045), way.filter((_, k) => k % 3 === 0 || k === way.length - 1).map(([x, y]): Dot => [px(x), py(y)]), 'butt');
        ctx.setLineDash([]);
        // The ferry on this route, somewhere with room around it
        const order = [t, (t + 0.3) % 1, (t + 0.6) % 1].map((share2) => Math.floor(mix(0.18, 0.82, share2) * (way.length - 1)));
        const k = order.find((n) => look(...way[n]) < -0.03 && shows(way[n][0], way[n][1], 0) && clear(way[n][0], way[n][1], 0.15));
        if (k === undefined) continue;
        const back = flip < 0.5 ? 1 : -1;
        const spot = way[k];
        const ahead = way[clamp(k + back * 2, 0, way.length - 1)];
        const behind = way[clamp(k - back * 2, 0, way.length - 1)];
        taken.push(spot);
        const angle = Math.atan2(ahead[1] - behind[1], ahead[0] - behind[0]);
        const s = boatSize * (kind < 0.5 ? 1 : 1.12);
        const trail = Array.from({ length: 14 }, (_, n) => way[clamp(k - back * Math.round((n * 0.017) / (coarse * share)), 0, way.length - 1)]);
        boats.push({ y: spot[1], draw: () => {
          // Wake: two arms that open and fade
          for (let n = 1; n < trail.length; n++) {
            const [p, q] = [trail[n - 1], trail[n]];
            const long = Math.hypot(q[0] - p[0], q[1] - p[1]);
            if (long === 0) continue;
            const [nx, ny] = [-(q[1] - p[1]) / long, (q[0] - p[0]) / long];
            const w = (m: number) => s * (0.1 + m * 0.021);
            for (const side of [-1, 1]) line(ctx, withAlpha(foam, 0.95 - n * 0.06), Math.max(1, s * (0.05 - n * 0.002)), [[px(p[0]) + nx * side * w(n - 1), py(p[1]) + ny * side * w(n - 1) * 0.8], [px(q[0]) + nx * side * w(n), py(q[1]) + ny * side * w(n) * 0.8]]);
            line(ctx, withAlpha(foam, Math.max(0, 0.5 - n * 0.04)), s * 0.09, [[px(p[0]), py(p[1])], [px(q[0]), py(q[1])]]);
          }
          ctx.save();
          ctx.translate(px(spot[0]), py(spot[1]));
          poly(ctx, foam, hull(angle, s, BOTH_ENDS.map(([x, y]): Dot => [x * 1.07, y * 1.22])));
          ROUTE_BOATS[kind < 0.5 ? 0 : 1](ctx, paint, s, angle, colorAt(colorRoll));
          ctx.restore();
        } });
      }
    }

    // ── Whale, small boats and fish farms in the wide places
    const seaPitch = 0.17;
    const open: { x: number; y: number; deep: number; rand: Rand }[] = [];
    for (let j = Math.floor(-(height / 2 / unit + 0.1) / seaPitch); j <= (height / 2 / unit + 0.1) / seaPitch; j++) for (let i = Math.floor(-(width / 2 / unit + 0.1) / seaPitch); i <= (width / 2 / unit + 0.1) / seaPitch; i++) {
      const own = seaAt(i, j);
      const spots = rolls(own, 8);
      let best = { x: 0, y: 0, deep: 0 };
      for (let k = 0; k < 8; k += 2) {
        const [x, y] = [(i + spots[k]) * seaPitch, (j + spots[k + 1]) * seaPitch];
        const deep = -look(x, y);
        if (deep > best.deep && shows(x, y, 0)) best = { x, y, deep };
      }
      if (best.deep > 0.026) open.push({ ...best, rand: own });
    }
    const middle = (spot: { x: number; y: number }) => Math.hypot(spot.x, spot.y * 1.5);
    const whaleSpot = open.filter((spot) => spot.deep > 0.04 && middle(spot) < 0.75 && clear(spot.x, spot.y, 0.15)).sort((a, b) => middle(a) - middle(b))[0];
    for (const spot of open) {
      const [kind, course, colorRoll, there] = rolls(spot.rand, 4);
      const { x, y } = spot;
      const swims = spot === whaleSpot || (middle(spot) > 1.1 && kind > 0.9 && spot.deep > 0.045);
      if (!clear(x, y, swims ? 0.13 : 0.1) || (!swims && there > 0.75)) continue;
      taken.push([x, y]);
      boats.push({ y, draw: () => {
        ctx.save();
        ctx.translate(px(x), py(y));
        if (swims) whale(ctx, paint, unit * 0.135, course < 0.5 ? 1 : -1);
        else if (kind > 0.86) {
          // Rings of a fish farm
          for (const [dx, dy] of [[-0.6, -0.25], [0.6, -0.3], [-0.05, 0.4]]) {
            const r = unit * 0.021;
            disc(ctx, lerpColor(sea, shallow, 0.6), dx * r * 2, dy * r * 2, r, r * 0.8);
            hoop(ctx, foam, Math.max(1, r * 0.16), dx * r * 2, dy * r * 2, r, r * 0.8);
            for (const q of [0, 1.8, 3.9]) line(ctx, paint.yellow, Math.max(0.8, r * 0.13), [[dx * r * 2 + Math.cos(q) * r * 0.4, dy * r * 2 + Math.sin(q) * r * 0.35], [dx * r * 2 + Math.cos(q) * r * 0.4 + r * 0.25, dy * r * 2 + Math.sin(q) * r * 0.35 - r * 0.1]]);
          }
        } else {
          const boat = pick(FREE_BOATS, kind / 0.86);
          const s = boatSize * (boat === kayaks ? 0.5 : boat === rowBoat ? 0.5 : boat === sailBoat ? 0.62 : 0.66);
          const angle = (course - 0.5) * 1.6 + (colorRoll < 0.5 ? 0 : Math.PI);
          for (const side of [-1, 1]) {
            const [p, q] = hull(angle, s, [[-0.4, side * 0.12], [-1.15, side * 0.34]]);
            line(ctx, withAlpha(foam, 0.75), Math.max(1, s * 0.045), [p, q]);
          }
          boat(ctx, paint, s, angle, colorAt(colorRoll));
          if (boat === trawler) for (const [gx, gy] of [[-0.7, -0.55], [-0.95, -0.3], [-0.45, -0.75]]) curve(ctx, foam, Math.max(0.9, s * 0.03), [[(gx - 0.1) * s, (gy - 0.05) * s], [(gx - 0.04) * s, (gy - 0.09) * s], [gx * s, gy * s], [(gx + 0.04) * s, (gy - 0.09) * s], [(gx + 0.1) * s, (gy - 0.05) * s]]);
        }
        ctx.restore();
      } });
    }
    // Small waves
    if (unit > 150) for (const spot of open) {
      const [dx, dy] = rolls(spot.rand, 2);
      const [x, y] = [px(spot.x + (dx - 0.5) * 0.12), py(spot.y + (dy - 0.5) * 0.12)];
      const w = unit * 0.011;
      if (look(spot.x + (dx - 0.5) * 0.12, spot.y + (dy - 0.5) * 0.12) < -0.022) for (const k of [0, 1]) curve(ctx, withAlpha(foam, 0.4), Math.max(0.8, unit * 0.003), [[x - w + k * w * 2, y + k * w * 0.9], [x - w * 0.5 + k * w * 2, y - w * 0.4 + k * w * 0.9], [x + k * w * 2, y + k * w * 0.9], [x + w * 0.5 + k * w * 2, y - w * 0.4 + k * w * 0.9], [x + w + k * w * 2, y + k * w * 0.9]]);
    }
    boats.sort((a, b) => a.y - b.y);
    for (const { draw } of boats) draw();

    // ── Plates of land, from the shore to the snow
    for (let level = 0; level < LEVELS; level++) {
      const rings = contour(thresholds[level]);
      const from = level === 0 ? 0 : (level - 1 + 0.35) * rise * unit;
      const to = (level + 0.35) * rise * unit;
      if (level === 0) fillRings(rings, withAlpha(foam, 0.55), -Math.max(1.2, unit * 0.005));
      const steps = Math.max(1, Math.ceil((to - from) / 2.5));
      for (let i = 0; i < steps; i++) fillRings(rings, walls[level], mix(from, to, i / steps));
      fillRings(rings, lerpColor(tops[level], rich || night ? pale : bg, level > 6 ? 0.5 : 0.3), to);
      fillRings(rings, tops[level], to + Math.max(0.8, unit * 0.0035));
    }

    // ── Everything that stands on the land
    const things: { y: number; draw: () => void }[] = [];
    const stand = (x: number, y: number, h = heightAt(x, y)): Dot => [px(x), py(y, h)];
    const treePitch = Math.max(0.027, 7.5 / unit);
    const fir = Math.max(unit * 0.03, 7);
    for (let j = Math.floor(-(height / 2 / unit + 0.05) / treePitch); j <= (height / 2 / unit + 0.25) / treePitch; j++) for (let i = Math.floor(-(width / 2 / unit + 0.05) / treePitch); i <= (width / 2 / unit + 0.05) / treePitch; i++) {
      const [dx, dy, there, size] = rolls(treeAt(i, j), 4);
      const [x, y] = [(i + dx) * treePitch, (j + dy) * treePitch];
      const level = levelOf(look(x, y));
      if (level === LEVELS - 1 && there > 0.93 && look(x, y + 0.03) > thresholds[level] && shows(x, y)) {
        // Drifts on the snow field, and now and then somebody on skis
        const [sx, sy] = stand(x, y);
        const w = unit * 0.02;
        things.push({ y, draw: () => {
          if (there < 0.985) return curve(ctx, tops[level - 1], Math.max(1, w * 0.16), [[sx - w, sy], [sx - w * 0.4, sy - w * 0.3], [sx + w * 0.2, sy - w * 0.1], [sx + w, sy - w * 0.35]]);
          for (const o of [0, 0.22]) curve(ctx, tops[level - 1], Math.max(0.8, w * 0.1), [[-0.2, -2.6], [0.5, -2], [-0.5, -1.2], [0.4, -0.5], [0, 0]].map(([a, b]): Dot => [sx + (a + o) * w, sy + b * w]));
          line(ctx, ink, Math.max(1, w * 0.14), [[sx - w * 0.35, sy + w * 0.05], [sx + w * 0.55, sy + w * 0.3]]);
          line(ctx, paint.red, w * 0.34, [[sx + w * 0.1, sy - w * 0.1], [sx + w * 0.16, sy - w * 0.5]]);
          disc(ctx, paint.yellow, sx + w * 0.22, sy - w * 0.86, w * 0.2);
        } });
        continue;
      }
      if (there > [0, 0.12, 0.6, 0.72, 0.36, 0.05, 0, 0, 0][Math.max(0, level)] || level < 1 || !shows(x, y)) continue;
      const [tx, ty] = stand(x, y);
      if (!inView(tx, ty, fir)) continue;
      const h = fir * (0.75 + size * 0.5);
      const tone = size > 0.6 ? tree : lerpColor(tree, tops[level], 0.24);
      things.push({ y, draw: () => {
        poly(ctx, tone, [[tx - h * 0.26, ty], [tx, ty - h], [tx + h * 0.26, ty]]);
        if (h > 11) poly(ctx, lerpColor(tone, rich ? hue(80) : pale, 0.28), [[tx - h * 0.26, ty], [tx, ty - h], [tx - h * 0.05, ty]]);
      } });
    }

    const house = unit * 0.05;
    const goatAt = (x: number, y: number, flip: number) => {
      if (!shows(x, y)) return;
      const [gx, gy] = stand(x, y);
      things.push({ y: y + 0.004, draw: () => place(ctx, gx, gy, unit * 0.034, () => goat(ctx, contrastingColor(tops[Math.max(0, levelOf(look(x, y)))], [paint.white, paint.wood], 1.35), ink), 0, flip) });
    };
    /** Water that drops from plate to plate and shifts a little sideways on each. */
    const cascade = (x: number, shore: number, own: Rand) => {
      const shifts = rolls(forkRand(own), LEVELS);
      const drops: { x: number; top: number; foot: number; shown: boolean }[] = [];
      let level = -1;
      for (let y = shore + 0.002; y > shore - 0.24 && drops.length < 6; y -= 0.0025) {
        const at = x + (shifts[drops.length] - 0.5) * 0.022 * Math.min(1, drops.length);
        const next = levelOf(look(at, y));
        if (next < level) break;
        if (next === level) continue;
        drops.push({ x: at, top: py(y, (next + 0.35) * rise), foot: level < 0 ? py(shore, 0) : py(y, (level + 0.35) * rise), shown: shows(at, y - 0.002) });
        level = next;
      }
      if (drops.length < 3) return;
      const w = Math.max(2, unit * 0.014);
      things.push({ y: shore, draw: () => {
        for (let k = drops.length - 1; k >= 0; k--) {
          const { x: at, top, foot, shown } = drops[k];
          const above = drops[k + 1];
          if (above && shown && above.shown) curve(ctx, lerpColor(shallow, foam, 0.72), w * 0.9, [[px(above.x), above.foot], [px(above.x), mix(above.foot, top, 0.4)], [px(at), mix(above.foot, top, 0.6)], [px(at), top]]);
          if (!shown) continue;
          line(ctx, foam, w, [[px(at), top], [px(at), foot]], 'butt');
          if (unit > 200) for (const dx of [-0.2, 0.22]) line(ctx, lerpColor(shallow, foam, 0.4), Math.max(0.8, w * 0.12), [[px(at) + dx * w, top + w * 0.3], [px(at) + dx * w, foot]], 'butt');
          for (const [dx, r] of k ? [[0, 0.62]] : [[-0.8, 0.62], [0.85, 0.7], [0, 0.85]]) disc(ctx, foam, px(at) + dx * w, foot + (k ? 0 : w * 0.15), r * w, r * w * (k ? 0.45 : 0.7));
        }
      } });
    };
    for (const site of sites.values()) {
      const own = forkRand(site.rand);
      const [size, roadRoll, tunnelRoll, fallRoll, goatRoll, towerRoll] = rolls(own, 6);
      const homes = rolls(own, 24);
      const { x: sx, y: sy } = site;
      if (!site.big) {
        // Nobody lives here: a waterfall instead
        cascade(sx, sy, own);
        goatAt(sx + 0.05, sy - 0.05, goatRoll < 0.5 ? 1 : -1);
        continue;
      }
      // Road that climbs in switchbacks behind the houses
      const climb: Dot[] = [[sx, sy - 0.006]];
      let side = roadRoll < 0.5 ? 1 : -1;
      for (let y = sy - 0.026; y > sy - 0.22; y -= 0.025) {
        const wide = 0.05 + 0.016 * Math.sin(y * 60);
        const [x0, x1] = [sx - side * wide, sx + side * wide];
        if (levelOf(look(x1, y)) > 6 || levelOf(look(x1, y)) < 0 || levelOf(look(x0, y)) < 0) break;
        climb.push([x0, y + 0.004], [x1, y - 0.004]);
        side = -side;
      }
      if (climb.length > 3) {
        const pieces: Dot[][] = [[]];
        for (let i = 0; i + 1 < climb.length; i++) for (let k = 0; k < 6; k++) {
          const [x, y] = between(climb[i], climb[i + 1], k / 6);
          if (shows(x, y)) pieces[pieces.length - 1].push(stand(x, y));
          else if (pieces[pieces.length - 1].length > 0) pieces.push([]);
        }
        things.push({ y: -99, draw: () => {
          for (const [color, wide] of [[walls[2], 0.0115], [rich ? lerpColor(tops[0], pale, 0.45) : night ? pale : bg, 0.0075]] as const) for (const piece of pieces) if (piece.length > 4) line(ctx, color, Math.max(1.1, unit * wide), piece);
        } });
      }
      // Homes along the shore
      const count = 3 + Math.floor(size * 3.4 * mix(0.6, 1.1, villages));
      for (let k = 0; k < count; k++) {
        const [kindRoll, colorRoll, dy] = homes.slice(k * 3, k * 3 + 3);
        const offset = (k % 2 ? 1 : -1) * (0.043 + Math.floor(k / 2) * 0.054);
        const shore = shoreNear(sx + offset, sy, 0.06);
        if (shore === undefined || !shows(sx + offset, shore, 0)) continue;
        const row = kindRoll < 0.62;
        const colors = rich ? [paint.red, paint.yellow, paint.red, paint.white, relight(hue(28), night ? 58 : 52, 60)] : night ? [one, tint(0.7), pale] : [lerpColor(one, ink, 0.1), bg, lerpColor(bg, one, 0.6)];
        const color = pick(colors, colorRoll);
        const y = row ? shore - 0.001 : shore - 0.022 - dy * 0.012;
        const [hx, hy] = stand(sx + offset, y, row ? rise * 0.35 : heightAt(sx + offset, y));
        things.push({ y, draw: () => place(ctx, hx, hy, house * (row ? 1 : 1.04), () => (row ? boatHouse : kindRoll < 0.8 ? farmHouse : kindRoll < 0.9 ? fishRack : turfHut)(ctx, paint, color)) });
      }
      if (served.has(site)) {
        // Quay
        const [qx, qy] = [px(sx), py(sy)];
        things.push({ y: sy + 0.002, draw: () => {
          for (const dx of [-0.011, 0.011]) for (const dy of [0.012, 0.026]) line(ctx, lerpColor(paint.wood, ink, 0.3), Math.max(1, unit * 0.005), [[qx + dx * unit, qy + dy * unit], [qx + dx * unit, qy + (dy + 0.01) * unit]], 'butt');
          rect(ctx, rich ? lerpColor(paint.wood, pale, 0.42) : night ? tint(0.75) : tint(0.3), qx - unit * 0.014, qy - unit * 0.012, unit * 0.028, unit * 0.04, 1);
          line(ctx, ink, Math.max(1, unit * 0.004), [[qx + unit * 0.012, qy + unit * 0.024], [qx + unit * 0.012, qy - unit * 0.012]]);
          poly(ctx, paint.red, [[qx + unit * 0.012, qy - unit * 0.012], [qx + unit * 0.03, qy - unit * 0.006], [qx + unit * 0.012, qy]]);
        } });
      }
      if (towerRoll < 0.42) {
        const x = sx + (towerRoll < 0.2 ? 0.17 : -0.17);
        const shore = shoreNear(x, sy, 0.1);
        if (shore !== undefined && shows(x, shore, 0)) {
          const [tx, ty] = stand(x, shore, rise * 0.35);
          things.push({ y: shore, draw: () => place(ctx, tx, ty, house * 1.05, () => lighthouse(ctx, paint, paint.red)) });
        }
      }
      // A road tunnel goes in here
      if (tunnelRoll < 0.6) {
        const x = sx + (tunnelRoll < 0.3 ? 0.085 : -0.085);
        const shore = shoreNear(x, sy, 0.05);
        if (shore !== undefined && shows(x, shore - 0.03)) {
          const [tx, ty] = stand(x, shore - 0.03);
          things.push({ y: shore - 0.029, draw: () => place(ctx, tx, ty, unit * 0.034, () => {
            rect(ctx, rich ? lerpColor(rock, pale, 0.35) : night ? tint(0.8) : bg, -0.62, -0.86, 1.24, 0.92, [0.6, 0.6, 0, 0]);
            rect(ctx, ink, -0.4, -0.64, 0.8, 0.7, [0.4, 0.4, 0, 0]);
            rect(ctx, paint.red, -0.24, -0.34, 0.48, 0.34, 0.08);
            rect(ctx, paint.white, -0.17, -0.3, 0.34, 0.13, 0.03);
            for (const dx of [-0.17, 0.17]) rect(ctx, ink, dx - 0.05, -0.02, 0.1, 0.09);
          }) });
        }
      }
      for (const [k, dx] of [-0.1, 0.11, 0.02].entries()) if ((goatRoll + k * 0.37) % 1 < 0.62) {
        let y = sy - 0.03;
        while (levelOf(look(sx + dx, y)) < 4 && sy - y < 0.25) y -= 0.012;
        if (levelOf(look(sx + dx, y)) >= 4) goatAt(sx + dx, y, k % 2 ? 1 : -1);
      }
      if (fallRoll < 0.7) {
        const fx = sx + (fallRoll < 0.35 ? -0.15 : 0.15);
        const shore = shoreNear(fx, sy, 0.09);
        if (shore !== undefined && shows(fx, shore, 0)) cascade(fx, shore, own);
      }
    }
    things.sort((a, b) => a.y - b.y);
    for (const { draw } of things) draw();
  },
};
