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
  { type: 'slider', key: 'baySize', label: 'Bay Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'glow', label: 'Glow', min: 0.5, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'movement', label: 'Movement', min: 0.45, max: 1, step: 0.05, defaultValue: 0.85 },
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


interface Paint extends Tones {
  /** Everything that keeps still. */
  body: string;
  sand: string;
  wet: string;
  /** Living light, from the source outwards. */
  sparks: string[];
  halo: string;
}

/** Light made of many small points; bright ones are drawn last. */
interface Dust {
  add: (x: number, y: number, size: number, power: number) => void;
  paint: () => void;
}

interface Stage {
  ctx: Ctx;
  paint: Paint;
  /** Light strength, 0 to 1. */
  force: number;
  /** Length of the wakes. */
  reach: number;
  dust: () => Dust;
}

const SPARK_STEPS = 5;

function makeDust(ctx: Ctx, sparks: readonly string[], force: number): Dust {
  const bins: [number, number, number][][] = Array.from({ length: SPARK_STEPS }, () => []);
  return {
    add(x, y, size, power) {
      const level = Math.floor(clamp(power * (0.55 + force * 0.5), 0, 0.999) * (SPARK_STEPS + 1)) - 1;
      // Mostly fine dust with a few large drops in it
      const grain = Math.abs(Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1;
      if (level >= 0) bins[level].push([x, y, Math.max(0.6, size * (0.38 + level * 0.09 + grain ** 4 * 0.95))]);
    },
    paint() {
      for (const [level, bin] of bins.entries()) {
        ctx.fillStyle = sparks[level];
        ctx.beginPath();
        for (const [x, y, r] of bin) {
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, TAU);
        }
        ctx.fill();
      }
    },
  };
}

function haze({ ctx, paint, force }: Stage, x: number, y: number, rx: number, ry: number, power = 1) {
  const blur = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  for (const [at, alpha] of [[0, 0.46], [0.35, 0.26], [0.7, 0.07], [1, 0]]) blur.addColorStop(at, withAlpha(paint.halo, alpha * power * (0.4 + force * 0.7)));
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(rx, ry);
  ctx.fillStyle = blur;
  ctx.fillRect(-1, -1, 2, 2);
  ctx.restore();
}

/** Rings that run out from a spot. */
function rings(stage: Stage, dust: Dust, rand: Rand, x: number, y: number, r: number, power: number, count = 3) {
  const { ctx, paint, force } = stage;
  for (let k = 0; k < count; k++) {
    const share = (k + 1) / count;
    const own = power * (1.05 - share * 0.72);
    ctx.strokeStyle = withAlpha(paint.sparks[Math.min(SPARK_STEPS - 1, 1 + Math.round(own * 2))], (0.2 + own * 0.5) * (0.4 + force * 0.6));
    ctx.lineWidth = Math.max(1, r * 0.03 * (1.4 - share));
    ctx.beginPath();
    ctx.ellipse(x, y, r * share, r * share * 0.3, 0, 0, TAU);
    ctx.stroke();
    const dots = Math.round(clamp(r * share * 0.9, 8, 60) * (0.4 + force * 0.6));
    for (let i = 0; i < dots; i++) {
      const a = rand() * TAU;
      const off = 1 + (rand() - 0.5) * 0.16;
      dust.add(x + Math.cos(a) * r * share * off, y + Math.sin(a) * r * share * 0.3 * off, r * 0.022, own * (0.4 + rand() * 0.8));
    }
  }
}

/** Drops thrown up from a spot. */
function spray(dust: Dust, rand: Rand, x: number, y: number, r: number, power: number, lean = 0, count = 40) {
  for (let i = 0; i < count; i++) {
    const t = Math.sqrt(rand());
    const a = -Math.PI / 2 + lean + (rand() - 0.5) * 1.5;
    dust.add(x + Math.cos(a) * r * t, y + Math.sin(a) * r * t + r * 0.3 * t * t, r * 0.034 * (1.3 - t * 0.7), power * (1.15 - t * 0.85));
  }
}

/** Points of light along a line that fades from its start to its end. */
function stream(stage: Stage, dust: Dust, rand: Rand, points: readonly Dot[], size: number, spread: number, power: number, density = 1) {
  const { ctx, paint, force } = stage;
  const last = points.length - 1;
  for (let i = 0; i < last; i++) {
    const t = i / last;
    const [a, b] = [points[i], points[i + 1]];
    const own = power * (1 - t) ** 1.2;
    line(ctx, withAlpha(paint.halo, 0.26 * own * (0.4 + force * 0.6)), size * (2.4 + t * 6 * spread), [a, b]);
    line(ctx, withAlpha(paint.sparks[clamp(Math.round(own * 4), 0, 4)], 0.75 * own), Math.max(0.8, size * (1.1 - t * 0.7)), [a, b]);
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const count = Math.ceil(clamp(long / Math.max(1.6, size * 0.9), 2, 26) * density * (0.4 + force * 0.6));
    for (let k = 0; k < count; k++) {
      const [x, y] = between(a, b, rand());
      const off = (rand() + rand() - 1) * size * (1.2 + t * 8 * spread);
      dust.add(x + off * 0.5, y + off * 0.7, size * (0.55 - t * 0.2), own * (0.5 + rand() * 0.8));
    }
  }
}

/** Two arms of a wake behind something that moves to the right (or left with dir -1). */
function wake(stage: Stage, dust: Dust, rand: Rand, x: number, y: number, s: number, dir: number, long: number, power: number) {
  const { ctx, paint, force, reach } = stage;
  const run = long * s * reach;
  const at = (t: number, side: number): Dot => [x - dir * run * t, y + side * (0.018 + t * 0.15 * (side < 0 ? 0.75 : 1)) * run * 0.75];
  // Still water between the arms shimmers a little
  const shimmer = ctx.createLinearGradient(x, 0, x - dir * run, 0);
  shimmer.addColorStop(0, withAlpha(paint.halo, 0.3 * power * (0.4 + force * 0.6)));
  shimmer.addColorStop(1, withAlpha(paint.halo, 0));
  ctx.fillStyle = shimmer;
  ctx.beginPath();
  for (const [t, side] of [[0, -1], [0.5, -1], [1, -1], [0.92, 0], [1, 1], [0.5, 1], [0, 1]] as const) ctx.lineTo(...at(t, side));
  ctx.fill();
  const parts = Array.from({ length: 9 }, (_, i) => i / 8);
  for (const side of [-1, 1]) {
    stream(stage, dust, rand, parts.map((t) => at(t, side)), s * 0.012, 0.6, power);
    // Feather waves on the outside of each arm
    for (let k = 1; k < 6; k++) {
      const [px, py] = at(k * 0.15, side);
      const w = s * (0.02 + k * 0.012) * reach;
      curve(ctx, withAlpha(paint.sparks[1], power * (0.75 - k * 0.11) * (0.4 + force * 0.5)), Math.max(0.8, s * 0.006), [[px + dir * w * 0.4, py + side * w * 0.02], [px - dir * w * 0.4, py + side * w * 0.3], [px - dir * w * 1.5, py + side * w * 0.36]]);
    }
  }
  for (let i = 0; i < 26 * reach; i++) {
    const t = rand() ** 1.4;
    const [px, py] = between(at(t, -1), at(t, 1), rand());
    dust.add(px, py, s * 0.007, power * (0.62 - t * 0.5) * (0.4 + rand()));
  }
}

/** Draws a thing as a dark shape with light on its lower edges. */
function edged(ctx: Ctx, x: number, y: number, size: number, mirror: number, light: string, rim: number, draw: (color?: string) => void, turn = 0) {
  for (const [dx, dy] of [[-1, 0.5], [1, 0.5], [0, 1.1]]) place(ctx, x + dx * rim, y + dy * rim, size, () => draw(light), turn, mirror);
  place(ctx, x, y, size, () => draw(), turn, mirror);
}

const plainLook = (look: Look, color?: string): Look => (color ? { skin: color, hair: color, top: color, low: color, shoe: color, ink: color, style: look.style } : look);

// ── Shapes, facing right ────────────────────────────────────────────────────

const ROW: Pose = { hip: [0, -0.02], neck: [0.05, -0.36], arms: [[[0.16, -0.32], [0.24, -0.44]], [[0.13, -0.2], [0.17, -0.12]]], legs: [[[0.16, -0.05], [0.24, 0.04]], [[0.17, -0.02], [0.26, 0.05]]] };
const STANDING: Pose = { hip: [0, -0.46], neck: [0.03, -0.77], arms: [[[0.14, -0.68], [0.2, -0.84]], [[0.12, -0.58], [0.2, -0.46]]], legs: [[[-0.06, -0.24], [-0.1, 0]], [[0.08, -0.24], [0.1, 0]]] };
const TRAIL: Pose = { hip: [0, -0.02], neck: [-0.05, -0.35], arms: [[[0.06, -0.2], [0.12, -0.08]], [[-0.16, -0.18], [-0.24, 0.05]]], legs: [[[0.16, -0.12], [0.26, 0.02]], [[0.18, -0.08], [0.3, 0.03]]], nod: 0.2 };
const WALK: Pose = { hip: [0, -0.46], neck: [0.03, -0.78], arms: [[[-0.1, -0.62], [-0.14, -0.48]], [[0.12, -0.6], [0.2, -0.5]]], legs: [[[-0.05, -0.24], [-0.16, 0]], [[0.09, -0.25], [0.13, 0]]], nod: 0.2 };
const THROW: Pose = { hip: [0, -0.44], neck: [-0.06, -0.75], arms: [[[0.12, -0.72], [0.26, -0.74]], [[-0.22, -0.72], [-0.32, -0.56]]], legs: [[[-0.09, -0.22], [-0.16, 0]], [[0.1, -0.24], [0.16, 0]]] };
const WATCH: Pose = { hip: [0, -0.04], neck: [-0.06, -0.36], arms: [[[-0.14, -0.2], [-0.2, 0]], [[0.08, -0.2], [0.18, -0.16]]], legs: [[[0.15, -0.18], [0.28, 0]], [[0.18, -0.15], [0.32, 0.02]]], nod: -0.1 };
const STAMP: Pose = { hip: [0, -0.46], neck: [-0.01, -0.77], arms: [[[-0.18, -0.8], [-0.28, -0.94]], [[0.18, -0.8], [0.27, -0.95]]], legs: [[[-0.04, -0.23], [-0.06, 0]], [[0.14, -0.38], [0.16, -0.18]]], nod: 0.2 };

/** Kayak 2 long with one or two paddlers. */
function kayak(ctx: Ctx, hull: string, trim: string, crew: readonly Look[], paddle: string) {
  const seats = crew.length > 1 ? [-0.34, 0.3] : [0];
  for (const [i, x] of seats.entries()) place(ctx, x, -0.12, 0.86, () => figure(ctx, crew[i], ROW));
  ctx.fillStyle = hull;
  ctx.beginPath();
  ctx.moveTo(-1.04, -0.2);
  ctx.quadraticCurveTo(-0.6, -0.12, 0, -0.13);
  ctx.quadraticCurveTo(0.62, -0.13, 1.08, -0.22);
  ctx.quadraticCurveTo(0.84, 0.05, 0.4, 0.06);
  ctx.lineTo(-0.42, 0.06);
  ctx.quadraticCurveTo(-0.84, 0.04, -1.04, -0.2);
  ctx.fill();
  curve(ctx, trim, 0.025, [[-0.98, -0.14], [-0.5, -0.05], [0.5, -0.05], [1.0, -0.15]]);
  for (const x of seats) {
    line(ctx, paddle, 0.03, [[x - 0.1, -0.74], [x + 0.42, 0.06]]);
    for (const [px, py, turn] of [[x - 0.13, -0.79, 0.57], [x + 0.45, 0.1, 0.57]]) disc(ctx, paddle, px, py, 0.11, 0.05, turn + 0.45);
  }
}

function rowBoat(ctx: Ctx, hull: string, trim: string, crew: readonly Look[]) {
  place(ctx, 0.42, -0.16, 0.86, () => figure(ctx, crew[0], TRAIL), 0, -1);
  place(ctx, -0.36, -0.16, 0.86, () => figure(ctx, crew[1 % crew.length], TRAIL));
  ctx.fillStyle = hull;
  ctx.beginPath();
  ctx.moveTo(-0.84, -0.28);
  ctx.quadraticCurveTo(0, -0.12, 0.9, -0.32);
  ctx.quadraticCurveTo(0.76, 0.06, 0.44, 0.07);
  ctx.lineTo(-0.5, 0.07);
  ctx.quadraticCurveTo(-0.76, 0.04, -0.84, -0.28);
  ctx.fill();
  curve(ctx, trim, 0.03, [[-0.82, -0.26], [0, -0.11], [0.88, -0.3]]);
}

const DOLPHIN: readonly Dot[] = [[1.02, 0.14], [0.86, -0.02], [0.68, -0.2], [0.34, -0.42], [-0.1, -0.46], [-0.52, -0.28], [-0.86, 0.06], [-0.9, 0.13], [-0.5, -0.05], [-0.1, -0.15], [0.3, -0.11], [0.62, 0.02], [0.82, 0.13]];

function dolphin(ctx: Ctx, body: string, belly: string) {
  shape(ctx, body, [[0.06, -0.4], [-0.1, -0.68], [-0.2, -0.74], [-0.2, -0.56], [-0.26, -0.38]]);
  shape(ctx, body, [[-0.82, 0.02], [-1.14, -0.04], [-1.0, 0.16], [-1.04, 0.38], [-0.8, 0.14]]);
  shape(ctx, body, DOLPHIN);
  shape(ctx, belly, [[0.94, 0.12], [0.72, 0.0], [0.4, -0.16], [-0.1, -0.22], [-0.1, -0.16], [0.3, -0.11], [0.62, 0.02], [0.82, 0.12]]);
  shape(ctx, body, [[0.42, -0.18], [0.3, 0.04], [0.16, 0.14], [0.2, -0.14]]);
}

function fish(ctx: Ctx, body: string) {
  shape(ctx, body, [[0.9, 0], [0.4, -0.3], [-0.2, -0.26], [-0.6, -0.04], [-0.98, -0.32], [-0.9, 0], [-0.98, 0.32], [-0.6, 0.05], [-0.2, 0.26], [0.4, 0.28]]);
  poly(ctx, body, [[0.2, -0.24], [-0.1, -0.52], [-0.24, -0.22]]);
}

/** Dog that shakes itself: ears and tail fly. */
function wetDog(ctx: Ctx, coat: string) {
  for (const [x0, x1] of [[-0.26, -0.4], [-0.16, -0.2], [0.18, 0.18], [0.28, 0.4]]) line(ctx, coat, 0.1, [[x0, -0.4], [x1, -0.03]]);
  shape(ctx, coat, [[-0.4, -0.42], [-0.34, -0.64], [0, -0.68], [0.32, -0.7], [0.4, -0.46], [0.2, -0.32], [-0.24, -0.32]]);
  curve(ctx, coat, 0.08, [[-0.36, -0.56], [-0.54, -0.7], [-0.5, -0.9]]);
  disc(ctx, coat, 0.44, -0.84, 0.19, 0.17, -0.3);
  shape(ctx, coat, [[0.5, -0.92], [0.76, -0.86], [0.78, -0.74], [0.54, -0.7]]);
  shape(ctx, coat, [[0.38, -0.96], [0.26, -1.18], [0.14, -1.16], [0.24, -0.88]]);
  shape(ctx, coat, [[0.5, -0.98], [0.56, -1.2], [0.7, -1.18], [0.62, -0.9]]);
  line(ctx, coat, 0.2, [[0.2, -0.58], [0.4, -0.78]]);
}

function swan(ctx: Ctx, coat: string, beak: string) {
  shape(ctx, coat, [[-0.72, -0.34], [-0.4, -0.5], [-0.04, -0.42], [0.36, -0.24], [0.3, 0.02], [-0.3, 0.04], [-0.56, -0.1]]);
  curve(ctx, coat, 0.12, [[0.26, -0.14], [0.48, -0.36], [0.3, -0.66], [0.44, -0.86]]);
  disc(ctx, coat, 0.48, -0.87, 0.1, 0.08);
  poly(ctx, beak, [[0.55, -0.9], [0.74, -0.8], [0.54, -0.8]]);
}

type Scene = (stage: Stage, x: number, y: number, s: number, dir: number, rand: Rand, looks: readonly Look[]) => void;

const SCENES: readonly Scene[] = [
  // One kayak at speed
  (stage, x, y, s, dir, rand, looks) => {
    const { ctx, paint } = stage;
    const dust = stage.dust();
    const size = s * 0.21;
    haze(stage, x - dir * size * 0.4, y + size * 0.1, size * 1.9, size * 0.5);
    wake(stage, dust, rand, x - dir * size * 0.6, y + size * 0.06, s, dir, 0.95, 1);
    edged(ctx, x, y, size, dir, paint.sparks[3], Math.max(1, s * 0.0045), (color) => kayak(ctx, color ?? paint.body, color ?? paint.sparks[0], looks.slice(0, 1).map((look) => plainLook(look, color)), color ?? lerpColor(paint.body, paint.sparks[2], 0.4)));
    stream(stage, dust, rand, [[x + dir * size * 1.06, y - size * 0.06], [x + dir * size * 0.5, y + size * 0.1], [x - dir * size * 0.5, y + size * 0.1], [x - dir * size, y + size * 0.02]], s * 0.011, 0.3, 1);
    rings(stage, dust, rand, x + dir * size * 0.46, y + size * 0.14, s * 0.07, 1, 2);
    spray(dust, rand, x + dir * size * 0.46, y + size * 0.1, s * 0.075, 1, -dir * 0.4, 34);
    dust.paint();
  },
  // Dolphins over and under the water
  (stage, x, y, s, dir, rand) => {
    const { ctx, paint } = stage;
    const dust = stage.dust();
    for (const [dx, dy, size, turn] of [[0, 0, 0.19, -0.08], [-0.38, 0.09, 0.155, 0.16]]) {
      const [px, py, r] = [x + dir * dx * s, y + dy * s, size * s];
      haze(stage, px, py + r * 0.42, r * 1.6, r * 0.4, 0.8);
      // The way it flew
      const arc = Array.from({ length: 9 }, (_, i): Dot => {
        const t = i / 8;
        return [px - dir * r * (0.75 + t * 0.95), py - r * 0.02 + r * (t * t * 0.62 - t * 0.04)];
      });
      stream(stage, dust, rand, arc, s * 0.011, 0.4, 0.95);
      rings(stage, dust, rand, px - dir * r * 1.7, py + r * 0.6, r * 0.8, 0.8);
      spray(dust, rand, px - dir * r * 1.68, py + r * 0.58, r * 0.6, 0.85, 0, 26);
      const cos = Math.cos(turn);
      const sin = Math.sin(turn);
      edged(ctx, px, py, r, dir, paint.sparks[3], Math.max(1, s * 0.004), (color) => dolphin(ctx, color ?? paint.body, color ?? lerpColor(paint.body, paint.sparks[1], 0.5)), turn);
      for (let i = 0; i < 46; i++) {
        const [ax, ay] = between(DOLPHIN[(6 + (i % 7)) % DOLPHIN.length], DOLPHIN[(7 + (i % 7)) % DOLPHIN.length], rand());
        const drop = rand() ** 2 * 0.5;
        dust.add(px + dir * (ax * cos - ay * sin) * r, py + (ax * sin + ay * cos + drop) * r, s * 0.006, 1 - drop * 1.7);
      }
    }
    dust.paint();
  },
  // Fish that jump, one after the other
  (stage, x, y, s, dir, rand) => {
    const { ctx, paint } = stage;
    const dust = stage.dust();
    for (let i = 0; i < 4; i++) {
      const [px, py, r] = [x + dir * (i * 0.16 - 0.24) * s, y + ((i % 2) * 0.05 - 0.02) * s, s * (0.036 + rand() * 0.014)];
      const jump = s * (0.07 + rand() * 0.05);
      const arc = Array.from({ length: 9 }, (_, k): Dot => {
        const t = k / 8;
        return [px + dir * (0.5 - t) * jump * 1.5, py - jump * (1 - (t * 2 - 1) ** 2) * 1.05];
      });
      const top = 2 + (i % 3);
      stream(stage, dust, rand, arc.slice(top), s * 0.007, 0.2, 1);
      rings(stage, dust, rand, arc[8][0], arc[8][1], jump * 0.75, 0.9, 2);
      const [ax, ay] = arc[top];
      const turn = Math.atan2(arc[top - 1][1] - ay, (arc[top - 1][0] - ax) * dir);
      edged(ctx, ax, ay, r, dir, paint.sparks[4], Math.max(0.9, s * 0.0035), (color) => fish(ctx, color ?? paint.body), turn);
    }
    dust.paint();
  },
  // Two in one kayak
  (stage, x, y, s, dir, rand, looks) => {
    const { ctx, paint } = stage;
    const dust = stage.dust();
    const size = s * 0.25;
    haze(stage, x - dir * size * 0.4, y + size * 0.1, size * 1.7, size * 0.44);
    wake(stage, dust, rand, x - dir * size * 0.7, y + size * 0.05, s, dir, 1.05, 1);
    edged(ctx, x, y, size, dir, paint.sparks[3], Math.max(1, s * 0.0045), (color) => kayak(ctx, color ?? lerpColor(paint.body, paint.sparks[0], 0.25), color ?? paint.sparks[0], looks.slice(0, 2).map((look) => plainLook(look, color)), color ?? lerpColor(paint.body, paint.sparks[2], 0.4)));
    stream(stage, dust, rand, [[x + dir * size * 1.06, y - size * 0.06], [x + dir * size * 0.5, y + size * 0.1], [x - dir * size * 0.5, y + size * 0.1], [x - dir * size, y + size * 0.02]], s * 0.011, 0.3, 1);
    for (const at of [0.76, 0.12]) {
      rings(stage, dust, rand, x + dir * size * at, y + size * 0.13, s * 0.06, 0.9, 2);
      spray(dust, rand, x + dir * size * at, y + size * 0.1, s * 0.06, 1, -dir * 0.4, 24);
    }
    dust.paint();
  },
  // Ray that glides under the surface
  (stage, x, y, s, dir, rand) => {
    const { ctx, paint } = stage;
    const dust = stage.dust();
    const r = s * 0.2;
    const outline: readonly Dot[] = [[0.58, 0], [0.4, -0.2], [0.08, -0.56], [-0.3, -0.98], [-0.26, -0.5], [-0.42, -0.16], [-0.5, 0], [-0.42, 0.16], [-0.26, 0.5], [-0.3, 0.98], [0.08, 0.56], [0.4, 0.2]];
    const at = ([px, py]: Dot): Dot => [x + dir * (px - py * 0.1) * r, y + (py * 0.5 + px * 0.06) * r];
    haze(stage, x, y, r * 1.4, r * 0.62, 1.1);
    for (const side of [3, 9]) {
      const [tx, ty] = at(outline[side]);
      stream(stage, dust, rand, Array.from({ length: 8 }, (_, i): Dot => [tx - dir * i * r * 0.17, ty - i * r * 0.03 + Math.sin(i * 0.9) * r * 0.05]), s * 0.009, 0.5, 0.85);
    }
    const tail: Dot[] = Array.from({ length: 8 }, (_, i): Dot => at([-0.42 - i * 0.2, Math.sin(i * 0.8) * 0.06]));
    stream(stage, dust, rand, tail, s * 0.006, 0.2, 0.8);
    shape(ctx, paint.sparks[2], outline.map((p) => at([p[0] * 1.07, p[1] * 1.05])));
    shape(ctx, lerpColor(paint.body, paint.sparks[0], 0.7), outline.map(at));
    for (const p of [[0.12, -0.36], [0.12, 0.36], [-0.12, -0.6], [-0.12, 0.6], [-0.1, -0.3], [-0.1, 0.3], [0.38, -0.1], [0.38, 0.1]] as const) disc(ctx, paint.body, ...at(p), r * 0.05, r * 0.03);
    curve(ctx, paint.sparks[1], Math.max(1, s * 0.004), [at([0.36, 0]), at([0, 0.02]), at([-0.4, 0])]);
    for (let i = 0; i < 90; i++) {
      const k = Math.floor(rand() * outline.length);
      const [px, py] = at(between(outline[k], outline[(k + 1) % outline.length], rand()));
      dust.add(px + (rand() - 0.5) * r * 0.1, py + (rand() - 0.5) * r * 0.1, s * 0.0055, 0.5 + rand() * 0.6);
    }
    dust.paint();
  },
  // Rowing boat adrift: only the hands in the water make light
  (stage, x, y, s, dir, rand, looks) => {
    const { ctx, paint } = stage;
    const dust = stage.dust();
    const size = s * 0.21;
    haze(stage, x, y + size * 0.16, size * 1.5, size * 0.4, 0.8);
    rings(stage, dust, rand, x, y + size * 0.04, size * 1.5, 0.5, 2);
    edged(ctx, x, y, size, dir, paint.sparks[2], Math.max(1, s * 0.004), (color) => rowBoat(ctx, color ?? paint.body, color ?? paint.sparks[0], looks.slice(0, 2).map((look) => plainLook(look, color))));
    for (const at of [-0.6, 0.64]) {
      const [px, py] = [x + dir * at * size, y + size * 0.02];
      stream(stage, dust, rand, Array.from({ length: 7 }, (_, i): Dot => [px - dir * i * size * 0.14, py + size * 0.08 + Math.sin(i) * size * 0.03]), s * 0.009, 0.4, 0.95);
      spray(dust, rand, px, py + size * 0.06, s * 0.03, 1, 0, 14);
    }
    dust.paint();
  },
  // Swimmer
  (stage, x, y, s, dir, rand, looks) => {
    const { ctx, paint } = stage;
    const dust = stage.dust();
    const r = s * 0.13;
    const [look] = looks;
    haze(stage, x - dir * r * 0.4, y, r * 1.7, r * 0.5);
    stream(stage, dust, rand, Array.from({ length: 9 }, (_, i): Dot => [x - dir * r * (0.2 + i * 0.26), y + r * 0.08 + Math.sin(i * 1.3) * r * 0.04]), s * 0.016, 0.55, 1, 1.4);
    edged(ctx, x, y, r, dir, paint.sparks[4], Math.max(1, s * 0.0045), (color) => {
      const own = plainLook(look, color);
      line(ctx, own.skin, 0.075, [[-0.1, -0.02], [0.12, -0.3], [0.4, -0.16], [0.62, 0.02]]);
      curve(ctx, own.top, 0.16, [[0.0, 0], [-0.3, 0.02], [-0.6, 0.05]]);
      place(ctx, 0.14, -0.08, 1.05, () => drawHead(ctx, own), 0.2);
    });
    spray(dust, rand, x + dir * r * 0.62, y, s * 0.05, 1, 0, 24);
    spray(dust, rand, x - dir * r * 1.0, y + r * 0.05, s * 0.05, 0.9, -dir * 0.3, 22);
    rings(stage, dust, rand, x + dir * r * 0.62, y + r * 0.05, r * 0.5, 0.9, 2);
    dust.paint();
  },
  // Paddleboard with a dog on the bow
  (stage, x, y, s, dir, rand, looks) => {
    const { ctx, paint } = stage;
    const dust = stage.dust();
    const size = s * 0.16;
    haze(stage, x - dir * size * 0.4, y + size * 0.04, size * 2, size * 0.5);
    wake(stage, dust, rand, x - dir * size * 0.7, y + size * 0.02, s, dir, 0.7, 0.9);
    edged(ctx, x, y, size, dir, paint.sparks[3], Math.max(1, s * 0.0045), (color) => {
      shape(ctx, color ?? paint.body, [[-1.1, -0.03], [-0.5, -0.08], [0.6, -0.08], [1.16, -0.14], [0.7, 0.03], [-0.6, 0.04]]);
      place(ctx, -0.2, -0.05, 1.05, () => figure(ctx, plainLook(looks[0], color), STANDING));
      line(ctx, color ?? lerpColor(paint.body, paint.sparks[2], 0.4), 0.03, [[0.0, -0.98], [0.04, 0.08]]);
      place(ctx, 0.62, -0.06, 0.62, () => {
        const coat = color ?? lerpColor(paint.body, paint.pale, 0.22);
        shape(ctx, coat, [[-0.28, 0], [-0.28, -0.26], [-0.06, -0.54], [0.12, -0.6], [0.2, -0.4], [0.16, 0]]);
        disc(ctx, coat, 0.14, -0.72, 0.17, 0.15);
        shape(ctx, coat, [[0.18, -0.78], [0.42, -0.7], [0.38, -0.6], [0.18, -0.6]]);
        poly(ctx, coat, [[0.0, -0.8], [0.04, -1.0], [0.16, -0.84]]);
      });
    });
    stream(stage, dust, rand, [[x + dir * size * 1.14, y - size * 0.04], [x + dir * size * 0.4, y + size * 0.05], [x - dir * size * 1.0, y + size * 0.04]], s * 0.01, 0.3, 1, 1.6);
    rings(stage, dust, rand, x - dir * size * 0.14, y + size * 0.12, s * 0.05, 0.95, 2);
    spray(dust, rand, x - dir * size * 0.14, y + size * 0.1, s * 0.045, 1, -dir * 0.3, 18);
    dust.paint();
  },
  // Swans
  (stage, x, y, s, dir, rand) => {
    const { ctx, paint } = stage;
    const dust = stage.dust();
    for (const [dx, dy, size] of [[0, 0, 0.09], [-0.24, 0.05, 0.075], [-0.42, -0.01, 0.045], [-0.52, 0.03, 0.045]]) {
      const [px, py, r] = [x + dir * dx * s, y + dy * s, size * s];
      wake(stage, dust, rand, px - dir * r * 0.4, py, s * (size / 0.15), dir, 0.55, 0.85);
      edged(ctx, px, py, r, dir, paint.sparks[3], Math.max(0.9, s * 0.0035), (color) => swan(ctx, color ?? lerpColor(paint.body, paint.pale, 0.3), color ?? paint.body));
    }
    dust.paint();
  },
  // A shoal that darts away
  (stage, x, y, s, dir, rand) => {
    const { ctx, paint } = stage;
    const dust = stage.dust();
    haze(stage, x, y, s * 0.24, s * 0.08, 0.7);
    for (let i = 0; i < 17; i++) {
      const [px, py] = [x + (rand() - 0.5) * s * 0.4, y + (rand() - 0.5) * s * 0.13];
      const r = s * (0.013 + rand() * 0.008);
      const turn = Math.sin(((px - x) / s) * 7 + ((py - y) / s) * 14) * 0.35;
      stream(stage, dust, rand, Array.from({ length: 5 }, (_, k): Dot => [px - dir * Math.cos(turn) * k * s * 0.022, py - Math.sin(turn) * k * s * 0.016]), s * 0.005, 0.2, 0.9);
      place(ctx, px, py, r, () => fish(ctx, paint.sparks[4]), turn * dir, dir);
    }
    dust.paint();
  },
];

// scheme-mode: semantic — dark water and its living light are mixed from the palette
export const glowingBayKayaks: PatternGenerator = {
  name: 'glowing-bay-kayaks',
  displayName: 'Glowing Bay Kayaks',
  description:
    'A dark night bay where every movement lights up the sea: kayaks and their wakes, paddle splashes, leaping dolphins, fish, a gliding ray, footprints on wet sand and a dog that shakes itself into a star.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const baySize = getParam(options, paramDefs, 'baySize');
    const glowShare = getParam(options, paramDefs, 'glow');
    const force = (glowShare - 0.5) * 2.4;
    const movement = getParam(options, paramDefs, 'movement');
    const granularity = getParam(options, paramDefs, 'granularity');
    const plan = forkRand(rand);
    const sceneAt = forkPlaces(rand);
    const waterAt = forkPlaces(rand);
    const beachAt = forkPlaces(rand);
    const hills = createNoise2D(forkRand(rand));

    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    const unit = short / Math.min(granularity, Math.max(1, short / 60));

    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, pale, hue } = tones;
    const one = pool[0];
    // The bay is dark in every palette: light palettes lend it their darkest colour
    const coloured = pool.filter((color) => rgbToHsl(...hexToRgb(color)).s > 30);
    const dark = rich ? (coloured.length > 0 ? nearestHue(coloured, 215) : hue(222)) : night ? bg : one;
    const shine = rich ? hue(178) : night ? one : lerpColor(bg, pale, 0.3);
    const deep = relight(dark, 13, 55);
    const far = relight(dark, 22, 50);
    const bright = rich ? relight(shine, 62, 85) : shine;
    const paint: Paint = {
      ...tones,
      body: relight(dark, 6, 45),
      sand: rich ? lerpColor(relight(hue(32), 20, 32), deep, 0.35) : lerpColor(deep, shine, 0.16),
      wet: lerpColor(deep, bright, 0.1),
      sparks: [lerpColor(deep, bright, 0.36), lerpColor(deep, bright, 0.62), lerpColor(deep, bright, 0.9), lerpColor(bright, pale, 0.45), lerpColor(bright, pale, 0.85)],
      halo: bright,
    };
    const { body, sand, wet, sparks } = paint;
    const stage: Stage = { ctx, paint, force, reach: 0.7 + movement * 0.4, dust: () => makeDust(ctx, sparks, force) };
    /** People keep a hint of their colours in the dark. */
    const dim = (look: Look): Look => {
      const under = (color: string, share: number) => lerpColor(body, color, share);
      return { skin: under(look.skin, 0.42), hair: body, top: under(look.top, 0.34), low: under(look.low, 0.24), shoe: under(look.skin, 0.3), ink: body, style: look.style };
    };

    // ── One camera: the higher the granularity, the higher it stands
    const horizon = height * mix(0.3, 0.16, clamp((granularity - 1) / 2.4, 0, 1));
    const ground = height - horizon;
    const beachHigh = Math.min(height * 0.24, unit * 0.24);
    const shoreTilt = (plan() - 0.5) * unit * 0.1;
    const phase = plan() * TAU;
    const shoreY = (x: number) => height - beachHigh + (x / width - 0.5) * shoreTilt * 2 + Math.sin((x / unit) * 5 + phase) * unit * 0.018 + Math.sin((x / unit) * 11 + phase * 2) * unit * 0.007;
    const vanish = width * (0.35 + plan() * 0.3);
    const back = (ground / unit) * 1.5;
    const near = (z: number) => 1 / (1 + z / back);

    // ── Night sky, hills that keep still
    const air = ctx.createLinearGradient(0, 0, 0, horizon);
    air.addColorStop(0, relight(dark, 9, 50));
    air.addColorStop(1, relight(dark, 27, 45));
    ctx.fillStyle = air;
    ctx.fillRect(0, 0, width, horizon + 1);
    const star = lerpColor(relight(dark, 18, 40), pale, 0.42);
    for (let row = 0; row * unit * 0.09 < horizon; row++) {
      for (let col = 0; col * unit * 0.09 < width; col++) {
        const [there, dx, dy, size] = rolls(waterAt(col, row + 9000), 4);
        if (there < 0.36) disc(ctx, star, (col + dx) * unit * 0.09, (row + dy) * unit * 0.09, Math.max(0.6, unit * (0.0012 + size * 0.002)));
      }
    }
    for (const [layer, tone] of [0.24, 0.15, 0.08].entries()) {
      const high = unit * (0.11 - layer * 0.026);
      const wide = unit * (0.9 - layer * 0.2);
      ctx.fillStyle = relight(dark, tone * 72, 42);
      ctx.beginPath();
      ctx.moveTo(-2, horizon + 1);
      for (let i = 0; i <= Math.ceil(width / (unit * 0.03)); i++) {
        const x = i * unit * 0.03;
        const rise = clamp(hills(x / wide + layer * 9, layer * 5) * 0.8 + 0.34, 0, 1);
        ctx.lineTo(x, horizon - rise * high * (0.6 + 0.4 * Math.abs(hills((x / wide) * 5, 3 + layer))));
      }
      ctx.lineTo(width + 2, horizon + 1);
      ctx.fill();
    }

    // ── Water
    const sea = ctx.createLinearGradient(0, horizon, 0, height);
    sea.addColorStop(0, far);
    sea.addColorStop(0.4, relight(dark, 16, 55));
    sea.addColorStop(1, deep);
    ctx.fillStyle = sea;
    ctx.fillRect(0, horizon, width, ground + 1);
    for (let row = 0, y = horizon + 2; y < height; row++) {
      const t = (y - horizon) / ground;
      const s = unit * mix(0.12, 1, t);
      for (let col = -1; col * s * 0.34 < width; col++) {
        const [there, dx, long, tone] = rolls(waterAt(col, row), 4);
        if (there > 0.6) continue;
        const [x, w] = [(col + dx) * s * 0.34, s * (0.04 + long * 0.08)];
        curve(ctx, lerpColor(deep, tone < 0.5 ? far : body, 0.75), Math.max(0.8, s * 0.007), [[x - w, y], [x - w * 0.3, y - s * 0.006], [x + w * 0.4, y + s * 0.004], [x + w, y]]);
      }
      y += Math.max(2.5, s * 0.055);
    }

    // ── Everything that moves on the water, far to near
    const rows: { z: number; row: number }[] = [];
    const first = back * (ground / (ground - beachHigh * 1.75) - 1);
    let z = first;
    for (let row = 0; row < 32; row++) {
      if (unit * near(z) * baySize < 9 && row > 1) break;
      rows.push({ z, row });
      z += 0.4 * baySize * (1 + z / back) + (z - first) * 0.1;
    }
    const deck = Math.floor(plan() * SCENES.length);
    for (const { z: depth, row } of rows.reverse()) {
      const s = unit * near(depth) * baySize * 1.3;
      const pitch = s * 0.96;
      const cols = Math.ceil(width / pitch / 2) + 1;
      for (let col = -cols; col <= cols; col++) {
        const own = sceneAt(col, row);
        const [there, dx, dy, side, swap] = rolls(own, 5);
        const crew = [dress(tones, deep, own), dress(tones, deep, own)].map(dim);
        const sceneRand = forkRand(own);
        if (there > 0.16 + movement * 0.84) continue;
        const x = width / 2 + (vanish - width / 2) * 0.2 + (col + (row % 2 ? 0.5 : 0) + (dx - 0.5) * 0.36) * pitch;
        const y = horizon + ground * near(depth) + (dy - 0.5) * s * 0.26;
        if (x < -s * 0.6 || x > width + s * 0.6) continue;
        if (s < 46) {
          if (swap < 0.45) continue;
          // Too far out to tell who it is: only the light shows
          const spark = stage.dust();
          const dir = side < 0.5 ? 1 : -1;
          stream(stage, spark, sceneRand, [[x, y], [x - dir * s * 0.3, y], [x - dir * s * 0.7, y + s * 0.02]], Math.max(0.8, s * 0.02), 0.3, 0.9);
          spark.paint();
          continue;
        }
        const which = (((deck + col * 3 + row * 4 + (swap < 0.25 ? 1 : 0)) % SCENES.length) + SCENES.length) % SCENES.length;
        SCENES[which](stage, x, y, s, side < 0.5 ? 1 : -1, sceneRand, crew);
      }
    }

    // ── Beach: wet sand, a last wave, and what goes on there
    const trace = (offset: number) => {
      ctx.beginPath();
      ctx.moveTo(-4, height + 4);
      for (let i = 0; i <= Math.ceil(width / (unit * 0.04)) + 1; i++) ctx.lineTo(i * unit * 0.04 - 4, shoreY(i * unit * 0.04 - 4) + offset);
      ctx.lineTo(width + 8, height + 4);
      ctx.closePath();
    };
    ctx.fillStyle = withAlpha(paint.halo, 0.1 + force * 0.08);
    trace(-unit * 0.05);
    ctx.fill();
    ctx.fillStyle = withAlpha(paint.halo, 0.12 + force * 0.1);
    trace(-unit * 0.022);
    ctx.fill();
    ctx.fillStyle = wet;
    trace(0);
    ctx.fill();
    ctx.fillStyle = sand;
    trace(unit * 0.085);
    ctx.fill();
    const surf = stage.dust();
    const surfRand = forkRand(waterAt(1, 12345));
    const long = Math.ceil(width / (unit * 0.03));
    for (const [offset, power] of [[-0.05, 0.55], [-0.022, 0.75], [0, 1]]) {
      const points = Array.from({ length: long + 1 }, (_, i): Dot => [i * unit * 0.03, shoreY(i * unit * 0.03) + offset * unit]);
      for (let i = 0; i < long; i++) {
        const swell = clamp(0.62 + hills((points[i][0] / unit) * 2.2 + offset * 90, 40) * 0.9, 0.12, 1) * power;
        line(ctx, withAlpha(sparks[clamp(Math.round(swell * 4), 0, 4)], 0.35 + swell * 0.6), Math.max(1, unit * 0.007 * (0.5 + swell)), [points[i], points[i + 1]]);
        const count = Math.ceil(clamp(unit * 0.045, 4, 26) * swell * (0.4 + force * 0.6));
        for (let k = 0; k < count; k++) {
          const [x, y] = between(points[i], points[i + 1], surfRand());
          surf.add(x, y + (surfRand() + surfRand() - 1.2) * unit * 0.026, unit * 0.0052, swell * (0.4 + surfRand() * 0.75));
        }
      }
    }
    surf.paint();

    const person = unit * 0.18 * baySize;
    const span = unit * 0.66 * baySize;
    const spots = Math.ceil(width / span) + 1;
    const beachDeck = Math.floor(plan() * 5);
    const stars: number[] = [];
    for (let i = 0; i < spots; i++) {
      const own = beachAt(i, 0);
      const [dx, side] = rolls(own, 2);
      const crew = [dress(tones, sand, own), dress(tones, sand, own)].map(dim);
      const rand2 = forkRand(own);
      const dir = side < 0.5 ? 1 : -1;
      const x = (i + 0.1 + dx * 0.6) * span;
      const y = shoreY(x) + Math.min(beachHigh * 0.62, unit * 0.075);
      const kind = (i + beachDeck) % 5;
      const rim = Math.max(1, unit * 0.0042);
      const dust = stage.dust();
      if (kind === 0) {
        // The dog becomes a star
        const r = person * 0.92;
        stars.push(x);
        const yy = y + beachHigh * 0.16;
        const [mx, my] = [x, yy - r * 0.55];
        haze(stage, mx, my, r * 2.1, r * 1.9, 1.3);
        for (let k = 0; k < 16; k++) {
          const a = (k / 16) * TAU + 0.1;
          const out = r * (k % 2 ? 1.15 : 1.9);
          const spin = 0.22;
          poly(ctx, withAlpha(paint.halo, 0.32 * (0.4 + force * 0.6)), [[mx + Math.cos(a - 0.13) * r * 0.5, my + Math.sin(a - 0.13) * r * 0.5], [mx + Math.cos(a + spin * 0.8) * out, my + Math.sin(a + spin * 0.8) * out], [mx + Math.cos(a + 0.13) * r * 0.5, my + Math.sin(a + 0.13) * r * 0.5]]);
          stream(stage, dust, rand2, Array.from({ length: 7 }, (_, j): Dot => {
            const t = j / 6;
            return [mx + Math.cos(a + t * spin) * mix(r * 0.42, out, t), my + Math.sin(a + t * spin) * mix(r * 0.42, out, t)];
          }), unit * 0.0075, 0.3, 1.25, 1.4);
        }
        edged(ctx, x, yy, r, dir, sparks[4], rim * 1.2, (color) => wetDog(ctx, color ?? body));
        for (let k = 0; k < 90; k++) {
          const a = rand2() * TAU;
          const out = r * (0.62 + rand2() ** 1.6 * 1.1);
          dust.add(mx + Math.cos(a) * out, my + Math.sin(a) * out * 0.95, unit * 0.005, 1.1 - (out / r - 0.6) * 0.75);
        }
        rings(stage, dust, rand2, x, yy + r * 0.02, r * 0.7, 0.9, 2);
      } else if (kind === 1 || kind === 3) {
        // Footprints that glow until the sand forgets them
        for (let k = 1; k < 13; k++) {
          const [px, power] = [x - dir * k * person * 0.29, 1.05 - k * 0.078];
          const py = shoreY(px) + Math.min(beachHigh * 0.62, unit * 0.075) + (k % 2 ? 1 : -1) * person * 0.07;
          const tone = sparks[clamp(Math.round(power * 4.2), 0, 4)];
          haze(stage, px, py, person * 0.17, person * 0.08, power);
          place(ctx, px, py, person * 1.15, () => {
            shape(ctx, withAlpha(tone, 0.4 + power * 0.55), [[-0.085, -0.004], [-0.06, -0.026], [0, -0.02], [0.05, -0.036], [0.078, -0.006], [0.05, 0.026], [0, 0.014], [-0.06, 0.022]]);
            for (const [tx, ty] of [[0.098, -0.022], [0.104, -0.006], [0.1, 0.01], [0.086, 0.023]]) disc(ctx, withAlpha(tone, 0.4 + power * 0.55), tx, ty, 0.012, 0.007);
          }, dir * (k % 2 ? 0.14 : -0.1), dir);
          for (let j = 0; j < 9 * power; j++) dust.add(px + (rand2() - 0.5) * person * 0.26, py + (rand2() - 0.5) * person * 0.13, unit * 0.0036, power * (0.4 + rand2() * 0.7));
        }
        rings(stage, dust, rand2, x + dir * person * 0.1, y, person * 0.2, 1, 2);
        edged(ctx, x, y, person, dir, sparks[2], rim * 0.8, (color) => figure(ctx, plainLook(crew[0], color), WALK));
        if (kind === 3) edged(ctx, x + dir * person * 0.34, y - person * 0.02, person * 0.62, dir, sparks[2], rim * 0.8, (color) => figure(ctx, plainLook(crew[1], color), WALK));
      } else if (kind === 2) {
        // These two sit still, so they stay dark
        for (const [k, at] of [-0.2, 0.2].entries()) place(ctx, x + at * person, y + person * 0.14, person, () => figure(ctx, crew[k], WATCH), 0, dir);
        // A child stamps in the last of the wave
        const px = x + dir * person * 1.5;
        const py = shoreY(px) + unit * 0.012;
        haze(stage, px, py, person * 0.7, person * 0.24);
        rings(stage, dust, rand2, px, py, person * 0.55, 1);
        for (const lean of [-0.7, 0.7]) spray(dust, rand2, px + lean * person * 0.1, py, person * 0.6, 1, lean, 34);
        edged(ctx, px, py, person * 0.72, dir, sparks[3], rim, (color) => figure(ctx, plainLook(crew[1], color), STAMP));
      } else {
        // A flat stone hops over the bay
        edged(ctx, x, y + person * 0.05, person, dir, sparks[1], rim * 0.7, (color) => figure(ctx, plainLook(crew[0], color), THROW));
        let [px, py, hop] = [x + dir * person * 1.3, shoreY(x + dir * person * 1.3) - unit * 0.05, unit * 0.13];
        for (let k = 0; k < 5; k++) {
          rings(stage, dust, rand2, px, py, hop * 0.42, 1 - k * 0.08, 2);
          spray(dust, rand2, px, py, hop * 0.34, 1, dir * 0.4, 16);
          const [nx, ny] = [px + dir * hop, py - hop * 0.34];
          if (k < 4) {
            const [ax, ay, high] = [px, py, hop * 0.42];
            const arc = Array.from({ length: 9 }, (_, j): Dot => [mix(nx, ax, j / 8), mix(ny, ay, j / 8) - high * (1 - ((j / 8) * 2 - 1) ** 2)]);
            for (const [ex, ey] of arc) dust.add(ex, ey, unit * 0.0034, 0.6);
          }
          [px, py, hop] = [nx, ny, hop * 0.8];
        }
      }
      dust.paint();
    }
    // A palm on the sand frames the bay
    const [there, edge, lean] = rolls(beachAt(0, 77), 3);
    const size = Math.min(unit * 0.62, height * 0.62);
    // Never in front of the dog
    const covers = (at: number) => stars.some((x) => Math.abs(x - at) < size * 0.5 + person);
    const root = [width - size * 0.06, size * 0.06].sort((a, b) => (edge < 0.5 ? b - a : a - b)).find((at) => !covers(at));
    if (there < 0.6 && root !== undefined) place(ctx, root, height + size * 0.04, size, () => palm(ctx, body, body, relight(dark, 9, 40), (root > width / 2 ? -1 : 1) * (0.4 + lean * 0.4)));
    ctx.restore();
  },
};
