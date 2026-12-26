import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'clockSize', label: 'Clock Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'birds', label: 'Birds (some to all)', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'carving', label: 'Carving', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

// ── The workshop's wood and paint ─────────

interface Shop {
  look: Look;
  line: string;
  /** Two woods, dark and light, and the wood of this clock */
  dark: string;
  honey: string;
  brass: string;
  green: string;
  red: string;
  cream: string;
  snow: string;
  /** Colours for paint and feathers, never empty */
  paints: string[];
  /** How much is carved, 0 to 1 */
  carving: number;
}

/** Keeps a colour of the palette as it is, unless it is very dark or very pale */
function vivid(look: Look, color: string): string {
  const level = Math.log(lightness(color) / lightness(look.ink)) / Math.max(0.05, Math.log(lightness(look.pale) / lightness(look.ink)));
  return level < 0.34 ? toned(look, color, 0.36) : level > 0.76 ? toned(look, color, 0.7) : color;
}

/** An oak leaf from its stem at the origin along x, one unit long */
const OAK: readonly Dot[] = [[0, 0], [0.12, -0.1], [0.2, -0.24], [0.33, -0.19], [0.44, -0.33], [0.57, -0.23], [0.7, -0.29], [0.8, -0.13], [1, 0], [0.8, 0.13], [0.7, 0.29], [0.57, 0.23], [0.44, 0.33], [0.33, 0.19], [0.2, 0.24], [0.12, 0.1]];
function leaf(pen: Pen, color: string, x: number, y: number, size: number, turn: number, wide = 1) {
  pen.at(x, y, size, (p) => {
    p.form(color, (c) => traceSmooth(c, wide === 1 ? OAK : OAK.map(([a, b]) => [a, b * wide] as const)), 0.05);
    if (p.pixel < 24) return;
    const vein = deep(p.look, color, 0.42);
    p.line(vein, 0.03, [0.02, 0], [0.86, 0]);
    for (const a of [0.2, 0.42, 0.62]) for (const s of [-1, 1]) p.line(vein, 0.022, [a, 0], [a + 0.13, s * 0.17 * wide]);
  }, turn);
}

function pineCone(pen: Pen, shop: Shop, x: number, y: number, size: number) {
  const brown = shop.dark;
  pen.at(x, y, size, (p) => {
    const shape: readonly Dot[] = [[0, -0.02], [0.13, 0.08], [0.19, 0.3], [0.14, 0.56], [0, 0.72], [-0.14, 0.56], [-0.19, 0.3], [-0.13, 0.08]];
    p.blob(brown, shape, 0.05);
    if (p.pixel > 26) p.clip((c) => traceSmooth(c, shape), () => {
      for (let j = 0; j < 7; j++) for (let i = -2; i <= 2; i++) {
        const [cx, cy] = [(i + (j % 2) * 0.5) * 0.12, 0.05 + j * 0.1];
        p.form(lerpColor(brown, shop.honey, 0.5), (c) => {
          c.moveTo(cx - 0.06, cy);
          c.quadraticCurveTo(cx, cy + 0.13, cx + 0.06, cy);
          c.closePath();
        }, 0.025);
      }
    });
    p.ball(shop.brass, 0, -0.02, 0.045, 0.045, 0, 0.03);
  });
}

/** Chain, or a line where links would be too small */
function chain(pen: Pen, shop: Shop, x: number, from: number, to: number) {
  const step = 0.036;
  if (step * pen.pixel < 5) {
    pen.line(shop.line, 0.014, [x, from], [x, to]);
    return;
  }
  const { ctx } = pen;
  for (const [width, tone] of [[0.016, shop.line], [0.007, shop.brass]] as const) pen.stroke(tone, width, () => {
    for (let y = from; y < to; y += step * 2) {
      ctx.moveTo(x + 0.009, y + step * 0.6);
      ctx.ellipse(x, y + step * 0.6, 0.009, step * 0.55, 0, 0, TAU);
      ctx.moveTo(x, y + step * 1.1);
      ctx.lineTo(x, y + step * 2.1);
    }
  });
}

function dial(pen: Pen, shop: Shop, x: number, y: number, r: number, face: string, time: readonly [number, number], style: number) {
  const { look, line, dark } = shop;
  pen.at(x, y, r, (p) => {
    p.ball(style % 2 ? shop.brass : dark, 0, 0, 1.16, 1.16, 0, 0.09);
    p.ball(face, 0, 0, 0.96, 0.96, 0, 0.05);
    p.disc(lerpColor(face, dark, 0.16), 0, 0, 0.52);
    const mark = distinct(face, [line, look.pale], 120);
    for (let i = 0; i < 12; i++) {
      const angle = (i / 12) * TAU;
      if (style % 3 === 0) p.disc(mark, ...polar(0.75, angle), i % 3 ? 0.055 : 0.1);
      else if (style % 3 === 1) p.line(mark, i % 3 ? 0.06 : 0.12, polar(0.64, angle), polar(0.84, angle));
      else p.at(...polar(0.75, angle), 1, (q) => q.poly(mark, [[-0.13, 0], [0, -0.06], [0.13, 0], [0, 0.06]], 0), angle);
    }
    for (const [turn, long, wide] of [[time[0], 0.5, 0.11], [time[1], 0.8, 0.075]]) p.at(0, 0, 1, (h) => {
      h.form(mark, (c) => {
        c.moveTo(-0.12, -0.04);
        c.lineTo(long * 0.5, -0.04);
        c.quadraticCurveTo(long * 0.62, -wide * 1.7, long, 0);
        c.quadraticCurveTo(long * 0.62, wide * 1.7, long * 0.5, 0.04);
        c.lineTo(-0.12, 0.04);
        c.closePath();
      }, 0);
    }, turn * TAU);
    p.ball(shop.brass, 0, 0, 0.09, 0.09, 0, 0.04);
  });
}

// ── Birds. They look to the right, about one unit large, held by a spring at the origin. ─────────

interface Plumage {
  body: string;
  head: string;
  belly: string;
  wing: string;
  beak: string;
  bill: 'short' | 'flat' | 'huge' | 'hook' | 'dagger' | 'pouch';
  crest: 'none' | 'comb' | 'plume' | 'red' | 'tuft';
  tail: 'long' | 'sickle' | 'short' | 'fan';
  /** Length of the neck */
  neck: number;
  /** Size of the head */
  skull: number;
  bars?: boolean;
  hat?: 'night' | 'top' | 'bobble';
}

