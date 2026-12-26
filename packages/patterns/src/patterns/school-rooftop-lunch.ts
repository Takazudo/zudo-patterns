import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'groupSize', label: 'Group Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lunch', label: 'Lunch', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'skyline', label: 'Skyline', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

/** Dots on a slanted grid. `full` gives their size from 0 to 0.7, and they never sit closer than some pixels. */
function screenTone(pen: Pen, color: string, [x0, y0, x1, y1]: Area, full: (x: number, y: number) => number, gap = 0.02) {
  const { ctx } = pen;
  const step = Math.max(gap, 4.4 / pen.pixel);
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let j = Math.floor(y0 / step); j * step <= y1; j++) for (let i = Math.floor(x0 / step); i * step <= x1; i++) {
    const [x, y] = [(i + (j % 2 ? 0.5 : 0)) * step, j * step];
    const r = Math.min(0.66, full(x, y)) * step;
    if (r < step * 0.1) continue;
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  }
  ctx.fill();
}

// ── Roofs are seen at a slant: what lies further back moves up and to the right ─────────

const SLANT = 0.5;
const RISE = 0.62;
const slant = (u: number, v: number): Dot => [u + v * SLANT, -v * RISE];
const WIDE = 3.3;
const DEEP = 1.36;

/** Draws on the floor; y points to the viewer */
function onFloor(pen: Pen, x: number, y: number, size: number, draw: (pen: Pen) => void) {
  pen.at(x, y, size, (p) => {
    p.ctx.transform(1, 0, -SLANT, RISE, 0, 0);
    draw(p);
  }, 0, false, 0.016 / size);
}

interface Roof {
  pen: Pen;
  look: Look;
  paint: (k: number) => string;
  cream: string;
  metal: string;
  wood: string;
  busy: (share: number) => boolean;
  person: (x: number, y: number, k: number, pose: Pose, extra?: Extras & { dress?: Partial<Wear> }) => void;
}

// ── Lunch ─────────

