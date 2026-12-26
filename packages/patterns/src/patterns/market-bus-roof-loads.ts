import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'busSize', label: 'Bus Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'roofLoad', label: 'Roof Load', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'road', label: 'Road Life', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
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

interface Market extends Kit {
  /** Colours for one bus and its load */
  at: (i: number) => string;
  /** A colour that stands out from another one */
  on: (behind: string, i?: number) => string;
  wearAt: (n: number) => Wear;
}

// ── Bands of ornament: x runs from 0 to w, y from 0 to h ─────────

type Band = (pen: Pen, w: number, h: number, a: string, b: string) => void;
const each = (w: number, pitch: number, draw: (x: number, n: number) => void) => {
  const count = Math.max(1, Math.round(w / pitch));
  for (let i = 0; i < count; i++) draw(((i + 0.5) * w) / count, i);
};
const BANDS: readonly Band[] = [
  (pen, w, h, a, b) => each(w, h * 1.1, (x, n) => pen.facet(n % 2 ? a : b, [x - h * 0.55, h], [x, 0.02], [x + h * 0.55, h])),
  (pen, w, h, a, b) => each(w, h * 1.2, (x) => {
    pen.facet(a, [x - h * 0.55, h / 2], [x, 0], [x + h * 0.55, h / 2], [x, h]);
    pen.facet(b, [x - h * 0.24, h / 2], [x, h * 0.22], [x + h * 0.24, h / 2], [x, h * 0.78]);
  }),
  (pen, w, h, a) => pen.line(a, h * 0.24, ...Array.from({ length: Math.round(w / h / 0.55) + 1 }, (_, i): Dot => [i * h * 0.55, i % 2 ? h * 0.2 : h * 0.8])),
  (pen, w, h, a, b) => each(w, h, (x, n) => pen.disc(n % 2 ? a : b, x, h / 2, h * 0.32)),
  (pen, w, h, a, b) => each(w, h * 1.15, (x) => {
    for (const [r, tone] of [[0.46, a], [0.28, b], [0.12, a]] as const) pen.disc(tone, x, h / 2, h * r);
  }),
  (pen, w, h, a, b) => each(w, h * 0.5, (x, n) => pen.flat(n % 2 ? a : b, x - h * 0.14, h * (n % 2 ? 0.1 : 0.4), h * 0.28, h * 0.5)),
];

// ── Goods, 0.6 high, on y = 0 ─────────

interface Good {
  w: number;
  draw: (pen: Pen, market: Market, n: number) => void;
}

