import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stairSize', label: 'Stair Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'blankets', label: 'Blankets', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'caravan', label: 'Caravan', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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
const WEAVES: readonly Weave[] = ['zigzag', 'diamonds', 'stripes', 'checks', 'scales', 'stars', 'triangles', 'dots', 'squares', 'waves', 'flowers', 'tartan', 'steps', 'eyes', 'bricks', 'bands'];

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

interface Valley {
  look: Look;
  stone: string;
  terraces: string[];
  wools: string[];
  cloths: string[];
  gold: string;
  wood: string;
  green: string;
  /** Length of the blankets, 0.3 to 1 */
  blankets: number;
  /** Tilt of what walks upstairs */
  slope: number;
}

// ── Llamas. They look to the right, stand on y = 0 and are one unit tall. ─────────

interface Coat {
  wool: string;
  cloth: readonly [string, string, string];
  weave: Weave;
  mood?: 'proud' | 'shut' | 'cross' | 'open';
  /** How far the head goes down, 0 to 1 */
  low?: number;
  sit?: boolean;
  /** What it carries; the pen stands on the middle of the back */
  load?: (pen: Pen) => void;
  child?: boolean;
}

function llama(pen: Pen, valley: Valley, { wool, cloth, weave: kind, mood = 'proud', low = 0, sit, load, child }: Coat) {
  const { look, gold, blankets } = valley;
  const shade = deep(look, wool, 0.2);
  const hoof = distinct(wool, [deep(look, wool, 0.6), look.pale], 60);
  if (!sit) for (const [x, front] of [[-0.24, 0], [0.2, 1]] as const) {
    pen.limb(shade, [[x + 0.05, -0.34], [x + 0.08, -0.16], [x + 0.07, -0.03]], [0.07, 0.045, 0.035]);
    pen.line(hoof, 0.07, [x + 0.05, -0.02], [x + 0.1, -0.02]);
    pen.limb(wool, [[x - 0.04, -0.34], [x - 0.04 + front * 0.02, -0.16], [x - 0.05, -0.03]], [0.08, 0.05, 0.037]);
    pen.line(hoof, 0.075, [x - 0.07, -0.02], [x - 0.01, -0.02]);
  } else for (const x of [-0.16, 0.2]) pen.limb(shade, [[x - 0.1, -0.06], [x + 0.14, -0.04]], [0.06, 0.05]);
  const lift = sit ? 0.24 : 0;
  pen.at(0, lift, 1, (p) => {
    // Tail, body with curls, neck
    p.ball(shade, -0.42, -0.5, 0.09, 0.07, -0.5);
    const body = (c: Ctx) => traceSmooth(c, [[-0.38, -0.56], [-0.24, -0.64], [0, -0.62], [0.2, -0.62], [0.34, -0.5], [0.3, -0.34], [0.14, -0.27], [0, -0.3], [-0.14, -0.26], [-0.3, -0.29], [-0.41, -0.42]]);
    const head: Dot = [mix(0.4, 0.62, low), mix(-0.92, -0.5, low)];
    p.form(wool, body);
    for (const [x, y] of [[-0.22, -0.34], [0.06, -0.33], [0.2, -0.4]]) p.arc(shade, 0.022, x, y, 0.05, 0.1 * Math.PI, 0.9 * Math.PI);
    // Blanket and tassels
    const w = 0.1 + blankets * 0.17;
    const rug = (c: Ctx) => {
      c.moveTo(-w - 0.03, -0.655);
      c.quadraticCurveTo(-0.03, -0.63, w - 0.03, -0.645);
      c.lineTo(w - 0.02, -0.38);
      c.quadraticCurveTo(-0.03, -0.35, -w - 0.04, -0.38);
      c.closePath();
    };
    const [a, b, c3] = cloth;
    for (let i = 0; i <= 5; i++) p.line(c3, 0.022, [mix(-w - 0.03, w - 0.03, i / 5), -0.38], [mix(-w - 0.03, w - 0.03, i / 5), -0.31]);
    p.form(a, rug);
    p.clip(rug, () => {
      weave(p, kind, [-w - 0.05, -0.6, w, -0.42], a, b, c3, 0.085);
      p.flat(c3, -w - 0.05, -0.67, w * 2 + 0.05, 0.05);
      p.flat(c3, -w - 0.05, -0.42, w * 2 + 0.05, 0.028);
    });
    if (load) p.at(-0.03, -0.64, 1, load);
    p.limb(wool, [[0.24, -0.46], [0.33, mix(-0.68, -0.56, low)], head], [0.12, 0.085, 0.075]);
    // Collar with bobbles
    const [cx, cy] = between([0.33, mix(-0.68, -0.56, low)], head, 0.35);
    p.at(cx, cy, 1, (q) => {
      q.line(a, 0.04, [-0.085, -0.015], [0.085, 0.02]);
      for (const [dx, tone] of [[-0.06, b], [0.01, gold], [0.08, b]] as const) q.ball(tone, dx, 0.055, 0.026);
    }, low);
    p.at(...head, 1, (q) => {
      for (const [dx, turn] of [[-0.07, -0.25], [0.02, 0.15]]) q.at(dx, -0.09, 1, (ear) => {
        ear.blob(wool, [[-0.03, 0.02], [-0.045, -0.1], [0.01, -0.19], [0.035, -0.06], [0.03, 0.02]]);
      }, turn);
      q.blob(wool, [[-0.1, -0.02], [-0.06, -0.12], [0.06, -0.12], [0.13, -0.05], [0.22, -0.03], [0.23, 0.05], [0.12, 0.09], [-0.04, 0.09]]);
      q.disc(light(look, wool, 0.4), 0.185, 0.015, 0.055, 0.05);
      for (const [dx, dy, r] of [[-0.06, -0.12, 0.05], [0, -0.145, 0.055], [0.055, -0.115, 0.045]]) q.disc(child ? shade : wool, dx, dy, r);
      const dark = distinct(wool, [look.ink, look.pale], 100);
      if (mood === 'shut') q.arc(dark, 0.024, 0.055, -0.045, 0.034, 0.1 * Math.PI, 0.9 * Math.PI);
      else {
        q.disc(dark, 0.055, -0.03, 0.026, 0.032);
        if (mood === 'cross') q.line(dark, 0.024, [0, -0.09], [0.09, -0.055]);
        else for (const dx of [-0.028, 0.004]) q.line(dark, 0.014, [0.055 + dx * 0.6, -0.055], [0.05 + dx * 1.6, -0.09]);
      }
      const lips = distinct(light(look, wool, 0.4), [look.ink, look.pale], 100);
      q.disc(lips, 0.225, -0.012, 0.012);
      if (mood === 'open') q.disc(lips, 0.19, 0.045, 0.025, 0.02);
      else q.curve(lips, 0.014, [[0.215, 0.03], [0.17, 0.045], [0.13, 0.025]]);
    }, low * 0.25);
  });
}

