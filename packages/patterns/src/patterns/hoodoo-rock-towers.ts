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
  { type: 'slider', key: 'towerSize', label: 'Tower Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bands', label: 'Rock Bands', min: 4, max: 12, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0.35, max: 1, step: 0.05, defaultValue: 0.8 },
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
  /** Rock colours; the hard one comes last. */
  rocks: string[];
  cave: string;
  lamp: string;
  sand: string;
  bush: string;
  wood: string;
  shade: string;
  light: string;
}

// ── Layers of rock ──────────────────────────────────────────────────────────

interface Band {
  from: number;
  to: number;
  color: string;
  hard: boolean;
}

/** One pile of layers for the whole desert: every tower is cut out of it. */
function layRock(rand: Rand, bands: number, rocks: readonly string[]): Band[] {
  const list: Band[] = [];
  const soft = rocks.slice(0, -1);
  let from = -0.2;
  let last = Math.floor(rand() * soft.length);
  for (let i = 0; i < 64; i++) {
    const [thick, step, hard] = [rand(), rand(), rand()];
    const solid = i % 3 === 2 || (i % 3 === 1 && hard < 0.22);
    const to = from + ((solid ? 0.5 : 0.85) + thick * 0.75) * (0.46 / bands);
    if (!solid) last = (last + 1 + Math.floor(step * (soft.length - 1))) % soft.length;
    if (from < 2.2) list.push({ from, to, color: solid ? rocks[rocks.length - 1] : soft[last], hard: solid });
    from = to;
  }
  return list;
}

const layerTop = (bands: readonly Band[], h: number) =>
  bands.filter(({ hard }) => hard).reduce((best, { to }) => (Math.abs(to - h) < Math.abs(best - h) ? to : best), h > 0.3 ? 9 : 0.3);

interface Column {
  x: number;
  from: number;
  tall: number;
  wide: number;
  /** Half width at a share of the height, in parts of `wide`. */
  form: (t: number) => number;
  lean: number;
  /** How far the topmost layer sticks out. */
  hat: number;
  /** Rounded all over, like a boulder. */
  round?: boolean;
  seed: number;
}

interface Tower {
  columns: Column[];
  holes: { x: number; from: number; to: number; wide: number }[];
  tall: number;
  wide: number;
}

type Form = (bands: readonly Band[], tall: number, r: readonly number[]) => Tower;

const boulder = (t: number) => Math.sqrt(Math.max(0.02, 1 - (t * 2 - 1) ** 2));
const post = (bands: readonly Band[], tall: number, seed: number, rest: Partial<Column>): Column => ({
  x: 0, from: -0.03, tall: layerTop(bands, tall), wide: 0.1, form: (t) => 1 - t * 0.4, lean: 0, hat: 1.5, seed, ...rest,
});
const tower = (columns: Column[], holes: Tower['holes'] = []): Tower => ({
  columns,
  holes,
  tall: Math.max(...columns.map(({ tall }) => tall)),
  wide: Math.max(...columns.map(({ x, wide }) => Math.abs(x) + wide)),
});

const FORMS: readonly Form[] = [
  // Mushroom
  (bands, tall, [a, b]) => tower([post(bands, tall, a, { wide: 0.15, form: (t) => 0.95 - 0.64 * Math.min(1, t * 1.2) ** 0.8, hat: 3.5 + b })]),
  // Balanced boulder
  (bands, tall, [a, b]) => {
    const neck = layerTop(bands, tall * 0.7);
    return tower([
      post(bands, neck, a, { wide: 0.17, tall: neck, form: (t) => 1 - 0.76 * t ** 0.75, hat: 1.1 }),
      { x: (b - 0.5) * 0.05, from: neck - 0.012, tall: neck + 0.27, wide: 0.17, form: boulder, lean: 0, hat: 1, round: true, seed: b * 9 },
    ]);
  },
  // Arch
  (bands, tall, [a, b]) => {
    const wall = post(bands, tall * 0.82, a, { wide: 0.34, form: (t) => 1 - t * 0.14, hat: 1.08 });
    return tower([wall], [{ x: (b - 0.5) * 0.1, from: -0.1, to: wall.tall * 0.72, wide: 0.17 }]);
  },
  // Totem with swellings
  (bands, tall, [a, b]) => tower([post(bands, tall * 1.08, a, { wide: 0.12, form: (t) => 1 - t * 0.52 + 0.17 * Math.sin(t * (13 + b * 4)), hat: 3 })]),
  // Twins that share a roof
  (bands, tall, [a, b]) => {
    const top = layerTop(bands, tall * 0.86);
    return tower([
      post(bands, top, a, { x: -0.14, wide: 0.1, tall: top, lean: 0.03, hat: 1.3 }),
      post(bands, top, b * 7, { x: 0.15, wide: 0.085, tall: top, lean: -0.02, hat: 1.3 }),
      { x: 0.01, from: top - 0.045, tall: top + 0.055, wide: 0.27, form: (t) => 1 - (t * 2 - 1) ** 4 * 0.12, lean: 0, hat: 1, round: true, seed: a + b },
    ]);
  },
  // Pointed spires in a group
  (bands, tall, [a, b]) => {
    const spire = (x: number, share: number, wide: number, i: number): Column => ({ x, from: -0.03, tall: tall * share, wide, form: (t) => 1.04 - 0.98 * t ** 0.85, lean: x * 0.25, hat: 1, round: true, seed: a * 7 + i });
    const side = b < 0.5 ? 1 : -1;
    return tower([spire(-0.15 * side, 0.86, 0.12, 1), spire(0.17 * side, 0.6, 0.12, 2), spire(0.02 * side, 1.18, 0.15, 3)]);
  },
  // Organ pipes
  (bands, tall, [a, b]) => {
    const pipe = (x: number, share: number, i: number) => post(bands, tall * share, a * 5 + i, { x, wide: 0.088, form: (t) => 1.05 - t * 0.66, hat: 2.7 });
    const side = b < 0.5 ? 1 : -1;
    return tower([pipe(-0.2 * side, 0.62, 1), pipe(0.24 * side, 0.46, 2), pipe(-0.06 * side, 1, 3), pipe(0.1 * side, 0.74, 4)]);
  },
  // Table mountain
  (bands, tall, [a]) => tower([post(bands, tall * 0.6, a, { wide: 0.36, form: (t) => 1 - 0.3 * Math.min(1, t * 1.6) ** 1.5, hat: 1.1 })]),
  // Leaning one
  (bands, tall, [a, b]) => tower([post(bands, tall * 0.92, a, { wide: 0.13, form: (t) => 1 - 0.55 * t, lean: b < 0.5 ? 0.24 : -0.24, hat: 3 })]),
  // Goblin: a fat head on a short neck
  (bands, tall, [a, b]) => {
    const neck = layerTop(bands, tall * 0.3);
    return tower([
      post(bands, neck, a, { wide: 0.17, tall: neck, form: (t) => 1 - 0.42 * t, hat: 1 }),
      { x: (b - 0.5) * 0.04, from: neck - 0.04, tall: neck + 0.26, wide: 0.22, form: (t) => boulder(t) * (1 - 0.18 * t), lean: 0, hat: 1, round: true, seed: b * 5 },
    ]);
  },
  // Wall with windows
  (bands, tall, [a, b]) => {
    const wall = post(bands, tall * 0.94, a, { wide: 0.27, form: (t) => 1 - t * 0.36, hat: 1.12 });
    return tower([wall], [{ x: -0.07, from: wall.tall * 0.56, to: wall.tall * 0.8, wide: 0.055 }, { x: 0.09, from: wall.tall * (0.3 + b * 0.1), to: wall.tall * 0.62, wide: 0.065 }]);
  },
  // Pile of three boulders
  (bands, tall, [a, b]) => {
    const [h1, h2] = [tall * 0.44, tall * 0.76];
    const ball = (x: number, from: number, to: number, wide: number, seed: number): Column => ({ x, from, tall: to, wide, form: boulder, lean: 0, hat: 1, round: true, seed });
    return tower([ball(0, -0.09, h1, 0.22, a), ball(0.03 * (b - 0.5), h1 - 0.03, h2, 0.165, b * 3), ball(0.05 * (0.5 - b), h2 - 0.025, tall * 1.0, 0.115, a * 4)]);
  },
];

