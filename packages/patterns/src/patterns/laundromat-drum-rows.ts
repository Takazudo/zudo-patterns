import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hslToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHex,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  forkPlaces,
  forkRand,
  hasWarmth,
  nearestHue,
  traceClosedPath,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'machineSize', label: 'Machine Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spin', label: 'Spin (gentle to full speed)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.45 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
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
    ctx.bezierCurveTo(
      from[0] + (to[0] - before[0]) / 6,
      from[1] + (to[1] - before[1]) / 6,
      to[0] - (after[0] - from[0]) / 6,
      to[1] - (after[1] - from[1]) / 6,
      to[0],
      to[1],
    );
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
  if (style > 0.55 && style < 0.78) {
    ctx.fillStyle = hair;
    ctx.beginPath();
    ctx.roundRect(-0.115, -0.07, 0.13, 0.2, 0.06);
    ctx.fill();
  }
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
  if (style < 0.16) {
    // Short beard
    ctx.beginPath();
    ctx.ellipse(0.02, 0.055, 0.07, 0.055, 0, -0.1, Math.PI * 0.95);
    ctx.fill();
  }
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.beginPath();
  if (asleep) {
    ctx.lineWidth = 0.012;
    ctx.arc(0.045, 0.0, 0.018, 0.15 * Math.PI, 0.85 * Math.PI);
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
  const shade = lerpColor(top, look.ink, 0.22);
  if (arms.length > 1) arm(arms[0], shade);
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

type CatPose = 'sit' | 'sleep' | 'walk';
/** About 1 tall when it sits, paws on y = 0, facing right. */
function cat(ctx: Ctx, coat: string, mark: string, eye: string, pose: CatPose) {
  const face = (x: number, y: number, asleep: boolean) => {
    poly(ctx, coat, [[x - 0.23, y - 0.05], [x - 0.21, y - 0.34], [x - 0.02, y - 0.18]]);
    poly(ctx, coat, [[x + 0.23, y - 0.05], [x + 0.21, y - 0.34], [x + 0.02, y - 0.18]]);
    disc(ctx, coat, x, y, 0.24, 0.2);
    disc(ctx, mark, x, y + 0.09, 0.1, 0.075);
    if (asleep) {
      ctx.strokeStyle = eye;
      ctx.lineWidth = 0.03;
      ctx.lineCap = 'round';
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(x + side * 0.1, y - 0.02, 0.045, 0.1 * Math.PI, 0.9 * Math.PI);
        ctx.stroke();
      }
    } else for (const side of [-1, 1]) disc(ctx, eye, x + side * 0.1, y - 0.01, 0.032, 0.042);
    disc(ctx, eye, x, y + 0.055, 0.024, 0.017);
  };
  if (pose === 'sit') {
    curve(ctx, coat, 0.1, [[-0.2, -0.07], [-0.46, -0.08], [-0.52, -0.3], [-0.42, -0.42]]);
    ctx.fillStyle = coat;
    ctx.beginPath();
    ctx.moveTo(-0.3, 0);
    ctx.bezierCurveTo(-0.4, -0.35, -0.12, -0.45, -0.08, -0.68);
    ctx.lineTo(0.2, -0.66);
    ctx.bezierCurveTo(0.2, -0.4, 0.26, -0.2, 0.24, 0);
    ctx.fill();
    disc(ctx, mark, 0.12, -0.42, 0.085, 0.14);
    face(0.07, -0.76, false);
  } else if (pose === 'sleep') {
    disc(ctx, coat, 0, -0.2, 0.5, 0.24);
    curve(ctx, mark, 0.09, [[-0.42, -0.12], [-0.2, -0.03], [0.1, -0.05], [0.2, -0.08]]);
    face(0.3, -0.26, true);
  } else {
    curve(ctx, coat, 0.09, [[-0.42, -0.42], [-0.62, -0.5], [-0.62, -0.78], [-0.76, -0.84]]);
    for (const [x, end] of [[-0.36, -0.42], [-0.22, -0.16], [0.2, 0.12], [0.32, 0.4]]) curve(ctx, coat, 0.1, [[x, -0.32], [(x + end) / 2, -0.16], [end, -0.05]]);
    ctx.fillStyle = coat;
    ctx.beginPath();
    ctx.roundRect(-0.48, -0.54, 0.92, 0.32, 0.16);
    ctx.fill();
    face(0.5, -0.62, false);
  }
}

// ── Clothes, about 1 across around (0, 0) ───────────────────────────────────

type Garment = (ctx: Ctx, color: string, trim: string) => void;

