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
  blobPoints,
  contrastingColor,
  forkPlaces,
  forkRand,
  hasWarmth,
  nearestHue,
  tossLayout,
  traceClosedPath,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'crackSize', label: 'Crack Size', min: 0.7, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'branching', label: 'Branching', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'climbers', label: 'Climbers', min: 0.35, max: 1, step: 0.05, defaultValue: 0.8 },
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
  snow: string;
  drift: string;
  crest: string;
  /** From the rim down: the wall in the sun and the one in the shade. */
  sunny: string[];
  shady: string[];
  rope: string;
  wood: string;
  lamp: string;
  rock: string;
  shade: string;
}

// ── People, 1 tall, feet on y = 0, facing right ─────────────────────────────

const TREK: Pose = { hip: [0, -0.45], neck: [0.09, -0.75], arms: [[[0.0, -0.58], [0.12, -0.5]], [[0.2, -0.62], [0.32, -0.6]]], legs: [[[-0.06, -0.24], [-0.19, 0]], [[0.12, -0.27], [0.14, 0]]], nod: 0.1 };
const WAIT: Pose = { hip: [0, -0.46], neck: [0.01, -0.77], arms: [[[-0.12, -0.62], [-0.03, -0.5]], [[0.12, -0.6], [0.05, -0.47]]], legs: [[[-0.05, -0.23], [-0.08, 0]], [[0.05, -0.23], [0.07, 0]]] };
const BALANCE: Pose = { hip: [0, -0.44], neck: [0.03, -0.75], arms: [[[-0.14, -0.72], [-0.28, -0.78]], [[0.17, -0.7], [0.3, -0.74]]], legs: [[[-0.05, -0.23], [-0.13, 0]], [[0.1, -0.25], [0.11, 0]]], nod: 0.25 };
const TUG: Pose = { hip: [-0.1, -0.4], neck: [-0.18, -0.7], arms: [[[0.0, -0.58], [0.14, -0.54]], [[0.0, -0.52], [0.16, -0.48]]], legs: [[[-0.08, -0.22], [-0.24, 0]], [[0.08, -0.26], [0.16, 0]]], nod: -0.1 };
const DANGLE: Pose = { hip: [-0.06, -0.34], neck: [-0.14, -0.64], arms: [[[0.02, -0.66], [0.06, -0.84]], [[0.04, -0.54], [0.08, -0.7]]], legs: [[[0.12, -0.38], [0.2, -0.2]], [[0.13, -0.28], [0.22, -0.08]]], nod: -0.35 };
const BELAY: Pose = { hip: [0, -0.05], neck: [-0.04, -0.37], arms: [[[0.06, -0.26], [0.18, -0.26]], [[0.08, -0.2], [0.2, -0.2]]], legs: [[[0.15, -0.17], [0.28, 0]], [[0.18, -0.14], [0.32, 0.02]]], nod: 0.1 };
const LOST: Pose = { hip: [0, -0.45], neck: [0.04, -0.76], arms: [[[-0.13, -0.64], [-0.06, -0.74]], [[0.17, -0.66], [0.26, -0.76]]], legs: [[[-0.05, -0.23], [-0.07, 0]], [[0.06, -0.23], [0.08, 0]]], nod: 0.35 };
const KNEEL: Pose = { hip: [-0.06, -0.24], neck: [0.08, -0.52], arms: [[[0.16, -0.32], [0.24, -0.12]], [[0.24, -0.42], [0.36, -0.34]]], legs: [[[0.08, -0.04], [-0.14, -0.01]], [[0.14, -0.22], [0.14, 0]]], nod: 0.3 };
const SCHUSS: Pose = { hip: [-0.06, -0.34], neck: [0.09, -0.6], arms: [[[0.14, -0.44], [0.24, -0.38]], [[0.2, -0.46], [0.3, -0.42]]], legs: [[[0.07, -0.2], [-0.03, 0]], [[0.12, -0.2], [0.04, 0]]] };

type Gear = 'pack' | 'axe' | 'none';

/** Someone dressed for ice: hood or helmet, rucksack, harness, spikes. */
function climber(ctx: Ctx, paint: Paint, look: Look, pose: Pose, gear: Gear, bright: string) {
  const { ink, pale, lamp, wood } = paint;
  const { neck, hip, nod = 0 } = pose;
  const [nx, ny] = between(neck, hip, 0.42);
  const tilt = Math.atan2(neck[0] - hip[0], hip[1] - neck[1]);
  if (gear !== 'none') place(ctx, nx, ny, 1, () => {
    rect(ctx, bright, -0.24, -0.13, 0.17, 0.3, 0.06);
    rect(ctx, lerpColor(bright, ink, 0.3), -0.25, -0.03, 0.18, 0.04);
    disc(ctx, pale, -0.15, -0.17, 0.09, 0.05);
  }, tilt);
  figure(ctx, { ...look, style: look.style > 0.5 ? 0.92 : 0.2 }, pose);
  const spread = pose.legs;
  line(ctx, ink, 0.03, [[hip[0] - 0.08, hip[1] - 0.02], [hip[0] + 0.08, hip[1] - 0.015]]);
  for (const [knee] of spread) line(ctx, ink, 0.022, [[hip[0], hip[1]], between(hip, knee, 0.45)]);
  place(ctx, neck[0] + 0.012, neck[1] - 0.045, 1, () => {
    if (look.style < 0.45) {
      ctx.fillStyle = bright;
      ctx.beginPath();
      ctx.ellipse(0.004, -0.105, 0.112, 0.105, 0, Math.PI * 0.98, TAU * 1.01);
      ctx.fill();
      line(ctx, lerpColor(bright, ink, 0.3), 0.018, [[-0.02, -0.205], [-0.01, -0.12]]);
      disc(ctx, lamp, 0.105, -0.135, 0.022, 0.028);
    } else {
      ctx.fillStyle = look.low;
      ctx.beginPath();
      ctx.moveTo(-0.115, -0.09);
      ctx.quadraticCurveTo(-0.1, -0.24, 0.02, -0.225);
      ctx.quadraticCurveTo(0.12, -0.21, 0.105, -0.09);
      ctx.fill();
      line(ctx, pale, 0.036, [[-0.105, -0.1], [0.1, -0.1]]);
      disc(ctx, pale, 0, -0.235, 0.038);
    }
    line(ctx, bright, 0.06, [[-0.05, 0.03], [0.06, 0.035]]);
  }, nod);
  if (gear === 'axe') {
    const [, hand] = pose.arms[1];
    line(ctx, wood, 0.026, [[hand[0] - 0.02, hand[1] - 0.06], [hand[0] + 0.05, hand[1] + 0.36]]);
    curve(ctx, ink, 0.034, [[hand[0] - 0.13, hand[1] - 0.03], [hand[0] - 0.03, hand[1] - 0.08], [hand[0] + 0.07, hand[1] - 0.05]]);
  }
}

