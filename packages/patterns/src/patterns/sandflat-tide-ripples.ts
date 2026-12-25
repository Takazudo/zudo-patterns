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
  type TossItem,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'rippleSize', label: 'Ripple Size', min: 0.7, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pools', label: 'Pools', min: 0.25, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'finds', label: 'Finds', min: 0.35, max: 1, step: 0.05, defaultValue: 0.8 },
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
  sand: string;
  wet: string;
  wood: string;
  shell: string;
  coral: string;
  gold: string;
  sea: string;
  weed: string;
  shade: string;
}

type Find = (ctx: Ctx, paint: Paint, rand: Rand) => void;

// ── Finds, each about 2 wide around (0, 0), seen from above ─────────────────

const scallop: Find = (ctx, { shell, coral, ink, pale }, rand) => {
  const body = rand() < 0.5 ? coral : shell;
  const rib = lerpColor(body, ink, 0.26);
  poly(ctx, rib, [[-0.3, 0.62], [0.3, 0.62], [0.36, 0.86], [-0.36, 0.86]]);
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.moveTo(0, 0.8);
  for (let i = 0; i <= 8; i++) {
    const a = Math.PI * (1.08 + (i / 8) * 0.84);
    const [x, y] = [Math.cos(a) * 0.86, 0.1 + Math.sin(a) * 0.82];
    if (i === 0) ctx.quadraticCurveTo(-0.75, 0.5, x, y);
    else ctx.quadraticCurveTo(Math.cos(a - 0.165) * 1.02, 0.1 + Math.sin(a - 0.165) * 0.98, x, y);
  }
  ctx.quadraticCurveTo(0.75, 0.5, 0, 0.8);
  ctx.fill();
  for (let i = 1; i < 8; i++) {
    const a = Math.PI * (1.08 + (i / 8) * 0.84);
    line(ctx, rib, 0.045, [[Math.cos(a) * 0.12, 0.7], [Math.cos(a) * 0.76, 0.1 + Math.sin(a) * 0.72]]);
  }
  ctx.strokeStyle = lerpColor(body, pale, 0.55);
  ctx.lineWidth = 0.06;
  ctx.beginPath();
  ctx.ellipse(0, 0.62, 0.5, 0.52, 0, Math.PI * 1.14, Math.PI * 1.86);
  ctx.stroke();
};

const whelk: Find = (ctx, { shell, gold, ink, pale, coral }, rand) => {
  const body = rand() < 0.5 ? lerpColor(gold, pale, 0.35) : shell;
  const line1 = lerpColor(body, ink, 0.32);
  shape(ctx, body, [[-0.98, 0.02], [-0.6, -0.2], [-0.2, -0.4], [0.3, -0.48], [0.66, -0.2], [0.98, 0.26], [0.62, 0.4], [0.2, 0.44], [-0.3, 0.28], [-0.65, 0.14]]);
  shape(ctx, lerpColor(coral, ink, 0.15), [[0.24, 0.02], [0.52, -0.06], [0.86, 0.24], [0.6, 0.32], [0.34, 0.3]]);
  for (const [x, h] of [[-0.68, 0.17], [-0.44, 0.26], [-0.16, 0.36]]) curve(ctx, line1, 0.055, [[x + 0.06, -h], [x - 0.05, 0.02], [x + 0.08, h * 0.86]]);
  curve(ctx, line1, 0.055, [[0.18, -0.46], [0.08, -0.1], [0.2, 0.42]]);
};

const razorShell: Find = (ctx, { shell, sea, ink, pale }) => {
  for (const [turn, tone] of [[-0.12, lerpColor(sea, ink, 0.25)], [0.14, lerpColor(shell, sea, 0.25)]] as const) place(ctx, 0, turn * 0.6, 1, () => {
    rect(ctx, tone, -0.95, -0.15, 1.9, 0.3, 0.13);
    line(ctx, withAlpha(pale, 0.6), 0.04, [[-0.75, -0.06], [0.7, -0.06]]);
    line(ctx, lerpColor(tone, ink, 0.3), 0.03, [[-0.4, 0.1], [0.8, -0.12]]);
  }, turn);
};

const starfish: Find = (ctx, { coral, gold, pale, ink }, rand) => {
  const body = rand() < 0.6 ? coral : gold;
  const points: Dot[] = [];
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * TAU - Math.PI / 2;
    points.push([Math.cos(a - 0.12) * 0.86, Math.sin(a - 0.12) * 0.86], [Math.cos(a + 0.12) * 0.86, Math.sin(a + 0.12) * 0.86], [Math.cos(a + 0.42) * 0.42, Math.sin(a + 0.42) * 0.42], [Math.cos(a + TAU / 10 + 0.2) * 0.42, Math.sin(a + TAU / 10 + 0.2) * 0.42]);
  }
  shape(ctx, body, points);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * TAU - Math.PI / 2;
    for (const r of [0.2, 0.38, 0.54, 0.68]) disc(ctx, lerpColor(body, pale, 0.6), Math.cos(a) * r, Math.sin(a) * r, 0.052 - r * 0.02);
  }
  disc(ctx, lerpColor(body, ink, 0.2), 0, 0, 0.07);
};

const sandDollar: Find = (ctx, { pale, shell, ink }) => {
  const body = lerpColor(shell, pale, 0.5);
  disc(ctx, body, 0, 0, 0.74, 0.7);
  const mark = lerpColor(body, ink, 0.32);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * TAU - Math.PI / 2;
    ctx.strokeStyle = mark;
    ctx.lineWidth = 0.05;
    ctx.beginPath();
    ctx.ellipse(Math.cos(a) * 0.32, Math.sin(a) * 0.32, 0.2, 0.085, a, 0, TAU);
    ctx.stroke();
  }
  disc(ctx, mark, 0, 0, 0.05);
};

const crab: Find = (ctx, { coral, ink, pale }) => {
  const dark = lerpColor(coral, ink, 0.28);
  for (const s of [-1, 1]) {
    for (const [i, y] of [-0.02, 0.16, 0.32].entries()) line(ctx, dark, 0.075, [[s * 0.4, y], [s * (0.72 + i * 0.02), y - 0.08 + i * 0.1], [s * (0.9 - i * 0.08), y + 0.18 + i * 0.08]]);
    curve(ctx, coral, 0.12, [[s * 0.4, -0.16], [s * 0.66, -0.3], [s * 0.62, -0.52]]);
    ctx.fillStyle = coral;
    ctx.beginPath();
    ctx.ellipse(s * 0.56, -0.66, 0.2, 0.17, s * 0.4, 0, TAU);
    ctx.fill();
    poly(ctx, dark, [[s * 0.52, -0.66], [s * 0.38, -0.9], [s * 0.6, -0.86]]);
    line(ctx, coral, 0.05, [[s * 0.13, -0.24], [s * 0.14, -0.42]]);
    disc(ctx, pale, s * 0.14, -0.45, 0.075);
    disc(ctx, ink, s * 0.14, -0.46, 0.036);
  }
  shape(ctx, coral, [[-0.5, -0.08], [-0.28, -0.3], [0.28, -0.3], [0.5, -0.08], [0.32, 0.26], [-0.32, 0.26]]);
  curve(ctx, dark, 0.045, [[-0.16, 0.04], [0, 0.12], [0.16, 0.04]]);
};

