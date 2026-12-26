import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stoneSize', label: 'Stone Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'visitors', label: 'Visitors (quiet to crowded)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'landscape', label: 'Landscape (bare hills to groves and poppies)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.7 },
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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'bow' | 'top' | 'iron' | 'wreath' | 'cone' | 'hood';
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
  /** A tunic hangs over trousers, a chiton over bare legs */
  legs: 'trousers' | 'shorts' | 'skirt' | 'tunic' | 'chiton';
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
  const under = hat === 'baker' || hat === 'helmet' || hat === 'turban' || hat === 'iron' || hat === 'cone' || hat === 'hood';
  // What hangs down behind
  if (style === 1) pen.blob(hair, front ? [[0, -1.15], [1.05, -0.7], [1.2, 0.5], [1.05, 1.5], [0, 1.2], [-1.05, 1.5], [-1.2, 0.5], [-1.05, -0.7]] : [[-0.1, -1.12], [-1.05, -0.7], [-1.35, 0.3], [-1.3, 1.4], [-0.55, 1.45], [0, 0.8]]);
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
  } else if (hat === 'scarf' || hat === 'hood') {
    pen.form(color, (c) => {
      c.moveTo(front ? 1.02 : 0.8, -0.36);
      c.bezierCurveTo(1, -1.5, -0.7, -1.6, -1.12, -0.5);
      c.quadraticCurveTo(-1.34, 0.4, -0.9, front ? 0.3 : 0.95);
      c.quadraticCurveTo(-0.8, 0, front ? -0.72 : -0.5, -0.3);
      c.quadraticCurveTo(0.1, -0.74, front ? 1.02 : 0.8, -0.36);
    });
    pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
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
  else if (hat === 'iron') {
    // A round helmet with a brow band and a nose guard
    pen.form(color, dome(-0.34, -1.66));
    pen.limb(light(look, color, 0.45), [[-1.04, -0.42], [0, -0.58], [1.02, -0.46]], [0.13, 0.13, 0.13]);
    pen.limb(light(look, color, 0.45), front ? [[0, -0.6], [0, -0.02]] : [[0.72, -0.56], [0.84, -0.06]], [0.11, 0.07]);
    pen.line(light(look, color, 0.45), 0.13, [0.02, -0.6], [0.02, -1.42]);
  } else if (hat === 'wreath') for (let i = 0; i < 9; i++) {
    const t = i / 8 - 0.5;
    pen.ball(color, t * 2.1, -0.62 + Math.cos(t * 2.6) * -0.14, 0.24, 0.12, t < 0 ? -0.9 : 0.9);
  } else if (hat === 'cone') {
    pen.form(color, (c) => {
      c.moveTo(-1.75, -0.32);
      c.quadraticCurveTo(-0.7, -0.86, 0, -1.6);
      c.quadraticCurveTo(0.7, -0.86, 1.75, -0.36);
      c.quadraticCurveTo(0, -0.08, -1.75, -0.32);
    });
    for (const k of [-0.9, -0.3, 0.3, 0.9]) pen.line(deep(look, color, 0.3), 0.05, [k * 0.12, -1.38], [k * 1.3, -0.3]);
  } else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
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
    if (wear.legs === 'trousers' || wear.legs === 'tunic') pen.limb(i || front ? low : deep(look, low, 0.16), [start, knee, between(knee, ankle, 0.96)], wide);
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
  const short = wear.legs === 'tunic' || wear.legs === 'chiton';
  if (wear.legs === 'skirt' || short) {
    // The hem swings with the knees
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.228, 0.222, legs[i]));
    const [a, b] = knees[0][0] < knees[1][0] ? [knees[0], knees[1]] : [knees[1], knees[0]];
    const long = Math.max(a[1], b[1], hip[1] + 0.1) + 0.02;
    const drop = short ? mix(hip[1], long, 0.72) : long;
    const [x0, x1] = [Math.min(a[0] - 0.05, hip[0] - 0.13 * build), Math.max(b[0] + 0.05, hip[0] + 0.13 * build)];
    const skirt = (c: Ctx) => {
      c.moveTo(...at(0.72, -0.062 * build));
      c.quadraticCurveTo(hip[0] - 0.11 * build, hip[1] + 0.02, x0, drop);
      c.quadraticCurveTo((x0 + x1) / 2, drop + 0.05, x1, drop);
      c.quadraticCurveTo(hip[0] + 0.11 * build, hip[1] + 0.02, ...at(0.72, 0.062 * build));
      c.closePath();
    };
    pen.form(short ? top : low, skirt);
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
  if (short) pen.line(trim, 0.03, at(0.8, -0.078 * build * w), at(0.8, 0.078 * build * w));
  if (extra.chest) pen.at(neck[0], neck[1], 1, extra.chest, axis);
  const size = wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    drawHead(head, wear.child && wear.style === 6 ? { ...wear, style: 7 } : wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Stances ─────────

const STANCES = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.98], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  hello: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.47], [0.2, -1.04]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'laugh' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.28, -0.96]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  wonder: { hip: [-0.02, -0.46], neck: [-0.04, -0.78], hands: [[0.12, -0.55], [0.1, -0.74]], feet: [[-0.09, 0], [0.08, 0]], arms: [-1, -1], nod: -0.16, mood: 'open' },
  walk: { hip: [0, -0.45], neck: [0.02, -0.78], hands: [[0.18, -0.52], [-0.16, -0.5]], feet: [[-0.17, -0.03], [0.15, 0]] },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  carry: { hip: [0, -0.45], neck: [0, -0.78], hands: [[0.24, -0.62], [0.28, -0.58]], feet: [[-0.13, 0], [0.13, 0]], arms: [-1, -1] },
  push: { hip: [-0.1, -0.42], neck: [0.1, -0.68], hands: [[0.36, -0.64], [0.38, -0.56]], feet: [[-0.34, 0], [0.04, 0]], arms: [-1, -1], mood: 'puff' },
  pull: { hip: [-0.12, -0.4], neck: [-0.24, -0.7], hands: [[0.14, -0.6], [0.06, -0.56]], feet: [[0.12, 0], [0.22, 0]], arms: [-1, -1], mood: 'puff' },
  reach: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.2, -1.04], [0.26, -0.98]], feet: [[-0.09, 0], [0.09, 0]], arms: [-1, -1], nod: -0.1 },
  hammer: { hip: [-0.02, -0.44], neck: [0.1, -0.74], hands: [[0.32, -0.5], [0.22, -1.0]], feet: [[-0.14, 0], [0.12, 0]], arms: [-1, 1], nod: 0.14 },
  kneel: { hip: [-0.06, -0.25], neck: [0.08, -0.55], hands: [[0.3, -0.28], [0.34, -0.36]], feet: [[-0.3, -0.02], [0.1, 0]], arms: [-1, -1], nod: 0.2 },
  crouch: { hip: [-0.06, -0.2], neck: [0.08, -0.5], hands: [[0.28, -0.2], [0.34, -0.3]], feet: [[-0.02, 0], [0.1, 0]], arms: [-1, -1], nod: 0.16 },
  sit: { hip: [0, -0.07], neck: [-0.02, -0.4], hands: [[0.2, -0.24], [0.24, -0.22]], feet: [[0.36, 0], [0.42, 0]], arms: [-1, -1] },
  perch: { hip: [0, -0.05], neck: [0.01, -0.38], hands: [[0.14, -0.1], [0.2, -0.14]], feet: [[0.17, 0.34], [0.25, 0.32]], arms: [-1, -1] },
  lie: { hip: [0, -0.07], neck: [-0.3, -0.14], hands: [[-0.44, -0.04], [-0.12, -0.16]], feet: [[0.42, -0.03], [0.44, -0.05]], arms: [1, 1], nod: 0.5, mood: 'sleep' },
  slide: { hip: [-0.08, -0.08], neck: [-0.14, -0.4], hands: [[-0.28, -0.66], [0.04, -0.7]], feet: [[0.32, -0.06], [0.33, -0.02]], arms: [-1, -1], mood: 'laugh' },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.24, -0.92], [0.26, -0.7]], feet: [[0.12, -0.16], [0.08, 0]], arms: [-1, -1] },
  jump: { hip: [0, -0.62], neck: [0.03, -0.94], hands: [[-0.22, -1.12], [0.26, -1.16]], feet: [[-0.2, -0.3], [0.16, -0.26]], mood: 'laugh' },
} satisfies Record<string, Pose>;
type Stance = keyof typeof STANCES;

