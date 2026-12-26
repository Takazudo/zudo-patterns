import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'horseSize', label: 'Horse Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lozenges', label: 'Lozenges', min: 0.6, max: 1.8, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'pageantry', label: 'Pageantry', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

/** Two riders meet in the middle of a bout; bouts repeat along the barrier, and rows lie below each other */
const BOUT = 7.5;
const ROW = 3.75;
/** Half the way between the two saddles */
const HALF = 1.88;
const SADDLE = -1.44;

interface Show {
  look: Look;
  colors: readonly string[];
  lawn: string;
  steel: string;
  gold: string;
  red: string;
  brown: string;
  coal: string;
}
type Trace = (c: Ctx) => void;
/** Three or four tones that belong to one rider */
type Suit = readonly [string, string, string, string];

// ── Patterns on cloth: triangles, wedges and lozenges ─────────

function drawCloth(pen: Pen, trace: Trace, kind: number, suit: Suit, size: number, [x0, y0, x1, y1]: readonly [number, number, number, number]) {
  const [ground, first, second, third] = suit;
  pen.form(ground, trace);
  pen.clip(trace, () => {
    const s = size;
    const grid = (w: number, h: number, draw: (x: number, y: number, i: number, j: number) => void) => {
      for (let j = Math.floor(y0 / h) - 1; j * h < y1 + h; j++) for (let i = Math.floor(x0 / w) - 1; i * w < x1 + w; i++) draw(i * w, j * h, i, j);
    };
    const lozenge = (color: string, x: number, y: number, w: number, h: number) => pen.facet(color, [x - w, y], [x, y - h], [x + w, y], [x, y + h]);
    if (kind === 0) grid(0.36 * s, 0.25 * s, (x, y, i, j) => { // Lozenges in a net
      const at = x + (wrap(j, 2) ? 0.18 * s : 0);
      lozenge(wrap(i + Math.floor(j / 2), 2) ? first : second, at, y, 0.16 * s, 0.225 * s);
      lozenge(third, at, y, 0.055 * s, 0.08 * s);
    });
    else if (kind === 1) grid(0.32 * s, 0.27 * s, (x, y, i, j) => { // Rows of triangles
      const at = x + (wrap(j, 2) ? 0.16 * s : 0);
      pen.facet(wrap(j, 3) === 0 ? first : wrap(j, 3) === 1 ? second : third, [at, y + 0.25 * s], [at + 0.16 * s, y], [at + 0.32 * s, y + 0.25 * s]);
    });
    else if (kind === 2) { // Wedges that spread from the saddle
      const n = Math.max(14, Math.round(26 / s / 2) * 2);
      for (let i = 0; i < n; i++) pen.facet([first, ground, second, ground][i % 4], [0, SADDLE], polar(3, (i / n) * TAU, 0, SADDLE), polar(3, ((i + 1) / n) * TAU, 0, SADDLE));
      for (const r of [0.55, 1.02]) for (let i = 0; i < n; i++) if (i % 2 === 0) {
        const [x, y] = polar(r, ((i + 0.5) / n) * TAU, 0, SADDLE);
        lozenge(third, x, y, 0.05 * s, 0.09 * s);
      }
    } else if (kind === 3) grid(0.62 * s, 0.42 * s, (x, y, i, j) => { // Lozenges in lozenges
      const at = x + (wrap(j, 2) ? 0.31 * s : 0);
      for (const [k, tone] of [[0.96, first], [0.66, ground], [0.42, second], [0.16, third]] as const) lozenge(tone, at, y, 0.29 * s * k, 0.4 * s * k);
    });
    else if (kind === 4) grid(0.3 * s, 0.3 * s, (x, y, i, j) => { // Windmills of half squares
      const w = 0.3 * s;
      const tone = wrap(i + j, 2) ? first : second;
      if (wrap(i, 2) === wrap(j, 2)) pen.facet(tone, [x, y], [x + w, y], [x, y + w]);
      else pen.facet(tone, [x + w, y], [x + w, y + w], [x, y + w]);
    });
    else if (kind === 5) grid(0.44 * s, 0.32 * s, (x, y, _, j) => { // Zigzag
      pen.facet([first, second, third][wrap(j, 3)], [x, y], [x + 0.22 * s, y - 0.2 * s], [x + 0.44 * s, y], [x + 0.44 * s, y + 0.18 * s], [x + 0.22 * s, y - 0.02 * s], [x, y + 0.18 * s]);
    });
    else if (kind === 6) grid(0.56 * s, 0.42 * s, (x, y, i, j) => { // Four triangles in every square
      const [w, h] = [0.56 * s, 0.42 * s];
      const m: Dot = [x + w / 2, y + h / 2];
      const tones = wrap(i + j, 2) ? [first, second] : [third, ground];
      pen.facet(tones[0], [x, y], m, [x, y + h]);
      pen.facet(tones[0], [x + w, y], m, [x + w, y + h]);
      pen.facet(tones[1], [x, y], m, [x + w, y]);
      pen.disc(wrap(i + j, 2) ? third : first, ...m, 0.05 * s);
    });
    else grid(0.4 * s, 0.5 * s, (x, y, i, j) => { // Long wedges, point down and point up
      const at = x + (wrap(j, 2) ? 0.2 * s : 0);
      pen.facet(wrap(i, 2) ? first : second, [at, y], [at + 0.2 * s, y + 0.48 * s], [at + 0.4 * s, y]);
      pen.disc(third, at + 0.2 * s, y + 0.13 * s, 0.045 * s);
    });
  });
}

