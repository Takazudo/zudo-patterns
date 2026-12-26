import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ropeSize', label: 'Rope Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'knotKinds', label: 'Knot Kinds', min: 3, max: 10, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'sailors', label: 'Sailors', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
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
};

function coatsOf(look: Look, { by, hue, line, white }: Paint): readonly Coat[] {
  const { ink, pale, single } = look;
  const cream = lerpColor(pale, hue(34, 0.86, 1), 0.3);
  const [ginger, grey, brown] = [hue(26, 0.6, 0.66), single ? by(0.46) : by(0.52), hue(22, 0.36, 0.3)];
  const [lime, sky] = [single ? white : hue(70, 0.72), hue(195, 0.74, 0.75)];
  return [
    { base: ginger, mark: lerpColor(ginger, line, 0.34), second: white, belly: cream, eye: lime, kind: 'tabby' },
    { base: lerpColor(ink, brown, 0.3), mark: ink, second: grey, belly: white, eye: lime, kind: 'bib' },
    { base: white, mark: lerpColor(ink, brown, 0.35), second: ginger, belly: white, eye: sky, kind: 'patches' },
    { base: grey, mark: lerpColor(grey, line, 0.4), second: white, belly: lerpColor(grey, white, 0.55), eye: lime, kind: 'plain' },
    { base: cream, mark: brown, second: brown, belly: cream, eye: sky, kind: 'mask' },
    { base: lerpColor(grey, white, 0.35), mark: lerpColor(grey, line, 0.45), second: white, belly: white, eye: lime, kind: 'tabby' },
    { base: lerpColor(ginger, cream, 0.5), mark: brown, second: brown, belly: cream, eye: sky, kind: 'spots' },
    { base: white, mark: ginger, second: ginger, belly: white, eye: sky, kind: 'cap' },
  ];
}// ── Ropes and knots ─────────

type Twine = readonly [string, string, string];

/** A rope in two tones: a dark rim, the rope, and slanted strands of the second tone */
function rope(pen: Pen, [main, strand, rim]: Twine, points: readonly Dot[], width: number, ends: CanvasLineCap = 'round') {
  const { ctx, pixel } = pen;
  const lay = (color: string, w: number) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    ctx.stroke();
  };
  ctx.lineJoin = 'round';
  ctx.lineCap = ends;
  ctx.beginPath();
  for (const point of points) ctx.lineTo(...point);
  lay(rim, width + Math.max(0.026, 2 / pixel));
  lay(main, width);
  if (width * pixel < 3.5) return;
  ctx.lineCap = 'butt';
  ctx.setLineDash([width * 0.5, width * 0.62]);
  lay(strand, width * 0.8);
  ctx.setLineDash([]);
}