// ── Animals, about one unit long, feet at y = 0, turned to the right ─────────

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

function drawGoat(pen: Pen, fur: string, dark: string, horn: string) {
  const { look } = pen;
  pen.limb(fur, [[-0.42, -0.58], [-0.56, -0.7], [-0.54, -0.84]], [0.05, 0.05, 0.02]);
  for (const x of [-0.3, 0.22]) pen.limb(deep(look, fur, 0.24), [[x, -0.42], [x + 0.02, -0.2], [x + 0.08, -0.02]], [0.08, 0.045, 0.035]);
  pen.blob(fur, [[-0.48, -0.58], [-0.1, -0.64], [0.3, -0.7], [0.44, -0.52], [0.3, -0.32], [-0.1, -0.25], [-0.42, -0.34]]);
  if (pen.pixel > 24) for (const x of [-0.28, -0.1, 0.08]) pen.curve(deep(look, fur, 0.2), 0.022, [[x, -0.42], [x + 0.04, -0.34], [x + 0.02, -0.29]]);
  for (const x of [-0.36, 0.3]) {
    pen.limb(fur, [[x, -0.44], [x - 0.02, -0.2], [x, -0.03]], [0.09, 0.05, 0.038]);
    pen.box(dark, x - 0.05, -0.05, 0.11, 0.055, 0.015);
  }
  pen.limb(fur, [[0.3, -0.5], [0.44, -0.76], [0.5, -0.9]], [0.15, 0.1, 0.09]);
  pen.limb(horn, [[0.46, -1.02], [0.4, -1.2], [0.22, -1.26]], [0.045, 0.038, 0.012]);
  pen.blob(fur, [[0.62, -0.8], [0.66, -0.66], [0.72, -0.8]]);
  pen.blob(fur, [[0.4, -1.0], [0.54, -1.08], [0.74, -0.92], [0.82, -0.82], [0.74, -0.76], [0.56, -0.8], [0.42, -0.86]]);
  pen.limb(horn, [[0.53, -1.05], [0.5, -1.24], [0.32, -1.32]], [0.05, 0.042, 0.014]);
  pen.limb(deep(look, fur, 0.2), [[0.44, -0.97], [0.3, -0.94], [0.24, -0.86]], [0.03, 0.05, 0.02]);
  pen.disc(dark, 0.58, -0.96, 0.026, 0.034);
  pen.disc(dark, 0.79, -0.83, 0.018);
  pen.curve(dark, 0.018, [[0.78, -0.78], [0.7, -0.78], [0.66, -0.81]]);
}

/** How tall a grown-up is, in drawing units */
const TALL = 0.27;

interface Rock {
  main: string;
  shade: string;
  dark: string;
  light: string;
  line: string;
}

interface Guest {
  mirror?: boolean;
  size?: number;
  child?: boolean;
  hat?: Hat;
  pose?: Partial<Pose>;
  held?: Extras['held'];
  back?: Extras['back'];
}

/** A place in the hills: its pen stands on the grass, one unit is one drawing unit */
interface Spot {
  pen: Pen;
  look: Look;
  rock: Rock;
  colors: readonly string[];
  green: string;
  wood: string;
  gold: string;
  straw: string;
  /** Guests with a number from 10 on stay at home when it is quiet */
  person: (x: number, y: number, k: number, stance: Stance, guest?: Guest) => void;
  tint: (k: number) => string;
}

// ── Parts of the statue, about one unit tall, on y = 0 ─────────

/** Stone in two flat tones: light from the upper left, shade given by a second outline */
function carved(pen: Pen, rock: Rock, trace: (c: Ctx) => void, shade: (c: Ctx) => void, more?: () => void) {
  pen.form(rock.main, trace, pen.rim * 1.25, rock.line);
  pen.clip(trace, () => {
    pen.form(rock.shade, shade, 0);
    more?.();
  });
}

const crack = (pen: Pen, rock: Rock, ...points: Dot[]) => pen.line(rock.dark, 0.014, ...points);

/** Broken edge: a rough face with a light border */
function broken(pen: Pen, rock: Rock, points: readonly Dot[]) {
  pen.form(rock.light, (c) => {
    for (const point of points) c.lineTo(...point);
    c.closePath();
  }, pen.rim, rock.line);
}

function tufts(pen: Pen, green: string, from: number, to: number, y = 0.03) {
  const count = Math.round((to - from) / 0.085);
  for (let i = 0; i <= count; i++) {
    const x = mix(from, to, i / count);
    const h = 0.05 + ((i * 7) % 5) * 0.013;
    pen.facet(green, [x - 0.045, y + 0.012], [x - 0.03 + ((i * 3) % 4) * 0.008, y - h * 0.8], [x - 0.008, y - 0.012], [x + 0.012, y - h], [x + 0.045, y + 0.012]);
  }
}

function drawFoot(pen: Pen, rock: Rock) {
  // The sole of the sandal
  pen.blob(rock.shade, [[-0.68, 0.02], [-0.72, -0.12], [-0.5, -0.24], [0.4, -0.28], [1.04, -0.24], [1.1, -0.1], [0.74, 0.06], [0.2, 0.08]], pen.rim * 1.25);
  const body = (c: Ctx) => traceSmooth(c, [[-0.56, -0.04], [-0.66, -0.22], [-0.56, -0.5], [-0.5, -0.78], [-0.54, -1.06], [-0.26, -1.12], [0.02, -1.06], [0.04, -0.78], [0.24, -0.56], [0.6, -0.42], [0.9, -0.32], [0.92, -0.14], [0.56, -0.02], [0, -0.02]]);
  carved(pen, rock, body, (c) => traceSmooth(c, [[-0.8, 0.1], [-0.8, -0.5], [-0.62, -1.2], [-0.42, -1.1], [-0.4, -0.62], [-0.42, -0.34], [-0.2, -0.16], [0.3, -0.12], [1, -0.06], [1, 0.2]]), () => {
    // The ankle bone and tendons
    pen.arc(rock.shade, 0.03, -0.2, -0.46, 0.1, 0.2, Math.PI * 0.9);
    pen.curve(rock.shade, 0.022, [[0.1, -0.62], [0.36, -0.46], [0.62, -0.3]]);
    pen.curve(rock.shade, 0.022, [[0.06, -0.52], [0.26, -0.38], [0.44, -0.25]]);
  });
  // Toes, the smallest one is furthest away
  const toes: readonly [number, number, number][] = [[1, -0.24, 0.085], [0.93, -0.19, 0.095], [0.84, -0.15, 0.106], [0.72, -0.115, 0.118], [0.54, -0.115, 0.165]];
  for (const [i, [x, y, r]] of toes.entries()) {
    pen.limb(rock.main, [[x - 0.2, y - 0.12 + i * 0.005], [x - 0.02, y - 0.02]], [r * 0.9, r]);
    pen.arc(rock.shade, 0.02, x - 0.04, y, r * 0.74, 0.5, 2.2);
    pen.at(x + r * 0.34, y - r * 0.12, r, (nail) => nail.form(rock.light, (c) => {
      c.moveTo(-0.34, 0.24);
      c.quadraticCurveTo(-0.42, -0.36, 0.06, -0.44);
      c.quadraticCurveTo(0.52, -0.32, 0.42, 0.26);
      c.quadraticCurveTo(0.04, 0.44, -0.34, 0.24);
    }, 0.09, rock.dark), 0.14);
  }
  // Straps
  for (const [points, w] of [
    [[[0.6, -0.27], [0.42, -0.4], [0.2, -0.56]], 0.034],
    [[[-0.06, 0.0], [0.08, -0.3], [0.26, -0.55]], 0.05],
    [[[0.3, 0.02], [0.32, -0.26], [0.22, -0.56]], 0.04],
    [[[-0.58, -0.56], [-0.28, -0.6], [0.07, -0.72]], 0.05],
  ] as const) pen.limb(rock.shade, points, points.map(() => w));
  pen.ball(rock.light, 0.22, -0.57, 0.07, 0.06);
  broken(pen, rock, [[-0.54, -1.04], [-0.46, -1.13], [-0.34, -1.1], [-0.22, -1.17], [-0.1, -1.1], [0.02, -1.08], [0.0, -1.0], [-0.14, -0.98], [-0.26, -1.03], [-0.4, -0.97]]);
  crack(pen, rock, [-0.12, -1.02], [-0.16, -0.9], [-0.1, -0.84], [-0.14, -0.76]);
  crack(pen, rock, [-0.1, -0.84], [-0.04, -0.82]);
}

