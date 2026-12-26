import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'kettleSize', label: 'Kettle Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'transformation', label: 'Transformation', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'teaRoom', label: 'Tea Room (guests and shelves)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

type Area = readonly [number, number, number, number];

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

type Weave = 'stripes' | 'bands' | 'checks' | 'dots' | 'diamonds' | 'zigzag' | 'scales' | 'triangles' | 'stars' | 'squares' | 'waves' | 'tartan' | 'flowers' | 'bricks' | 'steps' | 'eyes';

/** Fills an area with a woven or printed pattern. Clip it to the shape of the cloth. */
function weave(pen: Pen, kind: Weave, [x0, y0, x1, y1]: Area, base: string, second: string, third: string, step: number) {
  const { ctx } = pen;
  const s = Math.max(step, 5 / pen.pixel);
  pen.flat(base, x0, y0, x1 - x0, y1 - y0);
  const [cols, rows] = [Math.ceil((x1 - x0) / s), Math.ceil((y1 - y0) / s)];
  const cells = (color: string, draw: (x: number, y: number, i: number, j: number) => void, test: (i: number, j: number) => boolean = () => true) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let j = 0; j < rows; j++) for (let i = -1; i <= cols; i++) if (test(i, j)) draw(x0 + (i + 0.5) * s, y0 + (j + 0.5) * s, i, j);
    ctx.fill();
  };
  const odd = (i: number, j: number) => (i + j) % 2 === 0;
  const shape = (x: number, y: number, ...points: Dot[]) => {
    points.forEach(([dx, dy], i) => (i ? ctx.lineTo(x + dx * s, y + dy * s) : ctx.moveTo(x + dx * s, y + dy * s)));
    ctx.closePath();
  };
  const round = (x: number, y: number, r: number) => {
    ctx.moveTo(x + r * s, y);
    ctx.arc(x, y, r * s, 0, TAU);
  };
  if (kind === 'stripes') for (let i = 0; i < cols; i++) pen.flat(i % 3 ? second : third, x0 + (i + 0.25) * s, y0, s * (i % 3 ? 0.5 : 0.22), y1 - y0);
  else if (kind === 'bands') for (let j = 0; j < rows; j++) pen.flat(j % 3 ? second : third, x0, y0 + (j + 0.25) * s, x1 - x0, s * (j % 3 ? 0.5 : 0.22));
  else if (kind === 'checks') {
    cells(second, (x, y) => ctx.rect(x - s / 2, y - s / 2, s, s), odd);
    cells(third, (x, y) => round(x, y, 0.17), odd);
  } else if (kind === 'dots') cells(second, (x, y, i) => round(x, y, i % 2 ? 0.3 : 0.17));
  else if (kind === 'diamonds') {
    cells(second, (x, y) => shape(x, y, [0, -0.95], [0.95, 0], [0, 0.95], [-0.95, 0]), (i, j) => odd(i, j) && j % 2 === 0);
    cells(third, (x, y) => shape(x, y, [0, -0.45], [0.45, 0], [0, 0.45], [-0.45, 0]), (i, j) => odd(i, j) && j % 2 === 0);
    cells(third, (x, y) => shape(x, y, [0, -0.3], [0.3, 0], [0, 0.3], [-0.3, 0]), (i, j) => odd(i, j) && j % 2 !== 0);
  } else if (kind === 'zigzag' || kind === 'waves') for (let j = -1; j <= rows; j++) pen.stroke(j % 2 ? second : third, s * (j % 2 ? 0.4 : 0.22), (c) => {
    for (let i = -1; i <= cols + 1; i++) {
      const [x, y] = [x0 + i * s, y0 + (j + (i % 2 ? 0.25 : 0.8)) * s];
      if (i < 0) c.moveTo(x, y);
      else if (kind === 'zigzag') c.lineTo(x, y);
      else c.bezierCurveTo(x - s / 2, y0 + (j + (i % 2 ? 0.8 : 0.25)) * s, x - s / 2, y, x, y);
    }
  });
  else if (kind === 'scales') for (let j = 0; j <= rows * 2 + 1; j++) for (let i = -1; i <= cols; i++) {
    const [x, y] = [x0 + (i + (j % 2 ? 0.5 : 0)) * s, y0 + j * s * 0.5];
    pen.disc(third, x, y, s * 0.52);
    pen.disc(j % 4 < 2 ? second : base, x, y, s * 0.4);
    if (pen.pixel * s > 12) pen.disc(third, x, y, s * 0.18);
  }
  else if (kind === 'triangles') {
    cells(second, (x, y) => shape(x, y, [-0.5, 0.5], [0, -0.5], [0.5, 0.5]));
    cells(third, (x, y) => shape(x, y, [-0.18, 0.5], [0, 0.12], [0.18, 0.5]));
  } else if (kind === 'stars') {
    const star = (r: number, inner: number): Dot[] => Array.from({ length: 16 }, (_, k) => polar(k % 2 ? inner : r, (k / 16) * TAU));
    cells(second, (x, y) => shape(x, y, ...star(0.98, 0.7)), (i, j) => i % 2 === 0 && j % 2 === 0);
    cells(third, (x, y) => shape(x, y, ...star(0.52, 0.32)), (i, j) => i % 2 === 0 && j % 2 === 0);
    cells(second, (x, y) => shape(x, y, [0, -0.4], [0.4, 0], [0, 0.4], [-0.4, 0]), (i, j) => i % 2 !== 0 && j % 2 !== 0);
  } else if (kind === 'squares') {
    cells(second, (x, y) => ctx.rect(x - s * 0.8, y - s * 0.8, s * 1.6, s * 1.6), (i, j) => i % 2 === 0 && j % 2 === 0);
    cells(base, (x, y) => ctx.rect(x - s * 0.5, y - s * 0.5, s, s), (i, j) => i % 2 === 0 && j % 2 === 0);
    cells(third, (x, y) => ctx.rect(x - s * 0.26, y - s * 0.26, s * 0.52, s * 0.52), (i, j) => i % 2 === 0 && j % 2 === 0);
  } else if (kind === 'tartan') {
    for (let i = 0; i < cols; i += 2) pen.flat(withAlpha(second, 0.6), x0 + i * s, y0, s, y1 - y0);
    for (let j = 0; j < rows; j += 2) pen.flat(withAlpha(second, 0.6), x0, y0 + j * s, x1 - x0, s);
    for (let i = 1; i < cols; i += 2) pen.flat(third, x0 + (i + 0.42) * s, y0, s * 0.16, y1 - y0);
    for (let j = 1; j < rows; j += 2) pen.flat(third, x0, y0 + (j + 0.42) * s, x1 - x0, s * 0.16);
  } else if (kind === 'flowers') {
    cells(second, (x, y) => {
      for (let k = 0; k < 5; k++) round(x + Math.cos(k * 1.257) * s * 0.42, y + Math.sin(k * 1.257) * s * 0.42, 0.32);
    }, (i, j) => odd(i, j) && j % 2 === 0);
    cells(third, (x, y) => round(x, y, 0.26), (i, j) => odd(i, j) && j % 2 === 0);
    cells(third, (x, y) => round(x, y, 0.15), (i, j) => odd(i, j) && j % 2 !== 0);
  } else if (kind === 'bricks') cells(second, (x, y, _, j) => ctx.roundRect(x - s * 0.9 + (j % 2) * s, y - s * 0.38, s * 1.8, s * 0.76, s * 0.12), (i) => i % 2 === 0);
  else if (kind === 'steps') {
    cells(second, (x, y) => {
      ctx.rect(x - s, y - s * 0.34, s * 2, s * 0.68);
      ctx.rect(x - s * 0.34, y - s, s * 0.68, s * 2);
    }, (i, j) => (i + j) % 4 === 0 && j % 2 === 0);
    cells(third, (x, y) => ctx.rect(x - s * 0.3, y - s * 0.3, s * 0.6, s * 0.6), (i, j) => (i + j) % 4 === 0 && j % 2 === 0);
    cells(third, (x, y) => ctx.rect(x - s * 0.4, y - s * 0.4, s * 0.8, s * 0.8), (i, j) => Math.abs(i + j) % 4 === 2 && j % 2 === 0);
  } else if (kind === 'eyes') {
    cells(second, (x, y) => {
      ctx.moveTo(x + s * 0.95, y);
      ctx.ellipse(x, y, s * 0.95, s * 0.46, 0, 0, TAU);
    }, (i, j) => odd(i, j));
    cells(third, (x, y) => round(x, y, 0.27), (i, j) => odd(i, j));
  }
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

