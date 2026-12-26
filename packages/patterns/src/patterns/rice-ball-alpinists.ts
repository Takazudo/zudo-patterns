import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'riceSize', label: 'Rice Ball Size', min: 0.85, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'climbers', label: 'Climbers', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lunch', label: 'Lunch', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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

interface Kit {
  look: Look;
  ink: string;
  nori: string;
  plum: string;
  salmon: string;
  egg: string;
  green: string;
  wood: string;
  sesame: string;
  coats: readonly string[];
  skins: readonly string[];
}

// ── Mountains. The foot is on y = 0, the summit on y = −0.92 ─────────

type Trace = (c: Ctx) => void;
/** Places on the slopes, 0 is above and 1 is below. `side` is −1 on the left */
const slope = (side: number, t: number): Dot => [side * mix(0.15, 0.58, t), mix(-0.82, -0.14, t)];
const outline: Trace = (c) => {
  c.moveTo(-0.46, 0);
  c.lineTo(0.46, 0);
  c.quadraticCurveTo(0.66, 0, 0.58, -0.14);
  c.lineTo(0.15, -0.82);
  c.quadraticCurveTo(0, -1.02, -0.15, -0.82);
  c.lineTo(-0.58, -0.14);
  c.quadraticCurveTo(-0.66, 0, -0.46, 0);
  c.closePath();
};
/** Where the grains sit along the edge: place and direction */
const EDGE: readonly (readonly [number, number, number])[] = (() => {
  const corners: Dot[] = [[-0.46, 0.0], [-0.6, -0.04], [-0.6, -0.12], [-0.5, -0.27], [-0.38, -0.46], [-0.27, -0.63], [-0.17, -0.79], [-0.08, -0.9], [0.0, -0.925], [0.08, -0.9], [0.17, -0.79], [0.27, -0.63], [0.38, -0.46], [0.5, -0.27], [0.6, -0.12], [0.6, -0.04], [0.46, 0.0]];
  const line = sampleLimb(corners, [0], 10);
  const result: [number, number, number][] = [];
  let far = 0;
  for (let i = 1; i < line.length; i++) {
    const [dx, dy] = [line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]];
    far += Math.hypot(dx, dy);
    if (far < 0.062) continue;
    far = 0;
    result.push([line[i][0], line[i][1], Math.atan2(dy, dx)]);
  }
  return result;
})();
function grains(p: Pen, color: string, list: readonly (readonly [number, number, number])[], size = 1, rim = 0.014) {
  p.form(color, (c) => {
    for (const [x, y, turn] of list) {
      c.moveTo(x + Math.cos(turn) * 0.04 * size, y + Math.sin(turn) * 0.04 * size);
      c.ellipse(x, y, 0.04 * size, 0.023 * size, turn, 0, TAU);
    }
  }, rim * size);
}
/** Kinds of seaweed: a square in front, a belt, a ridge along the left slope, or none */
function riceBall(p: Pen, kit: Kit, rice: string, weed: number, seed: number, simple = false) {
  const { look, nori } = kit;
  const shade = deep(look, rice, 0.13);
  grains(p, rice, EDGE.map(([x, y, a], i) => [x + Math.sin(a) * ((i * 7) % 3) * 0.006, y - Math.cos(a) * ((i * 7) % 3) * 0.006, a + (((i * 5) % 7) - 3) * 0.16] as const));
  p.form(rice, outline, 0);
  p.clip(outline, () => {
    p.facet(shade, [0.1, -0.95], [0.26, -0.6], [0.3, -0.3], [0.2, 0.05], [0.7, 0.05], [0.7, -0.2]);
    if (simple) return;
    // Single grains
    p.stroke(deep(look, rice, 0.3), 0.012, (c) => {
      for (let k = 0; k < 38; k++) {
        const y = -0.84 + ((k * 0.618 + seed) % 1) * 0.82;
        const wide = mix(0.08, 0.56, (y + 0.84) / 0.82);
        const x = (((k * 0.367 + seed * 3) % 1) * 2 - 1) * wide;
        const a = ((k * 5) % 9) * 0.35;
        c.moveTo(...polar(0.028, a + 0.4, x, y));
        c.ellipse(x, y, 0.036, 0.02, a, 0.3, 2.9);
      }
    });
  });
  const strip: Trace | null = weed === 0
    ? (c) => c.roundRect(-0.25, -0.44, 0.5, 0.46, [0.03, 0.03, 0, 0])
    : weed === 1
      ? (c) => {
          c.moveTo(-0.8, -0.2);
          c.quadraticCurveTo(0, -0.1, 0.8, -0.2);
          c.lineTo(0.8, -0.45);
          c.quadraticCurveTo(0, -0.36, -0.8, -0.45);
          c.closePath();
        }
      : weed === 2
        ? (c) => {
            c.moveTo(-0.1, -1.1);
            c.lineTo(-0.8, 0.05);
            c.lineTo(-0.36, 0.05);
            c.lineTo(0.06, -0.72);
            c.quadraticCurveTo(0.08, -0.9, 0.0, -1.0);
            c.closePath();
          }
        : null;
  if (!strip) return;
  p.clip((c) => {
    // A little wider than the rice, so that the edge is covered
    c.moveTo(-0.5, 0.014);
    c.lineTo(0.5, 0.014);
    c.quadraticCurveTo(0.7, 0.01, 0.61, -0.15);
    c.lineTo(0.175, -0.84);
    c.quadraticCurveTo(0, -1.06, -0.175, -0.84);
    c.lineTo(-0.61, -0.15);
    c.quadraticCurveTo(-0.7, 0.01, -0.5, 0.014);
  }, () => {
    p.form(nori, strip, 0.016);
    p.clip(strip, () => p.stroke(light(look, nori, 0.16), 0.012, (c) => {
      for (let k = 0; k < 26; k++) {
        const [x, y] = [-0.6 + ((k * 0.618 + seed) % 1) * 1.2, -0.95 + ((k * 0.367) % 1) * 0.95];
        c.moveTo(x, y);
        c.lineTo(x + 0.05 + (k % 3) * 0.02, y + 0.012);
      }
    }));
  });
}

