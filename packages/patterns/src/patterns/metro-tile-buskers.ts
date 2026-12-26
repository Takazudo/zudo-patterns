import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wallDesigns', label: 'Wall Designs', min: 1, max: 7, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'buskers', label: 'Buskers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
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
/** Stands on y = 0, looks to the right, one unit long */
function smallBird(pen: Pen, body: string, wing: string, beak: string, line: string, white: string, pecks = false) {
  for (const x of [-0.04, 0.1]) pen.line(line, 0.05, [x, -0.2], [x, 0], [x + 0.1, 0]);
  pen.poly(wing, [[-0.26, -0.42], [-0.66, -0.36], [-0.62, -0.24], [-0.2, -0.24]]);
  const head: Dot = pecks ? [0.42, -0.24] : [0.26, -0.68];
  pen.limb(body, [[0.14, -0.4], head], [0.16, 0.13]);
  pen.blob(body, [[-0.34, -0.42], [0, -0.58], [0.3, -0.5], [0.3, -0.26], [0.04, -0.14], [-0.26, -0.24]]);
  pen.blob(wing, [[-0.3, -0.42], [0, -0.48], [0.14, -0.36], [-0.04, -0.24], [-0.3, -0.28]]);
  pen.poly(beak, pecks ? [[0.48, -0.16], [0.56, -0.04], [0.38, -0.14]] : [[0.37, -0.72], [0.54, -0.66], [0.37, -0.62]]);
  pen.disc(white, head[0] + 0.04, head[1] - 0.03, 0.045);
  pen.disc(line, head[0] + 0.05, head[1] - 0.03, 0.026);
}
// ── Walls ─────────

/** Which of three glazes a tile gets */
const GLAZES: readonly ((i: number, j: number) => 0 | 1 | 2)[] = [
  (i, j) => (wrap(i + j, 2) ? 1 : 0),
  (_, j) => (wrap(j, 4) === 1 ? 1 : wrap(j, 4) === 3 ? 2 : 0),
  (i, j) => (wrap(i + j, 5) === 0 ? 1 : wrap(i - j, 5) === 0 ? 2 : 0),
  (i, j) => ((wrap(i + j * (wrap(j, 8) < 4 ? 1 : -1), 4) < 2) ? 1 : 0),
  (i, j) => (Math.abs(wrap(i, 6) - 3) + Math.abs(wrap(j, 6) - 3) < 2 ? 2 : Math.abs(wrap(i, 6) - 3) + Math.abs(wrap(j, 6) - 3) === 3 ? 1 : 0),
  (i) => (wrap(i, 4) === 0 ? 1 : wrap(i, 4) === 2 ? 2 : 0),
  (i, j) => (wrap(i, 3) === 1 && wrap(j, 3) === 1 ? 2 : wrap(i, 3) === 1 || wrap(j, 3) === 1 ? 1 : 0),
];

function tiledWall(pen: Pen, kind: number, glaze: readonly [string, string, string], half: number, top: number, size: number) {
  const { ctx } = pen;
  // The brick bond belongs to the striped walls, the others are laid straight
  const brick = kind === 1;
  const wide = size * (brick ? 1.9 : 1.05);
  const tall = size;
  const [cols, rows] = [Math.ceil(half / wide) + 1, Math.ceil(top / tall) + 1];
  const joint = Math.max(size * 0.09, 0.7 / pen.pixel);
  const bevel = size * pen.pixel > 7;
  for (const k of [0, 1, 2] as const) {
    ctx.beginPath();
    const spots: Dot[] = [];
    for (let j = 0; j < rows; j++) for (let i = -cols; i <= cols; i++) if (GLAZES[kind](i, j) === k) spots.push([(i - 0.5 + (brick && j % 2 ? 0.5 : 0)) * wide, -(j + 1) * tall]);
    for (const [x, y] of spots) ctx.rect(x + joint / 2, y + joint / 2, wide - joint, tall - joint);
    ctx.fillStyle = glaze[k];
    ctx.fill();
    if (!bevel) continue;
    ctx.beginPath();
    for (const [x, y] of spots) ctx.rect(x + joint * 1.4, y + joint * 1.4, wide - joint * 2.8, size * 0.12);
    ctx.fillStyle = lerpColor(glaze[k], pen.look.pale, 0.45);
    ctx.fill();
    ctx.beginPath();
    for (const [x, y] of spots) ctx.rect(x + joint / 2, y + tall - joint / 2 - size * 0.12, wide - joint, size * 0.12);
    ctx.fillStyle = lerpColor(glaze[k], pen.look.ink, 0.2);
    ctx.fill();
  }
}

