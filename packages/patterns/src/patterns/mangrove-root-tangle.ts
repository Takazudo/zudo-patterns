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
  forkPlaces,
  forkRand,
  hasWarmth,
  nearestHue,
  traceClosedPath,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'rootSize', label: 'Root Size', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tangle', label: 'Tangle', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'wildlife', label: 'Wildlife', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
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

/** Trees stand in three rows, from the back to the front of a creek. */
const ROWS = [
  { size: 0.5, water: 0.045, pitch: 0.42, fade: 0.62 },
  { size: 0.74, water: 0.125, pitch: 0.66, fade: 0.3 },
  { size: 1.06, water: 0.265, pitch: 0.96, fade: 0 },
] as const;
/** Height of one creek; the crowns of the next one hide its end. */
const CREEK = 1.02;
const TOP = -0.5;

interface Root {
  points: readonly Dot[];
  /** Width at the start and at the end. */
  wide: readonly [number, number];
  tone: number;
  /** The root it branches off, and where. */
  from?: { root: Root; at: number };
}

interface Bark {
  body: string;
  lit: string;
  dark: string;
}

const ROW: Pose = { hip: [0, -0.12], neck: [0.12, -0.42], arms: [[[0.26, -0.34], [0.4, -0.3]], [[0.22, -0.24], [0.34, -0.2]]], legs: [[[0.2, -0.18], [0.3, 0]], [[0.24, -0.16], [0.34, 0]]] };
const LOOK: Pose = { hip: [0, -0.12], neck: [-0.02, -0.42], arms: [[[0.12, -0.36], [0.2, -0.52]], [[0.13, -0.32], [0.2, -0.5]]], legs: [[[0.2, -0.18], [0.24, 0]], [[0.22, -0.16], [0.28, 0]]], nod: -0.2 };

/** Band along a line, with a width that changes evenly from start to end. `shift` moves it towards one side by its own width. */
function ribbon(ctx: Ctx, color: string, points: readonly Dot[], from: number, to: number, shift = 0) {
  const last = points.length - 1;
  const [over, under]: [Dot[], Dot[]] = [[], []];
  for (let i = 0; i <= last; i++) {
    const [[ax, ay], [bx, by]] = [points[Math.max(0, i - 1)], points[Math.min(last, i + 1)]];
    const long = Math.hypot(bx - ax, by - ay) || 1;
    const [nx, ny] = [(by - ay) / long, (ax - bx) / long];
    const w = mix(from, to, i / last);
    const [x, y] = points[i];
    over.push([x + nx * w * (0.5 + shift), y + ny * w * (0.5 + shift)]);
    under.push([x - nx * w * (0.5 - shift), y - ny * w * (0.5 - shift)]);
  }
  poly(ctx, color, [...over, ...under.reverse()]);
}

const bezier = ([a, b, c, d]: readonly [Dot, Dot, Dot, Dot], count: number): Dot[] =>
  Array.from({ length: count + 1 }, (_, i) => {
    const t = i / count;
    const u = 1 - t;
    const [p, q, r, s] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    return [a[0] * p + b[0] * q + c[0] * r + d[0] * s, a[1] * p + b[1] * q + c[1] * r + d[1] * s];
  });

/** Where two lines cross, as positions along both; every second point is close enough. */
function crossings(a: readonly Dot[], b: readonly Dot[]): Dot[] {
  const found: Dot[] = [];
  for (let i = 0; i < a.length - 2; i += 2) {
    const [ax, ay] = a[i];
    const [bx, by] = a[i + 2];
    for (let j = 0; j < b.length - 2; j += 2) {
      const [cx, cy] = b[j];
      const [dx, dy] = b[j + 2];
      if (Math.max(cx, dx) < Math.min(ax, bx) || Math.min(cx, dx) > Math.max(ax, bx) || Math.max(cy, dy) < Math.min(ay, by) || Math.min(cy, dy) > Math.max(ay, by)) continue;
      const det = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
      if (det === 0) continue;
      const t = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / det;
      const u = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / det;
      if (t >= 0 && t < 1 && u >= 0 && u < 1) found.push([i + t * 2, j + u * 2]);
    }
  }
  return found;
}

