import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'beltSize', label: 'Belt Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'luggage', label: 'Luggage', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'travellers', label: 'Travellers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

/** The palette's strong colours, none of them too dark or too pale for a painted thing */
function paintsOf(look: Look, low = 0.36, high = 0.74): string[] {
  const { ink, pale, brights, single } = look;
  if (single) return [0.36, 0.66, 0.5].map((level) => toned(look, brights[0], level));
  const span = Math.log(lightness(pale) / lightness(ink)) + 0.001;
  return brights.map((color) => toned(look, color, Math.max(low, Math.min(high, Math.log(lightness(color) / lightness(ink)) / span))));
}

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

function drawDog(pen: Pen, fur: string, dark: string, collar: string, sits = false) {
  const { look } = pen;
  if (sits) {
    pen.limb(fur, [[-0.26, -0.1], [-0.46, -0.16], [-0.54, -0.36]], [0.05, 0.05, 0.03]);
    pen.form(fur, (c) => {
      c.moveTo(-0.34, 0);
      c.bezierCurveTo(-0.42, -0.4, -0.06, -0.46, 0, -0.74);
      c.lineTo(0.24, -0.74);
      c.quadraticCurveTo(0.3, -0.36, 0.24, 0);
      c.closePath();
    });
  } else {
    pen.limb(fur, [[-0.42, -0.5], [-0.6, -0.66], [-0.62, -0.84]], [0.05, 0.045, 0.025]);
    for (const [x, to] of [[-0.34, -0.46], [0.24, 0.36]]) pen.limb(deep(look, fur, 0.22), [[x, -0.36], [to, 0]], [0.08, 0.05]);
    pen.blob(fur, [[-0.46, -0.56], [0, -0.56], [0.36, -0.66], [0.4, -0.36], [0.02, -0.28], [-0.42, -0.28]]);
    for (const [x, to] of [[-0.32, -0.24], [0.28, 0.18]]) pen.limb(fur, [[x, -0.38], [to, 0]], [0.085, 0.05]);
  }
  const [hx, hy] = sits ? [0.14, -0.86] : [0.46, -0.82];
  pen.line(collar, 0.07, [hx - 0.16, hy + 0.18], [hx + 0.06, hy + 0.2]);
  pen.blob(fur, [[hx - 0.2, hy - 0.12], [hx, hy - 0.22], [hx + 0.16, hy - 0.1], [hx + 0.42, hy - 0.02], [hx + 0.42, hy + 0.1], [hx + 0.1, hy + 0.18], [hx - 0.18, hy + 0.12]]);
  pen.ball(dark, hx + 0.42, hy, 0.05, 0.04, 0, 0);
  pen.disc(dark, hx + 0.1, hy - 0.06, 0.028, 0.036);
  pen.limb(deep(look, fur, 0.4), [[hx - 0.1, hy - 0.14], [hx - 0.2, hy + 0.04], [hx - 0.16, hy + 0.2]], [0.05, 0.075, 0.05]);
}

interface Yard {
  look: Look;
  line: string;
  /** Leather or shell, straps, a third colour */
  a: string;
  b: string;
  c: string;
  gold: string;
  steel: string;
  red: string;
  wood: string;
  leaf: string;
  colors: readonly string[];
  wear: (k: number) => Wear;
}
type Thing = (pen: Pen, yard: Yard) => void;

/** A body with some depth to the upper right */
function solid(pen: Pen, color: string, x: number, y: number, w: number, h: number, r: number, depth = 0.1) {
  const { look } = pen;
  const side = deep(look, color, 0.36);
  for (const t of [1, 0.66, 0.33]) pen.box(side, x + depth * t, y - depth * 0.55 * t, w, h, r, t < 1 ? 0 : undefined);
  pen.box(color, x, y, w, h, r);
  pen.flat(light(look, color, 0.3), x + r * 0.6 + 0.02, y + 0.025, w - r * 1.2 - 0.04, 0.025, 0.012);
}
const handle = (pen: Pen, color: string, x: number, y: number, w = 0.16) => {
  for (const [tone, size] of [[pen.look.ink, 0.056], [color, 0.03]] as const) pen.stroke(tone, size, (c) => {
    c.moveTo(x - w / 2, y);
    c.lineTo(x - w / 2, y - 0.06);
    c.quadraticCurveTo(x, y - 0.1, x + w / 2, y - 0.06);
    c.lineTo(x + w / 2, y);
  });
};
/** Stickers from everywhere, without a word */
function sticker(pen: Pen, { red, gold, colors, look }: Yard, x: number, y: number, kind: number, turn: number) {
  pen.at(x, y, 1, (p) => {
    if (kind % 4 === 0) {
      p.ball(look.pale, 0, 0, 0.065, 0.065, 0, 0.014);
      p.disc(red, 0, 0, 0.04);
    } else if (kind % 4 === 1) {
      p.box(gold, -0.07, -0.05, 0.14, 0.1, 0.015, 0.014);
      p.facet(colors[0], [-0.06, 0.04], [-0.01, -0.03], [0.03, 0.01], [0.06, -0.01], [0.06, 0.04]);
    } else if (kind % 4 === 2) {
      for (let i = 0; i < 5; i++) p.disc(look.pale, ...polar(0.036, (i / 5) * TAU), 0.032);
      p.disc(gold, 0, 0, 0.024);
    } else {
      p.poly(look.pale, [[-0.07, 0.05], [0, -0.07], [0.07, 0.05]], 0.014);
      p.facet(colors[1 % colors.length], [-0.035, 0.035], [0, -0.03], [0.035, 0.035]);
    }
  }, turn);
}
const tag = (pen: Pen, { look, line }: Yard, x: number, y: number) => {
  pen.line(line, 0.014, [x, y], [x + 0.06, y + 0.07]);
  pen.at(x + 0.09, y + 0.12, 1, (p) => p.box(look.pale, -0.035, -0.055, 0.07, 0.11, 0.015, 0.014), -0.5);
};

