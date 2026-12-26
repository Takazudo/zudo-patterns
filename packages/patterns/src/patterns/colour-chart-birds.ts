import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'chartSize', label: 'Chart Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'birds', label: 'Birds', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'order', label: 'Order', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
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

// ── Birds. Each one fits into a square of one unit around zero and looks to the right. ─────────

interface Tone {
  base: string;
  high: string;
  low: string;
  line: string;
  /** Beak and feet */
  bill: string;
  pale: string;
}
type Bird = (pen: Pen, tone: Tone) => void;

function eye(pen: Pen, { line, pale }: Tone, x: number, y: number, r = 0.032) {
  pen.disc(pale, x, y, r * 1.5);
  pen.disc(line, x + r * 0.2, y, r);
}
/** Feathers side by side, from the shoulder outwards */
function wing(pen: Pen, { low, base, high }: Tone, x: number, y: number, size: number, turn: number, count = 5) {
  pen.at(x, y, size, (p) => {
    for (let i = count - 1; i >= 0; i--) p.limb(i % 2 ? base : low, [[0, 0], polar(0.5 - i * 0.03, i * 0.23), polar(1 - i * 0.13, i * 0.19)], [0.08, 0.17, 0.07], 0.03);
    p.limb(high, [[-0.02, -0.02], [0.34, 0.0], [0.56, 0.04]], [0.09, 0.1, 0.05], 0.03);
  }, turn);
}
function feet(pen: Pen, bill: string, x: number, y: number, h: number, gap = 0.08) {
  for (const s of [-1, 1]) {
    pen.line(bill, 0.022, [x + (s * gap) / 2, y], [x + (s * gap) / 2, y + h]);
    pen.line(bill, 0.02, [x + (s * gap) / 2 - 0.03, y + h], [x + (s * gap) / 2 + 0.05, y + h]);
  }
}

