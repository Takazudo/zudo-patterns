import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pyramidSize', label: 'Pyramid Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'building', label: 'Building Progress', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'lunch', label: 'Lunch', min: 0.25, max: 1, step: 0.05, defaultValue: 0.85 },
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
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.22, -1.0], [0.22, -1.02]], feet: [[-0.1, 0], [0.1, 0]], face: 0, mood: 'laugh' },
  hips: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.09, -0.5], [0.09, -0.5]], feet: [[-0.09, 0], [0.09, 0]], face: 0 },
  look: { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.12, -0.46], [-0.09, -0.46]], feet: [[-0.07, 0], [0.07, 0]] },
  walk: { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[-0.14, -0.5], [0.2, -0.53]], feet: [[-0.17, -0.03], [0.15, 0]] },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.48], [0.3, -0.9]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  offer: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.27, -0.6], [0.29, -0.62]], feet: [[-0.09, 0], [0.09, 0]] },
  lift: { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.17, -1.03], [0.2, -1.0]], feet: [[-0.09, 0], [0.09, 0]], arms: [-1, -1], nod: -0.15 },
  /** On a seat or an edge, the legs hang down */
  sit: { hip: [0, -0.06], neck: [-0.01, -0.4], hands: [[0.2, -0.22], [0.2, -0.26]], feet: [[0.26, 0.2], [0.2, 0.22]] },
  sitWave: { hip: [0, -0.06], neck: [-0.02, -0.4], hands: [[0.16, -0.12], [0.18, -0.66]], feet: [[0.27, 0.2], [0.19, 0.22]], arms: [1, -1], mood: 'laugh' },
  sitEat: { hip: [0, -0.06], neck: [0, -0.4], hands: [[0.17, -0.16], [0.17, -0.4]], feet: [[0.26, 0.2], [0.2, 0.22]], mood: 'puff' },
  /** On the ground with the knees up */
  floor: { hip: [0, -0.06], neck: [-0.04, -0.4], hands: [[0.2, -0.24], [0.22, -0.26]], feet: [[0.36, 0], [0.28, 0.01]] },
  /** On the ground with the legs stretched out, leaning back on one hand */
  lounge: { hip: [0, -0.06], neck: [-0.16, -0.37], hands: [[-0.28, -0.03], [0.14, -0.3]], feet: [[0.44, -0.03], [0.41, 0]], arms: [-1, 1] },
} as const satisfies Record<string, Pose>;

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
  sand: string;
  dune: string;
  shadow: string;
  wood: string;
  white: string;
  red: string;
  blue: string;
  gold: string;
  green: string;
  plum: string;
  coal: string;
  water: string;
  crust: string;
  stones: readonly Stone[];
}
interface Stone {
  light: string;
  shade: string;
  tread: string;
}

// ── The plane of the desert: a runs to the right, b away from us, z is up ─────────

const on = (a: number, b: number, z = 0): Dot => [a * 0.95 + b * 0.36, a * 0.11 - b * 0.27 - z];
const HIGH = 0.46;
const INSET = 0.36;

type Spot = (pen: Pen) => void;
const stand = (pen: Pen, a: number, b: number, z: number, size: number, draw: Spot, mirror = false, turn = 0) => pen.at(...on(a, b, z), size, draw, turn, mirror);

/** A block over a rectangle: the long side in the light, the short one in the shade */
function block(pen: Pen, stone: Stone, a0: number, b0: number, a1: number, b1: number, z0: number, z1: number, rim = pen.rim) {
  pen.poly(stone.light, [on(a0, b0, z1), on(a1, b0, z1), on(a1, b0, z0), on(a0, b0, z0)], rim);
  pen.poly(stone.shade, [on(a1, b0, z1), on(a1, b1, z1), on(a1, b1, z0), on(a1, b0, z0)], rim);
  pen.poly(stone.tread, [on(a0, b0, z1), on(a1, b0, z1), on(a1, b1, z1), on(a0, b1, z1)], rim);
}

/** The point of a pyramid with its foot at a, b */
function capstone(pen: Pen, things: Things, a: number, b: number, z: number, wide: number, upsideDown = false) {
  const { look } = pen;
  const stone: Stone = { light: things.gold, shade: deep(look, things.gold, 0.42), tread: light(look, things.gold, 0.5) };
  const high = wide * 1.05;
  const h = wide / 2;
  if (upsideDown) {
    const tip = on(a, b, z);
    const top = z + high;
    pen.poly(stone.light, [on(a - h, b - h, top), on(a + h, b - h, top), tip]);
    pen.poly(stone.shade, [on(a + h, b - h, top), on(a + h, b + h, top), tip]);
    pen.poly(stone.tread, [on(a - h, b - h, top), on(a + h, b - h, top), on(a + h, b + h, top), on(a - h, b + h, top)]);
    return;
  }
  const tip = on(a, b, z + high);
  pen.poly(stone.light, [on(a - h, b - h, z), on(a + h, b - h, z), tip]);
  pen.poly(stone.shade, [on(a + h, b - h, z), on(a + h, b + h, z), tip]);
  pen.line(stone.tread, 0.03, between(tip, on(a - h, b - h, z), 0.25), between(tip, on(a - h, b - h, z), 0.7));
}

// ── Lunch ─────────

const loaf = (pen: Pen, things: Things, x: number, y: number, size = 1, turn = 0) => pen.at(x, y, size, (p) => {
  p.ball(things.crust, 0, -0.055, 0.12, 0.062);
  for (const k of [-0.05, 0, 0.05]) p.line(light(p.look, things.crust, 0.55), 0.016, [k - 0.012, -0.085], [k + 0.014, -0.045]);
}, turn);

const onion = (pen: Pen, things: Things, x: number, y: number, size = 1, turn = 0) => pen.at(x, y, size, (p) => {
  for (const k of [-0.035, 0, 0.035]) p.curve(things.green, 0.022, [[0, -0.09], [k * 0.7, -0.17], [k * 1.6, -0.24]]);
  p.blob(things.plum, [[0, -0.12], [0.06, -0.07], [0.045, -0.01], [0, 0.005], [-0.045, -0.01], [-0.06, -0.07]]);
  p.line(light(p.look, things.plum, 0.5), 0.012, [-0.018, -0.085], [-0.02, -0.03]);
}, turn);