// ── Climbers. They are 0.27 units tall ─────────

const TALL = 0.27;
interface Scene {
  p: Pen;
  kit: Kit;
  /** Size of the mountain, so that people stay the same */
  size: number;
  wears: readonly Wear[];
  shown: readonly boolean[];
}
type Extra = Extras & { pack?: boolean };
function climber({ p, kit, size, wears, shown }: Scene, who: number, [x, y]: Dot, pose: Pose, extra: Extra = {}, turn = 0, mirror = false, always = false) {
  if (!shown[who] && !always) return;
  const wear = wears[who];
  const { look } = kit;
  const bag = distinct(wear.top, [kit.coats[(who + 1) % kit.coats.length], kit.egg, look.pale], 90);
  p.at(x, y, TALL / size, (q) => drawPerson(q, wear, { mood: 'smile', ...pose }, {
    back: extra.pack === false ? undefined : (b) => {
      b.box(bag, -0.17, 0.02, 0.17, 0.28, 0.05);
      b.box(light(look, bag, 0.4), -0.18, -0.06, 0.18, 0.09, 0.04);
    },
    head: (h) => {
      // Goggles on the forehead
      if (wear.hat === 'helmet') h.limb(look.ink, [[-0.4, -0.62], [0.8, -0.62]], [0.2, 0.2], 0.05);
    },
    ...extra,
  }), turn, mirror, 0.05);
}
const axe = (kit: Kit, turn = 0) => (p: Pen) => p.at(0, 0, 1, (q) => {
  q.line(kit.ink, 0.05, [-0.02, 0.1], [0.05, -0.2]);
  q.line(kit.wood, 0.028, [-0.02, 0.1], [0.05, -0.2]);
  q.curve(kit.ink, 0.045, [[-0.05, -0.2], [0.05, -0.22], [0.14, -0.15]]);
}, turn);
/** Going up a slope to the right */
const CLIMB: Pose = { hip: [-0.1, -0.42], neck: [0.0, -0.73], hands: [[0.1, -0.52], [0.21, -0.78]], feet: [[-0.1, 0.06], [0.08, -0.16]], legs: [-1, -1], arms: [1, 1], face: 1 };
const JOY: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.22, -1.04], [0.22, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' };
const fish = (p: Pen, kit: Kit, color: string) => {
  p.poly(color, [[-0.045, 0], [-0.12, -0.055], [-0.105, 0], [-0.12, 0.055]], 0.008);
  p.form(color, (c) => {
    c.moveTo(-0.07, 0);
    c.quadraticCurveTo(0.02, -0.095, 0.12, 0);
    c.quadraticCurveTo(0.02, 0.095, -0.07, 0);
  }, 0.008);
  p.disc(kit.ink, 0.068, -0.012, 0.012);
  p.arc(kit.ink, 0.008, 0.035, 0, 0.035, -0.8, 0.8);
};

type Story = (scene: Scene, n: number) => void;
const STORIES: readonly { weed: number; behind?: Story; tell: Story }[] = [
  { // A flag on the top
    weed: 0,
    tell: (scene, n) => {
      const { p, kit } = scene;
      const cloth = kit.coats[wrap(n, kit.coats.length)];
      p.line(kit.ink, 0.034, [0.07, -0.9], [0.07, -1.36]);
      p.line(kit.wood, 0.018, [0.07, -0.9], [0.07, -1.36]);
      p.form(cloth, (c) => {
        c.moveTo(0.08, -1.36);
        c.bezierCurveTo(0.2, -1.42, 0.28, -1.28, 0.44, -1.36);
        c.lineTo(0.42, -1.12);
        c.bezierCurveTo(0.28, -1.06, 0.2, -1.18, 0.08, -1.12);
        c.closePath();
      }, 0.014);
      p.at(0.25, -1.24, 0.95, (q) => fish(q, kit, distinct(cloth, [kit.look.pale, kit.ink], 90)), -0.05);
      climber(scene, 0, [-0.05, -0.92], { ...JOY, hands: [[-0.24, -1.0], [0.36, -0.86]], arms: [1, 1] }, {}, 0, false, true);
      climber(scene, 1, slope(1, 0.36), CLIMB, { held: [null, axe(kit)] }, 0, true);
      climber(scene, 2, slope(-1, 0.72), CLIMB, { held: [null, axe(kit)] });
    },
  },
  { // On the rope along the seaweed
    weed: 2,
    tell: (scene) => {
      const { p, kit } = scene;
      const spots = [0.86, 0.5, 0.12].map((t) => slope(-1, t));
      const waist = ([x, y]: Dot): Dot => [x - 0.03, y - 0.13];
      for (const k of [0, 1]) {
        const [a, b] = [waist(spots[k]), waist(spots[k + 1])];
        const rope: Dot[] = [a, [mix(a[0], b[0], 0.5) - 0.0, mix(a[1], b[1], 0.5) + 0.05], b];
        p.curve(kit.ink, 0.03, rope);
        p.curve(kit.egg, 0.018, rope);
      }
      spots.forEach((spot, k) => climber(scene, k, spot, CLIMB, { held: [null, axe(kit)] }, 0, false, k < 2));
    },
  },
  { // Camp beside the plum
    weed: 3,
    tell: (scene, n) => {
      const { p, kit } = scene;
      const { look, plum } = kit;
      p.ball(plum, 0.2, -0.42, 0.16, 0.15);
      p.curve(deep(look, plum, 0.4), 0.014, [[0.1, -0.5], [0.16, -0.44], [0.12, -0.36]]);
      p.curve(deep(look, plum, 0.4), 0.014, [[0.22, -0.55], [0.26, -0.46], [0.22, -0.4], [0.27, -0.33]]);
      p.disc(light(look, plum, 0.5), 0.13, -0.5, 0.03, 0.02, -0.5);
      const rice = lerpColor(look.pale, '#ffffff', 0.3);
      grains(p, rice, Array.from({ length: 15 }, (_, k) => [-0.46 + k * 0.066, -0.17 + Math.sin(k * 0.45) * -0.03, ((k * 5) % 5) * 0.4 - 0.8] as const));
      p.flat(rice, -0.44, -0.175, 0.9, 0.09, 0.04);
      const tent = distinct(rice, [kit.coats[wrap(n + 1, kit.coats.length)], kit.green], 90);
      p.poly(tent, [[-0.4, -0.18], [-0.24, -0.48], [-0.1, -0.18]], 0.018);
      p.poly(light(look, tent, 0.4), [[-0.24, -0.48], [-0.02, -0.4], [0.06, -0.18], [-0.1, -0.18]], 0.018);
      p.facet(kit.ink, [-0.31, -0.18], [-0.24, -0.4], [-0.18, -0.18]);
      if (scene.shown[1]) p.at(-0.25, -0.215, 0.034, (q) => drawHead(q, scene.wears[1], 0, 'sleep'), 0, false, 0.16);
      climber(scene, 0, [0.12, -0.185], { hip: [0, -0.12], neck: [0.02, -0.45], hands: [[0.2, -0.36], [0.17, -0.42]], feet: [[0.22, 0], [0.3, 0]], face: 1, legs: [-1, -1], mood: 'shut' }, { pack: false, held: [null, (q) => q.box(kit.egg, 0, -0.08, 0.1, 0.11, 0.02)] }, 0, false, true);
      // Tea on the fire
      p.disc(kit.egg, 0.33, -0.22, 0.03, 0.04);
      p.ball(kit.plum, 0.33, -0.19, 0.035, 0.018);
      p.curve(withAlpha(look.pale, 0.9), 0.02, [[0.33, -0.28], [0.36, -0.34], [0.32, -0.4]]);
    },
  },
  { // Down on skis through the sesame
    weed: 0,
    tell: (scene) => {
      const { p, kit } = scene;
      p.ctx.fillStyle = kit.sesame;
      p.ctx.beginPath();
      for (let k = 0; k < 46; k++) {
        const t = (k * 0.618) % 1;
        const [x, y] = slope(1, t);
        const inside = ((k * 0.367) % 1) ** 1.3 * (0.1 + t * 0.3);
        const [sx, sy, a] = [x - inside, y + inside * 0.1, k * 1.3];
        p.ctx.moveTo(...polar(0.026, a, sx, sy));
        p.ctx.quadraticCurveTo(...polar(0.022, a + 1.5, sx, sy), ...polar(0.018, a + Math.PI, sx, sy));
        p.ctx.quadraticCurveTo(...polar(0.022, a - 1.5, sx, sy), ...polar(0.026, a, sx, sy));
      }
      p.ctx.fill();
      const skier = (who: number, t: number, mood: Mood, always = false) => climber(scene, who, slope(1, t), {
        hip: [-0.12, -0.3], neck: [0.12, -0.52], hands: [[0.3, -0.36], [0.26, -0.42]], feet: [[-0.03, -0.02], [0.04, -0.02]], legs: [-1, -1], face: 1, nod: -0.4, mood,
      }, {
        pack: false,
        back: (b) => b.limb(kit.egg, [[-0.02, -0.05], [-0.2, -0.12], [-0.34, -0.06]], [0.035, 0.035, 0.02]),
        held: [null, (q) => q.line(kit.ink, 0.03, [0, 0], [-0.36, 0.1])],
      }, 0.8, false, always);
      const skis = (t: number) => {
        const [x, y] = slope(1, t);
        p.at(x, y, 0.27 / scene.size, (q) => q.limb(kit.plum, [[-0.42, 0.02], [0.32, 0.02], [0.46, -0.08]], [0.03, 0.035, 0.02], 0.05), 1.0);
      };
      skis(0.3);
      skier(0, 0.3, 'laugh', true);
      if (scene.shown[1]) skis(0.78);
      skier(1, 0.78, 'smile');
      // One is not that far yet
      climber(scene, 2, slope(-1, 0.42), { ...CLIMB, mood: 'puff' }, { held: [null, (q) => q.limb(kit.plum, [[-0.2, 0.2], [0.2, -0.3]], [0.03, 0.03])] });
    },
  },
  { // An avalanche
    weed: 1,
    tell: (scene) => {
      const { p, kit, shown } = scene;
      const { look } = kit;
      const rice = lerpColor(look.pale, '#ffffff', 0.4);
      const cloud: [number, number, number][] = [];
      for (let k = 0; k < 52; k++) {
        const t = ((k * 0.618) % 1) ** 0.8;
        const [x, y] = slope(1, t * 0.98);
        const out = ((k * 0.367) % 1) * (0.08 + t * 0.24);
        cloud.push([x + out * 0.95 - 0.02, y - out * 0.6, k * 1.7]);
      }
      for (const k of [0, 1, 2, 3]) grains(p, k % 2 ? rice : deep(look, rice, 0.07), cloud.filter((_, i) => i % 4 === k), 1.25);
      for (const [x, y, r] of [[0.42, -0.02, 0.1], [0.56, -0.06, 0.12], [0.7, -0.01, 0.09]] as const) p.ball(rice, x, y, r, r * 0.8);
      p.flat(rice, 0.36, -0.04, 0.4, 0.08, 0.03);
      for (const [k, [x, y]] of ([[0.3, -0.92], [0.42, -0.74], [0.54, -0.56]] as const).entries()) p.line(kit.ink, 0.014, [x, y], [x + 0.08 + k * 0.01, y + 0.13]);
      // Surfing on the largest grain
      const board = slope(1, 0.44);
      p.ball(rice, board[0] + 0.1, board[1] - 0.05, 0.13, 0.045, 0.75, 0.02);
      climber(scene, 0, [board[0] + 0.11, board[1] - 0.09], { hip: [-0.04, -0.36], neck: [0.02, -0.66], hands: [[-0.26, -0.8], [0.34, -0.72]], feet: [[-0.14, -0.1], [0.14, 0.1]], legs: [1, -1], arms: [1, 1], face: 1, mood: 'laugh' }, { pack: false }, 0.25, false, true);
      // Only a hand looks out
      if (shown[1]) {
        const { skin, top } = scene.wears[1];
        p.limb(top, [[0.58, -0.1], [0.59, -0.18]], [0.016, 0.014], 0.012);
        p.ball(skin, 0.59, -0.205, 0.02, 0.022, 0, 0.012);
      }
      climber(scene, 2, slope(-1, 0.2), { ...CLIMB, mood: 'open', face: 1 }, {});
    },
  },
  { // Chopsticks in the sky
    weed: 0,
    tell: (scene) => {
      const { p, kit } = scene;
      const [x, y] = [0.12, -1.13];
      for (const [k, [ex, ey]] of ([[1.22, -1.62], [1.3, -1.38]] as const).entries()) {
        p.limb(k ? kit.plum : lerpColor(kit.plum, kit.ink, 0.25), [[x + 0.0, y - 0.13 + k * 0.085], [ex, ey]], [0.016, 0.036], 0.014);
        const at = (t: number): Dot => between([x, y - 0.13 + k * 0.085], [ex, ey], t);
        p.line(kit.egg, 0.045, at(0.72), at(0.75));
        p.line(kit.egg, 0.05, at(0.8), at(0.82));
      }
      climber(scene, 0, [x - 0.02, y + 0.23], { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[-0.2, -1.0], [0.24, -0.94]], feet: [[-0.16, -0.04], [0.14, -0.1]], face: 1, mood: 'open', legs: [1, -1] }, {}, 0.12, false, true);
      for (const s of [-1, 1]) p.line(kit.ink, 0.012, [x + s * 0.1, y + 0.27], [x + s * 0.12, y + 0.33]);
      climber(scene, 1, [-0.13, -0.86], { ...JOY, hands: [[-0.16, -0.6], [0.3, -1.02]], arms: [1, 1], face: 1, mood: 'open' }, {}, -0.1);
      climber(scene, 2, slope(-1, 0.66), CLIMB, { held: [null, axe(kit)] });
    },
  },
  { // A cave with a filling
    weed: 1,
    tell: (scene) => {
      const { p, kit } = scene;
      const { look, salmon } = kit;
      const bite: Trace = (c) => traceSmooth(c, [[-0.18, -0.52], [-0.24, -0.66], [-0.1, -0.76], [0.04, -0.72], [0.18, -0.64], [0.2, -0.5], [0.06, -0.44]]);
      p.form(deep(look, look.pale, 0.24), bite);
      p.clip(bite, () => {
        p.blob(salmon, [[-0.16, -0.62], [0.0, -0.76], [0.16, -0.62], [0.12, -0.42], [-0.12, -0.42]], 0.012);
        for (const x of [-0.08, 0, 0.08]) p.curve(light(look, salmon, 0.5), 0.016, [[x - 0.03, -0.7], [x, -0.6], [x - 0.02, -0.48]]);
      });
      grains(p, lerpColor(look.pale, '#ffffff', 0.3), Array.from({ length: 7 }, (_, k) => [-0.2 + k * 0.065, -0.475 + Math.sin(k) * 0.012, k * 0.8] as const));
      const rope: Dot[] = [[0.14, -0.5], [0.2, -0.3], [0.17, -0.08], [0.24, 0.04]];
      p.curve(kit.ink, 0.03, rope);
      p.curve(kit.egg, 0.018, rope);
      climber(scene, 0, [-0.04, -0.4], { hip: [0, -0.3], neck: [0, -0.62], hands: [[-0.2, -0.38], [0.2, -0.86]], feet: [[-0.08, 0.02], [0.1, 0.04]], legs: [1, -1], arms: [1, -1], face: 0, mood: 'laugh' }, { pack: false, held: [null, (q) => {
        q.box(kit.egg, -0.05, -0.17, 0.1, 0.15, 0.03);
        q.line(kit.ink, 0.03, [0, 0], [0, -0.03]);
      }] }, 0, false, true);
      climber(scene, 1, [0.17, -0.06], { hip: [-0.1, -0.44], neck: [-0.06, -0.76], hands: [[0.08, -0.86], [0.06, -1.0]], feet: [[0.1, -0.14], [0.12, -0.3]], legs: [-1, -1], face: 1, mood: 'puff' }, {});
      climber(scene, 2, slope(-1, 0.02), { ...JOY, face: 0 }, {});
    },
  },
  { // Somebody lives here
    weed: 3,
    behind: ({ p, kit }) => {
      const { look, ink, nori } = kit;
      const fur = lerpColor(look.pale, '#ffffff', 0.4);
      p.at(0.4, -0.72, 1, (q) => {
        const spots = Array.from({ length: 20 }, (_, k) => [...polar(1, (k / 20) * TAU), 0] as const).map(([x, y], k) => [x * 0.25, y * 0.28, (k / 20) * TAU + 1.2] as const);
        for (const arm of [[[0.16, -0.02], [0.34, -0.16], [0.36, -0.36]], [[-0.18, 0.05], [-0.26, 0.2], [-0.24, 0.32]]] as const) q.limb(fur, arm, [0.075, 0.07, 0.075], 0.018);
        grains(q, fur, spots, 1.2);
        q.disc(fur, 0, 0, 0.25, 0.28);
        q.flat(nori, -0.15, -0.21, 0.3, 0.09, 0.03);
        for (const s of [-1, 1]) {
          q.disc(ink, s * 0.085, -0.06, 0.026, 0.034);
          q.disc(kit.plum, s * 0.15, 0.01, 0.034, 0.022);
        }
        q.arc(ink, 0.018, 0, -0.03, 0.06, 0.4, 2.74);
      });
    },
    tell: (scene) => {
      const { p, kit } = scene;
      p.ball(kit.plum, -0.04, -0.34, 0.13, 0.12);
      p.disc(light(kit.look, kit.plum, 0.5), -0.09, -0.4, 0.025, 0.016, -0.5);
      climber(scene, 0, [-0.05, -0.92], { hip: [0.0, -0.44], neck: [-0.06, -0.75], hands: [[-0.2, -1.0], [0.18, -0.98]], feet: [[-0.14, 0], [0.08, 0]], face: 1, mood: 'open', arms: [1, 1] }, {}, 0, false, true);
      climber(scene, 1, slope(-1, 0.5), { ...CLIMB, mood: 'puff' }, { held: [null, axe(kit)] });
      climber(scene, 2, [0.2, 0.0], { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.52], [0.14, -0.7]], feet: [[-0.07, 0], [0.08, 0]], face: -1, mood: 'smile' }, { held: [null, (q) => q.at(0, 0, 1, (m) => {
        m.box(kit.look.pale, -0.12, -0.1, 0.24, 0.16, 0.01);
        m.curve(kit.plum, 0.03, [[-0.08, -0.02], [-0.02, -0.06], [0.03, 0.0], [0.08, -0.05]]);
      })] });
    },
  },
];

