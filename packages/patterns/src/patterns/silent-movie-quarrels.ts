import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'frameSize', label: 'Frame Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'quarrels', label: 'Quarrels', min: 0.5, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'actors', label: 'Actors', min: 0.6, max: 1, step: 0.05, defaultValue: 0.95 },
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
  if (wear.child) {
    // No beards and no grey hair yet
    if (wear.style === 6) wear.style = 7;
    if (!own.hair && !pen.look.hairs.includes(wear.hair)) wear.hair = distinct(wear.skin, [...pen.look.hairs, pen.look.ink], 60);
  }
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

/** Collar and sash of a kimono, on the chest */
const sash = (color: string, collar: string) => (p: Pen) => {
  p.line(collar, 0.022, [-0.05, 0], [0.02, 0.13]);
  p.line(collar, 0.022, [0.05, 0], [0, 0.09]);
  p.flat(color, -0.1, 0.17, 0.2, 0.075, 0.01);
};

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

/** A mouse, one unit long, on y = 0 */
function mouse(pen: Pen, look: Look, color: string) {
  pen.curve(deep(look, color, 0.2), 0.05, [[-0.4, -0.08], [-0.66, -0.06], [-0.8, -0.24], [-0.68, -0.36]]);
  pen.blob(color, [[-0.44, -0.02], [-0.42, -0.34], [-0.1, -0.52], [0.24, -0.4], [0.54, -0.16], [0.3, 0]]);
  for (const [x, r] of [[0.02, 0.15], [0.2, 0.17]]) {
    pen.ball(color, x, -0.52, r);
    pen.disc(near(look, 8, 0.6), x, -0.52, r * 0.55);
  }
  const dark = distinct(color, [look.ink, look.pale], 100);
  pen.disc(dark, 0.32, -0.27, 0.035);
  pen.disc(dark, 0.54, -0.16, 0.045);
}

interface Film {
  look: Look;
  strip: string;
  /** Greys from light to dark */
  greys: string[];
  /** Colours are only for what is said */
  words: string[];
  paper: string;
}

type Thing = (pen: Pen, film: Film, color: string, second: string) => void;

// ── What they say. Every thing fits into a box from -0.5 to 0.5 ─────────

