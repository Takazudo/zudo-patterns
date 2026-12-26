import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stallSize', label: 'Stall Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'goods', label: 'Goods', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'bustle', label: 'Bustle', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

/** Poses of a person who is one unit tall. The far hand and foot come first; y = 0 is the ground or the seat. */
const STANCES = {
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.46], [0.24, -1.02]], feet: [[-0.08, 0], [0.08, 0]], face: 0, mood: 'laugh' },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.22, -1.0], [0.22, -1.02]], feet: [[-0.1, 0], [0.1, 0]], face: 0, mood: 'laugh' },
  hips: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.09, -0.5], [0.09, -0.5]], feet: [[-0.09, 0], [0.09, 0]], face: 0 },
  look: { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.12, -0.46], [-0.09, -0.46]], feet: [[-0.07, 0], [0.07, 0]] },
  walk: { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[-0.14, -0.5], [0.2, -0.53]], feet: [[-0.17, -0.03], [0.15, 0]] },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.48], [0.3, -0.9]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  offer: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.27, -0.6], [0.29, -0.62]], feet: [[-0.09, 0], [0.09, 0]] },
  lift: { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.17, -1.03], [0.2, -1.0]], feet: [[-0.09, 0], [0.09, 0]], arms: [-1, -1], nod: -0.15 },
  push: { hip: [-0.12, -0.42], neck: [0.09, -0.69], hands: [[0.33, -0.56], [0.34, -0.52]], feet: [[-0.42, 0], [-0.04, 0]] },
  /** On a seat or an edge, the legs hang down */
  sit: { hip: [0, -0.06], neck: [-0.01, -0.4], hands: [[0.2, -0.22], [0.2, -0.26]], feet: [[0.26, 0.2], [0.2, 0.22]] },
  /** On the ground with the knees up */
  floor: { hip: [0, -0.06], neck: [-0.04, -0.4], hands: [[0.2, -0.24], [0.22, -0.26]], feet: [[0.36, 0], [0.28, 0.01]] },
  /** On the ground with the legs stretched out, leaning back on one hand */
  lounge: { hip: [0, -0.06], neck: [-0.16, -0.37], hands: [[-0.28, -0.03], [0.14, -0.3]], feet: [[0.44, -0.03], [0.41, 0]], arms: [-1, 1] },
} as const satisfies Record<string, Pose>;

// ── Seen from a slant: u runs to the upper right, v to the lower right, z is up ─────────

const ACROSS = 0.86;
const DOWN = 0.5;
const slant = (u: number, v: number, z = 0): Dot => [(u + v) * ACROSS, (v - u) * DOWN - z];

class Site {
  constructor(readonly pen: Pen) {}
  /** A block over a convex outline. Only the sides that can be seen are drawn. */
  block(foot: readonly Dot[], z0: number, z1: number, color: string, top = light(this.pen.look, color, 0.24), rim?: number) {
    const { pen } = this;
    const { look } = pen;
    const area = foot.reduce((sum, [u, v], i) => {
      const [u2, v2] = foot[(i + 1) % foot.length];
      return sum + u * v2 - u2 * v;
    }, 0);
    foot.forEach(([u, v], i) => {
      const [u2, v2] = foot[(i + 1) % foot.length];
      const [nu, nv] = [(v2 - v) * Math.sign(area), (u - u2) * Math.sign(area)];
      if (nv - nu <= 0.0001) return;
      const shade = (nv / Math.hypot(nu, nv) + 1) / 2;
      pen.poly(shade > 0.6 ? deep(look, color, (shade - 0.5) * 0.6) : color, [slant(u, v, z1), slant(u2, v2, z1), slant(u2, v2, z0), slant(u, v, z0)], rim);
    });
    pen.poly(top, foot.map(([u, v]) => slant(u, v, z1)), rim);
  }
  box(u0: number, v0: number, u1: number, v1: number, z0: number, z1: number, color: string, top?: string, rim?: number) {
    this.block([[u0, v0], [u1, v0], [u1, v1], [u0, v1]], z0, z1, color, top, rim);
  }
  mat(color: string, u0: number, v0: number, u1: number, v1: number, z = 0, rim = 0) {
    this.pen.poly(color, [slant(u0, v0, z), slant(u1, v0, z), slant(u1, v1, z), slant(u0, v1, z)], rim);
  }
  bar(color: string, width: number, ...points: (readonly [number, number, number])[]) {
    this.pen.line(color, width, ...points.map(([u, v, z]) => slant(u, v, z)));
  }
  stand(u: number, v: number, z: number, size: number, draw: (pen: Pen) => void, mirror = false) {
    this.pen.at(...slant(u, v, z), size, draw, 0, mirror);
  }
}

// ── Animals, about one unit long, feet at y = 0, turned to the right ─────────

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

interface Things {
  white: string;
  red: string;
  blue: string;
  gold: string;
  green: string;
  plum: string;
  coral: string;
  coal: string;
  wood: string;
  stone: string;
  lane: string;
  shade: string;
  sky: string;
}

