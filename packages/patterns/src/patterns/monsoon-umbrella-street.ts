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
  { type: 'slider', key: 'umbrellaSize', label: 'Umbrella Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'rain', label: 'Rain', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'bazaar', label: 'Bazaar (open stalls)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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

/** Paint only inside the shape that `trace` draws. */
function within(ctx: Ctx, trace: () => void, draw: () => void) {
  ctx.save();
  ctx.beginPath();
  trace();
  ctx.clip();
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

interface Extras {
  asleep?: boolean;
  /** Bobble hat, brimmed hat, headscarf or hood. */
  hat?: 'bobble' | 'brim' | 'cap' | 'wrap';
  hatColor?: string;
  scarf?: string;
}

function drawHead(ctx: Ctx, look: Look, { asleep, hat, hatColor = look.top }: Extras) {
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
  if (style > 0.84 && !hat) disc(ctx, hair, -0.06, -0.125, 0.045);
  const trim = lerpColor(hatColor, ink, 0.28);
  if (hat === 'bobble') {
    ctx.fillStyle = hatColor;
    ctx.beginPath();
    ctx.moveTo(-0.108, -0.035);
    ctx.bezierCurveTo(-0.12, -0.2, 0.09, -0.2, 0.094, -0.045);
    ctx.closePath();
    ctx.fill();
    line(ctx, trim, 0.04, [[-0.1, -0.042], [0.088, -0.05]]);
    disc(ctx, trim, -0.015, -0.178, 0.038);
  } else if (hat === 'brim') {
    disc(ctx, hatColor, 0, -0.06, 0.175, 0.035, -0.04);
    rect(ctx, hatColor, -0.085, -0.165, 0.165, 0.11, [0.06, 0.06, 0, 0]);
    line(ctx, trim, 0.026, [[-0.082, -0.078], [0.078, -0.082]], 'butt');
  } else if (hat === 'cap') {
    ctx.fillStyle = hatColor;
    ctx.beginPath();
    ctx.moveTo(-0.105, -0.03);
    ctx.bezierCurveTo(-0.115, -0.17, 0.088, -0.17, 0.09, -0.05);
    ctx.closePath();
    ctx.fill();
    line(ctx, trim, 0.026, [[0.02, -0.045], [0.15, -0.035]]);
  } else if (hat === 'wrap') {
    shape(ctx, hatColor, [[0.075, -0.07], [0.02, -0.125], [-0.09, -0.1], [-0.125, 0], [-0.13, 0.12], [-0.03, 0.12], [-0.02, 0.06], [-0.035, -0.02], [0.02, -0.055]]);
  }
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

function figure(ctx: Ctx, look: Look, pose: Pose, extras: Extras = {}) {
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
  drawHead(ctx, look, extras);
  ctx.restore();
  if (extras.scarf) {
    line(ctx, extras.scarf, 0.06, [[neck[0] - 0.045, neck[1] - 0.005], [neck[0] + 0.05, neck[1] + 0.005]]);
    line(ctx, extras.scarf, 0.05, [[neck[0] - 0.03, neck[1]], [neck[0] - 0.13, neck[1] + 0.09]]);
  }
  arm(arms[arms.length - 1], top);
}

const POINT: Pose = { hip: [0, -0.46], neck: [0.02, -0.77], arms: [[[-0.12, -0.62], [-0.06, -0.48]], [[0.17, -0.74], [0.32, -0.82]]], legs: [[[-0.05, -0.23], [-0.09, 0]], [[0.06, -0.23], [0.08, 0]]], nod: -0.1 };
const CHEER: Pose = { hip: [0, -0.46], neck: [0, -0.78], arms: [[[-0.16, -0.84], [-0.2, -1.0]], [[0.17, -0.84], [0.22, -1.0]]], legs: [[[-0.07, -0.23], [-0.11, 0]], [[0.07, -0.23], [0.1, 0]]], nod: -0.12 };
const CARRY: Pose = { hip: [0, -0.46], neck: [-0.02, -0.78], arms: [[[0.1, -0.58], [0.24, -0.6]], [[0.12, -0.55], [0.27, -0.56]]], legs: [[[-0.05, -0.23], [-0.12, 0]], [[0.06, -0.24], [0.1, 0]]] };

interface Paint extends Tones {
  street: string;
  wet: string;
  wood: string;
  gold: string;
  leaf: string;
  cow: string;
  elephant: string;
  dark: string;
  shade: string;
  drop: string;
}

// ── Umbrellas from above and in front. Radius 1, rim centre at (0, 0). ──────

const RIBS = 8;
const FLAT = 0.5;
const RISE = 0.46;
/** A place on the cloth: `a` around the stick, `t` from the tip (0) to the rim (1). */
function dome(a: number, t: number): Dot {
  const bow = Math.sin(t * 1.45) / Math.sin(1.45);
  return [Math.cos(a) * bow, Math.sin(a) * FLAT * bow - RISE * (Math.cos(t * 1.45) - Math.cos(1.45)) / (1 - Math.cos(1.45))];
}

/** What the eye sees of the cloth from outside: behind the tip it bends away. */
const OUTLINE: readonly Dot[] = Array.from({ length: 48 }, (_, i) => {
  const a = (i / 48) * TAU;
  const along = Array.from({ length: 9 }, (__, k) => dome(a, k / 8));
  return Math.sin(a) >= 0 ? along[8] : along.reduce((best, point) => (point[1] < best[1] || Math.abs(Math.cos(a)) > 0.8 ? point : best));
});

const MOTIFS = 15;

/** What is printed on the cloth. Drawn in the curve of the dome. */
function motifOn(ctx: Ctx, kind: number, one: string, two: string, ink: string) {
  const seen = (a: number, t: number) => Math.sin(a) > -0.35 || t < 0.55;
  const spots = (rings: readonly (readonly [number, number])[], draw: (x: number, y: number, a: number, t: number) => void) => {
    for (const [t, n] of rings) for (let i = 0; i < n; i++) {
      const a = ((i + 0.5) / n) * TAU;
      if (seen(a, t)) draw(...dome(a, t), a, t);
    }
  };
  const loop = (color: string, width: number, at: (a: number) => number, steps = 48) => line(ctx, color, width, Array.from({ length: steps + 1 }, (_, i) => dome((i / steps) * TAU, at((i / steps) * TAU))));
  const patch = (color: string, a: number, da: number, t0: number, t1: number) => poly(ctx, color, [dome(a, t0), dome(a + da / 2, t0), dome(a + da, t0), dome(a + da, (t0 + t1) / 2), dome(a + da, t1), dome(a + da / 2, t1), dome(a, t1), dome(a, (t0 + t1) / 2)]);
  if (kind === 1) spots([[0.32, 8], [0.56, 16], [0.8, 24]], (x, y) => disc(ctx, one, x, y, 0.06, 0.05));
  else if (kind === 2) for (const t of [0.3, 0.52, 0.76]) loop(t === 0.52 ? two : one, 0.07, () => t);
  else if (kind === 3) {
    loop(one, 0.055, (a) => 0.66 + 0.11 * (Math.abs(((a / TAU) * 16) % 1 - 0.5) * 4 - 1), 64);
    loop(two, 0.04, (a) => 0.42 + 0.08 * (Math.abs(((a / TAU) * 16) % 1 - 0.5) * 4 - 1), 64);
  } else if (kind === 4) spots([[0.66, 8]], (x, y) => {
    for (let k = 0; k < 6; k++) disc(ctx, one, x + Math.cos((k / 6) * TAU) * 0.085, y + Math.sin((k / 6) * TAU) * 0.07, 0.052, 0.045);
    disc(ctx, two, x, y, 0.045, 0.04);
  });
  else if (kind === 5) {
    for (let j = 0; j < 4; j++) for (let i = 0; i < 16; i++) if ((i + j) % 2 === 0) {
      const a = (i / 16) * TAU;
      if (seen(a + 0.2, 0.2 + j * 0.2)) patch(one, a, TAU / 16, 0.2 + j * 0.2, 0.4 + j * 0.2);
    }
  } else if (kind === 6) spots([[0.64, 8], [0.3, 4]], (x, y, a) => place(ctx, x, y, 1, () => {
    shape(ctx, one, [[-0.09, 0.05], [-0.04, -0.09], [0.05, -0.17], [0.03, -0.06], [0.08, 0.04], [0, 0.1]]);
    disc(ctx, two, -0.005, 0.02, 0.035);
  }, Math.cos(a) * 0.6));
  else if (kind === 7) {
    for (const t of [0.4, 0.84]) loop(one, 0.035, () => t);
    spots([[0.62, 16]], (x, y) => {
      disc(ctx, one, x, y, 0.07, 0.058);
      disc(ctx, two, x, y, 0.038, 0.032);
    });
  } else if (kind === 8) {
    for (let k = 0; k < 4; k++) curve(ctx, k % 2 ? one : two, 0.085, Array.from({ length: 9 }, (_, i) => dome((k / 4) * TAU + i * 0.24, 0.1 + i * 0.11)));
  } else if (kind === 9) for (const [t, n] of [[0.9, 16], [0.66, 16], [0.42, 16]]) for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU + (t === 0.66 ? TAU / n / 2 : 0);
    if (seen(a, t)) curve(ctx, one, 0.032, [dome(a, t), dome(a + TAU / n / 2, t - 0.17), dome(a + TAU / n, t)]);
  }
  else if (kind === 10) {
    loop(one, 0.03, (a) => 0.62 + 0.09 * Math.sin(a * 8), 64);
    spots([[0.56, 16], [0.74, 16]], (x, y, a, t) => disc(ctx, t < 0.6 ? one : two, x, y, 0.055, 0.03, a + 0.7));
  } else if (kind === 11) {
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * TAU;
      if (seen(a + 0.2, 0.9)) poly(ctx, i % 2 ? one : two, [dome(a, 0.97), dome(a + TAU / 32, 0.6), dome(a + TAU / 16, 0.97)]);
    }
    loop(one, 0.04, () => 0.5);
  } else if (kind === 12) spots([[0.68, 8]], (x, y, a) => place(ctx, x, y, 1, () => {
    disc(ctx, one, 0, 0, 0.12, 0.06);
    poly(ctx, one, [[-0.1, 0], [-0.19, -0.06], [-0.19, 0.06]]);
    disc(ctx, two, 0.06, -0.012, 0.018);
  }, 0, Math.cos(a) > 0 ? 1 : -1));
  else if (kind === 13) {
    // Mended with whatever was left over
    for (const [a, t, color] of [[1.0, 0.62, one], [2.35, 0.5, two], [0.25, 0.72, two]] as const) {
      patch(color, a, 0.5, t - 0.16, t + 0.16);
      for (const k of [0, 0.25, 0.5]) line(ctx, ink, 0.018, [dome(a + k, t - 0.2), dome(a + k, t - 0.12)]);
      for (const k of [0, 0.25, 0.5]) line(ctx, ink, 0.018, [dome(a + k, t + 0.12), dome(a + k, t + 0.2)]);
    }
  } else if (kind === 14) {
    loop(one, 0.15, () => 0.87);
    loop(two, 0.03, () => 0.7);
    spots([[0.87, 24]], (x, y) => disc(ctx, two, x, y, 0.03, 0.026));
  }
}

interface Cloth {
  color: string;
  second: string;
  one: string;
  two: string;
  motif: number;
}

function umbrella(ctx: Ctx, { ink, pale, drop }: Paint, x: number, y: number, r: number, turn: number, lean: number, cloth: Cloth) {
  const { color, second, one, two, motif } = cloth;
  place(ctx, x, y, r, () => {
    const step = TAU / RIBS;
    const panels = Array.from({ length: RIBS }, (_, i) => turn + i * step).sort((p, q) => Math.sin(p + step / 2) - Math.sin(q + step / 2));
    for (const a of panels) {
      const index = Math.round((a - turn) / step);
      const base = motif === 0 && index % 2 ? second : color;
      const light = Math.cos(a + step / 2 - 3.9);
      ctx.fillStyle = light > 0 ? lerpColor(base, pale, light * 0.18) : lerpColor(base, ink, -light * 0.24);
      ctx.beginPath();
      for (let k = 0; k <= 5; k++) ctx.lineTo(...dome(a, k / 5));
      // Wet cloth hangs between the ribs
      const low = dome(a + step / 2, 0.88);
      const end = dome(a + step, 1);
      ctx.quadraticCurveTo(low[0], low[1], end[0], end[1]);
      for (let k = 4; k >= 0; k--) ctx.lineTo(...dome(a + step, k / 5));
      ctx.closePath();
      ctx.fill();
      if (r > 13) {
        ctx.strokeStyle = ctx.fillStyle;
        ctx.lineWidth = 0.012;
        ctx.stroke();
      }
    }
    if (r > 15) within(ctx, () => { for (const point of OUTLINE) ctx.lineTo(...point); }, () => motifOn(ctx, motif, one, two, ink));
    if (r > 11) {
      const rib = lerpColor(color, ink, 0.42);
      for (let i = 0; i < RIBS; i++) {
        const a = turn + i * step;
        const back = Math.sin(a) < -0.2;
        line(ctx, rib, Math.max(0.022, 0.9 / r), Array.from({ length: back ? 3 : 6 }, (_, k) => dome(a, k / 5)));
        if (!back) {
          const [tx, ty] = dome(a, 1);
          disc(ctx, rib, tx, ty, 0.034);
          if (r > 24) {
            line(ctx, drop, 0.024, [[tx, ty + 0.06], [tx, ty + 0.13 + 0.07 * Math.sin(i * 3 + turn * 9)]]);
            const [rx, ry] = dome(a + step * 0.42, 0.72);
            line(ctx, withAlpha(drop, 0.8), 0.02, [[rx, ry - 0.05], [rx + Math.cos(a) * 0.02, ry + 0.04]]);
          }
        }
      }
    }
    line(ctx, ink, Math.max(0.05, 1 / r), [dome(0, 0), [0, -RISE - 0.14]]);
  }, lean);
}

// ── People in the street, 1 tall, feet on y = 0, facing right ───────────────

const UNDER: Pose = { hip: [0, -0.46], neck: [0, -0.78], arms: [[[-0.1, -0.6], [-0.06, -0.45]], [[0.13, -0.63], [0.1, -0.8]]], legs: [[[-0.03, -0.23], [-0.12, -0.01]], [[0.07, -0.24], [0.11, 0]]] };
const JUMP: Pose = { hip: [0, -0.52], neck: [0.03, -0.83], arms: [[[-0.16, -0.86], [-0.22, -1.02]], [[0.18, -0.88], [0.26, -1.02]]], legs: [[[-0.14, -0.4], [-0.24, -0.22]], [[0.14, -0.42], [0.22, -0.2]]], nod: -0.1 };
const RIDE: Pose = { hip: [-0.13, -0.66], neck: [0.02, -0.98], arms: [[[0.12, -0.86], [0.2, -0.76]], [[0.14, -0.82], [0.23, -0.74]]], legs: [[[0.06, -0.56], [0.04, -0.3]], [[0.04, -0.5], [-0.03, -0.18]]] };
const PERCH: Pose = { hip: [0, -0.05], neck: [0, -0.37], arms: [[[-0.08, -0.2], [0.04, -0.12]], [[0.12, -0.24], [0.1, -0.42]]], legs: [[[0.15, -0.08], [0.16, 0.12]], [[0.17, -0.06], [0.2, 0.13]]] };

function walker(ctx: Ctx, look: Look, pose: Pose, dress2: string, kind: number) {
  const long = look.style > 0.5 && look.style < 0.9;
  figure(ctx, look, pose, look.style > 0.68 ? { hat: 'wrap', hatColor: dress2 } : {});
  if (long && pose === UNDER) {
    // Long wrapped cloth with a loose end over the shoulder
    poly(ctx, look.low, [[-0.085, -0.5], [0.085, -0.5], [0.15, -0.07], [-0.14, -0.05]]);
    line(ctx, dress2, 0.03, [[-0.14, -0.075], [0.15, -0.095]], 'butt');
    line(ctx, dress2, 0.075, [[0.06, -0.72], [-0.06, -0.5]]);
    line(ctx, dress2, 0.05, [[0.05, -0.72], [-0.11, -0.66], [-0.14, -0.4]]);
  } else if (kind < 0.3 && pose === UNDER) {
    rect(ctx, dress2, 0.16, -0.46, 0.16, 0.2, 0.03);
    hoop(ctx, dress2, 0.02, 0.24, -0.46, 0.05, 0.06, Math.PI, TAU);
  }
}

function cow(ctx: Ctx, paint: Paint, bright: string, resting: boolean) {
  const { cow: color, ink, gold, pale } = paint;
  const patch = lerpColor(color, paint.wood, 0.6);
  const down = resting ? 0.24 : 0;
  if (!resting) for (const [x, far] of [[-0.3, 1], [0.24, 1], [-0.4, 0], [0.14, 0]]) {
    line(ctx, far ? lerpColor(color, ink, 0.24) : color, 0.085, [[x, -0.36], [x + 0.01, -0.06]]);
    line(ctx, ink, 0.085, [[x + 0.01, -0.04], [x + 0.02, -0.035]]);
  }
  else for (const x of [-0.34, 0.2]) curve(ctx, lerpColor(color, ink, 0.12), 0.09, [[x, -0.14], [x + 0.16, -0.12], [x + 0.06, -0.03]]);
  curve(ctx, color, 0.03, [[-0.48, -0.58 + down], [-0.58, -0.4 + down], [-0.54, -0.22 + down]]);
  disc(ctx, ink, -0.54, -0.2 + down, 0.03, 0.05);
  const body: Dot[] = [[-0.5, -0.5], [-0.42, -0.68], [-0.05, -0.67], [0.2, -0.76], [0.36, -0.64], [0.34, -0.38], [0.1, -0.28], [-0.36, -0.3]].map(([x, y]): Dot => [x, y + down]);
  shape(ctx, color, body);
  within(ctx, () => traceShape(ctx, body), () => {
    shape(ctx, patch, [[-0.44, -0.72 + down], [-0.12, -0.74 + down], [-0.16, -0.5 + down], [-0.38, -0.46 + down]]);
    shape(ctx, patch, [[0.08, -0.42 + down], [0.24, -0.44 + down], [0.18, -0.24 + down], [0.04, -0.26 + down]]);
  });
  const hy = down * 0.9;
  shape(ctx, color, [[0.24, -0.7 + hy], [0.42, -0.84 + hy], [0.52, -0.7 + hy], [0.36, -0.44 + hy]]);
  curve(ctx, bright, 0.055, [[0.26, -0.72 + hy], [0.38, -0.56 + hy], [0.5, -0.66 + hy]]);
  for (const [x, y] of [[0.3, -0.66], [0.37, -0.59], [0.45, -0.61]]) disc(ctx, gold, x, y + hy, 0.028);
  curve(ctx, bright, 0.045, [[0.47, -0.9 + hy], [0.46, -1.02 + hy], [0.54, -1.08 + hy]]);
  curve(ctx, bright, 0.045, [[0.55, -0.9 + hy], [0.62, -1 + hy], [0.7, -1.02 + hy]]);
  shape(ctx, color, [[0.4, -0.88 + hy], [0.54, -0.92 + hy], [0.66, -0.82 + hy], [0.78, -0.7 + hy], [0.74, -0.6 + hy], [0.58, -0.64 + hy], [0.44, -0.7 + hy]]);
  shape(ctx, lerpColor(pale, bright, 0.2), [[0.68, -0.76 + hy], [0.79, -0.7 + hy], [0.75, -0.6 + hy], [0.65, -0.63 + hy]]);
  shape(ctx, patch, [[0.46, -0.84 + hy], [0.34, -0.86 + hy], [0.3, -0.76 + hy], [0.44, -0.76 + hy]]);
  hoop(ctx, ink, 0.02, 0.58, -0.79 + hy, 0.035, 0.028, 0.1 * Math.PI, 0.9 * Math.PI);
  disc(ctx, ink, 0.74, -0.68 + hy, 0.014);
}

function wheel(ctx: Ctx, tyre: string, spoke: string, x: number, y: number, r: number) {
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI;
    line(ctx, spoke, 0.012, [[x - Math.cos(a) * r, y - Math.sin(a) * r], [x + Math.cos(a) * r, y + Math.sin(a) * r]]);
  }
  hoop(ctx, tyre, 0.035, x, y, r);
  disc(ctx, tyre, x, y, 0.03);
}