const hang = (pen: Pen, color: string, width: number, a: Dot, b: Dot, drop: number) => pen.stroke(color, width, (c) => {
  c.moveTo(...a);
  c.quadraticCurveTo((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + drop * 2, ...b);
});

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

/** Collar and sash of a kimono, on the chest */
const sash = (color: string, collar: string) => (p: Pen) => {
  p.line(collar, 0.022, [-0.05, 0], [0.02, 0.13]);
  p.line(collar, 0.022, [0.05, 0], [0, 0.09]);
  p.flat(color, -0.1, 0.17, 0.2, 0.075, 0.01);
};

/** Steam in thick curls that rises from (x, y) */
function steam(pen: Pen, color: string, x: number, y: number, size: number, lean = 1) {
  const curl = (dx: number, dy: number, s: number, side: number) => {
    const at = (a: number, b: number): Dot => [x + dx + a * s * side, y + dy + b * s];
    pen.curve(color, 0.07 * s, [at(0, 0), at(0.1, -0.14), at(-0.02, -0.32), at(0.03, -0.5), at(0.2, -0.56), at(0.29, -0.43), at(0.2, -0.34), at(0.13, -0.42)]);
  };
  curl(0, 0, size, lean);
  curl(-0.14 * size * lean, 0, size * 0.6, -lean);
}

interface Room {
  look: Look;
  wall: string;
  wood: string;
  iron: string[];
  fur: string;
  belly: string;
  mask: string;
  steam: string;
  cloths: string[];
  tea: string;
  gold: string;
  /** How far the changing has gone in this room, 0 to 1 */
  change: number;
}

// ── The kettle and what it turns into. One unit is the width of a kettle; it stands on y = 0. ─────────

type Trick = 'stand' | 'run' | 'fan' | 'shy' | 'pour' | 'sleep' | 'peep';

/** Round iron belly with rows of knobs */
function belly(pen: Pen, room: Room, iron: string, y: number, rx: number, ry: number, fade = 0) {
  const { look } = room;
  const trace = (c: Ctx) => {
    c.moveTo(-rx * 0.5, y - ry);
    c.bezierCurveTo(-rx * 1.1, y - ry * 0.9, -rx * 1.16, y + ry * 0.5, -rx * 0.6, y + ry);
    c.lineTo(rx * 0.6, y + ry);
    c.bezierCurveTo(rx * 1.16, y + ry * 0.5, rx * 1.1, y - ry * 0.9, rx * 0.5, y - ry);
    c.closePath();
  };
  pen.form(iron, trace);
  pen.clip(trace, () => {
    pen.disc(light(look, iron, 0.14), -rx * 0.25, y - ry * 0.35, rx * 0.8, ry * 0.7);
    const [knob, dark] = [light(look, iron, 0.42), deep(look, iron, 0.45)];
    const rows = pen.pixel > 60 ? 5 : 3;
    for (let j = 0; j < rows; j++) for (let i = -4; i <= 4; i++) {
      const v = -0.62 + (j / (rows - 1)) * 1.15;
      const a = ((i + (j % 2) * 0.5) / 4.2) * 1.35;
      const [kx, ky] = [Math.sin(a) * rx * 1.02 * Math.sqrt(Math.max(0, 1 - v * v * 0.35)), y + v * ry];
      if (fade > 0 && Math.abs(kx) < rx * 0.5 * fade) continue;
      pen.disc(dark, kx + 0.012, ky + 0.014, 0.036 * Math.max(0.35, Math.cos(a)), 0.036);
      pen.disc(knob, kx, ky, 0.03 * Math.max(0.35, Math.cos(a)), 0.03);
    }
  });
}

function tail(pen: Pen, room: Room, x: number, y: number, lift: number, size = 1) {
  const points: Dot[] = [[x, y], [x - 0.2 * size, y + 0.02], [x - 0.42 * size, y - 0.12 - lift * 0.5], [x - 0.42 * size, y - 0.34 - lift]];
  const wide = [0.05, 0.12, 0.15, 0.03].map((w) => w * size);
  pen.limb(room.fur, points, wide);
  const spots = sampleLimb(points, wide, 5);
  for (const i of [5, 8, 11]) {
    const [[px, py, r], [nx, ny]] = [spots[i], spots[i + 1]];
    const a = Math.atan2(ny - py, nx - px) + Math.PI / 2;
    pen.line(room.mask, 0.055 * size, [px + Math.cos(a) * r * 0.86, py + Math.sin(a) * r * 0.86], [px - Math.cos(a) * r * 0.86, py - Math.sin(a) * r * 0.86]);
  }
}

/** A raccoon dog's head with a radius of one */
function face(head: Pen, room: Room, mood: 'glad' | 'shy' | 'sleep' | 'keen') {
  const { look, fur, mask } = room;
  for (const s of [-1, 1]) {
    head.ball(mask, s * 0.72, -0.72, 0.34);
    head.disc(fur, s * 0.7, -0.66, 0.17);
  }
  head.blob(fur, [[0, -0.92], [0.7, -0.72], [1.12, 0.05], [1.2, 0.42], [0.62, 0.78], [0, 0.88], [-0.62, 0.78], [-1.2, 0.42], [-1.12, 0.05], [-0.7, -0.72]]);
  for (const s of [-1, 1]) {
    head.disc(mask, s * 0.52, 0.06, 0.42, 0.3, s * 0.5);
    if (mood === 'keen' || mood === 'glad') {
      head.disc(look.single ? look.pale : lerpColor(look.pale, fur, 0.1), s * 0.44, 0, 0.15, 0.17);
      head.disc(look.ink, s * 0.44 + 0.03, 0.01, 0.1, 0.12);
    } else head.arc(look.pale, 0.09, s * 0.46, mood === 'sleep' ? -0.06 : 0.08, 0.17, mood === 'sleep' ? 0.1 * Math.PI : 1.1 * Math.PI, mood === 'sleep' ? 0.9 * Math.PI : 1.9 * Math.PI);
    if (mood === 'shy') head.disc(look.single ? lerpColor(fur, look.pale, 0.5) : near(look, 355, 0.6), s * 0.86, 0.42, 0.22, 0.14);
  }
  head.disc(room.belly, 0, 0.4, 0.42, 0.34);
  head.disc(look.ink, 0, 0.22, 0.17, 0.12);
  if (mood === 'glad') head.form(look.ink, (c) => {
    c.moveTo(-0.22, 0.42);
    c.quadraticCurveTo(0, 0.46, 0.22, 0.42);
    c.quadraticCurveTo(0, 0.84, -0.22, 0.42);
  }, 0);
  else head.arc(look.ink, 0.07, 0, 0.4, 0.18, 0.15 * Math.PI, 0.85 * Math.PI);
}

function lid(pen: Pen, room: Room, iron: string, x: number, y: number, w: number, turn = 0) {
  pen.at(x, y, w, (p) => {
    p.form(deep(room.look, iron, 0.12), (c) => {
      c.moveTo(-0.5, 0);
      c.quadraticCurveTo(-0.4, -0.24, 0, -0.26);
      c.quadraticCurveTo(0.4, -0.24, 0.5, 0);
      c.closePath();
    });
    p.ball(room.gold, 0, -0.33, 0.1);
  }, turn);
}

/** Six steps, from a kettle (0) to a raccoon dog (5) */
function kettle(pen: Pen, room: Room, iron: string, step: number, trick: Trick) {
  const { look, fur, mask } = room;
  const [stroke, foot] = [0.055, mask];
  const running = trick === 'run';
  const up = step >= 2 ? (running ? 0.26 : 0.13) : 0.05;
  const centre = -up - 0.33;
  if (step >= 1) tail(pen, room, -0.34, centre + 0.18, trick === 'run' ? 0.12 : 0, step >= 4 ? 1.15 : 0.9);
  // Handle
  if (step <= 3) {
    // It has to go round the head as soon as there is one
    const [w, h] = step === 3 ? [0.4, 0.56] : [0.32, 0.36];
    for (const [color, wide] of [[deep(look, iron, 0.75), stroke + 0.03], [room.wood, stroke]] as const) pen.stroke(color, wide, (c) => c.ellipse(0, centre - 0.22, w, h, 0, Math.PI * 1.04, TAU - 0.13));
  }
  if (step >= 2) {
    const ways: Dot[][] = running ? [[[-0.16, centre + 0.24], [-0.34, centre + 0.38], [-0.48, centre + 0.32]], [[0.16, centre + 0.24], [0.24, centre + 0.4], [0.36, -0.03]]] : [[[-0.17, centre + 0.24], [-0.18, -0.04]], [[0.17, centre + 0.24], [0.18, -0.04]]];
    ways.forEach((way, i) => {
      pen.limb(foot, way, way.map(() => 0.062));
      const [x, y] = way[way.length - 1];
      pen.ball(foot, x + 0.05, y, 0.11, 0.055, running && !i ? 1.1 : 0);
    });
  } else for (const x of [-0.2, 0, 0.2]) pen.box(deep(look, iron, 0.4), x - 0.035, -0.09, 0.07, 0.09, 0.02);
  // Spout
  if (step <= 4) pen.limb(iron, [[0.36, centre + 0.04], [0.52, centre - 0.08], [0.6, centre - 0.25]], [0.085, 0.055, 0.045]);
  if (step >= 5) {
    pen.ball(fur, 0, centre, 0.44, 0.38);
    pen.disc(room.belly, 0.02, centre + 0.04, 0.33, 0.29);
    pen.disc(mask, 0.02, centre + 0.12, 0.025);
  } else {
    belly(pen, room, iron, centre, 0.42, 0.33, step >= 4 ? 1 : 0);
    if (step >= 4) pen.disc(room.belly, 0.02, centre + 0.05, 0.24, 0.23);
  }
  if (step <= 2) {
    pen.box(iron, -0.22, centre - 0.37, 0.44, 0.07, 0.02);
    lid(pen, room, iron, 0, centre - 0.36, 0.42);
    if (step >= 2) for (const s of [-1, 1]) {
      pen.ball(mask, s * 0.2, centre - 0.43, 0.09, 0.1);
      pen.disc(fur, s * 0.2, centre - 0.42, 0.045, 0.05);
    }
    if (step >= 1) for (const s of [-1, 1]) {
      // Something looks out of the iron
      pen.disc(look.pale, s * 0.11 + 0.05, centre - 0.02, 0.055, 0.062);
      pen.disc(look.ink, s * 0.11 + 0.065, centre - 0.015, 0.032, 0.038);
    }
  } else {
    const mood = trick === 'shy' ? 'shy' : trick === 'sleep' ? 'sleep' : trick === 'run' || trick === 'pour' ? 'keen' : 'glad';
    pen.at(0.03, centre - 0.44, step >= 4 ? 0.27 : 0.23, (head) => face(head, room, mood), trick === 'shy' ? 0.16 : 0, false, 0.07);
    if (step <= 4) lid(pen, room, iron, 0.03, centre - (step >= 4 ? 0.66 : 0.62), 0.34, 0.12);
    else pen.blob(near(look, 130, 0.5), [[-0.04, centre - 0.66], [0.02, centre - 0.82], [0.16, centre - 0.86], [0.12, centre - 0.72]]);
  }
  if (step >= 3) {
    const paws: Dot[][] = trick === 'fan' ? [[[-0.34, centre - 0.14], [-0.52, centre - 0.26], [-0.56, centre - 0.46]], [[0.34, centre - 0.14], [0.56, centre - 0.2], [0.66, centre - 0.42]]]
      : trick === 'shy' ? [[[-0.36, centre - 0.12], [-0.3, centre - 0.02], [-0.1, centre - 0.26]], [[0.36, centre - 0.12], [0.36, centre - 0.02], [0.17, centre - 0.26]]]
      : trick === 'run' ? [[[-0.36, centre - 0.12], [-0.52, centre - 0.02], [-0.58, centre - 0.16]], [[0.34, centre - 0.14], [0.52, centre - 0.12], [0.62, centre - 0.26]]]
      : [[[-0.36, centre - 0.12], [-0.46, centre + 0.04], [-0.3, centre + 0.14]], [[0.36, centre - 0.12], [0.46, centre + 0.04], [0.28, centre + 0.14]]];
    if (trick === 'fan') pen.at(0.68, centre - 0.46, 0.34, (p) => {
      p.form(room.gold, (c) => {
        c.moveTo(0, 0);
        c.arc(0, 0, 0.8, -2.2, -0.2);
        c.closePath();
      });
      for (const a of [-1.9, -1.55, -1.2, -0.85, -0.5]) p.line(look.pale, 0.045, polar(0.15, a), polar(0.74, a));
      p.disc(near(look, 5, 0.5), ...polar(0.5, -1.2), 0.17);
    });
    for (const way of paws) {
      pen.limb(step >= 4 ? fur : mask, way, [0.075, 0.062, 0.055]);
      pen.ball(mask, ...way[way.length - 1], 0.062);
    }
  }
}

// ── Guests ─────────

function guest(pen: Pen, room: Room, rand: Rand, x: number, stance: Stance | Pose, role: Role & { monk?: boolean } = {}, size = 0.5) {
  const { look } = room;
  const { monk, ...own } = role;
  const roll = rand();
  const [base, trim, small] = clothColors(look, room.cloths, roll, room.wall);
  const skin = pick(look.skins, (roll * 7.7) % 1);
  who(pen, rand, x, 0, size, stance, {
    top: base,
    low: deep(look, base, 0.12),
    trim,
    legs: 'robe',
    sleeve: 0.95,
    skin,
    ...(monk ? { hair: skin, style: 7, hat: 'none' as const, cloth: 0, build: 1.2 } : {}),
    behind: room.wall,
    ...own,
    extra: { ...own.extra, chest: sash(monk ? room.gold : distinct(base, [small, look.pale, look.ink], 80), look.pale) },
  });
}

const bowl = (room: Room) => (p: Pen) => {
  p.form(room.tea, (c) => {
    c.moveTo(-0.075, -0.06);
    c.lineTo(0.075, -0.06);
    c.quadraticCurveTo(0.06, 0.03, 0, 0.03);
    c.quadraticCurveTo(-0.06, 0.03, -0.075, -0.06);
    c.closePath();
  });
  p.line(room.look.pale, 0.014, [-0.05, -0.03], [0.05, -0.03]);
};

type Scene = (pen: Pen, room: Room, rand: Rand, iron: string, full: boolean, size: number) => void;

const SCENES: readonly Scene[] = [
  (pen, room, rand, iron, full, size) => {
    // Put on the fire, it grows a tail
    const { look } = room;
    pen.poly(deep(look, room.wood, 0.45), [[-0.42, 0.06], [-0.34, -0.03], [0.34, -0.03], [0.42, 0.06]]);
    for (const [x, h] of [[-0.14, 0.12], [0, 0.17], [0.13, 0.13]]) pen.blob(x ? near(look, 12, 0.6) : room.gold, [[x - 0.05, 0], [x - 0.035, -h * 0.5], [x + 0.01, -h], [x + 0.045, -h * 0.4], [x + 0.05, 0]], 0.006);
    steam(pen, room.steam, 0.34 * size, -0.62 * size, 0.62);
    pen.at(0, -0.09, 0.78 * size, (p) => kettle(p, room, iron, room.change > 0.45 ? 2 : 1, 'stand'));
    guest(pen, room, rand, -0.68, 'kneel', { extra: { held: [null, (p) => p.line(room.wood, 0.03, [-0.04, 0.03], [0.22, -0.12])] } });
    if (full) guest(pen, room, rand, 0.68, 'kneel', { mirror: true, mood: 'open' });
  },
  (pen, room, rand, iron, _full, size) => {
    // It runs, and a monk comes after it with the lid
    const { look } = room;
    for (const [y, k] of [[-0.14, 1], [-0.28, 0.7], [-0.42, 0.9]]) pen.line(lerpColor(room.wall, look.pale, 0.65), 0.018, [-0.16 - k * 0.12, y], [0, y]);
    pen.at(0.36, -0.02, 0.76 * size, (p) => kettle(p, room, iron, room.change > 0.4 ? 3 : 2, 'run'), -0.08);
    guest(pen, room, rand, -0.5, { ...STANCES.run, hands: [[0.24, -0.98], [0.36, -0.82]], mood: 'open' }, { monk: true, extra: { held: [null, (p) => lid(p, room, iron, 0.03, -0.02, 0.26, 0.3)] } }, 0.56);
  },
  (pen, room, rand, iron, full, size) => {
    // One dances on a rope
    const { look } = room;
    for (const s of [-1, 1]) {
      pen.line(room.wood, 0.03, [s * 0.74, 0.02], [s * 0.6, -0.36]);
      pen.line(room.wood, 0.03, [s * 0.46, 0.02], [s * 0.6, -0.36]);
    }
    hang(pen, room.gold, 0.02, [-0.6, -0.34], [0.6, -0.34], 0.05);
    pen.at(0, -0.27, 0.7 * size, (p) => {
      p.at(-0.56, -0.92, 1, (q) => {
        q.line(room.wood, 0.03, [0, 0.12], [0, -0.42]);
        q.form(near(look, 5, 0.52), (c) => {
          c.moveTo(-0.36, -0.28);
          c.quadraticCurveTo(-0.1, -0.44, 0, -0.52);
          c.quadraticCurveTo(0.1, -0.44, 0.36, -0.28);
          c.quadraticCurveTo(0, -0.18, -0.36, -0.28);
        });
        for (const x of [-0.18, 0, 0.18]) q.line(look.pale, 0.02, [0, -0.5], [x, -0.25]);
      }, -0.12);
      kettle(p, room, iron, room.change > 0.5 ? 4 : 3, 'fan');
    });
    if (full) for (const s of [-1, 1]) guest(pen, room, rand, s * 0.3, 'wave', { child: true, mirror: s > 0, face: 0 }, 0.42);
  },
  (pen, room, rand, iron, full, size) => {
    // Half a kettle still, and embarrassed
    pen.at(0.02, 0, 0.8 * size, (p) => kettle(p, room, iron, 3, 'shy'));
    guest(pen, room, rand, -0.62, { ...STANCES.point, mood: 'laugh' });
    if (full) guest(pen, room, rand, 0.66, { ...STANCES.reach, hands: [[0.1, -0.72], [0.12, -0.7]], mood: 'laugh' }, { mirror: true });
  },
  (pen, room, rand, iron, full, size) => {
    // Tea for the guests in the end
    const { look } = room;
    pen.at(-0.3, 0, 0.8 * size, (p) => {
      kettle(p, room, iron, 4, 'pour');
    });
    steam(pen, room.steam, 0.16, -0.36, 0.42);
    pen.stroke(room.tea, 0.022, (c) => {
      c.moveTo(-0.3 + 0.48 * size, -0.56 * size);
      c.quadraticCurveTo(0.17, -0.5 * size, 0.18, -0.2);
    });
    pen.box(room.wood, 0.04, -0.12, 0.3, 0.035, 0.01);
    for (const x of [0.08, 0.28]) pen.box(room.wood, x, -0.09, 0.025, 0.09);
    pen.at(0.18, -0.14, 1.1, bowl(room));
    guest(pen, room, rand, 0.62, 'kneel', { mirror: true, extra: { held: [null, bowl(room)] } });
    if (full) guest(pen, room, rand, -0.82, { ...STANCES.kneel, hands: [[0.14, -0.52], [0.17, -0.5]], mood: 'shut' }, { hair: lerpColor(look.pale, look.ink, 0.15), style: 2, extra: { held: [null, bowl(room)] } });
  },
  (pen, room, rand, iron, full, size) => {
    // Step by step
    const from = room.change > 0.6 ? 1 : 0;
    [from, from + 2, from + 4].forEach((step, i) => pen.at((i - 1) * 0.6 - 0.04, 0, 0.56 * size, (p) => kettle(p, room, iron, Math.min(5, step), i === 2 ? 'fan' : 'stand')));
    if (full) guest(pen, room, rand, 0.84, { ...STANCES.akimbo, hands: [[-0.06, -0.62], [0.08, -0.72]] }, { mirror: true, monk: true, face: -1, mood: 'puff' }, 0.52);
  },
  (pen, room, rand, iron, full, size) => {
    // Raccoon dog again, and very tired
    pen.at(-0.12, -0.06, 0.82 * size, (p) => {
      p.at(0, -0.08, 1, (q) => kettle(q, room, iron, 5, 'sleep'), -0.9);
    });
    lid(pen, room, iron, 0.32, 0, 0.32);
    if (full) guest(pen, room, rand, 0.64, 'squat', { mirror: true, child: true, mood: 'laugh', extra: { held: [null, (p) => p.line(room.gold, 0.02, [0, 0], [0.3, -0.12])] } }, 0.56);
    guest(pen, room, rand, -0.76, { ...STANCES.bow, mood: 'shut' }, { monk: true });
  },
];

// ── Sliding doors ─────────

function door(pen: Pen, room: Room, x: number, w: number, h: number, kind: number, tint: string) {
  const { look } = room;
  const paper = lerpColor(room.wall, look.pale, 0.42);
  pen.box(paper, x, -h, w, h + 0.02);
  if (kind === 0) {
    for (let i = 1; i < 4; i++) pen.line(room.wood, 0.01, [x + (w * i) / 4, -h], [x + (w * i) / 4, 0]);
    for (let j = 1; j < 6; j++) pen.line(room.wood, 0.01, [x, (-h * j) / 6], [x + w, (-h * j) / 6]);
  } else pen.clip((c) => c.rect(x, -h, w, h), () => {
    const soft = lerpColor(paper, tint, 0.42);
    if (kind === 1) for (const [dx, r] of [[0.1, 0.34], [0.75, 0.46], [0.45, 0.26]]) {
      pen.disc(soft, x + w * dx, 0.02, w * r * 1.3, h * r);
      pen.disc(lerpColor(paper, tint, 0.22), x + w * dx, 0.02, w * r * 0.9, h * r * 0.66);
    }
    else if (kind === 2) {
      pen.facet(soft, [x + w * 0.05, 0], [x + w * 0.55, -h * 0.62], [x + w * 1.1, 0]);
      pen.facet(paper, [x + w * 0.4, -h * 0.435], [x + w * 0.55, -h * 0.63], [x + w * 0.72, -h * 0.435], [x + w * 0.62, -h * 0.4], [x + w * 0.55, -h * 0.46], [x + w * 0.47, -h * 0.4]);
      pen.facet(lerpColor(paper, tint, 0.22), [x - w * 0.3, 0], [x + w * 0.12, -h * 0.36], [x + w * 0.6, 0]);
    } else if (kind === 3) weave(pen, 'scales', [x, -h * 0.45, x + w, 0.01], paper, soft, lerpColor(paper, tint, 0.22), 0.11);
    else {
      pen.disc(soft, x + w * 0.55, -h * 0.68, w * 0.3);
      for (let i = 0; i < 6; i++) pen.curve(soft, 0.014, [[x + w * (0.1 + i * 0.15), 0], [x + w * (0.14 + i * 0.15), -h * 0.28], [x + w * (0.26 + i * 0.15), -h * 0.44]]);
    }
  });
  pen.ball(deep(look, room.wood, 0.4), x + w * 0.9, -h * 0.42, 0.018, 0.028, 0, 0.004);
}

// scheme-mode: semantic — bg for walls and mats, foregrounds for iron, fur and robes
export const tanukiTeaKettle: PatternGenerator = {
  name: 'tanuki-tea-kettle',
  displayName: 'Tanuki Tea Kettle',
  description:
    'The iron kettle has a tail: put on the fire it grows feet and runs from the monk, dances on a rope with a fan, blushes while it is still half a kettle, and becomes a raccoon dog who serves tea in a room of sliding doors.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const kettleSize = getParam(options, paramDefs, 'kettleSize');
    const transformation = getParam(options, paramDefs, 'transformation');
    const teaRoom = getParam(options, paramDefs, 'teaRoom');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.42, 74);
    const [slideX, slideY, wallRoll, ironRoll] = rolls(forkRand(rand), 4);
    const sceneOf = dealer(forkRand(rand), SCENES.length);
    const [cellAt, doorAt, shelfAt] = [forkPlaces(rand), forkPlaces(rand), forkPlaces(rand)];

    const colors = look.brights;
    const hue = pick(colors, wallRoll);
    const walls = [hue, pick(colors, (wallRoll + 0.37) % 1)].map((color) => (night ? toned(look, lerpColor(bg, color, 0.5), 0.27) : toned(look, lerpColor(bg, color, 0.4), 0.8)));
    const irons = colors.map((color) => toned(look, lerpColor(color, ink, 0.3), night ? 0.44 : 0.3));
    const wood = toned(look, near(look, 24, 0.5), night ? 0.42 : 0.4);
    const base = {
      look,
      wood,
      iron: irons,
      fur: look.single ? toned(look, colors[0], 0.6) : lerpColor(near(look, 28, 0.56), toned(look, near(look, 28, 0.5), 0.6), 0.5),
      belly: lerpColor(pale, near(look, 40, 0.8), 0.25),
      mask: lerpColor(ink, near(look, 24, 0.3), 0.3),
      steam: night ? lerpColor(pale, bg, 0.25) : pale,
      cloths: colors.map((color) => toned(look, color, night ? 0.62 : 0.5)),
      tea: near(look, 110, 0.6),
      gold: near(look, 44, 0.76),
      change: transformation,
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down, high] = [2, 1.34, 0.94];
    const [offX, offY] = [(slideX - 0.5) * across, 0.36 + (slideY - 0.5) * 0.3];

    for (const row of span(-halfY, halfY, down, offY)) {
      const ground = offY + row * down;
      if (ground - high - 0.2 > halfY || ground + 0.3 < -halfY) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const wall = walls[wrap(row, 2)];
      const room: Room = { ...base, wall };
      const cols = span(-halfX, halfX, across, shift);
      const mat = night ? toned(look, lerpColor(bg, near(look, 80, 0.4), 0.5), 0.36) : lerpColor(pale, near(look, 72, 0.66), look.single ? 0.22 : 0.4);
      pen.at(0, ground - 0.1, 1, (back) => {
        back.flat(wall, -halfX - 0.1, -high - 0.2, halfX * 2 + 0.2, high + 0.3);
        for (const col of cols) for (let k = 0; k < 4; k++) {
          const [kind, tint] = rolls(doorAt(row, col, k), 2);
          const same = doorAt(row, col, Math.floor(k / 2) + 10)();
          door(back, room, shift + (col - 0.5 + k / 4) * across, across / 4, high - 0.16, Math.floor((kind < 0.3 ? kind / 0.3 : same) * 5), pick(colors, tint));
        }
        // Beam and shelf with the rest of the kettles
        back.box(wood, -halfX - 0.1, -high + 0.1, halfX * 2 + 0.2, 0.055);
        back.box(deep(look, wood, 0.3), -halfX - 0.1, -high - 0.24, halfX * 2 + 0.2, 0.09);
        for (const col of cols) {
          back.box(wood, shift + (col - 0.5) * across - 0.035, -high - 0.2, 0.07, high + 0.22);
          for (let i = 0; i < 5; i++) {
            const [there, stepRoll, tint, side] = rolls(shelfAt(row, col, i), 4);
            const x = shift + (col - 0.36 + i * 0.18) * across;
            if (there > teaRoom * 0.95) continue;
            const step = Math.floor(stepRoll * (1.4 + transformation * 2.4));
            back.at(x, -high + 0.1, 0.24, (p) => kettle(p, room, irons[Math.floor(tint * irons.length)], step, 'stand'), 0, side < 0.5, 0.03);
          }
        }
      });
      // Mats with dark borders
      pen.box(mat, -halfX - 0.1, ground - 0.1, halfX * 2 + 0.2, 0.31);
      for (const col of cols) for (const k of [0, 0.5]) pen.line(deep(look, near(look, 140, 0.4), 0.2), 0.022, [shift + (col + k) * across, ground - 0.095], [shift + (col + k) * across + (k ? 0.1 : -0.1), ground + 0.2]);
      pen.line(deep(look, near(look, 140, 0.4), 0.2), 0.022, [-halfX - 0.1, ground + 0.19], [halfX + 0.1, ground + 0.19]);
      pen.box(deep(look, wood, 0.25), -halfX - 0.1, ground + 0.2, halfX * 2 + 0.2, 0.05);

      for (const col of cols) {
        const cell = cellAt(row, col);
        const [crowd, side, tint] = rolls(cell, 3);
        const iron = irons[wrap(Math.floor(tint * 2 + ironRoll * 7) + col + row * 2, irons.length)];
        pen.at(shift + col * across, ground + 0.06, 1, (spot) => {
          SCENES[sceneOf(col + row * 3)](spot, room, forkRand(cell), iron, crowd < teaRoom, kettleSize);
        }, 0, side < 0.4);
      }
    }
    ctx.restore();
  },
};