const robin: Bird = (pen, tone) => {
  const { base, high, low, bill } = tone;
  feet(pen, bill, 0, 0.3, 0.14, 0.12);
  pen.poly(low, [[-0.22, 0.06], [-0.5, -0.12], [-0.46, 0.04], [-0.24, 0.2]]);
  pen.blob(base, [[-0.3, 0.08], [-0.14, -0.18], [0.02, -0.38], [0.24, -0.34], [0.32, -0.12], [0.26, 0.2], [0, 0.35], [-0.22, 0.27]]);
  pen.blob(high, [[0.28, -0.1], [0.12, -0.02], [0.02, 0.2], [0.1, 0.3], [0.25, 0.18]], 0);
  pen.poly(bill, [[0.29, -0.26], [0.45, -0.2], [0.29, -0.15]]);
  eye(pen, tone, 0.17, -0.23);
  wing(pen, tone, -0.02, -0.06, 0.34, 2.35, 4);
};
const owl: Bird = (pen, tone) => {
  const { base, high, low, line, bill, pale } = tone;
  feet(pen, bill, 0, 0.38, 0.06, 0.2);
  pen.form(base, (c) => {
    c.moveTo(-0.3, -0.46);
    c.quadraticCurveTo(0, -0.32, 0.3, -0.46);
    c.bezierCurveTo(0.36, -0.1, 0.4, 0.42, 0, 0.42);
    c.bezierCurveTo(-0.4, 0.42, -0.36, -0.1, -0.3, -0.46);
  });
  pen.disc(high, 0, 0.18, 0.19, 0.2);
  for (let j = 0; j < 3; j++) for (let i = 0; i < 3 - (j % 2); i++) pen.arc(low, 0.02, (i - 1 + (j % 2) * 0.5) * 0.11, 0.06 + j * 0.09, 0.04, 0, Math.PI);
  for (const s of [-1, 1]) {
    pen.blob(low, [[s * 0.28, -0.08], [s * 0.38, 0.16], [s * 0.2, 0.38], [s * 0.2, 0.1]]);
    pen.ball(pale, s * 0.13, -0.19, 0.12);
    pen.disc(line, s * 0.11, -0.19, 0.056);
  }
  pen.poly(bill, [[-0.045, -0.12], [0.045, -0.12], [0, -0.01]]);
};
const flamingo: Bird = (pen, tone) => {
  const { base, low, line, bill } = tone;
  pen.line(bill, 0.024, [-0.04, 0.1], [-0.04, 0.48], [0.04, 0.48]);
  pen.line(bill, 0.024, [0.04, 0.1], [0.16, 0.27], [-0.02, 0.32]);
  pen.blob(base, [[-0.4, 0.06], [-0.2, -0.13], [0.08, -0.1], [0.18, 0.04], [0, 0.17], [-0.24, 0.16]]);
  pen.limb(base, [[0.1, 0.0], [0.28, -0.12], [0.12, -0.28], [0.18, -0.42]], [0.065, 0.045, 0.038, 0.045]);
  pen.ball(base, 0.2, -0.42, 0.075, 0.066);
  pen.limb(bill, [[0.27, -0.42], [0.36, -0.37], [0.35, -0.3]], [0.034, 0.03, 0.012]);
  pen.disc(line, 0.35, -0.31, 0.02);
  eye(pen, tone, 0.2, -0.44, 0.02);
  pen.blob(low, [[-0.38, 0.05], [-0.16, -0.08], [0.05, -0.02], [-0.06, 0.1], [-0.24, 0.12]]);
};
const duck: Bird = (pen, tone) => {
  const { base, high, low, bill } = tone;
  feet(pen, bill, -0.04, 0.26, 0.12, 0.16);
  pen.blob(base, [[-0.48, -0.14], [-0.32, 0.0], [0, -0.06], [0.1, -0.24], [0.26, -0.42], [0.4, -0.26], [0.33, -0.06], [0.32, 0.16], [0.08, 0.3], [-0.28, 0.26], [-0.42, 0.06]]);
  pen.limb(bill, [[0.38, -0.24], [0.52, -0.2]], [0.04, 0.035]);
  pen.curve(high, 0.04, [[0.12, -0.12], [0.22, -0.06], [0.33, -0.08]]);
  eye(pen, tone, 0.28, -0.3, 0.026);
  pen.blob(low, [[-0.32, 0.06], [-0.08, 0.0], [0.14, 0.08], [-0.02, 0.2], [-0.24, 0.18]]);
  pen.curve(high, 0.022, [[-0.22, 0.12], [-0.06, 0.1], [0.04, 0.12]]);
};
const dove: Bird = (pen, tone) => {
  const { base, high, low, bill } = tone;
  wing(pen, tone, 0.04, -0.03, 0.46, -2.0, 5);
  pen.poly(low, [[-0.2, 0.02], [-0.52, 0.04], [-0.46, 0.13], [-0.5, 0.22], [-0.18, 0.14]]);
  pen.blob(base, [[-0.26, 0.08], [-0.05, -0.08], [0.18, -0.14], [0.32, -0.2], [0.42, -0.1], [0.34, 0.03], [0.14, 0.17], [-0.1, 0.18]]);
  pen.poly(bill, [[0.4, -0.14], [0.52, -0.09], [0.4, -0.06]]);
  pen.blob(high, [[0.3, 0.0], [0.12, 0.13], [-0.08, 0.14], [0.1, 0.05]], 0);
  eye(pen, tone, 0.31, -0.11, 0.022);
  wing(pen, tone, 0.1, -0.04, 0.48, -1.72, 5);
};
const peacock: Bird = (pen, tone) => {
  const { base, high, low, line, bill, pale } = tone;
  for (let i = 0; i < 9; i++) {
    const a = Math.PI * (1.06 + (i * 0.88) / 8);
    const [x, y] = polar(0.4, a, 0, 0.2);
    pen.limb(i % 2 ? low : base, [[0, 0.22], polar(0.24, a, 0, 0.2), [x, y]], [0.02, 0.05, 0.086]);
    pen.disc(high, x, y, 0.058);
    pen.disc(line, x, y, 0.026);
  }
  feet(pen, bill, 0, 0.36, 0.11, 0.12);
  pen.blob(base, [[-0.13, 0.26], [-0.1, 0.05], [-0.055, -0.14], [0.055, -0.14], [0.1, 0.05], [0.13, 0.26], [0, 0.38]]);
  for (const k of [-0.05, 0, 0.05]) {
    pen.line(line, 0.012, [k * 0.4, -0.2], [k, -0.31]);
    pen.disc(high, k, -0.31, 0.018);
  }
  pen.ball(base, 0, -0.14, 0.08);
  for (const s of [-1, 1]) {
    pen.disc(pale, s * 0.035, -0.155, 0.024);
    pen.disc(line, s * 0.035, -0.155, 0.014);
  }
  pen.poly(bill, [[-0.022, -0.13], [0.022, -0.13], [0, -0.07]]);
};
const toucan: Bird = (pen, tone) => {
  const { base, high, low, line, bill } = tone;
  pen.poly(low, [[-0.2, 0.1], [-0.4, 0.44], [-0.28, 0.47], [-0.08, 0.26]]);
  feet(pen, bill, -0.02, 0.26, 0.08, 0.1);
  pen.blob(base, [[-0.27, 0.1], [-0.22, -0.18], [-0.12, -0.4], [0.08, -0.42], [0.16, -0.24], [0.14, 0.08], [0.0, 0.3], [-0.18, 0.26]]);
  pen.blob(high, [[0.13, -0.18], [0.02, -0.2], [-0.05, -0.05], [0.02, 0.06], [0.13, 0.0]], 0);
  pen.form(bill, (c) => {
    c.moveTo(0.1, -0.4);
    c.bezierCurveTo(0.34, -0.48, 0.52, -0.34, 0.48, -0.1);
    c.quadraticCurveTo(0.38, -0.22, 0.14, -0.2);
    c.closePath();
  });
  pen.curve(line, 0.014, [[0.13, -0.29], [0.32, -0.3], [0.46, -0.16]]);
  eye(pen, tone, 0.03, -0.3, 0.03);
  wing(pen, tone, -0.08, -0.05, 0.36, 1.7, 4);
};
const hen: Bird = (pen, tone) => {
  const { base, high, low, bill } = tone;
  feet(pen, bill, 0, 0.28, 0.14, 0.14);
  for (const [a, l] of [[-2.3, 0.44], [-2.6, 0.46], [-2.9, 0.42]]) pen.limb(low, [[-0.12, 0.08], polar(l * 0.7, a, -0.08, 0.1), polar(l, a - 0.25, -0.08, 0.1)], [0.06, 0.07, 0.03]);
  for (const [x, y] of [[0.17, -0.42], [0.24, -0.45], [0.31, -0.41]]) pen.ball(bill, x, y, 0.045);
  pen.blob(base, [[-0.32, 0.02], [-0.12, 0.02], [0.08, -0.12], [0.14, -0.36], [0.3, -0.4], [0.36, -0.24], [0.33, 0.06], [0.2, 0.28], [-0.08, 0.32], [-0.28, 0.2]]);
  pen.poly(bill, [[0.35, -0.32], [0.48, -0.26], [0.35, -0.21]]);
  pen.disc(bill, 0.34, -0.15, 0.03, 0.05);
  eye(pen, tone, 0.26, -0.29, 0.026);
  pen.blob(high, [[-0.18, 0.08], [0.06, 0.02], [0.14, 0.12], [-0.02, 0.22], [-0.16, 0.2]]);
};
const penguin: Bird = (pen, tone) => {
  const { base, high, low, bill } = tone;
  for (const s of [-1, 1]) pen.ball(bill, s * 0.1, 0.45, 0.09, 0.035);
  pen.limb(low, [[-0.18, -0.08], [-0.33, 0.1], [-0.3, 0.24]], [0.05, 0.06, 0.02]);
  pen.blob(base, [[0, -0.48], [0.17, -0.36], [0.24, 0.05], [0.2, 0.36], [0, 0.45], [-0.2, 0.36], [-0.24, 0.05], [-0.17, -0.36]]);
  pen.blob(high, [[0.05, -0.12], [0.18, 0.05], [0.14, 0.32], [0.02, 0.39], [-0.11, 0.3], [-0.12, 0.05]], 0);
  pen.poly(bill, [[0.14, -0.33], [0.32, -0.27], [0.15, -0.22]]);
  eye(pen, tone, 0.07, -0.31, 0.028);
  pen.limb(low, [[0.18, -0.08], [0.34, 0.02], [0.4, 0.14]], [0.05, 0.055, 0.02]);
};
const hummingbird: Bird = (pen, tone) => {
  const { base, high, low, bill } = tone;
  wing(pen, tone, -0.02, -0.04, 0.4, -2.3, 4);
  pen.poly(low, [[-0.12, 0.18], [-0.36, 0.46], [-0.22, 0.44], [-0.16, 0.5], [0, 0.22]]);
  pen.limb(base, [[-0.12, 0.24], [0.0, 0.04], [0.1, -0.12]], [0.05, 0.12, 0.09]);
  pen.ball(base, 0.14, -0.18, 0.105);
  pen.limb(bill, [[0.22, -0.2], [0.5, -0.3]], [0.02, 0.007]);
  pen.disc(high, 0.1, -0.05, 0.07, 0.06);
  eye(pen, tone, 0.16, -0.21, 0.024);
  wing(pen, tone, 0.02, -0.02, 0.42, -1.85, 4);
};
const swan: Bird = (pen, tone) => {
  const { base, high, low, line, bill } = tone;
  pen.limb(base, [[0.16, 0.14], [0.34, -0.02], [0.18, -0.24], [0.3, -0.38]], [0.09, 0.055, 0.045, 0.045]);
  pen.ball(base, 0.32, -0.36, 0.07, 0.06);
  pen.poly(bill, [[0.36, -0.4], [0.51, -0.31], [0.36, -0.31]]);
  pen.disc(line, 0.375, -0.375, 0.02);
  pen.blob(base, [[-0.5, -0.1], [-0.26, 0.0], [0.08, -0.02], [0.28, 0.1], [0.14, 0.3], [-0.2, 0.32], [-0.42, 0.16]]);
  eye(pen, tone, 0.32, -0.38, 0.018);
  for (const [k, color] of [[0, low], [1, high], [2, low]] as const) pen.limb(color, [[0.1 - k * 0.04, 0.05 + k * 0.06], [-0.14, -0.08 + k * 0.09], [-0.42 + k * 0.05, -0.18 + k * 0.12]], [0.05, 0.075, 0.02]);
};
const pelican: Bird = (pen, tone) => {
  const { base, high, low, line, bill } = tone;
  feet(pen, bill, -0.08, 0.3, 0.12, 0.14);
  pen.blob(base, [[-0.44, 0.06], [-0.22, -0.08], [0.0, -0.1], [0.14, 0.06], [0.1, 0.26], [-0.12, 0.34], [-0.34, 0.22]]);
  pen.limb(base, [[0.02, 0.06], [0.14, -0.1], [0.02, -0.26], [0.1, -0.38]], [0.1, 0.06, 0.05, 0.06]);
  pen.ball(base, 0.1, -0.38, 0.085, 0.075);
  pen.form(bill, (c) => {
    c.moveTo(0.16, -0.4);
    c.lineTo(0.54, -0.24);
    c.bezierCurveTo(0.42, 0.04, 0.24, -0.02, 0.13, -0.32);
    c.closePath();
  });
  pen.line(line, 0.014, [0.16, -0.35], [0.51, -0.23]);
  eye(pen, tone, 0.1, -0.4, 0.022);
  pen.blob(low, [[-0.42, 0.06], [-0.16, -0.02], [0.05, 0.04], [-0.06, 0.18], [-0.26, 0.2]]);
  pen.curve(high, 0.022, [[-0.3, 0.1], [-0.14, 0.09], [-0.03, 0.1]]);
};
const SMALL: readonly Bird[] = [robin, owl, hummingbird, hen, penguin, toucan, duck, dove];
const LARGE: readonly Bird[] = [peacock, flamingo, toucan, pelican, owl, hen, swan, penguin];
const WIDE: readonly Bird[] = [swan, dove, duck, pelican];
/** They can sit or stand on the rim of a card */
const SITTING: readonly Bird[] = [robin, hen, owl, duck, penguin, toucan];
const FLYING: readonly Bird[] = [dove, hummingbird, dove];