function mitten(ctx: Ctx, color: string, cuff: string, dark: string) {
  shape(ctx, color, [[-0.3, 0.42], [-0.36, -0.1], [-0.3, -0.62], [0.02, -0.86], [0.32, -0.62], [0.36, -0.1], [0.3, 0.42]]);
  shape(ctx, color, [[0.2, 0.2], [0.42, -0.16], [0.62, -0.28], [0.74, -0.1], [0.58, 0.16], [0.28, 0.44]]);
  rect(ctx, cuff, -0.38, 0.36, 0.76, 0.34, 0.1);
  for (const x of [-0.2, 0, 0.2]) line(ctx, dark, 0.05, [[x, 0.44], [x, 0.62]]);
  curve(ctx, cuff, 0.07, [[-0.24, -0.2], [-0.08, -0.36], [0.06, -0.2], [0.24, -0.36]]);
}

/** Woolly mammoth, about 2 wide, feet near y = 0.8, facing right. */
function mammoth(ctx: Ctx, coat: string, dark: string, light: string, tusk: string, ink: string) {
  for (const [x, tone] of [[-0.46, dark], [0.2, dark], [-0.66, coat], [0.0, coat]] as const) {
    rect(ctx, tone, x - 0.11, 0.2, 0.22, 0.6, 0.06);
    for (const dx of [-0.05, 0.02, 0.07]) disc(ctx, light, x + dx, 0.78, 0.026, 0.02);
  }
  shape(ctx, coat, [[-0.9, 0.3], [-0.94, -0.16], [-0.66, -0.5], [-0.24, -0.5], [0.08, -0.66], [0.3, -0.86], [0.62, -0.74], [0.76, -0.4], [0.7, 0.0], [0.42, 0.24], [0, 0.34], [-0.5, 0.36]]);
  // Shaggy hem
  ctx.fillStyle = coat;
  ctx.beginPath();
  ctx.moveTo(-0.9, 0.1);
  for (let i = 0; i <= 11; i++) {
    const x = -0.9 + i * 0.125;
    ctx.lineTo(x, 0.5 - (i % 2) * 0.17);
    ctx.lineTo(x + 0.06, 0.26);
  }
  ctx.lineTo(0.5, 0.05);
  ctx.fill();
  for (const [x, y, l] of [[-0.74, -0.2, 0.3], [-0.52, -0.34, 0.36], [-0.32, -0.16, 0.34], [-0.1, -0.34, 0.38], [-0.62, 0.06, 0.24], [-0.16, 0.04, 0.26], [0.12, -0.12, 0.3]]) curve(ctx, dark, 0.03, [[x, y], [x - 0.05, y + l * 0.5], [x + 0.02, y + l]]);
  // Head: tuft, ear, trunk, tusks
  shape(ctx, dark, [[0.2, -0.78], [0.3, -1.0], [0.42, -0.94], [0.54, -1.02], [0.64, -0.76], [0.42, -0.7]]);
  curve(ctx, coat, 0.2, [[0.66, -0.32], [0.82, 0.0], [0.8, 0.34], [0.94, 0.5]]);
  curve(ctx, coat, 0.13, [[0.8, 0.3], [0.92, 0.5], [1.06, 0.42]]);
  for (const y of [-0.06, 0.08, 0.22]) line(ctx, dark, 0.024, [[0.72, y], [0.88, y - 0.02]]);
  shape(ctx, dark, [[0.2, -0.5], [0.34, -0.56], [0.38, -0.3], [0.26, -0.1], [0.14, -0.24]]);
  curve(ctx, tusk, 0.085, [[0.56, -0.1], [0.62, 0.36], [0.92, 0.72], [1.24, 0.6], [1.26, 0.3]]);
  curve(ctx, tusk, 0.06, [[0.72, -0.12], [0.86, 0.2], [1.12, 0.36], [1.3, 0.16]]);
  disc(ctx, light, 0.58, -0.42, 0.06);
  disc(ctx, ink, 0.6, -0.41, 0.032);
  curve(ctx, dark, 0.035, [[0.5, -0.52], [0.58, -0.54], [0.66, -0.5]]);
}

/** Hut on stilts, 1 wide, that looks over the rim on its right. */
function hut(ctx: Ctx, paint: Paint, wall: string, roof: string, flag: string) {
  const { ink, pale, lamp, wood, snow } = paint;
  const dark = lerpColor(wood, ink, 0.35);
  for (const [x, y] of [[-0.36, 0.02], [-0.02, 0.04], [0.32, 0.17]]) line(ctx, dark, 0.045, [[x, -0.12], [x, y]], 'butt');
  line(ctx, dark, 0.035, [[0.02, 0.02], [0.32, -0.12]]);
  rect(ctx, dark, -0.5, -0.16, 1.12, 0.06);
  rect(ctx, wall, -0.42, -0.56, 0.8, 0.42);
  for (const y of [-0.48, -0.4, -0.32, -0.24]) line(ctx, lerpColor(wall, ink, 0.25), 0.012, [[-0.42, y], [0.38, y]], 'butt');
  rect(ctx, dark, -0.32, -0.42, 0.16, 0.27);
  for (const x of [-0.04, 0.17]) {
    rect(ctx, pale, x - 0.015, -0.455, 0.16, 0.17);
    rect(ctx, lamp, x, -0.44, 0.13, 0.14);
    line(ctx, pale, 0.016, [[x + 0.065, -0.44], [x + 0.065, -0.3]], 'butt');
  }
  rect(ctx, dark, 0.14, -0.98, 0.09, 0.22);
  poly(ctx, roof, [[-0.54, -0.52], [-0.02, -0.92], [0.5, -0.52]]);
  shape(ctx, snow, [[-0.56, -0.54], [-0.3, -0.76], [-0.02, -0.98], [0.26, -0.78], [0.53, -0.54], [0.34, -0.6], [0.2, -0.7], [-0.02, -0.82], [-0.2, -0.72], [-0.34, -0.61]]);
  line(ctx, dark, 0.022, [[0.6, -0.12], [0.6, -0.34]]);
  line(ctx, dark, 0.018, [[0.38, -0.33], [0.61, -0.33]]);
  line(ctx, dark, 0.02, [[-0.48, -0.5], [-0.48, -1.12]]);
  poly(ctx, flag, [[-0.48, -1.12], [-0.72, -1.05], [-0.48, -0.96]]);
  for (const [x, y, r] of [[0.2, -1.04, 0.05], [0.26, -1.14, 0.065], [0.36, -1.26, 0.085]]) disc(ctx, withAlpha(pale, 0.75), x, y, r);
}