function drawHand(pen: Pen, rock: Rock) {
  const fingers: readonly { points: readonly Dot[]; r: number; cut?: boolean }[] = [
    { points: [[-0.27, -0.78], [-0.36, -1.0], [-0.41, -1.2]], r: 0.078 },
    { points: [[-0.1, -0.84], [-0.14, -1.14], [-0.15, -1.42]], r: 0.09 },
    { points: [[0.08, -0.85], [0.1, -1.12]], r: 0.094, cut: true },
    { points: [[0.25, -0.8], [0.32, -1.08], [0.35, -1.34]], r: 0.088 },
  ];
  for (const { points, r, cut } of fingers) {
    pen.limb(rock.main, points, points.map((_, i) => r * (1 - i * 0.07)), pen.rim * 1.25);
    const [x, y] = points[points.length - 1];
    if (cut) broken(pen, rock, [[x - r, y - 0.02], [x - r * 0.5, y - 0.09], [x + 0.01, y - 0.05], [x + r * 0.7, y - 0.11], [x + r, y - 0.01], [x + r * 0.3, y + 0.04], [x - r * 0.4, y + 0.03]]);
    for (const t of cut ? [0.55] : [0.4, 0.78]) {
      const [px, py] = between(points[0], points[points.length - 1], t);
      for (const d of [0, 0.024]) pen.line(rock.dark, 0.011, [px - r * 0.55, py + d], [px + r * 0.5, py + d - 0.008]);
    }
  }
  const palm = (c: Ctx) => traceSmooth(c, [[-0.22, 0.06], [-0.23, -0.24], [-0.33, -0.46], [-0.37, -0.76], [-0.2, -0.88], [0.1, -0.92], [0.33, -0.82], [0.34, -0.6], [0.26, -0.3], [0.22, 0.06]]);
  pen.limb(rock.main, [[0.12, -0.3], [0.4, -0.52], [0.54, -0.72], [0.58, -0.92]], [0.12, 0.12, 0.098, 0.08], pen.rim * 1.25);
  carved(pen, rock, palm, (c) => traceSmooth(c, [[0.5, 0.1], [0.1, 0.1], [0.12, -0.24], [0.22, -0.5], [0.24, -0.8], [0.5, -0.9]]), () => {
    pen.blob(rock.main, [[0, -0.3], [0.12, -0.5], [0.34, -0.6], [0.5, -0.5], [0.3, -0.3], [0.14, -0.22]], 0);
  });
  pen.curve(rock.dark, 0.016, [[-0.3, -0.66], [-0.08, -0.62], [0.12, -0.72], [0.18, -0.8]]);
  pen.curve(rock.dark, 0.016, [[-0.26, -0.5], [-0.04, -0.52], [0.14, -0.62]]);
  pen.curve(rock.dark, 0.016, [[-0.02, -0.26], [0.02, -0.46], [0.2, -0.58]]);
  // A carved bracelet
  pen.form(rock.light, (c) => {
    c.moveTo(-0.25, -0.17);
    c.quadraticCurveTo(0, -0.1, 0.25, -0.17);
    c.lineTo(0.26, -0.06);
    c.quadraticCurveTo(0, 0.01, -0.25, -0.06);
    c.closePath();
  }, pen.rim, rock.line);
  for (let i = 0; i < 6; i++) pen.disc(rock.shade, -0.19 + i * 0.076, -0.085 + (i > 0 && i < 5 ? 0.012 : 0), 0.024);
  crack(pen, rock, [-0.34, -0.6], [-0.24, -0.58], [-0.2, -0.64], [-0.1, -0.6], [-0.06, -0.68]);
}

function drawEar(pen: Pen, rock: Rock) {
  const slab = (c: Ctx) => {
    for (const point of [[-0.56, 0.06], [-0.62, -0.42], [-0.52, -0.6], [-0.56, -0.98], [-0.3, -1.22], [-0.1, -1.2], [0.14, -1.36], [0.44, -1.2], [0.6, -0.86], [0.52, -0.58], [0.62, -0.3], [0.54, 0.06]] as Dot[]) c.lineTo(...point);
    c.closePath();
  };
  carved(pen, rock, slab, (c) => {
    for (const point of [[0.3, 0.1], [0.36, -0.4], [0.5, -0.9], [0.3, -1.4], [0.8, -1.3], [0.8, 0.1]] as Dot[]) c.lineTo(...point);
    c.closePath();
  });
  crack(pen, rock, [-0.62, -0.42], [-0.5, -0.4], [-0.44, -0.3], [-0.46, -0.18], [-0.4, -0.08]);
  crack(pen, rock, [-0.5, -0.4], [-0.44, -0.46]);
  // The ear itself: rim, fold, hollow and lobe
  pen.blob(rock.light, [[0.02, -0.1], [0.18, -0.2], [0.24, -0.4], [0.42, -0.68], [0.42, -0.98], [0.2, -1.2], [-0.1, -1.18], [-0.32, -0.96], [-0.34, -0.7], [-0.24, -0.46], [-0.2, -0.26], [-0.12, -0.12]], pen.rim * 1.3);
  pen.blob(rock.shade, [[0.02, -0.34], [0.14, -0.44], [0.3, -0.7], [0.29, -0.93], [0.12, -1.08], [-0.08, -1.06], [-0.23, -0.9], [-0.22, -0.66], [-0.12, -0.42]]);
  pen.limb(rock.light, [[0.08, -0.4], [0.18, -0.62], [0.16, -0.84], [0.02, -0.96]], [0.03, 0.045, 0.04, 0.026]);
  pen.blob(rock.dark, [[-0.02, -0.4], [0.08, -0.5], [0.1, -0.7], [0, -0.84], [-0.16, -0.8], [-0.19, -0.62], [-0.12, -0.46]]);
  pen.blob(rock.light, [[-0.24, -0.72], [-0.13, -0.68], [-0.1, -0.58], [-0.17, -0.48], [-0.25, -0.5]]);
}

function drawNose(pen: Pen, rock: Rock) {
  const face = (c: Ctx) => {
    for (const point of [[-0.78, 0.06], [-0.72, -0.36], [-0.82, -0.62], [-0.64, -0.9], [-0.7, -1.16], [-0.5, -1.4]] as Dot[]) c.lineTo(...point);
    c.quadraticCurveTo(-0.32, -1.42, -0.2, -1.24);
    c.lineTo(0.42, -0.6);
    c.bezierCurveTo(0.62, -0.44, 0.58, -0.28, 0.36, -0.26);
    c.quadraticCurveTo(0.24, -0.24, 0.24, -0.16);
    c.bezierCurveTo(0.42, -0.12, 0.42, 0.02, 0.3, 0.06);
    c.closePath();
  };
  carved(pen, rock, face, (c) => {
    c.moveTo(0.7, 0.1);
    c.lineTo(-0.1, 0.1);
    c.bezierCurveTo(-0.24, -0.1, -0.2, -0.3, -0.06, -0.38);
    c.bezierCurveTo(0.1, -0.3, 0.34, -0.36, 0.7, -0.44);
    c.closePath();
  }, () => {
    pen.facet(rock.shade, [-0.9, 0.1], [-0.9, -1.5], [-0.58, -1.3], [-0.62, -1.1], [-0.52, -0.9], [-0.66, -0.6], [-0.6, -0.36], [-0.66, 0.1]);
    pen.stroke(rock.light, 0.05, (c) => {
      c.moveTo(-0.34, -1.36);
      c.lineTo(0.4, -0.58);
    });
  });
  // The wing of the nose and the nostril
  pen.form(rock.main, (c) => {
    c.moveTo(0.2, -0.2);
    c.bezierCurveTo(-0.02, -0.06, -0.16, -0.24, -0.06, -0.38);
    c.bezierCurveTo(0.02, -0.48, 0.18, -0.4, 0.22, -0.3);
    c.closePath();
  }, pen.rim, rock.line);
  pen.disc(rock.dark, 0.25, -0.29, 0.1, 0.042, -0.24);
  // Eye and brow
  pen.form(rock.light, (c) => {
    c.moveTo(-0.54, -0.8);
    c.quadraticCurveTo(-0.4, -1.0, -0.2, -0.84);
    c.quadraticCurveTo(-0.34, -0.7, -0.54, -0.8);
  }, pen.rim, rock.line);
  pen.curve(rock.dark, 0.03, [[-0.58, -0.82], [-0.4, -0.97], [-0.17, -0.83]]);
  pen.curve(rock.shade, 0.04, [[-0.6, -1.02], [-0.4, -1.14], [-0.2, -1.06]]);
  pen.curve(rock.dark, 0.016, [[0.36, -0.045], [0.2, -0.05], [0.06, -0.02]]);
  crack(pen, rock, [-0.72, -0.36], [-0.56, -0.4], [-0.48, -0.32], [-0.34, -0.36], [-0.28, -0.5]);
  crack(pen, rock, [-0.48, -0.32], [-0.46, -0.22]);
}

