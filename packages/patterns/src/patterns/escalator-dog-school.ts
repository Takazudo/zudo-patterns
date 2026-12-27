import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stairSize', label: 'Stair Size', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'floorDesigns', label: 'Floor Designs', min: 1, max: 6, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'pupils', label: 'Pupils', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── Twelve kinds of dog ─────────

interface Breed {
  /** Half of the body, its height over the floor, its thickness */
  long: number;
  high: number;
  thick: number;
  ear: 'hang' | 'prick' | 'fold' | 'puff';
  tail: 'up' | 'curl' | 'stub' | 'puff' | 'plume';
  /** Length of the muzzle and size of the head */
  nose: number;
  head: number;
  coat: 'plain' | 'spots' | 'saddle' | 'socks' | 'curls' | 'beard';
}
const BREEDS: readonly Breed[] = [
  { long: 0.34, high: 0.22, thick: 0.1, ear: 'hang', tail: 'up', nose: 0.17, head: 0.105, coat: 'plain' }, // Sausage
  { long: 0.2, high: 0.4, thick: 0.115, ear: 'puff', tail: 'puff', nose: 0.13, head: 0.1, coat: 'curls' }, // Poodle
  { long: 0.23, high: 0.42, thick: 0.115, ear: 'hang', tail: 'up', nose: 0.13, head: 0.115, coat: 'spots' }, // Dalmatian
  { long: 0.18, high: 0.29, thick: 0.115, ear: 'fold', tail: 'up', nose: 0.12, head: 0.115, coat: 'beard' }, // Terrier
  { long: 0.2, high: 0.25, thick: 0.15, ear: 'fold', tail: 'stub', nose: 0.075, head: 0.145, coat: 'socks' }, // Bulldog
  { long: 0.24, high: 0.46, thick: 0.085, ear: 'fold', tail: 'up', nose: 0.18, head: 0.085, coat: 'plain' }, // Greyhound
  { long: 0.22, high: 0.32, thick: 0.13, ear: 'hang', tail: 'plume', nose: 0.12, head: 0.12, coat: 'socks' }, // Spaniel
  { long: 0.26, high: 0.23, thick: 0.13, ear: 'prick', tail: 'stub', nose: 0.12, head: 0.12, coat: 'socks' }, // Corgi
  { long: 0.25, high: 0.4, thick: 0.13, ear: 'prick', tail: 'plume', nose: 0.15, head: 0.12, coat: 'saddle' }, // Shepherd
  { long: 0.15, high: 0.27, thick: 0.16, ear: 'prick', tail: 'curl', nose: 0.07, head: 0.12, coat: 'curls' }, // Little spitz
  { long: 0.23, high: 0.38, thick: 0.13, ear: 'prick', tail: 'curl', nose: 0.13, head: 0.125, coat: 'saddle' }, // Husky
  { long: 0.21, high: 0.34, thick: 0.12, ear: 'hang', tail: 'up', nose: 0.13, head: 0.12, coat: 'saddle' }, // Beagle
];
interface Pup {
  fur: string;
  mark: string;
  collar: string;
  mood: 'smile' | 'shut' | 'worry' | 'tongue';
  pose: 'stand' | 'sit' | 'run' | 'leap';
}
/** Feet on y = 0, looks to the right, up to 0.9 high */
function dog(pen: Pen, { line, white, gold, rose }: Hues, b: Breed, p: Pup) {
  const { fur, mark } = p;
  const far = lerpColor(fur, line, 0.2);
  const curly = b.coat === 'curls';
  const tail = (x: number, y: number) => {
    if (b.tail === 'stub') pen.ball(fur, x, y, 0.045);
    else if (b.tail === 'curl') {
      pen.arc(line, 0.07, x - 0.01, y - 0.08, 0.06, 0.4, 5.2);
      pen.arc(fur, 0.05, x - 0.01, y - 0.08, 0.06, 0.4, 5.2);
    } else if (b.tail === 'puff') {
      pen.line(line, 0.03, [x, y], [x - 0.07, y - 0.14]);
      pen.ball(fur, x - 0.08, y - 0.18, 0.065);
    } else if (b.tail === 'plume') pen.limb(fur, [[x, y], [x - 0.12, y - 0.04], [x - 0.2, y - 0.17]], [0.035, 0.06, 0.015]);
    else pen.limb(fur, [[x, y], [x - 0.09, y - 0.08], [x - 0.11, y - 0.2]], [0.026, 0.02, 0.012]);
  };
  const paw = b.coat === 'socks' ? white : curly ? fur : b.coat === 'saddle' ? lerpColor(fur, white, 0.3) : fur;
  const leg = (tone: string, points: readonly Dot[]) => {
    pen.limb(tone, points, [0.045, 0.03, 0.03]);
    const end = points[points.length - 1];
    pen.ball(tone === far ? lerpColor(paw, line, 0.2) : paw, end[0] + 0.014, end[1] - 0.014, curly ? 0.046 : 0.038, curly ? 0.036 : 0.024);
  };
  const skull = (x: number, y: number) => pen.at(x, y, 1, (h) => {
    const r = b.head;
    if (b.ear === 'prick') for (const s of [-1, 1]) h.poly(s < 0 ? far : fur, [[s * r * 0.55 - r * 0.45, -r * 0.5], [s * r * 0.6, -r * 1.75], [s * r * 0.55 + r * 0.42, -r * 0.45]]);
    if (b.ear === 'fold') for (const s of [-1, 1]) h.poly(s < 0 ? far : fur, [[s * r * 0.7 - r * 0.3, -r * 0.6], [s * r * 0.75, -r * 1.3], [s * r * 1.15, -r * 0.55]]);
    h.ball(fur, 0, 0, r, r * 0.95);
    // Muzzle
    h.limb(b.coat === 'plain' || curly ? lerpColor(fur, white, 0.3) : white, [[r * 0.45, r * 0.32], [r * 0.4 + b.nose, r * 0.38]], [r * 0.52, r * 0.4]);
    h.ball(line, r * 0.55 + b.nose + r * 0.2, r * 0.16, r * 0.27, r * 0.22, 0, 0);
    if (b.coat === 'beard') h.poly(lerpColor(fur, white, 0.4), [[r * 0.4, r * 0.62], [r * 0.7, r * 1.5], [r * 0.95, r * 0.85], [r * 1.25, r * 1.4], [r * 1.4, r * 0.55]]);
    if (b.coat === 'spots' || b.coat === 'saddle') h.disc(mark, -r * 0.3, -r * 0.35, r * 0.42, r * 0.5);
    if (b.ear === 'hang') h.blob(b.coat === 'plain' ? far : mark, [[-r * 0.55, -r * 0.75], [-r * 0.1, -r * 0.5], [-r * 0.15, r * 0.5], [-r * 0.55, r * 1.05], [-r * 0.95, r * 0.45], [-r * 0.9, -r * 0.35]]);
    if (b.ear === 'puff') {
      h.ball(fur, -r * 0.6, r * 0.2, r * 0.55, r * 0.75);
      for (const [a, c] of [[-0.4, -0.95], [0.1, -1.15], [0.55, -0.85]]) h.ball(fur, r * a, r * c, r * 0.52);
      h.disc(fur, r * 0.1, -r * 0.75, r * 0.55, r * 0.4);
    }
    const lid = distinct(fur, [line, white], 95);
    if (p.mood === 'shut') h.arc(lid, 0.016, r * 0.32, -r * 0.22, r * 0.24, Math.PI + 0.2, TAU - 0.2);
    else {
      h.ball(white, r * 0.32, -r * 0.2, r * 0.27, r * 0.31, 0, 0.007);
      h.disc(line, r * 0.38, -r * 0.16, r * 0.16, r * 0.19);
      if (p.mood === 'worry') h.line(lid, 0.015, [r * 0.05, -r * 0.6], [r * 0.5, -r * 0.78]);
    }
    const [mx, my] = [r * 0.35 + b.nose * 0.75, r * 0.62];
    if (p.mood === 'tongue') h.blob(rose, [[mx - 0.022, my - 0.005], [mx + 0.026, my - 0.005], [mx + 0.024, my + 0.055], [mx - 0.014, my + 0.06]], 0.008);
    h.arc(line, 0.013, mx, my - 0.02, 0.028, 0.2, Math.PI - 0.2);
  });
  const collar = (x: number, y: number, w: number, turn: number) => {
    pen.limb(p.collar, [polar(w, turn, x, y), polar(-w, turn, x, y)], [0.026]);
    pen.ball(gold, ...polar(0.055, turn + Math.PI / 2, x + 0.02, y), 0.022, 0.022, 0, 0.007);
  };
  if (p.pose === 'sit') {
    const top = b.high + 0.12;
    tail(-0.16, -0.05);
    leg(far, [[0.1, -top * 0.5], [0.13, -0.12], [0.13, -0.005]]);
    pen.blob(fur, [[0.03, -top - 0.02], [0.13, -top * 0.75], [0.14, -top * 0.35], [0.04, -0.02], [-0.16, 0], [-0.2, -0.12], [-0.1, -top * 0.6]]);
    if (b.coat === 'spots') for (const [x, y] of [[-0.08, -0.15], [0.02, -top * 0.6], [-0.02, -0.07], [0.06, -0.24]]) pen.disc(mark, x, y, 0.03, 0.026);
    if (b.coat === 'saddle') pen.blob(mark, [[-0.02, -top + 0.03], [0.0, -top * 0.5], [-0.08, -0.12], [-0.18, -0.1], [-0.1, -top * 0.6]], 0);
    leg(fur, [[0.07, -top * 0.5], [0.07, -0.12], [0.08, 0]]);
    pen.limb(fur, [[-0.08, -0.08], [0.02, -0.02]], [0.075, 0.034]);
    collar(0.06, -top + 0.03, 0.062, 0.15);
    skull(0.08, -top - 0.09);
    return;
  }
  const { long, high, thick } = b;
  const up = p.pose === 'leap' ? 0.1 : 0;
  const y = -high - up;
  tail(-long - 0.02, y - thick * 0.4);
  const spread = p.pose === 'run' ? 0.13 : p.pose === 'leap' ? 0.18 : 0.02;
  const lift = p.pose === 'leap' ? -0.12 : 0;
  leg(far, [[-long * 0.7, y], [-long * 0.7 + spread * 0.6, y * 0.5], [-long * 0.6 + spread * 0.9, lift * 0.6 - 0.005]]);
  leg(far, [[long * 0.75, y], [long * 0.75 - spread * 0.4, y * 0.5], [long * 0.9 - spread, lift * 1.2 - 0.005]]);
  const body: Dot[] = [[-long, y - thick * 0.8], [0, y - thick * 0.75], [long, y - thick], [long * 1.15, y - thick * 0.1], [long * 0.9, y + thick * 0.75], [0, y + thick * 0.55], [-long * 0.9, y + thick * 0.65], [-long * 1.2, y]];
  pen.blob(fur, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    if (b.coat === 'spots') for (const [a, c] of [[-0.8, -0.3], [-0.45, 0.2], [-0.1, -0.4], [0.2, 0.15], [0.55, -0.35], [0.85, 0.2]]) pen.disc(mark, a * long, y + c * thick, 0.03, 0.026);
    if (b.coat === 'saddle') pen.blob(mark, [[-long * 1.3, y - thick], [long * 0.6, y - thick * 1.3], [long * 0.35, y - thick * 0.1], [-long * 0.4, y], [-long * 1.3, y - thick * 0.1]], 0);
    if (b.coat === 'socks') pen.disc(white, long * 1.05, y + thick * 0.35, 0.09, 0.11);
  });
  if (curly) for (const [a, c] of [[-0.9, -0.3], [-0.45, -0.75], [0.05, -0.8], [0.55, -0.85], [0.95, -0.4]]) pen.ball(fur, a * long, y + c * thick, thick * 0.55);
  if (curly) pen.disc(fur, 0, y - thick * 0.1, long * 0.95, thick * 0.66);
  leg(fur, [[-long * 0.75, y], [-long * 0.85 - spread * 0.4, y * 0.5], [-long * 0.75 - spread, lift * 0.6]]);
  leg(fur, [[long * 0.75, y], [long * 0.75 + spread * 0.7, y * 0.5], [long * 0.75 + spread, lift * 1.4]]);
  const neck = b.nose > 0.16 && high > 0.3 ? 0.2 : 0.12;
  const [hx, hy] = [long * 1.0 + 0.1, y - thick - neck];
  pen.limb(fur, [[long * 0.8, y - thick * 0.25], [hx - 0.02, hy + 0.03]], [thick * 0.8, b.head * 0.72]);
  collar(mix(long * 0.8, hx, 0.62), mix(y - thick * 0.25, hy, 0.55), b.head * 0.72, 0.75);
  skull(hx, hy);
}