// ── What they ride, to the right, feet on y = 0 ─────────

function drawHorse(pen: Pen, show: Show, hide: string, mane: string, suit: Suit, kind: number, size: number) {
  const { look, gold } = show;
  const dark = deep(look, hide, 0.2);
  const leg = (tone: string, points: readonly Dot[]) => {
    const [a, b, c] = points;
    pen.limb(tone, [a, b, c], [0.14, 0.085, 0.055]);
    pen.limb(look.pale, [between(b, c, 0.62), c], [0.062, 0.06]);
    const turn = Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.PI / 2;
    pen.at(c[0], c[1], 1, (p) => p.poly(look.ink, [[-0.075, -0.02], [0.07, -0.02], [0.12, 0.09], [-0.08, 0.09]]), turn);
  };
  // The tail
  pen.blob(mane, [[-1.04, -1.24], [-1.3, -1.36], [-1.66, -1.18], [-1.9, -0.76], [-1.72, -0.86], [-1.62, -0.6], [-1.44, -0.84], [-1.18, -1.02]]);
  leg(dark, [[0.56, -0.7], [0.98, -0.66], [1.02, -0.32]]);
  leg(dark, [[-0.74, -0.76], [-0.7, -0.4], [-1.02, -0.18]]);
  leg(hide, [[-0.84, -0.76], [-1.06, -0.46], [-1.4, -0.3]]);
  leg(hide, [[0.68, -0.72], [0.8, -0.4], [0.62, -0.1]]);
  // Head and ears look out of the hood
  pen.blob(hide, [[1.08, -2.06], [1.24, -2.12], [1.42, -2.0], [1.62, -1.74], [1.72, -1.56], [1.66, -1.42], [1.5, -1.42], [1.34, -1.58], [1.12, -1.68]]);
  for (const [x, tone] of [[1.02, dark], [1.12, hide]] as const) pen.blob(tone, [[x, -2.06], [x - 0.02, -2.3], [x + 0.06, -2.36], [x + 0.13, -2.2], [x + 0.11, -2.06]]);
  const hood: Trace = (c) => {
    c.moveTo(0.42, -1.46);
    c.bezierCurveTo(0.6, -1.86, 0.8, -2.14, 1.08, -2.22);
    c.quadraticCurveTo(1.3, -2.2, 1.36, -2.0);
    c.quadraticCurveTo(1.22, -1.94, 1.26, -1.72);
    c.quadraticCurveTo(1.14, -1.62, 1.12, -1.4);
    c.quadraticCurveTo(1.04, -1.14, 0.96, -1.0);
  };
  drawCloth(pen, hood, kind, [suit[1], suit[0], suit[2], suit[3]], size * 0.8, [0.4, -2.3, 1.4, -0.9]);
  pen.limb(mane, [[1.02, -2.2], [0.78, -2.08], [0.56, -1.8], [0.42, -1.5]], [0.03, 0.055, 0.055, 0.03]);
  for (const [x, y, k] of [[1.0, -2.24, 0.3], [0.8, -2.14, 0], [0.62, -1.92, -0.2], [0.48, -1.66, -0.4]] as const) pen.limb(mane, [[x, y], polar(0.16, 2.6 + k, x, y), polar(0.3, 2.3 + k, x, y)], [0.05, 0.045, 0.012]);
  pen.disc(look.ink, 1.38, -1.86, 0.045, 0.052);
  pen.disc(look.pale, 1.395, -1.88, 0.016);
  pen.disc(deep(look, hide, 0.5), 1.62, -1.58, 0.024);
  pen.arc(look.ink, 0.026, 1.56, -1.52, 0.07, 0.5, 2.2);
  // The great cloth, with teeth along the hem
  const hem: Dot[] = [];
  const teeth = 10;
  for (let i = 0; i <= teeth * 2; i++) {
    const t = i / (teeth * 2);
    hem.push([mix(0.98, -1.24, t), mix(-0.5, -0.56, t) + 0.05 * Math.sin(t * 9) + (i % 2 ? 0.12 : -0.02)]);
  }
  const body: Trace = (c) => {
    c.moveTo(1.08, -1.3);
    c.quadraticCurveTo(1.16, -0.9, hem[0][0], hem[0][1]);
    for (const [x, y] of hem) c.lineTo(x, y);
    c.quadraticCurveTo(-1.3, -1.0, -1.1, -1.24);
    c.quadraticCurveTo(-0.86, -1.5, -0.4, -1.46);
    c.quadraticCurveTo(0, -1.36, 0.4, -1.52);
    c.quadraticCurveTo(0.8, -1.5, 1.08, -1.3);
  };
  drawCloth(pen, body, kind, suit, size, [-1.35, -1.6, 1.2, -0.3]);
  pen.clip(body, () => {
    pen.curve(gold, 0.07, hem.filter((_, i) => i % 2 === 0).map(([x, y]): Dot => [x, y - 0.09]));
    pen.curve(withAlpha(look.ink, 0.14), 0.2, [[-1.3, -1.0], [-1.2, -0.6], [-0.6, -0.42]]);
  });
  for (let i = 1; i < hem.length; i += 2) pen.ball(gold, hem[i][0], hem[i][1] + 0.03, 0.035, undefined, 0, 0.016);
}

