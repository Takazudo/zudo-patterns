import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tortoiseSize', label: 'Tortoise Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'checks', label: 'Checks', min: 0.6, max: 1.6, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'race', label: 'Race', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

function drawSnail(pen: Pen, { look, line }: Kit, shell: string, skin: string) {
  pen.blob(skin, [[-0.5, -0.02], [-0.3, -0.14], [0.2, -0.14], [0.34, -0.4], [0.48, -0.46], [0.56, -0.34], [0.5, -0.02]]);
  for (const x of [0.4, 0.52]) {
    pen.line(skin, 0.035, [x, -0.4], [x + 0.06, -0.62]);
    pen.disc(line, x + 0.06, -0.63, 0.035);
  }
  pen.arc(line, 0.022, 0.48, -0.3, 0.05, 0.3, 2.4);
  pen.ball(shell, -0.04, -0.36, 0.31);
  pen.stroke(deep(look, shell, 0.5), 0.045, (c) => {
    for (let i = 0; i <= 26; i++) c.lineTo(...polar(0.25 - i * 0.0088, 0.6 - i * 0.42, -0.04, -0.36));
  });
}

/** A pen at the middle of the picture, and half of the picture's size in its units. The caller restores the context. */
function stageOf(ctx: Ctx, { width, height }: PatternOptions, look: Look, unit: number, rim = 0.026) {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

interface Track extends Kit {
  grass: string;
  road: string;
  straw: string;
  skin: string;
  dark: string;
}

// ── Shells. The dome is 1.24 wide and 0.72 high, its rim lies on y = 0. ─────────

interface Shell {
  tones: readonly [string, string, string];
  design: number;
  /** Columns and rows of checks */
  cols: number;
  rows: number;
}

/** A place on the dome: across from -1 to 1, up from 0 to 1 */
const domeAt = (across: number, up: number): Dot => {
  const [a, b] = [(across * Math.PI) / 2, (up * Math.PI) / 2];
  return [Math.sin(a) * Math.cos(b) * 0.62, -Math.sin(b) * 0.7 + Math.cos(a) * Math.cos(b) * 0.09];
};

type Cell = (paint: (tone: 0 | 1 | 2, ...corners: Dot[]) => void, i: number, j: number) => void;
/** What one check of a design holds; corners from 0 to 1 inside of the check */
const DESIGNS: readonly Cell[] = [
  // Chess
  (paint, i, j) => (i + j) % 2 && paint(1, [0, 0], [1, 0], [1, 1], [0, 1]),
  // Gingham in three tones
  (paint, i, j) => (i % 2 || j % 2) && paint(i % 2 && j % 2 ? 1 : 2, [0, 0], [1, 0], [1, 1], [0, 1]),
  // Half squares
  (paint, i, j) => ((i + j) % 2 ? paint(1, [0, 0], [1, 0], [1, 1]) : paint(2, [0, 0], [1, 0], [0, 1])),
  // Squares in squares
  (paint, i, j) => {
    paint((i + j) % 2 ? 1 : 2, [0, 0], [1, 0], [1, 1], [0, 1]);
    paint(0, [0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8]);
    paint((i + j) % 2 ? 2 : 1, [0.36, 0.36], [0.64, 0.36], [0.64, 0.64], [0.36, 0.64]);
  },
  // Diamonds
  (paint, i, j) => paint((i + j) % 2 ? 1 : 2, [0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]),
  // Bricks
  (paint, i, j) => {
    const by = j % 2 ? 0.5 : 0;
    paint((i + j) % 3 ? 1 : 2, [by + 0.05, 0.1], [by + 0.92, 0.1], [by + 0.92, 0.9], [by + 0.05, 0.9]);
  },
  // Checks with a small one inside
  (paint, i, j) => {
    if ((i + j) % 2) paint(1, [0, 0], [1, 0], [1, 1], [0, 1]);
    paint(2, [0.5, 0.22], [0.78, 0.5], [0.5, 0.78], [0.22, 0.5]);
  },
  // Plaid
  (paint, i, j) => {
    paint(1, [0.1, 0], [0.42, 0], [0.42, 1], [0.1, 1]);
    paint(2, [0, 0.55], [1, 0.55], [1, 0.8], [0, 0.8]);
    if ((i + j) % 2) paint(0, [0.7, 0], [0.8, 0], [0.8, 1], [0.7, 1]);
  },
  // Steps
  (paint, i, j) => ((i + j) % 3) && paint((i + j) % 3 === 1 ? 1 : 2, [0, 0], [1, 0], [1, 1], [0, 1]),
  // Hour glasses
  (paint, i, j) => ((i + j) % 2 ? (paint(1, [0, 0], [1, 0], [0.5, 0.5]), paint(1, [0, 1], [1, 1], [0.5, 0.5])) : (paint(2, [0, 0], [0, 1], [0.5, 0.5]), paint(2, [1, 0], [1, 1], [0.5, 0.5]))),
  // Zigzag
  (paint, _, j) => paint(j % 2 ? 1 : 2, [0, 0], [0.5, 0.55], [1, 0], [1, 0.5], [0.5, 1.05], [0, 0.5]),
  // Dog tooth
  (paint, i, j) => (i + j) % 2 && paint(1, [0, 0], [0.5, 0], [0.5, -0.5], [1, 0], [1, 1], [1.5, 1], [1, 1.5], [0.5, 1], [0, 1], [0, 0.5]),
];

function shell(pen: Pen, { look }: Track, { tones, design, cols, rows }: Shell) {
  const dome = (c: Ctx) => {
    c.moveTo(-0.62, 0);
    c.bezierCurveTo(-0.62, -0.94, 0.62, -0.94, 0.62, 0);
    c.quadraticCurveTo(0, 0.18, -0.62, 0);
  };
  pen.form(tones[0], dome);
  pen.clip(dome, () => {
    for (const tone of [0, 1, 2] as const) {
      const { ctx } = pen;
      ctx.fillStyle = tones[tone];
      ctx.beginPath();
      let any = false;
      for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) DESIGNS[design]((t, ...corners) => {
        if (t !== tone) return;
        any = true;
        corners.forEach(([u, v], n) => {
          const at = domeAt(((i + u) / cols) * 2 - 1, ((j + v) / rows) * 0.94);
          if (n === 0) ctx.moveTo(...at);
          else ctx.lineTo(...at);
        });
        ctx.closePath();
      }, i, j);
      if (any) ctx.fill();
      if (tone === 0 && design !== 3 && design !== 7) continue;
    }
    // Light from above, shade below
    pen.disc(withAlpha(look.pale, 0.22), -0.1, -0.62, 0.34, 0.12, -0.1);
    pen.stroke(withAlpha(look.ink, 0.22), 0.16, (c) => {
      c.moveTo(-0.66, 0.02);
      c.quadraticCurveTo(0, 0.2, 0.66, 0.02);
    });
  });
  pen.limb(distinct(tones[0], [tones[1], tones[2], look.pale], 60), [[-0.66, 0.0], [-0.3, 0.09], [0.3, 0.09], [0.66, 0.0]], [0.06, 0.07, 0.07, 0.06]);
}