const TREE = (p: Pen, x: number, y: number, r: number) => {
  const green = near(p.look, 125, 0.42);
  p.line(near(p.look, 90, 0.68), r * 0.6, [x, y], [x, y - r]);
  for (const [dx, dy] of [[-0.6, -1.2], [0.6, -1.2], [0, -1.7]]) p.ball(green, x + dx * r, y + dy * r, r * 0.72, undefined, 0, 0.012);
};
function octopus(pen: Pen, x: number, y: number, r: number, wave = 0) {
  pen.at(x, y, r, (p) => {
    const red = near(p.look, 8, 0.5);
    for (const [k, a] of [-0.75, -0.3, 0.2, 0.7].entries()) p.limb(red, [[a * 0.7, -0.5], [a * 1.3, -0.1], [a * 1.7 + (k % 2 ? 0.2 : -0.1), k % 2 ? 0.05 : -0.2]], [0.24, 0.2, 0.12]);
    p.blob(red, [[-0.62, -0.4], [-0.66, -1.2], [0, -1.7], [0.66, -1.2], [0.62, -0.4], [0, -0.28]]);
    p.disc(light(p.look, red, 0.4), -0.28, -1.3, 0.13, 0.2, 0.5);
    for (const s of [-1, 1]) p.disc(p.look.ink, 0.12 + s * 0.24, -0.92, 0.1, 0.13);
    p.arc(p.look.ink, 0.1, 0.12, -0.72, 0.13, 0.2, 2.9);
  }, wave, false, 0.13);
}
/** A box that is a small garden */
function lunchBox({ pen, look, paint, cream, busy }: Roof, x: number, y: number, size: number, kind: number) {
  const color = paint(kind + 1);
  pen.poly(deep(look, color, 0.3), [[x - 0.17 * size, y + 0.06 * size], [x + 0.17 * size, y + 0.06 * size], [x + 0.17 * size, y + 0.1 * size], [x - 0.17 * size, y + 0.1 * size]]);
  onFloor(pen, x, y, size, (p) => {
    p.box(color, -0.2, -0.13, 0.4, 0.25, 0.04);
    p.flat(kind % 2 ? cream : near(look, 100, 0.72), -0.175, -0.105, 0.35, 0.2, 0.025);
    p.flat(color, -0.008, -0.11, 0.016, 0.21);
    if (kind % 3 === 0) {
      p.flat(cream, -0.17, -0.1, 0.155, 0.19, 0.02);
      p.disc(near(look, 5, 0.45), -0.092, -0.005, 0.03);
    } else if (kind % 3 === 1) for (let i = 0; i < 4; i++) p.ball(near(look, 47, 0.8), -0.13 + (i % 2) * 0.075, -0.055 + Math.floor(i / 2) * 0.09, 0.034, 0.038, 0, 0.012);
    else {
      p.flat(cream, -0.17, -0.1, 0.155, 0.19, 0.02);
      for (const k of [0, 1, 2]) p.flat(look.ink, -0.165 + k * 0.055, -0.1, 0.022, 0.19);
    }
    for (const [i, [bx, by]] of ([[0.05, 0.05], [0.13, 0.05], [0.05, -0.05]] as const).entries()) if (busy(0.2 + i * 0.2)) p.ball([near(look, 5, 0.5), near(look, 28, 0.6), near(look, 47, 0.8)][(i + kind) % 3], bx, by, 0.03, undefined, 0, 0.012);
  });
  if (busy(0.3)) TREE(pen, x + 0.13 * size, y - 0.01 * size, 0.045 * size);
  if (busy(0.6)) TREE(pen, x + 0.06 * size, y - 0.02 * size, 0.036 * size);
  if (busy(0.5) && kind % 3 !== 1) {
    // A flower grows in the rice
    pen.line(near(look, 120, 0.45), 0.012, [x - 0.12 * size, y], [x - 0.11 * size, y - 0.1 * size]);
    for (let i = 0; i < 5; i++) pen.disc(near(look, 345, 0.66), ...polar(0.022, i * 1.257, x - 0.11 * size, y - 0.11 * size), 0.015);
    pen.disc(near(look, 47, 0.85), x - 0.11 * size, y - 0.11 * size, 0.012);
  }
}
function riceBall(pen: Pen, x: number, y: number, r: number, turn = 0) {
  pen.at(x, y, r, (p) => {
    p.blob(lerpColor(p.look.pale, p.look.ink, 0.02), [[0, -1], [0.55, -0.5], [1, 0.45], [0.7, 0.8], [-0.7, 0.8], [-1, 0.45], [-0.55, -0.5]]);
    p.box(p.look.ink, -0.36, 0.1, 0.72, 0.68, 0.06, 0);
  }, turn, false, 0.016 / r);
}
function bottle(pen: Pen, x: number, y: number, color: string) {
  pen.box(color, x - 0.032, y - 0.15, 0.064, 0.15, 0.015);
  pen.box(pen.look.pale, x - 0.026, y - 0.185, 0.052, 0.04, 0.008);
}
function cloth(roof: Roof, x: number, y: number, w: number, d: number, k: number) {
  const color = roof.paint(k);
  onFloor(roof.pen, x, y, 1, (p) => {
    p.box(color, -w / 2, -d / 2, w, d, 0.02);
    const mark = light(roof.look, color, 0.45);
    if (k % 2) for (let i = 1; i < 6; i++) p.flat(mark, -w / 2 + (i * w) / 6 - 0.02, -d / 2, 0.04, d);
    else for (let j = 0; j < 5; j++) for (let i = 0; i < 7; i++) if ((i + j) % 2) p.flat(mark, -w / 2 + (i * w) / 7, -d / 2 + (j * d) / 5, w / 7, d / 5);
    p.box(withAlpha(color, 0), -w / 2, -d / 2, w, d, 0.02);
  });
}
const sticks = (food?: (p: Pen) => void) => (p: Pen) => {
  for (const s of [0, 0.02]) p.line(near(p.look, 28, 0.42), 0.012, [-0.03, 0.03 + s], [0.15, -0.09 + s * 0.4]);
  food?.(p);
};
const eggRoll = (p: Pen, x: number, y: number) => {
  const yolk = near(p.look, 47, 0.8);
  p.ball(yolk, x, y, 0.05, 0.04, -0.4);
  p.arc(deep(p.look, yolk, 0.4), 0.01, x, y, 0.02, 0, 5);
};
function gull(pen: Pen, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    const { look } = p;
    const white = lerpColor(look.pale, look.ink, 0.02);
    const grey = lerpColor(look.pale, look.ink, 0.34);
    p.poly(grey, [[0.02, -0.06], [0.34, -0.52], [0.62, -0.72], [0.4, -0.3], [0.26, 0]]);
    p.blob(white, [[-0.4, -0.12], [-0.28, -0.22], [0.08, -0.12], [0.46, 0.02], [0.62, 0.14], [0.3, 0.16], [-0.12, 0.12], [-0.34, 0.02]]);
    p.poly(grey, [[-0.12, -0.08], [-0.3, -0.58], [-0.62, -0.86], [-0.08, -0.56], [0.2, -0.02]]);
    p.facet(look.ink, [-0.62, -0.86], [-0.42, -0.72], [-0.44, -0.62]);
    p.poly(near(look, 38, 0.7), [[-0.38, -0.13], [-0.6, -0.04], [-0.38, -0.03]]);
    p.disc(look.ink, -0.3, -0.12, 0.028);
    eggRoll(p, -0.6, 0);
  }, 0.1, false, 0.05);
}
function cat(pen: Pen, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    const fur = near(p.look, 32, 0.6);
    p.limb(fur, [[0.2, -0.06], [0.5, -0.05], [0.6, -0.3]], [0.07, 0.07, 0.04]);
    p.blob(fur, [[-0.02, -0.66], [0.18, -0.5], [0.32, -0.12], [0.24, 0], [-0.24, 0], [-0.26, -0.2], [-0.2, -0.5]]);
    for (const s of [-1, 1]) p.poly(fur, [[-0.05 + s * 0.24, -0.76], [-0.05 + s * 0.22, -1.08], [-0.05 + s * 0.02, -0.94]]);
    p.ball(fur, -0.05, -0.76, 0.26, 0.22);
    for (const s of [-1, 1]) p.disc(p.look.ink, -0.07 + s * 0.11, -0.78, 0.035, 0.045);
    p.arc(p.look.ink, 0.03, -0.07, -0.69, 0.05, 0.2, 2.9);
  }, 0, false, 0.05);
}