function jug(pen: Pen, things: Things, x: number, y: number, size: number, color: string) {
  pen.at(x, y, size, (p) => {
    p.stroke(deep(p.look, color, 0.5), 0.04, (c) => c.ellipse(0.1, -0.3, 0.07, 0.09, 0, 0, TAU));
    p.blob(color, [[-0.055, -0.44], [0.055, -0.44], [0.05, -0.36], [0.15, -0.22], [0.09, -0.02], [-0.09, -0.02], [-0.15, -0.22], [-0.05, -0.36]]);
    p.curve(things.white, 0.024, [[-0.13, -0.24], [-0.06, -0.2], [0, -0.25], [0.06, -0.2], [0.13, -0.24]]);
  });
}

/** A checked cloth on the ground or on a course, with bread, onions and a jug */
function picnicCloth(pen: Pen, things: Things, a: number, b: number, z: number, wide: number, deepness: number, color: string, full: boolean) {
  const at = (i: number, j: number) => on(a + (i - 0.5) * wide, b + (j - 0.5) * deepness, z + 0.01);
  pen.poly(things.white, [at(0, 0), at(1, 0), at(1, 1), at(0, 1)]);
  const [cols, rows] = [6, 3];
  for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) if ((i + j) % 2 === 0) pen.facet(color, at(i / cols, j / rows), at((i + 1) / cols, j / rows), at((i + 1) / cols, (j + 1) / rows), at(i / cols, (j + 1) / rows));
  if (!full) return;
  const spot = (i: number, j: number) => at(i, j);
  loaf(pen, things, ...spot(0.26, 0.62), 1.5);
  onion(pen, things, ...spot(0.5, 0.75), 1.35, 0.3);
  onion(pen, things, ...spot(0.6, 0.3), 1.35, -0.5);
  loaf(pen, things, ...spot(0.4, 0.2), 1.3);
  jug(pen, things, ...spot(0.8, 0.55), 0.95, things.blue);
}

const bite = (things: Things, food: number): Spot => (hand) => (food < 0.55 ? loaf(hand, things, 0.03, 0.02, 1.1, -0.5) : onion(hand, things, 0.02, 0.04, 1.1, 0.5));

// ── Around the building site ─────────

function palm(pen: Pen, things: Things, a: number, b: number, size: number, sway: number) {
  const { look } = pen;
  const foot = on(a, b);
  pen.facet(things.shadow, [foot[0], foot[1] - 0.05], [foot[0] + 1.9 * size, foot[1] - 0.5 * size], [foot[0] + 2.0 * size, foot[1] - 0.36 * size], [foot[0], foot[1] + 0.05]);
  pen.disc(things.shadow, foot[0] + 2.2 * size, foot[1] - 0.48 * size, 0.7 * size, 0.2 * size, -0.2);
  pen.at(foot[0], foot[1], size, (p) => {
    const crown: Dot = [sway * 0.4, -2.1];
    p.limb(things.wood, [[0, 0], [sway * 0.05, -0.8], [sway * 0.2, -1.5], crown], [0.12, 0.09, 0.075, 0.07]);
    for (let i = 1; i < 9; i++) {
      const y = -i * 0.22;
      const x = sway * 0.4 * (i / 9.5) ** 1.8;
      p.line(deep(look, things.wood, 0.4), 0.022, [x - 0.08, y + 0.03], [x, y - 0.02], [x + 0.08, y + 0.03]);
    }
    const dates = near(look, 20, look.night ? 0.6 : 0.42);
    for (const [turn, long] of [[-2.7, 0.95], [-0.42, 0.95], [-2.15, 0.9], [-1, 0.9], [-1.57, 0.72], [2.9, 0.75], [0.24, 0.75]]) {
      const tip = polar(long, turn, crown[0], crown[1]);
      const sag: Dot = [tip[0], tip[1] + 0.36];
      const mid: Dot = [mix(crown[0], tip[0], 0.55), mix(crown[1], tip[1], 0.55) - 0.12];
      p.form(turn > 0 || turn < -2.6 ? deep(look, things.green, 0.2) : things.green, (c) => {
        c.moveTo(...crown);
        c.quadraticCurveTo(mid[0], mid[1] - 0.12, ...sag);
        // The lower edge of a leaf is notched
        for (let k = 5; k >= 1; k--) {
          const t = k / 6;
          const x = mix(mix(crown[0], mid[0], t), mix(mid[0], sag[0], t), t);
          const y = mix(mix(crown[1], mid[1], t), mix(mid[1], sag[1], t), t);
          c.lineTo(x, y + 0.24 - Math.abs(t - 0.5) * 0.2);
          c.lineTo(x - (sag[0] - crown[0]) * 0.07, y + 0.05);
        }
        c.closePath();
      });
    }
    for (const [x, y] of [[-0.1, 0.12], [0.1, 0.14], [0, 0.2]]) p.ball(dates, crown[0] + x, crown[1] + y, 0.075);
  });
}

/** A block on runners, with ropes to the front */
function sledge(pen: Pen, things: Things, stone: Stone, a: number, b: number, slope = 0) {
  const base = on(a, b);
  pen.at(base[0], base[1], 1, (p) => {
    const runner = (dy: number) => p.curve(things.wood, 0.085, [[-0.72, dy], [0.6, dy + 0.06], [0.82, dy - 0.02], [0.92, dy - 0.16]]);
    p.disc(things.shadow, 0.1, 0.03, 1, 0.12);
    runner(-0.18);
    block(p, stone, -0.56, 0, 0.44, 0.62, 0.06, 0.62);
    runner(0);
  }, slope);
}

function coil(pen: Pen, things: Things, a: number, b: number) {
  const [x, y] = on(a, b);
  for (const [dy, r] of [[0, 0.26], [-0.05, 0.25], [-0.1, 0.24]]) pen.stroke(deep(pen.look, things.crust, 0.6), 0.075, (c) => c.ellipse(x, y + dy, r, r * 0.42, 0, 0, TAU));
  for (const [dy, r] of [[0, 0.26], [-0.05, 0.25], [-0.1, 0.24]]) pen.stroke(light(pen.look, things.crust, 0.35), 0.045, (c) => c.ellipse(x, y + dy, r, r * 0.42, 0, 0, TAU));
}