/** Painted elephant, 1 high without its umbrellas. */
function elephant(ctx: Ctx, paint: Paint, bright: string, other: string) {
  const { elephant: color, ink, pale, gold } = paint;
  const far = lerpColor(color, ink, 0.28);
  const leg = (x: number, tone: string) => {
    line(ctx, tone, 0.17, [[x, -0.5], [x, -0.08]], 'butt');
    rect(ctx, tone, x - 0.095, -0.09, 0.2, 0.09, [0.02, 0.02, 0.05, 0.05]);
    for (const dx of [-0.05, 0.02, 0.08]) disc(ctx, lerpColor(tone, pale, 0.6), x + dx, -0.02, 0.022);
    line(ctx, bright, 0.035, [[x - 0.08, -0.16], [x + 0.08, -0.16]], 'butt');
    for (const dx of [-0.05, 0, 0.05]) disc(ctx, gold, x + dx, -0.125, 0.017);
  };
  leg(-0.26, far);
  leg(0.24, far);
  curve(ctx, color, 0.035, [[-0.58, -0.74], [-0.68, -0.58], [-0.66, -0.36]]);
  const body: Dot[] = [[-0.61, -0.62], [-0.52, -0.9], [-0.2, -1.01], [0.15, -0.96], [0.42, -0.86], [0.44, -0.5], [0.22, -0.37], [-0.15, -0.34], [-0.5, -0.42]];
  shape(ctx, color, body);
  leg(-0.42, color);
  leg(0.09, color);
  // Blanket with a border of bells
  within(ctx, () => traceShape(ctx, body), () => {
    poly(ctx, bright, [[-0.42, -1.1], [0.16, -1.1], [0.2, -0.5], [-0.42, -0.5]]);
    poly(ctx, other, [[-0.42, -0.62], [0.2, -0.62], [0.2, -0.53], [-0.42, -0.53]]);
    for (let i = 0; i < 5; i++) {
      const x = -0.34 + i * 0.115;
      poly(ctx, gold, [[x, -0.88], [x + 0.045, -0.8], [x, -0.72], [x - 0.045, -0.8]]);
      disc(ctx, other, x, -0.8, 0.018);
    }
  });
  for (let i = 0; i < 9; i++) disc(ctx, gold, -0.4 + i * 0.073, -0.485, 0.022);
  const trunk: Dot[] = [[0.64, -0.78], [0.78, -0.54], [0.86, -0.38], [1.0, -0.36], [1.06, -0.5]];
  for (let i = 0; i < 4; i++) line(ctx, color, 0.2 - i * 0.034, [trunk[i], trunk[i + 1]]);
  for (const [x, y, r] of [[0.71, -0.66, 0.026], [0.78, -0.55, 0.022], [0.84, -0.44, 0.019]]) disc(ctx, bright, x, y, r);
  curve(ctx, pale, 0.05, [[0.6, -0.62], [0.74, -0.52], [0.9, -0.6]]);
  disc(ctx, color, 0.52, -0.82, 0.21, 0.22);
  shape(ctx, far, [[0.32, -1.02], [0.52, -0.97], [0.55, -0.74], [0.44, -0.48], [0.27, -0.48], [0.14, -0.76], [0.18, -0.96]]);
  shape(ctx, lerpColor(color, pale, 0.18), [[0.3, -1.04], [0.5, -0.99], [0.53, -0.76], [0.42, -0.5], [0.25, -0.5], [0.12, -0.78], [0.16, -0.98]]);
  curve(ctx, bright, 0.03, [[0.24, -0.9], [0.22, -0.76], [0.3, -0.62]]);
  for (const [x, y] of [[0.38, -0.88], [0.41, -0.76], [0.38, -0.64]]) disc(ctx, gold, x, y, 0.02);
  poly(ctx, other, [[0.5, -1.03], [0.66, -0.98], [0.68, -0.84]]);
  disc(ctx, gold, 0.63, -0.94, 0.022);
  disc(ctx, pale, 0.63, -0.82, 0.03, 0.026);
  disc(ctx, ink, 0.638, -0.82, 0.017);
}

