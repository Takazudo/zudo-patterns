import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'waveSize', label: 'Wave Size', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'borderDesigns', label: 'Border Designs', min: 2, max: 10, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'surfers', label: 'Surfers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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

// ── Cats ─────────

interface Coat {
  base: string;
  mark: string;
  second: string;
  belly: string;
  eye: string;
  kind: 'tabby' | 'plain' | 'bib' | 'patches' | 'mask' | 'spots' | 'cap';
}
type Doze = 'sleep' | 'happy' | 'awake';

/** Radius one, from the front */
function catHead(pen: Pen, look: Look, { base, mark, second, belly, eye, kind }: Coat, mood: Doze, pink: string) {
  for (const s of [-1, 1]) {
    const ear = kind === 'mask' || (kind === 'patches' && s < 0) || kind === 'cap' ? mark : kind === 'patches' ? second : base;
    pen.poly(ear, [[s * 0.18, -0.72], [s * 0.82, -1.42], [s * 1, -0.2]]);
    pen.facet(pink, [s * 0.44, -0.78], [s * 0.76, -1.12], [s * 0.82, -0.52]);
  }
  const skull: Dot[] = [[0, -0.88], [0.62, -0.76], [1.02, -0.2], [1.04, 0.24], [0.7, 0.72], [0, 0.88], [-0.7, 0.72], [-1.04, 0.24], [-1.02, -0.2], [-0.62, -0.76]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  pen.form(base, trace);
  pen.clip(trace, () => {
    if (kind === 'tabby') {
      for (const x of [-0.3, 0, 0.3]) pen.limb(mark, [[x * 1.2, -0.95], [x * 0.8, -0.44]], [0.1, 0.03], 0);
      for (const s of [-1, 1]) for (const y of [0.1, 0.36]) pen.limb(mark, [[s * 1.1, y - 0.04], [s * 0.72, y + 0.04]], [0.07, 0.02], 0);
    }
    if (kind === 'patches') {
      pen.disc(mark, -0.62, -0.46, 0.6, 0.64, 0.4);
      pen.disc(second, 0.8, -0.58, 0.48, 0.5);
    }
    if (kind === 'spots') for (const [x, y] of [[-0.3, -0.6], [0, -0.68], [0.3, -0.6], [-0.84, 0.2], [0.84, 0.2]]) pen.disc(mark, x, y, 0.11, 0.09);
    if (kind === 'mask') pen.disc(mark, 0, 0.16, 0.7, 0.62);
    if (kind === 'cap') pen.blob(mark, [[-1.2, -0.1], [-0.4, -0.3], [0, -0.6], [0.4, -0.3], [1.2, -0.1], [0.8, -1.2], [-0.8, -1.2]], 0);
    if (kind === 'bib') pen.facet(belly, [0, -0.56], [0.34, 0.2], [0.8, 1.1], [-0.8, 1.1], [-0.34, 0.2]);
  });
  const muzzle = kind === 'mask' ? lerpColor(mark, base, 0.28) : belly;
  for (const s of [-1, 1]) pen.disc(muzzle, s * 0.2, 0.36, 0.3, 0.25);
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.45, -0.04];
    const under = kind === 'mask' || (kind === 'patches' && s < 0) ? mark : base;
    if (mood === 'awake') {
      pen.ball(eye, x, y, 0.24, 0.25, 0, 0.08);
      pen.disc(look.ink, x, y + 0.01, 0.11, 0.21);
      pen.disc(look.pale, x - 0.06, y - 0.09, 0.055);
    } else pen.arc(distinct(under, [look.ink, look.pale], 95), 0.11, x, y + (mood === 'happy' ? 0.1 : -0.08), 0.21, mood === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, mood === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
  }
  const lip = distinct(muzzle, [look.ink, look.pale], 95);
  pen.curve(lip, 0.07, [[-0.26, 0.42], [-0.12, 0.5], [0, 0.34], [0.12, 0.5], [0.26, 0.42]]);
  pen.disc(pink, 0, 0.22, 0.14, 0.1);
  for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(lip, 0.03, [s * 0.5, 0.38 + k * 0.07], [s * 1.08, 0.36 + k * 0.17]);
}