type Legs = 'run' | 'stand' | 'in';
/** Feet on y = 0; the shell rests at y = -0.24. Returns the place of the head. */
function tortoise(pen: Pen, track: Track, kit: Shell, legs: Legs, mood: Mood, gear: number, k: number): Dot {
  const { skin, look, dark } = track;
  const far = deep(look, skin, 0.3);
  const leg = (tone: string, x: number, to: number, lift = 0) => {
    pen.limb(tone, [[x, -0.24], [to, -0.05 - lift]], [0.11, 0.095]);
    for (const dx of [-0.05, 0.01, 0.07]) pen.disc(light(look, tone, 0.6), to + dx, -0.0 - lift, 0.022);
  };
  if (legs !== 'in') {
    const run = legs === 'run';
    leg(far, -0.3, run ? -0.16 : -0.28);
    leg(far, 0.36, run ? 0.24 : 0.34);
    pen.limb(skin, [[-0.58, -0.24], [-0.76, -0.16]], [0.06, 0.012]);
    leg(skin, -0.42, run ? -0.62 : -0.44, run ? 0.05 : 0);
    leg(skin, 0.46, run ? 0.68 : 0.46, run ? 0.07 : 0);
  }
  const head: Dot = legs === 'in' ? [0.68, -0.26] : [0.86, -0.52];
  if (legs !== 'in') pen.limb(skin, [[0.46, -0.3], [0.68, -0.36], head], [0.12, 0.1, 0.1]);
  const face = () => pen.at(...head, 0.17, (h) => {
    h.blob(skin, [[-0.9, 0.1], [-0.7, -0.75], [0.1, -0.95], [0.9, -0.5], [1.12, 0.15], [0.7, 0.62], [-0.2, 0.7]]);
    if (mood === 'shut' || mood === 'sleep' || mood === 'laugh') h.arc(dark, 0.13, 0.36, mood === 'sleep' ? -0.28 : -0.12, 0.2, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else {
      h.disc(light(look, skin, 0.75), 0.36, -0.2, 0.24, 0.27);
      h.disc(dark, 0.42, -0.18, 0.13, 0.16);
    }
    h.disc(withAlpha(near(look, 8, 0.6), 0.6), 0.1, 0.24, 0.17, 0.12);
    if (mood === 'open') h.disc(dark, 0.8, 0.3, 0.13, 0.16);
    else h.arc(dark, 0.11, 0.66, -0.05, 0.42, 0.4, 1.7);
    // Helmet with goggles, band, or cap
    const tone = distinct(skin, [colorAt(track, k + 1), colorAt(track, k + 2), look.pale], 80);
    if (gear === 1) {
      h.form(tone, (c) => {
        c.moveTo(-0.92, -0.1);
        c.bezierCurveTo(-1, -1.4, 0.7, -1.5, 0.86, -0.56);
        c.quadraticCurveTo(0, -0.5, -0.92, -0.1);
      });
      h.line(light(look, tone, 0.7), 0.16, [-0.4, -1.02], [0.1, -1.1]);
    } else if (gear === 2) h.limb(tone, [[-0.84, -0.4], [0, -0.78], [0.84, -0.6]], [0.15, 0.15, 0.13]);
    else if (gear === 3) {
      h.form(tone, (c) => {
        c.moveTo(-0.84, -0.42);
        c.bezierCurveTo(-0.8, -1.4, 0.5, -1.5, 0.66, -0.7);
        c.lineTo(1.3, -0.6);
        c.quadraticCurveTo(0.6, -0.42, -0.84, -0.42);
      });
    }
  }, 0, false, 0.13);
  if (legs === 'in') face();
  pen.at(0, -0.24, 1, (p) => shell(p, track, kit));
  if (legs !== 'in') face();
  return head;
}

/** A small checked flag on a pole that stands on y = 0 */
function flag(pen: Pen, { look, dark, brown }: Track, h: number, other: string, wave = 1) {
  pen.line(brown, 0.035, [0, 0], [0, -h]);
  const at = (i: number, j: number): Dot => [i * 0.09, -h + 0.02 + j * 0.085 + Math.sin(i * 1.1) * 0.03 * wave];
  pen.form(look.pale, (c) => {
    for (let i = 0; i <= 5; i++) c.lineTo(...at(i, 0));
    for (let i = 5; i >= 0; i--) c.lineTo(...at(i, 4));
    c.closePath();
  });
  for (let i = 0; i < 5; i++) for (let j = 0; j < 4; j++) if ((i + j) % 2) pen.facet(distinct(look.pale, [other, dark], 90), at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1));
}