const GOODS: readonly Good[] = [
  // A basket with hens
  { w: 0.66, draw: (pen, { tint, look, red, gold, line }, n) => {
    for (const [x, tone] of [[-0.14, look.pale], [0.14, tint(24, 46, 48)]] as const) {
      pen.blob(tone, [[x - 0.12, -0.24], [x - 0.09, -0.46], [x + 0.02, -0.55], [x + 0.1, -0.46], [x + 0.12, -0.24]]);
      pen.blob(red, [[x - 0.04, -0.52], [x - 0.02, -0.61], [x + 0.03, -0.57], [x + 0.07, -0.6], [x + 0.06, -0.51]], 0.012);
      pen.facet(gold, [x + 0.08, -0.48], [x + 0.18, -0.44], [x + 0.08, -0.41]);
      pen.disc(line, x + 0.045, -0.47, 0.017);
    }
    weave(pen, tint(34, 60, 48), tint(28, 38, 44), 0.6, 0.34, n);
  } },
  // Forty bowls
  { w: 0.72, draw: (pen, m, n) => [-0.2, 0.18].forEach((x, s) => {
    for (let i = 0; i < 7; i++) pen.form(m.at(n + s * 3 + i * 2), (c) => {
      c.moveTo(x - 0.17, -i * 0.075 - 0.13);
      c.quadraticCurveTo(x - 0.12, -i * 0.075, x - 0.06, -i * 0.075);
      c.lineTo(x + 0.06, -i * 0.075);
      c.quadraticCurveTo(x + 0.12, -i * 0.075, x + 0.17, -i * 0.075 - 0.13);
      c.closePath();
    }, 0.018);
  }) },
  // Mattresses
  { w: 0.98, draw: (pen, m, n) => [0, 1, 2, 3].forEach((i) => {
    const tone = i % 2 ? m.look.pale : m.at(n + i);
    pen.box(tone, -0.46 + (i % 2) * 0.03, -0.15 * (i + 1), 0.9, 0.145, 0.05);
    for (let x = -0.36; x < 0.42; x += 0.12) pen.line(m.on(tone, n + i), 0.028, [x, -0.15 * i - 0.03], [x, -0.15 * i - 0.12]);
  }) },
  // Water cans
  { w: 0.7, draw: (pen, m, n) => [-0.17, 0.17].forEach((x, i) => {
    const tone = m.at(n + i * 2);
    pen.box(tone, x - 0.15, -0.44, 0.3, 0.44, 0.05);
    pen.box(tone, x + 0.01, -0.52, 0.1, 0.1, 0.02);
    pen.arc(tone, 0.045, x - 0.06, -0.46, 0.055, Math.PI, TAU);
    for (const s of [-1, 1]) pen.line(deep(m.look, tone, 0.3), 0.024, [x - s * 0.09, -0.34], [x + s * 0.09, -0.08]);
  }) },
  // Rolled carpets, seen from the end
  { w: 0.74, draw: (pen, m, n) => [[-0.18, -0.16], [0.17, -0.16], [0, -0.43]].forEach(([x, y], i) => {
    const tone = m.at(n + i);
    pen.ball(tone, x, y, 0.165);
    pen.stroke(m.on(tone, n), 0.03, (c) => {
      for (let t = 0; t < 14; t++) c.lineTo(...polar(0.13 - t * 0.009, t * 0.75, x, y));
    });
  }) },
  // Bananas
  { w: 0.66, draw: (pen, { gold, green, look }) => {
    for (const [y, count] of [[-0.12, 5], [-0.3, 4], [-0.46, 3]]) for (let i = 0; i < count; i++) {
      const x = (i - (count - 1) / 2) * 0.13;
      pen.limb(light(look, gold, 0.12), [[x * 0.7, y - 0.1], [x * 1.05, y - 0.02], [x * 1.15, y + 0.1]], [0.03, 0.05, 0.022], 0.02);
    }
    pen.limb(green, [[0, -0.5], [0.03, -0.6]], [0.04, 0.03]);
  } },
  // A drum
  { w: 0.62, draw: (pen, m, n) => {
    const tone = m.at(n);
    pen.poly(tone, [[-0.27, -0.5], [0.27, -0.5], [0.17, 0], [-0.17, 0]]);
    pen.line(m.on(tone, n), 0.028, ...[0, 1, 2, 3, 4, 5, 6].map((i): Dot => [-0.23 + i * 0.077, i % 2 ? -0.12 : -0.44]));
    pen.ball(light(m.look, m.tint(36, 78, 30), 0.2), 0, -0.5, 0.27, 0.075);
  } },
  // Pineapples in a crate
  { w: 0.7, draw: (pen, { gold, green, brown, look }) => {
    for (const x of [-0.2, 0, 0.2]) {
      for (const t of [-0.5, 0, 0.5]) pen.limb(green, [[x, -0.42], [x + t * 0.14, -0.62]], [0.035, 0.008], 0.016);
      pen.ball(gold, x, -0.32, 0.095, 0.15);
      pen.line(deep(look, gold, 0.35), 0.018, [x - 0.07, -0.38], [x + 0.06, -0.26]);
      pen.line(deep(look, gold, 0.35), 0.018, [x + 0.07, -0.38], [x - 0.06, -0.26]);
    }
    pen.box(light(look, brown, 0.35), -0.32, -0.26, 0.64, 0.26, 0.01);
    pen.line(brown, 0.022, [-0.3, -0.13], [0.3, -0.13]);
  } },
  // Bundles in printed cloth
  { w: 0.76, draw: (pen, m, n) => [[-0.17, 0.2, 0], [0.19, 0.17, 2]].forEach(([x, r, s]) => {
    const tone = m.at(n + s);
    const sack = (c: Ctx) => traceSmooth(c, [[x - r, -0.02], [x - r * 1.05, -r], [x - r * 0.3, -r * 2], [x + r * 0.3, -r * 2], [x + r * 1.05, -r], [x + r, -0.02]]);
    for (const t of [-1, 1]) pen.blob(tone, [[x, -r * 2], [x + t * 0.12, -r * 2 - 0.12], [x + t * 0.15, -r * 2]]);
    pen.form(tone, sack);
    pen.clip(sack, () => {
      for (const y of [-0.16, -0.34]) pen.at(x - r, y, 1, (p) => BANDS[(n + s) % BANDS.length](p, r * 2, 0.13, m.on(tone, n + s), m.on(tone, n + s + 1)));
    });
  }) },
  // Suitcases
  { w: 0.8, draw: (pen, m, n) => [[0.74, 0.24, 0], [0.62, 0.2, 0.24], [0.46, 0.15, 0.44]].forEach(([w, h, y], i) => {
    const tone = i === 1 ? light(m.look, m.brown, 0.2) : m.at(n + i);
    pen.box(tone, -w / 2, -y - h, w, h, 0.035);
    for (const x of [-0.3, 0.3]) pen.flat(deep(m.look, tone, 0.35), x * w - 0.02, -y - h, 0.045, h);
    pen.arc(m.line, 0.022, 0, -y - h * 0.5, 0.05, Math.PI, TAU);
  }) },
  // Clay pots
  { w: 0.72, draw: (pen, m) => [[-0.18, 1, 18], [0.19, 0.86, 28]].forEach(([x, s, hue]) => pen.at(x, 0, s, (p) => {
    const clay = m.tint(hue, 48, 50);
    p.blob(clay, [[-0.1, 0], [-0.19, -0.2], [-0.1, -0.38], [0.1, -0.38], [0.19, -0.2], [0.1, 0]]);
    p.box(clay, -0.09, -0.48, 0.18, 0.12, 0.02);
    p.box(clay, -0.13, -0.53, 0.26, 0.07, 0.03);
    p.at(-0.16, -0.27, 1, (q) => BANDS[0](q, 0.32, 0.11, m.look.pale, m.look.pale));
  })) },
  // Two chairs, one upside down
  { w: 0.62, draw: (pen, m, n) => {
    const chair = (p: Pen, tone: string) => {
      for (const x of [-0.17, 0.15]) p.line(deep(m.look, tone, 0.2), 0.045, [x, 0], [x, -0.24]);
      p.box(tone, -0.21, -0.29, 0.42, 0.07, 0.02);
      p.box(tone, -0.22, -0.56, 0.07, 0.3, 0.02);
    };
    pen.at(0.02, 0, 1, (p) => chair(p, m.at(n)));
    pen.at(0.05, -0.58, 1, (p) => chair(p, m.at(n + 1)), Math.PI);
  } },
  // A fridge that lies down, with a radio on it
  { w: 0.96, draw: (pen, m, n) => {
    const { look, coal, gold } = m;
    pen.box(light(look, look.pale, 0.1), -0.45, -0.36, 0.9, 0.36, 0.05);
    pen.line(coal, 0.02, [0.12, -0.34], [0.12, -0.02]);
    for (const x of [0.02, 0.2]) pen.line(coal, 0.035, [x, -0.29], [x, -0.18]);
    pen.box(m.at(n), -0.3, -0.58, 0.42, 0.22, 0.03);
    pen.ball(coal, -0.2, -0.47, 0.066, undefined, 0, 0);
    pen.disc(gold, 0.0, -0.47, 0.05);
    pen.line(coal, 0.018, [0.08, -0.58], [0.18, -0.74]);
  } },
  // Sacks of grain
  { w: 0.86, draw: (pen, { tint, look }) => [[-0.2, -0.13], [0.21, -0.13], [0, -0.39]].forEach(([x, y], i) => {
    const jute = tint(38, 72 - i * 5, 32);
    pen.blob(jute, [[x - 0.21, y + 0.1], [x - 0.2, y - 0.1], [x, y - 0.14], [x + 0.2, y - 0.1], [x + 0.21, y + 0.1], [x, y + 0.13]]);
    pen.line(deep(look, jute, 0.35), 0.022, [x + 0.14, y - 0.08], [x + 0.14, y + 0.08]);
  }) },
];