/** A knot in a box of about two units. The line goes over and under itself in turn. */
interface Knot {
  points: Dot[];
  /** Places where the line lies on top, as indices into `points` */
  over: number[];
}
function knotOf(curve: (t: number) => Dot, steps: number, closed: boolean): Knot {
  const points = Array.from({ length: steps + 1 }, (_, i) => curve(i / steps));
  const hits: number[] = [];
  for (let i = 0; i < steps; i++) for (let j = i + 2; j < steps; j++) {
    if (closed && i === 0 && j === steps - 1) continue;
    const [a, b, c, d] = [points[i], points[i + 1], points[j], points[j + 1]];
    const cross = (p: Dot, q: Dot, r: Dot) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) hits.push(i, j);
  }
  hits.sort((a, b) => a - b);
  return { points, over: hits.filter((_, i) => i % 2 === 0) };
}
const spline = (dots: readonly Dot[]) => (t: number): Dot => {
  const list = sampleLimb(dots, [0], 12);
  const at = t * (list.length - 1);
  const i = Math.min(list.length - 2, Math.floor(at));
  return [mix(list[i][0], list[i + 1][0], at - i), mix(list[i][1], list[i + 1][1], at - i)];
};
const KNOTS: readonly (() => Knot)[] = [
  // Overhand, figure of eight, trefoil, five leaves, Turk's head, double coin, pretzel, long mat, bow, six leaves
  () => knotOf(spline([[-1.3, 0.5], [-0.5, 0.4], [0.5, -0.1], [0.5, -0.8], [-0.4, -0.8], [-0.5, -0.1], [0.4, 0.4], [1.3, 0.5]]), 84, false),
  () => knotOf(spline([[-1.3, 0.1], [-0.3, 0.3], [0.8, 0.6], [0.9, -0.5], [0, -0.1], [-0.8, 0.6], [-0.9, -0.5], [0.1, -0.35], [1.3, 0.1]]), 96, false),
  () => knotOf((t) => [(Math.sin(t * TAU) + 2 * Math.sin(2 * t * TAU)) * 0.33, (Math.cos(t * TAU) - 2 * Math.cos(2 * t * TAU)) * 0.33], 90, true),
  () => knotOf((t) => polar(0.68 + 0.32 * Math.cos(5 * t * TAU), 2 * t * TAU - Math.PI / 2), 120, true),
  () => knotOf((t) => polar(0.68 + 0.34 * Math.cos(4 * t * TAU), 3 * t * TAU), 150, true),
  () => knotOf((t) => [Math.sin(3 * t * TAU + 0.8) * 0.95, Math.sin(2 * t * TAU) * 0.72], 120, true),
  () => knotOf(spline([[-0.3, 1.2], [0.1, 0.4], [0.9, -0.2], [0.6, -0.85], [0, -0.2], [-0.6, -0.85], [-0.9, -0.2], [-0.1, 0.4], [0.3, 1.2]]), 96, false),
  () => knotOf((t) => [Math.sin(4 * t * TAU + 0.6) * 1, Math.sin(3 * t * TAU) * 0.72], 170, true),
  () => knotOf(spline([[-0.6, 1], [0.1, 0.1], [0.9, -0.5], [1, 0.2], [0, 0], [-1, 0.2], [-0.9, -0.5], [-0.1, 0.1], [0.6, 1]]), 100, false),
  () => knotOf((t) => polar(0.62 + 0.4 * Math.sin(3 * t * TAU), 2 * t * TAU), 120, true),
];
function drawKnot(pen: Pen, knot: Knot, twine: Twine, width: number) {
  rope(pen, twine, knot.points, width);
  const reach = Math.max(1, Math.round((knot.points.length * width) / 9));
  for (const i of knot.over) rope(pen, twine, knot.points.slice(Math.max(0, i - reach), i + reach + 2), width, 'butt');
}

// ── Ship cats, one unit tall ─────────

