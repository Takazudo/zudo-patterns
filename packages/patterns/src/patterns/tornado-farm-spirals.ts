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
  { type: 'slider', key: 'stormSize', label: 'Storm Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'winding', label: 'Winding', min: 6, max: 14, step: 1, defaultValue: 9 },
  { type: 'slider', key: 'cargo', label: 'Flying Cargo', min: 0.35, max: 1, step: 0.05, defaultValue: 0.8 },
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

/** The same colours, all replaced by one. Drawn first and a little off to each side, a thing gets an outline. */
function flatten<T extends Tones>(paint: T, color: string): T {
  const plain = Object.entries(paint).map(([key, value]) => [
    key,
    typeof value === 'string' ? color : Array.isArray(value) ? value.map(() => color) : typeof value === 'function' ? () => color : value,
  ]);
  return Object.fromEntries(plain) as T;
}

const AROUND: readonly Dot[] = [[1, 0], [0.7, 0.7], [0, 1], [-0.7, 0.7], [-1, 0], [-0.7, -0.7], [0, -1], [0.7, -0.7]];


interface Paint extends Tones {
  red: string;
  gold: string;
  blue: string;
  leaf: string;
  wood: string;
  metal: string;
  pink: string;
  hay: string;
}

// ── Cargo, each about 1 wide around (0, 0) ──────────────────────────────────

type Cargo = (ctx: Ctx, paint: Paint, rand: Rand) => void;

const cow: Cargo = (ctx, { pale, ink, pink, pool, rich }, rand) => {
  const spots = rich && rand() < 0.35 ? lerpColor(pool[0], ink, 0.4) : ink;
  const shade = lerpColor(pale, ink, 0.22);
  for (const [x, dx, tone] of [[-0.2, -0.05, shade], [0.2, 0.1, shade], [-0.3, -0.14, pale], [0.1, 0.02, pale]] as const) {
    line(ctx, tone, 0.09, [[x, 0.08], [x + dx * 0.4, 0.22], [x + dx, 0.32]]);
    line(ctx, ink, 0.09, [[x + dx, 0.335], [x + dx * 1.1, 0.35]]);
  }
  disc(ctx, pink, -0.12, 0.17, 0.09, 0.07);
  shape(ctx, pale, [[-0.42, -0.1], [-0.3, -0.23], [0, -0.21], [0.26, -0.25], [0.32, -0.05], [0.2, 0.14], [-0.1, 0.17], [-0.36, 0.14]]);
  ctx.save();
  ctx.clip();
  shape(ctx, spots, [[-0.34, -0.26], [-0.14, -0.26], [-0.12, -0.08], [-0.26, 0], [-0.4, -0.1]]);
  shape(ctx, spots, [[0.02, -0.02], [0.16, -0.08], [0.22, 0.06], [0.1, 0.2], [-0.02, 0.14]]);
  ctx.restore();
  curve(ctx, pale, 0.03, [[-0.4, -0.12], [-0.54, -0.2], [-0.56, -0.36]]);
  disc(ctx, spots, -0.565, -0.38, 0.035, 0.05);
  poly(ctx, lerpColor(ink, pale, 0.65), [[0.3, -0.36], [0.27, -0.47], [0.36, -0.38]]);
  poly(ctx, lerpColor(ink, pale, 0.65), [[0.44, -0.38], [0.51, -0.47], [0.49, -0.35]]);
  disc(ctx, spots, 0.24, -0.31, 0.075, 0.035, -0.3);
  shape(ctx, pale, [[0.24, -0.34], [0.38, -0.41], [0.5, -0.34], [0.56, -0.2], [0.5, -0.1], [0.4, -0.12], [0.26, -0.16]]);
  shape(ctx, spots, [[0.25, -0.34], [0.36, -0.4], [0.38, -0.27], [0.28, -0.2]]);
  disc(ctx, pink, 0.51, -0.14, 0.085, 0.065, 0.3);
  disc(ctx, ink, 0.53, -0.15, 0.014);
  disc(ctx, pale, 0.4, -0.29, 0.04);
  disc(ctx, ink, 0.41, -0.285, 0.022);
};

const barn: Cargo = (ctx, { red, pale, ink, gold }) => {
  const side = lerpColor(red, ink, 0.35);
  poly(ctx, side, [[0.12, 0.34], [0.12, -0.1], [0.52, -0.2], [0.52, 0.22]]);
  for (const t of [0.25, 0.5, 0.75]) line(ctx, lerpColor(side, ink, 0.3), 0.014, [[0.12 + t * 0.4, 0.34 - t * 0.12], [0.12 + t * 0.4, -0.1 - t * 0.1]], 'butt');
  poly(ctx, lerpColor(ink, pale, 0.18), [[-0.16, -0.5], [0.24, -0.58], [0.45, -0.42], [0.56, -0.18], [0.16, -0.08], [0.04, -0.34]]);
  poly(ctx, red, [[-0.46, 0.34], [-0.46, -0.1], [-0.36, -0.34], [-0.17, -0.48], [0.02, -0.34], [0.12, -0.1], [0.12, 0.34]]);
  line(ctx, pale, 0.045, [[-0.5, -0.06], [-0.37, -0.35], [-0.17, -0.5], [0.03, -0.35], [0.16, -0.06]]);
  rect(ctx, pale, -0.33, 0.02, 0.32, 0.32);
  rect(ctx, side, -0.3, 0.05, 0.26, 0.29);
  line(ctx, pale, 0.028, [[-0.3, 0.05], [-0.04, 0.34]], 'butt');
  line(ctx, pale, 0.028, [[-0.04, 0.05], [-0.3, 0.34]], 'butt');
  rect(ctx, pale, -0.25, -0.26, 0.16, 0.16, 0.08);
  rect(ctx, gold, -0.22, -0.23, 0.1, 0.13, 0.05);
};

const bathtub: Cargo = (ctx, paint, rand) => {
  const { pale, ink, metal, gold, blue } = paint;
  const look = dress(paint, blue, rand);
  // Bather who does not let this spoil the bath
  disc(ctx, look.skin, -0.2, -0.2, 0.115, 0.125);
  ctx.fillStyle = look.hair;
  ctx.beginPath();
  ctx.ellipse(-0.215, -0.24, 0.125, 0.11, -0.1, Math.PI * 0.86, Math.PI * 1.98);
  ctx.fill();
  disc(ctx, ink, -0.15, -0.2, 0.014, 0.018);
  line(ctx, look.skin, 0.06, [[0.02, -0.05], [0.12, -0.24]]);
  line(ctx, contrastingColor(blue, [gold, pale], 1.3), 0.045, [[0.09, -0.27], [0.17, -0.25]]);
  for (const [x, y, r] of [[-0.05, -0.08, 0.08], [0.08, -0.1, 0.09], [0.2, -0.07, 0.075], [0.3, -0.08, 0.06], [-0.34, -0.07, 0.06], [0.33, -0.24, 0.035], [0.24, -0.33, 0.025]]) disc(ctx, pale, x, y, r);
  const tub = contrastingColor(paint.blue, [lerpColor(pale, blue, 0.12), pale], 1);
  ctx.fillStyle = tub;
  ctx.beginPath();
  ctx.moveTo(-0.48, -0.06);
  ctx.bezierCurveTo(-0.44, 0.26, -0.34, 0.3, -0.2, 0.3);
  ctx.lineTo(0.2, 0.3);
  ctx.bezierCurveTo(0.36, 0.3, 0.42, 0.22, 0.45, -0.06);
  ctx.closePath();
  ctx.fill();
  shape(ctx, lerpColor(tub, ink, 0.18), [[-0.34, 0.2], [0, 0.25], [0.36, 0.18], [0.26, 0.295], [-0.2, 0.295]]);
  line(ctx, pale, 0.06, [[-0.48, -0.05], [0.46, -0.05]]);
  line(ctx, lerpColor(pale, ink, 0.3), 0.016, [[-0.46, -0.012], [0.44, -0.012]]);
  for (const x of [-0.26, 0.25]) curve(ctx, gold, 0.055, [[x, 0.28], [x + Math.sign(x) * 0.05, 0.34], [x + Math.sign(x) * 0.01, 0.4]]);
  curve(ctx, metal, 0.04, [[0.43, -0.06], [0.45, -0.25], [0.36, -0.27], [0.34, -0.2]]);
};

const bicycle: Cargo = (ctx, { ink, pale, red, wood }) => {
  const tyre = lerpColor(ink, pale, 0.08);
  for (const x of [-0.28, 0.28]) {
    disc(ctx, withAlpha(pale, 0.4), x, 0.12, 0.2);
    ctx.strokeStyle = pale;
    ctx.lineWidth = 0.012;
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI;
      ctx.moveTo(x - Math.cos(a) * 0.2, 0.12 - Math.sin(a) * 0.2);
      ctx.lineTo(x + Math.cos(a) * 0.2, 0.12 + Math.sin(a) * 0.2);
    }
    ctx.stroke();
    ctx.strokeStyle = tyre;
    ctx.lineWidth = 0.042;
    ctx.beginPath();
    ctx.arc(x, 0.12, 0.2, 0, TAU);
    ctx.stroke();
  }
  line(ctx, red, 0.042, [[-0.28, 0.12], [-0.13, -0.14], [0.19, -0.14], [-0.02, 0.13], [-0.28, 0.12]]);
  line(ctx, red, 0.042, [[-0.02, 0.13], [-0.16, -0.22]]);
  line(ctx, red, 0.042, [[0.28, 0.12], [0.18, -0.24]]);
  line(ctx, wood, 0.06, [[-0.24, -0.24], [-0.09, -0.24]]);
  curve(ctx, tyre, 0.036, [[0.18, -0.24], [0.2, -0.32], [0.32, -0.3], [0.3, -0.22]]);
  disc(ctx, pale, -0.02, 0.13, 0.035);
  poly(ctx, wood, [[0.23, -0.2], [0.44, -0.2], [0.41, -0.04], [0.26, -0.04]]);
};