// ── Groups ─────────

const CROSS: Pose = { hip: [0, -0.09], neck: [0, -0.42], hands: [[-0.1, -0.2], [0.16, -0.34]], feet: [[-0.06, 0], [0.06, 0]], legs: [1, -1], face: 0 };
const KNEEL: Pose = { hip: [-0.06, -0.12], neck: [0.02, -0.45], hands: [[0.18, -0.2], [0.24, -0.34]], feet: [[-0.16, -0.01], [-0.13, 0]], legs: [-1, -1], face: 1 };
const KNEES_UP: Pose = { hip: [-0.02, -0.07], neck: [-0.03, -0.4], hands: [[0.2, -0.24], [0.23, -0.2]], feet: [[0.28, -0.01], [0.32, 0]], legs: [-1, -1], face: 1 };
const flip = (pose: Pose): Pose => ({
  ...pose,
  hip: [-pose.hip[0], pose.hip[1]],
  neck: [-pose.neck[0], pose.neck[1]],
  hands: [[-pose.hands[0][0], pose.hands[0][1]], [-pose.hands[1][0], pose.hands[1][1]]],
  feet: [[-pose.feet[0][0], pose.feet[0][1]], [-pose.feet[1][0], pose.feet[1][1]]],
  legs: pose.legs && [-pose.legs[0], -pose.legs[1]],
  arms: pose.arms && [-pose.arms[0], -pose.arms[1]],
  nod: -(pose.nod ?? 0),
  face: pose.face === 1 ? -1 : pose.face === -1 ? 1 : 0,
});