/** Marks inside a body outline */
function furOf(pen: Pen, { mark, second, belly, kind }: Coat, trace: (c: Ctx) => void, [x0, y0, x1, y1]: readonly [number, number, number, number]) {
  const at = (u: number, v: number): Dot => [mix(x0, x1, u), mix(y0, y1, v)];
  const w = x1 - x0;
  pen.clip(trace, () => {
    if (kind === 'tabby') for (let i = 0; i < 5; i++) pen.limb(mark, [at(0.14 + i * 0.18, -0.1), at(0.16 + i * 0.18, 0.45)], [w * 0.035, w * 0.006], 0);
    if (kind === 'patches') {
      pen.disc(mark, ...at(0.25, 0.2), w * 0.2, w * 0.18);
      pen.disc(second, ...at(0.8, 0.5), w * 0.2, w * 0.24);
    }
    if (kind === 'spots') for (let i = 0; i < 12; i++) pen.disc(mark, ...at(0.1 + (i % 4) * 0.26 + (Math.floor(i / 4) % 2) * 0.12, 0.1 + Math.floor(i / 4) * 0.3), w * 0.05, w * 0.04);
    if (kind === 'bib') pen.disc(belly, ...at(0.5, 0.6), w * 0.22, w * 0.3);
    if (kind === 'cap') pen.disc(mark, ...at(0.7, 0.1), w * 0.34, w * 0.2);
  });
}

type Rest = 'sit' | 'loaf' | 'curl' | 'peek' | 'walk';
/** Rests on y = 0; a sitting cat is one unit high */
function cat(pen: Pen, look: Look, coat: Coat, rest: Rest, mood: Doze, pink: string) {
  const { base, mark, kind } = coat;
  const end = kind === 'mask' || kind === 'patches' || kind === 'cap' ? mark : base;
  const paw = kind === 'mask' ? mark : kind === 'bib' || kind === 'cap' ? coat.belly : base;
  const crease = lerpColor(base, look.ink, 0.45);
  if (rest === 'sit') {
    pen.limb(end, [[0.2, -0.07], [0.44, -0.06], [0.54, -0.24], [0.46, -0.42]], [0.06, 0.06, 0.055, 0.045]);
    const body: Dot[] = [[-0.15, -0.6], [0.15, -0.6], [0.28, -0.26], [0.28, -0.02], [0, 0.02], [-0.28, -0.02], [-0.28, -0.26]];
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.28, -0.6, 0.28, 0]);
    for (const s of [-1, 1]) pen.ball(paw, s * 0.09, -0.02, 0.08, 0.05);
    pen.line(crease, 0.02, [0, -0.26], [0, -0.06]);
    pen.at(0, -0.72, 0.25, (p) => catHead(p, look, coat, mood, pink), 0, false, 0.1);
  } else if (rest === 'loaf') {
    const body: Dot[] = [[-0.34, -0.36], [0.1, -0.42], [0.46, -0.3], [0.5, -0.06], [0.1, 0.02], [-0.36, 0.01], [-0.48, -0.14]];
    pen.limb(end, [[0.44, -0.08], [0.3, 0.02], [0, 0.03]], [0.06, 0.06, 0.05]);
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.3, -0.42, 0.5, 0]);
    pen.at(-0.26, -0.36, 0.25, (p) => catHead(p, look, coat, mood, pink), 0, false, 0.1);
  } else if (rest === 'curl') {
    const body: Dot[] = [[-0.4, -0.2], [-0.1, -0.38], [0.28, -0.36], [0.46, -0.14], [0.3, 0.01], [-0.2, 0.02], [-0.44, -0.04]];
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.3, -0.38, 0.46, 0]);
    pen.at(-0.22, -0.15, 0.22, (p) => catHead(p, look, coat, 'sleep', pink), -0.35, false, 0.11);
    pen.limb(end, [[0.42, -0.1], [0.24, 0.02], [-0.06, 0.02], [-0.2, 0.02]], [0.06, 0.065, 0.06, 0.04]);
  } else if (rest === 'peek') {
    pen.at(0, -0.12, 0.27, (p) => catHead(p, look, coat, mood, pink), 0.12, false, 0.09);
    for (const s of [-1, 1]) pen.ball(paw, s * 0.32, 0.08, 0.075, 0.095);
  } else {
    pen.limb(end, [[0.42, -0.46], [0.6, -0.6], [0.56, -0.86], [0.68, -0.96]], [0.055, 0.05, 0.045, 0.035]);
    for (const [x, dx] of [[-0.26, -0.08], [0.3, 0.1]] as const) pen.limb(lerpColor(base, look.ink, 0.16), [[x, -0.28], [x + dx, -0.02]], [0.07, 0.05]);
    const body: Dot[] = [[-0.36, -0.5], [0.1, -0.48], [0.42, -0.52], [0.48, -0.3], [0.3, -0.2], [-0.2, -0.2], [-0.42, -0.3]];
    pen.blob(base, body);
    furOf(pen, coat, (c) => traceSmooth(c, body), [-0.36, -0.52, 0.48, -0.2]);
    for (const [x, dx] of [[-0.32, 0.06], [0.36, -0.06]] as const) {
      pen.limb(base, [[x, -0.3], [x + dx, -0.03]], [0.08, 0.05]);
      pen.ball(paw, x + dx - 0.02, -0.03, 0.065, 0.04);
    }
    pen.at(-0.44, -0.62, 0.24, (p) => catHead(p, look, coat, mood, pink), 0, false, 0.1);
  }
}

