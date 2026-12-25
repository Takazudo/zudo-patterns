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
  { type: 'slider', key: 'channelWidth', label: 'Channel Width', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'braiding', label: 'Braiding', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'life', label: 'River Life', min: 0.35, max: 1, step: 0.05, defaultValue: 0.8 },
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

/** Palm about 1 tall, foot on y = 0. */
function palm(ctx: Ctx, trunk: string, leaf: string, light: string, lean: number, nut?: string) {
  const top: Dot = [lean * 0.26, -0.72];
  curve(ctx, trunk, 0.045, [[0, 0], [lean * 0.03, -0.32], top]);
  line(ctx, trunk, 0.075, [[-0.01, -0.01], [0.01, -0.01]]);
  for (const [i, [dx, dy, drop]] of ([[-0.3, -0.2, 0.2], [0.3, -0.2, 0.2], [-0.14, -0.27, 0.05], [0.16, -0.27, 0.06], [-0.36, -0.05, 0.27], [0.36, -0.05, 0.27], [-0.2, 0.02, 0.3], [0.2, 0.02, 0.3]] as const).entries()) {
    const tip: Dot = [top[0] + dx, top[1] + dy + drop];
    const mid: Dot = [top[0] + dx * 0.55, top[1] + dy * 0.9 - 0.02];
    ctx.fillStyle = i % 2 ? light : leaf;
    ctx.beginPath();
    ctx.moveTo(top[0], top[1]);
    ctx.quadraticCurveTo(mid[0], mid[1] - 0.05, tip[0], tip[1]);
    // Ragged lower edge
    for (const t of [0.8, 0.6, 0.4, 0.2]) {
      const [ex, ey] = [mix(mix(top[0], mid[0], t), mix(mid[0], tip[0], t), t), mix(mix(top[1], mid[1], t), mix(mid[1], tip[1], t), t)];
      ctx.lineTo(ex - dx * 0.03, ey + 0.1 - t * 0.02);
      ctx.lineTo(ex - dx * 0.12, ey + 0.035);
    }
    ctx.closePath();
    ctx.fill();
  }
  if (nut) for (const dx of [-0.035, 0.04]) disc(ctx, nut, top[0] + dx, top[1] + 0.035, 0.034);
}

/** Water buffalo, about 1 long, facing right, feet on y = 0. */
function buffalo(ctx: Ctx, coat: string, horn: string, eye: string) {
  const shade = lerpColor(coat, '#000000', 0.25);
  for (const [x, tone] of [[-0.26, shade], [0.2, shade], [-0.36, coat], [0.1, coat]] as const) line(ctx, tone, 0.095, [[x, -0.25], [x, -0.03]]);
  shape(ctx, coat, [[-0.46, -0.42], [-0.34, -0.6], [-0.05, -0.62], [0.16, -0.66], [0.3, -0.54], [0.26, -0.28], [0, -0.2], [-0.3, -0.2], [-0.45, -0.26]]);
  curve(ctx, coat, 0.03, [[-0.44, -0.46], [-0.53, -0.32], [-0.5, -0.16]]);
  shape(ctx, coat, [[0.22, -0.6], [0.4, -0.6], [0.5, -0.44], [0.58, -0.3], [0.48, -0.24], [0.36, -0.36], [0.24, -0.4]]);
  disc(ctx, shade, 0.54, -0.28, 0.05, 0.045);
  curve(ctx, horn, 0.05, [[0.36, -0.6], [0.26, -0.7], [0.1, -0.74], [0.0, -0.68]]);
  curve(ctx, horn, 0.045, [[0.41, -0.6], [0.44, -0.74], [0.34, -0.84]]);
  disc(ctx, coat, 0.27, -0.5, 0.07, 0.035, -0.4);
  disc(ctx, eye, 0.44, -0.47, 0.02);
}

/** Wading heron, 1 tall. */
function heron(ctx: Ctx, coat: string, dark: string, beak: string) {
  for (const x of [-0.03, 0.05]) line(ctx, dark, 0.025, [[x, -0.36], [x + 0.01, 0]]);
  shape(ctx, coat, [[-0.32, -0.32], [-0.12, -0.54], [0.1, -0.56], [0.15, -0.42], [0, -0.32]]);
  curve(ctx, coat, 0.075, [[0.08, -0.48], [0.18, -0.62], [0.06, -0.76], [0.14, -0.9]]);
  poly(ctx, beak, [[0.17, -0.95], [0.42, -0.88], [0.16, -0.87]]);
  disc(ctx, coat, 0.15, -0.91, 0.06, 0.05);
  curve(ctx, dark, 0.03, [[0.17, -0.95], [0.04, -0.94], [-0.08, -0.88]]);
}


interface Paint extends Tones {
  river: string;
  wood: string;
  thatch: string;
  leaf: string;
  leafLit: string;
  leafDark: string;
  red: string;
  gold: string;
  coat: string;
  sand: string;
}

// ── What lives here, feet or waterline on y = 0 ─────────────────────────────

/** Long house on stilts with a sagging ridge, 1 wide. */
function stiltHouse(ctx: Ctx, { wood, thatch, ink, pale, gold, red }: Paint, roll: number) {
  const dark = lerpColor(wood, ink, 0.45);
  const wall = lerpColor(thatch, pale, 0.45);
  const roof = roll < 0.4 ? red : thatch;
  for (const x of [-0.36, -0.12, 0.12, 0.36]) line(ctx, dark, 0.045, [[x, 0.04], [x, -0.24]], 'butt');
  line(ctx, dark, 0.026, [[-0.36, 0], [-0.12, -0.2]], 'butt');
  line(ctx, dark, 0.026, [[0.36, 0], [0.12, -0.2]], 'butt');
  rect(ctx, wall, -0.4, -0.5, 0.8, 0.3);
  rect(ctx, dark, -0.06, -0.44, 0.15, 0.24);
  for (const x of [-0.28, 0.2]) rect(ctx, gold, x, -0.42, 0.11, 0.1);
  line(ctx, dark, 0.05, [[-0.48, -0.2], [0.5, -0.2]], 'butt');
  for (const x of [0.0, 0.07]) line(ctx, dark, 0.02, [[x, -0.2], [x - 0.05, 0.02]]);
  ctx.fillStyle = roof;
  ctx.beginPath();
  ctx.moveTo(-0.55, -0.44);
  ctx.lineTo(-0.42, -0.86);
  ctx.quadraticCurveTo(0, -0.72, 0.42, -0.86);
  ctx.lineTo(0.55, -0.44);
  ctx.closePath();
  ctx.fill();
  const seam = lerpColor(roof, ink, 0.32);
  for (const x of [-0.36, -0.18, 0, 0.18, 0.36]) line(ctx, seam, 0.018, [[x, -0.46], [x * 0.84, -0.74 - Math.abs(x) * 0.18]]);
  curve(ctx, seam, 0.045, [[-0.45, -0.88], [0, -0.77], [0.45, -0.88]]);
}

