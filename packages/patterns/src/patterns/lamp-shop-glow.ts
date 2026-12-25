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
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lampSize', label: 'Lamp Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crowding', label: 'Crowding', min: 0.4, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'warmth', label: 'Warmth of the Light', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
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

/**
 * One lamp. Its unit is its own size: hanging lamps have their hook at (0, 0)
 * and reach down to about 1, standing lamps have their foot there and reach up to -1.
 */
interface Glass {
  /** Colour of the shade */
  color: string;
  second: string;
  third: string;
  /** Its light, and the brightest part of it */
  light: string;
  core: string;
  metal: string;
  shine: string;
  dark: string;
  /** Thinnest line that still shows, in lamp units */
  hair: number;
  rand: Rand;
}

interface LampKind {
  draw: (ctx: Ctx, glass: Glass) => void;
  /** Silhouette that catches the light of the neighbours; none for an open frame */
  outline?: (ctx: Ctx) => void;
  /** Height of the light source */
  source: number;
  /** Beams that fall down and up from an open shade: half widths at the opening */
  down?: number;
  up?: number;
  /** Size against the other lamps */
  size?: number;
}

const lineOf = (glass: Glass, width: number) => Math.max(width, glass.hair);

/** Fill an open or closed shade with light that is strongest at `(0, y)`. */
function litFill(ctx: Ctx, glass: Glass, y: number, r: number, color = glass.color, core = glass.core) {
  const paint = ctx.createRadialGradient(0, y, 0, 0, y, r);
  paint.addColorStop(0, core);
  paint.addColorStop(0.3, lerpColor(core, color, 0.45));
  paint.addColorStop(1, color);
  ctx.fillStyle = paint;
  ctx.fill();
}

function cap(ctx: Ctx, glass: Glass, y: number, half: number, tall: number) {
  rect(ctx, glass.metal, -half, y - tall, half * 2, tall, [half * 0.6, half * 0.6, 0, 0]);
  rect(ctx, glass.shine, -half * 0.55, y - tall * 0.82, half * 0.3, tall * 0.7, half * 0.12);
}

const dome: LampKind = {
  source: 0.62,
  down: 0.4,
  outline: (ctx) => {
    ctx.moveTo(-0.5, 0.6);
    ctx.bezierCurveTo(-0.48, 0.26, -0.2, 0.2, -0.08, 0.14);
    ctx.lineTo(0.08, 0.14);
    ctx.bezierCurveTo(0.2, 0.2, 0.48, 0.26, 0.5, 0.6);
    ctx.closePath();
  },
  draw: (ctx, glass) => {
    const { color, core, dark, light } = glass;
    disc(ctx, light, 0, 0.6, 0.47, 0.1);
    disc(ctx, core, 0, 0.64, 0.13, 0.14);
    ctx.beginPath();
    dome.outline?.(ctx);
    ctx.fillStyle = lerpColor(color, dark, 0.3);
    ctx.fill();
    ctx.fillStyle = lerpColor(color, dark, 0.05);
    ctx.beginPath();
    ctx.moveTo(-0.4, 0.58);
    ctx.bezierCurveTo(-0.36, 0.3, -0.16, 0.24, -0.04, 0.17);
    ctx.lineTo(0.03, 0.17);
    ctx.bezierCurveTo(-0.02, 0.28, -0.1, 0.38, -0.08, 0.58);
    ctx.fill();
    curve(ctx, glass.shine, 0.03, [[-0.36, 0.48], [-0.28, 0.36], [-0.17, 0.28]]);
    ctx.beginPath();
    ctx.ellipse(0, 0.6, 0.5, 0.055, 0, 0, Math.PI);
    ctx.strokeStyle = glass.shine;
    ctx.lineWidth = 0.028;
    ctx.stroke();
    cap(ctx, glass, 0.16, 0.09, 0.14);
  },
};

const leaded: LampKind = {
  source: 0.55,
  down: 0.36,
  outline: (ctx) => {
    ctx.moveTo(-0.12, 0.12);
    ctx.bezierCurveTo(-0.4, 0.2, -0.54, 0.42, -0.54, 0.68);
    for (let i = 0; i < 6; i++) ctx.quadraticCurveTo(-0.45 + i * 0.18, 0.8, -0.36 + i * 0.18, 0.69);
    ctx.bezierCurveTo(0.54, 0.42, 0.4, 0.2, 0.12, 0.12);
    ctx.closePath();
  },
  draw: (ctx, glass) => {
    const { color, second, third, core, dark, rand } = glass;
    ctx.save();
    ctx.beginPath();
    leaded.outline?.(ctx);
    litFill(ctx, glass, 0.62, 0.62);
    ctx.clip();
    const lead = lineOf(glass, 0.017);
    const flowers = rand() < 0.5;
    const rows = [[0.12, 0.13], [0.24, 0.3], [0.4, 0.47], [0.56, 0.53], [0.82, 0.56]];
    for (let row = 0; row < 4; row++) {
      const [[y0, w0], [y1, w1]] = [rows[row], rows[row + 1]];
      for (let i = 0; i < 9; i++) {
        const t = (n: number, w: number) => Math.sin(((n / 9) * 2 - 1) * 1.45) * w;
        const tone = row === 3 ? second : (i + row) % 3 === 0 ? third : color;
        poly(ctx, lerpColor(core, tone, 0.42 + Math.abs(i - 4) * 0.09 + (3 - row) * 0.05), [[t(i, w0), y0], [t(i + 1, w0), y0], [t(i + 1, w1), y1], [t(i, w1), y1]]);
      }
    }
    ctx.strokeStyle = dark;
    ctx.lineWidth = lead;
    ctx.beginPath();
    for (const [y, w] of rows.slice(1, 4)) {
      ctx.moveTo(-w, y);
      ctx.quadraticCurveTo(0, y + 0.07, w, y);
    }
    for (let i = 1; i < 9; i++) {
      const k = Math.sin(((i / 9) * 2 - 1) * 1.45);
      ctx.moveTo(k * 0.13, 0.12);
      ctx.bezierCurveTo(k * 0.42, 0.26, k * 0.55, 0.45, k * 0.56, 0.8);
    }
    ctx.stroke();
    if (flowers) {
      for (const [x, y] of [[-0.3, 0.55], [0.02, 0.6], [0.33, 0.55], [-0.14, 0.36], [0.18, 0.36]]) {
        for (let k = 0; k < 5; k++) {
          const a = (k / 5) * TAU;
          disc(ctx, lerpColor(core, second, 0.6), x + Math.cos(a) * 0.05, y + Math.sin(a) * 0.05, 0.042);
        }
        disc(ctx, core, x, y, 0.03);
      }
    }
    ctx.restore();
    ctx.beginPath();
    leaded.outline?.(ctx);
    ctx.strokeStyle = dark;
    ctx.lineWidth = lineOf(glass, 0.026);
    ctx.stroke();
    cap(ctx, glass, 0.15, 0.13, 0.1);
  },
};

