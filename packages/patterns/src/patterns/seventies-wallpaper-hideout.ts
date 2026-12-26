import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'motifSize', label: 'Motif Size', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'hideouts', label: 'Hideouts', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'furniture', label: 'Furniture', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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
const posed = (base: Pose, change: Partial<Pose>): Pose => ({ ...base, ...change });

/** A person with the feet at (x, y) */
const person = (pen: Pen, wear: Wear, x: number, y: number, size: number, pose: Pose, extra: Extras = {}, mirror = false) =>
  pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), 0, mirror);

/** Sits and looks at us */
function drawCat(pen: Pen, { look, tint }: Kit, fur: string, mark: string) {
  pen.limb(fur, [[0.2, -0.08], [0.5, -0.1], [0.52, -0.4]], [0.07, 0.07, 0.05]);
  pen.blob(fur, [[-0.28, 0], [-0.26, -0.36], [-0.12, -0.62], [0.12, -0.62], [0.26, -0.36], [0.28, 0]]);
  for (const s of [-1, 1]) pen.poly(fur, [[s * 0.28, -0.8], [s * 0.26, -1.12], [s * 0.05, -0.96]]);
  pen.ball(fur, 0, -0.76, 0.3, 0.25);
  for (const x of [-0.08, 0, 0.08]) pen.line(mark, 0.035, [x, -0.98], [x * 0.8, -0.88]);
  const eye = distinct(fur, [look.ink, look.pale], 90);
  for (const s of [-1, 1]) {
    pen.disc(eye, s * 0.12, -0.78, 0.03, 0.045);
    pen.arc(eye, 0.022, s * 0.045, -0.69, 0.045, 0.1, Math.PI - 0.1);
  }
  pen.disc(tint(350, 62), 0, -0.71, 0.03, 0.022);
  pen.line(deep(look, fur, 0.35), 0.022, [0, -0.02], [0, -0.22]);
}

// ── A long body along a line ─────────

/** Gives places on a band: t runs from 0 to 1 along it, v from -1 on one side to 1 on the other */
interface Band {
  at: (t: number, v: number) => Dot;
  /** Length of the middle line */
  long: number;
  outline: (c: Ctx, inner?: number, outer?: number) => void;
}

function bandOf(points: readonly Dot[], widths: readonly number[], steps = 9): Band {
  const spots = sampleLimb(points, widths, steps);
  const last = spots.length - 1;
  const lengths = [0];
  for (let i = 1; i <= last; i++) lengths.push(lengths[i - 1] + Math.hypot(spots[i][0] - spots[i - 1][0], spots[i][1] - spots[i - 1][1]));
  const long = lengths[last];
  const side = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    const far = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [-(b[1] - a[1]) / far, (b[0] - a[0]) / far] as const;
  });
  const edge = (i: number, v: number): Dot => [spots[i][0] + side[i][0] * spots[i][2] * v, spots[i][1] + side[i][1] * spots[i][2] * v];
  return {
    long,
    at: (t, v) => {
      const goal = Math.max(0, Math.min(1, t)) * long;
      let i = 0;
      while (i < last - 1 && lengths[i + 1] < goal) i++;
      return between(edge(i, v), edge(i + 1, v), (goal - lengths[i]) / (lengths[i + 1] - lengths[i] || 1));
    },
    outline: (c, inner = -1, outer = 1) => {
      for (let i = 0; i <= last; i++) c.lineTo(...edge(i, inner));
      for (let i = last; i >= 0; i--) c.lineTo(...edge(i, outer));
      c.closePath();
    },
  };
}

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

// ── The loud wallpaper. A motif stands in a field that is one unit wide and high. ─────────

/** Ground, then three colours from the outside to the inside */
type Inks = readonly [string, string, string, string];

const round = (c: Ctx, x: number, y: number, w: number, h: number, r: number) => c.roundRect(x - w / 2, y - h / 2, w, h, r);

