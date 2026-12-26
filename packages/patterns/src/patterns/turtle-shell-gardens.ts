import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'turtleSize', label: 'Turtle Size', min: 0.75, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'beds', label: 'Beds', min: 0.2, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'gardeners', label: 'Gardeners', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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
const WALK: Pose = { hip: [0, -0.44], neck: [0.03, -0.78], hands: [[0.2, -0.54], [-0.16, -0.5]], feet: [[-0.17, -0.01], [0.15, 0]], face: 1 };
const RUN: Pose = { hip: [0, -0.46], neck: [0.12, -0.78], hands: [[0.38, -0.68], [-0.2, -0.62]], feet: [[-0.34, -0.16], [0.24, -0.02]], face: 1, mood: 'open' };
const CHEER: Pose = { hip: [0, -0.44], neck: [0, -0.78], hands: [[-0.24, -1.0], [0.24, -1.0]], feet: [[-0.1, 0], [0.1, 0]], face: 0, arms: [-1, 1], mood: 'laugh' };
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

// ── What grows in the beds. Each one fills a field of about one unit around (0, 0). ─────────

interface Bed {
  /** Hue, lightness and strength of the ground */
  soil: readonly [number, number, number];
  draw: (pen: Pen, stage: Stage) => void;
}

/** The same plant in rows */
const rows = (points: readonly Dot[], draw: (x: number, y: number, k: number) => void) => { for (const [k, [x, y]] of points.entries()) draw(x, y, k); };
const FIVE: readonly Dot[] = [[-0.26, -0.2], [0.24, -0.22], [0, 0.02], [-0.28, 0.24], [0.26, 0.24]];
const SEVEN: readonly Dot[] = [[-0.3, -0.24], [0, -0.28], [0.3, -0.22], [-0.16, 0.02], [0.16, 0.0], [-0.28, 0.28], [0.06, 0.28], [0.34, 0.26]];

