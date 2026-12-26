import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'figureSize', label: 'Figure size', type: 'slider', min: 0.7, max: 1.3, step: 0.05, defaultValue: 1 },
  { key: 'relief', label: 'Relief', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { key: 'temple', label: 'Temple', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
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

/** Three tones of one stone, lit from the left */
interface Stone {
  base: string;
  light: string;
  shade: string;
  line: string;
  hair: string;
  /** What is left of the old paint */
  paint: string;
}

interface Show {
  look: Look;
  colors: readonly string[];
  air: string;
  relief: number;
  coffee: string;
  china: string;
  wood: string;
  red: string;
  gold: string;
  ladder: string;
  bird: string;
}

type Draw = (pen: Pen, show: Show, stone: Stone) => void;

interface Stance {
  hip: Dot;
  neck: Dot;
  /** The far one first; from the front, the one on the left first */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  face: -1 | 0 | 1;
  nod?: number;
  mood?: Mood;
  /** The leg that carries nothing and shows through the folds */
  free?: 0 | 1;
  held?: readonly [Draw | null, Draw | null];
  behind?: Draw;
  front?: Draw;
  /** Both arms are behind the head */
  above?: boolean;
  /** The capital is on the head and carries the roof */
  carries?: boolean;
  plaits?: boolean;
}

/** One woman needs this much room */
const PLACE = 1.62;
/** Height of a woman, and of the room below the roof */
const TALL = 2.74;
const ROOM = 3.06;
/** The roof in the units of a woman */
const ROOF = -ROOM / TALL;

const drawCup: Draw = (pen, show) => {
  const { china, coffee, look } = show;
  pen.stroke(deep(look, china, 0.5), 0.02, (c) => c.arc(0.036, -0.028, 0.018, -1.4, 1.4));
  pen.form(china, (c) => {
    c.moveTo(-0.036, -0.056);
    c.lineTo(0.036, -0.056);
    c.quadraticCurveTo(0.034, 0.004, 0.012, 0.006);
    c.lineTo(-0.012, 0.006);
    c.quadraticCurveTo(-0.034, 0.004, -0.036, -0.056);
  });
  pen.disc(coffee, 0, -0.054, 0.03, 0.007);
};

const drawVapour = (pen: Pen, show: Show, x: number, y: number) => {
  for (const [dx, h] of [[-0.012, 0.09], [0.016, 0.07]]) pen.curve(withAlpha(show.china, 0.85), 0.011, [[x + dx, y], [x + dx - 0.014, y - h * 0.35], [x + dx + 0.012, y - h * 0.7], [x + dx, y - h]]);
};

const drawSaucer: Draw = (pen, show) => pen.ball(show.china, 0, -0.012, 0.055, 0.012);

/** The stone cushion that a woman has on her head, 0.12 high, standing on y = 0 */
function drawCapital(pen: Pen, stone: Stone, high = 0.121) {
  pen.form(stone.base, (c) => {
    c.moveTo(-0.062, 0.012);
    c.quadraticCurveTo(-0.07, -high * 0.5, -0.115, -high * 0.66);
    c.lineTo(0.115, -high * 0.66);
    c.quadraticCurveTo(0.07, -high * 0.5, 0.062, 0.012);
    c.closePath();
  });
  for (let i = 0; i < 5; i++) pen.disc(i > 2 ? stone.shade : stone.light, -0.064 + i * 0.032, -high * 0.42, 0.012, 0.018);
  pen.box(stone.light, -0.135, -high, 0.27, high * 0.36, 0.008);
  pen.flat(stone.shade, 0.05, -high + 0.008, 0.078, high * 0.36 - 0.014, 0.006);
}

/** A round piece of a column, standing on y = 0 */
function drawDrum(pen: Pen, stone: Stone, half: number, high: number) {
  pen.box(stone.base, -half, -high, half * 2, high, 0.012);
  for (let i = 0; i < 6; i++) {
    const x = -half + ((i + 0.5) / 6) * half * 2;
    pen.flat(i > 3 ? stone.shade : i < 2 ? stone.light : deep(pen.look, stone.base, 0.08), x - half * 0.09, -high + 0.012, half * 0.18, high - 0.024, half * 0.09);
  }
}

/** A line between two edges: `t` goes across, `s` down */
const across = (left: readonly Dot[], right: readonly Dot[], s: number, t: number): Dot => {
  const at = Math.max(0, Math.min(1, s)) * (left.length - 1);
  const i = Math.min(left.length - 2, Math.floor(at));
  return between(between(left[i], left[i + 1], at - i), between(right[i], right[i + 1], at - i), t);
};

/** Cloth between two edges, with folds like the flutes of a column */
function drawFolds(pen: Pen, stone: Stone, left: readonly Dot[], right: readonly Dot[], count: number, relief: number, hem: number, own: readonly number[]) {
  const S = 9;
  const run = (t: number, from = 0, to = 1): Dot[] => Array.from({ length: S + 1 }, (_, i) => across(left, right, mix(from, to, i / S), t));
  const bottom = (more: number): Dot[] => Array.from({ length: count * 2 + 1 }, (_, i) => {
    const [x, y] = across(left, right, 1, i / (count * 2));
    return [x, y + (i % 2 ? hem : 0) + more];
  });
  const shape = [...run(0), ...bottom(0).slice(1, -1), ...[...run(1)].reverse()];
  pen.poly(stone.base, shape);
  for (let i = 0; i < count; i++) {
    const [a, b] = [i / count, (i + 1) / count];
    const start = own[i % own.length] * 0.22;
    const wide = (b - a) * (0.24 + relief * 0.3);
    const [from, to] = [run(b - (b - a) * 0.04, start), run(b - wide, start)];
    // Each fold gets wider on its way down
    pen.poly(stone.shade, [...from, ...to.map((p, j): Dot => between(from[j], p, 0.25 + (j / S) * 0.75)).reverse()], 0);
    if (relief > 0.25) pen.poly(stone.light, [...run(a + (b - a) * 0.1, start + 0.06, 0.97), ...run(a + (b - a) * (0.12 + relief * 0.2), start + 0.06, 0.97).map((p, j): Dot => between(across(left, right, mix(start + 0.06, 0.97, j / S), a + (b - a) * 0.1), p, 0.2 + (j / S) * 0.8)).reverse()], 0);
  }
  // The side away from the light
  pen.poly(withAlpha(stone.line, 0.12 + relief * 0.16), [...run(0.7), ...[...run(1)].reverse()], 0);
}

/** A stone woman, one unit tall, in a long robe */
function drawLady(pen: Pen, show: Show, stone: Stone, stance: Stance, own: readonly number[]) {
  const { look, relief } = show;
  const { hip, neck, hands, feet, face, nod = 0, mood = 'smile', free, held } = stance;
  const front = face === 0;
  const way = face < 0 ? -1 : 1;
  const armWay = stance.arms ?? (front ? [1, -1] : [way, way]);
  const legWay = stance.legs ?? (front ? [1, -1] : [-way, -way]);
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  const at = (along: number, side: number): Dot => [neck[0] + ux * along + (uy / spine) * side, neck[1] + uy * along - (ux / spine) * side];
  stance.behind?.(pen, show, stone);

  const flesh = light(look, stone.light, 0.25);
  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const start = at(0.14, front ? side * 0.082 : side * way * 0.022);
    const joint = elbow(start, hands[i], 0.172, 0.165, armWay[i]);
    const line = [start, joint, hands[i]];
    const far = !front && i === 0;
    pen.limb(far ? stone.shade : flesh, line, [0.034, 0.027, 0.02]);
    if (!far) pen.limb(withAlpha(stone.line, 0.2), line.map(([x, y]): Dot => [x + 0.011, y + 0.007]), [0.016, 0.013, 0.008], 0);
    // A sleeve that falls from the shoulder
    const end = between(start, joint, 0.74);
    const turn = Math.atan2(joint[1] - start[1], joint[0] - start[0]) + Math.PI / 2;
    // The side that hangs down is the one below
    const low = Math.sin(turn) >= 0 ? 1 : -1;
    const [cuffTop, cuffLow] = [polar(-0.038 * low, turn, ...end), polar(0.044 * low, turn, ...end)];
    const drop = Math.abs(Math.sin(turn)) * 0.05;
    pen.blob(far ? deep(look, stone.shade, 0.12) : stone.base, [polar(-0.034 * low, turn, ...start), polar(-0.036 * low, turn, ...between(start, end, 0.5)), cuffTop, [cuffLow[0], cuffLow[1] + drop], [mix(start[0], cuffLow[0], 0.5), mix(start[1], cuffLow[1], 0.5) + drop * 0.35], polar(0.034 * low, turn, ...start), polar(-0.03, turn + Math.PI / 2, ...start)]);
    for (const t of [0.3, 0.62]) pen.curve(stone.shade, 0.009, [polar(-0.028 * low, turn, ...between(start, end, t)), between(start, end, t + 0.2), [mix(end[0], cuffLow[0], 0.7), mix(end[1], cuffLow[1], 0.7) + drop * 0.7]]);
    pen.ball(far ? stone.shade : flesh, hands[i][0], hands[i][1], 0.024);
    const thing = held?.[i];
    if (thing) pen.at(hands[i][0], hands[i][1], 1, (p) => thing(p, show, stone));
  };

  // ── Edges of the robe: the outer sides of both legs ──
  const legs = ([0, 1] as const).map((i) => {
    const start = at(1, (i ? 1 : -1) * (front ? 0.036 : 0.014 * way));
    const knee = elbow(start, feet[i], 0.262, 0.256, legWay[i]);
    return [start, knee, feet[i]] as const;
  });
  const order = legs[0][2][0] + legs[0][1][0] <= legs[1][2][0] + legs[1][1][0] ? [legs[0], legs[1]] : [legs[1], legs[0]];
  const edge = (leg: readonly Dot[], side: number): Dot[] => {
    const heading = (a: Dot, b: Dot) => Math.atan2(b[1] - a[1], b[0] - a[0]);
    const [thigh, shin] = [heading(leg[0], leg[1]), heading(leg[1], leg[2])];
    const out = (p: Dot, a: number, w: number): Dot => [p[0] + Math.sin(a) * w * side, p[1] - Math.cos(a) * w * side];
    const middle = (a: number, b: number) => Math.atan2(Math.sin(a) + Math.sin(b), Math.cos(a) + Math.cos(b));
    const half = middle(thigh, shin);
    return [at(0.74, side * 0.062), out(leg[0], middle(thigh, axis + Math.PI / 2), 0.084), out(between(leg[0], leg[1], 0.55), thigh, 0.068), out(leg[1], half, 0.056), out(between(leg[1], leg[2], 0.5), shin, 0.054), out(between(leg[1], leg[2], 0.9), shin, 0.068)];
  };
  const smooth = (line: Dot[]): Dot[] => sampleLimb(line, line.map(() => 0), 4).map(([x, y]): Dot => [x, y]);
  const [left, right] = [smooth(edge(order[0], -1)), smooth(edge(order[1], 1))];

  if (!front && !stance.above) arm(0);
  // Feet in sandals
  for (const i of [0, 1] as const) {
    const toe = front ? (i ? 1 : -1) : way;
    pen.at(feet[i][0], feet[i][1], 1, (p) => {
      p.box(show.wood, -0.03, -0.012, 0.105, 0.014, 0.006, 0.006);
      p.form(flesh, (c) => {
        c.moveTo(-0.026, -0.012);
        c.lineTo(-0.02, -0.06);
        c.lineTo(0.022, -0.058);
        c.quadraticCurveTo(0.05, -0.03, 0.072, -0.026);
        c.lineTo(0.072, -0.012);
        c.closePath();
      });
      p.line(show.wood, 0.01, [0.03, -0.04], [0.044, -0.014]);
    }, 0, toe < 0);
  }
  const folds = 6 + Math.round(relief * 3);
  drawFolds(pen, stone, left, right, folds, relief, 0.012, own);
  // The hem still has some paint
  const trimAt = (s: number): Dot[] => Array.from({ length: 13 }, (_, i) => across(left, right, s, i / 12));
  pen.curve(stone.paint, 0.016, trimAt(0.93));
  if (relief > 0.4) pen.curve(stone.paint, 0.006, trimAt(0.89));
  if (free !== undefined) {
    const [a, b, c] = legs[free];
    pen.limb(stone.light, [between(a, b, 0.45), b, between(b, c, 0.6)], [0.02, 0.036, 0.016], 0);
    pen.limb(withAlpha(stone.line, 0.16), [between(a, b, 0.5), b, between(b, c, 0.62)].map(([x, y]): Dot => [x + 0.034, y + 0.012]), [0.005, 0.014, 0.004], 0);
  }

  // ── Upper part, with a fold-over that ends below the hips ──
  const w = front ? 1 : 0.84;
  const cut = Math.round(left.length * 0.36);
  const wider = (line: Dot[], other: Dot[]) => line.slice(0, cut).map((p, i): Dot => between(other[i], p, 1.05));
  drawFolds(pen, stone, wider(left, right), wider(right, left), 5, relief, 0.022, own.slice(2));
  pen.limb(flesh, [at(0.06, 0), at(-0.2, 0)], [0.034, 0.03]);
  pen.limb(withAlpha(stone.line, 0.22), [[at(0.04, 0)[0] + 0.014, at(0.04, 0)[1]], [at(-0.16, 0)[0] + 0.014, at(-0.16, 0)[1]]], [0.014, 0.012], 0);
  const body = [at(0.0, -0.05 * w), at(0.09, -0.1 * w), at(0.4, -0.086 * w), at(0.82, -0.066), at(0.86, 0), at(0.82, 0.066), at(0.4, 0.086 * w), at(0.09, 0.1 * w), at(0.0, 0.05 * w), at(0.13, 0)];
  const chest = (c: Ctx) => traceSmooth(c, body);
  pen.form(stone.base, chest);
  pen.clip(chest, () => {
    pen.poly(withAlpha(stone.line, 0.12 + relief * 0.16), [at(-0.1, 0.04), at(1, 0.03), at(1, 0.2), at(-0.1, 0.2)], 0);
    for (const [i, low] of [0.24, 0.38, 0.53].entries()) {
      pen.curve(stone.shade, 0.01 + relief * 0.01, [at(0.02 + i * 0.05, -0.07 - i * 0.012), at(low * 0.8, -0.03), at(low, 0), at(low * 0.8, 0.03), at(0.02 + i * 0.05, 0.07 + i * 0.012)]);
      if (relief > 0.3) pen.curve(stone.light, 0.007, [at(0.05 + i * 0.05, -0.07 - i * 0.012), at(low * 0.8 + 0.05, -0.03), at(low + 0.05, 0)]);
    }
    for (const x of [-0.05, -0.024, 0.024, 0.05]) pen.line(stone.shade, 0.008 + relief * 0.006, at(0.6, x * 1.1), at(0.84, x));
  });
  pen.curve(stone.paint, 0.022, [at(0.78, -0.066), at(0.81, 0), at(0.78, 0.066)]);

  if (stance.above) for (const i of [0, 1] as const) arm(i);
  // ── Head ──
  const size = 0.088;
  const lean = axis * 0.75 + nod;
  const top: Dot = [neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012)];
  pen.at(top[0], top[1], size, (head) => {
    drawHead(head, { skin: flesh, hair: stone.hair, style: stance.plaits ? 5 : 2, hat: 'none', hatColor: stone.paint }, face, mood);
    head.stroke(stone.paint, 0.16, (c) => {
      c.moveTo(-0.95, -0.42);
      c.quadraticCurveTo(0, -0.86, 0.9, -0.5);
    });
    for (const x of [-0.5, 0, 0.5]) head.arc(stone.shade, 0.08, x * 0.9 - (front ? 0 : 0.1), -0.72, 0.26, Math.PI * 1.1, Math.PI * 1.9);
  }, lean, false, 0.13);
  if (stance.carries) {
    const y = top[1] - size * 0.98;
    pen.at(top[0], y, 1, (p) => drawCapital(p, stone, y - ROOF));
  }
  if (!stance.above) {
    if (front) arm(0);
    arm(1);
  }
  stance.front?.(pen, show, stone);
}