const laundry: Cargo = (ctx, { red, gold, blue, pale, ink, wood }, rand) => {
  const [first, second] = rolls(rand, 2);
  const cloth = [red, gold, blue, pale];
  const at = (i: number) => cloth[Math.floor(first * 4 + i) % 4];
  curve(ctx, lerpColor(wood, pale, 0.3), 0.022, [[-0.68, -0.32], [-0.35, -0.18], [0, -0.22], [0.35, -0.3], [0.7, -0.16]]);
  // Shirt
  ctx.save();
  ctx.translate(-0.4, -0.18);
  ctx.rotate(0.2);
  poly(ctx, at(0), [[-0.13, -0.03], [0.13, -0.03], [0.25, 0.1], [0.17, 0.17], [0.12, 0.11], [0.15, 0.36], [-0.1, 0.34], [-0.11, 0.1], [-0.18, 0.15], [-0.25, 0.07]]);
  line(ctx, lerpColor(at(0), ink, 0.3), 0.018, [[0.01, 0], [0.02, 0.32]], 'butt');
  ctx.restore();
  // Trousers
  ctx.save();
  ctx.translate(0.02, -0.2);
  ctx.rotate(-0.12 - second * 0.15);
  poly(ctx, at(1), [[-0.11, -0.03], [0.11, -0.03], [0.17, 0.4], [0.05, 0.42], [0.0, 0.14], [-0.03, 0.42], [-0.15, 0.4]]);
  ctx.restore();
  // Two socks and a sheet
  for (const [x, turn] of [[0.24, 0.3], [0.33, 0.05]] as const) {
    ctx.save();
    ctx.translate(x, -0.26);
    ctx.rotate(-turn);
    line(ctx, at(2), 0.07, [[0, 0.02], [0, 0.16], [0.07, 0.2]]);
    line(ctx, at(3), 0.074, [[0, 0.03], [0, 0.045]], 'butt');
    ctx.restore();
  }
  shape(ctx, at(3), [[0.42, -0.3], [0.56, -0.25], [0.68, -0.18], [0.76, -0.02], [0.68, 0.12], [0.56, 0.06], [0.45, 0.1], [0.46, -0.1]]);
  for (const [x, y] of [[-0.5, -0.24], [-0.3, -0.18], [-0.07, -0.21], [0.1, -0.23], [0.44, -0.28], [0.64, -0.2]]) line(ctx, wood, 0.026, [[x, y - 0.04], [x, y + 0.03]]);
};

const granny: Cargo = (ctx, paint, rand) => {
  const { wood, pale, ink, red, gold, blue } = paint;
  const base = dress(paint, paint.metal, rand);
  const gown = contrastingColor(base.skin, [red, blue, ink], 1.7);
  const frame = lerpColor(wood, ink, 0.15);
  // Chair
  ctx.strokeStyle = frame;
  ctx.lineWidth = 0.05;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(0.02, -0.52, 0.98, Math.PI * 0.35, Math.PI * 0.66);
  ctx.stroke();
  for (const x of [-0.2, 0.2]) line(ctx, frame, 0.045, [[x, 0.08], [x * 1.25, 0.42]]);
  line(ctx, frame, 0.05, [[-0.22, 0.12], [-0.38, -0.44]]);
  for (const t of [0.35, 0.58, 0.78, 0.98]) line(ctx, frame, 0.035, [[-0.22 - t * 0.16, 0.12 - t * 0.56], [-0.13 - t * 0.16, 0.12 - t * 0.56]]);
  line(ctx, frame, 0.05, [[-0.14, 0.12], [-0.29, -0.44]]);
  // Legs under a long gown
  line(ctx, ink, 0.065, [[0.3, 0.4], [0.38, 0.4]]);
  shape(ctx, gown, [[-0.2, 0.1], [-0.06, -0.05], [0.18, -0.02], [0.33, 0.1], [0.38, 0.34], [0.2, 0.37], [0.1, 0.18], [-0.14, 0.18]]);
  shape(ctx, gown, [[-0.24, 0.1], [-0.24, -0.16], [-0.12, -0.24], [0.02, -0.16], [0.04, 0.1], [-0.1, 0.16]]);
  shape(ctx, contrastingColor(gown, [gold, pale], 1.4), [[-0.24, -0.02], [-0.25, -0.2], [-0.12, -0.27], [0.02, -0.18], [0.02, -0.04], [-0.1, -0.12]]);
  line(ctx, frame, 0.045, [[-0.2, 0.02], [0.2, 0.02], [0.2, 0.12]]);
  // Head with a bun and glasses
  disc(ctx, base.skin, -0.08, -0.36, 0.1, 0.108);
  disc(ctx, base.skin, 0.015, -0.34, 0.024, 0.02);
  const hair = contrastingColor(base.skin, [lerpColor(pale, ink, 0.14), pale, ink], 1.25);
  disc(ctx, hair, -0.17, -0.44, 0.065);
  ctx.fillStyle = hair;
  ctx.beginPath();
  ctx.moveTo(0.0, -0.43);
  ctx.bezierCurveTo(-0.01, -0.52, -0.2, -0.52, -0.2, -0.36);
  ctx.bezierCurveTo(-0.19, -0.28, -0.15, -0.28, -0.13, -0.33);
  ctx.bezierCurveTo(-0.12, -0.4, -0.06, -0.41, 0, -0.43);
  ctx.fill();
  ctx.strokeStyle = ink;
  ctx.lineWidth = 0.013;
  ctx.beginPath();
  ctx.arc(-0.035, -0.355, 0.032, 0, TAU);
  ctx.moveTo(-0.067, -0.355);
  ctx.lineTo(-0.13, -0.365);
  ctx.moveTo(-0.045, -0.29);
  ctx.quadraticCurveTo(-0.02, -0.275, 0.0, -0.29);
  ctx.stroke();
  // Knitting that she goes on with
  const wool = contrastingColor(gown, [blue, red, pale], 1.5);
  shape(ctx, wool, [[0.12, -0.08], [0.28, -0.08], [0.3, 0.12], [0.22, 0.2], [0.13, 0.12]]);
  for (const y of [-0.02, 0.05, 0.12]) line(ctx, lerpColor(wool, ink, 0.3), 0.014, [[0.14, y], [0.28, y]], 'butt');
  line(ctx, gown, 0.075, [[-0.08, -0.13], [0.0, 0.0], [0.12, -0.06]]);
  line(ctx, base.skin, 0.055, [[0.12, -0.06], [0.16, -0.08]]);
  line(ctx, pale, 0.02, [[0.08, -0.2], [0.24, -0.06]]);
  line(ctx, pale, 0.02, [[0.3, -0.2], [0.14, -0.06]]);
  curve(ctx, wool, 0.016, [[0.22, 0.19], [0.36, 0.24], [0.46, 0.12], [0.54, 0.2]]);
  disc(ctx, wool, 0.56, 0.22, 0.07);
};

