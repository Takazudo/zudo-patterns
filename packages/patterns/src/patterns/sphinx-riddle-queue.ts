import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sphinxSize', label: 'Sphinx Size', min: 0.85, max: 1.12, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'queueLength', label: 'Queue Length', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'headCloths', label: 'Head Cloths', min: 2, max: 8, step: 1, defaultValue: 8 },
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

// ── Palette ─────────

/** Named tones of the palette. With a single foreground colour they are steps between ink and pale. */
interface Paint {
  by: (level: number) => string;
  /** The palette's colour closest to a hue, at a brightness; `mono` is the step for a single colour */
  hue: (hue: number, level: number, mono?: number) => string;
  line: string;
  white: string;
  cream: string;
  bright: string[];
}

function paintOf(look: Look): Paint {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const hue = (h: number, level: number, mono = level) => (single ? by(mono) : near(look, h, level));
  const white = lerpColor(pale, '#ffffff', single ? 0 : 0.45);
  return {
    by,
    hue,
    line: lerpColor(ink, hue(20, 0.2), 0.3),
    white,
    cream: lerpColor(pale, hue(38, 0.84, 0.94), 0.5),
    bright: single ? [by(0.88), by(0.34), by(0.66), by(0.5), by(0.78), by(0.24)] : [hue(4, 0.52), hue(44, 0.68), hue(208, 0.42), hue(158, 0.46), hue(300, 0.44), hue(20, 0.7)],
  };
}
const from = <T,>(list: readonly T[], i: number): T => list[wrap(Math.floor(i), list.length)];
type Stance = 'stand' | 'wave' | 'cheer' | 'hips' | 'reach' | 'up' | 'walk' | 'think' | 'seat' | 'floor' | 'climb' | 'shrug';

/** Common ways to stand, with the feet on y = 0. Who has a `seat` sits on y = 0 with the legs below. */
const STANCES: Record<Stance, Pose> = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.46], [0.15, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.48], [0.25, -0.98]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'laugh', arms: [1, 1] },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.24, -0.98], [0.24, -0.98]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh', arms: [-1, 1] },
  hips: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.52], [0.1, -0.52]], feet: [[-0.09, 0], [0.09, 0]], face: 0 },
  reach: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.27, -0.76], [0.29, -0.68]], feet: [[-0.09, 0], [0.09, 0]] },
  up: { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.2, -0.99], [0.26, -0.94]], feet: [[-0.09, 0], [0.09, 0]], nod: -0.2 },
  walk: { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[0.17, -0.55], [-0.12, -0.5]], feet: [[-0.16, -0.02], [0.15, 0]] },
  think: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.12, -0.58], [0.1, -0.79]], feet: [[-0.07, 0], [0.07, 0]], nod: 0.1, mood: 'puff' },
  seat: { hip: [0, -0.05], neck: [0, -0.37], hands: [[0.24, -0.24], [0.26, -0.2]], feet: [[0.2, 0.2], [0.24, 0.2]] },
  floor: { hip: [0, -0.07], neck: [-0.03, -0.39], hands: [[0.2, -0.26], [0.24, -0.22]], feet: [[0.34, -0.03], [0.38, -0.03]] },
  climb: { hip: [0, -0.42], neck: [0.03, -0.74], hands: [[0.17, -0.94], [0.19, -0.78]], feet: [[0.14, -0.12], [0.1, 0.02]], nod: -0.15 },
  shrug: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.25, -0.64], [0.25, -0.64]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'open' },
};// ── The sphinx, about two units wide, with its paws on y = 0 ─────────

interface Stone {
  body: string;
  shade: string;
  light: string;
  cloth: readonly [string, string];
  design: number;
  face: number;
  collar: readonly string[];
}