/** A round basket of plaited straw */
function weave(pen: Pen, light1: string, dark: string, w: number, h: number, n: number) {
  const shape = (c: Ctx) => {
    c.moveTo(-w / 2, -h);
    c.quadraticCurveTo(-w * 0.44, 0, -w * 0.32, 0);
    c.lineTo(w * 0.32, 0);
    c.quadraticCurveTo(w * 0.44, 0, w / 2, -h);
    c.closePath();
  };
  pen.form(light1, shape);
  pen.clip(shape, () => pen.at(-w / 2, -h * 0.76, 1, (p) => BANDS[n % 3](p, w, h * 0.44, dark, dark)));
  pen.limb(light1, [[-w / 2, -h], [w / 2, -h]], [0.035, 0.035]);
}

/** Who sits on top. 0.8 to 1 high */
const RIDERS: readonly Good[] = [
  // The sofa, with an uncle
  { w: 1.3, draw: (pen, m, n) => {
    const tone = m.at(n);
    for (const x of [-0.5, 0.5]) pen.box(m.brown, x - 0.04, -0.08, 0.08, 0.08, 0, 0.016);
    pen.box(tone, -0.56, -0.66, 1.12, 0.42, [0.14, 0.14, 0, 0]);
    pen.at(-0.5, -0.6, 1, (p) => BANDS[4](p, 1.0, 0.16, m.on(tone, n), tone));
    drawPerson(pen, { ...m.wearAt(n), child: false, legs: 'trousers', build: 1.3, hat: 'cap', style: 6 }, { hip: [-0.06, -0.3], neck: [-0.1, -0.64], hands: [[-0.34, -0.52], [0.24, -0.46]], feet: [[0.26, 0.0], [0.38, 0.0]], legs: [-1, -1], face: 1, mood: 'smile' }, { held: [null, (p) => p.box(m.look.pale, -0.02, -0.12, 0.1, 0.12, 0.01, 0.018)] });
    pen.box(tone, -0.56, -0.28, 0.9, 0.2, 0.05);
    for (const x of [-0.62, 0.42]) pen.box(tone, x, -0.42, 0.2, 0.36, 0.08);
  } },
  // The goat knows the way
  { w: 0.95, draw: (pen, m, n) => pen.at(-0.04, 0, 0.86, (p) => {
    drawGoat(p, m, n % 2 ? m.look.pale : m.tint(26, 50, 40));
    p.limb(m.at(n + 1), [[0.26, -0.56], [0.44, -0.66]], [0.045, 0.045]);
    p.ball(m.gold, 0.4, -0.55, 0.05);
  }) },
  // Two who enjoy the wind
  { w: 0.9, draw: (pen, m, n) => [-0.22, 0.22].forEach((x, i) => drawPerson(pen, { ...m.wearAt(n + i * 7), child: i > 0, legs: 'trousers' }, { hip: [x - 0.04, -0.1], neck: [x - 0.08, i ? -0.38 : -0.44], hands: i ? [[x + 0.2, -0.66], [x - 0.26, -0.64]] : [[x + 0.06, -0.22], [x + 0.12, -0.2]], feet: [[x + 0.2, -0.02], [x + 0.26, -0.01]], legs: [-1, -1], face: 1, mood: 'laugh' })) },
  // A lady with an umbrella
  { w: 0.9, draw: (pen, m, n) => {
    const wear = m.wearAt(n + 3);
    pen.line(m.line, 0.03, [0.16, -0.5], [0.12, -1.22]);
    drawPerson(pen, { ...wear, child: false, legs: 'skirt', hat: 'turban', build: 1.2 }, { hip: [-0.06, -0.14], neck: [-0.08, -0.48], hands: [[0.02, -0.3], [0.16, -0.5]], feet: [[0.2, -0.02], [0.26, -0.01]], legs: [-1, -1], face: 1 });
    const tone = m.at(n + 2);
    [-2, -1, 0, 1].forEach((s) => pen.form(s % 2 ? tone : m.on(tone, n), (c) => {
      c.moveTo(0.12, -1.3);
      c.quadraticCurveTo(0.12 + s * 0.22, -1.24, 0.12 + s * 0.24, -0.98);
      c.quadraticCurveTo(0.24 + s * 0.24, -1.06, 0.36 + s * 0.24, -0.98);
      c.quadraticCurveTo(0.12 + (s + 1) * 0.22, -1.24, 0.12, -1.3);
    }));
  } },
];