const MOTIFS: readonly { shift: number; draw: (pen: Pen, inks: Inks, i: number, row: number) => void }[] = [
  { // Rings in rings
    shift: 0.5,
    draw: (pen, [, a, b, c], i) => {
      for (const [r, color] of [[0.48, a], [0.37, b], [0.25, c], [0.13, i % 2 ? a : b]] as const) pen.disc(color, 0, 0, r);
    },
  },
  { // Drops, up and down
    shift: 0.5,
    draw: (pen, [, a, b, c], i) => {
      const s = wrap(i, 2) ? -1 : 1;
      for (const [k, color] of [[1, a], [0.72, b], [0.44, c]] as const) pen.form(color, (q) => {
        const y = 0.13 * s * (1 - k);
        q.moveTo(0, y - 0.52 * k * s);
        q.bezierCurveTo(0.12 * k, y - 0.3 * k * s, 0.42 * k, y - 0.1 * k * s, 0.42 * k, y + 0.14 * k * s);
        q.bezierCurveTo(0.42 * k, y + 0.62 * k * s, -0.42 * k, y + 0.62 * k * s, -0.42 * k, y + 0.14 * k * s);
        q.bezierCurveTo(-0.42 * k, y - 0.1 * k * s, -0.12 * k, y - 0.3 * k * s, 0, y - 0.52 * k * s);
      });
    },
  },
  { // Fat flowers
    shift: 0.5,
    draw: (pen, [, a, b, c]) => {
      for (const [far, r, color] of [[0.29, 0.19, a], [0.27, 0.115, b]] as const) for (let k = 0; k < 6; k++) pen.disc(color, ...polar(far, k * 1.0472), r);
      pen.disc(a, 0, 0, 0.17);
      pen.disc(c, 0, 0, 0.13);
      pen.disc(b, 0, 0, 0.055);
    },
  },
  { // Arches on arches
    shift: 0,
    draw: (pen, [ground, a, b, c], i, row) => {
      const s = wrap(i + row, 2) ? -1 : 1;
      for (const [k, color] of [[0.96, a], [0.7, b], [0.44, c], [0.18, ground]] as const) pen.form(color, (q) => {
        q.moveTo(-0.5 * k, 0.506 * s);
        q.lineTo(-0.5 * k, 0);
        q.bezierCurveTo(-0.5 * k, -0.64 * k * s, 0.5 * k, -0.64 * k * s, 0.5 * k, 0);
        q.lineTo(0.5 * k, 0.506 * s);
        q.closePath();
      });
    },
  },
  { // Soft squares
    shift: 0,
    draw: (pen, [, a, b, c], i, row) => {
      const turn = wrap(i + row, 2);
      for (const [w, color] of [[0.94, turn ? a : b], [0.68, turn ? b : c], [0.42, turn ? c : a]] as const) pen.form(color, (q) => round(q, 0, 0, w, w, w * 0.36));
      pen.disc(turn ? a : b, 0, 0, 0.1);
    },
  },
  { // Chains of ovals
    shift: 0.5,
    draw: (pen, [, a, b, c]) => {
      pen.form(a, (q) => {
        q.moveTo(-0.08, -0.506);
        q.bezierCurveTo(-0.08, -0.26, -0.46, -0.3, -0.46, 0);
        q.bezierCurveTo(-0.46, 0.3, -0.08, 0.26, -0.08, 0.506);
        q.lineTo(0.08, 0.506);
        q.bezierCurveTo(0.08, 0.26, 0.46, 0.3, 0.46, 0);
        q.bezierCurveTo(0.46, -0.3, 0.08, -0.26, 0.08, -0.506);
        q.closePath();
      });
      pen.disc(b, 0, 0, 0.32, 0.23);
      pen.disc(c, 0, 0, 0.2, 0.13);
    },
  },
];

/** One room and the paper on its wall */
interface Room {
  pen: Pen;
  stage: Stage;
  inks: Inks;
  plan: number;
  /** Side of a field of the pattern */
  field: number;
  /** The place on the wall from which the paper is hung */
  hang: Dot;
  /** Where the furniture stands */
  x: number;
  y: number;
  n: number;
  shows: (k: number) => boolean;
  stands: (k: number) => boolean;
}

/** The paper where it can be seen in this box, always in the same place of the picture */
function paper({ pen, inks, plan, field, hang: [x, y] }: Room, left: number, top: number, right: number, bottom: number) {
  const { shift, draw } = MOTIFS[plan];
  pen.flat(inks[0], left, top, right - left, bottom - top);
  const half = field / 2;
  for (let row = Math.floor((top - y) / field - 0.5); row * field + y - half < bottom; row++) {
    const slide = x + (wrap(row, 2) ? shift : 0) * field;
    for (let i = Math.floor((left - slide) / field - 0.5); i * field + slide - half < right; i++) pen.at(i * field + slide, row * field + y, field, (p) => draw(p, inks, wrap(i, 2), row), 0, false, 0);
  }
}

