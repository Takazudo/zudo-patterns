import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'giraffeSize', label: 'Giraffe Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'scarves', label: 'Scarves', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'snowfall', label: 'Snowfall', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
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

/** A soft shadow on the ground */
const shadow = (pen: Pen, x: number, y: number, rx: number, ry = rx * 0.14) => pen.disc(withAlpha(pen.look.ink, 0.22), x, y, rx, ry);

/** A pen at the middle of the picture, and half of the picture's size in its units. The caller restores the context. */
function stageOf(ctx: Ctx, { width, height }: PatternOptions, look: Look, unit: number, rim = 0.026) {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

// ── Knitted scarves ─────────

interface Wool {
  paint: string;
  trim: string;
  third: string;
  sort: number;
}
/** What is knitted at one stitch: the pen stands in the middle of the scarf, x runs along it, half its width is one */
type Knit = (pen: Pen, wool: Wool, n: number) => void;

const KNITS: readonly Knit[] = [
  // Stripes across
  (pen, { trim }, n) => n % 2 && pen.flat(trim, -0.45, -1.2, 0.9, 2.4),
  // Zigzag
  (pen, { trim }, n) => pen.line(trim, 0.32, [-0.5, n % 2 ? 0.55 : -0.55], [0.5, n % 2 ? -0.55 : 0.55]),
  // Dots
  (pen, { trim, third }, n) => pen.disc(n % 3 ? trim : third, 0, n % 2 ? 0.36 : -0.36, 0.3),
  // Stripes along the way
  (pen, { trim, third }) => {
    pen.flat(trim, -0.6, -0.62, 1.2, 0.34);
    pen.flat(third, -0.6, 0.28, 1.2, 0.34);
  },
  // Checks
  (pen, { trim }, n) => pen.flat(trim, -0.52, n % 2 ? -1.1 : 0, 1.04, 1.1),
  // Diamonds
  (pen, { trim, third }, n) => n % 2 ? pen.facet(trim, [-0.85, 0], [0, -0.75], [0.85, 0], [0, 0.75]) : pen.disc(third, 0, 0, 0.16),
  // Hearts
  (pen, { trim }, n) => n % 2 && pen.form(trim, (c) => {
    c.moveTo(0, 0.6);
    c.bezierCurveTo(-1.1, -0.1, -0.5, -0.8, 0, -0.3);
    c.bezierCurveTo(0.5, -0.8, 1.1, -0.1, 0, 0.6);
  }, 0),
  // Snow crystals
  (pen, { trim }, n) => {
    if (n % 2) for (let i = 0; i < 3; i++) pen.line(trim, 0.16, polar(0.62, i * 1.047 + 0.52), polar(-0.62, i * 1.047 + 0.52));
  },
  // Cable
  (pen, { trim }, n) => pen.curve(trim, 0.3, [[-0.55, n % 2 ? -0.4 : 0.4], [0, 0], [0.55, n % 2 ? 0.4 : -0.4]]),
  // Blocks of three colours
  (pen, { trim, third }, n) => n % 6 > 1 && pen.flat(n % 6 > 3 ? trim : third, -0.55, -1.2, 1.1, 2.4),
  // Firs
  (pen, { trim }, n) => n % 2 && pen.facet(trim, [-0.6, 0.62], [0, -0.72], [0.6, 0.62]),
  // Stitches like arrows
  (pen, { trim }) => pen.curve(trim, 0.22, [[-0.3, -0.75], [0.25, 0], [-0.3, 0.75]]),
];

/** A knitted band through the points, with stitches that follow every bend */
function drawKnit(pen: Pen, wool: Wool, points: readonly Dot[], width: number, first = 0, fringe = false) {
  const { look } = pen;
  const fine = sampleLimb(points, [0], 8);
  if (fringe) {
    const [x, y] = fine[fine.length - 1];
    const [px, py] = fine[fine.length - 3];
    pen.at(x, y, 1, (p) => {
      for (const s of [-0.8, -0.3, 0.3, 0.8]) p.line(wool.trim, width * 0.36, [-0.01, s * width], [width * 1.7, s * width * 1.25]);
    }, Math.atan2(y - py, x - px));
  }
  pen.limb(wool.paint, points, points.map(() => width));
  if (pen.pixel * width < 1.6) return;
  const pitch = width * 1.02;
  let left = pitch * 0.5;
  let n = first;
  for (let i = 1; i < fine.length; i++) {
    const [ax, ay] = fine[i - 1];
    const [bx, by] = fine[i];
    const long = Math.hypot(bx - ax, by - ay);
    for (; left < long; left += pitch, n++) pen.at(mix(ax, bx, left / long), mix(ay, by, left / long), width * 0.86, (p) => KNITS[wool.sort](p, wool, n), Math.atan2(by - ay, bx - ax));
    left -= long;
  }
  // A soft shade along the lower edge
  pen.curve(withAlpha(look.ink, 0.12), width * 0.3, fine.filter((_, i) => i % 2 === 0).map(([x, y]): Dot => [x, y + width * 0.62]));
}

// ── Giraffes: feet at y = 0, about 2.7 high, turned to the right ─────────

interface Coat {
  fur: string;
  patch: string;
  /** 0 round, 1 tiles, 2 leaves, 3 small spots */
  marks: number;
}
interface Neck {
  points: readonly Dot[];
  /** Turn of the head, and if it looks back */
  turn: number;
  back?: boolean;
}

const NECKS: readonly Neck[] = [
  { points: [[0.34, -0.78], [0.56, -1.3], [0.56, -1.86], [0.72, -2.36]], turn: 0.1 },
  { points: [[0.34, -0.78], [0.6, -1.24], [0.42, -1.8], [0.02, -2.2]], turn: 0.05, back: true },
  { points: [[0.34, -0.78], [0.5, -1.4], [0.86, -1.86], [1.22, -1.78]], turn: 0.75 },
  { points: [[0.34, -0.78], [0.3, -1.34], [0.62, -1.86], [0.5, -2.46]], turn: -0.16 },
  { points: [[0.34, -0.78], [0.72, -1.2], [0.98, -1.7], [0.9, -2.2]], turn: 0.2, back: true },
];

function neckAt(points: readonly Dot[], width: (t: number) => number) {
  const fine = sampleLimb(points, [0], 10);
  return (t: number) => {
    const at = Math.min(fine.length - 2, Math.max(0, Math.floor(t * (fine.length - 1))));
    const [a, b] = [fine[at], fine[at + 1]];
    const f = t * (fine.length - 1) - at;
    return { x: mix(a[0], b[0], f), y: mix(a[1], b[1], f), turn: Math.atan2(b[1] - a[1], b[0] - a[0]), wide: width(t) };
  };
}

function patchOn(pen: Pen, { patch, marks }: Coat, x: number, y: number, r: number, turn: number) {
  if (marks === 3) pen.disc(patch, x, y, r * 0.72, r * 0.6, turn);
  else pen.at(x, y, r, (p) => {
    if (marks === 0) p.blob(patch, [[-0.9, -0.3], [-0.2, -0.85], [0.8, -0.5], [0.85, 0.45], [0, 0.85], [-0.8, 0.5]], 0);
    else if (marks === 1) p.facet(patch, [-0.95, -0.6], [0.1, -0.95], [0.95, -0.4], [0.75, 0.8], [-0.5, 0.95]);
    else for (const a of [0.2, 1.4, 2.6, 3.9, 5.1]) p.disc(patch, ...polar(0.45, a), 0.5, 0.34, a);
  }, turn);
}

function giraffeHead(pen: Pen, { look, line, tint }: Kit, { fur, patch }: Coat, snowy: string | null, shuts: boolean) {
  const muzzle = light(look, fur, 0.55);
  for (const [x, t] of [[-0.05, -0.3], [0.06, 0.05]]) pen.at(x, -0.1, 1, (h) => {
    h.limb(patch, [[0, 0], [0, -0.17]], [0.026, 0.03]);
    if (snowy) h.ball(snowy, 0, -0.2, 0.06, 0.045, 0, 0.016);
    else h.ball(line, 0, -0.18, 0.04, 0.034, 0, 0.014);
  }, t);
  pen.blob(fur, [[-0.1, -0.06], [-0.3, -0.15], [-0.34, -0.06], [-0.12, 0.03]]);
  pen.blob(fur, [[-0.14, 0.05], [-0.13, -0.1], [0.02, -0.16], [0.16, -0.08], [0.4, 0.02], [0.46, 0.1], [0.4, 0.18], [0.16, 0.15], [0, 0.15]]);
  pen.blob(muzzle, [[0.26, -0.01], [0.42, 0.03], [0.47, 0.1], [0.4, 0.18], [0.26, 0.165]], 0.014);
  pen.disc(line, 0.4, 0.065, 0.015);
  pen.curve(line, 0.016, [[0.45, 0.12], [0.36, 0.13], [0.29, 0.1]]);
  pen.ball(tint(10, 70, 46), 0.18, 0.08, 0.045, 0.032, 0, 0);
  if (shuts) pen.arc(line, 0.022, 0.06, -0.03, 0.05, 0.2, Math.PI - 0.2);
  else {
    pen.disc(look.pale, 0.06, -0.03, 0.05);
    pen.disc(line, 0.07, -0.022, 0.034);
    pen.disc(look.pale, 0.08, -0.034, 0.011);
    pen.arc(line, 0.022, 0.06, -0.025, 0.056, Math.PI + 0.2, TAU - 0.2);
  }
}

interface Dress {
  wool: Wool;
  /** Loops round the neck, from where on it */
  loops: number;
  from: number;
  wind: number;
  tail: number;
}

function drawGiraffe(pen: Pen, kit: Kit, coat: Coat, neck: Neck, dress: Dress | null, snowy: string | null, extra?: (pen: Pen, knot: Dot) => void) {
  const { look } = kit;
  const { fur, patch } = coat;
  const far = deep(look, fur, 0.16);
  for (const [x, tone] of [[-0.3, far], [0.3, far], [-0.42, fur], [0.18, fur]] as const) pen.limb(tone, [[x, -0.5], [x - 0.02, -0.24], [x, 0.1]], [0.07, 0.05, 0.05]);
  pen.limb(fur, [[-0.48, -0.74], [-0.62, -0.56], [-0.6, -0.36]], [0.025, 0.02, 0.02]);
  pen.ball(patch, -0.6, -0.32, 0.035, 0.06, 0, 0.014);
  const body = (c: Ctx) => traceSmooth(c, [[-0.5, -0.7], [-0.2, -0.82], [0.2, -0.94], [0.46, -0.86], [0.46, -0.56], [0.2, -0.38], [-0.3, -0.38], [-0.54, -0.5]]);
  pen.form(fur, body);
  pen.clip(body, () => [[-0.36, -0.64, 0.12], [-0.12, -0.7, 0.11], [0.1, -0.62, 0.12], [-0.24, -0.46, 0.09], [0.0, -0.46, 0.08], [0.32, -0.56, 0.1], [0.18, -0.8, 0.09], [-0.46, -0.48, 0.07], [0.24, -0.42, 0.06]].forEach(([x, y, r]) => patchOn(pen, coat, x, y, r, x * 5)));
  const width = (t: number) => mix(0.175, 0.095, Math.min(1, t * 1.15));
  const at = neckAt(neck.points, width);
  // Mane, neck and its patches
  const mane = Array.from({ length: 12 }, (_, i) => at(0.06 + i * 0.082)).map(({ x, y, turn, wide }): Dot => polar(wide + 0.02, turn - Math.PI / 2, x, y));
  pen.curve(patch, 0.075, mane);
  pen.limb(fur, neck.points, [0, 0.33, 0.66, 1].map(width));
  for (let i = 0; i < 9; i++) {
    const { x, y, turn, wide } = at(0.05 + i * 0.105);
    const side = i % 2 ? 0.36 : -0.36;
    patchOn(pen, coat, ...polar(wide * side, turn + Math.PI / 2, x, y), wide * 0.52, turn + i);
  }
  const top = at(1);
  if (dress) {
    const { wool, loops, from, wind, tail } = dress;
    const knot = at(from + 0.02);
    // The far end blows out from behind the neck
    const flag = (long: number, lift: number): Dot[] => [0, 0.33, 0.66, 1].map((t): Dot => [knot.x - t * long, knot.y + 0.05 + Math.sin(t * 5 + lift * 3) * 0.09 * t * 1.6 + (0.4 - wind) * t * long * 0.8 + lift * t]);
    drawKnit(pen, wool, flag(tail * 0.8, -0.16), 0.075, 1, true);
    for (let i = loops - 1; i >= 0; i--) {
      const { x, y, turn, wide } = at(from + 0.03 + i * 0.062);
      const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
      const out = wide + 0.035;
      const across = (s: number, up: number): Dot => [x - sin * s * out + cos * up, y + cos * s * out + sin * up];
      drawKnit(pen, wool, [across(-1, 0.045), across(0, -0.05), across(1, -0.01)], 0.078, i);
    }
    drawKnit(pen, wool, flag(tail, 0.1), 0.082, 0, true);
    pen.ball(wool.paint, knot.x, knot.y + 0.03, 0.1, 0.085);
    pen.arc(deep(look, wool.paint, 0.35), 0.02, knot.x, knot.y + 0.03, 0.05, 0.4, 2.8);
    extra?.(pen, [knot.x, knot.y]);
  }
  pen.at(top.x, top.y, 1, (p) => giraffeHead(p, kit, coat, snowy, neck.back === true), neck.turn, neck.back);
}

// ── Helpers; feet at y = 0 ─────────

type Helper = (pen: Pen, kit: Kit, wear: Wear, wool: Wool, k: number) => void;

function monkey(pen: Pen, { look, line, tint, brown }: Kit, knits: boolean) {
  const fur = look.single ? lerpColor(look.ink, look.pale, 0.4) : light(look, brown, 0.08);
  const face = tint(26, 76, 40);
  pen.curve(fur, 0.05, [[-0.16, -0.06], [-0.36, -0.02], [-0.44, -0.2], [-0.34, -0.3]]);
  pen.blob(fur, [[-0.2, 0], [-0.19, -0.3], [-0.08, -0.46], [0.1, -0.46], [0.18, -0.3], [0.2, 0]]);
  pen.ball(face, 0.03, -0.2, 0.1, 0.13, 0, 0);
  for (const s of [-1, 1]) pen.limb(fur, [[s * 0.1, -0.06], [s * 0.24, -0.14], [s * 0.26, 0.02]], [0.06, 0.05, 0.045]);
  for (const s of [-1, 1]) pen.ball(face, s * 0.19, -0.6, 0.06);
  pen.ball(fur, 0, -0.6, 0.18, 0.17);
  pen.blob(face, [[-0.12, -0.62], [-0.06, -0.7], [0, -0.66], [0.06, -0.7], [0.12, -0.62], [0.1, -0.5], [0, -0.46], [-0.1, -0.5]], 0);
  for (const s of [-1, 1]) pen.disc(line, s * 0.05, -0.61, 0.02);
  pen.arc(line, 0.016, 0, -0.55, 0.045, 0.3, Math.PI - 0.3);
  if (knits) {
    for (const s of [-1, 1]) pen.line(look.pale, 0.03, [s * 0.2, -0.16], [-s * 0.05, -0.36]);
    for (const s of [-1, 1]) pen.limb(fur, [[s * 0.14, -0.38], [s * 0.24, -0.26], [s * 0.12, -0.22]], [0.045, 0.04, 0.036]);
  } else for (const s of [-1, 1]) pen.limb(fur, [[s * 0.14, -0.38], [s * 0.27, -0.26], [s * 0.26, -0.08]], [0.045, 0.04, 0.036]);
}

const HELPERS: readonly Helper[] = [
  // The monkeys knit as a team
  (pen, kit, _, wool) => {
    const { brown, look } = kit;
    pen.limb(light(look, brown, 0.12), [[-0.9, -0.08], [0.9, -0.1]], [0.1, 0.1]);
    pen.ball(light(look, brown, 0.5), 0.92, -0.1, 0.06, 0.1);
    drawKnit(pen, wool, [[-0.5, -0.3], [-0.24, -0.1], [0.1, -0.16], [0.44, -0.3]], 0.1, 0);
    drawKnit(pen, wool, [[0.0, -0.16], [0.04, 0.06], [-0.2, 0.14], [-0.6, 0.12]], 0.1, 2, true);
    for (const x of [-0.52, 0.48]) pen.at(x, -0.16, 0.95, (p) => monkey(p, kit, true), 0, x > 0);
    for (const [x, tone] of [[0.72, wool.paint], [0.9, wool.trim]] as const) {
      pen.ball(tone, x, 0.12, 0.1);
      pen.arc(deep(look, tone, 0.3), 0.018, x, 0.12, 0.05, 0, 3);
    }
  },
  // One more round, please
  (pen, kit, wear, wool) => {
    const { brown } = kit;
    for (const x of [-0.18, 0.14]) pen.line(brown, 0.05, [x * 1.3, 0.04], [x, -1.0]);
    for (const y of [-0.12, -0.32, -0.52, -0.72, -0.92]) pen.line(brown, 0.04, [-0.21, y], [0.17, y]);
    drawPerson(pen, { ...wear, child: false, hat: 'bobble', sleeve: 1, legs: 'trousers' }, { hip: [-0.02, -1.12], neck: [0.02, -1.46], hands: [[0.24, -1.6], [0.26, -1.5]], feet: [[-0.1, -0.74], [0.06, -0.74]], face: 1, mood: 'smile' });
    drawKnit(pen, wool, [[0.3, -1.58], [0.16, -1.3], [0.42, -0.9], [0.32, -0.4], [0.5, -0.02]], 0.08, 0, true);
  },
  // Carries the end like a train
  (pen, _, wear, wool) => {
    drawKnit(pen, wool, [[0.26, -0.6], [-0.1, -0.5], [-0.46, -0.62], [-0.86, -0.5]], 0.085, 0, true);
    for (const [x, m] of [[0.2, 'laugh'], [-0.48, 'smile']] as const) drawPerson(pen, { ...wear, top: m === 'smile' ? wear.low : wear.top, low: m === 'smile' ? wear.top : wear.low, child: true, hat: 'bobble', sleeve: 1, legs: 'trousers' }, { hip: [x - 0.02, -0.36], neck: [x, -0.63], hands: [[x + 0.14, -0.6], [x + 0.16, -0.54]], feet: [[x - 0.12, 0], [x + 0.12, 0]], face: 1, mood: m });
  },
  // A penguin on a visit finds it warm
  (pen, kit, _, wool) => {
    const { look, coal, gold, line } = kit;
    for (const x of [-0.09, 0.09]) pen.ball(gold, x, 0, 0.1, 0.04);
    pen.blob(coal, [[-0.24, -0.04], [-0.28, -0.4], [-0.18, -0.74], [0, -0.86], [0.18, -0.74], [0.28, -0.4], [0.24, -0.04]]);
    pen.blob(look.pale, [[-0.16, -0.06], [-0.18, -0.36], [-0.1, -0.52], [-0.12, -0.7], [0, -0.66], [0.12, -0.7], [0.1, -0.52], [0.18, -0.36], [0.16, -0.06]], 0);
    for (const s of [-1, 1]) {
      pen.limb(coal, [[s * 0.22, -0.48], [s * 0.38, -0.24]], [0.06, 0.03]);
      pen.disc(line, s * 0.065, -0.68, 0.022);
    }
    pen.facet(gold, [-0.04, -0.63], [0.04, -0.63], [0, -0.55]);
    drawKnit(pen, wool, [[-0.18, -0.52], [0, -0.47], [0.18, -0.52]], 0.06, 0);
    drawKnit(pen, wool, [[0.12, -0.48], [0.18, -0.3], [0.14, -0.14]], 0.055, 1, true);
  },
  // Tea for tall ones
  (pen, kit, wear) => {
    const { gold, look, red } = kit;
    drawPerson(pen, { ...wear, child: false, hat: 'scarf', sleeve: 1, legs: 'skirt' }, { hip: [-0.2, -0.42], neck: [-0.18, -0.76], hands: [[0.08, -0.58], [0.1, -0.52]], feet: [[-0.3, 0], [-0.1, 0]], face: 1, nod: -0.2 });
    pen.box(red, 0.08, -0.62, 0.34, 0.26, [0.02, 0.02, 0.12, 0.12]);
    pen.arc(red, 0.045, 0.44, -0.52, 0.07, -1.4, 1.4);
    pen.box(gold, 0.0, -0.36, 0.5, 0.05, 0.02);
    for (const x of [0.17, 0.32]) pen.curve(look.pale, 0.036, [[x, -0.7], [x + 0.05, -0.8], [x - 0.03, -0.9], [x + 0.04, -1.02]]);
  },
];

/** A flat crown on a forked trunk, with snow; one unit high */
function acacia(pen: Pen, { look, brown }: Kit, leaf: string, snow: string) {
  const bark = light(look, brown, 0.06);
  pen.limb(bark, [[0, 0.1], [0.03, -0.4], [-0.02, -0.66]], [0.055, 0.045, 0.036]);
  pen.limb(bark, [[0.02, -0.4], [0.26, -0.6], [0.38, -0.82]], [0.036, 0.03, 0.02]);
  pen.limb(bark, [[0.0, -0.5], [-0.22, -0.66], [-0.36, -0.82]], [0.036, 0.026, 0.02]);
  for (const [x, y, w] of [[-0.36, -0.86, 0.36], [0.4, -0.88, 0.34], [0, -1.02, 0.46]]) {
    pen.blob(leaf, [[x - w, y + 0.06], [x - w * 0.7, y - 0.1], [x, y - 0.17], [x + w * 0.7, y - 0.1], [x + w, y + 0.06], [x, y + 0.09]]);
    pen.blob(snow, [[x - w * 0.86, y - 0.05], [x - w * 0.6, y - 0.16], [x, y - 0.23], [x + w * 0.6, y - 0.16], [x + w * 0.86, y - 0.05], [x + w * 0.4, y - 0.07], [x + w * 0.1, y - 0.02], [x - w * 0.3, y - 0.09]], 0.016);
  }
}

// scheme-mode: semantic — bg tints the winter air, foregrounds for fur and wool
export const giraffeScarfWeather: PatternGenerator = {
  name: 'giraffe-scarf-weather',
  displayName: 'Giraffe Scarf Weather',
  description:
    'It is winter for the giraffes. Scarves as long as roads are wound round their necks, a team of monkeys knits, one scarf serves three, a bird has booked the knot, the short one wears a sock and the first snow lies on the horns.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const giraffeSize = getParam(options, paramDefs, 'giraffeSize');
    const scarves = getParam(options, paramDefs, 'scarves');
    const snowfall = getParam(options, paramDefs, 'snowfall');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const kit = kitOf(look);
    const { tint } = kit;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.172, 31) * giraffeSize;
    const [slideX, slideY, firstKnit, hue, windy, firstHelper] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.024);

    const cold = pick([208, 226, 190, 262], hue);
    const banks = [0, 1, 2].map((i) => {
      const level = [0.15, 0.9, 0.5][i];
      if (single) return lerpColor(ink, pale, night ? 0.1 + level * 0.14 : 0.56 + level * 0.24);
      return lerpColor(tint(cold + i * 12, night ? 20 + level * 14 : 68 + level * 14, 34), bg, 0.12);
    });
    const snow = night ? lerpColor(pale, tint(cold, 60, 30), 0.14) : pale;
    const coats: Coat[] = [
      [38, 72, 22, 40], [30, 62, 14, 32], [44, 80, 32, 54], [22, 74, 10, 44], [40, 58, 26, 28],
    ].map(([h1, l1, h2, l2], i) => single
      ? { fur: lerpColor(ink, pale, [0.86, 0.7, 0.96, 0.78, 0.62][i]), patch: lerpColor(ink, pale, [0.4, 0.22, 0.5, 0.3, 0.14][i]), marks: [0, 1, 2, 3, 1][i] }
      : { fur: tint(h1, l1, 52), patch: tint(h2, l2, 46), marks: [0, 1, 2, 3, 1][i] });
    const leaf = single ? lerpColor(ink, pale, 0.36) : tint(130, night ? 36 : 40, 34);
    const woolAt = (n: number): Wool => {
      const own = rolls(placeAt(n, 4242), 3);
      const paint = distinct(colorAt(kit, Math.floor(own[0] * 60)), [colorAt(kit, Math.floor(own[1] * 60)), pale], 40);
      const trim = distinct(paint, [pale, kit.gold, kit.coal], 120);
      return { paint, trim, third: distinct(trim, [colorAt(kit, Math.floor(own[2] * 60)), kit.gold, ink], 80), sort: wrap(n + Math.floor(firstKnit * KNITS.length), KNITS.length) };
    };

    const PLACE = 1.72;
    const ROW = 2.44;
    const offX = (slideX - 0.5) * PLACE;
    const offY = (slideY - 0.5) * ROW;
    const step = 0.3;
    const [i0, i1] = [Math.floor(-halfX / step) - 2, Math.ceil(halfX / step) + 2];
    pen.flat(banks[0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (let row = Math.floor((-halfY - offY) / ROW) - 1; offY + row * ROW - 3.6 < halfY; row++) {
      const base = offY + row * ROW;
      const [phase, swell] = rolls(placeAt(row, 90001), 2);
      const ground = (x: number) => base - 0.34 + Math.sin(x * 0.6 + phase * 6.3) * (0.09 + swell * 0.08) + Math.sin(x * 1.1 + phase * 13) * 0.04;
      const shift = offX + wrap(row * 0.5, 1) * PLACE;
      const [from, to] = [Math.floor((-halfX - shift) / PLACE) - 2, Math.ceil((halfX - shift) / PLACE) + 2];
      const bank = banks[wrap(row, 3)];
      pen.form(bank, (c) => {
        for (let i = i0; i <= i1; i++) c.lineTo(i * step, ground(i * step));
        c.lineTo(i1 * step, base + ROW + 0.6);
        c.lineTo(i0 * step, base + ROW + 0.6);
        c.closePath();
      }, 0);
      pen.curve(snow, 0.07, Array.from({ length: i1 - i0 + 1 }, (_, i): Dot => [(i0 + i) * step, ground((i0 + i) * step)]));
      const inside = (x: number) => Math.abs(x) < halfX + 2.2;
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i, 2), 3);
        const x = shift + (i + 0.5) * PLACE + (own[0] - 0.5) * 0.3;
        if (own[1] < 0.55 && inside(x)) pen.at(x, ground(x) + 0.08, 1.3 + own[2] * 0.4, (p) => acacia(p, kit, leaf, snow), 0, own[2] < 0.5);
      }
      // Every group of six has three who share, a short one, and two with a scarf of their own
      const roleOf = (i: number) => wrap(i + row * 2, 6);
      const facts = (i: number) => {
        const own = rolls(placeAt(row, i), 9);
        const x = shift + i * PLACE + (own[0] - 0.5) * 0.24;
        const role = roleOf(i);
        const group = Math.floor((i + row * 2) / 6);
        const n = role < 3 ? group * 7 + row * 5 : i * 5 + row * 3;
        return { own, x, y: ground(x) + 0.3, role, wool: woolAt(n), mirror: role > 2 && own[1] < 0.4, neck: NECKS[role < 3 ? [0, 3, 0][role] : wrap(i * 2 + row, NECKS.length)] };
      };
      for (const layer of [1, 0]) for (let i = from; i <= to; i++) {
        if (wrap(i + row, 2) !== layer) continue;
        const { own, x, y, role, wool, mirror, neck } = facts(i);
        if (!inside(x)) continue;
        const coat = coats[Math.floor(own[2] * coats.length)];
        const snowy = own[3] < 0.3 + snowfall * 0.7 ? snow : null;
        shadow(pen, x, y + 0.06, 0.66);
        if (role === 3) {
          // Too short for a scarf, so it wears a sock
          pen.at(x, y, 0.74, (p) => {
            const short: Neck = { points: [[0.34, -0.78], [0.42, -1.04], [0.44, -1.32], [0.5, -1.6]], turn: 0.05 };
            drawGiraffe(p, kit, coat, short, null, snowy);
            p.limb(wool.paint, [[0.34, -0.78], [0.41, -1.04], [0.45, -1.4]], [0.24, 0.17, 0.15]);
            p.limb(wool.trim, [[0.12, -0.66], [0.34, -0.72], [0.5, -0.6]], [0.1, 0.15, 0.1]);
            for (let n = 0; n < 4; n++) p.at(0.385 + n * 0.018, -0.94 - n * 0.115, 1, (s) => {
              for (const dx of [-0.09, 0, 0.09]) s.at(dx, 0, 0.055, (q) => KNITS[wool.sort](q, wool, n + Math.round(dx * 12) + 3));
            }, 0.1);
            p.limb(wool.trim, [[0.3, -1.42], [0.6, -1.45]], [0.055, 0.055]);
          }, 0, own[1] < 0.5);
          continue;
        }
        const dress: Dress = { wool, loops: Math.round(2 + scarves * 6 + own[4] * 1.5), from: 0.2 + own[5] * 0.14, wind: 0.25 + windy * 0.3, tail: role < 3 ? 0.44 : 0.5 + scarves * 0.7 };
        pen.at(x, y, 1, (p) => drawGiraffe(p, kit, coat, neck, dress, snowy, role === 4 ? (q, [kx, ky]) => q.at(kx + 0.02, ky - 0.02, 1, (nest) => {
          // The knot is taken
          nest.at(0, -0.1, 0.42, (b) => drawBird(b, colorAt(kit, i + 3), kit.brown, kit.gold));
          for (const [a, b] of [[-0.2, 0.02], [-0.17, -0.05], [-0.19, 0.08]]) nest.line(light(look, kit.brown, 0.35), 0.03, [a, b], [-a, b + 0.04]);
        }) : undefined), 0, mirror);
      }
      // One scarf for three: it hangs from neck to neck
      for (let i = from; i <= to; i++) if (roleOf(i) < 2) {
        const [a, b] = [facts(i), facts(i + 1)];
        if (!inside(a.x)) continue;
        const place = ({ x, y, neck }: typeof a, side: number): Dot => {
          const { x: nx, y: ny, wide } = neckAt(neck.points, () => 0.15)(0.42);
          return [x + nx + side * wide, y + ny];
        };
        const [p, q] = [place(a, 0.6), place(b, -0.6)];
        drawKnit(pen, a.wool, [p, [mix(p[0], q[0], 0.28), mix(p[1], q[1], 0.28) + 0.3], [mix(p[0], q[0], 0.68), mix(p[1], q[1], 0.68) + 0.32], q], 0.09, 0);
      }
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i, 3), 4);
        const x = shift + (i + 0.52) * PLACE;
        const k = i * 3 + row * 2 + Math.floor(firstHelper * 60);
        if (own[0] > 0.72 || !inside(x)) continue;
        shadow(pen, x, ground(x) + 0.66, 0.44);
        pen.at(x, ground(x) + 0.64, 0.72, (p) => HELPERS[wrap(k, HELPERS.length)](p, kit, wearOf(look, wearAt(row, i), bank, kit.colors), woolAt(k * 5 + 2), k), 0, own[1] < 0.5);
      }
    }
    // First snow
    const cell = 0.62;
    for (let j = Math.floor(-halfY / cell) - 1; j * cell < halfY + cell; j++) for (let i = Math.floor(-halfX / cell) - 1; i * cell < halfX + cell; i++) {
      const [a, b, c, d] = rolls(placeAt(i, j, 8), 4);
      if (c > snowfall) continue;
      const [x, y] = [(i + a) * cell, (j + b) * cell];
      if (d < 0.8) pen.disc(snow, x, y, 0.024 + d * 0.026);
      else for (let n = 0; n < 3; n++) pen.line(snow, 0.022, polar(0.085, n * 1.047 + a, x, y), polar(-0.085, n * 1.047 + a, x, y));
    }
    ctx.restore();
  },
};
