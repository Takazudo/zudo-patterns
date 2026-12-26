import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'castleSize', label: 'Castle Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tide', label: 'Tide', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'defenders', label: 'Defenders', min: 0.15, max: 1, step: 0.05, defaultValue: 0.9 },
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

/** From one water line to the next, and from one castle to its neighbour */
const SHORE = 7.0;
const PLOT = 4.3;
/** How flat a circle on the ground looks */
const FLAT = 0.36;

interface Show {
  look: Look;
  colors: readonly string[];
  beach: string;
  /** Built sand: towards the light, from the front, away from the light, and in deep shade */
  lit: string;
  sand: string;
  shade: string;
  deepest: string;
  water: string;
  foam: string;
  shell: string;
  gold: string;
  red: string;
  brown: string;
  steel: string;
  fine: boolean;
}

// ── Sand ─────────

/** Loose grains along an edge */
const grains = (pen: Pen, show: Show, from: Dot, to: Dot, count: number, k: number) => {
  if (!show.fine) return;
  for (let i = 0; i < count; i++) {
    const [x, y] = between(from, to, (i + 0.5) / count);
    pen.disc(i % 3 ? show.shade : show.lit, x + Math.sin(i * 7.1 + k) * 0.05, y + Math.cos(i * 5.3 + k) * 0.03, 0.013 + (i % 2) * 0.007);
  }
};

/** A block of sand on top of a wall or a tower */
const merlon = (pen: Pen, { lit, sand, shade }: Show, x: number, y: number, w: number, h: number) => {
  pen.box(sand, x - w / 2, y - h, w, h, w * 0.18);
  pen.flat(shade, x + w * 0.14, y - h * 0.8, w * 0.32, h * 0.8);
  pen.disc(lit, x, y - h, w * 0.44, w * 0.18);
};

/** What the water leaves of it */
function drawMound(pen: Pen, show: Show, r: number, h: number, k = 0) {
  const { lit, sand, shade } = show;
  const shape = (c: Ctx) => traceSmooth(c, [[-r * 1.4, 0.02], [-r * 0.9, -h * 0.34], [-r * 0.45, -h * 0.9], [-r * 0.05, -h], [r * 0.3, -h * 0.66], [r * 0.8, -h * 0.4], [r * 1.5, 0.02], [0, r * FLAT * 0.9]]);
  pen.form(sand, shape);
  pen.clip(shape, () => {
    pen.blob(shade, [[r * 0.05, -h * 1.1], [r * 0.1, -h * 0.5], [r * 0.4, -h * 0.1], [r * 0.3, r], [r * 2, r], [r * 2, -h]], 0);
    pen.blob(lit, [[-r * 1.1, -h * 0.3], [-r * 0.5, -h * 0.84], [-r * 0.3, -h * 0.76], [-r * 0.7, -h * 0.2]], 0);
    for (const x of [-0.3, 0.2, 0.6]) pen.curve(shade, 0.022, [[r * x * 0.5, -h * 0.7], [r * x, -h * 0.3], [r * x * 1.3, 0.1]]);
  });
  grains(pen, show, [-r * 1.4, 0.06], [r * 1.5, 0.06], 9, k);
}

/** A tower from a bucket: `top` is the width at the top against that at the bottom */
function drawTower(pen: Pen, show: Show, r: number, h: number, top = 0.82, blocks = 6, k = 0) {
  const { lit, sand, shade, deepest } = show;
  const t = r * top;
  const body = (c: Ctx) => {
    c.moveTo(-r, 0);
    c.lineTo(-t, -h);
    c.lineTo(t, -h);
    c.lineTo(r, 0);
    c.ellipse(0, 0, r, r * FLAT, 0, 0, Math.PI);
    c.closePath();
  };
  if (blocks) for (let i = 0; i < blocks; i++) {
    const [x, y] = polar(t * 0.86, Math.PI + ((i + 0.5) / blocks) * Math.PI);
    merlon(pen, show, x, -h + y * FLAT + 0.01, r * 0.34, r * 0.32);
  }
  pen.form(sand, body);
  pen.clip(body, () => {
    pen.facet(shade, [t * 0.2, -h], [t, -h], [r, r], [r * 0.26, r]);
    pen.facet(deepest, [t * 0.72, -h], [t, -h], [r, r], [r * 0.76, r]);
    pen.facet(lit, [-t * 0.86, -h], [-t * 0.5, -h], [-r * 0.54, r], [-r * 0.9, r]);
    if (show.fine) for (const v of [0.28, 0.72]) pen.stroke(shade, 0.022, (c) => c.ellipse(0, -h * v, mix(r, t, v), r * FLAT, 0, 0, Math.PI));
  });
  pen.ball(lit, 0, -h, t, t * FLAT);
  if (blocks) {
    pen.disc(sand, 0, -h + 0.01, t * 0.72, t * FLAT * 0.7);
    for (let i = 0; i < blocks - 1; i++) {
      const [x, y] = polar(t * 0.86, ((i + 0.5) / (blocks - 1)) * Math.PI);
      merlon(pen, show, x, -h + y * FLAT + 0.03, r * 0.36, r * 0.34);
    }
  }
  grains(pen, show, [-r, r * 0.2], [r, r * 0.2], 7, k);
}