function carveHead(pen: Pen, rock: Rock, leaf: string) {
  const skull = (c: Ctx) => traceSmooth(c, [[-0.52, 0.08], [-0.56, -0.36], [-0.46, -0.72], [0, -0.92], [0.46, -0.72], [0.56, -0.36], [0.52, 0.08]]);
  carved(pen, rock, skull, (c) => traceSmooth(c, [[0.8, 0.2], [0.28, 0.2], [0.42, -0.2], [0.3, -0.6], [0.3, -1], [0.8, -1]]), () => {
    // Nose and brows run into each other
    pen.facet(rock.shade, [0.06, -0.38], [0.12, 0.1], [0, 0.1], [0, -0.38]);
    pen.curve(rock.dark, 0.022, [[-0.42, -0.36], [-0.26, -0.44], [-0.09, -0.36], [-0.09, 0.08]]);
    pen.curve(rock.dark, 0.022, [[0.42, -0.36], [0.26, -0.44], [0.1, -0.36], [0.1, 0.08]]);
  });
  for (const s of [-1, 1]) {
    pen.form(rock.light, (c) => {
      c.moveTo(s * 0.13, -0.17);
      c.quadraticCurveTo(s * 0.26, -0.34, s * 0.42, -0.2);
      c.quadraticCurveTo(s * 0.28, -0.07, s * 0.13, -0.17);
    }, pen.rim, rock.line);
    pen.curve(rock.dark, 0.03, [[s * 0.11, -0.17], [s * 0.26, -0.27], [s * 0.45, -0.19]]);
  }
  crack(pen, rock, [0.36, -0.58], [0.3, -0.48], [0.36, -0.4], [0.3, -0.3]);
  // Curls in rows, and a wreath of stone leaves
  const curl = (x: number, y: number, r: number, turn: number) => {
    pen.ball(rock.main, x, y, r, r, 0, pen.rim);
    pen.stroke(rock.dark, r * 0.2, (c) => {
      for (let i = 0; i <= 14; i++) c.lineTo(...polar(r * (0.76 - i * 0.05), turn + i * 0.62, x, y));
    });
  };
  for (const [count, rx, ry, r] of [[7, 0.36, 0.74, 0.115], [9, 0.5, 0.62, 0.115]]) for (let i = 0; i < count; i++) {
    const a = Math.PI + ((i + 0.5) / count) * Math.PI;
    curl(Math.cos(a) * rx, -0.2 + Math.sin(a) * ry, r, a + 1);
  }
  for (let i = 0; i < 11; i++) {
    const a = Math.PI + ((i + 0.5) / 11) * Math.PI;
    if (i === 7) continue;
    const s = i < 5 ? 1 : -1;
    pen.ball(i % 4 === 2 ? leaf : rock.light, Math.cos(a) * 0.6, -0.26 + Math.sin(a) * 0.66, 0.1, 0.044, a + s * 1.2, pen.rim * 0.9);
  }
}

function drawFinger(pen: Pen, rock: Rock) {
  const points: Dot[] = [[-0.62, -0.16], [-0.1, -0.21], [0.36, -0.17], [0.66, -0.15]];
  pen.limb(rock.main, points, [0.19, 0.185, 0.17, 0.135], pen.rim * 1.25);
  pen.clip((c) => c.rect(-0.9, -0.16, 1.8, 0.4), () => pen.limb(rock.shade, points.map(([x, y]): Dot => [x, y + 0.02]), [0.172, 0.165, 0.15, 0.115], 0));
  for (const x of [-0.16, 0.3]) for (const d of [0, 0.045]) pen.curve(rock.dark, 0.014, [[x + d, -0.36 + Math.abs(x) * 0.05], [x + d + 0.03, -0.29], [x + d + 0.02, -0.22]]);
  pen.form(rock.light, (c) => {
    c.moveTo(0.54, -0.28);
    c.quadraticCurveTo(0.76, -0.32, 0.84, -0.17);
    c.quadraticCurveTo(0.76, -0.12, 0.58, -0.17);
    c.quadraticCurveTo(0.52, -0.22, 0.54, -0.28);
  }, pen.rim, rock.line);
  broken(pen, rock, [[-0.62, -0.35], [-0.72, -0.34], [-0.78, -0.24], [-0.74, -0.15], [-0.8, -0.06], [-0.7, 0.02], [-0.6, 0.02], [-0.56, -0.08], [-0.6, -0.18], [-0.55, -0.27]]);
  crack(pen, rock, [0.08, -0.38], [0.04, -0.28], [0.1, -0.22], [0.06, -0.12]);
}

// ── Things for a good afternoon ─────────

const RUG_TILT = 0.36;
function drawRug(pen: Pen, x: number, y: number, w: number, color: string, second: string, plaid: boolean) {
  const h = w * RUG_TILT;
  const at = (u: number, v: number): Dot => [x + (u - 0.5) * w + (0.5 - v) * w * 0.18, y + (v - 0.5) * h];
  pen.poly(color, [at(0, 0), at(1, 0), at(1, 1), at(0, 1)]);
  if (plaid) for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) if ((i + j) % 2) pen.facet(second, at(i / 4, j / 3), at((i + 1) / 4, j / 3), at((i + 1) / 4, (j + 1) / 3), at(i / 4, (j + 1) / 3));
  if (!plaid) for (const u of [0.08, 0.2, 0.8, 0.92]) pen.line(second, w * 0.035, at(u, 0.02), at(u, 0.98));
}

function drawParasol(pen: Pen, x: number, y: number, size: number, color: string, second: string, pole: string, tilt = 0.12) {
  pen.at(x, y, size, (p) => {
    p.line(pole, 0.035, [0, 0], [0, -1.02]);
    const top = (c: Ctx) => {
      c.moveTo(-0.5, -0.72);
      c.quadraticCurveTo(-0.34, -1.1, 0, -1.1);
      c.quadraticCurveTo(0.34, -1.1, 0.5, -0.72);
      for (let i = 0; i < 5; i++) c.quadraticCurveTo(0.4 - i * 0.2, -0.64, 0.3 - i * 0.2, -0.72);
      c.closePath();
    };
    p.form(color, top);
    p.clip(top, () => {
      for (const [a, b] of [[-0.3, -0.1], [0.1, 0.3]]) p.facet(second, [0, -1.12], [b, -0.6], [a, -0.6]);
    });
    p.ball(second, 0, -1.11, 0.035);
  }, tilt, false, 0.04);
}

