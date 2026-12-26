import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bulbSize', label: 'Bulb Size', min: 0.7, max: 1.35, step: 0.05, defaultValue: 1.05 },
  { type: 'slider', key: 'tangle', label: 'Tangle', min: 0.1, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'helpers', label: 'Helpers', min: 0.1, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** Everybody has this much of the long cable */
const CELL = 3.3;
const ROW = 2.95;
/** The cable leaves one place and reaches the next at this height */
const HAND = -0.42;
const TALL = 1.5;

interface Show {
  look: Look;
  colors: readonly string[];
  ground: string;
  gold: string;
  red: string;
  brown: string;
  steel: string;
  coal: string;
  card: string;
}

/** A point of the cable: 1 lies in front of the people, 0 behind them */
type Bend = readonly [number, number, number];

// ── The cable ─────────

/** Round somebody, from the feet upwards */
function coil(x: number, low: number, high: number, wide: number, turns: number, start = Math.PI): Bend[] {
  const n = Math.round(turns * 8);
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = start - (i / 8) * TAU;
    return [x + Math.cos(a) * wide * (1 - 0.12 * Math.sin(i)), mix(low, high, i / n) + Math.sin(a) * 0.09, Math.sin(a) > 0 ? 1 : 0];
  });
}

/** Loops on the ground, all over each other */
function heap(x: number, y: number, wide: number, high: number, loops: number, seed: number): Bend[] {
  return Array.from({ length: loops * 5 }, (_, i) => {
    const a = i * 1.32 + seed;
    const r = 0.62 + 0.38 * Math.sin(i * 0.77 + seed * 3);
    return [x + Math.cos(a) * wide * r, y - high * 0.5 + Math.sin(a) * high * 0.5 * (0.7 + 0.3 * Math.cos(i * 1.3 + seed)), 1];
  });
}

interface Strand {
  points: [number, number, number][];
  /** Length up to each point */
  far: number[];
  /** Places where the cable crosses itself and the older part comes out on top */
  over: number[];
}

