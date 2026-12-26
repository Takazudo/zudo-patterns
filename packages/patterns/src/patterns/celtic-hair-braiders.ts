import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'braidSize', label: 'Braid Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'plaiting', label: 'Plaiting', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'customers', label: 'Customers', min: 0.35, max: 1, step: 0.05, defaultValue: 0.95 },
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
  if (wear.child) {
    // No beards and no grey hair yet
    if (wear.style === 6) wear.style = 7;
    if (!own.hair && !pen.look.hairs.includes(wear.hair)) wear.hair = distinct(wear.skin, [...pen.look.hairs, pen.look.ink], 60);
  }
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

/** A small bird, one unit long, that looks to the right and stands on y = 0 */
function smallBird(pen: Pen, body: string, wing: string, beak: string, open = false) {
  const { look } = pen;
  for (const x of [-0.02, 0.1]) pen.line(beak, 0.035, [x, -0.2], [x + 0.02, 0]);
  pen.poly(wing, [[-0.3, -0.42], [-0.66, -0.3], [-0.62, -0.2], [-0.2, -0.24]]);
  pen.blob(body, [[-0.36, -0.36], [-0.1, -0.6], [0.1, -0.8], [0.34, -0.78], [0.42, -0.58], [0.3, -0.28], [0, -0.14]]);
  pen.blob(wing, [[0.08, -0.52], [-0.12, -0.56], [-0.42, -0.34], [-0.1, -0.24], [0.1, -0.34]]);
  if (open) {
    pen.poly(beak, [[0.38, -0.72], [0.62, -0.78], [0.42, -0.62]]);
    pen.poly(beak, [[0.4, -0.62], [0.58, -0.54], [0.36, -0.54]]);
  } else pen.poly(beak, [[0.4, -0.72], [0.64, -0.62], [0.4, -0.54]]);
  const eye = distinct(body, [look.ink, look.pale], 90);
  pen.disc(eye, 0.24, -0.66, 0.042);
}

interface Hall {
  look: Look;
  wall: string;
  wood: string;
  gold: string;
  cloths: string[];
  hairs: string[];
  /** Width of a braid */
  wide: number;
  /** Length of one crossing, in widths of a strand */
  step: number;
}

// ── Plaits ─────────

/**
 * How a plait is made. The strands lie in lanes side by side. In every step the lanes `j` and `j + 1`
 * change places when `i + j` is even, and the strand that goes up lies on top in even lanes. So each
 * strand goes over and under in turn. A break turns both strands back, which makes knots from a plait.
 */
interface Plan {
  lanes: number;
  wide: number;
  breaks?: (i: number, j: number) => boolean;
}
const PLANS: readonly Plan[] = [
  { lanes: 3, wide: 0.92 },
  { lanes: 4, wide: 1.1, breaks: (i, j) => j === 1 && wrap(i, 4) === 1 },
  { lanes: 5, wide: 1.25 },
  { lanes: 2, wide: 0.66 },
  { lanes: 5, wide: 1.3, breaks: (i, j) => (j === 1 && wrap(i, 6) === 3) || (j === 2 && wrap(i, 6) === 0) },
  { lanes: 4, wide: 1.1 },
  { lanes: 3, wide: 1, breaks: (i, j) => j === 0 && wrap(i, 4) === 2 },
  { lanes: 6, wide: 1.45, breaks: (i, j) => j === 2 && wrap(i, 4) === 2 },
];
const KNOTS = [4, 7, 1];

interface Tress {
  plan: number;
  path: readonly Dot[];
  /** Colours of the strands, one after the other */
  tones: readonly string[];
  size?: number;
  /** Parts of the braid, from 0 to 1, that are held together with a ring */
  rings?: readonly number[];
  /** Whether it ends with a bead and a loose tuft */
  end?: boolean;
}

