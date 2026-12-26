import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'horseSize', label: 'Horse Size', min: 0.8, max: 1.16, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'painting', label: 'Painting', min: 0.1, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'fair', label: 'Fair', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Brush strokes ─────────

interface Fair {
  look: Look;
  line: string;
  cream: string;
  wood: string;
  woodDark: string;
  gold: string;
  red: string;
  green: string;
  paints: readonly string[];
  painting: number;
}

/** One stroke of a round brush: fat at its head, thin where the brush lifts */
function comma(c: Ctx, x: number, y: number, long: number, turn: number, bend = 0.35, fat = 0.26) {
  const [ux, uy] = [Math.cos(turn), Math.sin(turn)];
  const at = (a: number, b: number): Dot => [x + (ux * a - uy * b) * long, y + (uy * a + ux * b) * long];
  c.moveTo(...at(1, bend));
  c.bezierCurveTo(...at(0.7, bend * 0.2 - fat * 0.4), ...at(0.3, -fat * 1.1), ...at(0, -fat * 0.7));
  c.bezierCurveTo(...at(-0.2, -fat * 0.4), ...at(-0.2, fat * 0.7), ...at(0.06, fat * 0.8));
  c.bezierCurveTo(...at(0.4, fat * 0.9), ...at(0.76, bend * 0.6), ...at(1, bend));
}

const strokes = (pen: Pen, color: string, list: readonly (readonly [number, number, number, number, number?])[]) =>
  pen.form(color, (c) => {
    for (const [x, y, long, turn, bend] of list) comma(c, x, y, long, turn, bend);
  }, 0);

function dots(pen: Pen, color: string, r: number, list: readonly Dot[]) {
  pen.form(color, (c) => {
    for (const [x, y] of list) {
      c.moveTo(x + r, y);
      c.arc(x, y, r, 0, TAU);
    }
  }, 0);
}

/** A flower that nobody has ever picked */
function rosette(pen: Pen, x: number, y: number, r: number, petals: number, outer: string, inner: string, eye: string) {
  strokes(pen, outer, Array.from({ length: petals }, (_, i) => {
    const a = (i / petals) * TAU;
    return [...polar(r * 0.42, a, x, y), r * 0.62, a, 0.4] as const;
  }));
  strokes(pen, inner, Array.from({ length: petals }, (_, i) => {
    const a = ((i + 0.5) / petals) * TAU;
    return [...polar(r * 0.3, a, x, y), r * 0.34, a, -0.3] as const;
  }));
  pen.disc(eye, x, y, r * 0.24);
  dots(pen, outer, r * 0.07, [[x, y]]);
}

// ── Horses ─────────

interface Build {
  /** Length of the back, height of the legs, strength of the neck */
  long: number;
  leg: number;
  neck: number;
}

/** A horse cut from one block of wood; feet on y = 0, looking right */
const carved = ({ long, leg, neck }: Build) => (c: Ctx) => {
  const [b, f] = [-0.52 * long, 0.4 * long];
  const back = -0.36 - leg;
  c.moveTo(b, 0);
  c.quadraticCurveTo(b + 0.03, -leg * 0.7, b - 0.03, back + 0.12);
  c.quadraticCurveTo(b - 0.03, back - 0.05, b + 0.16, back - 0.04);
  c.quadraticCurveTo(-0.08, back + 0.1, f - 0.3, back - 0.08);
  c.quadraticCurveTo(f - 0.24, back - 0.34 * neck, f - 0.14, back - 0.5 * neck);
  c.lineTo(f - 0.11, back - 0.62 * neck);
  c.lineTo(f - 0.02, back - 0.52 * neck);
  c.quadraticCurveTo(f + 0.16, back - 0.42 * neck, f + 0.26, back - 0.27 * neck);
  c.quadraticCurveTo(f + 0.3, back - 0.13 * neck, f + 0.2, back - 0.11 * neck);
  c.quadraticCurveTo(f + 0.1, back - 0.16 * neck, f + 0.03, back - 0.18 * neck);
  c.quadraticCurveTo(f + 0.09, back + 0.14, f + 0.01, back + 0.28);
  c.lineTo(f, 0);
  c.lineTo(f - 0.23, 0);
  c.lineTo(f - 0.24, -leg * 0.8);
  c.quadraticCurveTo((b + f) / 2, -leg * 1.35, b + 0.25, -leg * 0.8);
  c.lineTo(b + 0.24, 0);
  c.closePath();
};

const BUILDS: readonly Build[] = [
  { long: 1, leg: 0.27, neck: 1 },
  { long: 0.86, leg: 0.36, neck: 1.08 },
  { long: 1.18, leg: 0.2, neck: 0.96 },
  { long: 0.94, leg: 0.22, neck: 1.2 },
  { long: 0.8, leg: 0.28, neck: 0.84 },
  { long: 1.08, leg: 0.33, neck: 0.9 },
];

