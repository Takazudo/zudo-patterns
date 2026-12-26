import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stationSize', label: 'Station Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'connections', label: 'Connections', min: 0.1, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'garden', label: 'Garden', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Animals, about one unit long, feet at y = 0, turned to the right ─────────

function drawGoat(pen: Pen, coat: string, dark: string, horn: string) {
  const { look } = pen;
  for (const [x, to] of [[-0.28, -0.36], [0.2, 0.3]]) pen.limb(deep(look, coat, 0.24), [[x, -0.34], [to, -0.18], [to, 0]], [0.06, 0.04, 0.03]);
  pen.limb(coat, [[-0.38, -0.56], [-0.5, -0.7]], [0.05, 0.03]);
  pen.blob(coat, [[-0.42, -0.6], [0, -0.58], [0.3, -0.7], [0.36, -0.4], [0, -0.28], [-0.4, -0.32]]);
  for (const [x, to] of [[-0.3, -0.24], [0.24, 0.16]]) pen.limb(coat, [[x, -0.36], [to, -0.18], [to, 0]], [0.07, 0.04, 0.03]);
  pen.limb(coat, [[0.24, -0.54], [0.4, -0.86]], [0.12, 0.09]);
  pen.curve(horn, 0.055, [[0.36, -0.96], [0.3, -1.14], [0.14, -1.18]]);
  pen.blob(coat, [[0.3, -0.94], [0.44, -1.02], [0.68, -0.84], [0.66, -0.74], [0.44, -0.74], [0.32, -0.8]]);
  pen.limb(deep(look, coat, 0.3), [[0.36, -0.88], [0.22, -0.8]], [0.035, 0.025]);
  pen.facet(deep(look, coat, 0.45), [0.54, -0.75], [0.64, -0.75], [0.58, -0.56]);
  pen.disc(dark, 0.48, -0.89, 0.024, 0.03);
}

/** From one greenhouse to the next, and from row to row */
const PLACE = 4.0;
const ROW = 3.24;
const ROOM = 1.06;
/** The bed starts here, seen from the middle of a greenhouse */
const BED = 0.5;

interface Show {
  look: Look;
  colors: readonly string[];
  sky: string;
  /** Warm light behind the glass */
  air: string;
  leaf: string;
  leaf2: string;
  soil: string;
  gold: string;
  red: string;
  orange: string;
  steel: string;
  shell: string;
  coal: string;
  brown: string;
  water: string;
  /** Of the goats */
  coat: string;
  /** How full the beds are */
  garden: number;
}

function leaf(pen: Pen, color: string, x: number, y: number, size: number, turn: number, rim = 0.018) {
  pen.at(x, y, size, (p) => p.form(color, (c) => {
    c.moveTo(0, 0);
    c.quadraticCurveTo(0.42, -0.42, 1, 0);
    c.quadraticCurveTo(0.42, 0.42, 0, 0);
  }, rim / size), turn);
}

// ── Beds: 1.3 units wide, they grow up from y = 0 ─────────

type Bed = (pen: Pen, show: Show, k: number) => void;