/** Something that wears the same paper: only its edge gives it away */
function papered(room: Room, points: readonly Dot[], shade = 0.05) {
  const { pen, stage: { look } } = room;
  const xs = points.map(([a]) => a);
  const ys = points.map(([, b]) => b);
  const box = [Math.min(...xs) - 0.12, Math.min(...ys) - 0.12, Math.max(...xs) + 0.12, Math.max(...ys) + 0.12] as const;
  pen.clip((c) => traceSmooth(c, points), () => {
    paper(room, ...box);
    pen.flat(withAlpha(look.ink, shade), box[0], box[1], box[2] - box[0], box[3] - box[1]);
  });
  pen.stroke(look.ink, 0.034, (c) => traceSmooth(c, points));
}

/** The same for arms and legs */
function sleeves(room: Room, limbs: readonly (readonly [points: readonly Dot[], widths: readonly number[]])[], shade = 0.05) {
  const { pen, stage: { look } } = room;
  for (const [points, widths] of limbs) pen.limb(look.ink, points, widths.map((w) => w + 0.024), 0);
  for (const [points, widths] of limbs) {
    const wide = Math.max(...widths);
    const xs = points.map(([a]) => a);
    const ys = points.map(([, b]) => b);
    const box = [Math.min(...xs) - wide, Math.min(...ys) - wide, Math.max(...xs) + wide, Math.max(...ys) + wide] as const;
    pen.clip((c) => {
      bandOf(points, widths).outline(c);
      for (const k of [0, points.length - 1]) {
        c.moveTo(points[k][0] + widths[k], points[k][1]);
        c.arc(points[k][0], points[k][1], widths[k], 0, TAU);
      }
    }, () => {
      paper(room, ...box);
      pen.flat(withAlpha(look.ink, shade), box[0], box[1], box[2] - box[0], box[3] - box[1]);
    });
  }
}

interface Hidden {
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  hip?: Dot;
  neck?: Dot;
  mood?: Mood;
  face?: number;
  skirt?: boolean;
  nod?: number;
}

/** A person of the height of one, in a shirt and trousers of the wallpaper. (x, y) is the place of the feet. */
function hider(room: Room, x: number, y: number, size: number, pose: Hidden, n: number, change: Partial<Wear> = {}) {
  const { pen, stage } = room;
  const wear = { ...stage.wearAt(room.n * 7 + n, room.inks[0]), ...change };
  const shoe = distinct(room.inks[0], [stage.at(room.n + n), pen.look.pale, pen.look.ink], 100);
  const { hip = [0, -0.46], neck = [0, -0.8], hands, feet } = pose;
  const at = ([a, b]: Dot): Dot => [x + a * size, y + b * size];
  const w = (list: readonly number[]) => list.map((v) => v * size);
  const joint = (from: Dot, to: Dot, bend: number, upper = 0.2, lower = 0.2) => elbow(from, to, upper, lower, bend);
  for (const [k, foot] of feet.entries()) {
    const side = k ? 1 : -1;
    pen.at(...at(foot), size, (p) => {
      p.blob(shoe, [[-side * 0.04, -0.07], [side * 0.05, -0.07], [side * 0.15, -0.015], [side * 0.12, 0.025], [-side * 0.05, 0.02]]);
    });
  }
  const leg = (k: number): readonly [Dot[], number[]] => {
    const side = k ? 1 : -1;
    const from: Dot = [hip[0] + side * 0.055, hip[1]];
    const to: Dot = [feet[k][0], feet[k][1] - 0.06];
    return [[from, joint(from, to, -side, 0.215, 0.215), to].map(at), w([0.075, 0.062, 0.07])];
  };
  const arm = (k: number): readonly [Dot[], number[]] => {
    const side = k ? 1 : -1;
    const from: Dot = [neck[0] + side * 0.095, neck[1] + 0.06];
    return [[from, joint(from, hands[k], side, 0.18, 0.18), hands[k]].map(at), w([0.05, 0.045, 0.045])];
  };
  sleeves(room, [leg(0), leg(1)]);
  if (pose.skirt) papered(room, ([[neck[0] - 0.12, neck[1] + 0.02], [neck[0] + 0.12, neck[1] + 0.02], [hip[0] + 0.11, hip[1] - 0.1], [hip[0] + 0.21, hip[1] + 0.2], [hip[0], hip[1] + 0.23], [hip[0] - 0.21, hip[1] + 0.2], [hip[0] - 0.11, hip[1] - 0.1]] as const).map(([a, b]) => at([a, b])));
  else papered(room, ([[neck[0] - 0.11, neck[1] + 0.01], [neck[0] + 0.11, neck[1] + 0.01], [hip[0] + 0.12, hip[1] - 0.1], [hip[0] + 0.125, hip[1] + 0.03], [hip[0] - 0.125, hip[1] + 0.03], [hip[0] - 0.12, hip[1] - 0.1]] as const).map(([a, b]) => at([a, b])));
  sleeves(room, [arm(0), arm(1)]);
  for (const hand of hands) pen.ball(wear.skin, ...at(hand), 0.042 * size);
  pen.limb(wear.skin, [at([neck[0], neck[1] + 0.02]), at([neck[0], neck[1] - 0.05])], w([0.045, 0.04]));
  pen.at(...at([neck[0], neck[1] - 0.12]), size * (wear.child ? 0.135 : 0.115), (p) => drawHead(p, wear, pose.face ?? 0, pose.mood ?? 'smile'), pose.nod ?? 0);
}

