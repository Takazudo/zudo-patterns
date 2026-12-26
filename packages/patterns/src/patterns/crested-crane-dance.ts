import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'craneSize', label: 'Crane Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'danceSteps', label: 'Dance Steps (calm to wild)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'meadow', label: 'Meadow (water, reeds and flowers)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const fract = (value: number) => value - Math.floor(value);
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
    if (pixel > 46) pen.clip(skirt, () => {
      const rows = cloth === 1 ? [0.03, 0.09, 0.15, 0.21] : [0.034];
      for (const up of rows) pen.stroke(trim, 0.022, (c) => {
        c.moveTo(x0, drop - up);
        c.quadraticCurveTo((x0 + x1) / 2, drop + 0.05 - up, x1, drop - up);
      });
      if (cloth === 2 || cloth === 4) for (let i = 0; i < 24; i++) {
        const [x, y] = [mix(x0, x1, ((i % 6) + (Math.floor(i / 6) % 2) * 0.5) / 5.5), drop - 0.09 - Math.floor(i / 6) * 0.055];
        if (cloth === 2) pen.disc(trim, x, y, 0.014);
        else pen.facet(trim, [x - 0.018, y], [x, y - 0.024], [x + 0.018, y], [x, y + 0.024]);
      }
    });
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
// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

// ── Cranes. One unit is about the height of a crane that stands. ─────────

interface Plumage {
  body: string;
  neck: string;
  /** The three fields of the wing, from the shoulder to the tips */
  fields: readonly [string, string, string];
  crown: string;
  cap: string;
  cheek: string;
  red: string;
  leg: string;
}

/** Direction of the front edge, the way the feathers fan out from it, how far they fan, and the length */
type Wing = readonly [angle: number, sweep: 1 | -1, spread: number, length: number];

interface Step {
  hip: Dot;
  /** Turn of the body; negative lifts the chest */
  tilt: number;
  /** From the chest to the head */
  neck: readonly Dot[];
  /** Direction of the beak */
  beak: number;
  feet: readonly [Dot, Dot];
  /** Which way the leg joints bend */
  bend?: readonly [number, number];
  /** The far wing and the near one. Without them the wings are folded. */
  wings?: readonly [Wing, Wing];
  /** A stick in the beak or in the air */
  stick?: Dot;
  /** How far the feet leave the ground, which the control for the dance scales */
  leap?: number;
}

const CALM: readonly Step[] = [
  { hip: [0, -0.47], tilt: -0.2, neck: [[0.14, -0.64], [0.23, -0.76], [0.17, -0.9], [0.22, -1.04]], beak: -0.35, feet: [[0.07, 0], [-0.03, 0]] },
  { hip: [0, -0.47], tilt: -0.1, neck: [[0.15, -0.6], [0.26, -0.72], [0.16, -0.86], [0.02, -0.9]], beak: 2.75, feet: [[0.07, 0], [-0.05, 0]] },
  { hip: [-0.02, -0.47], tilt: 0.16, neck: [[0.15, -0.54], [0.33, -0.56], [0.42, -0.4], [0.41, -0.2]], beak: 1.15, feet: [[0.1, 0], [-0.04, 0]], stick: [0.47, -0.08] },
  { hip: [0, -0.47], tilt: -0.24, neck: [[0.13, -0.65], [0.24, -0.78], [0.22, -0.94], [0.3, -1.03]], beak: 0.2, feet: [[0.16, -0.24], [0, 0]], bend: [-1, 1] },
];

