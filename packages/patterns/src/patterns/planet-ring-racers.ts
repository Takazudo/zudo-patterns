import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ringSize', label: 'Ring Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'race', label: 'Race', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'planets', label: 'Planets', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

function drawDog(pen: Pen, fur: string, dark: string, collar: string, sits = false) {
  const { look } = pen;
  if (sits) {
    pen.limb(fur, [[-0.26, -0.1], [-0.46, -0.16], [-0.54, -0.36]], [0.05, 0.05, 0.03]);
    pen.form(fur, (c) => {
      c.moveTo(-0.34, 0);
      c.bezierCurveTo(-0.42, -0.4, -0.06, -0.46, 0, -0.74);
      c.lineTo(0.24, -0.74);
      c.quadraticCurveTo(0.3, -0.36, 0.24, 0);
      c.closePath();
    });
  } else {
    pen.limb(fur, [[-0.42, -0.5], [-0.6, -0.66], [-0.62, -0.84]], [0.05, 0.045, 0.025]);
    for (const [x, to] of [[-0.34, -0.46], [0.24, 0.36]]) pen.limb(deep(look, fur, 0.22), [[x, -0.36], [to, 0]], [0.08, 0.05]);
    pen.blob(fur, [[-0.46, -0.56], [0, -0.56], [0.36, -0.66], [0.4, -0.36], [0.02, -0.28], [-0.42, -0.28]]);
    for (const [x, to] of [[-0.32, -0.24], [0.28, 0.18]]) pen.limb(fur, [[x, -0.38], [to, 0]], [0.085, 0.05]);
  }
  const [hx, hy] = sits ? [0.14, -0.86] : [0.46, -0.82];
  pen.line(collar, 0.07, [hx - 0.16, hy + 0.18], [hx + 0.06, hy + 0.2]);
  pen.blob(fur, [[hx - 0.2, hy - 0.12], [hx, hy - 0.22], [hx + 0.16, hy - 0.1], [hx + 0.42, hy - 0.02], [hx + 0.42, hy + 0.1], [hx + 0.1, hy + 0.18], [hx - 0.18, hy + 0.12]]);
  pen.ball(dark, hx + 0.42, hy, 0.05, 0.04, 0, 0);
  pen.disc(dark, hx + 0.1, hy - 0.06, 0.028, 0.036);
  pen.limb(deep(look, fur, 0.4), [[hx - 0.1, hy - 0.14], [hx - 0.2, hy + 0.04], [hx - 0.16, hy + 0.2]], [0.05, 0.075, 0.05]);
}

function drawCow(pen: Pen, hide: string, patch: string, nose: string) {
  const { look } = pen;
  const horn = light(look, patch, 0.6);
  for (const x of [-0.34, 0.24]) pen.limb(deep(look, hide, 0.24), [[x, -0.32], [x - 0.02, 0]], [0.07, 0.05]);
  pen.curve(deep(look, hide, 0.4), 0.03, [[-0.5, -0.62], [-0.6, -0.5], [-0.58, -0.3]]);
  pen.ball(patch, -0.58, -0.26, 0.04, 0.07);
  const body: readonly Dot[] = [[-0.52, -0.66], [-0.2, -0.7], [0.2, -0.7], [0.44, -0.72], [0.46, -0.36], [0.2, -0.24], [-0.24, -0.22], [-0.5, -0.32]];
  pen.ball(nose, -0.22, -0.22, 0.1, 0.07);
  pen.blob(hide, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.disc(patch, -0.26, -0.62, 0.17, 0.14, 0.3);
    pen.disc(patch, 0.12, -0.4, 0.15, 0.12, -0.4);
    pen.disc(patch, 0.36, -0.74, 0.14, 0.12);
  });
  for (const x of [-0.42, 0.34]) pen.limb(hide, [[x, -0.34], [x, 0]], [0.08, 0.052]);
  pen.at(0.56, -0.78, 1, (h) => {
    for (const side of [-1, 1]) h.curve(horn, 0.05, [[side * 0.09, -0.12], [side * 0.18, -0.2], [side * 0.15, -0.3]]);
    for (const side of [-1, 1]) h.limb(patch, [[side * 0.1, -0.08], [side * 0.26, -0.06]], [0.045, 0.03]);
    h.blob(hide, [[-0.14, -0.14], [0, -0.18], [0.14, -0.14], [0.14, 0.1], [0.12, 0.2], [-0.12, 0.2], [-0.14, 0.1]]);
    h.ball(nose, 0, 0.16, 0.15, 0.1);
    for (const side of [-1, 1]) {
      h.disc(look.ink, side * 0.07, -0.02, 0.024, 0.034);
      h.disc(deep(look, nose, 0.5), side * 0.06, 0.16, 0.02, 0.026);
    }
  });
}

// ── Animals that stand and work like people ─────────

type Beast = 'bear' | 'pig' | 'mouse' | 'cat' | 'dog' | 'rabbit' | 'hippo' | 'elephant' | 'fox' | 'frog';