/** Pictures instead of the names of the stations */
function sign(pen: Pen, hues: Hues, kind: number, field: string) {
  const { white, line, red, gold, leaf, blue } = hues;
  const on = distinct(field, [white, gold, line], 110);
  const second = distinct(field, [gold, red, line, white], 90);
  if (kind === 0) {
    pen.box(on, -0.09, -0.02, 0.18, 0.05, 0.01, 0);
    pen.poly(on, [[-0.09, -0.02], [-0.1, -0.1], [-0.045, -0.05], [0, -0.12], [0.045, -0.05], [0.1, -0.1], [0.09, -0.02]], 0);
    for (const x of [-0.05, 0, 0.05]) pen.disc(second, x, 0.005, 0.012);
  } else if (kind === 1) {
    pen.disc(on, 0.02, -0.03, 0.1, 0.055);
    pen.poly(on, [[-0.06, -0.03], [-0.13, -0.08], [-0.13, 0.02]], 0);
    pen.disc(field, 0.07, -0.045, 0.013);
    pen.line(field, 0.014, [0.02, -0.07], [0.0, -0.03], [0.02, 0.005]);
  } else if (kind === 2) {
    pen.box(on, -0.025, -0.03, 0.05, 0.08, 0.01, 0);
    pen.form(second, (c) => {
      c.arc(0, -0.03, 0.1, Math.PI, TAU);
      c.closePath();
    }, 0);
    for (const [x, y] of [[-0.05, -0.06], [0.0, -0.09], [0.05, -0.055]]) pen.disc(field, x, y, 0.015);
  } else if (kind === 3) {
    pen.disc(on, -0.05, 0.02, 0.035, 0.026, -0.3);
    pen.disc(on, 0.06, 0.0, 0.035, 0.026, -0.3);
    pen.line(on, 0.02, [-0.022, 0.015], [-0.022, -0.1], [0.088, -0.12], [0.088, -0.005]);
  } else if (kind === 4) {
    pen.disc(on, 0, -0.03, 0.085, 0.09);
    pen.poly(distinct(field, [leaf, on], 60), [[-0.01, -0.11], [0.02, -0.15], [0.08, -0.14], [0.05, -0.105]], 0);
    pen.disc(field, -0.035, -0.06, 0.016, 0.026, 0.4);
  } else {
    pen.poly(on, [[-0.1, 0.0], [0.1, 0.0], [0.065, 0.05], [-0.065, 0.05]], 0);
    pen.poly(second, [[-0.01, -0.02], [-0.01, -0.13], [-0.085, -0.02]], 0);
    pen.poly(distinct(field, [white, blue, on], 70), [[0.015, -0.02], [0.015, -0.11], [0.08, -0.02]], 0);
  }
}

// ── Music ─────────

