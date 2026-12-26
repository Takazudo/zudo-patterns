import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'curtainSize', label: 'Curtain Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'folds', label: 'Folds', min: 0.3, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'tailors', label: 'Tailors', min: 0.35, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.7 }),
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
    const { ctx, look, pixel } = this;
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
    if (rim > 0) paint(deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
    paint(color, 0);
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
  legs: 'trousers' | 'shorts' | 'skirt' | 'robe' | 'bare';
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

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  if (pen.pixel < 26) return drawTinyPerson(pen, wear, pose);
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
  if (wear.legs === 'skirt' || wear.legs === 'robe') {
    // The hem swings with the knees
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.228, 0.222, legs[i]));
    const [a, b] = knees[0][0] < knees[1][0] ? [knees[0], knees[1]] : [knees[1], knees[0]];
    const drop = wear.legs === 'robe' ? Math.max(feet[0][1], feet[1][1]) - 0.055 : Math.max(a[1], b[1], hip[1] + 0.1) + 0.02;
    const spread = wear.legs === 'robe' ? [a[0], b[0], feet[0][0], feet[1][0]] : [a[0], b[0]];
    const [x0, x1] = [Math.min(...spread) - 0.05 - (build - 1) * 0.06, Math.max(...spread) + 0.05 + (build - 1) * 0.06].map((x, i) => (i ? Math.max(x, hip[0] + 0.13 * build) : Math.min(x, hip[0] - 0.13 * build)));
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
  const size = wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

/** A person only some pixels tall */
function drawTinyPerson(pen: Pen, wear: Wear, { hip, neck, hands, feet }: Pose) {
  const under = wear.legs === 'bare' ? wear.skin : wear.low;
  for (const i of [0, 1]) pen.line(under, 0.09, hip, feet[i]);
  if (wear.legs === 'robe' || wear.legs === 'skirt') pen.facet(wear.low, [hip[0] - 0.06, hip[1] - 0.05], [hip[0] + 0.06, hip[1] - 0.05], [Math.max(feet[0][0], feet[1][0]) + 0.06, feet[1][1] - 0.08], [Math.min(feet[0][0], feet[1][0]) - 0.06, feet[0][1] - 0.08]);
  pen.line(wear.top, 0.19, between(neck, hip, 0.2), between(neck, hip, 0.9));
  for (const i of [0, 1]) pen.line(wear.top, 0.075, between(neck, hip, 0.15), hands[i]);
  const size = wear.child ? 0.13 : 0.11;
  const far = Math.hypot(neck[0] - hip[0], neck[1] - hip[1]) || 1;
  const [x, y] = [neck[0] + ((neck[0] - hip[0]) / far) * size, neck[1] + ((neck[1] - hip[1]) / far) * size];
  pen.disc(wear.hat === 'none' ? wear.hair : wear.hatColor, x, y - size * 0.3, size * 1.1);
  pen.disc(wear.skin, x, y + size * 0.15, size * 0.85, size * 0.8);
}

const STANCES = {
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.98], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.28, -0.96]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  walk: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.16, -0.54], [-0.12, -0.5]], feet: [[-0.17, -0.02], [0.15, 0]] },
  carry: { hip: [0, -0.46], neck: [-0.02, -0.78], hands: [[0.25, -0.62], [0.27, -0.58]], feet: [[-0.13, 0], [0.12, 0]] },
  lift: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.12, -1.1], [0.12, -1.1]], feet: [[-0.1, 0], [0.1, 0]], face: 0 },
  reach: { hip: [-0.02, -0.46], neck: [0.03, -0.78], hands: [[0.16, -1.05], [0.24, -1]], feet: [[-0.11, 0], [0.08, 0]], arms: [-1, -1] },
  sit: { hip: [-0.08, -0.3], neck: [-0.08, -0.62], hands: [[0.16, -0.42], [0.18, -0.4]], feet: [[0.17, 0], [0.22, 0]], legs: [-1, -1] },
  squat: { hip: [-0.06, -0.16], neck: [0.02, -0.46], hands: [[0.26, -0.24], [0.28, -0.2]], feet: [[0, 0], [0.08, 0]] },
  kneel: { hip: [-0.1, -0.18], neck: [-0.05, -0.5], hands: [[0.17, -0.3], [0.2, -0.27]], feet: [[-0.2, -0.03], [-0.17, 0]], legs: [-1, -1] },
  floor: { hip: [-0.08, -0.08], neck: [-0.1, -0.4], hands: [[0.12, -0.24], [0.16, -0.2]], feet: [[0.2, 0], [0.32, 0]], legs: [-1, -1] },
  bow: { hip: [-0.08, -0.46], neck: [0.17, -0.62], hands: [[0.32, -0.32], [0.34, -0.28]], feet: [[-0.1, 0], [0.08, 0]] },
  leap: { hip: [0, -0.46], neck: [0.12, -0.74], hands: [[-0.18, -0.86], [0.42, -0.86]], feet: [[-0.36, -0.36], [0.34, -0.2]], arms: [-1, -1], mood: 'open' },
  dance: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[-0.26, -0.9], [0.24, -1.02]], feet: [[-0.04, 0], [0.24, -0.2]], face: 0, mood: 'laugh', legs: [1, -1] },
  akimbo: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.5], [0.1, -0.5]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'puff' },
  balance: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.33, -0.8], [0.33, -0.8]], feet: [[-0.05, 0], [0.12, 0]], face: 1 },
  climb: { hip: [-0.06, -0.42], neck: [0, -0.74], hands: [[0.14, -1], [0.16, -0.78]], feet: [[0.1, -0.16], [0.08, 0]] },
  lie: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.5], [0.12, -0.6]], feet: [[-0.05, 0], [0.06, -0.02]], face: 0, mood: 'sleep' },
  curl: { hip: [-0.05, -0.42], neck: [-0.02, -0.74], hands: [[0.14, -0.72], [0.17, -0.66]], feet: [[0.02, -0.1], [0.08, -0.06]], face: 1, mood: 'sleep' },
  sprawl: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.28, -0.94], [0.3, -0.72]], feet: [[-0.2, -0.02], [0.2, -0.08]], face: 0, mood: 'sleep' },
} satisfies Record<string, Pose>;