function layCable(bends: readonly Bend[]): Strand {
  const flat: Dot[] = bends.map(([x, y]) => [x, y]);
  const points = sampleLimb(flat, bends.map(([, , z]) => z), 6);
  const far = [0];
  for (let i = 1; i < points.length; i++) far.push(far[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  const over: number[] = [];
  let count = 0;
  /** On which side of the line from p to q the point r lies */
  const side = (p: readonly number[], q: readonly number[], r: readonly number[]) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  for (let j = 2; j < points.length - 1; j++) {
    const [c, d] = [points[j], points[j + 1]];
    const [left, right, top, bottom] = [Math.min(c[0], d[0]), Math.max(c[0], d[0]), Math.min(c[1], d[1]), Math.max(c[1], d[1])];
    for (let i = 0; i < j - 1; i++) {
      const a = points[i];
      const b = points[i + 1];
      if ((a[0] < left && b[0] < left) || (a[0] > right && b[0] > right) || (a[1] < top && b[1] < top) || (a[1] > bottom && b[1] > bottom)) continue;
      if (side(a, b, c) * side(a, b, d) >= 0 || side(c, d, a) * side(c, d, b) >= 0) continue;
      if (count++ % 2) over.push(i);
    }
  }
  return { points, far, over };
}

/** Two wires that wind round each other */
function drawCable(pen: Pen, { points, far, over }: Strand, tone: string, front: number) {
  const { ctx, look, pixel } = pen;
  const rim = deep(look, tone, look.night ? 0.85 : 0.72);
  const wire = light(look, tone, 0.42);
  const part = (from: number, to: number, back: number) => {
    const trace = (more: number) => {
      const start = from - more;
      ctx.beginPath();
      for (let i = Math.max(0, start); i <= to; i++) ctx.lineTo(points[i][0], points[i][1]);
      ctx.stroke();
    };
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = rim;
    ctx.lineWidth = Math.max(0.125, 2.4 / pixel);
    trace(back);
    ctx.strokeStyle = tone;
    ctx.lineWidth = Math.max(0.08, 1.2 / pixel);
    trace(back * 2);
    if (pixel > 34) {
      ctx.lineCap = 'round';
      ctx.strokeStyle = wire;
      ctx.lineWidth = 0.024;
      ctx.beginPath();
      for (let i = Math.max(1, from); i <= to; i++) {
        const [[ax, ay], [bx, by]] = [points[i - 1], points[i]];
        const long = far[i] - far[i - 1] || 1;
        const [ux, uy] = [(bx - ax) / long, (by - ay) / long];
        for (let s = Math.ceil(far[i - 1] / 0.105) * 0.105; s < far[i]; s += 0.105) {
          const [x, y] = [ax + ux * (s - far[i - 1]), ay + uy * (s - far[i - 1])];
          ctx.moveTo(x - ux * 0.026 - uy * 0.026, y - uy * 0.026 + ux * 0.026);
          ctx.lineTo(x + ux * 0.026 + uy * 0.026, y + uy * 0.026 - ux * 0.026);
        }
      }
      ctx.stroke();
    }
  };
  for (let i = 0; i < points.length - 1; i += 2) {
    const to = Math.min(points.length - 1, i + 2);
    if ((points[Math.min(points.length - 1, i + 1)][2] >= 0.5 ? 1 : 0) === front) part(i, to, 1);
  }
  for (const i of over) if ((points[i][2] >= 0.5 ? 1 : 0) === front) part(Math.max(0, i - 1), Math.min(points.length - 1, i + 2), 0);
}

/** Six forms, from the socket at the origin up to y = -0.4 */
function drawBulb(pen: Pen, show: Show, form: number, color: string, on: boolean) {
  const { look, coal } = show;
  const glass = on ? color : lerpColor(look.ink, look.pale, 0.5);
  const shine = light(look, glass, 0.7);
  const kind = wrap(form, 6);
  if (kind === 0) pen.ball(glass, 0, -0.26, 0.14, undefined, 0, 0.026);
  else if (kind === 1) pen.form(glass, (c) => {
    c.moveTo(0, -0.47);
    c.bezierCurveTo(0.05, -0.36, 0.14, -0.32, 0.12, -0.21);
    c.bezierCurveTo(0.1, -0.1, -0.1, -0.1, -0.12, -0.21);
    c.bezierCurveTo(-0.14, -0.32, -0.05, -0.36, 0, -0.47);
  }, 0.026);
  else if (kind === 2) pen.poly(glass, Array.from({ length: 10 }, (_, i): Dot => polar(i % 2 ? 0.095 : 0.19, -Math.PI / 2 + i * TAU / 10, 0, -0.27)), 0.03);
  else if (kind === 3) {
    pen.ball(glass, 0, -0.26, 0.15, 0.12, 0, 0.026);
    pen.stroke(deep(look, glass, 0.24), 0.02, (c) => c.ellipse(0, -0.26, 0.07, 0.12, 0, 0, TAU));
    pen.line(coal, 0.045, [-0.05, -0.385], [0.05, -0.385]);
  } else if (kind === 4) pen.box(glass, -0.075, -0.48, 0.15, 0.38, 0.075, 0.026);
  else {
    pen.form(glass, (c) => {
      c.moveTo(-0.08, -0.12);
      c.bezierCurveTo(-0.24, -0.24, -0.15, -0.46, 0, -0.36);
      c.bezierCurveTo(0.15, -0.46, 0.24, -0.24, 0.08, -0.12);
      c.closePath();
    }, 0.026);
  }
  pen.box(coal, -0.062, -0.15, 0.124, 0.17, 0.025, 0.018);
  if (on) pen.line(shine, 0.03, [-0.05, kind === 4 ? -0.38 : -0.3], [-0.06, kind === 4 ? -0.24 : -0.24]);
}

// ── Who has got into it ─────────

interface Knot {
  path: readonly Bend[];
  /** More cables with a loose end */
  more?: readonly (readonly Bend[])[];
  back?: (pen: Pen, show: Show, wear: Wear, other: Wear, tone: string) => void;
  draw: (pen: Pen, show: Show, wear: Wear, other: Wear, tone: string) => void;
  /** Faces, where no bulb may hang */
  faces: readonly (readonly [number, number, number])[];
}

const person = (pen: Pen, wear: Wear, x: number, y: number, pose: Pose, extra?: Extras, size = TALL) => pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra));
const shadow = (pen: Pen, x: number, w: number) => pen.disc(withAlpha(pen.look.ink, pen.look.night ? 0.3 : 0.13), x, 0.02, w, 0.1);

