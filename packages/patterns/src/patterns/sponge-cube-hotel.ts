import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hotelSize', label: 'Hotel Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'depth', label: 'Depth', min: 0.1, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.1, max: 1, step: 0.05, defaultValue: 0.85 },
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

function drawDuck(pen: Pen, body: string, head: string, beak: string) {
  const { look } = pen;
  pen.blob(body, [[-0.6, -0.42], [-0.3, -0.3], [0.1, -0.36], [0.4, -0.3], [0.42, -0.06], [0.1, 0.06], [-0.36, 0.04]]);
  pen.limb(head, [[0.28, -0.24], [0.32, -0.46], [0.34, -0.56]], [0.13, 0.1, 0.15]);
  pen.blob(beak, [[0.46, -0.62], [0.66, -0.56], [0.7, -0.5], [0.46, -0.48]]);
  pen.disc(look.ink, 0.38, -0.62, 0.03);
  pen.blob(deep(look, body, 0.24), [[-0.42, -0.3], [0, -0.28], [0.16, -0.16], [-0.1, -0.04], [-0.32, -0.12]], 0);
}

/** The edge of a hotel. Each side has nine squares, and the middle one is open. */
const EDGE = 3;
const PLACE = 5.95;
const ROW = 5.0;
const WIDE = Math.cos(Math.PI / 6);

/** Three axes at the same angle: x to the lower right, y to the lower left, z up */
const iso = (x: number, y: number, z: number): Dot => [(x - y) * WIDE, (x + y) * 0.5 - z];

type Side = 'top' | 'left' | 'right';
/** A place on one side of the cube, `down` below its surface */
function on(side: Side, u: number, v: number, down = 0): Dot {
  if (side === 'top') return iso(u, v, EDGE - down);
  return side === 'left' ? iso(u, EDGE - down, EDGE - v) : iso(EDGE - down, EDGE - u, EDGE - v);
}

interface Show {
  look: Look;
  colors: readonly string[];
  sky: string;
  gold: string;
  red: string;
  brown: string;
  steel: string;
  coal: string;
  leaf: string;
  water: string;
  lamp: string;
}
interface Tones {
  top: string;
  left: string;
  right: string;
  line: string;
}

// ── Rooms ─────────

/** A square room behind a square opening: a floor, one wall from the side, and the wall at its end */
function drawRoom(pen: Pen, tones: Tones, side: Side, u: number, v: number, s: number, down: number, back: string, inside?: () => void) {
  const { look } = pen;
  const shade = (color: string, by: number) => deep(look, color, look.night ? by * 1.2 : by);
  const door = (c: Ctx) => {
    for (const [a, b] of [[u, v], [u + s, v], [u + s, v + s], [u, v + s]]) c.lineTo(...on(side, a, b));
    c.closePath();
  };
  pen.form(back, door, 0.035, tones.line);
  pen.clip(door, () => {
    const at = (a: number, b: number, d: number) => on(side, u + a * s, v + b * s, d);
    if (side === 'top') {
      pen.facet(shade(tones.right, 0.12), at(0, 0, 0), at(0, 1, 0), at(0, 1, down), at(0, 0, down));
      pen.facet(shade(tones.left, 0.12), at(0, 0, 0), at(1, 0, 0), at(1, 0, down), at(0, 0, down));
    } else {
      const w = side === 'left' ? 0 : 1;
      pen.facet(shade(side === 'left' ? tones.right : tones.left, 0.2), at(w, 0, 0), at(w, 1, 0), at(w, 1, down), at(w, 0, down));
      pen.facet(shade(tones.top, 0.14), at(0, 1, 0), at(1, 1, 0), at(1, 1, down), at(0, 1, down));
      // The upper edge throws a shadow into the room
      pen.facet(withAlpha(look.ink, 0.2), at(w, 0, 0), at(w, 0.3, 0), at(w, 0.06, down), at(w, 0, down));
    }
    inside?.();
  });
  pen.form('rgba(0,0,0,0)', door, 0.03, tones.line);
}

