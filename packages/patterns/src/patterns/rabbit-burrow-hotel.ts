import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tunnelTurns', label: 'Tunnel Turns', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'roomShare', label: 'Room Share', min: 0.2, max: 0.7, step: 0.05, defaultValue: 0.45 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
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
/** Half the height of a tunnel; a tile of the plan is one unit wide */
const HALF = 0.175;

// ── Guests ─────────

interface Rabbit {
  fur: Fur;
  wear: Wear;
}
function rabbitOf(look: Look, hues: Hues, coats: readonly string[], rand: Rand, behind: string): Rabbit {
  const wear = wearOf(look, rand, behind, brightsOf(hues));
  const base = distinct(behind, [pick(coats, rand()), ...coats], 60);
  return {
    fur: { base, light: lerpColor(base, hues.white, 0.62), pink: hues.rose, line: hues.line, white: hues.white },
    wear: { ...wear, skin: base, child: true, shoe: base, top: distinct(base, [wear.top, hues.red, hues.white], 80), low: distinct(base, [wear.low, hues.blue, hues.white], 80) },
  };
}
const hop = (pen: Pen, { fur, wear }: Rabbit, pose: Pose, extra: Extras = {}) => drawPerson(pen, wear, pose, { ...extra, mask: (head) => beastHead(head, 'rabbit', fur, pose.face === 0 ? 0 : 1, pose.mood) });

const WALK: Pose = { hip: [0, -0.42], neck: [0.03, -0.72], hands: [[-0.16, -0.42], [0.18, -0.4]], feet: [[-0.16, -0.02], [0.14, 0]], mood: 'smile' };
const STAND: Pose = { hip: [0, -0.42], neck: [0, -0.72], hands: [[-0.2, -0.5], [0.24, -0.86]], feet: [[-0.07, 0], [0.07, 0]], face: 0, arms: [1, 1] };

/** Hangs from the hand at (0, 0) */
function suitcase(pen: Pen, color: string, band: string, metal: string) {
  pen.stroke(metal, 0.022, (c) => c.arc(0, 0.045, 0.04, Math.PI, TAU));
  pen.box(color, -0.13, 0.045, 0.26, 0.19, 0.03);
  for (const x of [-0.08, 0.05]) pen.flat(band, x, 0.05, 0.03, 0.18);
}
function carrot(pen: Pen, hues: Hues) {
  for (const [x, y] of [[-0.3, -0.75], [0, -0.95], [0.3, -0.75]]) pen.limb(hues.leaf, [[0, -0.36], [x * 0.6, (y - 0.4) / 2], [x, y]], [0.06, 0.12, 0.03]);
  pen.form(hues.orange, (c) => {
    c.moveTo(-0.28, -0.36);
    c.bezierCurveTo(-0.2, -0.56, 0.2, -0.56, 0.28, -0.36);
    c.bezierCurveTo(0.26, 0.1, 0.1, 0.5, 0, 0.8);
    c.bezierCurveTo(-0.1, 0.5, -0.26, 0.1, -0.28, -0.36);
  });
  for (const [x, y] of [[-0.24, -0.2], [0.1, 0.02], [-0.14, 0.24]]) pen.line(deep(pen.look, hues.orange, 0.34), 0.05, [x, y], [x + 0.14, y + 0.02]);
}

/** Bold signs instead of numbers */
function sign(pen: Pen, kind: number, color: string, hues: Hues) {
  if (kind === 0) pen.at(0, -0.02, 0.5, (p) => carrot(p, hues));
  else if (kind === 1) pen.form(color, (c) => {
    c.arc(0, 0, 0.4, 0.7, TAU - 0.7);
    c.arc(0.2, 0, 0.3, TAU - 1.1, 1.1, true);
    c.closePath();
  }, 0);
  else if (kind === 2) pen.facet(color, ...Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.2 : 0.46, i * 0.628 - Math.PI / 2)));
  else if (kind === 3) for (let i = 0; i < 4; i++) pen.disc(color, ...polar(0.2, i * 1.571 + 0.785), 0.2);
  else if (kind === 4) for (const y of [-0.22, 0.06, 0.34]) pen.line(color, 0.13, [-0.3, y], [0, y - 0.18], [0.3, y]);
  else pen.disc(color, 0, 0, 0.32);
}
/** Stands on y = 0, 0.3 high */
function door(pen: Pen, hues: Hues, color: string, mark: string, kind: number) {
  const arch = (w: number, h: number): Trace => (c) => {
    c.moveTo(-w, 0);
    c.lineTo(-w, -h + w);
    c.arc(0, -h + w, w, Math.PI, TAU);
    c.lineTo(w, 0);
    c.closePath();
  };
  pen.form(hues.gold, arch(0.108, 0.3));
  pen.form(color, arch(0.086, 0.274));
  pen.at(0, -0.17, 0.12, (p) => sign(p, kind, mark, hues), 0, false, 0.05);
  pen.disc(hues.gold, 0.06, -0.09, 0.013);
}

