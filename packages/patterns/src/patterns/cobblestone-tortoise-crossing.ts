import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stoneSize', label: 'Stone Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tortoises', label: 'Tortoises', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'street', label: 'Street Life', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.75 }),
];


const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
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
    drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

/** The far half of a figure that is only a few pixels tall needs no fingers. */
function drawTinyPerson(pen: Pen, wear: Wear, { hip, neck, hands, feet }: Pose) {
  const { skin, top, low, hair, hat, hatColor, shoe } = wear;
  for (const foot of feet) pen.line(wear.legs === 'bare' ? skin : low, 0.1, hip, foot);
  for (const foot of feet) pen.disc(shoe, foot[0], foot[1], 0.06, 0.04);
  for (const hand of hands) pen.line(top, 0.075, [neck[0], neck[1] + 0.06], hand);
  pen.line(top, 0.17, [neck[0], neck[1] + 0.08], hip);
  const [x, y] = [neck[0] + (neck[0] - hip[0]) * 0.3, neck[1] - 0.12];
  pen.disc(hair, x, y - 0.02, 0.125);
  pen.disc(skin, x, y + 0.02, 0.1);
  if (hat !== 'none') pen.flat(hatColor, x - 0.13, y - 0.13, 0.26, 0.09, 0.04);
}

const POSES = {
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.98], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  walk: { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[-0.18, -0.5], [0.2, -0.52]], feet: [[-0.16, -0.02], [0.15, 0]] },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.3, -0.84]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  up: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.06, -1.09], [0.2, -1.05]], feet: [[-0.09, 0], [0.09, 0]], nod: -0.25 },
  hold: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[0.23, -0.6], [0.24, -0.56]], feet: [[-0.09, 0], [0.09, 0]], arms: [-1, -1] },
  push: { hip: [-0.08, -0.45], neck: [0.09, -0.74], hands: [[0.33, -0.6], [0.35, -0.55]], feet: [[-0.3, 0], [0.02, 0]], arms: [-1, -1] },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.2, -0.98], [0.21, -0.8]], feet: [[0.1, -0.14], [0.02, 0]] },
  /** The seat is at y = 0 */
  sit: { hip: [0, -0.06], neck: [-0.02, -0.38], hands: [[0.2, -0.16], [0.21, -0.12]], feet: [[0.24, 0.36], [0.27, 0.38]], arms: [-1, -1] },
  /** Sits on the ground with the legs stretched out */
  ground: { hip: [0, -0.07], neck: [-0.06, -0.39], hands: [[0.16, -0.2], [0.18, -0.15]], feet: [[0.42, -0.03], [0.44, 0]], arms: [-1, -1] },
  kneel: { hip: [-0.06, -0.24], neck: [0.08, -0.54], hands: [[0.3, -0.24], [0.33, -0.2]], feet: [[-0.2, -0.02], [0.14, 0]], arms: [-1, -1], nod: 0.25 },
  crouch: { hip: [-0.1, -0.16], neck: [0.08, -0.44], hands: [[0.28, -0.12], [0.32, -0.1]], feet: [[-0.04, 0], [0.06, 0]], arms: [-1, -1], nod: 0.3 },
} satisfies Record<string, Pose>;

const person = (pen: Pen, x: number, y: number, size: number, wear: Wear, pose: Pose, mirror = false, extra?: Extras, turn = 0) =>
  pen.at(x, y, size, (p) => (p.pixel < 17 ? drawTinyPerson(p, wear, pose) : drawPerson(p, wear, pose, extra)), turn, mirror, 0.045);

// ── Animals on four legs, about one unit long, standing on y = 0 and looking to the right ─────────

interface Beast {
  kind: 'dog' | 'donkey' | 'goat' | 'deer' | 'cat';
  coat: string;
  mark: string;
  belly: string;
  /** Head up (0), forward (0.5) or down to the ground (1) */
  low?: number;
  asleep?: boolean;
  walk?: boolean;
  scarf?: string;
}

