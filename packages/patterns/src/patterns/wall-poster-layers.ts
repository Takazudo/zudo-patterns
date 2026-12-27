import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'posterSize', label: 'Poster Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tornShare', label: 'Torn Posters', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'brickRows', label: 'Brick Rows', min: 6, max: 14, step: 1, defaultValue: 9 },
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
const REACH: Pose = { hip: [0, -0.43], neck: [0.03, -0.74], hands: [[0.24, -0.92], [0.28, -0.72]], feet: [[-0.08, 0], [0.09, 0]], face: 1 };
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

// ── Posters: 0.92 wide and 1.24 high around the middle, without a word ─────────

const [PW, PH] = [0.46, 0.62];
interface Print {
  hues: Hues;
  /** Ground, main tone, second tone, light tone */
  a: string;
  b: string;
  c: string;
  d: string;
}
const words = (pen: Pen, color: string, y: number, widths: readonly number[], thick = 0.05) => widths.forEach((w, i) => pen.flat(color, -w / 2, y + i * thick * 1.7, w, thick));
const rays = (pen: Pen, color: string, x: number, y: number, count: number, turn = 0) => {
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * TAU + turn;
    pen.facet(color, [x, y], polar(1.7, angle - Math.PI / count / 2, x, y), polar(1.7, angle + Math.PI / count / 2, x, y));
  }
};
const POSTERS: readonly ((pen: Pen, print: Print) => void)[] = [
  (pen, { hues: { line, white }, b, c, d }) => { // Circus
    rays(pen, d, 0, -0.1, 14);
    for (const [k, [x0, x1, u0, u1]] of ([[-0.38, -0.2, -0.03, -0.015], [-0.2, 0, -0.015, 0], [0, 0.2, 0, 0.015], [0.2, 0.38, 0.015, 0.03]] as const).entries()) {
      pen.facet(k % 2 ? white : b, [u0, -0.42], [u1, -0.42], [x1, -0.02], [x0, -0.02]);
      pen.flat(k % 2 ? white : b, x0, -0.02, x1 - x0, 0.32);
      pen.disc(k % 2 ? b : c, (x0 + x1) / 2, -0.01, (x1 - x0) / 2, 0.055);
    }
    pen.facet(line, [-0.09, 0.3], [0, 0.08], [0.09, 0.3]);
    pen.facet(c, [0, -0.42], [0, -0.55], [0.15, -0.48]);
    words(pen, line, 0.4, [0.7, 0.46]);
  },
  (pen, { hues: { white, line, brown, leaf }, b, c, d }) => { // Holiday
    pen.disc(c, 0.14, -0.28, 0.2);
    pen.flat(b, -0.5, 0.0, 1, 0.2);
    for (const y of [0.05, 0.12]) for (let i = 0; i < 4; i++) pen.arc(white, 0.02, -0.33 + i * 0.22 + (y > 0.1 ? 0.08 : 0), y, 0.05, 0.2, Math.PI - 0.2);
    pen.blob(d, [[-0.6, 0.24], [-0.1, 0.12], [0.3, 0.2], [0.6, 0.16], [0.6, 0.8], [-0.6, 0.8]], 0);
    pen.limb(brown, [[-0.24, 0.24], [-0.22, -0.06], [-0.12, -0.3]], [0.04, 0.032, 0.026], 0);
    for (const angle of [-2.9, -2.1, -1.1, -0.3, 0.4]) pen.limb(leaf, [[-0.12, -0.3], polar(0.17, angle, -0.12, -0.32), [-0.12 + Math.cos(angle) * 0.32, -0.26 + Math.sin(angle) * 0.2]], [0.02, 0.055, 0.008], 0);
    words(pen, line, 0.42, [0.62, 0.36]);
  },
  (pen, { hues: { white, line }, b, c, d }) => { // Mountains and a railway
    pen.disc(c, -0.22, -0.4, 0.11);
    pen.facet(b, [-0.56, 0.16], [-0.12, -0.42], [0.26, 0.16]);
    pen.facet(white, [-0.215, -0.29], [-0.12, -0.42], [-0.035, -0.29], [-0.1, -0.24], [-0.14, -0.3]);
    pen.facet(lerpColor(b, line, 0.3), [0, 0.16], [0.3, -0.22], [0.6, 0.16]);
    pen.flat(d, -0.5, 0.14, 1, 0.5);
    pen.box(c, -0.4, 0.06, 0.72, 0.17, [0.02, 0.1, 0.02, 0.02], 0);
    for (const x of [-0.34, -0.18, -0.02]) pen.flat(white, x, 0.1, 0.11, 0.07);
    pen.flat(line, -0.5, 0.25, 1, 0.025);
    words(pen, line, 0.38, [0.7, 0.5], 0.055);
  },
  (pen, { hues: { white, line, rose }, b, c, d }) => { // The magician
    pen.disc(d, 0, -0.12, 0.36);
    pen.ball(white, 0, -0.17, 0.12, 0.13, 0, 0);
    for (const s of [-1, 1]) {
      pen.ball(white, s * 0.06, -0.38, 0.045, 0.15, s * 0.14, 0);
      pen.disc(rose, s * 0.06, -0.37, 0.02, 0.1, s * 0.14);
      pen.disc(line, s * 0.045, -0.19, 0.016);
    }
    pen.disc(rose, 0, -0.145, 0.018, 0.013);
    pen.flat(line, -0.19, -0.05, 0.38, 0.34);
    pen.flat(b, -0.19, 0.03, 0.38, 0.06);
    pen.disc(line, 0, -0.05, 0.3, 0.045);
    for (const [x, y] of [[-0.33, -0.4], [0.33, -0.34], [0.34, 0.12], [-0.34, 0.1]]) for (let k = 0; k < 4; k++) pen.disc(c, x, y, 0.06, 0.015, k * 0.785);
    words(pen, c, 0.42, [0.6, 0.4]);
  },
  (pen, { hues: { line }, b, c, d }) => { // The city at night
    for (const [x, turn] of [[-0.3, 0.35], [0.28, -0.3]]) pen.facet(d, [x, 0.3], [x + turn - 0.16, -0.7], [x + turn + 0.16, -0.7]);
    for (const [k, [x, w, h]] of ([[-0.46, 0.2, 0.42], [-0.26, 0.17, 0.66], [-0.09, 0.22, 0.5], [0.13, 0.15, 0.78], [0.28, 0.2, 0.46]] as const).entries()) {
      pen.flat(k % 2 ? b : line, x, 0.32 - h, w, h);
      for (let j = 0; j < h * 7 - 1; j++) for (const dx of [0.26, 0.62]) if ((j + k) % 3) pen.flat(c, x + w * dx - 0.02, 0.36 - h + j * 0.13, 0.045, 0.06);
    }
    words(pen, c, 0.42, [0.74, 0.5]);
  },
  (pen, { hues: { white, line }, a, b, c, d }) => { // Jazz: a record and a trumpet
    for (const [r, tone] of [[0.36, line], [0.27, lerpColor(line, white, 0.2)], [0.22, line], [0.13, c]] as const) pen.disc(tone, 0.03, -0.14, r);
    pen.disc(a, 0.03, -0.14, 0.03);
    pen.limb(b, [[-0.4, 0.22], [0.12, -0.02], [0.3, -0.14]], [0.03, 0.036, 0.13], 0);
    for (const x of [-0.18, -0.09, 0]) pen.line(d, 0.034, [x, 0.12 - (x + 0.18) * 0.45], [x - 0.045, 0.01 - (x + 0.18) * 0.45]);
    words(pen, line, 0.4, [0.4, 0.68]);
  },
  (pen, { hues: { white, line, red }, b, c, d }) => { // Ice cream
    pen.disc(d, 0, -0.06, 0.4);
    pen.facet(c, [-0.17, 0.0], [0.17, 0.0], [0, 0.42]);
    for (const [x0, x1] of [[-0.1, 0.06], [0.1, -0.06]]) pen.line(lerpColor(c, line, 0.35), 0.016, [x0, 0.01], [x1, 0.27]);
    for (const [x, y, tone] of [[-0.12, -0.08, b], [0.12, -0.08, white], [0, -0.25, red]] as const) pen.disc(tone, x, y, 0.145);
    pen.disc(line, 0, -0.42, 0.04);
    words(pen, line, 0.48, [0.6]);
  },
  (pen, { hues: { line, white }, b, c, d }) => { // The great race
    for (let i = 0; i < 5; i++) pen.facet(i % 2 ? d : c, [-0.5, -0.5 + i * 0.17], [0.5, -0.72 + i * 0.17], [0.5, -0.55 + i * 0.17], [-0.5, -0.33 + i * 0.17]);
    for (const x of [-0.22, 0.22]) {
      pen.disc(line, x, 0.14, 0.18);
      pen.disc(white, x, 0.14, 0.135);
      for (let k = 0; k < 3; k++) pen.line(line, 0.014, polar(0.14, k * 1.047, x, 0.14), polar(-0.14, k * 1.047, x, 0.14));
    }
    pen.line(b, 0.045, [-0.22, 0.14], [-0.08, -0.12], [0.14, -0.12], [0.22, 0.14]);
    pen.line(b, 0.045, [-0.08, -0.12], [0, 0.14], [0.14, -0.12]);
    pen.line(b, 0.045, [0.14, -0.12], [0.11, -0.24], [0.21, -0.27]);
    pen.flat(line, -0.17, -0.2, 0.16, 0.04);
    words(pen, line, 0.42, [0.72, 0.5]);
  },
  (pen, { hues: { white, line, red }, b, c, d }) => { // To the moon
    pen.disc(d, 0.16, -0.32, 0.22);
    for (const [x, y, r] of [[0.1, -0.38, 0.04], [0.24, -0.26, 0.055], [0.12, -0.22, 0.03]]) pen.disc(lerpColor(d, line, 0.16), x, y, r);
    pen.at(-0.08, 0.06, 1, (p) => {
      p.facet(c, [-0.07, 0.2], [0.07, 0.2], [0, 0.44]);
      for (const s of [-1, 1]) p.facet(red, [s * 0.08, 0.04], [s * 0.2, 0.24], [s * 0.07, 0.2]);
      p.blob(white, [[0, -0.36], [0.1, -0.16], [0.1, 0.08], [0.07, 0.22], [-0.07, 0.22], [-0.1, 0.08], [-0.1, -0.16]], 0);
      p.disc(b, 0, -0.08, 0.055);
      p.facet(red, [0, -0.36], [0.07, -0.23], [-0.07, -0.23]);
    }, 0.35);
    for (const [x, y] of [[-0.34, -0.42], [-0.18, -0.5], [0.34, 0.1], [-0.36, -0.1], [0.2, 0.24]]) pen.disc(white, x, y, 0.02);
    words(pen, c, 0.46, [0.66]);
  },
  (pen, { hues: { line, white }, b, c, d }) => { // An elephant on a ball
    pen.disc(d, 0, -0.1, 0.41);
    pen.disc(b, 0, 0.23, 0.15);
    pen.facet(c, [-0.14, 0.2], [0.14, 0.2], [0.1, 0.3], [-0.1, 0.3]);
    const grey = lerpColor(line, white, 0.45);
    for (const x of [-0.11, 0.07]) pen.limb(grey, [[x, -0.08], [x * 0.7, 0.09]], [0.06, 0.05], 0);
    pen.ball(grey, -0.02, -0.14, 0.2, 0.14, 0, 0);
    pen.limb(grey, [[0.17, -0.24], [0.33, -0.2], [0.33, -0.38]], [0.1, 0.035, 0.026], 0);
    pen.ball(grey, 0.15, -0.26, 0.11, 0.11, 0, 0);
    pen.ball(lerpColor(grey, line, 0.35), 0.08, -0.26, 0.075, 0.1, 0.1, 0);
    pen.disc(line, 0.2, -0.29, 0.014);
    pen.facet(c, [0.08, -0.36], [0.2, -0.36], [0.14, -0.5]);
    words(pen, line, 0.44, [0.68, 0.44]);
  },
  (pen, { hues: { line, white }, b, c, d }) => { // The opera
    for (const s of [-1, 1]) for (let i = 0; i < 3; i++) pen.limb(i % 2 ? lerpColor(b, line, 0.25) : b, [[s * (0.46 - i * 0.09), -0.66], [s * (0.43 - i * 0.1), -0.2], [s * (0.5 - i * 0.03), 0.36]], [0.06, 0.055, 0.04], 0);
    pen.at(0, -0.12, 1, (p) => {
      p.blob(white, [[-0.17, -0.18], [0, -0.23], [0.17, -0.18], [0.15, 0.08], [0, 0.24], [-0.15, 0.08]], 0);
      for (const s of [-1, 1]) {
        p.poly(line, [[s * 0.03, -0.04], [s * 0.08, -0.09], [s * 0.13, -0.04], [s * 0.08, -0.02]], 0);
        p.disc(c, s * 0.1, 0.03, 0.03);
      }
      p.arc(line, 0.034, 0, 0.04, 0.08, 0.2, Math.PI - 0.2);
    }, -0.12);
    pen.disc(d, 0, 0.34, 0.38, 0.05);
    words(pen, line, 0.44, [0.6, 0.4]);
  },
  (pen, { hues: { line }, b, d }) => { // The paste itself; its man is drawn on top
    pen.disc(d, 0, -0.12, 0.42);
    pen.flat(b, -0.5, 0.34, 1, 0.4);
    words(pen, distinct(b, [line, d], 90), 0.44, [0.66]);
  },
];
/** Torn paper: a blob with uneven edges round the middle */
const tear = (rx: number, ry: number, turn: number, grow = 1): Dot[] => Array.from({ length: 22 }, (_, i) => {
  const angle = (i / 22) * TAU;
  const wave = 1 + 0.13 * Math.sin(i * 2.7 + turn * 9) + 0.07 * Math.sin(i * 1.3 + turn * 4);
  return [Math.cos(angle) * rx * wave * grow, Math.sin(angle) * ry * wave * grow];
});
/** Those who look out of older shows; the hole is about 0.5 wide */
const GUESTS: readonly ((pen: Pen, hues: Hues, wear: Wear) => void)[] = [
  (pen, { line, white, red, gold }, wear) => { // The singer
    pen.at(0, 0.3, 1.0, (p) => {
      p.blob(red, [[-0.27, 0.1], [-0.16, -0.1], [0, -0.13], [0.16, -0.1], [0.27, 0.1]]);
      p.limb(wear.skin, [[0, -0.08], [0, -0.2]], [0.055, 0.055]);
      p.at(0, -0.31, 0.19, (h) => {
        h.blob(wear.hair, [[0, -1.35], [1.1, -0.9], [1.35, 0.2], [0.9, 0.9], [-0.9, 0.9], [-1.35, 0.2], [-1.1, -0.9]], 0.08);
        h.ball(wear.skin, 0, 0, 0.92, 1, 0, 0.08);
        h.blob(wear.hair, [[-0.9, -0.2], [-0.6, -0.8], [0.3, -1], [0.92, -0.2], [0.4, -0.55], [-0.4, -0.5]], 0);
        const lid = distinct(wear.skin, [line, white], 95);
        for (const s of [-1, 1]) h.arc(lid, 0.1, s * 0.4, -0.12, 0.2, 0.2, Math.PI - 0.2);
        h.ball(line, 0, 0.45, 0.24, 0.3, 0, 0);
        h.disc(red, 0, 0.6, 0.14, 0.1);
        for (const s of [-1, 1]) h.ball(gold, s * 0.98, 0.4, 0.14, 0.14, 0, 0.05);
      });
      p.limb(wear.skin, [[0.2, 0.0], [0.4, -0.06], [0.42, -0.26]], [0.05, 0.042, 0.036]);
    });
  },
  (pen, hues) => { // The tiger
    const { line, white, orange } = hues;
    pen.at(0, 0.03, 0.27, (p) => {
      for (const s of [-1, 1]) {
        p.ball(orange, s * 0.72, -0.72, 0.36, 0.36, 0, 0.05);
        p.disc(white, s * 0.72, -0.7, 0.18);
      }
      p.blob(orange, [[0, -0.96], [0.75, -0.7], [1.02, 0], [0.8, 0.62], [0, 0.95], [-0.8, 0.62], [-1.02, 0], [-0.75, -0.7]], 0.05);
      for (const s of [-1, 1]) {
        p.disc(white, s * 0.3, 0.42, 0.36, 0.28);
        for (const [y, w] of [[-0.12, 0.3], [0.14, 0.34], [0.4, 0.26]]) p.facet(line, [s * 1.0, y - 0.1], [s * 1.0, y + 0.08], [s * (1 - w), y]);
        p.ball(white, s * 0.4, -0.14, 0.24, 0.24, 0, 0.05);
        p.disc(line, s * 0.38, -0.12, 0.13);
      }
      for (const [x, w] of [[0, 0.1], [-0.28, 0.08], [0.28, 0.08]]) p.facet(line, [x - w, -0.92], [x + w, -0.92], [x * 0.7, -0.45]);
      p.facet(line, [-0.16, 0.2], [0.16, 0.2], [0, 0.36]);
      p.arc(line, 0.07, 0, 0.42, 0.24, 0.3, Math.PI - 0.3);
    });
    for (const s of [-1, 1]) {
      pen.ball(orange, s * 0.21, 0.26, 0.085, 0.065);
      for (const t of [-0.03, 0.01, 0.05]) pen.line(line, 0.012, [s * 0.21 + t - 0.01, 0.255], [s * 0.21 + t - 0.01, 0.3]);
    }
  },
  (pen, { line, white, gold }, wear) => { // Somebody with a trumpet
    pen.at(-0.02, 0.04, 0.2, (p) => drawHead(p, { ...wear, hat: 'top', hatColor: line, style: 0 }, 1, 'puff'));
    pen.limb(gold, [[0.15, 0.06], [0.36, 0.01], [0.48, -0.05]], [0.018, 0.024, 0.1]);
    pen.ball(lerpColor(gold, line, 0.5), 0.525, -0.08, 0.03, 0.09, -0.45, 0);
    pen.limb(white, [[-0.2, 0.34], [0.12, 0.3], [0.3, 0.06]], [0.07, 0.06, 0.045]);
  },
  (pen, { line, white, rose, gold }) => { // The moon of a play that has long been off
    pen.ball(lerpColor(gold, white, 0.4), 0, 0, 0.27);
    for (const s of [-1, 1]) {
      pen.arc(line, 0.02, s * 0.1, -0.03, 0.045, Math.PI + 0.2, TAU - 0.2);
      pen.disc(rose, s * 0.16, 0.06, 0.036, 0.024);
    }
    pen.arc(line, 0.02, 0, 0.05, 0.06, 0.2, Math.PI - 0.2);
  },
];