interface Coat {
  base: string;
  a: string;
  b: string;
  c: string;
}

type Design = (pen: Pen, f: Fair, k: Coat, build: Build) => void;

const spots = (build: Build) => {
  const back = -0.36 - build.leg;
  return { back, rump: -0.34 * build.long, mid: -0.06 * build.long, chest: 0.24 * build.long, front: 0.4 * build.long, back0: -0.52 * build.long };
};

const DESIGNS: readonly Design[] = [
  // A rose on the hip and leaves up the neck
  (pen, _f, k, build) => {
    const { back, rump, chest, front } = spots(build);
    rosette(pen, rump, back + 0.17, 0.18, 7, k.a, k.b, k.c);
    strokes(pen, k.b, [[chest - 0.02, back + 0.18, 0.2, -1.4, 0.4], [chest + 0.07, back + 0.06, 0.18, -1.2, -0.4], [chest + 0.02, back - 0.06, 0.17, -1.5, 0.4], [chest + 0.1, back - 0.16, 0.15, -1.1, -0.4]]);
    dots(pen, k.a, 0.024, [[front - 0.02, back + 0.1], [front, back], [front + 0.0, back + 0.2]]);
  },
  // Scales like a fish
  (pen, _f, k, build) => {
    const { back, back0, front } = spots(build);
    for (let row = 0; row < 7; row++) pen.stroke(row % 2 ? k.a : k.b, 0.028, (c) => {
      for (let x = back0 - (row % 2) * 0.07; x < front + 0.1; x += 0.14) {
        c.moveTo(x, back - 0.34 + row * 0.1);
        c.arc(x + 0.07, back - 0.34 + row * 0.1, 0.07, Math.PI, 0, true);
      }
    });
  },
  // A vine that has lost its way
  (pen, f, k, build) => {
    const { back, rump, mid, chest } = spots(build);
    const vine: Dot[] = [[rump - 0.1, back + 0.32], [rump, back + 0.1], [mid, back + 0.26], [chest - 0.02, back + 0.08], [chest + 0.06, back - 0.2], [chest + 0.18, back - 0.32]];
    pen.curve(k.a, 0.032, vine);
    strokes(pen, f.green, [[rump - 0.04, back + 0.2, 0.13, 2.7], [rump + 0.05, back + 0.12, 0.13, -0.6, -0.4], [mid, back + 0.25, 0.13, 0.9], [mid + 0.07, back + 0.2, 0.13, -1.5], [chest + 0.02, back - 0.02, 0.13, 2.9], [chest + 0.06, back - 0.1, 0.13, 0.2, -0.4]]);
    dots(pen, k.b, 0.04, [[rump - 0.12, back + 0.13], [mid - 0.03, back + 0.15], [chest + 0.1, back + 0.14], [chest - 0.03, back - 0.12]]);
  },
  // Bands with peas
  (pen, _f, k, build) => {
    const { back, back0, front } = spots(build);
    for (let i = 0; i < 5; i++) {
      const x = mix(back0 + 0.1, front - 0.06, i / 4);
      pen.stroke(i % 2 ? k.a : k.b, 0.075, (c) => {
        c.moveTo(x - 0.03, back - 0.5);
        c.quadraticCurveTo(x + 0.08, back + 0.1, x - 0.02, 0);
      });
      dots(pen, i % 2 ? k.b : k.c, 0.02, Array.from({ length: 6 }, (_, n): Dot => [x + 0.02, back + 0.0 + n * 0.09]));
    }
  },
  // Diamonds and one great tulip
  (pen, f, k, build) => {
    const { back, rump, chest } = spots(build);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      const [x, y] = [chest - 0.06 + j * 0.1 + (i % 2) * 0.05, back + 0.22 - i * 0.15];
      pen.facet(i % 2 ? k.a : k.b, [x - 0.05, y], [x, y - 0.075], [x + 0.05, y], [x, y + 0.075]);
    }
    strokes(pen, k.a, [[rump, back + 0.2, 0.24, -2.2, 0.5], [rump, back + 0.2, 0.24, -0.9, -0.5]]);
    strokes(pen, k.b, [[rump, back + 0.2, 0.2, -1.57, 0]]);
    strokes(pen, f.green, [[rump, back + 0.26, 0.18, 2.5, -0.4], [rump, back + 0.26, 0.18, 0.6, 0.4]]);
  },
  // A great curl
  (pen, _f, k, build) => {
    const { back, rump, chest } = spots(build);
    for (const [x, y, r, m] of [[rump, back + 0.16, 0.17, 1], [chest + 0.02, back - 0.03, 0.15, -1]]) {
      pen.curve(k.a, 0.044, Array.from({ length: 17 }, (_, i) => polar(0.02 + (i / 16) * r, m * i * 0.62, x, y)));
      dots(pen, k.b, 0.026, Array.from({ length: 9 }, (_, i) => polar(r + 0.07, (i / 9) * TAU, x, y)));
    }
  },
  // Two halves that could not agree
  (pen, _f, k, build) => {
    const { back, mid, back0, rump, chest } = spots(build);
    pen.form(k.a, (c) => {
      c.moveTo(back0 - 0.2, back - 0.3);
      c.lineTo(mid, back - 0.3);
      c.bezierCurveTo(mid + 0.18, back + 0.05, mid - 0.18, back + 0.2, mid, 0.05);
      c.lineTo(back0 - 0.2, 0.05);
      c.closePath();
    }, 0.02);
    dots(pen, k.base, 0.03, [[rump - 0.1, back + 0.05], [rump + 0.05, back + 0.08], [rump - 0.04, back + 0.17], [rump + 0.1, back + 0.2], [rump - 0.12, back + 0.29], [rump - 0.04, back + 0.4]]);
    strokes(pen, k.b, [0, 1, 2, 3].map((i) => [chest + 0.02 + i * 0.025, back + 0.24 - i * 0.12, 0.16, -0.3, i % 2 ? 0.4 : -0.4] as const));
  },
  // Small hearts of leaves
  (pen, _f, k, build) => {
    const { back, rump, mid, chest } = spots(build);
    for (const [x, y, s] of [[rump, back + 0.15, 1.2], [chest, back + 0.12, 1], [chest + 0.06, back - 0.16, 0.8], [mid, back + 0.27, 0.6]]) {
      strokes(pen, k.a, [[x - 0.05 * s, y - 0.05 * s, 0.17 * s, 1.0, 0.3], [x + 0.05 * s, y - 0.05 * s, 0.17 * s, 2.14, -0.3]]);
      dots(pen, k.b, 0.022 * s, [[x, y - 0.13 * s], [x - 0.13 * s, y + 0.02 * s], [x + 0.13 * s, y + 0.02 * s]]);
    }
  },
];

