import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  createRandom,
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
  { type: 'slider', key: 'rinkSize', label: 'Rink Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'loops', label: 'Loops', min: 0.5, max: 1.6, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'skaters', label: 'Skaters', min: 0.5, max: 1.2, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.75 }),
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
  ice: string;
  snow: string;
  drift: string;
  wood: string;
  fir: string;
  red: string;
  yellow: string;
  white: string;
}

/** Colours of somebody seen from above. */
interface Coat {
  skin: string;
  hair: string;
  coat: string;
  low: string;
  hat: string;
  trim: string;
  scarf: string;
  boot: string;
  ink: string;
  style: number;
}

type Arms = readonly (readonly [Dot, Dot])[];
/** Elbow and hand on both sides. Everybody looks along +x and is about 1 wide from hand to hand. */
const SPREAD: Arms = [[[-0.03, -0.32], [0.06, -0.5]], [[-0.03, 0.32], [-0.06, 0.52]]];
const SWING: Arms = [[[0.17, -0.27], [0.36, -0.18]], [[-0.17, 0.28], [-0.36, 0.26]]];
const BEHIND: Arms = [[[-0.12, -0.27], [-0.25, -0.04]], [[-0.12, 0.27], [-0.25, 0.04]]];
const AHEAD: Arms = [[[0.16, -0.26], [0.4, -0.17]], [[0.16, 0.26], [0.4, 0.17]]];
const ABOVE: Arms = [[[0.05, -0.26], [0.27, -0.03]], [[0.05, 0.26], [0.27, 0.03]]];
const HAPPY: Arms = [[[0.12, -0.32], [0.3, -0.46]], [[0.12, 0.32], [0.3, 0.46]]];

/** Free leg behind, or both feet under the coat. */
type Legs = 'glide' | 'spin' | 'stand' | 'wide';

function skate(ctx: Ctx, coat: Coat, from: Dot, to: Dot) {
  const long = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
  const [dx, dy] = [(to[0] - from[0]) / long, (to[1] - from[1]) / long];
  line(ctx, coat.low, 0.13, [from, to]);
  line(ctx, coat.hair === coat.ink ? coat.trim : coat.ink, 0.03, [[to[0] - dx * 0.06, to[1] - dy * 0.06], [to[0] + dx * 0.2, to[1] + dy * 0.2]]);
  line(ctx, coat.boot, 0.12, [to, [to[0] + dx * 0.07, to[1] + dy * 0.07]]);
}

function skater(ctx: Ctx, coat: Coat, arms: Arms, legs: Legs, tail: number) {
  const { skin, hair, hat, trim, scarf, style, ink } = coat;
  if (legs === 'glide') {
    skate(ctx, coat, [-0.1, 0.08], [-0.52, 0.2]);
    skate(ctx, coat, [0.02, -0.08], [0.2, -0.1]);
  } else if (legs === 'spin') skate(ctx, coat, [-0.02, 0.08], [-0.28, 0.34]);
  else if (legs === 'wide') {
    skate(ctx, coat, [0.02, 0.1], [0.2, 0.26]);
    skate(ctx, coat, [0.02, -0.1], [0.2, -0.26]);
  } else {
    skate(ctx, coat, [0.02, 0.08], [0.17, 0.1]);
    skate(ctx, coat, [0.02, -0.08], [0.17, -0.1]);
  }
  for (const [side, [elbow, hand]] of arms.entries()) {
    line(ctx, lerpColor(coat.coat, ink, 0.14), 0.14, [[0, side ? 0.16 : -0.16], elbow, between(elbow, hand, 0.8)]);
    disc(ctx, trim, hand[0], hand[1], 0.068);
  }
  // Coat, wide at the hem, with a seam down the back
  shape(ctx, coat.coat, style > 0.45 ? [[0.15, -0.16], [0.17, 0], [0.15, 0.16], [-0.02, 0.24], [-0.24, 0.27], [-0.33, 0], [-0.24, -0.27], [-0.02, -0.24]] : [[0.15, -0.15], [0.17, 0], [0.15, 0.15], [-0.02, 0.23], [-0.16, 0.18], [-0.2, 0], [-0.16, -0.18], [-0.02, -0.23]]);
  line(ctx, lerpColor(coat.coat, ink, 0.3), 0.022, [[-0.1, 0], [style > 0.45 ? -0.31 : -0.18, 0]]);
  // Scarf that flies behind
  const flow: Dot[] = [[-0.02, tail * 0.05], [-0.16, tail * 0.2], [-0.29, tail * 0.17], [-0.43, tail * 0.26]];
  curve(ctx, scarf, 0.105, flow, 'butt');
  for (const t of [0.3, 0.62, 0.92]) {
    const [x, y] = between(flow[2], flow[3], t);
    line(ctx, trim === scarf ? hat : trim, 0.026, [[x - 0.028, y - tail * 0.045], [x + 0.028, y + tail * 0.045]], 'butt');
  }
  hoop(ctx, scarf, 0.09, 0.05, 0, 0.13, 0.14);
  // Head: a little of the face shows in front of the hat
  if (style > 0.62) for (const s of [-1, 1]) line(ctx, hair, 0.06, [[0, s * 0.12], [-0.1, s * 0.19], [-0.17, s * 0.17]]);
  disc(ctx, skin, 0.1, 0, 0.13, 0.13);
  disc(ctx, skin, 0.235, 0, 0.026, 0.022);
  disc(ctx, hair, 0.03, 0, 0.13, 0.145);
  if (style < 0.16) {
    for (const [x, y] of [[-0.06, -0.06], [-0.06, 0.06], [0.05, -0.08], [0.05, 0.08], [0, 0]]) disc(ctx, lerpColor(hair, trim, 0.12), x, y, 0.05);
    hoop(ctx, hat, 0.035, 0.03, 0, 0.03, 0.15, Math.PI, TAU);
    for (const s of [-1, 1]) disc(ctx, hat, 0.03, s * 0.15, 0.055);
    return;
  }
  disc(ctx, trim, 0.035, 0, 0.142, 0.15);
  disc(ctx, hat, 0.015, 0, 0.122, 0.128);
  for (const q of [0, 1, 2]) line(ctx, lerpColor(hat, ink, 0.18), 0.014, [[0.015 + Math.cos(q * 1.047) * 0.115, Math.sin(q * 1.047) * 0.115], [0.015 - Math.cos(q * 1.047) * 0.115, -Math.sin(q * 1.047) * 0.115]]);
  disc(ctx, trim, 0.0, 0, 0.056);
}

