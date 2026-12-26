import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'basketSize', label: 'Basket Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'catch', label: 'Catch', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'river', label: 'River', min: 0.5, max: 1.5, step: 0.05, defaultValue: 1 },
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

/** Sits and looks at us */
function drawFrog(pen: Pen, { look }: Kit, skin: string, belly: string, sings = false) {
  for (const s of [-1, 1]) {
    pen.blob(skin, [[s * 0.14, 0], [s * 0.5, 0.0], [s * 0.42, -0.3], [s * 0.16, -0.26]]);
    pen.ball(skin, s * 0.2, -0.68, 0.13);
  }
  pen.blob(skin, [[-0.32, -0.02], [-0.36, -0.44], [0, -0.68], [0.36, -0.44], [0.32, -0.02], [0, 0.03]]);
  pen.disc(belly, 0, -0.16, 0.2, 0.15);
  for (const s of [-1, 1]) {
    pen.disc(look.pale, s * 0.2, -0.7, 0.075);
    pen.disc(look.ink, s * 0.19, -0.7, 0.04);
  }
  if (sings) pen.form(deep(look, skin, 0.7), (c) => c.ellipse(0, -0.4, 0.16, 0.1, 0, 0, TAU));
  else pen.arc(deep(look, skin, 0.7), 0.035, 0, -0.52, 0.2, 0.3, Math.PI - 0.3);
}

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

// ── Baskets: tall cones, open at both ends ─────────

interface Cane {
  base: string;
  dark: string;
  a: string;
  b: string;
  kind: number;
}

/** The wide end is at y = 0, the narrow one at y = -1.3 */
const TALL = 1.3;
const coneAt = (u: number, v: number): Dot => {
  const half = 0.17 + 0.33 * v ** 0.8;
  const turn = (u - 0.5) * Math.PI;
  return [Math.sin(turn) * half, (v - 1) * TALL + Math.cos(turn) * (0.03 + 0.08 * v)];
};