function tent(ctx: Ctx, cloth: string, { ink, pale, lamp, wood }: Paint) {
  line(ctx, wood, 0.012, [[0, -0.58], [-0.66, 0.02]]);
  line(ctx, wood, 0.012, [[0.34, -0.52], [0.86, -0.04]]);
  poly(ctx, lerpColor(cloth, ink, 0.26), [[0, -0.58], [0.34, -0.52], [0.7, -0.04], [0.46, 0.03]]);
  poly(ctx, cloth, [[0, -0.58], [0.46, 0.03], [-0.46, 0.03]]);
  poly(ctx, lerpColor(ink, lamp, 0.55), [[0, -0.42], [0.16, 0.03], [-0.16, 0.03]]);
  poly(ctx, lerpColor(cloth, pale, 0.3), [[0, -0.42], [-0.16, 0.03], [-0.27, 0.03]]);
}

/** Tower of broken ice, seen from the same slant as the plane. */
function icePillar(ctx: Ctx, x: number, y: number, w: number, h: number, top: string, front: string, side: string) {
  const d = w * 0.42;
  poly(ctx, front, [[x - w, y - d * 0.3], [x - w * 0.9, y - h - d * 0.2], [x + w * 0.1, y - h + d * 0.5], [x + w * 0.1, y + d * 0.6]]);
  poly(ctx, side, [[x + w * 0.1, y + d * 0.6], [x + w * 0.1, y - h + d * 0.5], [x + w * 0.92, y - h - d * 0.3], [x + w, y - d * 0.2]]);
  poly(ctx, top, [[x - w * 0.9, y - h - d * 0.2], [x + w * 0.02, y - h - d * 0.8], [x + w * 0.92, y - h - d * 0.3], [x + w * 0.1, y - h + d * 0.5]]);
}

function chamois(ctx: Ctx, coat: string, ink: string, pale: string) {
  for (const [x, tone] of [[-0.24, lerpColor(coat, ink, 0.3)], [0.14, lerpColor(coat, ink, 0.3)], [-0.3, coat], [0.08, coat]] as const) line(ctx, tone, 0.065, [[x, -0.4], [x + 0.02, -0.02]]);
  shape(ctx, coat, [[-0.4, -0.52], [-0.24, -0.66], [0.1, -0.62], [0.22, -0.5], [0.12, -0.34], [-0.28, -0.34]]);
  shape(ctx, coat, [[0.06, -0.58], [0.18, -0.84], [0.3, -0.92], [0.5, -0.78], [0.44, -0.72], [0.28, -0.74], [0.22, -0.46]]);
  poly(ctx, pale, [[0.33, -0.86], [0.5, -0.78], [0.44, -0.72], [0.3, -0.76]]);
  line(ctx, ink, 0.03, [[0.24, -0.86], [0.43, -0.78]]);
  curve(ctx, ink, 0.03, [[0.25, -0.9], [0.26, -1.08], [0.18, -1.1]]);
  curve(ctx, ink, 0.03, [[0.29, -0.9], [0.32, -1.09], [0.25, -1.13]]);
}

type Scene = (ctx: Ctx, paint: Paint, look: Look, bright: string, other: string) => void;

const SCENES: readonly Scene[] = [
  // Someone who has lost a mitten
  (ctx, paint, look, bright, other) => {
    place(ctx, -0.3, 0, 1, () => {
      climber(ctx, paint, look, LOST, 'pack', bright);
      disc(ctx, other, -0.06, -0.74, 0.036);
    });
    disc(ctx, paint.shade, 0.72, 0.02, 0.24, 0.07);
    place(ctx, 0.7, -0.08, 0.2, () => mitten(ctx, other, paint.pale, paint.ink), 1.2);
  },
  // Skier
  (ctx, paint, look, bright, other) => {
    curve(ctx, paint.drift, 0.03, [[-1.9, -0.2], [-1.3, 0.06], [-0.8, -0.04], [-0.3, 0.03]]);
    curve(ctx, paint.drift, 0.03, [[-1.9, -0.13], [-1.3, 0.13], [-0.8, 0.03], [-0.3, 0.1]]);
    for (const dy of [0, 0.05]) curve(ctx, other, 0.035, [[-0.42, 0.02 + dy], [0.32, 0.02 + dy], [0.46, -0.06 + dy]]);
    climber(ctx, paint, look, SCHUSS, 'pack', bright);
    for (const [x, y] of [[0.24, -0.4], [0.3, -0.44]]) line(ctx, paint.ink, 0.016, [[x, y], [x - 0.42, y + 0.36]]);
  },
  // Snowman with the ice axe
  (ctx, { pale, ink, drift, wood, rope }, _, bright) => {
    for (const [y, r] of [[-0.22, 0.27], [-0.6, 0.2], [-0.88, 0.14]]) {
      disc(ctx, drift, 0.02, y + 0.015, r * 1.05);
      disc(ctx, pale, -0.01, y, r);
    }
    for (const x of [-0.04, 0.05]) disc(ctx, ink, x, -0.92, 0.018);
    poly(ctx, rope, [[0.0, -0.9], [0.18, -0.86], [0.0, -0.84]]);
    line(ctx, bright, 0.06, [[-0.13, -0.74], [0.14, -0.74]]);
    line(ctx, bright, 0.055, [[0.08, -0.72], [0.14, -0.5]]);
    ctx.fillStyle = bright;
    ctx.beginPath();
    ctx.ellipse(-0.01, -0.95, 0.135, 0.12, 0, Math.PI, TAU);
    ctx.fill();
    line(ctx, wood, 0.03, [[0.18, -0.62], [0.42, -0.72]]);
    line(ctx, wood, 0.034, [[0.36, -0.92], [0.46, -0.1]]);
    curve(ctx, ink, 0.045, [[0.2, -0.88], [0.35, -0.97], [0.5, -0.92]]);
  },
  // Skis in the snow, rucksack and a rope
  (ctx, { ink, pale, rope, shade }, _, bright, other) => {
    disc(ctx, shade, 0.1, 0.02, 0.5, 0.09);
    for (const [x, turn] of [[-0.28, -0.08], [-0.16, 0.07]]) place(ctx, x, 0, 1, () => {
      rect(ctx, other, -0.035, -1.02, 0.07, 1.02, [0.035, 0.035, 0, 0]);
      rect(ctx, ink, -0.04, -0.5, 0.08, 0.1);
    }, turn);
    rect(ctx, bright, 0.06, -0.44, 0.34, 0.46, 0.1);
    rect(ctx, lerpColor(bright, ink, 0.25), 0.12, -0.24, 0.22, 0.2, 0.05);
    line(ctx, ink, 0.03, [[0.08, -0.32], [0.38, -0.32]]);
    disc(ctx, pale, 0.23, -0.48, 0.17, 0.065);
    ctx.strokeStyle = rope;
    ctx.lineWidth = 0.045;
    for (const r of [0.13, 0.19]) {
      ctx.beginPath();
      ctx.ellipse(0.66, 0, r, r * 0.55, 0, 0, TAU);
      ctx.stroke();
    }
  },
  (ctx, paint) => chamois(ctx, contrastingColor(paint.snow, [paint.wood, paint.ink], 2), paint.ink, paint.pale),
  // Two who share one short rope
  (ctx, paint, look, bright, other) => {
    curve(ctx, paint.rope, 0.03, [[-0.45, -0.44], [0, -0.16], [0.42, -0.45]]);
    place(ctx, -0.45, 0, 1, () => climber(ctx, paint, look, TREK, 'axe', bright));
    place(ctx, 0.45, -0.03, 1, () => climber(ctx, paint, { ...look, top: other, low: look.top, style: 1 - look.style }, TREK, 'pack', bright));
  },
];