const pig: Cargo = (ctx, { pink, ink, pale }) => {
  const shade = lerpColor(pink, ink, 0.2);
  for (const [x, dx, tone] of [[-0.16, -0.08, shade], [0.2, 0.08, shade], [-0.26, -0.12, pink], [0.1, 0.03, pink]] as const) {
    line(ctx, tone, 0.1, [[x, 0.12], [x + dx, 0.28]]);
    line(ctx, ink, 0.07, [[x + dx, 0.31], [x + dx, 0.32]]);
  }
  curve(ctx, pink, 0.03, [[-0.38, -0.06], [-0.48, -0.14], [-0.44, -0.22], [-0.38, -0.16], [-0.5, -0.06]]);
  shape(ctx, pink, [[-0.4, -0.02], [-0.24, -0.24], [0.08, -0.26], [0.32, -0.14], [0.3, 0.12], [0.06, 0.24], [-0.26, 0.2]]);
  disc(ctx, pink, 0.32, -0.08, 0.19, 0.18);
  poly(ctx, shade, [[0.2, -0.2], [0.16, -0.4], [0.33, -0.27]]);
  poly(ctx, shade, [[0.37, -0.25], [0.46, -0.38], [0.48, -0.18]]);
  disc(ctx, shade, 0.47, -0.03, 0.075, 0.085);
  for (const y of [-0.055, 0]) disc(ctx, ink, 0.485, y, 0.014, 0.018);
  disc(ctx, pale, 0.34, -0.14, 0.036);
  disc(ctx, ink, 0.35, -0.135, 0.02);
};

const hen: Cargo = (ctx, { pale, red, gold, ink }) => {
  const shade = lerpColor(pale, ink, 0.2);
  for (const x of [-0.04, 0.08]) line(ctx, gold, 0.03, [[x, 0.2], [x - 0.05, 0.36], [x + 0.04, 0.38]]);
  for (const [i, turn] of [-0.5, -0.15, 0.2].entries()) disc(ctx, i === 1 ? shade : pale, -0.32 - i * 0.02, -0.16 + i * 0.1, 0.2, 0.065, 0.7 + turn);
  shape(ctx, pale, [[-0.32, -0.02], [-0.1, -0.08], [0.1, -0.3], [0.28, -0.28], [0.3, 0], [0.16, 0.22], [-0.12, 0.24], [-0.3, 0.12]]);
  for (const [x, y] of [[0.16, -0.42], [0.23, -0.44], [0.29, -0.4]]) disc(ctx, red, x, y, 0.05, 0.06);
  disc(ctx, pale, 0.22, -0.31, 0.12);
  poly(ctx, gold, [[0.32, -0.36], [0.46, -0.29], [0.32, -0.25]]);
  disc(ctx, red, 0.33, -0.19, 0.035, 0.055);
  disc(ctx, ink, 0.26, -0.33, 0.022);
  shape(ctx, shade, [[-0.2, -0.02], [0.05, -0.08], [0.1, 0.04], [-0.06, 0.18], [-0.34, -0.2]]);
};

const sheep: Cargo = (ctx, { pale, ink }) => {
  const face = lerpColor(ink, pale, 0.1);
  for (const [x, dx] of [[-0.22, -0.1], [-0.1, -0.04], [0.1, 0.04], [0.2, 0.1]]) line(ctx, face, 0.06, [[x, 0.1], [x + dx, 0.32]]);
  for (const [x, y, r] of [[-0.28, 0, 0.15], [-0.18, -0.14, 0.16], [0.02, -0.18, 0.17], [0.18, -0.1, 0.15], [0.2, 0.06, 0.14], [0.02, 0.1, 0.18], [-0.18, 0.1, 0.15]]) disc(ctx, pale, x, y, r);
  curve(ctx, lerpColor(pale, ink, 0.28), 0.024, [[-0.24, -0.04], [-0.14, -0.1], [-0.06, 0], [-0.14, 0.05], [-0.17, 0]]);
  disc(ctx, face, 0.2, -0.22, 0.07, 0.03, -0.4);
  disc(ctx, face, 0.34, -0.14, 0.1, 0.135, -0.5);
  disc(ctx, pale, 0.25, -0.25, 0.08, 0.06);
  disc(ctx, pale, 0.36, -0.17, 0.028);
  disc(ctx, ink, 0.366, -0.166, 0.014);
};

const tractor: Cargo = (ctx, { red, ink, pale, gold, metal }) => {
  rect(ctx, metal, 0.24, -0.42, 0.045, 0.24);
  rect(ctx, red, -0.06, -0.2, 0.52, 0.25, 0.05);
  for (const x of [0.14, 0.22, 0.3]) line(ctx, lerpColor(red, ink, 0.4), 0.022, [[x, -0.12], [x, -0.02]], 'butt');
  rect(ctx, red, -0.36, -0.1, 0.36, 0.18, 0.04);
  line(ctx, ink, 0.035, [[-0.32, -0.1], [-0.28, -0.44]]);
  line(ctx, ink, 0.035, [[0.0, -0.18], [-0.02, -0.44]]);
  rect(ctx, red, -0.38, -0.49, 0.44, 0.07, 0.025);
  rect(ctx, withAlpha(pale, 0.55), -0.27, -0.42, 0.24, 0.24);
  for (const [x, y, r] of [[-0.2, 0.13, 0.25], [0.34, 0.2, 0.16]]) {
    disc(ctx, ink, x, y, r);
    ctx.strokeStyle = lerpColor(ink, pale, 0.3);
    ctx.lineWidth = 0.028;
    ctx.setLineDash([r * 0.22, r * 0.23]);
    ctx.beginPath();
    ctx.arc(x, y, r * 0.88, 0, TAU);
    ctx.stroke();
    ctx.setLineDash([]);
    disc(ctx, gold, x, y, r * 0.52);
    disc(ctx, ink, x, y, r * 0.16);
  }
  disc(ctx, gold, 0.45, -0.12, 0.04);
};

const bale: Cargo = (ctx, { hay, ink }) => {
  const dark = lerpColor(hay, ink, 0.35);
  shape(ctx, lerpColor(hay, ink, 0.16), [[-0.06, -0.33], [0.24, -0.33], [0.42, -0.14], [0.42, 0.16], [0.24, 0.33], [-0.06, 0.33]]);
  disc(ctx, hay, -0.1, 0, 0.3, 0.335);
  ctx.strokeStyle = dark;
  ctx.lineWidth = 0.028;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let i = 0; i <= 44; i++) {
    const [a, r] = [i * 0.4, 0.02 + i * 0.0058];
    ctx.lineTo(-0.1 + Math.cos(a) * r, Math.sin(a) * r * 1.1);
  }
  ctx.stroke();
  for (const [x, y, dx, dy] of [[-0.38, -0.2, -0.09, -0.05], [-0.36, 0.2, -0.1, 0.06], [0.36, -0.26, 0.09, -0.07], [0.38, 0.24, 0.08, 0.06]]) line(ctx, hay, 0.024, [[x, y], [x + dx, y + dy]]);
};

const umbrella: Cargo = (ctx, { red, pale, blue, wood }, rand) => {
  const main = rand() < 0.5 ? red : blue;
  curve(ctx, wood, 0.036, [[0, -0.3], [0, 0.2], [0.01, 0.34], [0.08, 0.38], [0.13, 0.31]]);
  for (const [i, x] of [-0.44, -0.22, 0, 0.22].entries()) {
    ctx.fillStyle = i % 2 ? pale : main;
    ctx.beginPath();
    ctx.moveTo(0, -0.42);
    ctx.quadraticCurveTo(x * 1.1, -0.36, x, 0);
    ctx.quadraticCurveTo(x + 0.11, -0.09, x + 0.22, 0);
    ctx.quadraticCurveTo((x + 0.22) * 1.1, -0.36, 0, -0.42);
    ctx.fill();
  }
  line(ctx, wood, 0.03, [[0, -0.42], [0, -0.49]]);
};

