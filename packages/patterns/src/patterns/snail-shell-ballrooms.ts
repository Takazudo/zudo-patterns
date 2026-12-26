import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shellSize', label: 'Shell Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spiralTurns', label: 'Spiral Turns', min: 2, max: 3.5, step: 0.25, defaultValue: 2.5 },
  { type: 'slider', key: 'couples', label: 'Couples', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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
// ── Dancers ─────────

interface Pair {
  lady: Wear;
  gent: Wear;
  gown: string;
  trim: string;
  /** 0 a waltz, 1 a dip, 2 a turn under the arm */
  figure: number;
}
/** Two people, one unit tall, on y = 0 */
function waltz(pen: Pen, { lady, gent, gown, trim, figure }: Pair) {
  const gentle = figure === 1;
  const his: Pose = figure === 2
    ? { hip: [-0.2, -0.46], neck: [-0.2, -0.77], hands: [[-0.42, -0.6], [0.06, -1.06]], feet: [[-0.3, 0], [-0.12, 0]], mood: 'smile' }
    : { hip: [-0.14, -0.46], neck: [-0.12, -0.77], hands: [[0.12, -0.56], [0.16, -0.7]], feet: [[-0.28, 0], [-0.04, 0]], mood: 'smile' };
  const hers: Pose = figure === 2
    ? { hip: [0.16, -0.46], neck: [0.16, -0.77], hands: [[0.06, -1.04], [0.44, -0.8]], feet: [[0.12, 0], [0.24, 0]], face: 0, arms: [-1, 1], mood: 'laugh' }
    : gentle
      ? { hip: [0.16, -0.46], neck: [0.36, -0.68], hands: [[0.02, -0.74], [0.62, -0.72]], feet: [[0.08, 0], [0.3, -0.02]], face: -1, mood: 'laugh', arms: [1, -1] }
      : { hip: [0.15, -0.46], neck: [0.13, -0.76], hands: [[-0.1, -0.72], [0.04, -0.62]], feet: [[0.1, 0], [0.24, 0]], face: -1, mood: 'shut' };
  drawPerson(pen, gent, his);
  drawPerson(pen, { ...lady, legs: 'bare' }, hers);
  // The gown swings out
  const [hx, hy] = hers.hip;
  const skirt: Trace = (c) => {
    c.moveTo(hx - 0.07, hy - 0.08);
    c.quadraticCurveTo(hx - 0.1, hy + 0.2, hx - 0.2, -0.05);
    c.quadraticCurveTo(hx + 0.12, 0.05, hx + 0.36, -0.1);
    c.quadraticCurveTo(hx + 0.14, hy + 0.1, hx + 0.08, hy - 0.08);
    c.closePath();
  };
  pen.form(gown, skirt);
  if (pen.pixel > 34) pen.clip(skirt, () => {
    for (const y of [0.13, 0.25]) pen.stroke(trim, 0.035, (c) => {
      c.moveTo(hx - 0.3, -y + 0.05);
      c.quadraticCurveTo(hx + 0.1, -y + 0.14, hx + 0.4, -y - 0.02);
    });
  });
}

// ── The shell: a spiral lane that gets narrower by the same factor every turn ─────────

interface Shell {
  outer: string;
  wall: string;
  floors: readonly string[];
  parquet: string;
  glow: string;
}

// scheme-mode: semantic — bg tints the evening meadow, foregrounds for shells and gowns
export const snailShellBallrooms: PatternGenerator = {
  name: 'snail-shell-ballrooms',
  displayName: 'Snail Shell Ballrooms',
  description:
    'In every snail shell there is a ballroom. Couples waltz inward along the spiral, one lady has lost her shoe at the second turn, the cloakroom is by the door, and in the middle there is room for exactly one very small orchestra.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shellSize = getParam(options, paramDefs, 'shellSize');
    const spiralTurns = getParam(options, paramDefs, 'spiralTurns');
    const couples = getParam(options, paramDefs, 'couples');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const hues = huesOf(look);
    const { white, line, gold, red, sand, green, leaf, rose, blue, brown } = hues;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.425, 106);
    const [slideX, slideY, firstShell, firstGown] = rolls(forkRand(rand), 4);
    const shellAt = forkPlaces(rand);
    const pairAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.86, 1.5];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down * 0.8];
    const meadow = single ? lerpColor(bg, night ? pale : ink, 0.1) : lerpColor(bg, night ? green : leaf, night ? 0.24 : 0.42);
    const blade = lerpColor(meadow, single ? (night ? pale : ink) : green, 0.34);
    pen.flat(meadow, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const brights = brightsOf(hues);
    const shades = single ? [0.5, 0.3, 0.7].map((k) => lerpColor(ink, pale, k)) : [red, blue, hues.plum, green, hues.orange, gold];

    // Smaller lanes than this are not walked in
    const turns = unit < 90 ? Math.min(2.5, spiralTurns) : spiralTurns;

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 1.5 < halfY; row++) {
      const shift = offX + wrap(row, 2) * across * 0.5;
      const flip = wrap(row, 2) === 1;
      const base = row * down + offY + 0.72;
      // The path, with grass on both sides
      pen.stroke(blade, 0.02, (c) => {
        for (let i = Math.floor((-halfX - offX) / 0.13) - 1; i * 0.13 + offX < halfX + 0.2; i++) {
          const x = i * 0.13 + offX;
          const tall = 0.05 + wrap(i * 7 + row * 3, 5) * 0.018;
          c.moveTo(x, base + 0.035);
          c.quadraticCurveTo(x + 0.01, base - tall * 0.6, x + 0.04, base - tall);
        }
      });
      for (let col = Math.floor((-halfX - shift) / across) - 1; shift + col * across - 1.3 < halfX; col++) {
        const x = shift + col * across;
        if (x < -halfX - 1.3 || base < -halfY - 0.1) continue;
        const own = rolls(shellAt(row, col), 8);
        const place = col + row * 2;
        const color = shades[wrap(place + Math.floor(firstShell * shades.length), shades.length)];
        const next = shades[wrap(place + 1 + Math.floor(firstShell * shades.length), shades.length)];
        const shell: Shell = {
          outer: color,
          wall: distinct(color, [lerpColor(color, line, 0.45), white], 40),
          floors: [lerpColor(sand, white, 0.4), lerpColor(rose, white, 0.55), lerpColor(hues.sky, white, 0.25), lerpColor(gold, white, 0.5)].map((c, i) => (single ? lerpColor(ink, pale, 0.96 - i * 0.05) : c)),
          parquet: lerpColor(brown, gold, single ? 0.3 : 0.45),
          glow: gold,
        };
        const flesh = single ? lerpColor(ink, pale, 0.74) : pick([lerpColor(sand, hues.orange, 0.3), lerpColor(rose, sand, 0.4), lerpColor(hues.grey, sand, 0.55)], own[0]);
        const size = shellSize * (0.96 + own[1] * 0.08);
        pen.at(x, base, size, (snail) => {
          // The snail carries it all, and calmly
          snail.disc(withAlpha(line, 0.2), 0, 0.03, 0.8, 0.05);
          const mood = pick(['shut', 'smile', 'sleep'] as const, own[2]);
          for (const [tx, ty] of [[0.79, -0.6], [0.94, -0.56]] as const) {
            snail.limb(flesh, [[0.8, -0.3], [tx, ty]], [0.03, 0.02]);
            snail.ball(white, tx, ty, 0.046, 0.05);
            if (mood === 'smile') snail.disc(line, tx + 0.012, ty, 0.024);
            else snail.arc(line, 0.014, tx, ty + (mood === 'shut' ? 0.014 : -0.012), 0.03, mood === 'shut' ? Math.PI : 0, mood === 'shut' ? TAU : Math.PI);
          }
          snail.form(flesh, (c) => {
            c.moveTo(-0.84, 0.02);
            c.bezierCurveTo(-0.5, -0.14, -0.2, -0.16, 0.3, -0.16);
            c.bezierCurveTo(0.6, -0.14, 0.62, -0.42, 0.84, -0.42);
            c.bezierCurveTo(1.06, -0.4, 1.02, -0.16, 0.9, -0.08);
            c.bezierCurveTo(0.8, 0.0, 0.7, 0.03, 0.5, 0.03);
            c.lineTo(-0.84, 0.02);
          });
          for (let i = 0; i < 8; i++) snail.line(lerpColor(flesh, line, 0.25), 0.012, [-0.6 + i * 0.15, 0.015], [-0.57 + i * 0.15, -0.035]);
          snail.disc(lerpColor(flesh, hues.red, 0.35), 0.86, -0.2, 0.045, 0.03);
          snail.arc(line, 0.018, 0.92, -0.26, 0.055, 0.1 * Math.PI, 0.8 * Math.PI);

          // ── The shell ─────────
          snail.at(-0.12, -0.655, 1.2, (p) => {
            const R0 = 0.6;
            const core = 0.13;
            // At the end of its turns the lane has reached the stage
            const fall = Math.log(R0 / core) / turns;
            // The door is at the lower right, by the snail's neck
            const from = 0.62;
            const radius = (t: number) => R0 * Math.exp(-fall * t);
            const at = (t: number, share = 1): Dot => polar(radius(t) * share, from - t * TAU);
            const inner = Math.exp(-fall);
            const steps = Math.ceil(turns * 26);
            const lane = (t0: number, t1: number, a: number, b: number): Trace => (c) => {
              const n = Math.max(4, Math.ceil((t1 - t0) * 60));
              for (let i = 0; i <= n; i++) c.lineTo(...at(mix(t0, t1, i / n), a));
              for (let i = n; i >= 0; i--) c.lineTo(...at(mix(t0, t1, i / n), b));
              c.closePath();
            };
            // The rim is striped
            p.form(shell.outer, (c) => {
              for (let i = 0; i <= 70; i++) c.lineTo(...at((i / 70) * 1.04, 1.11));
              c.lineTo(...at(0, 1.11));
              c.closePath();
            }, 0.02, line);
            p.form(shell.outer, lane(0, turns, 1.1, inner * 0.98), 0);
            for (let i = 0; i < 15; i++) p.form(distinct(color, [next, white], 80), lane(i / 15, i / 15 + 0.034, 1.095, 1.0), 0);
            // Wallpaper changes from room to room
            const rooms = Math.ceil(turns * 6);
            for (let i = 0; i < rooms; i++) p.form(shell.floors[wrap(i + place, 4)], lane(i / 6, Math.min(turns, (i + 1) / 6), 0.985, inner * 1.09), 0);
            const dado = lerpColor(shell.floors[0], single ? ink : red, 0.22);
            for (let i = 0; i < rooms * 6; i++) {
              const t = (i + 0.5) / 36;
              if (t < turns) p.disc(dado, ...at(t, mix(inner, 1, 0.62)), 0.012 * Math.exp(-fall * t));
            }
            // The floor lies on the inner wall, so everybody's head points outward
            for (let i = 0; i < steps; i++) {
              const [t0, t1] = [(i / steps) * turns, ((i + 1) / steps) * turns];
              if (t1 + 1 <= turns + 0.98) p.form(i % 2 ? shell.parquet : lerpColor(shell.parquet, line, 0.24), lane(t0, t1, inner * 1.1, inner * 0.98), 0);
            }
            // Walls
            for (const [w, tone] of [[0.05, line], [0.03, shell.outer]] as const) for (let i = 0; i < turns * 6; i++) {
              const [t0, t1] = [i / 6, Math.min(turns, (i + 1) / 6)];
              p.stroke(tone, w * Math.max(0.35, Math.exp(-fall * t0 * 0.6)), (c) => {
                for (let k = 0; k <= 12; k++) c.lineTo(...at(mix(t0, t1, k / 12)));
              });
            }
            // Lamps hang from the outer wall
            for (let i = 0; i < Math.ceil(turns * 6); i++) {
              const t = (i + 0.5) / 6 + 0.02;
              const s = radius(t) / R0;
              if (t > turns - 0.4 || s * p.pixel < 40) continue;
              const [lx, ly] = at(t, 0.97);
              p.at(lx, ly, s, (q) => {
                q.line(line, 0.01, [0, 0], [0, 0.035]);
                q.disc(withAlpha(shell.glow, 0.35), 0, 0.075, 0.085);
                q.form(i % 2 ? red : gold, (c) => {
                  c.arc(0, 0.075, 0.042, Math.PI, TAU);
                  c.closePath();
                }, 0.01);
                q.disc(white, 0, 0.082, 0.017);
              }, from - t * TAU + Math.PI / 2);
            }
            // The cloakroom by the door
            const cloak = 0.055;
            const [cx, cy] = at(cloak, inner * 1.1);
            p.at(cx, cy, 1, (q) => {
              q.line(brown, 0.018, [-0.12, -0.2], [0.13, -0.2]);
              for (const [k, dx] of [-0.09, 0, 0.09].entries()) q.blob(brights[wrap(place + k * 2, 6)], [[dx, -0.21], [dx + 0.035, -0.15], [dx + 0.04, -0.05], [dx - 0.04, -0.05], [dx - 0.035, -0.15]]);
            }, from - cloak * TAU + Math.PI / 2);

            // ── Couples, smaller and smaller on their way inward ─────────
            let t = 0.24 + own[3] * 0.05;
            for (let k = 0; k < 24; k++) {
              const s = radius(t) * (1 - inner);
              const tall = s * 0.62;
              if (t > turns - 1.02 || tall * p.pixel < 6) break;
              const mine = rolls(pairAt(row, col, k), 4);
              const angle = from - t * TAU;
              const [px, py] = at(t, inner * 1.095);
              const step = (tall * 1.28) / (TAU * radius(t) * mix(inner, 1, 0.3));
              // One of them has stopped at the second turn
              const shoe = k === 4;
              if (mine[0] < couples || shoe) p.at(px, py, tall, (q) => {
                const behind = shell.floors[0];
                const lady = { ...wearOf(look, pairAt(row, col, k, 1), behind, brights) };
                const gent = { ...wearOf(look, pairAt(row, col, k, 2), behind, brights), legs: 'trousers' as const, sleeve: 0.95 };
                if (lady.style === 6 || lady.style === 0) lady.style = 2;
                lady.hat = 'none';
                const gown = distinct(behind, [brights[wrap(k * 2 + place + Math.floor(firstGown * 6), 6)], ink], 90);
                lady.top = gown;
                if (mine[1] < 0.35) Object.assign(gent, { hat: 'top', hatColor: distinct(gent.hair, [ink, red], 60) });
                if (shoe) {
                  drawPerson(q, { ...lady, legs: 'skirt', low: gown }, { hip: [0, -0.46], neck: [0.04, -0.77], hands: [[-0.2, -0.86], [0.26, -0.66]], feet: [[-0.2, -0.24], [0.02, 0]], mood: 'open' });
                  q.blob(red, [[0.36, -0.1], [0.42, -0.06], [0.54, -0.05], [0.56, 0], [0.34, 0]]);
                  q.line(red, 0.03, [0.37, -0.08], [0.36, 0]);
                } else waltz(q, { lady, gent, gown, trim: distinct(gown, [white, line], 90), figure: Math.floor(mine[2] * 3) });
              }, angle + Math.PI / 2, mine[3] < 0.5, 0.024);
              t += step * (shoe ? 1.1 : 1);
            }
            // The orchestra: one beetle, one cello
            p.at(0, 0, core * 1.02, (q) => {
              q.ball(gold, 0, 0, 1.02, 1.02, 0, 0.12);
              q.ball(lerpColor(gold, white, 0.6), 0, 0, 0.8, 0.8, 0, 0);
              q.flat(brown, -0.72, 0.4, 1.44, 0.18, 0.05);
              q.blob(red, [[-0.42, -0.1], [-0.12, -0.12], [-0.02, 0.4], [-0.52, 0.4]], 0.07);
              q.ball(line, -0.26, -0.32, 0.22, 0.2, 0, 0);
              for (const s of [-1, 1]) {
                q.line(line, 0.05, [-0.26 + s * 0.08, -0.46], [-0.26 + s * 0.2, -0.68]);
                q.disc(white, -0.26 + s * 0.08, -0.33, 0.045);
              }
              q.limb(hues.orange, [[0.26, 0.24], [0.26, 0.0]], [0.2, 0.13], 0.07);
              q.line(line, 0.06, [0.26, 0], [0.24, -0.5]);
              q.line(line, 0.05, [-0.1, 0.0], [0.56, 0.12]);
            }, 0, flip, 0.08);
          }, 0);
        }, 0, flip);
        // A dewdrop or a flower between two houses
        const fx = x + (own[5] - 0.5) * 1.2;
        const root = base + 0.14;
        if (own[4] < 0.75) {
          const petal = distinct(meadow, [brights[wrap(place * 3, 6)], white], 80);
          pen.limb(green, [[fx, root], [fx + 0.02, root - 0.13]], [0.012, 0.01], 0);
          for (let i = 0; i < 5; i++) pen.ball(petal, ...polar(0.045, i * 1.257, fx + 0.02, root - 0.17), 0.034, 0.034, 0, 0.008);
          pen.disc(gold, fx + 0.02, root - 0.17, 0.024);
        }
      }
    }
    ctx.restore();
  },
};