function drawBasket(pen: Pen, { base, dark, a, b, kind }: Cane, lifted = false) {
  const { look } = pen;
  const rim = (v: number, from = 0, to = 1) => Array.from({ length: 13 }, (_, i) => coneAt(mix(from, to, i / 12), v));
  // The other side shows through the lower opening
  pen.ball(deep(look, dark, 0.3), 0, 0, 0.5, 0.1);
  // Ends of the canes
  if (lifted) for (let i = 0; i <= 8; i++) {
    const [x, y] = coneAt(i / 8, 1);
    pen.line(dark, 0.035, [x, y], [x * 1.05, y + 0.11]);
  }
  const body = (c: Ctx) => {
    for (const point of [...rim(0), ...rim(1, 1, 0)]) c.lineTo(...point);
    c.closePath();
  };
  pen.form(base, body);
  const cell = (color: string, ...points: Dot[]) => pen.poly(color, points.map(([u, v]) => coneAt(u, v)), 0);
  const fine = pen.pixel > 42;
  pen.clip(body, () => {
    const n = 8;
    const k = wrap(kind, 9);
    if (k === 0) for (let i = 0; i < n; i++) for (let j = 0; j < 9; j++) {
      if ((i + j) % 2) cell(j % 4 < 2 ? a : b, [i / n, j / 9], [(i + 1) / n, j / 9], [(i + 1) / n, (j + 1) / 9], [i / n, (j + 1) / 9]);
    }
    if (k === 1) for (let j = 0; j < 5; j++) for (let i = 0; i < n; i++) {
      const [v, up] = [j / 5, i % 2 ? 0.09 : 0];
      cell(j % 2 ? a : b, [i / n, v + 0.09 - up], [(i + 1) / n, v + up], [(i + 1) / n, v + up + 0.1], [i / n, v + 0.19 - up]);
    }
    if (k === 2) for (const [v0, v1, color] of [[0.08, 0.2, a], [0.28, 0.34, b], [0.42, 0.6, a], [0.66, 0.72, b], [0.78, 0.92, a]] as const) for (let i = 0; i < n; i++) cell(color, [i / n, v0], [(i + 1.05) / n, v0], [(i + 1.05) / n, v1], [i / n, v1]);
    if (k === 3) for (let j = 0; j < 4; j++) for (let i = 0; i < 6; i++) {
      const [u, v, du, dv] = [(i + (j % 2) * 0.5) / 6, j / 4, 1 / 12, 0.125];
      cell(i % 2 ? a : b, [u, v + dv], [u + du, v], [u + 2 * du, v + dv], [u + du, v + 2 * dv]);
      cell(base, [u + du * 0.55, v + dv], [u + du, v + dv * 0.55], [u + du * 1.45, v + dv], [u + du, v + dv * 1.45]);
    }
    if (k === 4) for (let j = 0; j < 5; j++) for (let i = 0; i < n; i++) cell(j % 2 ? a : b, [i / n, (j + 0.95) / 5], [(i + 0.5) / n, (j + 0.1) / 5], [(i + 1) / n, (j + 0.95) / 5]);
    if (k === 5) for (let i = 0; i < n; i++) if (i % 2) cell(i % 4 === 1 ? a : b, [i / n, 0], [(i + 1) / n, 0], [(i + 1) / n, 1], [i / n, 1]);
    if (k === 6) for (let j = 0; j < 6; j++) for (let i = 0; i < n; i++) {
      const v = (j + (i % 4 < 2 ? i % 2 : 2 - (i % 2)) * 0.33) / 6;
      if (j % 2 === 0) cell(a, [i / n, v], [(i + 1.04) / n, v], [(i + 1.04) / n, v + 0.11], [i / n, v + 0.11]);
      else cell(b, [i / n, v + 0.03], [(i + 1.04) / n, v + 0.03], [(i + 1.04) / n, v + 0.07], [i / n, v + 0.07]);
    }
    if (k === 7) for (let j = 0; j < 5; j++) for (let i = 0; i < 6; i++) {
      const [x, y] = coneAt((i + 0.5) / 6, (j + 0.5) / 5);
      pen.disc((i + j) % 2 ? a : b, x, y, 0.028 + j * 0.008, 0.055);
    }
    if (k === 8) for (const s of [-1, 1]) for (let i = -6; i < 10; i++) pen.stroke(s > 0 ? a : b, 0.045, (c) => {
      for (let q = 0; q <= 8; q++) c.lineTo(...coneAt(Math.max(-0.1, Math.min(1.1, 0.5 + s * ((i + q * 0.5) / 7 - 0.5))), q / 8));
    });
    // Rings and ribs of the weaving
    if (fine) for (let j = 1; j < 12; j++) pen.stroke(withAlpha(dark, 0.55), 0.014, (c) => rim(j / 12).forEach((p) => c.lineTo(...p)));
    if (fine) for (let i = 1; i < 8; i++) pen.line(withAlpha(dark, 0.4), 0.012, coneAt(i / 8, 0), coneAt(i / 8, 1));
    cell(withAlpha(look.ink, 0.17), [0.76, 0], [1, 0], [1, 1.05], [0.76, 1.05]);
  });
  for (const [v, w] of [[0.985, 0.075], [0.03, 0.06]]) {
    pen.stroke(deep(look, dark, 0.5), w + 0.03, (c) => rim(v).forEach((p) => c.lineTo(...p)));
    pen.stroke(dark, w, (c) => rim(v).forEach((p) => c.lineTo(...p)));
  }
  pen.ball(deep(look, dark, 0.45), 0, -TALL - 0.005, 0.17, 0.05, 0, 0.03);
}

// ── In the water ─────────

interface River {
  stage: Stage;
  water: string;
  glint: string;
  cane: (k: number) => Cane;
  wear: (k: number, change?: Partial<Wear>) => Wear;
  size: number;
  /** How much there is to catch */
  haul: number;
  n: number;
  own: readonly number[];
}

/** Shows only what is above the water line at y = 0 */
const afloat = (pen: Pen, draw: () => void) => pen.clip((c) => {
  c.moveTo(-6, -8);
  c.lineTo(6, -8);
  c.lineTo(6, 0);
  c.quadraticCurveTo(0, 0.05, -6, 0);
}, draw);