const BEDS: readonly Bed[] = [
  { soil: [28, 36, 40], draw: (pen, stage) => rows(FIVE, (x, y) => {
    // Lettuce
    const leaf = light(pen.look, stage.green, 0.42);
    for (let k = 0; k < 6; k++) pen.disc(leaf, ...polar(0.1, k * 1.047, x, y), 0.075);
    pen.disc(light(pen.look, leaf, 0.4), x, y, 0.08);
  }) },
  { soil: [110, 50, 34], draw: (pen, stage) => rows(FIVE, (x, y, k) => {
    // Roses
    const color = k % 2 ? stage.red : light(pen.look, stage.red, 0.45);
    pen.ball(stage.green, x - 0.1, y + 0.08, 0.1, 0.05, 0.6);
    pen.ball(stage.green, x + 0.1, y + 0.08, 0.1, 0.05, -0.6);
    pen.disc(color, x, y, 0.13);
    pen.arc(deep(pen.look, color, 0.4), 0.025, x, y, 0.07, 0.4, 4.6);
    pen.arc(deep(pen.look, color, 0.4), 0.025, x + 0.01, y, 0.03, 3, 6);
  }) },
  { soil: [196, 66, 46], draw: (pen, stage) => {
    // A pond
    for (const [x, y, r] of [[-0.24, -0.2, 0.15], [0.26, 0.24, 0.17], [0.3, -0.26, 0.1]]) {
      pen.form(stage.green, (c) => {
        c.moveTo(x, y);
        c.arc(x, y, r, 0.5, 5.9);
        c.closePath();
      });
    }
    pen.disc(pen.look.pale, -0.22, -0.22, 0.05);
    pen.at(0.02, 0.06, 0.42, (p) => drawFish(p, stage, stage.red, pen.look.pale, 0));
    for (const [x, y] of [[-0.3, 0.26], [0.1, -0.1]]) pen.arc(pen.look.pale, 0.025, x, y, 0.09, 0.3, 2.8);
  } },
  { soil: [118, 52, 50], draw: (pen, stage) => {
    // A football field, and it is always a home game
    const { pale } = pen.look;
    pen.stroke(pale, 0.035, (c) => {
      c.rect(-0.46, -0.32, 0.92, 0.64);
      c.moveTo(0, -0.32);
      c.lineTo(0, 0.32);
      c.moveTo(0.13, 0);
      c.arc(0, 0, 0.13, 0, TAU);
      for (const s of [-1, 1]) c.rect(s * 0.4 - 0.07, -0.13, 0.14, 0.26);
    });
    for (const [x, y, color] of [[-0.24, -0.14, stage.red], [-0.2, 0.16, stage.red], [0.22, -0.16, stage.blue], [0.26, 0.14, stage.blue]] as const) {
      pen.disc(color, x, y, 0.055);
      pen.disc(pen.look.ink, x, y - 0.03, 0.026);
    }
    pen.disc(pale, 0.05, 0.05, 0.035);
  } },
  { soil: [24, 34, 38], draw: (pen, stage) => rows([[-0.3, 0.3], [-0.1, 0.3], [0.1, 0.3], [0.3, 0.3], [-0.2, -0.02], [0, -0.02], [0.2, -0.02]], (x, y, k) => {
    // Tulips
    pen.line(stage.green, 0.035, [x, y], [x, y - 0.22]);
    pen.ball(stage.green, x + 0.05, y - 0.06, 0.07, 0.03, -0.9);
    pen.poly([stage.red, stage.gold, pen.look.pale][k % 3], [[x - 0.075, y - 0.34], [x - 0.03, y - 0.28], [x, y - 0.36], [x + 0.03, y - 0.28], [x + 0.075, y - 0.34], [x + 0.06, y - 0.19], [x - 0.06, y - 0.19]]);
  }) },
  { soil: [26, 30, 36], draw: (pen, stage) => rows(SEVEN, (x, y) => {
    // Carrots
    for (const s of [-1, 0, 1]) pen.line(stage.green, 0.03, [x, y - 0.04], [x + s * 0.08, y - 0.18]);
    pen.poly(stage.tint(22, 58, 80), [[x - 0.06, y - 0.05], [x + 0.06, y - 0.05], [x, y + 0.14]]);
  }) },
  { soil: [80, 42, 36], draw: (pen, stage) => {
    // Pumpkins
    pen.curve(stage.green, 0.04, [[-0.5, -0.1], [-0.1, -0.06], [0.1, -0.36], [0.5, -0.24]]);
    for (const [x, y, r] of [[-0.2, 0.14, 0.24], [0.26, -0.08, 0.17], [0.22, 0.3, 0.13]]) {
      const color = stage.tint(26, 60, 80);
      pen.ball(color, x, y, r, r * 0.82);
      for (const k of [-0.45, 0, 0.45]) pen.curve(deep(pen.look, color, 0.3), 0.025, [[x + k * r * 0.5, y - r * 0.7], [x + k * r * 1.2, y], [x + k * r * 0.5, y + r * 0.7]]);
      pen.line(stage.green, 0.05, [x, y - r * 0.76], [x + 0.04, y - r * 1.05]);
    }
  } },
  { soil: [30, 40, 34], draw: (pen, stage) => rows([[-0.28, 0.36], [0.02, 0.36], [0.32, 0.36]], (x, y) => {
    // Tomatoes on sticks
    pen.line(stage.brown, 0.035, [x, y], [x, y - 0.68]);
    for (const [dx, up] of [[-0.08, 0.16], [0.08, 0.3], [-0.07, 0.46], [0.05, 0.6]]) pen.ball(stage.green, x + dx, y - up, 0.1, 0.055, dx * 5);
    for (const [dx, up] of [[0.06, 0.16], [-0.06, 0.3], [0.07, 0.46]]) pen.disc(stage.red, x + dx, y - up, 0.06);
  }) },
  { soil: [90, 56, 40], draw: (pen, stage) => rows([[-0.26, 0.36], [0.26, 0.38], [0, 0.36]], (x, y, k) => {
    // Sunflowers
    const up = k === 2 ? 0.56 : 0.38;
    pen.line(stage.green, 0.045, [x, y], [x, y - up]);
    for (let i = 0; i < 9; i++) pen.ball(stage.gold, ...polar(0.13, i * 0.698, x, y - up), 0.06, 0.04, i * 0.698);
    pen.disc(stage.brown, x, y - up, 0.085);
  }) },
  { soil: [46, 62, 60], draw: (pen, stage) => rows([[-0.36, 0.38], [-0.18, 0.4], [0, 0.38], [0.18, 0.4], [0.36, 0.38], [-0.27, 0.12], [-0.09, 0.12], [0.09, 0.12], [0.27, 0.12]], (x, y) => {
    // Wheat
    const color = light(pen.look, stage.gold, 0.35);
    pen.line(color, 0.03, [x, y], [x + 0.03, y - 0.3]);
    for (const j of [0, 1, 2]) for (const s of [-1, 1]) pen.ball(color, x + 0.03 + s * 0.035, y - 0.24 - j * 0.07, 0.045, 0.024, s * -0.9);
  }) },
  { soil: [150, 34, 30], draw: (pen, stage) => rows([[-0.22, 0.24], [0.2, 0.34], [0.14, -0.06], [-0.28, -0.16]], (x, y, k) => {
    // Mushrooms
    const r = k % 2 ? 0.12 : 0.17;
    pen.box(pen.look.pale, x - r * 0.35, y - r * 0.8, r * 0.7, r * 1.1, 0.03);
    pen.form(k % 2 ? stage.brown : stage.red, (c) => {
      c.moveTo(x - r, y - r * 0.6);
      c.bezierCurveTo(x - r, y - r * 2.1, x + r, y - r * 2.1, x + r, y - r * 0.6);
      c.closePath();
    });
    for (const d of [-0.4, 0.3]) pen.disc(pen.look.pale, x + d * r, y - r * 1.1, r * 0.17);
  }) },
  { soil: [100, 44, 34], draw: (pen, stage) => rows([[-0.28, -0.18], [0.02, -0.26], [0.3, -0.14], [-0.14, 0.1], [0.16, 0.12], [-0.3, 0.32], [0.04, 0.34], [0.34, 0.34]], (x, y) => {
    // Strawberries
    pen.poly(stage.red, [[x - 0.08, y - 0.05], [x + 0.08, y - 0.05], [x + 0.05, y + 0.06], [x, y + 0.11], [x - 0.05, y + 0.06]]);
    for (const s of [-1, 0, 1]) pen.ball(stage.green, x + s * 0.05, y - 0.07, 0.045, 0.024, s * 0.7);
    pen.disc(pen.look.pale, x, y + 0.01, 0.014);
  }) },
  { soil: [42, 84, 30], draw: (pen, stage) => {
    // Raked sand, for the quiet hours
    const line = deep(pen.look, pen.look.pale, 0.24);
    for (const r of [0.2, 0.3, 0.4, 0.5, 0.6, 0.7]) pen.arc(line, 0.025, -0.1, 0.06, r, 0, TAU);
    pen.blob(lerpColor(pen.look.ink, pen.look.pale, 0.5), [[-0.24, 0.12], [-0.18, -0.08], [-0.02, -0.06], [0.04, 0.12], [-0.1, 0.16]]);
    pen.blob(stage.green, [[0.2, -0.2], [0.3, -0.3], [0.4, -0.2], [0.3, -0.14]]);
  } },
  { soil: [104, 60, 40], draw: (pen, stage) => {
    // One apple tree, and a ladder
    pen.limb(stage.brown, [[0, 0.42], [0.02, 0.1], [-0.02, -0.1]], [0.07, 0.05, 0.05]);
    pen.blob(stage.green, [[-0.36, -0.04], [-0.34, -0.32], [0, -0.48], [0.34, -0.32], [0.36, -0.02], [0, 0.08]]);
    for (const [x, y] of [[-0.2, -0.2], [0.04, -0.3], [0.2, -0.12], [-0.04, -0.04]]) pen.disc(stage.red, x, y, 0.055);
    for (const s of [0, 1]) pen.line(light(pen.look, stage.brown, 0.4), 0.03, [0.2 + s * 0.12, 0.42], [0.12 + s * 0.12, -0.02]);
    for (const k of [0, 1, 2]) pen.line(light(pen.look, stage.brown, 0.4), 0.03, [0.18 - k * 0.025, 0.3 - k * 0.12], [0.3 - k * 0.025, 0.3 - k * 0.12]);
  } },
  { soil: [38, 72, 50], draw: (pen, stage) => {
    // A cactus is not to be watered
    pen.limb(stage.green, [[0, 0.36], [0, -0.32]], [0.12, 0.11]);
    pen.limb(stage.green, [[-0.06, 0.12], [-0.28, 0.08], [-0.28, -0.12]], [0.06, 0.065, 0.055]);
    pen.limb(stage.green, [[0.06, 0.0], [0.28, -0.02], [0.28, -0.22]], [0.06, 0.065, 0.055]);
    for (const [x, y] of [[0, 0.2], [-0.04, 0], [0.04, -0.16], [-0.28, 0], [0.28, -0.1]]) pen.line(pen.look.pale, 0.02, [x - 0.03, y], [x + 0.03, y]);
    pen.disc(stage.red, 0, -0.44, 0.07);
    for (const [x, y] of [[-0.3, 0.32], [0.3, 0.3]]) pen.ball(pen.look.pale, x, y, 0.09, 0.06);
  } },
  { soil: [84, 60, 36], draw: (pen, stage) => rows([[-0.32, 0.34], [-0.1, 0.36], [0.12, 0.34], [0.34, 0.36], [-0.2, 0.06], [0.02, 0.06], [0.24, 0.06]], (x, y) => {
    // Lavender
    pen.line(stage.green, 0.03, [x, y], [x, y - 0.16]);
    pen.limb(stage.tint(272, 60, 46), [[x, y - 0.16], [x + 0.01, y - 0.36]], [0.05, 0.022]);
  }) },
  { soil: [96, 64, 40], draw: (pen, stage) => {
    // The bees live here
    for (const k of [0, 1, 2, 3]) pen.box(stage.gold, -0.26 + k * 0.045, 0.14 - k * 0.15, 0.52 - k * 0.09, 0.17, 0.08);
    pen.disc(pen.look.ink, 0, 0.2, 0.07, 0.08);
    pen.box(stage.brown, -0.34, 0.3, 0.68, 0.07, 0.02);
    for (const x of [-0.24, 0.24]) pen.line(stage.brown, 0.05, [x, 0.34], [x, 0.48]);
  } },
];