function beak(pen: Pen, { beak: color, bill }: Plumage, r: number, shout: number) {
  const { look } = pen;
  const mouth = near(look, 355, 0.5);
  const under = deep(look, color, 0.22);
  const half = 0.3 + shout * 0.34;
  if (bill === 'huge') {
    pen.at(r * 0.7, 0.02, 1, (p) => p.form(under, (c) => {
      c.moveTo(0, -0.05);
      c.quadraticCurveTo(0.3, 0.02, 0.46, 0.05);
      c.quadraticCurveTo(0.2, 0.17, 0, 0.1);
      c.closePath();
    }, 0.026), half * 0.8);
    pen.at(r * 0.7, -0.03, 1, (p) => {
      p.form(color, (c) => {
        c.moveTo(-0.02, 0.06);
        c.quadraticCurveTo(-0.05, -0.17, 0.2, -0.17);
        c.quadraticCurveTo(0.52, -0.15, 0.62, 0.12);
        c.quadraticCurveTo(0.4, -0.01, -0.02, 0.06);
      }, 0.026);
      p.disc(look.ink, 0.555, 0.045, 0.045, 0.035, 0.9);
    }, -half * 0.6);
    return;
  }
  const long = bill === 'dagger' ? 0.36 : bill === 'flat' ? 0.32 : bill === 'pouch' ? 0.52 : 0.24;
  const wide = bill === 'flat' ? 0.09 : 0.1;
  pen.poly(mouth, [[r * 0.7, -0.05], [r * 0.7 + long * 0.55 * Math.cos(half), -long * 0.4 * half], [r * 0.7 + long * 0.55 * Math.cos(half), long * 0.5 * half + 0.03], [r * 0.7, 0.08]], 0);
  pen.at(r * 0.72, 0.03, 1, (p) => {
    if (bill === 'pouch') p.form(lerpColor(color, look.pale, 0.3), (c) => {
      c.moveTo(-0.02, -0.02);
      c.lineTo(long * 0.96, -0.03);
      c.bezierCurveTo(0.4, 0.3, 0.02, 0.34, -0.06, 0.1);
      c.closePath();
    }, 0.026);
    else if (bill === 'flat') p.form(under, (c) => c.roundRect(-0.03, -0.035, long * 0.92, 0.08, [0, 0.05, 0.05, 0]), 0.026);
    else p.poly(under, [[-0.02, -0.05], [long * 0.8, 0], [-0.02, 0.06]], 0.026);
  }, half * 0.72);
  pen.at(r * 0.72, -0.03, 1, (p) => {
    if (bill === 'flat') p.form(color, (c) => {
      c.moveTo(-0.03, -wide);
      c.quadraticCurveTo(0.14, -0.04, long - 0.04, -0.055);
      c.quadraticCurveTo(long + 0.05, 0, long - 0.03, 0.04);
      c.lineTo(-0.03, 0.045);
      c.closePath();
    }, 0.026);
    else if (bill === 'hook') p.form(color, (c) => {
      c.moveTo(-0.04, -0.12);
      c.bezierCurveTo(0.16, -0.17, 0.3, -0.02, 0.2, 0.16);
      c.quadraticCurveTo(0.16, 0.04, -0.03, 0.04);
      c.closePath();
    }, 0.026);
    else p.poly(color, [[-0.03, -wide], [long, 0.0], [-0.03, 0.05]], 0.026);
  }, -half * 0.62);
}

function feathers(pen: Pen, color: string, tip: string, count: number, long: number, spread: number, wide: number) {
  for (let i = 0; i < count; i++) {
    const a = (i / Math.max(1, count - 1) - 0.5) * spread;
    pen.at(0, 0, 1, (p) => {
      p.form(i % 2 ? color : lerpColor(color, tip, 0.35), (c) => {
        c.moveTo(0, -wide * 0.4);
        c.bezierCurveTo(-long * 0.5, -wide, -long, -wide, -long, 0);
        c.bezierCurveTo(-long, wide, -long * 0.5, wide, 0, wide * 0.4);
        c.closePath();
      }, 0.024);
    }, a);
  }
}

function drawBird(pen: Pen, shop: Shop, plume: Plumage, shout: number, flap: number) {
  const { look, line } = shop;
  const { body, head, belly, wing, neck, skull, tail, crest, hat } = plume;
  // Tail
  pen.at(-0.24, 0.06, 1, (p) => {
    if (tail === 'fan') feathers(p, wing, belly, 5, 0.42, 1.5, 0.09);
    else if (tail === 'long') feathers(p, wing, belly, 3, 0.52, 0.42, 0.07);
    else if (tail === 'short') feathers(p, wing, belly, 3, 0.24, 0.6, 0.07);
    else for (const [i, [cx, cy, x, y]] of [[-0.3, -0.5, -0.62, 0.02], [-0.22, -0.56, -0.5, -0.28], [-0.2, -0.26, -0.44, 0.16]].entries()) p.form(pick([wing, belly, shop.paints[0]], i / 3), (c) => {
      c.moveTo(0.04, 0.06);
      c.quadraticCurveTo(cx, cy, x, y);
      c.quadraticCurveTo(cx - 0.12, cy - 0.12, 0.08, -0.12);
      c.closePath();
    }, 0.024);
  }, 0.25);
  // Far wing, then the body that leans forward
  pen.at(0.05, -0.12, 1, (p) => feathers(p, deep(look, wing, 0.25), line, 4, 0.42, 0.9, 0.08), 1.15 + flap * 0.35);
  const top: Dot = [0.2 + neck * 0.35, -0.3 - neck];
  if (neck > 0.12) pen.limb(head, [[0.08, -0.08], [0.26, -0.24 - neck * 0.3], [0.1 + neck * 0.3, -0.24 - neck * 0.75], top], [0.13, 0.085, 0.07, 0.07], 0.026);
  const trunk: readonly Dot[] = [[-0.32, 0.08], [-0.16, -0.16], [0.08, -0.29], [0.28, -0.24], [0.34, 0], [0.22, 0.22], [-0.04, 0.28], [-0.24, 0.22]];
  pen.blob(body, trunk, 0.028);
  pen.clip((c) => traceSmooth(c, trunk), () => {
    pen.blob(belly, [[0.02, 0.4], [0.02, 0.04], [0.2, -0.2], [0.45, -0.2], [0.45, 0.4]], 0);
    if (plume.bars) for (const y of [-0.08, 0.02, 0.12, 0.22]) pen.curve(deep(look, body, 0.15), 0.024, [[0.06, y + 0.02], [0.2, y + 0.05], [0.34, y]]);
  });
  pen.at(-0.02, -0.08, 1, (p) => feathers(p, wing, belly, 4, 0.46, 0.95, 0.085), 0.55 + flap * 0.75);
  pen.ball(wing, -0.01, -0.07, 0.1, 0.09, 0, 0);
  // Head
  pen.at(top[0], top[1], 1, (p) => {
    const r = skull;
    if (crest === 'comb') {
      for (const [x, y] of [[-0.1, -r], [0.0, -r - 0.05], [0.1, -r]]) p.ball(shop.red, x, y, 0.068, 0.085, 0, 0.024);
      p.ball(shop.red, r * 0.62, r * 0.72, 0.05, 0.09, 0, 0.022);
    }
    if (crest === 'plume') p.at(-0.04, -r * 0.8, 1, (q) => feathers(q, wing, belly, 3, 0.26, 0.9, 0.055), 0.9);
    if (crest === 'tuft') for (const a of [-0.3, 0.05, 0.35]) p.limb(head, [[0, -r * 0.8], [a * 0.35, -r - 0.15]], [0.035, 0.015], 0.022);
    beak(p, plume, r, shout);
    p.ball(head, 0, 0, r, r * 0.98, 0, 0.028);
    if (crest === 'red') p.form(shop.red, (c) => {
      c.moveTo(r * 0.7, -r * 0.7);
      c.quadraticCurveTo(0, -r * 1.75, -r * 1.5, -r * 1.15);
      c.quadraticCurveTo(-r * 1.1, -r * 0.6, -r * 0.8, -r * 0.4);
      c.quadraticCurveTo(0, -r * 0.7, r * 0.7, -r * 0.7);
    }, 0.024);
    const dark = lightness(head) < lightness(look.pale) * 0.24;
    if (dark) p.disc(light(look, head, 0.55), r * 0.3, -r * 0.16, r * 0.34);
    p.disc(line, r * 0.34, -r * 0.14, r * 0.17);
    p.disc(look.pale, r * 0.4, -r * 0.22, r * 0.055);
    // An angry brow
    p.line(dark ? line : deep(look, head, 0.75), 0.034, [r * 0.02, -r * 0.62], [r * 0.62, -r * 0.34]);
    if (hat === 'night') {
      p.form(shop.paints[1 % shop.paints.length], (c) => {
        c.moveTo(-r * 0.95, -r * 0.35);
        c.quadraticCurveTo(-r * 0.5, -r * 2.3, -r * 2.3, -r * 1.5);
        c.quadraticCurveTo(-r * 0.4, -r * 3.4, r * 0.85, -r * 0.7);
        c.closePath();
      }, 0.026);
      p.limb(shop.cream, [[-r * 0.95, -r * 0.38], [-r * 0.1, -r * 0.92], [r * 0.82, -r * 0.7]], [0.04, 0.04, 0.04], 0.022);
      p.ball(shop.cream, -r * 2.3, -r * 1.45, 0.062, 0.062, 0, 0.022);
    } else if (hat === 'top') p.at(-r * 0.12, -r * 0.82, 1, (q) => {
      q.box(line, -0.12, -0.26, 0.24, 0.26, 0.015, 0.024);
      q.flat(shop.red, -0.12, -0.08, 0.24, 0.05);
      q.box(line, -0.2, -0.035, 0.4, 0.04, 0.02, 0.024);
    }, -0.25);
    else if (hat === 'bobble') {
      p.form(shop.paints[2 % shop.paints.length], (c) => {
        c.moveTo(-r * 0.98, -r * 0.3);
        c.bezierCurveTo(-r * 0.9, -r * 1.9, r * 0.8, -r * 1.9, r * 0.9, -r * 0.55);
        c.closePath();
      }, 0.026);
      p.ball(shop.cream, -r * 0.1, -r * 1.55, 0.06, 0.06, 0, 0.022);
    }
  }, -0.1 - shout * 0.14);
}

