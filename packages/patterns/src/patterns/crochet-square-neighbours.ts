import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'squareSize', label: 'Square Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stitchDesigns', label: 'Stitch Designs', min: 1, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'neighbours', label: 'Neighbours', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Loops of thick wool ─────────

/** One stitch: a drop that lies along the angle, with the line of its thread */
function loop(pen: Pen, color: string, x: number, y: number, long: number, wide: number, turn: number) {
  pen.ball(color, x, y, long, wide, turn, 0.009);
  const [dx, dy] = [Math.cos(turn) * long * 0.5, Math.sin(turn) * long * 0.5];
  pen.line(lerpColor(color, pen.look.ink, 0.38), 0.009, [x - dx, y - dy], [x + dx, y + dy]);
}
/** A round of stitches that stand out from the middle */
function round(pen: Pen, color: string, r: number, count: number, long: number, wide: number, off = 0) {
  for (let i = 0; i < count; i++) {
    const a = ((i + off) / count) * TAU;
    loop(pen, color, Math.cos(a) * r, Math.sin(a) * r, long, wide, a);
  }
}
/** A square round: groups of three stitches along each side */
function squareRound(pen: Pen, color: string, half: number, groups: number, tall: number) {
  for (let side = 0; side < 4; side++) pen.at(0, 0, 1, (p) => {
    const step = (half * 2) / groups;
    for (let g = 0; g < groups; g++) for (let k = 0; k < 3; k++) {
      loop(p, color, -half + (g + 0.5) * step + (k - 1) * step * 0.29, -half - tall * 0.1, tall * 0.56, step * 0.175, Math.PI / 2 + (k - 1) * 0.12);
    }
  }, (side * Math.PI) / 2);
}
/** Flower petals of thick loops, any number of them */
function petals(pen: Pen, color: string, inner: string, count: number, r: number, wide: number, off = 0) {
  for (let i = 0; i < count; i++) pen.at(0, 0, 1, (p) => {
    p.poly(color, [[-wide * 0.35, -0.03], [-wide, -r * 0.72], [-wide * 0.6, -r], [0, -r * 1.05], [wide * 0.6, -r], [wide, -r * 0.72], [wide * 0.35, -0.03]]);
    p.ball(inner, 0, -r * 0.68, wide * 0.42, r * 0.2, 0, 0.007);
    for (const s of [-1, 1]) p.line(lerpColor(color, p.look.ink, 0.35), 0.009, [s * wide * 0.3, -r * 0.3], [s * wide * 0.72, -r * 0.7]);
  }, ((i + off) / count) * TAU);
}
/** The middle of a square, about 0.3 in radius. Every one has another number of something. */
function middle(pen: Pen, design: number, a: string, b: string, c: string) {
  if (design === 0) {
    petals(pen, a, b, 8, 0.3, 0.095);
    pen.ball(c, 0, 0, 0.09, 0.09);
  } else if (design === 1) {
    // The wrong number of petals
    petals(pen, a, c, 5, 0.31, 0.15);
    pen.ball(b, 0, 0, 0.1, 0.1);
  } else if (design === 2) {
    round(pen, a, 0.245, 18, 0.075, 0.034);
    round(pen, b, 0.135, 12, 0.062, 0.031, 0.5);
    pen.ball(c, 0, 0, 0.075, 0.075);
  } else if (design === 3) {
    // Star
    for (let i = 0; i < 8; i++) {
      const t = (i / 8) * TAU;
      pen.poly(i % 2 ? a : b, [polar(0.06, t - 0.8), polar(0.2, t - 0.36), polar(0.325, t), polar(0.2, t + 0.36), polar(0.06, t + 0.8)]);
    }
    pen.ball(c, 0, 0, 0.085, 0.085);
  } else if (design === 4) {
    // Two rows of petals
    petals(pen, a, a, 10, 0.32, 0.09);
    petals(pen, b, c, 7, 0.2, 0.075, 0.5);
    pen.ball(a, 0, 0, 0.06, 0.06);
  } else if (design === 5) {
    // Wheel with spokes
    pen.ball(a, 0, 0, 0.31, 0.31);
    pen.ball(c, 0, 0, 0.235, 0.235);
    for (let i = 0; i < 10; i++) pen.at(0, 0, 1, (p) => p.limb(b, [[0, -0.05], [0, -0.225]], [0.032, 0.056]), (i / 10) * TAU);
    pen.ball(a, 0, 0, 0.075, 0.075);
  } else if (design === 6) {
    // Bobbles
    pen.ball(b, 0, 0, 0.31, 0.31);
    for (let i = 0; i < 10; i++) pen.ball(a, ...polar(0.235, (i / 10) * TAU), 0.064, 0.064);
    for (let i = 0; i < 5; i++) pen.ball(c, ...polar(0.11, ((i + 0.25) / 5) * TAU), 0.055, 0.055);
  } else if (design === 7) {
    // Three hearts and one that is late
    for (let i = 0; i < 4; i++) pen.at(0, 0, i === 3 ? 0.78 : 1, (p) => {
      p.form(i % 2 ? b : a, (k) => {
        k.moveTo(0, -0.05);
        k.bezierCurveTo(-0.22, -0.18, -0.13, -0.36, 0, -0.25);
        k.bezierCurveTo(0.13, -0.36, 0.22, -0.18, 0, -0.05);
        k.closePath();
      });
      p.line(lerpColor(a, p.look.ink, 0.35), 0.009, [0, -0.2], [0, -0.12]);
    }, (i / 4) * TAU);
    pen.ball(c, 0, 0, 0.055, 0.055);
  } else if (design === 8) {
    // Scallops in rings
    for (const [k, r] of [0.255, 0.165, 0.08].entries()) {
      const count = 12 - k * 3;
      for (let i = 0; i < count; i++) pen.ball(k === 1 ? b : k ? c : a, ...polar(r, (i / count) * TAU), 0.075 - k * 0.008, 0.075 - k * 0.008);
      pen.ball(k === 1 ? c : k ? a : b, 0, 0, r - 0.005, r - 0.005);
    }
  } else if (design === 9) {
    // A daisy with too many petals
    petals(pen, a, a, 15, 0.32, 0.052);
    pen.ball(b, 0, 0, 0.125, 0.125);
    round(pen, c, 0.075, 7, 0.036, 0.022);
  } else if (design === 10) {
    // A pinwheel
    for (let i = 0; i < 6; i++) pen.at(0, 0, 1, (p) => p.blob(i % 2 ? a : b, [[0, 0], [-0.09, -0.12], [-0.05, -0.28], [0.1, -0.31], [0.2, -0.22], [0.09, -0.12]]), (i / 6) * TAU);
    pen.ball(c, 0, 0, 0.075, 0.075);
  } else {
    // A tulip to each side
    for (let i = 0; i < 4; i++) pen.at(0, 0, 1, (p) => {
      p.limb(c, [[0, 0], [0, -0.15]], [0.035, 0.035]);
      p.poly(i % 2 ? b : a, [[-0.1, -0.31], [-0.05, -0.26], [0, -0.33], [0.05, -0.26], [0.1, -0.31], [0.1, -0.19], [0, -0.12], [-0.1, -0.19]]);
      for (const s of [-1, 1]) p.ball(c, s * 0.1, -0.09, 0.07, 0.032, -s * 0.7);
    }, (i / 4) * TAU);
    pen.ball(a, 0, 0, 0.06, 0.06);
  }
}
/** A cat that sits, faces us with its head, feet at the origin, 0.4 high */
function cat(pen: Pen, { line, white, green, rose }: Hues, fur: string, marks: string, kind: number, blink: boolean) {
  pen.limb(fur, [[0.08, -0.03], [0.2, -0.02], [0.24, -0.1], [0.2, -0.17]], [0.045, 0.045, 0.04, 0.03]);
  pen.blob(fur, [[0, -0.24], [0.08, -0.16], [0.115, -0.03], [0.06, 0], [-0.06, 0], [-0.1, -0.03], [-0.07, -0.16]]);
  if (kind === 0) for (const y of [-0.15, -0.1, -0.05]) pen.line(marks, 0.02, [0.06, y], [0.1, y + 0.005]);
  if (kind === 1) pen.blob(marks, [[0.06, -0.15], [0.1, -0.05], [0.04, -0.03], [0.02, -0.1]], 0);
  for (const x of [-0.04, 0.03]) pen.ball(kind === 2 ? white : fur, x, -0.012, 0.03, 0.02);
  for (const s of [-1, 1]) {
    pen.poly(s > 0 && kind === 1 ? marks : fur, [[s * 0.03, -0.35], [s * 0.095, -0.43], [s * 0.1, -0.3]]);
    pen.facet(rose, [s * 0.055, -0.355], [s * 0.085, -0.395], [s * 0.087, -0.335]);
  }
  pen.ball(fur, 0, -0.29, 0.105, 0.088);
  if (kind === 0) for (const x of [-0.03, 0, 0.03]) pen.line(marks, 0.015, [x, -0.37], [x * 0.8, -0.34]);
  if (kind === 1) pen.disc(marks, 0.055, -0.315, 0.036, 0.036);
  pen.disc(lerpColor(fur, white, 0.7), 0, -0.258, 0.05, 0.034);
  for (const s of [-1, 1]) {
    if (blink) pen.arc(line, 0.012, s * 0.045, -0.31, 0.02, 0.2, Math.PI - 0.2);
    else {
      pen.ball(lerpColor(green, white, 0.45), s * 0.045, -0.3, 0.024, 0.024, 0, 0.007);
      pen.disc(line, s * 0.045, -0.3, 0.009, 0.019);
    }
    pen.arc(line, 0.009, s * 0.016, -0.258, 0.016, 0, Math.PI);
    pen.line(line, 0.006, [s * 0.06, -0.262], [s * 0.125, -0.272]);
  }
  pen.disc(line, 0, -0.27, 0.013, 0.009);
}
function woolBall(pen: Pen, color: string, r: number) {
  pen.ball(color, 0, -r, r, r);
  const shade = lerpColor(color, pen.look.ink, 0.36);
  for (const [k, off] of [-0.5, 0, 0.5].entries()) pen.arc(shade, 0.011, off * r * 0.7 - r * 0.7, -r + k * 0.01, r * 0.95, -0.75, 0.75);
}