// ── Shops and floors ─────────

/** The front of a shop, 1.1 wide and 0.8 high; feet at y = 0 */
function shop(pen: Pen, { line, white, gold, sand, rose, red, brown, sky }: Hues, kind: number, wall: string, awning: string) {
  pen.box(wall, -0.56, -0.86, 1.12, 0.86, [0.05, 0.05, 0, 0]);
  const glass = lerpColor(sky, white, 0.55);
  pen.box(glass, -0.48, -0.6, 0.66, 0.46, 0.02);
  pen.box(brown, 0.25, -0.58, 0.24, 0.58, [0.03, 0.03, 0, 0]);
  pen.flat(glass, 0.285, -0.53, 0.17, 0.28);
  pen.disc(gold, 0.285, -0.2, 0.018);
  for (let i = 0; i < 8; i++) pen.form(i % 2 ? white : awning, (c) => {
    const x = -0.58 + i * 0.145;
    c.moveTo(x, -0.78);
    c.lineTo(x + 0.145, -0.78);
    c.lineTo(x + 0.145, -0.62);
    c.arc(x + 0.0725, -0.62, 0.0725, 0, Math.PI);
    c.closePath();
  }, 0.008);
  if (kind === 0) for (const [x, y] of [[-0.35, -0.2], [-0.15, -0.2], [0.05, -0.2], [-0.25, -0.32], [-0.05, -0.32]]) {
    // Bones, fresh today
    pen.limb(sand, [[x - 0.05, y], [x + 0.05, y]], [0.02]);
    for (const s of [-1, 1]) for (const t of [-1, 1]) pen.ball(sand, x + s * 0.06, y + t * 0.016, 0.02, 0.02, 0, 0.006);
  } else if (kind === 1) for (const [x, tone] of [[-0.33, red], [-0.15, gold], [0.03, awning]] as const) {
    // Hats
    pen.line(line, 0.014, [x, -0.14], [x, -0.28]);
    pen.box(tone, x - 0.05, -0.41, 0.1, 0.11, 0.03);
    pen.ball(tone, x, -0.3, 0.09, 0.022);
  } else if (kind === 2) for (const [x, y, tone] of [[-0.34, -0.21, red], [-0.18, -0.21, gold], [-0.02, -0.21, rose], [0.1, -0.21, awning], [-0.26, -0.33, white], [-0.08, -0.33, red]] as const) {
    // Balls
    pen.ball(tone, x, y, 0.07);
    pen.arc(line, 0.012, x - 0.06, y, 0.06, -0.8, 0.8);
  } else for (const [x, tone] of [[-0.32, awning], [-0.14, red], [0.04, gold]] as const) {
    // Cakes
    pen.poly(tone, [[x - 0.05, -0.22], [x + 0.05, -0.22], [x + 0.035, -0.14], [x - 0.035, -0.14]]);
    pen.ball(white, x, -0.25, 0.06, 0.045);
    pen.disc(red, x, -0.3, 0.018);
  }
}