/** Flat on the back, hat gone, still in a good mood. Feet towards +x. */
function fallen(ctx: Ctx, coat: Coat) {
  const { skin, hair, ink } = coat;
  skate(ctx, coat, [0.12, -0.09], [0.42, -0.28]);
  skate(ctx, coat, [0.12, 0.09], [0.5, 0.14]);
  for (const s of [-1, 1]) {
    line(ctx, coat.coat, 0.14, [[-0.14, s * 0.13], [-0.1, s * 0.34], [-0.28, s * 0.46]]);
    disc(ctx, coat.trim, -0.32, s * 0.49, 0.068);
  }
  shape(ctx, coat.coat, [[-0.2, -0.16], [-0.04, -0.18], [0.18, -0.21], [0.22, 0], [0.18, 0.21], [-0.04, 0.18], [-0.2, 0.16]]);
  for (const x of [-0.06, 0.04, 0.14]) disc(ctx, coat.trim, x, 0, 0.022);
  line(ctx, coat.scarf, 0.09, [[-0.19, -0.13], [-0.19, 0.13]]);
  line(ctx, coat.scarf, 0.08, [[-0.18, 0.1], [0.02, 0.3], [-0.02, 0.42]]);
  disc(ctx, hair, -0.36, 0, 0.16, 0.165);
  disc(ctx, skin, -0.33, 0, 0.13, 0.135);
  for (const s of [-1, 1]) disc(ctx, ink, -0.36, s * 0.05, 0.016);
  hoop(ctx, ink, 0.016, -0.305, 0, 0.03, 0.05, -0.45 * Math.PI, 0.45 * Math.PI);
}

function dog(ctx: Ctx, color: string, spot: string, collar: string, ink: string) {
  for (const [x, y, dx, dy] of [[0.16, -0.08, 0.14, -0.2], [0.16, 0.08, 0.16, 0.18], [-0.2, -0.08, -0.16, -0.2], [-0.2, 0.08, -0.12, 0.22]]) line(ctx, color, 0.08, [[x, y], [x + dx, y + dy]]);
  curve(ctx, color, 0.06, [[-0.28, 0], [-0.42, 0.06], [-0.52, -0.04], [-0.6, 0.02]]);
  shape(ctx, color, [[0.24, -0.1], [0.28, 0], [0.24, 0.1], [0, 0.12], [-0.24, 0.13], [-0.32, 0], [-0.24, -0.13], [0, -0.12]]);
  disc(ctx, spot, -0.12, 0.02, 0.11, 0.08, 0.3);
  line(ctx, collar, 0.07, [[0.25, -0.1], [0.25, 0.1]]);
  disc(ctx, color, 0.36, 0, 0.12, 0.11);
  shape(ctx, color, [[0.42, -0.06], [0.56, -0.045], [0.6, 0], [0.56, 0.045], [0.42, 0.06]]);
  for (const s of [-1, 1]) shape(ctx, spot, [[0.36, s * 0.08], [0.3, s * 0.2], [0.2, s * 0.22], [0.26, s * 0.1]]);
  disc(ctx, ink, 0.59, 0, 0.03, 0.035);
  for (const s of [-1, 1]) disc(ctx, ink, 0.45, s * 0.05, 0.014);
}

/** A kitchen chair on its way over the ice. */
function chair(ctx: Ctx, wood: string, dark: string) {
  rect(ctx, wood, 0.02, -0.17, 0.34, 0.34, 0.04);
  for (const y of [-0.1, 0, 0.1]) line(ctx, dark, 0.018, [[0.06, y], [0.32, y]]);
  line(ctx, dark, 0.07, [[0.0, -0.2], [0.0, 0.2]]);
  for (const s of [-1, 1]) line(ctx, dark, 0.03, [[-0.06, s * 0.2], [0.46, s * 0.2]]);
}

// ── Lines that skaters draw. They end at t = 1, where the skater is now, and fit about -1 to 1. ─

type Move = 'spiral' | 'eight' | 'stop' | 'wobble' | 'rose' | 'waltz' | 'chair' | 'hockey' | 'curls' | 'train' | 'dog' | 'heart' | 'race';

/** Kinds that need a lot of room come first, small ones fill up. */
const MOVES: readonly Move[] = ['spiral', 'eight', 'rose', 'waltz', 'wobble', 'stop', 'curls', 'chair', 'dog', 'hockey', 'train', 'heart', 'spiral', 'eight'];

