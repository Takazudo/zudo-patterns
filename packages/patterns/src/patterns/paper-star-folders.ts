import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'starSize', label: 'Star Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'folds', label: 'Folds', min: 0.6, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'folders', label: 'Folders', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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
const posed = (base: Pose, change: Partial<Pose>): Pose => ({ ...base, ...change });

/** A person with the feet at (x, y) */
const person = (pen: Pen, wear: Wear, x: number, y: number, size: number, pose: Pose, extra: Extras = {}, mirror = false) =>
  pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), 0, mirror);

function drawDog(pen: Pen, { look }: Kit, fur: string, spot: string) {
  for (const x of [-0.28, 0.2]) pen.limb(deep(look, fur, 0.25), [[x, -0.36], [x + 0.06, -0.02]], [0.06, 0.045]);
  pen.limb(fur, [[-0.36, -0.46], [-0.56, -0.58], [-0.6, -0.78]], [0.05, 0.045, 0.02]);
  pen.blob(fur, [[-0.42, -0.5], [-0.1, -0.58], [0.26, -0.6], [0.34, -0.4], [0.1, -0.26], [-0.34, -0.28]]);
  pen.disc(spot, -0.12, -0.45, 0.13, 0.09);
  for (const x of [-0.36, 0.28]) pen.limb(fur, [[x, -0.38], [x, -0.03]], [0.07, 0.05]);
  pen.blob(fur, [[0.2, -0.86], [0.4, -0.94], [0.56, -0.8], [0.8, -0.7], [0.76, -0.6], [0.44, -0.58], [0.22, -0.62]]);
  pen.blob(spot, [[0.24, -0.9], [0.34, -0.86], [0.32, -0.6], [0.18, -0.56], [0.12, -0.72]]);
  pen.disc(look.ink, 0.79, -0.69, 0.05);
  pen.disc(look.ink, 0.52, -0.77, 0.03);
}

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

// ── Printed paper ─────────

interface Paper {
  color: string;
  mark: string;
  print: number;
}
type Print = (pen: Pen, mark: string) => void;
/** Each print fills the square from -1 to 1 */
const PRINTS: readonly Print[] = [
  (pen, mark) => { for (let i = 0; i < 72; i++) pen.disc(mark, -0.96 + (i % 9) * 0.24 + (Math.floor(i / 9) % 2) * 0.12, -0.9 + Math.floor(i / 9) * 0.25, 0.055); },
  (pen, mark) => { for (let i = -5; i <= 5; i++) pen.flat(mark, i * 0.2 - 0.045, -1, 0.09, 2); },
  (pen, mark) => { for (const flip of [0, 1]) for (let i = -4; i <= 4; i++) pen.flat(withAlpha(mark, 0.55), ...((flip ? [-1, i * 0.25 - 0.06, 2, 0.12] : [i * 0.25 - 0.06, -1, 0.12, 2]) as [number, number, number, number])); },
  (pen, mark) => { for (let j = -4; j <= 4; j++) pen.line(mark, 0.055, ...Array.from({ length: 17 }, (_, i): Dot => [-1 + i * 0.125, j * 0.24 + (i % 2 ? 0.1 : 0)])); },
  (pen, mark) => { // Small flowers
    for (let i = 0; i < 30; i++) {
      const [x, y] = [-0.9 + (i % 6) * 0.36 + (Math.floor(i / 6) % 2) * 0.18, -0.84 + Math.floor(i / 6) * 0.42];
      for (let k = 0; k < 5; k++) pen.disc(mark, ...polar(0.075, k * 1.257, x, y), 0.05);
    }
  },
  (pen, mark) => { for (let i = 0; i < 40; i++) for (const r of [0.13, 0.06]) pen.arc(mark, 0.032, -0.9 + (i % 7) * 0.3 + (Math.floor(i / 7) % 2) * 0.15, -0.8 + Math.floor(i / 7) * 0.32, r, Math.PI, TAU); },
  (pen, mark) => { for (let i = 0; i < 49; i++) { const [x, y] = [-0.94 + (i % 7) * 0.3, -0.9 + Math.floor(i / 7) * 0.3]; pen.facet(mark, [x - 0.09, y + 0.08], [x + 0.09, y + 0.08], [x, y - 0.09]); } },
  (pen, mark) => { // Leaves
    for (let i = 0; i < 49; i++) pen.disc(mark, -0.94 + (i % 7) * 0.31, -0.9 + Math.floor(i / 7) * 0.3, 0.115, 0.045, i % 2 ? 0.8 : -0.8);
  },
  (pen, mark) => { for (let i = -6; i <= 6; i++) pen.line(mark, i % 2 ? 0.1 : 0.04, [i * 0.2 - 1, -1], [i * 0.2 + 1, 1]); },
];