interface Finish {
  open?: boolean;
  bare?: boolean;
  wheels?: boolean;
  /** Only half of it is painted yet */
  fresh?: boolean;
}

function woodenHorse(pen: Pen, f: Fair, coat: Coat, build: Build, design: number, { open, bare, wheels, fresh }: Finish = {}) {
  const { back, mid, front, back0 } = spots(build);
  const base = bare ? f.wood : coat.base;
  const trace = carved(build);
  if (wheels) {
    pen.box(f.woodDark, back0 - 0.04, -0.03, front - back0 + 0.1, 0.07, 0.02, 0.024);
    for (const x of [back0 + 0.1, front - 0.1]) {
      pen.ball(coat.b, x, 0.07, 0.1, 0.1, 0, 0.024);
      pen.disc(f.line, x, 0.07, 0.025);
    }
  }
  // A short tail
  strokes(pen, bare ? f.woodDark : coat.a, [[back0 + 0.03, back + 0.06, 0.24, 2.3, -0.5]]);
  pen.form(base, trace, 0.034);
  pen.clip(trace, () => {
    if (bare) {
      pen.stroke(f.woodDark, 0.018, (c) => {
        for (const [x, y, r] of [[-0.3, back + 0.2, 0.05], [-0.3, back + 0.2, 0.11], [-0.3, back + 0.2, 0.17], [0.2, back - 0.02, 0.05], [0.2, back - 0.02, 0.11]]) {
          c.moveTo(x + r * 1.3, y);
          c.ellipse(x, y, r * 1.3, r * 0.8, 0.3, 0, TAU);
        }
        c.moveTo(-0.7, back + 0.36);
        c.quadraticCurveTo(0, back + 0.2, 0.6, back + 0.34);
      });
      return;
    }
    if (f.painting > 0.2) DESIGNS[wrap(design, DESIGNS.length)](pen, f, coat, build);
    // Socks
    if (f.painting > 0.3) pen.flat(coat.b, back0 - 0.1, -0.09, front - back0 + 0.3, 0.12);
    if (f.painting > 0.45) dots(pen, coat.c, 0.018, Array.from({ length: 12 }, (_, i): Dot => [back0 + 0.04 + i * 0.085, -0.13]));
  });
  if (!bare) {
    // The saddle
    const saddle: (c: Ctx) => void = (c) => {
      c.moveTo(mid - 0.15, back + 0.0);
      c.quadraticCurveTo(mid, back + 0.08, mid + 0.17, back - 0.02);
      c.lineTo(mid + 0.16, back + 0.18);
      c.quadraticCurveTo(mid, back + 0.36, mid - 0.15, back + 0.18);
      c.closePath();
    };
    pen.form(coat.c, saddle, 0.026);
    pen.clip(saddle, () => {
      if (f.painting > 0.12) pen.stroke(coat.a, 0.034, (c) => {
        c.moveTo(mid - 0.14, back + 0.13);
        c.quadraticCurveTo(mid, back + 0.32, mid + 0.15, back + 0.13);
      });
      if (f.painting > 0.35 && !fresh) strokes(pen, coat.base, [[mid, back + 0.14, 0.1, -2.6, 0.4], [mid, back + 0.14, 0.1, -0.5, -0.4], [mid, back + 0.14, 0.1, 1.57, 0]]);
    });
    if (f.painting > 0.55) dots(pen, coat.b, 0.02, Array.from({ length: 6 }, (_, i): Dot => [mid - 0.17 + i * 0.07, back + 0.24 + Math.sin((i / 5) * Math.PI) * 0.1]));
    // The mane is five strokes of the brush
    const crest = f.painting > 0.4 ? 5 : 3;
    strokes(pen, coat.a, Array.from({ length: crest }, (_, i) => [mix(front - 0.12, front - 0.28, i / crest), back - (0.5 - (i / crest) * 0.44) * build.neck, 0.15, 2.0, 0.5] as const));
    // Bridle
    if (f.painting > 0.25) {
      pen.line(coat.b, 0.03, [front + 0.19, back - 0.4 * build.neck], [front + 0.12, back - 0.15 * build.neck]);
      pen.line(coat.b, 0.03, [front - 0.12, back - 0.3 * build.neck], [front + 0.15, back - 0.27 * build.neck]);
    }
  }
  const [ex, ey] = [front - 0.0, back - 0.4 * build.neck];
  pen.ball(f.cream, ex, ey, 0.04, 0.036, 0, 0.018);
  pen.disc(f.line, ex + 0.01, ey, 0.02);
  if (open) {
    const [x, y] = [front + 0.23, back - 0.18 * build.neck];
    pen.poly(f.line, [[x + 0.09, y - 0.09], [x - 0.12, y - 0.01], [x + 0.06, y + 0.07]], 0.02);
    for (const t of [0.3, 0.62]) pen.flat(f.cream, x - 0.1 + t * 0.18, y - 0.05 - t * 0.04, 0.045, 0.045);
  }
}