/** A wall between two places on the ground */
function drawWall(pen: Pen, show: Show, a: Dot, b: Dot, h: number, inside = false) {
  const { lit, sand, shade } = show;
  const falls = (b[1] - a[1]) / (b[0] - a[0] || 1);
  const face = inside ? (falls < 0 ? shade : sand) : falls > 0 ? lerpColor(sand, lit, 0.3) : shade;
  const n = Math.max(2, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.27));
  pen.poly(lit, [[a[0], a[1] - h], [b[0], b[1] - h], [b[0], b[1] - h - 0.1], [a[0], a[1] - h - 0.1]]);
  pen.poly(face, [a, b, [b[0], b[1] - h], [a[0], a[1] - h]]);
  for (let i = 0; i < n; i++) {
    const [x, y] = between(a, b, (i + 0.5) / n);
    pen.box(face, x - 0.065, y - h - 0.13, 0.13, 0.15, 0.02, pen.rim * 0.8);
    pen.disc(lit, x, y - h - 0.12, 0.05, 0.022);
  }
}

/** Wet sand that has run through the fingers */
function drawDrips(pen: Pen, show: Show, r: number, h: number, k: number) {
  const { sand, shade, lit } = show;
  const n = Math.max(5, Math.round(h / 0.17));
  const spots = Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1);
    return [Math.sin(i * 2.1 + k) * r * 0.2 * (1 - t), -t * h, r * (1 - t * 0.84) * (0.86 + 0.2 * Math.abs(Math.sin(i * 1.7 + k)))] as const;
  });
  const heap = (c: Ctx, more: number) => {
    for (const [x, y, q] of spots) {
      c.moveTo(x + q + more, y);
      c.ellipse(x, y, q + more, Math.max(q * 0.6, 0.075) + more, 0, 0, TAU);
    }
  };
  pen.form(deep(show.look, sand, 0.6), (c) => heap(c, pen.rim * 0.8), 0);
  pen.form(sand, (c) => heap(c, 0), 0);
  for (const [x, y, q] of spots) {
    pen.disc(shade, x + q * 0.46, y, q * 0.46, Math.max(q * 0.42, 0.05));
    pen.disc(lit, x - q * 0.5, y - 0.02, q * 0.24, Math.max(q * 0.2, 0.026));
  }
}

const drawShell = (pen: Pen, look: Look, r: number, color: string) => {
  pen.form(color, (c) => {
    c.moveTo(-r * 0.24, 0);
    for (let i = 0; i <= 5; i++) {
      const [a, b] = [polar(r, Math.PI + (i / 6) * Math.PI, 0, -r * 0.24), polar(r * 1.24, Math.PI + ((i + 0.5) / 6) * Math.PI, 0, -r * 0.24)];
      if (i === 0) c.lineTo(...a);
      c.quadraticCurveTo(...b, ...polar(r, Math.PI + ((i + 1) / 6) * Math.PI, 0, -r * 0.24));
    }
    c.lineTo(r * 0.24, 0);
    c.closePath();
  });
  for (let i = 1; i < 6; i++) pen.line(deep(look, color, 0.3), r * 0.07, [0, -r * 0.1], polar(r * 0.94, Math.PI + (i / 6) * Math.PI, 0, -r * 0.24));
};
const drawFlag = (pen: Pen, { brown }: Show, y: number, h: number, color: string, second: string) => {
  pen.line(brown, 0.035, [0, y], [0, y - h]);
  pen.poly(color, [[0, y - h], [h * 0.78, y - h * 0.76], [0, y - h * 0.46]]);
  pen.disc(second, h * 0.22, y - h * 0.74, h * 0.09);
};
const drawBucket = (pen: Pen, look: Look, color: string, size: number) => {
  pen.stroke(deep(look, color, 0.4), 0.028, (c) => c.ellipse(0, -size, size * 0.5, size * 0.52, 0, Math.PI, TAU));
  pen.poly(color, [[-size * 0.5, -size], [size * 0.5, -size], [size * 0.36, 0], [-size * 0.36, 0]]);
  pen.facet(deep(look, color, 0.22), [size * 0.14, -size], [size * 0.48, -size], [size * 0.34, 0], [size * 0.1, 0]);
  pen.ball(light(look, color, 0.4), 0, -size, size * 0.52, size * 0.15);
};

// ── Castles, on y = 0, about three units wide ─────────

interface Part {
  at: Dot;
  draw: (pen: Pen) => void;
  /** Width and height of the heap that is left when the sea has been here */
  left?: readonly [number, number];
}
interface Tones {
  flag: string;
  second: string;
  k: number;
}
type Castle = (show: Show, tones: Tones) => Part[];