function drawLadder(pen: Pen, wood: string, foot: Dot, top: Dot, width = 0.085) {
  for (const s of [-1, 1]) pen.line(deep(pen.look, wood, 0.6), 0.03, [foot[0] + s * width * 0.5, foot[1]], [top[0] + s * width * 0.42, top[1]]);
  const steps = Math.max(3, Math.round(Math.hypot(top[0] - foot[0], top[1] - foot[1]) / 0.085));
  for (let i = 1; i < steps; i++) {
    const [x, y] = between(foot, top, i / steps);
    pen.line(wood, 0.018, [x - width * 0.46, y], [x + width * 0.46, y]);
  }
  for (const s of [-1, 1]) pen.line(wood, 0.018, [foot[0] + s * width * 0.5, foot[1]], [top[0] + s * width * 0.42, top[1]]);
}

function drawLunch({ pen, look, gold, straw, colors }: Spot, x: number, y: number, kind: number) {
  if (kind % 3 === 0) {
    // A basket with a long loaf
    pen.limb(gold, [[x + 0.02, y - 0.06], [x + 0.08, y - 0.15]], [0.016, 0.014]);
    pen.box(straw, x - 0.055, y - 0.075, 0.12, 0.08, 0.016);
    pen.arc(deep(look, straw, 0.4), 0.012, x + 0.005, y - 0.07, 0.05, Math.PI, TAU);
    pen.line(deep(look, straw, 0.3), 0.01, [x - 0.05, y - 0.036], [x + 0.06, y - 0.036]);
  } else if (kind % 3 === 1) {
    // A melon and two glasses
    pen.form(near(look, 130, 0.5), (c) => c.arc(x, y - 0.045, 0.055, 0, Math.PI));
    pen.disc(near(look, 5, 0.56), x, y - 0.045, 0.047, 0.012);
    for (const dx of [0.09, 0.13]) pen.box(look.pale, x + dx, y - 0.05, 0.026, 0.045, 0.006);
  } else {
    // A cake with a cherry
    pen.disc(look.pale, x, y, 0.075, 0.022);
    pen.box(lerpColor(look.pale, near(look, 340, 0.62), 0.4), x - 0.05, y - 0.06, 0.1, 0.06, 0.012);
    pen.box(look.pale, x - 0.05, y - 0.075, 0.1, 0.03, 0.014);
    pen.ball(colors[0], x, y - 0.088, 0.014);
  }
}

const CUP = (color: string) => (pen: Pen) => pen.box(color, -0.02, -0.09, 0.08, 0.1, 0.02);
const APPLE = (color: string) => (pen: Pen) => pen.ball(color, 0.02, -0.04, 0.05);
const LEAN = { hip: [0, -0.07], neck: [-0.16, -0.36], hands: [[-0.28, -0.02], [0.12, -0.34]], feet: [[0.4, 0], [0.46, -0.02]], arms: [1, -1], mood: 'smile' } as const satisfies Pose;

// ── What goes on at every stone ─────────

type Part = (spot: Spot, size: number) => void;

const footPlace: Part = (spot, size) => {
  const { pen, rock, green, wood, gold, look, tint, person } = spot;
  // A ladder at the back, and lunch on the broken ankle
  pen.at(0, 0, size, (s) => drawFoot(s, rock));
  const s = (x: number, y: number): Dot => [x * size, y * size];
  drawLadder(pen, wood, s(-0.86, 0.04), s(-0.56, -1.02));
  person(...s(-0.66, -0.66), 10, 'climb', { size: 0.9 });
  const [px, py] = s(-0.27, -1.05);
  drawParasol(pen, px - 0.02, py + 0.02, 0.4, tint(1), look.pale, wood, -0.08);
  person(px - 0.13, py + 0.0, 0, 'sit', { held: [null, CUP(look.pale)] });
  person(px + 0.13, py + 0.02, 1, 'sit', { mirror: true, held: [null, APPLE(tint(2))] });
  // Sliding down the instep
  person(...s(0.38, -0.5), 11, 'slide', { child: true, size: 0.95, pose: { neck: [-0.02, -0.42] } });
  // The big toe is measured with a tape
  const [tx, ty] = s(0.54, 0.06);
  pen.curve(gold, 0.022, [s(0.37, -0.14), s(0.5, -0.33), s(0.7, -0.22), [tx + 0.24, ty - 0.1]]);
  person(tx + 0.33, ty + 0.02, 2, 'kneel', { mirror: true, hat: 'straw' });
  person(tx + 0.56, ty + 0.05, 12, 'stand', { mirror: true, pose: { hands: [[0.12, -0.56], [0.2, -0.62]], arms: [-1, -1], face: 1, nod: 0.2 }, held: [null, (p) => {
    p.box(look.pale, -0.08, -0.12, 0.2, 0.24, 0.02);
    for (const y of [-0.06, 0, 0.06]) p.line(look.ink, 0.014, [-0.04, y], [0.08, y]);
  }] });
  person(tx - 0.42, ty + 0.03, 13, 'lie', { mirror: true, hat: 'straw' });
  tufts(pen, green, -0.7 * size, 0.9 * size, 0.09 * size);
  drawLunch(spot, tx - 0.76, ty + 0.05, 0);
};

const handPlace: Part = (spot, size) => {
  const { pen, rock, green, wood, look, tint, person } = spot;
  const s = (x: number, y: number): Dot => [x * size, y * size];
  // Dry washing between a finger and a post
  const [post, tip] = [s(-1.02, 0.02), s(-0.43, -1.16)];
  pen.line(deep(look, wood, 0.5), 0.034, post, [post[0], -0.98 * size]);
  pen.line(wood, 0.02, post, [post[0], -0.98 * size]);
  pen.at(0, 0, size, (p) => drawHand(p, rock));
  const line = (t: number): Dot => [mix(post[0], tip[0], t), mix(-0.96 * size, tip[1], t) + Math.sin(t * Math.PI) * 0.09];
  pen.curve(look.ink, 0.01, [line(0), line(0.25), line(0.5), line(0.75), line(1)]);
  const garments: readonly ((p: Pen, color: string) => void)[] = [
    (p, color) => p.poly(color, [[-0.09, 0], [0.09, 0], [0.15, 0.07], [0.1, 0.11], [0.08, 0.09], [0.08, 0.24], [-0.08, 0.24], [-0.08, 0.09], [-0.1, 0.11], [-0.15, 0.07]]),
    (p, color) => p.poly(color, [[-0.06, 0], [0.06, 0], [0.08, 0.28], [0.015, 0.28], [0, 0.1], [-0.015, 0.28], [-0.08, 0.28]]),
    (p, color) => {
      p.box(color, -0.1, 0, 0.2, 0.26, 0.006);
      for (const y of [0.07, 0.19]) p.line(look.pale, 0.02, [-0.09, y], [0.09, y]);
    },
    (p, color) => p.poly(color, [[-0.02, 0], [0.03, 0], [0.03, 0.12], [0.09, 0.15], [0.07, 0.19], [-0.02, 0.17]]),
  ];
  for (const [i, t] of [0.14, 0.36, 0.58, 0.8].entries()) pen.at(...line(t), 0.82, (p) => garments[i](p, tint(i + 2)), 0.05);
  person(post[0] + 0.23, 0.05, 0, 'reach', { hat: 'scarf' });
  pen.box(spot.straw, post[0] + 0.36, 0, 0.13, 0.07, 0.02);
  // Somebody sleeps in the hollow of the hand, somebody has climbed the thumb
  person(...s(0.02, -0.6), 1, 'lie', { mirror: true, hat: 'straw' });
  person(...s(0.58, -0.99), 10, 'sit', { child: true, pose: { feet: [[0.17, 0.26], [0.26, 0.24]] } });
  person(...s(0.1, -1.17), 11, 'perch', { mirror: true, held: [null, CUP(look.pale)] });
  drawLadder(pen, wood, s(0.86, 0.05), s(0.6, -0.72));
  person(...s(0.78, -0.18), 12, 'climb', { mirror: true, size: 0.92 });
  tufts(pen, green, -0.26 * size, 0.28 * size, 0.09);
  drawRug(pen, 0.04, 0.17, 0.62, tint(3), look.pale, true);
  person(-0.14, 0.18, 2, 'sit');
  person(0.24, 0.2, 13, 'sit', { mirror: true, held: [null, APPLE(tint(0))] });
  drawLunch(spot, 0.05, 0.2, 1);
};

