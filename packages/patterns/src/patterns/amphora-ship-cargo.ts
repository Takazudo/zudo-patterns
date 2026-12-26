import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'jarSize', label: 'Jar Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'painting', label: 'Painting', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'voyage', label: 'Voyage', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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
  /** Ornament on the body, for example of a knitted jumper: `at` gives a place along the back (0 to 1) and across it */
  weave?: (pen: Pen, at: (along: number, across: number) => Dot) => void;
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
  if (wear.weave && pixel > 24) pen.clip(shape, () => wear.weave?.(pen, at));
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

// ── The colours of the scene ─────────

interface Kit {
  look: Look;
  /** Strong colours for cloth and paint */
  colors: readonly string[];
  /** The palette's colour closest to a hue, from dark (0) to light (100) */
  tint: (hue: number, lightness: number, most?: number) => string;
  /** Outlines, eyes */
  line: string;
  red: string;
  gold: string;
  green: string;
  brown: string;
  blue: string;
  coal: string;
}

function kitOf(look: Look): Kit {
  const tint = (hue: number, lightness: number, most?: number) => vivid(look, hue, lightness, most);
  return {
    look,
    colors: look.brights,
    tint,
    line: deep(look, look.ink, 0),
    red: tint(6, 48, 62),
    gold: tint(44, 62, 68),
    green: tint(135, 36, 42),
    brown: tint(26, 36, 40),
    blue: tint(212, 42, 48),
    coal: lerpColor(look.ink, look.pale, 0.14),
  };
}

/** One of the colours, whatever the number */
const colorAt = ({ colors }: Kit, i: number) => colors[wrap(i, colors.length)];

function drawGoat(pen: Pen, { look, line, tint }: Kit, fur: string) {
  for (const x of [-0.3, 0.14]) pen.limb(deep(look, fur, 0.28), [[x, -0.4], [x + 0.03, -0.02]], [0.06, 0.035]);
  pen.limb(fur, [[-0.42, -0.62], [-0.54, -0.76]], [0.06, 0.03]);
  pen.blob(fur, [[-0.46, -0.6], [-0.2, -0.76], [0.2, -0.72], [0.36, -0.5], [0.16, -0.32], [-0.36, -0.34]]);
  for (const x of [-0.38, 0.22]) pen.limb(fur, [[x, -0.42], [x, -0.03]], [0.075, 0.04]);
  pen.limb(fur, [[0.22, -0.6], [0.42, -0.84]], [0.14, 0.1]);
  for (const k of [0, 0.08]) pen.limb(tint(40, 78, 30), [[0.4 + k, -0.96], [0.32 + k, -1.12], [0.16 + k, -1.18]], [0.032, 0.026, 0.01]);
  pen.blob(fur, [[0.32, -0.98], [0.5, -0.98], [0.72, -0.8], [0.68, -0.7], [0.48, -0.74], [0.34, -0.84]]);
  pen.blob(deep(look, fur, 0.25), [[0.36, -0.94], [0.2, -0.86], [0.24, -0.76], [0.38, -0.84]]);
  pen.disc(line, 0.52, -0.87, 0.028);
  pen.limb(deep(look, fur, 0.2), [[0.58, -0.7], [0.55, -0.56]], [0.035, 0.012]);
}

/** A pen at the middle of the picture, and half of the picture's size in its units. The caller restores the context. */
function stageOf(ctx: Ctx, { width, height }: PatternOptions, look: Look, unit: number, rim = 0.026) {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

// ── The stage ─────────

interface Stage extends Kit {
  pen: Pen;
  /** Half of the picture's size in drawing units */
  halfX: number;
  halfY: number;
  /** One of the strong colours, turned by the seed */
  at: (i: number) => string;
  /** A colour that stands out from another one */
  on: (behind: string, i?: number) => string;
  /** The clothes of the person with this number */
  wearAt: (n: number, behind?: string) => Wear;
  /** The random numbers of a place */
  own: (count: number, ...place: number[]) => number[];
}

/** Draws three numbers from `rand`. The caller restores the context. */
function stageFor(ctx: Ctx, options: PatternOptions, colors: { bg: string; fgColors: readonly string[] }, unit: number, rim: number): Stage {
  const look = lookOf(colors.bg, colors.fgColors);
  const kit = kitOf(look);
  const [turn] = rolls(forkRand(options.rand), 1);
  const placeAt = forkPlaces(options.rand);
  const wearAt = forkPlaces(options.rand);
  const first = Math.floor(turn * 30);
  return {
    ...kit,
    ...stageOf(ctx, options, look, unit, rim),
    at: (i) => colorAt(kit, i + first),
    on: (behind, i = 0) => distinct(behind, [colorAt(kit, i + first + 1), look.pale, kit.gold, kit.coal], 120),
    wearAt: (n, behind = look.bg) => wearOf(look, wearAt(n, 3), behind, kit.colors),
    own: (count, ...place) => rolls(placeAt(...place), count),
  };
}

/** The whole numbers whose places, `step` apart from `from`, can show between -half and half */
function placesIn(half: number, from: number, step: number, margin: number): number[] {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
}

/** A colour for a surface: light by day, dark at night, and a mix of the two ends when there is only one colour */
function ground({ look, tint }: Kit, hue: number, day: number, dark: number, most = 48): string {
  const { ink, pale, night, single } = look;
  return single ? lerpColor(ink, pale, (night ? dark * 0.8 : 24 + day * 0.74) / 100) : tint(hue, night ? dark : day, most);
}

// ── Poses ─────────

const STAND: Pose = { hip: [0, -0.44], neck: [0, -0.78], hands: [[-0.2, -0.5], [0.2, -0.5]], feet: [[-0.08, 0], [0.08, 0]], face: 0 };
const WALK: Pose = { hip: [0, -0.44], neck: [0.03, -0.78], hands: [[0.2, -0.54], [-0.16, -0.5]], feet: [[-0.17, -0.01], [0.15, 0]], face: 1 };
const RUN: Pose = { hip: [0, -0.46], neck: [0.12, -0.78], hands: [[0.38, -0.68], [-0.2, -0.62]], feet: [[-0.34, -0.16], [0.24, -0.02]], face: 1, mood: 'open' };
const CHEER: Pose = { hip: [0, -0.44], neck: [0, -0.78], hands: [[-0.24, -1.0], [0.24, -1.0]], feet: [[-0.1, 0], [0.1, 0]], face: 0, arms: [-1, 1], mood: 'laugh' };
/** On a seat at y = 0 */
const SIT: Pose = { hip: [0, -0.06], neck: [-0.02, -0.41], hands: [[0.22, -0.12], [0.2, -0.16]], feet: [[0.3, 0.32], [0.24, 0.34]], face: 1 };
const posed = (base: Pose, change: Partial<Pose>): Pose => ({ ...base, ...change });

/** A person with the feet at (x, y) */
const person = (pen: Pen, wear: Wear, x: number, y: number, size: number, pose: Pose, extra: Extras = {}, mirror = false) =>
  pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), 0, mirror);