/** The only one here that eats */
function realHorse(pen: Pen, f: Fair, coat: string, mane: string) {
  const far = deep(f.look, coat, 0.24);
  for (const [x, k] of [[-0.3, 0.05], [0.3, -0.03]]) pen.limb(far, [[x, -0.5], [x + k, -0.25], [x + 0.02, -0.02]], [0.09, 0.05, 0.045], 0.026);
  pen.limb(mane, [[-0.6, -0.72], [-0.78, -0.55], [-0.74, -0.2]], [0.06, 0.09, 0.03], 0.026);
  pen.blob(coat, [[-0.62, -0.68], [-0.4, -0.84], [0.0, -0.76], [0.3, -0.84], [0.44, -0.62], [0.32, -0.42], [-0.05, -0.36], [-0.5, -0.42]], 0.032);
  for (const [x, k] of [[-0.46, 0.08], [0.22, 0.02]]) {
    pen.limb(coat, [[x, -0.55], [x + k, -0.26], [x, -0.02]], [0.13, 0.055, 0.048], 0.026);
    pen.box(f.line, x - 0.06, -0.05, 0.13, 0.06, 0.02, 0);
  }
  pen.limb(coat, [[0.24, -0.66], [0.42, -0.9], [0.54, -1.08]], [0.19, 0.13, 0.11], 0.03);
  pen.blob(mane, [[0.12, -0.86], [0.3, -1.06], [0.44, -1.2], [0.52, -1.14], [0.38, -0.96], [0.28, -0.76]], 0.024);
  pen.poly(coat, [[0.44, -1.14], [0.36, -1.3], [0.55, -1.2]], 0.026);
  pen.limb(coat, [[0.52, -1.08], [0.7, -0.98], [0.86, -0.86]], [0.12, 0.095, 0.085], 0.03);
  pen.ball(light(f.look, coat, 0.4), 0.89, -0.84, 0.085, 0.08, 0.5, 0.024);
  pen.disc(f.line, 0.92, -0.87, 0.016);
  pen.arc(f.line, 0.026, 0.63, -1.05, 0.045, 0.1, Math.PI - 0.1);
  pen.line(f.line, 0.026, [0.56, -1.05], [0.7, -1.05]);
  pen.stroke(f.gold, 0.02, (c) => {
    for (const [dx, dy] of [[0.12, 0.05], [0.1, 0.1], [0.14, 0.0]]) {
      c.moveTo(0.92, -0.79);
      c.lineTo(0.92 + dx, -0.79 + dy);
    }
  });
}