/** Asleep on the ground, about 2.4 units long, the head to the right */
function camel(pen: Pen, things: Things, blanket: string) {
  const { look } = pen;
  const hide = lerpColor(near(look, 32, look.night ? 0.62 : 0.6), things.crust, 0.35);
  const dark = deep(look, hide, 0.5);
  pen.disc(things.shadow, 0.2, 0.02, 1.5, 0.16);
  pen.curve(dark, 0.05, [[-0.98, -0.42], [-1.14, -0.3], [-1.1, -0.08]]);
  pen.blob(hide, [[-1, -0.2], [-0.98, -0.52], [-0.62, -0.74], [-0.3, -1.12], [0.02, -1.16], [0.3, -0.76], [0.66, -0.62], [0.82, -0.3], [0.68, -0.02], [-0.8, 0]]);
  // Folded legs
  pen.limb(hide, [[-0.7, -0.22], [-0.3, -0.12], [-0.62, -0.03]], [0.19, 0.11, 0.07]);
  pen.limb(hide, [[0.52, -0.22], [0.82, -0.1], [0.36, -0.03]], [0.15, 0.1, 0.07]);
  // The neck goes down and up again to the head, which lies on its own chin
  pen.limb(hide, [[0.62, -0.42], [0.98, -0.12], [1.34, -0.2], [1.5, -0.36]], [0.2, 0.15, 0.12, 0.12]);
  pen.at(1.55, -0.4, 1, (h) => {
    h.limb(hide, [[-0.06, -0.02], [0.14, 0.02], [0.4, 0.1]], [0.15, 0.13, 0.11]);
    h.limb(hide, [[-0.1, -0.1], [-0.2, -0.2]], [0.05, 0.03]);
    h.arc(look.ink, 0.032, 0.06, -0.04, 0.05, 0.15, Math.PI - 0.15);
    h.arc(look.ink, 0.026, 0.42, 0.12, 0.09, 1.9, 3.2);
    h.disc(look.ink, 0.44, 0.04, 0.02, 0.014);
    h.blob(dark, [[-0.12, -0.16], [0.02, -0.22], [0.08, -0.14], [-0.04, -0.1]], 0);
  }, 0.12);
  // Blanket over the hump
  const cloth: readonly Dot[] = [[-0.52, -0.86], [-0.3, -1.14], [0.02, -1.18], [0.22, -0.92], [0.3, -0.46], [-0.08, -0.4], [-0.52, -0.46]];
  pen.blob(blanket, cloth);
  pen.clip((c) => traceSmooth(c, cloth), () => {
    for (const [y, tone] of [[-0.62, things.white], [-0.98, things.gold]] as const) pen.line(tone, 0.07, [-0.7, y], [0.5, y]);
    for (let i = 0; i < 7; i++) pen.facet(things.white, [-0.56 + i * 0.14, -0.86], [-0.49 + i * 0.14, -0.74], [-0.42 + i * 0.14, -0.86]);
  });
  for (let i = 0; i < 6; i++) pen.line(things.gold, 0.03, [-0.48 + i * 0.145, -0.44], [-0.5 + i * 0.145, -0.33]);
}

/** The plan of the pyramid hangs on poles and gives shade */
function planTent(pen: Pen, things: Things, blanket: string) {
  const paper = light(pen.look, things.crust, 0.62);
  const ink = near(pen.look, 215, 0.3);
  const [l, r] = [-1.55, 1.85];
  pen.facet(things.shadow, [l + 0.2, -0.4], [r + 0.7, -0.5], [r + 0.5, 0.25], [l - 0.1, 0.25]);
  for (const x of [l + 0.35, r - 0.1]) pen.limb(things.wood, [[x, -0.42], [x, -2.15]], [0.05, 0.045]);
  camel(pen, things, blanket);
  const sheet: readonly Dot[] = [[l - 0.15, -1.52], [l + 0.35, -2.18], [r - 0.1, -2.18], [r + 0.2, -1.52]];
  pen.form(paper, (c) => {
    c.moveTo(...sheet[0]);
    c.lineTo(...sheet[1]);
    c.quadraticCurveTo((l + r) / 2, -2.02, ...sheet[2]);
    c.lineTo(...sheet[3]);
    c.quadraticCurveTo((l + r) / 2, -1.3, ...sheet[0]);
  });
  // What should be built
  const base = -1.52;
  pen.line(ink, 0.035, [-0.72, base], [0.16, base - 0.52], [1, base + 0.02], [-0.72, base]);
  for (const t of [0.28, 0.54, 0.78]) pen.line(ink, 0.025, [mix(0.16, -0.72, t), mix(base - 0.52, base, t)], [mix(0.16, 1, t), mix(base - 0.52, base + 0.02, t)]);
  pen.arc(ink, 0.028, -1.05, base - 0.2, 0.11, 0, TAU);
  for (let i = 0; i < 5; i++) pen.line(ink, 0.022, polar(0.15, i * 1.256, -1.05, base - 0.2), polar(0.2, i * 1.256, -1.05, base - 0.2));
  pen.line(ink, 0.025, [1.26, base - 0.4], [1.26, base - 0.02]);
  for (const [x, top] of [[l - 0.36, l - 0.13], [r + 0.5, r + 0.18]]) pen.limb(things.wood, [[x, 0.24], [top, -1.55]], [0.055, 0.05]);
}

// ── Pyramids ─────────

interface Site {
  pen: Pen;
  things: Things;
  /** Decides whether somebody has time for lunch */
  busy: (roll: number) => boolean;
  person: (key: number, a: number, b: number, z: number, pose: Pose, mirror?: boolean, extra?: Extras, size?: number, hat?: Hat) => void;
  roll: (key: number) => number;
}

interface Pile {
  stone: Stone;
  /** Courses that have been laid, and how many there will be */
  laid: number;
  courses: number;
  wide: number;
}

const edge = (k: number) => k * INSET;

