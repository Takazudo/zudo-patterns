import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'starSize', label: 'Star Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'sockDesigns', label: 'Sock Designs', min: 3, max: 10, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'helpers', label: 'Helpers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Small animals ─────────

/** Bold cloth: fills the area and is cut off by a clip around it */
function weave(pen: Pen, kind: number, [mark, extra]: readonly [string, string], [x0, y0, x1, y1]: readonly [number, number, number, number], step: number) {
  const { ctx } = pen;
  const size = Math.max(step, 7.5 / pen.pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / size) + 1, Math.ceil((y1 - y0) / size) + 1];
  const grid = (color: string, draw: (x: number, y: number, i: number, j: number) => void) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) draw(x0 + (i + (j % 2) * 0.5) * size, y0 + j * size, i, j);
    ctx.fill();
  };
  const dot = (x: number, y: number, r: number) => {
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  };
  if (kind === 0) for (let j = 0; j < rows; j++) pen.flat(j % 2 ? mark : extra, x0, y0 + j * size, x1 - x0, size * 0.5);
  else if (kind === 1) {
    grid(mark, (x, y) => dot(x, y, size * 0.27));
    grid(extra, (x, y) => dot(x, y, size * 0.11));
  } else if (kind === 2) {
    for (let i = 0; i < cols; i++) pen.flat(mark, x0 + i * size, y0, size * 0.42, y1 - y0);
    for (let i = 0; i < cols; i++) pen.flat(extra, x0 + (i + 0.62) * size, y0, size * 0.14, y1 - y0);
  } else if (kind === 3) for (const [k, color] of [mark, extra].entries()) pen.stroke(color, size * 0.24, (c) => {
    for (let j = k * 0.5; j < rows; j++) for (let i = 0; i <= cols * 2; i++) {
      const [x, y] = [x0 + (i * size) / 2, y0 + (j + (i % 2) * 0.4) * size];
      if (i) c.lineTo(x, y);
      else c.moveTo(x, y);
    }
  });
  else if (kind === 4) {
    const rhomb = (r: number) => (x: number, y: number) => {
      ctx.moveTo(x, y - r);
      ctx.lineTo(x + r, y);
      ctx.lineTo(x, y + r);
      ctx.lineTo(x - r, y);
    };
    grid(mark, rhomb(size * 0.48));
    grid(extra, rhomb(size * 0.2));
  } else if (kind === 5) {
    grid(mark, (x, y, _, j) => j % 2 === 0 && ctx.rect(x, y, size * 0.5, size * 0.5));
    grid(mark, (x, y, _, j) => j % 2 === 1 && ctx.rect(x, y - size * 0.5, size * 0.5, size * 0.5));
    grid(extra, (x, y, i, j) => (i + j) % 2 === 0 && dot(x + size * 0.25, y + size * 0.75, size * 0.1));
  } else {
    grid(mark, (x, y) => {
      for (let n = 0; n < 5; n++) dot(...polar(size * 0.2, n * 1.257, x, y), size * 0.13);
    });
    grid(extra, (x, y) => dot(x, y, size * 0.11));
  }
}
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
const CLIMB: Pose = { hip: [0, -0.46], neck: [0.02, -0.76], hands: [[0.14, -1.0], [0.16, -0.8]], feet: [[0.1, -0.12], [0.06, 0]], face: 1 };
/** A ladder from its foot up, `tall` long */
function ladder(pen: Pen, color: string, tall: number, wide = 0.15, step = 0.12) {
  const edge = deep(pen.look, color, 0.6);
  for (const pass of [0, 1]) {
    const [tone, more] = pass ? [color, 0] : [edge, 0.016];
    for (let y = step * 0.6; y < tall; y += step) pen.line(tone, 0.02 + more, [-wide / 2, -y], [wide / 2, -y]);
    for (const s of [-1, 1]) pen.line(tone, 0.026 + more, [(s * wide) / 2, 0], [(s * wide) / 2, -tall]);
  }
}

// ── Laundry ─────────