// ── Goods, standing on y = 0 ─────────

type Item = (pen: Pen, things: Things, no: number) => void;

const fish: Item = (pen, things, no) => {
  const color = [things.blue, things.coral, things.white][no % 3];
  pen.form(color, (c) => {
    c.moveTo(0.2, -0.07);
    c.bezierCurveTo(0.1, -0.2, -0.1, -0.18, -0.16, -0.08);
    c.lineTo(-0.28, -0.17);
    c.lineTo(-0.28, 0.02);
    c.lineTo(-0.16, -0.06);
    c.bezierCurveTo(-0.1, 0.04, 0.1, 0.05, 0.2, -0.07);
  });
  pen.disc(pen.look.ink, 0.12, -0.09, 0.018);
};
const cloth: Item = (pen, things, no) => {
  const color = [things.red, things.gold, things.blue, things.plum, things.green][no % 5];
  pen.box(color, -0.17, -0.42, 0.34, 0.42, 0.08);
  pen.ball(light(pen.look, color, 0.4), 0, -0.42, 0.17, 0.075);
  pen.arc(color, 0.03, 0, -0.42, 0.07, 0, TAU);
  pen.line(light(pen.look, color, 0.5), 0.035, [-0.1, -0.3], [-0.1, -0.04]);
};
const cloud = (pen: Pen, color: string) => {
  pen.form(color, (c) => {
    c.moveTo(-0.3, 0);
    c.arc(-0.24, -0.12, 0.13, Math.PI * 0.5, Math.PI * 1.5);
    c.arc(-0.06, -0.24, 0.19, Math.PI * 1.05, Math.PI * 1.85);
    c.arc(0.19, -0.15, 0.15, Math.PI * 1.4, Math.PI * 0.5);
    c.closePath();
  });
};
const cloudItem: Item = (pen, things, no) => cloud(pen, no % 3 === 1 ? things.sky : things.white);
const bottle: Item = (pen, things) => {
  pen.box(things.white, -0.09, -0.3, 0.18, 0.3, 0.05);
  pen.box(things.white, -0.05, -0.42, 0.1, 0.14, 0.02);
  pen.box(things.blue, -0.06, -0.46, 0.12, 0.06, 0.02);
};
const carrot: Item = (pen, things, no) => {
  pen.at(0, -0.08, 1, (p) => {
    for (const k of [-0.05, 0, 0.05]) p.line(things.green, 0.045, [-0.12, 0], [-0.26, k * 1.6 - 0.02]);
    p.limb(things.coral, [[-0.12, 0], [0.24, 0.02]], [0.085, 0.014]);
  }, (no % 3) * 0.3 - 0.2);
};
const loaf: Item = (pen, things, no) => {
  const crust = lerpColor(things.wood, things.gold, 0.5);
  if (no % 2) pen.ball(crust, 0, -0.12, 0.19, 0.13);
  else pen.limb(crust, [[-0.2, -0.08], [0.2, -0.1]], [0.08, 0.08]);
  for (const x of [-0.08, 0.03]) pen.line(light(pen.look, crust, 0.5), 0.028, [x, -0.16], [x + 0.06, -0.08]);
};
const flower: Item = (pen, things, no) => {
  const color = [things.red, things.gold, things.plum, things.white][no % 4];
  for (const [x, y] of [[-0.11, -0.42], [0.02, -0.52], [0.13, -0.4]]) {
    pen.line(things.green, 0.035, [0, -0.2], [x, y]);
    for (let i = 0; i < 5; i++) pen.disc(color, ...polar(0.055, i * (TAU / 5), x, y), 0.05);
    pen.disc(things.coal, x, y, 0.024);
  }
  pen.poly(things.blue, [[-0.12, -0.24], [0.12, -0.24], [0.09, 0], [-0.09, 0]]);
};
const pot: Item = (pen, things, no) => {
  const color = [things.coral, things.blue, things.gold][no % 3];
  pen.blob(color, [[-0.08, -0.36], [0.08, -0.36], [0.17, -0.18], [0.1, 0], [-0.1, 0], [-0.17, -0.18]]);
  pen.ball(deep(pen.look, color, 0.4), 0, -0.36, 0.1, 0.035);
  pen.line(things.white, 0.035, [-0.14, -0.2], [-0.05, -0.15], [0.05, -0.2], [0.14, -0.15]);
};
const lantern: Item = (pen, things, no) => {
  const color = [things.gold, things.red, things.green][no % 3];
  pen.ball(color, 0, -0.2, 0.15, 0.17);
  pen.box(things.coal, -0.07, -0.4, 0.14, 0.05, 0.01);
  pen.box(things.coal, -0.07, -0.05, 0.14, 0.05, 0.01);
  pen.disc(things.white, 0, -0.2, 0.06, 0.08);
};
const cheese: Item = (pen, things, no) => {
  pen.box(things.gold, -0.18, -0.17, 0.36, 0.17, 0.02);
  pen.ball(light(pen.look, things.gold, 0.36), 0, -0.17, 0.18, 0.075);
  if (no % 2) pen.facet(things.coal, [0, -0.17], [0.16, -0.14], [0.08, -0.1]);
  pen.disc(deep(pen.look, things.gold, 0.3), -0.07, -0.07, 0.03);
};
const hat: Item = (pen, things, no) => {
  const color = [things.plum, things.red, things.green, things.gold][no % 4];
  pen.ball(color, 0, -0.04, 0.24, 0.075);
  pen.box(color, -0.12, -0.27, 0.24, 0.23, [0.08, 0.08, 0, 0]);
  pen.line(things.white, 0.04, [-0.11, -0.09], [0.11, -0.09]);
};