/** The five that are all the same */
const blackCase: Thing = (pen, yard) => {
  const { look, line, steel } = yard;
  const black = lerpColor(line, look.pale, 0.1);
  handle(pen, steel, 0, -0.66, 0.22);
  solid(pen, black, -0.24, -0.66, 0.48, 0.6, 0.07);
  for (const x of [-0.12, 0, 0.12]) pen.line(lerpColor(black, look.pale, 0.24), 0.02, [x, -0.58], [x, -0.14]);
  for (const x of [-0.16, 0.16]) pen.ball(steel, x, -0.03, 0.045, 0.04, 0, 0.018);
};

/** Stand on y = 0, up to one unit wide */
const LUGGAGE: readonly Thing[] = [
  // Has seen the world
  (pen, yard) => {
    const { a, steel } = yard;
    handle(pen, steel, 0, -0.62, 0.2);
    solid(pen, a, -0.27, -0.62, 0.54, 0.56, 0.08);
    for (const y of [-0.48, -0.34, -0.2]) pen.line(deep(pen.look, a, 0.24), 0.02, [-0.22, y], [0.22, y]);
    sticker(pen, yard, -0.12, -0.41, 0, 0.2);
    sticker(pen, yard, 0.11, -0.28, 1, -0.2);
    sticker(pen, yard, -0.1, -0.18, 2, 0);
    for (const x of [-0.18, 0.18]) pen.ball(steel, x, -0.03, 0.045, 0.04, 0, 0.018);
  },
  // Grandfather's, with a dent
  (pen, yard) => {
    const { look, wood, b, gold } = yard;
    const hide = lerpColor(wood, near(look, 20, 0.5), 0.5);
    handle(pen, b, 0, -0.46, 0.18);
    solid(pen, hide, -0.38, -0.46, 0.76, 0.46, 0.05);
    pen.blob(deep(look, hide, 0.2), [[0.24, -0.4], [0.35, -0.36], [0.33, -0.24], [0.22, -0.28]], 0);
    for (const x of [-0.22, 0.13]) {
      pen.box(b, x - 0.035, -0.47, 0.08, 0.48, 0.01, 0.016);
      pen.box(gold, x - 0.045, -0.26, 0.1, 0.07, 0.01, 0.014);
    }
    for (const x of [-0.38, 0.29]) for (const y of [-0.46, -0.09]) pen.flat(deep(look, hide, 0.4), x, y, 0.09, 0.09, 0.03);
    sticker(pen, yard, -0.05, -0.2, 3, 0.1);
    tag(pen, yard, 0.09, -0.52);
  },
  // Soft and too full
  (pen, yard) => {
    const { look, a, b } = yard;
    pen.ball(deep(look, a, 0.36), 0.07, -0.25, 0.44, 0.23);
    pen.blob(a, [[-0.44, -0.24], [-0.36, -0.44], [0, -0.48], [0.36, -0.44], [0.44, -0.22], [0.36, -0.02], [0, 0.0], [-0.36, -0.02]]);
    for (const x of [-0.18, 0.18]) pen.box(b, x - 0.035, -0.47, 0.07, 0.47, 0.01, 0.014);
    pen.curve(pen.look.ink, 0.05, [[-0.18, -0.46], [-0.12, -0.62], [0.12, -0.62], [0.18, -0.46]]);
    pen.curve(b, 0.028, [[-0.18, -0.46], [-0.12, -0.62], [0.12, -0.62], [0.18, -0.46]]);
    pen.line(light(look, a, 0.5), 0.02, [-0.34, -0.3], [0.34, -0.3]);
    tag(pen, yard, 0.18, -0.42);
  },
  // For the mountains
  (pen, yard) => {
    const { look, a, b, c, steel } = yard;
    pen.limb(c, [[-0.24, -0.76], [0.24, -0.76]], [0.09, 0.09]);
    for (const x of [-0.12, 0.12]) pen.line(b, 0.03, [x, -0.86], [x, -0.66]);
    pen.box(deep(look, a, 0.36), -0.2, -0.7, 0.5, 0.66, 0.12);
    pen.box(a, -0.27, -0.68, 0.52, 0.68, 0.12);
    pen.box(light(look, a, 0.2), -0.2, -0.32, 0.38, 0.27, 0.05);
    pen.blob(b, [[-0.27, -0.64], [0, -0.72], [0.25, -0.64], [0.23, -0.46], [0, -0.42], [-0.25, -0.46]]);
    for (const x of [-0.1, 0.09]) pen.line(look.pale, 0.026, [x, -0.5], [x, -0.28]);
    pen.box(steel, 0.25, -0.34, 0.13, 0.24, 0.03);
    sticker(pen, yard, 0, -0.18, 2, 0);
  },
  // The tuba travels alone
  (pen, yard) => {
    const { look, line, gold, a } = yard;
    const shell = lerpColor(line, look.pale, 0.18);
    const shape: readonly Dot[] = [[-0.34, -1.02], [0.0, -1.1], [0.34, -1.02], [0.26, -0.72], [0.4, -0.46], [0.36, -0.12], [0.12, 0], [-0.18, 0], [-0.38, -0.14], [-0.4, -0.48], [-0.24, -0.74]];
    pen.blob(deep(look, shell, 0.4), shape.map(([x, y]): Dot => [x + 0.09, y - 0.05]));
    pen.blob(shell, shape);
    pen.curve(lerpColor(shell, look.pale, 0.35), 0.02, shape.map(([x, y]): Dot => [x * 0.84, y * 0.84 - 0.08]), true);
    for (const [x, y] of [[-0.34, -0.3], [-0.24, -0.86], [0.35, -0.3]]) pen.box(gold, x - 0.04, y - 0.05, 0.08, 0.1, 0.01, 0.014);
    sticker(pen, yard, -0.04, -0.42, 0, 0);
    sticker(pen, yard, 0.1, -0.22, 1, 0.3);
    pen.limb(a, [[-0.1, -0.68], [0.1, -0.68]], [0.03, 0.03], 0.016);
  },
  // It opened by itself
  (pen, yard) => {
    const { look, a, b, line, wood } = yard;
    for (const s of [-1, 1]) pen.line(look.pale, 0.016, [s * 0.12, -0.72], [s * 0.6, 0.02]);
    pen.poly(deep(look, a, 0.36), [[0, -0.76], [0.22, -0.84], [0.6, -0.1], [0.46, 0.02]]);
    pen.poly(a, [[-0.46, 0.02], [0, -0.76], [0.46, 0.02]]);
    pen.facet(line, [-0.16, 0.02], [0, -0.56], [0.16, 0.02]);
    for (const s of [-1, 1]) pen.poly(b, [[0, -0.58], [s * 0.16, 0.02], [s * 0.32, 0.02], [s * 0.16, -0.3]], 0.018);
    pen.disc(look.pale, -0.04, -0.12, 0.028, 0.034);
    pen.disc(look.pale, 0.05, -0.12, 0.028, 0.034);
    for (const x of [-0.035, 0.055]) pen.disc(line, x, -0.115, 0.013);
    pen.line(wood, 0.03, [0, -0.76], [0, -0.86]);
    pen.line(light(look, a, 0.4), 0.022, [-0.34, -0.1], [-0.08, -0.54]);
  },
  // With air holes
  (pen, yard) => {
    const { look, line, a, b } = yard;
    solid(pen, a, -0.32, -0.54, 0.64, 0.54, 0.02, 0.12);
    for (let i = 0; i < 10; i++) {
      const [x, y] = [-0.24 + (i % 5) * 0.12, -0.38 + Math.floor(i / 5) * 0.2];
      if (Math.abs(x) > 0.05) pen.disc(line, x, y, 0.034);
    }
    for (const x of [-0.24, -0.12]) {
      pen.disc(look.pale, x, -0.38, 0.024);
      pen.disc(line, x + 0.008, -0.378, 0.011);
    }
    pen.flat(b, -0.055, -0.54, 0.11, 0.54);
    pen.box(light(look, a, 0.2), -0.36, -0.62, 0.72, 0.12, 0.02);
    pen.flat(b, -0.055, -0.61, 0.11, 0.1);
    for (const s of [-1, 1]) pen.blob(b, [[0, -0.63], [s * 0.2, -0.8], [s * 0.28, -0.7], [s * 0.12, -0.62]], 0.02);
    pen.limb(near(look, 34, 0.68), [[0.42, -0.34], [0.52, -0.36], [0.56, -0.48]], [0.028, 0.026, 0.02], 0.018);
  },
  // Too tired to look for the parents
  (pen, yard) => {
    const { b, gold, wood } = yard;
    solid(pen, b, -0.42, -0.38, 0.84, 0.38, 0.04, 0.12);
    for (const x of [-0.26, 0.24]) pen.flat(wood, x - 0.035, -0.38, 0.07, 0.38);
    pen.box(gold, -0.07, -0.3, 0.14, 0.12, 0.02, 0.016);
    pen.at(0.06, -0.38, 0.72, (p) => drawPerson(p, { ...yard.wear(0), child: true, hat: 'none' }, { hip: [0.12, -0.09], neck: [-0.2, -0.12], hands: [[-0.42, -0.05], [-0.36, -0.04]], feet: [[0.42, -0.04], [0.36, -0.02]], legs: [1, 1], arms: [-1, -1], nod: 0.36, mood: 'sleep' }), 0, false, 0.038);
  },
  // Belongs to nobody
  (pen, yard) => {
    const { look, line, red, gold } = yard;
    const white = lerpColor(look.pale, gold, 0.06);
    pen.limb(white, [[0.24, -0.24], [0.4, -0.44], [0.26, -0.7], [0.34, -0.9]], [0.09, 0.06, 0.055, 0.075]);
    pen.poly(near(look, 25, 0.62), [[0.39, -0.95], [0.56, -0.86], [0.39, -0.84]], 0.018);
    pen.disc(line, 0.36, -0.92, 0.018);
    pen.blob(white, [[-0.5, -0.4], [-0.3, -0.3], [0, -0.38], [0.26, -0.34], [0.34, -0.12], [0.16, 0.0], [-0.24, 0.0], [-0.42, -0.14]]);
    pen.blob(lerpColor(white, line, 0.1), [[-0.42, -0.34], [-0.16, -0.3], [0.1, -0.26], [0.04, -0.1], [-0.22, -0.08]], 0.018);
    pen.line(red, 0.035, [0.3, -0.56], [0.38, -0.54]);
    tag(pen, yard, 0.34, -0.55);
  },
  // Somebody will miss it tonight
  (pen, yard) => {
    const { look, line, a, gold, wood } = yard;
    const shape: readonly Dot[] = [[-0.08, -1.12], [0.08, -1.12], [0.09, -0.66], [0.24, -0.54], [0.18, -0.36], [0.3, -0.16], [0.2, 0], [-0.2, 0], [-0.3, -0.16], [-0.18, -0.36], [-0.24, -0.54], [-0.09, -0.66]];
    const shell = lerpColor(wood, line, 0.3);
    pen.blob(deep(look, shell, 0.45), shape.map(([x, y]): Dot => [x + 0.08, y - 0.04]));
    pen.blob(shell, shape);
    pen.curve(light(look, shell, 0.35), 0.018, shape.map(([x, y]): Dot => [x * 0.78, y * 0.86 - 0.06]), true);
    for (const [x, y] of [[-0.23, -0.18], [0.24, -0.18], [0.09, -0.86]]) pen.box(gold, x - 0.03, y - 0.04, 0.06, 0.08, 0.01, 0.014);
    sticker(pen, yard, 0, -0.18, 3, 0);
    pen.limb(a, [[-0.06, -0.44], [0.06, -0.44]], [0.024, 0.024], 0.014);
  },
  // Three hats, one head
  (pen, yard) => {
    const { look, a, b, c } = yard;
    for (const [i, [w, h, y, tone, lid]] of ([[0.62, 0.3, 0, a, b], [0.5, 0.26, -0.32, c, a], [0.36, 0.22, -0.6, b, c]] as const).entries()) {
      const dx = [0, 0.03, -0.02][i];
      pen.box(tone, dx - w / 2, y - h, w, h, [0, 0, 0.07, 0.07]);
      pen.clip((ctx) => ctx.roundRect(dx - w / 2, y - h, w, h, [0, 0, 0.07, 0.07]), () => {
        for (let k = 0; k < 6; k++) pen.flat(light(look, tone, 0.4), dx - w / 2 + (k + 0.25) * (w / 6), y - h, w / 13, h);
      });
      pen.box(lid, dx - w / 2 - 0.03, y - h - 0.04, w + 0.06, 0.09, 0.03);
    }
    pen.curve(look.pale, 0.026, [[-0.16, -0.86], [-0.02, -1.0], [0.12, -0.86]]);
  },
  // Does not like flying
  (pen, yard) => {
    const { look, line, a, b } = yard;
    handle(pen, b, 0, -0.52, 0.2);
    solid(pen, a, -0.34, -0.52, 0.68, 0.52, 0.12);
    pen.box(line, -0.24, -0.42, 0.44, 0.34, 0.06, 0.02);
    pen.clip((ctx) => ctx.roundRect(-0.24, -0.42, 0.44, 0.34, 0.06), () => pen.at(-0.04, 0.28, 0.62, (p) => drawCat(p, light(look, near(look, 28, 0.7), 0.2), line, 'sit'), 0, false, 0.045));
    for (let i = 0; i < 6; i++) pen.line(look.pale, 0.018, [-0.18 + i * 0.066, -0.42], [-0.18 + i * 0.066, -0.08]);
  },
  // A palm for the living room
  (pen, yard) => {
    const { look, a, leaf, wood, b } = yard;
    pen.limb(wood, [[0, -0.3], [0.03, -0.6], [-0.02, -0.82]], [0.045, 0.036, 0.03]);
    for (const [i, t] of [-2.7, -2.1, -1.5, -0.9, -0.35].entries()) {
      const end = polar(0.42, t, -0.02, -0.76);
      const mid = polar(0.28, t, -0.02, -0.92);
      pen.limb(i % 2 ? leaf : light(look, leaf, 0.2), [[-0.02, -0.82], mid, end], [0.02, 0.06, 0.012], 0.02);
    }
    pen.poly(a, [[-0.22, -0.34], [0.22, -0.34], [0.16, 0], [-0.16, 0]]);
    pen.box(b, -0.25, -0.38, 0.5, 0.08, 0.02);
    tag(pen, yard, 0.04, -0.52);
  },
  // Not closed properly
  (pen, yard) => {
    const { look, a, b, c, red } = yard;
    pen.poly(deep(look, a, 0.3), [[-0.36, -0.3], [-0.24, -0.78], [0.46, -0.78], [0.36, -0.3]]);
    pen.poly(light(look, b, 0.4), [[-0.27, -0.34], [-0.18, -0.71], [0.37, -0.71], [0.28, -0.34]], 0.016);
    for (const [x, y, w, tone, t] of [[-0.18, -0.36, 0.3, c, -0.2], [0.14, -0.38, 0.32, red, 0.3], [0, -0.44, 0.24, look.pale, 0.1]] as const) pen.at(x, y, 1, (p) => p.blob(tone, [[-w / 2, 0.06], [-w / 2, -0.08], [0, -0.12], [w / 2, -0.06], [w / 2, 0.08]], 0.02), t);
    solid(pen, a, -0.38, -0.32, 0.74, 0.32, 0.04, 0);
    pen.limb(look.pale, [[0.2, -0.34], [0.26, -0.2], [0.24, -0.1], [0.34, -0.06]], [0.045, 0.045, 0.045, 0.04], 0.018);
    pen.limb(red, [[0.2, -0.33], [0.21, -0.28]], [0.047, 0.047], 0);
    pen.limb(c, [[-0.28, -0.34], [-0.34, -0.16], [-0.26, -0.06]], [0.035, 0.05, 0.05], 0.018);
    sticker(pen, yard, -0.02, -0.16, 0, 0);
  },
];