function drawGoose(pen: Pen, show: Show, suit: Suit, kind: number, size: number) {
  const { look, gold } = show;
  const orange = look.single ? gold : near(look, 28, 0.6);
  for (const [x, y, k] of [[-0.3, -0.06, 0.4], [0.36, -0.2, -0.5]] as const) {
    pen.limb(orange, [[x * 0.6, -0.7], [x + 0.1, -0.4], [x, y]], [0.06, 0.05, 0.045]);
    pen.at(x, y, 1, (p) => p.poly(orange, [[-0.04, -0.04], [0.3, 0.0], [0.24, 0.05], [0.3, 0.12], [0.16, 0.1], [0.1, 0.16], [-0.06, 0.05]]), k * 0.5);
  }
  pen.poly(look.pale, [[-0.9, -1.2], [-1.6, -1.56], [-1.46, -1.3], [-1.66, -1.16], [-1.36, -1.04], [-1.4, -0.86], [-0.8, -0.84]]);
  pen.blob(look.pale, [[-1.06, -1.1], [-0.6, -1.4], [0.1, -1.46], [0.6, -1.56], [0.8, -1.96], [0.86, -2.36], [1.08, -2.54], [1.32, -2.42], [1.28, -2.18], [1.16, -2.0], [1.14, -1.56], [1.0, -0.96], [0.5, -0.6], [-0.2, -0.52], [-0.8, -0.74]]);
  pen.poly(orange, [[1.26, -2.44], [1.66, -2.24], [1.24, -2.18]]);
  pen.line(deep(look, orange, 0.4), 0.02, [1.26, -2.3], [1.56, -2.25]);
  pen.disc(look.ink, 1.14, -2.36, 0.04);
  pen.poly(suit[1], [[0.76, -1.9], [1.16, -1.84], [1.15, -1.68], [0.7, -1.74]]);
  const rug: Trace = (c) => {
    c.moveTo(-0.62, -1.38);
    c.quadraticCurveTo(-0.1, -1.5, 0.46, -1.52);
    c.quadraticCurveTo(0.66, -1.0, 0.44, -0.66);
    for (let i = 0; i <= 8; i++) c.lineTo(0.44 - i * 0.135, -0.66 + (i % 2 ? 0.1 : -0.02));
    c.quadraticCurveTo(-0.8, -1.0, -0.62, -1.38);
  };
  drawCloth(pen, rug, kind, suit, size * 0.8, [-0.8, -1.6, 0.7, -0.4]);
  // The wing it needs for more speed
  pen.blob(look.pale, [[-0.36, -1.02], [-0.7, -1.3], [-1.12, -1.92], [-1.0, -1.98], [-1.22, -2.3], [-0.98, -2.24], [-0.94, -2.5], [-0.66, -2.2], [-0.34, -1.7], [-0.16, -1.16]]);
  for (const [x, y] of [[-0.86, -1.8], [-0.68, -1.96], [-0.5, -1.86]]) pen.line(deep(look, look.pale, 0.35), 0.025, [x, y], [x * 0.6 - 0.04, -1.36]);
}

// ── Riders ─────────

/** A steel pot with the visor up and feathers on top, for a head with a radius of one */
const helmet = ({ look, steel, gold }: Show, plume: string, second: string) => (head: Pen) => {
  for (const [bend, tone] of [[0.3, second], [0, plume], [-0.35, second]] as const) head.limb(tone, [[-0.1, -1.2], [-0.6 - bend * 0.4, -2.1 + bend], [-1.7, -2.3 + bend * 2], [-2.4, -1.5 + bend * 2]], [0.16, 0.34, 0.4, 0.16], 0.1);
  head.form(steel, (c) => {
    c.moveTo(0.62, -0.62);
    c.bezierCurveTo(0.5, -1.56, -1.2, -1.6, -1.24, -0.1);
    c.quadraticCurveTo(-1.26, 0.7, -1.0, 1.2);
    c.lineTo(-0.1, 1.24);
    c.quadraticCurveTo(-0.5, 0.6, -0.46, -0.2);
    c.quadraticCurveTo(-0.1, -0.6, 0.62, -0.62);
  }, 0.12);
  head.form(light(look, steel, 0.4), (c) => {
    c.moveTo(-0.5, -0.66);
    c.lineTo(0.9, -0.74);
    c.quadraticCurveTo(1.3, -1.2, 0.86, -1.44);
    c.quadraticCurveTo(0, -1.5, -0.5, -0.66);
  }, 0.12);
  for (let i = 0; i < 3; i++) head.line(look.ink, 0.09, [0.36 + i * 0.22, -0.9], [0.34 + i * 0.2, -1.22]);
  head.ball(gold, -0.5, -0.56, 0.16, undefined, 0, 0.08);
};
/** Somebody small took a pot from the kitchen */
const saucepan = ({ look, brown }: Show) => (head: Pen) => {
  head.limb(brown, [[-0.9, -0.8], [-2.2, -1.1]], [0.14, 0.18], 0.1);
  head.form(lerpColor(look.ink, look.pale, 0.5), (c) => {
    c.moveTo(-1.08, -0.5);
    c.lineTo(-0.98, -1.46);
    c.quadraticCurveTo(0, -1.66, 0.96, -1.46);
    c.lineTo(1.06, -0.56);
    c.quadraticCurveTo(0, -0.2, -1.08, -0.5);
  }, 0.12);
  head.arc(look.pale, 0.1, 0, -0.9, 0.7, 3.5, 4.4);
};