function rings(pen: Pen, { glint, water }: River, x: number, w: number, y = 0) {
  const { look } = pen;
  pen.disc(deep(look, water, 0.24), x, y + 0.045, w * 1.04, 0.075);
  for (const [k, a] of [[1, 1], [1.45, 0.75], [1.95, 0.45]]) pen.stroke(lerpColor(water, glint, a), 0.03, (c) => c.ellipse(x, y + 0.04, w * k, 0.07 * k, 0, 0.25 + k * 0.12, Math.PI * (1.02 - k * 0.05)));
}

const DEEP = 1.38;
/** Someone who stands in the river up to the waist */
function wader(pen: Pen, river: River, wear: Wear, x: number, pose: Partial<Pose>, extra: Extras = {}, mirror = false, size = DEEP) {
  const low = wear.child ? 0.36 : 0.44;
  afloat(pen, () => person(pen, wear, x, size * low, size, posed({ ...STAND, face: 1 }, pose), extra, mirror));
  rings(pen, river, x, 0.2 * size);
}

const LIFT: Partial<Pose> = { hands: [[0.06, -1.04], [0.3, -0.98]], neck: [-0.03, -0.78], mood: 'laugh' };

type Scene = (pen: Pen, river: River) => void;

const shoe = (pen: Pen, color: string, trim: string) => {
  pen.blob(color, [[-0.26, 0.24], [-0.24, -0.34], [0.06, -0.34], [0.08, -0.04], [0.36, 0.04], [0.42, 0.24]]);
  pen.line(trim, 0.06, [-0.26, 0.26], [0.42, 0.26]);
  for (const y of [-0.2, -0.08]) pen.line(trim, 0.035, [-0.04, y], [0.1, y + 0.03]);
  pen.disc(deep(pen.look, color, 0.6), -0.09, -0.35, 0.14, 0.04);
};
const drop = (pen: Pen, color: string, x: number, y: number, r = 0.03) => pen.blob(color, [[x, y - r * 2], [x + r, y], [x, y + r], [x - r, y]], 0);

/** A basket swung up, with something below it */
function liftedBasket(pen: Pen, river: River, x: number, y: number, k: number, turn: number, below: (pen: Pen) => void) {
  pen.at(x, y, river.size, (p) => {
    below(p);
    drawBasket(p, river.cane(k), true);
  }, turn);
}