type Stance = keyof typeof STANCES;

interface Role extends Partial<Wear> {
  /** What lies behind, so that the clothes stand out */
  behind?: string;
  colors?: readonly string[];
  turn?: number;
  mirror?: boolean;
  mood?: Mood;
  face?: -1 | 0 | 1;
  extra?: Extras;
}

/** One person with clothes of their own; what the role names wins */
function who(pen: Pen, rand: Rand, x: number, y: number, size: number, stance: Stance | Pose, role: Role = {}): Wear {
  const { behind = pen.look.bg, colors, turn = 0, mirror, mood, face, extra, ...own } = role;
  const wear = wearOf(pen.look, rand, behind, colors);
  Object.assign(wear, own);
  const pose: Pose = typeof stance === 'string' ? STANCES[stance] : stance;
  pen.at(x, y, wear.child ? size * 0.72 : size, (p) => drawPerson(p, wear, { ...pose, ...(mood && { mood }), ...(face !== undefined && { face }) }, extra), turn, mirror, 0.036);
  return wear;
}

/** Three colours for one cloth that can be told apart: base, figure and small figure */
function clothColors(look: Look, colors: readonly string[], roll: number, behind?: string): [string, string, string] {
  const from = Math.floor(roll * colors.length);
  const turned = [...colors.slice(from), ...colors.slice(0, from)];
  const base = behind ? distinct(behind, [...turned, look.pale, look.ink], 70) : turned[0];
  const second = distinct(base, [...(roll * 7.3 % 1 < 0.4 ? [look.pale] : []), ...turned.slice(1), look.pale, look.ink], 110);
  const third = distinct(second, [...turned.slice(2), look.pale, look.ink].filter((color) => color !== base), 90);
  return [base, second, third];
}

/** The whole numbers from the first to the last place of a row that can show */
function span(from: number, to: number, step: number, shift: number, margin = 1): number[] {
  const first = Math.floor((from - shift) / step) - margin;
  const last = Math.ceil((to - shift) / step) + margin;
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
}

/** Runs through all of `list` in a seeded order before anything comes back, along a row and from row to row */
function dealer(rand: Rand, count: number): (serial: number) => number {
  const order = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return (serial) => order[wrap(serial, count)];
}

interface Workshop {
  look: Look;
  sky: string;
  ice: string;
  snow: string;
  cloths: string[];
  gold: string;
  wood: string;
  /** Height of the rail in a scene */
  rail: number;
  /** Steps of light from the top of a curtain to its hem, one list for each curtain */
  lights: string[][];
}

// ── Curtains of light ─────────