interface Crew {
  coat: Coat;
  shirt: string;
  stripe: string;
  scarf: string;
  hat: number;
  pink: string;
  mood: Doze;
}
interface CatPose {
  hip: Dot;
  neck: Dot;
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  tail: readonly Dot[];
  nod?: number;
}
const CAT_POSES: Record<'climb' | 'hang' | 'sit' | 'stand' | 'leap' | 'pull', CatPose> = {
  climb: { hip: [0, -0.3], neck: [0.02, -0.64], hands: [[-0.2, -0.98], [0.22, -0.86]], feet: [[-0.16, -0.06], [0.18, 0.02]], tail: [[0, -0.24], [0.26, -0.1], [0.42, -0.3], [0.36, -0.52]], nod: 0.1 },
  hang: { hip: [0, -0.34], neck: [0, -0.68], hands: [[-0.09, -1.16], [0.09, -1.16]], feet: [[-0.1, 0.04], [0.12, 0]], tail: [[0, -0.28], [0.2, -0.14], [0.14, 0.12], [0.3, 0.2]] },
  sit: { hip: [0, -0.1], neck: [0, -0.44], hands: [[-0.17, -0.08], [0.17, -0.08]], feet: [[-0.14, 0.18], [0.14, 0.18]], tail: [[0.06, -0.06], [0.3, 0.06], [0.34, 0.3], [0.5, 0.34]] },
  stand: { hip: [0, -0.28], neck: [0, -0.62], hands: [[-0.28, -0.76], [0.28, -0.8]], feet: [[-0.1, 0], [0.1, 0]], tail: [[0.04, -0.24], [0.28, -0.14], [0.4, -0.34], [0.34, -0.54]] },
  leap: { hip: [-0.18, -0.28], neck: [0.12, -0.5], hands: [[0.36, -0.86], [0.52, -0.66]], feet: [[-0.46, -0.06], [-0.34, 0.08]], tail: [[-0.2, -0.3], [-0.46, -0.4], [-0.5, -0.66], [-0.68, -0.72]], nod: -0.3 },
  pull: { hip: [-0.06, -0.28], neck: [-0.14, -0.6], hands: [[0.24, -0.56], [0.3, -0.48]], feet: [[0.12, 0], [-0.16, 0]], tail: [[-0.08, -0.22], [-0.34, -0.12], [-0.46, -0.34], [-0.4, -0.54]] },
};
function sailorCat(pen: Pen, look: Look, { coat, shirt, stripe, scarf, hat, pink, mood }: Crew, { hip, neck, hands, feet, tail, nod = 0 }: CatPose, held?: (pen: Pen) => void) {
  const { base, mark, belly, kind } = coat;
  const end = kind === 'mask' || kind === 'patches' || kind === 'cap' ? mark : base;
  const paw = kind === 'mask' ? mark : kind === 'bib' || kind === 'cap' ? belly : base;
  pen.limb(end, tail, [0.045, 0.045, 0.045, 0.034]);
  for (const s of [0, 1] as const) {
    const x = s ? 0.07 : -0.07;
    pen.limb(base, [[hip[0] + x, hip[1]], [mix(hip[0], feet[s][0], 0.5) + x * 1.2, mix(hip[1], feet[s][1], 0.5)], feet[s]], [0.085, 0.07, 0.05]);
    pen.ball(paw, feet[s][0], feet[s][1], 0.065, 0.05);
  }
  const [dx, dy] = [neck[0] - hip[0], neck[1] - hip[1]];
  const long = Math.hypot(dx, dy);
  pen.at(hip[0], hip[1], 1, (p) => {
    const body: Dot[] = [[-0.1, -long], [0.1, -long], [0.16, -long * 0.5], [0.15, 0.05], [0, 0.09], [-0.15, 0.05], [-0.16, -long * 0.5]];
    p.blob(shirt, body);
    p.clip((c) => traceSmooth(c, body), () => {
      for (let i = 0; i < 4; i++) p.flat(stripe, -0.2, -long + 0.05 + i * 0.1, 0.4, 0.048);
    });
  }, Math.atan2(dy, dx) + Math.PI / 2);
  const arms = () => {
    for (const s of [0, 1] as const) {
      const start: Dot = [neck[0] + (s ? 0.09 : -0.09), neck[1] + 0.07];
      const joint = elbow(start, hands[s], 0.2, 0.19, s === (hands[s][1] > start[1] ? 0 : 1) ? -1 : 1);
      pen.limb(base, [start, joint, hands[s]], [0.055, 0.05, 0.042]);
      pen.limb(shirt, [start, between(start, joint, 0.95)], [0.062, 0.058]);
      if (pen.pixel > 60) pen.line(stripe, 0.03, between(start, joint, 0.35), between(start, joint, 0.42));
      pen.ball(paw, hands[s][0], hands[s][1], 0.055);
    }
  };
  const raised = hands[0][1] < neck[1] - 0.3;
  if (raised) arms();
  pen.poly(scarf, [[neck[0] - 0.13, neck[1] - 0.02], [neck[0] + 0.13, neck[1] - 0.02], [neck[0], neck[1] + 0.13]]);
  pen.at(neck[0] + Math.sin(nod) * 0.14, neck[1] - 0.16, 0.19, (p) => {
    catHead(p, look, coat, mood, pink);
    if (hat === 1) {
      p.ball(scarf, 0, -0.82, 0.86, 0.3);
      p.ball(scarf, 0, -1.14, 0.12);
    } else if (hat === 2) {
      p.form(shirt, (c) => {
        c.moveTo(-0.74, -0.62);
        c.quadraticCurveTo(-0.6, -1.3, 0, -1.3);
        c.quadraticCurveTo(0.6, -1.3, 0.74, -0.62);
        c.quadraticCurveTo(0, -0.9, -0.74, -0.62);
      });
      p.stroke(stripe, 0.16, (c) => {
        c.moveTo(-0.72, -0.7);
        c.quadraticCurveTo(0, -0.98, 0.72, -0.7);
      });
    } else if (hat === 3) {
      p.blob(scarf, [[-1.02, -0.3], [-0.7, -0.92], [0, -1.06], [0.7, -0.92], [1.02, -0.3], [0, -0.66]]);
      for (const [x, y] of [[-0.5, -0.76], [0, -0.86], [0.5, -0.76]]) p.disc(shirt, x, y, 0.08);
    }
  }, nod, false, 0.1);
  if (!raised) arms();
  held?.(pen);
}