/** Paper in an outline, and light or dark folds on it */
function sheet(pen: Pen, paper: Paper, points: readonly Dot[], fold = 0) {
  const { look, pixel } = pen;
  pen.poly(paper.color, points);
  const trace = (c: Ctx) => {
    for (const point of points) c.lineTo(...point);
    c.closePath();
  };
  if (pixel > 14) pen.clip(trace, () => PRINTS[wrap(paper.print, PRINTS.length)](pen, paper.mark));
  if (fold) pen.poly(fold > 0 ? withAlpha(look.pale, Math.min(0.8, fold)) : withAlpha(look.ink, Math.min(0.8, -fold)), points, 0);
}

// ── Stars with a radius of one ─────────

const FORMS = 11;
/** Points of a star: how far out and how far in, and where the first point is */
function burst(pen: Pen, paper: Paper, count: number, inner: number, turn: number, fold: number, outer = 1) {
  const tip = (k: number) => polar(outer, turn + (k / count) * TAU);
  const dent = (k: number) => polar(inner, turn + ((k + 0.5) / count) * TAU);
  sheet(pen, paper, Array.from({ length: count * 2 }, (_, k) => (k % 2 ? dent((k - 1) / 2) : tip(k / 2))));
  for (let k = 0; k < count; k++) {
    // Each point has one side in the light and one in the dark
    pen.poly(withAlpha(pen.look.ink, 0.27 * fold), [[0, 0], tip(k), dent(k)], 0);
    pen.poly(withAlpha(pen.look.pale, 0.2 * fold), [[0, 0], tip(k), dent(k - 1)], 0);
    pen.line(deep(pen.look, paper.color, 0.5), 0.022, [0, 0], tip(k));
    pen.line(deep(pen.look, paper.color, 0.35), 0.016, [0, 0], dent(k));
  }
}