const CASTLES: readonly Castle[] = [
  (show, { flag, second, k }) => { // A keep of three buckets in a ring of towers
    const n = 7;
    const spot = (i: number): Dot => {
      const [x, y] = polar(1.42, Math.PI / 2 + 0.45 + (i / n) * TAU);
      return [x, y * 0.44];
    };
    const parts: Part[] = [];
    for (let i = 0; i < n; i++) {
      const [a, b] = [spot(i), spot(i + 1)];
      const [l, r] = a[0] < b[0] ? [a, b] : [b, a];
      const front = (a[1] + b[1]) / 2 > 0;
      parts.push({ at: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - (front ? 0.02 : 0)], left: [0.4, 0.22], draw: (pen) => {
        drawWall(pen, show, l, r, 0.34, !front);
        if (i === n - 1) pen.at((l[0] + r[0]) / 2, (l[1] + r[1]) / 2 + 0.03, 1, (p) => drawShell(p, show.look, 0.24, show.shell));
      } });
      parts.push({ at: a, left: [0.3, 0.3], draw: (pen) => pen.at(...a, 1, (p) => drawTower(p, show, 0.25, 0.6, 0.86, 5, i + k)) });
    }
    parts.push({ at: [0, 0], left: [0.8, 0.8], draw: (pen) => {
      drawTower(pen, show, 0.74, 0.7, 0.84, 8, k);
      pen.at(0, -0.68, 1, (p) => drawTower(p, show, 0.46, 0.6, 0.84, 6, k + 1));
      pen.at(0, -1.26, 1, (p) => {
        drawTower(p, show, 0.26, 0.48, 0.84, 5, k + 2);
        drawFlag(p, show, -0.48, 0.52, flag, second);
      });
      pen.at(-0.1, 0.18, 1, (p) => p.form(show.deepest, (c) => {
        c.moveTo(-0.13, 0.02);
        c.lineTo(-0.13, -0.2);
        c.arc(0, -0.2, 0.13, Math.PI, TAU);
        c.lineTo(0.13, 0.02);
        c.closePath();
      }));
    } });
    return parts;
  },
  (show, { flag, second, k }) => // A forest of drips
    ([[-0.86, -0.24, 0.27, 1.1], [-0.28, -0.34, 0.34, 1.95], [0.4, -0.3, 0.31, 1.5], [0.98, -0.12, 0.26, 1.0], [-0.6, 0.14, 0.29, 0.86], [0.06, 0.16, 0.36, 1.26], [0.7, 0.24, 0.27, 0.76], [-1.22, 0.12, 0.2, 0.56]] as const).map(([x, y, r, h], i): Part => ({ at: [x, y], left: [r * 1.2, h * 0.36], draw: (pen) => pen.at(x, y, 1, (p) => {
      drawDrips(p, show, r, h, i * 1.3 + k);
      if (i === 1) drawFlag(p, show, -h, 0.46, flag, second);
      if (i === 5) p.at(0, 0.12, 1, (q) => drawShell(q, show.look, 0.17, show.shell));
    }) })),
  (show, { flag, second, k }) => { // A square fort
    const [l, f, r, b]: Dot[] = [[-1.4, 0], [0.1, 0.62], [1.4, -0.06], [-0.1, -0.66]];
    const corner = (at: Dot, size: number, i: number): Part => ({ at, left: [size * 1.1, 0.4], draw: (pen) => pen.at(...at, 1, (p) => {
      drawTower(p, show, size, 0.86, 0.9, 6, i + k);
      if (i % 2) drawFlag(p, show, -0.86, 0.44, i === 1 ? flag : second, show.look.pale);
    }) });
    return [
      { at: [-0.7, -0.4], left: [0.5, 0.24], draw: (pen) => drawWall(pen, show, l, b, 0.44, true) },
      { at: [0.6, -0.4], left: [0.5, 0.24], draw: (pen) => drawWall(pen, show, b, r, 0.44, true) },
      corner(b, 0.32, 1),
      { at: [0, -0.1], left: [0.7, 0.4], draw: (pen) => { // A pyramid in the yard
        for (let i = 0; i < 4; i++) {
          const [w, y] = [0.76 - i * 0.19, -0.02 - i * 0.24];
          pen.poly(lerpColor(show.sand, show.lit, 0.3), [[-w, y], [0, y + w * 0.44], [0, y + w * 0.44 - 0.24], [-w, y - 0.24]]);
          pen.poly(show.shade, [[w, y], [0, y + w * 0.44], [0, y + w * 0.44 - 0.24], [w, y - 0.24]]);
          pen.poly(show.lit, [[-w, y - 0.24], [0, y + w * 0.44 - 0.24], [w, y - 0.24], [0, y - w * 0.44 - 0.24]]);
        }
        pen.at(0, -0.96, 1, (p) => drawShell(p, show.look, 0.18, show.shell));
      } },
      corner(l, 0.34, 2),
      corner(r, 0.34, 4),
      { at: [-0.65, 0.32], left: [0.5, 0.24], draw: (pen) => {
        drawWall(pen, show, l, f, 0.44);
        pen.at(-0.62, 0.38, 1, (p) => drawShell(p, show.look, 0.22, light(show.look, show.shell, 0.3)));
      } },
      { at: [0.75, 0.3], left: [0.5, 0.24], draw: (pen) => drawWall(pen, show, f, r, 0.44) },
      corner(f, 0.36, 3),
    ];
  },
  (show, { flag, second, k }) => [{ at: [0, 0], left: [1.1, 0.8], draw: (pen) => { // Round and round to the top
    for (let i = 0; i < 5; i++) pen.at(0, -i * 0.36, 1, (p) => {
      const r = 1.28 - i * 0.25;
      drawTower(p, show, r, 0.36, 0.95, 0, k + i);
      if (show.fine) for (let j = 0; j < 7 - i; j++) {
        const a = ((j + 0.5) / (7 - i)) * Math.PI;
        const [x, y] = polar(r * 0.96, a);
        p.form(show.deepest, (c) => {
          const [m, n] = [x, y * FLAT - 0.06];
          const w = 0.07 * Math.max(0.35, Math.sin(a));
          c.moveTo(m - w, n);
          c.lineTo(m - w, n - 0.1);
          c.quadraticCurveTo(m, n - 0.2, m + w, n - 0.1);
          c.lineTo(m + w, n);
          c.closePath();
        }, 0);
      }
    });
    // The way up
    for (let i = 0; i < 4; i++) {
      const r = 1.28 - i * 0.25;
      pen.curve(show.lit, 0.07, Array.from({ length: 7 }, (_, j): Dot => {
        const [x, y] = polar(r * 0.97, Math.PI * (0.98 - j * 0.14));
        return [x, y * FLAT - i * 0.36 - (j / 6) * 0.34];
      }));
    }
    pen.at(0, -1.8, 1, (p) => drawFlag(p, show, 0, 0.6, flag, second));
  } }],
  (show, { flag, second }) => [{ at: [0, 0.1], left: [1.3, 0.5], draw: (pen) => { // A car, of course
    const { lit, sand, shade, deepest, look, shell, steel } = show;
    pen.blob(sand, [[-1.7, 0.3], [-1.5, 0.02], [0, -0.1], [1.5, 0], [1.74, 0.3], [0, 0.6]]);
    const side = (c: Ctx) => {
      c.moveTo(-1.42, 0.34);
      c.lineTo(-1.46, -0.3);
      c.quadraticCurveTo(-1.2, -0.44, -0.86, -0.42);
      c.lineTo(-0.66, -0.4);
      c.lineTo(0.5, -0.4);
      c.quadraticCurveTo(1.2, -0.4, 1.42, -0.12);
      c.lineTo(1.44, 0.34);
      c.closePath();
    };
    pen.poly(lit, [[-1.46, -0.3], [-1.1, -0.62], [0.9, -0.62], [1.36, -0.38], [1.42, -0.12], [0.5, -0.4], [-0.86, -0.42]]);
    pen.form(sand, side);
    pen.clip(side, () => {
      pen.flat(shade, -1.6, 0.06, 3.2, 0.4);
      pen.curve(lit, 0.05, [[-1.4, -0.16], [0, -0.2], [1.4, 0]]);
      pen.curve(deepest, 0.03, [[-0.5, -0.36], [-0.52, 0.2], [0.34, 0.2], [0.36, -0.36]]);
    });
    pen.poly(deepest, [[-0.72, -0.46], [-0.6, -0.58], [0.3, -0.58], [0.36, -0.46]]);
    pen.poly(lerpColor(steel, look.pale, 0.4), [[0.34, -0.48], [0.44, -0.56], [0.3, -0.96], [0.2, -0.9]]);
    pen.stroke(show.brown, 0.045, (c) => c.ellipse(0.08, -0.6, 0.06, 0.15, -0.4, 0, TAU));
    for (const x of [-0.86, 0.92]) {
      pen.ball(shade, x, 0.28, 0.36, 0.34);
      pen.ball(sand, x - 0.03, 0.27, 0.27, 0.26);
      pen.at(x - 0.03, 0.4, 1, (p) => drawShell(p, look, 0.16, shell));
    }
    pen.ball(lit, 1.38, -0.12, 0.1);
    pen.box(steel, 1.3, 0.14, 0.24, 0.1, 0.04);
    pen.at(-1.24, -0.44, 1, (p) => drawFlag(p, show, 0, 0.6, flag, second));
  } }],
];