// ── Turtles ─────────

type Plate = readonly Dot[];

/** Seen from above, in a shell from -1 to 1. The first three lie on the back. */
const ABOVE: readonly Plate[] = (() => {
  const seams = [-0.8, -0.27, 0.27, 0.8];
  const middle = [0, 1, 2].map((i): Plate => {
    const [a, b] = [seams[i], seams[i + 1]];
    const mid = (a + b) / 2;
    return [[a, -0.18], [mid, -0.36], [b, -0.18], [b, 0.18], [mid, 0.36], [a, 0.18]];
  });
  const rim = (x: number, s: number): Dot => [x, s * Math.sqrt(Math.max(0, 0.92 - x * x)) * 0.96];
  const sides = [-1, 1].flatMap((s) => [0, 1, 2, 3].map((j): Plate => {
    const mids = [-0.535, 0, 0.535];
    const [a, b] = [j ? mids[j - 1] : -0.93, j < 3 ? mids[j] : 0.93];
    const [oa, ob] = [j ? mids[j - 1] * 1.08 : -0.93, j < 3 ? mids[j] * 1.08 : 0.93];
    const inner: Dot[] = j === 0 ? [[-0.8, s * 0.18]] : j === 3 ? [[0.8, s * 0.18]] : [[seams[j], s * 0.18]];
    const start: Dot = j ? [a, s * 0.36] : [-0.95, 0.0];
    const end: Dot = j < 3 ? [b, s * 0.36] : [0.95, 0.0];
    const lead: Dot[] = j === 0 ? [[-0.8, 0]] : [];
    const tail: Dot[] = j === 3 ? [[0.8, 0]] : [];
    return [start, ...lead, ...inner, ...tail, end, ...(j < 3 ? [rim(ob, s)] : []), rim((oa + ob) / 2, s), ...(j ? [rim(oa, s)] : [])];
  }));
  return [...middle, ...sides];
})();