/** All of the smallest rooms on one side at once */
function drawPores(pen: Pen, tones: Tones, side: Side, cells: readonly Dot[], s: number) {
  const { ctx, look } = pen;
  const dark = deep(look, side === 'top' ? tones.left : side === 'left' ? tones.left : tones.right, 0.5);
  const each = (trace: (u: number, v: number) => void) => {
    ctx.beginPath();
    for (const [u, v] of cells) trace(u - s / 2, v - s / 2);
    ctx.fill();
  };
  ctx.fillStyle = dark;
  each((u, v) => {
    ctx.moveTo(...on(side, u, v));
    for (const [a, b] of [[s, 0], [s, s], [0, s]]) ctx.lineTo(...on(side, u + a, v + b));
    ctx.closePath();
  });
  if (side === 'top') return;
  ctx.fillStyle = deep(look, tones.top, 0.2);
  each((u, v) => {
    ctx.moveTo(...on(side, u, v + s));
    ctx.lineTo(...on(side, u + s, v + s));
    ctx.lineTo(...on(side, side === 'left' ? u + s : u, v));
    ctx.closePath();
  });
}

// ── Guests, one unit tall, on y = 0 ─────────

const UP = { hip: [0, -0.45] as Dot, neck: [0.02, -0.77] as Dot, feet: [[-0.08, 0], [0.09, 0]] as [Dot, Dot] };

type Scene = (pen: Pen, show: Show, wear: Wear, other: Wear, tone: string) => void;

function drawCase(pen: Pen, { gold }: Show, x: number, y: number, w: number, h: number, tone: string, tilt = 0) {
  pen.at(x, y, 1, (p) => {
    p.stroke(deep(p.look, tone, 0.6), 0.035, (c) => c.arc(0, -h, w * 0.16, Math.PI, TAU));
    p.box(tone, -w / 2, -h, w, h, 0.03, 0.024);
    for (const s of [-1, 1]) p.line(light(p.look, tone, 0.45), 0.03, [s * w * 0.3, -h + 0.015], [s * w * 0.3, -0.015]);
    p.disc(gold, 0, -h * 0.8, 0.02);
  }, tilt);
}

const robe = (wear: Wear, { look }: Show): Wear => ({ ...wear, legs: 'skirt', low: wear.top, trim: look.pale, sleeve: 1 });