const BEDS: readonly Bed[] = [
  (pen, { leaf: a, leaf2: b, red, brown }, k) => { // Tomatoes on canes
    for (const [x, h] of [[-0.42, 1.0], [0, 1.16], [0.4, 0.94]]) {
      pen.line(brown, 0.035, [x, 0], [x, -h]);
      pen.curve(a, 0.04, [[x, 0], [x + 0.06, -h * 0.35], [x - 0.05, -h * 0.65], [x + 0.02, -h * 0.95]]);
      for (let i = 0; i < 5; i++) leaf(pen, i % 2 ? a : b, x, -0.16 - i * h * 0.18, 0.24, i % 2 ? -0.4 : Math.PI + 0.4);
      for (const [dx, t] of [[-0.09, 0.3], [0.1, 0.5], [-0.08, 0.78]]) pen.ball(red, x + dx, -h * t, 0.085 + 0.012 * Math.sin(k + dx * 9), undefined, 0, 0.018);
    }
  },
  (pen, { leaf: a, leaf2: b, orange }) => { // Carrots in a hurry
    for (const [i, x] of [-0.5, -0.2, 0.12, 0.42].entries()) {
      const up = [0.12, 0.3, 0.08, 0.22][i];
      for (const t of [-0.5, -0.15, 0.2, 0.55]) leaf(pen, t < 0 ? a : b, x, -up - 0.1, 0.42, -Math.PI / 2 + t, 0.016);
      pen.form(orange, (c) => {
        c.moveTo(x - 0.11, -up - 0.08);
        c.quadraticCurveTo(x, -up - 0.2, x + 0.11, -up - 0.08);
        c.lineTo(x + 0.06, 0.08);
        c.lineTo(x - 0.06, 0.08);
        c.closePath();
      }, 0.02);
      pen.line(deep(pen.look, orange, 0.25), 0.018, [x - 0.07, -up * 0.6], [x + 0.01, -up * 0.6 - 0.01]);
    }
  },
  (pen, { leaf: a, leaf2: b, look }) => { // Cabbages
    for (const [x, r] of [[-0.4, 0.27], [0.28, 0.3], [-0.06, 0.22]]) {
      for (const [dx, t] of [[-0.8, -0.5], [0.8, 0.5]]) pen.ball(a, x + dx * r, -r * 0.6, r * 0.62, r * 0.8, t, 0.02);
      pen.ball(b, x, -r * 0.9, r * 0.92, r * 0.94, 0, 0.02);
      for (const d of [-0.5, 0, 0.5]) pen.curve(light(look, b, 0.55), 0.02, [[x, -r * 0.12], [x + d * r * 0.7, -r * 0.8], [x + d * r * 1.1, -r * 1.5]]);
    }
  },
  (pen, { leaf: a, leaf2: b, gold, brown, look }) => { // Sunflowers look at the lamp
    for (const [x, h, r] of [[-0.42, 0.86, 0.2], [0.02, 1.1, 0.24], [0.42, 0.74, 0.18]]) {
      pen.curve(a, 0.05, [[x, 0], [x + 0.04, -h * 0.5], [x, -h]]);
      for (const [t, s] of [[0.3, 1], [0.5, -1]]) leaf(pen, b, x + 0.02, -h * t, 0.28, s > 0 ? -0.4 : Math.PI + 0.4);
      for (let i = 0; i < 10; i++) leaf(pen, gold, ...polar(r * 0.45, i * TAU / 10, x, -h), r * 0.86, i * TAU / 10, 0.016);
      pen.disc(deep(look, brown, 0.2), x, -h, r * 0.55);
      for (const s of [-1, 1]) pen.disc(look.pale, x + s * r * 0.2, -h - 0.02, 0.018);
      pen.arc(look.pale, 0.016, x, -h + 0.02, r * 0.2, 0.3, Math.PI - 0.3);
    }
  },
  (pen, { leaf: a, orange, look }) => { // Pumpkins
    pen.curve(a, 0.045, [[-0.62, 0], [-0.3, -0.46], [0.1, -0.34], [0.5, -0.6]]);
    for (const [x, y, t] of [[-0.5, -0.26, 2.6], [-0.1, -0.44, -1.2], [0.4, -0.54, -0.9], [0.5, -0.6, 0.1]]) leaf(pen, a, x, y, 0.32, t);
    for (const [x, r] of [[-0.3, 0.27], [0.32, 0.33]]) {
      for (const d of [-0.62, 0.62]) pen.ball(deep(look, orange, 0.12), x + d * r, -r * 0.72, r * 0.56, r * 0.72, 0, 0.02);
      pen.ball(orange, x, -r * 0.76, r * 0.58, r * 0.78, 0, 0.02);
      pen.line(a, 0.05, [x, -r * 1.5], [x + 0.05, -r * 1.76]);
    }
  },
  (pen, { leaf: a, leaf2: b, gold }) => { // Maize
    for (const [x, h] of [[-0.4, 1.02], [0.02, 1.16], [0.42, 0.96]]) {
      pen.line(a, 0.05, [x, 0], [x, -h]);
      for (const [t, s] of [[0.12, 1], [0.3, -1], [0.74, 1]]) pen.limb(s > 0 ? b : a, [[x, -h * t], [x + s * 0.2, -h * t - 0.24], [x + s * 0.34, -h * t - 0.1]], [0.035, 0.05, 0.006], 0.016);
      pen.ball(gold, x + 0.07, -h * 0.56, 0.08, 0.19, 0.16, 0.018);
      for (const d of [-0.1, 0, 0.1]) pen.line(deep(pen.look, gold, 0.3), 0.014, [x + 0.02, -h * 0.56 + d], [x + 0.12, -h * 0.56 + d]);
      for (const d of [-0.3, 0, 0.3]) pen.line(gold, 0.022, [x, -h], [x + d * 0.4, -h - 0.16]);
    }
  },
  (pen, { leaf: a, leaf2: b, brown, colors, look }, k) => { // Beans climb up a tent of poles
    for (const x of [-0.52, -0.02, 0.48]) pen.line(brown, 0.035, [x, 0], [x * 0.14, -1.16]);
    for (const [i, x] of [-0.52, -0.02, 0.48].entries()) for (let j = 0; j < 5; j++) {
      const t = 0.12 + j * 0.19;
      const [px, py] = [mix(x, x * 0.14, t), -1.16 * t];
      leaf(pen, (i + j) % 2 ? a : b, px, py, 0.2, (i + j) % 2 ? -0.5 : Math.PI + 0.5);
      if ((i + j + k) % 3 === 0) pen.limb(b, [[px + 0.03, py + 0.02], [px + 0.07, py + 0.16], [px + 0.03, py + 0.26]], [0.02, 0.035, 0.015], 0.014);
      if ((i + j + k) % 3 === 1) pen.ball(distinct(a, [colors[wrap(k, colors.length)], look.pale], 90), px - 0.03, py - 0.04, 0.045, undefined, 0, 0.012);
    }
  },
  (pen, { red, look }) => { // Mushrooms
    for (const [x, h, r] of [[-0.42, 0.4, 0.22], [0.0, 0.78, 0.33], [0.44, 0.5, 0.24], [-0.16, 0.2, 0.12]]) {
      pen.limb(look.pale, [[x, 0], [x, -h * 0.8]], [r * 0.34, r * 0.26], 0.018);
      pen.form(red, (c) => {
        c.moveTo(x - r, -h * 0.72);
        c.bezierCurveTo(x - r, -h * 0.72 - r * 1.36, x + r, -h * 0.72 - r * 1.36, x + r, -h * 0.72);
        c.quadraticCurveTo(x, -h * 0.72 + r * 0.24, x - r, -h * 0.72);
      }, 0.02);
      for (const [dx, dy, q] of [[-0.46, 0.4, 0.15], [0.1, 0.72, 0.17], [0.56, 0.3, 0.12]]) pen.disc(look.pale, x + dx * r, -h * 0.72 - dy * r, q * r);
    }
  },
  (pen, { leaf: a, leaf2: b, red, gold, look }) => { // Strawberries hang from a shelf
    pen.box(look.pale, -0.6, -0.92, 1.2, 0.18, 0.05, 0.02);
    for (let i = 0; i < 6; i++) leaf(pen, i % 2 ? a : b, -0.5 + i * 0.2, -0.88, 0.26, -Math.PI / 2 + (i % 3 - 1) * 0.5);
    for (const [i, x] of [-0.46, -0.16, 0.14, 0.44].entries()) {
      const y = [-0.36, -0.56, -0.3, -0.5][i];
      pen.line(a, 0.022, [x, -0.76], [x, y - 0.1]);
      pen.form(red, (c) => {
        c.moveTo(x, y + 0.14);
        c.bezierCurveTo(x - 0.18, y, x - 0.12, y - 0.13, x, y - 0.1);
        c.bezierCurveTo(x + 0.12, y - 0.13, x + 0.18, y, x, y + 0.14);
      }, 0.018);
      for (const [dx, dy] of [[-0.05, -0.02], [0.05, 0], [0, 0.06]]) pen.disc(gold, x + dx, y + dy, 0.013);
      leaf(pen, a, x, y - 0.09, 0.1, -0.4, 0.01);
      leaf(pen, a, x, y - 0.09, 0.1, Math.PI + 0.4, 0.01);
    }
    for (const x of [-0.4, 0.1]) pen.ball(b, x, -0.08, 0.16, 0.11, 0, 0.02);
  },
  (pen, { leaf: a, leaf2: b, colors, look }) => { // Aubergines, shiny
    const plum = look.single ? deep(look, colors[0], 0.4) : near(look, 290, 0.32);
    for (const [x, h] of [[-0.34, 0.86], [0.3, 1.0]]) {
      pen.curve(a, 0.05, [[x, 0], [x + 0.03, -h * 0.5], [x, -h]]);
      for (let i = 0; i < 5; i++) leaf(pen, i % 2 ? a : b, x, -h * (0.4 + i * 0.13), 0.34, i % 2 ? -0.3 - i * 0.1 : Math.PI + 0.3 + i * 0.1);
      for (const [dx, y] of [[-0.18, -h * 0.34], [0.19, -h * 0.46]]) {
        pen.limb(plum, [[x + dx, y - 0.1], [x + dx * 1.1, y + 0.12]], [0.055, 0.1], 0.018);
        pen.line(light(look, plum, 0.55), 0.02, [x + dx - 0.03, y + 0.02], [x + dx - 0.03, y + 0.12]);
        leaf(pen, a, x + dx, y - 0.13, 0.12, 0.6, 0.012);
      }
    }
  },
  (pen, { leaf: a, leaf2: b, colors, look, gold }, k) => { // Cactuses, just in case
    const bloom = distinct(a, [colors[wrap(k + 1, colors.length)], gold, look.pale], 90);
    pen.limb(a, [[-0.32, 0.02], [-0.32, -0.8]], [0.15, 0.14], 0.02);
    pen.limb(a, [[-0.3, -0.3], [-0.04, -0.34], [-0.04, -0.62]], [0.08, 0.08, 0.075], 0.02);
    pen.ball(b, 0.36, -0.28, 0.28, 0.3, 0, 0.02);
    for (const d of [-0.5, 0, 0.5]) pen.curve(light(look, b, 0.5), 0.02, [[0.36 + d * 0.2, -0.55], [0.36 + d * 0.44, -0.28], [0.36 + d * 0.2, -0.02]]);
    for (const [x, y] of [[-0.36, -0.2], [-0.28, -0.42], [-0.37, -0.6]]) pen.line(look.pale, 0.02, [x - 0.03, y], [x + 0.03, y - 0.03]);
    for (const [x, y] of [[-0.32, -0.95], [0.36, -0.6], [-0.04, -0.7]]) for (let i = 0; i < 5; i++) pen.disc(bloom, ...polar(0.05, i * TAU / 5, x, y), 0.042);
  },
  (pen, { leaf: a, leaf2: b, brown, red }) => { // The apple tree has just enough room
    pen.limb(brown, [[0, 0.02], [0.02, -0.4], [0, -0.7]], [0.09, 0.06, 0.05], 0.02);
    for (const [x, y, r, c] of [[-0.32, -0.7, 0.28, 0], [0.32, -0.72, 0.28, 0], [0, -0.92, 0.33, 1]] as const) pen.ball(c ? b : a, x, y, r, r * 0.86, 0, 0.022);
    for (const [x, y] of [[-0.42, -0.62], [-0.18, -0.84], [0.14, -0.98], [0.4, -0.68], [0.06, -0.72], [-0.5, -0.06]]) pen.ball(red, x, y, 0.066, undefined, 0, 0.016);
  },
];

