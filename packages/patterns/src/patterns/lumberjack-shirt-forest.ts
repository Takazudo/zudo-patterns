import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shirtSize', label: 'Shirt Size', min: 0.8, max: 1.16, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'checks', label: 'Width of the Checks', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'foresters', label: 'Foresters', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Checks ─────────

/** Bands of one repeat: where, how wide, which colour of the cloth, how thick the thread */
type Band = readonly [number, number, 'a' | 'b' | 'dark' | 'pale', number];
interface Sett {
  repeat: number;
  bands: readonly Band[];
}

const SETTS: readonly Sett[] = [
  { repeat: 0.3, bands: [[0.25, 0.5, 'dark', 0.62]] },
  { repeat: 0.34, bands: [[0.3, 0.4, 'a', 0.62], [0.78, 0.07, 'pale', 0.85]] },
  { repeat: 0.26, bands: [[0.5, 0.1, 'pale', 0.95]] },
  { repeat: 0.16, bands: [[0.25, 0.5, 'pale', 0.55]] },
  { repeat: 0.42, bands: [[0.18, 0.22, 'dark', 0.62], [0.42, 0.06, 'a', 1], [0.7, 0.26, 'b', 0.6]] },
  { repeat: 0.36, bands: [[0.2, 0.1, 'dark', 0.7], [0.4, 0.1, 'dark', 0.7], [0.74, 0.05, 'pale', 0.95]] },
  { repeat: 0.38, bands: [[0.35, 0.5, 'b', 0.6], [0.35, 0.08, 'pale', 0.9]] },
  { repeat: 0.3, bands: [[0.2, 0.18, 'a', 0.8], [0.6, 0.3, 'dark', 0.5]] },
  { repeat: 0.46, bands: [[0.25, 0.42, 'dark', 0.6], [0.25, 0.05, 'a', 1], [0.75, 0.05, 'a', 1]] },
  { repeat: 0.32, bands: [[0.15, 0.08, 'a', 1], [0.35, 0.08, 'b', 1], [0.55, 0.08, 'a', 1], [0.82, 0.12, 'dark', 0.6]] },
  { repeat: 0.24, bands: [[0.3, 0.34, 'a', 0.6], [0.7, 0.34, 'pale', 0.45]] },
];

interface Cloth {
  base: string;
  a: string;
  b: string;
  dark: string;
  pale: string;
  sett: Sett;
  /** How wide the checks are woven */
  scale: number;
}

/** A check around something round: the bands crowd together at the sides and sag a little */
function weave(pen: Pen, cloth: Cloth, half: number, top: number, foot: number, sag: number, small = 1) {
  const step = cloth.sett.repeat * cloth.scale * small;
  const tint = ([, , color, thick]: Band) => withAlpha(cloth[color], thick);
  const around = (u: number) => Math.sin(Math.max(-1.571, Math.min(1.571, u / half))) * half;
  const reach = Math.ceil((half * 1.6) / step) + 1;
  for (const band of cloth.sett.bands) {
    pen.form(tint(band), (c) => {
      for (let i = -reach; i <= reach; i++) {
        const [x0, x1] = [around((i + band[0] - band[1] / 2) * step), around((i + band[0] + band[1] / 2) * step)];
        if (x1 - x0 > 0.002) c.rect(x0, top - 0.1, x1 - x0, foot - top + 0.2);
      }
    }, 0);
    pen.form(tint(band), (c) => {
      for (let y = top - step * 2; y < foot + step; y += step) {
        const [y0, y1] = [y + (band[0] - band[1] / 2) * step, y + (band[0] + band[1] / 2) * step];
        c.moveTo(-half - 0.1, y0 - sag);
        c.quadraticCurveTo(0, y0 + sag, half + 0.1, y0 - sag);
        c.lineTo(half + 0.1, y1 - sag);
        c.quadraticCurveTo(0, y1 + sag, -half - 0.1, y1 - sag);
        c.closePath();
      }
    }, 0);
  }
}

interface Wood {
  look: Look;
  line: string;
  bark: string;
  barkDark: string;
  cut: string;
  cream: string;
  gold: string;
  red: string;
  steel: string;
  fur: string;
  leaves: readonly string[];
}