const paperGlobe: LampKind = {
  source: 0.52,
  outline: (ctx) => ctx.ellipse(0, 0.52, 0.47, 0.43, 0, 0, TAU),
  draw: (ctx, glass) => {
    ctx.beginPath();
    paperGlobe.outline?.(ctx);
    litFill(ctx, glass, 0.56, 0.5, lerpColor(glass.color, glass.core, 0.25));
    ctx.strokeStyle = lerpColor(glass.color, glass.dark, 0.28);
    ctx.lineWidth = lineOf(glass, 0.012);
    ctx.beginPath();
    const ribs = glass.hair > 0.012 ? 6 : 10;
    for (let i = 1; i < ribs; i++) {
      const y = -0.43 + (i / ribs) * 0.86;
      const w = Math.sqrt(1 - (y / 0.43) ** 2) * 0.47;
      ctx.moveTo(-w, 0.52 + y);
      ctx.quadraticCurveTo(0, 0.52 + y + 0.05, w, 0.52 + y);
    }
    ctx.stroke();
    for (const y of [0.1, 0.94]) rect(ctx, glass.dark, -0.13, y - 0.018, 0.26, 0.036, 0.012);
  },
};

const bareBulb: LampKind = {
  source: 0.66,
  size: 0.62,
  outline: (ctx) => {
    ctx.moveTo(-0.12, 0.3);
    ctx.bezierCurveTo(-0.14, 0.44, -0.33, 0.48, -0.33, 0.7);
    ctx.bezierCurveTo(-0.33, 1.08, 0.33, 1.08, 0.33, 0.7);
    ctx.bezierCurveTo(0.33, 0.48, 0.14, 0.44, 0.12, 0.3);
    ctx.closePath();
  },
  draw: (ctx, glass) => {
    const { light, core, metal } = glass;
    ctx.beginPath();
    bareBulb.outline?.(ctx);
    const paint = ctx.createRadialGradient(0, 0.7, 0, 0, 0.7, 0.36);
    paint.addColorStop(0, core);
    paint.addColorStop(0.55, withAlpha(lerpColor(light, core, 0.4), 0.75));
    paint.addColorStop(1, withAlpha(light, 0.35));
    ctx.fillStyle = paint;
    ctx.fill();
    ctx.strokeStyle = lerpColor(light, core, 0.5);
    ctx.lineWidth = lineOf(glass, 0.03);
    ctx.stroke();
    curve(ctx, lerpColor(glass.color, glass.dark, 0.2), lineOf(glass, 0.03), [[-0.07, 0.36], [-0.13, 0.74], [-0.06, 0.62], [0, 0.78], [0.06, 0.62], [0.13, 0.74], [0.07, 0.36]]);
    curve(ctx, core, 0.05, [[-0.22, 0.62], [-0.23, 0.76], [-0.15, 0.88]]);
    rect(ctx, metal, -0.14, 0.02, 0.28, 0.3, 0.04);
    for (const y of [0.1, 0.18, 0.26]) line(ctx, glass.dark, lineOf(glass, 0.024), [[-0.14, y], [0.14, y - 0.02]], 'butt');
    rect(ctx, glass.shine, -0.09, 0.05, 0.05, 0.24, 0.02);
  },
};

const fringed: LampKind = {
  source: 0.52,
  down: 0.4,
  up: 0.17,
  outline: (ctx) => {
    ctx.moveTo(-0.2, 0.14);
    ctx.quadraticCurveTo(-0.26, 0.42, -0.5, 0.68);
    ctx.lineTo(0.5, 0.68);
    ctx.quadraticCurveTo(0.26, 0.42, 0.2, 0.14);
    ctx.closePath();
  },
  draw: (ctx, glass) => {
    const { color, second, dark } = glass;
    ctx.save();
    ctx.beginPath();
    fringed.outline?.(ctx);
    litFill(ctx, glass, 0.52, 0.56);
    ctx.clip();
    ctx.fillStyle = withAlpha(second, 0.72);
    for (let i = -3; i < 4; i++) {
      ctx.beginPath();
      ctx.moveTo((i - 0.25) * 0.06, 0.1);
      ctx.quadraticCurveTo((i - 0.25) * 0.075, 0.42, (i - 0.25) * 0.15, 0.7);
      ctx.lineTo((i + 0.25) * 0.15, 0.7);
      ctx.quadraticCurveTo((i + 0.25) * 0.075, 0.42, (i + 0.25) * 0.06, 0.1);
      ctx.fill();
    }
    ctx.restore();
    const beads = glass.hair > 0.012 ? 9 : 17;
    for (let i = 0; i <= beads; i++) {
      const x = -0.49 + (i / beads) * 0.98;
      line(ctx, glass.metal, lineOf(glass, 0.014), [[x, 0.68], [x, 0.78]], 'butt');
      disc(ctx, i % 2 ? color : second, x, 0.79, 0.024);
    }
    rect(ctx, glass.metal, -0.51, 0.655, 1.02, 0.04, 0.015);
    rect(ctx, glass.metal, -0.21, 0.12, 0.42, 0.035, 0.012);
    line(ctx, dark, lineOf(glass, 0.02), [[0, 0], [-0.15, 0.13]]);
    line(ctx, dark, lineOf(glass, 0.02), [[0, 0], [0.15, 0.13]]);
  },
};