const churn: Cargo = (ctx, { metal, ink, pale }) => {
  const dark = lerpColor(metal, ink, 0.3);
  shape(ctx, metal, [[-0.2, 0.34], [-0.23, -0.02], [-0.12, -0.18], [0.12, -0.18], [0.23, -0.02], [0.2, 0.34], [0, 0.38]]);
  rect(ctx, metal, -0.12, -0.3, 0.24, 0.16);
  rect(ctx, dark, -0.16, -0.38, 0.32, 0.09, 0.03);
  for (const y of [0.02, 0.28]) line(ctx, dark, 0.03, [[-0.21, y], [0.21, y]], 'butt');
  line(ctx, pale, 0.04, [[-0.12, 0.08], [-0.11, 0.22]]);
  for (const s of [-1, 1]) curve(ctx, dark, 0.03, [[s * 0.14, -0.14], [s * 0.3, -0.12], [s * 0.24, 0.02]]);
  shape(ctx, pale, [[0.14, -0.42], [0.3, -0.46], [0.46, -0.38], [0.56, -0.44], [0.5, -0.3], [0.34, -0.34], [0.2, -0.32]]);
};

const scarecrow: Cargo = (ctx, { wood, hay, red, blue, ink, gold }) => {
  line(ctx, wood, 0.045, [[0, -0.2], [0.02, 0.48]]);
  line(ctx, wood, 0.04, [[-0.46, -0.1], [0.46, -0.14]]);
  for (const [x, s] of [[-0.44, -1], [0.44, 1]]) for (const d of [-0.05, 0, 0.05]) line(ctx, hay, 0.02, [[x, -0.12], [x + s * 0.1, -0.12 + d * 1.6]]);
  poly(ctx, red, [[-0.42, -0.18], [0.42, -0.21], [0.42, -0.05], [0.16, -0.03], [0.17, 0.22], [-0.15, 0.22], [-0.14, -0.02], [-0.42, -0.03]]);
  rect(ctx, gold, 0.02, 0.02, 0.1, 0.1);
  poly(ctx, blue, [[-0.14, 0.18], [0.16, 0.18], [0.2, 0.42], [0.06, 0.42], [0.02, 0.28], [-0.05, 0.42], [-0.18, 0.4]]);
  disc(ctx, hay, 0, -0.3, 0.125, 0.13);
  poly(ctx, ink, [[-0.24, -0.36], [0.24, -0.38], [0.1, -0.42], [0.05, -0.58], [-0.1, -0.56], [-0.11, -0.41]]);
  for (const x of [-0.045, 0.05]) disc(ctx, ink, x, -0.31, 0.018);
  curve(ctx, ink, 0.016, [[-0.06, -0.25], [0, -0.225], [0.06, -0.25]]);
};

const bed: Cargo = (ctx, paint, rand) => {
  const { wood, pale, blue, red, ink } = paint;
  const [side] = rolls(rand, 1);
  const quilt = side < 0.5 ? blue : red;
  const look = dress(paint, pale, rand);
  rect(ctx, wood, -0.52, -0.24, 0.07, 0.56, 0.025);
  rect(ctx, wood, 0.44, -0.08, 0.06, 0.4, 0.025);
  rect(ctx, wood, -0.48, 0.12, 0.95, 0.09);
  rect(ctx, pale, -0.45, 0.0, 0.9, 0.14, 0.04);
  rect(ctx, lerpColor(pale, blue, 0.22), -0.44, -0.12, 0.26, 0.13, 0.06);
  disc(ctx, look.skin, -0.27, -0.13, 0.1, 0.095);
  ctx.fillStyle = look.hair;
  ctx.beginPath();
  ctx.ellipse(-0.29, -0.155, 0.11, 0.095, -0.4, Math.PI * 0.75, Math.PI * 1.95);
  ctx.fill();
  ctx.strokeStyle = ink;
  ctx.lineWidth = 0.014;
  ctx.beginPath();
  ctx.arc(-0.23, -0.13, 0.02, 0.1 * Math.PI, 0.9 * Math.PI);
  ctx.stroke();
  ctx.fillStyle = quilt;
  ctx.beginPath();
  ctx.moveTo(-0.2, 0.15);
  ctx.bezierCurveTo(-0.22, -0.1, -0.1, -0.16, 0.06, -0.13);
  ctx.bezierCurveTo(0.24, -0.1, 0.4, -0.12, 0.45, 0.0);
  ctx.bezierCurveTo(0.5, 0.1, 0.62, 0.02, 0.6, 0.18);
  ctx.lineTo(0.44, 0.2);
  ctx.closePath();
  ctx.fill();
  for (const [x, y] of [[-0.08, 0], [0.06, 0.06], [0.18, -0.02], [0.32, 0.05]]) rect(ctx, pale, x - 0.035, y - 0.035, 0.07, 0.07, 0.01);
};

const barrow: Cargo = (ctx, { leaf, ink, wood, metal, red, gold }) => {
  for (const [x, y, r, tone] of [[-0.12, -0.16, 0.11, gold], [0.02, -0.2, 0.12, red], [0.15, -0.16, 0.1, gold]] as const) disc(ctx, tone, x, y, r, r * 0.9);
  poly(ctx, leaf, [[-0.34, -0.14], [0.32, -0.14], [0.2, 0.12], [-0.18, 0.12]]);
  line(ctx, lerpColor(leaf, ink, 0.35), 0.03, [[-0.35, -0.14], [0.33, -0.14]]);
  line(ctx, wood, 0.045, [[-0.58, -0.1], [-0.14, 0.13], [0.3, 0.2]]);
  line(ctx, wood, 0.045, [[-0.12, 0.13], [-0.18, 0.32]]);
  disc(ctx, ink, 0.32, 0.2, 0.13);
  disc(ctx, metal, 0.32, 0.2, 0.06);
};

const mailbox: Cargo = (ctx, { wood, blue, red, pale, ink }) => {
  line(ctx, wood, 0.07, [[-0.04, 0.02], [-0.1, 0.46]]);
  rect(ctx, blue, -0.28, -0.24, 0.52, 0.27, [0.13, 0.13, 0.02, 0.02]);
  rect(ctx, lerpColor(blue, ink, 0.35), 0.1, -0.24, 0.15, 0.27, [0.07, 0.07, 0.02, 0.02]);
  line(ctx, red, 0.035, [[-0.12, -0.1], [-0.12, -0.36]]);
  rect(ctx, red, -0.12, -0.38, 0.13, 0.08);
  for (const [x, y, turn] of [[0.38, -0.2, 0.4], [0.5, -0.02, -0.5], [0.36, 0.16, 0.9]]) place(ctx, x, y, 1, () => {
    rect(ctx, pale, -0.08, -0.055, 0.16, 0.11, 0.01);
    line(ctx, lerpColor(pale, ink, 0.45), 0.014, [[-0.075, -0.05], [0, 0.012], [0.075, -0.05]]);
  }, turn);
};

const teapot: Cargo = (ctx, { red, pale, gold, ink }) => {
  curve(ctx, red, 0.05, [[-0.26, -0.06], [-0.46, -0.1], [-0.42, 0.14], [-0.22, 0.14]]);
  poly(ctx, red, [[0.2, 0.06], [0.38, -0.2], [0.48, -0.18], [0.3, 0.18]]);
  disc(ctx, red, 0, 0.05, 0.3, 0.25);
  line(ctx, lerpColor(red, ink, 0.4), 0.03, [[-0.17, -0.15], [0.17, -0.15]]);
  disc(ctx, red, 0, -0.16, 0.17, 0.07);
  disc(ctx, gold, 0, -0.26, 0.045);
  for (const x of [-0.14, 0, 0.14]) disc(ctx, pale, x, 0.05, 0.038);
  for (const [x, y, r] of [[0.52, -0.24, 0.03], [0.58, -0.32, 0.04], [0.55, -0.44, 0.05]]) disc(ctx, pale, x, y, r);
};