function bush(ctx: Ctx, { leafDark, leaf, leafLit, wood, ink }: Paint, roll: number) {
  line(ctx, lerpColor(wood, ink, 0.4), 0.09, [[0, 0], [0, -0.4]]);
  for (const [x, y, r] of [[-0.24, -0.46, 0.22], [0.25, -0.44, 0.21], [0, -0.68, 0.27]]) disc(ctx, leafDark, x, y, r, r * 0.9);
  for (const [x, y, r] of [[-0.27, -0.51, 0.14], [0.02, -0.75, 0.17], [0.22, -0.5, 0.12]]) disc(ctx, roll < 0.5 ? leaf : leafLit, x, y, r, r * 0.85);
}

/** Mangrove that stands in the water on its roots. */
function mangrove(ctx: Ctx, { leafDark, leaf, wood, ink }: Paint) {
  const root = lerpColor(wood, ink, 0.35);
  for (const [x, top] of [[-0.42, -0.3], [-0.24, -0.4], [0.24, -0.4], [0.42, -0.3]]) curve(ctx, root, 0.045, [[x, 0.03], [x * 0.85, top], [0, -0.52]]);
  line(ctx, root, 0.07, [[0, 0.03], [0, -0.6]]);
  for (const [x, y, r] of [[-0.3, -0.66, 0.22], [0.3, -0.66, 0.22], [0, -0.82, 0.27]]) disc(ctx, leafDark, x, y, r * 1.15, r * 0.8);
  for (const [x, y, r] of [[-0.3, -0.72, 0.13], [0.05, -0.9, 0.16], [0.32, -0.7, 0.11]]) disc(ctx, leaf, x, y, r * 1.2, r * 0.75);
}

function reeds(ctx: Ctx, { leaf, leafLit, wood }: Paint) {
  for (const [x, dx, h] of [[-0.24, -0.16, 0.7], [-0.1, -0.05, 0.95], [0.04, 0.03, 0.8], [0.16, 0.12, 1], [0.28, 0.2, 0.66]]) curve(ctx, x < 0 ? leaf : leafLit, 0.055, [[x, 0.02], [x + dx * 0.3, -h * 0.5], [x + dx, -h]]);
  for (const [x, h] of [[-0.15, 0.95], [0.28, 1]]) line(ctx, wood, 0.1, [[x, -h], [x, -h + 0.18]]);
}

interface Look {
  skin: string;
  top: string;
  low: string;
  hat: string;
}

/** Villager with a wide hat, 1 tall. */
function villager(ctx: Ctx, look: Look, ink: string, pose: 'stand' | 'pole' | 'carry' | 'sit') {
  const { skin, top, low, hat } = look;
  if (pose === 'sit') line(ctx, low, 0.13, [[0, -0.2], [0.24, -0.22], [0.26, 0]]);
  else for (const [x, foot] of [[-0.05, -0.12], [0.05, 0.1]]) {
    line(ctx, low, 0.13, [[x, -0.46], [(x + foot) / 2, -0.24], [foot, -0.08]]);
    line(ctx, skin, 0.08, [[foot, -0.04], [foot + 0.05, -0.02]]);
  }
  const lift = pose === 'sit' ? 0.24 : 0;
  line(ctx, top, 0.23, [[0, -0.7 + lift], [0, -0.48 + lift]]);
  const hands: readonly Dot[] = pose === 'pole' ? [[0.24, -0.74], [0.2, -0.5]] : pose === 'carry' ? [[0.16, -0.94], [-0.16, -0.94]] : [[0.2, -0.4], [-0.2, -0.42]];
  for (const [x, y] of hands) {
    line(ctx, top, 0.095, [[0, -0.72 + lift], [x * 0.8, (y - 0.62) / 2 + lift]]);
    line(ctx, skin, 0.075, [[x * 0.8, (y - 0.62) / 2 + lift], [x, y + lift]]);
  }
  disc(ctx, skin, 0.02, -0.9 + lift, 0.105, 0.115);
  disc(ctx, ink, 0.07, -0.89 + lift, 0.016);
  poly(ctx, hat, [[-0.26, -0.93 + lift], [0.01, -1.14 + lift], [0.28, -0.91 + lift]]);
}

function hull(ctx: Ctx, color: string, trim: string, long: number, deep: number, bow = 0.12) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(-long / 2, -deep - bow * 0.6);
  ctx.quadraticCurveTo(-long * 0.42, 0.02, -long * 0.22, 0.03);
  ctx.lineTo(long * 0.22, 0.03);
  ctx.quadraticCurveTo(long * 0.44, 0.02, long / 2 + 0.03, -deep - bow);
  ctx.quadraticCurveTo(long * 0.36, -deep, long * 0.2, -deep);
  ctx.lineTo(-long * 0.24, -deep);
  ctx.quadraticCurveTo(-long * 0.38, -deep, -long / 2, -deep - bow * 0.6);
  ctx.fill();
  curve(ctx, trim, 0.03, [[-long * 0.47, -deep - bow * 0.45], [-long * 0.24, -deep + 0.03], [long * 0.2, -deep + 0.03], [long * 0.48, -deep - bow * 0.8]]);
}