function drawPigeon(pen: Pen, show: Show, lifts: boolean, k: number) {
  const { look, bird, red } = show;
  const body = k % 3 === 1 ? light(look, bird, 0.5) : bird;
  if (lifts) {
    for (const s of [-1, 1]) pen.poly(deep(look, body, 0.2), [[s * 0.03, -0.04], [s * 0.13, -0.1 + (k % 2) * 0.05], [s * 0.15, -0.05 + (k % 2) * 0.05], [s * 0.1, 0.0], [s * 0.03, 0.02]]);
    pen.blob(body, [[0, -0.08], [0.04, -0.04], [0.036, 0.05], [0, 0.09], [-0.036, 0.05], [-0.04, -0.04]]);
    pen.ball(deep(look, body, 0.35), 0, -0.085, 0.03);
    for (const s of [-1, 1]) pen.arc(look.pale, 0.007, s * 0.013, -0.088, 0.007, Math.PI, TAU);
    pen.poly(show.gold, [[-0.008, -0.076], [0.008, -0.076], [0, -0.06]], 0.005);
    for (const s of [-1, 1]) pen.line(red, 0.008, [s * 0.014, 0.08], [s * 0.016, 0.11]);
    return;
  }
  for (const x of [-0.006, 0.02]) pen.line(red, 0.009, [x, -0.03], [x + 0.004, 0]);
  pen.blob(body, [[-0.14, -0.055], [-0.05, -0.085], [0.03, -0.105], [0.06, -0.075], [0.04, -0.03], [-0.03, -0.022]]);
  pen.limb(deep(look, body, 0.35), [[0.04, -0.08], [0.055, -0.125]], [0.026, 0.024]);
  pen.blob(deep(look, body, 0.22), [[-0.1, -0.056], [-0.03, -0.078], [0.012, -0.066], [-0.02, -0.042]], 0.007);
  pen.disc(look.pale, 0.062, -0.13, 0.006);
  pen.poly(show.gold, [[0.076, -0.132], [0.1, -0.122], [0.076, -0.116]], 0.005);
}

