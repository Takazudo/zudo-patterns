import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hammockSize', label: 'Hammock Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'weave', label: 'Weave', min: 0.7, max: 1.5, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'beachLife', label: 'Beach Life', min: 0.1, max: 1, step: 0.05, defaultValue: 0.8 },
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

/** A place on a hanging cloth: `t` from end to end, `v` from the upper (0) to the lower edge (1) */
type Warp = (t: number, v: number) => Dot;
type Cloth = readonly [string, string, string];

interface Beach {
  look: Look;
  sea: string;
  sand: string;
  trunk: string;
  leaf: string;
  rope: string;
  nut: string;
  colors: string[];
  /** Half the way from palm to palm */
  half: number;
  /** Height of the knots, and how deep the cloth hangs and reaches */
  knot: number;
  dip: number;
  wide: number;
  /** Size of the woven figures */
  figure: number;
}

const cut = (...points: Dot[]) => points;

/** Figures that repeat over the cloth, in cells of one by one: those in the second and those in the third colour */
const MOTIFS: readonly (readonly [Dot[][], Dot[][]])[] = [
  [[cut([0, 0], [0.5, 0.5], [1, 0], [1, 0.5], [0.5, 1], [0, 0.5])], [cut([0.28, 0], [0.72, 0], [0.5, 0.24])]],
  [[cut([0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5])], [cut([0.5, 0.26], [0.74, 0.5], [0.5, 0.74], [0.26, 0.5])]],
  [[cut([0, 0], [0.5, 0], [0.5, 0.5], [0, 0.5]), cut([0.5, 0.5], [1, 0.5], [1, 1], [0.5, 1])], [cut([0.62, 0.12], [0.88, 0.12], [0.88, 0.38], [0.62, 0.38])]],
  [[cut([0, 1], [0.5, 0], [1, 1])], [cut([0.28, 1], [0.5, 0.52], [0.72, 1])]],
  [[cut([0.08, 0], [0.5, 0], [0.5, 1], [0.08, 1])], [cut([0.66, 0], [0.84, 0], [0.84, 1], [0.66, 1])]],
  [[cut([0, 0], [0.45, 0], [0.95, 0.5], [0.45, 1], [0, 1], [0.5, 0.5])], [cut([0.02, 0.32], [0.2, 0.5], [0.02, 0.68])]],
  [[cut([0, 0], [1, 0], [0.5, 0.5]), cut([0, 1], [0.5, 0.5], [1, 1])], [cut([0, 0.2], [0.24, 0.5], [0, 0.8]), cut([1, 0.2], [1, 0.8], [0.76, 0.5])]],
  [[cut([0, 1], [0, 0.72], [0.18, 0.72], [0.18, 0.44], [0.36, 0.44], [0.36, 0.14], [0.64, 0.14], [0.64, 0.44], [0.82, 0.44], [0.82, 0.72], [1, 0.72], [1, 1])], [cut([0.36, 1], [0.36, 0.66], [0.64, 0.66], [0.64, 1])]],
  [[cut([0, 0.5], [0.28, 0.08], [0.72, 0.08], [1, 0.5], [0.72, 0.92], [0.28, 0.92])], [cut([0.26, 0.5], [0.5, 0.24], [0.74, 0.5], [0.5, 0.76])]],
  [[cut([0.04, 0.06], [0.96, 0.06], [0.96, 0.44], [0.04, 0.44])], [cut([0.32, 0.5], [0.68, 0.5], [0.68, 1], [0.32, 1])]],
  [[Array.from({ length: 16 }, (_, k): Dot => polar(k % 2 ? 0.33 : 0.5, (k / 16) * TAU, 0.5, 0.5))], [cut([0.5, 0.3], [0.7, 0.5], [0.5, 0.7], [0.3, 0.5])]],
];
/** One more kind is an open net */
const NET = MOTIFS.length;

const sling = (x0: number, x1: number, y: number, dip: number, wide: number, blunt = 0.26): Warp => (t, v) => {
  const k = 0.13 + 0.74 * t;
  return [mix(x0, x1, k), y + 4 * dip * k * (1 - k) + v * wide * (blunt + (1 - blunt) * Math.sin(Math.PI * Math.max(0, Math.min(1, t))) ** 0.8)];
};

const edge = (warp: Warp, v: number, from = 0, to = 1): Dot[] => Array.from({ length: 13 }, (_, i) => warp(mix(from, to, i / 12), v));
const sheet = (warp: Warp, v0: number, v1: number, from = 0, to = 1) => (c: Ctx) => {
  for (const point of [...edge(warp, v0, from, to), ...edge(warp, v1, from, to).reverse()]) c.lineTo(...point);
  c.closePath();
};

