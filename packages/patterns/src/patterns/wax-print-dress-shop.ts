import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dressSize', label: 'Dress Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'printScale', label: 'Print Scale', min: 0.75, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'customers', label: 'Customers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── Printed cotton: dark wax lines, and blocks of colour that never quite meet them ─────────

interface Print {
  base: string;
  dark: string;
  main: string;
  accent: string;
  pale: string;
  /** Which motif */
  motif: number;
  /** Distance of the motifs in figure units */
  step: number;
  /** Small filling between the motifs */
  filling: number;
}

/** One motif reaches from -1 to 1. Blocks slip a little to the side of the lines, as on real cloth. */
class Stamp {
  constructor(
    readonly ctx: Ctx,
    readonly print: Print,
    readonly pixel: number,
  ) {}
  block(color: string, trace: (c: Ctx) => void) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(0.09, 0.08);
    ctx.fillStyle = color;
    ctx.beginPath();
    trace(ctx);
    ctx.fill();
    ctx.restore();
  }
  wax(width: number, trace: (c: Ctx) => void, color = this.print.dark) {
    const { ctx } = this;
    // Fine lines inside a motif would only make a tiny one muddy
    if (width < (this.pixel < 5.2 ? 0.085 : 0.07) && this.pixel < 7) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  /** Block and line of the same shape */
  both(color: string, trace: (c: Ctx) => void, width = 0.09) {
    this.block(color, trace);
    this.wax(width, trace);
  }
  dots(color: string, r: number, spots: readonly Dot[]) {
    const { ctx } = this;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const [x, y] of spots) {
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
    ctx.fill();
  }
}

const petal = (c: Ctx, a: number, from: number, to: number, wide: number) => {
  const [x0, y0] = polar(from, a);
  const [x1, y1] = polar(to, a);
  const [mx, my] = polar(mix(from, to, 0.6), a);
  const [sx, sy] = [-Math.sin(a) * wide, Math.cos(a) * wide];
  c.moveTo(x0, y0);
  c.quadraticCurveTo(mx + sx, my + sy, x1, y1);
  c.quadraticCurveTo(mx - sx, my - sy, x0, y0);
};
const ringOf = (count: number, r: number, turn = 0) => Array.from({ length: count }, (_, i): Dot => polar(r, turn + (i / count) * TAU));

const MOTIFS: readonly ((s: Stamp) => void)[] = [
  (s) => { // Bird with a tail like a fan
    const { main, accent, pale, dark } = s.print;
    for (const [color, turns] of [[pale, [2.5, 3.2]], [accent, [2.85, 3.55]]] as const) s.both(color, (c) => {
      for (const a of turns) petal(c, a, 0.2, 1.05, 0.2);
    });
    s.both(main, (c) => traceSmooth(c, [[-0.3, 0], [0, -0.3], [0.45, -0.42], [0.72, -0.62], [0.94, -0.44], [0.7, -0.1], [0.3, 0.32], [-0.1, 0.28]]));
    s.both(accent, (c) => {
      c.moveTo(0.92, -0.56);
      c.lineTo(1.16, -0.4);
      c.lineTo(0.9, -0.38);
      c.closePath();
    }, 0.06);
    s.both(pale, (c) => traceSmooth(c, [[0.2, -0.16], [-0.16, -0.6], [-0.5, -0.98], [-0.62, -0.5], [-0.3, 0]]));
    s.wax(0.06, (c) => {
      for (const [x, y] of [[-0.46, -0.72], [-0.44, -0.46], [-0.3, -0.24]]) {
        c.moveTo(x - 0.06, y);
        c.lineTo(0.02, -0.16);
      }
    });
    s.dots(dark, 0.075, [[0.76, -0.44]]);
  },
  (s) => { // Folding fan
    const { main, accent, pale } = s.print;
    const [from, to] = [Math.PI * 1.08, Math.PI * 1.92];
    s.block(main, (c) => {
      c.moveTo(0, 0.62);
      c.arc(0, 0.62, 1.34, from, to);
      c.closePath();
    });
    for (const odd of [0, 1]) s.both(odd ? accent : pale, (c) => {
      for (let i = odd; i < 7; i += 2) {
        const a = mix(from, to, (i + 0.5) / 7);
        const [x, y] = polar(1.26, a, 0, 0.62);
        c.moveTo(...polar(0.2, a - 1.6, x, y));
        c.arc(x, y, 0.2, a - 1.6, a + 1.6);
      }
    }, 0.07);
    s.wax(0.08, (c) => {
      for (let i = 0; i <= 7; i++) {
        c.moveTo(0, 0.62);
        c.lineTo(...polar(1.26, mix(from, to, i / 7), 0, 0.62));
      }
      c.moveTo(...polar(0.62, from, 0, 0.62));
      c.arc(0, 0.62, 0.62, from, to);
    });
    s.dots(accent, 0.11, [[0, 0.64]]);
  },
  (s) => { // Fish with large scales
    const { main, accent, pale, dark } = s.print;
    s.both(accent, (c) => traceSmooth(c, [[-0.5, 0], [-1.05, -0.5], [-0.88, 0], [-1.05, 0.5]]));
    s.both(accent, (c) => traceSmooth(c, [[-0.24, -0.4], [0.1, -0.82], [0.4, -0.42]]), 0.07);
    s.both(main, (c) => {
      c.moveTo(1, 0.04);
      c.quadraticCurveTo(0.2, -0.92, -0.62, 0);
      c.quadraticCurveTo(0.2, 0.92, 1, 0.04);
    });
    s.wax(0.065, (c) => {
      for (const [x, n] of [[0.24, 3], [-0.02, 2], [-0.26, 1]]) for (let k = 0; k < n; k++) {
        const y = (k - (n - 1) / 2) * 0.26;
        c.moveTo(x, y - 0.13);
        c.arc(x, y, 0.13, -Math.PI / 2, Math.PI / 2, true);
      }
      c.moveTo(0.46, -0.34);
      c.quadraticCurveTo(0.3, 0, 0.46, 0.38);
    });
    s.dots(pale, 0.13, [[0.64, -0.08]]);
    s.dots(dark, 0.065, [[0.66, -0.07]]);
  },
  (s) => { // Sun
    const { main, accent, pale } = s.print;
    for (const odd of [0, 1]) s.both(odd ? accent : pale, (c) => {
      for (let i = odd; i < 12; i += 2) petal(c, (i / 12) * TAU, 0.5, odd ? 1.04 : 0.88, 0.16);
    }, 0.065);
    s.both(main, (c) => c.arc(0, 0, 0.48, 0, TAU));
    s.wax(0.06, (c) => {
      c.moveTo(0.28, 0);
      c.arc(0, 0, 0.28, 0, TAU);
    });
    s.dots(pale, 0.1, [[0, 0]]);
  },
  (s) => { // Umbrella
    const { main, accent, pale } = s.print;
    s.wax(0.11, (c) => {
      c.moveTo(0, -0.7);
      c.lineTo(0, 0.66);
      c.arc(0.17, 0.66, 0.17, Math.PI, 0.1, true);
    });
    s.both(main, (c) => {
      c.moveTo(-0.96, 0.12);
      c.bezierCurveTo(-0.9, -1.04, 0.9, -1.04, 0.96, 0.12);
      for (const x of [0.64, 0, -0.64]) c.quadraticCurveTo(x, -0.16, x - 0.32, 0.12);
      c.closePath();
    });
    s.block(accent, (c) => {
      c.moveTo(0, -0.74);
      c.bezierCurveTo(-0.5, -0.4, -0.3, 0, -0.32, 0.1);
      c.quadraticCurveTo(0, -0.16, 0.32, 0.1);
      c.bezierCurveTo(0.3, 0, 0.5, -0.4, 0, -0.74);
    });
    s.wax(0.07, (c) => {
      for (const x of [-0.32, 0.32]) {
        c.moveTo(0, -0.74);
        c.quadraticCurveTo(x * 1.3, -0.4, x, 0.1);
      }
    });
    s.dots(pale, 0.09, [[-0.62, -0.2], [0.62, -0.2], [0, -0.36]]);
  },
  (s) => { // Snail shell
    const { main, accent, pale } = s.print;
    s.both(main, (c) => c.arc(0, 0, 0.9, 0, TAU));
    s.block(accent, (c) => c.arc(0.08, 0.06, 0.56, 0, TAU));
    s.block(pale, (c) => c.arc(0.12, 0.04, 0.26, 0, TAU));
    s.wax(0.11, (c) => {
      for (let i = 0; i <= 44; i++) c.lineTo(...polar(0.06 + i * 0.019, i * 0.36));
    });
    s.dots(pale, 0.05, ringOf(12, 0.76, 0.2));
  },
  (s) => { // Long leaf
    const { main, accent, dark, pale } = s.print;
    for (const odd of [0, 1]) s.both(odd ? accent : main, (c) => {
      for (const side of [-1, 1]) for (let k = odd; k < 5; k += 2) {
        const y = 0.66 - k * 0.36;
        const long = 0.72 - Math.abs(k - 1.5) * 0.13;
        c.moveTo(0, y);
        c.quadraticCurveTo(side * long * 0.4, y - 0.5, side * long, y - 0.46);
        c.quadraticCurveTo(side * long * 0.8, y - 0.04, 0, y);
      }
    }, 0.065);
    s.wax(0.1, (c) => {
      c.moveTo(0, 1);
      c.lineTo(0, -0.94);
    }, dark);
    s.dots(pale, 0.055, [[0, 0.5], [0, 0.14], [0, -0.22], [0, -0.58]]);
  },
  (s) => { // Five petals
    const { main, accent, pale } = s.print;
    const turns = ringOf(5, 1, -1.57).map(([x, y]) => Math.atan2(y, x));
    s.both(main, (c) => {
      for (const a of turns) {
        c.moveTo(...polar(1, a));
        c.ellipse(...polar(0.56, a), 0.44, 0.35, a, 0, TAU);
      }
    }, 0.08);
    s.wax(0.05, (c) => {
      for (const a of turns) for (const d of [-0.22, 0, 0.22]) {
        c.moveTo(...polar(0.3, a + d));
        c.lineTo(...polar(0.72, a + d * 0.8));
      }
    }, accent);
    s.both(accent, (c) => c.arc(0, 0, 0.23, 0, TAU), 0.06);
    s.dots(pale, 0.05, ringOf(5, 0.12));
  },
  (s) => { // Rings and pearls
    const { main, accent, pale } = s.print;
    s.both(main, (c) => c.arc(0, 0, 0.92, 0, TAU));
    s.both(pale, (c) => c.arc(0, 0, 0.62, 0, TAU), 0.06);
    s.both(accent, (c) => c.arc(0, 0, 0.34, 0, TAU), 0.06);
    s.dots(s.print.dark, 0.075, ringOf(14, 0.77));
    s.dots(accent, 0.06, ringOf(10, 0.48));
    s.dots(pale, 0.1, [[0, 0]]);
  },
  (s) => { // Pineapple
    const { main, accent, pale } = s.print;
    s.both(accent, (c) => {
      for (const a of [-2.3, -1.95, -1.57, -1.2, -0.85]) {
        const [x, y] = polar(0.8, a, 0, -0.2);
        c.moveTo(-0.1, -0.24);
        c.quadraticCurveTo(x - 0.1, y + 0.3, x, y);
        c.quadraticCurveTo(x + 0.16, y + 0.3, 0.1, -0.24);
        c.closePath();
      }
    }, 0.06);
    s.both(main, (c) => c.ellipse(0, 0.32, 0.46, 0.62, 0, 0, TAU));
    s.wax(0.05, (c) => {
      for (const d of [-0.36, -0.08, 0.2]) {
        c.moveTo(-0.36, 0.3 + d);
        c.lineTo(0.3, 0.76 + d * 0.8);
        c.moveTo(0.36, 0.3 + d);
        c.lineTo(-0.3, 0.76 + d * 0.8);
      }
    });
    s.dots(pale, 0.055, [[0, 0.02], [-0.2, 0.26], [0.2, 0.26], [0, 0.44], [-0.18, 0.64], [0.18, 0.64]]);
  },
  (s) => { // Butterfly
    const { main, accent, pale } = s.print;
    const pair = (trace: (c: Ctx, side: number) => void) => (c: Ctx) => [-1, 1].forEach((side) => trace(c, side));
    s.both(main, pair((c, side) => traceSmooth(c, [[side * 0.06, -0.06], [side * 0.44, -0.76], [side * 1, -0.74], [side * 0.86, -0.06]])));
    s.both(accent, pair((c, side) => traceSmooth(c, [[side * 0.06, 0.04], [side * 0.72, 0.1], [side * 0.66, 0.74], [side * 0.24, 0.6]])));
    s.dots(pale, 0.14, [[-0.66, -0.44], [0.66, -0.44]]);
    s.dots(pale, 0.08, [[-0.44, 0.38], [0.44, 0.38]]);
    s.wax(0.05, pair((c, side) => {
      c.moveTo(side * 0.04, -0.4);
      c.quadraticCurveTo(side * 0.12, -0.8, side * 0.3, -0.92);
    }));
    s.wax(0.16, (c) => {
      c.moveTo(0, -0.36);
      c.lineTo(0, 0.5);
    });
  },
  (s) => { // Teapot
    const { main, accent, pale } = s.print;
    s.wax(0.13, (c) => c.arc(0.66, 0.1, 0.27, -1.4, 1.5));
    s.both(accent, (c) => traceSmooth(c, [[-0.5, 0.34], [-0.86, 0], [-1.02, -0.36], [-0.82, -0.36], [-0.62, -0.06], [-0.4, 0]]), 0.07);
    s.both(main, (c) => c.ellipse(0, 0.16, 0.62, 0.54, 0, 0, TAU));
    s.both(accent, (c) => c.ellipse(0, -0.36, 0.34, 0.12, 0, 0, TAU), 0.06);
    s.both(pale, (c) => c.arc(0, -0.58, 0.11, 0, TAU), 0.06);
    s.both(pale, (c) => c.arc(0, 0.18, 0.22, 0, TAU), 0.05);
    s.wax(0.05, (c) => {
      for (const [x, y] of ringOf(8, 0.36)) {
        c.moveTo(x * 0.82, 0.18 + y * 0.82);
        c.lineTo(x, 0.18 + y);
      }
    });
  },
  (s) => { // Comb with a carved handle
    const { main, accent, pale } = s.print;
    s.both(main, (c) => traceSmooth(c, [[-0.56, 0], [-0.62, -0.5], [-0.26, -0.96], [0.26, -0.96], [0.62, -0.5], [0.56, 0]]));
    s.both(accent, (c) => c.arc(0, -0.5, 0.24, 0, TAU), 0.06);
    s.dots(pale, 0.08, [[0, -0.5], [-0.38, -0.24], [0.38, -0.24]]);
    s.wax(0.12, (c) => {
      for (let i = 0; i < 6; i++) {
        c.moveTo(-0.48 + i * 0.192, 0.04);
        c.lineTo(-0.5 + i * 0.2, 0.9);
      }
    });
  },
  (s) => { // Drum
    const { main, accent, pale } = s.print;
    s.both(main, (c) => {
      c.moveTo(-0.6, -0.66);
      c.quadraticCurveTo(-0.06, 0, -0.54, 0.7);
      c.quadraticCurveTo(0, 0.9, 0.54, 0.7);
      c.quadraticCurveTo(0.06, 0, 0.6, -0.66);
      c.closePath();
    });
    s.both(pale, (c) => c.ellipse(0, -0.66, 0.6, 0.2, 0, 0, TAU), 0.07);
    s.wax(0.055, (c) => {
      for (let i = 0; i < 5; i++) {
        c.moveTo(-0.44 + i * 0.22, -0.5);
        c.lineTo(-0.16 + i * 0.08, 0.02);
        c.lineTo(-0.4 + i * 0.2, 0.72);
      }
    });
    s.both(accent, (c) => c.ellipse(0, 0.02, 0.27, 0.09, 0, 0, TAU), 0.05);
  },
];