/** The head of an animal with a radius of one. `way` turns the snout: -1 left, 0 to us, 1 right. */
function beastHead(pen: Pen, kind: Beast, fur: string, muzzle: string, way = 1, mood: Mood = 'smile') {
  const { look } = pen;
  const dark = deep(look, fur, 0.3);
  const inner = lerpColor(muzzle, near(look, 8, 0.55), look.single ? 0 : 0.35);
  const eye = distinct(fur, [look.ink, look.pale], 55);
  const dx = way * 0.26;
  if (kind === 'bear') for (const s of [-1, 1]) {
    pen.ball(fur, s * 0.72 - dx * 0.4, -0.74, 0.36);
    pen.disc(inner, s * 0.72 - dx * 0.4, -0.72, 0.19);
  }
  if (kind === 'mouse') for (const s of [-1, 1]) {
    pen.ball(fur, s * 0.84 - dx, -0.8, 0.62);
    pen.disc(inner, s * 0.84 - dx, -0.78, 0.4);
  }
  if (kind === 'cat' || kind === 'fox') for (const s of [-1, 1]) {
    pen.poly(fur, [[s * 0.98 - dx * 0.4, -0.2], [s * 0.86 - dx * 0.4, -1.42], [s * 0.14 - dx * 0.4, -0.78]]);
    pen.facet(kind === 'fox' ? look.ink : inner, [s * 0.82 - dx * 0.4, -0.6], [s * 0.8 - dx * 0.4, -1.18], [s * 0.4 - dx * 0.4, -0.82]);
  }
  if (kind === 'rabbit') for (const s of [-1, 1]) {
    pen.limb(fur, [[s * 0.4 - dx, -0.7], [s * 0.52 - dx * 2, -1.5], [s * 0.7 - dx * 3, -2.1]], [0.25, 0.3, 0.14]);
    pen.limb(inner, [[s * 0.42 - dx, -0.9], [s * 0.52 - dx * 2, -1.5], [s * 0.66 - dx * 3, -1.95]], [0.1, 0.15, 0.06], 0);
  }
  if (kind === 'hippo') for (const s of [-1, 1]) pen.ball(fur, s * 0.6 - dx * 0.5, -0.86, 0.22);
  if (kind === 'elephant') for (const s of [-1, 1]) {
    pen.blob(fur, [[s * 0.6 - dx, -0.7], [s * 1.5 - dx, -0.98], [s * 1.9 - dx, -0.2], [s * 1.5 - dx, 0.7], [s * 0.7 - dx, 0.46]]);
    pen.blob(inner, [[s * 0.8 - dx, -0.46], [s * 1.36 - dx, -0.66], [s * 1.62 - dx, -0.16], [s * 1.34 - dx, 0.42], [s * 0.86 - dx, 0.26]], 0);
  }
  if (kind === 'frog') for (const s of [-1, 1]) pen.ball(fur, s * 0.5 + dx * 0.6, -0.74, 0.36);
  if (kind === 'hippo') {
    pen.ball(fur, 0, -0.16, 0.86, 0.82);
    pen.ball(light(look, fur, 0.14), dx * 1.3, 0.44, 1.02, 0.6);
    for (const s of [-1, 1]) pen.disc(dark, dx * 1.3 + s * 0.4, 0.2, 0.11, 0.08);
    pen.curve(dark, 0.09, [[dx * 1.3 - 0.6, 0.62], [dx * 1.3, 0.78], [dx * 1.3 + 0.6, 0.62]]);
  } else if (kind === 'fox') {
    pen.blob(fur, [[0, -0.9], [0.86, -0.5], [0.98, 0.1], [0.4 + dx, 0.8], [dx * 1.6, 1.04], [-0.4 + dx, 0.8], [-0.98, 0.1], [-0.86, -0.5]]);
    for (const s of [-1, 1]) pen.blob(muzzle, [[s * 0.92, 0.12], [s * 0.4 + dx, 0.24], [dx * 1.4, 0.9], [s * 0.42 + dx, 0.76]], 0);
  } else pen.ball(fur, 0, 0, 1, kind === 'frog' ? 0.84 : 0.94);
  if (kind === 'dog') for (const s of [-1, 1]) pen.limb(dark, [[s * 0.76 - dx * 0.5, -0.66], [s * 1.16 - dx * 0.5, -0.2], [s * 1.08 - dx * 0.5, 0.5]], [0.16, 0.27, 0.2]);
  if (kind === 'pig') for (const s of [-1, 1]) pen.poly(dark, [[s * 0.86 - dx * 0.4, -0.5], [s * 0.96 - dx * 0.4, -1.24], [s * 0.2 - dx * 0.4, -0.84]]);
  if (kind === 'elephant') {
    pen.limb(fur, [[dx, 0.24], [dx * 1.5, 0.95], [dx * 2.6 + 0.1, 1.42], [dx * 4 + 0.3, 1.2]], [0.36, 0.27, 0.2, 0.17]);
    for (const y of [0.62, 0.9]) pen.line(dark, 0.07, [dx * 1.3 - 0.18, y], [dx * 1.3 + 0.2, y]);
  }
  if (kind === 'bear' || kind === 'dog' || kind === 'mouse') {
    pen.ball(muzzle, dx, 0.4, 0.5, 0.4, 0, kind === 'mouse' ? 0 : undefined);
    pen.ball(kind === 'mouse' ? inner : look.ink, dx * 1.2, 0.2, 0.19, 0.14, 0, 0);
  }
  if (kind === 'cat' || kind === 'rabbit') {
    pen.disc(muzzle, dx, 0.42, 0.44, 0.32);
    pen.facet(inner, [dx * 1.1 - 0.14, 0.18], [dx * 1.1 + 0.14, 0.18], [dx * 1.1, 0.34]);
    for (const s of [-1, 1]) for (const y of [0.3, 0.48]) pen.line(eye, 0.045, [dx + s * 0.56, y], [dx + s * 1.16, y + (y - 0.38) * 0.7]);
  }
  if (kind === 'fox') pen.ball(look.ink, dx * 1.6, 0.94, 0.17, 0.13, 0, 0);
  if (kind === 'pig') {
    pen.ball(muzzle, dx * 1.2, 0.24, 0.42, 0.32);
    for (const s of [-1, 1]) pen.disc(deep(look, muzzle, 0.5), dx * 1.2 + s * 0.15, 0.24, 0.08, 0.12);
  }
  const eyes = kind === 'frog' ? [0.5, -0.74, dx * 0.7] : kind === 'hippo' ? [0.36, -0.42, dx * 0.6] : [0.4, kind === 'pig' ? -0.2 : -0.1, dx * 0.8];
  for (const s of [-1, 1]) {
    const [x, y] = [s * eyes[0] + eyes[2], eyes[1]];
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(eye, 0.11, x, mood === 'sleep' ? y - 0.05 : y + 0.06, 0.15, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(eye, x, y, 0.105, 0.14);
  }
  const low = { bear: 0.46, dog: 0.46, mouse: 0.46, cat: 0.42, rabbit: 0.42, pig: 0.64, frog: 0.14, hippo: 9, elephant: 9, fox: 9 }[kind];
  if (low < 9) {
    const line = kind === 'frog' || kind === 'pig' ? eye : distinct(muzzle, [look.ink, look.pale], 55);
    if (mood === 'laugh' || mood === 'open') pen.disc(line, dx, low + 0.1, 0.16, mood === 'open' ? 0.18 : 0.12);
    else pen.arc(line, 0.08, dx, low - 0.12, kind === 'frog' ? 0.5 : 0.24, 0.18 * Math.PI, 0.82 * Math.PI);
  }
}

/** From one planet to the next, and from row to row */
const PLACE = 7;
const ROW = 3.45;
/** How flat a ring looks */
const FLAT = 0.3;
/** The lanes of a ring: inner and outer edge */
const LANES: readonly Dot[] = [[1.42, 1.64], [1.73, 2.2], [2.28, 2.8], [2.88, 2.97]];

interface Show {
  look: Look;
  colors: readonly string[];
  sky: string;
  gold: string;
  red: string;
  steel: string;
  coal: string;
  brown: string;
  glass: string;
}

// ── Vehicles, about 1.4 units long, on y = 0 and on their way to the right ─────────

type Vehicle = (pen: Pen, show: Show, wear: Wear, tone: string, second: string, k: number) => void;

const bubble = ({ look }: Show) => (head: Pen) => {
  head.form(withAlpha(look.pale, 0.2), (c) => c.arc(0.06, -0.12, 1.62, 0, TAU), 0.12, look.pale);
  head.arc(look.pale, 0.16, 0.06, -0.12, 1.28, -2.5, -1.8);
};

function wheel(pen: Pen, show: Show, x: number, y: number, r: number) {
  pen.ball(show.coal, x, y, r);
  pen.disc(show.steel, x, y, r * 0.52);
  pen.disc(show.coal, x, y, r * 0.18);
}

function flames(pen: Pen, show: Show, x: number, y: number, size: number, k: number) {
  pen.at(x, y, size, (p) => {
    p.blob(show.red, [[0, -0.2], [-0.4, -0.3], [-0.62, -0.1 + (k % 3) * 0.03], [-0.86, 0.02], [-0.6, 0.1], [-0.4, 0.26], [0, 0.2]]);
    p.blob(show.gold, [[0, -0.12], [-0.3, -0.16], [-0.56, 0.01], [-0.3, 0.14], [0, 0.12]], 0);
  });
}

/** Sits in or on something with both hands at the wheel */
function driver(pen: Pen, show: Show, wear: Wear, x: number, y: number, size = 1.12, mood: Mood = 'smile', lean = 0.06) {
  pen.at(x, y, size, (p) => drawPerson(p, wear, { hip: [0, 0], neck: [lean, -0.32], hands: [[0.24, -0.17], [0.27, -0.14]], feet: [[0.26, 0.12], [0.3, 0.14]], mood }, { back: scarfOf(show, wear), head: bubble(show) }));
}

const scarfOf = ({ look }: Show, wear: Wear) => (p: Pen) => {
  p.limb(wear.hatColor, [[0, 0], [-0.2, -0.05], [-0.36, 0.03], [-0.5, -0.03]], [0.035, 0.04, 0.045, 0.05]);
  p.line(light(look, wear.hatColor, 0.5), 0.02, [-0.42, -0.04], [-0.43, 0.05]);
};

const VEHICLES: readonly Vehicle[] = [
  (pen, show, wear, tone, second, k) => { // A wooden box with a nose
    const { brown, look } = show;
    flames(pen, show, -0.66, -0.36, 0.72, k);
    driver(pen, show, wear, -0.1, -0.5);
    pen.poly(second, [[-0.66, -0.52], [-0.9, -0.86], [-0.52, -0.6]]);
    pen.box(light(look, brown, 0.22), -0.68, -0.58, 1.06, 0.4, 0.04);
    for (const y of [-0.45, -0.31]) pen.line(deep(look, brown, 0.1), 0.025, [-0.62, y], [0.3, y]);
    pen.form(tone, (c) => {
      c.moveTo(0.36, -0.64);
      c.quadraticCurveTo(0.84, -0.6, 0.98, -0.34);
      c.quadraticCurveTo(0.84, -0.14, 0.36, -0.12);
      c.closePath();
    });
    pen.disc(look.pale, 0.54, -0.4, 0.08);
    for (const x of [-0.42, 0.44]) wheel(pen, show, x, -0.13, 0.16);
  },
  (pen, show, wear, tone, second) => { // The scooter
    pen.at(-0.1, -0.16, 1.24, (p) => drawPerson(p, wear, { hip: [-0.1, -0.42], neck: [0.08, -0.7], hands: [[0.34, -0.55], [0.37, -0.53]], feet: [[-0.46, -0.1], [0.02, 0]], mood: 'open', point: false }, { back: scarfOf(show, wear), head: bubble(show) }));
    pen.line(show.steel, 0.07, [0.54, -0.14], [0.36, -0.86]);
    pen.line(show.coal, 0.075, [0.28, -0.86], [0.44, -0.88]);
    pen.box(tone, -0.5, -0.21, 1.0, 0.1, 0.05);
    pen.poly(second, [[0.4, -0.5], [0.52, -0.5], [0.66, -0.26], [0.48, -0.22]]);
    for (const x of [-0.5, 0.56]) wheel(pen, show, x, -0.11, 0.13);
  },
  (pen, show, _wear, tone, second) => { // A snail with a helmet
    const { look, gold } = show;
    const body = look.single ? lerpColor(look.ink, look.pale, 0.72) : lerpColor(near(look, 40, 0.72), look.pale, 0.3);
    pen.at(-0.1, 0, 1.62, (p) => {
      p.limb(body, [[-0.6, -0.05], [-0.1, -0.09], [0.34, -0.1], [0.52, -0.4]], [0.03, 0.09, 0.1, 0.12]);
      p.ball(tone, -0.1, -0.4, 0.36, 0.34);
      p.stroke(distinct(tone, [second, look.pale], 90), 0.07, (c) => {
        for (let i = 0; i <= 30; i++) c.lineTo(-0.1 + Math.cos(i * 0.42) * 0.28 * (1 - i / 32), -0.4 + Math.sin(i * 0.42) * 0.27 * (1 - i / 32));
      });
      for (const x of [0.5, 0.62]) p.curve(body, 0.035, [[0.52, -0.46], [x, -0.64], [x + (x - 0.52) * 0.8, -0.76]]);
      for (const x of [0.49, 0.69]) p.ball(look.pale, x, -0.77, 0.05, undefined, 0, 0.018);
      for (const x of [0.5, 0.7]) p.disc(look.ink, x, -0.77, 0.022);
      p.form(gold, (c) => {
        c.moveTo(0.36, -0.42);
        c.bezierCurveTo(0.34, -0.66, 0.68, -0.68, 0.68, -0.44);
        c.closePath();
      });
      p.line(look.pale, 0.03, [0.42, -0.42], [0.64, -0.44]);
      p.disc(look.ink, 0.58, -0.35, 0.022);
      p.arc(look.ink, 0.02, 0.6, -0.31, 0.05, 0.3, 1.7);
    });
  },
  (pen, show, wear, tone, second) => { // The tram has taken a wrong turn
    const { look, steel, coal, glass, gold } = show;
    const body = distinct(tone, [gold, second], 0);
    pen.line(steel, 0.04, [-0.3, -1.16], [0.0, -1.42], [-0.26, -1.62]);
    pen.line(coal, 0.05, [-0.46, -1.62], [0.0, -1.62]);
    pen.box(steel, -0.5, -1.22, 0.76, 0.12, 0.04);
    pen.box(body, -1.0, -1.14, 2.0, 0.96, [0.16, 0.2, 0.06, 0.06]);
    pen.flat(look.pale, -0.97, -0.62, 1.94, 0.12);
    const heads = [wear, { ...wear, skin: wear.hatColor === look.pale ? wear.skin : look.skins[1], hair: look.hairs[0], style: 2 }, { ...wear, skin: look.skins[2], hair: look.hairs[wrap(3, look.hairs.length)], style: 4 }];
    for (const [i, x] of [-0.74, -0.2, 0.34].entries()) {
      const win = (c: Ctx) => c.roundRect(x - 0.2, -1.02, 0.42, 0.36, 0.05);
      pen.form(glass, win);
      pen.clip(win, () => pen.at(x + 0.02, -0.76, 0.135, (h) => drawHead(h, { ...heads[i], hat: i === 2 ? 'cap' : 'none' }, i === 1 ? 0 : 1, i === 1 ? 'open' : 'puff')));
    }
    pen.box(glass, 0.68, -1.02, 0.24, 0.42, 0.05);
    pen.ball(gold, 0.92, -0.36, 0.09);
    for (const x of [-0.56, 0.5]) wheel(pen, show, x, -0.13, 0.15);
    pen.box(coal, -0.24, -0.24, 0.5, 0.1, 0.03);
  },
  (pen, show, _wear, tone, second) => { // A saucer
    const { look, glass, gold } = show;
    pen.disc(withAlpha(gold, 0.4), 0, -0.06, 0.6, 0.08);
    const green = look.single ? lerpColor(look.ink, look.pale, 0.62) : near(look, 130, 0.62);
    pen.limb(green, [[0.1, -0.62], [0.4, -0.96], [0.44, -1.16]], [0.05, 0.04, 0.05]);
    pen.at(0, -0.88, 0.25, (h) => {
      for (const s of [-1, 1]) {
        h.curve(green, 0.12, [[s * 0.3, -0.7], [s * 0.5, -1.3], [s * 0.8, -1.5]]);
        h.ball(gold, s * 0.82, -1.54, 0.18);
      }
      beastHead(h, 'frog', green, light(look, green, 0.5), 0.5, 'laugh');
    }, 0, false, 0.1);
    pen.form(withAlpha(look.pale, 0.24), (c) => {
      c.arc(0, -0.66, 0.5, Math.PI, TAU);
      c.closePath();
    }, 0.03, look.pale);
    pen.ball(deep(look, tone, 0.24), 0, -0.36, 0.5, 0.2);
    pen.ball(tone, 0, -0.52, 0.96, 0.2);
    pen.ball(light(look, tone, 0.3), 0, -0.62, 0.56, 0.1);
    for (const [i, x] of [-0.7, -0.36, 0, 0.36, 0.7].entries()) pen.ball(i % 2 ? second : glass, x, -0.48 + 0.05 * (1 - Math.abs(x)), 0.07);
  },
  (pen, show, _wear, tone, second) => { // The dog has the best board
    const { look } = show;
    const fur = look.single ? lerpColor(look.ink, look.pale, 0.66) : lerpColor(near(look, 26, 0.56), look.pale, 0.12);
    pen.limb(tone, [[-0.66, -0.3], [-0.5, -0.24], [0.5, -0.24], [0.7, -0.32]], [0.05, 0.055, 0.055, 0.045]);
    for (const x of [-0.42, 0.42]) wheel(pen, show, x, -0.1, 0.12);
    pen.at(-0.06, -0.28, 1.16, (p) => {
      drawDog(p, fur, look.ink, second, false);
      p.limb(second, [[0.4, -0.6], [0.14, -0.86], [-0.1, -0.82], [-0.3, -0.94]], [0.05, 0.05, 0.055, 0.06]);
      p.form(withAlpha(look.pale, 0.2), (c) => c.arc(0.56, -0.82, 0.42, 0, TAU), 0.03, look.pale);
      p.arc(look.pale, 0.035, 0.56, -0.82, 0.34, -2.5, -1.8);
    });
  },
  (pen, show, wear, tone, second) => { // Grandmother's tricycle
    const { look, steel, brown, gold } = show;
    const granny: Wear = { ...wear, hair: lerpColor(look.ink, look.pale, 0.78), style: 2, specs: distinct(wear.skin, [look.ink, look.pale], 90), legs: 'skirt', child: false, hat: 'none' };
    pen.line(steel, 0.07, [-0.6, -0.26], [-0.12, -0.62], [0.42, -0.72]);
    wheel(pen, show, -0.62, -0.2, 0.2);
    pen.at(-0.18, -0.68, 1.12, (p) => drawPerson(p, granny, { hip: [0, 0], neck: [0.1, -0.31], hands: [[0.44, -0.18], [0.47, -0.16]], feet: [[0.34, 0.22], [0.52, 0.4]], legs: [-1, -1], mood: 'laugh' }, { back: scarfOf(show, granny), head: bubble(show) }));
    pen.box(tone, -0.36, -0.7, 0.34, 0.1, 0.04);
    pen.ball(show.coal, 0.46, -0.36, 0.36);
    pen.ball(light(look, second, 0.2), 0.46, -0.36, 0.27);
    for (let i = 0; i < 6; i++) pen.line(steel, 0.028, [0.46, -0.36], polar(0.26, i * TAU / 6, 0.46, -0.36));
    pen.line(steel, 0.06, [0.46, -0.36], [0.4, -0.94], [0.24, -0.98]);
    pen.disc(gold, 0.46, -0.36, 0.06);
    // Cat in the basket
    pen.at(0.72, -0.84, 0.42, (p) => {
      p.at(0, 0, 0.5, (h) => beastHead(h, 'cat', lerpColor(look.ink, look.pale, 0.4), look.pale, 1, 'open'), 0, false, 0.08);
    });
    pen.poly(light(look, brown, 0.35), [[0.5, -0.76], [0.98, -0.76], [0.9, -0.5], [0.58, -0.5]]);
    pen.line(brown, 0.03, [0.54, -0.64], [0.94, -0.64]);
  },
  (pen, show, _wear, tone, second) => { // A mouse in a roller skate
    const { look, steel, gold } = show;
    pen.at(-0.2, -1.12, 0.26, (h) => {
      beastHead(h, 'mouse', lerpColor(look.ink, look.pale, 0.56), look.pale, 1, 'laugh');
      h.form(withAlpha(look.pale, 0.18), (c) => c.arc(-0.1, -0.2, 1.72, 0, TAU), 0.11, look.pale);
    }, 0, false, 0.1);
    pen.form(tone, (c) => {
      c.moveTo(-0.62, -0.28);
      c.lineTo(-0.6, -1.0);
      c.quadraticCurveTo(-0.3, -0.9, 0.04, -1.0);
      c.quadraticCurveTo(0.08, -0.7, 0.4, -0.66);
      c.quadraticCurveTo(0.82, -0.62, 0.8, -0.28);
      c.closePath();
    });
    pen.stroke(distinct(tone, [look.pale, second], 90), 0.07, (c) => {
      c.moveTo(-0.58, -0.92);
      c.quadraticCurveTo(-0.3, -0.82, 0.02, -0.92);
    });
    for (const [x, y] of [[0.0, -0.82], [0.1, -0.7], [0.24, -0.62]]) pen.line(look.pale, 0.05, [x - 0.12, y + 0.02], [x + 0.06, y + 0.06]);
    pen.box(steel, -0.68, -0.3, 1.5, 0.09, 0.03);
    for (const x of [-0.5, -0.22, 0.34, 0.62]) wheel(pen, show, x, -0.12, 0.13);
    pen.ball(gold, 0.84, -0.32, 0.09);
  },
  (pen, show, _wear, tone, second) => { // The cow has wheels
    const { look, gold } = show;
    const hide = lerpColor(look.pale, look.ink, look.night ? 0.05 : 0.02);
    pen.at(-0.04, -0.16, 1.3, (p) => {
      drawCow(p, hide, lerpColor(look.ink, look.pale, 0.24), look.single ? lerpColor(look.ink, look.pale, 0.66) : lerpColor(near(look, 350, 0.66), look.pale, 0.35));
      p.limb(second, [[0.42, -0.6], [0.1, -0.82], [-0.2, -0.76], [-0.42, -0.9]], [0.05, 0.05, 0.06, 0.06]);
      p.ball(gold, 0.42, -0.5, 0.07);
    });
    for (const x of [-0.5, 0.3, 0.42, -0.6]) {
      pen.box(tone, x - 0.12, -0.22, 0.24, 0.08, 0.03);
      for (const d of [-0.07, 0.07]) wheel(pen, show, x + d, -0.07, 0.07);
    }
  },
  (pen, show, wear, tone, second, k) => { // One has not woken up yet
    const { look, brown } = show;
    flames(pen, show, -0.84, -0.36, 0.66, k);
    for (const x of [-0.8, 0.74]) pen.box(brown, x, x < 0 ? -0.92 : -0.66, 0.1, x < 0 ? 0.8 : 0.54, 0.04);
    pen.ball(look.pale, -0.5, -0.6, 0.24, 0.12);
    pen.at(-0.44, -0.72, 0.15, (h) => {
      drawHead(h, { ...wear, hat: 'none', style: 0 }, 0, 'sleep');
      h.poly(second, [[-1, -0.5], [0.2, -1.1], [1, -0.46], [-1.6, -1.8]]);
      h.ball(look.pale, -1.6, -1.8, 0.3);
    }, -0.4, false, 0.12);
    const quilt = (c: Ctx) => {
      c.moveTo(-0.3, -0.62);
      c.bezierCurveTo(-0.1, -0.86, 0.5, -0.74, 0.76, -0.56);
      c.lineTo(0.76, -0.26);
      c.lineTo(-0.36, -0.26);
      c.closePath();
    };
    pen.form(tone, quilt);
    pen.clip(quilt, () => {
      for (let i = 0; i < 5; i++) for (let j = 0; j < 3; j++) if ((i + j) % 2) pen.flat(distinct(tone, [second, look.pale], 80), -0.4 + i * 0.24, -0.84 + j * 0.2, 0.24, 0.2);
    });
    pen.box(light(look, brown, 0.25), -0.76, -0.3, 1.56, 0.12, 0.03);
    for (const x of [-0.6, 0.6]) wheel(pen, show, x, -0.1, 0.12);
  },
  (pen, show, wear, tone, second, k) => { // Astride a coloured pencil
    const { look } = show;
    const rider: Wear = { ...wear, child: true, legs: 'trousers' };
    flames(pen, show, -0.88, -0.42, 0.6, k);
    pen.at(-0.14, -0.5, 1.2, (p) => drawPerson(p, rider, { hip: [0, -0.04], neck: [0.06, -0.32], hands: [[-0.26, -0.5], [0.24, -0.12]], feet: [[0.1, 0.2], [0.14, 0.24]], legs: [-1, -1], arms: [1, 1], mood: 'laugh' }, { back: scarfOf(show, rider), head: bubble(show) }));
    pen.box(second, -0.9, -0.56, 0.18, 0.28, 0.05);
    pen.box(tone, -0.74, -0.56, 1.2, 0.28, 0.02);
    pen.flat(light(look, tone, 0.4), -0.72, -0.5, 1.16, 0.07);
    pen.poly(look.single ? look.pale : lerpColor(near(look, 40, 0.8), look.pale, 0.4), [[0.46, -0.56], [0.96, -0.42], [0.46, -0.28]]);
    pen.poly(tone, [[0.76, -0.476], [0.96, -0.42], [0.76, -0.364]]);
    pen.at(-0.14, -0.5, 1.2, (p) => {
      p.limb(rider.low, [[0.02, -0.02], [0.18, 0.06], [0.1, 0.22]], [0.056, 0.048, 0.036]);
      p.limb(rider.shoe, [[0.1, 0.25], [0.2, 0.27]], [0.036, 0.03]);
    });
    for (const x of [-0.46, 0.3]) pen.line(show.steel, 0.05, [x, -0.28], [x, -0.12]);
    for (const x of [-0.46, 0.3]) wheel(pen, show, x, -0.1, 0.12);
  },
];

// ── Planets, moons and spectators ─────────

type Skin = (pen: Pen, show: Show, tone: string, second: string, k: number) => void;

/** Painted inside a circle with a radius of one */
const PLANETS: readonly Skin[] = [
  (pen, { look }, tone, second, k) => { // Bands with a storm
    for (let i = 0; i < 6; i++) pen.form(i % 2 ? light(look, tone, 0.42) : i === 2 ? second : deep(look, tone, 0.16), (c) => {
      const y = -1 + i * 0.36;
      c.moveTo(-1.1, y);
      for (let j = 0; j <= 14; j++) c.lineTo(-1.1 + j * 0.16, y + 0.05 * Math.sin(j * 1.2 + i * 2 + k));
      for (let j = 14; j >= 0; j--) c.lineTo(-1.1 + j * 0.16, y + 0.2 + 0.05 * Math.sin(j * 1.2 + i * 2 + k + 1));
      c.closePath();
    }, 0);
    pen.disc(light(look, second, 0.4), 0.3, -0.34, 0.3, 0.17);
    pen.stroke(deep(look, second, 0.3), 0.05, (c) => c.ellipse(0.3, -0.34, 0.18, 0.09, 0, 0, 5));
  },
  (pen, { look }, tone, _second, k) => { // Craters
    for (const [x, y, r] of [[-0.45, -0.5, 0.26], [0.3, -0.62, 0.16], [0.5, -0.1, 0.24], [-0.12, -0.12, 0.17], [-0.66, 0.1, 0.18], [0.1, 0.4, 0.28], [-0.4, 0.62, 0.2], [0.62, 0.5, 0.16]]) {
      pen.disc(deep(look, tone, 0.24), x, y, r, r * 0.86);
      pen.disc(light(look, tone, k % 2 ? 0.2 : 0.3), x + 0.04, y + 0.05, r * 0.74, r * 0.6);
    }
  },
  (pen, { look }, tone, second, k) => { // Marble
    for (let i = 0; i < 7; i++) pen.curve([light(look, tone, 0.5), second, deep(look, tone, 0.2)][i % 3], 0.13, Array.from({ length: 6 }, (_, j): Dot => [-1.2 + j * 0.48, -1.1 + i * 0.32 + j * 0.1 + 0.16 * Math.sin(j * 1.7 + i * 0.6 + k)]));
  },
  (pen, { look }, tone, second, k) => { // Land and sea with small woods
    for (const [x, y, r] of [[-0.5, -0.4, 0.44], [0.46, -0.1, 0.4], [-0.2, 0.6, 0.36], [0.4, -0.86, 0.22]]) {
      pen.blob(second, Array.from({ length: 8 }, (_, i): Dot => polar(r * (0.8 + 0.26 * Math.sin(i * 2.4 + k + x * 5)), i * TAU / 8, x, y)), 0.03);
      for (let i = 0; i < 4; i++) pen.disc(deep(look, second, 0.3), ...polar(r * 0.44, i * 1.7 + k, x, y), 0.07);
    }
    for (const [x, y] of [[0, -0.5], [-0.7, 0.2], [0.3, 0.4]]) pen.arc(light(look, tone, 0.55), 0.05, x, y, 0.13, 3.5, 5.9);
  },
  (pen, { look }, tone, second) => { // Slices like a ball for the beach
    for (let i = 0; i < 4; i++) pen.form([look.pale, second, look.pale, second][i], (c) => {
      const [a, b] = [-0.94 + i * 0.5, -0.7 + i * 0.5];
      c.moveTo(0, -1.02);
      c.bezierCurveTo(a * 1.34, -0.6, a * 1.34, 0.6, 0, 1.02);
      c.bezierCurveTo(b * 1.34, 0.6, b * 1.34, -0.6, 0, -1.02);
    }, 0);
    pen.ball(tone, 0, -0.96, 0.24, 0.12, 0, 0.03);
  },
  (pen, { look, red }, tone, second) => { // Asleep since the first lap
    pen.disc(light(look, tone, 0.24), 0, -0.1, 0.8, 0.72);
    const eye = distinct(tone, [look.ink, look.pale], 90);
    for (const s of [-1, 1]) {
      pen.arc(eye, 0.055, s * 0.34, -0.42, 0.16, 0.2, Math.PI - 0.2);
      pen.disc(look.single ? second : withAlpha(red, 0.5), s * 0.58, -0.18, 0.15, 0.1);
    }
    pen.disc(eye, 0, -0.1, 0.08, 0.1);
    for (const [x, y] of [[-0.6, -0.72], [0.7, -0.66], [0.1, -0.86]]) pen.disc(second, x, y, 0.09, 0.06);
  },
];

function ringPart(c: Ctx, r0: number, r1: number, from: number, to: number, edge = 0) {
  c.ellipse(0, 0, r1, r1 * FLAT + edge, 0, from, to);
  c.ellipse(0, 0, r0, r0 * FLAT, 0, to, from, true);
  c.closePath();
}

/** One half of all lanes; the front has an edge */
function drawRing(pen: Pen, { look }: Show, tones: readonly string[], front: boolean, checks: number) {
  const [from, to] = front ? [0, Math.PI] : [Math.PI, TAU];
  LANES.forEach(([r0, r1], i) => {
    const tone = tones[i];
    const rim = (r: number, more = 0) => pen.stroke(deep(look, tone, 0.72), 0.02, (c) => c.ellipse(0, 0, r, r * FLAT + more, 0, from, to));
    if (front) {
      pen.form(deep(look, tone, 0.45), (c) => ringPart(c, r0, r1, from, to, 0.1), 0);
      rim(r1, 0.1);
    }
    pen.form(front ? tone : deep(look, tone, look.night ? 0.3 : 0.14), (c) => ringPart(c, r0, r1, from, to), 0);
    for (const r of [r0, r1]) rim(r);
    if (r1 - r0 > 0.15) for (const t of i === 0 ? [0.5] : [0.14, 0.5, 0.86]) pen.stroke(t === 0.5 ? light(look, tone, 0.4) : deep(look, tone, 0.2), t === 0.5 ? 0.03 : 0.022, (c) => c.ellipse(0, 0, mix(r0, r1, t), mix(r0, r1, t) * FLAT, 0, from + 0.02, to - 0.02));
  });
  // The line where a lap begins
  if (front) for (const [r0, r1] of [LANES[1], LANES[2]]) for (let i = 0; i < 2; i++) for (let j = 0; j < 4; j++) {
    const [a, d] = [checks + i * 0.055, (r1 - r0) / 4];
    const at = (r: number, angle: number): Dot => [Math.cos(angle) * r, Math.sin(angle) * r * FLAT];
    pen.facet((i + j) % 2 ? look.pale : look.ink, at(r0 + j * d, a), at(r0 + (j + 1) * d, a), at(r0 + (j + 1) * d, a + 0.055), at(r0 + j * d, a + 0.055));
  }
}

/** Bends with the ring and gets thin at its end */
function drawTrail(pen: Pen, color: string, r: number, from: number, to: number, width: number) {
  const n = 16;
  const side = (s: number) => Array.from({ length: n + 1 }, (_, i): Dot => {
    const a = mix(from, to, i / n);
    const own = r + s * width * (1 - i / n) ** 0.8;
    return [Math.cos(a) * own, Math.sin(a) * own * FLAT];
  });
  pen.poly(color, [...side(1), ...side(-1).reverse()], 0);
}

function star(pen: Pen, color: string, x: number, y: number, r: number) {
  pen.poly(color, Array.from({ length: 8 }, (_, i): Dot => polar(i % 2 ? r * 0.36 : r, i * TAU / 8, x, y)), 0);
}

/** Has a tail, a face and a pennant */
function drawComet(pen: Pen, show: Show, tone: string, second: string, k: number) {
  const { look } = show;
  for (const [i, y] of [-0.2, 0.02, 0.22].entries()) pen.limb([light(look, tone, 0.3), second, light(look, tone, 0.6)][i], [[-0.1, y], [-0.7, y * 1.5 - 0.06], [-1.3 - (i % 2) * 0.24, y * 2.4 - 0.2]], [0.14, 0.09, 0.015]);
  pen.limb(tone, [[0.24, 0.14], [0.5, -0.02], [0.56, -0.24]], [0.05, 0.045, 0.05]);
  pen.line(show.brown, 0.04, [0.52, -0.08], [0.66, -0.68]);
  pen.poly(second, [[0.66, -0.68], [0.2, -0.62], [0.62, -0.42]]);
  pen.ball(tone, 0, 0, 0.42, 0.4);
  pen.at(0.06, 0, 0.36, (h) => {
    const eye = distinct(tone, [look.ink, look.pale], 90);
    for (const s of [-1, 1]) h.disc(eye, s * 0.4 + 0.14, -0.16, 0.12, 0.17);
    if (k % 2) h.disc(eye, 0.14, 0.4, 0.2, 0.24);
    else h.arc(eye, 0.12, 0.14, 0.16, 0.36, 0.3, Math.PI - 0.3);
  });
}

/** A pit stop: spare wheels, a roof, and somebody with a can */
function drawPit(pen: Pen, show: Show, wear: Wear, tone: string, second: string) {
  const { look, steel, brown, red } = show;
  const rock = lerpColor(look.ink, look.pale, look.night ? 0.62 : 0.76);
  pen.ball(rock, 0, 0.62, 0.92, 0.82);
  pen.clip((c) => c.ellipse(0, 0.62, 0.92, 0.82, 0, 0, TAU), () => {
    for (const [x, y, r] of [[-0.4, 0.5, 0.18], [0.3, 0.76, 0.24], [-0.16, 1.1, 0.2], [0.62, 0.3, 0.12]]) pen.disc(deep(look, rock, 0.18), x, y, r, r * 0.7);
  });
  pen.line(steel, 0.06, [-0.5, -0.06], [-0.5, -0.94]);
  pen.line(steel, 0.06, [0.5, -0.06], [0.5, -0.94]);
  for (let i = 0; i < 6; i++) pen.form(i % 2 ? look.pale : tone, (c) => {
    c.moveTo(-0.6 + i * 0.2, -1.12);
    c.lineTo(-0.4 + i * 0.2, -1.12);
    c.lineTo(-0.44 + i * 0.24, -0.86);
    c.arc(-0.56 + i * 0.24, -0.86, 0.12, 0, Math.PI);
    c.closePath();
  });
  for (const [x, y] of [[-0.3, 0.0], [-0.3, -0.12], [-0.29, -0.24]]) pen.ball(show.coal, x, y, 0.16, 0.08);
  pen.at(0.16, 0.0, 0.82, (p) => drawPerson(p, { ...wear, legs: 'trousers', top: second, low: second, hat: 'cap' }, { hip: [0, -0.45], neck: [0.02, -0.77], hands: [[0.3, -0.94], [0.36, -0.5]], feet: [[-0.09, 0], [0.09, 0]], arms: [1, -1], mood: 'open' }, {
    held: [null, (h) => {
      h.box(red, 0, -0.02, 0.2, 0.24, 0.03);
      h.line(red, 0.04, [0.18, 0.02], [0.28, -0.08]);
    }],
  }));
  pen.line(brown, 0.04, [0.74, 0.12], [0.8, -0.72]);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) pen.flat((i + j) % 2 ? look.pale : look.ink, 0.8 + i * 0.13, -0.72 + j * 0.13, 0.13, 0.13);
}