/** The bus, turned to the right: 2.4 long, wheels on y = 0. Its roof is at -1.06. */
function drawBus(pen: Pen, m: Market, n: number) {
  const { look, coal, gold, tint, line } = m;
  const paint = m.at(n);
  const second = m.on(paint, n + 1);
  const third = m.on(second, n + 2);
  const glass = lerpColor(tint(200, look.night ? 60 : 76, 30), look.pale, 0.2);
  const shell = (c: Ctx) => {
    c.moveTo(-1.16, -0.2);
    c.lineTo(-1.18, -0.94);
    c.quadraticCurveTo(-1.18, -1.05, -1.06, -1.05);
    c.lineTo(0.72, -1.05);
    c.quadraticCurveTo(0.88, -1.04, 0.96, -0.86);
    c.lineTo(1.04, -0.58);
    c.lineTo(1.24, -0.52);
    c.quadraticCurveTo(1.3, -0.48, 1.28, -0.2);
    c.closePath();
  };
  for (const x of [-0.7, 0.78]) pen.ball(coal, x + 0.05, -0.2, 0.2);
  pen.form(paint, shell);
  pen.clip(shell, () => {
    pen.flat(second, -1.3, -0.5, 2.8, 0.18);
    pen.at(-1.2, -0.49, 1, (p) => BANDS[n % BANDS.length](p, 2.5, 0.16, third, paint));
    pen.flat(second, -1.3, -0.24, 2.8, 0.06);
    pen.flat(withAlpha(look.pale, 0.3), -1.2, -1.05, 2.2, 0.05);
  });
  for (let i = 0; i < 4; i++) {
    const x = -1.06 + i * 0.4;
    const pane = (c: Ctx) => c.roundRect(x, -0.94, 0.32, 0.36, 0.04);
    pen.form(glass, pane, 0.02);
    const wear = m.wearAt(n * 9 + i);
    pen.clip(pane, () => {
      pen.box(wear.top, x + 0.05, -0.68, 0.22, 0.2, 0.06, 0.016);
      pen.at(x + 0.16, -0.76, 0.105, (h) => drawHead(h, wear, i % 3 ? 1 : 0, i % 2 ? 'smile' : 'laugh'), 0, false, 0.16);
    });
  }
  // The driver ducks, although nothing can fall on him
  const front = (c: Ctx) => {
    c.moveTo(0.58, -0.94);
    c.lineTo(0.74, -0.94);
    c.quadraticCurveTo(0.84, -0.92, 0.88, -0.82);
    c.lineTo(0.95, -0.58);
    c.lineTo(0.58, -0.58);
    c.closePath();
  };
  pen.form(glass, front, 0.02);
  const driver = m.wearAt(n * 9 + 5);
  pen.clip(front, () => {
    pen.box(driver.top, 0.56, -0.66, 0.18, 0.16, 0.06, 0.016);
    pen.at(0.74, -0.68, 0.1, (h) => drawHead(h, { ...driver, hat: 'cap' }, 1, 'open'), 0.4, false, 0.16);
    pen.line(line, 0.03, [0.88, -0.56], [0.84, -0.7]);
  });
  for (const x of [-0.7, 0.78]) {
    pen.form(deep(look, paint, 0.3), (c) => c.arc(x, -0.2, 0.25, Math.PI, TAU), 0.02);
    pen.ball(coal, x, -0.18, 0.2);
    pen.ball(gold, x, -0.18, 0.1);
    for (let i = 0; i < 3; i++) pen.disc(coal, ...polar(0.05, i * 2.1 + n, x, -0.18), 0.018);
  }
  pen.ball(light(look, gold, 0.4), 1.24, -0.4, 0.05, 0.07);
  pen.box(m.look.pale, 1.14, -0.23, 0.2, 0.07, 0.02, 0.02);
}