// ── Scene ─────────

/** Named tones made from the palette. With a single colour they differ by brightness only. */
function tonesOf(look: Look) {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const tone = (hue: number, level: number, alone: number) => (single ? by(alone) : near(look, hue, level));
  return {
    by,
    tone,
    line: lerpColor(ink, near(look, 20, 0.2), 0.3),
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.45),
    cream: lerpColor(pale, tone(40, 0.86, 0.9), 0.4),
    red: tone(6, 0.46, 0.42),
    gold: tone(44, 0.68, 0.8),
    blue: tone(212, 0.36, 0.26),
    sky: tone(200, 0.68, 0.72),
    green: tone(156, 0.44, 0.5),
    violet: tone(300, 0.42, 0.36),
    orange: tone(20, 0.6, 0.64),
    brown: tone(22, 0.32, 0.3),
    grey: lerpColor(ink, pale, 0.55),
  };
}

/** Moves the origin to the middle of the picture. The pattern restores the canvas at the end. */
function stageOf(ctx: Ctx, { width, height }: PatternOptions, look: Look, unit: number, rim: number) {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

function starPoints(x: number, y: number, r: number, points = 8, inner = 0.45, turn = -Math.PI / 2): Dot[] {
  return Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, turn + (i * Math.PI) / points, x, y));
}

// ── Folk ─────────

type Stance = 'stand' | 'wave' | 'carry' | 'cheer' | 'point' | 'walk' | 'run' | 'hold' | 'sit' | 'think';
const STANCES: Record<Stance, Pose> = {
  stand: { hip: [0, -0.475], neck: [0, -0.78], hands: [[-0.135, -0.42], [0.135, -0.42]], feet: [[-0.07, -0.03], [0.07, -0.03]], face: 0 },
  wave: { hip: [0, -0.475], neck: [0, -0.78], hands: [[-0.135, -0.42], [0.24, -1.02]], feet: [[-0.07, -0.03], [0.07, -0.03]], face: 0, arms: [1, 1] },
  carry: { hip: [0, -0.475], neck: [0.02, -0.78], hands: [[0.22, -0.6], [0.24, -0.62]], feet: [[-0.1, -0.03], [0.1, -0.03]] },
  cheer: { hip: [0, -0.475], neck: [0, -0.78], hands: [[-0.23, -1.04], [0.23, -1.04]], feet: [[-0.09, -0.03], [0.09, -0.03]], face: 0, arms: [-1, 1], mood: 'laugh' },
  point: { hip: [0, -0.475], neck: [0, -0.78], hands: [[-0.1, -0.44], [0.31, -0.84]], feet: [[-0.08, -0.03], [0.08, -0.03]], mood: 'open' },
  walk: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.17, -0.54], [-0.13, -0.5]], feet: [[-0.16, -0.05], [0.16, -0.03]] },
  run: { hip: [0, -0.47], neck: [0.07, -0.77], hands: [[0.27, -0.66], [-0.16, -0.58]], feet: [[-0.27, -0.2], [0.2, -0.05]], mood: 'laugh' },
  hold: { hip: [0, -0.475], neck: [0, -0.78], hands: [[-0.12, -0.58], [0.12, -0.58]], feet: [[-0.07, -0.03], [0.07, -0.03]], face: 0, arms: [1, -1] },
  sit: { hip: [-0.06, -0.12], neck: [-0.03, -0.44], hands: [[0.14, -0.22], [0.17, -0.24]], feet: [[0.32, -0.03], [0.38, -0.03]] },
  think: { hip: [0, -0.475], neck: [0, -0.78], hands: [[-0.1, -0.5], [0.09, -0.74]], feet: [[-0.07, -0.03], [0.07, -0.03]], nod: 0.12, mood: 'shut' },
};

interface FolkOptions {
  wear?: Partial<Wear>;
  pose?: Partial<Pose>;
  extra?: Extras;
  mirror?: boolean;
  colors?: readonly string[];
  /** Keep the feet clean of a shadow */
  floating?: boolean;
}
/** One person, `size` tall, with the feet at (x, y) */
function folk(pen: Pen, rand: Rand, behind: string, x: number, y: number, size: number, stance: Stance, { wear, pose, extra, mirror = false, colors, floating = false }: FolkOptions = {}) {
  const { look } = pen;
  const clothes = { ...wearOf(look, rand, behind, colors), ...wear };
  if (!floating) pen.disc(withAlpha(look.ink, 0.18), x, y, size * 0.2, size * 0.035);
  pen.at(x, y, size, (p) => drawPerson(p, clothes, { ...STANCES[stance], ...pose }, extra), 0, mirror, 0.021);
}

// ── A carpet with a wave in it ─────────