/** On the innermost lane somebody has spread a cloth */
function drawPicnic(pen: Pen, show: Show, wear: Wear, tone: string) {
  const { look, brown, red, gold } = show;
  pen.poly(look.pale, [[-0.52, 0.02], [-0.36, -0.14], [0.62, -0.14], [0.52, 0.02]]);
  for (const x of [-0.26, 0.02, 0.3]) pen.facet(tone, [x, 0.02], [x + 0.03, -0.14], [x + 0.15, -0.14], [x + 0.12, 0.02]);
  pen.at(-0.2, -0.08, 0.86, (p) => drawPerson(p, wear, { hip: [0, -0.06], neck: [-0.07, -0.38], hands: [[0.28, -0.3], [0.2, -0.48]], feet: [[0.4, -0.02], [0.46, 0]], legs: [-1, -1], mood: 'shut' }, {
    head: bubble(show),
    held: [null, (h) => h.poly(red, [[-0.02, 0.0], [0.13, -0.08], [0.16, 0.04]], 0.02)],
  }));
  pen.box(light(look, brown, 0.3), 0.26, -0.3, 0.26, 0.19, 0.03);
  pen.stroke(brown, 0.03, (c) => c.arc(0.39, -0.3, 0.11, Math.PI, TAU));
  pen.ball(gold, 0.16, -0.12, 0.06, 0.05);
}

