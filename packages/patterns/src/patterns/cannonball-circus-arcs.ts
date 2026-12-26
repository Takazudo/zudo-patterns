import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'arcHeight', label: 'Arc Height', min: 1.7, max: 3.4, step: 0.1, defaultValue: 2.7 },
  { type: 'slider', key: 'flyers', label: 'Flyers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'trails', label: 'Trails', min: 0.25, max: 1, step: 0.05, defaultValue: 0.8 },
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
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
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

/** Two cannons shoot across each other in one act; acts repeat along a ring, and rings lie below each other */
const ACT = 8.2;
const RING = 3.95;

interface Show {
  look: Look;
  colors: readonly string[];
  tent: string;
  sand: string;
  gold: string;
  red: string;
  pink: string;
  cream: string;
  brown: string;
  steel: string;
  coal: string;
  smoke: string;
}

const starPath = (x: number, y: number, r: number, turn = -Math.PI / 2, inner = 0.46) => (c: Ctx) => {
  for (let i = 0; i < 10; i++) c.lineTo(...polar(i % 2 ? r * inner : r, turn + (i / 5) * Math.PI, x, y));
  c.closePath();
};

// ── Flyers, on the way to the right, with the middle of the body at the origin ─────────

const ARROW: Pose = { hip: [-0.14, 0], neck: [0.18, -0.04], hands: [[0.52, -0.14], [0.54, 0.0]], feet: [[-0.58, -0.06], [-0.6, 0.06]], legs: [1, 1], nod: -0.95, mood: 'laugh' };
const SEAT: Pose = { hip: [0, 0.16], neck: [-0.02, -0.17], hands: [[0.2, 0.02], [0.24, 0]], feet: [[0.34, 0.4], [0.42, 0.34]], mood: 'smile' };
const SPLIT: Pose = { hip: [0, 0.1], neck: [0.02, -0.22], hands: [[-0.3, -0.42], [0.32, -0.44]], feet: [[-0.44, 0.02], [0.46, 0.0]], legs: [1, -1], point: true, mood: 'shut' };
const TUMBLE: Pose = { hip: [-0.05, 0.12], neck: [0.05, -0.18], hands: [[-0.26, -0.4], [0.34, -0.34]], feet: [[-0.34, 0.34], [0.2, 0.46]], mood: 'laugh' };

interface Flyer {
  /** How much the body follows the way of the flight, 0 to 1 */
  follow: number;
  draw: (pen: Pen, show: Show, wear: Wear, partner: Wear) => void;
}
const cape = (pen: Pen, color: string, look: Look) => {
  pen.blob(color, [[0.02, 0], [-0.1, 0.14], [-0.16, 0.38], [-0.3, 0.62], [-0.02, 0.6], [0.16, 0.66], [0.14, 0.36], [0.1, 0.1]]);
  pen.curve(deep(look, color, 0.28), 0.02, [[0, 0.12], [-0.04, 0.34], [-0.1, 0.56]]);
};
const furry = (wear: Wear, tone: string): Wear => ({ ...wear, skin: tone, hair: tone, shoe: tone, sleeve: 0, build: 1.25, child: true });
/** Helmet and goggles for a head that is not human */
const kit = (show: Show, helmet: string) => (head: Pen) => {
  head.form(helmet, (c) => {
    c.moveTo(-1.04, -0.32);
    c.bezierCurveTo(-1.1, -1.5, 1.08, -1.5, 1.04, -0.36);
    c.quadraticCurveTo(0, -0.6, -1.04, -0.32);
  }, 0.12);
  head.form(show.look.pale, starPath(0.05, -0.86, 0.3), 0);
};
const goggles = (show: Show) => (head: Pen) => {
  const { look, gold } = show;
  head.line(look.ink, 0.16, [-0.98, -0.12], [0.98, -0.12]);
  for (const s of [-1, 1]) {
    head.ball(gold, 0.18 + s * 0.38, -0.12, 0.34, undefined, 0, 0.1);
    head.disc(lerpColor(near(look, 205, 0.45), look.ink, 0.2), 0.18 + s * 0.38, -0.12, 0.22);
    head.line(withAlpha(look.pale, 0.8), 0.06, [0.1 + s * 0.38, -0.14], [0.2 + s * 0.38, -0.24]);
  }
};

const FLYERS: readonly Flyer[] = [
  { follow: 1, draw: (pen, show, wear) => drawPerson(pen, wear, ARROW, { back: (p) => cape(p, show.red, show.look) }) },
  { // Has to finish the chapter
    follow: 0.9,
    draw: (pen, { look }, wear) => drawPerson(pen, { ...wear, specs: look.ink }, { ...ARROW, hands: [[0.42, 0.08], [0.44, 0.1]], feet: [[-0.42, -0.34], [-0.58, 0.04]], legs: [1, 1], mood: 'smile', nod: -0.5 }, { held: [null, (p) => {
      p.poly(look.pale, [[-0.02, -0.14], [0.16, -0.2], [0.2, 0.05], [0.02, 0.12]]);
      p.poly(look.pale, [[-0.02, -0.14], [-0.14, -0.06], [-0.1, 0.18], [0.02, 0.12]]);
      for (const y of [-0.08, -0.02, 0.04]) p.line(withAlpha(look.ink, 0.6), 0.014, [0.04, y], [0.15, y - 0.05]);
    }] }),
  },
  { // The scarf grows on the way
    follow: 0.35,
    draw: (pen, show, wear) => {
      const { look, colors } = show;
      const wool = distinct(show.tent, [colors[1 % colors.length], look.pale], 80);
      const way: Dot[] = [[0.26, 0.04], [0.1, 0.3], [-0.3, 0.32], [-0.62, 0.16], [-0.98, 0.3], [-1.3, 0.12]];
      drawPerson(pen, { ...wear, hair: lerpColor(look.pale, look.ink, 0.16), style: 2, specs: look.ink }, SEAT, { held: [null, (p) => {
        for (const s of [-1, 1]) {
          p.line(look.pale, 0.026, [s * 0.02, 0.02], [s * 0.16 + 0.04, -0.2]);
          p.disc(show.red, s * 0.16 + 0.04, -0.21, 0.025);
        }
      }] });
      pen.limb(wool, way, [0.05, 0.08, 0.085, 0.085, 0.085, 0.08]);
      sampleLimb(way, [0.1], 5).forEach(([x, y], i, all) => {
        if (i % 2 === 0 || i < 3 || i > all.length - 2) return;
        const a = Math.atan2(all[i + 1][1] - all[i - 1][1], all[i + 1][0] - all[i - 1][0]) + Math.PI / 2;
        pen.line(light(look, wool, 0.55), 0.035, polar(0.07, a, x, y), polar(-0.07, a, x, y));
      });
    },
  },
  { // Tea at the highest point
    follow: 0.2,
    draw: (pen, show, wear) => {
      const { look, brown, red } = show;
      pen.box(brown, -0.17, 0.14, 0.06, -0.42, 0.02);
      drawPerson(pen, { ...wear, build: 1.15 }, { ...SEAT, hands: [[0.24, 0.06], [0.22, -0.16]] }, { held: [null, (p) => {
        p.form(look.pale, (c) => {
          c.moveTo(-0.05, -0.08);
          c.lineTo(0.09, -0.08);
          c.quadraticCurveTo(0.08, 0.03, 0.02, 0.03);
          c.quadraticCurveTo(-0.04, 0.03, -0.05, -0.08);
        });
        p.curve(withAlpha(look.pale, 0.9), 0.022, [[0, -0.12], [0.04, -0.18], [-0.01, -0.24]]);
      }] });
      pen.box(brown, -0.16, 0.2, 0.3, 0.05, 0.02);
      for (const x of [-0.14, 0.1]) pen.line(brown, 0.035, [x, 0.24], [x, 0.46]);
      pen.box(look.pale, 0.34, 0.08, 0.46, 0.05, 0.02);
      pen.poly(red, [[0.36, 0.12], [0.78, 0.12], [0.72, 0.26], [0.62, 0.17], [0.55, 0.27], [0.47, 0.17], [0.4, 0.25]]);
      pen.line(brown, 0.04, [0.57, 0.2], [0.57, 0.46]);
      pen.ball(show.pink, 0.6, 0.0, 0.1, 0.085);
      pen.limb(show.pink, [[0.68, 0.01], [0.78, -0.05]], [0.03, 0.02]);
    },
  },
  { follow: 0.8, draw: (pen, show, wear) => {
    const { look } = show;
    const tone = lerpColor(near(look, 34, 0.74), look.pale, 0.3);
    drawPerson(pen, furry(wear, tone), ARROW, {
      back: (p) => p.limb(tone, [[0, 0.32], [-0.14, 0.44], [-0.1, 0.58]], [0.03, 0.03, 0.02]),
      skull: (head) => {
        beastHead(head, 'dog', tone, look.pale, 1, 'laugh');
        kit(show, show.red)(head);
        goggles(show)(head);
      },
    });
  } },
  { // Under the umbrella, with the bag
    follow: 0.25,
    draw: (pen, show, wear) => {
      const { look, colors, coal } = show;
      const tone = colors[wrap(2, colors.length)];
      drawPerson(pen, { ...wear, hair: lerpColor(look.pale, look.ink, 0.16), style: 2, legs: 'skirt', specs: look.ink }, { ...SEAT, feet: [[0.14, 0.52], [0.26, 0.48]], hip: [0, 0.1], neck: [-0.02, -0.22], hands: [[-0.26, 0.1], [0.2, -0.5]] }, { held: [(p) => {
        p.box(show.brown, -0.1, 0.02, 0.2, 0.15, 0.04);
        p.stroke(coal, 0.018, (c) => c.arc(0, 0.02, 0.055, Math.PI, TAU));
      }, null] });
      pen.line(distinct(show.tent, [coal, look.pale], 60), 0.03, [0.2, -0.4], [0.24, -0.86]);
      pen.form(tone, (c) => {
        c.moveTo(-0.24, -0.72);
        c.bezierCurveTo(-0.14, -1.14, 0.64, -1.14, 0.74, -0.68);
        for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.74 - i * 0.245 - 0.12, -0.8, 0.74 - (i + 1) * 0.245, -0.69 - (i + 1) * 0.0075);
        c.closePath();
      });
      for (const x of [0.02, 0.46]) pen.curve(look.pale, 0.03, [[0.25, -1.02], [mix(0.25, x, 0.8), -0.9], [x, -0.74]]);
    },
  },
  { // On one wheel through the sky
    follow: 0.45,
    draw: (pen, show, wear) => {
      const { look, brown, steel, gold, coal } = show;
      const bear = lerpColor(brown, look.pale, look.night ? 0.2 : 0.08);
      pen.stroke(coal, 0.06, (c) => c.arc(0.06, 0.5, 0.2, 0, TAU));
      for (let i = 0; i < 6; i++) pen.line(steel, 0.018, [0.06, 0.5], polar(0.19, i * 1.05, 0.06, 0.5));
      pen.line(gold, 0.05, [0.06, 0.5], [0, 0.12]);
      drawPerson(pen, { ...furry(wear, bear), build: 1.45 }, { ...SEAT, hip: [0, 0.06], neck: [0, -0.26], hands: [[-0.34, -0.36], [0.36, -0.34]], feet: [[0.0, 0.44], [0.16, 0.52]] }, { skull: (head) => head.at(0, 0, 1.15, (h) => {
        beastHead(h, 'bear', bear, lerpColor(near(look, 36, 0.8), look.pale, 0.3), 1, 'smile');
        kit(show, gold)(h);
      }) });
    },
  },
  { follow: 0.5, draw: (pen, show, wear) => {
    // In a tutu
    pen.at(0, 0, 1, (p) => {
      drawPerson(p, { ...wear, top: show.pink, low: show.pink, legs: 'bare', cloth: 0, sleeve: 0, shoe: show.pink }, SPLIT);
      p.blob(light(show.look, show.pink, 0.45), [[-0.3, 0.02], [0, -0.04], [0.32, 0.0], [0.24, 0.1], [0.08, 0.06], [0, 0.12], [-0.1, 0.06], [-0.24, 0.12]]);
    });
  } },
  { // Asleep since the start
    follow: 1,
    draw: (pen, show, wear) => {
      const { look, colors } = show;
      const quilt = colors[wrap(1, colors.length)];
      pen.ball(look.pale, 0.42, 0.02, 0.26, 0.15);
      drawPerson(pen, { ...wear, hat: 'bobble' }, { hip: [-0.12, 0.02], neck: [0.2, 0.0], hands: [[0.08, 0.02], [0.1, 0.06]], feet: [[-0.56, 0.02], [-0.56, 0.08]], legs: [1, 1], nod: 0.1, mood: 'sleep' });
      const cover = (c: Ctx) => traceSmooth(c, [[0.14, -0.13], [-0.2, -0.15], [-0.56, -0.08], [-0.78, 0.06], [-0.56, 0.2], [-0.2, 0.22], [0.12, 0.2]]);
      pen.form(quilt, cover);
      pen.clip(cover, () => {
        for (let i = 0; i < 7; i++) for (let j = 0; j < 4; j++) if ((i + j) % 2) pen.flat(light(look, quilt, 0.5), -0.8 + i * 0.14, -0.2 + j * 0.13, 0.14, 0.13);
      });
    },
  },
  { // Two who swap their hats
    follow: 0.3,
    draw: (pen, show, wear, partner) => {
      const { look, coal, red, gold } = show;
      pen.at(-0.36, 0.06, 0.9, (p) => drawPerson(p, { ...wear, hat: 'none' }, { ...TUMBLE, hands: [[-0.34, -0.2], [0.24, -0.5]], face: 1 }));
      pen.at(0.42, 0.0, 0.9, (p) => drawPerson(p, { ...partner, hat: 'none' }, { ...TUMBLE, hands: [[-0.34, -0.2], [0.24, -0.52]], face: 1 }), 0, true);
      for (const [x, y, t, tone, band] of [[-0.12, -0.72, -0.4, coal, red], [0.24, -0.92, 0.5, red, gold]] as const) pen.at(x, y, 1, (p) => {
        p.box(tone, -0.09, -0.2, 0.18, 0.2, 0.02);
        p.box(tone, -0.17, -0.02, 0.34, 0.045, 0.02);
        p.flat(band, -0.085, -0.075, 0.17, 0.045);
      }, t);
      for (const s of [-1, 1]) pen.arc(withAlpha(look.pale, 0.8), 0.025, 0.05, -0.6, 0.42, s < 0 ? Math.PI * 1.12 : Math.PI * 1.72, s < 0 ? Math.PI * 1.32 : Math.PI * 1.9);
    },
  },
  { follow: 0.3, draw: (pen, show, wear) => {
    // The pancake flies its own arc
    const { look, coal, gold } = show;
    drawPerson(pen, { ...wear, hat: 'baker', hatColor: look.pale, top: look.pale, cloth: 0 }, { ...TUMBLE, hands: [[-0.34, -0.3], [0.36, -0.14]] }, { held: [null, (p) => {
      p.line(coal, 0.045, [0, 0], [0.16, -0.04]);
      p.ball(coal, 0.32, -0.06, 0.17, 0.05);
    }] });
    pen.ball(gold, 0.66, -0.62, 0.17, 0.09, 0.5);
    for (const y of [-0.34, -0.44]) pen.line(withAlpha(look.pale, 0.8), 0.022, [0.6, y], [0.61, y - 0.06]);
  } },
  { follow: 0.7, draw: (pen, show, wear) => {
    // Takes a picture of it all
    const { coal, steel, look } = show;
    drawPerson(pen, { ...wear, child: true }, { ...ARROW, hands: [[0.36, -0.2], [0.4, -0.14]], nod: -0.6 }, { held: [null, (p) => {
      p.box(coal, -0.02, -0.13, 0.22, 0.16, 0.03);
      p.ball(steel, 0.12, -0.05, 0.055);
      p.form(look.pale, starPath(0.24, -0.2, 0.1), 0);
    }] });
  } },
  { follow: 0.4, draw: (pen, show, wear) => {
    const { look, colors } = show;
    // Three balls, no hands free
    drawPerson(pen, { ...wear, cloth: 4 }, { ...TUMBLE, hands: [[-0.26, -0.3], [0.3, -0.3]], face: 0, arms: [1, -1] });
    [[-0.34, -0.56], [0.02, -0.86], [0.38, -0.58]].forEach(([x, y], i) => {
      pen.ball(colors[wrap(i, colors.length)], x, y, 0.1);
      pen.disc(look.pale, x - 0.03, y - 0.04, 0.025);
    });
  } },
];