/** Each group stands around its own origin and is about one unit wide */
const GROUPS: readonly ((roof: Roof) => void)[] = [
  (roof) => { // Neither of the two dares to sit closer
    const { pen, look, person } = roof;
    cloth(roof, 0, 0.02, 1.15, 0.42, 1);
    person(-0.44, 0.04, 0, { ...flip(KNEES_UP), mood: 'puff', nod: 0.05 });
    person(0.44, 0.04, 1, { ...KNEES_UP, mood: 'puff', nod: 0.05 });
    lunchBox(roof, -0.14, 0.1, 0.8, 0);
    lunchBox(roof, 0.19, 0.1, 0.8, 1);
    const red = near(look, 350, 0.56);
    for (const [x, y, r] of [[0, -0.36, 0.055], [0.07, -0.52, 0.036]]) pen.form(red, (c) => {
      c.moveTo(x, y + r);
      c.bezierCurveTo(x - r * 1.9, y - r * 0.3, x - r * 0.8, y - r * 1.5, x, y - r * 0.5);
      c.bezierCurveTo(x + r * 0.8, y - r * 1.5, x + r * 1.9, y - r * 0.3, x, y + r);
    });
  },
  (roof) => { // The octopus runs away
    const { pen, look, person } = roof;
    cloth(roof, -0.1, 0.02, 1.0, 0.46, 2);
    person(-0.36, -0.08, 0, { ...CROSS, hands: [[-0.26, -0.5], [0.24, -0.52]], mood: 'open' }, { held: [null, sticks()] });
    person(0.1, -0.12, 1, { ...CROSS, hands: [[-0.12, -0.2], [0.14, -0.2]], mood: 'laugh' });
    lunchBox(roof, -0.32, 0.12, 1.05, 2);
    lunchBox(roof, 0.06, 0.1, 0.85, 0);
    for (const [x, y] of [[0.32, 0.13], [0.43, 0.08], [0.53, 0.14]]) pen.line(look.ink, 0.014, [x, y], [x + 0.05, y - 0.02]);
    octopus(pen, 0.7, 0.1, 0.125, 0.2);
  },
  (roof) => { // The gull and the egg roll
    const { pen, person, busy } = roof;
    person(-0.02, 0.05, 0, { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[-0.2, -0.86], [0.24, -1.06]], feet: [[-0.14, -0.02], [0.13, 0]], face: 1, mood: 'open', nod: -0.15 }, { held: [null, sticks()] });
    gull(pen, 0.6, -0.74, 0.42);
    person(-0.46, 0.1, 1, { ...CROSS, hands: [[-0.13, -0.17], [0.1, -0.18]], mood: 'laugh' });
    lunchBox(roof, 0.34, 0.12, 0.95, 1);
    if (busy(0.5)) bottle(pen, 0.62, 0.14, roof.paint(3));
  },
  (roof) => { // Asleep with a book on the face
    const { pen, look, paint, person, cream } = roof;
    cloth(roof, 0, 0.03, 1.1, 0.34, 3);
    person(-0.06, 0.02, 0, { hip: [0.02, -0.07], neck: [-0.33, -0.08], hands: [[-0.1, -0.16], [-0.06, -0.15]], feet: [[0.32, -0.05], [0.44, -0.03]], legs: [-1, -1], face: 0, mood: 'sleep' });
    pen.at(-0.48, -0.09, 1, (p) => {
      p.poly(paint(0), [[-0.13, 0.0], [0, -0.1], [0.13, 0], [0.13, 0.05], [0, -0.05], [-0.13, 0.05]]);
      p.line(cream, 0.014, [-0.12, 0.052], [0, -0.045], [0.12, 0.052]);
    }, -0.12);
    // A sparrow uses the chance
    pen.at(-0.06, -0.24, 0.09, (p) => {
      const brown = lerpColor(near(look, 28, 0.42), look.ink, 0.1);
      p.poly(brown, [[-0.6, -0.4], [-1.4, -0.7], [-0.7, 0]]);
      p.ball(brown, 0, -0.4, 0.8, 0.62);
      p.disc(cream, 0.3, -0.2, 0.45, 0.35);
      p.disc(look.ink, 0.45, -0.6, 0.12);
      p.poly(near(look, 38, 0.7), [[0.76, -0.62], [1.15, -0.45], [0.74, -0.32]]);
    }, 0, false, 0.16);
    for (const [k, r] of [0.018, 0.027, 0.04].entries()) pen.ball(cream, -0.5 + k * 0.07, -0.28 - k * 0.1, r * 1.2, r);
    lunchBox(roof, 0.32, 0.18, 0.8, 1);
  },
  (roof) => { // The big garden for four
    const { person, busy, pen, paint } = roof;
    cloth(roof, 0, 0.0, 1.25, 0.62, 0);
    person(-0.24, -0.2, 0, { ...CROSS, mood: 'smile' }, { held: [null, sticks((p) => eggRoll(p, 0.16, -0.1))] });
    person(0.26, -0.2, 1, { ...CROSS, hands: [[-0.17, -0.34], [0.12, -0.2]], mood: 'laugh' }, { held: [sticks((p) => octopus(p, 0.16, -0.04, 0.05)), null] });
    lunchBox(roof, 0, 0.0, 1.3, 0);
    if (busy(0.35)) lunchBox(roof, -0.2, 0.14, 0.75, 1);
    if (busy(0.55)) lunchBox(roof, 0.2, 0.14, 0.75, 2);
    person(-0.58, 0.12, 2, { ...KNEEL, mood: 'shut' });
    person(0.6, 0.12, 3, { ...flip(KNEEL), mood: 'smile' });
    if (busy(0.7)) bottle(pen, -0.02, 0.24, paint(3));
  },
  (roof) => { // Songs with rice
    const { pen, look, person, wood } = roof;
    person(-0.26, 0.02, 0, { ...CROSS, hands: [[-0.1, -0.24], [0.27, -0.33]], mood: 'laugh', nod: -0.08 }, {
      chest: (p) => p.at(0.03, 0.2, 1, (g) => {
        g.box(wood, 0.02, -0.018, 0.34, 0.036, 0.01);
        g.blob(near(look, 30, 0.58), [[-0.17, 0], [-0.12, -0.1], [-0.02, -0.07], [0.06, -0.085], [0.11, 0], [0.06, 0.085], [-0.02, 0.07], [-0.12, 0.1]]);
        g.disc(look.ink, 0.01, 0, 0.034);
      }, -0.24),
    });
    person(0.36, 0.06, 1, { ...flip(KNEEL), hands: [[-0.14, -0.42], [-0.1, -0.41]], mood: 'puff' });
    riceBall(pen, 0.17, -0.42, 0.13, 0.1);
    for (const [x, y] of [[0.02, -0.66], [0.13, -0.8], [-0.62, -0.62]]) {
      pen.disc(look.ink, x, y, 0.028, 0.021, -0.3);
      pen.line(look.ink, 0.013, [x + 0.025, y], [x + 0.025, y - 0.1], [x + 0.065, y - 0.075]);
    }
    lunchBox(roof, 0.12, 0.16, 0.85, 2);
  },
  (roof) => { // A cat has not eaten for minutes
    const { pen, person, busy, paint } = roof;
    person(-0.3, 0.04, 0, { ...KNEEL, hands: [[0.16, -0.22], [0.28, -0.28]], mood: 'smile' }, { held: [null, sticks((p) => p.poly(near(p.look, 12, 0.6), [[0.12, -0.11], [0.2, -0.16], [0.21, -0.07]]))] });
    cat(pen, 0.26, 0.08, 0.27);
    if (busy(0.35)) cat(pen, 0.56, 0.0, 0.22);
    lunchBox(roof, -0.02, 0.15, 0.85, 1);
    if (busy(0.6)) bottle(pen, -0.6, 0.12, paint(2));
  },
  (roof) => { // The paper plane carries a wish
    const { pen, look, person } = roof;
    person(-0.3, 0.05, 0, { hip: [0, -0.46], neck: [0.04, -0.78], hands: [[-0.17, -0.5], [0.25, -1.0]], feet: [[-0.16, -0.02], [0.15, 0]], face: 1, mood: 'laugh' });
    person(0.36, 0.1, 1, { ...CROSS, hands: [[-0.14, -0.3], [0.14, -0.3]], mood: 'puff' });
    riceBall(pen, 0.36, -0.2, 0.1);
    pen.stroke(look.ink, 0.012, (c) => {
      c.setLineDash([0.04, 0.05]);
      c.moveTo(-0.02, -0.94);
      c.bezierCurveTo(0.14, -0.7, 0.3, -0.76, 0.24, -0.94);
      c.bezierCurveTo(0.18, -1.08, 0.38, -1.02, 0.52, -0.94);
    });
    pen.ctx.setLineDash([]);
    pen.poly(look.pale, [[0.5, -1.0], [0.82, -0.9], [0.56, -0.84], [0.6, -0.9]]);
    lunchBox(roof, 0.0, 0.14, 0.9, 0);
  },
  (roof) => { // The rice ball of the year
    const { pen, look, person } = roof;
    person(-0.38, 0.0, 0, { ...KNEEL, hands: [[0.16, -0.36], [0.2, -0.24]], mood: 'laugh' });
    person(0.42, 0.0, 1, { ...flip(KNEEL), hands: [[-0.16, -0.36], [-0.2, -0.24]], mood: 'open' });
    riceBall(pen, 0.02, -0.18, 0.27);
    for (const s of [-1, 1]) pen.disc(look.ink, 0.02 + s * 0.08, -0.24, 0.016);
    pen.arc(look.ink, 0.013, 0.02, -0.225, 0.03, 0.2, 2.9);
    lunchBox(roof, -0.24, 0.17, 0.7, 2);
  },
  (roof) => { // One brings it for the other
    const { pen, person, busy, paint } = roof;
    person(-0.34, 0.06, 0, { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.2, -0.56], [0.24, -0.54]], feet: [[-0.1, -0.02], [0.13, 0]], face: 1, mood: 'smile' });
    lunchBox(roof, -0.1, -0.33, 0.7, 1);
    person(0.32, 0.06, 1, { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.12, -0.72], [0.12, -0.72]], feet: [[-0.06, 0], [0.06, 0]], face: 0, mood: 'laugh' });
    if (busy(0.5)) bottle(pen, 0.62, 0.12, paint(2));
  },
];