const earPlace: Part = (spot, size) => {
  const { pen, rock, green, wood, look, tint, person, straw } = spot;
  const s = (x: number, y: number): Dot => [x * size, y * size];
  pen.at(0, 0, size, (p) => drawEar(p, rock));
  // The goat is at home
  pen.at(...s(-0.05, -0.42), 0.36, (hay) => {
    for (let i = 0; i < 8; i++) hay.line(straw, 0.05, [-0.3 + i * 0.08, 0.02], [-0.36 + i * 0.1, -0.12 + (i % 3) * 0.03]);
  });
  pen.at(...s(-0.06, -0.41), 0.37 * Math.min(1.1, size), (goat) => drawGoat(goat, lerpColor(wood, look.pale, 0.14), look.ink, look.pale), 0, false, 0.05);
  drawLadder(pen, wood, s(0.5, 0.06), s(0.24, -0.42));
  person(...s(0.44, -0.08), 0, 'climb', { mirror: true, child: true, pose: { hands: [[0.24, -0.92], [0.36, -1.0]] }, held: [null, (p) => {
    for (const [dx, dy] of [[-0.06, -0.12], [0, -0.16], [0.07, -0.11]]) p.ball(green, dx, dy, 0.045, 0.08, dx * 4);
  }] });
  person(...s(-0.34, -1.2), 10, 'sit', { mirror: true, pose: { hands: [[0.28, -0.42], [0.2, -0.46]] }, held: [(p) => p.box(look.pale, -0.12, -0.12, 0.2, 0.16, 0.02), null] });
  person(...s(0.18, -1.32), 11, 'wave', { child: true });
  // Someone tells the ear a secret
  person(...s(-0.72, 0.08), 1, 'reach', { pose: { hands: [[0.18, -0.82], [0.2, -0.88]], mood: 'open', nod: -0.06 } });
  tufts(pen, green, -0.6 * size, 0.58 * size, 0.08);
  drawRug(pen, 0.02, 0.17, 0.6, tint(2), look.pale, false);
  person(-0.2, 0.17, 2, 'sit', { held: [null, CUP(tint(4))] });
  person(0.2, 0.2, 12, 'lie', { mirror: true, pose: { mood: 'smile' } });
  drawLunch(spot, 0.0, 0.17, 2);
  person(...s(0.86, 0.1), 13, 'wonder', { mirror: true });
};

const nosePlace: Part = (spot, size) => {
  const { pen, rock, green, wood, look, tint, person, straw } = spot;
  const s = (x: number, y: number): Dot => [x * size, y * size];
  drawLadder(pen, wood, s(-0.98, 0.04), s(-0.62, -1.28));
  pen.at(0, 0, size, (p) => drawNose(p, rock));
  person(...s(-0.8, -0.62), 10, 'climb', { child: true });
  person(...s(-0.42, -1.4), 0, 'wave', { child: true });
  // The slide
  for (const [k, t, pose] of [[1, 0.26, 'slide'], [11, 0.74, 'slide']] as const) {
    const [x, y] = between(s(-0.24, -1.26), s(0.42, -0.6), t);
    person(x, y, k, pose, { child: true, pose: { hip: [-0.1, -0.12], neck: [-0.02, -0.46], hands: [[-0.2, -0.78], [0.2, -0.82]], feet: [[0.2, 0.18], [0.24, 0.22]] } });
  }
  // A heap of hay to land in
  const [hx, hy] = s(0.72, 0.1);
  pen.blob(straw, [[hx - 0.3, hy], [hx - 0.24, hy - 0.12], [hx, hy - 0.18], [hx + 0.24, hy - 0.1], [hx + 0.3, hy], [hx, hy + 0.03]]);
  for (let i = 0; i < 9; i++) pen.line(deep(look, straw, 0.24), 0.012, [hx - 0.22 + i * 0.055, hy - 0.02 - (i % 3) * 0.02], [hx - 0.18 + i * 0.05, hy - 0.09 - (i % 2) * 0.03]);
  person(hx + 0.02, hy - 0.1, 2, 'sit', { child: true, pose: { hands: [[-0.2, -0.62], [0.2, -0.66]], arms: [1, -1], mood: 'laugh' } });
  person(hx + 0.42, hy + 0.03, 12, 'wave', { mirror: true });
  tufts(pen, green, -0.76 * size, 0.36 * size, 0.09);
  drawRug(pen, -0.36 * size, 0.19, 0.56, tint(1), look.pale, true);
  person(-0.36 * size - 0.16, 0.19, 3, 'sit', { mirror: false, held: [null, CUP(look.pale)] });
  person(-0.36 * size + 0.2, 0.21, 13, 'sit', { mirror: true });
  drawLunch(spot, -0.36 * size, 0.19, 0);
};

const headPlace: Part = (spot, size) => {
  const { pen, rock, green, wood, look, tint, person } = spot;
  const s = (x: number, y: number): Dot => [x * size, y * size];
  drawParasol(pen, ...s(0.16, -0.98), 0.44, tint(0), look.pale, wood, 0.1);
  pen.at(0, 0, size, (p) => carveHead(p, rock, green));
  person(...s(-0.02, -1.0), 0, 'sit', { mirror: true, held: [null, CUP(tint(3))] });
  person(...s(0.24, -0.95), 1, 'sit');
  // One brushes the brow, one asks the way
  drawLadder(pen, wood, s(-0.52, 0.12), s(-0.36, -0.46));
  person(...s(-0.48, -0.14), 2, 'climb', { hat: 'straw', pose: { hands: [[0.24, -0.72], [0.42, -0.98]] }, held: [null, (p) => {
    p.line(wood, 0.04, [0, 0.06], [0.05, -0.1]);
    p.box(look.pale, 0, -0.2, 0.12, 0.1, 0.02);
  }] });
  tufts(pen, green, -0.56 * size, 0.56 * size, 0.09);
  person(...s(0.32, 0.16), 10, 'point', { mirror: true, held: [(p) => p.box(look.pale, -0.12, -0.08, 0.22, 0.16, 0.01), null] });
  person(...s(0.7, 0.12), 11, 'walk', { mirror: true, child: true, hat: 'cap' });
  drawRug(pen, -0.12 * size, 0.21, 0.5, tint(2), look.pale, false);
  person(-0.12 * size, 0.22, 12, 'lie', { mirror: true });
};

const fingerPlace: Part = (spot, size) => {
  const { pen, rock, green, wood, look, tint, person, gold } = spot;
  const s = (x: number, y: number): Dot => [x * size, y * size];
  drawParasol(pen, ...s(-0.36, -0.3), 0.5, tint(4), look.pale, wood, -0.06);
  pen.at(0, 0, size, (p) => drawFinger(p, rock));
  person(...s(-0.42, -0.36), 0, 'perch', { held: [null, CUP(look.pale)] });
  person(...s(-0.12, -0.38), 1, 'perch', { mirror: true, held: [null, APPLE(tint(0))] });
  person(...s(0.2, -0.35), 10, 'perch', { child: true, pose: { mood: 'laugh' } });
  // A painter, with a very serious sitter
  person(...s(0.6, -0.28), 2, 'stand', { mirror: true, pose: { hands: [[-0.1, -0.5], [0.12, -0.9]], arms: [1, -1], mood: 'shut' } });
  tufts(pen, green, -0.7 * size, 0.7 * size, 0.06);
  const [ex, ey] = s(1.0, 0.1);
  for (const dx of [-0.07, 0.08]) pen.line(wood, 0.018, [ex, ey - 0.32], [ex + dx, ey]);
  pen.poly(look.pale, [[ex - 0.1, ey - 0.3], [ex + 0.08, ey - 0.31], [ex + 0.08, ey - 0.12], [ex - 0.1, ey - 0.11]]);
  pen.disc(gold, ex - 0.02, ey - 0.21, 0.03);
  person(ex + 0.22, ey + 0.02, 11, 'reach', { mirror: true, hat: 'cap', pose: { hands: [[0.16, -0.56], [0.36, -0.72]] }, held: [(p) => p.ball(wood, 0, 0, 0.1, 0.06), (p) => p.line(wood, 0.03, [0, 0], [0.12, -0.05])] });
};