/** Shown on big funnels first; the grandmother has a place of her own. */
const CARGO: readonly { draw: Cargo; size: number }[] = [
  { draw: cow, size: 1.15 },
  { draw: barn, size: 1.45 },
  { draw: bathtub, size: 1.15 },
  { draw: bicycle, size: 1.05 },
  { draw: laundry, size: 1.2 },
  { draw: pig, size: 0.9 },
  { draw: tractor, size: 1.2 },
  { draw: hen, size: 0.72 },
  { draw: sheep, size: 0.95 },
  { draw: umbrella, size: 0.85 },
  { draw: scarecrow, size: 1.05 },
  { draw: bed, size: 1.2 },
  { draw: bale, size: 0.8 },
  { draw: barrow, size: 0.95 },
  { draw: churn, size: 0.72 },
  { draw: mailbox, size: 0.8 },
  { draw: teapot, size: 0.72 },
];

// ── Farm ────────────────────────────────────────────────────────────────────

/** Broadleaf tree or poplar, 1 tall, foot on (0, 0); `lean` is how far the wind pushes it. */
function tree(ctx: Ctx, trunk: string, leaf: string, light: string, lean: number, tall: boolean) {
  const at = (h: number): Dot => [lean * h * h * 0.75, -h * (1 - Math.abs(lean) * 0.16 * h)];
  curve(ctx, trunk, 0.075, [at(0), at(0.25), at(0.5)]);
  const blobs: readonly (readonly [number, number, number])[] = tall
    ? [[0.34, 0, 0.13], [0.52, 0, 0.15], [0.7, 0, 0.13], [0.86, 0, 0.09]]
    : [[0.5, -0.2, 0.17], [0.5, 0.2, 0.17], [0.7, -0.1, 0.2], [0.72, 0.15, 0.17], [0.86, 0.04, 0.14]];
  for (const [h, dx, r] of blobs) {
    const [x, y] = at(h);
    disc(ctx, leaf, x + dx, y, r * (1 + Math.abs(lean) * 0.35), r, Math.atan2(-1, lean * 1.5) + Math.PI / 2);
  }
  for (const [h, dx, r] of blobs.slice(-2)) {
    const [x, y] = at(h);
    disc(ctx, light, x + dx - r * 0.25, y - r * 0.25, r * 0.55, r * 0.42);
  }
}

function farmhouse(ctx: Ctx, wall: string, roof: string, ink: string, lamp: string) {
  rect(ctx, lerpColor(roof, ink, 0.3), 0.2, -0.82, 0.1, 0.26);
  rect(ctx, wall, -0.42, -0.42, 0.84, 0.42);
  poly(ctx, roof, [[-0.52, -0.4], [-0.32, -0.74], [0.32, -0.74], [0.52, -0.4]]);
  for (const x of [-0.27, 0.27]) {
    rect(ctx, lamp, x - 0.085, -0.31, 0.17, 0.16);
    line(ctx, wall, 0.022, [[x, -0.31], [x, -0.15]], 'butt');
  }
  rect(ctx, lerpColor(roof, ink, 0.35), -0.08, -0.28, 0.16, 0.28);
}

/** Tapered stroke through points, widest in the middle. */
function wisp(ctx: Ctx, color: string, width: number, points: readonly Dot[]) {
  const last = points.length - 1;
  if (last < 2) return;
  const left: Dot[] = [];
  const right: Dot[] = [];
  for (const [i, [x, y]] of points.entries()) {
    const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(last, i + 1)]];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const long = Math.hypot(dx, dy) || 1;
    const half = Math.sin((i / last) * Math.PI) ** 0.7 * width * 0.5;
    left.push([x - (dy / long) * half, y + (dx / long) * half]);
    right.push([x + (dy / long) * half, y - (dx / long) * half]);
  }
  poly(ctx, color, [...left, ...right.reverse()]);
}

interface Funnel {
  x: number;
  y: number;
  tall: number;
  /** 0 far away, 1 close. */
  depth: number;
  row: number;
  hero: boolean;
  own: Rand;
}