const shirt: Garment = (ctx, color, trim) => {
  const outline: Dot[] = [[-0.16, -0.42], [0.16, -0.42], [0.48, -0.24], [0.38, -0.02], [0.25, -0.1], [0.27, 0.44], [-0.27, 0.44], [-0.25, -0.1], [-0.38, -0.02], [-0.48, -0.24]];
  poly(ctx, color, outline);
  for (const y of [0.02, 0.2]) rect(ctx, trim, -0.255, y, 0.51, 0.09);
  ctx.fillStyle = trim;
  ctx.beginPath();
  ctx.arc(0, -0.42, 0.13, 0, Math.PI);
  ctx.fill();
};
const sock: Garment = (ctx, color, trim) => {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(-0.22, -0.46);
  ctx.lineTo(0.08, -0.46);
  ctx.lineTo(0.09, 0.02);
  ctx.bezierCurveTo(0.12, 0.12, 0.46, 0.12, 0.44, 0.3);
  ctx.bezierCurveTo(0.42, 0.46, 0.1, 0.42, -0.08, 0.38);
  ctx.bezierCurveTo(-0.26, 0.34, -0.22, 0.1, -0.22, -0.46);
  ctx.fill();
  rect(ctx, trim, -0.24, -0.48, 0.34, 0.13, 0.04);
  rect(ctx, trim, -0.215, -0.22, 0.3, 0.07);
  disc(ctx, trim, 0.34, 0.28, 0.1, 0.095);
  disc(ctx, trim, -0.12, 0.26, 0.09, 0.09);
};
const trousers: Garment = (ctx, color, trim) => {
  poly(ctx, color, [[-0.24, -0.48], [0.24, -0.48], [0.38, 0.46], [0.12, 0.48], [0, -0.1], [-0.12, 0.48], [-0.38, 0.46]]);
  rect(ctx, trim, -0.25, -0.49, 0.5, 0.09);
  poly(ctx, trim, [[-0.365, 0.36], [-0.105, 0.38], [-0.12, 0.48], [-0.38, 0.46]]);
  poly(ctx, trim, [[0.365, 0.36], [0.105, 0.38], [0.12, 0.48], [0.38, 0.46]]);
};
const gown: Garment = (ctx, color, trim) => {
  poly(ctx, color, [[-0.18, -0.48], [-0.08, -0.36], [0.08, -0.36], [0.18, -0.48], [0.14, -0.06], [0.42, 0.42], [0, 0.5], [-0.42, 0.42], [-0.14, -0.06]]);
  rect(ctx, trim, -0.15, -0.1, 0.3, 0.07);
  for (const [x, y] of [[-0.18, 0.26], [0.02, 0.18], [0.2, 0.3], [0, 0.38]]) disc(ctx, trim, x, y, 0.045);
};
const towel: Garment = (ctx, color, trim) => {
  const wave = (from: number, to: number): Dot[] => [[from, -0.36], [from + (to - from) * 0.3, -0.42], [from + (to - from) * 0.7, -0.32], [to, -0.38], [to + 0.05, 0], [to, 0.36], [from + (to - from) * 0.7, 0.42], [from + (to - from) * 0.3, 0.32], [from, 0.38], [from + 0.05, 0]];
  shape(ctx, color, wave(-0.46, 0.44));
  for (const x of [-0.34, 0.24]) shape(ctx, trim, wave(x, x + 0.09));
};
const briefs: Garment = (ctx, color, trim) => {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(-0.44, -0.3);
  ctx.lineTo(0.44, -0.3);
  ctx.lineTo(0.42, 0.02);
  ctx.quadraticCurveTo(0.12, 0.06, 0.1, 0.34);
  ctx.lineTo(-0.1, 0.34);
  ctx.quadraticCurveTo(-0.12, 0.06, -0.42, 0.02);
  ctx.closePath();
  ctx.fill();
  rect(ctx, trim, -0.45, -0.34, 0.9, 0.1);
  for (const [x, y] of [[-0.2, -0.08], [0.04, 0.04], [0.22, -0.1]]) disc(ctx, trim, x, y, 0.05);
};
const GARMENTS: readonly Garment[] = [shirt, sock, trousers, gown, towel, briefs, sock];

// ── What turns behind the glass. The window is the circle with radius 1. ────

interface Wash extends Tones {
  ctx: Ctx;
  /** Colour inside the drum, and what stands out from it */
  deep: string;
  bright: string[];
  water: string;
  foam: string;
  rand: Rand;
  /** 0 is still, 1 is full speed */
  speed: number;
  /** Radius of the window in pixels */
  px: number;
}

const tint = (wash: Wash, roll: number) => pick(wash.bright, roll);
const other = (wash: Wash, color: string) => contrastingColor(color, [...withoutColor(wash.bright, color), wash.foam, wash.deep], 1.4);

/** Tapered streak along a circle. */
function streak(ctx: Ctx, color: string, r: number, from: number, long: number, width: number) {
  const steps = Math.max(5, Math.ceil(long / 0.22));
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const [t, a] = [i / steps, from + (i / steps) * long];
    const w = width * Math.sin(Math.min(1, t * 1.25 + 0.12) * Math.PI) ** 0.6 * 0.5;
    ctx.lineTo(Math.cos(a) * (r + w), Math.sin(a) * (r + w));
  }
  for (let i = steps; i >= 0; i--) {
    const [t, a] = [i / steps, from + (i / steps) * long];
    const w = width * Math.sin(Math.min(1, t * 1.25 + 0.12) * Math.PI) ** 0.6 * 0.5;
    ctx.lineTo(Math.cos(a) * (r - w), Math.sin(a) * (r - w));
  }
  ctx.fill();
}

function bubbles(wash: Wash, count: number, place: (a: number, b: number) => Dot, big: number) {
  const { ctx, foam, water } = wash;
  for (let i = 0; i < count; i++) {
    const [a, b, size] = rolls(wash.rand, 3);
    const [x, y] = place(a, b);
    const r = big * (0.45 + size * 0.55);
    disc(ctx, foam, x, y, r);
    if (wash.px * r > 5) {
      disc(ctx, lerpColor(foam, water, 0.35), x + r * 0.12, y + r * 0.12, r * 0.74);
      disc(ctx, foam, x - r * 0.05, y - r * 0.05, r * 0.66);
    }
  }
}

function suds(wash: Wash, level: number, wavy = 0.07) {
  const { ctx, water, foam } = wash;
  ctx.fillStyle = water;
  ctx.beginPath();
  ctx.moveTo(-1.1, 1.1);
  for (let i = 0; i <= 12; i++) ctx.lineTo(-1.1 + (i / 12) * 2.2, level + Math.sin(i * 1.3) * wavy);
  ctx.lineTo(1.1, 1.1);
  ctx.fill();
  ctx.strokeStyle = foam;
  ctx.lineWidth = 0.05;
  ctx.beginPath();
  for (let i = 0; i <= 12; i++) ctx.lineTo(-1.1 + (i / 12) * 2.2, level + Math.sin(i * 1.3) * wavy);
  ctx.stroke();
}

type Load = (wash: Wash) => void;

const tumble: Load = (wash) => {
  const { ctx, rand, speed, deep } = wash;
  const [turn, first, start, count] = rolls(rand, 4);
  const fast = speed > 0.62;
  const n = 5 + Math.floor(count * 2);
  if (fast) {
    // So quick that only streaks are left
    const rings = wash.px < 45 ? 5 : 8;
    for (let ring = 0; ring < rings; ring++) {
      const r = 0.94 - ring * (0.72 / rings);
      let a = rand() * TAU;
      const end = a + TAU * 0.96;
      while (a < end) {
        const [long, tone] = rolls(rand, 2);
        const arc = Math.min(end - a, (0.5 + long * 1.3) / Math.sqrt(r + 0.2));
        streak(ctx, tint(wash, tone), r, a, arc * 0.92, (0.72 / rings) * 1.12);
        a += arc;
      }
    }
    for (let i = 0; i < 5; i++) streak(ctx, wash.foam, 0.3 + rand() * 0.62, rand() * TAU, 0.5 + rand() * 0.5, 0.035);
    return;
  }
  for (let i = 0; i < n; i++) {
    const [push, tone, size, wobble] = rolls(rand, 4);
    const a = turn * TAU + (i / n) * TAU + wobble * 0.3;
    const r = 0.56 + push * 0.1;
    const color = tint(wash, (tone + i * 0.31) % 1);
    if (speed > 0.25) {
      // The path it has come along
      for (const [at, width] of [[r + 0.13, 0.05], [r - 0.06, 0.04]]) streak(ctx, lerpColor(deep, color, 0.5), at, a + 0.35, 0.3 + speed * 0.9, width);
    }
    ctx.save();
    ctx.rotate(a);
    ctx.translate(r, 0);
    ctx.rotate(0.6 + wobble * 1.6);
    ctx.scale(0.56 + size * 0.14, 0.56 + size * 0.14);
    GARMENTS[(Math.floor(first * 7) + Math.floor(start * 3 + 1) * i) % GARMENTS.length](ctx, color, other(wash, color));
    ctx.restore();
  }
};

