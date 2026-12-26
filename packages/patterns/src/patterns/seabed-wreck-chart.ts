import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, createNoise2D, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, hasWarmth, nearestHue, tossLayout, withoutColor, type Rand, type TossItem } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'chartSize', label: 'Chart Size', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'depth', label: 'Depth Steps', min: 4, max: 11, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'wrecks', label: 'Wrecks', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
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
  steel: string;
  sand: string;
  glass: string;
  shadow: string;
  bubble: string;
}
type Draw = (pen: Pen, things: Things) => void;

// ── Depth lines ─────────

/** Closed outlines of the area where a field on a grid is above a level. The rim of the grid counts as below. */
function outlines(field: Float32Array, cols: number, rows: number, level: number): Dot[][] {
  const at = (i: number, j: number) => (i <= 0 || j <= 0 || i >= cols - 1 || j >= rows - 1 ? level - 0.2 : field[j * cols + i]);
  const next = new Map<number, number>();
  const spots = new Map<number, Dot>();
  const flat = (i: number, j: number) => {
    const id = (j * cols + i) * 2;
    const [a, b] = [at(i, j), at(i + 1, j)];
    spots.set(id, [i + (level - a) / (b - a), j]);
    return id;
  };
  const steep = (i: number, j: number) => {
    const id = (j * cols + i) * 2 + 1;
    const [a, b] = [at(i, j), at(i, j + 1)];
    spots.set(id, [i, j + (level - a) / (b - a)]);
    return id;
  };
  for (let j = 0; j < rows - 1; j++) for (let i = 0; i < cols - 1; i++) {
    const code = (at(i, j) > level ? 8 : 0) + (at(i + 1, j) > level ? 4 : 0) + (at(i + 1, j + 1) > level ? 2 : 0) + (at(i, j + 1) > level ? 1 : 0);
    if (code === 0 || code === 15) continue;
    const [top, right, bottom, left] = [() => flat(i, j), () => steep(i + 1, j), () => flat(i, j + 1), () => steep(i, j)];
    // The high ground always lies on the same side of the way
    const link = (from: () => number, to: () => number) => next.set(from(), to());
    if (code === 1) link(left, bottom);
    else if (code === 2) link(bottom, right);
    else if (code === 3) link(left, right);
    else if (code === 4) link(right, top);
    else if (code === 5) {
      link(left, top);
      link(right, bottom);
    } else if (code === 6) link(bottom, top);
    else if (code === 7) link(left, top);
    else if (code === 8) link(top, left);
    else if (code === 9) link(top, bottom);
    else if (code === 10) {
      link(top, right);
      link(bottom, left);
    } else if (code === 11) link(top, right);
    else if (code === 12) link(right, left);
    else if (code === 13) link(right, bottom);
    else link(bottom, left);
  }
  const loops: Dot[][] = [];
  while (next.size > 0) {
    const [start] = next.keys();
    const loop: Dot[] = [];
    let id: number | undefined = start;
    while (id !== undefined && next.has(id)) {
      loop.push(spots.get(id)!);
      const following: number = next.get(id)!;
      next.delete(id);
      id = following;
    }
    if (loop.length > 5) loops.push(loop);
  }
  return loops;
}

/** Rounds the corners that the grid leaves */
function traceLoops(ctx: Ctx, loops: readonly Dot[][], cell: number, x: number, y: number) {
  for (const loop of loops) {
    const mid = (i: number): Dot => between(loop[i % loop.length], loop[(i + 1) % loop.length], 0.5);
    const [mx, my] = mid(0);
    ctx.moveTo(x + mx * cell, y + my * cell);
    for (let i = 1; i <= loop.length; i++) {
      const [px, py] = loop[i % loop.length];
      const [qx, qy] = mid(i);
      ctx.quadraticCurveTo(x + px * cell, y + py * cell, x + qx * cell, y + qy * cell);
    }
    ctx.closePath();
  }
}

// ── Life in the sea ─────────

function fish(pen: Pen, x: number, y: number, size: number, color: string, stripe: string, turn = 0, mirror = false) {
  pen.at(x, y, size, (p) => {
    p.form(color, (c) => {
      c.moveTo(0.5, 0);
      c.bezierCurveTo(0.3, -0.36, -0.14, -0.32, -0.34, -0.04);
      c.lineTo(-0.62, -0.26);
      c.quadraticCurveTo(-0.52, 0, -0.62, 0.26);
      c.lineTo(-0.34, 0.04);
      c.bezierCurveTo(-0.14, 0.32, 0.3, 0.36, 0.5, 0);
    }, 0.05);
    p.curve(stripe, 0.08, [[0.05, -0.2], [0, 0], [0.05, 0.2]]);
    p.disc(p.look.pale, 0.28, -0.05, 0.075);
    p.disc(p.look.ink, 0.3, -0.05, 0.042);
  }, turn, mirror);
}

function crab(pen: Pen, things: Things, x: number, y: number, size: number, color: string, claws: readonly [Dot, Dot], mood = 0) {
  pen.at(x, y, size, (p) => {
    for (const s of [-1, 1]) for (const k of [0, 1, 2]) p.curve(deep(p.look, color, 0.3), 0.05, [[s * 0.24, -0.16 + k * 0.05], [s * (0.46 - k * 0.03), -0.2 + k * 0.08], [s * (0.5 - k * 0.06), 0.02]]);
    claws.forEach(([cx, cy], i) => {
      const s = i ? 1 : -1;
      p.limb(color, [[s * 0.24, -0.24], [s * 0.42, (cy - 0.24) / 2 - 0.02], [cx, cy]], [0.05, 0.04, 0.04]);
      p.form(color, (c) => {
        c.moveTo(cx, cy);
        c.arc(cx, cy - 0.06, 0.12, Math.PI * 1.36, Math.PI * 3.1);
        c.closePath();
      });
    });
    for (const s of [-1, 1]) {
      p.line(color, 0.04, [s * 0.09, -0.34], [s * 0.1, -0.46]);
      p.ball(things.white, s * 0.1, -0.49, 0.062, 0.066, 0, 0.014);
      p.disc(p.look.ink, s * 0.095, -0.485, 0.032);
    }
    p.ball(color, 0, -0.2, 0.32, 0.2);
    if (mood) p.disc(p.look.ink, 0, -0.17, 0.05, 0.065);
    else p.arc(p.look.ink, 0.028, 0, -0.2, 0.08, 0.3, Math.PI - 0.3);
  });
}

/** Soft arms hang from its head; the eyes are closed when it is content */
function octopus(pen: Pen, things: Things, x: number, y: number, size: number, color: string, arms: readonly (readonly Dot[])[], shut = false) {
  pen.at(x, y, size, (p) => {
    for (const arm of arms) {
      p.limb(color, arm, [0.1, 0.075, 0.055, 0.028]);
      for (const [ax, ay] of sampleLimb(arm, [1], 2).slice(2)) p.disc(light(p.look, color, 0.5), ax, ay, 0.018);
    }
    p.blob(color, [[-0.26, -0.02], [-0.34, -0.34], [-0.2, -0.66], [0.08, -0.72], [0.32, -0.5], [0.3, -0.16], [0.2, 0.04]]);
    for (const [sx, sy, r] of [[-0.12, -0.56, 0.05], [0.04, -0.62, 0.035], [-0.2, -0.42, 0.03]]) p.disc(light(p.look, color, 0.4), sx, sy, r);
    for (const s of [-1, 1]) {
      if (shut) p.arc(p.look.ink, 0.034, 0.04 + s * 0.12, -0.2, 0.06, Math.PI, TAU);
      else {
        p.ball(things.white, 0.04 + s * 0.12, -0.22, 0.075, 0.085, 0, 0.014);
        p.disc(p.look.ink, 0.05 + s * 0.12, -0.21, 0.038, 0.046);
      }
    }
    p.arc(p.look.ink, 0.026, 0.04, -0.1, 0.06, 0.2, Math.PI - 0.2);
  });
}

const bubbles = (pen: Pen, things: Things, spots: readonly (readonly [number, number, number])[]) => {
  for (const [x, y, r] of spots) {
    pen.disc(withAlpha(things.bubble, 0.34), x, y, r);
    pen.arc(things.bubble, 0.026, x, y, r, 0, TAU);
    pen.arc(things.white, 0.034, x, y, r * 0.58, 3.5, 4.6);
  }
};

function weed(pen: Pen, x: number, y: number, high: number, color: string, count = 3) {
  for (let i = 0; i < count; i++) {
    const dx = (i - (count - 1) / 2) * 0.16;
    const h = high * (i % 2 ? 1 : 0.72);
    const points: Dot[] = [0, 0.33, 0.66, 1].map((t, k) => [x + dx * (1 + t * 0.9) + (k % 2 ? 0.08 : -0.06), y - h * t]);
    pen.limb(i % 2 ? color : deep(pen.look, color, 0.2), points, [0.055, 0.075, 0.06, 0.018]);
  }
}

function coral(pen: Pen, x: number, y: number, size: number, color: string) {
  pen.at(x, y, size, (p) => {
    for (const [a, b, c] of [[[0, 0], [-0.1, -0.3], [-0.36, -0.5]], [[0, 0], [0.12, -0.36], [0.34, -0.62]], [[0, 0], [0, -0.44], [-0.06, -0.8]], [[-0.08, -0.26], [-0.3, -0.26], [-0.44, -0.36]], [[0.1, -0.32], [0.32, -0.32], [0.46, -0.4]]] as Dot[][]) p.limb(color, [a, b, c], [0.09, 0.075, 0.07]);
    for (const [cx, cy] of [[-0.36, -0.5], [0.34, -0.62], [-0.06, -0.8], [0.02, -0.3]]) p.disc(light(p.look, color, 0.5), cx, cy, 0.03);
  });
}

function star(pen: Pen, x: number, y: number, r: number, color: string, turn: number) {
  const points = Array.from({ length: 10 }, (_, i) => polar(i % 2 ? r * 0.45 : r, (i / 10) * TAU + turn, x, y));
  pen.blob(color, points);
  for (let i = 0; i < 10; i += 2) pen.disc(light(pen.look, color, 0.5), ...polar(r * 0.5, (i / 10) * TAU + turn, x, y), r * 0.09);
}