// ── Soft landings, on y = 0, about 1.6 wide ─────────

/** Somebody who has arrived head first */
const legsUp = (pen: Pen, wear: Wear, x: number, y: number, shorts: string) => pen.at(x, y, 1, (p) => {
  for (const [s, k] of [[-1, 0.1], [1, -0.06]] as const) {
    const [hip, knee, foot]: Dot[] = [[s * 0.05, 0.06], [s * 0.14, -0.2], [s * 0.1 + k, -0.44]];
    p.limb(wear.skin, [hip, knee, foot], [0.055, 0.045, 0.034]);
    p.limb(shorts, [hip, between(hip, knee, 0.75)], [0.07, 0.062]);
    p.limb(wear.shoe, [[foot[0], foot[1] - 0.02], [foot[0] + 0.12, foot[1] - 0.07]], [0.045, 0.034]);
  }
});

type Landing = (pen: Pen, show: Show, guest: Wear, k: number) => void;
const LANDINGS: readonly Landing[] = [
  (pen, show, guest) => { // The cake
    const { look, pink, cream, brown, red, gold } = show;
    pen.ball(look.pale, 0, -0.03, 0.92, 0.13);
    const layer = (w: number, low: number, high: number) => {
      pen.box(cream, -w, high, w * 2, low - high, 0.05);
      pen.flat(brown, -w + 0.02, mix(high, low, 0.62), w * 2 - 0.04, 0.07);
      pen.form(pink, (c) => {
        c.moveTo(-w - 0.02, high + 0.02);
        const n = Math.round(w * 9);
        for (let i = 0; i < n; i++) {
          const x = -w + (i / n) * w * 2;
          const s = (w * 2) / n;
          c.bezierCurveTo(x, high + 0.22 - (i % 3) * 0.05, x + s, high + 0.22 - (i % 3) * 0.05, x + s, high + 0.05);
        }
        c.lineTo(w + 0.02, high - 0.02);
        c.quadraticCurveTo(0, high - 0.12, -w - 0.02, high + 0.02);
      });
    };
    layer(0.78, -0.04, -0.46);
    legsUp(pen, guest, 0.06, -0.86, red);
    layer(0.52, -0.46, -0.84);
    for (const [x, y] of [[-0.66, -0.5], [0.66, -0.5], [-0.36, -0.9], [0.4, -0.89]]) pen.ball(red, x, y, 0.07);
    for (const [x, y, a] of [[-0.34, -1.1, 0.5], [0.42, -1.16, 1], [-0.6, -0.9, 2], [0.72, -0.86, 0.1]]) pen.blob(cream, [polar(0.07, a, x, y), polar(0.04, a + 2, x, y), polar(0.06, a + 4, x, y)]);
    pen.line(gold, 0.04, [-0.44, -0.9], [-0.44, -1.06]);
  },
  (pen, show, guest) => { // The net
    const { look, red, brown, colors } = show;
    for (const s of [-1, 1]) {
      pen.line(deep(look, brown, 0.4), 0.09, [s * 0.86, -0.92], [s * 0.98, 0]);
      pen.line(brown, 0.05, [s * 0.86, -0.92], [s * 0.98, 0]);
      pen.ball(red, s * 0.86, -0.94, 0.07);
    }
    const sag = (x: number) => -0.9 + 0.5 * (1 - (x / 0.86) ** 2);
    const cord = distinct(show.tent, [look.pale, look.ink], 70);
    for (let i = -6; i < 7; i++) {
      const x = i * 0.13;
      pen.line(cord, 0.022, [x, sag(x)], [Math.min(0.84, x + 0.2), sag(Math.min(0.84, x + 0.2)) - 0.16 * (1 - Math.abs(x))]);
      pen.line(cord, 0.022, [x, sag(x)], [Math.max(-0.84, x - 0.2), sag(Math.max(-0.84, x - 0.2)) - 0.16 * (1 - Math.abs(x))]);
    }
    drawPerson(pen, guest, { hip: [0, -0.52], neck: [-0.24, -0.72], hands: [[-0.5, -0.98], [0.02, -1.06]], feet: [[0.34, -0.8], [0.4, -0.68]], mood: 'laugh' });
    pen.curve(colors[0], 0.05, Array.from({ length: 9 }, (_, i): Dot => [-0.86 + i * 0.215, sag(-0.86 + i * 0.215)]));
  },
  (pen, show, guest) => { // The trombone
    const { look, gold, red } = show;
    const brass = (points: readonly Dot[], w: number) => {
      pen.curve(deep(look, gold, 0.6), w + 0.035, points);
      pen.curve(gold, w, points);
    };
    legsUp(pen, guest, 0.42, -1.12, red);
    pen.form(gold, (c) => {
      c.moveTo(0.02, -1.22);
      c.bezierCurveTo(0.3, -0.96, 0.32, -0.7, 0.34, -0.34);
      c.lineTo(0.5, -0.34);
      c.bezierCurveTo(0.52, -0.7, 0.56, -0.96, 0.84, -1.2);
      c.quadraticCurveTo(0.42, -1.02, 0.02, -1.22);
    });
    pen.curve(light(look, gold, 0.6), 0.035, [[0.24, -0.98], [0.36, -0.74], [0.38, -0.44]]);
    // The musician behind the long slide
    drawPerson(pen, { ...guest, hat: 'cap', hatColor: red, top: red, cloth: 3, trim: gold, low: show.coal, legs: 'trousers' }, { hip: [-0.62, -0.45], neck: [-0.6, -0.77], hands: [[-0.3, -0.62], [-0.2, -0.5]], feet: [[-0.72, 0], [-0.5, 0]], mood: 'puff' });
    brass([[-0.42, -0.84], [0.1, -0.62], [0.3, -0.3], [0.42, -0.1], [0.44, -0.4]], 0.05);
    brass([[-0.34, -0.7], [0.0, -0.48]], 0.045);
    for (const [x, y] of [[0.96, -1.3], [-0.1, -1.4]]) {
      pen.disc(look.pale, x, y, 0.07, 0.05, -0.4);
      pen.line(look.pale, 0.025, [x + 0.06, y], [x + 0.06, y - 0.24]);
    }
  },
  (pen, show, guest) => { // Pillows
    const { look, colors } = show;
    const pillow = (x: number, y: number, w: number, turn: number, tone: string) => pen.at(x, y, w, (p) => {
      p.form(tone, (c) => {
        c.moveTo(-1, -0.42);
        c.quadraticCurveTo(0, -0.66, 1, -0.42);
        c.quadraticCurveTo(0.84, 0, 1, 0.42);
        c.quadraticCurveTo(0, 0.62, -1, 0.42);
        c.quadraticCurveTo(-0.84, 0, -1, -0.42);
      }, 0.06);
      for (const s of [-1, 1]) p.curve(light(look, tone, 0.5), 0.07, [[s * 0.5, -0.36], [s * 0.42, 0], [s * 0.5, 0.36]]);
    }, turn);
    pillow(-0.48, -0.2, 0.42, 0.05, colors[0]);
    pillow(0.44, -0.2, 0.44, -0.08, colors[wrap(1, colors.length)]);
    legsUp(pen, guest, 0.02, -0.62, colors[wrap(3, colors.length)]);
    pillow(0, -0.48, 0.42, 0.1, look.pale);
    pillow(-0.42, -0.62, 0.3, -0.3, colors[wrap(2, colors.length)]);
    for (const [x, y, a] of [[0.4, -1.0, 0.4], [-0.3, -1.16, 2], [0.66, -0.72, 1.2]]) pen.limb(look.pale, [[x, y], polar(0.1, a, x, y), polar(0.18, a + 0.3, x, y)], [0.012, 0.035, 0.01]);
  },
  (pen, show, guest) => { // The tub
    const { look, red, brown } = show;
    const water = lerpColor(near(look, 205, 0.55), look.pale, 0.25);
    for (const [x, h, w] of [[-0.5, -1.02, 0.08], [-0.24, -1.26, 0.1], [0.3, -1.3, 0.1], [0.56, -1.0, 0.08]]) pen.limb(water, [[x * 0.7, -0.5], [x * 0.9, h * 0.8], [x * 1.3, h]], [0.12, w, 0.05]);
    legsUp(pen, guest, 0, -0.72, red);
    pen.ball(water, 0, -0.62, 0.68, 0.15);
    const tub = (c: Ctx) => {
      c.moveTo(-0.72, -0.62);
      c.quadraticCurveTo(0, -0.42, 0.72, -0.62);
      c.lineTo(0.6, -0.04);
      c.quadraticCurveTo(0, 0.1, -0.6, -0.04);
      c.closePath();
    };
    pen.form(brown, tub);
    pen.clip(tub, () => {
      for (let i = -3; i < 4; i++) pen.line(deep(look, brown, 0.35), 0.022, [i * 0.2, -0.7], [i * 0.17, 0.1]);
      for (const y of [-0.42, -0.14]) pen.curve(show.steel, 0.07, [[-0.8, y], [0, y + 0.14], [0.8, y]]);
    });
    for (const [x, y] of [[-0.8, -1.02], [0.82, -1.1], [0.02, -1.42], [-0.44, -1.4]]) pen.ball(water, x, y, 0.05, undefined, 0, 0.016);
  },
  (pen, show, guest) => { // Hay
    const { look, gold } = show;
    const hay = (c: Ctx) => traceSmooth(c, [[-0.92, 0.02], [-0.86, -0.34], [-0.5, -0.66], [0, -0.84], [0.5, -0.68], [0.88, -0.3], [0.92, 0.02], [0, 0.06]]);
    pen.form(gold, hay);
    pen.clip(hay, () => {
      for (let i = 0; i < 46; i++) {
        const [x, y, a] = [((i * 0.37) % 1.9) - 0.95, -((i * 0.23) % 0.9), i * 1.7];
        pen.line(i % 2 ? light(look, gold, 0.45) : deep(look, gold, 0.3), 0.022, [x, y], polar(0.16, a, x, y));
      }
    });
    drawPerson(pen, guest, { hip: [0.04, -0.62], neck: [-0.08, -0.92], hands: [[-0.36, -1.12], [0.26, -1.16]], feet: [[0.4, -0.52], [0.46, -0.6]], mood: 'laugh' });
    for (let i = 0; i < 9; i++) pen.line(gold, 0.028, [-0.5 + i * 0.13, -0.5 - (i % 3) * 0.05], [-0.54 + i * 0.14, -0.72 - (i % 2) * 0.08]);
  },
];