/** One course after the other, each a little smaller, with joints between the blocks */
function pile(pen: Pen, things: Things, { stone, laid, wide }: Pile, tint: (key: number) => number, cased = 0) {
  const { look } = pen;
  const tall = laid * HIGH;
  // The shadow of a high thing is long, even at noon
  const tip = on(wide / 2 + tall * 1.25, wide / 2 + tall * 0.5);
  pen.poly(things.shadow, [on(0, wide * 0.3), on(wide, 0), on(wide + tall * 0.5, tall * 0.16), tip, on(wide * 0.5, wide)], 0);
  const joint = deep(look, stone.light, 0.42);
  for (let k = 0; k < laid; k++) {
    const [from, to, z0, z1] = [edge(k), wide - edge(k), k * HIGH, (k + 1) * HIGH];
    if (k >= laid - cased) continue;
    block(pen, stone, from, from, to, to, z0, z1);
    const long = 0.78;
    const start = Math.ceil(from / long - (k % 2) / 2);
    for (let i = start - 1; (i + (k % 2) / 2) * long < to; i++) {
      const s = (i + (k % 2) / 2) * long;
      const [a0, a1] = [Math.max(from, s), Math.min(to, s + long)];
      if (a1 <= a0) continue;
      const tone = tint(k * 37 + i);
      if (tone < 0.32) pen.facet(lerpColor(stone.light, tone < 0.16 ? stone.tread : stone.shade, tone < 0.16 ? 0.6 : 0.24), on(a0, from, z1), on(a1, from, z1), on(a1, from, z0), on(a0, from, z0));
      if (tone < 0.16) pen.facet(lerpColor(stone.shade, stone.light, 0.18), on(to, a0, z1), on(to, a1, z1), on(to, a1, z0), on(to, a0, z0));
      if (s > from + 0.12 && s < to - 0.12) {
        pen.line(joint, 0.014, on(s, from, z1), on(s, from, z0));
        pen.line(deep(look, stone.shade, 0.4), 0.014, on(to, s, z1), on(to, s, z0));
      }
    }
    // Cut edges catch the light
    pen.line(stone.tread, 0.022, on(from + 0.04, from, z1 - 0.03), on(to - 0.03, from, z1 - 0.03));
  }
  if (cased > 0) {
    // The upper part already has its smooth coat
    const k = laid - cased;
    const [from, to, z0] = [edge(k) - 0.08, wide - edge(k) + 0.08, k * HIGH];
    const [f1, t1, z1] = [edge(laid) - 0.02, wide - edge(laid) + 0.02, tall];
    const coat = light(look, stone.light, 0.62);
    pen.poly(coat, [on(f1, f1, z1), on(t1, f1, z1), on(to, from, z0), on(from, from, z0)]);
    pen.poly(lerpColor(stone.shade, things.white, 0.3), [on(t1, f1, z1), on(t1, t1, z1), on(to, to, z0), on(to, from, z0)]);
    for (const t of [0.34, 0.68]) pen.line(stone.light, 0.014, on(mix(f1, from, t), mix(f1, from, t), mix(z1, z0, t)), on(mix(t1, to, t), mix(f1, from, t), mix(z1, z0, t)));
    pen.poly(stone.tread, [on(f1, f1, z1), on(t1, f1, z1), on(t1, t1, z1), on(f1, t1, z1)]);
  }
}

/** Somebody eats on the steps, wherever there is a place */
function lunchOnSteps({ things, busy, person, roll, pen }: Site, { laid, wide }: Pile, free: (k: number, a: number) => boolean = () => true) {
  let seat = 0;
  for (let k = 0; k < laid; k++) {
    const [from, to] = [edge(k), wide - edge(k)];
    for (let i = 0; i < 9; i++) {
      const a = 0.5 + i * 1.02 + (k % 3) * 0.34;
      seat++;
      if (a < from + 0.24 || a > to - 0.3 || (i + k) % 3 !== 0 || !free(k, a)) continue;
      const [r, food, side] = [roll(seat), roll(seat + 100), roll(seat + 200)];
      if (!busy(r)) continue;
      const z = (k + 1) * HIGH;
      if (food > 0.92) {
        stand(pen, a, from + 0.12, z, 0.46, (p) => drawCat(p, side < 0.5 ? things.coal : things.gold, side < 0.5 ? things.white : things.coal, side < 0.5 ? 'walk' : 'sit'), side < 0.3);
        continue;
      }
      person(seat, a, from + 0.1, z, food > 0.78 ? STANCES.sitWave : STANCES.sitEat, side < 0.5, { held: [null, food > 0.78 ? null : bite(things, food)] }, 0.94);
      if (food < 0.4) jug(pen, things, ...on(a + (side < 0.5 ? 0.34 : -0.34), from + 0.12, z), 0.62, food < 0.2 ? things.red : things.blue);
    }
  }
}

/** A ramp of earth along the front, from the ground at the left up to the right */
function ramp(pen: Pen, things: Things, a0: number, a1: number, high: number) {
  const stone: Stone = { light: things.dune, shade: deep(pen.look, things.dune, 0.4), tread: light(pen.look, things.dune, 0.42) };
  const [b0, b1] = [-1.05, 0.02];
  pen.poly(stone.shade, [on(a1, b0, high), on(a1, b1, high), on(a1, b1), on(a1, b0)]);
  pen.poly(stone.light, [on(a0, b0), on(a1, b0, high), on(a1, b0)]);
  pen.poly(stone.tread, [on(a0, b0), on(a1, b0, high), on(a1, b1, high), on(a0, b1)]);
  // Logs to roll on
  const count = Math.round((a1 - a0) / 0.42);
  for (let i = 1; i < count; i++) {
    const t = i / count;
    pen.line(deep(pen.look, things.wood, 0.3), 0.07, on(mix(a0, a1, t), b0 + 0.1, high * t + 0.01), on(mix(a0, a1, t), b1 - 0.1, high * t + 0.01));
    pen.line(things.wood, 0.045, on(mix(a0, a1, t), b0 + 0.1, high * t + 0.02), on(mix(a0, a1, t), b1 - 0.1, high * t + 0.02));
  }
  for (const [t, y] of [[0.5, 0.3], [0.72, 0.5], [0.86, 0.34], [0.64, 0.2]]) pen.disc(deep(pen.look, things.dune, 0.2), ...on(mix(a0, a1, t), b0, high * t * y), 0.05, 0.035);
}

type Scene = (site: Site, pile: Pile) => void;

const topOf = ({ laid, wide }: Pile) => ({ z: laid * HIGH, from: edge(laid - 1), to: wide - edge(laid - 1), mid: wide / 2 });

