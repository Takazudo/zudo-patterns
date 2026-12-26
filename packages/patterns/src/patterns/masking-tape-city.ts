import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tapeWidth', label: 'Tape Width', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tapeDesigns', label: 'Tape Designs', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'traffic', label: 'Traffic', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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
// ── Animal heads, radius one ─────────

type Beast = 'rabbit' | 'mouse' | 'fox' | 'dog' | 'bear' | 'cat' | 'frog' | 'mole' | 'pig' | 'hedgehog' | 'bird' | 'poodle';
interface Fur {
  base: string;
  /** Muzzle, cheeks, inner side */
  light: string;
  /** Inside of the ears, nose */
  pink: string;
  line: string;
  white: string;
}
/** Eyes, from small dots to closed arcs */
function beastEyes(pen: Pen, { base, line, white }: Fur, mood: Mood, x: number, y: number, gap: number, size = 0.15) {
  const feature = distinct(base, [line, white], 95);
  for (const s of [-1, 1]) {
    if (mood === 'shut' || mood === 'laugh') pen.arc(feature, 0.1, x + s * gap, y + 0.08, size * 1.25, Math.PI * 1.1, Math.PI * 1.9);
    else if (mood === 'sleep') pen.arc(feature, 0.1, x + s * gap, y - 0.06, size * 1.25, Math.PI * 0.1, Math.PI * 0.9);
    else {
      pen.ball(white, x + s * gap, y, size * 1.5, size * 1.65, 0, 0.06);
      pen.disc(line, x + s * gap + 0.04, y + 0.02, size, size * 1.15);
      if (pen.pixel > 9) pen.disc(white, x + s * gap - 0.01, y - 0.05, size * 0.34);
    }
  }
}
/** Looks to us (0) or a little to the right (1). Mirror the pen for the left. */
function beastHead(pen: Pen, kind: Beast, fur: Fur, face: number, mood: Mood = 'smile') {
  const { base, light: pale, pink, line } = fur;
  const s = face * 0.26;
  const mouth = (x: number, y: number, on: string) => {
    const lip = distinct(on, [line, fur.white], 95);
    if (mood === 'open' || mood === 'laugh') {
      pen.ball(line, x, y + 0.12, 0.17, mood === 'laugh' ? 0.2 : 0.16, 0, 0);
      pen.disc(pink, x, y + 0.2, 0.1, 0.07);
    } else pen.curve(lip, 0.08, [[x - 0.24, y + 0.03], [x - 0.12, y + 0.12], [x, y], [x + 0.12, y + 0.12], [x + 0.24, y + 0.03]]);
  };
  if (kind === 'rabbit') {
    for (const [x, tip, turn] of [[-0.42, -0.62, 0], [0.36, 0.5 - s, 1]]) {
      pen.limb(base, [[x, -0.6], [x + (tip - x) * 0.5, -1.5], [tip, -2.15]], [0.22, 0.32, 0.12]);
      pen.limb(pink, [[x, -0.8], [x + (tip - x) * 0.5, -1.5], [tip, -2]], [0.08, 0.15, 0.04 + turn * 0], 0);
    }
    pen.ball(base, 0, 0, 1, 0.94);
    for (const k of [-1, 1]) pen.disc(pale, s + k * 0.24, 0.4, 0.33, 0.28);
    mouth(s, 0.38, pale);
    if (mood !== 'open' && mood !== 'laugh') pen.box(fur.white, s - 0.12, 0.5, 0.24, 0.22, 0.05, 0.05);
    pen.disc(pink, s, 0.24, 0.14, 0.1);
    beastEyes(pen, fur, mood, s, -0.12, 0.44);
  } else if (kind === 'mouse') {
    for (const [x, y] of [[-0.82, -0.72], [0.78 - s * 0.6, -0.76]]) {
      pen.ball(base, x, y, 0.6);
      pen.disc(pink, x, y, 0.38);
    }
    pen.blob(base, [[-0.9, -0.2], [0, -0.9], [0.9, -0.2], [0.62 + s, 0.55], [s * 1.6, 0.9], [-0.62 + s * 0.5, 0.55]]);
    mouth(s * 1.4, 0.55, base);
    pen.ball(pink, s * 1.6, 0.42, 0.17, 0.14, 0, 0.06);
    beastEyes(pen, fur, mood, s, -0.1, 0.38, 0.13);
  } else if (kind === 'fox' || kind === 'cat') {
    for (const k of [-1, 1]) {
      pen.poly(base, [[k * 0.2, -0.7], [k * 0.86 - s * 0.3, -1.5], [k * 1, -0.16]]);
      pen.facet(kind === 'fox' ? line : pink, [k * 0.46, -0.84], [k * 0.82 - s * 0.3, -1.34], [k * 0.84, -0.6]);
    }
    const skull: Dot[] = kind === 'fox' ? [[0, -0.86], [0.7, -0.66], [1.06, 0], [0.6 + s, 0.55], [s * 1.7, 1.05], [-0.6 + s * 0.6, 0.55], [-1.06, 0], [-0.7, -0.66]] : [[0, -0.88], [0.62, -0.76], [1.04, 0], [0.7, 0.72], [0, 0.88], [-0.7, 0.72], [-1.04, 0], [-0.62, -0.76]];
    pen.blob(base, skull);
    pen.clip((c) => traceSmooth(c, skull), () => {
      if (kind === 'fox') for (const k of [-1, 1]) pen.blob(pale, [[k * 1.2, 0.05], [k * 0.5 + s, 0.16], [s * 1.6, 0.5], [s * 1.6, 1.3], [k * 1.2, 1]], 0);
      else for (const k of [-1, 1]) pen.disc(pale, s + k * 0.2, 0.36, 0.3, 0.25);
    });
    if (kind === 'fox') pen.ball(line, s * 1.7, 0.86, 0.17, 0.13, 0, 0);
    else {
      mouth(s, 0.34, pale);
      pen.disc(pink, s, 0.22, 0.14, 0.1);
    }
    beastEyes(pen, fur, mood, s, -0.06, 0.42, 0.14);
  } else if (kind === 'frog') {
    for (const k of [-1, 1]) pen.ball(base, s + k * 0.52, -0.72, 0.4);
    pen.blob(base, [[0, -0.72], [0.8, -0.5], [1.12, 0.16], [0.7, 0.72], [0, 0.84], [-0.7, 0.72], [-1.12, 0.16], [-0.8, -0.5]]);
    pen.clip((c) => c.ellipse(0, 0.1, 1.1, 0.78, 0, 0, TAU), () => pen.disc(pale, s * 0.6, 0.86, 0.9, 0.5));
    beastEyes(pen, fur, mood, s, -0.74, 0.52, 0.16);
    if (mood === 'open' || mood === 'laugh') pen.ball(line, s, 0.3, 0.36, 0.2, 0, 0);
    else pen.curve(line, 0.09, [[s - 0.66, 0.12], [s - 0.3, 0.32], [s + 0.3, 0.32], [s + 0.66, 0.12]]);
    for (const k of [-1, 1]) pen.disc(pink, s + k * 0.78, 0.28, 0.13, 0.1);
  } else if (kind === 'mole') {
    pen.blob(base, [[0, -0.95], [0.75, -0.7], [1, 0], [0.7 + s, 0.55], [s * 1.8, 0.8], [-0.7, 0.62], [-1, 0], [-0.75, -0.7]]);
    pen.disc(pale, s * 1.5, 0.42, 0.48, 0.34);
    mouth(s * 1.6, 0.6, pale);
    pen.ball(pink, s * 1.8, 0.3, 0.27, 0.22, 0, 0.07);
    for (const k of [-1, 1]) {
      pen.stroke(fur.white, 0.11, (c) => c.arc(s + k * 0.38, -0.2, 0.27, 0, TAU));
      pen.disc(distinct(base, [line, fur.white], 95), s + k * 0.38, -0.18, 0.08);
    }
  } else if (kind === 'pig') {
    for (const k of [-1, 1]) pen.poly(deep(pen.look, base, 0.12), [[k * 0.3, -0.74], [k * 1.06, -1.16], [k * 0.94, -0.3]]);
    pen.ball(base, 0, 0, 1, 0.94);
    pen.ball(pink, s * 1.2, 0.3, 0.42, 0.32, 0, 0.07);
    for (const k of [-1, 1]) pen.disc(line, s * 1.2 + k * 0.15, 0.3, 0.07, 0.11);
    pen.arc(line, 0.08, s * 1.2, 0.5, 0.26, 0.2 * Math.PI, 0.8 * Math.PI);
    beastEyes(pen, fur, mood, s, -0.2, 0.44, 0.13);
  } else if (kind === 'hedgehog') {
    const spikes: Dot[] = Array.from({ length: 26 }, (_, i) => polar(i % 2 ? 1.02 : 1.42, Math.PI * (0.8 + (i / 25) * 1.4), 0, -0.05));
    pen.poly(line, spikes);
    pen.blob(base, [[0, -0.6], [0.7, -0.4], [0.9, 0.15], [0.5 + s, 0.6], [s * 2, 0.72], [-0.5, 0.7], [-0.9, 0.15], [-0.7, -0.4]]);
    mouth(s * 1.3, 0.5, base);
    pen.ball(line, s * 2, 0.4, 0.17, 0.14, 0, 0);
    beastEyes(pen, fur, mood, s, 0, 0.36, 0.12);
  } else if (kind === 'bird') {
    pen.limb(base, [[-0.1, -0.7], [-0.2, -1.2], [-0.5, -1.4]], [0.2, 0.14, 0.05]);
    pen.ball(base, 0, 0, 1);
    pen.disc(pale, s * 1.2, 0.36, 0.6, 0.5);
    beastEyes(pen, fur, mood, s, -0.1, 0.42, 0.14);
    pen.poly(pink, [[s - 0.24, 0.12], [s + 0.24, 0.12], [s * 2.2, 0.56]]);
  } else {
    // Dogs and bears
    const curly = kind === 'poodle';
    if (kind === 'bear') for (const k of [-1, 1]) {
      pen.ball(base, k * 0.74, -0.74, 0.36);
      pen.disc(pale, k * 0.74, -0.72, 0.19);
    }
    pen.ball(base, 0, 0, 1, 0.94);
    if (kind === 'dog') for (const k of [-1, 1]) pen.blob(deep(pen.look, base, 0.42), [[k * 0.5, -0.86], [k * 1.06, -0.76], [k * 1.32, 0.2], [k * 1.04, 0.56], [k * 0.8, -0.1]]);
    if (curly) {
      for (const k of [-1, 1]) for (const [x, y, r] of [[1.02, -0.1, 0.34], [1.12, 0.32, 0.38]]) pen.ball(base, k * x, y, r);
      for (const [x, y, r] of [[-0.5, -0.92, 0.42], [0.5, -0.92, 0.42], [0, -1.16, 0.52]]) pen.ball(base, x, y, r);
    }
    pen.ball(pale, s * 1.1, 0.36, 0.48, 0.38, 0, 0.05);
    mouth(s * 1.1, 0.4, pale);
    pen.ball(line, s * 1.2, 0.18, 0.2, 0.15, 0, 0);
    beastEyes(pen, fur, mood, s, -0.2, 0.4, 0.13);
  }
}
// ── Small animals ─────────

