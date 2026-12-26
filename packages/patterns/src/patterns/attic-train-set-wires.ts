import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'trackSize', label: 'Track Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wires', label: 'Wires', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'attic', label: 'Attic', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Animals, about one unit long, feet at y = 0, turned to the right ─────────

function drawCat(pen: Pen, fur: string, dark: string, pose: 'sit' | 'sleep' | 'walk' | 'reach') {
  const { look } = pen;
  const head = (x: number, y: number, shut = false) => pen.at(x, y, 0.24, (h) => {
    h.poly(fur, [[-0.95, -0.2], [-0.85, -1.35], [-0.2, -0.85], [0.2, -0.85], [0.85, -1.35], [0.95, -0.2]]);
    h.ball(fur, 0, 0, 1.02, 0.86);
    h.facet(fur, [-0.8, -0.2], [-0.7, -0.95], [0.7, -0.95], [0.8, -0.2]);
    if (shut) for (const side of [-1, 1]) h.arc(dark, 0.12, side * 0.42, -0.08, 0.2, 0.2, Math.PI - 0.2);
    else for (const side of [-1, 1]) h.disc(dark, side * 0.42, -0.02, 0.13, 0.2);
    h.facet(near(look, 350, 0.6), [-0.13, 0.22], [0.13, 0.22], [0, 0.38]);
    if (h.pixel > 16) for (const side of [-1, 1]) for (const dy of [0.22, 0.42]) h.line(dark, 0.05, [side * 0.55, dy], [side * 1.25, dy + (dy - 0.32) * 0.8]);
  }, 0, false, 0.1);
  if (pose === 'sleep') {
    pen.ball(fur, 0, -0.24, 0.52, 0.25);
    for (const x of [-0.14, 0.04, 0.22]) pen.curve(dark, 0.04, [[x, -0.47 + Math.abs(x) * 0.05], [x + 0.05, -0.38], [x + 0.03, -0.3]]);
    pen.limb(fur, [[-0.42, -0.14], [-0.4, -0.03], [0.05, -0.02], [0.26, -0.05]], [0.06, 0.07, 0.065, 0.05]);
    head(0.4, -0.24, true);
  } else if (pose === 'sit') {
    pen.limb(fur, [[-0.24, -0.08], [-0.5, -0.06], [-0.56, -0.3], [-0.46, -0.42]], [0.06, 0.06, 0.055, 0.04]);
    pen.form(fur, (c) => {
      c.moveTo(-0.3, 0);
      c.bezierCurveTo(-0.46, -0.4, -0.12, -0.5, -0.04, -0.78);
      c.lineTo(0.22, -0.78);
      c.quadraticCurveTo(0.3, -0.4, 0.26, 0);
      c.closePath();
    });
    pen.line(dark, 0.02, [0.12, 0], [0.12, -0.26]);
    head(0.1, -0.88);
  } else if (pose === 'walk') {
    pen.limb(fur, [[-0.4, -0.42], [-0.62, -0.56], [-0.6, -0.86], [-0.48, -0.94]], [0.05, 0.05, 0.05, 0.035]);
    for (const [x, to] of [[-0.3, -0.38], [0.22, 0.32]]) pen.limb(deep(look, fur, 0.2), [[x, -0.34], [to, 0]], [0.07, 0.05]);
    pen.blob(fur, [[-0.42, -0.5], [0, -0.52], [0.36, -0.56], [0.36, -0.3], [0, -0.24], [-0.4, -0.26]]);
    for (const [x, to] of [[-0.28, -0.2], [0.26, 0.18]]) pen.limb(fur, [[x, -0.34], [to, 0]], [0.075, 0.05]);
    for (const x of [-0.2, -0.02, 0.16]) pen.line(dark, 0.04, [x, -0.52], [x + 0.02, -0.4]);
    head(0.46, -0.68);
  } else {
    // Stands on its hind legs with a paw up
    pen.limb(fur, [[-0.1, -0.12], [-0.4, -0.04], [-0.6, -0.16], [-0.58, -0.36]], [0.05, 0.05, 0.05, 0.035]);
    pen.limb(fur, [[-0.04, -0.2], [0, 0]], [0.11, 0.06]);
    pen.limb(fur, [[0.08, -0.7], [0.32, -0.98], [0.36, -1.18]], [0.06, 0.05, 0.055]);
    pen.limb(fur, [[-0.06, -0.24], [0.02, -0.52], [0.06, -0.78]], [0.17, 0.14, 0.11]);
    pen.limb(fur, [[0.06, -0.7], [0.24, -0.6], [0.32, -0.7]], [0.06, 0.05, 0.05]);
    head(0.02, -0.98);
  }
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

// ── Rope ─────────

/** Points close together along a smooth line */
const dense = (points: readonly Dot[], steps = 8): Dot[] => sampleLimb(points, [0], steps).map(([x, y]) => [x, y]);

// ── Small animals in clothes, one unit tall, standing on y = 0 ─────────

type Kind = 'mouse' | 'cat' | 'rabbit' | 'frog' | 'hedgehog' | 'fox' | 'bear' | 'chick' | 'elephant' | 'mole' | 'pig';
type Mien = 'smile' | 'laugh' | 'sad' | 'sleep' | 'open';

interface Critter {
  kind: Kind;
  fur: string;
  /** Inside of the ears, belly, muzzle */
  soft: string;
  top: string;
  trim: string;
}

/** A head of about 0.25 in radius. What it wears is drawn by `over`. */
function critterHead(pen: Pen, { look, line, tint, gold }: Kit, { kind, fur, soft }: Critter, mien: Mien = 'smile', way = 0, over?: (pen: Pen) => void) {
  const dark = deep(look, fur, 0.35);
  const both = (draw: (s: number) => void) => [-1, 1].forEach(draw);
  if (kind === 'mouse') both((s) => {
    pen.ball(fur, s * 0.21, -0.2, 0.145);
    pen.disc(soft, s * 0.21, -0.195, 0.09);
  });
  else if (kind === 'cat' || kind === 'fox') both((s) => {
    pen.poly(fur, [[s * 0.25, -0.02], [s * 0.24, -0.36], [s * 0.03, -0.18]]);
    pen.facet(kind === 'fox' ? line : soft, [s * 0.205, -0.13], [s * 0.21, -0.28], [s * 0.1, -0.18]);
  });
  else if (kind === 'rabbit') both((s) => {
    pen.ball(fur, s * 0.12, -0.38, 0.075, 0.23, s * 0.16);
    pen.disc(soft, s * 0.12, -0.38, 0.036, 0.16, s * 0.16);
  });
  else if (kind === 'frog') both((s) => pen.ball(fur, s * 0.14, -0.18, 0.1));
  else if (kind === 'hedgehog') pen.poly(dark, Array.from({ length: 26 }, (_, i): Dot => polar(i % 2 ? 0.27 : 0.36, Math.PI * (0.92 + (i * 1.16) / 25), 0, 0.02)));
  else if (kind === 'bear') both((s) => {
    pen.ball(fur, s * 0.18, -0.18, 0.09);
    pen.disc(soft, s * 0.18, -0.175, 0.05);
  });
  else if (kind === 'elephant') both((s) => {
    pen.ball(fur, s * 0.31, -0.02, 0.2, 0.24, s * 0.2);
    pen.disc(soft, s * 0.32, -0.01, 0.13, 0.17, s * 0.2);
  });
  else if (kind === 'pig') both((s) => pen.poly(fur, [[s * 0.22, -0.06], [s * 0.25, -0.29], [s * 0.05, -0.2]]));
  else if (kind === 'chick') for (const x of [-0.06, 0, 0.06]) pen.limb(fur, [[x * 0.5, -0.2], [x * 1.4, -0.33]], [0.03, 0.02]);
  pen.ball(fur, 0, 0, 0.25, kind === 'frog' ? 0.19 : 0.215);
  if (kind === 'fox') both((s) => pen.disc(look.pale, s * 0.13, 0.09, 0.105, 0.085, s * -0.5));
  if (kind === 'cat') for (const x of [-0.06, 0, 0.06]) pen.line(dark, 0.022, [x, -0.2], [x * 0.8, -0.13]);
  const [mx, my] = [way * 0.075, 0.07];
  if (kind === 'hedgehog') pen.disc(soft, mx, 0.05, 0.19, 0.14);
  if (kind === 'mouse' || kind === 'cat' || kind === 'rabbit' || kind === 'bear') pen.disc(soft, mx, my + 0.02, 0.115, 0.08);
  // Eyes
  const [gap, ey] = kind === 'frog' ? [0.14, -0.19] : [0.095, -0.035];
  both((s) => {
    const x = s * gap + way * 0.045;
    if (mien === 'sleep' || mien === 'laugh') pen.arc(line, 0.022, x, ey, 0.034, mien === 'sleep' ? 0.2 : Math.PI + 0.2, mien === 'sleep' ? Math.PI - 0.2 : TAU - 0.2);
    else if (kind === 'frog') {
      pen.disc(look.pale, x, ey, 0.06);
      pen.disc(line, x + way * 0.01, ey, 0.032);
    } else {
      pen.disc(distinct(fur, [line, look.pale], 70), x, ey, 0.028, 0.034);
      pen.disc(distinct(fur, [look.pale, line], 70), x + 0.009, ey - 0.012, 0.009);
    }
    if (mien === 'sad') pen.line(dark, 0.02, [x + s * 0.045, ey - 0.055], [x - s * 0.03, ey - 0.09]);
  });
  // Nose, mouth
  if (kind === 'elephant') {
    pen.limb(fur, [[mx, 0.03], [mx + 0.03, 0.2], [mx + 0.13, 0.27], [mx + 0.2, 0.2]], [0.07, 0.055, 0.045, 0.04]);
    for (const t of [0.09, 0.15]) pen.line(dark, 0.016, [mx - 0.04, t], [mx + 0.05, t]);
    pen.arc(line, 0.018, mx - 0.1, 0.09, 0.045, 0.6, 2.4);
  } else if (kind === 'chick') {
    pen.poly(gold, [[mx - 0.06, 0.03], [mx + 0.06, 0.03], [mx + way * 0.05, 0.11]], 0.016);
  } else if (kind === 'pig') {
    pen.ball(soft, mx, my, 0.09, 0.062, 0, 0.018);
    both((s) => pen.disc(line, mx + s * 0.03, my, 0.014, 0.02));
    pen.arc(line, 0.018, mx, my + 0.05, 0.05, 0.4, Math.PI - 0.4);
  } else {
    if (kind !== 'frog') pen.disc(kind === 'mouse' || kind === 'rabbit' ? tint(350, 58, 50) : line, mx, my - 0.02, kind === 'mole' ? 0.055 : 0.036, 0.028);
    const wide = kind === 'frog' ? 0.12 : 0.05;
    if (mien === 'open') pen.disc(line, mx, my + 0.065, 0.028, 0.035);
    else if (mien === 'sad') pen.arc(line, 0.02, mx, my + 0.095, wide, Math.PI + 0.5, TAU - 0.5);
    else pen.arc(line, 0.02, mx, my + (kind === 'frog' ? -0.02 : 0.02), wide, 0.35, Math.PI - 0.35);
    if (kind === 'mouse' || kind === 'cat') both((s) => {
      for (const dy of [-0.01, 0.03]) pen.line(dark, 0.013, [mx + s * 0.09, my + dy], [mx + s * 0.22, my + dy * 2.4]);
    });
  }
  over?.(pen);
}

/** Stands, or sits with the feet to the front. The hand on the left comes first. */
function drawCritter(pen: Pen, kit: Kit, critter: Critter, hands: readonly [Dot, Dot], { mien = 'smile', way = 0, sits = false, over, chest }: { mien?: Mien; way?: number; sits?: boolean; over?: (pen: Pen) => void; chest?: (pen: Pen) => void } = {}) {
  const { look } = pen;
  const { kind, fur, top, trim } = critter;
  const tail = deep(look, fur, 0.1);
  if (kind === 'mouse') pen.limb(tail, [[0.1, -0.1], [0.38, -0.06], [0.44, -0.26], [0.56, -0.24]], [0.028, 0.025, 0.02, 0.012]);
  else if (kind === 'cat') pen.limb(tail, [[0.12, -0.12], [0.4, -0.08], [0.46, -0.36], [0.38, -0.46]], [0.05, 0.05, 0.045, 0.035]);
  else if (kind === 'fox') {
    pen.limb(fur, [[0.12, -0.12], [0.38, -0.1], [0.5, -0.38]], [0.05, 0.12, 0.05]);
    pen.limb(look.pale, [[0.47, -0.3], [0.51, -0.42]], [0.06, 0.02]);
  }
  for (const s of [-1, 1]) {
    if (sits) pen.ball(fur, s * 0.15, -0.05, 0.09, 0.075);
    else {
      pen.limb(fur, [[s * 0.08, -0.2], [s * 0.09, -0.05]], [0.06, 0.05]);
      pen.ball(kind === 'chick' ? kit.gold : fur, s * 0.11, -0.03, 0.09, 0.045);
    }
  }
  const low = sits ? -0.04 : -0.14;
  const body = (c: Ctx) => traceSmooth(c, [[-0.1, -0.6], [0.1, -0.6], [0.2, -0.36], [0.2, low - 0.03], [0, low + 0.02], [-0.2, low - 0.03], [-0.2, -0.36]]);
  pen.form(top, body);
  pen.clip(body, () => {
    pen.line(trim, 0.05, [-0.24, low - 0.04], [0, low], [0.24, low - 0.04]);
    chest?.(pen);
  });
  hands.forEach((hand, i) => {
    const s = i ? 1 : -1;
    const from: Dot = [s * 0.13, -0.52];
    const joint = elbow(from, hand, 0.17, 0.16, hand[1] < -0.62 ? -s : s);
    pen.limb(fur, [between(joint, hand, 0.3), hand], [0.042, 0.048]);
    pen.limb(top, [from, joint, between(joint, hand, 0.5)], [0.058, 0.054, 0.056]);
  });
  pen.at(0, -0.76, 1, (p) => critterHead(p, kit, critter, mien, way, over));
}

interface Attic extends Kit {
  at: (i: number) => string;
  on: (behind: string, i?: number) => string;
  wood: string;
  plank: string;
  glow: string;
  lit: string;
  steel: string;
}

// ── Track: sleepers and two rails along close points ─────────

const GAUGE = 0.15;
function drawTrack(pen: Pen, { look, steel, plank }: Attic, bed: string, points: readonly Dot[]) {
  const line = (color: string, width: number, shift = 0) => pen.stroke(color, width, (c) => points.forEach(([x, y], i) => {
    const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(points.length - 1, i + 1)]];
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
    c.lineTo(x + Math.sin(turn) * shift, y - Math.cos(turn) * shift);
  }));
  line(deep(look, bed, 0.72), 0.45);
  line(bed, 0.39);
  pen.stroke(plank, 0.075, (c) => {
    let gone = 0;
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1], points[i]];
      const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      for (gone += long; gone >= 0.19; gone -= 0.19) {
        const t = 1 - gone / long + 0.19 / long;
        const [x, y] = between(a, b, Math.max(0, Math.min(1, t)));
        const [nx, ny] = [(-(b[1] - a[1]) / long) * 0.155, ((b[0] - a[0]) / long) * 0.155];
        c.moveTo(x - nx, y - ny);
        c.lineTo(x + nx, y + ny);
      }
    }
  });
  for (const s of [-1, 1]) {
    line(deep(look, steel, 0.65), 0.06, (s * GAUGE) / 2);
    line(steel, 0.034, (s * GAUGE) / 2);
  }
}

