import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ribbonSize', label: 'Ribbon Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'curveTurns', label: 'Curve Turns', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'dancers', label: 'Dancers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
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
/** A cook's or seller's apron; goes on the chest, from the neck down */
function apron(pen: Pen, color: string, mark: string) {
  const cut: Trace = (c) => {
    c.moveTo(-0.055, 0.05);
    c.lineTo(0.055, 0.05);
    c.lineTo(0.1, 0.2);
    c.lineTo(0.105, 0.5);
    c.lineTo(-0.105, 0.5);
    c.lineTo(-0.1, 0.2);
    c.closePath();
  };
  pen.form(color, cut);
  pen.clip(cut, () => {
    for (let i = -2; i < 3; i++) pen.flat(mark, i * 0.045 - 0.011, 0, 0.022, 0.6);
  });
}

// ── Pasta, dressed for the evening: feet at y = 0, about 0.5 high ─────────

interface Dough {
  hues: Hues;
  color: string;
  mark: string;
  /** Bow tie, ribbon or shoes */
  trim: string;
  mood: number;
}
const face = (pen: Pen, { hues: { line, rose }, mood }: Dough, x: number, y: number, size = 1) => {
  for (const s of [-1, 1]) {
    if (mood === 0) pen.arc(line, 0.014, x + s * 0.034 * size, y + 0.005, 0.016 * size, Math.PI + 0.2, TAU - 0.2);
    else if (mood === 1) pen.arc(line, 0.014, x + s * 0.034 * size, y - 0.012, 0.016 * size, 0.2, Math.PI - 0.2);
    else pen.disc(line, x + s * 0.034 * size, y, 0.011 * size, 0.014 * size);
    pen.disc(rose, x + s * 0.062 * size, y + 0.026 * size, 0.014 * size, 0.01 * size);
  }
  pen.arc(line, 0.013, x, y + 0.014 * size, 0.024 * size, 0.2, Math.PI - 0.2);
};
const bowTie = (pen: Pen, color: string, x: number, y: number) => {
  for (const s of [-1, 1]) pen.poly(color, [[x, y], [x + s * 0.045, y - 0.026], [x + s * 0.045, y + 0.026]]);
};
/** Each body, 0.12 above the floor; legs and arms come from `dance` */
const PASTA: readonly ((pen: Pen, dough: Dough) => void)[] = [
  (pen, d) => { // Farfalle
    pen.poly(d.color, [[-0.2, -0.46], [-0.15, -0.44], [-0.1, -0.46], [-0.02, -0.34], [0.02, -0.34], [0.1, -0.46], [0.15, -0.44], [0.2, -0.46], [0.17, -0.3], [0.2, -0.12], [0.15, -0.14], [0.1, -0.12], [0.03, -0.24], [-0.03, -0.24], [-0.1, -0.12], [-0.15, -0.14], [-0.2, -0.12], [-0.17, -0.3]]);
    for (const s of [-1, 1]) for (const y of [-0.05, 0.05]) pen.line(d.mark, 0.012, [s * 0.05, -0.29 + y * 0.3], [s * 0.13, -0.29 + y * 1.4]);
    pen.box(d.color, -0.05, -0.37, 0.1, 0.16, 0.04, 0);
    face(pen, d, 0, -0.3);
  },
  (pen, d) => { // Rigatoni
    pen.box(d.color, -0.095, -0.44, 0.19, 0.32, 0.02);
    for (const x of [-0.06, -0.02, 0.02, 0.06]) pen.line(d.mark, 0.012, [x, -0.43], [x, -0.14]);
    pen.ball(lerpColor(d.color, d.hues.line, 0.3), 0, -0.44, 0.095, 0.03);
    pen.disc(d.color, 0, -0.3, 0.085, 0.055);
    face(pen, d, 0, -0.31);
    bowTie(pen, d.trim, 0, -0.21);
  },
  (pen, d) => { // Conchiglie
    pen.blob(d.color, [[0, -0.47], [0.13, -0.42], [0.17, -0.28], [0.1, -0.15], [0, -0.12], [-0.1, -0.15], [-0.17, -0.28], [-0.13, -0.42]]);
    for (const x of [-0.11, -0.055, 0, 0.055, 0.11]) pen.curve(d.mark, 0.012, [[x * 0.6, -0.45], [x * 1.25, -0.3], [x * 0.6, -0.15]]);
    pen.disc(d.color, 0, -0.32, 0.085, 0.06);
    face(pen, d, 0, -0.33);
  },
  (pen, d) => { // Fusilli
    pen.box(d.mark, -0.055, -0.46, 0.11, 0.33, 0.05);
    for (let i = 0; i < 5; i++) pen.limb(d.color, [[-0.075, -0.19 - i * 0.062 + 0.03], [0.075, -0.19 - i * 0.062 - 0.03]], [0.026, 0.026]);
    pen.disc(d.color, 0, -0.37, 0.07, 0.05);
    face(pen, d, 0, -0.375);
  },
  (pen, d) => { // Ravioli
    const frill: Dot[] = [];
    for (let k = 0; k < 24; k++) {
      const side = Math.floor(k / 6);
      const t = ((k % 6) / 6) * 2 - 1;
      const r = k % 2 ? 0.185 : 0.155;
      frill.push(side === 0 ? [t * 0.165, -0.3 - r] : side === 1 ? [r, -0.3 + t * 0.165] : side === 2 ? [-t * 0.165, -0.3 + r] : [-r, -0.3 - t * 0.165]);
    }
    pen.poly(d.color, frill);
    pen.box(lerpColor(d.color, d.hues.white, 0.35), -0.105, -0.405, 0.21, 0.21, 0.06, 0.008);
    face(pen, d, 0, -0.31, 1.15);
  },
  (pen, d) => { // Macaroni
    pen.limb(d.color, [[-0.11, -0.17], [-0.12, -0.32], [0, -0.42], [0.12, -0.32], [0.11, -0.17]], [0.056, 0.058, 0.062, 0.058, 0.056]);
    for (const s of [-1, 1]) pen.ball(lerpColor(d.color, d.hues.line, 0.35), s * 0.11, -0.12, 0.052, 0.022);
    face(pen, d, 0, -0.41);
    pen.box(d.trim, -0.07, -0.55, 0.14, 0.075, 0.01);
    pen.line(d.trim, 0.024, [-0.1, -0.475], [0.1, -0.475]);
  },
  (pen, d) => { // Tortellini
    pen.blob(d.color, [[0, -0.5], [0.09, -0.38], [0.19, -0.25], [0.12, -0.13], [0, -0.16], [-0.12, -0.13], [-0.19, -0.25], [-0.09, -0.38]]);
    pen.disc(lerpColor(d.color, d.hues.line, 0.4), 0, -0.16, 0.04, 0.022);
    pen.curve(d.mark, 0.014, [[-0.14, -0.2], [-0.05, -0.24], [0, -0.2], [0.05, -0.24], [0.14, -0.2]]);
    face(pen, d, 0, -0.33);
  },
  (pen, d) => { // Rotelle
    pen.ball(d.color, 0, -0.29, 0.17);
    for (let i = 0; i < 6; i++) pen.disc(lerpColor(d.color, d.hues.line, 0.45), ...polar(0.11, i * 1.047 + 0.5, 0, -0.29), 0.034);
    pen.ball(d.color, 0, -0.29, 0.082, 0.07, 0, 0.008);
    face(pen, d, 0, -0.3);
  },
  (pen, d) => { // Penne
    pen.poly(d.color, [[-0.075, -0.15], [0.075, -0.1], [0.075, -0.5], [-0.075, -0.41]]);
    for (const x of [-0.04, 0, 0.04]) pen.line(d.mark, 0.011, [x, -0.42 - x * 0.6], [x, -0.14]);
    pen.disc(d.color, 0, -0.33, 0.07, 0.055);
    face(pen, d, 0, -0.34);
    bowTie(pen, d.trim, 0, -0.24);
  },
  (pen, d) => { // A nest of tagliatelle, in full skirts
    pen.ball(d.color, 0, -0.22, 0.2, 0.11);
    for (const [r, a] of [[0.16, 0.2], [0.11, 2], [0.17, 3.4]]) pen.stroke(d.mark, 0.014, (c) => c.ellipse(0, -0.22, r, r * 0.52, 0, a, a + 2.6));
    pen.ball(d.color, 0, -0.38, 0.09, 0.085);
    for (const s of [-1, 1]) pen.curve(d.color, 0.028, [[s * 0.03, -0.45], [s * 0.09, -0.49], [s * 0.12, -0.43]]);
    face(pen, d, 0, -0.38);
  },
  (pen, d) => { // Orecchiette
    pen.ball(d.color, 0, -0.29, 0.16, 0.15);
    pen.ball(lerpColor(d.color, d.hues.line, 0.16), 0, -0.3, 0.11, 0.095, 0, 0.007);
    face(pen, d, 0, -0.31, 1.1);
    pen.limb(d.trim, [[-0.1, -0.42], [0, -0.455], [0.1, -0.42]], [0.022]);
    for (let i = 0; i < 5; i++) pen.disc(d.hues.red, ...polar(0.026, i * 1.257, 0.09, -0.44), 0.02);
  },
];
/** Arms and legs, with the pasta in between; `step` is the figure of the waltz */
function dance(pen: Pen, kind: number, d: Dough, step: number) {
  const { line } = d.hues;
  const thin = 0.022;
  const legs: readonly (readonly Dot[])[] = step === 0 ? [[[-0.04, -0.14], [-0.05, 0]], [[0.04, -0.14], [0.06, 0]]] : step === 1 ? [[[-0.04, -0.14], [-0.12, -0.07], [-0.17, -0.09]], [[0.04, -0.14], [0.04, 0]]] : [[[-0.04, -0.14], [-0.1, -0.02]], [[0.04, -0.14], [0.13, -0.05], [0.12, 0.02]]];
  for (const leg of legs) {
    pen.line(line, thin, ...leg);
    const [x, y] = leg[leg.length - 1];
    pen.ball(d.trim, x + 0.018, y, 0.032, 0.019);
  }
  const reach = kind === 1 || kind === 3 || kind === 8 ? 0.07 : 0.14;
  const arms: readonly (readonly Dot[])[] = step === 0 ? [[[-reach, -0.28], [-reach - 0.07, -0.21], [-reach - 0.01, -0.17]], [[reach, -0.28], [reach + 0.1, -0.33], [reach + 0.13, -0.4]]] : step === 1 ? [[[-reach, -0.3], [-reach - 0.1, -0.36], [-reach - 0.08, -0.46]], [[reach, -0.28], [reach + 0.12, -0.3]]] : [[[-reach, -0.28], [-reach - 0.12, -0.26]], [[reach, -0.3], [reach + 0.09, -0.4], [reach + 0.05, -0.47]]];
  for (const arm of arms) {
    pen.line(line, thin, ...arm);
    pen.disc(line, ...arm[arm.length - 1], 0.02);
  }
  PASTA[kind](pen, d);
}

