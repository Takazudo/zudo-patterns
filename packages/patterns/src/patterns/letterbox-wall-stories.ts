import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boxSize', label: 'Box Size', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'post', label: 'Post', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'street', label: 'Street', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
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

function drawCat(pen: Pen, fur: string, dark: string, pose: 'sit' | 'sleep' | 'walk' | 'reach') {
  const { look } = pen;
  const head = (x: number, y: number, shut = false) => pen.at(x, y, 0.24, (h) => {
    h.poly(fur, [[-0.95, -0.2], [-0.85, -1.35], [-0.2, -0.85], [0.2, -0.85], [0.85, -1.35], [0.95, -0.2]]);
    h.ball(fur, 0, 0, 1.02, 0.86);
    h.facet(fur, [-0.8, -0.2], [-0.7, -0.95], [0.7, -0.95], [0.8, -0.2]);
    if (shut) for (const side of [-1, 1]) h.arc(dark, 0.12, side * 0.42, -0.08, 0.2, 0.2, Math.PI - 0.2);
    else for (const side of [-1, 1]) h.disc(dark, side * 0.42, -0.02, 0.13, 0.2);
    h.facet(near(look, 350, 0.6), [-0.13, 0.22], [0.13, 0.22], [0, 0.38]);
    if (h.pixel > 16) for (const side of [-1, 1]) for (const dy of [0.22, 0.42]) h.line(dark, 0.05, [side * 0.55, dy], [side * 1.25, dy + (dy - 0.32) * 0.8]);
  }, 0, false, 0.1);
  if (pose === 'sleep') {
    pen.ball(fur, 0, -0.24, 0.52, 0.25);
    for (const x of [-0.14, 0.04, 0.22]) pen.curve(dark, 0.04, [[x, -0.47 + Math.abs(x) * 0.05], [x + 0.05, -0.38], [x + 0.03, -0.3]]);
    pen.limb(fur, [[-0.42, -0.14], [-0.4, -0.03], [0.05, -0.02], [0.26, -0.05]], [0.06, 0.07, 0.065, 0.05]);
    head(0.4, -0.24, true);
  } else if (pose === 'sit') {
    pen.limb(fur, [[-0.24, -0.08], [-0.5, -0.06], [-0.56, -0.3], [-0.46, -0.42]], [0.06, 0.06, 0.055, 0.04]);
    pen.form(fur, (c) => {
      c.moveTo(-0.3, 0);
      c.bezierCurveTo(-0.46, -0.4, -0.12, -0.5, -0.04, -0.78);
      c.lineTo(0.22, -0.78);
      c.quadraticCurveTo(0.3, -0.4, 0.26, 0);
      c.closePath();
    });
    pen.line(dark, 0.02, [0.12, 0], [0.12, -0.26]);
    head(0.1, -0.88);
  } else if (pose === 'walk') {
    pen.limb(fur, [[-0.4, -0.42], [-0.62, -0.56], [-0.6, -0.86], [-0.48, -0.94]], [0.05, 0.05, 0.05, 0.035]);
    for (const [x, to] of [[-0.3, -0.38], [0.22, 0.32]]) pen.limb(deep(look, fur, 0.2), [[x, -0.34], [to, 0]], [0.07, 0.05]);
    pen.blob(fur, [[-0.42, -0.5], [0, -0.52], [0.36, -0.56], [0.36, -0.3], [0, -0.24], [-0.4, -0.26]]);
    for (const [x, to] of [[-0.28, -0.2], [0.26, 0.18]]) pen.limb(fur, [[x, -0.34], [to, 0]], [0.075, 0.05]);
    for (const x of [-0.2, -0.02, 0.16]) pen.line(dark, 0.04, [x, -0.52], [x + 0.02, -0.4]);
    head(0.46, -0.68);
  } else {
    // Stands on its hind legs with a paw up
    pen.limb(fur, [[-0.1, -0.12], [-0.4, -0.04], [-0.6, -0.16], [-0.58, -0.36]], [0.05, 0.05, 0.05, 0.035]);
    pen.limb(fur, [[-0.04, -0.2], [0, 0]], [0.11, 0.06]);
    pen.limb(fur, [[0.08, -0.7], [0.32, -0.98], [0.36, -1.18]], [0.06, 0.05, 0.055]);
    pen.limb(fur, [[-0.06, -0.24], [0.02, -0.52], [0.06, -0.78]], [0.17, 0.14, 0.11]);
    pen.limb(fur, [[0.06, -0.7], [0.24, -0.6], [0.32, -0.7]], [0.06, 0.05, 0.05]);
    head(0.02, -0.98);
  }
}

function drawDog(pen: Pen, fur: string, dark: string, collar: string, sits = false) {
  const { look } = pen;
  if (sits) {
    pen.limb(fur, [[-0.26, -0.1], [-0.46, -0.16], [-0.54, -0.36]], [0.05, 0.05, 0.03]);
    pen.form(fur, (c) => {
      c.moveTo(-0.34, 0);
      c.bezierCurveTo(-0.42, -0.4, -0.06, -0.46, 0, -0.74);
      c.lineTo(0.24, -0.74);
      c.quadraticCurveTo(0.3, -0.36, 0.24, 0);
      c.closePath();
    });
  } else {
    pen.limb(fur, [[-0.42, -0.5], [-0.6, -0.66], [-0.62, -0.84]], [0.05, 0.045, 0.025]);
    for (const [x, to] of [[-0.34, -0.46], [0.24, 0.36]]) pen.limb(deep(look, fur, 0.22), [[x, -0.36], [to, 0]], [0.08, 0.05]);
    pen.blob(fur, [[-0.46, -0.56], [0, -0.56], [0.36, -0.66], [0.4, -0.36], [0.02, -0.28], [-0.42, -0.28]]);
    for (const [x, to] of [[-0.32, -0.24], [0.28, 0.18]]) pen.limb(fur, [[x, -0.38], [to, 0]], [0.085, 0.05]);
  }
  const [hx, hy] = sits ? [0.14, -0.86] : [0.46, -0.82];
  pen.line(collar, 0.07, [hx - 0.16, hy + 0.18], [hx + 0.06, hy + 0.2]);
  pen.blob(fur, [[hx - 0.2, hy - 0.12], [hx, hy - 0.22], [hx + 0.16, hy - 0.1], [hx + 0.42, hy - 0.02], [hx + 0.42, hy + 0.1], [hx + 0.1, hy + 0.18], [hx - 0.18, hy + 0.12]]);
  pen.ball(dark, hx + 0.42, hy, 0.05, 0.04, 0, 0);
  pen.disc(dark, hx + 0.1, hy - 0.06, 0.028, 0.036);
  pen.limb(deep(look, fur, 0.4), [[hx - 0.1, hy - 0.14], [hx - 0.2, hy + 0.04], [hx - 0.16, hy + 0.2]], [0.05, 0.075, 0.05]);
}