/** Half width of a column at a height, worn in or sticking out with its layer. */
function halfAt({ from, tall, wide, form, hat, round, seed }: Column, h: number, { from: b0, to: b1, hard }: Band, side: number): number {
  const t = clamp((h - from) / (tall - from), 0, 1);
  const u = clamp((h - b0) / (b1 - b0), 0, 1);
  const bulge = Math.sin(u * Math.PI);
  const wear = hard ? 0.1 + 0.09 * bulge ** 0.5 : -0.05 - 0.13 * bulge;
  const top = !round && b1 >= tall - 0.001;
  const rough = Math.sin(h * 41 + seed * 19 + side * 2) * 0.03 + Math.sin(h * 97 + seed * 31 + side) * 0.018;
  const own = wide * form(t);
  return own * (1 + wear * (round ? 0.35 : 1) + rough) * (top ? hat * (u < 0.3 ? 0.88 + u * 0.4 : 1.03 - u * 0.1) : 1);
}

/** 1 for a sun on the left, -1 for one on the right. */
type Side = 1 | -1;

function drawTower(ctx: Ctx, { columns, holes }: Tower, bands: readonly Band[], paint: Paint, sun: Side, eye: number, steps: number, fade: (color: string) => string) {
  const { ink, pale, rocks, shade, light } = paint;
  const opening = ({ x, from, to, wide }: Tower['holes'][number], thick: number) => {
    const [l, r] = [x - wide + (sun < 0 ? thick : 0), x + wide - (sun > 0 ? thick : 0)];
    const top = to - thick * 0.5;
    ctx.moveTo(l, -from);
    ctx.bezierCurveTo(l + wide * 0.16, -mix(from, top, 0.5), l, -top, (l + r) / 2, -top);
    ctx.bezierCurveTo(r, -top, r - wide * 0.12, -mix(from, top, 0.45), r, -from);
    ctx.closePath();
  };
  ctx.save();
  if (holes.length > 0) {
    ctx.beginPath();
    ctx.rect(-2, -3, 4, 4);
    for (const hole of holes) opening(hole, hole.wide * 0.34);
    ctx.clip('evenodd');
  }
  for (const column of columns) {
    const { from, tall, x, lean, seed } = column;
    const middle = (h: number) => x + lean * Math.max(0, h) ** 1.4;
    const outline: { h: number; l: number; r: number }[] = [];
    const own = bands.filter((band) => band.to > from + 0.001 && band.from < tall - 0.001);
    const bend = (h: number, l: number, r: number) => clamp(h - eye, -0.6, 0.6) * (r - l) * 0.24;
    for (const [i, band] of own.entries()) {
      const [low, high] = [Math.max(from, band.from), Math.min(tall, band.to)];
      const part: { h: number; l: number; r: number }[] = [];
      for (let k = 0; k <= steps; k++) {
        const h = mix(low, high, k / steps);
        part.push({ h, l: middle(h) - halfAt(column, h, band, -1), r: middle(h) + halfAt(column, h, band, 1) });
      }
      outline.push(...part);
      const [a, b] = [part[0], part[part.length - 1]];
      const topBand = !column.round && band.to >= tall - 0.001;
      ctx.fillStyle = fade(topBand ? lerpColor(band.color, ink, 0.12) : band.color);
      ctx.beginPath();
      // A hair of overlap hides the seam to the layer below
      ctx.moveTo(a.l, -a.h + 0.003);
      for (const { h, l } of part) ctx.lineTo(l, -h);
      ctx.quadraticCurveTo((b.l + b.r) / 2, -b.h - bend(b.h, b.l, b.r) * 2, b.r, -b.h);
      for (const { h, r } of [...part].reverse()) ctx.lineTo(r, -h);
      ctx.quadraticCurveTo((a.l + a.r) / 2, -a.h + 0.003 - bend(a.h, a.l, a.r) * 2, a.l, -a.h + 0.003);
      ctx.fill();
      if (steps < 3) continue;
      // Shadow that a jutting layer throws on the one below
      const below = own[i - 1];
      if (band.hard && below && !below.hard) {
        const reach = halfAt(column, a.h - 0.004, below, 1);
        const cx = middle(a.h);
        const drop = Math.min(0.028, (below.to - below.from) * 0.4) * (topBand ? 1.7 : 1);
        ctx.fillStyle = shade;
        ctx.beginPath();
        ctx.moveTo(cx - reach, -a.h);
        ctx.quadraticCurveTo(cx, -a.h - bend(a.h, a.l, a.r) * 2, cx + reach, -a.h);
        ctx.lineTo(cx + reach * 0.96, -a.h + drop);
        ctx.quadraticCurveTo(cx, -a.h - bend(a.h, a.l, a.r) * 2 + drop * 1.5, cx - reach * 0.96, -a.h + drop);
        ctx.fill();
      }
      // Runnels in the soft layers, cracks in the hard ones
      const count = band.hard ? 2 : 4;
      for (let k = 0; k < count; k++) {
        const s = Math.sin(seed * 57 + i * 12.9 + k * 4.1) * 0.5 + 0.5;
        const at = ((k + 0.2 + s * 0.6) / count) * 2 - 1;
        const [h0, h1] = band.hard ? [mix(low, high, 0.25), mix(low, high, 0.8)] : [mix(low, high, 0.08 + s * 0.3), mix(low, high, 0.7 + s * 0.2)];
        const px = (h: number) => middle(h) + at * 0.86 * halfAt(column, h, band, 1);
        const lift = (1 - at * at) * bend((h0 + h1) / 2, a.l, a.r);
        line(ctx, fade(lerpColor(band.color, k % 2 && !band.hard ? pale : ink, band.hard ? 0.4 : 0.2)), 0.0065, [[px(h0), -h0 - lift], [px(h1), -h1 - lift]]);
      }
    }
    // Round body: a dark side away from the sun and a lit edge towards it
    const strip = (color: string, near: number, far: number) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      const at = ({ l, r }: { l: number; r: number }, t: number) => (sun > 0 ? mix(l, r, t) : mix(r, l, t));
      for (const row of outline) ctx.lineTo(at(row, near), -row.h);
      for (const row of [...outline].reverse()) ctx.lineTo(at(row, far), -row.h);
      ctx.fill();
    };
    strip(shade, 0.62, 1);
    strip(shade, 0.84, 1);
    strip(light, 0, 0.08);
  }
  // Inner wall of the openings
  ctx.fillStyle = fade(lerpColor(rocks[0], ink, 0.5));
  for (const hole of holes) {
    ctx.beginPath();
    opening(hole, 0);
    ctx.fill();
  }
  ctx.restore();
}