const LIVELY: readonly Step[] = [
  // Up with both wings
  { hip: [0, -0.5], tilt: -0.55, neck: [[0.11, -0.72], [0.22, -0.84], [0.16, -0.98], [0.24, -1.1]], beak: -0.5, feet: [[0.05, -0.05], [-0.14, 0]], wings: [[-0.75, -1, 1.25, 0.66], [-2.05, -1, 1.5, 0.7]], leap: 0.34 },
  // A deep bow
  { hip: [-0.05, -0.47], tilt: 0.42, neck: [[0.12, -0.49], [0.3, -0.5], [0.41, -0.34], [0.4, -0.15]], beak: 1.3, feet: [[0.1, 0], [-0.08, 0]], wings: [[-1.25, -1, 1.2, 0.58], [-2.15, -1, 1.35, 0.68]] },
  // A stick goes up into the air
  { hip: [0, -0.47], tilt: -0.42, neck: [[0.12, -0.67], [0.22, -0.79], [0.2, -0.94], [0.27, -1.08]], beak: -1.1, feet: [[0.1, 0], [-0.05, 0]], wings: [[0.5, 1, 1.3, 0.5], [2.35, -1, 1.15, 0.56]], stick: [0.4, -1.36] },
  // A turn on one leg
  { hip: [0, -0.48], tilt: -0.3, neck: [[0.13, -0.66], [0.25, -0.76], [0.24, -0.92], [0.14, -1.02]], beak: 3.0, feet: [[0.24, -0.26], [0, 0]], bend: [-1, 1], wings: [[-0.28, 1, 1.2, 0.68], [-2.75, -1, 1.25, 0.72]] },
  // A run with the neck far out
  { hip: [-0.04, -0.46], tilt: 0.06, neck: [[0.15, -0.56], [0.28, -0.66], [0.42, -0.66], [0.52, -0.76]], beak: 0.05, feet: [[0.32, -0.02], [-0.34, -0.1]], wings: [[-1.35, -1, 1.15, 0.6], [-2.5, -1, 1.2, 0.72]], leap: 0.05 },
  // Landing, feet first
  { hip: [-0.04, -0.52], tilt: -0.72, neck: [[0.05, -0.75], [0.17, -0.88], [0.15, -1.02], [0.26, -1.1]], beak: 0.35, feet: [[0.33, -0.12], [0.26, 0]], bend: [1, 1], wings: [[-1.1, -1, 1.0, 0.7], [-1.85, -1, 1.5, 0.74]], leap: 0.22 },
  // Wings like a wide skirt
  { hip: [0, -0.36], tilt: -0.16, neck: [[0.14, -0.52], [0.27, -0.62], [0.24, -0.78], [0.33, -0.88]], beak: 0.3, feet: [[0.12, 0], [-0.05, 0]], wings: [[0.25, 1, 1.0, 0.5], [2.75, -1, 1.1, 0.58]] },
  // A leap that looks back
  { hip: [0, -0.5], tilt: -0.1, neck: [[0.14, -0.62], [0.27, -0.72], [0.22, -0.88], [0.06, -0.93]], beak: 2.7, feet: [[0.2, -0.16], [-0.3, -0.05]], wings: [[-0.95, -1, 1.1, 0.64], [-2.35, -1, 1.4, 0.7]], leap: 0.26 },
];

/** An open wing. Its front edge points along +x and the feathers fan out towards +y. */
function openWing(pen: Pen, { fields }: Plumage, spread: number, shade: number) {
  const { look } = pen;
  const [cover, band, tip] = fields.map((color) => lerpColor(color, look.ink, shade));
  const count = 9;
  const feather = (color: string, from: number, reach: (t: number) => number, wide: number) => {
    for (let i = count - 1; i >= 0; i--) {
      const t = i / (count - 1);
      const angle = 0.04 + t * spread;
      const end = reach(t);
      pen.limb(color, [polar(from, angle), polar(end * 0.72, angle + 0.02), polar(end, angle + 0.05)], [wide * 0.6, wide, wide * 0.55]);
    }
  };
  feather(tip, 0.2, (t) => 1 - t * 0.42, 0.075);
  feather(band, 0.12, (t) => 0.68 - t * 0.24, 0.07);
  feather(cover, 0.02, (t) => 0.44 - t * 0.14, 0.065);
  pen.limb(cover, [[0, 0], [0.28, -0.02], [0.52, 0.0]], [0.075, 0.06, 0.025]);
}

function foldedWing(pen: Pen, { fields }: Plumage) {
  const [cover, band, tip] = fields;
  for (const [k, drop] of [[0, 0.1], [1, 0.05], [2, 0]]) pen.limb(tip, [[-0.1, 0.02], [-0.24, 0.04 + drop * 0.6], [-0.33 + k * 0.02, 0.08 + drop]], [0.045, 0.035, 0.012]);
  pen.blob(band, [[0.1, -0.05], [-0.06, -0.085], [-0.22, -0.02], [-0.27, 0.045], [-0.12, 0.085], [0.06, 0.06]]);
  pen.blob(cover, [[0.13, -0.03], [0, -0.085], [-0.13, -0.05], [-0.15, 0.015], [0, 0.055], [0.1, 0.04]]);
}

