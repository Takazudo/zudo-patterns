import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tubSize', label: 'Tub Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'foam', label: 'Foam', min: 0.1, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'wind', label: 'Wind', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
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
  let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  // Pastels and dark mixtures get a stronger end for outlines and faces
  if (contrastRatio(pale, ink) < 4.5) {
    if (lightness(bg) < contrastRatio(bg, '#ffffff')) pale = lerpColor(pale, '#ffffff', 0.55);
    else ink = lerpColor(ink, '#000000', 0.62);
  }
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

/** The palette's colour closest to a hue, at a lightness from 0 to 100. It stays strong, where a mix with cream or black gets dull. */
function vivid(look: Look, hue: number, lightness: number, most = 55): string {
  if (look.single) return lerpColor(look.ink, look.pale, lightness / 100);
  const { h, s } = rgbToHsl(...hexToRgb(nearestHue(look.brights, hue)));
  return rgbToHex(...hslToRgb(h, Math.min(s, most), lightness));
}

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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top' | 'beret' | 'crown' | 'bath' | 'sailor';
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
  /** Rims of glasses */
  specs?: string;
  /** Soft slippers with a ball of this colour */
  pom?: string;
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
  /** Another head than a human one, with a radius of one */
  skull?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

/** Hair and hats behind, face, hair and hats in front. The head has a radius of one. */
function drawHead(pen: Pen, { skin, hair, style, hat, hatColor, specs }: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor' | 'specs'>, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawHead(other, { skin, hair, style, hat, hatColor, specs }, 1, mood), 0, true);
    return;
  }
  const { look } = pen;
  const front = face === 0;
  const under = hat === 'baker' || hat === 'helmet' || hat === 'turban' || hat === 'bath' || hat === 'crown';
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
  if (specs) for (const side of [-1, 1]) {
    pen.disc(withAlpha(specs, 0.25), cx + side * gap, 0.02, front ? 0.27 : 0.21, 0.27);
    pen.stroke(specs, 0.09, (c) => c.ellipse(cx + side * gap, 0.02, front ? 0.27 : 0.21, 0.27, 0, 0, TAU));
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
  else if (hat === 'beret') {
    pen.ball(color, front ? 0.1 : -0.14, -0.86, 1.16, 0.46, front ? 0.12 : -0.16);
    pen.line(color, 0.16, [-0.02, -1.24], [0.04, -1.48]);
  } else if (hat === 'crown') {
    pen.poly(color, [[-0.86, -0.5], [-1.0, -1.42], [-0.46, -1.02], [0, -1.6], [0.46, -1.02], [1.0, -1.42], [0.86, -0.54]]);
    for (const x of [-0.5, 0, 0.5]) pen.disc(distinct(color, [near(look, 350, 0.45), look.pale, look.ink]), x, -0.74, 0.11);
  } else if (hat === 'bath') {
    pen.form(color, dome(-0.34, -1.52));
    pen.limb(light(look, color, 0.4), [[-1.02, -0.4], [0, -0.58], [1.0, -0.46]], [0.1, 0.1, 0.1]);
    for (const [x, y] of [[-0.5, -0.86], [0.02, -1.0], [0.5, -0.84]]) pen.disc(light(look, color, 0.55), x, y, 0.13);
  } else if (hat === 'sailor') {
    pen.ball(color, 0, -1.02, 1.12, 0.34);
    pen.form(distinct(color, [near(look, 215, 0.3), look.ink]), (c) => c.roundRect(-0.94, -0.92, 1.88, 0.4, 0.1));
    if (!front) pen.limb(distinct(color, [near(look, 215, 0.3), look.ink]), [[-0.9, -0.7], [-1.3, -0.4], [-1.35, 0]], [0.09, 0.09, 0.06]);
  } else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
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
      if (wear.pom && !point) foot.ball(wear.pom, 0.036, 0.062, 0.028, undefined, 0, 0.014);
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
    if (extra.skull) extra.skull(head);
    else drawHead(head, wear.child && wear.style === 6 ? { ...wear, style: 0 } : wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Animals, about one unit long, feet at y = 0, turned to the right ─────────

/** A pigeon, a sparrow or a gull: about one unit long */
function drawBird(pen: Pen, body: string, wing: string, beak: string, pecks = false) {
  const { look } = pen;
  for (const x of [-0.04, 0.1]) pen.line(beak, 0.035, [x, -0.18], [x + 0.02, 0]);
  pen.blob(body, [[-0.72, -0.32], [-0.3, -0.52], [0.1, -0.6], [0.34, -0.5], [0.36, -0.28], [0.1, -0.13], [-0.26, -0.16]]);
  const [hx, hy] = pecks ? [0.5, -0.2] : [0.32, -0.7];
  pen.limb(body, [[0.2, -0.42], [hx, hy]], [0.17, 0.14]);
  pen.facet(beak, [hx + 0.1, hy - 0.07], [hx + (pecks ? 0.22 : 0.32), hy + (pecks ? 0.16 : 0.02)], [hx + 0.08, hy + 0.08]);
  pen.disc(look.ink, hx + 0.04, hy - 0.03, 0.032);
  pen.blob(wing, [[-0.62, -0.3], [-0.2, -0.5], [0.16, -0.44], [0.08, -0.26], [-0.24, -0.22]]);
}

// ── Animals that stand and work like people ─────────

type Beast = 'bear' | 'pig' | 'mouse' | 'cat' | 'dog' | 'rabbit' | 'hippo' | 'elephant' | 'fox' | 'frog';

/** The head of an animal with a radius of one. `way` turns the snout: -1 left, 0 to us, 1 right. */
function beastHead(pen: Pen, kind: Beast, fur: string, muzzle: string, way = 1, mood: Mood = 'smile') {
  const { look } = pen;
  const dark = deep(look, fur, 0.3);
  const inner = lerpColor(muzzle, near(look, 8, 0.55), look.single ? 0 : 0.35);
  const eye = distinct(fur, [look.ink, look.pale], 55);
  const dx = way * 0.26;
  if (kind === 'bear') for (const s of [-1, 1]) {
    pen.ball(fur, s * 0.72 - dx * 0.4, -0.74, 0.36);
    pen.disc(inner, s * 0.72 - dx * 0.4, -0.72, 0.19);
  }
  if (kind === 'mouse') for (const s of [-1, 1]) {
    pen.ball(fur, s * 0.84 - dx, -0.8, 0.62);
    pen.disc(inner, s * 0.84 - dx, -0.78, 0.4);
  }
  if (kind === 'cat' || kind === 'fox') for (const s of [-1, 1]) {
    pen.poly(fur, [[s * 0.98 - dx * 0.4, -0.2], [s * 0.86 - dx * 0.4, -1.42], [s * 0.14 - dx * 0.4, -0.78]]);
    pen.facet(kind === 'fox' ? look.ink : inner, [s * 0.82 - dx * 0.4, -0.6], [s * 0.8 - dx * 0.4, -1.18], [s * 0.4 - dx * 0.4, -0.82]);
  }
  if (kind === 'rabbit') for (const s of [-1, 1]) {
    pen.limb(fur, [[s * 0.4 - dx, -0.7], [s * 0.52 - dx * 2, -1.5], [s * 0.7 - dx * 3, -2.1]], [0.25, 0.3, 0.14]);
    pen.limb(inner, [[s * 0.42 - dx, -0.9], [s * 0.52 - dx * 2, -1.5], [s * 0.66 - dx * 3, -1.95]], [0.1, 0.15, 0.06], 0);
  }
  if (kind === 'hippo') for (const s of [-1, 1]) pen.ball(fur, s * 0.6 - dx * 0.5, -0.86, 0.22);
  if (kind === 'elephant') for (const s of [-1, 1]) {
    pen.blob(fur, [[s * 0.6 - dx, -0.7], [s * 1.5 - dx, -0.98], [s * 1.9 - dx, -0.2], [s * 1.5 - dx, 0.7], [s * 0.7 - dx, 0.46]]);
    pen.blob(inner, [[s * 0.8 - dx, -0.46], [s * 1.36 - dx, -0.66], [s * 1.62 - dx, -0.16], [s * 1.34 - dx, 0.42], [s * 0.86 - dx, 0.26]], 0);
  }
  if (kind === 'frog') for (const s of [-1, 1]) pen.ball(fur, s * 0.5 + dx * 0.6, -0.74, 0.36);
  if (kind === 'hippo') {
    pen.ball(fur, 0, -0.16, 0.86, 0.82);
    pen.ball(light(look, fur, 0.14), dx * 1.3, 0.44, 1.02, 0.6);
    for (const s of [-1, 1]) pen.disc(dark, dx * 1.3 + s * 0.4, 0.2, 0.11, 0.08);
    pen.curve(dark, 0.09, [[dx * 1.3 - 0.6, 0.62], [dx * 1.3, 0.78], [dx * 1.3 + 0.6, 0.62]]);
  } else if (kind === 'fox') {
    pen.blob(fur, [[0, -0.9], [0.86, -0.5], [0.98, 0.1], [0.4 + dx, 0.8], [dx * 1.6, 1.04], [-0.4 + dx, 0.8], [-0.98, 0.1], [-0.86, -0.5]]);
    for (const s of [-1, 1]) pen.blob(muzzle, [[s * 0.92, 0.12], [s * 0.4 + dx, 0.24], [dx * 1.4, 0.9], [s * 0.42 + dx, 0.76]], 0);
  } else pen.ball(fur, 0, 0, 1, kind === 'frog' ? 0.84 : 0.94);
  if (kind === 'dog') for (const s of [-1, 1]) pen.limb(dark, [[s * 0.76 - dx * 0.5, -0.66], [s * 1.16 - dx * 0.5, -0.2], [s * 1.08 - dx * 0.5, 0.5]], [0.16, 0.27, 0.2]);
  if (kind === 'pig') for (const s of [-1, 1]) pen.poly(dark, [[s * 0.86 - dx * 0.4, -0.5], [s * 0.96 - dx * 0.4, -1.24], [s * 0.2 - dx * 0.4, -0.84]]);
  if (kind === 'elephant') {
    pen.limb(fur, [[dx, 0.24], [dx * 1.5, 0.95], [dx * 2.6 + 0.1, 1.42], [dx * 4 + 0.3, 1.2]], [0.36, 0.27, 0.2, 0.17]);
    for (const y of [0.62, 0.9]) pen.line(dark, 0.07, [dx * 1.3 - 0.18, y], [dx * 1.3 + 0.2, y]);
  }
  if (kind === 'bear' || kind === 'dog' || kind === 'mouse') {
    pen.ball(muzzle, dx, 0.4, 0.5, 0.4, 0, kind === 'mouse' ? 0 : undefined);
    pen.ball(kind === 'mouse' ? inner : look.ink, dx * 1.2, 0.2, 0.19, 0.14, 0, 0);
  }
  if (kind === 'cat' || kind === 'rabbit') {
    pen.disc(muzzle, dx, 0.42, 0.44, 0.32);
    pen.facet(inner, [dx * 1.1 - 0.14, 0.18], [dx * 1.1 + 0.14, 0.18], [dx * 1.1, 0.34]);
    for (const s of [-1, 1]) for (const y of [0.3, 0.48]) pen.line(eye, 0.045, [dx + s * 0.56, y], [dx + s * 1.16, y + (y - 0.38) * 0.7]);
  }
  if (kind === 'fox') pen.ball(look.ink, dx * 1.6, 0.94, 0.17, 0.13, 0, 0);
  if (kind === 'pig') {
    pen.ball(muzzle, dx * 1.2, 0.24, 0.42, 0.32);
    for (const s of [-1, 1]) pen.disc(deep(look, muzzle, 0.5), dx * 1.2 + s * 0.15, 0.24, 0.08, 0.12);
  }
  const eyes = kind === 'frog' ? [0.5, -0.74, dx * 0.7] : kind === 'hippo' ? [0.36, -0.42, dx * 0.6] : [0.4, kind === 'pig' ? -0.2 : -0.1, dx * 0.8];
  for (const s of [-1, 1]) {
    const [x, y] = [s * eyes[0] + eyes[2], eyes[1]];
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(eye, 0.11, x, mood === 'sleep' ? y - 0.05 : y + 0.06, 0.15, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(eye, x, y, 0.105, 0.14);
  }
  const low = { bear: 0.46, dog: 0.46, mouse: 0.46, cat: 0.42, rabbit: 0.42, pig: 0.64, frog: 0.14, hippo: 9, elephant: 9, fox: 9 }[kind];
  if (low < 9) {
    const line = kind === 'frog' || kind === 'pig' ? eye : distinct(muzzle, [look.ink, look.pale], 55);
    if (mood === 'laugh' || mood === 'open') pen.disc(line, dx, low + 0.1, 0.16, mood === 'open' ? 0.18 : 0.12);
    else pen.arc(line, 0.08, dx, low - 0.12, kind === 'frog' ? 0.5 : 0.24, 0.18 * Math.PI, 0.82 * Math.PI);
  }
}

/** Lines of waves; every fourth one carries tubs */
const LINE = 0.76;
const SCALLOP = 1.3;
const LANE = 3.5;

interface Show {
  look: Look;
  colors: readonly string[];
  water: string;
  wet: string;
  foam: string;
  gold: string;
  brown: string;
  steel: string;
  coal: string;
  copper: string;
  wind: number;
  suds: number;
}
type Paint = (pen: Pen, show: Show, tone: string, second: string) => void;

/** Soap bubbles heaped up along a line */
function drawSuds(pen: Pen, { look, foam }: Show, from: Dot, to: Dot, r: number, k: number, way: (t: number) => Dot = (t) => between(from, to, t), thin = 0) {
  const n = Math.max(3, Math.round(Math.hypot(to[0] - from[0], to[1] - from[1]) / (r * 1.1)));
  const spots = Array.from({ length: n }, (_, i) => {
    const t = (i + 0.5) / n;
    const [x, y] = way(t);
    const middle = Math.sin(t * Math.PI);
    return [x, y - middle * r * 0.5, r * (0.72 + 0.4 * Math.abs(Math.sin(i * 2.3 + k))) * (1 - thin * (1 - middle))] as const;
  });
  const heap = (c: Ctx, more: number) => {
    for (const [x, y, q] of spots) {
      c.moveTo(x + q + more, y);
      c.arc(x, y, q + more, 0, TAU);
    }
  };
  pen.form(deep(look, foam, 0.55), (c) => heap(c, pen.rim * 0.8), 0);
  pen.form(foam, (c) => heap(c, 0), 0);
  spots.forEach(([x, y, q], i) => {
    if (i % 2 === 0) pen.arc(deep(look, foam, 0.22), 0.022, x, y, q * 0.62, 0.3, 2.2);
  });
}

// ── Tubs, about two units wide; the water line is y = 0 and the bow is on the right ─────────

interface Tub {
  /** Half the width at the rim, and the height of the rim */
  w: number;
  rim: number;
  back?: Paint;
  front: Paint;
  /** One or two on board */
  crew: 1 | 2;
}
const hull = (w: number, rim: number, low = 0.72): ((c: Ctx) => void) => (c) => {
  c.moveTo(-w, rim);
  c.quadraticCurveTo(0, rim + 0.16, w, rim);
  c.bezierCurveTo(w * 1.02, rim * 0.3, w * low * 1.1, 0.36, w * low * 0.8, 0.44);
  c.lineTo(-w * low * 0.8, 0.44);
  c.bezierCurveTo(-w * low * 1.1, 0.36, -w * 1.02, rim * 0.3, -w, rim);
};
const roll = (pen: Pen, color: string, w: number, rim: number, size = 0.075) => pen.limb(color, [[-w, rim], [-w * 0.5, rim + 0.075], [0, rim + 0.095], [w * 0.5, rim + 0.075], [w, rim]], [size, size, size, size, size]);

const TUBS: readonly Tub[] = [
  { w: 1.12, rim: -0.66, crew: 2, front: (pen, { look, gold }, tone) => { // The old one with feet
    pen.form(tone, hull(1.12, -0.66));
    pen.clip(hull(1.12, -0.66), () => pen.curve(light(look, tone, 0.4), 0.07, [[-0.9, -0.44], [-0.84, -0.14], [-0.62, 0.14]]));
    for (const s of [-1, 1]) pen.blob(gold, [[s * 0.62, 0.0], [s * 0.86, -0.06], [s * 0.92, 0.12], [s * 0.72, 0.24]]);
    roll(pen, look.pale, 1.14, -0.66);
  } },
  { w: 0.98, rim: -0.72, crew: 1, front: (pen, { look, brown, steel }) => { // Half a barrel
    const shape = hull(0.98, -0.72, 0.9);
    pen.form(brown, shape);
    pen.clip(shape, () => {
      for (let i = -4; i < 5; i++) pen.line(deep(look, brown, 0.4), 0.026, [i * 0.235, -0.9], [i * 0.2, 0.5]);
      for (const y of [-0.46, -0.04]) pen.curve(steel, 0.1, [[-1.1, y], [0, y + 0.14], [1.1, y]]);
    });
    roll(pen, light(look, brown, 0.25), 0.99, -0.72, 0.05);
  } },
  { w: 1.2, rim: -0.5, crew: 2, front: (pen, { look }, tone, second) => { // Three rings full of air
    for (const [y, color] of [[0.2, tone], [-0.1, second], [-0.4, tone]] as const) {
      const ring = (c: Ctx) => c.roundRect(-1.26, y - 0.17, 2.52, 0.34, 0.17);
      pen.form(color, ring);
      pen.clip(ring, () => {
        for (let i = -5; i < 6; i++) if (y > -0.2 && y < 0) pen.disc(look.pale, i * 0.25, y, 0.055);
        pen.line(withAlpha(look.pale, 0.6), 0.05, [-1.05, y - 0.08], [-0.5, y - 0.08]);
      });
    }
  } },
  { w: 1.0, rim: -0.6, crew: 1, back: (pen, { look, steel, water }) => { // The wash basin with its taps
    for (const s of [-1, 1]) {
      pen.curve(deep(look, steel, 0.6), 0.13, [[s * 0.7, -0.62], [s * 0.7, -1.02], [s * 0.42, -1.02], [s * 0.42, -0.9]]);
      pen.curve(steel, 0.085, [[s * 0.7, -0.62], [s * 0.7, -1.02], [s * 0.42, -1.02], [s * 0.42, -0.9]]);
      pen.box(steel, s * 0.7 - 0.14, -1.18, 0.28, 0.07, 0.035);
      pen.limb(light(look, water, 0.4), [[s * 0.42, -0.86], [s * 0.42, -0.6]], [0.03, 0.04]);
    }
  }, front: (pen, { look }, tone) => {
    const shape = (c: Ctx) => {
      c.moveTo(-1.06, -0.62);
      c.lineTo(1.06, -0.62);
      c.lineTo(1.0, -0.3);
      c.quadraticCurveTo(0.7, 0.1, 0.34, 0.44);
      c.lineTo(-0.34, 0.44);
      c.quadraticCurveTo(-0.7, 0.1, -1.0, -0.3);
      c.closePath();
    };
    pen.form(look.pale, shape);
    pen.clip(shape, () => {
      pen.line(tone, 0.09, [-1.1, -0.38], [1.1, -0.38]);
      for (let i = -4; i < 5; i++) pen.poly(tone, [[i * 0.22 - 0.07, -0.26], [i * 0.22, -0.17], [i * 0.22 + 0.07, -0.26], [i * 0.22, -0.32]], 0);
    });
    pen.box(look.pale, -1.12, -0.7, 2.24, 0.13, 0.05);
  } },
  { w: 1.08, rim: -0.6, crew: 1, back: (pen, { look }, tone) => pen.form(light(look, tone, 0.35), (c) => { // One with a high back
    c.moveTo(-1.08, -0.6);
    c.bezierCurveTo(-1.34, -1.0, -1.42, -1.36, -1.24, -1.44);
    c.bezierCurveTo(-0.96, -1.5, -0.7, -0.9, -0.2, -0.56);
    c.closePath();
  }), front: (pen, { look }, tone, second) => {
    const shape = (c: Ctx) => {
      c.moveTo(-1.3, -1.4);
      c.bezierCurveTo(-1.1, -1.0, -0.9, -0.62, 0, -0.5);
      c.quadraticCurveTo(0.6, -0.46, 1.16, -0.7);
      c.bezierCurveTo(1.1, -0.2, 0.86, 0.3, 0.6, 0.44);
      c.lineTo(-0.6, 0.44);
      c.bezierCurveTo(-1.0, 0.2, -1.36, -0.5, -1.3, -1.4);
    };
    pen.form(tone, shape);
    pen.clip(shape, () => {
      for (let i = 0; i < 6; i++) for (let j = 0; j < 3; j++) pen.disc(second, -0.86 + i * 0.36 + (j % 2) * 0.18, -0.34 + j * 0.24, 0.055);
    });
    pen.limb(look.pale, [[-1.3, -1.42], [-1.06, -0.98], [-0.64, -0.62], [0, -0.5], [0.6, -0.5], [1.18, -0.72]], [0.06, 0.06, 0.06, 0.06, 0.06, 0.06]);
  } },
  { w: 0.72, rim: -0.78, crew: 1, back: (pen, { steel, look }) => { // A bucket
    pen.stroke(deep(look, steel, 0.6), 0.1, (c) => c.ellipse(0, -0.78, 0.72, 0.9, 0, Math.PI * 1.02, Math.PI * 1.98));
    pen.stroke(steel, 0.055, (c) => c.ellipse(0, -0.78, 0.72, 0.9, 0, Math.PI * 1.02, Math.PI * 1.98));
  }, front: (pen, { look, steel }, tone) => {
    const shape = hull(0.74, -0.78, 0.86);
    pen.form(steel, shape);
    pen.clip(shape, () => {
      pen.curve(tone, 0.2, [[-0.8, -0.38], [0, -0.24], [0.8, -0.38]]);
      pen.curve(light(look, steel, 0.5), 0.05, [[-0.54, -0.62], [-0.5, -0.1], [-0.42, 0.3]]);
    });
    roll(pen, light(look, steel, 0.3), 0.75, -0.78, 0.045);
  } },
  { w: 1.0, rim: -0.56, crew: 1, back: (pen, { look }, tone) => { // The great shell
    const at = (i: number): Dot => polar(1.12, Math.PI + (i / 8) * Math.PI, 0, -0.5);
    pen.form(light(look, tone, 0.25), (c) => {
      c.moveTo(...at(0));
      for (let i = 0; i < 8; i++) c.quadraticCurveTo(...polar(1.42, Math.PI + ((i + 0.5) / 8) * Math.PI, 0, -0.5), ...at(i + 1));
      c.closePath();
    });
    for (let i = 1; i < 8; i++) pen.line(deep(look, tone, 0.12), 0.035, polar(0.3, Math.PI + (i / 8) * Math.PI, 0, -0.5), at(i));
  }, front: (pen, { look }, tone) => {
    const shape = hull(1.1, -0.54, 0.7);
    pen.form(tone, shape);
    pen.clip(shape, () => {
      for (let i = -4; i < 5; i++) pen.curve(light(look, tone, 0.45), 0.05, [[i * 0.28, -0.6], [i * 0.2, -0.1], [i * 0.08, 0.5]]);
    });
    roll(pen, look.pale, 1.12, -0.54, 0.055);
  } },
  { w: 1.14, rim: -0.64, crew: 2, front: (pen, { look }, tone, second) => { // With tiles all over
    const shape = (c: Ctx) => {
      c.moveTo(-1.18, -0.66);
      c.lineTo(1.18, -0.66);
      c.lineTo(1.1, 0.44);
      c.lineTo(-1.1, 0.44);
      c.closePath();
    };
    pen.form(look.pale, shape);
    pen.clip(shape, () => {
      for (let i = -5; i < 5; i++) for (let j = 0; j < 4; j++) pen.flat((i + j) % 2 ? tone : light(look, second, 0.3), i * 0.24 + 0.016, -0.6 + j * 0.24, 0.208, 0.208, 0.02);
    });
    pen.box(look.pale, -1.26, -0.76, 2.52, 0.15, 0.05);
  } },
  { w: 0.92, rim: -0.66, crew: 1, front: (pen, { look, copper }) => { // The copper from the kitchen
    for (const s of [-1, 1]) pen.stroke(deep(look, copper, 0.45), 0.11, (c) => c.ellipse(s * 1.0, -0.36, 0.2, 0.18, 0, 0, TAU));
    const shape = hull(0.94, -0.66, 0.96);
    pen.form(copper, shape);
    pen.clip(shape, () => {
      pen.curve(light(look, copper, 0.5), 0.09, [[-0.7, -0.5], [-0.72, -0.1], [-0.6, 0.3]]);
      for (let i = -3; i < 4; i++) pen.disc(deep(look, copper, 0.4), i * 0.26, -0.44 + (3 - Math.abs(i)) * 0.012, 0.035);
    });
    roll(pen, light(look, copper, 0.25), 0.95, -0.66, 0.06);
  } },
  { w: 0.8, rim: -0.5, crew: 1, front: (pen, { look }, tone) => { // For very small sailors
    const shape = (c: Ctx) => {
      c.moveTo(-0.92, -0.62);
      c.quadraticCurveTo(-0.4, -0.36, 0.1, -0.44);
      c.quadraticCurveTo(0.6, -0.5, 0.94, -0.56);
      c.bezierCurveTo(0.9, -0.1, 0.7, 0.3, 0.5, 0.44);
      c.lineTo(-0.5, 0.44);
      c.bezierCurveTo(-0.8, 0.2, -0.94, -0.2, -0.92, -0.62);
    };
    pen.form(light(look, tone, 0.3), shape);
    pen.clip(shape, () => {
      for (let i = -2; i < 3; i++) pen.blob(look.pale, [[i * 0.36 - 0.1, -0.12], [i * 0.36, -0.2], [i * 0.36 + 0.12, -0.12], [i * 0.36 + 0.05, -0.05], [i * 0.36 - 0.05, -0.05]], 0);
    });
    pen.limb(look.pale, [[-0.92, -0.62], [-0.4, -0.45], [0.1, -0.45], [0.6, -0.5], [0.95, -0.56]], [0.05, 0.05, 0.05, 0.05, 0.05]);
  } },
];

// ── Rigging ─────────

/** A towel in the wind, between two rods */
function drawTowel(pen: Pen, { look, wind }: Show, [x, y]: Dot, w: number, h: number, kind: number, base: string, second: string, third: string) {
  const swell = (0.12 + wind * 0.42) * h;
  const at = (u: number, v: number): Dot => [x + (u - 0.5) * w * (1 - 0.12 * Math.abs(v - 0.5)) + swell * 4 * v * (1 - v), y + v * h + 0.05 * Math.sin(u * Math.PI) * (v < 0.5 ? -1 : 1)];
  const patch = (color: string, u0: number, v0: number, u1: number, v1: number) => pen.form(color, (c) => {
    for (let i = 0; i <= 6; i++) c.lineTo(...at(u0, mix(v0, v1, i / 6)));
    for (let i = 6; i >= 0; i--) c.lineTo(...at(u1, mix(v0, v1, i / 6)));
    c.closePath();
  }, 0);
  const edge = (c: Ctx) => {
    for (let i = 0; i <= 8; i++) c.lineTo(...at(i / 8, 0));
    for (let i = 1; i <= 10; i++) c.lineTo(...at(1, i / 10));
    for (let i = 7; i >= 0; i--) c.lineTo(...at(i / 8, 1));
    for (let i = 9; i > 0; i--) c.lineTo(...at(0, i / 10));
    c.closePath();
  };
  // Fringe
  for (let i = 0; i < 12; i++) {
    const [a, b] = at((i + 0.5) / 12, 1);
    pen.line(deep(look, base, 0.35), 0.03, [a, b], [a + wind * 0.04 - 0.02, b + 0.1]);
  }
  pen.form(base, edge);
  if (kind === 0) for (let i = 0; i < 4; i++) patch(i % 2 ? third : second, 0, 0.08 + i * 0.24, 1, 0.2 + i * 0.24);
  else if (kind === 1) for (let i = 0; i < 4; i++) patch(i % 2 ? second : third, 0.08 + i * 0.24, 0, 0.2 + i * 0.24, 1);
  else if (kind === 2) for (let i = 0; i < 6; i++) for (let j = 0; j < 5; j++) {
    if ((i + j) % 2) patch(second, i / 6, j / 5, (i + 1) / 6, (j + 1) / 5);
  } else if (kind === 3) {
    for (let i = 0; i < 5; i++) for (let j = 0; j < 4; j++) pen.disc((i + j) % 3 ? second : third, ...at(0.1 + i * 0.2 + (j % 2 ? 0.05 : -0.04), 0.14 + j * 0.24), 0.07);
  } else if (kind === 4) {
    // A flower, and dots along the edge
    const m = at(0.5, 0.5);
    for (let i = 0; i < 7; i++) pen.disc(second, ...polar(h * 0.21, (i / 7) * TAU, ...m), h * 0.12);
    pen.disc(third, ...m, h * 0.13);
    for (let i = 0; i < 7; i++) for (const v of [0.08, 0.92]) pen.disc(second, ...at((i + 0.5) / 7, v), 0.045);
  } else {
    // A fish has been woven in
    const m = at(0.46, 0.5);
    pen.at(...m, h * 0.8, (p) => p.blob(second, [[-0.4, 0], [-0.1, -0.2], [0.24, -0.1], [0.4, -0.2], [0.36, 0], [0.4, 0.2], [0.24, 0.1], [-0.1, 0.2]], 0), 0, true);
    for (const v of [0.05, 0.89]) patch(third, 0, v, 1, v + 0.06);
  }
  patch(withAlpha(look.ink, 0.1), 0, 0, 0.16, 1);
  pen.stroke(deep(look, base, 0.62), pen.rim, edge);
}
/** A back brush; the bristles are at the end */
const drawBrush = (pen: Pen, { look, brown }: Show, a: Dot, b: Dot) => {
  pen.limb(brown, [a, b], [0.035, 0.035]);
  const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
  pen.at(b[0], b[1], 1, (p) => {
    for (let i = 0; i < 6; i++) p.line(look.pale, 0.04, [0.02 + i * 0.07, 0.04], [0.01 + i * 0.075, 0.17]);
    p.ball(brown, 0.19, 0, 0.24, 0.08);
  }, turn);
};
/** A rubber glove for a flag; it waves */
const drawGlove = (pen: Pen, look: Look, [x, y]: Dot, color: string, turn: number) => pen.at(x, y, 1, (p) => {
  p.blob(color, [[0, -0.09], [0.2, -0.1], [0.34, -0.17], [0.5, -0.17], [0.42, -0.08], [0.58, -0.06], [0.44, -0.01], [0.56, 0.04], [0.42, 0.06], [0.48, 0.14], [0.32, 0.11], [0.22, 0.1], [0.24, 0.24], [0.15, 0.2], [0.1, 0.09], [0, 0.09]]);
  p.line(light(look, color, 0.5), 0.03, [0.05, -0.08], [0.05, 0.08]);
}, turn);
const drawShower = (pen: Pen, { look, steel }: Show, x: number, foot: number, top: number, way: number) => {
  const pipe: Dot[] = [[x, foot], [x, top + 0.2], [x + way * 0.05, top], [x + way * 0.3, top]];
  pen.curve(deep(look, steel, 0.6), 0.13, pipe);
  pen.curve(steel, 0.08, pipe);
  pen.at(x + way * 0.32, top, 1, (p) => {
    p.poly(steel, [[-0.05, -0.07], [0.1, -0.2], [0.18, -0.2], [0.18, 0.2], [0.1, 0.2], [-0.05, 0.07]]);
    p.ball(lerpColor(near(look, 200, 0.7), look.pale, 0.3), 0.18, 0, 0.05, 0.2);
  }, way < 0 ? Math.PI : 0);
};

/** Drawn before the crew. The mast stands at x = 0 */
const RIGS: readonly ((pen: Pen, show: Show, tones: readonly string[], kind: number) => void)[] = [
  (pen, show, [a, b, c], kind) => { // One great towel
    const { brown, look, wind } = show;
    pen.limb(brown, [[0, -0.3], [0, -3.06]], [0.05, 0.035]);
    pen.limb(brown, [[-0.86, -2.8], [0.86, -2.8]], [0.034, 0.034]);
    drawTowel(pen, show, [0, -2.76], 1.62, 1.3, kind, a, b, c);
    drawGlove(pen, look, [0, -3.02], c, -0.35 + wind * 0.3);
  },
  (pen, show, [a, b, c], kind) => { // A towel and a face cloth
    const { brown, wind, look } = show;
    pen.limb(brown, [[-0.36, -0.3], [-0.36, -2.7]], [0.05, 0.035]);
    pen.limb(brown, [[0.66, -0.4], [0.66, -2.16]], [0.04, 0.03]);
    pen.limb(brown, [[0.3, -2.02], [1.04, -2.02]], [0.028, 0.028]);
    drawTowel(pen, show, [0.67, -1.99], 0.68, 0.62, wrap(kind + 1, 5), c, a, b);
    pen.limb(brown, [[-1.02, -2.5], [0.3, -2.5]], [0.034, 0.034]);
    drawTowel(pen, show, [-0.36, -2.46], 1.24, 1.1, kind, a, b, c);
    drawGlove(pen, look, [-0.36, -2.64], b, -0.35 + wind * 0.3);
  },
  (pen, show, [, , c]) => { // Under water, more or less
    drawShower(pen, show, -0.5, -0.5, -2.1, 1);
    drawGlove(pen, show.look, [-0.5, -1.72], c, 3.6);
  },
  (pen, show, [a, b, c]) => { // The umbrella for a sail
    const { brown, wind } = show;
    pen.at(-0.2, -0.4, 1, (p) => {
      p.limb(brown, [[0, 0], [0, -2.0]], [0.04, 0.03]);
      for (let i = 0; i < 4; i++) p.form([a, b, a, b][i], (x) => {
        const [l, r] = [-0.9 + i * 0.45, -0.45 + i * 0.45];
        x.moveTo(0, -2.1);
        x.quadraticCurveTo(l * 1.05, -2.0, l, -1.42);
        x.quadraticCurveTo((l + r) / 2, -1.56, r, -1.42);
        x.quadraticCurveTo(r * 1.05, -2.0, 0, -2.1);
      });
      p.ball(c, 0, -2.14, 0.06);
    }, 0.08 + wind * 0.3);
  },
];

// ── Crew, behind the front of the tub; feet are hidden, y = 0 is where they stand ─────────

const HANDS: Dot = [0.3, -0.5];
const stand = (hands: readonly [Dot, Dot], mood: Mood = 'smile', nod = 0, lean = 0): Pose => ({ hip: [0, -0.45], neck: [lean, -0.77], hands, feet: [[-0.1, 0], [0.1, 0]], mood, nod });
type Mate = (pen: Pen, show: Show, wear: Wear, tone: string) => void;
const robe = (wear: Wear, look: Look, tone: string): Wear => ({ ...wear, top: light(look, tone, 0.55), trim: tone, cloth: 1, sleeve: 0.95, legs: 'trousers', build: 1.15 });
const suit = (wear: Wear): Wear => ({ ...wear, legs: 'bare', sleeve: 0, cloth: wear.cloth || 1 });
const MATES: readonly Mate[] = [
  (pen, { look, copper }, wear, tone) => drawPerson(pen, { ...robe(wear, look, tone), hat: 'bath', hatColor: tone }, stand([[0.24, -0.86], [0.3, -0.9]], 'open', -0.05), { held: [null, (p) => { // The captain
    p.limb(copper, [[-0.12, 0.02], [0.14, -0.03]], [0.045, 0.055]);
    p.limb(copper, [[0.14, -0.03], [0.34, -0.07]], [0.06, 0.07]);
  }] }),
  (pen, show, wear) => { // Rows with a back brush
    drawPerson(pen, { ...suit(wear), hat: 'bath' }, stand([[0.24, -0.5], HANDS], 'puff', 0.05, 0.06));
    drawBrush(pen, show, [-0.12, -0.62], [0.94, 0.16]);
    pen.ball(wear.skin, ...HANDS, 0.034);
  },
  (pen, { look }, wear, tone) => drawPerson(pen, { ...robe(wear, look, tone), hat: 'turban', hatColor: look.pale }, stand([[-0.22, -0.52], [0.24, -0.62]], 'shut', -0.1), { held: [null, (p) => { // Tea after the bath
    p.form(tone, (c) => {
      c.moveTo(-0.05, -0.08);
      c.lineTo(0.1, -0.08);
      c.quadraticCurveTo(0.08, 0.04, 0.025, 0.04);
      c.quadraticCurveTo(-0.04, 0.04, -0.05, -0.08);
    });
    p.curve(withAlpha(look.pale, 0.9), 0.024, [[0.02, -0.12], [0.06, -0.19], [0.0, -0.26]]);
  }] }),
  (pen, show, wear) => { // Scrubs the own back
    drawBrush(pen, show, [0.0, -1.24], [-0.24, -0.76]);
    drawPerson(pen, { ...suit(wear), hat: 'none' }, { ...stand([[-0.04, -1.16], [0.22, -0.6]], 'laugh', 0.1, 0.04), arms: [-1, 1] });
    pen.ball(wear.skin, -0.04, -1.16, 0.034);
  },
  (pen, { colors, look }, wear) => drawPerson(pen, { ...suit(wear), hat: 'bath' }, { ...stand([[-0.26, -1.04], [0.26, -1.04]], 'laugh'), face: 0, arms: [1, -1] }, { held: [null, (p) => { // Has won, or thinks so
    p.ball(colors[0], 0, -0.1, 0.12);
    p.disc(look.pale, -0.04, -0.14, 0.03);
  }] }),
  (pen, { foam }, wear) => { // A beard of foam
    drawPerson(pen, { ...suit(wear), hat: 'none', style: 0 }, stand([[-0.2, -0.56], [0.22, -0.7]], 'smile', -0.05), { head: (h) => {
      for (const [x, y, r] of [[0.1, 0.72, 0.4], [0.62, 0.62, 0.34], [-0.4, 0.62, 0.32], [0.3, 1.06, 0.34], [-0.4, -0.96, 0.44], [0.12, -1.16, 0.46]]) h.ball(foam, x, y, r, undefined, 0, 0.08);
    } });
  },
];

/** The hippo wears its tub */
function drawHippo(pen: Pen, show: Show, tone: string, second: string) {
  const { look, colors, coal } = show;
  const hide = look.single ? lerpColor(look.ink, look.pale, 0.55) : lerpColor(near(look, 285, 0.55), lerpColor(look.ink, look.pale, 0.6), 0.5);
  pen.blob(hide, [[-0.9, 0.3], [-1.02, -0.5], [-0.8, -1.2], [-0.3, -1.6], [0.36, -1.6], [0.78, -1.2], [0.96, -0.5], [0.86, 0.3]]);
  pen.blob(light(look, hide, 0.4), [[-0.4, 0.3], [-0.5, -0.5], [-0.2, -1.1], [0.36, -1.1], [0.66, -0.5], [0.56, 0.3]], 0);
  const cap = colors[wrap(colors.indexOf(tone) + 2, colors.length)];
  pen.at(0.22, -1.86, 0.62, (h) => {
    beastHead(h, 'hippo', hide, light(look, hide, 0.25), 1, 'laugh');
    h.form(cap, (c) => {
      c.moveTo(-0.98, -0.42);
      c.bezierCurveTo(-0.9, -1.36, 0.8, -1.36, 0.92, -0.46);
      c.quadraticCurveTo(0, -0.74, -0.98, -0.42);
    }, 0.05);
    for (let i = 0; i < 3; i++) h.at(-0.44 + i * 0.44, -0.86 + Math.abs(i - 1) * 0.1, 0.16, (f) => {
      for (let j = 0; j < 5; j++) f.disc(look.pale, ...polar(0.55, j * 1.257), 0.5);
      f.disc(second, 0, 0, 0.42);
    });
  });
  for (const s of [-1, 1]) pen.limb(hide, [[s * 0.76 + 0.02, -1.06], [s * 1.1, -0.8], [s * 1.22 + 0.1, -1.3]], [0.2, 0.18, 0.13]);
  drawBrush(pen, show, [1.2, -1.66], [1.52, -0.3]);
  pen.ball(hide, 1.32, -1.3, 0.13);
  // The ring round the belly, with its little feet
  for (const s of [-1, 1]) pen.blob(coal, [[s * 0.56, 0.0], [s * 0.76, -0.04], [s * 0.8, 0.14], [s * 0.6, 0.18]]);
  const ring = (c: Ctx) => {
    c.moveTo(-1.16, -0.66);
    c.quadraticCurveTo(0, -0.3, 1.16, -0.66);
    c.lineTo(1.06, -0.02);
    c.quadraticCurveTo(0, 0.34, -1.06, -0.02);
    c.closePath();
  };
  pen.form(tone, ring);
  pen.clip(ring, () => { for (let i = -5; i < 6; i++) pen.disc(second, i * 0.23, -0.16 - Math.abs(i) * 0.018, 0.06); });
  pen.limb(look.pale, [[-1.18, -0.68], [-0.6, -0.5], [0, -0.45], [0.6, -0.5], [1.18, -0.68]], [0.08, 0.08, 0.08, 0.08, 0.08]);
}

// ── On the water ─────────

type Buoy = (pen: Pen, show: Show, tone: string, second: string, wear: Wear) => void;
const BUOYS: readonly Buoy[] = [
  (pen, show, tone, second) => { // A bath bomb fizzes
    const { look } = show;
    const shape = (c: Ctx) => c.arc(0, -0.16, 0.3, 0, TAU);
    pen.form(tone, shape);
    pen.clip(shape, () => {
      pen.flat(second, -0.4, -0.26, 0.8, 0.16);
      for (let i = 0; i < 7; i++) pen.disc(look.pale, -0.24 + ((i * 0.17) % 0.5), -0.36 + ((i * 0.23) % 0.4), 0.025);
    });
    for (const [x, y, r] of [[-0.3, -0.5, 0.06], [0.1, -0.62, 0.08], [0.34, -0.46, 0.05]]) pen.stroke(look.pale, 0.03, (c) => c.arc(x, y, r, 0, TAU));
  },
  (pen, show) => { // A sponge with a flag
    const { look, gold, colors } = show;
    pen.line(show.brown, 0.035, [0.05, -0.2], [0.05, -0.86]);
    pen.poly(colors[1 % colors.length], [[0.05, -0.86], [0.44, -0.74], [0.05, -0.6]]);
    pen.blob(gold, [[-0.4, 0.1], [-0.44, -0.26], [-0.2, -0.38], [0.16, -0.32], [0.42, -0.36], [0.46, 0], [0.3, 0.16]]);
    for (const [x, y, r] of [[-0.26, -0.18, 0.05], [0, -0.22, 0.035], [0.2, -0.14, 0.055], [-0.1, -0.04, 0.04], [0.34, -0.26, 0.03]]) pen.disc(deep(look, gold, 0.35), x, y, r);
  },
  (pen, show, tone, second, wear) => { // Fell out, and does not mind
    drawPerson(pen, { ...suit(wear), hat: 'bath', hatColor: tone }, { hip: [0, 0.14], neck: [0, -0.22], hands: [[-0.3, -0.44], [0.3, -0.44]], feet: [[0, 0.5], [0.1, 0.5]], face: 0, arms: [1, -1], mood: 'laugh' });
    pen.stroke(deep(show.look, second, 0.5), 0.2, (c) => c.ellipse(0, 0.06, 0.42, 0.14, 0, 0, Math.PI));
    pen.stroke(second, 0.15, (c) => c.ellipse(0, 0.06, 0.42, 0.14, 0, 0, Math.PI));
    for (let i = 0; i < 4; i++) pen.disc(show.look.pale, ...polar(0.42, 0.4 + i * 0.78, 0, 0.06).map((v, j) => (j ? 0.06 + (v - 0.06) * 0.34 : v)) as [number, number], 0.05, 0.05);
  },
  (pen, show, tone) => { // Soap, with a passenger
    const { look, gold } = show;
    pen.box(light(look, tone, 0.5), -0.44, -0.22, 0.88, 0.36, 0.14);
    pen.stroke(light(look, tone, 0.15), 0.03, (c) => c.roundRect(-0.32, -0.15, 0.64, 0.2, 0.08));
    pen.at(-0.02, -0.2, 0.62, (p) => drawBird(p, look.pale, light(look, look.ink, 0.6), gold));
  },
];

// scheme-mode: semantic — bg for the tint of the water, foregrounds for tubs, towels and bathing caps
export const bathTubRegatta: PatternGenerator = {
  name: 'bath-tub-regatta',
  displayName: 'Bath Tub Regatta',
  description:
    'Bath tubs, barrels, basins and buckets race over scalloped waves full of foam: towels for sails, back brushes for oars, shower heads as periscopes, a captain in a bathing cap and a hippo who wears its tub.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tubSize = getParam(options, paramDefs, 'tubSize');
    const suds = getParam(options, paramDefs, 'foam');
    const wind = getParam(options, paramDefs, 'wind');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.146, 30);
    const [slideX, slideY, firstTub, firstRig, firstTone, firstMate, hue, flip] = rolls(forkRand(rand), 8);
    const tubAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const waveAt = forkPlaces(rand);
    const colors = look.brights;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.03);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const sea = (level: number) => (single ? lerpColor(bg, colors[0], (night ? 0.1 : 0.16) + (level - 50) * (night ? 0.006 : -0.006)) : vivid(look, pick([205, 205, 185, 225], hue), night ? level * 0.52 : level + 8, night ? 46 : 58));
    const waters = [sea(60), sea(50), sea(55)];
    const show: Show = {
      look,
      colors,
      water: waters[0],
      wet: waters[1],
      foam: single ? pale : lerpColor(pale, waters[0], 0.05),
      gold: near(look, 45, night ? 0.84 : 0.74),
      brown: single ? lerpColor(ink, pale, 0.36) : lerpColor(near(look, 26, 0.38), ink, 0.08),
      steel: lerpColor(ink, pale, 0.68),
      coal: lerpColor(ink, pale, 0.2),
      copper: single ? lerpColor(ink, pale, 0.56) : lerpColor(near(look, 18, 0.5), near(look, 40, 0.6), 0.35),
      wind,
      suds,
    };
    const way = flip < 0.5 ? 1 : -1;
    const offX = (slideX - 0.5) * LANE;
    const offY = 0.5 + (slideY - 0.5) * LINE * 3;
    pen.flat(waters[0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const [firstLine, lastLine] = [Math.floor((-halfY - offY) / LINE) - 1, Math.ceil((halfY - offY + 3.4 * tubSize) / LINE)];
    for (let line = firstLine; line <= lastLine; line++) {
      const level = offY + line * LINE;
      const row = Math.floor(line / 4);
      const drift = offX + (wrap(line, 2) ? SCALLOP / 2 : 0);
      if (wrap(line, 4) === 0) {
        const shift = offX + wrap(row, 2) * LANE * 0.5;
        for (let i = Math.floor((-halfX - shift) / LANE) - 1; i * LANE + shift < halfX + LANE; i++) {
          const own = rolls(tubAt(row, i), 10);
          const x = shift + i * LANE + (own[0] - 0.5) * 0.36;
          if (Math.abs(x) > halfX + 2 * tubSize) continue;
          const k = i + row * 4;
          const kind = wrap(k + Math.floor(firstTub * 11), 11);
          const n = colors.length;
          const at = wrap(k * 2 + row + Math.floor(firstTone * n), n);
          const tone = colors[at];
          const others = [1, 2, 3, 4].map((j) => colors[(at + j) % n]);
          const second = distinct(tone, [...others, pale], 100);
          const sail: readonly string[] = [k % 2 ? pale : others[0], distinct(k % 2 ? pale : others[0], [others[1], tone, pale], 100), distinct(k % 2 ? pale : others[0], [others[2], others[3], ink], 90)];
          const tilt = (own[1] - 0.5) * 0.14 - wind * 0.05;
          pen.at(x, level + 0.06, tubSize, (p) => {
            const mate = (j: number, dx: number, size = 1) => {
              const wear = wearOf(look, wearAt(row, i, j), waters[0], colors);
              if (kind === 9) Object.assign(wear, { child: true });
              p.at(dx, 0.06, size * 1.32, (q) => MATES[wrap(k * 5 + j * 2 + Math.floor(firstMate * 6) + (own[2] < 0.5 ? 0 : 1), 6)](q, show, wear, distinct(tone, [others[j], pale], 100)));
            };
            if (kind === 10) {
              drawHippo(p, show, tone, second);
              return;
            }
            const { w, rim, back, front, crew } = TUBS[kind];
            const rig = kind === 5 || kind === 9 ? 2 + wrap(k + Math.floor(firstRig * 2), 2) : wrap(k + Math.floor(firstRig * 4), 4);
            p.ball(deep(look, tone, 0.45), 0, rim, w, 0.12);
            back?.(p, show, tone, second);
            RIGS[rig](p, show, sail, Math.floor(own[3] * 6));
            if (suds > 0.3) drawSuds(p, show, [-w * 0.8, rim + 0.02], [w * 0.8, rim + 0.02], 0.1 + suds * 0.1, own[4] * 9);
            if (crew === 2) mate(0, -w * 0.52);
            mate(1, crew === 2 ? w * 0.42 : w * 0.24, kind === 9 ? 0.86 : 1);
            front(p, show, tone, second);
            // Foam runs over the edge
            if (own[5] < suds) {
              const side = own[6] < 0.5 ? -0.6 : 0.3;
              drawSuds(p, show, [w * side, rim + 0.08], [w * (side + 0.4), rim + 0.08], 0.13, own[7] * 9);
              p.ball(show.foam, w * (side + 0.12), rim + 0.3, 0.08, 0.13, 0, 0.022);
            }
          }, tilt, way < 0);
          // Bow wave
          const w = kind === 10 ? 1.06 : TUBS[kind].w * 0.92;
          pen.at(x, level + 0.1, tubSize, (p) => {
            p.form(show.foam, (c) => {
              c.moveTo(w * 0.4, 0.3);
              c.quadraticCurveTo(w * 0.86, 0.1, w + 0.1, -0.24);
              c.quadraticCurveTo(w + 0.3, -0.5 - wind * 0.12, w + 0.5, -0.24);
              c.quadraticCurveTo(w + 0.34, -0.32, w + 0.34, -0.1);
              c.quadraticCurveTo(w + 0.5, 0.1, w + 0.6, 0.3);
              c.closePath();
            });
            for (const [dx, dy, r] of [[0.62, -0.42, 0.05], [0.46, -0.6, 0.035], [0.74, -0.2, 0.035]]) p.ball(show.foam, w + dx, dy, r, undefined, 0, 0.016);
          }, 0, way < 0);
        }
      }
      if (wrap(line, 4) === 2) for (let i = Math.floor((-halfX - offX) / LANE) - 1; i * LANE + offX < halfX + 1; i++) {
        // Buoys drift where there is room between two tubs
        const own = rolls(tubAt(row, i, 1), 5);
        const x = offX + wrap(row, 2) * LANE * 0.5 + i * LANE + (own[0] - 0.5) * 0.8;
        if (Math.abs(x) < halfX + 0.8 && own[1] < 0.85) pen.at(x, level + 0.04, 0.96, (p) => {
          const k = i + row * 3;
          BUOYS[wrap(k + Math.floor(own[2] * 2), 4)](p, show, colors[wrap(k + 1, colors.length)], colors[wrap(k + 3, colors.length)], wearOf(look, wearAt(row, i, 7), waters[0], colors));
        }, (own[3] - 0.5) * 0.4, own[4] < 0.5);
      }

      // The wave: great scallops with rings inside, and foam on the crest
      const color = waters[wrap(line, 3)];
      const [i0, i1] = [Math.floor((-halfX - drift) / SCALLOP) - 1, Math.ceil((halfX - drift) / SCALLOP) + 1];
      pen.form(color, (c) => {
        c.moveTo(drift + i0 * SCALLOP, level + LINE * 2.4);
        c.lineTo(drift + i0 * SCALLOP, level + 0.3);
        for (let i = i0; i < i1; i++) {
          const x = drift + i * SCALLOP;
          c.bezierCurveTo(x + SCALLOP * 0.12, level - 0.12, x + SCALLOP * 0.88, level - 0.12, x + SCALLOP, level + 0.3);
        }
        c.lineTo(drift + i1 * SCALLOP, level + LINE * 2.4);
        c.closePath();
      }, 0.035, deep(look, waters[1], night ? 0 : 0.42));
      for (let i = i0; i < i1; i++) {
        const x = drift + i * SCALLOP;
        const own = rolls(waveAt(line, i), 5);
        for (const [t, tone, wide] of [[0.2, night ? light(look, color, 0.34) : light(look, color, 0.62), 0.07], [0.4, deep(look, color, 0.12), 0.055], [0.58, light(look, color, 0.3), 0.045]] as const) pen.stroke(tone, wide, (c) => {
          const [a, b] = [x + SCALLOP * t * 0.72, x + SCALLOP * (1 - t * 0.72)];
          c.moveTo(a, level + 0.34 + t * 0.2);
          c.bezierCurveTo(a + (b - a) * 0.14, level + 0.02 + t * 0.44, b - (b - a) * 0.14, level + 0.02 + t * 0.44, b, level + 0.34 + t * 0.2);
        });
        // Foam lies on the crest and gets thin to the sides
        const crest = (t: number): Dot => {
          const q = 1 - t;
          return [x + SCALLOP * (3 * q * q * t * 0.12 + 3 * q * t * t * 0.88 + t ** 3), level + 0.3 * (q ** 3 + t ** 3) - 0.12 * (3 * q * q * t + 3 * q * t * t) + 0.03];
        };
        const [t0, t1] = [0.06 + own[1] * 0.24, 0.66 + own[2] * 0.3];
        if (own[0] < suds * 0.72) drawSuds(pen, show, crest(t0), crest(t1), 0.055 + own[3] * 0.045, own[3] * 9, (t) => crest(mix(t0, t1, t)), 0.5);
        if (own[4] < suds * 0.5) for (const [dx, dy, r] of [[0.3, -0.2, 0.06], [0.44, -0.36, 0.04]]) {
          pen.stroke(show.foam, 0.026, (c) => c.arc(x + dx + own[1] * 0.5, level + dy, r, 0, TAU));
          pen.disc(show.foam, x + dx + own[1] * 0.5 - r * 0.3, level + dy - r * 0.3, r * 0.22);
        }
      }
    }
    ctx.restore();
  },
};