const SCENES: readonly Scene[] = [
  // An old shoe
  (pen, river) => {
    const { stage, wear, glint } = river;
    liftedBasket(pen, river, 0.36, -0.66, 0, 0.28, (p) => p.at(0.02, 0.25, 0.72, (q) => shoe(q, stage.coal, stage.gold), 0.4));
    wader(pen, river, wear(0, { legs: 'trousers' }), -0.5, { ...LIFT, mood: 'open' });
    for (const [x, y] of [[0.3, -0.16], [0.42, -0.06], [0.16, -0.1]]) drop(pen, glint, x, y, 0.035);
    rings(pen, river, 0.28, 0.26);
  },
  // A frog that sings
  (pen, river) => {
    const { stage, wear, haul } = river;
    const { look, green } = stage;
    liftedBasket(pen, river, 0.46, -0.94, 1, 0.12, () => undefined);
    wader(pen, river, wear(0, { legs: 'skirt', hat: 'turban' }), -0.42, { ...LIFT, hands: [[0.1, -1.12], [0.32, -1.08]] });
    rings(pen, river, 0.48, 0.46);
    pen.ball(deep(look, green, 0.12), 0.48, -0.0, 0.44, 0.1);
    pen.at(0.48, -0.02, 0.62, (p) => drawFrog(p, stage, light(look, green, 0.22), stage.tint(58, 82, 60), true));
    if (haul > 0.4) for (const [x, y] of [[1.0, -0.6], [1.16, -0.86]]) {
      pen.disc(stage.coal, x, y, 0.06, 0.045, -0.3);
      pen.line(stage.coal, 0.026, [x + 0.05, y], [x + 0.05, y - 0.22], [x + 0.14, y - 0.16]);
    }
  },
  // A very large fish with a smaller basket
  (pen, river) => {
    const { stage, wear, cane } = river;
    const { look } = stage;
    const body = stage.at(river.n);
    afloat(pen, () => {
      pen.at(0.52, -0.5, 1.95, (p) => drawFish(p, stage, body, distinct(body, [stage.gold, look.pale], 80), 7), 1.42, true);
      pen.limb(body, [[0.6, -0.62], [0.36, -0.42], [0.16, -0.52]], [0.1, 0.09, 0.05]);
    });
    pen.at(0.04, -0.36, 0.52, (p) => drawBasket(p, cane(3), true), -0.12);
    pen.limb(distinct(body, [stage.gold, look.pale], 80), [[0.66, -0.4], [0.36, -0.26], [0.1, -0.44]], [0.1, 0.1, 0.05]);
    rings(pen, river, 0.56, 0.44);
    wader(pen, river, wear(0, { style: 6, legs: 'trousers' }), -0.78, { hands: [[-0.22, -0.98], [0.24, -0.96]], arms: [-1, 1], mood: 'open' });
    pen.at(-1.34, 0.12, river.size * 0.9, (p) => drawBasket(p, cane(1)), -1.3);
  },
  // One has caught the neighbour
  (pen, river) => {
    const { wear, cane, size } = river;
    const other = wear(1, { style: 3, legs: 'trousers', cloth: 1 });
    afloat(pen, () => person(pen, other, 0.5, 0.5, DEEP, posed(STAND, { hands: [[-0.3, -0.72], [0.3, -0.72]], arms: [1, -1], mood: 'open' })));
    // The basket sits around the middle, the head looks out at the top
    pen.at(0.5, 0.04, 0.62 + size * 0.12, (p) => {
      p.ctx.scale(1.16, 0.72);
      drawBasket(p, cane(2));
    });
    for (const s of [-1, 1]) pen.limb(other.skin, [[0.5 + s * 0.2, -0.62], [0.5 + s * 0.42, -0.5], [0.5 + s * 0.52, -0.78]], [0.05, 0.045, 0.035]);
    rings(pen, river, 0.5, 0.5);
    wader(pen, river, wear(0, { legs: 'skirt', style: 2 }), -0.56, { hands: [[0.02, -0.72], [0.36, -0.66]], mood: 'laugh' });
  },
  // Hippos hold their mouths open as a joke
  (pen, river) => {
    const { stage, own } = river;
    hippo(pen, river, -0.5, 1);
    if (river.haul > 0.3) hippo(pen, river, 0.62, 0.78);
    pen.at(-0.5, -0.22, 0.34, (p) => drawBird(p, stage.at(river.n + 2), stage.look.pale, stage.gold), 0, own[2] < 0.5);
  },
  // An arm goes in from above and feels around
  (pen, river) => {
    const { wear, cane, size, stage, haul } = river;
    const wearer = wear(0, { legs: 'trousers', hat: 'straw', hatColor: stage.gold });
    pen.at(0.26, 0.05, size, (p) => afloat(p, () => drawBasket(p, cane(0))));
    rings(pen, river, 0.26, 0.5 * size);
    wader(pen, river, wearer, -0.44, { hip: [-0.04, -0.44], neck: [0.12, -0.76], hands: [[0.4, -0.94 - (size - 1) * 0.9], [0.3, -0.62]], arms: [1, 1], mood: 'puff' });
    if (haul > 0.35) for (const [k, x] of [0.92, 1.2].entries()) pen.at(x, -0.3 - k * 0.24, 0.4, (p) => drawFish(p, stage, stage.at(river.n + k), stage.look.pale, river.n + k), -0.8 + k * 0.5);
  },
  // Fish jump out of a basket as fast as they come in
  (pen, river) => {
    const { wear, stage, haul, n } = river;
    const { look } = stage;
    const count = Math.round(2 + haul * 4);
    for (let i = 0; i < count; i++) {
      const t = -2.7 + (i / Math.max(1, count - 1)) * 2.3;
      const [x, y] = polar(0.72, t, 0.4, -0.72 - river.size * 0.5);
      pen.at(x, y, 0.42, (p) => drawFish(p, stage, stage.at(n + i), distinct(stage.at(n + i), [look.pale, stage.gold], 80), n + i * 3), t + 1.5);
    }
    pen.at(0.4, -0.28, river.size * 0.82, (p) => drawBasket(p, river.cane(0), true), 0.06);
    rings(pen, river, 0.36, 0.34);
    wader(pen, river, wear(0, { child: true, legs: 'shorts', style: 4 }), -0.44, { hip: [0, -0.35], neck: [0, -0.62], hands: [[0.28, -0.44], [0.34, -0.36]], mood: 'laugh' }, {}, false, 1.5);
  },
  // Grandmother keeps the best fish in the boat, a child wears its basket
  (pen, river) => {
    const { wear, stage, cane, n } = river;
    const { look } = stage;
    const wood = light(look, stage.brown, 0.12);
    afloat(pen, () => person(pen, wear(0, { legs: 'skirt', hat: 'scarf', hair: lerpColor(look.ink, look.pale, 0.8) }), -0.62, -0.1, 1.2, posed(SIT, { hands: [[0.14, -0.2], [0.26, -0.52]], mood: 'smile' }), { held: [null, (p) => p.line(wood, 0.035, [0.02, -0.34], [0.12, 0.46])] }));
    for (let i = 0; i < 2 + river.haul * 3; i++) pen.at(0.02 + i * 0.17, -0.24 - (i % 2) * 0.1, 0.52, (p) => drawFish(p, stage, stage.at(n + i), look.pale, n + i), -0.5 - i * 0.25);
    const small = wear(1, { child: true, legs: 'shorts' });
    afloat(pen, () => person(pen, small, 0.98, 0.06, 1.05, posed(CHEER, { hip: [0, -0.35], neck: [0, -0.62], hands: [[-0.2, -0.86], [0.2, -0.86]] })));
    pen.at(0.98, -0.72, 0.4, (p) => drawBasket(p, cane(4), true));
    const hull = (c: Ctx) => {
      c.moveTo(-1.42, -0.42);
      c.quadraticCurveTo(-0.9, -0.16, 0, -0.16);
      c.quadraticCurveTo(0.95, -0.16, 1.5, -0.42);
      c.quadraticCurveTo(1.2, 0.16, 0.6, 0.18);
      c.lineTo(-0.6, 0.18);
      c.quadraticCurveTo(-1.16, 0.16, -1.42, -0.42);
    };
    pen.form(wood, hull);
    pen.clip(hull, () => {
      for (let i = 0; i < 15; i++) pen.facet(i % 2 ? look.pale : stage.at(n), [-1.4 + i * 0.2, 0.02], [-1.3 + i * 0.2, -0.13], [-1.2 + i * 0.2, 0.02]);
    });
    rings(pen, river, 0.04, 0.96, 0.13);
  },
];