function path(move: Move, loops: number, roll: number): Dot[] {
  const steps = move === 'race' ? 240 : move === 'hockey' || move === 'stop' || move === 'chair' ? 80 : Math.round(130 + 70 * loops);
  const at = (t: number): Dot => {
    switch (move) {
      case 'spiral': {
        const a = -(1 - t) * TAU * (1.2 + 2.6 * loops);
        const r = mix(0.02, 0.92, (1 - t) ** 0.8);
        return t < 0.08 ? [Math.cos(a) * r + (0.08 - t) * 9, Math.sin(a) * r - (0.08 - t) * 3] : [Math.cos(a) * r, Math.sin(a) * r];
      }
      case 'eight': {
        const a = t * TAU * (1 + Math.round(1.6 * loops)) + 0.9;
        const grow = 1 - (1 - t) * 0.22;
        const [x, y] = [Math.sin(a) * 0.95 * grow, Math.sin(2 * a) * 0.52 * grow];
        const turn = (1 - t) * 0.3;
        return [x * Math.cos(turn) - y * Math.sin(turn), x * Math.sin(turn) + y * Math.cos(turn)];
      }
      case 'rose': {
        const petals = roll < 0.5 ? 5 : 7;
        const a = t * Math.PI * Math.min(1, 0.45 + loops * 0.55);
        const r = Math.cos(petals * a) * 0.95;
        return [Math.cos(a) * r, Math.sin(a) * r];
      }
      case 'waltz':
      case 'curls': {
        const turns = Math.max(3, Math.round((move === 'waltz' ? 4 : 6) * loops));
        const a = t * TAU * turns;
        const size = move === 'waltz' ? 0.34 : 0.24;
        const way = (t - 0.5) * 2;
        return [way * 0.95 + Math.sin(a) * size, 0.4 - way * way * 0.75 + Math.cos(a) * size * 0.9];
      }
      case 'wobble':
        return [mix(-1.7, 0.5, t), Math.sin(t * 7 * TAU * 0.5 * (0.6 + loops * 0.5)) * 0.42 * t ** 1.3];
      case 'stop':
        return [mix(-1.9, 0.3, t), 0.9 * (1 - t) ** 2 * Math.cos(t * 3.4) + Math.sin(t * 5) * 0.12 * (1 - t)];
      case 'chair':
        return [Math.sin(t * 2.6 - 1.5) * 1.2, -Math.cos(t * 2.6 - 1.5) * 0.8 + 0.5];
      case 'train':
        return [mix(-1.6, 0.6, t), Math.sin(t * TAU * (1 + loops * 0.6)) * 0.3];
      case 'dog': {
        const a = t * TAU * (0.8 + 0.5 * loops);
        return [Math.sin(a * 1.3) * 0.9 + 0.12 * Math.sin(a * 5), Math.cos(a) * 0.6 + 0.12 * Math.cos(a * 4.3)];
      }
      case 'heart': {
        const a = (t + 0.5) * TAU;
        return [(16 * Math.sin(a) ** 3) / 17, -(13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a)) / 17];
      }
      case 'hockey': {
        const corners: Dot[] = [[-1.2, -0.7], [-0.4, 0.75], [0.05, -0.55], [0.55, 0.5], [0.85, -0.1]];
        const k = Math.min(corners.length - 2, Math.floor(t * (corners.length - 1)));
        return between(corners[k], corners[k + 1], t * (corners.length - 1) - k);
      }
      case 'race':
        return [Math.cos(t * TAU * 1.9), Math.sin(t * TAU * 1.9)];
    }
  };
  return Array.from({ length: steps + 1 }, (_, i) => at(i / steps));
}

