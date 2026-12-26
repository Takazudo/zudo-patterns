import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'doorSize', label: 'Door Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'shadows', label: 'Shadows (few to many rooms)', min: 0.55, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'truth', label: 'Truth (doors shut to open)', min: 0.15, max: 0.9, step: 0.05, defaultValue: 0.55 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Motifs shrink more slowly than the granularity grows and hardly below `smallest`
 * pixels, so they stay readable. The backing scale is taken out here, so the
 * oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  // At least seven tenths of the full size, so that the granularity still works on small pictures
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.7, smallest));
}

// ── Colours ─────────

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
  skins: string[];
  hairs: string[];
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const all = [bg, ...fgColors];
  // A palette without any contrast gets black or white as its second tone
  const flat = all.every((color) => contrastRatio(color, bg) < 1.4);
  const byLight = (flat ? [...all, contrastingColor(bg, ['#ffffff', '#111111'])] : all).sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  const warm = hasWarmth(fgColors) && !single;
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37'] : tones([0.98, 0.72, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette's colour closest to a hue, at a given brightness */
const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

/** The first colour that is easy to tell from `base`, by hue or by brightness */
function distinct(base: string, candidates: readonly string[], far = 105): string {
  const [r, g, b] = hexToRgb(base);
  const distance = (color: string) => {
    const [r2, g2, b2] = hexToRgb(color);
    return Math.hypot(r - r2, g - g2, b - b2);
  };
  return candidates.find((color) => distance(color) >= far) ?? contrastingColor(base, candidates);
}

// ── Drawing ─────────