function rings(pen: Pen, w: Wood, x: number, y: number, rx: number, ry: number) {
  pen.ball(w.cut, x, y, rx, ry, 0, 0.026);
  pen.stroke(deep(w.look, w.cut, 0.4), 0.014, (c) => {
    for (const k of [0.74, 0.5, 0.26]) {
      c.moveTo(x + rx * k, y);
      c.ellipse(x, y, rx * k, ry * k, 0, 0, TAU);
    }
  });
}

function barkOn(pen: Pen, w: Wood, half: number, top: number, foot: number, salt: number) {
  pen.stroke(w.barkDark, 0.02, (c) => {
    for (let i = 0; i < 12; i++) {
      const x = -half + ((salt + i * 0.618) % 1) * half * 2;
      const y = mix(top, foot, (salt + i * 0.383) % 1);
      c.moveTo(x, y);
      c.quadraticCurveTo(x + 0.02, y + 0.05, x, y + 0.1);
    }
  });
}

function button(pen: Pen, w: Wood, x: number, y: number, r = 0.036) {
  pen.ball(w.cream, x, y, r, r, 0, 0.018);
  for (const [dx, dy] of [[-0.3, -0.3], [0.3, -0.3], [-0.3, 0.3], [0.3, 0.3]]) pen.disc(w.line, x + dx * r, y + dy * r, r * 0.15);
}

function collar(pen: Pen, cloth: Cloth, half: number, y: number) {
  for (const m of [-1, 1]) {
    pen.poly(cloth.base, [[m * half * 0.92, y - 0.09], [m * 0.02, y + 0.03], [m * 0.14, y + 0.21], [m * (half + 0.05), y + 0.06]], 0.028);
    pen.line(cloth.pale, 0.018, [m * 0.05, y + 0.05], [m * 0.15, y + 0.17], [m * (half + 0.01), y + 0.04]);
  }
}

/** A branch in a sleeve. Leaves come out of the cuff. */
function sleeve(pen: Pen, w: Wood, cloth: Cloth, points: readonly Dot[], leaf: string) {
  const [a, b] = [points[points.length - 2], points[points.length - 1]];
  const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const on = (r: number, t: number): Dot => [b[0] + Math.cos(turn + t) * r, b[1] + Math.sin(turn + t) * r];
  for (const t of [-0.5, 0.05, 0.6]) pen.limb(w.bark, [b, on(0.2, t)], [0.028, 0.014], 0.022);
  for (const [r, t] of [[0.24, -0.6], [0.27, 0.05], [0.24, 0.7], [0.15, -1.0], [0.15, 1.0]]) {
    const [x, y] = on(r, t);
    pen.form(leaf, (c) => c.ellipse(x, y, 0.085, 0.045, turn + t, 0, TAU), 0.022);
  }
  const spine = sampleLimb(points, points.map((_, i) => mix(0.105, 0.08, i / (points.length - 1))), 7);
  pen.limb(cloth.base, points, points.map((_, i) => mix(0.105, 0.08, i / (points.length - 1))), 0.028);
  // Rings of the check, and one band along
  for (const band of cloth.sett.bands) {
    pen.stroke(withAlpha(cloth[band[2]], band[3]), Math.max(0.018, band[1] * cloth.sett.repeat * cloth.scale * 0.6), (c) => {
      for (let i = 1; i < spine.length - 1; i += Math.max(2, Math.round(cloth.sett.repeat * cloth.scale * 9))) {
        const h = Math.atan2(spine[i + 1][1] - spine[i - 1][1], spine[i + 1][0] - spine[i - 1][0]);
        const r = spine[i][2] * 0.66;
        c.moveTo(spine[i][0] - Math.sin(h) * r, spine[i][1] + Math.cos(h) * r);
        c.lineTo(spine[i][0] + Math.sin(h) * r, spine[i][1] - Math.cos(h) * r);
      }
    });
  }
  pen.at(b[0], b[1], 1, (p) => {
    p.box(cloth.base, -0.05, -0.1, 0.1, 0.2, 0.025, 0.026);
    p.line(cloth.pale, 0.018, [0.02, -0.075], [0.02, 0.075]);
  }, turn);
}