const seaweed: Find = (ctx, { weed, ink, gold }, rand) => {
  const lit = lerpColor(weed, gold, 0.3);
  const [bend] = rolls(rand, 1);
  for (const [i, [dx, dy]] of ([[-0.8, -0.42], [-0.3, -0.8], [0.34, -0.72], [0.86, -0.26]] as const).entries()) {
    const color = i % 2 ? weed : lit;
    curve(ctx, color, 0.17, [[0, 0.6], [dx * 0.3 + (bend - 0.5) * 0.4, 0.2 + dy * 0.2], [dx * 0.8, dy * 0.5], [dx, dy]]);
    for (const t of [0.45, 0.75]) disc(ctx, lerpColor(color, ink, 0.25), dx * t * 0.95, 0.5 + (dy - 0.5) * t, 0.085);
  }
};

const feather: Find = (ctx, { pale, ink, sea }) => {
  const body = lerpColor(pale, sea, 0.2);
  shape(ctx, body, [[-0.7, 0.24], [-0.3, -0.12], [0.3, -0.36], [0.9, -0.44], [0.6, -0.06], [0.1, 0.2], [-0.4, 0.34]]);
  shape(ctx, lerpColor(body, ink, 0.5), [[0.42, -0.38], [0.9, -0.44], [0.62, -0.08], [0.36, 0.06]]);
  curve(ctx, ink, 0.04, [[-0.98, 0.46], [-0.3, 0.12], [0.7, -0.34]]);
  line(ctx, lerpColor(body, ink, 0.4), 0.035, [[0.0, 0.0], [0.05, 0.2]]);
};

const bottle: Find = (ctx, { weed, sea, pale, wood, ink }) => {
  const glass = lerpColor(sea, weed, 0.4);
  rect(ctx, glass, -0.62, -0.26, 1.05, 0.52, 0.16);
  rect(ctx, glass, 0.36, -0.11, 0.42, 0.22);
  rect(ctx, wood, 0.74, -0.1, 0.18, 0.2, 0.04);
  rect(ctx, pale, -0.44, -0.12, 0.6, 0.25, 0.05);
  for (const x of [-0.3, -0.1, 0.06]) line(ctx, lerpColor(pale, ink, 0.4), 0.024, [[x, -0.09], [x, 0.1]], 'butt');
  line(ctx, withAlpha(pale, 0.7), 0.05, [[-0.48, -0.18], [0.2, -0.18]]);
};

const float: Find = (ctx, { sea, pale, ink, wood }) => {
  disc(ctx, lerpColor(sea, ink, 0.1), 0, 0, 0.66);
  disc(ctx, lerpColor(sea, pale, 0.35), -0.08, -0.08, 0.5);
  ctx.strokeStyle = wood;
  ctx.lineWidth = 0.07;
  ctx.beginPath();
  ctx.ellipse(0, 0, 0.66, 0.26, 0.4, 0, TAU);
  ctx.moveTo(0.26, 0.6);
  ctx.ellipse(0, 0, 0.26, 0.66, 0.4, 0, TAU);
  ctx.stroke();
  disc(ctx, pale, -0.24, -0.3, 0.13, 0.08, -0.6);
  curve(ctx, wood, 0.06, [[0.44, 0.44], [0.7, 0.5], [0.84, 0.74]]);
};

const urchin: Find = (ctx, { coral, sea, ink, pale }, rand) => {
  const body = rand() < 0.5 ? lerpColor(sea, coral, 0.45) : coral;
  for (let i = 0; i < 22; i++) {
    const a = (i / 22) * TAU;
    line(ctx, lerpColor(body, ink, i % 2 ? 0.45 : 0.2), 0.05, [[Math.cos(a) * 0.4, Math.sin(a) * 0.38], [Math.cos(a) * (0.84 + (i % 3) * 0.06), Math.sin(a) * (0.8 + (i % 3) * 0.06)]]);
  }
  disc(ctx, body, 0, 0, 0.5, 0.47);
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * TAU;
    for (const r of [0.18, 0.34]) disc(ctx, lerpColor(body, pale, 0.5), Math.cos(a) * r, Math.sin(a) * r * 0.94, 0.036);
  }
};

const bucket: Find = (ctx, { coral, gold, sea, ink, sand, shell }, rand) => {
  const body = rand() < 0.5 ? coral : sea;
  curve(ctx, lerpColor(body, ink, 0.3), 0.055, [[-0.44, -0.42], [-0.1, -0.98], [0.36, -0.5]]);
  poly(ctx, body, [[-0.5, -0.42], [0.42, -0.42], [0.28, 0.44], [-0.36, 0.44]]);
  disc(ctx, lerpColor(body, ink, 0.3), -0.04, -0.42, 0.46, 0.15);
  disc(ctx, shell, -0.18, -0.46, 0.17, 0.12);
  disc(ctx, gold, 0.12, -0.45, 0.17, 0.1);
  line(ctx, lerpColor(body, sand, 0.6), 0.08, [[-0.4, -0.04], [0.34, -0.04]], 'butt');
  line(ctx, gold, 0.09, [[0.94, -0.6], [0.7, 0.06]]);
  shape(ctx, gold, [[0.52, 0.0], [0.82, 0.1], [0.76, 0.5], [0.58, 0.56], [0.46, 0.38]]);
};

const boot: Find = (ctx, { wood, ink, pale, weed }) => {
  const body = lerpColor(wood, ink, 0.35);
  shape(ctx, body, [[-0.5, -0.8], [-0.02, -0.82], [0.06, -0.1], [0.62, 0.12], [0.8, 0.44], [0.0, 0.5], [-0.46, 0.46], [-0.42, -0.1]]);
  rect(ctx, ink, -0.5, 0.4, 1.3, 0.15, 0.05);
  disc(ctx, ink, -0.26, -0.8, 0.24, 0.08);
  for (const y of [-0.5, -0.3, -0.1]) line(ctx, pale, 0.045, [[-0.14, y], [0.08, y + 0.08]]);
  curve(ctx, weed, 0.09, [[-0.5, -0.78], [-0.66, -0.4], [-0.54, -0.1]]);
};