// ── Stalls: 1 wide, ground on y = 0, about 1 high ───────────────────────────

type Goods = (ctx: Ctx, paint: Paint, colors: readonly string[]) => void;
const GOODS: readonly Goods[] = [
  // Heaps of spice
  (ctx, paint, colors) => {
    for (const [i, x] of [-0.32, -0.12, 0.09, 0.3].entries()) {
      poly(ctx, colors[i % colors.length], [[x - 0.09, -0.22], [x, -0.4], [x + 0.09, -0.22]]);
      rect(ctx, paint.wood, x - 0.1, -0.23, 0.2, 0.06, 0.02);
    }
  },
  // Rolls of cloth
  (ctx, paint, colors) => {
    for (let i = 0; i < 9; i++) {
      const x = -0.4 + i * 0.1;
      const h = 0.26 + 0.06 * Math.sin(i * 2.2);
      rect(ctx, colors[i % colors.length], x - 0.043, -0.18 - h, 0.086, h, 0.03);
      const print = lerpColor(colors[i % colors.length], paint.pale, 0.6);
      for (let k = 0; k < 6; k++) disc(ctx, print, x + (k % 2 ? 0.018 : -0.018), -0.22 - (k * (h - 0.07)) / 5, 0.009);
    }
  },
  // Pots and pans
  (ctx, paint, colors) => {
    for (const [i, [x, y, r]] of ([[-0.3, -0.27, 0.1], [-0.07, -0.29, 0.12], [0.17, -0.26, 0.09], [0.35, -0.27, 0.1], [-0.19, -0.46, 0.075], [0.06, -0.48, 0.08]] as const).entries()) {
      const tone = i % 2 ? paint.gold : colors[i % colors.length];
      disc(ctx, tone, x, y, r, r * 0.86);
      rect(ctx, tone, x - r * 0.5, y - r * 1.25, r, r * 0.5, r * 0.1);
      line(ctx, lerpColor(tone, paint.pale, 0.6), 0.016, [[x - r * 0.5, y - r * 0.2], [x - r * 0.35, y + r * 0.3]]);
    }
  },
  // Fruit in pyramids
  (ctx, _paint, colors) => {
    for (const [k, x] of [-0.27, 0.02, 0.3].entries()) for (let row = 0; row < 3; row++) for (let i = 0; i < 3 - row; i++) disc(ctx, colors[k % colors.length], x + (i - (2 - row) / 2) * 0.09, -0.23 - row * 0.075, 0.046);
  },
  // Lamps
  (ctx, paint, colors) => {
    for (const [i, x] of [-0.36, -0.18, 0, 0.18, 0.36].entries()) {
      const y = -0.44 - (i % 2) * 0.05;
      line(ctx, paint.ink, 0.01, [[x, -0.7], [x, y]]);
      disc(ctx, withAlpha(paint.gold, 0.3), x, y + 0.07, 0.12);
      shape(ctx, colors[i % colors.length], [[x - 0.05, y], [x + 0.05, y], [x + 0.075, y + 0.08], [x, y + 0.16], [x - 0.075, y + 0.08]]);
      disc(ctx, paint.pale, x, y + 0.08, 0.026, 0.036);
    }
  },
  // Garlands of flowers
  (ctx, paint, colors) => {
    for (const [k, x] of [-0.34, -0.12, 0.12, 0.34].entries()) for (let i = 0; i < 9; i++) {
      const t = i / 8;
      disc(ctx, i % 4 === 3 ? paint.pale : colors[k % colors.length], x + (t - 0.5) * 0.15, -0.62 + Math.sin(t * Math.PI) * 0.34, 0.03);
    }
  },
];

