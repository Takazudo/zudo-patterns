import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lockerSize', label: 'Locker Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'contents', label: 'Contents', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'swimmers', label: 'Swimmers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

/** A colour that is only changed when it is darker or brighter than this range */
function within(look: Look, color: string, low: number, high: number): string {
  const span = Math.log(lightness(look.pale) / lightness(look.ink));
  if (span < 0.05) return color;
  const now = Math.log(lightness(color) / lightness(look.ink)) / span;
  return now < low ? toned(look, color, low) : now > high ? toned(look, color, high) : color;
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
  /** Draws the arms alone, for hands that lie on something in front of the body */
  armsOnly?: boolean;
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
  else if (style === 1) pen.blob(hair, front ? [[0, -1.15], [1.05, -0.7], [1.2, 0.5], [1.05, 1.5], [0.66, 1.3], [0.5, 0.5], [-0.5, 0.5], [-0.66, 1.3], [-1.05, 1.5], [-1.2, 0.5], [-1.05, -0.7]] : [[-0.1, -1.12], [-1.05, -0.7], [-1.35, 0.3], [-1.3, 1.4], [-0.55, 1.45], [0, 0.8]]);
  else if (style === 7) pen.blob(hair, front ? [[0, -1.15], [1.1, -0.6], [1.15, 0.6], [0.7, 0.95], [0.45, 0.5], [-0.45, 0.5], [-0.7, 0.95], [-1.15, 0.6], [-1.1, -0.6]] : [[-0.1, -1.12], [-1.1, -0.6], [-1.22, 0.5], [-0.7, 0.95], [0, 0.7]]);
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

/** A hand that points along x: open with four fingers, or closed round something */
function drawHand(pen: Pen, skin: string, x: number, y: number, r: number, turn: number, thumbUp: boolean, closed = false) {
  pen.at(x, y, r, (p) => {
    const s = thumbUp ? -1 : 1;
    if (p.pixel < 3.4) {
      p.ball(skin, 0.3, 0, 1.15, 0.9);
      return;
    }
    if (closed) {
      p.ball(skin, 0.35, 0, 1.12, 1.05);
      p.limb(skin, [[-0.1, s * 0.7], [0.75, s * 0.85]], [0.34, 0.3]);
      for (const k of [-0.42, 0, 0.42]) p.line(deep(p.look, skin, 0.5), 0.12, [0.75, k - s * 0.12], [1.4, k - s * 0.12]);
      return;
    }
    p.limb(skin, [[0, s * 0.5], [0.55, s * 1.15], [1.0, s * 1.3]], [0.4, 0.3, 0.24]);
    for (const k of [0, 1, 2, 3]) p.limb(skin, [[0.4, -0.58 + k * 0.39], [k === 0 || k === 3 ? 1.55 : 1.9, -0.74 + k * 0.49]], [0.27, 0.22]);
    p.disc(skin, 0.28, 0, 0.98, 0.84);
  }, turn, false, 0.17);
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
    const outward = ([1, -1] as const).map((bend) => elbow(start, hands[i], 0.168, 0.162, bend)).sort((a, b) => side * (b[0] - a[0]))[0];
    const joint = front && !pose.arms ? outward : elbow(start, hands[i], 0.168, 0.162, arms[i]);
    const tone = i || front ? top : deep(look, top, 0.16);
    pen.limb(skin, [start, joint, hands[i]], [0.036 * thin, 0.03 * thin, 0.022 * thin]);
    if (sleeve > 0) pen.limb(tone, sleeve > 0.6 ? [start, joint, between(joint, hands[i], sleeve * 0.82)] : [start, between(start, joint, sleeve * 1.7)], [0.046 * thin, 0.038 * thin, 0.034 * thin]);
    const held = extra.held?.[i];
    drawHand(pen, skin, hands[i][0], hands[i][1], 0.029 * (wear.child ? 1.1 : 1), Math.atan2(hands[i][1] - joint[1], hands[i][0] - joint[0]), side * (front ? 1 : way) > 0, held !== undefined && held !== null);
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

  if (extra.armsOnly) {
    arm(0);
    arm(1);
    return;
  }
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

interface Pool {
  look: Look;
  paint: (k: number) => string;
  cream: string;
  wood: string;
  metal: string;
  sea: string;
}

// ── What is in the lockers. The opening goes from -1 to 1 across and from -1.1 to 1.1 down. ─────────

type Inside = (pen: Pen, pool: Pool) => void;
const wave = (pen: Pen, color: string, y: number, phase: number) => pen.form(color, (c) => {
  c.moveTo(-1.3, 1.4);
  c.lineTo(-1.3, y);
  for (let i = 0; i < 5; i++) c.quadraticCurveTo(-1.05 + i * 0.55 + phase, y - 0.26, -0.78 + i * 0.55 + phase, y);
  c.lineTo(1.6, 1.4);
  c.closePath();
}, 0.03);
const fish = (pen: Pen, x: number, y: number, r: number, color: string, left = false) => pen.at(x, y, r, (p) => {
  p.poly(color, [[-0.6, 0], [-1.3, -0.55], [-1.3, 0.55]]);
  p.ball(color, 0, 0, 0.9, 0.58);
  p.disc(p.look.pale, 0.42, -0.12, 0.17);
  p.disc(p.look.ink, 0.46, -0.12, 0.09);
  p.arc(light(p.look, color, 0.5), 0.1, -0.1, 0, 0.36, -1, 1);
}, 0, left, pen.rim / r);
const hanger = (pen: Pen, metal: string) => {
  pen.line(metal, 0.09, [-1, -0.94], [1, -0.94]);
  pen.line(metal, 0.06, [0, -0.94], [0, -0.78], [-0.42, -0.6]);
  pen.line(metal, 0.06, [0, -0.78], [0.42, -0.6]);
};
const INSIDES: readonly Inside[] = [
  (pen, { look, cream, metal, paint }) => { // A tail suit
    hanger(pen, metal);
    const black = lerpColor(look.ink, look.pale, 0.16);
    pen.poly(cream, [[-0.3, -0.64], [0.3, -0.64], [0.24, 0.2], [-0.24, 0.2]]);
    for (const s of [-1, 1]) {
      pen.limb(black, [[s * 0.5, -0.5], [s * 0.66, 0.16]], [0.14, 0.11]);
      pen.poly(black, [[s * 0.2, -0.68], [s * 0.6, -0.56], [s * 0.42, 0.18], [s * 0.36, 1.0], [s * 0.12, 0.3], [s * 0.05, 0.02]]);
      pen.poly(paint(1), [[0, -0.54], [s * 0.18, -0.64], [s * 0.18, -0.44]]);
    }
    for (const y of [-0.3, -0.1]) pen.disc(look.ink, 0, y, 0.035);
  },
  (pen, { look, sea, metal, paint }) => { // A fish tank
    pen.box(metal, -0.9, 0.86, 1.8, 0.14);
    pen.box(sea, -0.84, -0.5, 1.68, 1.36, 0.06);
    pen.flat(near(look, 42, 0.78), -0.81, 0.62, 1.62, 0.21);
    for (const [x, h] of [[-0.6, 0.5], [0.62, 0.7], [0.44, 0.4]]) pen.limb(near(look, 130, 0.42), [[x, 0.7], [x + 0.08, 0.7 - h * 0.5], [x, 0.7 - h]], [0.06, 0.06, 0.02], 0.03);
    fish(pen, 0.1, -0.1, 0.32, paint(1));
    fish(pen, -0.3, 0.36, 0.22, paint(2), true);
    for (const [x, y] of [[0.5, -0.32], [0.58, -0.7], [0.44, -0.86]]) pen.stroke(look.pale, 0.05, (c) => c.arc(x, y, 0.07, 0, TAU));
  },
  (pen, { look, sea, paint, cream }) => { // The open sea
    pen.flat(lerpColor(near(look, 28, 0.7), look.pale, 0.5), -1.3, -1.4, 2.6, 2.8);
    pen.disc(near(look, 40, 0.8), 0.44, -0.46, 0.3);
    wave(pen, light(look, sea, 0.35), 0.1, 0);
    pen.poly(paint(1), [[-0.7, 0.16], [0.26, 0.16], [0.1, 0.42], [-0.54, 0.42]]);
    pen.line(look.ink, 0.06, [-0.2, 0.16], [-0.2, -0.74]);
    pen.poly(cream, [[-0.14, -0.72], [0.36, 0.06], [-0.14, 0.06]]);
    wave(pen, sea, 0.46, 0.14);
    wave(pen, deep(look, sea, 0.25), 0.82, -0.1);
  },
  (pen, { look, paint, cream }) => { // Somebody lives here
    pen.flat(paint(2), -1.3, 0.72, 2.6, 0.7);
    const arm = near(look, 330, 0.55);
    for (const [k, x] of [-0.7, -0.28, 0.24, 0.68].entries()) pen.limb(arm, [[x * 0.5, 0.3], [x, 0.62], [x * 1.3, k % 2 ? 0.3 : 0.86]], [0.2, 0.15, 0.06]);
    pen.limb(arm, [[0.3, 0.2], [0.78, -0.1], [0.7, -0.56]], [0.18, 0.14, 0.07]);
    pen.blob(arm, [[0, -0.76], [0.5, -0.5], [0.46, 0.24], [0, 0.44], [-0.46, 0.24], [-0.5, -0.5]]);
    for (const s of [-1, 1]) {
      pen.ball(look.pale, s * 0.2, -0.16, 0.16);
      pen.disc(look.ink, s * 0.2 + 0.03, -0.14, 0.08);
    }
    pen.arc(look.ink, 0.06, 0, 0.1, 0.14, 0.3, Math.PI - 0.3);
    pen.poly(cream, [[-0.3, -0.74], [0.3, -0.74], [0.2, -1.04], [-0.2, -1.04]]);
  },
  (pen, { look, cream, paint }) => { // Winter
    pen.flat(near(look, 205, 0.55), -1.3, -1.4, 2.6, 2.8);
    pen.ball(cream, 0, 1.0, 1.2, 0.4);
    pen.ball(cream, 0, 0.44, 0.48);
    pen.ball(cream, 0, -0.3, 0.34);
    for (const s of [-1, 1]) pen.disc(look.ink, s * 0.12, -0.38, 0.045);
    pen.poly(near(look, 25, 0.6), [[0, -0.32], [0.4, -0.24], [0, -0.18]]);
    pen.limb(paint(1), [[-0.32, -0.04], [0, 0.04], [0.32, -0.04]], [0.08, 0.09, 0.08]);
    pen.box(look.ink, -0.24, -0.92, 0.48, 0.34);
    pen.box(look.ink, -0.4, -0.64, 0.8, 0.09);
    for (const [x, y] of [[-0.7, -0.8], [0.66, -0.66], [-0.62, 0], [0.74, 0.14], [0.4, -0.96]]) pen.disc(look.pale, x, y, 0.06);
  },
  (pen, { look, paint }) => { // Ducks, up to the roof
    const yellow = near(look, 50, 0.8);
    for (const [i, [x, y]] of ([[-0.6, 0.7], [0.06, 0.74], [0.7, 0.68], [-0.32, 0.12], [0.36, 0.14], [0.04, -0.46]] as const).entries()) pen.at(x, y, 1, (p) => {
      p.blob(i === 4 ? paint(1) : yellow, [[-0.36, -0.02], [-0.46, -0.2], [-0.1, -0.12], [0.2, -0.08], [0.34, 0.1], [0.1, 0.26], [-0.24, 0.22]]);
      p.ball(i === 4 ? paint(1) : yellow, 0.16, -0.2, 0.2);
      p.poly(near(look, 20, 0.56), [[0.32, -0.24], [0.52, -0.16], [0.32, -0.1]]);
      p.disc(look.ink, 0.2, -0.25, 0.035);
    }, 0, i % 2 === 1);
  },
  (pen, { look, wood, paint, cream }) => { // A jungle has grown
    pen.flat(near(look, 140, 0.3), -1.3, -1.4, 2.6, 2.8);
    for (const [x, y, a, s] of [[-0.9, 0.9, 0.5, 1], [0.9, 0.8, -0.6, 1], [-0.9, -0.5, 1.2, 0.8], [0.9, -0.6, -1.3, 0.8]]) pen.at(x, y, s, (p) => {
      p.blob(near(look, 125, 0.5), [[0, 0], [-0.32, -0.5], [0, -1.1], [0.32, -0.5]]);
      p.line(near(look, 95, 0.7), 0.04, [0, 0], [0, -0.9]);
    }, a);
    pen.at(0, 0.36, 1, (p) => { // A parrot
      p.limb(paint(1), [[0, 0.1], [0.06, 0.66]], [0.14, 0.05]);
      p.blob(paint(0), [[0, -0.62], [0.3, -0.42], [0.3, 0.12], [0, 0.36], [-0.28, 0.1], [-0.28, -0.42]]);
      p.blob(paint(2), [[0.3, -0.3], [0.36, 0.14], [0.12, 0.3], [0.1, -0.16]]);
      p.ball(cream, -0.08, -0.4, 0.12);
      p.disc(look.ink, -0.08, -0.4, 0.06);
      p.poly(near(look, 42, 0.7), [[-0.24, -0.46], [-0.46, -0.26], [-0.22, -0.24]]);
    });
    pen.line(wood, 0.09, [-1.1, 0.68], [1.1, 0.62]);
  },
  (pen, { look, paint, cream }) => { // The cat sleeps on the towels
    for (const [i, y] of [0.84, 0.6, 0.36].entries()) {
      pen.box(paint(i), -0.86, y, 1.72, 0.24, 0.1);
      pen.line(cream, 0.05, [-0.76, y + 0.12], [0.76, y + 0.12]);
    }
    const fur = near(look, 30, 0.6);
    pen.blob(fur, [[-0.74, 0.32], [-0.66, -0.12], [-0.1, -0.34], [0.5, -0.12], [0.62, 0.3], [0, 0.4]]);
    pen.limb(fur, [[0.56, 0.24], [0.2, 0.36], [-0.3, 0.32]], [0.1, 0.11, 0.07]);
    for (const s of [-1, 1]) pen.poly(fur, [[-0.42 + s * 0.28, -0.1], [-0.42 + s * 0.27, -0.48], [-0.42 + s * 0.02, -0.28]]);
    pen.ball(fur, -0.42, 0, 0.34, 0.28);
    for (const s of [-1, 1]) pen.arc(look.ink, 0.05, -0.42 + s * 0.14, -0.03, 0.08, 0.2, Math.PI - 0.2);
    pen.disc(near(look, 350, 0.6), -0.42, 0.09, 0.045, 0.035);
  },
  (pen, { look, paint, metal, cream }) => { // Trousers for a giant
    hanger(pen, metal);
    pen.poly(paint(1), [[-0.72, -0.6], [0.72, -0.6], [0.86, 1.3], [0.12, 1.3], [0, 0.0], [-0.12, 1.3], [-0.86, 1.3]]);
    for (const x of [-0.56, -0.3, 0.3, 0.56]) pen.line(light(look, paint(1), 0.45), 0.06, [x, -0.5], [x * 1.2, 1.2]);
    pen.box(cream, -0.74, -0.68, 1.48, 0.18, 0.04);
  },
  (pen, { look, paint, cream, wood }) => { // A very small sauna
    for (const y of [-0.8, -0.3, 0.2]) pen.line(deep(look, wood, 0.4), 0.04, [-1, y], [1, y]);
    pen.box(light(look, wood, 0.35), -1, 0.62, 2, 0.16);
    const skin = look.skins[1];
    pen.limb(skin, [[-0.1, 0.5], [0.26, 0.5], [0.3, 0.9]], [0.14, 0.12, 0.09]);
    pen.blob(paint(2), [[-0.4, 0.62], [-0.36, 0], [0, -0.12], [0.3, 0.04], [0.32, 0.62]]);
    pen.ball(skin, -0.04, -0.34, 0.28);
    pen.blob(cream, [[-0.36, -0.4], [-0.26, -0.72], [0.12, -0.76], [0.28, -0.46], [0, -0.52]]);
    for (const s of [-1, 1]) pen.arc(look.ink, 0.045, -0.04 + s * 0.11, -0.34, 0.06, 0.2, Math.PI - 0.2);
    pen.arc(look.ink, 0.045, -0.04, -0.24, 0.08, 0.3, Math.PI - 0.3);
    for (const x of [-0.7, 0.62]) pen.curve(withAlpha(cream, 0.8), 0.08, [[x, 0.4], [x + 0.12, 0.1], [x - 0.08, -0.24], [x + 0.06, -0.6]]);
  },
  (pen, { look, paint, cream }) => { // Moon and rocket
    pen.flat(lerpColor(look.ink, near(look, 250, 0.3), 0.4), -1.3, -1.4, 2.6, 2.8);
    for (const [x, y] of [[-0.6, -0.8], [0.7, -0.2], [-0.7, 0.1], [0.3, -0.9], [0.6, 0.5]]) pen.disc(cream, x, y, 0.045);
    pen.ball(near(look, 48, 0.86), 0.2, 1.3, 0.9, 0.7);
    pen.at(-0.02, -0.04, 1, (p) => {
      for (const s of [-1, 1]) p.poly(paint(1), [[s * 0.18, 0.1], [s * 0.46, 0.5], [s * 0.18, 0.4]]);
      p.limb(near(look, 30, 0.66), [[0, 0.42], [0, 0.76]], [0.12, 0.02]);
      p.blob(cream, [[0, -0.76], [0.26, -0.26], [0.22, 0.42], [-0.22, 0.42], [-0.26, -0.26]]);
      p.ball(near(look, 205, 0.55), 0, -0.14, 0.12);
    }, 0.3);
  },
  (pen, { look, paint, cream, metal }) => { // A wardrobe of wigs and hats
    pen.box(metal, -1, 0.16, 2, 0.09);
    for (const [i, x] of [-0.46, 0.46].entries()) {
      pen.ball(cream, x, -0.12, 0.24, 0.28);
      pen.blob([look.hairs[look.hairs.length - 1], paint(1)][i], [[x - 0.4, 0.06], [x - 0.36, -0.46], [x, -0.62], [x + 0.36, -0.46], [x + 0.4, 0.06], [x + 0.2, -0.2], [x - 0.2, -0.2]]);
    }
    pen.ball(paint(2), 0, 0.92, 0.8, 0.14);
    pen.blob(paint(2), [[-0.4, 0.88], [-0.34, 0.46], [0.34, 0.46], [0.4, 0.88]]);
    pen.flat(cream, -0.4, 0.74, 0.8, 0.1);
  },
];

/** Openings for the air in a closed door */
function vents(pen: Pen, kind: number, color: string) {
  if (kind === 0) for (const y of [-0.74, -0.58, -0.42, 0.56, 0.72]) pen.flat(color, -0.52, y, 1.04, 0.075, 0.03);
  else if (kind === 1) for (let i = 0; i < 9; i++) pen.disc(color, -0.36 + (i % 3) * 0.36, -0.76 + Math.floor(i / 3) * 0.26, 0.075);
  else if (kind === 2) for (const y of [-0.66, -0.4, -0.14]) pen.line(color, 0.08, [-0.54, y], [-0.27, y - 0.16], [0, y], [0.27, y - 0.16], [0.54, y]);
  else if (kind === 3) {
    pen.disc(color, -0.06, -0.52, 0.42, 0.22);
    pen.facet(color, [0.24, -0.52], [0.62, -0.78], [0.62, -0.26]);
    pen.disc(pen.look.pale, -0.28, -0.57, 0.05);
  } else if (kind === 4) for (const x of [-0.42, -0.14, 0.14, 0.42]) pen.flat(color, x - 0.05, -0.84, 0.1, 0.62, 0.05);
  else if (kind === 5) for (const y of [-0.68, -0.44]) pen.curve(color, 0.09, [[-0.56, y], [-0.36, y - 0.12], [-0.14, y], [0.08, y + 0.12], [0.3, y], [0.54, y - 0.12]]);
  else for (let i = 0; i < 4; i++) {
    const [x, y] = [-0.2 + (i % 2) * 0.4, -0.7 + Math.floor(i / 2) * 0.4];
    pen.facet(color, [x, y - 0.17], [x + 0.17, y], [x, y + 0.17], [x - 0.17, y]);
  }
}

// ── Those who wait. Each scene is about eight tenths wide and stands on y = 0. ─────────

interface Hall extends Pool {
  pen: Pen;
  person: (x: number, k: number, pose: Pose, extra?: Extras & { dress?: Partial<Wear>; size?: number; towel?: boolean }) => void;
}
const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.46], [0.15, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 };
const towelRoll = (color: string, stripe: string) => (p: Pen) => {
  p.box(color, -0.05, -0.07, 0.24, 0.13, 0.06);
  p.arc(stripe, 0.018, 0.13, -0.005, 0.034, 0, 5);
};
const duckRing = (hall: Hall, y: number, front: boolean) => {
  const { pen, look } = hall;
  const yellow = near(look, 50, 0.78);
  if (!front) {
    pen.ball(deep(look, yellow, 0.2), 0, y - 0.03, 0.22, 0.09);
    return;
  }
  pen.limb(yellow, [[-0.21, y - 0.02], [-0.12, y + 0.045], [0, y + 0.06], [0.12, y + 0.045], [0.21, y - 0.02]], [0.045, 0.055, 0.058, 0.055, 0.045]);
  pen.limb(yellow, [[0.2, y], [0.26, y - 0.12]], [0.05, 0.045]);
  pen.ball(yellow, 0.27, y - 0.17, 0.07);
  pen.poly(near(look, 20, 0.56), [[0.32, y - 0.19], [0.41, y - 0.16], [0.32, y - 0.13]]);
  pen.disc(look.ink, 0.285, y - 0.185, 0.013);
};
const SCENES: readonly ((hall: Hall) => void)[] = [
  ({ pen, look, person, cream, metal, paint }) => { // A tail suit instead of trunks
    person(-0.16, 0, { ...STAND, hands: [[-0.16, -0.46], [0.24, -0.74]], face: 1, mood: 'open' }, { dress: { build: 1.4, style: 6, legs: 'shorts' } });
    pen.at(0.22, -0.74, 0.25, (p) => {
      p.line(metal, 0.08, [0, 0], [-0.42, 0.24]);
      p.line(metal, 0.08, [0, 0], [0.42, 0.24]);
      const black = lerpColor(look.ink, look.pale, 0.16);
      p.poly(cream, [[-0.3, 0.2], [0.3, 0.2], [0.24, 1.04], [-0.24, 1.04]]);
      for (const s of [-1, 1]) {
        p.limb(black, [[s * 0.5, 0.34], [s * 0.66, 1.0]], [0.14, 0.11]);
        p.poly(black, [[s * 0.2, 0.16], [s * 0.6, 0.28], [s * 0.42, 1.02], [s * 0.36, 1.86], [s * 0.12, 1.14], [s * 0.05, 0.86]]);
        p.poly(paint(1), [[0, 0.32], [s * 0.2, 0.2], [s * 0.2, 0.44]]);
      }
    }, 0, false, 0.07);
  },
  ({ pen, look, person, sea, paint }) => { // Her bag has turned into a fish tank
    person(0, 0, { ...STAND, hands: [[-0.19, -0.42], [0.19, -0.42]], mood: 'laugh' }, { dress: { child: true }, size: 0.8 });
    pen.at(0, -0.36, 1, (p) => {
      p.box(withAlpha(sea, 0.92), -0.17, -0.14, 0.34, 0.25, 0.02);
      p.flat(near(look, 42, 0.78), -0.16, 0.06, 0.32, 0.04);
      fish(p, 0.03, -0.02, 0.07, paint(1));
      p.line(look.pale, 0.016, [-0.13, -0.09], [-0.13, 0.03]);
    });
  },
  ({ pen, look, cream, metal, person }) => { // The goose has the key
    person(0.26, 0, { ...STAND, hands: [[-0.2, -0.62], [0.13, -0.44]], face: -1, mood: 'smile' }, { towel: true });
    pen.at(-0.26, 0, 0.52, (p) => {
      const orange = near(look, 28, 0.62);
      for (const x of [-0.1, 0.14]) p.limb(orange, [[x, -0.24], [x, -0.02], [x + 0.13, 0]], [0.03, 0.03, 0.035]);
      p.blob(cream, [[-0.62, -0.62], [-0.3, -0.62], [0.1, -0.6], [0.36, -0.42], [0.2, -0.18], [-0.24, -0.18]]);
      p.limb(cream, [[0.2, -0.44], [0.36, -0.72], [0.28, -1.04], [0.34, -1.2]], [0.17, 0.1, 0.085, 0.1]);
      p.ball(cream, 0.37, -1.22, 0.13, 0.115);
      p.poly(orange, [[0.47, -1.28], [0.7, -1.2], [0.47, -1.14]]);
      p.disc(look.ink, 0.4, -1.26, 0.022);
      p.blob(lerpColor(cream, look.ink, 0.12), [[-0.44, -0.54], [0, -0.5], [0.12, -0.36], [-0.2, -0.26]]);
      p.line(metal, 0.03, [0.62, -1.2], [0.62, -1.04]);
      p.stroke(near(look, 46, 0.68), 0.045, (c) => c.arc(0.62, -0.97, 0.055, 0, TAU));
      p.line(near(look, 46, 0.68), 0.045, [0.62, -0.91], [0.62, -0.7], [0.69, -0.7]);
    }, 0, false, 0.035);
  },
  ({ pen, look, person, paint, cream }) => { // Very small in very large trousers
    person(0, 0, { ...STAND, hands: [[-0.3, -0.62], [0.3, -0.62]], mood: 'puff' }, { dress: { child: true }, size: 0.62 });
    pen.at(0, 0, 1, (p) => {
      p.poly(paint(1), [[-0.24, -0.4], [0.24, -0.4], [0.34, 0.02], [0.03, 0.02], [0, -0.14], [-0.03, 0.02], [-0.34, 0.02]]);
      for (const s of [-1, 1]) for (const x of [0.1, 0.19]) p.line(light(look, paint(1), 0.5), 0.018, [s * x, -0.36], [s * x * 1.35, 0]);
      p.box(cream, -0.25, -0.43, 0.5, 0.06, 0.015);
    });
    person(0, 0, { ...STAND, hands: [[-0.3, -0.64], [0.3, -0.64]] }, { dress: { child: true }, size: 0.62, armsOnly: true });
  },
  (hall) => { // With a duck
    duckRing(hall, -0.36, false);
    hall.person(0, 0, { ...STAND, hands: [[-0.24, -0.5], [0.22, -0.56]], mood: 'laugh' }, { dress: { child: true, legs: 'shorts' }, size: 0.76 });
    duckRing(hall, -0.36, true);
  },
  ({ person, paint, cream }) => { // Good manners: after you
    person(-0.3, 0, { hip: [-0.04, -0.46], neck: [0.1, -0.71], hands: [[0.02, -0.4], [0.18, -0.44]], feet: [[-0.06, 0], [0.02, 0]], face: 1, mood: 'shut' }, { dress: { build: 0.9 }, towel: true });
    person(0.3, 1, { hip: [0.04, -0.46], neck: [-0.1, -0.71], hands: [[-0.02, -0.4], [-0.18, -0.44]], feet: [[0.06, 0], [-0.02, 0]], face: -1, mood: 'shut' }, { dress: { build: 1.35 }, held: [towelRoll(paint(2), cream), null] });
  },
  ({ pen, person, paint, look }) => { // Flippers on the wrong feet
    person(0, 0, { ...STAND, hands: [[-0.26, -0.98], [0.15, -0.48]], feet: [[-0.09, 0], [0.09, 0]], mood: 'smile' }, {
      dress: { build: 1.2 },
      head: (p) => {
        p.box(paint(2), -0.74, -0.28, 1.48, 0.62, 0.26);
        p.flat(lerpColor(look.pale, near(look, 205, 0.7), 0.35), -0.58, -0.16, 1.16, 0.38, 0.16);
        for (const s of [-1, 1]) p.disc(look.ink, s * 0.3, 0.02, 0.08, 0.11);
      },
    });
    for (const s of [-1, 1]) pen.poly(paint(1), [[s * 0.04, -0.03], [s * 0.12, -0.04], [s * 0.34, 0.05], [s * 0.06, 0.07]]);
  },
  ({ pen, person, paint, cream }) => { // Whose are these socks for a doll
    person(0, 0, { ...STAND, hands: [[-0.17, -0.78], [0.17, -0.78]], mood: 'open' }, { dress: { build: 1.3 }, towel: true });
    pen.curve(cream, 0.012, [[-0.17, -0.8], [0, -0.76], [0.17, -0.8]]);
    for (const x of [-0.08, 0.06]) pen.limb(paint(0), [[x, -0.77], [x, -0.7], [x + 0.03, -0.68]], [0.02, 0.02, 0.018]);
  },
  ({ pen, person, wood, look, paint }) => { // Asleep on the bench
    for (const x of [-0.32, 0.32]) pen.box(wood, x - 0.025, -0.24, 0.05, 0.26);
    pen.box(light(look, wood, 0.3), -0.44, -0.3, 0.88, 0.07, 0.02);
    person(-0.14, 0, { hip: [0, -0.4], neck: [-0.03, -0.72], hands: [[0.1, -0.42], [0.14, -0.4]], feet: [[0.2, -0.02], [0.24, 0]], legs: [-1, -1], face: 1, nod: 0.3, mood: 'sleep' }, { towel: true });
    pen.box(paint(1), 0.16, -0.42, 0.24, 0.12, 0.05);
  },
  ({ pen, look, person, sea }) => { // The snorkel brings its own water
    person(0, 0, { ...STAND, hands: [[-0.13, -0.44], [0.22, -0.8]], face: 1, mood: 'puff' }, {
      held: [null, (p) => {
        p.stroke(near(look, 25, 0.6), 0.035, (c) => {
          c.moveTo(-0.08, 0.06);
          c.quadraticCurveTo(0.04, 0.08, 0.04, -0.04);
          c.lineTo(0.04, -0.3);
        });
        for (const [x, y] of [[0.0, -0.4], [0.09, -0.42], [0.15, -0.33]]) p.limb(sea, [[0.04, -0.32], [x, y]], [0.008, 0.022]);
      }],
    });
    pen.disc(withAlpha(sea, 0.6), 0.2, 0.03, 0.13, 0.03);
  },
  ({ person, cream, paint }) => { // Three generations, one towel
    person(-0.2, 0, { ...STAND, hands: [[-0.14, -0.44], [0.12, -0.5]], mood: 'smile' }, { dress: { build: 1.25 }, towel: true, held: [towelRoll(cream, paint(1)), null] });
    person(0.17, 1, { ...STAND, hands: [[-0.2, -0.62], [0.16, -0.5]], mood: 'laugh' }, { dress: { child: true }, size: 0.58 });
  },
];

// scheme-mode: semantic — foregrounds for the doors, tints of the ground for tiles, pale tones for towels
export const swimmingLockerMixups: PatternGenerator = {
  name: 'swimming-locker-mixups',
  displayName: 'Swimming Locker Mixups',
  description:
    'The lockers at the pool have mixed everything up: a man finds a tail suit, a girl a fish tank, a goose has the key, one door opens to the sea, and all wait with wet feet and good manners.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const doorSize = getParam(options, paramDefs, 'lockerSize');
    const contents = getParam(options, paramDefs, 'contents');
    const crowd = getParam(options, paramDefs, 'swimmers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3, 70);
    const [slideX, slideY, firstInside, firstScene, firstHue] = rolls(forkRand(rand), 5);
    const doorAt = forkPlaces(rand);
    const slotAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const goods = brights.map((color) => within(look, color, night ? 0.4 : 0.4, night ? 0.7 : 0.7));
    const doors = [...goods, ...(single ? [] : [toned(look, goods[0], night ? 0.3 : 0.8)])];
    const cream = lerpColor(pale, near(look, 44, 0.9), single ? 0 : 0.08);
    const wood = lerpColor(near(look, 28, 0.44), ink, 0.08);
    const metal = lerpColor(ink, pale, 0.66);
    const sea = near(look, 195, 0.55);
    const tile = toned(look, near(look, 190, 0.7), night ? 0.2 : 0.86);
    const water = toned(look, near(look, 200, 0.6), night ? 0.42 : 0.7);

    // Two storeys of lockers, a plinth and the floor
    const tall = 0.64;
    const wide = 0.56 * doorSize;
    const [bank, plinth, floor] = [tall * 2, 0.07, 0.44];
    const down = bank + plinth + floor + 0.09;
    const offY = -down * 0.92 + (slideY - 0.5) * 0.5;
    const gap = 0.82;

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY; row++) {
      const top = row * down + offY;
      const base = top + bank + plinth;
      const shift = slideX * wide + row * 0.23;
      // Floor with tiles in rows, and a drain
      pen.flat(tile, -halfX, base, halfX * 2, floor + 0.01);
      const other = night ? light(look, tile, 0.1) : deep(look, tile, 0.12);
      for (let j = 0; j < 3; j++) {
        const [y0, y1] = [[0, 0.11], [0.11, 0.25], [0.25, floor]][j];
        for (let i = Math.floor(-halfX / 0.22) - 3; i * 0.22 < halfX + 0.7; i++) if (wrap(i + j, 2)) {
          const skew = (x: number, y: number): Dot => [x * (1 + y * 0.18), base + y];
          pen.facet(other, skew(i * 0.22, y0), skew((i + 1) * 0.22, y0), skew((i + 1) * 0.22, y1), skew(i * 0.22, y1));
        }
      }
      pen.flat(withAlpha(ink, 0.16), -halfX, base, halfX * 2, 0.05);
      pen.flat(deep(look, metal, 0.35), -halfX, top - 0.09, halfX * 2, 0.09);
      pen.flat(light(look, metal, 0.45), -halfX, top - 0.09, halfX * 2, 0.03);
      pen.flat(deep(look, metal, 0.6), -halfX, top, halfX * 2, bank + plinth);

      const [from, to] = [Math.floor((-halfX - shift) / wide) - 1, Math.ceil((halfX - shift) / wide)];
      const swung: (() => void)[] = [];
      for (let tier = 0; tier < 2; tier++) for (let i = from; i <= to; i++) {
        const [here, vent, tone] = rolls(doorAt(row * 2 + tier, i), 3);
        const [x, y] = [shift + (i + 0.5) * wide, top + (tier + 0.5) * tall];
        const code = wrap(i * 2 + tier * 3 + row * 5 + Math.floor(tone * 1.6) + Math.floor(firstHue * 9), doors.length);
        const color = doors[code];
        const paint = (k: number) => goods[wrap(code + k, goods.length)];
        const pool: Pool = { look, paint, cream, wood, metal, sea };
        // Two open doors never stand side by side
        const inside = wrap(Math.floor(i / 2) * 5 + tier * 6 + row * 3 + Math.floor(firstInside * INSIDES.length), INSIDES.length);
        const open = wrap(i + tier, 2) === 0 && here < contents * (tier ? 0.6 : 0.88);
        pen.at(x, y, 1, (p) => {
          const [w, h] = [wide / 2 - 0.018, tall / 2 - 0.018];
          if (!open) {
            p.box(color, -w, -h, w * 2, h * 2, 0.03);
            p.flat(light(look, color, 0.3), -w + 0.02, -h + 0.015, w * 2 - 0.04, 0.018, 0.008);
            p.ctx.save();
            p.ctx.scale(w * 0.92, h * 0.92);
            vents(new Pen(ctx, look, unit * w, 0), Math.floor(vent * 7), deep(look, color, 0.42));
            p.ctx.restore();
            p.box(cream, w - 0.09, 0.03, 0.045, 0.09, 0.015, 0.012);
            p.disc(ink, w - 0.0675, 0.06, 0.012);
            return;
          }
          const dark = lerpColor(ink, color, night ? 0.28 : 0.3);
          p.box(dark, -w, -h, w * 2, h * 2, 0.02);
          p.clip((c) => c.rect(-w, -h, w * 2, h * 2), () => {
            const s = Math.min(w, h / 1.1) * 0.96;
            p.at(0, 0, s, (q) => INSIDES[inside](q, pool), 0, false, 0.014 / s);
            p.flat(withAlpha(ink, 0.22), -w, -h, w * 2, 0.045);
          });
          swung.push(() => pen.at(x, y, 1, (q) => {
            q.poly(deep(look, color, 0.12), [[-w, -h], [-w - 0.17, -h + 0.045], [-w - 0.17, h + 0.045], [-w, h]]);
            for (const k of [0.13, 0.2, 0.27]) q.line(deep(look, color, 0.5), 0.02, [-w - 0.035, -h + k], [-w - 0.135, -h + k + 0.028]);
            q.disc(cream, -w - 0.14, 0.09, 0.016, 0.026);
          }));
          // The sea comes out
          if (inside === 2) swung.push(() => pen.at(x, y, 1, (q) => {
            q.limb(sea, [[0.02, h - 0.06], [0.05, h + 0.06], [0.03, tier ? h + plinth + 0.05 : h + 0.3]], [w * 0.5, 0.07, 0.035]);
            q.line(light(look, sea, 0.6), 0.016, [0.0, h - 0.02], [0.03, h + 0.12]);
          }));
        });
      }
      for (const draw of swung) draw();

      // Puddles and wet feet
      const start = Math.floor((-halfX - shift) / gap) - 1;
      const slots = Array.from({ length: Math.ceil((halfX * 2) / gap) + 3 }, (_, i) => start + i);
      for (const i of slots) {
        const [here, , wet] = rolls(slotAt(row, i), 3);
        const x = shift + i * gap;
        if (here > crowd) {
          // Only prints are left
          for (let k = 0; k < 4; k++) pen.at(x - 0.22 + k * 0.14, base + 0.24 + (k % 2) * 0.07, 1, (p) => {
            p.disc(water, 0, 0, 0.032, 0.017);
            for (const t of [-0.012, 0.004, 0.018]) p.disc(water, 0.042, t, 0.008);
          });
          continue;
        }
        pen.blob(water, [[-0.3, 0.27], [-0.1, 0.24], [0.2, 0.25], [0.34, 0.29], [0.16, 0.34], [-0.16, 0.345]].map(([a, b], k): Dot => [x + a * (0.9 + wet * 0.3) + (k % 2) * wet * 0.03, base + b]), 0);
        pen.line(withAlpha(pale, 0.8), 0.014, [x - 0.14, base + 0.315], [x + 0.02, base + 0.32]);
      }
      for (const i of slots) {
        const [here, flipped] = rolls(slotAt(row, i), 2);
        if (here > crowd) continue;
        const paint = (k: number) => goods[wrap(i * 3 + row + k, goods.length)];
        pen.at(shift + i * gap, base + 0.27 + (wrap(i, 2) ? 0.03 : 0), 1, (p) => {
          const scene = SCENES[wrap(i * 4 + row * 3 + Math.floor(firstScene * SCENES.length), SCENES.length)];
          scene({
            pen: p,
            look,
            paint,
            cream,
            wood,
            metal,
            sea,
            person: (x, k, pose, { dress, size = 0.92, towel, ...extra } = {}) => {
              const behind = tile;
              const wear = wearOf(look, wearAt(row, i, k), behind, goods);
              const suit = distinct(wear.skin, [paint(k + 1), wear.top, ink], 85);
              // Everyone wears a suit with short legs, or a towel round the hips, and no shoes
              const swimmer: Wear = {
                ...wear,
                top: suit,
                low: towel ? cream : suit,
                trim: distinct(suit, [cream, paint(k + 2), ink], 80),
                cloth: [1, 2, 3, 1, 4][wear.cloth],
                legs: towel ? 'skirt' : 'shorts',
                sleeve: 0.45,
                shoe: wear.skin,
                hat: wear.style === 6 ? 'none' : 'helmet',
                hatColor: distinct(wear.skin, [paint(k + 3), cream, ink], 80),
                ...dress,
              };
              if (swimmer.style === 6) swimmer.hat = 'none';
              if (swimmer.child && swimmer.style === 6) swimmer.style = 7;
              p.at(x, 0, size, (q) => drawPerson(q, swimmer, pose, extra), 0, false, 0.018);
            },
          });
        }, 0, flipped < 0.5);
      }
    }
    ctx.restore();
  },
};