// scheme-mode: semantic — bg tints the hall, foregrounds for stairs, shops and dogs
export const escalatorDogSchool: PatternGenerator = {
  name: 'escalator-dog-school',
  displayName: 'Escalator Dog School',
  description:
    'The dogs learn the escalator, and the hardest part is the end. One goes up on the way down and stays level, a poodle is carried by its lady and by its pride, and the teacher counts paws.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stairSize = getParam(options, paramDefs, 'stairSize');
    const floorDesigns = Math.round(getParam(options, paramDefs, 'floorDesigns'));
    const pupils = getParam(options, paramDefs, 'pupils');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const hues = huesOf(look);
    const { white, line, red, orange, gold, green, leaf, blue, sky, plum, rose, brown, sand, grey } = hues;
    const brights = brightsOf(hues);
    const by = (level: number) => lerpColor(ink, pale, level);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.32, 80);
    const first = rolls(forkRand(rand), 8);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const extraAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [3.7, 1.56];
    const [offX, offY] = [(first[0] - 0.5) * across, (first[1] - 0.5) * down];
    const hall = single ? by(night ? 0.12 : 0.88) : lerpColor(lerpColor(sand, night ? plum : rose, night ? 0.4 : 0.22), night ? ink : white, night ? 0.66 : 0.3);
    const halls = [hall, lerpColor(hall, single ? ink : gold, single ? 0.1 : night ? 0.08 : 0.2)];
    const steel = single ? by(night ? 0.56 : 0.6) : lerpColor(lerpColor(ink, white, 0.62), blue, 0.12);
    const skirts = single ? [by(0.3), by(0.42)] : [blue, green, red, plum];
    const rail = single ? by(0.08) : line;
    const furs = single ? [by(0.96), by(0.5), by(0.76), by(0.22)] : [white, lerpColor(orange, brown, 0.25), sand, lerpColor(grey, white, 0.25), brown, lerpColor(gold, orange, 0.4), lerpColor(ink, brown, 0.25)];
    const tops = single ? [by(0.3), by(0.55)] : [red, blue, green, plum, orange];

    const rows = places(halfY, down, offY, 2.6, 0.9);
    for (const row of rows) {
      const y = row * down + offY;
      pen.flat(halls[wrap(row, 2)], -halfX - 0.1, y - down * 0.5, halfX * 2 + 0.2, down + 0.01);
    }
    const xOf = (row: number, col: number) => offX + (col + wrap(row, 2) * 0.5) * across;
    const colsOf = (row: number) => places(halfX, across, offX + wrap(row, 2) * 0.5 * across, 2.2, 3.2);
    const pupOf = (rand: Rand, behind: string, pose: Pup['pose'], place: number): [Breed, Pup] => {
      const own = rolls(rand, 5);
      const breed = wrap(place, 12);
      const fur = distinct(behind, [ring(breed === 2 ? [white] : furs, Math.floor(own[0] * 7)), ink, pale], 45);
      return [BREEDS[breed], {
        fur,
        mark: distinct(fur, [ring([line, brown, white, sand], Math.floor(own[1] * 4)), line, white], 70),
        collar: distinct(fur, [ring(tops, Math.floor(own[2] * 5)), white], 80),
        mood: pose === 'run' ? 'tongue' : pose === 'leap' ? 'worry' : pick(['smile', 'shut', 'worry', 'tongue', 'smile'] as const, own[3]),
        pose,
      }];
    };
    // Floors with shops, in the spaces between the stairs
    for (const row of rows) for (const col of colsOf(row)) {
      const own = rolls(cellAt(row, col), 8);
      const [x, y] = [xOf(row, col) + across / 2, row * down + offY + 0.36];
      const place = col * 2 + row * 3;
      const wallTone = distinct(hall, [ring(single ? [by(0.74), by(0.66)] : [lerpColor(sky, white, 0.1), lerpColor(leaf, white, 0.4), lerpColor(rose, white, 0.15), lerpColor(gold, white, 0.35)], place), pale, ink], 24);
      pen.at(x + 0.04, y, 1, (p) => shop(p, hues, wrap(place + Math.floor(first[2] * 4), 4), wallTone, distinct(wallTone, [ring(tops, place + 1), ink], 80)));
      // The floor
      const design = wrap(place + Math.floor(first[3] * 6), floorDesigns) + (floorDesigns < 6 ? Math.floor(first[3] * (7 - floorDesigns)) : 0);
      const tile = single ? by(0.8) : lerpColor(sand, white, 0.3);
      const mark = distinct(tile, [ring(tops, place + 2), ink], 80);
      pen.box(tile, x - 0.97, y - 0.01, 1.94, 0.17, 0.02);
      for (let i = 0; i < 13; i++) {
        const [a, b] = [x - 0.9 + i * 0.15, y + 0.075];
        if (design === 0) pen.flat(mark, a - 0.0375, y + (i % 2 ? 0.075 : 0.005), 0.075, 0.07);
        else if (design === 1) pen.facet(mark, [a, b - 0.055], [a + 0.055, b], [a, b + 0.055], [a - 0.055, b]);
        else if (design === 2) pen.disc(mark, a, b, 0.04);
        else if (design === 3) pen.facet(mark, [a - 0.07, y + 0.13], [a + 0.07, y + 0.13], [a, y + 0.02]);
        else if (design === 4) pen.line(mark, 0.034, [a - 0.05, y + 0.12], [a + 0.05, y + 0.03]);
        else pen.arc(mark, 0.028, a, y + 0.12, 0.05, Math.PI, TAU);
      }
      // Lessons on the floor
      const kind = wrap(col + row * 2 + Math.floor(first[4] * 3), 3);
      const wear: Wear = { ...wearOf(look, wearAt(row, col), wallTone, single ? brights : [red, blue, green, plum, gold]), child: false };
      if (kind === 0) {
        // The teacher counts paws
        pen.at(x - 0.68, y + 0.03, 0.8, (p) => drawPerson(p, { ...wear, style: 2, legs: 'skirt' }, { ...STAND, hands: [[-0.13, -0.5], [0.25, -0.7]], face: 1, mood: 'open' }, { held: [null, (h) => h.line(line, 0.02, [-0.03, 0.03], [0.2, -0.13])] }));
        pen.at(x - 0.18, y - 0.42, 1, (p) => {
          p.box(single ? by(0.1) : lerpColor(green, ink, 0.45), -0.17, -0.18, 0.44, 0.32, 0.02);
          for (const [a, b] of [[-0.06, -0.08], [0.15, -0.08], [-0.06, 0.06], [0.15, 0.06]]) {
            p.disc(white, a, b + 0.012, 0.03, 0.024);
            for (const t of [-0.03, 0, 0.03]) p.disc(white, a + t, b - 0.025 + Math.abs(t) * 0.35, 0.011);
          }
          p.line(line, 0.016, [-0.1, 0.14], [-0.14, 0.42]);
          p.line(line, 0.016, [0.2, 0.14], [0.24, 0.42]);
        });
        const [breed, pup] = pupOf(cellAt(row, col, 2), wallTone, 'sit', place + 4);
        if (own[2] < pupils) {
          pen.at(x + 0.36, y + 0.04, 0.78, (p) => dog(p, hues, breed, pup), 0, true);
          pen.at(x + 0.78, y + 0.05, 0.74, (p) => dog(p, hues, ...pupOf(cellAt(row, col, 9), hall, 'sit', place + 9)), 0, true);
        }
      } else for (const [k, dx] of [-0.66, 0.1, 0.72].entries()) {
        const [breed, pup] = pupOf(cellAt(row, col, 3 + k), wallTone, k === 1 ? 'sit' : kind === 1 ? 'stand' : 'sit', place * 2 + k * 5 + 1);
        if (own[3 + k] < pupils) pen.at(x + dx, y + 0.04, 0.76, (p) => dog(p, hues, breed, pup), 0, k === 2);
      }
    }

    // The stairs: from each landing one goes up to the right, one up to the left
    const reach = across / 2 - 0.36;
    const rise = down;
    const comb = distinct(hall, [gold, ink], 40);
    const landing = (x: number, y: number) => {
      pen.box(steel, x - 0.4, y - 0.02, 0.8, 0.2, 0.03);
      for (let i = 0; i < 9; i++) pen.flat(comb, x - 0.36 + i * 0.085, y + 0.03, 0.045, 0.05);
    };
    // First everything that stands still, then everybody on it
    for (const riding of [false, true]) for (const side of [-1, 1]) for (const row of rows) for (const col of colsOf(row)) {
      const [x, y] = [xOf(row, col), row * down + offY];
      const place = col * 3 + row * 2 + (side > 0 ? 0 : 5);
      const goesUp = wrap(place + Math.floor(first[5] * 2), 2) === 0;
      const steps = Math.max(5, Math.round(9 / stairSize));
      const [sw, sh] = [reach / steps, rise / steps];
      const skirt = distinct(hall, [ring(skirts, col + row + (side > 0 ? 0 : 2)), ink], 60);
      if (!riding) pen.at(x + side * 0.18, y, 1, (p) => {
        const slope = -rise / reach;
        const rim = 0.012;
        // Glass and handrail behind the dogs
        p.poly(withAlpha(lerpColor(sky, white, 0.4), 0.55), [[0, 0], [0.02, -0.38], [0.1, -0.46], [reach - 0.05, -0.36 - rise], [reach + 0.05, -0.3 - rise], [reach, -rise]], 0);
        p.curve(rail, 0.075, [[0.03, -0.16], [-0.02, -0.28], [0.03, -0.4], [0.14, -0.52], [reach * 0.5, -0.42 + slope * reach * 0.5], [reach - 0.1, -0.34 - rise], [reach + 0.03, -0.36 - rise], [reach + 0.07, -0.24 - rise]]);
        p.curve(lerpColor(rail, white, 0.35), 0.018, [[0.16, -0.555], [reach * 0.5, -0.44 + slope * reach * 0.5], [reach - 0.16, -0.3 - rise]]);
        // Steps
        const stairs: Dot[] = [];
        for (let i = 0; i < steps; i++) stairs.push([i * sw, -(i + 1) * sh], [(i + 1) * sw, -(i + 1) * sh]);
        p.poly(steel, [[0, 0.08], [0, 0], ...stairs, [reach, -rise + 0.2]], rim);
        for (let i = 0; i < steps; i++) p.line(distinct(steel, [gold, white], 40), 0.026, [i * sw + 0.012, -(i + 1) * sh + 0.013], [(i + 1) * sw - 0.006, -(i + 1) * sh + 0.013]);
        // Skirt with arrows
        p.poly(skirt, [[-0.02, 0.02], [reach + 0.02, -rise + 0.02], [reach + 0.02, -rise + 0.3], [-0.02, 0.3]], rim);
        const arrow = distinct(skirt, [white, ink], 90);
        for (let i = 1; i < 6; i++) {
          const [ax, ay] = [(i / 6) * reach, (i / 6) * -rise + 0.165];
          p.at(ax, ay, 1, (q) => q.line(arrow, 0.032, [-0.035, 0.05], [0.035, 0], [-0.035, -0.05]), Math.atan2(-rise, reach) + (goesUp ? 0 : Math.PI));
        }
      }, 0, side < 0);
      if (!riding) {
        if (side > 0) landing(x, y);
        continue;
      }
      // Who rides
      const spots = [0.24, 0.52, 0.8];
      const special = wrap(place + Math.floor(first[6] * 4), 4);
      spots.forEach((t, k) => {
        const mine = rolls(extraAt(row * 2 + (side > 0 ? 0 : 1), col, k), 3);
        const i = Math.min(steps - 1, Math.floor(t * steps));
        const [dx, dy] = [x + side * (0.18 + (i + 0.55) * sw), y - (i + 1) * sh + 0.006];
        const face = side * (goesUp ? 1 : -1) < 0;
        if (k === 1 && special === 1) {
          // Carried, and proud of it
          const wear: Wear = { ...wearOf(look, wearAt(row, col, side > 0 ? 5 : 6), hall, single ? brights : [red, plum, green, blue]), legs: 'skirt', hat: 'straw', style: 1, child: false };
          pen.at(dx, dy, 0.76, (p) => drawPerson(p, wear, { ...STAND, hands: [[0.16, -0.5], [0.2, -0.56]], face: 1, mood: 'shut' }, { chest: (c) => c.at(0.09, 0.32, 0.72, (q) => {
            const fur = distinct(wear.top, [single ? pale : white, rose, line], 80);
            dog(q, hues, BREEDS[1], { fur, mark: line, collar: red, mood: 'shut', pose: 'sit' });
          }) }), 0, face);
          return;
        }
        if (mine[0] > pupils) return;
        const wrong = k === 1 && special === 3;
        const pose = wrong ? 'run' : k === 2 && goesUp ? 'leap' : k === 0 && !goesUp ? 'leap' : mine[1] < 0.5 ? 'sit' : 'stand';
        const [breed, pup] = pupOf(extraAt(row * 2 + (side > 0 ? 0 : 1), col, 10 + k), hall, pose, place * 3 + k * 7);
        pen.at(dx, dy, 0.74, (p) => {
          dog(p, hues, breed, pup);
          if (wrong) {
            // Fast, and always at the same place
            for (const [a, b] of [[-0.46, -0.5], [-0.52, -0.38], [-0.46, -0.26]]) p.line(line, 0.018, [a, b], [a - 0.13, b]);
            for (const [a, b] of [[0.22, -0.86], [0.12, -0.78]]) p.blob(blue, [[a, b - 0.05], [a + 0.026, b], [a, b + 0.022], [a - 0.026, b]], 0.007);
          }
        }, 0, wrong ? !face : face);
      });
    }
    for (const row of rows) for (const col of colsOf(row)) {
      const own = rolls(cellAt(row, col, 7), 2);
      const [breed, pup] = pupOf(cellAt(row, col, 8), hall, 'sit', col * 5 + row * 7 + 3);
      if (own[0] < pupils) pen.at(xOf(row, col), row * down + offY, 0.72, (p) => dog(p, hues, breed, { ...pup, mood: own[1] < 0.5 ? 'shut' : 'tongue' }), 0, own[1] < 0.5);
    }
    ctx.restore();
  },
};
