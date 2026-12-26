import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shedSize', label: 'Shed Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'machineKinds', label: 'Machine Kinds', min: 3, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'lights', label: 'Lights', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.8 }),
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

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.03,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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
    ctx.strokeStyle = color;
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

interface Pose {
  hip: Dot;
  neck: Dot;
  /** The far one first; from the front, the one on the left first */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  /** Looks to the left (-1), to us (0) or to the right (1) */
  face?: -1 | 0 | 1;
  /** Turn of the head */
  nod?: number;
  mood?: Mood;
  /** Stretched toes */
  point?: boolean;
}

interface Extras {
  /** Drawn behind the person; the pen stands at the neck and turns with the back */
  back?: (pen: Pen) => void;
  /** On the chest, before the near arm */
  chest?: (pen: Pen) => void;
  /** On the head, with a radius of one */
  head?: (pen: Pen) => void;
  /** The head of an animal instead of a human one, radius one */
  mask?: { size: number; draw: (pen: Pen) => void };
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

/** Hair and hats behind, face, hair and hats in front. The head has a radius of one. */
function drawHead(pen: Pen, { skin, hair, style, hat, hatColor }: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor'>, face: number, mood: Mood = 'smile', gaze = 0) {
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
  const [cx, gap] = front ? [gaze * 0.24, 0.36] : [0.5, 0.24];
  const cheek = lerpColor(skin, look.single ? look.ink : near(look, 8, 0.5), 0.24);
  for (const side of [-1, 1]) {
    const x = cx + side * gap;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(feature, 0.1, x, mood === 'sleep' ? -0.06 : 0.08, 0.14, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(feature, x, 0, 0.09, 0.125);
    if (front || side < 0) pen.disc(cheek, front ? side * 0.6 + gaze * 0.14 : 0.12, 0.36, mood === 'puff' ? 0.28 : 0.19, mood === 'puff' ? 0.24 : 0.13);
  }
  if (style !== 6 || mood !== 'smile') {
    const [mx, my] = [front ? gaze * 0.24 : 0.54, 0.4];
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

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look, pixel } = pen;
  const { hip, neck, hands, feet, face = 1, nod = 0, mood, point = false } = pose;
  const { skin, top, low, trim, shoe, build, cloth, sleeve } = wear;
  const front = face === 0;
  const way = face < 0 ? -1 : 1;
  const arms = pose.arms ?? (front ? [1, -1] : [way, way]);
  const legs = pose.legs ?? (front ? [1, -1] : [-way, -way]);
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  /** A place on the body: along the back from the neck (0) to the hip (1), and across it */
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const thin = 0.86 + (build - 1) * 0.6;

  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const start = at(0.16, front ? side * 0.074 * build : side * way * 0.026);
    const joint = elbow(start, hands[i], 0.168, 0.162, arms[i]);
    const tone = i || front ? top : deep(look, top, 0.16);
    pen.limb(skin, [start, joint, hands[i]], [0.036 * thin, 0.03 * thin, 0.022 * thin]);
    if (sleeve > 0) pen.limb(tone, sleeve > 0.6 ? [start, joint, between(joint, hands[i], sleeve * 0.82)] : [start, between(start, joint, sleeve * 1.7)], [0.046 * thin, 0.038 * thin, 0.034 * thin]);
    pen.ball(skin, hands[i][0], hands[i][1], 0.031);
    const held = extra.held?.[i];
    if (held) pen.at(hands[i][0], hands[i][1], 1, held);
  };
  const leg = (i: 0 | 1) => {
    const start = at(1, (i ? 1 : -1) * (front ? 0.044 * build : 0.022 * way));
    const ankle = feet[i];
    const knee = elbow(start, ankle, 0.228, 0.222, legs[i]);
    const wide = [0.058 * thin, 0.047 * thin, 0.034 * thin];
    if (wear.legs === 'trousers') pen.limb(i || front ? low : deep(look, low, 0.16), [start, knee, between(knee, ankle, 0.96)], wide);
    else {
      pen.limb(skin, [start, knee, ankle], [0.052 * thin, 0.04 * thin, 0.028 * thin]);
      if (wear.legs === 'shorts') pen.limb(low, [start, between(start, knee, 0.8)], [0.062 * thin, 0.056 * thin]);
    }
    const shin = Math.atan2(ankle[1] - knee[1], ankle[0] - knee[0]);
    const toe = front ? (i ? 1 : -1) : way;
    pen.at(ankle[0], ankle[1], 1, (foot) => {
      if (point) foot.limb(shoe, [[-0.012, 0], [0.085, 0]], [0.03, 0.014]);
      else foot.form(shoe, (c) => {
        c.moveTo(-0.02, -0.036);
        c.lineTo(0.03, -0.036);
        c.lineTo(0.034, 0.08);
        c.quadraticCurveTo(0.012, 0.1, 0, 0.07);
        c.quadraticCurveTo(-0.012, 0.03, -0.024, 0.026);
        c.closePath();
      });
    }, point ? shin : shin + (front ? toe * 0.5 : 0), !point && toe > 0 ? false : !point);
  };

  if (extra.back) pen.at(neck[0], neck[1], 1, extra.back, axis);
  arm(0);
  leg(0);
  leg(1);
  if (wear.legs === 'skirt') {
    // The hem swings with the knees
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.228, 0.222, legs[i]));
    const [a, b] = knees[0][0] < knees[1][0] ? [knees[0], knees[1]] : [knees[1], knees[0]];
    const drop = Math.max(a[1], b[1], hip[1] + 0.1) + 0.02;
    const [x0, x1] = [Math.min(a[0] - 0.05, hip[0] - 0.13 * build), Math.max(b[0] + 0.05, hip[0] + 0.13 * build)];
    const skirt = (c: Ctx) => {
      c.moveTo(...at(0.72, -0.062 * build));
      c.quadraticCurveTo(hip[0] - 0.11 * build, hip[1] + 0.02, x0, drop);
      c.quadraticCurveTo((x0 + x1) / 2, drop + 0.05, x1, drop);
      c.quadraticCurveTo(hip[0] + 0.11 * build, hip[1] + 0.02, ...at(0.72, 0.062 * build));
      c.closePath();
    };
    pen.form(low, skirt);
    if (pixel > 60) pen.clip(skirt, () => pen.stroke(trim, 0.022, (c) => {
      c.moveTo(x0, drop - 0.034);
      c.quadraticCurveTo((x0 + x1) / 2, drop + 0.016, x1, drop - 0.034);
    }));
  }
  pen.limb(skin, [at(0.08, 0), at(-0.16, 0)], [0.034, 0.032]);
  const w = front ? 1 : 0.88;
  const body = [at(0.02, -0.045 * w), at(0.12, -0.094 * build * w), at(0.45, -0.076 * build * w), at(0.78, -0.074 * build ** 1.5 * w), at(1.06, -0.08 * build * w), at(1.14, 0), at(1.06, 0.08 * build * w), at(0.78, 0.074 * build ** 1.5 * w), at(0.45, 0.076 * build * w), at(0.12, 0.094 * build * w), at(0.02, 0.045 * w), at(0.07, 0)];
  const shape = (c: Ctx) => traceSmooth(c, body);
  if (wear.legs === 'trousers' || wear.legs === 'shorts') {
    pen.form(low, shape);
    pen.clip(shape, () => pen.facet(top, at(-0.2, -0.3), at(-0.2, 0.3), at(0.9, 0.3), at(0.9, -0.3)));
  } else pen.form(top, shape);
  if (pixel > 46 && cloth > 0) pen.clip(shape, () => {
    if (cloth === 1) for (const a of [0.2, 0.42, 0.64, 0.86]) pen.line(trim, 0.03, at(a, -0.2), at(a, 0.2));
    if (cloth === 2) for (let i = 0; i < 15; i++) pen.disc(trim, ...at(0.14 + Math.floor(i / 3) * 0.18, ((i % 3) - 1) * 0.062 + (Math.floor(i / 3) % 2) * 0.03), 0.014);
    if (cloth === 3) pen.facet(trim, at(0.3, -0.2), at(0.3, 0.2), at(0.56, 0.2), at(0.56, -0.2));
    if (cloth === 4) for (let i = 0; i < 9; i++) {
      const [a, b] = [0.2 + Math.floor(i / 3) * 0.28, ((i % 3) - 1) * 0.07 + (Math.floor(i / 3) % 2) * 0.035];
      pen.facet(trim, at(a - 0.11, b), at(a, b + 0.03), at(a + 0.11, b), at(a, b - 0.03));
    }
  });
  if (extra.chest) pen.at(neck[0], neck[1], 1, extra.chest, axis);
  const size = extra.mask?.size ?? (wear.child ? 0.128 : 0.106);
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    if (extra.mask) extra.mask.draw(head);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Paints ─────────