// scheme-mode: semantic — bg for the tint of the sky, foregrounds for planets, rings and racers
export const planetRingRacers: PatternGenerator = {
  name: 'planet-ring-racers',
  displayName: 'Planet Ring Racers',
  description:
    'A race on the rings of giant planets: rockets made of boxes, a scooter, a snail with a helmet, a bed, a cow on wheels and a tram that took a wrong turn. There is a pit stop on a moon, comets cheer, and one rider has a picnic.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ringSize = getParam(options, paramDefs, 'ringSize');
    const race = getParam(options, paramDefs, 'race');
    const planets = getParam(options, paramDefs, 'planets');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.124, 27);
    const [slideX, slideY, firstPlanet, firstTone, firstRacer, hue, flip] = rolls(forkRand(rand), 7);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const starAt = forkPlaces(rand);
    const colors = look.brights;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    if (flip < 0.5) ctx.scale(-1, 1);
    const pen = new Pen(ctx, look, unit, 0.032);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const sky = single ? lerpColor(bg, colors[0], night ? 0.06 : 0.12) : vivid(look, pick([232, 262, 215], hue), night ? 13 : 88, night ? 42 : 60);
    const show: Show = {
      look,
      colors,
      sky,
      gold: near(look, 45, night ? 0.84 : 0.76),
      red: near(look, 6, 0.5),
      steel: lerpColor(ink, pale, 0.68),
      coal: lerpColor(ink, pale, night ? 0.24 : 0.14),
      brown: single ? lerpColor(ink, pale, 0.42) : lerpColor(near(look, 26, 0.44), ink, 0.06),
      glass: single ? lerpColor(ink, pale, 0.84) : lerpColor(near(look, 200, 0.76), pale, 0.4),
    };
    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const cloud = single ? lerpColor(sky, colors[0], 0.1) : night ? lerpColor(sky, vivid(look, pick([262, 300, 232], hue), 34, 40), 0.45) : light(look, sky, 0.45);
    const offX = (slideX - 0.5) * PLACE * 0.6;
    const offY = (slideY - 0.5) * 1.2;

    // Mist and few stars
    for (let j = Math.floor(-halfY / 1.5) - 1; j * 1.5 < halfY + 1.5; j++) for (let i = Math.floor(-halfX / 1.8) - 1; i * 1.8 < halfX + 1.8; i++) {
      const own = rolls(starAt(j, i), 5);
      const [x, y] = [(i + own[0]) * 1.8, (j + own[1]) * 1.5];
      if (own[2] < 0.24) pen.disc(cloud, x, y, 1.3 + own[3], 0.34 + own[4] * 0.2);
    }
    for (let j = Math.floor(-halfY / 1.5) - 1; j * 1.5 < halfY + 1.5; j++) for (let i = Math.floor(-halfX / 1.8) - 1; i * 1.8 < halfX + 1.8; i++) {
      const own = rolls(starAt(j, i, 1), 5);
      const [x, y] = [(i + own[0]) * 1.8, (j + own[1]) * 1.5];
      if (own[2] < 0.42) star(pen, night ? light(look, show.gold, 0.4) : pick(colors, own[4]), x, y, 0.07 + own[3] * 0.09);
      else if (own[2] < 0.8) pen.disc(night ? pale : deep(look, sky, 0.4), x, y, 0.03);
    }

    const n = colors.length;
    const [firstRow, lastRow] = [Math.floor((-halfY - offY - 2.6) / ROW), Math.ceil((halfY - offY + 2.6) / ROW)];
    for (let row = firstRow; row <= lastRow; row++) {
      const shift = offX + wrap(row, 2) * PLACE * 0.5;
      const [from, to] = [Math.floor((-halfX - shift - 3) / PLACE), Math.ceil((halfX - shift + 3) / PLACE)];
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i), 6);
        const k = i * 2 + row * 3 + Math.floor(firstTone * n);
        const [x, y] = [shift + (i + 0.5) * PLACE, offY + row * ROW];
        const [tone, second] = [colors[wrap(k, n)], colors[wrap(k + 2, n)]];
        if (own[0] < 0.36 + planets * 0.2) {
          if (own[1] < planets) pen.at(x + 0.1, y - 0.24, 0.92, (p) => drawPit(p, show, wearOf(look, wearAt(row, i, 40), sky, colors), tone, second), (own[2] - 0.5) * 0.4, flip < 0.5);
        } else if (own[1] < planets * 1.1) pen.at(x + 0.24, y + (own[3] - 0.5) * 0.5, 1.16, (p) => drawComet(p, show, tone, distinct(tone, [second, pale], 90), k), (own[2] - 0.5) * 0.7);
      }
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i, 1), 12);
        const [x, y] = [shift + i * PLACE + (own[0] - 0.5) * 0.3, offY + row * ROW + (own[1] - 0.5) * 0.4];
        const k = i + row * 2;
        const kind = wrap(k + Math.floor(firstPlanet * 6), 6);
        const at = wrap(k * 2 + row + Math.floor(firstTone * n), n);
        const others = [1, 2, 3, 4].map((j) => colors[(at + j) % n]);
        const tone = single ? lerpColor(ink, pale, 0.66) : colors[at];
        const second = distinct(tone, [...others, pale], 90);
        const main = distinct(sky, [distinct(tone, [others[1], others[2]], 90), tone, second], 90);
        const lane = distinct(main, [others[2], others[0], others[3], pale], 90);
        const tones = single ? [0.5, 0.34, 0.46, 0.6].map((level) => lerpColor(ink, pale, level)) : [light(look, lane, 0.5), main, lane, light(look, main, 0.3)];
        const turn = (k % 2 ? 1 : -1) * (0.1 + own[2] * 0.2);
        const size = 0.92 + own[3] * 0.14;
        const picnic = own[11] < 0.28;
        pen.at(x, y, size * ringSize, (system) => {
          const racers = [[226, 1], [321, 2], [137, 2], [96, 1], [45, 2]].map(([angle, laneNo], j) => {
            const a = ((angle + (own[4 + j] - 0.5) * 14) * Math.PI) / 180;
            const r = (LANES[laneNo][0] + LANES[laneNo][1]) / 2;
            return { a, r, j, on: rolls(wearAt(row, i, j + 10), 1)[0] < race && (j !== 3 || !picnic) };
          });
          const drawRacers = (front: boolean) => {
            const part = racers.filter(({ a, on }) => on && front === a < Math.PI);
            for (const { a, r, j } of part) {
              const c0 = colors[wrap(at + j + 1, n)];
              const c1 = distinct(c0, [colors[wrap(at + j + 3, n)], pale], 90);
              const end = Math.min(front ? Math.PI - 0.02 : TAU - 0.02, a + 0.42 + race * 0.5);
              const start = a + 0.14;
              if (end > start) for (const [d, color, wide] of [[-0.14, c1, 0.06], [0.15, pale, 0.06], [0, c0, 0.1]] as const) drawTrail(system, distinct(tones[r < 2.05 ? 1 : 2], [color, pale, deep(look, tones[1], 0.4)], 55), r + d, start, end, wide);
            }
            for (const { a, r, j } of part) {
              const [px, py] = [Math.cos(a) * r, Math.sin(a) * r * FLAT];
              const c0 = colors[wrap(at + j + 1, n)];
              const c1 = distinct(c0, [colors[wrap(at + j + 3, n)], pale], 90);
              const near01 = (Math.sin(a) + 1) / 2;
              const s = j === 3 ? 0.76 : mix(0.54, 0.84, near01);
              const slope = Math.atan(-FLAT / Math.tan(a)) * 0.8;
              const kind2 = wrap(k * 5 + j * 4 + Math.floor(firstRacer * VEHICLES.length), VEHICLES.length);
              system.disc(withAlpha(ink, 0.32), px, py + 0.02, 0.86 * s, 0.12 * s, front ? slope : slope);
              system.at(px, py + 0.03, s, (p) => VEHICLES[kind2](p, show, wearOf(look, wearAt(row, i, j), sky, colors), c0, c1, k + j), slope * (front ? 1 : -1) * (front ? 1 : 0.6), !front);
            }
          };
          drawRing(system, show, tones, false, 0);
          drawRacers(false);
          // The planet, with the ring's shadow and a dark side
          system.ball(tone, 0, 0, 1.22);
          system.clip((c) => c.arc(0, 0, 1.22, 0, TAU), () => {
            system.at(0, 0, 1.22, (p) => PLANETS[kind](p, show, tone, second, k), -turn * 0.6);
            system.stroke(withAlpha(ink, 0.24), 0.2, (c) => c.ellipse(0, -0.12, 1.46, 1.46 * FLAT, 0, 0, Math.PI));
            system.form(withAlpha(ink, 0.2), (c) => {
              c.arc(0, 0, 1.26, -0.9, 1.9);
              c.quadraticCurveTo(0.66, 0.5, 0.75, -0.94);
            }, 0);
          });
          drawRing(system, show, tones, true, 1.12 + own[10] * 0.1);
          if (picnic) system.at(-0.1, 1.53 * FLAT + 0.03, 1, (p) => drawPicnic(p, show, wearOf(look, wearAt(row, i, 30), tone, colors), second));
          drawRacers(true);
        }, turn);
      }
    }
    ctx.restore();
  },
};