interface Sock {
  color: string;
  mark: string;
  extra: string;
  design: number;
}
/** Hangs from (0, 0), a little less than a third of a unit long, toes to the right */
function drawSock(pen: Pen, hues: Hues, { color, mark, extra, design }: Sock) {
  const outline: Trace = (c) => {
    c.moveTo(-0.075, -0.01);
    c.lineTo(0.075, -0.01);
    c.lineTo(0.07, 0.15);
    c.quadraticCurveTo(0.09, 0.19, 0.17, 0.2);
    c.bezierCurveTo(0.25, 0.22, 0.24, 0.32, 0.15, 0.32);
    c.lineTo(0, 0.32);
    c.bezierCurveTo(-0.11, 0.31, -0.07, 0.17, -0.075, -0.01);
    c.closePath();
  };
  pen.form(color, outline);
  pen.clip(outline, () => {
    const area = [-0.12, 0.05, 0.26, 0.34] as const;
    if (design < 7) weave(pen, design, [mark, extra], area, design === 0 ? 0.075 : 0.085);
    else if (design === 7) for (let i = 0; i < 4; i++) pen.flat(mark, -0.1, 0.08 + i * 0.07, 0.4, 0.022);
    else if (design === 8) {
      // A fish swims in it
      pen.disc(mark, 0, 0.13, 0.045, 0.03);
      pen.facet(mark, [-0.03, 0.13], [-0.07, 0.1], [-0.07, 0.16]);
      pen.disc(color, 0.02, 0.123, 0.009);
    } else pen.form(mark, (c) => {
      // A heart for the evening
      c.moveTo(0, 0.19);
      c.bezierCurveTo(-0.09, 0.12, -0.05, 0.06, 0, 0.1);
      c.bezierCurveTo(0.05, 0.06, 0.09, 0.12, 0, 0.19);
    }, 0);
    // Heel and toes
    pen.disc(extra, -0.045, 0.29, 0.075, 0.06);
    pen.disc(extra, 0.225, 0.27, 0.07, 0.09);
    pen.flat(extra, -0.1, -0.02, 0.2, 0.055);
  });
  pen.box(hues.sand, -0.014, -0.045, 0.028, 0.07, 0.006, 0.008);
}

// ── In the sky ─────────