/** The ground of the sea lies over the foot of a wreck */
const buried = (pen: Pen, color: string, x: number, y: number, wide: number, high: number) => pen.form(color, (c) => {
  c.moveTo(x - wide, y + high * 0.6);
  c.bezierCurveTo(x - wide * 0.7, y - high, x - wide * 0.25, y - high * 0.2, x, y - high * 0.7);
  c.bezierCurveTo(x + wide * 0.3, y - high * 1.1, x + wide * 0.7, y - high * 0.1, x + wide, y + high * 0.6);
  c.quadraticCurveTo(x, y + high * 1.2, x - wide, y + high * 0.6);
}, 0);

/** Gives neighbours different scenes. A place decides after those near it that have a lower number, so the choice stays local. */
function spread(places: readonly { x: number; y: number; order: number }[], count: number, reach: number): number[] {
  const kinds = places.map(() => -1);
  const queue = places.map((_, i) => i).sort((a, b) => places[a].order - places[b].order);
  for (const i of queue) {
    const cost = Array.from({ length: count }, (_, kind) => ((kind * 0.618 + places[i].order * 977) % 1) * 0.02);
    places.forEach((other, k) => {
      const far = Math.hypot(other.x - places[i].x, other.y - places[i].y) / reach;
      if (kinds[k] >= 0 && far < 1) cost[kinds[k]] += 1.2 - far;
    });
    kinds[i] = cost.indexOf(Math.min(...cost));
  }
  return kinds;
}

// ── Large wrecks, about two and a half units to each side ─────────

/** A school of fish swims through the hole in its side */
const galleon: Draw = (pen, things) => {
  const { look } = pen;
  const { wood, white, gold, coal, red, sand } = things;
  const dark = deep(look, wood, 0.36);
  pen.disc(things.shadow, 0.2, 0.5, 2.5, 0.34);
  pen.at(0, 0, 1, (p) => {
    // Masts with torn sails
    p.limb(dark, [[0.95, -0.9], [0.98, -2.0]], [0.07, 0.05]);
    p.limb(wood, [[-0.45, -0.9], [-0.42, -2.35]], [0.08, 0.055]);
    p.limb(wood, [[-1.2, -1.96], [0.44, -2.06]], [0.045, 0.045]);
    p.form(white, (c) => {
      c.moveTo(-1.14, -1.94);
      c.lineTo(0.38, -2.03);
      c.quadraticCurveTo(0.62, -1.5, 0.4, -1.16);
      for (const [x, y] of [[0.24, -1.36], [0.08, -1.1], [-0.12, -1.34], [-0.34, -1.02], [-0.6, -1.3], [-0.86, -1.08], [-1.0, -1.24]]) c.lineTo(x, y);
      c.quadraticCurveTo(-0.92, -1.6, -1.14, -1.94);
    });
    for (const [x, y, r] of [[-0.62, -1.62, 0.1], [0.1, -1.72, 0.13]]) p.ball(light(look, things.blue, 0.4), x, y, r, r * 1.2, 0.3, 0.018);
    p.stroke(deep(look, white, 0.2), 0.024, (c) => {
      c.moveTo(-0.96, -1.72);
      c.quadraticCurveTo(-0.2, -1.6, 0.46, -1.74);
    });
    p.poly(red, [[-0.42, -2.34], [-0.42, -2.66], [-0.86, -2.6], [-0.68, -2.5], [-0.88, -2.38]]);
    p.limb(wood, [[1.6, -1.12], [2.5, -1.62]], [0.06, 0.03]);
    p.line(coal, 0.022, [-0.42, -2.3], [1.6, -1.1]);
    // Hull
    const hull = (c: Ctx) => {
      c.moveTo(-2.1, -1.72);
      c.lineTo(-1.3, -1.6);
      c.lineTo(-1.24, -1.06);
      c.quadraticCurveTo(0, -0.7, 1.1, -0.92);
      c.lineTo(1.9, -1.32);
      c.quadraticCurveTo(1.84, -0.1, 1.0, 0.42);
      c.lineTo(-1.4, 0.42);
      c.quadraticCurveTo(-2.0, 0.1, -2.1, -1.72);
    };
    p.form(wood, hull);
    p.clip(hull, () => {
      for (const y of [-0.62, -0.36, -0.1, 0.16]) p.curve(dark, 0.024, [[-2.2, y - 0.3], [-1.2, y - 0.02], [0, y + 0.08], [1.1, y], [2, y - 0.4]]);
      p.curve(gold, 0.09, [[-2.2, -1.16], [-1.24, -0.86], [0, -0.66], [1.1, -0.76], [2, -1.22]]);
      p.curve(red, 0.07, [[-2.2, -1.02], [-1.24, -0.74], [0, -0.54], [1.1, -0.64], [2, -1.08]]);
    });
    for (const [x, y] of [[-1.88, -1.36], [-1.56, -1.32]]) p.box(gold, x - 0.1, y - 0.14, 0.22, 0.28, 0.05);
    for (const [x, y] of [[-1.86, -1.35], [-1.54, -1.31]]) p.flat(coal, x - 0.06, y - 0.09, 0.13, 0.18, 0.03);
    // The hole, with ribs behind it
    const hole: readonly Dot[] = [[-0.5, -0.42], [-0.2, -0.32], [0.06, -0.5], [0.34, -0.3], [0.62, -0.36], [0.56, -0.06], [0.7, 0.14], [0.3, 0.1], [0.04, 0.26], [-0.2, 0.08], [-0.5, 0.16], [-0.42, -0.1]];
    p.poly(coal, hole);
    p.clip((c) => {
      for (const dot of hole) c.lineTo(...dot);
    }, () => {
      for (const x of [-0.3, 0.06, 0.42]) p.curve(dark, 0.08, [[x, -0.6], [x + 0.08, -0.1], [x, 0.4]]);
    });
    for (const x of [-1.5, -0.98, 1.12]) {
      p.box(dark, x - 0.13, -0.42 - Math.abs(x) * 0.05, 0.26, 0.24, 0.02);
      p.flat(coal, x - 0.08, -0.37 - Math.abs(x) * 0.05, 0.16, 0.14);
    }
    fish(p, 1.12, -0.36, 0.26, things.gold, things.red);
  }, -0.1);
  const paint = look.single ? things.white : things.coral;
  for (let i = 0; i < 15; i++) {
    const t = i / 14;
    const [x, y] = [mix(0.1, 2.5, t) + (i % 3) * 0.05, -0.16 - Math.sin(t * 2.6) * 1.05 + ((i % 3) - 1) * 0.17];
    fish(pen, x, y, 0.27 + (i % 2) * 0.05, i % 4 === 2 ? things.gold : paint, things.white, -0.9 * Math.cos(t * 2.6));
  }
  buried(pen, sand, -0.5, 0.42, 1.75, 0.34);
  weed(pen, -1.86, 0.5, 1.0, things.green, 4);
  weed(pen, 1.4, 0.56, 0.7, things.green);
  coral(pen, -0.9, 0.62, 0.62, things.plum);
};

/** Crabs play four hands and one sings */
const piano: Draw = (pen, things) => {
  const { look } = pen;
  const { coal, white, gold, red } = things;
  const body = lerpColor(coal, look.single ? things.white : things.plum, look.night ? 0.5 : 0.3);
  const edge2 = light(look, body, 0.22);
  pen.disc(things.shadow, -0.1, 0.42, 2.4, 0.3);
  pen.at(0, 0, 1, (p) => {
    for (const [x, y] of [[-0.9, 0.36], [1.5, 0.3], [0.5, 0.2]]) p.poly(deep(look, body, 0.3), [[x - 0.11, -0.5], [x + 0.11, -0.5], [x + 0.06, y], [x - 0.06, y]]);
    // The lid stands open
    p.form(edge2, (c) => {
      c.moveTo(-0.92, -1.0);
      c.lineTo(-0.5, -2.2);
      c.bezierCurveTo(0.4, -2.42, 0.8, -1.86, 1.4, -1.98);
      c.quadraticCurveTo(1.9, -1.9, 1.78, -1.02);
      c.closePath();
    });
    p.limb(gold, [[0.7, -0.96], [0.94, -1.62]], [0.03, 0.03]);
    p.poly(deep(look, body, 0.35), [[-0.94, -1.0], [1.8, -1.02], [1.7, -0.86], [-0.94, -0.84]]);
    for (let i = 0; i < 9; i++) p.line(gold, 0.018, [-0.6 + i * 0.24, -0.98], [-0.5 + i * 0.24, -0.86]);
    p.form(body, (c) => {
      c.moveTo(-1.14, -0.9);
      c.lineTo(1.84, -0.92);
      c.quadraticCurveTo(1.9, -0.5, 1.6, -0.42);
      c.lineTo(-1.06, -0.4);
      c.closePath();
    });
    p.line(edge2, 0.04, [-0.4, -0.78], [1.6, -0.8]);
    // Keys at the front end
    p.poly(white, [[-1.62, -0.72], [-1.0, -0.9], [-1.0, -0.72], [-1.62, -0.54]]);
    for (let i = 1; i < 7; i++) p.line(coal, 0.018, [-1.62 + i * 0.09, -0.72 - i * 0.026], [-1.62 + i * 0.09, -0.54 - i * 0.026]);
    for (const i of [1, 2, 4, 5]) p.line(coal, 0.05, [-1.6 + i * 0.09, -0.74 - i * 0.026], [-1.6 + i * 0.09, -0.66 - i * 0.026]);
    p.poly(body, [[-1.66, -0.54], [-1.0, -0.72], [-1.0, -0.4], [-1.66, -0.38]]);
    // A shell holds the notes
    p.poly(white, [[-0.86, -1.34], [-0.46, -1.4], [-0.42, -1.0], [-0.82, -0.98]]);
    for (const y of [-1.26, -1.17, -1.08]) p.line(coal, 0.02, [-0.8, y], [-0.5, y - 0.04]);
  }, 0.05);
  // Stool with the two players
  pen.box(red, -2.4, -0.36, 0.72, 0.14, 0.06);
  for (const x of [-2.28, -1.82]) pen.limb(things.wood, [[x, -0.24], [x, 0.3]], [0.04, 0.03]);
  const [one, two] = look.single ? [things.white, things.gold] : [things.red, things.coral];
  crab(pen, things, -2.06, -0.36, 1.05, one, [[-0.34, -0.62], [0.5, -0.38]]);
  crab(pen, things, -1.28, -0.9, 0.62, two, [[-0.5, 0.16], [0.42, -0.6]]);
  crab(pen, things, 1.02, -2.0, 0.8, one, [[-0.5, -0.6], [0.5, -0.66]], 1);
  // Notes rise like bubbles
  for (const [x, y, s] of [[0.1, -2.6, 1], [1.7, -2.5, 1.1], [-0.72, -2.46, 0.85]]) {
    bubbles(pen, things, [[x + 0.06, y, 0.26 * s]]);
    pen.disc(coal, x, y + 0.09 * s, 0.07 * s, 0.05 * s, -0.3);
    pen.line(coal, 0.03, [x + 0.06 * s, y + 0.08 * s], [x + 0.06 * s, y - 0.12 * s], [x + 0.16 * s, y - 0.07 * s]);
  }
  buried(pen, things.sand, 0.9, 0.36, 1.1, 0.2);
  weed(pen, 1.84, 0.46, 0.9, things.green);
  star(pen, 0.2, 0.5, 0.2, things.gold, 0.4);
};