// ── Rooms: round, floor at y = 0.24 ─────────

type Guest = (k: number) => Rabbit;
type Room = (pen: Pen, hues: Hues, guest: Guest, cloth: readonly [string, string], own: readonly number[]) => void;
const FLOOR = 0.24;

const ROOMS: readonly Room[] = [
  // Asleep, both ears on the pillow
  (p, h, guest, [a, b]) => {
    const { fur } = guest(0);
    p.box(h.brown, -0.37, -0.1, 0.05, 0.34, 0.02);
    p.box(h.brown, 0.3, 0.02, 0.05, 0.22, 0.02);
    p.box(h.white, -0.34, 0.09, 0.66, 0.1, 0.03);
    p.box(h.white, -0.33, -0.02, 0.2, 0.13, 0.05);
    p.at(-0.17, 0.0, 0.1, (q) => beastHead(q, 'rabbit', fur, 0, 'sleep'), -0.35, false, 0.1);
    const quilt: Trace = (c) => {
      c.moveTo(-0.1, 0.2);
      c.bezierCurveTo(-0.12, -0.06, 0.02, -0.06, 0.1, -0.03);
      c.bezierCurveTo(0.24, -0.02, 0.32, 0.02, 0.32, 0.2);
      c.closePath();
    };
    p.form(a, quilt);
    p.clip(quilt, () => weave(p, 5, [b, h.white], [-0.12, -0.06, 0.34, 0.2], 0.11));
    p.ball(guest(1).fur.base, 0.23, 0, 0.035, 0.05);
  },
  // In the bath
  (p, h, guest, [a, b]) => {
    p.at(-0.03, 0.27, 0.46, (q) => hop(q, guest(0), { ...STAND, hands: [[-0.24, -0.76], [0.26, -0.98]], mood: 'laugh' }), 0, false, 0.024);
    p.line(h.grey, 0.02, [0.3, 0.1], [0.3, -0.22], [0.2, -0.22]);
    for (const x of [0.16, 0.2, 0.24]) p.line(h.sky, 0.014, [x, -0.18], [x - 0.02, -0.08]);
    const tub: Trace = (c) => {
      c.moveTo(-0.32, 0.04);
      c.bezierCurveTo(-0.3, 0.26, 0.24, 0.26, 0.26, 0.04);
      c.closePath();
    };
    p.form(a, tub);
    p.clip(tub, () => weave(p, 1, [b, a], [-0.32, 0.08, 0.26, 0.24], 0.09));
    p.box(h.white, -0.35, 0.02, 0.64, 0.05, 0.025);
    for (const [x, y, r] of [[-0.2, 0, 0.05], [-0.1, -0.02, 0.06], [0.03, 0, 0.055], [0.13, -0.01, 0.045]]) p.ball(h.white, x, y, r);
    for (const x of [-0.22, 0.16]) p.ball(h.gold, x, 0.225, 0.03);
  },
  // Dinner for two
  (p, h, guest, [a, b]) => {
    for (const s of [-1, 1]) p.at(s * 0.23, FLOOR, 0.44, (q) => hop(q, guest(s + 1), { ...WALK, hip: [-0.02, -0.4], hands: [[0.2, -0.56], [0.26, -0.7]], feet: [[0.12, 0], [0.16, -0.01]], mood: s < 0 ? 'laugh' : 'smile' }), 0, s > 0, 0.024);
    const cloth: Trace = (c) => {
      c.moveTo(-0.17, 0.04);
      c.lineTo(0.17, 0.04);
      c.lineTo(0.2, 0.2);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.15 - i * 0.1, 0.25, 0.1 - i * 0.1, 0.2);
      c.closePath();
    };
    p.form(a, cloth);
    p.clip(cloth, () => weave(p, 2, [b, h.white], [-0.2, 0.03, 0.2, 0.26], 0.09));
    p.box(h.white, -0.19, 0.02, 0.38, 0.035, 0.015);
    p.at(0, -0.03, 0.12, (q) => carrot(q, h), Math.PI / 2, false, 0.08);
    p.line(h.white, 0.022, [0, -0.36], [0, -0.26]);
    p.form(b, (c) => {
      c.arc(0, -0.2, 0.08, Math.PI, TAU);
      c.closePath();
    });
    p.disc(h.gold, 0, -0.19, 0.03);
  },
  // The desk: a bell, one key and four hundred hooks
  (p, h, guest, [a, b]) => {
    p.box(h.brown, -0.2, -0.28, 0.4, 0.2, 0.02);
    for (let i = 0; i < 10; i++) p.disc(h.gold, -0.15 + (i % 5) * 0.075, -0.24 + Math.floor(i / 5) * 0.09, 0.011);
    p.stroke(h.gold, 0.016, (c) => c.arc(0.075, -0.115, 0.022, 0, TAU));
    p.line(h.gold, 0.016, [0.075, -0.092], [0.075, -0.045], [0.095, -0.045]);
    p.at(-0.1, FLOOR + 0.02, 0.5, (q) => hop(q, guest(0), { ...STAND, hands: [[-0.2, -0.56], [0.22, -0.56]], arms: [1, -1] }), 0, false, 0.024);
    p.box(a, -0.27, 0.06, 0.54, 0.19, 0.02);
    for (const x of [-0.18, 0, 0.18]) p.at(x, 0.155, 0.1, (q) => sign(q, 2, b, h));
    p.box(h.white, -0.3, 0.03, 0.6, 0.045, 0.02);
    p.form(h.gold, (c) => {
      c.arc(0.17, 0.03, 0.055, Math.PI, TAU);
      c.closePath();
    });
    p.disc(h.red, 0.17, -0.03, 0.014);
    for (const [x, y] of [[0.09, -0.07], [0.17, -0.11], [0.25, -0.07]]) p.line(h.line, 0.013, [0.17 + (x - 0.17) * 0.6, 0.02 + (y - 0.02) * 0.6], [x, y]);
  },
  // The plumber has broken through again
  (p, h, guest, [a]) => {
    p.at(-0.2, FLOOR, 0.46, (q) => {
      hop(q, guest(0), { ...STAND, hands: [[-0.18, -0.46], [0.16, -0.94]], mood: 'open' });
      q.line(h.line, 0.03, [0.16, -0.9], [0.16, -1.36]);
      q.form(a, (c) => {
        c.arc(0.16, -1.24, 0.36, Math.PI, TAU);
        for (let i = 0; i < 3; i++) c.quadraticCurveTo(0.4 - i * 0.24, -1.32, 0.28 - i * 0.24, -1.24);
        c.closePath();
      });
    }, 0, false, 0.024);
    for (const [x, y, r] of [[0.06, 0.2, 0.05], [0.33, 0.17, 0.06], [0.14, 0.22, 0.06]]) p.ball(h.brown, x, y, r, r * 0.8);
    p.blob(h.line, [[0.06, 0.12], [0.08, -0.12], [0.22, -0.2], [0.37, -0.1], [0.36, 0.14], [0.2, 0.2]], 0);
    p.at(0.21, 0.04, 0.115, (q) => beastHead(q, 'mole', { base: lerpColor(h.dark, h.grey, 0.4), light: h.sand, pink: h.rose, line: h.line, white: h.white }, 0), 0, false, 0.09);
    p.form(h.gold, (c) => {
      c.arc(0.21, -0.045, 0.1, Math.PI, TAU);
      c.closePath();
    });
    p.limb(h.grey, [[0.1, 0.16], [0.08, 0.02]], [0.017, 0.017]);
    p.stroke(h.grey, 0.026, (c) => c.arc(0.075, -0.02, 0.032, 0.6, TAU - 0.9));
    // The pipe
    p.line(h.line, 0.07, [-0.02, -0.4], [-0.02, -0.25], [0.14, -0.25]);
    p.line(h.grey, 0.048, [-0.02, -0.4], [-0.02, -0.25], [0.14, -0.25]);
    for (const [x, y] of [[0.2, -0.24], [0.17, -0.18], [0.24, -0.19], [0.18, -0.3]]) p.ball(h.sky, x, y, 0.017, 0.024, 0, 0.007);
  },
  // Four children, one chair
  (p, h, guest, [a, b]) => {
    p.box(a, -0.2, -0.16, 0.4, 0.34, [0.14, 0.14, 0.03, 0.03]);
    p.at(0, FLOOR + 0.02, 0.5, (q) => hop(q, guest(0), { ...STAND, hip: [0, -0.3], neck: [0, -0.6], hands: [[-0.16, -0.34], [0.16, -0.34]], feet: [[-0.12, 0], [0.12, 0]], arms: [1, -1], mood: 'shut' }, {
      held: [null, (g) => {
        g.box(h.white, -0.28, -0.1, 0.24, 0.17, 0.01);
        g.line(h.line, 0.014, [-0.16, -0.09], [-0.16, 0.06]);
      }],
    }), 0, false, 0.024);
    for (const s of [-1, 1]) p.box(b, s * 0.2 - 0.05, 0.02, 0.1, 0.19, 0.04);
    for (const [k, x] of [-0.33, 0.33].entries()) p.at(x, FLOOR - 0.03, 0.27, (q) => hop(q, guest(k + 1), { ...STAND, mood: k ? 'laugh' : 'open' }), 0, k === 1, 0.034);
  },
];

