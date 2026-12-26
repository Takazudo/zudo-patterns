import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cakeSize', label: 'Cake Size', min: 0.8, max: 1.12, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'floors', label: 'Floors', min: 2, max: 4, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'party', label: 'Party', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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
  /** Darker tones that were mixed before, because every rim needs one */
  mixed: Map<string, string>;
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
    mixed: new Map(),
  };
}

function deep({ ink, mixed }: Look, color: string, by = 0.3): string {
  const key = color + by;
  const known = mixed.get(key);
  if (known) return known;
  const tone = lerpColor(color, ink, by);
  mixed.set(key, tone);
  return tone;
}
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

/** People of fewer pixels than this lose what would be smaller than a pixel */
const TINY = 25;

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
    const long = points.reduce((sum, [x, y], i) => (i ? sum + Math.hypot(x - points[i - 1][0], y - points[i - 1][1]) : 0), 0) * pixel;
    const spots = sampleLimb(points, widths, points.length < 3 || long < 7 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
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
  const tiny = pen.pixel < TINY * 0.128;
  const under = hat === 'baker' || hat === 'helmet' || hat === 'turban';
  // What hangs down behind
  if (hat === 'veil') pen.blob(hatColor, [[0.3, -1.2], [-0.9, -1.05], [-1.35, 0], [-1.45, 1.5], [-0.5, 1.9], [front ? 0.5 : 0, 1.5], [front ? 1.35 : 0.6, 0.6], [front ? 1.3 : 0.8, -0.6]]);
  else if (style === 1) pen.blob(hair, front ? [[0, -1.15], [1.05, -0.7], [1.2, 0.5], [1.05, 1.5], [0, 1.2], [-1.05, 1.5], [-1.2, 0.5], [-1.05, -0.7]] : [[-0.1, -1.12], [-1.05, -0.7], [-1.35, 0.3], [-1.3, 1.4], [-0.55, 1.45], [0, 0.8]]);
  else if (style === 7) pen.blob(hair, front ? [[0, -1.15], [1.1, -0.6], [1.15, 0.6], [0.6, 0.9], [-0.6, 0.9], [-1.15, 0.6], [-1.1, -0.6]] : [[-0.1, -1.12], [-1.1, -0.6], [-1.22, 0.5], [-0.7, 0.95], [0, 0.7]]);
  else if (style === 2 && !under) pen.ball(hair, front ? 0 : -0.62, -1.12, 0.46);
  else if (style === 3) pen.limb(hair, front ? [[0.5, -0.7], [1.25, -0.4], [1.3, 0.6]] : [[-0.7, -0.5], [-1.5, -0.3], [-1.6, 0.7]], [0.3, 0.36, 0.1]);
  else if (style === 5) for (const side of front ? [-1, 1] : [-1]) pen.limb(hair, [[side * 0.75, 0.1], [side * 1.12, 0.7], [side * 1.05, 1.45]], [0.3, 0.27, 0.12]);
  if (style === 4 && !under) for (let i = 0; i < 9; i++) pen.ball(hair, ...polar(0.92, Math.PI * (0.86 + i * 0.16), front ? 0 : -0.14, -0.1), 0.36);
  if (front && !tiny) for (const side of [-1, 1]) pen.ball(skin, side * 0.98, 0.12, 0.18, 0.24);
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
  if (tiny) {
    drawHat(pen, hat, hatColor, front);
    return;
  }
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
  const tiny = pixel < TINY;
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
    if (!tiny || sleeve <= 0.6) pen.limb(skin, [start, joint, hands[i]], [0.036 * thin, 0.03 * thin, 0.022 * thin]);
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
  if (!tiny && (wear.legs === 'trousers' || wear.legs === 'shorts')) {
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

// ── The cakes ─────────

/** How far we look down on the floors */
const TILT = 0.2;
const FRONT = Math.PI / 2;

interface Hall {
  look: Look;
  line: string;
  cream: string;
  gold: string;
  leaf: string;
  berry: string;
  choc: string;
  rose: string;
  sugar: string;
  /** Icing of this cake, and its ornament */
  icing: string;
  trim: string;
  second: string;
}

/** A place on a round floor. Turn 0 is in front of us, a quarter turn is the right end. */
const onFloor = (r: number, turn: number, y: number): Dot => [r * Math.sin(turn), y + TILT * r * Math.cos(turn)];

/** The side of a round floor as an outline */
function side(c: Ctx, r: number, y0: number, y1: number) {
  c.moveTo(-r, y0);
  c.lineTo(-r, y1);
  c.ellipse(0, y1, r, r * TILT, 0, Math.PI, 0, true);
  c.lineTo(r, y0);
  c.ellipse(0, y0, r, r * TILT, 0, 0, Math.PI);
  c.closePath();
}

/** Beads of cream along the front of an edge */
function beads(pen: Pen, color: string, r: number, y: number, size: number, from = -FRONT, to = FRONT) {
  const n = Math.max(3, Math.round(((to - from) * r) / (size * 1.9)));
  if (size * pen.pixel < 2.4) {
    pen.stroke(deep(pen.look, color, 0.6), size * 1.72 + pen.rim, (c) => c.ellipse(0, y, r, r * TILT, 0, FRONT - to, FRONT - from));
    pen.form(color, (c) => {
      for (let i = 0; i <= n; i++) {
        const [x, py] = onFloor(r, mix(from, to, i / n), y);
        c.rect(x - size * 0.8, py - size * 0.8, size * 1.6, size * 1.6);
      }
    }, 0);
    return;
  }
  for (const [grow, tone] of [[pen.rim * 0.5, deep(pen.look, color, 0.6)], [0, color]] as const) {
    pen.form(tone, (c) => {
      for (let i = 0; i <= n; i++) {
        const [x, py] = onFloor(r, mix(from, to, i / n), y);
        c.moveTo(x + size + grow, py);
        c.ellipse(x, py, size + grow, size * 0.86 + grow, 0, 0, TAU);
      }
    }, 0);
  }
}

type Coat = (pen: Pen, h: Hall, r: number, y0: number, y1: number) => void;

/** What the icing of a floor looks like. Everything is inside the outline already. */
const COATS: readonly Coat[] = [
  function garlands(pen, h, r, y0, y1) {
    const n = 5;
    const tall = y0 - y1;
    for (let i = 0; i < n; i++) {
      const [a, b] = [mix(-FRONT, FRONT, i / n), mix(-FRONT, FRONT, (i + 1) / n)];
      const [p, q, m] = [onFloor(r, a, y1 + tall * 0.24), onFloor(r, b, y1 + tall * 0.24), onFloor(r, (a + b) / 2, y1 + tall * 0.9)];
      pen.stroke(deep(h.look, h.trim, 0.5), 0.062, (c) => {
        c.moveTo(...p);
        c.quadraticCurveTo(...m, ...q);
      });
      pen.stroke(h.trim, 0.04, (c) => {
        c.moveTo(...p);
        c.quadraticCurveTo(...m, ...q);
      });
    }
    for (let i = 1; i < n; i++) pen.ball(h.second, ...onFloor(r, mix(-FRONT, FRONT, i / n), y1 + tall * 0.24), 0.045, 0.045, 0, 0.018);
  },
  function drips(pen, h, r, y0, y1) {
    const tall = y0 - y1;
    pen.form(h.trim, (c) => {
      c.moveTo(-r - 0.1, y1 - 0.4);
      for (let i = 0; i <= 13; i++) {
        const [x, y] = onFloor(r, mix(-FRONT, FRONT, i / 13), y1);
        const w = r * 0.075 * Math.max(0.35, Math.cos(mix(-FRONT, FRONT, i / 13)));
        const d = tall * [0.62, 0.3, 0.8, 0.44, 0.22, 0.7, 0.36][i % 7];
        c.lineTo(x - w, y + d - w);
        c.quadraticCurveTo(x - w, y + d, x, y + d);
        c.quadraticCurveTo(x + w, y + d, x + w, y + d - w);
        c.quadraticCurveTo(x + w * 1.2, y + tall * 0.1, x + w * 1.7, y + tall * 0.12);
      }
      c.lineTo(r + 0.1, y1 - 0.4);
      c.closePath();
    }, 0.02);
  },
  function pleats(pen, h, r, y0, y1) {
    for (let i = 0; i < 11; i++) if (i % 2 === 0) {
      const [a, b] = [mix(-FRONT, FRONT, i / 11), mix(-FRONT, FRONT, (i + 1) / 11)];
      pen.facet(h.trim, onFloor(r, a, y1), onFloor(r, b, y1), onFloor(r, b, y0), onFloor(r, a, y0));
    }
  },
  function quilt(pen, h, r, y0, y1) {
    const n = 9;
    pen.stroke(deep(h.look, h.icing, 0.3), 0.016, (c) => {
      for (let i = -2; i <= n + 2; i++) for (const m of [-1, 1]) {
        c.moveTo(...onFloor(r, mix(-FRONT, FRONT, i / n), y1));
        c.lineTo(...onFloor(r, mix(-FRONT, FRONT, (i + m * 1.5) / n), y0));
      }
    });
    for (let i = 0; i <= n; i++) pen.disc(h.gold, ...onFloor(r, mix(-FRONT, FRONT, (i + 0.25 + 0.5) / n), (y0 + y1) / 2), 0.026);
  },
  function layers(pen, h, r, y0, y1) {
    for (const [t, color] of [[0.3, h.cream], [0.72, h.cream]] as const) {
      pen.stroke(color, (y0 - y1) * 0.2, (c) => c.ellipse(0, mix(y1, y0, t), r, r * TILT, 0, 0, Math.PI));
      for (let i = 0; i < 9; i++) pen.disc(i % 3 ? h.berry : h.trim, ...onFloor(r, mix(-FRONT, FRONT, (i + 0.5) / 9), mix(y1, y0, t)), 0.03, 0.026);
    }
  },
  function petals(pen, h, r, y0, y1) {
    const rows = 3;
    const step = (y0 - y1) / rows;
    for (let row = rows - 1; row >= 0; row--) for (let i = -1; i < 10; i++) {
      const turn = mix(-FRONT, FRONT, (i + (row % 2 ? 0.5 : 0) + 0.5) / 9);
      const [x, y] = onFloor(r, turn, y1 + step * (row + 0.3));
      pen.form(row % 2 ? h.trim : h.icing, (c) => c.ellipse(x, y, r * 0.19 * Math.max(0.3, Math.cos(turn)), step * 1.05, 0, 0, Math.PI), 0.018);
    }
    pen.flat(h.icing, -r, y1 - 0.4, r * 2, 0.4);
  },
  function blossoms(pen, h, r, y0, y1) {
    for (let i = 0; i < 7; i++) {
      const turn = mix(-FRONT, FRONT, (i + 0.5) / 7);
      const [x, y] = onFloor(r, turn, mix(y1, y0, i % 2 ? 0.34 : 0.66));
      const squeeze = Math.max(0.4, Math.cos(turn));
      pen.form(i % 2 ? h.trim : h.second, (c) => {
        for (let k = 0; k < 5; k++) {
          const [px, py] = polar(0.04, (k / 5) * TAU, x, y);
          c.moveTo(x + (px - x) * squeeze + 0.034 * squeeze, py);
          c.ellipse(x + (px - x) * squeeze, py, 0.034 * squeeze, 0.034, 0, 0, TAU);
        }
      }, 0.014);
      pen.disc(h.gold, x, y, 0.02);
    }
  },
];

type Post = (pen: Pen, h: Hall, tall: number) => void;

/** Columns stand on y = 0 */
const POSTS: readonly Post[] = [
  function sugar(pen, h, tall) {
    pen.box(h.sugar, -0.032, -tall, 0.064, tall, 0, 0.018);
    pen.line(deep(h.look, h.sugar, 0.26), 0.012, [0.014, -tall], [0.014, 0]);
    for (const y of [-0.03, -tall]) pen.box(h.gold, -0.05, y, 0.1, 0.034, 0.01, 0.016);
  },
  function cane(pen, h, tall) {
    pen.box(h.cream, -0.03, -tall, 0.06, tall, 0.02, 0.018);
    pen.clip((c) => c.rect(-0.03, -tall, 0.06, tall), () => {
      for (let y = 0; y > -tall - 0.06; y -= 0.085) pen.line(h.berry, 0.034, [-0.05, y], [0.05, y - 0.05]);
    });
  },
  function macarons(pen, h, tall) {
    const n = Math.round(tall / 0.075);
    for (let i = 0; i < n; i++) pen.box([h.second, h.cream, h.trim][i % 3], -0.045, -((i + 1) / n) * tall, 0.09, tall / n, 0.024, 0.014);
  },
  function glass(pen, h, tall) {
    pen.poly(withAlpha(h.sugar, 0.85), [[-0.05, -tall], [0.05, -tall], [0.012, -tall * 0.42], [0.012, -0.02], [0.05, 0], [-0.05, 0], [-0.012, -0.02], [-0.012, -tall * 0.42]], 0.016);
    pen.facet(h.gold, [-0.04, -tall * 0.86], [0.04, -tall * 0.86], [0.004, -tall * 0.46], [-0.004, -tall * 0.46]);
  },
  function wafer(pen, h, tall) {
    pen.box(near(h.look, 34, 0.68), -0.036, -tall, 0.072, tall, 0.01, 0.018);
    pen.stroke(h.choc, 0.012, (c) => {
      for (let y = 0; y > -tall; y -= 0.06) {
        c.moveTo(-0.034, y);
        c.lineTo(0.034, y - 0.035);
      }
    });
  },
];

/** One round floor with light from the left */
function floorOf(pen: Pen, h: Hall, r: number, y0: number, y1: number, coat: Coat) {
  const body = (c: Ctx) => side(c, r, y0, y1);
  pen.form(h.icing, body, 0.026);
  pen.clip(body, () => {
    coat(pen, h, r, y0, y1);
    const shade = (from: number, to: number, by: number) => pen.flat(withAlpha(h.line, by), r * from, y1 - 0.1, r * (to - from), y0 - y1 + r * TILT + 0.2);
    pen.flat(withAlpha(h.cream, 0.4), -r * 0.8, y1 - 0.1, r * 0.2, y0 - y1 + r * TILT + 0.2);
    shade(0.42, 1.1, 0.13);
    shade(0.76, 1.1, 0.16);
    shade(-1.1, -0.93, 0.1);
  });
  const top = light(h.look, h.icing, 0.4);
  pen.ball(top, 0, y1, r, r * TILT, 0, 0.022);
  pen.stroke(withAlpha(h.trim, 0.8), 0.018, (c) => c.ellipse(0, y1, r * 0.9, r * 0.9 * TILT, 0, 0, TAU));
}

/** Steps that wind up around a floor */
function flight(pen: Pen, h: Hall, r: number, y0: number, y1: number, from: number, to: number, solid: boolean) {
  const n = Math.max(6, Math.round((y0 - y1) / 0.05));
  const [inner, outer] = [r + 0.01, r + 0.15];
  const order = Array.from({ length: n }, (_, i) => i);
  if (Math.abs(to) > Math.abs(from)) order.reverse();
  for (const i of order) {
    const [a, b] = [mix(from, to, i / n), mix(from, to, (i + 1) / n)];
    const y = mix(y0, y1, (i + 1) / n);
    const foot = solid ? y0 : y + 0.045;
    const edge = i % 2 ? h.trim : h.second;
    pen.poly(a > 0.5 ? deep(h.look, edge, 0.2) : edge, [onFloor(outer, a, y), onFloor(outer, b, y), onFloor(outer, b, foot), onFloor(outer, a, foot)], 0.016);
    pen.poly(h.cream, [onFloor(outer, a, y), onFloor(outer, b, y), onFloor(inner, b, y), onFloor(inner, a, y)], 0.016);
  }
  // A rail of icing
  const rail = Array.from({ length: 9 }, (_, i) => onFloor(outer, mix(from, to, i / 8), mix(y0, y1, i / 8) - 0.13));
  pen.curve(h.line, 0.034, rail);
  pen.curve(h.gold, 0.018, rail);
}

function marzipanRose(pen: Pen, h: Hall, color: string) {
  const tiny = pen.pixel < 6;
  for (const a of [0.3, 2.84]) pen.form(h.leaf, (c) => c.ellipse(Math.cos(a) * 0.84, Math.sin(a) * 0.7, 0.42, 0.2, a, 0, TAU), 0.05);
  for (const [r, n, from, tone] of [[0.62, 6, 0.1, deep(h.look, color, 0.14)], [0.4, 5, 0.6, color], [0.2, 3, 0.2, light(h.look, color, 0.2)]] as const) {
    if (tiny) {
      pen.ball(tone, 0, 0, r * 1.45, r * 1.45, 0, 0.05);
      continue;
    }
    for (let i = 0; i < n; i++) {
      const a = from + (i / n) * TAU;
      pen.form(tone, (c) => c.ellipse(Math.cos(a) * r, Math.sin(a) * r, 0.42 * (0.5 + r * 0.8), 0.34 * (0.5 + r * 0.8), a + FRONT, 0, TAU), 0.05);
    }
  }
  if (!tiny) pen.curve(deep(h.look, color, 0.5), 0.06, Array.from({ length: 12 }, (_, i) => polar(0.03 + i * 0.016, i * 0.75)));
}

// ── The guests ─────────

const DANCE = {
  waltz: { hip: [0, -0.47], neck: [0.02, -0.79], hands: [[0.17, -0.9], [0.24, -0.58]], feet: [[-0.1, -0.01], [0.09, 0]] },
  swing: { hip: [-0.03, -0.45], neck: [-0.08, -0.76], hands: [[-0.26, -0.98], [0.28, -0.66]], feet: [[0.22, -0.2], [-0.02, 0]], mood: 'laugh', nod: -0.1 },
  close: { hip: [0.01, -0.47], neck: [0.05, -0.79], hands: [[0.2, -0.66], [0.2, -0.56]], feet: [[-0.06, 0], [0.05, 0]], mood: 'shut', nod: 0.12 },
  lead: { hip: [0, -0.47], neck: [0.01, -0.79], hands: [[-0.16, -0.6], [0.26, -1.04]], feet: [[-0.1, 0], [0.08, 0]], nod: -0.1 },
  twirl: { hip: [0, -0.49], neck: [0, -0.8], hands: [[-0.24, -0.72], [0.07, -1.08]], feet: [[-0.03, -0.02], [0.18, -0.22]], legs: [1, 1], face: 0, mood: 'laugh' },
  jump: { hip: [0, -0.56], neck: [0, -0.86], hands: [[-0.24, -1.08], [0.24, -1.08]], feet: [[-0.17, -0.2], [0.17, -0.18]], face: 0, mood: 'laugh', arms: [-1, 1] },
  serve: { hip: [0, -0.47], neck: [0.02, -0.79], hands: [[-0.14, -0.58], [0.2, -0.88]], feet: [[-0.17, -0.04], [0.14, 0]] },
  climb: { hip: [-0.02, -0.52], neck: [0.05, -0.82], hands: [[0.2, -0.84], [-0.1, -1.06]], feet: [[0.14, -0.22], [0.1, 0]] },
  sit: { hip: [0, -0.28], neck: [0.02, -0.6], hands: [[0.15, -0.4], [0.24, -0.5]], feet: [[0.17, 0], [0.22, 0]] },
  gossip: { hip: [0, -0.28], neck: [0.07, -0.59], hands: [[0.14, -0.4], [0.2, -0.72]], feet: [[0.17, 0], [0.22, 0]], mood: 'open', nod: 0.1 },
  blow: { hip: [0, -0.47], neck: [0, -0.79], hands: [[0.2, -0.84], [0.28, -0.88]], feet: [[-0.08, 0], [0.08, 0]], mood: 'puff', nod: -0.2 },
  pluck: { hip: [0, -0.47], neck: [0.02, -0.79], hands: [[0.16, -0.86], [0.2, -0.54]], feet: [[-0.08, 0], [0.1, 0]], mood: 'shut' },
  squeeze: { hip: [0, -0.47], neck: [0, -0.79], hands: [[-0.2, -0.62], [0.2, -0.62]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'open', arms: [-1, 1] },
  hush: { hip: [0, -0.4], neck: [0, -0.72], hands: [[-0.12, -0.5], [0.05, -0.83]], feet: [[-0.06, 0], [0.06, 0]], face: 0, mood: 'smile' },
  taste: { hip: [0, -0.45], neck: [0.06, -0.76], hands: [[0.26, -0.62], [0.2, -0.78]], feet: [[-0.09, 0], [0.09, 0]], mood: 'shut' },
  search: { hip: [0, -0.46], neck: [0.06, -0.77], hands: [[0.16, -0.94], [0.2, -0.92]], feet: [[-0.12, 0], [0.1, 0]], mood: 'open' },
} satisfies Record<string, Pose>;

type Role = 'guest' | 'waiter' | 'child' | 'elder' | 'bride' | 'groom';

interface Stage {
  pen: Pen;
  h: Hall;
  /** Two people of the party do not look alike, so each has a number */
  person: (number_: number, x: number, y: number, pose: Pose, role?: Role, extra?: Extras, mirror?: boolean, size?: number) => void;
}

type Act = (stage: Stage) => void;

/** All of these stand on y = 0 and are about one person tall */
const COUPLES: readonly Act[] = [
  ({ person }) => {
    person(0, -0.17, 0, DANCE.waltz);
    person(1, 0.17, 0, DANCE.waltz, 'guest', {}, true);
  },
  ({ person }) => {
    person(0, -0.29, 0, DANCE.swing);
    person(1, 0.27, 0, DANCE.swing, 'guest', {}, true);
  },
  ({ person }) => {
    person(0, -0.13, 0, DANCE.close, 'elder');
    person(1, 0.14, 0, DANCE.close, 'elder', {}, true);
  },
  ({ person }) => {
    person(0, -0.18, 0, DANCE.lead);
    person(1, 0.1, 0, DANCE.twirl);
  },
  ({ person }) => {
    person(0, -0.2, 0, { ...DANCE.waltz, hands: [[0.2, -0.6], [0.22, -0.52]], nod: 0.2 }, 'elder');
    person(1, 0.17, 0, { ...DANCE.swing, hands: [[-0.2, -0.9], [0.2, -0.76]], feet: [[-0.08, 0], [0.1, 0]] }, 'child', {}, true, 0.72);
  },
];

const tray = (h: Hall): ((pen: Pen) => void) => (pen) => {
  pen.box(h.gold, -0.14, -0.05, 0.28, 0.03, 0.01, 0.016);
  for (const x of [-0.08, 0, 0.08]) pen.poly(withAlpha(h.sugar, 0.9), [[x - 0.03, -0.15], [x + 0.03, -0.15], [x, -0.05]], 0.012);
};

const LEDGE: readonly Act[] = [
  ({ h, person }) => person(2, 0, 0, DANCE.serve, 'waiter', { held: [null, tray(h)] }),
  ({ pen, h, person }) => {
    // Two who know everything
    pen.box(h.berry, -0.44, -0.58, 0.88, 0.4, 0.14, 0.03);
    pen.box(light(h.look, h.berry, 0.2), -0.46, -0.32, 0.92, 0.2, 0.07, 0.03);
    for (const x of [-0.36, 0.32]) pen.flat(h.line, x, -0.12, 0.05, 0.12);
    person(3, -0.2, -0.02, DANCE.gossip, 'elder', { held: [null, (p) => p.form(h.gold, (c) => {
      c.moveTo(0, 0.02);
      c.arc(0, 0.02, 0.15, -2.6, -0.6);
      c.closePath();
    }, 0.02)] });
    person(4, 0.22, -0.02, DANCE.gossip, 'elder', {}, true);
  },
  ({ person }) => person(5, 0, 0, DANCE.jump, 'child', {}, false, 0.74),
  ({ h, person }) => person(6, 0, 0, DANCE.taste, 'child', { held: [null, (p) => p.ball(h.cream, 0.05, -0.04, 0.05, 0.05, 0, 0.018)] }, false, 0.8),
  ({ h, person }) => {
    // Where is the bridal couple?
    person(7, 0, 0, DANCE.search, 'guest', { held: [null, (p) => {
      for (const y of [-0.02, 0.05]) p.box(h.line, 0, y - 0.03, 0.14, 0.055, 0.02, 0);
    }] });
  },
  ({ pen, h, person }) => {
    person(8, -0.06, 0, DANCE.sit, 'guest', { held: [null, (p) => {
      p.ball(h.sugar, 0.04, 0, 0.11, 0.035, 0, 0.016);
      p.poly(h.icing, [[-0.03, -0.02], [0.11, -0.02], [0.11, -0.13]], 0.016);
    }] });
    pen.box(h.second, -0.2, -0.22, 0.26, 0.22, 0.05, 0.026);
  },
];

/** The band. A rose of marzipan stands in front of it. */
const BAND: Act = ({ pen, h, person }) => {
  person(9, -0.5, 0, DANCE.blow, 'guest', { held: [null, (p) => {
    p.line(h.line, 0.06, [-0.12, 0.0], [0.12, 0]);
    p.line(h.gold, 0.036, [-0.12, 0.0], [0.12, 0]);
    p.poly(h.gold, [[0.1, -0.02], [0.22, -0.1], [0.22, 0.1], [0.1, 0.02]], 0.02);
  }] });
  person(10, 0.5, 0, DANCE.squeeze, 'guest', { chest: (p) => {
    p.box(h.berry, -0.2, 0.1, 0.13, 0.22, 0.02, 0.022);
    p.box(h.berry, 0.07, 0.1, 0.13, 0.22, 0.02, 0.022);
    for (let i = 0; i < 4; i++) p.box(i % 2 ? h.line : h.cream, -0.07 + i * 0.035, 0.11, 0.035, 0.2, 0, 0.01);
  } });
  pen.at(0.13, 0, 1, (p) => {
    p.line(h.line, 0.05, [0, -0.6], [0.06, -1.14]);
    p.blob(h.choc, [[-0.02, -0.68], [0.13, -0.6], [0.1, -0.42], [0.18, -0.2], [0, -0.06], [-0.18, -0.2], [-0.1, -0.42], [-0.13, -0.6]], 0.026);
    p.stroke(h.cream, 0.012, (c) => {
      for (const x of [-0.02, 0.02]) {
        c.moveTo(x, -0.16);
        c.lineTo(x + 0.05, -1.08);
      }
    });
  });
  person(11, -0.06, 0, DANCE.pluck);
};

/** What stands on the highest floor */
const TOPS: readonly Act[] = [
  ({ pen, h, person }) => {
    // They hide
    person(12, -0.24, 0.02, { ...DANCE.hush, nod: 0.12 }, 'bride');
    person(13, 0.24, 0.02, { ...DANCE.hush, nod: -0.12, hands: [[-0.05, -0.83], [0.12, -0.5]] }, 'groom');
    pen.at(0, -0.24, 0.42, (p) => marzipanRose(p, h, h.rose));
  },
  ({ pen, h }) => {
    // Nobody saw who let the dog in
    for (const [x, y, r] of [[-0.3, -0.1, 0.2], [0.3, -0.1, 0.2], [0, -0.12, 0.3]]) pen.ball(h.cream, x, y, r, r * 0.8, 0, 0.026);
    pen.at(0, -0.34, 1, (p) => {
      p.limb(h.choc, [[0.3, 0.0], [0.42, -0.16], [0.38, -0.3]], [0.05, 0.036, 0.02], 0.026);
      p.ball(h.choc, 0.06, 0.04, 0.3, 0.2, 0, 0.026);
      p.at(-0.2, -0.18, 1, (q) => {
        q.ball(h.choc, 0, 0, 0.2, 0.18, 0, 0.026);
        q.ball(light(h.look, h.choc, 0.45), -0.12, 0.06, 0.13, 0.09, 0, 0.022);
        q.ball(h.cream, -0.2, 0.0, 0.07, 0.055, 0, 0.018);
        q.disc(h.line, -0.05, -0.05, 0.026, 0.034);
        q.blob(deep(h.look, h.choc, 0.3), [[0.08, -0.14], [0.22, -0.06], [0.2, 0.16], [0.08, 0.1]], 0.022);
        q.form(h.berry, (c) => c.ellipse(-0.1, 0.16, 0.036, 0.07, 0.2, 0, TAU), 0.016);
      });
    });
    for (const [x, y, r] of [[-0.2, -0.16, 0.16], [0.14, -0.14, 0.18], [0.4, -0.06, 0.11], [-0.44, -0.05, 0.1]]) pen.ball(h.cream, x, y, r, r * 0.76, 0, 0.026);
  },
  ({ pen, h, person }) => {
    // A small pavilion of sugar
    for (const x of [-0.42, 0.42]) pen.at(x, 0, 1.3, (p) => POSTS[0](p, h, 0.78));
    person(14, -0.15, 0, DANCE.close, 'bride');
    person(15, 0.16, 0, DANCE.close, 'groom', {}, true);
    pen.form(h.rose, (c) => {
      c.moveTo(-0.54, -1.0);
      c.bezierCurveTo(-0.5, -1.5, -0.1, -1.4, 0, -1.72);
      c.bezierCurveTo(0.1, -1.4, 0.5, -1.5, 0.54, -1.0);
      c.closePath();
    }, 0.036);
    for (let i = 0; i < 6; i++) pen.ball(i % 2 ? h.cream : h.gold, -0.45 + i * 0.18, -1.0, 0.09, 0.075, 0, 0.022);
    pen.ball(h.gold, 0, -1.74, 0.06, 0.06, 0, 0.022);
  },
  ({ pen, h, person }) => {
    // One child, one cherry
    pen.poly(h.cream, [[-0.42, 0.04], [0.42, 0.04], [0.3, -0.12], [-0.3, -0.12]], 0.03);
    for (const [y, w] of [[-0.02, 0.44], [-0.15, 0.34], [-0.27, 0.23]]) pen.ball(h.cream, 0, y, w, 0.1, -0.08, 0.026);
    pen.curve(h.leaf, 0.036, [[0.02, -0.8], [0.12, -1.04], [0.3, -1.14]]);
    pen.ball(h.berry, 0, -0.56, 0.27, 0.27, 0, 0.032);
    pen.disc(withAlpha(h.cream, 0.7), -0.11, -0.67, 0.06, 0.04, -0.6);
    person(16, 0.42, 0.02, { ...DANCE.taste, hands: [[0.24, -0.66], [0.26, -0.56]], mood: 'open' }, 'child', {}, true, 0.86);
  },
  ({ pen, h, person }) => {
    // The speech takes three hours
    pen.box(h.trim, -0.36, -0.12, 0.72, 0.14, 0.03, 0.03);
    person(17, -0.04, -0.12, { hip: [0, -0.47], neck: [0.01, -0.79], hands: [[0.2, -0.7], [0.28, -0.98]], feet: [[-0.08, 0], [0.08, 0]], mood: 'open', nod: -0.1 }, 'guest', { held: [(p) => {
      p.form(h.cream, (c) => {
        c.moveTo(-0.07, -0.1);
        c.lineTo(0.09, -0.1);
        c.lineTo(0.1, 0.34);
        c.quadraticCurveTo(0.12, 0.72, 0.4, 0.78);
        c.lineTo(0.38, 0.86);
        c.quadraticCurveTo(-0.02, 0.86, -0.06, 0.4);
        c.closePath();
      }, 0.02);
      p.stroke(h.line, 0.014, (c) => {
        for (let i = 0; i < 6; i++) {
          c.moveTo(-0.03, -0.04 + i * 0.09);
          c.lineTo(0.06, -0.04 + i * 0.09);
        }
      });
    }, null] });
  },
];

// scheme-mode: semantic — bg tints the hall, foregrounds for icing, cloth and clothes
export const weddingCakeBallrooms: PatternGenerator = {
  name: 'wedding-cake-ballrooms',
  displayName: 'Wedding Cake Ballrooms',
  description:
    'Wedding cakes so large that the guests dance on every floor, between columns of sugar and macarons. A band plays behind a marzipan rose, waiters carry ladders, two grandmothers on a sofa know everything, the bridal couple hides and a dog sits in the cream.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cakeSize = getParam(options, paramDefs, 'cakeSize');
    const floors = Math.round(getParam(options, paramDefs, 'floors'));
    const party = getParam(options, paramDefs, 'party');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.265, 78);
    const [slideX, slideY, firstCoat, firstTop, coatStep, firstPost, firstCloth, firstBand] = rolls(forkRand(rand), 8);
    const placeAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.022);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const tone = (level: number) => toned(look, look.brights[0], level);
    const wash = (hue: number, level: number, plain: number) => (single ? tone(plain) : near(look, hue, level));
    const cream = lerpColor(pale, bg, night ? 0 : 0.02);
    const hall: Hall = {
      look,
      line: lerpColor(ink, night ? bg : pale, 0.04),
      cream,
      gold: wash(46, 0.74, 0.76),
      leaf: wash(130, 0.5, 0.5),
      berry: wash(4, 0.48, 0.42),
      choc: wash(24, 0.3, 0.3),
      rose: wash(345, 0.64, 0.68),
      sugar: lerpColor(pale, single ? tone(0.7) : near(look, 210, 0.7), 0.16),
      icing: pale,
      trim: pale,
      second: pale,
    };
    const cloths = Array.from({ length: 4 }, (_, i) => {
      const color = look.brights[wrap(i + Math.floor(firstCloth * look.brights.length), look.brights.length)];
      const cloth = toned(look, color, single ? 0.3 + i * 0.08 : night ? 0.24 : 0.4);
      return night ? lerpColor(cloth, bg, 0.3) : cloth;
    });

    const HEIGHTS = { stand: 0.17, drum: 0.27, room: 0.54, top: 0.5 };
    const [across, down] = [2.5, 0.66 + (HEIGHTS.drum + HEIGHTS.room) * (floors - 1) * 0.86];
    const offY = (slideY - 0.5) * 0.5 + down * 0.44;
    const stride = [1, 2, 3][Math.floor(coatStep * 3)];

    /** Whether a box around a place can show in the picture */
    const shows = (x: number, y: number, rx: number, ry: number) => Math.abs(x) <= halfX + rx && Math.abs(y) <= halfY + ry;
    const cake = (p: Pen, row: number, col: number, luck: readonly number[], home: Dot) => {
      const inside = (x: number, y: number, rx: number, ry = rx) => shows(home[0] + x * cakeSize, home[1] + y * cakeSize, rx * cakeSize, ry * cakeSize);
      const kind = wrap(col * stride + row * 2 + Math.floor(firstCoat * COATS.length), COATS.length);
      const first = Math.floor(luck[0] * look.brights.length);
      const hue = (k: number) => look.brights[wrap(first + k, look.brights.length)];
      const h: Hall = {
        ...hall,
        icing: kind === 1 && !single ? near(look, 30, 0.42) : kind === 4 ? wash(38, 0.72, 0.74) : single ? tone(0.72 + (kind % 3) * 0.08) : lerpColor(toned(look, hue(0), 0.76), cream, 0.42),
        trim: kind === 1 ? cream : single ? tone(0.46 + (kind % 2) * 0.12) : toned(look, hue(1), 0.6),
        second: single ? tone(0.86) : toned(look, hue(2), 0.66),
      };
      const coats = [kind, wrap(kind + 1 + Math.floor(luck[1] * 5), COATS.length)];
      const post = POSTS[wrap(col + row * 2 + Math.floor(firstPost * POSTS.length), POSTS.length)];
      const guests = guestAt(row, col);
      const wears = Array.from({ length: 18 }, () => {
        const own = forkRand(guests);
        const extra = rolls(guests, 2);
        return { own, extra };
      });
      const person: (at: Pen, place: (x: number, y: number) => Dot) => Stage['person'] = (at, place) => (number_, x, y, pose, role = 'guest', extra = {}, mirror = false, size = 1) => {
        const { own, extra: [a, b] } = wears[number_ % wears.length];
        if (!inside(...place(x, y - 0.5 * size), 0.36)) {
          // The same numbers are drawn, because the next one with this number goes on from here
          rolls(own, 13);
          return;
        }
        const wear = wearOf(look, own, h.icing);
        if (role === 'elder') Object.assign(wear, { hair: lerpColor(ink, pale, 0.78), style: a < 0.55 ? 2 : a < 0.8 ? 4 : 6, legs: a < 0.7 ? 'skirt' : 'trousers', build: 1.1 + b * 0.3 });
        if (role === 'child') Object.assign(wear, { child: true, build: 1, legs: a < 0.5 ? 'skirt' : 'shorts', style: wear.style === 6 ? 0 : wear.style });
        if (role === 'waiter') Object.assign(wear, { top: cream, low: hall.line, legs: 'trousers', cloth: 0, sleeve: 0.95, shoe: hall.line });
        if (role === 'bride') Object.assign(wear, { top: cream, low: cream, trim: hall.gold, legs: 'skirt', hat: 'veil', hatColor: lerpColor(cream, hall.sugar, 0.6), style: 1, cloth: 0 });
        if (role === 'groom') Object.assign(wear, a < 0.4 ? { top: cream, low: cream, trim: hall.rose, legs: 'skirt', hat: 'veil', hatColor: lerpColor(cream, hall.sugar, 0.6), style: 7, cloth: 0 } : { top: hall.line, low: hall.line, trim: cream, legs: 'trousers', hat: 'top', hatColor: hall.line, cloth: 3 });
        if (role === 'guest' && b < 0.16) Object.assign(wear, { hat: b < 0.08 ? 'bow' : 'top' });
        at.at(x, y, size, (q) => drawPerson(q, wear, pose, extra), 0, mirror, 0.028);
      };
      const act = (x: number, y: number, play: Act, size = 0.36, mirror = false) => p.at(x, y, size, (q) => play({ pen: q, h, person: person(q, (px, py) => [x + px * (mirror ? -size : size), y + py * size]) }), 0, mirror, 0.028);

      const count = Math.max(2, floors - (luck[2] < 0.28 && floors > 2 ? 1 : 0));
      const radius = (i: number) => 1 - (i * (count === 2 ? 0.34 : count === 3 ? 0.27 : 0.21));
      // The plate on its foot
      p.poly(h.gold, [[-0.3, 0.06], [-0.16, -0.12], [0.16, -0.12], [0.3, 0.06]], 0.024);
      p.ball(h.gold, 0, 0.05, 0.34, 0.07, 0, 0.024);
      p.poly(h.gold, [[-0.2, 0.04], [-0.14, -0.1], [0.14, -0.1], [0.2, 0.04]], 0);
      p.form(deep(look, h.sugar, 0.16), (c) => side(c, 1.13, -HEIGHTS.stand + 0.045, -HEIGHTS.stand), 0.024);
      p.ball(h.sugar, 0, -HEIGHTS.stand, 1.13, 1.13 * TILT, 0, 0.022);
      let y = -HEIGHTS.stand;
      const bandFloor = wrap(col + row + Math.floor(firstBand * 3), 3) === 0 ? 0 : 9;
      for (let i = 0; i < count; i++) {
        const r = radius(i);
        const roof = y - HEIGHTS.drum;
        if (i > 0) {
          p.form(deep(look, h.sugar, 0.16), (c) => side(c, r + 0.05, y + 0.03, y), 0.022);
          p.ball(h.sugar, 0, y, r + 0.05, (r + 0.05) * TILT, 0, 0.02);
        }
        const drum = inside(0, (y + roof) / 2, r + 0.2, HEIGHTS.drum / 2 + r * TILT + 0.2);
        if (drum) {
          floorOf(p, h, r, y, roof, COATS[coats[i % 2]]);
          beads(p, h.cream, r, y - 0.01, 0.036);
          beads(p, i % 2 ? h.second : h.cream, r * 0.985, roof + 0.012, 0.036);
        }
        if (i === 0 && drum) flight(p, h, r, y, roof, luck[3] < 0.5 ? 0.25 : -0.25, luck[3] < 0.5 ? 1.15 : -1.15, true);
        const lk = rolls(placeAt(row, col, i + 2), 12);
        if (i === count - 1) {
          act(0, roof + 0.02, TOPS[wrap(col * 2 + row + Math.floor(firstTop * TOPS.length), TOPS.length)], 0.38, lk[0] < 0.5);
          break;
        }
        const next = radius(i + 1);
        const tall = HEIGHTS.room;
        const room = inside(0, roof - tall / 2, next + 0.1, tall / 2 + 0.3);
        if (room) for (const turn of [Math.PI - 0.62, Math.PI + 0.62]) p.at(...onFloor(next * 0.86, turn, roof), 1, (q) => post(q, { ...h, sugar: deep(look, h.sugar, 0.16) }, tall));
        // Lamps hang from the ceiling
        if (room) for (const x of [-0.3, 0.3]) {
          p.line(h.line, 0.016, [x * next, roof - tall], [x * next, roof - tall + 0.2]);
          p.disc(withAlpha(h.gold, 0.3), x * next, roof - tall + 0.24, 0.12);
          p.ball(lerpColor(h.gold, h.cream, 0.5), x * next, roof - tall + 0.24, 0.045, 0.045, 0, 0.016);
        }
        const floorY = roof + 0.05;
        const sofa = i > 0 && wrap(col + i, 2) === 0;
        if (i === bandFloor) {
          act(0, floorY - 0.01, BAND);
          if (room) p.at(0.02, roof + r * TILT * 0.72, 0.15, (q) => marzipanRose(q, h, h.rose));
          if (room) p.at(-0.17, roof + r * TILT * 0.76, 0.09, (q) => marzipanRose(q, h, h.gold));
        } else {
          const spots = i === 0 ? [-0.38, 0.38] : sofa ? [] : [0];
          spots.forEach((x, n) => {
            if (lk[n] < party) act(x * next, floorY + (lk[n + 2] - 0.5) * 0.04, COUPLES[Math.floor(lk[n + 4] * COUPLES.length)], 0.36, lk[n + 6] < 0.5);
          });
        }
        if (room) for (const turn of [-1.02, 1.02]) p.at(...onFloor(next * 0.9, turn, roof), 1, (q) => post(q, h, tall));
        // Those who stand in front
        const ledge = wrap(col * 3 + row + i * 2 + Math.floor(firstTop * 11), LEDGE.length);
        const ring = (r + next) / 2 + 0.03;
        if (sofa || (i === 0 && lk[8] < party && i !== bandFloor)) act(...onFloor(ring, i ? 0 : -0.1 + lk[9] * 0.2, roof), LEDGE[i ? 1 : ledge], 0.36, lk[10] < 0.5);
        if (lk[9] < party) act(...onFloor(ring, -0.98, roof), LEDGE[wrap(ledge + 2, LEDGE.length) === 1 ? 0 : wrap(ledge + 2, LEDGE.length)], 0.36);
        if (lk[10] < party) act(...onFloor(ring, 0.98, roof), LEDGE[wrap(ledge + 3, LEDGE.length) === 1 ? 4 : wrap(ledge + 3, LEDGE.length)], 0.36, true);
        y = roof - tall;
      }
      // A waiter takes the short way
      if (luck[4] < party * 0.8) {
        const left = luck[3] < 0.5 ? -1 : 1;
        const [foot, head]: [Dot, Dot] = [[left * 1.16, -0.1], [left * (radius(0) - 0.04), -HEIGHTS.stand - HEIGHTS.drum - 0.16]];
        const long = Math.hypot(head[0] - foot[0], head[1] - foot[1]);
        p.at(...foot, 1, (q) => {
          for (const x of [-0.07, 0.07]) {
            q.line(h.line, 0.044, [x, 0.02], [x * 0.9, -long]);
            q.line(near(look, 34, 0.64), 0.024, [x, 0.02], [x * 0.9, -long]);
          }
          for (let k = 1; k < 7; k++) q.line(near(look, 34, 0.64), 0.024, [-0.065, (-k / 7) * long], [0.065, (-k / 7) * long]);
        }, Math.atan2(head[1] - foot[1], head[0] - foot[0]) + FRONT);
        act(...between(foot, head, 0.24), ({ person: put }) => put(16, 0, 0, DANCE.climb, 'waiter', { held: [null, tray(h)] }), 0.36, left > 0);
      }
    };

    for (let row = Math.floor((-halfY - offY - 1.2) / down); row <= Math.ceil((halfY - offY + down * 1.5) / down); row++) {
      const y = offY + row * down;
      const offX = (slideX + (wrap(row, 2) ? 0.5 : 0)) * across;
      const [from, to] = [Math.floor((-halfX - offX - 1.5) / across), Math.ceil((halfX - offX + 1.5) / across)];
      const cloth = cloths[wrap(row, cloths.length)];
      // The hall, then round tables with long cloths
      pen.flat(night ? lerpColor(cloth, bg, 0.4) : deep(look, cloth, 0.22), -halfX - 0.1, y - 0.02, halfX * 2 + 0.2, down + 1);
      for (let col = from; col <= to; col++) {
        const x = offX + col * across;
        const r = 1.235;
        if (shows(x, y + down / 2, r + 0.1, down / 2 + r * TILT + 0.1)) pen.at(x, y, 1, (p) => {
          p.form(cloth, (c) => side(c, r, down + 0.6, 0), 0.026);
          p.clip((c) => side(c, r, down + 0.6, 0), () => {
            for (let i = 0; i < 9; i++) {
              const [a, b] = [mix(-FRONT, FRONT, (i + 0.2) / 9), mix(-FRONT, FRONT, (i + 0.62) / 9)];
              p.facet(deep(look, cloth, 0.12), onFloor(r, a, 0.02), onFloor(r, b, down), onFloor(r, a, down));
            }
            p.stroke(light(look, cloth, 0.4), 0.03, (c) => {
              for (let i = 0; i < 12; i++) {
                const [a, b] = [onFloor(r, mix(-FRONT, FRONT, i / 12), 0.12), onFloor(r, mix(-FRONT, FRONT, (i + 1) / 12), 0.12)];
                c.moveTo(...a);
                c.quadraticCurveTo((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + 0.11, ...b);
              }
            });
          });
          p.ball(light(look, cloth, 0.12), 0, 0, r, r * TILT, 0, 0.024);
        });
      }
      for (let col = from; col <= to; col++) {
        const luck = rolls(placeAt(row, col, 0), 20);
        const x = offX + col * across;
        pen.at(x, y + 0.02, cakeSize, (p) => cake(p, row, col, luck, [x, y + 0.02]));
        // Crumbs, flowers and small lamps on the cloth
        if (shows(x, y, 1.5, 0.6)) pen.at(x, y, 1, (p) => {
          for (let i = 0; i < 6; i++) {
            const [cx, cy] = onFloor(1.17, mix(-1.2, 1.2, (i + luck[8 + i]) / 6), 0.02);
            if (luck[14] < 0.4 + i * 0.1) p.poly(i % 2 ? hall.gold : cream, [[cx - 0.03, cy], [cx, cy - 0.034], [cx + 0.034, cy + 0.01]], 0.014);
          }
          for (const [n, end] of [-1, 1].entries()) if (luck[15 + n] < party) {
            const [lx, ly] = onFloor(1.16, end * (0.3 + luck[17 + n] * 0.5), 0.03);
            if (luck[17 + n] < 0.5) {
              p.disc(withAlpha(hall.gold, 0.28), lx, ly - 0.1, 0.17);
              p.box(hall.gold, lx - 0.05, ly - 0.17, 0.1, 0.17, 0.02, 0.018);
              p.disc(cream, lx, ly - 0.08, 0.02, 0.045);
            } else p.at(lx, ly - 0.05, 0.09, (q) => marzipanRose(q, hall, n ? hall.rose : cream));
          }
        });
      }
    }
    ctx.restore();
  },
};