// ── What stands on a roof ─────────

const PROPS: readonly ((roof: Roof) => void)[] = [
  ({ pen, look, paint, metal, cream }) => { // Water tank with a friendly face
    for (const x of [-0.2, 0.2]) pen.line(metal, 0.035, [x, -0.3], [x * 1.15, 0.02]);
    pen.line(metal, 0.018, [-0.22, -0.02], [0.2, -0.28]);
    const color = paint(1);
    pen.form(color, (c) => {
      c.moveTo(-0.28, -0.74);
      c.lineTo(-0.28, -0.32);
      c.quadraticCurveTo(0, -0.22, 0.28, -0.32);
      c.lineTo(0.28, -0.74);
      c.closePath();
    });
    for (const y of [-0.62, -0.42]) pen.curve(light(look, color, 0.4), 0.028, [[-0.27, y], [0, y + 0.06], [0.27, y]]);
    pen.ball(light(look, color, 0.3), 0, -0.74, 0.28, 0.09);
    pen.poly(cream, [[-0.05, -0.8], [0.05, -0.8], [0.05, -0.74], [-0.05, -0.74]]);
    for (const x of [0.33, 0.41]) pen.line(metal, 0.014, [x, -0.72], [x, 0.03]);
    for (let i = 0; i < 6; i++) pen.line(metal, 0.012, [0.33, -0.64 + i * 0.12], [0.41, -0.64 + i * 0.12]);
  },
  ({ pen, look, paint, cream }) => { // The door to the stairs
    const wall = lerpColor(cream, paint(2), 0.3);
    pen.poly(deep(look, wall, 0.3), [[0.3, 0.02], [0.52, -0.24], [0.52, -0.94], [0.3, -0.74]]);
    pen.box(wall, -0.32, -0.74, 0.62, 0.78);
    pen.poly(light(look, wall, 0.5), [[-0.36, -0.73], [-0.13, -0.96], [0.56, -0.96], [0.33, -0.73]]);
    pen.box(paint(0), -0.15, -0.56, 0.3, 0.6, 0.01);
    pen.box(lerpColor(look.pale, near(look, 205, 0.7), 0.4), -0.09, -0.49, 0.18, 0.17, 0.01);
    pen.disc(look.ink, 0.1, -0.24, 0.02);
  },
  ({ pen, look, paint, metal, cream, busy }) => { // Washing in the wind
    for (const x of [-0.62, 0.62]) pen.line(metal, 0.026, [x, 0.02], [x, -0.78]);
    pen.curve(metal, 0.012, [[-0.62, -0.75], [0, -0.7], [0.62, -0.75]]);
    for (let i = 0; i < 4; i++) if (busy(i / 4)) pen.at(-0.44 + i * 0.29, -0.71, 1, (p) => {
      const color = i % 2 ? cream : paint(i);
      if (i % 2) {
        p.blob(color, [[-0.12, 0], [0.12, 0], [0.09, 0.17], [0.05, 0.36], [-0.06, 0.34], [-0.19, 0.38], [-0.15, 0.18]]);
        for (const k of [0.1, 0.2]) p.curve(paint(i), 0.018, [[-0.13 - k * 0.1, k], [0, k + 0.02], [0.1 - k * 0.1, k]]);
      } else p.poly(color, [[-0.07, 0], [0.07, 0], [0.16, 0.08], [0.11, 0.15], [0.06, 0.11], [0.04, 0.34], [-0.13, 0.35], [-0.09, 0.11], [-0.15, 0.13], [-0.17, 0.06]]);
    });
  },
  ({ pen, look, paint, busy }) => { // Beds with vegetables
    for (const [i, x] of [-0.32, 0.32].entries()) {
      pen.box(paint(i), x - 0.26, -0.16, 0.52, 0.18, 0.02);
      for (const dx of [-0.16, 0, 0.16]) {
        if (!busy(0.2)) continue;
        pen.line(near(look, 125, 0.4), 0.018, [x + dx, -0.15], [x + dx, -0.44]);
        for (const s of [-1, 1]) pen.ball(near(look, 125, 0.46), x + dx + s * 0.05, -0.3 - s * 0.05, 0.055, 0.03, s * -0.5);
        pen.ball(near(look, i ? 47 : 5, 0.6), x + dx, -0.45, 0.042);
      }
    }
  },
];