function drawBeast(pen: Pen, { kind, coat, mark, belly, low = 0, asleep = false, walk = false, scarf }: Beast) {
  const { look } = pen;
  const build = {
    dog: { leg: 0.27, girth: 0.13, neck: 0.2, head: 0.125, limb: 0.045 },
    donkey: { leg: 0.4, girth: 0.17, neck: 0.32, head: 0.13, limb: 0.045 },
    goat: { leg: 0.34, girth: 0.17, neck: 0.24, head: 0.11, limb: 0.036 },
    deer: { leg: 0.46, girth: 0.145, neck: 0.32, head: 0.115, limb: 0.034 },
    cat: { leg: 0.2, girth: 0.11, neck: 0.13, head: 0.13, limb: 0.038 },
  }[kind];
  const { leg, girth, neck, head, limb } = build;
  const back = -leg - girth;
  const far = deep(look, coat, 0.22);
  const swing = walk ? 0.1 : 0.02;
  const hoof = kind === 'dog' || kind === 'cat' ? belly : deep(look, mark, 0.4);
  const foot = (x: number, dx: number, tone: string) => {
    const lift = walk && dx > 0 ? -0.03 : 0;
    pen.limb(tone, [[x, back + 0.02], [x + dx * 0.4 - 0.01, -leg * 0.45], [x + dx, lift - 0.03]], [limb * 2, limb, limb * 0.8]);
    pen.ball(hoof, x + dx + 0.015, lift - 0.022, limb * 1.15, 0.026);
  };
  // Tail
  if (kind === 'cat') pen.limb(coat, [[-0.36, back], [-0.55, back - 0.05], [-0.58, back - 0.26], [-0.48, back - 0.34]], [0.045, 0.042, 0.038, 0.03]);
  else if (kind === 'dog') pen.limb(coat, [[-0.36, back], [-0.52, back - 0.12], [-0.5, back - 0.26]], [0.045, 0.036, 0.015]);
  else if (kind === 'donkey') {
    pen.limb(coat, [[-0.38, back], [-0.48, back + 0.12], [-0.47, back + 0.3]], [0.03, 0.02, 0.018]);
    pen.ball(mark, -0.47, back + 0.36, 0.035, 0.07);
  } else pen.limb(kind === 'deer' ? belly : coat, [[-0.38, back - 0.02], [-0.48, back - 0.09]], [0.05, 0.02]);
  foot(-0.24, -swing, far);
  foot(0.28, swing, far);
  pen.blob(coat, [[-0.4, back - girth * 0.7], [-0.1, back - girth * 0.85], [0.2, back - girth], [0.4, back - girth * 0.6], [0.4, back + girth * 0.5], [0.16, back + girth], [-0.16, back + girth * 0.85], [-0.4, back + girth * 0.6], [-0.46, back]]);
  if (kind === 'dog' || kind === 'cat') pen.disc(mark, -0.12, back - girth * 0.3, 0.13, girth * 0.42, 0.1);
  if (kind === 'deer') for (let i = 0; i < 6; i++) pen.disc(belly, -0.3 + i * 0.11, back - girth * (i % 2 ? 0.55 : 0.2), 0.022);
  if (kind === 'goat') pen.blob(belly, [[-0.36, back + girth * 0.4], [0, back + girth * 0.55], [0.36, back + girth * 0.4], [0.3, back + girth * 1.3], [0.15, back + girth * 1.05], [0, back + girth * 1.35], [-0.15, back + girth * 1.05], [-0.3, back + girth * 1.3]], 0);
  foot(-0.33, swing, coat);
  foot(0.34, -swing, coat);
  // Neck and head
  const lean = mix(-1.05, 0.95, low);
  const hinge: Dot = [0.35, back - girth * 0.35];
  const [hx, hy] = polar(neck + (low > 0.6 ? leg * 0.55 : 0), lean, ...hinge);
  pen.limb(coat, [hinge, [hx, hy]], [girth * 0.72, head * 0.62]);
  if (kind === 'donkey') pen.limb(mark, [[hinge[0] - 0.09, hinge[1] - 0.08], [hx - 0.07, hy - 0.1]], [0.035, 0.03]);
  if (scarf) pen.limb(scarf, [[mix(hinge[0], hx, 0.35) - 0.1, mix(hinge[1], hy, 0.35) - 0.02], [mix(hinge[0], hx, 0.35) + 0.1, mix(hinge[1], hy, 0.35) + 0.05]], [0.045, 0.045]);
  pen.at(hx, hy, head, (h) => {
    if (kind === 'deer') for (const s of [0.3, -0.3]) {
      const horn = s > 0 ? deep(look, mark, 0.25) : mark;
      h.limb(horn, [[s, -0.7], [s - 0.5, -1.9], [s + 0.1, -3]], [0.16, 0.13, 0.08]);
      for (const [y, dx] of [[-1.5, 0.75], [-2.2, 0.7]]) h.limb(horn, [[s - 0.4, y], [s + dx * 0.6, y - 0.55]], [0.12, 0.07]);
    }
    if (kind === 'goat') for (const s of [0.25, -0.2]) h.limb(mark, [[s, -0.7], [s - 0.5, -1.7], [s - 1.4, -1.9]], [0.2, 0.15, 0.05]);
    if (kind === 'cat') {
      for (const s of [-1, 1]) h.poly(coat, [[s * 0.9, -0.3], [s * 0.85, -1.4], [s * 0.15, -0.85]]);
      h.ball(coat, 0, 0, 1.12, 0.95);
      h.disc(belly, 0, 0.4, 0.55, 0.4);
    } else {
      const long = kind === 'donkey' ? 1.9 : kind === 'dog' ? 1.35 : 1.55;
      h.blob(coat, [[-0.8, -0.5], [0, -0.95], [0.8, -0.6], [long, 0], [long + 0.1, 0.55], [long - 0.4, 0.85], [0.3, 0.8], [-0.7, 0.6]]);
      h.blob(kind === 'dog' ? coat : belly, [[long - 0.45, -0.1], [long + 0.02, 0.1], [long + 0.08, 0.52], [long - 0.4, 0.76], [long - 0.7, 0.4]], 0);
      if (kind === 'dog') h.ball(look.ink, long, 0.08, 0.24, 0.2, 0, 0);
      if (kind === 'deer') h.ball(near(look, 4, 0.5), long + 0.04, 0.16, 0.2, 0.18, 0, 0);
      const ear = kind === 'donkey' ? 1.9 : 0.95;
      if (kind === 'dog') h.limb(mark, [[-0.35, -0.55], [-0.75, 0.1], [-0.6, 0.7]], [0.26, 0.34, 0.2]);
      else h.limb(coat, [[-0.35, -0.6], [-0.7, kind === 'donkey' ? -1.4 : -0.7], [kind === 'donkey' ? -0.55 : -1.3, -0.6 - ear * (kind === 'donkey' ? 1 : 0.1)]], [0.24, 0.28, 0.08]);
      if (kind === 'goat') h.limb(belly, [[0.9, 0.8], [0.7, 1.5]], [0.24, 0.05]);
    }
    const eye = distinct(coat, [look.ink, look.pale], 90);
    for (const x of kind === 'cat' ? [-0.4, 0.4] : [0.35]) {
      if (asleep) h.arc(eye, 0.14, x, -0.15, 0.22, 0.1, Math.PI - 0.1);
      else h.disc(eye, x, -0.12, 0.15, 0.19);
    }
    if (kind === 'cat') h.disc(near(look, 4, 0.5), 0, 0.2, 0.13, 0.09);
  }, low > 0.6 ? 0.55 : low * 0.25);
}