// ── Stalls ─────────

/** Side of a plot, and the stall on it. Every second plot is an open square, so that no roof hides the lanes. */
const PLOT = 3.85;
const [U0, U1, V0, V1] = [0.35, 3.5, 0.2, 3.35];
/** Edge of the roof. The counters stand in front of it. */
const EAVE = V1 - 0.95;

interface Crowd {
  wears: readonly Wear[];
  roll: readonly number[];
  bustle: number;
}

interface Stall {
  item: Item;
  roof: 'awning' | 'flat' | 'gable' | 'pit';
  stripe: keyof Things;
  /** Colour of the walls */
  wall: keyof Things;
  seller?: 'sleeps';
  /** The square is full already */
  full?: boolean;
  lane: (site: Site, things: Things, crowd: Crowd) => void;
}

const HUMAN = 1.42;
/** Somebody on the ground. Looks to the lower right unless mirrored. */
const somebody = (site: Site, wear: Wear, u: number, v: number, z: number, pose: Pose, extra: Extras = {}, mirror = false, size = HUMAN) => site.stand(u, v, z, size, (p) => {
  p.disc(withAlpha(p.look.ink, 0.2), 0.02, 0.01, 0.2, 0.07);
  drawPerson(p, wear, pose, extra);
}, mirror);
const basket = (things: Things, color: string) => (hand: Pen) => {
  hand.arc(things.coal, 0.018, 0.02, 0.1, 0.08, Math.PI, TAU);
  hand.poly(color, [[-0.08, 0.1], [0.12, 0.1], [0.09, 0.22], [-0.05, 0.22]]);
};

/** Two who shop, wherever there is room */
function shoppers(site: Site, things: Things, { wears, roll, bustle }: Crowd, first = 1) {
  if (first < 2 && roll[0] < bustle) somebody(site, wears[1], 2.5 + roll[2] * 0.5, PLOT + 0.35, 0, roll[3] < 0.5 ? STANCES.look : STANCES.point, { held: [basket(things, things.gold), null] }, true);
  if (roll[1] < bustle) somebody(site, wears[2], 1.45 + roll[3] * 0.3, PLOT + 0.4, 0, roll[2] < 0.5 ? STANCES.walk : STANCES.wave, { held: [null, basket(things, things.red)] }, roll[2] > 0.7);
}

/** Those who cross the square in front of a stall */
function passers(site: Site, things: Things, { wears, roll, bustle }: Crowd) {
  if (roll[2] < bustle) somebody(site, wears[5], 3.5, PLOT + 1.5 + roll[0] * 0.3, 0, STANCES.walk, { held: [basket(things, things.blue), null] }, roll[1] < 0.5);
  if (roll[3] < bustle) somebody(site, { ...wears[6], child: true }, 2.5 + roll[1] * 0.3, PLOT + 1.75, 0, roll[0] < 0.5 ? STANCES.cheer : STANCES.walk, {}, roll[0] < 0.3, HUMAN * 0.8);
  if (roll[4] < bustle) somebody(site, wears[4], 1.2, PLOT + 1.7, 0, roll[3] < 0.5 ? STANCES.hips : STANCES.point, {}, roll[3] < 0.4);
}