// ── Low, round furniture ─────────

const legsOf = (pen: Pen, color: string, xs: readonly number[], y: number, from: number) => { for (const x of xs) pen.limb(color, [[x, y + from], [x + Math.sign(x || 1) * 0.06, y]], [0.05, 0.03]); };

/** The sofa wears the paper as well */
function sofa(room: Room, x: number, y: number, w: number) {
  legsOf(room.pen, room.stage.brown, [x - w * 0.4, x + w * 0.4], y, -0.2);
  papered(room, [[x - w / 2, y - 1.05], [x - w * 0.3, y - 1.36], [x + w * 0.3, y - 1.36], [x + w / 2, y - 1.05], [x + w / 2, y - 0.3], [x - w / 2, y - 0.3]], 0.12);
  papered(room, [[x - w * 0.44, y - 0.72], [x, y - 0.8], [x + w * 0.44, y - 0.72], [x + w * 0.46, y - 0.2], [x - w * 0.46, y - 0.2]], 0);
  for (const s of [-1, 1]) papered(room, [[x + s * w * 0.41, y - 0.92], [x + s * w * 0.56, y - 0.92], [x + s * w * 0.58, y - 0.24], [x + s * w * 0.41, y - 0.2]], 0.08);
}

function lamp(pen: Pen, stage: Stage, color: string, x: number, y: number, tall: number) {
  pen.ball(stage.coal, x, y - 0.03, 0.26, 0.07);
  pen.line(stage.coal, 0.055, [x, y - 0.05], [x, y - tall]);
  pen.form(color, (c) => {
    c.moveTo(x - 0.46, y - tall + 0.2);
    c.bezierCurveTo(x - 0.44, y - tall - 0.42, x + 0.44, y - tall - 0.42, x + 0.46, y - tall + 0.2);
    c.quadraticCurveTo(x, y - tall + 0.32, x - 0.46, y - tall + 0.2);
  });
  pen.curve(light(pen.look, color, 0.55), 0.05, [[x - 0.3, y - tall + 0.08], [x - 0.22, y - tall - 0.12], [x - 0.04, y - tall - 0.2]]);
}

function plant(pen: Pen, stage: Stage, color: string, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    for (const [dx, up] of [[-0.55, 0.9], [0.55, 0.86], [-0.3, 1.3], [0.34, 1.26], [0, 1.45]]) p.blob(stage.green, [[0, -0.42], [dx * 0.5, -up * 0.72 - 0.1], [dx, -up], [dx * 0.72, -up * 0.6]]);
    p.blob(color, [[-0.3, -0.46], [0.3, -0.46], [0.22, 0], [-0.22, 0]]);
    p.ball(p.look.ink, 0, -0.46, 0.27, 0.06);
  });
}

function table(pen: Pen, stage: Stage, x: number, y: number, w: number) {
  legsOf(pen, stage.brown, [x - w * 0.36, x + w * 0.36], y, -0.5);
  pen.box(stage.brown, x - w / 2, y - 0.62, w, 0.14, 0.07);
}

/** Records turn on the sideboard */
function sideboard(room: Room, x: number, y: number) {
  const { pen, stage } = room;
  legsOf(pen, stage.brown, [x - 0.8, x + 0.8], y, -0.24);
  pen.box(stage.brown, x - 1.05, y - 0.88, 2.1, 0.68, 0.16);
  for (const s of [-1, 1]) {
    pen.box(light(pen.look, stage.brown, 0.26), x + s * 0.5 - 0.42, y - 0.76, 0.84, 0.44, 0.12);
    pen.disc(stage.gold, x + s * 0.16, y - 0.54, 0.045);
  }
  pen.box(stage.red, x - 0.86, y - 1.06, 0.86, 0.18, 0.06);
  pen.ball(stage.coal, x - 0.5, y - 1.08, 0.3, 0.07);
  pen.disc(stage.gold, x - 0.5, y - 1.08, 0.08, 0.02);
  for (const [k, dx] of [0.3, 0.52, 0.74].entries()) pen.blob(stage.at(k + room.n), [[x + dx - 0.08, y - 0.88], [x + dx - 0.1, y - 1.06], [x + dx - 0.03, y - 1.2 - k * 0.06], [x + dx + 0.03, y - 1.2 - k * 0.06], [x + dx + 0.1, y - 1.06], [x + dx + 0.08, y - 0.88]]);
}