/** The drawing plane of a pattern: the middle of the canvas is its origin. */
function stage(ctx: Ctx, options: PatternOptions, look: Look, share: number, smallest: number, granularity: number, rim: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

// ── Tortoises from above, looking to the right. The shell is two units long. ─────────

interface Shell {
  color: string;
  plate: string;
  mark: string;
  skin: string;
  /** 0 rings, 1 stars, 2 dots, 3 stripes */
  kind: number;
  /** Turn of the head */
  look: number;
  asleep?: boolean;
}

const PLATES: readonly (readonly [number, number, number])[] = [[-0.56, 0, 0.27], [0, 0, 0.31], [0.56, 0, 0.27], [-0.3, -0.45, 0.25], [0.3, -0.45, 0.25], [-0.3, 0.45, 0.25], [0.3, 0.45, 0.25]];

function drawTortoise(pen: Pen, { color, plate, mark, skin, kind, look: gaze, asleep = false }: Shell) {
  const { look, pixel } = pen;
  const scales = deep(look, skin, 0.3);
  pen.limb(skin, [[-0.9, 0], [-1.28, 0.08]], [0.13, 0.03]);
  for (const [x, y, turn] of [[-0.62, -0.72, -2.2], [-0.62, 0.72, 2.2], [0.62, -0.72, -0.85], [0.62, 0.72, 0.85]]) {
    const [tx, ty] = polar(0.42, turn, x, y);
    pen.limb(skin, [[x, y], [tx, ty]], [0.2, 0.17]);
    if (pixel > 26) for (const k of [-0.5, 0, 0.5]) pen.disc(scales, ...polar(0.13, turn + k, tx, ty), 0.035);
  }
  const [hx, hy] = polar(0.52, gaze * 0.6, 0.9, 0);
  pen.limb(skin, [[0.8, 0], [hx, hy]], [0.17, 0.17]);
  pen.at(hx, hy, 1, (head) => {
    head.blob(skin, [[-0.2, -0.22], [0.08, -0.29], [0.36, -0.17], [0.42, 0], [0.36, 0.17], [0.08, 0.29], [-0.2, 0.22]]);
    const eye = distinct(skin, [look.ink, look.pale], 90);
    for (const s of [-1, 1]) {
      if (asleep) head.arc(eye, 0.05, 0.12, s * 0.15, 0.08, 0.2, Math.PI - 0.2);
      else head.disc(eye, 0.14, s * 0.15, 0.062);
    }
    if (pixel > 22) head.arc(eye, 0.04, 0.2, 0, 0.13, -0.8, 0.8);
  }, gaze);
  pen.ball(color, 0, 0, 1, 0.82);
  if (pixel < 9) {
    pen.disc(plate, 0, 0, 0.6, 0.45);
    return;
  }
  const rim = deep(look, color, 0.55);
  for (let i = 0; i < 14; i++) {
    const a = ((i + 0.5) / 14) * TAU;
    pen.line(rim, 0.045, [Math.cos(a) * 0.82, Math.sin(a) * 0.66], [Math.cos(a) * 0.98, Math.sin(a) * 0.8]);
  }
  for (const [x, y, r] of PLATES) {
    const corners = Array.from({ length: 6 }, (_, i) => polar(r * 1.04, (i / 6) * TAU + Math.PI / 6, x, y));
    pen.poly(plate, corners, 0.05);
    if (pixel < 18) continue;
    if (kind === 0) pen.poly(mark, corners.map(([a, b]) => [mix(x, a, 0.52), mix(y, b, 0.52)] as Dot), 0);
    else if (kind === 1) pen.poly(mark, Array.from({ length: 10 }, (_, i) => polar(r * (i % 2 ? 0.34 : 0.76), (i / 10) * TAU, x, y)), 0);
    else if (kind === 2) for (const [a, b] of [[-0.4, 0.1], [0.3, -0.35], [0.25, 0.4]]) pen.disc(mark, x + a * r, y + b * r, r * 0.21);
    else for (const k of [-0.42, 0, 0.42]) pen.line(mark, r * 0.2, [x + k * r, y - r * 0.55], [x + k * r, y + r * 0.55]);
  }
  pen.arc(withAlpha(look.pale, 0.55), 0.06, 0, 0, 0.8, -2.3, -1.75);
}

// ── What happens on the street. One unit is the short side of the picture. ─────────

interface Street {
  pen: Pen;
  look: Look;
  people: string[];
  wear: (k: number) => Wear;
  shell: (k: number, asleep?: boolean) => Shell;
  shade: string;
}
const TALL = 0.36;

function shadow({ pen, shade }: Street, x: number, y: number, rx: number, ry = rx * 0.32) {
  pen.disc(shade, x, y, rx, ry);
}
function big(street: Street, x: number, y: number, r: number, k: number, turn = 0, asleep = false, top?: (pen: Pen) => void) {
  street.pen.disc(street.shade, x + r * 0.12, y + r * 0.22, r * 1.12, r * 0.9);
  street.pen.at(x, y, r, (pen) => {
    drawTortoise(pen, street.shell(k, asleep));
    top?.(pen);
  }, turn, false, 0.07);
}
function wheel(pen: Pen, x: number, y: number, r: number, wood: string) {
  pen.ball(deep(pen.look, wood, 0.45), x, y, r);
  pen.disc(light(pen.look, wood, 0.55), x, y, r * 0.76);
  for (let i = 0; i < 4; i++) pen.line(deep(pen.look, wood, 0.3), r * 0.16, polar(r * 0.8, (i * Math.PI) / 4, x, y), polar(-r * 0.8, (i * Math.PI) / 4, x, y));
  pen.ball(wood, x, y, r * 0.24);
}

const SCENES: readonly ((street: Street) => void)[] = [
  (street) => { // The policeman stops the traffic for one that does not move
    const { pen, look, wear } = street;
    big(street, 0.2, 0.05, 0.13, 1, 0.12);
    shadow(street, -0.14, 0.12, 0.1);
    const blue = toned(look, near(look, 220, 0.3), 0.26);
    const officer = { ...wear(0), hat: 'cap' as const, hatColor: blue, top: blue, low: blue, trim: near(look, 46, 0.8), cloth: 3, legs: 'trousers' as const, sleeve: 0.95, style: 0 };
    const sign = near(look, 4, 0.46);
    person(pen, -0.14, 0.12, TALL, officer, { ...POSES.point, hands: [[0.24, -0.62], [-0.2, -1.02]], face: 0, mood: 'puff', arms: [-1, 1] }, true, {
      held: [null, (p) => {
        p.line(look.ink, 0.03, [0, 0.06], [0, -0.16]);
        p.ball(sign, 0, -0.26, 0.13);
        p.ball(look.pale, 0, -0.26, 0.085, 0.085, 0, 0);
        p.disc(sign, 0, -0.26, 0.05);
      }],
    });
  },
  (street) => { // A cart waits
    const { pen, look, wear, people } = street;
    const wood = near(look, 28, 0.5);
    shadow(street, 0.02, 0.13, 0.42, 0.045);
    pen.at(0.27, 0.12, 0.3, (p) => drawBeast(p, { kind: 'donkey', coat: lerpColor(look.ink, look.pale, 0.55), mark: lerpColor(look.ink, look.pale, 0.18), belly: look.pale }), 0, false, 0.035);
    pen.line(deep(look, wood, 0.35), 0.016, [-0.1, 0], [0.34, -0.03]);
    [-0.33, -0.22, -0.11].forEach((x, i) => pen.ball(people[i % people.length], x, -0.09 - (i % 2) * 0.03, 0.065, 0.055));
    pen.ball(people[1 % people.length], -0.27, -0.15, 0.06, 0.05);
    pen.box(wood, -0.42, -0.075, 0.4, 0.12, 0.012);
    for (const y of [-0.035, 0.005]) pen.line(deep(look, wood, 0.35), 0.008, [-0.41, y], [-0.03, y]);
    person(pen, -0.02, -0.07, TALL * 0.95, { ...wear(0), hat: 'straw', hatColor: near(look, 46, 0.76) }, { ...POSES.sit, hands: [[0.2, -0.2], [0.05, -0.5]], mood: 'sleep', nod: 0.2 });
    wheel(pen, -0.23, 0.06, 0.085, wood);
    big(street, 0.56, 0.1, 0.09, 2, 0.4);
  },
  (street) => { // A boy tries to find out which
    const { pen, look, wear } = street;
    shadow(street, -0.1, 0.1, 0.13);
    const glass = near(look, 200, 0.78);
    big(street, 0.19, 0.06, 0.1, 0, -0.2);
    person(pen, -0.12, 0.1, TALL * 0.95, { ...wear(0), child: true, legs: 'shorts' }, { ...POSES.crouch, hands: [[-0.02, -0.06], [0.33, -0.3]], mood: 'open' }, false, {
      held: [null, (p) => {
        p.limb(near(look, 28, 0.4), [[0, 0.03], [0.05, -0.07]], [0.022, 0.018]);
        p.ball(near(look, 46, 0.7), 0.12, -0.17, 0.12);
        p.disc(glass, 0.12, -0.17, 0.09);
        p.arc(look.pale, 0.02, 0.12, -0.17, 0.06, -2.4, -1.4);
      }],
    });
  },
  (street) => { // One has a flower pot on the back
    const { pen, look, wear } = street;
    const clay = near(look, 18, 0.5);
    const green = near(look, 130, 0.45);
    big(street, 0.15, 0.08, 0.14, 0, 0.05, false, (p) => {
      for (const [x, y, c] of [[-0.35, -1.35, 0], [0.1, -1.65, 1], [0.5, -1.25, 2]] as const) {
        p.limb(green, [[0.05, -0.5], [x * 0.7, -1], [x, y]], [0.05, 0.05, 0.04]);
        for (let i = 0; i < 6; i++) p.ball(street.people[c % street.people.length], ...polar(0.2, (i / 6) * TAU, x, y), 0.14);
        p.ball(near(look, 48, 0.85), x, y, 0.12);
      }
      for (const s of [-1, 1]) p.blob(green, [[0.05, -0.55], [s * 0.4, -0.95], [s * 0.62, -0.85], [s * 0.4, -0.6]]);
      p.poly(clay, [[-0.38, -0.5], [0.48, -0.5], [0.34, 0.12], [-0.24, 0.12]]);
      p.box(light(look, clay, 0.2), -0.45, -0.62, 1, 0.2, 0.05);
    });
    shadow(street, -0.2, 0.13, 0.09);
    person(pen, -0.2, 0.13, TALL, { ...wear(0), legs: 'skirt', hat: 'straw', hatColor: near(look, 46, 0.78) }, { ...POSES.hold, hands: [[0.26, -0.6], [0.29, -0.55]] }, false, {
      held: [null, (p) => {
        const tin = near(look, 205, 0.55);
        p.limb(tin, [[0.12, 0.02], [0.32, -0.12]], [0.03, 0.02]);
        p.box(tin, -0.06, -0.08, 0.2, 0.18, 0.03);
        p.arc(tin, 0.025, 0.02, -0.08, 0.08, Math.PI, TAU);
        for (let i = 0; i < 4; i++) p.line(near(look, 205, 0.75), 0.016, [0.34 + i * 0.035, -0.06 + i * 0.015], [0.37 + i * 0.045, 0.06 + i * 0.03]);
      }],
    });
  },
  (street) => { // Has slept through three market days
    const { pen, look, people, wear } = street;
    const moss = near(look, 110, 0.5);
    big(street, 0.1, 0.09, 0.14, 1, -0.1, true, (p) => {
      p.blob(moss, [[-0.9, -0.1], [-0.6, -0.55], [-0.1, -0.7], [0.1, -0.45], [-0.25, -0.2], [-0.4, 0.2], [-0.75, 0.3]]);
      for (const [x, y, r] of [[-0.55, -0.35, 0.2], [-0.18, -0.55, 0.15]]) {
        p.limb(look.pale, [[x, y], [x, y - r * 1.3]], [r * 0.32, r * 0.28]);
        p.form(near(look, 4, 0.5), (c) => c.ellipse(x, y - r * 1.2, r, r * 0.85, 0, Math.PI, TAU));
        p.disc(look.pale, x - r * 0.3, y - r * 1.55, r * 0.17);
        p.disc(look.pale, x + r * 0.35, y - r * 1.45, r * 0.14);
      }
      // A night cap
      const cap = people[0];
      p.blob(cap, [[1.18, -0.35], [1.02, -0.85], [0.6, -1.2], [0.25, -0.95], [0.75, -0.75], [1.05, 0.05]]);
      p.ball(look.pale, 0.25, -0.92, 0.14);
    });
    // A stall that grew around it
    const [x, y] = [-0.24, 0.11];
    const wood = near(look, 28, 0.46);
    for (const s of [-1, 1]) pen.box(wood, x + s * 0.16 - 0.01, y - 0.36, 0.02, 0.38, 0, 0.008);
    person(pen, x, y, TALL * 0.92, wear(0), POSES.wave);
    pen.box(wood, x - 0.18, y - 0.11, 0.36, 0.12, 0.01);
    for (let i = 0; i < 5; i++) pen.ball(people[(i + 1) % people.length], x - 0.13 + i * 0.065, y - 0.125, 0.034);
    for (let i = 0; i < 6; i++) pen.form(i % 2 ? look.pale : people[1 % people.length], (c) => {
      const from = x - 0.21 + i * 0.07;
      c.moveTo(from + 0.012, y - 0.44);
      c.lineTo(from + 0.058, y - 0.44);
      c.lineTo(from + 0.07, y - 0.33);
      c.arc(from + 0.035, y - 0.33, 0.035, 0, Math.PI);
      c.closePath();
    }, 0.008);
  },
  (street) => { // A dog has smelled something
    const { pen, look, people, wear } = street;
    big(street, 0.3, 0.09, 0.1, 2, 2.9);
    shadow(street, 0, 0.13, 0.13, 0.03);
    const coat = near(look, 30, 0.6);
    pen.at(0, 0.13, 0.27, (p) => drawBeast(p, { kind: 'dog', coat, mark: deep(look, coat, 0.45), belly: look.pale, low: 0.7, scarf: people[0] }), 0, false, 0.035);
    pen.stroke(people[0], 0.009, (c) => {
      c.moveTo(0.1, 0.02);
      c.quadraticCurveTo(-0.08, 0.02, -0.2, -0.1);
    });
    shadow(street, -0.28, 0.13, 0.09);
    person(pen, -0.28, 0.13, TALL * 0.95, wear(0), { ...POSES.hold, neck: [-0.06, -0.77] });
  },
  (street) => { // The most comfortable stone in town
    const { pen, look, wear, people } = street;
    big(street, 0, 0.1, 0.14, 0, 0.04);
    person(pen, -0.02, 0.0, TALL, { ...wear(0), hat: 'cap' }, { ...POSES.sit, hands: [[0.2, -0.26], [0.22, -0.2]] }, false, {
      held: [null, (p) => p.at(0.05, -0.04, 1, (book) => {
        for (const s of [-1, 1]) {
          book.poly(look.pale, [[0, -0.09], [s * 0.15, -0.14], [s * 0.15, 0.06], [0, 0.1]]);
          for (const k of [0, 1, 2]) book.line(lerpColor(look.ink, look.pale, 0.5), 0.014, [s * 0.03, -0.05 + k * 0.045], [s * 0.12, -0.08 + k * 0.045]);
        }
      })],
    });
    pen.at(-0.24, 0.13, 0.2, (p) => {
      p.ball(people[1 % people.length], 0, -0.2, 0.3, 0.2);
      p.box(near(look, 32, 0.6), -0.32, -0.22, 0.64, 0.24, [0.02, 0.02, 0.12, 0.12]);
      p.arc(near(look, 32, 0.45), 0.05, 0, -0.2, 0.3, Math.PI, TAU);
    }, 0, false, 0.04);
  },
];

// scheme-mode: semantic — bg and ink mixed for the stones, foregrounds for shells, clothes and flowers
export const cobblestoneTortoiseCrossing: PatternGenerator = {
  name: 'cobblestone-tortoise-crossing',
  displayName: 'Cobblestone Tortoise Crossing',
  description:
    'Some stones of this cobbled street have legs: tortoises sit in the arched courses, a cart waits, a boy looks through a magnifying glass, one tortoise carries a flower pot and a policeman stops the traffic for one that does not move.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stoneSize = getParam(options, paramDefs, 'stoneSize');
    const tortoises = getParam(options, paramDefs, 'tortoises');
    const street = getParam(options, paramDefs, 'street');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const [slideX, slideY, firstScene, sceneStep, order] = rolls(forkRand(rand), 5);
    const stoneAt = forkPlaces(rand);
    const sceneAt = forkPlaces(rand);

    ctx.save();
    const { pen, halfX, halfY } = stage(ctx, options, look, 0.84, 170, getParam(options, paramDefs, 'granularity'), 0.009);
    const level = (value: number) => (night ? value * 0.42 + 0.08 : value);
    const joint = night ? toned(look, lerpColor(bg, ink, 0.3), 0.05) : toned(look, lerpColor(bg, ink, 0.5), 0.36);
    const stone = (by: number, tint: string, amount: number) => toned(look, lerpColor(lerpColor(ink, pale, 0.6), tint, amount), level(by));
    const stones = [0.74, 0.66, 0.82, 0.7, 0.6, 0.78].map((by, i) => stone(by, brights[i % brights.length], single ? 0 : 0.16));
    const grass = near(look, 110, night ? 0.4 : 0.46);
    const shells = brights.map((color) => toned(look, color, single ? (night ? 0.75 : 0.16) : night ? 0.56 : 0.42));
    const people = brights.map((color) => toned(look, color, single ? 0.4 : night ? 0.62 : 0.46));
    const skins = single ? [lerpColor(ink, pale, night ? 0.88 : 0.34)] : [near(look, 90, night ? 0.66 : 0.52), near(look, 46, night ? 0.74 : 0.6), near(look, 150, night ? 0.6 : 0.46)];
    const shellOf = (roll: number, more: number, turn: number, asleep = false): Shell => {
      const color = shells[wrap(Math.floor(roll * shells.length), shells.length)];
      const plate = distinct(color, [shells[wrap(Math.floor(roll * shells.length) + 1 + Math.floor(more * 2), shells.length)], light(look, color, 0.5), pale, ink], 70);
      return { color, plate, mark: distinct(plate, [pale, color, ink], 80), skin: pick(skins, more), kind: Math.floor(more * 4), look: (turn - 0.5) * 1.1, asleep };
    };

    // Stories come last, but the stones keep their places clear of other tortoises
    const stories: (() => void)[] = [];
    const taken: Dot[] = [];
    const [across, down] = [1.02, 0.7];
    const stride = pick([1, 2, 3, 4], sceneStep);
    const [sx, sy] = [(slideX * 7 % 1 - 0.5) * across, (slideY * 5 % 1 - 0.5) * 0.3];
    for (let row = Math.floor((-halfY - sy) / down); row * down + sy < halfY + 0.45; row++) {
      for (let col = Math.floor((-halfX - sx) / across) - 1; col * across + sx < halfX + 1.2; col++) {
        const [dx, dy, there, side, shellRoll] = rolls(sceneAt(row, col), 5);
        const x = sx + (col + (wrap(row, 2) ? 0.5 : 0)) * across + (dx - 0.5) * 0.16;
        const y = sy + row * down + (dy - 0.5) * 0.12;
        if (Math.abs(x) > halfX + 0.7 || y < -halfY - 0.3 || (there >= street && wrap(row + col, 3) !== 0)) continue;
        const scene = SCENES[wrap((col + row * 3) * stride + Math.floor(firstScene * SCENES.length), SCENES.length)];
        taken.push([x, y]);
        stories.push(() => pen.at(x, y, 1, (p) => scene({
          pen: p,
          look,
          people,
          shade: withAlpha(ink, 0.32),
          wear: (k) => wearOf(look, sceneAt(row, col, 10 + k), stones[0], people),
          shell: (k, asleep) => shellOf((shellRoll + k * 0.31) % 1, (shellRoll * 3 + k * 0.4) % 1, 0.4, asleep),
        }), 0, side < 0.5));
      }
    }

    // Stones in arched courses, side by side
    pen.flat(joint, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    const band = 1.24;
    const count = Math.round(8 / stoneSize);
    const [w, h] = [band / count, 0.118 * stoneSize];
    const [ox, oy] = [(slideX - 0.5) * band, (slideY - 0.5) * h];
    const arch = 0.2;
    const hidden: { x: number; y: number; turn: number; roll: readonly number[] }[] = [];
    const shift = Math.floor(order * 7);
    const drawGrass = pen.pixel > 170;
    for (let b = Math.floor((-halfX - ox) / band) - 1; b * band + ox < halfX + w; b++) {
      for (let r = Math.floor((-halfY - oy) / h) - 1; (r - 1) * h + oy < halfY + arch + h; r++) {
        for (let c = 0; c < count; c++) {
          const u = ((c + 0.5 + (wrap(r, 2) ? 0.22 : -0.22)) / count) * 2 - 1;
          const [x, y] = [ox + (b + (u + 1) / 2) * band, oy + r * h - arch * (1 - u * u)];
          if (x < -halfX - w || x > halfX + w || y < -halfY - h || y > halfY + h) continue;
          const roll = rolls(stoneAt(b, r, c), 9);
          const turn = Math.atan2(arch * 2 * u * 2, band);
          if (wrap(b * count + c + r * 3 + shift, 7) === 0 && roll[0] < 0.12 + tortoises * 0.88 && !taken.some(([a, d]) => Math.abs(a - x) < 0.4 && y - d > -0.3 && y - d < 0.24)) {
            hidden.push({ x, y, turn, roll: roll.slice(1) });
            continue;
          }
          const tone = stones[Math.floor(roll[1] * stones.length)];
          const [hw, hh] = [w * (0.43 + roll[2] * 0.045), h * (0.43 + roll[3] * 0.045)];
          pen.at(x, y, 1, (p) => {
            p.box(tone, -hw, -hh, hw * 2, hh * 2, Math.min(hw, hh) * (0.62 + roll[4] * 0.3), 0.006);
            p.flat(light(look, tone, night ? 0.16 : 0.42), -hw * 0.68, -hh * 0.72, hw * (0.7 + roll[5] * 0.4), hh * 0.3, hh * 0.15);
          }, turn + (roll[6] - 0.5) * 0.1);
          if (drawGrass && roll[7] < 0.16) for (const k of [-0.35, 0, 0.35]) pen.limb(grass, [[x - w / 2, y + h * 0.5], [x - w / 2 + k * 0.05, y + h * 0.1]], [0.007, 0.002], 0);
        }
      }
    }
    for (const { x, y, turn, roll } of hidden) {
      const flip = roll[0] < 0.5 ? Math.PI : 0;
      const askew = roll[1] < 0.22 ? (roll[1] - 0.11) * 9 : (roll[1] - 0.6) * 0.5;
      const r = Math.min(w, h * 1.25) * 0.56;
      pen.disc(withAlpha(ink, 0.3), x + r * 0.1, y + r * 0.18, r * 1.1, r * 0.92, turn);
      pen.at(x, y, r, (p) => drawTortoise(p, shellOf(roll[2], roll[3], roll[4], roll[5] < 0.18)), turn + flip + askew, false, 0.08);
    }

    for (const draw of stories) draw();
    ctx.restore();
  },
};