/** Coil that pushes a bird out of its door */
function spring(pen: Pen, shop: Shop, from: Dot, to: Dot) {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.hypot(dx, dy);
  const turns = Math.max(3, Math.round(far / 0.055));
  const r = 0.058;
  const [ux, uy] = [dx / far, dy / far];
  const trace = (c: Ctx) => {
    for (let i = 0; i <= turns * 10; i++) {
      const a = (i / 10) * TAU;
      const t = i / (turns * 10);
      const [along, out] = [t * far + Math.cos(a) * 0.02, Math.sin(a) * r];
      const sag = Math.sin(t * Math.PI) * 0.05;
      c.lineTo(from[0] + ux * along - uy * out, from[1] + uy * along + ux * out + sag);
    }
  };
  pen.stroke(shop.line, 0.036, trace);
  pen.stroke(lerpColor(shop.look.ink, shop.look.pale, 0.72), 0.017, trace);
}

/** Folding lattice, the other way out */
function tongs(pen: Pen, shop: Shop, from: Dot, to: Dot) {
  const count = Math.max(3, Math.round(Math.hypot(to[0] - from[0], to[1] - from[1]) / 0.11));
  const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const step = Math.hypot(to[0] - from[0], to[1] - from[1]) / count;
  pen.at(from[0], from[1], 1, (p) => {
    for (const s of [-1, 1]) for (let i = 0; i < count; i++) {
      p.line(shop.line, 0.036, [i * step, s * 0.06], [(i + 1) * step, -s * 0.06]);
      p.line(s > 0 ? shop.honey : lerpColor(shop.honey, shop.dark, 0.35), 0.018, [i * step, s * 0.06], [(i + 1) * step, -s * 0.06]);
    }
    for (let i = 0; i < count; i++) p.disc(shop.line, (i + 0.5) * step, 0, 0.014);
  }, angle);
}

const PLUMES = (shop: Shop): readonly Plumage[] => {
  const { look, paints, cream, line } = shop;
  const { ink, pale } = look;
  const hue = (h: number, level: number, k: number) => (look.single ? toned(look, paints[k % paints.length], level) : near(look, h, level));
  const grey = lerpColor(ink, pale, 0.62);
  const orange = hue(32, 0.66, 0);
  const black = lerpColor(ink, pale, 0.14);
  return [
    { body: grey, head: grey, belly: cream, wing: lerpColor(grey, hue(215, 0.36, 1), 0.6), beak: orange, bill: 'short', crest: 'none', tail: 'long', neck: 0, skull: 0.2, bars: true },
    { body: cream, head: cream, belly: pale, wing: hue(28, 0.44, 1), beak: orange, bill: 'short', crest: 'comb', tail: 'sickle', neck: 0.14, skull: 0.18, hat: 'night' },
    { body: grey, head: hue(150, 0.4, 1), belly: hue(20, 0.4, 2), wing: lerpColor(grey, line, 0.3), beak: orange, bill: 'flat', crest: 'none', tail: 'short', neck: 0.16, skull: 0.18 },
    { body: black, head: black, belly: cream, wing: black, beak: orange, bill: 'huge', crest: 'none', tail: 'short', neck: 0, skull: 0.19 },
    { body: hue(130, 0.5, 2), head: hue(5, 0.46, 0), belly: hue(48, 0.74, 0), wing: hue(215, 0.44, 1), beak: line, bill: 'hook', crest: 'plume', tail: 'long', neck: 0.02, skull: 0.21 },
    { body: black, head: black, belly: lerpColor(black, pale, 0.12), wing: lerpColor(black, hue(260, 0.4, 1), 0.4), beak: lerpColor(ink, pale, 0.42), bill: 'dagger', crest: 'tuft', tail: 'short', neck: 0.02, skull: 0.2, hat: 'top' },
    { body: hue(50, 0.78, 0), head: hue(50, 0.78, 0), belly: lerpColor(hue(50, 0.78, 0), pale, 0.4), wing: hue(40, 0.66, 0), beak: hue(15, 0.52, 2), bill: 'short', crest: 'tuft', tail: 'short', neck: -0.02, skull: 0.25 },
    { body: pale, head: pale, belly: cream, wing: lerpColor(pale, ink, 0.22), beak: orange, bill: 'pouch', crest: 'tuft', tail: 'short', neck: 0.22, skull: 0.16 },
    { body: hue(100, 0.46, 2), head: hue(100, 0.46, 2), belly: cream, wing: lerpColor(hue(100, 0.46, 2), line, 0.35), beak: lerpColor(ink, pale, 0.4), bill: 'dagger', crest: 'red', tail: 'long', neck: 0.02, skull: 0.19, bars: true },
    { body: hue(260, 0.44, 1), head: hue(260, 0.44, 1), belly: hue(330, 0.6, 2), wing: hue(190, 0.46, 2), beak: orange, bill: 'short', crest: 'plume', tail: 'fan', neck: 0.18, skull: 0.16 },
    { body: black, head: black, belly: pale, wing: black, beak: orange, bill: 'dagger', crest: 'none', tail: 'short', neck: 0, skull: 0.21, hat: 'bobble' },
  ];
};

/** Zigzag balloon with a sun, a moon, a lightning or a scribble: they do not agree about the time. */
function shoutBalloon(pen: Pen, shop: Shop, x: number, y: number, size: number, kind: number, from: number) {
  const { look, line } = shop;
  pen.at(x, y, size, (p) => {
    p.form(look.pale, (c) => {
      const [tail, n] = [from, 13];
      for (let i = 0; i < n * 2; i++) {
        const a = tail + (i / (n * 2)) * TAU;
        c.lineTo(...polar(i === 0 ? 0.62 : i % 2 ? 0.25 : 0.335 + (i % 3) * 0.02, a));
      }
      c.closePath();
    }, 0.036, line);
    const gold = distinct(look.pale, [near(look, 46, 0.66), ...shop.paints, line], 60);
    if (kind % 4 === 0) {
      for (let i = 0; i < 8; i++) p.line(gold, 0.034, polar(0.135, (i / 8) * TAU), polar(0.19, (i / 8) * TAU));
      p.ball(gold, 0, 0, 0.095, 0.095, 0, 0.022);
    } else if (kind % 4 === 1) p.form(distinct(look.pale, [near(look, 225, 0.4), line], 60), (c) => {
      c.arc(0, 0, 0.15, 0.6, 4.6);
      c.quadraticCurveTo(-0.07, 0.02, ...polar(0.15, 0.6));
    }, 0.022);
    else if (kind % 4 === 2) p.poly(shop.red, [[0.05, -0.18], [-0.11, 0.03], [-0.01, 0.03], [-0.06, 0.18], [0.11, -0.04], [0.01, -0.04]], 0.022);
    else p.curve(line, 0.032, Array.from({ length: 22 }, (_, i) => polar(0.02 + i * 0.0072, i * 0.72)));
  });
}