// ── The race. The pen stands on the road, all go to the right. ─────────

interface Turn {
  kit: Shell;
  wear: Wear;
  other: Wear;
  k: number;
}
type Racer = (pen: Pen, track: Track, turn: Turn) => void;

/** Lines of great speed */
const rush = (pen: Pen, { look }: Track, x: number) => {
  for (const [y, w] of [[-0.62, 0.22], [-0.42, 0.34], [-0.2, 0.24]]) pen.line(look.pale, 0.032, [x, y], [x - w, y]);
};

const RACERS: readonly Racer[] = [
  // At full speed
  (pen, track, { kit, k }) => {
    rush(pen, track, -0.84);
    tortoise(pen, track, kit, 'run', 'smile', 1, k);
  },
  // Has a sail
  (pen, track, { kit, k }) => {
    const { look, brown } = track;
    pen.limb(brown, [[-0.04, -0.86], [-0.04, -1.86]], [0.035, 0.022]);
    const sail = (c: Ctx) => {
      c.moveTo(0.02, -1.8);
      c.bezierCurveTo(0.5, -1.6, 0.72, -1.24, 0.6, -1.02);
      c.quadraticCurveTo(0.3, -0.94, 0.02, -1.0);
      c.closePath();
    };
    pen.form(look.pale, sail);
    pen.clip(sail, () => {
      for (let i = 0; i < 4; i++) pen.facet(colorAt(track, k + 1), [0, -1.78 + i * 0.22], [0.8, -1.7 + i * 0.22], [0.8, -1.59 + i * 0.22], [0, -1.67 + i * 0.22]);
    });
    pen.poly(colorAt(track, k + 2), [[-0.04, -1.84], [-0.28, -1.78], [-0.04, -1.7]]);
    tortoise(pen, track, kit, 'run', 'laugh', 2, k);
  },
  // The pit stop has taken a day so far
  (pen, track, { kit, wear, other, k }) => {
    const { look, coal, red, gold, brown } = track;
    pen.box(coal, -0.3, -0.2, 0.6, 0.08, 0.02);
    pen.poly(red, [[-0.1, -0.12], [0.1, -0.12], [0.18, 0], [-0.18, 0]]);
    pen.at(0, -0.17, 1, (p) => tortoise(p, track, kit, 'stand', 'shut', 3, k));
    const dress = (w: Wear, tone: string): Wear => ({ ...w, top: distinct(w.skin, [tone, look.pale], 80), low: tone, cloth: 3, trim: look.pale, legs: 'trousers', sleeve: 1, hat: 'cap', hatColor: tone });
    // One polishes, one has fallen asleep on a bale
    drawPerson(pen, dress(wear, colorAt(track, k + 1)), { hip: [-0.86, -0.34], neck: [-0.72, -0.62], hands: [[-0.5, -0.66], [-0.46, -0.74]], feet: [[-0.98, 0], [-0.72, 0]], legs: [-1, -1], face: 1, mood: 'puff' }, { held: [null, (p) => p.blob(look.pale, [[-0.06, -0.06], [0.05, -0.05], [0.07, 0.05], [-0.04, 0.07]], 0.016)] });
    pen.box(track.straw, 0.98, -0.3, 0.44, 0.3, 0.03);
    for (const y of [-0.22, -0.13, -0.05]) pen.line(deep(look, track.straw, 0.3), 0.016, [1.02, y], [1.38, y]);
    drawPerson(pen, dress(other, colorAt(track, k + 1)), { hip: [1.2, -0.36], neck: [1.24, -0.66], hands: [[1.06, -0.42], [1.06, -0.4]], feet: [[0.96, 0], [1.04, 0.01]], legs: [1, 1], face: -1, nod: -0.25, mood: 'sleep' });
    // Oil, and a boot that nobody needs
    pen.poly(gold, [[-0.36, 0.06], [-0.14, 0.06], [-0.18, -0.12], [-0.32, -0.12]]);
    pen.line(gold, 0.028, [-0.18, -0.06], [-0.04, -0.14]);
    pen.box(brown, 0.36, -0.06, 0.14, 0.12, 0.03);
  },
  // On its back, and it likes it
  (pen, track, { kit, k }) => {
    const { look, skin, dark, red } = track;
    pen.ball(deep(look, skin, 0.1), 0, -0.6, 0.5, 0.12);
    pen.at(0, -0.62, 1, (p) => shell(p, track, kit), Math.PI + 0.06);
    pen.ball(lerpColor(track.gold, look.pale, 0.4), 0, -0.64, 0.5, 0.13);
    for (const [x, to, y] of [[-0.36, -0.5, -0.96], [-0.18, -0.12, -0.98], [0.2, 0.14, -1.0], [0.36, 0.58, -0.92]]) pen.limb(skin, [[x, -0.66], [to, y]], [0.1, 0.085]);
    pen.limb(skin, [[0.44, -0.6], [0.72, -0.56]], [0.11, 0.1]);
    pen.at(0.86, -0.56, 0.17, (h) => {
      h.ball(skin, 0, 0, 0.98, 0.82);
      h.arc(dark, 0.12, 0.3, -0.05, 0.5, 0.5, 2.2);
      // Sun glasses with coloured glass
      h.line(red, 0.14, [-0.6, -0.42], [0.86, -0.34]);
      for (const x of [0.02, 0.56]) h.ball(red, x, -0.24, 0.27, 0.22);
    }, -0.5, false, 0.13);
    // A drink with a straw stands within reach
    pen.poly(colorAt(track, k + 1), [[0.94, -0.26], [1.14, -0.26], [1.1, 0], [0.98, 0]]);
    pen.line(look.pale, 0.03, [1.04, -0.24], [1.0, -0.48]);
  },
  // The snail in the lead is looked at closely
  (pen, track, { wear, k }) => {
    const { look, gold, coal, tint, red } = track;
    pen.at(0.42, 0, 1.2, (p) => {
      p.at(-0.04, -0.36, 1, (q) => {
        q.poly(red, [[-0.24, -0.12], [-0.66, -0.2], [-0.66, 0.1], [-0.24, 0.06]]);
        for (const [x, y, r] of [[-0.78, -0.05, 0.1], [-0.92, -0.12, 0.075], [-0.94, 0.04, 0.06]]) q.ball(look.pale, x, y, r, undefined, 0, 0.02);
      });
      drawSnail(p, track, colorAt(track, k), tint(40, 74, 36));
    });
    drawPerson(pen, { ...wear, hat: 'cap', legs: 'trousers', sleeve: 1 }, { hip: [-0.62, -0.42], neck: [-0.4, -0.66], hands: [[-0.5, -0.36], [-0.12, -0.62]], feet: [[-0.72, 0], [-0.46, 0]], legs: [-1, -1], face: 1, nod: 0.1, mood: 'open' }, { held: [null, (p) => {
      p.line(coal, 0.04, [-0.02, 0.04], [0.06, -0.04]);
      p.ball(withAlpha(look.pale, 0.55), 0.15, -0.12, 0.13, undefined, 0, 0);
      p.stroke(gold, 0.035, (c) => c.arc(0.15, -0.12, 0.13, 0, TAU));
    }] });
  },
  // A small jockey with a carrot on a rod
  (pen, track, { kit, wear, k }) => {
    const { brown, green, tint } = track;
    const head = tortoise(pen, track, kit, 'run', 'smile', 0, k);
    pen.at(-0.06, -0.86, 0.86, (p) => drawPerson(p, { ...wear, child: true, hat: 'helmet', legs: 'shorts' }, { hip: [0, -0.06], neck: [0.02, -0.36], hands: [[0.22, -0.34], [0.26, -0.3]], feet: [[0.24, 0.2], [0.2, 0.24]], legs: [-1, -1], face: 1, mood: 'laugh' }));
    const tip: Dot = [head[0] + 0.42, -1.36];
    pen.line(brown, 0.028, [0.12, -1.12], tip);
    pen.line(track.dark, 0.014, tip, [tip[0], -0.76]);
    pen.limb(tint(22, 56, 70), [[tip[0], -0.76], [tip[0] + 0.01, -0.5]], [0.055, 0.012]);
    for (const dx of [-0.05, 0, 0.05]) pen.limb(green, [[tip[0], -0.78], [tip[0] + dx, -0.88]], [0.018, 0.01]);
  },
  // Asleep in its house in the middle of the road
  (pen, track, { kit, k }) => {
    const { look } = track;
    pen.at(0, 0.18, 1, (p) => tortoise(p, track, kit, 'in', 'sleep', 0, k));
    for (const [x, y, r] of [[0.92, -0.42, 0.045], [1.04, -0.58, 0.065], [1.2, -0.78, 0.09]]) pen.ball(look.pale, x, y, r, undefined, 0, 0.018);
    pen.at(-0.14, -0.74, 0.36, (p) => drawBird(p, colorAt(track, k + 1), look.ink, track.gold));
  },
  // Brakes in time
  (pen, track, { kit, k }) => {
    const { look, dark } = track;
    const canopy = (c: Ctx) => {
      c.moveTo(-1.0, -0.98);
      c.bezierCurveTo(-1.62, -0.98, -1.62, -0.12, -1.0, -0.12);
      c.quadraticCurveTo(-1.16, -0.55, -1.0, -0.98);
    };
    for (const y of [-0.96, -0.72, -0.36, -0.14]) pen.line(dark, 0.016, [-0.6, -0.34], [-1.05, y]);
    pen.form(look.pale, canopy);
    pen.clip(canopy, () => {
      for (const [a, b] of [[-1.1, -0.82], [-0.6, -0.42], [-0.24, 0.02]]) pen.facet(colorAt(track, k + 2), [-0.9, a], [-1.7, a - 0.06], [-1.7, b], [-0.9, b]);
    });
    tortoise(pen, track, kit, 'stand', 'open', 1, k);
  },
  // Goes on holiday
  (pen, track, { kit, k }) => {
    const { brown, gold, look, red } = track;
    tortoise(pen, track, kit, 'run', 'shut', 3, k);
    pen.at(-0.02, -0.92, 1, (p) => {
      p.box(brown, -0.32, -0.24, 0.5, 0.26, 0.03);
      for (const x of [-0.22, 0.06]) p.flat(gold, x, -0.23, 0.05, 0.24);
      p.box(colorAt(track, k + 1), -0.24, -0.42, 0.36, 0.18, 0.03);
      p.limb(red, [[-0.24, -0.47], [0.14, -0.47]], [0.055, 0.055]);
      p.line(look.pale, 0.02, [-0.18, -0.47], [0.1, -0.47]);
    });
  },
];