/** An old stone lady gets a new hairdo of weed */
const statue: Draw = (pen, things) => {
  const { look } = pen;
  const stone = lerpColor(things.white, things.steel, look.night ? 0.16 : 0.24);
  const fold = deep(look, stone, 0.3);
  pen.disc(things.shadow, 0.24, 0.46, 1.5, 0.26);
  pen.box(fold, -0.95, -0.12, 1.9, 0.5, 0.04);
  pen.box(stone, -1.08, -0.24, 2.16, 0.18, 0.04);
  // Back of the hair
  const leaf = things.green;
  for (const [points, tone] of [
    [[[-0.5, -2.1], [-1.1, -1.9], [-1.16, -1.3], [-1.42, -0.9]], 0.2],
    [[[0.5, -2.1], [1.08, -1.9], [1.1, -1.3], [1.4, -1.0]], 0.2],
    [[[-0.4, -2.3], [-0.94, -2.3], [-0.92, -1.6], [-1.08, -1.14]], 0],
    [[[0.4, -2.3], [0.92, -2.3], [0.9, -1.6], [1.04, -1.2]], 0],
  ] as const) pen.limb(deep(look, leaf, tone), points, [0.2, 0.22, 0.17, 0.05]);
  // Shoulders in a cloth
  pen.form(stone, (c) => {
    c.moveTo(-0.92, -0.24);
    c.bezierCurveTo(-1.0, -0.92, -0.5, -1.0, -0.24, -1.1);
    c.lineTo(-0.22, -1.42);
    c.lineTo(0.22, -1.42);
    c.lineTo(0.24, -1.1);
    c.bezierCurveTo(0.5, -1.0, 1.0, -0.92, 0.92, -0.24);
    c.closePath();
  });
  const cloth = lerpColor(stone, things.blue, look.single ? 0.5 : 0.36);
  pen.form(cloth, (c) => {
    c.moveTo(-0.92, -0.24);
    c.bezierCurveTo(-1.0, -0.86, -0.6, -0.98, -0.42, -1.02);
    c.bezierCurveTo(-0.24, -0.74, 0.3, -0.62, 0.74, -0.88);
    c.quadraticCurveTo(0.98, -0.72, 0.92, -0.24);
    c.closePath();
  });
  for (const [a, b] of [[-0.7, -0.5], [-0.5, -0.1], [-0.3, 0.3]]) pen.curve(deep(look, cloth, 0.3), 0.032, [[a, -0.88 + Math.abs(a + 0.5) * 0.2], [(a + b) / 2 + 0.1, -0.56], [b + 0.4, -0.3]]);
  // Head
  pen.at(0, -1.82, 0.56, (h) => {
    h.form(stone, (c) => {
      c.moveTo(-0.82, -0.3);
      c.bezierCurveTo(-0.8, 0.6, -0.36, 1, 0, 1);
      c.bezierCurveTo(0.36, 1, 0.8, 0.6, 0.82, -0.3);
      c.bezierCurveTo(0.8, -1.2, -0.8, -1.2, -0.82, -0.3);
    });
    for (const s of [-1, 1]) {
      h.curve(fold, 0.07, [[s * 0.6, -0.26], [s * 0.36, -0.36], [s * 0.14, -0.24]]);
      h.arc(fold, 0.07, s * 0.37, -0.12, 0.15, 0.15, Math.PI - 0.15);
    }
    h.curve(fold, 0.06, [[0.06, -0.2], [0.12, 0.24], [-0.06, 0.3]]);
    h.curve(fold, 0.07, [[-0.24, 0.56], [0, 0.62], [0.24, 0.54]]);
    h.line(fold, 0.045, [0.5, 0.2], [0.62, 0.36], [0.54, 0.5]);
  });
  // Hair piled up high, with a shell and a star
  for (const [x, y, r, tone] of [[-0.42, -2.3, 0.3, 0], [0.42, -2.3, 0.3, 0.12], [0, -2.42, 0.34, 0.06], [-0.26, -2.72, 0.28, 0.14], [0.26, -2.74, 0.28, 0], [0, -3.02, 0.26, 0.08]]) {
    const curl = deep(look, leaf, tone);
    pen.ball(curl, x, y, r);
    pen.stroke(deep(look, curl, 0.36), 0.035, (c) => {
      for (let i = 0; i <= 16; i++) c.lineTo(...polar(r * 0.78 * (1 - i / 20), i * 0.55 + x * 4, x, y));
    });
  }
  star(pen, 0.38, -2.5, 0.19, things.gold, 0.2);
  // The hairdresser is a seahorse with a comb
  pen.at(-1.5, -2.35, 1, (p) => {
    const tone = look.single ? things.gold : things.coral;
    p.limb(tone, [[0.1, -0.36], [-0.12, -0.1], [0.06, 0.24], [-0.02, 0.56], [-0.22, 0.6], [-0.2, 0.44]], [0.1, 0.17, 0.15, 0.08, 0.05, 0.02]);
    p.limb(tone, [[0.06, -0.42], [0.4, -0.36]], [0.13, 0.055]);
    p.poly(tone, [[-0.04, -0.52], [0.0, -0.7], [0.08, -0.56], [0.16, -0.68], [0.18, -0.5]]);
    p.disc(look.ink, 0.12, -0.44, 0.035);
    p.poly(light(look, tone, 0.4), [[-0.2, -0.12], [-0.44, -0.16], [-0.38, 0.1], [-0.18, 0.08]]);
    p.limb(tone, [[0.08, 0], [0.36, 0.0]], [0.05, 0.04]);
    p.poly(things.white, [[0.34, -0.12], [0.44, -0.14], [0.5, 0.2], [0.4, 0.22]]);
    for (let i = 0; i < 4; i++) p.line(things.coal, 0.025, [0.46, -0.08 + i * 0.08], [0.56, -0.1 + i * 0.08]);
  });
  // Another one holds the mirror
  fish(pen, 1.74, -1.7, 0.7, look.single ? things.white : things.red, things.gold, 0, true);
  pen.ball(things.gold, 1.24, -1.86, 0.24, 0.28);
  pen.disc(things.glass, 1.24, -1.86, 0.18, 0.22);
  pen.line(things.white, 0.035, [1.15, -1.84], [1.25, -2.0]);
  pen.limb(things.gold, [[1.26, -1.6], [1.32, -1.36]], [0.04, 0.04]);
  buried(pen, things.sand, 0.1, 0.38, 1.4, 0.2);
  bubbles(pen, things, [[-1.0, -3.0, 0.1], [-0.8, -3.24, 0.07], [1.6, -2.3, 0.09]]);
};

