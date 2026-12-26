import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'pipeSize', label: 'Pipe size', type: 'slider', min: 0.6, max: 1.4, step: 0.05, defaultValue: 1 },
  { key: 'mixing', label: 'Mixing', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { key: 'output', label: 'Output', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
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

/** Two colours and what comes out of them */
type Trio = readonly [string, string, string];

/** One machine has this much room */
const PLACE = 4.7;
const ROW = 5.05;

/** Mixes like paint: what both colours reflect stays, so yellow and blue make green */
function paintMix(a: string, b: string): string {
  const [p, q] = [hexToRgb(a), hexToRgb(b)];
  const [r, g, u] = [0, 1, 2].map((i) => Math.sqrt(Math.max(12, p[i]) * Math.max(12, q[i])));
  const { h, s, l } = rgbToHsl(r, g, u);
  return rgbToHex(...hslToRgb(h, Math.min(78, s * 1.25), Math.min(88, l * 1.04)));
}

const spread = (a: string, b: string) => {
  const [p, q] = [hexToRgb(a), hexToRgb(b)];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
};

/** The pairs of the palette that make the clearest third colour, best first */
function triosOf(look: Look, ground: string): Trio[] {
  if (look.single) return [[0.24, 0.86], [0.12, 0.7], [0.4, 0.94]].map(([p, q]): Trio => {
    const tone = (level: number) => lerpColor(look.ink, look.pale, level);
    return [tone(p), tone(q), tone((p + q) / 2)];
  });
  const found: { trio: Trio; worth: number }[] = [];
  const list = [...new Set(look.brights)];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const third = paintMix(list[i], list[j]);
    const { s } = rgbToHsl(...hexToRgb(third));
    const far = Math.min(spread(list[i], third), spread(list[j], third), 90);
    found.push({ trio: [list[i], list[j], third], worth: s * 1.5 + far * 0.9 + Math.min(60, spread(third, ground)) * 0.5 });
  }
  // White paint makes a tint
  for (const color of list) found.push({ trio: [color, look.pale, lerpColor(color, look.pale, 0.5)], worth: 100 + (look.night ? 20 : -30) });
  found.sort((x, y) => y.worth - x.worth);
  const chosen: Trio[] = [];
  for (const { trio } of found) {
    const often = (color: string) => chosen.filter((t) => t[0] === color || t[1] === color).length;
    if (chosen.length < 5 && often(trio[0]) < 2 && often(trio[1]) < 2) chosen.push(trio);
  }
  return chosen.length > 0 ? chosen : [found[0].trio];
}

/** A line with round corners, as short steps */
function bendPipe(points: readonly Dot[], radius: number): Dot[] {
  const line: Dot[] = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const [a, b, c] = [points[i - 1], points[i], points[i + 1]];
    const [ab, bc] = [Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(c[0] - b[0], c[1] - b[1])];
    const r = Math.min(radius, ab / 2, bc / 2);
    const [from, to] = [between(b, a, r / ab), between(b, c, r / bc)];
    for (let s = 0; s <= 8; s++) {
      const t = (s / 8) * (Math.PI / 2);
      const [u, v] = [1 - Math.sin(t), 1 - Math.cos(t)];
      line.push([b[0] + (from[0] - b[0]) * u + (to[0] - b[0]) * v, b[1] + (from[1] - b[1]) * u + (to[1] - b[1]) * v]);
    }
  }
  line.push(points[points.length - 1]);
  return line;
}

interface Kit {
  look: Look;
  /** Half the width of a pipe */
  wide: number;
  iron: string;
  glass: string;
  ring: string;
  shade: string;
}

/** The inside of a pipe, so that the drops can be seen */
const inside = (look: Look, color: string) => (contrastRatio(color, look.pale) < 1.7 ? deep(look, color, 0.32) : light(look, color, 0.72));

function drawPipe(pen: Pen, kit: Kit, color: string, way: readonly Dot[], phase: number) {
  const line = bendPipe(way, 0.46);
  const trace = (c: Ctx) => {
    c.moveTo(...line[0]);
    for (const p of line) c.lineTo(...p);
  };
  const paint = (tone: string, w: number) => {
    const { ctx } = pen;
    ctx.strokeStyle = tone;
    ctx.lineWidth = w;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  };
  paint(color, kit.wide * 2);
  paint(inside(kit.look, color), kit.wide * 1.16);
  // Drops at even distances
  const gap = kit.wide * 1.7;
  let want = gap * (0.35 + phase * 0.5);
  let gone = 0;
  for (let i = 1; i < line.length; i++) {
    const long = Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
    while (want <= gone + long && long > 0) {
      const [x, y] = between(line[i - 1], line[i], (want - gone) / long);
      const turn = Math.atan2(line[i][1] - line[i - 1][1], line[i][0] - line[i - 1][0]);
      drawDrop(pen, color, x, y, kit.wide * 0.4, turn);
      want += gap;
    }
    gone += long;
  }
}