/** The cloth from `from` to `to`; the figures stretch with it */
function fabric(pen: Pen, beach: Beach, warp: Warp, kind: number, [base, second, third]: Cloth, from = 0, to = 1) {
  const { ctx } = pen;
  const cols = Math.max(4, Math.round((9 * beach.half) / 0.72 / beach.figure));
  const rows = beach.figure > 1.15 ? 2 : beach.figure > 0.85 ? 3 : 4;
  if (kind === NET) {
    const mesh = (c: Ctx) => {
      for (let i = -rows; i <= cols; i++) for (const way of [0, 1]) for (let j = 0; j <= rows; j++) {
        const [t, v] = [(i + j) / cols, way ? 1 - j / rows : j / rows];
        const point = warp(mix(from, to, Math.max(0, Math.min(1, t))), v);
        if (j) c.lineTo(...point);
        else c.moveTo(...point);
      }
    };
    pen.stroke(deep(pen.look, base, 0.7), 0.026, mesh);
    pen.stroke(base, 0.016, mesh);
    for (const v of [0, 1]) {
      pen.form(second, sheet(warp, v - 0.07, v + 0.07, from, to), 0.01);
    }
    return;
  }
  pen.form(base, sheet(warp, 0, 1, from, to));
  const [v0, v1] = [0.17, 0.83];
  MOTIFS[kind].forEach((figures, layer) => {
    ctx.fillStyle = layer ? third : second;
    ctx.beginPath();
    for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) for (const figure of figures) {
      figure.forEach(([u, v], k) => {
        const point = warp(mix(from, to, (i + u) / cols), mix(v0, v1, (j + v) / rows));
        if (k) ctx.lineTo(...point);
        else ctx.moveTo(...point);
      });
      ctx.closePath();
    }
    ctx.fill();
  });
  for (const [a, b] of [[0, 0.12], [0.88, 1]]) pen.form(third, sheet(warp, a, b, from, to), 0);
  for (const v of [0.145, 0.855]) pen.stroke(second, 0.01, (c) => traceSmooth(c, edge(warp, v, from, to), false));
}

/** Tassels along the lower edge */
function fringe(pen: Pen, warp: Warp, color: string, from = 0, to = 1) {
  const spots = Array.from({ length: 15 }, (_, i) => warp(mix(from + 0.02, to - 0.02, i / 14), 1));
  for (const [tone, width] of [[deep(pen.look, color, 0.7), 0.03], [color, 0.02]] as const) pen.stroke(tone, width, (c) => {
    for (const [x, y] of spots) {
      c.moveTo(x, y + 0.004);
      c.lineTo(x, y + 0.06);
    }
  });
}

interface Hung {
  cloth: Cloth;
  kind: number;
  /** Drawn between the back and the front of the cloth */
  inside?: () => void;
  /** Where the weaving ends, 1 when it is done */
  done?: number;
  /** The strings on the right that have been cut */
  loose?: number;
}

/** A hammock between two knots */
function hammock(pen: Pen, beach: Beach, warp: Warp, a: Dot, b: Dot, { cloth, kind, inside, done = 1, loose = 0 }: Hung) {
  const { rope, look } = beach;
  const strings = (color: string, width: number) => pen.stroke(color, width, (c) => {
    for (let i = 0; i < 6; i++) {
      c.moveTo(...a);
      c.lineTo(...warp(0, i / 5));
      if (i < loose) {
        const [x, y] = warp(1, i / 5);
        c.moveTo(x, y);
        c.quadraticCurveTo(x + 0.09, y - 0.02 - i * 0.015, x + 0.05 + i * 0.02, y + 0.09);
      } else {
        c.moveTo(...b);
        c.lineTo(...warp(1, i / 5));
      }
    }
  });
  strings(deep(look, rope, 0.7), 0.018);
  strings(rope, 0.009);
  if (kind !== NET) pen.form(deep(look, cloth[0], 0.42), sheet(warp, -0.3, 0.2, 0, done));
  if (done < 1) {
    // Only the long threads so far
    for (const [color, width] of [[deep(look, rope, 0.7), 0.02], [rope, 0.01]] as const) pen.stroke(color, width, (c) => {
      for (let i = 0; i < 7; i++) for (const t of [done - 0.02, mix(done, 1, 0.5), 1]) {
        if (t < done) c.moveTo(...warp(t, i / 6));
        else c.lineTo(...warp(t, i / 6));
      }
    });
  }
  if (inside) pen.clip((c) => {
    for (const point of [[a[0] - 0.3, -1.6], ...edge(warp, 0.8), [b[0] + 0.3, -1.6]] as Dot[]) c.lineTo(...point);
    c.closePath();
  }, inside);
  fringe(pen, warp, cloth[1], 0, done);
  fabric(pen, beach, warp, kind, cloth, 0, done);
}