const SCENES: readonly { draw: Scene; share: number; size: number; stone: number }[] = [
  { // Ready but for the point, and that is still at the bottom
    size: 9,
    share: 1,
    stone: 0,
    draw: (site, work) => {
      const { pen, things, person } = site;
      pile(pen, things, work, site.roll);
      lunchOnSteps(site, work, (k, a) => !(k < 3 && a > work.wide - 2.1));
      const { z, mid } = topOf(work);
      person(1, mid - 0.05, mid - 0.2, z, STANCES.cheer, false, {}, 0.96);
      // It waits on its sledge
      const a = work.wide - 1.2;
      sledge(pen, things, work.stone, a - 0.2, -1.5);
      capstone(pen, things, a - 0.26, -1.2, 0.6, 1.3);
      person(2, a - 1.7, -1.5, 0, STANCES.point, false);
      person(3, a - 2.35, -1.9, 0, STANCES.hips, false, {}, 1, 'straw');
      person(4, a + 1.2, -1.5, 0, STANCES.floor, true, { held: [null, bite(things, 0.2)] });
    },
  },
  { // Half high: a large lunch on the last course, the sledge waits on the ramp
    size: 8,
    share: 0.55,
    stone: 1,
    draw: (site, work) => {
      const { pen, things, person, busy, roll } = site;
      pile(pen, things, work, site.roll);
      const { z, from, to, mid } = topOf(work);
      const guests = to - from > 1.8;
      if (guests) {
        person(10, from + 0.5, mid + 0.55, z, STANCES.floor, false, { held: [null, bite(things, 0.1)] });
        person(11, to - 0.4, mid + 0.6, z, STANCES.cheer, false);
        picnicCloth(pen, things, mid, mid + 0.05, z, (to - from) * 0.62, 1.1, things.red, busy(0.5));
        if (busy(0.3)) person(12, to - 0.36, from + 0.4, z, STANCES.floor, true, { held: [null, bite(things, 0.8)] });
        stand(pen, from + 0.36, from + 0.34, z, 0.5, (p) => drawCat(p, things.white, things.coal, 'sit'));
      }
      const [a1, high] = [work.wide * 0.86, Math.min(work.laid, 3) * HIGH];
      lunchOnSteps(site, { ...work, laid: work.laid - 1 }, (k, a) => k >= Math.min(work.laid, 3) - 1 || a > a1 + 0.3);
      ramp(pen, things, -1.3, a1, high);
      const t = 0.5;
      const [sa, sz] = [mix(-1.3, a1, t), high * t];
      pen.at(0, -sz, 1, (p) => sledge(p, things, work.stone, sa, -0.82, -Math.atan2(high, a1 + 1.3) * 0.9));
      const [r0, r1] = [on(sa + 0.95, -0.75, sz + 0.34), on(a1 - 0.36, -0.7, high + 0.3)];
      pen.curve(light(pen.look, things.crust, 0.2), 0.03, [r0, [(r0[0] + r1[0]) / 2, (r0[1] + r1[1]) / 2 + 0.24], r1]);
      person(13, a1 - 0.5, -0.6, high, STANCES.sitEat, false, { held: [null, bite(things, roll(9))] });
      person(14, sa - 0.1, -0.6, sz + 0.68, STANCES.sit, true, {}, 0.94);
      if (busy(0.6)) person(15, -0.7, -1.7, 0, STANCES.lounge, false, {}, 1, 'straw');
    },
  },
  { // Its point has been carried up the wrong way
    size: 7,
    share: 1,
    stone: 2,
    draw: (site, work) => {
      const { pen, things, person } = site;
      pile(pen, things, work, site.roll);
      const { z, mid } = topOf(work);
      lunchOnSteps(site, work, (k, a) => k < work.laid - 2 && Math.abs(a - mid) > 0.1);
      capstone(pen, things, mid, mid, z, 1.15, true);
      const k = work.laid - 1;
      for (const side of [-1, 1]) person(20 + side, mid + side * 0.86, edge(k - 1) + 0.16, k * HIGH, { ...STANCES.lift, hands: [[0.3, -0.92], [0.32, -0.86]] }, side > 0, {}, 0.94);
      // The foreman has looked at the plan again
      person(22, -0.5, -0.9, 0, { ...STANCES.offer, hands: [[0.24, -0.5], [0.26, -0.72]], mood: 'open' }, false, {
        held: [null, (hand) => {
          hand.poly(light(hand.look, things.crust, 0.6), [[-0.04, -0.2], [0.5, -0.3], [0.56, 0.18], [0.02, 0.26]]);
          hand.line(near(hand.look, 215, 0.3), 0.024, [0.1, 0.1], [0.27, -0.16], [0.44, 0.05], [0.1, 0.1]);
        }],
      }, 1.04, 'turban');
      person(23, 0.9, -1.2, 0, { ...STANCES.hips, mood: 'open' }, false);
    },
  },
  { // Only begun: strings, pegs, and a camel that sleeps in the shade of the plan
    size: 6,
    share: 0.36,
    stone: 3,
    draw: (site, work) => {
      const { pen, things, person, busy } = site;
      const { stone, laid, wide } = work;
      pile(pen, things, work, site.roll);
      const { z, from, to } = topOf(work);
      for (const [i, a] of [from + 0.5, from + 1.6, to - 1.2].entries()) if (a < to - 0.8) {
        block(pen, stone, a, from + 1 + i * 0.5, a + 0.74, from + 1.5 + i * 0.5, z, z + HIGH);
        if (i === 1) stand(pen, a + 0.36, from + 1.7, z + HIGH, 0.52, (p) => drawCat(p, things.gold, things.coal, 'sit'));
      }
      lunchOnSteps(site, { ...work, laid: Math.max(1, laid - 1) });
      // A block is a table
      const b = -1.4;
      for (const a of [0.05, 2.5]) block(pen, stone, a - 0.24, b + 0.12, a + 0.24, b + 0.5, 0, 0.26);
      person(30, 0.05, b + 0.3, 0.3, STANCES.sitEat, false, { held: [null, bite(things, 0.7)] });
      person(31, 2.5, b + 0.4, 0.3, STANCES.sitEat, true, { held: [null, bite(things, 0.3)] }, 0.96);
      block(pen, stone, 0.85, b, 1.75, b + 0.6, 0, 0.42);
      picnicCloth(pen, things, 1.3, b + 0.3, 0.42, 0.7, 0.6, things.blue, false);
      loaf(pen, things, ...on(1.12, b + 0.25, 0.43), 1.3);
      onion(pen, things, ...on(1.42, b + 0.35, 0.43), 1.3, 0.2);
      if (busy(0.4)) jug(pen, things, ...on(1.62, b + 0.14, 0.43), 0.7, things.red);
      stand(pen, wide * 0.86, -1.15, 0, 0.94, (p) => planTent(p, things, things.red));
    },
  },
  { // The first with its smooth white coat; flags are up already
    size: 8,
    share: 1,
    stone: 4,
    draw: (site, work) => {
      const { pen, things, person, busy } = site;
      const { wide, laid } = work;
      // Only a pyramid that has all of its courses gets its coat and its point
      const ready = laid >= work.courses - 1;
      const cased = ready ? Math.min(3, laid - 1) : 0;
      pile(pen, things, work, site.roll, cased);
      const { z, mid } = topOf(work);
      if (ready) capstone(pen, things, mid, mid, z, wide - edge(laid) * 2 + 0.1);
      else person(43, mid, mid - 0.2, z, STANCES.cheer);
      lunchOnSteps(site, { ...work, laid: laid - cased });
      // Bunting down to a pole
      const [a, b] = [on(mid, mid, z + 0.4), on(-0.9, -0.4, 1.7)];
      const line: Dot[] = Array.from({ length: 13 }, (_, i) => [mix(a[0], b[0], i / 12), mix(a[1], b[1], i / 12) + Math.sin((i / 12) * Math.PI) * 0.5]);
      pen.limb(things.wood, [on(-0.9, -0.4), b], [0.05, 0.04]);
      pen.curve(things.coal, 0.022, line);
      const flags = [things.red, things.white, things.blue, things.gold];
      line.slice(1, -1).forEach(([x, y], i) => pen.poly(flags[i % 4], [[x - 0.1, y - 0.03], [x + 0.1, y + 0.0], [x - 0.01, y + 0.26]]));
      for (let i = 0; i < 3; i++) if (busy(i * 0.32)) {
        const seat = wide * 0.3 + i * 1.5;
        person(40 + i, seat, -1.5 + (i % 2) * 0.3, 0, i === 1 ? STANCES.lounge : STANCES.floor, i === 2, i === 1 ? {} : { held: [null, bite(things, i * 0.4)] });
      }
      picnicCloth(pen, things, wide * 0.3 + 0.8, -1.9, 0, 1.2, 0.8, things.green, true);
    },
  },
];