function sphinx(pen: Pen, look: Look, { body, shade, light, cloth, design, face, collar }: Stone, line: string) {
  const [one, two] = cloth;
  // Back, haunch and tail lie to one side
  pen.limb(body, [[0.96, -0.12], [1.12, -0.3], [1.02, -0.52], [1.16, -0.64]], [0.045, 0.042, 0.04, 0.03]);
  pen.ball(shade, 1.16, -0.66, 0.06, 0.08, 0.5);
  pen.blob(shade, [[0, -0.7], [0.5, -0.74], [0.92, -0.6], [1.04, -0.2], [0.96, 0], [0, 0]]);
  pen.blob(body, [[0.5, -0.5], [0.84, -0.52], [0.98, -0.22], [0.9, 0], [0.5, 0], [0.42, -0.24]]);
  pen.box(body, 0.52, -0.13, 0.5, 0.15, 0.07);
  // Chest
  pen.blob(body, [[-0.4, -0.72], [0.4, -0.72], [0.5, -0.3], [0.44, 0], [-0.44, 0], [-0.5, -0.3]]);
  const chest = (c: Ctx) => traceSmooth(c, [[-0.34, -0.74], [0.34, -0.74], [0.42, -0.4], [0, -0.2], [-0.42, -0.4]]);
  for (let i = 3; i >= 0; i--) pen.form(from(collar, i), (c) => {
    c.arc(0, -0.8, 0.26 + i * 0.09, 0.02, Math.PI - 0.02);
    c.closePath();
  }, 0.012);
  pen.clip(chest, () => {
    for (let i = 0; i < 7; i++) pen.disc(from(collar, 1), ...polar(0.49, 0.25 + i * 0.44, 0, -0.8), 0.022);
  });
  // Head cloth: a dome and two lappets
  const outline = (c: Ctx) => {
    c.moveTo(-0.34, -1.44);
    c.bezierCurveTo(-0.2, -1.62, 0.2, -1.62, 0.34, -1.44);
    c.quadraticCurveTo(0.44, -1.2, 0.62, -0.88);
    c.quadraticCurveTo(0.6, -0.78, 0.44, -0.76);
    c.lineTo(0.42, -0.36);
    c.lineTo(0.2, -0.36);
    c.lineTo(0.2, -0.8);
    c.lineTo(-0.2, -0.8);
    c.lineTo(-0.2, -0.36);
    c.lineTo(-0.42, -0.36);
    c.lineTo(-0.44, -0.76);
    c.quadraticCurveTo(-0.6, -0.78, -0.62, -0.88);
    c.quadraticCurveTo(-0.44, -1.2, -0.34, -1.44);
  };
  pen.form(one, outline);
  pen.clip(outline, () => {
    const flatRows = (y0: number, y1: number) => {
      for (let y = y0; y < y1; y += 0.11) pen.flat(two, -0.7, y, 1.4, 0.05);
    };
    if (design === 0) {
      for (let i = 0; i < 14; i++) pen.facet(two, [0, -1.36], polar(1, Math.PI + i * 0.2464 - 0.16, 0, -1.36), polar(1, Math.PI + i * 0.2464 - 0.05, 0, -1.36));
      for (let i = 0; i < 9; i++) for (const s of [-1, 1]) pen.facet(two, [0, -1.4], [s * 1.1, -1.24 + i * 0.13], [s * 1.1, -1.18 + i * 0.13]);
      flatRows(-0.74, -0.3);
    } else if (design === 1) flatRows(-1.56, -0.3);
    else if (design === 2) for (let i = 0; i < 13; i++) pen.stroke(two, 0.045, (c) => {
      for (const [k, x] of [-0.7, -0.35, 0, 0.35, 0.7].entries()) c.lineTo(x, -1.5 + i * 0.12 + (k % 2 ? 0.12 : 0));
    });
    else if (design === 3) for (let i = 0; i < 60; i++) pen.disc(two, ((i % 9) - 4) * 0.15 + (Math.floor(i / 9) % 2) * 0.075, -1.5 + Math.floor(i / 9) * 0.17, 0.038);
    else if (design === 4) for (let i = -5; i < 6; i++) pen.flat(two, i * 0.13 - 0.03, -1.7, 0.06, 1.5);
    else if (design === 5) for (let i = 0; i < 60; i++) {
      const [x, y] = [((i % 9) - 4) * 0.15 + (Math.floor(i / 9) % 2) * 0.075, -1.5 + Math.floor(i / 9) * 0.17];
      pen.facet(two, [x, y - 0.07], [x + 0.055, y], [x, y + 0.07], [x - 0.055, y]);
    }
    else if (design === 6) for (let i = 1; i < 9; i++) pen.arc(two, 0.045, 0, -1.02, 0.36 + i * 0.105 - 0.1, 0, TAU);
    else for (let i = 0; i < 40; i++) {
      const [x, y] = [((i % 8) - 3.5) * 0.17 + (Math.floor(i / 8) % 2) * 0.085, -1.5 + Math.floor(i / 8) * 0.25];
      pen.facet(two, [x - 0.08, y + 0.1], [x, y - 0.08], [x + 0.08, y + 0.1]);
    }
  });
  // Face
  for (const s of [-1, 1]) pen.ball(body, s * 0.33, -1.04, 0.07, 0.1);
  const cheeks = [0.3, 0.34, 0.28, 0.33, 0.31, 0.35][face];
  pen.form(light, (c) => {
    c.moveTo(-cheeks, -1.32);
    c.bezierCurveTo(-cheeks - 0.05, -0.92, -0.2, -0.7, 0, -0.7);
    c.bezierCurveTo(0.2, -0.7, cheeks + 0.05, -0.92, cheeks, -1.32);
    c.quadraticCurveTo(0, -1.42, -cheeks, -1.32);
  });
  pen.form(two, (c) => {
    c.moveTo(-0.35, -1.3);
    c.quadraticCurveTo(0, -1.42, 0.35, -1.3);
    c.lineTo(0.34, -1.38);
    c.quadraticCurveTo(0, -1.51, -0.34, -1.38);
    c.closePath();
  });
  const ink = distinct(light, [look.ink, look.pale], 90);
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.14, -1.11];
    if (face === 0 || face === 4) {
      // Half asleep
      pen.arc(ink, 0.03, x, y - 0.02, 0.07, 0.1, Math.PI - 0.1);
      pen.line(ink, 0.026, [x + s * 0.06, y], [x + s * 0.13, y - 0.02]);
    } else if (face === 2) pen.arc(ink, 0.03, x, y + 0.03, 0.065, Math.PI * 1.08, Math.PI * 1.92);
    else {
      pen.disc(ink, x + (face === 3 ? 0.03 : 0), y, 0.034, 0.045);
      pen.stroke(ink, 0.024, (c) => {
        c.moveTo(x - 0.08, y + 0.02);
        c.quadraticCurveTo(x, y - 0.1, x + 0.08, y + 0.02);
      });
      pen.line(ink, 0.024, [x + s * 0.08, y + 0.01], [x + s * 0.14, y + 0.02]);
    }
    const brow = face === 3 && s > 0 ? 0.05 : face === 5 ? s * 0.0 - 0.02 : 0;
    pen.stroke(ink, 0.03, (c) => {
      c.moveTo(x - 0.075, y - 0.1 - brow);
      c.quadraticCurveTo(x, y - 0.15 - brow, x + 0.075, y - 0.1 - brow);
    });
  }
  pen.curve(lerpColor(light, line, 0.5), 0.024, [[0.02, -1.08], [0.055, -0.97], [-0.03, -0.955]]);
  if (face === 1) pen.disc(ink, 0, -0.85, 0.06, 0.05);
  else if (face === 3) pen.curve(ink, 0.028, [[-0.09, -0.85], [0.02, -0.84], [0.1, -0.88]]);
  else if (face === 5) pen.curve(ink, 0.028, [[-0.09, -0.83], [0, -0.87], [0.09, -0.83]]);
  else pen.arc(ink, 0.028, 0, -0.94, 0.12, 0.2 * Math.PI, 0.8 * Math.PI);
  if (face === 4 || face === 1) {
    pen.poly(one, [[-0.05, -0.74], [0.05, -0.74], [0.07, -0.52], [-0.07, -0.52]]);
    for (const y of [-0.69, -0.63, -0.57]) pen.line(two, 0.018, [-0.05, y], [0.05, y]);
  }
}

