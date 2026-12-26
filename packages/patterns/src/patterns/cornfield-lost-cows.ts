import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fieldSize', label: 'Field Size', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pathWidth', label: 'Path Width', min: 0.5, max: 0.8, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'wanderers', label: 'Wanderers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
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

/** A pen at the middle of the picture, and half of the picture's size in its units. The caller restores the context. */
function stageOf(ctx: Ctx, { width, height }: PatternOptions, look: Look, unit: number, rim = 0.026) {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

// ── The maze ─────────

/** Cells along one side of a block, which is a maze of its own with one gate to a neighbour */
const BLOCK = 6;
/** Width and depth of a cell */
const [CELL_X, CELL_Y] = [1.3, 1.08];

interface Block {
  /** Open to the right, open to the cell below */
  right: boolean[];
  down: boolean[];
}

/**
 * Every block is a tree of paths. Each block opens to the one on its right or to the one
 * below, so the blocks are a tree as well: one way leads from any place to any other.
 */
function growBlock(rand: Rand): Block {
  const cells = BLOCK * BLOCK;
  const [right, down] = [Array<boolean>(cells).fill(false), Array<boolean>(cells).fill(false)];
  const luck = rolls(rand, cells * 2 + 3);
  const seen = new Set<number>([Math.floor(luck[0] * cells)]);
  const trail = [...seen];
  for (let n = 1; trail.length; n++) {
    const here = trail[trail.length - 1];
    const [x, y] = [here % BLOCK, Math.floor(here / BLOCK)];
    const ways = ([[1, 0], [-1, 0], [0, 1], [0, -1]] as const).filter(([dx, dy]) => {
      const [tx, ty] = [x + dx, y + dy];
      return tx >= 0 && ty >= 0 && tx < BLOCK && ty < BLOCK && !seen.has(ty * BLOCK + tx);
    });
    if (!ways.length) {
      trail.pop();
      continue;
    }
    const [dx, dy] = ways[Math.floor(luck[n % luck.length] * ways.length)];
    const next = (y + dy) * BLOCK + x + dx;
    if (dx) right[dx > 0 ? here : next] = true;
    else down[dy > 0 ? here : next] = true;
    seen.add(next);
    trail.push(next);
  }
  const gate = Math.floor(luck[cells * 2 + 1] * BLOCK);
  if (luck[cells * 2 + 2] < 0.5) right[gate * BLOCK + BLOCK - 1] = true;
  else down[(BLOCK - 1) * BLOCK + gate] = true;
  return { right, down };
}

// ── Cows, one unit long, feet at y = 0, turned to the right ─────────

interface Farm extends Kit {
  horn: string;
  snout: string;
}
interface Hide {
  coat: string;
  patch: string;
  marks: number;
}

const PATCHES: readonly (readonly Dot[])[][] = [
  [[[-0.44, -0.76], [-0.14, -0.74], [-0.18, -0.46], [-0.42, -0.42]], [[0.1, -0.52], [0.3, -0.56], [0.26, -0.3], [0.08, -0.3]]],
  [[[-0.1, -0.8], [0.2, -0.78], [0.16, -0.2], [-0.12, -0.24]]],
  [[[-0.36, -0.62], [-0.22, -0.66], [-0.2, -0.5], [-0.34, -0.48]], [[-0.06, -0.48], [0.08, -0.52], [0.1, -0.36], [-0.04, -0.32]], [[0.18, -0.7], [0.32, -0.7], [0.3, -0.54], [0.18, -0.54]], [[-0.4, -0.36], [-0.26, -0.38], [-0.26, -0.24], [-0.38, -0.24]]],
  [[[-0.5, -0.8], [0.4, -0.8], [0.36, -0.6], [0.06, -0.5], [-0.2, -0.6], [-0.46, -0.44]]],
  [[[0.06, -0.8], [0.44, -0.8], [0.42, -0.2], [0.14, -0.26], [0.18, -0.5]], [[-0.5, -0.5], [-0.34, -0.54], [-0.3, -0.3], [-0.46, -0.26]]],
  [[[-0.5, -0.46], [0.0, -0.4], [0.4, -0.44], [0.36, -0.2], [-0.5, -0.2]]],
];

function cowHead(pen: Pen, { look, line, horn, snout }: Farm, { coat, patch, marks }: Hide, chews: boolean, front: boolean) {
  for (const s of front ? [-1, 1] : [-0.5, 0.7]) {
    pen.limb(horn, [[s * 0.07, -0.13], [s * 0.15, -0.2], [s * 0.12, -0.27]], [0.026, 0.022, 0.01]);
    pen.limb(patch, [[s * 0.1, -0.08], [s * 0.24, -0.05]], [0.034, 0.036]);
  }
  pen.blob(coat, [[-0.12, -0.14], [0, -0.17], [0.12, -0.14], [0.11, 0.05], [0.09, 0.2], [-0.09, 0.2], [-0.11, 0.05]]);
  if (marks % 3) pen.blob(patch, [[0.02, -0.15], [0.12, -0.13], [0.11, 0.05], [0.04, 0.02]], 0);
  pen.blob(snout, [[-0.1, 0.1], [0.1, 0.1], [0.11, 0.21], [0, 0.26], [-0.11, 0.21]]);
  for (const s of [-1, 1]) {
    pen.disc(look.pale, s * 0.058, -0.02, 0.032);
    pen.disc(line, s * 0.058 + 0.006, -0.014, 0.02);
    pen.disc(line, s * 0.04, 0.155, 0.014);
  }
  if (chews) {
    // A cob in the mouth
    pen.ball(look.night ? look.pale : light(look, horn, 0.1), 0.06, 0.24, 0.13, 0.045, -0.15, 0.016);
    for (const x of [0, 0.06, 0.12]) pen.line(line, 0.01, [x, 0.21], [x, 0.26]);
  }
}

function drawCow(pen: Pen, farm: Farm, hide: Hide, pose: 'walk' | 'stand' | 'sit', chews = false, tilt = 0) {
  const { line, snout } = farm;
  const { coat, patch, marks } = hide;
  const shade = deep(farm.look, coat, 0.14);
  const sits = pose === 'sit';
  const w = pose === 'walk' ? 0.08 : 0;
  pen.limb(coat, [[-0.44, -0.62], [-0.58, -0.5], [-0.54, -0.3]], [0.022, 0.02, 0.034]);
  const legs: [number, number, string][] = [[-0.26, -w, shade], [0.32, w, shade], [-0.38, w, coat], [0.2, -w, coat]];
  if (!sits) for (const [x, d, tone] of legs) {
    pen.limb(tone, [[x, -0.34], [x + d * 0.4, -0.16], [x + d, -0.03]], [0.06, 0.045, 0.045]);
    pen.box(line, x + d - 0.05, -0.05, 0.1, 0.05, 0.01, 0);
  }
  pen.at(0, sits ? 0.2 : 0, 1, (p) => {
    if (!sits) p.ball(snout, -0.16, -0.24, 0.1, 0.07);
    const body = (c: Ctx) => traceSmooth(c, [[-0.44, -0.68], [0, -0.7], [0.38, -0.72], [0.46, -0.5], [0.34, -0.26], [-0.1, -0.2], [-0.42, -0.26], [-0.5, -0.48]]);
    p.form(coat, body);
    p.clip(body, () => PATCHES[wrap(marks, PATCHES.length)].forEach((spot) => p.blob(patch, spot, 0)));
    if (sits) for (const x of [-0.3, 0.22]) p.limb(coat, [[x, -0.24], [x + 0.2, -0.22]], [0.055, 0.045]);
    p.at(0.5, -0.74, 1, (h) => {
      cowHead(h, farm, hide, chews, false);
      h.line(farm.red, 0.035, [-0.12, 0.2], [-0.02, 0.29]);
      h.ball(farm.gold, -0.04, 0.33, 0.042, 0.046, 0, 0.014);
    }, tilt);
  });
}

// ── Who is lost in there. Feet at y = 0, about one unit wide. ─────────

type Guest = (pen: Pen, farm: Farm, hide: Hide, wear: Wear, k: number) => void;
const STAND: Pose = { hip: [0, -0.44], neck: [0, -0.78], hands: [[-0.2, -0.5], [0.2, -0.5]], feet: [[-0.08, 0], [0.08, 0]], face: 0 };

const GUESTS: readonly Guest[] = [
  (pen, farm, hide) => drawCow(pen, farm, hide, 'walk'),
  // She has a map
  (pen, farm, hide) => {
    const { look, green, red } = farm;
    drawCow(pen, farm, hide, 'stand', false, 0.25);
    pen.at(0.72, -0.34, 1, (p) => {
      p.poly(look.pale, [[-0.2, -0.16], [-0.07, -0.2], [0.07, -0.16], [0.2, -0.2], [0.2, 0.14], [0.07, 0.18], [-0.07, 0.14], [-0.2, 0.18]]);
      p.curve(green, 0.026, [[-0.15, 0.1], [-0.08, -0.04], [0.02, 0.06], [0.08, -0.08], [0.14, -0.1]]);
      p.disc(red, 0.14, -0.11, 0.032);
      for (const x of [-0.07, 0.07]) p.line(withAlpha(look.ink, 0.4), 0.012, [x, x < 0 ? -0.2 : -0.16], [x, x < 0 ? 0.14 : 0.18]);
    }, 0.1);
  },
  // Follows a thread, so that she finds back
  (pen, { red }, _, wear) => {
    drawPerson(pen, { ...wear, child: true, legs: 'skirt', style: 5 }, { hip: [0.14, -0.34], neck: [0.16, -0.62], hands: [[0.32, -0.42], [0.3, -0.38]], feet: [[0.04, 0], [0.28, 0]], face: 1, mood: 'smile' });
    pen.curve(red, 0.028, [[-0.56, -0.02], [-0.34, -0.06], [-0.1, 0.02], [0.12, -0.14], [0.34, -0.36]]);
    pen.ball(red, 0.38, -0.36, 0.085);
  },
  // One stands on the other to look over
  (pen, farm, hide, _, k) => {
    drawCow(pen, farm, hide, 'stand');
    pen.at(-0.06, -0.69, 0.84, (p) => drawCow(p, farm, { ...hide, coat: k % 2 ? hide.coat : light(farm.look, farm.tint(24, 52, 44), 0.12), patch: farm.look.pale, marks: hide.marks + 2 }, 'stand', false, -0.15));
  },
  // The scarecrow points both ways
  (pen, farm, _, wear, k) => {
    const { look, brown, gold, line, tint } = farm;
    pen.line(brown, 0.06, [0, 0], [0, -0.9]);
    pen.line(brown, 0.05, [-0.54, -0.74], [0.54, -0.74]);
    const straw = light(look, gold, 0.25);
    for (const s of [-1, 1]) {
      for (const dy of [-0.06, 0, 0.06]) pen.line(straw, 0.026, [s * 0.44, -0.74], [s * 0.62, -0.74 + dy]);
      pen.limb(wear.top, [[s * 0.06, -0.72], [s * 0.46, -0.74]], [0.085, 0.07]);
    }
    pen.poly(wear.top, [[-0.13, -0.8], [0.13, -0.8], [0.2, -0.3], [0.1, -0.35], [0, -0.28], [-0.1, -0.35], [-0.2, -0.3]]);
    pen.box(colorAt(farm, k + 2), -0.09, -0.54, 0.11, 0.11, 0.01, 0.014);
    pen.ball(tint(38, 80, 34), 0, -0.94, 0.14, 0.13);
    for (const x of [-0.05, 0.05]) pen.disc(line, x, -0.96, 0.02);
    pen.arc(line, 0.018, 0, -0.93, 0.06, 0.4, Math.PI - 0.4);
    pen.poly(brown, [[-0.24, -1.02], [0.24, -1.02], [0.1, -1.08], [0.03, -1.28], [-0.09, -1.08]]);
    pen.at(0.42, -0.8, 0.3, (p) => drawBird(p, line, look.ink, gold));
  },
  // Eats a short cut
  (pen, farm, hide) => {
    drawCow(pen, farm, hide, 'stand', true, 0.1);
    for (const [x, y, t] of [[0.72, -0.04, 0.4], [0.56, 0.02, -0.3]]) pen.ball(farm.gold, x, y, 0.09, 0.034, t, 0.014);
  },
  // Father and child, sure of the way
  (pen, farm, _, wear, k) => {
    drawPerson(pen, { ...wear, child: false, legs: 'trousers', hat: 'straw' }, { hip: [-0.14, -0.42], neck: [-0.1, -0.76], hands: [[0.26, -0.8], [-0.3, -0.5]], feet: [[-0.26, 0], [-0.02, 0]], face: 1, mood: 'smile' });
    pen.at(0.34, 0, 0.8, (p) => drawPerson(p, { ...wear, child: true, top: colorAt(farm, k + 3), hat: 'cap', style: 0, legs: 'shorts' }, { ...STAND, hip: [0, -0.34], neck: [0, -0.62], hands: [[-0.2, -0.34], [0.2, -0.78]], mood: 'laugh' }));
  },
  // Has sat down for good
  (pen, farm, hide) => drawCow(pen, farm, hide, 'sit', false, -0.1),
  // Two who queue
  (pen, farm, hide, _, k) => {
    pen.at(-0.42, -0.06, 0.72, (p) => drawCow(p, farm, { coat: farm.look.pale, patch: farm.tint(18, 44, 46), marks: k + 3 }, 'stand'));
    pen.at(0.3, 0.02, 0.74, (p) => drawCow(p, farm, hide, 'stand', false, -0.1));
  },
  // The farmer calls
  (pen, { brown, look, red }, _, wear) => {
    for (const x of [-0.16, 0.16]) pen.line(brown, 0.05, [x * 1.2, 0], [x, -0.8]);
    for (const y of [-0.16, -0.36, -0.56, -0.74]) pen.line(brown, 0.04, [-0.17, y], [0.17, y]);
    drawPerson(pen, { ...wear, child: false, hat: 'straw', legs: 'trousers', build: 1.25 }, { hip: [0, -0.92], neck: [0.02, -1.26], hands: [[0.22, -1.3], [0.24, -1.34]], feet: [[-0.08, -0.56], [0.1, -0.56]], face: 1, mood: 'open' });
    pen.poly(red, [[0.2, -1.4], [0.48, -1.54], [0.48, -1.2], [0.2, -1.32]]);
    for (const r of [0.14, 0.26]) pen.arc(look.pale, 0.034, 0.44, -1.37, r, -0.7, 0.7);
  },
  (pen, farm, hide) => drawCow(pen, farm, hide, 'walk', false, 0.2),
  // The dog smells the way out
  (pen, farm, _, __, k) => pen.at(0, 0, 0.92, (p) => drawDog(p, farm, farm.tint(30, 58, 46), colorAt(farm, k), true)),
];

/** A tower to look down from; about 2.4 high */
function lookOut(pen: Pen, farm: Farm, wear: readonly Wear[], flag: string) {
  const { brown, look } = farm;
  const wood = light(look, brown, 0.22);
  for (const s of [-1, 1]) pen.line(brown, 0.075, [s * 0.5, 0], [s * 0.36, -1.5]);
  for (const [a, b] of [[0, -0.7], [-0.7, -1.4]]) {
    pen.line(brown, 0.045, [-0.46, a], [0.4, b]);
    pen.line(brown, 0.045, [0.46, a], [-0.4, b]);
  }
  wear.forEach((one, i) => drawPerson(pen, { ...one, legs: 'bare' }, { hip: [i * 0.36 - 0.18, -1.56], neck: [i * 0.36 - 0.18, -1.9], hands: i ? [[0.02, -1.7], [0.4, -2.02]] : [[-0.26, -1.94], [-0.1, -1.94]], feet: [[i * 0.36 - 0.22, -1.38], [i * 0.36 - 0.14, -1.38]], face: 0, mood: i ? 'laugh' : 'smile' }));
  for (const s of [-1, 1]) pen.line(brown, 0.05, [s * 0.44, -1.5], [s * 0.44, -2.4]);
  pen.box(wood, -0.54, -1.76, 1.08, 0.5, 0.02);
  for (const x of [-0.26, 0, 0.26]) pen.line(brown, 0.02, [x, -1.74], [x, -1.28]);
  pen.poly(flag, [[-0.62, -2.34], [0, -2.72], [0.62, -2.34]]);
  pen.line(light(look, flag, 0.5), 0.045, [-0.42, -2.4], [0.42, -2.4]);
}

function airBalloon(pen: Pen, farm: Farm, wear: Wear, a: string, b: string) {
  const { brown, look } = farm;
  for (const s of [-1, 1]) pen.line(brown, 0.025, [s * 0.34, -0.96], [s * 0.18, -0.36]);
  drawPerson(pen, { ...wear, legs: 'trousers' }, { hip: [0, -0.2], neck: [0, -0.48], hands: [[-0.17, -0.52], [0.24, -0.34]], feet: [[-0.04, 0], [0.04, 0]], face: 0, mood: 'laugh' });
  pen.box(brown, -0.22, -0.34, 0.44, 0.34, 0.05);
  for (const y of [-0.24, -0.12]) pen.line(light(look, brown, 0.4), 0.025, [-0.2, y], [0.2, y]);
  const skin = (c: Ctx) => {
    c.moveTo(-0.32, -0.94);
    c.bezierCurveTo(-1.16, -1.6, -0.86, -2.6, 0, -2.6);
    c.bezierCurveTo(0.86, -2.6, 1.16, -1.6, 0.32, -0.94);
    c.closePath();
  };
  pen.form(a, skin);
  pen.clip(skin, () => {
    for (const x of [-0.62, 0, 0.62]) pen.form(b, (c) => {
      c.moveTo(x * 0.1, -2.62);
      c.quadraticCurveTo(x * 1.9 - 0.3, -1.8, x * 0.5 - 0.08, -0.9);
      c.lineTo(x * 0.5 + 0.08, -0.9);
      c.quadraticCurveTo(x * 1.9 + 0.3, -1.8, x * 0.1, -2.62);
    }, 0);
    pen.disc(withAlpha(look.pale, 0.22), -0.34, -2.1, 0.26, 0.36);
  });
}

// scheme-mode: semantic — bg tints the paths, foregrounds for maize and cows
export const cornfieldLostCows: PatternGenerator = {
  name: 'cornfield-lost-cows',
  displayName: 'Cornfield Lost Cows',
  description:
    'A maze is cut into the maize and the cows went in first. One has a map, one eats a short cut, one stands on another to look over, the scarecrow points both ways and the farmer calls from a ladder.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fieldSize = getParam(options, paramDefs, 'fieldSize');
    const pathWidth = getParam(options, paramDefs, 'pathWidth');
    const wanderers = getParam(options, paramDefs, 'wanderers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const kit = kitOf(look);
    const { tint } = kit;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.19, 34) * fieldSize;
    const [slideX, slideY, firstGuest, hue, bigAt, sunny] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.024);

    const farm: Farm = { ...kit, horn: single ? lerpColor(ink, pale, 0.7) : tint(42, 78, 40), snout: single ? lerpColor(ink, pale, 0.66) : tint(12, 74, 44) };
    const path = single ? lerpColor(ink, pale, night ? 0.24 : 0.84) : lerpColor(tint(36, night ? 38 : 80, 44), bg, 0.14);
    const crop = pick([104, 88, 120], hue);
    const stalk = single ? lerpColor(ink, pale, night ? 0.06 : 0.3) : tint(crop, night ? 20 : 32, 40);
    const leaf = single ? lerpColor(ink, pale, night ? 0.42 : 0.52) : tint(crop - 6, night ? 38 : 50, 46);
    const bright = single ? lerpColor(ink, pale, night ? 0.62 : 0.68) : light(look, tint(crop - 6, night ? 52 : 60, 50), 0.22);
    const cob = single ? pale : tint(46, night ? 66 : 68, 78);
    const shade = withAlpha(ink, night ? 0.34 : 0.2);
    const coats: readonly [string, string][] = single
      ? [[pale, ink], [lerpColor(ink, pale, 0.6), pale], [pale, lerpColor(ink, pale, 0.45)]]
      : [[pale, tint(230, 18, 12)], [pale, tint(18, 42, 50)], [tint(22, 48, 46), pale], [tint(34, 76, 36), tint(20, 44, 40)], [tint(230, 30, 12), pale]];

    const blocks = new Map<string, Block>();
    const open = (i: number, j: number, side: 'right' | 'down') => {
      const [bx, by] = [Math.floor(i / BLOCK), Math.floor(j / BLOCK)];
      const key = `${bx},${by}`;
      let block = blocks.get(key);
      if (!block) blocks.set(key, (block = growBlock(placeAt(bx, by, 77))));
      return block[side][wrap(j, BLOCK) * BLOCK + wrap(i, BLOCK)];
    };

    const offX = (slideX - 0.5) * CELL_X;
    const offY = (slideY - 0.5) * CELL_Y;
    const wide = (1 - pathWidth) * 0.62;
    const TALL = 0.56;

    /** A clump of maize, its foot at the pen */
    const clump = (x: number, y: number, seed: number, side: number) => {
      const w = side;
      const h = TALL * (0.92 + seed * 0.2);
      const s = seed < 0.5 ? 1 : -1;
      pen.form(stalk, (c) => {
        c.moveTo(x - w, y + 0.04);
        c.lineTo(x - w * 1.12, y - h * 0.5);
        c.lineTo(x - w * 0.86, y - h * 0.86);
        c.lineTo(x - w * 0.4, y - h * 0.8);
        c.lineTo(x + w * 0.1 * s, y - h * 1.1);
        c.lineTo(x + w * 0.5, y - h * 0.8);
        c.lineTo(x + w * 0.94, y - h * 0.9);
        c.lineTo(x + w * 1.12, y - h * 0.46);
        c.lineTo(x + w, y + 0.04);
        c.closePath();
      }, pen.rim * 0.7);
      const blade = (color: string, from: number, tx: number, ty: number) => pen.form(color, (c) => {
        c.moveTo(x, y - h * from + 0.05);
        c.quadraticCurveTo(x + tx * w * 0.6, y - h * ty - 0.06, x + tx * w * 1.24, y - h * ty + 0.05);
        c.quadraticCurveTo(x + tx * w * 0.6, y - h * ty + 0.05, x, y - h * from + 0.13);
      }, 0);
      blade(leaf, 0.2, -s, 0.44);
      blade(leaf, 0.36, s, 0.64);
      blade(bright, 0.6, -s, 0.86);
      blade(bright, 0.7, s * 0.8, 1);
      if (seed > 0.3 && seed < 0.86) pen.at(x + s * w * 0.3, y - h * 0.46, 1, (p) => {
        p.ball(cob, 0, 0, 0.046, 0.105, 0, 0.014);
        p.facet(leaf, [-0.055, 0.02], [0, 0.13], [0.055, 0.02], [0, 0.07]);
      }, s * 0.3);
      else pen.line(cob, 0.022, [x, y - h * 0.95], [x + s * w * 0.3, y - h * 1.24]);
    };

    pen.flat(path, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [i0, i1] = [Math.floor((-halfX - offX) / CELL_X) - 1, Math.ceil((halfX - offX) / CELL_X) + 1];
    const [j0, j1] = [Math.floor((-halfY - offY) / CELL_Y) - 1, Math.ceil((halfY + 3 - offY) / CELL_Y) + 1];
    const wallUp = (i: number, j: number) => !open(i, j - 1, 'down');
    const wallLeft = (i: number, j: number) => !open(i - 1, j, 'right');
    const inBig = (i: number, j: number) => wrap(i * 3 + j * 7 + Math.floor(bigAt * 41), 41) === 0;

    for (let j = j0; j <= j1; j++) {
      const y = offY + j * CELL_Y;
      const low = y - TALL * 1.3 < halfY;
      // Long shadows of the evening, and footprints on the paths
      if (low) for (let i = i0; i <= i1; i++) {
        const x = offX + i * CELL_X;
        if (wallUp(i, j)) pen.facet(shade, [x, y], [x + CELL_X, y], [x + CELL_X + 0.2, y + 0.26], [x + 0.2, y + 0.26]);
        if (wallLeft(i, j)) pen.facet(shade, [x, y], [x, y + CELL_Y], [x + wide + 0.24, y + CELL_Y], [x + wide + 0.24, y + 0.2]);
        const [a, b] = rolls(placeAt(i, j, 5), 2);
        for (const s of [0, 1, 2]) pen.disc(deep(look, path, 0.16), x + 0.4 + s * 0.24, y + 0.56 + a * 0.24 + (s % 2) * 0.08, 0.035, 0.024, b);
      }
      const across: [number, number][] = [];
      if (low) for (let i = i0; i <= i1; i++) {
        const x = offX + i * CELL_X;
        const own = rolls(placeAt(i, j, 2), 6);
        if (wallUp(i, j) || wallLeft(i, j) || wallUp(i - 1, j) || wallLeft(i, j - 1)) across.push([x, own[5]]);
        if (wallUp(i, j)) for (let n = 1; n < 6; n++) across.push([x + (n * CELL_X) / 6, own[n - 1]]);
      }
      for (const [x, seed] of across) clump(x, y, seed, 0.145);
      const beside = (from: number, to: number) => {
        if (low) for (let n = from; n < to; n++) for (let i = i0; i <= i1; i++) if (wallLeft(i, j)) {
          const seed = placeAt(i, j, 10 + n)();
          clump(offX + i * CELL_X, y + (n * CELL_Y) / 5, seed, wide);
        }
      };
      beside(1, 4);
      for (let i = i0 - 1; i <= i1; i++) {
        const x = offX + (i + 0.5) * CELL_X;
        const own = rolls(placeAt(i, j), 6);
        const wear = wearOf(look, wearAt(i, j), path, kit.colors);
        if (inBig(i, j)) {
          if (wrap(i + j, 2)) pen.at(x, y + 0.86, 1.02, (p) => lookOut(p, farm, [wear, wearOf(look, wearAt(i, j, 2), path, kit.colors)], colorAt(kit, Math.floor(own[2] * 30))));
          continue;
        }
        if (!low || own[0] > wanderers) continue;
        const k = i * 5 + j * 3 + Math.floor(firstGuest * 60);
        const [coat, patch] = coats[Math.floor(own[1] * coats.length)];
        // They look along the path, and not into the maize
        const [shutLeft, shutRight] = [wallLeft(i, j), wallLeft(i + 1, j)];
        const mirror = shutLeft === shutRight ? own[2] < 0.5 : shutRight;
        const size = 0.56 + pathWidth * 0.32;
        pen.disc(shade, x + 0.06, y + 0.78, 0.44, 0.08);
        pen.at(x, y + 0.78, size, (p) => GUESTS[wrap(k, GUESTS.length)](p, farm, { coat, patch, marks: Math.floor(own[3] * 30) }, wear, k), 0, mirror);
      }
      beside(4, 5);
    }

    // High above the field
    for (let j = j0; j <= j1 + 2; j++) for (let i = i0 - 1; i <= i1 + 1; i++) {
      const [x, y] = [offX + (i + 0.5) * CELL_X, offY + j * CELL_Y];
      const own = rolls(placeAt(i, j, 6), 4);
      if (inBig(i, j) && !wrap(i + j, 2)) {
        pen.disc(shade, x + 0.9, y + 0.9, 0.6, 0.24);
        const a = colorAt(kit, Math.floor(own[0] * 30));
        pen.at(x, y + 0.4, 0.86, (p) => airBalloon(p, farm, wearOf(look, wearAt(i, j, 3), a, kit.colors), a, distinct(a, [pale, kit.gold], 90)));
      } else if (own[1] < 0.07) {
        for (const [dx, dy] of [[0, 0], [0.42, 0.18], [-0.32, 0.26]]) pen.at(x + dx, y + dy, 1, (p) => {
          p.limb(ink, [[-0.17, -0.08], [-0.08, -0.1], [0, 0]], [0.008, 0.03, 0.03], 0);
          p.limb(ink, [[0, 0], [0.09, -0.1], [0.18, -0.06]], [0.03, 0.03, 0.008], 0);
        }, own[2] * 0.4 - 0.2);
      }
    }
    // The low sun lies over everything
    if (!single) {
      const glow = ctx.createLinearGradient(-halfX, 0, halfX, 0);
      const warm = tint(34, 66, 80);
      glow.addColorStop(sunny < 0.5 ? 0 : 1, withAlpha(warm, 0.16));
      glow.addColorStop(sunny < 0.5 ? 1 : 0, withAlpha(warm, 0.05));
      pen.flat(glow, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    }
    ctx.restore();
  },
};