// ── Clocks. The pen stands in the middle, the case reaches from -0.62 to 0.42. ─────────

interface Case {
  /** Middle of the door for the bird */
  door: Dot;
  draw: (pen: Pen, shop: Shop, own: Own) => void;
  /** Chains hang from here */
  foot: number;
  shadow: readonly Dot[];
}
interface Own {
  wood: string;
  paint: string;
  face: string;
  time: readonly [number, number];
  style: number;
  /** For people, leaves and worms */
  rand: Rand;
}

function birdDoor(pen: Pen, shop: Shop, [x, y]: Dot, paint: string, w = 0.17, h = 0.21) {
  for (const s of [-1, 1]) pen.poly(paint, [[x + s * w * 0.5, y - h * 0.5], [x + s * w * 0.98, y - h * 0.62], [x + s * w * 0.98, y + h * 0.6], [x + s * w * 0.5, y + h * 0.5]], 0.014);
  for (const s of [-1, 1]) pen.disc(shop.cream, x + s * w * 0.75, y, 0.018);
  pen.form(lerpColor(shop.line, shop.dark, 0.2), (c) => {
    c.moveTo(x - w / 2, y + h / 2);
    c.lineTo(x - w / 2, y - h * 0.2);
    c.arc(x, y - h * 0.16, w / 2, Math.PI, TAU);
    c.lineTo(x + w / 2, y + h / 2);
    c.closePath();
  }, 0.018);
}

/** Overlapping shingles inside of a shape */
function shingles(pen: Pen, color: string, trace: (c: Ctx) => void, [x0, y0, x1, y1]: Area, step: number) {
  pen.form(color, trace, 0.02);
  if (step * pen.pixel < 6) return;
  const edge = deep(pen.look, color, 0.4);
  pen.clip(trace, () => {
    pen.stroke(edge, 0.009, (c) => {
      for (let j = 0; y0 + j * step * 0.62 < y1; j++) for (let i = -1; x0 + i * step < x1 + step; i++) {
        const [x, y] = [x0 + (i + (j % 2) * 0.5) * step, y0 + j * step * 0.62];
        c.moveTo(x, y);
        c.quadraticCurveTo(x + step / 2, y + step * 0.95, x + step, y);
      }
    });
  });
}

const DANCERS = [
  { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.22, -0.9], [0.24, -0.62]], feet: [[-0.16, -0.08], [0.06, 0]], mood: 'laugh' },
  { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[0.24, -0.92], [0.22, -0.64]], feet: [[-0.06, 0], [0.16, -0.1]], mood: 'smile' },
] satisfies readonly Pose[];

/** A couple that turns with the music, on y = 0 */
function dancers(pen: Pen, shop: Shop, x: number, y: number, size: number, behind: string, rand: Rand) {
  const { look } = shop;
  for (const s of [-1, 1]) {
    const wear = wearOf(look, forkRand(rand), behind, shop.paints);
    Object.assign(wear, { legs: s < 0 ? 'skirt' : 'shorts', hat: s < 0 ? 'none' : 'cap', style: s < 0 ? 5 : 0, build: 1 });
    pen.at(x + s * 0.23 * size, y, size, (p) => drawPerson(p, wear, DANCERS[s < 0 ? 0 : 1]), 0, s > 0, 0.05);
  }
}

/** Woodworms look out of their holes and make music */
function worms(pen: Pen, shop: Shop, spots: readonly Dot[], size: number, first: number) {
  const skin = lerpColor(shop.cream, shop.honey, 0.35);
  spots.forEach(([x, y], i) => pen.at(x, y, size, (p) => {
    const { look, line, brass, red, honey } = shop;
    p.ball(line, 0, 0, 0.17, 0.11, 0, 0);
    p.limb(skin, [[0, 0.02], [-0.05, -0.22], [0.03, -0.46]], [0.1, 0.1, 0.11], 0.035);
    for (const [dx, dy] of [[-0.03, -0.1], [-0.05, -0.2], [-0.02, -0.31]]) p.line(deep(look, skin, 0.3), 0.022, [dx - 0.07, dy], [dx + 0.07, dy - 0.01]);
    p.disc(line, 0.02, -0.5, 0.022);
    p.disc(line, 0.1, -0.49, 0.022);
    const kind = wrap(first + i, 5);
    if (kind === 0) p.at(0.13, -0.28, 1, (v) => { // Violin
      v.blob(red, [[0, -0.16], [0.09, -0.1], [0.05, 0], [0.12, 0.1], [0, 0.19], [-0.12, 0.1], [-0.05, 0], [-0.09, -0.1]], 0.03);
      v.line(line, 0.035, [0, -0.1], [0, -0.32]);
      v.line(honey, 0.026, [-0.2, 0.06], [0.24, -0.08]);
    }, 0.7);
    else if (kind === 1) { // Horn
      p.arc(line, 0.075, 0.24, -0.34, 0.11, 0, TAU);
      p.arc(brass, 0.04, 0.24, -0.34, 0.11, 0, TAU);
      p.poly(brass, [[0.3, -0.26], [0.52, -0.16], [0.42, 0.02], [0.24, -0.2]], 0.03);
      p.line(brass, 0.04, [0.08, -0.42], [0.18, -0.42]);
    } else if (kind === 2) { // Drum
      p.box(red, 0.12, -0.26, 0.3, 0.2, 0.02, 0.03);
      p.ball(look.pale, 0.27, -0.26, 0.15, 0.05, 0, 0.03);
      p.line(honey, 0.035, [0.1, -0.46], [0.26, -0.3]);
      p.disc(honey, 0.1, -0.46, 0.035);
    } else if (kind === 3) { // Flute
      p.at(0.08, -0.42, 1, (f) => {
        f.box(brass, -0.06, -0.03, 0.46, 0.06, 0.02, 0.03);
        for (const k of [0.12, 0.2, 0.28]) f.disc(line, k, 0, 0.014);
      }, 0.24);
    } else { // Conductor
      p.line(look.pale, 0.03, [0.08, -0.3], [0.32, -0.62]);
      p.box(line, -0.07, -0.76, 0.2, 0.17, 0.01, 0);
      p.box(line, -0.13, -0.61, 0.32, 0.035, 0.01, 0);
    }
  }));
}

/** The roof of a chalet: two thick sides with shingles and a carved edge */
function gable(pen: Pen, shop: Shop, color: string, half: number, eave: number, top: number, thick: number, snow = false) {
  for (const s of [-1, 1]) {
    const trace = (c: Ctx) => {
      c.moveTo(0, top);
      c.lineTo(s * half, eave);
      c.lineTo(s * (half - 0.035), eave + thick);
      c.lineTo(0, top + thick * 1.25);
      c.closePath();
    };
    shingles(pen, s < 0 ? color : deep(pen.look, color, 0.14), trace, [Math.min(0, s * half), top, Math.max(0, s * half), eave + thick], 0.075);
    if (snow) pen.form(shop.snow, (c) => {
      const at = (t: number, up: number): Dot => [s * half * t, mix(top, eave, t) - up];
      c.moveTo(...at(0, 0.045));
      c.lineTo(...at(0.97, 0.05));
      c.quadraticCurveTo(...at(1.05, 0.0), ...at(0.98, -0.035));
      for (const t of [0.8, 0.58, 0.38, 0.18]) c.quadraticCurveTo(...at(t + 0.1, -0.075), ...at(t, -0.012));
      c.lineTo(...at(0, -0.05));
      c.closePath();
    }, 0.014);
  }
}