/** Head with a radius of one, the beak points to the right */
function craneHead(pen: Pen, { cap, cheek, red, crown }: Plumage, mood: 'keen' | 'shut' | 'dizzy') {
  const { look } = pen;
  const rays = 13;
  pen.form(lerpColor(crown, look.ink, 0.22), (c) => {
    c.moveTo(-0.2, -0.4);
    c.arc(-0.35, -0.55, 2.35, -Math.PI * 0.98, -Math.PI * 0.4);
    c.closePath();
  }, 0);
  for (let i = 0; i < rays; i++) {
    const angle = -Math.PI * (1.02 - (i / (rays - 1)) * 0.68);
    const [x, y] = polar(2.95 - Math.abs(i - rays / 2) * 0.05, angle, -0.35, -0.55);
    pen.line(crown, 0.17, [-0.35, -0.55], [x, y]);
    pen.disc(crown, x, y, 0.2);
  }
  pen.poly(lerpColor(cap, look.pale, 0.34), [[0.7, -0.42], [2.35, 0.2], [0.7, 0.42]]);
  pen.blob(red, [[0.35, 0.65], [0.62, 1.1], [0.3, 1.65], [0.0, 1.1]]);
  pen.blob(cap, [[-1, 0.1], [-0.8, -0.8], [0.05, -1.12], [0.8, -0.78], [1.02, -0.1], [0.75, 0.62], [0, 0.92], [-0.75, 0.75]]);
  pen.blob(cheek, [[-0.88, 0.12], [-0.42, -0.42], [0.15, -0.12], [0.1, 0.46], [-0.42, 0.66]], 0);
  pen.blob(red, [[-0.8, -0.18], [-0.42, -0.52], [0.05, -0.3], [-0.3, -0.12]], 0);
  if (mood === 'shut') pen.arc(cheek, 0.16, 0.42, -0.32, 0.2, Math.PI * 1.1, Math.PI * 1.9);
  else {
    pen.disc(lerpColor(crown, look.pale, 0.55), 0.42, -0.3, 0.26);
    pen.disc(look.ink, mood === 'dizzy' ? 0.34 : 0.48, mood === 'dizzy' ? -0.42 : -0.3, 0.14);
  }
}

function headOn(pen: Pen, coat: Plumage, [x, y]: Dot, beak: number, size: number, mood: 'keen' | 'shut' | 'dizzy') {
  const left = Math.cos(beak) < 0;
  pen.at(x, y, size, (head) => craneHead(head, coat, mood), left ? beak - Math.PI : beak, left, 0.14);
}

function stick(pen: Pen, color: string, x: number, y: number, turn: number) {
  pen.at(x, y, 1, (s) => {
    s.limb(color, [[-0.17, 0.015], [0, -0.012], [0.17, 0.012]], [0.011, 0.016, 0.01]);
    s.limb(color, [[0.04, -0.01], [0.1, -0.06]], [0.01, 0.006]);
  }, turn);
}

function crane(pen: Pen, coat: Plumage, step: Step, wild: number, wood: string) {
  const { look } = pen;
  const lift = (step.leap ?? 0) * wild;
  pen.at(0, -lift, 1, (p) => {
    const { hip, tilt, neck, feet, bend = [1, 1], wings, beak } = step;
    const shoulder: Dot = [hip[0] + Math.cos(tilt) * 0.05 + Math.sin(tilt) * 0.12, hip[1] + Math.sin(tilt) * 0.05 - Math.cos(tilt) * 0.12];
    const leg = (i: 0 | 1) => {
      const start: Dot = [hip[0] + (i ? -0.02 : 0.05), hip[1] + 0.02];
      // Legs hang down a little further when a crane is high up
      const foot: Dot = lift > 0.1 ? [feet[i][0], feet[i][1] + 0.05] : feet[i];
      const joint = elbow(start, foot, 0.25, 0.25, bend[i]);
      const color = i ? coat.leg : lerpColor(coat.leg, look.ink, 0.3);
      p.limb(color, [start, joint], [0.036, 0.017]);
      p.limb(color, [joint, foot], [0.018, 0.014]);
      const down = lift > 0.1 ? 0.9 : 0;
      for (const a of [-0.12, 0.3, 2.9]) p.limb(color, [foot, polar(a > 2 ? 0.05 : 0.085, a + down, ...foot)], [0.013, 0.007]);
    };
    const wing = (which: 0 | 1) => {
      if (!wings) return;
      const [angle, sweep, spread, length] = wings[which];
      p.ctx.save();
      p.ctx.translate(shoulder[0] + (which ? -0.02 : 0.05), shoulder[1]);
      p.ctx.rotate(angle);
      p.ctx.scale(length, length * sweep);
      openWing(new Pen(p.ctx, look, p.pixel * length, p.rim / length), coat, spread, which ? 0 : 0.2);
      p.ctx.restore();
    };
    wing(0);
    leg(0);
    // Tail, body and neck are one shape
    const at = (x: number, y: number): Dot => [hip[0] + x * Math.cos(tilt) - y * Math.sin(tilt), hip[1] + x * Math.sin(tilt) + y * Math.cos(tilt)];
    for (const [k, y] of [[0, -0.02], [1, 0.03], [2, 0.08]]) p.limb(k === 1 ? coat.fields[1] : coat.fields[2], [at(-0.1, -0.08), at(-0.27 + k * 0.02, y - 0.03)], [0.05, 0.022]);
    leg(1);
    p.limb(coat.neck, neck, [0.062, 0.044, 0.034, 0.03]);
    p.blob(coat.body, [at(0.2, -0.13), at(0.08, -0.205), at(-0.1, -0.17), at(-0.2, -0.07), at(-0.06, 0.035), at(0.11, 0.02)]);
    for (const [x, y] of [[0.13, -0.05], [0.07, -0.01], [0.15, -0.1]]) p.limb(lerpColor(coat.neck, look.pale, 0.35), [at(x, y - 0.04), at(x - 0.05, y + 0.03)], [0.012, 0.004], 0);
    headOn(p, coat, neck[neck.length - 1], beak, 0.058, step.tilt > 0.3 ? 'shut' : 'keen');
    if (wings) wing(1);
    else p.at(shoulder[0] - 0.02, shoulder[1] + 0.03, 1, (w) => foldedWing(w, coat), tilt);
    if (step.stick) stick(p, wood, step.stick[0], step.stick[1] - lift * 0.3, step.stick[1] < -1 ? -0.7 : 0.1);
  });
}

