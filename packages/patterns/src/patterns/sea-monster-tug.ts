import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'serpentSize', label: 'Serpent Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pullers', label: 'Pullers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'waves', label: 'Waves', min: 0.5, max: 1.6, step: 0.05, defaultValue: 1 },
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
const CHEER: Pose = { hip: [0, -0.44], neck: [0, -0.78], hands: [[-0.24, -1.0], [0.24, -1.0]], feet: [[-0.1, 0], [0.1, 0]], face: 0, arms: [-1, 1], mood: 'laugh' };
/** On a seat at y = 0 */
const SIT: Pose = { hip: [0, -0.06], neck: [-0.02, -0.41], hands: [[0.22, -0.12], [0.2, -0.16]], feet: [[0.3, 0.32], [0.24, 0.34]], face: 1 };
const posed = (base: Pose, change: Partial<Pose>): Pose => ({ ...base, ...change });

/** A person with the feet at (x, y) */
const person = (pen: Pen, wear: Wear, x: number, y: number, size: number, pose: Pose, extra: Extras = {}, mirror = false) =>
  pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), 0, mirror);

/** A fish that looks to the right. `kind` changes its form and its pattern. */
function drawFish(pen: Pen, { look }: Kit, body: string, trim: string, kind: number) {
  const tall = [0.2, 0.32, 0.15, 0.26, 0.4, 0.22, 0.12, 0.3][wrap(kind, 8)];
  const points: Dot[] = [[-0.36, 0], [-0.1, -tall], [0.24, -tall * 0.92], [0.5, 0.02], [0.24, tall * 0.86], [-0.1, tall * 0.92]];
  pen.blob(trim, kind % 2 ? [[-0.28, 0], [-0.58, -0.26], [-0.5, 0], [-0.58, 0.26]] : [[-0.28, 0], [-0.5, -0.24], [-0.66, -0.2], [-0.52, 0], [-0.66, 0.2], [-0.5, 0.24]]);
  pen.blob(trim, [[-0.12, -tall * 0.8], [0, -tall - 0.13], [0.2, -tall - 0.1], [0.24, -tall * 0.7]]);
  pen.blob(body, points);
  pen.clip((c) => traceSmooth(c, points), () => {
    const k = wrap(kind, 8);
    if (k === 0) for (const x of [-0.22, -0.08, 0.06]) pen.flat(trim, x, -0.5, 0.06, 1);
    if (k === 1) for (let i = 0; i < 12; i++) pen.disc(trim, -0.26 + (i % 4) * 0.13, -0.2 + Math.floor(i / 4) * 0.18, 0.035);
    if (k === 2) pen.flat(trim, -0.5, -0.035, 0.76, 0.07);
    if (k === 3) for (let i = 0; i < 4; i++) pen.line(trim, 0.035, [-0.3 + i * 0.13, -0.4], [-0.18 + i * 0.13, 0], [-0.3 + i * 0.13, 0.4]);
    if (k === 4) pen.facet(trim, [-0.4, -0.5], [0.0, -0.5], [0.1, 0], [0, 0.5], [-0.4, 0.5]);
    if (k === 5) pen.flat(light(look, body, 0.6), -0.5, 0.05, 0.9, 0.4);
    if (k === 6) for (const x of [-0.24, -0.08, 0.08]) pen.facet(trim, [x, 0], [x + 0.06, -0.08], [x + 0.12, 0], [x + 0.06, 0.08]);
    if (k === 7) for (let i = 0; i < 9; i++) pen.arc(trim, 0.022, -0.22 + (i % 3) * 0.15, -0.16 + Math.floor(i / 3) * 0.16, 0.075, -1.3, 1.3);
    pen.arc(deep(look, body, 0.35), 0.025, 0.12, 0, 0.2, -0.9, 0.9);
  });
  pen.disc(look.pale, 0.35, -0.05, 0.05);
  pen.disc(look.ink, 0.36, -0.05, 0.028);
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

// ── The serpent ─────────

interface Hide {
  base: string;
  belly: string;
  fin: string;
  mark: string;
  second: string;
  kind: number;
}

/** Bold fins on the outer side, a pale belly and a woven band along the body */
function serpentBody(pen: Pen, points: readonly Dot[], widths: readonly number[], hide: Hide, outer: 1 | -1) {
  const { look, pixel } = pen;
  const { base, belly, fin, mark, second, kind } = hide;
  const band = bandOf(points, widths, pixel > 60 ? 12 : 7);
  const at = (t: number, v: number) => band.at(t, v * outer);
  const fins = Math.max(3, Math.round(band.long / 0.34));
  for (let i = 0; i < fins; i++) {
    const [a, b] = [(i + 0.02) / fins, (i + 0.98) / fins];
    pen.poly(i % 2 ? fin : light(look, fin, 0.3), [at(a, 0.9), at(mix(a, b, 0.75), 2.05), at(mix(a, b, 0.95), 1.5), at(b, 0.9)]);
  }
  pen.form(base, (c) => band.outline(c));
  pen.clip((c) => band.outline(c), () => {
    const parts = Math.max(3, Math.round(band.long / 0.3));
    for (let i = 0; i < parts; i++) {
      const [a, m, b] = [i / parts, (i + 0.5) / parts, (i + 1) / parts];
      if (kind === 0) {
        // Two strands that cross
        for (const s of [-1, 1]) pen.curve(s > 0 ? mark : second, 0.055, [at(a, 0.2 + s * 0.42 * (i % 2 ? 1 : -1)), at(m, 0.24), at(b, 0.2 - s * 0.42 * (i % 2 ? 1 : -1))]);
        pen.disc(mark, ...at(a, 0.22), 0.035);
      } else if (kind === 1) {
        pen.poly(mark, [at(a, -0.3), at(m, 0.35), at(b, -0.3), at(b, 0.1), at(m, 0.8), at(a, 0.1)], 0);
        pen.disc(second, ...at(a, 0.62), 0.045);
      } else if (kind === 2) {
        pen.poly(mark, [at(a, 0.24), at(m, 0.82), at(b, 0.24), at(m, -0.32)], 0);
        pen.poly(second, [at(mix(a, m, 0.5), 0.24), at(m, 0.52), at(mix(m, b, 0.5), 0.24), at(m, -0.02)], 0);
      } else if (kind === 3) {
        // Stepped bands like a key
        pen.poly(i % 2 ? mark : second, [at(a, -0.4), at(m, -0.4), at(m, 0.2), at(b, 0.2), at(b, 0.8), at(a, 0.8)], 0);
      } else {
        const [x, y] = at(m, 0.24);
        pen.disc(mark, x, y, 0.105);
        pen.disc(second, x, y, 0.062);
        pen.disc(mark, x, y, 0.026);
      }
    }
    pen.form(belly, (c) => band.outline(c, outer * -1.1, outer * -0.42), 0);
    for (let i = 0; i <= parts * 2; i++) pen.line(deep(look, belly, 0.25), 0.02, at(i / parts / 2, -1), at(i / parts / 2, -0.42));
    pen.stroke(deep(look, base, 0.45), 0.025, (c) => {
      for (let i = 0; i <= 24; i++) c.lineTo(...at(i / 24, -0.42));
    });
  });
}

type Feeling = 'keen' | 'worried' | 'happy';

/** Looks to the left. The mouth is at (-0.62, 0.1). */
function serpentHead(pen: Pen, { base, belly, fin, mark }: Hide, feeling: Feeling, open: boolean) {
  const { look } = pen;
  // Frill behind the jaw, two soft horns
  pen.poly(fin, [[0.16, -0.3], [0.62, -0.5], [0.44, -0.24], [0.74, -0.12], [0.46, 0.0], [0.64, 0.24], [0.24, 0.16]]);
  for (const x of [0.02, 0.2]) pen.limb(light(look, fin, 0.45), [[x, -0.3], [x + 0.08, -0.52], [x + 0.02, -0.68]], [0.06, 0.05, 0.03]);
  const skull: Dot[] = [[0.38, 0.12], [0.36, -0.2], [0.12, -0.4], [-0.14, -0.36], [-0.3, -0.16], [-0.58, -0.16], [-0.72, -0.02], [-0.66, 0.1], [-0.2, 0.18], [0.1, 0.3]];
  if (open) {
    pen.blob(belly, [[0.3, 0.1], [0.16, 0.36], [-0.2, 0.4], [-0.48, 0.32], [-0.52, 0.22], [-0.2, 0.12]]);
    pen.blob(lerpColor(look.ink, base, 0.25), [[0.1, 0.1], [-0.1, 0.28], [-0.46, 0.24], [-0.6, 0.06]], 0);
  } else pen.blob(belly, [[0.3, 0.08], [0.14, 0.32], [-0.24, 0.34], [-0.58, 0.22], [-0.62, 0.08], [-0.2, 0.06]]);
  pen.blob(base, skull);
  pen.clip((c) => traceSmooth(c, skull), () => {
    for (const [x, y] of [[0.06, -0.32], [0.2, -0.24], [0.3, -0.12]]) pen.disc(mark, x, y, 0.045);
  });
  pen.disc(look.ink, -0.6, -0.06, 0.035, 0.025);
  // Eye
  if (feeling === 'happy') pen.arc(look.ink, 0.045, -0.02, -0.1, 0.09, Math.PI + 0.2, TAU - 0.2);
  else {
    pen.ball(look.pale, -0.04, -0.14, 0.12, 0.13);
    pen.disc(look.ink, -0.08, -0.12, 0.055, 0.065);
    pen.disc(look.pale, -0.1, -0.15, 0.02);
    pen.line(deep(look, base, 0.5), 0.04, [-0.17, feeling === 'worried' ? -0.27 : -0.33], [0.05, feeling === 'worried' ? -0.36 : -0.27]);
  }
  pen.disc(look.single ? deep(look, base, 0.25) : near(look, 5, 0.6), 0.16, 0.02, 0.075, 0.05);
}

function ribbonBow(pen: Pen, color: string, x: number, y: number, size: number, turn = 0) {
  pen.at(x, y, size, (p) => {
    for (const s of [-1, 1]) {
      p.limb(color, [[0, 0], [s * 0.2, 0.3], [s * 0.3, 0.62]], [0.07, 0.09, 0.05]);
      p.blob(color, [[0, 0], [s * 0.3, -0.3], [s * 0.56, -0.14], [s * 0.5, 0.18], [s * 0.2, 0.14]]);
      p.line(deep(p.look, color, 0.4), 0.03, [s * 0.1, 0], [s * 0.36, -0.06]);
    }
    p.ball(color, 0, 0, 0.13, 0.12);
  }, turn);
}

// ── Water ─────────

/** One row of stepped waves. Each ends in an angular curl. */
function stepWaves(pen: Pen, tone: string, crest: string, y: number, period: number, shift: number, halfX: number, down: number) {
  const s = period / 9;
  const trace = (c: Ctx, close: boolean) => {
    for (const i of placesIn(halfX, shift, period, period)) {
      const x = shift + i * period;
      for (const [a, b] of [[0, 0], [1, 0], [1, 1], [2, 1], [2, 2], [3, 2], [3, 3], [7, 3], [7, 1], [5, 1], [5, 2], [6, 2], [6, 2], [5, 2], [5, 1], [7, 1], [7, 0], [9, 0]]) c.lineTo(x + a * s, y - b * s * 0.72);
    }
    if (close) {
      c.lineTo(halfX + period, y + down);
      c.lineTo(-halfX - period * 2, y + down);
      c.closePath();
    }
  };
  pen.form(tone, (c) => trace(c, true), 0);
  pen.stroke(crest, Math.max(0.035, s * 0.42), (c) => trace(c, false));
}

// ── People and what they stand on ─────────

interface Sea {
  stage: Stage;
  hide: Hide;
  n: number;
  rope: string;
  stone: string;
  wood: string;
  life: number;
  wear: (k: number, change?: Partial<Wear>) => Wear;
}

/** Rows of ornament for a knitted jumper */
const knitted = (a: string, b: string, kind: number): Wear['weave'] => (pen, at) => {
  for (const k of [0.16, 0.72]) pen.line(a, 0.022, at(k, -0.16), at(k, 0.16));
  for (let i = -3; i <= 3; i++) {
    const x = i * 0.038;
    if (kind % 3 === 0) pen.facet(i % 2 ? a : b, at(0.26, x), at(0.42, x + 0.02), at(0.58, x), at(0.42, x - 0.02));
    else if (kind % 3 === 1) pen.line(a, 0.018, at(i % 2 ? 0.3 : 0.52, x), at(i % 2 ? 0.52 : 0.3, x + 0.038));
    else for (const k of [0.3, 0.44, 0.58]) pen.disc((i + Math.round(k * 7)) % 2 ? a : b, ...at(k, x), 0.012);
  }
};

const PULL: Pose = { hip: [-0.2, -0.35], neck: [-0.32, -0.67], hands: [[0.06, -0.6], [-0.1, -0.6]], feet: [[0.2, 0], [0.0, 0]], face: 1, legs: [-1, -1], mood: 'puff' };
const FIST = 0.6;

function ropeLine(pen: Pen, rope: string, points: readonly Dot[]) {
  const line = (c: Ctx) => {
    for (const point of points) c.lineTo(...point);
  };
  pen.stroke(deep(pen.look, rope, 0.7), 0.115, line);
  pen.stroke(rope, 0.075, line);
  if (pen.pixel < 40) return;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const parts = Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.09);
    for (let k = 0; k < parts; k++) {
      const [x, y] = between(a, b, (k + 0.5) / parts);
      pen.line(deep(pen.look, rope, 0.45), 0.018, [x - 0.02, y + 0.03], [x + 0.02, y - 0.03]);
    }
  }
}

