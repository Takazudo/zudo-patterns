import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hillSize', label: 'Hill Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ribs', label: 'Ribs', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'farmLife', label: 'Farm Life', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

/** A small dog, sitting or on the run, turned to the right */
function drawDog(pen: Pen, { look }: Kit, fur: string, band: string, runs = false) {
  const dark = deep(look, fur, 0.38);
  if (runs) {
    pen.limb(fur, [[-0.36, -0.42], [-0.56, -0.56], [-0.62, -0.72]], [0.06, 0.045, 0.025]);
    pen.limb(dark, [[-0.28, -0.32], [-0.5, -0.2], [-0.62, -0.08]], [0.08, 0.05, 0.04]);
    pen.limb(dark, [[0.22, -0.34], [0.42, -0.24], [0.6, -0.18]], [0.07, 0.045, 0.04]);
    pen.blob(fur, [[-0.42, -0.42], [-0.2, -0.54], [0.14, -0.52], [0.34, -0.56], [0.36, -0.34], [0.1, -0.26], [-0.26, -0.26]]);
    pen.limb(fur, [[-0.28, -0.34], [-0.36, -0.18], [-0.48, -0.02]], [0.1, 0.055, 0.045]);
    pen.limb(fur, [[0.26, -0.36], [0.4, -0.18], [0.52, -0.06]], [0.085, 0.05, 0.045]);
  } else {
    pen.limb(fur, [[-0.24, -0.1], [-0.44, -0.18], [-0.46, -0.4]], [0.06, 0.05, 0.025]);
    pen.blob(fur, [[-0.3, -0.01], [-0.3, -0.26], [-0.02, -0.58], [0.2, -0.6], [0.24, -0.3], [0.2, -0.01]]);
    pen.limb(fur, [[0.14, -0.4], [0.2, -0.04]], [0.075, 0.055]);
  }
  pen.at(runs ? 0.42 : 0.16, runs ? -0.68 : -0.74, 1, (p) => {
    p.limb(band, [[-0.12, 0.13], [0.1, 0.14]], [0.045, 0.045]);
    p.blob(fur, [[-0.2, -0.04], [-0.12, -0.19], [0.08, -0.2], [0.2, -0.08], [0.36, -0.03], [0.36, 0.08], [0.14, 0.12], [-0.12, 0.13]]);
    p.blob(dark, [[-0.1, -0.18], [-0.26, -0.06], [-0.24, 0.14], [-0.12, 0.12], [-0.03, -0.08]]);
    p.disc(look.ink, 0.37, -0.03, 0.042, 0.034);
    p.disc(look.ink, 0.1, -0.06, 0.028);
    p.arc(look.ink, 0.02, 0.24, 0.0, 0.08, 0.5, 2);
  });
}

function drawSheep(pen: Pen, { look }: Kit, wool: string, grazes = false) {
  const face = lerpColor(look.ink, look.pale, 0.2);
  for (const x of [-0.24, -0.1, 0.14, 0.26]) pen.limb(face, [[x, -0.2], [x, -0.02]], [0.03, 0.028]);
  pen.blob(wool, [[-0.44, -0.36], [-0.36, -0.58], [-0.14, -0.66], [0.12, -0.67], [0.34, -0.56], [0.42, -0.36], [0.28, -0.18], [0, -0.14], [-0.28, -0.18]]);
  if (pen.pixel > 34) for (const [x, y] of [[-0.24, -0.46], [0, -0.52], [0.22, -0.44], [-0.12, -0.3], [0.12, -0.3]]) pen.arc(deep(look, wool, 0.25), 0.028, x, y, 0.065, 0.4, 4.6);
  pen.at(0.44, grazes ? -0.18 : -0.58, 1, (p) => {
    p.ball(face, -0.13, -0.04, 0.08, 0.035, -0.4);
    p.blob(face, [[-0.1, -0.12], [0.06, -0.12], [0.16, 0.06], [0.1, 0.15], [-0.02, 0.12], [-0.1, 0]]);
    p.blob(wool, [[-0.13, -0.1], [-0.04, -0.2], [0.08, -0.15], [0.05, -0.06], [-0.08, -0.05]]);
    p.disc(look.pale, 0.03, -0.01, 0.022);
  }, grazes ? 0.7 : 0);
}