function fence({ pen, look, metal }: Roof, from: Dot, to: Dot) {
  const h = 0.44;
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const line = withAlpha(lerpColor(look.ink, look.pale, look.night ? 0.8 : 0.3), 0.55);
  pen.clip((c) => {
    c.moveTo(...from);
    c.lineTo(...to);
    c.lineTo(to[0], to[1] - h);
    c.lineTo(from[0], from[1] - h);
    c.closePath();
  }, () => {
    const step = 0.1;
    pen.stroke(line, 0.009, (c) => {
      for (let s = -h; s < length; s += step) {
        const [a, b] = [between(from, to, s / length), between(from, to, (s + h) / length)];
        c.moveTo(a[0], a[1]);
        c.lineTo(b[0], b[1] - h);
        c.moveTo(a[0], a[1] - h);
        c.lineTo(b[0], b[1]);
      }
    });
  });
  const posts = Math.max(1, Math.round(length / 0.55));
  for (let i = 0; i <= posts; i++) {
    const [x, y] = between(from, to, i / posts);
    pen.line(deep(look, metal, 0.6), 0.036, [x, y], [x, y - h - 0.02]);
    pen.line(metal, 0.02, [x, y], [x, y - h - 0.02]);
  }
  for (const [w, color] of [[0.036, deep(look, metal, 0.6)], [0.02, metal]] as const) pen.line(color, w, [from[0], from[1] - h], [to[0], to[1] - h]);
}

/** One small house of the town far below */
function house(pen: Pen, x: number, y: number, w: number, h: number, wall: string, roof: string, kind: number, lit: string) {
  const { look } = pen;
  const d: Dot = [0.1, -0.12];
  pen.poly(deep(look, wall, 0.24), [[x + w, y], [x + w + d[0], y + d[1]], [x + w + d[0], y + d[1] - h], [x + w, y - h]]);
  pen.box(wall, x, y - h, w, h);
  if (kind < 2) {
    pen.poly(roof, [[x - 0.02, y - h], [x + d[0] * 0.6, y - h + d[1] * 1.5], [x + w + d[0] * 0.6, y - h + d[1] * 1.5], [x + w + 0.02, y - h]]);
    pen.poly(deep(look, roof, 0.2), [[x + w + 0.02, y - h], [x + w + d[0] * 0.6, y - h + d[1] * 1.5], [x + w + d[0] + 0.01, y - h + d[1]]]);
  } else pen.poly(roof, [[x, y - h], [x + d[0], y - h + d[1]], [x + w + d[0], y - h + d[1]], [x + w, y - h]]);
  for (let j = 0; j * 0.1 < h - 0.08; j++) for (let i = 0; i * 0.09 < w - 0.07; i++) pen.flat(lit, x + 0.03 + i * 0.09, y - h + 0.035 + j * 0.1, 0.04, 0.048);
}