function star(pen: Pen, form: number, a: Paper, b: Paper, fold: number) {
  const { look } = pen;
  const up = -Math.PI / 2;
  const shade = (points: Dot[], by: number) => pen.poly(by > 0 ? withAlpha(look.pale, 0.24 * by * fold) : withAlpha(look.ink, -0.27 * by * fold), points, 0);
  switch (wrap(form, FORMS)) {
    case 0: burst(pen, a, 5, 0.46, up, fold); break;
    case 1: // Eight kites, in two papers by turns
      for (let k = 0; k < 8; k++) {
        const [tip, l, r] = [polar(1, up + k * 0.7854), polar(0.55, up + (k - 0.5) * 0.7854), polar(0.55, up + (k + 0.5) * 0.7854)];
        sheet(pen, k % 2 ? a : b, [[0, 0], l, tip, r]);
        shade([[0, 0], tip, r], -1);
        shade([[0, 0], l, tip], 0.6);
      }
      break;
    case 2: // Four long points, four short ones behind
      burst(pen, b, 4, 0.36, up + 0.7854, fold, 0.74);
      burst(pen, a, 4, 0.27, up, fold);
      break;
    case 3: burst(pen, a, 9, 0.6, up, fold); break;
    case 4: // Twelve slim points in two layers
      burst(pen, b, 6, 0.3, up + 0.5236, fold, 0.92);
      burst(pen, a, 6, 0.3, up, fold);
      break;
    case 5: // Eight sheets, each put into the next one
      for (let k = 0; k < 8; k++) {
        const t = up + k * 0.7854;
        const points: Dot[] = [polar(0.3, t - 0.4), polar(1, t), polar(0.62, t + 0.62), polar(0.3, t + 0.4)];
        sheet(pen, k % 2 ? a : b, points);
        shade([points[0], points[1], points[3]], -1);
      }
      sheet(pen, a, Array.from({ length: 8 }, (_, k) => polar(0.33, up + (k + 0.5) * 0.7854)), 0.3);
      break;
    case 6: { // One long strip in pleats
      const points = Array.from({ length: 40 }, (_, k) => polar(k % 2 ? 0.86 : 1, up + (k / 40) * TAU));
      sheet(pen, a, points);
      for (let k = 0; k < 40; k++) shade([[0, 0], points[k], points[(k + 1) % 40]], k % 2 ? -1 : 0.8);
      burst(pen, b, 10, 0.34, up, fold, 0.5);
      break;
    }
    case 7: { // Woven from four strips
      for (let k = 0; k < 8; k++) {
        const t = up + (k + 0.5) * 0.7854;
        const points: Dot[] = [polar(0.46, t - 0.36), polar(1, t - 0.1), polar(0.46, t + 0.36)];
        sheet(pen, k % 2 ? a : b, points);
        shade([points[1], points[2], polar(0.4, t)], -1);
      }
      for (let k = 0; k < 4; k++) {
        const [x, y] = [k % 2 ? 0 : -0.42, k > 1 ? 0 : -0.42];
        const points: Dot[] = [[x, y], [x + 0.42, y], [x + 0.42, y + 0.42], [x, y + 0.42]];
        sheet(pen, (k === 0 || k === 3) ? a : b, points);
        shade([points[0], points[1], points[2]], k % 2 ? -0.7 : 0.7);
      }
      break;
    }
    case 8: // Seven leaning points
      for (let k = 0; k < 7; k++) {
        const t = up + k * 0.8976;
        const points: Dot[] = [[0, 0], polar(0.52, t - 0.5), polar(1, t), polar(0.46, t + 0.36)];
        sheet(pen, k % 2 ? a : b, points);
        shade([[0, 0], points[2], points[3]], -1);
        shade([[0, 0], points[1], points[2]], 0.6);
      }
      break;
    case 9:
      burst(pen, b, 10, 0.62, up + 0.314, fold);
      burst(pen, a, 5, 0.36, up, fold, 0.74);
      break;
    default: // Six slim diamonds, and small ones between them
      for (let k = 0; k < 6; k++) sheet(pen, b, [[0, 0], polar(0.44, up + (k + 0.28) * 1.0472), polar(0.66, up + (k + 0.5) * 1.0472), polar(0.44, up + (k + 0.72) * 1.0472)], -0.12);
      for (let k = 0; k < 6; k++) {
        const t = up + k * 1.0472;
        const points: Dot[] = [[0, 0], polar(0.54, t - 0.25), polar(1, t), polar(0.54, t + 0.25)];
        sheet(pen, a, points);
        shade([[0, 0], points[2], points[3]], -1);
        shade([[0, 0], points[1], points[2]], 0.6);
      }
  }
}

/** Finished stars talk to each other */
function gossip(pen: Pen, stage: Stage, color: string, look: number, open: boolean) {
  const back = light(stage.look, color, 0.5);
  const line = distinct(back, [stage.look.ink, stage.look.pale], 90);
  pen.ball(back, 0, 0, 0.31, 0.29);
  for (const s of [-1, 1]) {
    pen.disc(line, s * 0.1 + look * 0.05, -0.05, 0.035, 0.05);
    pen.disc(withAlpha(stage.tint(350, 60), 0.55), s * 0.19 + look * 0.03, 0.05, 0.045, 0.03);
  }
  if (open) pen.ball(deep(stage.look, stage.red, 0.4), look * 0.06, 0.1, 0.05, 0.06, 0, 0);
  else pen.arc(line, 0.03, look * 0.05, 0.04, 0.09, 0.3, 2.84);
}

// ── The people at the table. The table top is at y = 0, the person stands behind it at x = 0. ─────────

interface Seat {
  stage: Stage;
  wear: Wear;
  paper: (k: number) => Paper;
  size: number;
  fold: number;
  n: number;
}
interface Job {
  /** Behind the table */
  who: (pen: Pen, seat: Seat) => void;
  /** On the table and in the hands */
  work: (pen: Pen, seat: Seat) => void;
}
const TALL = 2.15;
/** Children have no grey hair */
const young = (look: Look, wear: Wear, n: number): Wear => ({ ...wear, child: true, hair: distinct(wear.skin, [look.hairs[wrap(n, look.hairs.length)], ...look.hairs, look.ink], 60) });
const folder = (pen: Pen, wear: Wear, pose: Partial<Pose>, extra: Extras = {}) =>
  pen.at(0, wear.child ? 0.72 : 1.0, wear.child ? 1.95 : TALL, (p) => drawPerson(p, wear, posed(STAND, pose), extra));