const SCENES: readonly Scene[] = [
  (pen, show, wear) => { // In search of breakfast, with an empty plate
    drawPerson(pen, robe({ ...wear, pom: wear.trim }, show), { ...UP, hands: [[0.3, -0.62], [0.32, -0.6]], mood: 'open' }, { held: [null, (h) => {
      h.ball(show.look.pale, 0.08, 0, 0.14, 0.05, 0, 0.02);
      h.ball(show.lamp, 0.08, -0.01, 0.08, 0.026, 0, 0);
    }] });
  },
  (pen, show, wear) => { // The porter and a tower of cases
    const { colors, red } = show;
    [[0.42, 0.24], [0.36, 0.2], [0.4, 0.17], [0.28, 0.2], [0.22, 0.14]].reduce((y, [w, h], i) => {
      drawCase(pen, show, 0.36 + 0.025 * Math.sin(i * 2), y, w, h, colors[wrap(i * 2 + 1, colors.length)], 0.05 * Math.sin(i * 1.7));
      return y - h - 0.006;
    }, -0.02);
    drawPerson(pen, { ...wear, hat: 'helmet', hatColor: red, top: red, trim: show.gold, cloth: 1, legs: 'trousers', low: show.coal }, { ...UP, neck: [-0.06, -0.76], hands: [[0.17, -0.5], [0.18, -0.74]], mood: 'puff', nod: -0.1 });
  },
  (pen, show, wear, other) => { // Two with a map of the house
    drawPerson(pen, { ...other, legs: 'trousers' }, { ...UP, hip: [0.24, -0.45], neck: [0.22, -0.76], feet: [[0.16, 0], [0.33, 0]], hands: [[0.08, -0.6], [0.36, -0.9]], face: -1, mood: 'open' });
    drawPerson(pen, wear, { ...UP, hip: [-0.24, -0.45], neck: [-0.22, -0.77], feet: [[-0.32, 0], [-0.15, 0]], hands: [[0.14, -0.58], [-0.12, -0.56]], mood: 'puff' });
    pen.poly(show.look.pale, [[-0.16, -0.68], [0, -0.63], [0.16, -0.68], [0.16, -0.42], [0, -0.38], [-0.16, -0.42]], 0.022);
    for (const [x, y] of [[-0.09, -0.56], [0.03, -0.52], [0.07, -0.58]]) pen.box(show.red, x, y, 0.05, 0.05, 0, 0);
  },
  (pen, show, wear, _other, tone) => { // Already in bed
    const { look, brown } = show;
    pen.box(brown, -0.52, -0.5, 0.07, 0.5, 0.02, 0.022);
    pen.box(brown, 0.45, -0.34, 0.07, 0.34, 0.02, 0.022);
    pen.box(look.pale, -0.46, -0.3, 0.92, 0.14, 0.04, 0.022);
    pen.ball(look.pale, -0.3, -0.35, 0.16, 0.08, 0, 0.02);
    pen.at(-0.28, -0.44, 0.1, (h) => drawHead(h, { ...wear, hat: 'bobble' }, 0, 'sleep'), -0.3, false, 0.13);
    pen.form(tone, (c) => {
      c.moveTo(-0.2, -0.36);
      c.bezierCurveTo(-0.02, -0.52, 0.3, -0.46, 0.46, -0.36);
      c.lineTo(0.46, -0.14);
      c.lineTo(-0.24, -0.14);
      c.closePath();
    }, 0.024);
    for (const x of [-0.04, 0.12, 0.28]) pen.line(light(look, tone, 0.45), 0.03, [x, -0.42], [x - 0.03, -0.17]);
  },
  (pen, show, wear, _other, tone) => { // The desk has a bell, and nobody needs it
    const { look, gold, brown } = show;
    drawPerson(pen, { ...wear, legs: 'trousers', specs: distinct(wear.skin, [look.ink, look.pale], 90) }, { ...UP, face: 0, hands: [[-0.2, -0.5], [0.22, -0.48]], arms: [1, -1], mood: 'smile' });
    pen.box(tone, -0.46, -0.44, 0.92, 0.44, 0.02, 0.024);
    pen.box(brown, -0.5, -0.48, 1.0, 0.08, 0.02, 0.024);
    for (const x of [-0.3, 0, 0.3]) pen.flat(light(look, tone, 0.35), x - 0.1, -0.34, 0.2, 0.26, 0.02);
    pen.form(gold, (c) => {
      c.arc(-0.3, -0.49, 0.09, Math.PI, TAU);
      c.closePath();
    }, 0.02);
    pen.disc(gold, -0.3, -0.6, 0.022);
  },
  (pen, show, wear, _other, tone) => { // On the way to the pool
    const { look, gold } = show;
    pen.stroke(tone, 0.1, (c) => c.ellipse(0, -0.42, 0.22, 0.07, 0, Math.PI, TAU));
    drawPerson(pen, { ...wear, hat: 'bath', legs: 'bare', sleeve: 0, low: wear.top }, { ...UP, hands: [[-0.26, -0.44], [0.3, -0.92]], mood: 'laugh' });
    pen.stroke(deep(look, tone, 0.6), 0.13, (c) => c.ellipse(0, -0.42, 0.24, 0.08, 0, 0, Math.PI));
    pen.stroke(tone, 0.09, (c) => c.ellipse(0, -0.42, 0.24, 0.08, 0, 0, Math.PI));
    pen.at(0.22, -0.46, 0.2, (d) => drawDuck(d, gold, gold, show.red), 0, false, 0.08);
  },
  (pen, show, wear) => { // Up the ladder into the next smaller room
    for (const x of [-0.13, 0.13]) pen.line(show.brown, 0.035, [x, 0], [x + 0.06, -1.02]);
    for (let i = 1; i < 7; i++) pen.line(show.brown, 0.03, [-0.12 + i * 0.009, -i * 0.15], [0.14 + i * 0.009, -i * 0.15]);
    pen.at(0.02, -0.2, 0.86, (p) => drawPerson(p, wear, { hip: [-0.02, -0.4], neck: [0.02, -0.72], hands: [[0.16, -0.96], [-0.08, -0.84]], feet: [[-0.06, 0.03], [0.1, -0.2]], face: 1, mood: 'smile' }));
  },
  (pen, show, wear) => { // Somebody small found the breakfast bell
    drawPerson(pen, { ...wear, child: true, legs: 'shorts' }, { hip: [0, -0.48], neck: [0.02, -0.79], hands: [[-0.26, -1.0], [0.26, -1.0]], feet: [[-0.2, -0.16], [0.2, -0.12]], face: 0, arms: [-1, 1], mood: 'laugh' });
    pen.ball(withAlpha(show.look.ink, 0.25), 0, -0.01, 0.2, 0.04, 0, 0);
  },
];