/** A television with round corners. Somebody looks out. */
function telly(room: Room, x: number, y: number, k: number) {
  const { pen, stage } = room;
  legsOf(pen, stage.coal, [x - 0.34, x + 0.34], y, -0.4);
  pen.box(room.stage.red, x - 0.62, y - 1.3, 1.24, 0.96, 0.26);
  pen.box(light(pen.look, stage.blue, 0.7), x - 0.5, y - 1.18, 0.78, 0.7, 0.2);
  if (room.shows(k)) pen.clip((c) => c.roundRect(x - 0.5, y - 1.18, 0.78, 0.7, 0.2), () => pen.at(x - 0.11, y - 0.76, 0.22, (p) => drawHead(p, { ...stage.wearAt(room.n + 31), hat: 'none' }, 0, 'laugh')));
  for (const dy of [-1.02, -0.8]) pen.disc(stage.gold, x + 0.45, y + dy, 0.07);
  for (const s of [-1, 1]) pen.line(stage.coal, 0.04, [x, y - 1.3], [x + s * 0.3, y - 1.66]);
}

/** Round chair like an egg, with a person or a dog in it */
function egg(room: Room, x: number, y: number, k: number, face: number) {
  const { pen, stage } = room;
  pen.ball(stage.coal, x, y - 0.04, 0.4, 0.08);
  pen.line(stage.coal, 0.09, [x, y - 0.06], [x, y - 0.4]);
  pen.ball(pen.look.pale, x, y - 1.02, 0.92, 0.86);
  const inside: Dot[] = [[x - 0.72, y - 1.0], [x - 0.5, y - 1.6], [x, y - 1.76], [x + 0.5, y - 1.6], [x + 0.72, y - 1.0], [x + 0.5, y - 0.44], [x, y - 0.3], [x - 0.5, y - 0.44]];
  papered(room, inside, 0.14);
  if (!room.shows(k)) return;
  hider(room, x, y - 0.12, 1.55, { hip: [0, -0.34], neck: [0, -0.7], hands: [[-0.28, -0.46], [0.28, -0.46]], feet: [[-0.13, 0.03], [0.13, 0.03]], mood: 'smile', face }, 21, { hair: lerpColor(pen.look.ink, pen.look.pale, 0.7), style: 6 });
}

/** Somebody is behind the curtain: it has shoes, and it breathes */
function curtain(room: Room, x: number, y: number, top: number, k: number) {
  const { pen, stage } = room;
  const { look } = stage;
  const inside = room.shows(k);
  if (inside) for (const s of [-1, 1]) pen.blob(stage.red, [[x + s * 0.12 - 0.12, y - 0.12], [x + s * 0.12 + 0.12, y - 0.12], [x + s * 0.17 + 0.15, y + 0.06], [x + s * 0.17 - 0.15, y + 0.06]]);
  const belly = inside ? 0.18 : 0;
  papered(room, [[x - 0.62, top], [x + 0.62, top], [x + 0.6, y - 1.8], [x + 0.66 + belly, y - 1.1], [x + 0.72, y - 0.08], [x + 0.36, y - 0.02], [x, y - 0.1], [x - 0.36, y - 0.02], [x - 0.72, y - 0.08], [x - 0.66 - belly * 0.4, y - 1.1], [x - 0.6, y - 1.8]], 0.1);
  for (const dx of [-0.36, -0.08, 0.2, 0.44]) pen.curve(withAlpha(look.ink, 0.5), 0.035, [[x + dx, top + 0.1], [x + dx * (1 + belly), y - 1.2], [x + dx * 1.1, y - 0.14]]);
  if (inside) {
    // Fingers hold it shut, and one eye looks out
    const wear = stage.wearAt(room.n + 17);
    for (const j of [0, 1, 2]) pen.limb(wear.skin, [[x + 0.5, y - 1.5 + j * 0.1], [x + 0.7, y - 1.5 + j * 0.1]], [0.05, 0.05]);
    pen.at(x + 0.68, y - 1.86, 0.23, (p) => p.clip((c) => c.rect(-0.12, -2.4, 3, 5), () => drawHead(p, { ...wear, hat: 'none', style: 0 }, 0, 'smile')));
  }
  pen.line(stage.gold, 0.09, [x - 0.8, top - 0.04], [x + 0.8, top - 0.04]);
}