/** Loaded with one block, or with everything for lunch */
function reedBoat({ pen, things, person }: Site, stone: Stone, key: number, lunchBoat: boolean) {
  const reed = lerpColor(things.crust, things.gold, 0.4);
  const wake = light(pen.look, things.water, 0.55);
  for (const [dx, dy, w] of [[-0.5, 0.26, 1.7], [0.5, 0.4, 1.1]]) pen.line(wake, 0.04, [dx - w, dy], [dx + w, dy]);
  if (lunchBoat) {
    for (const [i, x] of [-0.62, -0.18, 0.26].entries()) pen.poly(things.wood, [[x - 0.24, -0.5], [x + 0.24, -0.5], [x + 0.18, 0], [x - 0.18, 0]].map(([u, v]): Dot => [u, v + i * 0.01]));
    for (let i = 0; i < 9; i++) (i % 3 ? loaf : onion)(pen, things, -0.78 + (i % 5) * 0.27, -0.5 - Math.floor(i / 5) * 0.09, 1.3, (i % 3) * 0.4 - 0.4);
  } else pen.at(0, -0.1, 1, (load) => block(load, stone, -0.75, 0, 0.25, 0.62, 0, 0.64));
  person(key, 1.02 / 0.95, 0, 0.1 + (1.02 / 0.95) * 0.11, { ...STANCES.offer, hands: [[0.18, -0.78], [0.22, -0.5]] }, false, {
    held: [null, (hand) => hand.line(things.wood, 0.045, [-0.09, -0.75], [0.17, 0.95])],
  });
  person(key + 1, -1.2 / 0.95, 0, 0.12 - (1.2 / 0.95) * 0.11, { ...STANCES.floor, feet: [[0.3, -0.02], [0.24, 0]] }, false, { held: [null, bite(things, lunchBoat ? 0.1 : 0.8)] }, 0.94);
  pen.blob(reed, [[-2, -0.9], [-1.62, -0.26], [-0.76, 0.16], [0.76, 0.16], [1.62, -0.26], [2, -0.9], [1.68, -0.6], [1.1, -0.22], [0, -0.1], [-1.1, -0.22], [-1.68, -0.6]]);
  for (const dx of [-1.3, -0.65, 0, 0.65, 1.3]) pen.line(things.red, 0.06, [dx * 1.02, -0.13 - Math.abs(dx) ** 2 * 0.1], [dx * 0.98, 0.13 - Math.abs(dx) ** 2 * 0.15]);
}

/** Small scenes on the sand between the pyramids */
const ERRANDS: readonly ((site: Site, stone: Stone) => void)[] = [
  // The baker brings more, and somebody small helps to eat it
  ({ pen, things, person }) => {
    person(0, 0, 0, 0, { ...STANCES.walk, hands: [[-0.1, -1.0], [0.16, -1.0]], arms: [1, -1] }, false, {
      head: (head) => head.at(0, -1.3, 9.4, (tray) => {
        for (const [x, y] of [[-0.24, -0.06], [0, -0.06], [0.24, -0.06], [-0.12, -0.15], [0.12, -0.15]]) loaf(tray, things, x, y, 1.15);
        tray.box(things.wood, -0.42, -0.06, 0.84, 0.08, 0.04);
      }),
    }, 1, 'scarf');
    person(1, -0.95, 0.1, 0, { ...STANCES.run, mood: 'laugh' }, false, { held: [null, bite(things, 0.1)] }, 0.76);
    stand(pen, -1.75, 0, 0, 0.44, (p) => drawCat(p, things.white, things.coal, 'walk'));
  },
  // A nap on the block that should have been delivered
  ({ pen, things, person }, stone) => {
    sledge(pen, things, stone, 0, 0);
    person(2, 0.05, 0.2, 0.62, { ...STANCES.lounge, mood: 'sleep', nod: -0.2 }, false, {}, 0.98, 'straw');
    coil(pen, things, 1.6, -0.3);
    person(3, -1.5, -0.2, 0, STANCES.floor, true, { held: [null, bite(things, 0.8)] });
  },
  // The cat sits for its portrait
  ({ pen, things, person }, stone) => {
    block(pen, stone, -0.6, 0, 0.6, 0.8, 0, 0.34);
    stand(pen, 0, 0.35, 0.34, 1.25, (p) => {
      drawCat(p, stone.light, stone.shade, 'sit');
      p.line(things.gold, 0.08, [-0.02, -0.66], [0.22, -0.66]);
    });
    person(4, 1.35, -0.2, 0, { ...STANCES.offer, hands: [[0.3, -0.76], [0.26, -0.52]] }, true, {
      held: [(hand) => hand.line(things.coal, 0.045, [0, 0.03], [0.16, -0.03]), (hand) => {
        hand.line(things.wood, 0.045, [0, 0.02], [0.06, -0.2]);
        hand.box(things.wood, -0.05, -0.32, 0.22, 0.13, 0.03);
      }],
    });
    block(pen, stone, -1.75, -0.3, -1.15, 0.2, 0, 0.3);
    stand(pen, -1.45, -0.1, 0.3, 0.52, (p) => drawCat(p, things.coal, things.white, 'sit'));
  },
  // A game with pebbles and onions
  ({ pen, things, person }, stone) => {
    person(5, -0.9, 0.2, 0, STANCES.floor);
    person(6, 0.95, 0.2, 0, { ...STANCES.floor, hands: [[0.24, -0.3], [0.32, -0.36]], mood: 'laugh' }, true);
    block(pen, stone, -0.42, 0, 0.42, 0.56, 0, 0.3);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) if ((i + j) % 2) pen.facet(things.blue, on(-0.42 + i * 0.21, j * 0.186, 0.3), on(-0.21 + i * 0.21, j * 0.186, 0.3), on(-0.21 + i * 0.21, (j + 1) * 0.186, 0.3), on(-0.42 + i * 0.21, (j + 1) * 0.186, 0.3));
    onion(pen, things, ...on(-0.2, 0.2, 0.3), 1.1);
    onion(pen, things, ...on(0.2, 0.4, 0.3), 1.1, 0.2);
    person(7, 0.1, -0.7, 0, { ...STANCES.look, hands: [[0.06, -0.42], [0.12, -0.44]] }, true);
  },
];