interface Pelt extends Fur {
  mark: string;
  kind: 'plain' | 'spots' | 'stripes' | 'socks';
}
/** Four legs on y = 0, looks to the right, about one unit long */
function fourLegs(pen: Pen, head: Beast, pelt: Pelt, gait: 'stand' | 'run' | 'leap' | 'sit' | 'lie', mood: Mood = 'smile') {
  const { look } = pen;
  const { base, mark, kind } = pelt;
  const far = deep(look, base, 0.2);
  const bushy = head === 'fox';
  const tail = (points: readonly Dot[]) => {
    pen.limb(base, points, bushy ? [0.05, 0.12, 0.1, 0.02] : [0.045, 0.04, 0.035, 0.025]);
    if (bushy) pen.limb(pelt.white, points.slice(-2), [0.075, 0.02], 0);
  };
  const paw = kind === 'socks' || bushy ? mark : base;
  const leg = (color: string, points: readonly Dot[]) => {
    pen.limb(color, points, [0.075, 0.05, 0.042]);
    pen.limb(color === far ? deep(look, paw, 0.2) : paw, points.slice(-2).map((point, i) => (i ? point : between(point, points[points.length - 1], 0.45))), [0.045, 0.045]);
  };
  const face = (x: number, y: number, turn = 0) => pen.at(x, y, 0.21, (p) => beastHead(p, head, pelt, 1, mood), turn, false, pen.rim / 0.21);
  const body = (points: readonly Dot[]) => {
    pen.blob(base, points);
    pen.clip((c) => traceSmooth(c, points), () => {
      if (kind === 'spots') for (const [x, y, r] of [[-0.24, -0.5, 0.12], [0.08, -0.44, 0.09], [0.24, -0.56, 0.07]]) pen.disc(mark, x, y, r, r * 0.86);
      if (kind === 'stripes') for (let i = 0; i < 5; i++) pen.limb(mark, [[-0.3 + i * 0.14, -0.75], [-0.27 + i * 0.14, -0.42]], [0.03, 0.008], 0);
      if (kind === 'socks' || bushy) pen.disc(pelt.light, 0.36, -0.34, 0.16, 0.2);
    });
  };
  if (gait === 'sit') {
    tail([[-0.2, -0.08], [-0.42, -0.06], [-0.5, -0.24], [-0.42, -0.4]]);
    leg(far, [[0.12, -0.34], [0.16, -0.16], [0.16, -0.03]]);
    body([[0.02, -0.64], [0.2, -0.56], [0.2, -0.3], [0.08, -0.04], [-0.2, 0], [-0.3, -0.16], [-0.18, -0.4]]);
    leg(base, [[0.1, -0.36], [0.1, -0.16], [0.12, -0.03]]);
    pen.limb(base, [[-0.12, -0.12], [0.02, -0.03]], [0.1, 0.045]);
    face(0.12, -0.74);
    return;
  }
  if (gait === 'lie') {
    tail([[-0.36, -0.1], [-0.52, -0.04], [-0.62, -0.06], [-0.7, -0.1]]);
    body([[-0.36, -0.22], [0, -0.26], [0.32, -0.26], [0.4, -0.1], [0.3, 0], [-0.34, 0], [-0.44, -0.1]]);
    for (const x of [0.3, 0.42]) pen.limb(paw, [[x - 0.12, -0.05], [x + 0.08, -0.03]], [0.05, 0.045]);
    face(0.38, -0.27, 0.08);
    return;
  }
  const up = gait === 'leap' ? -0.1 : 0;
  tail(gait === 'stand' ? [[-0.38, -0.5], [-0.54, -0.56], [-0.6, -0.74], [-0.56, -0.86]] : [[-0.38, -0.52 + up], [-0.58, -0.6 + up], [-0.76, -0.56 + up], [-0.9, -0.62 + up]]);
  const [hind, fore]: readonly [readonly Dot[], readonly Dot[]] = gait === 'stand' ? [[[-0.28, -0.4], [-0.34, -0.2], [-0.28, -0.03]], [[0.26, -0.38], [0.28, -0.2], [0.27, -0.03]]] : gait === 'run' ? [[[-0.28, -0.42], [-0.42, -0.24], [-0.6, -0.12]], [[0.26, -0.4], [0.42, -0.26], [0.58, -0.12]]] : [[[-0.28, -0.5], [-0.46, -0.38], [-0.66, -0.3]], [[0.26, -0.5], [0.4, -0.44], [0.62, -0.42]]];
  const other = (points: readonly Dot[], dx: number): Dot[] => points.map(([x, y], i) => [x + dx * (i / 2), y]);
  leg(far, other(hind, gait === 'run' ? 0.32 : 0.12));
  leg(far, other(fore, gait === 'run' ? -0.3 : -0.12));
  body([[-0.38, -0.56 + up], [0, -0.58 + up], [0.34, -0.66 + up], [0.44, -0.5 + up], [0.3, -0.32 + up], [0, -0.32 + up], [-0.32, -0.3 + up], [-0.44, -0.42 + up]]);
  leg(base, hind);
  leg(base, fore);
  face(0.48, -0.76 + up);
}
interface Reel {
  color: string;
  mark: string;
  extra: string;
  /** 0 is plain, then ten designs */
  design: number;
}
/** A strip of tape from one place to the other, torn off at both ends */
function tape(pen: Pen, [x0, y0]: Dot, [x1, y1]: Dot, wide: number, reel: Reel, lift = true) {
  const long = Math.hypot(x1 - x0, y1 - y0);
  pen.at(x0, y0, 1, (p) => {
    const half = wide / 2;
    const px = p.pixel;
    const teeth = 5;
    const shape: Trace = (c) => {
      for (let i = 0; i <= teeth; i++) c.lineTo((i % 2 ? -0.016 : 0.01) - (i === 2 ? 0.01 : 0), -half + (wide * i) / teeth);
      for (let i = teeth; i >= 0; i--) c.lineTo(long + (i % 2 ? 0.016 : -0.01) + (i === 3 ? 0.012 : 0), -half + (wide * i) / teeth);
      c.closePath();
    };
    if (lift && px > 60) p.at(0.008, 0.014, 1, (q) => q.form(withAlpha(p.look.ink, 0.2), shape, 0));
    // The strip lets a little of the one below shine through
    const { mark, extra, design } = reel;
    const tiny = wide * px <= 7; // a design of a few pixels becomes a tint
    p.form(withAlpha(design > 0 && tiny ? lerpColor(reel.color, mark, 0.2 + design * 0.02) : reel.color, 0.93), shape, 0);
    if (design > 0 && !tiny) p.clip(shape, () => {
      const step = wide * 0.62;
      const count = Math.ceil(long / step) + 1;
      if (design === 1) for (let i = 0; i < count; i++) for (const s of [-1, 1]) p.disc(mark, (i + (s > 0 ? 0.5 : 0)) * step, s * wide * 0.22, wide * 0.11);
      else if (design === 2) for (let i = -1; i < count; i++) p.poly(mark, [[i * step, half], [i * step + step * 0.45, half], [(i + 1.45) * step, -half], [(i + 1) * step, -half]], 0);
      else if (design === 3) for (let i = 0; i < count; i++) for (const k of [0, 1]) p.flat(mark, (i + k * 0.5) * step, k ? 0 : -half, step * 0.5, half);
      else if (design === 4) p.stroke(mark, wide * 0.16, (c) => {
        for (let i = 0; i <= count * 2; i++) c.lineTo((i * step) / 2, (i % 2 ? -1 : 1) * wide * 0.2);
      });
      else if (design === 5) for (const s of [-1, 1]) p.flat(mark, -0.1, s * wide * 0.27 - wide * 0.08, long + 0.2, wide * 0.16);
      else if (design === 6) for (let i = 0; i < count; i++) {
        for (let k = 0; k < 5; k++) p.disc(mark, ...polar(wide * 0.15, k * 1.257, (i + 0.5) * step * 1.3, 0), wide * 0.1);
        p.disc(extra, (i + 0.5) * step * 1.3, 0, wide * 0.09);
      }
      else if (design === 7) for (let i = 0; i < count; i++) p.poly(i % 2 ? extra : mark, [[i * step, half], [(i + 1) * step, half], [(i + 0.5) * step, -half * 0.8]], 0);
      else if (design === 8) for (let i = 0; i < count; i++) p.flat(i % 2 ? mark : extra, i * step, -half, step * 0.42, wide);
      else if (design === 9) for (let i = 0; i < count; i++) {
        p.disc(mark, (i + 0.5) * step, 0, wide * 0.27);
        p.disc(reel.color, (i + 0.5) * step, 0, wide * 0.14);
      }
      else {
        p.flat(mark, -0.1, -wide * 0.06, long + 0.2, wide * 0.12);
        for (let i = 0; i < count; i++) p.flat(mark, (i + 0.4) * step, -half, wide * 0.12, wide);
      }
    });
    p.stroke(withAlpha(deep(p.look, reel.color, 0.5), 0.9), 0.009, shape);
  }, Math.atan2(y1 - y0, x1 - x0));
}

