import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pigeons', label: 'Pigeons', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'roofLife', label: 'Roof Life', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

/** A cat that sits, one unit tall, from the front */
function sittingCat(pen: Pen, color: string, mark: string, mood: 'calm' | 'sleep' = 'calm') {
  const { look } = pen;
  const dark = distinct(color, [look.ink, look.pale], 110);
  pen.limb(color, [[0.2, -0.06], [0.46, -0.06], [0.44, -0.36]], [0.055, 0.055, 0.04]);
  pen.blob(color, [[-0.26, 0], [-0.27, -0.26], [-0.15, -0.55], [0.15, -0.55], [0.27, -0.26], [0.26, 0]]);
  pen.disc(mark, 0, -0.22, 0.1, 0.17);
  for (const s of [-1, 1]) pen.poly(color, [[s * 0.23, -0.68], [s * 0.24, -1], [s * 0.05, -0.86]]);
  pen.ball(color, 0, -0.68, 0.26, 0.215);
  for (const s of [-1, 1]) {
    if (mood === 'sleep') pen.arc(dark, 0.025, s * 0.1, -0.71, 0.045, 0.1 * Math.PI, 0.9 * Math.PI);
    else pen.disc(dark, s * 0.1, -0.7, 0.03, 0.04);
    pen.line(dark, 0.012, [s * 0.12, -0.61], [s * 0.3, -0.63]);
    pen.disc(color, s * 0.09, -0.03, 0.07, 0.04);
  }
  pen.poly(mark, [[-0.03, -0.64], [0.03, -0.64], [0, -0.6]], 0.01);
}

interface Town {
  look: Look;
  sky: string;
  wall: string;
  wood: string;
  brick: string;
  glazes: string[];
  beak: string;
  smoke: string;
  lamp: string;
}

/** Three glazes for one roof, and how they and the ornaments are laid */
interface Roof {
  glaze: readonly [string, string, string];
  order: number;
  ornament: number;
}

const scallop = (w: number) => (c: Ctx) => {
  c.moveTo(-w / 2, -w * 0.12);
  c.lineTo(w / 2, -w * 0.12);
  c.lineTo(w / 2, w * 0.42);
  c.arc(0, w * 0.42, w / 2, 0, Math.PI);
  c.closePath();
};

/** Which of the three glazes lies in this place */
const layOf = (order: number, i: number, j: number) => wrap([j, i + j, i, Math.floor((i + (j % 2)) / 2) + j, i * j, i - j * 2][order], 3);

/** One tile hangs from (0, 0) and is `w` wide */
function tile(pen: Pen, color: string, second: string, w: number, ornament: number, shade: string) {
  const { look, pixel } = pen;
  pen.at(0, w * 0.1, 1, (p) => p.form(shade, scallop(w * 1.04), 0));
  pen.form(color, scallop(w), w * 0.045);
  const y = w * 0.42;
  if (w * pixel < 13) return;
  if (ornament === 0) pen.arc(second, w * 0.09, 0, y, w * 0.32, 0.06 * Math.PI, 0.94 * Math.PI);
  else if (ornament === 1) {
    pen.arc(second, w * 0.06, 0, y, w * 0.36, 0, Math.PI);
    pen.arc(second, w * 0.06, 0, y, w * 0.21, 0, Math.PI);
    pen.disc(second, 0, y, w * 0.07);
  } else if (ornament === 2) for (const [dx, dy] of [[-0.24, 0.04], [0.24, 0.04], [0, 0.04], [-0.12, 0.24], [0.12, 0.24]]) pen.disc(second, dx * w, y + dy * w, w * 0.065);
  else if (ornament === 3) for (const dx of [-0.24, 0, 0.24]) pen.line(second, w * 0.08, [dx * w, w * 0.12], [dx * w, y + w * (dx ? 0.22 : 0.32)]);
  else if (ornament === 4) {
    pen.disc(second, 0, y + w * 0.02, w * 0.25);
    pen.disc(color, 0, y + w * 0.02, w * 0.14);
  } else if (ornament === 5) {
    for (let k = 0; k < 5; k++) pen.disc(second, ...polar(w * 0.17, k * 1.257 - 1.57, 0, y + w * 0.02), w * 0.1);
    pen.disc(look.pale, 0, y + w * 0.02, w * 0.07);
  } else if (ornament === 6) for (const [dx, dy, r] of [[0, 0.04, 0.17], [-0.29, -0.02, 0.1], [0.29, -0.02, 0.1]]) pen.facet(second, [dx * w, y + (dy - r * 1.3) * w], [(dx + r) * w, y + dy * w], [dx * w, y + (dy + r * 1.3) * w], [(dx - r) * w, y + dy * w]);
  else if (ornament === 7) pen.form(second, (c) => {
    c.moveTo(-w * 0.36, y);
    c.arc(0, y, w * 0.36, 0, Math.PI);
    c.closePath();
  }, 0);
  pen.line(light(look, color, 0.45), w * 0.035, [-w * 0.42, w * 0.08], [-w * 0.42, y]);
}
const ORNAMENTS = 8;