// scheme-mode: semantic — foregrounds for roofs, uniforms and food, tints of the ground for the town below
export const schoolRooftopLunch: PatternGenerator = {
  name: 'school-rooftop-lunch',
  displayName: 'School Rooftop Lunch',
  description:
    'Lunch break on the school roof: boxes open like small gardens, a sausage octopus escapes, two do not dare to sit closer, a gull steals an egg roll, and the whole town lies below the fence.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'groupSize');
    const lunch = getParam(options, paramDefs, 'lunch');
    const skyline = getParam(options, paramDefs, 'skyline');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.335, 72);
    const [slideX, slideY, firstGroup, firstProp, firstHue] = rolls(forkRand(rand), 5);
    const townAt = forkPlaces(rand);
    const pupilAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [WIDE + 0.72, 1.7];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.5];

    const goods = brights.map((color) => within(look, color, night ? 0.42 : 0.42, night ? 0.72 : 0.7));
    const cream = lerpColor(pale, near(look, 44, 0.9), single ? 0 : 0.08);
    const metal = lerpColor(ink, pale, 0.66);
    const wood = lerpColor(near(look, 28, 0.42), ink, 0.08);
    const ground = toned(look, lerpColor(near(look, 140, 0.6), near(look, 205, 0.6), 0.4), night ? 0.12 : 0.72);

    // The town: streets, trees and houses in soft tints
    pen.flat(ground, -halfX, -halfY, halfX * 2, halfY * 2);
    const [stepX, stepY] = [0.46, 0.3];
    for (let j = Math.floor(-halfY / stepY); j * stepY < halfY + 0.5; j++) for (let i = Math.floor(-halfX / stepX) - 1; i * stepX < halfX + 0.2; i++) {
      const [here, tall, hue, kind, shift] = rolls(townAt(j, i), 5);
      const [x, y] = [i * stepX + (j % 2) * 0.2 + shift * 0.08, j * stepY];
      const soft = (color: string, level: number) => toned(look, lerpColor(color, bg, night ? 0.35 : 0.3), level);
      if (here < skyline) house(pen, x, y, 0.2 + hue * 0.1, 0.12 + tall ** 2 * 0.3 * (0.5 + skyline), soft(pick(brights, hue), night ? 0.28 : 0.86), soft(pick(brights, kind), night ? 0.38 : 0.62), Math.floor(kind * 3), night ? toned(look, near(look, 48, 0.8), 0.72) : soft(ink, 0.45));
      else if (tall < 0.75) {
        pen.line(deep(look, ground, 0.5), 0.02, [x + 0.12, y], [x + 0.12, y - 0.1]);
        pen.ball(soft(near(look, 125, 0.5), night ? 0.3 : 0.55), x + 0.12, y - 0.16, 0.085, 0.1);
      }
    }
    screenTone(pen, withAlpha(ink, night ? 0.3 : 0.13), [-halfX, -halfY, halfX, halfY], () => 0.34, 0.055);

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - DEEP * RISE - 1 < halfY; row++) {
      const shift = offX + wrap(row, 3) * across * 0.38;
      for (let col = Math.floor((-halfX - shift) / across) - 1; col * across + shift < halfX; col++) {
        const serial = row * 5 + col * 3;
        const paint = (k: number) => goods[wrap(serial + k + Math.floor(firstHue * 9), goods.length)];
        pen.at(col * across + shift, row * down + offY + 0.55, 1, (p) => {
          const [frontLeft, frontRight, backLeft, backRight] = [slant(0, 0), slant(WIDE, 0), slant(0, DEEP), slant(WIDE, DEEP)];
          const wall = within(look, paint(0), night ? 0.34 : 0.42, night ? 0.55 : 0.64);
          const h = 0.42;
          // The school below the roof
          const side: Dot[] = [frontRight, backRight, [backRight[0], backRight[1] + h], [frontRight[0], h]];
          p.poly(deep(look, wall, 0.36), side);
          p.clip((c) => side.forEach((point) => c.lineTo(...point)), () => screenTone(p, withAlpha(ink, 0.4), [WIDE, -DEEP, WIDE + 1, h], (_, y) => 0.25 + (y + 1) * 0.25, 0.05));
          p.box(wall, 0, 0, WIDE, h);
          p.flat(light(look, wall, 0.3), 0, h - 0.05, WIDE, 0.05);
          for (let i = 0; i < 9; i++) {
            const x = 0.12 + i * 0.354;
            p.box(cream, x, 0.12, 0.24, 0.2, 0.006, 0.01);
            p.flat(night ? toned(look, near(look, 48, 0.8), (i * 3 + serial) % 4 ? 0.7 : 0.35) : toned(look, near(look, 205, 0.6), 0.55), x + 0.02, 0.14, 0.2, 0.16);
            p.line(cream, 0.014, [x + 0.12, 0.13], [x + 0.12, 0.31]);
          }
          // The floor with its big slabs
          const deck = toned(look, lerpColor(paint(3), pale, 0.4), night ? 0.36 : 0.82);
          const floor = [frontLeft, frontRight, backRight, backLeft];
          p.poly(deck, floor);
          p.clip((c) => floor.forEach((point) => c.lineTo(...point)), () => {
            const other = deep(look, deck, night ? 0.16 : 0.08);
            for (let j = 0; j < 5; j++) for (let i = 0; i < 11; i++) if ((i + j) % 2) p.facet(other, slant(i * 0.3, j * 0.3), slant(i * 0.3 + 0.3, j * 0.3), slant(i * 0.3 + 0.3, j * 0.3 + 0.3), slant(i * 0.3, j * 0.3 + 0.3));
          });
          // A low wall all round
          const rim = light(look, wall, 0.5);
          const kerb = (a: Dot, b: Dot) => p.poly(rim, [a, b, [b[0], b[1] - 0.05], [a[0], a[1] - 0.05]]);
          kerb(backLeft, backRight);
          kerb(frontLeft, backLeft);

          const stand = (x: number, y: number, scale: number, base: number, draw: (roof: Roof) => void) => p.at(x, y, scale, (q) => draw({
            pen: q,
            look,
            paint: (k) => paint(k + base),
            cream,
            metal,
            wood,
            busy: (share) => share < lunch,
            person: (px, py, k, pose, { dress, ...extra } = {}) => {
              const stream = pupilAt(row, col, base * 7 + k);
              const wear = wearOf(look, stream, deck, goods);
              const [mane, bow, wild] = rolls(stream, 3);
              const hair = single || wild > 0.25 ? distinct(wear.skin, [pick(look.hairs, mane), ink], 60) : distinct(wear.skin, [pick(goods, wild * 4), wear.hair], 80);
              const way = pose.face ?? 1;
              const pupil: Wear = { ...wear, hair, style: [0, 1, 2, 3, 4, 5, 7, 1][wear.style], hat: 'none', cloth: [0, 0, 1, 0, 4][wear.cloth], top: distinct(deck, [bow < 0.4 ? cream : wear.top, wear.top, pale, ink], 55), low: distinct(deck, [paint(1 + Math.floor(bow * 3)), wear.low, ink], 70), ...dress };
              q.disc(withAlpha(ink, 0.2), px, py + 0.015, 0.26, 0.05);
              q.at(px, py, 0.88, (body) => drawPerson(body, pupil, pose, {
                ...extra,
                chest: (c) => {
                  // The collar of a sailor, and a tie or a ribbon
                  const tie = distinct(pupil.top, [paint(2), paint(0), ink], 80);
                  const lead = way * 0.05;
                  c.poly(distinct(pupil.top, [paint(3), ink, pale], 80), way ? [[lead * 0.4, -0.01], [-lead * 1.6, 0], [-lead * 1.5, 0.09], [lead * 0.9, 0.09]] : [[-0.075, 0.0], [0.075, 0.0], [0.075, 0.07], [0, 0.12], [-0.075, 0.07]], 0.012);
                  if (bow < 0.5) c.poly(tie, [[lead * 0.8 - 0.018, 0.09], [lead * 0.8 + 0.018, 0.09], [lead + 0.024, 0.22], [lead, 0.25], [lead - 0.024, 0.22]], 0.01);
                  else for (const s of [-1, 1]) c.poly(tie, [[lead * 0.8, 0.105], [lead * 0.8 + s * 0.055, 0.07], [lead * 0.8 + s * 0.055, 0.145]], 0.01);
                  extra.chest?.(c);
                },
                head: (head) => {
                  // The wind comes from the right
                  const from: readonly Dot[] = way < 0 ? [[-0.3, -1.02], [0.2, -1.08], [0.62, -0.86]] : [[-0.5, -0.98], [-0.86, -0.6], [-0.98, -0.1]];
                  from.forEach(([hx, hy], i) => {
                    const l = 0.5 + mane * 0.55 + (i % 2) * 0.2;
                    head.limb(hair, [[hx + 0.12, hy + 0.12], [hx - l * 0.55, hy - 0.16], [hx - l, hy + 0.02 - i * 0.05]], [0.19, 0.15, 0.02], 0.09);
                  });
                  extra.head?.(head);
                },
              }), 0, false, 0.018);
            },
          }), 0, false, 0.018);

          const things = Math.floor(firstProp * 4) + serial;
          stand(0, 0, 1, 0, (roof) => {
            fence(roof, backLeft, backRight);
            fence(roof, frontRight, backRight);
          });
          stand(...slant(0.62, 1.2), 0.86, 0, PROPS[wrap(things, 4)]);
          stand(...slant(2.35, 1.2), 0.86, 1, PROPS[wrap(things + 1, 4)]);
          kerb(frontLeft, frontRight);
          const first = wrap(serial * 3 + Math.floor(firstGroup * GROUPS.length), GROUPS.length);
          for (const [slot, [u, v]] of ([[0.5, 0.62], [2.74, 0.6], [1.62, 0.42]] as const).entries()) stand(...slant(u, v), size, slot + 1, GROUPS[(first + slot * 4) % GROUPS.length]);
        });
      }
    }
    ctx.restore();
  },
};
