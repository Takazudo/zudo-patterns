import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cattleSize', label: 'Cattle Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'hornSpan', label: 'Horn Span', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pasture', label: 'Pasture', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

/** A soft shadow on the ground */
const shadow = (pen: Pen, x: number, y: number, rx: number, ry = rx * 0.14) => pen.disc(withAlpha(pen.look.ink, 0.22), x, y, rx, ry);

/** A pen at the middle of the picture, and half of the picture's size in its units. The caller restores the context. */
function stageOf(ctx: Ctx, { width, height }: PatternOptions, look: Look, unit: number, rim = 0.026) {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

// ── Cattle. One unit is about the length of a body, feet at y = 0. ─────────

interface Hide {
  base: string;
  mark: string;
  /** Number of the coat pattern, 0 to 8 */
  kind: number;
}

/** The coat pattern over a body between x -0.7 and 0.6, y -1 and -0.3 */
function coat(pen: Pen, { base, mark, kind }: Hide, trace: (c: Ctx) => void) {
  pen.form(base, trace);
  pen.clip(trace, () => {
    if (kind === 0) for (const [x, y, r] of [[-0.46, -0.7, 0.2], [-0.04, -0.8, 0.19], [0.36, -0.62, 0.18], [-0.12, -0.42, 0.13]]) pen.blob(mark, Array.from({ length: 7 }, (_, i): Dot => polar(r * (i % 2 ? 0.78 : 1.12), i * 0.9 + x, x, y)), 0);
    if (kind === 1) for (let i = 0; i < 34; i++) pen.disc(mark, -0.66 + (i % 9) * 0.15 + (Math.floor(i / 9) % 2) * 0.07, -0.92 + Math.floor(i / 9) * 0.16, 0.036 + (i % 3) * 0.012);
    if (kind === 2) pen.blob(mark, [[-0.8, -0.74], [-0.3, -0.68], [0.1, -0.76], [0.7, -0.68], [0.7, -0.1], [-0.8, -0.1]], 0);
    if (kind === 3) for (let i = 0; i < 9; i++) pen.curve(mark, 0.05, [[-0.66 + i * 0.15, -1.1], [-0.6 + i * 0.15, -0.72], [-0.68 + i * 0.15, -0.52], [-0.62 + i * 0.15, -0.2]]);
    if (kind === 4) pen.blob(mark, [[-0.22, -1.2], [0.24, -1.2], [0.16, -0.7], [0.28, -0.2], [-0.26, -0.2], [-0.16, -0.66]], 0);
    if (kind === 5) for (let i = 0; i < 11; i++) {
      const [x, y] = [-0.54 + (i % 4) * 0.33 + (Math.floor(i / 4) % 2) * 0.16, -0.84 + Math.floor(i / 4) * 0.22];
      pen.disc(mark, x, y, 0.1);
      pen.disc(base, x, y, 0.05);
    }
    if (kind === 6) pen.facet(mark, [-0.9, -1.2], [-0.1, -1.2], [0.02, -0.98], [-0.1, -0.8], [0.04, -0.62], [-0.1, -0.44], [0, -0.1], [-0.9, -0.1]);
    if (kind === 7) for (let i = 0; i < 20; i++) pen.facet(mark, ...[0, 1, 2, 3, 4].map((k) => polar(0.075, k * 1.257 + i, -0.62 + (i % 6) * 0.23 + (Math.floor(i / 6) % 2) * 0.11, -0.9 + Math.floor(i / 6) * 0.17)));
    if (kind === 8) for (const y of [-0.86, -0.64, -0.42]) pen.curve(mark, 0.08, [[-0.8, y], [-0.4, y + 0.06], [0, y - 0.04], [0.4, y + 0.05], [0.8, y]]);
  });
}

/** Along one horn from the head (0) to the tip (1); `side` is -1 or 1 */
function hornAt(t: number, side: number, span: number): Dot {
  const path: Dot[] = [[0.09, -0.17], [0.4, -0.24], [0.72, -0.5], [0.78, -0.94], [0.56, -1.34]];
  const at = Math.min(3.999, Math.max(0, t) * 4);
  const i = Math.floor(at);
  const [a, b, c, d] = [path[Math.max(0, i - 1)], path[i], path[i + 1], path[Math.min(4, i + 2)]];
  const u = at - i;
  const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * u + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * u * u + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * u * u * u);
  return [side * spline(0) * span, spline(1) * span];
}