/** An octopus at the controls has enough arms for them all */
const plane: Draw = (pen, things) => {
  const { look } = pen;
  const [skin, trim] = look.single ? [things.steel, things.white] : [things.red, things.gold];
  pen.disc(things.shadow, 0.2, 0.5, 2.3, 0.3);
  pen.at(0, 0, 1, (p) => {
    p.poly(deep(look, skin, 0.24), [[-0.1, -0.9], [0.5, -0.92], [0.02, -1.86], [-0.42, -1.86]]);
    p.poly(skin, [[-2.2, -1.06], [-1.74, -1.02], [-1.8, -1.74], [-2.26, -1.84]]);
    p.poly(trim, [[-2.24, -1.6], [-1.78, -1.5], [-1.8, -1.74], [-2.26, -1.84]]);
    const hull = (c: Ctx) => {
      c.moveTo(-2.3, -1.0);
      c.quadraticCurveTo(-1, -1.18, 0.1, -1.16);
      c.quadraticCurveTo(1.3, -1.16, 1.66, -0.62);
      c.quadraticCurveTo(1.3, -0.1, 0.2, -0.16);
      c.quadraticCurveTo(-1.2, -0.44, -2.3, -0.8);
      c.closePath();
    };
    p.form(skin, hull);
    p.clip(hull, () => {
      p.poly(trim, [[-1.1, -1.4], [-0.86, -1.4], [-0.72, 0], [-0.98, 0]], 0);
      p.poly(trim, [[1.0, -1.4], [1.2, -1.4], [1.2, 0], [1.0, 0]], 0);
      for (const x of [-1.5, -0.5, 0.86]) p.line(deep(look, skin, 0.36), 0.02, [x, -1.4], [x + 0.06, 0]);
    });
    // The near wing
    p.poly(skin, [[-0.34, -0.56], [0.5, -0.6], [1.0, 0.26], [0.42, 0.32]]);
    p.poly(trim, [[0.62, -0.08], [0.84, -0.12], [1.0, 0.26], [0.74, 0.28]], 0.012);
    // Propeller with a bent blade
    p.ball(trim, 1.72, -0.62, 0.17, 0.2);
    p.limb(things.steel, [[1.76, -0.76], [1.8, -1.44]], [0.05, 0.09]);
    p.limb(things.steel, [[1.76, -0.48], [1.9, 0.0], [2.24, 0.06]], [0.05, 0.08, 0.07]);
    p.form(things.glass, (c) => {
      c.moveTo(-0.28, -1.12);
      c.quadraticCurveTo(-0.1, -1.46, 0.42, -1.4);
      c.lineTo(0.6, -1.1);
      c.closePath();
    });
  }, 0.16);
  const tone = look.single ? things.gold : things.plum;
  octopus(pen, things, -0.28, -1.34, 1.05, tone, [[[-0.1, 0], [-0.5, 0.06], [-0.76, -0.24], [-0.64, -0.5]], [[0.2, 0], [0.5, -0.12], [0.86, 0.1], [0.98, -0.16]], [[0.0, 0.04], [-0.3, 0.3], [-0.6, 0.3], [-0.78, 0.5]]]);
  // Scarf of a pilot
  pen.limb(things.white, [[-0.36, -1.28], [-0.9, -1.5], [-1.3, -1.38]], [0.07, 0.09, 0.06]);
  buried(pen, things.sand, 1.1, 0.46, 1.2, 0.3);
  weed(pen, -1.6, 0.5, 0.9, things.green, 4);
  fish(pen, 1.2, -1.9, 0.5, things.gold, things.white, -0.2);
  fish(pen, 1.72, -2.16, 0.4, things.gold, things.white, -0.2);
  bubbles(pen, things, [[0.4, -2.3, 0.12], [0.56, -2.6, 0.08]]);
};

// ── Smaller finds, about 1.3 units to each side ─────────

/** Misses its ship */
const anchor: Draw = (pen, things) => {
  const { look } = pen;
  const iron = lerpColor(things.steel, things.blue, 0.4);
  pen.disc(things.shadow, 0.2, 0.36, 1.2, 0.2);
  for (let i = 0; i < 6; i++) pen.stroke(deep(look, iron, i % 2 ? 0.1 : 0.4), 0.065, (c) => c.ellipse(0.2 + i * 0.22, -1.52 + i * i * 0.075, 0.13, i % 2 ? 0.05 : 0.08, 0.3 + i * 0.12, 0, TAU));
  pen.at(0, 0, 1, (p) => {
    p.limb(iron, [[-0.94, -0.42], [-0.6, 0.08], [0, 0.22], [0.6, 0.08], [0.94, -0.42]], [0.07, 0.13, 0.17, 0.13, 0.07]);
    for (const s of [-1, 1]) p.poly(iron, [[s * 1.16, -0.26], [s * 0.98, -0.74], [s * 0.66, -0.34]]);
    p.limb(iron, [[0, 0.16], [0, -1.1]], [0.17, 0.13]);
    p.limb(things.wood, [[-0.6, -1.02], [0.6, -1.02]], [0.085, 0.085]);
    p.stroke(deep(look, iron, 0.6), 0.16, (c) => c.arc(0, -1.36, 0.19, 0, TAU));
    p.stroke(iron, 0.11, (c) => c.arc(0, -1.36, 0.19, 0, TAU));
    // A sad face at the crown
    const face = distinct(iron, [look.ink, look.pale], 90);
    for (const s of [-1, 1]) p.disc(face, s * 0.1, -0.06, 0.035, 0.05);
    p.arc(face, 0.032, 0, 0.16, 0.08, Math.PI * 1.2, Math.PI * 1.8);
  }, -0.14);
  // The portrait hangs on one arm
  pen.at(-1.0, -0.42, 1, (p) => {
    p.line(things.coal, 0.022, [0, -0.02], [-0.2, 0.18]);
    p.line(things.coal, 0.022, [0, -0.02], [0.2, 0.18]);
    p.box(things.gold, -0.36, 0.16, 0.72, 0.56, 0.03);
    p.flat(things.glass, -0.29, 0.23, 0.58, 0.42);
    p.poly(things.red, [[-0.2, 0.48], [0.2, 0.48], [0.12, 0.6], [-0.12, 0.6]], 0.012);
    p.line(things.coal, 0.022, [0, 0.48], [0, 0.28]);
    p.poly(things.white, [[0.02, 0.28], [0.17, 0.44], [0.02, 0.44]], 0.01);
  }, 0.06);
  pen.form(things.red, (c) => {
    c.moveTo(0.62, -1.7);
    c.bezierCurveTo(0.3, -1.92, 0.5, -2.14, 0.62, -1.96);
    c.bezierCurveTo(0.74, -2.14, 0.94, -1.92, 0.62, -1.7);
  });
  pen.arc(things.bubble, 0.026, 0.62, -1.9, 0.3, 0, TAU);
};

/** Somebody takes a bath at the bottom of the sea */
const bath: Draw = (pen, things) => {
  const { look } = pen;
  pen.disc(things.shadow, 0.16, 0.26, 1.35, 0.2);
  const tub = look.single ? things.white : things.white;
  pen.limb(things.steel, [[1.02, -0.8], [1.06, -1.7], [0.8, -1.88], [0.56, -1.74]], [0.045, 0.045, 0.045, 0.045]);
  pen.poly(things.steel, [[0.42, -1.72], [0.7, -1.78], [0.78, -1.56], [0.32, -1.5]]);
  bubbles(pen, things, [[0.44, -1.32, 0.07], [0.6, -1.18, 0.09], [0.42, -1.02, 0.06]]);
  const bather = look.single ? things.gold : things.coral;
  pen.at(-0.36, -0.84, 1, (p) => {
    p.blob(bather, [[-0.42, 0.2], [-0.44, -0.28], [-0.1, -0.52], [0.28, -0.3], [0.3, 0.2]]);
    p.poly(bather, [[-0.36, -0.36], [-0.3, -0.72], [-0.08, -0.56], [0.06, -0.72], [0.12, -0.42]]);
    p.ball(things.white, 0.04, -0.2, 0.11, 0.12, 0, 0.018);
    p.disc(look.ink, 0.07, -0.19, 0.055);
    p.blob(deep(look, bather, 0.4), [[0.26, -0.12], [0.46, -0.1], [0.4, 0], [0.46, 0.08], [0.26, 0.08]]);
    p.limb(things.wood, [[0.3, 0.1], [0.14, -0.5]], [0.035, 0.035]);
    p.box(things.white, 0.02, -0.62, 0.24, 0.1, 0.03);
  });
  pen.form(tub, (c) => {
    c.moveTo(-1.18, -0.78);
    c.bezierCurveTo(-1.1, 0.24, -0.8, 0.12, 0, 0.12);
    c.bezierCurveTo(0.8, 0.12, 1.1, 0.2, 1.12, -0.7);
    c.closePath();
  });
  pen.limb(things.white, [[-1.26, -0.8], [0, -0.7], [1.2, -0.72]], [0.09, 0.07, 0.09]);
  for (const x of [-0.7, 0.66]) pen.blob(things.gold, [[x - 0.14, 0.06], [x + 0.14, 0.06], [x + 0.16, 0.24], [x, 0.3], [x - 0.16, 0.24]]);
  pen.curve(look.single ? things.blue : things.blue, 0.06, [[-0.92, -0.36], [-0.5, -0.24], [0, -0.36], [0.5, -0.24], [0.92, -0.36]]);
  // The duck has come along
  pen.at(0.5, -0.76, 0.72, (d) => {
    d.blob(things.gold, [[-0.34, -0.16], [-0.16, 0.02], [0.22, 0.02], [0.32, -0.16], [0.06, -0.14]]);
    d.ball(things.gold, 0.18, -0.3, 0.17);
    d.poly(things.red, [[0.32, -0.34], [0.5, -0.28], [0.32, -0.22]]);
    d.disc(look.ink, 0.22, -0.34, 0.03);
  });
};

/** An eel is out for a ride */
const bicycle: Draw = (pen, things) => {
  const { look } = pen;
  const frame = look.single ? things.white : things.red;
  pen.disc(things.shadow, 0.12, 0.1, 1.3, 0.16);
  for (const x of [-0.72, 0.72]) {
    for (let i = 0; i < 4; i++) pen.line(things.steel, 0.018, polar(0.5, i * 0.785, x, -0.46), polar(0.5, i * 0.785 + Math.PI, x, -0.46));
    pen.stroke(things.coal, 0.09, (c) => c.arc(x, -0.46, 0.5, 0, TAU));
    pen.disc(frame, x, -0.46, 0.06);
  }
  const bar = (...dots: Dot[]) => {
    pen.line(deep(look, frame, 0.6), 0.1, ...dots);
    pen.line(frame, 0.065, ...dots);
  };
  bar([-0.72, -0.46], [-0.1, -0.46], [0.5, -1.06], [-0.34, -1.06], [-0.72, -0.46]);
  bar([-0.1, -0.46], [-0.4, -1.24]);
  bar([0.72, -0.46], [0.46, -1.34], [0.7, -1.42]);
  pen.blob(things.wood, [[-0.66, -1.28], [-0.4, -1.34], [-0.14, -1.26], [-0.4, -1.2]]);
  const eel = look.single ? things.gold : things.green;
  pen.limb(eel, [[-1.1, -0.7], [-0.9, -1.2], [-0.42, -1.4], [-0.3, -0.9], [0.1, -0.86], [0.16, -1.5], [0.36, -1.84]], [0.02, 0.09, 0.13, 0.13, 0.13, 0.14, 0.15]);
  pen.curve(light(look, eel, 0.5), 0.04, [[-0.84, -1.24], [-0.42, -1.42], [-0.28, -0.96], [0.08, -0.88], [0.18, -1.46]]);
  pen.at(0.38, -1.86, 1, (h) => {
    h.limb(eel, [[-0.02, 0], [0.26, 0.02]], [0.16, 0.11]);
    h.form(things.gold, (c) => {
      c.moveTo(-0.2, -0.08);
      c.bezierCurveTo(-0.2, -0.34, 0.18, -0.34, 0.18, -0.1);
      c.closePath();
    });
    h.disc(look.pale, 0.12, -0.02, 0.05);
    h.disc(look.ink, 0.14, -0.02, 0.028);
    h.curve(look.ink, 0.025, [[0.34, 0.05], [0.24, 0.09], [0.14, 0.07]]);
  });
  pen.poly(things.gold, [[0.66, -1.24], [1.12, -1.24], [1.04, -0.92], [0.74, -0.92]]);
  star(pen, 0.88, -1.3, 0.17, look.single ? things.white : things.coral, 0.3);
};