function feather(pen: Pen, { base, low, high }: Tone, turn: number, size: number) {
  pen.at(0, 0, size, (p) => {
    p.form(base, (c) => {
      c.moveTo(0, -0.5);
      c.bezierCurveTo(0.3, -0.24, 0.2, 0.18, 0, 0.3);
      c.bezierCurveTo(-0.2, 0.18, -0.3, -0.24, 0, -0.5);
    });
    for (const y of [-0.24, -0.1, 0.04]) for (const s of [-1, 1]) p.line(low, 0.018, [0, y + 0.06], [s * 0.13, y - 0.03]);
    p.curve(high, 0.03, [[0, -0.42], [0.015, 0.1], [-0.03, 0.5]]);
  }, turn);
}

function cat(pen: Pen, { base, low, high, line, pale }: Tone) {
  pen.limb(base, [[0.2, 0.36], [0.44, 0.3], [0.42, 0.04], [0.32, 0.0]], [0.06, 0.055, 0.05, 0.03]);
  pen.blob(base, [[-0.24, 0.44], [-0.24, 0.12], [-0.13, -0.08], [0.13, -0.08], [0.24, 0.12], [0.24, 0.44]]);
  for (const y of [0.1, 0.2, 0.3]) for (const s of [-1, 1]) pen.line(low, 0.03, [s * 0.215, y], [s * 0.13, y + 0.02]);
  pen.disc(high, 0, 0.12, 0.09, 0.13);
  for (const s of [-1, 1]) {
    pen.ball(high, s * 0.09, 0.42, 0.08, 0.05);
    pen.poly(base, [[s * 0.24, -0.2], [s * 0.23, -0.5], [s * 0.04, -0.36]]);
    pen.facet(low, [s * 0.195, -0.28], [s * 0.2, -0.42], [s * 0.1, -0.35]);
  }
  pen.ball(base, 0, -0.2, 0.25, 0.21);
  for (const s of [-1, 1]) {
    pen.disc(pale, s * 0.1, -0.2, 0.058, 0.062);
    pen.disc(line, s * 0.1 + 0.02, -0.215, 0.022, 0.05);
    for (const d of [-0.02, 0.04]) pen.line(line, 0.01, [s * 0.14, -0.12 + d * 0.5], [s * 0.34, -0.13 + d]);
  }
  for (const x of [-0.06, 0, 0.06]) pen.line(low, 0.026, [x, -0.39], [x, -0.32]);
  pen.poly(line, [[-0.026, -0.13], [0.026, -0.13], [0, -0.1]], 0);
  pen.curve(line, 0.014, [[-0.06, -0.075], [-0.025, -0.065], [0, -0.095], [0.025, -0.065], [0.06, -0.075]]);
}