/** A drop that runs in the direction `turn` */
function drawDrop(pen: Pen, color: string, x: number, y: number, r: number, turn = Math.PI / 2) {
  pen.at(x, y, r, (p) => p.form(color, (c) => {
    c.moveTo(-2, 0);
    c.quadraticCurveTo(-0.9, -0.95, 0, -1);
    c.arc(0, 0, 1, -Math.PI / 2, Math.PI / 2);
    c.quadraticCurveTo(-0.9, 0.95, -2, 0);
  }, 0), turn);
}

/** A ring where two parts of a pipe meet */
function drawFlange(pen: Pen, kit: Kit, x: number, y: number, flat: boolean) {
  const [a, b] = [kit.wide * 1.42, 0.065];
  if (flat) pen.flat(kit.iron, x - a, y - b, a * 2, b * 2, 0.03);
  else pen.flat(kit.iron, x - b, y - a, b * 2, a * 2, 0.03);
}

/** Funnel, round tank or square tank, with its colour inside. The pipe starts at the origin. */
function drawTank(pen: Pen, kit: Kit, color: string, kind: number, level: number) {
  const { look, iron, glass, wide } = kit;
  const low = wide * 1.05;
  if (kind === 0) {
    const shape = (c: Ctx) => {
      c.moveTo(-0.62, -0.72);
      c.lineTo(0.62, -0.72);
      c.lineTo(low, -0.08);
      c.lineTo(low, 0.02);
      c.lineTo(-low, 0.02);
      c.lineTo(-low, -0.08);
      c.closePath();
    };
    pen.form(glass, shape, 0);
    pen.clip(shape, () => pen.flat(color, -0.7, -0.16 - level * 0.42, 1.4, 1));
    pen.flat(iron, -0.7, -0.79, 1.4, 0.11, 0.055);
    drawDrop(pen, color, 0.02, -1.02, 0.1);
  } else if (kind === 1) {
    const round = (c: Ctx) => c.arc(0, -0.47, 0.5, 0, TAU);
    pen.form(glass, round, 0);
    pen.clip(round, () => pen.flat(color, -0.7, -0.18 - level * 0.6, 1.4, 1.2));
    pen.arc(light(look, glass, 0.8), 0.06, 0, -0.47, 0.37, Math.PI * 1.08, Math.PI * 1.4);
    pen.flat(iron, -0.17, -1.08, 0.34, 0.14, 0.04);
  } else {
    const jar = (c: Ctx) => c.roundRect(-0.48, -0.94, 0.96, 0.96, [0.04, 0.04, 0.3, 0.3]);
    pen.form(glass, jar, 0);
    pen.clip(jar, () => pen.flat(color, -0.7, -0.2 - level * 0.56, 1.4, 1.2));
    pen.flat(iron, -0.55, -1.01, 1.1, 0.11, 0.055);
    pen.form(iron, (c) => c.arc(0, -1.0, 0.16, Math.PI, TAU), 0);
  }
  pen.flat(iron, -low * 1.32, -0.03, low * 2.64, 0.12, 0.03);
}