const mermaidPurse: Find = (ctx, { ink, wood }) => {
  const body = lerpColor(ink, wood, 0.35);
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) curve(ctx, body, 0.08, [[sx * 0.4, sy * 0.2], [sx * 0.7, sy * 0.36], [sx * 0.86, sy * 0.24]]);
  rect(ctx, body, -0.5, -0.32, 1, 0.64, 0.14);
  rect(ctx, lerpColor(body, wood, 0.5), -0.28, -0.16, 0.56, 0.32, 0.1);
};

/** Coiled heap that a lugworm leaves, with the dimple beside it. */
const wormCast: Find = (ctx, { sand, ink, pale, shade }, rand) => {
  const [turn] = rolls(rand, 1);
  disc(ctx, shade, 0.12, 0.12, 0.66, 0.42);
  disc(ctx, shade, -0.92, 0.2, 0.18, 0.13);
  const body = lerpColor(sand, ink, 0.16);
  const coil: Dot[] = [];
  for (let i = 0; i <= 40; i++) {
    const a = turn * TAU + i * 0.5;
    const r = 0.56 * (1 - i / 48);
    coil.push([Math.cos(a) * r, Math.sin(a) * r * 0.66 - i * 0.008]);
  }
  curve(ctx, lerpColor(body, ink, 0.4), 0.21, coil);
  curve(ctx, body, 0.14, coil);
  curve(ctx, lerpColor(body, pale, 0.5), 0.045, coil.map(([x, y]) => [x - 0.02, y - 0.03]));
};

const FINDS: readonly Find[] = [scallop, starfish, whelk, seaweed, crab, razorShell, bucket, sandDollar, bottle, feather, urchin, float, boot, mermaidPurse];

// ── Bigger things, feet on y = 0 ────────────────────────────────────────────

/** Small wader bird, 1 tall. */
function wader(ctx: Ctx, coat: string, belly: string, beak: string, ink: string, pose: number) {
  const dip = pose < 0.45;
  for (const [x, foot] of dip ? [[-0.05, -0.1], [0.06, 0.08]] : [[-0.05, -0.16], [0.05, 0.12]]) line(ctx, beak, 0.035, [[x, -0.42], [(x + foot) / 2 + 0.03, -0.2], [foot, 0]]);
  shape(ctx, belly, [[-0.3, -0.46], [-0.06, -0.62], [0.24, -0.58], [0.3, -0.44], [0.08, -0.32], [-0.16, -0.34]]);
  shape(ctx, coat, [[-0.5, -0.42], [-0.16, -0.64], [0.2, -0.66], [0.26, -0.54], [0, -0.42]]);
  if (dip) {
    curve(ctx, coat, 0.13, [[0.2, -0.58], [0.34, -0.52], [0.4, -0.4]]);
    disc(ctx, coat, 0.42, -0.36, 0.1, 0.09);
    line(ctx, beak, 0.04, [[0.46, -0.3], [0.56, -0.02]]);
    disc(ctx, ink, 0.45, -0.37, 0.02);
  } else {
    curve(ctx, coat, 0.13, [[0.18, -0.58], [0.27, -0.7], [0.27, -0.8]]);
    disc(ctx, coat, 0.29, -0.85, 0.1, 0.09);
    line(ctx, beak, 0.04, [[0.36, -0.84], [0.68, -0.78]]);
    disc(ctx, ink, 0.32, -0.87, 0.02);
  }
}

/** Stranded fishing boat that leans on its bilge, 2 wide. */
function strandedBoat(ctx: Ctx, paint: Paint, roll: number) {
  const { wood, ink, pale, coral, sea, gold, weed, sand } = paint;
  const hull = contrastingColor(sand, [roll < 0.5 ? sea : coral, ink], 1.5);
  const inside = lerpColor(wood, pale, 0.25);
  // Rope and anchor in the sand
  curve(ctx, lerpColor(wood, pale, 0.4), 0.03, [[0.8, -0.42], [1.05, -0.08], [0.98, 0.14], [1.24, 0.2]]);
  line(ctx, ink, 0.05, [[1.2, 0.02], [1.32, 0.34]]);
  line(ctx, ink, 0.04, [[1.14, 0.14], [1.32, 0.07]]);
  curve(ctx, ink, 0.05, [[1.13, 0.36], [1.28, 0.4], [1.47, 0.24]]);
  ctx.save();
  ctx.rotate(-0.13);
  // Mast with a slack line
  line(ctx, wood, 0.055, [[0.08, -0.4], [0.02, -1.42]]);
  line(ctx, wood, 0.04, [[0.06, -0.62], [-0.62, -0.72]]);
  line(ctx, ink, 0.012, [[0.02, -1.4], [0.92, -0.56]], 'butt');
  line(ctx, ink, 0.012, [[0.02, -1.4], [-0.84, -0.44]], 'butt');
  shape(ctx, pale, [[0.05, -0.68], [-0.2, -0.72], [-0.58, -0.76], [-0.5, -0.64], [-0.2, -0.6], [0.04, -0.58]]);
  poly(ctx, coral, [[0.02, -1.4], [0.28, -1.32], [0.03, -1.24]]);
  ctx.fillStyle = inside;
  ctx.beginPath();
  ctx.moveTo(-0.9, -0.42);
  ctx.quadraticCurveTo(0, -0.66, 0.98, -0.62);
  ctx.quadraticCurveTo(0.5, -0.24, -0.1, -0.24);
  ctx.quadraticCurveTo(-0.6, -0.26, -0.9, -0.42);
  ctx.fill();
  for (const x of [-0.42, 0.02, 0.44]) line(ctx, lerpColor(wood, ink, 0.3), 0.06, [[x - 0.03, -0.5 - x * 0.05], [x + 0.03, -0.28 - x * 0.06]], 'butt');
  ctx.fillStyle = hull;
  ctx.beginPath();
  ctx.moveTo(-0.92, -0.42);
  ctx.quadraticCurveTo(-0.62, -0.25, -0.1, -0.24);
  ctx.quadraticCurveTo(0.52, -0.25, 0.99, -0.64);
  ctx.quadraticCurveTo(0.94, -0.12, 0.6, 0.1);
  ctx.quadraticCurveTo(0, 0.24, -0.62, 0.05);
  ctx.quadraticCurveTo(-0.86, -0.12, -0.92, -0.42);
  ctx.fill();
  curve(ctx, pale, 0.055, [[-0.9, -0.4], [-0.55, -0.265], [-0.1, -0.225], [0.44, -0.285], [0.96, -0.6]]);
  for (const drop of [0.1, 0.2]) curve(ctx, lerpColor(hull, ink, 0.3), 0.02, [[-0.86, -0.3 + drop * 0.7], [-0.1, -0.2 + drop], [0.62, -0.24 + drop], [0.94, -0.46 + drop]]);
  curve(ctx, gold, 0.03, [[-0.82, -0.18], [-0.1, -0.04], [0.6, -0.08], [0.92, -0.32]]);
  for (const [x, y] of [[-0.44, 0.02], [-0.3, 0.06], [-0.52, -0.06], [0.2, 0.1], [0.32, 0.07]]) disc(ctx, lerpColor(pale, ink, 0.2), x, y, 0.025);
  curve(ctx, weed, 0.055, [[-0.2, -0.22], [-0.24, 0.0], [-0.17, 0.12]]);
  curve(ctx, weed, 0.045, [[-0.1, -0.22], [-0.09, -0.06], [-0.14, 0.04]]);
  ctx.restore();
  shape(ctx, sand, [[-0.86, 0.16], [-0.5, 0.02], [0.1, 0.12], [0.5, 0.0], [0.82, 0.12], [0.4, 0.26], [-0.4, 0.28]]);
}