type Trace = (c: Ctx) => void;
type Box = readonly [number, number, number, number];

/** Cloth inside an outline. `box` holds the outline, (cx, cy) is where one motif sits. */
function fabric(pen: Pen, print: Print, trace: Trace, [x0, y0, x1, y1]: Box, cx: number, cy: number, turn = 0) {
  const { ctx } = pen;
  const { base, dark, pale, accent, motif, step, filling } = print;
  pen.form(base, trace);
  ctx.save();
  ctx.beginPath();
  trace(ctx);
  ctx.clip();
  ctx.translate(cx, cy);
  if (turn) ctx.rotate(turn);
  const r = turn ? Math.hypot(x1 - x0, y1 - y0) * 0.75 : 0;
  const [left, right, high, low] = turn ? [-r, r, -r, r] : [x0 - cx, x1 - cx, y0 - cy, y1 - cy];
  const tall = step * 0.9;
  // Only what lies in the picture and near the outline is printed
  const { a: ma, b: mb, c: mc, d: md, e: me, f: mf } = ctx.getTransform();
  const grow = Math.hypot(ma, mb);
  const seen = (x: number, y: number, r0: number) => {
    if (x + r0 < left || x - r0 > right || y + r0 < high || y - r0 > low) return false;
    const [px, py, pr] = [ma * x + mc * y + me, mb * x + md * y + mf, r0 * grow];
    return px + pr > 0 && px - pr < ctx.canvas.width && py + pr > 0 && py - pr < ctx.canvas.height;
  };
  const fine = pen.pixel * step > 26;
  if (fine) {
    // Cracks in the wax: thin pale veins, the same on every piece of this cloth
    ctx.strokeStyle = lerpColor(base, pale, 0.42);
    ctx.lineWidth = Math.max(0.0035, 0.5 / pen.pixel);
    ctx.beginPath();
    for (let j = Math.floor(high / 0.12) - 1; j * 0.12 < low + 0.12; j++) for (let i = Math.floor(left / 0.12) - 1; i * 0.12 < right + 0.12; i++) {
      const k = wrap(i * 7 + j * 13 + motif, 11);
      const [x, y] = [i * 0.12 + k * 0.008, j * 0.12 + wrap(k * 5, 11) * 0.008];
      if (!seen(x, y, 0.085)) continue;
      const a = k * 0.9;
      ctx.moveTo(x, y);
      ctx.lineTo(...polar(0.04, a, x, y));
      ctx.lineTo(...polar(0.085, a + 0.5, x, y));
      ctx.moveTo(...polar(0.04, a, x, y));
      ctx.lineTo(...polar(0.075, a - 0.7, x, y));
    }
    ctx.stroke();
  }
  for (let j = Math.floor(high / tall) - 1; j * tall < low + tall; j++) for (let i = Math.floor(left / step) - 1; i * step < right + step; i++) {
    const [x, y] = [(i + wrap(j, 2) * 0.5) * step, j * tall];
    // The filling: rings of dots, sprays or small strokes
    const [fx, fy] = [x + step * 0.5, y + tall * 0.06];
    if (pen.pixel * step > 14 && seen(fx, fy, step * 0.14)) {
      ctx.fillStyle = filling % 2 ? accent : pale;
      ctx.beginPath();
      const spots: readonly Dot[] = filling === 0 ? ringOf(6, step * 0.09) : filling === 1 ? [[0, -step * 0.09], [step * 0.08, step * 0.05], [-step * 0.08, step * 0.05]] : ringOf(4, step * 0.1, 0.785);
      for (const [dx, dy] of spots) {
        ctx.moveTo(fx + dx + step * 0.032, fy + dy);
        ctx.arc(fx + dx, fy + dy, step * 0.032, 0, TAU);
      }
      ctx.fill();
      ctx.fillStyle = dark;
      ctx.beginPath();
      ctx.arc(fx, fy, step * 0.03, 0, TAU);
      ctx.fill();
    }
    const size = step * 0.42;
    if (!seen(x, y, size * 1.2)) continue;
    ctx.save();
    ctx.translate(x, y);
    if (motif === 6 || motif === 12) ctx.rotate(wrap(i + j, 2) ? 0.5 : -0.5);
    else if (motif === 3 || motif === 7) ctx.rotate(wrap(i * 3 + j, 5) * 0.3);
    ctx.scale(wrap(i + j, 2) && motif !== 4 ? -size : size, size);
    MOTIFS[motif](new Stamp(ctx, print, pen.pixel * size));
    ctx.restore();
  }
  ctx.restore();
}