/** A stone with steps. The top runs from x0 to x1 at the height y. */
function rock(pen: Pen, stone: string, x0: number, x1: number, y: number) {
  const { look } = pen;
  const points: Dot[] = [[x0 - 0.3, 0.7], [x0 - 0.24, 0.24], [x0 - 0.06, 0.2], [x0 - 0.02, y], [x1 + 0.02, y], [x1 + 0.08, y + 0.2], [x1 + 0.26, y + 0.24], [x1 + 0.34, 0.7]];
  pen.poly(stone, points);
  pen.clip((c) => points.forEach((p) => c.lineTo(...p)), () => {
    pen.flat(light(look, stone, 0.35), x0 - 0.4, y, x1 - x0 + 0.9, 0.07);
    for (let i = 0; i * 0.75 < x1 - x0; i++) pen.line(deep(look, stone, 0.3), 0.03, [x0 + 0.3 + i * 0.75, y + 0.16], [x0 + 0.24 + i * 0.75, y + 0.34], [x0 + 0.42 + i * 0.75, y + 0.46]);
  });
}

/** A boat with a high stem at both ends, 2.6 wide, its floor at y = 0 */
function longBoat(pen: Pen, wood: string, trim: string, second: string) {
  const { look } = pen;
  const hull = (c: Ctx) => {
    c.moveTo(-1.5, -0.86);
    c.quadraticCurveTo(-1.36, -0.28, -0.9, -0.24);
    c.lineTo(0.9, -0.24);
    c.quadraticCurveTo(1.36, -0.28, 1.5, -0.86);
    c.quadraticCurveTo(1.62, 0.36, 0.7, 0.42);
    c.lineTo(-0.7, 0.42);
    c.quadraticCurveTo(-1.62, 0.36, -1.5, -0.86);
  };
  pen.form(wood, hull);
  pen.clip(hull, () => {
    for (const y of [-0.04, 0.14, 0.3]) pen.stroke(deep(look, wood, 0.35), 0.03, (c) => {
      c.moveTo(-1.6, y - 0.4);
      c.quadraticCurveTo(-1.2, y, -0.7, y);
      c.lineTo(0.7, y);
      c.quadraticCurveTo(1.2, y, 1.6, y - 0.4);
    });
    for (let i = 0; i < 9; i++) pen.facet(i % 2 ? trim : second, [-0.9 + i * 0.2, -0.05], [-0.8 + i * 0.2, -0.22], [-0.7 + i * 0.2, -0.05]);
  });
  for (const s of [-1, 1]) pen.curve(wood, 0.13, [[s * 1.47, -0.7], [s * 1.52, -1.02], [s * 1.34, -1.16], [s * 1.22, -1.02], [s * 1.33, -0.94]]);
}

