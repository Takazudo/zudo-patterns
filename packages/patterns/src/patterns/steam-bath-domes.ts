import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'domeSize', label: 'Dome size', type: 'slider', min: 0.7, max: 1.3, step: 0.05, defaultValue: 1 },
  { key: 'steam', label: 'Steam', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
  { key: 'guests', label: 'Guests', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.95 },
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

interface Show {
  look: Look;
  colors: readonly string[];
  wall: string;
  stone: string;
  copper: string;
  brown: string;
  water: string;
  foam: string;
  tile: string;
  trim: string;
}

type Hall = (pen: Pen, show: Show, wear: (j: number) => Wear) => void;

/** A hall is this wide, a storey this high */
const PLACE = 4.5;
const ROW = 4.5;
/** Where the dome starts, and how far it reaches */
const SPRING = -2.2;
const ROUND = 1.9;
const RISE = 1.56;
const HALF = 2.04;
const TALL = 1.24;

/** A star with eight points */
const traceStar = (c: Ctx, x: number, y: number, r: number, squeeze = 1, points = 8, inner = 0.62) => {
  for (let q = 0; q < points * 2; q++) {
    const [dx, dy] = polar(q % 2 ? r * inner : r, -Math.PI / 2 + (q * Math.PI) / points);
    if (q === 0) c.moveTo(x + dx * squeeze, y + dy);
    else c.lineTo(x + dx * squeeze, y + dy);
  }
  c.closePath();
};

/** A cloth around the shoulders */
const shawl = (color: string, stripe: string, way: number) => (pen: Pen) => {
  for (const s of [-1, 1]) {
    const line: Dot[] = [[-0.03 * way, 0.0], [s * 0.066, 0.05], [s * 0.076, 0.2]];
    pen.limb(color, line, [0.03, 0.04, 0.036], 0.018);
    pen.line(stripe, 0.016, [s * 0.076 - 0.03, 0.17], [s * 0.076 + 0.03, 0.17]);
    pen.line(stripe, 0.016, [s * 0.076 - 0.03, 0.2], [s * 0.076 + 0.03, 0.2]);
  }
};

function drawBowl(pen: Pen, copper: string, water?: string) {
  const { look } = pen;
  pen.form(copper, (c) => {
    c.moveTo(-0.17, -0.05);
    c.quadraticCurveTo(-0.13, 0.09, 0, 0.09);
    c.quadraticCurveTo(0.13, 0.09, 0.17, -0.05);
    c.closePath();
  }, 0.022);
  pen.ball(water ?? deep(look, copper, 0.4), 0, -0.05, 0.17, 0.035, 0, 0.018);
  pen.line(light(look, copper, 0.6), 0.018, [-0.09, 0.01], [-0.04, 0.05]);
}

interface Place {
  x: number;
  /** Height of the seat; nothing for someone who stands */
  seat?: number;
  face?: -1 | 0 | 1;
  hands?: readonly [Dot, Dot];
  mood?: Mood;
  nod?: number;
  lean?: number;
  feet?: readonly [Dot, Dot];
  extra?: Extras;
  arms?: readonly [number, number];
  /** Height of the floor under the feet */
  up?: number;
}

/** A guest in a wrapped cloth, who sits or stands */
function drawGuest(pen: Pen, show: Show, wear: Wear, { x, seat, face = 1, hands, mood, nod = 0, lean = 0, feet, extra = {}, arms, up = 0 }: Place) {
  const { look } = show;
  const way = face || 1;
  const cloth = distinct(wear.top, [look.pale, ...show.colors], 90);
  const pose: Pose = seat === undefined
    ? { hip: [0, -0.43], neck: [lean, -0.77], hands: hands ?? [[way * 0.12, -0.5], [way * 0.1, -0.46]], feet: feet ?? (face === 0 ? [[-0.07, 0], [0.07, 0]] : [[-0.07, 0], [0.08, 0]]), face, nod, mood, arms }
    : { hip: [0, -0.07], neck: [lean, -0.4], hands: hands ?? (face === 0 ? [[-0.16, -0.12], [0.16, -0.12]] : [[way * 0.2, -0.12], [way * 0.18, -0.1]]), feet: feet ?? (face === 0 ? [[-0.12, seat / TALL], [0.12, seat / TALL]] : [[way * 0.2, seat / TALL], [way * 0.27, seat / TALL]]), face, nod, mood, arms };
  pen.at(x, seat === undefined ? -up : -seat - up, TALL, (p) => drawPerson(p, wear, pose, { chest: shawl(cloth, distinct(cloth, [wear.top, look.ink], 60), face), ...extra }));
}

/** Someone who lies on the warm stone, wrapped from the chest to the knees. The head is on the left. */
function drawLying(pen: Pen, show: Show, wear: Wear, legs: readonly Dot[], mood: Mood) {
  pen.at(0, 0, TALL, (p) => {
    p.limb(wear.skin, [[0.06, -0.08], [-0.08, -0.02], [-0.2, -0.03]], [0.04, 0.034, 0.028]);
    p.limb(wear.skin, legs, legs.map((_, i) => 0.052 - i * 0.008));
    const [knee] = legs.slice(1);
    const body: Dot[] = [[0.06, -0.09], [0.26, -0.115], [legs[0][0], legs[0][1]], between(legs[0], knee, 0.75)];
    p.limb(wear.top, body, [0.075, 0.09, 0.098, 0.085]);
    for (const [a, b, t] of [[0, 1, 0.35], [0, 1, 0.85], [1, 2, 0.5], [2, 3, 0.05], [2, 3, 0.6]] as const) {
      const [x, y] = between(body[a], body[b], t);
      const turn = Math.atan2(body[b][1] - body[a][1], body[b][0] - body[a][0]) + Math.PI / 2;
      p.line(wear.trim, 0.024, polar(0.072, turn, x, y), polar(-0.072, turn, x, y));
    }
    p.at(-0.075, -0.125, 0.108, (h) => drawHead(h, wear, -1, mood), -0.2, false, 0.13);
  });
}

function drawBench(pen: Pen, show: Show, from: number, to: number, high: number) {
  const { look, stone, tile, trim } = show;
  pen.box(stone, from, -high, to - from, high, [0.05, 0.05, 0, 0]);
  const count = Math.max(3, Math.round((to - from) / 0.3));
  const step = (to - from) / count;
  pen.flat(tile, from + 0.02, -high + 0.13, to - from - 0.04, high - 0.2);
  pen.form(trim, (c) => {
    for (let i = 0; i < count; i++) {
      const [x, y] = [from + (i + 0.5) * step, -high / 2 + 0.03];
      const r = Math.min(step * 0.42, (high - 0.24) / 2);
      c.moveTo(x, y - r);
      c.lineTo(x + step * 0.42, y);
      c.lineTo(x, y + r);
      c.lineTo(x - step * 0.42, y);
      c.closePath();
    }
  }, 0);
  pen.flat(light(look, stone, 0.5), from + 0.04, -high + 0.03, to - from - 0.08, 0.05, 0.02);
}

/** A small basin at the wall, with a tap and a thread of water */
function drawBasin(pen: Pen, show: Show, x: number) {
  const { stone, copper, water, tile } = show;
  pen.box(copper, x - 0.05, -1.02, 0.1, 0.12, 0.03, 0.02);
  pen.limb(copper, [[x, -0.96], [x + 0.02, -0.92], [x + 0.02, -0.86]], [0.03, 0.03, 0.026], 0.018);
  pen.line(water, 0.035, [x + 0.02, -0.82], [x + 0.02, -0.58]);
  pen.form(stone, (c) => {
    c.moveTo(x - 0.36, -0.62);
    c.lineTo(x + 0.36, -0.62);
    c.quadraticCurveTo(x + 0.3, -0.3, x + 0.12, -0.27);
    c.lineTo(x + 0.16, 0);
    c.lineTo(x - 0.16, 0);
    c.lineTo(x - 0.12, -0.27);
    c.quadraticCurveTo(x - 0.3, -0.3, x - 0.36, -0.62);
  });
  pen.ball(water, x, -0.62, 0.34, 0.055, 0, 0.02);
  for (const dx of [-0.18, 0, 0.18]) pen.facet(tile, [x + dx, -0.53], [x + dx + 0.06, -0.45], [x + dx, -0.37], [x + dx - 0.06, -0.45]);
}

const HALLS: readonly Hall[] = [
  // A very strong massage
  (pen, show, wear) => {
    const { look, foam } = show;
    drawBench(pen, show, -1.6, 0.98, 0.46);
    pen.at(-0.98, -0.5, 1, (p) => drawLying(p, show, { ...wear(0), hat: 'none' }, [[0.44, -0.12], [0.68, -0.34], [0.78, -0.55]], 'open'));
    const strong = { ...wear(1), style: 6, hat: 'none' as Hat, build: 1.42, sleeve: 0.45 };
    drawGuest(pen, show, strong, { x: 0.36, face: -1, up: 0.46, hands: [[-0.27, -0.58], [-0.25, -0.5]], lean: 0.1, nod: -0.05, mood: 'puff', feet: [[-0.12, 0], [0.16, 0]], arms: [-1, -1] });
    for (const [x, y, a] of [[-0.56, -1.05, -0.5], [-0.34, -1.12, 0], [-0.14, -1.06, 0.5]]) pen.line(foam, 0.045, [x, y], polar(0.16, a - Math.PI / 2, x, y));
    drawGuest(pen, show, { ...wear(2), hat: 'turban', hatColor: look.pale }, { x: 1.36, face: -1, hands: [[-0.1, -0.68], [-0.07, -0.64]], mood: 'open' });
  },
  // Water from a copper bowl
  (pen, show, wear) => {
    const { copper, water } = show;
    drawBasin(pen, show, -1.42);
    drawBench(pen, show, -0.9, 0.45, 0.42);
    drawGuest(pen, show, { ...wear(0), hat: 'none' }, { x: -0.25, seat: 0.42, face: 0, hands: [[-0.17, -0.44], [0.17, -0.44]], mood: 'laugh', arms: [-1, 1] });
    pen.form(withAlpha(water, 0.9), (c) => {
      c.moveTo(-0.02, -1.62);
      c.quadraticCurveTo(-0.3, -1.6, -0.36, -1.2);
      c.quadraticCurveTo(-0.52, -1.1, -0.5, -0.86);
      c.quadraticCurveTo(-0.42, -1.05, -0.25, -1.13);
      c.quadraticCurveTo(-0.05, -1.08, 0.0, -0.88);
      c.quadraticCurveTo(0.04, -1.12, -0.12, -1.24);
      c.quadraticCurveTo(-0.08, -1.5, 0.06, -1.56);
      c.closePath();
    }, 0.02);
    for (const [x, y, r] of [[-0.62, -0.94, 0.035], [-0.58, -1.2, 0.028], [0.12, -1.02, 0.032], [0.1, -0.8, 0.025]]) pen.disc(water, x, y, r);
    drawGuest(pen, show, { ...wear(1), hat: 'scarf' }, { x: 0.5, face: -1, up: 0, hands: [[-0.35, -1.2], [-0.24, -1.22]], lean: -0.03, mood: 'smile', arms: [1, 1] });
    pen.at(0.13, -1.56, 1, (p) => drawBowl(p, copper), -0.9);
    drawGuest(pen, show, { ...wear(2), child: true }, { x: 1.35, face: -1, hands: [[-0.2, -0.4], [-0.18, -0.36]], mood: 'laugh', extra: { held: [null, (h) => h.at(-0.1, 0.02, 0.9, (b) => drawBowl(b, copper, water))] } });
  },
  // Every song is better under a dome
  (pen, show, wear) => {
    const { look, foam, stone } = show;
    for (const [i, r] of [0.42, 0.66, 0.9].entries()) for (const s of [-1, 1]) pen.arc(withAlpha(foam, 0.8 - i * 0.2), 0.055, 0, -1.25, r, s > 0 ? -0.75 : Math.PI + 0.35, s > 0 ? -0.35 : Math.PI + 0.75);
    drawGuest(pen, show, { ...wear(0), hat: 'turban', hatColor: look.pale }, { x: -1.15, face: 1, hands: [[0.26, -0.74], [-0.2, -0.86]], mood: 'laugh', nod: -0.1, arms: [1, -1] });
    pen.box(stone, -0.42, -0.26, 0.84, 0.26, 0.04);
    drawGuest(pen, show, { ...wear(1), build: 1.35 }, { x: 0, face: 0, up: 0.26, hands: [[-0.36, -0.82], [0.36, -0.8]], mood: 'open', arms: [-1, 1] });
    drawBench(pen, show, 0.75, 1.75, 0.42);
    drawGuest(pen, show, { ...wear(2), hat: 'none' }, { x: 1.2, seat: 0.42, face: 0, hands: [[-0.125, -0.53], [0.125, -0.53]], mood: 'puff', arms: [1, -1] });
  },
  // The cat has the warmest place
  (pen, show, wear) => {
    const { look, brown } = show;
    drawGuest(pen, show, wear(0), { x: -1.15, seat: 0.02, face: 1, hands: [[0.4, -0.12], [-0.12, -0.04]], lean: 0.05, mood: 'smile', nod: 0.15, feet: [[0.36, -0.01], [0.42, -0.01]], arms: [1, -1] });
    const fur = distinct(show.wall, [lerpColor(look.ink, look.pale, 0.42), brown, look.pale], 80);
    pen.disc(withAlpha(show.copper, 0.34), 0.06, -0.02, 0.8, 0.1);
    pen.at(0.02, 0, 1.12, (p) => drawCat(p, fur, distinct(fur, [look.pale, look.ink], 90), 'sleep'));
    for (const [i, r] of [0.05, 0.075, 0.1].entries()) pen.stroke(show.foam, 0.03, (c) => c.ellipse(0.62 + i * 0.13, -0.62 - i * 0.17, r, r, 0, 0, TAU));
    drawGuest(pen, show, { ...wear(1), hat: 'turban', hatColor: look.pale, build: 1.3 }, { x: 1.38, seat: 0.02, face: -1, hands: [[-0.14, -0.12], [-0.12, -0.1]], lean: 0.08, mood: 'sleep', nod: 0.3, feet: [[-0.4, -0.01], [-0.36, -0.01]] });
  },
  // Tea after the bath
  (pen, show, wear) => {
    const { look, copper } = show;
    drawBench(pen, show, -1.72, 0.55, 0.42);
    const glass = (h: Pen) => {
      h.poly(show.foam, [[-0.035, -0.12], [0.035, -0.12], [0.022, -0.06], [0.034, 0.0], [-0.034, 0.0], [-0.022, -0.06]], 0.014);
      h.facet(copper, [-0.03, -0.09], [0.03, -0.09], [0.02, -0.05], [0.028, -0.01], [-0.028, -0.01], [-0.02, -0.05]);
    };
    drawGuest(pen, show, { ...wear(0), hat: 'turban', hatColor: look.pale }, { x: -1.25, seat: 0.42, face: 1, hands: [[0.17, -0.3], [0.16, -0.12]], mood: 'shut', extra: { held: [glass, null] } });
    drawGuest(pen, show, wear(1), { x: -0.35, seat: 0.42, face: 0, hands: [[-0.16, -0.12], [0.16, -0.34]], mood: 'laugh', extra: { held: [null, glass] }, arms: [1, -1] });
    drawGuest(pen, show, { ...wear(2), legs: 'trousers', sleeve: 0.45, hat: 'cap' }, { x: 1.2, face: -1, hands: [[-0.28, -0.6], [-0.25, -0.58]], mood: 'smile', arms: [-1, -1] });
    pen.ball(copper, 0.78, -0.76, 0.34, 0.05);
    for (const dx of [-0.2, 0, 0.2]) pen.at(0.78 + dx, -0.78, 1.2, glass);
  },
  // Somewhere below the foam there is a guest
  (pen, show, wear) => {
    const { look, foam } = show;
    drawBench(pen, show, -1.35, 1.0, 0.46);
    const me = { ...wear(0), hat: 'none' as Hat };
    for (const y of [-0.62, -0.56]) pen.limb(me.skin, [[0.5, y + 0.02], [0.86, y]], [0.06, 0.045]);
    for (const y of [-0.67, -0.59]) pen.limb(me.skin, [[0.88, y], [0.9, y - 0.1]], [0.04, 0.03]);
    pen.blob(foam, [[-0.62, -0.46], [-0.78, -0.62], [-0.6, -0.86], [-0.42, -0.86], [-0.3, -1.1], [-0.02, -1.14], [0.16, -0.98], [0.36, -0.98], [0.5, -0.78], [0.7, -0.72], [0.72, -0.5], [0.5, -0.46]]);
    for (const [x, y, r] of [[-0.42, -0.66, 0.1], [-0.08, -0.86, 0.13], [0.22, -0.7, 0.1], [0.46, -0.62, 0.07], [-0.16, -0.6, 0.07]]) pen.arc(deep(look, foam, 0.16), 0.03, x, y, r, 0.4, 3.4);
    pen.at(-0.86, -0.68, 0.135, (h) => drawHead(h, me, 0, 'laugh'), -0.4, false, 0.13);
    pen.at(-0.94, -0.87, 1, (p) => p.blob(foam, [[-0.12, 0.04], [-0.1, -0.08], [0.02, -0.12], [0.12, -0.04], [0.1, 0.05]], 0.02), -0.4);
    drawGuest(pen, show, { ...wear(1), hat: 'scarf', sleeve: 0.45 }, { x: 1.42, face: -1, hands: [[-0.36, -0.95], [-0.3, -0.98]], lean: -0.04, mood: 'smile', arms: [-1, -1] });
    pen.limb(light(look, show.trim, 0.55), [[1.0, -1.2], [0.72, -1.36], [0.42, -1.3], [0.24, -1.16]], [0.05, 0.12, 0.17, 0.1]);
    for (const [x, y, r] of [[0.1, -1.32, 0.05], [-0.42, -1.26, 0.04], [0.02, -1.5, 0.035]]) pen.ball(foam, x, y, r, undefined, 0, 0.016);
  },
  // Feet in the pool
  (pen, show, wear) => {
    const { look, water, copper, stone, foam } = show;
    drawBench(pen, show, -1.5, -0.62, 0.42);
    drawBench(pen, show, 0.62, 1.5, 0.42);
    pen.curve(water, 0.045, [[0, -0.5], [-0.06, -0.92], [-0.22, -0.96], [-0.3, -0.5]]);
    pen.curve(water, 0.045, [[0, -0.5], [0.06, -0.92], [0.22, -0.96], [0.3, -0.5]]);
    pen.box(stone, -0.05, -0.62, 0.1, 0.4, 0.03);
    drawGuest(pen, show, { ...wear(0), hat: 'turban', hatColor: look.pale }, { x: -0.92, seat: 0.42, face: 1, hands: [[-0.16, -0.05], [0.1, -0.12]], lean: -0.05, mood: 'shut', feet: [[0.26, 0.2], [0.33, 0.2]] });
    drawGuest(pen, show, { ...wear(1), child: true }, { x: 0.92, seat: 0.42, face: -1, hands: [[-0.2, -0.36], [-0.17, -0.3]], mood: 'laugh', feet: [[-0.26, 0.16], [-0.32, 0.14]], extra: { held: [null, (h) => h.at(-0.08, -0.02, 0.9, (b) => drawBowl(b, copper, water), -0.6)] } });
    pen.poly(stone, [[-0.62, -0.3], [0.62, -0.3], [0.56, 0], [-0.56, 0]]);
    pen.ball(water, 0, -0.3, 0.6, 0.07, 0, 0.02);
    for (let i = 0; i < 5; i++) pen.facet(show.tile, [-0.4 + i * 0.2, -0.2], [-0.33 + i * 0.2, -0.12], [-0.4 + i * 0.2, -0.04], [-0.47 + i * 0.2, -0.12]);
    for (const [x, y] of [[0.5, -0.86], [0.4, -0.98], [0.56, -1.02]]) pen.disc(foam, x, y, 0.03);
  },
];

/** Steam as a flat ribbon that ends in a curl */
function drawSteam(pen: Pen, color: string, high: number, lean: number) {
  const line: Dot[] = [[0, 0]];
  for (let i = 1; i <= 4; i++) line.push([Math.sin(i * 1.7) * 0.17 + lean * i * 0.06, -high * (i / 4) * 0.8]);
  const [cx, cy] = line[4];
  for (let i = 0; i < 7; i++) line.push(polar(0.2 - i * 0.021, Math.PI + i * 0.86, cx + 0.2, cy - 0.03));
  pen.limb(color, line, [0.02, 0.1, 0.13, 0.12, 0.1, 0.085, 0.07, 0.06, 0.05, 0.04, 0.03, 0.02], 0);
}

// scheme-mode: semantic — domes and walls keep a warm tone, the tiles around them a cool one, cloths use the palette
export const steamBathDomes: PatternGenerator = {
  name: 'steam-bath-domes',
  displayName: 'Steam Bath Domes',
  description:
    'An old steam bath, cut open: light falls in beams through star-shaped windows, guests in striped cloths sit, sing, pour water from copper bowls and get a very strong massage, and the cat has the warmest place on the floor.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const domeSize = getParam(options, paramDefs, 'domeSize');
    const steam = getParam(options, paramDefs, 'steam');
    const guests = getParam(options, paramDefs, 'guests');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.116, 27) * domeSize;
    const [slideX, slideY, firstHall, hue, sun] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const steamAt = forkPlaces(rand);
    const colors = look.brights;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.032);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [cool, warm, other] = pick<readonly [number, number, number]>(night ? [[200, 345, 275], [165, 18, 330], [250, 18, 350], [215, 330, 18]] as const : [[200, 15, 42], [160, 345, 42], [285, 42, 15], [215, 42, 345]] as const, hue);
    const tint = (h: number, day: number, dark: number, most: number) => (single ? lerpColor(ink, pale, (night ? dark : day) / 100) : vivid(look, h, night ? dark : day, most));
    const tile = tint(cool, 34, 20, 44);
    const domes = [tint(warm, 62, 30, 60), tint(other, 64, 27, 60)];
    const wall = tint(warm, 81, 42, 46);
    const niche = tint(warm, 73, 35, 42);
    const shell = tint(38, 88, 66, 46);
    const show: Show = {
      look,
      colors,
      wall,
      stone: tint(38, 93, 76, 40),
      copper: single ? lerpColor(ink, pale, 0.5) : lerpColor(near(look, 24, 0.5), near(look, 45, 0.6), 0.3),
      brown: single ? lerpColor(ink, pale, 0.42) : lerpColor(near(look, 26, 0.44), ink, 0.06),
      water: tint(205, 74, 68, 62),
      foam: light(look, pale, 0.5),
      tile,
      trim: tint(45, 72, 62, 74),
    };
    const lamp = single ? pale : vivid(look, 48, 84, 90);
    const offX = (slideX - 0.5) * 1.8;
    const offY = 1.15 + (slideY - 0.5) * 1.3;
    const slope = sun < 0.5 ? 0.34 : -0.34;

    // ── Tiles between the domes: squares that lock into each other ──
    pen.flat(tile, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [ridge, dots] = [light(look, tile, night ? 0.14 : 0.2), light(look, tile, night ? 0.36 : 0.56)];
    const GRID = 0.5;
    pen.stroke(ridge, 0.05, (c) => {
      for (let j = Math.floor((-halfY - offY) / GRID) - 1; j * GRID + offY < halfY + 0.4; j++) for (let i = Math.floor((-halfX - offX) / GRID) - 1; i * GRID + offX < halfX + 0.4; i++) {
        const [x, y] = [offX + i * GRID, offY + j * GRID];
        const r = GRID * 0.72;
        if (wrap(i + j, 2)) c.rect(x - r / 2, y - r / 2, r, r);
        else {
          c.moveTo(x, y - r / 2);
          c.lineTo(x + r / 2, y);
          c.lineTo(x, y + r / 2);
          c.lineTo(x - r / 2, y);
          c.closePath();
        }
      }
    });
    pen.form(dots, (c) => {
      for (let j = Math.floor((-halfY - offY) / GRID) - 1; j * GRID + offY < halfY + 0.4; j++) for (let i = Math.floor((-halfX - offX) / GRID) - 1; i * GRID + offX < halfX + 0.4; i++) traceStar(c, offX + i * GRID, offY + j * GRID, wrap(i + j, 2) ? 0.1 : 0.07, 1, wrap(i + j, 2) ? 8 : 4, wrap(i + j, 2) ? 0.6 : 0.5);
    }, 0);

    for (let row = Math.floor((-halfY - offY) / ROW) - 1; row * ROW + offY - 4.3 < halfY; row++) {
      const y0 = offY + row * ROW;
      const shift = offX + wrap(row, 2) * PLACE * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / PLACE) - 1, Math.ceil((halfX - shift) / PLACE) + 1];
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i), 6);
        const k = i * 2 + row * 3 + Math.floor(firstHall * HALLS.length);
        const x0 = shift + i * PLACE;
        const flip = own[2] < 0.5;
        const has = own[0] < 0.06 + guests;
        const dome = domes[wrap(i + row, 2)];
        const inside = (c: Ctx) => {
          c.moveTo(-HALF, 0.02);
          c.lineTo(-HALF, SPRING);
          c.lineTo(-ROUND, SPRING);
          c.ellipse(0, SPRING, ROUND, RISE, 0, Math.PI, TAU);
          c.lineTo(HALF, SPRING);
          c.lineTo(HALF, 0.02);
          c.closePath();
        };
        pen.at(x0, y0, 1, (p) => {
          // Glass bells on the roof
          for (let j = 0; j < 9; j++) {
            const a = Math.PI + 0.42 + j * ((Math.PI - 0.84) / 8);
            const [bx, by] = [Math.cos(a) * (ROUND + 0.2), SPRING + Math.sin(a) * (RISE + 0.2)];
            p.at(bx, by, 1, (b) => {
              b.form(lamp, (c) => c.arc(0, 0, 0.11, Math.PI, TAU));
              b.box(shell, -0.14, -0.02, 0.28, 0.06, 0.02, 0.024);
            }, Math.atan2(Math.sin(a) / RISE, Math.cos(a) / ROUND) + Math.PI / 2);
          }
          p.form(shell, (c) => {
            c.ellipse(0, SPRING, ROUND + 0.2, RISE + 0.2, 0, Math.PI, TAU);
            c.lineTo(HALF + 0.2, SPRING);
            c.lineTo(HALF + 0.2, 0);
            c.lineTo(-HALF - 0.2, 0);
            c.lineTo(-HALF - 0.2, SPRING);
            c.closePath();
          });
          p.form(wall, inside);
          p.clip(inside, () => {
            p.flat(dome, -HALF, SPRING - 2.2, HALF * 2, 2.2);
            const low = deep(look, dome, 0.16);
            // Rows of star-shaped windows go around the dome
            const windows: [number, number, number, number][] = [];
            for (const [q, [lat, count, r]] of ([[0.26, 7, 0.16], [0.68, 6, 0.145], [1.1, 4, 0.12]] as [number, number, number][]).entries()) {
              const [ring, y] = [ROUND * Math.cos(lat), SPRING - RISE * Math.sin(lat) * 0.98];
              p.stroke(low, 0.03, (c) => c.ellipse(0, y + 0.23 - q * 0.02, ring * 1.06, 0.16, 0, Math.PI * 1.02, Math.PI * 1.98));
              for (let j = 0; j < count; j++) {
                const lon = (j / (count - 1) - 0.5) * 2.3;
                windows.push([ring * Math.sin(lon), y + 0.02 - 0.1 * Math.cos(lon), r, Math.max(0.42, Math.cos(lon))]);
              }
            }
            p.form(low, (c) => {
              for (const [x, y, r, s] of windows) traceStar(c, x, y, r * 1.42, s, 8, 0.74);
            }, 0);
            p.form(lamp, (c) => {
              for (const [x, y, r, s] of windows) traceStar(c, x, y, r, s);
            }, 0);
            // A frieze of small arches carries the dome
            p.flat(shell, -HALF, SPRING - 0.02, HALF * 2, 0.3);
            p.form(tile, (c) => {
              for (let j = 0; j < 12; j++) {
                const x = -HALF + (j + 0.5) * (HALF / 6);
                c.moveTo(x - 0.12, SPRING + 0.24);
                c.lineTo(x - 0.12, SPRING + 0.13);
                c.quadraticCurveTo(x - 0.11, SPRING + 0.07, x, SPRING + 0.02);
                c.quadraticCurveTo(x + 0.11, SPRING + 0.07, x + 0.12, SPRING + 0.13);
                c.lineTo(x + 0.12, SPRING + 0.24);
                c.closePath();
              }
            }, 0);
            p.form(show.trim, (c) => {
              for (let j = 0; j < 12; j++) c.rect(-HALF + (j + 0.5) * (HALF / 6) - 0.035, SPRING + 0.13, 0.07, 0.07);
            }, 0);
            // Niches in the wall
            for (const [x, w, h] of [[-1.3, 0.42, 1.34], [0, 0.56, 1.58], [1.3, 0.42, 1.34]]) p.form(niche, (c) => {
              c.moveTo(x - w, 0);
              c.lineTo(x - w, -h + w * 0.72);
              c.bezierCurveTo(x - w, -h + w * 0.3, x - w * 0.35, -h + w * 0.18, x, -h);
              c.bezierCurveTo(x + w * 0.35, -h + w * 0.18, x + w, -h + w * 0.3, x + w, -h + w * 0.72);
              c.lineTo(x + w, 0);
              c.closePath();
            }, 0);
            // Beams of light through some of the windows
            for (const [j, [x, y, r, s]] of windows.entries()) {
              if (!((j * 5 + wrap(k, 4)) % 3 === 0 || j === 9)) continue;
              const reach = -y * slope * 0.9;
              p.facet(withAlpha(lamp, (night ? 0.16 : 0.3) + steam * 0.12), [x - r * s, y], [x + r * s, y], [x + reach + r * 1.9, 0.02], [x + reach - r * 1.9, 0.02]);
            }
            // Steam behind the guests
            for (let j = 0; j < 4; j++) {
              const cloud = rolls(steamAt(row, i, j), 4);
              if (cloud[0] < steam * 1.05) p.at(-1.5 + j * 1.0 + (cloud[1] - 0.5) * 0.5, 0.05, 1, (q) => drawSteam(q, withAlpha(show.foam, night ? 0.32 : 0.68), 1.3 + cloud[2] * 1.3, cloud[3] - 0.5), 0, cloud[3] < 0.5);
            }
          });
        });
        if (has) pen.at(x0, y0, 1.15, (p) => HALLS[wrap(k, HALLS.length)](p, show, (j) => {
          const wear = wearOf(look, wearAt(row, i, j), wall, colors);
          return { ...wear, legs: 'skirt', low: wear.top, sleeve: 0, cloth: wear.cloth === 0 ? 1 : wear.cloth, shoe: deep(look, wear.skin, 0.14), style: wear.style === 6 && j === 0 ? 0 : wear.style };
        }), 0, flip);
        else pen.at(x0, y0, 1.15, (p) => {
          drawBench(p, show, -1.2, 0.7, 0.42);
          drawBasin(p, show, 1.35);
          p.at(-0.2, -0.5, 1, (b) => drawBowl(b, show.copper));
        }, 0, flip);
        // A little steam in front of everybody
        for (let j = 0; j < 2; j++) {
          const cloud = rolls(steamAt(row, i, j + 10), 4);
          if (cloud[0] < steam * 0.9) pen.at(x0 + (j ? 1.72 : -1.72) + (cloud[1] - 0.5) * 0.3, y0, 1, (q) => drawSteam(q, withAlpha(show.foam, night ? 0.4 : 0.66), 0.7 + cloud[2] * 0.5, 0), 0, j === 0);
        }
      }
      // ── Floor with a tiled band ──
      pen.box(shell, -halfX - 1, y0, halfX * 2 + 2, 0.4);
      const STEP = 0.36;
      pen.flat(tile, -halfX - 1, y0 + 0.08, halfX * 2 + 2, 0.24);
      const tiles = (visit: (x: number, j: number) => void) => {
        for (let j = Math.floor((-halfX - offX) / STEP) - 1; j * STEP + offX < halfX + 0.4; j++) visit(offX + j * STEP, j);
      };
      pen.form(show.trim, (c) => tiles((x, j) => {
        if (wrap(j, 2)) traceStar(c, x, y0 + 0.2, 0.115);
      }), 0);
      pen.form(domes[0], (c) => tiles((x, j) => {
        if (wrap(j, 2)) return;
        c.moveTo(x, y0 + 0.1);
        c.lineTo(x + 0.17, y0 + 0.2);
        c.lineTo(x, y0 + 0.3);
        c.lineTo(x - 0.17, y0 + 0.2);
        c.closePath();
      }), 0);
      // ── Pillars between the halls ──
      for (let i = from; i <= to + 1; i++) {
        const x = shift + (i - 0.5) * PLACE;
        pen.box(shell, x - 0.2, y0 + SPRING + 0.28, 0.4, -SPRING - 0.28);
        pen.box(show.stone, x - 0.29, y0 + SPRING + 0.1, 0.58, 0.18, 0.04);
        pen.box(show.stone, x - 0.27, y0 - 0.14, 0.54, 0.14, 0.03);
        pen.flat(tile, x - 0.13, y0 + SPRING + 0.4, 0.26, -SPRING - 0.66);
        pen.form(show.trim, (c) => {
          for (let j = 0; j < 5; j++) traceStar(c, x, y0 - 0.4 - j * 0.28, 0.095);
        }, 0);
      }
    }
    ctx.restore();
  },
};