// ── People and guests ─────────

/** The bib and the straps, on top of the shirt */
const bibOf = ({ look }: Show, wear: Wear) => (p: Pen) => {
  p.box(wear.low, -0.06, 0.14, 0.12, 0.2, 0.02, 0.014);
  for (const s of [-1, 1]) p.line(wear.low, 0.026, [s * 0.05, 0.02], [s * 0.045, 0.16]);
  for (const s of [-1, 1]) p.disc(light(look, wear.low, 0.7), s * 0.044, 0.165, 0.012);
};

const STAND = { hip: [0, -0.45] as Dot, neck: [0.02, -0.77] as Dot, feet: [[-0.09, 0], [0.09, 0]] as [Dot, Dot] };

type Job = (pen: Pen, show: Show, wear: Wear) => void;

/** One unit tall, busy on the left */
const JOBS: readonly Job[] = [
  (pen, show, wear) => { // Counts out single drops
    drawPerson(pen, wear, { ...STAND, hands: [[-0.36, -0.7], [-0.2, -0.56]], face: -1, mood: 'shut' }, { chest: bibOf(show, wear), held: [(h) => {
      h.box(show.steel, -0.12, -0.1, 0.18, 0.18, 0.03, 0.02);
      h.line(show.steel, 0.035, [-0.1, 0.02], [-0.26, -0.08]);
    }, null] });
    for (const [x, y, r] of [[-0.68, -0.74, 0.035], [-0.74, -0.6, 0.045], [-0.7, -0.44, 0.03]]) pen.ball(show.water, x, y, r, r * 1.2, 0, 0.014);
  },
  (pen, show, wear) => { // Harvest
    drawPerson(pen, wear, { ...STAND, hands: [[-0.24, -0.4], [0.24, -0.4]], face: 0, arms: [1, -1], mood: 'laugh' }, { chest: bibOf(show, wear) });
    for (const [x, c] of [[-0.14, show.red], [0, show.orange], [0.14, show.red], [0.06, show.leaf2]] as const) pen.ball(c, x, -0.46, 0.075, undefined, 0, 0.018);
    pen.poly(light(show.look, show.brown, 0.35), [[-0.27, -0.44], [0.27, -0.44], [0.2, -0.2], [-0.2, -0.2]], 0.022);
    for (const y of [-0.36, -0.28]) pen.line(show.brown, 0.02, [-0.22, y], [0.22, y]);
  },
  (pen, show, wear) => { // Plays something for the leaves
    drawPerson(pen, wear, { ...STAND, hands: [[-0.24, -0.84], [-0.34, -0.86]], face: -1, mood: 'shut' }, { chest: bibOf(show, wear) });
    pen.line(show.gold, 0.04, [-0.1, -0.85], [-0.46, -0.88]);
    pen.poly(show.gold, [[-0.44, -0.92], [-0.62, -1.02], [-0.62, -0.74], [-0.44, -0.84]], 0.02);
  },
  (pen, show, wear) => { // Has fallen asleep in the air
    pen.at(0.02, -0.5, 1, (p) => drawPerson(p, wear, { hip: [0.06, 0.1], neck: [-0.02, -0.2], hands: [[-0.3, -0.02], [-0.28, 0.12]], feet: [[-0.12, 0.42], [0.02, 0.46]], face: -1, legs: [1, 1], mood: 'sleep', nod: -0.24 }, { chest: bibOf(show, wear) }));
  },
  (pen, show, wear) => { // Looks at a leaf through a glass
    drawPerson(pen, wear, { hip: [0.06, -0.42], neck: [-0.1, -0.7], feet: [[-0.06, 0], [0.14, 0]], hands: [[-0.34, -0.78], [0.12, -0.46]], face: -1, arms: [-1, 1], mood: 'open' }, { chest: bibOf(show, wear), held: [(h) => {
      h.form(withAlpha(show.look.pale, 0.6), (c) => c.arc(-0.1, -0.06, 0.1, 0, TAU), 0.03, show.coal);
    }, null] });
  },
  (pen, show, wear) => { // Rakes
    pen.line(show.brown, 0.035, [-0.02, -0.86], [-0.42, -0.06]);
    pen.line(show.steel, 0.04, [-0.52, -0.1], [-0.34, -0.01]);
    drawPerson(pen, wear, { ...STAND, neck: [-0.06, -0.76], hands: [[-0.2, -0.5], [-0.07, -0.72]], face: -1, mood: 'smile' }, { chest: bibOf(show, wear) });
  },
];