/** The man with the flag has waited for a long time */
function finish(pen: Pen, track: Track, { wear, k }: Turn) {
  const { look, gold, brown, coal, red } = track;
  const tent = colorAt(track, k);
  // Tent in bright cloth
  pen.poly(tent, [[0.2, 0], [0.72, -0.92], [1.24, 0]]);
  for (const x of [0.36, 0.9]) pen.facet(light(look, tent, 0.45), [0.72, -0.9], [x, 0], [x + 0.18, 0]);
  pen.poly(coal, [[0.56, 0], [0.72, -0.56], [0.88, 0]]);
  pen.line(brown, 0.03, [0.72, -0.9], [0.72, -1.0]);
  // Pot over a small fire
  pen.limb(gold, [[-0.72, 0], [-0.72, -0.14]], [0.07, 0.01]);
  for (const s of [-1, 1]) pen.line(brown, 0.045, [-0.72 - s * 0.12, 0.01], [-0.72 + s * 0.12, -0.03]);
  for (const s of [-1, 1]) pen.line(brown, 0.028, [-0.72 + s * 0.22, 0.02], [-0.72 - s * 0.02, -0.54]);
  pen.line(coal, 0.016, [-0.72, -0.52], [-0.72, -0.32]);
  pen.form(coal, (c) => {
    c.moveTo(-0.86, -0.32);
    c.bezierCurveTo(-0.86, -0.1, -0.58, -0.1, -0.58, -0.32);
    c.closePath();
  });
  pen.at(-0.16, 0, 1, (p) => {
    const grey = lerpColor(look.pale, look.ink, 0.1);
    drawPerson(p, { ...wear, top: distinct(wear.skin, [look.pale, coal], 80), trim: coal, low: coal, cloth: 1, legs: 'trousers', style: 0, hair: grey, sleeve: 1, hat: 'cap', hatColor: red }, { hip: [0, -0.46], neck: [0, -0.79], hands: [[-0.2, -0.52], [0.2, -0.92]], feet: [[-0.1, 0], [0.1, 0]], face: 0, mood: 'sleep' }, { held: [null, (q) => q.at(0, 0.24, 1, (f) => flag(f, track, 0.84, coal))] });
    // The beard reaches the knees
    p.form(grey, (c) => {
      c.moveTo(-0.1, -0.86);
      c.bezierCurveTo(-0.14, -0.6, -0.1, -0.4, 0.01, -0.2);
      c.bezierCurveTo(0.1, -0.4, 0.14, -0.6, 0.1, -0.86);
      c.quadraticCurveTo(0, -0.78, -0.1, -0.86);
    }, 0.02);
    for (const x of [-0.04, 0.0, 0.045]) p.curve(deep(look, grey, 0.35), 0.012, [[x, -0.76], [x * 1.1 + 0.01, -0.56], [x * 0.5, -0.36]]);
  });
}