/** On the roof, one unit tall */
const ROOF: readonly Scene[] = [
  (pen, show, wear, _other, tone) => { // Breakfast is here
    const { look, steel, red, gold, brown } = show;
    pen.line(steel, 0.05, [0.06, -0.3], [0.06, -1.2]);
    for (let i = 0; i < 5; i++) pen.form(i % 2 ? look.pale : tone, (c) => {
      const [l, r] = [-0.6 + i * 0.264, -0.336 + i * 0.264];
      c.moveTo(0.06, -1.5);
      c.quadraticCurveTo(l, -1.44, l, -1.12);
      c.quadraticCurveTo((l + r) / 2, -1.02, r, -1.12);
      c.quadraticCurveTo(r, -1.44, 0.06, -1.5);
    }, 0.024);
    drawPerson(pen, wear, { hip: [-0.4, -0.3], neck: [-0.38, -0.62], hands: [[-0.1, -0.46], [-0.2, -0.68]], feet: [[-0.12, 0], [-0.06, 0]], legs: [-1, -1], mood: 'shut' });
    pen.line(steel, 0.05, [0.06, 0], [0.06, -0.36]);
    pen.ball(look.pale, 0.06, -0.4, 0.36, 0.12, 0, 0.024);
    pen.ball(gold, -0.06, -0.43, 0.09, 0.05, 0, 0.018);
    pen.ball(red, 0.2, -0.44, 0.045, undefined, 0, 0.016);
    pen.box(brown, 0.06, -0.52, 0.08, 0.1, 0.02, 0.016);
  },
  (pen, show, wear, _other, tone) => { // The deck chair
    const { brown, look } = show;
    pen.line(brown, 0.045, [-0.44, -0.62], [0.24, 0]);
    pen.line(brown, 0.045, [-0.24, 0], [0.28, -0.36]);
    pen.limb(tone, [[-0.42, -0.6], [-0.16, -0.24], [0.26, -0.34]], [0.05, 0.05, 0.05], 0.022);
    drawPerson(pen, { ...wear, specs: distinct(wear.skin, [look.ink, look.pale], 90), legs: 'shorts' }, { hip: [-0.1, -0.34], neck: [-0.34, -0.6], hands: [[0.02, -0.44], [-0.04, -0.42]], feet: [[0.36, -0.36], [0.42, -0.34]], legs: [-1, -1], mood: 'sleep', nod: -0.3 });
  },
  SCENES[1],
  (pen, show) => { // A palm in a pot
    const { leaf, brown, red, look } = show;
    pen.limb(brown, [[0, -0.2], [0.05, -0.6], [0, -0.96]], [0.06, 0.05, 0.04], 0.022);
    for (let i = 0; i < 7; i++) pen.at(0, -0.96, 0.56, (p) => p.form(i % 2 ? leaf : light(look, leaf, 0.2), (c) => {
      c.moveTo(0, 0);
      c.quadraticCurveTo(0.5, -0.5, 1, 0.1);
      c.quadraticCurveTo(0.5, -0.1, 0, 0);
    }, 0.04), -2.9 + i * 0.44);
    pen.poly(red, [[-0.2, -0.26], [0.2, -0.26], [0.15, 0.04], [-0.15, 0.04]], 0.024);
  },
  (pen, show, wear, _other, tone) => { // The waiter knows where it is, and does not tell
    const { look, steel, gold, coal } = show;
    drawPerson(pen, { ...wear, top: look.pale, low: coal, legs: 'trousers', cloth: 0 }, { ...UP, hands: [[-0.12, -0.5], [0.3, -0.94]], mood: 'shut' }, { held: [null, (h) => {
      h.ball(steel, 0.04, -0.03, 0.22, 0.04, 0, 0.02);
      h.form(light(look, steel, 0.4), (c) => {
        c.arc(0.04, -0.05, 0.15, Math.PI, TAU);
        c.closePath();
      }, 0.02);
      h.disc(gold, 0.04, -0.21, 0.025);
    }], chest: (p) => p.poly(tone, [[-0.05, 0.02], [0.07, -0.01], [0.07, 0.07], [-0.05, 0.04]], 0.014) });
  },
];