/** Two colours turn in a glass ball until the middle is the third one. It leaves at the bottom. */
function drawBall(pen: Pen, kit: Kit, [a, b, c3]: Trio, r: number, mixing: number, turn: number) {
  const { look, ring, iron, wide } = kit;
  pen.disc(iron, 0, 0, r * 1.17);
  pen.disc(ring, 0, 0, r * 1.09);
  // How deep the third colour reaches, and how often everything turns
  const core = 0.1 + mixing * 0.2;
  const twist = 2.2 + mixing * 3.4;
  pen.clip((c) => c.arc(0, 0, r, 0, TAU), () => {
    pen.disc(c3, 0, 0, r * 1.02);
    for (const [color, from] of [[a, Math.PI], [b, 0]] as const) {
      const side = (way: number): Dot[] => Array.from({ length: 29 }, (_, i) => {
        const t = i / 28;
        return polar(r * mix(1.04, core, t), from + turn * twist * t ** 1.3 + way * (Math.PI / 2) * (1 - t) ** (0.35 + mixing * 0.5));
      });
      pen.form(color, (c) => {
        for (const p of side(-1)) c.lineTo(...p);
        for (const p of side(1).reverse()) c.lineTo(...p);
        c.closePath();
      }, 0);
    }
    // The third colour sinks to the way out
    const tail = wide * 0.95;
    pen.form(c3, (c) => {
      c.moveTo(-r * core * 0.9, 0);
      c.quadraticCurveTo(-tail * 0.6, r * 0.42, -tail, r * 1.1);
      c.lineTo(tail, r * 1.1);
      c.quadraticCurveTo(tail * 0.6, r * 0.42, r * core * 0.9, 0);
    }, 0);
    pen.disc(c3, 0, 0, r * (core + 0.05));
  });
  pen.arc(withAlpha(look.pale, 0.75), r * 0.09, 0, 0, r * 0.82, Math.PI * 1.1, Math.PI * 1.34);
  pen.disc(withAlpha(look.pale, 0.75), ...polar(r * 0.82, Math.PI * 1.44), r * 0.045);
}

/** What falls out: 0 circles, 1 squares, 2 stripes. The nozzle ends at the origin. */
function drawOutput(pen: Pen, kit: Kit, color: string, kind: number, output: number, way: number) {
  const { iron, wide, look } = kit;
  const low = wide * (kind === 2 ? 3.1 : 2);
  pen.facet(iron, [-wide * 1.15, -0.26], [wide * 1.15, -0.26], [low, -0.02], [-low, -0.02]);
  const floor = 1.02;
  const tint = light(look, color, 0.42);
  if (kind === 0) {
    const count = Math.round(output * 3);
    for (let j = 0; j < count; j++) pen.disc(j % 2 ? tint : color, ((j % 2) - 0.5) * 0.16 * way, 0.13 + j * 0.17, 0.07 + j * 0.01);
    const heap: Dot[] = [[-0.3, 0], [0, 0], [0.3, 0], [-0.15, -0.255], [0.15, -0.255], [-0.6, 0], [0.6, 0], [0, -0.51]];
    heap.slice(0, 1 + Math.round(output * 6)).forEach(([x, y], j) => pen.disc([color, tint, color][j % 3], x, floor - 0.15 + y, 0.147));
  } else if (kind === 1) {
    const count = Math.round(output * 3);
    for (let j = 0; j < count; j++) pen.at((j - 1) * 0.1 * way, 0.13 + j * 0.17, 0.18 + j * 0.01, (p) => p.flat(j % 2 ? tint : color, -0.4, -0.4, 0.8, 0.8), way * (0.3 + j * 0.45));
    const stack: Dot[] = [[-0.15, 0], [0.15, 0], [-0.45, 0], [0, -0.29], [0.45, 0], [-0.3, -0.29]];
    stack.slice(0, 1 + Math.round(output * 5)).forEach(([x, y], j) => pen.flat([color, tint][j % 2], x - 0.14, floor - 0.28 + y, 0.28, 0.28));
  } else {
    const count = Math.round(output * 3);
    for (let j = 0; j < count; j++) pen.flat(j % 2 ? tint : color, -low + 0.03, 0.07 + j * 0.15, low * 2 - 0.06, 0.075);
    const plates = 1 + Math.round(output * 4);
    for (let j = 0; j < plates; j++) pen.flat(j % 2 ? tint : color, -0.7 + (j % 2) * 0.06, floor - 0.1 - j * 0.1, 1.4 - (j % 2) * 0.12, 0.1);
  }
  pen.flat(iron, -0.85, floor, 1.7, 0.1, 0.05);
}

/** A wheel that nobody should touch */
function drawValve(pen: Pen, kit: Kit, color: string) {
  pen.line(kit.iron, 0.06, [0, 0], [0.3, 0]);
  pen.arc(color, 0.055, 0, 0, 0.17, 0, TAU);
  for (const a of [0.4, 0.4 + Math.PI / 2]) pen.line(color, 0.05, polar(0.16, a), polar(0.16, a + Math.PI));
  pen.disc(kit.iron, 0, 0, 0.055);
}

interface Guest {
  kind: number;
  draw: (pen: Pen, kit: Kit, wear: Wear, trio: Trio, bow: readonly string[]) => void;
}