// ── What they carry ─────────

const piano = (valley: Valley) => (p: Pen) => {
  const { look } = valley;
  const wood = distinct(valley.terraces[0], [near(look, 14, 0.24), look.pale], 60);
  p.box(wood, -0.24, -0.36, 0.44, 0.35, 0.015);
  p.box(deep(look, wood, 0.3), -0.27, -0.39, 0.5, 0.05, 0.01);
  p.box(look.pale, -0.22, -0.2, 0.4, 0.06, 0.005);
  for (const x of [-0.18, -0.13, -0.04, 0.01, 0.06, 0.13]) p.flat(look.ink, x, -0.2, 0.025, 0.035);
  p.box(wood, -0.25, -0.14, 0.46, 0.05, 0.01);
  for (const x of [-0.12, 0.08]) p.line(valley.gold, 0.02, [x, -0.32], [x, -0.26]);
};
const baskets = (valley: Valley, tones: readonly string[]) => (p: Pen) => {
  const straw = near(valley.look, 40, 0.62);
  for (const [x, i] of [[-0.12, 0], [0.09, 1]] as const) {
    for (const [dx, dy] of [[-0.05, -0.17], [0.05, -0.17], [0, -0.21]]) p.ball(tones[wrap(i + (dx > 0 ? 1 : 0), tones.length)], x + dx, dy, 0.045);
    p.box(straw, x - 0.09, -0.16, 0.18, 0.16, [0.01, 0.01, 0.04, 0.04]);
    p.line(deep(valley.look, straw, 0.35), 0.016, [x - 0.08, -0.1], [x + 0.08, -0.1]);
    p.line(deep(valley.look, straw, 0.35), 0.016, [x - 0.08, -0.05], [x + 0.08, -0.05]);
  }
};
const rider = (valley: Valley, rand: Rand, role: Role) => (p: Pen) => {
  who(p, rand, -0.03, 0.2, 0.62, { hip: [0, -0.33], neck: [0, -0.65], hands: [[0.16, -0.46], [0.2, -0.42]], feet: [[0.1, 0.04], [0.12, 0.06]], legs: [-1, -1] }, { behind: valley.terraces[0], colors: valley.cloths, ...role });
};