/** Lies back with the hip at (0, 0) and the head on the left */
const RECLINE: Pose = { hip: [0, 0], neck: [-0.25, -0.24], hands: [[-0.4, -0.38], [0.05, -0.2]], feet: [[0.4, -0.24], [0.44, -0.14]], arms: [1, -1], legs: [-1, -1], face: 1 };

function ballOfYarn(pen: Pen, color: string, x: number, y: number, r: number) {
  const dark = deep(pen.look, color, 0.4);
  pen.ball(color, x, y - r, r);
  for (const [dx, from] of [[-0.9, -0.75], [-0.5, -0.9], [0, -1]]) pen.arc(dark, r * 0.12, x + dx * r, y - r + r * 0.5, r * 0.95, from, 0.02 + from * 0.1);
  pen.arc(light(pen.look, color, 0.5), r * 0.14, x, y - r, r * 0.66, 1.08 * Math.PI, 1.4 * Math.PI);
}

/** A crab, one unit wide, that stands on y = 0 */
function crab(pen: Pen, color: string, open = 0.5) {
  for (const s of [-1, 1]) {
    for (let i = 0; i < 3; i++) pen.curve(color, 0.055, [[s * 0.22, -0.2], [s * (0.36 + i * 0.05), -0.26 + i * 0.05], [s * (0.36 + i * 0.07), 0]]);
    pen.limb(color, [[s * 0.24, -0.3], [s * 0.42, -0.42], [s * 0.38, -0.56]], [0.04, 0.035, 0.05]);
    pen.at(s * 0.38, -0.62, 1, (p) => {
      p.form(color, (c) => {
        c.moveTo(0, 0);
        c.arc(0, 0, 0.15, -Math.PI / 2 + open, TAU - Math.PI / 2 - open);
        c.closePath();
      });
    }, s * 0.2);
    pen.line(color, 0.035, [s * 0.09, -0.38], [s * 0.1, -0.5]);
    pen.ball(pen.look.pale, s * 0.1, -0.52, 0.055);
    pen.disc(pen.look.ink, s * 0.1 + 0.012, -0.52, 0.028);
  }
  pen.ball(color, 0, -0.26, 0.3, 0.19);
  pen.arc(pen.look.ink, 0.022, 0, -0.27, 0.09, 0.15 * Math.PI, 0.85 * Math.PI);
}

function palm(pen: Pen, beach: Beach, lean: number, turn: number) {
  const { trunk, leaf, look, nut } = beach;
  const line: Dot[] = [[0, 0.02], [lean * 0.02, -0.4], [lean * 0.05, -0.72], [lean * 0.12, -1.02]];
  const frond = (angle: number, long: number, color: string) => pen.at(lean * 0.12, -1.02, long, (p) => {
    const droop = Math.cos(angle) > 0 ? 1 : -1;
    const tips: Dot[] = [];
    const lower: Dot[] = [];
    for (let i = 0; i <= 6; i++) {
      const u = i / 6;
      const [x, y] = [u, droop * 0.42 * u * u];
      const w = 0.17 * Math.sin(Math.PI * (0.12 + u * 0.86));
      tips.push([x, y - w]);
      if (i < 6) lower.push([x + 0.07, y + w * 1.15], [x + 0.13, y + w * 0.45]);
    }
    p.form(color, (c) => {
      for (const point of [...tips, ...lower.reverse()]) c.lineTo(...point);
      c.closePath();
    }, 0.03);
    p.curve(light(look, color, 0.35), 0.03, [[0.02, 0], [0.5, droop * 0.105], [0.94, droop * 0.37]]);
  }, angle);
  for (const [a, l] of [[-2.2, 0.36], [-0.95, 0.36], [-1.57, 0.32]]) frond(a + turn, l, deep(look, leaf, 0.3));
  pen.limb(trunk, line, [0.075, 0.05, 0.045, 0.042]);
  for (let i = 1; i < 8; i++) {
    const [x, y] = between(line[0], line[2], i / 8);
    pen.arc(deep(look, trunk, 0.35), 0.014, x, y - 0.03, 0.055, 0.25 * Math.PI, 0.75 * Math.PI);
  }
  for (const [x, y] of [[-0.06, -0.95], [0.06, -0.96], [0, -0.92]]) pen.ball(nut, lean * 0.12 + x, y, 0.046);
  for (const [a, l] of [[-2.95, 0.46], [-0.2, 0.46], [-2.55, 0.44], [-0.6, 0.44]]) frond(a + turn, l, leaf);
}