/** A garland of leaves along both sides of a line */
function garland(pen: Pen, color: string, points: readonly Dot[], count: number, size: number, rand: Rand) {
  const spots = sampleLimb(points, [1], 12);
  const own = rolls(rand, 40);
  for (let i = 0; i < count; i++) {
    const at = Math.min(spots.length - 2, Math.round(((i + 0.5) / count) * (spots.length - 1)));
    const [[x, y], [nx, ny]] = [spots[at], spots[at + 1]];
    leaf(pen, i % 3 === 1 ? light(pen.look, color, 0.14) : color, x, y, size * (0.86 + own[i % 40] * 0.3), Math.atan2(ny - y, nx - x) + (i % 2 ? 0.95 : -0.95));
  }
}

const CASES: readonly Case[] = [
  { // Chalet with a balcony where couples dance
    door: [0, -0.31],
    shadow: [[0, -0.6], [0.58, -0.08], [0.44, 0.0], [0.44, 0.48], [-0.4, 0.48], [-0.36, -0.1]],
    foot: 0.44,
    draw(pen, shop, { wood, paint, face, time, style, rand }) {
      const [body, people] = [forkRand(rand), forkRand(rand)];
      pen.box(wood, -0.36, -0.34, 0.72, 0.74, 0.01);
      for (let i = 1; i < 8; i++) pen.line(deep(pen.look, wood, 0.24), 0.007, [-0.36 + i * 0.09, -0.3], [-0.36 + i * 0.09, 0.4]);
      const own = rolls(body, 4);
      for (const s of [-1, 1]) {
        pen.box(shop.brass, s * 0.265 - 0.045, -0.06, 0.09, 0.12, 0.01, 0.014);
        pen.line(shop.line, 0.01, [s * 0.265, -0.06], [s * 0.265, 0.06]);
        pen.line(shop.line, 0.01, [s * 0.265 - 0.045, 0], [s * 0.265 + 0.045, 0]);
        for (const t of [-1, 1]) pen.box(paint, s * 0.265 + t * 0.07 - 0.022, -0.065, 0.044, 0.13, 0.005, 0.012);
      }
      gable(pen, shop, own[0] < 0.5 ? paint : shop.dark, 0.58, -0.12, -0.64, 0.12, own[1] < 0.5);
      dial(pen, shop, 0, 0.0, 0.155, face, time, style);
      const floor = 0.36;
      pen.box(lerpColor(shop.line, wood, 0.35), -0.33, 0.17, 0.66, 0.2, 0.01, 0.012);
      dancers(pen, shop, -0.17, floor, 0.19, lerpColor(shop.line, wood, 0.35), people);
      dancers(pen, shop, 0.17, floor, 0.19, lerpColor(shop.line, wood, 0.35), people);
      pen.box(shop.honey, -0.44, 0.35, 0.88, 0.045, 0.012);
      const posts = 13;
      for (let i = 0; i <= posts; i++) pen.box(i % 2 ? shop.honey : paint, -0.42 + (i / posts) * 0.81, 0.39, 0.028, 0.065, 0.006, 0.01);
      pen.box(shop.honey, -0.45, 0.445, 0.9, 0.035, 0.012);
      if (shop.carving > 0.3) for (const s of [-1, 1]) for (let i = 0; i < 3; i++) leaf(pen, shop.green, s * (0.12 + i * 0.13), 0.485, 0.14, Math.PI / 2 + s * (0.5 - i * 0.1));
    },
  },
  { // Classic hunter's clock, framed by carved leaves
    door: [0, -0.24],
    shadow: [[0.1, -0.6], [0.5, -0.42], [0.56, 0.0], [0.46, 0.4], [0.1, 0.52], [-0.34, 0.36], [-0.34, -0.3]],
    foot: 0.4,
    draw(pen, shop, { wood, paint, face, time, style, rand }) {
      const [a, b] = [forkRand(rand), forkRand(rand)];
      const tone = lerpColor(wood, shop.green, 0.55);
      const more = shop.carving;
      const count = Math.round(4 + more * 5);
      for (const s of [-1, 1]) garland(pen, tone, [[0, -0.42], [s * 0.3, -0.48], [s * 0.42, -0.2], [s * 0.4, 0.14], [s * 0.18, 0.38]], count, 0.27, s < 0 ? a : b);
      pen.poly(wood, [[-0.3, -0.26], [0, -0.48], [0.3, -0.26], [0.3, 0.36], [-0.3, 0.36]], 0.024);
      pen.poly(light(pen.look, wood, 0.12), [[-0.25, -0.23], [0, -0.42], [0.25, -0.23], [0.25, 0.31], [-0.25, 0.31]], 0.01);
      for (const s of [-1, 1]) garland(pen, tone, [[s * 0.02, -0.5], [s * 0.2, -0.4], [s * 0.33, -0.2]], Math.round(2 + more * 2), 0.22, s < 0 ? a : b);
      dial(pen, shop, 0, 0.09, 0.185, face, time, style);
      // Crown: a nest with eggs between two big leaves
      for (const s of [-1, 1]) leaf(pen, light(pen.look, tone, 0.1), 0, -0.44, 0.36, -Math.PI / 2 + s * 0.85);
      pen.form(shop.honey, (c) => {
        c.moveTo(-0.17, -0.57);
        c.quadraticCurveTo(0, -0.4, 0.17, -0.57);
        c.quadraticCurveTo(0, -0.62, -0.17, -0.57);
      }, 0.018);
      for (const x of [-0.07, 0.0, 0.07]) pen.ball(x ? shop.cream : paint, x, -0.595, 0.042, 0.052, x * 2, 0.014);
      for (const s of [-1, 1]) for (const [x, y] of [[0.15, 0.35], [0.24, 0.31]]) pen.ball(shop.red, s * x, y, 0.028, 0.028, 0, 0.012);
      leaf(pen, light(pen.look, tone, 0.12), 0, 0.3, 0.22, Math.PI / 2);
    },
  },
  { // Mountain hut with stones on its roof and a water wheel
    door: [0.02, -0.3],
    shadow: [[0, -0.5], [0.56, -0.2], [0.42, -0.1], [0.52, 0.46], [-0.4, 0.5], [-0.36, -0.1]],
    foot: 0.44,
    draw(pen, shop, { wood, paint, face, time, style, rand }) {
      const own = rolls(rand, 6);
      const { look, line, honey, dark } = shop;
      // Rock and firs
      pen.blob(lerpColor(look.ink, look.pale, 0.5), [[-0.52, 0.4], [-0.46, 0.27], [-0.2, 0.3], [0.2, 0.26], [0.5, 0.3], [0.54, 0.42], [0.2, 0.5], [-0.3, 0.5]]);
      for (const [x, h] of [[-0.45, 0.42], [0.47, 0.32]]) for (const i of [0, 1, 2]) pen.poly(shop.green, [[x, 0.34 - h * (0.55 + i * 0.22)], [x + 0.105 - i * 0.022, 0.34 - h * i * 0.22], [x - 0.105 + i * 0.022, 0.34 - h * i * 0.22]], 0.014);
      pen.box(lerpColor(look.ink, look.pale, 0.42), 0.2, -0.62, 0.11, 0.24, 0.01);
      pen.box(dark, 0.18, -0.65, 0.15, 0.04, 0.01);
      for (let j = 0; j < 7; j++) {
        pen.box(j % 2 ? wood : light(look, wood, 0.1), -0.37, -0.34 + j * 0.1, 0.74, 0.1, 0.03, 0.014);
        for (const s of [-1, 1]) pen.ball(honey, s * 0.38, -0.29 + j * 0.1, 0.04, 0.045, 0, 0.012);
      }
      dial(pen, shop, 0.02, 0.03, 0.17, face, time, style);
      for (const s of [-1, 1]) for (const i of [0, 1, 2]) if (shop.carving > 0.3) leaf(pen, shop.green, 0.02 + s * 0.17, 0.2 + i * 0.03, 0.13, Math.PI / 2 - s * (1.3 - i * 0.5));
      // Flat roof
      const roof = (c: Ctx) => {
        c.moveTo(-0.56, -0.24);
        c.lineTo(-0.04, -0.52);
        c.lineTo(0.56, -0.24);
        c.lineTo(0.53, -0.15);
        c.lineTo(-0.02, -0.41);
        c.lineTo(-0.53, -0.15);
        c.closePath();
      };
      shingles(pen, own[0] < 0.5 ? dark : paint, roof, [-0.56, -0.54, 0.56, -0.14], 0.08);
      for (const [t, r] of [[-0.42, 0.045], [-0.26, 0.055], [-0.12, 0.04], [0.14, 0.05], [0.3, 0.042], [0.45, 0.052]]) pen.ball(lerpColor(look.ink, look.pale, 0.62), t, -0.52 + Math.abs(t + 0.04) * 0.54 - r * 0.5, r * 1.25, r * 0.8, t, 0.014);
      // Water wheel
      const [wx, wy, r] = [-0.4, 0.26, 0.16];
      pen.stroke(line, 0.05, (c) => c.arc(wx, wy, r, 0, TAU));
      pen.stroke(honey, 0.025, (c) => c.arc(wx, wy, r, 0, TAU));
      for (let i = 0; i < 8; i++) {
        pen.line(line, 0.026, [wx, wy], polar(r, i * 0.785 + own[1], wx, wy));
        pen.line(honey, 0.013, [wx, wy], polar(r, i * 0.785 + own[1], wx, wy));
        pen.at(...polar(r + 0.01, i * 0.785 + own[1], wx, wy), 1, (p) => p.box(dark, -0.035, -0.012, 0.07, 0.024, 0, 0.01), i * 0.785 + own[1]);
      }
      pen.ball(shop.brass, wx, wy, 0.03, 0.03, 0, 0.014);
      const water = near(look, 205, 0.66);
      pen.curve(water, 0.026, [[-0.58, 0.42], [-0.5, 0.45], [-0.42, 0.42], [-0.34, 0.45], [-0.26, 0.42]]);
      worms(pen, shop, [[0.13, 0.4], [0.28, 0.4]], 0.3, Math.floor(own[2] * 5));
    },
  },
  { // Old tree with a hole, mushrooms and a swing
    door: [0.0, -0.3],
    shadow: [[-0.2, -0.5], [0.27, -0.5], [0.24, 0.0], [0.34, 0.34], [0.48, 0.45], [-0.4, 0.45], [-0.24, 0.2]],
    foot: 0.42,
    draw(pen, shop, { wood, paint, face, time, style, rand }) {
      const [a, own] = [forkRand(rand), rolls(rand, 4)];
      const { look, line, green, red, cream, honey } = shop;
      const bark = lerpColor(wood, look.ink, 0.08);
      for (const s of [-1, 1]) {
        pen.limb(bark, [[s * 0.16, -0.3], [s * 0.34, -0.42], [s * 0.46, -0.62]], [0.07, 0.05, 0.025]);
        pen.limb(bark, [[s * 0.34, -0.42], [s * 0.52, -0.4]], [0.035, 0.02]);
      }
      const trunk = (c: Ctx) => {
        c.moveTo(-0.27, -0.52);
        c.quadraticCurveTo(-0.2, 0, -0.29, 0.26);
        c.quadraticCurveTo(-0.32, 0.38, -0.48, 0.44);
        c.lineTo(-0.2, 0.42);
        c.quadraticCurveTo(0, 0.5, 0.2, 0.42);
        c.lineTo(0.48, 0.44);
        c.quadraticCurveTo(0.32, 0.38, 0.29, 0.26);
        c.quadraticCurveTo(0.2, 0, 0.27, -0.52);
        c.closePath();
      };
      pen.form(bark, trunk, 0.024);
      pen.clip(trunk, () => {
        for (let i = 0; i < 9; i++) pen.curve(deep(look, bark, 0.32), 0.011, [[-0.26 + i * 0.065, -0.5], [-0.21 + i * 0.052, -0.1], [-0.28 + i * 0.07, 0.24], [-0.4 + i * 0.1, 0.5]]);
      });
      pen.ball(honey, 0, -0.53, 0.27, 0.06);
      for (const r of [0.7, 0.4]) pen.stroke(deep(look, honey, 0.35), 0.011, (c) => c.ellipse(0, -0.53, 0.27 * r, 0.06 * r, 0, 0, TAU));
      const many = Math.round(2 + shop.carving * 5);
      for (const s of [-1, 1]) {
        garland(pen, green, [[s * 0.28, -0.4], [s * 0.4, -0.5], [s * 0.47, -0.64]], many, 0.2, a);
        leaf(pen, light(look, green, 0.15), s * 0.52, -0.4, 0.2, s < 0 ? Math.PI - 0.4 : 0.4);
      }
      dial(pen, shop, 0, 0.06, 0.175, face, time, style);
      for (const [x, y, r] of [[-0.36, 0.37, 0.075], [-0.25, 0.41, 0.05], [0.35, 0.38, 0.065]]) {
        pen.box(cream, x - r * 0.3, y - r * 0.3, r * 0.6, r * 1.2, r * 0.2, 0.014);
        pen.form(own[0] < 0.6 ? red : paint, (c) => {
          c.moveTo(x - r, y - r * 0.2);
          c.bezierCurveTo(x - r, y - r * 1.5, x + r, y - r * 1.5, x + r, y - r * 0.2);
          c.quadraticCurveTo(x, y + r * 0.1, x - r, y - r * 0.2);
        }, 0.016);
        for (const [dx, dy] of [[-0.45, -0.6], [0.1, -0.85], [0.5, -0.5]]) pen.disc(cream, x + dx * r, y + dy * r, r * 0.13);
      }
      worms(pen, shop, [[-0.1, 0.38], [0.06, 0.4], [0.2, 0.37]], 0.28, Math.floor(own[1] * 5));
      pen.disc(line, 0.16, -0.16, 0.012);
    },
  },
  { // Station master's house: straight front, painted flowers and a vine
    door: [0, -0.33],
    shadow: [[0, -0.66], [0.48, -0.16], [0.38, -0.12], [0.42, 0.48], [-0.4, 0.48], [-0.36, -0.2]],
    foot: 0.42,
    draw(pen, shop, { wood, paint, face, time, style, rand }) {
      const vine = forkRand(rand);
      const { look, cream, green, red, brass } = shop;
      const front = lerpColor(paint, look.ink, 0.08);
      const shape: readonly Dot[] = [[-0.36, -0.28], [0, -0.62], [0.36, -0.28], [0.36, 0.38], [-0.36, 0.38]];
      pen.poly(front, shape, 0.026);
      pen.stroke(cream, 0.014, (c) => {
        for (const [x, y] of shape) c.lineTo(x * 0.88, (y + 0.05) * 0.9 - 0.045);
        c.closePath();
      });
      if (shop.carving > 0.25) for (const s of [-1, 1]) {
        const line: readonly Dot[] = [[s * 0.04, 0.33], [s * 0.26, 0.26], [s * 0.23, 0.06], [s * 0.28, -0.12], [s * 0.2, -0.27]];
        pen.curve(green, 0.02, line);
        garland(pen, green, line, Math.round(2 + shop.carving * 4), 0.13, vine);
        for (const [x, y] of [[0.29, 0.2], [0.18, 0.31], [0.3, -0.04]]) for (const [dx, dy] of [[0, 0], [0.026, 0.02], [-0.01, 0.036]]) pen.ball(red, s * (x + dx), y + dy, 0.019, 0.019, 0, 0.008);
      }
      dial(pen, shop, 0, 0.06, 0.18, face, time, style);
      gable(pen, shop, wood, 0.48, -0.2, -0.7, 0.085);
      pen.ball(brass, 0, -0.68, 0.045, 0.045, 0, 0.016);
      pen.box(wood, -0.43, 0.36, 0.86, 0.06, 0.012);
      for (let i = 0; i < 9; i++) pen.poly(wood, [[-0.4 + i * 0.09, 0.42], [-0.32 + i * 0.09, 0.42], [-0.36 + i * 0.09, 0.485]], 0.012);
    },
  },
];