/** Where the cloth goes: `u` runs along the rail, the hem swings to and fro below it */
function drape(pen: Pen, shop: Workshop, tones: readonly string[], x0: number, x1: number, top: number, low: (u: number) => number, count: number, depth: number, phase: number) {
  const { look } = shop;
  const steps = Math.max(12, Math.round(count * (pen.pixel > 60 ? 12 : 8)));
  const at = (i: number) => {
    const u = i / steps;
    const turn = u * count * TAU + phase;
    const swing = Math.sin(turn);
    const wide = (x1 - x0) / count;
    const x = mix(x0, x1, u) + swing * wide * 0.36 * depth;
    // Two folds are never the same
    return { top: mix(x0, x1, u) + swing * wide * 0.1, x, y: low(u) + Math.cos(turn) * 0.075 * depth + Math.sin(u * 9 + phase) * 0.03, front: Math.cos(turn) };
  };
  const spots = Array.from({ length: steps + 1 }, (_, i) => at(i));
  const cut = [0, 0.24, 0.45, 0.66, 0.85, 1];
  const { ctx } = pen;
  for (const front of [false, true]) for (let i = 0; i < steps; i++) {
    const [a, b] = [spots[i], spots[i + 1]];
    const facing = (a.front + b.front) / 2;
    const forward = b.x - a.x >= 0;
    if (forward !== front) continue;
    // Flat steps of brightness across a fold
    const level = forward ? (facing > 0.55 ? 0 : facing > -0.1 ? 1 : 2) : 3;
    for (let k = 0; k < cut.length - 1; k++) {
      const [t0, t1] = [cut[k], cut[k + 1]];
      const color = tones[k];
      ctx.fillStyle = level === 0 ? light(look, color, 0.2) : level === 1 ? color : lerpColor(color, shop.sky, level === 2 ? 0.22 : 0.45);
      const bend = (s: typeof a, t: number): Dot => [mix(s.top, s.x, t * t * (1.6 - 0.6 * t)), mix(top, s.y, t)];
      ctx.beginPath();
      ctx.moveTo(...bend(a, t0));
      const more = 0.7 / pen.pixel;
      const [bx, by] = bend(b, t0);
      ctx.lineTo(bx + more, by);
      const [cx, cy] = bend(b, t1);
      ctx.lineTo(cx + more, cy + (k < cut.length - 2 ? more : 0));
      const [dx, dy] = bend(a, t1);
      ctx.lineTo(dx, dy + (k < cut.length - 2 ? more : 0));
      ctx.fill();
    }
  }
  // Seam along the hem
  const hem = spots.map((s): Dot => [s.x, s.y]);
  pen.line(light(look, tones[4], 0.7), 0.022, ...hem);
  if (pen.pixel > 70) for (let i = 0; i < steps; i += 2) {
    const [a, b] = [spots[i], spots[i + 1]];
    if (b.x > a.x) pen.line(shop.sky, 0.01, [a.x, a.y - 0.055], [mix(a.x, b.x, 0.8), mix(a.y, b.y, 0.8) - 0.055]);
  }
  return spots;
}

// ── People in thick clothes ─────────

function tailor(pen: Pen, shop: Workshop, rand: Rand, x: number, y: number, stance: Stance | Pose, role: Role = {}, size = 0.46) {
  const { look } = shop;
  const pose: Pose = typeof stance === 'string' ? STANCES[stance] : stance;
  const [tint, kind] = rolls(rand, 2);
  const [base, second] = clothColors(look, shop.cloths, tint, shop.sky);
  const fur = lerpColor(look.pale, shop.wood, look.single ? 0.08 : 0.16);
  const front = (role.face ?? pose.face ?? 1) === 0;
  const { extra, ...own } = role;
  who(pen, rand, x, y, size, pose, {
    top: base,
    low: kind < 0.5 ? base : distinct(base, [second, ...shop.cloths, look.pale], 80),
    trim: distinct(base, [look.pale, second, look.ink], 90),
    shoe: distinct(shop.snow, [deep(look, shop.wood, 0.3), look.ink], 90),
    legs: kind < 0.62 ? 'skirt' : 'trousers',
    cloth: 1 + (Math.floor(kind * 31) % 4),
    build: 1.32,
    sleeve: 0.95,
    hat: 'none',
    behind: shop.sky,
    ...own,
    extra: {
      ...extra,
      head: (head) => {
        // A hood with a rim of fur
        const n = 14;
        const cx = front ? 0 : 0.2;
        for (let i = 0; i < n; i++) {
          const a = Math.PI * (0.72 + (i / (n - 1)) * 1.56);
          head.ball(fur, ...polar(front ? 1.12 : 1.08, a, cx, 0), 0.27);
        }
        for (let i = 0; i < n; i++) {
          const a = Math.PI * (0.72 + (i / (n - 1)) * 1.56);
          head.disc(fur, ...polar(front ? 1.12 : 1.08, a, cx, 0), 0.27);
        }
        if (!front) head.form(role.top ?? base, (c) => {
          c.moveTo(-0.1, -1.3);
          c.bezierCurveTo(-1.6, -1.2, -1.6, 0.9, -0.4, 1.05);
          c.bezierCurveTo(-0.9, 0.3, -0.7, -0.7, -0.1, -1.3);
        });
        extra?.head?.(head);
      },
    },
  });
}