/** A pigeon, a sparrow or a gull: about one unit long */
function drawBird(pen: Pen, body: string, wing: string, beak: string, pecks = false) {
  const { look } = pen;
  for (const x of [-0.04, 0.1]) pen.line(beak, 0.035, [x, -0.18], [x + 0.02, 0]);
  pen.blob(body, [[-0.72, -0.32], [-0.3, -0.52], [0.1, -0.6], [0.34, -0.5], [0.36, -0.28], [0.1, -0.13], [-0.26, -0.16]]);
  const [hx, hy] = pecks ? [0.5, -0.2] : [0.32, -0.7];
  pen.limb(body, [[0.2, -0.42], [hx, hy]], [0.17, 0.14]);
  pen.facet(beak, [hx + 0.1, hy - 0.07], [hx + (pecks ? 0.22 : 0.32), hy + (pecks ? 0.16 : 0.02)], [hx + 0.08, hy + 0.08]);
  pen.disc(look.ink, hx + 0.04, hy - 0.03, 0.032);
  pen.blob(wing, [[-0.62, -0.3], [-0.2, -0.5], [0.16, -0.44], [0.08, -0.26], [-0.24, -0.22]]);
}

interface Yard {
  look: Look;
  line: string;
  /** The box itself, its lid, and a third colour */
  a: string;
  b: string;
  c: string;
  gold: string;
  steel: string;
  red: string;
  wood: string;
  leaf: string;
  paper: string;
  /** Has post */
  full: boolean;
  colors: readonly string[];
  wear: (k: number) => Wear;
}
type Thing = (pen: Pen, yard: Yard) => void;

/** An envelope without a word on it */
function letter(pen: Pen, { look, line, paper }: Yard, x: number, y: number, size: number, turn: number, stamp: string, tone = paper) {
  pen.at(x, y, size, (p) => {
    p.box(tone, -0.5, -0.33, 1, 0.66, 0.04);
    p.line(deep(look, tone, 0.45), 0.045, [-0.47, -0.3], [0, 0.06], [0.47, -0.3]);
    p.flat(stamp, 0.26, 0.06, 0.16, 0.2);
    if (p.pixel > 90) p.line(line, 0.02, [0.24, 0.2], [0.44, 0.1]);
  }, turn, false, 0.07);
}
const slot = (pen: Pen, { line }: Yard, x: number, y: number, w: number) => pen.flat(line, x - w / 2, y - 0.03, w, 0.06, 0.02);
/** Post that sticks out of a slot */
const stuffed = (pen: Pen, yard: Yard, x: number, y: number, size: number) => {
  if (!yard.full) return;
  letter(pen, yard, x + 0.05, y - 0.03, size, 0.3, yard.red, light(yard.look, yard.b, 0.7));
  letter(pen, yard, x - 0.05, y - 0.02, size, -0.22, yard.colors[1 % yard.colors.length]);
};
const parcel = (pen: Pen, { wood, look, red }: Yard, x: number, y: number, w: number, h: number, tone = wood) => {
  pen.box(tone, x - w / 2, y - h, w, h, 0.015);
  pen.line(light(look, tone, 0.5), 0.03, [x - w * 0.12, y - 0.02], [x - w * 0.12, y - h + 0.02]);
  pen.line(light(look, tone, 0.5), 0.03, [x - w / 2 + 0.02, y - h * 0.5], [x + w / 2 - 0.02, y - h * 0.5]);
  pen.flat(red, x + w * 0.2, y - h * 0.86, 0.07, 0.08);
};