function braid(pen: Pen, hall: Hall, { plan, path, tones, size = 1, rings = [], end = true }: Tress) {
  const { look, gold } = hall;
  const { lanes, wide, breaks } = PLANS[plan];
  const spots = sampleLimb(path, [0], 16);
  const sums = [0];
  for (let i = 1; i < spots.length; i++) sums.push(sums[i - 1] + Math.hypot(spots[i][0] - spots[i - 1][0], spots[i][1] - spots[i - 1][1]));
  const total = sums[sums.length - 1];
  const width = hall.wide * wide * size;
  const steps = Math.max(4, Math.round((total * lanes) / (hall.step * width)));
  /** The way across the braid at every place, evened out over some neighbours */
  const sides = spots.map((_, i): Dot => {
    const [c, d] = [spots[Math.max(0, i - 3)], spots[Math.min(spots.length - 1, i + 3)]];
    const far = Math.hypot(d[0] - c[0], d[1] - c[1]) || 1;
    return [-(d[1] - c[1]) / far, (d[0] - c[0]) / far];
  });
  let seg = 1;
  /** A place on the braid: along it from 0 to 1 and across it from -1 to 1 */
  const at = (u: number, v: number): Dot => {
    const goal = Math.max(0, Math.min(1, u)) * total;
    while (seg > 1 && sums[seg - 1] > goal) seg--;
    while (seg < sums.length - 1 && sums[seg] < goal) seg++;
    const [a, b] = [spots[seg - 1], spots[seg]];
    const k = (goal - sums[seg - 1]) / Math.max(1e-6, sums[seg] - sums[seg - 1]);
    const [[ax, ay], [bx, by]] = [sides[seg - 1], sides[seg]];
    const [nx, ny] = [mix(ax, bx, k), mix(ay, by, k)];
    const taper = Math.min(1, 0.45 + u * 5, 0.5 + (1 - u) * 4);
    return [mix(a[0], b[0], k) + nx * v * width * 0.5 * taper, mix(a[1], b[1], k) + ny * v * width * 0.5 * taper];
  };
  const gap = 2 / lanes;
  const lane = (j: number) => -1 + (j + 0.5) * gap;
  const fine = pen.pixel * width > 24 ? 8 : 3;
  const order = Array.from({ length: lanes }, (_, i) => i);
  const { ctx } = pen;
  const outline = Math.max(0.011 * size, 0.9 / pen.pixel);

  // The dark hair below closes the gaps
  ctx.fillStyle = deep(look, tones[0], 0.6);
  ctx.beginPath();
  for (const side of [-1, 1]) for (let k = 0; k <= steps * 3; k++) ctx.lineTo(...at(side < 0 ? k / steps / 3 : 1 - k / steps / 3, side * (1 - gap * 0.5)));
  ctx.closePath();
  ctx.fill();

  /** One step of one strand. Crossings are straight and turns are round, so that the parts meet. */
  const strand = (i: number, from: number, to: number, bend: number, tone: string) => {
    const middle: Dot[] = [];
    for (let k = -1; k <= fine + 1; k++) {
      const t = k < 0 ? -0.06 : k > fine ? 1.06 : k / fine;
      middle.push(at((i + t) / steps, mix(lane(from), lane(to), t) + bend * Math.sin(Math.PI * t) * gap * 0.3));
    }
    const [left, right]: [Dot[], Dot[]] = [[], []];
    const thin = Math.min(1, 0.55 + (i / steps) * 6, 0.5 + (1 - i / steps) * 4);
    const half = (width / lanes) * 0.55 * thin;
    middle.forEach(([x, y], k) => {
      const [c, d] = [middle[Math.max(0, k - 1)], middle[Math.min(middle.length - 1, k + 1)]];
      const far = Math.hypot(d[0] - c[0], d[1] - c[1]) || 1;
      const [nx, ny] = [(-(d[1] - c[1]) / far) * half, ((d[0] - c[0]) / far) * half];
      left.push([x + nx, y + ny]);
      right.push([x - nx, y - ny]);
    });
    ctx.fillStyle = tone;
    ctx.beginPath();
    for (const point of left) ctx.lineTo(...point);
    for (let k = right.length - 1; k >= 0; k--) ctx.lineTo(...right[k]);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = deep(look, tone, 0.7);
    ctx.lineWidth = outline;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const side of [left, right]) side.forEach((point, k) => (k ? ctx.lineTo(...point) : ctx.moveTo(...point)));
    ctx.stroke();
    if (fine > 3) {
      ctx.strokeStyle = light(look, tone, 0.35);
      ctx.lineWidth = (width / lanes) * 0.14;
      ctx.beginPath();
      middle.slice(2, -2).forEach((point, k) => (k ? ctx.lineTo(...point) : ctx.moveTo(...point)));
      ctx.stroke();
    }
  };

  for (let i = 0; i < steps; i++) {
    const lower: (() => void)[] = [];
    const upper: (() => void)[] = [];
    const next = [...order];
    for (let place = 0; place < lanes; place++) {
      const j = place;
      const tone = (id: number) => tones[id % tones.length];
      if ((i + j) % 2 === 0 && j + 1 < lanes) {
        const [a, b] = [order[j], order[j + 1]];
        if (breaks?.(i, j)) {
          lower.push(() => strand(i, j, j, 1, tone(a)), () => strand(i, j + 1, j + 1, -1, tone(b)));
        } else {
          const [up, down] = [() => strand(i, j, j + 1, 0, tone(a)), () => strand(i, j + 1, j, 0, tone(b))];
          upper.push(j % 2 ? down : up);
          lower.push(j % 2 ? up : down);
          [next[j], next[j + 1]] = [b, a];
        }
        place++;
      } else lower.push(() => strand(i, j, j, j ? 1 : -1, tone(order[j])));
    }
    for (const draw of [...lower, ...upper]) draw();
    order.splice(0, lanes, ...next);
  }
  const ring = (u: number, color: string, half: number) => {
    const [a, b] = [at(u, -0.98), at(u, 0.98)];
    pen.line(deep(look, color, 0.7), half * 2 + 0.02, a, b);
    pen.line(color, half * 2, a, b);
    pen.line(light(look, color, 0.5), half * 0.4, between(a, b, 0.15), between(a, b, 0.6));
  };
  for (const u of rings) ring(u, gold, 0.036 * size);
  if (end) {
    const [x, y] = at(1, 0);
    const [px, py] = at(0.97, 0);
    pen.at(x, y, size, (p) => {
      for (const s of [-1, 0, 1]) p.limb(tones[wrap(s, tones.length)], [[0, 0], [s * 0.035, 0.08], [s * 0.06, 0.15]], [0.03, 0.035, 0.008]);
      p.ball(gold, 0, 0, 0.05);
      p.disc(hall.cloths[0], 0, 0, 0.022);
    }, Math.atan2(y - py, x - px) - Math.PI / 2);
  }
}