interface Leg {
  /** A place on the stairs, from the valley (0) to the bend (1) */
  on: (u: number) => Dot;
  coat: (k: number) => Coat;
  rand: Rand;
  /** How many of the caravan have come */
  crowd: number;
}
type Scene = (pen: Pen, valley: Valley, leg: Leg) => void;

const SIZE = 0.56;
const beast = (pen: Pen, valley: Valley, leg: Leg, u: number, coat: Coat, size = SIZE) => pen.at(...leg.on(u), size, (p) => llama(p, valley, coat), valley.slope * 0.82, false, 0.024);
const person = (pen: Pen, valley: Valley, leg: Leg, u: number, stance: Stance | Pose, role: Role = {}, size = 0.5) => {
  const [x, y] = leg.on(u);
  return who(pen, leg.rand, x, y, size, stance, { behind: valley.terraces[0], colors: valley.cloths, ...role });
};

const SCENES: readonly Scene[] = [
  // One spits at the third
  (pen, valley, leg) => {
    beast(pen, valley, leg, 0.24, { ...leg.coat(0), mood: 'open' });
    if (leg.crowd < 0.7) beast(pen, valley, leg, 0.76, { ...leg.coat(2), mood: 'cross' });
    const [x, y] = leg.on(0.46);
    const drop = distinct(valley.terraces[0], [near(valley.look, 200, 0.8), valley.look.pale, valley.look.ink], 60);
    for (const [dx, dy, r] of [[0, -0.56, 0.028], [0.07, -0.63, 0.022], [0.06, -0.55, 0.016], [0.14, -0.64, 0.02]]) pen.ball(drop, x + dx, y + dy, r);
  },
  // The piano
  (pen, valley, leg) => {
    beast(pen, valley, leg, 0.56, { ...leg.coat(0), mood: 'shut', load: piano(valley) }, SIZE * 1.08);
    person(pen, valley, leg, 0.16, { ...STANCES.reach, hands: [[0.28, -0.82], [0.3, -0.72]] }, { mood: 'puff', hat: 'cap' });
    if (leg.crowd < 0.75) person(pen, valley, leg, 0.92, 'point', { hat: 'straw', mood: 'open' });
  },
  // The wedding
  (pen, valley, leg) => {
    const { look } = valley;
    beast(pen, valley, leg, 0.62, { ...leg.coat(0), wool: look.pale, load: rider(valley, leg.rand, { hat: 'veil', hatColor: look.pale, top: look.pale, low: look.pale, trim: valley.gold, legs: 'robe', mood: 'laugh', behind: valley.terraces[1] }) });
    person(pen, valley, leg, 0.98, 'wave', { hat: 'top', hatColor: look.ink, mood: 'laugh' });
    if (leg.crowd < 0.8) {
      person(pen, valley, leg, 0.18, 'dance', { child: true, hat: 'bow' }, 0.56);
      const [x, y] = leg.on(0.2);
      for (let i = 0; i < 6; i++) pen.disc(i % 2 ? valley.gold : look.pale, x + 0.02 + i * 0.055, y - 0.56 + ((i * 7) % 4) * 0.045, 0.018);
    }
  },
  // The hat was a good hat
  (pen, valley, leg) => {
    const { look, gold } = valley;
    const black = distinct(valley.terraces[0], [lerpColor(look.ink, look.pale, 0.08), look.pale], 50);
    const [bx, by] = leg.on(0.62);
    person(pen, valley, leg, 0.42, 'carry', { mood: 'shut', hat: 'scarf', hatColor: black, top: black, low: black, legs: 'skirt' });
    person(pen, valley, leg, 0.84, { ...STANCES.walk, hands: [[-0.2, -0.56], [-0.22, -0.6]], arms: [-1, -1] }, { mood: 'shut', top: black, low: black, hat: 'none' });
    pen.at(bx + 0.01, by - 0.32, 1, (p) => {
      p.box(valley.cloths[0], -0.15, -0.05, 0.3, 0.07, 0.03);
      for (const s of [-1, 1]) p.ball(gold, s * 0.16, 0.0, 0.018);
      p.ball(near(look, 40, 0.62), 0, -0.07, 0.15, 0.028);
      p.box(near(look, 40, 0.62), -0.075, -0.18, 0.15, 0.11, [0.04, 0.04, 0, 0]);
      p.flat(black, -0.075, -0.105, 0.15, 0.025);
    }, valley.slope * 0.7);
    if (leg.crowd < 0.85) beast(pen, valley, leg, 0.1, { ...leg.coat(1), low: 0.8, mood: 'shut' }, SIZE * 0.92);
  },
  // The smallest cuts the corner
  (pen, valley, leg) => {
    beast(pen, valley, leg, 0.7, { ...leg.coat(0), mood: 'cross' });
    person(pen, valley, leg, 0.3, 'point', { mood: 'open', hat: 'straw', legs: 'skirt' });
    const [x, y] = leg.on(0.42);
    pen.at(x - 0.02, y - 0.62, SIZE * 0.6, (p) => llama(p, valley, { ...leg.coat(1), child: true, mood: 'open' }), -0.5, false, 0.034);
    const line = distinct(valley.terraces[0], [valley.look.pale, valley.look.ink], 70);
    for (const k of [0, 1, 2]) pen.line(line, 0.012, [x - 0.24 - k * 0.02, y - 0.52 + k * 0.05], [x - 0.35 - k * 0.03, y - 0.46 + k * 0.05]);
  },
  // Not one step more
  (pen, valley, leg) => {
    beast(pen, valley, leg, 0.3, { ...leg.coat(0), sit: true, mood: 'shut', load: baskets(valley, valley.cloths) });
    person(pen, valley, leg, 0.8, { hip: [0.06, -0.42], neck: [0.2, -0.7], hands: [[-0.12, -0.6], [-0.14, -0.56]], feet: [[-0.12, 0], [0.02, 0]], arms: [-1, -1], face: -1, mood: 'puff' }, { hat: 'cap' });
    const [a, b] = [leg.on(0.3), leg.on(0.8)];
    pen.line(distinct(valley.terraces[0], [valley.gold, valley.look.pale], 60), 0.016, [a[0] + 0.3, a[1] - 0.44], [b[0] - 0.07, b[1] - 0.29]);
  },
  // Knitting on the way, and what follows is the wool
  (pen, valley, leg) => {
    const yarn = valley.cloths[1 % valley.cloths.length];
    beast(pen, valley, leg, 0.66, { ...leg.coat(0), load: rider(valley, leg.rand, { hat: 'bobble', style: 2, hair: light(valley.look, valley.look.hairs[0], 0.8), mood: 'smile', extra: { held: [null, (p) => {
      p.poly(yarn, [[-0.04, 0], [0.1, 0.02], [0.08, 0.26], [-0.05, 0.24]]);
      for (const s of [-1, 1]) p.line(valley.gold, 0.02, [0.02 - s * 0.02, 0.02], [0.02 + s * 0.12, -0.1]);
    }] } }) });
    if (leg.crowd < 0.8) beast(pen, valley, leg, 0.16, { ...leg.coat(1), mood: 'open' }, SIZE * 0.8);
  },
  // Corn and pots for the village
  (pen, valley, leg) => {
    beast(pen, valley, leg, 0.22, { ...leg.coat(0), load: baskets(valley, [valley.gold, valley.green, valley.cloths[0]]) });
    if (leg.crowd < 0.85) beast(pen, valley, leg, 0.78, { ...leg.coat(1), load: baskets(valley, valley.cloths) });
    else person(pen, valley, leg, 0.78, 'walk', { hat: 'straw' });
  },
];