interface Herd extends Kit {
  horn: string;
  hornDark: string;
  cloths: readonly string[];
}

/** Head from the front with both horns; the pen stands between the eyes */
function cowHead(pen: Pen, herd: Herd, { base, mark, kind }: Hide, span: number, dozes: boolean) {
  const { look, horn, hornDark, line, tint } = herd;
  for (const side of [-1, 1]) {
    const path = [0, 0.25, 0.5, 0.75, 1].map((t) => hornAt(t, side, span));
    pen.limb(horn, path, [0.105, 0.115, 0.1, 0.07, 0.016]);
    pen.limb(hornDark, [0.86, 0.93, 1].map((t) => hornAt(t, side, span)), [0.046, 0.034, 0.012], 0);
    // Light along the outer side, rings near the head
    pen.curve(light(look, horn, 0.7), 0.03, [0.2, 0.4, 0.6, 0.8].map((t): Dot => {
      const [x, y] = hornAt(t, side, span);
      return [x + side * 0.03, y + 0.04];
    }));
    for (const t of [0.1, 0.16, 0.22]) {
      const [x, y] = hornAt(t, side, span);
      pen.curve(hornDark, 0.022, [[x - side * 0.01, y - 0.1], [x + side * 0.03, y], [x - side * 0.005, y + 0.1]]);
    }
    pen.limb(kind === 1 || kind === 5 ? mark : base, [[side * 0.15, -0.08], [side * 0.3, -0.04], [side * 0.42, 0.04]], [0.05, 0.075, 0.02]);
  }
  const face = (c: Ctx) => traceSmooth(c, [[-0.17, -0.2], [0, -0.25], [0.17, -0.2], [0.18, 0], [0.12, 0.24], [0.15, 0.38], [0, 0.46], [-0.15, 0.38], [-0.12, 0.24], [-0.18, 0]]);
  pen.form(base, face);
  pen.clip(face, () => {
    if (kind % 3 === 0) pen.blob(mark, [[-0.07, -0.3], [0.07, -0.3], [0.05, 0], [0.08, 0.3], [-0.08, 0.3], [-0.05, 0]], 0);
    if (kind % 3 === 1) for (const [x, y] of [[-0.1, -0.16], [0.08, -0.12], [-0.05, 0.02], [0.1, 0.06], [-0.09, 0.14]]) pen.disc(mark, x, y, 0.03);
    if (kind % 3 === 2) pen.facet(mark, [0, -0.3], [0.3, -0.3], [0.3, 0.3], [0, 0.3]);
  });
  const nose = lerpColor(tint(16, 74, 40), base, 0.15);
  pen.blob(nose, [[-0.13, 0.27], [0, 0.23], [0.13, 0.27], [0.15, 0.38], [0, 0.46], [-0.15, 0.38]]);
  for (const side of [-1, 1]) {
    pen.disc(line, side * 0.055, 0.33, 0.02, 0.028);
    // Eyes sit on a pale spot, so that they show on every hide
    pen.disc(light(look, base, 0.6), side * 0.115, -0.02, 0.05, 0.045);
    if (dozes) pen.arc(line, 0.024, side * 0.115, -0.03, 0.036, 0.1, Math.PI - 0.1);
    else pen.disc(line, side * 0.112, -0.015, 0.03);
  }
  pen.arc(line, 0.018, 0, 0.36, 0.06, 0.5, Math.PI - 0.5);
  pen.blob(deep(look, base, 0.35), [[-0.12, -0.2], [-0.06, -0.3], [0, -0.27], [0.07, -0.3], [0.12, -0.2], [0.04, -0.12], [-0.05, -0.13]], 0.02);
}

/** Where the head is: from the side or from the front */
const HEAD_SIDE: Dot = [0.66, -1.02];
const HEAD_FRONT: Dot = [0, -0.92];