/** Room for a whole bath where the corner is missing */
function drawBath(pen: Pen, show: Show, wear: Wear, tone: string) {
  const { look, gold, steel } = show;
  pen.at(0.02, -0.4, 0.84, (p) => drawPerson(p, { ...wear, hat: 'bath', top: wear.skin, trim: wear.skin, cloth: 0 }, { hip: [-0.24, 0.1], neck: [-0.2, -0.24], hands: [[0.1, -0.5], [-0.42, -0.1]], feet: [[0.3, 0.2], [0.34, 0.2]], legs: [-1, -1], mood: 'laugh' }, { held: [(h) => {
    h.line(show.brown, 0.03, [0, 0.06], [0.02, -0.2]);
    h.box(look.pale, -0.02, -0.28, 0.08, 0.13, 0.03, 0.016);
  }, null] }));
  for (const [x, y, r] of [[-0.36, -0.42, 0.1], [-0.18, -0.44, 0.09], [0.02, -0.46, 0.12], [0.2, -0.44, 0.1], [0.34, -0.42, 0.08]]) pen.ball(look.pale, x, y, r, undefined, 0, 0.018);
  pen.form(tone, (c) => {
    c.moveTo(-0.56, -0.44);
    c.lineTo(0.56, -0.44);
    c.quadraticCurveTo(0.54, -0.08, 0.34, -0.06);
    c.lineTo(-0.34, -0.06);
    c.quadraticCurveTo(-0.54, -0.08, -0.56, -0.44);
  }, 0.026);
  pen.box(light(look, tone, 0.4), -0.6, -0.48, 1.2, 0.08, 0.04, 0.024);
  for (const s of [-1, 1]) pen.ball(gold, s * 0.32, -0.03, 0.05, undefined, 0, 0.018);
  pen.line(steel, 0.045, [0.5, -0.46], [0.5, -0.66], [0.4, -0.66]);
  for (const [x, y, r] of [[-0.5, -0.72, 0.045], [-0.64, -0.9, 0.06], [0.24, -1.0, 0.05]]) pen.stroke(look.pale, 0.024, (c) => c.arc(x, y, r, 0, TAU));
}

/** Always in a hurry, sometimes with a crumb */
function drawAnt(pen: Pen, { look, gold }: Show, crumb: boolean) {
  for (const x of [-0.16, 0, 0.16]) pen.line(look.ink, 0.06, [x - 0.08, 0], [x, -0.2], [x + 0.1, 0]);
  for (const [x, r] of [[-0.34, 0.2], [0, 0.13], [0.3, 0.17]]) pen.disc(look.ink, x, -0.26, r, r * 0.8);
  pen.disc(look.pale, 0.35, -0.3, 0.045);
  if (crumb) pen.ball(gold, 0.02, -0.56, 0.2, 0.16, 0.2, 0.05);
}

/** A guest for the windows, where a few pixels have to do */
function drawMini(pen: Pen, wear: Wear, up: boolean) {
  pen.limb(wear.top, [[0, -0.02], [0, -0.62]], [0.2, 0.13], 0.05);
  if (up) pen.limb(wear.skin, [[0.12, -0.56], [0.34, -0.88]], [0.05, 0.05], 0.04);
  pen.ball(wear.hair, 0, -0.88, 0.17, undefined, 0, 0.05);
  pen.disc(wear.skin, 0.03, -0.83, 0.13, 0.12);
}