// scheme-mode: semantic — bg tints the wool of the edges, foregrounds for rounds and petals
export const crochetSquareNeighbours: PatternGenerator = {
  name: 'crochet-square-neighbours',
  displayName: 'Crochet Square Neighbours',
  description:
    'Each crochet square is a front garden, and the edges between them are shared. A flower has a wrong number of petals and is loved, a hook is the lamp post, and a cat has come for the wool.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const squareSize = getParam(options, paramDefs, 'squareSize');
    const stitchDesigns = Math.round(getParam(options, paramDefs, 'stitchDesigns'));
    const neighbours = getParam(options, paramDefs, 'neighbours');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const hues = huesOf(look);
    const { white, red, orange, gold, green, leaf, blue, sky, plum, rose, brown, sand, grey } = hues;
    const by = (level: number) => lerpColor(ink, pale, level);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 96);
    const first = rolls(forkRand(rand), 8);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const side = 1.2;
    const [offX, offY] = [(first[0] - 0.5) * side, (first[1] - 0.5) * side];
    // One dark wool joins everything
    const joint = single ? by(night ? 0.9 : 0.05) : lerpColor(night ? lerpColor(ink, brown, 0.35) : lerpColor(ink, plum, 0.22), ink, 0.2);
    const wools = single
      ? [by(0.3), by(0.6), by(0.45), by(0.8), by(0.2)]
      : [red, gold, orange, rose, plum, green, sky, blue, leaf];
    const calm = single ? [by(0.95), by(0.85)] : [lerpColor(white, sand, 0.35), lerpColor(sand, gold, 0.25), lerpColor(rose, white, 0.6), lerpColor(leaf, white, 0.55), lerpColor(sky, white, 0.55)];
    const shirts = single ? [by(0.2), by(0.45), by(0.9)] : [red, gold, blue, plum, green, white];
    const start = Math.floor(first[2] * 60);

    pen.flat(joint, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const rows = places(halfY, side, offY, 0.7, 1.15);
    const cols = places(halfX, side, offX, 1.25, 1.25);
    const at = (row: number, col: number): Dot => [offX + col * side, offY + row * side];
    for (const row of rows) for (const col of cols) {
      const own = rolls(cellAt(row, col), 4);
      const [x, y] = at(row, col);
      const place = col * 5 + row * 3 + start;
      const design = (wrap(place, stitchDesigns) + Math.floor(first[3] * 12)) % 12;
      const ground = distinct(joint, [ring(calm, col * 2 + row + start), ...calm, pale], 70);
      const a = distinct(ground, [ring(wools, place + 1), ring(wools, place + 4), ...wools, ink], 95);
      const b = distinct(a, [ring(wools, place + 3 + own[0] * 3), ...wools, pale], 95);
      const c = distinct(b, [ring(wools, place + 6), gold, pale, ink], 90);
      const edge = distinct(ground, [ring(wools, place + 2 + own[1] * 2), ...wools, ink], 95);
      const disc = distinct(a, [ring(calm, place + 2), pale, ...calm, ink], 90);
      pen.at(x, y, squareSize, (p) => {
        // Outer rounds, then the ground, then the bold round in the middle
        squareRound(p, edge, 0.49, 5, 0.12);
        squareRound(p, ground, 0.4, 4, 0.125);
        p.box(ground, -0.385, -0.385, 0.77, 0.77, 0.08);
        for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) for (const t of [-0.45, 0, 0.45]) {
          const turn = Math.atan2(sy, sx) + t;
          loop(p, edge, sx * 0.325 + Math.cos(turn) * 0.01, sy * 0.325 + Math.sin(turn) * 0.01, 0.062, 0.026, turn);
        }
        round(p, disc, 0.33, 24, 0.062, 0.038);
        p.ball(disc, 0, 0, 0.33, 0.33, 0, 0);
        middle(p, design, a, b, c);
      });
    }
    // The seams: one dark stitch after the other
    const thread = lerpColor(joint, single ? pale : gold, 0.45);
    for (const row of rows) for (const col of cols) {
      const [x, y] = at(row, col);
      for (let i = 0; i < 8; i++) {
        const t = (i + 0.5) * (side / 8) - side / 2;
        pen.line(thread, 0.02, [x + t - 0.03, y + side / 2 - 0.02], [x + t + 0.03, y + side / 2 + 0.02]);
        pen.line(thread, 0.02, [x + side / 2 - 0.02, y + t - 0.03], [x + side / 2 + 0.02, y + t + 0.03]);
      }
    }
    // Everybody lives on the seams
    for (const row of rows) for (const col of cols) {
      const own = rolls(cellAt(row, col, 3), 7);
      const [x, y] = at(row, col);
      const floor = y + side / 2 + 0.02;
      const what = wrap(col * 2 + row * 3 + Math.floor(first[4] * 5), 5);
      const person = (n: number, dx: number, size: number, pose: Pose, hat: Wear['hat'], child = false) => {
        const wear: Wear = { ...wearOf(look, wearAt(row, col, n), pale, shirts), child, hat };
        pen.at(x + dx, floor, size, (p) => drawPerson(p, wear, pose), 0, false, 0.011 / size);
      };
      const furs = single ? [by(0.75), by(0.4), by(0.2)] : [orange, grey, white, lerpColor(ink, brown, 0.3), sand];
      const fur = ring(furs, own[1] * 5 + col);
      const wool = distinct(pale, [ring(wools, own[2] * 9), red, ink], 60);
      if (what === 1 || what === 4) {
        // The hook is the lamp post of the corner
        const metal = distinct(joint, [ring([gold, sky, rose, red], col + row), pale], 60);
        pen.at(x + side / 2, floor, 1, (p) => {
          p.disc(withAlpha(single ? pale : lerpColor(gold, white, 0.5), 0.45), -0.14, -0.62, 0.17, 0.17);
          p.limb(metal, [[0, 0.02], [0, -0.6], [-0.02, -0.72], [-0.09, -0.75], [-0.14, -0.68]], [0.045, 0.036, 0.036, 0.034, 0.026]);
          p.box(distinct(metal, [ring(wools, own[3] * 9), ink], 70), -0.04, -0.3, 0.08, 0.2, 0.03);
          p.ball(single ? pale : lerpColor(gold, white, 0.45), -0.14, -0.61, 0.062, 0.07);
        });
      }
      if (own[0] >= neighbours) continue;
      if (what === 0) {
        // Waters the flower with the wrong number of petals
        person(1, -0.3, 0.56, { ...STAND, hands: [[0.3, -0.48], [0.24, -0.42]], mood: 'smile' }, pick(['straw', 'scarf', 'none'] as const, own[4]));
        const can = distinct(pale, [ring([red, green, blue], own[5] * 3), ink], 60);
        pen.at(x - 0.1, floor - 0.27, 0.62, (p) => {
          p.curve(can, 0.03, [[-0.05, -0.1], [0.04, -0.2], [0.12, -0.1]]);
          p.limb(can, [[0.1, 0.05], [0.28, -0.1]], [0.05, 0.035]);
          p.box(can, -0.07, -0.09, 0.2, 0.19, 0.03);
          for (const k of [0, 1, 2]) p.line(sky, 0.022, [0.32 + k * 0.05, -0.06 + k * 0.02], [0.35 + k * 0.07, 0.06 + k * 0.05]);
        });
      } else if (what === 1) {
        // The cat has come for the wool
        const mirror = own[4] < 0.5;
        pen.at(x + (mirror ? 0.02 : -0.12), floor, 0.95, (p) => {
          p.curve(wool, 0.026, [[-0.16, -0.02], [0.02, 0.05], [0.2, 0.02], [0.36, 0.07], [0.5, 0.0]]);
          p.at(0.02, 0, 1, (q) => cat(q, hues, fur, distinct(fur, [brown, white, ink], 40), Math.floor(own[5] * 3), own[6] < 0.35));
          p.at(-0.17, 0.01, 1, (q) => woolBall(q, wool, 0.09));
        }, 0, mirror);
      } else if (what === 2) {
        // Two who talk over the seam
        person(1, -0.28, 0.56, { ...STAND, hands: [[0.24, -0.62], [0.05, -0.4]], mood: 'laugh' }, pick(['none', 'cap', 'band'] as const, own[4]));
        pen.at(x + 0.14, floor, 1, (p) => {
          const wear: Wear = { ...wearOf(look, wearAt(row, col, 2), pale, shirts), hat: pick(['scarf', 'none', 'straw'] as const, own[5]) };
          p.at(0, 0, 0.56, (q) => drawPerson(q, wear, { ...STAND, hands: [[0.14, -0.4], [0.2, -0.44]], mood: 'smile' }), 0, true, 0.02);
        });
      } else if (what === 3) {
        // Pulls at a thread, which nobody should
        person(1, 0.02, 0.5, { ...WALK, hands: [[-0.3, -0.42], [-0.26, -0.5]], mood: 'puff' }, pick(['cap', 'none', 'band'] as const, own[4]), true);
        pen.curve(wool, 0.026, [[x - 0.12, floor - 0.22], [x - 0.25, floor - 0.1], [x - 0.33, floor - 0.2], [x - 0.42, floor - 0.02]]);
        pen.at(x + 0.32, floor, 0.8, (p) => cat(p, hues, fur, distinct(fur, [brown, white, ink], 40), Math.floor(own[5] * 3), false), 0, own[6] < 0.5);
      } else {
        // Knits a coat for the lamp
        person(1, 0.27, 0.56, { ...STAND, hands: [[0.3, -0.4], [0.28, -0.52]], mood: 'smile' }, pick(['none', 'scarf', 'straw'] as const, own[4]));
        pen.at(x - 0.22, floor, 1, (p) => {
          p.at(0, 0, 1, (q) => woolBall(q, wool, 0.1));
          p.at(-0.17, 0, 1, (q) => woolBall(q, ring(wools, own[2] * 9 + 3), 0.08));
        });
      }
    }
    ctx.restore();
  },
};