// scheme-mode: semantic — bg for the wallpaper, foregrounds for wood, paint and feathers
export const cuckooClockQuarrels: PatternGenerator = {
  name: 'cuckoo-clock-quarrels',
  displayName: 'Cuckoo Clock Quarrels',
  description:
    'All birds of a wall of carved cuckoo clocks shoot out on their springs and quarrel about the time: a rooster in his nightcap, an owl who refuses, a flamingo that does not fit, with pine cone weights and woodworm music.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const clockSize = getParam(options, paramDefs, 'clockSize');
    const birds = getParam(options, paramDefs, 'birds');
    const carving = getParam(options, paramDefs, 'carving');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.392, 80);
    const [slideX, slideY, firstCase, firstBird, firstHue, caseStep] = rolls(forkRand(rand), 6);
    const clockAt = forkPlaces(rand);
    const caseAt = forkPlaces(rand);
    const wallAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.3, 1.6];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.5 - 0.06];
    const line = lerpColor(ink, pale, night ? 0.02 : 0.05);
    const paints = single ? [look.brights[1], look.brights[0], look.brights[2]] : look.brights.map((color) => vivid(look, color));
    const brown = single ? toned(look, look.brights[0], 0.34) : lerpColor(near(look, 24, 0.34), near(look, 38, 0.4), 0.4);
    const shop: Shop = {
      look,
      line,
      dark: lerpColor(brown, ink, night ? 0.05 : 0.25),
      honey: single ? toned(look, look.brights[0], 0.66) : lerpColor(near(look, 34, 0.62), pale, 0.12),
      brass: near(look, 46, 0.72),
      green: single ? toned(look, look.brights[0], 0.46) : near(look, 125, night ? 0.46 : 0.4),
      red: near(look, 4, 0.46),
      cream: lerpColor(pale, near(look, 44, 0.85), single ? 0 : 0.2),
      snow: pale,
      paints,
      carving,
    };
    const hue = pick(look.brights, firstHue);
    const wall = night ? toned(look, lerpColor(bg, hue, 0.5), 0.17) : lerpColor(bg, hue, single ? 0.14 : 0.24);
    const motif = night ? toned(look, lerpColor(bg, hue, 0.6), 0.25) : lerpColor(wall, hue, single ? 0.14 : 0.24);
    const shade = lerpColor(wall, ink, night ? 0.4 : 0.13);
    const woods = [brown, lerpColor(brown, ink, 0.22), lerpColor(brown, shop.honey, 0.4)].map((color) => distinct(wall, [color, shop.honey, shop.dark], 40));

    // Wallpaper: stripes with twigs of fir
    pen.flat(wall, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const band = across / 6;
    ctx.fillStyle = motif;
    ctx.beginPath();
    for (let i = Math.floor((-halfX - offX) / band) - 1; i * band + offX < halfX + band; i++) {
      const x = offX + i * band;
      if (wrap(i, 2)) ctx.rect(x - 0.006, -halfY - 0.1, 0.012, halfY * 2 + 0.2);
      else for (let j = Math.floor((-halfY - offY) / 0.3) - 1; j * 0.3 + offY < halfY + 0.3; j++) {
        const y = offY + (j + (wrap(i, 4) ? 0.5 : 0)) * 0.3;
        for (const [dx, dy, a, long] of [[0, 0.05, 0, 0.09], [-0.02, 0.02, -0.75, 0.065], [0.02, 0.02, 0.75, 0.065], [-0.02, 0.06, -0.9, 0.05], [0.02, 0.06, 0.9, 0.05]]) {
          ctx.moveTo(x + dx + Math.sin(a) * long, y + dy - Math.cos(a) * long);
          ctx.ellipse(x + dx + Math.sin(a) * long * 0.5, y + dy - Math.cos(a) * long * 0.5, long * 0.5, 0.011, a - Math.PI / 2, 0, TAU);
        }
      }
    }
    ctx.fill();

    const plumes = PLUMES(shop);
    const stride = pick([1, 2, 3, 4], caseStep);
    const rows = [Math.floor((-halfY - offY) / down) - 2, Math.ceil((halfY - offY) / down) + 1];
    const cols = (shift: number) => [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
    const spot = (row: number, col: number) => {
      const serial = col + row * 3;
      const [dx, dy, grow, tint, wood, face, h, m, style, there, reach, lean] = rolls(clockAt(row, col), 12);
      const kind = wrap(serial * stride + Math.floor(firstCase * CASES.length), CASES.length);
      return {
        x: offX + (col + wrap(row, 2) * 0.5) * across + (dx - 0.5) * 0.1,
        y: offY + row * down + (dy - 0.5) * 0.16,
        size: clockSize * (0.96 + grow * 0.12),
        clock: CASES[kind],
        bird: wrap(serial * 5 + Math.floor(firstBird * 13), 13),
        paint: paints[Math.floor(tint * paints.length)],
        wood: pick(woods, wood),
        face: face < 0.55 ? shop.cream : face < 0.8 ? pale : lerpColor(shop.dark, ink, 0.4),
        time: [h, m] as const,
        style: Math.floor(style * 6),
        out: there < birds,
        reach,
        // Neighbours lean towards each other
        dir: wrap(col, 2) ? -1 : 1,
        lean,
        serial,
      };
    };

    for (let row = rows[0]; row <= rows[1]; row++) {
      const [from, to] = cols(offX + wrap(row, 2) * 0.5 * across);
      const clocks = Array.from({ length: to - from + 1 }, (_, i) => ({ col: from + i, ...spot(row, from + i) }));
      for (const { col, x, y, size, clock } of clocks) pen.at(x, y, size, (p) => {
        // Chains, weights and a pendulum hang into the next row
        const [left, right, swing, bob] = rolls(wallAt(row, col), 4);
        const { foot } = clock;
        const angle = (swing - 0.5) * 0.44;
        p.at(0, foot - 0.02, 1, (q) => {
          q.line(line, 0.03, [0, 0], [0, 0.42]);
          q.line(shop.honey, 0.014, [0, 0], [0, 0.42]);
          if (bob < 0.6) {
            leaf(q, shop.green, 0, 0.36, 0.3, Math.PI / 2, 1.3);
            leaf(q, light(look, shop.green, 0.16), 0, 0.4, 0.2, Math.PI / 2 + 0.75);
            leaf(q, light(look, shop.green, 0.16), 0, 0.4, 0.2, Math.PI / 2 - 0.75);
          } else {
            q.ball(shop.brass, 0, 0.5, 0.11);
            q.disc(light(look, shop.brass, 0.5), -0.03, 0.47, 0.035);
          }
        }, angle);
        for (const [side, long] of [[-1, left], [1, right]]) {
          const end = foot + 0.3 + long * 0.55;
          chain(p, shop, side * 0.19, foot, end);
          pineCone(p, shop, side * 0.19, end, 0.36);
        }
      });
      for (const { col, x, y, size, clock, wood, paint, face, time, style, out, bird } of clocks) {
        const more = out && bird >= 11;
        pen.at(x, y, size, (p) => {
          p.poly(shade, clock.shadow.map(([a, b]) => [a + 0.06, b + 0.05] as const), 0);
          clock.draw(p, shop, { wood, paint, face, time, style, rand: caseAt(row, col) });
          birdDoor(p, shop, clock.door, paint, more ? 0.24 : 0.17, more ? 0.27 : 0.21);
        });
      }
      for (const { x, y, size, clock, bird, out, reach, dir, lean } of clocks) {
        pen.at(x, y, size, (p) => {
          const [dx, dy] = clock.door;
          if (!out) {
            // At least one eye looks out
            p.disc(pale, dx + 0.02, dy - 0.02, 0.022);
            p.disc(line, dx + 0.026, dy - 0.02, 0.012);
            return;
          }
          if (bird === 11) owl(p, shop, dx, dy);
          else if (bird === 12) flamingo(p, shop, dx, dy, dir);
          else {
            const to: Dot = [dx + dir * (0.3 + reach * 0.16), dy - 0.12 + (lean - 0.5) * 0.2];
            (bird % 3 === 1 ? tongs : spring)(p, shop, [dx, dy + 0.03], to);
            const big = bird === 6 ? 0.42 : bird === 3 || bird === 7 ? 0.5 : 0.53;
            p.at(to[0], to[1], big, (q) => drawBird(q, shop, plumes[bird], 0.5 + reach * 0.5, lean), dir * (lean - 0.6) * 0.3, dir < 0, 0.03);
          }
        });
      }
      for (const { x, y, size, clock, bird, out, reach, dir, lean, serial } of clocks) if (out) pen.at(x, y, size, (p) => {
        const [dx, dy] = clock.door;
        if (bird === 11) {
          // Three dots: not a word
          p.form(pale, (c) => {
            c.moveTo(dx + 0.17, dy - 0.24);
            c.lineTo(dx + 0.2, dy - 0.34);
            c.ellipse(dx + 0.3, dy - 0.42, 0.16, 0.1, 0, Math.PI * 0.8, Math.PI * 2.62);
            c.closePath();
          }, 0.018, line);
          for (const k of [-1, 0, 1]) p.disc(line, dx + 0.3 + k * 0.07, dy - 0.42, 0.018);
          return;
        }
        const up = -0.52 - lean * 0.08;
        const at: Dot = [dx + dir * (0.3 + reach * 0.16 - 0.24), dy + up];
        if (wrap(serial, 3) !== 1) shoutBalloon(p, shop, at[0], at[1], bird === 6 ? 0.62 : 0.48, Math.floor(reach * 7.99) + (dir < 0 ? 1 : 0), dir > 0 ? 0.75 : Math.PI - 0.75);
      });
    }
    ctx.restore();
  },
};