/** A star with `points` points and a sleepy face; the first point looks up */
function star(pen: Pen, hues: Hues, points: number, color: string, size: number, mood: number) {
  const { white, line, rose } = hues;
  const shade = lerpColor(color, line, 0.24);
  const inner = points > 6 ? 0.66 : 0.52;
  const tip = (k: number, r: number) => polar(size * r, -Math.PI / 2 + (k * Math.PI) / points);
  pen.form(shade, (c) => {
    c.lineJoin = 'round';
    for (let k = 0; k < points * 2; k++) c.lineTo(...tip(k, k % 2 ? inner : 1));
    c.closePath();
  }, 0.045, lerpColor(shade, line, 0.55));
  // The light side of each point
  for (let k = 0; k < points; k++) pen.facet(color, [0, 0], tip(k * 2 - 1, inner), tip(k * 2, 1));
  pen.ball(lerpColor(color, white, 0.35), 0, 0, size * 0.44, size * 0.42, 0, 0.012, shade);
  const s = size;
  for (const x of [-1, 1]) {
    if (mood < 2) pen.arc(line, 0.02, x * s * 0.16, mood ? s * 0.01 : -s * 0.05, s * 0.075, mood ? Math.PI + 0.2 : 0.2, mood ? TAU - 0.2 : Math.PI - 0.2);
    else pen.disc(line, x * s * 0.16, -s * 0.03, s * 0.045, s * 0.06);
    pen.disc(lerpColor(color, rose, 0.7), x * s * 0.27, s * 0.09, s * 0.055, s * 0.04);
  }
  if (mood === 2) pen.disc(line, 0, s * 0.14, s * 0.045, s * 0.055);
  else pen.arc(line, 0.018, 0, s * 0.07, s * 0.09, 0.25, Math.PI - 0.25);
}
const cloud = (pen: Pen, color: string, shade: string, wide: number) => {
  for (const [x, y, r] of [[-0.62, 0.1, 0.3], [-0.2, -0.02, 0.42], [0.3, 0.04, 0.38], [0.68, 0.12, 0.26]]) pen.ball(color, x * wide, y * wide, r * wide, r * wide * 0.8, 0, 0.012, shade);
  pen.flat(color, -0.62 * wide, 0.02 * wide, 1.3 * wide, 0.3 * wide, 0.12 * wide);
  pen.line(shade, 0.012, [-0.55 * wide, 0.33 * wide], [0.6 * wide, 0.33 * wide]);
};
/** The moon irons, sleeves rolled up */
function moon(pen: Pen, hues: Hues, color: string, cloth: string, mark: string) {
  const { white, line, red, grey, brown, rose } = hues;
  const shade = lerpColor(color, line, 0.3);
  pen.ball(color, 0, -0.08, 0.38, 0.38, 0, 0.022, shade);
  for (const [x, y, r] of [[-0.24, -0.26, 0.05], [0.25, 0.06, 0.045], [0.12, -0.36, 0.035], [-0.29, 0.02, 0.03]]) pen.disc(lerpColor(color, line, 0.13), x, y, r);
  for (const s of [-1, 1]) {
    pen.arc(line, 0.022, s * 0.11 - 0.08, -0.17, 0.045, 0.15, Math.PI - 0.15);
    pen.disc(lerpColor(color, rose, 0.7), s * 0.2 - 0.08, -0.09, 0.045, 0.032);
  }
  pen.arc(line, 0.02, -0.08, -0.08, 0.06, 0.2, Math.PI - 0.2);
  // Board
  for (const s of [-1, 1]) pen.line(brown, 0.028, [-s * 0.16, 0.24], [s * 0.2, 0.62]);
  pen.box(cloth, -0.5, 0.18, 1, 0.08, [0.03, 0.04, 0.04, 0.03]);
  for (let i = 0; i < 9; i++) pen.disc(mark, -0.44 + i * 0.11, 0.222, 0.016);
  // Iron and steam
  pen.form(red, (c) => {
    c.moveTo(0.02, 0.17);
    c.lineTo(0.34, 0.17);
    c.quadraticCurveTo(0.28, 0.06, 0.14, 0.05);
    c.lineTo(0.04, 0.05);
    c.closePath();
  });
  pen.box(grey, 0.0, 0.15, 0.36, 0.03, 0.01, 0.008);
  pen.curve(line, 0.028, [[0.07, 0.05], [0.09, -0.02], [0.19, -0.02], [0.21, 0.06]]);
  pen.limb(color, [[0.34, 0.0], [0.47, 0.07], [0.36, 0.02], [0.16, -0.01]], [0.045, 0.042, 0.038, 0.042], 0.014, shade);
  pen.limb(color, [[-0.3, -0.06], [-0.4, 0.06], [-0.28, 0.16]], [0.045, 0.045, 0.045], 0.014, shade);
  for (const x of [0.42, 0.5]) pen.curve(white, 0.018, [[x, 0.1], [x + 0.03, 0.04], [x - 0.01, -0.02], [x + 0.03, -0.08]]);
}
/** An owl on y = 0, one unit high */
function owl(pen: Pen, base: string, belly: string, hues: Hues) {
  const { white, line, orange } = hues;
  pen.blob(base, [[0, -0.98], [0.34, -0.9], [0.42, -0.5], [0.3, -0.08], [0, 0], [-0.3, -0.08], [-0.42, -0.5], [-0.34, -0.9]], 0.05);
  for (const s of [-1, 1]) pen.poly(base, [[s * 0.12, -0.92], [s * 0.36, -1.1], [s * 0.38, -0.78]], 0.04);
  pen.disc(belly, 0, -0.3, 0.23, 0.26);
  for (const [x, y] of [[-0.08, -0.4], [0.08, -0.4], [0, -0.3], [-0.08, -0.2], [0.08, -0.2]]) pen.arc(base, 0.04, x, y, 0.055, 0, Math.PI);
  for (const s of [-1, 1]) {
    pen.ball(white, s * 0.17, -0.72, 0.17, 0.17, 0, 0.03, line);
    pen.form(lerpColor(base, line, 0.2), (c) => {
      c.arc(s * 0.17, -0.72, 0.17, Math.PI - 0.15, TAU + 0.15);
      c.closePath();
    }, 0);
    pen.arc(line, 0.05, s * 0.17, -0.74, 0.14, 0.2, Math.PI - 0.2);
    pen.limb(lerpColor(base, line, 0.25), [[s * 0.36, -0.58], [s * 0.4, -0.3], [s * 0.28, -0.12]], [0.05, 0.09, 0.03], 0.03);
    pen.line(orange, 0.05, [s * 0.1, 0], [s * 0.18, 0]);
  }
  pen.poly(orange, [[-0.06, -0.62], [0.06, -0.62], [0, -0.5]], 0.03);
}