const heap: Load = (wash) => {
  const { ctx, rand } = wash;
  const spots: Dot[] = [[-0.5, 0.3], [0.45, 0.26], [0, 0.2], [-0.62, 0.62], [0.6, 0.6], [-0.2, 0.6], [0.24, 0.64], [0, 0.9]];
  for (const [i, [x, y]] of spots.entries()) {
    const [tone, turn, kind] = rolls(rand, 3);
    const color = tint(wash, (tone + i * 0.37) % 1);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate((turn - 0.5) * 3);
    ctx.scale(0.86, 0.78);
    pick([towel, shirt, sock, briefs, towel], kind)(ctx, color, other(wash, color));
    ctx.restore();
  }
};

const foamParty: Load = (wash) => {
  const { ctx, rand } = wash;
  suds(wash, -0.05);
  const [tone, second] = rolls(rand, 2);
  for (const [x, y, turn, roll] of [[-0.42, -0.2, -2.7, tone], [0.4, 0.02, 0.4, second]]) {
    const color = tint(wash, roll);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    ctx.scale(0.75, 0.75);
    sock(ctx, color, other(wash, color));
    ctx.restore();
  }
  bubbles(wash, 26, (a, b) => [a * 2 - 1, 0.16 + b * 0.8 + Math.sin(a * 9) * 0.08], 0.2);
  bubbles(wash, 6, (a, b) => [a * 1.5 - 0.75, -0.75 + b * 0.6], 0.09);
};

const teddy: Load = (wash) => {
  const { ctx, rand, deep, ink } = wash;
  const [turn] = rolls(rand, 1);
  const fur = wash.rich ? contrastingColor(deep, [lerpColor(wash.hue(28), wash.pale, 0.2), wash.pale], 2) : tint(wash, 0.9);
  const soft = lerpColor(fur, wash.pale, 0.55);
  const dark = contrastingColor(fur, [ink, deep, wash.pale], 2.5);
  suds(wash, 0.42);
  ctx.save();
  ctx.rotate((turn - 0.5) * 1.5);
  ctx.translate(0, 0.02);
  for (const side of [-1, 1]) {
    disc(ctx, fur, side * 0.34, 0.12, 0.13, 0.25, side * -0.9);
    disc(ctx, fur, side * 0.24, 0.58, 0.17, 0.22, side * 0.4);
    disc(ctx, soft, side * 0.27, 0.66, 0.09, 0.1);
    disc(ctx, fur, side * 0.27, -0.56, 0.14);
    disc(ctx, soft, side * 0.27, -0.55, 0.075);
  }
  disc(ctx, fur, 0, 0.27, 0.31, 0.35);
  disc(ctx, soft, 0, 0.3, 0.19, 0.23);
  disc(ctx, fur, 0, -0.32, 0.36, 0.32);
  disc(ctx, soft, 0, -0.22, 0.16, 0.13);
  disc(ctx, dark, 0, -0.28, 0.055, 0.04);
  for (const side of [-1, 1]) disc(ctx, dark, side * 0.15, -0.39, 0.042, 0.052);
  curve(ctx, dark, 0.028, [[-0.07, -0.2], [0, -0.165], [0.07, -0.2]]);
  const bow = tint(wash, turn);
  poly(ctx, bow === fur ? wash.foam : bow, [[0, -0.01], [-0.17, -0.1], [-0.17, 0.1]]);
  poly(ctx, bow === fur ? wash.foam : bow, [[0, -0.01], [0.17, -0.1], [0.17, 0.1]]);
  ctx.restore();
  bubbles(wash, 13, (a, b) => [a * 2 - 1, 0.62 + b * 0.35], 0.17);
  bubbles(wash, 5, (a, b) => [a * 1.6 - 0.8, -0.8 + b * 0.5], 0.07);
};

const goldfish: Load = (wash) => {
  const { ctx, rand, deep, ink, foam } = wash;
  const [face, turn] = rolls(rand, 2);
  suds(wash, -0.62, 0.05);
  const weed = lerpColor(wash.hue(140), deep, wash.rich ? 0.15 : 0.55);
  for (const x of [-0.66, -0.5, 0.56, 0.74]) curve(ctx, weed, 0.075, [[x, 1], [x + 0.09, 0.62], [x - 0.07, 0.3], [x + 0.06, 0.02 + Math.abs(x) * 0.3]]);
  const body = contrastingColor(wash.water, [wash.hue(18), wash.pale, deep], 1.7);
  const fin = lerpColor(body, wash.pale, 0.4);
  ctx.save();
  ctx.scale(face < 0.5 ? 1 : -1, 1);
  ctx.rotate((turn - 0.5) * 0.5);
  ctx.translate(0.08, 0.08);
  ctx.fillStyle = fin;
  ctx.beginPath();
  ctx.moveTo(-0.32, 0);
  ctx.bezierCurveTo(-0.6, -0.42, -0.85, -0.36, -0.86, -0.24);
  ctx.quadraticCurveTo(-0.66, 0, -0.86, 0.3);
  ctx.bezierCurveTo(-0.8, 0.42, -0.55, 0.38, -0.32, 0);
  ctx.moveTo(-0.2, -0.24);
  ctx.quadraticCurveTo(0, -0.58, 0.22, -0.26);
  ctx.moveTo(-0.08, 0.24);
  ctx.quadraticCurveTo(-0.04, 0.5, 0.16, 0.24);
  ctx.fill();
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.moveTo(-0.42, 0);
  ctx.bezierCurveTo(-0.2, -0.42, 0.34, -0.42, 0.5, 0.02);
  ctx.bezierCurveTo(0.34, 0.4, -0.2, 0.38, -0.42, 0);
  ctx.fill();
  ctx.strokeStyle = fin;
  ctx.lineWidth = 0.035;
  ctx.beginPath();
  for (const x of [-0.2, -0.04, 0.12]) {
    ctx.moveTo(x, -0.14);
    ctx.quadraticCurveTo(x - 0.09, 0, x, 0.14);
  }
  ctx.stroke();
  disc(ctx, wash.pale, 0.31, -0.06, 0.075);
  disc(ctx, contrastingColor(wash.pale, [ink, deep], 3), 0.33, -0.06, 0.038);
  ctx.restore();
  for (const [x, y, r] of [[0.62, -0.3, 0.07], [0.5, -0.46, 0.045], [-0.58, -0.36, 0.055]]) {
    ctx.strokeStyle = foam;
    ctx.lineWidth = 0.03;
    ctx.beginPath();
    ctx.arc(x * (face < 0.5 ? 1 : -1), y, r, 0, TAU);
    ctx.stroke();
  }
};