/** A trunk that dressed up to the neck */
function shirtTree(pen: Pen, w: Wood, cloth: Cloth, half: number, tall: number, salt: number, { holes = false, stump = false } = {}) {
  const body = (c: Ctx) => {
    c.moveTo(-half * 0.94, -tall);
    c.quadraticCurveTo(-half * 0.98, -tall * 0.5, -half * 1.06, -0.15);
    c.quadraticCurveTo(0, -0.06, half * 1.06, -0.15);
    c.quadraticCurveTo(half * 0.98, -tall * 0.5, half * 0.94, -tall);
    c.closePath();
  };
  // Feet of bark
  pen.form(w.bark, (c) => {
    c.moveTo(-half * 0.9, -0.3);
    c.quadraticCurveTo(-half, -0.04, -half * 1.4, 0.04);
    c.quadraticCurveTo(-half * 0.6, 0.0, -half * 0.4, 0.09);
    c.quadraticCurveTo(0, -0.02, half * 0.4, 0.09);
    c.quadraticCurveTo(half * 0.6, 0.0, half * 1.4, 0.04);
    c.quadraticCurveTo(half, -0.04, half * 0.9, -0.3);
    c.closePath();
  }, 0.03);
  pen.form(cloth.base, body, 0.034);
  pen.clip(body, () => {
    weave(pen, cloth, half * 1.06, -tall, -0.05, 0.045);
    pen.flat(withAlpha(w.line, 0.14), half * 0.5, -tall - 0.1, half, tall + 0.2);
    pen.flat(withAlpha(w.line, 0.14), half * 0.8, -tall - 0.1, half, tall + 0.2);
    pen.flat(withAlpha(w.cream, 0.13), -half * 0.86, -tall - 0.1, half * 0.24, tall + 0.2);
    if (holes) for (const [x, y, r] of [[-0.2, 0.46, 0.1], [0.2, 0.36, 0.12], [-0.2, 0.2, 0.075], [0.27, 0.56, 0.05], [0.2, 0.15, 0.05]]) {
      pen.blob(w.bark, Array.from({ length: 7 }, (_, i) => polar(r * (0.86 + (i % 2) * 0.26), i * 0.898, x * half * 2.6, -tall * y)), 0.03);
      pen.stroke(w.barkDark, 0.016, (c) => {
        c.moveTo(x * half * 2.6 - r * 0.3, -tall * y - r * 0.3);
        c.lineTo(x * half * 2.6 - r * 0.3, -tall * y + r * 0.4);
      });
    }
  });
  // The row of buttons
  pen.box(cloth.base, -0.052, -tall + 0.04, 0.104, tall - 0.145, 0.01, 0.018);
  for (let i = 0; i <= Math.floor((tall - 0.5) / 0.24); i++) button(pen, w, 0, -tall + 0.27 + i * 0.24);
  if (stump) {
    pen.box(w.bark, -half * 0.86, -tall - 0.06, half * 1.72, 0.14, 0, 0.026);
    rings(pen, w, 0, -tall - 0.07, half * 0.86, 0.085);
  } else {
    const neck = (c: Ctx) => {
      c.moveTo(-half * 0.84, -tall + 0.05);
      c.lineTo(-half * 0.74, -tall - 0.4);
      c.lineTo(half * 0.74, -tall - 0.4);
      c.lineTo(half * 0.84, -tall + 0.05);
      c.quadraticCurveTo(0, -tall + 0.14, -half * 0.84, -tall + 0.05);
    };
    pen.form(w.bark, neck, 0.03);
    pen.clip(neck, () => barkOn(pen, w, half * 0.8, -tall - 0.4, -tall, salt));
  }
  collar(pen, cloth, half, -tall + 0.02);
}

function crown(pen: Pen, w: Wood, half: number, y: number, leaf: string, salt: number) {
  const dark = deep(w.look, leaf, 0.2);
  for (const [x, dy, r, tone] of [[-0.5, 0.02, 0.27, dark], [0.52, 0.0, 0.28, dark], [0, -0.26, 0.4, dark], [-0.28, -0.1, 0.32, leaf], [0.3, -0.12, 0.33, leaf]] as const) pen.ball(tone, x * (0.5 + half * 1.4), y + dy, r, r * 0.8, 0, 0.03);
  pen.form(light(w.look, leaf, 0.24), (c) => {
    for (let i = 0; i < 12; i++) {
      const [x, ly] = [-0.52 + ((salt + i * 0.7549) % 1) * 1.04, y - 0.34 + ((salt + i * 0.5698) % 1) * 0.42];
      c.moveTo(x - 0.05, ly);
      c.quadraticCurveTo(x, ly - 0.05, x + 0.06, ly);
      c.quadraticCurveTo(x, ly + 0.035, x - 0.05, ly);
    }
  }, 0);
}