/** Seen from the side: a dome from -1 to 1, one high */
const SIDE: readonly Plate[] = (() => {
  const dome = (a: number, r: number): Dot => [Math.cos(a) * r, -0.06 - Math.sin(a) * 0.94 * r];
  const at = (k: number) => Math.PI * (1 - k);
  const low = [0, 0.27, 0.5, 0.73, 1];
  const lower = [0, 1, 2, 3].map((j): Plate => [dome(at(low[j]), 1), dome(at((low[j] + low[j + 1]) / 2), 1), dome(at(low[j + 1]), 1), dome(at(low[j + 1]), 0.5), dome(at((low[j] + low[j + 1]) / 2), 0.56), dome(at(low[j]), 0.5)]);
  return [...lower, [dome(at(0), 0.5), dome(at(0.135), 0.56), dome(at(0.27), 0.5), dome(at(0.385), 0.56), dome(at(0.5), 0.5), [0, -0.06]], [dome(at(0.5), 0.5), dome(at(0.615), 0.56), dome(at(0.73), 0.5), dome(at(0.865), 0.56), dome(at(1), 0.5), [0, -0.06]]];
})();

interface Shell {
  skin: string;
  spot: string;
  /** Rim between the beds */
  edge: string;
  n: number;
  /** Which beds are planted */
  full: (k: number) => boolean;
}

function plates(pen: Pen, stage: Stage, shell: Shell, list: readonly Plate[], w: number, h: number, order: readonly number[], size: number) {
  const { look } = stage;
  for (const [k, plate] of list.entries()) {
    const points = plate.map(([x, y]): Dot => [x * w, y * h]);
    const [cx, cy] = [points.reduce((sum, p) => sum + p[0], 0) / points.length, points.reduce((sum, p) => sum + p[1], 0) / points.length];
    const inner = points.map(([x, y]): Dot => [cx + (x - cx) * 0.9, cy + (y - cy) * 0.9]);
    const full = shell.full(k);
    const bed = BEDS[order[wrap(shell.n * 4 + k, BEDS.length)]];
    const soil = full ? ground(stage, bed.soil[0], bed.soil[1], bed.soil[1] * 0.72 + 6, bed.soil[2]) : light(look, shell.edge, 0.3);
    pen.poly(soil, inner);
    pen.clip((c) => {
      for (const [x, y] of inner) c.lineTo(x, y);
      c.closePath();
    }, () => {
      if (full) pen.at(cx, cy, size, (p) => bed.draw(p, stage));
      else for (const r of [0.66, 0.36]) pen.poly(lerpColor(soil, shell.edge, 0.5), inner.map(([x, y]): Dot => [cx + (x - cx) * r, cy + (y - cy) * r]), 0.02);
    });
  }
}