const PARTS: readonly { place: Part; wide: number }[] = [
  { place: footPlace, wide: 0.92 },
  { place: earPlace, wide: 1 },
  { place: handPlace, wide: 0.94 },
  { place: nosePlace, wide: 0.9 },
  { place: fingerPlace, wide: 1.05 },
  { place: headPlace, wide: 1.05 },
];

/** Small groups between the stones */
const GROUPS: readonly ((spot: Spot) => void)[] = [
  (spot) => {
    const { pen, look, wood, tint, person } = spot;
    drawRug(pen, 0, 0, 0.64, tint(0), look.pale, true);
    drawParasol(pen, 0.06, -0.06, 0.52, tint(3), look.pale, wood, 0.14);
    person(-0.18, 0, 10, 'sit', { held: [null, APPLE(tint(1))] });
    person(0.2, 0.01, 11, 'sit', { mirror: true });
    drawLunch(spot, 0, 0.03, 0);
  },
  ({ pen, look, person, tint, straw }) => {
    // The photographer waits for a smile
    person(-0.12, 0, 10, 'carry', { hat: 'straw', pose: { hands: [[0.16, -0.78], [0.18, -0.8]] }, held: [null, (p) => {
      p.box(look.ink, -0.06, -0.1, 0.18, 0.13, 0.02);
      p.ball(look.pale, 0.12, -0.035, 0.04);
    }] });
    pen.at(0.26, 0.02, 0.24, (dog) => drawDog(dog, straw, look.ink, tint(1), true), 0, true, 0.05);
  },
  ({ pen, look, person, tint }) => {
    // Kite
    const top: Dot = [0.42, -0.62];
    pen.curve(look.ink, 0.009, [[0.06, -0.22], [0.26, -0.34], top]);
    pen.poly(tint(2), [[top[0], top[1] - 0.15], [top[0] + 0.1, top[1] - 0.02], [top[0], top[1] + 0.13], [top[0] - 0.1, top[1] - 0.02]]);
    pen.facet(look.pale, [top[0], top[1] - 0.15], [top[0] + 0.1, top[1] - 0.02], [top[0], top[1] - 0.02]);
    pen.facet(look.pale, [top[0], top[1] + 0.13], [top[0] - 0.1, top[1] - 0.02], [top[0], top[1] - 0.02]);
    pen.curve(tint(0), 0.018, [[top[0], top[1] + 0.13], [top[0] + 0.05, top[1] + 0.2], [top[0], top[1] + 0.26], [top[0] + 0.04, top[1] + 0.33]]);
    person(-0.04, 0, 10, 'run', { child: true, pose: { hands: [[-0.18, -0.6], [0.34, -0.94]] } });
  },
  (spot) => {
    const { pen, look, tint, person } = spot;
    drawRug(pen, 0, 0, 0.6, tint(1), look.pale, false);
    person(0.04, 0.02, 10, 'lie', { mirror: true, pose: LEAN, held: [null, CUP(look.pale)] });
    drawLunch(spot, -0.18, 0.02, 1);
    person(0.42, 0.02, 11, 'walk', { mirror: true, held: [null, (p) => p.box(spot.straw, -0.12, 0.02, 0.24, 0.16, 0.03)] });
  },
  ({ pen, rock, person }) => {
    // Two carry a small piece home and are asked about it
    pen.blob(rock.main, [[-0.12, -0.18], [-0.1, -0.3], [0.04, -0.34], [0.16, -0.27], [0.14, -0.17], [0, -0.14]]);
    pen.curve(rock.dark, 0.014, [[-0.02, -0.29], [0.05, -0.24], [0.1, -0.26]]);
    person(-0.24, 0, 10, 'carry', {});
    person(0.26, 0, 11, 'carry', { mirror: true });
    person(0.5, 0.03, 12, 'point', { mirror: true, hat: 'cap', pose: { mood: 'shut' } });
  },
];