/** Round feathers like the tiles, in rows; the upper ones lie on the lower ones */
function feathers(pen: Pen, [x0, y0, x1, y1]: Area, w: number, first: string, second: string, line: string) {
  if (w * pen.pixel < 3) return;
  const rows = Math.ceil((y1 - y0) / (w * 0.6));
  for (let j = rows; j >= 0; j--) for (let i = 0; i <= (x1 - x0) / w; i++) {
    const [x, y] = [x0 + (i + (j % 2) * 0.5) * w, y0 + j * w * 0.6];
    pen.disc(line, x, y, w * 0.54);
    pen.disc(j % 2 ? first : second, x, y - w * 0.07, w * 0.45);
  }
}

type Coo = 'calm' | 'sleep' | 'coo' | 'cross';

interface Dress {
  body: string;
  first: string;
  second: string;
  neck: string;
}

function pigeonHead(pen: Pen, town: Town, { body, neck }: Dress, mood: Coo) {
  const { look, beak } = town;
  pen.blob(neck, [[-0.14, 0.02], [-0.18, 0.3], [0, 0.4], [0.22, 0.26], [0.14, 0]]);
  pen.curve(light(look, neck, 0.4), 0.035, [[-0.14, 0.16], [0.02, 0.24], [0.17, 0.12]]);
  if (mood === 'coo') {
    pen.poly(beak, [[0.12, -0.05], [0.33, -0.1], [0.14, 0.02]]);
    pen.poly(beak, [[0.12, 0.02], [0.3, 0.08], [0.1, 0.08]]);
  } else pen.poly(beak, [[0.12, -0.05], [0.33, 0.03], [0.12, 0.08]]);
  pen.ball(body, 0, 0, 0.17, 0.165);
  pen.disc(look.pale, 0.14, -0.045, 0.045, 0.035);
  const dark = distinct(body, [look.ink, look.pale], 100);
  if (mood === 'sleep') pen.arc(dark, 0.03, 0.045, -0.04, 0.05, 0.1 * Math.PI, 0.9 * Math.PI);
  else {
    pen.disc(beak, 0.045, -0.03, 0.062);
    pen.disc(look.ink, 0.052, -0.03, 0.034);
    if (mood === 'cross') pen.line(dark, 0.035, [-0.03, -0.12], [0.12, -0.07]);
  }
}

