import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shelfSize', label: 'Shelf Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'goodsKinds', label: 'Kinds of Goods', min: 6, max: 16, step: 1, defaultValue: 16 },
  { type: 'slider', key: 'buyers', label: 'Buyers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Paint = string | CanvasGradient;
type Trace = (ctx: Ctx) => void;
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
  form(color: Paint, trace: Trace, rim = this.rim, edge?: string) {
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
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number, edge?: string) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim, edge);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
      edge,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim, edge);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number, edge?: string) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim, edge);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: Paint, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim, edge?: string) {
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
    if (rim > 0) paint(edge ?? deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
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
  stroke(color: string, width: number, trace: Trace) {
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
  clip(trace: Trace, draw: () => void) {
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
  /** Instead of the human head: radius one, looks to the right */
  mask?: (pen: Pen) => void;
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
  const size = wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    if (extra.mask) extra.mask(head);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Tones ─────────

/** The colours a scene is painted with: palette colours near a hue, or steps of the single one */
function huesOf(look: Look) {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const tone = (hue: number, level: number, mono: number) => (single ? by(mono) : near(look, hue, level));
  const white = lerpColor(pale, '#ffffff', single ? 0 : 0.45);
  const brown = single ? by(0.32) : lerpColor(near(look, 24, 0.36), ink, 0.12);
  return {
    white,
    line: lerpColor(ink, tone(20, 0.2, 0.1), 0.25),
    red: tone(4, 0.5, 0.42),
    orange: single ? by(0.66) : lerpColor(near(look, 8, 0.54), near(look, 46, 0.72), 0.5),
    gold: tone(44, 0.7, 0.78),
    green: tone(152, 0.42, 0.36),
    leaf: tone(130, 0.54, 0.54),
    blue: tone(212, 0.4, 0.28),
    sky: lerpColor(tone(205, 0.72, 0.84), white, single ? 0 : 0.2),
    plum: tone(310, 0.42, 0.48),
    rose: tone(352, 0.7, 0.72),
    brown,
    sand: lerpColor(tone(38, 0.8, 0.88), white, single ? 0 : 0.3),
    grey: by(0.56),
    dark: lerpColor(ink, brown, 0.22),
  };
}
type Hues = ReturnType<typeof huesOf>;
const brightsOf = ({ red, gold, blue, green, plum, orange }: Hues) => [red, gold, blue, green, plum, orange];

// ── Small animals ─────────

/** The places of a row that can show: a thing at `i * step + shift` reaches `before` to the one side and `after` to the other */
function places(half: number, step: number, shift: number, before = step, after = before): number[] {
  const first = Math.ceil((-half - after - shift) / step);
  const count = Math.floor((half + before - shift) / step) - first + 1;
  return Array.from({ length: Math.max(0, count) }, (_, i) => first + i);
}
/** The entry at an index that can be negative or too large */
const ring = <T,>(list: readonly T[], index: number): T => list[wrap(Math.floor(index), list.length)];

// ── Ways to stand ─────────

const STAND: Pose = { hip: [0, -0.448], neck: [0, -0.758], hands: [[-0.15, -0.42], [0.15, -0.42]], feet: [[-0.06, 0], [0.06, 0]], face: 0 };
const WALK: Pose = { hip: [0, -0.42], neck: [0.03, -0.73], hands: [[0.17, -0.5], [-0.12, -0.46]], feet: [[-0.17, -0.02], [0.15, 0]], face: 1 };

// ── Souvenirs: they stand on y = 0, about 0.3 high ─────────

interface Ware {
  hues: Hues;
  /** Main tone, second tone; both stand out from the shelf */
  a: string;
  b: string;
  c: string;
}
const smile = (pen: Pen, line: string, x: number, y: number, gap = 0.024) => {
  for (const s of [-1, 1]) pen.disc(line, x + s * gap, y, 0.009);
  pen.arc(line, 0.009, x, y + 0.01, gap * 0.6, 0.2, Math.PI - 0.2);
};
const GOODS: readonly ((pen: Pen, ware: Ware) => void)[] = [
  (pen, { hues: { line, sand, red }, a, b }) => { // The sphinx, a pencil
    pen.box(red, -0.045, -0.36, 0.09, 0.05, 0.015);
    pen.poly(a, [[-0.045, -0.31], [0.045, -0.31], [0.045, -0.09], [-0.045, -0.09]]);
    pen.poly(sand, [[-0.045, -0.09], [0.045, -0.09], [0, 0]]);
    pen.facet(line, [-0.016, -0.032], [0.016, -0.032], [0, 0]);
    pen.blob(b, [[-0.1, -0.17], [-0.085, -0.32], [0, -0.37], [0.085, -0.32], [0.1, -0.17]]);
    pen.ball(sand, 0, -0.245, 0.055, 0.062);
    for (const s of [-1, 1]) pen.line(line, 0.01, [s * 0.066, -0.29], [s * 0.076, -0.19]);
    smile(pen, line, 0, -0.25);
  },
  (pen, { a, b }) => { // Amphora
    for (const s of [-1, 1]) pen.stroke(a, 0.022, (c) => c.ellipse(s * 0.06, -0.24, 0.05, 0.055, 0, 0, TAU));
    pen.blob(a, [[-0.035, -0.29], [0.035, -0.29], [0.045, -0.24], [0.1, -0.16], [0.035, -0.02], [-0.035, -0.02], [-0.1, -0.16], [-0.045, -0.24]]);
    pen.box(a, -0.055, -0.32, 0.11, 0.035, 0.01);
    pen.box(a, -0.05, -0.025, 0.1, 0.025, 0.008);
    pen.line(b, 0.024, [-0.085, -0.17], [0.085, -0.17]);
    for (const x of [-0.045, 0, 0.045]) pen.facet(b, [x - 0.02, -0.1], [x + 0.02, -0.1], [x, -0.14]);
  },
  (pen, { hues: { white, line, gold }, a }) => { // Pyramid in a snow globe
    pen.ball(lerpColor(white, a, 0.22), 0, -0.17, 0.125);
    pen.facet(gold, [-0.09, -0.1], [0.09, -0.1], [0, -0.24]);
    pen.facet(lerpColor(gold, line, 0.25), [0.03, -0.1], [0.09, -0.1], [0, -0.24]);
    for (const [x, y] of [[-0.07, -0.2], [0.07, -0.21], [0.02, -0.265], [-0.04, -0.26]]) pen.disc(white, x, y, 0.013);
    pen.poly(a, [[-0.09, -0.075], [0.09, -0.075], [0.11, 0], [-0.11, 0]]);
  },
  (pen, { hues: { white, line, red }, b }) => { // A bust with dark glasses
    pen.box(b, -0.07, -0.04, 0.14, 0.04, 0.006);
    pen.poly(white, [[-0.1, -0.04], [-0.085, -0.1], [-0.03, -0.12], [-0.03, -0.17], [0.03, -0.17], [0.03, -0.12], [0.085, -0.1], [0.1, -0.04]]);
    pen.ball(white, 0, -0.225, 0.07, 0.08);
    for (let i = 0; i < 6; i++) pen.ball(white, ...polar(0.07, Math.PI + 0.1 + i * 0.6, 0, -0.245), 0.027);
    for (const s of [-1, 1]) pen.box(line, s * 0.03 - 0.025, -0.25, 0.05, 0.032, 0.01, 0);
    pen.line(line, 0.01, [-0.05, -0.244], [0.05, -0.244]);
    pen.line(red, 0.012, [-0.02, -0.185], [0.02, -0.185]);
  },
  (pen, { hues: { line, white }, a, b }) => { // Dinosaur
    for (const x of [-0.055, 0.045]) pen.limb(a, [[x, -0.1], [x, -0.02]], [0.032, 0.026]);
    pen.limb(a, [[-0.17, -0.03], [-0.08, -0.12], [0.04, -0.13], [0.08, -0.27], [0.13, -0.29]], [0.012, 0.05, 0.06, 0.034, 0.032]);
    for (const [x, y] of [[-0.1, -0.16], [-0.04, -0.19], [0.02, -0.2]]) pen.facet(b, [x - 0.025, y + 0.015], [x + 0.025, y + 0.005], [x, y - 0.04]);
    pen.disc(white, 0.115, -0.3, 0.013);
    pen.disc(line, 0.118, -0.3, 0.008);
  },
  (pen, { hues: { gold, orange, white }, b }) => { // A temple column, as a candle
    pen.box(b, -0.085, -0.03, 0.17, 0.03, 0.006);
    pen.box(white, -0.055, -0.22, 0.11, 0.19, 0);
    for (const x of [-0.028, 0, 0.028]) pen.line(b, 0.01, [x, -0.21], [x, -0.04]);
    pen.box(white, -0.085, -0.25, 0.17, 0.035, 0.012);
    pen.blob(orange, [[0, -0.36], [0.03, -0.29], [0, -0.255], [-0.03, -0.29]]);
    pen.disc(gold, 0, -0.285, 0.013, 0.02);
  },
  (pen, { hues: { line, gold }, a }) => { // Helmet
    pen.blob(a, [[-0.13, -0.24], [-0.04, -0.34], [0.09, -0.3], [0.12, -0.2], [0.07, -0.24], [-0.04, -0.25], [-0.08, -0.16]]);
    pen.poly(gold, [[-0.085, 0], [-0.1, -0.18], [-0.05, -0.27], [0.05, -0.27], [0.1, -0.18], [0.085, 0], [0.028, 0], [0.024, -0.11], [-0.024, -0.11], [-0.028, 0]]);
    for (const s of [-1, 1]) pen.disc(line, s * 0.045, -0.155, 0.026, 0.016);
  },
  (pen, { hues: { line, gold }, a, b }) => { // Carved mask
    pen.blob(a, [[0, -0.34], [0.1, -0.29], [0.11, -0.15], [0.05, 0], [-0.05, 0], [-0.11, -0.15], [-0.1, -0.29]]);
    pen.line(b, 0.02, [0, -0.31], [0, -0.13]);
    for (const s of [-1, 1]) {
      pen.disc(gold, s * 0.05, -0.2, 0.033, 0.024);
      pen.line(line, 0.012, [s * 0.026, -0.2], [s * 0.074, -0.2]);
      pen.line(b, 0.016, [s * 0.03, -0.27], [s * 0.08, -0.255]);
    }
    pen.box(gold, -0.04, -0.09, 0.08, 0.035, 0.012);
  },
  (pen, { hues: { line, white }, a }) => { // A mummy, soft
    pen.box(white, -0.075, -0.33, 0.15, 0.33, 0.07);
    for (const [y, t] of [[-0.29, 0.02], [-0.16, -0.02], [-0.11, 0.024], [-0.06, -0.016]]) pen.line(lerpColor(white, line, 0.35), 0.011, [-0.07, y - t], [0.07, y + t]);
    pen.box(a, -0.074, -0.255, 0.148, 0.055, 0, 0);
    for (const s of [-1, 1]) pen.disc(white, s * 0.03, -0.228, 0.013);
  },
  (pen, { hues: { line }, a, b }) => { // Scarab
    for (const s of [-1, 1]) for (const y of [-0.05, -0.1, -0.15]) pen.line(line, 0.013, [s * 0.05, y], [s * 0.13, y - 0.02], [s * 0.14, y + 0.025]);
    pen.ball(a, 0, -0.11, 0.095, 0.11);
    pen.ball(b, 0, -0.215, 0.055, 0.04);
    pen.line(line, 0.012, [0, -0.18], [0, -0.01]);
    for (const s of [-1, 1]) pen.disc(b, s * 0.045, -0.1, 0.02);
  },
  (pen, { hues: { white, line }, a, b }) => { // Mug with a face from a vase
    pen.stroke(a, 0.024, (c) => c.ellipse(0.1, -0.12, 0.045, 0.05, 0, 0, TAU));
    pen.box(a, -0.1, -0.22, 0.2, 0.22, 0.02);
    pen.disc(white, 0, -0.11, 0.068);
    pen.line(b, 0.016, [-0.1, -0.2], [0.1, -0.2]);
    smile(pen, line, 0, -0.115);
  },
  (pen, { hues: { white, line, gold }, a, b }) => { // Somebody important, framed
    pen.box(gold, -0.12, -0.33, 0.24, 0.33, 0.01);
    pen.flat(b, -0.09, -0.3, 0.18, 0.27);
    pen.facet(a, [-0.075, -0.03], [0.075, -0.03], [0.035, -0.14], [-0.035, -0.14]);
    pen.disc(white, 0, -0.185, 0.045, 0.055);
    pen.disc(line, 0, -0.235, 0.045, 0.02);
    smile(pen, line, 0, -0.185, 0.017);
  },
  (pen, { hues: { gold, line }, a, b }) => { // A chariot wheel, now a clock
    pen.ball(a, 0, -0.16, 0.15);
    pen.disc(b, 0, -0.16, 0.112);
    for (let i = 0; i < 8; i++) pen.line(a, 0.016, [0, -0.16], polar(0.12, i * 0.785, 0, -0.16));
    pen.disc(gold, 0, -0.16, 0.032);
    pen.line(line, 0.016, [0, -0.24], [0, -0.16], [0.055, -0.13]);
  },
  (pen, { hues: { line, sand }, a, b }) => { // Mammoth
    pen.blob(a, [[-0.14, -0.02], [-0.15, -0.18], [-0.05, -0.26], [0.06, -0.31], [0.14, -0.2], [0.09, -0.12], [0.07, -0.02], [0.02, -0.02], [0, -0.06], [-0.07, -0.06], [-0.09, -0.02]]);
    pen.limb(a, [[0.12, -0.18], [0.16, -0.08], [0.2, -0.05]], [0.03, 0.02, 0.014]);
    pen.curve(sand, 0.02, [[0.1, -0.12], [0.14, -0.04], [0.21, -0.12]]);
    pen.disc(b, 0.045, -0.2, 0.034, 0.048);
    pen.disc(line, 0.105, -0.215, 0.01);
  },
  (pen, { a, b }) => { // Umbrella with old bands
    pen.line(b, 0.018, [0, -0.2], [0, -0.03]);
    pen.arc(b, 0.018, 0.022, -0.03, 0.022, 0, Math.PI);
    pen.poly(a, [[0, -0.36], [0.13, -0.2], [0.065, -0.175], [0, -0.2], [-0.065, -0.175], [-0.13, -0.2]]);
    pen.facet(b, [0, -0.36], [0.03, -0.19], [0, -0.2], [-0.03, -0.19]);
  },
  (pen, { hues: { line, gold }, a, b }) => { // Fan of feathers
    for (let i = 0; i < 5; i++) {
      const angle = -Math.PI / 2 + (i - 2) * 0.36;
      pen.at(...polar(0.17, angle, 0, -0.09), 1, (p) => {
        p.ball(i % 2 ? a : b, 0, 0, 0.034, 0.072);
        p.disc(gold, 0, -0.03, 0.018);
      }, angle + Math.PI / 2);
    }
    pen.poly(gold, [[-0.045, -0.1], [0.045, -0.1], [0.018, 0], [-0.018, 0]]);
    pen.disc(line, 0, -0.085, 0.016);
  },
];

/** Posters say what they mean with shapes */
function poster(pen: Pen, hues: Hues, design: number, [paper, a, b]: readonly [string, string, string]) {
  pen.box(paper, -0.22, -0.6, 0.44, 0.6, 0.01);
  if (design === 0) {
    pen.disc(b, 0.05, -0.4, 0.09);
    pen.facet(a, [-0.19, -0.1], [0.19, -0.1], [-0.02, -0.38]);
  } else if (design === 1) for (let i = 4; i > 0; i--) pen.disc(i % 2 ? a : b, 0, -0.32, i * 0.045);
  else if (design === 2) {
    pen.box(a, -0.09, -0.4, 0.18, 0.28, 0, 0);
    pen.box(b, -0.13, -0.46, 0.26, 0.07, 0.01, 0);
    for (const x of [-0.05, 0, 0.05]) pen.line(paper, 0.014, [x, -0.38], [x, -0.14]);
  } else pen.at(0, -0.16, 1.05, (p) => GOODS[4](p, { hues, a, b, c: b }));
  for (const w of [0.12, 0.07]) pen.line(hues.line, 0.014, [-w, w === 0.12 ? -0.07 : -0.035], [w, w === 0.12 ? -0.07 : -0.035]);
}
/** A dinosaur of good manners. Feet on y = 0, about 1.35 high, looks to the right */
function dinosaur(pen: Pen, { line, white, rose, red, gold }: Hues, color: string, mark: string) {
  const under = lerpColor(color, white, 0.4);
  pen.limb(color, [[-0.3, -0.34], [-0.55, -0.12], [-0.78, -0.05]], [0.17, 0.09, 0.02]);
  for (const x of [-0.2, 0.12]) {
    pen.limb(color, [[x, -0.3], [x, -0.05]], [0.12, 0.09]);
    for (const t of [-0.05, 0, 0.05]) pen.disc(white, x + t + 0.03, -0.015, 0.02, 0.016);
  }
  pen.limb(color, [[-0.22, -0.42], [0.06, -0.46], [0.2, -0.75], [0.2, -1.05], [0.3, -1.16]], [0.23, 0.24, 0.13, 0.1, 0.11]);
  pen.blob(color, [[0.15, -1.2], [0.28, -1.3], [0.47, -1.22], [0.54, -1.12], [0.44, -1.04], [0.24, -1.05]]);
  for (const [x, y] of [[-0.3, -0.62], [-0.12, -0.7], [0.03, -0.77], [0.07, -0.95], [0.09, -1.12]]) pen.poly(mark, [[x - 0.05, y + 0.05], [x + 0.06, y + 0.02], [x - 0.02, y - 0.07]]);
  for (const [x, y] of [[-0.24, -0.45], [-0.08, -0.52], [0.06, -0.4], [0.2, -0.86]]) pen.disc(under, x, y, 0.035);
  pen.ball(white, 0.31, -1.21, 0.042, 0.048);
  pen.disc(line, 0.325, -1.205, 0.022);
  pen.arc(line, 0.016, 0.42, -1.12, 0.06, 0.3, Math.PI - 0.5);
  pen.disc(rose, 0.33, -1.12, 0.03, 0.02);
  // Scarf and purse
  pen.limb(red, [[0.08, -0.86], [0.2, -0.83], [0.32, -0.88]], [0.04, 0.045, 0.04]);
  pen.limb(color, [[0.16, -0.58], [0.36, -0.6], [0.5, -0.7]], [0.055, 0.045, 0.04]);
  pen.box(gold, 0.44, -0.72, 0.15, 0.1, 0.03);
  pen.line(line, 0.012, [0.45, -0.69], [0.58, -0.69]);
}

// scheme-mode: semantic — bg tints the walls, foregrounds for shelves, souvenirs and buyers
export const museumGiftShopCrush: PatternGenerator = {
  name: 'museum-gift-shop-crush',
  displayName: 'Museum Gift Shop Crush',
  description:
    'Everybody has seen the shop and nobody the museum. The sphinx is a pencil now, one helmet fits two children, the guard buys his own portrait, and a dinosaur waits for the change.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shelfSize = getParam(options, paramDefs, 'shelfSize');
    const goodsKinds = Math.round(getParam(options, paramDefs, 'goodsKinds'));
    const buyers = getParam(options, paramDefs, 'buyers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const hues = huesOf(look);
    const { white, line, red, orange, gold, green, leaf, blue, sky, plum, brown, sand } = hues;
    const brights = brightsOf(hues);
    const by = (level: number) => lerpColor(ink, pale, level);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.35, 80);
    const first = rolls(forkRand(rand), 8);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const extraAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.72, 1.9];
    const [offX, offY] = [(first[0] - 0.5) * across, (first[1] - 0.5) * down];
    const wall = single ? by(night ? 0.14 : 0.34) : lerpColor(lerpColor(plum, red, 0.35), ink, night ? 0.45 : 0.22);
    const stripe = lerpColor(wall, white, 0.06);
    const wood = single ? by(0.6) : lerpColor(brown, orange, 0.35);
    const back = single ? by(0.95) : lerpColor(sand, white, 0.3);
    const floor = single ? by(night ? 0.3 : 0.5) : lerpColor(lerpColor(sand, orange, 0.25), ink, night ? 0.3 : 0.04);
    const tones = single ? [by(0.3), by(0.55), by(0.14), by(0.68)] : [red, blue, green, orange, plum, lerpColor(leaf, green, 0.3), lerpColor(blue, sky, 0.45)];
    const wareOf = (index: number): Ware => {
      const a = distinct(back, [ring(tones, index), ink], 70);
      return { hues, a, b: distinct(a, [ring(tones, index * 2 + 3), gold, white, ink], 90), c: gold };
    };
    const goodAt = (index: number) => GOODS[wrap(index + Math.floor(first[2] * 16), goodsKinds) % 16];

    for (const row of places(halfY, down, offY, 1.95, 0.4)) {
      const y = row * down + offY;
      const shift = offX + wrap(row, 2) * across * 0.5;
      pen.flat(wall, -halfX - 0.1, y - 1.72, halfX * 2 + 0.2, 1.74);
      for (const i of places(halfX, 0.32, shift)) pen.flat(stripe, shift + i * 0.32, y - 1.72, 0.16, 1.7);
      // The ledge between two floors
      pen.flat(single ? by(0.86) : white, -halfX - 0.1, y - 1.74, halfX * 2 + 0.2, 0.07);
      pen.flat(line, -halfX - 0.1, y - 1.67, halfX * 2 + 0.2, 0.012);
      pen.flat(floor, -halfX - 0.1, y - 0.1, halfX * 2 + 0.2, 0.27);
      pen.form(lerpColor(floor, ink, 0.14), (c) => {
        for (const i of places(halfX, 0.44, shift)) {
          c.moveTo(shift + i * 0.44, y - 0.1);
          c.lineTo(shift + i * 0.44 + 0.22, y - 0.1);
          c.lineTo(shift + i * 0.44 + 0.16, y + 0.17);
          c.lineTo(shift + i * 0.44 - 0.08, y + 0.17);
        }
      }, 0);
      const cols = places(halfX, across, shift, 1.6, 1.6);
      for (const col of cols) {
        const own = rolls(cellAt(row, col), 12);
        const x = shift + col * across;
        const place = col * 3 + row * 5;
        const kind = wrap(col + row + Math.floor(first[3] * 2), 2);
        // Shelves with small copies of large things
        pen.at(x - 0.62, y - 0.1, 1, (p) => {
          p.box(wood, -0.74, -1.5, 1.48, 1.5, [0.05, 0.05, 0, 0]);
          p.flat(back, -0.69, -1.45, 1.38, 1.45);
          const count = Math.max(2, Math.round(2.9 / shelfSize));
          for (let s = 0; s < count; s++) {
            const sy = -1.45 + (s + 1) * (1.45 / count);
            const wares = Math.round(4.2 / shelfSize);
            const gap = 1.36 / wares;
            for (let i = 0; i < wares; i++) p.at(-0.68 + (i + 0.5) * gap, sy - 0.02, Math.min(gap / 0.25, (1.45 / count - 0.06) / 0.35), (g) => {
              // Always two or three of the same
              const lot = Math.floor((i + s) / 2) + s * 3 + place;
              goodAt(lot * 5)(g, wareOf(lot + (i % 2)));
            });
            p.box(wood, -0.74, sy - 0.02, 1.48, 0.045, 0);
          }
        });
        // The counter side: posters, a lamp, the till
        const paper = single ? by(0.9) : lerpColor(white, sand, 0.4);
        for (const [k, px] of [0.42, 0.98].entries()) pen.at(x + px, y - 1.0, 0.96, (p) => {
          const tone = k ? ring(tones, place + 1) : paper;
          poster(p, hues, wrap(place + k * 2 + Math.floor(first[4] * 4), 4), [tone, distinct(tone, [ring(tones, place + 3 + k), white], 80), distinct(tone, [gold, red, ink], 70)]);
        }, k ? 0.03 : -0.02);
        const seller = { ...wearOf(look, wearAt(row, col, 9), wall, brights), hat: 'none' as const };
        pen.at(x + 1.02, y - 0.12, 0.92, (p) => drawPerson(p, seller, { ...STAND, hands: [[-0.26, -0.6], [0.14, -0.5]], face: -1, mood: own[2] < 0.5 ? 'smile' : 'puff' }, {
          chest: (c) => c.box(gold, -0.075, 0.1, 0.06, 0.035, 0.008, 0.006),
          held: [(h) => { for (const [a, b] of [[-0.02, 0], [0.03, -0.02], [0, -0.04]]) h.ball(gold, a, b, 0.024); }, null],
        }));
        const front = distinct(wall, [ring([green, blue, gold, orange], place), pale], 60);
        pen.at(x + 1.08, y, 1, (p) => {
          p.box(front, -0.34, -0.42, 0.68, 0.44, 0.02);
          for (let i = 0; i < 4; i++) p.box(lerpColor(front, ink, 0.18), -0.29 + i * 0.15, -0.32, 0.11, 0.28, [0.05, 0.05, 0, 0], 0);
          p.box(wood, -0.38, -0.46, 0.76, 0.06, 0.015);
          p.box(red, 0.1, -0.62, 0.22, 0.17, 0.02);
          p.poly(white, [[0.13, -0.62], [0.16, -0.72], [0.29, -0.72], [0.3, -0.62]]);
          for (const i of [0, 1, 2]) p.disc(gold, 0.15 + i * 0.05, -0.53, 0.016);
          p.at(-0.06, -0.46, 0.5, (g) => goodAt(place + 2)(g, wareOf(place)));
        });
        if (kind === 0) {
          // The dinosaur waits for the change
          const skin = distinct(wall, [single ? pale : leaf, green, gold, pale], 90);
          pen.at(x + 0.3, y + 0.1, 0.98, (p) => dinosaur(p, hues, skin, distinct(skin, [orange, red, ink], 80)));
        } else {
          // The guard and what he thinks of himself
          const wear: Wear = { ...wearOf(look, wearAt(row, col, 10), wall, brights), low: single ? by(0.1) : lerpColor(blue, ink, 0.55), hat: 'cap', style: 0, cloth: 0, legs: 'trousers', sleeve: 0.95, build: 1.15, child: false };
          const coat = distinct(wall, [single ? by(0.86) : lerpColor(blue, sky, 0.25), pale], 60);
          const guard = { ...wear, top: coat, hatColor: coat, low: distinct(coat, [wear.low, pale], 60) };
          pen.at(x + 0.34, y + 0.1, 1.04, (p) => {
            drawPerson(p, guard, { ...STAND, hands: [[-0.2, -0.56], [0.2, -0.56]], mood: 'laugh' }, { chest: (c) => c.limb(gold, [[-0.1, 0.02], [0.1, 0.3]], [0.022, 0.022], 0.008) });
            p.box(gold, -0.2, -0.6, 0.4, 0.44, 0.015);
            p.flat(sky, -0.155, -0.555, 0.31, 0.35);
            p.clip((c) => c.rect(-0.155, -0.555, 0.31, 0.35), () => p.at(0, 0.02, 0.62, (q) => drawPerson(q, guard, { ...STAND, mood: 'laugh' })));
            for (const s of [-1, 1]) p.ball(guard.skin, s * 0.2, -0.4, 0.032);
          });
        }
        // The crush
        [-1.28, -0.94, -0.6, -0.28, 1.42].forEach((dx, k) => {
          const mine = rolls(extraAt(row, col, k), 7);
          const deed = wrap(k + col * 2 + row, 5);
          // Two under one helmet need the room of three
          const besideHelmet = k < 4 && ((deed === 0 && k < 3) || (deed === 2 && k > 0));
          if (mine[0] > buyers || besideHelmet) return;
          const kx = x + dx + (mine[1] - 0.5) * 0.06;
          const ky = y + 0.07 + (k % 2) * 0.05;
          if (deed === 1 && k < 4) {
            // One helmet, two children
            const pair = [0, 1].map((n) => ({ ...wearOf(look, wearAt(row, col, 20 + n), back, brights), child: true, hat: 'none' as const, style: 0 }));
            pen.at(kx, ky, 0.72, (p) => {
              for (const [n, wear] of pair.entries()) p.at((n - 0.5) * 0.34, 0, 0.92, (q) => drawPerson(q, wear, n ? { ...STAND, hands: [[-0.16, -0.5], [0.2, -0.86]] } : { ...STAND, hands: [[-0.2, -0.86], [0.16, -0.5]] }));
              const metal = single ? by(0.8) : gold;
              p.blob(red, [[-0.42, -1.16], [-0.12, -1.5], [0.3, -1.42], [0.5, -1.1], [0.32, -1.22], [0, -1.28], [-0.24, -1.2]]);
              p.poly(metal, [[-0.4, -0.66], [-0.42, -0.95], [-0.28, -1.22], [0, -1.3], [0.28, -1.22], [0.42, -0.95], [0.4, -0.66], [0.07, -0.66], [0.045, -0.86], [-0.045, -0.86], [-0.07, -0.66]]);
              p.limb(lerpColor(metal, line, 0.3), [[-0.33, -1.06], [0, -1.12], [0.33, -1.06]], [0.022], 0);
              for (const s of [-1, 1]) {
                p.ball(line, s * 0.19, -0.92, 0.1, 0.06);
                for (const t of [-1, 1]) p.disc(white, s * 0.19 + t * 0.036, -0.915, 0.02);
              }
            });
            return;
          }
          const wear: Wear = { ...wearOf(look, wearAt(row, col, k), back, brights), child: mine[2] < 0.14, hat: pick(['none', 'bobble', 'scarf', 'straw', 'none', 'cap', 'band', 'none'] as const, mine[3]) };
          const bag = distinct(back, [ring(tones, k + place), ink], 80);
          const ware = wareOf(k + place + 4);
          const facing = mine[4] < 0.5;
          pen.at(kx, ky, wear.child ? 0.66 : 0.86 + mine[5] * 0.06, (p) => {
            const carry = (h: Pen) => {
              h.arc(line, 0.014, 0, 0.06, 0.045, Math.PI, TAU);
              h.box(bag, -0.1, 0.06, 0.2, 0.22, 0.012);
              h.at(0, 0.24, 0.45, (g) => GOODS[wrap(place + k, 3) + 6](g, { hues, a: white, b: distinct(bag, [gold, ink], 60), c: gold }), 0, false, 0.02);
            };
            const pencil = (h: Pen) => h.at(0.0, 0.1, 1.35, (g) => GOODS[0](g, { ...ware, a: distinct(wear.top, [gold, red], 60), b: blue }), 0.12);
            const good = (h: Pen) => h.at(0, 0.03, 0.92, (g) => goodAt(place * 2 + k * 3 + 1)(g, ware));
            const pose: Pose = deed === 0 ? { ...STAND, hands: [[-0.14, -0.5], [0.22, -0.72]], face: 1, mood: 'smile' } : deed === 2 ? { ...WALK, hands: [[0.2, -0.62], [-0.13, -0.42]], mood: 'laugh' } : deed === 3 ? { ...STAND, hands: [[-0.15, -0.55], [0.15, -0.55]], face: 0, mood: 'open' } : { ...STAND, hands: [[-0.17, -0.42], [0.2, -0.56]], face: 0, mood: mine[6] < 0.5 ? 'smile' : 'puff' };
            drawPerson(p, wear, pose, {
              back: mine[6] < 0.6 ? undefined : (c) => c.limb(distinct(wear.top, [ring(tones, k), gold], 80), [[-0.05, 0.03], [-0.17, 0.12], [-0.22, 0.28]], [0.03, 0.035, 0.03]),
              chest: mine[6] < 0.6 ? undefined : (c) => c.limb(distinct(wear.top, [ring(tones, k), gold], 80), [[-0.07, 0.0], [0, 0.03], [0.07, 0.0]], [0.035]),
              held: deed === 0 ? [carry, pencil] : deed === 2 ? [good, carry] : deed === 3 ? [null, null] : [carry, good],
            });
            // This one has bought so much that only the tower can be seen
            if (deed === 3) for (const [n, w] of [0.36, 0.3, 0.24].entries()) p.box(distinct(wear.skin, [ring(tones, k + n + place), white], 60), -w / 2 + (n - 1) * 0.02, -0.68 - n * 0.14, w, 0.14, 0.012);
          }, 0, !facing);
        });
      }
    }
    ctx.restore();
  },
};