// scheme-mode: semantic — bg for the light, foregrounds for terraces and blankets
export const zigzagStairLlamas: PatternGenerator = {
  name: 'zigzag-stair-llamas',
  displayName: 'Zigzag Stair Llamas',
  description:
    'The way to the village goes up in zigzag and the llamas know every corner: one spits at the third, one carries a piano, a wedding meets the funeral of a hat, the smallest cuts the corner and is told off, and at the top there is soup.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stairSize = getParam(options, paramDefs, 'stairSize');
    const blankets = getParam(options, paramDefs, 'blankets');
    const caravan = getParam(options, paramDefs, 'caravan');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4, 92);
    const [slideX, slideY, hueRoll] = rolls(forkRand(rand), 3);
    const sceneOf = dealer(forkRand(rand), SCENES.length);
    const weaveOf = dealer(forkRand(rand), WEAVES.length);
    const [legAt, bendAt, plantAt] = [forkPlaces(rand), forkPlaces(rand), forkPlaces(rand)];

    const long = 1.12 * (0.45 + stairSize * 0.55);
    const climb = long * 0.62;
    const steps = Math.round(9 / stairSize ** 0.5);
    const grass = near(look, 120, night ? 0.36 : 0.6);
    const earth = near(look, 38, night ? 0.42 : 0.74);
    const valley: Valley = {
      look,
      stone: night ? lerpColor(ink, near(look, 40, 0.8), 0.66) : lerpColor(pale, near(look, 40, 0.6), 0.22),
      terraces: [grass, earth, lerpColor(grass, earth, 0.5), light(look, grass, 0.2)],
      wools: [pale, near(look, 26, 0.48), lerpColor(ink, pale, 0.6), near(look, 30, 0.3), lerpColor(pale, near(look, 34, 0.7), 0.5)],
      cloths: look.brights.map((color) => toned(look, color, night ? 0.56 : 0.46)),
      gold: near(look, 45, 0.7),
      wood: near(look, 25, 0.36),
      green: near(look, 120, 0.44),
      blankets,
      slope: -Math.atan2(climb, long),
    };
    if (single) valley.terraces = [0.56, 0.7, 0.46, 0.62].map((by) => lerpColor(ink, pale, night ? by - 0.3 : by + 0.1));

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const stepY = 1.3 * (0.6 + stairSize * 0.4);
    const [offX, offY] = [(slideX - 0.5) * long * 2, (slideY - 0.5) * stepY + 0.7];
    const [tread, rise] = [long / steps, climb / steps];

    for (const row of span(-halfH, halfH + climb, stepY, offY)) {
      const foot = offY + row * stepY;
      if (foot + stepY < -halfH || foot - climb - 0.9 > halfH) continue;
      ctx.save();
      ctx.translate(0, foot);
      const legs = span(-halfW, halfW, long, offX);
      const zigzag = (dy: number) => (c: Ctx) => {
        for (const k of legs) c.lineTo(offX + k * long, dy - (wrap(k, 2) ? climb : 0));
        c.lineTo(offX + (legs[legs.length - 1]) * long, dy + stepY + 1);
        c.lineTo(offX + legs[0] * long, dy + stepY + 1);
        c.closePath();
      };
      // Terraces in flat steps below the stairs
      const { terraces } = valley;
      const bands = 4;
      for (let b = 0; b < bands; b++) {
        const color = terraces[wrap(b + row, terraces.length)];
        pen.form(color, zigzag(0.1 + (b * stepY) / bands), 0);
        pen.stroke(deep(look, color, 0.3), 0.022, (c) => {
          for (const k of legs) c.lineTo(offX + k * long, 0.1 + (b * stepY) / bands - (wrap(k, 2) ? climb : 0));
        });
      }
      for (const k of legs.slice(0, -1)) for (let b = 1; b < bands; b++) {
        const up = wrap(k, 2) === 0;
        for (const u of [0.2, 0.5, 0.8]) {
          const [there, kind, dx] = rolls(plantAt(k, row, b * 10 + u * 5), 3);
          if (there < 0.3) continue;
          const v = u + (dx - 0.5) * 0.14;
          const [x, y] = [offX + (k + v) * long, 0.13 + ((b + 0.72) * stepY) / bands - (up ? v : 1 - v) * climb];
          const leaf = distinct(terraces[wrap(b + row, terraces.length)], [valley.green, light(look, grass, 0.6), pale], 45);
          if (kind < 0.55) for (const t of [-0.7, 0, 0.7]) pen.limb(leaf, [[x, y], [x + t * 0.06, y - 0.1 + Math.abs(t) * 0.03]], [0.014, 0.006], 0);
          else if (kind < 0.8) for (const d of [-0.05, 0.02, 0.08]) pen.disc(leaf, x + d, y - 0.03, 0.035);
          else {
            pen.line(leaf, 0.016, [x, y], [x, y - 0.1]);
            pen.disc(pick(valley.cloths, there), x, y - 0.11, 0.03);
          }
        }
      }
      // The stairs, light where they go up to the right and dark where they go down
      for (const k of legs.slice(0, -1)) {
        const up = wrap(k, 2) === 0;
        const side = up ? valley.stone : deep(look, valley.stone, 0.2);
        const top = up ? light(look, valley.stone, 0.5) : deep(look, valley.stone, 0.06);
        const x0 = offX + k * long;
        for (let i = 0; i < steps; i++) {
          const x = x0 + i * tread;
          const y = -(up ? i + 1 : steps - i) * rise;
          if (Math.abs(x) > halfW + 0.3) continue;
          pen.box(i % 2 ? side : deep(look, side, 0.07), x, y, tread, rise * 2.3 + 0.03, 0);
          pen.flat(top, x, y, tread, rise * 0.36);
        }
      }
      for (const k of legs) {
        const x = offX + k * long;
        // A place to rest at every bend
        const up = wrap(k, 2) === 1;
        const y = up ? -climb : 0;
        pen.box(valley.stone, x - 0.17, y - 0.035, 0.34, 0.15, 0.015);
        pen.flat(light(look, valley.stone, 0.5), x - 0.165, y - 0.03, 0.33, 0.035);
      }
      for (const k of legs.slice(0, -1)) {
        const up = wrap(k, 2) === 0;
        const own = legAt(k, row);
        const [crowd, tint] = rolls(own, 2);
        const x = offX + (up ? k : k + 1) * long;
        if (Math.abs(offX + (k + 0.5) * long) > halfW + long) continue;
        const scene = sceneOf(k + row * 3);
        const leg: Leg = {
          on: (u) => [0.1 + u * (long - 0.2), -(0.1 + u * (long - 0.2)) * (climb / long) - rise * 0.6],
          coat: (n) => ({ wool: valley.wools[wrap(k + n * 2 + row * 3, valley.wools.length)], cloth: clothColors(look, valley.cloths, wrap(hueRoll + tint * 0.2 + n * 0.37 + k * 0.23, 1), valley.wools[wrap(k + n * 2 + row * 3, valley.wools.length)]), weave: WEAVES[weaveOf(k * 2 + n + row * 5)] }),
          rand: own,
          crowd: crowd / Math.max(0.2, caravan),
        };
        pen.at(x, 0, 1, (p) => {
          if (crowd * 0.7 < caravan - 0.1) SCENES[scene](p, valley, leg);
          else beast(p, valley, leg, 0.5, leg.coat(0));
        }, 0, !up);
      }
      for (const k of legs) if (wrap(k, 2) === 1) {
        // At the top there is soup
        const x = offX + k * long;
        const own = bendAt(k, row);
        const [there, kind] = rolls(own, 2);
        if (there > caravan || Math.abs(x) > halfW + 0.4) continue;
        pen.at(x, -climb - 0.03, 1, (p) => {
          if (kind < 0.55) {
            const iron = distinct(terraces[0], [lerpColor(ink, pale, 0.2), pale], 50);
            who(p, own, 0.02, 0, 0.5, { ...STANCES.reach, hands: [[-0.16, -0.72], [0.12, -0.72]], arms: [1, -1], face: 0, mood: 'smile' }, { behind: terraces[0], hat: 'baker', hatColor: pale, colors: valley.cloths, extra: { held: [null, (q) => q.line(valley.wood, 0.03, [0, 0], [-0.06, 0.24])] } });
            p.blob(iron, [[-0.14, -0.2], [0.14, -0.2], [0.17, -0.08], [0.09, 0], [-0.09, 0], [-0.17, -0.08]]);
            p.ball(near(look, 28, 0.6), 0, -0.2, 0.135, 0.035);
          } else if (kind < 0.8) {
            for (const s of [-1, 1]) p.line(valley.wood, 0.04, [s * 0.12, 0], [s * 0.12, -0.5]);
            p.line(valley.wood, 0.05, [-0.17, -0.5], [0.17, -0.5]);
            p.blob(valley.gold, [[-0.04, -0.46], [0.04, -0.46], [0.08, -0.28], [0.11, -0.22], [-0.11, -0.22], [-0.08, -0.28]]);
            p.ball(deep(look, valley.gold, 0.4), 0, -0.2, 0.025);
          } else who(p, own, 0, 0, 0.5, 'sit', { behind: terraces[0], hat: 'straw', mood: 'shut', colors: valley.cloths });
        });
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