const lanternStar: LampKind = {
  source: 0.52,
  outline: (ctx) => {
    for (let i = 0; i < 16; i++) {
      const [a, r] = [(i / 16) * TAU - Math.PI / 2, i % 2 ? 0.32 : 0.5];
      ctx.lineTo(Math.cos(a) * r, 0.54 + Math.sin(a) * r);
    }
    ctx.closePath();
  },
  draw: (ctx, glass) => {
    const { color, second, core, dark } = glass;
    const point = (i: number, r: number): Dot => [Math.cos((i / 16) * TAU - Math.PI / 2) * r, 0.54 + Math.sin((i / 16) * TAU - Math.PI / 2) * r];
    for (let i = 0; i < 16; i += 2) {
      const tone = i % 4 ? second : color;
      poly(ctx, lerpColor(core, tone, 0.62), [point(i, 0.5), point(i + 1, 0.32), [0, 0.54]]);
      poly(ctx, lerpColor(core, tone, 0.85), [point(i, 0.5), point(i - 1, 0.32), [0, 0.54]]);
    }
    disc(ctx, core, 0, 0.54, 0.13);
    ctx.strokeStyle = dark;
    ctx.lineWidth = lineOf(glass, 0.016);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    lanternStar.outline?.(ctx);
    for (let i = 1; i < 16; i += 2) {
      ctx.moveTo(...point(i, 0.13));
      ctx.lineTo(...point(i, 0.32));
    }
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0.54, 0.13, 0, TAU);
    ctx.stroke();
  },
};

const cage: LampKind = {
  source: 0.56,
  outline: (ctx) => {
    ctx.moveTo(-0.08, 0.1);
    ctx.bezierCurveTo(-0.14, 0.24, -0.34, 0.24, -0.36, 0.42);
    ctx.lineTo(-0.3, 0.74);
    ctx.quadraticCurveTo(-0.1, 0.82, 0, 1);
    ctx.quadraticCurveTo(0.1, 0.82, 0.3, 0.74);
    ctx.lineTo(0.36, 0.42);
    ctx.bezierCurveTo(0.34, 0.24, 0.14, 0.24, 0.08, 0.1);
    ctx.closePath();
  },
  draw: (ctx, glass) => {
    const { color, second, third, core, metal, dark } = glass;
    ctx.beginPath();
    cage.outline?.(ctx);
    ctx.fillStyle = metal;
    ctx.fill();
    ctx.strokeStyle = lerpColor(metal, dark, 0.5);
    ctx.lineWidth = lineOf(glass, 0.02);
    ctx.stroke();
    // Coloured panes
    for (const [i, tone] of [color, second, color].entries()) {
      const x = (i - 1) * 0.205;
      ctx.beginPath();
      ctx.moveTo(x - 0.085, 0.7);
      ctx.lineTo(x - 0.095, 0.5);
      ctx.quadraticCurveTo(x - 0.08, 0.36, x, 0.31);
      ctx.quadraticCurveTo(x + 0.08, 0.36, x + 0.095, 0.5);
      ctx.lineTo(x + 0.085, 0.7);
      ctx.closePath();
      ctx.fillStyle = lerpColor(core, tone, i === 1 ? 0.35 : 0.6);
      ctx.fill();
      poly(ctx, lerpColor(core, third, 0.6), [[x, 0.4], [x + 0.045, 0.52], [x, 0.64], [x - 0.045, 0.52]]);
    }
    ctx.fillStyle = core;
    ctx.beginPath();
    for (let i = -2; i < 3; i++) {
      ctx.moveTo(i * 0.06 + 0.014, 0.24 + Math.abs(i) * 0.012);
      ctx.arc(i * 0.06, 0.24 + Math.abs(i) * 0.012, 0.014, 0, TAU);
      ctx.moveTo(i * 0.05 + 0.014, 0.79);
      ctx.arc(i * 0.05, 0.79, 0.014, 0, TAU);
    }
    ctx.fill();
    ctx.strokeStyle = metal;
    ctx.lineWidth = 0.03;
    ctx.beginPath();
    ctx.arc(0, 0.055, 0.05, 0, TAU);
    ctx.stroke();
  },
};

const tulips: LampKind = {
  source: 0.6,
  down: 0.3,
  outline: (ctx) => {
    for (const x of [-0.33, 0, 0.33]) {
      const y = x === 0 ? 0.16 : 0;
      ctx.moveTo(x - 0.05, 0.38 + y);
      ctx.bezierCurveTo(x - 0.17, 0.46 + y, x - 0.14, 0.6 + y, x - 0.19, 0.74 + y);
      ctx.quadraticCurveTo(x - 0.09, 0.7 + y, x, 0.78 + y);
      ctx.quadraticCurveTo(x + 0.09, 0.7 + y, x + 0.19, 0.74 + y);
      ctx.bezierCurveTo(x + 0.14, 0.6 + y, x + 0.17, 0.46 + y, x + 0.05, 0.38 + y);
      ctx.closePath();
    }
  },
  draw: (ctx, glass) => {
    const width = lineOf(glass, 0.032);
    curve(ctx, glass.metal, width, [[0, 0], [0, 0.5]]);
    for (const side of [-1, 1]) curve(ctx, glass.metal, width, [[0, 0.3], [side * 0.12, 0.12], [side * 0.3, 0.14], [side * 0.33, 0.36]]);
    disc(ctx, glass.metal, 0, 0.28, 0.05);
    ctx.beginPath();
    tulips.outline?.(ctx);
    litFill(ctx, glass, 0.86, 0.62, lerpColor(glass.color, glass.core, 0.12));
    ctx.strokeStyle = lerpColor(glass.color, glass.dark, 0.25);
    ctx.lineWidth = lineOf(glass, 0.014);
    ctx.stroke();
    for (const x of [-0.33, 0, 0.33]) {
      const y = x === 0 ? 0.16 : 0;
      rect(ctx, glass.metal, x - 0.055, 0.34 + y, 0.11, 0.06, 0.02);
      curve(ctx, glass.core, 0.022, [[x - 0.07, 0.5 + y], [x - 0.08, 0.6 + y]]);
    }
  },
};