// ── The fair ─────────

const POSES = {
  paint: { hip: [0, -0.46], neck: [0.05, -0.77], hands: [[0.1, -0.52], [0.34, -0.72]], feet: [[-0.1, 0], [0.1, 0]] },
  look: { hip: [-0.06, -0.44], neck: [0.13, -0.7], hands: [[0.14, -0.42], [0.36, -0.8]], feet: [[-0.13, 0], [0.09, 0]], mood: 'open', nod: 0.1 },
  proud: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.17, -0.48], [0.17, -0.48]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'smile' },
  sell: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.62], [0.24, -0.96]], feet: [[-0.08, 0], [0.08, 0]], face: 0, mood: 'laugh', arms: [1, 1] },
  ride: { hip: [0, -0.12], neck: [0.02, -0.44], hands: [[0.16, -0.62], [0.2, -0.3]], feet: [[0.14, 0.18], [0.12, 0.2]], mood: 'laugh' },
  cheer: { hip: [0, -0.12], neck: [-0.02, -0.44], hands: [[-0.14, -0.78], [0.2, -0.76]], feet: [[0.14, 0.18], [0.12, 0.2]], mood: 'laugh', nod: -0.14 },
  carve: { hip: [0, -0.3], neck: [0.06, -0.62], hands: [[0.24, -0.5], [0.3, -0.42]], feet: [[0.2, 0], [0.26, 0]], nod: 0.14 },
  tow: { hip: [0.02, -0.46], neck: [0.1, -0.76], hands: [[0.24, -0.6], [-0.22, -0.5]], feet: [[-0.2, -0.04], [0.14, 0]], mood: 'smile' },
  offer: { hip: [0, -0.46], neck: [0.03, -0.77], hands: [[0.22, -0.86], [0.26, -0.8]], feet: [[-0.08, 0], [0.08, 0]], mood: 'open', nod: -0.2 },
  carry: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.12, -1.0], [0.16, -1.02]], feet: [[-0.17, -0.03], [0.14, 0]], mood: 'puff' },
} satisfies Record<string, Pose>;

interface Stand {
  pen: Pen;
  f: Fair;
  size: number;
  here: (n: number) => boolean;
  person: (n: number, x: number, y: number, pose: Pose, extra?: Extras, mirror?: boolean, child?: boolean) => void;
  horse: (n: number, x: number, y: number, size: number, look?: Finish, mirror?: boolean, build?: number) => void;
}

function pots(pen: Pen, f: Fair, x: number, y: number) {
  for (const [i, dx] of [0, 0.13, 0.25].entries()) {
    pen.box(f.cream, x + dx - 0.05, y - 0.1, 0.1, 0.1, 0.015, 0.02);
    pen.ball(f.paints[i % f.paints.length], x + dx, y - 0.1, 0.05, 0.02, 0, 0.018);
  }
  pen.line(f.woodDark, 0.02, [x + 0.13, y - 0.1], [x + 0.2, y - 0.24]);
}

function shavings(pen: Pen, f: Fair, x: number, y: number) {
  for (const [i, [dx, dy]] of ([[0, 0], [0.14, 0.03], [-0.13, 0.03], [0.05, -0.06]] as const).entries()) {
    const curl = Array.from({ length: 19 }, (_, k) => polar(0.004 + k * 0.0036, i * 1.7 + k * 0.62, x + dx, y + dy));
    pen.curve(f.line, 0.034, curl);
    pen.curve(light(f.look, f.wood, 0.3), 0.018, curl);
  }
}

const brush = (f: Fair, color: string) => (pen: Pen) => {
  pen.line(f.line, 0.045, [-0.12, 0.08], [0.1, -0.05]);
  pen.line(f.wood, 0.024, [-0.12, 0.08], [0.1, -0.05]);
  pen.form(color, (c) => comma(c, 0.12, -0.06, 0.09, -0.5, 0.1, 0.4), 0.018);
};

type Scene = (stand: Stand) => void;