/** The only people at the machines; each stands at a machine of its own */
const GUESTS: Record<number, Guest> = {
  // A painter waits with a cup
  1: {
    kind: 0,
    draw: (pen, kit, wear, trio) => {
      const { look, iron } = kit;
      pen.flat(iron, 0.7, 2.12, 1.3, 0.1, 0.05);
      const coat = { ...wear, hat: 'beret' as Hat, hatColor: distinct(wear.hair, [near(look, 6, 0.5), ...look.brights], 90), legs: 'trousers' as const, cloth: 0, top: distinct(wear.skin, [look.pale, look.ink], 70), trim: trio[2] };
      pen.at(1.3, 2.12, 1.22, (p) => drawPerson(p, coat, { hip: [0, -0.44], neck: [-0.01, -0.78], hands: [[-0.33, -0.72], [0.2, -0.56]], feet: [[-0.09, 0], [0.09, 0]], face: -1, nod: 0.12, mood: 'smile', arms: [-1, -1] }, { held: [
        (h) => {
          h.poly(look.pale, [[-0.12, -0.12], [0.06, -0.12], [0.03, 0.07], [-0.09, 0.07]]);
          h.flat(trio[2], -0.115, -0.12, 0.17, 0.035);
          h.ball(trio[2], -0.03, -0.21, 0.032);
        },
        (h) => {
          h.line(near(look, 30, 0.5), 0.03, [0.02, 0.13], [0.1, -0.32]);
          h.limb(trio[0], [[0.1, -0.32], [0.13, -0.44]], [0.03, 0.008]);
        },
      ] }), 0, false, 0.024);
    },
  },
  // One pipe leaks a small rainbow, and someone has a bucket
  2: {
    kind: 1,
    draw: (pen, kit, wear, _trio, bow) => {
      const { iron, wide } = kit;
      const [x, y] = [1.3 + wide * 0.7, -1.02];
      const land = 2.42;
      bow.forEach((color, j) => pen.stroke(color, 0.078, (c) => {
        const out = 0.075 * (bow.length - 1 - j);
        c.moveTo(x, y + 0.02);
        c.bezierCurveTo(x + 0.5, y - 0.45 - out, land - 0.16 + out, y - 0.1 - out * 0.6, land - 0.15 + out, 1.18);
      }));
      pen.facet(iron, [x - 0.1, y - 0.12], [x + 0.02, y - 0.05], [x - 0.04, y + 0.02], [x + 0.05, y + 0.09], [x - 0.1, y + 0.16]);
      pen.flat(iron, 1.5, 2.12, 1.35, 0.1, 0.05);
      const worker = { ...wear, hat: 'cap' as Hat, legs: 'trousers' as const };
      pen.at(1.92, 2.12, 1.22, (p) => drawPerson(p, worker, { hip: [0, -0.43], neck: [0.02, -0.77], hands: [[0.27, -0.62], [0.24, -0.58]], feet: [[-0.09, 0], [0.09, 0]], face: 1, nod: -0.3, mood: 'open', arms: [1, 1] }), 0, false, 0.024);
      pen.at(land, 1.32, 1, (p) => {
        p.poly(kit.glass, [[-0.24, -0.16], [0.26, -0.16], [0.19, 0.2], [-0.17, 0.2]], 0.03);
        p.flat(bow[3], -0.23, -0.16, 0.48, 0.06);
        for (const [j, dx] of [-0.3, 0.33, 0.4].entries()) p.disc(bow[j], dx, -0.3 + j * 0.13, 0.04);
      });
    },
  },
  // A child has found out that the squares are good for building
  3: {
    kind: 1,
    draw: (pen, kit, wear, trio) => {
      const { iron } = kit;
      pen.flat(iron, 0.7, 2.12, 1.0, 0.1, 0.05);
      const child = { ...wear, child: true, legs: 'shorts' as const };
      pen.at(1.12, 2.12, 1.2, (p) => drawPerson(p, child, { hip: [0, -0.36], neck: [-0.05, -0.65], hands: [[-0.3, -0.84], [-0.27, -0.9]], feet: [[-0.1, 0], [0.12, -0.03]], face: -1, nod: 0.1, mood: 'laugh', arms: [-1, -1] }, { held: [null, (h) => h.at(-0.05, -0.12, 1, (b) => b.box(trio[0], -0.12, -0.12, 0.24, 0.24), 0.16)] }), 0, false, 0.024);
    },
  },
};