/** Too much gold for one hermit crab */
const chest: Draw = (pen, things) => {
  const { look } = pen;
  const { wood, gold, coal } = things;
  pen.disc(things.shadow, 0.16, 0.12, 1.2, 0.2);
  pen.form(wood, (c) => {
    c.moveTo(-0.86, -0.66);
    c.lineTo(-0.72, -1.3);
    c.quadraticCurveTo(0, -1.66, 0.72, -1.3);
    c.lineTo(0.86, -0.66);
    c.closePath();
  });
  pen.poly(coal, [[-0.76, -0.7], [-0.64, -1.18], [0.64, -1.18], [0.76, -0.7]], 0);
  for (const [x, y, r] of [[-0.6, -0.72, 0.17], [-0.3, -0.82, 0.18], [0.06, -0.86, 0.19], [0.4, -0.8, 0.18], [0.64, -0.7, 0.15], [-0.1, -0.7, 0.16]]) {
    pen.ball(gold, x, y, r, r * 0.8);
    pen.disc(light(look, gold, 0.5), x, y, r * 0.5, r * 0.36);
  }
  pen.poly(look.single ? things.white : things.red, [[-0.42, -1.12], [-0.28, -0.96], [-0.42, -0.78], [-0.56, -0.96]]);
  pen.box(wood, -0.86, -0.66, 1.72, 0.74, 0.04);
  for (const x of [-0.7, 0.54]) pen.box(gold, x, -0.66, 0.16, 0.74, 0);
  for (const y of [-0.42, -0.18]) pen.line(deep(look, wood, 0.36), 0.026, [-0.84, y], [0.84, y]);
  pen.box(gold, -0.14, -0.6, 0.28, 0.32, 0.05);
  pen.disc(coal, 0, -0.44, 0.05, 0.075);
  // The new tenant
  pen.at(1.1, 0.12, 1, (p) => {
    const shell = look.single ? things.white : things.plum;
    p.blob(shell, [[0.1, -0.1], [-0.3, -0.06], [-0.44, -0.36], [-0.2, -0.62], [0.12, -0.54], [0.28, -0.3]]);
    p.stroke(light(look, shell, 0.5), 0.045, (c) => {
      for (let i = 0; i <= 18; i++) c.lineTo(...polar(0.26 * (1 - i / 22), i * 0.5 + 0.4, -0.1, -0.34));
    });
    const tone = things.coral;
    for (const k of [0, 1, 2]) p.curve(tone, 0.05, [[0.2, -0.12], [0.34 + k * 0.1, -0.16], [0.36 + k * 0.12, 0.02]]);
    p.ball(tone, 0.34, -0.2, 0.14, 0.12);
    for (const s of [0, 1]) {
      p.line(tone, 0.035, [0.34 + s * 0.08, -0.28], [0.36 + s * 0.1, -0.42]);
      p.disc(look.ink, 0.36 + s * 0.1, -0.44, 0.04);
    }
  });
  for (const [x, y] of [[-1.1, 0.16], [-0.86, 0.28], [0.5, 0.26]]) pen.ball(gold, x, y, 0.13, 0.08);
};

/** The time stands still, and the fish live where it used to swing */
const clock: Draw = (pen, things) => {
  const { look } = pen;
  const { wood, gold, white, coal } = things;
  pen.disc(things.shadow, 0.3, 0.22, 1.1, 0.18);
  pen.at(0, 0.16, 1, (p) => {
    p.box(wood, -0.5, -0.3, 1.0, 0.3, 0.03);
    p.box(wood, -0.4, -1.46, 0.8, 1.2, 0.02);
    p.box(things.glass, -0.26, -1.34, 0.52, 0.98, 0.04);
    p.line(gold, 0.035, [0, -1.34], [0.06, -0.78]);
    p.ball(gold, 0.07, -0.7, 0.13);
    fish(p, -0.08, -1.0, 0.3, look.single ? white : things.coral, things.white, 0.2);
    p.box(wood, -0.52, -2.16, 1.04, 0.72, 0.05);
    p.form(wood, (c) => {
      c.moveTo(-0.58, -2.12);
      c.bezierCurveTo(-0.4, -2.2, -0.3, -2.5, 0, -2.52);
      c.bezierCurveTo(0.3, -2.5, 0.4, -2.2, 0.58, -2.12);
      c.closePath();
    });
    p.ball(gold, 0, -2.56, 0.08);
    p.ball(white, 0, -1.8, 0.3);
    for (let i = 0; i < 12; i++) p.disc(coal, ...polar(0.235, (i / 12) * TAU, 0, -1.8), 0.02);
    p.line(coal, 0.035, [0, -1.8], [-0.1, -1.94]);
    p.line(coal, 0.03, [0, -1.8], [0.17, -1.72]);
  }, 0.24);
  buried(pen, things.sand, -0.1, 0.24, 1.0, 0.24);
  weed(pen, 0.9, 0.24, 0.8, things.green);
  star(pen, -0.8, -0.1, 0.2, look.single ? white : things.red, 0.7);
};

/** Somebody has moved into the teapot */
const teapot: Draw = (pen, things) => {
  const { look } = pen;
  const china = look.single ? things.white : light(look, things.blue, 0.3);
  const tone = look.single ? things.gold : things.coral;
  pen.disc(things.shadow, 0.16, 0.16, 1.3, 0.2);
  pen.limb(tone, [[1.0, -1.02], [1.24, -1.3], [1.12, -1.56], [1.34, -1.7]], [0.08, 0.07, 0.05, 0.025]);
  pen.stroke(deep(look, china, 0.7), 0.21, (c) => c.ellipse(-0.86, -0.62, 0.34, 0.4, 0.2, 0.4, TAU - 0.4));
  pen.stroke(china, 0.16, (c) => c.ellipse(-0.86, -0.62, 0.34, 0.4, 0.2, 0.4, TAU - 0.4));
  pen.limb(china, [[0.6, -0.4], [0.92, -0.62], [1.02, -1.02]], [0.22, 0.13, 0.12]);
  octopus(pen, things, 0, -1.12, 0.94, tone, [[[-0.16, 0], [-0.52, 0.06], [-0.6, 0.36], [-0.8, 0.36]], [[0.2, 0], [0.5, -0.1], [0.62, -0.42], [0.84, -0.4]]], true);
  // Its hat is the lid
  pen.at(0.06, -1.78, 1, (p) => {
    p.form(china, (c) => {
      c.moveTo(-0.36, 0);
      c.quadraticCurveTo(-0.3, -0.26, 0, -0.26);
      c.quadraticCurveTo(0.3, -0.26, 0.36, 0);
      c.closePath();
    });
    p.ball(things.gold, 0, -0.32, 0.09);
  }, 0.16);
  const pot = (c: Ctx) => c.ellipse(0, -0.5, 0.84, 0.62, 0, 0, TAU);
  pen.form(china, pot);
  pen.clip(pot, () => {
    pen.curve(things.white, 0.08, [[-1, -0.78], [-0.4, -0.88], [0, -0.78], [0.4, -0.88], [1, -0.78]]);
    pen.curve(things.white, 0.08, [[-1, -0.2], [-0.4, -0.12], [0, -0.22], [0.4, -0.12], [1, -0.2]]);
    for (const [x, y] of [[-0.42, -0.5], [0.42, -0.5]]) for (let i = 0; i < 6; i++) pen.disc(things.white, ...polar(0.12, (i / 6) * TAU, x, y), 0.055);
    for (const [x, y] of [[-0.42, -0.5], [0.42, -0.5]]) pen.disc(things.gold, x, y, 0.07);
  });
  // A small door
  pen.form(things.wood, (c) => {
    c.moveTo(-0.17, 0.06);
    c.lineTo(-0.17, -0.3);
    c.arc(0, -0.3, 0.17, Math.PI, TAU);
    c.lineTo(0.17, 0.06);
    c.closePath();
  });
  pen.disc(things.gold, 0.09, -0.16, 0.03);
};