const sockStorm: Load = (wash) => {
  const { ctx, rand, deep, foam } = wash;
  const [turn] = rolls(rand, 1);
  for (let arm = 0; arm < 3; arm++) streak(ctx, lerpColor(deep, foam, 0.3), 0.42 + arm * 0.22, turn * TAU + arm * 2, 3.2, 0.07);
  const n = 15;
  for (let i = 0; i < n; i++) {
    const [tone, twist] = rolls(rand, 2);
    const t = (i + 0.5) / n;
    const a = turn * TAU + i * 2.4;
    const color = tint(wash, (tone + i * 0.43) % 1);
    ctx.save();
    ctx.rotate(a);
    ctx.translate(0.94 * Math.sqrt(t), 0);
    ctx.rotate(twist * TAU);
    const s = 0.34 + t * 0.12;
    ctx.scale(s, s);
    sock(ctx, color, other(wash, color));
    ctx.restore();
  }
};

const sailor: Load = (wash) => {
  const { ctx, rand, deep, foam } = wash;
  const [tone, lean] = rolls(rand, 2);
  disc(ctx, lerpColor(deep, wash.hue(48), wash.rich ? 0.75 : 0.5), 0.42, -0.5, 0.17);
  suds(wash, 0.28, 0.12);
  const hull = contrastingColor(deep, [tint(wash, tone), foam], 1.6);
  ctx.save();
  ctx.translate(-0.05, 0.24);
  ctx.rotate((lean - 0.5) * 0.6);
  rect(ctx, foam, -0.022, -0.78, 0.044, 0.8);
  poly(ctx, foam, [[0.05, -0.76], [0.05, -0.1], [0.46, -0.1]]);
  poly(ctx, other(wash, hull), [[-0.05, -0.62], [-0.05, -0.1], [-0.34, -0.1]]);
  poly(ctx, hull, [[-0.5, -0.04], [0.54, -0.04], [0.36, 0.22], [-0.34, 0.22]]);
  rect(ctx, foam, -0.5, -0.05, 1.04, 0.055);
  ctx.restore();
  ctx.fillStyle = lerpColor(wash.water, deep, 0.25);
  ctx.beginPath();
  ctx.moveTo(-1.1, 1.1);
  for (let i = 0; i <= 8; i++) ctx.quadraticCurveTo(-1.18 + i * 0.28, 0.3, -1.04 + i * 0.28, 0.48);
  ctx.lineTo(1.2, 1.1);
  ctx.fill();
  bubbles(wash, 14, (a, b) => [a * 2 - 1, 0.7 + b * 0.3], 0.16);
};

const ducks: Load = (wash) => {
  const { ctx, rand, deep, ink } = wash;
  const yellow = contrastingColor(wash.water, [wash.hue(48), wash.pale, deep], 1.4);
  const beak = contrastingColor(yellow, [wash.hue(15), deep, wash.pale], 1.4);
  suds(wash, 0.12, 0.1);
  for (const [x, y, s] of [[0.48, -0.08, 0.52], [-0.42, 0.06, 0.7], [0.3, 0.42, 0.86]]) {
    const [bob, face] = rolls(rand, 2);
    ctx.save();
    ctx.translate(x, y + bob * 0.06);
    ctx.scale(face < 0.5 ? s : -s, s);
    ctx.rotate((bob - 0.5) * 0.4);
    ctx.fillStyle = yellow;
    ctx.beginPath();
    ctx.moveTo(-0.46, -0.16);
    ctx.quadraticCurveTo(-0.24, 0.0, 0.04, -0.06);
    ctx.bezierCurveTo(0.4, -0.08, 0.42, 0.28, 0.06, 0.3);
    ctx.bezierCurveTo(-0.3, 0.32, -0.48, 0.14, -0.46, -0.16);
    ctx.fill();
    disc(ctx, yellow, 0.16, -0.22, 0.2);
    disc(ctx, beak, 0.38, -0.2, 0.11, 0.055);
    disc(ctx, contrastingColor(yellow, [ink, deep, wash.pale], 2.5), 0.2, -0.27, 0.034);
    curve(ctx, lerpColor(yellow, deep, 0.3), 0.04, [[-0.22, 0.06], [-0.06, 0.18], [0.1, 0.08]]);
    ctx.restore();
  }
  bubbles(wash, 15, (a, b) => [a * 2 - 1, 0.68 + b * 0.3], 0.18);
};

const galaxy: Load = (wash) => {
  const { ctx, rand, deep, foam } = wash;
  const [turn, tone] = rolls(rand, 2);
  for (let arm = 0; arm < 4; arm++) {
    const color = tint(wash, (tone + arm * 0.27) % 1);
    for (let i = 0; i < 6; i++) streak(ctx, lerpColor(deep, color, 0.85 - i * 0.1), 0.22 + i * 0.135, turn * TAU + arm * (TAU / 4) + i * 0.52, 0.95, 0.12);
  }
  disc(ctx, foam, 0, 0, 0.15);
  for (let i = 0; i < 22; i++) {
    const [a, r, size] = rolls(rand, 3);
    disc(ctx, foam, Math.cos(a * TAU) * (0.25 + r * 0.7), Math.sin(a * TAU) * (0.25 + r * 0.7), 0.014 + size * 0.018);
  }
  const planet = tint(wash, (tone + 0.5) % 1);
  disc(ctx, deep, 0.44, -0.4, 0.2);
  disc(ctx, planet, 0.44, -0.4, 0.15);
  ctx.strokeStyle = foam;
  ctx.lineWidth = 0.04;
  ctx.beginPath();
  ctx.ellipse(0.44, -0.4, 0.27, 0.07, -0.4, -0.2, Math.PI + 0.2);
  ctx.stroke();
};