/** The car comes only once in a while */
const KINDS = [0, 1, 2, 3, 4, 1, 2, 0, 3] as const;

// ── Those who defend it, and those who only look ─────────

type Actor = (pen: Pen, show: Show, wear: Wear, k: number) => void;
const beachWear = (wear: Wear): Wear => ({ ...wear, sleeve: 0, legs: wear.legs === 'trousers' ? 'shorts' : 'bare', cloth: wear.cloth || 1, shoe: wear.skin });
const drawSpade = (pen: Pen, { brown }: Show, color: string, a: Dot, b: Dot) => {
  pen.line(brown, 0.04, a, b);
  pen.at(b[0], b[1], 1, (p) => p.form(color, (c) => {
    c.moveTo(-0.1, -0.02);
    c.lineTo(0.1, -0.02);
    c.quadraticCurveTo(0.1, 0.18, 0, 0.24);
    c.quadraticCurveTo(-0.1, 0.18, -0.1, -0.02);
  }), Math.atan2(b[1] - a[1], b[0] - a[0]) - Math.PI / 2);
};
const drawCrab = (pen: Pen, show: Show, color: string, guard: boolean) => {
  const { look, brown, shell } = show;
  for (const s of [-1, 1]) for (let i = 0; i < 3; i++) pen.curve(deep(look, color, 0.2), 0.04, [[s * 0.2, -0.16], [s * (0.36 + i * 0.05), -0.2 + i * 0.07], [s * (0.42 + i * 0.03), 0.01 + i * 0.02]]);
  for (const s of [-1, 1]) {
    pen.curve(color, 0.06, [[s * 0.24, -0.22], [s * 0.42, -0.32], [s * 0.42, -0.46]]);
    pen.blob(color, [[s * 0.36, -0.44], [s * 0.3, -0.62], [s * 0.4, -0.72], [s * 0.42, -0.58], [s * 0.52, -0.7], [s * 0.54, -0.52], [s * 0.46, -0.42]]);
  }
  pen.ball(color, 0, -0.2, 0.32, 0.2);
  for (const s of [-1, 1]) {
    pen.line(color, 0.035, [s * 0.09, -0.36], [s * 0.1, -0.46]);
    pen.ball(look.pale, s * 0.1, -0.48, 0.055, undefined, 0, 0.018);
    pen.disc(look.ink, s * 0.1 + 0.012, -0.48, 0.026);
  }
  pen.arc(look.ink, 0.024, 0, -0.2, 0.09, 0.4, Math.PI - 0.4);
  if (guard) {
    pen.line(brown, 0.035, [0.45, -0.1], [0.47, -1.0]);
    pen.poly(look.pale, [[0.41, -0.98], [0.47, -1.18], [0.53, -0.98]]);
    pen.at(0, -0.5, 1, (p) => drawShell(p, look, 0.12, shell));
  }
};
const ACTORS: readonly Actor[] = [
  (pen, show, wear, k) => { // Digs as fast as possible
    drawPerson(pen, { ...beachWear(wear), child: true, hat: 'cap' }, { hip: [-0.1, -0.36], neck: [0.12, -0.6], hands: [[0.24, -0.42], [0.3, -0.3]], feet: [[-0.24, 0], [0.06, 0]], legs: [1, 1], mood: 'puff', nod: 0.2 });
    drawSpade(pen, show, show.colors[wrap(k, show.colors.length)], [0.18, -0.54], [0.44, -0.12]);
    pen.ball(wear.skin, 0.3, -0.3, 0.032);
    for (let i = 0; i < 7; i++) pen.disc(i % 2 ? show.sand : show.shade, -0.5 - i * 0.07, -0.5 - Math.sin(i * 0.6) * 0.24, 0.035);
    pen.blob(show.sand, [[0.4, 0.06], [0.52, -0.12], [0.72, -0.14], [0.88, 0.06]]);
  },
  (pen, show, wear, k) => { // Water in, water out
    drawPerson(pen, { ...beachWear(wear), child: true, hat: 'straw' }, { hip: [0, -0.38], neck: [0.06, -0.68], hands: [[0.3, -0.44], [0.28, -0.4]], feet: [[-0.3, -0.06], [0.2, 0]], mood: 'laugh' });
    pen.at(0.36, -0.14, 1, (p) => drawBucket(p, show.look, show.colors[wrap(k + 1, show.colors.length)], 0.28), 0.2);
    for (const [x, y] of [[0.52, -0.52], [0.64, -0.42], [0.6, -0.6]]) pen.disc(show.water, x, y, 0.035, 0.05);
  },
  (pen, show, _, k) => pen.at(0, 0, 1.1, (p) => drawCrab(p, show, k % 2 ? show.red : lerpColor(show.red, show.gold, 0.5), true)),
  (pen, show, wear) => { // The queen of it all points at the sea
    const { gold, red } = show;
    drawPerson(pen, { ...beachWear(wear), child: true, hat: 'crown', hatColor: gold, legs: 'skirt' }, { hip: [0, -0.42], neck: [0, -0.72], hands: [[-0.2, -0.5], [0.4, -0.7]], feet: [[-0.09, 0], [0.09, 0]], mood: 'open' }, { back: (p) => p.blob(red, [[0.02, 0], [-0.16, 0.16], [-0.3, 0.58], [0, 0.6], [0.1, 0.3]]) });
  },
  (pen, { look, gold }, _, k) => pen.at(0, 0, 0.92, (p) => { // Spies
    drawBird(p, look.pale, lerpColor(look.ink, look.pale, 0.62), gold);
    p.limb(look.ink, [[0.2, -0.6], [0.36, -0.61]], [0.05, 0.055], 0);
    p.line(look.ink, 0.03, [0.1, -0.62], [0.24, -0.61]);
  }, 0, k % 2 === 0),
  (pen, show, wear) => { // Smooths the wall with great care
    drawPerson(pen, { ...beachWear(wear), hat: 'straw', build: 1.35, style: 6 }, { hip: [-0.12, -0.24], neck: [0.06, -0.52], hands: [[0.34, -0.3], [0.36, -0.42]], feet: [[-0.4, -0.02], [-0.34, 0]], legs: [1, 1], mood: 'smile', nod: 0.15 });
  },
  (pen, show, wear) => { // An umbrella against the wave
    const { colors, look, brown } = show;
    drawPerson(pen, { ...wear, style: 2, hair: lerpColor(look.pale, look.ink, 0.16), hat: 'none', specs: look.ink, legs: 'skirt', cloth: 2, sleeve: 0.3 }, { hip: [-0.04, -0.44], neck: [0.02, -0.75], hands: [[0.28, -0.5], [0.3, -0.56]], feet: [[-0.2, 0], [0.12, 0]], mood: 'puff' });
    pen.at(0.3, -0.54, 1, (p) => {
      p.line(brown, 0.035, [-0.16, 0.06], [0.5, -0.2]);
      for (let i = 0; i < 4; i++) p.form(i % 2 ? look.pale : colors[0], (c) => {
        const [a, b] = [-0.56 + i * 0.28, -0.28 + i * 0.28];
        c.moveTo(0.62, -0.24);
        c.quadraticCurveTo(0.5 + a * 0.3, -0.2 + a * 0.98, 0.24 + a * 0.36, -0.08 + a);
        c.lineTo(0.24 + b * 0.36, -0.08 + b);
        c.quadraticCurveTo(0.5 + b * 0.3, -0.2 + b * 0.98, 0.62, -0.24);
      });
    });
  },
  (pen, show, _, k) => { // The dog digs the other way
    const { look, brown, red } = show;
    const fur = k % 2 ? lerpColor(brown, look.pale, 0.4) : look.pale;
    pen.at(0, 0, 0.92, (p) => drawDog(p, fur, deep(look, fur, 0.35), red));
    for (let i = 0; i < 6; i++) pen.disc(i % 2 ? show.sand : show.shade, -0.5 - i * 0.08, -0.12 - Math.sin(i * 0.7) * 0.2, 0.04);
  },
  (pen, show, wear) => { // Sits, looks, and has an ice cream
    drawPerson(pen, { ...beachWear(wear), hat: 'straw' }, { hip: [-0.1, -0.09], neck: [-0.16, -0.41], hands: [[0.14, -0.2], [0.12, -0.42]], feet: [[0.4, -0.02], [0.44, 0.0]], legs: [1, 1], mood: 'smile' }, { held: [null, (p) => {
      p.poly(show.gold, [[-0.045, -0.06], [0.055, -0.06], [0.005, 0.1]]);
      p.ball(show.shell, 0.005, -0.1, 0.065);
    }] });
  },
];