// ── The cannon. It stands on y = 0 and shoots to the right. ─────────

const PIVOT: Dot = [0, -0.52];
const BARREL = 1.22;

function drawCannon(pen: Pen, show: Show, turn: number, color: string, second: string, kind: number) {
  const { look, gold, brown } = show;
  pen.disc(withAlpha(look.ink, 0.25), 0, 0.02, 0.86, 0.1);
  pen.limb(brown, [[0.06, -0.4], [-0.5, -0.12], [-0.8, -0.02]], [0.09, 0.08, 0.06]);
  pen.at(...PIVOT, 1, (p) => {
    const barrel = (c: Ctx) => {
      c.moveTo(-0.36, -0.27);
      c.bezierCurveTo(0, -0.36, 0.5, -0.22, BARREL, -0.25);
      c.lineTo(BARREL, 0.25);
      c.bezierCurveTo(0.5, 0.22, 0, 0.36, -0.36, 0.27);
      c.quadraticCurveTo(-0.62, 0, -0.36, -0.27);
    };
    p.ball(gold, -0.58, 0, 0.1);
    p.form(color, barrel);
    p.clip(barrel, () => {
      if (kind === 0) for (let i = 0; i < 6; i++) p.poly(second, [[-0.5 + i * 0.36, -0.4], [-0.32 + i * 0.36, -0.4], [-0.52 + i * 0.36, 0.4], [-0.7 + i * 0.36, 0.4]], 0);
      else if (kind === 1) for (let i = 0; i < 4; i++) p.form(second, starPath(-0.2 + i * 0.36, (i % 2 ? 0.05 : -0.05), 0.15, i), 0);
      else if (kind === 2) for (let i = 0; i < 12; i++) p.disc(second, -0.4 + Math.floor(i / 2) * 0.3, i % 2 ? 0.12 : -0.12, 0.07);
      else for (let i = 0; i < 9; i++) for (const s of [-1, 1]) p.poly(second, [[-0.5 + i * 0.2, 0], [-0.4 + i * 0.2, s * 0.32], [-0.3 + i * 0.2, 0]], 0);
      p.flat(withAlpha(look.ink, 0.16), -0.7, 0.1, 2.2, 0.3);
      p.flat(withAlpha(look.pale, 0.35), -0.4, -0.2, 1.6, 0.05, 0.02);
    });
    for (const x of [-0.24, 0.62]) p.box(gold, x, -0.31, 0.09, 0.62, 0.03);
    p.box(gold, BARREL - 0.08, -0.32, 0.17, 0.64, 0.06);
    p.ball(look.ink, BARREL + 0.09, 0, 0.06, 0.24, 0, 0.02);
  }, turn);
  const wheel = 0.46;
  pen.stroke(deep(look, second, 0.65), 0.15, (c) => c.arc(-0.02, -wheel, wheel - 0.06, 0, TAU));
  pen.stroke(second, 0.09, (c) => c.arc(-0.02, -wheel, wheel - 0.06, 0, TAU));
  for (let i = 0; i < 8; i++) {
    pen.line(deep(look, second, 0.65), 0.07, [-0.02, -wheel], polar(wheel - 0.1, i * 0.785, -0.02, -wheel));
    pen.line(second, 0.035, [-0.02, -wheel], polar(wheel - 0.1, i * 0.785, -0.02, -wheel));
  }
  pen.ball(gold, -0.02, -wheel, 0.11);
}