/** The dog that found everything, on top of what it found; 2 wide. */
function proudDog(ctx: Ctx, paint: Paint, rand: Rand) {
  const { ink, pale, wood, coral, gold, sand, shade } = paint;
  const [tone] = rolls(rand, 1);
  const coat = contrastingColor(sand, tone < 0.5 ? [wood, ink, pale] : [ink, wood, pale], 1.6);
  const patch = contrastingColor(coat, [pale, ink], 1.6);
  shape(ctx, shade, [[-1, 0.06], [-0.5, -0.16], [0.5, -0.16], [1.06, 0.08], [0.4, 0.3], [-0.5, 0.3]]);
  const heap: readonly [Find, number, number, number, number][] = [
    [boot, -0.66, -0.12, 0.28, -0.5], [seaweed, 0.62, -0.14, 0.3, 0.4], [bottle, 0.34, 0.0, 0.3, 0.5], [starfish, -0.34, 0.02, 0.26, 0.3],
    [whelk, 0.76, 0.1, 0.24, -0.3], [scallop, -0.82, 0.12, 0.22, 0.2], [crab, 0.04, 0.12, 0.24, 0], [float, -0.5, 0.18, 0.17, 0],
  ];
  for (const [find, x, y, size, turn] of heap.slice(0, 4)) place(ctx, x, y, size, () => find(ctx, paint, forkRand(rand)), turn);
  // Sitting dog, bone in its mouth
  curve(ctx, coat, 0.11, [[-0.26, -0.12], [-0.5, -0.2], [-0.54, -0.44]]);
  for (const [dx, dy] of [[-0.68, -0.52], [-0.64, -0.36]]) curve(ctx, shade, 0.025, [[dx, dy], [dx - 0.05, dy - 0.05], [dx - 0.04, dy - 0.12]]);
  shape(ctx, coat, [[-0.32, 0], [-0.34, -0.28], [-0.12, -0.56], [0.1, -0.68], [0.24, -0.48], [0.18, -0.12], [0.08, 0.02]]);
  disc(ctx, coat, -0.16, -0.13, 0.19, 0.16);
  line(ctx, coat, 0.11, [[0.12, -0.42], [0.15, -0.02]]);
  shape(ctx, patch, [[0.12, -0.56], [0.23, -0.46], [0.19, -0.22], [0.09, -0.3]]);
  line(ctx, patch, 0.08, [[0.15, -0.03], [0.23, -0.02]]);
  line(ctx, coral, 0.075, [[-0.02, -0.63], [0.2, -0.54]]);
  disc(ctx, gold, 0.18, -0.5, 0.035);
  disc(ctx, coat, 0.12, -0.8, 0.19, 0.17);
  shape(ctx, patch, [[0.16, -0.82], [0.32, -0.8], [0.42, -0.72], [0.34, -0.64], [0.18, -0.66]]);
  shape(ctx, lerpColor(coat, ink, 0.4), [[-0.04, -0.92], [0.06, -0.86], [0.03, -0.62], [-0.08, -0.6], [-0.12, -0.76]]);
  disc(ctx, ink, 0.42, -0.745, 0.042, 0.035);
  disc(ctx, contrastingColor(coat, [ink, pale], 1.8), 0.2, -0.84, 0.026);
  line(ctx, pale, 0.055, [[0.24, -0.63], [0.48, -0.6]]);
  for (const [x, y] of [[0.22, -0.66], [0.21, -0.6], [0.5, -0.64], [0.51, -0.57]]) disc(ctx, pale, x, y, 0.042);
  for (const [find, x, y, size, turn] of heap.slice(4)) place(ctx, x, y, size, () => find(ctx, paint, forkRand(rand)), turn);
}

const LOOK_DOWN: Pose = { hip: [0, -0.46], neck: [0.06, -0.76], arms: [[[-0.1, -0.62], [-0.16, -0.5]], [[0.12, -0.58], [0.06, -0.46]]], legs: [[[-0.02, -0.23], [-0.1, 0]], [[0.08, -0.24], [0.12, 0]]], nod: 0.35 };
const GATHER: Pose = { hip: [-0.1, -0.48], neck: [0.18, -0.55], arms: [[[0.02, -0.4], [-0.02, -0.3]], [[0.26, -0.32], [0.3, -0.06]]], legs: [[[-0.12, -0.25], [-0.16, 0]], [[-0.03, -0.25], [0.02, 0]]], nod: 0.5 };
const PADDLE: Pose = { hip: [0, -0.46], neck: [0, -0.78], arms: [[[-0.18, -0.7], [-0.28, -0.62]], [[0.18, -0.68], [0.3, -0.7]]], legs: [[[0.02, -0.24], [-0.06, 0]], [[0.12, -0.32], [0.16, -0.1]]] };
const SHOW: Pose = { hip: [0, -0.46], neck: [0, -0.78], arms: [[[-0.12, -0.62], [-0.06, -0.48]], [[0.18, -0.8], [0.24, -0.98]]], legs: [[[-0.05, -0.23], [-0.08, 0]], [[0.05, -0.23], [0.07, 0]]], nod: -0.1 };