const chandelier: LampKind = {
  source: 0.36,
  size: 1.65,
  draw: (ctx, glass) => {
    const { color, second, core, light, metal, shine } = glass;
    // Strings of crystal from the crown to the ring
    const fine = glass.hair > 0.008;
    for (const k of [-1, -0.6, -0.2, 0.2, 0.6, 1]) {
      for (let i = 1; i < (fine ? 6 : 10); i++) {
        const t = i / (fine ? 6 : 10);
        const x = k * (0.05 + 0.4 * t * t);
        const y = 0.14 + 0.36 * t + Math.sin(t * Math.PI) * 0.04;
        disc(ctx, i % 2 ? shine : lerpColor(core, color, 0.5), x, y, fine ? 0.013 : 0.01);
      }
    }
    line(ctx, metal, 0.032, [[0, 0], [0, 0.72]]);
    for (const [y, r] of [[0.12, 0.05], [0.5, 0.06], [0.68, 0.075]]) disc(ctx, metal, 0, y, r, r * 0.7);
    for (const x of [-0.46, -0.28, 0.28, 0.46]) {
      const top = Math.abs(x) > 0.4 ? 0.44 : 0.52;
      curve(ctx, metal, lineOf(glass, 0.02), [[0, 0.66], [x * 0.5, 0.76], [x * 0.95, 0.66], [x, top]]);
    }
    for (const x of [-0.46, -0.28, 0, 0.28, 0.46]) {
      const top = x === 0 ? 0.6 : Math.abs(x) > 0.4 ? 0.44 : 0.52;
      rect(ctx, metal, x - 0.036, top - 0.012, 0.072, 0.02, 0.008);
      rect(ctx, lerpColor(core, second, 0.25), x - 0.014, top - 0.1, 0.028, 0.09);
      ctx.fillStyle = light;
      ctx.beginPath();
      ctx.moveTo(x, top - 0.21);
      ctx.bezierCurveTo(x + 0.045, top - 0.14, x + 0.03, top - 0.095, x, top - 0.095);
      ctx.bezierCurveTo(x - 0.03, top - 0.095, x - 0.045, top - 0.14, x, top - 0.21);
      ctx.fill();
      disc(ctx, core, x, top - 0.125, 0.014, 0.022);
      // Drops
      for (const dx of [-0.026, 0.026]) {
        line(ctx, shine, lineOf(glass, 0.004), [[x + dx, top], [x + dx, top + 0.035]], 'butt');
        poly(ctx, lerpColor(core, color, 0.45), [[x + dx, top + 0.03], [x + dx + 0.014, top + 0.06], [x + dx, top + 0.095], [x + dx - 0.014, top + 0.06]]);
      }
    }
    poly(ctx, lerpColor(core, color, 0.55), [[0, 0.7], [0.045, 0.78], [0, 0.9], [-0.045, 0.78]]);
    poly(ctx, core, [[0, 0.72], [0.012, 0.78], [0, 0.86], [-0.025, 0.78]]);
  },
};

const facet: LampKind = {
  source: 0.55,
  outline: (ctx) => {
    for (const [x, y] of [[0, 0.08], [0.34, 0.32], [0.46, 0.62], [0.2, 0.92], [-0.2, 0.92], [-0.46, 0.62], [-0.34, 0.32]]) ctx.lineTo(x, y);
    ctx.closePath();
  },
  draw: (ctx, glass) => {
    const { color, core, dark } = glass;
    const corners: Dot[] = [[0, 0.08], [0.34, 0.32], [0.46, 0.62], [0.2, 0.92], [-0.2, 0.92], [-0.46, 0.62], [-0.34, 0.32]];
    const inner: Dot[] = [[0.12, 0.36], [0.22, 0.6], [0, 0.76], [-0.22, 0.6], [-0.12, 0.36]];
    const faces: [Dot[], number][] = [
      [[corners[0], corners[1], inner[0]], 0.55], [[corners[0], inner[0], inner[4]], 0.38], [[corners[0], inner[4], corners[6]], 0.62],
      [[corners[1], corners[2], inner[1], inner[0]], 0.7], [[corners[6], corners[5], inner[3], inner[4]], 0.5],
      [[corners[2], corners[3], inner[1]], 0.85], [[corners[5], corners[4], inner[3]], 0.72],
      [[corners[3], corners[4], inner[2]], 0.6], [[corners[3], inner[1], inner[2]], 0.45], [[corners[4], inner[3], inner[2]], 0.36], [inner, 0.06],
    ];
    for (const [face, tone] of faces) poly(ctx, lerpColor(core, color, tone), face);
    ctx.strokeStyle = lerpColor(color, dark, 0.35);
    ctx.lineWidth = lineOf(glass, 0.009);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const [face] of faces) {
      face.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
    }
    ctx.stroke();
  },
};

const HANGING: readonly LampKind[] = [leaded, paperGlobe, dome, cage, tulips, fringed, facet, lanternStar];

// ── Lamps that stand on the shelf ───────────────────────────────────────────