/** Sits in the door with folded wings and a sleeping mask, and will not say a word */
function owl(pen: Pen, shop: Shop, x: number, y: number) {
  const { look, line, cream, dark, honey, paints } = shop;
  const coat = lerpColor(dark, honey, 0.5);
  pen.at(x, y + 0.13, 0.52, (p) => {
    p.blob(coat, [[-0.3, -0.72], [-0.17, -0.66], [0, -0.69], [0.17, -0.66], [0.3, -0.72], [0.31, -0.4], [0.3, -0.1], [0, 0.02], [-0.3, -0.1], [-0.31, -0.4]], 0.032);
    p.blob(cream, [[0, -0.36], [0.16, -0.26], [0.13, -0.06], [0, -0.02], [-0.13, -0.06], [-0.16, -0.26]], 0);
    for (let i = 0; i < 6; i++) p.arc(coat, 0.024, -0.08 + (i % 3) * 0.08, -0.13 + Math.floor(i / 3) * 0.07, 0.03, 0.2, Math.PI - 0.2);
    const mask = distinct(coat, [paints[0], ...paints, look.pale], 90);
    p.line(line, 0.04, [-0.31, -0.52], [0.31, -0.52]);
    for (const s of [-1, 1]) p.ball(mask, s * 0.13, -0.5, 0.135, 0.1, 0, 0.028);
    for (const s of [-1, 1]) p.arc(line, 0.026, s * 0.13, -0.52, 0.06, 0.3, Math.PI - 0.3);
    p.poly(honey, [[-0.045, -0.42], [0.045, -0.42], [0, -0.31]], 0.024);
    // Folded wings
    for (const s of [-1, 1]) p.limb(lerpColor(coat, line, s > 0 ? 0.12 : 0.28), [[s * 0.29, -0.34], [s * 0.2, -0.16], [-s * 0.14, -0.21]], [0.07, 0.085, 0.05], 0.028);
    for (const s of [-1, 1]) for (const k of [-0.04, 0, 0.04]) p.limb(honey, [[s * 0.1 + k, -0.01], [s * 0.1 + k * 1.4, 0.05]], [0.02, 0.014], 0.02);
  });
}