/** The driver looks for a place to park */
const car: Draw = (pen, things) => {
  const { look } = pen;
  const paint = look.single ? things.white : things.gold;
  pen.disc(things.shadow, 0.16, 0.12, 1.5, 0.2);
  weed(pen, -0.1, -1.24, 0.72, things.green, 4);
  pen.form(paint, (c) => {
    c.moveTo(-1.26, -0.1);
    c.bezierCurveTo(-1.36, -0.62, -1.02, -0.72, -0.84, -0.78);
    c.bezierCurveTo(-0.66, -1.44, 0.5, -1.44, 0.64, -0.8);
    c.bezierCurveTo(1.12, -0.76, 1.36, -0.5, 1.28, -0.1);
    c.closePath();
  });
  pen.form(things.glass, (c) => {
    c.moveTo(-0.62, -0.78);
    c.bezierCurveTo(-0.5, -1.22, -0.2, -1.2, -0.08, -1.2);
    c.lineTo(-0.08, -0.76);
    c.closePath();
  });
  pen.form(things.glass, (c) => {
    c.moveTo(0.04, -1.2);
    c.bezierCurveTo(0.3, -1.18, 0.42, -1.06, 0.5, -0.78);
    c.lineTo(0.04, -0.76);
    c.closePath();
  });
  crab(pen, things, 0.24, -0.74, 0.52, things.coral, [[-0.34, -0.24], [0.42, -0.4]]);
  pen.line(things.coal, 0.045, [0.42, -0.98], [0.5, -0.78]);
  pen.poly(paint, [[-0.6, -0.76], [0.56, -0.76], [0.56, -0.62], [-0.6, -0.62]], 0);
  pen.line(deep(look, paint, 0.4), 0.026, [-0.02, -0.74], [0, -0.12]);
  pen.line(things.coal, 0.03, [0.1, -0.54], [0.24, -0.54]);
  pen.ball(things.white, 1.12, -0.46, 0.12, 0.13);
  pen.limb(things.steel, [[-1.3, -0.12], [1.32, -0.12]], [0.055, 0.055]);
  for (const x of [-0.74, 0.76]) {
    pen.ball(things.coal, x, -0.08, 0.27);
    pen.ball(things.steel, x, -0.08, 0.13);
  }
  star(pen, -0.96, -0.5, 0.16, look.single ? things.gold : things.red, 0.2);
  fish(pen, -0.36, -0.94, 0.3, things.blue, things.white, 0, true);
  buried(pen, things.sand, -0.8, 0.14, 0.8, 0.18);
};

/** Bubbles come out of the horn, and shrimps dance */
const gramophone: Draw = (pen, things) => {
  const { look } = pen;
  const horn = look.single ? things.white : things.red;
  pen.disc(things.shadow, 0.16, 0.14, 1.1, 0.18);
  pen.box(things.wood, -0.7, -0.44, 1.2, 0.5, 0.04);
  pen.flat(things.gold, -0.62, -0.26, 1.04, 0.06);
  pen.ball(things.coal, -0.1, -0.5, 0.5, 0.13);
  pen.disc(things.gold, -0.1, -0.5, 0.13, 0.04);
  pen.limb(things.gold, [[-0.5, -0.5], [-0.66, -0.96], [-0.3, -1.1]], [0.04, 0.05, 0.07]);
  pen.form(horn, (c) => {
    c.moveTo(-0.36, -1.2);
    c.bezierCurveTo(0.2, -1.3, 0.3, -1.6, 0.62, -2.02);
    c.quadraticCurveTo(1.16, -1.5, 1.02, -0.86);
    c.bezierCurveTo(0.6, -0.96, 0.2, -0.98, -0.3, -1.02);
    c.closePath();
  });
  pen.ball(deep(look, horn, 0.24), 0.84, -1.44, 0.26, 0.62, -0.32);
  for (const k of [0.32, 0.62]) pen.curve(deep(look, horn, 0.3), 0.028, [[-0.3 + k * 0.2, -1.16 + k * 0.06], [0.2 + k * 0.1, -1.26 + k * 0.28], [0.66 + k * 0.3, -1.9 + k * 1.0]]);
  bubbles(pen, things, [[1.08, -1.62, 0.12], [1.32, -1.86, 0.16], [1.24, -2.2, 0.1], [1.52, -2.24, 0.08]]);
  const shrimp = look.single ? things.gold : things.coral;
  for (const [x, turn, mirror] of [[-1.0, 0.1, false], [1.02, -0.1, true]] as const) pen.at(x, 0.1, 1, (p) => {
    p.limb(shrimp, [[0.12, -0.66], [-0.1, -0.52], [-0.14, -0.24], [0.06, -0.06], [0.24, -0.1]], [0.1, 0.12, 0.1, 0.07, 0.04]);
    for (const y of [-0.46, -0.34, -0.22]) p.line(deep(look, shrimp, 0.36), 0.02, [-0.24, y], [-0.02, y + 0.03]);
    for (const k of [0, 1]) p.curve(shrimp, 0.022, [[0.18, -0.7], [0.36, -0.86 - k * 0.1], [0.5, -0.74 - k * 0.2]]);
    p.disc(look.ink, 0.16, -0.68, 0.03);
    for (const y of [-0.42, -0.3]) p.curve(shrimp, 0.03, [[0, y], [0.16, y + 0.02], [0.2, y - 0.1]]);
  }, turn, mirror);
};

// ── Divers ─────────

const SWIM: Pose = { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.17, -1.04], [0.2, -0.5]], feet: [[-0.13, -0.05], [0.1, 0.02]], arms: [-1, 1], nod: -0.5 };

/** Mask with tinted glass and a snorkel, on a head of radius one */
const mask = (things: Things, rim: string) => (head: Pen) => {
  head.box(rim, -0.2, -0.36, 1.3, 0.66, 0.24);
  head.flat(things.glass, -0.04, -0.24, 0.98, 0.42, 0.16);
  head.line(head.look.pale, 0.08, [0.14, -0.04], [0.34, -0.2]);
  head.line(rim, 0.14, [-0.98, -0.2], [-0.2, -0.08]);
  head.line(rim, 0.2, [0.62, 0.5], [0.1, 0.72], [-0.7, 0.4], [-0.96, -1.3]);
};

interface Crew {
  pen: Pen;
  things: Things;
  wear: Wear;
}

function swimmer({ pen, things, wear }: Crew, turn: number, extra: Extras = {}, pose: Partial<Pose> = {}) {
  const rim = distinct(wear.hair, [wear.trim, things.gold, things.red, things.white], 80);
  pen.at(0, 0, 1.1, (p) => {
    const flipper = (x: number, y: number, way: number) => p.form(rim, (c) => {
      c.moveTo(x - 0.04, y - 0.06);
      c.lineTo(x + 0.05, y - 0.06);
      c.lineTo(x + 0.13 + way, y + 0.36);
      c.lineTo(x + way, y + 0.31);
      c.lineTo(x - 0.1 + way, y + 0.38);
      c.closePath();
    });
    const at = { ...SWIM, ...pose };
    flipper(at.feet[0][0], at.feet[0][1], -0.05);
    flipper(at.feet[1][0], at.feet[1][1], 0.04);
    drawPerson(p, wear, at, {
      ...extra,
      back: (b) => {
        b.box(things.gold, -0.19, 0.02, 0.13, 0.32, 0.05);
        b.box(things.steel, -0.16, -0.04, 0.07, 0.07, 0.01);
      },
      head: mask(things, rim),
    });
  }, turn);
}

/** A walker with a round helmet and a hose to the surface */
function helmetDiver({ pen, things, wear }: Crew, pose: Pose, extra: Extras = {}) {
  const suit = pen.look.single ? things.white : things.gold;
  pen.disc(things.shadow, 0.1, 0.02, 0.5, 0.12);
  pen.curve(things.coal, 0.055, [[-0.1, -0.98], [-0.6, -1.3], [-0.4, -1.8], [-0.9, -2.2]]);
  pen.at(0, 0, 1.2, (p) => drawPerson(p, { ...wear, top: suit, low: suit, legs: 'trousers', sleeve: 0.95, cloth: 3, trim: things.wood, build: 1.3, shoe: things.coal }, pose, {
    ...extra,
    head: (h) => {
      const brass = lerpColor(things.gold, things.wood, 0.4);
      const [x] = pose.face === 0 ? [0] : [0.42];
      h.stroke(deep(p.look, brass, 0.6), 0.5, (c) => c.arc(0, -0.05, 1.12, 0, TAU));
      h.stroke(brass, 0.36, (c) => c.arc(0, -0.05, 1.12, 0, TAU));
      h.disc(withAlpha(things.glass, 0.35), 0, -0.05, 0.94);
      h.box(brass, -0.9, 0.98, 1.8, 0.34, 0.1);
      h.disc(things.white, x - 0.5, -0.62, 0.12);
      h.ball(brass, 0, -1.4, 0.24, 0.18);
    },
  }));
}

const FLOAT: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.98], [0.2, -1.0]], feet: [[-0.13, -0.02], [0.12, 0.03]], face: 0, mood: 'open' };