/** A picture of the family. Its eyes follow us. */
function portrait(room: Room, x: number, y: number, k: number) {
  const { pen, stage } = room;
  pen.ball(stage.gold, x, y, 0.5, 0.6);
  const oval = Array.from({ length: 10 }, (_, i): Dot => [x + Math.cos(i * 0.628) * 0.4, y + Math.sin(i * 0.628) * 0.5]);
  papered(room, oval, 0.2);
  if (!room.shows(k)) return;
  pen.clip((c) => traceSmooth(c, oval), () => pen.at(x, y + 0.04, 0.24, (p) => drawHead(p, { ...stage.wearAt(room.n + 23), hat: 'none' }, 0, 'open')));
}

const cat = (room: Room, x: number, y: number, size: number) => room.pen.at(x, y, size, (p) => drawCat(p, room.stage, room.inks[1], room.inks[3]));

/** Those who seek wear their own clothes */
function seeker(room: Room, x: number, y: number, mirror: boolean) {
  const { pen, stage } = room;
  person(pen, { ...stage.wearAt(room.n + 3), top: pen.look.pale, trim: stage.red, cloth: 1, low: stage.blue, child: true, style: 5, legs: 'skirt' }, x, y, 1.28, posed(STAND, { face: 1, neck: [0.08, -0.76], hands: [[0.42, -0.84], [-0.2, -0.5]], mood: 'open' }), {
    held: [(p) => {
      p.line(stage.brown, 0.045, [0, 0.02], [0.06, -0.1]);
      p.disc(light(pen.look, stage.blue, 0.8), 0.12, -0.22, 0.13);
      p.arc(stage.coal, 0.035, 0.12, -0.22, 0.13, 0, TAU);
    }, null],
  }, mirror);
}

const FLAT: Hidden = { hands: [[-0.42, -0.72], [0.42, -0.72]], feet: [[-0.16, 0], [0.16, 0]], mood: 'shut' };