const face = (pen: Pen, x: number, y: number, r: number, shut = false) => {
  if (shut) pen.arc(pen.look.ink, 0.045, x, y, r, 0.2, Math.PI - 0.2);
  else {
    pen.disc(pen.look.pale, x, y, r * 1.35);
    pen.disc(pen.look.ink, x + r * 0.3, y, r * 0.8);
  }
};

/** From above, on the way to the right. The shell is 3.6 long. */
function turtleAbove(pen: Pen, stage: Stage, shell: Shell, order: readonly number[]) {
  const { skin, spot, edge } = shell;
  const [w, h] = [1.86, 1.5];
  pen.ball(withAlpha(stage.look.ink, 0.18), 0.08, 0.16, w * 1.04, h * 1.04, 0, 0);
  for (const [x, y, tx, ty] of [[1.1, -1.0, 1.7, -1.62], [1.1, 1.0, 1.56, 1.66], [-1.1, -1.0, -1.72, -1.5], [-1.1, 1.0, -1.6, 1.56]]) {
    pen.limb(skin, [[x, y], [(x + tx) / 2 + 0.1, (y + ty) / 2], [tx, ty]], [0.4, 0.34, 0.24]);
    for (const [dx, dy] of [[0, 0], [0.16, -0.1], [-0.1, 0.12]]) pen.disc(spot, (x + tx) / 2 + dx + 0.1, (y + ty) / 2 + dy + Math.sign(ty) * 0.1, 0.07);
    for (const k of [-1, 0, 1]) pen.disc(stage.look.pale, tx + 0.12 + k * 0.03, ty + k * 0.13, 0.05);
  }
  pen.poly(skin, [[-1.75, -0.16], [-2.3, 0.04], [-1.75, 0.18]]);
  pen.limb(skin, [[1.6, 0], [2.14, 0.02]], [0.36, 0.3]);
  pen.blob(skin, [[1.86, -0.32], [2.3, -0.4], [2.68, -0.16], [2.68, 0.18], [2.3, 0.42], [1.86, 0.34]]);
  for (const [x, y] of [[2.0, 0], [2.16, -0.13], [2.17, 0.14]]) pen.disc(spot, x, y, 0.07);
  for (const s of [-1, 1]) face(pen, 2.42, s * 0.27, 0.075);
  pen.arc(stage.look.ink, 0.04, 2.46, 0, 0.18, -0.8, 0.8);
  pen.ball(edge, 0, 0, w * 1.02, h * 1.02);
  for (let i = 0; i < 22; i++) pen.line(deep(stage.look, edge, 0.3), 0.035, polar(1, (i / 22) * TAU, 0, 0).map((v, j) => v * (j ? h : w) * 0.955) as unknown as Dot, polar(1, (i / 22) * TAU, 0, 0).map((v, j) => v * (j ? h : w) * 1.015) as unknown as Dot);
  plates(pen, stage, shell, ABOVE, w * 0.98, h * 0.98, order, 0.98);
}