function drawGoat(pen: Pen, { look, line, tint }: Kit, fur: string) {
  for (const x of [-0.3, 0.14]) pen.limb(deep(look, fur, 0.28), [[x, -0.4], [x + 0.03, -0.02]], [0.06, 0.035]);
  pen.limb(fur, [[-0.42, -0.62], [-0.54, -0.76]], [0.06, 0.03]);
  pen.blob(fur, [[-0.46, -0.6], [-0.2, -0.76], [0.2, -0.72], [0.36, -0.5], [0.16, -0.32], [-0.36, -0.34]]);
  for (const x of [-0.38, 0.22]) pen.limb(fur, [[x, -0.42], [x, -0.03]], [0.075, 0.04]);
  pen.limb(fur, [[0.22, -0.6], [0.42, -0.84]], [0.14, 0.1]);
  for (const k of [0, 0.08]) pen.limb(tint(40, 78, 30), [[0.4 + k, -0.96], [0.32 + k, -1.12], [0.16 + k, -1.18]], [0.032, 0.026, 0.01]);
  pen.blob(fur, [[0.32, -0.98], [0.5, -0.98], [0.72, -0.8], [0.68, -0.7], [0.48, -0.74], [0.34, -0.84]]);
  pen.blob(deep(look, fur, 0.25), [[0.36, -0.94], [0.2, -0.86], [0.24, -0.76], [0.38, -0.84]]);
  pen.disc(line, 0.52, -0.87, 0.028);
  pen.limb(deep(look, fur, 0.2), [[0.58, -0.7], [0.55, -0.56]], [0.035, 0.012]);
}