/** A hand over what it holds */
const hand = (pen: Pen, skin: string, x: number, y: number, side: number, turn = 0) => pen.at(x, y, 1, (p) => {
  p.ball(skin, 0, 0, 0.09, 0.08);
  for (let k = 0; k < 3; k++) p.limb(skin, [[-side * 0.03, -0.05 + k * 0.05], [-side * 0.14, -0.05 + k * 0.045]], [0.026, 0.022], 0.018);
}, turn);
/** An arm in its sleeve, from the shoulder to a hand */
const reach = (pen: Pen, wear: Wear, from: Dot, to: Dot, side: number) => {
  const joint = elbow(from, to, 0.42, 0.4, side);
  pen.limb(wear.top, [from, joint, between(joint, to, 0.72)], [0.1, 0.085, 0.075]);
  pen.limb(wear.skin, [between(joint, to, 0.7), to], [0.055, 0.05]);
};

function paperFrog(pen: Pen, stage: Stage, paper: Paper) {
  sheet(pen, paper, [[-0.42, 0], [-0.2, -0.22], [0, -0.06], [0.2, -0.22], [0.42, 0]], -0.2);
  sheet(pen, paper, [[-0.24, -0.06], [-0.16, -0.4], [0, -0.56], [0.16, -0.4], [0.24, -0.06]]);
  pen.poly(withAlpha(stage.look.ink, 0.24), [[0, -0.56], [0.16, -0.4], [0.24, -0.06], [0, -0.06]], 0);
  for (const s of [-1, 1]) {
    pen.ball(stage.look.pale, s * 0.12, -0.46, 0.075);
    pen.disc(stage.look.ink, s * 0.12, -0.46, 0.035);
  }
  pen.arc(stage.look.ink, 0.03, 0, -0.3, 0.09, 0.3, 2.8);
}

function scissors(pen: Pen, stage: Stage) {
  for (const s of [-1, 1]) {
    pen.poly(lerpColor(stage.look.ink, stage.look.pale, 0.72), [[-0.02, s * 0.02], [0.42, s * 0.1], [0.1, -s * 0.03]]);
    pen.stroke(stage.red, 0.05, (c) => c.ellipse(-0.2, -s * 0.1, 0.12, 0.075, -s * 0.4, 0, TAU));
  }
  pen.disc(stage.coal, 0, 0, 0.03);
}