function hippo(pen: Pen, river: River, x: number, size: number) {
  const { stage } = river;
  const { look } = stage;
  const hide = look.single ? stage.at(0) : lerpColor(stage.tint(285, 48, 16), look.ink, 0.08);
  const gum = look.single ? light(look, hide, 0.55) : stage.tint(352, 68, 52);
  pen.at(x, 0, size, (p) => afloat(p, () => {
    p.blob(hide, [[-0.5, 0.2], [-0.46, -0.6], [-0.34, -0.98], [0, -1.08], [0.34, -0.98], [0.46, -0.6], [0.5, 0.2]]);
    for (const s of [-1, 1]) {
      p.ball(hide, s * 0.36, -1.12, 0.1, 0.12, s * 0.3);
      p.disc(gum, s * 0.36, -1.12, 0.05, 0.07, s * 0.3);
    }
    // The upper jaw is thrown back
    p.blob(gum, [[-0.42, -0.06], [-0.46, -0.66], [0, -0.86], [0.46, -0.66], [0.42, -0.06], [0, 0.06]]);
    p.disc(deep(look, gum, 0.42), 0, -0.36, 0.24, 0.24);
    p.blob(hide, [[-0.52, -0.62], [-0.44, -0.88], [-0.16, -0.94], [0.16, -0.94], [0.44, -0.88], [0.52, -0.62], [0.2, -0.7], [-0.2, -0.7]]);
    for (const s of [-1, 1]) {
      p.disc(deep(look, hide, 0.6), s * 0.2, -0.84, 0.05, 0.03);
      p.arc(deep(look, hide, 0.75), 0.035, s * 0.27, -1.0, 0.06, Math.PI + 0.2, TAU - 0.2);
      p.box(look.pale, s * 0.3 - 0.05, -0.69, 0.1, 0.13, 0.03);
      p.box(look.pale, s * 0.27 - 0.055, -0.25, 0.11, 0.2, 0.04);
    }
    p.blob(light(look, gum, 0.2), [[-0.2, -0.02], [-0.18, -0.2], [0, -0.26], [0.18, -0.2], [0.2, -0.02]]);
    p.blob(hide, [[-0.54, 0.14], [-0.5, -0.1], [-0.26, -0.03], [0, 0], [0.26, -0.03], [0.5, -0.1], [0.54, 0.14]]);
  }));
  rings(pen, river, x, 0.52 * size);
}