/** A pole with a great soft feather; it starts at the hand and points to the right */
function featherLance(pen: Pen, { look, gold }: Show, long: number, pole: string, second: string, plume: string) {
  pen.limb(pole, [[-0.62, 0], [long, 0]], [0.034, 0.028]);
  for (let i = 0; i < Math.floor(long / 0.24); i++) pen.facet(second, [-0.5 + i * 0.27, -0.032], [-0.4 + i * 0.27, -0.032], [-0.34 + i * 0.27, 0.032], [-0.44 + i * 0.27, 0.032]);
  pen.poly(gold, [[0.1, -0.05], [0.3, -0.15], [0.3, 0.15], [0.1, 0.05]]);
  pen.at(long, 0, 0.82, (p) => {
    p.blob(plume, [[-0.12, 0], [0.04, -0.17], [0.36, -0.22], [0.66, -0.1], [0.78, 0.12], [0.6, 0.1], [0.5, 0.17], [0.38, 0.12], [0.26, 0.19], [0.14, 0.12]]);
    p.curve(light(look, plume, 0.6), 0.03, [[-0.08, 0.01], [0.24, -0.06], [0.52, -0.02], [0.7, 0.08]]);
    for (const x of [0.12, 0.28, 0.44]) p.line(light(look, plume, 0.5), 0.02, [x, -0.05], [x + 0.08, -0.15]);
  });
}

interface Rider {
  hip: Dot;
  neck: Dot;
  hands: readonly [Dot, Dot];
  mood: Mood;
  nod: number;
}
const RIDERS: readonly Rider[] = [
  { hip: [0, 0], neck: [0.06, -0.32], hands: [[0.3, -0.06], [0.24, -0.12]], mood: 'smile', nod: -0.05 },
  { hip: [0, 0], neck: [-0.16, -0.29], hands: [[-0.36, -0.52], [0.16, -0.14]], mood: 'laugh', nod: -0.35 },
  { hip: [0, 0], neck: [0.1, -0.31], hands: [[0.3, -0.04], [0.26, -0.08]], mood: 'puff', nod: 0.05 },
  { hip: [0, 0], neck: [-0.1, -0.31], hands: [[0.12, -0.42], [0.18, -0.16]], mood: 'open', nod: -0.2 },
];

// ── Tents and people at the edge ─────────

const TENTS: readonly ((pen: Pen, show: Show, suit: Suit, kind: number, size: number) => Dot)[] = [
  (pen, show, suit, kind, size) => { // Round, with a pointed roof
    const { look, gold } = show;
    const wall: Trace = (c) => {
      c.moveTo(-0.96, -1.42);
      c.lineTo(0.96, -1.42);
      c.lineTo(1.12, 0);
      c.quadraticCurveTo(0, 0.14, -1.12, 0);
      c.closePath();
    };
    pen.form(look.pale, wall);
    pen.clip(wall, () => {
      for (let i = -3; i < 4; i += 1) if (i % 2) pen.facet(suit[1], [i * 0.3 - 0.15, -1.5], [i * 0.3 + 0.15, -1.5], [i * 0.35 + 0.18, 0.2], [i * 0.35 - 0.18, 0.2]);
    });
    pen.poly(deep(look, suit[1], 0.55), [[-0.05, -1.2], [0.24, 0.07], [-0.3, 0.07]]);
    pen.poly(light(look, suit[1], 0.4), [[-0.05, -1.24], [-0.3, 0.07], [-0.46, 0.06]]);
    drawCloth(pen, (c) => {
      c.moveTo(0, -2.7);
      c.quadraticCurveTo(-0.4, -1.8, -1.1, -1.5);
      c.quadraticCurveTo(0, -1.24, 1.1, -1.5);
      c.quadraticCurveTo(0.4, -1.8, 0, -2.7);
    }, kind === 2 ? 1 : kind, suit, size * 0.9, [-1.2, -2.8, 1.2, -1.2]);
    for (let i = 0; i < 9; i++) pen.poly(i % 2 ? gold : suit[1], [[-1.08 + i * 0.24, -1.5 + 0.13 * Math.sin((i / 9) * Math.PI)], [-0.84 + i * 0.24, -1.5 + 0.13 * Math.sin(((i + 1) / 9) * Math.PI)], [-0.96 + i * 0.24, -1.22 + 0.13 * Math.sin(((i + 0.5) / 9) * Math.PI)]]);
    pen.ball(gold, 0, -2.72, 0.07);
    return [0, -2.78];
  },
  (pen, show, suit, kind, size) => { // Long, with two poles
    const { look, gold } = show;
    pen.form(light(look, suit[0], 0.35), (c) => {
      c.moveTo(-1.3, 0);
      c.lineTo(-1.16, -1.06);
      c.lineTo(1.16, -1.06);
      c.lineTo(1.3, 0);
      c.quadraticCurveTo(0, 0.12, -1.3, 0);
    });
    for (const x of [-0.92, -0.46, 0.46, 0.92]) pen.line(suit[1], 0.07, [x * 0.92, -1.0], [x, 0]);
    pen.poly(deep(look, suit[1], 0.55), [[-0.26, -1.0], [0.26, -1.0], [0.36, 0.06], [-0.36, 0.06]]);
    drawCloth(pen, (c) => {
      c.moveTo(-0.7, -2.3);
      c.quadraticCurveTo(0, -1.8, 0.7, -2.3);
      c.quadraticCurveTo(0.84, -1.5, 1.44, -1.12);
      c.quadraticCurveTo(0, -0.8, -1.44, -1.12);
      c.quadraticCurveTo(-0.84, -1.5, -0.7, -2.3);
    }, kind, suit, size, [-1.5, -2.4, 1.5, -0.8]);
    for (const x of [-0.7, 0.7]) pen.ball(gold, x, -2.32, 0.06);
    return [0.7, -2.36];
  },
  (pen, show, suit, kind, size) => { // Small and narrow, like a bell
    const { look, gold } = show;
    const bell: Trace = (c) => {
      c.moveTo(0, -2.36);
      c.bezierCurveTo(-0.16, -1.7, -0.7, -1.7, -0.7, -1.2);
      c.lineTo(-0.86, 0);
      c.quadraticCurveTo(0, 0.12, 0.86, 0);
      c.lineTo(0.7, -1.2);
      c.bezierCurveTo(0.7, -1.7, 0.16, -1.7, 0, -2.36);
    };
    drawCloth(pen, bell, kind === 2 ? 7 : kind, suit, size, [-0.9, -2.4, 0.9, 0.2]);
    pen.poly(deep(look, suit[1], 0.55), [[0, -1.1], [0.26, 0.05], [-0.26, 0.05]]);
    for (const s of [-1, 1]) pen.poly(look.pale, [[0, -1.14], [s * 0.26, 0.05], [s * 0.42, 0.04]]);
    pen.ball(gold, 0, -2.38, 0.06);
    return [0, -2.42];
  },
];