interface Act {
  pose: Pose;
  held?: (kit: Tools) => Extras;
  before?: (pen: Pen, kit: Tools) => void;
  behind?: (pen: Pen, kit: Tools) => void;
  legs?: Wear['legs'];
}
interface Tools {
  hues: Hues;
  color: string;
  wood: string;
}
const FEET = [[-0.06, 0], [0.07, 0]] as const;
const ACTS: readonly Act[] = [
  { // Cello, sitting on a suitcase
    pose: { hip: [-0.1, -0.32], neck: [-0.06, -0.63], hands: [[0.12, -0.62], [0.22, -0.3]], feet: [[0.0, 0], [0.3, 0]], legs: [-1, -1], mood: 'shut' },
    behind: (p, { color, hues }) => {
      p.box(color, -0.3, -0.28, 0.36, 0.28, 0.03);
      for (const x of [-0.22, -0.06]) p.flat(hues.line, x, -0.28, 0.03, 0.28);
    },
    before: (p, { wood, hues }) => {
      p.line(hues.line, 0.02, [0.18, -0.1], [0.2, 0]);
      p.blob(wood, [[0.12, -0.44], [0.04, -0.36], [0.08, -0.28], [0.03, -0.14], [0.16, -0.07], [0.3, -0.13], [0.24, -0.27], [0.27, -0.36], [0.19, -0.44]]);
      p.line(hues.line, 0.03, [0.15, -0.42], [0.09, -0.78]);
      p.line(hues.white, 0.014, [0.13, -0.6], [0.17, -0.14]);
      p.line(hues.line, 0.018, [-0.04, -0.27], [0.42, -0.31]);
    },
  },
  { // A drummer on the bin
    pose: { hip: [-0.14, -0.4], neck: [-0.08, -0.7], hands: [[0.12, -0.74], [0.16, -0.48]], feet: [[-0.2, 0], [-0.05, 0]], mood: 'laugh' },
    before: (p, { color, hues }) => {
      const { line, white, gold } = hues;
      p.poly(color, [[0.06, -0.4], [0.42, -0.4], [0.38, 0], [0.1, 0]]);
      for (const x of [0.15, 0.24, 0.33]) p.line(deep(p.look, color, 0.5), 0.018, [x, -0.34], [mix(x, 0.24, 0.12), -0.04]);
      p.ball(gold, 0.24, -0.41, 0.2, 0.035);
      p.line(line, 0.022, [0.12, -0.74], [0.3, -0.84]);
      p.line(line, 0.022, [0.16, -0.48], [0.32, -0.43]);
      for (const [x, y] of [[0.4, -0.52], [0.46, -0.44], [0.32, -0.55]]) p.line(white, 0.018, [x, y], [mix(x, 0.28, -0.3), mix(y, -0.4, -0.3)]);
    },
  },
  { // Accordion
    pose: { hip: [0, -0.42], neck: [-0.02, -0.73], hands: [[-0.22, -0.55], [0.26, -0.55]], feet: [[-0.1, 0], [0.12, 0]], face: 0, arms: [1, -1], mood: 'laugh' },
    before: (p, { color, hues }) => {
      const { white, line } = hues;
      for (let i = 0; i < 6; i++) p.box(i % 2 ? white : color, -0.15 + i * 0.05, -0.66 + (i === 0 || i === 5 ? 0 : 0.01), 0.05, 0.24, 0.006, 0.01);
      p.box(color, -0.23, -0.68, 0.09, 0.28, 0.02);
      p.box(color, 0.15, -0.68, 0.09, 0.28, 0.02);
      for (const y of [-0.62, -0.56, -0.5]) {
        p.disc(white, -0.185, y, 0.014);
        p.line(line, 0.012, [0.17, y], [0.22, y]);
      }
    },
  },
  { // Guitar, one foot in the air
    pose: { hip: [0, -0.42], neck: [-0.05, -0.72], hands: [[0.27, -0.62], [0.05, -0.45]], feet: [[-0.06, 0], [0.24, -0.08]], legs: [-1, 1], mood: 'open' },
    before: (p, { wood, hues }) => {
      p.at(0.06, -0.47, 1, (g) => {
        g.blob(wood, [[-0.14, -0.08], [-0.02, -0.06], [0.08, -0.07], [0.09, 0.07], [-0.02, 0.06], [-0.14, 0.09], [-0.19, 0]]);
        g.disc(hues.line, 0.0, 0, 0.032);
        g.line(hues.line, 0.034, [0.06, 0], [0.32, 0]);
        g.line(hues.white, 0.012, [-0.12, 0], [0.32, 0]);
      }, -0.6);
    },
  },
  { // Trumpet
    pose: { hip: [0.0, -0.42], neck: [-0.07, -0.71], hands: [[0.17, -0.82], [0.12, -0.8]], feet: [[-0.1, 0], [0.1, 0]], nod: -0.28, mood: 'puff' },
    before: (p, { hues }) => {
      p.line(hues.line, 0.044, [0.05, -0.86], [0.33, -0.95]);
      p.line(hues.gold, 0.026, [0.05, -0.86], [0.33, -0.95]);
      p.poly(hues.gold, [[0.3, -0.955], [0.42, -1.06], [0.46, -0.93], [0.31, -0.93]]);
      p.curve(hues.gold, 0.022, [[0.1, -0.85], [0.12, -0.78], [0.24, -0.82], [0.26, -0.9]]);
    },
  },
  { // Two commuters dance by accident
    pose: { hip: [-0.17, -0.42], neck: [-0.17, -0.73], hands: [[0.03, -0.88], [0.02, -0.55]], feet: [[-0.32, -0.02], [-0.1, 0]], legs: [-1, 1], mood: 'open' },
  },
  { // A singer with one arm up
    pose: { hip: [0, -0.42], neck: [0, -0.73], hands: [[-0.25, -0.94], [0.15, -0.78]], feet: FEET, face: 0, arms: [1, 1], mood: 'laugh' },
    held: ({ hues }) => ({ held: [null, (h) => {
      h.line(hues.line, 0.03, [0, 0.03], [-0.03, -0.06]);
      h.ball(hues.grey, -0.04, -0.09, 0.035);
    }] }),
    legs: 'skirt',
  },
  { // A passenger whose suitcase has started to swing
    pose: { hip: [0, -0.42], neck: [0.03, -0.72], hands: [[-0.23, -0.56], [0.2, -0.76]], feet: [[-0.19, -0.05], [0.12, 0]], legs: [-1, -1], mood: 'smile' },
    held: ({ color, hues }) => ({ held: [(h) => {
      h.at(0, 0, 1, (q) => {
        q.arc(hues.line, 0.02, 0, 0.04, 0.035, Math.PI, TAU);
        q.box(color, -0.12, 0.04, 0.24, 0.17, 0.02);
        q.flat(hues.gold, -0.02, 0.1, 0.04, 0.035);
      }, 0.7);
    }, null] }),
  },
];