/** Those who help at the cannon, or wait for their turn */
function crewman(pen: Pen, show: Show, wear: Wear, kind: number) {
  const { look, red, pink, gold, brown, colors } = show;
  if (kind === 0) {
    // The pig is next
    pen.box(brown, -0.26, -0.24, 0.5, 0.24, 0.03);
    pen.form(gold, starPath(-0.01, -0.12, 0.08), 0);
    pen.at(0, -0.24, 0.92, (p) => {
      const skin = lerpColor(pink, look.pale, 0.35);
      const suit = colors[wrap(1, colors.length)];
      drawPerson(p, { ...furry(wear, skin), top: suit, low: suit, legs: 'trousers', trim: gold, cloth: 3, build: 1.5, sleeve: 0.95, shoe: look.ink }, { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.2, -0.46], [0.28, -1.0]], feet: [[-0.1, 0], [0.1, 0]], mood: 'smile' }, { skull: (head) => head.at(0, 0, 1.15, (h) => {
        beastHead(h, 'pig', skin, deep(look, pink, 0.08), 1, 'smile');
        kit(show, red)(h);
        goggles(show)(h);
      }) });
    });
  } else if (kind === 1) drawPerson(pen, { ...wear, hat: 'top', hatColor: red, top: red, cloth: 3, trim: gold, low: look.pale, legs: 'trousers' }, { hip: [0, -0.45], neck: [0.02, -0.77], hands: [[-0.14, -0.48], [0.34, -0.98]], feet: [[-0.1, 0], [0.12, 0]], mood: 'open' }, { held: [null, (p) => {
    p.line(look.pale, 0.024, [0, 0.05], [0.06, -0.36]);
    p.poly(gold, [[0.06, -0.36], [0.4, -0.3], [0.04, -0.14]]);
  }] });
  else if (kind === 2) drawPerson(pen, { ...wear, child: true }, { hip: [0, -0.42], neck: [0, -0.72], hands: [[-0.13, -0.86], [0.13, -0.86]], feet: [[-0.09, 0], [0.09, 0]], face: 0, arms: [1, -1], mood: 'shut' });
  else {
    // A clown with a bucket of confetti
    drawPerson(pen, { ...wear, cloth: 2, top: gold, trim: red, low: colors[wrap(2, colors.length)], legs: 'trousers', build: 1.35, style: 4, hair: red, hat: 'none' }, { hip: [0, -0.45], neck: [0, -0.77], hands: [[0.2, -0.5], [0.3, -0.52]], feet: [[-0.12, 0], [0.13, 0]], mood: 'laugh' }, { head: (h) => h.ball(red, 0.72, 0.16, 0.2), held: [null, (p) => {
      p.poly(colors[0], [[-0.18, -0.08], [0.12, -0.08], [0.07, 0.16], [-0.13, 0.16]]);
      for (let i = 0; i < 7; i++) p.disc(colors[wrap(i, colors.length)], -0.14 + i * 0.04, -0.1 - (i % 3) * 0.05, 0.03);
    }] });
  }
}