/** Too long for its door: the neck goes round the roof, one leg hangs out */
function flamingo(pen: Pen, shop: Shop, x: number, y: number, dir: number) {
  const { look, line, paints } = shop;
  const pink = look.single ? toned(look, paints[0], 0.66) : lerpColor(near(look, 350, 0.62), look.pale, 0.1);
  const rose = deep(look, pink, 0.22);
  pen.at(x, y, 1, (p) => {
    p.limb(rose, [[0.02, 0.06], [0.15, 0.24], [0.05, 0.42], [0.1, 0.62]], [0.02, 0.017, 0.015, 0.013], 0.018);
    p.poly(rose, [[0.09, 0.6], [0.2, 0.68], [0.12, 0.69], [0.05, 0.7]], 0.014);
    p.limb(rose, [[-0.03, 0.04], [-0.2, 0.12], [-0.3, 0.3], [-0.42, 0.34]], [0.02, 0.017, 0.015, 0.013], 0.018);
    p.poly(rose, [[-0.4, 0.32], [-0.52, 0.34], [-0.46, 0.38], [-0.4, 0.42]], 0.014);
    // The back is stuck in the frame
    p.blob(pink, [[-0.16, 0.1], [-0.17, -0.08], [-0.02, -0.17], [0.15, -0.1], [0.17, 0.08], [0, 0.15]], 0.02);
    for (const s of [-1, 1]) p.at(s * 0.09, -0.01, 1, (q) => feathers(q, rose, pink, 3, 0.22, 0.8, 0.045), s < 0 ? 0.5 : Math.PI - 0.5);
    p.limb(pink, [[0.03, -0.07], [0.2, -0.2], [0.12, -0.42], [0.32, -0.56], [0.46, -0.42], [0.43, -0.28]], [0.056, 0.045, 0.04, 0.038, 0.038, 0.044], 0.02);
    p.at(0.44, -0.27, 0.34, (h) => {
      h.at(0.1, 0.08, 1, (b) => {
        b.form(look.pale, (c) => {
          c.moveTo(-0.02, -0.12);
          c.quadraticCurveTo(0.26, -0.1, 0.34, 0.16);
          c.quadraticCurveTo(0.16, 0.06, -0.04, 0.06);
          c.closePath();
        }, 0.04);
        b.poly(line, [[0.24, 0.0], [0.34, 0.16], [0.3, 0.26], [0.2, 0.09]], 0);
      }, -0.35);
      h.at(0.06, 0.16, 1, (b) => b.form(look.pale, (c) => {
        c.moveTo(-0.04, -0.03);
        c.quadraticCurveTo(0.16, 0.02, 0.2, 0.16);
        c.quadraticCurveTo(0.02, 0.18, -0.08, 0.06);
        c.closePath();
      }, 0.04), 0.7);
      h.ball(pink, 0, 0, 0.19, 0.18, 0, 0.05);
      h.disc(line, 0.05, -0.02, 0.036);
      h.line(line, 0.04, [-0.05, -0.12], [0.11, -0.07]);
    }, 0.25);
    // Drops of effort
    for (const [a, b] of [[0.6, -0.5], [0.66, -0.38]]) p.blob(near(look, 205, 0.66), [[a, b - 0.035], [a + 0.018, b + 0.01], [a, b + 0.024], [a - 0.018, b + 0.01]], 0.008);
  }, 0, dir < 0);
}