function cowBody(pen: Pen, { look, line }: Herd, hide: Hide, front: boolean) {
  const { base, mark, kind } = hide;
  const far = deep(look, base, 0.3);
  const sock = kind === 2 || kind === 0 ? mark : base;
  const hoof = (x: number) => pen.box(line, x - 0.055, -0.07, 0.11, 0.07, 0.02, 0);
  if (front) {
    for (const x of [-0.27, 0.27]) { pen.limb(far, [[x, -0.45], [x, -0.03]], [0.09, 0.05]); hoof(x); }
    pen.at(0.04, 0.02, 1, (p) => coat(p, hide, (c) => traceSmooth(c, [[-0.36, -0.86], [0, -1.02], [0.32, -0.86], [0.42, -0.58], [0.28, -0.3], [-0.04, -0.22], [-0.36, -0.3], [-0.48, -0.58]])));
    for (const x of [-0.14, 0.14]) { pen.limb(sock, [[x, -0.45], [x, -0.24], [x, -0.03]], [0.1, 0.06, 0.05]); hoof(x); }
    pen.limb(base, [[0, -0.72], [0, -0.36]], [0.13, 0.05]);
    return;
  }
  for (const [x, k] of [[-0.36, -0.04], [0.26, 0.05]]) { pen.limb(far, [[x, -0.46], [x + k, -0.24], [x + k, -0.03]], [0.09, 0.05, 0.045]); hoof(x + k); }
  pen.limb(base, [[-0.62, -0.76], [-0.76, -0.62], [-0.74, -0.3]], [0.04, 0.03, 0.02]);
  pen.limb(mark, [[-0.74, -0.32], [-0.73, -0.14]], [0.045, 0.03]);
  // Neck with its loose skin
  pen.blob(deep(look, base, 0.12), [[0.24, -0.98], [0.56, -1.12], [0.74, -0.96], [0.66, -0.72], [0.52, -0.44], [0.36, -0.4], [0.24, -0.6]]);
  coat(pen, hide, (c) => traceSmooth(c, [[-0.66, -0.76], [-0.36, -0.86], [0.02, -0.84], [0.24, -1.02], [0.44, -0.92], [0.5, -0.6], [0.34, -0.36], [-0.1, -0.31], [-0.48, -0.38], [-0.66, -0.54]]));
  for (const [x, k] of [[-0.5, 0.07], [0.36, -0.02]]) { pen.limb(sock, [[x, -0.5], [x + k, -0.26], [x + k * 0.6, -0.03]], [0.12, 0.055, 0.048]); hoof(x + k * 0.6); }
}

function egret(pen: Pen, { look, line, gold }: Herd, sleeps: boolean) {
  for (const x of [-0.05, 0.05]) pen.line(line, 0.035, [x, -0.24], [x, 0]);
  pen.blob(look.pale, [[-0.42, -0.26], [-0.18, -0.46], [0.1, -0.5], [0.2, -0.34], [0.06, -0.2], [-0.2, -0.18]], 0.045);
  if (sleeps) {
    pen.ball(look.pale, 0.08, -0.54, 0.12, undefined, 0, 0.045);
    pen.facet(gold, [0.0, -0.52], [-0.24, -0.4], [0.02, -0.43]);
    pen.arc(line, 0.03, 0.12, -0.57, 0.035, 0.2, 2.8);
    return;
  }
  pen.limb(look.pale, [[0.1, -0.4], [0.24, -0.58], [0.12, -0.74], [0.18, -0.9]], [0.1, 0.065, 0.055, 0.06], 0.045);
  pen.ball(look.pale, 0.2, -0.93, 0.105, 0.09, 0, 0.045);
  pen.poly(gold, [[0.28, -0.98], [0.6, -0.88], [0.28, -0.87]], 0.03);
  pen.disc(line, 0.23, -0.95, 0.025);
}

// ── What the horns are used for. The pen stands between the eyes. ─────────