const SCENES: readonly Scene[] = [
  ({ pen, f, person, horse }) => {
    // The last strokes
    horse(0, -0.24, 0, 0.98, { fresh: true });
    person(0, 0.68, 0.1, { ...POSES.paint, hands: [[0.1, -0.52], [0.36, -0.8]] }, { held: [null, brush(f, f.red)] }, true);
    pots(pen, f, 0.26, 0.2);
  },
  ({ pen, f, size, here, person, horse }) => {
    // There is always room for one more
    horse(0, 0, 0.04, 1.36, {}, false, 0);
    const back = 0.04 - 0.6 * 1.36 * size;
    for (const [n, x] of [0, 1, 2].entries()) person(n, -0.36 + x * 0.24, back + 0.02, x === 1 ? POSES.cheer : POSES.ride, {}, false, true);
    if (here(1)) {
      for (const x of [-0.86, -0.7]) pen.line(f.woodDark, 0.034, [x, 0.12], [x + 0.2, back + 0.12]);
      for (let i = 1; i < 6; i++) pen.line(f.woodDark, 0.026, [-0.86 + i * 0.033, 0.12 + (i / 6) * (back)], [-0.7 + i * 0.033, 0.12 + (i / 6) * back]);
    }
  },
  ({ f, person, horse }) => {
    // Nobody buys without a look at the teeth
    horse(0, -0.3, 0, 1.0, { open: true }, false, 1);
    person(0, 0.66, 0.1, POSES.look, { held: [null, (p) => {
      p.line(f.line, 0.04, [0, 0], [0.07, -0.08]);
      p.ball(withAlpha(f.cream, 0.6), 0.12, -0.14, 0.09, 0.09, 0, 0.03);
    }] }, true);
    person(1, -0.94, 0.08, POSES.proud);
  },
  ({ pen, f, here, person, horse }) => {
    // Tiny ones, all of them best quality
    for (const x of [-0.72, 0.72]) {
      pen.line(f.line, 0.06, [x, 0.08], [x, -1.0]);
      pen.line(f.wood, 0.036, [x, 0.08], [x, -1.0]);
    }
    person(0, 0.06, 0.0, POSES.sell);
    pen.box(f.wood, -0.78, -0.4, 1.56, 0.07, 0.01, 0.026);
    const cloth = (c: Ctx) => {
      c.moveTo(-0.76, -0.34);
      c.lineTo(0.76, -0.34);
      c.lineTo(0.76, 0.06);
      for (let i = 0; i < 6; i++) c.quadraticCurveTo(0.76 - (i + 0.5) * 0.2533, 0.17, 0.76 - (i + 1) * 0.2533, 0.06);
      c.closePath();
    };
    pen.form(f.cream, cloth, 0.026);
    pen.clip(cloth, () => {
      for (let i = 0; i < 6; i++) rosette(pen, -0.64 + i * 0.256, -0.12, 0.12, 6, i % 2 ? f.red : f.paints[1 % f.paints.length], f.gold, f.green);
    });
    for (const [i, x] of [-0.56, -0.28, 0.36, 0.6].entries()) horse(i, x, -0.4, [0.3, 0.22, 0.2, 0.32][i], {}, i > 1);
    if (here(1)) horse(5, -0.95, 0.12, 0.36, { wheels: true });
    pen.form(f.red, (c) => {
      c.moveTo(-0.7, -1.28);
      c.lineTo(0.7, -1.28);
      c.lineTo(0.86, -0.98);
      for (let i = 0; i < 7; i++) c.quadraticCurveTo(0.86 - (i + 0.5) * 0.2457, -0.84, 0.86 - (i + 1) * 0.2457, -0.98);
      c.closePath();
    }, 0.03);
    for (let i = 0; i < 7; i += 2) {
      const [a, b] = [-0.86 + i * 0.2457, -0.86 + (i + 1) * 0.2457];
      pen.form(f.cream, (c) => {
        c.moveTo(-0.7 + i * 0.2, -1.28);
        c.lineTo(-0.7 + (i + 1) * 0.2, -1.28);
        c.lineTo(b, -0.98);
        c.quadraticCurveTo((a + b) / 2, -0.84, a, -0.98);
        c.closePath();
      }, 0.02);
    }
  },
  ({ pen, f, size, person, horse }) => {
    // Is that a relative?
    pen.at(-0.16, 0.02, 0.94 * size, (p) => realHorse(p, f, near(f.look, 26, 0.44), lerpColor(f.line, near(f.look, 30, 0.4), 0.25)));
    person(0, 0.98, 0.12, POSES.offer, {}, true, true);
    horse(1, 0.8, -0.44, 0.3, {}, true);
    pen.stroke(f.gold, 0.026, (c) => {
      for (let i = 0; i < 9; i++) {
        c.moveTo(0.2 + i * 0.045, 0.16);
        c.lineTo(0.2 + i * 0.045 + (i - 4) * 0.02, 0.03 + (i % 2) * 0.03);
      }
    });
  },
  ({ pen, f, person, horse }) => {
    // This one is still undressed
    horse(0, 0.2, 0, 1.04, { bare: true }, false, 3);
    pen.box(f.woodDark, -0.86, -0.18, 0.28, 0.24, 0.03, 0.026);
    person(0, -0.72, 0.06, POSES.carve, { held: [(p) => p.box(f.wood, 0.02, -0.03, 0.14, 0.06, 0.02, 0.02), (p) => p.poly(f.cream, [[0, -0.02], [0.16, -0.05], [0.15, 0.0], [0, 0.03]], 0.018)] });
    shavings(pen, f, -0.32, 0.12);
    shavings(pen, f, 0.62, 0.14);
  },
  ({ pen, f, person, horse }) => {
    // The whole family goes home
    const cord: Dot[] = [[-0.8, -0.02], [0.2, -0.05], [0.6, -0.32]];
    pen.curve(f.line, 0.02, cord);
    horse(0, 0.1, 0.0, 0.66, { wheels: true });
    horse(1, -0.44, 0.02, 0.48, { wheels: true });
    horse(2, -0.86, 0.04, 0.34, { wheels: true });
    person(0, 0.78, 0.08, POSES.tow);
  },
  ({ here, person, horse }) => {
    // Delivery is included
    person(0, -0.4, 0.08, POSES.carry);
    person(1, 0.34, 0.08, POSES.carry);
    horse(0, 0.04, here(0) || here(1) ? -0.56 : 0.04, 0.88, {}, false, 2);
  },
];