const needle = (shop: Workshop, long = 0.42, turn = 0) => (p: Pen) => p.at(0, 0, 1, (q) => {
  const steel = lerpColor(shop.look.pale, shop.sky, 0.12);
  q.poly(steel, [[-0.05, -0.022], [long * 0.8, -0.014], [long, 0], [long * 0.8, 0.014], [-0.05, 0.022]], 0.014);
  q.disc(shop.sky, -0.01, 0, 0.022, 0.009);
}, turn);

function ladder(pen: Pen, shop: Workshop, x: number, y: number, h: number) {
  const { look, wood } = shop;
  pen.line(deep(look, wood, 0.4), 0.024, [x + 0.1, y - h], [x + 0.3, y]);
  for (const s of [0, 0.17]) pen.limb(wood, [[x - 0.2 + s, y], [x - 0.02 + s * 0.8, y - h]], [0.014, 0.014]);
  const n = Math.round(h / 0.115);
  for (let i = 1; i < n; i++) pen.line(light(look, wood, 0.2), 0.02, [x - 0.2 + (0.18 * i) / n, y - (h * i) / n], [x - 0.03 + (0.146 * i) / n, y - (h * i) / n]);
}

function seal(pen: Pen, shop: Workshop) {
  const { look } = shop;
  const grey = lerpColor(look.ink, look.pale, 0.62);
  pen.poly(grey, [[-0.62, -0.1], [-0.86, -0.22], [-0.8, -0.05], [-0.88, 0.02], [-0.6, 0]]);
  pen.blob(grey, [[-0.66, -0.06], [-0.3, -0.27], [0.1, -0.36], [0.24, -0.66], [0.42, -0.76], [0.6, -0.68], [0.66, -0.55], [0.56, -0.44], [0.46, -0.2], [0.36, 0], [-0.4, 0.01]]);
  pen.disc(light(look, grey, 0.4), 0.3, -0.18, 0.12, 0.17, 0.3);
  for (const [x, y, r] of [[-0.3, -0.14, 0.035], [-0.12, -0.2, 0.045], [-0.42, -0.08, 0.025], [0.02, -0.12, 0.03]]) pen.disc(deep(look, grey, 0.25), x, y, r);
  pen.poly(deep(look, grey, 0.2), [[0.1, -0.12], [0.3, 0.02], [0.06, 0.03], [-0.02, -0.04]]);
  pen.disc(look.ink, 0.46, -0.61, 0.03);
  pen.disc(look.pale, 0.468, -0.62, 0.01);
  pen.disc(look.ink, 0.655, -0.58, 0.028);
  // Pins between the lips
  for (const [a, k] of [[-0.55, 0], [-0.2, 1], [0.15, 2], [0.45, 3]] as const) {
    const end = polar(0.27, a, 0.63, -0.52);
    pen.line(look.pale, 0.014, [0.63, -0.52], end);
    pen.disc(pick(shop.cloths, k / 4), ...end, 0.034);
  }
  for (const k of [0, 0.05]) pen.line(look.pale, 0.007, [0.58, -0.52 + k], [0.47, -0.48 + k * 1.4]);
}

function bear(pen: Pen, shop: Workshop, arms: 'up' | 'cut') {
  const { look } = shop;
  const fur = lerpColor(look.pale, shop.sky, 0.07);
  const shade = lerpColor(fur, shop.sky, 0.22);
  for (const s of [-1, 1]) pen.limb(fur, [[s * 0.13, -0.24], [s * 0.16, -0.05]], [0.12, 0.1]);
  for (const s of [-1, 1]) pen.ball(fur, s * 0.18, -0.04, 0.12, 0.06);
  if (arms === 'up') for (const s of [-1, 1]) pen.limb(fur, [[s * 0.18, -0.6], [s * 0.34, -0.8], [s * 0.3, -1.08]], [0.09, 0.08, 0.075]);
  pen.blob(fur, [[0, -0.78], [0.22, -0.66], [0.3, -0.34], [0.22, -0.12], [0, -0.08], [-0.22, -0.12], [-0.3, -0.34], [-0.22, -0.66]]);
  pen.disc(shade, 0, -0.32, 0.17, 0.2);
  for (const s of [-1, 1]) {
    pen.ball(fur, s * 0.15, -1.06, 0.06);
    pen.disc(shade, s * 0.15, -1.06, 0.03);
  }
  pen.ball(fur, 0, -0.92, 0.2, 0.18);
  pen.disc(shade, 0, -0.86, 0.1, 0.075);
  pen.disc(look.ink, 0, -0.895, 0.036, 0.025);
  for (const s of [-1, 1]) pen.disc(look.ink, s * 0.08, -0.955, 0.017, 0.022);
  pen.arc(look.ink, 0.011, 0, -0.875, 0.04, 0.2 * Math.PI, 0.8 * Math.PI);
  // Tape round the neck
  pen.curve(shop.gold, 0.035, [[-0.17, -0.56], [-0.15, -0.72], [0, -0.68], [0.15, -0.72], [0.17, -0.5]]);
  if (arms === 'cut') {
    for (const s of [-1, 1]) pen.limb(fur, [[s * 0.2, -0.58], [s * 0.3, -0.42], [0.14 + s * 0.08, -0.36]], [0.08, 0.075, 0.07]);
    const steel = lerpColor(look.pale, look.ink, 0.35);
    for (const s of [-1, 1]) {
      pen.poly(steel, [[0.28, -0.4], [0.74, -0.44 + s * 0.09], [0.32, -0.33]]);
      pen.arc(shop.cloths[0], 0.034, 0.2, -0.37 + s * 0.07, 0.055, 0, TAU);
    }
  }
}