// scheme-mode: semantic — bg tints the desert, foregrounds for stones, cloth and river
export const pyramidBuilderPicnic: PatternGenerator = {
  name: 'pyramid-builder-picnic',
  displayName: 'Pyramid Builder Picnic',
  description:
    'Lunch break among stepped pyramids: builders eat bread and onions on the courses, a block is a table, one point went up the wrong way and another is still at the bottom, a cat inspects, and a camel sleeps in the shade of the plan.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pyramidSize = getParam(options, paramDefs, 'pyramidSize');
    const building = getParam(options, paramDefs, 'building');
    const lunch = getParam(options, paramDefs, 'lunch');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.094, 17);
    const [slideX, slideY, firstScene, strideRoll, flip, firstStone] = rolls(forkRand(rand), 6);
    const stride = pick([1, 2, 3, 4], strideRoll);
    const placeAt = forkPlaces(rand);
    const day = (hue: number, level: number, after: number) => near(look, hue, night ? after : level);
    const sand = lerpColor(bg, day(42, 0.84, 0.3), night ? 0.5 : single ? 0.12 : 0.4);
    const dusk = single ? ink : lerpColor(near(look, 330, night ? 0.2 : 0.3), near(look, 250, night ? 0.2 : 0.3), 0.5);
    const stoneOf = (hue: number, level: number, after: number): Stone => {
      const front = day(hue, level, after);
      return { light: front, shade: lerpColor(front, dusk, single ? (night ? 0.62 : 0.56) : 0.5), tread: light(look, front, night ? 0.36 : 0.6) };
    };
    const things: Things = {
      sand,
      dune: lerpColor(sand, day(32, 0.62, 0.44), single ? 0.3 : 0.42),
      shadow: lerpColor(sand, night ? ink : day(262, 0.36, 0.2), night ? 0.55 : single ? 0.24 : 0.3),
      wood: day(28, 0.42, 0.5),
      white: toned(look, pale, night ? 0.92 : 0.99),
      red: day(6, single ? 0.42 : 0.48, 0.56),
      blue: day(212, single ? 0.3 : 0.4, 0.54),
      gold: day(45, single ? 0.72 : 0.74, 0.8),
      green: day(145, single ? 0.38 : 0.42, 0.5),
      plum: day(315, 0.42, 0.56),
      coal: toned(look, ink, night ? 0.24 : 0.08),
      water: day(205, single ? 0.62 : 0.56, 0.42),
      crust: lerpColor(day(34, 0.62, 0.66), day(20, 0.56, 0.6), 0.4),
      stones: single
        ? [stoneOf(0, 0.66, 0.72), stoneOf(0, 0.44, 0.5), stoneOf(0, 0.58, 0.84), stoneOf(0, 0.36, 0.42), stoneOf(0, 0.76, 0.62)]
        : [stoneOf(44, 0.77, 0.7), stoneOf(12, 0.64, 0.58), stoneOf(305, 0.6, 0.52), stoneOf(36, 0.86, 0.78), stoneOf(165, 0.62, 0.5)],
    };
    const clothes = single ? [things.white, things.blue, things.gold] : [things.white, things.blue, things.red, things.green, things.plum, things.gold];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit * (flip < 0.5 ? 1 : -1), unit);
    const pen = new Pen(ctx, look, unit, 0.022);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    pen.flat(sand, -halfX, -halfY, halfX * 2, halfY * 2);

    // Two rows of pyramids, then the river, and so on
    const [across, down, stream] = [9.1, 5.1, 2.5];
    const period = down * 2 + stream;
    const offX = (slideX - 0.5) * across;
    const offY = (slideY - 0.5) * 3.4 + 1.6;
    const lineOf = (row: number) => offY + row * down + Math.floor(row / 2) * stream;
    const firstRow = Math.floor((-halfY - offY) / period) * 2 - 1;
    const lastRow = Math.ceil((halfY - offY) / period) * 2 + 3;

    // Dunes, ripples and the river lie under everything
    for (let row = firstRow; row <= lastRow; row++) {
      const y = lineOf(row);
      const wave = (x: number, k: number) => Math.sin(x * 0.42 + row * 2.1 + k) * 0.34 + Math.sin(x * 0.17 + k * 2.3 + row) * 0.4;
      const band = (top: (x: number) => number, bottom: (x: number) => number, color: string, rim = 0) => pen.form(color, (c) => {
        for (let x = -halfX - 1; x <= halfX + 1.5; x += 0.5) c.lineTo(x, top(x));
        for (let x = halfX + 1.5; x >= -halfX - 1; x -= 0.5) c.lineTo(x, bottom(x));
        c.closePath();
      }, rim);
      band((x) => y - 2.2 + wave(x, 0) * 1.3, (x) => y + 0.5 + wave(x, 3), lerpColor(sand, things.dune, 0.24));
      for (let i = Math.floor((-halfX - offX) / 2.3) - 1; i * 2.3 + offX < halfX + 1; i++) {
        const [dx, dy, kind] = rolls(placeAt(row, i, 5), 3);
        const [x, gy] = [offX + (i + dx) * 2.3, y - 2.6 + dy * 4.6];
        if (kind < 0.5) pen.curve(things.dune, 0.035, [[x - 0.5, gy], [x - 0.2, gy - 0.07], [x + 0.1, gy + 0.02], [x + 0.5, gy - 0.05]]);
        else if (kind < 0.8) pen.disc(things.dune, x, gy, 0.07 + dx * 0.06, 0.04);
        else for (const lean of [-0.12, 0, 0.12]) pen.line(things.green, 0.04, [x, gy], [x + lean, gy - 0.24]);
      }
      if (wrap(row, 2) === 1) {
        const mid = y + 1.75 + stream / 2 - 0.4;
        band((x) => mid - 1.12 + wave(x, 1), (x) => mid + 1.12 + wave(x, 1.5), lerpColor(sand, things.green, night ? 0.4 : 0.5));
        band((x) => mid - 0.86 + wave(x, 1), (x) => mid + 0.86 + wave(x, 1.5), things.water, 0.03);
        for (let i = Math.floor((-halfX - offX) / 1.4) - 1; i * 1.4 + offX < halfX + 1; i++) {
          const [dx, dy, long] = rolls(placeAt(row, i, 6), 3);
          const x = offX + (i + dx) * 1.4;
          const gy = mid + (dy - 0.5) * 1.2 + wave(x, 1.2);
          pen.curve(light(look, things.water, 0.42), 0.035, [[x - 0.3 - long * 0.3, gy], [x - 0.1, gy - 0.05], [x + 0.12, gy + 0.03], [x + 0.3 + long * 0.3, gy - 0.02]]);
        }
      }
    }

    /** A place on the sand or the river with its own crowd */
    const siteAt = (spot: Pen, behind: string, ...place: number[]): Site => {
      const people = placeAt(...place, 1);
      const wears = Array.from({ length: 48 }, () => forkRand(people));
      const table = rolls(placeAt(...place, 2), 400);
      return {
        pen: spot,
        things,
        roll: (key) => table[wrap(key, 400)],
        busy: (roll) => roll < lunch,
        person: (key, a, b, z, pose, mirror = false, extra = {}, size = 1, hat) => {
          const mine = wears[wrap(key, 48)];
          const wear = wearOf(look, mine, behind, clothes);
          const [hatRoll, young] = rolls(mine, 2);
          wear.hat = hat ?? (hatRoll < 0.2 ? 'scarf' : hatRoll < 0.34 ? 'band' : hatRoll < 0.46 ? 'straw' : hatRoll < 0.54 ? 'turban' : 'none');
          if (wear.hat === 'straw') wear.hatColor = things.gold;
          wear.child = young < 0.14;
          const [px, py] = on(a, b, z);
          if (z === 0) spot.facet(things.shadow, [px - 0.1, py], [px + 1.1, py - 0.3], [px + 1.16, py - 0.16], [px + 0.1, py + 0.05]);
          spot.at(px, py, size * (wear.child ? 0.8 : 1), (p) => drawPerson(p, wear, pose, extra), 0, mirror, 0.026);
        },
      };
    };

    const planOf = (row: number, col: number) => {
      const serial = col * stride + row * 2 + Math.floor(firstScene * SCENES.length);
      const scene = SCENES[wrap(serial, SCENES.length)];
      const courses = Math.max(3, Math.round(scene.size * pyramidSize));
      // Later in the year more courses have been laid
      const share = scene.share < 1 ? scene.share * (0.5 + building * 0.62) : mix(0.42, 1, Math.min(1, building * 1.25));
      const laid = Math.max(scene.share < 0.5 ? 1 : 2, Math.round(courses * share));
      return { serial, scene, courses, laid, wide: courses * INSET * 2 + 0.3, stone: things.stones[wrap(col + row * 2 + Math.floor(firstStone * 5), 5)] };
    };

    for (let row = firstRow; row <= lastRow; row++) {
      const y = lineOf(row);
      if (wrap(row, 2) === 0) {
        // Boats on the river above this row
        const mid = y - down - stream + 1.75 + stream / 2 - 0.4;
        if (mid > -halfY - 2 && mid < halfY + 2) for (let i = Math.floor((-halfX - offX) / 8.4) - 1; i * 8.4 + offX < halfX + 2; i++) {
          const [dx, dy, load, way, tone] = rolls(placeAt(row, i, 7), 5);
          pen.at(offX + (i + dx * 0.5) * 8.4, mid + (dy - 0.5) * 0.4, 1, (spot) => reedBoat(siteAt(spot, things.water, row, i, 8), things.stones[Math.floor(tone * 5)], 0, load < 0.45), 0, way < 0.5);
        }
      }
      const shift = offX + wrap(row, 2) * across * 0.5;
      if (y - 6 > halfY || y + 5.2 < -halfY) continue;
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across)];
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const [jx, jy, palmA, palmB, sway, errand] = rolls(placeAt(row, col), 6);
        const { serial, scene, stone, laid, courses, wide } = planOf(row, col);
        pen.at(x - (wide * 1.31) / 2 + (jx - 0.5) * 0.7, y + (jy - 0.5) * 0.5, 1, (spot) => {
          if (palmA < 0.8) palm(spot, things, -1.5 - palmB * 0.4, 1.6, 0.86 + palmA * 0.3, sway - 0.5);
          scene.draw(siteAt(spot, stone.light, row, col), { stone, laid, courses, wide });
          if (palmB < 0.7 && scene.share > 0.5) palm(spot, things, wide + 0.5, -0.6 - palmA * 0.5, 0.7 + palmB * 0.4, 0.5 - sway);
        });
        // The next row stands in the gaps of this one, and a tall pyramid needs the whole gap
        const room = wrap(row, 2) === 1 || planOf(row + 1, col).laid < 6;
        pen.at(x + across * 0.5 + (sway - 0.5) * 0.8, y + 0.95, 1, (spot) => {
          const site = siteAt(spot, sand, row, col, 9);
          if (room && site.busy(errand * 1.1)) ERRANDS[wrap(serial * 3 + row, ERRANDS.length)](site, things.stones[wrap(col + row * 2 + 2 + Math.floor(firstStone * 5), 5)]);
        }, 0, palmA < 0.5);
      }
    }
    ctx.restore();
  },
};