const ghostSheet: Load = (wash) => {
  const { ctx, rand, deep, foam, ink } = wash;
  const [turn, tone] = rolls(rand, 2);
  for (const r of [0.86, 0.68]) streak(ctx, lerpColor(deep, tint(wash, tone), 0.6), r, turn * TAU + r * 5, 3.6, 0.09);
  ctx.save();
  ctx.rotate((turn - 0.5) * 0.9);
  shape(ctx, foam, [[0, -0.72], [0.36, -0.52], [0.42, -0.1], [0.66, 0.1], [0.5, 0.26], [0.46, 0.66], [0.24, 0.5], [0.04, 0.76], [-0.16, 0.5], [-0.42, 0.66], [-0.42, 0.24], [-0.68, 0.0], [-0.42, -0.12], [-0.34, -0.52]]);
  const dark = contrastingColor(foam, [ink, deep], 3);
  for (const side of [-1, 1]) disc(ctx, dark, side * 0.13, -0.3, 0.055, 0.085);
  disc(ctx, dark, 0, -0.08, 0.06, 0.075);
  for (const [from, to] of [[-0.2, -0.24], [0.16, 0.2]]) curve(ctx, lerpColor(foam, deep, 0.22), 0.03, [[from, 0.16], [(from + to) / 2, 0.34], [to, 0.5]]);
  ctx.restore();
  bubbles(wash, 6, (a, b) => [Math.cos(a * TAU) * (0.75 + b * 0.15), Math.sin(a * TAU) * (0.75 + b * 0.15)], 0.08);
};

const scarf: Load = (wash) => {
  const { ctx, rand } = wash;
  const [turn, tone] = rolls(rand, 2);
  const color = tint(wash, tone);
  const trim = other(wash, color);
  // One endless striped scarf, wound up
  const steps = 64;
  const at = (i: number, side: number): Dot => {
    const t = i / steps;
    const r = 0.1 + t * 0.78 + side * 0.105;
    const a = turn * TAU + t * TAU * 2.6;
    return [Math.cos(a) * r, Math.sin(a) * r];
  };
  for (let i = 0; i < steps; i++) poly(ctx, Math.floor(i / 4) % 2 ? color : trim, [at(i, -1), at(i + 1.15, -1), at(i + 1.15, 1), at(i, 1)]);
  const [ex, ey] = at(steps, 0);
  const end = turn * TAU + TAU * 2.6 + Math.PI / 2;
  for (const side of [-0.09, -0.03, 0.03, 0.09]) {
    const [nx, ny] = [Math.cos(end + Math.PI / 2) * side, Math.sin(end + Math.PI / 2) * side];
    line(ctx, trim, 0.035, [[ex + nx, ey + ny], [ex + nx + Math.cos(end) * 0.15, ey + ny + Math.sin(end) * 0.15]]);
  }
};

/** The big window shows the loads with most to see. */
const LOADS: readonly Load[] = [tumble, teddy, tumble, goldfish, sockStorm, foamParty, tumble, ducks, heap, scarf, tumble, sailor, ghostSheet, tumble, galaxy, heap];
const HERO_LOADS: readonly Load[] = [sockStorm, goldfish, tumble, teddy, galaxy, sailor, ducks, ghostSheet];

/** One machine, 1 wide and 1.06 high, its lower left corner at (0, 0). */
function machine(wash: Wash, load: Load, body: string, panel: string, own: Rand) {
  const { ctx, ink, pale, foam, deep } = wash;
  const [dial, light, clock, drawer] = rolls(own, 4);
  const [cx, cy, r] = [0.5, -0.455, 0.345];
  const edge = lerpColor(body, ink, 0.28);
  const fine = wash.px > 36;
  rect(ctx, edge, 0.012, -1.045, 0.976, 1.045, 0.045);
  rect(ctx, body, 0.012, -1.045, 0.95, 1.02, 0.045);
  // Panel with drawer, dial, clock and lamps
  rect(ctx, panel, 0.05, -1.005, 0.88, 0.145, 0.025);
  rect(ctx, lerpColor(panel, pale, 0.45), 0.075, -0.98, 0.24, 0.095, 0.015);
  if (fine) rect(ctx, lerpColor(panel, ink, 0.4), 0.13 + drawer * 0.02, -0.92, 0.12, 0.016, 0.008);
  rect(ctx, ink, 0.38, -0.972, 0.19, 0.08, 0.014);
  for (let i = 0; i < 3; i++) rect(ctx, wash.rich ? wash.hue(48) : foam, 0.4 + i * 0.055, -0.955 + ((clock * 7 + i) % 2 > 1 ? 0.012 : 0), 0.035, 0.046, 0.006);
  disc(ctx, pale, 0.72, -0.932, 0.054);
  disc(ctx, lerpColor(pale, ink, 0.22), 0.72, -0.932, 0.036);
  line(ctx, ink, 0.013, [[0.72, -0.932], [0.72 + Math.cos(dial * TAU) * 0.036, -0.932 + Math.sin(dial * TAU) * 0.036]]);
  for (let i = 0; i < 2; i++) disc(ctx, i === Math.floor(light * 2) ? contrastingColor(panel, [wash.hue(130), pale], 1.5) : lerpColor(panel, ink, 0.4), 0.83 + i * 0.05, -0.932, 0.016);
  // Kick plate
  rect(ctx, edge, 0.08, -0.062, 0.84, 0.03, 0.012);

  // Hinge, ring and window
  const metal = lerpColor(pale, ink, 0.16);
  rect(ctx, lerpColor(metal, ink, 0.3), cx - r * 1.3, cy - 0.09, 0.1, 0.18, 0.02);
  disc(ctx, lerpColor(body, ink, 0.34), cx + 0.012, cy + 0.02, r * 1.17);
  disc(ctx, metal, cx, cy, r * 1.16);
  disc(ctx, lerpColor(metal, ink, 0.35), cx, cy, r * 1.06);
  disc(ctx, deep, cx, cy, r);
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, TAU);
  ctx.clip();
  ctx.translate(cx, cy);
  ctx.scale(r, r);
  if (fine) {
    // Holes of the steel drum
    ctx.fillStyle = lerpColor(deep, metal, 0.2);
    ctx.beginPath();
    for (let ring = 1; ring < 5; ring++) {
      const count = ring * 7;
      for (let i = 0; i < count; i++) {
        const [x, y] = [Math.cos((i / count) * TAU + ring) * ring * 0.22, Math.sin((i / count) * TAU + ring) * ring * 0.22];
        ctx.moveTo(x + 0.02, y);
        ctx.arc(x, y, 0.02, 0, TAU);
      }
    }
    ctx.fill();
  }
  load(wash);
  // Bent glass: a dark rim, a bright sickle and a mirrored window
  ctx.strokeStyle = withAlpha(ink, 0.35);
  ctx.lineWidth = 0.12;
  ctx.beginPath();
  ctx.arc(0, 0, 0.96, 0, TAU);
  ctx.stroke();
  ctx.fillStyle = withAlpha(pale, 0.36);
  ctx.beginPath();
  ctx.arc(0, 0, 0.88, -0.12 * Math.PI, 0.42 * Math.PI);
  ctx.arc(-0.09, -0.08, 0.86, 0.4 * Math.PI, -0.1 * Math.PI, true);
  ctx.fill();
  ctx.fillStyle = withAlpha(pale, 0.4);
  for (const [from, to] of [[1.08, 1.21], [1.235, 1.36]]) {
    for (const [near, far] of [[0.62, 0.72], [0.74, 0.85]]) {
      ctx.beginPath();
      ctx.arc(0, 0, far, from * Math.PI, to * Math.PI);
      ctx.arc(0, 0, near, to * Math.PI, from * Math.PI, true);
      ctx.fill();
    }
  }
  ctx.restore();
  // Handle
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-0.05);
  rect(ctx, ink, r * 0.98, -0.075, 0.072, 0.15, 0.025);
  rect(ctx, lerpColor(metal, pale, 0.5), r * 1.0, -0.06, 0.028, 0.12, 0.012);
  ctx.restore();
}