const fabricShade = (ctx: Ctx) => {
  ctx.moveTo(-0.22, -1);
  ctx.lineTo(0.22, -1);
  ctx.lineTo(0.4, -0.55);
  ctx.quadraticCurveTo(0, -0.5, -0.4, -0.55);
  ctx.closePath();
};
const vase: LampKind = {
  source: -0.74,
  down: 0.36,
  up: 0.2,
  outline: (ctx) => {
    fabricShade(ctx);
    ctx.moveTo(-0.1, 0);
    ctx.bezierCurveTo(-0.4, -0.18, -0.12, -0.4, -0.05, -0.52);
    ctx.lineTo(0.05, -0.52);
    ctx.bezierCurveTo(0.12, -0.4, 0.4, -0.18, 0.1, 0);
    ctx.closePath();
  },
  draw: (ctx, glass) => {
    const { second, third, metal, dark, shine } = glass;
    const pot = () => {
      ctx.beginPath();
      ctx.moveTo(-0.12, 0);
      ctx.bezierCurveTo(-0.36, -0.18, -0.12, -0.38, -0.05, -0.48);
      ctx.lineTo(0.05, -0.48);
      ctx.bezierCurveTo(0.12, -0.38, 0.36, -0.18, 0.12, 0);
      ctx.closePath();
    };
    rect(ctx, metal, -0.02, -0.6, 0.04, 0.14);
    pot();
    ctx.fillStyle = second;
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.fillStyle = third;
    ctx.beginPath();
    for (let i = -3; i < 4; i++) {
      ctx.moveTo(i * 0.09, -0.26);
      ctx.lineTo(i * 0.09 + 0.045, -0.18);
      ctx.lineTo(i * 0.09, -0.1);
      ctx.lineTo(i * 0.09 - 0.045, -0.18);
    }
    ctx.fill();
    disc(ctx, withAlpha(dark, 0.3), 0.3, -0.15, 0.2, 0.3);
    ctx.restore();
    curve(ctx, shine, 0.022, [[-0.15, -0.26], [-0.18, -0.18], [-0.15, -0.09]]);
    ctx.beginPath();
    fabricShade(ctx);
    litFill(ctx, glass, -0.72, 0.42);
    ctx.strokeStyle = lerpColor(glass.color, dark, 0.2);
    ctx.lineWidth = lineOf(glass, 0.012);
    ctx.beginPath();
    for (let i = -3; i < 4; i++) {
      ctx.moveTo(i * 0.062, -1);
      ctx.lineTo(i * 0.112, -0.53);
    }
    ctx.stroke();
    rect(ctx, metal, -0.225, -1.02, 0.45, 0.035, 0.01);
  },
};

const mushroom: LampKind = {
  source: -0.5,
  outline: (ctx) => {
    ctx.moveTo(-0.46, -0.46);
    ctx.bezierCurveTo(-0.44, -1.04, 0.44, -1.04, 0.46, -0.46);
    ctx.quadraticCurveTo(0, -0.38, -0.46, -0.46);
    ctx.closePath();
  },
  down: 0.36,
  draw: (ctx, glass) => {
    const { color, core, second } = glass;
    ctx.beginPath();
    ctx.moveTo(-0.24, 0);
    ctx.bezierCurveTo(-0.2, -0.14, -0.1, -0.14, -0.11, -0.46);
    ctx.lineTo(0.11, -0.46);
    ctx.bezierCurveTo(0.1, -0.14, 0.2, -0.14, 0.24, 0);
    ctx.closePath();
    litFill(ctx, glass, -0.46, 0.44, lerpColor(second, color, 0.3));
    ctx.beginPath();
    mushroom.outline?.(ctx);
    litFill(ctx, glass, -0.42, 0.56);
    curve(ctx, core, 0.03, [[-0.31, -0.64], [-0.24, -0.76], [-0.13, -0.83]]);
  },
};

const banker: LampKind = {
  source: -0.6,
  down: 0.38,
  outline: (ctx) => {
    ctx.moveTo(-0.46, -0.6);
    ctx.bezierCurveTo(-0.44, -0.86, -0.28, -0.88, -0.2, -0.88);
    ctx.lineTo(0.2, -0.88);
    ctx.bezierCurveTo(0.28, -0.88, 0.44, -0.86, 0.46, -0.6);
    ctx.closePath();
  },
  draw: (ctx, glass) => {
    const { metal, shine, core, light } = glass;
    rect(ctx, metal, -0.03, -0.92, 0.06, 0.88);
    rect(ctx, shine, -0.018, -0.55, 0.016, 0.46);
    ctx.fillStyle = metal;
    ctx.beginPath();
    ctx.ellipse(0, -0.01, 0.26, 0.09, 0, Math.PI, TAU);
    ctx.fill();
    disc(ctx, metal, 0, -0.94, 0.045);
    rect(ctx, light, -0.42, -0.61, 0.84, 0.045, 0.02);
    ctx.beginPath();
    banker.outline?.(ctx);
    const paint = ctx.createLinearGradient(0, -0.88, 0, -0.6);
    paint.addColorStop(0, lerpColor(glass.color, glass.dark, 0.2));
    paint.addColorStop(1, lerpColor(glass.color, core, 0.5));
    ctx.fillStyle = paint;
    ctx.fill();
    curve(ctx, core, 0.026, [[-0.35, -0.72], [-0.28, -0.8], [-0.1, -0.82]]);
    line(ctx, metal, lineOf(glass, 0.012), [[0.18, -0.6], [0.18, -0.4]], 'butt');
    disc(ctx, metal, 0.18, -0.39, 0.022);
  },
};

const lava: LampKind = {
  source: -0.52,
  size: 0.92,
  outline: (ctx) => {
    ctx.moveTo(-0.1, -0.86);
    ctx.lineTo(0.1, -0.86);
    ctx.bezierCurveTo(0.14, -0.62, 0.22, -0.5, 0.2, -0.32);
    ctx.lineTo(-0.2, -0.32);
    ctx.bezierCurveTo(-0.22, -0.5, -0.14, -0.62, -0.1, -0.86);
    ctx.closePath();
  },
  draw: (ctx, glass) => {
    const { color, core, second, metal, shine, dark, rand } = glass;
    const lift = rand();
    ctx.beginPath();
    lava.outline?.(ctx);
    litFill(ctx, glass, -0.34, 0.6, lerpColor(color, dark, 0.12), lerpColor(color, core, 0.75));
    ctx.save();
    ctx.clip();
    const blob = lerpColor(second, core, 0.2);
    disc(ctx, blob, 0, -0.32, 0.2, 0.09);
    disc(ctx, blob, 0.04 - lift * 0.08, -0.48 - lift * 0.06, 0.075, 0.09);
    disc(ctx, blob, -0.04, -0.66 - lift * 0.04, 0.05, 0.065);
    disc(ctx, blob, 0.03, -0.79, 0.035);
    ctx.restore();
    poly(ctx, metal, [[-0.2, -0.33], [0.2, -0.33], [0.1, -0.17], [0.22, 0], [-0.22, 0], [-0.1, -0.17]]);
    poly(ctx, shine, [[-0.13, -0.31], [-0.08, -0.31], [-0.05, -0.17], [-0.1, -0.02], [-0.15, -0.02], [-0.075, -0.17]]);
    poly(ctx, metal, [[-0.1, -0.85], [0.1, -0.85], [0.055, -1], [-0.055, -1]]);
  },
};