/** The young one has fallen over its own legs */
function fallenChick(pen: Pen, coat: Plumage) {
  const { look } = pen;
  const fluff = lerpColor(coat.crown, look.pale, 0.45);
  const leg = lerpColor(coat.leg, look.pale, 0.12);
  pen.limb(lerpColor(leg, look.ink, 0.25), [[0.06, -0.12], [0.3, -0.3], [0.14, -0.46]], [0.026, 0.017, 0.012]);
  pen.limb(leg, [[0.0, -0.12], [0.1, -0.38], [0.34, -0.42]], [0.028, 0.017, 0.012]);
  for (const a of [-1.3, -0.6, 0.2]) {
    pen.limb(leg, [[0.34, -0.42], polar(0.07, a, 0.34, -0.42)], [0.011, 0.006]);
    pen.limb(lerpColor(leg, look.ink, 0.25), [[0.14, -0.46], polar(0.07, a - 0.9, 0.14, -0.46)], [0.011, 0.006]);
  }
  pen.limb(fluff, [[-0.1, -0.13], [-0.27, -0.17], [-0.23, -0.31], [-0.31, -0.42]], [0.05, 0.032, 0.026, 0.024]);
  pen.blob(fluff, [[0.17, -0.1], [0.08, -0.22], [-0.08, -0.23], [-0.2, -0.13], [-0.15, -0.01], [0.1, 0]]);
  for (const s of [0, 1]) pen.limb(lerpColor(fluff, coat.body, 0.5), [[-0.04, -0.14], [0.06, -0.09 + s * 0.05], [0.14, -0.02 + s * 0.02]], [0.045, 0.04, 0.015]);
  headOn(pen, { ...coat, cap: lerpColor(coat.cap, fluff, 0.4) }, [-0.31, -0.44], 2.9, 0.056, 'dizzy');
  for (const [i, a] of [-2.3, -1.6, -0.9].entries()) pen.disc(coat.crown, ...polar(0.22, a, -0.28, -0.52), 0.012 + (i % 2) * 0.005);
}

/** Nobody asked the goat, and it dances on its hind legs */
function goat(pen: Pen, color: string, patch: string, accent: string) {
  const { look } = pen;
  const far = lerpColor(color, look.ink, 0.22);
  const horn = lerpColor(look.ink, look.pale, 0.4);
  const leg = (tone: string, points: readonly Dot[]) => {
    pen.limb(tone, points, [0.045, 0.028, 0.02]);
    const [x, y] = points[2];
    pen.limb(look.ink, [between(points[1], points[2], 0.86), [x, y]], [0.022, 0.025]);
  };
  leg(far, [[0.02, -0.24], [0.14, -0.14], [0.12, 0]]);
  leg(far, [[0.12, -0.46], [0.26, -0.56], [0.36, -0.46]]);
  pen.limb(patch, [[-0.13, -0.2], [-0.2, -0.27], [-0.18, -0.34]], [0.03, 0.028, 0.01]);
  const body: Dot[] = [[-0.13, -0.16], [-0.12, -0.34], [0, -0.5], [0.12, -0.62], [0.22, -0.56], [0.2, -0.4], [0.12, -0.22], [0, -0.13]];
  pen.blob(color, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.disc(patch, -0.06, -0.38, 0.11, 0.09, 0.6);
    pen.disc(patch, 0.16, -0.32, 0.07, 0.06);
  });
  leg(color, [[-0.05, -0.22], [-0.14, -0.11], [-0.08, 0]]);
  leg(color, [[0.16, -0.5], [0.3, -0.42], [0.42, -0.52]]);
  pen.limb(color, [[0.13, -0.56], [0.17, -0.72]], [0.075, 0.05]);
  pen.limb(accent, [[0.09, -0.62], [0.21, -0.63]], [0.014, 0.014]);
  pen.ball(lerpColor(accent, look.pale, 0.4), 0.18, -0.6, 0.022);
  for (const s of [0, 1]) pen.limb(horn, [[0.15 + s * 0.03, -0.78], [0.1 + s * 0.03, -0.89], [0.0 + s * 0.03, -0.92]], [0.02, 0.016, 0.005]);
  pen.blob(patch, [[0.13, -0.76], [0.02, -0.74], [0.0, -0.7], [0.1, -0.7]]);
  pen.blob(color, [[0.12, -0.72], [0.17, -0.81], [0.26, -0.79], [0.36, -0.71], [0.37, -0.66], [0.28, -0.64], [0.17, -0.65]]);
  pen.limb(patch, [[0.29, -0.65], [0.29, -0.55]], [0.022, 0.004]);
  pen.arc(look.ink, 0.012, 0.22, -0.735, 0.017, Math.PI * 1.1, Math.PI * 1.9);
  pen.line(look.ink, 0.01, [0.35, -0.67], [0.3, -0.675]);
}