// scheme-mode: semantic — each machine takes two palette colours and the third one is mixed from them like paint
export const colourMixingPipes: PatternGenerator = {
  name: 'colour-mixing-pipes',
  displayName: 'Colour Mixing Pipes',
  description:
    'A clean machine that mixes colours: drops of two colours run through thick pipes, meet and turn in a glass ball, and a third colour falls out as circles, squares and stripes. One pipe leaks a small rainbow, and a painter waits with a cup.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pipeSize = getParam(options, paramDefs, 'pipeSize');
    const mixing = getParam(options, paramDefs, 'mixing');
    const output = getParam(options, paramDefs, 'output');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.108, 25);
    const [slideX, slideY, firstTrio, firstKind, firstWay, first] = rolls(forkRand(rand), 6);
    const side = first < 0.5 ? 1 : -1;
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const trios = triosOf(look, bg);
    const kit: Kit = {
      look,
      wide: 0.2 * pipeSize,
      iron: night ? lerpColor(bg, pale, 0.62) : lerpColor(ink, bg, 0.12),
      glass: night ? lerpColor(bg, pale, 0.24) : lerpColor(bg, ink, 0.17),
      ring: night ? lerpColor(bg, pale, 0.2) : pale,
      shade: night ? lerpColor(bg, pale, 0.06) : lerpColor(bg, ink, 0.05),
    };
    const valve = distinct(bg, [near(look, 6, 0.5), ...look.brights], 90);
    const bow = look.single ? [0.9, 0.7, 0.52, 0.36, 0.2].map((level) => lerpColor(ink, pale, level)) : [vivid(look, 5, 56, 80), vivid(look, 45, 58, 85), vivid(look, 140, 44, 55), vivid(look, 215, 48, 65), vivid(look, 300, 48, 45)];
    const offX = (slideX - 0.5) * 1.6;
    const offY = -0.1 + (slideY - 0.5) * 1.1;

    pen.flat(bg, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (let row = Math.floor((-halfY - offY) / ROW) - 1; row * ROW + offY - 2.8 < halfY; row++) {
      const shift = offX + wrap(row, 2) * PLACE * 0.5;
      for (let i = Math.floor((-halfX - shift) / PLACE) - 1; i * PLACE + shift - 2.4 < halfX; i++) {
        const own = rolls(placeAt(row, i), 8);
        const k = i + row * 2;
        const trio = trios[wrap(k + Math.floor(firstTrio * trios.length), trios.length)];
        const next = trios[wrap(k + 1 + Math.floor(firstTrio * trios.length), trios.length)];
        const kind = wrap(k + Math.floor(firstKind * 3), 3);
        const double = own[0] < mixing * 0.62;
        const plan = wrap(i * 2 + row + Math.floor(firstWay * 4), 4);
        const [x0, y0] = [shift + i * PLACE, offY + row * ROW];
        // Only three people work here
        const guest = row === 0 && i === 0 ? 1 : row === 0 && i === -side ? 2 : row === -1 && i === (side > 0 ? 0 : -1) ? 3 : 0;
        pen.at(x0, y0, 1, (p) => {
          p.disc(kit.shade, 0, -0.35, 1.95);
          drawMachine(p, kit, trio, next, guest ? 0 : plan, guest ? GUESTS[guest].kind : kind, double && !guest, mixing, output, own[1], own[2] < 0.5 ? 1 : -1, own[4] < 0.45 ? valve : null);
          if (guest) GUESTS[guest].draw(p, kit, wearOf(look, wearAt(row, i), kit.shade), trio, bow);
        }, 0, guest ? side < 0 : own[3] < 0.5);
      }
    }
    ctx.restore();
  },
};