type Use = (pen: Pen, herd: Herd, span: number, wear: Wear, k: number) => void;
const USES: readonly { front: boolean; dozes?: boolean; old?: boolean; back?: Use; use: Use }[] = [
  { // The moon rests on the oldest
    front: true,
    old: true,
    dozes: true,
    back: (pen, { look, tint }, span) => {
      const [y, r] = [-0.86 * span, 0.5 * span];
      for (const k of [1.18]) pen.disc(withAlpha(tint(50, 88, 60), 0.3), 0, y, r * k);
      pen.ball(lerpColor(tint(50, 88, 70), look.pale, 0.35), 0, y, r);
      for (const [x, dy, s] of [[-0.18, -0.12, 0.11], [0.2, 0.05, 0.14], [-0.06, 0.24, 0.08], [0.1, -0.28, 0.06]]) pen.disc(tint(46, 76, 40), x * span, y + dy * span, s * span);
    },
    use: () => {},
  },
  { // Egrets in two rows
    front: false,
    use: (pen, herd, span, _, k) => {
      for (const side of [-1, 1]) for (const [i, t] of [0.32, 0.5, 0.7, 0.97].entries()) {
        const [x, y] = hornAt(t, side, span);
        pen.at(x, y - (t < 0.6 ? 0.07 : 0.02), 0.3, (p) => egret(p, herd, wrap(i + k + side, 3) === 0), 0, side > 0);
      }
    },
  },
  { // A boy asleep between them
    front: true,
    back: undefined,
    use: (pen, herd, span, wear) => {
      const { look, cloths } = herd;
      const [l, r] = [hornAt(0.8, -1, span), hornAt(0.8, 1, span)];
      const low = l[1] + 0.4;
      const cloth = distinct(wear.top, cloths, 80);
      for (const [x, y] of [l, r]) pen.line(cloth, 0.05, [x, y], [x * 0.82, y + 0.16]);
      pen.limb(wear.low, [[0.04, low - 0.1], [0.32, low - 0.2], [0.5, low - 0.26]], [0.08, 0.06, 0.045]);
      pen.ball(wear.skin, 0.56, low - 0.29, 0.06, 0.05, -0.5);
      pen.limb(wear.top, [[-0.3, low - 0.17], [0.04, low - 0.09]], [0.11, 0.1]);
      pen.at(-0.42, low - 0.26, 0.15, (p) => drawHead(p, { ...wear, hat: 'none', style: 0 }, 1, 'sleep'), -0.9, false, 0.13);
      const sling = (c: Ctx) => {
        c.moveTo(l[0] * 0.84, l[1] + 0.14);
        c.bezierCurveTo(-0.4, low - 0.02, 0.4, low - 0.02, r[0] * 0.84, r[1] + 0.14);
        c.bezierCurveTo(0.4, low + 0.28, -0.4, low + 0.28, l[0] * 0.84, l[1] + 0.14);
      };
      pen.form(cloth, sling);
      pen.clip(sling, () => {
        for (let i = -5; i <= 5; i++) pen.line(light(look, cloth, 0.65), 0.035, [i * 0.12, low - 0.3], [i * 0.12, low + 0.3]);
      });
      // One arm hangs down
      pen.limb(wear.skin, [[-0.22, low - 0.02], [-0.25, low + 0.16], [-0.2, low + 0.28]], [0.036, 0.03, 0.03]);
    },
  },
  { // Washing hangs between the tips
    front: false,
    use: (pen, herd, span, _, k) => {
      const { look, cloths, line } = herd;
      const [l, r] = [hornAt(0.93, -1, span), hornAt(0.93, 1, span)];
      const at = (t: number): Dot => [mix(l[0], r[0], t), l[1] + Math.sin(t * Math.PI) * 0.09];
      pen.curve(line, 0.022, [0, 0.25, 0.5, 0.75, 1].map(at));
      const things = [0.14, 0.38, 0.62, 0.86];
      things.forEach((t, i) => pen.at(...at(t), 1, (p) => {
        const tone = cloths[wrap(k + i * 2, cloths.length)];
        const kind = wrap(i + k, 4);
        if (kind === 0) p.poly(tone, [[-0.1, 0], [0.1, 0], [0.19, 0.12], [0.11, 0.16], [0.1, 0.36], [-0.1, 0.36], [-0.11, 0.16], [-0.19, 0.12]]);
        else if (kind === 1) p.poly(tone, [[-0.09, 0], [0.09, 0], [0.12, 0.42], [0.02, 0.42], [0, 0.14], [-0.02, 0.42], [-0.12, 0.42]]);
        else if (kind === 2) {
          p.box(tone, -0.12, 0, 0.24, 0.32);
          for (const y of [0.08, 0.17, 0.26]) p.line(distinct(tone, [look.pale, line], 90), 0.03, [-0.11, y], [0.11, y]);
        } else for (const x of [-0.06, 0.06]) p.poly(tone, [[x - 0.04, 0], [x + 0.04, 0], [x + 0.04, 0.17], [x + 0.11, 0.2], [x + 0.11, 0.26], [x - 0.04, 0.26]]);
        for (const x of [-0.07, 0.07]) p.line(look.pale, 0.026, [x, -0.03], [x, 0.03]);
      }));
    },
  },
  { // Pots on a board
    front: true,
    use: (pen, herd, span, _, k) => {
      const { look, brown, cloths, tint } = herd;
      const y = hornAt(0.62, 1, span)[1];
      pen.box(brown, -0.86 * span, y - 0.03, 1.72 * span, 0.08, 0.03);
      [-0.52, -0.02, 0.48].forEach((x, i) => pen.at(x * span, y - 0.03, 0.46, (p) => {
        const tone = [tint(20, 48), cloths[wrap(k + i, cloths.length)], tint(38, 66)][i];
        const pot = (c: Ctx) => traceSmooth(c, i === 1 ? [[-0.2, 0], [0.2, 0], [0.42, -0.3], [0.3, -0.62], [0.13, -0.78], [0.16, -1], [-0.16, -1], [-0.13, -0.78], [-0.3, -0.62], [-0.42, -0.3]] : [[-0.2, 0], [0.2, 0], [0.46, -0.32], [0.24, -0.62], [0.24, -0.7], [-0.24, -0.7], [-0.24, -0.62], [-0.46, -0.32]]);
        p.form(tone, pot, 0.06);
        p.clip(pot, () => {
          p.line(light(look, tone, 0.6), 0.06, [-0.6, -0.42], [0.6, -0.42]);
          for (let j = -4; j < 5; j++) p.facet(light(look, tone, 0.6), [j * 0.15 - 0.075, -0.16], [j * 0.15, -0.34], [j * 0.15 + 0.075, -0.16]);
        });
      }));
    },
  },
  { // Polished for the evening
    front: false,
    use: (pen, { look, gold, cloths }, span, _, k) => {
      for (const side of [-1, 1]) for (const t of [0.55, 0.9]) {
        const [x, y] = hornAt(t, side, span);
        pen.form(lerpColor(look.pale, gold, 0.25), (c) => {
          for (let i = 0; i < 8; i++) c.lineTo(...polar(i % 2 ? 0.03 : 0.12, i * (Math.PI / 4), x + side * 0.12, y - 0.06));
          c.closePath();
        }, 0.014);
      }
      // A bow for the evening
      for (const side of [-1, 1]) {
        const [x, y] = hornAt(0.3, side, span);
        for (const s of [-1, 1]) pen.poly(cloths[wrap(k, cloths.length)], [[x, y], [x + s * 0.14, y - 0.1], [x + s * 0.14, y + 0.1]]);
        pen.ball(gold, x, y, 0.035);
      }
    },
  },
  { // Woven nests and their builders
    front: false,
    use: (pen, herd, span, _, k) => {
      const { look, brown, tint, cloths } = herd;
      for (const [side, t] of [[-1, 0.5], [-1, 0.82], [1, 0.46], [1, 0.74], [1, 0.98]]) {
        const [x, y] = hornAt(t, side, span);
        pen.line(brown, 0.024, [x, y], [x, y + 0.14]);
        pen.at(x, y + 0.13, 1, (p) => {
          p.blob(tint(42, 58, 50), [[-0.04, 0], [0.04, 0], [0.13, 0.14], [0.1, 0.28], [-0.1, 0.28], [-0.13, 0.14]]);
          for (const dy of [0.09, 0.16, 0.23]) p.curve(brown, 0.014, [[-0.11, dy], [0, dy + 0.03], [0.11, dy]]);
          p.disc(look.ink, 0.02, 0.17, 0.045);
        });
      }
      pen.at(...hornAt(0.62, -1, span), 0.3, (p) => drawBird(p, cloths[wrap(k + 1, cloths.length)], look.ink, herd.gold), 0, true);
    },
  },
  { // Beads from tip to tip
    front: true,
    use: (pen, { cloths, look, gold }, span) => {
      for (const [t, drop] of [[0.95, 0.42], [0.74, 0.26]]) {
        const [l, r] = [hornAt(t, -1, span), hornAt(t, 1, span)];
        for (let i = 0; i <= 14; i++) {
          const u = i / 14;
          pen.ball(i % 4 === 2 ? gold : cloths[wrap(i, cloths.length)], mix(l[0], r[0], u), l[1] + Math.sin(u * Math.PI) * drop, 0.045, undefined, 0, 0.014);
        }
      }
      for (const side of [-1, 1]) {
        const [x, y] = hornAt(0.95, side, span);
        pen.limb(look.pale, [[x, y + 0.04], [x + side * 0.04, y + 0.22]], [0.03, 0.05]);
      }
    },
  },
];