const say = {
  cake: (pen, { look }, color, second) => {
    pen.box(color, -0.38, -0.04, 0.76, 0.4, 0.04);
    pen.form(look.pale, (c) => {
      c.moveTo(-0.4, -0.1);
      c.lineTo(0.4, -0.1);
      for (let i = 4; i >= 0; i--) c.quadraticCurveTo(-0.32 + i * 0.16 + 0.08, 0.24, -0.4 + i * 0.16, 0.04);
      c.closePath();
    });
    pen.disc(second, 0, -0.18, 0.1);
    pen.curve(look.ink, 0.03, [[0, -0.26], [0.04, -0.36], [0.12, -0.4]]);
    pen.box(second, -0.48, 0.36, 0.96, 0.07, 0.03);
  },
  thunder: (pen, film, color, second) => {
    pen.poly(second, [[0.02, 0.0], [-0.16, 0.26], [-0.02, 0.26], [-0.1, 0.48], [0.18, 0.16], [0.04, 0.16], [0.14, 0]]);
    pen.poly(second, [[0.34, 0.02], [0.24, 0.2], [0.31, 0.2], [0.26, 0.36], [0.42, 0.13], [0.35, 0.13], [0.42, 0.02]]);
    const dark = lerpColor(color, film.look.ink, 0.35);
    pen.form(dark, (c) => {
      c.moveTo(-0.38, 0.1);
      c.bezierCurveTo(-0.6, 0.06, -0.54, -0.24, -0.32, -0.2);
      c.bezierCurveTo(-0.26, -0.5, 0.12, -0.52, 0.18, -0.26);
      c.bezierCurveTo(0.46, -0.38, 0.62, 0.02, 0.36, 0.1);
      c.closePath();
    });
  },
  whistle: (pen, { look }, color, second) => {
    pen.ball(color, -0.12, 0.08, 0.26);
    pen.box(color, -0.14, -0.18, 0.56, 0.2, 0.03);
    pen.disc(look.ink, -0.12, 0.08, 0.1);
    for (const [a, b] of [[-0.4, -0.3], [-0.2, -0.42], [0.04, -0.4]]) pen.line(second, 0.05, [a, b], [a * 1.15, b - 0.08]);
    pen.arc(second, 0.05, -0.44, 0.08, 0.06, 0, TAU);
  },
  pie: (pen, { look }, color, second) => {
    pen.poly(second, [[-0.42, 0.1], [0.42, 0.1], [0.3, 0.34], [-0.3, 0.34]]);
    pen.form(color, (c) => {
      c.moveTo(-0.46, 0.12);
      c.bezierCurveTo(-0.3, -0.32, 0.3, -0.32, 0.46, 0.12);
      c.closePath();
    });
    for (const x of [-0.18, 0, 0.18]) pen.line(look.pale, 0.05, [x, -0.1], [x + 0.03, 0.02]);
    for (const x of [-0.14, 0.12]) pen.curve(look.ink, 0.03, [[x, -0.28], [x + 0.05, -0.36], [x, -0.44]]);
  },
  fish: (pen, { look }, color, second) => {
    pen.poly(second, [[0.18, 0], [0.48, -0.26], [0.42, 0], [0.48, 0.26]]);
    pen.ball(color, -0.1, 0, 0.36, 0.22);
    pen.disc(look.pale, -0.28, -0.05, 0.06);
    pen.disc(look.ink, -0.29, -0.05, 0.034);
    for (const x of [-0.06, 0.08]) pen.arc(second, 0.035, x, 0, 0.1, -0.4 * Math.PI, 0.4 * Math.PI);
  },
  mouse: (pen, { look }, color, second) => {
    pen.curve(second, 0.045, [[0.3, 0.2], [0.46, 0.1], [0.4, -0.08], [0.5, -0.18]]);
    pen.blob(color, [[-0.44, 0.22], [-0.2, -0.1], [0.14, -0.18], [0.36, 0.06], [0.34, 0.28], [-0.1, 0.28]]);
    pen.ball(second, -0.12, -0.14, 0.12);
    pen.disc(look.ink, -0.27, 0.08, 0.035);
    pen.disc(look.ink, -0.45, 0.2, 0.04);
  },
  umbrella: (pen, { look }, color, second) => {
    pen.line(look.ink, 0.045, [0, -0.38], [0, 0.32]);
    pen.arc(look.ink, 0.045, 0.08, 0.32, 0.08, 0, Math.PI);
    pen.form(color, (c) => {
      c.moveTo(-0.46, 0.02);
      c.bezierCurveTo(-0.4, -0.46, 0.4, -0.46, 0.46, 0.02);
      for (const x of [0.23, 0, -0.23]) c.quadraticCurveTo(x + 0.08, -0.1, x - (x ? 0 : 0), 0.02);
      c.quadraticCurveTo(-0.32, -0.1, -0.46, 0.02);
    });
    pen.form(second, (c) => {
      c.moveTo(-0.23, 0.02);
      c.quadraticCurveTo(-0.14, -0.3, 0, -0.34);
      c.quadraticCurveTo(0.14, -0.3, 0.23, 0.02);
      c.quadraticCurveTo(0.08, -0.1, 0, 0.02);
      c.quadraticCurveTo(-0.08, -0.1, -0.23, 0.02);
    });
  },
  drops: (pen, { look }, color) => {
    for (const [x, y, r] of [[-0.24, -0.06, 0.17], [0.2, -0.16, 0.14], [0.06, 0.26, 0.16]]) pen.form(color, (c) => {
      c.moveTo(x, y - r * 1.9);
      c.bezierCurveTo(x + r * 0.5, y - r * 0.9, x + r, y - r * 0.4, x + r, y);
      c.arc(x, y, r, 0, Math.PI);
      c.bezierCurveTo(x - r, y - r * 0.4, x - r * 0.5, y - r * 0.9, x, y - r * 1.9);
    });
    pen.disc(look.pale, -0.3, -0.04, 0.03, 0.06);
  },
  crown: (pen, { look }, color, second) => {
    pen.poly(color, [[-0.4, 0.3], [-0.46, -0.24], [-0.2, 0], [0, -0.36], [0.2, 0], [0.46, -0.24], [0.4, 0.3]]);
    pen.box(second, -0.4, 0.18, 0.8, 0.14, 0.02);
    for (const [x, y] of [[-0.46, -0.26], [0, -0.38], [0.46, -0.26]]) pen.ball(second, x, y, 0.06);
    pen.disc(look.pale, 0, 0.25, 0.04);
  },
  bottle: (pen, { look }, color, second) => {
    pen.box(look.pale, -0.19, -0.14, 0.38, 0.6, 0.09);
    pen.flat(color, -0.17, 0.12, 0.34, 0.31, 0.06);
    pen.box(second, -0.2, -0.24, 0.4, 0.12, 0.03);
    pen.ball(color, 0, -0.32, 0.09, 0.11);
    for (const y of [0, 0.14, 0.28]) pen.line(look.ink, 0.03, [0.04, y], [0.15, y]);
  },
  dumbbell: (pen, { look }, color, second) => {
    pen.line(look.ink, 0.07, [-0.3, 0.02], [0.3, 0.02]);
    for (const s of [-1, 1]) {
      pen.ball(color, s * 0.3, 0.02, 0.2);
      pen.disc(second, s * 0.3 - 0.06, -0.06, 0.05);
    }
  },
  cheese: (pen, film, color, second) => {
    pen.poly(color, [[-0.46, 0.06], [0.34, -0.34], [0.46, 0.06]]);
    pen.box(color, -0.46, 0.04, 0.92, 0.28, 0.02);
    for (const [x, y, r] of [[-0.24, 0.18, 0.07], [0.06, 0.12, 0.05], [0.28, 0.2, 0.08], [0.24, -0.12, 0.05]]) pen.disc(lerpColor(second, film.look.ink, 0.3), x, y, r);
  },
  hat: (pen, { look }, color, second) => {
    pen.ball(color, 0, 0.18, 0.48, 0.13);
    pen.form(color, (c) => {
      c.moveTo(-0.26, 0.16);
      c.bezierCurveTo(-0.28, -0.3, 0.28, -0.3, 0.26, 0.16);
      c.closePath();
    });
    pen.box(second, -0.26, 0.04, 0.52, 0.1, 0.02);
    for (const a of [0, 1, 2, 3, 4]) pen.disc(second, ...polar(0.09, a * TAU / 5, 0.2, 0), 0.06);
    pen.disc(look.pale, 0.2, 0, 0.05);
  },
  flower: (pen, { look }, color, second) => {
    pen.curve(near(look, 120, 0.45), 0.05, [[0, 0], [0.04, 0.26], [0, 0.48]]);
    pen.ball(near(look, 120, 0.45), 0.13, 0.3, 0.12, 0.05);
    for (let a = 0; a < 6; a++) pen.ball(color, ...polar(0.2, a * TAU / 6, 0, -0.12), 0.13);
    pen.disc(second, 0, -0.12, 0.12);
  },
  heart: (pen, { look }, color) => {
    pen.form(color, (c) => {
      c.moveTo(0, 0.4);
      c.bezierCurveTo(-0.7, -0.06, -0.36, -0.5, 0, -0.2);
      c.bezierCurveTo(0.36, -0.5, 0.7, -0.06, 0, 0.4);
    });
    pen.disc(look.pale, -0.2, -0.14, 0.06, 0.08, 0.6);
  },
  snail: (pen, { look }, color, second) => {
    pen.limb(second, [[-0.46, 0.3], [0.2, 0.28], [0.36, 0.1], [0.4, -0.08]], [0.03, 0.08, 0.09, 0.08]);
    for (const x of [0.36, 0.46]) pen.line(second, 0.035, [0.4, -0.08], [x, -0.26]);
    pen.ball(color, -0.08, 0.02, 0.28);
    pen.arc(look.pale, 0.045, -0.08, 0.02, 0.17, 0, 1.5 * Math.PI);
    pen.arc(look.pale, 0.045, -0.06, 0.02, 0.07, 0.6 * Math.PI, 1.9 * Math.PI);
  },
  moon: (pen, { look }, color, second) => {
    pen.form(color, (c) => {
      c.arc(-0.02, 0, 0.42, 0.35 * Math.PI, 1.65 * Math.PI);
      c.bezierCurveTo(-0.18, -0.2, -0.18, 0.2, 0.17, 0.37);
    });
    for (const [x, y, r] of [[0.22, -0.12, 0.05], [0.4, 0.1, 0.04], [0.16, 0.12, 0.035]]) pen.disc(second, x, y, r);
    pen.disc(look.ink, -0.26, -0.08, 0.03);
  },
  shoe: (pen, { look }, color, second) => {
    pen.form(color, (c) => {
      c.moveTo(-0.4, 0.22);
      c.lineTo(-0.4, -0.32);
      c.lineTo(-0.04, -0.32);
      c.bezierCurveTo(-0.02, -0.06, 0.44, -0.06, 0.46, 0.22);
      c.closePath();
    });
    pen.box(look.ink, -0.42, 0.2, 0.9, 0.1, 0.02);
    pen.box(second, -0.42, -0.36, 0.4, 0.1, 0.03);
    for (const y of [-0.16, -0.04]) pen.line(look.pale, 0.04, [-0.14, y], [0.02, y + 0.05]);
  },
  bone: (pen, _film, color) => {
    for (const s of [-1, 1]) for (const k of [-1, 1]) pen.ball(color, s * 0.34, k * 0.09, 0.12);
    pen.flat(color, -0.32, -0.08, 0.64, 0.16, 0);
  },
  letter: (pen, { look }, color, second) => {
    pen.box(look.pale, -0.42, -0.26, 0.84, 0.54, 0.02);
    pen.line(look.ink, 0.035, [-0.4, -0.24], [0, 0.08]);
    pen.line(look.ink, 0.035, [0.4, -0.24], [0, 0.08]);
    pen.ball(color, 0, 0.08, 0.09);
    pen.disc(second, 0, 0.08, 0.035);
  },
} satisfies Record<string, Thing>;