// ── The children, and what they do for each step ─────────

const COPIES = {
  flap: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.3, -0.98], [0.3, -0.98]], feet: [[-0.13, 0], [0.12, 0]], face: 0, mood: 'laugh' },
  leap: { hip: [0, -0.62], neck: [0.03, -0.94], hands: [[-0.28, -1.16], [0.32, -1.14]], feet: [[-0.2, -0.24], [0.14, -0.2]], face: 0, mood: 'laugh', point: true },
  bow: { hip: [-0.1, -0.46], neck: [0.2, -0.55], hands: [[-0.06, -0.92], [-0.18, -0.84]], feet: [[-0.1, 0], [0.02, 0]], arms: [-1, -1], nod: 0.2, mood: 'shut' },
  toss: { hip: [0, -0.46], neck: [-0.02, -0.78], hands: [[-0.2, -0.56], [0.2, -1.08]], feet: [[-0.1, 0], [0.09, 0]], face: 0, nod: 0.1, mood: 'open' },
  turn: { hip: [0, -0.48], neck: [0, -0.8], hands: [[-0.34, -0.76], [0.34, -0.8]], feet: [[-0.01, 0], [0.13, -0.22]], legs: [1, -1], face: 0, mood: 'smile' },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.26, -0.86], [0.36, -0.86]], feet: [[-0.28, -0.12], [0.2, 0]], mood: 'laugh' },
  fallen: { hip: [0, -0.08], neck: [-0.1, -0.38], hands: [[-0.26, -0.1], [0.08, -0.22]], feet: [[0.3, -0.24], [0.36, -0.02]], arms: [-1, 1], legs: [-1, -1], mood: 'open' },
  still: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.12, -0.46], [0.12, -0.46]], feet: [[-0.06, 0], [0.06, 0]], face: 0, mood: 'smile' },
} satisfies Record<string, Pose>;
type Copy = keyof typeof COPIES;
const CALM_COPIES: readonly Copy[] = ['still', 'still', 'bow', 'turn'];
const LIVELY_COPIES: readonly Copy[] = ['flap', 'bow', 'toss', 'turn', 'run', 'leap', 'flap', 'leap'];

// ── The meadow ─────────

/** Ornament of a printed cloth on the hills, in one tone */
function printedCloth(pen: Pen, color: string, kind: number, [x0, y0, x1, y1]: Area) {
  const step = Math.max(0.15, 9 / pen.pixel);
  const { ctx } = pen;
  for (let j = Math.floor(y0 / step); j * step < y1; j++) for (let i = Math.floor(x0 / step); i * step < x1; i++) {
    const [x, y] = [(i + (wrap(j, 2) ? 0.5 : 0)) * step, j * step];
    if (kind === 0) {
      pen.disc(color, x, y, step * 0.13);
      for (let k = 0; k < 6; k++) pen.disc(color, ...polar(step * 0.29, (k / 6) * TAU, x, y), step * 0.055);
    } else if (kind === 1) pen.line(color, step * 0.13, [x - step * 0.36, y + step * 0.16], [x, y - step * 0.16], [x + step * 0.36, y + step * 0.16]);
    else if (kind === 2) for (const s of [-1, 1]) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(x, y + step * 0.3);
      ctx.quadraticCurveTo(x + s * step * 0.34, y + step * 0.05, x + s * step * 0.12, y - step * 0.32);
      ctx.quadraticCurveTo(x + s * step * 0.02, y - step * 0.05, x, y + step * 0.3);
      ctx.fill();
    } else for (const r of [0.14, 0.3]) pen.arc(color, step * 0.075, x, y + step * 0.18, step * r, Math.PI, TAU);
  }
}