function drawBee(pen: Pen, show: Show) {
  const { look, gold } = show;
  for (const [x, t] of [[-0.04, -0.6], [0.08, 0.4]]) pen.ball(withAlpha(look.pale, 0.9), x, -0.16, 0.08, 0.13, t, 0.016);
  pen.ball(gold, 0, 0, 0.17, 0.12, 0, 0.02);
  for (const x of [-0.07, 0.03]) pen.line(look.ink, 0.035, [x, -0.09], [x, 0.09]);
  pen.disc(look.ink, 0.12, -0.02, 0.018);
  pen.form(withAlpha(look.pale, 0.16), (c) => c.arc(0, -0.05, 0.29, 0, TAU), 0.024, look.night ? look.pale : deep(look, show.sky, 0.45));
  pen.arc(look.pale, 0.03, 0, -0.05, 0.22, -2.6, -1.9);
}

const FLOAT: Pose = { hip: [-0.2, 0.02], neck: [0.11, -0.05], hands: [[0.4, -0.2], [0.42, 0.02]], feet: [[-0.6, -0.1], [-0.58, 0.12]], legs: [1, 1], mood: 'smile' };

/** A space suit with a round helmet, one unit long, on its way to the right */
function drawDiver(pen: Pen, show: Show, wear: Wear, tone: string, pose: Pose = FLOAT, held?: Extras['held']) {
  const { look } = show;
  const suit = light(look, tone, 0.7);
  drawPerson(pen, { ...wear, top: suit, low: suit, shoe: tone, trim: tone, cloth: 3, legs: 'trousers', sleeve: 1, build: 1.3 }, pose, {
    back: (p) => p.box(tone, -0.17, 0.02, 0.16, 0.28, 0.04, 0.022),
    head: (h) => {
      h.form(withAlpha(look.pale, 0.24), (c) => c.arc(0.05, -0.1, 1.5, 0, TAU), 0.16, tone);
      h.arc(look.pale, 0.18, 0.05, -0.1, 1.14, -2.5, -1.8);
    },
    held,
  });
}