const KNOTS: readonly Knot[] = [
  { // Pulls with all his weight
    path: [[-1.1, -0.2, 0], [-0.62, -0.7, 0], [-0.36, -0.78, 1], [0.06, -0.86, 1], [0.5, -0.78, 1], [0.9, -0.36, 1], [1.2, -0.5, 1]],
    draw: (pen, _show, wear) => {
      shadow(pen, -0.1, 0.8);
      person(pen, wear, -0.3, 0, { hip: [-0.18, -0.36], neck: [-0.28, -0.67], hands: [[0.06, -0.62], [0.24, -0.64]], feet: [[0.2, 0], [0.36, -0.02]], legs: [-1, -1], mood: 'puff', nod: -0.16 });
    },
    faces: [[-0.72, -1.08, 0.34]],
  },
  { // The largest knot has three ends more
    path: [[-1.2, -0.52, 1], ...heap(0.02, 0, 0.82, 0.8, 4, 0.4), [1.2, -0.5, 1]],
    more: [
      [[-0.1, -0.5, 1], [0.2, -0.2, 1], [0.42, -0.62, 1], [0.12, -0.95, 1], [0.0, -1.18, 1], [0.04, -1.5, 1]],
      [[0.2, -0.4, 1], [-0.3, -0.12, 1], [-0.66, 0.14, 1], [-1.0, 0.24, 1], [-1.3, 0.12, 1]],
      [[0.0, -0.4, 1], [0.6, -0.1, 1], [0.9, 0.2, 1], [1.2, 0.24, 1]],
    ],
    back: (pen, _show, wear) => person(pen, wear, 0.02, -0.32, { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.02, -0.9], [0.05, -0.84]], feet: [[-0.1, 0], [0.1, 0]], face: 0, arms: [-1, 1], mood: 'puff' }),
    draw: (pen) => shadow(pen, 0, 1.1),
    faces: [[0.02, -1.55, 0.26]],
  },
  { // Grandmother pulls the other way
    path: [[-1.2, -0.46, 1], [-0.86, -0.32, 1], [-0.4, -0.76, 1], [0.0, -0.84, 1], [0.4, -0.76, 1], [0.66, -0.66, 0], [1.1, -0.18, 0]],
    draw: (pen, show, wear) => {
      const { look } = show;
      shadow(pen, 0.1, 0.8);
      person(pen, { ...wear, hair: lerpColor(look.ink, look.pale, look.night ? 0.8 : 0.72), style: 2, legs: 'skirt', specs: distinct(wear.skin, [look.ink, look.pale], 90) }, 0.34, 0, { hip: [0.16, -0.36], neck: [0.26, -0.67], hands: [[-0.08, -0.62], [-0.26, -0.62]], feet: [[-0.2, 0], [-0.36, -0.02]], legs: [1, 1], face: -1, mood: 'laugh', nod: 0.14 });
    },
    faces: [[0.76, -1.08, 0.34]],
  },
  { // The dog blinks
    path: [[-1.2, -0.3, 1], [-0.9, -0.1, 1], ...coil(0.02, -0.34, -0.72, 0.62, 2.5), [0.98, -0.5, 0], [1.2, -0.3, 1]],
    draw: (pen, show) => {
      const { look } = show;
      const fur = look.single ? lerpColor(look.ink, look.pale, 0.7) : lerpColor(near(look, 26, 0.6), look.pale, 0.16);
      shadow(pen, 0, 0.72);
      pen.limb(fur, [[-0.5, -0.24], [-0.74, -0.4], [-0.84, -0.7]], [0.07, 0.06, 0.035]);
      pen.form(fur, (c) => {
        c.moveTo(-0.6, 0);
        c.bezierCurveTo(-0.72, -0.5, -0.34, -0.66, -0.28, -1.06);
        c.lineTo(0.3, -1.06);
        c.bezierCurveTo(0.34, -0.6, 0.52, -0.5, 0.44, 0);
        c.closePath();
      });
      pen.ball(look.pale, 0.02, -0.56, 0.2, 0.32, 0, 0);
      for (const x of [-0.16, 0.18]) pen.limb(fur, [[x, -0.36], [x, -0.05]], [0.09, 0.085]);
      pen.at(0.02, -1.26, 0.36, (h) => {
        beastHead(h, 'dog', fur, look.pale, 0, 'smile');
        // One eye shut
        h.disc(fur, 0.4, -0.1, 0.2, 0.22);
        h.line(look.ink, 0.1, [0.24, -0.08], [0.56, -0.12]);
      }, -0.12, false, 0.09);
    },
    faces: [[0.02, -1.24, 0.42]],
  },
  { // The one bulb that does not light
    path: [[-1.2, -0.4, 1], [-0.7, -0.08, 1], [-0.3, -0.3, 0], [-0.1, -0.56, 1], [0.26, -0.62, 1], [0.44, -0.34, 1], [0.36, -0.1, 1], [0.76, -0.04, 1], [1.1, -0.3, 1]],
    draw: (pen, show, wear) => {
      const { look, brown, steel } = show;
      shadow(pen, 0, 0.6);
      for (const x of [-0.3, 0.12]) pen.line(deep(look, brown, 0.2), 0.07, [x, -0.44], [x + (x < 0 ? -0.05 : 0.05), 0]);
      pen.box(brown, -0.42, -0.52, 0.66, 0.1, 0.03);
      const old: Wear = { ...wear, hair: lerpColor(look.ink, look.pale, look.night ? 0.8 : 0.72), style: 6, legs: 'trousers', pom: wear.trim };
      person(pen, old, -0.06, 0, { hip: [-0.04, -0.44], neck: [-0.02, -0.76], hands: [[0.3, -0.92], [0.42, -0.6]], feet: [[0.26, 0], [0.34, 0]], legs: [-1, -1], mood: 'puff', nod: 0.1 }, {
        held: [(h) => {
          h.at(0.02, 0.05, 0.82, (b) => drawBulb(b, show, 0, look.pale, false), 0.12);
          h.line(show.coal, 0.02, [0.02, 0.06], [0.0, 0.2]);
        }, (h) => {
          h.line(brown, 0.034, [0, 0.03], [0.08, -0.1]);
          h.form(withAlpha(look.pale, 0.4), (c) => c.arc(0.13, -0.19, 0.105, 0, TAU), 0.032, steel);
        }],
      });
    },
    faces: [[-0.06, -1.16, 0.3], [0.52, -1.3, 0.3]],
  },
  { // The warmest place
    path: [[-1.2, -0.3, 1], ...heap(-0.02, 0.08, 0.98, 0.5, 4, 1.7), [1.2, -0.3, 1]],
    back: (pen, show) => {
      const { look } = show;
      const fur = lerpColor(look.ink, look.pale, look.night ? 0.62 : 0.46);
      pen.disc(withAlpha(show.gold, 0.32), 0, -0.4, 1.24, 0.66);
      pen.at(0.02, -0.2, 1.36, (p) => drawCat(p, fur, deep(look, fur, 0.6), 'sleep'));
    },
    draw: (pen, { look }) => {
      for (const [x, y, r] of [[0.86, -1.0, 0.05], [1.0, -1.2, 0.07], [1.2, -1.44, 0.09]]) pen.stroke(look.night ? look.pale : deep(look, look.pale, 0.5), 0.03, (c) => c.arc(x, y, r, 0, TAU));
    },
    faces: [[0.56, -0.54, 0.4]],
  },
  { // At the bottom of the box
    path: [[-1.2, -0.3, 1], [-0.86, -0.02, 1], [-0.72, -0.5, 1], [-0.44, -0.94, 1], [-0.12, -0.76, 1], [0.1, -1.02, 1], [0.44, -0.86, 1], [0.7, -0.36, 1], [1.0, -0.06, 1], [1.24, -0.36, 1]],
    draw: (pen, show, wear) => {
      const { look, card } = show;
      shadow(pen, 0, 0.8);
      pen.poly(deep(look, card, 0.34), [[-0.56, -0.72], [0.56, -0.72], [0.5, -0.5], [-0.5, -0.5]]);
      // Only the legs are left
      for (const [x, k, i] of [[-0.02, 0.2, 0], [0.16, -0.08, 1]] as const) {
        const tone = i ? wear.low : deep(look, wear.low, 0.16);
        pen.limb(tone, [[x, -0.6], [x + k * 0.6 - 0.06, -1.04], [x + k, -1.42]], [0.1, 0.075, 0.055]);
        pen.limb(wear.shoe, [[x + k, -1.46], [x + k + 0.14, -1.54]], [0.055, 0.04]);
      }
      pen.poly(card, [[-0.56, -0.7], [0.56, -0.7], [0.5, 0.02], [-0.5, 0.02]]);
      pen.poly(light(look, card, 0.25), [[-0.56, -0.7], [-0.92, -0.86], [-0.88, -0.66], [-0.55, -0.56]]);
      pen.poly(light(look, card, 0.25), [[0.56, -0.7], [0.92, -0.88], [0.9, -0.68], [0.55, -0.56]]);
      pen.poly(show.gold, Array.from({ length: 10 }, (_, i): Dot => polar(i % 2 ? 0.08 : 0.17, -Math.PI / 2 + i * TAU / 10, 0, -0.32)), 0.022);
    },
    faces: [[0.0, -0.32, 0.24]],
  },
  { // The robin has a lamp of its own
    path: [[-1.2, -0.3, 1], [-0.8, -0.5, 1], [-0.62, -1.0, 1], [-0.12, -1.16, 1], [0.34, -1.0, 1], [0.46, -0.6, 1], [0.12, -0.36, 1], [-0.22, -0.16, 1], [0.3, 0.02, 1], [0.86, -0.14, 1], [1.2, -0.36, 1]],
    draw: (pen, show, _wear, _other, tone) => {
      const { look, brown, red, steel } = show;
      shadow(pen, 0.1, 0.8);
      const coat = look.single ? lerpColor(look.ink, look.pale, 0.44) : lerpColor(near(look, 26, 0.4), look.pale, 0.1);
      // A perch out of a cotton reel
      pen.box(brown, -0.44, -0.12, 0.6, 0.12, 0.03);
      pen.box(tone, -0.36, -0.42, 0.44, 0.3, 0.02);
      for (const y of [-0.35, -0.27, -0.19]) pen.line(light(look, tone, 0.4), 0.026, [-0.33, y], [0.05, y]);
      pen.box(brown, -0.44, -0.54, 0.6, 0.12, 0.03);
      pen.at(-0.14, -0.54, 0.62, (p) => {
        for (const x of [-0.06, 0.12]) p.line(steel, 0.05, [x, -0.16], [x + 0.02, 0]);
        p.poly(coat, [[-0.4, -0.4], [-0.86, -0.2], [-0.8, -0.08], [-0.3, -0.18]], 0.045);
        p.ball(coat, 0, -0.52, 0.46, 0.42, 0, 0.05);
        p.blob(red, [[0.1, -0.9], [0.4, -0.72], [0.44, -0.44], [0.24, -0.2], [0.02, -0.4]], 0);
        p.ball(look.ink, 0.18, -0.7, 0.045, undefined, 0, 0);
        p.poly(show.gold, [[0.4, -0.74], [0.62, -0.65], [0.42, -0.58]], 0.035);
        p.blob(deep(look, coat, 0.25), [[-0.4, -0.58], [-0.08, -0.62], [0.06, -0.42], [-0.2, -0.26]], 0.035);
      });
      // Reads by it
      pen.poly(look.pale, [[0.36, -0.5], [0.58, -0.44], [0.8, -0.5], [0.8, -0.24], [0.58, -0.18], [0.36, -0.24]], 0.024);
      for (const y of [-0.4, -0.33]) pen.line(deep(look, look.pale, 0.4), 0.018, [0.63, y], [0.75, y - 0.03]);
    },
    faces: [[-0.1, -0.86, 0.32], [0.58, -0.34, 0.24]],
  },
  { // From the ladder it looks the same
    path: [[-1.2, -0.3, 1], [-0.84, -0.16, 1], [-0.66, -0.76, 0], [-0.5, -1.3, 0], [-0.1, -1.36, 1], [0.24, -1.24, 1], [0.6, -1.4, 1], [0.76, -1.0, 1], [0.62, -0.5, 1], [0.84, -0.16, 1], [1.2, -0.3, 1]],
    draw: (pen, show, wear) => {
      const { brown } = show;
      shadow(pen, 0.05, 0.7);
      for (const [a, b] of [[-0.1, -0.44], [0.06, 0.42]]) pen.line(brown, 0.07, [a, -1.06], [b, 0]);
      for (const t of [0.26, 0.5, 0.74]) pen.line(brown, 0.055, [mix(-0.1, -0.44, t), mix(-1.06, 0, t)], [mix(0.06, 0.42, t), mix(-1.06, 0, t)]);
      person(pen, wear, 0.02, -0.52, { hip: [-0.02, -0.42], neck: [0.02, -0.74], hands: [[-0.2, -0.66], [0.24, -0.66]], feet: [[-0.14, 0], [0.1, 0.0]], face: 0, arms: [1, -1], mood: 'open' }, undefined, 1.16);
    },
    faces: [[0.04, -1.5, 0.27]],
  },
  { // Which plug belongs to which?
    path: [[-1.24, -0.4, 1], [-0.9, -0.62, 1], [-0.5, -0.36, 1], [-0.28, -0.06, 1], [0.1, 0.0, 1], [0.44, -0.12, 1], [0.7, -0.4, 1], [1.0, -0.6, 1], [1.24, -0.4, 1]],
    more: [[[0.66, -0.12, 1], [0.44, -0.4, 1], [0.12, -0.46, 1], [-0.1, -0.7, 1], [-0.16, -0.94, 1]]],
    draw: (pen, show, wear) => {
      const { look, coal, red, gold } = show;
      shadow(pen, -0.4, 0.6);
      person(pen, wear, -0.58, 0, { hip: [-0.02, -0.26], neck: [0.12, -0.56], hands: [[0.34, -0.7], [0.46, -0.3]], feet: [[-0.3, 0], [0.18, 0]], legs: [-1, -1], mood: 'open' });
      pen.box(look.pale, 0.3, -0.2, 0.92, 0.26, 0.06);
      for (const x of [0.44, 0.66, 0.88]) {
        pen.disc(deep(look, look.pale, 0.24), x, -0.07, 0.085);
        for (const d of [-0.03, 0.03]) pen.disc(coal, x + d, -0.07, 0.017);
      }
      pen.box(red, 1.02, -0.13, 0.12, 0.12, 0.02, 0.018);
      pen.at(-0.14, -0.98, 1, (p) => {
        p.box(gold, -0.08, -0.12, 0.16, 0.18, 0.04, 0.022);
        for (const d of [-0.035, 0.035]) p.line(coal, 0.028, [d, -0.13], [d, -0.22]);
      }, 0.3);
    },
    faces: [[-0.36, -0.94, 0.28], [0.74, -0.06, 0.34]],
  },
  { // The smallest one has a crown
    path: [[-1.2, -0.3, 1], [-0.76, -0.04, 1], [-0.46, -0.5, 0], [-0.32, -1.0, 0], [-0.24, -1.14, 1], [0.02, -1.22, 1], [0.28, -1.14, 1], [0.36, -0.94, 0], [0.3, -0.5, 0], [0.0, -0.36, 1], [-0.3, -0.24, 1], [0.1, -0.02, 1], [0.72, -0.06, 1], [1.2, -0.34, 1]],
    draw: (pen, show, wear) => {
      shadow(pen, 0, 0.6);
      person(pen, { ...wear, child: true, legs: 'trousers', style: wear.style === 6 ? 0 : wear.style, hat: 'none' }, 0.02, 0, { hip: [0, -0.1], neck: [0, -0.4], hands: [[-0.34, -0.62], [0.34, -0.62]], feet: [[-0.34, -0.02], [0.34, -0.02]], legs: [1, -1], arms: [1, -1], face: 0, mood: 'laugh' }, undefined, 1.5);
    },
    faces: [[0.02, -0.8, 0.27]],
  },
  { // The only tidy part
    path: [[-1.2, -0.3, 1], [-0.8, -0.1, 1], [-0.36, -0.14, 1], [0.1, -0.34, 1], ...coil(0.46, -0.5, -0.92, 0.23, 3), [0.9, -0.4, 0], [1.2, -0.3, 1]],
    draw: (pen, show, wear, _other, tone) => {
      const { look, card } = show;
      shadow(pen, -0.1, 0.7);
      pen.box(tone, -0.5, -0.36, 0.7, 0.36, 0.12);
      for (const x of [-0.36, -0.16, 0.04]) pen.disc(light(look, tone, 0.5), x, -0.17, 0.045);
      person(pen, { ...wear, specs: distinct(wear.skin, [look.ink, look.pale], 90) }, -0.18, 0, { hip: [0, -0.34], neck: [0.02, -0.66], hands: [[0.42, -0.74], [0.4, -0.4]], feet: [[0.34, 0], [0.42, 0]], legs: [-1, -1], mood: 'smile', nod: 0.08 });
      pen.box(card, 0.34, -1.06, 0.24, 0.68, 0.03);
    },
    faces: [[-0.14, -1.04, 0.28]],
  },
  { // Two mice are taking one home
    path: [[-1.2, -0.3, 1], [-0.9, -0.7, 0], [-0.4, -0.98, 0], [0.1, -0.76, 0], [-0.1, -0.44, 0], [-0.5, -0.6, 0], [-0.2, -1.1, 0], [0.5, -1.14, 0], [0.94, -0.7, 0], [1.2, -0.36, 1]],
    draw: (pen, show, _wear, _other, tone) => {
      const { look } = show;
      const fur = lerpColor(look.ink, look.pale, look.night ? 0.62 : 0.54);
      shadow(pen, 0, 0.8);
      pen.at(0.0, -0.34, 1.7, (p) => drawBulb(p, show, 1, tone, true), Math.PI / 2 + 0.08);
      for (const [x, s] of [[-0.42, 1], [0.56, -1]] as const) pen.at(x, 0, 1, (p) => {
        p.curve(deep(look, fur, 0.1), 0.035, [[-0.2, -0.06], [-0.42, -0.02], [-0.5, -0.2]]);
        for (const d of [-0.07, 0.07]) p.limb(fur, [[d, -0.14], [d + 0.03, -0.01]], [0.05, 0.04]);
        p.limb(fur, [[0, -0.12], [0.02, -0.34]], [0.13, 0.09]);
        p.limb(fur, [[0.04, -0.32], [0.18, -0.32]], [0.035, 0.03]);
        p.at(0.05, -0.5, 0.16, (h) => beastHead(h, 'mouse', fur, look.pale, 1, s > 0 ? 'puff' : 'laugh'), 0, false, 0.12);
      }, 0, s < 0);
    },
    faces: [[-0.36, -0.5, 0.26], [0.5, -0.5, 0.26], [0.06, -0.34, 0.3]],
  },
];