/** A toy car on y = 0 that drives to the right */
function car(pen: Pen, hues: Hues, kind: number, color: string, mood: number) {
  const { white, line, sky, grey, gold, red } = hues;
  if (kind === 0) {
    pen.blob(color, [[-0.2, -0.05], [-0.2, -0.14], [-0.11, -0.16], [-0.06, -0.25], [0.07, -0.25], [0.13, -0.15], [0.21, -0.13], [0.21, -0.05]]);
    pen.poly(sky, [[-0.07, -0.155], [-0.04, -0.225], [0.005, -0.225], [0.005, -0.155]], 0.008);
    pen.poly(sky, [[0.03, -0.155], [0.03, -0.225], [0.06, -0.225], [0.095, -0.155]], 0.008);
  } else if (kind === 1) {
    pen.box(color, -0.27, -0.29, 0.54, 0.25, 0.04);
    for (let i = 0; i < 4; i++) pen.box(sky, -0.235 + i * 0.125, -0.25, 0.095, 0.09, 0.012, 0.008);
    pen.flat(white, -0.27, -0.13, 0.54, 0.03);
    for (const i of [0, 2]) {
      pen.disc(hues.sand, -0.19 + i * 0.125, -0.19, 0.03);
      pen.disc(hues.brown, -0.19 + i * 0.125, -0.21, 0.03, 0.016);
    }
  } else if (kind === 2) {
    pen.box(color, 0.06, -0.24, 0.16, 0.2, [0.02, 0.05, 0.02, 0.02]);
    pen.box(sky, 0.11, -0.21, 0.08, 0.075, 0.01, 0.008);
    pen.poly(gold, [[-0.27, -0.25], [0.04, -0.25], [0.02, -0.07], [-0.23, -0.07]]);
    for (const [x, y, c] of [[-0.19, -0.27, red], [-0.1, -0.3, hues.leaf], [-0.02, -0.27, hues.blue]] as const) pen.box(c, x - 0.04, y - 0.05, 0.08, 0.08, 0.006, 0.01);
  } else {
    pen.limb(color, [[-0.2, -0.1], [0.2, -0.1]], [0.055, 0.04]);
    pen.box(white, -0.03, -0.16, 0.08, 0.035, 0.01, 0.01);
    pen.ball(gold, -0.03, -0.18, 0.045);
    pen.box(line, -0.02, -0.195, 0.045, 0.022, 0.008, 0);
    pen.poly(color, [[-0.26, -0.21], [-0.18, -0.21], [-0.2, -0.13], [-0.24, -0.13]]);
  }
  for (const x of kind === 3 ? [-0.15, 0.13] : [-0.13, 0.13]) {
    pen.ball(line, x, -0.045, 0.052, undefined, 0, 0);
    pen.disc(grey, x, -0.045, 0.024);
  }
  // The head lamp looks ahead, some are asleep
  if (mood < 0.7) {
    pen.ball(white, kind === 1 ? 0.24 : 0.185, -0.11, 0.028, undefined, 0, 0.008, line);
    pen.disc(line, kind === 1 ? 0.25 : 0.195, -0.11, 0.012);
  }
  if (mood < 0.25) for (const [k, dy] of [-0.06, 0, 0.06].entries()) pen.line(line, 0.014, [0.27 + (k === 1 ? 0.02 : 0), -0.2 + dy], [0.32 + (k === 1 ? 0.03 : 0), -0.21 + dy * 1.6]);
}