interface Kit {
  look: Look;
  line: string;
  wood: string;
  gold: string;
  red: string;
  wall: string;
  prints: readonly Print[];
}

const shadeOf = (look: Look) => withAlpha(look.ink, look.night ? 0.3 : 0.2);

// ── Elegant people, one unit tall, seen from the front ─────────

type Cut = 'mermaid' | 'tent' | 'column' | 'kaftan' | 'tiers' | 'shirt' | 'robe' | 'frock';
type Sleeve = 'wing' | 'trumpet' | 'puff' | 'none' | 'long';

interface Figure {
  cut: Cut;
  sleeve: Sleeve;
  print: Print;
  /** Cloth on the head: 0 none, 1 a wide fan, 2 a high knot, 3 a bow, 4 a small round cap, 5 a turban */
  wrap: number;
  skin: string;
  hair: string;
  style: number;
  hands: readonly [Dot, Dot];
  mood?: Mood;
  face?: -1 | 0 | 1;
  nod?: number;
  build?: number;
  held?: Extras['held'];
  /** Something in front of the chest */
  chest?: (pen: Pen) => void;
}

/** Right half of a dress from the neck to the hem */
const HALVES: Record<Cut, readonly Dot[]> = {
  mermaid: [[0.05, -0.8], [0.082, -0.75], [0.056, -0.61], [0.098, -0.46], [0.076, -0.27], [0.1, -0.17], [0.23, -0.02]],
  tent: [[0.05, -0.8], [0.086, -0.75], [0.09, -0.62], [0.16, -0.36], [0.27, -0.09]],
  column: [[0.05, -0.8], [0.084, -0.75], [0.056, -0.61], [0.092, -0.46], [0.084, -0.26], [0.075, -0.05]],
  kaftan: [[0.05, -0.8], [0.09, -0.76], [0.1, -0.5], [0.12, -0.3], [0.14, -0.05]],
  tiers: [[0.05, -0.8], [0.08, -0.74], [0.056, -0.61], [0.11, -0.44], [0.14, -0.42], [0.19, -0.23], [0.22, -0.21], [0.29, -0.03]],
  shirt: [[0.05, -0.81], [0.1, -0.77], [0.096, -0.6], [0.108, -0.34]],
  robe: [[0.05, -0.81], [0.12, -0.77], [0.25, -0.56], [0.27, -0.24], [0.2, -0.2]],
  frock: [[0.05, -0.8], [0.084, -0.75], [0.07, -0.6], [0.16, -0.38], [0.2, -0.28]],
};

function headWrap(pen: Pen, kind: number, print: Print) {
  const { look } = pen;
  const cloth = (trace: Trace, box: Box, x: number, y: number) => fabric(pen, { ...print, step: print.step * 8.5 }, trace, box, x, y);
  const pleat = (points: readonly Dot[]) => pen.curve(shadeOf(look), 0.07, points);
  if (kind === 1) {
    cloth((c) => traceSmooth(c, [[-0.94, -0.3], [-1.7, -0.9], [-1.5, -1.9], [-0.5, -2.3], [0.7, -2.36], [1.7, -1.8], [1.74, -0.9], [0.94, -0.3], [0, -0.62]]), [-1.8, -2.4, 1.8, -0.2], 0.2, -1.4);
    for (const x of [-1.1, -0.5, 0.1, 0.7, 1.2]) pleat([[x * 0.5, -0.66], [x * 0.9, -1.3], [x * 1.1, -2.0 + Math.abs(x) * 0.3]]);
  } else if (kind === 2) {
    pen.at(0.2, -1.95, 1, (p) => fabric(p, { ...print, step: print.step * 8.5 }, (c) => traceSmooth(c, [[-0.5, 0.4], [-0.62, -0.1], [-0.2, -0.5], [0.34, -0.44], [0.62, 0], [0.4, 0.44]]), [-0.7, -0.6, 0.7, 0.5], 0, 0));
    cloth((c) => traceSmooth(c, [[-1.0, -0.26], [-1.12, -0.96], [-0.5, -1.6], [0.5, -1.64], [1.12, -1.02], [1.0, -0.28], [0, -0.6]]), [-1.2, -1.8, 1.2, -0.2], -0.3, -1.1);
    for (const k of [0, 1, 2]) pleat([[-0.94, -0.5 - k * 0.3], [0, -0.84 - k * 0.26], [0.96, -0.54 - k * 0.3]]);
  } else if (kind === 3) {
    for (const s of [-1, 1]) cloth((c) => traceSmooth(c, [[s * 0.1, -1.3], [s * 0.8, -1.95], [s * 1.6, -1.8], [s * 1.5, -1.1], [s * 0.7, -0.94]]), [-1.7, -2, 1.7, -0.8], s * 0.9, -1.4);
    cloth((c) => traceSmooth(c, [[-1.0, -0.26], [-1.06, -0.9], [-0.44, -1.34], [0.44, -1.34], [1.06, -0.9], [1.0, -0.28], [0, -0.6]]), [-1.2, -1.5, 1.2, -0.2], -0.4, -0.9);
    pen.ball(print.main, 0, -1.28, 0.26, 0.24);
  } else if (kind === 4) {
    cloth((c) => {
      c.moveTo(-0.92, -0.44);
      c.lineTo(-0.82, -1.2);
      c.quadraticCurveTo(0, -1.4, 0.82, -1.2);
      c.lineTo(0.92, -0.44);
      c.quadraticCurveTo(0, -0.68, -0.92, -0.44);
      c.closePath();
    }, [-1, -1.5, 1, -0.4], 0, -0.9);
  } else if (kind === 5) {
    cloth((c) => traceSmooth(c, [[-1.02, -0.3], [-1.24, -0.86], [-0.7, -1.42], [0.2, -1.56], [1.0, -1.24], [1.16, -0.7], [1.0, -0.3], [0, -0.62]]), [-1.3, -1.7, 1.3, -0.2], 0.3, -1);
    pleat([[-1.1, -0.7], [0, -1.02], [1.06, -0.74]]);
    pleat([[-0.8, -1.2], [0.1, -1.34], [0.9, -1.12]]);
  }
}