const DIVERS: readonly ((crew: Crew) => void)[] = [
  // Where is the map? An octopus reads it.
  (crew) => {
    const { pen, things } = crew;
    pen.at(-0.72, 0.42, 1, (p) => helmetDiver({ ...crew, pen: p }, { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.14, -1.06], [0.28, -0.66]], feet: [[-0.09, 0], [0.09, 0]], arms: [-1, 1], mood: 'open' }));
    const tone = pen.look.single ? things.gold : things.red;
    octopus(pen, things, 0.78, -0.3, 0.92, tone, [[[-0.1, 0], [-0.44, 0.16], [-0.56, -0.12], [-0.4, -0.36]], [[0.24, 0], [0.5, 0.2], [0.74, 0], [0.62, -0.36]], [[0.0, 0.04], [-0.1, 0.34], [-0.4, 0.44], [-0.5, 0.62]], [[0.16, 0.04], [0.3, 0.36], [0.56, 0.4], [0.7, 0.6]]]);
    pen.at(0.82, -1.06, 1, (map) => {
      map.poly(lerpColor(things.white, things.sand, 0.5), [[-0.52, -0.42], [-0.18, -0.34], [0.18, -0.42], [0.5, -0.34], [0.52, 0.3], [0.18, 0.22], [-0.18, 0.3], [-0.5, 0.22]]);
      for (const x of [-0.18, 0.18]) map.line(deep(pen.look, things.sand, 0.3), 0.02, [x, -0.36], [x, 0.26]);
      map.blob(things.blue, [[-0.4, -0.18], [-0.2, -0.24], [-0.1, -0.06], [-0.3, 0.08]], 0);
      for (let i = 0; i < 5; i++) map.line(things.red, 0.035, [-0.06 + i * 0.09, -0.04 + Math.sin(i) * 0.07], [-0.02 + i * 0.09, -0.03 + Math.sin(i + 0.4) * 0.07]);
      for (const s of [-1, 1]) map.line(things.red, 0.045, [0.32, -0.16 - s * 0.05], [0.42, -0.16 + s * 0.05]);
    }, 0.1);
  },
  // Follows a turtle
  (crew) => {
    const { pen, things } = crew;
    pen.at(-0.9, -0.24, 1, (p) => swimmer({ ...crew, pen: p }, 1.32));
    bubbles(pen, things, [[0.1, -0.72, 0.08], [0.2, -1.0, 0.11], [0.06, -1.26, 0.07]]);
    pen.at(1.0, -0.62, 1, (p) => {
      const skin = pen.look.single ? things.white : things.green;
      for (const [a, b, c] of [[[0.24, 0], [0.3, 0.3], [0.12, 0.5]], [[0.2, -0.06], [0.24, -0.34], [0.02, -0.46]], [[-0.3, 0.02], [-0.46, 0.16], [-0.6, 0.16]]] as Dot[][]) p.limb(skin, [a, b, c], [0.1, 0.1, 0.05]);
      p.limb(skin, [[0.3, -0.04], [0.62, -0.1]], [0.11, 0.14]);
      p.ball(things.wood, 0, 0, 0.44, 0.32);
      for (const [x, y] of [[0, 0], [-0.24, 0.02], [0.22, 0], [-0.1, -0.18], [0.12, 0.18]]) p.blob(lerpColor(things.wood, things.gold, 0.6), [[x - 0.09, y], [x, y - 0.08], [x + 0.09, y], [x, y + 0.08]], 0.014);
      p.disc(pen.look.ink, 0.68, -0.14, 0.03);
    }, -0.2);
  },
  // Takes a picture of a crab that likes it
  (crew) => {
    const { pen, things } = crew;
    pen.at(-0.72, -0.3, 1, (p) => swimmer({ ...crew, pen: p }, 0.9, { held: [null, (hand) => {
      hand.at(0.06, 0, 1, (cam) => {
        cam.box(things.coal, -0.08, -0.13, 0.26, 0.24, 0.04);
        cam.ball(things.steel, 0.06, -0.01, 0.08);
      });
    }] }, { hands: [[0.24, -0.72], [0.26, -0.68]] }));
    crab(pen, things, 0.96, 0.42, 1.05, pen.look.single ? things.gold : things.red, [[-0.46, -0.62], [0.42, -0.24]]);
    for (const a of [-0.4, 0, 0.4]) pen.line(things.white, 0.04, polar(0.24, a - 0.1, 0.36, 0), polar(0.4, a - 0.1, 0.36, 0));
  },
  // Dances with a jellyfish
  (crew) => {
    const { pen, things } = crew;
    pen.at(-0.5, 0.5, 1, (p) => swimmer({ ...crew, pen: p }, -0.12, {}, { ...FLOAT, face: 1, mood: 'laugh', nod: 0 }));
    pen.at(0.8, -0.6, 1, (p) => {
      const tone = pen.look.single ? things.white : light(pen.look, things.plum, 0.3);
      for (let i = 0; i < 5; i++) p.curve(tone, 0.055, [[-0.3 + i * 0.15, 0], [-0.36 + i * 0.16, 0.3], [-0.24 + i * 0.14, 0.56], [-0.34 + i * 0.18, 0.86 - (i % 2) * 0.16]]);
      p.form(tone, (c) => {
        c.moveTo(-0.48, 0.04);
        c.bezierCurveTo(-0.5, -0.76, 0.5, -0.76, 0.48, 0.04);
        for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.36 - i * 0.24, 0.16, 0.24 - i * 0.24, 0.04);
      });
      for (const s of [-1, 1]) p.disc(pen.look.ink, s * 0.14, -0.16, 0.035, 0.05);
      p.arc(pen.look.ink, 0.028, 0, -0.1, 0.07, 0.3, Math.PI - 0.3);
      p.curve(light(pen.look, tone, 0.6), 0.04, [[-0.3, -0.26], [-0.16, -0.42], [0, -0.46]]);
    }, 0.14);
  },
  // Digs for treasure and finds a boot
  (crew) => {
    const { pen, things } = crew;
    pen.at(-0.4, 0.36, 1, (p) => helmetDiver({ ...crew, pen: p }, { hip: [-0.05, -0.45], neck: [0.03, -0.77], hands: [[0.24, -0.74], [0.3, -0.92]], feet: [[-0.12, 0], [0.1, 0]], mood: 'laugh' }, { held: [null, (hand) => hand.at(0.06, -0.02, 1, (boot) => {
      boot.line(things.coal, 0.02, [0, 0], [0.04, 0.12]);
      boot.form(things.wood, (c) => {
        for (const [x, y] of [[-0.02, 0.1], [0.12, 0.1], [0.13, 0.28], [0.27, 0.34], [0.27, 0.42], [-0.02, 0.42]]) c.lineTo(x, y);
        c.closePath();
      });
    })] }));
    pen.form(things.sand, (c) => {
      c.moveTo(0.36, 0.5);
      c.quadraticCurveTo(0.7, -0.06, 0.96, -0.02);
      c.quadraticCurveTo(1.24, 0.1, 1.5, 0.5);
      c.closePath();
    });
    pen.limb(things.wood, [[0.98, 0.1], [1.12, -0.86]], [0.035, 0.035]);
    pen.line(things.wood, 0.07, [1.02, -0.88], [1.24, -0.84]);
  },
];

const HEROES: readonly Draw[] = [galleon, piano, statue, plane];
const FINDS: readonly Draw[] = [anchor, bath, bicycle, chest, clock, teapot, car, gramophone];