// ── Trains, wheels on y = 0, about 0.62 long, turned to the right ─────────

const wheels = (pen: Pen, { look, steel }: Attic, places: readonly number[], r = 0.075) => {
  for (const x of places) {
    pen.ball(look.ink, x, -r, r);
    pen.disc(steel, x, -r, r * 0.5);
  }
};

function drawLoco(pen: Pen, attic: Attic, kind: number, paint: string, trim: string) {
  const { look, lit, coal, gold } = attic;
  if (kind === 0) {
    // Steam engine
    pen.poly(trim, [[0.3, -0.08], [0.46, -0.02], [0.3, -0.02]]);
    pen.box(paint, -0.08, -0.36, 0.42, 0.24, 0.08);
    for (const x of [0.04, 0.18]) pen.line(trim, 0.03, [x, -0.35], [x, -0.13]);
    pen.poly(coal, [[0.18, -0.35], [0.14, -0.56], [0.32, -0.56], [0.28, -0.35]]);
    pen.ball(gold, 0.04, -0.38, 0.055);
    pen.box(paint, -0.34, -0.54, 0.28, 0.44, 0.02);
    pen.box(lit, -0.28, -0.47, 0.16, 0.14, 0.02, 0.018);
    pen.box(trim, -0.4, -0.6, 0.4, 0.075, 0.03);
    pen.disc(gold, 0.35, -0.26, 0.045);
    wheels(pen, attic, [-0.22, 0.0, 0.2], 0.09);
    pen.line(trim, 0.03, [-0.22, -0.08], [0.2, -0.08]);
  } else if (kind === 1) {
    // Fast train with a long nose
    pen.form(paint, (c) => {
      c.moveTo(-0.36, -0.1);
      c.lineTo(-0.36, -0.46);
      c.lineTo(0.0, -0.46);
      c.quadraticCurveTo(0.36, -0.42, 0.46, -0.1);
      c.closePath();
    });
    pen.line(trim, 0.06, [-0.33, -0.2], [0.38, -0.2]);
    pen.poly(lit, [[0.04, -0.4], [0.2, -0.36], [0.3, -0.27], [0.04, -0.27]], 0.018);
    for (const x of [-0.29, -0.15]) pen.box(lit, x, -0.4, 0.1, 0.13, 0.03, 0.016);
    wheels(pen, attic, [-0.22, 0.2], 0.075);
  } else if (kind === 2) {
    // Square electric engine
    pen.line(look.ink, 0.03, [-0.1, -0.5], [0.02, -0.6], [-0.1, -0.7]);
    pen.line(look.ink, 0.04, [-0.2, -0.7], [0.0, -0.7]);
    pen.box(paint, -0.36, -0.5, 0.74, 0.4, 0.06);
    pen.flat(trim, -0.345, -0.24, 0.71, 0.08);
    for (const x of [-0.28, 0.18]) pen.box(lit, x, -0.44, 0.13, 0.13, 0.02, 0.018);
    pen.box(light(look, paint, 0.4), -0.1, -0.43, 0.22, 0.12, 0.02, 0.014);
    pen.disc(gold, 0.36, -0.2, 0.04);
    wheels(pen, attic, [-0.24, -0.06, 0.12, 0.28], 0.07);
  } else {
    // Tram
    pen.box(paint, -0.36, -0.36, 0.76, 0.26, [0.02, 0.02, 0.06, 0.06]);
    pen.box(look.pale, -0.34, -0.56, 0.72, 0.22, 0.02);
    for (const x of [-0.28, -0.1, 0.08, 0.24]) pen.box(lit, x, -0.52, 0.12, 0.15, 0.02, 0.016);
    pen.box(trim, -0.4, -0.63, 0.84, 0.085, 0.04);
    pen.disc(gold, 0.36, -0.22, 0.045);
    wheels(pen, attic, [-0.2, 0.22], 0.08);
  }
}