/** The architect is small, and has never been so pale */
function drawArchitect(pen: Pen, show: Show, wear: Wear, x: number, up: number, scared: boolean) {
  const { look } = show;
  const pose: Pose = scared
    ? { hip: [0, -0.43], neck: [0, -0.77], hands: [[-0.11, -0.86], [0.11, -0.86]], feet: [[-0.06, 0], [0.06, 0]], face: 0, mood: 'open', arms: [-1, 1] }
    : { hip: [0, -0.43], neck: [0.02, -0.77], hands: [[0.24, -0.76], [0.22, -0.64]], feet: [[-0.07, 0], [0.09, 0]], face: 1, mood: 'open' };
  pen.at(x, up, 0.33, (p) => {
    drawPerson(p, wear, pose, scared ? {} : { held: [null, (h) => {
      h.box(look.pale, -0.03, -0.16, 0.24, 0.17, 0.01, 0.02);
      for (const y of [-0.12, -0.08, -0.04]) h.line(show.air, 0.012, [0.0, y], [0.17, y]);
    }] });
    for (const s of [-1, 1]) p.line(look.pale, 0.02, [s * 0.2, -0.98], [s * 0.26, -1.04]);
  }, 0, false, 0.022);
}

const STANCES: readonly Stance[] = [
  // Calm, and nothing can move her
  { hip: [0.014, -0.5], neck: [0, -0.8], hands: [[-0.125, -0.47], [0.112, -0.545]], feet: [[-0.045, 0], [0.075, 0]], face: 0, mood: 'shut', free: 1, carries: true, plaits: true, arms: [1, -1] },
  // First coffee
  { hip: [-0.01, -0.5], neck: [-0.02, -0.8], hands: [[0.13, -0.66], [0.112, -0.845]], feet: [[-0.05, 0], [0.05, 0]], face: 1, mood: 'shut', free: 1, held: [drawSaucer, drawCup], front: (pen, show) => drawVapour(pen, show, 0.13, -0.92) },
  // One finger is enough, the book is good
  {
    hip: [0.02, -0.5], neck: [0.0, -0.79], hands: [[-0.15, -0.65], [0.165, -1.065]], feet: [[-0.055, 0], [0.05, 0]], face: 0, nod: -0.24, mood: 'smile', free: 0, plaits: true,
    held: [
      (pen, show) => pen.at(0.0, -0.03, 1, (p) => {
        for (const s of [-1, 1]) p.poly(show.china, [[0, -0.035], [s * 0.078, -0.055], [s * 0.078, 0.045], [0, 0.06]]);
        for (const y of [-0.02, 0.0, 0.02]) for (const s of [-1, 1]) p.line(deep(show.look, show.china, 0.3), 0.005, [s * 0.016, y], [s * 0.062, y - 0.012]);
        p.poly(show.red, [[-0.084, 0.045], [0, 0.062], [0.084, 0.045], [0.084, 0.056], [0, 0.074], [-0.084, 0.056]], 0.006);
      }, -0.1),
      (pen, _show, stone) => pen.limb(light(pen.look, stone.light, 0.25), [[0.002, -0.012], [0.004, -0.05]], [0.0095, 0.008]),
    ],
  },
  // A stretch, after two thousand years
  {
    hip: [0.045, -0.5], neck: [-0.015, -0.79], hands: [[-0.17, -1.06], [0.02, -1.07]], feet: [[-0.03, 0], [0.055, 0]], face: -1, nod: 0.32, mood: 'open', free: 1, arms: [-1, 1], above: true,
    behind: (pen, _show, stone) => pen.at(0.22, 0, 1, (p) => drawCapital(p, stone)),
    front: (pen, show) => pen.at(0.21, -0.118, 1, (p) => drawPigeon(p, show, false, 0), 0, true),
  },
  // Looks at her nails and carries on
  { hip: [-0.012, -0.5], neck: [0, -0.8], hands: [[-0.135, -0.75], [0.112, -0.54]], feet: [[-0.075, 0], [0.045, 0]], face: -1, nod: -0.1, mood: 'smile', free: 0, carries: true, arms: [-1, -1], legs: [1, 1] },
  // The new one tries too hard
  {
    hip: [0, -0.44], neck: [0, -0.735], hands: [[-0.185, -1.085], [0.185, -1.085]], feet: [[-0.15, 0], [0.15, 0]], face: 0, mood: 'puff', arms: [-1, 1], legs: [1, -1], above: true,
    front: (pen, show) => {
      for (const [x, y] of [[-0.13, -0.9], [0.13, -0.93], [0.15, -0.84]]) pen.at(x, y, 0.017, (p) => p.form(vivid(show.look, 205, 70, 70), (c) => {
        c.moveTo(0, -1.7);
        c.quadraticCurveTo(1, -0.3, 1, 0.2);
        c.arc(0, 0.2, 1, 0, Math.PI);
        c.quadraticCurveTo(-1, -0.3, 0, -1.7);
      }, 0.3));
      for (const s of [-1, 1]) for (const d of [0, 0.03]) pen.curve(show.china, 0.01, [[s * (0.225 + d), -0.52], [s * (0.24 + d), -0.47], [s * (0.225 + d), -0.42]]);
    },
  },
  // Two thousand years, and always the same neck
  { hip: [0.0, -0.5], neck: [0.01, -0.795], hands: [[-0.055, -0.84], [0.1, -0.52]], feet: [[-0.05, 0], [0.07, 0]], face: 0, nod: 0.26, mood: 'puff', free: 1, arms: [1, -1], plaits: false },
  // More for everybody
  {
    hip: [-0.03, -0.5], neck: [-0.02, -0.79], hands: [[0.21, -0.54], [0.15, -0.74]], feet: [[-0.09, 0], [0.03, 0]], face: 1, nod: 0.16, mood: 'smile', free: 1,
    held: [drawCup, (pen, show) => pen.at(0.02, -0.01, 1, (p) => {
      p.stroke(show.coffee, 0.013, (c) => {
        c.moveTo(0.072, 0.02);
        c.quadraticCurveTo(0.06, 0.05, 0.045, 0.14);
      });
      p.at(0, 0, 1, (q) => {
        q.poly(show.red, [[-0.04, -0.1], [0.035, -0.1], [0.055, 0.03], [-0.06, 0.03]]);
        q.poly(show.red, [[0.045, -0.02], [0.1, -0.075], [0.112, -0.066], [0.052, 0.018]]);
        q.arc(show.wood, 0.014, -0.058, -0.03, 0.036, 1.6, 4.4);
        q.ball(show.gold, -0.002, -0.112, 0.013);
      }, 0.72);
    })],
  },
  // Carries, and thinks of nothing
  { hip: [-0.014, -0.5], neck: [0, -0.8], hands: [[-0.11, -0.545], [0.13, -0.47]], feet: [[-0.075, 0], [0.045, 0]], face: 0, mood: 'smile', free: 0, carries: true, plaits: true },
  // Once down to the toes
  {
    hip: [-0.1, -0.5], neck: [0.13, -0.335], hands: [[0.1, -0.055], [0.14, -0.045]], feet: [[-0.09, 0], [-0.04, 0]], face: 1, nod: -0.1, mood: 'puff', legs: [-1, -1], arms: [-1, -1],
    behind: (pen, _show, stone) => pen.at(-0.2, 0, 1, (p) => drawCapital(p, stone)),
    front: (pen, show) => pen.at(-0.1, -0.585, 1, (p) => drawPigeon(p, show, false, 1)),
  },
  // The pigeons help
  {
    hip: [-0.02, -0.34], neck: [-0.03, -0.63], hands: [[-0.11, -0.32], [0.16, -0.52]], feet: [[0.17, 0], [0.24, 0]], face: 1, nod: -0.35, mood: 'laugh', held: [null, drawCup],
    behind: (pen, show, stone) => {
      pen.at(-0.03, 0, 1, (p) => drawDrum(p, stone, 0.15, 0.27));
      for (const [i, x] of [-0.2, 0.0, 0.2].entries()) pen.at(x, ROOF + 0.115, 1, (p) => drawPigeon(p, show, true, i));
    },
  },
  // A good place to lean on
  {
    hip: [0.01, -0.5], neck: [-0.045, -0.785], hands: [[-0.1, -0.85], [0.1, -0.7]], feet: [[0.1, 0], [0.02, 0]], face: 1, mood: 'smile', free: 0, held: [null, drawCup], arms: [-1, 1],
    behind: (pen, _show, stone) => pen.at(-0.215, 0, 1, (p) => drawDrum(p, stone, 0.095, 0.69)),
    front: (pen, show) => drawVapour(pen, show, 0.1, -0.78),
  },
  // Only five minutes
  {
    hip: [-0.07, -0.08], neck: [-0.13, -0.365], hands: [[0.0, -0.13], [0.04, -0.12]], feet: [[0.22, -0.005], [0.26, -0.005]], face: 1, nod: 0.42, mood: 'sleep', legs: [-1, -1], plaits: true,
    behind: (pen, _show, stone) => {
      pen.at(-0.21, 0, 1, (p) => drawDrum(p, stone, 0.075, 0.44));
    },
    front: (pen, show) => {
      pen.at(0.09, -0.215, 1, (p) => drawPigeon(p, show, false, 2), 0, true);
      for (const [i, r] of [0.012, 0.018, 0.026].entries()) pen.stroke(show.china, 0.009, (c) => c.ellipse(0.04 + i * 0.045, -0.5 - i * 0.075, r, r, 0, 0, TAU));
    },
  },
];