type Scene = (pen: Pen, beach: Beach, rand: Rand, cloth: Cloth, kind: number) => void;

const plain = (beach: Beach, deeper = 0, wider = 1): [Warp, Dot, Dot] => {
  const { half, knot, dip: drop, wide } = beach;
  return [sling(-half, half, knot, drop + deeper, wide * wider), [-half, knot], [half, knot]];
};

const drink = (beach: Beach, straw: string) => (p: Pen) => {
  p.ball(beach.nut, 0.02, -0.03, 0.07);
  p.disc(beach.look.pale, 0.02, -0.075, 0.05, 0.022);
  p.line(straw, 0.02, [0.03, -0.08], [0.07, -0.19]);
};
const shuttle = (color: string, yarn: string) => (p: Pen) => {
  p.poly(color, [[-0.05, 0], [0.04, -0.045], [0.17, 0], [0.04, 0.045]]);
  p.flat(yarn, 0, -0.022, 0.09, 0.044);
};

const SCENES: readonly Scene[] = [
  // He has woven himself in
  (pen, beach, rand, cloth, kind) => {
    const [, a, b] = plain(beach);
    const { half, knot, dip: drop, wide } = beach;
    const tube = sling(-half, half, knot - 0.03, drop, wide * 1.12, 0.5);
    const [hx, hy] = tube(0.27, 0.3);
    const [fx, fy] = tube(0.97, 0.3);
    hammock(pen, beach, tube, a, b, { cloth, kind: kind === NET ? 0 : kind, inside: () => {
      const { shoe } = who(pen, rand, hx, hy + 0.1, 0.7, { hip: [0.05, -0.08], neck: [-0.04, -0.42], hands: [[-0.3, -0.66], [0.27, -0.72]], feet: [[0.12, 0.1], [0.14, 0.1]], arms: [1, -1], face: 0 }, { behind: beach.sea, mood: 'open', hat: 'none', extra: { held: [null, shuttle(beach.trunk, cloth[1])] } });
      for (const dx of [-0.13, 0]) pen.limb(shoe, [[fx + dx - 0.02, fy + 0.1], [fx + dx, fy - 0.06], [fx + dx + 0.05, fy - 0.08]], [0.034, 0.034, 0.024]);
    } });
    ballOfYarn(pen, cloth[1], 0.1, 0.13, 0.085);
    pen.curve(cloth[1], 0.014, [[0.18, 0.11], [0.32, 0.12], [0.3, 0], tube(0.66, 1)]);
  },
  // For the whale; it is almost done
  (pen, beach, rand, cloth, kind) => {
    const { look, sand, half } = beach;
    const skin = distinct(beach.sea, [look.single ? look.brights[1] : near(look, 230, look.night ? 0.62 : 0.3), look.ink, look.pale], 60);
    const mist = distinct(beach.sea, [look.pale, look.ink], 60);
    const trace = (c: Ctx) => traceSmooth(c, [[-0.52, -0.2], [-0.52, -0.52], [-0.22, -0.72], [0.14, -0.62], [0.36, -0.4], [0.44, -0.2]]);
    pen.curve(mist, 0.026, [[-0.24, -0.72], [-0.26, -0.86], [-0.38, -0.9], [-0.42, -0.82]]);
    pen.curve(mist, 0.026, [[-0.24, -0.72], [-0.2, -0.86], [-0.08, -0.9], [-0.04, -0.82]]);
    pen.form(skin, trace);
    pen.blob(skin, [[0.42, -0.36], [0.4, -0.52], [0.26, -0.6], [0.42, -0.62], [0.48, -0.54], [0.56, -0.62], [0.68, -0.58], [0.56, -0.5], [0.52, -0.34]]);
    pen.clip(trace, () => pen.disc(light(look, skin, 0.6), -0.44, -0.16, 0.34, 0.2));
    const dark = distinct(skin, [look.pale, look.ink], 90);
    pen.disc(dark, -0.32, -0.5, 0.032);
    pen.arc(dark, 0.02, -0.42, -0.46, 0.09, 0.1 * Math.PI, 0.6 * Math.PI);
    const [warp, a, b] = plain(beach, 0.12, 1.25);
    hammock(pen, beach, warp, a, b, { cloth, kind: kind === NET ? 1 : kind, done: 0.66 });
    const [x, y] = warp(0.68, 0.5);
    who(pen, rand, Math.min(half - 0.16, x + 0.2), 0.13, 0.62, 'reach', { behind: sand, mirror: true, hat: 'scarf', extra: { held: [null, shuttle(beach.trunk, cloth[1])] } });
    pen.curve(cloth[1], 0.014, [[x, y], [x + 0.06, y + 0.1], [x - 0.1, 0.1]]);
    ballOfYarn(pen, cloth[1], x - 0.14, 0.17, 0.08);
  },
  // Three in one
  (pen, beach, rand, cloth, kind) => {
    const [warp, a, b] = plain(beach, 0.05, 1.05);
    const skins: string[] = [];
    hammock(pen, beach, warp, a, b, { cloth, kind, inside: () => {
      for (const [t, size, turn, hat] of [[0.27, 0.62, 0.3, 'straw'], [0.72, 0.6, -0.34, 'scarf'], [0.49, 0.72, 0.16, 'none']] as const) {
        const [x, y] = warp(t, 0);
        const { skin } = who(pen, rand, x - turn * 0.4, y + size * (t === 0.49 ? 0.46 : 0.7), size, { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.17, -0.6], [0.17, -0.6]], feet: [[-0.05, 0], [0.05, 0]], face: 0, mood: 'sleep' }, { behind: beach.sea, hat, turn, child: t === 0.49, legs: 'trousers' });
        skins.push(skin);
      }
    } });
    for (const t of [0.33, 0.62]) {
      const [x, y] = warp(t, 0.02);
      pen.limb(skins[t < 0.5 ? 0 : 1], [[x, y - 0.02], [x + 0.02, y + 0.09], [x, y + 0.16]], [0.026, 0.022, 0.026]);
    }
  },
  // The coconut
  (pen, beach, rand, cloth, kind) => {
    const [warp, a, b] = plain(beach);
    const [x, y] = warp(0.5, 0);
    hammock(pen, beach, warp, a, b, { cloth, kind, inside: () => {
      who(pen, rand, x - 0.02, y + 0.04, 0.64, { ...RECLINE, hands: [[-0.42, -0.5], [0.06, -0.52]] }, { behind: beach.sea, mood: 'open', legs: 'shorts' });
    } });
    const fall = distinct(beach.look.bg, [beach.look.ink, beach.look.pale], 80);
    for (const dx of [-0.05, 0, 0.05]) pen.line(fall, 0.012, [x + 0.16 + dx, -0.98 + Math.abs(dx)], [x + 0.16 + dx, -0.8 + Math.abs(dx)]);
    pen.at(x + 0.16, -0.69, 1, (p) => {
      p.ball(beach.nut, 0, 0, 0.075, 0.07);
      for (const [dx, dy] of [[-0.025, 0.02], [0.025, 0.02], [0, 0.045]]) p.disc(pen.look.ink, dx, dy, 0.01);
    });
  },
  // The wrong thread
  (pen, beach, rand, cloth, kind) => {
    const { half, knot, dip: drop, wide, look } = beach;
    const warp = sling(-half, half - 0.04, knot, drop + 0.06, wide);
    const tilt: Warp = (t, v) => {
      const [x, y] = warp(t, v);
      return [x, y + 0.16 * t * t];
    };
    const [x, y] = tilt(0.54, 0);
    hammock(pen, beach, tilt, [-half, knot], [half, knot], { cloth, kind, loose: 4, inside: () => {
      who(pen, rand, x, y + 0.03, 0.64, { ...RECLINE, hands: [[-0.52, -0.3], [0.12, -0.5]], mood: 'open' }, { behind: beach.sea, hat: 'cap' });
    } });
    const red = distinct(beach.sea, [look.single ? look.ink : near(look, 8, 0.46), ...beach.colors], 70);
    pen.at(half - 0.15, knot + 0.05, 0.36, (p) => crab(p, red, 0.42), 0.25);
  },
  // The loom
  (pen, beach, rand, cloth, kind) => {
    const { trunk, half, look, rope } = beach;
    const wood = distinct(beach.sea, [trunk, light(look, trunk, 0.4), look.pale], 60);
    const w = half * 0.56;
    const [x0, x1, top, low] = [-w - 0.08, w - 0.08, -0.84, -0.02];
    pen.flat(lerpColor(beach.sea, look.pale, 0.42), x0, top, x1 - x0, low - top);
    for (let i = 0; i <= 14; i++) pen.line(deep(look, rope, i % 2 ? 0.1 : 0.4), 0.01, [mix(x0, x1, i / 14), top], [mix(x0, x1, i / 14), low]);
    const flat: Warp = (t, v) => [mix(x0 + 0.02, x1 - 0.02, t), mix(-0.52 + Math.sin(t * 9) * 0.012, low, v)];
    fabric(pen, { ...beach, half: half * 0.62 }, flat, kind === NET ? 7 : kind, cloth);
    for (const x of [x0, x1]) pen.box(wood, x - 0.035, top - 0.07, 0.07, 1.02, 0.02);
    for (const y of [top, low]) pen.box(wood, x0 - 0.09, y - 0.032, x1 - x0 + 0.18, 0.064, 0.03);
    pen.box(light(look, wood, 0.35), x0 - 0.02, -0.63, x1 - x0 + 0.04, 0.045, 0.02);
    who(pen, rand, x1 + 0.16, 0.14, 0.66, 'reach', { behind: beach.sand, mirror: true, hat: 'straw', legs: 'skirt', extra: { held: [null, shuttle(trunk, cloth[2])] } });
    pen.box(near(look, 40, 0.6), x0 - 0.06, 0.06, 0.24, 0.13, [0.01, 0.01, 0.05, 0.05]);
    beach.colors.slice(0, 3).forEach((color, i) => ballOfYarn(pen, color, x0 + i * 0.075 - 0.015, 0.09, 0.05));
    pen.box(near(look, 40, 0.6), x0 - 0.06, 0.07, 0.24, 0.12, [0.01, 0.01, 0.05, 0.05]);
  },
  // A push for the grandmother
  (pen, beach, rand, cloth, kind) => {
    const { half, knot, dip: drop, wide, look } = beach;
    const warp = sling(-half, half, knot, drop + 0.02, wide);
    const swing: Warp = (t, v) => {
      const [x, y] = warp(t, v);
      return [x + 0.1 * Math.sin(Math.PI * t), y - 0.05 * Math.sin(Math.PI * t)];
    };
    const [x, y] = swing(0.5, 0);
    hammock(pen, beach, swing, [-half, knot], [half, knot], { cloth, kind, inside: () => {
      who(pen, rand, x + 0.04, y + 0.05, 0.64, { ...RECLINE, hands: [[-0.12, -0.2], [0.1, -0.24]], mood: 'laugh' }, { behind: beach.sea, hair: distinct(beach.sea, [light(look, look.hairs[0], 0.8), look.ink], 50), style: 2, skin: look.skins[2], hat: 'none', legs: 'skirt' });
    } });
    who(pen, rand, -half + 0.23, 0.15, 0.74, { hip: [0, -0.44], neck: [0.12, -0.74], hands: [[0.38, -0.74], [0.4, -0.66]], feet: [[-0.24, 0], [0.12, 0]], mood: 'laugh' }, { behind: beach.sand, child: true });
  },
  // With a book, and a friend below
  (pen, beach, rand, cloth, kind) => {
    const { look, half } = beach;
    const [warp, a, b] = plain(beach, -0.04, 0.92);
    const [x, y] = warp(0.5, 0);
    hammock(pen, beach, warp, a, b, { cloth, kind, inside: () => {
      const cover = pick(beach.colors, rand());
      who(pen, rand, x, y + 0.04, 0.64, { ...RECLINE, hands: [[0, -0.38], [0.04, -0.34]] }, { behind: beach.sea, hat: 'straw', extra: { held: [null, (p) => {
        p.poly(cover, [[-0.02, -0.13], [0.1, -0.16], [0.13, 0.03], [0, 0.06]]);
        p.poly(look.pale, [[-0.03, -0.12], [-0.13, -0.15], [-0.12, 0.03], [-0.01, 0.05]]);
      }] } });
    } });
    // The cat has a small one
    const mini = sling(-0.42 * half - 0.12, 0.42 * half + 0.12, 0.0, 0.14, 0.14);
    for (const s of [-1, 1]) pen.line(deep(look, beach.trunk, 0.2), 0.03, [s * (0.42 * half + 0.12), -0.02], [s * (0.42 * half + 0.14), 0.24]);
    const small: Cloth = [cloth[1], cloth[0], cloth[2]];
    const [mx, my] = mini(0.42, 0);
    const fur = distinct(beach.sand, [near(look, 25, 0.5), look.ink, look.pale], 70);
    hammock(pen, { ...beach, half: 0.4, figure: Math.max(beach.figure, 0.9) }, mini, [-0.42 * half - 0.12, 0], [0.42 * half + 0.12, 0], { cloth: small, kind: (kind + 4) % NET, inside: () => pen.at(mx, my + 0.09, 0.25, (p) => sittingCat(p, fur, distinct(fur, [look.pale, look.ink], 60), 'sleep')) });
  },
  // A drink with a view
  (pen, beach, rand, cloth, kind) => {
    const { look } = beach;
    const [warp, a, b] = plain(beach);
    const [x, y] = warp(0.5, 0);
    hammock(pen, beach, warp, a, b, { cloth, kind, inside: () => {
      who(pen, rand, x, y + 0.04, 0.64, { ...RECLINE, hands: [[-0.4, -0.4], [0.14, -0.36]], mood: 'shut' }, { behind: beach.sea, legs: 'shorts', extra: { held: [null, drink(beach, beach.colors[0])] } });
    } });
    // Someone winds the yarn, someone holds it
    const yarn = distinct(beach.sand, [cloth[1], ...beach.colors, look.ink], 70);
    who(pen, rand, -0.24, 0.2, 0.52, 'floor', { behind: beach.sand });
    who(pen, rand, 0.24, 0.2, 0.52, 'floor', { behind: beach.sand, mirror: true, hat: 'band' });
    pen.curve(yarn, 0.014, [[-0.14, 0.08], [0, 0.04], [0.14, 0.08]]);
    ballOfYarn(pen, yarn, 0.13, 0.12, 0.05);
    pen.stroke(yarn, 0.03, (c) => c.ellipse(-0.14, 0.08, 0.035, 0.06, 0, 0, TAU));
  },
  // The children test it
  (pen, beach, rand, cloth, kind) => {
    const [warp, a, b] = plain(beach, 0.03);
    hammock(pen, beach, warp, a, b, { cloth, kind });
    const spots = [[0.3, 'leap', -0.2], [0.66, 'dance', -0.06]] as const;
    for (const [t, stance, dy] of spots) {
      const [x, y] = warp(t, 0);
      who(pen, rand, x, y + dy, 0.62, stance, { behind: beach.sea, child: true, mood: 'laugh' });
    }
    who(pen, rand, 0, 0.18, 0.56, 'akimbo', { behind: beach.sand, hat: 'straw', legs: 'skirt' });
  },
];