function reeds(pen: Pen, stage: Stage, own: readonly number[]) {
  const { look, green, brown } = stage;
  for (let i = 0; i < 7; i++) {
    const [x, lean] = [-0.34 + i * 0.11, (i - 3) * 0.05 + (own[0] - 0.5) * 0.2];
    const tall = 0.6 + ((i * 3) % 5) * 0.11;
    pen.limb(i % 2 ? green : light(look, green, 0.2), [[x, 0], [x + lean * 0.4, -tall * 0.6], [x + lean * 1.6, -tall]], [0.035, 0.03, 0.006], 0.016);
    if (i % 3 === 1) {
      pen.line(green, 0.025, [x + 0.05, 0], [x + 0.05 + lean, -tall - 0.1]);
      pen.limb(brown, [[x + 0.05 + lean * 0.9, -tall], [x + 0.05 + lean, -tall - 0.24]], [0.045, 0.045], 0.016);
    }
  }
}

// scheme-mode: semantic — bg tints the river, foregrounds for baskets, fish and cloth
export const fishingBasketRiver: PatternGenerator = {
  name: 'fishing-basket-river',
  displayName: 'Fishing Basket River',
  description:
    'People fish with tall woven baskets in a warm brown river, and each lifts a surprise: a shoe, a singing frog, a very large fish with a smaller basket of its own, the neighbour. The hippos hold their mouths open as a joke.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const basketSize = getParam(options, paramDefs, 'basketSize');
    const haul = getParam(options, paramDefs, 'catch');
    const flow = getParam(options, paramDefs, 'river');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.172, 31);
    const [slideX, slideY, firstScene, firstCane, hue] = rolls(forkRand(rand), 5);
    const stage = stageFor(ctx, options, colors, unit, 0.024);
    const { pen, halfX, halfY, look, tint, own: rollAt } = stage;
    const { ink, pale, single, night } = look;

    const PLACE = 2.75 + (basketSize - 1) * 0.8;
    const ROW = 2.05 + (basketSize - 1) * 1.1;
    const [offX, offY] = [(slideX - 0.5) * PLACE, 0.55 + (slideY - 0.5) * 1.2];
    const order = orderOf(SCENES.length, firstScene);
    const warm = pick([38, 44, 34], hue);
    const waters = [0, 1, 2].map((i) => ground(stage, warm + i * 3, [64, 58, 69][i], [27, 22, 31][i], 40));
    const glint = single ? lerpColor(ink, pale, night ? 0.8 : 1) : lerpColor(tint(46, night ? 62 : 82, 66), pale, night ? 0 : 0.2);
    const canes = single ? [0.92, 0.7, 0.4].map((by) => lerpColor(ink, pale, by)) : [tint(42, 78, 52), tint(36, 66, 50), tint(46, 88, 46)];
    pen.flat(waters[0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    // Wide flat bands of water with the low sun on them
    const step = 0.52;
    for (const j of placesIn(halfY, offY, step, 0.5)) {
      const [phase, tone] = rollAt(2, j, 70001);
      pen.form(waters[wrap(Math.floor(tone * 3) + j, 3)], (c) => {
        const y = offY + j * step;
        c.moveTo(-halfX - 0.2, y + step + 0.2);
        for (let x = -halfX - 0.2; x <= halfX + 0.5; x += 0.3) c.lineTo(x, y + Math.sin((x - offX) * 0.9 * flow + phase * 6.3) * 0.09);
        c.lineTo(halfX + 0.6, y + step + 0.2);
        c.closePath();
      }, 0);
    }
    for (const j of placesIn(halfY, offY, 0.23, 0.2)) for (const i of placesIn(halfX, offX, 1.5 / flow, 1)) {
      const [a, b, c] = rollAt(3, j, i, 71);
      if (c < 0.28 + flow * 0.24) pen.disc(lerpColor(waters[1], glint, 0.25 + b * 0.55), offX + ((i + a) * 1.5) / flow, offY + (j + b * 0.6) * 0.23, 0.12 + b * 0.36, 0.017 + b * 0.012);
    }

    for (const row of placesIn(halfY, offY, ROW, 2.6)) {
      const base = offY + row * ROW;
      const shift = offX + wrap(row * 0.5, 1) * PLACE;
      // The sun lies on the water
      for (const i of placesIn(halfX, shift + PLACE * 0.5, PLACE * 3, 1)) {
        const x = shift + PLACE * 0.5 + i * PLACE * 3;
        const sun = single ? glint : tint(30, night ? 60 : 70, 72);
        for (let k = 0; k < 7; k++) pen.disc(k % 2 ? glint : sun, x + (k % 2 ? 0.05 : -0.04), base - 1.0 + k * 0.13, 0.62 - Math.abs(k - 2.5) * 0.11, 0.045);
      }
      for (const i of placesIn(halfX, shift, PLACE, 1)) {
        const own = rollAt(4, row, i, 3);
        const x = shift + (i + 0.5) * PLACE + (own[1] - 0.5) * 0.5;
        const y = base - 0.55 + own[2] * 0.2;
        if (own[3] < 0.62) {
          pen.disc(deep(look, waters[1], 0.24), x, y, 0.52, 0.08);
          pen.at(x, y + 0.02, 0.95 + own[2] * 0.35, (p) => reeds(p, stage, own));
        }
      }
      for (const i of placesIn(halfX, shift, PLACE, 2)) {
        const own = rollAt(5, row, i);
        const n = i * 3 + row * 7;
        const river: River = {
          stage,
          water: waters[1],
          glint,
          size: basketSize,
          haul,
          n,
          own,
          cane: (k) => {
            const at = n + k * 2 + Math.floor(firstCane * 40);
            const base = canes[wrap(at, canes.length)];
            const a = distinct(base, [stage.at(at), stage.red, stage.coal, ink, pale], 95);
            const b = distinct(base, [stage.at(at + 2), stage.coal, stage.blue, pale, ink].filter((color) => color !== a), 95);
            return { base, dark: single ? lerpColor(ink, pale, 0.3) : tint(26, 38, 46), a, b, kind: at };
          },
          wear: (k, change = {}) => {
            const wear = stage.wearAt(n * 5 + k, waters[1]);
            return { ...wear, sleeve: 0.45, ...change };
          },
        };
        const x = shift + i * PLACE + (own[0] - 0.5) * 0.2;
        pen.at(x, base + (own[1] - 0.5) * 0.24, 1, (p) => SCENES[order[wrap(i + row * 3, order.length)]](p, river), 0, own[4] < 0.5);
      }
      // Fish pass by in front
      for (const i of placesIn(halfX, shift, PLACE, 1)) {
        const own = rollAt(5, row, i, 4);
        if (own[0] > haul) continue;
        const [x, y] = [shift + (i + 0.45 + own[1] * 0.3) * PLACE, base + 0.42 + own[2] * 0.2];
        const color = stage.at(i * 3 + row);
        pen.at(x, y, 0.5, (p) => {
          p.disc(deep(look, waters[1], 0.22), 0, 0.22, 0.56, 0.07);
          drawFish(p, stage, color, distinct(color, [pale, stage.gold], 80), i * 5 + row * 3);
        }, (own[3] - 0.5) * 0.3, own[4] < 0.5);
      }
    }
    ctx.restore();
  },
};