// scheme-mode: semantic — bg for the tint of sand and sea, foregrounds for flags, buckets and swimwear
export const sandcastleTideSiege: PatternGenerator = {
  name: 'sandcastle-tide-siege',
  displayName: 'Sandcastle Tide Siege',
  description:
    'Huge sandcastles stand against the tide: bucket towers, drip towers, walls with shell gates, crabs on guard, children who dig, a father with a car of sand and gulls that spy. The first wave has taken a corner.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const castleSize = getParam(options, paramDefs, 'castleSize');
    const tide = getParam(options, paramDefs, 'tide');
    const defenders = getParam(options, paramDefs, 'defenders');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.142, 28);
    const [slideX, slideY, firstCastle, firstTone, firstActor, slant, wave] = rolls(forkRand(rand), 7);
    const castleAt = forkPlaces(rand);
    const actorAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const seaAt = forkPlaces(rand);
    const colors = look.brights;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.026);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const built = single ? lerpColor(ink, pale, night ? 0.66 : 0.6) : vivid(look, 40, night ? 47 : 61, night ? 44 : 62);
    const sea = (level: number) => (single ? lerpColor(ink, pale, level / 100) : vivid(look, 205, night ? level * 0.56 : level, night ? 46 : 56));
    const show: Show = {
      look,
      colors,
      beach: single ? lerpColor(ink, pale, night ? 0.42 : 0.9) : night ? vivid(look, 40, 24, 24) : lerpColor(near(look, 40, 0.86), pale, 0.45),
      sand: built,
      lit: lerpColor(built, pale, night ? 0.42 : 0.55),
      shade: lerpColor(built, lerpColor(ink, near(look, 26, 0.4), 0.5), night ? 0.36 : 0.32),
      deepest: lerpColor(built, lerpColor(ink, near(look, 26, 0.4), 0.4), night ? 0.6 : 0.56),
      water: sea(62),
      foam: single ? pale : lerpColor(pale, sea(70), 0.05),
      shell: single ? pale : lerpColor(near(look, 12, 0.7), pale, 0.35),
      gold: near(look, 45, night ? 0.84 : 0.74),
      red: near(look, 6, 0.5),
      brown: single ? lerpColor(ink, pale, 0.3) : lerpColor(near(look, 26, 0.38), ink, 0.08),
      steel: lerpColor(ink, pale, 0.68),
      fine: unit > 34,
    };
    const { beach, shade, foam, water } = show;
    const offX = (slideX - 0.5) * PLOT;
    const offY = 1.5 + (slideY - 0.5) * 1.3;
    const lean = (slant < 0.5 ? -1 : 1) * 0.1;
    const reach = (tide - 0.5) * 1.7;
    /** The edge of the sea below beach number `row` */
    const edge = (row: number, x: number) => offY + row * SHORE - reach + lean * x + 0.24 * Math.sin(x * 0.62 + wave * TAU + row * 2) + 0.11 * Math.sin(x * 1.7 + row);
    const spread = Math.abs(lean) * halfX + 0.5;
    const [firstRow, lastRow] = [Math.floor((-halfY - offY - spread - 2) / SHORE), Math.ceil((halfY - offY + spread + 5.6) / SHORE)];

    pen.flat(beach, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const step = 0.3;
    const first = Math.floor((-halfX - 0.4) / step);
    const last = Math.ceil((halfX + 0.4) / step);
    const xs = Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step);
    const strip = (color: string, top: (x: number) => number, low: (x: number) => number) => pen.form(color, (c) => {
      for (const x of xs) c.lineTo(x, top(x));
      for (const x of [...xs].reverse()) c.lineTo(x, low(x));
      c.closePath();
    }, 0);
    interface Thing {
      y: number;
      draw: () => void;
    }
    const things: Thing[] = [];
    for (let row = firstRow; row <= lastRow; row++) {
      const line = (x: number) => edge(row, x);
      /** The other side of the water, where the next beach begins */
      const far = (x: number) => offY + row * SHORE + 2.35 + lean * x + 0.2 * Math.sin(x * 0.5 + row);
      // Wet sand, water in two depths, foam
      strip(lerpColor(beach, shade, 0.34), (x) => line(x) - 0.62 - 0.12 * Math.sin(x * 1.1), (x) => line(x) + 0.4);
      strip(lerpColor(beach, shade, 0.2), (x) => far(x) - 0.1, (x) => far(x) + 0.34);
      strip(lerpColor(water, pale, night ? 0.1 : 0.28), line, far);
      strip(water, (x) => line(x) + 0.5 + 0.1 * Math.sin(x * 1.4 + 1), (x) => far(x) - 0.24);
      const lace = (color: string, lift: number, r: number, k: number) => pen.form(color, (c) => {
        for (let i = Math.floor(-halfX / r) - 1; i * r < halfX + r; i++) {
          const x = i * r;
          const q = r * (0.62 + 0.3 * Math.abs(Math.sin(i * 1.9 + k)));
          c.moveTo(x + q, line(x) + lift);
          c.ellipse(x, line(x) + lift, q, q * 0.62, 0, 0, TAU);
        }
      }, 0);
      lace(deep(look, water, 0.3), 0.075, 0.26, row);
      lace(foam, 0.02, 0.26, row);
      strip(lerpColor(water, pale, night ? 0.1 : 0.28), (x) => line(x) + 0.12 + 0.05 * Math.sin(x * 5), (x) => line(x) + 0.36);
      for (let i = Math.floor(-halfX / 0.9) - 1; i * 0.9 < halfX + 0.9; i++) {
        const own = rolls(seaAt(row, i), 8);
        const x = (i + own[0]) * 0.9;
        // Waves that come next
        const y = line(x) + 0.55 + own[1] * Math.max(0.2, far(x) - line(x) - 0.9);
        const w = 0.34 + own[2] * 0.3;
        pen.curve(own[3] < 0.55 ? foam : deep(look, water, 0.22), 0.05, [[x - w, y + 0.05], [x - w * 0.5, y - 0.05], [x, y + 0.03], [x + w * 0.5, y - 0.05], [x + w, y + 0.05]]);
        // Ripples, shells and grains on the beach
        const sandY = line(x) - 0.8 - own[4] * 3.4;
        if (own[5] < 0.3) pen.curve(lerpColor(beach, shade, 0.4), 0.032, [[x - 0.26, sandY], [x, sandY - 0.05], [x + 0.26, sandY]]);
        else if (own[5] < 0.4) pen.at(x, sandY, 1, (p) => drawShell(p, look, 0.1, show.shell), own[6] * 3);
        else if (own[5] < 0.5) pen.at(x, sandY, 0.15, (p) => p.form(lerpColor(show.red, show.gold, 0.6), (c) => {
          for (let j = 0; j < 5; j++) {
            const a = own[6] * 2 + (j / 5) * TAU;
            c.lineTo(...polar(0.44, a - 0.6));
            c.quadraticCurveTo(...polar(1.2, a - 0.14), ...polar(1.1, a));
            c.quadraticCurveTo(...polar(1.2, a + 0.14), ...polar(0.44, a + 0.6));
          }
          c.closePath();
        }, 0.15));
        else if (show.fine) for (let j = 0; j < 3; j++) pen.disc(lerpColor(beach, shade, 0.42), x + j * 0.11, sandY + ((j * 7) % 3) * 0.06, 0.018);
      }

      // Three lines of castles: far from the sea, near, and in the middle of it
      for (const [depth, y0, shift] of [[0, -3.35, 0], [1, -1.35, 0.5], [2, 0.42, 0.02]] as const) {
        const left = offX + (shift + wrap(row, 2) * 0.27) * PLOT;
        for (let i = Math.floor((-halfX - left) / PLOT) - 1; i * PLOT + left < halfX + PLOT; i++) {
          const own = rolls(castleAt(row, depth, i), 6);
          const x = left + i * PLOT + (own[0] - 0.5) * 0.5;
          const y = offY + row * SHORE + lean * x + y0 + (own[1] - 0.5) * 0.24;
          if (Math.abs(x) > halfX + 2 * castleSize || y < -halfY - 0.8 || y > halfY + 2.6 * castleSize) continue;
          const size = castleSize * [0.92, 1.02, 0.84][depth];
          const k = i * 2 + depth * 3 + row;
          const kind = KINDS[wrap(k + Math.floor(firstCastle * 9), 9)];
          const at = wrap(k + Math.floor(firstTone * colors.length), colors.length);
          const parts = CASTLES[kind](show, { flag: colors[at], second: distinct(colors[at], [pale, show.gold, ink], 90), k });
          // What stands nearest to the sea goes first
          const water0 = line(x);
          const soaked = (y + 0.62 * size - water0 + 0.25) / 1.5;
          const order = parts.map(({ at: [px, py] }) => px * 0.3 * (own[2] < 0.5 ? 1 : -1) + py * 1.2);
          const [least, most] = [Math.min(...order), Math.max(...order)];
          things.push({ y: y + 0.1, draw: () => pen.at(x, y, size, (p) => {
            p.disc(withAlpha(look.ink, night ? 0.3 : 0.16), 0.4, 0.16, 1.9, 0.62);
            // The moat
            if (kind !== 4) {
              p.ball(shade, 0, 0.04, 1.86, 0.86);
              p.disc(lerpColor(water, pale, night ? 0.05 : 0.2), 0, 0.09, 1.78, 0.78);
              p.disc(shade, 0, 0.02, 1.62, 0.68);
              p.disc(show.sand, 0, -0.01, 1.6, 0.64);
              p.poly(lerpColor(show.brown, pale, 0.45), [[-0.46, 0.58], [-0.26, 0.6], [-0.28, 1.0], [-0.54, 0.97]]);
            }
            parts.map((part, j) => ({ part, wet: (order[j] - least) / (most - least || 1) > 1 - soaked })).sort((a, b) => a.part.at[1] - b.part.at[1]).forEach(({ part, wet }, j) => {
              if (wet && part.left) p.at(...part.at, 1, (q) => drawMound(q, show, part.left![0], part.left![1], j));
              else part.draw(p);
            });
          }, 0, own[3] < 0.5 && kind !== 1) });
          // The wave that has just arrived
          if (soaked > 0.12) things.push({ y: y + 0.12, draw: () => pen.at(x, y, size, (p) => {
            const n = 25;
            const rim = Array.from({ length: n }, (_, j) => {
              const [a, b] = polar(1.86, -0.25 + (j / (n - 1)) * (Math.PI + 0.5));
              return [a, b * 0.4 + 0.1, 0.17 + 0.1 * Math.abs(Math.sin(j * 1.7 + k))] as const;
            });
            const share = Math.min(1, 0.3 + soaked * 0.8);
            const some = rim.filter((_, j) => Math.abs(j / (n - 1) - 0.5) < share / 2);
            for (const [grow, tone] of [[0.04, deep(look, water, 0.35)], [0, foam]] as const) p.form(tone, (c) => {
              for (const [a, b, r] of some) {
                c.moveTo(a + r + grow, b);
                c.ellipse(a, b, r + grow, r * 0.7 + grow, 0, 0, TAU);
              }
            }, 0);
          }) });
          // Somebody is always at work here
          for (const [j, dx, dy] of [[0, -1.75, 0.62], [1, 1.85, 0.5], [2, 0.35, 1.0]] as const) {
            const mine = rolls(actorAt(row, depth, i, j), 5);
            const [ax, ay] = [x + dx * size + (mine[0] - 0.5) * 0.3, y + dy * size + (mine[1] - 0.5) * 0.2];
            const wade = ay > line(ax) + 0.12;
            if (mine[2] > defenders * (j === 2 ? 0.8 : 1) || ay > line(ax) + 0.75) continue;
            const m = kind === 4 && j === 0 ? 5 : wrap(k * 3 + j * 4 + Math.floor(firstActor * 9), 9);
            things.push({ y: ay, draw: () => pen.at(ax, ay, 0.98, (p) => {
              if (!wade) p.disc(withAlpha(look.ink, night ? 0.3 : 0.16), 0.08, 0.01, 0.42, 0.08);
              ACTORS[m](p, show, wearOf(look, wearAt(row, depth, i, j), beach, colors), k + j);
              if (wade) {
                p.disc(water, 0, 0.0, 0.42, 0.09);
                p.stroke(foam, 0.045, (c) => c.ellipse(0, -0.02, 0.4, 0.09, 0, 0, TAU));
              }
            }, 0, j === 0 ? false : mine[3] < 0.7) });
          }
        }
      }
    }
    things.sort((a, b) => a.y - b.y).forEach(({ draw }) => draw());
    ctx.restore();
  },
};