function drawFigure(pen: Pen, kit: Kit, f: Figure) {
  const { look, gold } = kit;
  const { cut, sleeve, print, skin, hands, build = 1, face = 0, nod = 0 } = f;
  const shade = shadeOf(look);
  const wide = (x: number) => x * (1 + (build - 1) * 1);
  const half = HALVES[cut].map(([x, y]): Dot => [wide(x), y]);
  const mirrored = [...half].reverse().map(([x, y]): Dot => [-x, y]);
  const [hx, hy] = half[half.length - 1];
  const trousers = cut === 'shirt' || cut === 'robe';
  const shoe = distinct(print.base, [look.ink, look.pale, gold], 60);
  // Legs and shoes
  const legs = trousers || cut === 'frock' || cut === 'tent' || cut === 'column';
  if (legs) for (const s of [-1, 1]) {
    const x = s * 0.048 * build;
    if (trousers) {
      const leg: Trace = (c) => {
        c.moveTo(s * 0.004, -0.4);
        c.lineTo(s * 0.108 * build, -0.4);
        c.lineTo(s * 0.088 * build, -0.03);
        c.lineTo(s * 0.022, -0.03);
        c.closePath();
      };
      fabric(pen, print, leg, [-0.13 * build, -0.42, 0.13 * build, 0], 0.03, -0.2);
    } else pen.limb(skin, [[x, -0.34], [x * 0.92, -0.03]], [0.03, 0.02]);
    pen.form(shoe, (c) => {
      c.moveTo(x - s * 0.024, -0.036);
      c.lineTo(x + s * 0.016, -0.036);
      c.quadraticCurveTo(x + s * 0.09, -0.012, x + s * 0.08, 0.008);
      c.lineTo(x - s * 0.026, 0.008);
      c.closePath();
    });
  } else for (const s of [-1, 1]) pen.ball(shoe, s * 0.05, -0.004, 0.034, 0.016);

  const shoulder = (s: number): Dot => [s * wide(cut === 'robe' ? 0.09 : 0.078), -0.752];
  const joints = hands.map((hand, i) => elbow(shoulder(i ? 1 : -1), hand, 0.158, 0.15, i ? -1 : 1));
  // Behind the body: the neck, and the wings of a kaftan
  pen.limb(skin, [[0, -0.76], [0, -0.86]], [0.03, 0.028]);
  if (cut === 'kaftan') {
    const wing: Trace = (c) => {
      c.moveTo(-0.05, -0.8);
      c.quadraticCurveTo(joints[0][0], Math.min(joints[0][1], -0.7) - 0.05, hands[0][0] * 1.02, hands[0][1] - 0.03);
      c.quadraticCurveTo(hands[0][0] * 1.02, hands[0][1] + 0.16, hands[0][0] * 0.72, hands[0][1] + 0.3);
      c.quadraticCurveTo(-0.2, -0.26, -0.13 * build, -0.03);
      c.quadraticCurveTo(0, 0.02, 0.13 * build, -0.03);
      c.quadraticCurveTo(0.2, -0.26, hands[1][0] * 0.72, hands[1][1] + 0.3);
      c.quadraticCurveTo(hands[1][0] * 1.02, hands[1][1] + 0.16, hands[1][0] * 1.02, hands[1][1] - 0.03);
      c.quadraticCurveTo(joints[1][0], Math.min(joints[1][1], -0.7) - 0.05, 0.05, -0.8);
      c.quadraticCurveTo(0, -0.74, -0.05, -0.8);
      c.closePath();
    };
    for (const hand of hands) pen.ball(skin, hand[0] * 1.03, hand[1], 0.026);
    fabric(pen, print, wing, [-0.6, -1.1, 0.6, 0.02], 0, -0.42);
    pen.clip(wing, () => {
      for (const s of [-1, 1]) {
        pen.curve(shade, 0.012, [[s * 0.1, -0.74], [s * 0.12, -0.4], [s * 0.1, -0.04]]);
        pen.curve(shade, 0.012, [[s * 0.14, -0.72], [s * 0.26, -0.5], [s * 0.24, -0.2]]);
      }
    });
    pen.stroke(print.main, 0.02, (c) => {
      c.moveTo(-0.05, -0.8);
      c.quadraticCurveTo(0, -0.6, 0.05, -0.8);
    });
  } else {
    const body: Trace = (c) => {
      const all = [...half, ...mirrored];
      c.moveTo(...all[0]);
      const n = half.length;
      for (let i = 1; i < n; i++) {
        const [a, b] = [half[i - 1], half[i]];
        c.bezierCurveTo(mix(a[0], b[0], 0.35), mix(a[1], b[1], 0.4), mix(a[0], b[0], 0.72), mix(a[1], b[1], 0.7), ...b);
      }
      // The hem swings
      for (let k = 0; k < 4; k++) c.quadraticCurveTo(mix(hx, -hx, (k + 0.5) / 4), hy + 0.036, mix(hx, -hx, (k + 1) / 4), hy + (k === 3 ? 0 : 0.012));
      for (let i = 1; i < n; i++) {
        const [a, b] = [mirrored[i - 1], mirrored[i]];
        c.bezierCurveTo(mix(a[0], b[0], 0.28), mix(a[1], b[1], 0.3), mix(a[0], b[0], 0.65), mix(a[1], b[1], 0.6), ...b);
      }
      c.quadraticCurveTo(0, sleeve === 'puff' || sleeve === 'wing' ? -0.7 : -0.76, ...all[0]);
      c.closePath();
    };
    const far = Math.max(...half.map(([x]) => x)) + 0.02;
    fabric(pen, print, body, [-far, -0.82, far, hy + 0.05], 0, cut === 'tent' ? -0.36 : -0.5);
    pen.clip(body, () => {
      if (cut === 'mermaid') {
        pen.curve(shade, 0.03, [[-0.12, -0.18], [0, -0.155], [0.12, -0.18]]);
        for (const x of [-0.6, -0.2, 0.2, 0.6]) pen.curve(shade, 0.011, [[x * 0.12, -0.16], [x * 0.25, -0.02]]);
      }
      if (cut === 'tiers') for (const [y, w] of [[-0.42, 0.14], [-0.21, 0.22]]) {
        pen.curve(shade, 0.03, [[-w * build, y], [0, y + 0.03], [w * build, y]]);
        pen.curve(print.accent, 0.013, [[-w * build, y - 0.012], [0, y + 0.018], [w * build, y - 0.012]]);
      }
      if (cut === 'tent' || cut === 'frock') for (const x of [-0.5, 0, 0.5]) pen.curve(shade, 0.011, [[x * 0.12, -0.6], [x * 0.24, -0.36], [x * 0.4, -0.06]]);
      if (cut === 'robe') for (const x of [-0.8, -0.45, 0.45, 0.8]) pen.curve(shade, 0.012, [[x * 0.08, -0.78], [x * 0.2, -0.5], [x * 0.24, -0.2]]);
      if (cut === 'shirt') {
        pen.line(print.dark, 0.008, [0, -0.77], [0, -0.32]);
        for (const y of [-0.68, -0.6, -0.52]) pen.disc(print.pale, 0, y, 0.009);
      }
    });
    if (cut === 'column') {
      // Skirt around the hips
      const peplum: Trace = (c) => {
        c.moveTo(-0.056 * build, -0.615);
        c.quadraticCurveTo(-0.12 * build, -0.52, -0.185 * build, -0.44);
        for (let k = 0; k < 4; k++) c.quadraticCurveTo(mix(-0.185, 0.185, (k + 0.5) / 4) * build, -0.4, mix(-0.185, 0.185, (k + 1) / 4) * build, -0.44);
        c.quadraticCurveTo(0.12 * build, -0.52, 0.056 * build, -0.615);
        c.closePath();
      };
      fabric(pen, print, peplum, [-0.2 * build, -0.63, 0.2 * build, -0.38], 0.06, -0.5);
      for (const x of [-0.6, 0, 0.6]) pen.curve(shade, 0.01, [[x * 0.06, -0.59], [x * 0.2, -0.43]]);
    }
    if (cut !== 'shirt' && cut !== 'robe' && cut !== 'tent') pen.stroke(print.accent, 0.02, (c) => {
      c.moveTo(-0.056 * build, -0.612);
      c.quadraticCurveTo(0, -0.598, 0.056 * build, -0.612);
    });
  }
  f.chest?.(pen);

  // Arms and sleeves
  if (cut !== 'kaftan') for (const i of [0, 1] as const) {
    const s = i ? 1 : -1;
    const start = shoulder(s);
    const [joint, hand] = [joints[i], hands[i]];
    pen.limb(skin, [start, joint, hand], [0.031, 0.024, 0.017]);
    pen.ball(skin, ...hand, 0.024);
    if (cut !== 'shirt' && cut !== 'robe') pen.line(gold, 0.013, between(joint, hand, 0.78), between(joint, hand, 0.84));
    const plain = pen.pixel < 60;
    if (sleeve === 'long' || cut === 'robe' || cut === 'shirt') {
      const wrist = between(joint, hand, cut === 'robe' ? 0.4 : 0.8);
      pen.limb(print.base, [start, joint, wrist], cut === 'robe' ? [0.05, 0.06, 0.075] : [0.045, 0.036, 0.032]);
      if (!plain) for (const [x, y] of [between(start, joint, 0.35), between(start, joint, 0.85), between(joint, wrist, 0.6)]) {
        pen.disc(print.main, x, y, 0.02);
        pen.disc(print.pale, x, y, 0.008);
      }
      pen.line(print.accent, 0.02, [wrist[0] - 0.026, wrist[1]], [wrist[0] + 0.026, wrist[1] + 0.004]);
    } else if (sleeve === 'trumpet') {
      const [dx, dy] = [hand[0] - joint[0], hand[1] - joint[1]];
      const long = Math.hypot(dx, dy) || 1;
      const [nx, ny] = [-dy / long, dx / long];
      pen.limb(print.base, [start, joint], [0.043, 0.036]);
      const flare: Trace = (c) => {
        const e = between(joint, hand, 0.7);
        c.moveTo(joint[0] - nx * 0.036, joint[1] - ny * 0.036);
        c.quadraticCurveTo(e[0] - nx * 0.05, e[1] - ny * 0.05, e[0] - nx * 0.11, e[1] - ny * 0.11);
        c.quadraticCurveTo(e[0] + (dx / long) * 0.04, e[1] + (dy / long) * 0.04, e[0] + nx * 0.11, e[1] + ny * 0.11);
        c.quadraticCurveTo(e[0] + nx * 0.05, e[1] + ny * 0.05, joint[0] + nx * 0.036, joint[1] + ny * 0.036);
        c.closePath();
      };
      fabric(pen, print, flare, [Math.min(joint[0], hand[0]) - 0.12, Math.min(joint[1], hand[1]) - 0.12, Math.max(joint[0], hand[0]) + 0.12, Math.max(joint[1], hand[1]) + 0.12], ...between(joint, hand, 0.6));
    } else if (sleeve === 'puff') pen.at(start[0] + s * 0.02, start[1] + 0.015, 1, (p) => {
      fabric(p, print, (c) => traceSmooth(c, [[-0.05, -0.045], [0, -0.075], [0.055, -0.045], [0.066, 0.02], [0.02, 0.06], [-0.045, 0.045]]), [-0.08, -0.08, 0.08, 0.07], 0, 0);
      p.curve(shade, 0.009, [[-0.02, -0.05], [0, 0], [-0.01, 0.045]]);
    });
    else if (sleeve === 'wing') {
      // Two pleated fans that rise over the shoulder like a wing
      for (const [r, a0, a1] of [[0.235, -1.75, 0.3], [0.15, -1.6, 0.5]]) {
        const fan: Trace = (c) => {
          c.moveTo(start[0] - s * 0.02, start[1] + 0.02);
          const n = 5;
          for (let k = 0; k <= n; k++) {
            const a = mix(a0, a1, k / n);
            const [x, y] = [start[0] + s * Math.cos(a) * r, start[1] + Math.sin(a) * r];
            if (k === 0) c.lineTo(x, y);
            else {
              const m = mix(a0, a1, (k - 0.5) / n);
              c.quadraticCurveTo(start[0] + s * Math.cos(m) * r * 1.16, start[1] + Math.sin(m) * r * 1.16, x, y);
            }
          }
          c.closePath();
        };
        fabric(pen, print, fan, [start[0] - 0.28, start[1] - 0.28, start[0] + 0.28, start[1] + 0.2], start[0] + s * 0.12, start[1] - 0.08);
        for (let k = 1; k < 5; k++) pen.line(shade, 0.009, [start[0], start[1]], [start[0] + s * Math.cos(mix(a0, a1, k / 5)) * r * 0.94, start[1] + Math.sin(mix(a0, a1, k / 5)) * r * 0.94]);
      }
    }
    const held = f.held?.[i];
    if (held) pen.at(hand[0], hand[1], 1, held);
  }
  // Neck and head
  if (cut !== 'shirt' && cut !== 'robe') for (const [k, r] of [0.036, 0.05].entries()) pen.arc(k ? print.accent : gold, 0.012, 0, -0.815, r, 0.15 * Math.PI, 0.85 * Math.PI);
  pen.at(Math.sin(nod) * 0.08, -0.838 - Math.cos(nod) * 0.074, 0.076, (head) => {
    drawHead(head, { skin, hair: f.hair, style: f.wrap ? (f.style === 1 ? 7 : f.style === 6 ? 6 : 0) : f.style, hat: 'none', hatColor: gold }, face, f.mood ?? 'smile');
    headWrap(head, f.wrap, print);
    if (cut !== 'shirt' && cut !== 'robe') for (const s of face === 0 ? [-1, 1] : [-face * 0.32]) head.ball(gold, s * 0.98, 0.52, 0.16, 0.2, 0, 0.06);
  }, nod, false, 0.12);
}