/** Named tones. A palette with one colour gets steps between dark and light instead. */
interface Paints {
  red: string;
  orange: string;
  coral: string;
  gold: string;
  lime: string;
  green: string;
  teal: string;
  blue: string;
  plum: string;
  pink: string;
  brown: string;
  wood: string;
  cream: string;
  white: string;
  grey: string;
  line: string;
  /** Strong tones for clothes and paint, next to each other always different */
  gay: readonly string[];
}

function paintsOf(look: Look): Paints {
  const { ink, pale, single } = look;
  const tone = (hue: number, level: number, alone: number) => (single ? lerpColor(ink, pale, alone) : near(look, hue, level));
  const white = single ? pale : lerpColor(pale, '#ffffff', 0.45);
  const [red, gold, blue, green, plum, coral, teal] = [tone(4, 0.5, 0.42), tone(44, 0.72, 0.82), tone(212, 0.4, 0.3), tone(140, 0.46, 0.55), tone(300, 0.42, 0.36), tone(18, 0.66, 0.7), tone(180, 0.56, 0.62)];
  return {
    red,
    orange: tone(22, 0.62, 0.66),
    coral,
    gold,
    lime: tone(80, 0.7, 0.78),
    green,
    teal,
    blue,
    plum,
    pink: tone(350, 0.72, 0.74),
    brown: tone(22, 0.34, 0.3),
    wood: tone(32, 0.56, 0.58),
    cream: single ? lerpColor(ink, pale, 0.92) : lerpColor(near(look, 42, 0.88), pale, 0.5),
    white,
    grey: lerpColor(ink, pale, 0.52),
    line: single ? ink : lerpColor(ink, near(look, 20, 0.2), 0.3),
    gay: [red, gold, blue, coral, green, white, plum, teal],
  };
}

/** Base, mark and second colour of the k-th cloth */
function clothTones({ gay, white, line }: Paints, k: number, shift: number): readonly [string, string, string] {
  const at = (i: number) => gay[wrap(i, gay.length)];
  const base = at(k + shift);
  const mark = distinct(base, [at(k * 3 + shift + 1), at(k + shift + 2), white, line], 100);
  return [base, mark, distinct(mark, [at(k * 5 + shift + 3), white, line], 90)];
}

// ── Animals ─────────

type Beast = 'dog' | 'fox' | 'hare' | 'bear' | 'mouse' | 'owl' | 'squirrel' | 'deer' | 'bird' | 'frog' | 'sheep' | 'goat' | 'pig' | 'cat' | 'otter';
type Feel = 'awake' | 'happy' | 'sleep' | 'open' | 'sad' | 'cross';

interface Fur {
  kind: Beast;
  fur: string;
  /** Muzzle, belly and cheeks */
  soft: string;
  /** Ears, marks, horns */
  dark: string;
}