/** The near edge of the carpet, from its flat end to the tip of the curl. The far edge lies `REACH` further up. */
const PROFILE: readonly Dot[] = [[-0.16, 0], [0.12, 0], [0.42, -0.01], [0.72, -0.07], [0.98, -0.24], [1.2, -0.5], [1.42, -0.76], [1.68, -0.88], [1.93, -0.8], [2.06, -0.56], [1.94, -0.35], [1.76, -0.3], [1.62, -0.35]];
const REACH: Dot = [-0.1, -0.3];

/** A place on the carpet: along it in units of length, and across it from the near (0) to the far edge (1) */
interface Cloth {
  length: number;
  at: (along: number, across: number) => Dot;
  slope: (along: number) => number;
  /** We look at the back of the cloth, not at its pile */
  turned: (along: number) => boolean;
}
function clothOf(size: number): Cloth {
  const spots = sampleLimb(PROFILE.map(([x, y]): Dot => [x, y * size]), [0], 8);
  const run = [0];
  for (let i = 1; i < spots.length; i++) run.push(run[i - 1] + Math.hypot(spots[i][0] - spots[i - 1][0], spots[i][1] - spots[i - 1][1]));
  const find = (along: number): [number, number] => {
    let i = 1;
    while (i < run.length - 1 && run[i] < along) i++;
    return [i, (along - run[i - 1]) / (run[i] - run[i - 1])];
  };
  const slope = (along: number) => {
    const [i] = find(along);
    return Math.atan2(spots[i][1] - spots[i - 1][1], spots[i][0] - spots[i - 1][0]);
  };
  return {
    length: run[run.length - 1],
    at: (along, across) => {
      const [i, t] = find(along);
      return [mix(spots[i - 1][0], spots[i][0], t) + REACH[0] * across, mix(spots[i - 1][1], spots[i][1], t) + REACH[1] * across];
    },
    slope,
    turned: (along) => Math.cos(slope(along)) * REACH[1] - Math.sin(slope(along)) * REACH[0] > 0,
  };
}

interface Weave {
  field: string;
  border: string;
  a: string;
  b: string;
  design: number;
}
const CELL = 0.17;
/** One motif of the field, in a cell from 0 to 1 along the carpet and across the field */
function motif(design: number, draw: (color: 'a' | 'b', points: readonly Dot[]) => void, odd: boolean) {
  const color = odd ? 'b' : 'a';
  const other = odd ? 'a' : 'b';
  const diamond = (x: number, y: number, w: number, h: number): Dot[] => [[x - w, y], [x, y - h], [x + w, y], [x, y + h]];
  if (design === 0) {
    draw('a', diamond(0.5, 0.5, 0.5, 0.5));
    draw('b', diamond(0.5, 0.5, 0.22, 0.24));
  } else if (design === 1) for (const y of [0, 0.5]) draw(y ? 'b' : 'a', [[0, y + 0.02], [0.5, y + 0.26], [1, y + 0.02], [1, y + 0.24], [0.5, y + 0.48], [0, y + 0.24]]);
  else if (design === 2) {
    draw(color, starPoints(0.5, 0.5, 0.5, 8, 0.52).map(([x, y]): Dot => [x, y]));
    draw(other, diamond(0.5, 0.5, 0.14, 0.14));
  } else if (design === 3) {
    draw('a', [[0.1, 0], [0.45, 0], [0.45, 1], [0.1, 1]]);
    draw('b', [[0.62, 0], [0.8, 0], [0.8, 1], [0.62, 1]]);
  } else if (design === 4) for (const y of [0, 0.5]) draw(y ? 'b' : 'a', y ? [[0.5, 0.5], [1, 0.5], [1, 1], [0.5, 1]] : [[0, 0], [0.5, 0], [0.5, 0.5], [0, 0.5]]);
  else if (design === 5) {
    draw(color, starPoints(0.5, 0.5, 0.42, 6, 0.86));
    draw(other, starPoints(0.5, 0.5, 0.2, 6, 0.86));
  } else if (design === 6) {
    draw(color, [[0, 0], [0.5, 0.46], [1, 0]]);
    draw(other, [[0, 1], [0.5, 0.54], [1, 1]]);
  } else if (design === 7) {
    draw('a', [[0, 0], [0.45, 0], [0.95, 0.5], [0.45, 1], [0, 1], [0.5, 0.5]]);
    draw('b', [[0.56, 0], [0.7, 0], [1.2, 0.5], [0.7, 1], [0.56, 1], [1.06, 0.5]]);
  } else if (design === 8) {
    // A leaf with its small ones
    for (const s of [-1, 1]) draw(color, [[0.1, 0.5], [0.4, 0.5 + s * 0.12], [0.75, 0.5 + s * 0.46], [0.55, 0.5 + s * 0.12], [0.9, 0.5]]);
    draw(other, diamond(0.98, 0.5, 0.12, 0.2));
  } else {
    draw(color, [[0.08, 0.1], [0.92, 0.1], [0.92, 0.9], [0.08, 0.9]]);
    draw(other, diamond(0.5, 0.5, 0.34, 0.34));
  }
}