/** Every room is 5.6 wide. Numbers in `shows` count the hidden ones. */
const ROOMS: readonly ((room: Room, top: number) => void)[] = [
  (room, top) => {
    // Father, missing since lunch, and the cat that is orange today
    const { x, y, stage, pen } = room;
    if (room.shows(0)) hider(room, x - 1.7, y, 2.15, FLAT, 1, { style: 6, hat: 'none' });
    if (room.stands(0)) sofa(room, x + 0.9, y, 2.5);
    if (room.shows(1)) hider(room, x + 0.5, y, 1.75, { hip: [0, -0.42], neck: [0, -0.76], hands: [[-0.14, -0.42], [0.16, -0.42]], feet: [[-0.12, 0.02], [0.12, 0.02]], skirt: true, mood: 'smile' }, 2, { style: 1 });
    if (room.shows(2)) cat(room, x + 1.6, y - 0.72, 0.8);
    if (room.stands(1)) lamp(pen, stage, stage.gold, x - 0.62, y, 2.3);
    portrait(room, x + 1.35, top + 0.9, 3);
  },
  (room, top) => {
    // The curtain breathes, and a lamp is a person
    const { x, y, stage, pen } = room;
    curtain(room, x - 1.6, y, top + 0.34, 0);
    if (room.stands(0)) egg(room, x + 1.65, y, 1, 0);
    if (room.shows(2)) {
      hider(room, x + 0.05, y, 2.0, { hands: [[-0.1, -0.52], [0.1, -0.52]], feet: [[-0.05, 0], [0.05, 0]], neck: [0, -0.8], mood: 'puff' }, 4, { hat: 'none', style: 0 });
      pen.form(stage.gold, (c) => {
        c.moveTo(x - 0.5, y - 1.82);
        c.bezierCurveTo(x - 0.46, y - 2.6, x + 0.46, y - 2.6, x + 0.5, y - 1.82);
        c.quadraticCurveTo(x, y - 1.68, x - 0.5, y - 1.82);
      });
    } else if (room.stands(1)) lamp(pen, stage, stage.gold, x + 0.05, y, 2.1);
    if (room.shows(3)) cat(room, x + 0.78, y + 0.1, 0.66);
  },
  (room, top) => {
    // A girl has nearly found them all
    const { x, y } = room;
    if (room.stands(0)) sideboard(room, x + 1.35, y);
    if (room.shows(0)) hider(room, x + 1.9, y - 0.84, 1.3, { hip: [0, -0.24], neck: [0, -0.6], hands: [[-0.3, -0.3], [0.16, -0.24]], feet: [[-0.15, 0.16], [0.13, 0.16]], mood: 'laugh' }, 6, { child: true });
    if (room.shows(1)) hider(room, x - 1.9, y, 2.05, { hands: [[-0.2, -1.12], [0.2, -1.12]], feet: [[-0.1, 0], [0.1, 0]], skirt: true, mood: 'shut', face: 0 }, 7, { style: 7 });
    if (room.shows(2)) hider(room, x + 0.05, y, 1.4, { ...FLAT, hands: [[-0.4, -0.56], [0.4, -0.92]], mood: 'puff' }, 8, { child: true, style: 4 });
    seeker(room, x - 0.95, y + 0.18, false);
    portrait(room, x + 0.95, top + 0.85, 3);
  },
  (room, top) => {
    // The whole family on one sofa
    const { x, y } = room;
    if (room.stands(0)) sofa(room, x - 0.5, y, 3.2);
    const seat = (k: number, dx: number, size: number, change: Partial<Wear>, mood: Mood) => {
      if (room.shows(k)) hider(room, x + dx, y, size, { hip: [0, -0.43], neck: [0, -0.77], hands: [[-0.15, -0.44], [0.15, -0.44]], feet: [[-0.12, 0.02], [0.12, 0.02]], mood }, 10 + k, change);
    };
    seat(0, -1.5, 1.85, { style: 6 }, 'smile');
    seat(1, -0.5, 1.5, { child: true, style: 5 }, 'laugh');
    seat(2, 0.5, 1.75, { style: 2, hair: lerpColor(room.pen.look.ink, room.pen.look.pale, 0.72), specs: room.stage.red }, 'shut');
    if (room.stands(1)) plant(room.pen, room.stage, room.pen.look.pale, x + 1.95, y, 1.2);
    portrait(room, x - 1.4, top + 0.8, 3);
  },
  (room, top) => {
    // The television, a plant with hands, and somebody under the table
    const { x, y, stage, pen } = room;
    if (room.stands(0)) telly(room, x - 1.75, y, 0);
    if (room.shows(1)) hider(room, x + 1.7, y - 0.1, 1.9, { hands: [[-0.36, -1.0], [0.36, -1.0]], feet: [[-0.06, 0], [0.06, 0]], mood: 'shut' }, 14, { style: 4 });
    if (room.shows(1)) {
      for (const [dx, up] of [[-0.5, 2.7], [-0.2, 2.95], [0.2, 2.95], [0.5, 2.7]]) pen.blob(stage.green, [[x + 1.7, y - 1.98], [x + 1.7 + dx * 0.4, y - up + 0.12], [x + 1.7 + dx, y - up + 0.1], [x + 1.7 + dx * 0.7, y - up + 0.42]]);
      pen.blob(stage.red, [[x + 1.3, y - 0.5], [x + 2.1, y - 0.5], [x + 2.0, y], [x + 1.4, y]]);
    }
    if (room.stands(1)) table(pen, stage, x + 0.05, y, 1.6);
    if (room.shows(2)) hider(room, x + 0.05, y + 0.1, 1.0, { hip: [0.04, -0.13], neck: [0, -0.45], hands: [[-0.26, -0.04], [0.3, -0.04]], feet: [[-0.28, 0], [0.28, 0]], mood: 'laugh' }, 15, { child: true, hat: 'none' });
    if (room.stands(2)) {
      pen.at(x - 0.3, y - 0.62, 0.8, (p) => {
        p.limb(stage.gold, [[0.24, -0.1], [0.46, -0.2], [0.5, -0.34]], [0.07, 0.05, 0.04]);
        p.arc(stage.coal, 0.045, 0, -0.44, 0.17, Math.PI, TAU);
        p.blob(stage.gold, [[-0.28, 0], [-0.3, -0.24], [0, -0.44], [0.3, -0.24], [0.28, 0]]);
      });
      for (const dx of [0.3, 0.56]) pen.box(pen.look.pale, x + dx - 0.09, y - 0.8, 0.18, 0.18, [0.02, 0.02, 0.06, 0.06]);
    }
    portrait(room, x + 0.2, top + 0.95, 3);
  },
];