// ── Who lives and works here ─────────

const POSES = {
  axe: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.17, -0.5], [0.2, -0.44]], feet: [[-0.1, 0], [0.1, 0]], face: 0, mood: 'smile' },
  still: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.58], [0.1, -0.56]], feet: [[-0.08, 0], [0.08, 0]], face: 0, mood: 'puff', arms: [1, -1] },
  peek: { hip: [0, -0.46], neck: [0.12, -0.75], hands: [[0.12, -0.5], [0.24, -0.62]], feet: [[-0.09, 0], [0.09, 0]], mood: 'open', nod: 0.14 },
  sit: { hip: [0, -0.12], neck: [0.02, -0.44], hands: [[0.17, -0.3], [0.17, -0.42]], feet: [[0.2, 0.2], [0.26, 0.22]], mood: 'shut' },
  hug: { hip: [-0.02, -0.46], neck: [0.04, -0.77], hands: [[0.28, -0.76], [0.3, -0.62]], feet: [[-0.12, 0], [0.06, 0]], mood: 'shut', nod: 0.1 },
  sew: { hip: [0, -0.5], neck: [0.05, -0.81], hands: [[0.22, -0.78], [0.26, -0.94]], feet: [[0.12, -0.12], [0.05, 0]], nod: -0.06 },
  search: { hip: [0, -0.46], neck: [0.06, -0.77], hands: [[-0.12, -0.5], [0.13, -0.95]], feet: [[-0.15, 0], [0.12, 0]], mood: 'open' },
} satisfies Record<string, Pose>;

interface Place {
  pen: Pen;
  w: Wood;
  cloth: Cloth;
  other: Cloth;
  half: number;
  tall: number;
  leaf: string;
  salt: number;
  here: (n: number) => boolean;
  /** Foresters wear the check of the tree next to them */
  person: (n: number, x: number, y: number, pose: Pose, cloth: Cloth, extra?: Extras, mirror?: boolean) => void;
}

const axe = (w: Wood) => (pen: Pen) => {
  pen.line(w.line, 0.06, [0, -0.3], [0, 0.42]);
  pen.line(w.cut, 0.034, [0, -0.3], [0, 0.42]);
  pen.poly(w.steel, [[-0.03, -0.3], [0.05, -0.31], [0.17, -0.37], [0.19, -0.13], [0.05, -0.2], [-0.03, -0.2]], 0.024);
};

function dressed(at: Place, options: { holes?: boolean; stump?: boolean } = {}, tall = at.tall) {
  shirtTree(at.pen, at.w, at.cloth, at.half, tall, at.salt, options);
  if (!options.stump) crown(at.pen, at.w, at.half, -tall - 0.36, at.leaf, at.salt);
}

function bear(pen: Pen, w: Wood) {
  const far = deep(w.look, w.fur, 0.22);
  const soft = light(w.look, w.fur, 0.42);
  pen.limb(far, [[0.1, -0.62], [0.24, -0.84], [0.3, -1.02]], [0.085, 0.075, 0.06], 0.028);
  for (const [x, tone] of [[0.13, far], [-0.12, w.fur]] as const) {
    pen.limb(tone, [[x, -0.22], [x, -0.05]], [0.13, 0.11], 0.028);
    pen.ball(tone, x + 0.05, -0.03, 0.13, 0.05, 0, 0.024);
  }
  pen.ball(w.fur, 0, -0.42, 0.31, 0.36, 0, 0.032);
  pen.disc(soft, 0.09, -0.4, 0.19, 0.24);
  for (const x of [-0.16, 0.16]) {
    pen.ball(w.fur, x, -1.05, 0.085, 0.085, 0, 0.028);
    pen.disc(soft, x, -1.05, 0.042);
  }
  pen.ball(w.fur, 0.01, -0.87, 0.25, 0.22, 0, 0.032);
  pen.ball(soft, 0.13, -0.8, 0.13, 0.095, 0, 0.022);
  pen.disc(w.line, 0.19, -0.85, 0.045, 0.034);
  for (const x of [0.02, 0.16]) pen.disc(w.line, x, -0.94, 0.02, 0.026);
  // A clothes peg in the mouth
  pen.box(w.gold, 0.16, -0.78, 0.13, 0.04, 0.01, 0.018);
  pen.limb(w.fur, [[-0.12, -0.6], [0.08, -0.72], [0.2, -0.98]], [0.095, 0.08, 0.065], 0.028);
}