// ── Visitors, 1 tall, feet on y = 0, facing right ───────────────────────────

const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], arms: [[[-0.1, -0.6], [-0.08, -0.46]], [[0.11, -0.6], [0.12, -0.46]]], legs: [[[-0.05, -0.23], [-0.07, 0]], [[0.05, -0.23], [0.06, 0]]] };
const HIKE: Pose = { hip: [0, -0.46], neck: [0.05, -0.77], arms: [[[-0.04, -0.62], [0.08, -0.52]], [[0.16, -0.62], [0.26, -0.56]]], legs: [[[-0.05, -0.24], [-0.17, 0]], [[0.1, -0.25], [0.12, 0]]], nod: -0.1 };
const CLIMB: Pose = { hip: [-0.04, -0.4], neck: [0.02, -0.7], arms: [[[0.14, -0.78], [0.2, -0.94]], [[0.15, -0.66], [0.22, -0.8]]], legs: [[[0.12, -0.36], [0.2, -0.14]], [[0.13, -0.46], [0.22, -0.32]]], nod: -0.45 };
const SEAT: Pose = { hip: [0, -0.05], neck: [-0.02, -0.37], arms: [[[-0.1, -0.2], [-0.13, -0.02]], [[0.1, -0.2], [0.18, -0.13]]], legs: [[[0.18, -0.07], [0.19, 0.16]], [[0.22, -0.06], [0.25, 0.17]]], nod: -0.06 };
const LOTUS: Pose = { hip: [0, -0.07], neck: [0, -0.39], arms: [[[-0.14, -0.23], [-0.2, -0.1]], [[0.14, -0.23], [0.2, -0.1]]], legs: [[[-0.2, -0.05], [-0.03, 0.01]], [[0.2, -0.05], [0.0, 0.02]]] };
const CROSS: Pose = { hip: [0, -0.46], neck: [0.02, -0.78], arms: [[[-0.12, -0.7], [-0.24, -0.76]], [[0.13, -0.7], [0.26, -0.75]]], legs: [[[-0.05, -0.24], [-0.14, 0]], [[0.09, -0.25], [0.1, 0]]], nod: 0.2 };
const SNAP: Pose = { hip: [0, -0.42], neck: [0.06, -0.72], arms: [[[0.16, -0.62], [0.2, -0.76]], [[0.18, -0.64], [0.24, -0.75]]], legs: [[[-0.09, -0.22], [-0.13, 0]], [[0.1, -0.23], [0.08, 0]]] };
const PROP: Pose = { hip: [-0.02, -0.46], neck: [0, -0.77], arms: [[[0.06, -0.92], [0.12, -1.08]], [[0.16, -0.88], [0.24, -1.02]]], legs: [[[-0.1, -0.24], [-0.18, 0]], [[0.08, -0.24], [0.08, 0]]], nod: -0.3 };
const TAP: Pose = { hip: [-0.02, -0.45], neck: [0.05, -0.75], arms: [[[0.15, -0.6], [0.28, -0.56]], [[0.18, -0.7], [0.28, -0.82]]], legs: [[[-0.07, -0.23], [-0.1, 0]], [[0.06, -0.23], [0.07, 0]]] };

function sunHat(ctx: Ctx, [x, y]: Dot, color: string, band: string, nod = 0) {
  place(ctx, x + 0.012, y - 0.045, 1, () => {
    disc(ctx, color, 0, -0.145, 0.175, 0.04);
    rect(ctx, color, -0.085, -0.235, 0.165, 0.095, [0.05, 0.05, 0, 0]);
    rect(ctx, band, -0.085, -0.17, 0.165, 0.028);
  }, nod);
}

function helmet(ctx: Ctx, [x, y]: Dot, color: string, nod = 0) {
  place(ctx, x + 0.012, y - 0.045, 1, () => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(0.005, -0.11, 0.108, 0.1, 0, Math.PI, TAU);
    ctx.fill();
    line(ctx, color, 0.024, [[-0.1, -0.108], [0.14, -0.105]]);
  }, nod);
}

function backpack(ctx: Ctx, color: string, roll: string) {
  rect(ctx, color, -0.24, -0.78, 0.17, 0.33, 0.05);
  disc(ctx, roll, -0.155, -0.83, 0.09, 0.055);
}

function lizard(ctx: Ctx, body: string, spot: string, ink: string) {
  curve(ctx, body, 0.09, [[-0.2, -0.05], [-0.46, -0.06], [-0.6, 0.06], [-0.82, 0.02]]);
  curve(ctx, body, 0.04, [[-0.6, 0.06], [-0.82, 0.02], [-0.95, -0.08]]);
  for (const [x, y, dx, dy] of [[-0.18, -0.1, -0.08, -0.2], [0.18, -0.1, 0.1, -0.2], [-0.16, 0.02, -0.12, 0.17], [0.2, 0.02, 0.06, 0.17]]) {
    line(ctx, body, 0.06, [[x, y], [x + dx, y + dy * 0.55], [x + dx * 1.7, y + dy]]);
    for (const t of [-0.05, 0, 0.05]) line(ctx, body, 0.022, [[x + dx * 1.7, y + dy], [x + dx * 1.7 + 0.06, y + dy + t]]);
  }
  shape(ctx, body, [[-0.3, -0.04], [-0.1, -0.15], [0.2, -0.13], [0.36, -0.1], [0.5, -0.13], [0.64, -0.04], [0.5, 0.05], [0.3, 0.02], [-0.05, 0.07]]);
  for (const x of [-0.15, 0, 0.15]) disc(ctx, spot, x, -0.05, 0.035);
  disc(ctx, ink, 0.5, -0.07, 0.022);
}

/** Tent, 1 wide, with its door open to the viewer. */
function tent(ctx: Ctx, cloth: string, inside: string, pole: string, ink: string) {
  line(ctx, pole, 0.012, [[-0.02, -0.56], [-0.74, 0.03]]);
  line(ctx, pole, 0.012, [[0.3, -0.52], [0.86, 0.0]]);
  poly(ctx, lerpColor(cloth, ink, 0.26), [[-0.02, -0.56], [0.3, -0.52], [0.68, -0.02], [0.44, 0.03]]);
  poly(ctx, cloth, [[-0.02, -0.56], [0.44, 0.03], [-0.5, 0.03]]);
  poly(ctx, inside, [[-0.02, -0.42], [0.14, 0.03], [-0.2, 0.03]]);
  poly(ctx, lerpColor(cloth, ink, 0.15), [[-0.02, -0.42], [-0.2, 0.03], [-0.3, 0.02]]);
}

function campfire(ctx: Ctx, { wood, lamp, pale }: Paint, flame: string) {
  disc(ctx, withAlpha(lamp, 0.22), 0, -0.1, 0.48, 0.4);
  line(ctx, wood, 0.07, [[-0.2, 0], [0.18, -0.08]]);
  line(ctx, wood, 0.07, [[0.2, 0], [-0.18, -0.08]]);
  shape(ctx, flame, [[-0.14, -0.06], [-0.13, -0.24], [-0.04, -0.3], [0, -0.52], [0.08, -0.32], [0.15, -0.2], [0.12, -0.05]]);
  shape(ctx, lerpColor(lamp, pale, 0.4), [[-0.07, -0.06], [-0.05, -0.2], [0.01, -0.32], [0.07, -0.18], [0.06, -0.05]]);
}