/** Someone with bare feet and rolled-up trousers, 1 tall, with what they carry. */
function beachWalker(ctx: Ctx, paint: Paint, look: Look, kind: number, rand: Rand) {
  const pose = [LOOK_DOWN, GATHER, PADDLE, SHOW][Math.min(3, Math.floor(kind * 4))];
  const bare = { ...look, shoe: look.skin };
  figure(ctx, bare, pose);
  if (look.style <= 0.5 || look.style >= 0.9) for (const [knee, foot] of pose.legs) {
    line(ctx, look.skin, 0.058, [between(knee, foot, 0.45), [foot[0], foot[1] - 0.03]]);
    line(ctx, lerpColor(look.low, paint.pale, 0.25), 0.092, [between(knee, foot, 0.36), between(knee, foot, 0.42)], 'butt');
  }
  const [neckX, neckY] = pose.neck;
  if (kind * 4 % 1 < 0.6) place(ctx, neckX + 0.012, neckY - 0.045, 1, () => {
    // Straw hat
    disc(ctx, paint.gold, 0.0, -0.15, 0.17, 0.045);
    disc(ctx, paint.gold, -0.005, -0.18, 0.09, 0.07);
    line(ctx, paint.coral, 0.024, [[-0.085, -0.163], [0.08, -0.163]], 'butt');
  }, pose.nod ?? 0);
  const [, hand] = pose.arms[1];
  if (pose === GATHER) place(ctx, -0.04, -0.2, 0.14, () => bucket(ctx, paint, rand));
  else if (pose === SHOW) place(ctx, hand[0], hand[1] - 0.09, 0.12, () => starfish(ctx, paint, rand));
  else if (pose === LOOK_DOWN) place(ctx, -0.16, -0.42, 0.1, () => boot(ctx, paint, rand));
}

function stones(ctx: Ctx, paint: Paint, rand: Rand) {
  const { ink, pale, sea, weed, shell, shade } = paint;
  const [first, turn] = rolls(rand, 2);
  const grey = lerpColor(lerpColor(ink, pale, 0.42), sea, 0.22);
  const list = ([[0, -0.1, 0.52], [-0.56, 0.14, 0.32], [0.54, 0.16, 0.36], [0.05, 0.34, 0.22]] as const).slice(0, first < 0.4 ? 3 : 4);
  for (const [i, [x0, y, r]] of list.entries()) {
    const x = turn < 0.5 ? x0 : -x0;
    const tone = lerpColor(grey, i % 2 ? pale : ink, 0.12);
    disc(ctx, shade, x + r * 0.2, y + r * 0.3, r * 1.12, r * 0.72);
    shape(ctx, tone, [[x - r, y + r * 0.2], [x - r * 0.72, y - r * 0.48], [x, y - r * 0.8], [x + r * 0.76, y - r * 0.44], [x + r, y + r * 0.24], [x + r * 0.4, y + r * 0.58], [x - r * 0.5, y + r * 0.56]]);
    shape(ctx, lerpColor(tone, pale, 0.34), [[x - r * 0.72, y - r * 0.24], [x - r * 0.5, y - r * 0.5], [x, y - r * 0.68], [x + r * 0.42, y - r * 0.5], [x - r * 0.1, y - r * 0.28]]);
    for (const [bx, by] of [[0.3, 0.1], [0.5, 0.25], [0.12, 0.3], [-0.4, 0.28]]) disc(ctx, shell, x + bx * r, y + by * r, r * 0.09, r * 0.07);
    if (i < 2) for (const dx of [-0.5, -0.3, -0.08]) curve(ctx, weed, r * 0.13, [[x + dx * r, y - r * 0.55], [x + (dx - 0.1) * r, y - r * 0.1], [x + dx * r, y + r * 0.36]]);
  }
}

interface Pool {
  x: number;
  y: number;
  r: number;
  outline: Dot[];
}

/** Everything that makes the ripples bend. */
interface Hump {
  x: number;
  y: number;
  r: number;
}