function moth(pen: Pen, w: Wood, tone: string, eye: string) {
  for (const m of [-1, 1]) {
    pen.blob(tone, [[m * 0.04, -0.06], [m * 0.3, -0.34], [m * 0.56, -0.3], [m * 0.46, -0.02], [m * 0.2, 0.06]], 0.036);
    pen.blob(light(w.look, tone, 0.2), [[m * 0.04, 0.02], [m * 0.34, 0.03], [m * 0.36, 0.24], [m * 0.14, 0.24]], 0.036);
    pen.ball(w.cream, m * 0.36, -0.17, 0.085, 0.085, 0, 0.022);
    pen.disc(eye, m * 0.36, -0.17, 0.045);
    pen.curve(w.line, 0.026, [[m * 0.04, -0.26], [m * 0.12, -0.42], [m * 0.24, -0.46]]);
  }
  pen.ball(w.cream, 0, 0.04, 0.085, 0.2, 0, 0.032);
  pen.ball(w.cream, 0, -0.2, 0.11, 0.1, 0, 0.032);
  for (const m of [-1, 1]) pen.disc(w.line, m * 0.045, -0.21, 0.02);
  pen.arc(w.line, 0.02, 0, -0.19, 0.045, 0.4, Math.PI - 0.4);
  // The medal
  pen.poly(w.red, [[-0.05, -0.08], [0.05, -0.08], [0, 0.06]], 0.018);
  pen.ball(w.gold, 0, 0.09, 0.06, 0.06, 0, 0.022);
}

function owl(pen: Pen, w: Wood) {
  pen.box(w.fur, -0.12, -0.22, 0.24, 0.32, [0.11, 0.11, 0, 0], 0.028);
  for (const m of [-1, 1]) {
    pen.poly(w.fur, [[m * 0.12, -0.13], [m * 0.13, -0.3], [m * 0.03, -0.21]], 0.026);
    pen.ball(w.cream, m * 0.058, -0.1, 0.056, 0.056, 0, 0.02);
    pen.disc(w.line, m * 0.05, -0.1, 0.028);
  }
  pen.poly(w.gold, [[-0.025, -0.07], [0.025, -0.07], [0, -0.01]], 0.016);
}

type Grove = (at: Place) => void;