// ── At the roadside; feet at y = 0 ─────────

type Side = (pen: Pen, m: Market, n: number) => void;
const STAND: Pose = { hip: [0, -0.44], neck: [0, -0.78], hands: [[-0.2, -0.5], [0.2, -0.5]], feet: [[-0.08, 0], [0.08, 0]], face: 0 };

function palm(pen: Pen, { look, brown, green, gold }: Market, tall: number) {
  const bark = light(look, brown, 0.2);
  const top: Dot = [0.16, -tall];
  pen.limb(bark, [[0, 0], [0.02, -tall * 0.5], top], [0.09, 0.06, 0.05]);
  for (let i = 1; i < 8; i++) pen.line(brown, 0.02, [-0.05 + i * 0.012, (-tall * i) / 8], [0.07 + i * 0.012, (-tall * i) / 8 - 0.02]);
  for (const [i, a] of [-2.9, -2.4, -1.85, -1.3, -0.75, -0.2, 0.25, 2.9].entries()) {
    const tone = i % 2 ? green : light(look, green, 0.2);
    const [mx, my] = polar(0.42, a, ...top);
    const [ex, ey] = polar(0.78, a, ...top);
    pen.limb(tone, [top, [mx, my - 0.05], [ex, ey + 0.26]], [0.03, 0.1, 0.012]);
    pen.curve(deep(look, green, 0.3), 0.016, [top, [mx, my - 0.05], [ex, ey + 0.2]]);
  }
  for (const [x, y] of [[-0.05, 0.08], [0.08, 0.1], [0.02, 0.16]]) pen.ball(gold, top[0] + x, top[1] + y, 0.06);
}