/** Ferry with a roof, passengers, a bicycle and a goat, 1 long. */
function ferry(ctx: Ctx, paint: Paint, crew: readonly Look[]) {
  const { red, pale, ink, gold, wood } = paint;
  for (const x of [-0.26, -0.06, 0.14, 0.34]) line(ctx, wood, 0.022, [[x, -0.14], [x, -0.42]], 'butt');
  for (const [i, x] of [-0.18, -0.03, 0.1, 0.22].entries()) place(ctx, x, -0.09, 0.26, () => villager(ctx, crew[i % crew.length], ink, 'stand'));
  hull(ctx, red, pale, 1, 0.13);
  for (const x of [-0.24, -0.08, 0.08, 0.24]) disc(ctx, gold, x, -0.045, 0.024);
  ctx.fillStyle = gold;
  ctx.beginPath();
  ctx.moveTo(-0.34, -0.38);
  ctx.quadraticCurveTo(0.03, -0.53, 0.42, -0.38);
  ctx.closePath();
  ctx.fill();
  line(ctx, lerpColor(gold, ink, 0.35), 0.022, [[-0.34, -0.38], [0.42, -0.38]]);
  line(ctx, wood, 0.02, [[-0.42, -0.2], [-0.42, -0.5]]);
  poly(ctx, red, [[-0.42, -0.5], [-0.6, -0.45], [-0.42, -0.4]]);
}

/** Narrow boat with somebody at the pole or under a net. */
function canoe(ctx: Ctx, paint: Paint, look: Look, roll: number) {
  const { wood, ink, pale, gold, red } = paint;
  if (roll < 0.4) {
    // The cast net opens over the water
    ctx.strokeStyle = pale;
    ctx.lineWidth = 0.014;
    ctx.beginPath();
    for (let i = 0; i <= 6; i++) {
      ctx.moveTo(0.26, -0.56);
      ctx.quadraticCurveTo(0.44, -0.5, 0.42 + i * 0.075, -0.12 + Math.sin((i / 6) * Math.PI) * 0.09);
    }
    for (const t of [0.4, 0.7, 1]) {
      ctx.moveTo(0.26 + 0.17 * t, -0.56 + 0.44 * t);
      ctx.quadraticCurveTo(0.26 + 0.4 * t, -0.52 + 0.6 * t, 0.26 + 0.62 * t, -0.56 + 0.44 * t);
    }
    ctx.stroke();
  } else line(ctx, wood, 0.026, [[0.02, -0.85], [0.3, 0.16]]);
  place(ctx, roll < 0.4 ? 0.12 : -0.08, -0.08, 0.46, () => villager(ctx, look, ink, 'pole'));
  hull(ctx, lerpColor(wood, ink, 0.2), pale, 1, 0.1, 0.1);
  for (const [i, x] of [-0.32, -0.24, 0.24].entries()) disc(ctx, i % 2 ? red : gold, x, -0.12, 0.05);
}

/** Big net on bamboo legs that is let down from the bank, 1 wide. */
function liftNet(ctx: Ctx, { wood, pale, ink }: Paint) {
  const pole = lerpColor(wood, ink, 0.2);
  line(ctx, pole, 0.03, [[-0.55, 0.05], [-0.38, -0.7]]);
  line(ctx, pole, 0.03, [[-0.28, 0.05], [-0.38, -0.7]]);
  line(ctx, pole, 0.026, [[-0.78, -0.16], [-0.38, -0.7], [0.2, -0.98]]);
  ctx.fillStyle = withAlpha(pale, 0.32);
  ctx.strokeStyle = pale;
  ctx.lineWidth = 0.014;
  ctx.beginPath();
  ctx.moveTo(-0.22, -0.4);
  ctx.quadraticCurveTo(0.18, 0.12, 0.62, -0.4);
  ctx.quadraticCurveTo(0.2, -0.26, -0.22, -0.4);
  ctx.fill();
  for (const t of [0.2, 0.4, 0.6, 0.8]) {
    const x = mix(-0.22, 0.62, t);
    ctx.moveTo(x, -0.4 + Math.sin(t * Math.PI) * 0.07);
    ctx.lineTo(mix(x, 0.2, 0.2), -0.4 + Math.sin(t * Math.PI) * 0.26);
  }
  ctx.stroke();
  for (const x of [-0.22, 0.62]) line(ctx, pole, 0.02, [[0.2, -0.98], [x, -0.4]]);
  disc(ctx, ink, -0.78, -0.12, 0.05);
}

/** Fence of stakes that leads fish into a round trap, seen from above, 1 long. */
function fishTrap(ctx: Ctx, { wood, pale, ink }: Paint) {
  const stake = lerpColor(wood, ink, 0.25);
  ctx.strokeStyle = withAlpha(pale, 0.75);
  ctx.lineWidth = 0.016;
  ctx.beginPath();
  ctx.moveTo(-0.55, -0.34);
  ctx.quadraticCurveTo(-0.1, -0.16, 0.12, -0.04);
  ctx.moveTo(0.55, -0.34);
  ctx.quadraticCurveTo(0.24, -0.16, 0.2, -0.04);
  ctx.ellipse(0.16, 0.1, 0.17, 0.12, 0, -1.2, TAU - 1.9);
  ctx.stroke();
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    line(ctx, stake, 0.028, [[mix(-0.55, 0.12, t), -0.34 + t * 0.3], [mix(-0.55, 0.12, t), -0.42 + t * 0.3]]);
    if (i % 2 === 0) line(ctx, stake, 0.028, [[mix(0.55, 0.2, t), -0.34 + t * 0.3], [mix(0.55, 0.2, t), -0.42 + t * 0.3]]);
  }
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * TAU;
    line(ctx, stake, 0.028, [[0.16 + Math.cos(a) * 0.17, 0.1 + Math.sin(a) * 0.12], [0.16 + Math.cos(a) * 0.17, 0.02 + Math.sin(a) * 0.12]]);
  }
}

interface Channel {
  x: number;
  w: number;
  /** The width it is on its way to. */
  want: number;
  speed: number;
  /** How hard it bends, to the right when positive. */
  turn: number;
  phase: number;
  path: [number, number, number][];
}