type Scene = (pen: Pen, sea: Sea) => { grip?: Dot; feeling: Feeling; front?: (pen: Pen) => void };

/** Pullers side by side, from the left to the right, with the rope through all their hands */
function team(pen: Pen, sea: Sea, xs: readonly number[], y: number, wears: readonly Wear[], poses: readonly Partial<Pose>[] = []): Dot[] {
  const size = (k: number) => (wears[k].child ? 0.8 : 0.98);
  const fists: Dot[] = [];
  xs.forEach((x, k) => {
    // A child stands on a small stone, so that the rope stays level
    const lift = (0.98 - size(k)) * FIST;
    if (lift > 0) pen.box(deep(pen.look, sea.stone, 0.12), x - 0.18, y - lift, 0.42, lift + 0.03, 0.03);
    person(pen, wears[k], x, y - lift, size(k), posed(PULL, poses[k] ?? {}));
    fists.push([x - 0.1 * size(k), y - 0.98 * FIST], [x + 0.06 * size(k), y - 0.98 * FIST]);
  });
  return fists;
}
const fistsOn = (pen: Pen, fists: readonly Dot[], wears: readonly Wear[]) => fists.forEach(([x, y], i) => {
  const { skin } = wears[Math.floor(i / 2)];
  pen.ball(skin, x, y, 0.046, 0.05, 0, 0.018);
  for (const k of [-0.016, 0.016]) pen.line(deep(pen.look, skin, 0.4), 0.01, [x + k, y - 0.03], [x + k, y + 0.03]);
});