const SIDES: readonly Side[] = [
  // One more basket is always possible
  (pen, m, n) => {
    const wood = m.brown;
    for (const x of [-0.12, 0.12]) pen.line(wood, 0.045, [x - 0.14, 0], [x + 0.14, -1.2]);
    for (let i = 1; i < 6; i++) pen.line(wood, 0.035, [-0.26 + i * 0.047, -i * 0.2], [-0.02 + i * 0.047, -i * 0.2]);
    drawPerson(pen, { ...m.wearAt(n), child: false, legs: 'trousers' }, { hip: [0, -0.98], neck: [0.06, -1.3], hands: [[-0.08, -1.62], [0.24, -1.62]], feet: [[-0.06, -0.6], [0.08, -0.6]], face: 1, mood: 'puff' });
    pen.at(0.08, -1.62, 0.8, (p) => GOODS[0].draw(p, m, n));
  },
  // A stall with fruit
  (pen, m, n) => {
    const { brown, look, gold, green, red } = m;
    const tone = m.at(n);
    for (const x of [-0.62, 0.62]) pen.line(brown, 0.055, [x, 0], [x, -1.24]);
    drawPerson(pen, { ...m.wearAt(n), child: false, legs: 'skirt', hat: 'turban' }, { ...STAND, hands: [[-0.3, -0.56], [0.26, -0.9]], mood: 'laugh' });
    pen.box(light(look, brown, 0.3), -0.7, -0.5, 1.4, 0.13, 0.02);
    pen.box(light(look, brown, 0.12), -0.62, -0.37, 1.24, 0.34, 0.01);
    pen.at(-0.6, -0.31, 1, (p) => BANDS[(n + 1) % BANDS.length](p, 1.2, 0.2, look.pale, gold));
    for (const [x, hue] of [[-0.42, red], [0.44, gold], [0.04, green]] as const) for (const [dx, dy] of [[-0.11, 0], [0.01, 0], [0.13, 0], [-0.05, -0.1], [0.07, -0.1]]) pen.ball(hue, x + dx, -0.56 + dy, 0.065, undefined, 0, 0.016);
    for (let i = 0; i < 6; i++) pen.form(i % 2 ? look.pale : tone, (c) => {
      const [a, b] = [-0.66 + i * 0.22, -0.8 + i * 0.267];
      c.moveTo(a, -1.42);
      c.lineTo(a + 0.22, -1.42);
      c.lineTo(b + 0.267, -1.12);
      c.quadraticCurveTo(b + 0.133, -1.0, b, -1.12);
      c.closePath();
    }, 0.02);
  },
  // On foot it is faster
  (pen, m, n) => {
    pen.at(-0.32, 0, 1, (p) => {
      drawPerson(p, { ...m.wearAt(n), child: false, legs: 'skirt', hat: 'none', style: 2 }, { hip: [0, -0.44], neck: [0, -0.78], hands: [[-0.16, -0.48], [0.18, -1.12]], feet: [[-0.16, 0], [0.12, 0]], face: 1, mood: 'smile' });
      p.at(0.03, -1.1, 0.9, (q) => GOODS[(n * 3 + 1) % 2 ? 8 : 0].draw(q, m, n));
    });
    pen.at(0.38, 0, 1, (p) => {
      drawPerson(p, { ...m.wearAt(n + 4), child: true, legs: 'shorts' }, { hip: [0, -0.35], neck: [0, -0.62], hands: [[-0.14, -0.4], [0.15, -0.9]], feet: [[-0.13, 0], [0.12, 0]], face: 1, mood: 'laugh' });
      p.at(0.02, -0.9, 0.62, (q) => GOODS[5].draw(q, m, n));
    });
  },
  // They wait with all they have
  (pen, m, n) => {
    pen.at(0.34, 0, 0.9, (p) => GOODS[9].draw(p, m, n));
    drawPerson(pen, { ...m.wearAt(n), child: false, legs: 'trousers', style: 6 }, { ...STAND, hip: [-0.26, -0.44], neck: [-0.26, -0.78], hands: [[-0.44, -0.5], [0.04, -1.06]], feet: [[-0.36, 0], [-0.18, 0]], mood: 'open' });
    pen.at(0.34, -0.52, 0.72, (p) => drawBird(p, m.at(n + 2), m.look.pale, m.gold));
  },
];