function gull(pen: Pen, white: string, grey: string, beak: string, ink: string) {
  pen.blob(grey, [[-0.1, -0.05], [-0.5, -0.5], [-0.95, -0.52], [-0.6, -0.2], [-0.3, 0.05]]);
  pen.blob(white, [[-0.62, 0.12], [-0.3, -0.08], [0.2, -0.14], [0.42, -0.24], [0.62, -0.12], [0.5, 0.08], [0.1, 0.2], [-0.3, 0.16]]);
  pen.poly(beak, [[0.6, -0.16], [0.86, -0.04], [0.58, -0.02]]);
  pen.disc(ink, 0.5, -0.13, 0.035);
  pen.blob(grey, [[0.14, -0.04], [0.1, -0.54], [0.4, -0.9], [0.44, -0.5], [0.34, 0]]);
}

// scheme-mode: semantic — bg tints the air, foregrounds for ropes, sails, flags and cats
export const sailRiggingCats: PatternGenerator = {
  name: 'sail-rigging-cats',
  displayName: 'Sail Rigging Cats',
  description:
    'The ship cats keep the ropes in order, and it shows: great knots everywhere, one hangs in a very fine one, a kitten has tied up the captain, the lookout chases a gull, and a sail has been scratched into a fringe.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ropeSize = getParam(options, paramDefs, 'ropeSize');
    const knotKinds = Math.round(getParam(options, paramDefs, 'knotKinds'));
    const sailors = getParam(options, paramDefs, 'sailors');

    const look = lookOf(bg, fgColors);
    const { ink, single, night } = look;
    const paint = paintOf(look);
    const { by, hue, line, white, cream, bright } = paint;
    const coats = coatsOf(look, paint);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.31, 76);
    const [slideX, slideY, firstKnot, firstStory, firstCoat] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const catsAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const bottom = height / getOversampleScale(options) / 2 / unit;
    const [across, down] = [1.9, 1.5];
    const offX = (slideX - 0.5) * across;
    // The sea stays at the lower edge, and the lowest yard keeps clear of it
    const offY = bottom - 0.56 - slideY * 0.3;

    const sky = night ? lerpColor(bg, hue(220, 0.3, 0.3), 0.55) : lerpColor(bg, hue(200, 0.74, 0.76), 0.55);
    const sailTones = night
      ? [hue(40, 0.5, 0.5), hue(210, 0.42, 0.4), hue(10, 0.44, 0.45)].map((c) => lerpColor(c, sky, 0.35))
      : [lerpColor(cream, sky, 0.1), lerpColor(hue(16, 0.8, 0.88), cream, 0.45), lerpColor(cream, white, 0.5)];
    const wood = hue(22, 0.34, 0.3);
    const twines: readonly Twine[] = single
      ? [[by(0.9), by(0.62), line], [by(0.6), by(0.9), line], [white, by(0.4), line]]
      : [[hue(40, 0.74), hue(28, 0.5), line], [hue(4, 0.52), cream, line], [cream, hue(208, 0.42), line], [hue(44, 0.72), hue(4, 0.48), line], [hue(158, 0.46), hue(44, 0.76), line]];
    const hemp = twines[0];
    const knots = KNOTS.map((make) => make());
    const thick = 0.062 * ropeSize;

    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const firstRow = Math.floor((-halfY - offY) / down) - 1;
    const firstCol = Math.floor((-halfX - offX) / across) - 1;
    const each = (visit: (x: number, y: number, col: number, row: number, story: number) => void) => {
      for (let row = firstRow; row <= 0; row++) for (let col = firstCol; col * across + offX - across < halfX; col++) {
        visit(col * across + offX, row * down + offY, col, row, wrap(col * 2 + row * 3 + Math.floor(firstStory * 6), 6));
      }
    };

    // ── Sails between the yards, large and pale ─────────
    each((x, y, col, row, story) => {
      const tone = from(sailTones, col + row * 2);
      const top = y + 0.06;
      const low = y + down - 0.2;
      if (story === 4) {
        // Scratched to a fringe
        pen.form(tone, (c) => {
          c.moveTo(x - 0.72, top);
          c.lineTo(x + 0.72, top);
          c.lineTo(x + 0.76, top + 0.42);
          for (let i = 0; i < 11; i++) {
            const [a, b] = [x + 0.76 - i * 0.138, x + 0.76 - (i + 1) * 0.138];
            const long = top + 0.82 + ((i * 7) % 5) * 0.075;
            c.quadraticCurveTo(a + 0.03, long - 0.2, a - 0.02 + (i % 2) * 0.05, long);
            c.quadraticCurveTo(b + 0.05, long - 0.24, b + 0.02, top + 0.46 + (i % 3) * 0.05);
          }
          c.closePath();
        });
      } else {
        const shape = (c: Ctx) => {
          c.moveTo(x - 0.72, top);
          c.lineTo(x + 0.72, top);
          c.quadraticCurveTo(x + 0.92, (top + low) / 2, x + 0.76, low);
          c.quadraticCurveTo(x, low - 0.3, x - 0.76, low);
          c.quadraticCurveTo(x - 0.92, (top + low) / 2, x - 0.72, top);
        };
        pen.form(tone, shape);
        pen.clip(shape, () => {
          if (wrap(col + row, 2)) for (const u of [-0.6, -0.12, 0.36]) pen.flat(lerpColor(tone, from([hue(4, 0.6, 0.6), hue(208, 0.55, 0.5)], col + row * 2), 0.28), x + u, top - 0.1, 0.24, 2);
          else pen.stroke(lerpColor(tone, line, 0.16), 0.014, (c) => {
            for (const u of [-0.42, 0, 0.42]) {
              c.moveTo(x + u, top);
              c.lineTo(x + u * 1.1, low);
            }
          });
        });
      }
    });

    // ── Masts, yards, ladders of rope ─────────
    for (let col = firstCol; col * across + offX - across < halfX; col++) {
      const x = col * across + offX;
      pen.box(wood, x - 0.055, -halfY - 0.3, 0.11, bottom + halfY + 0.4);
      pen.flat(lerpColor(wood, cream, 0.26), x - 0.036, -halfY - 0.3, 0.026, bottom + halfY + 0.4);
    }
    each((x, y, col, row) => {
      const mid = x + across / 2;
      // Shrouds run down to both sides as a ladder
      for (const s of [-1, 1]) {
        const [a, b]: [Dot, Dot] = [[x + s * 0.05, y - down + 0.1], [mid - (s < 0 ? across : 0) - s * 0.06, y - 0.02]];
        const inner: Dot = [x + s * 0.4, y - 0.02];
        for (let i = 2; i < 8; i++) {
          const [p, q] = [between(a, inner, i / 8), between(a, b, i / 8)];
          rope(pen, hemp, [p, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2 + 0.02], q], thick * 0.55);
        }
        rope(pen, hemp, [a, inner], thick * 0.8);
        rope(pen, hemp, [a, b], thick);
      }
      const twine = from(twines, col + row * 2);
      const sag = 0.24 + placeAt(row, col, 3)() * 0.14;
      const line2 = Array.from({ length: 13 }, (_, i): Dot => [x + (i / 12) * across, y - 0.98 + sag * 4 * (i / 12) * (1 - i / 12)]);
      rope(pen, twine, line2, thick);
    });
    each((x, y, col, row) => {
      pen.limb(lerpColor(wood, cream, 0.12), [[x - 0.92, y], [x, y], [x + 0.92, y]], [0.036, 0.058, 0.036]);
      for (const u of [-0.7, -0.44, 0.44, 0.7]) pen.box(from(twines, col + row)[0], x + u - 0.025, y - 0.062, 0.05, 0.13, 0.015, 0.009);
      pen.box(hemp[0], x - 0.09, y - 0.09, 0.18, 0.18, 0.03);
      for (const v of [-0.045, 0, 0.045]) pen.line(hemp[1], 0.014, [x - 0.08, y + v - 0.012], [x + 0.08, y + v + 0.012]);
    });

    // ── Knots where the ropes meet ─────────
    each((x, y, col, row, story) => {
      if (story === 0) return;
      const [mid, ky] = [x + across / 2, y - 0.98 + (0.24 + placeAt(row, col, 3)() * 0.14)];
      const kind = Math.floor((wrap(col * 3 + row * 7 + Math.floor(firstKnot * 10), 10) * knotKinds) / 10);
      const twine = from(twines, col + row * 2);
      pen.at(mid, ky, 0.25, (p) => drawKnot(p, knots[kind], twine, (thick * 1.25) / 0.25));
    });

    // ── The crew ─────────
    const crewOf = (k: number, roll: number, mood: Doze = 'awake'): Crew => {
      const coat = from(coats, k + firstCoat * 8);
      const shirt = distinct(coat.kind === 'bib' ? coat.base : lerpColor(coat.base, coat.mark, 0.2), [from([white, cream, hue(44, 0.76, 0.86)], k), white, hue(208, 0.4, 0.3)], 95);
      return { coat, shirt, stripe: distinct(shirt, [from([hue(208, 0.36, 0.3), hue(4, 0.48, 0.4), hue(158, 0.4, 0.2)], k), ink], 95), scarf: from(bright, k + 1), hat: Math.floor(roll * 4), pink: hue(355, 0.68, 0.62), mood };
    };
    each((x, y, col, row, story) => {
      const key = col * 3 + row * 5 + 70;
      const mid = x + across / 2;
      const own = rolls(catsAt(row, col), 8);
      const flip = own[7] < 0.5;
      // All of a row sit on the same side, so that nobody sits on a neighbour's place
      const side = placeAt(row, 7777)() < 0.5 ? 1 : -1;
      const put = (k: number, px: number, py: number, pose: keyof typeof CAT_POSES, size = 0.6, mood?: Doze, mirror = flip, held?: (p: Pen) => void) => {
        if (own[k] > sailors) return;
        pen.at(px, py, size, (p) => sailorCat(p, look, crewOf(key + k * 3, own[(k + 3) % 7], mood), CAT_POSES[pose], held), 0, mirror, 0.022);
      };
      const knotY = y - 0.98 + (0.24 + placeAt(row, col, 3)() * 0.14);
      // One on the yard, one in the shrouds
      if (story !== 1) put(0, x + side * 0.54, y - 0.06, own[4] < 0.6 ? 'sit' : 'stand', 0.6, own[4] < 0.3 ? 'happy' : 'awake');
      if (story === 1) put(1, x - 0.6, y - 0.06, 'sit');
      else put(1, x - side * 0.34, y - 0.42, 'climb', 0.6, undefined, side > 0);
      if (story === 0) {
        // Hangs in a very fine knot of its own
        const twine = from(twines, col + row * 2);
        const cy = knotY + 0.3;
        pen.at(mid, cy - 0.04, 0.4, (p) => drawKnot(p, knots[3], twine, (thick * 1.1) / 0.4));
        pen.at(mid, cy + 0.26, 0.6, (p) => sailorCat(p, look, crewOf(key + 5, own[3], 'happy'), { ...CAT_POSES.sit, hands: [[-0.34, -0.3], [0.34, -0.3]], feet: [[-0.26, 0.02], [0.26, 0.02]] }), 0, flip, 0.022);
        rope(pen, twine, Array.from({ length: 9 }, (_, i) => polar(0.4, 0.5 + i * 0.27, mid, cy - 0.04)), thick * 1.1);
      } else if (story === 1) {
        // Lookout in the basket, and the gull
        const top = y - 0.42;
        put(0, x, top + 0.02, 'leap', 0.66, 'awake', false);
        pen.poly(lerpColor(wood, cream, 0.3), [[x - 0.32, top - 0.02], [x + 0.32, top - 0.02], [x + 0.24, top + 0.26], [x - 0.24, top + 0.26]]);
        for (const u of [-0.16, 0, 0.16]) pen.line(wood, 0.014, [x + u, top], [x + u * 0.8, top + 0.25]);
        pen.box(from(twines, col)[0], x - 0.35, top - 0.05, 0.7, 0.065, 0.03);
        pen.at(x + 0.64, top - 0.46, 0.34, (p) => gull(p, white, lerpColor(by(0.62), sky, 0.2), hue(36, 0.66, 0.6), ink), -0.16, false, 0.04);
      } else if (story === 2) {
        // The captain, tied by a kitten
        const wear = wearOf(look, catsAt(row, col, 1), sky, [hue(208, 0.34, 0.26), hue(4, 0.44, 0.4)]);
        const chief = { ...wear, style: 6, hair: white, hat: 'cap' as const, hatColor: distinct(sky, [white, ink], 60), legs: 'trousers' as const, build: 1.25, sleeve: 0.95 };
        pen.at(mid, y - 0.05, 0.92, (p) => drawPerson(p, chief, { ...STANCES.stand, hands: [[-0.1, -0.52], [0.1, -0.52]], mood: 'puff' }), 0, false, 0.018);
        for (let i = 0; i < 5; i++) rope(pen, from(twines, col + row * 2 + 1), [[mid - 0.15, y - 0.7 + i * 0.085], [mid, y - 0.66 + i * 0.085], [mid + 0.15, y - 0.71 + i * 0.085]], thick * 0.9);
        rope(pen, from(twines, col + row * 2 + 1), [[mid + side * 0.15, y - 0.45], [mid + side * 0.26, y - 0.36], [mid + side * 0.4, y - 0.3]], thick * 0.9);
        put(2, mid + side * 0.52, y - 0.06, 'pull', 0.42, 'happy', side > 0);
      } else if (story === 3) {
        put(2, mid, knotY + 0.86, 'hang', 0.6, 'happy');
      } else if (story === 4) {
        put(2, x - 0.1, y + 1.08, 'climb', 0.6, 'happy');
      } else put(2, mid + 0.04, knotY - 0.16, 'leap', 0.6);
      // Flags on a line of their own
      if (wrap(col + row, 2) === 0) for (let i = 0; i < 4; i++) {
        const [fx, fy] = [x + 0.2 + i * 0.17, y + 0.09];
        const tone = from(bright, key + i);
        pen.poly(tone, i % 2 ? [[fx, fy], [fx + 0.14, fy], [fx + 0.07, fy + 0.19]] : [[fx, fy], [fx + 0.14, fy], [fx + 0.14, fy + 0.17], [fx + 0.07, fy + 0.11], [fx, fy + 0.17]]);
        pen.disc(distinct(tone, [cream, line], 90), fx + 0.07, fy + 0.055, 0.026);
      }
    });

    // ── Sea ─────────
    const sea = hue(212, 0.38, 0.3);
    for (const [i, level] of [0.34, 0.16, 0].entries()) {
      const y = bottom - 0.4 + i * 0.14;
      pen.form(lerpColor(sea, white, level), (c) => {
        c.moveTo(-halfX - 0.4, halfY + 0.4);
        const start = Math.floor(-halfX / 0.36) - 1;
        c.lineTo(start * 0.36 + i * 0.13, y);
        for (let k = start; k * 0.36 < halfX + 0.4; k++) c.quadraticCurveTo(k * 0.36 + 0.18 + i * 0.13, y + 0.13, (k + 1) * 0.36 + i * 0.13, y);
        c.lineTo(halfX + 0.8, halfY + 0.4);
        c.closePath();
      });
    }
    ctx.restore();
  },
};