/** A pen at the middle of the picture, and half of the picture's size in its units. The caller restores the context. */
function stageOf(ctx: Ctx, { width, height }: PatternOptions, look: Look, unit: number, rim = 0.026) {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

interface Farm extends Kit {
  thread: string;
  water: string;
  meadow: string;
  steel: string;
}

/** One hill of cloth; its foot is far below, its top at y = -high */
interface Mound {
  wide: number;
  high: number;
  cloth: string;
  /** 0 ribs along the outline, 1 down from the top, 2 and 3 across to one side */
  kind: number;
  lean: number;
}

const crestOf = ({ wide, high, lean }: Mound, x: number) => {
  const u = Math.max(-1, Math.min(1, x / wide - lean * 0.16 * (1 - (x / wide) ** 2)));
  return -high * Math.cos((u * Math.PI) / 2) ** 0.85;
};
const tiltOf = (mound: Mound, x: number) => Math.atan((crestOf(mound, x + 0.05) - crestOf(mound, x - 0.05)) / 0.1);

function hill(pen: Pen, { look }: Farm, mound: Mound, gap: number, foot: number) {
  const { wide, high, cloth, kind } = mound;
  const outline = (c: Ctx) => {
    c.moveTo(-wide, foot);
    for (let i = -14; i <= 14; i++) c.lineTo((i / 14) * wide, crestOf(mound, (i / 14) * wide));
    c.lineTo(wide, foot);
    c.closePath();
  };
  pen.form(deep(look, cloth, 0.34), outline, 0.034);
  const lines: Dot[][] = [];
  if (kind === 0) for (let y = gap * 0.7; y < high + foot; y += gap) lines.push(Array.from({ length: 17 }, (_, i): Dot => [((i - 8) / 8) * wide * 1.02, crestOf(mound, ((i - 8) / 8) * wide) * (1 - y * 0.12) + y]));
  else if (kind === 1) for (let i = -Math.ceil(wide / gap); i <= wide / gap; i++) lines.push([0, 0.2, 0.5, 0.8, 1.1].map((t): Dot => [i * gap * (0.94 + 0.55 * t * t) + Math.sin(t * 3) * 0.05, -high - 0.05 + t * (high + foot)]));
  else {
    const way = kind === 2 ? 1 : -1;
    for (let i = -Math.ceil((wide * 1.9) / gap); i <= (wide * 1.5) / gap; i++) lines.push([0, 0.25, 0.5, 0.75, 1].map((t): Dot => [way * (i * gap + t * t * wide * 0.85), -high - 0.05 + t * (high + foot)]));
  }
  const bright = light(look, cloth, 0.12);
  const shine = light(look, cloth, 0.42);
  pen.clip(outline, () => {
    pen.stroke(bright, gap * 0.66, (c) => {
      for (const line of lines) traceSmooth(c, line, false);
    });
    const off = gap * 0.16;
    pen.stroke(shine, gap * 0.13, (c) => {
      for (const line of lines) traceSmooth(c, line.map(([x, y]): Dot => (kind === 0 ? [x, y - off] : [x - off, y])), false);
    });
  });
}

/** A row of stitches along a line */
function stitches(pen: Pen, color: string, points: readonly Dot[], long = 0.07, gap = 0.05, width = 0.026) {
  let left = 0;
  pen.stroke(color, width, (c) => {
    for (let i = 0; i < points.length - 1; i++) {
      const [a, b] = [points[i], points[i + 1]];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      let at = left;
      for (; at < length; at += long + gap) {
        c.moveTo(...between(a, b, Math.max(0, at) / length));
        c.lineTo(...between(a, b, Math.min(length, at + long) / length));
      }
      left = at - length;
    }
  });
}

function tractor(pen: Pen, farm: Farm, color: string, wear: Wear) {
  const { coal, gold, look, steel } = farm;
  drawPerson(pen, wear, { hip: [-0.16, -0.36], neck: [-0.13, -0.62], hands: [[0.08, -0.48], [0.1, -0.46]], feet: [[0.06, -0.2], [0.08, -0.18]], legs: [1, 1], face: 1, mood: 'smile' });
  pen.line(steel, 0.03, [0.12, -0.42], [0.06, -0.54]);
  pen.box(coal, 0.28, -0.62, 0.05, 0.2, 0.01, 0.018);
  pen.poly(color, [[-0.32, -0.38], [0.04, -0.38], [0.1, -0.44], [0.46, -0.4], [0.5, -0.16], [-0.26, -0.16]]);
  for (const x of [0.2, 0.28, 0.36]) pen.line(deep(look, color, 0.4), 0.02, [x, -0.36], [x, -0.24]);
  for (const [x, r] of [[-0.18, 0.21], [0.38, 0.13]]) {
    pen.ball(coal, x, -r, r);
    pen.disc(gold, x, -r, r * 0.52);
    for (let i = 0; i < 5; i++) pen.disc(coal, ...polar(r * 0.33, i * 1.257, x, -r), r * 0.08);
  }
}

function house(pen: Pen, { look, gold, brown }: Farm, wall: string, roof: string, w: number, h: number) {
  pen.box(wall, -w / 2, -h, w, h);
  pen.poly(roof, [[-w * 0.62, -h], [0, -h - w * 0.6], [w * 0.62, -h]]);
  pen.box(brown, -w * 0.12, -h * 0.55, w * 0.24, h * 0.55, 0, 0.012);
  for (const x of [-0.34, 0.2]) pen.box(lerpColor(gold, look.pale, 0.2), x * w, -h * 0.72, w * 0.17, h * 0.26, 0, 0.01);
}

// ── What lies on a hill. The pen stands on the ground, turned with the slope or not. ─────────

interface Site {
  /** Turned with the slope */
  turns?: boolean;
  /** Share of the way from the crest */
  low?: number;
  draw: (pen: Pen, farm: Farm, mound: Mound, wear: Wear, k: number, busy: boolean) => void;
}

const SITES: readonly Site[] = [
  { // Ploughs along a rib
    turns: true,
    low: 0.3,
    draw: (pen, farm, _, wear, k) => {
      const { colors, red, thread, brown } = farm;
      tractor(pen, farm, wrap(k, 2) ? red : colorAt(farm, k + 1), wear);
      // A trailer with reels of thread
      pen.line(brown, 0.03, [-0.36, -0.2], [-0.52, -0.2]);
      pen.box(brown, -1.02, -0.28, 0.52, 0.12, 0.02);
      for (const [i, x] of [-0.9, -0.64].entries()) {
        pen.box(colors[wrap(k + i, colors.length)], x - 0.08, -0.5, 0.16, 0.18, 0.02);
        for (const y of [-0.53, -0.33]) pen.box(thread, x - 0.11, y, 0.22, 0.05, 0.02, 0.016);
      }
      for (const x of [-0.9, -0.64]) pen.ball(farm.coal, x, -0.09, 0.09);
    },
  },
  { // The button is a pond
    low: 0.62,
    draw: (pen, farm, _, wear, k, busy) => {
      const { look, water, thread, gold, red } = farm;
      const rim = distinct(_.cloth, [colorAt(farm, k + 2), look.pale], 90);
      shadow(pen, 0.03, 0.05, 0.74, 0.34);
      pen.ball(rim, 0, 0, 0.72, 0.33);
      pen.ball(deep(look, rim, 0.25), 0, 0.01, 0.58, 0.245, 0, 0.018);
      pen.disc(water, 0, 0.03, 0.55, 0.215);
      for (const [x, y] of [[-0.3, -0.04], [0.24, 0.12], [-0.12, 0.15]]) pen.line(light(look, water, 0.6), 0.018, [x, y], [x + 0.16, y]);
      // The four holes are islands with the thread as a bridge
      for (const s of [-1, 1]) {
        pen.line(thread, 0.06, [s * 0.1 - 0.13, 0.08], [s * 0.1 + 0.1, -0.05]);
        for (const [x, y] of [[-0.13, 0.08], [0.1, -0.05]]) pen.ball(deep(look, rim, 0.6), s * 0.1 + x, y, 0.045, 0.025, 0, 0.012);
      }
      pen.at(-0.36, 0.06, 0.24, (p) => drawBird(p, look.pale, lerpColor(look.pale, look.ink, 0.2), gold));
      if (busy) drawPerson(pen, { ...wear, hat: 'straw', hatColor: gold }, { hip: [0.62, -0.18], neck: [0.63, -0.44], hands: [[0.42, -0.34], [0.4, -0.32]], feet: [[0.4, 0.0], [0.44, 0.03]], legs: [1, 1], face: -1, mood: 'shut' }, { held: [null, (p) => {
        p.line(farm.brown, 0.02, [0.05, 0.05], [-0.3, -0.26]);
        p.line(thread, 0.012, [-0.3, -0.26], [-0.32, 0.32]);
        p.disc(red, -0.32, 0.32, 0.03);
      }] });
    },
  },
  { // The patch is a village
    turns: true,
    low: 0.86,
    draw: (pen, farm, mound, _, k) => {
      const { look, thread, red, gold } = farm;
      const cloth = distinct(mound.cloth, [colorAt(farm, k + 1), colorAt(farm, k + 3), look.pale], 90);
      const patch: Dot[] = [[-0.8, -0.4], [-0.3, -0.5], [0.3, -0.5], [0.8, -0.4], [0.84, 0.12], [0.3, 0.06], [-0.3, 0.06], [-0.84, 0.12]];
      pen.poly(cloth, patch);
      pen.clip((c) => { for (const p of patch) c.lineTo(...p); }, () => {
        for (let i = -9; i < 10; i++) pen.line(light(look, cloth, 0.3), 0.03, [i * 0.1, -0.6], [i * 0.1, 0.2]);
        for (let j = 0; j < 8; j++) pen.line(withAlpha(deep(look, cloth, 0.4), 0.5), 0.022, [-0.9, -0.5 + j * 0.1], [0.9, -0.5 + j * 0.1]);
      });
      stitches(pen, thread, [...patch, patch[0]].map(([x, y]): Dot => [x * 1.04, (y + 0.18) * 1.1 - 0.18]), 0.08, 0.06, 0.032);
      const roofs = [red, colorAt(farm, k), deep(look, red, 0.3)];
      for (const [i, [x, y, w, h]] of ([[-0.55, -0.22, 0.26, 0.2], [0.58, -0.2, 0.28, 0.22], [-0.3, -0.02, 0.3, 0.24], [0.36, 0, 0.28, 0.2]] as const).entries()) pen.at(x, y, 1, (p) => house(p, farm, look.pale, roofs[i % 3], w, h));
      // The church has a tower
      pen.at(0.02, -0.12, 1, (p) => {
        house(p, farm, look.pale, roofs[2], 0.3, 0.24);
        p.box(look.pale, -0.22, -0.46, 0.15, 0.46);
        p.poly(roofs[0], [[-0.25, -0.46], [-0.145, -0.84], [-0.04, -0.46]]);
        p.disc(gold, -0.145, -0.87, 0.026);
        p.box(look.ink, -0.175, -0.4, 0.06, 0.1, [0.03, 0.03, 0, 0], 0);
      });
    },
  },
  { // The zip opens a valley
    low: 0.16,
    draw: (pen, farm, _, __, k, busy) => {
      const { look, meadow, steel, gold } = farm;
      const edge = (s: number): Dot[] => [[s * 0.42, -0.02], [s * 0.4, 0.2], [s * 0.26, 0.46], [s * 0.1, 0.68], [0, 0.78]];
      const open: Dot[] = [...edge(-1), ...edge(1).reverse().slice(1), [0.2, -0.1], [-0.2, -0.1]];
      const tape = colorAt(farm, k + 2);
      for (const s of [-1, 1]) pen.limb(tape, edge(s), [0.12, 0.12, 0.12, 0.11, 0.07]);
      pen.line(tape, 0.2, [0, 0.78], [0, 1.4]);
      pen.blob(meadow, open, 0.02);
      pen.clip((c) => traceSmooth(c, open), () => {
        pen.disc(light(look, meadow, 0.3), 0.12, 0.42, 0.34, 0.22);
        pen.limb(farm.water, [[-0.1, -0.1], [0.05, 0.1], [-0.06, 0.3], [0.02, 0.6]], [0.03, 0.04, 0.05, 0.03], 0);
      });
      for (const s of [-1, 1]) for (let i = 0; i <= 11; i++) {
        const points = edge(s);
        const t = (i / 11) * 3.9;
        const [x, y] = between(points[Math.floor(t)], points[Math.floor(t) + 1], t % 1);
        pen.box(steel, x - 0.045, y - 0.018, 0.09, 0.036, 0.01, 0.012);
      }
      for (let y = 0.9; y < 1.4; y += 0.07) pen.box(steel, -0.05, y, 0.1, 0.034, 0.01, 0.012);
      pen.poly(gold, [[-0.09, 0.76], [0.09, 0.76], [0.06, 0.92], [-0.06, 0.92]]);
      pen.limb(gold, [[0, 0.88], [0.05, 1.08]], [0.03, 0.045]);
      const wool = lerpColor(look.pale, look.ink, 0.03);
      pen.at(-0.14, 0.38, 0.4, (p) => drawSheep(p, farm, wool, true));
      pen.at(0.12, 0.16, 0.36, (p) => drawSheep(p, farm, wool), 0, true);
      if (busy) for (const [i, [x, y]] of ([[0.62, 0.42], [0.95, 0.6], [-0.66, 0.5]] as const).entries()) pen.at(x, y, 0.46, (p) => drawSheep(p, farm, i === 1 ? lerpColor(look.ink, look.pale, 0.35) : wool, i === 2), 0.1, i === 2);
    },
  },
  { // Combs the slope in the evening
    turns: true,
    low: 0.34,
    draw: (pen, farm, mound, wear, _, busy) => {
      const { brown, look, gold } = farm;
      // Fresh and smooth where he has been
      for (let i = 0; i < 6; i++) pen.curve(light(look, mound.cloth, 0.6), 0.028, [[-1.2, 0.06 + i * 0.075], [-0.7, 0.0 + i * 0.07], [-0.1, 0.0 + i * 0.07]]);
      drawPerson(pen, { ...wear, hat: 'straw', hatColor: gold }, { hip: [0.36, -0.44], neck: [0.27, -0.75], hands: [[0.12, -0.37], [0.18, -0.48]], feet: [[0.24, 0], [0.54, 0]], legs: [1, 1], face: -1, mood: 'puff' });
      pen.line(brown, 0.034, [0.3, -0.72], [-0.12, 0.12]);
      pen.at(-0.06, 0.16, 1, (p) => {
        p.box(gold, -0.05, -0.22, 0.1, 0.52, 0.03);
        for (let i = 0; i < 8; i++) p.line(gold, 0.03, [-0.04, -0.19 + i * 0.065], [-0.2, -0.18 + i * 0.065]);
      });
      if (busy) pen.at(0.86, 0.02, 0.42, (p) => drawDog(p, farm, look.pale, farm.red), 0, true);
    },
  },
  { // The seam is the road
    turns: true,
    low: 0.5,
    draw: (pen, farm, mound, wear, k, busy) => {
      const { look, thread, coal, red } = farm;
      const wide = mound.wide * 0.86;
      const line = (dy: number) => Array.from({ length: 13 }, (_, i): Dot => [((i - 6) / 6) * wide, dy + ((i - 6) / 6) ** 2 * wide * 0.32]);
      pen.curve(deep(look, mound.cloth, 0.55), 0.26, line(0.02));
      pen.curve(light(look, mound.cloth, 0.1), 0.2, line(0.01));
      for (const dy of [-0.05, 0.075]) stitches(pen, thread, line(dy), 0.08, 0.06, 0.028);
      // A cyclist with eggs, and a cart
      pen.at(-0.42, 0.02, 1, (p) => {
        for (const x of [-0.2, 0.22]) {
          p.stroke(coal, 0.03, (c) => c.arc(x, -0.13, 0.13, 0, TAU));
          for (let i = 0; i < 3; i++) p.line(coal, 0.01, polar(0.12, i * 1.05, x, -0.13), polar(-0.12, i * 1.05, x, -0.13));
        }
        p.line(red, 0.03, [-0.2, -0.13], [-0.07, -0.3], [0.17, -0.3], [0.02, -0.12], [-0.07, -0.3]);
        p.line(red, 0.03, [0.22, -0.13], [0.16, -0.4]);
        drawPerson(p, wear, { hip: [-0.09, -0.4], neck: [0.02, -0.68], hands: [[0.17, -0.44], [0.18, -0.42]], feet: [[0.06, -0.08], [-0.02, -0.03]], legs: [-1, -1], face: 1, mood: 'smile' });
        p.box(farm.gold, -0.42, -0.4, 0.2, 0.13, 0.02);
        for (const x of [-0.37, -0.32, -0.27]) p.ball(look.pale, x, -0.41, 0.032, 0.04, 0, 0.01);
      });
      if (busy) pen.at(0.52, 0.03, 0.56, (p) => drawGoat(p, farm, wrap(k, 2) ? look.pale : lerpColor(farm.brown, look.pale, 0.4)));
    },
  },
  { // Spools and a thimble are the barn yard
    low: 0.3,
    draw: (pen, farm, _, wear, k, busy) => {
      const { look, steel, thread, gold } = farm;
      pen.at(0.52, 0.02, 1, (p) => {
        const cap = (c: Ctx) => {
          c.moveTo(-0.24, 0);
          c.lineTo(-0.19, -0.46);
          c.bezierCurveTo(-0.17, -0.7, 0.17, -0.7, 0.19, -0.46);
          c.lineTo(0.24, 0);
          c.closePath();
        };
        p.form(steel, cap);
        p.clip(cap, () => {
          for (let i = 0; i < 30; i++) p.disc(deep(look, steel, 0.4), -0.2 + (i % 6) * 0.08 + (Math.floor(i / 6) % 2) * 0.04, -0.54 + Math.floor(i / 6) * 0.085, 0.02);
        });
        p.box(gold, -0.27, -0.07, 0.54, 0.08, 0.03);
        p.box(look.ink, -0.07, -0.18, 0.14, 0.18, [0.07, 0.07, 0, 0], 0.014);
      });
      for (const [i, [x, y]] of ([[-0.36, 0], [0.02, 0.04], [-0.17, -0.38]] as const).entries()) pen.at(x, y, 1, (p) => {
        const tone = colorAt(farm, k + i * 2);
        p.box(tone, -0.13, -0.34, 0.26, 0.3, 0.03);
        for (let j = 0; j < 5; j++) p.line(light(look, tone, 0.4), 0.016, [-0.12, -0.28 + j * 0.055], [0.12, -0.3 + j * 0.055]);
        for (const dy of [-0.38, -0.05]) p.box(thread, -0.17, dy, 0.34, 0.06, 0.02, 0.018);
      });
      if (busy) drawPerson(pen, { ...wear, legs: 'skirt' }, { hip: [-0.8, -0.44], neck: [-0.78, -0.76], hands: [[-0.58, -0.6], [-0.54, -0.42]], feet: [[-0.88, 0], [-0.72, 0]], face: 1, mood: 'smile' }, { held: [null, (p) => {
        p.box(gold, -0.06, 0, 0.15, 0.12, 0.02);
      }] });
    },
  },
  { // Needles carry the line
    low: 0.12,
    draw: (pen, farm, _, wear, k, busy) => {
      const { steel, look, colors, thread, coal } = farm;
      const spots: Dot[] = [[-0.86, 0.34], [0, 0], [0.86, 0.34]];
      const tops = spots.map(([x, y]): Dot => [x, y - 0.92]);
      for (const [x, y] of spots) {
        pen.limb(steel, [[x, y], [x, y - 0.5], [x, y - 1]], [0.01, 0.032, 0.028]);
        pen.limb(look.ink, [[x, y - 0.95], [x, y - 0.86]], [0.011, 0.011], 0);
      }
      for (const i of [0, 1]) {
        const at = (t: number): Dot => [mix(tops[i][0], tops[i + 1][0], t), mix(tops[i][1], tops[i + 1][1], t) + Math.sin(t * Math.PI) * 0.2];
        pen.curve(coal, 0.022, [0, 0.25, 0.5, 0.75, 1].map(at));
        // Sheets on the line, birds on top
        if (i === 0) for (const t of [0.32, 0.56]) pen.poly(t < 0.4 ? thread : colors[wrap(k, colors.length)], [at(t), at(t + 0.2), [at(t + 0.2)[0] + 0.03, at(t + 0.2)[1] + 0.24], [at(t)[0] + 0.03, at(t)[1] + 0.27]]);
        else for (const t of [0.3, 0.45, 0.62]) pen.at(...at(t), 0.17, (p) => drawBird(p, look.ink, coal, farm.gold), 0, t > 0.5);
      }
      if (busy) drawPerson(pen, { ...wear, child: true }, { hip: [-0.36, -0.29], neck: [-0.36, -0.58], hands: [[-0.54, -0.78], [-0.2, -0.82]], feet: [[-0.43, 0.14], [-0.29, 0.12]], face: 0, mood: 'laugh' });
    },
  },
];

/** A pin with a round head stands for a tree */
function pin(pen: Pen, { look, steel }: Farm, x: number, y: number, h: number, color: string) {
  pen.line(steel, 0.03, [x, y], [x, y - h]);
  pen.ball(color, x, y - h - 0.09, 0.12);
  pen.disc(light(look, color, 0.6), x - 0.04, y - h - 0.13, 0.03);
}

// scheme-mode: semantic — bg for the sky, foregrounds for the cloth of the hills and all that lies on them
export const corduroyHillFarms: PatternGenerator = {
  name: 'corduroy-hill-farms',
  displayName: 'Corduroy Hill Farms',
  description:
    'Hills of corduroy with thick ribs: tractors drive along them, a button is a pond, a patch is a village with a church, a seam is the road, a zip opens a valley full of sheep and a farmer combs the slope in the evening.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hillSize = getParam(options, paramDefs, 'hillSize');
    const ribs = getParam(options, paramDefs, 'ribs');
    const farmLife = getParam(options, paramDefs, 'farmLife');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const kit = kitOf(look);
    const { tint, colors } = kit;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.27, 44) * hillSize;
    const [slideX, slideY, firstSite, firstTone, firstKind] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.024);

    const farm: Farm = {
      ...kit,
      thread: lerpColor(pale, tint(44, 80), single ? 0 : 0.2),
      water: tint(205, night ? 52 : 62, 50),
      meadow: tint(110, night ? 38 : 52, 42),
      steel: lerpColor(pale, ink, 0.26),
    };
    // Cloth of a middle brightness, so that ribs can be lighter and darker
    const cloths = single
      ? [0.3, 0.52, 0.4, 0.64].map((by) => lerpColor(ink, pale, night ? by : by + 0.12))
      : colors.map((color) => {
        const { h, s, l } = rgbToHsl(...hexToRgb(color));
        return rgbToHex(...hslToRgb(h, Math.min(s, 52), Math.max(night ? 30 : 38, Math.min(night ? 46 : 60, l))));
      });
    const gap = Math.max(0.15 / ribs, 5 / unit / ribs ** 0.6);

    const PLACE = 2.36;
    const ROW = 1.02;
    const SKY = 0.95;
    const GROUP = 3;
    const offX = (slideX - 0.5) * PLACE;
    const offY = 0.35 + (slideY - 0.5) * 0.8;
    const height = GROUP * ROW + SKY;
    const sky = night ? lerpColor(bg, tint(230, 26), 0.4) : lerpColor(tint(32, 86, 60), bg, 0.35);
    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (let group = Math.floor((-halfY - offY) / height) - 1; offY + group * height - 1.8 < halfY; group++) {
      const base = offY + group * height;
      if (base + height + 0.6 < -halfY) continue;
      // The evening above the hills; the cloth of the hills before ends in a cut edge
      const top = base - SKY - 1.1;
      const teeth = 0.22;
      const start = Math.floor((-halfX - offX) / teeth) - 1;
      const sun = placeAt(group, 77777)();
      const area = (c: Ctx) => {
        c.moveTo(offX + start * teeth, base + 0.8);
        for (let i = start; i * teeth + offX < halfX + teeth; i++) {
          c.lineTo(offX + i * teeth, top);
          c.lineTo(offX + (i + 0.5) * teeth, top + 0.13);
        }
        c.lineTo(halfX + teeth, base + 0.8);
        c.closePath();
      };
      pen.form(sky, area, 0.03);
      pen.clip(area, () => {
        const [sx, sy] = [(sun - 0.5) * 5, base - 0.94];
        const glow = tint(night ? 48 : 30, night ? 78 : 74, 70);
        for (const r of [1.05, 0.78]) pen.disc(withAlpha(glow, 0.22), sx, sy, r);
        pen.disc(glow, sx, sy, 0.5);
        for (let i = Math.floor((-halfX - offX) / 1.9) - 1; i * 1.9 + offX < halfX + 1; i++) {
          const [a, b, c] = rolls(placeAt(group, i, 88888), 3);
          const [x, y] = [offX + (i + a) * 1.9, top + 0.42 + b * 0.36];
          // Clouds of cotton wool
          for (const [dx, dy, r] of [[-0.3, 0.03, 0.12], [-0.12, -0.05, 0.17], [0.1, -0.02, 0.15], [0.28, 0.04, 0.1]]) pen.disc(night ? lerpColor(sky, pale, 0.26) : lerpColor(pale, sky, 0.2), x + dx, y + dy, r * (0.8 + c * 0.4));
        }
      });
      for (let r = 0; r < GROUP; r++) {
        const row = group * GROUP + r;
        const ground = base + r * ROW;
        const shift = offX + wrap(row, 2) * PLACE * 0.5;
        const [from, to] = [Math.floor((-halfX - shift) / PLACE) - 1, Math.ceil((halfX - shift) / PLACE) + 1];
        for (let i = from; i <= to; i++) {
          const own = rolls(placeAt(row, i), 9);
          const x = shift + i * PLACE + (own[0] - 0.5) * 0.3;
          const k = i * 3 + row * 2;
          const mound: Mound = {
            wide: 1.62 + own[1] * 0.34,
            high: 1.12 + own[2] * 0.4,
            cloth: cloths[wrap(i * 2 + row * 3 + Math.floor(firstTone * 7), cloths.length)],
            kind: wrap(i + row * 2 + Math.floor(firstKind * 4), 4),
            lean: own[3] * 2 - 1,
          };
          if (Math.abs(x) > halfX + mound.wide + 0.1 || ground - mound.high - 1.4 > halfY) continue;
          pen.at(x, ground, 1, (p) => {
            const busy = own[4] < farmLife;
            // Trees stand behind the crest
            for (const [j, t] of [-0.62, -0.5, 0.44, 0.56, 0.7].entries()) if (rolls(placeAt(row, i, j), 1)[0] < farmLife * 0.75) pin(p, farm, t * mound.wide, crestOf(mound, t * mound.wide) + 0.06, 0.26 + (j % 3) * 0.09, tint([140, 120, 24, 150, 6][wrap(j + k, 5)], night ? 46 : 42, 50));
            hill(p, farm, mound, gap, ROW + 1.1);
            const { turns = false, low = 0.3, draw } = SITES[wrap(k + Math.floor(firstSite * SITES.length), SITES.length)];
            const lx = (own[5] - 0.5) * 0.5;
            const wear = wearOf(look, wearAt(row, i), mound.cloth, colors);
            p.at(lx, crestOf(mound, lx) + low, 0.92, (q) => draw(q, farm, mound, wear, k, busy), turns ? tiltOf(mound, lx) * 0.8 : 0, own[6] < 0.5);
          });
        }
      }
    }
    ctx.restore();
  },
};