function drawWagon(pen: Pen, attic: Attic, kind: number, paint: string, trim: string) {
  const { look, lit, gold, coal } = attic;
  pen.line(look.ink, 0.04, [-0.36, -0.12], [0.36, -0.12]);
  if (kind === 0) {
    pen.box(paint, -0.3, -0.44, 0.6, 0.32, 0.04);
    for (const x of [-0.25, -0.07, 0.11]) pen.box(lit, x, -0.38, 0.13, 0.13, 0.02, 0.016);
    pen.box(trim, -0.33, -0.5, 0.66, 0.08, 0.04);
  } else if (kind === 1) {
    // Tea
    pen.box(paint, -0.3, -0.2, 0.6, 0.09, 0.02);
    pen.limb(trim, [[0.12, -0.34], [0.24, -0.46]], [0.035, 0.022]);
    pen.arc(trim, 0.04, -0.2, -0.34, 0.09, 1.4, 4.9);
    pen.ball(trim, -0.02, -0.33, 0.17, 0.135);
    pen.ball(trim, -0.02, -0.47, 0.035);
    pen.line(attic.on(trim, 1), 0.03, [-0.17, -0.34], [0.13, -0.34]);
    pen.curve(look.pale, 0.03, [[0.26, -0.5], [0.3, -0.58], [0.25, -0.66], [0.3, -0.74]]);
  } else if (kind === 2) {
    for (const [x, y] of [[-0.18, -0.36], [0.0, -0.4], [0.18, -0.36]]) pen.ball(coal, x, y, 0.12, 0.1);
    pen.poly(paint, [[-0.32, -0.34], [0.32, -0.34], [0.26, -0.11], [-0.26, -0.11]]);
    pen.line(trim, 0.04, [-0.28, -0.24], [0.28, -0.24]);
  } else if (kind === 3) {
    // Cheese
    pen.box(paint, -0.3, -0.2, 0.6, 0.09, 0.02);
    pen.poly(gold, [[-0.26, -0.21], [0.26, -0.21], [0.26, -0.38], [-0.08, -0.52]]);
    for (const [x, y, r] of [[-0.06, -0.29, 0.045], [0.12, -0.34, 0.05], [0.18, -0.25, 0.03]]) pen.disc(deep(look, gold, 0.3), x, y, r);
  } else {
    // Tank
    pen.box(paint, -0.32, -0.42, 0.64, 0.28, 0.14);
    for (const x of [-0.14, 0.14]) pen.line(trim, 0.045, [x, -0.41], [x, -0.15]);
    pen.box(trim, -0.06, -0.49, 0.12, 0.08, 0.02);
  }
  wheels(pen, attic, [-0.2, 0.2]);
}