// scheme-mode: semantic — bg for the tent, foregrounds for cannons, trails and costumes
export const cannonballCircusArcs: PatternGenerator = {
  name: 'cannonball-circus-arcs',
  displayName: 'Cannonball Circus Arcs',
  description:
    'Human cannonballs draw great arcs of ribbons, stars and smoke rings across the circus: they read, knit, have tea and swap hats in the air, and land in a cake, a net, a trombone or pillows. A pig in goggles is next.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const arcHeight = getParam(options, paramDefs, 'arcHeight');
    const amount = getParam(options, paramDefs, 'flyers');
    const trails = getParam(options, paramDefs, 'trails');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.152, 30);
    const [slideX, slideY, firstFlyer, firstLanding, firstTone, hue, flip] = rolls(forkRand(rand), 7);
    const actAt = forkPlaces(rand);
    const whoAt = forkPlaces(rand);
    const seatAt = forkPlaces(rand);
    const colors = single ? [look.brights[0], look.brights[1], look.brights[2]] : look.brights;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.026);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const tent = single ? lerpColor(bg, colors[0], night ? 0.12 : 0.14) : lerpColor(bg, vivid(look, pick(night ? [230, 265, 200] : [40, 200, 350], hue), night ? 24 : 80, 60), 0.62);
    const show: Show = {
      look,
      colors,
      tent,
      sand: lerpColor(near(look, 40, night ? 0.66 : 0.74), pale, night ? 0.1 : 0.2),
      gold: near(look, 45, night ? 0.84 : 0.72),
      red: near(look, 6, 0.46),
      pink: single ? lerpColor(ink, pale, 0.74) : lerpColor(near(look, 350, 0.6), pale, 0.2),
      cream: lerpColor(pale, near(look, 42, 0.85), single ? 0.1 : 0.35),
      brown: single ? lerpColor(ink, pale, 0.36) : lerpColor(near(look, 26, 0.38), ink, 0.08),
      steel: lerpColor(ink, pale, 0.66),
      coal: lerpColor(ink, pale, 0.16),
      smoke: lerpColor(tent, pale, night ? 0.86 : 0.9),
    };
    const { gold, red, sand, smoke } = show;
    const tones = colors.map((color) => distinct(tent, [color, toned(look, color, night ? 0.7 : 0.4)], 70));

    // Canvas of the big top
    const offX = (slideX - 0.5) * ACT * 0.6;
    const offY = 2.2 + (slideY - 0.5) * 1.5;
    pen.flat(tent, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const stripe = lerpColor(tent, night ? pale : ink, night ? 0.05 : 0.035);
    for (let i = Math.floor((-halfX - offX) / 1.6) - 2; i * 1.6 + offX < halfX + 2; i++) pen.facet(stripe, [offX + i * 1.6, -halfY - 0.1], [offX + i * 1.6 + 0.8, -halfY - 0.1], [offX + i * 1.6 + 0.8, halfY + 0.1], [offX + i * 1.6, halfY + 0.1]);

    const [firstRow, lastRow] = [Math.floor((-halfY - offY) / RING), Math.ceil((halfY - offY + arcHeight + 1.4) / RING)];
    for (let row = firstRow; row <= lastRow; row++) {
      const ground = offY + row * RING;
      const shift = offX + wrap(row, 2) * ACT * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / ACT) - 1, Math.ceil((halfX - shift) / ACT) + 1];
      // The public, in the dark behind the ring
      const seats = lerpColor(tent, ink, night ? 0.25 : 0.12);
      for (const [line, y, step] of [[0, ground - 0.62, 0.46], [1, ground - 0.4, 0.46]] as const) {
        pen.form(lerpColor(seats, tent, line ? 0 : 0.4), (c) => c.rect(-halfX - 0.1, y + 0.14, halfX * 2 + 0.2, 0.5), 0);
        for (let i = Math.floor((-halfX - shift) / step) - 1; i * step + shift < halfX + 0.4; i++) {
          const [tone, skin, hat, dx, up] = rolls(seatAt(row, line, i), 5);
          const x = shift + (i + line * 0.5 + (dx - 0.5) * 0.3) * step;
          const dim = (color: string) => lerpColor(color, seats, line ? 0.42 : 0.6);
          pen.limb(dim(pick(colors, tone)), [[x - 0.1, y + 0.22], [x + 0.1, y + 0.22]], [0.1, 0.1], 0);
          if (up < 0.24) for (const s of [-1, 1]) pen.limb(dim(pick(look.skins, skin)), [[x + s * 0.14, y + 0.16], [x + s * 0.18, y - 0.14]], [0.034, 0.03], 0);
          pen.disc(dim(pick(look.skins, skin)), x, y, 0.12);
          pen.form(dim(hat < 0.3 ? pick(colors, hat * 3.3) : pick(look.hairs, hat)), (c) => c.arc(x, y - 0.01, 0.126, Math.PI * 1.02, Math.PI * 1.98), 0);
        }
      }
      // Ring
      pen.form(sand, (c) => c.rect(-halfX - 0.2, ground - 0.16, halfX * 2 + 0.4, 0.5), 0.03);
      for (let i = Math.floor((-halfX - shift) / 0.7); i * 0.7 + shift < halfX; i++) {
        const [a, b] = rolls(seatAt(row, 5, i), 2);
        pen.disc(deep(look, sand, 0.16), shift + (i + a) * 0.7, ground - 0.08 + b * 0.26, 0.05 + a * 0.06, 0.018);
      }
      const curb = ground + 0.32;
      const base = colors[wrap(row + Math.floor(firstTone * 5), colors.length)];
      pen.form(base, (c) => c.rect(-halfX - 0.2, curb, halfX * 2 + 0.4, 0.36), 0.03);
      for (let i = Math.floor((-halfX - shift) / 0.62) - 1; i * 0.62 + shift < halfX + 0.4; i++) {
        const x = shift + i * 0.62;
        if (i % 2) pen.form(distinct(base, [gold, pale, ink], 80), starPath(x + 0.31, curb + 0.19, 0.12), 0);
        else pen.poly(distinct(base, [pale, gold, ink], 80), [[x + 0.31, curb + 0.06], [x + 0.5, curb + 0.18], [x + 0.31, curb + 0.3], [x + 0.12, curb + 0.18]], 0);
      }
      pen.form(lerpColor(base, pale, 0.5), (c) => c.rect(-halfX - 0.2, curb - 0.05, halfX * 2 + 0.4, 0.09), 0.022);

      // Pennants hang below the ring
      const garland = (i: number): Dot => [shift + i * 0.42, curb + 0.4 + 0.5 * Math.sin((wrap(i, 9) / 9) * Math.PI) ** 0.8];
      const [g0, g1] = [Math.floor((-halfX - shift) / 3.78) * 9 - 9, Math.ceil((halfX - shift) / 3.78) * 9 + 9];
      pen.curve(lerpColor(ink, tent, 0.3), 0.03, Array.from({ length: g1 - g0 + 1 }, (_, i) => garland(g0 + i)));
      for (let i = g0; i < g1; i++) {
        const [a, b] = [garland(i), garland(i + 1)];
        pen.poly(tones[wrap(i + row, tones.length)], [between(a, b, 0.12), between(a, b, 0.88), [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + 0.42]], 0.02);
      }

      interface Shot {
        way: number;
        cannon: number;
        land: number;
        high: number;
        turn: number;
        muzzle: Dot;
        color: string;
        second: string;
        third: string;
        own: number[];
        /** The lower arc of the two that cross */
        low: boolean;
        k: number;
        /** A place on the way, for t from 0 to 1 */
        at: (t: number) => Dot;
      }
      const shots: Shot[] = [];
      for (let act = from; act <= to; act++) for (const side of [0, 1]) {
        const own = rolls(actAt(row, act, side), 9);
        const way = (side ? -1 : 1) * (flip < 0.5 ? 1 : -1);
        const x0 = shift + act * ACT + (side ? ACT * 0.8 : 0.05) * 1;
        const long = ACT * 0.6;
        const cannon = flip < 0.5 ? x0 : shift + act * ACT + ACT - (side ? ACT * 0.8 : 0.05);
        const land = cannon + way * long;
        if (Math.max(cannon, land) < -halfX - 1.4 || Math.min(cannon, land) > halfX + 1.4) continue;
        const high = arcHeight * (side ? 0.78 : 1.04) + (own[0] - 0.5) * 0.24;
        // The barrel points along the first part of the arc
        const turn = Math.atan2(high * 3.6, long);
        const muzzle: Dot = [cannon + way * (PIVOT[0] + Math.cos(turn) * (BARREL + 0.1)), ground + PIVOT[1] - Math.sin(turn) * (BARREL + 0.1)];
        const end: Dot = [land, ground - 1.0];
        const lift = high - (ground - muzzle[1]) * 0.5;
        const k = row * 5 + act * 2 + side;
        shots.push({ way, cannon, land, high, turn, muzzle, own, k, low: side === 1, color: tones[wrap(k + Math.floor(firstTone * 7), tones.length)], second: tones[wrap(k + 1 + Math.floor(firstTone * 7), tones.length)], third: tones[wrap(k + 3 + Math.floor(firstTone * 7), tones.length)], at: (t) => [mix(muzzle[0], end[0], t), mix(muzzle[1], end[1], t) - 4 * lift * t * (1 - t)] });
      }
      const flyersOf = ({ own, k, low }: Shot) => [{ t: (low ? 0.25 : 0.38) + own[1] * 0.04, k: 0 }, { t: (low ? 0.81 : 0.7) + own[2] * 0.04, k: 1 }].filter(({ k: i }) => i === 0 || own[3] < amount).map(({ t, k: i }) => ({ t, act: wrap(k * 3 + i * 6 + Math.floor(firstFlyer * FLYERS.length), FLYERS.length), i }));
      // Ribbons, rings and stars behind the flyers
      for (const shot of shots) {
        const { at, color, second, third } = shot;
        const [early, lead] = [Math.min, Math.max].map((most) => most(...flyersOf(shot).map(({ t }) => t)));
        const spots = Array.from({ length: 41 }, (_, i) => at((i / 40) * (lead - 0.02)));
        const side = (i: number, d: number): Dot => {
          const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(40, i + 1)]];
          const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
          return [spots[i][0] - ((b[1] - a[1]) / l) * d, spots[i][1] + ((b[0] - a[0]) / l) * d];
        };
        const first = Math.round((1 - (0.45 + trails * 0.55)) * 30);
        const wide = 0.12 + trails * 0.15;
        const ribbon = (d0: number, d1: number, tone: string) => pen.form(tone, (c) => {
          const grow = (i: number) => 0.35 + 0.65 * ((i - first) / (40 - first));
          for (let i = first; i <= 40; i++) c.lineTo(...side(i, d0 * wide * grow(i)));
          for (let i = 40; i >= first; i--) c.lineTo(...side(i, d1 * wide * grow(i)));
          c.closePath();
        }, 0);
        ribbon(-1.62, 1.62, withAlpha(ink, night ? 0.35 : 0.16));
        ribbon(-1.5, -0.5, color);
        ribbon(-0.5, 0.5, night ? pale : third);
        ribbon(0.5, 1.5, second);
        for (let i = 0; i < 9; i++) {
          const [a, b, c] = rolls(whoAt(shot.k, i, 70), 3);
          if (i / 9 > trails) continue;
          const j = first + Math.floor(((i + a) / 9) * (39 - first));
          pen.form(i % 3 ? gold : distinct(tent, [pale, gold], 60), starPath(...side(j, (b < 0.5 ? -1 : 1) * (0.3 + b * 0.24)), 0.07 + c * 0.07, a * 5), 0.018);
        }
        // Smoke rings
        const puffs = Math.round(1 + trails * 3);
        for (let i = 0; i < puffs; i++) {
          const t = 0.05 + i * 0.075;
          if (t > early - 0.05) break;
          const j = Math.round((t / lead) * 40);
          const [a, b] = [spots[Math.max(0, j - 1)], spots[Math.min(40, j + 1)]];
          pen.at(...spots[j], 0.24 + i * 0.05, (p) => {
            p.stroke(lerpColor(smoke, ink, 0.3), 0.42 - i * 0.05, (c) => c.ellipse(0, 0, 0.42, 1, 0, 0, TAU));
            p.stroke(smoke, 0.3 - i * 0.05, (c) => c.ellipse(0, 0, 0.42, 1, 0, 0, TAU));
          }, Math.atan2(b[1] - a[1], b[0] - a[0]));
        }
        // The rest of the way
        for (let t = lead + 0.07; t < 0.97; t += 0.035) pen.disc(distinct(tent, [color, pale], 60), ...at(t), 0.035);
      }
      for (const { cannon, land, way, turn, muzzle, color, second, k, own } of shots) {
        const guest = wearOf(look, whoAt(k, 0, 1), sand, colors);
        guest.hat = 'helmet';
        pen.disc(withAlpha(ink, 0.22), land, ground + 0.08, 0.96, 0.09);
        pen.at(land, ground + 0.06, 1.0, (p) => LANDINGS[wrap(k + Math.floor(firstLanding * 6), LANDINGS.length)](p, show, guest, k), 0, way < 0);
        const helper = wearOf(look, whoAt(k, 0, 2), sand, colors);
        pen.at(cannon - way * 0.66, ground + 0.02, 0.86, (p) => crewman(p, show, helper, wrap(k, 4)), 0, way < 0);
        pen.at(cannon, ground + 0.16, 1, (p) => drawCannon(p, show, -turn, color, second, Math.floor(own[4] * 4)), 0, way < 0);
        // Confetti and a soft puff at the end of the barrel
        pen.at(...muzzle, 1, (p) => {
          for (const [x, y, r] of [[-0.24, 0.04, 0.17], [0.26, 0.02, 0.16], [0, 0.1, 0.19]]) p.ball(smoke, x, y + 0.02, r, undefined, 0, 0.02);
          for (let i = 0; i < 9; i++) p.at(...polar(0.42 + (i % 3) * 0.1, Math.PI * (1.02 + i * 0.12)), 1, (q) => {
            if (i % 2) q.flat(tones[wrap(i, tones.length)], -0.04, -0.02, 0.08, 0.04);
            else q.form(tones[wrap(i, tones.length)], starPath(0, 0, 0.055), 0);
          }, i);
        }, way * (Math.PI / 2 - turn));
      }
      for (const shot of shots) for (const { t, act, i } of flyersOf(shot)) {
        const [a, b] = [shot.at(t - 0.02), shot.at(t + 0.02)];
        const heading = Math.atan2(b[1] - a[1], Math.abs(b[0] - a[0]));
        const helmet = (n: number) => {
          const wear = wearOf(look, whoAt(shot.k, i, n), tent, colors);
          return Object.assign(wear, { hat: 'helmet', hatColor: distinct(wear.top, [gold, red, pale], 80) });
        };
        const { follow, draw } = FLYERS[act];
        pen.at(...shot.at(t), 0.98, (p) => draw(p, show, helmet(3), helmet(4)), shot.way * heading * follow, shot.way < 0, 0.032);
      }
    }
    ctx.restore();
  },
};