// ── People, on y = 0, behind the belt ─────────

const STAND: Pose = { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.17, -0.46], [0.17, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 };
/** That one is mine. No, that one */
const SURE: readonly Pose[] = [
  { ...STAND, hands: [[-0.15, -0.5], [0.24, -0.3]], arms: [1, -1], mood: 'laugh' },
  { ...STAND, hands: [[-0.26, -0.32], [0.05, -0.66]], arms: [1, 1], mood: 'open' },
  { ...STAND, neck: [0.04, -0.75], hands: [[0.24, -0.34], [0.3, -0.32]], face: 1, mood: 'smile' },
  { ...STAND, hands: [[-0.05, -0.64], [0.05, -0.64]], arms: [1, -1], mood: 'shut' },
  { ...STAND, neck: [-0.04, -0.75], hands: [[-0.24, -0.34], [-0.3, -0.32]], face: -1, mood: 'laugh' },
];
const sure = (pen: Pen, wear: Wear, k: number) => drawPerson(pen, wear, SURE[k % 5]);
const TRAVELLERS: readonly Thing[] = [
  // Almost
  (pen, yard) => drawPerson(pen, yard.wear(0), { hip: [-0.12, -0.45], neck: [0.12, -0.66], hands: [[0.3, -0.24], [0.36, -0.22]], feet: [[-0.16, 0], [0.02, 0]], mood: 'puff', nod: -0.2 }),
  // Was it blue?
  (pen, yard) => drawPerson(pen, yard.wear(1), { ...STAND, hands: [[0.1, -0.52], [0.06, -0.72]], arms: [1, -1], mood: 'open', nod: 0.12 }),
  // This feels right
  (pen, yard) => {
    const { b, look } = yard;
    drawPerson(pen, yard.wear(2), { ...STAND, hands: [[-0.15, -0.44], [0.15, -0.56]], arms: [1, -1], mood: 'shut', nod: -0.16 }, {
      chest: (p) => {
        p.box(b, -0.17, 0.08, 0.34, 0.27, 0.05, 0.024);
        p.line(light(look, b, 0.4), 0.02, [-0.12, 0.16], [0.12, 0.16]);
      },
    });
  },
  // Both are polite, both hold on
  (pen, yard) => {
    pen.at(-0.38, 0, 1, (p) => drawPerson(p, yard.wear(3), { ...STAND, hip: [-0.04, -0.44], neck: [-0.08, -0.75], hands: [[0.2, -0.46], [0.22, -0.42]], face: 1, mood: 'smile' }));
    pen.at(0.38, 0, 1, (p) => drawPerson(p, yard.wear(4), { ...STAND, hip: [0.04, -0.44], neck: [0.08, -0.75], hands: [[-0.2, -0.46], [-0.22, -0.42]], face: -1, mood: 'smile' }));
    pen.blob(yard.a, [[-0.2, -0.44], [-0.12, -0.54], [0.12, -0.54], [0.2, -0.44], [0.14, -0.32], [-0.14, -0.32]]);
    pen.line(yard.b, 0.03, [-0.08, -0.53], [-0.08, -0.33]);
    pen.line(yard.b, 0.03, [0.08, -0.53], [0.08, -0.33]);
  },
  // The list says something else
  (pen, yard) => {
    const { look, line, gold } = yard;
    drawPerson(pen, { ...yard.wear(5), top: gold, trim: look.pale, cloth: 3, hat: 'cap', hatColor: line, legs: 'trousers' }, { ...STAND, hands: [[-0.08, -0.58], [0.1, -0.88]], arms: [1, -1], mood: 'open' }, {
      held: [(p) => p.box(look.pale, -0.08, -0.14, 0.2, 0.17, 0.01, 0.02), null],
    });
  },
  // Slept on every leg of the journey
  (pen, yard) => {
    const wear = yard.wear(6);
    drawPerson(pen, { ...wear, hat: 'none' }, { ...STAND, mood: 'sleep', nod: 0.2, hands: [[-0.14, -0.42], [0.15, -0.42]] }, {
      head: (h) => {
        h.limb(yard.b, [[-0.95, -0.12], [0, -0.04], [0.95, -0.12]], [0.2, 0.24, 0.2]);
        h.limb(yard.c, [[-0.98, 0.86], [-0.62, 1.3], [0, 1.42], [0.62, 1.3], [0.98, 0.86]], [0.2, 0.26, 0.26, 0.26, 0.2]);
      },
    });
  },
  // From up here one can see it
  (pen, yard) => {
    drawPerson(pen, yard.wear(7), { ...STAND, hands: [[-0.1, -0.7], [0.1, -0.7]], arms: [1, -1], mood: 'laugh' });
    pen.at(0, -0.72, 0.7, (p) => drawPerson(p, { ...yard.wear(8), child: true }, { hip: [0, -0.18], neck: [0, -0.46], hands: [[-0.18, -0.3], [0.32, -0.56]], feet: [[-0.13, 0.08], [0.13, 0.08]], face: 0, arms: [1, -1], legs: [1, -1], mood: 'open' }), 0, false, 0.036);
  },
  // Sits and has time
  (pen, yard) => {
    const { look, a, gold } = yard;
    solid(pen, a, -0.3, -0.3, 0.58, 0.3, 0.04);
    pen.box(gold, -0.05, -0.2, 0.1, 0.08, 0.01, 0.014);
    drawPerson(pen, yard.wear(9), { hip: [-0.02, -0.36], neck: [0.02, -0.67], hands: [[0.12, -0.56], [0.16, -0.58]], feet: [[0.2, 0], [0.26, 0.02]], legs: [-1, -1], mood: 'smile' }, {
      held: [null, (p) => {
        p.poly(look.pale, [[-0.12, -0.1], [0.0, -0.06], [0.12, -0.12], [0.12, 0.06], [0.0, 0.1], [-0.12, 0.06]], 0.02);
        p.line(yard.red, 0.018, [-0.08, 0.0], [-0.02, 0.03], [0.05, -0.04]);
      }],
    });
  },
];
/** In front of the belt, where there is room */
const WANDERERS: readonly Thing[] = [
  // A trolley with a will of its own
  (pen, yard) => {
    const { a, b, c, line, steel } = yard;
    pen.line(line, 0.05, [-0.14, -0.62], [-0.1, -0.08], [0.56, -0.08]);
    pen.line(steel, 0.028, [-0.14, -0.62], [-0.1, -0.08], [0.56, -0.08]);
    solid(pen, a, -0.06, -0.38, 0.56, 0.28, 0.04);
    solid(pen, b, -0.02, -0.6, 0.44, 0.22, 0.04);
    solid(pen, c, 0.02, -0.76, 0.3, 0.16, 0.03);
    for (const x of [-0.02, 0.48]) pen.ball(line, x, -0.03, 0.05);
    pen.at(-0.44, 0, 1, (p) => drawPerson(p, yard.wear(10), { hip: [-0.06, -0.45], neck: [0.04, -0.75], hands: [[0.28, -0.6], [0.3, -0.62]], feet: [[-0.24, -0.02], [0.08, 0]], mood: 'smile' }));
  },
  // It has smelled something
  (pen, yard) => {
    pen.at(0.3, 0, 0.56, (p) => drawDog(p, near(yard.look, 34, 0.7), yard.line, yard.red), 0, false, 0.05);
    pen.curve(yard.red, 0.022, [[0.4, -0.38], [0.16, -0.32], [-0.1, -0.46]]);
    pen.at(-0.26, 0, 1, (p) => drawPerson(p, { ...yard.wear(11), hat: 'cap', hatColor: yard.b }, { ...STAND, face: 1, hands: [[-0.14, -0.48], [0.16, -0.47]], feet: [[-0.1, 0], [0.08, 0]], mood: 'smile' }));
  },
  // The little one brings her own
  (pen, yard) => {
    pen.at(0.02, 0, 0.7, (p) => drawPerson(p, { ...yard.wear(12), child: true }, { hip: [-0.02, -0.45], neck: [0.02, -0.75], hands: [[0.16, -0.5], [-0.26, -0.38]], feet: [[-0.14, 0], [0.12, 0]], face: 1, arms: [1, -1], mood: 'laugh' }), 0, false, 0.036);
    pen.line(yard.line, 0.03, [-0.17, -0.27], [-0.3, -0.3]);
    solid(pen, yard.b, -0.48, -0.32, 0.26, 0.28, 0.04, 0.05);
    for (const x of [-0.42, -0.28]) pen.ball(yard.line, x, -0.02, 0.03);
  },
];