function carpet(pen: Pen, cloth: Cloth, { field, border, a, b, design }: Weave, foam: string) {
  const { look } = pen;
  const { length, at, slope, turned } = cloth;
  const band = (color: string, from: number, to: number, low: number, high: number, rim = 0) => {
    const steps = Math.max(1, Math.ceil((to - from) / 0.05));
    const near: Dot[] = Array.from({ length: steps + 1 }, (_, i) => at(mix(from, to, i / steps), low));
    const far: Dot[] = Array.from({ length: steps + 1 }, (_, i) => at(mix(to, from, i / steps), high));
    pen.poly(color, [...near, ...far], rim);
  };
  const fringe = (along: number, way: number) => {
    // The loose ends are the foam: tufts that curl at the tip of the wave, and lie flat at the other end
    const turn = slope(along) + (way < 0 ? Math.PI : 0);
    const count = way < 0 ? 7 : 6;
    for (let i = 0; i < count; i++) {
      const [x, y] = at(along, (i + 0.5) / count);
      if (way < 0) pen.limb(foam, [[x, y], polar(0.1, turn, x, y)], [0.016, 0.022]);
      else {
        const far = 0.13 + ((i * 2) % 3) * 0.05;
        const tip = polar(far, turn - 0.25, x, y);
        pen.limb(foam, [[x, y], polar(far * 0.6, turn + 0.1, x, y), tip, [tip[0] - 0.01, tip[1] - 0.05]], [0.017, 0.024, 0.026, 0.014]);
        pen.ball(foam, tip[0] - 0.07 - (i % 2) * 0.05, tip[1] - 0.05 + (i % 3) * 0.02, 0.02 + (i % 2) * 0.008);
      }
    }
  };
  fringe(0, -1);
  const cells = Math.floor(length / CELL);
  const pitch = length / cells;
  // The place where the cloth turns its back to us
  let turning = cells;
  for (let i = cells - 1; i >= 0 && turned((i + 0.5) * pitch); i--) turning = i;
  if (turning < cells) {
    const back = lerpColor(field, foam, 0.42);
    band(back, turning * pitch, length, 0, 1, pen.rim);
    for (const v of [0.12, 0.8]) band(lerpColor(border, foam, 0.42), turning * pitch, length, v, v + 0.08);
    for (let i = turning; i < cells; i++) band(lerpColor(a, foam, 0.42), (i + 0.3) * pitch, (i + 0.6) * pitch, 0.34, 0.66);
    fringe(length, 1);
  }
  const top = turning * pitch;
  band(field, 0, top, 0, 1, pen.rim);
  for (const [low, high] of [[0, 0.17], [0.83, 1]]) band(border, 0, top, low, high);
  for (let i = 0; i < turning; i++) {
    motif(design, (which, points) => pen.facet(which === 'a' ? a : b, ...points.map(([x, y]) => at((i + x) * pitch, 0.22 + y * 0.56))), i % 2 === 1);
    const spot = distinct(border, [b, a, foam], 70);
    for (const v of [0.085, 0.915]) for (const x of [0.25, 0.75]) pen.facet(spot, at((i + x - 0.14) * pitch, v), at((i + x) * pitch, v - 0.05), at((i + x + 0.14) * pitch, v), at((i + x) * pitch, v + 0.05));
  }
  // The thick near edge
  const edge = Array.from({ length: cells * 4 + 1 }, (_, i) => at((i * pitch) / 4, 0));
  pen.stroke(deep(look, border, 0.72), 0.04, (c) => {
    for (const point of edge) c.lineTo(...point);
  });
  pen.stroke(deep(look, border, 0.25), 0.02, (c) => {
    for (const point of edge) c.lineTo(...point);
  });
}

// ── What they ride on, standing on y = 0 ─────────

function board(pen: Pen, kind: number, color: string, trim: string) {
  if (kind === 0) {
    pen.ball(deep(pen.look, color, 0.3), 0, 0.012, 0.3, 0.06);
    pen.ball(color, 0, -0.005, 0.3, 0.055);
    pen.stroke(trim, 0.014, (c) => c.ellipse(0, -0.005, 0.23, 0.035, 0, 0, TAU));
  } else if (kind === 1) {
    pen.blob(color, [[-0.29, -0.05], [0, -0.075], [0.29, -0.05], [0.25, 0.015], [0.28, 0.055], [0, 0.07], [-0.28, 0.055], [-0.25, 0.015]]);
    pen.line(trim, 0.022, [-0.2, 0], [0.2, 0]);
    for (const s of [-1, 1]) pen.ball(trim, s * 0.3, 0.045, 0.026);
  } else {
    // A drawer
    pen.box(color, -0.28, -0.07, 0.56, 0.12, 0.015);
    pen.ball(trim, 0.0, -0.01, 0.028);
  }
}