const JOBS: readonly Job[] = [
  { // Another fold
    who: (pen, { wear }) => folder(pen, wear, { hands: [[-0.17, -0.5], [0.17, -0.5]], nod: 0.04 }),
    work: (pen, { stage, wear, paper }) => {
      const p = paper(0);
      sheet(pen, p, [[-0.52, 0.1], [0, 0.18], [0.54, 0.08], [0.34, -0.12], [-0.36, -0.12]], 0.2);
      sheet(pen, p, [[-0.52, 0.1], [0, 0.18], [0.06, -0.36], [-0.3, -0.2]], -0.18);
      pen.line(stage.look.pale, 0.03, [0, 0.18], [0.06, -0.36]);
      hand(pen, wear.skin, -0.4, -0.1, -1);
      hand(pen, wear.skin, 0.36, -0.04, 1);
    },
  },
  { // This one needs all three hands
    who: (pen, { wear }) => folder(pen, { ...wear, build: 1.15 }, { hands: [[-0.26, -0.72], [0.26, -0.72]], mood: 'laugh' }),
    work: (pen, { wear, paper, size, fold }) => {
      reach(pen, wear, [0.2, -0.52], [0.3, 0.06], -1);
      pen.at(0, -0.22, 0.52 * size, (p) => star(p, 5, paper(1), paper(2), fold));
      hand(pen, wear.skin, -0.45, -0.4, -1, 0.3);
      hand(pen, wear.skin, 0.45, -0.4, 1, -0.3);
      hand(pen, wear.skin, 0.16, 0.06, 1, 1.2);
    },
  },
  { // He has made a frog again
    who: (pen, { stage, wear, n }) => folder(pen, { ...young(stage.look, wear, n), style: 0, hat: 'none' }, { hands: [[-0.2, -0.7], [0.2, -0.7]], mood: 'laugh' }),
    work: (pen, { stage, wear, paper }) => {
      pen.at(0, -0.24, 0.86, (p) => paperFrog(p, stage, { ...paper(0), color: stage.green }));
      hand(pen, wear.skin, -0.33, -0.3, -1);
      hand(pen, wear.skin, 0.33, -0.3, 1);
      pen.at(-0.72, 0.16, 0.6, (p) => paperFrog(p, stage, paper(1)));
      pen.at(0.7, 0.14, 0.52, (p) => paperFrog(p, stage, paper(2)));
    },
  },
  { // Nine points, for the town hall
    who: (pen, { wear }) => folder(pen, { ...wear, hat: 'top' }, { hands: [[-0.3, -0.62], [0.3, -0.62]], mood: 'smile' }),
    work: (pen, { stage, wear, paper, size, fold }) => {
      pen.at(0, 0.02, 0.76 * size, (p) => {
        star(p, 3, paper(0), paper(1), fold);
        p.ball(stage.gold, 0, 0, 0.17);
        p.arc(stage.look.pale, 0.03, 0, 0, 0.11, 0, TAU);
      });
      hand(pen, wear.skin, -0.56 * size, -0.3, -1, 0.2);
      hand(pen, wear.skin, 0.56 * size, -0.3, 1, -0.2);
    },
  },
  { // Paper strips and scissors
    who: (pen, { wear }) => folder(pen, wear, { hands: [[-0.2, -0.56], [0.17, -0.58]], nod: 0.06 }),
    work: (pen, { stage, wear, paper }) => {
      const strip = paper(2);
      const points: Dot[] = [[0.1, -0.12], [-0.4, -0.06], [-0.74, 0.12], [-0.52, 0.34], [-0.3, 0.2], [-0.46, 0.14]];
      pen.limb(strip.color, points, [0.08, 0.08, 0.08, 0.075, 0.07, 0.06]);
      pen.curve(strip.mark, 0.035, points);
      pen.at(0.22, -0.12, 0.92, (p) => scissors(p, stage), Math.PI + 0.1);
      hand(pen, wear.skin, 0.42, -0.14, 1);
      hand(pen, wear.skin, -0.36, -0.1, -1);
    },
  },
  { // Grandmother does it with her eyes shut
    who: (pen, { stage, wear }) => folder(pen, { ...wear, style: 2, hat: 'none', hair: lerpColor(stage.look.ink, stage.look.pale, 0.76), specs: stage.red, build: 1.25 }, { hands: [[-0.16, -0.6], [0.16, -0.6]], mood: 'shut' }),
    work: (pen, { wear, paper, size, fold }) => {
      pen.at(0, -0.18, 0.44 * size, (p) => star(p, 1, paper(0), paper(1), fold));
      hand(pen, wear.skin, -0.34, -0.12, -1);
      hand(pen, wear.skin, 0.34, -0.12, 1);
      for (const [k, x] of [-0.7, 0.72].entries()) pen.at(x, 0.12, 0.24 * size, (p) => star(p, k ? 8 : 0, paper(k + 2), paper(k), fold));
    },
  },
  { // Is it straight?
    who: (pen, { wear }) => folder(pen, wear, { hands: [[-0.26, -0.98], [0.26, -0.98]], arms: [-1, 1], mood: 'open' }),
    work: (pen, { wear, paper, size, fold }) => {
      pen.at(0, -1.66, 0.5 * size, (p) => star(p, 10, paper(1), paper(0), fold), 0.12);
      hand(pen, wear.skin, -0.45, -1.3, -1, 0.7);
      hand(pen, wear.skin, 0.45, -1.3, 1, -0.7);
      for (let k = 0; k < 4; k++) sheet(pen, paper(k), [[-0.4 + k * 0.03, 0.12 - k * 0.07], [0.32 + k * 0.03, 0.12 - k * 0.07], [0.44 + k * 0.03, -0.08 - k * 0.07], [-0.26 + k * 0.03, -0.08 - k * 0.07]]);
    },
  },
  { // The cat has folded something too
    who: (pen, { stage, wear, n }) => folder(pen, young(stage.look, wear, n), { hands: [[-0.16, -0.62], [0.2, -0.6]], mood: 'open' }),
    work: (pen, { stage, wear, paper }) => {
      pen.at(0.64, 0.24, 0.66, (p) => drawCat(p, stage, stage.tint(28, 62, 50), stage.brown));
      sheet(pen, paper(1), [[0.42, 0.26], [0.36, 0.1], [0.56, 0.16], [0.66, 0.02], [0.76, 0.18], [0.92, 0.12], [0.88, 0.28]], -0.14);
      const p = paper(2);
      sheet(pen, p, [[-0.44, 0.12], [0.2, 0.16], [0.02, -0.26], [-0.34, -0.2]]);
      pen.poly(withAlpha(stage.look.ink, 0.22), [[-0.44, 0.12], [0.2, 0.16], [-0.34, -0.2]], 0);
      hand(pen, wear.skin, -0.36, -0.12, -1);
      hand(pen, wear.skin, 0.12, -0.08, 1);
    },
  },
];