// ── Lunch. Each thing stands on y = 0 and is about 0.36 wide ─────────

const LUNCH: readonly ((p: Pen, kit: Kit) => void)[] = [
  (p, { look, green }) => { // Broccoli, a forest
    p.limb(light(look, green, 0.45), [[0, 0.02], [0, -0.14]], [0.055, 0.045]);
    for (const s of [-1, 1]) p.limb(light(look, green, 0.45), [[0, -0.07], [s * 0.1, -0.16]], [0.03, 0.025]);
    for (const [x, y, r] of [[-0.12, -0.2, 0.085], [0.12, -0.2, 0.085], [-0.055, -0.29, 0.085], [0.06, -0.29, 0.085], [0, -0.19, 0.09]] as const) p.ball(green, x, y, r);
    for (const [x, y] of [[-0.12, -0.23], [0.02, -0.31], [0.1, -0.22], [-0.03, -0.2]] as const) p.disc(light(look, green, 0.3), x, y, 0.025, 0.018);
  },
  (p, { look, egg }) => { // Rolled omelette
    for (const x of [0.06, -0.1]) {
      p.box(egg, x - 0.1, -0.2, 0.2, 0.21, 0.06);
      p.stroke(deep(look, egg, 0.24), 0.016, (c) => {
        for (let i = 0; i <= 22; i++) c.lineTo(...polar(0.075 - i * 0.003, i * 0.55, x, -0.095));
      });
    }
  },
  (p, kit) => { // Sausage that became an octopus
    const { look, plum, ink } = kit;
    const skin = light(look, plum, 0.16);
    for (const x of [-0.11, -0.04, 0.04, 0.11]) p.limb(skin, [[x * 0.6, -0.1], [x, -0.03], [x * 1.4, 0.0]], [0.035, 0.03, 0.022]);
    p.form(skin, (c) => {
      c.moveTo(-0.1, -0.07);
      c.bezierCurveTo(-0.13, -0.36, 0.13, -0.36, 0.1, -0.07);
      c.closePath();
    });
    p.flat(skin, -0.09, -0.1, 0.18, 0.05);
    for (const s of [-1, 1]) p.disc(ink, s * 0.04, -0.18, 0.014, 0.018);
    p.arc(ink, 0.012, 0, -0.15, 0.022, 0.3, 2.84);
    p.disc(light(look, skin, 0.5), -0.05, -0.25, 0.02, 0.012, -0.5);
  },
  (p, { look, egg }) => { // Pickled radish
    for (const [x, turn] of [[-0.09, -0.25], [0.0, -0.05], [0.09, 0.2]] as const) p.at(x, 0, 1, (q) => {
      q.form(light(look, egg, 0.2), (c) => {
        c.moveTo(-0.1, 0.01);
        c.arc(0, 0.01, 0.13, Math.PI, 0);
        c.closePath();
      });
      q.arc(deep(look, egg, 0.12), 0.012, 0, 0.01, 0.09, Math.PI + 0.2, TAU - 0.2);
    }, turn);
  },
  (p, { look, green }) => { // Cucumber
    for (const [x, y] of [[-0.09, -0.09], [0.08, -0.1], [0.0, -0.07]] as const) {
      p.ball(green, x, y, 0.1);
      p.disc(light(look, green, 0.7), x, y, 0.08);
      for (let k = 0; k < 7; k++) p.disc(light(look, green, 0.25), ...polar(0.04, k * 0.9, x, y), 0.013, 0.007, k * 0.9);
    }
  },
  (p, kit) => { // Fried prawn
    const { look, egg, plum, wood } = kit;
    for (const a of [-0.5, 0.1]) p.at(0.12, -0.21, 1, (q) => q.poly(plum, [[0, 0], [0.13, -0.05], [0.1, 0.05]]), a);
    const crust = lerpColor(egg, wood, 0.4);
    p.blob(crust, [[-0.17, 0.0], [-0.2, -0.08], [-0.13, -0.12], [-0.08, -0.17], [0.0, -0.18], [0.06, -0.24], [0.14, -0.22], [0.15, -0.14], [0.09, -0.1], [0.05, -0.04], [-0.02, -0.03], [-0.08, 0.02]]);
    for (const [x, y] of [[-0.1, -0.07], [-0.02, -0.11], [0.07, -0.16]] as const) p.arc(deep(look, crust, 0.35), 0.013, x, y, 0.028, 0.6, 3.4);
  },
  (p, { look, wood }) => { // Lotus root
    const root = light(look, wood, 0.72);
    p.ball(root, 0, -0.13, 0.15);
    for (let k = 0; k < 7; k++) p.disc(deep(look, wood, 0.35), ...polar(0.088, k * 0.898, 0, -0.13), 0.024);
    p.disc(deep(look, wood, 0.35), 0, -0.13, 0.024);
  },
  (p, { look, plum }) => { // Tomatoes
    for (const x of [-0.09, 0.09]) {
      p.ball(plum, x, -0.09, 0.1, 0.095);
      p.disc(light(look, plum, 0.55), x - 0.04, -0.13, 0.022, 0.014, -0.5);
      for (let k = 0; k < 5; k++) p.limb(look.single ? look.ink : near(look, 130, 0.4), [[x, -0.18], polar(0.045, k * 1.257 + 0.3, x, -0.18)], [0.011, 0.005], 0);
    }
  },
];