function cactus(ctx: Ctx, green: string, line1: string, bloom: string, roll: number) {
  curve(ctx, green, 0.13, [[0.02, -0.34], [0.24, -0.36], [0.27, -0.6]]);
  if (roll > 0.3) curve(ctx, green, 0.12, [[-0.02, -0.48], [-0.22, -0.5], [-0.25, -0.72]]);
  rect(ctx, green, -0.095, -1, 0.19, 1.02, 0.095);
  for (const x of [-0.045, 0, 0.045]) line(ctx, line1, 0.012, [[x, -0.9], [x, -0.04]]);
  for (const [x, y] of [[0.27, -0.67], [0, -1.01], [0.05, -0.98]]) disc(ctx, bloom, x, y, 0.035);
}

function shrub(ctx: Ctx, green: string, wood: string, light: string) {
  for (const [x, y] of [[-0.3, -0.3], [-0.1, -0.44], [0.12, -0.46], [0.32, -0.28]]) line(ctx, wood, 0.05, [[0, 0], [x, y]]);
  for (const [x, y, r] of [[-0.32, -0.3, 0.15], [-0.1, -0.44, 0.17], [0.14, -0.45, 0.16], [0.33, -0.27, 0.14], [0, -0.26, 0.17]]) disc(ctx, green, x, y, r, r * 0.8);
  for (const [x, y] of [[-0.36, -0.34], [-0.12, -0.5], [0.12, -0.5], [0.3, -0.32]]) disc(ctx, light, x, y, 0.06, 0.04);
}

function goat(ctx: Ctx, coat: string, horn: string, ink: string) {
  for (const [x, tone] of [[-0.2, lerpColor(coat, ink, 0.25)], [0.16, lerpColor(coat, ink, 0.25)], [-0.26, coat], [0.1, coat]] as const) line(ctx, tone, 0.07, [[x, -0.36], [x + 0.01, -0.02]]);
  shape(ctx, coat, [[-0.34, -0.5], [-0.2, -0.62], [0.12, -0.6], [0.24, -0.5], [0.16, -0.32], [-0.22, -0.32]]);
  curve(ctx, coat, 0.06, [[-0.32, -0.54], [-0.4, -0.64]]);
  shape(ctx, coat, [[0.1, -0.56], [0.2, -0.8], [0.32, -0.88], [0.48, -0.76], [0.42, -0.68], [0.3, -0.7], [0.24, -0.44]]);
  curve(ctx, horn, 0.05, [[0.27, -0.86], [0.2, -1.02], [0.04, -1.04]]);
  curve(ctx, coat, 0.045, [[0.4, -0.68], [0.39, -0.57]]);
  disc(ctx, ink, 0.34, -0.79, 0.018);
}

function eagle(ctx: Ctx, coat: string, pale: string, beak: string, ink: string) {
  for (const s of [-1, 1]) shape(ctx, coat, [[0, -0.02], [s * 0.3, -0.24], [s * 0.7, -0.22], [s, -0.06], [s * 0.92, 0.02], [s * 0.66, 0], [s * 0.4, 0.06], [s * 0.14, 0.14]]);
  shape(ctx, coat, [[-0.1, -0.06], [0.08, -0.08], [0.1, 0.14], [0.16, 0.34], [-0.14, 0.34], [-0.1, 0.12]]);
  disc(ctx, pale, 0.02, -0.12, 0.09, 0.08);
  poly(ctx, beak, [[0.08, -0.14], [0.2, -0.08], [0.07, -0.07]]);
  disc(ctx, ink, 0.05, -0.13, 0.015);
}

type Scene = (ctx: Ctx, paint: Paint, look: Look, other: Look, bright: string, sun: Side) => void;