interface Crack {
  /** Middle line with the half width at each point, in units of the plane. */
  points: { x: number; y: number; half: number; nx: number; ny: number; j1: number; j2: number }[];
}

/** One rule, used again on its own result: run on, then split into a stronger and a weaker arm. */
function growCrack(rand: Rand, x: number, y: number, angle: number, half: number, order: number, branching: number, smallest: number, out: Crack[]) {
  const count = 5 + Math.floor(rand() * 3);
  const last = order <= 0 || half * 0.62 < smallest;
  const step = 0.038 + half * 0.4;
  const points: Crack['points'] = [];
  let heading = angle;
  const turnTo = (rand() - 0.5) * 0.5;
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    points.push({ x, y, half: half * (last ? 1 - t ** 1.5 : 1 - t * 0.26), nx: Math.sin(heading), ny: -Math.cos(heading), j1: i > 0 && i < count ? rand() : 0.5, j2: i > 0 && i < count ? rand() : 0.5 });
    heading += (rand() - 0.5) * 0.62 + turnTo / count;
    if (i < count) {
      x += Math.cos(heading) * step;
      y += Math.sin(heading) * step;
    }
  }
  out.push({ points });
  const [side, both] = [rand() < 0.5 ? 1 : -1, rand() < 0.25 + branching * 0.75];
  const [strong, weak] = [forkRand(rand), forkRand(rand)];
  if (last) return;
  growCrack(strong, x, y, mix(heading, angle, 0.5) + side * 0.3, half * 0.7, order - 1, branching, smallest, out);
  if (both) growCrack(weak, x, y, mix(heading, angle, 0.5) - side * 0.78, half * 0.52, order - 1, branching, smallest, out);
}