/** Adds a smooth line through the points, closed or open. */
function traceSmooth(ctx: Ctx, points: readonly Dot[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[Math.max(0, Math.min(n - 1, i))]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** Points along a smooth line, with a width at each of them. */
function sampleLimb(points: readonly Dot[], widths: readonly number[], steps: number): [number, number, number][] {
  const at = <T,>(list: readonly T[], i: number) => list[Math.max(0, Math.min(list.length - 1, i))];
  const result: [number, number, number][] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [at(points, i - 1), at(points, i), at(points, i + 1), at(points, i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      result.push([spline(0), spline(1), mix(at(widths, i), at(widths, i + 1), t)]);
    }
  }
  const last = points.length - 1;
  result.push([points[last][0], points[last][1], at(widths, last)]);
  return result;
}

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

// ── People, one unit tall, standing on y = 0 ─────────

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top';
type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  hat: Hat;
  hatColor: string;
  /** 0 short, 1 long, 2 bun, 3 pony tail, 4 curls, 5 plaits, 6 bald with a beard, 7 bob */
  style: number;
  /** 0 plain, 1 stripes, 2 dots, 3 a band, 4 diamonds */
  cloth: number;
  legs: 'trousers' | 'shorts' | 'skirt' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
}

/** Clothes for one person. They stand out from the skin and from what lies behind. */
function wearOf(look: Look, rand: Rand, behind: string, colors: readonly string[] = look.brights): Wear {
  const { ink, pale } = look;
  const own = rolls(rand, 13);
  const skin = pick(look.skins, own[0]);
  const clear = (color: string) => contrastRatio(color, behind) >= 1.3;
  const shown = [...colors.slice(Math.floor(own[1] * colors.length)), ...colors, pale, ink].filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const top = distinct(skin, [...pool, pale, ink], 85);
  const low = distinct(top, [...pool.slice(Math.floor(own[2] * 3)), clear(ink) ? lerpColor(ink, pale, 0.12) : pale, pale, ink], 85);
  const hair = distinct(skin, [own[3] < 0.12 ? lerpColor(ink, pale, 0.72) : pick(look.hairs, own[4]), ...look.hairs, ink], 60);
  return {
    skin,
    hair,
    top,
    low,
    trim: distinct(top, [pick(colors, own[5]), pale, ink], 85),
    shoe: distinct(behind, [distinct(low, [ink, pick(colors, own[6]), pale], 60), ink, pale], 60),
    hat: 'none',
    hatColor: distinct(hair, [pick(colors, own[7]), ...colors, pale], 85),
    style: Math.floor(own[8] * 8),
    cloth: Math.floor(own[9] * 5),
    legs: own[10] < 0.3 ? 'skirt' : own[10] < 0.5 ? 'shorts' : 'trousers',
    sleeve: own[11] < 0.4 ? 0.45 : 0.95,
    build: 0.9 + own[12] ** 2 * 0.42,
    child: false,
  };
}

interface Extras {
  /** Drawn behind the person; the pen stands at the neck and turns with the back */
  back?: (pen: Pen) => void;
  /** On the chest, before the near arm */
  chest?: (pen: Pen) => void;
  /** On the head, with a radius of one */
  head?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

/** Hair and hats behind, face, hair and hats in front. The head has a radius of one. */
function drawHead(pen: Pen, { skin, hair, style, hat, hatColor }: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor'>, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawHead(other, { skin, hair, style, hat, hatColor }, 1, mood), 0, true);
    return;
  }
  const { look } = pen;
  const front = face === 0;
  const under = hat === 'baker' || hat === 'helmet' || hat === 'turban';
  // What hangs down behind
  if (hat === 'veil') pen.blob(hatColor, [[0.3, -1.2], [-0.9, -1.05], [-1.35, 0], [-1.45, 1.5], [-0.5, 1.9], [front ? 0.5 : 0, 1.5], [front ? 1.35 : 0.6, 0.6], [front ? 1.3 : 0.8, -0.6]]);
  else if (style === 1) pen.blob(hair, front ? [[0, -1.15], [1.05, -0.7], [1.2, 0.5], [1.05, 1.5], [0, 1.2], [-1.05, 1.5], [-1.2, 0.5], [-1.05, -0.7]] : [[-0.1, -1.12], [-1.05, -0.7], [-1.35, 0.3], [-1.3, 1.4], [-0.55, 1.45], [0, 0.8]]);
  else if (style === 7) pen.blob(hair, front ? [[0, -1.15], [1.1, -0.6], [1.15, 0.6], [0.6, 0.9], [-0.6, 0.9], [-1.15, 0.6], [-1.1, -0.6]] : [[-0.1, -1.12], [-1.1, -0.6], [-1.22, 0.5], [-0.7, 0.95], [0, 0.7]]);
  else if (style === 2 && !under) pen.ball(hair, front ? 0 : -0.62, -1.12, 0.46);
  else if (style === 3) pen.limb(hair, front ? [[0.5, -0.7], [1.25, -0.4], [1.3, 0.6]] : [[-0.7, -0.5], [-1.5, -0.3], [-1.6, 0.7]], [0.3, 0.36, 0.1]);
  else if (style === 5) for (const side of front ? [-1, 1] : [-1]) pen.limb(hair, [[side * 0.75, 0.1], [side * 1.12, 0.7], [side * 1.05, 1.45]], [0.3, 0.27, 0.12]);
  if (style === 4 && !under) for (let i = 0; i < 9; i++) pen.ball(hair, ...polar(0.92, Math.PI * (0.86 + i * 0.16), front ? 0 : -0.14, -0.1), 0.36);
  if (front) for (const side of [-1, 1]) pen.ball(skin, side * 0.98, 0.12, 0.18, 0.24);
  pen.ball(skin, 0, 0, 0.96, 1);
  // Hair over the forehead
  if (style === 6) {
    if (front) pen.form(hair, (c) => {
      c.moveTo(-0.96, 0.05);
      c.bezierCurveTo(-1.05, 1.6, 1.05, 1.6, 0.96, 0.05);
      c.quadraticCurveTo(0.7, 0.5, 0, 0.42);
      c.quadraticCurveTo(-0.7, 0.5, -0.96, 0.05);
    });
    else pen.form(hair, (c) => {
      c.moveTo(-0.5, -0.1);
      c.bezierCurveTo(-0.6, 1.4, 0.7, 1.7, 0.95, 0.5);
      c.quadraticCurveTo(0.5, 0.42, 0.2, 0.44);
      c.quadraticCurveTo(-0.2, 0.4, -0.5, -0.1);
    });
  } else if (front) pen.form(hair, (c) => {
    c.moveTo(-1, 0.16);
    c.bezierCurveTo(-1.32, -1.46, 1.32, -1.46, 1, 0.16);
    c.quadraticCurveTo(0.86, -0.3, 0.5, -0.5);
    c.quadraticCurveTo(-0.1, -0.36, -0.42, -0.56);
    c.quadraticCurveTo(-0.84, -0.3, -1, 0.16);
  });
  else pen.form(hair, (c) => {
    c.moveTo(0.86, -0.5);
    c.quadraticCurveTo(0.2, -0.42, -0.12, -0.3);
    c.quadraticCurveTo(-0.2, 0.05, -0.42, 0.25);
    c.quadraticCurveTo(-0.6, 0.6, -0.78, 0.62);
    c.quadraticCurveTo(-1.2, 0.1, -0.98, -0.5);
    c.quadraticCurveTo(-0.6, -1.2, 0.08, -1.13);
    c.quadraticCurveTo(0.7, -1.05, 0.86, -0.5);
  });
  if (!front) pen.disc(deep(look, skin, 0.12), -0.3, 0.2, 0.17, 0.22);
  // Face
  const feature = distinct(skin, [look.ink, look.pale], 55);
  const [cx, gap] = front ? [0, 0.36] : [0.5, 0.24];
  const cheek = lerpColor(skin, look.single ? look.ink : near(look, 8, 0.5), 0.24);
  for (const side of [-1, 1]) {
    const x = cx + side * gap;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(feature, 0.1, x, mood === 'sleep' ? -0.06 : 0.08, 0.14, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(feature, x, 0, 0.09, 0.125);
    if (front || side < 0) pen.disc(cheek, front ? side * 0.6 : 0.12, 0.36, mood === 'puff' ? 0.28 : 0.19, mood === 'puff' ? 0.24 : 0.13);
  }
  if (style !== 6 || mood !== 'smile') {
    const [mx, my] = [front ? 0 : 0.54, 0.4];
    if (mood === 'laugh') pen.form(feature, (c) => {
      c.moveTo(mx - 0.26, my);
      c.quadraticCurveTo(mx, my + 0.06, mx + 0.26, my);
      c.quadraticCurveTo(mx, my + 0.56, mx - 0.26, my);
    }, 0);
    else if (mood === 'open') pen.disc(feature, mx, my + 0.12, 0.13, 0.17);
    else if (mood === 'puff' || mood === 'sleep') pen.line(feature, 0.09, [mx - 0.08, my + 0.08], [mx + 0.08, my + 0.08]);
    else pen.arc(feature, 0.095, mx, my - 0.1, 0.25, 0.2 * Math.PI, 0.8 * Math.PI);
  }
  drawHat(pen, hat, hatColor, front);
}

function drawHat(pen: Pen, hat: Hat, color: string, front: boolean) {
  const { look } = pen;
  const dome = (low = -0.42, high = -1.5) => (c: Ctx) => {
    c.moveTo(-1.06, low);
    c.bezierCurveTo(-1.1, high, 1.08, high, 1.04, low - 0.06);
    c.quadraticCurveTo(0, low - 0.22, -1.06, low);
  };
  if (hat === 'cap') {
    pen.form(color, dome());
    pen.form(deep(look, color, 0.2), (c) => {
      if (front) {
        c.moveTo(-0.7, -0.56);
        c.quadraticCurveTo(0, -0.2, 0.7, -0.56);
        c.quadraticCurveTo(0, -0.82, -0.7, -0.56);
      } else {
        c.moveTo(0.3, -0.58);
        c.quadraticCurveTo(1.1, -0.72, 1.62, -0.36);
        c.quadraticCurveTo(1, -0.4, 0.3, -0.4);
      }
      c.closePath();
    });
  } else if (hat === 'bobble') {
    pen.form(color, dome(-0.4, -1.7));
    pen.limb(light(look, color, 0.4), [[-1.02, -0.46], [0, -0.62], [1, -0.5]], [0.17, 0.17, 0.17]);
    pen.ball(light(look, color, 0.5), 0, -1.5, 0.3);
  } else if (hat === 'straw') {
    pen.ball(color, 0, -0.55, 1.75, 0.36, front ? 0 : -0.06);
    pen.form(color, (c) => {
      c.moveTo(-0.86, -0.6);
      c.bezierCurveTo(-0.84, -1.6, 0.8, -1.6, 0.84, -0.64);
      c.quadraticCurveTo(0, -0.42, -0.86, -0.6);
    });
    pen.stroke(distinct(color, [near(look, 4, 0.42), look.ink, look.pale], 80), 0.16, (c) => {
      c.moveTo(-0.84, -0.72);
      c.quadraticCurveTo(0, -0.52, 0.82, -0.74);
    });
  } else if (hat === 'top') {
    pen.box(color, -0.72, -1.75, 1.44, 1.15, [0.12, 0.12, 0, 0]);
    pen.box(color, -1.3, -0.74, 2.6, 0.2, 0.1);
    pen.flat(distinct(color, [near(look, 4, 0.42), look.pale], 80), -0.7, -0.98, 1.4, 0.22);
  } else if (hat === 'baker') {
    for (const [x, y, r] of [[-0.62, -1.42, 0.52], [0.6, -1.42, 0.5], [0, -1.66, 0.6]]) pen.ball(color, x, y, r);
    pen.box(color, -0.82, -1.36, 1.64, 0.88, 0.1);
    pen.flat(color, -0.7, -1.5, 1.4, 0.4);
    for (const x of [-0.36, 0.02, 0.4]) pen.line(deep(look, color, 0.22), 0.05, [x, -1.24], [x + 0.02, -0.82]);
  } else if (hat === 'scarf' || hat === 'veil') {
    pen.form(color, (c) => {
      c.moveTo(front ? 1.02 : 0.8, -0.36);
      c.bezierCurveTo(1, -1.5, -0.7, -1.6, -1.12, -0.5);
      c.quadraticCurveTo(-1.34, 0.4, -0.9, front ? 0.3 : 0.95);
      c.quadraticCurveTo(-0.8, 0, front ? -0.72 : -0.5, -0.3);
      c.quadraticCurveTo(0.1, -0.74, front ? 1.02 : 0.8, -0.36);
    });
    if (hat === 'scarf') pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
  } else if (hat === 'turban') {
    pen.blob(color, [[-1.12, -0.36], [-1.2, -1], [-0.5, -1.55], [0.4, -1.56], [1.12, -1.04], [1.06, -0.42], [0.1, -0.62]]);
    for (const k of [0, 1, 2]) pen.curve(deep(look, color, 0.35), 0.06, [[-1.05 + k * 0.26, -0.52 - k * 0.32], [-0.1 + k * 0.16, -0.74 - k * 0.3], [1 - k * 0.06, -0.66 - k * 0.3]]);
  } else if (hat === 'helmet') {
    pen.form(color, dome(-0.3, -1.62));
    pen.line(light(look, color, 0.5), 0.12, [-0.4, -1.1], [0.36, -1.12]);
  } else if (hat === 'band') pen.stroke(color, 0.24, (c) => {
    c.moveTo(-0.98, -0.36);
    c.quadraticCurveTo(0, -0.74, 0.94, -0.42);
  });
  else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
}

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

/** Dots on a slanted grid. `full` gives their size from 0 to 0.7, and they never sit closer than some pixels. */
function screenTone(pen: Pen, color: string, [x0, y0, x1, y1]: Area, full: (x: number, y: number) => number, gap = 0.02) {
  const { ctx } = pen;
  const step = Math.max(gap, 4.4 / pen.pixel);
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let j = Math.floor(y0 / step); j * step <= y1; j++) for (let i = Math.floor(x0 / step); i * step <= x1; i++) {
    const [x, y] = [(i + (j % 2 ? 0.5 : 0)) * step, j * step];
    const r = Math.min(0.66, full(x, y)) * step;
    if (r < step * 0.1) continue;
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  }
  ctx.fill();
}

// ── Cats. One unit is about as high as a cat that sits. ─────────

interface Fur {
  base: string;
  mark: string;
  second: string;
  belly: string;
  /** Ears, paws and the end of the tail */
  tips: string;
  kind: 'plain' | 'tabby' | 'patches' | 'spots' | 'mask' | 'bib';
  eye: string;
  pink: string;
  line: string;
  shade: string;
}

type CatMood = 'calm' | 'happy' | 'sleep' | 'keen';

/** Fur with its marks and a tone on the side away from the light */
function pelt(pen: Pen, fur: Fur, points: readonly Dot[], [x0, y0, x1, y1]: Area, lying = true, more?: () => void) {
  const trace = (c: Ctx) => traceSmooth(c, points);
  const [w, h] = [x1 - x0, y1 - y0];
  pen.form(fur.base, trace, pen.rim, fur.line);
  pen.clip(trace, () => {
    if (fur.kind === 'tabby') {
      const count = Math.round((lying ? w : h) / 0.115);
      for (let i = 0; i < count; i++) {
        const t = (i + 0.4) / count;
        if (lying) pen.limb(fur.mark, [[x0 + w * t, y0 - 0.02], [x0 + w * t + 0.025, y0 + h * 0.24], [x0 + w * t - 0.015, y0 + h * (0.44 + (i % 2) * 0.12)]], [0.026, 0.02, 0.003], 0);
        else for (const s of [0, 1]) pen.limb(fur.mark, [[s ? x1 : x0, y0 + h * t], [mix(s ? x1 : x0, x0 + w / 2, 0.42), y0 + h * t + 0.02], [mix(s ? x1 : x0, x0 + w / 2, 0.72), y0 + h * t]], [0.026, 0.02, 0.003], 0);
      }
    }
    if (fur.kind === 'patches') for (const [x, y, rx, ry, which] of [[0.2, 0.2, 0.2, 0.34, 0], [0.62, 0.12, 0.17, 0.28, 1], [0.9, 0.55, 0.16, 0.34, 0], [0.42, 0.72, 0.1, 0.14, 1]]) {
      pen.blob(which ? fur.second : fur.mark, Array.from({ length: 7 }, (_, i): Dot => polar(1 + (i % 2 ? 0.16 : -0.12), (i / 7) * TAU + x * 5)).map(([a, b]): Dot => [x0 + w * x + a * w * rx, y0 + h * y + b * h * ry]), 0);
    }
    if (fur.kind === 'spots') for (let j = 0; j * 0.1 < h; j++) for (let i = 0; i * 0.13 < w; i++) pen.disc(fur.mark, x0 + i * 0.13 + (j % 2) * 0.065, y0 + 0.03 + j * 0.1, 0.027 + ((i * 3 + j) % 3) * 0.007, 0.021, i + j);
    more?.();
    screenTone(pen, fur.shade, [x0, y0, x1, y1], (x, y) => ((y - y0) / h - 0.42) * 0.62 + ((x - x0) / w - 0.5) * 0.34);
  });
}

function furLimb(pen: Pen, fur: Fur, points: readonly Dot[], widths: readonly number[], tail = false, far = false) {
  const base = far ? lerpColor(fur.base, fur.line, 0.2) : fur.base;
  pen.limb(base, points, widths);
  const spots = sampleLimb(points, widths, 5);
  if (fur.kind === 'tabby' || (tail && fur.kind === 'spots')) for (let i = 2; i < spots.length - 1; i += tail ? 2 : 3) {
    const [[x, y, r], [nx, ny]] = [spots[i], spots[i + 1]];
    const a = Math.atan2(ny - y, nx - x) + Math.PI / 2;
    pen.line(far ? deep(pen.look, fur.mark, 0.2) : fur.mark, 0.032, [x + Math.cos(a) * r * 0.92, y + Math.sin(a) * r * 0.92], tail ? [x - Math.cos(a) * r * 0.92, y - Math.sin(a) * r * 0.92] : [x + Math.cos(a) * r * 0.1, y + Math.sin(a) * r * 0.1]);
  }
  if (fur.tips !== fur.base) {
    const from = Math.floor(spots.length * (tail ? 0.72 : 0.7));
    pen.limb(far ? lerpColor(fur.tips, fur.line, 0.2) : fur.tips, spots.slice(from).map(([x, y]): Dot => [x, y]), spots.slice(from).map(([, , r]) => r), 0);
  }
}

function paw(pen: Pen, fur: Fur, x: number, y: number, r = 0.062, turn = 0) {
  pen.at(x, y, r, (p) => {
    p.form(fur.tips, (c) => c.ellipse(0.15, 0, 1.32, 0.86, 0, 0, TAU), 0.17, fur.line);
    for (const k of [0.45, 0.95]) p.line(fur.tips === fur.line ? pen.look.pale : fur.line, 0.13, [k, 0.02], [k + 0.08, 0.56]);
  }, turn);
}

/** Head with a radius of one */
function catHead(pen: Pen, fur: Fur, mood: CatMood, gaze: Dot = [0, 0]) {
  const { look } = pen;
  const { base, mark, second, belly, tips, kind, eye, pink, line } = fur;
  for (const s of [-1, 1]) {
    const tone = kind === 'mask' ? tips : kind === 'patches' ? (s < 0 ? mark : second) : base;
    pen.form(tone, (c) => {
      c.moveTo(s * 1.0, 0);
      c.quadraticCurveTo(s * 1.14, -0.8, s * 1.0, -1.26);
      c.quadraticCurveTo(s * 0.52, -1.08, s * 0.16, -0.74);
      c.closePath();
    }, pen.rim, line);
    pen.facet(pink, [s * 0.84, -0.5], [s * 0.9, -1.02], [s * 0.44, -0.8]);
  }
  const skull: Dot[] = [[0, -0.84], [0.56, -0.76], [0.98, -0.26], [1.12, 0.2], [0.76, 0.66], [0, 0.82], [-0.76, 0.66], [-1.12, 0.2], [-0.98, -0.26], [-0.56, -0.76]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  pen.form(base, trace, pen.rim, line);
  pen.clip(trace, () => {
    if (kind === 'tabby') {
      for (const x of [-0.28, 0, 0.28]) pen.limb(mark, [[x * 1.2, -0.95], [x * 0.8, -0.44]], [0.1, 0.03], 0);
      for (const s of [-1, 1]) for (const y of [0, 0.26]) pen.limb(mark, [[s * 1.2, y - 0.05], [s * 0.74, y + 0.04]], [0.075, 0.02], 0);
    }
    if (kind === 'patches') {
      pen.disc(mark, -0.62, -0.42, 0.56, 0.6, 0.4);
      pen.disc(second, 0.78, -0.56, 0.42, 0.44);
    }
    if (kind === 'spots') for (const [x, y] of [[-0.3, -0.62], [0, -0.68], [0.3, -0.62], [-0.84, 0.1], [0.84, 0.1], [-0.72, 0.34], [0.72, 0.34]]) pen.disc(mark, x, y, 0.09, 0.07);
    if (kind === 'mask') pen.disc(tips, 0, 0.16, 0.66, 0.6);
    if (kind === 'bib') pen.facet(belly, [0, -0.6], [0.34, 0.2], [0.8, 1], [-0.8, 1], [-0.34, 0.2]);
    screenTone(pen, fur.shade, [-1.2, -0.2, 1.2, 0.9], (x, y) => (y - 0.2) * 0.62 + x * 0.2, 0.1);
  });
  const muzzle = kind === 'mask' ? lerpColor(tips, base, 0.3) : belly;
  for (const s of [-1, 1]) pen.disc(muzzle, s * 0.2, 0.36, 0.3, 0.25);
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.46, -0.06];
    const dark = distinct(kind === 'patches' ? (s < 0 ? mark : base) : kind === 'mask' ? tips : base, [look.ink, look.pale], 95);
    if (mood === 'calm' || mood === 'keen') {
      const r = mood === 'keen' ? 0.29 : 0.25;
      pen.ball(eye, x, y, r, r * 1.04, 0, 0.07);
      pen.disc(look.ink, x + gaze[0] * 0.08, y + gaze[1] * 0.06, mood === 'keen' ? 0.2 : 0.1, mood === 'keen' ? 0.22 : 0.21);
      pen.disc(look.pale, x + gaze[0] * 0.08 - 0.07, y + gaze[1] * 0.06 - 0.1, 0.065);
    } else pen.arc(dark, 0.095, x, y + (mood === 'happy' ? 0.12 : -0.08), 0.22, mood === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, mood === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
  }
  const lip = distinct(muzzle, [look.ink, look.pale], 95);
  pen.form(pink, (c) => {
    c.moveTo(-0.13, 0.17);
    c.quadraticCurveTo(0, 0.12, 0.13, 0.17);
    c.quadraticCurveTo(0.08, 0.3, 0, 0.31);
    c.quadraticCurveTo(-0.08, 0.3, -0.13, 0.17);
  }, 0.03, look.ink);
  pen.curve(lip, 0.055, [[-0.26, 0.4], [-0.12, 0.49], [0, 0.32], [0.12, 0.49], [0.26, 0.4]]);
  for (const s of [-1, 1]) for (const k of [-1, 0, 1]) pen.line(withAlpha(look.ink, 0.85), 0.03, [s * 0.62, 0.34 + k * 0.09], [s * 1.5, 0.3 + k * 0.24]);
}

const headAt = (pen: Pen, fur: Fur, x: number, y: number, r: number, mood: CatMood, turn = 0, gaze: Dot = [0, 0]) => pen.at(x, y, r, (head) => catHead(head, fur, mood, gaze), turn, false, 0.07);

/** One of eight coats */
function furOf(look: Look, k: number): Fur {
  const { ink, pale } = look;
  const line = lerpColor(ink, look.brights[0], 0.06);
  const orange = lerpColor(near(look, 14, 0.62), near(look, 42, 0.76), 0.5);
  const [dark, grey] = [lerpColor(ink, pale, 0.1), lerpColor(ink, pale, 0.6)];
  const cream = lerpColor(pale, near(look, 40, 0.8), look.single ? 0 : 0.3);
  const brown = lerpColor(near(look, 24, 0.34), ink, 0.2);
  const sand = lerpColor(near(look, 40, 0.68), pale, 0.2);
  const coats: readonly Pick<Fur, 'base' | 'mark' | 'second' | 'belly' | 'tips' | 'kind'>[] = [
    { base: orange, mark: lerpColor(near(look, 14, 0.42), near(look, 30, 0.4), 0.4), second: dark, belly: pale, tips: pale, kind: 'tabby' },
    { base: pale, mark: orange, second: dark, belly: pale, tips: pale, kind: 'patches' },
    { base: dark, mark: dark, second: dark, belly: pale, tips: pale, kind: 'bib' },
    { base: grey, mark: lerpColor(ink, pale, 0.28), second: dark, belly: lerpColor(grey, pale, 0.7), tips: grey, kind: 'tabby' },
    { base: dark, mark: dark, second: dark, belly: dark, tips: dark, kind: 'plain' },
    { base: cream, mark: brown, second: brown, belly: cream, tips: brown, kind: 'mask' },
    { base: sand, mark: brown, second: brown, belly: pale, tips: sand, kind: 'spots' },
    { base: pale, mark: pale, second: pale, belly: pale, tips: pale, kind: 'plain' },
  ];
  const coat = coats[wrap(k, coats.length)];
  const clear = contrastRatio(coat.base, line) >= 1.6;
  return {
    ...coat,
    eye: near(look, 62, 0.84),
    pink: look.single ? lerpColor(pale, ink, 0.3) : near(look, 352, 0.66),
    line: clear ? line : lerpColor(ink, pale, 0.52),
    shade: clear ? withAlpha(line, 0.36) : withAlpha(pale, 0.22),
  };
}

function catSit(pen: Pen, fur: Fur, mood: CatMood, push = false) {
  furLimb(pen, fur, [[0.22, -0.08], [0.5, -0.03], [0.68, -0.14], [0.6, -0.3]], [0.06, 0.06, 0.055, 0.03], true);
  pelt(pen, fur, [[0, -0.74], [0.18, -0.64], [0.28, -0.4], [0.35, -0.12], [0.26, 0], [-0.26, 0], [-0.35, -0.12], [-0.28, -0.4], [-0.18, -0.64]], [-0.36, -0.76, 0.36, 0.02], false, () => {
    if (fur.belly !== fur.base) pen.disc(fur.belly, 0, -0.42, 0.13, 0.24);
  });
  for (const s of [-1, 1]) {
    pen.curve(fur.line, 0.012, [[s * 0.2, -0.27], [s * 0.31, -0.18], [s * 0.3, -0.05]]);
    paw(pen, fur, s * 0.25, -0.035, 0.05);
  }
  if (push) {
    furLimb(pen, fur, [[0.06, -0.44], [0.07, -0.24], [0.06, -0.06]], [0.07, 0.056, 0.052]);
    paw(pen, fur, 0.05, -0.035);
    furLimb(pen, fur, [[-0.12, -0.56], [-0.34, -0.5], [-0.52, -0.6]], [0.075, 0.06, 0.055]);
    paw(pen, fur, -0.54, -0.61, 0.058, 3.4);
  } else for (const s of [-1, 1]) {
    furLimb(pen, fur, [[s * 0.09, -0.46], [s * 0.085, -0.24], [s * 0.075, -0.06]], [0.066, 0.056, 0.052]);
    paw(pen, fur, s * 0.07 - 0.01, -0.035);
  }
  headAt(pen, fur, push ? -0.03 : 0, -0.84, 0.215, mood, push ? -0.12 : 0, push ? [-0.9, 0.4] : [0, 0]);
}

function catWalk(pen: Pen, fur: Fur, mood: CatMood) {
  furLimb(pen, fur, [[-0.5, -0.56], [-0.72, -0.68], [-0.77, -0.92], [-0.62, -1.04]], [0.05, 0.05, 0.048, 0.03], true);
  furLimb(pen, fur, [[-0.28, -0.4], [-0.24, -0.2], [-0.14, -0.04]], [0.1, 0.062, 0.05], false, true);
  furLimb(pen, fur, [[0.26, -0.4], [0.36, -0.24], [0.5, -0.12]], [0.085, 0.06, 0.05], false, true);
  pelt(pen, fur, [[-0.53, -0.44], [-0.49, -0.62], [-0.28, -0.69], [0.08, -0.65], [0.36, -0.71], [0.48, -0.55], [0.42, -0.33], [0.14, -0.26], [-0.2, -0.26], [-0.46, -0.3]], [-0.54, -0.72, 0.5, -0.24], true, () => {
    if (fur.belly !== fur.base) pen.disc(fur.belly, 0.05, -0.25, 0.36, 0.08);
  });
  furLimb(pen, fur, [[-0.4, -0.42], [-0.5, -0.22], [-0.46, -0.05]], [0.13, 0.07, 0.054]);
  paw(pen, fur, -0.44, -0.04);
  furLimb(pen, fur, [[0.35, -0.46], [0.28, -0.22], [0.2, -0.05]], [0.1, 0.065, 0.054]);
  paw(pen, fur, 0.22, -0.04);
  headAt(pen, fur, 0.52, -0.8, 0.215, mood, 0.05, [0.6, 0.4]);
}

function catSleep(pen: Pen, fur: Fur) {
  pelt(pen, fur, [[-0.7, -0.08], [-0.68, -0.3], [-0.42, -0.5], [-0.02, -0.54], [0.34, -0.44], [0.54, -0.2], [0.5, 0], [-0.54, 0]], [-0.7, -0.55, 0.56, 0.02], true);
  pen.curve(fur.line, 0.013, [[-0.2, -0.3], [-0.42, -0.34], [-0.55, -0.16], [-0.4, -0.02]]);
  furLimb(pen, fur, [[-0.62, -0.12], [-0.54, -0.02], [-0.2, 0], [0.14, -0.03]], [0.06, 0.066, 0.06, 0.036], true);
  furLimb(pen, fur, [[0.2, -0.14], [0.4, -0.03], [0.7, -0.03]], [0.07, 0.058, 0.052]);
  paw(pen, fur, 0.74, -0.03);
  headAt(pen, fur, 0.47, -0.24, 0.215, 'sleep', 0.16);
}

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.03,
    /** Draws everything in this one colour, as a shadow */
    readonly mono?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, mono } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, mono));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, mono } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !mono) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = mono ?? color;
    ctx.fill();
  }
  box(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string | CanvasGradient, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, mono } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string, more: number) => {
      ctx.fillStyle = fill;
      ctx.beginPath();
      spots.forEach(([x, y, w], i) => ctx.lineTo(x + Math.sin(heading[i]) * (w + more), y - Math.cos(heading[i]) * (w + more)));
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1 + more, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * (w + more), y + Math.cos(heading[i]) * (w + more));
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0 + more, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
      ctx.fill();
    };
    if (rim > 0 && !mono) paint(deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
    paint(mono ?? color, 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: (ctx: Ctx) => void) {
    const { ctx } = this;
    ctx.strokeStyle = this.mono ?? color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  /** Ornament inside an outline */
  clip(trace: (ctx: Ctx) => void, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

// ── The guests of the house. They stand or kneel on y = 0 and look to the right. ─────────

interface Act {
  /** For a kneeling guest */
  sit?: boolean;
  neck?: Dot;
  /** The far one first */
  hands: readonly [Dot, Dot];
  face?: -1 | 0 | 1;
  nod?: number;
  mood?: Mood;
  held?: Extras['held'];
  /** Drawn instead of the head, with a radius of one */
  head?: (pen: Pen) => void;
  /** Something on the head */
  top?: (pen: Pen) => void;
}

/** A guest in a long robe with wide sleeves, one unit tall */
function guest(pen: Pen, wear: Wear, act: Act) {
  const { look } = pen;
  const { sit = false, hands, face = 1, nod = 0, mood = 'smile', held, head, top } = act;
  const robe = wear.top;
  const hip: Dot = sit ? [-0.03, -0.16] : [0, -0.46];
  const neck = act.neck ?? (sit ? [0.03, -0.53] : [0.02, -0.82]);
  const lean = Math.atan2(neck[0] - hip[0], hip[1] - neck[1]);
  const on = (along: number, across: number): Dot => {
    const [x, y] = between(hip, neck, along);
    return [x + Math.cos(lean) * across, y + Math.sin(lean) * across];
  };
  const sleeve = (i: 0 | 1) => {
    const from = on(0.82, face === 0 ? (i ? 0.08 : -0.08) : i ? -0.01 : 0.03);
    const hand = hands[i];
    const joint = elbow(from, hand, 0.18, 0.17, face === 0 ? (i ? -1 : 1) : 1);
    const wrist = between(joint, hand, 0.72);
    const tone = i ? robe : deep(look, robe, 0.16);
    const inner = i ? wear.trim : deep(look, wear.trim, 0.16);
    pen.limb(wear.skin, [joint, hand], [0.03, 0.022]);
    pen.blob(inner, [[wrist[0] + 0.012, wrist[1] - 0.045], [wrist[0] + 0.03, wrist[1] + 0.06], [wrist[0] - 0.01, wrist[1] + 0.15], [joint[0], joint[1] + 0.1]]);
    pen.blob(tone, [[from[0] - 0.04, from[1] - 0.05], [joint[0] * 0.6 + from[0] * 0.4, mix(from[1], joint[1], 0.6) - 0.055], [joint[0], joint[1] - 0.05], [wrist[0], wrist[1] - 0.05], [wrist[0] + 0.012, wrist[1] + 0.06], [wrist[0] - 0.025, wrist[1] + 0.14], [mix(joint[0], wrist[0], 0.3), Math.max(joint[1], wrist[1]) + 0.12], [mix(from[0], joint[0], 0.4), mix(from[1], joint[1], 0.5) + 0.07]]);
    pen.ball(wear.skin, hand[0], hand[1], 0.034, 0.032);
    const thing = held?.[i];
    if (thing) pen.at(hand[0], hand[1], 1, thing);
  };
  sleeve(0);
  if (sit) pen.blob(robe, [[-0.24, -0.02], [-0.21, -0.16], [-0.1, -0.27], [0.08, -0.25], [0.26, -0.17], [0.33, -0.06], [0.28, 0], [-0.18, 0]]);
  else {
    for (const x of [-0.06, 0.08]) pen.ball(wear.shoe, x + 0.025, -0.018, 0.055, 0.024);
    pen.blob(robe, [[-0.1, -0.52], [0.1, -0.52], [0.145, -0.28], [0.16, -0.05], [0.02, -0.03], [-0.13, -0.05], [-0.145, -0.28]]);
    pen.curve(deep(look, robe, 0.3), 0.012, [[0.05, -0.36], [0.07, -0.2], [0.04, -0.05]]);
  }
  pen.limb(robe, [hip, on(0.5, 0), on(0.93, 0)], sit ? [0.125, 0.115, 0.055] : [0.1, 0.105, 0.055]);
  if (sit) pen.disc(robe, -0.03, -0.14, 0.13, 0.09);
  pen.limb(wear.trim, [on(0.12, -0.115), on(0.12, 0), on(0.12, 0.115)], [0.05, 0.054, 0.05]);
  pen.limb(wear.skin, [on(0.9, 0), on(1.06, 0)], [0.034, 0.034]);
  pen.curve(look.pale, 0.026, [on(0.96, -0.045), on(0.8, face === 0 ? 0 : 0.03), on(0.62, 0.07)]);
  if (face === 0) pen.curve(look.pale, 0.026, [on(0.96, 0.045), on(0.8, 0)]);
  const tilt = lean * 0.8 + nod;
  const r = wear.child ? 0.135 : 0.114;
  pen.at(neck[0] + Math.sin(tilt) * r, neck[1] - Math.cos(tilt) * r, r, (h) => {
    if (head) head(h);
    else {
      // A nose, or nobody would know which way a shadow looks
      if (face !== 0) h.blob(wear.skin, [[0.84, -0.1], [1.2, 0.14], [1.14, 0.26], [0.86, 0.3]]);
      drawHead(h, wear, face, mood);
      if (face !== 0) h.disc(wear.skin, 0.92, 0.16, 0.14, 0.12);
    }
    top?.(h);
  }, tilt, false, 0.12);
  sleeve(1);
}

// ── What is in the rooms ─────────

interface Room {
  pen: Pen;
  look: Look;
  /** True in the open door, false on the paper */
  real: boolean;
  who: readonly Wear[];
  fur: Fur;
}
const bowl = (pen: Pen, color: string, x: number, y: number, w: number, h: number) => pen.form(color, (c) => {
  c.moveTo(x - w, y - h);
  c.lineTo(x + w, y - h);
  c.quadraticCurveTo(x + w * 0.9, y - h * 0.15, x + w * 0.35, y);
  c.lineTo(x - w * 0.35, y);
  c.quadraticCurveTo(x - w * 0.9, y - h * 0.15, x - w, y - h);
});
const steam = (pen: Pen, color: string, x: number, y: number, size: number) => {
  for (const s of [-1, 0, 1]) pen.limb(color, [[x + s * size * 0.5, y - Math.abs(s) * size * 0.2], [x + s * size * 0.5 + size * 0.16, y - size * 0.6], [x + s * size * 0.5 - size * 0.12, y - size * 1.2], [x + s * size * 0.5 + size * 0.1, y - size * 1.7]], [0.004, size * 0.06, size * 0.05, 0.003], 0);
};
function lowTable({ pen, look }: Room, w: number) {
  const wood = lerpColor(near(look, 22, 0.38), look.ink, 0.15);
  for (const s of [-1, 1]) pen.box(wood, s * (w - 0.05) - 0.02, -0.14, 0.04, 0.14);
  pen.box(wood, -w, -0.165, w * 2, 0.036, 0.01);
}
/** A lamp of paper that stands on the floor */
function floorLamp({ pen, look }: Room, x: number, size = 1) {
  const wood = lerpColor(near(look, 22, 0.36), look.ink, 0.2);
  pen.at(x, 0, size, (p) => {
    if (!p.mono) p.disc(withAlpha(near(look, 46, 0.92), 0.5), 0, -0.2, 0.26, 0.26);
    p.box(look.pale, -0.075, -0.32, 0.15, 0.24, 0.01);
    for (const s of [-1, 1]) p.line(wood, 0.018, [s * 0.08, -0.35], [s * 0.08, 0]);
    for (const y of [-0.32, -0.2, -0.08]) p.line(wood, 0.014, [-0.08, y], [0.08, y]);
  });
}
const teapot = (pen: Pen, look: Look, color: string) => {
  pen.stroke(deep(look, color, 0.4), 0.026, (c) => {
    c.moveTo(-0.13, -0.24);
    c.bezierCurveTo(-0.13, -0.44, 0.13, -0.44, 0.13, -0.24);
  });
  pen.blob(color, [[0.14, -0.13], [0.23, -0.17], [0.27, -0.27], [0.31, -0.26], [0.28, -0.13], [0.15, -0.05]]);
  pen.ball(color, 0, -0.13, 0.19, 0.13);
  pen.ball(light(look, color, 0.25), 0, -0.235, 0.11, 0.026);
  pen.ball(color, 0, -0.27, 0.026);
  for (const k of [-1, 0, 1]) pen.disc(light(look, color, 0.5), k * 0.08, -0.12 + Math.abs(k) * 0.015, 0.022);
};
const mouse = (pen: Pen, look: Look, up: boolean) => {
  const fur = lerpColor(look.ink, look.pale, 0.58);
  pen.curve(deep(look, fur, 0.3), 0.022, [[-0.12, -0.05], [-0.26, -0.03], [-0.3, -0.14]]);
  for (const x of [-0.05, 0.06]) pen.limb(fur, [[x, -0.08], [x + 0.03, -0.015]], [0.03, 0.018]);
  pen.blob(fur, [[-0.13, -0.05], [-0.1, -0.18], [0.02, -0.26], [0.1, -0.18], [0.08, -0.04]]);
  if (up) for (const x of [-0.06, 0.1]) pen.limb(fur, [[x * 0.5, -0.18], [x * 1.2, -0.3], [x, -0.4]], [0.024, 0.018, 0.016]);
  pen.at(0.07, -0.27, 0.085, (h) => {
    for (const s of [-0.7, 0.3]) h.ball(near(look, 352, 0.7), s, -0.85, 0.55);
    h.blob(fur, [[-0.9, 0], [-0.4, -0.85], [0.5, -0.7], [1.55, 0.2], [0.5, 0.75], [-0.6, 0.7]]);
    h.disc(look.ink, 0.45, -0.1, 0.14, 0.18);
    h.disc(near(look, 352, 0.56), 1.5, 0.18, 0.18);
  }, 0, false, 0.14);
};
/** Folded paper bird, flying to the right */
const paperCrane = (pen: Pen, color: string, look: Look) => {
  const dark = deep(look, color, 0.22);
  pen.poly(dark, [[-0.06, 0.02], [0.04, -0.4], [0.16, 0.03]]);
  pen.poly(color, [[-0.1, 0.05], [-0.44, -0.12], [-0.02, -0.06]]);
  pen.poly(color, [[0.1, 0.04], [0.36, -0.26], [0.5, -0.17], [0.38, -0.19], [0.2, 0.06]]);
  pen.poly(light(look, color, 0.3), [[-0.14, 0.05], [0.04, 0.16], [0.22, 0.05], [0.04, -0.03]]);
  pen.poly(light(look, color, 0.2), [[-0.12, 0.05], [-0.2, -0.42], [0.18, 0.05]]);
};

interface Scene {
  /** Which of the three doors tells the truth */
  door: 0 | 1 | 2;
  draw: (room: Room) => void;
}
const SCENES: readonly Scene[] = [
  { // A feast
    door: 1,
    draw: (room) => {
      const { pen, look, who } = room;
      pen.at(0.02, 0, 0.78, (p) => guest(p, { ...who[1], style: 2, hat: 'none' }, { sit: true, face: 0, mood: 'laugh', hands: [[-0.26, -0.66], [0.27, -0.7]], held: [
        (h) => bowl(h, near(look, 4, 0.46), -0.02, -0.01, 0.07, 0.07),
        (h) => { for (const k of [-0.02, 0.02]) h.line(near(look, 24, 0.36), 0.014, [k, 0.02], [k * 2.4 + 0.02, -0.2]); },
      ] }));
      lowTable(room, 0.42);
      // Fish, bottle and a tower of bowls
      pen.ball(look.pale, -0.02, -0.178, 0.15, 0.02);
      pen.blob(near(look, 14, 0.62), [[-0.14, -0.2], [-0.02, -0.235], [0.06, -0.205], [0.13, -0.25], [0.12, -0.17], [0.05, -0.19], [-0.06, -0.18]]);
      pen.blob(near(look, 210, 0.5), [[0.21, -0.17], [0.21, -0.25], [0.245, -0.29], [0.24, -0.35], [0.28, -0.35], [0.275, -0.29], [0.31, -0.25], [0.31, -0.17]]);
      for (const k of [0, 1, 2]) bowl(pen, k % 2 ? look.pale : near(look, 4, 0.46), -0.29 + (k % 2) * 0.01, -0.166 - k * 0.05, 0.062, 0.05);
      pen.at(-0.54, 0, 0.8, (p) => guest(p, { ...who[0], hat: 'none' }, { sit: true, mood: 'laugh', hands: [[0.24, -0.3], [0.3, -0.62]], held: [null, (h) => bowl(h, look.pale, 0.02, -0.01, 0.055, 0.055)] }));
      pen.at(0.56, 0, 0.8, (p) => guest(p, { ...who[2], style: 5, hat: 'none', child: true }, { sit: true, nod: -0.5, mood: 'shut', hands: [[0.12, -0.6], [0.16, -0.62]], held: [null, (h) => h.at(-0.02, -0.12, 1, (b) => bowl(b, near(look, 4, 0.46), 0, 0.06, 0.13, 0.12), -1.9)] }), 0, true);
    },
  },
  { // A fight, or so it seems
    door: 2,
    draw: ({ pen, look, who }) => {
      const pillow = (h: Pen, color: string, turn: number) => h.at(0, -0.1, 1, (p) => {
        p.blob(color, [[-0.23, -0.13], [0, -0.1], [0.23, -0.13], [0.2, 0], [0.23, 0.13], [0, 0.1], [-0.23, 0.13], [-0.2, 0]]);
        for (const k of [-0.1, 0, 0.1]) p.line(light(look, color, 0.5), 0.016, [k, -0.09], [k, 0.09]);
      }, turn);
      pen.at(-0.38, 0, 0.66, (p) => guest(p, { ...who[0], child: true, style: 5, hat: 'none' }, { neck: [0.1, -0.8], mood: 'laugh', hands: [[0.26, -1], [0.18, -1.04]], held: [null, (h) => pillow(h, near(look, 210, 0.6), 0.3)] }));
      pen.at(0.42, -0.06, 0.66, (p) => guest(p, { ...who[1], child: true, style: 3, hat: 'none' }, { neck: [0.06, -0.8], mood: 'laugh', hands: [[0.3, -0.86], [0.24, -0.94]], held: [null, (h) => pillow(h, near(look, 4, 0.56), -0.5)] }), 0, true);
      // It has already burst
      for (let i = 0; i < 13; i++) {
        const [x, y] = [-0.3 + wrap(i * 0.382, 1) * 0.92, -0.72 + wrap(i * 0.618, 1) * 0.66];
        pen.at(x, y, 0.05, (p) => {
          p.blob(look.pale, [[-1, 0.1], [0, -0.4], [1, -0.1], [0, 0.34]], 0.16);
          p.line(lerpColor(look.ink, look.pale, 0.6), 0.1, [-1.3, 0.16], [0.6, -0.06]);
        }, i * 1.3);
      }
    },
  },
  { // The guest in the long coat
    door: 2,
    draw: ({ pen, look, who }) => {
      const red = lerpColor(near(look, 14, 0.56), near(look, 34, 0.62), 0.4);
      pen.at(-0.4, 0, 0.82, (p) => guest(p, { ...who[0], hat: 'none', style: 2 }, { sit: true, neck: [0.2, -0.42], nod: 0.25, mood: 'shut', hands: [[0.4, -0.05], [0.34, -0.04]] }));
      pen.at(0.38, 0, 0.7, (p) => {
        // What the coat does not hide
        p.limb(red, [[-0.06, -0.24], [-0.28, -0.14], [-0.44, -0.34], [-0.36, -0.58]], [0.05, 0.1, 0.12, 0.02]);
        p.blob(look.pale, [[-0.36, -0.6], [-0.3, -0.48], [-0.36, -0.42], [-0.42, -0.47], [-0.5, -0.4], [-0.47, -0.52]], 0);
        guest(p, { ...who[1], skin: red, trim: look.pale }, { neck: [0.05, -0.82], hands: [[0.2, -0.42], [0.18, -0.4]], held: [(h) => {
          h.stroke(look.ink, 0.02, (c) => c.arc(0, 0.03, 0.05, Math.PI, 0));
          h.box(near(look, 24, 0.44), -0.13, 0.05, 0.26, 0.19, 0.02);
          for (const k of [-0.07, 0.07]) h.flat(near(look, 44, 0.7), k - 0.012, 0.05, 0.024, 0.19);
        }, null], head: (h) => {
          for (const x of [-0.72, 0.12]) h.poly(red, [[x - 0.32, -0.62], [x - 0.04, -1.62], [x + 0.36, -0.7]]);
          h.blob(red, [[-0.95, 0], [-0.7, -0.75], [0.1, -0.92], [0.7, -0.5], [1.75, 0.34], [1.6, 0.52], [0.6, 0.72], [-0.3, 0.86]]);
          h.blob(look.pale, [[0.2, 0.3], [1, 0.26], [1.72, 0.38], [1.55, 0.5], [0.6, 0.7], [-0.1, 0.8]], 0);
          h.disc(look.ink, 1.7, 0.34, 0.16, 0.13);
          h.arc(look.ink, 0.11, 0.42, -0.02, 0.18, 0.1, Math.PI - 0.1);
          h.at(-0.3, -0.36, 1, (hat) => {
            hat.box(who[1].low, -0.55, -0.98, 1.24, 0.74, [0.3, 0.3, 0, 0]);
            hat.ball(who[1].low, 0.06, -0.26, 1.16, 0.15);
          }, -0.12);
        } });
      }, 0, true);
    },
  },
  { // As big as a tiger
    door: 0,
    draw: (room) => {
      const { pen, look, real, fur } = room;
      if (real) {
        floorLamp(room, -0.62, 0.9);
        pen.at(-0.4, 0, 0.27, (p) => catWalk(p, fur, 'happy'));
        return;
      }
      floorLamp(room, -0.64, 0.5);
      pen.at(0.06, 0, 0.8, (p) => {
        catWalk(p, { ...fur, kind: 'plain' }, 'keen');
        // The hair stands up, and there are whiskers like wires
        for (let i = 0; i < 9; i++) p.poly(look.ink, [[-0.44 + i * 0.1, -0.62], [-0.44 + i * 0.1, -0.76 + (i % 2) * 0.02], [-0.36 + i * 0.1, -0.62]]);
        for (const k of [-0.05, 0.02, 0.09]) p.line(look.ink, 0.012, [0.6, -0.76 + k], [0.95, -0.8 + k * 2.4]);
      });
    },
  },
  { // Somebody practises a bow
    door: 2,
    draw: ({ pen, look, who }) => {
      pen.at(-0.34, 0, 0.7, (p) => guest(p, { ...who[0], hat: 'none', style: 7 }, { neck: [0.32, -0.64], nod: 0.5, mood: 'shut', hands: [[0.22, -0.36], [0.17, -0.36]] }));
      // In front of a robe and a hat on a stand
      pen.at(0.42, 0, 0.72, (p) => {
        const wood = near(look, 24, 0.36);
        p.line(wood, 0.03, [0, 0], [0, -1]);
        p.line(wood, 0.03, [-0.14, 0], [0.14, 0]);
        p.blob(who[1].top, [[0, -0.86], [0.24, -0.82], [0.44, -0.66], [0.42, -0.34], [0.26, -0.4], [0.18, -0.52], [0.2, -0.14], [-0.2, -0.14], [-0.18, -0.52], [-0.26, -0.4], [-0.42, -0.34], [-0.44, -0.66], [-0.24, -0.82]]);
        for (const [x, y] of [[-0.3, -0.62], [0.3, -0.62], [-0.08, -0.28], [0.1, -0.36], [0.02, -0.6]]) for (let i = 0; i < 5; i++) p.disc(who[1].trim, ...polar(0.03, (i / 5) * TAU, x, y), 0.02);
        p.curve(look.pale, 0.03, [[-0.08, -0.86], [0, -0.68], [0.08, -0.86]]);
        p.ball(near(look, 44, 0.72), 0, -0.95, 0.24, 0.045);
        p.blob(near(look, 44, 0.72), [[-0.12, -0.96], [-0.08, -1.07], [0.08, -1.07], [0.12, -0.96]]);
      });
    },
  },
  { // Tea goes by on its own
    door: 1,
    draw: ({ pen, look, real }) => {
      const pot = near(look, 190, 0.5);
      if (real) {
        pen.at(-0.14, 0, 0.5, (p) => mouse(p, look, true));
        pen.at(0.13, 0, 0.5, (p) => mouse(p, look, true));
      } else for (const x of [-0.13, -0.05, 0.08, 0.17]) pen.limb(look.ink, [[x, -0.2], [x + 0.02, -0.08], [x, 0]], [0.012, 0.01, 0.014]);
      pen.at(0, -0.18, 0.98, (p) => {
        teapot(p, look, pot);
        steam(p, light(look, pot, 0.7), 0.33, -0.3, 0.12);
      });
      // The cups keep their distance
      for (const [k, x] of [-0.34, -0.5, -0.66].entries()) {
        for (const s of [-1, 1]) pen.limb(look.ink, [[x + s * 0.025, -0.1], [x + s * 0.03 + 0.01 * (k % 2), 0]], [0.009, 0.01]);
        bowl(pen, light(look, pot, 0.45), x, -0.08 - (k % 2) * 0.03, 0.055, 0.075);
      }
      pen.at(0.56, 0, 0.62, (p) => bowl(p, near(look, 4, 0.46), 0, 0, 0.13, 0.14));
    },
  },
  { // Something with six arms
    door: 1,
    draw: ({ pen, look, real, who }) => {
      const fan = (color: string, turn: number) => (h: Pen) => h.at(0, 0, 1, (p) => {
        for (let i = 0; i < 6; i++) p.poly(i % 2 ? light(look, color, 0.5) : color, [[0, 0], polar(0.2, -2.2 + i * 0.22), polar(0.2, -1.98 + i * 0.22)], 0.012);
      }, turn);
      const arms: readonly (readonly [Dot, Dot])[] = [[[-0.24, -0.98], [0.24, -0.98]], [[-0.36, -0.74], [0.36, -0.74]], [[-0.34, -0.5], [0.34, -0.5]]];
      arms.forEach((hands, i) => pen.at(real ? [-0.12, 0.1, 0][i] : 0, 0, 0.66, (p) => guest(p, { ...who[i], hat: 'none', style: [2, 4, 7][i] }, {
        face: 0,
        mood: i === 2 ? 'laugh' : 'smile',
        neck: real && i < 2 ? [i ? 0.02 : -0.05, -0.93] : [0, -0.82],
        hands,
        held: [fan(near(look, 4, 0.5), -0.9 + i * 0.1), fan(near(look, 4, 0.5), 0.9 - i * 0.1)],
      })));
      pen.at(-0.55, 0, 0.6, (p) => p.ball(near(look, 4, 0.46), 0, -0.16, 0.13, 0.16));
      pen.box(near(look, 24, 0.4), 0.46, -0.16, 0.2, 0.16, 0.01);
    },
  },
  { // A duel in the kitchen
    door: 0,
    draw: ({ pen, look, who }) => {
      const white = lerpColor(look.pale, near(look, 60, 0.9), 0.2);
      const green = near(look, 120, 0.42);
      pen.at(-0.44, 0, 0.68, (p) => guest(p, { ...who[0], hat: 'baker', hatColor: look.pale }, { neck: [0.1, -0.8], mood: 'open', hands: [[0.32, -0.66], [0.26, -0.6]], held: [(h) => h.at(0, 0, 1, (r) => {
        r.limb(white, [[-0.12, 0], [0.18, 0], [0.5, 0]], [0.062, 0.058, 0.008]);
        for (const k of [-0.5, 0, 0.5]) r.limb(green, [[-0.14, 0], [-0.24, k * 0.14], [-0.32, k * 0.3]], [0.014, 0.034, 0.008]);
      }, -0.7), null] }));
      pen.at(0.46, 0, 0.68, (p) => guest(p, { ...who[1], hat: 'baker', hatColor: look.pale }, { neck: [0.1, -0.8], mood: 'open', hands: [[0.32, -0.72], [0.26, -0.66]], held: [(h) => h.at(0, 0, 1, (r) => {
        r.limb(white, [[-0.12, 0], [0.2, 0]], [0.036, 0.032]);
        for (const k of [-1, 0, 1]) r.limb(green, [[0.18, k * 0.01], [0.36, k * 0.04], [0.58, k * 0.1]], [0.026, 0.024, 0.006]);
      }, -0.85), null] }), 0, true);
      // Their pot boils over meanwhile
      pen.at(0, 0, 0.6, (p) => {
        p.blob(look.ink, [[-0.17, -0.2], [0.17, -0.2], [0.2, -0.1], [0.1, 0], [-0.1, 0], [-0.2, -0.1]]);
        p.ball(look.ink, 0, -0.21, 0.19, 0.03);
        steam(p, lerpColor(look.ink, look.pale, 0.8), 0, -0.26, 0.16);
      });
    },
  },
  { // A very long nose
    door: 1,
    draw: ({ pen, look, who }) => {
      const orange = near(look, 26, 0.6);
      pen.at(-0.24, 0, 0.86, (p) => guest(p, { ...who[0], hat: 'none', style: 1 }, { sit: true, mood: 'smile', hands: [[0.44, -0.5], [0.4, -0.5]], top: (h) => h.at(0.98, 0.34, 1, (c) => {
        c.limb(orange, [[0, 0], [1.6, -0.1], [4.2, -0.42]], [0.18, 0.3, 0.46]);
        for (const k of [1.2, 2.1, 3]) c.arc(deep(look, orange, 0.3), 0.1, k, -0.1 * k + 0.2, 0.22, -1.4, 0.6);
        for (const k of [-0.6, 0, 0.6]) c.limb(near(look, 120, 0.42), [[4.4, -0.44], [5.2, -0.5 + k * 0.7], [5.8, -0.6 + k * 1.5]], [0.14, 0.24, 0.05]);
      }) }));
      pen.at(0.58, 0, 0.8, (p) => guest(p, { ...who[1], hat: 'none', style: 3 }, { sit: true, neck: [-0.12, -0.5], mood: 'open', hands: [[0.16, -0.72], [0.2, -0.6]] }), 0, true);
    },
  },
  { // Three strings and a singer
    door: 2,
    draw: ({ pen, look, who, fur }) => {
      pen.at(-0.3, 0, 0.88, (p) => guest(p, { ...who[0], hat: 'none', style: 2 }, { sit: true, mood: 'shut', nod: -0.12, hands: [[0.38, -0.56], [0.12, -0.26]], held: [(h) => h.at(-0.26, 0.3, 1, (s) => {
        const wood = near(look, 24, 0.4);
        s.limb(wood, [[0.02, -0.02], [0.5, -0.56]], [0.013, 0.013]);
        for (const k of [0, 1, 2]) s.line(wood, 0.016, [0.4 + k * 0.035, -0.5 - k * 0.04], [0.47 + k * 0.035, -0.45 - k * 0.04]);
        s.at(0, 0, 1, (b) => {
          b.box(light(look, near(look, 46, 0.86), 0.3), -0.1, -0.1, 0.2, 0.2, 0.03);
          b.disc(wood, 0.03, 0, 0.03);
        }, 0.72);
      }), null] }));
      pen.at(0.44, 0, 0.5, (p) => {
        catSit(p, fur, 'happy');
        p.disc(look.ink, 0, -0.72, 0.045, 0.06);
      }, -0.05);
    },
  },
  { // A giant who can reach the beam
    door: 1,
    draw: ({ pen, look, real, who }) => {
      const robe = who[1].top;
      if (real) {
        pen.at(0, 0, 0.52, (p) => guest(p, { ...who[0], hat: 'none', style: 6 }, { mood: 'smile', face: 0, hands: [[-0.17, -0.62], [0.17, -0.62]] }));
        pen.at(0.01, -0.36, 0.42, (p) => {
          for (const s of [-1, 1]) p.limb(who[1].low, [[s * 0.08, -0.3], [s * 0.17, -0.16], [s * 0.16, 0.12]], [0.07, 0.06, 0.04]);
          guest(p, { ...who[1], hat: 'none', style: 4, child: true }, { face: 0, mood: 'laugh', hands: [[-0.3, -0.62], [0.2, -1.02]] });
        });
        // The long robe is open for the evening
        for (const s of [-1, 1]) pen.blob(robe, [[s * 0.12, -0.44], [s * 0.2, -0.3], [s * 0.27, -0.02], [s * 0.15, 0], [s * 0.13, -0.24]]);
      } else {
        pen.blob(robe, [[-0.1, -0.52], [0.1, -0.52], [0.2, -0.36], [0.27, 0], [-0.27, 0], [-0.2, -0.36]]);
        pen.at(0.01, -0.36, 0.42, (p) => guest(p, { ...who[1], hat: 'none', style: 4, child: true }, { face: 0, hands: [[-0.42, -0.5], [0.2, -1.02]] }));
      }
      pen.at(0.15, -0.78, 1, (p) => {
        p.line(look.ink, 0.01, [0, -0.05], [0, 0]);
        p.ball(near(look, 4, 0.52), 0, 0.07, 0.062, 0.075);
        for (const y of [0.04, 0.07, 0.1]) p.curve(deep(look, near(look, 4, 0.52), 0.35), 0.008, [[-0.056, y], [0, y + 0.012], [0.056, y]]);
      });
      // Two who look up
      for (const [s, k] of [[-1, 0], [1, 2]] as const) pen.at(s * 0.52, 0, 0.62, (p) => guest(p, { ...who[k], hat: 'none', style: k ? 5 : 3, child: true }, { nod: -0.4, mood: 'open', hands: [[0.24, -0.62], [0.2, -0.5]] }), 0, s > 0);
    },
  },
  { // A ghost
    door: 0,
    draw: ({ pen, look, real, who }) => {
      const sheet = lerpColor(look.pale, near(look, 210, 0.8), 0.14);
      pen.at(-0.42, 0, 0.74, (p) => {
        for (const x of [-0.07, 0.07]) p.ball(who[0].skin, x + 0.03, -0.02, 0.06, 0.03);
        p.blob(sheet, [[0, -0.98], [0.13, -0.9], [0.16, -0.76], [0.42, -0.78], [0.5, -0.7], [0.44, -0.6], [0.46, -0.44], [0.3, -0.56], [0.22, -0.5], [0.24, -0.06], [0.12, -0.12], [0, -0.05], [-0.1, -0.12], [-0.22, -0.06], [-0.2, -0.5], [-0.17, -0.84]]);
        for (const [a, b] of [[-0.08, -0.1], [0.06, 0.05]]) p.curve(deep(look, sheet, 0.18), 0.014, [[a, -0.6], [b, -0.35], [b - 0.02, -0.16]]);
        p.at(0.02, -0.82, 0.125, (h) => {
          if (real) {
            h.disc(deep(look, sheet, 0.2), 0, 0, 1.06, 1.1);
            h.at(0, 0, 0.86, (f) => drawHead(f, { ...who[0], hat: 'none', style: 0 }, 0, 'laugh'));
          }
        }, 0, false, 0.12);
      });
      pen.at(0.42, 0, 0.7, (p) => guest(p, { ...who[1], hat: 'none', style: 3 }, { neck: [-0.18, -0.76], nod: -0.1, mood: 'open', hands: [[0.12, -1.04], [0.02, -1.08]] }), 0, true);
    },
  },
  { // A quiet bath
    door: 1,
    draw: ({ pen, look }) => {
      const bear = lerpColor(near(look, 24, 0.38), look.ink, 0.1);
      const water = near(look, 200, 0.68);
      steam(pen, light(look, water, 0.5), -0.3, -0.42, 0.16);
      steam(pen, light(look, water, 0.5), 0.3, -0.4, 0.14);
      pen.at(0, -0.46, 1, (p) => {
        p.blob(bear, [[-0.19, 0.16], [-0.17, 0.02], [0, -0.03], [0.17, 0.02], [0.19, 0.16]]);
        for (const s of [-1, 1]) p.ball(bear, s * 0.1, -0.2, 0.045);
        p.ball(bear, 0, -0.1, 0.135, 0.12);
        p.disc(light(look, bear, 0.5), 0, -0.06, 0.06, 0.045);
        p.disc(look.ink, 0, -0.078, 0.022, 0.016);
        for (const s of [-1, 1]) p.arc(look.ink, 0.012, s * 0.06, -0.12, 0.018, 0.1, Math.PI - 0.1);
        // A towel on the head, as it should be
        p.box(look.pale, -0.075, -0.25, 0.15, 0.05, 0.02);
        p.line(near(look, 210, 0.5), 0.01, [-0.04, -0.248], [-0.04, -0.202]);
      });
      const tub = near(look, 30, 0.56);
      pen.form(tub, (c) => {
        c.moveTo(-0.32, -0.36);
        c.lineTo(0.32, -0.36);
        c.lineTo(0.27, 0);
        c.lineTo(-0.27, 0);
        c.closePath();
      });
      for (const x of [-0.18, -0.06, 0.06, 0.18]) pen.line(deep(look, tub, 0.3), 0.01, [x * 1.1, -0.35], [x * 0.94, -0.01]);
      for (const y of [-0.28, -0.08]) pen.flat(near(look, 44, 0.42), -0.31 - y * 0.03, y, 0.6 + (y < -0.2 ? 0.02 : -0.02), 0.03);
      for (const s of [-1, 1]) pen.limb(bear, [[s * 0.2, -0.4], [s * 0.25, -0.37], [s * 0.25, -0.31]], [0.036, 0.04, 0.036]);
      // A duck that waits for its turn, and a pail
      pen.at(0.52, 0, 0.5, (p) => {
        const yellow = near(look, 46, 0.76);
        p.blob(yellow, [[0.2, -0.1], [0.12, 0], [-0.12, 0], [-0.22, -0.14], [-0.3, -0.24], [-0.1, -0.2], [0.06, -0.2]]);
        p.ball(yellow, 0.12, -0.3, 0.1);
        p.poly(near(look, 20, 0.56), [[0.2, -0.33], [0.32, -0.29], [0.2, -0.26]]);
        p.disc(look.ink, 0.15, -0.32, 0.016);
      }, 0, true);
      pen.at(-0.54, 0, 0.5, (p) => {
        p.stroke(look.ink, 0.02, (c) => c.arc(0, -0.2, 0.14, Math.PI, 0));
        p.poly(tub, [[-0.15, -0.2], [0.15, -0.2], [0.12, 0], [-0.12, 0]]);
      });
    },
  },
  { // A bird that fills the room
    door: 2,
    draw: (room) => {
      const { pen, look, real, who } = room;
      if (real) floorLamp(room, 0.64, 0.9);
      pen.at(0.4, 0, 0.78, (p) => guest(p, { ...who[0], hat: 'none', style: 5, child: true }, { sit: true, mood: 'smile', hands: [[0.24, -0.36], [0.28, -0.42]], held: [null, (h) => {
        if (real) h.at(0.02, -0.06, 0.42, (c) => paperCrane(c, near(look, 4, 0.54), look), 0, true);
      }] }), 0, true);
      if (!real) pen.at(-0.24, -0.3, 0.98, (p) => paperCrane(p, look.ink, look), -0.1, true);
    },
  },
  { // A mountain that breathes
    door: 0,
    draw: ({ pen, look, who, fur }) => {
      [0.4, 0.37, 0.39, 0.34].forEach((w, i) => {
        const color = [near(look, 210, 0.5), near(look, 4, 0.56), near(look, 46, 0.76), near(look, 130, 0.54)][i];
        const [x, y] = [-0.24 + (i % 2) * 0.04, -i * 0.1];
        pen.blob(color, [[x - w, y - 0.05], [x - w * 0.9, y - 0.12], [x, y - 0.115], [x + w * 0.9, y - 0.12], [x + w, y - 0.05], [x + w * 0.9, y], [x, y - 0.005], [x - w * 0.9, y]]);
        for (let k = -3; k < 4; k++) pen.disc(light(look, color, 0.5), x + (k * w) / 4, y - 0.06, 0.016);
      });
      // Somebody sleeps on top, a foot in the air
      pen.limb(who[0].skin, [[0.02, -0.48], [0.13, -0.52], [0.14, -0.64]], [0.03, 0.026, 0.018]);
      pen.blob(who[0].top, [[-0.4, -0.42], [-0.38, -0.52], [-0.18, -0.62], [0.02, -0.55], [0.08, -0.42]]);
      pen.at(-0.46, -0.48, 0.09, (h) => drawHead(h, { ...who[0], hat: 'none', style: 2 }, 0, 'sleep'), -1.3, false, 0.13);
      pen.at(-0.17, -0.6, 0.24, (p) => catSleep(p, fur));
      pen.at(0.46, 0, 0.72, (p) => guest(p, { ...who[1], hat: 'none', style: 1 }, { neck: [0.06, -0.82], nod: 0.1, mood: 'smile', hands: [[0.14, -0.86], [0.2, -0.5]] }), 0, true);
    },
  },
];

// ── The doors. A door is one unit high and `DOOR` wide. ─────────

const DOOR = 0.47;
const SILL = -0.2;
/** Bars of thin wood: upright ones and crosswise ones as places from 0 to 1 */
const LATTICES: readonly ((bar: (a: Dot, b: Dot) => void) => void)[] = [
  (bar) => {
    for (const x of [1 / 3, 2 / 3]) bar([x, 0], [x, 1]);
    for (const y of [1 / 4, 2 / 4, 3 / 4]) bar([0, y], [1, y]);
  },
  (bar) => {
    bar([0.5, 0], [0.5, 1]);
    for (const y of [0.1, 0.17, 0.24, 0.76, 0.83, 0.9]) bar([0, y], [1, y]);
  },
  (bar) => {
    for (const x of [0.12, 0.22, 0.32, 0.68, 0.78, 0.88]) bar([x, 0], [x, 1]);
    for (const y of [0.12, 0.88]) bar([0, y], [1, y]);
  },
  (bar) => {
    bar([0.5, 0], [0.5, 0.3]);
    bar([0, 0.3], [1, 0.3]);
    bar([0.25, 0.3], [0.25, 1]);
    bar([0.75, 0.3], [0.75, 1]);
    bar([0, 0.65], [0.25, 0.65]);
    bar([0.75, 0.65], [1, 0.65]);
  },
  (bar) => {
    for (const k of [0.25, 0.5, 0.75]) {
      bar([k, 0], [0, k * 0.72]);
      bar([k, 0], [1, (1 - k) * 0.72]);
    }
    bar([0, 0.36], [1, 0.36]);
    bar([0, 0.86], [1, 0.86]);
  },
  (bar) => {
    for (const y of [1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6]) bar([0, y], [1, y]);
    for (const x of [0.16, 0.84]) bar([x, 0], [x, 1]);
  },
];

/** Paintings for the lower panel, on a field from (0, 0) to (w, -h) */
type Painting = (pen: Pen, look: Look, ground: string, w: number, h: number, k: number) => void;
const PAINTINGS: readonly Painting[] = [
  (pen, look, ground, w, h) => { // Waves
    const pale = light(look, ground, 0.6);
    for (let j = 2; j >= 0; j--) for (let i = -1; i <= 6; i++) for (const r of [1, 0.66, 0.32]) pen.disc(r === 0.66 ? ground : pale, (i + (j % 2) * 0.5) * w * 0.2, -j * h * 0.27 + h * 0.1, w * 0.105 * r, h * 0.4 * r);
  },
  (pen, look, ground, w, h) => { // Pines
    const trunk = near(look, 24, 0.34);
    pen.limb(trunk, [[w * 0.1, 0.02], [w * 0.34, -h * 0.4], [w * 0.64, -h * 0.5], [w * 0.92, -h * 0.84]], [0.016, 0.013, 0.01, 0.006], 0);
    for (const [x, y, r] of [[0.28, 0.56, 0.17], [0.62, 0.7, 0.2], [0.86, 0.42, 0.15], [0.46, 0.24, 0.14]]) for (const k of [-0.6, 0.6, 0]) pen.disc(contrastRatio(near(look, 130, 0.46), ground) > 1.5 ? near(look, 130, 0.46) : light(look, ground, 0.5), w * (x + k * r), -h * (y + (k ? 0 : 0.1)), w * r * 0.62, h * 0.12);
  },
  (pen, look, ground, w, h) => { // A branch of plum
    pen.limb(deep(look, ground, 0.6), [[-0.02, -h * 0.16], [w * 0.36, -h * 0.4], [w * 0.62, -h * 0.34], [w, -h * 0.8]], [0.014, 0.011, 0.008, 0.005], 0);
    const flower = distinct(ground, [near(look, 350, 0.7), look.pale], 90);
    for (const [x, y] of [[0.22, 0.56], [0.48, 0.66], [0.66, 0.2], [0.84, 0.44], [0.36, 0.18]]) {
      for (let i = 0; i < 5; i++) pen.disc(flower, ...polar(0.019, (i / 5) * TAU, w * x, -h * y), 0.015);
      pen.disc(near(look, 46, 0.7), w * x, -h * y, 0.009);
    }
  },
  (pen, look, ground, w, h) => { // Mountains and a sun
    pen.disc(near(look, 8, 0.56), w * 0.72, -h * 0.58, h * 0.24);
    for (const [x, r, by] of [[0.34, 0.4, 0.55], [0.74, 0.3, 0.3], [0.06, 0.24, 0.3]]) pen.facet(light(look, ground, by), [w * (x - r), 0.01], [w * x, -h * r * 1.9], [w * (x + r), 0.01]);
    pen.facet(look.pale, [w * 0.24, -h * 0.57], [w * 0.34, -h * 0.76], [w * 0.44, -h * 0.57], [w * 0.38, -h * 0.62], [w * 0.34, -h * 0.55], [w * 0.29, -h * 0.62]);
  },
  (pen, look, ground, w, h) => { // Fans
    const [a, b] = [light(look, ground, 0.65), distinct(ground, [near(look, 4, 0.5), look.pale], 90)];
    for (const [x, y, turn] of [[0.26, 0.16, -0.2], [0.72, 0.26, 0.3]]) pen.at(w * x, -h * y, h * 0.62, (p) => {
      for (let i = 0; i < 6; i++) p.facet(i % 2 ? a : b, [0, 0], polar(1, -2.5 + i * 0.31), polar(1, -2.19 + i * 0.31));
    }, turn);
  },
  (pen, look, ground, w, h, k) => { // Bamboo
    const stem = light(look, ground, 0.5);
    for (const x of [0.14, 0.42, 0.58, 0.86]) for (let j = 0; j < 4; j++) pen.box(stem, w * x - 0.013, -h * 0.3 * (j + 1) + 0.004, 0.026, h * 0.28, 0.006, 0);
    for (const [x, y, s] of [[0.2, 0.7, 1], [0.5, 0.42, 1], [0.8, 0.76, -1], [0.36, 0.26, -1]]) for (const t of [-0.3, 0.2, 0.7]) pen.at(w * x, -h * y, 0.075, (p) => p.blob(light(look, ground, 0.75), [[0, 0], [0.5, -0.17], [1, 0], [0.5, 0.17]], 0), t + (k % 2) * 0.1, s < 0);
  },
];

/** A pair of shoes on the step */
const shoes = (pen: Pen, look: Look, color: string, kind: number) => {
  for (const x of [-0.045, 0.045]) {
    if (kind === 0) {
      pen.ball(near(look, 40, 0.62), x, 0, 0.034, 0.05);
      pen.line(color, 0.014, [x - 0.022, 0.008], [x, -0.022], [x + 0.022, 0.008]);
    } else if (kind === 1) {
      pen.box(near(look, 26, 0.46), x - 0.034, -0.045, 0.068, 0.09, 0.012);
      pen.line(color, 0.014, [x - 0.024, 0.012], [x, -0.024], [x + 0.024, 0.012]);
    } else {
      pen.ball(color, x, 0, 0.034, 0.052);
      pen.disc(look.ink, x, 0.014, 0.02, 0.028);
    }
  }
};

// scheme-mode: semantic — bg for the evening outside, foregrounds tint paper, robes and panels
export const paperDoorSilhouettes: PatternGenerator = {
  name: 'paper-door-silhouettes',
  displayName: 'Paper Door Silhouettes',
  description:
    'Rows of lit paper doors show only shadows: a fight, a ghost, a cat as big as a tiger, a teapot that walks alone. Here and there a door stands open, and it was a pillow fight all the time.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const doorSize = getParam(options, paramDefs, 'doorSize');
    const shadows = getParam(options, paramDefs, 'shadows');
    const truth = getParam(options, paramDefs, 'truth');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.41 * doorSize, 92 * doorSize);
    const [slideX, slideY, firstScene, firstLattice, firstHue, gapStart, lampStart, sceneStep] = rolls(forkRand(rand), 8);
    const stride = pick([1, 2, 4, 7], sceneStep);
    const cellAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const post = 0.075;
    const bay = DOOR * 3 + post;
    const down = 1.36;
    const [offX, offY] = [(slideX - 0.5) * bay, 0.5 + (slideY - 0.5) * 0.36];
    const colors = look.brights;
    const reach = halfX + 0.1;
    const wood = night ? toned(look, single ? colors[0] : near(look, 22, 0.4), 0.26) : toned(look, single ? colors[0] : near(look, 22, 0.42), 0.36);
    const lath = lerpColor(wood, ink, 0.1);
    const roof = toned(look, lerpColor(bg, colors[wrap(Math.floor(firstHue * 7), colors.length)], 0.5), night ? 0.2 : 0.46);
    const hueAt = (k: number) => colors[wrap(k + Math.floor(firstHue * colors.length), colors.length)];

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const base = offY + row * down;
      const top = base - 1;
      if (top - 0.26 > halfY || base + 0.12 < -halfY) continue;
      const shift = offX + row * bay * 0.4;
      const from = Math.floor((-halfX - shift) / bay) - 1;
      const to = Math.ceil((halfX - shift) / bay) + 1;

      // The step in front of the doors
      pen.box(light(look, wood, 0.24), -reach, base, reach * 2, 0.12, 0, 0.012);
      pen.line(wood, 0.008, [-reach, base + 0.045], [reach, base + 0.045]);
      pen.flat(withAlpha(ink, 0.4), -reach, base + 0.12, reach * 2, 0.05);

      for (let col = from; col <= to; col++) {
        const place = cellAt(row, col);
        const own = rolls(place, 8);
        const wall = toned(look, lerpColor(pale, hueAt(col + row * 2), single ? 0.2 : 0.55), 0.8);
        const who = [0, 1, 2].map(() => wearOf(look, place, wall));
        const x0 = shift + col * bay;
        const left = x0 - DOOR * 1.5;
        const serial = col * stride + row * 5;
        const scene = SCENES[wrap(serial + Math.floor(firstScene * SCENES.length), SCENES.length)];
        const golden = (k: number, start: number) => wrap(k * 0.6180339 + start, 1);
        const lit = golden(col * 2 + row * 3, lampStart) < shadows;
        const open = lit && golden(col + row * 2, gapStart) < truth;
        const lattice = LATTICES[wrap(col + row * 2 + Math.floor(firstLattice * LATTICES.length), LATTICES.length)];
        const paper = lit ? lerpColor(pale, near(look, 46, 0.88), single ? 0.1 : 0.34) : night ? toned(look, lerpColor(pale, colors[0], 0.3), 0.42) : lerpColor(toned(look, lerpColor(pale, near(look, 210, 0.7), 0.4), 0.78), ink, 0.06);
        const shadow = lerpColor(ink, hueAt(col + row), single ? 0.1 : 0.16);

        // The room behind, which only an open door shows
        const slot = left + scene.door * DOOR;
        const floor = base + SILL;
        const fur = furOf(look, Math.floor(own[0] * 4));
        const room = (real: boolean) => pen.at(x0, floor + 0.012, 0.98, (p) => scene.draw({ pen: real ? p : new Pen(ctx, look, p.pixel, p.rim, shadow), look, real, who, fur: real ? fur : { ...fur, shade: shadow } }));
        const paperField = (x: number, w: number) => {
          pen.flat(paper, x, top, w, 1 + SILL);
          if (lit) pen.flat(withAlpha(lerpColor(pale, near(look, 46, 0.94), 0.3), 0.5), x, top + 0.2, w, 0.5);
        };
        paperField(left, DOOR * 3);
        if (lit) pen.clip((c) => c.rect(left, top, DOOR * 3, 1 + SILL), () => room(false));

        // The doors
        const door = (i: number, x: number) => {
          pen.flat(toned(look, hueAt(col + row * 2 + 1), night ? 0.4 : 0.52), x, floor, DOOR, -SILL);
          const ground = toned(look, hueAt(col + row * 2 + 1), night ? 0.4 : 0.52);
          pen.clip((c) => c.rect(x, floor, DOOR, -SILL), () => pen.at(x, base, 1, (p) => PAINTINGS[wrap(col * 5 + row, PAINTINGS.length)](p, look, ground, DOOR, -SILL, i)));
          const bar = (a: Dot, b: Dot) => pen.line(lath, 0.0085, [x + a[0] * DOOR, top + a[1] * (1 + SILL)], [x + b[0] * DOOR, top + b[1] * (1 + SILL)]);
          lattice(bar);
          const edge = 0.028;
          pen.stroke(wood, edge, (c) => c.rect(x + edge / 2, top + edge / 2, DOOR - edge, 1 - edge));
          pen.flat(wood, x, floor - 0.016, DOOR, 0.032);
          pen.line(light(look, wood, 0.3), 0.006, [x + 0.004, top + 0.01], [x + 0.004, base - 0.01]);
          pen.ball(deep(look, wood, 0.4), x + (i === 2 ? 0.055 : DOOR - 0.055), floor + SILL * 0.9, 0.013, 0.034, 0, 0);
        };
        for (const i of [0, 1, 2]) if (!(open && i === scene.door)) door(i, left + i * DOOR);
        if (open) {
          const way = scene.door === 0 ? 1 : scene.door === 2 ? -1 : own[1] < 0.5 ? 1 : -1;
          pen.clip((c) => c.rect(slot, top, DOOR, 1), () => {
            pen.flat(wall, slot, top, DOOR, 1);
            pen.flat(lerpColor(wall, pale, 0.4), slot, top, DOOR, 0.1);
            const straw = toned(look, near(look, 62, 0.7), 0.7);
            pen.flat(straw, slot, floor - 0.04, DOOR, 0.3);
            for (const y of [0.02, 0.1]) pen.line(deep(look, straw, 0.3), 0.007, [slot, floor + y], [slot + DOOR, floor + y]);
            pen.line(deep(look, wall, 0.5), 0.012, [slot, floor - 0.04], [slot + DOOR, floor - 0.04]);
            room(true);
            // The door that was pushed aside throws its shadow into the room
            pen.flat(withAlpha(ink, 0.16), way > 0 ? slot + DOOR - 0.04 : slot, top, 0.04, 1);
          });
          pen.line(deep(look, wood, 0.6), 0.014, [slot, top], [slot, base]);
          pen.line(deep(look, wood, 0.6), 0.014, [slot + DOOR, top], [slot + DOOR, base]);
          // Its frame looks out behind its neighbour
          pen.box(wood, way > 0 ? slot + DOOR - 0.035 : slot, top, 0.035, 1, 0, 0.009);
        }
        // Shoes of those who are in there
        if (lit) for (const k of own[2] < 0.5 ? [0, 1] : [0]) pen.at(slot + DOOR * (0.24 + k * 0.5) + (own[3 + k] - 0.5) * 0.08, base + 0.056, 0.86, (p) => shoes(p, look, who[k].top, Math.floor(own[5 + k] * 3)));

        // The post on the right
        pen.box(wood, left + DOOR * 3, top - 0.02, post, 1.05, 0, 0.012);
        pen.line(light(look, wood, 0.28), 0.01, [left + DOOR * 3 + 0.016, top], [left + DOOR * 3 + 0.016, base]);
      }

      // Beam and eaves
      pen.box(wood, -reach, top - 0.075, reach * 2, 0.075, 0, 0.012);
      pen.line(light(look, wood, 0.3), 0.008, [-reach, top - 0.06], [reach, top - 0.06]);
      const tile = 0.132;
      const eaves = top - 0.075;
      pen.flat(roof, -reach, eaves - 0.17, reach * 2, 0.17);
      pen.flat(withAlpha(ink, 0.3), -reach, top, reach * 2, 0.03);
      const start = Math.floor((-reach - shift) / tile);
      for (let i = start; i * tile + shift < reach + tile; i++) {
        const x = i * tile + shift;
        pen.line(deep(look, roof, 0.34), 0.012, [x, eaves - 0.17], [x, eaves - 0.03]);
        pen.form(light(look, roof, 0.16), (c) => {
          c.moveTo(x + 0.006, eaves - 0.05);
          c.lineTo(x + tile - 0.006, eaves - 0.05);
          c.quadraticCurveTo(x + tile - 0.012, eaves + 0.022, x + tile / 2, eaves + 0.022);
          c.quadraticCurveTo(x + 0.012, eaves + 0.022, x + 0.006, eaves - 0.05);
        }, 0.01);
        pen.disc(deep(look, roof, 0.3), x + tile / 2, eaves - 0.018, 0.017);
      }
      pen.line(deep(look, roof, 0.4), 0.014, [-reach, eaves - 0.17], [reach, eaves - 0.17]);
    }
    ctx.restore();
  },
};