const SCENES: readonly Scene[] = [
  // Camp: tent, fire, someone who toasts bread
  (ctx, paint, look, _, bright) => {
    place(ctx, -0.62, 0, 1.25, () => tent(ctx, bright, paint.cave, paint.wood, paint.ink));
    place(ctx, 0.95, 0.06, 0.55, () => campfire(ctx, paint, paint.rich ? paint.hue(15) : paint.pale));
    place(ctx, 0.42, 0, 1, () => {
      rect(ctx, paint.wood, -0.1, -0.12, 0.24, 0.12, 0.04);
      place(ctx, 0, -0.1, 1, () => figure(ctx, look, { ...SEAT, legs: [[[0.18, -0.12], [0.2, 0.09]], [[0.22, -0.12], [0.27, 0.1]]] }));
      line(ctx, paint.wood, 0.02, [[0.18, -0.23], [0.46, -0.3]]);
      disc(ctx, paint.pale, 0.47, -0.3, 0.035);
    });
  },
  // Two walkers with poles
  (ctx, paint, look, other, bright) => {
    for (const [i, [x, size]] of ([[-0.32, 0.94], [0.3, 1]] as const).entries()) place(ctx, x, 0, size, () => {
      const own = i ? look : other;
      backpack(ctx, i ? bright : paint.bush, paint.pale);
      figure(ctx, own, HIKE);
      sunHat(ctx, HIKE.neck, paint.lamp, paint.ink, HIKE.nod);
      line(ctx, paint.ink, 0.018, [[0.26, -0.58], [0.36, 0]]);
      line(ctx, paint.ink, 0.018, [[0.08, -0.54], [-0.04, 0]]);
    });
  },
  // Picture trick: one holds up a tower, one takes the photo
  (ctx, paint, look, other) => {
    figure(ctx, look, PROP);
    place(ctx, 1.15, 0, 1, () => {
      figure(ctx, other, SNAP);
      rect(ctx, paint.ink, 0.17, -0.82, 0.15, 0.1, 0.02);
      disc(ctx, paint.pale, 0.33, -0.77, 0.032, 0.04);
    }, 0, -1);
  },
  // Rock expert who listens to a stone
  (ctx, paint, look) => {
    figure(ctx, look, TAP);
    sunHat(ctx, TAP.neck, paint.lamp, paint.ink);
    line(ctx, paint.wood, 0.03, [[0.26, -0.8], [0.42, -0.94]]);
    line(ctx, paint.ink, 0.06, [[0.36, -1.0], [0.48, -0.88]]);
    shape(ctx, paint.rocks[0], [[0.32, 0.02], [0.3, -0.3], [0.44, -0.5], [0.66, -0.46], [0.8, -0.2], [0.78, 0.02]]);
    shape(ctx, paint.rocks[paint.rocks.length - 1], [[0.31, -0.24], [0.42, -0.34], [0.68, -0.32], [0.79, -0.2], [0.6, -0.22]]);
  },
  // Lizard on its warm stone
  (ctx, paint, _, __, bright) => {
    shape(ctx, paint.rocks[0], [[-0.7, 0.03], [-0.62, -0.18], [-0.2, -0.28], [0.36, -0.25], [0.7, -0.08], [0.72, 0.04]]);
    shape(ctx, paint.light, [[-0.6, -0.16], [-0.2, -0.27], [0.34, -0.24], [0.56, -0.15], [0, -0.17]]);
    place(ctx, 0, -0.27, 0.66, () => lizard(ctx, contrastingColor(paint.rocks[0], [paint.bush, bright, paint.pale], 1.6), paint.lamp, paint.ink));
  },
  // Donkey that carries everything
  (ctx, paint, look, _, bright) => {
    const coat = lerpColor(paint.ink, paint.pale, 0.42);
    const dark = lerpColor(coat, paint.ink, 0.3);
    place(ctx, 0.72, 0, 1, () => {
      figure(ctx, look, STAND);
      sunHat(ctx, STAND.neck, paint.lamp, bright);
    });
    curve(ctx, paint.wood, 0.018, [[0.44, -0.62], [0.6, -0.4], [0.64, -0.47]]);
    for (const [x, tone] of [[-0.34, dark], [0.12, dark], [-0.44, coat], [0.02, coat]] as const) line(ctx, tone, 0.085, [[x, -0.36], [x, -0.03]]);
    shape(ctx, coat, [[-0.55, -0.5], [-0.38, -0.66], [0.06, -0.64], [0.2, -0.52], [0.1, -0.32], [-0.42, -0.32]]);
    curve(ctx, dark, 0.035, [[-0.53, -0.54], [-0.63, -0.4], [-0.61, -0.24]]);
    shape(ctx, coat, [[0.04, -0.58], [0.18, -0.86], [0.32, -0.88], [0.5, -0.64], [0.44, -0.56], [0.3, -0.66], [0.2, -0.42]]);
    for (const [x, turn] of [[0.17, -0.25], [0.26, 0.12]]) place(ctx, x, -0.86, 1, () => disc(ctx, dark, 0, -0.1, 0.035, 0.12), turn);
    disc(ctx, paint.pale, 0.46, -0.61, 0.05, 0.04, 0.6);
    disc(ctx, paint.ink, 0.33, -0.76, 0.02);
    rect(ctx, bright, -0.42, -0.72, 0.36, 0.36, 0.06);
    rect(ctx, paint.lamp, -0.38, -0.88, 0.3, 0.2, 0.05);
    disc(ctx, paint.pale, -0.23, -0.95, 0.17, 0.075);
    line(ctx, paint.ink, 0.02, [[-0.24, -1.02], [-0.24, -0.36]]);
  },
  // Snake round a cactus
  (ctx, paint, _, __, bright) => {
    cactus(ctx, paint.bush, lerpColor(paint.bush, paint.ink, 0.3), bright, 0.8);
    const skin = contrastingColor(paint.sand, [bright, paint.ink], 1.6);
    curve(ctx, skin, 0.075, [[-0.5, -0.02], [-0.3, -0.08], [-0.12, 0.0], [0.12, -0.05], [0.3, 0.0], [0.42, -0.16], [0.54, -0.2]]);
    disc(ctx, skin, 0.58, -0.2, 0.08, 0.05);
    disc(ctx, paint.ink, 0.6, -0.22, 0.014);
    line(ctx, paint.ink, 0.012, [[0.66, -0.19], [0.74, -0.18]]);
  },
  // Sleeper under the open sky
  (ctx, paint, look, _, bright) => {
    disc(ctx, paint.shade, 0, 0.02, 0.75, 0.07);
    rect(ctx, paint.pale, -0.68, -0.14, 0.24, 0.12, 0.05);
    ctx.save();
    ctx.translate(-0.46, -0.13);
    ctx.rotate(-Math.PI / 2);
    drawHead(ctx, look, true);
    ctx.restore();
    shape(ctx, bright, [[-0.42, -0.02], [-0.4, -0.2], [0, -0.25], [0.4, -0.19], [0.62, -0.24], [0.68, -0.02]]);
    for (const x of [-0.2, 0.04, 0.28]) line(ctx, lerpColor(bright, paint.ink, 0.25), 0.018, [[x, -0.22], [x + 0.03, -0.03]]);
    for (const [x, y, r] of [[-0.3, -0.42, 0.03], [-0.2, -0.54, 0.042], [-0.06, -0.68, 0.055]]) disc(ctx, paint.pale, x, y, r);
  },
];