// ── In front of the machines ────────────────────────────────────────────────

/** Sitting dog that looks up, about 1 tall. */
function dog(ctx: Ctx, coat: string, patch: string, dark: string, collar: string) {
  curve(ctx, coat, 0.09, [[-0.28, -0.08], [-0.46, -0.14], [-0.5, -0.32]]);
  ctx.fillStyle = coat;
  ctx.beginPath();
  ctx.moveTo(-0.36, 0);
  ctx.bezierCurveTo(-0.44, -0.34, -0.14, -0.4, -0.05, -0.66);
  ctx.lineTo(0.2, -0.62);
  ctx.bezierCurveTo(0.24, -0.4, 0.2, -0.2, 0.22, 0);
  ctx.closePath();
  ctx.fill();
  rect(ctx, coat, 0.1, -0.06, 0.2, 0.06, 0.03);
  rect(ctx, coat, -0.28, -0.07, 0.28, 0.07, 0.035);
  ctx.save();
  ctx.translate(0.08, -0.74);
  ctx.rotate(-0.42);
  disc(ctx, coat, 0, 0, 0.19, 0.17);
  ctx.fillStyle = coat;
  ctx.beginPath();
  ctx.roundRect(0.02, -0.05, 0.31, 0.16, 0.07);
  ctx.fill();
  disc(ctx, dark, 0.32, -0.03, 0.04, 0.034);
  disc(ctx, dark, 0.1, -0.055, 0.024, 0.03);
  ctx.fillStyle = patch;
  ctx.beginPath();
  ctx.moveTo(-0.1, -0.15);
  ctx.bezierCurveTo(-0.26, -0.16, -0.3, 0.12, -0.18, 0.2);
  ctx.bezierCurveTo(-0.08, 0.2, -0.04, 0.0, -0.02, -0.12);
  ctx.fill();
  ctx.restore();
  line(ctx, collar, 0.05, [[-0.05, -0.61], [0.17, -0.55]]);
}

const FOLD: Pose = { hip: [0, -0.46], neck: [0.03, -0.78], arms: [[[0.1, -0.6], [0.26, -0.66]], [[0.08, -0.56], [0.24, -0.58]]], legs: [[[-0.03, -0.24], [-0.06, 0]], [[0.03, -0.24], [0.05, 0]]], nod: 0.2 };
const CARRY: Pose = { hip: [0, -0.46], neck: [0, -0.78], arms: [[[0.12, -0.6], [0.28, -0.56]], [[0.06, -0.58], [0.22, -0.52]]], legs: [[[-0.06, -0.25], [-0.18, -0.04]], [[0.1, -0.26], [0.13, 0]]], nod: 0 };
const SIT: Pose = { hip: [0, -0.28], neck: [0.0, -0.6], arms: [[[0.12, -0.42], [0.26, -0.46]], [[0.12, -0.4], [0.28, -0.43]]], legs: [[[0.22, -0.29], [0.2, 0]], [[0.25, -0.28], [0.28, 0]]], nod: 0.2 };
const PEER: Pose = { hip: [-0.1, -0.42], neck: [0.1, -0.68], arms: [[[0.14, -0.5], [0.26, -0.6]], [[0.06, -0.48], [0.06, -0.34]]], legs: [[[-0.02, -0.22], [-0.12, 0]], [[0.08, -0.24], [0.04, 0]]], nod: -0.1 };
const POINT: Pose = { hip: [0, -0.46], neck: [0, -0.78], arms: [[[-0.06, -0.6], [-0.03, -0.46]], [[0.14, -0.76], [0.3, -0.9]]], legs: [[[-0.03, -0.24], [-0.05, 0]], [[0.03, -0.24], [0.05, 0]]], nod: -0.3 };

function basket(wash: Wash, x: number, y: number, size: number, own: Rand) {
  const { ctx, ink } = wash;
  const [tone, one, two, three] = rolls(own, 4);
  const color = contrastingColor(wash.bg, [pick(wash.brights, tone), wash.pale, ink], 1.4);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size, size);
  for (const [dx, roll, turn] of [[-0.22, one, -0.4], [0.2, two, 0.5], [0, three, 1.4]]) {
    const cloth = contrastingColor(color, [pick(wash.brights, roll), wash.pale, ink], 1.4);
    ctx.save();
    ctx.translate(dx, -0.52);
    ctx.rotate(turn);
    ctx.scale(0.5, 0.5);
    pick([sock, towel, shirt], (roll * 5) % 1)(ctx, cloth, contrastingColor(cloth, [wash.pale, ink], 1.5));
    ctx.restore();
  }
  poly(ctx, color, [[-0.44, -0.5], [0.44, -0.5], [0.34, 0], [-0.34, 0]]);
  rect(ctx, lerpColor(color, ink, 0.25), -0.48, -0.54, 0.96, 0.09, 0.04);
  ctx.fillStyle = lerpColor(color, ink, 0.32);
  ctx.beginPath();
  for (let row = 0; row < 2; row++) for (let i = -2; i < 3; i++) ctx.roundRect(i * 0.14 - 0.035, -0.36 + row * 0.16, 0.07, 0.1, 0.02);
  ctx.fill();
  ctx.restore();
}