/** A plump pigeon from the side, one unit tall on y = 0 */
function pigeon(pen: Pen, town: Town, dress: Dress, mood: Coo, wings: 'shut' | 'up' = 'shut', feet = true) {
  const { look, beak } = town;
  const { body, first, second } = dress;
  const line = deep(look, body, 0.45);
  if (feet) for (const x of [-0.04, 0.12]) pen.line(beak, 0.05, [x, -0.2], [x + 0.01, -0.01], [x + 0.1, 0]);
  pen.poly(second, [[-0.3, -0.42], [-0.72, -0.2], [-0.66, -0.08], [-0.2, -0.22]]);
  const trace = (c: Ctx) => traceSmooth(c, [[0.1, -0.8], [0.36, -0.68], [0.45, -0.44], [0.28, -0.18], [-0.06, -0.12], [-0.38, -0.24], [-0.44, -0.42], [-0.2, -0.62]]);
  pen.form(body, trace);
  pen.clip(trace, () => feathers(pen, [-0.1, -0.62, 0.5, -0.1], 0.155, light(look, body, 0.42), body, line));
  if (wings === 'up') for (const [dx, turn] of [[-0.16, -0.55], [0.02, 0.1]]) pen.at(dx, -0.56, 1, (p) => {
    const wing = (c: Ctx) => traceSmooth(c, [[-0.13, 0.06], [-0.2, -0.36], [-0.06, -0.62], [0.1, -0.4], [0.14, 0.04]]);
    p.form(first, wing);
    p.clip(wing, () => feathers(p, [-0.24, -0.62, 0.2, 0.06], 0.17, second, first, deep(look, first, 0.45)));
  }, turn);
  else {
    const wing = (c: Ctx) => traceSmooth(c, [[0.14, -0.58], [0.16, -0.38], [-0.04, -0.24], [-0.54, -0.18], [-0.34, -0.42], [-0.1, -0.6]]);
    pen.form(first, wing);
    pen.clip(wing, () => feathers(pen, [-0.56, -0.58, 0.2, -0.16], 0.17, second, first, deep(look, first, 0.45)));
  }
  pen.at(mood === 'sleep' ? 0.16 : 0.24, mood === 'sleep' ? -0.8 : -0.93, 1, (p) => pigeonHead(p, town, dress, mood), mood === 'sleep' ? 0.35 : 0);
}

/** From the front, with both wings out: this tile is taken */
function guard(pen: Pen, town: Town, dress: Dress, mood: Coo) {
  const { look, beak } = town;
  const { body, first, second } = dress;
  for (const x of [-0.1, 0.1]) pen.line(beak, 0.05, [x, -0.18], [x, 0], [x + Math.sign(x) * 0.08, 0.01]);
  for (const s of [-1, 1]) pen.at(s * 0.26, -0.5, 1, (p) => {
    const wing = (c: Ctx) => traceSmooth(c, [[0, 0.12], [0.3, 0.14], [0.58, -0.12], [0.5, -0.36], [0.2, -0.24], [-0.02, -0.1]]);
    p.form(first, wing);
    p.clip(wing, () => feathers(p, [0, -0.34, 0.6, 0.16], 0.17, second, first, deep(look, first, 0.45)));
  }, 0, s < 0);
  const trace = (c: Ctx) => c.ellipse(0, -0.45, 0.4, 0.35, 0, 0, TAU);
  pen.form(body, trace);
  pen.clip(trace, () => feathers(pen, [-0.4, -0.56, 0.42, -0.1], 0.16, light(look, body, 0.42), body, deep(look, body, 0.45)));
  pen.blob(dress.neck, [[-0.15, -0.88], [-0.22, -0.64], [0, -0.56], [0.22, -0.64], [0.15, -0.88]]);
  pen.ball(body, 0, -0.92, 0.18, 0.17);
  const dark = distinct(body, [look.ink, look.pale], 100);
  for (const s of [-1, 1]) {
    pen.disc(beak, s * 0.085, -0.95, 0.055);
    pen.disc(look.ink, s * 0.08, -0.95, 0.03);
    if (mood === 'cross') pen.line(dark, 0.035, [s * 0.03, -1.0], [s * 0.15, -1.06]);
  }
  pen.poly(beak, [[-0.05, -0.9], [0.05, -0.9], [0, -0.77]]);
}