// scheme-mode: semantic — ice, snow and woods are mixed from the palette
export const iceRinkLoops: PatternGenerator = {
  name: 'ice-rink-loops',
  displayName: 'Ice Rink Loops',
  description:
    'Frozen ponds seen from above, where every skater leaves a line of their own: tight spirals, eights, flowers, sudden stops with ice spray, a long wobble that ends in a fall, a dog, a waltzing pair and somebody with a chair.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;
    const rinkSize = getParam(options, paramDefs, 'rinkSize');
    const loops = getParam(options, paramDefs, 'loops');
    const skaters = getParam(options, paramDefs, 'skaters');
    const granularity = getParam(options, paramDefs, 'granularity');
    const plan = forkRand(rand);
    const pondAt = forkPlaces(rand);
    const bankAt = forkPlaces(rand);

    const short = Math.min(width, height);
    const unit = short / Math.min(granularity, short / 72);
    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue, brights } = tones;
    const one = pool[0];
    const tint = (share: number) => lerpColor(bg, one, share);
    const ice = rich ? relight(hue(208), night ? 25 : 64, night ? 60 : 58) : night ? tint(0.07) : lerpColor(one, bg, 0.12);
    const snow = rich ? (night ? lerpColor(lerpColor(pale, hue(225), 0.24), ink, 0.24) : lerpColor(pale, hue(215), 0.05)) : night ? tint(0.72) : bg;
    const paint: Paint = {
      ...tones,
      ice,
      snow,
      drift: rich ? lerpColor(snow, hue(218), night ? 0.36 : 0.26) : night ? tint(0.55) : tint(0.2),
      wood: rich ? relight(hue(26), night ? 34 : 38, 50) : night ? tint(0.3) : tint(0.7),
      fir: rich ? lerpColor(relight(hue(145), night ? 24 : 28, 45), ink, 0.1) : night ? tint(0.2) : tint(0.85),
      red: rich ? relight(hue(4), night ? 54 : 48, 75) : night ? tint(0.4) : one,
      yellow: rich ? hue(44) : night ? pale : tint(0.4),
      white: rich || night ? pale : lerpColor(bg, pale, 0.6),
    };
    const { drift, wood, fir, red, white } = paint;
    const iceDark = glow(ice) < 5;
    const fresh = iceDark ? white : lerpColor(white, '#ffffff', 0.5);
    const old = lerpColor(ice, fresh, 0.26);
    const deep = rich ? lerpColor(ice, ink, night ? 0.32 : 0.2) : night ? lerpColor(bg, ink, 0.5) : lerpColor(one, ink, 0.35);
    const iceShade = lerpColor(ice, ink, night && !rich ? 0.65 : 0.36);
    const snowShade = lerpColor(snow, rich ? lerpColor(hue(225), ink, 0.4) : ink, night ? 0.4 : 0.3);
    // The sun is low: every shadow falls the same way
    const sun: Dot = [0.34, 0.4];

    const wear = (own: Rand, backdrop: string): Coat => {
      const [a, b, c, d, e, skinRoll, hairRoll, style] = rolls(own, 8);
      const choices = [...brights, white, ink];
      const coat = contrastingColor(backdrop, [pick(brights, a), pick(brights, (a + 0.4) % 1), pick(brights, (a + 0.7) % 1), white, ink], 1.7);
      const skin = contrastingColor(coat, [pick(tones.skins, skinRoll), ...tones.skins], 1.35);
      const hat = contrastingColor(coat, [pick(choices, b), pick(choices, (b + 0.3) % 1), white, ink], 1.5);
      return {
        skin,
        hair: contrastingColor(skin, [pick(tones.hairs, hairRoll), ink, pale], 1.5),
        coat,
        low: contrastingColor(coat, [pick([ink, lerpColor(ink, pick(brights, d), 0.4), white], d), ink, white], 1.5),
        hat,
        trim: contrastingColor(hat, [white, pick(brights, e), ink], 1.5),
        scarf: contrastingColor(coat, [pick(choices, c), pick(choices, (c + 0.4) % 1), white, ink], 1.7),
        boot: contrastingColor(backdrop, [white, wood, ink], 1.3),
        ink,
        style,
      };
    };
    const flat = (color: string): Coat => ({ skin: color, hair: color, coat: color, low: color, hat: color, trim: color, scarf: color, boot: color, ink: color, style: 0.5 });
    const size = unit * 0.125;

    // ── Ponds on a grid whose rows are shifted, with one near the middle
    const pitch: Dot = [1.62, 1.12];
    const [ox, oy] = [width / 2 + (plan() - 0.5) * 0.44 * unit, height / 2 + (plan() - 0.5) * 0.12 * unit];
    interface Pond { x: number; y: number; a: number; b: number; edge: (angle: number) => number; rand: Rand }
    const ponds: Pond[] = [];
    const reach = 1.1;
    for (let j = Math.floor((-oy / unit - reach) / pitch[1]); j <= Math.ceil(((height - oy) / unit + reach) / pitch[1]); j++) for (let i = Math.floor((-ox / unit - reach) / pitch[0]) - 1; i <= Math.ceil(((width - ox) / unit + reach) / pitch[0]); i++) {
      const own = pondAt(i, j);
      const [p1, p2, p3, wide, high] = rolls(own, 5);
      ponds.push({
        x: ox + (i + (wrap(j, 2) ? 0.5 : 0)) * pitch[0] * unit,
        y: oy + j * pitch[1] * unit,
        a: mix(0.66, 0.74, wide) * rinkSize * unit,
        b: mix(0.44, 0.48, high) * rinkSize * unit,
        edge: (angle) => 1 + 0.055 * Math.sin(2 * angle + p1 * TAU) + 0.045 * Math.sin(3 * angle + p2 * TAU) + 0.025 * Math.sin(5 * angle + p3 * TAU),
        rand: own,
      });
    }
    const outline = ({ x, y, a, b, edge }: Pond, share: number, dy = 0): Dot[] => Array.from({ length: 48 }, (_, i) => {
      const angle = (i / 48) * TAU;
      return [x + Math.cos(angle) * (a * edge(angle) + (share - 1) * unit), y + dy + Math.sin(angle) * (b * edge(angle) + (share - 1) * unit)];
    });
    const onIce = (x: number, y: number, margin: number) => ponds.some((pond) => {
      if (Math.abs(x - pond.x) > pond.a * 1.13 + margin * unit || Math.abs(y - pond.y) > pond.b * 1.13 + margin * unit) return false;
      const angle = Math.atan2((y - pond.y) / pond.b, (x - pond.x) / pond.a);
      const e = pond.edge(angle);
      return Math.hypot((x - pond.x) / (pond.a * e + margin * unit), (y - pond.y) / (pond.b * e + margin * unit)) < 1;
    });

    ctx.fillStyle = snow;
    ctx.fillRect(0, 0, width, height);

    // ── Soft waves in the snow around the ponds
    for (const pond of ponds) {
      shape(ctx, lerpColor(snow, drift, 0.4), outline(pond, 1.075));
      shape(ctx, lerpColor(white, snow, rich ? 0.2 : 0.75), outline(pond, 1.045));
    }

    const over: { y: number; draw: () => void }[] = [];
    for (const pond of ponds) {
      if (pond.x + pond.a * 1.2 < 0 || pond.x - pond.a * 1.2 > width || pond.y + pond.b * 1.2 < 0 || pond.y - pond.b * 1.2 > height) continue;
      const own = pond.rand;
      const plans = rolls(own, 150);
      const deck = Array.from({ length: MOVES.length }, (_, i) => i);
      const shuffle = rolls(own, MOVES.length);
      for (let i = deck.length - 1; i > 0; i--) {
        const k = Math.floor(shuffle[i] * (i + 1));
        [deck[i], deck[k]] = [deck[k], deck[i]];
      }
      const extras = rolls(own, 90);
      const looks = forkRand(own);

      shape(ctx, snowShade, outline(pond, 1.0));
      ctx.save();
      ctx.beginPath();
      traceShape(ctx, outline(pond, 1.0));
      ctx.clip();
      // The bank throws a shadow on the ice
      shape(ctx, lerpColor(ice, white, 0.42), outline(pond, 1.0, unit * 0.022));
      shape(ctx, ice, outline(pond, 0.985, unit * 0.022));
      // Dark water shimmers through, and a fish or two
      for (let k = 0; k < 7; k++) {
        const [r, a, s, turn] = extras.slice(k * 4, k * 4 + 4);
        const [x, y] = [pond.x + Math.cos(a * TAU) * pond.a * Math.sqrt(r) * 0.8, pond.y + Math.sin(a * TAU) * pond.b * Math.sqrt(r) * 0.8];
        if (k < 4) place(ctx, x, y, unit * (0.09 + s * 0.08), () => shape(ctx, lerpColor(ice, deep, 0.35), [[-1.3, 0.1], [-0.6, -0.25], [0.2, -0.16], [1.2, -0.3], [1.5, 0], [0.6, 0.26], [-0.4, 0.2]]), (turn - 0.5) * 0.7);
        else place(ctx, x, y, unit * 0.05, () => {
          shape(ctx, lerpColor(ice, deep, 0.75), [[1, 0], [0.4, -0.3], [-0.4, -0.2], [-0.8, 0], [-0.4, 0.2], [0.4, 0.3]]);
          shape(ctx, lerpColor(ice, deep, 0.75), [[-0.7, 0], [-1.3, -0.34], [-1.12, 0], [-1.3, 0.34]]);
        }, turn * TAU);
      }

      const thick = unit * 0.0095;
      const seen = (points: readonly Dot[]) => points.some(([x, y]) => x > -thick && x < width + thick && y > -thick && y < height + thick);
      /** A line in the ice that fades with age. */
      const cut = (points: readonly Dot[], newest: string, oldest: string, thick: number, taper = true) => {
        const pieces = 9;
        const span = (points.length - 1) / pieces;
        for (let k = 0; k < pieces; k++) {
          const share = (k + 1) / pieces;
          const piece = points.slice(Math.floor(k * span), Math.floor((k + 1) * span) + 1);
          if (seen(piece)) line(ctx, lerpColor(oldest, newest, share), Math.max(0.9, thick * (taper ? mix(0.55, 1, share) : 1)), piece);
        }
      };
      /** From the space of a move to the picture. */
      const onto = (points: readonly Dot[], x: number, y: number, r: number, turn: number): Dot[] => {
        const [cos, sin] = [Math.cos(turn) * r, Math.sin(turn) * r];
        return points.map(([px, py]) => [x + px * cos - py * sin, y + px * sin + py * cos]);
      };

      // Old lines from this morning
      const oldCount = Math.round(5 + 8 * loops);
      for (let k = 0; k < 18; k++) {
        const [r, a, turn, kind] = [extras[28 + k * 3], extras[29 + k * 3], extras[30 + k * 3], (extras[28 + k * 3] * 7.3) % 1];
        if (k >= oldCount) continue;
        const [x, y] = [pond.x + Math.cos(a * TAU) * pond.a * Math.sqrt(r) * 0.85, pond.y + Math.sin(a * TAU) * pond.b * Math.sqrt(r) * 0.85];
        const move = pick(['eight', 'stop', 'heart', 'train', 'spiral', 'curls', 'chair'] as const, kind);
        const points = onto(path(move, loops, a), x, y, unit * mix(0.15, 0.34, turn), turn * 20);
        if (seen(points)) line(ctx, old, Math.max(0.8, thick * 0.42), points);
      }
      // Somebody fast goes all the way round
      const racer = wear(looks, ice);
      const laps = path('race', loops, 0);
      const lapStart = plans[148] * TAU;
      const track = laps.map(([cos, sin], i): Dot => {
        const angle = Math.atan2(sin, cos) + lapStart;
        const share = 0.86 - 0.05 * Math.sin((i / laps.length) * 9) - (1 - i / laps.length) * 0.07;
        return [pond.x + Math.cos(angle) * pond.a * pond.edge(angle) * share, pond.y + Math.sin(angle) * pond.b * pond.edge(angle) * share];
      });

      // ── Places for everybody else, far enough apart
      const spots: { x: number; y: number; move: Move; turn: number; roll: number }[] = [];
      const gap = (0.23 - 0.24 * Math.max(0, skaters - 1)) * Math.sqrt(rinkSize) * unit;
      const crew: { x: number; y: number }[] = [{ x: track[track.length - 1][0], y: track[track.length - 1][1] }];
      for (let k = 0; k + 3 < 148; k += 4) {
        const [r, a, turn, roll] = plans.slice(k, k + 4);
        const [x, y] = [pond.x + Math.cos(a * TAU) * pond.a * Math.sqrt(r) * 0.8, pond.y + Math.sin(a * TAU) * pond.b * Math.sqrt(r) * 0.76];
        if (spots.some((spot) => Math.hypot(spot.x - x, spot.y - y) < gap)) continue;
        spots.push({ x, y, move: MOVES[deck[spots.length % deck.length]], turn, roll });
      }
      const drawn = spots.slice(0, Math.max(3, Math.min(13, Math.round(spots.length * skaters)))).map((spot) => {
        const coat = wear(looks, ice);
        const { move } = spot;
        const r = unit * (move === 'spiral' || move === 'rose' ? 0.135 : move === 'heart' ? 0.1 : move === 'waltz' || move === 'curls' ? 0.17 : 0.15);
        // Of a few directions, the one that keeps the end of the line away from the others
        const points = path(move, loops, spot.roll);
        let best = { room: -1, turn: spot.turn * TAU };
        for (let k = 0; k < 6; k++) {
          const turn = (spot.turn + k / 6) * TAU;
          const [[ex, ey]] = onto(points.slice(-1), spot.x, spot.y, r, turn);
          const room = Math.min(...crew.map(({ x, y }) => Math.hypot(x - ex, y - ey)), onIce(ex, ey, -0.07) ? 9e9 : 0);
          if (room > best.room) best = { room, turn };
        }
        const real = onto(points, spot.x, spot.y, r, best.turn);
        crew.push({ x: real[real.length - 1][0], y: real[real.length - 1][1] });
        return { ...spot, coat, line: real, room: best.room, r };
      });
      const tinted = (coat: Coat) => (rich && (iceDark || glow(coat.coat) > 1.7) ? contrastingColor(ice, [lerpColor(coat.coat, fresh, 0.3), lerpColor(coat.coat, fresh, 0.55), fresh], 1.7) : fresh);
      cut(track, tinted(racer), lerpColor(ice, fresh, 0.35), thick);
      for (const { move, coat, line: way } of drawn) {
        const color = tinted(coat);
        const start = lerpColor(ice, fresh, 0.42);
        const side = (offset: number) => way.map((point, i): Dot => {
          const [p, q] = [way[Math.max(0, i - 1)], way[Math.min(way.length - 1, i + 1)]];
          const long = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
          return [point[0] - ((q[1] - p[1]) / long) * offset, point[1] + ((q[0] - p[0]) / long) * offset];
        });
        if (move === 'chair' || move === 'waltz' || move === 'train') for (const o of [-1, 1]) cut(side(o * unit * (move === 'chair' ? 0.022 : 0.009)), color, start, thick * 0.75);
        else if (move === 'dog') for (const o of [-0.02, -0.008, 0.01, 0.022]) cut(side(o * unit), color, start, thick * 0.42);
        else cut(way, color, start, thick * (move === 'hockey' ? 0.7 : 1.05));
      }
      ctx.restore();

      // ── Skaters, each with a shadow
      const add = (x: number, y: number, turn: number, s: number, draw: (shadow: string | undefined) => void, high = 1) => {
        if (x < -s || x > width + s || y < -s || y > height + s) return;
        over.push({ y, draw: () => {
          place(ctx, x + sun[0] * s * high * 0.75, y + sun[1] * s * high * 0.75, s, () => draw(iceShade), turn);
          place(ctx, x, y, s, () => draw(undefined), turn);
        } });
      };
      const heading = (way: readonly Dot[], back = 3): number => {
        const [p, q] = [way[way.length - 1 - back], way[way.length - 1]];
        return Math.atan2(q[1] - p[1], q[0] - p[0]);
      };
      add(...track[track.length - 1], heading(track), size, (shadow) => skater(ctx, shadow ? flat(shadow) : racer, BEHIND, 'glide', 1));
      for (const { move, coat, line: way, room, roll, r } of drawn) {
        if (room < 0.125 * unit) continue;
        const [x, y] = way[way.length - 1];
        const turn = heading(way);
        const tail = roll < 0.5 ? 1 : -1;
        const kid = roll > 0.72 ? 0.84 : 1;
        const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
        switch (move) {
          case 'spiral':
            add(x, y, roll * TAU, size * kid, (shadow) => skater(ctx, shadow ? flat(shadow) : coat, roll < 0.5 ? ABOVE : SPREAD, 'spin', tail));
            break;
          case 'stop':
            // Ice spray flies ahead
            over.push({ y: y - 1, draw: () => place(ctx, x, y, r, () => {
              for (let k = 0; k < 26; k++) {
                const a = (((k * 0.618) % 1) - 0.5) * 1.5;
                const far = 0.32 + ((k * 0.377) % 1) * 0.75;
                disc(ctx, k % 3 ? fresh : lerpColor(ice, fresh, 0.6), Math.cos(a) * far, Math.sin(a) * far * 0.9, 0.055 - far * 0.028);
              }
              shape(ctx, fresh, [[0.14, -0.36], [0.4, -0.3], [0.3, -0.14], [0.52, -0.04], [0.32, 0.08], [0.46, 0.26], [0.14, 0.34], [0.2, 0]]);
            }, turn) });
            add(x, y, turn + Math.PI / 2, size, (shadow) => skater(ctx, shadow ? flat(shadow) : coat, SPREAD, 'wide', tail));
            break;
          case 'wobble':
            over.push({ y: y - 1, draw: () => place(ctx, x, y, size, () => {
              for (let k = 0; k < 9; k++) line(ctx, fresh, 0.035, [[Math.cos(k * 0.698) * 0.62, Math.sin(k * 0.698) * 0.62], [Math.cos(k * 0.698) * (k % 2 ? 0.84 : 0.96), Math.sin(k * 0.698) * (k % 2 ? 0.84 : 0.96)]]);
            }, turn) });
            add(x, y, turn + 0.5 * tail, size, (shadow) => fallen(ctx, shadow ? flat(shadow) : coat), 0.35);
            // The hat slides on alone
            add(x + (cos * 0.95 - sin * 0.4) * size, y + (sin * 0.95 + cos * 0.4) * size, 0, size, (shadow) => {
              disc(ctx, shadow ?? coat.trim, 0, 0, 0.142);
              disc(ctx, shadow ?? coat.hat, 0, 0, 0.115);
              disc(ctx, shadow ?? coat.trim, 0, 0, 0.055);
            }, 0.3);
            break;
          case 'waltz': {
            const partner = wear(forkRand(createRandom(Math.floor(roll * 1e6))), ice);
            add(x, y, turn, size, (shadow) => {
              place(ctx, 0.26, 0, 1, () => skater(ctx, shadow ? flat(shadow) : partner, [[[0.12, -0.28], [0.26, -0.2]], [[0.1, 0.34], [0.2, 0.5]]], 'stand', -tail), Math.PI);
              place(ctx, -0.26, 0, 1, () => skater(ctx, shadow ? flat(shadow) : coat, [[[0.1, -0.34], [0.32, -0.52]], [[0.16, 0.26], [0.34, 0.16]]], 'stand', tail));
            });
            break;
          }
          case 'chair':
            add(x, y, turn, size, (shadow) => {
              place(ctx, 0.34, 0, 1.15, () => chair(ctx, shadow ?? wood, shadow ?? lerpColor(wood, ink, 0.45)));
              skater(ctx, shadow ? flat(shadow) : coat, AHEAD, 'stand', tail);
            });
            break;
          case 'hockey': {
            const stick = (color: string) => line(ctx, color, 0.05, [[0.12, 0.3], [0.62, 0.34], [0.72, 0.2]]);
            add(x, y, turn, size, (shadow) => {
              stick(shadow ?? wood);
              skater(ctx, shadow ? flat(shadow) : coat, [[[0.2, -0.2], [0.34, 0.1]], [[0.06, 0.3], [0.24, 0.31]]], 'glide', tail);
              disc(ctx, shadow ?? ink, 0.86, 0.16, 0.07, 0.06);
            });
            const rival = wear(forkRand(createRandom(Math.floor(roll * 1e6) + 7)), ice);
            const [hx, hy] = way[Math.floor(way.length * 0.5)];
            if (crew.every((other) => Math.hypot(other.x - hx, other.y - hy) > 0.13 * unit)) add(hx, hy, turn + 2.6, size * 0.9, (shadow) => {
              stick(shadow ?? wood);
              skater(ctx, shadow ? flat(shadow) : rival, [[[0.2, -0.2], [0.34, 0.1]], [[0.06, 0.3], [0.24, 0.31]]], 'wide', -tail);
            });
            break;
          }
          case 'train':
            for (const [k, back] of [0, 14, 28].entries()) {
              const part = way.slice(0, way.length - back);
              const [tx, ty] = part[part.length - 1];
              const who = k === 0 ? coat : wear(forkRand(createRandom(Math.floor(roll * 1e6) + k * 13)), ice);
              add(tx, ty, heading(part), size * (0.9 - k * 0.08), (shadow) => skater(ctx, shadow ? flat(shadow) : who, k === 0 ? HAPPY : AHEAD, 'stand', k % 2 ? 1 : -1));
            }
            break;
          case 'dog':
            add(x, y, turn, size * 0.95, (shadow) => dog(ctx, shadow ?? contrastingColor(ice, [rich ? relight(hue(28), roll < 0.5 ? 78 : 40, 45) : white, white, ink], 1.4), shadow ?? contrastingColor(ice, [lerpColor(wood, ink, 0.4), white], 1.2), shadow ?? red, shadow ?? ink), 0.6);
            break;
          default:
            add(x, y, turn, size * kid, (shadow) => skater(ctx, shadow ? flat(shadow) : coat, move === 'heart' ? HAPPY : pick([SPREAD, SWING, BEHIND, SPREAD], roll), 'glide', tail));
        }
      }
    }

    // ── The banks: woods, benches, a hut, spectators
    const bank = 0.125;
    const view = 0.3;
    const cells: { x: number; y: number; rand: Rand; roll: number }[] = [];
    for (let j = Math.floor((-oy / unit - view) / bank); j <= ((height - oy) / unit + view) / bank; j++) for (let i = Math.floor((-ox / unit - view) / bank); i <= ((width - ox) / unit + view) / bank; i++) {
      const own = bankAt(i, j);
      const [dx, dy, roll] = rolls(own, 3);
      cells.push({ x: ox + (i + 0.2 + dx * 0.6) * bank * unit, y: oy + (j + 0.2 + dy * 0.6) * bank * unit, rand: own, roll });
    }
    const spike = (count: number, r: number, turn: number): Dot[] => Array.from({ length: count * 2 }, (_, i) => {
      const a = (i / (count * 2)) * TAU + turn;
      return [Math.cos(a) * r * (i % 2 ? 0.66 : 1), Math.sin(a) * r * (i % 2 ? 0.66 : 1)];
    });
    const tree = (x: number, y: number, s: number, own: Rand) => {
      const [turn, tone, snowy] = rolls(own, 3);
      const color = lerpColor(fir, rich ? relight(hue(150), 42, 40) : pale, tone * 0.22);
      over.push({ y: y + s * 0.2, draw: () => {
        place(ctx, x + s * 0.42, y + s * 0.5, s, () => shape(ctx, snowShade, spike(9, 0.95, turn)));
        place(ctx, x, y, s, () => {
          for (const [k, r] of [1, 0.74, 0.5, 0.27].entries()) {
            poly(ctx, lerpColor(color, ink, 0.3 - k * 0.1), spike(9 - k, r, turn + k * 0.4));
            if (k > 0 && snowy > 0.25) for (let q = 0; q < 4; q++) disc(ctx, white, Math.cos(turn * 7 + q * 1.7 + k) * r * 0.62, Math.sin(turn * 7 + q * 1.7 + k) * r * 0.62, r * 0.2, r * 0.14, q);
          }
          disc(ctx, white, 0, 0, 0.09);
        });
      } });
    };
    for (const { x, y, rand: own, roll } of cells) {
      const more = forkRand(own);
      const [turn, extra] = rolls(more, 2);
      const free = !onIce(x, y, 0.075);
      if (!free) {
        // Heaps along the edge that somebody has shovelled
        if (!onIce(x, y, 0.028) && roll < 0.6) over.push({ y, draw: () => {
          shape(ctx, snowShade, [[-0.03, 0.006], [-0.012, -0.012], [0.018, -0.01], [0.034, 0.01], [0.012, 0.022], [-0.018, 0.02]].map(([a, b]): Dot => [x + (a + 0.007) * unit, y + (b + 0.009) * unit]));
          shape(ctx, white, [[-0.03, 0.006], [-0.012, -0.014], [0.018, -0.012], [0.034, 0.008], [0.012, 0.018], [-0.018, 0.016]].map(([a, b]): Dot => [x + a * unit, y + b * unit]));
        } });
        continue;
      }
      if (roll < 0.62) tree(x, y, unit * mix(0.055, 0.095, extra), more);
      else if (roll < 0.69) {
        // Bench with a visitor and a row of boots
        const who = wear(more, snow);
        const s = size;
        const seat = (color: string, dark: string) => {
          rect(ctx, color, -0.5, -0.14, 1, 0.3, 0.04);
          for (const dy of [-0.04, 0.06]) line(ctx, dark, 0.02, [[-0.48, dy], [0.48, dy]], 'butt');
        };
        const angle = (turn - 0.5) * 0.8;
        over.push({ y, draw: () => {
          place(ctx, x + s * 0.12, y + s * 0.16, s, () => seat(snowShade, snowShade), angle);
          place(ctx, x, y, s, () => {
            seat(wood, lerpColor(wood, ink, 0.4));
            place(ctx, -0.2, 0.02, 0.9, () => skater(ctx, who, HAPPY, 'stand', 1), Math.PI / 2);
            for (const dx of [0.22, 0.36]) rect(ctx, pick(brights, extra), dx, 0.22, 0.09, 0.2, 0.04);
            rect(ctx, red, 0.2, -0.08, 0.2, 0.18, 0.03);
          }, angle);
        } });
      } else if (roll < 0.76) {
        // Somebody on a sledge, with two lines behind
        const who = wear(more, snow);
        const s = size;
        const angle = turn * TAU;
        over.push({ y, draw: () => place(ctx, x, y, s, () => {
          for (const o of [-0.12, 0.12]) line(ctx, snowShade, 0.035, [[-1.2, o - 0.1], [-0.6, o + 0.02], [0, o]]);
          rect(ctx, wood, -0.34, -0.17, 0.72, 0.34, 0.08);
          skater(ctx, who, AHEAD, 'wide', 1);
        }, angle) });
      } else if (roll < 0.8 && !onIce(x, y, 0.13)) {
        // Hut with a smoking chimney
        const s = unit * 0.17;
        const roof = contrastingColor(snow, [pick(brights, extra), red, ink], 1.6);
        const angle = (turn - 0.5) * 0.5;
        over.push({ y: y + s * 0.5, draw: () => {
          place(ctx, x + s * 0.16, y + s * 0.2, s, () => rect(ctx, snowShade, -0.52, -0.42, 1.04, 0.84), angle);
          place(ctx, x, y, s, () => {
            rect(ctx, roof, -0.52, -0.42, 1.04, 0.42);
            rect(ctx, lerpColor(roof, ink, 0.28), -0.52, 0, 1.04, 0.42);
            for (const dx of [-0.36, -0.18, 0, 0.18, 0.36]) line(ctx, lerpColor(roof, ink, 0.42), 0.018, [[dx, -0.4], [dx, 0.4]], 'butt');
            shape(ctx, white, [[-0.54, -0.44], [0.1, -0.44], [0.24, -0.28], [0.04, -0.2], [-0.12, -0.08], [-0.34, -0.12], [-0.52, -0.02]]);
            shape(ctx, white, [[0.54, 0.44], [0.0, 0.44], [0.1, 0.28], [0.32, 0.26], [0.54, 0.1]]);
            rect(ctx, wood, 0.2, -0.18, 0.18, 0.18);
            rect(ctx, ink, 0.24, -0.14, 0.1, 0.1);
          }, angle);
          for (const [k, r] of [0.05, 0.075, 0.1, 0.13].entries()) disc(ctx, withAlpha(rich ? lerpColor(white, hue(220), 0.25) : lerpColor(snow, one, 0.35), 0.8 - k * 0.14), x + s * (0.34 + k * 0.19), y - s * (0.14 + k * 0.11), s * r);
        } });
      } else if (roll < 0.9) {
        // Footprints
        const angle = turn * TAU;
        over.push({ y: -1e9, draw: () => place(ctx, x, y, unit * 0.1, () => {
          for (let k = 0; k < 6; k++) disc(ctx, snowShade, -0.7 + k * 0.28, (k % 2 ? 0.08 : -0.08) + Math.sin(k) * 0.05, 0.075, 0.04);
        }, angle) });
      } else {
        // A child made an angel in the snow, or a row of drifts
        over.push({ y: -1e9, draw: () => place(ctx, x, y, unit * 0.055, () => {
          if (extra < 0.5) {
            shape(ctx, snowShade, [[0, -0.5], [0.3, -0.42], [0.95, -0.62], [0.98, 0], [0.42, 0.02], [0.5, 0.95], [0, 0.86], [-0.5, 0.95], [-0.42, 0.02], [-0.98, 0], [-0.95, -0.62], [-0.3, -0.42]]);
            disc(ctx, snowShade, 0, -0.66, 0.25);
          } else for (const k of [0, 1, 2]) curve(ctx, drift, 0.1, [[-0.9 + k * 0.2, k * 0.42 - 0.4], [-0.3 + k * 0.2, k * 0.42 - 0.62], [0.2 + k * 0.2, k * 0.42 - 0.42], [0.8 + k * 0.2, k * 0.42 - 0.6]]);
        }, (turn - 0.5) * 1.4) });
      }
    }
    over.sort((a, b) => a.y - b.y);
    for (const { draw } of over) draw();
  },
};