/** A very long pennant of triangles */
function drawPennant(pen: Pen, { brown }: Show, [x, y]: Dot, long: number, suit: Suit, wave: number) {
  pen.line(brown, 0.05, [x, y], [x, y - 0.5]);
  const spots = Array.from({ length: 13 }, (_, i) => {
    const t = i / 12;
    return [x + t * long, y - 0.36 + Math.sin(t * 5.6 + wave) * 0.13 * t + t * 0.1, 0.17 * (1 - t * 0.82)] as const;
  });
  const flag: Trace = (c) => {
    for (const [px, py, w] of spots) c.lineTo(px, py - w);
    for (const [px, py, w] of [...spots].reverse()) c.lineTo(px, py + w);
    c.closePath();
  };
  pen.form(suit[1], flag);
  pen.clip(flag, () => {
    for (let i = 0; i < 12; i++) {
      const [a, b] = [spots[i], spots[i + 1]];
      if (i % 2 === 0) pen.facet(suit[2], [a[0], a[1] - a[2] * 1.1], [b[0], b[1]], [a[0], a[1] + a[2] * 1.1]);
      else pen.facet(suit[3], [(a[0] + b[0]) / 2, a[1] - a[2] * 0.5], [b[0], b[1]], [(a[0] + b[0]) / 2, a[1] + a[2] * 0.5], [a[0], a[1]]);
    }
  });
}