/** A box is about 0.8 wide and high, with its middle at the origin. The first number is the room for its shade. */
const BOXES: readonly (readonly [readonly [number, number, number, number, number], Thing])[] = [
  // Let to a family of birds
  [[-0.32, -0.22, 0.64, 0.56, 0.02], (pen, yard) => {
    const { look, line, a, b, gold, red, wood } = yard;
    pen.box(a, -0.3, -0.2, 0.6, 0.54, 0.02);
    pen.ball(line, 0, 0.06, 0.24, 0.17);
    for (const [x, y] of [[-0.13, 0.02], [0, -0.03], [0.13, 0.02]]) {
      pen.ball(gold, x, y + 0.02, 0.068, 0.082, 0, 0.018);
      pen.line(gold, 0.014, [x, y - 0.06], [x + 0.02, y - 0.09]);
      for (const s of [-1, 1]) pen.disc(line, x + s * 0.034, y - 0.004, 0.013);
      pen.poly(red, [[x - 0.026, y + 0.026], [x, y + 0.008], [x + 0.026, y + 0.026], [x, y + 0.052]], 0.01);
    }
    for (let i = 0; i < 9; i++) pen.line(i % 2 ? wood : light(look, wood, 0.4), 0.026, [-0.22 + i * 0.05, 0.12 + (i % 3) * 0.02], [-0.16 + i * 0.045, 0.2 - (i % 2) * 0.03]);
    pen.poly(b, [[-0.42, -0.16], [0, -0.44], [0.42, -0.16], [0.34, -0.12], [-0.34, -0.12]]);
    pen.at(0.14, -0.3, 0.32, (p) => drawBird(p, look.pale, b, gold), 0, true, 0.06);
  }],
  // Has teeth
  [[-0.34, -0.36, 0.68, 0.72, 0.12], (pen, yard) => {
    const { look, line, a, b, red } = yard;
    pen.box(a, -0.34, -0.36, 0.68, 0.72, [0.3, 0.3, 0.06, 0.06]);
    pen.flat(light(look, a, 0.3), -0.26, -0.22, 0.05, 0.2, 0.02);
    for (const s of [-1, 1]) {
      pen.ball(look.pale, s * 0.13, -0.16, 0.085, 0.09);
      pen.disc(line, s * 0.13 + 0.02, -0.14, 0.036);
      pen.arc(deep(look, a, 0.6), 0.032, s * 0.13, -0.2 - (s > 0 ? 0.03 : 0), 0.11, Math.PI * 1.25, Math.PI * 1.75);
    }
    letter(pen, yard, 0.05, 0.22, 0.38, 0.5, red, yard.paper);
    pen.box(line, -0.28, 0.0, 0.56, 0.17, 0.05);
    for (let i = 0; i < 6; i++) {
      const x = -0.26 + i * 0.087;
      pen.facet(look.pale, [x, 0.0], [x + 0.086, 0.0], [x + 0.043, 0.085]);
      if (i < 5) pen.facet(look.pale, [x + 0.043, 0.17], [x + 0.13, 0.17], [x + 0.086, 0.09]);
    }
    pen.line(b, 0.03, [-0.3, 0.3], [0.3, 0.3]);
  }],
  // Nobody has emptied it since spring
  [[-0.28, -0.3, 0.6, 0.6, 0.04], (pen, yard) => {
    const { look, line, a, b, colors, red } = yard;
    pen.box(a, -0.28, -0.3, 0.56, 0.6, 0.04);
    pen.box(line, -0.22, -0.2, 0.44, 0.42, 0.02);
    pen.poly(b, [[0.24, -0.22], [0.44, -0.16], [0.44, 0.3], [0.24, 0.24]]);
    const heap = yard.full ? 12 : 3;
    for (let i = 0; i < heap; i++) {
      const [x, y] = [Math.sin(i * 2.4) * (0.1 + i * 0.016), -0.16 + i * 0.056];
      letter(pen, yard, x, y, 0.3, Math.sin(i * 5.1) * 0.7, [red, colors[i % colors.length]][i % 2], [yard.paper, light(look, b, 0.65), yard.paper, light(look, a, 0.72)][i % 4]);
    }
    pen.box(b, -0.33, -0.38, 0.66, 0.1, 0.05);
  }],
  // Two storeys lower down live the ants
  [[-0.1, -0.12, 0.2, 0.2, 0.02], (pen, yard) => {
    const { line, a, b, red, paper } = yard;
    pen.box(a, -0.1, -0.1, 0.2, 0.18, 0.02, 0.018);
    pen.poly(b, [[-0.14, -0.09], [0, -0.2], [0.14, -0.09]], 0.018);
    pen.flat(line, -0.05, -0.03, 0.1, 0.025);
    pen.line(line, 0.014, [0.1, 0.02], [0.17, 0.02], [0.17, -0.08]);
    pen.facet(red, [0.17, -0.09], [0.24, -0.065], [0.17, -0.04]);
    for (let i = 0; i < 8; i++) {
      const [x, y] = [-0.42 + i * 0.12, 0.27 + Math.sin(i * 1.3) * 0.025];
      pen.disc(line, x - 0.028, y, 0.02, 0.015);
      pen.disc(line, x, y - 0.003, 0.012);
      pen.disc(line, x + 0.022, y - 0.006, 0.014);
      for (const d of [-0.014, 0, 0.014]) pen.line(line, 0.007, [x + d, y], [x + d * 1.8, y + 0.03]);
      if (i % 2) pen.box(paper, x - 0.03, y - 0.055, 0.06, 0.038, 0, 0.01);
    }
    pen.line(line, 0.012, [0, 0.08], [-0.03, 0.26]);
    pen.line(line, 0.012, [0.04, 0.08], [0.02, 0.26]);
    for (const t of [0.13, 0.18, 0.23]) pen.line(line, 0.01, [-0.02 - (t - 0.13) * 0.1, t], [0.03, t]);
  }],
  // The tunnel with a flag
  [[-0.36, -0.26, 0.72, 0.5, 0.1], (pen, yard) => {
    const { look, line, a, b, red } = yard;
    pen.poly(yard.wood, [[-0.06, 0.2], [0.1, 0.2], [0.06, 0.42], [-0.02, 0.42]]);
    pen.form(a, (c) => {
      c.moveTo(-0.12, -0.28);
      c.lineTo(0.28, -0.24);
      c.quadraticCurveTo(0.42, -0.18, 0.42, 0);
      c.lineTo(0.42, 0.2);
      c.lineTo(-0.12, 0.24);
      c.closePath();
    });
    pen.line(light(look, a, 0.35), 0.035, [0.0, -0.21], [0.26, -0.18]);
    pen.form(b, (c) => {
      c.moveTo(-0.38, 0.24);
      c.lineTo(-0.38, -0.04);
      c.bezierCurveTo(-0.38, -0.36, 0.06, -0.36, 0.06, -0.04);
      c.lineTo(0.06, 0.24);
      c.closePath();
    });
    if (yard.full) {
      pen.form(line, (c) => {
        c.moveTo(-0.32, 0.18);
        c.lineTo(-0.32, -0.02);
        c.bezierCurveTo(-0.32, -0.27, 0, -0.27, 0, -0.02);
        c.lineTo(0, 0.18);
        c.closePath();
      }, 0);
      for (const [x, y, t] of [[-0.12, 0.05, -0.2], [-0.2, 0.0, 0.3], [-0.14, 0.12, 0.05]]) letter(pen, yard, x, y, 0.3, t, red);
    } else pen.disc(yard.gold, -0.16, 0.02, 0.04);
    pen.line(line, 0.05, [0.24, 0.02], [0.24, -0.36]);
    pen.poly(red, [[0.24, -0.4], [0.42, -0.4], [0.42, -0.26], [0.24, -0.26]]);
  }],
  // With a hood against the rain
  [[-0.26, -0.4, 0.54, 0.82, 0.24], (pen, yard) => {
    const { look, line, a, b, gold } = yard;
    pen.box(a, -0.25, -0.36, 0.5, 0.76, [0.22, 0.22, 0.05, 0.05]);
    pen.form(b, (c) => {
      c.moveTo(-0.34, -0.16);
      c.bezierCurveTo(-0.34, -0.56, 0.34, -0.56, 0.34, -0.16);
      c.quadraticCurveTo(0, -0.28, -0.34, -0.16);
    });
    stuffed(pen, yard, 0, -0.12, 0.34);
    pen.box(deep(look, a, 0.2), -0.21, -0.09, 0.42, 0.09, 0.03);
    pen.box(look.pale, -0.14, 0.09, 0.28, 0.16, 0.02);
    pen.ball(gold, 0, 0.17, 0.045);
    pen.disc(line, 0, 0.17, 0.016);
    pen.line(deep(look, a, 0.3), 0.024, [-0.19, 0.32], [0.19, 0.32]);
  }],
  // A fish who likes post
  [[-0.4, -0.22, 0.76, 0.46, 0.2], (pen, yard) => {
    const { look, line, a, b } = yard;
    pen.poly(b, [[0.22, 0], [0.46, -0.24], [0.4, 0], [0.46, 0.24]]);
    pen.blob(b, [[-0.08, -0.2], [0.02, -0.36], [0.2, -0.32], [0.16, -0.14]]);
    if (yard.full) letter(pen, yard, -0.42, 0.06, 0.3, -0.2, yard.red);
    pen.blob(a, [[-0.4, -0.02], [-0.26, -0.2], [-0.02, -0.26], [0.2, -0.14], [0.3, 0], [0.2, 0.14], [-0.02, 0.25], [-0.26, 0.18], [-0.38, 0.1], [-0.3, 0.04]]);
    for (const [x, y] of [[0.0, -0.1], [0.0, 0.08], [0.1, -0.01], [0.18, -0.07], [0.18, 0.07], [-0.08, 0.0]]) pen.arc(light(look, a, 0.45), 0.026, x, y, 0.06, -1.2, 1.2);
    pen.ball(look.pale, -0.22, -0.08, 0.055);
    pen.disc(line, -0.23, -0.08, 0.026);
    pen.disc(b, -0.1, 0.12, 0.06, 0.035, 0.5);
  }],
  // A house of its own
  [[-0.3, -0.24, 0.6, 0.62, 0.02], (pen, yard) => {
    const { look, line, a, b, gold, red } = yard;
    pen.box(red, 0.12, -0.44, 0.1, 0.24, 0.01);
    pen.box(a, -0.28, -0.18, 0.56, 0.54, 0.01);
    pen.poly(b, [[-0.38, -0.14], [-0.2, -0.4], [0.2, -0.4], [0.38, -0.14]]);
    for (const x of [-0.2, -0.07, 0.07, 0.2]) pen.line(deep(look, b, 0.3), 0.02, [x * 0.8, -0.38], [x * 1.4, -0.16]);
    for (const x of [-0.16, 0.16]) {
      pen.box(gold, x - 0.07, -0.08, 0.14, 0.13, 0.01);
      pen.line(line, 0.018, [x, -0.08], [x, 0.05]);
    }
    stuffed(pen, yard, 0, 0.14, 0.26);
    pen.box(deep(look, a, 0.28), -0.17, 0.16, 0.34, 0.07, 0.02);
    pen.flat(look.pale, -0.28, 0.29, 0.56, 0.07);
    for (let i = 0; i < 6; i++) pen.disc(i % 2 ? red : gold, -0.23 + i * 0.092, 0.28, 0.026);
  }],
  // The whole staircase, and a mouse on the ground floor
  [[-0.4, -0.34, 0.8, 0.68, 0.02], (pen, yard) => {
    const { look, line, colors, steel, b } = yard;
    pen.box(steel, -0.4, -0.36, 0.8, 0.7, 0.03);
    for (let i = 0; i < 6; i++) {
      const [x, y] = [-0.35 + (i % 3) * 0.24, -0.31 + Math.floor(i / 3) * 0.31];
      if (i === 4) {
        pen.box(line, x, y, 0.21, 0.27, 0.01, 0.016);
        pen.ball(lerpColor(steel, line, 0.35), x + 0.1, y + 0.2, 0.066, 0.076, 0, 0.016);
        for (const s of [-1, 1]) {
          pen.ball(lerpColor(steel, line, 0.35), x + 0.1 + s * 0.055, y + 0.13, 0.034, 0.034, 0, 0.014);
          pen.disc(line, x + 0.1 + s * 0.026, y + 0.19, 0.011);
        }
        pen.disc(yard.red, x + 0.1, y + 0.225, 0.013);
        continue;
      }
      const tone = colors[i % colors.length];
      if (yard.full && i !== 2) letter(pen, yard, x + 0.105, y + 0.05, 0.17, (i % 2 ? 1 : -1) * 0.16, b);
      pen.box(tone, x, y + 0.045, 0.21, 0.225, 0.012, 0.016);
      pen.line(line, 0.022, [x + 0.04, y + 0.1], [x + 0.17, y + 0.1]);
      pen.disc(light(look, tone, 0.6), x + 0.165, y + 0.2, 0.014);
    }
  }],
  // The left boot, since the right one was lost
  [[-0.24, -0.36, 0.46, 0.68, 0.06], (pen, yard) => {
    const { look, a, b, gold } = yard;
    if (yard.full) for (const [x, y, t] of [[-0.18, -0.4, -0.35], [0.0, -0.42, 0.18], [-0.08, -0.34, 1.4]]) letter(pen, yard, x, y, 0.32, t, yard.red);
    pen.form(a, (c) => {
      c.moveTo(-0.26, -0.36);
      c.lineTo(0.12, -0.36);
      c.quadraticCurveTo(0.08, -0.08, 0.14, 0.06);
      c.bezierCurveTo(0.4, 0.06, 0.46, 0.2, 0.44, 0.34);
      c.lineTo(-0.24, 0.34);
      c.quadraticCurveTo(-0.3, 0.1, -0.26, -0.36);
    });
    pen.line(deep(look, a, 0.5), 0.05, [-0.24, 0.33], [0.43, 0.33]);
    pen.line(b, 0.07, [-0.24, -0.3], [0.09, -0.3]);
    pen.line(light(look, a, 0.4), 0.035, [-0.16, -0.18], [-0.18, 0.1]);
    pen.ball(gold, -0.08, -0.2, 0.035);
  }],
  // On a rope, from the fourth floor
  [[-0.28, -0.02, 0.56, 0.36, 0.08], (pen, yard) => {
    const { look, line, wood, a, gold } = yard;
    const weave = light(look, wood, 0.25);
    pen.line(wood, 0.024, [-0.03, -0.62], [0, -0.28]);
    pen.disc(line, -0.03, -0.62, 0.03);
    pen.line(line, 0.014, [0.27, -0.06], [0.36, -0.16]);
    pen.arc(wood, 0.04, 0, -0.02, 0.27, Math.PI, TAU);
    if (yard.full) for (const [x, y, t] of [[-0.13, -0.06, -0.3], [0.1, -0.07, 0.25], [0, -0.1, 0.02]]) letter(pen, yard, x, y, 0.3, t, yard.red);
    const shape = (c: Ctx) => {
      c.moveTo(-0.32, 0);
      c.lineTo(0.32, 0);
      c.quadraticCurveTo(0.28, 0.32, 0.18, 0.34);
      c.lineTo(-0.18, 0.34);
      c.quadraticCurveTo(-0.28, 0.32, -0.32, 0);
    };
    pen.form(weave, shape);
    pen.clip(shape, () => {
      for (let j = 0; j < 4; j++) for (let i = 0; i < 7; i++) if ((i + j) % 2) pen.flat(wood, -0.32 + i * 0.092, 0.02 + j * 0.082, 0.092, 0.082);
    });
    pen.line(a, 0.06, [-0.31, 0.015], [0.31, 0.015]);
    pen.ball(gold, 0.36, -0.12, 0.05, 0.055);
    pen.disc(line, 0.36, -0.055, 0.016);
  }],
  // It has met a ball, twice
  [[-0.32, -0.3, 0.62, 0.62, 0.06], (pen, yard) => {
    const { look, line, a, b } = yard;
    pen.at(0, 0, 1, (p) => {
      p.form(a, (c) => {
        c.moveTo(-0.3, -0.24);
        c.lineTo(0.28, -0.3);
        c.quadraticCurveTo(0.2, -0.06, 0.32, 0.04);
        c.lineTo(0.28, 0.32);
        c.lineTo(-0.08, 0.3);
        c.quadraticCurveTo(-0.14, 0.18, -0.22, 0.31);
        c.lineTo(-0.32, 0.3);
        c.closePath();
      });
      p.poly(b, [[-0.36, -0.2], [-0.24, -0.38], [0.3, -0.42], [0.36, -0.26], [0.02, -0.18]]);
      stuffed(p, yard, 0.0, -0.06, 0.28);
      p.poly(deep(look, a, 0.24), [[-0.22, -0.05], [0.18, -0.08], [0.18, 0.0], [-0.22, 0.04]]);
      p.arc(deep(look, a, 0.45), 0.026, 0.13, 0.15, 0.08, 2.4, 5);
      for (const t of [0.5, -0.5]) p.at(-0.12, 0.16, 1, (q) => {
        q.box(light(look, near(look, 28, 0.72), 0.3), -0.12, -0.035, 0.24, 0.07, 0.035, 0.018);
        for (const x of [-0.02, 0.02]) q.disc(line, x, 0, 0.007);
      }, t);
    }, -0.13);
  }],
  // Knitted for the winter
  [[-0.3, -0.3, 0.6, 0.64, 0.1], (pen, yard) => {
    const { look, a, b, c: third } = yard;
    const body = (c: Ctx) => c.roundRect(-0.3, -0.26, 0.6, 0.6, [0.2, 0.2, 0.05, 0.05]);
    pen.form(a, body);
    pen.clip(body, () => {
      for (const [k, tone] of [b, look.pale, third, b].entries()) pen.flat(tone, -0.32, -0.2 + k * 0.15, 0.64, 0.075);
      for (let j = 0; j < 8; j++) for (let i = 0; i < 9; i++) pen.line(deep(look, a, 0.3), 0.012, [-0.3 + i * 0.075, -0.24 + j * 0.075], [-0.2625 + i * 0.075, -0.205 + j * 0.075], [-0.225 + i * 0.075, -0.24 + j * 0.075]);
    });
    stuffed(pen, yard, 0, 0.02, 0.3);
    pen.box(deep(look, a, 0.35), -0.2, 0.02, 0.4, 0.08, 0.03);
    pen.ball(third, 0, -0.34, 0.11);
    for (const x of [-0.2, 0.2]) pen.limb(b, [[x, 0.34], [x, 0.46]], [0.03, 0.02], 0.016);
  }],
  // Only open on days that nobody knows
  [[-0.32, -0.32, 0.64, 0.64, 0.04], (pen, yard) => {
    const { look, line, a, b, steel, gold } = yard;
    pen.box(a, -0.32, -0.32, 0.64, 0.64, 0.05);
    pen.box(b, -0.36, -0.4, 0.72, 0.12, 0.05);
    slot(pen, yard, 0, -0.18, 0.4);
    for (const s of [-1, 1]) for (let i = 0; i < 8; i++) {
      const t = i / 7;
      pen.at(mix(-0.32, 0.32, t) * s, mix(-0.24, 0.3, t), 1, (p) => p.stroke(i % 2 ? steel : light(look, steel, 0.4), 0.026, (c) => c.ellipse(0, 0, 0.052, 0.026, 0, 0, TAU)), s * 0.7);
    }
    pen.arc(line, 0.075, 0, 0.0, 0.085, Math.PI, TAU);
    pen.arc(steel, 0.045, 0, 0.0, 0.085, Math.PI, TAU);
    pen.box(gold, -0.14, 0, 0.28, 0.23, 0.04);
    pen.disc(line, 0, 0.09, 0.034);
    pen.facet(line, [-0.015, 0.09], [0.015, 0.09], [0.028, 0.18], [-0.028, 0.18]);
  }],
  // Somebody lives behind this slot
  [[-0.36, -0.15, 0.72, 0.3, 0.04], (pen, yard) => {
    const { look, line, gold, a } = yard;
    const fur = near(look, 30, 0.62);
    pen.box(gold, -0.38, -0.17, 0.76, 0.32, 0.05);
    pen.box(light(look, gold, 0.3), -0.33, -0.12, 0.66, 0.22, 0.03, 0.016);
    for (const x of [-0.34, 0.34]) pen.disc(line, x, -0.01, 0.014);
    pen.flat(line, -0.28, -0.07, 0.56, 0.12, 0.02);
    for (const s of [-1, 1]) {
      pen.disc(light(look, gold, 0.4), -0.14 + s * 0.055, -0.01, 0.034, 0.03);
      pen.disc(line, -0.14 + s * 0.055, -0.01, 0.011, 0.026);
    }
    if (yard.full) letter(pen, yard, 0.2, 0.36, 0.26, 0.3, yard.red);
    pen.limb(fur, [[0.12, 0.0], [0.16, 0.14], [0.17, 0.25]], [0.052, 0.045, 0.058], 0.022);
    for (const x of [0.145, 0.17, 0.195]) pen.line(line, 0.012, [x, 0.26], [x, 0.3]);
    pen.at(-0.1, -0.24, 1, (p) => {
      p.box(a, -0.09, -0.08, 0.18, 0.1, 0.02, 0.018);
      p.disc(look.pale, 0, -0.03, 0.02);
    });
  }],
  // A warm lid in the afternoon
  [[-0.3, -0.12, 0.6, 0.5, 0.05], (pen, yard) => {
    const { look, line, a, b, gold } = yard;
    pen.box(a, -0.3, -0.12, 0.6, 0.48, 0.04);
    pen.box(b, -0.36, -0.18, 0.72, 0.11, 0.05);
    stuffed(pen, yard, 0, 0.04, 0.3);
    pen.box(deep(look, a, 0.25), -0.2, 0.05, 0.4, 0.08, 0.02);
    pen.poly(gold, [[-0.07, 0.24], [0, 0.18], [0.07, 0.24], [0, 0.3]], 0.016);
    pen.at(0, -0.17, 0.46, (p) => drawCat(p, distinct(b, [near(look, 28, 0.6), look.pale], 90), line, 'sleep'), 0, false, 0.05);
  }],
  // Something has been growing inside
  [[-0.28, -0.12, 0.56, 0.48, 0.04], (pen, yard) => {
    const { look, a, b, leaf, red, gold } = yard;
    for (const [x, y, k] of [[-0.24, -0.34, 0], [0.02, -0.44, 1], [0.26, -0.32, 0], [-0.1, -0.26, 1], [0.14, -0.24, 0]] as const) {
      pen.curve(leaf, 0.026, [[x * 0.3, -0.08], [x * 0.8, y * 0.5], [x, y]]);
      for (let i = 0; i < 6; i++) pen.ball(k ? red : look.pale, ...polar(0.055, (i / 6) * TAU, x, y), 0.036, 0.036, 0, 0.012);
      pen.disc(gold, x, y, 0.032);
    }
    for (const [x, y, t] of [[-0.2, -0.16, -0.6], [0.22, -0.14, 0.6], [0.06, -0.2, 0.2], [-0.06, -0.14, -0.2]]) pen.ball(leaf, x, y, 0.08, 0.035, t, 0.016);
    pen.box(a, -0.28, -0.1, 0.56, 0.44, 0.03);
    pen.box(b, -0.32, -0.13, 0.64, 0.08, 0.03);
    pen.box(deep(look, a, 0.25), -0.19, 0.03, 0.38, 0.08, 0.02);
    pen.limb(leaf, [[0.1, 0.07], [0.16, 0.2], [0.06, 0.3], [0.12, 0.44]], [0.014, 0.014, 0.012, 0.01], 0.012);
    for (const [x, y, t] of [[0.2, 0.19, 0.3], [0.02, 0.28, 2.8], [0.17, 0.4, 0.4]]) pen.ball(leaf, x, y, 0.06, 0.03, t, 0.014);
  }],
  // An owl, for the night post
  [[-0.3, -0.34, 0.6, 0.72, 0.28], (pen, yard) => {
    const { look, line, a, b, gold } = yard;
    const body: readonly Dot[] = [[-0.3, -0.42], [-0.1, -0.35], [0.1, -0.35], [0.3, -0.42], [0.32, -0.02], [0.26, 0.28], [0, 0.38], [-0.26, 0.28], [-0.32, -0.02]];
    pen.blob(a, body);
    pen.ball(light(look, a, 0.45), 0, 0.2, 0.19, 0.15, 0, 0);
    for (const [x, y] of [[-0.09, 0.2], [0, 0.23], [0.09, 0.2], [-0.045, 0.28], [0.045, 0.28]]) pen.arc(a, 0.022, x, y, 0.035, 0.2, Math.PI - 0.2);
    for (const s of [-1, 1]) {
      pen.limb(b, [[s * 0.3, -0.04], [s * 0.34, 0.12], [s * 0.24, 0.26]], [0.045, 0.06, 0.025]);
      pen.ball(look.pale, s * 0.125, -0.16, 0.12);
      pen.disc(line, s * 0.125, -0.15, 0.058);
      pen.disc(look.pale, s * 0.125 + 0.02, -0.17, 0.018);
    }
    pen.poly(gold, [[-0.045, -0.1], [0.045, -0.1], [0, 0.0]], 0.018);
    stuffed(pen, yard, 0, 0.03, 0.24);
    pen.box(deep(look, a, 0.35), -0.16, 0.05, 0.32, 0.065, 0.03);
  }],
];