/** Land between two channels, from where they part to where they meet. */
interface Island {
  left: [number, number, number][];
  right: [number, number, number][];
  index: number;
  open: boolean;
  /** Reaches one side of the picture. */
  shore: boolean;
  /** The two channels that hold it will meet again. */
  closing: boolean;
}

// scheme-mode: semantic — water, land and houses are mixed from the palette
export const braidedRiverDelta: PatternGenerator = {
  name: 'braided-river-delta',
  displayName: 'Braided River Delta',
  description:
    'A river delta from high above: channels split and join between green islands with paddies, palms and mangroves, past sand banks, villages on stilts, ferries, buffaloes and fish traps, and carry mud into the sea.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const channelWidth = getParam(options, paramDefs, 'channelWidth');
    const braiding = getParam(options, paramDefs, 'braiding');
    const life = getParam(options, paramDefs, 'life');
    const granularity = getParam(options, paramDefs, 'granularity');
    const plan = forkRand(rand);
    const flowAt = forkPlaces(rand);
    const bendNoise = createNoise2D(forkRand(rand));
    const landAt = forkPlaces(rand);
    const fieldAt = forkPlaces(rand);
    const seaAt = forkPlaces(rand);

    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    const unit = short / Math.min(granularity, Math.max(1, short / 80));

    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue, skins } = tones;
    const one = pool[0];
    const tint = (share: number) => lerpColor(bg, one, share);
    const dim = (color: string) => (night ? lerpColor(color, ink, 0.3) : color);
    const leaf = rich ? dim(hue(130)) : tint(night ? 0.56 : 0.72);
    const gold = rich ? dim(hue(46)) : tint(night ? 0.85 : 0.35);
    const sea = rich ? relight(hue(212), night ? 25 : 38) : night ? bg : tint(0.34);
    const stream = rich ? lerpColor(relight(hue(200), night ? 50 : 70, 48), gold, 0.1) : night ? tint(0.2) : lerpColor(bg, pale, 0.4);
    const river = contrastingColor(leaf, [stream, lerpColor(stream, pale, 0.35), lerpColor(stream, ink, 0.45), lerpColor(stream, pale, 0.7)], 1.3);
    const paint: Paint = {
      ...tones,
      river,
      wood: rich ? relight(hue(28), night ? 34 : 36) : lerpColor(one, ink, night ? 0.6 : 0.35),
      thatch: rich ? lerpColor(gold, relight(hue(28), 45), 0.35) : night ? pale : tint(0.5),
      leaf: rich ? lerpColor(leaf, ink, 0.22) : lerpColor(one, ink, night ? 0.25 : 0.1),
      leafLit: rich ? lerpColor(leaf, hue(60), 0.35) : tint(night ? 0.78 : 0.45),
      leafDark: rich ? lerpColor(leaf, ink, 0.48) : lerpColor(one, ink, night ? 0.55 : 0.45),
      red: rich ? dim(hue(8)) : night ? one : lerpColor(one, ink, 0.2),
      gold: rich ? hue(46) : pale,
      coat: lerpColor(ink, rich ? hue(250) : one, night ? 0.4 : 0.2),
      sand: rich ? lerpColor(relight(hue(42), night ? 62 : 80, 55), pale, 0.15) : tint(night ? 0.42 : 0.16),
    };

    // ── The flow. Channels are kept in order from left to right, so they can part and meet but never cross
    const coast = height - clamp(unit * 0.27, height * 0.12, height * 0.3);
    const step = clamp(unit * 0.012, 1.6, 6);
    const reach = width * 0.5 + unit * 0.4;
    /** Tall land needs a longer river, which has parted before it comes into view. */
    const rivers = Math.max(1, Math.round(width / Math.max(coast * 1.9, unit * 1.6)));
    const span = width / rivers;
    const strands = Math.max(1, Math.round((coast / unit) * 1.4 - 0.4));
    const mouths = Math.max(rivers * 3, Math.round((width / unit) * mix(3.4, 6, braiding)));
    const base = unit * 0.22 * channelWidth;
    const least = unit * 0.042 * channelWidth;
    const start = -unit * 0.06;
    let channels: Channel[] = [];
    for (let i = 0; i < rivers; i++) {
      for (let j = 0; j < strands; j++) {
        const [dx, phase] = rolls(flowAt(i, 0, j), 2);
        const w = strands > 1 ? base * 0.75 : base;
        channels.push({ x: (i + 0.5) * span + ((j - (strands - 1) / 2) * 0.62 * span) / strands + (dx - 0.5) * Math.min(span * 0.3, unit * 0.4), w, want: w, speed: 0, turn: 0, phase: phase * 100, path: [] });
      }
    }
    const tracks: Channel[] = [...channels];
    const islands: Island[] = [];
    const island = (shore: boolean): Island => {
      const land: Island = { left: [], right: [], index: islands.length, open: true, shore, closing: false };
      islands.push(land);
      return land;
    };
    let gaps: Island[] = Array.from({ length: channels.length + 1 }, (_, i) => island(i % strands === 0));
    /** For every step down: which island lies where. */
    const table: { from: number; to: number; land: Island }[][] = [];
    const wet: { x: number; w: number; speed: number }[][] = [];
    const stepsDown = Math.ceil((coast - start) / step);
    const eventEvery = Math.max(3, Math.round((unit * 0.032) / step));
    for (let k = 0; k <= stepsDown; k++) {
      const y = start + k * step;
      const left = (coast - y) / unit;
      const fan = clamp(1 - left / Math.max(0.8, (coast / unit) * 0.95), 0, 1);
      const want = mix(channels.length < rivers * 2 ? rivers * (1.4 + braiding * 2) : rivers * strands * 1.3, mouths, fan ** 0.7);
      const own = flowAt(k, 1);
      const [splitRoll, whichRoll, mergeRoll, pairRoll, share, side] = rolls(own, 6);
      if (k % eventEvery === 0 && k > 0) {
        const near = channels.length;
        if (near < want + 0.5 && splitRoll < 0.95) {
          // The widest channel parts, or one that chance picks
          const order = channels.map((channel, i) => ({ i, score: channel.w * (0.6 + 0.8 * flowAt(k, 2, i)()) })).filter(({ i }) => channels[i].w > least * 1.8);
          const most = order.sort((a, b) => b.score - a.score)[0];
          if (most) {
            const parent = channels[most.i];
            const part = 0.42 + share * 0.3;
            const [a, b] = side < 0.5 ? [part, 1 - part] : [1 - part, part];
            const child = (portion: number, dir: number): Channel => {
              const w = Math.max(least, parent.w * portion);
              return { x: parent.x + dir * (parent.w - w) * 0.5, w, want: clamp(parent.w * portion ** 0.62, least * 2.1, base), speed: parent.speed + dir * 0.4, turn: 0, phase: parent.phase + dir * (3 + whichRoll * 9), path: [[parent.x, y - step, parent.w]] };
            };
            const children = [child(a, -1), child(b, 1)];
            tracks.push(...children);
            channels = [...channels.slice(0, most.i), ...children, ...channels.slice(most.i + 1)];
            gaps = [...gaps.slice(0, most.i + 1), island(false), ...gaps.slice(most.i + 1)];
          }
        }
        if (mergeRoll < braiding * 0.55 && left > 0.16) {
          const pairs = gaps.map((gap, i) => ({ gap, i })).filter(({ gap, i }) => i > 0 && i < gaps.length - 1 && !gap.closing && !gap.shore && gap.left.length * step > unit * 0.12);
          const chosen = pairs[Math.floor(pairRoll * pairs.length)];
          if (chosen) chosen.gap.closing = true;
        }
      }
      // Each keeps its distance, follows its own bends and takes its share of the land
      const pushes = channels.map((channel, i) => {
        const bend = bendNoise(channel.phase, (y / unit) * 3.1) * 0.075 + bendNoise(channel.phase + 40, (y / unit) * 6) * 0.03;
        const target = ((i + 0.5) / channels.length) * width;
        let push = bend + clamp((target - channel.x) / unit, -0.7, 0.7) * mix(0.03, 0.15, fan);
        for (const dir of [-1, 1]) {
          const other = channels[i + dir];
          if (!other) continue;
          const gap = (other.x - channel.x) * dir - (other.w + channel.w) / 2;
          const between = gaps[dir < 0 ? i : i + 1];
          if (between.closing) push += dir * 0.035;
          else push -= dir * 0.05 * Math.max(0, 1 - gap / (unit * 0.15)) ** 2 * 1.7;
        }
        return push;
      });
      for (const [i, channel] of channels.entries()) {
        const speed = clamp(channel.speed * 0.93 + pushes[i], -1.15, 1.15);
        channel.turn = mix(channel.turn, ((speed - channel.speed) / step) * unit, 0.3);
        channel.speed = speed;
        channel.x += channel.speed * step;
        channel.w += (channel.want * (1 + Math.max(0, 1 - left / 0.07) * 0.7) - channel.w) * 0.09;
      }
      for (let i = channels.length - 2; i >= 0; i--) {
        const [a, b] = [channels[i], channels[i + 1]];
        const gap = b.x - a.x - (a.w + b.w) / 2;
        const between = gaps[i + 1];
        if (gap > 0 || (!between.closing && between.left.length < 6)) {
          if (gap < 0 && between.closing === false && between.left.length > 0) {
            a.x += gap / 2;
            b.x -= gap / 2;
          }
          continue;
        }
        const [from, to] = [a.x - a.w / 2, b.x + b.w / 2];
        const joined: Channel = { x: (from + to) / 2, w: to - from, want: Math.min(base, Math.hypot(a.want, b.want)), speed: (a.speed * a.w + b.speed * b.w) / (a.w + b.w), turn: 0, phase: a.w > b.w ? a.phase : b.phase, path: [] };
        a.path.push([joined.x, y, joined.w]);
        b.path.push([joined.x, y, joined.w]);
        tracks.push(joined);
        between.open = false;
        channels = [...channels.slice(0, i), joined, ...channels.slice(i + 2)];
        gaps = [...gaps.slice(0, i + 1), ...gaps.slice(i + 2)];
      }
      const row: { from: number; to: number; land: Island }[] = [];
      for (const [i, land] of gaps.entries()) {
        const [a, b] = [channels[i - 1], channels[i]];
        const [from, to] = [a ? a.x + a.w / 2 : -reach, b ? b.x - b.w / 2 : width + reach];
        if (to - from < unit * 0.006) continue;
        // The inside of a bend gathers sand
        land.left.push([from, y, a ? Math.min(a.w * 0.3, Math.max(0, a.turn) * unit * 0.014) : 0]);
        land.right.push([to, y, b ? Math.min(b.w * 0.3, Math.max(0, -b.turn) * unit * 0.014) : 0]);
        row.push({ from, to, land });
      }
      table.push(row);
      wet.push(channels.map(({ x, w, speed }) => ({ x, w, speed })));
      for (const channel of channels) channel.path.push([channel.x, y, channel.w]);
    }

    // ── Sea, and the mud that every mouth sends out
    ctx.fillStyle = river;
    ctx.fillRect(0, 0, width, coast + 1);
    ctx.fillStyle = sea;
    ctx.fillRect(0, coast, width, height - coast);
    const drift = plan() < 0.5 ? 1 : -1;
    const swell = lerpColor(sea, pale, rich ? 0.3 : night ? 0.35 : 0.5);
    const waveStep = unit * 0.075;
    for (let row = 0; coast + (row + 0.7) * waveStep * 0.62 < height + waveStep; row++) {
      for (let col = -1; col * waveStep * 2.1 < width + waveStep * 2; col++) {
        const [dx, dy, size] = rolls(seaAt(row, col), 3);
        const [x, y, s] = [(col + dx * 0.7) * waveStep * 2.1, coast + (row + 0.7 + dy * 0.4) * waveStep * 0.62, waveStep * (0.4 + size * 0.5)];
        curve(ctx, swell, Math.max(1, unit * 0.005), [[x - s, y], [x - s * 0.5, y - s * 0.16], [x, y], [x + s * 0.5, y - s * 0.16], [x + s, y]]);
      }
    }
    const mud = rich ? lerpColor(river, paint.sand, 0.5) : lerpColor(river, sea, 0.1);
    const layers = [[1, 0.24], [0.76, 0.46], [0.5, 0.72], [0.28, 1]] as const;
    for (const [grown, share] of layers) {
      const fade = ctx.createLinearGradient(0, coast - unit * 0.05, 0, coast + unit * 0.09);
      fade.addColorStop(0, river);
      fade.addColorStop(1, lerpColor(sea, mud, share));
      ctx.fillStyle = fade;
      for (const [i, { x, w }] of channels.entries()) {
        const [long, bend] = rolls(seaAt(i, 500), 2);
        const reachOut = Math.min((height - coast) * 1.15, unit * 0.3) * (0.35 + 0.65 * long) * (0.5 + 0.6 * Math.min(1, w / base)) * grown;
        const wide = w * (0.55 + grown * 0.4) + unit * 0.03 * grown;
        const side = drift * reachOut * (0.35 + bend * 0.6);
        ctx.beginPath();
        ctx.moveTo(x - w * 0.62, coast - unit * 0.05);
        ctx.bezierCurveTo(x - w * 0.6, coast + reachOut * 0.2, x - wide + side * 0.15, coast + reachOut * 0.4, x - wide * 0.9 + side * 0.6, coast + reachOut * 0.86);
        ctx.quadraticCurveTo(x + side, coast + reachOut * 1.2, x + wide * 0.9 + side, coast + reachOut * 0.78);
        ctx.bezierCurveTo(x + wide + side * 0.5, coast + reachOut * 0.4, x + w * 0.7, coast + reachOut * 0.2, x + w * 0.62, coast - unit * 0.05);
        ctx.fill();
      }
    }

    // ── Current
    const current = lerpColor(river, rich ? sea : night ? pale : one, rich ? 0.3 : 0.22);
    for (const { path } of tracks) {
      if (path.length < 12) continue;
      for (const [lane, side] of [-0.27, 0.02, 0.29].entries()) {
        const every = Math.max(8, Math.round((unit * 0.16) / step));
        for (let from = 7 + lane * Math.floor(every / 3); from + 10 < path.length; from += every) {
          const part = path.slice(from, Math.min(path.length - 7, from + Math.floor(every * 0.62))).filter(([, , w]) => w > unit * 0.03);
          if (part.length > 3) line(ctx, current, Math.max(0.8, unit * 0.0045), part.map(([x, y, w]) => [x + side * w, y] as const));
        }
      }
    }

    // ── Islands
    const soften = (edge: readonly [number, number, number][], i: number) => {
      let [sum, count] = [0, 0];
      for (let k = Math.max(0, i - 7); k <= Math.min(edge.length - 1, i + 7); k++) {
        sum += edge[k][2];
        count++;
      }
      return sum / count;
    };
    const outline = ({ left, right, open, index }: Island, grow: number, sandy: number): Dot[] => {
      const every = Math.max(1, Math.round((unit * 0.02) / step));
      const [down, up]: [Dot[], Dot[]] = [[], []];
      const last = left.length - 1;
      for (let i = 0; i <= last; i++) {
        if (i % every && i !== last) continue;
        const taper = Math.min(1, i / 8, open ? 1 : (last - i) / 8);
        const beach = (edge: readonly [number, number, number][]) => (grow + sandy * soften(edge, i)) * taper;
        down.push([left[i][0] - beach(left), left[i][1]]);
        up.push([right[i][0] + beach(right), right[i][1]]);
      }
      if (open) {
        // A lobe that the river has built into the sea
        const [from, to] = [down[down.length - 1][0], up[up.length - 1][0]];
        const [y, wide] = [left[last][1], to - from];
        const bumps = Math.max(1, Math.round(wide / (unit * 0.15)));
        for (let i = 0; i < bumps; i++) {
          const [out, dx, dent] = rolls(landAt(index, i, 60), 3);
          down.push([from + ((i + 0.35 + dx * 0.3) / bumps) * wide, y + Math.min(unit * 0.045, wide * 0.4) * (0.35 + out * 0.8) + grow + sandy * unit * (0.012 + out * 0.012)]);
          if (i < bumps - 1) down.push([from + ((i + 0.85 + dent * 0.3) / bumps) * wide, y + unit * 0.012 * dent + grow + sandy * unit * 0.012]);
        }
      }
      return [...down, ...up.reverse()];
    };
    const land = islands.filter(({ left }) => left.length > 5);
    const { sand, wood } = paint;
    const bankSide = lerpColor(paint.leafDark, wood, 0.55);
    const greens = rich
      ? [leaf, lerpColor(leaf, hue(60), 0.24), lerpColor(leaf, ink, 0.14), lerpColor(leaf, hue(175), 0.3)].map((color) => lerpColor(color, pale, night ? 0 : 0.08))
      : [leaf, lerpColor(leaf, ink, 0.12), lerpColor(leaf, bg, 0.12)];
    const groundOf = (one: Island) => greens[Math.floor(landAt(one.index, 1)() * greens.length)];
    for (const one of land) {
      ctx.fillStyle = lerpColor(river, ink, night ? 0.3 : 0.16);
      ctx.beginPath();
      traceClosedPath(ctx, outline(one, unit * 0.004, 1).map(([x, y]) => ({ x, y: y + unit * 0.007 })));
      ctx.fill();
      shape(ctx, sand, outline(one, unit * 0.004, 1));
    }
    const sandLine = lerpColor(sand, ink, 0.16);
    for (const one of land) {
      shape(ctx, bankSide, outline(one, 0, 0).map(([x, y]) => [x, y + unit * 0.008] as const));
      shape(ctx, groundOf(one), outline(one, 0, 0));
    }

    // ── Places on land and water
    const rowOf = (y: number) => clamp(Math.round((y - start) / step), 0, table.length - 1);
    const under = (x: number, y: number) => {
      const spot = y > coast ? undefined : table[rowOf(y)].find(({ from, to }) => x > from && x < to);
      return spot ? { land: spot.land, room: Math.min(x - spot.from, spot.to - x), fromLeft: x - spot.from < spot.to - x } : undefined;
    };

    // Paddies: patches that share their corners, wherever an island is wide enough
    const plotW = unit * 0.095;
    const plotH = unit * 0.06;
    const slant = (plan() - 0.5) * 0.5;
    const corner = (c: number, l: number): Dot => {
      const [dx, dy] = rolls(fieldAt(c, l, 1), 2);
      return [(c + (dx - 0.5) * 0.34) * plotW + l * plotH * slant, (l + (dy - 0.5) * 0.3) * plotH + c * plotW * slant * 0.35];
    };
    const crops = rich
      ? [lerpColor(leaf, gold, 0.62), lerpColor(river, pale, 0.3), lerpColor(leaf, hue(60), 0.4), gold, lerpColor(leaf, pale, night ? 0.12 : 0.3), lerpColor(leaf, ink, 0.24)]
      : [tint(night ? 0.8 : 0.5), night ? tint(0.24) : lerpColor(bg, pale, 0.4), tint(night ? 0.42 : 0.6), tint(night ? 0.66 : 0.4)];
    const dike = rich ? lerpColor(sand, leaf, 0.3) : night ? tint(0.3) : tint(0.12);
    const farmed = (x: number, y: number) => bendNoise(x / unit * 1.7 + 200, y / unit * 1.7) > -0.05;
    for (let l = Math.floor((-width * Math.abs(slant) * 0.35) / plotH) - 2; l * plotH < coast + width * Math.abs(slant) * 0.35 + plotH; l++) {
      for (let c = Math.floor((-l * plotH * slant) / plotW) - 2; c * plotW < width - l * plotH * slant + plotW * 2; c++) {
        const quad = [corner(c, l), corner(c + 1, l), corner(c + 1, l + 1), corner(c, l + 1)];
        const [mx, my] = between(quad[0], quad[2], 0.5);
        if (my < -plotH || my > coast - plotH || !farmed(mx, my)) continue;
        const home = under(mx, my)?.land;
        if (!home || quad.some(([x, y]) => {
          const spot = under(x, Math.max(0, y));
          return !spot || spot.land !== home || spot.room < unit * 0.014;
        })) continue;
        const [tone, furrows] = rolls(fieldAt(c, l, 2), 2);
        const color = crops[Math.floor(tone * crops.length)];
        poly(ctx, color, quad);
        if (unit > 110 && Math.floor(tone * crops.length) !== 1) {
          const rows = lerpColor(color, contrastRatio(color, ink) > 2.4 ? ink : pale, 0.2);
          for (const t of [0.2, 0.4, 0.6, 0.8]) line(ctx, rows, Math.max(0.8, unit * 0.0035), furrows < 0.5 ? [between(quad[0], quad[1], t), between(quad[3], quad[2], t)] : [between(quad[0], quad[3], t), between(quad[1], quad[2], t)], 'butt');
        }
        line(ctx, dike, Math.max(1, unit * 0.007), [...quad, quad[0]]);
      }
    }

    interface Prop {
      x: number;
      y: number;
      r: number;
      draw: () => void;
    }
    const props: Prop[] = [];
    const free = (x: number, y: number, room: number) => props.every((prop) => Math.abs(prop.x - x) > (prop.r + room) * 0.92 || Math.abs(prop.y - y) > (prop.r + room) * 0.62);
    const dressed = (own: Rand): Look => {
      const [skin, top, low] = rolls(own, 3);
      const flesh = pick(skins, skin);
      const shirt = contrastingColor(flesh, [pick(tones.brights, top), pale, ink], 1.5);
      return { skin: flesh, top: contrastingColor(river, [shirt, ink, pale], 1.25), low: contrastingColor(shirt, [pick(tones.brights, low), ink, pale], 1.4), hat: contrastingColor(flesh, [paint.thatch, pale, ink], 1.2) };
    };
    const put = (x: number, y: number, size: number, room: number, draw: () => void, mirror = 1) => props.push({ x, y, r: room * size, draw: () => place(ctx, x, y, size, draw, 0, mirror) });
    /** Try the places of a grid in turn. */
    const scatter = (layer: number, pitch: number, chance: number, visit: (x: number, y: number, own: Rand) => void) => {
      for (let row = -1; row * pitch < height + pitch; row++) {
        for (let col = -1; col * pitch < width + pitch; col++) {
          const own = landAt(col, row, layer);
          const [there, dx, dy] = rolls(own, 3);
          if (there < chance) visit((col + dx) * pitch, (row + dy) * pitch, own);
        }
      }
    };

    // Boats and traps on the water
    const ferries = clamp(life * 1.1, 0, 1);
    for (let k = Math.round((unit * 0.12) / step); k < wet.length; k += Math.max(1, Math.round((unit * 0.03) / step))) {
      for (const [i, { x, w }] of wet[k].entries()) {
        const own = landAt(k, i, 70);
        const [kind, dx, side, there] = rolls(own, 4);
        const y = start + k * step;
        if (y > coast) continue;
        const crew = [dressed(own), dressed(own), dressed(own)];
        const mirror = side < 0.5 ? 1 : -1;
        if (there > life * 0.5 || x < -unit * 0.1 || x > width + unit * 0.1) continue;
        if (w > unit * 0.085 && kind < ferries * 0.6 && free(x, y, unit * 0.13)) put(x + (dx - 0.5) * w * 0.2, y, unit * 0.2, 0.52, () => ferry(ctx, paint, crew), mirror);
        else if (w > unit * 0.045 && kind < 0.8 && free(x, y, unit * 0.13)) put(x + (dx - 0.5) * w * 0.3, y, unit * 0.13, 0.62, () => canoe(ctx, paint, crew[0], (there * 71) % 1), mirror);
        else if (w > unit * 0.05 && kind > 0.86 && free(x, y, unit * 0.11)) put(x, y, unit * 0.1, 0.6, () => fishTrap(ctx, paint), mirror);
      }
    }
    // Ships out at sea and a whale that wonders about the mud
    for (let i = 0; i * unit * 0.42 < width; i++) {
      const own = seaAt(i, 700);
      const [dx, dy, kind, side] = rolls(own, 4);
      const [x, y] = [(i + 0.2 + dx * 0.6) * unit * 0.42, mix(coast + unit * 0.13, height - unit * 0.03, dy)];
      const crew = [dressed(own), dressed(own), dressed(own)];
      if (y > height || !free(x, y, unit * 0.1)) continue;
      if (kind < 0.35 * life) put(x, y, unit * 0.2, 0.55, () => ferry(ctx, paint, crew), side < 0.5 ? 1 : -1);
      else if (kind < 0.7) put(x, y, unit * 0.14, 0.6, () => canoe(ctx, paint, crew[0], kind * 1.4), side < 0.5 ? 1 : -1);
      else put(x, y, unit * 0.12, 0.6, () => {
        const back = contrastingColor(sea, [lerpColor(ink, pale, 0.2), pale], 1.7);
        shape(ctx, back, [[-0.5, 0.03], [-0.3, -0.2], [0, -0.28], [0.3, -0.18], [0.48, 0.03]]);
        curve(ctx, back, 0.1, [[-0.66, 0.02], [-0.74, -0.2], [-0.7, -0.34]]);
        poly(ctx, back, [[-0.7, -0.3], [-0.96, -0.46], [-0.72, -0.42], [-0.5, -0.5], [-0.66, -0.28]]);
        for (const bend of [-0.14, 0.14]) curve(ctx, pale, 0.045, [[0.18, -0.26], [0.18, -0.42], [0.18 + bend, -0.56]]);
        disc(ctx, pale, 0.33, -0.08, 0.025);
      }, side < 0.5 ? 1 : -1);
    }

    // Villages stand on their stilts along the banks
    scatter(10, unit * 0.13, life * 0.75, (x, y, own) => {
      const [roof, side, size] = rolls(own, 3);
      const spot = under(x, y);
      if (!spot || spot.room > unit * 0.075 || spot.room < unit * 0.012 || y < unit * 0.1 || y > coast - unit * 0.02) return;
      const s = unit * (0.13 + size * 0.03);
      if (free(x, y, s * 0.5)) put(x, y, s, 0.56, () => stiltHouse(ctx, paint, roof), side < 0.5 ? 1 : -1);
    });
    scatter(20, unit * 0.15, life * 0.6, (x, y, own) => {
      const spot = under(x, y);
      const [side] = rolls(own, 1);
      if (!spot || spot.room > unit * 0.03 || y < unit * 0.1 || y > coast || !free(x, y, unit * 0.08)) return;
      put(x, y, unit * 0.13, 0.62, () => liftNet(ctx, paint), side < 0.5 ? 1 : -1);
    });
    scatter(30, unit * 0.19, life * 0.5, (x, y, own) => {
      const [side, bathing] = rolls(own, 2);
      const spot = under(x, y);
      if (!spot || spot.room < unit * 0.03 || y < unit * 0.06 || y > coast || !free(x, y, unit * 0.055)) return;
      const look = dressed(own);
      put(x, y, unit * 0.088, 0.7, () => {
        buffalo(ctx, paint.coat, pale, pale);
        if (bathing < 0.4) place(ctx, -0.05, -0.36, 0.62, () => villager(ctx, look, ink, 'sit'));
      }, side < 0.5 ? 1 : -1);
    });
    scatter(40, unit * 0.15, life * 0.6, (x, y, own) => {
      const [side, load] = rolls(own, 2);
      const spot = under(x, y);
      if (!spot || spot.room < unit * 0.016 || y < unit * 0.07 || y > coast || !free(x, y, unit * 0.03)) return;
      const look = dressed(own);
      put(x, y, unit * 0.062, 0.45, () => {
        villager(ctx, look, ink, load < 0.5 ? 'carry' : 'stand');
        if (load < 0.5) disc(ctx, paint.thatch, 0, -1.12, 0.27, 0.12);
      }, side < 0.5 ? 1 : -1);
    });
    // Trees: palms and round crowns inland, mangroves at the sea, reeds along the water
    const nut = rich ? hue(28) : undefined;
    scatter(50, unit * 0.062, 0.9, (x, y, own) => {
      const [kind, size, lean] = rolls(own, 3);
      const spot = under(x, y);
      if (!spot || y > coast + unit * 0.01) return;
      const wild = !farmed(x, y);
      const nearSea = coast - y < unit * 0.14;
      if (spot.room > unit * 0.03 && !wild && kind > 0.16) return;
      if (nearSea && spot.room < unit * 0.05) {
        if (free(x, y, unit * 0.024)) put(x, y, unit * (0.07 + size * 0.025), 0.4, () => mangrove(ctx, paint));
      } else if (kind < 0.42) {
        if (free(x, y, unit * 0.03)) put(x, y, unit * (0.1 + size * 0.05), 0.28, () => palm(ctx, wood, paint.leafDark, paint.leafLit, lean * 2 - 1, lean < 0.4 ? nut : undefined));
      } else if (spot.room > unit * 0.012) {
        if (free(x, y, unit * 0.022)) put(x, y, unit * (0.055 + size * 0.03), 0.38, () => bush(ctx, paint, lean));
      }
    });
    scatter(60, unit * 0.07, 0.75, (x, y, own) => {
      const [bird, side] = rolls(own, 2);
      const spot = under(x, y);
      if (!spot || spot.room > unit * 0.014 || y > coast || !free(x, y, unit * 0.012)) return;
      if (bird < 0.25) put(x, y, unit * 0.055, 0.35, () => heron(ctx, pale, ink, paint.gold), side < 0.5 ? 1 : -1);
      else put(x, y, unit * 0.045, 0.3, () => reeds(ctx, paint));
    });
    // Ripple marks on the sand
    for (const one of land) {
      for (const [edge, dir] of [[one.left, -1], [one.right, 1]] as const) {
        for (let i = 10; i < edge.length - 10; i += Math.max(3, Math.round((unit * 0.02) / step))) {
          const beach = soften(edge, i);
          if (beach < unit * 0.018) continue;
          line(ctx, sandLine, Math.max(0.8, unit * 0.003), [[edge[i][0] + dir * beach * 0.25, edge[i][1]], [edge[i][0] + dir * beach * 0.72, edge[i][1] + unit * 0.004]]);
        }
      }
    }
    props.sort((a, b) => a.y - b.y);
    for (const { draw } of props) draw();
    ctx.restore();
  },
};