// ── Things in the shop ─────────

/** A dress on a stand without a head */
function stand(pen: Pen, kit: Kit, x: number, y: number, size: number, print: Print, cut: Cut, sleeve: Sleeve) {
  pen.at(x, y, size, (p) => {
    p.line(kit.line, 0.03, [0, -0.3], [0, -0.02]);
    for (const s of [-1, 1]) p.limb(kit.wood, [[0, -0.06], [s * 0.12, 0]], [0.014, 0.012]);
    const quiet: Figure = { cut, sleeve, print, wrap: 0, skin: kit.wood, hair: kit.wood, style: 0, hands: [[-0.1, -0.7], [0.1, -0.7]] };
    drawHanging(p, kit, quiet, true);
  });
}

/** Only the dress: on a stand or on a hanger */
function drawHanging(pen: Pen, kit: Kit, f: Figure, stands: boolean) {
  const { print, cut, sleeve } = f;
  const shade = shadeOf(kit.look);
  const half = HALVES[cut];
  const [hx, hy] = half[half.length - 1];
  if (stands) {
    pen.limb(kit.wood, [[0, -0.78], [0, -0.85]], [0.03, 0.026]);
    pen.ball(kit.gold, 0, -0.875, 0.022);
  } else {
    pen.stroke(kit.line, 0.014, (c) => {
      c.moveTo(0, -0.81);
      c.lineTo(0, -0.87);
      c.arc(0.02, -0.89, 0.022, Math.PI * 0.8, Math.PI * 2.2);
    });
    pen.limb(kit.wood, [[-0.09, -0.77], [0, -0.82], [0.09, -0.77]], [0.012, 0.014, 0.012]);
  }
  const body: Trace = (c) => {
    c.moveTo(-0.045, -0.8);
    traceSide(c, [...half].map(([x, y]): Dot => [-x, y]));
    for (let k = 0; k < 4; k++) c.quadraticCurveTo(mix(-hx, hx, (k + 0.5) / 4), hy + 0.036, mix(-hx, hx, (k + 1) / 4), hy + (k === 3 ? 0 : 0.012));
    traceSide(c, [...half].reverse());
    c.quadraticCurveTo(0, -0.72, -0.045, -0.8);
    c.closePath();
  };
  for (const s of [-1, 1]) {
    if (sleeve === 'wing') {
      const fan: Trace = (c) => {
        c.moveTo(s * 0.05, -0.72);
        for (let k = 0; k <= 5; k++) {
          const a = mix(-1.7, 0.35, k / 5);
          const m = mix(-1.7, 0.35, (k - 0.5) / 5);
          const at = (angle: number, r: number): Dot => [s * (0.07 + Math.cos(angle) * r), -0.75 + Math.sin(angle) * r];
          if (k) c.quadraticCurveTo(...at(m, 0.28), ...at(a, 0.235));
          else c.lineTo(...at(a, 0.235));
        }
        c.closePath();
      };
      fabric(pen, print, fan, [-0.4, -1.05, 0.4, -0.6], s * 0.2, -0.82);
      for (let k = 1; k < 5; k++) pen.line(shade, 0.009, [s * 0.07, -0.75], [s * (0.07 + Math.cos(mix(-1.7, 0.35, k / 5)) * 0.22), -0.75 + Math.sin(mix(-1.7, 0.35, k / 5)) * 0.22]);
    } else if (sleeve === 'puff') fabric(pen, print, (c) => c.ellipse(s * 0.105, -0.735, 0.062, 0.066, 0, 0, TAU), [-0.2, -0.82, 0.2, -0.65], s * 0.105, -0.735);
    else if (sleeve !== 'none') fabric(pen, print, (c) => {
      c.moveTo(s * 0.06, -0.79);
      c.quadraticCurveTo(s * 0.14, -0.72, s * 0.24, -0.5);
      c.lineTo(s * 0.12, -0.46);
      c.quadraticCurveTo(s * 0.1, -0.6, s * 0.06, -0.68);
      c.closePath();
    }, [-0.26, -0.8, 0.26, -0.44], s * 0.14, -0.6);
  }
  fabric(pen, print, body, [-0.3, -0.82, 0.3, hy + 0.05], 0, -0.5);
  pen.clip(body, () => {
    for (const x of [-0.5, 0, 0.5]) pen.curve(shade, 0.011, [[x * 0.1, -0.6], [x * 0.24, -0.36], [x * 0.5, hy]]);
    if (cut === 'tiers') for (const [ty, w] of [[-0.42, 0.14], [-0.21, 0.22]]) pen.curve(shade, 0.03, [[-w, ty], [0, ty + 0.03], [w, ty]]);
  });
  pen.curve(print.accent, 0.02, [[-0.056, -0.612], [0, -0.598], [0.056, -0.612]]);
}

function traceSide(c: Ctx, side: readonly Dot[]) {
  c.lineTo(...side[0]);
  for (let i = 1; i < side.length; i++) {
    const [a, b] = [side[i - 1], side[i]];
    c.bezierCurveTo(mix(a[0], b[0], 0.34), mix(a[1], b[1], 0.35), mix(a[0], b[0], 0.68), mix(a[1], b[1], 0.65), ...b);
  }
}