function drawStall(site: Site, things: Things, stall: Stall, crowd: Crowd, lift: number, goods: number) {
  const { pen } = site;
  const { look } = pen;
  const { wood, stone } = things;
  const stripe = things[stall.stripe];
  const wall = things[stall.wall];
  const floor = lift;
  site.mat(things.shade, U0 - 0.34, V0 + 0.2, U1, V1 + 0.2);
  site.box(U0, V0, U1, V1, 0, floor, stone, light(look, stone, 0.3));
  // Steps up from both lanes
  const flights = Math.max(1, Math.round(lift / 0.24)) - 1;
  for (let k = flights; k >= 1; k--) site.box(U0 + 0.1, V1, U0 + 0.85, V1 + 0.2 * k, 0, floor - 0.24 * k, stone, light(look, stone, 0.4));
  const top = floor + 1.72;
  // Walls at the back, seen from inside
  site.box(U0 + 0.1, V0 + 0.06, U1 - 0.06, V0 + 0.18, floor, top + 0.3, wall);
  site.box(U1 - 0.2, V0 + 0.06, U1 - 0.06, EAVE, floor, top + 0.1, wall);
  // Shelves with more of the same
  for (const z of [0.62, 1.12]) {
    site.box(U0 + 0.5, V0 + 0.18, U1 - 0.5, V0 + 0.44, floor + z - 0.06, floor + z, wood, undefined, 0.014);
    for (let i = 0; i < 5; i++) if (i / 5 < goods) site.stand(U0 + 0.74 + i * 0.44, V0 + 0.34, floor + z, 0.84, (p) => stall.item(p, things, i + 2));
  }
  for (const [u, v] of [[U0 + 0.12, V0 + 0.2], [U1 - 0.14, EAVE]]) site.bar(wood, 0.1, [u, v, floor], [u, v, top]);
  const { wears } = crowd;
  if (stall.seller !== 'sleeps') somebody(site, wears[0], U0 + 1.55, V1 - 0.82, floor, { ...STANCES.offer, mood: 'laugh' }, { held: [null, (hand) => hand.at(0.02, 0, 0.62, (p) => stall.item(p, things, 1))] });
  // Counters towards both lanes
  site.box(U0 + 0.1, V0 + 0.9, U0 + 0.62, V1 - 0.62, floor, floor + 0.52, wood);
  site.box(U0 + 0.95, V1 - 0.62, U1 - 0.1, V1 - 0.06, floor, floor + 0.52, wood);
  for (let i = 0; i < 3; i++) site.mat(light(look, wood, 0.4), U0 + 1.08 + i * 0.74, V1 - 0.54, U0 + 1.68 + i * 0.74, V1 - 0.14, floor + 0.525);
  const spots: Dot[] = [];
  for (let i = 0; i < 4; i++) spots.push([U0 + 0.34, V0 + 1.08 + i * 0.36]);
  for (let i = 0; i < 6; i++) spots.push([U1 - 0.36 - i * 0.34, V1 - 0.42 + (i % 2) * 0.16]);
  const shown = Math.round(spots.length * goods);
  spots.sort((a, b) => a[1] - a[0] - b[1] + b[0]);
  spots.forEach(([u, v], i) => {
    if ((i * 7) % spots.length < shown) site.stand(u, v, floor + 0.53, 1, (p) => stall.item(p, things, i));
  });
  if (stall.seller === 'sleeps') {
    // He fell asleep on his own goods
    const heap = (u: number, v: number, z: number, i: number) => site.stand(u, v, z, 1.1, (p) => carrot(p, things, i));
    for (let i = 0; i < 16; i++) heap(U0 + 1.0 + (i % 6) * 0.38, V1 - 0.6 + Math.floor(i / 6) * 0.2, floor + 0.5 + (i % 2) * 0.05, i);
    site.stand(U0 + 1.5, V1 - 0.36, floor + 0.62, HUMAN, (p) => p.at(-0.1, -0.02, 1, (q) => drawPerson(q, wears[0], { hip: [0, 0], neck: [0, -0.33], hands: [[0.12, -0.24], [0.16, -0.1]], feet: [[-0.03, 0.44], [0.07, 0.42]], mood: 'sleep' }), -Math.PI / 2 + 0.42), true);
  }
  // Roof
  for (const [u, v] of [[U0 + 0.14, EAVE]]) site.bar(wood, 0.1, [u, v, floor], [u, v, top]);
  const n = 8;
  const white = things.white;
  if (stall.roof === 'awning') {
    const [a, b] = [V0 - 0.05, EAVE + 0.1];
    const [high, low] = [top + 0.4, top - 0.02];
    const [l, r] = [U0 - 0.12, U1 + 0.1];
    pen.poly(deep(look, stripe, 0.3), [slant(l, a, high), slant(l, b, low), slant(l, b, low - 0.16), slant(l, a, low + 0.24)]);
    pen.poly(white, [slant(l, a, high), slant(r, a, high), slant(r, b, low), slant(l, b, low)]);
    for (let i = 0; i < n; i++) {
      const [u, w] = [mix(l, r, i / n), mix(l, r, (i + 1) / n)];
      if (i % 2 === 0) pen.facet(stripe, slant(u, a, high), slant(w, a, high), slant(w, b, low), slant(u, b, low));
      // The hem hangs in bows
      const [p0, p1] = [slant(u, b, low), slant(w, b, low)];
      pen.form(i % 2 ? deep(look, white, 0.14) : deep(look, stripe, 0.24), (c) => {
        c.moveTo(...p0);
        c.lineTo(...p1);
        c.lineTo(p1[0], p1[1] + 0.16);
        c.quadraticCurveTo((p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2 + 0.36, p0[0], p0[1] + 0.16);
        c.closePath();
      }, 0.014);
    }
  } else if (stall.roof === 'gable') {
    const [l, r, a, b] = [U0 - 0.12, U1 + 0.1, V0 - 0.05, EAVE + 0.1];
    const ridge = (a + b) / 2;
    pen.poly(deep(look, stripe, 0.34), [slant(l, a, top), slant(l, ridge, top + 0.62), slant(l, b, top)]);
    pen.poly(light(look, stripe, 0.36), [slant(l, a, top), slant(r, a, top), slant(r, ridge, top + 0.62), slant(l, ridge, top + 0.62)]);
    pen.poly(stripe, [slant(l, b, top), slant(r, b, top), slant(r, ridge, top + 0.62), slant(l, ridge, top + 0.62)]);
    for (let i = 0; i < n; i++) if (i % 2) {
      const [u, w] = [mix(l, r, i / n), mix(l, r, (i + 1) / n)];
      pen.facet(white, slant(u, b, top), slant(w, b, top), slant(w, ridge, top + 0.62), slant(u, ridge, top + 0.62));
    }
    pen.ball(things.gold, ...slant(l, ridge, top + 0.7), 0.1);
  } else {
    // A flat roof, and a picnic on it
    const [l, r, a, b] = [U0 - 0.1, U1 + 0.05, V0 - 0.1, EAVE + 0.2];
    site.box(l, a, r, b, top, top + 0.2, stripe);
    for (let i = 0; i < n; i++) if (i % 2) {
      pen.facet(white, slant(mix(l, r, i / n), b, top), slant(mix(l, r, (i + 1) / n), b, top), slant(mix(l, r, (i + 1) / n), b, top + 0.2), slant(mix(l, r, i / n), b, top + 0.2));
      pen.facet(deep(look, white, 0.16), slant(l, mix(a, b, i / n), top), slant(l, mix(a, b, (i + 1) / n), top), slant(l, mix(a, b, (i + 1) / n), top + 0.2), slant(l, mix(a, b, i / n), top + 0.2));
    }
    const z = top + 0.21;
    site.mat(white, l + 0.3, a + 0.3, r - 0.3, b - 0.3, z, 0.02);
    for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) if ((i + j) % 2) {
      const [w, h] = [(r - l - 0.6) / 5, (b - a - 0.6) / 5];
      site.mat(things.red, l + 0.3 + i * w, a + 0.3 + j * h, l + 0.3 + (i + 1) * w, a + 0.3 + (j + 1) * h, z);
    }
    site.stand(l + 2.3, a + 0.75, z, HUMAN, (p) => drawPerson(p, wears[3], { ...STANCES.floor, mood: 'laugh' }), true);
    site.stand(l + 1.75, a + 1.35, z, 1, (p) => {
      loaf(p, things, 1);
      p.at(0.3, 0.05, 0.8, (q) => pot(q, things, 1));
      p.at(-0.3, 0.0, 0.8, (q) => cheese(q, things, 0));
    });
    site.stand(l + 0.95, a + 1.7, z, HUMAN, (p) => drawPerson(p, wears[4], { ...STANCES.lounge, mood: 'smile' }));
  }
}