// scheme-mode: semantic — wallpaper from the warm foregrounds and pale tones, carpet from bg and the darkest colour
export const seventiesWallpaperHideout: PatternGenerator = {
  name: 'seventies-wallpaper-hideout',
  displayName: 'Seventies Wallpaper Hideout',
  description:
    'In the living room with the loud wallpaper something moves: a father in the same shirt has been missing since lunch, the cat is orange today, a lamp is a person, a girl has nearly found them all, and the curtain breathes.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const motifSize = getParam(options, paramDefs, 'motifSize');
    const hideouts = getParam(options, paramDefs, 'hideouts');
    const furniture = getParam(options, paramDefs, 'furniture');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.142, 26);
    const [slideX, slideY, first, mixed] = rolls(forkRand(rand), 4);
    const stage = stageFor(ctx, options, colors, unit, 0.03);
    const { pen, halfX, halfY, look, own: rollAt } = stage;
    const { ink, pale, single, night } = look;

    const W = 5.6;
    const H = 4.6;
    const [offX, offY] = [(slideX - 0.5) * W, (slideY - 0.5) * H];
    // Orange, green, rose, blue and violet rooms
    const sets = ([[24, 44, 12], [78, 50, 34], [346, 28, 14], [192, 48, 168], [292, 336, 36]] as const).map(([one, two, three], k): Inks => {
      if (single) {
        const [a, b, c, d] = k % 2 ? [0.36, 0.86, 0.58, 0.74] : [0.88, 0.34, 0.66, 0.48];
        return [lerpColor(ink, pale, a), lerpColor(ink, pale, b), lerpColor(ink, pale, c), lerpColor(ink, pale, d)];
      }
      const cream = ground(stage, two, 86, 30, 62);
      const inks: Inks = [cream, stage.tint(one, night ? 52 : 56, 84), stage.tint(three, night ? 36 : 34, 60), stage.tint(two, night ? 72 : 74, 88)];
      return k % 2 ? [inks[2], inks[3], inks[1], light(look, cream, 0.3)] : inks;
    });
    const order = orderOf(ROOMS.length, first);
    const field = 1.18 * motifSize;

    const roomAt = (i: number, row: number) => {
      const own = rollAt(8, i, row);
      const [x, y] = [offX + (i + wrap(row, 2) * 0.5) * W, offY + row * H + 1.5];
      const room: Room = {
        pen, stage, field, x, y: y + 0.26, hang: [x, y],
        inks: sets[wrap(i * 2 + row * 3 + Math.floor(mixed * 5), sets.length)],
        plan: wrap(i + row * 4 + Math.floor(first * 6), MOTIFS.length),
        n: i * 5 + row * 3,
        shows: (k) => own[k] < hideouts || (k === 0 && wrap(i + row, 2) === 0),
        stands: (k) => own[4 + k] < furniture,
      };
      return { room, x, y };
    };

    for (const row of placesIn(halfY, offY, H, H)) for (const i of placesIn(halfX, offX + wrap(row, 2) * W * 0.5, W, W * 0.5 + 0.1)) {
      const { room, x, y } = roomAt(i, row);
      const [left, right, top] = [Math.max(x - W / 2, -halfX - 0.2), Math.min(x + W / 2, halfX + 0.2), y - H + 0.72];
      if (left >= right) continue;
      pen.clip((c) => c.rect(left, top - 0.1, right - left, H + 0.2), () => paper(room, left, top - 0.1, right, y));
      const carpet = single ? lerpColor(ink, pale, 0.22 + wrap(i, 2) * 0.06) : lerpColor(room.inks[wrap(i, 2) ? 1 : 2], ink, 0.46);
      pen.flat(carpet, left, y, right - left, 0.76);
      pen.flat(lerpColor(pale, stage.brown, single ? 0.3 : 0.2), left, y - 0.09, right - left, 0.13);
      for (let k = 0; k < 24; k++) {
        const [tx, ty] = [x - W / 2 + (k + 0.4) * (W / 24), y + 0.2 + (wrap(k * 5, 4) / 4) * 0.46];
        pen.line(lerpColor(carpet, pale, 0.3), 0.03, [tx - 0.03, ty], [tx, ty - 0.08], [tx + 0.03, ty]);
      }
    }
    // Everything stands in front of the walls, also at their edges
    for (const row of placesIn(halfY, offY, H, H)) for (const i of placesIn(halfX, offX + wrap(row, 2) * W * 0.5, W, W * 0.5 + 0.5)) {
      const { room, x, y } = roomAt(i, row);
      const top = y - H + 0.72;
      pen.flat(lerpColor(pale, stage.brown, single ? 0.3 : 0.2), x - W / 2 - 0.05, top, 0.1, H - 0.8);
      ROOMS[order[wrap(i + row * 2, ROOMS.length)]](room, top);
    }
    ctx.restore();
  },
};