/** The long paws, drawn after the queue that stands behind them */
function paws(pen: Pen, body: string, light: string, line: string) {
  for (const s of [-1, 1]) {
    pen.box(body, s * 0.44 - 0.16, -0.3, 0.32, 0.38, [0.12, 0.12, 0.14, 0.14]);
    pen.box(light, s * 0.44 - 0.18, -0.08, 0.36, 0.2, 0.09);
    for (const x of [-0.06, 0.06]) pen.line(line, 0.014, [s * 0.44 + x, 0.01], [s * 0.44 + x, 0.1]);
  }
}

function camel(pen: Pen, look: Look, body: string, dark: string, cloth: string, trim: string) {
  for (const x of [-0.3, 0.22]) pen.limb(dark, [[x + 0.06, -0.5], [x + 0.08, -0.24], [x + 0.06, -0.02]], [0.06, 0.035, 0.04]);
  pen.limb(dark, [[-0.42, -0.62], [-0.52, -0.44], [-0.5, -0.36]], [0.02, 0.018, 0.034]);
  pen.blob(body, [[-0.44, -0.62], [-0.2, -0.74], [0, -1.02], [0.18, -0.74], [0.36, -0.66], [0.4, -0.5], [0.1, -0.4], [-0.36, -0.42]]);
  pen.limb(body, [[0.3, -0.56], [0.5, -0.5], [0.58, -0.76], [0.56, -0.98]], [0.1, 0.085, 0.07, 0.06]);
  for (const x of [-0.34, 0.26]) pen.limb(body, [[x, -0.5], [x - 0.02, -0.24], [x, -0.02]], [0.07, 0.04, 0.045]);
  pen.blob(body, [[0.5, -1.1], [0.62, -1.14], [0.86, -1.02], [0.86, -0.92], [0.62, -0.9], [0.5, -0.96]]);
  pen.poly(body, [[0.5, -1.08], [0.47, -1.2], [0.57, -1.12]]);
  pen.poly(cloth, [[-0.18, -0.82], [0, -1.05], [0.17, -0.82], [0.2, -0.5], [-0.2, -0.5]]);
  for (const y of [-0.78, -0.62]) pen.line(trim, 0.035, [-0.17, y], [0.17, y]);
  const ink = distinct(body, [look.ink, look.pale], 90);
  pen.arc(ink, 0.02, 0.65, -1.04, 0.036, 0.1, Math.PI - 0.1);
  pen.curve(ink, 0.016, [[0.84, -0.95], [0.75, -0.94], [0.68, -0.98]]);
}