type Guest = (pen: Pen, show: Show, wear: Wear, suit: Suit) => void;
const GUESTS: readonly Guest[] = [
  (pen, { look, gold, brown }, wear, suit) => { // The page sleeps on the drum
    pen.box(suit[1], -0.42, -0.4, 0.84, 0.4, 0.06);
    for (let i = 0; i < 5; i++) pen.curve(gold, 0.026, [[-0.4 + i * 0.16, -0.38], [-0.32 + i * 0.16, -0.04], [-0.24 + i * 0.16, -0.38]]);
    pen.ball(look.pale, 0, -0.4, 0.44, 0.09);
    drawPerson(pen, { ...wear, child: true, hat: 'beret', cloth: 4 }, { hip: [0.0, -0.5], neck: [-0.3, -0.58], hands: [[-0.56, -0.2], [-0.42, -0.22]], feet: [[0.42, -0.12], [0.46, -0.04]], legs: [1, 1], nod: -0.5, mood: 'sleep' });
    pen.line(brown, 0.03, [-0.5, -0.02], [-0.9, -0.05]);
  },
  (pen, { look, gold, brown, red }, wear) => { // Snacks
    drawPerson(pen, { ...wear, hat: 'straw', build: 1.3 }, { hip: [0, -0.45], neck: [0, -0.77], hands: [[0.28, -0.5], [0.32, -0.5]], feet: [[-0.1, 0], [0.12, 0]], mood: 'open' });
    pen.curve(brown, 0.03, [[-0.02, -0.74], [0.2, -0.62], [0.5, -0.46]]);
    pen.box(brown, 0.08, -0.47, 0.62, 0.11, 0.02);
    for (let i = 0; i < 3; i++) {
      pen.stroke(deep(look, gold, 0.5), 0.07, (c) => c.arc(0.18 + i * 0.2, -0.55, 0.06, 0, TAU));
      pen.stroke(gold, 0.04, (c) => c.arc(0.18 + i * 0.2, -0.55, 0.06, 0, TAU));
    }
    pen.poly(red, [[0.1, -0.36], [0.68, -0.36], [0.6, -0.26], [0.5, -0.36], [0.4, -0.26], [0.3, -0.36], [0.2, -0.26]]);
  },
  (pen, show, wear, suit) => { // A squire with spare feathers
    const { colors } = show;
    drawPerson(pen, { ...wear, hat: 'band', cloth: 4 }, { hip: [0, -0.45], neck: [-0.02, -0.77], hands: [[0.2, -0.56], [0.22, -0.46]], feet: [[-0.1, 0], [0.1, 0]], mood: 'smile' });
    for (let i = 0; i < 4; i++) pen.at(0.22, -0.5, 1, (p) => {
      p.line(show.brown, 0.035, [0, 0.3], [0, -0.5]);
      p.blob(i === 1 ? suit[1] : colors[wrap(i, colors.length)], [[0, -0.36], [-0.12, -0.56], [-0.1, -0.84], [0.04, -1.0], [0.12, -0.8], [0.1, -0.54]]);
    }, -0.3 + i * 0.24);
  },
  (pen, show, wear, suit) => { // The herald
    const { gold } = show;
    drawPerson(pen, { ...wear, hat: 'beret', cloth: 3 }, { hip: [0, -0.45], neck: [-0.03, -0.77], hands: [[0.24, -0.98], [0.3, -0.92]], feet: [[-0.12, 0], [0.1, 0]], mood: 'puff', nod: -0.15 });
    pen.at(0.12, -0.92, 1, (p) => {
      p.poly(suit[1], [[0.2, 0.02], [0.62, 0.02], [0.62, 0.36], [0.41, 0.24], [0.2, 0.36]]);
      p.facet(suit[2], [0.41, 0.04], [0.54, 0.14], [0.41, 0.23], [0.28, 0.14]);
      p.limb(gold, [[0, 0], [0.7, 0]], [0.024, 0.03]);
      p.poly(gold, [[0.68, -0.03], [0.9, -0.13], [0.9, 0.13], [0.68, 0.03]]);
    }, -0.22);
  },
  (pen, show, _, suit) => { // The dog has a feather too
    const { look, brown } = show;
    const fur = lerpColor(brown, look.pale, 0.35);
    pen.at(0, 0, 1.0, (p) => drawDog(p, fur, deep(look, fur, 0.3), suit[1]));
    pen.at(0.62, -0.42, 0.7, (p) => p.blob(suit[2], [[-0.12, 0], [0.1, -0.16], [0.4, -0.2], [0.72, -0.02], [0.5, 0.1], [0.2, 0.14]]), -0.4);
  },
  (pen, show, wear) => { // Two who cheer
    const { look } = show;
    for (const [x, k] of [[-0.24, 0], [0.24, 1]] as const) pen.at(x, 0, 0.94, (p) => drawPerson(p, { ...wear, child: k === 1, hat: k ? 'crown' : 'veil', hatColor: k ? show.gold : look.pale, legs: 'skirt', top: show.colors[wrap(k + 1, show.colors.length)], low: show.colors[wrap(k + 1, show.colors.length)], style: k ? 5 : 1 }, { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.24, -1.04], [0.24, -1.0]], feet: [[-0.08, 0], [0.08, 0]], arms: [1, -1], face: 0, mood: 'laugh' }));
  },
];