// scheme-mode: semantic — bg tints the water, foregrounds for depths, wrecks and divers
export const seabedWreckChart: PatternGenerator = {
  name: 'seabed-wreck-chart',
  displayName: 'Seabed Wreck Chart',
  description:
    'A chart of the sea floor with stepped depths around everything that ever sank: a galleon full of fish, an anchor that misses its ship, a piano played by crabs, a bath, a statue with new hair of weed, and a diver whose map is gone.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const chartSize = getParam(options, paramDefs, 'chartSize');
    const steps = getParam(options, paramDefs, 'depth');
    const wrecks = getParam(options, paramDefs, 'wrecks');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.094, 18);
    const [rampRoll, midRoll, slideA, slideB] = rolls(forkRand(rand), 4);
    const relief = createNoise2D(forkRand(rand));
    // Finds outside the picture have a say in what lies inside, so they are placed too
    const beyond = 26 * unit;
    const [wideSea, highSea] = [width + beyond * 2, height + beyond * 2];
    const items = tossLayout(rand, {
      width: wideSea,
      height: highSea,
      granularity: Math.min(wideSea, highSea) / (unit * 10),
      gap: 0.012,
      tiers: [{ radius: 0.215, jitter: 0.06, fill: 0.62 }, { radius: 0.132, jitter: 0.08 }, { radius: 0.05, jitter: 0.25, fill: 0.72 }],
    }).map((item) => ({ ...item, x: item.x - beyond, y: item.y - beyond }));
    const seen = ({ x, y }: TossItem) => Math.abs(x - width / 2) < width / 2 + unit * 4.5 && Math.abs(y - height / 2) < height / 2 + unit * 4.5;

    const day = (hue: number, level: number, after: number) => near(look, hue, night ? after : level);
    const deepHue = pick([212, 212, 165, 300], rampRoll);
    const midHue = pick([165, 190, 212, 212], midRoll);
    const stops = [
      day(deepHue, 0.24, 0.1),
      day(deepHue, 0.38, 0.2),
      lerpColor(day(deepHue, 0.54, 0.32), day(midHue, 0.54, 0.32), 0.5),
      day(midHue, 0.7, 0.44),
      lerpColor(day(midHue, 0.84, 0.54), day(44, 0.88, 0.56), 0.55),
      lerpColor(day(44, 0.9, 0.62), pale, night ? 0 : 0.2),
    ];
    const ramp = (t: number) => {
      const at = Math.max(0, Math.min(0.999, t)) * (stops.length - 1);
      return lerpColor(stops[Math.floor(at)], stops[Math.floor(at) + 1], at % 1);
    };
    const things: Things = {
      white: toned(look, pale, night ? 0.94 : 0.99),
      red: day(6, 0.48, 0.58),
      blue: day(212, single ? 0.24 : 0.36, 0.5),
      gold: day(45, single ? 0.66 : 0.75, 0.8),
      green: day(150, 0.4, single ? 0.24 : 0.5),
      plum: day(305, 0.42, 0.56),
      coral: single ? toned(look, look.brights[0], 0.8) : lerpColor(day(14, 0.62, 0.68), pale, 0.08),
      coal: toned(look, ink, night ? 0.08 : 0.06),
      wood: day(28, single ? 0.36 : 0.42, single ? 0.42 : 0.48),
      steel: lerpColor(lerpColor(ink, pale, 0.62), near(look, 210, 0.64), 0.3),
      sand: ramp(0.99),
      glass: lerpColor(day(205, 0.66, 0.66), pale, 0.14),
      shadow: '',
      bubble: lerpColor(pale, near(look, 205, 0.8), 0.2),
    };
    const clothes = single ? [things.white, things.coal, things.gold] : [things.red, things.plum, things.coal, things.gold, things.blue];

    // Every find has its own shelf, so that the lines run around it
    const present = (item: TossItem) => item.tier === 0 || item.rand() < 0.2 + wrecks * 0.85;
    const finds = items.filter((item) => item.tier < 2).map((item) => ({ item, there: present(item), lift: item.rand(), wide: item.rand(), order: item.rand() }));
    const cell = 0.3 * unit;
    const margin = 4;
    // The grid is tied to the middle of the picture
    const [cols, rows] = [Math.ceil(width / 2 / cell + margin) * 2 + 1, Math.ceil(height / 2 / cell + margin) * 2 + 1];
    const [originX, originY] = [width / 2 - ((cols - 1) / 2) * cell, height / 2 - ((rows - 1) / 2) * cell];
    const field = new Float32Array(cols * rows);
    const scale = 0.115 / chartSize;
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const [x, y] = [((i - (cols - 1) / 2) * cell) / unit, ((j - (rows - 1) / 2) * cell) / unit];
      const wave = relief(x * scale + slideA * 9, y * scale * 1.25 + slideB * 9) * 0.6 + relief(x * scale * 2.6 + 40, y * scale * 3 + 7) * 0.24;
      // Long trenches run between the ridges
      const trench = Math.abs(relief(x * scale * 0.7 + 90, y * scale * 0.9 + 60));
      field[j * cols + i] = 0.44 + wave * 0.6 - Math.max(0, 0.16 - trench) * 1.9;
    }
    for (const { item, there, lift, wide } of finds) {
      if (!there) continue;
      const [cx, cy] = [(item.x - originX) / cell, (item.y + item.r * 0.24 - originY) / cell];
      const [rx, ry] = [(item.r / cell) * (1.32 + wide * 0.3), (item.r / cell) * (1.14 + wide * 0.2)];
      const aim = item.tier === 0 ? 0.97 : 0.8 + lift * 0.18;
      for (let j = Math.max(0, Math.floor(cy - ry)); j <= Math.min(rows - 1, cy + ry); j++) for (let i = Math.max(0, Math.floor(cx - rx)); i <= Math.min(cols - 1, cx + rx); i++) {
        const far = Math.hypot((i - cx) / rx, (j - cy) / ry);
        if (far >= 1) continue;
        const t = Math.min(1, (1 - far) / 0.62);
        const k = j * cols + i;
        field[k] = mix(field[k], aim - far * 0.1, t * t * (3 - 2 * t));
      }
    }

    // Steps from the deep to the shallow, each with a dark wall below its edge
    ctx.fillStyle = ramp(0);
    ctx.fillRect(0, 0, width, height);
    const lineWidth = Math.max(0.9, unit * 0.016);
    for (let k = 1; k <= steps; k++) {
      const tone = ramp(k / steps);
      const loops = outlines(field, cols, rows, k / (steps + 0.6));
      ctx.fillStyle = deep(look, ramp((k - 0.7) / steps), night ? 0.55 : 0.34);
      ctx.beginPath();
      traceLoops(ctx, loops, cell, originX, originY + unit * (1.15 / (steps + 1.5)));
      ctx.fill('evenodd');
      ctx.fillStyle = tone;
      ctx.beginPath();
      traceLoops(ctx, loops, cell, originX, originY);
      ctx.fill('evenodd');
      ctx.lineWidth = lineWidth;
      ctx.strokeStyle = night ? light(look, tone, 0.24) : deep(look, tone, 0.36);
      ctx.stroke();
      // A finer line half way to the next step
      if (unit > 26) {
        ctx.lineWidth = Math.max(0.7, unit * 0.011);
        ctx.strokeStyle = withAlpha(night ? pale : ink, 0.24);
        ctx.beginPath();
        traceLoops(ctx, outlines(field, cols, rows, (k + 0.5) / (steps + 0.6)), cell, originX, originY);
        ctx.stroke();
      }
    }

    const heightAt = (x: number, y: number) => field[Math.max(0, Math.min(rows - 1, Math.round((y - originY) / cell))) * cols + Math.max(0, Math.min(cols - 1, Math.round((x - originX) / cell)))];
    // Courses from find to find, with a cross where something lies
    const shown = finds.filter(({ there }) => there);
    const root = new Pen(ctx, look, 1, 0.022);
    if (unit > 22) for (const { item, wide } of shown) {
      const goal = shown.reduce<(typeof shown)[number] | null>((best, other) => {
        const far = (o: typeof other) => Math.hypot(o.item.x - item.x, o.item.y - item.y);
        return other.item !== item && other.item.x > item.x && (!best || far(other) < far(best)) ? other : best;
      }, null);
      if (!goal || wide > 0.62 || !(seen(item) || seen(goal.item))) continue;
      const [from, to] = [[item.x + item.r * 0.6, item.y + item.r * 0.5], [goal.item.x - goal.item.r * 0.4, goal.item.y + goal.item.r * 0.7]] as [Dot, Dot];
      const bend = (wide - 0.3) * unit * 5;
      const long = Math.hypot(to[0] - from[0], to[1] - from[1]);
      const count = Math.floor(long / (unit * 0.24));
      const at = (t: number): Dot => [mix(from[0], to[0], t), mix(from[1], to[1], t) + Math.sin(t * Math.PI) * bend];
      for (let i = 0; i < count; i += 2) root.line(things.red, unit * 0.05, at(i / count), at((i + 1) / count));
      const [x, y] = at(1);
      for (const s of [-1, 1]) root.line(things.red, unit * 0.07, [x - unit * 0.13, y - s * unit * 0.13], [x + unit * 0.13, y + s * unit * 0.13]);
    }

    // Small life first, then the finds from back to front
    for (const item of items) {
      if (item.tier !== 2 || !seen(item)) continue;
      const [kind, tint, turn] = rolls(item.rand, 3);
      const h = heightAt(item.x, item.y);
      const color = pick([things.coral, things.gold, things.plum, things.red], tint);
      root.at(item.x, item.y, unit, (p) => {
        const size = item.r / unit / 0.5;
        if (h < 0.5 && kind < 0.3) {
          // On the way to the next find
          const wear = wearOf(look, forkRand(item.rand), ramp(h), clothes);
          Object.assign(wear, { legs: turn < 0.5 ? 'shorts' : 'trousers', style: wear.style === 4 || wear.style === 6 ? 7 : wear.style, hat: 'none' });
          p.at(tint < 0.5 ? -0.55 : 0.55, turn * 0.2, 0.92, (q) => {
            swimmer({ pen: q, things, wear }, 1.15 + turn * 0.4);
            bubbles(q, things, [[1.24, -0.62, 0.07], [1.36, -0.86, 0.09]]);
          }, 0, tint >= 0.5);
          return;
        }
        if (h < 0.42) {
          if (kind < 0.72) for (let i = 0; i < 4; i++) fish(p, (i % 2) * 0.36 - 0.3 + Math.floor(i / 2) * 0.24, Math.floor(i / 2) * 0.3 - 0.2, 0.34 * size, color, things.white, turn * 0.4 - 0.2, turn < 0.5);
          else if (kind < 0.86) bubbles(p, things, [[0, 0, 0.12], [0.16, -0.26, 0.09], [0.02, -0.46, 0.06]]);
          else for (let i = 0; i < 3; i++) p.curve(withAlpha(things.white, 0.6), 0.04, [[-0.36, i * 0.17 - 0.2], [-0.12, i * 0.17 - 0.27], [0.12, i * 0.17 - 0.14], [0.36, i * 0.17 - 0.2]]);
          return;
        }
        if (kind < 0.26) weed(p, 0, 0.3, 0.72 * size, things.green, 3 + Math.floor(turn * 3));
        else if (kind < 0.46) coral(p, 0, 0.34, 0.8 * size, color);
        else if (kind < 0.6) star(p, 0, 0, 0.28 * size, color, turn * TAU);
        else if (kind < 0.78) p.at(0, 0.1, size, (s) => {
          s.form(light(look, color, 0.45), (c) => {
            c.moveTo(-0.06, 0.16);
            c.lineTo(-0.28, -0.06);
            for (let i = 0; i < 5; i++) c.quadraticCurveTo(-0.28 + i * 0.112 + 0.05, -0.3 - Math.sin(((i + 0.5) / 5) * Math.PI) * 0.06, -0.28 + (i + 1) * 0.112, -0.1 - Math.sin(((i + 1) / 5) * Math.PI) * 0.12);
            c.lineTo(0.06, 0.16);
            c.closePath();
          });
          for (const k of [-0.16, -0.05, 0.05, 0.16]) s.line(color, 0.03, [k * 0.2, 0.12], [k, -0.16]);
        }, turn - 0.5);
        else for (const [x, y, r] of [[-0.14, 0.08, 0.2], [0.16, 0.1, 0.15], [0.02, -0.02, 0.13]]) p.ball(lerpColor(things.steel, ramp(h), 0.4), x, y, r * size, r * size * 0.76);
      });
    }
    // Of three smaller places one belongs to a diver
    const kindOf = new Map<TossItem, number>();
    const settle = (places: typeof finds, count: number, reach: number) => {
      const kinds = spread(places.map(({ item, order }) => ({ x: item.x, y: item.y, order })), count, reach * unit);
      places.forEach(({ item }, i) => kindOf.set(item, kinds[i]));
    };
    settle(finds.filter(({ item }) => item.tier === 0), HEROES.length, 10);
    const small = finds.filter(({ item }) => item.tier === 1);
    settle(small, 5, 6);
    const dives = small.filter(({ item }) => kindOf.get(item)! < 2);
    const rests = small.filter(({ item }) => kindOf.get(item)! >= 2);
    settle(dives, DIVERS.length, 9);
    settle(rests, FINDS.length, 9);
    const diving = new Set(dives.map(({ item }) => item));
    for (const { item, there } of [...finds].sort((a, b) => a.item.y - b.item.y)) {
      if (!there || !seen(item)) continue;
      const own = forkRand(item.rand);
      const [mirror, tone, size] = rolls(own, 3);
      const kind = kindOf.get(item)!;
      const shelf = ramp(Math.floor(heightAt(item.x, item.y + item.r * 0.24) * (steps + 0.6)) / steps);
      const local: Things = { ...things, sand: shelf, shadow: deep(look, shelf, night ? 0.4 : 0.24) };
      root.at(item.x, item.y + (item.tier === 0 ? item.r * 0.42 : item.r * 0.36), unit * (0.95 + size * 0.1), (p) => {
        if (item.tier === 0) HEROES[kind](p, local);
        else if (diving.has(item)) {
          const wear = wearOf(look, own, shelf, clothes);
          Object.assign(wear, { legs: tone < 0.5 ? 'shorts' : 'trousers', style: wear.style === 4 || wear.style === 6 ? 7 : wear.style, hat: 'none' });
          p.at(0, -0.3, 1, (q) => DIVERS[kind]({ pen: q, things: local, wear }));
        } else FINDS[kind](p, local);
      }, 0, mirror < 0.5);
    }
  },
};