// scheme-mode: semantic — bg tints the sky, foregrounds for stone, cloths and travellers
export const sphinxRiddleQueue: PatternGenerator = {
  name: 'sphinx-riddle-queue',
  displayName: 'Sphinx Riddle Queue',
  description:
    'The sphinx has one riddle left and everybody knows it: the queue between the great paws pretends to think, a camel carries the answer on a card, a small sphinx practises on a beetle, and one visitor only asks where the exit is.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const sphinxSize = getParam(options, paramDefs, 'sphinxSize');
    const queueLength = getParam(options, paramDefs, 'queueLength');
    const headCloths = Math.round(getParam(options, paramDefs, 'headCloths'));

    const look = lookOf(bg, fgColors);
    const { ink, single, night } = look;
    const paint = paintOf(look);
    const { by, hue, line, white, cream, bright } = paint;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3, 76);
    const [slideX, slideY, firstDesign, firstFace, firstStory] = rolls(forkRand(rand), 5);
    const stoneAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.36, 2.16];
    const [offX, offY] = [(slideX - 0.5) * across, 0.62 + (slideY - 0.5) * 0.7];

    const skies = night ? [lerpColor(bg, hue(250, 0.3, 0.3), 0.4), lerpColor(bg, hue(10, 0.34, 0.4), 0.45)] : [lerpColor(bg, hue(24, 0.74, 0.86), 0.6), lerpColor(bg, hue(195, 0.74, 0.76), 0.5)];
    const sand = night ? hue(34, 0.46, 0.44) : hue(42, 0.78, 0.86);
    const sandLow = lerpColor(sand, hue(24, 0.5, 0.5), 0.34);
    const gold = hue(44, 0.72, 0.92);
    const stones = [hue(32, 0.6, 0.68), hue(20, 0.54, 0.54), hue(40, 0.66, 0.78)];
    const cloths: readonly (readonly [string, string])[] = single
      ? [[by(0.3), white], [white, by(0.35)], [by(0.55), ink], [ink, by(0.85)]]
      : [
          [hue(208, 0.34), gold],
          [hue(4, 0.46), cream],
          [cream, hue(158, 0.4)],
          [gold, hue(4, 0.44)],
          [hue(170, 0.46), white],
          [hue(300, 0.36), gold],
          [white, hue(208, 0.36)],
          [ink, hue(24, 0.66)],
        ];

    for (let row = Math.floor((-halfY - offY) / down) - 1; (row - 1) * down + offY < halfY + 0.2; row++) {
      // y is where the paws lie
      const y = row * down + offY;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const cols = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const sky = from(skies, row);

      // ── Sky, sun, pyramids, dunes ─────────
      const top = y - down + 0.44;
      pen.flat(sky, -halfX - 0.1, top, halfX * 2 + 0.2, down);
      for (let col = cols[0]; col <= cols[1]; col++) {
        const own = rolls(stoneAt(row, col, 5), 4);
        const x = (col + 0.5) * across + shift + 0.12;
        pen.disc(lerpColor(sky, hue(20, 0.62, 0.95), 0.34), x + 0.1, y - 1.02, 0.46);
        pen.disc(lerpColor(sky, hue(14, 0.6, 1), 0.72), x + 0.1, y - 1.02, 0.33);
        for (const [dx, w] of [[-0.34 + own[0] * 0.2, 0.42 + own[1] * 0.14], [0.3 + own[2] * 0.2, 0.3 + own[3] * 0.1]]) {
          const tip = y - 0.18 - w * 1.36;
          pen.facet(lerpColor(sand, hue(24, 0.6, 0.6), 0.45), [x + dx - w, y - 0.1], [x + dx, tip], [x + dx + w * 0.24, y - 0.1]);
          pen.facet(lerpColor(sand, hue(18, 0.4, 0.4), 0.62), [x + dx, tip], [x + dx + w, y - 0.1], [x + dx + w * 0.24, y - 0.1]);
        }
      }
      pen.form(lerpColor(sand, white, 0.16), (c) => {
        c.moveTo(-halfX - 0.4, y + 0.6);
        for (let i = 0; i <= 24; i++) {
          const x = -halfX - 0.3 + (i / 24) * (halfX * 2 + 0.6);
          c.lineTo(x, y - 0.3 + Math.sin((x - shift) * 2.1 + row) * 0.06);
        }
        c.lineTo(halfX + 0.4, y + 0.6);
        c.closePath();
      }, 0);
      pen.flat(sand, -halfX - 0.1, y - 0.02, halfX * 2 + 0.2, 0.6);
      pen.flat(sandLow, -halfX - 0.1, y + 0.3, halfX * 2 + 0.2, 0.16);
      for (let i = Math.floor((-halfX - shift) / 0.4) - 1; i * 0.4 + shift < halfX; i++) pen.arc(sandLow, 0.016, i * 0.4 + shift + wrap(i, 3) * 0.08, y + 0.2 + wrap(i * 2, 3) * 0.03, 0.08, Math.PI * 1.2, Math.PI * 1.8);

      for (let col = cols[0]; col <= cols[1]; col++) {
        const own = rolls(stoneAt(row, col), 4);
        const key = col * 3 + row * 5 + 60;
        const x = col * across + shift;
        const body = from(stones, col + row * 2);
        const pickOf = Math.floor((wrap(col * 3 + row * 5 + Math.floor(firstDesign * 8), 8) * headCloths) / 8);
        const stone: Stone = {
          body,
          shade: lerpColor(body, line, 0.26),
          light: lerpColor(body, white, 0.34),
          cloth: from(cloths, pickOf),
          design: pickOf,
          face: wrap(col * 5 + row * 7 + Math.floor(firstFace * 6), 6),
          collar: [gold, hue(4, 0.48, 0.3), hue(208, 0.4, 0.55), hue(170, 0.5, 0.8)],
        };
        const flip = own[0] < 0.5;
        pen.at(x, y, sphinxSize, (p) => sphinx(p, look, stone, line), 0, flip);
        // Who stands between the paws and answers
        const story = wrap(col + row * 2 + Math.floor(firstStory * 5), 5);
        const wear = (k: number) => {
          const w = wearOf(look, guestAt(row, col, k), body, [hue(4, 0.5, 0.2), hue(208, 0.4, 0.3), white, hue(158, 0.42, 0.4), hue(300, 0.44, 0.1)]);
          return { ...w, hat: from(['straw', 'turban', 'none', 'scarf', 'cap', 'veil', 'none'] as const, key + k * 2) };
        };
        if (story === 1) {
          // A small sphinx practises on a beetle
          const small: Stone = { ...stone, body: lerpColor(body, white, 0.3), cloth: from(cloths, pickOf + 3), design: wrap(pickOf + 1, 8), face: 1 };
          pen.at(x - 0.02, y + 0.16, 0.3, (p) => {
            sphinx(p, look, small, line);
            paws(p, small.body, small.light, line);
          }, 0, flip, 0.03);
          pen.at(x + (flip ? -0.1 : 0.1), y + 0.31, 1, (p) => {
            for (const s of [-0.05, 0, 0.05]) p.line(ink, 0.012, [s, 0], [s * 1.5, 0.05]);
            p.ball(hue(158, 0.36, 0.1), 0, 0, 0.075, 0.05);
            p.ball(ink, 0.08, 0.005, 0.03);
            p.line(gold, 0.012, [-0.05, -0.02], [0.03, -0.03]);
          }, 0, flip);
        } else {
          const pose = from([STANCES.think, STANCES.shrug, STANCES.wave, STANCES.hips], key);
          pen.at(x, y + 0.1, 0.54, (p) => drawPerson(p, wear(9), pose), 0, own[1] < 0.5);
        }
        pen.at(x, y, sphinxSize, (p) => paws(p, stone.body, stone.light, line));
      }

      // ── The queue along the paws ─────────
      for (let col = cols[0]; col <= cols[1]; col++) {
        const key = col * 3 + row * 5 + 60;
        const x = col * across + shift;
        const body = from(stones, col + row * 2);
        const story = wrap(col + row * 2 + Math.floor(firstStory * 5), 5);
        const wear = (k: number) => {
          const w = wearOf(look, guestAt(row, col, k), body, [hue(4, 0.5, 0.2), hue(208, 0.4, 0.3), white, hue(158, 0.42, 0.4), hue(300, 0.44, 0.1)]);
          return { ...w, hat: from(['straw', 'turban', 'none', 'scarf', 'cap', 'veil', 'none'] as const, key + k * 2) };
        };
        const bubble = (bx: number, by2: number, s: number, draw: (p: Pen) => void) => pen.at(bx, by2, 1, (p) => {
          p.form(white, (c) => {
            c.roundRect(-0.17, -0.3, 0.34, 0.27, 0.08);
          });
          p.poly(white, [[-0.04, -0.04], [0.06, -0.04], [0.03, 0.05]], 0);
          draw(p);
        }, 0, s < 0);
        const places = 5;
        for (let k = 0; k < places; k++) {
          const mine = rolls(guestAt(row, col, k, 1), 4);
          const px = x + 0.18 + ((k + 0.5) / places) * across + (mine[0] - 0.5) * 0.12 + (k === 0 ? 0.06 : 0);
          const py = y + 0.4 + (k % 2) * 0.035;
          if (mine[1] > queueLength) continue;
          if (story === 2 && k === 2) {
            // The answer, on a card
            const hump = hue(30, 0.56, 0.5);
            pen.disc(withAlpha(line, 0.18), px, py, 0.34, 0.045);
            pen.at(px, py, 0.66, (p) => {
              camel(p, look, hump, lerpColor(hump, line, 0.24), from(bright, key), gold);
              p.line(line, 0.024, [0.78, -0.92], [0.8, -0.78]);
              p.box(white, 0.62, -0.8, 0.38, 0.28, 0.02);
              // A figure that walks: the answer everybody knows
              p.disc(ink, 0.81, -0.72, 0.032);
              p.line(ink, 0.03, [0.81, -0.68], [0.81, -0.62]);
              for (const s of [-1, 1]) p.line(ink, 0.024, [0.81, -0.62], [0.81 + s * 0.05, -0.55]);
            }, 0, false, 0.022);
            continue;
          }
          if (story === 2 && (k === 1 || k === 3)) continue;
          const child = mine[2] < 0.2;
          const outfit = wear(k);
          const pose = story === 3 && k === 2 ? STANCES.shrug : from([STANCES.think, STANCES.walk, STANCES.think, STANCES.stand, STANCES.hips, STANCES.up], k + Math.floor(mine[3] * 6));
          pen.disc(withAlpha(line, 0.18), px, py, 0.12, 0.03);
          pen.at(px, py, child ? 0.44 : 0.6, (p) => drawPerson(p, { ...outfit, child, style: child && outfit.style === 6 ? 0 : outfit.style }, pose), 0, true);
          if (story === 3 && k === 2) bubble(px + 0.2, py - 0.66, 1, (p) => {
            // Where is the way out?
            p.box(hue(24, 0.42, 0.4), -0.1, -0.26, 0.11, 0.18, 0.01, 0.01);
            p.disc(gold, -0.02, -0.165, 0.012);
            p.line(ink, 0.02, [0.03, -0.17], [0.12, -0.17]);
            p.line(ink, 0.02, [0.085, -0.205], [0.12, -0.17], [0.085, -0.135]);
          });
          else if (k === 4 && story === 0) bubble(px + 0.16, py - 0.66, 1, (p) => {
            for (const u of [-0.08, 0, 0.08]) p.disc(line, u, -0.165, 0.024);
          });
        }
      }
    }
    ctx.restore();
  },
};