function drawCucumber(pen: Pen, { look, leaf: a, leaf2: b }: Show) {
  pen.limb(a, [[-0.44, 0.04], [-0.1, -0.07], [0.2, -0.06], [0.42, 0.06]], [0.09, 0.13, 0.13, 0.09]);
  pen.curve(light(look, b, 0.4), 0.03, [[-0.4, -0.01], [-0.1, -0.12], [0.2, -0.11], [0.36, -0.01]]);
  for (const x of [0.2, 0.32]) pen.disc(look.pale, x, -0.05, 0.036);
  for (const x of [0.21, 0.33]) pen.disc(look.ink, x, -0.05, 0.018);
  pen.arc(look.ink, 0.02, 0.27, 0.0, 0.05, 0.3, Math.PI - 0.3);
}

// ── Outside, in a gap of about 1.5 by 2.8 units ─────────

type Trip = (pen: Pen, show: Show, wear: Wear, tone: string, second: string, k: number) => void;

const TRIPS: readonly Trip[] = [
  (pen, show, wear, tone) => { // One cucumber has escaped
    pen.at(0.02, -0.86, 1.06, (p) => drawCucumber(p, show), -1.0);
    for (const [x, y] of [[-0.36, -0.36], [-0.44, -0.18], [-0.3, -0.08]]) pen.line(show.look.night ? show.look.pale : deep(show.look, show.sky, 0.4), 0.025, [x, y], [x - 0.05, y + 0.16]);
    pen.at(0.06, 0.62, 1.3, (p) => drawDiver(p, show, wear, tone, { ...FLOAT, mood: 'open' }, [null, (h) => {
      h.line(show.brown, 0.03, [-0.06, 0.03], [0.24, -0.06]);
      h.form(withAlpha(show.look.pale, 0.5), (c) => {
        c.moveTo(0.24, -0.2);
        c.quadraticCurveTo(0.12, 0.2, 0.3, 0.06);
        c.closePath();
      }, 0.024, show.brown);
    }]), -1.05);
  },
  (pen, show, wear, tone, second, k) => { // Sun panels with somebody who dusts them
    for (const y of [-0.78, 0.8]) {
      pen.line(show.steel, 0.07, [0, 0], [0, y]);
      const blue = show.look.single ? lerpColor(show.look.ink, show.look.pale, 0.42) : vivid(show.look, 215, show.look.night ? 46 : 40, 55);
      pen.box(blue, -0.62, y - 0.42, 1.24, 0.84, 0.04);
      for (const x of [-0.31, 0, 0.31]) pen.line(light(show.look, blue, 0.45), 0.025, [x, y - 0.4], [x, y + 0.4]);
      pen.line(light(show.look, blue, 0.45), 0.025, [-0.6, y], [0.6, y]);
    }
    pen.box(tone, -0.16, -0.18, 0.32, 0.36, 0.06);
    if (k % 2) pen.at(0.1, 0.06, 0.94, (p) => drawDiver(p, show, wear, second, { ...FLOAT, hands: [[0.34, -0.3], [0.36, 0.06]] }, [(h) => {
      h.line(show.brown, 0.03, [0, 0.04], [0.1, -0.14]);
      for (let i = 0; i < 5; i++) h.disc(show.gold, ...polar(0.06, i * TAU / 5, 0.13, -0.2), 0.05);
    }, null]), 0.5);
  },
  (pen, show, wear, tone, second) => { // Drops, one after the other, for a pot outside
    pen.at(-0.16, -0.62, 1.24, (p) => drawDiver(p, show, wear, second, { hip: [-0.1, 0.02], neck: [0.02, -0.28], hands: [[0.3, -0.14], [0.34, -0.02]], feet: [[-0.3, 0.38], [-0.06, 0.46]], mood: 'shut' }, [null, (h) => {
      h.box(show.steel, -0.02, -0.08, 0.17, 0.17, 0.03, 0.02);
      h.line(show.steel, 0.034, [0.14, 0.02], [0.25, 0.09]);
    }]), 0.1);
    for (const [x, y, r] of [[0.52, -0.3, 0.07], [0.56, -0.04, 0.085], [0.44, 0.2, 0.065], [0.3, 0.42, 0.08]]) {
      pen.ball(show.water, x, y, r, r * 1.14, 0, 0.018);
      pen.disc(show.look.pale, x - r * 0.3, y - r * 0.4, r * 0.24);
    }
    pen.at(0.1, 1.1, 0.8, (p) => {
      for (const t of [-0.9, -0.3, 0.3, 0.9]) leaf(p, t < 0 ? show.leaf : show.leaf2, 0, -0.1, 0.52, -Math.PI / 2 + t, 0.026);
      p.poly(tone, [[-0.3, -0.14], [0.3, -0.14], [0.22, 0.28], [-0.22, 0.28]]);
    });
  },
  (pen, show, _wear, tone, second, k) => { // A dish that listens, and bees on their round
    pen.line(show.steel, 0.07, [0, 0.8], [0, 0.1]);
    pen.box(tone, -0.24, 0.66, 0.48, 0.3, 0.06);
    pen.at(0, -0.06, 1, (p) => {
      p.form(light(show.look, second, 0.3), (c) => {
        c.moveTo(-0.62, -0.2);
        c.quadraticCurveTo(0, 0.66, 0.62, -0.2);
        c.closePath();
      });
      p.ball(light(show.look, second, 0.6), 0, -0.2, 0.62, 0.12);
      p.line(show.steel, 0.045, [0, -0.18], [0, -0.52]);
      p.ball(show.red, 0, -0.56, 0.08);
    }, k % 2 ? 0.5 : -0.5);
    for (const [x, y, t] of [[-0.42, -0.94, -0.3], [0.44, -0.78, 0.4], [0.5, 0.56, 2.6]]) pen.at(x, y, 1, (p) => drawBee(p, show), t);
  },
];