// scheme-mode: semantic — walls and night sky from bg, wood from warm tones, foregrounds for printed papers and clothes
export const paperStarFolders: PatternGenerator = {
  name: 'paper-star-folders',
  displayName: 'Paper Star Folders',
  description:
    'In the workshop they fold stars for tonight: one needs all three hands, a boy has made a frog again, a star with nine points is for the town hall, the finished ones hang and gossip, and one has flown off already.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const starSize = getParam(options, paramDefs, 'starSize');
    const fold = getParam(options, paramDefs, 'folds');
    const folders = getParam(options, paramDefs, 'folders');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.142, 26);
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const stage = stageFor(ctx, options, colors, unit, 0.026);
    const { pen, halfX, halfY, look, tint, own: rollAt } = stage;
    const { ink, pale, single, night } = look;

    const PLACE = 2.15;
    const ROW = 4.75;
    const TOP = -1.12;
    const [offX, offY] = [(slideX - 0.5) * PLACE * 2, (slideY - 0.5) * ROW];
    const order = orderOf(JOBS.length, first);
    const walls = [0, 1].map((k) => ground(stage, pick([44, 350, 170], hue) + k * 24, 82 - k * 3, 22 + k * 3, 30));
    const wood = single ? lerpColor(ink, pale, night ? 0.44 : 0.56) : tint(28, night ? 46 : 52, 42);
    const sky = single ? lerpColor(ink, pale, 0.16) : tint(232, night ? 16 : 28, 40);
    const paper = (k: number): Paper => {
      const color = wrap(k, 5) === 3 ? pale : stage.at(k);
      return { color, mark: distinct(color, [wrap(k, 5) === 3 ? stage.at(k + 1) : wrap(k, 3) === 0 ? stage.gold : pale, pale, ink], 100), print: wrap(k * 4 + 1, PRINTS.length) };
    };
    pen.flat(walls[0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (const row of placesIn(halfY, offY, ROW, 5)) {
      const y = offY + row * ROW;
      const wall = walls[wrap(row, 2)];
      pen.flat(wall, -halfX - 0.1, y - ROW + 0.5, halfX * 2 + 0.2, ROW);
      const shift = offX + wrap(row, 2) * PLACE * 0.5;
      const seen = placesIn(halfX, shift, PLACE, 1.4);
      // Wallpaper stripes
      for (const i of placesIn(halfX, shift, PLACE / 4, 0.3)) pen.flat(lerpColor(wall, night ? pale : ink, 0.05), shift + i * (PLACE / 4), y - ROW + 0.5, PLACE / 8, ROW);

      // Windows
      for (const i of placesIn(halfX, shift + PLACE / 2, PLACE * 2, 1.7)) {
        const own = rollAt(12, i, row, 4);
        const [x, w, top] = [shift + PLACE / 2 + i * PLACE * 2, 1.16, y - 3.86];
        pen.box(light(look, wood, 0.4), x - w - 0.12, top - 0.12, w * 2 + 0.24, 2.3, 0.04);
        pen.flat(sky, x - w, top, w * 2, 2.1);
        pen.clip((c) => c.rect(x - w, top, w * 2, 2.1), () => {
          for (let k = 0; k < 4; k++) {
            // The houses wait for the stars
            const [hx, h] = [x - w + k * 0.66, 0.5 + own[k] * 0.4];
            pen.box(lerpColor(sky, ink, 0.45), hx, top + 2.1 - h, 0.56, h, 0, 0);
            pen.facet(lerpColor(sky, ink, 0.45), [hx - 0.06, top + 2.12 - h], [hx + 0.28, top + 1.74 - h], [hx + 0.62, top + 2.12 - h]);
            for (const d of [0.12, 0.34]) pen.flat(stage.gold, hx + d, top + 2.28 - h, 0.11, 0.14);
          }
          for (let k = 0; k < 9; k++) pen.disc(pale, x - w + 0.1 + k * 0.27, top + 0.12 + own[k % 12] * 1.1, 0.022 + own[(k + 4) % 12] * 0.016);
          if (wrap(i + row, 3) === 0) {
            // One has flown off already
            const trail: Dot[] = [[x - 1.2, top + 1.5], [x - 0.6, top + 1.2], [x - 0.36, top + 0.7], [x - 0.7, top + 0.56], [x - 0.7, top + 0.96], [x, top + 0.98], [x + 0.36, top + 0.74]];
            const band = bandOf(trail, trail.map(() => 0.01));
            for (let k = 0; k < 16; k++) pen.line(pale, 0.035, band.at(k / 16, 0), band.at((k + 0.5) / 16, 0));
            pen.at(x + 0.58, top + 0.66, 0.5 * starSize, (p) => {
              star(p, 8, paper(i * 2 + row * 3), paper(i * 2 + row * 3 + 1), fold);
              gossip(p, stage, stage.gold, 1, true);
            }, 0.3);
          }
        });
        for (const [x0, y0, w0, h0] of [[x - 0.035, top, 0.07, 2.1], [x - w, top + 0.96, w * 2, 0.07]]) pen.flat(light(look, wood, 0.4), x0, y0, w0, h0);
        pen.box(light(look, wood, 0.4), x - w - 0.24, top + 2.12, w * 2 + 0.48, 0.13, 0.03);
      }
      // The beam and the finished stars
      pen.box(wood, -halfX - 0.4, y - ROW + 0.42, halfX * 2 + 0.8, 0.24);
      const hung: (() => void)[] = [];
      for (const i of seen) {
        const own = rollAt(6, i, row, 7);
        const n = i * 3 + row * 5;
        const x = shift + (i + 0.5) * PLACE;
        const pair = wrap(i, 2) ? -1 : 1;
        const r = (0.62 + own[0] * 0.16) * starSize;
        const [sx, sy] = [x + pair * 0.22, y - 3.12 + own[1] * 0.26 + wrap(i, 2) * 0.1];
        if (wrap(i, 2) || wrap(i / 2 + row, 3)) pen.line(deep(look, wall, night ? -0.4 : 0.6), 0.025, [sx, y - ROW + 0.6], [sx, sy - r * 0.9]);
        // Nothing hangs before the window through which one has left
        if (wrap(i, 2) || wrap(i / 2 + row, 3)) hung.push(() => pen.at(sx, sy, r, (p) => {
          star(p, wrap(n * 4 + 2, FORMS), paper(n), paper(n + 2), fold);
          gossip(p, stage, paper(n).color, pair, wrap(n, 3) !== 0);
        }, pair * 0.1, false, 0.034));
        const s = 0.27 * starSize;
        const [tx, ty] = [x - pair * 0.74, y - 3.72 + own[2] * 0.16];
        pen.line(deep(look, wall, night ? -0.4 : 0.6), 0.022, [tx, y - ROW + 0.6], [tx, ty - s * 0.9]);
        hung.push(() => pen.at(tx, ty, s, (p) => star(p, wrap(n * 7 + 5, FORMS), paper(n + 3), paper(n + 1), fold), own[3], false, 0.06));
      }

      const seats = seen.map((i) => {
        const own = rollAt(6, i, row);
        const n = i * 5 + row * 3;
        const wear: Wear = { ...stage.wearAt(n, wall), hat: pick(['none', 'band', 'scarf', 'none', 'beret', 'bobble'] as const, own[1]), sleeve: 0.95, legs: 'trousers' };
        const seat: Seat = { stage, wear, paper: (k) => paper(k * 2 + n), size: starSize, fold, n };
        return { x: shift + i * PLACE, job: JOBS[order[wrap(i + row * 3, JOBS.length)]], seat, there: own[0] < folders, n, i };
      });
      for (const { x, job, seat, there } of seats) if (there) pen.at(x, y + TOP, 1, (p) => job.who(p, seat));
      for (const draw of hung) draw();

      // The table
      pen.flat(lerpColor(wall, ink, 0.36), -halfX - 0.1, y + TOP + 0.3, halfX * 2 + 0.2, 1.5);
      pen.box(light(look, wood, 0.24), -halfX - 0.4, y + TOP - 0.06, halfX * 2 + 0.8, 0.48);
      pen.box(wood, -halfX - 0.4, y + TOP + 0.42, halfX * 2 + 0.8, 0.16);
      for (const { x, job, seat, there, n } of seats) {
        pen.box(deep(look, wood, 0.12), x + PLACE / 2 - 0.09, y + TOP + 0.58, 0.18, 1.0);
        if (there) pen.at(x, y + TOP, 1, (p) => job.work(p, seat));
        else pen.at(x, y + TOP + 0.1, 0.34 * starSize, (p) => star(p, wrap(n, FORMS), paper(n), paper(n + 1), fold));
        pen.at(x + PLACE / 2, y + TOP + 0.24, 0.17, (p) => star(p, wrap(n * 3, FORMS), paper(n + 2), paper(n), fold), 0.2, false, 0.09);
      }
      // Under the table and in front of it
      for (const { x, i, n } of seats) {
        const own = rollAt(6, i, row, 9);
        const what = wrap(i + row, 4);
        if (what === 0) {
          for (const [k, dx] of [-0.3, 0, 0.28].entries()) {
            const p = paper(n + k);
            pen.at(x + dx, y + 0.2, 1, (q) => {
              q.box(p.color, -0.13, -1.0 + k * 0.1, 0.26, 0.9);
              q.clip((c) => c.rect(-0.13, -1.0 + k * 0.1, 0.26, 0.9), () => PRINTS[p.print](q, p.mark));
              q.ball(light(look, p.color, 0.5), 0, -1.0 + k * 0.1, 0.13, 0.06);
            }, dx * 0.3);
          }
          pen.poly(stage.brown, [[x - 0.56, y - 0.36], [x + 0.56, y - 0.36], [x + 0.46, y + 0.28], [x - 0.46, y + 0.28]]);
          for (const d of [-0.2, 0, 0.18]) pen.line(light(look, stage.brown, 0.3), 0.04, [x - 0.5, y + d], [x + 0.5, y + d]);
        } else if (what === 2 && own[0] < folders) {
          // Somebody small collects the pieces
          const small = { ...young(look, stage.wearAt(n + 70, lerpColor(wall, ink, 0.36)), n), hat: own[1] < 0.5 ? ('bobble' as const) : ('none' as const) };
          person(pen, small, x - 0.1, y + 0.3, 1.24, posed(WALK, { hands: [[0.28, -0.66], [0.3, -0.52]], mood: 'laugh' }));
          pen.at(x + 0.34, y - 0.48, 0.36 * starSize, (p) => star(p, wrap(n + 3, FORMS), paper(n + 1), paper(n + 4), fold), 0.2);
        } else if (what === 1) pen.at(x, y + 0.26, 0.72, (p) => (own[2] < 0.5 ? drawDog(p, stage, pale, stage.brown) : drawCat(p, stage, stage.coal, pale)), 0, wrap(n, 3) === 0);
        // Snippets
        for (let k = 0; k < 5; k++) pen.poly(paper(n + k).color, Array.from({ length: 3 + (k % 2) }, (_, q) => polar(0.075, q * 1.8 + k, x - 0.9 + k * 0.42, y + 0.06 + own[k] * 0.32)), 0.015);
      }
    }
    ctx.restore();
  },
};