// ── Things of the attic, standing on y = 0 ─────────

function drawHouse(pen: Pen, attic: Attic, wall: string, roof: string, tall: number, form: number) {
  const { look, lit } = attic;
  pen.box(deep(look, roof, 0.3), 0.1, -tall - 0.36, 0.09, 0.2, 0, 0.02);
  pen.box(wall, -0.24, -tall, 0.48, tall, 0);
  if (form === 0) pen.poly(roof, [[-0.32, -tall], [0, -tall - 0.34], [0.32, -tall]]);
  else if (form === 1) pen.poly(roof, [[-0.32, -tall], [-0.2, -tall - 0.26], [0.2, -tall - 0.26], [0.32, -tall]]);
  else {
    pen.poly(wall, [[-0.24, -tall], [-0.24, -tall - 0.12], [-0.12, -tall - 0.12], [-0.12, -tall - 0.24], [0.12, -tall - 0.24], [0.12, -tall - 0.12], [0.24, -tall - 0.12], [0.24, -tall]]);
    pen.disc(lit, 0, -tall - 0.08, 0.05);
  }
  for (let y = -tall + 0.1; y < -0.26; y += 0.2) for (const x of [-0.17, 0.05]) pen.box(lit, x, y, 0.12, 0.13, 0.01, 0.018);
  pen.box(roof, -0.06, -0.2, 0.12, 0.2, [0.05, 0.05, 0, 0], 0.018);
}

/** Books lying on each other, the widest at the bottom */
function drawBooks(pen: Pen, attic: Attic, first: number, count: number, wide: number) {
  const { look } = attic;
  let y = 0;
  for (let i = 0; i < count; i++) {
    const thick = 0.14 + wrap(first + i * 3, 3) * 0.035;
    const w = wide * (1 - i * 0.07 - wrap(first + i, 2) * 0.05);
    const shift = (wrap(first * 3 + i * 5, 5) - 2) * 0.03;
    const color = attic.at(first + i);
    y -= thick;
    pen.box(color, shift - w / 2, y, w, thick, 0.03);
    if (wrap(first + i, 3) === 0) pen.box(look.pale, shift + w / 2 - w * 0.42, y + 0.028, w * 0.42, thick - 0.056, 0, 0.012);
    else for (const t of [0.14, 0.86]) pen.line(attic.on(color, i), 0.035, [shift - w / 2 + w * t, y + 0.02], [shift - w / 2 + w * t, y + thick - 0.02]);
  }
  return y;
}

const carton = (pen: Pen, { look, plank }: Attic, w: number, h: number) => {
  pen.box(light(look, plank, 0.22), -w / 2, -h, w, h, 0.01);
  pen.poly(light(look, plank, 0.36), [[-w / 2, -h], [w / 2, -h], [w / 2 + 0.09, -h + 0.09], [-w / 2 - 0.09, -h + 0.09]], 0.02);
  pen.flat(look.pale, -0.045, -h + 0.1, 0.09, h * 0.34);
};