// scheme-mode: semantic — bg for the meadow, foregrounds for shells, flags and people
export const racingFlagTortoises: PatternGenerator = {
  name: 'racing-flag-tortoises',
  displayName: 'Racing Flag Tortoises',
  description:
    'The slow grand prix: tortoises with checked shells crawl along a winding track, a pit stop takes a day, one has a sail, one lies on its back and enjoys it, the snail in the lead is suspected and the man with the flag has a tent and a beard.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tortoiseSize = getParam(options, paramDefs, 'tortoiseSize');
    const checks = getParam(options, paramDefs, 'checks');
    const race = getParam(options, paramDefs, 'race');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const kit = kitOf(look);
    const { tint, colors } = kit;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.2, 34);
    const [slideX, slideY, firstRacer, firstDesign, firstTone] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const smallAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.026);

    const track: Track = {
      ...kit,
      grass: single ? lerpColor(ink, pale, night ? 0.12 : 0.7) : lerpColor(tint(112, night ? 24 : 68, 38), bg, night ? 0.25 : 0.16),
      road: single ? lerpColor(ink, pale, night ? 0.34 : 0.9) : lerpColor(tint(34, night ? 36 : 80, 34), bg, night ? 0.1 : 0.2),
      straw: tint(44, night ? 56 : 66, 54),
      skin: single ? lerpColor(ink, pale, night ? 0.66 : 0.5) : tint(86, night ? 52 : 50, 34),
      dark: ink,
    };
    const { grass, road, straw } = track;
    const PLACE = 2.24 * tortoiseSize;
    const ROW = 1.86 * tortoiseSize;
    const WIDE = 0.24;
    const offX = (slideX - 0.5) * PLACE;
    const offY = 0.5 + (slideY - 0.5) * 0.8;
    pen.flat(grass, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (let row = Math.floor((-halfY - offY) / ROW) - 1; offY + row * ROW - 2.1 * tortoiseSize < halfY + 0.3; row++) {
      const shift = offX + wrap(row, 2) * PLACE * 0.5;
      const way = wrap(row, 2) ? -1 : 1;
      const road0 = (x: number) => offY + row * ROW + Math.sin((x / tortoiseSize) * 0.72 + row * 2.4) * 0.17 * tortoiseSize;
      const [from, to] = [Math.floor((-halfX - shift) / PLACE) - 1, Math.ceil((halfX - shift) / PLACE) + 1];
      // Mown stripes and tufts behind the track
      for (let i = Math.floor((-halfX - shift) / 0.5) - 1; i * 0.5 + shift < halfX + 0.5; i++) {
        const [a, b, c] = rolls(smallAt(row, i, 1), 3);
        const [x, y] = [shift + (i + a) * 0.5, road0(shift + i * 0.5) - 0.5 - b * 0.7];
        for (const k of [-1, 0, 1]) pen.limb(deep(look, grass, night ? -0.0 + 0.3 : 0.26), [[x + k * 0.03, y], [x + k * 0.06, y - 0.09 - c * 0.05]], [0.018, 0.005], 0);
      }
      // Spectators, straw and flags stand behind the kerb
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i, 1), 6);
        const x = shift + (i + 0.5) * PLACE + (own[0] - 0.5) * 0.2;
        if (Math.abs(x) > halfX + 1.2) continue;
        const y = road0(x) - WIDE - 0.14;
        if (own[1] < 0.24) pen.at(x - 0.4, y, 1, (p) => flag(p, track, 1.06, colorAt(track, i + row)));
        else for (const [dx, up] of [[-0.42, 0], [0.1, 0], [-0.16, 0.24]]) {
          if (up && own[1] < 0.6) continue;
          pen.at(x + dx, y - up, 1, (p) => {
            p.box(straw, -0.24, -0.24, 0.48, 0.24, 0.04);
            for (const [lx, ly] of [[-0.16, -0.17], [0.02, -0.11], [-0.1, -0.05], [0.08, -0.19]]) p.line(deep(look, straw, 0.28), 0.018, [lx, ly], [lx + 0.12, ly + 0.01]);
            for (const lx of [-0.12, 0.12]) p.line(deep(look, straw, 0.5), 0.014, [lx, -0.24], [lx, 0]);
          });
        }
        if (own[2] > race) continue;
        const wear = wearOf(look, wearAt(row, i, 2), grass, colors);
        const seat = own[1] >= 0.24;
        pen.at(x + 0.36, y + 0.02, 1, (p) => {
          const cheer = own[3] < 0.5;
          drawPerson(p, { ...wear, hat: own[4] < 0.3 ? 'straw' : own[4] < 0.5 ? 'cap' : 'none' }, { hip: [0, -0.45], neck: [0, -0.77], hands: cheer ? [[-0.22, -1.1], [0.2, -1.12]] : [[-0.16, -0.5], [0.22, -1.04]], feet: [[-0.1, 0], [0.1, 0]], face: own[5] < 0.4 ? 0 : 1, mood: cheer ? 'laugh' : 'smile' }, { held: [null, cheer ? null : (q) => q.at(0, 0.12, 0.6, (f) => flag(f, track, 0.6, colorAt(track, i)))] });
        });
        if (seat && own[4] > 0.5) pen.at(x - 0.4, y - 0.24, 1, (p) => drawPerson(p, { ...wearOf(look, wearAt(row, i, 3), grass, colors), child: own[5] < 0.5 }, { hip: [0, -0.06], neck: [0, -0.36], hands: [[-0.14, -0.16], [0.13, -0.16]], feet: [[-0.09, 0.2], [0.1, 0.2]], face: 0, mood: own[3] < 0.5 ? 'sleep' : 'smile' }));
      }
      // The track with its checked borders
      const x0 = Math.floor((-halfX - 0.4) / 0.3) * 0.3;
      const check = 0.13;
      const steps = Math.ceil((halfX * 2 + 1.1) / 0.3);
      const side = (by: number) => Array.from({ length: steps + 1 }, (_, i): Dot => [x0 + i * 0.3, road0(x0 + i * 0.3) + by]);
      pen.poly(road, [...side(-WIDE), ...side(WIDE).reverse()]);
      const paint = distinct(road, [colorAt(track, row + Math.floor(firstTone * 5)), ink], 110);
      for (const edge of [-WIDE - 0.13, WIDE - 0.05]) {
        pen.poly(pale, [...side(edge), ...side(edge + 0.18).reverse()]);
        ctx.fillStyle = distinct(pale, [paint, ink], 110);
        ctx.beginPath();
        const first = Math.floor((x0 - offX) / check);
        for (let i = first; i * check + offX < halfX + 0.2; i++) {
          const x = i * check + offX;
          const half = wrap(i, 2) * 0.09;
          const [a, b] = [road0(x) + edge + half, road0(x + check) + edge + half];
          ctx.moveTo(x, a);
          ctx.lineTo(x + check, b);
          ctx.lineTo(x + check, b + 0.09);
          ctx.lineTo(x, a + 0.09);
        }
        ctx.fill();
      }
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i), 5);
        const x = shift + i * PLACE + (own[0] - 0.5) * 0.14;
        if (Math.abs(x) > halfX + 1.9 * tortoiseSize) continue;
        const k = i * 3 + row * 2;
        const tone = i * 2 + row * 3 + Math.floor(firstTone * 7);
        const first = distinct(track.skin, [toned(look, colorAt(track, tone), 0.56), colorAt(track, tone + 1), pale], 60);
        const second = distinct(first, [i % 2 ? pale : ink, colorAt(track, tone + 2), pale, ink], 130);
        const turn: Turn = {
          kit: {
            tones: [first, second, distinct(second, [colorAt(track, tone + 3), colorAt(track, tone + 4), lerpColor(first, second, 0.5)].filter((color) => color !== first), 70)],
            design: wrap(i * 5 + row * 7 + Math.floor(firstDesign * DESIGNS.length), DESIGNS.length),
            cols: Math.max(4, Math.round(8 * checks)),
            rows: Math.max(2, Math.round(4 * checks)),
          },
          wear: wearOf(look, wearAt(row, i, 0), road, colors),
          other: wearOf(look, wearAt(row, i, 1), road, colors),
          k,
        };
        const slope = Math.atan((road0(x + 0.2) - road0(x - 0.2)) / 0.4);
        const which = wrap(k + Math.floor(firstRacer * (RACERS.length + 1)), RACERS.length + 1);
        pen.at(x, road0(x) + 0.04, tortoiseSize, (p) => {
          shadow(p, 0, 0.02, 0.72);
          if (which === RACERS.length) finish(p, track, turn);
          else RACERS[own[1] > race && (which === 2 || which === 4) ? 0 : which](p, track, turn);
        }, slope, way < 0);
      }
    }
    ctx.restore();
  },
};