/** Standing rolls of cloth */
function roll(pen: Pen, print: Print, x: number, y: number, w: number, h: number, core: string) {
  const { look } = pen;
  pen.box(core, x + w * 0.32, y - h - 0.03, w * 0.36, 0.05, 0.01);
  pen.box(print.base, x, y - h, w, h, w * 0.12);
  fabric(pen, print, (c) => c.rect(x, y - h + w * 0.05, w, h), [x, y - h, x + w, y], x + w * 0.5, y - h * 0.5);
  pen.flat(withAlpha(look.pale, 0.22), x + w * 0.14, y - h + 0.01, w * 0.14, h - 0.02);
  pen.flat(shadeOf(look), x + w * 0.76, y - h + 0.005, w * 0.24, h - 0.01);
}

/** Folded cloth, one on the other */
function pile(pen: Pen, tones: readonly Print[], x: number, y: number, w: number, high: number, count: number) {
  for (let i = 0; i < count; i++) {
    const { base, main, pale, dark } = tones[i % tones.length];
    const top = y - (i + 1) * high;
    pen.box(base, x + (i % 2) * 0.008, top, w - (i % 3) * 0.008, high, high * 0.42);
    if (pen.pixel > 70) for (let k = 0; k * high * 1.25 < w - high * 1.1; k++) pen.disc(k % 2 ? main : pale, x + high * 0.8 + k * high * 1.25, top + high * 0.5, high * 0.24);
    pen.line(dark, 0.004, [x + high * 0.3, top + high * 0.72], [x + w * 0.9, top + high * 0.72]);
  }
}

function goat(pen: Pen, kit: Kit, x: number, y: number, size: number, print: Print, mirror = false, body = true) {
  const { look, line, gold } = kit;
  const fur = lerpColor(look.pale, kit.wood, 0.1);
  pen.at(x, y, size, (p) => {
    if (body) {
      for (const lx of [-0.3, 0.12]) p.limb(deep(look, fur, 0.25), [[lx, -0.4], [lx + 0.02, -0.02]], [0.06, 0.035]);
      p.limb(fur, [[-0.42, -0.62], [-0.58, -0.76]], [0.06, 0.03]);
      p.blob(fur, [[-0.46, -0.6], [-0.2, -0.76], [0.2, -0.72], [0.36, -0.5], [0.16, -0.32], [-0.36, -0.34]]);
      for (const lx of [-0.38, 0.2]) p.limb(fur, [[lx, -0.42], [lx, -0.02]], [0.07, 0.04]);
    }
    p.limb(fur, [[0.22, -0.6], [0.42, -0.86]], [0.14, 0.1]);
    p.line(print.main, 0.07, [0.2, -0.82], [0.46, -0.68]);
    p.blob(fur, [[0.32, -1.0], [0.5, -1.0], [0.74, -0.82], [0.7, -0.71], [0.48, -0.74], [0.34, -0.84]]);
    p.blob(deep(look, fur, 0.2), [[0.36, -0.94], [0.18, -0.86], [0.22, -0.76], [0.38, -0.84]]);
    p.arc(line, 0.03, 0.53, -0.88, 0.04, 0.1, Math.PI - 0.1);
    p.limb(fur, [[0.57, -0.72], [0.55, -0.56]], [0.035, 0.01]);
    // The hat: a wide brim, a print, a flower, and the horns come through
    for (const k of [0, 0.11]) p.limb(deep(look, kit.wood, 0.4), [[0.34 + k, -1.2], [0.27 + k, -1.42], [0.1 + k, -1.48]], [0.035, 0.026, 0.01]);
    p.ball(print.base, 0.44, -1.03, 0.42, 0.09, 0.14);
    fabric(p, { ...print, step: print.step * 2 }, (c) => {
      c.moveTo(0.22, -1.04);
      c.bezierCurveTo(0.22, -1.34, 0.64, -1.32, 0.68, -0.99);
      c.closePath();
    }, [0.2, -1.36, 0.7, -0.98], 0.44, -1.14);
    p.line(gold, 0.04, [0.23, -1.06], [0.67, -1.0]);
    for (let k = 0; k < 6; k++) p.ball(k % 2 ? print.accent : print.pale, ...polar(0.075, (k / 6) * TAU, 0.26, -1.08), 0.05, undefined, 0, 0.012);
    p.ball(gold, 0.26, -1.08, 0.04, undefined, 0, 0.012);
  }, 0, mirror, 0.028);
}

/** A tall oval mirror */
function mirrorStand(pen: Pen, kit: Kit, x: number, y: number, size: number, inside: (pen: Pen) => void) {
  const { look, gold, wood } = kit;
  pen.at(x, y, size, (p) => {
    for (const s of [-1, 1]) p.limb(wood, [[s * 0.25, -0.5], [s * 0.24, -0.04], [s * 0.33, 0]], [0.018, 0.018, 0.016]);
    const glass = lerpColor(look.night ? lerpColor(kit.wall, look.pale, 0.35) : look.pale, look.single ? kit.wall : near(look, 200, 0.7), 0.4);
    const oval: Trace = (c) => c.ellipse(0, -0.56, 0.22, 0.44, 0, 0, TAU);
    p.ball(gold, 0, -0.56, 0.255, 0.475);
    p.form(glass, oval);
    p.clip(oval, () => {
      inside(p);
      p.line(withAlpha(look.pale, 0.55), 0.035, [-0.16, -0.62], [0.04, -0.9]);
      p.line(withAlpha(look.pale, 0.55), 0.018, [-0.13, -0.5], [0.12, -0.86]);
    });
    p.ball(gold, 0, -1.05, 0.05);
  });
}

/** Sewing machine on its table, cloth running through */
function sewing(pen: Pen, kit: Kit, x: number, y: number, size: number, print: Print) {
  const { look, gold, wood } = kit;
  const iron = lerpColor(look.ink, look.pale, look.night ? 0.42 : 0.06);
  pen.at(x, y, size, (p) => {
    for (const s of [-1, 1]) {
      p.limb(iron, [[s * 0.3, -0.36], [s * 0.2, -0.18], [s * 0.34, 0]], [0.016, 0.014, 0.018]);
    }
    p.stroke(iron, 0.022, (c) => c.arc(0.06, -0.17, 0.12, 0, TAU));
    p.line(iron, 0.03, [-0.24, -0.04], [0.2, -0.04]);
    fabric(p, print, (c) => traceSmooth(c, [[-0.5, -0.41], [-0.16, -0.43], [-0.2, -0.34], [-0.32, -0.1], [-0.42, -0.04], [-0.54, -0.12]]), [-0.6, -0.45, -0.1, 0], -0.4, -0.22);
    p.box(light(look, wood, 0.25), -0.42, -0.41, 0.84, 0.055, 0.012);
    p.form(iron, (c) => {
      c.moveTo(0.3, -0.41);
      c.lineTo(0.3, -0.66);
      c.quadraticCurveTo(0.28, -0.72, 0.2, -0.71);
      c.lineTo(-0.16, -0.7);
      c.quadraticCurveTo(-0.24, -0.7, -0.23, -0.6);
      c.lineTo(-0.23, -0.52);
      c.lineTo(-0.15, -0.52);
      c.lineTo(-0.13, -0.6);
      c.lineTo(0.12, -0.6);
      c.quadraticCurveTo(0.17, -0.55, 0.16, -0.41);
      c.closePath();
    });
    p.line(iron, 0.012, [-0.19, -0.52], [-0.19, -0.42]);
    p.curve(gold, 0.012, [[-0.1, -0.655], [0, -0.68], [0.1, -0.645], [0.2, -0.67]]);
    p.ball(iron, 0.36, -0.6, 0.05, 0.085);
    p.box(print.main, 0.0, -0.8, 0.07, 0.08, 0.01);
  });
}

type Dress = (n: number, change: Partial<Figure>) => Figure;
interface Stage {
  kit: Kit;
  dress: Dress;
  /** Whether the n-th person has come */
  there: (n: number) => boolean;
  prints: readonly Print[];
}