const goose: LampKind = {
  source: -0.58,
  down: 0.24,
  outline: (ctx) => {
    ctx.moveTo(-0.1, -0.92);
    ctx.lineTo(0.1, -0.92);
    ctx.quadraticCurveTo(0.24, -0.78, 0.28, -0.6);
    ctx.lineTo(-0.28, -0.6);
    ctx.quadraticCurveTo(-0.24, -0.78, -0.1, -0.92);
    ctx.closePath();
  },
  draw: (ctx, glass) => {
    const { metal, shine, light, core } = glass;
    curve(ctx, metal, 0.05, [[0.34, -0.04], [0.42, -0.5], [0.34, -0.98], [0.12, -1.08], [0, -0.9]]);
    curve(ctx, shine, 0.012, [[0.33, -0.06], [0.41, -0.5], [0.33, -0.96]]);
    ctx.fillStyle = metal;
    ctx.beginPath();
    ctx.ellipse(0.32, 0, 0.2, 0.08, 0, Math.PI, TAU);
    ctx.fill();
    disc(ctx, light, 0, -0.6, 0.26, 0.05);
    disc(ctx, core, 0, -0.58, 0.09, 0.09);
    ctx.beginPath();
    goose.outline?.(ctx);
    ctx.fillStyle = lerpColor(glass.color, glass.dark, 0.12);
    ctx.fill();
    curve(ctx, core, 0.024, [[-0.19, -0.68], [-0.15, -0.78], [-0.08, -0.86]]);
  },
};

const moonHare: LampKind = {
  source: -0.45,
  size: 0.9,
  outline: (ctx) => {
    // A sitting hare made of milk glass
    ctx.moveTo(-0.3, -0.06);
    ctx.bezierCurveTo(-0.44, -0.44, -0.14, -0.5, 0.0, -0.56);
    ctx.bezierCurveTo(-0.04, -0.7, 0.02, -0.72, -0.08, -0.98);
    ctx.bezierCurveTo(0.02, -1.0, 0.1, -0.88, 0.12, -0.76);
    ctx.bezierCurveTo(0.12, -0.9, 0.18, -0.98, 0.26, -0.98);
    ctx.bezierCurveTo(0.28, -0.84, 0.24, -0.78, 0.22, -0.72);
    ctx.bezierCurveTo(0.4, -0.64, 0.36, -0.48, 0.24, -0.46);
    ctx.bezierCurveTo(0.34, -0.3, 0.3, -0.16, 0.32, -0.06);
    ctx.closePath();
  },
  draw: (ctx, glass) => {
    ctx.beginPath();
    moonHare.outline?.(ctx);
    litFill(ctx, glass, -0.34, 0.6, lerpColor(glass.color, glass.core, 0.2));
    disc(ctx, glass.dark, 0.23, -0.6, 0.02, 0.026);
    disc(ctx, glass.core, -0.32, -0.14, 0.075);
    curve(ctx, lerpColor(glass.color, glass.dark, 0.25), lineOf(glass, 0.016), [[-0.12, -0.08], [-0.16, -0.26], [0.0, -0.32], [0.08, -0.2]]);
    rect(ctx, glass.metal, -0.38, -0.07, 0.76, 0.07, 0.02);
  },
};

const STANDING: readonly LampKind[] = [vase, mushroom, banker, moonHare, goose, lava];

/** A lamp at its place in the shop, in shop units. */
interface Lamp {
  kind: LampKind;
  x: number;
  y: number;
  size: number;
  mirror: number;
  glass: Glass;
  /** Ceiling the cable comes from; none for a standing lamp */
  hook?: number;
  tag: number;
  far: boolean;
}

const BAND = 1;
const BOARD = 0.045;

const STEP: Pose = { hip: [0, -0.46], neck: [0.04, -0.78], arms: [[[0.14, -0.9], [0.22, -1.08]], [[0.18, -0.84], [0.26, -1.02]]], legs: [[[-0.03, -0.24], [-0.05, 0]], [[0.1, -0.3], [0.08, -0.12]]], nod: -0.45 };