/** Nobody here, only tiles: a pigeon in the shape of a tile that hangs from (0, 0) */
function disguised(pen: Pen, town: Town, dress: Dress, w: number, look2: number) {
  const { look, beak } = town;
  const { body, first, second } = dress;
  pen.form(body, scallop(w), w * 0.05);
  pen.clip(scallop(w), () => feathers(pen, [-w / 2, w * 0.4, w / 2, w], w * 0.25, first, second, deep(look, body, 0.45)));
  for (const s of [-1, 1]) {
    pen.disc(look.pale, s * w * 0.15, w * 0.2, w * 0.115);
    pen.disc(look.ink, s * w * 0.15 + look2 * w * 0.045, w * 0.2, w * 0.06);
  }
  pen.poly(beak, [[-w * 0.07, w * 0.29], [w * 0.07, w * 0.29], [0, w * 0.45]], w * 0.03);
}

/** A cat that walks on tiptoe, one unit long, on y = 0, looking to the right */
function prowler(pen: Pen, look: Look, color: string, mark: string) {
  const dark = distinct(color, [look.ink, look.pale], 110);
  pen.limb(color, [[-0.36, -0.36], [-0.6, -0.5], [-0.62, -0.78], [-0.5, -0.86]], [0.06, 0.055, 0.05, 0.04]);
  for (const [x, dx] of [[-0.24, -0.08], [0.24, 0.1]]) pen.limb(deep(look, color, 0.2), [[x, -0.3], [x + dx, -0.14], [x + dx + 0.03, -0.03]], [0.08, 0.055, 0.045]);
  const body = (c: Ctx) => traceSmooth(c, [[-0.42, -0.42], [-0.2, -0.5], [0.2, -0.48], [0.38, -0.44], [0.36, -0.24], [0, -0.22], [-0.38, -0.22]]);
  pen.form(color, body);
  pen.clip(body, () => { for (const x of [-0.26, -0.1, 0.06]) pen.line(mark, 0.06, [x, -0.54], [x + 0.03, -0.36]); });
  for (const [x, dx] of [[-0.32, 0.1], [0.32, -0.02]]) pen.limb(color, [[x, -0.3], [x + dx, -0.14], [x + dx + 0.02, -0.03]], [0.08, 0.055, 0.045]);
  for (const s of [-1, 1]) pen.poly(color, [[0.46 + s * 0.16, -0.62], [0.46 + s * 0.17, -0.86], [0.46 + s * 0.03, -0.74]]);
  pen.ball(color, 0.46, -0.56, 0.2, 0.17);
  for (const s of [-1, 1]) {
    pen.disc(dark, 0.48 + s * 0.08, -0.58, 0.026, 0.036);
    pen.line(dark, 0.012, [0.48 + s * 0.1, -0.5], [0.48 + s * 0.27, -0.52]);
  }
  pen.disc(mark, 0.48, -0.51, 0.03, 0.022);
}

function chimney(pen: Pen, town: Town, h: number, wide: number) {
  const { brick, look } = town;
  pen.box(brick, -wide / 2, -h, wide, h + 0.12);
  const line = light(look, brick, 0.34);
  for (let j = 1; j * 0.075 < h; j++) {
    pen.line(line, 0.01, [-wide / 2 + 0.01, -j * 0.075], [wide / 2 - 0.01, -j * 0.075]);
    for (const x of j % 2 ? [-0.22, 0.24] : [0]) pen.line(line, 0.01, [x * wide, -j * 0.075], [x * wide, -j * 0.075 + 0.07]);
  }
  pen.box(deep(look, brick, 0.25), -wide / 2 - 0.03, -h - 0.05, wide + 0.06, 0.07, 0.01);
  for (const x of [-0.24, 0.24]) pen.box(light(look, brick, 0.2), x * wide - 0.035, -h - 0.13, 0.07, 0.09, [0.02, 0.02, 0, 0]);
}