/** Small pictures in the roof band: a cup, a bean, a leaf, a sandal. The pen stands in the middle, one unit is half the height. */
const MEDALS: readonly ((pen: Pen, light: string, dark: string) => void)[] = [
  (pen, tone, dark) => {
    pen.stroke(tone, 0.16, (c) => c.arc(0.5, 0.2, 0.2, -1.4, 1.4));
    pen.form(tone, (c) => {
      c.moveTo(-0.5, -0.1);
      c.lineTo(0.5, -0.1);
      c.quadraticCurveTo(0.46, 0.66, 0.12, 0.66);
      c.lineTo(-0.12, 0.66);
      c.quadraticCurveTo(-0.46, 0.66, -0.5, -0.1);
    }, 0);
    for (const x of [-0.2, 0.18]) pen.curve(tone, 0.13, [[x, -0.24], [x - 0.12, -0.42], [x + 0.1, -0.56], [x, -0.76]]);
    pen.line(dark, 0.09, [-0.34, 0.16], [0.34, 0.16]);
  },
  (pen, tone, dark) => {
    pen.disc(tone, 0, 0, 0.5, 0.74, 0.5);
    pen.curve(dark, 0.14, [[0.3, -0.62], [0.02, -0.24], [0.04, 0.2], [-0.3, 0.62]]);
  },
  (pen, tone, dark) => {
    for (const s of [-1, 1]) for (const [y, r] of [[0.4, 0.5], [-0.04, 0.44], [-0.44, 0.34]]) pen.blob(tone, [[0, y], [s * r, y - 0.32], [s * r * 1.15, y - 0.5], [s * r * 0.5, y - 0.34]], 0);
    pen.line(tone, 0.13, [0, 0.76], [0, -0.72]);
    void dark;
  },
  (pen, tone, dark) => {
    pen.blob(tone, [[-0.72, 0.42], [-0.6, 0.18], [0.1, 0.24], [0.62, 0.3], [0.74, 0.46], [0.2, 0.56]], 0);
    for (const [x, y] of [[-0.42, -0.42], [0.0, -0.3], [0.36, -0.02]]) pen.curve(tone, 0.13, [[x - 0.12, 0.3], [x + 0.04, y], [x + 0.2, 0.34]]);
    void dark;
  },
];