function chair(pen: Pen, shop: Workshop, x: number, y: number, way = 1) {
  const { look, wood } = shop;
  pen.at(x, y, 1, (p) => {
    for (const dx of [-0.12, 0.1]) p.box(deep(look, wood, 0.2), dx - 0.014, -0.17, 0.028, 0.17);
    p.box(wood, -0.15, -0.2, 0.28, 0.04, 0.012);
    p.limb(wood, [[-0.13, -0.2], [-0.17, -0.48]], [0.016, 0.016]);
    for (const h of [0.3, 0.38, 0.46]) p.line(wood, 0.018, [-0.15, -h], [-0.13, -h + 0.02]);
  }, 0, way < 0);
}

// ── Scenes on the ice. The ground is y = 0. ─────────

type Scene = (pen: Pen, shop: Workshop, rand: Rand, tones: readonly string[], full: boolean) => void;

const thread = (pen: Pen, shop: Workshop, ...points: Dot[]) => pen.curve(shop.gold, 0.012, points);

const SCENES: readonly Scene[] = [
  (pen, shop, rand, _tones, full) => {
    // Up the ladder with a needle as long as an arm
    ladder(pen, shop, 0.02, 0.02, 0.5);
    tailor(pen, shop, rand, 0.03, -0.44, { ...STANCES.climb, hands: [[0.16, -0.92], [0.3, -0.72]] }, { extra: { held: [null, needle(shop, 0.46, -0.5)] } });
    thread(pen, shop, [0.16, -0.78], [0.34, -0.5], [0.26, -0.24], [0.44, -0.06]);
    pen.box(shop.cloths[0], 0.4, -0.11, 0.09, 0.13, 0.01);
    pen.box(shop.wood, 0.38, -0.125, 0.13, 0.025, 0.008);
    pen.box(shop.wood, 0.38, 0.01, 0.13, 0.025, 0.008);
    if (full) tailor(pen, shop, rand, -0.36, 0.02, 'point', { mood: 'open' });
  },
  (pen, shop, rand, tones, full) => {
    // The hem lies over chairs
    chair(pen, shop, -0.36, 0.02, -1);
    chair(pen, shop, 0.32, 0.02);
    drape(pen, shop, tones, -0.42, 0.42, -shop.rail, (u) => -0.24 + Math.cos(u * TAU) * -0.05, 3.4, 0.55, 1);
    tailor(pen, shop, rand, 0.42, 0.02, 'sit', { mirror: true, extra: { held: [null, needle(shop, 0.26, -0.7)] } });
    if (full) tailor(pen, shop, rand, -0.46, 0.02, { ...STANCES.sit, mood: 'shut' }, { extra: { held: [null, needle(shop, 0.24, -0.3)] } });
  },
  (pen, shop, rand, _tones, full) => {
    // The seal holds the pins
    pen.at(-0.14, 0.03, 0.62, (p) => seal(p, shop));
    tailor(pen, shop, rand, 0.4, 0.02, { ...STANCES.reach, hands: [[0.12, -0.92], [0.2, -0.62]] }, { mirror: true, extra: { held: [null, needle(shop, 0.16, -1.2)] } });
    if (full) tailor(pen, shop, rand, -0.6, 0.02, 'lift', { child: true, mood: 'laugh' });
  },
  (pen, shop, rand, tones, full) => {
    // She tries on the green
    const { look } = shop;
    const green = look.single ? tones[3] : near(look, 145, 0.66);
    tailor(pen, shop, rand, -0.16, 0.02, { ...STANCES.balance, hands: [[-0.3, -0.62], [0.3, -0.66]], face: 1, mood: 'laugh' }, { top: green, low: green, trim: light(look, green, 0.6), cloth: 1, legs: 'robe' });
    drape(pen, shop, [green, light(look, green, 0.12), light(look, green, 0.24), light(look, green, 0.36), light(look, green, 0.5)], -0.62, -0.18, -0.36, () => 0, 2.6, 0.7, 2);
    // Mirror of ice
    pen.blob(lerpColor(shop.ice, look.pale, 0.55), [[0.2, 0.04], [0.16, -0.4], [0.28, -0.66], [0.42, -0.62], [0.5, -0.3], [0.46, 0.04]]);
    pen.line(look.pale, 0.02, [0.27, -0.42], [0.36, -0.54]);
    pen.line(look.pale, 0.02, [0.28, -0.3], [0.42, -0.48]);
    if (full) tailor(pen, shop, rand, 0.68, 0.03, 'squat', { mirror: true, extra: { held: [null, needle(shop, 0.18, 0.2)] } });
  },
  (pen, shop, rand, tones) => {
    // A hem came down and lights the village
    const { look } = shop;
    for (const [x, s] of [[-0.42, 0.9], [0.44, 1], [-0.12, 0.7], [0.16, 0.8]]) {
      pen.at(x, 0.03, s, (p) => {
        p.form(lerpColor(look.pale, tones[3], 0.25), (c) => {
          c.arc(0, 0, 0.17, Math.PI, 0);
          c.closePath();
        });
        for (const [r, n] of [[0.06, 2], [0.115, 3]]) p.line(lerpColor(shop.ice, shop.sky, 0.3), 0.008, ...Array.from({ length: 9 }, (_, i): Dot => [-Math.sqrt(Math.max(0, 0.0289 - r * r)) + (i / 8) * 2 * Math.sqrt(Math.max(0, 0.0289 - r * r)), -r + n * 0]));
        p.form(shop.gold, (c) => {
          c.arc(0, 0, 0.055, Math.PI, 0);
          c.closePath();
        });
      });
    }
    drape(pen, shop, tones, -0.47, 0.47, -shop.rail, (u) => -0.12 + Math.sin(u * 8) * 0.05, 4.2, 0.9, 0.5);
    for (const [x, turn] of [[-0.3, false], [0.05, true], [0.3, false]] as const) tailor(pen, shop, rand, x, 0.05, turn ? 'lift' : 'wave', { mood: 'open', child: turn }, 0.3);
  },
  (pen, shop, rand, _tones, full) => {
    // It takes a bear to hold it up
    pen.at(-0.08, 0.03, 0.62, (p) => bear(p, shop, 'up'));
    tailor(pen, shop, rand, 0.34, 0.02, 'kneel', { mirror: true, extra: { held: [null, needle(shop, 0.2, -0.8)] } });
    if (full) tailor(pen, shop, rand, -0.46, 0.02, 'akimbo', {});
  },
  (pen, shop, rand, tones, full) => {
    // Cut to length
    const { look } = shop;
    pen.at(-0.24, 0.03, 0.6, (p) => bear(p, shop, 'cut'));
    pen.box(shop.wood, 0.12, -0.27, 0.6, 0.04, 0.01);
    for (const x of [0.18, 0.62]) pen.box(deep(look, shop.wood, 0.25), x, -0.23, 0.035, 0.25);
    drape(pen, shop, tones, 0.2, 0.62, -0.3, () => -0.1, 2.4, 0.5, 0);
    if (full) tailor(pen, shop, rand, 0.84, 0.02, 'carry', { mirror: true });
  },
  (pen, shop, rand, tones, full) => {
    // The machine runs all night
    const { look } = shop;
    pen.box(shop.wood, -0.28, -0.24, 0.62, 0.04, 0.01);
    for (const x of [-0.24, 0.27]) pen.line(deep(look, shop.wood, 0.3), 0.026, [x, -0.2], [x, 0.02]);
    const iron = distinct(shop.sky, [look.single ? look.ink : near(look, 10, 0.46), look.pale], 80);
    pen.blob(iron, [[-0.12, -0.25], [-0.12, -0.42], [0, -0.49], [0.2, -0.48], [0.26, -0.4], [0.26, -0.25], [0.16, -0.25], [0.15, -0.37], [-0.01, -0.38], [-0.03, -0.25]]);
    pen.ball(shop.gold, 0.29, -0.4, 0.035, 0.065);
    pen.line(look.pale, 0.014, [-0.08, -0.26], [-0.08, -0.36]);
    drape(pen, shop, tones, -0.56, -0.12, -0.27, (u) => -0.02 - u * 0.05, 2.2, 0.8, 1);
    tailor(pen, shop, rand, 0.52, 0.02, { ...STANCES.sit, hands: [[0.22, -0.56], [0.28, -0.5]] }, { mirror: true });
    chair(pen, shop, 0.56, 0.02, -1);
    if (full) tailor(pen, shop, rand, -0.68, 0.02, { ...STANCES.carry, hands: [[0.24, -0.5], [0.3, -0.46]] }, {});
  },
];