// scheme-mode: semantic — bg tints the ground, foregrounds for painted wood and coats
export const paintedHorseFair: PatternGenerator = {
  name: 'painted-horse-fair',
  displayName: 'Painted Horse Fair',
  description:
    'A fair for painted wooden horses, big ones and tiny ones. A painter finishes a saddle, a buyer looks into a wooden mouth, children sit on the largest horse, one horse has no paint yet, and a real horse feels nothing for all this.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const horseSize = getParam(options, paramDefs, 'horseSize');
    const painting = getParam(options, paramDefs, 'painting');
    const fair = getParam(options, paramDefs, 'fair');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.262, 76);
    const [slideX, slideY, first, firstGround, ...shuffle] = rolls(forkRand(rand), 4 + SCENES.length);
    const placeAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);
    const order = SCENES.map((_, i) => i).sort((a, b) => shuffle[a] - shuffle[b]);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.024);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.24, 1.66];
    const tone = (level: number) => toned(look, look.brights[0], level);
    const wash = (hue: number, level: number, plain: number) => (single ? tone(plain) : near(look, hue, level));
    const cream = lerpColor(pale, bg, night ? 0 : 0.02);
    const paints = single ? [tone(0.34), tone(0.52), tone(0.74)] : look.brights.map((color) => toned(look, color, 0.52));
    const f: Fair = {
      look, cream, paints, painting,
      line: lerpColor(ink, night ? bg : pale, 0.04),
      wood: wash(34, 0.72, 0.76),
      woodDark: wash(26, 0.44, 0.42),
      gold: wash(46, 0.76, 0.84),
      red: wash(4, 0.5, 0.4),
      green: wash(135, 0.46, 0.46),
    };
    const grounds = (single ? [0, 0, 0] : [48, 150, 20]).map((hue, i) => {
      if (night) return lerpColor(single ? tone(0.24 + i * 0.07) : near(look, [215, 150, 280][i], 0.28), bg, 0.35);
      return lerpColor(single ? tone(0.72) : near(look, hue, 0.76), pale, 0.42 + i * 0.12);
    });
    const coats = (roll: number, turn: number, behind: string): Coat => {
      const start = Math.floor(roll * paints.length);
      const pool = (shift: number) => paints.map((_, i) => paints[wrap(start + turn + shift + i, paints.length)]);
      const base = distinct(behind, pool(0), 95);
      const a = distinct(base, [cream, f.gold, ...pool(1)], 95);
      const b = distinct(base, [...pool(1), f.gold, cream], 95);
      return { base, a, b, c: distinct(base, [...pool(2), cream], 90) };
    };

    const offY = (slideY - 0.5) * 0.6 + 0.66;
    for (let row = Math.floor((-halfY - offY - 0.6) / down); row <= Math.ceil((halfY - offY + 1.6) / down); row++) {
      const y = offY + row * down;
      const offX = (slideX + (wrap(row, 2) ? 0.5 : 0)) * across;
      const [from, to] = [Math.floor((-halfX - offX - 1.5) / across), Math.ceil((halfX - offX + 1.5) / across)];
      const ground = grounds[wrap(row + Math.floor(firstGround * 3), grounds.length)];
      const behind = grounds[wrap(row - 1 + Math.floor(firstGround * 3), grounds.length)];
      // Every meadow ends in a painted border
      const edge = (x: number) => y - 0.2 + Math.sin(x * 1.4 + row * 1.9) * 0.05;
      pen.form(ground, (c) => {
        c.moveTo(-halfX - 0.3, y + down + 0.4);
        for (let i = Math.floor((-halfX - 0.3) / 0.16); i * 0.16 <= halfX + 0.4; i++) c.lineTo(i * 0.16, edge(i * 0.16));
        c.lineTo(halfX + 0.5, y + down + 0.4);
        c.closePath();
      }, 0.024, f.line);
      const mark = lerpColor(ground, night ? pale : wash(20, 0.46, 0.44), night ? 0.24 : 0.42);
      for (let i = Math.floor((-halfX - 0.4) / 0.3); i * 0.3 < halfX + 0.5; i++) {
        const x = i * 0.3;
        strokes(pen, mark, [[x, edge(x) + 0.42, 0.13, -2.4, 0.5], [x, edge(x) + 0.42, 0.13, -0.74, -0.5]]);
        dots(pen, mark, 0.02, [[x, edge(x) + 0.3], [x + 0.15, edge(x + 0.15) + 0.44]]);
      }
      for (let col = from; col <= to; col++) {
        const luck = rolls(placeAt(row, col, 1), 14);
        const people = guestAt(row, col);
        const guests = [0, 1, 2].map(() => ({ own: forkRand(people), age: rolls(people, 3) }));
        const x = offX + col * across;
        // Poles with ribbons between the stands
        if (luck[0] < fair) {
          const px = x + across / 2;
          pen.line(f.line, 0.05, [px, y + 0.04], [px, y - 1.02]);
          pen.line(cream, 0.028, [px, y + 0.04], [px, y - 1.02]);
          for (const [i, m] of [-1, 1, -1, 1].entries()) {
            const w = (c: Ctx) => {
              c.moveTo(px, y - 0.98 + i * 0.05);
              c.bezierCurveTo(px + m * 0.14, y - 1.08 + i * 0.06, px + m * 0.2, y - 0.82 + i * 0.08, px + m * (0.32 - i * 0.03), y - 0.9 + i * 0.13);
            };
            pen.stroke(f.line, 0.072, w);
            pen.stroke(paints[wrap(i + col, paints.length)], 0.046, w);
          }
          pen.ball(f.gold, px, y - 1.05, 0.055, 0.055, 0, 0.02);
        }
        pen.disc(withAlpha(f.line, 0.16), x, y + 0.05, 0.95, 0.09);
        const kind = order[wrap(col + row * 3 + Math.floor(first * SCENES.length), SCENES.length)];
        const here = (n: number) => luck[1 + n] < fair;
        pen.at(x, y, 1, (p) => SCENES[kind]({
          pen: p, f, size: horseSize, here,
          person: (n, px, py, pose, extra = {}, mirror = false, child = false) => {
            if (!here(n)) return;
            const { own, age } = guests[n];
            const wear = wearOf(look, own, behind);
            // Coats with a pattern
            Object.assign(wear, { cloth: 1 + Math.floor(age[0] * 4), sleeve: 0.95, hat: age[1] < 0.25 ? 'scarf' : age[1] < 0.45 ? 'bobble' : age[1] < 0.6 ? 'cap' : 'none' });
            if (age[2] < 0.24 && !child) Object.assign(wear, { hair: lerpColor(ink, pale, 0.76), style: age[2] < 0.12 ? 6 : 2 });
            if (child) Object.assign(wear, { child: true, build: 1, style: wear.style === 6 ? 0 : wear.style });
            p.at(px, py, child ? 0.52 : 0.76, (q) => drawPerson(q, wear, pose, extra), 0, mirror, 0.03);
          },
          horse: (n, hx, hy, size, shown = {}, mirror = false, build) => {
            const shape = BUILDS[build ?? wrap(Math.floor(luck[5] * 6) + n * 2, BUILDS.length)];
            p.at(hx, hy, size * horseSize, (q) => woodenHorse(q, f, coats(luck[6], n + col, behind), shape, Math.floor(luck[7] * DESIGNS.length) + n * 3 + col, shown), 0, mirror, 0.03);
          },
        }), 0, luck[8] < 0.5);
        if (luck[9] < fair) pots(pen, f, x + across * 0.42 + luck[10] * 0.1, y + 0.2);
        else shavings(pen, f, x + across * 0.46, y + 0.16);
      }
    }
    ctx.restore();
  },
};