// scheme-mode: semantic — bg for the sky, foregrounds for sea, sand and cloths
export const hammockWeaverBeach: PatternGenerator = {
  name: 'hammock-weaver-beach',
  displayName: 'Hammock Weaver Beach',
  description:
    'On this beach they weave hammocks and try them at once: a weaver has woven himself in, one for a whale is almost done, three sleep in the next, a coconut falls into the fourth, and a crab cuts the wrong thread.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hammockSize = getParam(options, paramDefs, 'hammockSize');
    const figure = getParam(options, paramDefs, 'weave');
    const beachLife = getParam(options, paramDefs, 'beachLife');

    const look = lookOf(bg, fgColors);
    const { night, single, pale } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36, 84);
    const [slideX, slideY, hueRoll] = rolls(forkRand(rand), 3);
    const sceneOf = dealer(forkRand(rand), SCENES.length);
    const kindOf = dealer(forkRand(rand), NET + 1);
    const [treeAt, sceneAt, restAt] = [forkPlaces(rand), forkPlaces(rand), forkPlaces(rand)];

    const half = 0.74 * (0.4 + hammockSize * 0.6);
    const sea = near(look, 200, night ? 0.34 : 0.58);
    const beach: Beach = {
      look,
      sea,
      sand: near(look, 44, night ? 0.5 : single ? 0.92 : 0.84),
      trunk: near(look, 28, night ? 0.42 : 0.38),
      leaf: near(look, 135, night ? 0.56 : 0.42),
      rope: lerpColor(near(look, 44, 0.9), pale, 0.5),
      nut: near(look, 24, 0.24),
      colors: look.brights.map((color) => toned(look, color, night ? 0.6 : 0.46)),
      half,
      knot: -0.66,
      dip: 0.17,
      wide: 0.3 * hammockSize,
      figure,
    };
    const waves = [sea, lerpColor(sea, pale, night ? 0.12 : 0.24), deep(look, sea, 0.14), lerpColor(sea, pale, night ? 0.24 : 0.46)];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const [stepX, stepY] = [half * 2, 1.36];
    const [offX, offY] = [(slideX - 0.5) * stepX, (slideY - 0.5) * stepY + 0.45];

    for (const row of span(-halfH, halfH, stepY, offY)) {
      const ground = offY + row * stepY;
      if (ground < -halfH - 0.35 || ground > halfH + 1.4) continue;
      ctx.save();
      ctx.translate(0, ground);
      const shift = offX + wrap(row, 2) * 0.5 * stepX;
      // Sky, sea and sand in flat bands
      pen.flat(bg, -halfW, -1.05, halfW * 2, 0.7);
      [-0.6, -0.5, -0.38, -0.25].forEach((y, i) => {
        pen.form(waves[(i + 2) % 4], (c) => {
          c.moveTo(-halfW - 0.2, 0.1);
          for (const k of span(-halfW, halfW, 0.36, shift)) {
            const x = shift + (k + (i % 2) * 0.5) * 0.36;
            if (i === 0) c.lineTo(x, y);
            else c.quadraticCurveTo(x - 0.18, y - 0.035, x, y);
          }
          c.lineTo(halfW + 0.6, 0.1);
          c.closePath();
        }, 0);
      });
      pen.form(pale, (c) => {
        c.moveTo(-halfW - 0.2, 0.3);
        for (const k of span(-halfW, halfW, 0.8, shift, 2)) c.quadraticCurveTo(shift + (k - 0.5) * 0.8, -0.2, shift + k * 0.8, -0.14);
        c.lineTo(halfW + 2, 0.3);
        c.closePath();
      }, 0);
      pen.form(beach.sand, (c) => {
        c.moveTo(-halfW - 0.2, 0.3);
        for (const k of span(-halfW, halfW, 0.8, shift, 2)) c.quadraticCurveTo(shift + (k - 0.5) * 0.8, -0.165, shift + k * 0.8, -0.1);
        c.lineTo(halfW + 2, 0.3);
        c.closePath();
      }, 0);
      pen.flat(beach.sand, -halfW, -0.02, halfW * 2, 0.34);
      const cols = span(-halfW, halfW, stepX, shift);
      for (const col of cols) {
        const x = shift + col * stepX;
        const own = treeAt(col, row);
        const [lean, turn] = rolls(own, 2);
        if (Math.abs(x) < halfW + 0.6) pen.at(x, 0, 1, (p) => palm(p, beach, (lean - 0.5) * 1.2, (turn - 0.5) * 0.24));
      }
      for (const col of cols) {
        const x = shift + (col + 0.5) * stepX;
        if (Math.abs(x) > halfW + half + 0.1) continue;
        const own = sceneAt(col, row);
        const [flip, hue] = rolls(own, 2);
        const cloth = clothColors(look, beach.colors, (hueRoll + col * 0.29 + row * 0.41 + hue * 0.15) % 1 < 0 ? 0 : wrap((hueRoll + col * 0.29 + row * 0.41 + hue * 0.15) * 1000, 1000) / 1000, sea);
        pen.at(x, 0, 1, (p) => SCENES[sceneOf(col + row * 3)](p, beach, own, cloth, kindOf(col + row * 5)), 0, flip < 0.5);
        // What lies in the sand in front of the palms
        const [there, what, dx, hue2] = rolls(restAt(col, row), 4);
        if (there > beachLife) continue;
        const color = distinct(beach.sand, [pick(beach.colors, hue2), ...beach.colors, look.ink], 70);
        pen.at(x + half + (dx - 0.5) * 0.16, 0.2, 1, (p) => {
          if (what < 0.28) for (const [bx, r, i] of [[-0.1, 0.075, 0], [0.07, 0.09, 1], [0, 0.05, 2]]) ballOfYarn(p, distinct(beach.sand, [beach.colors[wrap(i + Math.floor(hue2 * 5), beach.colors.length)], color], 60), bx, i === 2 ? 0.05 : 0, r);
          else if (what < 0.5) p.at(0, 0.02, 0.3, (q) => crab(q, distinct(beach.sand, [single ? look.ink : near(look, 8, 0.46), look.ink], 60)));
          else if (what < 0.7) {
            p.poly(color, Array.from({ length: 10 }, (_, k) => polar(k % 2 ? 0.045 : 0.1, (k / 10) * TAU - 0.4, 0, -0.03)));
            p.disc(distinct(color, [pale, look.ink], 60), 0, -0.03, 0.018);
          } else if (what < 0.86) for (const s of [-1, 1]) {
            p.ball(color, s * 0.05, -0.02 + s * 0.012, 0.03, 0.065, 0.2 + s * 0.12);
            p.curve(distinct(color, [pale, look.ink], 60), 0.014, [[s * 0.05 - 0.025, -0.02], [s * 0.05, -0.05], [s * 0.05 + 0.025, -0.02]]);
          } else p.at(0, 0, 0.26, (q) => smallBird(q, distinct(beach.sand, [pale, look.ink], 40), lerpColor(look.ink, pale, 0.4), near(look, 36, 0.6)));
        });
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