/** The moon wants something for the window */
function moon(pen: Pen, shop: Workshop, tones: readonly string[], x: number, y: number, r: number) {
  const { look } = shop;
  const pale = lerpColor(look.pale, near(look, 48, 0.86), look.single ? 0.1 : 0.35);
  pen.at(x, y, r, (p) => {
    p.disc(lerpColor(shop.sky, pale, 0.18), 0, 0, 1.35);
    p.ball(pale, 0, 0, 1);
    for (const [cx, cy, cr] of [[-0.55, -0.5, 0.14], [0.6, 0.42, 0.18], [0.45, -0.62, 0.09], [-0.62, 0.42, 0.1]]) p.disc(deep(look, pale, 0.12), cx, cy, cr);
    for (const s of [-1, 1]) {
      p.disc(look.ink, s * 0.26, -0.1, 0.07, 0.1);
      p.disc(lerpColor(pale, look.single ? look.ink : near(look, 5, 0.5), 0.3), s * 0.46, 0.14, 0.13, 0.08);
    }
    p.arc(look.ink, 0.05, 0, 0.08, 0.2, 0.15 * Math.PI, 0.85 * Math.PI);
    // Window with small curtains of light
    p.box(shop.wood, -1.25, -1.32, 2.5, 0.13, 0.05);
    drape(p, shop, tones, -1.2, -0.66, -1.24, (u) => 0.55 - u * 0.5, 2, 0.7, 0);
    drape(p, shop, tones, 0.66, 1.2, -1.24, (u) => 0.05 + u * 0.5, 2, 0.7, 2);
  }, 0, false, 0.045);
}