// scheme-mode: semantic — sky, fields, winds and cargo are all mixed from the palette
export const tornadoFarmSpirals: PatternGenerator = {
  name: 'tornado-farm-spirals',
  displayName: 'Tornado Farm Spirals',
  description:
    'Friendly smiling tornadoes wander over farmland and carry cows, barns, bathtubs, bicycles, laundry and a calm grandmother in a rocking chair round in their spirals, past bent trees and torn fences.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stormSize = getParam(options, paramDefs, 'stormSize');
    const winding = getParam(options, paramDefs, 'winding');
    const cargo = getParam(options, paramDefs, 'cargo');
    const granularity = getParam(options, paramDefs, 'granularity');
    const plan = forkRand(rand);
    const funnelAt = forkPlaces(rand);
    const fieldAt = forkPlaces(rand);
    const farmAt = forkPlaces(rand);
    const skyAt = forkPlaces(rand);

    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    const unit = short / Math.min(granularity, Math.max(1, short / 42));

    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue } = tones;
    const one = pool[0];
    const tint = (share: number) => lerpColor(bg, one, share);
    const paint: Paint = {
      ...tones,
      red: rich ? hue(8) : one,
      gold: rich ? hue(45) : tint(0.5),
      blue: rich ? hue(212) : tint(0.75),
      leaf: rich ? lerpColor(hue(130), ink, night ? 0.35 : 0.1) : tint(0.6),
      wood: rich ? lerpColor(relight(hue(28), 42), ink, 0.1) : lerpColor(one, ink, 0.2),
      metal: rich ? lerpColor(relight(hue(212), 66, 24), pale, 0.15) : tint(0.35),
      pink: rich ? lerpColor(relight(hue(8), 74), pale, 0.15) : tint(0.28),
      hay: rich ? lerpColor(hue(45), pale, 0.2) : tint(0.3),
    };
    const { wood, leaf, hay } = paint;

    // Higher granularity looks from higher up: more land, and more winds on it
    const horizon = height * mix(0.62, 0.2, clamp((granularity - 1) / 2.4, 0, 1));
    const deep = height - horizon;

    // ── Sky
    const skyHigh = rich ? (night ? lerpColor(bg, hue(225), 0.3) : lerpColor(relight(hue(205), 70, 40), pale, 0.12)) : night ? bg : tint(0.2);
    const skyLow = rich ? (night ? lerpColor(bg, hue(28), 0.5) : lerpColor(relight(hue(38), 82), pale, 0.45)) : tint(night ? 0.24 : 0.05);
    const steps = 7;
    for (let i = 0; i < steps; i++) {
      ctx.fillStyle = lerpColor(skyHigh, skyLow, i / (steps - 1));
      ctx.beginPath();
      const y = (i / steps) * horizon;
      const [phase, swell] = rolls(skyAt(i, 1), 2);
      const wave = (x: number) => (i === 0 ? -1 : y + Math.sin((x / unit) * (2.4 + swell * 2) + phase * TAU) * unit * 0.018);
      for (let x = 0; x < width; x += Math.max(6, width / 60)) ctx.lineTo(x, wave(x));
      ctx.lineTo(width, wave(width));
      ctx.lineTo(width, horizon + 1);
      ctx.lineTo(0, horizon + 1);
      ctx.fill();
    }
    // Curly gusts and long clouds
    const gust = lerpColor(skyHigh, pale, night ? 0.24 : 0.6);
    const pitch = unit * 0.52;
    for (let row = 0; row * unit * 0.24 < horizon; row++) {
      for (let col = -1; col * pitch < width + pitch; col++) {
        const [a, b, kind, size, flip] = rolls(skyAt(col, row, 2), 5);
        const [x, y, s] = [(col + a * 0.7 + (row % 2) * 0.5) * pitch, (row + 0.1 + b * 0.5) * unit * 0.24, unit * (0.09 + size * 0.07)];
        if (y > horizon - unit * 0.06) continue;
        if (kind < 0.5) {
          const curl: Dot[] = [];
          for (let i = 0; i <= 26; i++) {
            const t = i / 26;
            if (t < 0.35) curl.push([-2.1 + (t / 0.35) * 2.1, 0.5 - Math.sin((t / 0.35) * 2.6) * 0.1]);
            else {
              const [angle, r] = [Math.PI / 2 - ((t - 0.35) / 0.65) * TAU * 1.25, 0.5 * (1 - ((t - 0.35) / 0.65) * 0.78)];
              curl.push([Math.cos(angle) * r, Math.sin(angle) * r]);
            }
          }
          place(ctx, x, y, s, () => wisp(ctx, gust, 0.15, curl), 0, flip < 0.5 ? 1 : -1);
        } else if (kind < 0.8) {
          ctx.fillStyle = withAlpha(gust, 0.8);
          ctx.beginPath();
          for (const [dx, dy, r] of [[-0.9, 0, 0.26], [-0.35, -0.14, 0.4], [0.35, -0.08, 0.34], [0.95, 0.02, 0.24]]) ctx.ellipse(x + dx * s, y + dy * s, r * s * 1.5, r * s * 0.7, 0, 0, TAU);
          ctx.fill();
        }
      }
    }

    // ── Land: far hills, then fields that run towards one vanishing point
    const farLand = rich ? lerpColor(leaf, skyLow, 0.5) : tint(night ? 0.3 : 0.26);
    ctx.fillStyle = farLand;
    ctx.beginPath();
    ctx.moveTo(0, horizon + 2);
    const roll = plan() * TAU;
    for (let x = 0; x <= width + 4; x += 4) ctx.lineTo(x, horizon - unit * (0.03 + 0.028 * Math.sin((x / unit) * 3.1 + roll) + 0.014 * Math.sin((x / unit) * 7.3 + roll * 2)));
    ctx.lineTo(width, horizon + 2);
    ctx.fill();

    const crops = rich
      ? [leaf, lerpColor(leaf, hue(50), 0.45), lerpColor(hay, ink, night ? 0.4 : 0.05), lerpColor(wood, hue(20), 0.35), lerpColor(leaf, ink, 0.25), lerpColor(hue(85), ink, night ? 0.5 : 0.12)].map((color) => (night ? lerpColor(color, bg, 0.3) : lerpColor(color, pale, 0.1)))
      : [tint(0.42), tint(0.24), tint(0.52), tint(0.33)];
    const vanish = width * (0.3 + plan() * 0.4);
    const project = (across: number, z: number): Dot => [vanish + (across * unit * (0.16 + z * 1.05)), horizon + deep * z];
    const bandCount = Math.max(4, Math.round(3.4 + deep / unit / 0.24));
    const edge = (i: number) => (i / bandCount) ** 1.6;
    ctx.fillStyle = crops[0];
    ctx.fillRect(0, horizon, width, deep + 1);
    for (let band = 0; band < bandCount; band++) {
      const [z0, z1] = [edge(band), edge(band + 1)];
      const wide = 0.95;
      const reachBand = Math.max(vanish, width - vanish) / (unit * (0.16 + z0 * 1.05)) / wide;
      const span = Math.min(60, Math.ceil(reachBand) + 1);
      const [shift] = rolls(fieldAt(band, 9999), 1);
      for (let i = -span; i <= span; i++) {
        const [tone, kind] = rolls(fieldAt(band, i), 2);
        const [from, to] = [(i + shift) * wide, (i + 1 + shift) * wide];
        const corners = [project(from, z0), project(to, z0), project(to, z1), project(from, z1)];
        if (corners[2][0] < 0 && corners[1][0] < 0) continue;
        if (corners[3][0] > width && corners[0][0] > width) continue;
        const color = crops[(Math.floor(tone * crops.length) + band + (i & 1)) % crops.length];
        poly(ctx, color, corners);
        const furrow = lerpColor(color, contrastRatio(color, ink) > 3 ? ink : pale, night ? 0.22 : 0.2);
        ctx.strokeStyle = furrow;
        ctx.lineWidth = Math.max(1, unit * 0.007 * (0.4 + z1));
        ctx.lineCap = 'butt';
        ctx.beginPath();
        if (kind < 0.62) {
          const rows = 9;
          for (let r = 1; r < rows; r++) {
            const at = mix(from, to, r / rows);
            ctx.moveTo(...project(at, z0));
            ctx.lineTo(...project(at, z1));
          }
          ctx.stroke();
        } else if (kind < 0.86 && unit > 90) {
          // Cabbages or stooks in rows
          ctx.fillStyle = furrow;
          for (let r = 0; r < 3; r++) {
            const z = mix(z0, z1, (r + 0.6) / 3);
            for (let k = 0; k < 9; k++) {
              const [px, py] = project(mix(from, to, (k + 0.5 + (r % 2) * 0.3) / 9.4), z);
              const s = unit * 0.022 * (0.2 + z);
              ctx.moveTo(px + s, py);
              ctx.ellipse(px, py, s, s * 0.6, 0, 0, TAU);
            }
          }
          ctx.fill();
        }
        line(ctx, lerpColor(color, ink, night ? 0.35 : 0.28), Math.max(1, unit * 0.012 * (0.3 + z1)), [corners[0], corners[3], corners[2]], 'butt');
      }
    }

    // ── Where the winds stand
    const rowCount = Math.max(4, Math.round((deep / unit) * 2.1));
    const tiers = granularity < 1.6 ? [0.12, 0.42, 0.86] : Array.from({ length: rowCount }, (_, i) => 0.08 + (i / (rowCount - 1)) * 0.84);
    const funnels: Funnel[] = [];
    const slide = plan();
    const last = tiers.length - 1;
    // From the front to the back, so that the ones behind can look for a gap
    for (let row = last; row >= 0; row--) {
      const z = tiers[row];
      const depth = row / last;
      const tall = unit * stormSize * (granularity < 1.6 ? [0.24, 0.5, 0.84][row] : mix(0.34, 0.7, depth));
      const step = tall * (row === last ? 1.28 : granularity < 1.6 ? [1.9, 1.7][row] : 1.35);
      const count = Math.ceil(width / step) + 1;
      const start = ((slide + row * 0.5) % 1) * step - step * 0.5;
      for (let i = 0; i <= count; i++) {
        const own = funnelAt(row, i);
        const [dx, dy, size] = rolls(own, 3);
        const y = horizon + deep * z + (dy - 0.5) * unit * (granularity < 1.6 ? 0.05 : 0.16);
        const high = Math.min(tall * (0.9 + size * 0.2), y * 0.96);
        const crowding = (x: number) =>
          funnels.reduce((sum, other) => {
            const free = (high + other.tall) * 0.33;
            return other.row === row || y - high > other.y ? sum : sum + Math.max(0, 1 - Math.abs(other.x - x) / free) * (y > other.y - other.tall * 0.95 ? 1 : 0.4);
          }, 0);
        const from = start + (i + (dx - 0.5) * 0.4) * step;
        const spots = row === last ? [from] : [0, 0.16, -0.16, 0.32, -0.32].map((move) => from + move * step);
        const x = spots.reduce((best, spot) => (crowding(spot) < crowding(best) - 0.05 ? spot : best));
        if (x < -tall * 0.3 || x > width + tall * 0.3 || crowding(x) > (granularity < 1.6 ? 0.5 : 0.8)) continue;
        funnels.push({ x, y, tall: high, depth, row, hero: row === last, own });
      }
    }
    // One of the biggest carries the grandmother
    const seats = funnels.filter(({ hero, x, tall }) => hero && x > tall * 0.3 && x < width - tall * 0.3);
    const best = (seats.length > 0 ? seats : funnels).reduce((a, b) => (Math.abs(b.x - width / 2) < Math.abs(a.x - width / 2) ? b : a), seats[0] ?? funnels[0]);

    // ── Farms, trees and fences between them
    interface Prop {
      y: number;
      draw: () => void;
    }
    const props: Prop[] = [];
    const pushed = (x: number, y: number) => {
      let lean = 0;
      for (const funnel of funnels) {
        const far = (x - funnel.x) / (funnel.tall * 0.6);
        const level = (y - funnel.y) / (funnel.tall * 0.35);
        const force = Math.exp(-(far * far + level * level));
        lean += Math.sign(far || 1) * force * 1.1;
      }
      return clamp(lean + 0.14, -0.95, 0.95);
    };
    const clear = (x: number, y: number, room: number) => funnels.every((funnel) => Math.abs(x - funnel.x) > funnel.tall * 0.13 + room || Math.abs(y - funnel.y) > unit * 0.06 + room);
    const bark = lerpColor(wood, ink, 0.3);
    const foliage = rich ? lerpColor(leaf, ink, night ? 0.1 : 0.32) : lerpColor(one, ink, 0.1);
    const shine = rich ? lerpColor(leaf, hue(60), 0.3) : tint(0.7);
    for (let row = 0; row < bandCount; row++) {
      const z = mix(edge(row), edge(row + 1), 0.35);
      const size = unit * (0.05 + z * 0.17);
      const step = size * 1.7;
      const y = horizon + deep * z;
      for (let i = -1; i * step < width + step; i++) {
        const [dx, kind, tall, tone] = rolls(farmAt(row, i), 4);
        const x = (i + dx * 0.8) * step;
        if (size < 7 || !clear(x, y, size * 0.5)) continue;
        if (kind < 0.42) {
          const lean = pushed(x, y);
          props.push({ y, draw: () => place(ctx, x, y, size * (0.85 + tall * 0.5), () => tree(ctx, bark, foliage, shine, lean, tone < 0.4)) });
        } else if (kind < 0.5 && z > 0.02) {
          const roof = rich ? pick([paint.red, paint.blue, paint.wood], tone) : one;
          props.push({ y, draw: () => place(ctx, x, y, size * 1.3, () => farmhouse(ctx, night ? lerpColor(pale, bg, 0.2) : pale, roof, ink, rich ? hue(48) : pale)) });
        }
      }
    }
    const rail = lerpColor(pale, wood, rich ? 0.12 : 0);
    for (let row = 1; row < bandCount; row += 2) {
      const z = edge(row) + 0.012;
      const y = horizon + deep * z;
      const size = unit * (0.02 + z * 0.09);
      if (size < 5) continue;
      props.push({
        y: y + 0.5,
        draw: () => {
          const step = size * 1.25;
          for (let i = -1; i * step < width + step; i++) {
            const [gap, tilt] = rolls(farmAt(row, i, 7), 2);
            const [x, next] = [i * step, (i + 1) * step];
            const near = funnels.reduce((force, funnel) => Math.max(force, 1 - Math.hypot(x - funnel.x, (y - funnel.y) * 2) / (funnel.tall * 0.4)), 0);
            const block = Math.floor(i / 9);
            if (farmAt(row, block, 8)() < 0.45) continue;
            if (near > 0.45) continue;
            const lean = (tilt - 0.5) * near * 2.4;
            line(ctx, rail, size * 0.15, [[x, y], [x + lean * size, y - size * 0.8]], 'butt');
            if (near > 0.2 && gap < 0.55) {
              line(ctx, rail, size * 0.11, [[x, y - size * 0.6], [x + step * 0.5, y - size * (0.1 + tilt * 1.1)]], 'butt');
              continue;
            }
            for (const h of [0.28, 0.6]) line(ctx, rail, size * 0.11, [[x, y - size * h], [next, y - size * h]], 'butt');
          }
        },
      });
    }

    // ── One wind
    const winds = rich
      ? [hue(212), hue(265), hue(175), lerpColor(ink, pale, 0.4), hue(330)].map((color) => (night ? relight(color, 62) : relight(color, 48, 46)))
      : [one, lerpColor(one, ink, 0.15)];
    const shuffled = plan();
    const drawFunnel = (funnel: Funnel, index: number) => {
      const { x, y, tall, own, hero, depth } = funnel;
      const [sway, phase, swirl, wide, look, deal] = rolls(own, 6);
      const loads = forkRand(own);
      const far = granularity < 1.6 && funnel.row === 0;
      const haze = rich || night ? (1 - depth) * 0.3 : 0;
      const wind = lerpColor(winds[(index + Math.floor(shuffled * winds.length)) % winds.length], skyLow, haze);
      const dark = lerpColor(wind, rich ? ink : night ? bg : ink, rich ? 0.45 : night ? 0.72 : 0.1);
      const light = lerpColor(wind, rich ? pale : night ? pale : bg, rich ? 0.45 : night ? 0.25 : 0.72);
      const white = rich ? lerpColor(wind, pale, 0.8) : night ? pale : lerpColor(bg, pale, 0.5);
      const outline = rich ? lerpColor(dark, ink, 0.65) : bg;
      const contour = flatten(paint, outline);
      const spin = swirl < 0.5 ? 1 : -1;
      const bend = (sway - 0.5) * 0.34;
      const axis = (s: number) => x + tall * (bend * Math.sin(s * Math.PI * 1.15) + 0.035 * Math.sin(s * 9 + phase * TAU) * (1 - s * 0.5));
      const radius = (s: number) => tall * (0.022 + (0.24 + wide * 0.07) * s ** 1.25 + 0.04 * s);
      const level = (s: number) => y - s * tall * 0.94;
      const FLAT = 0.2;
      const on = (s: number, angle: number, out = 1): Dot => [axis(s) + Math.cos(angle) * radius(s) * out, level(s) + Math.sin(angle) * radius(s) * out * FLAT + Math.cos(angle) * radius(s) * 0.07 * spin];
      const detail = tall > 60;

      // Track that it left, and dust
      const soil = rich ? lerpColor(hay, wood, 0.35) : night ? tint(0.5) : tint(0.12);
      if (detail) {
        const track: Dot[] = [];
        for (let i = 0; i <= 60; i++) {
          const t = i / 60;
          track.push([x - spin * t * tall * 0.75 + Math.cos(t * 26) * tall * 0.045 * (1 - t * 0.4), y + tall * (0.012 + t * 0.05) + Math.sin(t * 26) * tall * 0.02]);
        }
        curve(ctx, withAlpha(soil, 0.85), Math.max(1.2, tall * 0.011), track);
      }
      disc(ctx, withAlpha(ink, 0.22), x, y + tall * 0.01, tall * 0.17, tall * 0.035);

      // Wind that passes behind
      const strands = Math.round(winding * 0.8);
      const strand = (i: number, front: boolean, color: string, broad: number) => {
        const [at, turn, out] = rolls(funnelAt(funnel.row, index, i, 40), 3);
        const s0 = 0.08 + ((i + at * 0.6) / strands) * 0.86;
        const from = turn * TAU;
        const length = Math.PI * (1.5 + out);
        let piece: Dot[] = [];
        const flush = () => {
          wisp(ctx, color, Math.max(1, tall * broad), piece);
          piece = [];
        };
        for (let k = 0; k <= 40; k++) {
          const t = k / 40;
          const angle = from + spin * t * length;
          const inFront = Math.sin(angle) >= 0;
          if (inFront === front) piece.push(on(clamp(s0 + t * 0.05, 0, 1), angle, 1.1 + out * 0.12 + t * 0.16));
          else flush();
        }
        flush();
      };
      if (detail) for (let i = 0; i < strands; i++) strand(i, false, withAlpha(dark, 0.8), 0.013);

      // Cargo: where it is in its turn decides its tilt, its size and what covers it
      interface Load {
        s: number;
        angle: number;
        out: number;
        kind: { draw: Cargo; size: number };
        tilt: number;
        own: Rand;
      }
      const slots = hero ? 9 : 6;
      const cargoStart = Math.floor(deal * CARGO.length);
      const riding: Load[] = [];
      for (let i = 0; i < slots; i++) {
        const [keep, turn, out, tilt] = rolls(loads, 4);
        const seat = forkRand(loads);
        const s = 0.24 + ((i + 0.5) / slots) * 0.74;
        const special = funnel === best && i === 4;
        if (far || (!special && keep > cargo * 1.05)) continue;
        // Alternate sides, so that heavy things balance
        const side = i % 2 ? 1 : -1;
        const front = special || i % 3 !== 1;
        const reachOut = front ? 0.72 + turn * 0.55 : 1.0 + turn * 0.3;
        const angle = Math.acos(clamp((side * reachOut) / 1.35, -1, 1)) * (front ? 1 : -1);
        riding.push({ s: special ? 0.4 : s, angle: special ? Math.PI * (swirl < 0.5 ? 0.42 : 0.58) : angle, out: (front ? 1.2 + out * 0.2 : 1.4) + (1 - s) * 0.5, kind: special ? { draw: granny, size: 1.75 } : CARGO[(cargoStart + i * 5 + index * 3) % CARGO.length], tilt: special ? -0.06 : (tilt - 0.5) * 0.5, own: seat });
      }
      const loadSize = (load: Load) => tall * (hero ? 0.165 : 0.19) * load.kind.size * (load.angle > 0 ? 1.08 : 0.92) * (0.82 + load.s * 0.3);
      const drawLoad = (load: Load) => {
        const [px, py] = on(load.s, load.angle, load.out);
        const size = Math.max(loadSize(load), 9);
        const [mark] = rolls(load.own, 1);
        const again = forkPlaces(() => mark);
        const thick = 0.028;
        place(ctx, px, py, size, () => {
          if (load.kind.draw === granny) {
            // The wind makes her a cushion
            for (const [dx, dy, r] of [[-0.42, 0.36, 0.2], [-0.16, 0.42, 0.26], [0.16, 0.44, 0.27], [0.44, 0.36, 0.2]]) disc(ctx, outline, dx, dy, r + 0.03, r * 0.72 + 0.03);
            for (const [dx, dy, r] of [[-0.42, 0.36, 0.2], [-0.16, 0.42, 0.26], [0.16, 0.44, 0.27], [0.44, 0.36, 0.2]]) disc(ctx, white, dx, dy, r, r * 0.72);
          }
          if (size > 13) {
            for (const [dx, dy] of AROUND) {
              ctx.save();
              ctx.translate(dx * thick, dy * thick);
              load.kind.draw(ctx, contour, again(1));
              ctx.restore();
            }
          }
          load.kind.draw(ctx, paint, again(1));
        }, load.tilt + Math.cos(load.angle) * 0.42 * spin * (load.kind.draw === granny ? 0.25 : 1), load.tilt * spin > 0 ? -1 : 1);
      };
      for (const load of riding) if (load.angle < 0) drawLoad(load);

      // The body: a dark inside, then bands that wind round the front
      const bands = far ? Math.max(5, Math.round(winding * 0.6)) : winding;
      const edges: Dot[] = [];
      for (let i = 0; i <= 28; i++) edges.push(on(i / 28, Math.PI));
      const right: Dot[] = [];
      for (let i = 0; i <= 28; i++) right.push(on(i / 28, 0));
      const rim: Dot[] = [];
      for (let i = 0; i <= 24; i++) rim.push(on(1, Math.PI + (i / 24) * TAU));
      poly(ctx, dark, [...edges, ...[...right].reverse()]);
      poly(ctx, dark, rim);
      // Spiral down into the mouth
      const mouth: Dot[] = [];
      for (let i = 0; i <= 90; i++) mouth.push(on(1 - i * 0.0004, spin * i * 0.21 + phase * TAU, 0.95 - (i / 90) * 0.85));
      curve(ctx, light, Math.max(1, tall * 0.008), mouth.filter((_, i) => i % 2 === 0));
      for (let i = 0; i < bands; i++) {
        const [s0, s1] = [(i + 0.12) / bands, (i + 0.86) / bands];
        const color = [wind, light, wind, white][(i + Math.floor(look * 4)) % 4];
        const lower: Dot[] = [];
        const upper: Dot[] = [];
        for (let k = 0; k <= 18; k++) {
          const angle = (k / 18) * Math.PI;
          // The bands rise as they go round
          const climb = ((spin > 0 ? k / 18 : 1 - k / 18) - 0.5) * (0.55 / bands);
          lower.push(on(clamp(s0 + climb, 0, 1), angle, 1.03));
          upper.push(on(clamp(s1 + climb, 0, 1), angle, 1.03));
        }
        poly(ctx, color, [...lower, ...upper.reverse()]);
        if (detail && bands < 13) {
          const streak: Dot[] = [];
          for (let k = 3; k <= 14; k++) streak.push(on(clamp(mix(s0, s1, 0.5) + ((spin > 0 ? k / 18 : 1 - k / 18) - 0.5) * (0.55 / bands), 0, 1), (k / 18) * Math.PI, 1.03));
          wisp(ctx, withAlpha(color === white ? wind : white, 0.55), tall * 0.006, streak);
        }
      }
      // Shade on the far side of the light
      poly(ctx, withAlpha(dark, rich ? 0.26 : 0.14), [...right.keys()].map((i) => on(i / 28, 0, 1.03)).concat([...right.keys()].reverse().map((i) => on(i / 28, Math.PI * 0.3, 1.03))));
      ctx.strokeStyle = white;
      ctx.lineWidth = Math.max(1, tall * 0.012);
      ctx.beginPath();
      for (const [px, py] of rim) ctx.lineTo(px, py);
      ctx.closePath();
      ctx.stroke();

      if (detail) for (let i = 0; i < strands; i += 2) strand(i, true, withAlpha(white, 0.9), 0.014);

      // A friendly face
      if (tall > 46) {
        const [fx, fy] = on(0.78, Math.PI / 2);
        const face = radius(0.78) * 0.9;
        place(ctx, fx + bend * tall * 0.1, fy, face, () => {
          ctx.fillStyle = withAlpha(wind, 1);
          ctx.beginPath();
          ctx.ellipse(0, 0.02, 0.62, 0.42, 0, 0, TAU);
          ctx.fill();
          for (const dx of [-0.27, 0.27]) {
            disc(ctx, pale, dx, -0.08, 0.15, 0.18);
            disc(ctx, ink, dx + 0.035 * spin, -0.055, 0.085, 0.11);
            disc(ctx, pale, dx + 0.035 * spin + 0.03, -0.1, 0.03);
            disc(ctx, withAlpha(rich ? hue(5) : night ? bg : pale, 0.6), dx * 1.65, 0.14, 0.1, 0.065);
          }
          ctx.strokeStyle = contrastingColor(wind, [ink, pale], 2);
          ctx.lineWidth = 0.055;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.arc(0, 0.08, 0.15, 0.15 * Math.PI, 0.85 * Math.PI);
          ctx.stroke();
        });
      }
      for (const load of riding) if (load.angle > 0) drawLoad(load);
      if (detail) for (let i = 1; i < strands; i += 2) strand(i, true, withAlpha(white, 0.92), 0.011);

      // Dust, planks and leaves at the foot
      const puffs = hero ? 11 : 7;
      const dust = lerpColor(soil, pale, night ? 0.05 : 0.3);
      for (let i = 0; i < puffs; i++) {
        const [r, dy] = rolls(loads, 2);
        const t = (i / (puffs - 1)) * 2 - 1;
        disc(ctx, i % 2 ? dust : soil, x + t * tall * 0.15, y - tall * 0.012 * (1 - t * t) - dy * tall * 0.02, tall * (0.022 + r * 0.02) * (1.25 - Math.abs(t) * 0.55), tall * (0.018 + r * 0.014) * (1.25 - Math.abs(t) * 0.55));
      }
      for (let i = 0; i < 12; i++) {
        const [px, py, turn, kind] = rolls(loads, 4);
        if (!detail) continue;
        const at = 0.05 + py * 0.95;
        const [dx, dy] = on(at, px * TAU, 1.7 + turn * 0.9);
        const size = Math.max(2, tall * 0.02);
        if (kind < 0.35) place(ctx, dx, dy, size, () => rect(ctx, rail, -1, -0.22, 2, 0.44), turn * 6);
        else disc(ctx, kind < 0.7 ? shine : hay, dx, dy, size * 0.62, size * 0.3, turn * 6);
      }
    };

    for (const [index, funnel] of funnels.entries()) props.push({ y: funnel.y + 1, draw: () => drawFunnel(funnel, index) });
    props.sort((a, b) => a.y - b.y);
    for (const { draw } of props) draw();
    ctx.restore();
  },
};