// scheme-mode: semantic — bg for the tint of the floor, foregrounds for bulbs, cables and helpers
export const fairyLightTangles: PatternGenerator = {
  name: 'fairy-light-tangles',
  displayName: 'Fairy Light Tangles',
  description:
    'The box with the fairy lights is open, and now everything is one tangle: a family pulls on five ends, the dog blinks, a grandfather has the one dead bulb, the cat sleeps in the warmest part and a robin reads by a lamp of its own.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bulbSize = getParam(options, paramDefs, 'bulbSize');
    const tangle = getParam(options, paramDefs, 'tangle');
    const helpers = getParam(options, paramDefs, 'helpers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.142, 30);
    const [slideX, slideY, firstKnot, firstTone, hue, firstCable] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const loopAt = forkPlaces(rand);
    const colors = look.brights;
    const n = colors.length;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.032);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const ground = single ? lerpColor(bg, colors[0], night ? 0.06 : 0.1) : vivid(look, pick([45, 200, 340, 260], hue), night ? 15 : 88, night ? 36 : 50);
    const show: Show = {
      look,
      colors,
      ground,
      gold: near(look, 45, 0.8),
      red: near(look, 6, 0.5),
      brown: single ? lerpColor(ink, pale, 0.42) : lerpColor(near(look, 26, 0.44), ink, 0.06),
      steel: lerpColor(ink, pale, 0.68),
      coal: lerpColor(ink, pale, night ? 0.24 : 0.16),
      card: single ? lerpColor(ink, pale, 0.66) : lerpColor(near(look, 32, 0.6), pale, 0.24),
    };
    const cables = single ? [lerpColor(ink, pale, 0.3), lerpColor(ink, pale, 0.44)] : [vivid(look, 140, night ? 42 : 27, 48), vivid(look, 215, night ? 50 : 32, 48), vivid(look, 350, night ? 46 : 34, 44)];
    const glowing = [near(look, 45, 0.8), near(look, 6, 0.54), vivid(look, 130, 46, 60), vivid(look, 205, 58, 70), vivid(look, 330, 62, 60)].map((color, i) => (single ? lerpColor(ink, pale, [0.86, 0.62, 0.74, 0.5, 0.94][i]) : color));
    const offX = (slideX - 0.5) * CELL;
    const offY = 0.86 + (slideY - 0.5) * 1.2;

    pen.flat(ground, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    // A soft pattern on the carpet
    const weave = night ? light(look, ground, 0.09) : light(look, ground, 0.5);
    for (let j = Math.floor((-halfY - offY) / 0.98) - 1; j * 0.98 + offY < halfY + 0.6; j++) for (let i = Math.floor((-halfX - offX) / 1.1) - 1; i * 1.1 + offX < halfX + 0.6; i++) {
      const [x, y] = [offX + (i + wrap(j, 2) * 0.5) * 1.1, offY + j * 0.98];
      pen.facet(weave, [x, y - 0.3], [x + 0.2, y], [x, y + 0.3], [x - 0.2, y]);
    }

    interface Hung {
      at: (draw: (p: Pen) => void) => void;
      strand: Strand;
      tone: string;
      faces: Knot['faces'];
      k: number;
      first: number;
      step: number;
    }
    /** Places for the bulbs, on alternating sides */
    const bulbs = ({ strand: { points, far }, faces, k, first, step }: Hung, front: number, visit: (x: number, y: number, turn: number, i: number) => void) => {
      let i = 0;
      for (let s = first, j = 1; s < far[far.length - 1] - 0.12; s += step, i++) {
        while (j < far.length - 1 && far[j] < s) j++;
        const t = (s - far[j - 1]) / (far[j] - far[j - 1] || 1);
        const [x, y] = between([points[j - 1][0], points[j - 1][1]], [points[j][0], points[j][1]], t);
        if ((points[j][2] >= 0.5 ? 1 : 0) !== front) continue;
        const turn = Math.atan2(points[j][1] - points[j - 1][1], points[j][0] - points[j - 1][0]) + (wrap(i + k, 2) ? Math.PI : 0);
        const free = (way: number) => {
          const [tx, ty] = [x + Math.sin(way) * 0.34 * bulbSize, y - Math.cos(way) * 0.34 * bulbSize];
          return faces.every(([fx, fy, r]) => Math.hypot(tx - fx, ty - fy) > r + 0.06 && Math.hypot(x - fx, y - fy) > r);
        };
        if (free(turn)) visit(x, y, turn, i);
        else if (free(turn + Math.PI)) visit(x, y, turn + Math.PI, i);
      }
    };
    const glowAll = (hung: Hung, front: number) => hung.at((p) => bulbs(hung, front, (x, y, turn, i) => {
      const color = glowing[wrap(i * 2 + hung.k, glowing.length)];
      p.disc(withAlpha(night ? color : light(look, color, 0.2), night ? 0.24 : 0.34), x + Math.sin(turn) * 0.27 * bulbSize, y - Math.cos(turn) * 0.27 * bulbSize, 0.34 * bulbSize);
    }));
    const lightAll = (hung: Hung, front: number) => hung.at((p) => bulbs(hung, front, (x, y, turn, i) => p.at(x, y, bulbSize, (b) => drawBulb(b, show, hung.k + i * 5, glowing[wrap(i * 2 + hung.k, glowing.length)], true), turn)));

    for (let row = Math.floor((-halfY - offY) / ROW) - 1; (row - 1) * ROW + offY < halfY + 0.3; row++) {
      const y = offY + row * ROW;
      const shift = offX + wrap(row, 2) * CELL * 0.5;
      // A place reaches at most 2.6 to each side with its bulbs and their glow
      const [from, to] = [Math.ceil((-halfX - 2.6 - shift) / CELL), Math.floor((halfX + 2.6 - shift) / CELL)];
      const loose: Hung[] = [];
      const main: Hung[] = [];
      const cast: { x: number; knot: Knot | null; i: number; tone: string }[] = [];
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i), 5);
        const x = shift + i * CELL;
        // Behind everybody a second cable goes in large loops
        const wave = rolls(loopAt(row, i), 6);
        const size = (0.2 + tangle * 0.3) * (0.72 + wave[3] * 0.6);
        const dx = (wave[4] - 0.5) * 0.8;
        const high = -2.24;
        loose.push({
          at: (draw) => pen.at(x, y, 1, draw),
          strand: layCable([[-CELL / 2 - 0.4, high, 0], [-CELL / 2, high, 0], [-1.1, high + 0.5 * (wave[0] - 0.3), 0], [dx - 0.4 + size * 0.7, high + size * 0.8, 0], [dx - 0.5, high + size * 1.3, 0], [dx - 0.44 - size * 0.7, high + size * 0.5, 0], [dx - 0.3, high - size * 0.7, 0], [dx * 0.6 + 0.36 + wave[1] * 0.2, high + 0.1, 0],
            ...(tangle > 0.45 ? [[0.5 + size * 0.6, high + size, 0], [0.5, high + size * 1.2, 0], [0.4, high + size * 0.2, 0], [0.86, high - 0.4 * wave[2], 0]] as Bend[] : []), [CELL / 2, high, 0], [CELL / 2 + 0.4, high, 0]]),
          tone: cables[wrap(row + 1 + Math.floor(firstCable * 3), cables.length)],
          faces: [],
          k: i * 3 + row,
          first: 0.3,
          step: 0.92,
        });
        const knot = own[0] < 0.12 + helpers ? KNOTS[wrap(i + row * 5 + Math.floor(firstKnot * KNOTS.length), KNOTS.length)] : null;
        const tone = cables[wrap(row + Math.floor(firstCable * 3), cables.length)];
        cast.push({ x, knot, i, tone: glowing[wrap(i + row, glowing.length)] });
        const middle: readonly Bend[] = knot ? knot.path : [[-1.1, -0.2, 1], ...heap(0, 0, 0.5 + tangle * 0.5, 0.4 + tangle * 0.5, 2 + Math.round(tangle * 2), own[2] * 6), [1.1, -0.3, 1]];
        // At both ends of each place the cable makes a loop of its own
        const curl = (s: number): Bend[] => {
          const r = 0.1 + tangle * 0.26;
          const dots: Bend[] = [[CELL / 2 - 0.02, HAND, 1], [CELL / 2 - r * 1.1, HAND + r * 0.5, 1], [CELL / 2 - r * 0.2, HAND + r * 1.4, 1], [CELL / 2 - 0.02 + r * 0.3, HAND + r * 0.2, 1]];
          return tangle < 0.3 ? [[s * CELL / 2, HAND, 1]] : s > 0 ? [[CELL / 2 - 0.5, HAND, 1], dots[3], dots[2], dots[1], [CELL / 2, HAND, 1]] : [[-CELL / 2, HAND, 1]];
        };
        const bends = [[-CELL / 2 - 0.4, HAND, 1] as Bend, ...curl(-1), ...middle, ...curl(1), [CELL / 2 + 0.4, HAND, 1] as Bend];
        main.push({ at: (draw) => pen.at(x, y, 1, draw), strand: trim(layCable(bends)), tone, faces: knot?.faces ?? [], k: i * 2 + row, first: 0.24, step: 0.7 });
        for (const more of knot?.more ?? []) main.push({ at: (draw) => pen.at(x, y, 1, draw), strand: layCable(more), tone, faces: knot?.faces ?? [], k: i + row * 2 + 1, first: 0.4, step: 0.7 });
      }
      for (const hung of loose) hung.strand = trim(hung.strand);
      for (const hung of loose) glowAll(hung, 0);
      for (const hung of loose) hung.at((p) => drawCable(p, hung.strand, hung.tone, 0));
      for (const hung of loose) lightAll(hung, 0);
      const dress = (i: number, j: number) => wearOf(look, wearAt(row, i, j), ground, colors);
      for (const front of [0, 1]) for (const hung of main) glowAll(hung, front);
      for (const { x, knot, i, tone } of cast) if (knot?.back) pen.at(x, y, 1, (p) => knot.back?.(p, show, dress(i, 0), dress(i, 1), tone));
      for (const hung of main) hung.at((p) => drawCable(p, hung.strand, hung.tone, 0));
      for (const hung of main) lightAll(hung, 0);
      for (const { x, knot, i, tone } of cast) if (knot) pen.at(x, y, 1, (p) => knot.draw(p, show, dress(i, 0), dress(i, 1), tone));
      for (const hung of main) hung.at((p) => drawCable(p, hung.strand, hung.tone, 1));
      for (const hung of main) lightAll(hung, 1);
    }
    ctx.restore();
  },
};

/** Takes off the first and the last bend, which only give the direction */
function trim({ points, far, over }: Strand): Strand {
  // One step more than the place is wide, so that no gap shows between two places
  const cut = 5;
  return {
    points: points.slice(cut, points.length - cut),
    far: far.slice(cut, far.length - cut).map((s) => s - far[cut]),
    over: over.map((i) => i - cut).filter((i) => i > 1 && i < points.length - cut * 2 - 3),
  };
}