// scheme-mode: semantic — snow, blue depths and climbers are mixed from the palette
export const glacierCrevasseRopes: PatternGenerator = {
  name: 'glacier-crevasse-ropes',
  displayName: 'Glacier Crevasse Ropes',
  description:
    'A glacier split by crevasses that branch and branch again into deep blue ice, with roped climbers on ladders, a hut on the edge, skiers, tents, a lost mitten and a woolly mammoth frozen in the ice.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;
    const crackSize = getParam(options, paramDefs, 'crackSize');
    const branching = getParam(options, paramDefs, 'branching');
    const climbers = getParam(options, paramDefs, 'climbers');
    const granularity = getParam(options, paramDefs, 'granularity');
    const plan = forkRand(rand);
    const layoutRand = forkRand(rand);
    const crackAt = forkPlaces(rand);
    const storyAt = forkPlaces(rand);
    const driftAt = forkPlaces(rand);
    const swell = createNoise2D(forkRand(rand));

    const short = Math.min(width, height);
    const unit = short / granularity;
    const [cx, cy] = [width / 2, height / 2];
    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue } = tones;
    const one = pool[0];
    const tint = (share: number) => lerpColor(bg, one, share);

    const levels = unit > 330 ? 7 : unit > 190 ? 5 : 4;
    const rim = rich ? lerpColor(relight(hue(198), night ? 62 : 80, 60), pale, 0.15) : night ? tint(0.62) : tint(0.16);
    const middle = rich ? relight(hue(208), night ? 40 : 50, 66) : night ? tint(0.34) : tint(0.62);
    const abyss = rich ? relight(lerpColor(relight(hue(225), 16, 60), ink, 0.4), 12, 50) : night ? bg : lerpColor(one, ink, 0.6);
    const ramp = (t: number) => (t < 0.5 ? lerpColor(rim, middle, t * 2) : lerpColor(middle, abyss, t * 2 - 1));
    const steps = Array.from({ length: levels }, (_, i) => i / (levels - 1));
    const snow = rich ? (night ? lerpColor(relight(hue(212), 78, 30), pale, 0.3) : lerpColor(pale, relight(hue(205), 88, 50), 0.25)) : night ? one : lerpColor(bg, pale, 0.4);
    const paint: Paint = {
      ...tones,
      snow,
      drift: rich ? lerpColor(snow, relight(hue(212), night ? 50 : 66, 45), 0.36) : night ? tint(0.82) : tint(0.13),
      crest: lerpColor(snow, pale, night ? 0.5 : 0.7),
      sunny: steps.map((t) => ramp(t * 0.96)),
      shady: steps.map((t) => ramp(0.44 + t * 0.56)),
      rope: rich ? contrastingColor(snow, [hue(8), hue(30), ink], 1.8) : night ? bg : one,
      wood: rich ? relight(hue(28), night ? 34 : 38) : lerpColor(one, ink, night ? 0.6 : 0.2),
      lamp: rich ? hue(46) : night ? tint(0.45) : lerpColor(bg, pale, 0.6),
      rock: rich ? lerpColor(ink, hue(225), 0.28) : night ? tint(0.22) : lerpColor(one, ink, 0.3),
      shade: withAlpha(rich ? relight(hue(222), 30, 50) : night ? bg : one, 0.24),
    };
    const { drift, crest, sunny, shady, rope, wood } = paint;

    // The plane is seen from a slant: north and south shrink, people stand upright
    const slant = 0.66;
    const toScreen = (x: number, y: number): Dot => [cx + x * unit, cy + y * slant * unit];
    ctx.fillStyle = snow;
    ctx.fillRect(0, 0, width, height);

    // ── Wind drifts: soft steps in the snow
    const gridW = 0.36;
    const gridH = 0.17;
    const [colMax, rowMax] = [Math.ceil(width / unit / 2 / gridW) + 1, Math.ceil(height / unit / 2 / gridH) + 1];
    for (let row = -rowMax; row <= rowMax; row++) {
      for (let col = -colMax; col <= colMax; col++) {
        const [there, dx, dy, long, bend] = rolls(driftAt(col, row), 5);
        if (there > 0.66) continue;
        const [x, y, w] = [cx + (col + dx) * gridW * unit, cy + (row + dy) * gridH * unit, unit * (0.08 + long * 0.16)];
        const lift = w * (0.1 + bend * 0.12);
        ctx.fillStyle = drift;
        ctx.beginPath();
        ctx.moveTo(x - w, y);
        ctx.bezierCurveTo(x - w * 0.4, y - lift * 1.5, x + w * 0.3, y - lift, x + w, y + lift * 0.4);
        ctx.bezierCurveTo(x + w * 0.4, y + lift * 0.3, x - w * 0.3, y + lift * 0.3, x - w, y);
        ctx.fill();
        if (unit > 90) curve(ctx, crest, Math.max(1, unit * 0.005), [[x - w * 0.9, y - lift * 0.35], [x - w * 0.1, y - lift * 1.1], [x + w * 0.8, y]]);
      }
    }

    // ── Cracks: trunks on a loose grid, both ends branch by the same rule
    const cellW = 1.56;
    const cellH = 0.94;
    const [reachX, reachY] = [width / unit / 2 + 1.5, height / unit / 2 / slant + 1.2];
    const smallest = Math.max(0.006, 1.1 / unit);
    const order = Math.round(1 + branching * 2);
    interface Trunk {
      x: number;
      y: number;
      half: number;
      angle: number;
      col: number;
      row: number;
      cracks: Crack[];
    }
    const trunks: Trunk[] = [];
    const lean = (plan() - 0.5) * 0.3;
    for (let row = Math.floor(-reachY / cellH); row <= Math.ceil(reachY / cellH); row++) {
      for (let col = Math.floor(-reachX / cellW); col <= Math.ceil(reachX / cellW); col++) {
        const own = crackAt(col, row);
        const [dx, dy, thick, turn] = rolls(own, 4);
        const [x, y] = [(col + (row % 2 ? 0.5 : 0) + 0.25 + dx * 0.5) * cellW, (row + 0.32 + dy * 0.36) * cellH];
        const half = (0.092 + thick * 0.055) * crackSize;
        const angle = lean + (turn - 0.5) * 0.7 + swell(x * 0.5, y * 0.5) * 0.4;
        const cracks: Crack[] = [];
        growCrack(forkRand(own), x, y, angle, half, order, branching, smallest, cracks);
        growCrack(forkRand(own), x, y, angle + Math.PI, half, order, branching, smallest, cracks);
        trunks.push({ x, y, half, angle, col, row, cracks });
      }
    }

    // Edge points on the picture, moved a share of the way down to the bottom line
    const edge = ({ x, y, half, nx, ny, j1, j2 }: Crack['points'][number], side: number, t: number, wide = 0): Dot => {
      const h = half * (0.86 + (side > 0 ? j1 : j2) * 0.3) + (half > 0.0005 ? wide : wide * 0.6);
      const [ex, ey] = toScreen(x + nx * h * side, y + ny * h * side);
      const [bx, by] = toScreen(x, y);
      return [mix(ex, bx, t), mix(ey, by + half * unit * 0.36, t)];
    };
    const drawn = trunks.filter(({ x, y }) => Math.abs(x) < reachX && Math.abs(y) < reachY).flatMap(({ cracks }) => cracks).filter(({ points }) => {
      const [a, b] = [toScreen(points[0].x, points[0].y), toScreen(points[points.length - 1].x, points[points.length - 1].y)];
      const pad = unit * (points[0].half * 2 + 0.1);
      return Math.max(a[0], b[0]) > -pad && Math.min(a[0], b[0]) < width + pad && Math.max(a[1], b[1]) > -pad && Math.min(a[1], b[1]) < height + pad;
    });
    const lip = Math.max(0.011, 1.6 / unit);
    const wrap = (points: Crack['points'], t: number, wide: number, dy = 0) => {
      ctx.beginPath();
      for (const point of points) {
        const [x, y] = edge(point, 1, t, wide);
        ctx.lineTo(x, y + dy);
      }
      for (const point of [...points].reverse()) {
        const [x, y] = edge(point, -1, t, wide);
        ctx.lineTo(x, y + dy);
      }
      ctx.closePath();
      ctx.fill();
    };
    // Rounded snow edge: a shadow outside, a bright lip inside it
    ctx.fillStyle = drift;
    for (const { points } of drawn) wrap(points, 0, lip * 2.6, unit * lip * 0.7);
    ctx.fillStyle = crest;
    for (const { points } of drawn) wrap(points, 0, lip);
    // All cracks go down one step at a time, so arms join without a seam
    for (const [level, depth] of steps.entries()) {
      for (const { points } of drawn) {
        const start = points[0];
        // The sun stands low in front, on the left
        const facing = -start.nx * -0.55 + -start.ny * 0.84;
        const t = depth * 0.86;
        for (const side of [1, -1]) {
          ctx.fillStyle = (facing * side > 0 ? sunny : shady)[level];
          ctx.beginPath();
          for (const [i, point] of points.entries()) {
            // Layers of old snow run unevenly along the wall
            const wave = level === 0 ? 0 : (((i * 0.618 + level * 0.37 + point.j1) % 1) - 0.5) * (0.62 / levels);
            ctx.lineTo(...edge(point, side, clamp(t + wave, 0, 1)));
          }
          for (const point of [...points].reverse()) ctx.lineTo(...edge(point, side, 1));
          ctx.closePath();
          ctx.fill();
        }
      }
    }
    // Glints and icicles on the sunny walls
    if (unit > 150) {
      for (const { points } of drawn) {
        if (points[0].half < 0.03) continue;
        const side = -points[0].nx * -0.55 + -points[0].ny * 0.84 > 0 ? 1 : -1;
        for (const point of points.slice(1, -1)) {
          if (point.j2 < 0.45 || point.half < 0.03) continue;
          const [a, b] = [edge(point, side, 0.02), edge(point, side, 0.12 + point.j1 * 0.2)];
          line(ctx, withAlpha(pale, 0.8), Math.max(1, unit * 0.006 * (0.5 + point.j2)), [a, b]);
        }
      }
    }

    // Which spots are open snow
    const bucket = 0.2;
    const taken = new Map<number, { x: number; y: number; half: number }[]>();
    const keyOf = (x: number, y: number) => Math.floor(x / bucket) * 65536 + Math.floor(y / bucket);
    for (const { cracks } of trunks) {
      for (const { points } of cracks) {
        for (const [i, point] of points.entries()) {
          const next = points[Math.min(points.length - 1, i + 1)];
          for (const t of [0, 0.5]) {
            const spot = { x: mix(point.x, next.x, t), y: mix(point.y, next.y, t), half: mix(point.half, next.half, t) };
            const key = keyOf(spot.x, spot.y);
            taken.set(key, [...(taken.get(key) ?? []), spot]);
          }
        }
      }
    }
    const isOpen = (x: number, y: number, room: number) => {
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (const spot of taken.get(keyOf(x + dx * bucket, y + dy * bucket)) ?? []) {
            if (Math.hypot(spot.x - x, spot.y - y) < spot.half + room) return false;
          }
        }
      }
      return true;
    };

    interface Prop {
      y: number;
      draw: () => void;
    }
    const props: Prop[] = [];
    const body = 0.118;
    const tall = body * unit;
    const brightOf = (roll: number) => contrastingColor(snow, [pick(tones.brights, roll), pick(tones.brights, (roll + 0.4) % 1), ink], 1.7);
    const shadowAt = (x: number, y: number, size: number) => {
      ctx.fillStyle = paint.shade;
      ctx.beginPath();
      ctx.ellipse(x + size * 0.34, y - size * 0.05, size * 0.44, size * 0.07, -0.16, 0, TAU);
      ctx.fill();
    };
    const steps2 = (from: Dot, to: Dot) => {
      const count = Math.floor(Math.hypot(to[0] - from[0], to[1] - from[1]) / (unit * 0.02));
      for (let i = 1; i < count; i++) {
        const [x, y] = between(from, to, i / count);
        disc(ctx, drift, x + (i % 2 ? 1 : -1) * unit * 0.005, y, unit * 0.0055, unit * 0.0035);
      }
    };

    // ── What happens at the trunks: ladders, a rescue, the hut
    const deck = Math.floor(plan() * 3);
    const huts: Dot[] = [];
    for (const { x, y, half, angle, col, row } of trunks) {
      if (tall < 8) break;
      const own = storyAt(col, row);
      const [there, bright, flip, along] = rolls(own, 4);
      const looks = Array.from({ length: 5 }, () => dress(tones, snow, own));
      const kind = (((col * 2 + row + deck) % 3) + 3) % 3;
      if (there > climbers * 1.08 - 0.1) continue;
      const [mx, my] = toScreen(x, y);
      if (mx < -unit * 0.5 || mx > width + unit * 0.5 || my < -unit * 0.5 || my > height + unit * 0.5) continue;
      const gear = brightOf(bright);
      const facing = flip < 0.5 ? 1 : -1;
      const nx = Math.sin(angle);
      const ny = -Math.cos(angle);
      if (kind === 0 || kind === 1) {
        // Rope team over a ladder, across the crack
        const span = half + 0.045;
        const ends: [Dot, Dot] = [toScreen(x + nx * span, y + ny * span), toScreen(x - nx * span, y - ny * span)];
        const sway = (along - 0.5) * 0.2;
        const places = [-0.46, -0.27, 0, 0.27, 0.46].map((d) => ({ d, x: x - nx * d + facing * d * 0.3 + sway * Math.sin(d * 5), y: y - ny * d }));
        const team = places.filter(({ d, x: tx, y: ty }) => d === 0 || ((climbers > 0.6 || Math.abs(d) < 0.4) && isOpen(tx, ty, 0.012)));
        const linked = team.map(({ d, x: tx, y: ty }) => {
          const [px, py] = toScreen(tx, ty);
          return d === 0 ? { d, px: mix(ends[0][0], ends[1][0], 0.5), py: mix(ends[0][1], ends[1][1], 0.5) } : { d, px, py };
        });
        props.push({ y: Math.min(ends[0][1], ends[1][1]) - unit * 0.02, draw: () => {
          // Ladder in the same slant as the snow
          const [dx, dy] = [ends[1][0] - ends[0][0], ends[1][1] - ends[0][1]];
          const w = unit * 0.021;
          const long = Math.hypot(dx, dy);
          const [ox, oy] = [(-dy / long) * w || w, (dx / long) * w * 0.7];
          for (const s of [1, -1]) line(ctx, ink, Math.max(1.4, unit * 0.0085), [[ends[0][0] + ox * s, ends[0][1] + oy * s], [ends[1][0] + ox * s, ends[1][1] + oy * s]]);
          const rungs = Math.max(4, Math.round(long / (unit * 0.03)));
          for (let i = 0; i <= rungs; i++) {
            const [px, py] = between(ends[0], ends[1], i / rungs);
            line(ctx, lerpColor(wood, pale, 0.3), Math.max(1.2, unit * 0.007), [[px + ox, py + oy], [px - ox, py - oy]], 'butt');
          }
          for (const [i, { px, py }] of linked.slice(1).entries()) {
            const before = linked[i];
            if (before.d !== 0 && linked[i + 1].d !== 0) steps2([before.px, before.py], [px, py]);
          }
        } });
        for (const [i, { d, px, py }] of linked.entries()) props.push({ y: py, draw: () => {
          if (d !== 0) shadowAt(px, py, tall);
          const next = linked[i + 1];
          const pose = d === 0 ? BALANCE : d < 0 ? (i === 0 ? TUG : WAIT) : TREK;
          place(ctx, px, py, tall, () => climber(ctx, paint, looks[i % 5], pose, d > 0 ? 'axe' : 'pack', i % 2 ? gear : paint.rope), 0, d < 0 ? -facing : facing);
          if (next) {
            const [a, b]: [Dot, Dot] = [[px, py - tall * 0.44], [next.px, next.py - tall * 0.44]];
            curve(ctx, rope, Math.max(1.3, unit * 0.0055), [a, [mix(a[0], b[0], 0.5) + unit * 0.012 * facing, mix(a[1], b[1], 0.5) + unit * 0.022], b]);
          }
        } });
      } else {
        // Hut on the near rim, and a friend let down on a rope
        const hutAt: Dot = [x - nx * (half + 0.03) + Math.cos(angle) * 0.3 * facing, y - ny * (half + 0.03) + Math.sin(angle) * 0.3 * facing];
        const [hx, hy] = toScreen(hutAt[0], hutAt[1] + 0.05);
        huts.push([hx, hy]);
        const size = unit * 0.25;
        const wall = contrastingColor(snow, [rich ? hue(12) : wood, wood, ink], 2);
        props.push({ y: hy, draw: () => {
          shape(ctx, crest, [[hx - size * 0.7, hy + size * 0.08], [hx - size * 0.3, hy - size * 0.1], [hx + size * 0.4, hy - size * 0.06], [hx + size * 0.74, hy + size * 0.12], [hx, hy + size * 0.2]]);
          place(ctx, hx, hy, size, () => hut(ctx, paint, wall, contrastingColor(wall, [ink, wood], 1.3), gear), 0, facing);
        } });
        const [rx, ry] = toScreen(x + nx * (half + 0.03) - Math.cos(angle) * 0.16 * facing, y + ny * (half + 0.03) - Math.sin(angle) * 0.16 * facing);
        const drop = half * unit * 0.62 + tall * 0.42;
        props.push({ y: ry, draw: () => {
          shadowAt(rx, ry, tall);
          place(ctx, rx - facing * tall * 0.3, ry - tall * 0.02, tall, () => climber(ctx, paint, looks[0], BELAY, 'pack', gear), 0, facing);
          const [px, py] = [rx + facing * tall * 0.12, ry + drop];
          line(ctx, rope, Math.max(1.3, unit * 0.0055), [[rx - facing * tall * 0.12, ry - tall * 0.24], [rx + facing * tall * 0.1, ry + unit * 0.012], [px + facing * tall * 0.02, py - tall * 0.62]]);
          place(ctx, px, py, tall * 0.92, () => climber(ctx, paint, looks[1], DANGLE, 'none', paint.lamp), 0, -facing);
        } });
      }
    }

    // ── Things on open snow
    const items = tossLayout(layoutRand, {
      width,
      height,
      granularity,
      gap: 0.02,
      tiers: [
        { radius: 0.165, jitter: 0.1, fill: 0.9 },
        { radius: 0.062, jitter: 0.1, fill: 0.8 },
        { radius: 0.02, jitter: 0.4, fill: 0.55 },
      ],
    });
    /** The middles of the trunks belong to the rope teams. */
    const isFree = ({ x, y }: { x: number; y: number }) => trunks.every((trunk) => {
      const [mx, my] = toScreen(trunk.x, trunk.y);
      return Math.hypot((x - mx) / 1.25, y - my) > unit * 0.36;
    }) && huts.every(([hx, hy]) => Math.hypot((x - hx) / 1.15, y - hy + unit * 0.08) > unit * 0.35);
    const heroes = items.filter((item) => item.tier === 0 && isFree(item)).sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy));
    const mammothFirst = plan() < 0.75;
    for (const item of items) {
      const { x, y, r, tier } = item;
      const own = forkRand(item.rand);
      const [kind, side, there, bright, extra] = rolls(own, 5);
      const [look, second] = [dress(tones, snow, own), dress(tones, snow, own)];
      const [u, v] = [(x - cx) / unit, (y - cy) / unit / slant];
      const mirror = side < 0.5 ? 1 : -1;
      if (tier === 0) {
        const rank = heroes.indexOf(item);
        if (r < 14 || rank < 0) continue;
        const role = rank === 0 && mammothFirst ? 0 : rank === 1 ? 1 : Math.max(kind, rank < 6 ? 0.15 : 0);
        if (role < 0.14) {
          // Window of clear old ice with something hairy in it
          const hole = blobPoints(own, { x, y, rx: r * 1.12, ry: r * 0.8, points: 10, irregularity: 0.14 });
          const outline = (grow: number, dy = 0): Dot[] => hole.map((p) => [x + (p.x - x) * grow, y + (p.y - y) * grow + dy] as const);
          props.push({ y: y - r * 0.8, draw: () => {
            shape(ctx, drift, outline(1.16, r * 0.03));
            shape(ctx, crest, outline(1.1));
            shape(ctx, sunny[Math.floor(levels * 0.3)], outline(1));
            ctx.save();
            ctx.beginPath();
            traceClosedPath(ctx, outline(0.98, r * 0.03).map(([px, py]) => ({ x: px, y: py })));
            ctx.clip();
            shape(ctx, sunny[Math.floor(levels * 0.55)], outline(0.9, r * 0.04));
            const veil = (color: string, share = 0.3) => lerpColor(color, sunny[1], share);
            const coat = contrastingColor(sunny[Math.floor(levels * 0.55)], [veil(rich ? relight(hue(24), 30) : night ? one : ink, 0.12), veil(ink, 0.1), pale], 1.7);
            place(ctx, x - r * 0.12 * mirror, y + r * 0.06, r * 0.62, () => mammoth(ctx, coat, lerpColor(coat, ink, 0.4), veil(pale), veil(pale, 0.15), ink), -0.06, mirror);
            // Cracks and shine in the ice above it
            for (const [ax, w] of [[-0.74, 0.12], [-0.5, 0.05], [0.5, 0.08]]) poly(ctx, withAlpha(pale, 0.26), [[x + ax * r, y + r], [x + (ax + w) * r, y + r], [x + (ax + w + 0.5) * r, y - r], [x + (ax + 0.5) * r, y - r]]);
            for (const [ax, ay, turn] of [[-0.7, -0.1, 0.5], [0.6, 0.34, 2.4], [0.2, -0.6, 1.3]]) {
              const [px, py] = [x + ax * r, y + ay * r];
              line(ctx, withAlpha(pale, 0.75), Math.max(1, r * 0.018), [[px, py], [px + Math.cos(turn) * r * 0.24, py + Math.sin(turn) * r * 0.14], [px + Math.cos(turn + 0.5) * r * 0.46, py + Math.sin(turn + 0.4) * r * 0.3]]);
            }
            for (const [ax, ay] of [[-0.56, 0.44], [0.3, 0.62], [0.74, -0.2], [-0.2, -0.62]]) disc(ctx, withAlpha(pale, 0.7), x + ax * r, y + ay * r, r * 0.025);
            ctx.restore();
          } });
          props.push({ y: y + r * 0.5, draw: () => {
            const [px, py] = [x - mirror * r * 1.16, y + r * 0.42];
            if (tall < 8) return;
            shadowAt(px, py, tall);
            place(ctx, px, py, tall, () => {
              climber(ctx, paint, look, KNEEL, 'pack', brightOf(bright));
              line(ctx, ink, 0.03, [[0.36, -0.34], [0.42, -0.4]]);
              ctx.strokeStyle = ink;
              ctx.lineWidth = 0.028;
              ctx.beginPath();
              ctx.arc(0.5, -0.47, 0.085, 0, TAU);
              ctx.stroke();
            }, 0, mirror);
          } });
        } else if (role < 0.45) {
          // Broken ice towers
          props.push({ y: y + r * 0.5, draw: () => {
            shape(ctx, drift, [[x - r, y + r * 0.3], [x - r * 0.4, y - r * 0.1], [x + r * 0.7, y], [x + r * 1.1, y + r * 0.4], [x + r * 0.2, y + r * 0.66]]);
            for (const [dx, dy, w, h] of [[-0.42, -0.06, 0.3, 0.62], [0.3, -0.12, 0.34, 0.9], [-0.66, 0.26, 0.22, 0.34], [0.02, 0.3, 0.28, 0.5], [0.64, 0.3, 0.2, 0.28]]) icePillar(ctx, x + dx * r * mirror, y + dy * r, w * r, h * r * (0.8 + extra * 0.4), crest, sunny[1], sunny[Math.floor(levels * 0.6)]);
          } });
        } else if (role < 0.8) {
          // Bare rock with a cairn, and a chamois
          props.push({ y: y + r * 0.4, draw: () => {
            shape(ctx, drift, [[x - r * 1.05, y + r * 0.4], [x - r * 0.4, y - r * 0.1], [x + r * 0.7, y], [x + r * 1.1, y + r * 0.5], [x + r * 0.1, y + r * 0.7]]);
            const { rock } = paint;
            poly(ctx, rock, [[x - r * 0.92, y + r * 0.4], [x - r * 0.62, y - r * 0.14], [x - r * 0.3, y - r * 0.3], [x - r * 0.05, y - r * 0.72], [x + r * 0.32, y - r * 0.52], [x + r * 0.52, y - r * 0.08], [x + r * 0.96, y + r * 0.42], [x + r * 0.2, y + r * 0.56], [x - r * 0.4, y + r * 0.54]]);
            poly(ctx, lerpColor(rock, pale, 0.2), [[x - r * 0.62, y - r * 0.14], [x - r * 0.3, y - r * 0.3], [x - r * 0.05, y - r * 0.72], [x + r * 0.02, y - r * 0.1], [x - r * 0.24, y + r * 0.5], [x - r * 0.7, y + r * 0.44]]);
            poly(ctx, crest, [[x - r * 0.3, y - r * 0.32], [x - r * 0.05, y - r * 0.76], [x + r * 0.34, y - r * 0.55], [x + r * 0.42, y - r * 0.3], [x + r * 0.22, y - r * 0.4], [x + r * 0.08, y - r * 0.26], [x - r * 0.06, y - r * 0.42]]);
            poly(ctx, crest, [[x - r * 0.66, y - r * 0.1], [x - r * 0.56, y - r * 0.2], [x - r * 0.36, y - r * 0.24], [x - r * 0.42, y - r * 0.02], [x - r * 0.52, y - r * 0.08]]);
            if (tall > 8) place(ctx, x + r * 0.12, y - r * 0.6, tall * 0.8, () => chamois(ctx, contrastingColor(snow, [wood, ink], 2), ink, pale), 0, mirror);
          } });
        } else {
          // Camp
          props.push({ y: y + r * 0.3, draw: () => {
            shape(ctx, crest, [[x - r, y + r * 0.2], [x - r * 0.3, y - r * 0.16], [x + r * 0.7, y - r * 0.1], [x + r * 1.05, y + r * 0.3], [x, y + r * 0.5]]);
            place(ctx, x - r * 0.4 * mirror, y + r * 0.02, r * 0.86, () => tent(ctx, brightOf(bright), paint), 0, mirror);
            place(ctx, x + r * 0.42 * mirror, y + r * 0.26, r, () => tent(ctx, brightOf((bright + 0.5) % 1), paint), 0, mirror);
            if (tall > 8 && there < climbers) place(ctx, x - r * 0.35 * mirror, y + r * 0.42, tall, () => climber(ctx, paint, second, BELAY, 'none', brightOf(extra)), 0, mirror);
          } });
        }
      } else if (tier === 1) {
        if (there > climbers * 1.1 - 0.16 || r < 4.5 || !isOpen(u, v + 0.03, 0.055)) continue;
        const scene = pick(SCENES, kind);
        props.push({ y: y + r * 0.8, draw: () => {
          shadowAt(x, y + r * 0.8, r * 1.8);
          place(ctx, x, y + r * 0.8, r * 1.85, () => scene(ctx, paint, look, brightOf(bright), brightOf((bright + 0.35) % 1)), 0, mirror);
        } });
      } else if (r > 2 && isOpen(u, v, 0.02)) {
        props.push({ y: y - r * 3, draw: () => {
          disc(ctx, drift, x + r * 0.3, y + r * 0.2, r * 1.1, r * 0.6);
          if (kind < 0.3) icePillar(ctx, x, y, r * 0.8, r * (0.5 + extra), crest, sunny[0], sunny[Math.min(levels - 1, 2)]);
          else disc(ctx, crest, x, y, r, r * 0.62);
        } });
      }
    }
    props.sort((a, b) => a.y - b.y);
    for (const { draw } of props) draw();
  },
};