const GROVES: readonly Grove[] = [
  (at) => {
    // Can you see anybody?
    dressed(at);
    sleeve(at.pen, at.w, at.cloth, [[-at.half * 0.8, -at.tall + 0.24], [-at.half - 0.16, -at.tall + 0.34], [-at.half - 0.28, -at.tall + 0.14]], at.leaf);
    at.person(0, -0.02, 0.12, POSES.axe, at.cloth, { held: [null, axe(at.w)] });
  },
  (at) => {
    // Somebody lives in the pocket
    dressed(at);
    const { pen, w, cloth, half, tall } = at;
    sleeve(pen, w, cloth, [[half * 0.8, -tall + 0.24], [half + 0.2, -tall + 0.28], [half + 0.24, -tall + 0.54]], at.leaf);
    pen.at(half * 0.5, -tall * 0.6, 1, (p) => {
      owl(p, w);
      p.poly(cloth.base, [[-0.16, 0], [0.16, 0], [0.16, 0.22], [0, 0.29], [-0.16, 0.22]], 0.028);
      p.line(cloth.pale, 0.028, [-0.15, 0.04], [0.15, 0.04]);
    });
    at.person(0, -half - 0.12, 0.12, { ...POSES.search, nod: -0.3 }, cloth);
  },
  (at) => {
    // Behind you!
    const { pen, w, cloth, half, tall } = at;
    at.person(0, half + 0.02, 0.0, POSES.peek, cloth);
    at.person(1, -half - 0.02, 0.0, POSES.peek, cloth, {}, true);
    dressed(at);
    for (const m of [-1, 1]) sleeve(pen, w, cloth, [[m * half * 0.8, -tall + 0.24], [m * (half + 0.18), -tall + 0.24], [m * (half + 0.28), -tall + 0.02]], at.leaf);
  },
  (at) => {
    // The youngest one has a collar already
    const { pen, w, cloth, other } = at;
    dressed(at, { stump: true }, 0.62);
    pen.poly(w.red, [[-0.05, -0.52], [0.05, -0.52], [0.075, -0.24], [0, -0.16], [-0.075, -0.24]], 0.026);
    at.person(0, -0.04, -0.66, POSES.sit, cloth, { held: [null, (p) => {
      p.box(w.cut, -0.02, -0.06, 0.15, 0.04, 0.01, 0.018);
      p.box(w.leaves[0], -0.02, -0.02, 0.15, 0.025, 0, 0.012);
      p.box(w.cut, -0.02, 0.005, 0.15, 0.04, 0.01, 0.018);
    }] });
    at.person(1, 0.62, 0.12, POSES.search, other, {}, true);
  },
  (at) => {
    // Monday
    const { pen, w, cloth, other, half, tall } = at;
    pen.at(0.3, 0, 1, (p) => dressed({ ...at, pen: p }));
    const cord: Dot[] = [[0.3 - half, -tall + 0.26], [-0.36, -1.0], [-1.0, -1.14]];
    pen.curve(w.line, 0.026, cord);
    pen.at(-0.52, -1.02, 1, (p) => {
      const shirt = (c: Ctx) => {
        for (const [x, y] of [[-0.18, 0], [0.18, 0], [0.34, 0.2], [0.24, 0.29], [0.17, 0.22], [0.18, 0.54], [-0.18, 0.54], [-0.17, 0.22], [-0.24, 0.29], [-0.34, 0.2]]) c.lineTo(x, y);
        c.closePath();
      };
      p.form(other.base, shirt, 0.03);
      p.clip(shirt, () => weave(p, other, 0.4, 0, 0.56, 0.015, 0.7));
      p.poly(w.line, [[-0.07, 0], [0.07, 0], [0, 0.09]], 0);
      for (const x of [-0.13, 0.13]) p.box(w.gold, x - 0.02, -0.06, 0.04, 0.12, 0.01, 0.018);
    }, 0.05);
    if (at.here(0)) pen.at(-0.98, 0.14, 0.86, (p) => bear(p, w));
    at.person(1, 0.3, 0.12, POSES.still, cloth);
  },
  (at) => {
    // The winner
    dressed(at, { holes: true });
    const { pen, w, cloth, half, tall } = at;
    pen.at(0.02, -tall * 0.74, 0.66, (p) => moth(p, w, light(w.look, w.fur, 0.35), cloth.a), 0.1);
    at.person(0, half + 0.18, 0.12, { ...POSES.search, mood: 'open', nod: -0.24 }, cloth, {}, true);
  },
  (at) => {
    // One button is always missing
    dressed(at);
    const { pen, w, cloth, half, tall } = at;
    for (const x of [-half - 0.24, -half - 0.02]) {
      pen.line(w.line, 0.06, [x - 0.06, 0.14], [x + 0.14, -tall + 0.1]);
      pen.line(w.cut, 0.036, [x - 0.06, 0.14], [x + 0.14, -tall + 0.1]);
    }
    for (let i = 1; i < 6; i++) pen.line(w.cut, 0.034, [-half - 0.3 + i * 0.033, 0.14 - (i / 6) * tall], [-half - 0.08 + i * 0.033, 0.14 - (i / 6) * tall]);
    at.person(0, -half - 0.06, -0.38, POSES.sew, cloth, { held: [(p) => button(p, w, 0.05, 0, 0.06), (p) => {
      p.line(w.steel, 0.02, [0, 0], [0.12, -0.06]);
      p.curve(w.red, 0.016, [[0, 0], [-0.08, 0.1], [0.02, 0.16], [0.05, 0.2]]);
    }] });
  },
  (at) => {
    // Good trees need it
    const { pen, w, cloth, half, tall } = at;
    dressed(at);
    for (const m of [-1, 1]) sleeve(pen, w, cloth, [[m * half * 0.8, -tall + 0.24], [m * (half + 0.18), -tall + 0.4], [m * (half + 0.3), -tall + 0.2]], at.leaf);
    at.person(0, -half - 0.1, 0.12, POSES.hug, cloth);
  },
];