/** Fiddler crab with one big claw, about 1 wide, feet on y = 0. */
function crab(ctx: Ctx, shell: string, claw: string, dark: string, light: string) {
  for (const s of [-1, 1]) for (const [x, far] of [[0.16, 0.5], [0.22, 0.38], [0.12, 0.24]]) line(ctx, lerpColor(shell, dark, 0.3), 0.05, [[s * x, -0.2], [s * far, -0.26], [s * (far + 0.04), 0]]);
  disc(ctx, shell, 0, -0.25, 0.3, 0.17);
  disc(ctx, lerpColor(shell, light, 0.35), -0.04, -0.31, 0.2, 0.07);
  for (const x of [-0.09, 0.09]) {
    line(ctx, shell, 0.035, [[x, -0.36], [x * 1.2, -0.54]]);
    disc(ctx, light, x * 1.2, -0.56, 0.055);
    disc(ctx, dark, x * 1.2 + 0.012, -0.56, 0.028);
  }
  line(ctx, shell, 0.07, [[0.24, -0.28], [0.42, -0.36], [0.4, -0.46]]);
  shape(ctx, claw, [[0.3, -0.44], [0.42, -0.4], [0.58, -0.54], [0.54, -0.84], [0.42, -0.62], [0.32, -0.76], [0.22, -0.6]]);
  line(ctx, shell, 0.055, [[-0.24, -0.26], [-0.38, -0.32], [-0.36, -0.42]]);
}

/** Mudskipper on its front fins, about 1 long, belly on y = 0, facing right. */
function mudskipper(ctx: Ctx, coat: string, belly: string, spot: string, dark: string, light: string) {
  poly(ctx, spot, [[-0.18, -0.2], [-0.12, -0.46], [0.14, -0.38], [0.16, -0.24]]);
  shape(ctx, coat, [[-0.52, 0], [-0.3, -0.16], [0.1, -0.28], [0.38, -0.32], [0.5, -0.2], [0.44, -0.06], [0.1, -0.01], [-0.2, 0.02]]);
  poly(ctx, coat, [[-0.44, -0.05], [-0.66, -0.16], [-0.68, 0.06]]);
  shape(ctx, belly, [[0.02, -0.02], [0.3, -0.1], [0.46, -0.14], [0.42, -0.05], [0.2, 0.01]]);
  for (const [x, y] of [[-0.24, -0.11], [-0.04, -0.17], [0.14, -0.2]]) disc(ctx, spot, x, y, 0.04, 0.03);
  line(ctx, coat, 0.07, [[0.16, -0.08], [0.1, 0.05]]);
  for (const x of [0.28, 0.4]) {
    disc(ctx, coat, x, -0.33, 0.075);
    disc(ctx, light, x + 0.01, -0.35, 0.05);
    disc(ctx, dark, x + 0.02, -0.35, 0.026);
  }
}

/** Wading heron, 1 tall, facing right. */
function heron(ctx: Ctx, coat: string, wing: string, dark: string, beak: string) {
  for (const x of [-0.04, 0.05]) line(ctx, dark, 0.024, [[x, -0.38], [x + 0.015, -0.18], [x, 0]]);
  shape(ctx, coat, [[-0.34, -0.34], [-0.14, -0.56], [0.1, -0.58], [0.17, -0.44], [0, -0.34]]);
  shape(ctx, wing, [[-0.38, -0.31], [-0.14, -0.51], [0.06, -0.5], [0, -0.38]]);
  curve(ctx, coat, 0.075, [[0.09, -0.5], [0.2, -0.62], [0.08, -0.77], [0.15, -0.9]]);
  poly(ctx, beak, [[0.18, -0.95], [0.46, -0.87], [0.17, -0.865]]);
  disc(ctx, coat, 0.16, -0.91, 0.062, 0.05);
  curve(ctx, dark, 0.028, [[0.19, -0.95], [0.05, -0.945], [-0.07, -0.87]]);
  disc(ctx, dark, 0.18, -0.915, 0.011);
}

/** Kingfisher, about 1 tall, feet on y = 0, facing right. */
function kingfisher(ctx: Ctx, back: string, chest: string, dark: string, light: string) {
  poly(ctx, back, [[-0.18, -0.2], [-0.36, 0.2], [-0.12, 0.1]]);
  shape(ctx, chest, [[-0.14, -0.1], [-0.16, -0.5], [0.06, -0.78], [0.24, -0.5], [0.14, -0.06]]);
  shape(ctx, back, [[-0.12, -0.02], [-0.26, -0.36], [-0.12, -0.72], [0.04, -0.5], [0, -0.2]]);
  shape(ctx, back, [[-0.2, -0.76], [-0.02, -1.0], [0.2, -0.94], [0.26, -0.78], [0.06, -0.68]]);
  poly(ctx, dark, [[0.2, -0.88], [0.68, -0.74], [0.2, -0.75]]);
  disc(ctx, light, 0.0, -0.74, 0.07, 0.05);
  disc(ctx, dark, 0.13, -0.86, 0.035);
}

function fish(ctx: Ctx, color: string, stripe: string, dark: string) {
  poly(ctx, color, [[-0.34, 0], [-0.6, -0.2], [-0.54, 0], [-0.6, 0.2]]);
  shape(ctx, color, [[-0.4, 0], [-0.1, -0.24], [0.26, -0.17], [0.48, 0], [0.26, 0.17], [-0.1, 0.22]]);
  for (const x of [-0.16, 0.08]) line(ctx, stripe, 0.07, [[x, -0.16], [x - 0.02, 0.13]]);
  disc(ctx, dark, 0.32, -0.04, 0.035);
}