// scheme-mode: semantic — rice keeps the lightest tone, foregrounds dye sky, coats and lunch
export const riceBallAlpinists: PatternGenerator = {
  name: 'rice-ball-alpinists',
  displayName: 'Rice Ball Alpinists',
  description:
    'Rice balls as mountains with climbers on them: they plant a flag on the top, rope up along the seaweed, camp beside a pickled plum and ski down through sesame, while an avalanche of grains comes and chopsticks appear in the sky.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const riceSize = getParam(options, paramDefs, 'riceSize');
    const climbers = getParam(options, paramDefs, 'climbers');
    const lunch = getParam(options, paramDefs, 'lunch');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.385, 96) * riceSize;
    const [slideX, slideY, firstStory, firstSky, firstFood] = rolls(forkRand(rand), 5);
    const peakAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const foodAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const base = brights[0];
    const hued = (hue: number, level: number) => (single ? toned(look, base, level) : near(look, hue, level));
    const kit: Kit = {
      look,
      ink: lerpColor(ink, base, 0.06),
      nori: single ? toned(look, base, 0.08) : lerpColor(ink, near(look, 150, 0.3), 0.32),
      plum: hued(4, 0.5),
      salmon: hued(16, 0.66),
      egg: hued(46, 0.76),
      green: hued(125, 0.46),
      wood: hued(28, 0.5),
      sesame: ink,
      coats: single ? [0.3, 0.55, 0.16].map((level) => toned(look, base, level)) : brights.map((color, i) => toned(look, color, [0.5, 0.58, 0.42][i % 3])),
      skins: look.skins,
    };
    const white = lerpColor(pale, '#ffffff', night ? 0.1 : 0.4);
    const rices = [white, white, lerpColor(white, kit.egg, 0.34), white, lerpColor(white, kit.plum, 0.2)];
    const skyLevel = night ? 0.3 : 0.62;
    const skies = single ? [skyLevel, skyLevel + 0.1].map((level) => toned(look, base, level)) : [hued(205, skyLevel), hued(275, skyLevel + 0.04), hued(165, skyLevel)];

    const [STEP, DOWN, FOOD] = [1.03, 1.4, 0.345];
    const offY = 0.62 + (slideY - 0.5) * 0.5;
    for (let row = Math.floor((-halfY - offY) / DOWN); offY + row * DOWN - 1.4 < halfY; row++) {
      const floor = offY + row * DOWN;
      if (floor + 0.5 < -halfY) continue;
      const offX = (slideX * 8 + row * 0.41) * STEP;
      const sky = skies[wrap(row + Math.floor(firstSky * 3), skies.length)];
      const mist = light(look, sky, night ? 0.24 : 0.5);
      const top = floor - DOWN + 0.33;
      pen.flat(sky, -halfX - 0.1, top, halfX * 2 + 0.2, DOWN + 0.2);
      // Printed dots get smaller towards the sky
      ctx.fillStyle = light(look, sky, night ? 0.1 : 0.24);
      ctx.beginPath();
      for (let k = 0; k < 9; k++) {
        const [y, r] = [floor - 0.86 + k * 0.075, 0.01 + k * 0.0026];
        for (let i = Math.floor((-halfX - offX) / 0.09) - 1; offX + (i + (k % 2) * 0.5) * 0.09 < halfX + 0.1; i++) {
          const x = offX + (i + (k % 2) * 0.5) * 0.09;
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, TAU);
        }
      }
      ctx.fill();
      const [first, last] = [Math.floor((-halfX - offX) / STEP) - 1, Math.ceil((halfX - offX) / STEP) + 1];
      // Clouds, the upper ones cover the foot of the lunch above
      const clouds = (y: number, color: string, wide: number, r: number, shift: number) => {
        pen.form(color, (c) => {
          for (let i = Math.floor((-halfX - offX) / wide) - 1; offX + i * wide < halfX + wide; i++) {
            const x = offX + (i + shift) * wide;
            const big = r * (0.72 + wrap(i * 7 + row, 5) * 0.09);
            c.moveTo(x + big, y);
            c.arc(x, y, big, 0, TAU);
            const low = r * (0.42 + wrap(i * 3 + row, 4) * 0.12);
            c.moveTo(x + wide * 0.4 + low, y + r * 0.6);
            c.arc(x + wide * 0.4, y + r * 0.6, low, 0, TAU);
          }
          c.rect(-halfX - 0.5, y, halfX * 2 + 1, r * 0.6);
        }, 0.018, deep(look, color, 0.4));
      };
      clouds(top + 0.02, mist, 0.27, 0.17, 0);
      for (let i = first; i <= last; i++) {
        const own = rolls(peakAt(row, i, 1), 4);
        const [x, y] = [offX + (i + 0.2 + own[0] * 0.5) * STEP, top + 0.36 + own[1] * 0.12];
        pen.form(mist, (c) => {
          for (const [dx, r] of [[-0.13, 0.05], [-0.04, 0.085], [0.06, 0.07], [0.14, 0.045]] as const) {
            c.moveTo(x + dx + r, y);
            c.arc(x + dx, y, r, Math.PI, TAU);
          }
          c.rect(x - 0.18, y - 0.004, 0.365, 0.012);
        }, 0.014, deep(look, mist, 0.4));
        pen.flat(mist, x - 0.17, y - 0.03, 0.34, 0.032, 0.01);
      }
      // Far mountains
      for (let i = first; i <= last; i++) {
        const own = rolls(peakAt(row, i, 2), 3);
        const x = offX + (i + 0.5 + (own[0] - 0.5) * 0.2) * STEP;
        if (Math.abs(x) > halfX + 0.5) continue;
        pen.at(x, floor - 0.08, 0.66 + own[1] * 0.12, (p) => riceBall(p, kit, lerpColor(rices[wrap(i + row, rices.length)], sky, 0.42), 3, own[2], true));
      }
      clouds(floor + 0.0, lerpColor(mist, white, night ? 0.1 : 0.5), 0.33, 0.16, 0.4);
      // Near mountains with their climbers
      const scenes: { scene: Scene; x: number; size: number; n: number; seed: number }[] = [];
      for (let i = first; i <= last; i++) {
        const own = rolls(peakAt(row, i, 0), 7);
        const x = offX + (i + (own[0] - 0.5) * 0.1) * STEP;
        if (Math.abs(x) > halfX + 1.5) continue;
        const size = 0.88 + own[1] * 0.14;
        const n = i * 3 + row * 4 + Math.floor(firstStory * 40);
        const wears = [0, 1, 2].map((k) => {
          const wear = wearOf(look, wearAt(row, i, k), rices[0], kit.coats);
          return { ...wear, legs: 'trousers' as const, sleeve: 0.95, hat: (['bobble', 'helmet', 'bobble'] as const)[wrap(k + n, 3)], style: wear.style === 6 ? 0 : wear.style, build: 1.12 };
        });
        scenes.push({ scene: { p: pen, kit, size, wears, shown: [0, 1, 2].map((k) => own[3 + k] < climbers) }, x, size, n, seed: own[2] });
      }
      const story = (n: number) => STORIES[wrap(n, STORIES.length)];
      const draw = (x: number, size: number, act: (p: Pen) => void) => pen.at(x, floor + 0.05, size, act);
      for (const { scene, x, size, n } of scenes) draw(x, size, (p) => story(n).behind?.({ ...scene, p }, n));
      for (const { x, size, n, seed } of scenes) draw(x, size, (p) => riceBall(p, kit, rices[wrap(n + 1, rices.length)], story(n).weed, seed));
      for (const { scene, x, size, n } of scenes) draw(x, size, (p) => story(n).tell({ ...scene, p }, n));

      // Lunch in front
      const leaf = (y: number, color: string, wide: number, high: number, shift: number) => pen.form(color, (c) => {
        c.moveTo(-halfX - 0.4, y + 0.7);
        for (let i = Math.floor((-halfX - offX) / wide) - 2; offX + i * wide < halfX + wide * 2; i++) {
          const x = offX + (i + shift) * wide;
          c.lineTo(x, y);
          c.quadraticCurveTo(x + wide * 0.18, y - high, x + wide * 0.5, y - high * (0.7 + wrap(i * 3, 4) * 0.12));
          c.quadraticCurveTo(x + wide * 0.82, y - high, x + wide, y);
        }
        c.lineTo(halfX + 0.4, y + 0.7);
        c.closePath();
      });
      leaf(floor + 0.12, light(look, kit.green, 0.28), 0.22, 0.1, 0.3);
      for (let i = Math.floor((-halfX - offX) / FOOD) - 1; offX + i * FOOD < halfX + FOOD; i++) {
        const own = rolls(foodAt(row, i), 4);
        const x = offX + (i + 0.5 + (own[0] - 0.5) * 0.16) * FOOD;
        const y = floor + 0.2 + own[1] * 0.03;
        if (own[2] > lunch) continue;
        pen.at(x, y, 0.96, (p) => LUNCH[wrap(i * 3 + row * 2 + Math.floor(firstFood * 24), LUNCH.length)](p, kit), (own[3] - 0.5) * 0.2, false, 0.016);
      }
      leaf(floor + 0.3, kit.green, 0.3, 0.075, 0);
    }
    ctx.restore();
  },
};