// scheme-mode: semantic — bg for the tint of the sky, foregrounds for the hotels and their guests
export const spongeCubeHotel: PatternGenerator = {
  name: 'sponge-cube-hotel',
  displayName: 'Sponge Cube Hotel',
  description:
    'Hotels built like a sponge cube: each square has a room, each room has smaller rooms around it, and those have smaller ones. Guests look for breakfast, the porter has a tower of cases, there is a bath on the corner, and ants have the smallest rooms.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hotelSize = getParam(options, paramDefs, 'hotelSize');
    const depth = getParam(options, paramDefs, 'depth');
    const guests = getParam(options, paramDefs, 'guests');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.132 * hotelSize, 27);
    const [slideX, slideY, firstTone, firstScene, hue, firstRoof] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const cloudAt = forkPlaces(rand);
    const colors = look.brights;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.03);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const sky = single ? lerpColor(bg, colors[0], night ? 0.08 : 0.14) : vivid(look, pick([200, 45, 170, 330], hue), night ? 17 : 88, night ? 38 : 52);
    const show: Show = {
      look,
      colors,
      sky,
      gold: near(look, 45, 0.8),
      red: near(look, 6, 0.5),
      brown: single ? lerpColor(ink, pale, 0.4) : lerpColor(near(look, 26, 0.44), ink, 0.06),
      steel: lerpColor(ink, pale, 0.68),
      coal: lerpColor(ink, pale, 0.16),
      leaf: single ? lerpColor(ink, pale, 0.5) : vivid(look, 130, 38, 52),
      water: single ? lerpColor(ink, pale, 0.74) : vivid(look, 200, 62, 60),
      lamp: single ? lerpColor(ink, pale, 0.9) : lerpColor(pale, near(look, 45, 0.86), 0.42),
    };
    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const cloud = night ? light(look, sky, 0.14) : light(look, sky, 0.62);
    const offX = (slideX - 0.5) * PLACE * 0.8;
    const offY = (slideY - 0.5) * 2 + 0.3;
    const n = colors.length;
    const third = EDGE / 3;

    for (let row = Math.floor((-halfY - offY - 3.4) / ROW); row * ROW + offY < halfY + 4.6; row++) {
      const shift = offX + wrap(row, 2) * PLACE * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / PLACE) - 1, Math.ceil((halfX - shift) / PLACE) + 1];
      for (let i = from; i <= to; i++) {
        // Clouds keep to the gaps
        const own = rolls(cloudAt(row, i), 4);
        pen.at(shift + (i + 0.5) * PLACE + (own[0] - 0.5) * 0.5, row * ROW + offY - 2.1 + own[1] * 0.5, 0.8 + own[2] * 0.5, (p) => p.form(cloud, (c) => {
          c.moveTo(-0.8, 0.2);
          c.arc(-0.62, 0.02, 0.2, Math.PI * 0.6, Math.PI * 1.6);
          c.arc(-0.2, -0.16, 0.32, Math.PI * 1.1, Math.PI * 1.9);
          c.arc(0.3, -0.04, 0.26, Math.PI * 1.2, Math.PI * 2.1);
          c.arc(0.66, 0.08, 0.14, Math.PI * 1.4, Math.PI * 2.4);
          c.closePath();
        }, 0));
      }
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i), 8);
        const x = shift + i * PLACE;
        const y = row * ROW + offY + (own[0] - 0.5) * 0.4;
        if (Math.abs(x) > halfX + 2.8 || y + EDGE < -halfY - 0.4 || y - EDGE - 1.6 > halfY) continue;
        const k = i + row * 2;
        const at = wrap(k + Math.floor(firstTone * n), n);
        const main = single ? lerpColor(ink, pale, [0.56, 0.7, 0.44][wrap(k, 3)]) : distinct(sky, [colors[at], colors[(at + 1) % n], colors[(at + 2) % n]], 80);
        const tones: Tones = { top: light(look, main, 0.58), left: light(look, main, 0.14), right: deep(look, main, night ? 0.36 : 0.3), line: deep(look, main, 0.74) };
        const others = [1, 2, 3, 4].map((j) => distinct(main, [colors[(at + j) % n], colors[(at + j + 1) % n], pale], 80));
        const corner = wrap(k, 3) !== 1;
        const dress = (j: number, behind: string) => wearOf(look, wearAt(row, i, j), behind, colors);
        pen.at(x, y, 1, (p) => {
          for (const side of ['top', 'left', 'right'] as const) {
            const tone = tones[side];
            p.poly(tone, [on(side, 0, 0), on(side, EDGE, 0), on(side, EDGE, EDGE), on(side, 0, EDGE)], 0.05);
            // Nine squares
            for (const t of [1, 2]) {
              p.line(deep(look, tone, 0.16), 0.02, on(side, t * third, 0), on(side, t * third, EDGE));
              p.line(deep(look, tone, 0.16), 0.02, on(side, 0, t * third), on(side, EDGE, t * third));
            }
          }
          const missing = (side: Side, a: number, b: number) => corner && ((side === 'top' && a === 2 && b === 2) || (side === 'left' && a === 2 && b === 0) || (side === 'right' && a === 0 && b === 0));
          const pore = (third / 9) * (0.1 + depth * 1.35);
          const middle = (third / 3) * (0.6 + depth * 0.52);
          for (const [f, side] of (['top', 'left', 'right'] as const).entries()) {
            const cells: Dot[] = [];
            for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) {
              if ((a === 1 && b === 1) || missing(side, a, b)) continue;
              for (let c = 0; c < 9; c++) if (c !== 4) cells.push([(a + ((c % 3) + 0.5) / 3) * third, (b + (Math.floor(c / 3) + 0.5) / 3) * third]);
            }
            if (pore * p.pixel > 1.6 && depth > 0.24) {
              drawPores(p, tones, side, cells, pore);
              if (side !== 'top' && pore * p.pixel > 5) cells.forEach(([u, v], j) => {
                const ant = rolls(wearAt(row, i, 200 + f * 70 + j), 2);
                if (ant[0] < guests * 0.3) {
                  const [ax, ay] = on(side, u, v + pore * 0.42);
                  p.at(ax, ay, pore * 1.0, (q) => drawAnt(q, show, ant[1] < 0.4), side === 'left' ? 0.3 : -0.3, ant[1] < 0.5);
                }
              });
            }
            for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) {
              if ((a === 1 && b === 1) || missing(side, a, b) || (side === 'top' && a + b < 4 && a * b === 0)) continue;
              const [u, v] = [(a + 0.5) * third - middle / 2, (b + 0.5) * third - middle / 2];
              const j = 20 + f * 9 + a * 3 + b;
              const [lit, here, way, up] = rolls(wearAt(row, i, j + 100), 4);
              const back = lit < 0.62 ? show.lamp : deep(look, tones.left, 0.5);
              drawRoom(p, tones, side, u, v, middle, middle * 0.62, side === 'top' ? deep(look, tones.left, 0.5) : back, () => {
                if (side === 'top' || here > guests * 0.62) return;
                const [gx, gy] = on(side, u + middle * 0.5, v + middle, middle * 0.3);
                const wear = dress(j, back);
                const big = middle * 0.82;
                p.at(gx, gy, big, (q) => {
                  if (q.pixel < 17) drawMini(q, wear, up < 0.4);
                  else drawPerson(q, wear, { ...UP, hands: up < 0.4 ? [[-0.2, -0.46], [0.26, -1.0]] : up < 0.7 ? [[0.24, -0.6], [0.26, -0.56]] : [[-0.2, -0.5], [0.2, -0.5]], face: up < 0.4 ? 0 : 1, mood: up < 0.4 ? 'laugh' : 'open' });
                }, 0, way < 0.5);
              });
              // A box with flowers, or a sill
              if (side !== 'top' && lit > 0.8) {
                const [bx, by] = on(side, u + middle * 0.5, v + middle);
                p.at(bx, by + 0.02, middle, (q) => {
                  for (let g = 0; g < 4; g++) q.ball(g % 2 ? others[0] : show.leaf, -0.33 + g * 0.22, -0.16 + (g - 1.5) * (side === 'left' ? 0.13 : -0.13), 0.15, undefined, 0, 0.05);
                  q.poly(show.red, [[-0.5, side === 'left' ? -0.36 : 0.2], [0.5, side === 'left' ? 0.2 : -0.36], [0.5, side === 'left' ? 0.44 : -0.12], [-0.5, side === 'left' ? -0.12 : 0.44]], 0.06);
                });
              }
            }
          }
          // The large rooms
          for (const [f, side] of (['left', 'right'] as const).entries()) {
            const down = third * (0.32 + depth * 0.14);
            drawRoom(p, tones, side, third, third, third, down, show.lamp, () => {
              // At its end a smaller room, with a smaller one
              const s = third * 0.3;
              for (const [q, color] of [[s, deep(look, tones[side], 0.4)], [s * 0.42, show.lamp]] as const) {
                const [u, v] = [third + (side === 'left' ? 0.18 : 0.82) * third - q / 2, third + 0.64 * third];
                p.poly(color, [on(side, u, v - q, down), on(side, u + q, v - q, down), on(side, u + q, v, down), on(side, u, v, down)], 0.018);
              }
              const [gx, gy] = on(side, third * 1.5, third * 2, down * 0.36);
              const here = rolls(placeAt(row, i, f + 1), 2);
              if (here[0] < guests * 1.15) p.at(gx, gy, third * 0.77, (q) => SCENES[wrap(k * 3 + f * 4 + Math.floor(firstScene * 8), 8)](q, show, dress(f * 2, show.lamp), dress(f * 2 + 1, show.lamp), others[f]), 0, side === 'right');
            });
            // The rail in front of it
            const rail = (v: number, w: number) => p.line(tones.line, w, on(side, third, third * v), on(side, third * 2, third * v));
            for (let j = 0; j <= 6; j++) p.line(tones.line, 0.022, on(side, third * (1 + j / 6), third * 1.74), on(side, third * (1 + j / 6), third * 2));
            rail(1.74, 0.04);
          }
          // On the roof: first the pool or the way down
          const pool = wrap(k, 2) === 0;
          drawRoom(p, tones, 'top', third, third, third, pool ? 0.2 : third * 0.7, pool ? show.water : deep(look, tones.left, 0.5), () => {
            const [gx, gy] = on('top', third * 1.5, third * 1.5, pool ? 0.2 : 0.3);
            const wear = dress(8, pool ? show.water : tones.left);
            if (pool) {
              for (const [a, b] of [[0.3, 0.6], [0.7, 0.3], [0.62, 0.78]]) {
                const [wx, wy] = on('top', third * (1 + a), third * (1 + b), 0.2);
                p.curve(light(look, show.water, 0.6), 0.028, [[wx - 0.14, wy], [wx - 0.05, wy - 0.03], [wx + 0.05, wy + 0.02], [wx + 0.14, wy]]);
              }
              if (own[3] < guests * 1.1) p.at(gx, gy, 0.72, (q) => {
                q.ball(others[1], 0, 0.02, 0.32, 0.15, 0, 0.026);
                q.clip((c) => c.rect(-1, -1.4, 2, 1.44), () => drawPerson(q, { ...wear, hat: 'bath', legs: 'bare', sleeve: 0 }, { hip: [0, 0.12], neck: [0, -0.2], hands: [[-0.28, -0.02], [0.26, -0.52]], feet: [[0, 0.3], [0.1, 0.3]], face: 0, arms: [1, -1], mood: 'shut' }));
                q.form(others[1], (c) => {
                  c.ellipse(0, 0.02, 0.32, 0.15, 0, 0, Math.PI);
                  c.ellipse(0, 0, 0.18, 0.06, 0, Math.PI, 0, true);
                  c.closePath();
                }, 0.026);
              });
            } else if (own[3] < guests * 1.1) p.at(gx, gy + 0.36, 0.76, (q) => SCENES[6](q, show, wear, wear, others[0]));
          });
          for (const [j, [a, b]] of ([[0, 0], [2, 0], [0, 2], [1, 0], [0, 1]] as const).entries()) {
            const here = rolls(placeAt(row, i, 10 + j), 2);
            if (here[0] > 0.18 + guests * 0.62) continue;
            const [gx, gy] = on('top', (a + 0.5) * third, (b + 0.5) * third);
            p.disc(withAlpha(ink, 0.18), gx, gy, 0.42, 0.17);
            p.at(gx, gy + 0.06, third * 0.77, (q) => ROOF[wrap(k * 2 + j * 3 + Math.floor(firstRoof * 5), 5)](q, show, dress(10 + j, tones.top), dress(30 + j, tones.top), others[(j + 1) % 4]), 0, here[1] < 0.5);
          }
          if (corner) {
            // One cube is missing where three sides meet, so there is a terrace
            const [a, b] = [third * 2, EDGE];
            p.poly(tones.left, [iso(a, a, a), iso(b, a, a), iso(b, a, b), iso(a, a, b)], 0.03);
            p.poly(tones.right, [iso(a, a, a), iso(a, b, a), iso(a, b, b), iso(a, a, b)], 0.03);
            p.poly(tones.top, [iso(a, a, a), iso(b, a, a), iso(b, b, a), iso(a, b, a)], 0.03);
            p.facet(withAlpha(ink, 0.14), iso(a, a, a), iso(b, a, a), iso(b, a + 0.24, a), iso(a, a + 0.24, a));
            const [gx, gy] = iso(a + third * 0.54, a + third * 0.54, a);
            if (own[4] < 0.25 + guests) p.at(gx, gy + 0.12, 0.86, (q) => drawBath(q, show, dress(9, tones.left), others[2]), 0, own[5] < 0.5);
          }
        });
      }
    }
    ctx.restore();
  },
};