/** The machine: a sheet goes in at the left, the ribbon comes out at (0.34, -0.12) */
function machine(pen: Pen, hues: Hues, metal: string, shine: string, dough: string, enamel: string) {
  const { line, white, red } = hues;
  for (const x of [-0.24, 0.2]) pen.box(line, x - 0.05, -0.05, 0.1, 0.05, 0.01, 0);
  pen.form(dough, (c) => {
    c.moveTo(-0.62, -0.56);
    c.quadraticCurveTo(-0.3, -0.72, -0.1, -0.5);
    c.lineTo(0.04, -0.5);
    c.quadraticCurveTo(-0.22, -0.88, -0.6, -0.68);
    c.closePath();
  });
  pen.box(metal, -0.32, -0.5, 0.64, 0.46, [0.1, 0.1, 0.04, 0.04]);
  pen.box(enamel, -0.25, -0.38, 0.36, 0.25, 0.03);
  pen.box(shine, -0.26, -0.47, 0.5, 0.045, 0.02, 0);
  for (const x of [-0.17, -0.07, 0.03]) pen.disc(white, x, -0.255, 0.024);
  for (const y of [-0.27, -0.17]) pen.ball(shine, 0.24, y, 0.062);
  pen.disc(line, 0.24, -0.27, 0.018);
  pen.line(line, 0.044, [0.24, -0.27], [0.42, -0.4]);
  pen.line(shine, 0.022, [0.24, -0.27], [0.42, -0.4]);
  pen.limb(red, [[0.4, -0.41], [0.52, -0.42]], [0.03, 0.03]);
}