/** Roof with fascia, painted band and small teeth. The lower edge is y = 0. */
function drawRoof(pen: Pen, show: Show, stone: Stone, from: number, to: number, high: number, temple: number, paint: readonly [string, string], start: number) {
  const { look, relief } = show;
  const [low, band] = [high * 0.27, high * 0.5];
  pen.box(stone.base, from, -high, to - from, high);
  pen.flat(stone.shade, from, -low * 0.42, to - from, 0.024);
  pen.flat(stone.light, from, -low + 0.02, to - from, 0.03);
  pen.flat(paint[0], from, -low - band, to - from, band);
  pen.flat(withAlpha(stone.line, 0.35), from, -low - band, to - from, 0.04);
  const step = PLACE / 2;
  const middle = -low - band / 2;
  const half = band * 0.42;
  for (let j = Math.floor((from - start) / step); j * step + start < to + step; j++) {
    const x = start + j * step;
    if (wrap(j, 2) === 0) {
      // Three grooves
      pen.flat(stone.base, x - 0.17, -low - band, 0.34, band);
      for (const dx of [-0.105, 0, 0.105]) {
        pen.flat(stone.shade, x + dx - 0.032, middle - half * 0.9, 0.064, half * 1.75, 0.03);
        pen.flat(stone.light, x + dx - 0.032, middle - half * 0.9, 0.02, half * 1.75, 0.01);
      }
      for (const dx of [-0.1, 0, 0.1]) pen.disc(stone.shade, x + dx, -low * 0.72, 0.022);
    } else pen.at(x, middle, half, (p) => {
      const kind = wrap(Math.floor(j / 2), MEDALS.length);
      if (relief > 0.2) p.at(0.09, 0.09, 1, (q) => MEDALS[kind](q, withAlpha(stone.line, 0.4), withAlpha(stone.line, 0)));
      MEDALS[kind](p, stone.light, paint[0]);
      if (temple > 0.35) for (const s of [-1, 1]) {
        // Curls on both sides
        p.stroke(paint[1], 0.13, (c) => {
          for (let q = 0; q <= 14; q++) {
            const [cx, cy] = polar(0.36 * (1 - q / 17), q * 0.62 * s + (s > 0 ? Math.PI : 0), s * 1.28, 0);
            if (q === 0) c.moveTo(s * 0.92, 0.7);
            c.lineTo(cx, cy);
          }
        });
      }
    });
  }
  // Teeth below the edge
  const rest = high - low - band;
  pen.form(stone.shade, (c) => {
    for (let j = Math.floor((from - start) / 0.162); j * 0.162 + start < to; j++) c.rect(start + j * 0.162, -high + rest * 0.42, 0.09, rest * 0.5);
  }, 0);
  pen.box(stone.light, from, -high - 0.01, to - from, rest * 0.42);
  void look;
}