const SCENES: readonly Scene[] = [
  // The whole village on one rock
  (pen, sea) => {
    rock(pen, sea.stone, -3.8, -0.5, -0.3);
    const wears = [sea.wear(0, { build: 1.35, style: 6, legs: 'trousers' }), sea.wear(1, { legs: 'skirt', style: 5 }), sea.wear(2, { child: true, legs: 'shorts', hat: 'bobble' }), sea.wear(3, { legs: 'trousers' }), sea.wear(4, { legs: 'skirt', hat: 'scarf' })];
    const xs = sea.life > 0.6 ? [-3.35, -2.72, -2.14, -1.56, -0.94] : [-3.1, -2.1, -1.1];
    const own = xs.map((_, k) => wears[k]);
    const fists = team(pen, sea, xs, -0.3, own, [{}, { mood: 'shut' }, { mood: 'open' }, {}, { mood: 'laugh' }]);
    const end: Dot = [-3.85, -0.62];
    return { feeling: 'keen', grip: fists[fists.length - 1], front: (p) => {
      ropeLine(p, sea.rope, [end, ...fists]);
      p.curve(sea.rope, 0.075, [end, [-4.0, -0.44], [-3.9, -0.28]]);
      fistsOn(p, fists, own);
    } };
  },
  // Grandmother pulls alone, and wins. The others have tea.
  (pen, sea) => {
    const { look, red } = sea.stage;
    rock(pen, sea.stone, -3.7, -2.3, -0.02);
    rock(pen, sea.stone, -1.7, -0.6, -0.34);
    const granny = sea.wear(0, { hair: lerpColor(look.ink, look.pale, 0.82), style: 2, legs: 'skirt', specs: sea.stage.coal, build: 1.2, hat: 'none' });
    const fists = team(pen, sea, [-1.1], -0.34, [granny], [{ mood: 'smile', hip: [-0.12, -0.4], neck: [-0.16, -0.73] }]);
    const cup = (p: Pen) => {
      p.box(red, -0.05, -0.08, 0.1, 0.1, 0.02, 0.014);
      p.arc(red, 0.018, 0.06, -0.03, 0.03, -1.4, 1.4);
    };
    [[-3.35, 1], [-2.62, 2]].forEach(([x, k]) => {
      if (sea.life > 0.35 || k === 1) person(pen, sea.wear(k, { legs: 'trousers', style: k === 1 ? 6 : 3 }), x, -0.12, 0.96, posed(SIT, { hands: [[0.12, -0.12], [0.22, -0.3]], mood: k === 1 ? 'laugh' : 'open', feet: [[0.26, 0.16], [0.16, 0.18]] }), { held: [null, cup] });
    });
    const end: Dot = [-1.75, -0.4];
    return { feeling: 'worried', grip: fists[1], front: (p) => {
      ropeLine(p, sea.rope, [end, ...fists]);
      fistsOn(p, fists, [granny]);
    } };
  },
  // A boat goes along by mistake
  (pen, sea) => {
    const boat = (p: Pen) => {
      const wears = [sea.wear(0, { hat: 'sailor', legs: 'trousers' }), sea.wear(1, { legs: 'trousers', style: 6, hat: 'bobble' }), sea.wear(2, { child: true, style: 4, legs: 'shorts' })];
      person(p, wears[0], -0.78, 0.2, 0.95, posed(CHEER, { mood: 'open' }));
      if (sea.life > 0.4) person(p, wears[1], 0.02, 0.2, 0.95, posed(CHEER, { mood: 'open', hands: [[-0.2, -0.52], [0.26, -0.98]] }));
      person(p, wears[2], 0.72, 0.1, 0.8, posed(CHEER, { mood: 'laugh' }));
      longBoat(p, sea.wood, sea.hide.mark, sea.stage.look.pale);
    };
    pen.at(-2.25, -0.32, 1, boat, -0.2);
    const tie: Dot = [-0.93, -1.42];
    return { feeling: 'happy', grip: tie, front: (p) => p.ball(sea.rope, tie[0], tie[1], 0.1, 0.09) };
  },
  // At the end all eat fish soup from one pot
  (pen, sea) => {
    const { coal, red, gold, look } = sea.stage;
    rock(pen, sea.stone, -3.8, -0.4, -0.16);
    const spoon = (p: Pen) => {
      p.line(sea.wood, 0.03, [0, 0.05], [0.12, -0.16]);
      p.ball(sea.wood, 0.14, -0.2, 0.05, 0.065, 0.5, 0.012);
    };
    const bowl = (p: Pen) => p.form(gold, (c) => {
      c.arc(0, -0.03, 0.1, 0, Math.PI);
      c.closePath();
    }, 0.016);
    const eaters: [number, number, Partial<Pose>, boolean][] = [[-3.4, 0, { hands: [[0.14, -0.62], [0.24, -0.78]], mood: 'laugh' }, false], [-2.86, 1, { hands: [[0.1, -0.56], [0.28, -0.72]] }, false], [-0.98, 2, { hands: [[0.12, -0.58], [0.26, -0.74]], mood: 'shut' }, true]];
    for (const [x, k, change, back] of eaters) if (k < 1 + sea.life * 2.4) person(pen, sea.wear(k, k === 1 ? { child: true, legs: 'shorts' } : { legs: k ? 'skirt' : 'trousers' }), x, -0.16, k === 1 ? 0.82 : 0.98, posed(STAND, { face: 1, ...change }), { held: [bowl, spoon] }, back);
    for (const x of [-2.42, -1.48]) pen.line(sea.wood, 0.07, [x, -0.16], [-1.95 + (x + 1.95) * 0.12, -1.7]);
    for (const [x, h] of [[-2.12, 0.22], [-1.95, 0.32], [-1.78, 0.2]]) pen.blob(x === -1.95 ? gold : red, [[x - 0.09, -0.16], [x - 0.07, -0.28], [x, -0.16 - h], [x + 0.08, -0.28], [x + 0.09, -0.16]], 0.016);
    pen.line(coal, 0.03, [-1.95, -1.64], [-1.95, -1.1]);
    pen.arc(coal, 0.04, -1.95, -0.86, 0.36, Math.PI, TAU);
    pen.form(coal, (c) => {
      c.moveTo(-2.44, -0.88);
      c.bezierCurveTo(-2.5, -0.3, -1.4, -0.3, -1.46, -0.88);
      c.closePath();
    });
    pen.ball(light(look, gold, 0.3), -1.95, -0.88, 0.49, 0.12);
    pen.at(-2.05, -0.93, 0.34, (p) => drawFish(p, sea.stage, red, look.pale, 0), -0.7);
    for (const x of [-1.76, -2.2]) pen.disc(sea.stage.green, x, -0.87, 0.05, 0.025);
    return { feeling: 'happy' };
  },
];