// scheme-mode: semantic — a night made of ink and one foreground, foregrounds for the light and the clothes
export const auroraCurtainTailors: PatternGenerator = {
  name: 'aurora-curtain-tailors',
  displayName: 'Aurora Curtain Tailors',
  description:
    'Who sews the northern lights? A workshop on the ice: long folded curtains of light hang from rings, a hem has come down over the village, a seal holds the pins, a girl tries on the green, and the moon wants something for the window.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const curtainSize = getParam(options, paramDefs, 'curtainSize');
    const folds = getParam(options, paramDefs, 'folds');
    const tailors = getParam(options, paramDefs, 'tailors');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.43, 74);
    const [slideX, slideY, lightRoll] = rolls(forkRand(rand), 3);
    const sceneOf = dealer(forkRand(rand), SCENES.length);
    const [cellAt, lightAt, starAt] = [forkPlaces(rand), forkPlaces(rand), forkPlaces(rand)];

    const high = 1.16 * curtainSize;
    const blue = look.single ? look.brights[0] : nearestHue(look.brights, 225);
    const sky = toned(look, lerpColor(blue, ink, 0.55), look.single ? 0.2 : 0.17);
    const glow = (hue: number, level: number) => (look.single ? toned(look, look.brights[0], level) : near(look, hue, level));
    const ramps = [[280, 200, 165, 140, 100], [220, 260, 320, 350, 40], [240, 210, 180, 150, 60], [340, 300, 200, 160, 130]];
    const shop: Workshop = {
      look,
      sky,
      ice: lerpColor(sky, pale, 0.6),
      snow: lerpColor(pale, blue, 0.14),
      cloths: look.brights.map((color) => toned(look, color, 0.52)),
      gold: lerpColor(near(look, 46, 0.8), pale, 0.2),
      wood: toned(look, near(look, 24, 0.5), 0.46),
      rail: (high + 0.13) / 1.05,
      lights: ramps.map((ramp) => ramp.map((hue, k) => lerpColor(glow(hue, look.single ? 0.42 + k * 0.1 : 0.42 + k * 0.07), sky, [0.55, 0.3, 0.12, 0, 0][k]))),
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const across = 1.62;
    const down = high + 0.44;
    const [offX, offY] = [(slideX - 0.5) * across, 0.62 + (slideY - 0.5) * 0.3];

    for (const row of span(-halfY, halfY, down, offY)) {
      const ground = offY + row * down;
      const rail = ground - high - 0.1;
      if (rail - 0.3 > halfY || ground + 0.6 < -halfY) continue;
      const shift = offX + wrap(row, 2) * across * 0.5 + (wrap(row * 3, 5) - 2) * 0.06;
      const cols = span(-halfX, halfX, across, shift);
      pen.flat(sky, -halfX - 0.1, rail - 0.12, halfX * 2 + 0.2, down + 0.3);
      for (const col of cols) for (let i = 0; i < 9; i++) {
        const [x, y, r] = rolls(starAt(row, col, i), 3);
        pen.disc(lerpColor(pale, sky, 0.25), shift + (col - 0.5 + x) * across, rail + y * high * 0.9, 0.007 + r * 0.008);
      }
      // Hills of ice far off
      for (const col of span(-halfX, halfX, 0.7, shift)) {
        const [h, w] = rolls(starAt(row, col, 40), 2);
        const [x, tall, wide] = [shift + col * 0.7, 0.18 + h * 0.2, 0.34 + w * 0.2];
        pen.facet(lerpColor(sky, pale, 0.2), [x - wide, ground], [x - wide * 0.3, ground - tall], [x + 0.03, ground - tall * 0.8], [x + wide * 0.3, ground - tall * 1.05], [x + wide, ground]);
        pen.facet(lerpColor(sky, pale, 0.34), [x + wide * 0.3, ground - tall * 1.05], [x + wide * 0.12, ground], [x + wide, ground]);
      }
      // Curtains in pairs, with a gap now and then for the moon
      for (const col of cols) {
        const [wide, sway, bare, phase, tint] = rolls(lightAt(row, col), 5);
        const x = shift + (col - 0.5) * across;
        const tones = shop.lights[wrap(Math.floor(lightRoll * 4 + tint * 1.6) + col + row * 2, shop.lights.length)];
        if (wrap(col + row * 2, 3) === 0) {
          moon(pen, shop, tones, x, rail + 0.5 + bare * 0.1, 0.27);
          continue;
        }
        const w = across * (0.8 + wide * 0.22);
        const spots = drape(pen, shop, tones, x - w / 2, x + w / 2, rail + 0.03, (u) => ground - 0.4 + Math.sin(u * 5 + sway * 6) * 0.1, w * (2.4 + folds * 3.4), 0.45 + folds * 0.62, phase * TAU);
        const rings = Math.round(w / 0.13);
        for (let i = 0; i <= rings; i++) pen.arc(shop.gold, 0.013, spots[Math.round((i / rings) * (spots.length - 1))].top, rail + 0.012, 0.03, 0, TAU);
      }
      pen.limb(shop.ice, [[-halfX - 0.1, rail], [halfX + 0.1, rail]], [0.02, 0.02]);
      // Ice and snow
      pen.form(shop.snow, (c) => {
        c.moveTo(-halfX - 0.1, ground + 0.5);
        c.lineTo(-halfX - 0.1, ground - 0.03);
        for (const i of span(-halfX, halfX, 0.55, shift)) c.quadraticCurveTo(shift + (i + 0.5) * 0.55, ground - 0.085 + wrap(i, 2) * 0.04, shift + (i + 1) * 0.55, ground - 0.035);
        c.lineTo(halfX + 0.1, ground + 0.5);
        c.closePath();
      });
      for (const col of cols) {
        // The light falls on the snow
        const tones = shop.lights[wrap(Math.floor(lightRoll * 4) + col + row * 2, shop.lights.length)];
        pen.disc(lerpColor(shop.snow, tones[3], 0.5), shift + (col - 0.5) * across, ground + 0.1, across * 0.4, 0.06);
        pen.disc(lerpColor(shop.snow, tones[4], 0.75), shift + (col - 0.5) * across, ground + 0.1, across * 0.25, 0.034);
      }
      pen.form(shop.ice, (c) => {
        c.moveTo(-halfX - 0.1, ground + 0.5);
        c.lineTo(-halfX - 0.1, ground + 0.2);
        for (const i of span(-halfX, halfX, 0.31, shift)) {
          c.lineTo(shift + (i + 0.4) * 0.31, ground + 0.17 + wrap(i, 3) * 0.02);
          c.lineTo(shift + (i + 1) * 0.31, ground + 0.21);
        }
        c.lineTo(halfX + 0.1, ground + 0.5);
        c.closePath();
      }, 0);
      for (const col of cols) {
        const own = cellAt(row, col);
        const [there, full, side, tint] = rolls(own, 4);
        const crew = forkRand(own);
        const tones = shop.lights[Math.floor(tint * shop.lights.length)];
        pen.at(shift + col * across, ground + 0.06, 1.05, (spot) => {
          if (there < tailors + 0.1) SCENES[sceneOf(col + row * 3)](spot, shop, crew, tones, full < tailors);
          else tailor(spot, shop, crew, 0, 0.02, 'akimbo');
        }, 0, side < 0.45);
      }
    }
    ctx.restore();
  },
};