const STAND: Pose = { hip: [0, -0.45], neck: [0.02, -0.77], hands: [[0.14, -0.6], [0.24, -0.6]], feet: [[-0.06, -0.02], [0.07, 0]] };
/** What people do down here: about 0.9 wide, up to 1.1 high. The street is at y = 0. */
const SCENES: readonly Thing[] = [
  // Both wait. He for a letter, the dog for the postwoman
  (pen, yard) => {
    const { look, wood, red, line } = yard;
    pen.box(wood, -0.42, -0.16, 0.4, 0.16, 0.02);
    pen.at(-0.2, 0, 0.94, (p) => drawPerson(p, { ...yard.wear(0), child: true }, { hip: [-0.04, -0.21], neck: [0.04, -0.5], hands: [[0.13, -0.5], [0.16, -0.5]], feet: [[0.16, -0.02], [0.22, 0]], legs: [-1, -1], arms: [1, 1], mood: 'smile', nod: 0.12 }), 0, false, 0.026);
    pen.at(0.28, 0, 0.6, (p) => drawDog(p, near(look, 30, 0.6), line, red, true), 0, false, 0.045);
  },
  // Good news
  (pen, yard) => pen.at(0, 0, 1, (p) => {
    const { look, paper } = yard;
    drawPerson(p, yard.wear(1), { ...STAND, neck: [-0.02, -0.77], hands: [[0.12, -0.86], [0.24, -0.72]], arms: [1, 1], mood: 'laugh' }, {
      held: [null, (q) => {
        q.poly(paper, [[-0.03, -0.18], [0.16, -0.14], [0.13, 0.12], [-0.06, 0.08]]);
        for (const y of [-0.08, -0.02, 0.04]) q.line(lerpColor(paper, look.ink, 0.35), 0.014, [0.0, y - 0.02], [0.1, y]);
      }],
    });
  }, 0, false, 0.024),
  // It says that it fits
  (pen, yard) => {
    const { a, b, wood } = yard;
    pen.box(a, 0.2, -0.92, 0.32, 0.4, 0.03);
    pen.box(b, 0.17, -0.97, 0.38, 0.09, 0.03);
    pen.at(-0.24, 0, 1, (p) => drawPerson(p, yard.wear(2), { hip: [-0.1, -0.42], neck: [0.02, -0.72], hands: [[0.2, -0.76], [0.2, -0.6]], feet: [[-0.26, 0], [0.1, 0]], mood: 'puff' }), 0, false, 0.024);
    pen.at(0.18, -0.52, 1, (p) => parcel(p, yard, 0, 0, 0.36, 0.42, wood), -0.05);
    for (const y of [-0.66, -0.54]) pen.disc(yard.wear(2).skin, -0.0, y, 0.034);
  },
  // Snail mail
  (pen, yard) => {
    const { look, line, a, b } = yard;
    pen.limb(light(look, near(look, 40, 0.7), 0.2), [[-0.34, -0.04], [0.05, -0.06], [0.24, -0.08], [0.32, -0.24], [0.36, -0.3]], [0.03, 0.06, 0.07, 0.06, 0.065]);
    for (const x of [0.32, 0.42]) {
      pen.line(line, 0.018, [x, -0.32], [x + 0.03, -0.44]);
      pen.disc(line, x + 0.03, -0.45, 0.022);
    }
    pen.arc(line, 0.016, 0.38, -0.28, 0.03, 0.2, 2.2);
    pen.ball(a, -0.04, -0.27, 0.22);
    pen.curve(light(look, a, 0.55), 0.035, Array.from({ length: 13 }, (_, i): Dot => polar(0.17 - i * 0.012, i * 0.62, -0.04, -0.27)));
    letter(pen, yard, -0.06, -0.52, 0.4, -0.1, yard.red);
    pen.line(b, 0.022, [-0.2, -0.36], [-0.12, -0.62], [0.03, -0.6], [0.12, -0.4]);
  },
  // Break
  (pen, yard) => {
    const { look, steel, line, paper, red } = yard;
    parcel(pen, yard, -0.22, 0, 0.46, 0.26);
    parcel(pen, yard, -0.3, -0.26, 0.24, 0.12, light(look, yard.b, 0.3));
    const wear = { ...yard.wear(3), hat: 'cap' as Hat, hatColor: red, legs: 'shorts' as const, shoe: yard.wear(3).skin };
    pen.at(-0.1, 0, 1, (p) => drawPerson(p, wear, { hip: [-0.02, -0.33], neck: [-0.06, -0.64], hands: [[0.12, -0.5], [0.16, -0.62]], feet: [[0.28, -0.08], [0.34, -0.07]], legs: [-1, -1], mood: 'shut' }, {
      back: (b) => {
        b.box(yard.wood, -0.24, 0.06, 0.16, 0.2, 0.03);
        b.box(paper, -0.22, 0.0, 0.1, 0.08, 0, 0.016);
      },
      held: [null, (q) => {
        q.box(look.pale, -0.02, -0.08, 0.09, 0.09, [0.01, 0.01, 0.03, 0.03], 0.018);
        q.arc(look.pale, 0.018, 0.08, -0.04, 0.028, -1.5, 1.5);
        q.curve(light(look, steel, 0.5), 0.016, [[0.02, -0.12], [0.05, -0.17], [0.02, -0.22]]);
      }],
    }), 0, false, 0.024);
    pen.form(steel, (c) => {
      c.moveTo(0.06, -0.16);
      c.lineTo(0.46, -0.16);
      c.lineTo(0.41, 0);
      c.lineTo(0.11, 0);
      c.closePath();
    });
    pen.line(line, 0.014, [0.1, -0.1], [0.42, -0.1]);
  },
  // Is there really nothing in it?
  (pen, yard) => {
    const { look, a, b, line, gold, wood } = yard;
    pen.box(a, 0.12, -1.0, 0.36, 0.42, 0.03);
    pen.box(line, 0.16, -0.94, 0.28, 0.3, 0.01, 0);
    pen.poly(b, [[0.47, -0.98], [0.6, -0.92], [0.6, -0.56], [0.47, -0.6]]);
    pen.facet(withAlpha(light(look, gold, 0.5), 0.7), [0.08, -0.74], [0.42, -0.92], [0.42, -0.66]);
    pen.poly(wood, [[-0.38, 0], [-0.32, -0.16], [0.02, -0.16], [0.08, 0]]);
    pen.at(-0.18, -0.16, 0.86, (p) => drawPerson(p, { ...yard.wear(4), style: 2, hat: 'none', legs: 'skirt', hair: look.single ? yard.wear(4).hair : lerpColor(line, look.pale, 0.76) }, { ...STAND, hip: [-0.04, -0.45], neck: [0.08, -0.73], hands: [[0.24, -0.66], [0.28, -0.68]], mood: 'open' }, {
      held: [null, (q) => {
        q.limb(line, [[-0.05, 0.01], [0.05, 0]], [0.022, 0.03], 0.012);
      }],
      head: (h) => {
        for (const x of [0.28, 0.72]) h.arc(line, 0.09, x, 0, 0.22, 0, TAU);
      },
    }), 0, false, 0.026);
  },
  // Fetch!
  (pen, yard) => {
    const { look, line, red, gold } = yard;
    pen.at(-0.04, 0, 0.66, (p) => {
      drawDog(p, light(look, near(look, 36, 0.72), 0.2), line, red);
      p.box(gold, -0.24, -0.58, 0.28, 0.26, 0.04);
      p.line(line, 0.026, [-0.22, -0.48], [0.02, -0.48]);
      p.line(gold, 0.04, [-0.2, -0.56], [0, -0.62]);
      letter(p, yard, 0.96, -0.72, 0.4, 0.1, red);
    }, 0, false, 0.034);
  },
  // Higher, dad
  (pen, yard) => {
    const kid = { ...yard.wear(6), child: true };
    pen.at(-0.06, 0, 1, (p) => {
      drawPerson(p, yard.wear(5), { ...STAND, hands: [[-0.1, -0.72], [0.12, -0.74]], arms: [-1, 1], face: 1, mood: 'laugh' });
      p.at(-0.02, -0.66, 0.7, (q) => drawPerson(q, kid, { hip: [0, -0.2], neck: [0.04, -0.46], hands: [[0.1, -0.34], [0.36, -0.68]], feet: [[0.16, 0.06], [0.2, 0.08]], legs: [-1, -1], mood: 'open' }, {
        held: [null, (r) => letter(r, yard, 0.1, -0.04, 0.24, -0.2, yard.red)],
      }), 0, false, 0.032);
    }, 0, false, 0.024);
  },
];
/** The one who hung this box up was tall. The street is at y = 0, the box at y = -2.4. */
function highPost(pen: Pen, yard: Yard) {
  const { look, line, wood, a, b, red } = yard;
  pen.at(0.3, -2.34, 1, (p) => {
    p.flat(withAlpha(line, 0.3), -0.2, -0.16, 0.5, 0.48, 0.04);
    p.box(a, -0.24, -0.2, 0.46, 0.44, 0.04);
    p.poly(b, [[-0.3, -0.16], [-0.01, -0.36], [0.28, -0.16]]);
    p.flat(line, -0.16, -0.05, 0.3, 0.06, 0.02);
    p.disc(yard.gold, -0.01, 0.12, 0.03);
  });
  const [foot, top]: Dot[] = [[-0.36, 0], [0.12, -2.0]];
  for (const [color, w] of [[line, 0.07], [wood, 0.042]] as const) for (const s of [-1, 1]) pen.line(color, w, [foot[0] + s * 0.13, foot[1]], [top[0] + s * 0.1, top[1]]);
  for (let i = 1; i < 11; i++) {
    const [x, y] = between(foot, top, i / 11);
    pen.line(line, 0.055, [x - 0.12, y], [x + 0.12, y]);
    pen.line(light(look, wood, 0.25), 0.03, [x - 0.12, y], [x + 0.12, y]);
  }
  const wear = { ...yard.wear(7), hat: 'cap' as Hat, hatColor: red, style: 3, legs: 'trousers' as const };
  pen.at(-0.02, -1.2, 1, (p) => drawPerson(p, wear, { hip: [-0.02, -0.42], neck: [0.05, -0.74], hands: [[0.13, -0.68], [0.28, -1.0]], feet: [[-0.1, 0.06], [-0.01, -0.12]], mood: 'puff' }, {
    back: (q) => {
      q.box(yard.gold, -0.3, 0.12, 0.24, 0.24, 0.04);
      for (const [x, t] of [[-0.24, -0.2], [-0.14, 0.15]]) letter(q, yard, x, 0.08, 0.17, t, red);
      q.box(yard.gold, -0.3, 0.14, 0.24, 0.22, 0.04);
    },
    held: [null, (q) => letter(q, yard, 0.03, -0.09, 0.24, -1.1, red)],
  }), 0, false, 0.024);
}
function wallLamp(pen: Pen, { look, line, gold }: Yard) {
  pen.curve(line, 0.05, [[-0.34, -1.62], [-0.32, -2.02], [-0.02, -2.12]]);
  pen.curve(line, 0.03, [[-0.34, -1.8], [-0.2, -1.84], [-0.16, -2.04]]);
  pen.disc(withAlpha(light(look, gold, 0.4), 0.3), 0, -1.84, 0.42);
  pen.line(line, 0.03, [-0.02, -2.12], [0, -2.04]);
  pen.poly(light(look, gold, 0.4), [[-0.14, -1.96], [0.14, -1.96], [0.09, -1.66], [-0.09, -1.66]]);
  pen.poly(line, [[-0.19, -1.95], [0, -2.1], [0.19, -1.95]]);
  pen.line(line, 0.022, [0, -1.95], [0, -1.66]);
  pen.box(line, -0.1, -1.67, 0.2, 0.05, 0.01);
}