/** Follows the carpet with its whole length */
function longDog(pen: Pen, cloth: Cloth, from: number, to: number, fur: string, collar: string) {
  const { look } = pen;
  const spine = [0, 0.25, 0.5, 0.75, 1].map((t) => mix(from, to, t));
  const lift = (along: number, by: number): Dot => {
    const [x, y] = cloth.at(along, 0.42);
    return [x + Math.sin(cloth.slope(along)) * by, y - Math.cos(cloth.slope(along)) * by];
  };
  const shade = deep(look, fur, 0.24);
  const leg = (along: number, color: string) => {
    pen.limb(color, [lift(along, 0.1), lift(along, 0.02)], [0.05, 0.034]);
    const [x, y] = lift(along - 0.02, 0.015);
    pen.ball(color, x, y, 0.045, 0.028, cloth.slope(along));
  };
  for (const along of [from + 0.12, to - 0.05]) leg(along, shade);
  const tail = lift(to, 0.14);
  pen.limb(fur, [tail, [tail[0] + 0.1, tail[1] - 0.12], [tail[0] + 0.08, tail[1] - 0.24]], [0.05, 0.03, 0.014]);
  pen.limb(fur, spine.map((along) => lift(along, 0.13)), [0.095, 0.1, 0.092, 0.1, 0.085]);
  for (const along of [from + 0.05, to - 0.13]) leg(along, fur);
  const neck = lift(from, 0.16);
  const head: Dot = [neck[0] - 0.1, neck[1] - 0.13];
  pen.limb(fur, [neck, head], [0.09, 0.075]);
  pen.limb(collar, [[neck[0] - 0.1, neck[1] - 0.02], [neck[0] + 0.03, neck[1] - 0.1]], [0.02, 0.02]);
  pen.at(head[0], head[1], 0.1, (p) => {
    p.blob(fur, [[0.9, 0.1], [0.6, -0.8], [-0.2, -0.86], [-0.8, -0.3], [-2, 0], [-2.1, 0.4], [-1.4, 0.62], [0, 0.86], [0.7, 0.72]]);
    const mark = distinct(fur, [look.ink, look.pale], 90);
    p.disc(mark, -2.02, 0.06, 0.2, 0.17);
    p.arc(mark, 0.13, -0.42, -0.2, 0.18, Math.PI, TAU);
    p.arc(mark, 0.11, -1.2, 0.1, 0.4, 0.5, 1.7);
    p.blob(shade, [[0.1, -0.7], [0.75, -0.4], [1.5, -0.3], [1.6, 0.2], [1, 0.3], [0.3, 0.1]]);
  }, 0, false, 0.12);
}

function vase(pen: Pen, body: string, trim: string, leaf: string, flowers: readonly string[]) {
  for (const [i, turn] of [-0.7, -0.2, 0.3, 0.75].entries()) {
    const [x, y] = polar(0.36 + (i % 2) * 0.06, turn - Math.PI / 2, 0, -0.4);
    pen.curve(leaf, 0.022, [[0, -0.4], [x * 0.4, -0.55], [x, y]]);
    const color = flowers[i % flowers.length];
    for (let k = 0; k < 5; k++) pen.ball(color, ...polar(0.055, (k * TAU) / 5, x, y), 0.045);
    pen.disc(trim, x, y, 0.036);
  }
  pen.blob(body, [[-0.08, -0.48], [0.08, -0.48], [0.07, -0.38], [0.2, -0.24], [0.15, -0.06], [0.08, 0], [-0.08, 0], [-0.15, -0.06], [-0.2, -0.24], [-0.07, -0.38]]);
  pen.limb(trim, [[-0.1, -0.48], [0.1, -0.48]], [0.024, 0.024]);
  pen.curve(trim, 0.03, [[-0.17, -0.2], [-0.09, -0.27], [0, -0.2], [0.09, -0.27], [0.17, -0.2]]);
}