// scheme-mode: semantic — sand, pools and finds are mixed from the palette
export const sandflatTideRipples: PatternGenerator = {
  name: 'sandflat-tide-ripples',
  displayName: 'Sandflat Tide Ripples',
  description:
    'The sea floor at low tide: sand ripples bend round stones and fork, shining pools mirror the sky, and between worm casts, shells, starfish and bird tracks lie a stranded boat, wading people and a proud dog.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;
    const rippleSize = getParam(options, paramDefs, 'rippleSize');
    const pools = getParam(options, paramDefs, 'pools');
    const finds = getParam(options, paramDefs, 'finds');
    const granularity = getParam(options, paramDefs, 'granularity');
    const plan = forkRand(rand);
    const layoutRand = forkRand(rand);
    const forkAt = forkPlaces(rand);
    const cloudAt = forkPlaces(rand);
    const swellNoise = createNoise2D(forkRand(rand));

    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue } = tones;
    const one = pool[0];
    const tint = (share: number) => lerpColor(bg, one, share);
    const unit = Math.min(width, height) / granularity;

    const sand = rich ? lerpColor(relight(hue(38), night ? 46 : 78, night ? 34 : 52), bg, 0.12) : tint(night ? 0.32 : 0.2);
    const paint: Paint = {
      ...tones,
      sand,
      wet: rich ? lerpColor(sand, ink, 0.24) : tint(night ? 0.18 : 0.42),
      wood: rich ? relight(hue(28), night ? 38 : 40) : lerpColor(one, ink, night ? 0.4 : 0.15),
      shell: rich ? lerpColor(hue(20), pale, 0.68) : night ? pale : lerpColor(bg, pale, 0.4),
      coral: rich ? hue(8) : one,
      gold: rich ? hue(46) : night ? pale : tint(0.4),
      sea: rich ? hue(210) : tint(night ? 0.75 : 0.72),
      weed: rich ? lerpColor(hue(120), ink, 0.25) : lerpColor(one, ink, night ? 0.45 : 0.3),
      shade: withAlpha(rich ? lerpColor(ink, hue(20), 0.2) : night ? bg : one, night ? 0.45 : 0.34),
    };
    const { shade, wet } = paint;

    // Stones and pools beyond the edge still bend the ripples inside it
    const margin = unit * 0.8;
    const short = Math.min(width, height);
    const items = tossLayout(layoutRand, {
      width: width + margin * 2,
      height: height + margin * 2,
      granularity: (granularity * (short + margin * 2)) / short,
      gap: 0.02,
      tiers: [
        { radius: 0.21, jitter: 0.18, fill: 0.95 },
        { radius: 0.085, jitter: 0.12, fill: 0.62 },
        { radius: 0.036, jitter: 0.2, fill: 0.85 },
      ],
    }).map((item) => ({ ...item, x: item.x - margin, y: item.y - margin }));
    const toMiddle = ({ x, y }: { x: number; y: number }) => Math.hypot(x - width / 2, y - height / 2);
    const large = items.filter(({ tier }) => tier === 0).sort((a, b) => toMiddle(a) - toMiddle(b));
    const first = plan() < 0.5;

    type Role = 'pool' | 'boat' | 'dog' | 'stones' | 'open';
    const roles = new Map<TossItem, Role>();
    for (const [i, item] of large.entries()) {
      const [kind] = rolls(item.rand, 1);
      const free: Role = kind < pools * 0.72 ? 'pool' : kind < 0.8 ? 'stones' : kind < 0.88 ? 'boat' : kind < 0.93 ? 'dog' : 'open';
      roles.set(item, i === 0 ? (first ? 'boat' : 'pool') : i === 1 ? (first ? 'pool' : 'boat') : i === 2 ? 'dog' : i === 3 ? 'pool' : free);
    }

    const humps: Hump[] = [];
    const wetPools: Pool[] = [];
    for (const [item, role] of roles) {
      if (role === 'open') continue;
      humps.push({ x: item.x, y: item.y, r: item.r * (role === 'pool' ? 0.8 : role === 'dog' ? 0.6 : 0.72) });
      const outline: Dot[] = blobPoints(item.rand, { x: item.x, y: item.y, rx: item.r * 1.12, ry: item.r * 0.66, points: 11, irregularity: 0.3 }).map(({ x, y }) => [x, y]);
      if (role === 'pool') wetPools.push({ x: item.x, y: item.y, r: item.r, outline });
    }

    // ── Ripples. The phase of the wave field is worked out on a coarse grid that is fixed to the
    // middle of the picture; as a pair of cosine and sine it can be blended even across a fork.
    const wave = rippleSize * Math.max(0.05 * unit, 8);
    const grid = clamp(Math.floor(wave / 7), 2, 4);
    const [cx, cy] = [width / 2, height / 2];
    const [col0, row0] = [Math.floor(-cx / grid) - 1, Math.floor(-cy / grid) - 1];
    const cols = Math.ceil(width / grid) + 4;
    const rows = Math.ceil(height / grid) + 4;
    const cos = new Float32Array(cols * rows);
    const sin = new Float32Array(cols * rows);
    const breath = new Float32Array(cols * rows);
    const lean = (plan() - 0.5) * 0.7;
    const [leanCos, leanSin] = [Math.cos(lean), Math.sin(lean)];
    const cell = wave * 6.5;
    interface Fork {
      ax: number;
      ay: number;
      bx: number;
      by: number;
      sign: number;
    }
    const forks = new Map<number, Fork | null>();
    const forkOf = (c: number, l: number): Fork | null => {
      const key = c * 65536 + l;
      const known = forks.get(key);
      if (known !== undefined) return known;
      const [there, dx, dy, long, turn, sign] = rolls(forkAt(c, l), 6);
      const half = wave * (0.7 + long * 0.9);
      const angle = (turn - 0.5) * 0.5;
      const [mx, my] = [(c + 0.3 + dx * 0.4) * cell, (l + 0.3 + dy * 0.4) * cell];
      const made = there < 0.86 ? { ax: mx - Math.cos(angle) * half, ay: my - Math.sin(angle) * half, bx: mx + Math.cos(angle) * half, by: my + Math.sin(angle) * half, sign: sign < 0.5 ? 1 : -1 } : null;
      forks.set(key, made);
      return made;
    };
    const near = new Map<number, Hump[]>();
    const block = unit * 0.5;
    for (const hump of humps) {
      const reach = hump.r * 3.4;
      for (let l = Math.floor((hump.y - cy - reach) / block); l <= Math.floor((hump.y - cy + reach) / block); l++) {
        for (let c = Math.floor((hump.x - cx - reach) / block); c <= Math.floor((hump.x - cx + reach) / block); c++) {
          const key = c * 65536 + l;
          near.set(key, [...(near.get(key) ?? []), hump]);
        }
      }
    }
    for (let j = 0; j < rows; j++) {
      const y = (row0 + j) * grid;
      for (let i = 0; i < cols; i++) {
        const x = (col0 + i) * grid;
        let depth = y;
        for (const hump of near.get(Math.floor(x / block) * 65536 + Math.floor(y / block)) ?? []) {
          const [dx, dy] = [x - (hump.x - cx), (y - (hump.y - cy)) * 1.5];
          const q = (dx * dx + dy * dy) / (hump.r * hump.r);
          const fade = 1 - q / 11.5;
          // Lines part before the obstacle and close behind it
          if (fade > 0) depth -= (dy / 1.5) * (0.92 / (1 + q)) * Math.min(1, fade * 2);
        }
        const [u, v] = [x / unit, y / unit];
        let phase = ((depth * leanCos + x * leanSin) / wave) * TAU + swellNoise(u * 1.5, v * 1.9) * 5.2 * (0.05 * unit) / wave * 2.2 + swellNoise(u * 4.2 + 60, v * 4.2) * 0.9;
        const [c, l] = [Math.floor(x / cell), Math.floor(y / cell)];
        for (let dl = -1; dl <= 1; dl++) {
          for (let dc = -1; dc <= 1; dc++) {
            const fork = forkOf(c + dc, l + dl);
            if (!fork) continue;
            const [ax, ay, bx, by] = [fork.ax - x, fork.ay - y, fork.bx - x, fork.by - y];
            const far = (ax + bx) * (ax + bx) * 0.25 + (ay + by) * (ay + by) * 0.25;
            const fade = 1 - far / (cell * cell);
            if (fade <= 0) continue;
            phase += fork.sign * Math.atan2(ax * by - ay * bx, ax * bx + ay * by) * fade * fade;
          }
        }
        const at = j * cols + i;
        cos[at] = Math.cos(phase);
        sin[at] = Math.sin(phase);
        breath[at] = swellNoise(u * 3.1 - 20, v * 6 + 9);
      }
    }
    const lit = rich ? lerpColor(sand, pale, night ? 0.36 : 0.62) : night ? tint(0.62) : lerpColor(bg, pale, 0.5);
    const slope = rich ? lerpColor(sand, hue(24), night ? 0.12 : 0.14) : tint(night ? 0.22 : 0.3);
    const dark = rich ? lerpColor(sand, ink, night ? 0.62 : 0.46) : night ? bg : tint(0.66);
    const [sandRgb, litRgb, slopeRgb, darkRgb] = [sand, lit, slope, dark].map((color) => hexToRgb(color));
    const image = ctx.createImageData(width, height);
    const { data } = image;
    const soft = (TAU / wave) * 0.62;
    for (let py = 0; py < height; py++) {
      const gy = (py + 0.5 - cy) / grid - row0;
      const j = Math.floor(gy);
      const fy = gy - j;
      for (let px = 0; px < width; px++) {
        const gx = (px + 0.5 - cx) / grid - col0;
        const i = Math.floor(gx);
        const fx = gx - i;
        const at = j * cols + i;
        const [w00, w10, w01, w11] = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];
        const cRaw = cos[at] * w00 + cos[at + 1] * w10 + cos[at + cols] * w01 + cos[at + cols + 1] * w11;
        const sRaw = sin[at] * w00 + sin[at + 1] * w10 + sin[at + cols] * w01 + sin[at + cols + 1] * w11;
        // A blended pair is too short between grid points, which would break thin lines into dashes
        const pull = 1 / Math.max(0.2, Math.sqrt(cRaw * cRaw + sRaw * sRaw));
        const [c, s] = [cRaw * pull, sRaw * pull];
        const b = breath[at] * w00 + breath[at + 1] * w10 + breath[at + cols] * w01 + breath[at + cols + 1] * w11;
        // Height of the shadow side, of the lit crest and of the slope between them
        const steep = clamp((s - 0.72 - b * 0.34) / soft + 0.5, 0, 1);
        const crest = clamp((c * 0.94 - s * 0.34 - 0.62 - b * 0.22) / soft + 0.5, 0, 1);
        const rise = clamp((-c * 0.8 + s * 0.6 - 0.1) / soft + 0.5, 0, 1) * 0.85;
        const to = (py * width + px) * 4;
        for (let k = 0; k < 3; k++) {
          let value = sandRgb[k] + (slopeRgb[k] - sandRgb[k]) * rise;
          value += (litRgb[k] - value) * crest;
          value += (darkRgb[k] - value) * steep;
          data[to + k] = value;
        }
        data[to + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);

    // ── Pools: one sky that all of them mirror together
    const skyHigh = rich ? relight(hue(212), night ? 26 : 62, 55) : night ? lerpColor(bg, one, 0.12) : one;
    const skyLow = rich ? (night ? relight(hue(8), 52, 45) : relight(hue(205), 80, 55)) : night ? tint(0.24) : tint(0.8);
    const cloud = rich ? lerpColor(skyLow, pale, night ? 0.5 : 0.85) : night ? tint(0.6) : lerpColor(bg, pale, 0.3);
    for (const { outline } of wetPools) {
      const trace = (grow: number, dx = 0, dy = 0) => {
        ctx.beginPath();
        const [mx, my] = [outline.reduce((sum, [x]) => sum + x, 0) / outline.length, outline.reduce((sum, [, y]) => sum + y, 0) / outline.length];
        traceClosedPath(ctx, outline.map(([x, y]) => ({ x: mx + (x - mx) * grow + dx, y: my + (y - my) * grow + dy })));
      };
      ctx.fillStyle = withAlpha(wet, 0.55);
      trace(1.16);
      ctx.fill();
      ctx.fillStyle = withAlpha(wet, 0.8);
      trace(1.06);
      ctx.fill();
      // The ripples still show where the water is shallow
      ctx.fillStyle = withAlpha(skyLow, 0.8);
      trace(1);
      ctx.fill();
      ctx.save();
      trace(0.9);
      const ys = outline.map(([, y]) => y);
      const [top, bottom] = [Math.min(...ys), Math.max(...ys)];
      const deep = ctx.createLinearGradient(0, top, 0, bottom);
      deep.addColorStop(0, skyLow);
      deep.addColorStop(1, skyHigh);
      ctx.fillStyle = deep;
      ctx.fill();
      ctx.clip();
      const xs = outline.map(([x]) => x);
      const [left, right] = [Math.min(...xs), Math.max(...xs)];
      const [stepX, stepY] = [unit * 0.27, unit * 0.13];
      for (let l = Math.floor((top - cy) / stepY) - 1; l <= Math.ceil((bottom - cy) / stepY); l++) {
        for (let c = Math.floor((left - cx) / stepX) - 1; c <= Math.ceil((right - cx) / stepX); c++) {
          const [there, dx, dy, size] = rolls(cloudAt(c, l), 4);
          const [x, y, s] = [cx + (c + dx) * stepX, cy + (l + dy) * stepY, unit * (0.03 + size * 0.035)];
          if (there > 0.72) {
            if (there > 0.95) disc(ctx, rich ? lerpColor(hue(46), pale, 0.4) : cloud, x, y, s * 1.2);
            continue;
          }
          ctx.fillStyle = cloud;
          ctx.beginPath();
          for (const [bx, by, r] of [[-1.6, 0, 0.5], [-0.7, 0.2, 0.85], [0.35, 0.1, 0.7], [1.3, 0, 0.45]]) {
            ctx.moveTo(x + (bx + r * 1.5) * s, y + by * s);
            ctx.ellipse(x + bx * s, y + by * s, r * s * 1.5, r * s * 0.62, 0, 0, TAU);
          }
          ctx.fill();
        }
      }
      ctx.restore();
      ctx.strokeStyle = withAlpha(pale, night ? 0.6 : 0.85);
      ctx.lineWidth = Math.max(1, unit * 0.005);
      trace(0.985);
      ctx.setLineDash([unit * 0.16, unit * 0.05, unit * 0.05, unit * 0.09]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    const inWater = (x: number, y: number) => wetPools.some((one1) => ((x - one1.x) / (one1.r * 1.1)) ** 2 + ((y - one1.y) / (one1.r * 0.64)) ** 2 < 1);

    // ── Tracks that somebody left on the way
    const mark = withAlpha(rich ? lerpColor(sand, ink, 0.66) : night ? bg : one, 0.75);
    const middles = items.filter(({ tier }) => tier === 1);
    const smallest = unit * 0.036;
    if (smallest > 6) {
      for (const item of middles) {
        const own = forkRand(item.rand);
        const [there, turn, bend, kind] = rolls(own, 4);
        if (there > 0.5) continue;
        let angle = turn * TAU;
        let [x, y] = [item.x, item.y + item.r * 0.5];
        const stride = unit * 0.026;
        for (let i = 0; i < 24; i++) {
          x += Math.cos(angle) * stride;
          y += Math.sin(angle) * stride * 0.8;
          angle += (bend - 0.5) * 0.17;
          if (inWater(x, y) || x < -stride || x > width + stride || y < -stride || y > height + stride) continue;
          const side = i % 2 ? 1 : -1;
          place(ctx, x - Math.sin(angle) * side * stride * 0.28, y + Math.cos(angle) * side * stride * 0.28, stride * 0.42, () => {
            if (kind < 0.7) for (const toe of [-0.5, 0, 0.5]) line(ctx, mark, 0.2, [[-0.5, 0], [Math.cos(toe) * 0.75, Math.sin(toe) * 0.9]]);
            else {
              disc(ctx, mark, -0.25, 0, 0.42, 0.36);
              for (const toe of [-0.7, -0.24, 0.24, 0.7]) disc(ctx, mark, 0.42 - Math.abs(toe) * 0.25, toe * 0.75, 0.17, 0.13);
            }
          }, angle);
        }
      }
    }

    // ── Everything that lies and stands about
    const shadowed = (x: number, y: number, size: number, tall: number) => {
      // Long low light from the left
      ctx.fillStyle = shade;
      ctx.beginPath();
      ctx.moveTo(x - size * 0.1, y);
      ctx.quadraticCurveTo(x + size * tall * 0.45, y - size * 0.02, x + size * tall, y + size * tall * 0.2);
      ctx.quadraticCurveTo(x + size * tall * 0.5, y + size * 0.22, x - size * 0.06, y + size * 0.08);
      ctx.fill();
    };
    interface Prop {
      y: number;
      draw: () => void;
    }
    const props: Prop[] = [];
    for (const item of items) {
      const { x, y, r, tier, rotation } = item;
      if (x < -r * 1.6 || x > width + r * 1.6 || y < -r * 1.6 || y > height + r * 1.6) continue;
      const own = forkRand(item.rand);
      const [kind, side, there, extra, choice] = rolls(own, 5);
      const mirror = side < 0.5 ? 1 : -1;
      if (tier === 0) {
        const role = roles.get(item);
        if (role === 'boat') props.push({ y: y + r * 0.3, draw: () => {
          shape(ctx, shade, [[x - r * 0.9, y + r * 0.4], [x, y + r * 0.2], [x + r * 1.05, y + r * 0.42], [x + r * 1.1, y + r * 0.64], [x, y + r * 0.74], [x - r * 0.8, y + r * 0.6]]);
          place(ctx, x, y + r * 0.38, r * 0.92, () => strandedBoat(ctx, paint, kind), 0, mirror);
        } });
        else if (role === 'dog') props.push({ y: y + r * 0.3, draw: () => place(ctx, x, y + r * 0.34, r * 0.8, () => proudDog(ctx, paint, own), 0, mirror) });
        else if (role === 'stones') props.push({ y, draw: () => place(ctx, x, y, r * 0.7, () => stones(ctx, paint, own)) });
        else if (role === 'pool' && r > 26) {
          // Somebody stands in the water, or a bird does
          const tall = kind < 0.5 ? unit * 0.2 : unit * 0.11;
          const [px, py] = [x + (extra - 0.5) * r * 0.7, y + r * 0.16];
          const look = dress(tones, skyLow, own);
          if (there < finds) props.push({ y: py, draw: () => {
            ctx.strokeStyle = withAlpha(pale, 0.8);
            ctx.lineWidth = Math.max(1, unit * 0.004);
            ctx.beginPath();
            for (const wide of [0.24, 0.4, 0.58]) {
              ctx.moveTo(px + tall * wide, py);
              ctx.ellipse(px, py, tall * wide, tall * wide * 0.3, 0, 0, TAU);
            }
            ctx.stroke();
            const drawIt = () => {
              if (kind < 0.5) beachWalker(ctx, paint, look, 0.5 + kind * 0.49, own);
              else wader(ctx, ink, pale, paint.coral, ink, extra);
            };
            // Mirror image, cut off by the pool's near edge
            ctx.save();
            ctx.globalAlpha = 0.28;
            ctx.beginPath();
            ctx.rect(px - tall, py, tall * 2, r * 0.34);
            ctx.clip();
            ctx.translate(px, py);
            ctx.scale(tall * mirror, -tall * 0.8);
            drawIt();
            ctx.restore();
            place(ctx, px, py, tall, drawIt, 0, mirror);
          } });
        }
      } else if (tier === 1) {
        if (inWater(x, y)) continue;
        if (kind < 0.36) {
          const look = dress(tones, sand, own);
          const tall = unit * (0.19 + extra * 0.03);
          props.push({ y: y + r * 0.8, draw: () => {
            shadowed(x, y + r * 0.8, tall, 0.95);
            place(ctx, x, y + r * 0.8, tall, () => beachWalker(ctx, paint, look, there, own), 0, mirror);
          } });
        } else if (kind < 0.62) {
          const coat = extra < 0.5 ? contrastingColor(sand, [ink, pale], 1.8) : contrastingColor(sand, [paint.wood, ink], 1.6);
          const flock = [[0, 0, 1], [-0.95, -0.35, 0.8], [0.9, 0.3, 0.86]].slice(0, 1 + Math.floor(there * 3));
          for (const [i, [dx, dy, big]] of flock.entries()) props.push({ y: y + (0.5 + dy) * r, draw: () => {
            const [px, py, tall] = [x + dx * r, y + (0.5 + dy) * r, r * 1.05 * big];
            shadowed(px, py, tall, 0.7);
            place(ctx, px, py, tall, () => wader(ctx, coat, contrastingColor(coat, [pale, sand], 1.4), paint.coral, ink, (extra * 7 + i * 0.37) % 1), 0, i % 2 ? -mirror : mirror);
          } });
        } else if (there < 0.35 + finds * 0.6) {
          const find = pick(FINDS, choice);
          const size = r * 0.72;
          props.push({ y: y - r, draw: () => {
            disc(ctx, shade, x + size * 0.16, y + size * 0.2, size * 0.92, size * 0.7, 0);
            place(ctx, x, y, size, () => find(ctx, paint, own), find === bucket || find === boot || find === crab ? 0 : rotation, 1);
          } });
        }
      } else {
        if (inWater(x, y) || r < 3.2) continue;
        if (there > 0.25 + finds * 0.72) continue;
        const find = kind < 0.42 ? wormCast : pick(FINDS, choice);
        props.push({ y: y - r * 4, draw: () => {
          if (find !== wormCast) disc(ctx, shade, x + r * 0.16, y + r * 0.2, r * 0.8, r * 0.6);
          place(ctx, x, y, r * (find === wormCast ? 1.05 : 0.86), () => find(ctx, paint, own), find === wormCast || find === bucket || find === boot ? 0 : rotation);
        } });
      }
    }
    props.sort((a, b) => a.y - b.y);
    for (const { draw } of props) draw();
  },
};