// scheme-mode: semantic — bg tints the land, foregrounds for buses, loads and cloth
export const marketBusRoofLoads: PatternGenerator = {
  name: 'market-bus-roof-loads',
  displayName: 'Market Bus Roof Loads',
  description:
    'The bus to the market is small and its roof is a second town: a sofa with an uncle on it, forty bowls, a goat that knows the way and a tower of mattresses. One more basket is always possible, and the driver ducks although he sits inside.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const busSize = getParam(options, paramDefs, 'busSize');
    const roofLoad = getParam(options, paramDefs, 'roofLoad');
    const life = getParam(options, paramDefs, 'road');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const kit = kitOf(look);
    const { tint } = kit;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.158, 29) * busSize;
    const [slideX, slideY, firstPaint, hue, firstGood] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.024);

    const lands = [0, 1, 2].map((i) => {
      const level = [0.5, 0.95, 0.2][i];
      if (single) return lerpColor(ink, pale, night ? 0.1 + level * 0.12 : 0.62 + level * 0.2);
      return lerpColor(tint(pick([[42, 78, 30], [46, 100, 38], [36, 60, 120]], hue)[i], night ? 20 + level * 12 : 72 + level * 11, 48), bg, 0.12);
    });
    const earth = single ? lerpColor(ink, pale, night ? 0.3 : 0.5) : tint(14, night ? 34 : 54, 56);
    const market: Market = {
      ...kit,
      at: (i) => colorAt(kit, i + Math.floor(firstPaint * 30)),
      on: (behind, i = 0) => distinct(behind, [colorAt(kit, i + 1), pale, kit.gold, kit.coal], 120),
      wearAt: (n) => wearOf(look, wearAt(n, 3), lands[0], kit.colors),
    };

    const PLACE = 4.3;
    const ROW = 3.24;
    const offX = (slideX - 0.5) * PLACE;
    const offY = (slideY - 0.5) * ROW;
    const step = 0.4;
    const [i0, i1] = [Math.floor(-halfX / step) - 2, Math.ceil(halfX / step) + 2];
    pen.flat(lands[0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (let row = Math.floor((-halfY - offY) / ROW) - 1; offY + row * ROW - 4.4 < halfY; row++) {
      const base = offY + row * ROW;
      const [phase] = rolls(placeAt(row, 90001), 1);
      const bend = (x: number) => base + Math.sin(x * 0.42 + phase * 6.3) * 0.12;
      const strip = (color: string, from: number, to: number) => pen.form(color, (c) => {
        for (let i = i0; i <= i1; i++) c.lineTo(i * step, bend(i * step) + from);
        for (let i = i1; i >= i0; i--) c.lineTo(i * step, bend(i * step) + to);
        c.closePath();
      }, 0);
      const shift = offX + wrap(row * 0.44, 1) * PLACE;
      const [from, to] = [Math.floor((-halfX - shift) / PLACE) - 1, Math.ceil((halfX - shift) / PLACE) + 1];
      strip(lands[wrap(row, 3)], -1.0, ROW + 0.3);
      strip(deep(look, earth, 0.25), -0.34, 0.36);
      strip(earth, -0.3, 0.28);
      // Tracks of tyres and small stones
      for (const y of [-0.12, 0.12]) for (let x = i0; x <= i1; x++) if (wrap(x, 3)) pen.line(light(look, earth, 0.3), 0.045, [x * step, bend(x * step) + y], [(x + 0.7) * step, bend((x + 0.7) * step) + y]);
      for (let i = from * 5; i <= to * 5; i++) {
        const [a, b, c] = rolls(placeAt(row, i, 7), 3);
        const x = shift + ((i + a) * PLACE) / 5;
        const y = bend(x) + 0.55 + b * 0.8;
        if (Math.abs(x) > halfX + 0.3) continue;
        if (c < 0.5) for (const s of [-1, 0, 1]) pen.line(deep(look, lands[wrap(row, 3)], 0.25), 0.03, [x + s * 0.05, y], [x + s * 0.12, y - 0.14]);
        else pen.disc(deep(look, lands[wrap(row, 3)], 0.16), x, y, 0.06 + b * 0.05, 0.035);
      }

      const left = wrap(row, 2) === 1;
      // Behind the road, between two buses
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i, 2), 6);
        const x = shift + (i + 0.5) * PLACE;
        if (Math.abs(x) > halfX + 1.8) continue;
        const n = i * 3 + row * 5 + Math.floor(firstGood * 40);
        if (own[0] < 0.3 + life) pen.at(x + 0.5, bend(x) - 0.3, 0.95 + own[1] * 0.25, (p) => palm(p, market, 1.7 + own[2] * 0.4), 0, own[3] < 0.5);
        if (own[4] < life + 0.1) {
          shadow(pen, x - 0.1, bend(x) - 0.22, 0.6);
          pen.at(x - 0.1, bend(x) - 0.24, 0.92, (p) => SIDES[wrap(i + row * 2, SIDES.length)](p, market, wrap(n, 997)), 0, left);
        }
      }
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i), 16);
        const x = shift + i * PLACE + (own[0] - 0.5) * 0.3;
        if (Math.abs(x) > halfX + 2.4) continue;
        const n = wrap(i * 5 + row * 3 + Math.floor(firstGood * 40), 997);
        // Dust behind the wheels
        if (own[1] < 0.35 + life) for (const [dx, dy, r] of [[-1.42, -0.12, 0.17], [-1.66, -0.24, 0.22], [-1.98, -0.16, 0.18], [-1.72, -0.02, 0.15]]) pen.disc(lerpColor(light(look, earth, 0.45), lands[wrap(row, 3)], 0.3), x + (left ? -dx : dx), bend(x) + dy, r);
        pen.disc(withAlpha(ink, 0.24), x, bend(x) + 0.05, 1.3, 0.1);
        pen.at(x, bend(x) + 0.05, 1, (p) => {
          // The load leans a little, tier over tier
          const tiers = 1 + Math.round(roofLoad * 2.4);
          let y = -1.12;
          let wide = 2.16;
          const ropes: [number, number][] = [[wide, y]];
          for (let t = 0; t < tiers; t++) {
            const lean = (own[2 + t] - 0.5) * 0.1;
            if (t === tiers - 1) {
              const rider = RIDERS[wrap(i + row * 3, RIDERS.length)];
              const size = Math.min(1, wide / rider.w);
              p.at(lean * 2 + (own[6] - 0.5) * (wide - rider.w * size) * 0.6, y, size, (q) => rider.draw(q, market, n));
              break;
            }
            // As many goods as fit
            const chosen: Good[] = [];
            let used = 0;
            for (let g = 0; g < 5; g++) {
              const good = GOODS[wrap(i * 5 + row * 3 + t * 5 + g * 3 + Math.floor(own[7] * 2) * 7, GOODS.length)];
              if (used + good.w > wide + 0.12) continue;
              chosen.push(good);
              used += good.w;
            }
            const gap = (wide - used) / (chosen.length + 1);
            let at = -wide / 2 + gap;
            chosen.forEach((good, g) => {
              p.at(at + good.w / 2 + lean, y, 1, (q) => good.draw(q, market, n + g * 2 + t));
              at += good.w + gap;
            });
            y -= 0.63;
            ropes.push([wide * 0.94, y]);
            wide *= 0.8;
            // A mat on top, for the next floor of the town
            p.box(light(look, kit.brown, 0.32), -wide / 2 - 0.1 + lean, y - 0.02, wide + 0.2, 0.06, 0.02, 0.02);
            y -= 0.02;
          }
          // Ropes hold it, more or less
          const cord = night ? pale : light(look, kit.brown, 0.62);
          for (let t = 1; t < ropes.length; t++) {
            const [[w0, y0], [w1, y1]] = [ropes[t - 1], ropes[t]];
            for (const s of [-1, 1]) {
              p.curve(ink, 0.055, [[s * w0 * 0.47, y0], [s * w0 * 0.1, (y0 + y1) / 2 + 0.04], [-s * w1 * 0.42, y1]]);
              p.curve(cord, 0.032, [[s * w0 * 0.47, y0], [s * w0 * 0.1, (y0 + y1) / 2 + 0.04], [-s * w1 * 0.42, y1]]);
            }
          }
          p.box(kit.coal, -1.14, -1.14, 2.1, 0.055, 0.02, 0);
          for (const rx of [-1.1, -0.6, -0.1, 0.4, 0.9]) p.line(kit.coal, 0.035, [rx, -1.24], [rx, -1.05]);
          p.line(kit.coal, 0.035, [-1.12, -1.24], [0.94, -1.24]);
          drawBus(p, market, n);
        }, 0, left);
      }
    }
    ctx.restore();
  },
};