/** Scenes on the shop floor. Each one stands on y = 0 and has its own width. */
const SCENES: readonly { wide: number; draw: (pen: Pen, stage: Stage) => void }[] = [
  { wide: 1.32, draw: (pen, { kit, dress, there, prints }) => { // She cannot decide
    pen.at(0, 0, 1, (p) => drawFigure(p, kit, dress(0, { cut: 'mermaid', sleeve: 'none', wrap: 1, hands: [[-0.3, -0.86], [0.3, -0.86]], mood: 'open', nod: 0.14 })));
    for (const [s, k, cut, sleeve] of [[-1, 1, 'frock', 'puff'], [1, 2, 'tent', 'trumpet']] as const) pen.at(s * 0.34, 0.06, 0.96, (p) => drawHanging(p, kit, { cut, sleeve, print: prints[k], wrap: 0, skin: kit.wood, hair: kit.wood, style: 0, hands: [[0, 0], [0, 0]] }, false), s * 0.05);
    if (there(1)) pen.at(0.64, 0.03, 1, (p) => drawFigure(p, kit, dress(1, { cut: 'shirt', sleeve: 'long', wrap: 4, hands: [[-0.07, -0.6], [0.07, -0.58]], mood: 'smile', face: -1, held: [null, (hand) => pile(hand, prints.slice(3), -0.16, 0.04, 0.3, 0.05, 4)] })));
  } },
  { wide: 1.29, draw: (pen, { kit, dress, there }) => { // The tailor with pins
    const { look, gold, wood, red } = kit;
    pen.box(wood, -0.3, -0.12, 0.56, 0.12, 0.02);
    pen.flat(light(look, wood, 0.3), -0.29, -0.11, 0.54, 0.03);
    pen.at(-0.02, -0.12, 0.98, (p) => drawFigure(p, kit, dress(0, { cut: 'tiers', sleeve: 'wing', wrap: 2, hands: [[-0.33, -0.7], [0.33, -0.7]], mood: 'shut' })));
    if (there(1)) pen.at(0.5, 0.03, 0.94, (p) => {
      const { print, skin, hair } = dress(1, {});
      drawPerson(p, { skin, hair, top: print.base, low: look.ink, trim: print.main, shoe: distinct(look.ink, [wood, look.pale], 60), hat: 'cap', hatColor: print.main, style: 0, cloth: 2, legs: 'trousers', sleeve: 0.45, build: 1.12, child: false }, { hip: [0.05, -0.3], neck: [-0.05, -0.6], hands: [[-0.27, -0.42], [-0.29, -0.34]], feet: [[0.2, 0], [-0.05, 0]], face: -1, arms: [-1, -1], legs: [1, 1], mood: 'shut' }, {
        chest: (c) => {
          c.curve(gold, 0.026, [[-0.05, 0.0], [-0.055, 0.12], [-0.04, 0.24]]);
          c.curve(gold, 0.026, [[0.05, 0.0], [0.06, 0.1], [0.05, 0.2]]);
        },
        held: [null, (hand) => {
          hand.line(look.pale, 0.01, [-0.02, 0], [-0.09, 0.02]);
          hand.disc(red, -0.02, 0, 0.014);
        }],
        head: (h) => {
          // Pins between the lips
          for (const [dx, dy] of [[-1.24, 0.34], [-1.28, 0.52], [-1.2, 0.7]]) {
            h.line(look.pale, 0.05, [-0.74, 0.5], [dx, dy]);
            h.disc(red, dx, dy, 0.08);
          }
        },
      });
    });
    // Pin cushion
    pen.ball(red, 0.34, -0.03, 0.06, 0.045);
    for (const a of [-2.2, -1.6, -1.0]) {
      pen.line(look.pale, 0.008, polar(0.04, a, 0.34, -0.03), polar(0.09, a, 0.34, -0.03));
      pen.disc(gold, ...polar(0.095, a, 0.34, -0.03), 0.011);
    }
  } },
  { wide: 1.16, draw: (pen, { kit, dress, there }) => { // Twins
    const same = dress(0, {});
    const pair = { print: same.print, skin: same.skin, hair: same.hair, style: 2, build: 1 };
    pen.at(-0.24, 0, 1, (p) => drawFigure(p, kit, dress(0, { ...pair, cut: 'column', sleeve: 'puff', wrap: 3, hands: [[-0.17, -0.55], [0.17, -0.62]], mood: 'smile', face: 1 })));
    pen.at(0.26, 0, 1, (p) => drawFigure(p, kit, dress(0, { ...pair, cut: 'column', sleeve: 'puff', wrap: 3, hands: [[-0.17, -0.62], [0.17, -0.55]], mood: 'smile', face: -1 })));
    if (there(1)) pen.at(0.62, 0.05, 0.62, (p) => drawFigure(p, kit, dress(2, { cut: 'frock', sleeve: 'puff', wrap: 0, style: 5, hands: [[-0.2, -0.98], [0.18, -0.55]], mood: 'laugh', face: -1, build: 1.2 })));
  } },
  { wide: 1.31, draw: (pen, { kit, dress, there, prints }) => { // The goat tries a hat
    const hat = prints[1];
    mirrorStand(pen, kit, 0.36, 0, 0.92, (p) => goat(p, kit, 0.25, 0.1, 0.62, hat, true, false));
    goat(pen, kit, -0.18, 0.04, 0.62, hat);
    if (there(1)) pen.at(-0.52, -0.01, 1, (p) => drawFigure(p, kit, dress(1, { cut: 'tent', sleeve: 'long', wrap: 5, hands: [[-0.16, -0.5], [0.1, -0.84]], mood: 'laugh', face: 1, build: 1.12 })));
    for (const [k, y] of [[2, 0], [3, 0.12]] as const) {
      pen.ball(prints[k].base, 0.62, -0.05 - y, 0.14, 0.05);
      pen.box(prints[k].main, 0.545, -0.15 - y, 0.15, 0.1, [0.05, 0.05, 0, 0]);
    }
  } },
  { wide: 1.40, draw: (pen, { kit, dress, there, prints }) => { // Sewing, beside two stands
    stand(pen, kit, -0.56, 0, 1, prints[1], 'mermaid', 'wing');
    if (there(1)) pen.at(0.02, 0, 0.92, (p) => drawFigure(p, kit, dress(1, { cut: 'frock', sleeve: 'trumpet', wrap: 2, hands: [[0.1, -0.52], [0.22, -0.5]], mood: 'sleep', face: 1, nod: 0.1 })));
    sewing(pen, kit, 0.4, 0.02, 0.82, prints[0]);
  } },
  { wide: 1.29, draw: (pen, { kit, dress, there }) => { // Dressed up for the evening
    const { gold, wood } = kit;
    pen.at(-0.32, 0, 1.04, (p) => drawFigure(p, kit, dress(0, { cut: 'robe', sleeve: 'long', wrap: 4, style: 6, hands: [[-0.2, -0.42], [0.24, -0.46]], mood: 'smile', build: 1.1, held: [null, (hand) => {
      hand.limb(wood, [[0, -0.04], [0.02, 0.44]], [0.014, 0.011]);
      hand.ball(gold, 0, -0.05, 0.028);
    }] })));
    if (there(1)) pen.at(0.34, 0.01, 1, (p) => drawFigure(p, kit, dress(1, { cut: 'kaftan', sleeve: 'none', wrap: 1, hands: [[-0.42, -0.62], [0.42, -0.74]], mood: 'shut', nod: -0.08 })));
  } },
  { wide: 1.49, draw: (pen, { kit, dress, there, prints }) => { // A roll is unrolled
    const cloth = prints[1];
    const sheet: Trace = (c) => {
      c.moveTo(-0.44, -0.64);
      c.bezierCurveTo(-0.2, -0.4, 0.2, -0.4, 0.44, -0.7);
      c.lineTo(0.46, -0.34);
      c.bezierCurveTo(0.3, -0.02, -0.26, 0, -0.46, -0.28);
      c.closePath();
    };
    pen.at(-0.6, 0, 1, (p) => drawFigure(p, kit, dress(0, { cut: 'tiers', sleeve: 'none', wrap: 5, hands: [[-0.16, -0.52], [0.15, -0.64]], mood: 'smile', face: 1, build: 1.18 })));
    if (there(1)) pen.at(0.6, 0, 1.02, (p) => drawFigure(p, kit, dress(1, { cut: 'shirt', sleeve: 'long', wrap: 0, hands: [[-0.17, -0.7], [0.12, -0.5]], mood: 'laugh', face: -1 })));
    else pen.box(kit.wood, 0.5, -0.76, 0.05, 0.76);
    fabric(pen, cloth, sheet, [-0.5, -0.74, 0.5, 0.02], 0, -0.3);
    pen.clip(sheet, () => {
      for (const y of [0.1, 0.2]) pen.curve(shadeOf(kit.look), 0.014, [[-0.44, -0.62 + y], [0, -0.47 + y], [0.44, -0.68 + y]]);
    });
    pen.at(0.45, -0.52, 1, (p) => {
      p.box(kit.wood, -0.022, -0.27, 0.044, 0.54, 0.01);
      fabric(p, cloth, (c) => c.roundRect(-0.05, -0.23, 0.1, 0.46, 0.03), [-0.05, -0.23, 0.05, 0.23], 0, 0);
    });
  } },
  { wide: 1.20, draw: (pen, { kit, dress, there, prints }) => { // Grandmother has seen all of it before
    const { wood, look, gold } = kit;
    pen.box(prints[2].base, -0.48, -0.74, 0.5, 0.6, [0.2, 0.2, 0.04, 0.04]);
    fabric(pen, prints[2], (c) => c.roundRect(-0.45, -0.71, 0.44, 0.5, [0.18, 0.18, 0, 0]), [-0.46, -0.72, 0, -0.2], -0.23, -0.5);
    pen.at(-0.23, 0.02, 0.92, (p) => drawFigure(p, kit, dress(0, { cut: 'tent', sleeve: 'trumpet', wrap: 3, hair: lerpColor(look.ink, look.pale, 0.78), style: 1, hands: [[-0.16, -0.44], [0.12, -0.5]], mood: 'sleep', build: 1.28, held: [null, (hand) => {
      hand.limb(wood, [[0, -0.02], [0.03, 0.46]], [0.013, 0.012]);
      hand.ball(gold, 0, -0.04, 0.03);
    }] })));
    if (there(1)) pen.at(0.3, 0.04, 0.68, (p) => drawFigure(p, kit, dress(2, { cut: 'shirt', sleeve: 'long', wrap: 4, hands: [[-0.14, -0.56], [0.2, -1.0]], mood: 'laugh', build: 1.18, held: [null, (hand) => {
      hand.line(kit.line, 0.012, [0, 0], [0.01, -0.12]);
      for (let k = 0; k < 6; k++) hand.disc(k % 2 ? prints[1].main : prints[1].accent, ...polar(0.055, (k / 6) * TAU, 0.01, -0.17), 0.034);
    }] })));
    roll(pen, prints[3], 0.5, 0, 0.1, 0.72, wood);
  } },
];