function foldedPile(wash: Wash, x: number, y: number, count: number, own: Rand) {
  for (let i = 0; i < count; i++) {
    const [tone, wide] = rolls(own, 2);
    const w = 0.21 + wide * 0.04;
    const color = contrastingColor(wash.bg, [pick(wash.brights, tone), wash.pale], 1.3);
    rect(wash.ctx, color, x - w / 2, y - (i + 1) * 0.042, w, 0.038, 0.016);
    rect(wash.ctx, lerpColor(color, wash.ink, 0.25), x + w / 2 - 0.03, y - (i + 1) * 0.042, 0.03, 0.038, 0.012);
  }
}

/** Width of a repeat: five machine columns, two of them for one big machine. */
const BLOCK = 5;
const TALL = 1.06;
const FLOOR = 0.34;
const TOP = 0.3;
const BAND = TALL * 2 + FLOOR + TOP;

// scheme-mode: semantic — bg tints for wall and floor, foregrounds for machines and clothes, the darkest tone inside the drums
export const laundromatDrumRows: PatternGenerator = {
  name: 'laundromat-drum-rows',
  displayName: 'Laundromat Drum Rows',
  description:
    'Rows of washing machines in a laundromat, each round window with its own load: tumbling clothes, a sock storm, foam, a teddy, a goldfish, ducks and a sailing boat. People fold and stare, a dog waits by the basket.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;
    const machineSize = getParam(options, paramDefs, 'machineSize');
    const spin = getParam(options, paramDefs, 'spin');
    const visitors = getParam(options, paramDefs, 'visitors');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const blockAt = forkPlaces(rand);
    const machineAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);

    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue } = tones;
    const deep = night ? lerpColor(bg, '#000000', 0.35) : lerpColor(ink, rich ? hue(220) : pool[0], 0.3);
    const loud = pool.filter((color) => contrastRatio(color, deep) >= 1.7);
    const bright = rich ? [...(loud.length > 1 ? loud : pool), pale] : [lerpColor(pale, pool[0], night ? 0.2 : 0.35), pale, lerpColor(deep, pale, 0.45)];
    const water = lerpColor(deep, rich ? lerpColor(hue(200), pale, 0.3) : pale, rich ? 0.62 : 0.32);
    const base: Omit<Wash, 'rand' | 'speed' | 'px'> = { ...tones, ctx, deep, bright, water, foam: lerpColor(pale, water, 0.08) };

    const unit = (0.36 * machineSize * Math.min(width, height)) / granularity;
    const [slide, lift, turn, second, deal] = rolls(whole, 5);
    const wall = lerpColor(bg, rich ? hue(190) : pool[0], night ? 0.16 : 0.12);
    const paint = pick(pool, turn);
    const bodies = [
      rich ? lerpColor(paint, pale, night ? 0.12 : 0.3) : lerpColor(bg, pool[0], night ? 0.55 : 0.42),
      lerpColor(pale, rich ? pick(withoutColor(pool, paint), second) : pool[0], rich ? 0.14 : night ? 0.3 : 0.12),
      rich ? lerpColor(pick(withoutColor(pool, paint), second), pale, night ? 0.2 : 0.35) : lerpColor(bg, pool[0], night ? 0.35 : 0.65),
    ];

    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    // The middle of the picture lies between the two rows of machines.
    ctx.translate((slide - 0.5) * BLOCK, FLOOR + TALL + (lift - 0.5) * 0.5);
    const offset = [(slide - 0.5) * BLOCK, FLOOR + TALL + (lift - 0.5) * 0.5];
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const [left, right, top, bottom] = [-halfW - offset[0], halfW - offset[0], -halfH - offset[1], halfH - offset[1]];
    for (let row = Math.floor(top / BAND); (row - 1) * BAND < bottom; row++) {
      const y = row * BAND;
      // Tiled floor
      const tile = 0.25;
      rect(ctx, lerpColor(bg, ink, night ? 0 : 0.05), left, y - FLOOR, right - left, FLOOR);
      ctx.fillStyle = lerpColor(bg, rich ? paint : pool[0], night ? 0.3 : 0.32);
      for (let i = Math.floor(left / tile); i * tile < right; i++) {
        for (let k = 0; k < 2; k++) if ((((i + k) % 2) + 2) % 2 === 0) ctx.fillRect(i * tile, y - FLOOR + (k * FLOOR) / 2, tile, FLOOR / 2);
      }
      // Lamps and a pipe above the machines
      const ceiling = y - BAND;
      rect(ctx, lerpColor(wall, ink, 0.16), left, ceiling, right - left, 0.05);
      line(ctx, lerpColor(pale, ink, 0.35), 0.045, [[left - 1, ceiling + 0.225], [right + 1, ceiling + 0.225]], 'butt');
      for (let i = Math.floor(left / 1.25); i * 1.25 < right + 1; i++) {
        rect(ctx, lerpColor(pale, ink, 0.5), i * 1.25 + 0.06, ceiling + 0.195, 0.05, 0.06, 0.01);
        rect(ctx, withAlpha(pale, 0.25), i * 1.25 + 0.3, ceiling + 0.05, 0.74, 0.13, 0.03);
        rect(ctx, rich ? lerpColor(hue(48), pale, 0.6) : pale, i * 1.25 + 0.34, ceiling + 0.05, 0.66, 0.05, 0.02);
      }

      for (let block = Math.floor((left - 1) / BLOCK); block * BLOCK < right + 1; block++) {
        const own = blockAt(block, row);
        const [where] = rolls(own, 1);
        const hero = Math.floor(where * 4);
        const first = block * BLOCK;
        const feet = y - FLOOR + 0.05;
        const loadAt = (col: number, storey: number): Load => {
          const n = Math.floor(deal * LOADS.length) + (first + col) * 5 + storey * 7 + row * 3;
          return LOADS[((n % LOADS.length) + LOADS.length) % LOADS.length];
        };
        /** Something else than in the machines beside it. */
        const heroLoad = (roll: number): Load => {
          const beside = [hero - 2, hero - 1, hero + 2, hero + 3].flatMap((col) => [loadAt(col, 0), loadAt(col, 1)]);
          const order = HERO_LOADS.map((_, i) => HERO_LOADS[(Math.floor(roll * HERO_LOADS.length) + i) % HERO_LOADS.length]);
          return order.find((load) => !beside.includes(load)) ?? order[0];
        };
        const place = (col: number, storey: number, size: number, isHero: boolean) => {
          const x = first + col;
          const mine = machineAt(block * BLOCK + col, row, storey);
          const [pace, kind] = rolls(mine, 2);
          const floorY = feet - storey * TALL;
          if (x > right || x + size < left || floorY < top || floorY - TALL * size > bottom) return;
          const load = isHero ? heroLoad(kind) : loadAt(col, storey);
          const body = isHero ? bodies[1] : bodies[(((storey + block + row) % 2) + 2) % 2 === 0 ? 0 : 2];
          const panel = isHero ? (rich ? paint : lerpColor(bg, pool[0], 0.6)) : lerpColor(body, ink, 0.3);
          const wash: Wash = { ...base, rand: forkRand(mine), speed: Math.min(1, pace * 0.55 + spin * 0.75 - 0.12), px: 0.345 * size * unit };
          ctx.save();
          ctx.translate(x, floorY);
          ctx.scale(size, size);
          machine(wash, load, body, panel, mine);
          ctx.restore();
        };
        rect(ctx, lerpColor(wall, ink, 0.45), first, feet - 0.02, BLOCK, 0.045);
        for (let col = 0; col < BLOCK; col++) {
          if (col === hero || col === hero + 1) continue;
          place(col, 1, 1, false);
          place(col, 0, 1, false);
        }
        place(hero, 0, 2, true);

        // ── People, dogs and baskets
        const plain: Wash = { ...base, rand: own, speed: 0, px: unit };
        const ground = y - 0.075;
        for (let col = 0; col < BLOCK; col++) {
          const guest = guestAt(block * BLOCK + col, row);
          const [there, what, dx, face, extra] = rolls(guest, 5);
          const [person, things] = [forkRand(guest), forkRand(guest)];
          const x = first + col + 0.5 + (dx - 0.5) * 0.25;
          if (x < left - 0.8 || x > right + 0.8) continue;
          const side = face < 0.5 ? 1 : -1;
          const stand = (pose: Pose, px: number, size: number, dir: number, backdrop: string): Look => {
            const look = dress(tones, backdrop, person);
            ctx.save();
            ctx.translate(px, ground);
            ctx.scale(size * dir, size);
            figure(ctx, look, pose);
            ctx.restore();
            return look;
          };
          if (col === hero || col === hero + 1) {
            // Small ones marvel at the big window, so it stays in view.
            if (col === hero + 1 || there > visitors) continue;
            const middle = first + hero + 1;
            const coat = contrastingColor(bodies[1], [rich ? lerpColor(hue(28), ink, 0.25) : ink, ink, pale], 1.8);
            ctx.save();
            ctx.translate(middle - side * 0.42, ground);
            ctx.scale(side * 0.52, 0.52);
            dog(ctx, coat, lerpColor(coat, contrastingColor(coat, [pale, ink], 2), 0.3), contrastingColor(coat, [ink, pale], 2.5), contrastingColor(coat, [paint, pale, ink], 1.6));
            ctx.restore();
            if (what < visitors) stand(extra < 0.5 ? POINT : PEER, middle + side * 0.36, 0.68, -side, bodies[1]);
            else basket(plain, middle + side * 0.45, ground, 0.46, things);
            continue;
          }
          if (there > visitors * 0.9) {
            if (what < 0.5) basket(plain, x, ground + 0.02, 0.44, things);
            continue;
          }
          const backdrop = bodies[(((block + row) % 2) + 2) % 2 === 0 ? 0 : 2];
          if (what < 0.3) {
            // Table with folded piles
            const wood = contrastingColor(backdrop, [rich ? lerpColor(hue(30), ink, 0.4) : ink, pale], 1.5);
            stand(FOLD, x - side * 0.3, 1.18, side, backdrop);
            foldedPile(plain, x + side * 0.02, ground - 0.56, 1 + Math.floor(extra * 3), things);
            foldedPile(plain, x + side * 0.32, ground - 0.56, 3 + Math.floor(extra * 4), things);
            rect(ctx, wood, x + side * 0.16 - 0.36, ground - 0.56, 0.72, 0.045, 0.012);
            for (const leg of [-0.32, 0.28]) rect(ctx, wood, x + side * 0.16 + leg, ground - 0.52, 0.04, 0.52);
          } else if (what < 0.55) {
            const look = stand(CARRY, x, 1.18, side, backdrop);
            basket({ ...plain, bg: look.top }, x + side * 0.4, ground - 0.5, 0.5, things);
          } else if (what < 0.78) {
            // Bench with somebody who reads, and a cat that does not care
            const bench = contrastingColor(backdrop, [rich ? hue(10) : pale, ink, pale], 1.4);
            rect(ctx, bench, x - 0.46, ground - 0.33, 0.92, 0.06, 0.02);
            for (const leg of [-0.38, 0.34]) rect(ctx, lerpColor(bench, ink, 0.4), x + leg, ground - 0.28, 0.045, 0.28);
            const look = stand(SIT, x - side * 0.15, 1.15, side, backdrop);
            const page = contrastingColor(look.top, [pale, ink], 1.6);
            poly(ctx, page, [[x + side * 0.12, ground - 0.62], [x + side * 0.3, ground - 0.66], [x + side * 0.3, ground - 0.46], [x + side * 0.12, ground - 0.42]]);
            if (extra < 0.6) {
              const coat = contrastingColor(backdrop, [ink, pale], 2);
              ctx.save();
              ctx.translate(x + side * 0.34, ground - 0.33);
              ctx.scale(0.24 * side, 0.24);
              cat(ctx, coat, lerpColor(coat, contrastingColor(coat, [pale, ink], 2), 0.3), contrastingColor(coat, [pale, ink], 2.5), 'sleep');
              ctx.restore();
            }
          } else {
            stand(extra < 0.5 ? POINT : PEER, x - side * 0.12, 1.16, side, backdrop);
            basket(plain, x + side * 0.36, ground + 0.02, 0.42, things);
          }
        }
      }
    }
    ctx.restore();
  },
};