// ── People ─────────

type Job = (pen: Pen, herd: Herd, wear: Wear) => void;
const staff = (color: string, up = 0.7) => (p: Pen) => p.line(color, 0.03, [0, -up], [0.03, 0.55]);
const JOBS: readonly Job[] = [
  // On one leg, as herders rest
  (pen, { brown }, wear) => drawPerson(pen, wear, { hip: [0, -0.46], neck: [0.01, -0.8], hands: [[-0.1, -0.5], [0.22, -0.62]], feet: [[0, 0], [0.06, -0.2]], legs: [1, -1], face: 1, mood: 'smile' }, { held: [null, staff(brown)] }),
  // Has a cloth and stretches for the horn
  (pen, { brown, look }, wear) => {
    pen.box(brown, -0.2, -0.2, 0.4, 0.05, 0.02);
    for (const x of [-0.15, 0.15]) pen.line(brown, 0.04, [x, -0.16], [x * 1.2, 0]);
    drawPerson(pen, wear, { hip: [0, -0.64], neck: [0.03, -0.97], hands: [[0.26, -1.22], [0.2, -1.36]], feet: [[-0.1, -0.2], [0.1, -0.21]], face: 1, nod: -0.3, mood: 'puff' }, { held: [null, (p) => p.blob(look.pale, [[-0.08, -0.04], [0.04, -0.08], [0.1, 0], [0.06, 0.12], [-0.05, 0.1]], 0.016)] });
  },
  // Milk in a gourd on the head
  (pen, { tint, line }, wear) => drawPerson(pen, { ...wear, legs: 'skirt', hat: 'none' }, { hip: [0, -0.46], neck: [0, -0.79], hands: [[-0.18, -0.52], [0.12, -1.12]], feet: [[-0.12, 0], [0.14, -0.01]], face: 1 }, { head: (h) => {
    h.blob(tint(30, 52), [[-0.7, -1.1], [0.7, -1.1], [1, -1.9], [0.4, -2.6], [0.3, -3], [-0.3, -3], [-0.4, -2.6], [-1, -1.9]], 0.13);
    h.line(line, 0.1, [-0.9, -1.8], [0.9, -1.8]);
  } }),
  // Grandfather on a stool
  (pen, { brown, look }, wear) => {
    pen.box(brown, -0.22, -0.27, 0.36, 0.06, 0.02);
    for (const x of [-0.17, 0.09]) pen.line(brown, 0.045, [x, -0.22], [x * 1.3, 0]);
    drawPerson(pen, { ...wear, hair: lerpColor(look.pale, look.ink, 0.12), style: 6, legs: 'skirt' }, { hip: [-0.04, -0.32], neck: [0, -0.64], hands: [[0.26, -0.44], [0.3, -0.52]], feet: [[0.2, 0], [0.28, 0]], face: 1, mood: 'smile' }, { held: [null, staff(brown, 0.34)] });
  },
  // A girl and her calf
  (pen, { look, cloths, line }, wear) => {
    pen.at(0.32, 0, 0.62, (p) => {
      for (const x of [-0.3, -0.16, 0.16, 0.28]) p.limb(look.pale, [[x, -0.3], [x, -0.02]], [0.06, 0.04]);
      p.blob(look.pale, [[-0.4, -0.6], [0, -0.66], [0.34, -0.66], [0.38, -0.4], [0, -0.26], [-0.38, -0.32]]);
      for (const [x, y] of [[-0.2, -0.5], [0.1, -0.46], [0.28, -0.56]]) p.disc(cloths[0], x, y, 0.08);
      p.limb(look.pale, [[0.28, -0.6], [0.44, -0.78]], [0.13, 0.1]);
      for (const s of [-1, 1]) p.limb(cloths[0], [[0.46 + s * 0.1, -0.86], [0.46 + s * 0.26, -0.86]], [0.03, 0.04]);
      p.blob(look.pale, [[0.32, -0.94], [0.6, -0.94], [0.58, -0.66], [0.46, -0.58], [0.34, -0.66]]);
      for (const s of [-1, 1]) p.disc(line, 0.46 + s * 0.07, -0.8, 0.026);
      p.disc(cloths[0], 0.46, -0.66, 0.07, 0.045);
    });
    drawPerson(pen, { ...wear, child: true, legs: 'skirt' }, { hip: [-0.2, -0.38], neck: [-0.18, -0.68], hands: [[0.1, -0.5], [0.14, -0.44]], feet: [[-0.28, 0], [-0.12, 0]], face: 1, mood: 'laugh' });
  },
  // Plays the flute to them
  (pen, { brown }, wear) => drawPerson(pen, { ...wear, hat: 'band' }, { hip: [0, -0.46], neck: [0, -0.8], hands: [[0.17, -0.82], [0.27, -0.8]], feet: [[-0.1, 0], [0.12, 0]], face: 1, mood: 'puff' }, { held: [(p) => p.line(brown, 0.035, [-0.08, -0.03], [0.24, 0.05]), null] }),
];