const trafo = (pen: Pen, attic: Attic, paint: string) => {
  const { look, gold, red, coal } = attic;
  pen.box(paint, -0.32, -0.44, 0.64, 0.44, 0.06);
  pen.ball(look.pale, -0.12, -0.25, 0.13);
  for (const a of [-2.6, -1.57, -0.5]) pen.line(coal, 0.02, polar(0.08, a, -0.12, -0.25), polar(0.11, a, -0.12, -0.25));
  pen.line(red, 0.035, [-0.12, -0.25], [-0.04, -0.33]);
  pen.ball(gold, 0.15, -0.32, 0.055);
  pen.ball(red, 0.15, -0.15, 0.055);
  for (const x of [-0.2, 0, 0.2]) pen.box(coal, x - 0.035, -0.52, 0.07, 0.09, 0.02, 0);
};

function drawSpider(pen: Pen, { look, coal, line, red }: Attic) {
  for (const s of [-1, 1]) for (let i = 0; i < 4; i++) pen.limb(coal, [[s * 0.12, -0.02 + i * 0.03], [s * (0.36 + i * 0.03), -0.26 + i * 0.13], [s * (0.5 - i * 0.02), 0.02 + i * 0.13]], [0.032, 0.028, 0.014], 0);
  pen.ball(coal, 0, 0, 0.25, 0.22, 0, 0.02);
  for (const [x, y, r] of [[-0.09, -0.05, 0.075], [0.09, -0.05, 0.075], [-0.17, -0.13, 0.03], [0.17, -0.13, 0.03]]) {
    pen.disc(look.pale, x, y, r);
    pen.disc(line, x, y + r * 0.2, r * 0.5);
  }
  pen.arc(look.pale, 0.026, 0, 0.05, 0.09, 0.3, Math.PI - 0.3);
  pen.box(red, -0.1, -0.38, 0.2, 0.17, 0.02, 0.02);
  pen.line(red, 0.05, [-0.17, -0.21], [0.17, -0.21]);
}

/** Lamp under the board above: it hangs down from (0, 0) */
const lampOf = (pen: Pen, { look, lit }: Attic, shade: string, drop: number) => {
  pen.line(look.ink, 0.035, [0, 0], [0, drop - 0.2]);
  pen.ball(lit, 0, drop + 0.02, 0.085);
  pen.form(shade, (c) => {
    c.moveTo(-0.27, drop);
    c.quadraticCurveTo(-0.2, drop - 0.2, 0, drop - 0.22);
    c.quadraticCurveTo(0.2, drop - 0.2, 0.27, drop);
    c.closePath();
  });
};