// scheme-mode: tonal
export const mangroveRootTangle: PatternGenerator = {
  name: 'mangrove-root-tangle',
  displayName: 'Mangrove Root Tangle',
  description:
    'Mangroves stand on arching roots that cross over and under each other, mirrored in dark rippled water. Crabs, mudskippers, herons and kingfishers use the roots as streets, and a small boat rows through.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;
    const rootSize = getParam(options, paramDefs, 'rootSize');
    const tangle = getParam(options, paramDefs, 'tangle');
    const wildlife = getParam(options, paramDefs, 'wildlife');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const treeAt = forkPlaces(rand);
    const leafAt = forkPlaces(rand);
    const waterAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);

    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue, brights } = tones;
    const unit = Math.min(width, height) / granularity;
    const [slide, turn] = rolls(whole, 2);
    const thin = (w: number) => Math.max(w, 0.8 / unit);

    const green = rich ? hue(130) : pool[0];
    const air = night
      ? rich ? lerpColor(relight(hue(180), 30), bg, 0.35) : lerpColor(bg, pool[0], 0.3)
      : rich ? lerpColor(lerpColor(pale, hue(60), 0.22), green, 0.12) : lerpColor(bg, pool[0], 0.12);
    const light = rich ? lerpColor(hue(52), pale, night ? 0.4 : 0.65) : pale;
    const deep = night ? lerpColor(rich ? relight(hue(205), 16) : bg, '#000000', 0.25) : lerpColor(rich ? relight(hue(200), 22) : ink, ink, 0.25);
    const water = night ? lerpColor(deep, air, 0.3) : lerpColor(deep, rich ? relight(hue(190), 40) : air, rich ? 0.45 : 0.2);
    const mud = rich ? lerpColor(relight(hue(28), 34), ink, 0.3) : lerpColor(deep, air, 0.3);
    const woods = rich
      ? [relight(hue(18), night ? 58 : 48), lerpColor(relight(hue(38), 60), pale, 0.2), lerpColor(relight(hue(330), night ? 58 : 44), hue(20), 0.3), lerpColor(relight(hue(28), 40), ink, 0.12)]
      : [0.62, 0.4, 0.75, 0.52].map((share) => lerpColor(night ? bg : pool[0], night ? pool[0] : bg, night ? share + 0.15 : share - 0.15));
    const barkOf = (tone: number, fade: number): Bark => {
      const body = lerpColor(pick(woods, tone), air, fade);
      return { body, lit: lerpColor(body, light, 0.42), dark: lerpColor(lerpColor(deep, air, fade), body, 0.12) };
    };
    const greens = rich ? [lerpColor(green, ink, 0.3), green, lerpColor(green, hue(75), 0.45)] : night ? [0.45, 0.62, 0.8].map((s) => lerpColor(bg, pool[0], s)) : [lerpColor(pool[0], ink, 0.2), pool[0], lerpColor(bg, pool[0], 0.7)];
    const crabTones = rich ? [hue(8), hue(35), hue(300)] : [lerpColor(pale, pool[0], night ? 0.3 : 0.15)];
    const spark = rich ? hue(190) : pale;
    const warm = rich ? hue(28) : lerpColor(pale, pool[0], 0.3);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const detailed = unit > 110;

    interface Tree {
      col: number;
      x: number;
      crown: number;
      tone: number;
      roots: Root[];
      own: Rand;
    }
    const treesOf = (storey: number, row: number): Tree[] => {
      const { size, water: level, pitch } = ROWS[row];
      // Trees outside the picture also decide how the roots inside it weave
      const beyond = 2.1 * size;
      const trees: Tree[] = [];
      for (let col = Math.floor((-halfW - beyond) / pitch) - 1; col <= Math.ceil((halfW + beyond) / pitch); col++) {
        const own = treeAt(col, storey * 3 + row);
        const [a, b, shade] = rolls(own, 3);
        const tone = (((((col * 3 + storey * 5 + row + Math.floor(turn * 20)) % 4) + 4) % 4) + shade * 0.4) / 4;
        const x = (col + 0.5 + (storey & 1 ? 0.5 : 0) + (slide - 0.5) * 0.5 + (a - 0.5) * 0.34) * pitch;
        const crown = level - (0.27 + b * 0.07) * size;
        const roots: Root[] = [];
        const most = 13;
        for (let k = 0; k < most; k++) {
          const [come, far, high, thick, split, bent] = rolls(own, 6);
          const share = (k + far) / most;
          const s = (k + (thick < 0.16 ? 1 : 0)) % 2 ? 1 : -1;
          if (k > 3 && come > tangle * 1.02) continue;
          const reach = (0.03 + share ** 1.25 * 0.6) * size;
          const start: Dot = [x - s * 0.012 * size, crown - (share * 0.24 + high * 0.09 - 0.07) * size];
          const splay = (0.02 + bent * 0.12) * size;
          const end: Dot = [x + s * (reach + splay), level + 0.012 * size + (high - 0.5) * 0.045 * size];
          const wide = (0.03 + thick ** 1.5 * 0.036 + (1 - share) * 0.012) * size * rootSize;
          const points = bezier([start, [x + s * reach * (0.45 + high * 0.3), start[1] - (0.01 + bent * 0.06) * size], [x + s * reach * 0.98, start[1] + (level - start[1]) * (0.1 + far * 0.35)], end], 22);
          const root: Root = { points, wide: [wide, wide * 0.6], tone };
          roots.push(root);
          if (split < tangle * 0.7 && k > 1) {
            const fork = 7 + Math.floor(far * 6);
            const from = points[fork];
            const hop = (0.12 + bent * 0.16) * size * (split < 0.26 ? -1 : 1);
            const arch = bezier([from, [from[0] + s * hop * 0.6, from[1] - 0.05 * size], [from[0] + s * hop, from[1] + (level - from[1]) * 0.25], [from[0] + s * hop * 1.2, level + 0.014 * size]], 18);
            roots.push({ points: arch, wide: [wide * 0.72, wide * 0.44], tone, from: { root, at: fork } });
          }
        }
        trees.push({ col, x, crown, tone, roots, own });
      }
      return trees;
    };
    /** Small roots need only every second point. */
    const sparse = (points: readonly Dot[]): readonly Dot[] => (unit > 160 ? points : points.filter((_, i) => i % 2 === 0 || i === points.length - 1));
    const limb = ({ points, wide: [from, to] }: Root, bark: Bark, start: number, end: number) => {
      const last = points.length - 1;
      const part = sparse(points.slice(Math.max(0, start), end + 1));
      const [w0, w1] = [mix(from, to, Math.max(0, start) / last), mix(from, to, Math.min(last, end) / last)];
      ribbon(ctx, bark.body, part, w0, w1);
      if (from * unit > 4) ribbon(ctx, bark.lit, part, w0 * 0.24, w1 * 0.24, points[last][0] < points[0][0] ? -0.95 : 0.95);
    };
    const drawRoot = (root: Root, bark: Bark, start = 0, end = root.points.length - 1) => {
      const { points, wide: [from, to] } = root;
      const last = points.length - 1;
      const edge = 0.004 + from * 0.08;
      ribbon(ctx, bark.dark, sparse(points.slice(start, end + 1)), mix(from, to, start / last) + edge * 2, mix(from, to, end / last) + edge * 2);
      limb(root, bark, start - 1, end + 1);
    };
    const trunk = (tree: Tree, size: number, bark: Bark, level: number) => {
      const [bend, fork] = rolls(tree.own, 2);
      const wide = 0.09 * size * (0.8 + rootSize * 0.2);
      const s = fork < 0.5 ? -1 : 1;
      const lean = (bend - 0.5) * size;
      const stem = bezier([[tree.x + lean * 0.24, TOP - 0.02], [tree.x + lean * 0.4, tree.crown - 0.26 * size], [tree.x - lean * 0.1, tree.crown - 0.1 * size], [tree.x + lean * 0.12, level + 0.01]], 22);
      const from = stem[8];
      const bough = bezier([from, [from[0] + s * 0.1 * size, from[1] - 0.05], [from[0] + s * 0.2 * size, from[1] - 0.1], [from[0] + s * 0.26 * size, TOP - 0.02]], 10);
      drawRoot({ points: bough, wide: [wide * 0.66, wide * 0.5], tone: 0 }, bark);
      drawRoot({ points: stem, wide: [wide, wide * 0.42], tone: 0 }, bark);
      /** Again without its dark edge, over the ends of the roots: they grow out of it. */
      return () => {
        ribbon(ctx, bark.body, stem, wide, wide * 0.42);
        ribbon(ctx, bark.lit, stem, wide * 0.2, wide * 0.08, 1.2);
        if (detailed && size > 0.7) for (const i of [4, 6, 8, 10, 12]) curve(ctx, bark.dark, 0.005, [[stem[i][0] - wide * 0.14, stem[i][1]], [stem[i][0], stem[i][1] + 0.006], [stem[i][0] + wide * 0.18, stem[i][1] + 0.002]]);
      };
    };
    /** Bent by small waves, more so further away from the root itself. */
    const mirrored = (points: readonly Dot[], level: number): Dot[] =>
      points.map(([x, y]) => {
        const down = Math.max(0, level - y) * 0.78;
        return [x + Math.sin(down * 48 + x * 3) * (0.002 + down * 0.026), level + down];
      });
    const fine = (points: readonly Dot[]): Dot[] => points.flatMap((point, i) => (i < points.length - 1 ? [point, between(point, points[i + 1], 0.5)] : [point]));

    const leaves = (x: number, y: number, long: number, spread: number, count: number, own: Rand) => {
      for (let i = 0; i < count; i++) {
        const [a, b] = rolls(own, 2);
        const angle = Math.PI / 2 + ((i + 0.5) / count - 0.5) * spread * 2 + (a - 0.5) * 0.4;
        const l = long * (0.75 + b * 0.4);
        const [cx, cy] = [x + Math.cos(angle) * l * 0.55, y + Math.sin(angle) * l * 0.55];
        ctx.moveTo(cx + Math.cos(angle) * l * 0.5, cy + Math.sin(angle) * l * 0.5);
        ctx.ellipse(cx, cy, l * 0.5, l * 0.2, angle, 0, TAU);
      }
    };

    const put = (x: number, y: number, size: number, mirror: number, angle: number, draw: () => void) => {
      if (Math.abs(x) > halfW + 0.4) return;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      ctx.scale(size * mirror, size);
      draw();
      ctx.restore();
    };

    for (let storey = Math.floor((-halfH - 0.1) / CREEK); storey <= Math.ceil((halfH + 0.1) / CREEK); storey++) {
      ctx.save();
      ctx.translate(0, storey * CREEK);
      const wall = ctx.createLinearGradient(0, TOP, 0, ROWS[0].water);
      wall.addColorStop(0, lerpColor(air, green, night ? 0.1 : 0.35));
      wall.addColorStop(1, lerpColor(air, light, night ? 0.25 : 0.4));
      ctx.fillStyle = wall;
      ctx.fillRect(-halfW, TOP, halfW * 2, 0.6);
      // Far trees as one pale screen
      ctx.fillStyle = lerpColor(air, green, night ? 0.22 : 0.3);
      for (let col = Math.floor((-halfW - 0.2) / 0.15); col <= Math.ceil((halfW + 0.2) / 0.15); col++) {
        const [a, b, c] = rolls(waterAt(col, storey * 50 + 7), 3);
        const x = (col + a) * 0.15;
        ctx.beginPath();
        ctx.moveTo(x - 0.012 - b * 0.012, TOP);
        ctx.lineTo(x + 0.012 + b * 0.012, TOP);
        ctx.quadraticCurveTo(x + 0.01, -0.12, x + 0.05 + c * 0.04, 0.045);
        ctx.lineTo(x + 0.035 + c * 0.04, 0.045);
        ctx.quadraticCurveTo(x, -0.1, x - 0.03 - b * 0.04, 0.045);
        ctx.lineTo(x - 0.045 - b * 0.04, 0.045);
        ctx.quadraticCurveTo(x - 0.01, -0.12, x - 0.012 - b * 0.012, TOP);
        ctx.fill();
      }
      const pond = ctx.createLinearGradient(0, 0.03, 0, 0.5);
      pond.addColorStop(0, lerpColor(water, air, 0.45));
      pond.addColorStop(0.35, water);
      pond.addColorStop(1, deep);
      ctx.fillStyle = pond;
      ctx.fillRect(-halfW, 0.035, halfW * 2, CREEK - 0.45);

      for (const [row, { size, water: level, fade }] of ROWS.entries()) {
        const all = treesOf(storey, row);
        const everyRoot = all.flatMap((tree) => tree.roots);
        const trees = all.filter(({ x }) => Math.abs(x) < halfW + 1.1 * size + 0.1);
        const inside = ({ points }: Root) => points.some(([x]) => Math.abs(x) < halfW + 0.08);
        const roots = everyRoot.filter(inside);
        // The mirror picture
        for (const tree of trees) {
          const bark = barkOf(tree.tone, fade);
          const tone = lerpColor(row === 2 ? deep : water, bark.body, row === 2 ? 0.34 : 0.42);
          ribbon(ctx, tone, mirrored(fine(fine([[tree.x, tree.crown], [tree.x, tree.crown - 0.16], [tree.x + 0.02, tree.crown - 0.34]])), level), 0.08 * size, 0.07 * size);
          for (const { points, wide } of tree.roots.filter(inside)) ribbon(ctx, tone, mirrored(row === 2 ? sparse(fine(points)) : sparse(points), level), wide[0], wide[1]);
        }
        // Ripples break it
        const step = 0.021 + row * 0.006;
        const lanes = [lerpColor(water, deep, row * 0.4), lerpColor(water, light, night ? 0.3 : 0.45)];
        for (const [part, color] of lanes.entries()) {
          ctx.fillStyle = color;
          ctx.beginPath();
          for (let lane = 0; lane < (row === 2 ? 9 : 4); lane++) {
            const pitch = 0.24 + lane * 0.02;
            for (let col = Math.floor((-halfW - 0.3) / pitch); col <= Math.ceil((halfW + 0.3) / pitch); col++) {
              const [a, b, c, d] = rolls(waterAt(col, storey * 60 + row * 20 + lane), 4);
              if (d < 0.62 !== (part === 0)) continue;
              const [x, y] = [(col + a) * pitch, level + 0.03 + (lane + c * 0.7) * step];
              const long = (0.03 + b * 0.08) * (part ? 0.7 : 1.1);
              ctx.moveTo(x + long, y);
              ctx.ellipse(x, y, long, 0.0022 + row * 0.0011, 0, 0, TAU);
            }
          }
          ctx.fill();
        }
        const joints = trees.map((tree) => trunk(tree, size, barkOf(tree.tone, fade), level));
        for (const root of roots) {
          drawRoot(root, barkOf(root.tone, fade));
          // A branch grows out of its root, without an edge between them
          if (root.from) limb(root.from.root, barkOf(root.tone, fade), root.from.at - 3, root.from.at + 3);
        }
        if (detailed && row > 0) {
          // Every second crossing changes sides, so that the roots weave
          for (const [i, a] of everyRoot.entries()) {
            if (!inside(a)) continue;
            const [ax0, ax1] = [Math.min(a.points[0][0], a.points[a.points.length - 1][0]) - 0.03, Math.max(a.points[0][0], a.points[a.points.length - 1][0]) + 0.03];
            const met: { at: number; under: Root }[] = [];
            for (let j = i + 1; j < everyRoot.length; j++) {
              const b = everyRoot[j];
              const [bx0, bx1] = [b.points[0][0], b.points[b.points.length - 1][0]];
              if (Math.max(bx0, bx1) < ax0 - 0.03 || Math.min(bx0, bx1) > ax1 + 0.03) continue;
              for (const [at, other] of crossings(a.points, b.points)) if (at > 3 && other > 2.5) met.push({ at, under: b });
            }
            met.sort((p, q) => p.at - q.at);
            for (const [k, { at }] of met.entries()) if (k % 2 === 0) drawRoot(a, barkOf(a.tone, fade), Math.max(0, Math.floor(at) - 2), Math.min(a.points.length - 1, Math.ceil(at) + 2));
          }
        }
        for (const joint of joints) joint();
        // Rings where the roots go into the water
        ctx.strokeStyle = withAlpha(light, 0.55 - fade * 0.4);
        ctx.lineWidth = thin(0.0035 * size);
        ctx.beginPath();
        for (const { points, wide } of roots) {
          const [x, y] = points[points.length - 1];
          ctx.moveTo(x + wide[1] * 1.3, y - 0.003);
          ctx.ellipse(x, y - 0.003, wide[1] * 1.3, wide[1] * 0.34, 0, 0, Math.PI);
        }
        ctx.stroke();
        // The roots are streets
        if (row > 0) {
          for (const tree of trees) {
            const own = forkRand(tree.own);
            const taken: Dot[] = [];
            for (let i = 0; i < 6; i++) {
              const [come, which, along, tint, mirror] = rolls(own, 5);
              if (come > wildlife * (row === 2 ? 0.95 : 0.6)) continue;
              const root = tree.roots[Math.min(tree.roots.length - 1, 2 + Math.floor(which * (tree.roots.length - 2)))];
              // Where the root is not too steep
              let at = 3 + Math.floor(along * 6);
              while (at > 3 && Math.abs(root.points[at + 1][1] - root.points[at][1]) > 0.6 * Math.abs(root.points[at + 1][0] - root.points[at][0])) at--;
              const [[x0, y0], [x1, y1]] = [root.points[at], root.points[at + 1]];
              const way = x1 > x0 ? 1 : -1;
              const angle = Math.atan2((y1 - y0) * way, (x1 - x0) * way);
              const lift = mix(root.wide[0], root.wide[1], at / root.points.length) * 0.42;
              const [x, y] = [x0 + Math.sin(angle) * lift, y0 - Math.cos(angle) * lift];
              if (y < TOP + 0.2 + size * 0.05 || taken.some(([tx, ty]) => Math.hypot(tx - x, ty - y) < 0.13 * size)) continue;
              taken.push([x, y]);
              const s = mirror < 0.5 ? -1 : 1;
              const kind = (((i + Math.floor(turn * 5) + tree.col) % 5) + 5) % 5;
              // Herons wade beside the roots
              if (kind === 1) put(tree.x + (which - 0.5) * 0.7 * size, level + 0.035 * size, 0.29 * size, s, 0, () => heron(ctx, pale, lerpColor(pale, rich ? hue(215) : pool[0], 0.4), ink, warm));
              else if (kind === 3) put(x, y, 0.1 * size, s, 0, () => kingfisher(ctx, spark, warm, ink, pale));
              else if (kind === 4) put(x, y, 0.14 * size, s, angle, () => mudskipper(ctx, rich ? lerpColor(hue(190), mud, 0.35) : lerpColor(mud, pale, 0.4), pale, warm, ink, pale));
              else put(x, y, 0.1 * size, s, angle, () => crab(ctx, pick(crabTones, tint), warm, ink, pale));
            }
          }
        }
        if (row === 2) {
          // Small fish under the surface
          for (let col = Math.floor((-halfW - 0.4) / 0.8); col <= Math.ceil((halfW + 0.4) / 0.8); col++) {
            const own = guestAt(col, storey * 9 + 1);
            const [a, b, come, tint] = rolls(own, 4);
            if (come > wildlife * 0.85) continue;
            const s = b < 0.5 ? -1 : 1;
            const color = lerpColor(rich ? pick(brights, tint) : pale, deep, 0.28);
            for (let i = 0; i < 5; i++) {
              const [c, d] = rolls(own, 2);
              put((col + a) * 0.8 + s * (i * 0.062 + c * 0.02), 0.4 + b * 0.05 + (d - 0.5) * 0.07, 0.055 + c * 0.02, s, 0, () => fish(ctx, color, lerpColor(color, deep, 0.5), deep));
            }
          }
          // Mud banks with shoots
          for (let col = Math.floor((-halfW - 0.4) / 0.62); col <= Math.ceil((halfW + 0.4) / 0.62); col++) {
            const own = guestAt(col, storey * 9 + 2);
            const [a, b, come] = rolls(own, 3);
            if (come > 0.72) continue;
            const [x, y, w] = [(col + 0.2 + a * 0.6) * 0.62, 0.35 + b * 0.09, 0.13 + come * 0.12];
            disc(ctx, lerpColor(deep, light, 0.12), x, y + 0.012, w * 1.06, 0.03);
            ctx.fillStyle = mud;
            ctx.beginPath();
            ctx.ellipse(x, y + 0.01, w, 0.032, 0, Math.PI, 0);
            ctx.ellipse(x, y + 0.01, w, 0.016, 0, 0, Math.PI);
            ctx.fill();
            line(ctx, lerpColor(mud, light, 0.28), 0.005, [[x - w * 0.6, y - 0.012], [x - w * 0.1, y - 0.018]]);
            for (let i = 0; i < 7; i++) {
              const [c, d, e] = rolls(own, 3);
              const sx = x + ((i + c) / 7 - 0.5) * w * 1.6;
              const sy = y - 0.018 + d * 0.026;
              const tall = 0.03 + e * 0.035;
              if (e > 0.66) {
                // A seedling: a long pod that stands in the mud and has its first leaves
                line(ctx, greens[2], 0.008, [[sx, sy], [sx, sy - tall]]);
                ctx.fillStyle = greens[1];
                ctx.beginPath();
                for (const [ex, turnBy] of [[-0.017, -0.6], [0.017, 0.6]]) ctx.ellipse(sx + ex, sy - tall - 0.01, 0.019, 0.0085, turnBy, 0, TAU);
                ctx.fill();
              } else poly(ctx, lerpColor(mud, light, 0.18 + d * 0.15), [[sx - 0.006, sy + 0.003], [sx, sy - tall * 0.8], [sx + 0.006, sy + 0.003]]);
            }
            const [live, where, tint, mirror] = rolls(own, 4);
            if (live < wildlife * 0.8) {
              const s = mirror < 0.5 ? -1 : 1;
              const at = x + (where - 0.5) * w;
              if (where < 0.55) put(at, y - 0.006, 0.13, s, 0, () => mudskipper(ctx, rich ? lerpColor(hue(190), mud, 0.35) : lerpColor(mud, pale, 0.4), pale, warm, ink, pale));
              else put(at, y - 0.004, 0.09, s, 0, () => crab(ctx, pick(crabTones, tint), warm, ink, pale));
            }
          }
        }
        // Rowing boat in front of the roots
        if (row === 2) {
          const BOAT = 2.3;
          for (let col = Math.floor((-halfW - 0.8) / BOAT); col <= Math.ceil((halfW + 0.8) / BOAT); col++) {
            const own = guestAt(col, storey * 9 + 4);
            const [a, come, mirror, tint] = rolls(own, 4);
            if (come > 0.45 + wildlife * 0.5) continue;
            const x = (col + 0.5 + (storey & 1 ? 0.5 : 0) + (a - 0.5) * 0.45) * BOAT;
            const looks = [dress(tones, air, forkRand(own)), dress(tones, air, forkRand(own))];
            const hull = rich ? pick([hue(8), hue(45), hue(210)], tint) : lerpColor(pool[0], pale, night ? 0.1 : 0.2);
            put(x, 0.4, 0.62, mirror < 0.5 ? -1 : 1, 0, () => {
              ctx.fillStyle = withAlpha(hull, 0.4);
              ctx.beginPath();
              ctx.ellipse(0, 0.012, 0.47, 0.07, 0, 0, Math.PI);
              ctx.fill();
              for (const [i, pose, bx] of [[0, ROW, -0.2], [1, LOOK, 0.16]] as const) {
                ctx.save();
                ctx.translate(bx, -0.02);
                ctx.scale(0.42, 0.42);
                figure(ctx, looks[i], pose);
                const [nx, ny] = [pose.neck[0] + 0.015, pose.neck[1] - 0.13];
                poly(ctx, light, [[nx - 0.2, ny - 0.01], [nx - 0.09, ny - 0.13], [nx + 0.09, ny - 0.13], [nx + 0.2, ny - 0.01]]);
                ctx.restore();
              }
              line(ctx, light, 0.018, [[-0.02, -0.19], [0.05, 0.07]]);
              disc(ctx, light, 0.058, 0.08, 0.018, 0.045, -0.25);
              ctx.fillStyle = hull;
              ctx.beginPath();
              ctx.moveTo(-0.52, -0.12);
              ctx.quadraticCurveTo(-0.3, -0.055, 0, -0.055);
              ctx.quadraticCurveTo(0.3, -0.055, 0.54, -0.13);
              ctx.quadraticCurveTo(0.42, 0.035, 0.22, 0.035);
              ctx.lineTo(-0.24, 0.035);
              ctx.quadraticCurveTo(-0.42, 0.03, -0.52, -0.12);
              ctx.fill();
              curve(ctx, lerpColor(hull, pale, 0.55), 0.014, [[-0.5, -0.115], [-0.26, -0.055], [0, -0.045], [0.28, -0.058], [0.52, -0.122]]);
              line(ctx, withAlpha(light, 0.7), 0.008, [[-0.42, 0.04], [0.4, 0.04]]);
            });
          }
        }
        // Leaves and hanging pods
        const [low, step2] = [[0.23, 0.1], [0.2, 0.11], [0.15, 0.115]][row];
        for (let layer = 0; layer < 6; layer++) {
          ctx.fillStyle = lerpColor(greens[[0, 2, 1, 0, 1, 2][layer]], air, fade * 0.95);
          ctx.beginPath();
          for (let col = Math.floor((-halfW - 0.2) / step2); col <= Math.ceil((halfW + 0.2) / step2); col++) {
            const own = leafAt(col, storey * 20 + row * 6 + layer);
            const [a, b, c] = rolls(own, 3);
            const x = (col + a) * step2;
            const y = TOP - 0.01 + ((5 - layer + b) / 6) * low * (0.8 + 0.45 * Math.sin(x * 3.1 + row * 2 + storey));
            leaves(x, y, (0.075 + c * 0.03) * (0.55 + size * 0.45), row === 2 && layer > 3 ? 2.9 : 1.5, row === 2 ? 7 : 5, own);
          }
          ctx.fill();
        }
        if (row > 0) {
          for (let col = Math.floor((-halfW - 0.1) / 0.17); col <= Math.ceil((halfW + 0.1) / 0.17); col++) {
            const [a, b, come] = rolls(leafAt(col, storey * 20 + 9000 + row), 3);
            if (come > 0.55) continue;
            const [x, y] = [(col + a) * 0.17, TOP + 0.1 + b * 0.12];
            line(ctx, lerpColor(greens[2], air, fade), 0.011 * size, [[x, y], [x + 0.004, y + 0.075 * size]]);
            disc(ctx, lerpColor(warm, air, fade), x, y - 0.004, 0.009 * size, 0.012 * size);
          }
        }
      }
      if (night) {
        // Fireflies
        for (let col = Math.floor(-halfW / 0.2) - 1; col <= Math.ceil(halfW / 0.2); col++) {
          const [a, b, c] = rolls(waterAt(col, storey * 50 + 40), 3);
          const [x, y, r] = [(col + a) * 0.2, -0.28 + b * 0.42, 0.006 + c * 0.005];
          disc(ctx, withAlpha(light, 0.22), x, y, r * 3);
          disc(ctx, light, x, y, r);
        }
      }
      ctx.restore();
    }
    ctx.restore();
  },
};

/** The same hue at another lightness. */
function relight(color: string, lightness: number): string {
  const { h, s } = rgbToHsl(...hexToRgb(color));
  return rgbToHex(...hslToRgb(h, Math.min(s, 52), lightness));
}