/** Stairs that lead down to a stall nobody talks about */
function drawPit(site: Site, things: Things, { wears, roll, bustle }: Crowd, lift: number) {
  const { pen } = site;
  const { look } = pen;
  const { stone, gold, plum, coal } = things;
  site.mat(things.shade, U0 - 0.34, V0 + 0.2, U1, V1 + 0.2);
  site.box(U0, V0, U1, V1, 0, lift, stone, light(look, stone, 0.3));
  const [a, b, c, d] = [U0 + 0.3, U1 - 0.3, V0 + 0.3, V1 - 0.36];
  const hole = [slant(a, c, lift), slant(b, c, lift), slant(b, d, lift), slant(a, d, lift)];
  const base = lift - 1.5;
  pen.poly(coal, hole);
  pen.clip((p) => hole.forEach((dot, i) => (i ? p.lineTo(...dot) : p.moveTo(...dot))), () => {
    const glow = lerpColor(gold, plum, 0.28);
    pen.poly(glow, [slant(a, c, lift), slant(b, c, lift), slant(b, c, base), slant(a, c, base)], 0);
    pen.poly(deep(look, glow, 0.25), [slant(b, c, lift), slant(b, d, lift), slant(b, d, base), slant(b, c, base)], 0);
    pen.poly(deep(look, glow, 0.5), [slant(a, c, base), slant(b, c, base), slant(b, d, base), slant(a, d, base)], 0);
    for (let i = 0; i < 6; i++) site.stand(a + 1.15 + i * 0.24, c + 0.04, lift - 0.7, 0.7, (p) => lantern(p, things, i));
    for (let k = 0; k < 6; k++) site.box(a + k * 0.24, c, a + (k + 1) * 0.24, d, base, lift - 0.2 - k * 0.22, stone, light(look, stone, 0.36));
    site.box(b - 0.7, c + 0.5, b - 0.3, d, base, base + 0.7, plum);
    site.stand(b - 0.5, c + 0.7, base + 0.72, 1, (p) => lantern(p, things, 0));
  });
  site.stand(b - 0.34, c + 1.0, base + 0.36, HUMAN, (p) => drawPerson(p, { ...wears[0], hat: 'turban' }, { ...STANCES.wave, mood: 'smile' }));
  // A little gate of its own
  const z = lift + 1.75;
  site.bar(things.wood, 0.1, [a - 0.1, c - 0.05, lift], [a - 0.1, c - 0.05, z]);
  site.bar(things.wood, 0.1, [a - 0.1, d + 0.1, lift], [a - 0.1, d + 0.1, z]);
  site.box(a - 0.2, c - 0.2, a + 0.24, d + 0.24, z, z + 0.16, plum);
  for (const v of [0.2, 0.5, 0.8]) site.stand(a - 0.1, mix(c, d, v), z - 0.5, 1, (p) => {
    p.line(coal, 0.03, [0, -0.5], [0, -0.38]);
    lantern(p, things, Math.round(v * 10));
  });
  // Somebody goes down on tiptoe, somebody has found it out
  somebody(site, wears[1], a + 0.3, c + 1.4, lift - 0.24, { ...STANCES.walk, mood: 'open', nod: 0.1 });
  if (roll[1] < bustle) somebody(site, wears[2], 1.4, PLOT + 0.5, 0, { ...STANCES.point, mood: 'open' });
}