// ── People and what they need ─────────

const comb = (color: string) => (p: Pen) => {
  p.box(color, -0.1, -0.05, 0.22, 0.05, 0.015);
  for (let i = 0; i < 6; i++) p.line(color, 0.017, [-0.085 + i * 0.037, -0.01], [-0.085 + i * 0.037, 0.06]);
};

interface Guest {
  /** Two or three tones of the same hair */
  hair: readonly string[];
  plan: number;
  knot: number;
  rand: Rand;
  full: boolean;
}

function stool(pen: Pen, hall: Hall, x: number, h: number) {
  for (const s of [-1, 1]) pen.line(deep(hall.look, hall.wood, 0.2), 0.04, [x + s * 0.09, -h], [x + s * 0.13, 0]);
  pen.box(hall.wood, x - 0.16, -h - 0.02, 0.32, 0.05, 0.02);
}

const DRESS = { sleeve: 0.95, hat: 'none' } as const;
const worker = (pen: Pen, hall: Hall, guest: Guest, x: number, stance: Stance | Pose, role: Role = {}, size = 0.8) => who(pen, guest.rand, x, 0, size, stance, { behind: hall.wall, colors: hall.cloths, ...DRESS, ...role });
/** Hands on the braid above them */
const HOLD: Pose = { ...STANCES.lift, hands: [[-0.31, -0.98], [0.31, -1.0]], arms: [1, -1], face: 0, mood: 'smile' };

/** Sits with the back to the braid. The hair starts at (x + 0.12, -0.6). */
function customer(pen: Pen, hall: Hall, { hair, rand }: Guest, x: number, role: Role = {}) {
  stool(pen, hall, x + 0.06, 0.22);
  return who(pen, rand, x, 0, 0.8, { ...STANCES.sit, hands: [[0.14, -0.4], [0.17, -0.36]] }, { behind: hall.wall, colors: hall.cloths, ...DRESS, hat: 'band', style: 0, hair: hair[0], mirror: true, mood: 'shut', ...role });
}

type Scene = (pen: Pen, hall: Hall, guest: Guest) => void;