// ── People ─────────

const POSES = {
  catch: { hip: [0, -0.46], neck: [0.03, -0.77], hands: [[0.16, -0.88], [0.24, -0.98]], feet: [[-0.13, 0], [0.12, 0]], arms: [1, 1], mood: 'open' },
  push: { hip: [-0.02, -0.44], neck: [0.09, -0.73], hands: [[0.34, -0.78], [0.35, -0.6]], feet: [[-0.2, 0], [0.09, 0]], arms: [1, -1], mood: 'puff' },
} satisfies Record<string, Pose>;

// ── The chart ─────────

interface Slot {
  x: number;
  y: number;
  w: number;
  h: number;
  job: 'first' | 'second' | 'wide' | 'left' | 'right' | 'small';
}
/** Eight cards fill a square of four by four */
const BLOCK: readonly Slot[] = [
  { x: 0, y: 0, w: 2, h: 2, job: 'first' },
  { x: 2, y: 0, w: 2, h: 1, job: 'wide' },
  { x: 2, y: 1, w: 1, h: 1, job: 'left' },
  { x: 3, y: 1, w: 1, h: 1, job: 'right' },
  { x: 0, y: 2, w: 1, h: 1, job: 'small' },
  { x: 1, y: 2, w: 1, h: 1, job: 'small' },
  { x: 0, y: 3, w: 2, h: 1, job: 'wide' },
  { x: 2, y: 2, w: 2, h: 2, job: 'second' },
];

