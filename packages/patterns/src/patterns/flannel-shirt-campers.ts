import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'checkSize', label: 'Check Size', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1.05 },
  { type: 'slider', key: 'camp', label: 'Camp', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'campers', label: 'Campers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** A soft shadow on the ground */
const shadow = (pen: Pen, x: number, y: number, rx: number, ry = rx * 0.14) => pen.disc(withAlpha(pen.look.ink, 0.22), x, y, rx, ry);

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
const CHEER: Pose = { hip: [0, -0.44], neck: [0, -0.78], hands: [[-0.24, -1.0], [0.24, -1.0]], feet: [[-0.1, 0], [0.1, 0]], face: 0, arms: [-1, 1], mood: 'laugh' };
/** On a seat at y = 0 */
const SIT: Pose = { hip: [0, -0.06], neck: [-0.02, -0.41], hands: [[0.22, -0.12], [0.2, -0.16]], feet: [[0.3, 0.32], [0.24, 0.34]], face: 1 };
const posed = (base: Pose, change: Partial<Pose>): Pose => ({ ...base, ...change });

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

function fire(pen: Pen, stage: Stage) {
  const { look } = stage;
  for (const [a, b] of [[-0.42, 0.3], [0.42, -0.3]]) pen.limb(stage.brown, [[a, 0.08], [b, -0.08]], [0.08, 0.07]);
  pen.blob(stage.red, [[-0.4, 0], [-0.46, -0.42], [-0.28, -0.8], [-0.2, -0.5], [0.02, -1.12], [0.18, -0.62], [0.36, -0.84], [0.46, -0.36], [0.36, 0], [0, 0.08]]);
  pen.blob(stage.gold, [[-0.26, 0], [-0.3, -0.34], [-0.14, -0.4], [0.02, -0.74], [0.16, -0.42], [0.3, -0.32], [0.26, 0], [0, 0.05]]);
  for (const s of [-1, 1]) pen.disc(look.ink, s * 0.11 + 0.02, -0.26, 0.036, 0.055);
  pen.arc(look.ink, 0.035, 0.02, -0.2, 0.08, 0.2, Math.PI - 0.2);
  for (const [x, y] of [[-0.3, -1.06], [0.22, -1.2], [0.42, -1.04]]) pen.disc(stage.gold, x, y, 0.04);
}

function squirrel(pen: Pen, stage: Stage) {
  const fur = stage.tint(16, 46, 56);
  pen.limb(fur, [[-0.12, -0.04], [-0.46, -0.24], [-0.42, -0.72], [-0.16, -0.7]], [0.1, 0.17, 0.17, 0.08]);
  pen.blob(fur, [[-0.2, 0], [-0.18, -0.4], [0.06, -0.52], [0.22, -0.26], [0.2, 0]]);
  pen.ball(fur, 0.12, -0.64, 0.2, 0.17);
  for (const x of [0, 0.18]) pen.poly(fur, [[x - 0.05, -0.76], [x, -0.96], [x + 0.07, -0.77]]);
  pen.disc(pen.look.ink, 0.18, -0.66, 0.03);
  pen.ball(pen.look.pale, 0.08, -0.24, 0.1, 0.16, 0, 0);
}

function hedgehog(pen: Pen, stage: Stage) {
  const spine = stage.tint(26, 34, 30);
  pen.blob(stage.tint(32, 74, 40), [[0.1, -0.02], [0.12, -0.36], [0.4, -0.3], [0.66, -0.12], [0.5, 0.0]]);
  pen.poly(spine, Array.from({ length: 15 }, (_, i) => polar(i % 2 ? 0.36 : 0.5, Math.PI * (0.98 + i * 0.057), -0.06, -0.02)));
  pen.disc(pen.look.ink, 0.66, -0.13, 0.05);
  pen.disc(pen.look.ink, 0.38, -0.2, 0.035);
}

function fox(pen: Pen, stage: Stage) {
  const fur = stage.tint(18, 56, 70);
  const { pale, ink } = pen.look;
  pen.limb(fur, [[-0.2, -0.1], [-0.56, -0.12], [-0.72, -0.44]], [0.09, 0.15, 0.05]);
  pen.blob(fur, [[-0.24, 0], [-0.24, -0.4], [0.0, -0.66], [0.2, -0.4], [0.2, 0]]);
  pen.blob(pale, [[-0.02, -0.52], [0.14, -0.4], [0.1, -0.16], [-0.06, -0.24]], 0);
  for (const s of [-1, 1]) pen.poly(fur, [[0.02 + s * 0.22, -0.8], [0.02 + s * 0.22, -1.1], [0.02 + s * 0.02, -0.92]]);
  pen.blob(fur, [[-0.26, -0.84], [0.02, -0.96], [0.3, -0.84], [0.02, -0.52]]);
  for (const s of [-1, 1]) {
    pen.blob(pale, [[0.02 + s * 0.25, -0.8], [0.02 + s * 0.02, -0.7], [0.02 + s * 0.02, -0.56]], 0);
    pen.disc(ink, 0.02 + s * 0.1, -0.78, 0.028);
  }
  pen.disc(ink, 0.02, -0.55, 0.045);
}

function duck(pen: Pen, stage: Stage) {
  const { pale, ink } = pen.look;
  pen.blob(pale, [[-0.44, -0.34], [-0.2, -0.24], [0.1, -0.3], [0.2, -0.12], [0, 0], [-0.26, -0.02]]);
  pen.limb(stage.green, [[0.12, -0.24], [0.16, -0.5]], [0.09, 0.12]);
  pen.blob(stage.gold, [[0.24, -0.54], [0.44, -0.48], [0.26, -0.42]]);
  pen.disc(ink, 0.18, -0.54, 0.025);
}

function moose(pen: Pen, stage: Stage, coat: Coat, load: Load | undefined, n: number, step: number, calf = false) {
  const { look } = stage;
  const { fur, sock, horn } = coat;
  const far = deep(look, fur, 0.24);
  const reach = load?.runs ? 1.7 : 1;
  const leg = (color: string, x: number, swing: number, back: boolean, w: number) => {
    const foot: Dot = [x + swing * reach, load?.runs && swing > 0 ? -0.14 : 0];
    const knee: Dot = [x + swing * 0.4 * reach + (back ? -0.09 : 0.06), -0.62];
    pen.limb(color, [[x, -1.25], knee, [foot[0] - 0.02, foot[1] - 0.1]], [w, w * 0.56, w * 0.42]);
    pen.limb(lerpColor(sock, color, color === far ? 0.35 : 0), [between(knee, foot, 0.25), [foot[0] - 0.02, foot[1] - 0.1]], [w * 0.5, w * 0.44], 0);
    pen.blob(stage.coal, [[foot[0] - 0.09, foot[1] - 0.12], [foot[0] + 0.05, foot[1] - 0.12], [foot[0] + 0.13, foot[1]], [foot[0] - 0.1, foot[1]]]);
  };
  const swing = 0.26 * step;
  leg(far, -0.5, -swing, true, 0.19);
  leg(far, 0.52, swing, false, 0.17);
  const neck: Dot = [0.92, -1.72];
  const crown: Dot = [1.08, -2.16];
  const palm = (side: number, at: Load['back'], color: string) => pen.at(crown[0] + side * 0.05, crown[1], side < 0 ? 1 : 0.86, (p) => {
    if (at) p.at(SHELF[0] * side, SHELF[1] + 0.05, 1, (q) => at(q, stage, n));
    p.blob(color, PALM.map(([x, y]): Dot => [x * side, y]));
    p.curve(deep(look, color, 0.25), 0.035, [[side * 0.2, -0.1], [side * 0.5, -0.12], [side * 0.84, -0.22]]);
  });
  if (!calf) palm(1, load?.front, deep(look, horn, 0.14));
  pen.limb(fur, [[-0.84, -1.42], [-0.98, -1.26]], [0.07, 0.04]);
  pen.blob(fur, [[-0.88, -1.36], [-0.66, -1.64], [-0.1, -1.66], [0.34, -1.92], [0.74, -1.88], [0.86, -1.5], [0.62, -1.08], [0.0, -1.06], [-0.6, -1.1], [-0.86, -1.18]]);
  leg(fur, -0.6, swing, true, 0.22);
  leg(fur, 0.42, -swing, false, 0.19);
  // The knee joints vanish in the body
  pen.blob(fur, [[-0.8, -1.4], [-0.5, -1.55], [0.4, -1.7], [0.7, -1.5], [0.56, -1.14], [0, -1.12], [-0.6, -1.14]], 0);
  pen.limb(fur, [[0.55, -1.52], [0.86, -1.72], [1.1, -1.92]], [0.38, 0.28, 0.21]);
  pen.blob(fur, [[0.05, -1.5], [0.34, -1.82], [0.72, -1.72], [0.66, -1.36], [0.5, -1.16], [0.1, -1.18]], 0);
  if (load?.saddle) pen.at(-0.2, -1.62, 1, (p) => load.saddle?.(p, stage, n));
  // Beard and head
  pen.blob(far, [[0.98, -1.7], [1.2, -1.66], [1.14, -1.34], [1.06, -1.28]]);
  if (load?.neck) pen.at(neck[0] - 0.06, neck[1] + 0.02, 1, (p) => load.neck?.(p, stage, n), -0.12);
  pen.limb(fur, [[1.05, -2.02], [1.32, -1.82], [1.58, -1.56]], [0.2, 0.17, 0.2]);
  pen.blob(sock, [[1.46, -1.72], [1.68, -1.76], [1.84, -1.56], [1.8, -1.34], [1.62, -1.3], [1.42, -1.46]]);
  pen.disc(look.ink, 1.74, -1.58, 0.035, 0.05);
  pen.curve(look.ink, 0.035, [[1.74, -1.4], [1.62, -1.4], [1.52, -1.48]]);
  const eye = distinct(fur, [look.ink, look.pale], 60);
  if (load?.shades) {
    pen.blob(stage.coal, [[1.16, -2.04], [1.42, -1.98], [1.4, -1.82], [1.22, -1.84]]);
    pen.line(stage.coal, 0.045, [1.16, -2.0], [0.98, -2.06]);
  } else if (load?.eyes === 'shut') pen.arc(eye, 0.045, 1.26, -1.94, 0.07, 0.2, Math.PI);
  else {
    if (load?.eyes === 'wide') pen.disc(look.pale, 1.26, -1.92, 0.1);
    pen.disc(load?.eyes === 'wide' ? look.ink : eye, 1.27, -1.92, 0.045, 0.06);
  }
  pen.blob(fur, [[1.0, -2.08], [0.8, -2.2], [0.64, -2.12], [0.76, -2.0], [0.94, -1.96]]);
  if (!calf) {
    palm(-1, load?.back, horn);
    if (load?.hang) pen.at(crown[0] - 0.62, crown[1] + 0.02, 1, (p) => load.hang?.(p, stage, n));
  }
}
interface Coat {
  fur: string;
  /** Legs and muzzle */
  sock: string;
  horn: string;
}
interface Load {
  /** Lies on the antler behind; (0, 0) is the middle of the shelf, which is about 0.8 wide */
  back?: (pen: Pen, stage: Stage, n: number) => void;
  /** The same on the other antler */
  front?: (pen: Pen, stage: Stage, n: number) => void;
  /** Hangs from the antler behind */
  hang?: (pen: Pen, stage: Stage, n: number) => void;
  /** On the back, where y = 0 is the fur */
  saddle?: (pen: Pen, stage: Stage, n: number) => void;
  /** Around the neck, which is 0.25 wide at each side */
  neck?: (pen: Pen, stage: Stage, n: number) => void;
  eyes?: 'open' | 'shut' | 'wide';
  shades?: boolean;
  runs?: boolean;
}
const PALM: readonly Dot[] = [[0, 0], [0.22, -0.02], [0.44, 0.02], [0.78, -0.04], [1.06, -0.3], [1.14, -0.62], [0.95, -0.38], [0.88, -0.6], [0.75, -0.38], [0.62, -0.57], [0.52, -0.37], [0.37, -0.55], [0.29, -0.3], [0.12, -0.18]];
const SHELF: Dot = [0.64, -0.5];

// ── Checks ─────────

/** A stripe of a check: where it starts, how wide it is, and which of the three colours it has. A repeat is one long. */
type Stripe = readonly [number, number, 0 | 1 | 2];
interface Check {
  warp: readonly Stripe[];
  weft: readonly Stripe[];
  size: number;
  /** Runs at a slant */
  bias?: boolean;
}
const both = (size: number, ...stripes: Stripe[]): Check => ({ warp: stripes, weft: stripes, size });
const CHECKS: readonly Check[] = [
  both(1, [0, 0.5, 1]),
  both(1.3, [0, 0.42, 1], [0.66, 0.1, 2]),
  both(1, [0, 0.14, 2]),
  both(1.4, [0, 0.16, 1], [0.24, 0.16, 1], [0.66, 0.08, 2]),
  both(0.72, [0, 0.5, 1]),
  { warp: [[0, 0.5, 1]], weft: [[0, 0.5, 2]], size: 1.05 },
  both(1.2, [0, 0.1, 1], [0.5, 0.1, 2]),
  { ...both(1.05, [0, 0.46, 1]), bias: true },
  both(1.6, [0, 0.36, 1], [0.42, 0.06, 2], [0.54, 0.24, 2], [0.86, 0.06, 1]),
  { warp: [[0, 0.3, 1], [0.5, 0.12, 2]], weft: [[0, 0.62, 1]], size: 1.25 },
  { ...both(1.1, [0, 0.13, 2], [0.24, 0.13, 1]), bias: true },
  both(1.5, [0, 0.12, 1], [0.18, 0.2, 1], [0.44, 0.3, 1]),
  { warp: [[0, 0.24, 2], [0.34, 0.24, 1]], weft: [[0, 0.24, 1], [0.34, 0.24, 2]], size: 1.35 },
];

/** Cloth on the roll: its check and its three colours */
interface Cloth {
  kind: number;
  colors: readonly [string, string, string];
  scale: number;
}
/** From a place on the cloth to a place in the picture */
type Lie = (u: number, v: number) => Dot;

/** Weaves the check into what is clipped. The cloth reaches from (-a, 0) to (a, b). */
function weave(pen: Pen, { kind, colors, scale }: Cloth, lie: Lie, a: number, b: number, size: number, bends = 5) {
  const { warp, weft, bias, size: own } = CHECKS[wrap(kind, CHECKS.length)];
  const step = size * own * scale;
  if (step * pen.pixel < 2.2) return;
  const strip = (from: (t: number) => Dot, to: (t: number) => Dot, color: string) => {
    const points: Dot[] = [];
    for (let k = 0; k <= bends; k++) points.push(from(k / bends));
    for (let k = bends; k >= 0; k--) points.push(to(k / bends));
    pen.poly(color, points, 0);
  };
  const lean = bias ? b : 0;
  for (const [stripes, across] of [[warp, false], [weft, true]] as const) {
    const [low, high] = across && !bias ? [0, b] : [-a - lean, a + (across ? lean : lean)];
    for (let k = Math.floor(low / step); k * step < high; k++) for (const [start, wide, c] of stripes) {
      const [p, q] = [(k + start) * step, (k + start + wide) * step];
      const color = withAlpha(colors[c], c === 2 ? 0.86 : 0.6);
      if (bias) strip((t) => lie(p + (across ? 1 : -1) * (t - 0.5) * b, t * b), (t) => lie(q + (across ? 1 : -1) * (t - 0.5) * b, t * b), color);
      else if (across) strip((t) => lie(mix(-a, a, t), p), (t) => lie(mix(-a, a, t), q), color);
      else strip((t) => lie(p, t * b), (t) => lie(q, t * b), color);
    }
  }
}

/** Checked cloth in a smooth or a cornered outline */
function cloth(pen: Pen, stuff: Cloth, points: readonly Dot[], lie: Lie, a: number, b: number, size = 0.3, smooth = true) {
  const trace = (c: Ctx) => {
    if (smooth) return traceSmooth(c, points);
    for (const point of points) c.lineTo(...point);
    c.closePath();
  };
  pen.form(stuff.colors[0], trace);
  pen.clip(trace, () => weave(pen, stuff, lie, a, b, size));
}

/** A sleeve or a leg in checked cloth */
function tube(pen: Pen, stuff: Cloth, points: readonly Dot[], widths: readonly number[], size: number) {
  pen.limb(stuff.colors[0], points, widths);
  const band = bandOf(points, widths, pen.pixel > 60 ? 5 : 3);
  const wide = Math.max(...widths);
  pen.clip((c) => band.outline(c), () => weave(pen, stuff, (u, v) => band.at(v / band.long, u / wide), wide, band.long, size));
}

// ── The shirt ─────────

function collar(pen: Pen, color: string, x: number, y: number, w: number) {
  for (const s of [-1, 1]) pen.poly(color, [[x, y + w * 0.12], [x + s * w * 0.72, y - w * 0.3], [x + s * w * 0.95, y + w * 0.34], [x + s * w * 0.42, y + w * 0.72]]);
}
function buttons(pen: Pen, color: string, x: number, top: number, bottom: number, r: number) {
  pen.line(withAlpha(pen.look.ink, 0.4), r * 0.4, [x - r * 1.9, top], [x - r * 1.9, bottom]);
  for (let k = 0; k < 4; k++) pen.disc(color, x, mix(top, bottom, (k + 0.5) / 4), r);
}

/** A shirt without anybody in it. It is `w` wide and `h` long and hangs from y = 0. */
function shirt(pen: Pen, stuff: Cloth, w: number, h: number, size: number, arms: readonly [Dot, Dot]) {
  for (const [k, s] of [[0, -1], [1, 1]] as const) {
    const from: Dot = [s * w * 0.4, h * 0.14];
    tube(pen, stuff, [from, between(from, arms[k], 0.5), arms[k]], [w * 0.17, w * 0.14, w * 0.12], size);
    pen.limb(deep(pen.look, stuff.colors[0], 0.3), [between(from, arms[k], 0.94), arms[k]], [w * 0.13, w * 0.13]);
  }
  const wave = (v: number) => Math.sin(v * 5) * w * 0.025;
  cloth(pen, stuff, [[-w * 0.22, 0], [w * 0.22, 0], [w * 0.5, h * 0.09], [w * 0.47, h * 0.5], [w * 0.5, h * 0.96], [w * 0.2, h * 1.03], [0, h * 0.95], [-w * 0.2, h * 1.03], [-w * 0.5, h * 0.96], [-w * 0.47, h * 0.5], [-w * 0.5, h * 0.09]], (u, v) => [u + wave(v), v + (u * u) / w * 0.2], w * 0.6, h * 1.1, size, false);
  buttons(pen, pen.look.pale, 0, h * 0.14, h * 0.94, w * 0.032);
  collar(pen, stuff.colors[0], 0, h * 0.02, w * 0.28);
}

/** A person in the shirt that everyone has */
function camper(pen: Pen, stuff: Cloth, wear: Wear, x: number, y: number, size: number, pose: Pose, extra: Extras = {}, mirror = false) {
  const { hip, neck, hands, face = 1 } = pose;
  const front = face === 0;
  const way = face < 0 ? -1 : 1;
  const arms = pose.arms ?? (front ? [1, -1] : [way, way]);
  const spine = Math.hypot(hip[0] - neck[0], hip[1] - neck[1]);
  const check = 0.1;
  const { build } = wear;
  const thin = 0.86 + (build - 1) * 0.6;
  const sleeve = (i: 0 | 1) => (p: Pen) => {
    const at = (along: number, across: number): Dot => [mix(neck[0], hip[0], along) + ((hip[1] - neck[1]) / spine) * across, mix(neck[1], hip[1], along) - ((hip[0] - neck[0]) / spine) * across];
    const side = i ? 1 : -1;
    const start = at(0.16, front ? side * 0.074 * build : side * way * 0.026);
    const joint = elbow(start, hands[i], 0.168, 0.162, arms[i]);
    p.at(-hands[i][0], -hands[i][1], 1, (q) => {
      tube(q, stuff, [start, joint, between(joint, hands[i], 0.76)], [0.052 * thin, 0.046 * thin, 0.04 * thin], check);
      q.limb(deep(q.look, stuff.colors[0], 0.3), [between(joint, hands[i], 0.74), between(joint, hands[i], 0.84)], [0.041 * thin, 0.041 * thin]);
      q.ball(wear.skin, hands[i][0], hands[i][1], 0.033);
    });
    extra.held?.[i]?.(p);
  };
  // Children have no grey hair
  const { hairs, ink } = pen.look;
  const hair = wear.child ? distinct(wear.skin, [...hairs, ink], 60) : wear.hair;
  pen.at(x, y, size, (p) => drawPerson(p, {
    ...wear, hair, top: stuff.colors[0], cloth: 0, sleeve: 0.95,
    weave: (q, at) => {
      weave(q, stuff, (u, v) => at(v / spine + u * u * 4, u), 0.15, spine * 1.2, check);
      if (front) buttons(q, q.look.pale, at(0, 0)[0], at(0.14, 0)[1], at(0.92, 0)[1], 0.009);
    },
  }, pose, {
    ...extra,
    chest: (q) => {
      collar(q, stuff.colors[0], front ? 0 : way * 0.03, 0.015, 0.066);
      extra.chest?.(q);
    },
    held: [sleeve(0), sleeve(1)],
  }), 0, mirror);
}

// ── Animals ─────────

/** He has come for breakfast, in the wrong shirt */
function bear(pen: Pen, stage: Stage, stuff: Cloth, fur: string) {
  const { look } = stage;
  const muzzle = light(look, fur, 0.45);
  for (const s of [-1, 1]) {
    pen.limb(fur, [[s * 0.3, -0.3], [s * 0.72, -0.14]], [0.26, 0.2]);
    pen.ball(fur, s * 0.8, -0.24, 0.2, 0.27);
    pen.disc(muzzle, s * 0.82, -0.2, 0.1, 0.12);
    for (const k of [-1, 0, 1]) pen.disc(muzzle, s * 0.82 + k * 0.085, -0.38, 0.034);
  }
  cloth(pen, stuff, [[-0.36, -1.3], [0.36, -1.3], [0.58, -0.9], [0.66, -0.4], [0.5, -0.12], [0, -0.06], [-0.5, -0.12], [-0.66, -0.4], [-0.58, -0.9]], (u, v) => [u * (0.72 + v * 0.3), -1.36 + v - u * u * 0.1 + v * u * u * 0.3], 0.95, 1.5, 0.25);
  buttons(pen, look.pale, 0, -1.02, -0.16, 0.035);
  for (const s of [-1, 1]) pen.ball(fur, s * 0.31, -1.95, 0.14);
  for (const s of [-1, 1]) pen.disc(muzzle, s * 0.31, -1.95, 0.07);
  pen.ball(fur, 0, -1.64, 0.44, 0.39);
  collar(pen, stuff.colors[0], 0, -1.28, 0.3);
  pen.ball(muzzle, 0, -1.52, 0.21, 0.16, 0, 0);
  pen.blob(look.ink, [[-0.08, -1.63], [0.08, -1.63], [0, -1.54]], 0);
  pen.arc(look.ink, 0.03, 0, -1.52, 0.1, 0.3, Math.PI - 0.3);
  for (const s of [-1, 1]) pen.disc(distinct(fur, [look.ink, look.pale], 60), s * 0.16, -1.72, 0.036, 0.05);
  // The breakfast
  pen.ball(look.pale, 0, -0.62, 0.4, 0.1);
  for (const k of [0, 1, 2, 3]) pen.ball(stage.gold, (k % 2) * 0.03, -0.66 - k * 0.075, 0.25, 0.06);
  pen.box(light(look, stage.gold, 0.6), -0.06, -0.98, 0.13, 0.07, 0.02);
  pen.limb(deep(look, stage.brown, 0.2), [[0.16, -0.92], [0.24, -0.8], [0.23, -0.7]], [0.04, 0.035, 0.03], 0);
  for (const [k, s] of [[0, -1], [1, 1]] as const) {
    const hand: Dot = k ? [0.62, -1.24] : [-0.4, -0.62];
    tube(pen, stuff, [[s * 0.46, -1.12], [s * (k ? 0.84 : 0.76), -0.84], between([s * (k ? 0.84 : 0.76), -0.84], hand, 0.8)], [0.17, 0.15, 0.13], 0.25);
    pen.ball(fur, hand[0], hand[1], 0.13);
    if (k) {
      pen.line(look.pale, 0.05, [0.62, -1.16], [0.62, -1.6]);
      for (const d of [-0.07, 0, 0.07]) pen.line(look.pale, 0.035, [0.62 + d, -1.58], [0.62 + d, -1.78]);
    }
  }
}

// ── What goes on in the camp ─────────

interface Site {
  stage: Stage;
  /** The shirt that everyone has */
  shirt: Cloth;
  /** All other checked things */
  other: (i: number) => Cloth;
  wear: (i: number) => Wear;
  /** Is somebody there? */
  here: (i: number) => boolean;
  /** Is a thing there? */
  has: (i: number) => boolean;
  n: number;
}
type Scene = (pen: Pen, site: Site) => void;

const log = (pen: Pen, stage: Stage, x: number, y: number, long: number) => {
  pen.box(stage.brown, x - long / 2, y - 0.4, long, 0.4, 0.18);
  for (const [a, b] of [[-0.3, 0.1], [0.1, 0.36]]) pen.line(deep(stage.look, stage.brown, 0.3), 0.03, [x + a * long, y - 0.24], [x + b * long, y - 0.24]);
  pen.ball(stage.tint(36, 74, 40), x + long / 2 - 0.05, y - 0.2, 0.13, 0.2);
  pen.arc(stage.brown, 0.03, x + long / 2 - 0.05, y - 0.2, 0.07, 0, TAU);
};
const sausage = (pen: Pen, stage: Stage, from: Dot, to: Dot) => {
  const turn = Math.atan2(to[1] - from[1], to[0] - from[0]);
  pen.limb(stage.brown, [from, to], [0.022, 0.014], 0.012);
  pen.at(to[0], to[1], 1, (p) => {
    p.limb(stage.red, [[-0.13, 0], [0, 0.02], [0.13, 0]], [0.045, 0.05, 0.045], 0.014);
    for (const x of [-0.06, 0.02, 0.1]) p.line(light(stage.look, stage.red, 0.5), 0.014, [x, -0.025], [x - 0.03, 0.03]);
  }, turn);
};
const mug = (pen: Pen, color: string, x: number, y: number) => {
  pen.arc(color, 0.035, x + 0.1, y - 0.1, 0.06, -1.5, 1.5);
  pen.box(color, x - 0.09, y - 0.2, 0.18, 0.2, 0.03);
  pen.curve(pen.look.pale, 0.025, [[x, y - 0.27], [x + 0.04, y - 0.34], [x - 0.02, y - 0.42]]);
};
const lantern = (pen: Pen, stage: Stage, x: number, y: number) => {
  pen.disc(withAlpha(stage.gold, 0.3), x, y - 0.24, 0.36);
  pen.arc(stage.coal, 0.03, x, y - 0.42, 0.12, Math.PI, TAU);
  pen.box(light(stage.look, stage.gold, 0.5), x - 0.11, y - 0.4, 0.22, 0.34, 0.04);
  pen.blob(stage.red, [[x - 0.05, y - 0.12], [x, y - 0.32], [x + 0.05, y - 0.12]], 0);
  for (const dy of [-0.44, -0.08]) pen.box(stage.coal, x - 0.14, y + dy, 0.28, 0.08, 0.02);
};

const SCENES: readonly Scene[] = [
  (pen, { stage, shirt: own, wear, here }) => {
    // One shirt is the tent
    for (const s of [-1, 1]) {
      pen.line(stage.look.pale, 0.03, [s * 1.34, -0.72], [s * 1.68, 0.02]);
      pen.limb(stage.brown, [[s * 1.68, -0.1], [s * 1.64, 0.08]], [0.035, 0.03]);
    }
    const [w, h] = [1.02, 2.0];
    pen.line(stage.brown, 0.08, [0, -h - 0.3], [0, -1.4]);
    for (const s of [-1, 1]) tube(pen, own, [[s * 0.36, -1.74], [s * 0.86, -1.3], [s * 1.3, -0.72]], [0.2, 0.19, 0.17], 0.3);
    cloth(pen, own, [[-0.2, -h], [0.2, -h], [0.44, -h + 0.18], [w, 0], [0.4, 0.05], [-0.4, 0.05], [-w, 0], [-0.44, -h + 0.18]], (u, v) => [u * (0.42 + v * 0.42), -h + v + u * u * 0.14], 1.3, 2.2, 0.3, false);
    pen.poly(deep(stage.look, stage.brown, 0.5), [[0, -1.24], [0.4, 0.04], [-0.4, 0.04]]);
    const one = wear(1);
    pen.at(0, -0.36, 0.25, (p) => drawHead(p, { ...one, hat: 'bobble' }, 0, here(1) ? 'smile' : 'sleep'), 0, false, 0.12);
    for (const s of [-1, 1]) pen.ball(one.skin, s * 0.24, -0.08, 0.07, 0.06);
    buttons(pen, stage.look.pale, 0.02, -h + 0.3, -1.22, 0.045);
    collar(pen, own.colors[0], 0, -h + 0.02, 0.36);
  },
  (pen, { stage, shirt: own, wear, here, has }) => {
    // A sausage is on every stick
    for (const s of [-1, 1]) log(pen, stage, s * 1.2, 0, 0.8);
    pen.at(0, 0.1, 0.86, (p) => fire(p, stage));
    for (const s of [-1, 1]) if (here(s + 2)) {
      const one = wear(s + 4);
      camper(pen, own, { ...one, child: s > 0 && has(1), hat: s > 0 ? 'cap' : 'bobble' }, s * 1.16, -0.4, 1.95, posed(SIT, { hands: [[0.2, -0.2], [0.25, -0.24]], feet: [[0.25, 0.2], [0.17, 0.22]], mood: s > 0 ? 'open' : 'smile' }), {
        held: [null, (p) => sausage(p, stage, [-0.08, 0.05], [0.12, -0.2])],
      }, s > 0);
    }
  },
  (pen, { stage, other, shirt: own, wear, here, n }) => {
    log(pen, stage, 0.05, 0, 1.9);
    pen.at(-0.34, -0.12, 1, (p) => bear(p, stage, other(n), stage.tint(24, 44, 44)));
    if (here(1)) camper(pen, own, { ...wear(6), hat: 'cap' }, 1.12, 0.06, 1.9, posed(STAND, { hands: [[-0.2, -0.62], [0.14, -0.92]], arms: [-1, -1], face: -1, mood: 'open' }), {
      held: [(p) => p.ball(stage.coal, -0.12, -0.02, 0.13, 0.035), null],
    });
  },
  (pen, { stage, shirt: own, wear, here }) => {
    // The guitar has one string, that is enough
    log(pen, stage, -0.36, 0, 1.2);
    if (here(4)) {
      const one = { ...wear(8), hat: 'straw' as const, style: 1 };
      camper(pen, own, one, -0.4, -0.4, 2.1, posed(SIT, { hands: [[0.3, -0.38], [0.04, -0.15]], face: 1, mood: 'open', feet: [[0.26, 0.18], [0.2, 0.2]] }), {
        chest: (p) => p.at(0.05, 0.25, 1, (q) => {
          q.limb(stage.brown, [[0.04, 0], [0.42, 0]], [0.018, 0.018], 0.012);
          q.box(stage.coal, 0.4, -0.032, 0.08, 0.064, 0.01);
          q.blob(stage.gold, [[-0.2, -0.09], [-0.09, -0.115], [0.0, -0.065], [0.1, -0.085], [0.12, 0], [0.1, 0.085], [0.0, 0.065], [-0.09, 0.115], [-0.2, 0.09]]);
          q.disc(stage.coal, 0.03, 0, 0.034);
          q.line(stage.look.pale, 0.012, [-0.14, 0], [0.44, 0]);
        }, -0.35),
      });
    }
    pen.at(0.98, 0.04, 0.8, (p) => fox(p, stage), 0, true);
    for (const [x, y] of [[0.55, -1.9], [0.86, -1.62], [0.3, -2.14]]) {
      pen.disc(stage.gold, x, y, 0.07, 0.055, -0.3);
      pen.line(stage.gold, 0.035, [x + 0.055, y], [x + 0.055, y - 0.24], [x + 0.14, y - 0.17]);
    }
  },
  (pen, { stage, shirt: own, other, wear, here }) => {
    // The moose looks for his size
    const { look, tint } = stage;
    const coat: Coat = { fur: tint(18, 42, 36), sock: tint(34, 74, 26), horn: tint(38, 78, 34) };
    pen.at(-0.55, 0.02, 0.92, (p) => moose(p, stage, coat, {
      eyes: 'wide',
      hang: (q) => q.at(0.04, -0.1, 1, (r) => shirt(r, other(3), 0.6, 0.66, 0.2, [[-0.42, 0.44], [0.42, 0.44]])),
      saddle: (q) => q.at(0.02, 0.0, 1, (r) => shirt(r, own, 0.5, 0.46, 0.17, [[-0.44, 0.26], [0.44, 0.26]])),
    }, 1, 1));
    pen.line(look.pale, 0.03, [1.0, -1.2], [1.0, -1.28]);
    if (here(5)) camper(pen, own, { ...wear(10), child: true, hat: 'cap' }, 1.36, 0.08, 1.6, posed(CHEER, { face: -1, hands: [[-0.24, -0.92], [0.12, -0.96]] }));
  },
  (pen, { stage, other, wear, n }) => {
    // Two pairs of feet do not get up yet
    const roof = other(n + 1);
    pen.poly(deep(stage.look, roof.colors[0], 0.35), [[-1.3, 0], [-0.5, -1.7], [0.3, 0]]);
    cloth(pen, roof, [[-0.5, -1.7], [1.05, -1.76], [1.62, 0.02], [0.3, 0.04]], (u, v) => [-0.5 + (u + 0.95) * 0.86 + v * 0.42, -1.76 + v + 0.04 * Math.sin(u * 4)], 1.2, 1.9, 0.36, false);
    const flap = other(n + 5);
    cloth(pen, flap, [[-0.5, -1.7], [-0.96, -0.2], [-1.3, 0.02]], (u, v) => [-0.8 + u - v * 0.3, -1.7 + v], 1, 1.8, 0.24, false);
    for (const [k, x] of [-0.66, -0.46, -0.16, 0.04].entries()) {
      const { skin } = wear(12 + (k >> 1));
      pen.blob(skin, [[x - 0.08, 0.12], [x - 0.1, -0.16], [x, -0.24], [x + 0.09, -0.16], [x + 0.07, 0.12]]);
      for (let t = 0; t < 4; t++) pen.disc(skin, x - 0.075 + t * 0.05, -0.23 - (t === (k % 2 ? 0 : 3) ? 0.02 : 0), 0.03);
    }
    pen.line(stage.brown, 0.06, [-0.5, -1.7], [-0.5, -2.5]);
    cloth(pen, other(n + 7), [[-0.48, -2.48], [0.28, -2.28], [-0.48, -2.02]], (u, v) => [-0.1 + u, -2.5 + v], 0.5, 0.6, 0.2, false);
  },
  (pen, { stage, other, shirt: own, wear, here, n }) => {
    // Three under one blanket, and one of them is a fox
    log(pen, stage, 0, 0, 2.2);
    const heads: ((p: Pen) => void)[] = [];
    for (const [k, x] of [-0.62, 0.62].entries()) {
      const one = { ...wear(14 + k), hat: k ? ('scarf' as const) : ('bobble' as const) };
      pen.limb(one.skin, [[x, -1.1], [x, -1.3]], [0.08, 0.08]);
      heads.push((p) => p.at(x, -1.5, 0.27, (q) => drawHead(q, one, 0, here(6 + k) ? 'laugh' : 'sleep'), k ? 0.12 : -0.12, false, 0.11));
    }
    pen.at(-0.24, -0.62, 0.8, (p) => fox(p, stage));
    for (const s of [-1, 1]) for (const d of [-0.12, 0.12]) pen.limb(stage.coal, [[s * 0.6 + d, 0.1], [s * 0.6 + d * 1.5, 0.12]], [0.09, 0.08]);
    cloth(pen, other(n + 2), [[-1.05, -0.98], [-0.72, -1.22], [-0.42, -1.1], [0, -0.94], [0.42, -1.1], [0.72, -1.22], [1.05, -0.98], [1.12, -0.1], [0.6, 0.04], [0, -0.04], [-0.6, 0.04], [-1.12, -0.1]], (u, v) => [u * (0.86 + v * 0.12), -1.2 + v + 0.08 * Math.cos(u * 5)], 1.4, 1.4, 0.34);
    for (const h of heads) h(pen);
    for (const s of [-1, 1]) collar(pen, own.colors[0], s * 0.62, -1.18, 0.17);
  },
  (pen, { stage, shirt: own, wear, here, has }) => {
    // The cook does not see who has the last sausage
    pen.at(-0.42, 0.1, 0.72, (p) => fire(p, stage));
    for (const s of [-1, 1]) pen.line(stage.brown, 0.06, [-0.42 + s * 0.56, 0.08], [-0.42, -1.5]);
    pen.line(stage.coal, 0.03, [-0.42, -1.46], [-0.42, -1.16]);
    pen.form(stage.coal, (c) => { c.moveTo(-0.72, -1.14); c.lineTo(-0.12, -1.14); c.quadraticCurveTo(-0.1, -0.76, -0.42, -0.76); c.quadraticCurveTo(-0.74, -0.76, -0.72, -1.14); c.closePath(); });
    for (const [x, y] of [[-0.55, -1.32], [-0.3, -1.44], [-0.2, -1.62]]) pen.disc(withAlpha(stage.look.pale, 0.8), x, y, 0.08);
    if (here(8)) camper(pen, own, { ...wear(16), hat: 'baker', build: 1.25, style: 6 }, 0.6, 0.06, 2.0, posed(STAND, { face: -1, hands: [[-0.34, -0.72], [0.18, -0.5]], arms: [-1, -1] }), {
      held: [(p) => p.line(stage.brown, 0.022, [0.02, -0.05], [-0.12, 0.13]), null],
    });
    if (has(2)) {
      pen.at(1.32, 0.06, 0.92, (p) => squirrel(p, stage), 0, true);
      sausage(pen, stage, [1.1, -0.1], [1.02, -0.46]);
    }
  },
  (pen, { stage, shirt: own, other, wear, here, n }) => {
    // Breakfast on the cloth. The hedgehog is on it too.
    cloth(pen, other(n + 4), [[-1.2, -0.62], [1.1, -0.66], [1.5, 0.12], [-1.5, 0.16]], (u, v) => [u * (0.86 + v * 0.36), -0.66 + v + 0.02 * Math.sin(u * 4)], 1.6, 0.95, 0.34, false);
    if (here(9)) for (const s of [-1, 1]) {
      const one = { ...wear(18 + s), child: s > 0, hat: s > 0 ? ('straw' as const) : ('none' as const) };
      const [w, laps] = [s > 0 ? 1.6 : 1.95, distinct(own.colors[0], [stage.blue, stage.coal, stage.look.pale], 80)];
      camper(pen, own, { ...one, legs: 'bare' }, s * 1.02, -0.3, w, { hip: [0, -0.1], neck: [0, -0.45], hands: [[0.2, -0.26], [0.27, -0.3]], feet: [[-0.1, 0], [0.1, 0]], mood: 'open' }, {}, s > 0);
      pen.blob(laps, [[s * 1.02 - 0.5, -0.22], [s * 1.02 - 0.3, -0.52], [s * 1.02 + 0.3, -0.52], [s * 1.02 + 0.5, -0.22], [s * 1.02, -0.14]]);
    }
    pen.at(-0.1, -0.1, 0.66, (p) => hedgehog(p, stage));
    pen.ball(stage.look.pale, 0.08, -0.52, 0.27, 0.09);
    for (const [k, x] of [-0.04, 0.1, 0.2].entries()) pen.ball(k % 2 ? stage.red : stage.gold, x, -0.6, 0.075);
  },
  (pen, { stage, shirt: own, wear, here }) => {
    // They carry a canoe, and the canoe has legs
    for (const [k, x] of [-0.62, 0.66].entries()) if (here(10 + k)) camper(pen, own, { ...wear(20 + k), legs: k ? 'shorts' : 'trousers' }, x, 0.05, 1.85, posed(WALK, { hands: [[0.14, -1.0], [-0.02, -1.02]], arms: [1, 1], mood: 'laugh' }));
    const hull: Dot[] = [[-1.56, -1.5], [-1.4, -1.86], [-0.8, -2.14], [0, -2.2], [0.8, -2.14], [1.4, -1.86], [1.56, -1.5], [1.2, -1.66], [0, -1.74], [-1.2, -1.66]];
    pen.blob(stage.at(3), hull);
    pen.clip((c) => traceSmooth(c, hull), () => {
      for (let k = 0; k < 9; k++) pen.facet(stage.on(stage.at(3)), [-1.0 + k * 0.25, -1.96], [-0.88 + k * 0.25, -2.1], [-0.76 + k * 0.25, -1.96], [-0.88 + k * 0.25, -1.82]);
    });
    pen.at(-0.1, -2.17, 0.62, (p) => duck(p, stage));
  },
];

// scheme-mode: semantic — meadow, lake and trees from bg and matched hues, strong foregrounds for the checked cloth
export const flannelShirtCampers: PatternGenerator = {
  name: 'flannel-shirt-campers',
  displayName: 'Flannel Shirt Campers',
  description:
    'In the camp everyone wears the same checked shirt, only the bear has another: he has come for breakfast, one shirt serves as a tent, a sausage is on every stick, a guitar has one string, and a moose looks for his size.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const checkSize = getParam(options, paramDefs, 'checkSize');
    const camp = getParam(options, paramDefs, 'camp');
    const campers = getParam(options, paramDefs, 'campers');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.142, 26);
    const [slideX, slideY, first, taste] = rolls(forkRand(rand), 4);
    const stage = stageFor(ctx, options, colors, unit, 0.026);
    const { pen, halfX, halfY, look, tint, own: rollAt } = stage;
    const { ink, pale, single, night } = look;

    const PLACE = 3.55;
    const ROW = 3.95;
    const [offX, offY] = [(slideX - 0.5) * PLACE * 2, (slideY - 0.5) * ROW];
    const order = orderOf(SCENES.length, first);
    const meadow = [0, 1].map((k) => ground(stage, 104 + k * 24, 74 + k * 3, 24 + k * 3, 34));
    const lake = ground(stage, 206, 66, 30, 40);
    const pines = [0, 1, 2].map((k) => (single ? lerpColor(ink, pale, (night ? 0.12 : 0.5) + k * 0.06) : tint(158, (night ? 14 : 30) + k * 6, 34)));
    const stuffOf = (kind: number, i: number, base = stage.at(i)): Cloth => {
      const second = distinct(base, [stage.at(i + 1 + (kind % 2)), ink, pale], 90);
      return { kind, scale: checkSize, colors: [base, second, distinct(base, [pale, stage.gold, ink], 110)] };
    };
    const common = single ? lerpColor(ink, look.brights[0], 0.85) : pick([stage.red, stage.gold, stage.at(0)], taste);
    const uniform: Cloth = { kind: pick([1, 0, 3], (taste * 7) % 1), scale: checkSize, colors: [common, distinct(common, [ink, pale], 60), distinct(common, [pale, ink], 60)] };
    const others = Array.from({ length: 13 }, (_, k) => stuffOf(k, k + 1)).filter(({ kind }) => kind !== uniform.kind);
    pen.flat(meadow[0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (const row of placesIn(halfY, offY, ROW, 3.4)) {
      const y = offY + row * ROW;
      const edge = (x: number, k: number) => Math.sin(x * 0.7 + row * 2.1 + k) * 0.13;
      const strip = (color: string, top: number, bottom: number, k: number) => pen.form(color, (c) => {
        for (let x = -halfX - 0.6; x < halfX + 0.9; x += 0.3) c.lineTo(x, y + top + edge(x, k));
        c.lineTo(halfX + 0.9, y + bottom);
        c.lineTo(-halfX - 0.6, y + bottom);
        c.closePath();
      }, 0);
      strip(lake, -3.1, 0, 0);
      // The wood on the other side of the lake
      for (const i of placesIn(halfX, offX, 0.62, 0.8)) {
        const own = rollAt(3, i, row, 5);
        const [x, h] = [offX + (i + own[0] * 0.6) * 0.62, 0.8 + own[1] * 0.6];
        const top = y - 2.5 - h;
        for (const [k, w] of [0.2, 0.3, 0.4].entries()) pen.poly(pines[wrap(i, 3)], [[x, top + k * h * 0.24], [x + w, top + h * (0.44 + k * 0.28)], [x - w, top + h * (0.44 + k * 0.28)]]);
      }
      strip(lake, -2.55, 0, 1);
      for (const i of placesIn(halfX, offX, 1.7, 0.6)) {
        const own = rollAt(2, i, row, 6);
        const [x, by] = [offX + (i + own[0]) * 1.7, y - 2.3 + own[1] * 0.45];
        pen.curve(lerpColor(lake, pale, night ? 0.25 : 0.6), 0.04, [[x - 0.4, by], [x - 0.15, by - 0.05], [x + 0.1, by], [x + 0.4, by - 0.04]]);
      }
      strip(meadow[wrap(row, 2)], -1.7, ROW - 1.7, 2);
      const shift = offX + wrap(row, 2) * PLACE * 0.5;
      const seen = placesIn(halfX, shift, PLACE, 2.4);
      for (const i of placesIn(halfX, offX, 0.8, 0.4)) {
        const own = rollAt(3, i, row, 8);
        const [gx, gy] = [offX + (i + own[0]) * 0.8, y - 1.3 + own[1] * 1.9];
        for (const d of [-0.07, 0, 0.07]) pen.line(lerpColor(meadow[wrap(row, 2)], night ? pale : ink, 0.28), 0.03, [gx, gy], [gx + d, gy - 0.13]);
      }
      // Flags of all checks between the trees
      for (const i of seen) {
        const own = rollAt(3, i, row, 9);
        const [x0, x1, top] = [shift + (i - 0.5) * PLACE, shift + (i + 0.5) * PLACE, y - 2.66];
        const rope = (t: number): Dot => [mix(x0, x1, t), top + Math.sin(t * Math.PI) * 0.36];
        if (own[0] < camp) {
          pen.stroke(look.pale, 0.035, (c) => { for (let k = 0; k <= 10; k++) c.lineTo(...rope(k / 10)); });
          for (let k = 0; k < 6; k++) {
            const [fx, fy] = rope((k + 0.5) / 6);
            const flag = others[wrap(k + i * 5 + row * 3, others.length)];
            cloth(pen, flag, [[fx - 0.21, fy - 0.01], [fx + 0.21, fy + 0.01], [fx, fy + 0.46]], (u, v) => [fx + u, fy + v], 0.24, 0.48, 0.2, false);
          }
        }
        pen.limb(stage.brown, [[x0, y - 0.86], [x0, top - 0.1]], [0.07, 0.05]);
      }
      const jeans = (n: number, roll: number): Wear => ({ ...stage.wearAt(n, meadow[0]), low: distinct(common, [pick([stage.blue, stage.coal, stage.brown], roll), stage.coal, pale], 80), legs: 'trousers' });
      // More campers between the places, on foot and in boats
      for (const i of seen) {
        const own = rollAt(4, i, row, 13);
        const n = i * 11 + row * 7;
        const x = shift + (i + 0.5) * PLACE;
        const one: Wear = { ...jeans(n + 400, own[1]), hat: pick(['cap', 'bobble', 'none', 'straw'] as const, own[2]) };
        if (own[0] > campers) continue;
        if (wrap(i + row, 2)) {
          camper(pen, uniform, { ...one, child: true }, x + 0.34, y - 0.62, 1.42, posed(wrap(n, 3) ? CHEER : WALK, { mood: 'laugh' }), {
            held: [null, (p) => {
              p.line(stage.brown, 0.025, [0, 0.06], [0, -0.42]);
              cloth(p, others[wrap(n, others.length)], [[0, -0.42], [0.26, -0.33], [0, -0.22]], (u, v) => [0.12 + u, -0.42 + v], 0.14, 0.2, 0.1, false);
            }],
          });
        } else pen.at(x + 0.5, y - 1.84, 0.92, (p) => {
          camper(p, uniform, one, 0, -0.14, 1.5, posed(SIT, { hands: [[0.3, -0.24], [0.24, -0.2]], feet: [[0.18, 0.02], [0.12, 0.04]], mood: 'smile' }));
          p.limb(stage.brown, [[0.2, -0.62], [0.72, 0.16]], [0.03, 0.03]);
          p.blob(stage.gold, [[0.66, 0.06], [0.8, 0.12], [0.86, 0.36], [0.72, 0.28]]);
          p.blob(stage.at(n), [[-0.82, -0.3], [-0.4, -0.2], [0.4, -0.2], [0.84, -0.34], [0.6, 0.12], [-0.56, 0.12]]);
          p.curve(pale, 0.04, [[-0.6, -0.08], [0, -0.03], [0.62, -0.1]]);
        });
      }
      for (const i of seen) {
        const own = rollAt(20, i, row);
        const n = i * 5 + row * 3;
        const kind = order[wrap(i + row * 4, SCENES.length)];
        const x = shift + i * PLACE;
        const flip = wrap(n, 2) === 1;
        shadow(pen, x, y + 0.06, 1.5, 0.16);
        const site: Site = {
          stage, shirt: uniform, n,
          other: (k) => others[wrap(k, others.length)],
          wear: (k) => jeans(n * 9 + k, own[19]),
          here: (k) => own[wrap(k, 12)] < campers,
          has: (k) => own[12 + wrap(k, 6)] < camp,
        };
        pen.at(x, y, 1.02, (p) => SCENES[kind](p, site), 0, flip);
      }
      // Small things in front
      for (const i of seen) {
        const own = rollAt(5, i, row, 11);
        const x = shift + (i + 0.5) * PLACE;
        if (own[0] < camp) lantern(pen, stage, x + 0.1, y + 0.36);
        if (own[1] < camp) mug(pen, stage.at(i), x - 0.42, y + 0.44);
        if (own[2] < camp * 0.8) {
          pen.ball(stage.coal, x + 0.62, y + 0.4, 0.26, 0.1);
          pen.limb(stage.coal, [[x + 0.84, y + 0.4], [x + 1.2, y + 0.34]], [0.035, 0.035], 0);
          pen.disc(pale, x + 0.62, y + 0.38, 0.17, 0.06);
          pen.disc(stage.gold, x + 0.65, y + 0.37, 0.07, 0.03);
        }
      }
    }
    ctx.restore();
  },
};