// scheme-mode: semantic — bg for the lawn's tint, foregrounds for cloths, tents and pennants
export const friendlyJoustLists: PatternGenerator = {
  name: 'friendly-joust-lists',
  displayName: 'Friendly Joust Lists',
  description:
    'Knights on horses in cloths of triangles, wedges and lozenges tickle each other with feather lances. One rides a goose, one forgot the trousers, the page sleeps on a drum, and long pennants fly from the tents.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const horseSize = getParam(options, paramDefs, 'horseSize');
    const lozenges = getParam(options, paramDefs, 'lozenges');
    const pageantry = getParam(options, paramDefs, 'pageantry');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.126, 28);
    const [slideX, slideY, firstSuit, firstCloth, firstGag, firstGuest, hue, wind] = rolls(forkRand(rand), 8);
    const boutAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const grassAt = forkPlaces(rand);
    const colors = look.brights;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.03);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const lawn = single ? lerpColor(bg, colors[0], night ? 0.12 : 0.14) : lerpColor(bg, vivid(look, pick([140, 140, 95, 165], hue), night ? 20 : 70, 42), 0.8);
    const show: Show = {
      look,
      colors,
      lawn,
      steel: lerpColor(ink, pale, night ? 0.72 : 0.68),
      gold: near(look, 45, night ? 0.84 : 0.74),
      red: near(look, 6, 0.46),
      brown: single ? lerpColor(ink, pale, 0.36) : lerpColor(near(look, 26, 0.38), ink, 0.08),
      coal: lerpColor(ink, pale, 0.16),
    };
    const { brown, steel, gold } = show;
    const hides = single
      ? [lerpColor(ink, pale, 0.86), lerpColor(ink, pale, 0.5), lerpColor(ink, pale, 0.3)]
      : [lerpColor(pale, brown, 0.08), lerpColor(brown, pale, 0.12), lerpColor(ink, pale, 0.28), lerpColor(near(look, 32, 0.62), pale, 0.25), lerpColor(steel, pale, 0.1)];
    /** A ground, two strong tones and an accent that are easy to tell from each other */
    const suitOf = (k: number): Suit => {
      const n = colors.length;
      const a = colors[wrap(k, n)];
      const b = distinct(a, [colors[wrap(k + 2, n)], colors[wrap(k + 3, n)], colors[wrap(k + 1, n)], pale], 110);
      if (single) return [pale, toned(look, a, 0.36), toned(look, a, 0.66), ink];
      return wrap(k, 3) === 0 ? [a, pale, b, gold] : [pale, a, b, distinct(b, [gold, ink], 90)];
    };

    const offX = (slideX - 0.5) * BOUT;
    const offY = 1.6 + (slideY - 0.5) * 1.6;
    const turf = offY;
    // Cut grass, in large lozenges
    pen.flat(lawn, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const cut = lerpColor(lawn, night ? pale : ink, night ? 0.05 : 0.055);
    for (let j = Math.floor((-halfY - turf) / 0.8) - 1; j * 0.8 + turf < halfY + 0.8; j++) for (let i = Math.floor((-halfX - offX) / 2.8) - 1; i * 2.8 + offX < halfX + 2.8; i++) {
      const [x, y] = [offX + i * 2.8 + (wrap(j, 2) ? 1.4 : 0), turf + j * 0.8];
      pen.facet(cut, [x - 1.4, y], [x, y - 0.8], [x + 1.4, y], [x, y + 0.8]);
    }

    const s = horseSize;
    const [firstRow, lastRow] = [Math.floor((-halfY - offY) / ROW), Math.ceil((halfY - offY + 3.4 * s) / ROW)];
    for (let row = firstRow; row <= lastRow; row++) {
      const ground = offY + row * ROW;
      const shift = offX + wrap(row, 2) * BOUT * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / BOUT) - 1, Math.ceil((halfX - shift) / BOUT) + 1];
      // Sand where they ride
      pen.form(lerpColor(near(look, 40, night ? 0.4 : 0.8), lawn, 0.3), (c) => {
        c.moveTo(-halfX - 0.2, ground - 0.66);
        c.lineTo(halfX + 0.2, ground - 0.66);
        c.lineTo(halfX + 0.2, ground + 0.22);
        c.lineTo(-halfX - 0.2, ground + 0.22);
        c.closePath();
      }, 0);
      // Tents stand in the gaps, behind the riders
      for (let bout = from; bout <= to; bout++) {
        const own = rolls(boutAt(row, bout, 1), 6);
        const k = bout + row * 3;
        for (const [side, x, size] of [[0, shift + (bout + 0.5) * BOUT - 0.3, 0.98], [1, shift + bout * BOUT + (own[1] - 0.5) * 0.8, 0.84]] as const) {
          if (own[side * 2] > pageantry || Math.abs(x) > halfX + 4.4) continue;
          pen.at(x, ground - 0.78, size, (p) => {
            const suit = suitOf(k * 2 + side * 3 + 1 + Math.floor(firstSuit * 7));
            p.disc(withAlpha(ink, 0.18), 0.1, 0.04, 1.3, 0.12);
            const top = TENTS[wrap(k + side * 2 + Math.floor(own[3] * 1.5), 3)](p, show, suit, wrap(k * 3 + side * 4 + Math.floor(firstCloth * 8), 8), lozenges);
            drawPennant(p, show, top, 1.7 + own[4] * 0.9, suit, own[5] * TAU);
          }, 0, wind < 0.5);
        }
      }
      for (let i = Math.floor((-halfX - shift) / 1.1) - 1; i * 1.1 + shift < halfX; i++) {
        const [a, b, c] = rolls(grassAt(row, i), 3);
        const [x, y] = [shift + (i + a) * 1.1, ground + 0.34 + b * 0.24];
        if (c < 0.5) for (const t of [-0.05, 0, 0.05]) pen.line(deep(look, lawn, 0.4), 0.026, [x + t, y], [x + t * 2.2, y - 0.12]);
        else if (c < 0.75) pen.disc(pale, x, y, 0.045);
      }

      const rider = (bout: number, side: 0 | 1) => {
        const own = rolls(boutAt(row, bout, 2 + side), 5);
        const k = bout * 2 + row * 5 + side;
        const x = shift + bout * BOUT + (side ? HALF : -HALF) * (0.6 + s * 0.4);
        if (Math.abs(x) > halfX + 2.6 * s) return;
        const suit = suitOf(k * 2 + side + Math.floor(firstSuit * 7));
        const cloth = wrap(k * 3 + Math.floor(firstCloth * 8), 8);
        const gag = wrap(k + Math.floor(firstGag * 9), 9);
        const y = ground - (side ? 0.56 : 0);
        const goose = gag === 4;
        pen.at(x, y, s, (p) => {
          p.disc(withAlpha(ink, 0.22), 0, 0.02, 1.3, 0.12);
          const wear = { ...wearOf(look, wearAt(row, bout, side), lawn, colors), hat: 'none' as Hat, legs: 'trousers' as const, top: steel, trim: suit[1], cloth: 3, low: steel, sleeve: 1, shoe: lerpColor(steel, ink, 0.3), child: gag === 7 };
          if (wear.style === 2 || wear.style === 4) wear.style = 1;
          if (goose) drawGoose(p, show, suit, cloth, lozenges);
          else drawHorse(p, show, hides[Math.floor(own[0] * hides.length)], distinct(suit[0], [lerpColor(ink, pale, 0.2), pale, brown], 80), suit, cloth, lozenges);
          const seat = goose ? SADDLE - 0.02 : SADDLE;
          // The saddle
          p.blob(brown, [[-0.34, seat - 0.12], [-0.2, seat + 0.03], [0.2, seat + 0.0], [0.38, seat - 0.16], [0.36, seat + 0.08], [0, seat + 0.2], [-0.32, seat + 0.1]]);
          const pose = gag === 7 ? RIDERS[2] : RIDERS[wrap(k + Math.floor(own[1] * 2) * 2, 4)];
          p.at(0, seat - 0.05, 1.52, (q) => {
            const hand = pose.hands[1];
            const feet: readonly [Dot, Dot] = [[0.22, 0.32], [0.2, 0.34]];
            const lance = () => q.at(hand[0], hand[1], 1, (l) => featherLance(l, show, 1.5 + own[2] * 0.12, gag === 7 ? brown : pale, suit[1], colors[wrap(k + 3, colors.length)]), side ? 0.02 : -0.27 + own[3] * 0.05);
            drawPerson(q, wear, { hip: pose.hip, neck: pose.neck, hands: pose.hands, feet, legs: [-1, -1], nod: pose.nod, mood: pose.mood }, {
              back: gag === 1 ? (b) => b.blob(suit[1], [[0.02, 0], [-0.12, 0.1], [-0.42, 0.24], [-0.72, 0.2], [-0.66, 0.36], [-0.4, 0.44], [0, 0.34]]) : undefined,
              head: gag === 7 ? saucepan(show) : helmet(show, colors[wrap(k + 1, colors.length)], suit[2]),
              held: [null, null],
            });
            // One leg that shows what was forgotten
            if (gag === 2 || gag === 6) {
              const start: Dot = [pose.hip[0] + 0.02, pose.hip[1]];
              const knee = elbow(start, feet[1], 0.228, 0.222, -1);
              q.limb(pale, [start, knee, between(knee, feet[1], 0.8)], [0.074, 0.064, 0.056]);
              for (const [a, b, n] of [[start, knee, 4], [knee, between(knee, feet[1], 0.8), 3]] as const) for (let i = 0; i < n; i++) {
                const m = between(a, b, (i + 0.5) / n);
                const turn = Math.atan2(b[1] - a[1], b[0] - a[0]) + Math.PI / 2;
                q.line(show.red, 0.03, polar(0.05, turn, ...m), polar(-0.05, turn, ...m));
              }
            }
            lance();
            // The hand goes round the pole again
            q.ball(lerpColor(steel, ink, 0.2), hand[0], hand[1], 0.05);
          });
          // Laughter
          if (pose.mood === 'laugh') for (let i = 0; i < 3; i++) p.line(night ? pale : ink, 0.03, polar(0.34, -2.5 + i * 0.36, -0.2, seat - 0.74), polar(0.5, -2.5 + i * 0.36, -0.2, seat - 0.74));
        }, 0, side === 1);
      };
      for (let bout = from; bout <= to; bout++) rider(bout, 1);
      // The barrier, painted with triangles
      const [low, high] = [ground - 0.3, ground - 0.76];
      const paint = suitOf(row + Math.floor(firstSuit * 7) + 2);
      for (let i = Math.floor((-halfX - shift) / 1.4) - 1; i * 1.4 + shift < halfX + 0.4; i++) pen.box(brown, shift + i * 1.4 - 0.06, high - 0.1, 0.12, low - high + 0.26, 0.02);
      pen.form(paint[0], (c) => c.rect(-halfX - 0.2, high, halfX * 2 + 0.4, low - high));
      const step = 0.42;
      for (let i = Math.floor((-halfX - shift) / step) - 1; i * step + shift < halfX + 0.4; i++) {
        const x = shift + i * step;
        pen.facet(i % 2 ? paint[1] : paint[2], [x, low - 0.03], [x + step / 2, high + 0.04], [x + step, low - 0.03]);
      }
      pen.form(gold, (c) => c.rect(-halfX - 0.2, high - 0.05, halfX * 2 + 0.4, 0.09), 0.024);
      for (let bout = from; bout <= to; bout++) rider(bout, 0);
      for (let bout = from; bout <= to; bout++) {
        const own = rolls(boutAt(row, bout, 4), 5);
        const k = bout + row * 3;
        for (const [i, x] of [[0, shift + (bout + 0.5) * BOUT - 0.5], [1, shift + (bout + 0.5) * BOUT + 0.62]] as const) if (own[i] < pageantry && Math.abs(x) < halfX + 1.4) pen.at(x, ground + 0.3 + own[2 + i] * 0.12, 1.02, (p) => {
          p.disc(withAlpha(ink, 0.2), 0, 0.01, 0.4, 0.055);
          GUESTS[wrap(k * 2 + i + Math.floor(firstGuest * 6), 6)](p, show, wearOf(look, wearAt(row, bout, 5 + i), lawn, colors), suitOf(k + i * 2));
        }, 0, own[4] < 0.5);
      }
    }
    ctx.restore();
  },
};