const STALLS: readonly Stall[] = [
  { item: fish, roof: 'awning', stripe: 'blue', wall: 'sky', lane: (site, things, crowd) => shoppers(site, things, crowd) },
  { item: cloth, roof: 'gable', stripe: 'red', wall: 'gold', lane: (site, things, crowd) => {
    shoppers(site, things, crowd, 2);
    // A long piece is tried on
    if (crowd.roll[0] < crowd.bustle) {
      somebody(site, crowd.wears[1], 2.5, PLOT + 0.75, 0, { ...STANCES.cheer });
      site.stand(2.5, PLOT + 0.75, 0, HUMAN, (p) => p.limb(things.plum, [[-0.2, -1.02], [-0.25, -0.6], [-0.2, -0.16]], [0.05, 0.07, 0.08]));
    }
  } },
  { item: cloudItem, roof: 'awning', stripe: 'sky', wall: 'white', lane: (site, things, crowd) => {
    // A cloud on a string, and one that got away
    somebody(site, crowd.wears[1], 2.2, PLOT + 0.75, 0, { ...STANCES.wave });
    site.stand(2.2, PLOT + 0.75, 0, HUMAN, (p) => {
      p.line(things.coal, 0.02, [0.24, -1.02], [0.4, -1.5]);
      p.at(0.42, -1.48, 1, (q) => cloud(q, things.white));
    });
    if (crowd.roll[1] < crowd.bustle) somebody(site, { ...crowd.wears[2], child: true }, 0.9, PLOT + 0.7, 0, { ...STANCES.lift, mood: 'open' }, {}, false, HUMAN * 0.8);
    site.stand(0.8, PLOT + 0.7, 1.9, 1.2, (p) => cloud(p, things.white));
  } },
  { item: bottle, roof: 'gable', stripe: 'coral', wall: 'blue', full: true, lane: (site, things, crowd) => {
    // The cats know when the milk comes
    const furs = [things.coal, things.gold, things.white, things.coral, things.stone, things.coal];
    const queue: Dot[] = [[3.45, 0.42], [2.75, 0.42], [2.05, 0.5], [2.15, 1.15], [2.85, 1.35], [3.55, 1.4]];
    queue.forEach(([u, v], i) => site.stand(u, PLOT + v, 0, 0.8, (p) => {
      p.disc(withAlpha(p.look.ink, 0.2), 0, 0.01, 0.4, 0.1);
      const fur = furs[i];
      drawCat(p, fur, distinct(fur, [things.coal, things.white], 110), i === 5 ? 'walk' : 'sit');
    }, i < 3));
    if (crowd.roll[4] < crowd.bustle) somebody(site, crowd.wears[1], 1.6, PLOT + 1.9, 0, { ...STANCES.hips, mood: 'open' });
  } },
  { item: carrot, roof: 'awning', stripe: 'coral', wall: 'green', seller: 'sleeps', lane: (site, things, crowd) => {
    shoppers(site, things, crowd, 2);
    if (crowd.roll[0] < crowd.bustle) somebody(site, { ...crowd.wears[1], child: true }, 2.6, PLOT + 0.75, 0, { ...STANCES.lift, mood: 'laugh' }, { held: [null, (hand) => hand.at(0.02, -0.02, 0.6, (p) => carrot(p, things, 0))] }, true, HUMAN * 0.8);
  } },
  { item: loaf, roof: 'flat', stripe: 'gold', wall: 'coral', lane: (site, things, crowd) => shoppers(site, things, crowd) },
  { item: flower, roof: 'awning', stripe: 'green', wall: 'coral', lane: (site, things, crowd) => {
    // A cart that blocks everything
    const [u, v] = [2.2, PLOT + 0.35];
    site.mat(things.shade, u - 0.3, v + 0.1, u + 1.8, v + 1.1);
    for (const x of [0.25, 1.15]) site.stand(u + x, v + 0.92, 0.26, 1, (p) => {
      p.ball(things.coal, 0, 0, 0.2, 0.26, 0.3);
      p.ball(things.gold, 0, 0, 0.08, 0.1);
    });
    site.box(u, v, u + 1.5, v + 0.86, 0.32, 0.8, things.red);
    for (let i = 0; i < 9; i++) site.stand(u + 1.3 - (i % 3) * 0.44, v + 0.2 + Math.floor(i / 3) * 0.24, 0.8 + (i % 2) * 0.06, 1, (p) => {
      const color = [things.green, things.gold, things.plum][i % 3];
      p.ball(color, 0, -0.12, 0.2, 0.18);
      p.curve(light(p.look, color, 0.4), 0.03, [[-0.05, -0.28], [0, -0.12], [-0.04, 0.03]]);
    });
    site.bar(things.wood, 0.075, [u, v + 0.15, 0.6], [u - 0.75, v + 0.15, 0.72]);
    site.bar(things.wood, 0.075, [u, v + 0.75, 0.6], [u - 0.75, v + 0.75, 0.72]);
    somebody(site, crowd.wears[1], u - 0.85, v + 0.5, 0, { ...STANCES.push, mood: 'puff' });
  } },
  { item: pot, roof: 'gable', stripe: 'plum', wall: 'gold', lane: (site, things, crowd) => {
    // A thief who brings something back
    const wear = { ...crowd.wears[1], top: things.white, trim: things.coal, cloth: 1, low: things.coal, hat: 'cap' as const, hatColor: things.coal, legs: 'trousers' as const };
    somebody(site, wear, 2.2, PLOT + 0.75, 0, { ...STANCES.offer, mood: 'shut' }, {
      head: (h) => {
        h.box(things.coal, 0.0, -0.24, 1.0, 0.38, 0.14);
        for (const x of [0.26, 0.74]) h.disc(things.white, x, -0.05, 0.1, 0.09);
      },
      held: [null, (hand) => hand.at(0.08, 0.08, 0.9, (p) => pot(p, things, 2))],
    }, false);
    shoppers(site, things, crowd, 2);
  } },
  { item: lantern, roof: 'pit', stripe: 'plum', wall: 'plum', lane: () => {} },
  { item: cheese, roof: 'awning', stripe: 'red', wall: 'blue', lane: (site, things, crowd) => shoppers(site, things, crowd) },
  { item: lantern, roof: 'gable', stripe: 'blue', wall: 'plum', lane: (site, things, crowd) => shoppers(site, things, crowd) },
  { item: hat, roof: 'awning', stripe: 'plum', wall: 'coral', lane: (site, things, crowd) => {
    shoppers(site, things, crowd, 2);
    // Which one? All of them.
    somebody(site, { ...crowd.wears[1], hat: 'none' }, 2.3, PLOT + 0.75, 0, { ...STANCES.hips, mood: 'laugh' });
    site.stand(2.3, PLOT + 0.75, 0, HUMAN, (p) => {
      for (let i = 0; i < 4; i++) p.at((i % 2) * 0.03, -0.95 - i * 0.12, 0.62, (q) => hat(q, things, i));
    });
  } },
];