function drawMachine(pen: Pen, kit: Kit, trio: Trio, next: Trio, plan: number, kind: number, double: boolean, mixing: number, output: number, level: number, turn: number, valve: string | null) {
  const { wide } = kit;
  const TOP = -1.62;
  if (!double) {
    const r = 0.84;
    const y = -0.32;
    const ways: readonly (readonly [Dot[], Dot[]])[] = [
      [[[-1.3, TOP], [-1.3, y], [-0.5, y]], [[1.3, TOP], [1.3, y], [0.5, y]]],
      [[[-1.1, TOP], [-1.1, -1.02], [-1.72, -1.02], [-1.72, y + 0.14], [-0.5, y + 0.14]], [[1.3, TOP], [1.3, y], [0.5, y]]],
      [[[-1.3, TOP], [-1.3, y + 0.1], [-0.5, y + 0.1]], [[1.1, TOP], [1.1, -1.02], [1.72, -1.02], [1.72, y - 0.05], [0.5, y - 0.05]]],
      [[[-1.5, TOP], [-1.5, 0.62], [-1.06, 0.62], [-1.06, y], [-0.5, y]], [[1.3, TOP], [1.3, y], [0.5, y]]],
    ];
    const [left, right] = ways[plan];
    drawPipe(pen, kit, trio[0], left, level);
    drawPipe(pen, kit, trio[1], right, 1 - level);
    drawPipe(pen, kit, trio[2], [[0, 0.3], [0, 0.88]], 0.5);
    pen.at(0, y, 1, (p) => drawBall(p, kit, trio, r, mixing, turn));
    drawFlange(pen, kit, -r * 1.2, left[left.length - 1][1], false);
    drawFlange(pen, kit, r * 1.2, right[right.length - 1][1], false);
    drawFlange(pen, kit, 0, y + r * 1.2, true);
    pen.at(left[0][0], TOP, 1, (p) => drawTank(p, kit, trio[0], wrap(plan + kind, 3), 0.35 + level * 0.6));
    pen.at(right[0][0], TOP, 1, (p) => drawTank(p, kit, trio[1], wrap(plan + kind + 1, 3), 0.95 - level * 0.6));
    pen.at(0, 1.1, 1, (p) => drawOutput(p, kit, trio[2], kind, output, turn));
    if (valve) pen.at(left[0][0] - wide - 0.26, plan === 1 ? TOP + 0.3 : TOP + 0.55, 1, (p) => drawValve(p, kit, valve));
    return;
  }
  // The third colour meets a fourth one in a second ball
  const other = [next[0], next[1]].find((color) => spread(color, trio[2]) > 60 && spread(color, trio[0]) > 40 && spread(color, trio[1]) > 40) ?? next[1];
  const second: Trio = [trio[2], other, kit.look.single ? lerpColor(trio[2], other, 0.5) : paintMix(trio[2], other)];
  const [x1, y1, r1] = [-0.82, -0.62, 0.6];
  const [x2, y2, r2] = [0.72, 0.12, 0.66];
  drawPipe(pen, kit, trio[0], [[-1.78, TOP], [-1.78, y1], [x1 - 0.3, y1]], level);
  drawPipe(pen, kit, trio[1], [[-0.24, TOP], [-0.24, y1 - 0.02], [x1 + 0.3, y1 - 0.02]], 1 - level);
  drawPipe(pen, kit, second[0], [[x1, y1 + 0.3], [x1, 0.5], [-0.35, 0.5], [-0.35, y2], [x2 - 0.3, y2]], 0.3);
  drawPipe(pen, kit, second[1], [[1.72, TOP], [1.72, y2], [x2 + 0.3, y2]], level);
  drawPipe(pen, kit, second[2], [[x2, y2 + 0.3], [x2, 0.95]], 0.5);
  pen.at(x1, y1, 1, (p) => drawBall(p, kit, trio, r1, mixing, turn));
  pen.at(x2, y2, 1, (p) => drawBall(p, kit, second, r2, mixing, -turn));
  for (const [x, y] of [[x1 - r1 * 1.22, y1], [x1 + r1 * 1.22, y1 - 0.02], [x2 - r2 * 1.22, y2], [x2 + r2 * 1.22, y2]]) drawFlange(pen, kit, x, y, false);
  drawFlange(pen, kit, x1, y1 + r1 * 1.22, true);
  drawFlange(pen, kit, x2, y2 + r2 * 1.22, true);
  pen.at(-1.78, TOP, 0.86, (p) => drawTank(p, { ...kit, wide: wide / 0.86 }, trio[0], wrap(plan, 3), 0.35 + level * 0.6));
  pen.at(-0.24, TOP, 0.86, (p) => drawTank(p, { ...kit, wide: wide / 0.86 }, trio[1], wrap(plan + 1, 3), 0.95 - level * 0.5));
  pen.at(1.72, TOP, 0.86, (p) => drawTank(p, { ...kit, wide: wide / 0.86 }, second[1], wrap(plan + 2, 3), 0.4 + level * 0.4));
  pen.at(x2, 1.2, 0.95, (p) => drawOutput(p, kit, second[2], kind, output, turn));
}