// scheme-mode: semantic — the darkest tone for the shop, the background and foregrounds for shades and their light
export const lampShopGlow: PatternGenerator = {
  name: 'lamp-shop-glow',
  displayName: 'Lamp Shop Glow',
  description:
    'A crowded lamp shop at night: leaded glass shades, paper globes, chandeliers, lanterns, bare bulbs and table lamps at every height, each in its own colour, with light that falls in cones and tints the lamps next to it.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;
    const lampSize = getParam(options, paramDefs, 'lampSize');
    const crowding = getParam(options, paramDefs, 'crowding');
    const warmth = getParam(options, paramDefs, 'warmth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const placeAt = forkPlaces(rand);
    const backAt = forkPlaces(rand);

    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue } = tones;
    const amber = rich ? hue(42) : pool.concat(bg).reduce((best, color) => (glow(color) > glow(best) ? color : best));
    const room = night ? lerpColor(bg, rich ? hue(265) : pool[0], 0.1) : lerpColor(rich ? hue(235) : pool[0], ink, 0.72);
    const dark = lerpColor(room, '#000000', 0.45);
    const lit = (color: string) => lerpColor(color, amber, warmth * 0.42 - 0.08);
    const usable = pool.filter((color) => contrastRatio(color, room) >= 1.9);
    const shades = usable.length > 1 ? usable : [lerpColor(room, amber, 0.8), lerpColor(room, amber, 0.55), pale];
    const metal = rich ? lerpColor(hue(38), '#000000', 0.26) : lerpColor(room, amber, 0.55);
    const shine = lerpColor(metal, pale, 0.65);
    const core = lerpColor(pale, amber, 0.08 + warmth * 0.3);

    const unit = (0.98 * lampSize * Math.min(width, height)) / granularity;
    const [slide, lift, turn] = rolls(whole, 3);
    const pitch = mix(0.3, 0.205, (crowding - 0.4) / 0.6);
    ctx.fillStyle = room;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.translate((slide - 0.5) * pitch, 0.5 + (lift - 0.5) * 0.12);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const [left, right] = [-halfW - 0.2, halfW + 0.2];
    const rows: number[] = [];
    for (let row = Math.floor(-halfH - 0.7); row * BAND - BAND < halfH + 0.2; row++) rows.push(row);
    const cols = Math.ceil(halfW / pitch) + 2;

    // ── The lamps. High and low hooks take turns, and lamps stand below the high ones.
    const lamps: Lamp[] = [];
    const makeGlass = (own: Rand, size: number, far: boolean): Glass => {
      const [one, two] = rolls(own, 2);
      const color = pick(shades, one);
      const others = withoutColor(shades, color);
      const second = pick(others, two);
      const fade = (tone: string) => (far ? lerpColor(tone, dark, 0.45) : tone);
      return {
        color: fade(lit(color)),
        second: fade(lit(second)),
        third: fade(pick(withoutColor(others, second), (two * 7) % 1)),
        light: lerpColor(lit(color), core, 0.12),
        core: fade(core),
        metal: fade(metal),
        shine: fade(shine),
        dark,
        hair: 0.9 / (size * unit),
        rand: own,
      };
    };
    const shift = Math.floor(turn * 97);
    const at = (list: readonly LampKind[], n: number) => list[(((n + shift) % list.length) + list.length) % list.length];
    const keepers: { x: number; y: number; own: Rand }[] = [];
    const cats: { x: number; y: number; own: Rand }[] = [];
    for (const row of rows) {
      const ceiling = (row - 1) * BAND + BOARD;
      const floor = row * BAND;
      for (let col = -cols; col <= cols; col++) {
        const own = placeAt(col, row);
        const [dx, dy, scale, tag, special, mirror, extra] = rolls(own, 7);
        const x = (col + (dx - 0.5) * 0.24) * pitch;
        const odd = (((col + row) % 2) + 2) % 2 === 1;
        const [first, second] = [forkRand(own), forkRand(own)];
        // Behind: small lamps between the others
        const back = backAt(col, row);
        const [there, bx, by, which] = rolls(back, 4);
        if (there < crowding * 0.85) {
          const size = 0.13 + bx * 0.03;
          const y = ceiling + 0.1 + (odd ? 0.02 : 0.32) + by * 0.2;
          lamps.push({ kind: pick([paperGlobe, dome, bareBulb, facet, cage], which), x: (col + 0.5 + (bx - 0.5) * 0.2) * pitch, y, size, mirror: 1, glass: makeGlass(back, size, true), hook: ceiling, tag: 1, far: true });
        }
        if (odd) {
          // Every fifth low lamp is a chandelier
          const big = (((Math.floor(col / 2) + row * 2 + shift) % 4) + 4) % 4 < 1;
          const kind = big ? chandelier : at(HANGING, Math.floor(col / 2) * 3 + row * 2);
          const size = (0.235 + scale * 0.05) * (kind.size ?? 1);
          lamps.push({ kind, x, y: ceiling + (big ? 0.24 : 0.36) + dy * 0.13, size, mirror: 1, glass: makeGlass(first, size, false), hook: ceiling, tag: big ? 1 : tag, far: false });
          if (special < 0.3) cats.push({ x: x + (extra - 0.5) * 0.04, y: floor, own: second });
          else if (special < 0.3 + crowding * 0.35) {
            const size = 0.15 + scale * 0.03;
            lamps.push({ kind: pick([mushroom, moonHare, lava], extra), x, y: floor, size, mirror: 1, glass: makeGlass(second, size, false), tag: 1, far: false });
          }
        } else {
          const kind = at(HANGING, col * 5 + 3 + row);
          const size = (0.2 + scale * 0.045) * (kind.size ?? 1);
          lamps.push({ kind: extra < 0.14 ? bareBulb : kind, x, y: ceiling + 0.035 + dy * 0.1, size, mirror: 1, glass: makeGlass(first, size, false), hook: ceiling, tag, far: false });
          if (special < 0.13) keepers.push({ x, y: floor, own: second });
          else {
            const stand = at(STANDING, Math.floor(col / 2) * 5 + row * 3);
            const size = (0.27 + scale * 0.07) * (stand.size ?? 1);
            lamps.push({ kind: stand, x, y: floor, size, mirror: mirror < 0.5 ? 1 : -1, glass: makeGlass(second, size, false), tag: 1 - tag, far: false });
          }
        }
      }
    }
    const visible = lamps.filter(({ x, y, size }) => x > left - size * 1.6 && x < right + size * 1.6 && y > -halfH - 1.4 && y < halfH + 1.4);

    // ── The wall: boards, and the light that falls on it
    ctx.fillStyle = lerpColor(room, dark, 0.35);
    for (let i = Math.floor(left / 0.14); i * 0.14 < right; i++) ctx.fillRect(i * 0.14, -halfH - 1, Math.max(0.005, 0.8 / unit), halfH * 2 + 2);
    ctx.globalCompositeOperation = 'screen';
    const spread = (color: string, x: number, y: number, r: number, strength: number) => {
      const paint = ctx.createRadialGradient(x, y, 0, x, y, r);
      paint.addColorStop(0, withAlpha(color, strength));
      paint.addColorStop(0.35, withAlpha(color, strength * 0.4));
      paint.addColorStop(0.7, withAlpha(color, strength * 0.07));
      paint.addColorStop(1, withAlpha(color, 0));
      return paint;
    };
    for (const { kind, x, y, size, glass, far } of visible) {
      const sy = y + kind.source * size;
      const r = size * (far ? 1 : 1.35);
      ctx.fillStyle = spread(glass.light, x, sy, r, far ? 0.3 : 0.6);
      ctx.fillRect(x - r, sy - r, r * 2, r * 2);
      for (const [half, way] of [[kind.down, 1], [kind.up, -1]] as const) {
        if (!half) continue;
        const reach = size * (far ? 0.9 : 1.5) * (way > 0 ? 1 : 0.7);
        const w = half * size;
        ctx.fillStyle = spread(glass.light, x, sy, reach * 1.02, far ? 0.28 : 0.62);
        ctx.beginPath();
        ctx.moveTo(x - w, sy);
        ctx.quadraticCurveTo(x - w * 1.5, sy + way * reach * 0.4, x - w * 2.4, sy + way * reach);
        ctx.lineTo(x + w * 2.4, sy + way * reach);
        ctx.quadraticCurveTo(x + w * 1.5, sy + way * reach * 0.4, x + w, sy);
        ctx.fill();
      }
    }
    ctx.globalCompositeOperation = 'source-over';

    // ── Boards between the rows: ceiling below, shelf above
    const timber = lerpColor(metal, room, 0.45);
    for (const row of rows) {
      rect(ctx, timber, left - 1, row * BAND, right - left + 2, BOARD);
      rect(ctx, lerpColor(timber, dark, 0.5), left - 1, row * BAND + BOARD * 0.62, right - left + 2, BOARD * 0.38);
      rect(ctx, lerpColor(timber, shine, 0.4), left - 1, row * BAND, right - left + 2, Math.max(0.005, 0.8 / unit));
    }
    for (const { kind, x, y, size, glass, hook } of visible) {
      if (hook !== undefined) continue;
      ctx.fillStyle = withAlpha(glass.light, 0.6);
      ctx.beginPath();
      ctx.ellipse(x, y + BOARD * 0.18, size * (kind.down ? 0.72 : 0.5), BOARD * 0.2, 0, 0, TAU);
      ctx.fill();
    }

    const drawLamp = (lamp: Lamp) => {
      const { kind, x, y, size, glass, hook, tag, far, mirror } = lamp;
      if (hook !== undefined) {
        line(ctx, far ? lerpColor(metal, room, 0.6) : lerpColor(metal, room, 0.25), Math.max(0.005, 0.9 / unit), [[x, hook], [x, y + 0.02 * size]], 'butt');
        rect(ctx, far ? lerpColor(metal, room, 0.5) : metal, x - 0.018, hook - 0.002, 0.036, 0.014, [0, 0, 0.007, 0.007]);
      }
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(size * mirror, size);
      kind.draw(ctx, glass);
      if (kind.outline && !far && glass.hair < 0.02) {
        // Light from the two closest neighbours lies on the side that faces them
        const near = visible
          .filter((other) => other !== lamp && !other.far)
          .map((other) => ({ other, dx: other.x - x, dy: other.y + other.kind.source * other.size - y - kind.source * size }))
          .map((entry) => ({ ...entry, d: Math.hypot(entry.dx, entry.dy) }))
          .filter(({ d }) => d < 0.5)
          .sort((a, b) => a.d - b.d)
          .slice(0, 2);
        ctx.beginPath();
        kind.outline(ctx);
        ctx.clip();
        ctx.globalCompositeOperation = 'screen';
        for (const { other, dx, dy, d } of near) {
          const [ux, uy] = [(dx / d) * mirror, dy / d];
          ctx.fillStyle = spread(other.glass.light, ux * 0.62, kind.source + uy * 0.62, 0.62, 0.75);
          ctx.fillRect(-1, -1.2, 2, 2.4);
        }
      }
      ctx.restore();
      if (tag < 0.42 && !far && unit > 260) {
        // Price tag on a thread
        const [tx, ty] = [x + size * 0.36, hook === undefined ? y - size * 0.5 : y + size * 0.66];
        line(ctx, shine, Math.max(0.0025, 0.7 / unit), [[tx, ty], [tx + 0.01, ty + 0.035]]);
        ctx.save();
        ctx.translate(tx + 0.01, ty + 0.032);
        ctx.rotate((tag - 0.2) * 1.4);
        poly(ctx, lerpColor(pale, room, 0.08), [[0, 0], [0.013, 0.012], [0.013, 0.046], [-0.013, 0.046], [-0.013, 0.012]]);
        disc(ctx, room, 0, 0.012, 0.003);
        rect(ctx, lerpColor(pale, room, 0.55), -0.008, 0.024, 0.016, 0.004);
        rect(ctx, lerpColor(pale, room, 0.55), -0.008, 0.033, 0.01, 0.004);
        ctx.restore();
      }
    };
    for (const lamp of visible) if (lamp.far) drawLamp(lamp);
    for (const { x, y, own } of keepers) {
      // Somebody on a stepladder looks after the high lamps
      if (x < left - 0.3 || x > right + 0.3) continue;
      const wood = lerpColor(metal, dark, 0.15);
      for (const [a, b] of [[-0.075, -0.03], [0.075, 0.03]]) line(ctx, wood, 0.012, [[x + a, y], [x + b, y - 0.23]]);
      for (const t of [0.25, 0.55, 0.85]) line(ctx, wood, 0.01, [[x - mix(0.075, 0.03, t), y - 0.23 * t], [x + mix(0.075, 0.03, t), y - 0.23 * t]]);
      rect(ctx, wood, x - 0.05, y - 0.24, 0.1, 0.014, 0.004);
      const look = dress(tones, room, own);
      ctx.save();
      ctx.translate(x - 0.01, y - 0.238);
      ctx.scale(0.36, 0.36);
      figure(ctx, look, STEP);
      ctx.restore();
    }
    for (const lamp of visible) if (!lamp.far) drawLamp(lamp);
    for (const { x, y, own } of cats) {
      if (x < left - 0.2 || x > right + 0.2) continue;
      const [pose, face] = rolls(own, 2);
      const coat = lerpColor(room, pale, 0.16);
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(face < 0.5 ? 0.15 : -0.15, 0.15);
      cat(ctx, coat, lerpColor(coat, metal, 0.35), core, pose < 0.5 ? 'sit' : 'sleep');
      ctx.restore();
    }
    ctx.restore();
  },
};