const SCENES: readonly Scene[] = [
  // Long hair, two at work
  (pen, hall, guest) => {
    braid(pen, hall, { plan: guest.plan, tones: guest.hair, path: [[0.25, -0.62], [0.55, -0.88], [0.95, -0.98], [1.4, -0.84], [1.8, -0.96], [2.12, -0.84], [2.16, -0.5], [2.1, -0.24]], rings: [0.3, 0.72] });
    customer(pen, hall, guest, 0.22);
    worker(pen, hall, guest, 0.98, HOLD, { legs: 'skirt' });
    if (guest.full) worker(pen, hall, guest, 1.66, { ...HOLD, hands: [[-0.31, -0.92], [0.31, -0.98]], mood: 'open' }, { extra: { held: [null, comb(hall.gold)] } });
  },
  // The giant sits still, for once
  (pen, hall, guest) => {
    braid(pen, hall, { plan: guest.knot, size: 1.2, tones: guest.hair, path: [[0.46, -0.72], [0.98, -0.92], [1.4, -0.74], [1.82, -0.86], [2.08, -0.62], [2.06, -0.22]], rings: [0.92] });
    who(pen, guest.rand, 0.34, 0.02, 1.32, { hip: [0, -0.09], neck: [0, -0.4], hands: [[-0.17, -0.13], [0.17, -0.13]], feet: [[-0.24, -0.02], [0.24, -0.02]], face: 0, mood: 'puff', arms: [1, -1], legs: [1, -1] }, { behind: hall.wall, colors: hall.cloths, ...DRESS, hat: 'band', style: 0, hair: guest.hair[0], build: 1.3, legs: 'trousers' });
    if (guest.full) {
      for (const s of [-0.09, 0.09]) pen.line(hall.wood, 0.035, [1.16 + s, 0], [1.13 + s, -0.52]);
      for (const y of [-0.12, -0.26, -0.4]) pen.line(hall.wood, 0.03, [1.05, y], [1.25, y]);
      who(pen, guest.rand, 1.14, -0.4, 0.52, { ...STANCES.reach, hands: [[-0.1, -0.72], [0.16, -0.66]], face: 0 }, { behind: hall.wall, colors: hall.cloths, ...DRESS, child: true, extra: { held: [null, comb(hall.gold)] } });
    }
    worker(pen, hall, guest, 1.7, { ...HOLD, hands: [[-0.31, -0.86], [0.31, -0.88]], mood: 'puff' }, { legs: 'skirt' }, 0.78);
  },
  // Out through the window and back again
  (pen, hall, guest) => {
    const { wood, look, cloths } = hall;
    const night = near(look, 215, look.night ? 0.24 : 0.4);
    pen.box(wood, 1.52, -1.06, 0.7, 0.86, 0.02);
    pen.box(night, 1.58, -1.0, 0.58, 0.72, 0.01, 0.01);
    pen.disc(near(look, 48, 0.84), 2.04, -0.88, 0.055);
    pen.blob(near(look, 140, look.night ? 0.3 : 0.44), [[1.58, -0.28], [1.6, -0.42], [1.8, -0.48], [2.0, -0.38], [2.16, -0.44], [2.16, -0.28]], 0);
    pen.clip((c) => c.rect(0, -1.3, 2.13, 1.3), () => {
      braid(pen, hall, { plan: guest.plan, tones: guest.hair, end: false, path: [[0.25, -0.62], [0.6, -0.86], [1.0, -0.96], [1.5, -0.82], [1.9, -0.8], [2.3, -0.7]], rings: [0.42] });
    });
    braid(pen, hall, { plan: guest.plan, tones: guest.hair, path: [[2.02, -0.54], [1.8, -0.52], [1.5, -0.42], [1.24, -0.44], [1.02, -0.3], [0.98, -0.12]], rings: [0.6] });
    pen.line(wood, 0.05, [1.87, -1.02], [1.87, -0.86]);
    pen.box(wood, 1.46, -0.27, 0.82, 0.07, 0.02);
    customer(pen, hall, guest, 0.22, { mood: 'open' });
    if (guest.full) worker(pen, hall, guest, 0.86, HOLD, { extra: { held: [comb(cloths[0]), null] } });
    pen.at(2.0, -0.28, 0.22, (p) => smallBird(p, cloths[0], cloths[1 % cloths.length], hall.gold), 0, true);
  },
  // Two sisters in one braid
  (pen, hall, guest) => {
    const other = hall.hairs[wrap(hall.hairs.indexOf(guest.hair[0]) + 2, hall.hairs.length)];
    const second = distinct(guest.hair[0], [other, ...hall.hairs, hall.look.pale], 60);
    braid(pen, hall, { plan: 5, tones: [guest.hair[0], second], end: false, path: [[0.25, -0.62], [0.52, -0.86], [0.86, -0.96], [1.2, -0.84], [1.54, -0.96], [1.88, -0.86], [2.08, -0.62]], rings: [0.12, 0.88] });
    customer(pen, hall, guest, 0.22, { mood: 'laugh', legs: 'skirt', child: false });
    customer(pen, hall, { ...guest, hair: [second] }, 2.18, { mood: 'open', mirror: false, legs: 'skirt' });
    worker(pen, hall, guest, 1.2, { ...STANCES.akimbo, hands: [[-0.1, -0.5], [0.34, -0.9]], arms: [1, -1], mood: 'open' }, {});
    if (guest.full) worker(pen, hall, guest, 0.78, HOLD, { child: true, legs: 'skirt' }, 0.92);
  },
  // The horse is next
  (pen, hall, guest) => {
    const { look, cloths } = hall;
    const coat = distinct(hall.wall, [near(look, 24, 0.44), look.pale, look.ink], 70);
    const shade = deep(look, coat, 0.2);
    braid(pen, hall, { plan: guest.plan, tones: guest.hair, path: [[1.02, -0.6], [1.22, -0.8], [1.56, -0.9], [1.9, -0.8], [2.12, -0.6], [2.1, -0.22]], rings: [0.12, 0.7] });
    for (const x of [0.52, 1.0]) pen.limb(shade, [[x, -0.42], [x - 0.02, -0.2], [x, -0.03]], [0.08, 0.045, 0.04]);
    pen.blob(coat, [[0.36, -0.62], [0.7, -0.6], [1.0, -0.66], [1.1, -0.5], [1.02, -0.34], [0.7, -0.32], [0.4, -0.34]]);
    for (const x of [0.44, 0.94]) {
      pen.limb(coat, [[x, -0.42], [x + 0.01, -0.2], [x - 0.01, -0.04]], [0.09, 0.048, 0.042]);
      pen.box(look.ink, x - 0.055, -0.05, 0.09, 0.05, 0.01);
    }
    pen.limb(coat, [[0.48, -0.5], [0.34, -0.8]], [0.15, 0.09]);
    for (let i = 0; i < 4; i++) pen.ball(guest.hair[i % guest.hair.length], 0.5 - i * 0.03, -0.62 - i * 0.085, 0.052);
    for (const x of [0.32, 0.4]) pen.poly(coat, [[x - 0.03, -0.92], [x + 0.02, -1.06], [x + 0.05, -0.9]]);
    pen.blob(coat, [[0.42, -0.94], [0.26, -0.96], [0.06, -0.78], [0.06, -0.66], [0.18, -0.64], [0.4, -0.76]]);
    pen.disc(look.ink, 0.1, -0.74, 0.016);
    pen.arc(look.ink, 0.018, 0.27, -0.86, 0.026, 0.1 * Math.PI, 0.9 * Math.PI);
    pen.poly(cloths[0], [[0.62, -0.64], [0.9, -0.66], [0.92, -0.42], [0.62, -0.42]]);
    pen.clip((c) => c.rect(0.63, -0.64, 0.27, 0.21), () => weave(pen, 'diamonds', [0.62, -0.66, 0.92, -0.42], cloths[0], look.pale, hall.gold, 0.08));
    worker(pen, hall, guest, 1.6, { ...HOLD, hands: [[-0.31, -0.94], [0.31, -0.96]] }, { extra: { held: [null, comb(hall.gold)] } });
    if (guest.full) worker(pen, hall, guest, 1.22, 'stand', { child: true, mood: 'laugh' });
  },
  // A bird has moved into the finished part
  (pen, hall, guest) => {
    const { look, cloths, gold } = hall;
    braid(pen, hall, { plan: guest.plan, tones: guest.hair, path: [[0.25, -0.62], [0.54, -0.9], [0.86, -0.92], [1.2, -0.66], [1.5, -0.62], [1.8, -0.84], [2.08, -0.8], [2.12, -0.5], [2.1, -0.24]], rings: [0.24, 0.66] });
    const straw = near(look, 36, 0.56);
    pen.blob(straw, [[1.12, -0.8], [1.56, -0.8], [1.5, -0.64], [1.34, -0.6], [1.18, -0.64]]);
    for (const x of [1.18, 1.27, 1.36, 1.45]) pen.line(deep(look, straw, 0.35), 0.014, [x, -0.78], [x + 0.05, -0.64]);
    for (const x of [1.22, 1.3]) pen.ball(look.pale, x, -0.82, 0.035, 0.045);
    pen.at(1.44, -0.76, 0.34, (p) => smallBird(p, cloths[0], cloths[1 % cloths.length], gold, true), 0, true);
    customer(pen, hall, guest, 0.22, { mood: 'open' });
    if (guest.full) worker(pen, hall, guest, 1.0, { ...STANCES.akimbo, hands: [[-0.1, -0.5], [0.33, -0.86]], mood: 'open' }, { legs: 'skirt' }, 0.74);
    worker(pen, hall, guest, 1.76, { ...HOLD, hands: [[-0.31, -0.92], [0.31, -0.96]] }, { child: true }, 1.02);
  },
  // This one is a beard, and there is room for a swing
  (pen, hall, guest) => {
    const { hair, rand } = guest;
    stool(pen, hall, 0.32, 0.22);
    who(pen, rand, 0.34, 0, 0.86, { ...STANCES.sit, mood: 'laugh', hands: [[0.12, -0.42], [0.16, -0.38]] }, { behind: hall.wall, colors: hall.cloths, ...DRESS, style: 6, hair: hair[0] });
    braid(pen, hall, { plan: guest.plan, tones: hair, path: [[0.38, -0.55], [0.66, -0.56], [0.92, -0.84], [1.24, -0.96], [1.5, -0.62], [1.72, -0.6], [1.94, -0.92], [2.12, -0.74], [2.1, -0.3]], rings: [0.1, 0.9] });
    who(pen, rand, 1.62, -0.42, 0.56, { ...STANCES.sit, hip: [0, -0.26], neck: [-0.03, -0.58], hands: [[-0.17, -0.44], [0.16, -0.46]], feet: [[0.17, -0.06], [0.24, -0.1]], face: 0, mood: 'laugh' }, { behind: hall.wall, colors: hall.cloths, ...DRESS, child: true });
    worker(pen, hall, guest, 1.12, { ...HOLD, hands: [[-0.31, -1.04], [0.31, -1.06]] }, { legs: 'skirt' });
  },
  // Rolled up, it takes a room of its own
  (pen, hall, guest) => {
    const turn: Dot[] = Array.from({ length: 17 }, (_, i) => {
      const angle = -Math.PI * 0.6 + (i / 16) * TAU * 1.7;
      return polar(mix(0.41, 0.12, i / 16), angle, 1.62, -0.5);
    });
    braid(pen, hall, { plan: guest.plan, size: 0.86, tones: guest.hair, end: false, path: [[0.25, -0.62], [0.56, -0.84], [0.94, -0.92], [1.24, -0.96], ...turn], rings: [0.14] });
    pen.ball(hall.gold, 1.62, -0.5, 0.055);
    customer(pen, hall, guest, 0.22, { child: false, mood: 'smile' });
    if (guest.full) worker(pen, hall, guest, 0.92, HOLD, { extra: { held: [null, comb(hall.gold)] } });
    worker(pen, hall, guest, 2.18, { ...STANCES.reach, hands: [[0.2, -0.46], [0.3, -0.62]], mood: 'puff' }, { mirror: true, legs: 'skirt' }, 0.72);
  },
];