// scheme-mode: semantic — bg tints the kitchen, foregrounds for dough, sauce tones and dancers
export const pastaMachineWaltz: PatternGenerator = {
  name: 'pasta-machine-waltz',
  displayName: 'Pasta Machine Waltz',
  description:
    'The dough goes in as a sheet and comes out as a waltz. Ribbons turn round the kitchen, two noodles bow to each other, a ravioli sits alone by the wall, and the handle is turned by a very small aunt.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ribbonSize = getParam(options, paramDefs, 'ribbonSize');
    const curveTurns = getParam(options, paramDefs, 'curveTurns');
    const dancers = getParam(options, paramDefs, 'dancers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const hues = huesOf(look);
    const { white, line, red, orange, gold, green, leaf, blue, plum, rose, brown, sand, grey } = hues;
    const brights = brightsOf(hues);
    const by = (level: number) => lerpColor(ink, pale, level);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36, 80);
    const first = rolls(forkRand(rand), 8);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const extraAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [3.3, 1.6];
    const [offX, offY] = [(first[0] - 0.5) * across, (first[1] - 0.5) * down];
    const floor = single ? by(night ? 0.16 : 0.32) : lerpColor(night ? lerpColor(ink, green, 0.35) : green, ink, night ? 0 : 0.12);
    const tile = lerpColor(floor, night ? pale : ink, 0.09);
    const creams = single ? [by(1), by(0.84)] : [lerpColor(sand, white, 0.35), lerpColor(gold, white, 0.55)];
    const doughs = single ? [by(1), by(0.76), by(0.9), by(0.62)] : [lerpColor(gold, white, 0.42), lerpColor(red, orange, 0.45), lerpColor(sand, white, 0.4), lerpColor(leaf, white, 0.25), gold, lerpColor(rose, white, 0.3)];
    const ribbons = single ? [by(0.94), by(0.66), by(0.82)] : [creams[0], lerpColor(red, orange, 0.3), creams[1], lerpColor(leaf, white, 0.25)];

    // Kitchen tiles, laid on their points
    pen.flat(floor, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    pen.form(tile, (c) => {
      for (const j of places(halfY, 0.2, offY)) for (const i of places(halfX, 0.4, offX + wrap(j, 2) * 0.2)) {
        const [x, y] = [offX + wrap(j, 2) * 0.2 + i * 0.4, offY + j * 0.2];
        if (wrap(j, 4) > 1) continue;
        c.moveTo(x, y - 0.2);
        c.lineTo(x + 0.2, y);
        c.lineTo(x, y + 0.2);
        c.lineTo(x - 0.2, y);
      }
    }, 0);

    const wide = 0.17 * ribbonSize;
    const rows = places(halfY, down, offY, 1.5, 1.5);
    const shiftOf = (row: number) => offX + wrap(row, 2) * across * 0.5;
    /** From the machine a ribbon swings down and up, makes a loop, and hands over to the next */
    const pathOf = (row: number, col: number): { points: Dot[]; x: number; y: number } => {
      const [a, b, l] = rolls(cellAt(row, col), 3);
      const [x, y] = [shiftOf(row) + col * across, row * down + offY];
      const s = 0.55 + curveTurns * 0.55;
      const r = 0.3 + 0.1 * curveTurns + l * 0.05;
      const [lx, ly] = [x + 1.72 + (a - 0.5) * 0.2, y - 0.1 + (b - 0.5) * 0.1];
      const loop: Dot[] = curveTurns > 0.25 ? Array.from({ length: 9 }, (_, i): Dot => polar(r, Math.PI * (0.5 - (i / 8) * 2), lx, ly)) : [[lx - r, ly + r * 0.8], [lx, ly + r * 0.4], [lx + r, ly + r * 0.7]];
      return { x, y, points: [[x + 0.28, y - 0.05], [x + 0.5, y + 0.02], [x + 0.78, y + 0.42 * s], [x + 1.2, y + 0.5 * s], ...loop, [lx + 0.62, ly + 0.46 * s], [x + across - 0.62, y + 0.12 * s], [x + across - 0.5, y - 0.36], [x + across - 0.3, y - 0.5]] };
    };
    const ribbon = (points: readonly Dot[], color: string, design: number) => {
      const spots = sampleLimb(points, [wide], unit > 60 ? 8 : 5);
      const at = (i: number, side: number): Dot => {
        const [p, q] = [spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
        const long = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
        return [spots[i][0] - ((q[1] - p[1]) / long) * side, spots[i][1] + ((q[0] - p[0]) / long) * side];
      };
      const wave = design === 1 ? 0.024 : 0;
      const line2 = lerpColor(color, ink, 0.62);
      const mark = design === 2 ? lerpColor(color, white, 0.5) : lerpColor(color, ink, 0.18);
      // Piece by piece, so that a loop passes over itself with both edges
      const step = 3;
      for (let from = 0; from < spots.length - 1; from += step) {
        const to = Math.min(spots.length - 1, from + step);
        const edge = (side: number) => Array.from({ length: to - from + 1 }, (_, k): Dot => at(from + k, side * (wide + ((from + k) % 2 ? wave : -wave))));
        const [left, right] = [edge(-1), edge(1)];
        pen.poly(color, [...left, ...right.reverse()], 0);
        // The seam between two pieces
        pen.line(color, 0.012, at(from, -wide * 0.9), at(from, wide * 0.9));
        if (design === 0) for (const side of [-0.5, 0, 0.5]) pen.line(mark, 0.014, ...Array.from({ length: to - from + 1 }, (_, k) => at(from + k, side * wide)));
        else if (design === 1) pen.line(mark, 0.022, ...Array.from({ length: to - from + 1 }, (_, k) => at(from + k, 0)));
        else pen.disc(mark, ...at(from + 1, ((from / step) % 2 ? 0.45 : -0.45) * wide), 0.032);
        for (const points2 of [edge(-1), edge(1)]) pen.line(line2, 0.018, ...points2);
      }
    };
    for (const row of rows) for (const col of places(halfX, across, shiftOf(row), 0.4, across + 0.4)) {
      ribbon(pathOf(row, col).points, ring(ribbons, col + row * 2 + first[2] * 4), wrap(col * 2 + row + Math.floor(first[3] * 3), 3));
    }
    const metal = single ? by(0.7) : lerpColor(grey, white, 0.45);
    for (const row of rows) for (const col of places(halfX, across, shiftOf(row), 0.9, across + 0.4)) {
      const own = rolls(cellAt(row, col, 1), 6);
      const { points, x, y } = pathOf(row, col);
      const place = col * 5 + row * 7 + Math.floor(first[4] * 11);
      const enamel = distinct(metal, [ring([red, blue, plum, orange], col + row + first[5] * 4), ink], 80);
      pen.at(x, y + 0.12, 1, (p) => {
        p.disc(withAlpha(ink, 0.25), 0, 0, 0.42, 0.05);
        machine(p, hues, metal, lerpColor(metal, white, 0.6), ring(ribbons, col - 1 + row * 2 + first[2] * 4), enamel);
        // The aunt stands on a tin to reach the handle
        const wear: Wear = { ...wearOf(look, wearAt(row, col), floor, brights), child: false, legs: 'skirt', hat: own[0] < 0.5 ? 'scarf' : 'none', hair: lerpColor(grey, white, 0.6), style: 2, build: 1.2, sleeve: 0.45 };
        p.box(red, 0.56, -0.12, 0.2, 0.13, 0.015);
        p.flat(white, 0.56, -0.08, 0.2, 0.05);
        p.at(0.66, -0.11, 0.5, (q) => drawPerson(q, wear, { ...STAND, hands: [[-0.28, -0.58], [-0.2, -0.5]], face: -1, mood: 'laugh' }, { chest: (c) => apron(c, white, distinct(white, [enamel, line], 80)) }));
      });
      // Places on the ribbon and on the floor
      const loopAt = points[8];
      const under = ring(ribbons, col + row * 2 + first[2] * 4);
      const floorSpots: readonly (readonly [number, number, number])[] = [
        [points[3][0] - 0.24, points[3][1] - wide * 0.9, 0],
        [points[3][0] + 0.16, points[3][1] - wide * 0.7, 1],
        [loopAt[0] + 0.12, points[8][1] + 0.95, 2],
        [x + 1.05, y + 1.02, 0],
        [loopAt[0] + 0.66, points[8][1] + 0.34, 1],
        [loopAt[0] + 1.0, points[8][1] + 0.84, 2],
      ];
      floorSpots.forEach(([dx, dy, step], k) => {
        const mine = rolls(extraAt(row, col, k), 5);
        if (mine[0] > dancers) return;
        const kind = wrap(place + k * 4, 11);
        const color = distinct(k === 3 ? floor : under, [0, 1, 2, 3].map((n) => ring(doughs, place + k * 2 + mine[1] * 2 + n)), 70);
        const dough: Dough = { hues: { ...hues, line: single ? ink : line }, color, mark: lerpColor(color, line, 0.32), trim: distinct(floor, [ring([red, blue, white, plum], k + place), white, gold], 90), mood: Math.floor(mine[2] * 3) };
        const arms = { ...dough, hues: { ...dough.hues, line: distinct(lerpColor(floor, creams[0], 0.4), [ink, pale], 60) } };
        pen.at(dx, dy, 0.98, (p) => {
          p.disc(withAlpha(ink, 0.22), 0, 0.02, 0.16, 0.026);
          dance(p, kind, arms, step);
        }, (mine[3] - 0.5) * 0.3, mine[4] < 0.5);
      });
      // Two noodles bow
      pen.at(x + 1.06, y - 0.42, 1, (p) => {
        for (const s of [-1, 1]) {
          const color = s < 0 ? doughs[0] : doughs[1];
          p.disc(withAlpha(ink, 0.22), s * 0.17, 0.02, 0.1, 0.02);
          p.limb(color, [[s * 0.2, 0], [s * 0.22, -0.2], [s * 0.18, -0.34], [s * 0.07, -0.36]], [0.036, 0.04, 0.044, 0.062]);
          p.disc(line, s * 0.045, -0.37, 0.011);
          p.disc(line, s * 0.085, -0.375, 0.011);
          p.arc(line, 0.012, s * 0.06, -0.35, 0.018, 0.2, Math.PI - 0.2);
          p.at(s * 0.12, -0.41, 1, (h) => {
            h.box(s < 0 ? line : red, -0.045, -0.1, 0.09, 0.08, 0.01);
            h.line(s < 0 ? line : red, 0.022, [-0.07, -0.02], [0.07, -0.02]);
          }, s * -0.5);
        }
      });
      // Sauce, basil, and the one who has not been asked
      const lone = wrap(col + row, 2) === 0;
      const [bx, by2] = [points[8][0], points[8][1] + (curveTurns > 0.25 ? 0.42 : 0.1)];
      if (lone) pen.at(x + 0.1, y + 0.72, 0.92, (p) => {
        p.line(brown, 0.03, [-0.1, -0.1], [-0.12, 0.05]);
        p.line(brown, 0.03, [0.1, -0.1], [0.12, 0.05]);
        p.box(lerpColor(brown, orange, 0.3), -0.17, -0.14, 0.34, 0.05, 0.015);
        p.at(0, 0, 0.95, (q) => dance(q, 4, { hues, color: doughs[0], mark: gold, trim: red, mood: 1 }, 0));
      });
      if (curveTurns > 0.25) pen.at(bx, by2 + 0.0, 0.86, (p) => {
        // In the middle of the loop somebody turns alone
        dance(p, wrap(place + 6, 11), { hues, color: ring(doughs, place + 1), mark: lerpColor(ring(doughs, place + 1), line, 0.32), trim: distinct(floor, [white, red], 90), mood: 0 }, 1);
      });
      const [sx, sy] = [x + 2.02, y + 0.86];
      for (const [k, a] of [0.4, 2.1, 3.6].entries()) pen.limb(distinct(floor, [leaf, white], 60), [polar(0.02, a, sx, sy), polar(0.1, a, sx, sy), polar(0.17, a, sx, sy)], [0.012, 0.05 - k * 0.006, 0.008]);
      for (const [dx, dy] of [[-0.24, 0.06], [-0.32, -0.08]]) {
        pen.ball(distinct(floor, [red, white], 80), sx + dx, sy + dy, 0.07);
        pen.disc(white, sx + dx - 0.022, sy + dy - 0.024, 0.014);
      }
    }
    ctx.restore();
  },
};