/** From the side, on y = 0. With `bites` it has turned round to its own lettuce. */
function turtleSide(pen: Pen, stage: Stage, shell: Shell, order: readonly number[], bites: boolean) {
  const { look } = stage;
  const { skin, spot, edge } = shell;
  pen.ball(withAlpha(look.ink, 0.18), 0, 0.02, 2.2, 0.16, 0, 0);
  for (const x of [-0.8, 1.3]) pen.limb(deep(look, skin, 0.22), [[x, -0.6], [x + 0.1, -0.12]], [0.3, 0.26]);
  pen.poly(skin, [[-1.8, -0.62], [-2.36, -0.34], [-1.7, -0.36]]);
  if (!bites) {
    pen.limb(skin, [[1.5, -0.6], [2.06, -0.72], [2.26, -1.12]], [0.32, 0.25, 0.24]);
    for (const [x, y] of [[1.86, -0.66], [2.1, -0.86], [2.0, -0.6]]) pen.disc(spot, x, y, 0.07);
    pen.blob(skin, [[2.0, -1.16], [2.14, -1.5], [2.52, -1.48], [2.82, -1.2], [2.74, -0.98], [2.3, -0.92]]);
    face(pen, 2.46, -1.26, 0.075, wrap(shell.n, 3) === 0);
    pen.arc(look.ink, 0.045, 2.58, -1.16, 0.16, 0.4, 1.9);
  }
  pen.blob(edge, [[-1.96, -0.34], [-1.7, -0.62], [1.7, -0.62], [1.96, -0.34], [1.6, -0.22], [-1.6, -0.22]]);
  pen.form(edge, (c) => {
    c.moveTo(-1.86, -0.5);
    c.bezierCurveTo(-1.9, -2.76, 1.9, -2.76, 1.86, -0.5);
    c.closePath();
  });
  pen.at(0, -0.5, 1, (p) => plates(p, stage, shell, SIDE, 1.76, 1.62, order, 1.14));
  for (const x of [-1.2, 1.0]) {
    pen.limb(skin, [[x, -0.36], [x + 0.08, -0.13]], [0.35, 0.3]);
    for (const [dx, dy] of [[-0.12, -0.44], [0.14, -0.4], [0.02, -0.24]]) pen.disc(spot, x + dx, dy, 0.065);
    for (const k of [-1, 0, 1]) pen.disc(look.pale, x + 0.1 + k * 0.15, -0.02, 0.06, 0.05);
  }
  if (!bites) return;
  pen.limb(skin, [[1.66, -0.62], [2.34, -0.9], [2.4, -1.8], [1.9, -2.3], [1.44, -2.24]], [0.32, 0.25, 0.22, 0.22, 0.2]);
  for (const [x, y] of [[2.24, -0.94], [2.42, -1.34], [2.32, -1.8], [2.0, -2.2]]) pen.disc(spot, x, y, 0.07);
  pen.blob(skin, [[1.66, -2.5], [1.3, -2.52], [0.94, -2.2], [0.96, -1.98], [1.3, -1.9], [1.62, -2.0]]);
  face(pen, 1.34, -2.28, 0.075);
  pen.arc(look.ink, 0.045, 1.14, -2.2, 0.16, 1.2, 2.7);
  for (const [dx, dy] of [[0, 0], [-0.12, 0.08], [0.02, 0.14]]) pen.disc(light(look, stage.green, 0.42), 0.92 + dx, -1.96 + dy, 0.1);
}

/** A young one with a single flower pot */
function small(pen: Pen, stage: Stage, shell: Shell, order: readonly number[]) {
  const { skin, edge } = shell;
  for (const x of [-0.36, 0.36]) pen.limb(skin, [[x, -0.2], [x + 0.04, -0.06]], [0.13, 0.12]);
  pen.limb(skin, [[0.5, -0.24], [0.78, -0.42]], [0.14, 0.18]);
  face(pen, 0.84, -0.48, 0.045);
  pen.arc(stage.look.ink, 0.03, 0.86, -0.42, 0.09, 0.4, 1.9);
  const dome: Dot[] = [[-0.68, -0.16], [-0.56, -0.62], [0, -0.92], [0.56, -0.62], [0.68, -0.16], [0, -0.1]];
  pen.blob(edge, dome);
  pen.at(0, -0.46, 1, (p) => plates(p, stage, shell, [[[-0.36, 0.22], [-0.42, -0.1], [0, -0.36], [0.42, -0.1], [0.36, 0.22]]], 1, 1, order, 0.72));
}

// ── The gardeners ─────────

interface Job {
  pose: Pose;
  held?: readonly [((pen: Pen, stage: Stage) => void) | null, ((pen: Pen, stage: Stage) => void) | null];
  hat?: Hat;
}