/** The numbers from 0 to count - 1 in an order that belongs to `roll` */
function orderOf(count: number, roll: number): number[] {
  const list = Array.from({ length: count }, (_, i) => i);
  let state = Math.floor(roll * 233280);
  for (let i = count - 1; i > 0; i--) {
    state = (state * 9301 + 49297) % 233280;
    const j = Math.floor((state / 233280) * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

// ── Figures painted on the jars: one unit high, one colour, the ground is y = 0 ─────────

type Figure = (pen: Pen, color: string, back: string, k: number) => void;

/** A thin person of long ago, as a shadow */
function shade(pen: Pen, color: string, hip: Dot, neck: Dot, hands: readonly Dot[], feet: readonly Dot[], knees: readonly Dot[]) {
  for (const [i, foot] of feet.entries()) {
    pen.limb(color, [hip, knees[i], foot], [0.085, 0.06, 0.035], 0);
    pen.limb(color, [foot, [foot[0] + 0.12, foot[1]]], [0.035, 0.025], 0);
  }
  pen.limb(color, [neck, hip], [0.12, 0.085], 0);
  for (const hand of hands) pen.limb(color, [neck, elbow(neck, hand, 0.24, 0.24, 1), hand], [0.05, 0.04, 0.03], 0);
  pen.disc(color, neck[0] + 0.02, neck[1] - 0.15, 0.11, 0.12);
  pen.facet(color, [neck[0] + 0.1, neck[1] - 0.2], [neck[0] + 0.2, neck[1] - 0.12], [neck[0] + 0.08, neck[1] - 0.06]);
  pen.disc(color, neck[0] - 0.12, neck[1] - 0.2, 0.06);
}
const beast = (pen: Pen, color: string, long: number, high: number, w: number, runs: boolean) => {
  for (const [x, d] of [[-long, -0.12], [-long + 0.1, 0.1], [long - 0.1, -0.08], [long, 0.14]]) pen.limb(color, [[x, -high], [x + d * (runs ? 1.3 : 0.4), -high * 0.5], [x + d * (runs ? 2 : 0.2), 0]], [w * 0.55, w * 0.34, w * 0.26], 0);
  pen.limb(color, [[-long, -high - 0.02], [0, -high - 0.04], [long, -high - 0.06]], [w, w * 0.8, w], 0);
};

const FIGURES: readonly Figure[] = [
  (pen, color, _, k) => { // They row, and nobody has told them that they are painted
    shade(pen, color, [-0.14, -0.26], [0.04 + (k % 2) * 0.05, -0.62], [[0.3, -0.5]], [[0.26, -0.12]], [[0.1, -0.36]]);
    pen.line(color, 0.045, [0.36, -0.56], [-0.02, 0.0]);
    pen.flat(color, -0.6, -0.16, 1.2, 0.11);
  },
  (pen, color) => shade(pen, color, [0, -0.46], [0.08, -0.76], [[0.4, -0.86], [-0.3, -0.62]], [[-0.34, -0.24], [0.26, -0.02]], [[-0.02, -0.24], [0.24, -0.32]]),
  (pen, color, back) => { // They dance hand in hand
    shade(pen, color, [0, -0.4], [0, -0.72], [[-0.46, -0.84], [0.46, -0.84]], [[-0.12, 0], [0.14, 0]], [[-0.1, -0.2], [0.1, -0.2]]);
    pen.facet(color, [-0.08, -0.52], [0.08, -0.52], [0.26, -0.08], [-0.24, -0.08]);
    pen.line(back, 0.035, [-0.18, -0.18], [0.2, -0.18]);
  },
  (pen, color, back) => { // Horses
    beast(pen, color, 0.26, 0.46, 0.13, true);
    pen.limb(color, [[0.24, -0.5], [0.4, -0.78]], [0.13, 0.08], 0);
    pen.limb(color, [[0.38, -0.82], [0.56, -0.68]], [0.075, 0.05], 0);
    pen.limb(color, [[-0.32, -0.52], [-0.5, -0.4], [-0.52, -0.16]], [0.04, 0.05, 0.02], 0);
    pen.line(back, 0.03, [0.2, -0.76], [0.26, -0.6]);
    pen.facet(color, [0.34, -0.86], [0.38, -1.0], [0.44, -0.86]);
  },
  (pen, color, back, k) => { // Dolphins
    pen.at(0, -0.4 - (k % 2) * 0.12, 1, (p) => {
      p.limb(color, [[-0.48, 0.16], [-0.2, -0.14], [0.2, -0.12], [0.48, 0.14]], [0.03, 0.14, 0.15, 0.03], 0);
      p.facet(color, [-0.44, 0.12], [-0.66, 0.14], [-0.52, 0.34]);
      p.facet(color, [-0.1, -0.24], [-0.1, -0.44], [0.12, -0.24]);
      p.disc(back, 0.26, -0.08, 0.03);
    });
  },
  (pen, color, back) => { // An octopus looks out
    for (let s = -3; s <= 3; s++) if (s) pen.limb(color, [[s * 0.05, -0.44], [s * 0.15, -0.16 - Math.abs(s) * 0.06], [s * 0.19, -0.02 - Math.abs(s) * 0.12], [s * 0.13, -0.02 - Math.abs(s) * 0.05]], [0.06, 0.045, 0.035, 0.02], 0);
    pen.disc(color, 0, -0.62, 0.21, 0.26);
    for (const s of [-1, 1]) {
      pen.disc(back, s * 0.09, -0.56, 0.06);
      pen.disc(color, s * 0.09, -0.56, 0.028);
    }
  },
  (pen, color, back) => { // Cranes
    for (const x of [-0.05, 0.08]) pen.line(color, 0.035, [x, -0.4], [x, 0], [x + 0.09, 0]);
    pen.limb(color, [[-0.36, -0.38], [0.0, -0.46], [0.16, -0.5]], [0.04, 0.13, 0.08], 0);
    pen.limb(color, [[0.14, -0.5], [0.28, -0.72], [0.2, -0.94]], [0.07, 0.035, 0.06], 0);
    pen.facet(color, [0.22, -0.98], [0.5, -0.9], [0.22, -0.88]);
    pen.disc(back, 0.21, -0.95, 0.02);
  },
  (pen, color) => { // Goats
    beast(pen, color, 0.24, 0.4, 0.13, false);
    pen.limb(color, [[0.24, -0.46], [0.4, -0.66]], [0.1, 0.075], 0);
    pen.limb(color, [[0.38, -0.66], [0.54, -0.6]], [0.075, 0.045], 0);
    pen.curve(color, 0.045, [[0.36, -0.72], [0.28, -0.96], [0.08, -0.92]]);
    pen.limb(color, [[0.46, -0.56], [0.44, -0.42]], [0.03, 0.01], 0);
  },
  (pen, color, back, k) => { // One plays the lyre, one listens
    if (k % 2) shade(pen, color, [0, -0.42], [-0.02, -0.74], [[0.2, -1.0], [0.14, -0.5]], [[-0.1, 0], [0.12, 0]], [[-0.08, -0.2], [0.1, -0.2]]);
    else {
      shade(pen, color, [-0.12, -0.3], [-0.1, -0.68], [[0.2, -0.56]], [[0.12, 0]], [[0.14, -0.3]]);
      pen.arc(color, 0.045, 0.26, -0.56, 0.16, -0.5, Math.PI + 0.5);
      for (const x of [0.2, 0.26, 0.32]) pen.line(color, 0.02, [x, -0.74], [x, -0.44]);
      pen.line(back, 0.02, [-0.2, -0.5], [0, -0.46]);
    }
  },
  (pen, color, back, k) => { // Fish
    for (const y of [-0.24, -0.7]) pen.at(((k + (y < -0.5 ? 1 : 0)) % 2) * 0.12, y, 1, (p) => {
      p.disc(color, 0, 0, 0.32, 0.16);
      p.facet(color, [-0.24, 0], [-0.5, -0.17], [-0.42, 0], [-0.5, 0.17]);
      p.disc(back, 0.18, -0.04, 0.035);
      p.arc(back, 0.03, 0.02, 0, 0.12, -1, 1);
    });
  },
  (pen, color, _, k) => { // Three balls are enough
    shade(pen, color, [0, -0.38], [0, -0.68], [[-0.26, -0.7], [0.26, -0.74]], [[-0.12, 0], [0.14, 0]], [[-0.14, -0.2], [0.14, -0.2]]);
    for (const [x, y] of [[-0.24, -0.86], [0.02 + (k % 2) * 0.06, -1.02], [0.28, -0.9]]) pen.disc(color, x, y, 0.055);
  },
  (pen, color, back) => { // A horse with the tail of a fish
    pen.limb(color, [[0.14, -0.5], [-0.06, -0.24], [-0.36, -0.12], [-0.5, -0.4]], [0.14, 0.14, 0.08, 0.025], 0);
    pen.facet(color, [-0.5, -0.36], [-0.68, -0.56], [-0.5, -0.5], [-0.36, -0.6]);
    pen.limb(color, [[0.14, -0.54], [0.26, -0.82]], [0.13, 0.08], 0);
    pen.limb(color, [[0.24, -0.86], [0.44, -0.74]], [0.075, 0.05], 0);
    for (const y of [-0.34, -0.2]) pen.limb(color, [[0.16, -0.44], [0.4, y - 0.1], [0.4, y + 0.1]], [0.05, 0.04, 0.025], 0);
    pen.line(back, 0.03, [-0.04, -0.36], [0.06, -0.2]);
  },
  (pen, color, back) => { // Hares
    beast(pen, color, 0.2, 0.24, 0.12, true);
    pen.disc(color, 0.34, -0.42, 0.11, 0.09);
    for (const d of [0, 0.09]) pen.limb(color, [[0.3 + d, -0.48], [0.16 + d, -0.78]], [0.045, 0.025], 0);
    pen.disc(back, 0.38, -0.44, 0.022);
    pen.disc(color, -0.36, -0.32, 0.06);
  },
];

// ── Jars, one unit high, standing on y = 0 ─────────

/** Half widths from the foot to the lip, at equal steps of the height */
const SHAPES: readonly (readonly number[])[] = [
  [0.13, 0.12, 0.22, 0.31, 0.36, 0.36, 0.28, 0.14, 0.12, 0.13, 0.18],
  [0.17, 0.16, 0.26, 0.36, 0.41, 0.41, 0.36, 0.26, 0.19, 0.18, 0.22],
  [0.05, 0.08, 0.15, 0.22, 0.27, 0.3, 0.31, 0.28, 0.12, 0.1, 0.13],
  [0.22, 0.27, 0.38, 0.42, 0.4, 0.33, 0.26, 0.21, 0.19, 0.2, 0.25],
  [0.13, 0.1, 0.16, 0.24, 0.29, 0.3, 0.27, 0.18, 0.09, 0.1, 0.2],
  [0.15, 0.2, 0.33, 0.4, 0.42, 0.42, 0.39, 0.33, 0.17, 0.15, 0.2],
];
interface Glaze {
  clay: string;
  paint: string;
}
const widthOf = (shape: readonly number[], t: number) => {
  const at = Math.max(0, Math.min(9.999, t * 10));
  return mix(shape[Math.floor(at)], shape[Math.floor(at) + 1], at % 1);
};

function jar(pen: Pen, { clay, paint }: Glaze, kind: number, band: number, scale: number, rows = false) {
  const { look, pixel } = pen;
  const shape = SHAPES[wrap(kind, SHAPES.length)];
  for (const s of [-1, 1]) {
    // The two handles go from the neck to the shoulder
    const [a, b] = [widthOf(shape, 0.88), widthOf(shape, 0.64)];
    pen.limb(paint === look.pale ? deep(look, clay, 0.2) : paint, [[s * a * 0.8, -0.9], [s * (b + 0.02), -0.94], [s * (b + 0.05), -0.78], [s * b * 0.9, -0.63]], [0.026, 0.028, 0.028, 0.026]);
  }
  const outline: Dot[] = [...shape.map((w, i): Dot => [-w, -i / 10]), ...[...shape].reverse().map((w, i): Dot => [w, -(10 - i) / 10])];
  const trace = (c: Ctx) => {
    c.moveTo(...outline[0]);
    for (let i = 1; i < 11; i++) {
      const [p, q] = [outline[i - 1], outline[i]];
      c.bezierCurveTo(p[0], p[1] - 0.05, q[0], q[1] + 0.05, ...q);
    }
    for (let i = 11; i < 22; i++) {
      const [p, q] = [outline[i - 1], outline[i]];
      if (i === 11) c.lineTo(...q);
      else c.bezierCurveTo(p[0], p[1] + 0.05, q[0], q[1] - 0.05, ...q);
    }
    c.closePath();
  };
  pen.form(clay, trace);
  const [low, high] = [0.29, 0.62];
  pen.clip(trace, () => {
    // Rays at the foot, a pattern at the neck
    pen.flat(paint, -0.5, -0.045, 1, 0.05);
    if (pixel > 34) for (let k = -4; k <= 4; k++) pen.facet(paint, [k * 0.095 - 0.045, -0.06], [k * 0.13, -low + 0.05], [k * 0.095 + 0.045, -0.06]);
    for (const y of [low - 0.015, high]) pen.flat(paint, -0.5, -y - 0.028, 1, 0.028);
    if (pixel > 34) for (let k = -6; k <= 6; k++) {
      if (kind % 3 === 0) pen.limb(paint, [[k * 0.075, -high - 0.05], [k * 0.07, -high - 0.11]], [0.02, 0.012], 0);
      else if (kind % 3 === 1) pen.disc(paint, k * 0.085, -high - 0.075, 0.024);
      else pen.line(paint, 0.018, [k * 0.08, -high - 0.05], [k * 0.08 + 0.04, -high - 0.11], [k * 0.08 + 0.08, -high - 0.05]);
      if (Math.abs(k) < 4) pen.line(paint, 0.02, [k * 0.06, -0.8], [k * 0.06, -0.92]);
    }
    pen.flat(paint, -0.5, -1.02, 1, 0.055);
    const size = 0.3 * scale;
    const step = size * 1.02;
    for (let k = -3; k <= 3; k++) pen.at(k * step + 0.02, -low - 0.022, size, (p) => FIGURES[wrap(band, FIGURES.length)](p, paint, clay, k + 4));
    // The jar is round
    pen.poly(withAlpha(look.pale, 0.28), [[-0.27, -0.66], [-0.2, -0.68], [-0.24, -0.3], [-0.31, -0.32]], 0);
    pen.stroke(withAlpha(look.ink, 0.16), 0.1, (c) => { c.moveTo(widthOf(shape, 0.2) + 0.01, -0.2); for (let t = 3; t < 8; t++) c.lineTo(widthOf(shape, t / 10) + 0.01, -t / 10); });
  });
  if (rows) for (const [k, s] of [-1, 1, -1, 1].entries()) {
    // Their oars reach out of the picture
    const from: Dot = [s * widthOf(shape, 0.42), -0.42 + (k >> 1) * 0.07];
    pen.limb(paint, [from, [from[0] + s * 0.17, from[1] + 0.17]], [0.014, 0.012], 0.008);
    pen.ball(paint, from[0] + s * 0.19, from[1] + 0.19, 0.05, 0.026, s * 0.8, 0.008);
  }
}

// ── Guests ─────────

/** The mouth of a jar is at (0, 0) and about 0.6 wide */
type Guest = (pen: Pen, stage: Stage, wear: Wear, n: number) => void;
const GUESTS: readonly Guest[] = [
  (pen, stage, wear) => { // The philosopher thinks best in a jar
    pen.blob(stage.look.pale, [[-0.3, 0.06], [-0.32, -0.2], [0, -0.34], [0.32, -0.2], [0.3, 0.06]]);
    pen.line(stage.at(1), 0.05, [-0.28, -0.2], [0.14, 0.04]);
    pen.limb(wear.skin, [[0.24, -0.16], [0.42, -0.4], [0.34, -0.7]], [0.06, 0.05, 0.045]);
    pen.limb(wear.skin, [[0.34, -0.7], [0.34, -0.86]], [0.028, 0.024]);
    pen.at(0, -0.56, 0.24, (p) => drawHead(p, { ...wear, style: 6, hat: 'none', hair: lerpColor(stage.look.ink, stage.look.pale, 0.8) }, 0, 'open'), -0.06, false, 0.12);
  },
  (pen, stage) => { // Olives, where there should be fish
    for (const [x, y] of [[-0.2, -0.05], [0, -0.05], [0.2, -0.05], [-0.1, -0.19], [0.1, -0.19], [0, -0.32], [0.42, 0.3], [-0.4, 0.5]]) {
      pen.ball(stage.green, x, y, 0.11, 0.085, 0.4);
      pen.disc(stage.red, x + 0.05, y - 0.01, 0.026);
    }
  },
  (pen, stage, _, n) => { // The front half of the cat
    const fur = n % 2 ? stage.tint(28, 62, 54) : stage.coal;
    for (const s of [-1, 1]) pen.limb(fur, [[s * 0.14, -0.08], [s * 0.2, 0.14]], [0.075, 0.07]);
    pen.blob(fur, [[-0.22, 0.02], [-0.18, -0.3], [0.18, -0.3], [0.22, 0.02]]);
    pen.at(0, 0.3, 0.86, (p) => {
      for (const s of [-1, 1]) p.poly(fur, [[s * 0.28, -0.8], [s * 0.26, -1.12], [s * 0.05, -0.96]]);
      p.ball(fur, 0, -0.76, 0.3, 0.25);
      const eye = distinct(fur, [stage.look.ink, stage.gold], 90);
      for (const s of [-1, 1]) {
        p.disc(eye, s * 0.12, -0.78, 0.035, 0.05);
        for (const d of [-0.03, 0.03]) p.line(eye, 0.016, [s * 0.16, -0.68 + d * 0.5], [s * 0.36, -0.7 + d * 2]);
      }
      p.arc(eye, 0.024, 0, -0.71, 0.06, 0.2, 2.9);
    });
  },
  (pen, stage, _, n) => { // Its other half has the next jar
    const fur = (n - 1) % 2 ? stage.tint(28, 62, 54) : stage.coal;
    pen.limb(fur, [[0, 0.05], [0.04, -0.36], [-0.12, -0.6], [0.06, -0.84]], [0.085, 0.08, 0.075, 0.06]);
    for (const s of [-1, 1]) pen.limb(fur, [[s * 0.2, 0.02], [s * 0.3, -0.24]], [0.07, 0.075]);
  },
  (pen, stage, wear) => { // A stowaway
    for (const s of [-1, 1]) pen.ball(wear.skin, s * 0.24, 0.0, 0.07, 0.055);
    pen.at(0, -0.2, 0.25, (p) => drawHead(p, { ...wear, hat: 'none' }, 0, 'shut'), 0, false, 0.12);
    pen.ball(stage.at(0), 0, -0.44, 0.24, 0.05);
    pen.ball(stage.at(0), 0, -0.52, 0.07, 0.05);
  },
];

/** It pays with a pearl */
function octopus(pen: Pen, stage: Stage) {
  const color = stage.tint(335, 56, 50);
  for (const [k, end] of ([[-0.8, 0.3], [-0.56, 0.56], [0.5, 0.54], [0.2, 0.62]] as const).entries()) pen.limb(color, [[k < 2 ? -0.18 : 0.18, 0], [end[0] * 0.8, end[1] - 0.36], [end[0], end[1]], [end[0] - 0.1, end[1] - 0.12]], [0.12, 0.09, 0.06, 0.03]);
  pen.limb(color, [[0.2, -0.04], [0.5, 0.0], [0.66, -0.4], [0.62, -0.62]], [0.12, 0.09, 0.06, 0.045]);
  pen.ball(stage.look.pale, 0.62, -0.76, 0.13);
  for (const [a, b] of [[-0.24, -0.92], [0, -1.02], [0.24, -0.92]]) pen.line(stage.gold, 0.035, [0.62 + a * 0.8, -0.76 + (b + 0.76) * 0.9], [0.62 + a * 1.2, -0.76 + (b + 0.76) * 1.5]);
  pen.blob(color, [[-0.32, 0.1], [-0.4, -0.36], [-0.24, -0.76], [0.06, -0.84], [0.32, -0.6], [0.38, -0.2], [0.3, 0.12]]);
  for (const [x, y] of [[-0.2, -0.6], [0.0, -0.7], [-0.28, -0.42]]) pen.disc(light(stage.look, color, 0.4), x, y, 0.05);
  for (const s of [-1, 1]) {
    pen.disc(stage.look.pale, 0.04 + s * 0.14, -0.28, 0.085, 0.1);
    pen.disc(stage.look.ink, 0.07 + s * 0.14, -0.27, 0.045, 0.06);
  }
  pen.arc(stage.look.ink, 0.04, 0.05, -0.12, 0.1, 0.2, 2.9);
}

function dolphin(pen: Pen, stage: Stage) {
  const color = seaGrey(stage);
  pen.poly(color, [[-0.92, 0.36], [-1.2, 0.3], [-1.06, 0.68], [-0.84, 0.5]]);
  pen.poly(color, [[-0.1, -0.36], [-0.16, -0.72], [0.22, -0.34]]);
  const body: Dot[] = [[-0.96, 0.42], [-0.5, -0.16], [0.1, -0.4], [0.56, -0.24], [0.76, 0.0], [1.04, 0.14], [0.76, 0.2], [0.4, 0.2], [-0.2, 0.06], [-0.6, 0.26]];
  pen.blob(color, body);
  pen.clip((c) => traceSmooth(c, body), () => pen.curve(stage.look.pale, 0.16, [[-0.6, 0.3], [-0.2, 0.12], [0.4, 0.24], [0.9, 0.24]]));
  pen.disc(stage.look.ink, 0.56, -0.06, 0.04);
  pen.limb(color, [[0.1, 0.06], [-0.04, 0.36]], [0.1, 0.03]);
}
const seaGrey = ({ look, tint }: Stage) => (look.single ? lerpColor(look.ink, look.pale, 0.5) : tint(214, 40, 34));

/** A wave with its curl */
function curl(pen: Pen, color: string, foam: string, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    const points: Dot[] = [[-0.78, 0.4], [-0.34, 0.12], [-0.06, -0.3], [0.3, -0.42], [0.52, -0.16], [0.36, 0.06], [0.16, -0.06], [0.24, -0.18]];
    p.limb(color, points, [0.34, 0.3, 0.2, 0.13, 0.11, 0.09, 0.06, 0.035]);
    p.curve(foam, 0.05, [[-0.62, 0.16], [-0.34, -0.1], [-0.12, -0.4], [0.3, -0.48], [0.56, -0.2]]);
  });
}

// scheme-mode: semantic — sky and hold from bg, sea from the bluest tone, clay and wood from warm tones, foregrounds for sails and clothes
export const amphoraShipCargo: PatternGenerator = {
  name: 'amphora-ship-cargo',
  displayName: 'Amphora Ship Cargo',
  description:
    'A ship full of jars, and everybody wants to ride: a philosopher sits in one, olives are in the wrong one, a cat has two, an octopus pays with a pearl, the painted figures row when no one looks, and the captain feels it.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const jarSize = getParam(options, paramDefs, 'jarSize');
    const painting = getParam(options, paramDefs, 'painting');
    const voyage = getParam(options, paramDefs, 'voyage');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.142, 26);
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const stage = stageFor(ctx, options, colors, unit, 0.026);
    const { pen, halfX, halfY, look, tint, own: rollAt } = stage;
    const { ink, pale, single, night } = look;

    const PLACE = 9.7;
    const ROW = 6;
    const HALF = 4.35;
    const [offX, offY] = [(slideX - 0.5) * PLACE, (slideY - 0.5) * ROW];
    const order = orderOf(FIGURES.length, first);
    const skies = [0, 1].map((k) => ground(stage, pick([42, 24, 190], hue) + k * 18, 86 - k * 4, 16 + k * 4, 34));
    const seas = [0, 1, 2].map((k) => (single ? lerpColor(ink, pale, (night ? 0.36 : 0.6) - k * 0.1) : tint(208 + k * 6, (night ? 46 : 58) - k * 10, 46)));
    const wood = single ? lerpColor(ink, pale, 0.5) : tint(24, night ? 46 : 44, 44);
    const hold = lerpColor(deep(look, wood, 0.72), ink, 0.2);
    const clay = single ? lerpColor(ink, pale, 0.7) : tint(20, 60, 52);
    const glazes: readonly Glaze[] = [
      { clay, paint: stage.coal },
      { clay: pale, paint: single ? lerpColor(ink, pale, 0.3) : stage.red },
      { clay: single ? lerpColor(ink, pale, 0.4) : tint(8, 42, 56), paint: pale },
      { clay: single ? lerpColor(ink, pale, 0.86) : stage.gold, paint: single ? stage.coal : tint(212, 30, 50) },
      { clay: single ? lerpColor(ink, pale, 0.56) : tint(204, 40, 46), paint: pale },
      { clay: lerpColor(pale, stage.gold, 0.22), paint: single ? lerpColor(ink, pale, 0.24) : tint(285, 34, 44) },
    ];
    pen.flat(skies[0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (const row of placesIn(halfY, offY, ROW, 6)) {
      const y = offY + row * ROW;
      const shift = offX + wrap(row, 2) * PLACE * 0.5;
      const sky = skies[wrap(row, 2)];
      // Clouds hide where the sea of the ships behind ends
      const clouds = placesIn(halfX, shift, 0.9, 1);
      pen.form(sky, (c) => {
        c.moveTo(shift + clouds[0] * 0.9 - 0.45, y);
        for (const i of clouds) c.ellipse(shift + i * 0.9, y - ROW + 1.62, 0.45, 0.2 + (wrap(i, 3) === 0 ? 0.12 : 0), 0, Math.PI, TAU);
        c.lineTo(shift + (clouds[clouds.length - 1] + 0.5) * 0.9, y);
        c.closePath();
      });
      const seen = placesIn(halfX, shift, PLACE, HALF + 1.6);
      for (const i of placesIn(halfX, shift + PLACE / 2, PLACE, 1.4)) {
        // Between two ships are the sun or an island with a temple
        const x = shift + (i + 0.5) * PLACE;
        if (wrap(i + row, 2)) {
          pen.ball(stage.gold, x, y - 3.3, 0.72);
          for (let k = 0; k < 14; k++) pen.limb(stage.gold, [polar(0.88, k * 0.4488, x, y - 3.3), polar(1.12, k * 0.4488, x, y - 3.3)], [0.05, 0.03], 0.02);
        } else {
          pen.blob(stage.green, [[x - 1.3, y], [x - 0.9, y - 1.3], [x, y - 1.8], [x + 0.9, y - 1.4], [x + 1.3, y]]);
          for (let k = 0; k < 5; k++) pen.box(pale, x - 0.62 + k * 0.28, y - 2.5, 0.13, 0.8, 0.02);
          pen.box(pale, x - 0.76, y - 1.76, 1.52, 0.14);
          pen.poly(pale, [[x - 0.8, y - 2.48], [x, y - 2.98], [x + 0.8, y - 2.48]]);
        }
        for (const [k, dx, dy] of [[0, -0.9, -4.1], [1, 0.8, -4.3], [2, 0.3, -3.9]]) if (rollAt(3, i, row, 3)[k] < voyage) pen.curve(deep(look, sky, night ? -0.4 : 0.6), 0.05, [[x + dx - 0.3, y + dy - 0.1], [x + dx - 0.12, y + dy - 0.16], [x + dx, y + dy], [x + dx + 0.12, y + dy - 0.16], [x + dx + 0.3, y + dy - 0.1]]);
      }
      const waveRow = (level: number, k: number, size: number) => {
        const step = 1.12 * size;
        const start = offX + k * 0.5 + row * 0.37;
        pen.flat(seas[k], -halfX - 0.1, y + level + 0.2 * size, halfX * 2 + 0.2, 1.7);
        for (const j of placesIn(halfX, start, step, step)) curl(pen, seas[k], pale, start + j * step, y + level, size * (0.86 + voyage * 0.16));
      };
      waveRow(-0.12, 0, 1);

      for (const i of seen) {
        const own = rollAt(24, i, row);
        const n = i * 7 + row * 5;
        const x = shift + i * PLACE;
        const flip = wrap(i + row, 2) === 1;
        pen.at(x, y, 1, (p) => {
          const DECK = -1.78;
          /** The floor of the hold */
          const floor = (u: number) => 0.34 - (u / 3.4) ** 2 * 0.36;
          // Mast and sail
          p.limb(wood, [[0.2, DECK], [0.2, -5.0]], [0.09, 0.06]);
          const sail: Dot[] = [[-1.9, -4.62], [0.2, -4.74], [2.3, -4.62], [2.46, -3.9], [2.2, -3.12], [0.2, -2.92], [-1.8, -3.12], [-1.72, -3.9]];
          const color = single ? lerpColor(ink, pale, 0.74) : stage.at(n);
          const mark = distinct(color, [pale, stage.gold, ink], 110);
          p.blob(color, sail);
          p.clip((c) => traceSmooth(c, sail), () => {
            if (wrap(n, 3) === 0) for (let k = 0; k < 5; k++) p.flat(mark, -1.9 + k * 0.95, -5, 0.42, 2.4);
            else if (wrap(n, 3) === 1) for (const y0 of [-4.4, -3.8, -3.2]) p.curve(mark, 0.2, [[-2, y0 - 0.1], [0.2, y0 + 0.08], [2.6, y0 - 0.1]]);
            else p.at(0.3, -3.1, 1.36, (q) => FIGURES[5](q, mark, color, 0));
            for (const u of [-0.8, 1.2]) p.curve(deep(look, color, 0.24), 0.03, [[u, -4.8], [u + 0.14, -3.9], [u, -2.9]]);
          });
          p.limb(wood, [[-2.1, -4.66], [0.2, -4.78], [2.5, -4.66]], [0.05, 0.07, 0.05]);
          for (const [a, b] of [[[-1.8, -3.12], [-3.1, DECK]], [[2.2, -3.12], [3.2, DECK]]] as [Dot, Dot][]) p.line(deep(look, wood, 0.3), 0.03, a, b);
          // The hull, open so that we see the hold
          const hull: Dot[] = [[-HALF, -2.7], [-3.95, -1.86], [-3.4, DECK], [3.4, DECK], [4.0, -1.9], [HALF, -2.9], [4.62, -2.7], [4.4, -1.4], [3.6, -0.1], [2.0, 0.62], [0, 0.74], [-2.0, 0.62], [-3.6, -0.1], [-4.4, -1.3], [-4.66, -2.5]];
          const trace = (c: Ctx) => {
            for (const point of hull) c.lineTo(...point);
            c.closePath();
          };
          p.form(wood, trace);
          p.clip(trace, () => {
            for (let k = 0; k < 5; k++) p.curve(deep(look, wood, 0.3), 0.035, [[-4.6, -2.3 + k * 0.42], [-3.2, -0.9 + k * 0.42], [0, -0.3 + k * 0.42], [3.2, -0.9 + k * 0.42], [4.6, -2.4 + k * 0.42]]);
            p.curve(stage.at(n + 2), 0.16, [[-4.7, -1.9], [-3.8, -0.36], [-2, 0.56], [0, 0.7], [2, 0.56], [3.8, -0.36], [4.7, -2.0]]);
          });
          for (const s of [-1, 1]) p.curve(s > 0 ? stage.at(n + 2) : wood, 0.17, [[s * 4.48, -2.6], [s * 4.44, -3.1], [s * 4.1, -3.3], [s * 3.9, -3.02], [s * 4.1, -2.9]]);
          const cut = (c: Ctx) => {
            c.moveTo(-3.26, DECK + 0.1);
            c.lineTo(3.26, DECK + 0.1);
            for (let k = 10; k >= -10; k--) c.lineTo(k * 0.326, floor(k * 0.326) + (Math.abs(k) === 10 ? -0.3 : 0.06));
            c.closePath();
          };
          p.form(hold, cut);
          p.clip(cut, () => {
            for (let k = -4; k <= 4; k++) p.limb(lerpColor(hold, wood, 0.45), [[k * 0.76, DECK], [k * 0.72, 0.5]], [0.05, 0.05], 0);
          });
          // The eye with which the ship finds its way
          p.ball(pale, 3.92, -1.36, 0.27, 0.19, -0.3);
          p.disc(ink, 3.97, -1.36, 0.115);
          p.disc(pale, 4.0, -1.4, 0.035);

          // The jars
          const count = Math.max(4, Math.round(6 / jarSize));
          const step = 6.1 / count;
          const guest = (k: number) => wrap(k + n, 6);
          for (let k = 0; k < count; k++) {
            const u = (k - (count - 1) / 2) * step;
            const kind = wrap(k * 5 + n, SHAPES.length);
            const glaze = glazes[wrap(k * 5 + n * 2, glazes.length)];
            const who = guest(k);
            const taken = who < 5 && (who < 2 || who === 4 ? own[k] < 0.4 + voyage * 0.6 : true);
            const high = Math.min(1.94, 1.86 * jarSize) * (taken ? (who === 0 ? 0.58 : 0.74) : 0.95 - (k % 2) * 0.05);
            const by = floor(u);
            p.at(u, by, 1, (q) => {
              if (taken) q.ball(hold, 0, -high, 0.3, 0.05, 0, 0);
              const wide = Math.min(1.24, (step * 1.08) / high);
              q.at(0, 0, high, (r) => {
                r.ctx.scale(wide, 1);
                jar(r, glaze, kind, order[wrap(k * 5 + n * 3, FIGURES.length)], painting, order[wrap(k * 5 + n * 3, FIGURES.length)] === 0);
              }, 0, false, 0.017);
              if (taken) q.at(0, -high - 0.01, Math.min(0.72, step * 0.72), (r) => {
                r.clip((c) => c.rect(-2, -3, 4, who === 1 || who === 2 ? 5 : 3.05), () => GUESTS[who](r, stage, stage.wearAt(n * 3 + k, hold), n + k));
              });
            });
          }
          // Deck and rail
          p.box(light(look, wood, 0.26), -3.5, DECK - 0.04, 7.0, 0.16, 0.05);

          // Crew and passengers
          const wear = (k: number): Wear => ({ ...stage.wearAt(n * 11 + k, sky), hat: pick(['band', 'none', 'cap', 'scarf'] as const, own[8 + (k % 6)]) });
          const deck = DECK - 0.02;
          // The captain holds the oar and has a feeling
          p.limb(wood, [[-3.35, -2.9], [-4.3, 0.1]], [0.05, 0.05]);
          p.blob(wood, [[-4.14, -0.3], [-4.02, 0.4], [-4.44, 0.66], [-4.6, 0.0]]);
          person(p, { ...wear(0), hat: 'none', style: 6, legs: 'skirt', build: 1.3, cloth: 3 }, -3.1, deck, 1.5, posed(STAND, { hands: [[-0.2, -0.62], [0.06, -0.52]], arms: [-1, -1], mood: 'open' }), {
            head: (q) => {
              for (const s of [-1, 1]) {
                q.disc(pale, s * 0.36, -0.06, 0.2);
                q.disc(ink, s * 0.36 + 0.04, 0.0, 0.1);
              }
              q.poly(stage.red, [[-0.9, -0.62], [0, -1.7], [0.9, -0.62]]);
            },
          });
          person(p, wear(1), -2.2, deck, 1.34, posed(CHEER, { face: 1, hands: [[-0.2, -1.0], [0.24, -0.84]], mood: 'open' }));
          person(p, { ...wear(2), legs: 'skirt' }, -1.32, deck, 1.38, posed(WALK, { hands: [[0.16, -0.96], [-0.02, -1.0]] }), { head: (q) => q.at(0.1, -0.98, 4.2, (r) => jar(r, glazes[wrap(n, 6)], 1, 4, 1), 0, false, 0.016) });
          if (own[14] < 0.3 + voyage) p.at(-0.42, deck, 0.92, (q) => drawGoat(q, stage, pale));
          const two = wear(3);
          person(p, { ...two, legs: 'skirt', style: 1 }, 0.82, deck - 0.3, 1.3, posed(SIT, { hands: [[0.24, -0.32], [0.17, -0.2]], feet: [[0.26, 0.2], [0.2, 0.22]], mood: 'open' }), {
            held: [null, (q) => {
              q.arc(stage.gold, 0.03, 0.08, -0.08, 0.1, -0.6, Math.PI + 0.6);
              for (const d of [0.04, 0.08, 0.12]) q.line(stage.gold, 0.01, [d, -0.18], [d, -0.02]);
            }],
          });
          p.box(stage.brown, 0.56, deck - 0.3, 0.44, 0.3, 0.04);
          person(p, { ...wear(4), child: true }, 1.68, deck, 1.26, posed(RUN, { mood: 'laugh' }));
          // The one with the purse looks at the pearl
          person(p, { ...wear(5), build: 1.25 }, 2.72, deck, 1.42, posed(STAND, { face: 1, neck: [0.06, -0.76], hands: [[0.34, -0.6], [0.14, -0.44]], mood: 'laugh' }), {
            held: [null, (q) => q.ball(stage.gold, 0.02, 0.06, 0.07, 0.08)],
          });
          if (!flip && own[15] < 0.25 + voyage) p.at(4.36, -0.5, 0.86, (q) => octopus(q, stage), 0, true);
          if (own[16] < voyage) p.at(-0.5, -4.84, 0.44, (q) => drawBird(q, pale, stage.coal, stage.gold));
        }, Math.sin(n) * 0.035 * voyage, flip);
      }
      waveRow(0.98, 1, 1.1);
      // Dolphins jump beside the ships
      for (const i of placesIn(halfX, shift + PLACE / 2, PLACE, 1.4)) {
        const x = shift + (i + 0.5) * PLACE;
        if (wrap(i + row, 2) && rollAt(2, i, row, 4)[0] < voyage) pen.at(x, y - 0.42, 0.8, (p) => dolphin(p, stage), -0.16, wrap(i, 2) === 0);
      }
      waveRow(1.46, 2, 1.2);
    }
    ctx.restore();
  },
};