// scheme-mode: semantic
export const colourChartBirds: PatternGenerator = {
  name: 'colour-chart-birds',
  displayName: 'Colour Chart Birds',
  description: 'A chart of colour cards was opened too early: birds leave the fields in exactly their tone, one sits between two fields and has both, a painter tries to put them back, and a cat waits on grey.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const chartSize = getParam(options, paramDefs, 'chartSize');
    const birds = getParam(options, paramDefs, 'birds');
    const order = getParam(options, paramDefs, 'order');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.6, 145);
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights, single } = look;
    const [slideX, slideY, firstHue, firstBird, firstBlock] = rolls(rand, 5);
    const cardAt = forkPlaces(rand);
    const flockAt = forkPlaces(rand);
    const crewAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.008);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const pitch = 0.33 * chartSize;
    const side = pitch * 4;
    const [offX, offY] = [(slideX - 0.5) * side, (slideY - 0.5) * side];
    const line = lerpColor(ink, brights[0], 0.05);
    const board = night ? toned(look, brights[0], 0.16) : lerpColor(lerpColor(pale, ink, 0.2), brights[Math.floor(firstHue * brights.length)], 0.14);
    pen.box(board, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2, 0, 0);
    const rim = lerpColor(pale, '#ffffff', 0.45);
    const billTone = single ? lerpColor(ink, pale, 0.92) : near(look, 40, 0.74);

    const toneOf = (hue: string, level: number): Tone => {
      const base = toned(look, hue, level);
      return {
        base,
        high: toned(look, hue, Math.min(0.96, level + 0.2)),
        low: toned(look, hue, level - 0.15),
        line,
        bill: distinct(base, [billTone, pale, line], 60),
        pale: rim,
      };
    };
    const LEVELS = single ? [0.3, 0.46, 0.62, 0.76] : [0.38, 0.48, 0.58, 0.68];

    interface Card {
      cx: number;
      cy: number;
      w: number;
      h: number;
      turn: number;
      tone: Tone;
      /** The bird took the colour with it */
      faded: boolean;
      draw?: (spot: Pen) => void;
    }
    const cards: Card[] = [];
    const [fromX, toX] = [Math.floor((-halfX - offX) / side) - 1, Math.ceil((halfX - offX) / side)];
    const [fromY, toY] = [Math.floor((-halfY - offY) / side) - 1, Math.ceil((halfY - offY) / side)];
    for (let by = fromY; by <= toY; by++) for (let bx = fromX; bx <= toX; bx++) {
      const [flipX, flipY] = [wrap(bx + by, 2) === 1, wrap(by + Math.floor(firstBlock * 2), 2) === 1];
      const turnBlock = wrap(bx + by * 2 + Math.floor(firstBlock * 3), 3);
      const found: Partial<Record<Slot['job'], Card>> = {};
      BLOCK.forEach((slot, index) => {
        const gx = flipX ? 4 - slot.x - slot.w : slot.x;
        const gy = flipY ? 4 - slot.y - slot.h : slot.y;
        const [hueRoll, levelRoll, wild, loose, lean, dx, dy] = rolls(cardAt(by, bx, index), 7);
        const [here, kindRoll, how, tilt] = rolls(flockAt(by, bx, index), 4);
        const orderly = wild < order;
        // In order, colours change from column to column and get darker downwards
        const hue = brights[wrap(orderly ? bx * 4 + gx + Math.floor(firstHue * brights.length) : Math.floor(hueRoll * brights.length), brights.length)];
        const level = LEVELS[orderly ? 3 - wrap(gy + (gx % 2), 4) : Math.floor(levelRoll * 4)];
        const grey = slot.job === 'second' && turnBlock === 0;
        const tone = grey ? toneOf(lerpColor(ink, pale, 0.5), 0.58) : toneOf(hue, level);
        const away = loose > 0.35 + order * 0.6 ? 1 : 0.06;
        const flying = here < birds;
        const big = slot.w === 2 && slot.h === 2;
        const kind = wrap(Math.floor(kindRoll * 8) + Math.floor(firstBird * 8) + index + bx, 24);
        const card: Card = {
          cx: offX + bx * side + (gx + slot.w / 2) * pitch + (dx - 0.5) * 0.05 * away,
          cy: offY + by * side + (gy + slot.h / 2) * pitch + (dy - 0.5) * 0.05 * away,
          w: slot.w * pitch - 0.028,
          h: slot.h * pitch - 0.028,
          turn: (lean - 0.5) * 0.5 * away * (big ? 0.5 : 1),
          tone,
          faded: false,
        };
        const size = pitch * (big ? 1.86 : 0.98);
        const mirror = tilt < 0.5;
        const bird = (which: Bird, x: number, y: number, k: number, turn: number, wear = tone) => (spot: Pen) => spot.at(x, y, k, (p) => which(p, wear), turn, mirror, 0.026);
        found[slot.job] = card;
        if (grey) card.draw = (spot) => spot.at(0, card.h * 0.02, size, (p) => cat(p, tone), 0, mirror, 0.02);
        else if (slot.job === 'first' && turnBlock !== 0) {
          // The painter puts one back
          card.faded = flying;
          card.draw = (spot) => {
            const own = crewAt(by, bx);
            const wear = wearOf(look, own, tone.high, brights.map((color) => toned(look, color, 0.44)));
            const spill = tone.base;
            const push = turnBlock === 1;
            const flown = push ? hen : dove;
            if (flying) spot.at(card.w * (push ? 0.25 : 0.2), card.h * (push ? 0.12 : -0.24), pitch * (push ? 1.16 : 1.1), (p) => flown(p, tone), push ? 0.1 : -0.35, push, 0.024);
            spot.at(-card.w * 0.23, card.h * 0.47, pitch * 1.42, (p) => drawPerson(p, { ...wear, hat: 'cap', cloth: 0, trim: spill }, POSES[push ? 'push' : 'catch'], {
              chest: (c) => {
                c.box(rim, -0.02, 0.1, 0.1, 0.28, 0.02, 0.014);
                c.disc(spill, 0.03, 0.2, 0.022);
                c.disc(spill, 0.05, 0.29, 0.014);
              },
              held: push ? [null, null] : [null, (h) => {
                h.line(line, 0.032, [-0.06, 0.1], [0.12, -0.24]);
                h.stroke(line, 0.03, (c) => c.ellipse(0.22, -0.36, 0.17, 0.09, -0.5, 0, TAU));
                h.form(withAlpha(rim, 0.55), (c) => {
                  c.ellipse(0.22, -0.36, 0.17, 0.09, -0.5, 0, Math.PI);
                  c.quadraticCurveTo(0.02, -0.02, 0.37, -0.44);
                }, 0);
              }],
            }), 0, false, 0.02);
          };
        } else if (slot.job === 'left' || slot.job === 'right') {
          // Drawn below, when both tones are known
        } else if (!flying) {
          if (how < 0.5) {
            card.faded = true;
            card.draw = (spot) => feather(spot, tone, tilt * 2 - 1, pitch * (big ? 1.1 : 0.72));
          }
        } else if (slot.job === 'wide') {
          if (how < 0.55) card.draw = bird(pick(WIDE, (kind % 4) / 4), 0, 0, pitch * 1.12, 0, { ...tone, base: tone.high, high: toned(look, hue, Math.min(0.98, level + 0.34)), low: tone.base });
          else {
            card.faded = true;
            card.draw = bird(pick(SITTING, (kind % 6) / 6), (tilt - 0.5) * card.w * 0.6, -card.h * 0.5, pitch * 0.92, 0);
          }
        } else if (slot.job === 'small') {
          if (how < 0.5) card.draw = bird(SMALL[kind % 8], 0, 0, size, 0, { ...tone, base: tone.high, high: toned(look, hue, Math.min(0.98, level + 0.34)), low: tone.base });
          else {
            card.faded = true;
            card.draw = bird(FLYING[kind % 3], (tilt - 0.5) * pitch * 0.9, -pitch * 0.42, pitch * 1.08, -0.3);
          }
        } else {
          card.faded = how > 0.6;
          card.draw = bird(LARGE[wrap(Math.floor(firstBird * 8) + bx * 3 + by * 5 + (slot.job === 'second' ? 1 : 0), 8)], 0, card.faded ? -pitch * 0.16 : 0, size, 0, card.faded ? tone : { ...tone, base: tone.high, high: toned(look, hue, Math.min(0.98, level + 0.34)), low: tone.base });
        }
        cards.push(card);
      });

      // One bird lives between two fields and has both tones
      const { left, right } = found;
      if (left && right) {
        const [one, two] = left.cx < right.cx ? [left, right] : [right, left];
        const [here, which, , tilt] = rolls(flockAt(by, bx, 9), 4);
        one.turn = two.turn = 0;
        if (here < birds) {
          one.faded = two.faded = true;
          const kind = SITTING[Math.floor(which * SITTING.length)];
          const middle = (one.cx + two.cx) / 2;
          two.draw = (spot) => {
            for (const part of [one, two]) spot.clip((c) => c.rect(part === one ? middle - two.cx - pitch : middle - two.cx, -pitch, pitch, pitch * 2), () => spot.at(middle - two.cx, 0, pitch * 1.12, (p) => kind(p, part.tone), 0, tilt < 0.5, 0.026));
          };
        }
      }
    }

    // First all cards with their shadows, then everything that leaves them
    for (const { cx, cy, w, h, turn, tone, faded } of cards) pen.at(cx, cy, 1, (spot) => {
      spot.flat(withAlpha(ink, night ? 0.5 : 0.28), -w / 2 + 0.012, -h / 2 + 0.016, w, h, 0.01);
      spot.box(rim, -w / 2, -h / 2, w, h, 0.01, 0.005);
      const edge = 0.02 + Math.min(w, h) * 0.035;
      const field = faded ? lerpColor(tone.high, rim, single ? 0.62 : 0.5) : tone.base;
      spot.box(field, -w / 2 + edge, -h / 2 + edge, w - edge * 2, h - edge * 2, 0.004, 0);
      // A strip of the full tone stays below, so that the card can be found again
      if (faded) spot.flat(tone.base, -w / 2 + edge, h / 2 - edge - 0.032, w - edge * 2, 0.032);
    }, turn);
    for (const { cx, cy, turn, draw } of cards) if (draw) pen.at(cx, cy, 1, draw, turn);
    ctx.restore();
  },
};