const JOBS: readonly Job[] = [
  { // Waters while they walk
    pose: posed(STAND, { face: 1, hands: [[0.34, -0.6], [-0.2, -0.46]] }), hat: 'straw',
    held: [(pen, stage) => {
      pen.arc(stage.coal, 0.03, 0.1, -0.08, 0.1, Math.PI, TAU);
      pen.box(stage.blue, 0, -0.1, 0.24, 0.22, 0.04);
      pen.limb(stage.blue, [[0.22, 0.06], [0.42, -0.08]], [0.035, 0.03]);
      for (const k of [0, 1, 2]) pen.line(light(pen.look, stage.blue, 0.6), 0.025, [0.44 + k * 0.05, -0.02], [0.47 + k * 0.06, 0.16 + k * 0.04]);
    }, null],
  },
  { // Rakes
    pose: posed(STAND, { face: 1, neck: [0.07, -0.76], hands: [[0.3, -0.62], [0.2, -0.46]] }), hat: 'scarf',
    held: [(pen, stage) => {
      pen.line(stage.brown, 0.04, [-0.16, -0.36], [0.3, 0.6]);
      pen.line(stage.coal, 0.045, [0.2, 0.66], [0.42, 0.54]);
    }, null],
  },
  { // Carries the harvest
    pose: posed(WALK, { hands: [[0.28, -0.52], [0.24, -0.46]], mood: 'laugh' }), hat: 'none',
    held: [null, (pen, stage) => {
      for (const [x, color] of [[-0.06, stage.red], [0.08, stage.gold], [0.2, stage.green]] as const) pen.disc(color, x, -0.08, 0.09);
      pen.blob(stage.brown, [[-0.2, -0.06], [0.32, -0.06], [0.24, 0.14], [-0.12, 0.14]]);
    }],
  },
  { // Has seen the first bean
    pose: { hip: [-0.08, -0.22], neck: [0.12, -0.5], hands: [[0.36, -0.1], [0.26, -0.06]], feet: [[0.14, -0.02], [-0.34, -0.02]], face: 1, mood: 'open' }, hat: 'straw',
    held: [(pen, stage) => {
      pen.line(stage.green, 0.035, [0.04, 0.08], [0.04, -0.06]);
      for (const s of [-1, 1]) pen.ball(stage.green, 0.04 + s * 0.06, -0.09, 0.07, 0.04, s * -0.5);
    }, null],
  },
  { // Keeps the goal
    pose: posed(CHEER, { feet: [[-0.2, 0], [0.2, 0]], hands: [[-0.36, -0.86], [0.36, -0.86]] }), hat: 'cap',
  },
  { // Runs after a butterfly
    pose: posed(RUN, { mood: 'laugh', hands: [[0.34, -0.86], [-0.2, -0.6]] }),
    held: [(pen, stage) => {
      pen.line(stage.brown, 0.035, [-0.08, 0.1], [0.24, -0.3]);
      pen.blob(withAlpha(pen.look.pale, 0.8), [[0.16, -0.4], [0.36, -0.28], [0.52, -0.5], [0.34, -0.56]]);
      pen.arc(stage.coal, 0.03, 0.27, -0.36, 0.13, 0, TAU);
    }, null],
  },
  { // Leans on the spade and looks at the others
    pose: posed(STAND, { hands: [[-0.2, -0.5], [0.24, -0.62]], mood: 'smile' }), hat: 'band',
    held: [null, (pen, stage) => {
      pen.line(stage.brown, 0.045, [0, -0.1], [0.02, 0.44]);
      pen.box(stage.coal, -0.07, 0.4, 0.18, 0.22, [0.01, 0.01, 0.07, 0.07]);
      pen.line(stage.brown, 0.045, [-0.07, -0.1], [0.07, -0.1]);
    }],
  },
];

function bee(pen: Pen, stage: Stage) {
  for (const s of [-1, 1]) pen.ball(pen.look.pale, -0.02 + s * 0.1, -0.24, 0.13, 0.19, s * 0.5);
  pen.ball(stage.gold, 0, 0, 0.28, 0.19);
  for (const x of [-0.1, 0.06]) pen.line(pen.look.ink, 0.07, [x, -0.14], [x, 0.14]);
  pen.disc(pen.look.ink, 0.2, -0.04, 0.035);
}