// ── Balloons ─────────

/** Seven ornate shapes, drawn around the middle with the half sizes `w` and `h` */
function outline(c: Ctx, kind: number, w: number, h: number) {
  if (kind === 0) {
    // Scallops
    const n = 14;
    for (let i = 0; i < n; i++) {
      const [a, b] = [(i / n) * TAU, ((i + 1) / n) * TAU];
      const [x, y] = [Math.cos(b) * w * 0.9, Math.sin(b) * h * 0.9];
      if (!i) c.moveTo(w * 0.9, 0);
      c.quadraticCurveTo(Math.cos((a + b) / 2) * w * 1.16, Math.sin((a + b) / 2) * h * 1.16, x, y);
    }
  } else if (kind === 1) {
    // Spikes, for shouting
    for (let i = 0; i < 28; i++) {
      const far = i % 2 ? 0.88 : 1.12 + (i % 4 ? 0 : 0.06);
      c.lineTo(Math.cos((i / 28) * TAU) * w * far, Math.sin((i / 28) * TAU) * h * far);
    }
  } else if (kind === 2) {
    // A plate with cut corners, as between the scenes of a silent film
    const r = 0.09;
    c.moveTo(-w + r, -h);
    c.lineTo(w - r, -h);
    c.arc(w, -h, r, Math.PI, 0.5 * Math.PI, true);
    c.lineTo(w, h - r);
    c.arc(w, h, r, 1.5 * Math.PI, Math.PI, true);
    c.lineTo(-w + r, h);
    c.arc(-w, h, r, 0, 1.5 * Math.PI, true);
    c.lineTo(-w, -h + r);
    c.arc(-w, -h, r, 0.5 * Math.PI, 0, true);
  } else if (kind === 3) {
    // Waves
    for (let i = 0; i <= 48; i++) {
      const far = 1 + 0.06 * Math.sin((i / 48) * TAU * 9);
      c.lineTo(Math.cos((i / 48) * TAU) * w * far, Math.sin((i / 48) * TAU) * h * far);
    }
  } else {
    // Curved like a mirror frame
    c.moveTo(0, -h * 1.12);
    for (const [sx, sy, first] of [[1, -1, true], [1, 1, false], [-1, 1, true], [-1, -1, false]] as const) {
      if (first) {
        c.bezierCurveTo(sx * w * 0.3, sy * h * 0.86, sx * w * 0.5, sy * h * 1.02, sx * w * 0.8, sy * h * 0.92);
        c.bezierCurveTo(sx * w * 1.06, sy * h * 0.8, sx * w * 0.86, sy * h * 0.36, sx * w * 1.08, 0);
      } else {
        c.bezierCurveTo(sx * w * 0.86, sy * h * 0.36, sx * w * 1.06, sy * h * 0.8, sx * w * 0.8, sy * h * 0.92);
        c.bezierCurveTo(sx * w * 0.5, sy * h * 1.02, sx * w * 0.3, sy * h * 0.86, 0, sy * h * 1.12);
      }
    }
  }
  c.closePath();
}