// scheme-mode: semantic — bg for the pasture, foregrounds for hides, cloth and birds
export const longHornCattleCrowns: PatternGenerator = {
  name: 'long-horn-cattle-crowns',
  displayName: 'Long Horn Cattle Crowns',
  description:
    'A herd with enormous horns that are put to use: egrets sit on them in rows, washing hangs from tip to tip, a boy sleeps between a pair, pots stand on a board, one is polished for the evening and the oldest cow wears the moon.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cattleSize = getParam(options, paramDefs, 'cattleSize');
    const span = getParam(options, paramDefs, 'hornSpan');
    const pasture = getParam(options, paramDefs, 'pasture');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const kit = kitOf(look);
    const { tint } = kit;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.25, 42);
    const [slideX, slideY, firstUse, firstHide, firstJob] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const grassAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.026);

    const earth = [0, 1, 2].map((i) => lerpColor(tint(34 + i * 8, night ? 24 + i * 5 : (single ? 58 : 70) + i * 5, night ? 34 : 52), bg, night ? 0.25 : 0.3));
    const herd: Herd = {
      ...kit,
      horn: single ? lerpColor(pale, ink, 0.06) : lerpColor(tint(44, 86, 46), pale, 0.45),
      hornDark: tint(24, 30, 26),
      cloths: kit.colors,
    };
    const brownish = [tint(18, 34, 48), tint(24, 46, 48), pale, tint(10, 40, 52), lerpColor(ink, pale, 0.2), tint(34, 60, 46), lerpColor(pale, ink, 0.34)];
    const hides: Hide[] = [
      { base: pale, mark: brownish[0], kind: 0 },
      { base: brownish[3], mark: pale, kind: 1 },
      { base: brownish[4], mark: pale, kind: 2 },
      { base: brownish[5], mark: brownish[0], kind: 3 },
      { base: brownish[0], mark: pale, kind: 4 },
      { base: pale, mark: brownish[4], kind: 5 },
      { base: brownish[1], mark: pale, kind: 6 },
      { base: brownish[6], mark: brownish[4], kind: 7 },
      { base: brownish[4], mark: brownish[5], kind: 8 },
    ];

    const PLACE = 2.05 * cattleSize;
    const ROW = 1.62 * cattleSize;
    const tall = 2.7 * cattleSize;
    const offX = (slideX - 0.5) * PLACE;
    const offY = 0.75 + (slideY - 0.5) * 0.5;
    pen.flat(earth[1], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (let row = Math.floor((-halfY - offY) / ROW); offY + row * ROW < halfY + tall; row++) {
      const ground = offY + row * ROW;
      const shift = offX + wrap(row, 2) * PLACE * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / PLACE) - 1, Math.ceil((halfX - shift) / PLACE) + 1];
      // A swell of the pasture, darker at its foot
      const top = ground - 0.62 * cattleSize;
      const crest = (x: number) => top + Math.sin(x * 0.9 + row * 2.1) * 0.12;
      const steps = Math.ceil(halfX / 0.5) + 1;
      pen.form(earth[wrap(row, 3)], (c) => {
        c.moveTo(-halfX - 0.6, halfY + 0.2);
        for (let i = -steps; i <= steps; i++) c.lineTo(i * 0.5, crest(i * 0.5));
        c.lineTo(halfX + 0.6, halfY + 0.2);
        c.closePath();
      }, 0.02, deep(look, earth[wrap(row, 3)], 0.3));
      for (let i = Math.floor((-halfX - offX) / 0.41); i * 0.41 + offX < halfX + 0.3; i++) {
        const [on, dx, dy, size] = rolls(grassAt(row, i), 4);
        if (on > pasture * 0.75) continue;
        const [x, y, h] = [i * 0.41 + offX + dx * 0.3, ground - 0.4 + dy * 0.75, 0.1 + size * 0.14];
        for (const k of [-1, 0, 1]) pen.limb(tint(80 + size * 40, night ? 38 : 40, 36), [[x + k * 0.03, y], [x + k * 0.07 + 0.02, y - h * (k ? 0.75 : 1)]], [0.022, 0.006], 0);
      }

      // Herders stand behind the gaps
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i), 7);
        const x = shift + (i + 0.5) * PLACE;
        if (own[0] > pasture || Math.abs(x) > halfX + 1) continue;
        const wear = wearOf(look, wearAt(row, i, 1), earth[wrap(row, 3)], kit.colors);
        if (wear.cloth === 0) wear.cloth = 1 + Math.floor(own[1] * 4);
        if (wear.legs === 'trousers') wear.legs = own[2] < 0.5 ? 'skirt' : 'shorts';
        pen.at(x, ground - 0.1, 1.12, (p) => {
          shadow(p, 0, 0, 0.26);
          JOBS[wrap(i + row * 2 + Math.floor(firstJob * JOBS.length), JOBS.length)](p, herd, wear);
        }, 0, own[3] < 0.5);
      }
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i), 7);
        const x = shift + i * PLACE + (own[4] - 0.5) * 0.12;
        if (Math.abs(x) > halfX + 1.5 * cattleSize) continue;
        const k = i * 3 + row * 4;
        const { front, dozes = false, old = false, back, use } = USES[wrap(k + Math.floor(firstUse * USES.length), USES.length)];
        const hide = old ? { base: lerpColor(pale, ink, 0.22), mark: lerpColor(pale, ink, 0.5), kind: 1 } : hides[wrap(i * 2 + row * 5 + Math.floor(firstHide * 9), 9)];
        const wear = wearOf(look, wearAt(row, i, 0), hide.base, kit.colors);
        const mirror = own[5] < 0.5;
        const way = mirror ? -1 : 1;
        const [hx, hy] = front ? HEAD_FRONT : HEAD_SIDE;
        const nod = (own[6] - 0.5) * 0.14;
        // The body moves back, so that the horns stand over the middle of the place
        pen.at(x - (front ? 0 : way * 0.42 * cattleSize), ground + 0.1, cattleSize, (p) => {
          shadow(p, -0.05, 0, front ? 0.5 : 0.74);
          cowBody(p, herd, hide, front);
          p.at(hx, hy, 1, (h) => {
            back?.(h, herd, span, wear, k);
            cowHead(h, herd, hide, span, dozes);
            use(h, herd, span, wear, k);
            // Collar with a bell
            if (front || own[6] < 0.6) {
              h.limb(kit.colors[wrap(k, kit.colors.length)], [[-0.16, 0.5], [0, 0.56], [0.16, 0.5]], [0.035, 0.035, 0.035]);
              h.ball(kit.gold, 0, 0.64, 0.06, 0.07);
            }
          }, nod);
        }, 0, mirror);
      }
    }
    ctx.restore();
  },
};