// scheme-mode: semantic — meadow and paths from bg and pale tones, foregrounds for shells, plants and clothes
export const turtleShellGardens: PatternGenerator = {
  name: 'turtle-shell-gardens',
  displayName: 'Turtle Shell Gardens',
  description:
    'The turtles carry gardens: each plate of the shell is a bed with something else, lettuce, roses, a pond, a tiny football field. A gardener waters while they walk, one turtle turns to eat himself, and the bees keep up easily.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const turtleSize = getParam(options, paramDefs, 'turtleSize');
    const beds = getParam(options, paramDefs, 'beds');
    const gardeners = getParam(options, paramDefs, 'gardeners');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.142, 26);
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const stage = stageFor(ctx, options, colors, unit, 0.026);
    const { pen, halfX, halfY, look, tint, own: rollAt } = stage;
    const { ink, pale, single, night } = look;

    const PLACE = 5.7;
    const ROW = 3.75;
    const [offX, offY] = [(slideX - 0.5) * PLACE, (slideY - 0.5) * ROW];
    const order = orderOf(BEDS.length, first);
    const meadow = ground(stage, pick([112, 150, 84], hue), 77, 25, 44);
    const path = ground(stage, 38, 88, 34, 34);
    pen.flat(meadow, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const skins = [[96, 48], [168, 44], [44, 58], [140, 56], [24, 54], [204, 52]].map(([h, l], k) => (single ? lerpColor(ink, pale, 0.42 + k * 0.06) : tint(h, night ? l + 6 : l, 40)));

    const rowList = placesIn(halfY, offY, ROW, 2.6);
    for (const row of rowList) {
      const y = offY + row * ROW + 1.02;
      pen.form(path, (c) => {
        const wave = (x: number, k: number) => y + Math.sin(x * 0.5 + row * 2 + k) * 0.18;
        for (let x = -halfX - 0.6; x < halfX + 0.9; x += 0.3) c.lineTo(x, wave(x, 0) - 0.46);
        for (let x = halfX + 0.9; x > -halfX - 0.9; x -= 0.3) c.lineTo(x, wave(x, 0.4) + 0.52);
        c.closePath();
      }, 0.02);
      for (const i of placesIn(halfX, offX, 0.52, 0.3)) {
        const own = rollAt(5, i, row, 5);
        const x = offX + (i + own[0]) * 0.52;
        if (own[1] < 0.42) pen.ball(lerpColor(path, own[2] < 0.5 ? ink : pale, 0.16), x, y - 0.3 + own[3] * 0.64, 0.1, 0.06);
        const up = y + 0.8 + own[2] * 1.5;
        if (own[4] < 0.7) for (const dx of [-0.07, 0, 0.07]) pen.line(lerpColor(meadow, night ? pale : ink, 0.24), 0.03, [x, up], [x + dx, up - 0.15]);
        else {
          for (let k = 0; k < 5; k++) pen.disc(own[3] < 0.5 ? pale : stage.gold, ...polar(0.07, k * 1.257, x, up), 0.045);
          pen.disc(own[3] < 0.5 ? stage.gold : stage.red, x, up, 0.04);
        }
      }
    }
    for (const row of rowList) {
      const y = offY + row * ROW + 1.02;
      const flip = wrap(row, 2) === 1;
      const shift = offX + wrap(row, 2) * PLACE * 0.5;
      for (const i of placesIn(halfX, shift, PLACE, 3.2)) {
        const own = rollAt(26, i, row);
        const n = i * 3 + row * 5;
        const x = shift + i * PLACE + (own[0] - 0.5) * 0.3;
        const skin = skins[wrap(n + Math.floor(first * 6), skins.length)];
        const edge = distinct(skin, [stage.at(n), pale, ink], 80);
        const shell: Shell = { skin, spot: lerpColor(skin, pale, 0.4), edge: single ? lerpColor(ink, pale, wrap(n, 2) ? 0.24 : 0.8) : lerpColor(edge, ink, 0.12), n, full: (k) => own[4 + k] < beds };
        const above = wrap(i + row * 2, 3) === 1;
        const worker = (k: number, wx: number, wy: number, size: number, p: Pen, turn: boolean) => {
          if (own[16 + k] > gardeners) return;
          const job = JOBS[wrap(n * 2 + k * 3, JOBS.length)];
          const wear = stage.wearAt(n * 4 + k, meadow);
          person(p, { ...wear, hat: job.hat ?? 'none', hatColor: job.hat === 'straw' ? light(look, stage.gold, 0.4) : wear.hatColor, child: wrap(n + k, 4) === 3 }, wx, wy, size, job.pose, {
            held: job.held?.map((draw) => (draw ? (q: Pen) => draw(q, stage) : null)) as unknown as Extras['held'],
          }, turn);
        };
        pen.at(x, y, turtleSize, (p) => {
          if (above) {
            p.at(0, -1.24, 1, (q) => {
              turtleAbove(q, stage, shell, order);
              worker(0, -0.62, 0.5, 1.12, q, false);
              worker(1, 0.94, -0.2, 1.08, q, true);
            });
            return;
          }
          const bites = wrap(n, 4) === 2;
          worker(0, -0.5, -2.02, 1.16, p, wrap(n, 2) === 1);
          if (!bites) worker(1, 0.72, -1.92, 1.08, p, wrap(n, 2) === 0);
          turtleSide(p, stage, shell, order, bites);
        }, 0, flip);
        // Between two large ones walks a young one, or somebody with a job on the ground
        const gap = shift + (i + 0.5) * PLACE;
        const other: Shell = { ...shell, skin: skins[wrap(n + 2, skins.length)], edge: single ? shell.edge : stage.at(n + 2), n: n + 1, full: () => own[20] < beds };
        if (wrap(i + row, 2)) pen.at(gap, y + 0.42, 0.86, (p) => small(p, stage, other, order), 0, flip);
        else worker(2, gap, y + 0.52, 1.16, pen, flip);
        for (const k of [0, 1]) {
          const [bx, by] = [x + (own[21 + k] - 0.5) * 4.6, y - 2.5 - own[23 + k] * 0.6];
          const way: Dot[] = [[bx - 1.0, by + 0.3], [bx - 0.7, by - 0.1], [bx - 0.42, by + 0.22], [bx - 0.18, by + 0.05]];
          const band = bandOf(way, [0.1, 0.1, 0.1, 0.1]);
          for (let j = 0; j < 7; j++) pen.line(lerpColor(meadow, night ? pale : ink, 0.5), 0.025, band.at(j / 7, 0), band.at((j + 0.45) / 7, 0));
          pen.at(bx, by, 0.52, (p) => bee(p, stage));
        }
      }
    }
    ctx.restore();
  },
};