/** The head of an animal from the front, radius one */
function beastHead(pen: Pen, { kind, fur, soft, dark }: Fur, feel: Feel, { pink, gold, line }: Paints) {
  const { look } = pen;
  const both = (draw: (s: number) => void) => [-1, 1].forEach(draw);
  if (kind === 'hare') both((s) => pen.at(s * 0.36, -0.7, 1, (p) => {
    p.ball(fur, 0, -0.7, 0.26, 0.85);
    p.disc(pink, 0, -0.64, 0.12, 0.6);
  }, s * 0.16));
  else if (kind === 'bear' || kind === 'otter') both((s) => {
    const r = kind === 'bear' ? 0.34 : 0.22;
    pen.ball(fur, s * 0.74, -0.68, r);
    pen.disc(dark, s * 0.74, -0.66, r * 0.55);
  });
  else if (kind === 'mouse') both((s) => {
    pen.ball(fur, s * 0.84, -0.72, 0.56);
    pen.disc(pink, s * 0.84, -0.7, 0.36);
  });
  else if (kind === 'fox' || kind === 'cat') both((s) => {
    pen.poly(fur, [[s * 0.18, -0.72], [s * 0.84, -1.44], [s * 1, -0.2]]);
    pen.facet(kind === 'fox' ? dark : pink, [s * 0.46, -0.84], [s * 0.78, -1.2], [s * 0.84, -0.6]);
  });
  else if (kind === 'squirrel') both((s) => {
    pen.blob(fur, [[s * 0.3, -0.7], [s * 0.62, -1.62], [s * 0.88, -0.5]]);
    pen.limb(dark, [[s * 0.6, -1.3], [s * 0.7, -1.68]], [0.09, 0.02], 0);
  });
  else if (kind === 'deer' || kind === 'goat' || kind === 'sheep') both((s) => {
    pen.at(s * 0.8, -0.34, 1, (p) => {
      p.ball(kind === 'sheep' ? dark : fur, s * 0.4, 0, 0.46, 0.2);
      p.disc(pink, s * 0.42, 0.02, 0.28, 0.09);
    }, s * (kind === 'deer' ? -0.35 : 0.25));
    if (kind === 'goat') pen.limb(dark, [[s * 0.3, -0.8], [s * 0.5, -1.4], [s * 0.86, -1.6]], [0.17, 0.12, 0.03]);
  });
  else if (kind === 'owl') both((s) => pen.poly(fur, [[s * 0.2, -0.8], [s * 0.86, -1.3], [s * 0.96, -0.3]]));
  else if (kind === 'pig') both((s) => pen.poly(dark, [[s * 0.3, -0.8], [s * 0.96, -1.1], [s * 0.86, -0.4]]));
  else if (kind === 'frog') both((s) => pen.ball(fur, s * 0.52, -0.7, 0.36));
  else if (kind === 'bird') for (const [x, y] of [[-0.24, -1.4], [0.04, -1.5], [0.3, -1.36]]) pen.limb(dark, [[0, -0.8], [x, y]], [0.12, 0.05]);

  const narrow = kind === 'deer' || kind === 'goat';
  const skull: Dot[] = narrow
    ? [[0, -0.94], [0.66, -0.74], [0.76, -0.1], [0.56, 0.6], [0.44, 1.08], [0, 1.24], [-0.44, 1.08], [-0.56, 0.6], [-0.76, -0.1], [-0.66, -0.74]]
    : kind === 'fox' || kind === 'mouse'
      ? [[0, -0.86], [0.66, -0.74], [1.02, -0.14], [0.74, 0.46], [0.2, 0.96], [-0.2, 0.96], [-0.74, 0.46], [-1.02, -0.14], [-0.66, -0.74]]
      : kind === 'frog'
        ? [[0, -0.6], [0.8, -0.56], [1.16, 0.1], [0.8, 0.72], [0, 0.88], [-0.8, 0.72], [-1.16, 0.1], [-0.8, -0.56]]
        : [[0, -0.94], [0.66, -0.78], [1, -0.16], [0.94, 0.42], [0.58, 0.84], [0, 0.96], [-0.58, 0.84], [-0.94, 0.42], [-1, -0.16], [-0.66, -0.78]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  const face = kind === 'sheep' ? dark : fur;
  pen.form(face, trace);
  pen.clip(trace, () => {
    if (kind === 'fox') both((s) => pen.blob(soft, [[0, 0.3], [s * 0.5, 0.06], [s * 1.2, 0.2], [s * 0.6, 1.2], [0, 1.2]], 0));
    else if (kind === 'owl') both((s) => pen.disc(soft, s * 0.42, -0.06, 0.52, 0.56));
    else if (kind === 'bird') pen.disc(soft, 0, 0.8, 0.8, 0.6);
    else if (kind === 'frog') pen.disc(soft, 0, 0.9, 0.9, 0.44);
    else if (kind === 'dog') {
      pen.disc(dark, 0.5, -0.24, 0.44, 0.48);
      pen.disc(soft, 0, 0.5, 0.5, 0.5);
      pen.facet(soft, [-0.12, -1], [0.12, -1], [0.24, 0.4], [-0.24, 0.4]);
    } else if (kind === 'squirrel') both((s) => pen.disc(soft, s * 0.34, 0.46, 0.46, 0.38));
    else if (narrow) pen.disc(soft, 0, 0.96, 0.5, 0.42);
    else if (kind !== 'sheep' && kind !== 'pig') pen.disc(soft, 0, 0.44, 0.5, 0.42);
  });
  if (kind === 'sheep') for (const [x, y, r] of [[-0.6, -0.66, 0.34], [-0.22, -0.9, 0.38], [0.24, -0.9, 0.38], [0.62, -0.66, 0.34], [0, -0.62, 0.3]]) pen.ball(fur, x, y, r);
  if (kind === 'dog') both((s) => pen.limb(dark, [[s * 0.66, -0.74], [s * 1.12, -0.42], [s * 1.16, 0.3]], [0.18, 0.28, 0.2]));

  // Eyes
  const mark = distinct(face, [look.ink, look.pale], 90);
  const [ex, ey] = kind === 'frog' ? [0.52, -0.74] : narrow ? [0.4, -0.12] : [0.42, -0.1];
  both((s) => {
    const x = s * ex;
    if (kind === 'owl' && feel !== 'sleep' && feel !== 'happy') {
      pen.ball(gold, x, ey, 0.3, 0.3, 0, 0.06);
      pen.disc(look.ink, x, ey, 0.16);
      pen.disc(look.pale, x - 0.06, ey - 0.07, 0.06);
    } else if (feel === 'happy' || feel === 'sleep') pen.arc(kind === 'owl' ? distinct(soft, [look.ink, look.pale]) : mark, 0.12, x, ey + (feel === 'happy' ? 0.08 : -0.08), 0.19, feel === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, feel === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
    else {
      pen.disc(mark, x, ey, 0.14, 0.18);
      pen.disc(face, x - 0.05, ey - 0.07, 0.05);
    }
    if (feel === 'sad' || feel === 'cross') pen.line(mark, 0.1, [s * (ex - 0.22), ey - (feel === 'sad' ? 0.42 : 0.24)], [s * (ex + 0.2), ey - (feel === 'sad' ? 0.26 : 0.42)]);
    if (kind !== 'owl' && kind !== 'sheep' && !narrow) pen.disc(lerpColor(face, pink, 0.6), s * 0.72, 0.28, 0.16, 0.11);
  });
  // Nose and mouth
  if (kind === 'owl' || kind === 'bird') {
    pen.poly(gold, [[-0.2, 0.08], [0, -0.04], [0.2, 0.08], [0, 0.48]]);
    if (feel === 'open') pen.poly(gold, [[-0.14, 0.5], [0.14, 0.5], [0, 0.72]]);
    return;
  }
  const low = narrow ? 0.86 : kind === 'fox' || kind === 'mouse' ? 0.62 : kind === 'frog' ? 0.1 : 0.3;
  const under = kind === 'sheep' || kind === 'pig' ? face : soft;
  const lip = distinct(under, [line, look.ink, look.pale], 90);
  if (kind === 'pig') {
    pen.ball(pink, 0, 0.3, 0.38, 0.28);
    both((s) => pen.disc(lip, s * 0.13, 0.3, 0.06, 0.09));
  } else if (kind !== 'frog') pen.disc(kind === 'hare' ? pink : lip, 0, low, kind === 'dog' || kind === 'bear' || kind === 'deer' ? 0.23 : 0.16, 0.13);
  const my = kind === 'frog' ? 0.3 : low + (kind === 'pig' ? 0.38 : 0.14);
  if (feel === 'open') {
    pen.disc(look.ink, 0, my + 0.16, 0.2, 0.2);
    pen.disc(pink, 0, my + 0.26, 0.12, 0.09);
  } else if (feel === 'sad' || feel === 'cross') pen.arc(lip, 0.08, 0, my + 0.28, 0.2, Math.PI * 1.15, Math.PI * 1.85);
  else if (kind === 'frog') pen.arc(mark, 0.09, 0, -0.16, 0.72, 0.18 * Math.PI, 0.82 * Math.PI);
  else pen.curve(lip, 0.08, [[-0.26, my + 0.08], [-0.13, my + 0.16], [0, my], [0.13, my + 0.16], [0.26, my + 0.08]]);
  if (kind === 'hare' || kind === 'squirrel' || kind === 'mouse') pen.box(look.pale, -0.1, my + 0.14, 0.2, 0.18, 0.04, 0.04);
  if (kind === 'goat') pen.limb(soft, [[0, 1.16], [0.04, 1.66]], [0.2, 0.03]);
  if (kind === 'cat' || kind === 'mouse' || kind === 'otter') both((s) => {
    for (const k of [-1, 1]) pen.line(lip, 0.035, [s * 0.46, 0.5 + k * 0.07], [s * 1.12, 0.46 + k * 0.17]);
  });
}

/** Fur colours for an animal, taken from the palette */
function furOfKind(look: Look, paints: Paints, kind: Beast, roll: number): Fur {
  const { orange, grey, brown, cream, white, green, blue, wood, pink, line, gold, red, teal } = paints;
  const k = Math.floor(roll * 3);
  const choose = (...list: string[]) => list[k % list.length];
  if (kind === 'fox') return { kind, fur: orange, soft: white, dark: line };
  if (kind === 'frog') return { kind, fur: choose(green, teal), soft: lerpColor(green, white, 0.6), dark: line };
  if (kind === 'sheep') return { kind, fur: white, soft: cream, dark: lerpColor(look.ink, look.pale, 0.24) };
  if (kind === 'pig') return { kind, fur: pink, soft: pink, dark: lerpColor(pink, line, 0.2) };
  if (kind === 'bird') return { kind, fur: choose(blue, red, gold), soft: cream, dark: choose(teal, orange, brown) };
  if (kind === 'owl') return { kind, fur: choose(brown, grey, wood), soft: cream, dark: line };
  if (kind === 'mouse') return { kind, fur: choose(lerpColor(grey, white, 0.2), wood), soft: white, dark: grey };
  if (kind === 'squirrel') return { kind, fur: choose(orange, lerpColor(orange, brown, 0.55), lerpColor(orange, red, 0.4)), soft: cream, dark: brown };
  if (kind === 'dog') return { kind, fur: choose(cream, wood, white), soft: white, dark: choose(brown, brown, line) };
  if (kind === 'hare') return { kind, fur: choose(cream, wood, lerpColor(grey, white, 0.4)), soft: white, dark: brown };
  if (kind === 'goat') return { kind, fur: choose(white, wood, cream), soft: cream, dark: brown };
  return { kind, fur: choose(wood, brown, lerpColor(brown, wood, 0.5)), soft: cream, dark: brown };
}

/** An animal that walks and sits like a person, in clothes */
function dressed(fur: Fur, wear: Wear, feel: Feel, paints: Paints, size = 0.14): readonly [Wear, Extras] {
  return [{ ...wear, skin: fur.kind === 'sheep' ? fur.dark : fur.fur, hair: fur.fur }, { mask: { size, draw: (pen) => beastHead(pen, fur, feel, paints) } }];
}

type Tone3 = readonly [string, string, string];
const MACHINES = 12;

function gear(pen: Pen, color: string, hole: string, x: number, y: number, r: number, teeth: number, turn: number) {
  pen.form(color, (c) => {
    for (let i = 0; i < teeth; i++) {
      const a = turn + (i * TAU) / teeth;
      const step = TAU / teeth;
      for (const [k, far] of [[0, 1], [0.32, 1], [0.44, 1.24], [0.88, 1.24]] as const) c.lineTo(...polar(r * far * 0.86, a + step * k, x, y));
    }
    c.closePath();
  });
  pen.disc(hole, x, y, r * 0.34);
}

function wheel(pen: Pen, rim: string, spoke: string, x: number, y: number, r: number) {
  pen.stroke(spoke, 0.022, (c) => {
    for (let i = 0; i < 4; i++) {
      c.moveTo(...polar(r, (i * Math.PI) / 4, x, y));
      c.lineTo(...polar(-r, (i * Math.PI) / 4, x, y));
    }
  });
  pen.arc(pen.look.ink, r * 0.3 + 0.02, x, y, r, 0, TAU);
  pen.arc(rim, r * 0.3, x, y, r, 0, TAU);
  pen.disc(rim, x, y, r * 0.24);
}

function oddSock(pen: Pen, base: string, mark: string, x: number, y: number, size: number, turn = 0) {
  pen.at(x, y, size, (p) => {
    const sock = (c: Ctx) => {
      c.moveTo(-0.3, -1);
      c.lineTo(0.26, -1);
      c.lineTo(0.26, 0);
      c.bezierCurveTo(0.8, 0.2, 1, 0.8, 0.5, 0.8);
      c.lineTo(-0.1, 0.7);
      c.bezierCurveTo(-0.4, 0.5, -0.3, 0, -0.3, -1);
    };
    p.form(base, sock);
    p.clip(sock, () => {
      for (const v of [-0.7, -0.3, 0.1]) p.flat(mark, -0.5, v, 1.6, 0.18);
      p.disc(mark, 0.8, 0.6, 0.32);
    });
  }, turn, false, 0.12);
}

/** Inventions about one wide and one high, standing on y = 0 */
function machine(pen: Pen, kind: number, paints: Paints, [base, mark, second]: Tone3, look: Look) {
  const { gold, line, white, red, wood, grey, green, teal, orange, cream } = paints;
  const feet = (w: number) => [-1, 1].forEach((s) => pen.limb(line, [[s * w, -0.08], [s * (w + 0.04), 0]], [0.028, 0.034]));
  const dial = (x: number, y: number, r: number) => {
    pen.ball(white, x, y, r);
    pen.line(red, r * 0.24, [x, y], [x + r * 0.5, y - r * 0.5]);
  };
  const funnel = (x: number, y: number, w: number) => pen.poly(gold, [[x - w, y - w * 1.1], [x + w, y - w * 1.1], [x + w * 0.3, y], [x - w * 0.3, y]]);
  if (kind === 0) {
    // Finds the other sock
    feet(0.3);
    pen.box(base, -0.38, -0.56, 0.76, 0.5, 0.06);
    funnel(-0.2, -0.55, 0.16);
    oddSock(pen, red, white, -0.2, -0.76, 0.13, 0.3);
    pen.limb(mark, [[0.36, -0.4], [0.52, -0.42], [0.54, -0.24]], [0.05, 0.05, 0.06]);
    oddSock(pen, red, white, 0.55, -0.1, 0.13, 0.2);
    gear(pen, gold, base, 0, -0.3, 0.13, 8, 0.2);
    gear(pen, second, base, 0.19, -0.2, 0.09, 7, 0);
    dial(-0.24, -0.42, 0.07);
  } else if (kind === 1) {
    // The flying spade
    pen.line(line, 0.022, [-0.24, 0], [-0.12, -0.24]);
    pen.line(line, 0.022, [0.24, 0], [0.12, -0.24]);
    pen.at(0, -0.36, 1, (p) => {
      p.line(wood, 0.055, [-0.56, 0.06], [0.24, -0.02]);
      p.form(grey, (c) => {
        c.moveTo(0.22, -0.15);
        c.lineTo(0.5, -0.17);
        c.quadraticCurveTo(0.72, -0.05, 0.74, -0.05);
        c.quadraticCurveTo(0.68, 0.08, 0.52, 0.11);
        c.lineTo(0.24, 0.11);
        c.closePath();
      });
      p.box(wood, -0.64, -0.06, 0.08, 0.24, 0.03);
      for (const y of [-0.14, 0.2]) {
        p.box(base, -0.3, y - 0.045, 0.4, 0.09, 0.045);
        p.line(mark, 0.03, [-0.2, y], [0.02, y]);
      }
      p.line(line, 0.03, [-0.1, -0.16], [-0.1, -0.34]);
      for (const s of [-1, 1]) p.ball(second, -0.1 + s * 0.19, -0.35, 0.19, 0.045);
      p.ball(gold, -0.1, -0.35, 0.045);
    }, -0.14);
  } else if (kind === 2) {
    // Wakes the cat with a feather
    feet(0.28);
    pen.box(wood, -0.36, -0.14, 0.72, 0.1, 0.02);
    wheel(pen, base, line, -0.14, -0.42, 0.25);
    pen.limb(line, [[-0.14, -0.42], [0.2, -0.66], [0.44, -0.52]], [0.02, 0.02, 0.02]);
    for (let i = 0; i < 5; i++) pen.at(0.46, -0.5, 1, (p) => p.ball(i % 2 ? mark : second, 0, 0.16, 0.035, 0.13, 0, 0.01), (i - 2) * 0.3);
    pen.box(mark, 0.14, -0.3, 0.2, 0.17, 0.02);
    dial(0.24, -0.215, 0.055);
  } else if (kind === 3) {
    // Bellows blow into a pot with a trumpet
    pen.box(wood, -0.46, -0.1, 0.92, 0.07, 0.02);
    pen.poly(base, [[-0.44, -0.12], [-0.4, -0.5], [-0.02, -0.26], [-0.02, -0.18]]);
    for (const k of [0.3, 0.55, 0.8]) pen.line(deep(look, base, 0.4), 0.02, [-0.44 + k * 0.36, -0.13], [-0.4 + k * 0.32, -0.48 + k * 0.2]);
    pen.line(wood, 0.04, [-0.42, -0.5], [-0.54, -0.58]);
    pen.ball(mark, 0.2, -0.28, 0.2, 0.18);
    pen.limb(gold, [[0.2, -0.44], [0.2, -0.64], [0.34, -0.76]], [0.05, 0.05, 0.06]);
    pen.poly(gold, [[0.28, -0.8], [0.4, -0.7], [0.62, -0.78], [0.44, -1]]);
    pen.disc(second, 0.2, -0.28, 0.08);
  } else if (kind === 4) {
    // Butters bread from above
    feet(0.34);
    pen.line(line, 0.035, [-0.34, -0.06], [-0.34, -0.9]);
    pen.line(line, 0.035, [-0.36, -0.88], [0.24, -0.88]);
    gear(pen, base, white, -0.34, -0.72, 0.14, 8, 0);
    pen.line(line, 0.016, [0.14, -0.88], [0.14, -0.58]);
    pen.box(grey, 0.02, -0.6, 0.28, 0.07, 0.03);
    pen.disc(gold, 0.16, -0.52, 0.1, 0.03);
    pen.box(mark, -0.42, -0.14, 0.92, 0.09, 0.04);
    for (const x of [-0.26, 0.02, 0.3]) pen.box(orange, x - 0.09, -0.29, 0.2, 0.14, [0.06, 0.06, 0.01, 0.01]);
    pen.flat(gold, 0.215, -0.305, 0.19, 0.04, 0.02);
  } else if (kind === 5) {
    // A walking teapot
    for (const [x, d] of [[-0.24, -0.08], [-0.06, 0.05], [0.12, -0.05], [0.28, 0.1]]) pen.limb(line, [[x, -0.26], [x + d, -0.13], [x + d * 0.4, 0]], [0.025, 0.022, 0.03]);
    pen.limb(base, [[0.28, -0.4], [0.46, -0.48], [0.54, -0.68]], [0.09, 0.06, 0.045]);
    pen.arc(line, 0.09, -0.36, -0.46, 0.14, 1, 5.2);
    pen.arc(base, 0.06, -0.36, -0.46, 0.14, 1, 5.2);
    pen.ball(base, 0, -0.44, 0.34, 0.27);
    for (let i = -2; i < 3; i++) pen.facet(mark, [i * 0.12 - 0.06, -0.42], [i * 0.12, -0.54], [i * 0.12 + 0.06, -0.42], [i * 0.12, -0.3]);
    pen.form(second, (c) => c.ellipse(0, -0.68, 0.2, 0.1, 0, Math.PI, TAU));
    pen.line(line, 0.022, [0, -0.77], [0, -0.92]);
    pen.ball(red, 0, -0.95, 0.04);
  } else if (kind === 6) {
    // Tests hats
    feet(0.24);
    pen.box(base, -0.3, -0.3, 0.6, 0.24, 0.04);
    for (const [i, x] of [-0.18, 0, 0.18].entries()) pen.ball([red, gold, green][i], x, -0.18, 0.045);
    for (const [s, hat] of [[-1, mark], [1, second]] as const) {
      pen.limb(line, [[s * 0.2, -0.3], [s * 0.4, -0.52], [s * 0.3, -0.74]], [0.02, 0.02, 0.02]);
      pen.box(hat, s * 0.3 - 0.12, -0.96, 0.24, 0.2, 0.02);
      pen.box(hat, s * 0.3 - 0.19, -0.79, 0.38, 0.05, 0.02);
    }
    pen.ball(cream, 0, -0.48, 0.15, 0.17);
    for (const s of [-1, 1]) pen.disc(line, s * 0.05, -0.5, 0.018);
    pen.line(line, 0.016, [-0.04, -0.41], [0.04, -0.41]);
  } else if (kind === 7) {
    // A bicycle that plays a drum
    wheel(pen, base, line, -0.3, -0.24, 0.2);
    wheel(pen, base, line, 0.3, -0.24, 0.2);
    pen.line(mark, 0.045, [-0.3, -0.24], [-0.08, -0.56], [0.22, -0.54], [0, -0.24], [-0.3, -0.24]);
    pen.line(mark, 0.045, [0.3, -0.24], [0.2, -0.66], [0.32, -0.7]);
    pen.box(line, -0.18, -0.63, 0.18, 0.05, 0.02);
    pen.box(second, -0.58, -0.76, 0.3, 0.24, 0.03);
    pen.flat(white, -0.58, -0.78, 0.3, 0.05, 0.02);
    pen.line(wood, 0.022, [-0.1, -0.6], [-0.3, -0.86]);
    pen.ball(white, -0.32, -0.88, 0.035);
  } else if (kind === 8) {
    // A cloud in a jar, for later
    pen.box(wood, -0.4, -0.12, 0.8, 0.09, 0.02);
    pen.box(lerpColor(teal, white, 0.62), -0.27, -0.74, 0.54, 0.62, [0.1, 0.1, 0.05, 0.05]);
    pen.blob(white, [[-0.2, -0.42], [-0.14, -0.58], [0.02, -0.63], [0.16, -0.56], [0.2, -0.42], [0, -0.38]]);
    for (const x of [-0.12, 0, 0.12]) pen.line(teal, 0.024, [x, -0.32], [x - 0.03, -0.22]);
    pen.box(base, -0.2, -0.84, 0.4, 0.1, 0.03);
    pen.limb(gold, [[0.24, -0.3], [0.44, -0.3], [0.46, -0.14]], [0.03, 0.03, 0.035]);
    gear(pen, mark, wood, -0.38, -0.24, 0.11, 7, 0.1);
  } else if (kind === 9) {
    // Peels an apple with twelve steps
    feet(0.3);
    pen.box(base, -0.36, -0.28, 0.72, 0.22, 0.03);
    gear(pen, gold, base, -0.24, -0.38, 0.12, 8, 0.3);
    gear(pen, mark, base, -0.02, -0.46, 0.13, 8, 0);
    gear(pen, second, base, 0.2, -0.36, 0.1, 7, 0.2);
    pen.line(line, 0.026, [-0.02, -0.46], [-0.02, -0.76], [0.24, -0.76]);
    pen.ball(red, 0.32, -0.76, 0.12);
    pen.curve(lerpColor(red, white, 0.3), 0.034, [[0.4, -0.68], [0.5, -0.56], [0.38, -0.5], [0.5, -0.38]]);
    pen.disc(green, 0.38, -0.89, 0.06, 0.03, -0.5);
  } else if (kind === 10) {
    // Robot that waters itself
    pen.box(grey, -0.24, -0.46, 0.48, 0.36, 0.04);
    for (const s of [-1, 1]) wheel(pen, line, line, s * 0.16, -0.09, 0.075);
    pen.box(base, -0.18, -0.78, 0.36, 0.27, 0.05);
    for (const s of [-1, 1]) pen.ball(gold, s * 0.08, -0.66, 0.045);
    pen.line(line, 0.02, [-0.06, -0.57], [0.06, -0.57]);
    pen.limb(mark, [[0.24, -0.36], [0.44, -0.5], [0.36, -0.86]], [0.03, 0.03, 0.03]);
    pen.box(second, 0.22, -1, 0.22, 0.15, 0.02);
    for (const [x, y] of [[0.12, -0.92], [0.06, -0.85]]) pen.ball(teal, x, y, 0.024, 0.034, 0, 0.006);
    dial(0, -0.3, 0.09);
  } else {
    // Catches the moon a little
    pen.poly(wood, [[-0.3, 0], [-0.04, -0.4], [0.04, -0.4], [0.3, 0], [0.22, 0], [0, -0.3], [-0.22, 0]]);
    pen.at(0, -0.44, 1, (p) => {
      p.box(base, -0.36, -0.1, 0.5, 0.2, 0.03);
      p.box(mark, 0.1, -0.13, 0.3, 0.26, 0.03);
      p.ball(lerpColor(teal, white, 0.5), 0.42, 0, 0.045, 0.13);
      p.box(gold, -0.46, -0.06, 0.12, 0.12, 0.02);
      p.line(second, 0.03, [-0.1, -0.1], [-0.1, 0.1]);
    }, -0.6);
    gear(pen, gold, wood, 0, -0.4, 0.1, 8, 0);
  }
}

const DOWN = 1.88;
const [SHED, GARDEN] = [1.92, 0.74];

// scheme-mode: semantic — bg tints the night, the warm tones light the sheds, foregrounds paint the inventions
export const gardenShedInventors: PatternGenerator = {
  name: 'garden-shed-inventors',
  displayName: 'Garden Shed Inventors',
  description:
    'In each garden shed somebody invents something at night: a machine that finds the other sock, a spade that flies, a walking teapot. A wife thinks it is a chess club, and one invention has already left through the roof.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shedSize = getParam(options, paramDefs, 'shedSize');
    const machineKinds = Math.round(getParam(options, paramDefs, 'machineKinds'));
    const lights = getParam(options, paramDefs, 'lights');

    const look = lookOf(bg, fgColors);
    const { night, single, ink, pale } = look;
    const paints = paintsOf(look);
    const { red, gold, green, blue, teal, white, line, wood, brown, grey, cream, plum, orange, gay } = paints;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.25, 70) * shedSize;
    const [slideX, slideY, first, firstKind] = rolls(forkRand(rand), 4);
    const shedAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const dusk = single ? by(0.2) : lerpColor(toned(look, blue, 0.27), bg, night ? 0.3 : 0.06);
    const grass = single ? by(0.1) : lerpColor(toned(look, green, 0.24), ink, 0.12);
    const hedge = lerpColor(grass, single ? pale : green, 0.24);
    const span = SHED + GARDEN;
    const [offX, offY] = [(slideX - 0.5) * span, (slideY - 0.5) * DOWN];
    const lamp = single ? pale : near(look, 46, 0.84);

    for (let row = Math.floor((-halfY - offY) / DOWN); row * DOWN + offY - DOWN - 0.4 < halfY; row++) {
      const ground = row * DOWN + offY;
      pen.flat(dusk, -halfX - 0.1, ground - DOWN, halfX * 2 + 0.2, DOWN + 0.02);
      const shift = offX + wrap(row, 2) * span * 0.5;
      const from = Math.floor((-halfX - shift) / span) - 1;
      const until = Math.ceil((halfX - shift) / span);
      // Hedge, stars, grass
      for (let i = Math.floor((-halfX - shift) / 0.42) - 1; i * 0.42 + shift < halfX + 0.5; i++) {
        const [u, v, r] = rolls(shedAt(row, i, 77), 3);
        pen.disc(hedge, i * 0.42 + shift, ground - 0.4 - u * 0.08, 0.3, 0.34);
        if (v < 0.7) pen.disc(lerpColor(dusk, pale, 0.7), i * 0.42 + shift + r * 0.3, ground - DOWN + 0.08 + v * 0.6, 0.012 + r * 0.012);
      }
      pen.flat(grass, -halfX - 0.1, ground - 0.3, halfX * 2 + 0.2, 0.32);

      for (let col = from; col <= until; col++) {
        const left = shift + col * span;
        if (left - 0.3 > halfX || left + span + 0.3 < -halfX) continue;
        const own = rolls(shedAt(row, col), 12);
        const serial = col * 5 + row * 3 + Math.floor(first * 60);
        const cloth = clothTones(paints, serial, Math.floor(first * 8));
        const escaped = wrap(col + row * 2 + Math.floor(first * 5), 5) === 2;
        const lit = own[0] < lights || escaped;
        const kind = wrap(serial * 5 + Math.floor(firstKind * MACHINES), machineKinds);
        const paint = [red, teal, wood, blue, plum, green, orange][wrap(serial, 7)];
        const outside = lerpColor(paint, single ? ink : dusk, 0.3);
        const inside = lit ? (single ? by(0.86) : lerpColor(lamp, wood, 0.16)) : single ? by(0.5) : lerpColor(lamp, dusk, 0.55);

        // ── Garden between the sheds ─────────
        const gx = left + SHED + GARDEN / 2;
        for (const [k, dx] of [-0.26, 0.02, 0.29].entries()) pen.at(gx + dx, ground - 0.13 + (k % 2) * 0.05, 0.125, (p) => {
          const leaf = lerpColor(lerpColor(green, k % 2 ? teal : gold, 0.2), dusk, 0.26);
          for (const [x, y, r] of [[-0.6, 0.1, 0.6], [0.6, 0.1, 0.6], [0, 0.34, 0.62]]) p.ball(deep(look, leaf, 0.2), x, y, r, r * 0.8, 0, 0.1);
          p.ball(leaf, 0, -0.16, 0.66, 0.62, 0, 0.1);
          p.curve(light(look, leaf, 0.4), 0.09, [[0, 0.36], [0.04, -0.1], [-0.02, -0.6]]);
          for (const s of [-1, 1]) p.curve(light(look, leaf, 0.4), 0.07, [[0.02, 0.1], [s * 0.26, -0.1], [s * 0.4, -0.36]]);
        });

        pen.at(left, ground - 0.1, 1, (p) => {
          const w = SHED;
          const eave = -1.18;
          const lean = wrap(serial, 2) ? 0.16 : 0;
          const roofY = (x: number) => eave - (lean ? (x / w) * 0.34 : 0.4 * (1 - Math.abs(x - w / 2) / (w / 2)));
          // Light falls on the grass
          if (lit) p.facet(withAlpha(lamp, 0.24), [0.06, 0], [w - 0.06, 0], [w + 0.2, 0.11], [-0.2, 0.11]);
          // Walls and the room
          const house: Dot[] = lean ? [[-0.07, 0], [-0.07, roofY(0)], [w + 0.07, roofY(w)], [w + 0.07, 0]] : [[-0.07, 0], [-0.07, eave], [w / 2, eave - 0.42], [w + 0.07, eave], [w + 0.07, 0]];
          p.poly(outside, house);
          const roomPath: Dot[] = lean ? [[0, -0.06], [0, roofY(0) + 0.05], [w, roofY(w) + 0.05], [w, -0.06]] : [[0, -0.06], [0, eave + 0.04], [w / 2, eave - 0.35], [w, eave + 0.04], [w, -0.06]];
          p.poly(inside, roomPath);
          p.clip((c) => {
            for (const point of roomPath) c.lineTo(...point);
            c.closePath();
          }, () => {
            for (let i = 1; i < 12; i++) p.line(lerpColor(inside, line, 0.13), 0.01, [i * 0.165, -0.06], [i * 0.165, -1.7]);
            if (lit) p.disc(lerpColor(inside, white, 0.4), w * 0.46, eave + 0.2, 0.52);
            // Tools on the wall
            const metal = lerpColor(grey, line, 0.2);
            const rail = -0.98;
            p.line(lerpColor(wood, line, 0.3), 0.035, [0.1, rail], [0.62, rail]);
            for (const [k, x] of [0.17, 0.3, 0.43, 0.56].entries()) {
              const tool = wrap(k + serial, 5);
              p.line(tool === 1 ? metal : lerpColor(wood, line, 0.25), 0.026, [x, rail], [x, rail + 0.2]);
              if (tool === 0) p.box(metal, x - 0.06, rail + 0.17, 0.12, 0.055, 0.01, 0.008);
              else if (tool === 1) p.arc(metal, 0.026, x, rail + 0.225, 0.032, -1, 4.2);
              else if (tool === 2) p.poly(metal, [[x - 0.03, rail + 0.1], [x + 0.05, rail + 0.12], [x + 0.03, rail + 0.32], [x - 0.02, rail + 0.32]], 0.008);
              else if (tool === 3) p.ball(red, x, rail + 0.2, 0.04, 0.055, 0, 0.008);
              else p.poly(metal, [[x - 0.05, rail + 0.16], [x + 0.05, rail + 0.16], [x, rail + 0.32]], 0.008);
            }
            // Shelf with jars
            p.box(lerpColor(wood, line, 0.25), w - 0.66, -0.88, 0.56, 0.035);
            for (const [k, x] of [w - 0.57, w - 0.43, w - 0.29, w - 0.17].entries()) p.box(gay[wrap(k * 3 + serial, 8)], x - 0.045, -0.88 - 0.1 - (k % 2) * 0.05, 0.09, 0.1 + (k % 2) * 0.05, 0.02, 0.008);
          });
          // The lamp
          p.line(line, 0.012, [w * 0.46, roofY(w * 0.46) + 0.04], [w * 0.46, eave + 0.1]);
          p.poly(cloth[0], [[w * 0.46 - 0.13, eave + 0.19], [w * 0.46 + 0.13, eave + 0.19], [w * 0.46 + 0.05, eave + 0.08], [w * 0.46 - 0.05, eave + 0.08]]);
          p.disc(lit ? white : grey, w * 0.46, eave + 0.21, 0.05, 0.04);

          // ── Bench with the invention ─────────
          const table = -0.34;
          const mx = w * 0.62;
          const tones = clothTones(paints, serial + 2, Math.floor(first * 5));
          const vivid: Tone3 = [distinct(inside, [tones[0], red, blue, line], 80), tones[1], tones[2]];
          for (const x of [mx - 0.36, mx + 0.36]) p.box(lerpColor(wood, line, 0.4), x - 0.03, table, 0.06, -table - 0.04);
          p.box(lerpColor(wood, line, 0.2), mx - 0.5, table, 1, 0.055, 0.01);
          if (escaped) {
            // Only its shadow on the bench is left, and a hole above
            p.disc(lerpColor(inside, line, 0.4), mx, table - 0.005, 0.2, 0.025);
            for (const [x, y] of [[mx - 0.2, table - 0.03], [mx + 0.24, table - 0.02], [mx + 0.1, table - 0.04]]) p.ball(gold, x, y, 0.026, 0.026, 0, 0.008);
          } else p.at(mx, table, 0.74, (q) => machine(q, kind, paints, vivid, look), 0, false, 0.016);

          // ── People ─────────
          const inventor = wearOf(look, shedAt(row, col, 1), inside);
          const hats: readonly Hat[] = ['none', 'none', 'cap', 'none', 'band', 'none'];
          const amazed = escaped || own[2] < 0.35;
          p.at(0.42, -0.05, 0.84, (q) => drawPerson(q, { ...inventor, hat: hats[Math.floor(own[1] * 6)], legs: 'trousers' }, escaped
            ? { hip: [0, -0.46], neck: [-0.02, -0.78], hands: [[-0.2, -0.94], [0.24, -0.98]], feet: [[-0.08, 0], [0.1, 0]], nod: -0.3, mood: 'laugh', arms: [-1, 1] }
            : { hip: [0, -0.46], neck: [0.05, -0.78], hands: amazed ? [[-0.16, -0.9], [0.27, -0.72]] : [[0.24, -0.54], [0.31, -0.62]], feet: [[-0.09, 0], [0.09, 0]], mood: amazed ? 'laugh' : 'smile' }, {
            chest: (c) => c.poly(distinct(inventor.top, [cream, line], 60), [[-0.03, 0.09], [0.06, 0.09], [0.075, 0.36], [-0.06, 0.36]], 0.006),
            head: (h) => {
              // Goggles with tinted glass
              for (const k of [0.26, 0.74]) h.ball(lerpColor(teal, line, 0.2), k, -0.42, 0.21, 0.19, 0, 0.1);
              h.line(gold, 0.11, [-0.9, -0.36], [0.06, -0.42]);
            },
            held: [null, amazed ? null : (h) => {
              h.line(red, 0.036, [0, 0.02], [0.02, -0.04]);
              h.line(lerpColor(grey, line, 0.2), 0.02, [0.02, -0.04], [0.06, -0.14]);
            }],
          }), 0, false, 0.014);
          const role = wrap(serial, 4);
          if (role === 0) {
            // She is sure that they play chess
            const wear = wearOf(look, shedAt(row, col, 2), dusk);
            p.at(w + 0.3, 0.02, 0.84, (q) => drawPerson(q, { ...wear, legs: 'skirt', style: 2, hat: 'none' }, { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.6], [-0.24, -0.56]], feet: [[-0.07, 0], [0.07, 0]], face: -1, mood: 'smile' }, {
              held: [null, (h) => {
                h.box(wood, -0.13, 0, 0.26, 0.035, 0.01);
                h.box(white, -0.1, -0.085, 0.08, 0.085, 0.015);
                h.box(white, 0.03, -0.085, 0.08, 0.085, 0.015);
              }],
            }), 0, false, 0.014);
          } else if (role === 1 || role === 3) {
            const fur = furOfKind(look, paints, (['cat', 'dog', 'mouse', 'owl'] as const)[wrap(serial >> 2, 4)], own[4]);
            const [wear, extra] = dressed(fur, wearOf(look, shedAt(row, col, 2), inside), amazed ? 'happy' : 'awake', paints, 0.17);
            p.at(w - 0.2, -0.05, 0.6, (q) => drawPerson(q, { ...wear, legs: 'trousers' }, { hip: [0, -0.4], neck: [0, -0.68], hands: [[-0.2, amazed ? -0.86 : -0.44], [0.2, -0.44]], feet: [[-0.08, 0], [0.08, 0]], face: 0, arms: [amazed ? -1 : 1, -1] }, extra), 0, false, 0.018);
          } else p.at(w - 0.24, -0.05, 0.44, (q) => {
            // The cat of the house sleeps through all of it
            const coat = furOfKind(look, paints, 'cat', own[4]);
            q.blob(coat.fur, [[-0.4, -0.2], [-0.1, -0.36], [0.28, -0.34], [0.46, -0.14], [0.3, 0.01], [-0.2, 0.02], [-0.44, -0.04]]);
            q.at(-0.24, -0.2, 0.22, (h) => beastHead(h, coat, 'sleep', paints), -0.2, false, 0.1);
            q.limb(coat.fur, [[0.42, -0.1], [0.24, 0.02], [-0.06, 0.02]], [0.06, 0.065, 0.05]);
          }, 0, false, 0.026);
          p.box(lerpColor(outside, line, 0.4), -0.1, -0.06, w + 0.2, 0.08);

          // ── The roof ─────────
          const felt = single ? by(0.36) : lerpColor(toned(look, wrap(serial, 3) ? brown : plum, 0.3), dusk, 0.1);
          const thick = 0.1;
          const slab = (a: number, b: number) => {
            p.poly(felt, [[a, roofY(a) - thick], [b, roofY(b) - thick], [b, roofY(b) + 0.02], [a, roofY(a) + 0.02]]);
            const n = Math.max(1, Math.round((b - a) / 0.2));
            for (let i = 1; i < n; i++) p.line(lerpColor(felt, pale, 0.2), 0.012, [mix(a, b, i / n), roofY(mix(a, b, i / n)) - thick + 0.01], [mix(a, b, i / n), roofY(mix(a, b, i / n)) + 0.01]);
          };
          const hole = [mx - 0.24, mx + 0.24];
          const parts: readonly (readonly [number, number])[] = escaped ? [[-0.16, hole[0]], [hole[1], w + 0.16]] : [[-0.16, w + 0.16]];
          for (const [a, b] of parts) for (const [c, d] of lean || a >= w / 2 || b <= w / 2 ? [[a, b]] : [[a, w / 2], [w / 2, b]]) slab(c, d);
          if (escaped) {
            // It has left through the roof
            for (const [x, turn] of [[hole[0] - 0.04, -0.7], [hole[1] + 0.04, 0.6]] as const) p.at(x, roofY(x) - 0.12, 1, (q) => q.box(felt, -0.03, -0.1, 0.06, 0.17), turn);
            const high = roofY(mx) - 0.42;
            for (const [dx, r] of [[-0.05, 0.07], [0.06, 0.055]]) p.disc(lerpColor(dusk, pale, 0.5), mx + dx, high + 0.22 + dx, r);
            p.at(mx + 0.05, high + 0.18, 0.62, (q) => machine(q, 1, paints, [red, white, gold], look), -0.3, false, 0.02);
          } else {
            const px = lean ? 0.36 : w * 0.76;
            p.box(lerpColor(grey, line, 0.35), px - 0.04, roofY(px) - 0.36, 0.08, 0.3, 0.01);
            p.poly(lerpColor(grey, line, 0.2), [[px - 0.09, roofY(px) - 0.34], [px, roofY(px) - 0.42], [px + 0.09, roofY(px) - 0.34]]);
            if (lit) for (const [k, dx, dy] of [[0.034, 0.05, 0.5], [0.05, 0.1, 0.6]]) p.disc(lerpColor(dusk, pale, 0.4), px + dx, roofY(px) - dy, k);
          }
        });
        // Fence and a lantern
        const post = lerpColor(dusk, pale, 0.42);
        if (wrap(serial, 4) !== 0) for (const dx of [-0.33, -0.19, -0.05, 0.09, 0.23, 0.37]) pen.poly(post, [[gx + dx - 0.045, ground - 0.24], [gx + dx - 0.045, ground - 0.52], [gx + dx, ground - 0.59], [gx + dx + 0.045, ground - 0.52], [gx + dx + 0.045, ground - 0.24]], 0.008);
      }
    }
    ctx.restore();
  },
};