// scheme-mode: semantic — bg tints the paving, foregrounds for awnings, goods and clothes
export const isometricMarketStalls: PatternGenerator = {
  name: 'isometric-market-stalls',
  displayName: 'Isometric Market Stalls',
  description:
    'A market built from small blocks: fish, cloth, a stall that only sells clouds, a queue of cats, a seller asleep on carrots, a cart that blocks the lane, a picnic on a roof, a thief who brings something back, and a stair to a secret stall.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stallSize = getParam(options, paramDefs, 'stallSize');
    const goods = getParam(options, paramDefs, 'goods');
    const bustle = getParam(options, paramDefs, 'bustle');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.084, 17) * stallSize;
    const [slideU, slideV, flip, startRoll, strideRoll, laneRoll] = rolls(forkRand(rand), 6);
    const place = forkPlaces(rand);

    const day = (hue: number, level: number, after: number) => near(look, hue, night ? after : level);
    const tone = (level: number) => toned(look, look.brights[0], level);
    const things: Things = {
      white: toned(look, pale, night ? 0.92 : 0.99),
      red: single ? tone(night ? 0.56 : 0.4) : day(6, 0.52, 0.56),
      blue: single ? tone(night ? 0.32 : 0.24) : day(212, 0.4, 0.46),
      gold: single ? tone(night ? 0.84 : 0.74) : day(45, 0.78, 0.76),
      green: single ? tone(night ? 0.46 : 0.5) : day(150, 0.48, 0.5),
      plum: single ? tone(night ? 0.26 : 0.3) : day(305, 0.42, 0.5),
      coral: single ? tone(0.66) : lerpColor(day(14, 0.68, 0.68), pale, 0.08),
      coal: toned(look, ink, night ? 0.06 : 0.08),
      wood: day(28, 0.52, 0.46),
      stone: '',
      lane: '',
      shade: '',
      sky: single ? tone(night ? 0.7 : 0.84) : lerpColor(day(205, 0.7, 0.66), pale, 0.24),
    };
    things.lane = single ? toned(look, bg, night ? 0.16 : 0.86) : lerpColor(day(pick([42, 165, 20, 205], laneRoll), 0.84, 0.2), night ? ink : pale, night ? 0.1 : 0.3);
    things.stone = night ? light(look, things.lane, 0.24) : deep(look, things.lane, 0.14);
    things.shade = deep(look, things.lane, night ? 0.45 : 0.2);
    const clothes = single ? [things.white, things.coal, things.gold] : [things.red, things.gold, things.blue, things.plum, things.green, things.white];

    ctx.fillStyle = things.lane;
    ctx.fillRect(0, 0, width, height);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit * (flip < 0.5 ? 1 : -1), unit);
    const root = new Pen(ctx, look, unit, 0.022);
    const offset = slant(slideU * PLOT, slideV * PLOT);
    const stride = pick([5, 7], strideRoll);
    const kindAt = (i: number, j: number) => STALLS[wrap(((i + j) / 2) * stride + (j - i) / 2 + Math.floor(startRoll * STALLS.length), STALLS.length)];
    const plots: { i: number; j: number; x: number; y: number }[] = [];
    const reach = Math.ceil((halfX / ACROSS + (halfY + 5) / DOWN) / PLOT / 2) + 2;
    for (let i = -reach; i <= reach; i++) for (let j = -reach; j <= reach; j++) {
      const [x, y] = slant(i * PLOT, j * PLOT);
      const [cx, cy] = [x + offset[0], y + offset[1]];
      // A plot reaches from its left corner over the full diamond, and its roof stands above
      if (cx > halfX || cx < -halfX - PLOT * 3 * ACROSS || cy < -halfY - PLOT * 2 * DOWN - 0.5 || cy > halfY + PLOT * DOWN + 4) continue;
      plots.push({ i, j, x: cx, y: cy });
    }
    // Paving first
    for (const { i, j, x, y } of plots) root.at(x, y, 1, (p) => {
      const site = new Site(p);
      const [a, b] = rolls(place(i + 900, j), 2);
      const tile = lerpColor(things.lane, things.stone, 0.4);
      const cell = PLOT / 4;
      for (let k = 0; k < 16; k++) if ((k + Math.floor(k / 4)) % 2 || (k + Math.floor(a * 16)) % 7 === Math.floor(b * 3)) {
        const [u, v] = [(k % 4) * cell, Math.floor(k / 4) * cell];
        site.mat(tile, u + 0.05, v + 0.05, u + cell - 0.05, v + cell - 0.05);
      }
    });
    plots.sort((a, b) => a.j - a.i - b.j + b.i || a.i - b.i);
    // The square of a stall lies in front of its neighbours too, so it is drawn after all stalls of the row
    const steps: { order: number; draw: () => void }[] = [];
    for (const { i, j, x, y } of plots) {
      if (wrap(i + j, 2)) continue;
      const own = place(i, j);
      const [level, ...roll] = rolls(own, 6);
      const wears = Array.from({ length: 7 }, (_, k) => {
        const life = forkRand(own);
        const wear = wearOf(look, life, k === 0 ? things.wood : things.lane, clothes);
        return { ...wear, hat: pick(['none', 'none', 'cap', 'straw', 'scarf', 'none', 'veil', 'turban', 'bobble'] as const, life()) };
      });
      const crowd: Crowd = { wears, roll, bustle };
      const stall = kindAt(i, j);
      const lift = 0.24 * (1 + Math.floor(level * 3));
      const at = (draw: (site: Site) => void) => () => root.at(x, y, 1, (p) => draw(new Site(p)));
      steps.push({ order: j - i, draw: at((site) => (stall.roof === 'pit' ? drawPit(site, things, crowd, lift) : drawStall(site, things, stall, crowd, lift, goods))) });
      steps.push({ order: j - i + 0.5, draw: at((site) => {
        stall.lane(site, things, crowd);
        if (!stall.full) passers(site, things, crowd);
      }) });
    }
    steps.sort((a, b) => a.order - b.order).forEach(({ draw }) => draw());
    ctx.restore();
  },
};