// scheme-mode: semantic — bg tints the bricks, foregrounds paint boxes and coats
export const letterboxWallStories: PatternGenerator = {
  name: 'letterbox-wall-stories',
  displayName: 'Letterbox Wall Stories',
  description:
    'Streets above streets with brick walls full of letterboxes: one is let to birds, one has teeth, one hangs far too high for the postwoman, and a boy waits for a letter next to a dog who waits for the postwoman.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boxSize = getParam(options, paramDefs, 'boxSize');
    const post = getParam(options, paramDefs, 'post');
    const street = getParam(options, paramDefs, 'street');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.235, 58);
    const [slideX, slideY, firstBox, firstScene, firstWall, boxStep, sceneStep] = rolls(forkRand(rand), 7);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const brickAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.026);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const line = lerpColor(ink, look.brights[0], 0.05);
    const colors = look.single ? [0.36, 0.66, 0.5].map((level) => toned(look, look.brights[0], level)) : look.brights.map((color) => toned(look, color, Math.max(0.36, Math.min(0.74, Math.log(lightness(color) / lightness(ink)) / Math.log(lightness(pale) / lightness(ink) + 0.001)))));
    const walls = [12, 40, 215].map((hue, i) => {
      const own = look.single ? toned(look, look.brights[0], [0.62, 0.74, 0.54][i]) : nearestHue(look.brights, hue);
      return night ? toned(look, lerpColor(own, bg, 0.35), [0.3, 0.34, 0.27][i]) : toned(look, lerpColor(own, bg, look.single ? 0.3 : 0.42), [0.66, 0.78, 0.68][i]);
    });

    const [across, storey, pave] = [0.98, 2.98, 0.26];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * storey * 0.6 + storey * 0.36];
    const boxStride = pick([1, 5, 7, 11, 13, 17], boxStep);
    const sceneStride = pick([1, 3, 5, 7], sceneStep);
    const [firstCol, lastCol] = [Math.floor((-halfX - offX) / across) - 1, Math.ceil((halfX - offX) / across) + 1];

    for (let s = Math.floor((-halfY - offY) / storey) - 1; s * storey + offY - storey < halfY; s++) {
      // The street lies at y = base, and its wall ends below the next street up
      const base = s * storey + offY;
      if (base + pave < -halfY) continue;
      const wall = walls[wrap(s + Math.floor(firstWall * 3), 3)];
      const top = base - storey + pave;
      pen.flat(night ? deep(look, wall, 0.4) : lerpColor(wall, pale, 0.5), -halfX - 0.1, top, halfX * 2 + 0.2, storey - pave + 0.02);
      // Bricks in bold courses, sorted by tone
      const [long, high] = [0.36, 0.148];
      const tones = [wall, lerpColor(wall, night ? pale : ink, 0.1), lerpColor(wall, colors[wrap(s, colors.length)], 0.22), lerpColor(wall, pale, 0.16)];
      const heaps: Dot[][] = tones.map(() => []);
      const courses = Math.ceil((storey - pave) / high);
      for (let j = 0; j < courses; j++) {
        const y = base - (j + 1) * high;
        if (y > halfY || y + high < -halfY) continue;
        const shift = (j % 2) * long * 0.5;
        const roll = brickAt(s, j);
        const tilt = [roll(), roll()];
        for (let i = Math.floor((-halfX - shift) / long) - 1; i * long + shift < halfX; i++) {
          const mark = Math.abs(Math.sin((i + tilt[0] * 7) * 12.9 + (j + tilt[1]) * 78.2)) * 43.7;
          heaps[Math.floor((mark % 1) * 4)].push([i * long + shift, y]);
        }
      }
      for (const [k, heap] of heaps.entries()) {
        ctx.fillStyle = tones[k];
        ctx.beginPath();
        for (const [x, y] of heap) ctx.rect(x + 0.012, y + 0.012, long - 0.024, high - 0.024);
        ctx.fill();
      }
      ctx.fillStyle = lerpColor(wall, ink, 0.26);
      ctx.beginPath();
      for (const heap of heaps) for (const [x, y] of heap) ctx.rect(x + 0.012, y + high - 0.032, long - 0.024, 0.02);
      ctx.fill();
      // The shade of the street above
      pen.flat(withAlpha(line, 0.28), -halfX - 0.1, top, halfX * 2 + 0.2, 0.16);
      // Pavement
      const stone = night ? lerpColor(ink, pale, 0.34) : lerpColor(pale, ink, 0.14);
      pen.flat(line, -halfX - 0.1, base - 0.012, halfX * 2 + 0.2, pave + 0.024);
      for (let i = Math.floor(-halfX / 0.62) - 1; i * 0.62 < halfX; i++) {
        pen.flat(i % 2 ? stone : lerpColor(stone, wall, 0.2), i * 0.62 + 0.01, base + 0.008, 0.6, 0.13, 0.01);
        pen.flat(lerpColor(stone, line, 0.3), i * 0.62 + 0.21, base + 0.15, 0.6, pave - 0.158, 0.01);
      }

      const yardAt = (col: number, k: number): Yard => {
        const roll = rolls(cellAt(s, col, k), 4);
        const a = distinct(wall, colors.slice(Math.floor(roll[0] * colors.length)).concat(colors), 80);
        const b = distinct(a, colors.slice(Math.floor(roll[1] * colors.length)).concat(colors, [pale]), 80);
        return {
          look,
          line,
          a,
          b,
          c: distinct(b, [...colors.slice(Math.floor(roll[2] * colors.length)), ...colors, pale], 80),
          gold: near(look, 45, 0.76),
          steel: lerpColor(ink, pale, 0.62),
          red: near(look, 5, 0.5),
          wood: lerpColor(near(look, 28, 0.5), near(look, 36, 0.62), 0.4),
          leaf: toned(look, look.single ? look.brights[0] : nearestHue(look.brights, 140), night ? 0.5 : 0.42),
          paper: lerpColor(pale, look.single ? pale : '#ffffff', 0.3),
          full: roll[3] < post,
          colors,
          wear: (n) => wearOf(look, wearAt(s, col, k * 10 + n), wall, colors),
        };
      };
      const hang = (col: number, k: number, x: number, y: number, size: number) => {
        const kind = wrap((col * 4 + k + s * 7) * boxStride + Math.floor(firstBox * BOXES.length), BOXES.length);
        const [[sx, sy, sw, sh, sr], draw] = BOXES[kind];
        const [turn, dx, dy] = rolls(cellAt(s, col, k + 20), 3);
        pen.at(x + (dx - 0.5) * 0.1, y + (dy - 0.5) * 0.1, size * boxSize, (p) => {
          p.flat(withAlpha(line, night ? 0.5 : 0.32), sx + 0.07, sy + 0.08, sw, sh, sr);
          draw(p, yardAt(col, k));
        }, (turn - 0.5) * 0.1);
      };
      const cols = Array.from({ length: lastCol - firstCol + 1 }, (_, i) => firstCol + i);
      const xOf = (col: number) => offX + (wrap(s, 2) * 0.5 + col) * across;
      // Every sixth column goes from the street to the top
      const tall = (col: number) => wrap(col + s * 2, 6) === 0;
      const lively = (col: number) => rolls(cellAt(s, col, 40), 1)[0] < street * 0.72;
      for (const col of cols) {
        const x = xOf(col);
        const [form, big] = rolls(cellAt(s, col, 41), 2);
        if (tall(col)) continue;
        if (form < 0.62) {
          hang(col, 0, x, base - 1.36, 0.8);
          hang(col, 1, x, base - 2.2, 0.8);
        } else {
          hang(col, 0, x, base - (big < 0.5 ? 1.66 : 1.9), 1.16);
          if (big >= 0.5) hang(col, 3, x, base - 1.18, 0.5);
        }
        if (!lively(col)) hang(col, 2, x, base - 0.58, 0.84);
      }
      // Ivy comes down between the columns
      for (const col of cols) {
        const [there, far, side] = rolls(cellAt(s, col, 42), 3);
        if (there > street * 0.42) continue;
        const { leaf } = yardAt(col, 9);
        const [x, down] = [xOf(col) + across * 0.5, 0.7 + far * 1.2];
        for (const [k, dx, length] of [[0, 0, 1], [1, -0.12, 0.6], [2, 0.12, 0.72]]) {
          const n = Math.max(3, Math.round(down * length * 7));
          pen.curve(deep(look, leaf, 0.4), 0.026, Array.from({ length: n + 1 }, (_, i): Dot => [x + dx + Math.sin(i * 0.9 + k + side * 6) * 0.05, top + (i / n) * down * length]));
          for (let i = 0; i <= n; i++) {
            const y = top + (i / n) * down * length;
            const px = x + dx + Math.sin(i * 0.9 + k + side * 6) * 0.05;
            const w = 0.085 - (i / n) * 0.03;
            pen.blob((i + k) % 3 ? leaf : light(look, leaf, 0.25), [[px, y + w * 1.15], [px - w * 0.5, y + w * 0.45], [px - w * 1.15, y + w * 0.1], [px - w * 0.75, y - w * 0.5], [px - w * 0.2, y - w * 0.72], [px + w * 0.2, y - w * 0.72], [px + w * 0.75, y - w * 0.5], [px + w * 1.15, y + w * 0.1], [px + w * 0.5, y + w * 0.45]], 0.014);
          }
        }
      }
      for (const col of cols) {
        const x = xOf(col);
        const yard = yardAt(col, 8);
        const [mirror, small, heap] = rolls(cellAt(s, col, 43), 3);
        const floor = base + 0.09;
        if (tall(col)) {
          if (wrap(col + s * 2, 12) === 0) pen.at(x, floor, 1, (p) => highPost(p, yard));
          else pen.at(x, base, 1, (p) => wallLamp(p, yard));
        }
        const bare = tall(col) && wrap(col + s * 2, 12) !== 0;
        if ((lively(col) && !tall(col)) || (bare && street > 0.3)) {
          const kind = wrap((col + s * 3) * sceneStride + Math.floor(firstScene * SCENES.length), SCENES.length);
          pen.disc(withAlpha(line, 0.25), x, floor + 0.01, 0.42, 0.045);
          pen.at(x, floor, 0.98, (p) => SCENES[kind](p, yard), 0, mirror < 0.5);
        } else if (!tall(col) && heap < post) {
          // Parcels that nobody has carried in yet
          parcel(pen, yard, x + 0.05, floor, 0.32, 0.17);
          if (small < 0.6) parcel(pen, yard, x - 0.2, floor, 0.17, 0.24, light(look, yard.a, 0.3));
          else letter(pen, yard, x + 0.02, floor - 0.2, 0.24, 0.1, yard.red);
        }
      }
    }
    ctx.restore();
  },
};