function dormer(pen: Pen, town: Town, rand: Rand, guest: number, w: number, second: string) {
  const { wall, wood, look, lamp, glazes } = town;
  pen.box(wall, -w / 2, -0.4, w, 0.42);
  const room = deep(look, lamp, 0.12);
  pen.box(room, -w * 0.34, -0.36, w * 0.68, 0.32, [w * 0.34, w * 0.34, 0, 0]);
  if (guest < 0.6) pen.clip((c) => c.rect(-w * 0.5, -0.7, w, 0.66), () => {
    who(pen, rand, 0, 0.2, 0.52, guest < 0.3 ? 'wave' : 'akimbo', { behind: room, mood: guest < 0.3 ? 'laugh' : 'open', hat: guest < 0.3 ? 'none' : 'scarf' });
  });
  else if (guest < 0.8) pen.at(0, -0.04, 0.27, (p) => sittingCat(p, look.ink, look.pale));
  else for (const dx of [-0.1, 0, 0.1]) {
    pen.ball(near(look, 135, 0.44), dx, -0.1, 0.05, 0.07);
    pen.ball(pick(glazes, rand()), dx, -0.17, 0.04);
  }
  pen.box(wood, -w * 0.42, -0.06, w * 0.84, 0.06, 0.01);
  // Its own small roof
  pen.blob(second, [[-w * 0.64, -0.36], [-w * 0.4, -0.5], [0, -0.62], [w * 0.4, -0.5], [w * 0.64, -0.36], [w * 0.3, -0.42], [0, -0.46], [-w * 0.3, -0.42]]);
}