// scheme-mode: semantic — bg tints the sea, foregrounds for serpents, jumpers and rocks
export const seaMonsterTug: PatternGenerator = {
  name: 'sea-monster-tug',
  displayName: 'Sea Monster Tug',
  description:
    'A tug of war with the sea serpent on stepped waves: a whole village pulls on the rope, the serpent wears a bow, a grandmother pulls alone and wins, a boat goes along by mistake, and at the end all eat fish soup from one pot.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const serpentSize = getParam(options, paramDefs, 'serpentSize');
    const life = getParam(options, paramDefs, 'pullers');
    const waveSize = getParam(options, paramDefs, 'waves');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.152, 27);
    const [slideX, slideY, firstScene, firstHide] = rolls(forkRand(rand), 4);
    const stage = stageFor(ctx, options, colors, unit, 0.024);
    const { pen, halfX, halfY, look, tint } = stage;
    const { ink, pale, single, night } = look;

    const PLACE = 4.6 + 4.2 * serpentSize;
    const ROW = 2.05 + 0.5 * serpentSize;
    const [offX, offY] = [(slideX - 0.5) * PLACE, 0.9 + (slideY - 0.5) * 0.8];
    const order = orderOf(SCENES.length, firstScene);
    const seas = [ground(stage, 205, 60, 25, 46), ground(stage, 200, 68, 30, 42), ground(stage, 210, 50, 19, 50)];
    const foam = single ? lerpColor(ink, pale, night ? 0.6 : 1) : lerpColor(seas[1], pale, night ? 0.5 : 0.85);
    const stone = single ? lerpColor(ink, pale, night ? 0.44 : 0.6) : lerpColor(tint(30, night ? 44 : 58, 14), ink, 0.12);
    const wood = tint(26, night ? 46 : 42, 46);
    const rope = single ? pale : tint(42, 74, 50);
    pen.flat(seas[0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const HUES = [8, 140, 285, 42, 330];
    for (const row of placesIn(halfY, offY, ROW, 2.6)) {
      const base = offY + row * ROW;
      const period = 1.02 * waveSize;
      const shift = offX + wrap(row * 0.43, 1) * PLACE;
      stepWaves(pen, seas[2], lerpColor(seas[2], foam, 0.45), base - 0.62, period, shift, halfX, 1.4);
      stepWaves(pen, seas[wrap(row, 2)], lerpColor(seas[0], foam, 0.72), base - 0.12, period, shift + period * 0.5, halfX, ROW);
      for (const i of placesIn(halfX, shift, PLACE, 4.4 * serpentSize + 0.6)) {
        const own = stage.own(4, row, i);
        const n = i * 7 + row * 5;
        const hue = HUES[wrap(i * 2 + row + Math.floor(firstHide * 5), 5)];
        const body = single ? lerpColor(ink, pale, [0.24, 0.42, 0.9][wrap(n, 3)]) : tint(hue, night ? 54 : 46, 62);
        const hide: Hide = {
          base: body,
          belly: single ? distinct(body, [lerpColor(ink, pale, 0.85), lerpColor(ink, pale, 0.5)]) : lerpColor(tint(44, 84, 60), body, 0.08),
          fin: distinct(body, [single ? lerpColor(ink, pale, 0.65) : tint(wrap(hue + 40, 360), 62, 66), stage.gold, pale], 60),
          mark: distinct(body, [pale, ink]),
          second: distinct(body, [stage.gold, stage.at(n), pale, ink], 80),
          kind: wrap(i * 3 + row + Math.floor(firstHide * 25), 5),
        };
        const scene = SCENES[order[wrap(i + row * 2, order.length)]];
        const sea: Sea = {
          stage,
          hide,
          n,
          rope,
          stone,
          wood,
          life,
          wear: (k, change = {}) => {
            const wear = { ...stage.wearAt(n * 9 + k, seas[1]), cloth: 0, sleeve: 0.95, ...change };
            return { ...wear, weave: knitted(distinct(wear.top, [pale, ink]), distinct(wear.top, [stage.red, stage.gold, pale, ink], 80), n + k) };
          },
        };
        pen.at(shift + i * PLACE, base, 1, (place) => {
          const s = serpentSize;
          const { grip, feeling, front } = scene(place, sea);
          // Coils, the last one first, then the neck and the head
          const coil = (x: number, half: number, tall: number, wide: number) => serpentBody(place, [[x - half * 1.02, 0.5], [x - half, -tall * 0.45], [x - half * 0.55, -tall * 0.93], [x, -tall], [x + half * 0.55, -tall * 0.93], [x + half, -tall * 0.45], [x + half * 1.02, 0.5]], Array.from({ length: 7 }, () => wide), hide, -1);
          const tail = 3.55 * s + 0.75;
          serpentBody(place, [[tail, 0.5], [tail + 0.06, -0.3 * s], [tail + 0.2, -0.75 * s], [tail - 0.02, -1.12 * s]], [0.17 * s, 0.15 * s, 0.1 * s, 0.04], hide, 1);
          place.poly(hide.fin, [[tail - 0.02, -1.02 * s], [tail - 0.36, -1.2 * s], [tail - 0.06, -1.5 * s], [tail + 0.02, -1.28 * s], [tail + 0.3, -1.42 * s], [tail + 0.14, -1.06 * s]]);
          if (own[1] < 0.6) ribbonBow(place, distinct(hide.base, [stage.red, stage.gold, pale], 80), tail + 0.17, -0.62 * s, 0.42);
          coil(2.75 * s + 0.72, 0.46 * s, (0.95 + own[2] * 0.2) * s, 0.2 * s);
          coil(1.62 * s + 0.68, 0.56 * s, (1.45 + own[3] * 0.2) * s, 0.24 * s);
          const [nx, ny] = [0.62 + 0.3 * s, -1.36 * s];
          serpentBody(place, [[nx + 0.02, 0.5], [nx + 0.08 * s, -0.4 * s], [nx - 0.02, ny * 0.72], [nx - 0.3 * s, ny - 0.06]], [0.26 * s, 0.25 * s, 0.22 * s, 0.2 * s], hide, 1);
          const head: Dot = [nx - 0.36 * s, ny - 0.1];
          const mouth: Dot = [head[0] - 0.5 * s, head[1] + 0.17 * s];
          place.at(head[0], head[1], s, (p) => serpentHead(p, hide, feeling, !grip));
          if (grip) ropeLine(place, rope, [grip, mouth]);
          if (grip) place.at(head[0], head[1], s, (p) => p.blob(hide.belly, [[-0.3, 0.14], [-0.4, 0.3], [-0.54, 0.3], [-0.62, 0.2], [-0.5, 0.13]]));
          if (own[1] >= 0.6 || !grip) ribbonBow(place, distinct(hide.base, [stage.red, stage.gold, pale], 80), nx - 0.02, -0.7 * s, 0.5);
          front?.(place);
        });
      }
      stepWaves(pen, seas[wrap(row + 1, 2)], foam, base + 0.42, period, shift, halfX, 1.2);
      // Fish and foam between the rows
      for (const i of placesIn(halfX, shift, 2.3, 0.5)) {
        const [a, b, c] = stage.own(3, row, i, 5);
        const x = shift + (i + a * 0.7) * 2.3;
        if (b < 0.45) pen.at(x, base + 0.74, 0.42, (p) => drawFish(p, stage, stage.at(i), pale, Math.floor(c * 8)), 0, c < 0.5);
      }
    }
    ctx.restore();
  },
};