// scheme-mode: semantic — bg tints the floor boards, foregrounds for tapes and toys
export const maskingTapeCity: PatternGenerator = {
  name: 'masking-tape-city',
  displayName: 'Masking Tape City',
  description:
    'A whole city of tape on the floor of a bedroom. The toy cars are stuck in the traffic, the cat has peeled off a tower, the roads stick to a sock, and somebody has taped the mayor.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tapeWidth = getParam(options, paramDefs, 'tapeWidth');
    const tapeDesigns = getParam(options, paramDefs, 'tapeDesigns');
    const traffic = getParam(options, paramDefs, 'traffic');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const hues = huesOf(look);
    const { white, line, red, gold, green, leaf, blue, sky, brown, sand, grey, orange, rose, dark } = hues;
    const brights = brightsOf(hues);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.34, 76);
    const [slideX, slideY, firstLot, firstTape, firstCar] = rolls(forkRand(rand), 5);
    const lotAt = forkPlaces(rand);
    const carAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [0.94, 1.24];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    const wood = night ? lerpColor(bg, single ? pale : brown, 0.3) : lerpColor(lerpColor(sand, white, 0.15), bg, 0.3);
    const seam = lerpColor(wood, night ? ink : brown, night ? 0.4 : 0.28);
    pen.flat(wood, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const asphalt = distinct(wood, [single ? lerpColor(ink, pale, night ? 0.05 : 0.2) : lerpColor(dark, blue, 0.35), grey], 60);
    const colors = single ? [0.25, 0.6, 0.85, 0.42].map((k) => lerpColor(ink, pale, k)) : [red, gold, blue, green, orange, lerpColor(sky, white, 0.1), rose, leaf, white];
    const reelOf = (serial: number, own: number): Reel => {
      const color = colors[wrap(serial + Math.floor(firstTape * colors.length), colors.length)];
      const mark = distinct(color, [white, line, gold], 90);
      return { color, mark, extra: distinct(color, [lerpColor(mark, gold, 0.6), mark], 60), design: own < tapeDesigns ? 1 + wrap(serial * 3 + Math.floor(own * 40), 10) : 0 };
    };
    const w = 0.15 * tapeWidth;
    const spread = (row: number) => {
      const shift = offX + wrap(row, 2) * across * 0.5;
      return { shift, base: row * down + offY + 0.55, from: Math.floor((-halfX - shift) / across) - 1, to: Math.ceil((halfX - shift) / across) + 1 };
    };
    const first = Math.floor((-halfY - offY) / down) - 1;
    const rows = Array.from({ length: Math.ceil((halfY * 2) / down) + 4 }, (_, i) => first + i);

    for (const row of rows) {
      const { shift, base, from, to } = spread(row);
      // Boards
      for (let k = 0; k < 5; k++) {
        const y = base - down + (k * down) / 5;
        pen.line(seam, 0.012, [-halfX - 0.1, y], [halfX + 0.1, y]);
        for (let col = from; col <= to; col++) {
          const x = shift + (col + wrap(k * 2, 5) / 5) * across;
          pen.line(seam, 0.012, [x, y], [x, y + down / 5]);
          pen.curve(lerpColor(wood, seam, 0.5), 0.008, [[x + 0.2, y + 0.12], [x + 0.36, y + 0.09], [x + 0.55, y + 0.13]]);
        }
      }
    }
    for (const row of rows) {
      const { shift, base, from, to } = spread(row);
      // Streets: one long piece after the other, and side streets up to the next row
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const own = rolls(lotAt(row, col, 1), 3);
        if (own[0] < 0.5) {
          const reel = { color: asphalt, mark: gold, extra: gold, design: 0 };
          tape(pen, [x - across / 2, base + 0.12], [x - across / 2, base - down + 0.12], 0.15, reel);
          for (let i = 0; i < 6; i++) pen.flat(gold, x - across / 2 - 0.012, base - down + 0.28 + i * 0.17, 0.024, 0.08);
        }
      }
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const tilt = (rolls(lotAt(row, col, 2), 1)[0] - 0.5) * 0.02;
        tape(pen, [x - across / 2 - 0.05, base + 0.12 + tilt], [x + across / 2 + 0.05, base + 0.12 - tilt], 0.27, { color: asphalt, mark: gold, extra: gold, design: 0 });
        for (let i = 0; i < 4; i++) pen.flat(white, x - across / 2 + (i + 0.3) * (across / 4), base + 0.11, across / 9, 0.022);
      }
    }

    for (const row of rows) {
      const { shift, base, from, to } = spread(row);
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const own = rolls(lotAt(row, col), 8);
        const serial = col * 4 + row * 7;
        const lot = wrap(col * 5 + row * 3 + Math.floor(firstLot * 11), 11);
        const reel = (k: number) => reelOf(serial + k, rolls(lotAt(row, col, 3 + k), 1)[0]);
        pen.at(x, base, 1, (p) => {
          if (lot === 0 || lot === 6) {
            // A tower, floor upon floor, and the cat has started at the top
            const cat = lot === 0;
            const floors = 5;
            for (let i = 0; i < floors - (cat ? 1 : 0); i++) tape(p, [-0.27, -0.09 - i * w * 1.02], [0.12, -0.09 - i * w * 1.02 + (own[i] - 0.5) * 0.02], w, reel(i));
            const top = -0.09 - (floors - 1) * w * 1.02;
            if (cat) {
              // The loose strip hangs from the paw
              const loose = reel(4);
              p.limb(deep(look, loose.color, 0.3), [[-0.25, top], [-0.08, top - 0.02], [0.08, top - 0.12], [0.2, top - 0.1]], [w * 0.5, w * 0.5, w * 0.42, w * 0.3]);
              p.limb(loose.color, [[-0.25, top - 0.012], [-0.08, top - 0.032], [0.08, top - 0.132], [0.2, top - 0.112]], [w * 0.46, w * 0.46, w * 0.38, w * 0.26], 0);
              const fur = single ? lerpColor(ink, pale, 0.7) : lerpColor(orange, white, 0.15);
              p.at(0.3, 0.0, 0.52, (q) => {
                fourLegs(q, 'cat', { base: fur, light: white, pink: rose, line, white, mark: lerpColor(fur, line, 0.3), kind: 'stripes' }, 'sit', 'open');
                q.limb(fur, [[-0.08, -0.5], [-0.12, -0.9], [-0.16, -1.15]], [0.09, 0.08, 0.075]);
                for (const dx of [-0.04, 0.01]) q.line(line, 0.02, [-0.16 + dx, -1.2], [-0.16 + dx, -1.14]);
              }, 0, false);
            } else {
              tape(p, [-0.34, top - w * 0.55], [-0.07, top - w * 2.0], w * 0.7, reel(6));
              tape(p, [0.19, top - w * 0.55], [-0.09, top - w * 2.0], w * 0.7, reel(6));
              p.at(0.33, 0, 1, (q) => tree(q, reel(8), reel(9), leaf));
            }
            windows(p, floors - (cat ? 1 : 0), w, own[6]);
          } else if (lot === 1 || lot === 4 || lot === 8) {
            // A house, a roof, a chimney with smoke of tape
            const wide = lot === 4 ? 0.34 : 0.27;
            for (let i = 0; i < 3; i++) tape(p, [-wide, -0.08 - i * w], [wide - 0.04, -0.08 - i * w], w * 1.02, reel(i % 2));
            const eaves = -0.08 - 2.4 * w;
            tape(p, [0.12, eaves - 0.02], [0.12, eaves - 0.34], w * 0.55, reel(5));
            for (const [k, r] of [0.035, 0.05, 0.065].entries()) p.arc(white, 0.028, 0.15 + k * 0.05, eaves - 0.42 - k * 0.09, r, 0.6, 4.6);
            tape(p, [-wide - 0.09, eaves + 0.03], [0.02, eaves - 0.26], w * 0.72, reel(3));
            tape(p, [wide + 0.05, eaves + 0.03], [-0.04, eaves - 0.26], w * 0.72, reel(3));
            tape(p, [-0.03, 0], [-0.03, -0.2], w * 0.75, { ...reel(7), design: 0 });
            p.disc(gold, 0.005, -0.09, 0.013);
            for (const s of [-1, 1]) {
              const wx = s * wide * 0.62 - 0.015;
              p.box(sky, wx - 0.05, -0.27, 0.1, 0.1, 0.004, 0.018, white);
              p.line(white, 0.012, [wx, -0.27], [wx, -0.17]);
            }
          } else if (lot === 2) {
            // Water, and a bridge over it
            for (const [i, y] of [-0.4, -0.27, -0.14].entries()) tape(p, [-0.44, y], [0.42, y - 0.02], 0.15, { color: i % 2 ? sky : lerpColor(sky, blue, 0.4), mark: white, extra: white, design: i === 1 ? 4 : 0 });
            p.blob(gold, [[-0.3, -0.42], [-0.2, -0.36], [-0.05, -0.38], [-0.02, -0.46], [-0.12, -0.44], [-0.18, -0.52], [-0.26, -0.5]]);
            p.disc(line, -0.215, -0.475, 0.01);
            for (const bx of [0.02, 0.3]) tape(p, [bx, -0.03], [bx, -0.66], w * 0.62, reel(1));
            tape(p, [-0.05, -0.58], [0.38, -0.58], w * 0.62, reel(2));
            tape(p, [-0.05, -0.32], [0.38, -0.32], w * 0.9, reel(3));
            for (const [a, b] of [[0.02, 0.16], [0.16, 0.3]]) p.line(line, 0.014, [a, a < 0.1 ? -0.57 : -0.36], [b, a < 0.1 ? -0.36 : -0.57]);
          } else if (lot === 3) {
            // Rails, and a train that is late
            for (let i = 0; i < 8; i++) tape(p, [-0.42 + i * 0.115, -0.02], [-0.42 + i * 0.115, -0.2], 0.05, { color: brown, mark: white, extra: white, design: 0 }, false);
            for (const y of [-0.06, -0.16]) tape(p, [-0.46, y], [0.44, y], 0.034, { color: grey, mark: white, extra: white, design: 0 });
            const train = reel(2);
            p.at(-0.02, -0.1, 1, (q) => {
              q.box(train.color, 0.06, -0.2, 0.26, 0.17, 0.02);
              q.box(distinct(train.color, [red, blue, white], 80), -0.02, -0.33, 0.13, 0.3, 0.02);
              q.box(sky, 0.01, -0.29, 0.07, 0.09, 0.01, 0.01);
              q.box(line, 0.23, -0.3, 0.05, 0.11, 0.008, 0);
              for (const [k, r] of [0.05, 0.065, 0.045].entries()) q.disc(white, 0.24 - k * 0.08, -0.38 - k * 0.06, r);
              q.box(gold, -0.33, -0.2, 0.26, 0.17, 0.02);
              for (const [dx, c] of [[-0.27, leaf], [-0.2, red], [-0.13, blue]] as const) q.box(c, dx - 0.03, -0.26, 0.06, 0.07, 0.006, 0.01);
              for (const wx of [-0.27, -0.13, 0.03, 0.14, 0.26]) q.ball(line, wx, -0.025, 0.036, undefined, 0, 0);
            });
          } else if (lot === 5) {
            // Somebody has taped the mayor
            const mayor = { ...wearOf(look, lotAt(row, col, 9), wood, brights), hat: 'top' as const, hatColor: line, style: 6, legs: 'trousers' as const, top: distinct(wood, [dark, blue, white], 90), low: dark, build: 1.3, cloth: 0, sleeve: 0.95 };
            p.box(gold, -0.2, -0.03, 0.4, 0.06, 0.02);
            p.at(0, 0, 0.78, (q) => drawPerson(q, mayor, { hip: [0, -0.42], neck: [0, -0.73], hands: [[-0.3, -0.72], [0.3, -0.72]], feet: [[-0.08, 0], [0.08, 0]], face: 0, arms: [1, -1], mood: 'open' }, {
              chest: (c) => {
                c.curve(gold, 0.03, [[-0.09, 0.03], [-0.05, 0.15], [0, 0.18], [0.05, 0.15], [0.09, 0.03]]);
                c.ball(gold, 0, 0.19, 0.035);
              },
            }));
            tape(p, [-0.34, -0.2], [0.33, -0.26], w * 0.75, reel(1));
            tape(p, [-0.32, -0.38], [0.34, -0.42], w * 0.75, reel(2));
          } else if (lot === 7) {
            // A hand puts down the next strip, and the reel still hangs on it
            const strip = reel(1);
            tape(p, [-0.4, -0.2], [0.05, -0.34], w, strip);
            tape(p, [-0.42, -0.06], [0.3, -0.06], w, reel(4));
            const skin = pick(look.skins, own[3]);
            p.limb(distinct(wood, [brights[Math.floor(own[4] * 6)], ink], 80), [[0.44, -0.92], [0.3, -0.62]], [0.1, 0.09]);
            p.limb(skin, [[0.29, -0.6], [0.2, -0.46]], [0.06, 0.07]);
            for (const [fx, fy] of [[0.03, -0.38], [0.06, -0.32], [0.11, -0.28]]) p.limb(skin, [[0.17, -0.42], [fx, fy]], [0.032, 0.026]);
            p.limb(skin, [[0.22, -0.4], [0.2, -0.29]], [0.03, 0.025]);
            p.ball(strip.color, -0.3, -0.5, 0.13);
            p.ball(sand, -0.3, -0.5, 0.075);
            p.ball(wood, -0.3, -0.5, 0.055);
          } else if (lot === 9) {
            // The road has gone away with a sock
            const sock = reel(2);
            const shape: Trace = (c) => traceSmooth(c, [[-0.13, -0.8], [0.06, -0.8], [0.07, -0.5], [0.13, -0.36], [0.32, -0.3], [0.33, -0.18], [0.14, -0.15], [-0.08, -0.2], [-0.12, -0.42]]);
            p.form(sock.color, shape);
            p.clip(shape, () => {
              for (let i = 0; i < 6; i++) p.flat(sock.mark, -0.2, -0.74 + i * 0.09, 0.32, 0.04);
              p.disc(sock.mark, 0.34, -0.22, 0.1);
              p.disc(sock.mark, -0.1, -0.2, 0.09);
            });
            p.limb(asphalt, [[-0.42, -0.02], [-0.2, -0.05], [0.0, -0.12], [0.16, -0.13]], [0.07, 0.07, 0.065, 0.06]);
            p.curve(gold, 0.018, [[-0.4, -0.02], [-0.2, -0.05], [0.0, -0.12], [0.14, -0.13]]);
          } else {
            // The park with a dog, a bear and trees
            for (const [i, y] of [-0.06, -0.19].entries()) tape(p, [-0.42, y], [0.4, y - 0.015], 0.15, { color: i ? leaf : green, mark: white, extra: gold, design: i ? 6 : 0 });
            p.at(-0.3, -0.14, 1, (q) => tree(q, reel(1), reel(2), leaf));
            p.at(0.3, -0.12, 0.85, (q) => tree(q, reel(3), reel(4), green));
            const fur = lerpColor(brown, sand, 0.45);
            p.at(0.01, -0.06, 0.42, (q) => fourLegs(q, own[5] < 0.5 ? 'dog' : 'bear', { base: fur, light: sand, pink: rose, line, white, mark: brown, kind: 'plain' }, 'sit', 'laugh'));
          }
        }, (own[7] - 0.5) * 0.05);
      }
      // The jam
      for (let col = from; col <= to; col++) for (const k of [0, 1]) {
        const own = rolls(carAt(row, col, k), 4);
        if (own[0] > traffic) continue;
        const x = shift + (col + k * 0.5 - 0.25) * across + (own[1] - 0.5) * 0.04;
        const color = distinct(asphalt, [brights[wrap(col * 2 + k + row + Math.floor(firstCar * 6), 6)], white], 70);
        pen.at(x, base + (k ? 0.225 : 0.17), 0.82, (p) => car(p, hues, wrap(col * 2 + k + row * 3 + Math.floor(firstCar * 12), 4), color, own[2]), (own[3] - 0.5) * 0.08, wrap(row, 2) === 1);
      }
    }
    ctx.restore();

    function windows(p: Pen, floors: number, high: number, roll: number) {
      for (let i = 0; i < floors; i++) for (let k = 0; k < 3; k++) {
        const y = -0.09 - i * high * 1.02;
        if (i === 0 && k === 1) p.box(dark, -0.11, y - high * 0.3, 0.075, high * 0.72, 0.004, 0.012, white);
        else p.box(wrap(i * 3 + k + Math.floor(roll * 5), 4) ? sky : gold, -0.225 + k * 0.12, y - high * 0.26, 0.07, high * 0.5, 0.004, 0.014, white);
      }
    }
    function tree(p: Pen, a: Reel, b: Reel, crown: string) {
      tape(p, [0, 0.02], [0, -0.24], 0.06, { color: brown, mark: white, extra: white, design: 0 });
      for (const [i, half] of [0.13, 0.1, 0.06].entries()) tape(p, [-half, -0.2 - i * 0.1], [half, -0.2 - i * 0.1], 0.11, { ...(i % 2 ? a : b), color: i % 2 ? crown : lerpColor(crown, white, 0.2), mark: white });
    }
  },
};