// scheme-mode: semantic — bg tints the bricks, foregrounds for posters and people
export const wallPosterLayers: PatternGenerator = {
  name: 'wall-poster-layers',
  displayName: 'Wall Poster Layers',
  description:
    'The wall has been pasted over for forty years, and all the shows are still running. A singer sings through a hole in the circus, a tiger looks out of a holiday, and the man with the paste is on a poster himself.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const posterSize = getParam(options, paramDefs, 'posterSize');
    const tornShare = getParam(options, paramDefs, 'tornShare');
    const brickRows = Math.round(getParam(options, paramDefs, 'brickRows'));

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const hues = huesOf(look);
    const { white, line, red, orange, gold, green, leaf, blue, sky, plum, rose, brown, sand } = hues;
    const brights = brightsOf(hues);
    const by = (level: number) => lerpColor(ink, pale, level);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33, 80);
    const first = rolls(forkRand(rand), 8);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.16, 1.78];
    const [offX, offY] = [(first[0] - 0.5) * across, (first[1] - 0.5) * down];
    const brick = single ? by(night ? 0.24 : 0.52) : lerpColor(lerpColor(red, brown, 0.5), night ? ink : white, night ? 0.35 : 0.22);
    const joint = lerpColor(brick, night ? ink : white, 0.28);
    const second = lerpColor(brick, ink, 0.12);
    const papers = single ? [by(1), by(0.8), by(0.14), by(0.66)] : [lerpColor(sand, white, 0.4), lerpColor(sky, white, 0.15), gold, lerpColor(rose, white, 0.2), lerpColor(blue, ink, 0.25), lerpColor(leaf, white, 0.35), lerpColor(plum, ink, 0.15), lerpColor(orange, white, 0.1)];
    const inks = single ? [by(0.4), by(0.1), by(0.95)] : [red, blue, green, gold, white, plum, orange];

    pen.flat(joint, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const high = 1.2 / brickRows;
    const wide = high * 2.3;
    const seam = Math.max(high * 0.09, 0.7 / unit);
    const layers = places(halfY, high, offY).flatMap((j) => places(halfX, wide, offX).map((i) => [i, j] as const));
    for (const tone of [brick, second]) pen.form(tone, (c) => {
      for (const [i, j] of layers) if ((wrap(i * 3 + j * 5 + (j % 3), 7) < 2) === (tone === second)) c.rect(offX + (i + wrap(j, 2) * 0.5) * wide + seam / 2, offY + j * high + seam / 2, wide - seam, high - seam);
    }, 0);

    const printOf = (index: number, roll: number): Print => {
      const a = ring(papers, index);
      const b = distinct(a, [ring(inks, index * 2 + roll * 4), ...inks, ink], 100);
      const c = distinct(a, [ring(inks, index * 2 + 3 + roll * 4), gold, white, ink].filter((tone) => tone !== b), 90);
      const text = distinct(a, [line, white], 110);
      return { hues: { ...hues, line: text, white: distinct(a, [white, line], 50) }, a, b, c, d: lerpColor(a, text === line ? white : line, 0.3) };
    };
    const brush = (h: Pen) => {
      h.line(line, 0.046, [0, 0.12], [0, -0.2]);
      h.line(gold, 0.026, [0, 0.12], [0, -0.2]);
      h.box(line, -0.085, -0.25, 0.17, 0.05, 0.01, 0);
      h.box(white, -0.08, -0.32, 0.16, 0.08, 0.015);
    };
    const bucket = (tone: string) => (h: Pen) => {
      h.arc(line, 0.014, 0, 0.09, 0.08, Math.PI, TAU);
      h.poly(tone, [[-0.09, 0.09], [0.09, 0.09], [0.07, 0.25], [-0.07, 0.25]]);
      h.ball(white, 0, 0.09, 0.09, 0.025);
    };
    const sheet = (p: Pen, index: number, roll: number, worker: Wear) => {
      const print = printOf(index, roll);
      p.box(print.a, -PW, -PH, PW * 2, PH * 2, 0.005);
      p.clip((c) => c.rect(-PW, -PH, PW * 2, PH * 2), () => {
        ring(POSTERS, index)(p, print);
        if (wrap(index, 12) === 11) p.at(0, 0.38, 0.92, (q) => drawPerson(q, { ...worker, hat: 'cap' }, { ...STAND, hands: [[-0.26, -0.62], [0.24, -0.5]], mood: 'laugh' }, { chest: (c) => apron(c, white, distinct(white, [blue, red], 80)), held: [brush, bucket(red)] }));
      });
    };
    const rows = places(halfY, down, offY, 1.7, 0.4);
    for (const row of rows) {
      const y = row * down + offY;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const cols = places(halfX, across, shift, 0.8, 0.8);
      const indexOf = (col: number) => wrap(col * 5 + row * 7 + Math.floor(first[2] * 12), 12);
      // Older layers first: they look out at the sides
      for (const col of cols) {
        const own = rolls(cellAt(row, col), 6);
        pen.at(shift + col * across + (own[0] - 0.5) * 0.3 + 0.12, y - 0.86 + (own[1] - 0.5) * 0.26, 0.98 * posterSize, (p) => sheet(p, indexOf(col) + 5, own[2], wearOf(look, wearAt(row, col, 3), white, brights)), (own[3] - 0.5) * 0.3);
      }
      for (const col of cols) {
        const own = rolls(cellAt(row, col, 1), 9);
        const [x, py] = [shift + col * across, y - 0.88 + (own[0] - 0.5) * 0.08];
        const index = indexOf(col);
        const turn = (own[1] - 0.5) * 0.1;
        const torn = index !== 11 && own[2] < tornShare;
        const paper = single ? by(1) : lerpColor(white, sand, 0.2);
        const wear = { ...wearOf(look, wearAt(row, col, 1), brick, brights), child: false };
        pen.at(x, py, posterSize, (p) => {
          p.poly(withAlpha(ink, 0.22), [[-PW + 0.03, -PH + 0.04], [PW + 0.03, -PH + 0.04], [PW + 0.03, PH + 0.04], [-PW + 0.03, PH + 0.04]], 0);
          sheet(p, index, own[3], wear);
          // The corner has come loose and shows its back
          const corner = own[4] < 0.5 ? -1 : 1;
          const under = printOf(index + 5, own[2]);
          p.poly(under.b, [[corner * PW, -PH], [corner * (PW - 0.26), -PH], [corner * PW, -PH + 0.24]], 0);
          p.poly(paper, [[corner * (PW - 0.26), -PH], [corner * (PW - 0.24), -PH + 0.2], [corner * PW, -PH + 0.24]]);
          if (!torn) return;
          const guest = wrap(col + row * 2 + Math.floor(first[3] * 4), 4);
          p.at((own[5] - 0.5) * 0.2, -0.12 + (own[7] - 0.5) * 0.12, 0.96, (h) => {
            // Pale edge, the older show, and who is still in it
            h.blob(paper, tear(0.36, 0.34, own[6], 1.12));
            const old = ring(papers, index + 3 + guest);
            h.blob(old, tear(0.335, 0.32, own[6]), 0.01);
            h.clip((c) => traceSmooth(c, tear(0.335, 0.32, own[6])), () => rays(h, lerpColor(old, distinct(old, [white, ink], 80), 0.22), 0, 0.1, 12, own[7]));
            h.clip((c) => {
              // Below, the paper holds them back; above, nothing does
              c.moveTo(-1, -1);
              c.lineTo(1, -1);
              c.lineTo(1, 0.05);
              for (const [a, b] of tear(0.335, 0.32, own[6]).filter((_, i) => i <= 11)) c.lineTo(a, b);
              c.lineTo(-1, 0.05);
              c.closePath();
            }, () => ring(GUESTS, guest)(h, hues, { ...wear, skin: distinct(old, [wear.skin, ...look.skins], 50) }));
            // Strips that hang down
            for (const [a, b, w] of [[-0.22, 0.27, 0.07], [0.1, 0.33, 0.09]]) h.poly(paper, [[a - w, b], [a + w, b - 0.02], [a + w * 0.4, b + 0.17], [a - w * 0.2, b + 0.13]]);
          });
        }, turn);
      }
      // A plank for the people who paste
      const wood = single ? by(0.8) : lerpColor(sand, brown, 0.3);
      const boards = distinct(brick, [wood, pale], 40);
      pen.box(boards, -halfX - 0.2, y - 0.015, halfX * 2 + 0.4, 0.075, 0);
      for (const i of places(halfX, across, shift, 0.2)) {
        const x = shift + (i + 0.5) * across;
        pen.line(lerpColor(boards, ink, 0.45), 0.014, [x, y - 0.01], [x, y + 0.055]);
        for (const s of [-0.06, 0.06]) pen.disc(line, x + s, y + 0.022, 0.012);
      }
      for (const col of cols) {
        const own = rolls(cellAt(row, col, 2), 5);
        const deed = wrap(col * 2 + row + Math.floor(first[4] * 5), 5);
        const x = shift + (col + 0.5) * across;
        const wear: Wear = { ...wearOf(look, wearAt(row, col, 2), brick, single ? brights : [white, gold, sky, leaf, red, blue]), hat: pick(['cap', 'none', 'scarf', 'cap', 'band'] as const, own[0]), legs: own[1] < 0.3 ? 'skirt' : 'trousers', child: false };
        const pail = bucket(ring([blue, red, green], col + row));
        const roll = (h: Pen) => {
          h.box(ring(papers, col + 1), -0.05, -0.34, 0.1, 0.5, 0.02);
          h.ball(white, 0, -0.34, 0.05, 0.02);
        };
        const lean = distinct(brick, [wood, pale, ink], 60);
        if (deed === 1 || deed === 3) pen.at(x, y - 0.01, 0.8, (p) => {
          p.at(0.13, 0, 1, (q) => ladder(q, lean, 1.55, 0.24, 0.17), 0.04);
          p.at(0, -0.52, 1, (q) => drawPerson(q, wear, { ...CLIMB, hands: [[0.17, -0.7], [0.3, -1.0]] }, { chest: (c) => apron(c, white, distinct(white, [blue, red], 80)), held: [null, brush] }));
          p.at(-0.2, -0.24, 1, pail);
        }, 0, deed === 3);
        else pen.at(x, y - 0.01, 0.8, (p) => {
          if (deed === 0) drawPerson(p, wear, { ...REACH, mood: 'smile' }, { chest: (c) => apron(c, white, distinct(white, [blue, red], 80)), held: [brush, null] });
          else if (deed === 2) drawPerson(p, wear, { ...WALK, hands: [[0.18, -0.52], [-0.15, -0.44]], mood: 'puff' }, { held: [roll, pail] });
          else drawPerson(p, wear, { ...STAND, hands: [[-0.17, -0.44], [0.24, -0.86]], face: 1, mood: 'open' }, { held: [pail, null] });
          if (deed !== 4) p.at(-0.26, -0.25, 1, pail);
        }, 0, own[2] < 0.5);
      }
    }
    ctx.restore();
  },
};