// scheme-mode: semantic — cloth, stalls and wet street are mixed from the palette
export const monsoonUmbrellaStreet: PatternGenerator = {
  name: 'monsoon-umbrella-street',
  displayName: 'Monsoon Umbrella Street',
  description:
    'A bazaar street in the monsoon, seen from a balcony: a river of patterned umbrellas flows past shop awnings, with cows, a tea stall, bicycles, children in puddles and one elephant that needs four umbrellas.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;
    const umbrellaSize = getParam(options, paramDefs, 'umbrellaSize');
    const rain = getParam(options, paramDefs, 'rain');
    const bazaar = getParam(options, paramDefs, 'bazaar');
    const granularity = getParam(options, paramDefs, 'granularity');
    const plan = forkRand(rand);
    const stallAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const rainAt = forkPlaces(rand);

    const short = Math.min(width, height);
    const unit = short / Math.min(granularity, short / 72);
    const [cx, cy] = [width / 2, height / 2];

    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue, brights } = tones;
    const one = pool[0];
    const tint = (share: number) => lerpColor(bg, one, share);
    const street = rich ? lerpColor(lerpColor(relight(hue(220), night ? 25 : 40, 32), ink, 0.2), bg, 0.08) : night ? tint(0.12) : tint(0.3);
    const paint: Paint = {
      ...tones,
      street,
      wet: rich ? lerpColor(street, relight(hue(205), 74, 40), 0.4) : night ? tint(0.34) : tint(0.1),
      wood: rich ? relight(hue(26), night ? 36 : 34, 46) : night ? tint(0.45) : lerpColor(one, bg, 0.15),
      gold: rich ? hue(44) : night ? pale : lerpColor(bg, pale, 0.4),
      leaf: rich ? relight(hue(130), night ? 42 : 34, 46) : tint(0.6),
      cow: rich ? lerpColor(pale, hue(35), 0.12) : night ? tint(0.85) : pale,
      elephant: rich ? lerpColor(relight(hue(235), night ? 54 : 52, 24), pale, 0.1) : night ? tint(0.6) : tint(0.62),
      dark: rich ? lerpColor(ink, hue(25), 0.12) : night ? lerpColor(bg, one, 0.05) : lerpColor(one, ink, 0.25),
      shade: withAlpha(rich ? ink : night ? bg : one, 0.36),
      drop: rich ? lerpColor(relight(hue(205), 82, 50), pale, 0.55) : pale,
    };
    const { wet, wood, gold, dark, shade, drop } = paint;
    // Bright cloth, each with a partner that can be read on it
    const cloths = [...new Set([...brights, ...(rich ? [lerpColor(hue(350), pale, 0.45), lerpColor(hue(200), pale, 0.4), pale] : [pale, lerpColor(one, ink, 0.4)])])].filter((color) => contrastRatio(color, street) >= 1.35);
    const fabrics = cloths.length > 0 ? cloths : [contrastingColor(street, [pale, ink], 1.4)];
    const mate = (color: string, roll: number, away = 1.7) => contrastingColor(color, [pick(brights, roll), pick(brights, (roll + 0.4) % 1), pick(brights, (roll + 0.7) % 1), pale, ink], away);
    const clothOf = (roll: number, second: number, motif: number): Cloth => {
      const color = pick(fabrics, roll);
      const first = mate(color, second);
      return { color, second: first, one: first, two: contrastingColor(first, [mate(color, (second + 0.35) % 1), color, pale, ink], 1.35), motif };
    };

    // ── The street runs a little downhill. Rows of stalls, with the crowd in front of each.
    const slope = 0.13;
    const period = 0.95;
    const person = 0.185;
    const [phase, deck, heroRoll] = [(plan() - 0.5) * 0.3, Math.floor(plan() * 5), Math.floor(plan() * MOTIFS)];
    const groundY = (row: number, x: number) => cy + (row * period - 0.3 + slope * x) * unit;
    const px = (x: number) => cx + x * unit;
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const spread = (halfW + 0.6) * slope;
    const firstRow = Math.floor((-halfH - spread) / period) - 1;
    const lastRow = Math.ceil((halfH + spread) / period) + 1;
    const inView = (x: number, y: number, r: number) => x > -r && x < width + r && y > -r && y < height + r;

    ctx.fillStyle = street;
    ctx.fillRect(0, 0, width, height);

    for (let row = firstRow; row <= lastRow; row++) {
      // Wet ground with long reflections
      const stallWide = 0.4;
      const [from, to] = [Math.floor(-halfW / stallWide) - 1, Math.ceil(halfW / stallWide) + 1];
      poly(ctx, street, [[-9, groundY(row, -halfW - 0.1)], [width + 9, groundY(row, halfW + 0.1)], [width + 9, groundY(row + 1, halfW + 0.1)], [-9, groundY(row + 1, -halfW - 0.1)]]);
      poly(ctx, lerpColor(street, wet, 0.35), [[-9, groundY(row, -halfW - 0.1)], [width + 9, groundY(row, halfW + 0.1)], [width + 9, groundY(row, halfW + 0.1) + unit * 0.05], [-9, groundY(row, -halfW - 0.1) + unit * 0.05]]);
      const stalls = [];
      for (let i = from; i <= to; i++) {
        const own = stallAt(i, row);
        const rollsOf = rolls(own, 10);
        const looks = dress(tones, dark, own);
        const awning = pick(fabrics, rollsOf[0]);
        stalls.push({ i, x: (i + 0.5) * stallWide, rollsOf, looks, awning, trim: mate(awning, rollsOf[1]) });
      }
      for (const { x, awning, rollsOf } of stalls) for (let k = 0; k < 4; k++) {
        const lx = px(x + (k - 1.5) * 0.09);
        const ly = groundY(row, x + (k - 1.5) * 0.09) + unit * 0.05;
        const long = unit * (0.12 + ((rollsOf[2] * 5 + k * 0.37) % 1) * 0.22);
        if (!inView(lx, ly, long * 1.5)) continue;
        const fade = ctx.createLinearGradient(0, ly, 0, ly + long);
        fade.addColorStop(0, withAlpha(k % 2 ? awning : wet, 0.5));
        fade.addColorStop(1, withAlpha(k % 2 ? awning : wet, 0));
        ctx.fillStyle = fade;
        ctx.fillRect(lx - unit * 0.018, ly, unit * 0.036, long);
      }
      // Puddles and rings of the drops
      const cell = 0.11;
      for (let j = 0; j < 6; j++) for (let i = Math.floor(-halfW / cell) - 1; i <= halfW / cell + 1; i++) {
        const [there, dx, dy, size, ringRoll] = rolls(rainAt(i, j, row), 5);
        const x = (i + dx) * cell;
        const [qx, qy] = [px(x), groundY(row, x) + unit * (0.08 + (j + dy) * 0.105)];
        if (!inView(qx, qy, unit * 0.1)) continue;
        if (there < 0.12 + rain * 0.12) {
          disc(ctx, wet, qx, qy, unit * (0.03 + size * 0.05), unit * (0.012 + size * 0.017), slope * 0.6);
          disc(ctx, lerpColor(wet, pale, 0.25), qx - unit * 0.01, qy - unit * 0.003, unit * (0.016 + size * 0.024), unit * (0.005 + size * 0.008), slope * 0.6);
        }
        if (ringRoll < rain * 0.85 && unit > 120) {
          const r = unit * (0.012 + size * 0.012);
          hoop(ctx, withAlpha(drop, 0.75), Math.max(0.8, unit * 0.0028), qx, qy, r, r * 0.45);
          for (const s of [-1, 0, 1]) line(ctx, drop, Math.max(0.8, unit * 0.0028), [[qx + s * r * 0.4, qy - r * 0.4], [qx + s * r * 0.8, qy - r * 1.1]]);
        }
      }

      // ── Stalls, skewed along the slope
      const wallColors = rich ? [lerpColor(hue(30), pale, 0.45), lerpColor(hue(350), pale, 0.5), lerpColor(hue(205), pale, 0.45), lerpColor(hue(130), pale, 0.5)].map((color) => lerpColor(color, street, night ? 0.42 : 0.2)) : [lerpColor(street, one, night ? 0.22 : 0.12), lerpColor(street, one, night ? 0.32 : 0.24)];
      for (const { i, x, rollsOf, looks, awning, trim } of stalls) {
        const [, , , openRoll, goodsRoll, keeperRoll, windowRoll, wallRoll, bulge, plantRoll] = rollsOf;
        const [sx, sy] = [px(x), groundY(row, x)];
        const s = stallWide * unit;
        if (!inView(sx, sy - s * 0.4, s * 1.1)) continue;
        ctx.save();
        ctx.translate(sx, sy);
        ctx.transform(s, s * slope, 0, s, 0, 0);
        const wall = pick(wallColors, wallRoll);
        rect(ctx, wall, -0.505, -1.12, 1.01, 1.13);
        rect(ctx, lerpColor(wall, ink, 0.25), -0.505, -1.16, 1.01, 0.06);
        // Upper window with shutters
        const shut = mate(wall, windowRoll, 1.5);
        rect(ctx, dark, -0.13, -1.08, 0.26, 0.19, [0.08, 0.08, 0, 0]);
        if (windowRoll < 0.5) rect(ctx, withAlpha(gold, 0.75), -0.11, -1.06, 0.22, 0.17, [0.07, 0.07, 0, 0]);
        for (const m of [-1, 1]) {
          rect(ctx, shut, m * 0.2 - 0.06, -1.08, 0.12, 0.19, 0.01);
          for (const y of [-1.04, -1.0, -0.96, -0.92]) line(ctx, lerpColor(shut, ink, 0.35), 0.012, [[m * 0.2 - 0.04, y], [m * 0.2 + 0.04, y]], 'butt');
        }
        if (plantRoll < 0.45) for (const [dx, dy, r] of [[-0.4, -1.0, 0.045], [-0.34, -1.03, 0.05], [-0.36, -0.95, 0.045]]) disc(ctx, paint.leaf, dx, dy, r);
        const open = openRoll < bazaar || (row === 0 && Math.abs(i) < 1);
        rect(ctx, dark, -0.45, -0.72, 0.9, 0.72);
        if (open) {
          rect(ctx, lerpColor(dark, gold, rich ? 0.22 : 0.12), -0.42, -0.7, 0.84, 0.52);
          line(ctx, wood, 0.025, [[-0.42, -0.5], [-0.2, -0.5]], 'butt');
          const colors = [mate(dark, goodsRoll), mate(dark, (goodsRoll + 0.3) % 1), mate(dark, (goodsRoll + 0.55) % 1), mate(dark, (goodsRoll + 0.8) % 1)];
          // Tea has its own corner at the counter
          const tea = keeperRoll < 0.3;
          place(ctx, tea ? -0.14 : 0.12 - keeperRoll * 0.3, -0.06, 0.62, () => figure(ctx, looks, tea ? CARRY : POINT, keeperRoll > 0.6 ? { hat: 'cap', hatColor: colors[1] } : {}), 0, keeperRoll < 0.5 ? 1 : -1);
          rect(ctx, wood, -0.47, -0.2, 0.94, 0.2, 0.02);
          for (const dx of [-0.24, 0, 0.24]) line(ctx, lerpColor(wood, ink, 0.4), 0.014, [[dx, -0.18], [dx, -0.01]], 'butt');
          if (tea) {
            shape(ctx, gold, [[0.12, -0.2], [0.1, -0.33], [0.2, -0.41], [0.32, -0.33], [0.3, -0.2]]);
            curve(ctx, gold, 0.035, [[0.12, -0.26], [0.04, -0.32], [0.01, -0.38]]);
            hoop(ctx, dark, 0.022, 0.21, -0.4, 0.075, 0.075, Math.PI, TAU);
            for (const dx of [-0.36, -0.28, -0.2]) rect(ctx, lerpColor(gold, pale, 0.5), dx, -0.27, 0.05, 0.07, 0.01);
            for (const dx of [0.0, 0.05]) curve(ctx, withAlpha(pale, 0.6), 0.02, [[dx, -0.4], [dx + 0.04, -0.5], [dx - 0.02, -0.6], [dx + 0.03, -0.7]]);
          } else GOODS[(((deck + i * 5 + row * 2) % GOODS.length) + GOODS.length) % GOODS.length](ctx, paint, colors);
        } else {
          // Rolled down
          rect(ctx, lerpColor(wall, ink, 0.3), -0.42, -0.7, 0.84, 0.7);
          for (let k = 1; k < 9; k++) line(ctx, lerpColor(wall, ink, 0.45), 0.014, [[-0.42, -0.7 + k * 0.078], [0.42, -0.7 + k * 0.078]], 'butt');
        }
        // Awning, heavy with water
        const bands = 7;
        const sag = 0.05 + bulge * 0.05;
        const lip = (t: number) => -0.61 + Math.sin(t * Math.PI) * sag;
        for (let k = 0; k < bands; k++) {
          const [t0, t1] = [k / bands, (k + 1) / bands];
          ctx.fillStyle = k % 2 ? trim : awning;
          ctx.beginPath();
          ctx.moveTo(-0.46 + t0 * 0.92, -0.86);
          ctx.lineTo(-0.46 + t1 * 0.92, -0.86);
          ctx.lineTo(-0.54 + t1 * 1.08, lip(t1));
          ctx.arc(-0.54 + ((t0 + t1) / 2) * 1.08, lip((t0 + t1) / 2), 0.54 / bands, 0, Math.PI);
          ctx.closePath();
          ctx.fill();
        }
        shape(ctx, withAlpha(ink, 0.16), [[-0.3, -0.7], [0, -0.75], [0.3, -0.7], [0.2, -0.6], [0, -0.56], [-0.2, -0.6]]);
        disc(ctx, withAlpha(drop, 0.55), 0, -0.67 + sag, 0.16, 0.03);
        if (s > 70) for (let k = 0; k < bands; k++) if ((bulge * 7 + k * 0.41) % 1 < rain) {
          const t = (k + 0.5) / bands;
          for (const [d, l] of [[0.1, 0.05], [0.2, 0.08]]) line(ctx, drop, 0.012, [[-0.54 + t * 1.08, lip(t) + d], [-0.54 + t * 1.08, lip(t) + d + l]]);
        }
        ctx.restore();
      }

      // ── The crowd: lanes of umbrellas around one big scene after another
      const things: { y: number; draw: () => void }[] = [];
      const heroPitch = 1.22;
      const heroes: { x: number; v: number; wide: number }[] = [];
      const lane = (x: number, v: number): Dot => [px(x), groundY(row, x) + unit * v];
      const h = person * unit;
      const radius = h * 0.56 * umbrellaSize;
      const shelter = (x: number, y: number, size: number, own: Rand, motif: number, lean = 0) => {
        const [a, b, c] = rolls(own, 3);
        const cloth = clothOf(a, b, motif);
        return () => umbrella(ctx, paint, x, y, size, c * TAU, lean, cloth);
      };
      for (let i = Math.floor((-halfW - 0.5) / heroPitch) - 1; i <= (halfW + 0.5) / heroPitch + 1; i++) {
        const own = crowdAt(i, 99, row);
        const [dx, kindRoll, flip] = rolls(own, 3);
        const main = i === 0 && row === 0;
        const x = i * heroPitch + (main ? phase : (dx - 0.5) * 0.36 + (row % 2 ? heroPitch / 2 : 0));
        const kind = main ? 0 : 1 + ((((i * 2 + row * 3 + deck) % 5) + 5) % 5);
        const m = flip < 0.5 ? 1 : -1;
        const v = kind === 0 ? 0.42 : 0.36;
        const looks = [dress(tones, street, own), dress(tones, street, own), dress(tones, street, own)];
        const [bright, other] = [mate(street, kindRoll), mate(street, (kindRoll + 0.45) % 1)];
        const cover = [forkRand(own), forkRand(own), forkRand(own), forkRand(own)];
        const motifs = [0, 1, 2, 3].map((k) => (heroRoll + Math.floor(kindRoll * 9) + k * 4) % MOTIFS);
        const [hx, hy] = lane(x, v);
        heroes.push({ x, v, wide: kind === 0 ? 0.36 : kind === 3 ? 0.24 : 0.27 });
        if (!inView(hx, hy - unit * 0.2, unit * 0.6)) continue;
        const spot = (dx2: number, dy2: number): Dot => [hx + m * dx2 * unit, hy + dy2 * unit];
        if (kind === 0 || kind === 5) {
          // The elephant: head, back, tail and trunk all want to stay dry
          const s = unit * (kind === 0 ? 0.36 : 0.32);
          things.push({ y: hy, draw: () => {
            disc(ctx, shade, hx, hy, s * 0.72, s * 0.11);
            place(ctx, hx, hy, s, () => {
              elephant(ctx, paint, bright, other);
              for (const [ex, ey, look] of [[-0.3, -0.98, looks[0]], [0.1, -0.98, looks[1]]] as const) place(ctx, ex, ey, 0.56, () => figure(ctx, look, PERCH, {}));
              for (const [x0, y0, x1, y1] of [[-0.24, -1.2, -0.34, -1.58], [0.16, -1.2, 0.34, -1.52], [1.06, -0.48, 1.08, -0.86], [-0.5, -0.88, -0.72, -1.12]]) line(ctx, dark, 0.03, [[x0, y0], [x1, y1]]);
            }, 0, m);
            const over: readonly (readonly [number, number, number, number])[] = [[-0.76, -1.1, 0.4, -0.16], [-0.34, -1.52, 0.46, -0.06], [0.42, -1.46, 0.44, 0.1], [1.08, -0.84, 0.3, 0.12]];
            for (const [k, [ux, uy, r, lean]] of over.entries()) shelter(hx + m * ux * s, hy + uy * s, r * s * mix(1, umbrellaSize, 0.5), cover[k], motifs[k], lean * m)();
          } });
        } else if (kind === 1) {
          // Tea from a cart
          things.push({ y: hy, draw: () => {
            disc(ctx, shade, hx, hy, unit * 0.18, unit * 0.028);
            place(ctx, hx, hy, h * 1.12, () => {
              line(ctx, dark, 0.035, [[0, -0.5], [0, -1.22]]);
              place(ctx, -0.5, -0.02, 0.9, () => figure(ctx, looks[0], CARRY, { hat: 'cap', hatColor: other }));
              rect(ctx, bright, -0.34, -0.52, 0.78, 0.3, 0.04);
              for (let k = 0; k < 6; k++) poly(ctx, other, [[-0.32 + k * 0.127, -0.24], [-0.255 + k * 0.127, -0.36], [-0.19 + k * 0.127, -0.24]]);
              rect(ctx, wood, -0.38, -0.56, 0.86, 0.06, 0.02);
              wheel(ctx, dark, wood, -0.16, -0.14, 0.13);
              wheel(ctx, dark, wood, 0.26, -0.14, 0.13);
              shape(ctx, gold, [[-0.1, -0.56], [-0.13, -0.7], [0.0, -0.8], [0.13, -0.7], [0.1, -0.56]]);
              curve(ctx, gold, 0.035, [[0.1, -0.63], [0.2, -0.7], [0.22, -0.77]]);
              for (const ex of [0.22, 0.3, 0.38]) rect(ctx, lerpColor(gold, pale, 0.5), ex, -0.64, 0.055, 0.08, 0.01);
              for (const ex of [0.24, 0.0]) curve(ctx, withAlpha(pale, 0.7), 0.022, [[ex, -0.82], [ex + 0.05, -0.92], [ex - 0.03, -1.02], [ex + 0.03, -1.1]]);
              place(ctx, 0.74, 0.03, 0.94, () => {
                figure(ctx, looks[1], CARRY);
                rect(ctx, gold, 0.27, -0.66, 0.06, 0.08, 0.01);
              }, 0, -1);
            }, 0, m);
            shelter(hx, hy - h * 1.32, radius * 1.32, cover[0], motifs[0])();
          } });
        } else if (kind === 2) {
          // The best puddle of the street
          const [kx, ky] = [hx, hy];
          disc(ctx, wet, kx, ky, unit * 0.21, unit * 0.065, slope * 0.6);
          disc(ctx, lerpColor(wet, pale, 0.3), kx - unit * 0.03, ky - unit * 0.008, unit * 0.13, unit * 0.034, slope * 0.6);
          things.push({ y: hy, draw: () => {
            for (const [k, [ex, ey, up, look]] of ([[-0.12, -0.008, 0.05, looks[0]], [0.02, 0.02, 0.085, looks[1]], [0.14, 0.0, 0.03, looks[2]]] as const).entries()) {
              const [qx, qy] = spot(ex, ey);
              hoop(ctx, drop, Math.max(1, unit * 0.005), qx, qy, unit * 0.045, unit * 0.017);
              for (const s of [-1.3, -0.7, 0, 0.7, 1.3]) {
                const far = unit * (0.035 + 0.015 * Math.abs(s));
                curve(ctx, drop, Math.max(1.2, unit * 0.0075), [[qx + s * unit * 0.014, qy], [qx + s * far * 0.7, qy - far * 0.95], [qx + s * far * 1.1, qy - far * 0.6]]);
                disc(ctx, drop, qx + s * far * 1.3, qy - far * 1.15, Math.max(1, unit * 0.0048));
              }
              place(ctx, qx, qy - up * unit, h * 0.72, () => figure(ctx, look, k === 1 ? CHEER : JUMP, { hat: k === 0 ? 'cap' : 'wrap', hatColor: k === 0 ? bright : other }), 0, k % 2 ? -1 : 1);
            }
            const [bx, by] = spot(0.02, 0.05);
            place(ctx, bx, by, unit * 0.036, () => {
              poly(ctx, pale, [[-1, -0.2], [1, -0.2], [0.55, 0.35], [-0.55, 0.35]]);
              poly(ctx, lerpColor(pale, ink, 0.18), [[-0.5, -0.2], [0, -1.05], [0.5, -0.2]]);
            });
          } });
        } else if (kind === 3) {
          things.push({ y: hy, draw: () => {
            disc(ctx, shade, hx, hy, unit * 0.13, unit * 0.022);
            place(ctx, hx, hy, h * 1.25, () => cow(ctx, paint, bright, kindRoll < 0.5), 0, m);
            // Somebody thought of the cow
            line(ctx, dark, Math.max(1, unit * 0.006), [spot(0.03, -0.12), spot(0.03, kindRoll < 0.5 ? -0.21 : -0.26)]);
            shelter(hx + m * unit * 0.03, hy - unit * (kindRoll < 0.5 ? 0.21 : 0.265), radius * 1.05, cover[0], motifs[0], 0.06 * m)();
          } });
        } else {
          // A bicycle with a load of baskets
          things.push({ y: hy, draw: () => {
            disc(ctx, shade, hx, hy, unit * 0.13, unit * 0.02);
            place(ctx, hx, hy, h * 1.16, () => {
              wheel(ctx, dark, wet, -0.36, -0.2, 0.2);
              wheel(ctx, dark, wet, 0.34, -0.2, 0.2);
              line(ctx, bright, 0.035, [[-0.36, -0.2], [-0.14, -0.52], [0.22, -0.5], [0.02, -0.2], [-0.36, -0.2]]);
              line(ctx, bright, 0.035, [[-0.17, -0.58], [0.02, -0.2]]);
              line(ctx, dark, 0.035, [[0.34, -0.2], [0.22, -0.68], [0.32, -0.72]]);
              line(ctx, dark, 0.05, [[-0.25, -0.6], [-0.09, -0.6]]);
              for (const [bx, by, tone] of [[-0.48, -0.5, other], [-0.5, -0.68, gold]] as const) {
                rect(ctx, tone, bx - 0.13, by - 0.08, 0.27, 0.17, 0.03);
                for (const q of [-0.07, 0.01, 0.09]) line(ctx, lerpColor(tone, ink, 0.35), 0.014, [[bx + q, by - 0.07], [bx + q, by + 0.08]]);
              }
              figure(ctx, looks[0], { ...RIDE, arms: [RIDE.arms[0], [[0.14, -0.86], [0.1, -1.04]]] });
              line(ctx, dark, 0.026, [[0.1, -1.0], [0.06, -1.42]]);
            }, 0, m);
            shelter(hx + m * h * 0.07, hy - h * 1.6, radius * 1.02, cover[0], motifs[0], -0.12 * m)();
          } });
        }
      }

      const lanes = 4;
      const pitch = 0.205 * mix(1, umbrellaSize, 0.72);
      for (let j = 0; j < lanes; j++) for (let i = Math.floor((-halfW - 0.3) / pitch) - 1; i <= (halfW + 0.3) / pitch + 1; i++) {
        const own = crowdAt(i, j, row);
        const [dx, dy, there, flip, kindRoll, leanRoll, motifRoll, tallRoll] = rolls(own, 8);
        const look = dress(tones, street, own);
        const cloth = forkRand(own);
        const x = (i + (j % 2) * 0.5 + (dx - 0.5) * 0.34) * pitch;
        const v = 0.165 + (j + (dy - 0.5) * 0.4) * 0.135;
        if (there > 0.93 || heroes.some((hero) => Math.abs(x - hero.x) < hero.wide * (Math.abs(v - hero.v) < 0.2 ? 0.98 : 0) + 0.02)) continue;
        const [qx, qy] = lane(x, v);
        const tall = h * (0.88 + tallRoll * 0.2);
        if (!inView(qx, qy - tall * 0.7, tall * 1.4)) continue;
        const m = flip < 0.72 ? 1 : -1;
        const motif = (((i * 4 + j * 7 + row * 3 + heroRoll + Math.floor(motifRoll * 3)) % MOTIFS) + MOTIFS) % MOTIFS;
        // Some look up from under the rim
        const back = kindRoll > 0.7;
        things.push({ y: qy, draw: () => {
          disc(ctx, shade, qx, qy, tall * 0.3, tall * 0.07);
          const top: Dot = back ? [qx - m * tall * 0.1, qy - tall * 1.16] : [qx + m * tall * 0.04, qy - tall * 0.96];
          place(ctx, qx, qy, tall, () => {
            line(ctx, dark, 0.026, [[0.1, -0.76], [back ? -0.02 : 0.05, back ? -1.24 : -1.1]]);
            walker(ctx, look, UNDER, mate(look.low, kindRoll, 1.4), leanRoll);
          }, 0, m);
          shelter(...top, radius * (0.94 + tallRoll * 0.14), cloth, motif, back ? -m * 0.22 : (leanRoll - 0.5) * 0.24)();
        } });
      }
      things.sort((a, b) => a.y - b.y);
      for (const { draw } of things) draw();
    }

    // ── Rain over everything
    const cell = 0.085;
    const thick = Math.max(0.9, unit * 0.0026);
    if (unit * cell > 9) {
      ctx.strokeStyle = withAlpha(drop, rich ? 0.6 : 0.7);
      ctx.lineWidth = thick;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let j = Math.floor(-halfH / cell) - 1; j <= halfH / cell + 1; j++) for (let i = Math.floor(-halfW / cell) - 1; i <= halfW / cell + 1; i++) {
        const [there, dx, dy, long] = rolls(rainAt(i, j, 100000), 4);
        if (there > rain * 0.72) continue;
        const [x, y, l] = [px((i + dx) * cell), cy + (j + dy) * cell * unit, unit * (0.03 + long * 0.045)];
        ctx.moveTo(x, y);
        ctx.lineTo(x - l * 0.24, y + l);
      }
      ctx.stroke();
    }
  },
};