// scheme-mode: semantic — the darkest tones for the sky, warm foregrounds for stars, all of them for socks
export const starrySockDrying: PatternGenerator = {
  name: 'starry-sock-drying',
  displayName: 'Starry Sock Drying',
  description:
    'The night dries its socks on the points of the stars, and one is missing as always. The moon irons, an owl counts the pairs and falls asleep, and a comet has pulled a line down and is wearing it.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const starSize = getParam(options, paramDefs, 'starSize');
    const sockDesigns = Math.round(getParam(options, paramDefs, 'sockDesigns'));
    const helpers = getParam(options, paramDefs, 'helpers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const hues = huesOf(look);
    const { white, red, orange, gold, leaf, blue, plum, rose, brown, sand } = hues;
    const by = (level: number) => lerpColor(ink, pale, level);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33, 76);
    const first = rolls(forkRand(rand), 8);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const extraAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.5, 1.24];
    const [offX, offY] = [(first[0] - 0.5) * across, (first[1] - 0.5) * down];
    const sky = single ? by(0.1) : lerpColor(ink, blue, 0.42);
    const band = single ? by(0.17) : lerpColor(sky, plum, 0.22);
    const rope = single ? by(0.9) : lerpColor(sand, white, 0.3);
    const starTones = single ? [by(1), by(0.84), by(0.92)] : [gold, lerpColor(gold, white, 0.5), orange, lerpColor(rose, gold, 0.35)];
    const sockTones = single ? [by(1), by(0.55), by(0.75), by(0.38)] : [red, white, leaf, lerpColor(sky, white, 0.72), rose, orange, lerpColor(plum, white, 0.3), gold, lerpColor(blue, white, 0.35)];
    const puff = single ? by(0.72) : lerpColor(lerpColor(blue, white, 0.6), rose, 0.12);

    // Broad waves of night, and small lights far away
    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (const row of places(halfY, down, offY, 0.8, 0.8)) {
      const y = row * down + offY + 0.42;
      pen.form(band, (c) => {
        const xs = places(halfX, across / 2, offX);
        c.moveTo(-halfX - 1, y + 0.52);
        for (const i of xs) {
          const x = i * across * 0.5 + offX;
          c.quadraticCurveTo(x + across * 0.125, y + (wrap(i, 2) ? -0.14 : 0.14), x + across * 0.25, y);
          c.quadraticCurveTo(x + across * 0.375, y + (wrap(i, 2) ? 0.14 : -0.14), x + across * 0.5, y);
        }
        c.lineTo(halfX + 1, y + 0.52);
        c.closePath();
      }, 0);
      for (const col of places(halfX, 0.4, offX)) {
        const [a, b, r] = rolls(extraAt(row, col), 3);
        pen.disc(lerpColor(sky, rope, 0.7), (col + a) * 0.4 + offX, y + (b - 0.5) * down, 0.008 + r * 0.012);
      }
    }
    const sockOf = (index: number, roll: number): Sock => {
      const color = ring(sockTones, index);
      return {
        color,
        mark: distinct(color, [ring(sockTones, index * 2 + 1 + roll * 5), ...sockTones, ink], 100),
        extra: distinct(color, [ring(sockTones, index + 3 + roll * 4), ink, white], 100),
        design: wrap(index * 3 + Math.floor(first[2] * 10), sockDesigns) + (sockDesigns < 10 ? Math.floor(first[2] * (11 - sockDesigns)) : 0),
      };
    };
    const kindOf = (row: number, col: number) => wrap(col * 3 + row * 4 + Math.floor(first[3] * 8), 8);
    const radius = 0.43 * starSize;
    for (const row of places(halfY, down, offY, 0.7, 1.1)) {
      const y = row * down + offY;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const cols = places(halfX, across, shift, 0.9, 1.6);
      // Lines from star to star, and what hangs on them
      for (const col of cols) {
        const own = rolls(cellAt(row, col), 8);
        const x0 = shift + col * across + radius * 0.78;
        const x1 = shift + (col + 1) * across - radius * 0.78;
        const comet = kindOf(row, col) === 5;
        const dip = comet ? 0.36 : 0.17;
        const at = (t: number): Dot => [mix(x0, x1, t), y - radius * 0.24 + dip * 4 * t * (1 - t) * (comet ? 0.4 + t * 1.1 : 1)];
        pen.stroke(rope, 0.016, (c) => {
          for (let i = 0; i <= 10; i++) c.lineTo(...at(i / 10));
        });
        // One of the socks is missing, as always
        const missing = Math.floor(own[0] * 9);
        for (let k = 0; k < 3; k++) {
          const [x, sy] = at([0.2, 0.52, 0.83][k]);
          if (k === missing) pen.box(sand, x - 0.014, sy - 0.04, 0.028, 0.07, 0.006, 0.008);
          else pen.at(x, sy, 1.04, (p) => drawSock(p, hues, sockOf(col * 2 + row * 3 + (k < 2 ? 0 : 1), own[1])), (own[2 + k] - 0.5) * 0.3, own[5] < 0.5);
        }
        if (comet) {
          // The comet has run into it
          const [x, cy] = at(0.7);
          pen.at(x + 0.02, cy + 0.16, 1, (p) => {
            for (const [k, tone] of [red, orange, gold].entries()) p.limb(tone, [[-0.02, 0.02 * (k - 1)], [-0.3, -0.1 + k * 0.05], [-0.62, -0.12 + k * 0.09]], [0.075 - k * 0.012, 0.045, 0.008], 0);
            star(p, hues, 5, gold, 0.18, 2);
          }, 0.4);
        }
      }
      for (const col of cols) {
        const own = rolls(cellAt(row, col, 1), 9);
        const x = shift + col * across;
        const kind = kindOf(row, col);
        const color = ring(starTones, col + row * 2 + first[4] * 4);
        const busy = own[0] < helpers;
        if (kind === 0) pen.at(x, y, starSize, (p) => moon(p, hues, single ? white : lerpColor(sand, gold, 0.25), ring(sockTones, col + 4), white));
        else {
          const points = 5 + wrap(col + row * 2 + Math.floor(first[5] * 4), 4);
          pen.at(x, y, 1, (p) => star(p, hues, points, color, radius, own[1] < 0.45 ? 0 : own[1] < 0.8 ? 1 : 2), (own[2] - 0.5) * 0.24);
          // A pair on the lower points
          for (const s of [-1, 1]) pen.at(x + s * radius * 0.5, y + radius * 0.6, 0.9, (p) => drawSock(p, hues, sockOf(col * 2 + row + 4, own[3])), 0, s < 0);
        }
        if (busy && (kind === 3 || kind === 6)) pen.at(x + radius * 0.3, y - radius * 0.56, 0.36, (p) => {
          owl(p, lerpColor(brown, orange, 0.25), sand, hues);
          p.poly(white, [[0.3, -0.42], [0.72, -0.5], [0.76, -0.04], [0.36, 0.02]], 0.04);
          for (const k of [0, 1, 2, 3]) p.line(red, 0.035, [0.42 + k * 0.075, -0.32 - k * 0.012], [0.43 + k * 0.075, -0.14 - k * 0.012]);
        });
        // Below: a cloud with somebody on it
        const ground = y + 0.93;
        pen.at(x, ground, 0.36, (p) => cloud(p, puff, lerpColor(puff, ink, 0.4), 1));
        if (!busy || kind === 0) {
          // The basket waits
          pen.at(x, ground - 0.06, 1, (p) => {
            for (const dx of [-0.07, 0.02, 0.08]) p.ball(ring(sockTones, col + dx * 50), dx, -0.17, 0.06, 0.05);
            p.poly(lerpColor(brown, gold, 0.4), [[-0.16, -0.16], [0.16, -0.16], [0.12, 0], [-0.12, 0]]);
            for (const dy of [-0.11, -0.055]) p.line(lerpColor(brown, ink, 0.3), 0.014, [-0.14, dy], [0.14, dy]);
          });
          continue;
        }
        const wear = { ...wearOf(look, wearAt(row, col), sky, single ? sockTones : [red, gold, leaf, orange, rose, white]), hat: pick(['bobble', 'none', 'scarf', 'cap', 'none'] as const, own[4]) };
        const sock = sockOf(col * 2 + row + 4 + Math.floor(own[5] * 3), own[6]);
        const hold = (p: Pen) => p.at(0, 0, 1.15, (q) => drawSock(q, hues, sock), 0.1);
        pen.at(x, ground - 0.06, 1, (p) => {
          const action = wrap(kind + row, 4);
          if (action < 2) {
            // Up the ladder with a sock
            p.at(0.08, 0.02, 1, (q) => ladder(q, lerpColor(gold, brown, 0.4), 0.68, 0.13), 0.2);
            p.at(-0.03, -0.14, 0.56, (q) => drawPerson(q, wear, { ...CLIMB, hands: [[0.2, -1.02], [0.2, -0.72]] }, { held: [hold, null] }));
          } else if (action === 2) {
            // Where is the other one?
            p.at(0, 0, 0.6, (q) => drawPerson(q, wear, { ...STAND, hands: [[-0.2, -0.78], [0.09, -0.86]], arms: [1, 1], mood: 'open' }, { held: [hold, null] }));
          } else {
            p.at(0, 0, 0.6, (q) => drawPerson(q, wear, { ...WALK, hands: [[0.24, -0.5], [0.2, -0.46]] }, { held: [null, (h) => {
              for (const dx of [-0.07, 0.03, 0.1]) h.ball(ring(sockTones, col + dx * 50), dx + 0.02, -0.07, 0.06, 0.05);
              h.poly(lerpColor(brown, gold, 0.4), [[-0.13, -0.05], [0.17, -0.05], [0.13, 0.1], [-0.09, 0.1]]);
            }] }));
          }
        }, 0, own[7] < 0.5);
      }
    }
    ctx.restore();
  },
};