// scheme-mode: semantic — bg for the hall, foregrounds for hair, ribbons and dress
export const celticHairBraiders: PatternGenerator = {
  name: 'celtic-hair-braiders',
  displayName: 'Celtic Hair Braiders',
  description:
    'The braiders of the north have customers with very long hair: a giant sits still for once, a braid goes out of the window and back, two sisters are braided together, a horse is next, and a bird has moved into the finished part.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const braidSize = getParam(options, paramDefs, 'braidSize');
    const plaiting = getParam(options, paramDefs, 'plaiting');
    const customers = getParam(options, paramDefs, 'customers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33, 78);
    const [slideX, slideY, hueRoll] = rolls(forkRand(rand), 3);
    const sceneOf = dealer(forkRand(rand), SCENES.length);
    const planOf = dealer(forkRand(rand), PLANS.length);
    const guestAt = forkPlaces(rand);

    const tint = look.brights[Math.floor(hueRoll * look.brights.length)];
    const wall = night ? lerpColor(bg, tint, 0.16) : lerpColor(bg, tint, 0.12);
    const hall: Hall = {
      look,
      wall,
      wood: near(look, 26, night ? 0.42 : 0.38),
      gold: near(look, 45, 0.7),
      cloths: look.brights.map((color) => toned(look, color, night ? 0.54 : 0.44)),
      hairs: single
        ? [0.5, 0.74, 0.34].map((by) => lerpColor(ink, pale, by))
        : [near(look, 22, 0.52), near(look, 44, 0.74), near(look, 26, 0.34), lerpColor(pale, near(look, 40, 0.7), 0.28), near(look, 10, 0.44)],
      wide: 0.285 * braidSize,
      step: 2 / plaiting,
    };
    const { cloths, hairs } = hall;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const [stepX, stepY] = [2.46, 1.36];
    const [offX, offY] = [(slideX - 0.5) * stepX, (slideY - 0.5) * stepY + 0.4];

    for (const row of span(-halfH, halfH, stepY, offY)) {
      const y = offY + row * stepY;
      if (y - 1.3 > halfH || y + 0.3 < -halfH) continue;
      ctx.save();
      ctx.translate(0, y);
      const shift = offX + wrap(row, 2) * 0.47 * stepX;
      pen.flat(wall, -halfW, -1.2, halfW * 2, 1.3);
      const pale2 = lerpColor(wall, night ? pale : tint, 0.12);
      for (const k of span(-halfW, halfW, 0.41, shift)) for (const j of [0, 1]) {
        const [x, dy] = [shift + (k + j * 0.5) * 0.41, -0.86 + j * 0.42];
        for (const [a, r] of [[0, 0.075], [1, 0.045]] as const) pen.stroke(pale2, 0.02, (c) => {
          c.moveTo(x + r, dy);
          c.ellipse(x, dy, r, r * (a ? 1 : 1), 0, 0, TAU);
        });
      }
      pen.box(hall.wood, -halfW - 0.1, -0.05, halfW * 2 + 0.2, 0.24, 0);
      pen.flat(light(look, hall.wood, 0.24), -halfW, -0.045, halfW * 2, 0.05);
      // A carved twist along the edge of the floor
      const carve = (color: string, thick: number) => pen.stroke(color, thick, (c) => {
        for (const k of span(-halfW - 0.2, halfW + 0.2, 0.15, shift)) {
          const x = shift + k * 0.15;
          c.moveTo(x - 0.075, 0.055);
          c.bezierCurveTo(x + 0.04, 0.045, x + 0.035, 0.145, x + 0.15, 0.135);
        }
      });
      carve(light(look, hall.wood, 0.4), 0.034);
      for (const col of span(-halfW, halfW, stepX, shift)) {
        const x = shift + col * stepX;
        if (x > halfW + 0.2 || x + stepX < -halfW - 0.2) continue;
        const own = guestAt(col, row);
        const [full, hairRoll, ribbon] = rolls(own, 3);
        const hair = distinct(wall, [hairs[wrap(Math.floor(hairRoll * 5) + col, hairs.length)], ...hairs, ink, pale], 70);
        const shine = distinct(hair, [light(look, hair, 0.36), deep(look, hair, 0.45), pale], 40);
        const band = distinct(hair, [cloths[Math.floor(ribbon * cloths.length)], ...cloths, pale], 70);
        const plan = planOf(col + row * 3);
        const guest: Guest = { hair: ribbon < 0.45 ? [hair, shine, band] : [hair, shine], plan, knot: KNOTS[wrap(plan, KNOTS.length)], rand: own, full: full < customers };
        // Beads and balls of ribbon wait on the floor
        pen.at(x, 0, 1, (p) => {
          SCENES[sceneOf(col + row * 3)](p, hall, guest);
          for (const [dx, i] of [[0.62, 0], [0.7, 1]] as const) if (full < customers * 0.8) p.ball(cloths[wrap(i + col, cloths.length)], dx, 0.05 - i * 0.012, 0.045);
        });
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