// scheme-mode: semantic — bg tints the walls, foregrounds in strong pairs make the prints
export const waxPrintDressShop: PatternGenerator = {
  name: 'wax-print-dress-shop',
  displayName: 'Wax Print Dress Shop',
  description:
    'A dress shop full of printed cotton: rolls up to the ceiling, gowns with large birds, fans, fish and suns, sleeves like wings, a customer who cannot decide, a tailor with pins, twins in the same cloth and a goat who tries a hat.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dressSize = getParam(options, paramDefs, 'dressSize');
    const printScale = getParam(options, paramDefs, 'printScale');
    const customers = getParam(options, paramDefs, 'customers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.43, 86);
    const [slideX, slideY, firstScene, firstPrint, firstHue, order] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const dressAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0085);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const reach = halfX + 0.1;
    const colors = look.brights;
    const gold = single ? toned(look, colors[0], 0.74) : near(look, 44, 0.74);
    const wood = single ? toned(look, colors[0], 0.36) : near(look, 26, night ? 0.44 : 0.36);

    // Fourteen cloths: a deep or strong ground, and two other colours that keep away from it
    const hue = (i: number) => colors[wrap(i, colors.length)];
    const prints: Print[] = MOTIFS.map((_, i) => {
      const level = single ? [0.3, 0.72, 0.46, 0.88][i % 4] : [0.44, 0.7, 0.32, 0.58][(i + Math.floor(i / 4)) % 4];
      const base = toned(look, hue(i + Math.floor(firstHue * 7)), level);
      const others = [hue(i + 2), hue(i + 4), hue(i + 1), hue(i + 3), gold].map((color, k) => toned(look, color, level > 0.5 ? [0.36, 0.5][k % 2] : [0.74, 0.6][k % 2]));
      const main = distinct(base, [...others, level > 0.5 ? ink : pale], 120);
      const accent = distinct(base, [...others.filter((color) => color !== main && contrastRatio(color, main) > 1.25), level > 0.5 ? pale : gold, pale, ink], 100);
      return { base, dark: lerpColor(ink, base, 0.06), main, accent, pale: level > 0.8 ? toned(look, colors[0], 0.6) : pale, motif: i, step: 0.225 * printScale, filling: i % 3 };
    });
    const kit: Kit = { look, line: lerpColor(ink, colors[0], 0.05), wood, gold, red: single ? toned(look, colors[0], 0.4) : near(look, 6, 0.5), wall: bg, prints };
    const S = dressSize;
    const down = 1.42 * S;
    const [offX, offY] = [slideX * 30, 0.62 + (slideY - 0.5) * 0.36];
    const run = pick([1, 3, 5, 7], order);

    // Widths of the scenes in one round of a row
    const round = SCENES.reduce((sum, { wide }) => sum + wide, 0) * S;
    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const top = ground - down + 0.15 * S;
      if (top > halfY || ground + 0.2 < -halfY) continue;
      const tint = hue(row + Math.floor(firstHue * 5) + 3);
      const wall = night ? toned(look, lerpColor(bg, tint, 0.45), 0.14) : lerpColor(bg, tint, single ? 0.1 : 0.2);
      kit.wall = wall;
      const quiet = (color: string) => lerpColor(color, wall, night ? 0.56 : 0.5);
      const shy = prints.map((print): Print => ({ ...print, base: quiet(print.base), dark: quiet(print.dark), main: quiet(print.main), accent: quiet(print.accent), pale: quiet(print.pale) }));
      const board = quiet(wood);
      pen.flat(wall, -reach, top, reach * 2, down);

      // Shelves and rolls up to the ceiling
      const bay = 0.72 * S;
      const shelfPen = new Pen(ctx, look, unit, 0.005);
      const tall = ground - 0.02 - top;
      for (let i = Math.floor((-reach + offX) / bay) - 1; i * bay - offX < reach; i++) {
        const x = i * bay - offX;
        const own = rolls(placeAt(1, row, i), 12);
        const w = bay - 0.05;
        shelfPen.flat(lerpColor(wall, ink, night ? 0.3 : 0.1), x, top, w, tall);
        if (wrap(i + row, 2)) {
          for (let k = 0; k < 6; k++) {
            const rw = (w - 0.02) / 6;
            roll(shelfPen, shy[Math.floor(own[k] * shy.length) % shy.length], x + 0.01 + k * rw, ground, rw - 0.008, tall * (0.8 + own[6 + (k % 6)] * 0.16), board);
          }
        } else for (let j = 0; j < 5; j++) {
          const y = ground - 0.03 - (j * tall) / 5;
          for (let k = 0; k < 2; k++) {
            const n = 3 + Math.floor(own[(j * 2 + k) % 12] * 2.4);
            pile(shelfPen, [0, 1, 2, 3, 4].map((m) => shy[wrap(i * 5 + j * 3 + k * 7 + m * 2, shy.length)]), x + 0.025 + k * (w / 2), y, w / 2 - 0.045, 0.037 * S, n);
          }
          shelfPen.box(board, x, y, w, 0.024);
        }
        shelfPen.box(board, x - 0.045, top - 0.02, 0.045, tall + 0.03);
      }
      // Ceiling with small lamps, floor with tiles
      pen.box(wood, -reach, top - 0.03, reach * 2, 0.05);
      for (let i = Math.floor((-reach + offX) / (bay * 2)) - 1; i * bay * 2 - offX < reach + 0.3; i++) {
        const x = (i + 0.5) * bay * 2 - offX;
        pen.line(kit.line, 0.01, [x, top], [x, top + 0.07]);
        pen.disc(withAlpha(gold, 0.25), x, top + 0.13, 0.15, 0.12);
        pen.form(gold, (c) => {
          c.moveTo(x - 0.085, top + 0.13);
          c.quadraticCurveTo(x - 0.05, top + 0.06, x, top + 0.06);
          c.quadraticCurveTo(x + 0.05, top + 0.06, x + 0.085, top + 0.13);
          c.closePath();
        });
        pen.disc(pale, x, top + 0.135, 0.026, 0.018);
      }
      const floor = night ? toned(look, lerpColor(bg, wood, 0.6), 0.24) : lerpColor(bg, wood, 0.42);
      pen.box(floor, -reach, ground - 0.04, reach * 2, 0.17 * S);
      ctx.fillStyle = lerpColor(floor, night ? ink : pale, 0.4);
      ctx.beginPath();
      const tile = 0.18;
      for (let i = Math.floor((-reach + offX) / tile) - 1; i * tile - offX < reach; i++) for (let j = 0; j < 2; j++) if (wrap(i + j, 2)) {
        const x = i * tile - offX;
        const [y0, h] = [ground - 0.034 + j * 0.08 * S, 0.08 * S];
        ctx.moveTo(x, y0);
        ctx.lineTo(x + tile, y0);
        ctx.lineTo(x + tile - 0.03, y0 + h);
        ctx.lineTo(x - 0.03, y0 + h);
        ctx.closePath();
      }
      ctx.fill();

      // The scenes follow each other in an order of the seed's own
      const shift = offX + row * 3.7 * S;
      for (let lap = Math.floor((shift - reach) / round); lap * round - shift < reach; lap++) {
        let x = lap * round - shift;
        for (let n = 0; n < SCENES.length; n++) {
          const index = wrap(n * run + Math.floor(firstScene * SCENES.length) + row * 3, SCENES.length);
          const { wide, draw } = SCENES[index];
          const cx = x + (wide * S) / 2;
          x += wide * S;
          if (cx + wide * S * 0.72 < -halfX || cx - wide * S * 0.72 > halfX) continue;
          const own = rolls(placeAt(2, row, lap, n), 6);
          const first = Math.floor(firstPrint * prints.length) + index * 3 + row * 5 + lap * 2;
          const choose = (k: number) => prints[wrap(first + k * 3, prints.length)];
          const dress: Dress = (k, change) => {
            const mine = rolls(dressAt(row, lap, n, k), 4);
            const print = choose(k);
            const skin = distinct(print.base, [look.skins[[2, 1, 4, 3, 2, 4, 0][Math.floor(mine[0] * 7)] % look.skins.length], ...look.skins], 60);
            return { cut: 'tent', sleeve: 'none', print, wrap: 0, skin, hair: distinct(skin, [pick(look.hairs.slice(0, 3), mine[1]), ink, pale], 45), style: Math.floor(mine[2] * 6), hands: [[-0.16, -0.5], [0.16, -0.5]], build: 0.96 + mine[3] * 0.22, ...change };
          };
          pen.at(cx, ground + 0.02, S, (p) => draw(p, { kit, dress, there: (k) => own[k] < customers, prints: [0, 1, 2, 3, 4, 5].map((k) => choose(k + 1)) }), 0, own[5] < 0.5);
        }
      }
    }
    ctx.restore();
  },
};