// scheme-mode: semantic — bg tints the boards of the roof, foregrounds for tracks, cables and trains
export const atticTrainSetWires: PatternGenerator = {
  name: 'attic-train-set-wires',
  displayName: 'Attic Train Set Wires',
  description:
    'Grandfather has not come down from the attic for weeks: the model railway has reached the chimney, wires run to every lamp of the small town, a mouse is the station master, a real spider is the monster of the tunnel, and tea comes by goods train.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const trackSize = getParam(options, paramDefs, 'trackSize');
    const wires = getParam(options, paramDefs, 'wires');
    const full = getParam(options, paramDefs, 'attic');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const kit = kitOf(look);
    const { tint } = kit;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.19, 36) * trackSize;
    const [slideX, slideY, firstScene, firstPaint, firstTrain] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.026);
    const paint = Math.floor(firstPaint * 30);

    const wall = single ? lerpColor(ink, pale, night ? 0.13 : 0.62) : lerpColor(lerpColor(tint(14, night ? 17 : 40, 40), tint(42, night ? 17 : 40, 40), 0.5), bg, night ? 0.1 : 0.1);
    const attic: Attic = {
      ...kit,
      at: (i) => single ? lerpColor(ink, pale, [0.94, 0.3, 0.76, 0.18, 0.5][wrap(i, 5)]) : colorAt(kit, i + paint),
      on: (behind, i = 0) => distinct(behind, [colorAt(kit, i + paint), pale, kit.gold, kit.coal], 110),
      wood: single ? lerpColor(ink, pale, night ? 0.24 : 0.42) : tint(24, night ? 26 : 32, 42),
      plank: single ? lerpColor(ink, pale, night ? 0.36 : 0.34) : tint(28, night ? 34 : 42, 44),
      glow: single ? pale : light(look, tint(46, 74, 85), 0.2),
      lit: single ? lerpColor(ink, pale, night ? 1 : 0.97) : tint(48, 80, 90),
      steel: lerpColor(ink, pale, 0.86),
    };

    const furOf = (i: number) => distinct(wall, [pale, tint(26, 60, 60), kit.coal, lerpColor(ink, pale, 0.68)].slice(wrap(i, 4)), 50);
    const PLACE = 3.0;
    const ROW = 2.16;
    const offX = (slideX - 0.5) * PLACE;
    const offY = (slideY - 0.5) * ROW;

    // Boards of the roof
    pen.flat(wall, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const seam = deep(look, wall, 0.3);
    for (let i = Math.floor((-halfX - offX) / 0.5) - 1; offX + i * 0.5 < halfX + 0.5; i++) {
      const x = offX + i * 0.5;
      if (wrap(i, 3) === 0) pen.flat(light(look, wall, 0.07), x, -halfY - 0.1, 0.5, halfY * 2 + 0.2);
      pen.line(seam, 0.028, [x, -halfY - 0.1], [x, halfY + 0.1]);
    }

    const first = Math.floor((-halfY - offY) / ROW) - 1;
    const rows: { row: number; base: number; shift: number; from: number; to: number }[] = [];
    for (let row = first; offY + row * ROW - ROW - 0.4 < halfY; row++) {
      const shift = offX + wrap(row * 0.5, 1) * PLACE;
      rows.push({ row, base: offY + row * ROW, shift, from: Math.floor((-halfX - shift) / PLACE) - 1, to: Math.ceil((halfX - shift) / PLACE) + 1 });
    }

    // Rafters lean against each other on every floor
    for (const { row, base, shift, from, to } of rows) for (let i = from; i <= to; i++) {
      const x = shift + i * PLACE;
      for (const s of [-1, 1]) {
        pen.poly(attic.wood, [[x + s * 0.08, base - ROW + 0.3], [x + s * 0.34, base - ROW + 0.3], [x + s * 1.5, base], [x + s * 1.24, base]]);
        pen.line(deep(look, attic.wood, 0.3), 0.022, [x + s * 0.3, base - ROW + 0.5], [x + s * 1.3, base - 0.12]);
      }
      // Light under the lamps
      const glow = ctx.createRadialGradient(x + 1.02, base - ROW + 0.8, 0.05, x + 1.02, base - ROW + 0.8, 1.9);
      const shows = rolls(placeAt(row, i, 5), 1)[0] < 0.35 + full * 0.6;
      if (!shows) continue;
      glow.addColorStop(0, withAlpha(attic.glow, 0.95));
      glow.addColorStop(0.5, withAlpha(attic.glow, 0.55));
      glow.addColorStop(1, withAlpha(attic.glow, 0));
      pen.facet(glow, [x + 0.8, base - ROW + 0.8], [x + 1.24, base - ROW + 0.8], [x + 2.1, base], [x - 0.06, base]);
    }

    // Lines from floor to floor
    const ramp = (x: number, base: number, way: number): Dot[] => dense([[x - way * 1.5, base + 0.06], [x - way * 0.9, base + 0.1], [x - way * 0.42, base + 0.42], [x, base + ROW * 0.5 + 0.04], [x + way * 0.42, base + ROW - 0.34], [x + way * 0.9, base + ROW - 0.02], [x + way * 1.5, base + ROW + 0.06]], 7);
    for (const { row, base, shift, from, to } of rows) for (let i = from; i <= to; i++) {
      const [a, b] = rolls(placeAt(row, i, 6), 2);
      if (a > 0.3 + full * 0.3) continue;
      drawTrack(pen, attic, attic.at(row * 2 + 1), ramp(shift + (i + 0.5) * PLACE, base, b < 0.5 ? 1 : -1));
    }

    for (const { row, base, shift, from, to } of rows) {
      // Bold cables step along the wall, side by side, and never change their colour
      const lanes = Math.round(1 + wires * 4);
      const step = (i: number) => (rolls(placeAt(row, i, 4), 1)[0] - 0.5) * 0.7;
      for (let lane = 0; lane < lanes; lane++) {
        const color = distinct(wall, [attic.at(row * 3 + lane * 2), attic.at(row * 3 + lane * 2 + 1), kit.gold, pale], 90);
        const points: Dot[] = [];
        for (let i = from; i <= to; i++) {
          const x = shift + i * PLACE;
          const [y0, y1] = [step(i), step(i + 1)];
          const lean = Math.sign(y1 - y0) * lane * 0.05;
          const at = (y: number) => base - 1.32 + y + lane * 0.13;
          points.push([x - 0.7, at(y0)], [x + 1.4 - Math.abs(y1 - y0) / 2 - lean, at(y0)], [x + 1.4 + Math.abs(y1 - y0) / 2 - lean, at(y1)]);
        }
        const trace = (c: Ctx) => points.forEach((p) => c.lineTo(...p));
        pen.stroke(deep(look, color, 0.72), 0.108, trace);
        pen.stroke(color, 0.066, trace);
      }

      // What stands behind the track
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i), 10);
        const x = shift + i * PLACE;
        if (Math.abs(x) > halfX + 1.9) continue;
        const n = i * 5 + row * 3 + Math.floor(firstScene * 48);
        const scene = wrap(n, 12);
        const wear = wearOf(look, wearAt(row, i), wall, kit.colors);
        const mirror = own[0] < 0.5;
        const stand = (dx: number, size: number, draw: (p: Pen) => void, flip = mirror) => pen.at(x + dx, base - 0.08, size, draw, 0, flip);
        const cap = distinct(wear.hair, [kit.blue, attic.at(n), pale], 60);
        const stander: Pose = { hip: [0, -0.44], neck: [0, -0.78], hands: [[-0.2, -0.5], [0.2, -0.5]], feet: [[-0.08, 0], [0.08, 0]], face: 0, mood: 'smile' };
        // On the right of each place stands a small town or a hill of things
        const town = (dx: number, count: number) => {
          for (let k = 0; k < count; k++) stand(dx + k * 0.52, 1, (p) => {
            const coat = attic.at(n + k * 2);
            drawHouse(p, attic, coat, attic.on(coat, n + k + 1), 0.4 + wrap(n + k * 2, 3) * 0.2, wrap(n + k, 3));
          }, false);
        };
        const pile = (dx: number) => {
          if (own[1] < 0.5) stand(dx, 1, (p) => {
            const top = drawBooks(p, attic, n, 4 + Math.floor(own[2] * 3), 0.86);
            if (own[3] < 0.5) p.at(0, top, 0.62, (q) => drawCat(q, furOf(n), deep(look, furOf(n), 0.4), own[5] < 0.5 ? 'sit' : 'reach'));
            else p.at(0, top, 0.7, (q) => trafo(q, attic, attic.at(n + 2)));
          }, false);
          else stand(dx, 1, (p) => {
            carton(p, attic, 0.86, 0.5);
            p.at(0.06, -0.5, 0.8, (q) => carton(q, attic, 0.74, 0.46));
            if (own[3] < 0.6) p.at(-0.02, -0.86, 0.6, (q) => drawCat(q, furOf(n + 1), deep(look, furOf(n + 1), 0.4), 'sleep'));
          }, false);
        };
        if (own[4] > 0.15 + full) {
          stand(0, 1, (p) => trafo(p, attic, attic.at(n + 1)));
          continue;
        }
        if (scene === 0) {
          // Grandfather at the controls
          town(0.62, 2);
          stand(-0.62, 1.5, (p) => drawPerson(p, { ...wear, style: 6, hat: 'cap', hatColor: cap, hair: lerpColor(ink, pale, 0.9), specs: kit.coal, legs: 'trousers', build: 1.25, child: false }, { ...stander, hands: [[-0.24, -0.98], [0.2, -0.46]] }, {
            held: [(q) => {
              q.line(attic.wood, 0.026, [0, 0.08], [0, -0.3]);
              q.poly(kit.green, [[0, -0.3], [0.2, -0.27], [0.2, -0.12], [0, -0.12]], 0.018);
            }, null],
          }));
        } else if (scene === 1) {
          town(-1.0, 4);
        } else if (scene === 2) {
          // The monster of the tunnel
          stand(0, 1, (p) => {
            p.at(-0.62, 0, 1, (q) => drawBooks(q, attic, n, 6, 0.56));
            p.at(0.62, 0, 1, (q) => drawBooks(q, attic, n + 3, 6, 0.56));
            p.box(ink, -0.4, -0.8, 0.8, 0.86, [0.4, 0.4, 0, 0]);
            p.at(0, -0.98, 1, (q) => drawBooks(q, attic, n + 1, 2, 1.7));
            p.at(0, -0.36, 1.1, (q) => drawSpider(q, attic));
          });
        } else if (scene === 3) {
          // The lady with her tea
          stand(-0.4, 1.46, (p) => drawPerson(p, { ...wear, style: 2, legs: 'skirt', child: false }, { ...stander, hands: [[-0.18, -0.5], [0.15, -0.7]], mood: 'shut' }, {
            held: [null, (q) => {
              q.box(pale, -0.07, -0.09, 0.14, 0.11, [0.01, 0.01, 0.05, 0.05], 0.02);
              q.arc(pale, 0.024, 0.09, -0.04, 0.035, -1.6, 1.6);
              q.curve(pale, 0.02, [[0, -0.13], [0.03, -0.18], [-0.01, -0.24]]);
            }],
          }));
          pile(0.8);
        } else if (scene === 4) {
          // The chimney with the station, and its master
          stand(-0.45, 1, (p) => {
            const brick = single ? lerpColor(ink, pale, 0.5) : tint(10, 46, 50);
            p.flat(brick, -0.42, -ROW + 0.4, 0.84, ROW - 0.4);
            for (let j = 0; j < 11; j++) {
              p.line(deep(look, brick, 0.4), 0.022, [-0.42, -j * 0.16], [0.42, -j * 0.16]);
              for (const k of [-0.28, 0, 0.28]) p.line(deep(look, brick, 0.4), 0.022, [k + (j % 2) * 0.14 - 0.07, -j * 0.16], [k + (j % 2) * 0.14 - 0.07, -j * 0.16 - 0.16]);
            }
            for (const s of [-1, 1]) p.line(deep(look, brick, 0.7), 0.026, [s * 0.42, 0], [s * 0.42, -ROW + 0.4]);
          }, false);
          stand(0.42, 1, (p) => {
            const coat = attic.at(n + 1);
            p.box(coat, -0.62, -0.62, 1.24, 0.62, 0);
            for (const k of [-0.5, -0.2, 0.32]) p.box(attic.lit, k, -0.44, 0.2, 0.26, [0.1, 0.1, 0, 0], 0.02);
            p.box(attic.on(coat, n), 0.06, -0.4, 0.2, 0.4, [0.1, 0.1, 0, 0], 0.02);
            p.poly(attic.on(coat, n + 2), [[-0.78, -0.6], [-0.56, -0.86], [0.56, -0.86], [0.78, -0.6]]);
            p.ball(pale, 0, -0.94, 0.16);
            p.line(kit.coal, 0.03, [0, -1.04], [0, -0.94], [0.07, -0.9]);
          }, false);
          stand(-0.62, 0.92, (p) => {
            const fur = distinct(wall, [lerpColor(ink, pale, 0.68), pale]);
            drawCritter(p, attic, { kind: 'mouse', fur, soft: light(look, single ? fur : tint(350, 74, 50), 0.3), top: kit.blue, trim: kit.gold }, [[-0.24, -0.4], [0.3, -0.86]], {
              over: (q) => {
                q.box(kit.red, -0.16, -0.34, 0.32, 0.16, 0.05);
                q.line(kit.gold, 0.035, [-0.17, -0.19], [0.17, -0.19]);
              },
              chest: (q) => [-0.46, -0.34, -0.22].forEach((y) => q.disc(kit.gold, 0, y, 0.025)),
            });
            p.line(attic.wood, 0.04, [0.3, -0.78], [0.3, -1.0]);
            p.ball(kit.green, 0.3, -1.08, 0.11);
          });
        } else if (scene === 5) {
          // The grandchild flies with delight
          stand(-0.5, 1.4, (p) => drawPerson(p, { ...wear, child: true, legs: 'shorts' }, { hip: [0, -0.35], neck: [0, -0.62], hands: [[-0.26, -0.88], [0.26, -0.88]], feet: [[-0.1, 0], [0.1, 0]], face: 0, mood: 'laugh' }));
          pile(0.72);
        } else if (scene === 6) {
          // Great-grandmother knits with cable
          stand(-0.2, 1.36, (p) => {
            const chair = attic.at(n + 1);
            p.box(chair, -0.36, -0.94, 0.72, 0.82, [0.22, 0.22, 0.04, 0.04]);
            for (const [u, v] of [[-0.2, -0.76], [0.2, -0.76], [0, -0.8]]) p.disc(attic.on(chair, n), u, v, 0.03);
            drawPerson(p, { ...wear, style: 2, hair: lerpColor(ink, pale, 0.94), specs: kit.coal, legs: 'skirt', child: false }, { hip: [0, -0.34], neck: [0, -0.66], hands: [[-0.1, -0.42], [0.1, -0.42]], feet: [[-0.1, -0.02], [0.1, -0.02]], legs: [1, -1], face: 0, mood: 'smile' });
            for (const s of [-1, 1]) p.box(chair, s * 0.34 - 0.08, -0.46, 0.16, 0.46, 0.05);
            p.blob(attic.on(wear.top, n + 3), [[-0.1, -0.42], [0.1, -0.42], [0.12, -0.12], [-0.08, -0.14]]);
            for (const s of [-1, 1]) p.line(attic.steel, 0.024, [s * 0.16, -0.5], [-s * 0.06, -0.4]);
          });
          town(0.82, 1);
        } else if (scene === 7) {
          pile(-0.62);
          town(0.4, 2);
        } else if (scene === 8) {
          // Mother changes a bulb
          stand(-0.3, 1.24, (p) => {
            for (const s of [-1, 1]) p.line(attic.steel, 0.05, [s * 0.26, 0.02], [s * 0.12, -0.62]);
            for (const t of [0.2, 0.5, 0.8]) p.line(attic.steel, 0.045, [-0.26 + t * 0.14, -t * 0.62], [0.26 - t * 0.14, -t * 0.62]);
            p.box(attic.at(n), -0.2, -0.64, 0.4, 0.07, 0.02);
            p.at(0, -0.62, 0.86, (q) => drawPerson(q, { ...wear, legs: 'trousers', style: 3, child: false }, { ...stander, hip: [0, -0.36], neck: [0, -0.68], hands: [[-0.18, -0.4], [0.24, -0.88]], legs: [1, -1] }, {
              held: [null, (h) => {
                h.ball(attic.lit, 0, -0.1, 0.085);
                h.box(attic.steel, -0.035, -0.04, 0.07, 0.06, 0.01, 0.015);
                for (let k = 0; k < 7; k++) h.line(attic.lit, 0.02, polar(0.12, -Math.PI + k * 0.52, 0, -0.1), polar(0.17, -Math.PI + k * 0.52, 0, -0.1));
              }],
            }));
          });
          pile(0.86);
        } else if (scene === 9) {
          // Father in a tangle
          stand(-0.4, 1.48, (p) => {
            drawPerson(p, { ...wear, legs: 'trousers', style: 0, child: false }, { ...stander, hands: [[-0.26, -0.62], [0.26, -0.62]], mood: 'open' });
            for (const [k, y] of [-0.66, -0.52, -0.36, -0.2].entries()) {
              const tone = attic.at(n + k);
              const loop: Dot[] = [[-0.3, y - 0.02], [-0.08, y + 0.08], [0.12, y + 0.02], [0.3, y + 0.1]];
              p.curve(deep(look, tone, 0.7), 0.06, loop);
              p.curve(tone, 0.038, loop);
            }
          });
          stand(0.7, 1.35, (p) => trafo(p, attic, attic.at(n + 1)));
        } else if (scene === 10) {
          // A model sees the model
          town(-1.0, 2);
          stand(0.5, 1.4, (p) => drawPerson(p, { ...wear, child: true, style: 5, legs: 'skirt' }, { hip: [-0.02, -0.33], neck: [0.02, -0.6], hands: [[-0.18, -0.3], [0.22, -0.5]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'smile' }, { held: [null, (q) => q.at(0.04, 0.03, 0.52, (h) => drawLoco(h, attic, wrap(n, 4), attic.at(n + 2), attic.on(attic.at(n + 2), n)))] }), false);
        } else {
          // A giant bulb lights a street
          stand(-0.7, 1, (p) => {
            const g = ctx.createRadialGradient(0, -0.8, 0.1, 0, -0.8, 1);
            g.addColorStop(0, withAlpha(attic.glow, 0.8));
            g.addColorStop(1, withAlpha(attic.glow, 0));
            p.disc(g, 0, -0.8, 1);
            p.box(attic.at(n), -0.24, -0.22, 0.48, 0.22, 0.04);
            p.box(attic.steel, -0.13, -0.44, 0.26, 0.24, 0.03);
            p.blob(attic.lit, [[-0.12, -0.44], [-0.32, -0.8], [0, -1.18], [0.32, -0.8], [0.12, -0.44]]);
            p.curve(kit.red, 0.03, [[-0.06, -0.46], [-0.12, -0.76], [0, -0.66], [0.12, -0.76], [0.06, -0.46]]);
          });
          town(0.1, 3);
        }
      }

      // The board with the track
      const bed = attic.at(row * 2 + 1);
      pen.box(attic.plank, -halfX - 0.4, base + 0.2, halfX * 2 + 0.8, 0.2, 0);
      const flat: Dot[] = [];
      for (let k = Math.floor((-halfX - offX) / 0.38) - 2; offX + k * 0.38 < halfX + 0.8; k++) flat.push([offX + k * 0.38, base + 0.06]);
      drawTrack(pen, attic, bed, flat);
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i, 2), 6);
        const x = shift + i * PLACE;
        // Cables hang over the edge, from plug to plug, and feed the lamps below
        if (own[0] < wires) for (const [k, dx] of [-0.9, -0.2].entries()) {
          if (k && own[1] > wires) continue;
          const tone = distinct(attic.plank, [attic.at(i + row + k * 2), attic.at(i + row + k * 2 + 1), pale], 80);
          const swag: Dot[] = [[x + dx, base + 0.3], [x + dx + 0.3, base + 0.56 + own[2] * 0.16], [x + dx + 0.74, base + 0.52], [x + dx + 1.0, base + 0.3]];
          pen.curve(deep(look, tone, 0.72), 0.1, swag);
          pen.curve(tone, 0.062, swag);
          for (const q of [swag[0], swag[3]]) pen.box(kit.coal, q[0] - 0.06, q[1] - 0.05, 0.12, 0.1, 0.02, 0.016);
        }
      }
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i, 3), 8);
        const x = shift + i * PLACE + (own[0] - 0.5) * 0.7 + 0.2;
        const n = i * 3 + row * 5 + Math.floor(firstTrain * 40);
        if (own[1] > 0.12 + full * 0.9) continue;
        const cars = 1 + Math.floor(own[2] * 2.6);
        const flip = own[3] < 0.4;
        const coat = distinct(bed, [attic.at(n), attic.at(n + 1), attic.at(n + 2)], 70);
        pen.at(x, base + 0.12, 0.92, (p) => {
          for (let k = cars; k >= 1; k--) p.at(-k * 0.74 + 0.5, 0, 1, (q) => {
            const c = distinct(bed, [attic.at(n + k), attic.at(n + k + 1)], 60);
            drawWagon(q, attic, wrap(n + k * 2, 5), c, attic.on(c, n + k));
          });
          p.at(0.52, 0, 1.06, (q) => drawLoco(q, attic, wrap(n, 4), coat, attic.on(coat, n + 1)));
          if (wrap(n, 4) === 0) for (const [sx, sy, r] of [[0.7, -0.72, 0.08], [0.58, -0.88, 0.11], [0.4, -1.04, 0.14]]) p.ball(withAlpha(pale, 0.9), sx, sy, r, undefined, 0, 0.014);
        }, 0, flip);
      }
    }
    // Lamps hang from the boards
    for (const { row, base, shift, from, to } of rows) for (let i = from; i <= to; i++) {
      if (rolls(placeAt(row, i, 5), 1)[0] >= 0.35 + full * 0.6) continue;
      pen.at(shift + i * PLACE + 1.02, base - ROW + 0.4, 1, (p) => lampOf(p, attic, attic.at(i * 2 + row), 0.42));
    }
    ctx.restore();
  },
};