// scheme-mode: semantic — bg tints the sky, foregrounds for hills, feathers and cloth
export const crestedCraneDance: PatternGenerator = {
  name: 'crested-crane-dance',
  displayName: 'Crested Crane Dance',
  description:
    'Crowned cranes dance on a wet meadow: they bow, leap with open wings and throw a stick, a young one has tangled its legs, a goat joins in unasked, and a row of children copies every step.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const craneSize = getParam(options, paramDefs, 'craneSize');
    const danceSteps = getParam(options, paramDefs, 'danceSteps');
    const meadow = getParam(options, paramDefs, 'meadow');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.5, 62);
    const [slideX, slideY, firstStep, firstHue, strideRoll] = rolls(forkRand(rand), 5);
    const stride = pick([1, 3, 5, 7], strideRoll);
    const craneAt = forkPlaces(rand);
    const childAt = forkPlaces(rand);
    const plantAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const reach = halfX + 0.1;
    const [across, down] = [0.98, 1.62];
    const [offX, offY] = [(slideX - 0.5) * across, 0.56 + (slideY - 0.5) * 0.16];

    const red = near(look, 6, 0.42);
    const gold = near(look, 44, 0.8);
    const slate = near(look, 214, 0.42);
    const coat: Plumage = {
      body: lerpColor(slate, pale, single ? 0.24 : 0.12),
      neck: lerpColor(lerpColor(slate, pale, 0.4), ink, 0.05),
      fields: [lerpColor(pale, gold, 0.1), gold, lerpColor(red, ink, 0.38)],
      crown: single ? lerpColor(gold, pale, 0.4) : lerpColor(gold, near(look, 48, 0.86), 0.5),
      cap: lerpColor(ink, slate, night ? 0.3 : 0.12),
      cheek: pale,
      red,
      leg: night ? lerpColor(slate, pale, 0.34) : lerpColor(ink, slate, 0.3),
    };
    const hues = single ? [look.brights[0], look.brights[1]] : [near(look, 135, 0.5), near(look, 38, 0.66), near(look, 165, 0.5), near(look, 20, 0.55)];
    const cloths = single ? look.brights : look.brights.map((color) => toned(look, color, night ? 0.6 : 0.48));

    /** Height of the ground, which rolls a little */
    const groundAt = (row: number, x: number) => offY + row * down + Math.sin(x * 1.35 + row * 2.4) * 0.055 + Math.sin(x * 0.6 + row) * 0.05;

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const base = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const hue = hues[wrap(row + Math.floor(firstHue * hues.length), hues.length)];
      const nextHue = hues[wrap(row + 1 + Math.floor(firstHue * hues.length), hues.length)];
      const sky = night ? toned(look, lerpColor(bg, nextHue, 0.4), 0.14) : lerpColor(bg, nextHue, single ? 0.12 : 0.24);
      const hillTone = (level: number) => (night ? toned(look, lerpColor(bg, hue, 0.6), 0.17 + level * 0.15) : lerpColor(bg, hue, (single ? 0.2 : 0.4) + level * (single ? 0.24 : 0.4)));
      const grass = hillTone(0.72);
      const top = base + 0.34 - down;
      pen.flat(sky, -reach, top, reach * 2, down);

      // A sun with rays stands behind every third place, and hills in printed cloth in front of it
      const [sunX, sunR] = [shift + (wrap(row, 2) ? -0.2 : 0.35) * across, 0.42];
      const sunTone = night ? toned(look, lerpColor(bg, gold, 0.75), 0.42) : lerpColor(sky, gold, 0.6);
      for (const x of [sunX - across * 3, sunX, sunX + across * 3]) {
        if (Math.abs(x) > reach + 1) continue;
        pen.disc(lerpColor(sky, sunTone, 0.35), x, base - 0.62, sunR * 1.36);
        pen.disc(lerpColor(sky, sunTone, 0.65), x, base - 0.62, sunR * 1.16);
        pen.disc(sunTone, x, base - 0.62, sunR);
      }
      // A flock far away
      for (let i = Math.floor((-halfX - shift) / 0.8) - 1; i * 0.8 + shift < halfX + 1; i++) {
        const [fx, fy, there] = rolls(plantAt(row, i, 5), 3);
        if (there > 0.5) continue;
        const [x, y] = [shift + (i + fx * 0.6) * 0.8, top + 0.1 + fy * 0.2];
        for (const [dx, dy] of [[0, 0], [0.09, 0.035], [0.19, 0.02]]) pen.curve(lerpColor(sky, ink, night ? 0 : 0.55) === sky ? pale : lerpColor(sky, night ? pale : ink, 0.55), 0.013, [[x + dx - 0.045, y + dy - 0.022], [x + dx - 0.015, y + dy - 0.012], [x + dx, y + dy + 0.008], [x + dx + 0.015, y + dy - 0.012], [x + dx + 0.045, y + dy - 0.022]]);
      }
      for (const [k, wide, tall, tone] of [[0, 1.7, 0.4, 0.05], [1, 1.25, 0.25, 0.36]] as const) {
        const color = hillTone(tone);
        const from = Math.floor((-halfX - shift) / wide) - 1;
        for (let i = from; i * wide + shift < halfX + wide; i++) {
          const [lean, high] = rolls(plantAt(row, i, 6 + k), 2);
          const [x, rx, ry] = [shift + (i + lean * 0.3) * wide, wide * 0.72, tall * (0.8 + high * 0.4)];
          const hill = (c: Ctx) => {
            c.ellipse(x, base - 0.1, rx, ry, 0, Math.PI, TAU);
            c.lineTo(x + rx, base + 0.1);
            c.lineTo(x - rx, base + 0.1);
          };
          pen.form(color, hill, 0);
          if (pen.pixel > 44) pen.clip(hill, () => printedCloth(pen, lerpColor(color, k ? pale : hue, night ? 0.14 : 0.24), wrap(i + k + row, 4), [x - rx, base - 0.1 - ry, x + rx, base - 0.05]));
        }
      }
      // The wet meadow
      const lawn = (c: Ctx, dy: number) => {
        c.moveTo(-reach, base + 0.8);
        for (let x = -reach; x <= reach + 0.12; x += 0.12) c.lineTo(x, groundAt(row, x) - 0.13 + dy);
        c.lineTo(reach + 0.12, base + 0.8);
        c.closePath();
      };
      pen.form(grass, (c) => lawn(c, 0), 0);
      const water = night ? toned(look, near(look, 205, 0.4), 0.36) : lerpColor(near(look, 205, 0.6), pale, single ? 0.5 : 0.38);
      const blade = lerpColor(grass, ink, night ? 0.45 : 0.3);
      const bright = lerpColor(grass, pale, night ? 0.24 : 0.4);
      for (let i = Math.floor((-halfX - shift) / 0.62) - 1; i * 0.62 + shift < halfX + 1; i++) {
        const [px, py, wide, there] = rolls(plantAt(row, i, 1), 4);
        if (there > meadow) continue;
        const [x, w] = [shift + (i + px * 0.5) * 0.62, 0.2 + wide * 0.16];
        const y = groundAt(row, x) + 0.0 + py * 0.24;
        pen.disc(blade, x, y + 0.012, w * 1.06, w * 0.22);
        pen.disc(water, x, y, w, w * 0.19);
        for (const [dx, dy, r] of [[-0.3, -0.03, 0.34], [0.32, 0.05, 0.24]]) pen.stroke(lerpColor(water, pale, 0.65), 0.011, (c) => c.ellipse(x + dx * w, y + dy * w, w * r, w * r * 0.17, 0, 0, TAU));
      }
      // Tufts, reeds and flowers at the back
      const plant = (x: number, y: number, tall: number, kind: number, tint: string) => {
        if (kind < 0.42) for (const a of [-0.5, -0.2, 0.12, 0.42]) pen.limb(a < 0 ? blade : bright, [[x, y], [x + a * tall * 0.3, y - tall * 0.6], [x + a * tall, y - tall]], [0.014, 0.01, 0.002], 0);
        else if (kind < 0.7) for (const [dx, high] of [[-0.05, 0.9], [0.01, 1.35], [0.06, 1.1]]) {
          pen.line(blade, 0.013, [x + dx * 0.4, y], [x + dx, y - tall * high]);
          pen.limb(lerpColor(red, ink, 0.45), [[x + dx * 0.96, y - tall * high * 0.8], [x + dx, y - tall * high]], [0.018, 0.016], 0);
        } else {
          pen.line(blade, 0.012, [x, y], [x, y - tall * 0.7]);
          for (let k = 0; k < 5; k++) pen.disc(tint, ...polar(0.034, (k / 5) * TAU - Math.PI / 2, x, y - tall * 0.7), 0.024);
          pen.disc(gold, x, y - tall * 0.7, 0.019);
        }
      };
      for (let i = Math.floor((-halfX - shift) / 0.27) - 1; i * 0.27 + shift < halfX + 0.5; i++) {
        const [px, py, tall, there, kind, tint] = rolls(plantAt(row, i, 2), 6);
        if (there > meadow) continue;
        const x = shift + (i + px) * 0.27;
        plant(x, groundAt(row, x) - 0.06 + py * 0.06, 0.13 + tall * 0.12, kind, pick(cloths, tint));
      }

      // The woven border between two rows
      const hem = base + 0.34;
      const [hemDark, hemLight] = [lerpColor(red, ink, 0.45), lerpColor(gold, pale, 0.15)];
      pen.flat(hemDark, -reach, hem - 0.09, reach * 2, 0.1);
      for (let i = Math.floor((-halfX - shift) / 0.12) - 1; i * 0.12 + shift < halfX + 0.1; i++) {
        const x = shift + i * 0.12;
        pen.facet(wrap(i, 3) ? hemLight : pick(cloths, fract(row * 0.37 + 0.2)), [x, hem - 0.075], [x + 0.054, hem - 0.04], [x, hem - 0.005], [x - 0.054, hem - 0.04]);
        pen.disc(hemDark, x, hem - 0.04, 0.012);
      }

      // Cranes in two rows: those behind stand higher and are a little smaller
      const from = Math.floor((-halfX - 1.1 - shift) / across);
      const to = Math.ceil((halfX + 1.1 - shift) / across);
      const stepOf = (col: number) => {
        const [lively, , , tie] = rolls(craneAt(row, col), 4);
        const serial = wrap(col * stride + row * 3 + Math.floor(firstStep * 8), 8);
        return lively < danceSteps ? { step: LIVELY[serial], copy: LIVELY_COPIES[serial] } : { step: CALM[Math.floor(tie * 4)], copy: CALM_COPIES[Math.floor(tie * 4)] };
      };
      const special = (col: number) => wrap(col + row * 2 + Math.floor(firstStep * 5), 5);
      for (const back of [true, false]) for (let col = from; col <= to; col++) {
        if ((wrap(col, 2) === 1) !== back) continue;
        const [, jitter, flip, , size] = rolls(craneAt(row, col), 5);
        const x = shift + (col + (jitter - 0.5) * 0.16) * across;
        const y = groundAt(row, x) + (back ? -0.03 : 0.09);
        const scale = craneSize * (back ? 0.94 : 1.04) * (0.96 + size * 0.08);
        const { step } = stepOf(col);
        const own = back ? { ...coat, body: lerpColor(coat.body, sky, 0.1), fields: coat.fields.map((color) => lerpColor(color, sky, 0.06)) as [string, string, string] } : coat;
        pen.disc(withAlpha(blade, 0.6), x, y + 0.01, 0.24 * scale, 0.032);
        pen.at(x, y, scale, (p) => crane(p, own, step, 0.45 + danceSteps * 0.55, lerpColor(near(look, 28, 0.4), ink, 0.2)), 0, flip < 0.5);
      }

      // In front the children, and now and then the young crane and the goat
      const gap = across / 2;
      for (let col = from; col <= to; col++) for (const half of [0, 1]) {
        const x = shift + (col + 0.24 + half * 0.5) * across;
        const y = groundAt(row, x) + 0.2 + half * 0.03;
        const own = childAt(row, col, half);
        const [flip, girl, tint] = rolls(own, 3);
        if (half === 1 && special(col) === 1) {
          pen.disc(withAlpha(blade, 0.6), x, y + 0.04, 0.22, 0.026);
          pen.at(x, y + 0.05, 0.86 * craneSize, (p) => fallenChick(p, coat), 0, flip < 0.5);
          continue;
        }
        if (half === 1 && special(col) === 3) {
          pen.disc(withAlpha(blade, 0.6), x, y + 0.04, 0.17, 0.024);
          pen.at(x, y + 0.04, 0.66, (p) => goat(p, lerpColor(pale, gold, 0.12), lerpColor(near(look, 24, 0.4), ink, 0.15), red), 0, flip < 0.5);
          continue;
        }
        const wear = wearOf(look, own, grass, cloths);
        wear.child = true;
        // Nobody here is old enough for grey hair
        wear.hair = distinct(wear.skin, [pick(look.hairs, fract(tint * 5)), ...look.hairs, ink], 60);
        wear.legs = girl < 0.6 ? 'skirt' : 'shorts';
        wear.cloth = 1 + Math.floor(tint * 4);
        wear.sleeve = 0.45;
        wear.style = [2, 4, 5, 4, 2, 0][Math.floor(girl * 6)];
        const copy: Copy = half === 0 && special(col) === 1 ? 'fallen' : stepOf(col + half).copy;
        const lift = copy === 'leap' ? 0.4 + danceSteps * 0.6 : 1;
        pen.disc(withAlpha(blade, 0.6), x, y + 0.008, 0.085, 0.016);
        pen.at(x, y, 0.36, (p) => {
          drawPerson(p, wear, copy === 'leap' ? { ...COPIES.leap, hip: [0, -0.46 - 0.16 * lift], neck: [0.03, -0.78 - 0.16 * lift] } : COPIES[copy], copy === 'toss' ? { held: [null, (h) => stick(h, lerpColor(near(look, 28, 0.4), ink, 0.2), 0.05, -0.22, -0.6)] } : {});
        }, 0, flip < 0.5, 0.034);
        if (tint < meadow * 0.8) plant(x + gap * 0.5, y + 0.05, 0.12, fract(tint * 7), pick(cloths, girl));
      }
    }
    ctx.restore();
  },
};