function noteAt(pen: Pen, color: string, x: number, y: number, two: boolean) {
  pen.disc(color, x, y, 0.03, 0.022, -0.3);
  pen.line(color, 0.014, [x + 0.026, y - 0.005], [x + 0.026, y - 0.12], [x + (two ? 0.1 : 0.06), y - (two ? 0.13 : 0.09)]);
  if (!two) return;
  pen.disc(color, x + 0.074, y - 0.01, 0.03, 0.022, -0.3);
  pen.line(color, 0.014, [x + 0.1, y - 0.015], [x + 0.1, y - 0.13]);
}

// scheme-mode: semantic — bg tints the glazes, foregrounds for tiles, instruments and clothes
export const metroTileBuskers: PatternGenerator = {
  name: 'metro-tile-buskers',
  displayName: 'Metro Tile Buskers',
  description:
    'Down in the station the tiles have the best echo. A cellist plays for one mouse, a drummer uses the bin, two commuters dance by accident, and a pigeon collects the coins and keeps the books.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const wallDesigns = Math.round(getParam(options, paramDefs, 'wallDesigns'));
    const buskers = getParam(options, paramDefs, 'buskers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const hues = huesOf(look);
    const { white, line, red, gold, green, blue, sky, brown, sand, grey, orange, leaf, rose, dark } = hues;
    const brights = brightsOf(hues);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.42, 84);
    const [slideX, slideY, firstWall, firstAct, firstSign] = rolls(forkRand(rand), 5);
    const bayAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.42, 1.24];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    const arch = single ? lerpColor(ink, pale, night ? 0.2 : 0.14) : lerpColor(dark, blue, 0.25);
    const base = lerpColor(white, bg, night ? 0.1 : 0.25);
    const by = (k: number) => lerpColor(ink, pale, k);
    const schemes: readonly (readonly [string, string, string])[] = single
      ? [[by(0.95), by(0.62), by(0.36)], [by(0.86), by(0.5), by(1)], [by(0.7), by(0.92), by(0.42)]]
      : [[base, lerpColor(green, white, 0.2), gold], [lerpColor(sky, white, 0.3), lerpColor(blue, white, 0.2), white], [lerpColor(gold, white, 0.45), orange, red], [lerpColor(rose, white, 0.5), lerpColor(red, white, 0.15), white], [lerpColor(leaf, white, 0.55), green, gold], [lerpColor(sand, white, 0.3), lerpColor(brown, sand, 0.3), blue]];
    pen.flat(arch, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 1.2 < halfY; row++) {
      const floor = row * down + offY + 0.5;
      if (floor < -halfY - 0.2) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - shift) / across) - 1; shift + col * across - 1 < halfX; col++) {
        const x = shift + col * across;
        const place = col + row * 3;
        const design = wrap(place * 2 + col + Math.floor(firstWall * 7), wallDesigns) + (wallDesigns < 7 ? Math.floor(firstWall * (8 - wallDesigns)) : 0);
        const glaze = schemes[wrap(place + Math.floor(firstWall * schemes.length), schemes.length)];
        const trim = distinct(glaze[0], [brights[wrap(place * 2 + 1, 6)], ...brights, ink], 90);
        pen.at(x, floor, 1, (p) => {
          const half = across / 2 - 0.06;
          const vault: Trace = (c) => {
            c.moveTo(-half, 0);
            c.lineTo(-half, -0.72);
            c.bezierCurveTo(-half, -1.14, half, -1.14, half, -0.72);
            c.lineTo(half, 0);
            c.closePath();
          };
          p.form(lerpColor(glaze[0], ink, 0.4), vault, 0.09, trim);
          p.clip(vault, () => {
            tiledWall(p, design, glaze, half, 1.06, 0.088 * tileSize);
            // A plinth of dark tiles
            p.flat(trim, -half, -0.13, half * 2, 0.13);
            for (let i = 0; i < 9; i++) p.flat(lerpColor(trim, white, 0.55), -half + 0.05 + i * 0.146, -0.105, 0.08, 0.035);
          });
          // The sign
          const field = distinct(glaze[0], [brights[wrap(place + 3, 6)], ink], 80);
          p.box(white, -0.24, -0.99, 0.48, 0.27, 0.03, 0.02, line);
          p.box(field, -0.205, -0.96, 0.41, 0.21, 0.02, 0);
          p.at(0, -0.835, 0.92, (q) => sign(q, hues, wrap(place + Math.floor(firstSign * 6), 6), field));
          // Lamps at the pillars
          p.disc(withAlpha(gold, 0.35), across / 2, -0.86, 0.15);
          p.line(line, 0.03, [across / 2, -1.02], [across / 2, -0.9]);
          p.ball(lerpColor(gold, white, 0.7), across / 2, -0.86, 0.072, undefined, 0, 0.018, line);
        });
      }
      // The platform and its edge
      pen.flat(lerpColor(grey, white, 0.35), -halfX - 0.1, floor, halfX * 2 + 0.2, 0.1);
      pen.flat(gold, -halfX - 0.1, floor + 0.075, halfX * 2 + 0.2, 0.035);
      pen.flat(line, -halfX - 0.1, floor + 0.105, halfX * 2 + 0.2, 0.02);
      for (let col = Math.floor((-halfX - shift) / across) - 1; shift + col * across - 1 < halfX; col++) {
        const own = rolls(bayAt(row, col, 1), 10);
        const x = shift + col * across;
        for (const side of [0, 1] as const) {
          const place = col * 2 + side + row * 3 + Math.floor(firstAct * 8);
          const kind = wrap(place * 3 + row, 8);
          const px = x + (side ? 0.36 : -0.34) + (own[side] - 0.5) * 0.08;
          const color = brights[wrap(place + row, 6)];
          const kit: Tools = { hues, color: distinct(brown, [color, ...brights, white], 60), wood: single ? lerpColor(ink, pale, 0.6) : lerpColor(orange, brown, 0.4) };
          const flip = own[2 + side] < 0.35;
          pen.at(px, floor + 0.05, 1, (p) => {
            p.disc(withAlpha(line, 0.25), 0.05, 0.005, 0.26, 0.025);
            if (own[4 + side] > buskers) {
              // Nobody but a bin
              p.poly(kit.color, [[-0.13, -0.32], [0.13, -0.32], [0.1, 0], [-0.1, 0]]);
              p.ball(grey, 0, -0.33, 0.15, 0.03);
              return;
            }
            const act = ACTS[kind];
            const wear = wearOf(look, wearAt(row, col, side), sand, brights);
            if (own[6 + side] < 0.45) wear.hat = pick(['cap', 'straw', 'bobble', 'top', 'scarf'] as const, own[6 + side] / 0.45);
            if (act.legs) wear.legs = act.legs;
            p.at(0, 0, 0.74, (q) => {
              act.behind?.(q, kit);
              drawPerson(q, wear, act.pose, act.held?.(kit));
              act.before?.(q, kit);
              if (kind === 5) {
                const other = { ...wearOf(look, wearAt(row, col, side + 2), sand, brights), legs: 'skirt' as const };
                q.at(0.05, 0, 1, (m) => drawPerson(m, other, { hip: [-0.17, -0.42], neck: [-0.15, -0.72], hands: [[0.03, -0.88], [-0.03, -0.55]], feet: [[-0.27, 0], [-0.08, -0.05]], legs: [-1, 1], mood: 'shut' }), 0, true);
                q.box(kit.color, 0.36, -0.17, 0.2, 0.15, 0.02);
              }
            }, 0, flip, 0.022);
          }, 0);
          const note = distinct(sand, [red, blue, ink], 90);
          if (kind < 7 && kind !== 5) for (const k of [0, 1]) noteAt(pen, k ? note : line, x + (side ? 1 : -1) * (0.52 - k * 0.12) - 0.04, floor - 0.62 - k * 0.1, k === 1);
        }
        // Between the two: the hat with coins, and those who care for them
        pen.at(x + 0.01, floor + 0.07, 1, (p) => {
          const hat = distinct(grey, [red, dark, white], 70);
          p.ball(deep(look, hat, 0.6), 0, -0.07, 0.09, 0.022);
          p.poly(hat, [[-0.08, -0.07], [0.08, -0.07], [0.065, 0], [-0.065, 0]]);
          for (const dx of [-0.04, 0, 0.045]) p.ball(gold, dx, -0.075 - (dx === 0 ? 0.014 : 0), 0.02, 0.015, 0, 0.008);
          if (own[8] < 0.55) p.at(-0.17, 0.005, 0.19, (q) => {
            // The pigeon keeps the books
            smallBird(q, lerpColor(grey, blue, 0.4), lerpColor(grey, white, 0.4), orange, line, white);
            q.poly(white, [[0.55, -0.5], [0.95, -0.62], [1.0, -0.1], [0.6, 0.02]], 0.05, line);
            for (const y of [-0.38, -0.24]) q.line(red, 0.05, [0.64, y], [0.9, y - 0.07]);
          });
          else p.at(0.17, 0.0, 0.12, (q) => {
            // One mouse is the audience
            const fur = lerpColor(grey, white, 0.5);
            q.curve(rose, 0.1, [[0.5, -0.1], [0.9, 0.0], [1.0, -0.4]]);
            q.ball(fur, 0, -0.45, 0.55, 0.5, 0, 0.09, line);
            q.at(0, -1.05, 0.52, (h) => beastHead(h, 'mouse', { base: fur, light: white, pink: rose, line, white }, 0, 'shut'), 0, false, 0.16);
          });
        });
      }
    }
    ctx.restore();
  },
};