interface Speech {
  x: number;
  y: number;
  /** Where the tail ends */
  to: Dot;
  thing: Thing;
  kind: number;
  size?: number;
  color: number;
}

function balloon(pen: Pen, film: Film, { x, y, to, thing, kind, size = 1, color }: Speech) {
  const { look, words, paper } = film;
  const [w, h] = [0.255 * size, 0.205 * size];
  const first = distinct(paper, [words[wrap(color, words.length)], ...words, look.ink], 70);
  const second = distinct(paper, [words[wrap(color + 1, words.length)], words[wrap(color + 2, words.length)], look.ink], 60);
  const tail = (grow: number) => (c: Ctx) => {
    const lean = Math.sign(to[0] - x) || 1;
    const foot = x + lean * w * 0.3;
    c.moveTo(foot - 0.045 - grow, y + h * 0.7);
    c.quadraticCurveTo(foot - 0.01 - grow, y + h * 1.15, to[0], to[1] + grow * 1.6);
    c.quadraticCurveTo(foot + 0.06 + grow, y + h * 1.15, foot + 0.06 + grow, y + h * 0.7);
    c.closePath();
  };
  const body = (grow: number) => (c: Ctx) => {
    c.save();
    c.translate(x, y);
    outline(c, kind, w + grow, h + grow);
    c.restore();
  };
  pen.form(look.ink, tail(0.014), 0);
  pen.form(look.ink, body(0.018), 0);
  pen.form(paper, tail(0), 0);
  pen.form(paper, body(0), 0);
  // An inner line and pearls
  pen.stroke(first, 0.012, body(-0.028));
  if (kind === 2 || kind === 4) for (const [sx, sy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) pen.ball(first, x + sx * (w + 0.012), y + sy * (h * (kind === 4 ? 1.12 : 1) + 0.008), 0.022);
  pen.at(x, y, h * 1.42, (p) => thing(p, film, first, second), 0, false, 0.03);
}

// ── Scenes ─────────

interface Take {
  rand: Rand;
  /** Whether they speak: one, two */
  talk: readonly boolean[];
  /** Whether the second one has come */
  pair: boolean;
  kinds: readonly number[];
  color: number;
}

const grey = (film: Film, dark: number, more: Role = {}): Role => {
  const { greys } = film;
  return { behind: greys[1], top: greys[dark], low: greys[dark > 3 ? 5 : 4], trim: greys[0], shoe: greys[5], sleeve: 0.95, ...more };
};

const flat = (film: Film, color: string) => (film.look.single ? color : lerpColor(near(film.look, 38, 0.6), color, 0.82));
/** Skin and hair have no colour either */
const actor = (pen: Pen, film: Film, rand: Rand, x: number, size: number, stance: Stance | Pose, dark: number, more: Role = {}) => {
  const [skin, hair] = rolls(rand, 2);
  const { greys } = film;
  const face = flat(film, [greys[0], greys[0], greys[2], greys[3]][Math.floor(skin * 4)]);
  return who(pen, rand, x, 0, size, stance, { ...grey(film, dark), skin: face, hair: distinct(face, [hair < 0.6 ? greys[5] : greys[4], greys[5], greys[0]], 60), hatColor: greys[5], ...more });
};

type Scene = (pen: Pen, film: Film, take: Take) => void;

const table = (pen: Pen, film: Film, x: number, w: number, h: number) => {
  pen.line(film.greys[4], 0.03, [x, -h], [x, 0]);
  pen.box(film.greys[4], x - w / 2, -h, w, 0.03, 0.01);
};

/** Two talk above their heads */
const both = (pen: Pen, film: Film, { talk, kinds, color, pair }: Take, first: Thing, second: Thing, heads: readonly [Dot, Dot] = [[-0.24, -0.66], [0.26, -0.66]]) => {
  if (talk[0]) balloon(pen, film, { x: -0.33, y: -1.02, to: heads[0], thing: first, kind: kinds[0], color });
  if (talk[1] && pair) balloon(pen, film, { x: 0.33, y: -1.02, to: heads[1], thing: second, kind: kinds[1], color: color + 1 });
};

const SCENES: readonly Scene[] = [
  // He says cake and means sorry, she answers with a thundercloud
  (pen, film, take) => {
    actor(pen, film, take.rand, -0.3, 0.68, { ...STANCES.kneel, hands: [[0.24, -0.5], [0.26, -0.56]], mood: 'open' }, 4);
    if (take.pair) actor(pen, film, take.rand, 0.3, 0.66, { ...STANCES.akimbo, face: -1, nod: -0.1 }, 2, { legs: 'robe', low: film.greys[2], hat: 'scarf', mood: 'puff' });
    both(pen, film, take, say.cake, say.thunder, [[-0.26, -0.56], [0.28, -0.64]]);
  },
  // The policeman has only a whistle
  (pen, film, take) => {
    actor(pen, film, take.rand, -0.32, 0.68, { ...STANCES.point, mood: 'open' }, 5, { hat: 'helmet', style: 6, legs: 'trousers', low: film.greys[5], extra: { chest: (p) => { for (const y of [-0.12, 0, 0.12]) p.disc(film.greys[0], 0, y, 0.03); } } });
    if (take.pair) actor(pen, film, take.rand, 0.3, 0.62, { ...STANCES.run, mood: 'laugh' }, 2, { hat: 'bow', legs: 'trousers' });
    both(pen, film, take, say.whistle, say.shoe);
  },
  // A pie is the last word
  (pen, film, take) => {
    const { greys, look } = film;
    actor(pen, film, take.rand, -0.3, 0.68, { ...STANCES.point, mood: 'laugh' }, 3, { hat: 'baker', legs: 'trousers' });
    if (take.pair) {
      actor(pen, film, take.rand, 0.34, 0.68, { ...STANCES.wave, hands: [[-0.3, -0.7], [0.3, -0.74]], mood: 'open' }, 4, { hat: 'none' });
      pen.blob(look.pale, [[0.24, -0.62], [0.3, -0.7], [0.4, -0.68], [0.45, -0.58], [0.42, -0.48], [0.38, -0.42], [0.33, -0.49], [0.25, -0.5]]);
      for (const x of [0.31, 0.38]) pen.disc(look.ink, x, -0.585, 0.013);
      pen.disc(greys[3], 0.345, -0.52, 0.02, 0.026);
      for (const [x, y] of [[0.16, -0.56], [0.13, -0.66], [0.52, -0.64]]) pen.ball(look.pale, x, y, 0.02);
    }
    if (take.talk[0]) balloon(pen, film, { x: -0.1, y: -1.02, to: [-0.24, -0.66], thing: say.pie, kind: take.kinds[0], size: 1.12, color: take.color });
  },
  // Whose umbrella is it
  (pen, film, take) => {
    const cane = (p: Pen) => p.line(film.greys[5], 0.04, [0, 0.1], [0.1, -0.46]);
    actor(pen, film, take.rand, -0.3, 0.68, { ...STANCES.reach, mood: 'open' }, 4, { hat: 'top', legs: 'trousers', extra: { held: [null, cane] } });
    if (take.pair) actor(pen, film, take.rand, 0.3, 0.68, { ...STANCES.reach, mood: 'puff' }, 2, { hat: 'bow', legs: 'trousers', mirror: true, extra: { held: [null, cane] } });
    both(pen, film, take, say.umbrella, say.drops);
  },
  // Dinner for one cat
  (pen, film, take) => {
    const { greys } = film;
    actor(pen, film, take.rand, -0.32, 0.68, { ...STANCES.akimbo, mood: 'open' }, 2, { legs: 'skirt', hat: 'none', style: 2 });
    table(pen, film, 0.3, 0.34, 0.26);
    if (take.pair) pen.at(0.3, -0.26, 0.4, (p) => sittingCat(p, greys[4], greys[0], 'calm'), 0, true);
    both(pen, film, take, say.mouse, say.fish, [[-0.24, -0.66], [0.26, -0.62]]);
  },
  // The king and the baby
  (pen, film, take) => {
    const { greys } = film;
    pen.box(greys[3], -0.52, -0.6, 0.36, 0.6, 0.04);
    actor(pen, film, take.rand, -0.32, 0.72, { ...STANCES.sit, hands: [[0.24, -0.56], [0.12, -0.36]], mood: 'puff' }, 4, { style: 6, legs: 'robe', hat: 'none', extra: { head: (p) => p.poly(greys[0], [[-0.6, -0.72], [-0.7, -1.3], [-0.3, -1.02], [0, -1.4], [0.3, -1.02], [0.7, -1.3], [0.6, -0.72]]) } });
    if (take.pair) actor(pen, film, take.rand, 0.3, 0.44, { hip: [0, -0.1], neck: [0, -0.42], hands: [[-0.26, -0.62], [0.26, -0.66]], feet: [[-0.22, -0.02], [0.22, -0.02]], face: 0, mood: 'open', arms: [1, -1], legs: [1, -1] }, 1, { child: true, hat: 'none', style: 1 });
    both(pen, film, take, say.crown, say.bottle, [[-0.2, -0.66], [0.28, -0.5]]);
  },
  // The strong man and the mouse
  (pen, film, take) => {
    const { greys } = film;
    actor(pen, film, take.rand, -0.26, 0.74, { ...STANCES.akimbo, hands: [[-0.28, -0.72], [0.28, -0.72]], mood: 'open' }, 5, { build: 1.35, sleeve: 0.2, style: 6, legs: 'shorts', hat: 'none' });
    table(pen, film, 0.36, 0.24, 0.3);
    if (take.pair) pen.at(0.36, -0.3, 0.3, (p) => mouse(p, film.look, greys[1]), 0, true);
    both(pen, film, take, say.dumbbell, say.cheese, [[-0.22, -0.7], [0.34, -0.46]]);
  },
  // Both have the same hat
  (pen, film, take) => {
    const { greys } = film;
    const plume = (p: Pen) => {
      p.ball(greys[4], 0, -0.7, 1.35, 0.26);
      p.ball(greys[4], 0, -0.96, 0.7, 0.42);
      p.limb(greys[0], [[0.4, -0.9], [0.9, -1.5], [1.5, -1.3]], [0.1, 0.22, 0.06]);
    };
    actor(pen, film, take.rand, -0.3, 0.66, { ...STANCES.point, mood: 'open' }, 2, { legs: 'robe', low: greys[2], hat: 'none', style: 3, extra: { head: plume } });
    if (take.pair) actor(pen, film, take.rand, 0.3, 0.66, { ...STANCES.point, mood: 'open' }, 5, { legs: 'robe', low: greys[5], hat: 'none', style: 2, mirror: true, extra: { head: plume } });
    both(pen, film, take, say.hat, say.hat);
  },
  // There is a snail in the soup
  (pen, film, take) => {
    const { greys } = film;
    actor(pen, film, take.rand, -0.36, 0.68, { ...STANCES.sit, hands: [[0.26, -0.5], [0.2, -0.44]], mood: 'open' }, 3, { legs: 'trousers' });
    table(pen, film, -0.02, 0.34, 0.28);
    pen.form(greys[0], (c) => {
      c.moveTo(-0.12, -0.34);
      c.lineTo(0.1, -0.34);
      c.quadraticCurveTo(0.07, -0.27, -0.01, -0.27);
      c.quadraticCurveTo(-0.09, -0.27, -0.12, -0.34);
    });
    if (take.pair) actor(pen, film, take.rand, 0.36, 0.7, { ...STANCES.bow, mood: 'smile' }, 5, { legs: 'trousers', low: greys[5], hat: 'none', mirror: true });
    both(pen, film, take, say.snail, say.flower, [[-0.3, -0.64], [0.28, -0.6]]);
  },
  // The postman and the dog
  (pen, film, take) => {
    const { greys } = film;
    actor(pen, film, take.rand, -0.3, 0.68, { ...STANCES.balance, mood: 'open' }, 4, { hat: 'cap', legs: 'trousers', extra: { chest: sash(greys[1], greys[0]) } });
    if (take.pair) pen.at(0.34, 0, 0.5, (p) => {
      const fur = greys[0];
      for (const x of [0.22, 0.1]) p.limb(fur, [[x, -0.24], [x, -0.03]], [0.06, 0.045]);
      p.limb(fur, [[0.24, -0.3], [0.4, -0.5]], [0.05, 0.03]);
      p.blob(fur, [[-0.16, -0.5], [0.12, -0.44], [0.3, -0.34], [0.28, -0.16], [0, -0.16], [-0.2, -0.26]]);
      for (const x of [-0.16, -0.06]) p.limb(fur, [[x, -0.3], [x, -0.03]], [0.06, 0.045]);
      p.ball(fur, -0.2, -0.62, 0.17, 0.15);
      p.blob(fur, [[-0.26, -0.66], [-0.46, -0.68], [-0.46, -0.58], [-0.26, -0.56]]);
      p.blob(fur, [[-0.26, -0.56], [-0.4, -0.48], [-0.36, -0.42], [-0.22, -0.48]]);
      p.limb(greys[4], [[-0.1, -0.7], [-0.02, -0.5]], [0.05, 0.07]);
      p.disc(greys[5], -0.46, -0.66, 0.035);
      p.disc(greys[5], -0.26, -0.67, 0.022);
    });
    both(pen, film, take, say.letter, say.bone, [[-0.26, -0.68], [0.26, -0.42]]);
  },
  // He promises the moon, she wants shoes
  (pen, film, take) => {
    const { greys } = film;
    pen.box(greys[4], 0.12, -0.36, 0.44, 0.05, 0.01);
    for (const x of [0.16, 0.25, 0.34, 0.43, 0.52]) pen.line(greys[4], 0.026, [x, -0.34], [x, -0.05]);
    pen.box(greys[4], 0.12, -0.07, 0.44, 0.07, 0.01);
    if (take.pair) pen.at(0.32, -0.12, 1, (p) => actor(p, film, take.rand, 0, 0.58, { ...STANCES.akimbo, mood: 'puff' }, 1, { legs: 'robe', low: greys[1], hat: 'none', style: 2 }));
    for (const x of [0.2, 0.3, 0.4, 0.5]) pen.line(greys[3], 0.022, [x, -0.34], [x, -0.05]);
    pen.box(greys[4], 0.12, -0.37, 0.44, 0.04, 0.01);
    actor(pen, film, take.rand, -0.28, 0.64, { ...STANCES.kneel, hands: [[0.1, -0.4], [0.32, -0.72]], mood: 'open' }, 5, { legs: 'trousers', hat: 'straw' });
    both(pen, film, take, say.moon, say.shoe, [[-0.24, -0.56], [0.3, -0.7]]);
  },
  // Two sisters and one flower
  (pen, film, take) => {
    actor(pen, film, take.rand, -0.3, 0.6, { ...STANCES.lift, hands: [[-0.28, -0.98], [0.28, -0.98]], mood: 'open', arms: [1, -1] }, 1, { child: true, legs: 'skirt', hat: 'none', style: 2 });
    if (take.pair) actor(pen, film, take.rand, 0.3, 0.62, { ...STANCES.point, mood: 'open' }, 4, { child: true, legs: 'skirt', hat: 'none', style: 5, mirror: true });
    both(pen, film, take, say.heart, say.flower, [[-0.26, -0.6], [0.26, -0.6]]);
  },
];

/** The pianist takes both sides */
function pianist(pen: Pen, film: Film, take: Take) {
  const { greys } = film;
  for (const x of [-0.4, -0.12]) pen.line(greys[5], 0.04, [x, -0.2], [x, 0]);
  pen.box(greys[5], 0.06, -0.52, 0.44, 0.52, 0.02);
  pen.box(greys[4], 0.12, -0.46, 0.32, 0.14, 0.01);
  pen.box(greys[5], -0.06, -0.31, 0.3, 0.05, 0.01);
  pen.flat(greys[0], -0.06, -0.335, 0.24, 0.032);
  for (const x of [-0.03, 0.01, 0.07, 0.11]) pen.line(greys[5], 0.014, [x, -0.335], [x, -0.318]);
  pen.box(greys[4], -0.46, -0.22, 0.38, 0.05, 0.02);
  actor(pen, film, take.rand, -0.26, 0.76, { ...STANCES.sit, hands: [[0.26, -0.45], [0.32, -0.46]], face: 0, mood: 'smile' }, 2, { legs: 'trousers', hat: 'none' });
  if (take.talk[0]) balloon(pen, film, { x: -0.36, y: -1.02, to: [-0.27, -0.68], thing: say.heart, kind: 0, size: 0.92, color: take.color });
  if (take.talk[1]) balloon(pen, film, { x: 0.24, y: -1.01, to: [-0.16, -0.66], thing: say.thunder, kind: 1, size: 0.96, color: take.color + 1 });
}

// scheme-mode: semantic — bg tints the greys of the film, foregrounds only for what is said
export const silentMovieQuarrels: PatternGenerator = {
  name: 'silent-movie-quarrels',
  displayName: 'Silent Movie Quarrels',
  description:
    'In the silent film everybody quarrels in pictures: a man says cake and means sorry, a lady answers with a thundercloud, the policeman has only a whistle in his balloon, a pie is the last word, and the pianist takes both sides.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const frameSize = getParam(options, paramDefs, 'frameSize');
    const quarrels = getParam(options, paramDefs, 'quarrels');
    const actors = getParam(options, paramDefs, 'actors');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.38, 88) * frameSize;
    const [slideX, slideY, pianoRoll] = rolls(forkRand(rand), 3);
    const sceneOf = dealer(forkRand(rand), SCENES.length);
    const [takeAt, setAt] = [forkPlaces(rand), forkPlaces(rand)];

    const film: Film = {
      look,
      strip: lerpColor(ink, bg, night ? 0.16 : 0.06),
      greys: [0.94, 0.76, 0.58, 0.42, 0.26, 0.1].map((by) => lerpColor(ink, pale, by * (night ? 0.9 : 1))),
      words: look.brights.map((color) => toned(look, color, 0.46)),
      paper: pale,
    };
    const { strip, greys } = film;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const [stepX, stepY, high] = [1.36, 1.65, 1.29];
    const [offX, offY] = [(slideX - 0.5) * stepX, (slideY - 0.5) * stepY + 0.5];
    const hole = lerpColor(bg, night ? pale : ink, night ? 0.5 : 0.04);

    for (const row of span(-halfH, halfH, stepY, offY, 1)) {
      const floor = offY + row * stepY;
      if (floor - high - 0.3 > halfH || floor + 0.3 < -halfH) continue;
      ctx.save();
      ctx.translate(0, floor);
      const shift = offX + wrap(row, 3) * 0.37 * stepX;
      pen.flat(bg, -halfW, -high - 0.2, halfW * 2, stepY);
      pen.flat(strip, -halfW, -high - 0.14, halfW * 2, high + 0.33);
      ctx.fillStyle = hole;
      ctx.beginPath();
      const gap = stepX / 10;
      for (const k of span(-halfW, halfW, gap, shift, 1)) for (const y of [-high - 0.072, 0.122]) {
        const x = shift + (k + 0.5) * gap;
        ctx.moveTo(x + 0.036, y);
        ctx.arc(x, y, 0.036, 0, TAU);
      }
      ctx.fill();
      for (const col of span(-halfW, halfW, stepX, shift, 1)) {
        const x = shift + col * stepX;
        if (Math.abs(x) > halfW + stepX * 0.6) continue;
        const own = takeAt(col, row);
        const [one, two, second, kindA, kindB, color, flip] = rolls(own, 7);
        const [back, tone, prop] = rolls(setAt(col, row), 3);
        const take: Take = {
          rand: own,
          talk: [one < quarrels, two < quarrels],
          pair: second < actors,
          kinds: [Math.floor(kindA * 5), Math.floor(kindB * 5)],
          color: Math.floor(color * film.words.length),
        };
        const isPiano = wrap(col + row * 2 + Math.floor(pianoRoll * 5), 5) === 0;
        pen.at(x, 0, 1, (p) => p.clip((c) => c.roundRect(-0.64, -high, 1.28, high + 0.05, 0.05), () => {
          const wall = tone < 0.5 ? greys[1] : greys[2];
          p.flat(wall, -0.7, -high, 1.4, high + 0.1);
          const line = lerpColor(wall, tone < 0.5 ? greys[2] : greys[3], 0.5);
          if (isPiano || back < 0.34) {
            // Curtains
            for (const s of [-1, 1]) p.form(greys[4], (c) => {
              c.moveTo(s * 0.7, -high - 0.05);
              c.lineTo(s * 0.12, -high - 0.05);
              c.bezierCurveTo(s * 0.3, -1, s * 0.56, -0.8, s * 0.56, -0.5);
              c.bezierCurveTo(s * 0.52, -0.3, s * 0.5, -0.1, s * 0.52, 0.1);
              c.lineTo(s * 0.7, 0.1);
              c.closePath();
            });
            for (const s of [-1, 1]) p.line(greys[1], 0.024, [s * 0.52, -0.46], [s * 0.66, -0.44]);
          } else if (back < 0.67) {
            // A street with windows
            for (const [bx, w, h] of [[-0.62, 0.36, 0.7], [-0.2, 0.44, 0.54], [0.28, 0.38, 0.78]]) {
              p.flat(line, bx, -h, w, h);
              for (const wx of [0.07, 0.22]) for (const wy of [0.1, 0.28]) p.flat(wall, bx + wx, -h + wy, 0.08, 0.11);
            }
          } else {
            // Striped wallpaper
            for (let i = -5; i < 6; i++) p.flat(line, i * 0.13 - 0.025, -high, 0.05, high);
            p.flat(greys[3], -0.7, -0.24, 1.4, 0.025);
          }
          p.flat(greys[3], -0.7, -0.06, 1.4, 0.2);
          p.flat(greys[4], -0.7, -0.06, 1.4, 0.014);
          // Old films have scratches
          p.line(withAlpha(pale, 0.4), 0.008, [prop - 0.5, -high], [prop - 0.49, -high + 0.3 + tone * 0.4]);
          p.at(0, 0, 1, (q) => (isPiano ? pianist(q, film, take) : SCENES[sceneOf(col + row * 5)](q, film, take)), 0, !isPiano && flip < 0.5);
        }));
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