// scheme-mode: semantic — bg tints the planks, foregrounds for carpets, clothes and cushions
export const rollingCarpetSurfers: PatternGenerator = {
  name: 'rolling-carpet-surfers',
  displayName: 'Rolling Carpet Surfers',
  description:
    'The hall carpet has a wave in it, and the children have waited for years. A vase rides at the front, a dachshund is exactly the right length, and an aunt stands up on the tea table.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const waveSize = getParam(options, paramDefs, 'waveSize');
    const designs = Math.round(getParam(options, paramDefs, 'borderDesigns'));
    const surfers = getParam(options, paramDefs, 'surfers');

    const look = lookOf(bg, fgColors);
    const { single, night, ink } = look;
    const t = tonesOf(look);
    const { line, white, cream, by } = t;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.34, 88);
    const [slideX, slideY, firstStory, firstCarpet, firstDesign] = rolls(forkRand(rand), 5);
    const waveAt = forkPlaces(rand);
    const folkAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.013);
    const [across, down] = [1.9, 1.45];
    const [offX, offY] = [slideX * across, slideY * down];
    const [x0, wide] = [-halfX - 0.1, halfX * 2 + 0.2];
    const cloth = clothOf(waveSize);

    const planks = night
      ? [lerpColor(bg, t.tone(28, 0.3, 0.4), 0.4), lerpColor(bg, t.tone(28, 0.36, 0.5), 0.5)]
      : [t.tone(34, 0.84, 0.86), t.tone(32, 0.78, 0.8)].map((color) => lerpColor(color, white, 0.42));
    const paint = single ? [by(0.12), by(0.94), by(0.34), by(0.66)] : [t.red, t.blue, t.green, t.gold, t.violet, t.sky, t.orange, white];
    const strong = single ? [by(night ? 0.62 : 0.2), by(night ? 0.86 : 0.42), by(night ? 0.42 : 0.7)] : [t.red, t.blue, t.green, t.violet, t.gold, t.sky, t.orange];
    const foam = white;
    const furs = [t.tone(24, 0.44, 0.5), t.tone(22, 0.34, 0.3), t.tone(36, 0.66, 0.8)];
    const pink = single ? by(0.7) : near(look, 355, 0.7);
    const coats: readonly Coat[] = [
      { base: t.tone(28, 0.6, 0.6), mark: t.tone(20, 0.42, 0.36), second: cream, belly: white, eye: t.tone(90, 0.6, 0.9), kind: 'tabby' },
      { base: white, mark: line, second: t.tone(26, 0.55, 0.5), belly: white, eye: t.tone(90, 0.6, 0.6), kind: 'patches' },
      { base: line, mark: line, second: line, belly: white, eye: t.tone(60, 0.72, 0.9), kind: 'bib' },
    ];

    const firstRow = Math.floor((-halfY - offY) / down) - 1;
    const gap = 0.35;
    // ── Planks ─────────
    for (let k = Math.floor((-halfY - offY) / gap) - 1; k * gap + offY < halfY; k++) {
      const y = k * gap + offY;
      pen.flat(planks[wrap(k, 2)], x0, y, wide, gap + 0.01);
      const seam = lerpColor(planks[1], line, 0.24);
      pen.line(seam, 0.012, [x0, y], [x0 + wide, y]);
      const many = Math.ceil(halfX / 1.7) + 1;
      for (let i = -many; i <= many; i++) {
        const x = i * 1.7 + wrap(k, 3) * 0.55 + wrap(offX, 1.7);
        pen.line(seam, 0.012, [x, y], [x, y + gap]);
        pen.curve(lerpColor(planks[1], line, 0.1), 0.012, [[x + 0.3, y + 0.13], [x + 0.6, y + 0.18], [x + 0.95, y + 0.12]]);
      }
    }

    for (let row = firstRow; row * down + offY - 0.4 < halfY; row++) {
      const floor = row * down + offY + 0.7 * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      // From the right to the left, so that each curl hangs over the next carpet
      for (let col = Math.ceil((halfX - shift) / across) + 1; col * across + shift + 2.3 > -halfX; col--) {
        const x = col * across + shift;
        const place = col * 3 + row * 5 + Math.floor(firstCarpet * 7);
        const story = wrap(col + row * 2 + Math.floor(firstStory * 4), 4);
        const own = rolls(waveAt(row, col), 8);
        const field = distinct(planks[0], [strong[wrap(place, strong.length)], ...strong, line], 80);
        const border = distinct(field, [paint[wrap(place * 3 + 1, paint.length)], ...paint, line], 95);
        const weave: Weave = {
          field,
          border,
          a: distinct(field, [paint[wrap(place * 5 + 3, paint.length)], white, ...paint, line], 105),
          b: distinct(field, [paint[wrap(place * 7 + 2, paint.length)], ...paint, white, line], 90),
          design: wrap(wrap(place * 3 + col, designs) + Math.floor(firstDesign * 10), 10),
        };
        const nearBy = (px: number) => px + x > -halfX - 0.9 && px + x < halfX + 0.9;
        pen.at(x, floor, 1, (p) => {
          // It is dark under the wave, and there lies what was lost
          const under = lerpColor(planks[1], ink, night ? 0.5 : 0.34);
          p.form(under, (c) => {
            const steps = 24;
            const end = cloth.length * 0.72;
            c.moveTo(...cloth.at(0.6, 0));
            for (let i = 0; i <= steps; i++) c.lineTo(...cloth.at(mix(0.6, end, i / steps), 0));
            c.quadraticCurveTo(1.36, -0.3, 1.62, 0.05);
            c.lineTo(0.55, 0.05);
            c.closePath();
          }, 0);
          const lost = distinct(under, [paint[wrap(place, paint.length)], white, cream], 90);
          if (own[7] < 0.5) p.limb(lost, [[1.2, -0.22], [1.2, -0.09], [1.31, -0.05]], [0.045, 0.045, 0.04]);
          else {
            p.ball(lost, 1.24, -0.06, 0.09);
            p.arc(distinct(lost, [white, line], 80), 0.022, 1.24, -0.06, 0.05, 0.4, 3);
          }
          carpet(p, cloth, weave, foam);

          const on = (along: number, draw: (q: Pen) => void, rim = 0.02) => {
            const [px, py] = cloth.at(along, 0.42);
            if (nearBy(px)) p.at(px, py, 1, draw, Math.max(-0.75, Math.min(0.5, cloth.slope(along))) * 0.8, false, rim);
          };
          const plank = (kind: number, n: number): [number, string, string] => {
            const color = distinct(field, [paint[wrap(place + n, paint.length)], ...paint, white, line], 100);
            return [kind, color, distinct(color, [t.gold, white, line], 80)];
          };
          const rider = (n: number, along: number, left: boolean, size: number, more: FolkOptions = {}) => {
            if (own[n] > surfers) return;
            on(along, (q) => {
              board(q, ...plank(wrap(place + n, 3), n));
              folk(q, folkAt(row, col, n), field, 0, -0.03, size, 'cheer', {
                colors: paint,
                floating: true,
                mirror: left,
                ...more,
                pose: { hip: [-0.02, -0.4], neck: [0.05, -0.71], hands: [[-0.27, -0.76], [0.36, -0.7]], feet: [[-0.18, -0.03], [0.17, -0.03]], arms: [1, 1], legs: [-1, -1], face: 1, mood: 'laugh', ...more.pose },
                wear: { child: size < 0.6, ...more.wear },
              });
            });
          };
          const pet = (n: number, along: number, left: boolean) => {
            if (own[n] > surfers) return;
            on(along, (q) => {
              board(q, ...plank(1, n));
              q.at(0, -0.04, 0.46, (r) => cat(r, look, coats[wrap(place + n, 3)], 'sit', own[6] < 0.5 ? 'happy' : 'awake', pink), 0, left, 0.03);
            });
          };
          const crest = cloth.length * 0.6;
          if (story === 0) {
            rider(1, 0.62, true, 0.56);
            pet(2, crest * 0.68, true);
            on(crest * 1.06, (q) => q.at(0, 0.02, 1, (r) => vase(r, distinct(field, [white, t.sky, line], 90), distinct(white, [t.blue, t.red, line], 90), t.green, [t.red, t.gold, pink]), 0.3));
          } else if (story === 1) {
            if (own[2] <= surfers) longDog(p, cloth, 0.66, crest * 1.02, distinct(field, furs, 80), distinct(field, [t.red, t.gold, white], 90));
            rider(1, crest * 1.14, true, 0.5);
          } else if (story === 2) {
            // The aunt on the tea table
            rider(1, 0.6, true, 0.5);
            on(crest * 0.74, (q) => {
              const wood = distinct(field, [t.brown, cream, line], 80);
              for (const s of [-1, 1]) q.limb(deep(look, wood, 0.15), [[s * 0.14, -0.15], [s * 0.2, 0]], [0.022, 0.018]);
              q.ball(wood, 0, -0.17, 0.3, 0.06);
              q.box(wood, -0.3, -0.18, 0.6, 0.04, 0.02);
            });
            if (own[2] <= surfers) on(crest * 0.74, (q) => folk(q, folkAt(row, col, 2), field, 0, -0.19, 0.76, 'cheer', {
              colors: paint,
              floating: true,
              mirror: true,
              pose: { hip: [-0.02, -0.42], neck: [0.04, -0.74], hands: [[-0.28, -0.72], [0.3, -0.82]], feet: [[-0.13, -0.03], [0.13, -0.03]], arms: [1, 1], legs: [-1, -1], face: 1, mood: 'laugh' },
              wear: { style: 2, legs: 'skirt', hair: distinct(look.skins[0], [lerpColor(ink, look.pale, 0.72), ink], 60), sleeve: 0.95, build: 1.25 },
              extra: { held: [null, (h) => {
                h.ball(white, 0.01, -0.02, 0.09, 0.022);
                h.form(white, (c) => {
                  c.moveTo(-0.05, -0.1);
                  c.quadraticCurveTo(-0.045, -0.03, 0.01, -0.03);
                  c.quadraticCurveTo(0.065, -0.03, 0.07, -0.1);
                  c.closePath();
                });
              }] },
            }));
            pet(3, crest * 1.12, true);
          } else {
            pet(1, 0.6, true);
            rider(2, crest * 0.7, true, 0.62);
            rider(3, crest * 1.1, true, 0.5);
          }
        });
      }
    }
    ctx.restore();
  },
};