/** Between two greenhouses: ribs, and sometimes a window with somebody on the way */
function drawTube(pen: Pen, show: Show, a: Dot, b: Dot, tone: string, wide: boolean, guest: ((p: Pen) => void) | null) {
  const { look, shell, air } = show;
  const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const w = wide ? 0.4 : 0.22;
  pen.at((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 1, (p) => {
    p.box(shell, -long / 2, -w, long, w * 2);
    p.flat(deep(look, shell, 0.16), -long / 2, w * 0.4, long, w * 0.58);
    for (let i = -8; i <= 8; i++) p.line(deep(look, shell, 0.36), 0.028, [i * 0.15, -w + 0.02], [i * 0.15, w - 0.02]);
    const gap = long / 2 - ROOM;
    for (const s of [-1, 1]) p.box(tone, s * (gap - 0.1) - 0.09, -w - 0.07, 0.18, w * 2 + 0.14, 0.04);
    if (guest) {
      const win = (c: Ctx) => c.roundRect(-0.56, -0.29, 1.12, 0.58, 0.29);
      p.form(air, win, 0.06, deep(look, tone, 0.2));
      p.clip(win, () => guest(p));
    }
  }, Math.atan2(b[1] - a[1], b[0] - a[0]));
}

const GUESTS: readonly ((pen: Pen, show: Show, wear: Wear) => void)[] = [
  (pen, show, wear) => pen.at(0, 0.02, 0.9, (p) => drawPerson(p, wear, FLOAT, { chest: bibOf(show, wear) })),
  (pen, show) => { // The goat takes the ceiling
    pen.at(0, -0.27, 0.62, (p) => drawGoat(p, show.coat, show.look.ink, show.brown), Math.PI, true);
    leaf(pen, show.leaf2, -0.42, 0.16, 0.26, 0.4);
  },
  (pen, show) => { // Tomatoes on their own
    for (const [x, y, r] of [[-0.34, 0.06, 0.12], [-0.04, -0.09, 0.14], [0.3, 0.05, 0.11]]) {
      pen.ball(show.red, x, y, r, undefined, 0, 0.02);
      for (const t of [-0.6, 0, 0.6]) leaf(pen, show.leaf, x, y - r * 0.8, 0.09, -Math.PI / 2 + t * 1.6, 0.01);
    }
  },
];

/** A greenhouse: frame, light, bed, plants, a lamp and somebody who works */
function drawHouse(pen: Pen, show: Show, wear: Wear, tone: string, bed: number, job: number, k: number, extra: number) {
  const { look, air, soil, gold, coal, garden } = show;
  pen.ball(tone, 0, 0, ROOM + 0.2, undefined, 0, 0.045);
  for (let i = 0; i < 16; i++) pen.disc(light(look, tone, 0.6), ...polar(ROOM + 0.105, i * TAU / 16), 0.036);
  pen.ball(air, 0, 0, ROOM, undefined, 0, 0.035);
  pen.clip((c) => c.arc(0, 0, ROOM, 0, TAU), () => {
    // Panes
    for (const x of [-0.5, 0, 0.5]) pen.curve(light(look, air, 0.6), 0.03, [[x * 0.8, -1.1], [x * 1.4, -0.2], [x * 1.3, 0.6]]);
    pen.stroke(light(look, air, 0.6), 0.03, (c) => c.ellipse(0, -0.24, 1.1, 0.2, 0, 0, Math.PI));
    // The lamp and its light
    pen.facet(withAlpha(gold, 0.3), [-0.16, -0.8], [0.16, -0.8], [0.66, BED], [-0.66, BED]);
    pen.line(coal, 0.04, [0, -1.08], [0, -0.92]);
    pen.poly(coal, [[-0.09, -0.96], [0.09, -0.96], [0.2, -0.8], [-0.2, -0.8]], 0.02);
    pen.disc(gold, 0, -0.79, 0.09, 0.05);
    pen.box(soil, -1.1, BED, 2.2, 0.8);
    for (let i = 0; i < 9; i++) pen.disc(light(look, soil, 0.3), -0.72 + i * 0.18, BED + 0.13 + 0.08 * Math.sin(i * 2.3 + k) + (i % 2) * 0.12, 0.028);
    if (garden > 0.3) for (let i = 0; i < 7; i++) if (Math.abs(Math.sin(i * 3.1 + k)) < garden) leaf(pen, i % 2 ? show.leaf : show.leaf2, -0.86 + i * 0.28, BED + 0.02, 0.16, -Math.PI / 2 + (i % 3 - 1) * 0.6, 0.014);
    pen.at(-0.3, BED + 0.03, 0.76 + garden * 0.18, (p) => BEDS[bed](p, show, k));
    pen.at(0.56, BED + 0.02, 1.06, (p) => JOBS[job](p, show, wear));
    if (extra === 1) pen.at(0.12, -ROOM + 0.03, 0.62, (p) => drawGoat(p, show.coat, look.ink, show.brown), Math.PI);
    if (extra === 2) for (const [x, y] of [[-0.66, -0.34], [0.2, -0.5]]) pen.at(x, y, 0.8, (p) => drawBee(p, show), x);
    if (extra === 3) for (const [x, y] of [[0.44, -0.72], [0.62, -0.5]]) pen.ball(show.water, x, y, 0.07, 0.08, 0, 0.018);
  });
  // Glass
  pen.arc(withAlpha(look.pale, 0.75), 0.07, 0, 0, ROOM - 0.12, 3.5, 4.2);
  pen.arc(withAlpha(look.pale, 0.75), 0.07, 0, 0, ROOM - 0.12, 4.36, 4.46);
}

// scheme-mode: semantic — bg for the tint of the sky, foregrounds for the station, its plants and people
export const spaceStationGardeners: PatternGenerator = {
  name: 'space-station-gardeners',
  displayName: 'Space Station Gardeners',
  description:
    'A space station that is mostly garden: tubes join round greenhouses in all directions, tomatoes float, drops are counted, a goat walks on the ceiling, bees fly in glass bubbles, and one cucumber has escaped outside.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stationSize = getParam(options, paramDefs, 'stationSize');
    const connections = getParam(options, paramDefs, 'connections');
    const garden = getParam(options, paramDefs, 'garden');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.128 * stationSize, 28);
    const [slideX, slideY, firstBed, firstTone, firstJob, hue, lean, firstTrip] = rolls(forkRand(rand), 8);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const starAt = forkPlaces(rand);
    const colors = look.brights;

    const sky = single ? lerpColor(bg, colors[0], night ? 0.06 : 0.14) : vivid(look, pick([225, 200, 255], hue), night ? 15 : 82, night ? 40 : 52);
    const green = (turn: number, level: number) => (single ? lerpColor(ink, pale, level / 100) : vivid(look, 130 + turn, level, 52));
    const show: Show = {
      look,
      colors,
      sky,
      air: single ? lerpColor(ink, pale, night ? 0.94 : 0.97) : lerpColor(pale, near(look, 48, 0.88), 0.3),
      leaf: green(0, single ? 40 : 34),
      leaf2: green(-25, single ? 58 : 45),
      soil: single ? lerpColor(ink, pale, 0.3) : lerpColor(near(look, 24, 0.3), ink, 0.2),
      gold: near(look, 45, 0.8),
      red: near(look, 6, 0.5),
      orange: single ? near(look, 28, 0.66) : lerpColor(near(look, 6, 0.56), near(look, 45, 0.76), 0.46),
      steel: lerpColor(ink, pale, 0.68),
      shell: lerpColor(ink, pale, night ? 0.74 : 0.86),
      coal: lerpColor(ink, pale, 0.16),
      brown: single ? lerpColor(ink, pale, 0.42) : lerpColor(near(look, 26, 0.44), ink, 0.06),
      water: single ? lerpColor(ink, pale, 0.76) : vivid(look, 205, 66, 60),
      coat: single ? lerpColor(ink, pale, 0.62) : light(look, near(look, 24, 0.5), 0.35),
      garden,
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const tilt = (lean - 0.5) * 0.56;
    ctx.rotate(tilt);
    const pen = new Pen(ctx, look, unit, 0.03);
    const [w, h] = [width / 2 / unit, height / 2 / unit];
    // What has to be covered after the turn
    const [halfX, halfY] = [w * Math.cos(tilt) + h * Math.abs(Math.sin(tilt)), h * Math.cos(tilt) + w * Math.abs(Math.sin(tilt))];
    const seen = (x: number, y: number, more: number) => {
      const [sx, sy] = [x * Math.cos(tilt) - y * Math.sin(tilt), x * Math.sin(tilt) + y * Math.cos(tilt)];
      return Math.abs(sx) < w + more && Math.abs(sy) < h + more;
    };
    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let j = Math.floor(-halfY / 1.3) - 1; j * 1.3 < halfY + 1; j++) for (let i = Math.floor(-halfX / 1.3) - 1; i * 1.3 < halfX + 1; i++) {
      const own = rolls(starAt(j, i), 4);
      if (own[2] < 0.6) pen.disc(night ? lerpColor(sky, pale, 0.4 + own[3] * 0.5) : light(look, sky, 0.75), (i + own[0]) * 1.3, (j + own[1]) * 1.3, 0.024 + own[3] * 0.024);
    }

    const n = colors.length;
    const offX = (slideX - 0.5) * PLACE * 0.7;
    const offY = (slideY - 0.5) * ROW * 0.6;
    const spot = (row: number, i: number): Dot => {
      const own = rolls(placeAt(row, i), 2);
      return [offX + (i + wrap(row, 2) * 0.5) * PLACE + (own[0] - 0.5) * 0.24, offY + row * ROW + (own[1] - 0.5) * 0.24];
    };
    const toneOf = (row: number, i: number) => distinct(sky, [colors[wrap(i * 2 + row * 3 + Math.floor(firstTone * n), n)], colors[wrap(i * 2 + row * 3 + 1, n)], pale], 90);
    const [r0, r1] = [Math.floor((-halfY - offY - 2) / ROW), Math.ceil((halfY - offY + 2) / ROW)];
    const [i0, i1] = [Math.floor((-halfX - offX - 3) / PLACE) - 1, Math.ceil((halfX - offX + 3) / PLACE)];
    const each = (visit: (row: number, i: number, at: Dot) => void) => {
      for (let row = r0; row <= r1; row++) for (let i = i0; i <= i1; i++) {
        const at = spot(row, i);
        if (seen(at[0], at[1], PLACE + 0.6)) visit(row, i, at);
      }
    };
    // Every third gap to the right stays open, so that somebody can go outside
    const open = (row: number, i: number) => wrap(i + row * 2, 3) === 0 || rolls(placeAt(row, i, 1), 1)[0] > 0.35 + connections * 0.7;

    // Cables run behind everything, with a plug at each end and a lamp in the middle
    each((row, i, a) => {
      const own = rolls(placeAt(row, i, 2), 4);
      for (const [j, b] of [spot(row, i + 1), spot(row + 1, i + (wrap(row, 2) ? 1 : 0))].entries()) {
        if (own[j] > connections + 0.1) continue;
        const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
        const far = Math.hypot(dx, dy);
        const side = (own[j + 2] < 0.5 ? 1 : -1) * 0.8;
        const [mx, my] = [(a[0] + b[0]) / 2 - (dy / far) * side, (a[1] + b[1]) / 2 + (dx / far) * side];
        const cable = distinct(sky, [colors[wrap(i + row + j, n)], pale], 90);
        pen.curve(deep(look, cable, 0.6), 0.1, [a, [mx, my], b]);
        pen.curve(cable, 0.055, [a, [mx, my], b]);
        pen.disc(withAlpha(show.gold, 0.34), mx, my, 0.3);
        pen.ball(show.gold, mx, my, 0.12, undefined, 0, 0.022);
        pen.box(show.coal, mx - 0.07, my - 0.2, 0.14, 0.1, 0.02, 0.016);
      }
    });
    each((row, i, a) => {
      const own = rolls(placeAt(row, i, 3), 6);
      const right = spot(row, i + 1);
      const below = [spot(row + 1, i + (wrap(row, 2) ? 0 : -1)), spot(row + 1, i + (wrap(row, 2) ? 1 : 0))];
      const tone = toneOf(row, i);
      const guest = (j: number, roll: number) => {
        const wear = wearOf(look, wearAt(row, i, 10 + j), show.air, colors);
        return roll < 0.72 ? (p: Pen) => GUESTS[roll < 0.42 ? 0 : roll < 0.58 ? 1 : 2](p, show, { ...wear, legs: 'trousers' as const }) : null;
      };
      if (!open(row, i)) drawTube(pen, show, a, right, tone, true, guest(0, own[0]));
      if (own[1] < 0.3 + connections * 0.6) drawTube(pen, show, a, below[0], tone, own[3] < 0.5, own[3] < 0.5 ? guest(1, own[4]) : null);
      if (own[2] < 0.2 + connections * 0.6) drawTube(pen, show, a, below[1], tone, own[5] < 0.5, null);
    });
    each((row, i, [x, y]) => {
      const own = rolls(placeAt(row, i, 4), 4);
      const k = i * 3 + row * 5;
      const wear: Wear = { ...wearOf(look, wearAt(row, i, 0), show.air, colors), legs: 'trousers', cloth: own[2] < 0.5 ? 1 : 0, hat: own[3] < 0.5 ? 'straw' : own[3] < 0.7 ? 'scarf' : 'none', hatColor: own[3] < 0.5 ? show.gold : pick(colors, own[2]) };
      pen.at(x, y, 1, (p) => drawHouse(p, show, wear, toneOf(row, i), wrap(k + Math.floor(firstBed * 12), 12), wrap(i + row * 2 + Math.floor(firstJob * 6), 6), k, wrap(i + row * 3, 4)), Math.floor(own[0] * 8) * (TAU / 8) - tilt + (own[1] - 0.5) * 0.2);
    });
    each((row, i, a) => {
      if (!open(row, i)) return;
      const own = rolls(placeAt(row, i, 5), 3);
      const b = spot(row, i + 1);
      const k = i + row * 2;
      const tone = toneOf(row, i);
      const wear = wearOf(look, wearAt(row, i, 20), sky, colors);
      pen.at((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 0.98, (p) => TRIPS[wrap(Math.floor(k / 3) + row + Math.floor(firstTrip * 4), 4)](p, show, wear, tone, distinct(tone, [colors[wrap(k + 2, n)], pale], 90), k), (own[0] < 0.5 ? 0 : Math.PI) + (own[1] - 0.5) * 0.3, own[2] < 0.5);
    });
    ctx.restore();
  },
};