// scheme-mode: semantic — the women keep three tones of one stone, air and roof bands take the palette, cups and sandals its strong colours
export const caryatidCoffeeBreak: PatternGenerator = {
  name: 'caryatid-coffee-break',
  displayName: 'Caryatid Coffee Break',
  description:
    'The stone women who carry the temple roof take a break: one stretches, one drinks coffee, one holds the roof with a finger and reads, the new one tries too hard, the pigeons help, and a small architect gets very pale.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const figureSize = getParam(options, paramDefs, 'figureSize');
    const relief = getParam(options, paramDefs, 'relief');
    const temple = getParam(options, paramDefs, 'temple');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.124, 28) * figureSize;
    const [slideX, slideY, firstStance, hue] = rolls(forkRand(rand), 4);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const colors = look.brights;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.03);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [airHue, bandHue, trimHue] = pick([[night ? 340 : 45, 205, 12], [12, 205, 45], [150, 285, 45], [150, 12, 45], [285, 150, 45], [205, 285, 45], [205, 12, 45]] as const, hue);
    const tint = (h: number, day: number, dark: number, most: number) => (single ? lerpColor(ink, pale, (night ? dark : day) / 100) : vivid(look, h, night ? dark : day, most));
    const air = tint(airHue, airHue === 45 ? 68 : 62, 22, airHue === 45 ? 66 : 46);
    const farther = tint(airHue, airHue === 45 ? 75 : 69, 27, airHue === 45 ? 62 : 44);
    const paint: [string, string] = [tint(bandHue, 42, 36, 52), tint(trimHue, 66, 60, 70)];
    const stoneOf = (kind: number): Stone => {
      const warmth = single ? pale : [vivid(look, 38, 88, 46), vivid(look, 18, 88, 40), vivid(look, 45, 92, 40)][kind];
      const top = night ? 0.1 : 0;
      const dark = single ? ink : lerpColor(ink, near(look, 26, 0.4), 0.45);
      return {
        base: lerpColor(warmth, dark, 0.07 + top),
        light: lerpColor(lerpColor(warmth, '#ffffff', 0.5), dark, top * 0.7),
        shade: lerpColor(warmth, dark, 0.3 + top * 0.6),
        line: ink,
        hair: lerpColor(warmth, dark, 0.46 + top * 0.5),
        paint: single ? lerpColor(ink, pale, 0.45) : lerpColor(paint[kind % 2], warmth, 0.2),
      };
    };
    const stones = [stoneOf(0), stoneOf(1), stoneOf(2)];
    const show: Show = {
      look,
      colors,
      air,
      relief,
      coffee: single ? lerpColor(ink, pale, 0.2) : lerpColor(near(look, 26, 0.34), ink, 0.3),
      china: light(look, pale, 0.4),
      wood: single ? lerpColor(ink, pale, 0.36) : lerpColor(near(look, 26, 0.44), ink, 0.06),
      red: near(look, 6, 0.5),
      gold: near(look, 45, 0.78),
      ladder: distinct(air, [near(look, 45, 0.78), pale, ink], 100),
      bird: lerpColor(ink, pale, night ? 0.5 : 0.42),
    };

    const high = 0.58 + temple * 0.5;
    const STEP = 0.2;
    const ROW = ROOM + high + STEP;
    const offX = (slideX - 0.5) * PLACE;
    const offY = ROOM * 0.5 + 0.16 + (slideY - 0.5) * 0.9;
    pen.flat(air, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (let row = Math.floor((-halfY - offY) / ROW); (row - 1) * ROW + offY + STEP < halfY; row++) {
      const y0 = offY + row * ROW;
      const shift = offX + wrap(row, 2) * PLACE * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / PLACE) - 1, Math.ceil((halfX - shift) / PLACE) + 1];
      // Columns far away
      for (let i = from; i <= to; i++) {
        const x = shift + (i + 0.5) * PLACE;
        const w = 0.15 + temple * 0.1;
        pen.flat(farther, x - w, y0 - ROOM, w * 2, ROOM);
        for (const s of [-0.5, 0, 0.5]) pen.flat(air, x + s * w * 1.2 - 0.02, y0 - ROOM + 0.2, 0.04, ROOM - 0.3, 0.02);
        pen.flat(farther, x - w * 1.5, y0 - ROOM, w * 3, 0.14);
      }
      // Steps
      pen.box(stones[0].base, -halfX - 1, y0, halfX * 2 + 2, STEP + 0.02);
      pen.flat(stones[0].light, -halfX - 1, y0, halfX * 2 + 2, 0.05);
      pen.flat(stones[0].shade, -halfX - 1, y0 + STEP - 0.06, halfX * 2 + 2, 0.06);
      pen.at(0, y0 - ROOM, 1, (p) => drawRoof(p, show, stones[0], -halfX - 1, halfX + 1, high, temple, paint, shift));

      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i), 9);
        const x0 = shift + i * PLACE + (own[0] - 0.5) * 0.1;
        const k = wrap(i + row * 5 + Math.floor(firstStance * 14), 14);
        const flip = own[1] < 0.5;
        const stone = stones[wrap(i * 2 + row, 3)];
        if (k === 13) {
          // Here a post has to do the work, and the architect knows it
          const wear: Wear = { ...wearOf(look, wearAt(row, i), air, colors), skin: single ? pale : lerpColor('#ffffff', near(look, 150, 0.8), 0.14), hat: own[2] < 0.5 ? 'top' : 'none', style: 0, legs: 'trousers', sleeve: 0.95 };
          pen.at(x0, y0, TALL, (p) => {
            p.box(show.wood, 0.06, ROOF, 0.05, -ROOF);
            p.poly(show.wood, [[-0.02, ROOF], [0.19, ROOF], [0.15, ROOF + 0.045], [0.02, ROOF + 0.045]]);
            for (const s of [-1, 1]) p.line(deep(look, show.wood, 0.2), 0.03, [0.085 + s * 0.13, -0.01], [0.085, -0.26]);
            // Ladder
            const [a, b]: [Dot, Dot] = [[-0.27, 0], [-0.1, ROOF + 0.02]];
            for (let j = 1; j < 11; j++) {
              const [x, y] = between(a, b, j / 11);
              p.line(show.ladder, 0.014, [x, y], [x + 0.13, y]);
            }
            for (const d of [0, 0.13]) p.line(show.ladder, 0.02, [a[0] + d, a[1]], [b[0] + d, b[1]]);
            drawArchitect(p, show, wear, -0.1, -0.61, true);
            p.box(show.china, 0.17, -0.05, 0.1, 0.05, 0.02);
            p.at(0.22, -0.05, 1, (q) => drawPigeon(q, show, false, 1), 0, true);
            // The crack
            p.line(stones[0].line, 0.012, [-0.18, ROOF], [-0.15, ROOF - 0.045], [-0.2, ROOF - 0.085], [-0.165, ROOF - 0.13]);
          }, 0, flip, 0.011);
          continue;
        }
        const stance = STANCES[k];
        // A stone to stand on
        pen.box(stone.base, x0 - 0.5, y0 - 0.1, 1, 0.1, 0.02);
        pen.flat(stone.light, x0 - 0.48, y0 - 0.085, 0.8, 0.03);
        const squeeze = (ROOM - 0.1) / ROOM;
        pen.at(x0, y0 - 0.1, TALL * squeeze, (p) => drawLady(p, show, stone, stance, own.slice(3)), 0, flip, 0.011);
      }
      // Small things on the step between two places
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i + 700), 3);
        const x = shift + (i + 0.5) * PLACE;
        pen.at(x, y0, TALL, (p) => {
          if (own[0] < 0.26) p.at(0, 0, 1, (q) => drawCup(q, show, stones[0]));
          else if (own[0] < 0.46) p.at(0, 0, 1, (q) => drawPigeon(q, show, false, i + row + 60), 0, own[1] < 0.5);
          else if (own[0] < 0.62) for (const s of [-1, 1]) {
            p.box(show.wood, s * 0.035 - 0.032, -0.014, 0.064, 0.014, 0.006);
            p.arc(show.red, 0.01, s * 0.035 + 0.008, -0.014, 0.016, Math.PI, TAU);
          }
        }, 0, false, 0.011);
      }
    }
    ctx.restore();
  },
};