// scheme-mode: semantic — bg for the hills, foregrounds for stone, trees, rugs and clothes
export const colossusFootPicnics: PatternGenerator = {
  name: 'colossus-foot-picnics',
  displayName: 'Picnics at the Colossus',
  description:
    'Only parts are left of the giant statue: a foot, an ear, a hand, a nose and half a head stand in the hills. People have lunch on them, a goat lives in the ear, children slide down the nose, washing dries on a finger and a toe is measured.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stoneSize = getParam(options, paramDefs, 'stoneSize');
    const visitors = getParam(options, paramDefs, 'visitors');
    const landscape = getParam(options, paramDefs, 'landscape');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36, 84);
    const [slideX, slideY, firstPart, firstGroup, firstHue, hillRoll] = rolls(forkRand(rand), 6);
    const stoneAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);
    const treeAt = forkPlaces(rand);
    const flowerAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // Colours
    const flat = (onLight: number, onDark: number) => toned(look, look.brights[0], night ? onDark : onLight);
    const leaf = single ? flat(0.42, 0.4) : near(look, 110, night ? 0.4 : 0.46);
    const fields = [
      night ? toned(look, lerpColor(bg, leaf, 0.7), 0.22) : lerpColor(bg, leaf, single ? 0.22 : 0.48),
      night ? toned(look, lerpColor(bg, near(look, 60, 0.5), 0.6), 0.27) : lerpColor(bg, single ? leaf : near(look, 62, 0.62), single ? 0.12 : 0.5),
      night ? toned(look, lerpColor(bg, leaf, 0.8), 0.17) : lerpColor(bg, single ? leaf : near(look, 140, 0.46), single ? 0.32 : 0.42),
    ];
    const far = single ? flat(0.7, 0.3) : near(look, 215, night ? 0.36 : 0.62);
    const haze = [lerpColor(bg, far, night ? 0.5 : 0.62), lerpColor(bg, far, night ? 0.32 : 0.36)];
    const stoneHue = single ? look.brights[0] : near(look, 30, 0.6);
    const rock: Rock = night
      ? { main: toned(look, lerpColor(pale, stoneHue, 0.22), 0.74), shade: toned(look, lerpColor(pale, stoneHue, 0.3), 0.58), dark: toned(look, lerpColor(pale, stoneHue, 0.3), 0.36), light: toned(look, pale, 0.86), line: toned(look, lerpColor(ink, stoneHue, 0.2), 0.12) }
      : { main: lerpColor(pale, lerpColor(stoneHue, ink, 0.2), 0.12), shade: lerpColor(pale, lerpColor(stoneHue, ink, 0.3), 0.32), dark: lerpColor(pale, lerpColor(stoneHue, ink, 0.4), 0.62), light: lerpColor(pale, stoneHue, 0.03), line: lerpColor(ink, stoneHue, 0.34) };
    const colors = (single ? [flat(0.24, 0.8), flat(0.6, 0.5), flat(0.4, 0.66)] : look.brights).map((color) => toned(look, color, night ? 0.56 : single ? 0.36 : 0.47));
    const poppy = single ? flat(0.2, 0.7) : near(look, 5, night ? 0.56 : 0.5);
    const olive = single ? flat(0.5, 0.48) : lerpColor(near(look, 110, 0.56), lerpColor(ink, pale, 0.6), 0.4);
    const wood = lerpColor(single ? flat(0.4, 0.56) : near(look, 28, 0.46), ink, 0.08);
    const gold = single ? pale : near(look, 46, 0.74);
    const straw = lerpColor(single ? flat(0.7, 0.7) : near(look, 42, 0.7), pale, 0.16);
    const shade = withAlpha(ink, night ? 0.42 : 0.16);

    const [rowStep, colStep] = [1.2, 1.98];
    const [offX, offY] = [(slideX - 0.5) * colStep, (slideY - 0.5) * 0.4 - 0.56 - rowStep];
    const reach = halfX + 0.1;
    const crest = (x: number, row: number) => offY + row * rowStep + Math.sin(x * 0.8 + row * 2.3 + hillRoll * 6) * 0.09 + Math.sin(x * 1.9 + row * 1.1) * 0.03;
    const spotAt = (row: number, col: number, spot: Pen, field: string, hue: number): Spot => ({
      pen: spot,
      look,
      rock,
      colors,
      green: lerpColor(field, leaf, 0.6),
      wood,
      gold,
      straw,
      tint: (k) => colors[wrap(k + hue, colors.length)],
      person: (x, y, k, stance, { mirror = false, size = 1, child = false, hat, pose, held, back } = {}) => {
        const own = guestAt(row, col, k);
        const [there, hatRoll] = rolls(own, 2);
        const wear = wearOf(look, own, y < -0.1 ? rock.main : field, colors);
        if (k >= 10 && there > visitors) return;
        wear.child = child;
        wear.hat = hat ?? (hatRoll < 0.16 ? 'straw' : hatRoll < 0.24 ? 'cap' : 'none');
        if (wear.hat === 'straw') wear.hatColor = straw;
        if (y > -0.05) spot.disc(shade, x, y + 0.004, 0.08 * size, 0.014);
        spot.at(x, y, TALL * size * (child ? 0.76 : 1), (p) => drawPerson(p, wear, { ...STANCES[stance], ...pose }, { held, back }), 0, mirror, 0.045);
      },
    });

    const drawOlive = (x: number, y: number, size: number, roll: number) => pen.at(x, y, size, (tree) => {
      tree.disc(shade, 0.04, 0.01, 0.2, 0.03);
      tree.limb(wood, [[-0.02, 0.01], [0.03, -0.14], [-0.03, -0.26], [0.02, -0.4]], [0.06, 0.04, 0.038, 0.02]);
      tree.limb(wood, [[0, -0.2], [0.12, -0.36]], [0.024, 0.014]);
      const puffs: readonly [number, number, number][] = [[-0.17, -0.42, 0.13], [0.16, -0.44, 0.13], [0, -0.56, 0.16]];
      for (const [px, py, r] of puffs) tree.ball(lerpColor(olive, ink, 0.06 + roll * 0.12), px, py, r, r * 0.82);
      for (const [px, py, r] of puffs) tree.disc(lerpColor(olive, ink, 0.06 + roll * 0.12), px, py, r * 0.98, r * 0.8);
      if (tree.pixel > 40) for (let i = 0; i < 13; i++) {
        const [px, py] = polar(0.05 + (i % 4) * 0.055, i * 2.4, 0, -0.5);
        tree.ball(lerpColor(olive, pale, 0.42), px * 1.3, py, 0.032, 0.013, i * 1.9, 0);
      }
    });
    const drawCypress = (x: number, y: number, size: number, color: string) => pen.blob(color, [[x, y - size], [x + size * 0.13, y - size * 0.5], [x + size * 0.1, y - size * 0.06], [x, y], [x - size * 0.1, y - size * 0.06], [x - size * 0.13, y - size * 0.5]], 0);

    const [firstRow, lastRow] = [Math.floor((-halfY - offY) / rowStep) - 1, Math.ceil((halfY - offY) / rowStep) + 1];
    pen.flat(fields[1], -reach, -halfY - 0.1, reach * 2, halfY * 2 + 0.2);
    for (let row = firstRow; row <= lastRow; row++) {
      // Far hills behind every ridge
      for (const [k, tone] of [1, 0].entries()) {
        pen.form(haze[tone], (c) => {
          c.moveTo(-reach, halfY + 1);
          for (let x = -reach; x <= reach + 0.1; x += 0.08) c.lineTo(x, crest(x, row) + 0.04 - (k ? 0.05 : 0.11) - Math.max(0, Math.sin(x * (1.7 + k * 0.6) + row * 1.7 + k * 2 + firstHue * 6)) * 0.12);
          c.lineTo(reach + 0.1, halfY + 1);
          c.closePath();
        }, 0);
      }
      const field = fields[wrap(row, 3)];
      for (let i = Math.floor(-reach / 0.3) - 1; i * 0.3 < reach; i++) {
        const [there, dx, size] = rolls(treeAt(row, i, 1), 3);
        const x = (i + dx) * 0.3;
        if (there < 0.12 + landscape * 0.5) drawCypress(x, crest(x, row) + 0.02, 0.13 + size * 0.12, lerpColor(leaf, haze[0], 0.35));
      }
      pen.form(field, (c) => {
        c.moveTo(-reach, halfY + 1);
        for (let x = -reach; x <= reach + 0.1; x += 0.08) c.lineTo(x, crest(x, row));
        c.lineTo(reach + 0.1, halfY + 1);
        c.closePath();
      }, 0.012);
      // Soft folds in the meadow
      for (const [dy, k] of [[0.3, 1], [0.66, 2], [0.98, 3]]) pen.stroke(lerpColor(field, k % 2 ? pale : ink, 0.1), 0.02, (c) => {
        for (let x = -reach; x <= reach + 0.1; x += 0.1) c.lineTo(x, crest(x * 0.8 + k * 3, row) + dy + Math.sin(x * 1.3 + k) * 0.03);
      });

      const things: { y: number; draw: () => void }[] = [];
      // Poppies stand in patches, olive trees wherever there is room
      for (let i = Math.floor(-reach / 0.14) - 1; i * 0.14 < reach + 0.1; i++) for (let j = 0; j < 6; j++) {
        const [there, dx, dy, kind] = rolls(flowerAt(row, i, j), 4);
        const x = (i + dx) * 0.14;
        const y = crest(x, row) + 0.1 + ((j + dy) / 6) * 1.02;
        const patch = Math.sin(x * 2.1 + row * 2 + j * 0.35 + firstHue * 9) * 0.5 + 0.5;
        if (there > landscape * (0.1 + patch * 0.8)) continue;
        things.push({ y: y - 0.34, draw: () => {
          const stem = lerpColor(field, leaf, 0.8);
          pen.line(stem, 0.01, [x, y], [x + 0.008, y - 0.05]);
          if (kind < 0.72) {
            pen.disc(poppy, x + 0.008, y - 0.055, 0.025, 0.02);
            pen.disc(ink, x + 0.008, y - 0.053, 0.007);
          } else pen.disc(kind < 0.86 ? pale : gold, x + 0.008, y - 0.05, 0.014);
        } });
      }
      const shift = offX + wrap(row, 2) * colStep * 0.5;
      for (let col = Math.floor((-reach - shift) / colStep) - 1; col * colStep + shift < reach + 1.4; col++) {
        const [dx, dy, dx2, dy2, treeRoll, treeRoll2, treeSize] = rolls(stoneAt(row, col, 0), 7);
        const serial = col * 2 + row * 3;
        const x = shift + col * colStep + (dx - 0.5) * 0.14;
        const y = crest(x, row) + 0.62 + (dy - 0.5) * 0.1;
        const { place, wide } = PARTS[wrap(serial + Math.floor(firstPart * PARTS.length), PARTS.length)];
        const mirror = wrap(col + row, 2) === 1;
        const size = 0.98 * wide * stoneSize;
        const hue = Math.floor(treeRoll * colors.length);
        things.push({ y, draw: () => pen.at(x, y, 1, (spot) => {
          spot.disc(shade, 0.06, 0.05, 0.8 * size, 0.1);
          place(spotAt(row, col, spot, field, hue), size);
        }, 0, mirror) });
        // Between the stones: a tree at the back, a group in front
        const mid = x + colStep * 0.5;
        const treeX = mid + (dx2 - 0.5) * 0.2;
        if (treeRoll2 < 0.25 + landscape * 0.75) {
          const treeY = crest(treeX, row) + 0.16;
          things.push({ y: treeY, draw: () => drawOlive(treeX, treeY, 0.8 + treeSize * 0.3, dy2) });
        }
        const groupY = crest(mid, row) + 0.7 + (dy2 - 0.5) * 0.12;
        const group = GROUPS[wrap(serial + row + Math.floor(firstGroup * GROUPS.length), GROUPS.length)];
        things.push({ y: groupY, draw: () => pen.at(mid + (dx2 - 0.5) * 0.12, groupY, 1, (spot) => group(spotAt(row, col + 500, spot, field, hue + 1)), 0, dx2 < 0.5) });
      }
      things.sort((a, b) => a.y - b.y);
      for (const { draw } of things) draw();
    }
    ctx.restore();
  },
};