// scheme-mode: semantic — bg for the sky, foregrounds for the glazes and feathers
export const roofScallopPigeons: PatternGenerator = {
  name: 'roof-scallop-pigeons',
  displayName: 'Roof Scallop Pigeons',
  description:
    'A roof of round tiles, and pigeons with feathers like tiles live by it: each defends its own, one slides down as on waves, a loose one is the doorbell, a cat walks over and all become tiles, and a chimney sweep greets everyone.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const pigeons = getParam(options, paramDefs, 'pigeons');
    const roofLife = getParam(options, paramDefs, 'roofLife');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.46, 104);
    const [slideX, slideY, hueRoll] = rolls(forkRand(rand), 3);
    const storyOf = dealer(forkRand(rand), 6);
    const ornamentOf = dealer(forkRand(rand), ORNAMENTS);
    const [houseAt, birdAt] = [forkPlaces(rand), forkPlaces(rand)];

    const glazes = [0.5, 0.38, 0.64].flatMap((level) => look.brights.map((color) => toned(look, color, night ? level + 0.05 : level)));
    const town: Town = {
      look,
      sky: night ? bg : lerpColor(bg, near(look, 205, 0.7), 0.3),
      wall: night ? lerpColor(ink, near(look, 40, 0.6), 0.5) : lerpColor(pale, near(look, 40, 0.7), 0.3),
      wood: near(look, 25, 0.3),
      brick: near(look, 14, night ? 0.44 : 0.4),
      glazes,
      beak: single ? lerpColor(ink, pale, 0.6) : near(look, 30, 0.6),
      smoke: night ? lerpColor(bg, pale, 0.3) : lerpColor(bg, ink, 0.16),
      lamp: single ? lerpColor(ink, pale, 0.86) : near(look, 46, 0.8),
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const wide = 2.5;
    const [stepX, stepY] = [wide + 0.06, 1.9];
    const high = 1.12;
    const slant = 0.2;
    const [offX, offY] = [(slideX - 0.5) * stepX, (slideY - 0.5) * stepY + 0.5];
    const cols = Math.max(5, Math.round(wide / (0.37 * tileSize)));
    const w = wide / cols;
    const rows = Math.max(3, Math.round(high / (w * 0.7)));
    const drop = high / rows;

    for (const row of span(-halfH, halfH, stepY, offY)) {
      const eave = offY + row * stepY;
      if (eave < -halfH - 0.5 || eave - high - 1.1 > halfH) continue;
      ctx.save();
      ctx.translate(0, eave);
      const shift = offX + wrap(row, 2) * 0.5 * stepX;
      pen.flat(town.sky, -halfW, -high - 0.42, halfW * 2, high + 1);
      const houses = span(-halfW, halfW, stepX, shift).map((col) => ({ col, x: shift + col * stepX })).filter(({ x }) => Math.abs(x) < halfW + stepX / 2 + 0.2);
      for (const { col, x } of houses) {
        const own = houseAt(col, row);
        const [glazeRoll, order, guestRoll, stackRoll, there, smokeRoll, where] = rolls(own, 7);
        const from = Math.floor((hueRoll + glazeRoll * 0.4) * 9) + col + row * 2;
        const count = look.brights.length;
        const first = distinct(town.sky, [glazes[wrap(from, count)], ...glazes, ink], 60);
        const second = distinct(first, [glazes[count + wrap(from + 1, count)], ...glazes, pale, ink], 70);
        const third = distinct(second, [glazes[count * 2 + wrap(from + 2, count)], ...glazes, pale, ink].filter((color) => color !== first), 60);
        const roof: Roof = { glaze: [first, second, third], order: Math.floor(order * 6), ornament: ornamentOf(col + row * 3) };
        const story = storyOf(col + row * 2);
        const busy = there < roofLife;
        const flip = where < 0.5;
        pen.at(x, 0, 1, (p) => {
          // Wall with small windows below the eaves
          p.box(town.wall, -wide / 2 + 0.12, -0.1, wide - 0.24, 0.8);
          for (let i = 0; i < 4; i++) {
            const wx = (i - 1.5) * 0.56;
            p.box(i === Math.floor(guestRoll * 4) ? deep(look, town.lamp, 0.3) : town.lamp, wx - 0.11, 0.13, 0.22, 0.2, [0.1, 0.1, 0, 0]);
            p.line(town.wood, 0.02, [wx, 0.13], [wx, 0.33]);
            p.box(town.wood, wx - 0.14, 0.32, 0.28, 0.035);
          }
          const stackX = (flip ? 1 : -1) * (0.3 + stackRoll * 0.4);
          p.at(stackX, -high + 0.04, 1, (stack) => chimney(stack, town, 0.24 + stackRoll * 0.12, 0.26));
          if (smokeRoll < roofLife * 0.8) for (const [dx, dy, r] of [[0.06, -0.5, 0.05], [0.13, -0.6, 0.07], [0.25, -0.69, 0.09], [0.36, -0.66, 0.06]]) p.disc(town.smoke, stackX + (flip ? -dx : dx), -high + dy, r);

          const slope = (c: Ctx) => {
            c.moveTo(-wide / 2 + slant, -high - 0.02);
            c.lineTo(wide / 2 - slant, -high - 0.02);
            c.lineTo(wide / 2 + 0.02, 0.04);
            c.lineTo(wide / 2 + 0.02, 0.4);
            c.lineTo(-wide / 2 - 0.02, 0.4);
            c.lineTo(-wide / 2 - 0.02, 0.04);
            c.closePath();
          };
          const shade = withAlpha(lerpColor(ink, '#000000', 0.3), 0.42);
          const lost = busy && story === 2 ? [Math.floor(cols / 2) + (flip ? 1 : -1), rows - 2] : null;
          const spot = (i: number, j: number): Dot => [-wide / 2 + (i + (j % 2 ? 0 : 0.5)) * w, -high + j * drop];
          p.clip(slope, () => {
            p.flat(deep(look, first, 0.5), -wide / 2, -high, wide, high);
            for (let j = rows - 1; j >= 0; j--) for (let i = 0; i <= cols; i++) {
              if (lost && lost[0] === i && lost[1] === j) continue;
              const lay = layOf(roof.order, i, j);
              const [tx, ty] = spot(i, j);
              const base = roof.glaze[lay];
              p.at(tx, ty, 1, (one) => tile(one, base, roof.glaze[wrap(lay + 1, 3)], w, wrap(roof.ornament + (lay === 2 ? 3 : 0), ORNAMENTS), shade));
            }
          });
          for (const s of [-1, 1]) p.line(deep(look, second, 0.4), 0.05, [s * (wide / 2 - slant), -high], [s * (wide / 2), 0.02]);
          p.box(town.wood, -wide / 2 + slant - 0.05, -high - 0.05, wide - slant * 2 + 0.1, 0.085, 0.04);

          /** Clothes like the roof they live on */
          const dressOf = (roll: number): Dress => {
            const body = distinct(first, [[lerpColor(pale, ink, 0.12), lerpColor(ink, pale, 0.5), light(look, third, 0.55), pale][Math.floor(roll * 4)], pale, ink], 80);
            return { body, first: roof.glaze[Math.floor(roll * 97) % 3], second: distinct(roof.glaze[Math.floor(roll * 97) % 3], [roof.glaze[(Math.floor(roll * 97) + 1) % 3], pale], 60), neck: distinct(body, [single ? deep(look, body, 0.4) : near(look, roll < 0.5 ? 150 : 285, 0.42), ink], 50) };
          };
          const taken = new Set<string>();
          const hold = (i: number, j: number) => taken.add(`${i},${j}`);
          const mid = Math.floor(cols / 2);
          const size = Math.min(0.4, w * 1.06);
          if (busy && story === 0) {
            // The cat goes for a walk and there are no pigeons at all
            const j = 1;
            for (let i = 1; i < cols; i++) for (const jj of [j, j + 1]) {
              hold(i, jj);
              hold(i, jj + 1);
              hold(i, 0);
              const [roll] = rolls(birdAt(col, row, i + jj * 40), 1);
              const [tx, ty] = spot(i, jj);
              if (jj > j && (i + jj) % 2 === 0 && roll < pigeons + 0.1) p.at(tx, ty, 1, (one) => disguised(one, town, dressOf(roll), w, tx < 0.1 ? 1 : -1));
            }
            const fur = distinct(first, [ink, pale], 90);
            p.at(-0.1, -high + drop * 2.05, 0.78, (cat) => prowler(cat, look, fur, distinct(fur, [near(look, 28, 0.5), pale], 60)));
          } else if (busy && story === 1) {
            // One goes down as on waves
            for (let j = 0; j < rows; j++) for (const d of [0, 1]) hold(mid + d - (j < 2 ? 1 : 0), j);
            const [sx, sy] = [0.05, -high + drop * (rows - 1.1)];
            p.at(sx, sy, size * 1.35, (bird) => pigeon(bird, town, dressOf(0.3), 'coo', 'up', false), 0.42);
            for (const [dx, k] of [[-0.3, 0.44], [-0.16, 0.56], [-0.42, 0.28]]) p.curve(pale, 0.024, [[sx + dx - 0.28, sy - 0.62], [sx + dx - 0.12, sy - 0.5], [sx + dx - 0.06, sy - 0.34], [sx + dx, sy - 0.62 + k]]);
          } else if (busy && story === 2 && lost) {
            // The loose one is the doorbell
            const [i, j] = lost;
            for (const d of [-1, 0, 1]) for (const e of [0, 1]) hold(i + d, j + e);
            const [tx, ty] = spot(i, j);
            p.box(deep(look, first, 0.7), tx - w * 0.44, ty + drop * 0.3, w * 0.88, w * 0.66, 0.04);
            p.at(tx - w * 0.3, ty + drop * 0.36, 1, (one) => one.at(w * 0.3, 0, 1, (two) => tile(two, roof.glaze[2], roof.glaze[0], w, roof.ornament, 'rgba(0,0,0,0)')), 0.42);
            for (const k of [0, 1]) p.arc(pale, 0.02, tx + w * 0.1, ty + w * 0.6, w * (0.72 + k * 0.17), 0.1, 0.9);
            p.at(tx - w * 1.05, ty + w * 0.98, size, (bird) => pigeon(bird, town, dressOf(0.6), 'coo'));
            p.at(tx + w * 1.5, ty + w * 0.98, size, (bird) => pigeon(bird, town, dressOf(0.1), 'cross'), 0, true);
          } else if (busy && story === 3) {
            // The sweep knows them all
            const sx = -stackX * 0.55;
            who(p, own, sx, -high - 0.04, 0.78, 'wave', { behind: town.sky, top: distinct(town.sky, [lerpColor(ink, pale, night ? 0.3 : 0.06), pale], 40), low: distinct(town.sky, [lerpColor(ink, pale, night ? 0.24 : 0.12), pale], 40), hat: 'top', hatColor: lerpColor(ink, pale, night ? 0.34 : 0.04), legs: 'trousers', cloth: 0, sleeve: 0.95, extra: { held: [(q) => {
              q.line(town.wood, 0.022, [0, 0.3], [0, -0.16]);
              for (let k = 0; k < 9; k++) q.line(distinct(town.sky, [ink, pale], 60), 0.016, [0, -0.16], polar(0.12, (k / 9) * TAU, 0, -0.18));
            }, null] } });
            p.at(sx + 0.36, -high - 0.05, size * 0.9, (bird) => pigeon(bird, town, dressOf(0.8), 'coo'), 0, true);
          } else if (busy && story === 4) {
            // Two do not agree
            const [tx, ty] = spot(mid, 1);
            for (const d of [-1, 0, 1, 2]) for (const e of [0, 1]) hold(mid + d, 1 + e);
            p.at(tx, ty + w * 0.96, size * 1.2, (bird) => guard(bird, town, dressOf(0.2), 'cross'));
            p.at(tx + w * 1.75, ty + w * 0.94, size, (bird) => pigeon(bird, town, dressOf(0.7), 'coo'), 0, true);
          }
          if (story === 5 || (story > 2 && guestRoll < roofLife * 0.7)) {
            const [i, j] = [flip ? 1 : cols - 2, 1];
            const [tx, ty] = spot(i, j);
            for (const d of [-1, 0, 1]) for (const e of [-1, 0, 1]) hold(i + d, j + e);
            p.at(tx + (flip ? 0.12 : 0.12), ty + drop * 1.3, 1.05, (win) => dormer(win, town, own, busy ? guestRoll / Math.max(0.2, roofLife * 0.7) : 0.9, 0.5, second));
          }
          // Everyone else has a tile
          for (let j = 0; j < rows; j++) for (let i = 1; i < cols; i++) {
            const [here, kind, mood, dress, turn] = rolls(birdAt(col, row, i + j * 40), 5);
            if ((i + j * 2) % 3 !== 0 || taken.has(`${i},${j}`) || here > pigeons) continue;
            const [tx, ty] = spot(i, j);
            if (Math.abs(tx) > wide / 2 - slant * 1.2) continue;
            p.at(tx, ty + w * 0.92, size * (0.9 + dress * 0.16), (bird) => {
              if (kind < 0.2) guard(bird, town, dressOf(dress), mood < 0.6 ? 'cross' : 'calm');
              else pigeon(bird, town, dressOf(dress), mood < 0.24 ? 'sleep' : mood < 0.45 ? 'coo' : 'calm', kind > 0.9 ? 'up' : 'shut');
            }, 0, turn < 0.5);
          }
        });
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