// scheme-mode: semantic — bg tints the ground, foregrounds for flannel, bark and leaves
export const lumberjackShirtForest: PatternGenerator = {
  name: 'lumberjack-shirt-forest',
  displayName: 'Lumberjack Shirt Forest',
  description:
    'A forest in checked flannel. The trunks are buttoned up to the neck and even a stump has a collar. Lumberjacks in the same check can hardly be found, an owl lives in a pocket, a bear hangs out the washing, and one moth has won a medal.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shirtSize = getParam(options, paramDefs, 'shirtSize');
    const checks = getParam(options, paramDefs, 'checks');
    const foresters = getParam(options, paramDefs, 'foresters');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.255, 75);
    const [slideX, slideY, first, firstSett, firstGround, settStep, ...shuffle] = rolls(forkRand(rand), 6 + GROVES.length);
    const placeAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);
    const order = GROVES.map((_, i) => i).sort((a, b) => shuffle[a] - shuffle[b]);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.026);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.56, 1.9];
    const tone = (level: number) => toned(look, look.brights[0], level);
    const wash = (hue: number, level: number, plain: number) => (single ? tone(plain) : near(look, hue, level));
    const cream = lerpColor(pale, bg, night ? 0 : 0.02);
    const wood: Wood = {
      look, cream,
      line: lerpColor(ink, night ? bg : pale, 0.04),
      bark: wash(26, 0.46, 0.46),
      barkDark: wash(22, 0.3, 0.28),
      cut: wash(40, 0.76, 0.8),
      gold: wash(46, 0.76, 0.82),
      red: wash(4, 0.5, 0.4),
      steel: lerpColor(ink, pale, 0.74),
      fur: wash(24, 0.34, 0.26),
      leaves: [wash(140, 0.42, 0.38), wash(100, 0.48, 0.46), wash(165, 0.38, 0.32)],
    };
    const dyes = single ? [tone(0.44), tone(0.62), tone(0.8)] : look.brights.map((color) => toned(look, color, 0.52));
    const grounds = [0, 1].map((i) => {
      if (night) return lerpColor(single ? tone(0.26 + i * 0.07) : near(look, [215, 160][i], 0.28), bg, 0.35);
      return lerpColor(single ? tone(0.74) : near(look, [205, 140][i], 0.78), pale, 0.55 + i * 0.05);
    });
    const step = [1, 2, 3, 4, 5][Math.floor(settStep * 5)];

    const offY = (slideY - 0.5) * 0.7 + 0.72;
    for (let row = Math.floor((-halfY - offY - 0.6) / down); row <= Math.ceil((halfY - offY + 2.3) / down); row++) {
      const y = offY + row * down;
      const offX = (slideX + (wrap(row, 2) ? 0.5 : 0)) * across;
      const [from, to] = [Math.floor((-halfX - offX - 1.6) / across), Math.ceil((halfX - offX + 1.6) / across)];
      const ground = grounds[wrap(row + Math.floor(firstGround * 2), 2)];
      const edge = (x: number) => y - 0.3 + Math.sin(x * 1.2 + row * 2.1) * 0.08;
      pen.form(ground, (c) => {
        c.moveTo(-halfX - 0.3, y + down + 0.4);
        for (let i = Math.floor((-halfX - 0.3) / 0.16); i * 0.16 <= halfX + 0.4; i++) c.lineTo(i * 0.16, edge(i * 0.16));
        c.lineTo(halfX + 0.5, y + down + 0.4);
        c.closePath();
      }, 0.024, wood.line);
      // Fern, chips and a little snow
      for (let col = from; col <= to; col++) {
        const luck = rolls(placeAt(row, col, 1), 10);
        const x = offX + (col + 0.5) * across;
        const [fx, fy] = [x + (luck[0] - 0.5) * 0.3, y + 0.12 + luck[1] * 0.12];
        const green = wood.leaves[Math.floor(luck[2] * 3)];
        pen.stroke(lerpColor(green, ground, 0.25), 0.028, (c) => {
          for (const m of [-1.1, -0.6, 0, 0.6, 1.1]) {
            c.moveTo(fx, fy);
            c.quadraticCurveTo(fx + m * 0.08, fy - 0.2, fx + m * 0.22, fy - 0.24 + Math.abs(m) * 0.08);
          }
        });
        for (let i = 0; i < 5; i++) {
          const [cx, cy] = [x + (((luck[3] + i * 0.618) % 1) - 0.5) * across, y + 0.16 + ((luck[4] + i * 0.38) % 1) * 0.3];
          pen.at(cx, cy, 1, (p) => p.box(i % 2 ? wood.cut : cream, -0.045, -0.016, 0.09, 0.034, 0.008, 0.014), luck[5] * 3 + i);
        }
      }

      const plots = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const luck = rolls(placeAt(row, col, 2), 14);
        const flannel = (shift: number): Cloth => {
          const start = wrap(Math.floor(luck[0] * dyes.length) + shift, dyes.length);
          const base = dyes[start];
          const others = dyes.map((_, k) => dyes[wrap(start + 1 + k, dyes.length)]);
          const a = distinct(base, [...others, wood.gold, cream], 95);
          return {
            base, a,
            b: distinct(base, [...others.slice(2), wood.gold, cream], 90),
            dark: lerpColor(ink, base, 0.12), pale: cream,
            sett: SETTS[wrap(col * step + row * 3 + shift * 4 + Math.floor(firstSett * SETTS.length), SETTS.length)],
            scale: checks,
          };
        };
        return { col, luck, x: offX + col * across + (luck[1] - 0.5) * 0.1, cloth: flannel(0), other: flannel(1), leaf: wood.leaves[Math.floor(luck[2] * 3)] };
      });
      const kindOf = (col: number) => order[wrap(col + row * 3 + Math.floor(first * GROVES.length), GROVES.length)];
      for (const { col, luck, x, cloth, other, leaf } of plots) {
        const people = guestAt(row, col);
        const guests = [0, 1].map(() => ({ own: forkRand(people), age: rolls(people, 3) }));
        const kind = kindOf(col);
        const mirror = luck[3] < 0.5;
        const half = (0.31 + luck[4] * 0.06) * shirtSize;
        const tall = (1.2 + luck[5] * 0.12) * (0.5 + shirtSize * 0.5);
        const here = (n: number) => luck[6 + n] < foresters;
        pen.at(x, y, 1, (p) => {
          p.disc(withAlpha(wood.line, 0.16), kind === 4 ? 0.3 : 0, 0.07, half * 1.7, 0.1);
          GROVES[kind]({
            pen: p, w: wood, cloth, other, half, tall, leaf, salt: luck[9], here,
            person: (n, px, py, pose, own, extra = {}, turned = false) => {
              if (!here(n)) return;
              const { own: roll, age } = guests[n];
              const wear = wearOf(look, roll, own.base);
              Object.assign(wear, { top: own.base, cloth: 0, sleeve: 0.95, legs: 'trousers', low: age[0] < 0.5 ? wood.line : distinct(own.base, [near(look, 215, 0.36), wood.barkDark, cream], 70), hat: age[1] < 0.5 ? 'bobble' : age[1] < 0.7 ? 'cap' : 'none', hatColor: distinct(own.base, [own.a, cream, wood.gold], 70) });
              if (age[2] < 0.45) wear.style = 6;
              p.at(px, py, 0.8, (q) => drawPerson(q, wear, pose, {
                ...extra,
                // The same flannel, and braces
                chest: (r) => {
                  const torso = (c: Ctx) => c.roundRect(-0.085, 0.02, 0.17, 0.29, [0.05, 0.05, 0.02, 0.02]);
                  r.clip(torso, () => weave(r, own, 0.12, 0, 0.32, 0.01, 0.42));
                  for (const m of [-1, 1]) r.line(wear.low, 0.022, [m * 0.05, 0.03], [m * 0.045, 0.31]);
                },
              }), 0, turned, 0.03);
            },
          });
        }, 0, mirror);
      }
    }
    ctx.restore();
  },
};