// scheme-mode: semantic — bg tints the floor, foregrounds paint luggage and clothes
export const baggageCarouselMixups: PatternGenerator = {
  name: 'baggage-carousel-mixups',
  displayName: 'Baggage Carousel Mixups',
  description:
    'Luggage belts of dark plates wind through the arrivals hall and nothing belongs to anyone: a tuba case, a tent that opened, a present with air holes, a sleeping child, a swan and five equal black cases with five people who are all sure.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const beltSize = getParam(options, paramDefs, 'beltSize');
    const luggage = getParam(options, paramDefs, 'luggage');
    const travellers = getParam(options, paramDefs, 'travellers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.196, 54) * beltSize;
    const [slideX, slideY, firstBag, firstPerson, bagStep, personStep, side] = rolls(forkRand(rand), 7);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(side < 0.5 ? -unit : unit, unit);
    const pen = new Pen(ctx, look, unit, 0.026);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const line = lerpColor(ink, look.brights[0], 0.05);
    const colors = paintsOf(look, 0.4, 0.74);
    const cool = look.single ? look.brights[0] : nearestHue(look.brights, 200);
    const floor = night ? toned(look, lerpColor(bg, cool, 0.35), 0.36) : lerpColor(toned(look, lerpColor(bg, cool, 0.24), 0.86), bg, 0.3);
    pen.flat(floor, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    // Large floor tiles, seen at a slant
    const joint = lerpColor(floor, night ? pale : line, 0.1);
    for (let i = Math.floor((-halfX - halfY) / 1.3) - 1; i * 1.3 < halfX + halfY + 1; i++) {
      pen.line(joint, 0.022, [i * 1.3 - halfY * 0.8, -halfY], [i * 1.3 + halfY * 0.8, halfY]);
      pen.line(joint, 0.022, [i * 1.3 + halfY * 0.8, -halfY], [i * 1.3 - halfY * 0.8, halfY]);
    }

    // One wave of the belt, on the floor: x runs, y swings, and the bends are round
    const [period, down, flat] = [4.9, 2.42, 0.62];
    const wave = (t: number): Dot => [(t / TAU) * period - 0.34 * Math.sin(2 * t), 1.02 * Math.sin(t)];
    const steps = 96;
    const lengths = [0];
    for (let i = 1; i <= steps; i++) {
      const [a, b] = [wave(((i - 1) / steps) * TAU), wave((i / steps) * TAU)];
      lengths.push(lengths[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
    }
    const whole = lengths[steps];
    /** Place and direction after a way along the belt */
    const along = (s: number): { x: number; y: number; nx: number; ny: number } => {
      const turns = Math.floor(s / whole);
      const rest = s - turns * whole;
      let i = 0;
      while (i < steps - 1 && lengths[i + 1] < rest) i++;
      const t = ((i + (rest - lengths[i]) / (lengths[i + 1] - lengths[i])) / steps) * TAU;
      const [x, y] = wave(t);
      const [ax, ay] = wave(t - 0.01);
      const [bx, by] = wave(t + 0.01);
      const l = Math.hypot(bx - ax, by - ay);
      return { x: x + turns * period, y, nx: -(by - ay) / l, ny: (bx - ax) / l };
    };
    const [offX, offY] = [(slideX - 0.5) * period, (slideY - 0.5) * down];
    const spots: { y: number; draw: () => void }[] = [];
    const wide = 0.46;
    const gap = 0.86;
    const bagStride = pick([1, 3, 5, 9, 11, 13], bagStep);
    const personStride = pick([1, 3, 5, 7], personStep);
    const yardAt = (row: number, k: number): Yard => {
      const roll = rolls(cellAt(row, k, 1), 3);
      const belt = lerpColor(ink, pale, 0.2);
      const a = distinct(belt, [...colors.slice(Math.floor(roll[0] * colors.length)), ...colors], 90);
      const b = distinct(a, [...colors.slice(Math.floor(roll[1] * colors.length)), ...colors, pale], 90);
      return {
        look,
        line,
        a,
        b,
        c: distinct(b, [...colors.slice(Math.floor(roll[2] * colors.length)), ...colors, pale], 90),
        gold: near(look, 45, 0.78),
        steel: lerpColor(ink, pale, 0.7),
        red: near(look, 5, 0.5),
        wood: lerpColor(near(look, 28, 0.5), near(look, 36, 0.62), 0.4),
        leaf: toned(look, look.single ? look.brights[0] : nearestHue(look.brights, 140), 0.46),
        colors,
        wear: (n) => wearOf(look, wearAt(row, k, n), floor, colors),
      };
    };
    for (let row = Math.floor((-halfY - offY - 1.4) / down); row <= Math.ceil((halfY - offY + 1.8) / down); row++) {
      const base = row * down + offY;
      const shift = offX + wrap(row, 2) * period * 0.5;
      const spot = (s: number, out: number, lift = 0): Dot => {
        const { x, y, nx, ny } = along(s);
        return [x + shift + nx * out, base + (y + ny * out) * flat - lift];
      };
      const [from, to] = [((-halfX - shift - 1.4) / period) * whole, ((halfX - shift + 1.4) / period) * whole];
      const first = Math.floor(from / 0.12);
      const edge = (out: number, lift = 0) => Array.from({ length: Math.ceil(to / 0.12) - first + 1 }, (_, i) => spot((first + i) * 0.12, out, lift));
      const band = (color: string, a: Dot[], b: Dot[], rim?: number) => pen.form(color, (c) => {
        for (const point of a) c.lineTo(...point);
        for (const point of [...b].reverse()) c.lineTo(...point);
        c.closePath();
      }, rim);
      // Shade, skirt, rails and plates
      const steel = lerpColor(ink, pale, night ? 0.6 : 0.72);
      const skirt = 0.2;
      const outer = wide + 0.1;
      pen.stroke(withAlpha(line, 0.16), (outer + 0.1) * 1.5, (c) => {
        for (const [x, y] of edge(0, -0.2)) c.lineTo(x + 0.06, y);
      });
      band(lerpColor(steel, line, 0.45), edge(-outer, -skirt), edge(outer, -skirt));
      const [near1, near0] = [edge(outer, -skirt), edge(outer)];
      band(lerpColor(steel, line, 0.34), near1, near0);
      band(lerpColor(steel, line, 0.34), edge(-outer, -skirt), edge(-outer));
      band(steel, edge(-outer), edge(outer));
      const plate = lerpColor(ink, pale, 0.17);
      band(plate, edge(-wide), edge(wide), 0.02);
      for (let i = Math.floor(from / 0.27); i * 0.27 < to; i++) {
        const s = i * 0.27;
        const curve = [-1, -0.5, 0, 0.5, 1].map((u) => spot(s + (1 - u * u) * 0.12, u * wide));
        pen.curve(lerpColor(plate, pale, 0.2), 0.03, curve);
        pen.curve(lerpColor(plate, ink, 0.7), 0.026, [-1, -0.5, 0, 0.5, 1].map((u) => spot(s + 0.03 + (1 - u * u) * 0.12, u * wide)));
      }
      for (const out of [-wide - 0.05, wide + 0.05]) pen.stroke(lerpColor(steel, pale, 0.6), 0.024, (c) => {
        for (const point of edge(out)) c.lineTo(...point);
      });

      // Nineteen places on the belt, five of them in a row for the black cases
      const kindAt = (k: number) => {
        const place = wrap(k + row * 8 + Math.floor(firstBag * 19), 19);
        return place < 5 ? -1 - place : wrap((place - 5) * bagStride + wrap(row, 3) * 5, LUGGAGE.length);
      };
      // The five who are sure stand together in the bay next to the third black case
      const bayOf = (s: number) => Math.round(s / whole - 0.25);
      const isSure = (bay: number) => {
        const middle = Math.round(((bay + 0.25) * whole) / gap);
        for (let k = middle - 6; k <= middle + 6; k++) if (kindAt(k) === -3 && bayOf(k * gap) === bay) return true;
        return false;
      };
      for (let bay = bayOf(from) - 1; bay <= bayOf(to) + 1; bay++) {
        if (!isSure(bay)) continue;
        const [mx, my] = spot((bay + 0.25) * whole, -wide - 0.4);
        for (const [i, [dx, dy]] of [[-0.5, 0], [0, 0.04], [0.5, 0], [-0.26, -0.44], [0.27, -0.42]].entries()) {
          const [px, py] = [mx + dx, my + dy];
          const yard = yardAt(row, bay * 40 + i);
          if (rolls(cellAt(row, bay, 40 + i), 1)[0] < travellers * 1.1) spots.push({ y: py, draw: () => {
            pen.disc(withAlpha(line, 0.22), px, py + 0.01, 0.2, 0.05);
            pen.at(px, py, 0.98, (p) => sure(p, yard.wear(20), i));
          } });
        }
      }
      for (let k = Math.floor(from / gap); k * gap <= to; k++) {
        const kind = kindAt(k);
        const [there, dx, turn, person, mirror, stay] = rolls(cellAt(row, k), 6);
        const s = (k + (dx - 0.5) * 0.16) * gap;
        const [x, y] = spot(s, 0.06);
        const yard = yardAt(row, k);
        if (there < luggage) spots.push({ y, draw: () => {
          pen.disc(withAlpha(ink, 0.45), x + 0.06, y, 0.38, 0.1);
          pen.at(x, y + 0.02, kind < 0 ? 0.98 : 0.94, (p) => (kind < 0 ? blackCase(p, yard) : LUGGAGE[kind](p, yard)), kind < 0 ? 0 : (turn - 0.5) * 0.16, kind >= 0 && mirror < 0.5);
        } });
        // Behind the belt
        const [px, py] = spot(s, -wide - 0.36);
        const { ny } = along(s);
        if (person < travellers * 0.7 && ny > 0.45 && !(along(s).y > 0 && isSure(bayOf(s)))) {
          const who = wrap((k * 3 + row * 5) * personStride + Math.floor(firstPerson * TRAVELLERS.length), TRAVELLERS.length);
          spots.push({ y: py, draw: () => {
            pen.disc(withAlpha(line, 0.22), px, py + 0.01, 0.2, 0.05);
            pen.at(px, py, 0.98, (p) => TRAVELLERS[who](p, yard), 0, mirror > 0.5);
          } });
        } else if (stay < travellers * 0.3 && ny > 0.8 && Math.abs(along(s).y) > 0.6) {
          const [wx, wy] = spot(s, wide + 0.62);
          spots.push({ y: wy, draw: () => {
            pen.disc(withAlpha(line, 0.22), wx, wy + 0.01, 0.4, 0.06);
            pen.at(wx, wy, 0.98, (p) => WANDERERS[wrap(k + row, WANDERERS.length)](p, yard), 0, mirror > 0.5);
          } });
        }
      }
    }
    for (const one of spots.sort((a, b) => a.y - b.y)) one.draw();
    ctx.restore();
  },
};