// scheme-mode: semantic — rock layers, sand and evening sky are mixed from the palette
export const hoodooRockTowers: PatternGenerator = {
  name: 'hoodoo-rock-towers',
  displayName: 'Hoodoo Rock Towers',
  description:
    'An evening desert of banded rock towers under hats of hard stone, all cut from the same layers: arches, balanced boulders and stone bridges with climbers, a hermit in a cave, goats, lizards, tents and long shadows.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const towerSize = getParam(options, paramDefs, 'towerSize');
    const bandCount = getParam(options, paramDefs, 'bands');
    const visitors = getParam(options, paramDefs, 'visitors');
    const granularity = getParam(options, paramDefs, 'granularity');
    const plan = forkRand(rand);
    const rockRand = forkRand(rand);
    const towerAt = forkPlaces(rand);
    const groundAt = forkPlaces(rand);
    const skyAt = forkPlaces(rand);

    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    const unit = short / Math.min(granularity, Math.max(1, short / 60));

    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue } = tones;
    const one = pool[0];
    const tint = (share: number) => lerpColor(bg, one, share);
    const L = (day: number, dark: number) => (night ? dark : day);
    const paint: Paint = {
      ...tones,
      rocks: rich
        ? [
            relight(hue(16), L(60, 48), 66),
            lerpColor(relight(hue(40), L(84, 72), 60), pale, 0.2),
            relight(hue(28), L(68, 57), 66),
            lerpColor(relight(hue(350), L(70, 52), 52), relight(hue(24), 70), 0.35),
            lerpColor(relight(hue(12), L(42, 32), 50), ink, 0.12),
          ]
        : night
          ? [tint(0.62), one, tint(0.42), tint(0.8), tint(0.24)]
          : [tint(0.5), lerpColor(bg, pale, 0.4), tint(0.72), tint(0.3), one],
      cave: lerpColor(ink, rich ? hue(10) : one, 0.2),
      lamp: rich ? hue(46) : night ? pale : lerpColor(bg, pale, 0.5),
      sand: rich ? lerpColor(relight(hue(26), L(72, 40), 50), relight(hue(42), L(78, 46), 50), 0.4) : night ? tint(0.16) : tint(0.14),
      bush: rich ? lerpColor(hue(120), ink, 0.28) : lerpColor(one, ink, night ? 0.4 : 0.2),
      wood: rich ? relight(hue(28), L(34, 36)) : lerpColor(one, ink, night ? 0.55 : 0.4),
      shade: withAlpha(rich ? lerpColor(ink, hue(265), 0.3) : night ? bg : one, rich ? 0.3 : 0.32),
      light: withAlpha(rich ? lerpColor(hue(46), pale, 0.6) : pale, rich ? 0.36 : 0.5),
    };
    const { sand, shade } = paint;

    // ── One camera: the higher the granularity, the higher it stands
    const horizon = height * mix(0.62, 0.24, clamp((granularity - 1) / 2.4, 0, 1));
    const deep = height - horizon;
    const vanish = width * (0.35 + plan() * 0.3);
    const back = (deep / unit) * 1.9;
    const near = (z: number) => 1 / (1 + z / back);
    const project = (x: number, z: number): Dot => [vanish + x * unit * near(z), horizon + deep * near(z)];
    const eye = deep / unit;

    // ── Evening sky
    const skyHigh = rich ? (night ? lerpColor(bg, hue(265), 0.3) : lerpColor(relight(hue(215), 66, 46), pale, 0.08)) : night ? bg : tint(0.34);
    const skyLow = rich ? (night ? lerpColor(relight(hue(14), 46, 60), bg, 0.12) : lerpColor(relight(hue(30), 78, 78), pale, 0.12)) : tint(night ? 0.36 : 0.03);
    const air = ctx.createLinearGradient(0, 0, 0, horizon);
    air.addColorStop(0, skyHigh);
    air.addColorStop(0.55, lerpColor(skyHigh, rich ? relight(hue(350), L(80, 38), 55) : skyLow, 0.62));
    air.addColorStop(1, skyLow);
    ctx.fillStyle = air;
    ctx.fillRect(0, 0, width, horizon + 1);
    const sunLeft = plan() < 0.5;
    const sunX = width * (sunLeft ? 0.12 + plan() * 0.2 : 0.68 + plan() * 0.2);
    const sunR = Math.min(unit * 0.12, horizon * 0.3);
    const sunColor = rich ? lerpColor(hue(46), pale, 0.35) : night ? pale : lerpColor(bg, pale, 0.8);
    for (const [grow, alpha] of [[2.5, 0.12], [1.7, 0.2]]) disc(ctx, withAlpha(sunColor, alpha), sunX, horizon - sunR * 0.35, sunR * grow);
    disc(ctx, sunColor, sunX, horizon - sunR * 0.35, sunR);
    // Long clouds, lit from below
    const cloud = rich ? lerpColor(skyHigh, relight(hue(340), L(76, 46), 50), 0.7) : lerpColor(skyHigh, night ? one : pale, night ? 0.26 : 0.6);
    const lining = rich ? lerpColor(hue(30), pale, 0.45) : night ? tint(0.6) : pale;
    const lane = Math.max(unit * 0.13, height * 0.05);
    for (let row = 0; row * lane < horizon * 0.8; row++) {
      for (let col = -1; col * unit * 0.8 < width + unit * 0.4; col++) {
        const [there, dx, dy, long, thick] = rolls(skyAt(col, row), 5);
        if (there > 0.42) continue;
        const [x, y, w, h] = [(col + dx) * unit * 0.8, (row + 0.4 + dy * 0.5) * lane, unit * (0.14 + long * 0.22), unit * (0.012 + thick * 0.012)];
        for (const [color, drop, cut] of [[lining, h * 0.8, 0.94], [cloud, 0, 1]] as const) {
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.ellipse(x, y + drop, w * cut, h, 0, 0, TAU);
          ctx.ellipse(x + w * 0.3, y - h * 0.8 + drop, w * 0.5 * cut, h * 0.9, 0, 0, TAU);
          ctx.ellipse(x - w * 0.45, y + h * 0.7 + drop, w * 0.42 * cut, h * 0.6, 0, 0, TAU);
          ctx.fill();
        }
      }
    }
    // Eagles
    for (let i = 0; i < Math.ceil(width / (unit * 1.3)); i++) {
      const [there, dx, dy, size, turn] = rolls(skyAt(i, 700), 5);
      if (there > visitors * 0.8) continue;
      const s = unit * (0.03 + size * 0.025);
      if (s > 5) place(ctx, (i + dx) * unit * 1.3, horizon * (0.1 + dy * 0.35), s, () => eagle(ctx, contrastingColor(skyHigh, [ink, pale], 1.8), pale, paint.lamp, ink), (turn - 0.5) * 0.7);
    }

    // ── Desert floor
    const floor = ctx.createLinearGradient(0, horizon, 0, height);
    floor.addColorStop(0, lerpColor(sand, skyLow, 0.55));
    floor.addColorStop(0.5, sand);
    floor.addColorStop(1, rich ? lerpColor(sand, relight(hue(14), L(50, 30)), 0.3) : tint(night ? 0.22 : 0.24));
    ctx.fillStyle = floor;
    ctx.fillRect(0, horizon, width, deep + 1);

    const layers = layRock(rockRand, bandCount, paint.rocks);
    const beyond = -back * 0.08;
    interface Spot {
      x: number;
      z: number;
      draw: () => void;
    }
    const spots: Spot[] = [];
    interface Standing {
      x: number;
      z: number;
      row: number;
      col: number;
      form: number;
      tower: Tower;
      roll: number[];
      rand: Rand;
    }
    const towers: Standing[] = [];
    const rowsMax = 26;
    const deck = Math.floor(plan() * FORMS.length);
    const sceneDeck = Math.floor(plan() * SCENES.length);
    const tallest = 0.66;
    let z = 0.13 * back;
    for (let row = 0; row < rowsMax; row++) {
      const s = unit * near(z);
      if (tallest * s < 9) break;
      const pitch = (0.66 + (row === 0 ? 0.12 : 0)) * towerSize;
      const shift = row % 2 ? 0.5 : 0;
      const [lo, hi] = [-vanish / s / pitch, (width - vanish) / s / pitch];
      for (let col = Math.floor(lo) - 1; col <= Math.ceil(hi) + 1; col++) {
        const own = towerAt(col, row);
        const roll = rolls(own, 8);
        const x = (col + shift + 0.5 + (roll[0] - 0.5) * 0.34) * pitch;
        const zz = z + (roll[1] - 0.5) * 0.24;
        const form = (((deck + col * 5 + row * 3 + (roll[2] < 0.3 ? 1 : 0)) % FORMS.length) + FORMS.length) % FORMS.length;
        const size = towerSize * (0.84 + roll[3] * 0.26);
        const made = FORMS[form](layers, tallest * size, [roll[4], roll[5]]);
        for (const column of made.columns) {
          column.wide *= towerSize;
          column.x *= towerSize;
        }
        for (const hole of made.holes) {
          hole.wide *= towerSize;
          hole.x *= towerSize;
        }
        made.wide *= towerSize;
        const px = vanish + x * unit * near(zz);
        if (px < -s * 0.7 || px > width + s * 0.7) continue;
        if (row > 0 && roll[7] < 0.16) continue;
        towers.push({ x, z: zz, row, col, form, tower: made, roll, rand: own });
      }
      z += 0.7 * towerSize + z * 0.24;
    }

    // Long evening shadows run away from the sun over the ground
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, horizon, width, deep + 1);
    ctx.clip();
    for (const { x, z: zz, tower: made } of towers) {
      const [px, py] = project(x, zz);
      const s = unit * near(zz);
      const [dx, dy] = [px - sunX, py - horizon];
      const top = made.columns.reduce((best, one2) => (one2.tall > best.tall ? one2 : best));
      const reach = Math.min(1.5, (made.tall * s * 1.9) / Math.max(1, Math.hypot(dx, dy)));
      const at = (t: number, half: number): [Dot, Dot] => {
        const grow = 1 + reach * t;
        const [cx, cy] = [sunX + dx * grow, horizon + dy * grow];
        return [[cx - half * s * grow, cy], [cx + half * s * grow, cy]];
      };
      const foot = made.wide * 0.86;
      const neck = Math.max(0.03, top.wide * top.form(0.75));
      const head = Math.max(neck * 1.2, top.wide * top.form(1) * top.hat);
      const [a, b, c, d] = [at(0, foot), at(0.78, neck), at(0.8, head), at(1, head * 0.86)];
      poly(ctx, shade, [a[0], b[0], c[0], d[0], d[1], c[1], b[1], a[1]]);
    }
    ctx.restore();

    // Ripples, stones, shrubs and cactuses
    const stone = rich ? lerpColor(paint.rocks[0], ink, 0.18) : tint(night ? 0.5 : 0.6);
    const ripple = rich ? lerpColor(sand, paint.rocks[0], 0.38) : tint(night ? 0.3 : 0.34);
    let gz = beyond;
    for (let row = 0; row < 60; row++) {
      const s = unit * near(gz);
      if (s * 0.03 < 1.2) break;
      const pitch = 0.3;
      for (let col = Math.floor(-vanish / s / pitch) - 1; col <= Math.ceil((width - vanish) / s / pitch); col++) {
        const [kind, dx, dz, size, extra] = rolls(groundAt(col, row), 5);
        const [px, py] = project((col + dx) * pitch, gz + dz * 0.16);
        if (kind < 0.4) curve(ctx, ripple, Math.max(1, s * 0.006), [[px - s * 0.12, py], [px - s * 0.04, py - s * 0.008], [px + s * 0.05, py + s * 0.004], [px + s * (0.1 + size * 0.08), py - s * 0.004]]);
        else if (kind < 0.62) {
          for (const [ox, r] of [[0, 0.018], [0.035, 0.011], [-0.03, 0.009]]) {
            disc(ctx, stone, px + ox * s, py, r * s * (0.7 + size * 0.7), r * s * (0.45 + size * 0.45));
            if (s * r > 3) disc(ctx, paint.light, px + ox * s + (px > sunX ? -1 : 1) * r * s * 0.2, py - r * s * 0.2, r * s * 0.45, r * s * 0.22);
          }
        } else if (kind < 0.74) spots.push({ x: 0, z: gz + dz * 0.16, draw: () => place(ctx, px, py, s * (0.08 + size * 0.05), () => shrub(ctx, paint.bush, paint.wood, lerpColor(paint.bush, pale, 0.3))) });
        else if (kind < 0.8) spots.push({ x: 0, z: gz + dz * 0.16, draw: () => place(ctx, px, py, s * (0.13 + size * 0.07), () => cactus(ctx, paint.bush, lerpColor(paint.bush, ink, 0.3), rich ? hue(335) : pale, extra), 0, extra < 0.5 ? 1 : -1) });
      }
      gz += 0.2 + (gz - beyond) * 0.1;
    }

    // ── Towers with what lives on them
    const haze = (depth: number) => (color: string) => (depth < 0.02 ? color : lerpColor(color, skyLow, depth));
    for (const standing of towers) {
      const [px, py] = project(standing.x, standing.z);
      const s = unit * near(standing.z);
      const sun: Side = px > sunX ? 1 : -1;
      const far = 1 - near(standing.z);
      const { tower: made, roll, form } = standing;
      const people = forkRand(standing.rand);
      const looks = [dress(tones, paint.rocks[0], people), dress(tones, sand, people)];
      const [life, spotRoll, bridgeRoll, sceneX, sceneRoll, sceneThere, brightRoll] = rolls(people, 7);
      const steps = s > 230 ? 7 : s > 90 ? 4 : 2;
      const tallColumn = made.columns.reduce((best, one2) => (one2.tall > best.tall ? one2 : best));
      const bodySize = 0.125;
      const topY = -tallColumn.tall;
      const topX = tallColumn.x + tallColumn.lean * tallColumn.tall ** 1.4;
      const topHalf = halfAt(tallColumn, tallColumn.tall - 0.005, layers.find(({ to }) => to >= tallColumn.tall - 0.005) ?? layers[0], 1);
      const bright = contrastingColor(paint.rocks[0], [pick(tones.brights, brightRoll), pick(tones.brights, (brightRoll + 0.4) % 1), pale], 1.5);
      spots.push({ x: standing.x, z: standing.z, draw: () => place(ctx, px, py, s, () => {
        disc(ctx, shade, sun * made.wide * 0.3, 0.004, made.wide * 1.25, 0.03);
        drawTower(ctx, made, layers, paint, sun, eye, steps, haze(Math.min(0.72, far * 0.8)));
        // Loose rock at the foot
        for (const [i, dx] of [-1.05, -0.8, 0.86, 1.12].entries()) {
          const r = 0.016 + ((roll[6] * 7 + i * 0.37) % 1) * 0.022;
          const [cx, color] = [dx * made.wide, haze(Math.min(0.72, far * 0.8))(paint.rocks[i % 2 ? 4 : 0])];
          poly(ctx, color, [[cx - r * 1.5, 0.008], [cx - r * 1.1, -r * 0.8], [cx - r * 0.1, -r * 1.25], [cx + r * 1.0, -r * 0.7], [cx + r * 1.6, 0.008]]);
          if (steps > 2) poly(ctx, shade, [[cx + sun * r * 0.2, 0.008], [cx + sun * r * 0.1, -r * 1.1], [cx + sun * r * 1.0, -r * 0.7], [cx + sun * r * 1.6, 0.008]]);
        }
        if (s * bodySize < 9 || life > visitors) return;
        const wideBase = made.columns[0].wide;
        const caveHere = (form === 0 || form === 3 || form === 7 || form === 8 || form === 6) && spotRoll < 0.42;
        if (caveHere) {
          // Hermit in a cave, with a ladder, a lamp and a plant
          const target = form === 6 ? made.columns[2] : made.columns[0];
          const h = target.tall * (form === 7 ? 0.42 : 0.3);
          const cx = target.x + target.lean * h ** 1.4 + (form === 7 ? 0.05 : 0);
          const r = Math.min(0.075, target.wide * target.form(h / target.tall) * 0.72);
          place(ctx, cx, -h, r / 0.62, () => {
            for (const x of [-0.13, 0.13]) line(ctx, paint.wood, 0.05, [[x, 0.02], [x, h / (r / 0.62)]]);
            for (let y = 0.12; y < h / (r / 0.62); y += 0.17) line(ctx, paint.wood, 0.04, [[-0.13, y], [0.13, y]]);
            ctx.fillStyle = paint.cave;
            ctx.beginPath();
            ctx.moveTo(-0.6, 0.02);
            ctx.bezierCurveTo(-0.66, -0.7, -0.36, -1.02, 0.02, -1.0);
            ctx.bezierCurveTo(0.42, -0.98, 0.64, -0.66, 0.6, 0.02);
            ctx.fill();
            disc(ctx, withAlpha(paint.lamp, rich ? 0.3 : 0.24), 0.05, -0.42, 0.5, 0.44);
            const hermit: Look = { ...looks[0], top: contrastingColor(paint.cave, [bright, pale], 2), hair: contrastingColor(looks[0].skin, [pale, ink], 1.3), low: contrastingColor(paint.cave, [paint.lamp, pale], 2), style: 0.2 };
            place(ctx, -0.1, -0.03, 1.15, () => {
              figure(ctx, hermit, LOTUS);
              shape(ctx, hermit.hair, [[-0.03, -0.47], [0.09, -0.47], [0.1, -0.36], [0.04, -0.17], [-0.03, -0.34]]);
              rect(ctx, pale, 0.13, -0.2, 0.09, 0.075, 0.02);
            });
            line(ctx, paint.wood, 0.03, [[0.38, -0.84], [0.38, -0.66]]);
            disc(ctx, paint.lamp, 0.38, -0.58, 0.08, 0.1);
            rect(ctx, paint.rocks[0], 0.36, -0.13, 0.15, 0.14);
            for (const dx of [-0.08, 0, 0.08]) line(ctx, paint.bush, 0.04, [[0.435, -0.12], [0.435 + dx, -0.32]]);
          });
        }
        if (spotRoll > 0.34 && spotRoll < 0.72 && form !== 2 && form !== 11) {
          // Climber on a rope from the top
          const h = tallColumn.tall * (form === 1 || form === 9 ? 0.3 : 0.5);
          const host = made.columns[0];
          const cx = host.x + host.lean * h ** 1.4;
          const half = host.wide * host.form(clamp(h / host.tall, 0, 1));
          const side = sun;
          const x = cx - side * half * 0.95;
          const anchor: Dot = [topX - side * topHalf * 0.72, topY + 0.03];
          curve(ctx, contrastingColor(paint.rocks[0], [pale, ink], 1.8), 0.0055, [anchor, [x - side * 0.03, -h - bodySize * 0.9], [x - side * 0.035, -h - bodySize * 0.4], [x - side * 0.05, -h + 0.08]]);
          place(ctx, x - side * bodySize * 0.2, -h, bodySize, () => {
            figure(ctx, looks[0], CLIMB);
            helmet(ctx, CLIMB.neck, contrastingColor(paint.rocks[0], [paint.lamp, bright, pale], 1.5), CLIMB.nod);
            line(ctx, paint.lamp, 0.03, [[-0.1, -0.42], [0.04, -0.4]]);
          }, 0, side);
        }
        // Somebody on top
        if (spotRoll > 0.6 || caveHere) place(ctx, topX, topY - (form === 1 || form === 9 || form === 11 ? -0.012 : 0.0), bodySize, () => {
          const which = Math.floor(sceneRoll * 97) % 5;
          if (which === 0) goat(ctx, contrastingColor(skyHigh, [pale, ink], 1.7), paint.wood, ink);
          else if (which === 1) figure(ctx, looks[1], LOTUS);
          else if (which === 2) {
            // Nest with an eagle chick
            for (const dy of [0, 0.07, 0.14]) line(ctx, dy === 0.07 ? lerpColor(paint.wood, pale, 0.3) : paint.wood, 0.085, [[-0.34 - dy, -0.05 - dy], [0.34 + dy, -0.05 - dy]]);
            disc(ctx, pale, -0.1, -0.34, 0.16, 0.18);
            poly(ctx, paint.lamp, [[0.03, -0.4], [0.17, -0.34], [0.03, -0.3]]);
            disc(ctx, ink, -0.02, -0.4, 0.028);
            disc(ctx, pale, 0.22, -0.25, 0.09, 0.11);
          } else if (which === 3) {
            place(ctx, Math.min(0.6, (topHalf / bodySize) * 0.6), 0.02, 1, () => figure(ctx, looks[1], SEAT));
            place(ctx, -0.25, 0, 0.6, () => goat(ctx, contrastingColor(skyHigh, [pale, ink], 1.7), paint.wood, ink));
          } else {
            line(ctx, paint.wood, 0.05, [[0.2, 0], [0.2, -1.2]]);
            poly(ctx, bright, [[0.2, -1.2], [0.72, -1.08], [0.2, -0.92]]);
            figure(ctx, looks[1], STAND);
          }
        });
        if (bridgeRoll > 0.55 && made.wide > 0.16) {
          const h = made.columns[0].tall * (0.2 + spotRoll * 0.14);
          place(ctx, made.columns[0].x + (sceneX - 0.5) * wideBase * 0.7, -h, 0.07, () => lizard(ctx, contrastingColor(paint.rocks[0], [paint.bush, bright, pale], 1.7), paint.lamp, ink), -1.1 + sceneX * 0.6, sun);
        }
      }) });

      // Next to the tower: a small scene on the ground
      if (sceneThere < visitors * 0.92 && s * 0.13 > 9) {
        const scene = SCENES[(sceneDeck + Math.floor(sceneRoll * SCENES.length) + Math.round(standing.x * 1.7) * 3 + SCENES.length * 40) % SCENES.length];
        const [gx, gy] = [px + (made.wide + 0.13 + sceneX * 0.07) * s * (roll[7] < 0.5 ? 1 : -1), Math.min(py + s * 0.05, Math.max(py, height - s * 0.02))];
        spots.push({ x: standing.x, z: standing.z - 0.12, draw: () => {
          disc(ctx, shade, gx, gy, s * 0.1, s * 0.012);
          place(ctx, gx, gy, s * 0.13, () => scene(ctx, paint, looks[1], looks[0], contrastingColor(sand, [pick(tones.brights, brightRoll), pick(tones.brights, (brightRoll + 0.4) % 1), ink], 1.6), sun), 0, roll[7] < 0.5 ? -1 : 1);
        } });
      }
    }

    // Thin stone bridges between neighbours, along a hard layer that both share
    const hardLayers = layers.filter(({ hard, from }) => hard && from > 0.16);
    for (const a of towers) {
      const b = towers.find(({ row, col }) => row === a.row && col === a.col + 1);
      const [there, high, crosser, color, along] = rolls(towerAt(a.col, a.row + 500), 5);
      if (!b || there > 0.4 || hardLayers.length === 0) continue;
      const roof = Math.min(a.tower.tall, b.tower.tall) * 0.74;
      const fitting = hardLayers.filter(({ to }) => to < roof);
      if (fitting.length === 0) continue;
      const layer = fitting[Math.floor((0.35 + high * 0.65) * (fitting.length - 0.01))];
      const depth = Math.max(a.z, b.z) + 0.02;
      const fade = haze(Math.min(0.72, (1 - near(depth)) * 0.8));
      const end = ({ x, z: zz }: Standing): readonly [number, number, number] => [...project(x, zz), unit * near(zz)] as const;
      const [[ax, ay, as], [bx, by, bs]] = [end(a), end(b)];
      const s = (as + bs) / 2;
      const top = (u: number): Dot => [mix(ax, bx, u), mix(ay - layer.to * as, by - layer.to * bs, u) + Math.sin(u * Math.PI) * s * 0.012];
      const under = (u: number): Dot => [mix(ax, bx, u), top(u)[1] + s * (0.034 + 0.2 * Math.abs(u * 2 - 1) ** 2.6)];
      const stepsAlong = Array.from({ length: 13 }, (_, i) => i / 12);
      const walker = dress(tones, skyLow, forkRand(towerAt(a.col, a.row + 700)));
      spots.push({ x: a.x, z: depth, draw: () => {
        const back2 = [...stepsAlong].reverse();
        poly(ctx, fade(paint.rocks[0]), [...stepsAlong.map(top), ...back2.map(under)]);
        poly(ctx, shade, [...stepsAlong.map((u) => between(top(u), under(u), 0.55)), ...back2.map(under)]);
        poly(ctx, fade(layer.color), [...stepsAlong.map(top), ...back2.map((u): Dot => [top(u)[0], Math.min(under(u)[1], top(u)[1] + s * 0.026)])]);
        if (crosser > visitors || s * 0.125 < 9) return;
        const [px, py] = top(0.36 + along * 0.28);
        place(ctx, px, py, s * 0.125, () => {
          figure(ctx, walker, CROSS);
          sunHat(ctx, CROSS.neck, paint.lamp, ink, CROSS.nod);
          line(ctx, paint.wood, 0.022, [[-0.5, -0.7], [0.5, -0.79]]);
        }, 0, color < 0.5 ? 1 : -1);
      } });
    }

    spots.sort((a, b) => b.z - a.z);
    for (const { draw } of spots) draw();
    ctx.restore();
  },
};