// scheme-mode: semantic — bg tints the earth and the tunnels, foregrounds for rooms and clothes
export const rabbitBurrowHotel: PatternGenerator = {
  name: 'rabbit-burrow-hotel',
  displayName: 'Rabbit Burrow Hotel',
  description:
    'The burrow has four hundred rooms and one key. A bell rings for carrots, a family has been looking for its door since spring, the lift is a basket on a rope, and the plumber is a mole who has broken through again.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tunnelTurns = getParam(options, paramDefs, 'tunnelTurns');
    const roomShare = getParam(options, paramDefs, 'roomShare');
    const guests = getParam(options, paramDefs, 'guests');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const hues = huesOf(look);
    const { white, line, gold, red, rose, sand, blue, brown } = hues;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.385, 88);
    const [slideX, slideY, firstRoom, firstDye, earthRoll] = rolls(forkRand(rand), 5);
    const tileAt = forkPlaces(rand);
    const roomAt = forkPlaces(rand);
    const shaftAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [slideX - 0.5, slideY - 0.5];
    const earth = single ? lerpColor(ink, pale, night ? 0.1 : 0.16) : lerpColor(ink, earthRoll < 0.5 ? near(look, 290, 0.3) : near(look, 175, 0.3), 0.42);
    const soil = lerpColor(earth, pale, 0.12);
    const hall = single ? lerpColor(ink, pale, night ? 0.72 : 0.9) : lerpColor(sand, night ? pale : white, 0.35);
    const coats = single ? [0.96, 0.62, 0.44, 0.8, 0.26].map((k) => lerpColor(ink, pale, k)) : [white, lerpColor(brown, sand, 0.42), hues.grey, brown, lerpColor(sand, hues.orange, 0.3), lerpColor(hues.grey, blue, 0.4)];
    const brights = brightsOf(hues);

    const [i0, i1] = [Math.floor(-halfX - offX) - 1, Math.ceil(halfX - offX) + 1];
    const [j0, j1] = [Math.floor(-halfY - offY) - 1, Math.ceil(halfY - offY) + 1];
    /** 0 and 1 are the two ways of turning, 2 is a crossing */
    const plan = (i: number, j: number) => {
      const [turn, side] = rolls(tileAt(i, j), 2);
      return turn < tunnelTurns ? (side < 0.5 ? 0 : 1) : 2;
    };

    pen.flat(earth, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    // Stones and roots in the earth
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) for (let k = 0; k < 7; k++) {
      const [x, y, r, turn] = rolls(tileAt(i, j, k + 1), 4);
      pen.disc(soil, offX + i + x, offY + j + y, 0.02 + r * 0.03, 0.015 + r * 0.02, turn * 3);
    }
    const tunnels: Trace = (c) => {
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
        const [x, y] = [offX + i, offY + j];
        const kind = plan(i, j);
        const arc = (cx: number, cy: number, from: number) => {
          c.moveTo(...polar(0.5, from, cx, cy));
          c.arc(cx, cy, 0.5, from, from + Math.PI / 2);
        };
        if (kind === 0) {
          arc(x, y, 0);
          arc(x + 1, y + 1, Math.PI);
        } else if (kind === 1) {
          arc(x + 1, y, Math.PI / 2);
          arc(x, y + 1, -Math.PI / 2);
        } else {
          c.moveTo(x, y + 0.5);
          c.lineTo(x + 1, y + 0.5);
          c.moveTo(x + 0.5, y);
          c.lineTo(x + 0.5, y + 1);
        }
      }
    };
    for (const [w, color] of [[HALF * 2 + 0.07, line], [HALF * 2 + 0.05, gold], [HALF * 2, hall]] as const) pen.stroke(color, w, tunnels);
    // A dotted line on the wall, as in good hotels
    const dado = lerpColor(hall, single ? ink : red, 0.3);
    ctx.setLineDash([0.001, 0.07]);
    pen.stroke(dado, 0.022, tunnels);
    ctx.setLineDash([]);

    // Carrots have grown where nobody dug
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const [here, lean] = rolls(tileAt(i, j, 20), 2);
      // Around this corner: nothing but earth when no crossing touches it
      if (here < 0.55) pen.at(offX + i, offY + j + 0.02, 0.17, (p) => carrot(p, hues), (lean - 0.5) * 0.9, false, 0.07);
      else if (here < 0.75) pen.at(offX + i, offY + j, 1, (p) => { // A worm, who was here first
        p.limb(lerpColor(rose, earth, 0.12), [[-0.15, 0.01], [-0.06, -0.05], [0.04, 0.05], [0.12, -0.05]], [0.012, 0.024, 0.026, 0.03]);
        for (const x of [0.112, 0.135]) p.disc(line, x, -0.06, 0.006);
      }, 0, lean < 0.5);
    }

    const guest = (...place: number[]) => (k: number): Rabbit => rabbitOf(look, hues, coats, guestAt(...place, k), hall);
    // Shafts: ladders and the lift
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const own = rolls(shaftAt(i, j), 5);
      const [x, y] = [offX + i + 0.5, offY + j];
      if (own[0] < 0.42) {
        // The basket hangs on a long rope
        const dye = brights[wrap(i + j * 2, 6)];
        pen.line(line, 0.016, [x, y - 0.42], [x, y - 0.06]);
        pen.disc(line, x, y - 0.42, 0.03);
        for (const s of [-1, 1]) pen.line(line, 0.012, [x, y - 0.2], [x + s * 0.12, y + 0.08]);
        if (own[1] < guests) pen.at(x, y + 0.26, 0.42, (p) => hop(p, guest(i, j, 7)(0), { ...STAND, hands: [[-0.2, -0.46], [0.1, -1.0]], mood: own[2] < 0.5 ? 'smile' : 'open' }), 0, own[3] < 0.5, 0.026);
        const basket: Trace = (c) => {
          c.moveTo(x - 0.14, y + 0.07);
          c.lineTo(x + 0.14, y + 0.07);
          c.lineTo(x + 0.11, y + 0.24);
          c.quadraticCurveTo(x, y + 0.27, x - 0.11, y + 0.24);
          c.closePath();
        };
        pen.form(gold, basket);
        pen.clip(basket, () => weave(pen, 3, [deep(look, gold, 0.4), dye], [x - 0.14, y + 0.06, x + 0.14, y + 0.26], 0.08));
        pen.box(dye, x - 0.155, y + 0.05, 0.31, 0.035, 0.015);
      } else {
        for (const s of [-1, 1]) pen.line(brown, 0.022, [x + s * 0.09, y - 0.26], [x + s * 0.09, y + 0.26]);
        for (let k = 0; k < 6; k++) pen.line(brown, 0.02, [x - 0.09, y - 0.22 + k * 0.088], [x + 0.09, y - 0.22 + k * 0.088]);
        if (own[1] < guests * 0.8) pen.at(x, y + 0.21, 0.42, (p) => hop(p, guest(i, j, 7)(0), { hip: [0, -0.42], neck: [0, -0.72], hands: [[-0.2, -0.94], [0.2, -0.74]], feet: [[-0.13, -0.18], [0.13, 0]], face: 0, arms: [-1, 1], legs: [1, -1], mood: own[2] < 0.5 ? 'open' : 'smile' }), 0, own[3] < 0.5, 0.026);
      }
    }
    // Level places: halls with doors, and rooms
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const own = rolls(roomAt(i, j), 8);
      const [x, y] = [offX + i, offY + j + 0.5];
      const serial = i + j * 3;
      const dye = brights[wrap(serial + Math.floor(firstDye * 6), 6)];
      const second = distinct(dye, [brights[wrap(serial + 2, 6)], gold, white], 90);
      const mine = guest(i, j, 3);
      if (own[0] < roomShare) {
        const wall = distinct(dye, [lerpColor(brights[wrap(serial + 3, 6)], single ? pale : white, 0.56), white], 60);
        pen.at(x, y - 0.03, 1, (p) => {
          const round: Trace = (c) => c.ellipse(0, 0, 0.43, 0.38, 0, 0, TAU);
          p.form(line, (c) => c.ellipse(0, 0, 0.475, 0.425, 0, 0, TAU), 0);
          p.form(gold, (c) => c.ellipse(0, 0, 0.465, 0.415, 0, 0, TAU), 0);
          p.form(wall, round);
          p.clip(round, () => {
            weave(p, [6, 1, 2, 4][Math.floor(own[1] * 4)], [lerpColor(wall, white, 0.36), lerpColor(wall, dye, 0.3)], [-0.45, -0.4, 0.45, 0.25], 0.13);
            p.flat(deep(look, dye, 0.25), -0.5, FLOOR, 1, 0.3);
            p.flat(second, -0.5, FLOOR + 0.03, 1, 0.025);
            ROOMS[wrap(i + j * 2 + Math.floor(firstRoom * 6), 6)](p, hues, mine, [dye, second], own);
          });
        });
        continue;
      }
      const floor = y + HALF;
      pen.at(x + (own[2] - 0.5) * 0.12, floor, 1, (p) => door(p, hues, dye, second, Math.floor(own[3] * 6)));
      pen.flat(red, x - 0.2, floor - 0.012, 0.4, 0.024, 0.01);
      if (own[4] > guests) continue;
      const flip = own[5] < 0.5;
      const bag = (p: Pen) => suitcase(p, distinct(dye, [red, gold, blue], 90), white, line);
      if (own[6] < 0.42) {
        // Somebody carries too much
        pen.at(x + (flip ? -0.08 : 0.08), floor, 0.43, (p) => hop(p, mine(0), WALK, { held: [bag, bag] }), 0, flip, 0.026);
      } else if (own[6] < 0.72) {
        // The family: father has a list, the children have an opinion
        pen.at(x + (flip ? -0.13 : 0.13), floor, 0.42, (p) => hop(p, mine(0), { ...WALK, hands: [[0.16, -0.6], [0.24, -0.62]], mood: 'open' }, {
          held: [null, (q) => q.box(white, -0.03, -0.12, 0.13, 0.19, 0.01)],
        }), 0, flip, 0.026);
        for (const [k, dx] of [0.07, 0.24].entries()) pen.at(x + (flip ? dx : -dx), floor, 0.25, (p) => hop(p, mine(k + 1), { ...WALK, mood: k ? 'smile' : 'shut' }), 0, flip, 0.036);
      } else {
        // The bellboy brings dinner
        pen.at(x + (flip ? -0.06 : 0.06), floor, 0.43, (p) => hop(p, mine(0), { ...WALK, hands: [[-0.18, -0.46], [0.24, -0.9]], mood: 'shut' }, {
          held: [null, (q) => {
            q.box(white, -0.18, -0.06, 0.36, 0.04, 0.02);
            for (const dx of [-0.08, 0.06]) q.at(dx, -0.12, 0.12, (r) => carrot(r, hues), Math.PI / 2 - 0.1, false, 0.1);
          }],
        }), 0, flip, 0.026);
      }
    }
    ctx.restore();
  },
};
