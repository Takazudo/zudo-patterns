import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bowlSize', label: 'Bowl Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'porridge', label: 'Porridge', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'breakfast', label: 'Breakfast', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

interface Table extends Kit {
  at: (i: number) => string;
  on: (behind: string, i?: number) => string;
  oats: string;
  honey: string;
  berry: readonly string[];
  spoon: string;
}

// ── Bowls: the rim is an ellipse of 0.84 by 0.56 about the pen ─────────

const [WIDE, FLAT] = [0.84, 0.56];
const round = (r: number, a: number): Dot => [Math.cos(a) * WIDE * r, Math.sin(a) * FLAT * r];

/** Ornament between two circles of the rim */
type Rim = (pen: Pen, r0: number, r1: number, a: string, b: string) => void;
const turnBy = (count: number, draw: (a: number, i: number, share: number) => void) => {
  for (let i = 0; i < count; i++) draw((i * TAU) / count, i, TAU / count);
};
const patch = (pen: Pen, color: string, r0: number, r1: number, a0: number, a1: number) => pen.facet(color, round(r0, a0), round(r0, (a0 + a1) / 2), round(r0, a1), round(r1, a1), round(r1, (a0 + a1) / 2), round(r1, a0));
const RIMS: readonly Rim[] = [
  (pen, r0, r1, a) => turnBy(22, (t) => pen.disc(a, ...round((r0 + r1) / 2, t), (r1 - r0) * 0.27, (r1 - r0) * 0.2)),
  (pen, r0, r1, a, b) => turnBy(20, (t, i, s) => pen.facet(i % 2 ? a : b, round(r0, t), round(r1, t + s / 2), round(r0, t + s))),
  (pen, r0, r1, a) => turnBy(32, (t, i, s) => i % 2 && patch(pen, a, r0, r1, t, t + s)),
  (pen, r0, r1, a, b) => turnBy(28, (t, i, s) => {
    const mid = (r0 + r1) / 2;
    patch(pen, i % 2 ? a : b, r0, mid, t, t + s);
    patch(pen, i % 2 ? b : a, mid, r1, t, t + s);
  }),
  (pen, r0, r1, a) => pen.curve(a, (r1 - r0) * 0.24, Array.from({ length: 48 }, (_, i) => round(mix(r0, r1, i % 2 ? 0.22 : 0.78), (i * TAU) / 48)), true),
  (pen, r0, r1, a, b) => turnBy(18, (t, _, s) => {
    const mid = (r0 + r1) / 2;
    pen.facet(a, round(mid, t - s * 0.46), round(r1, t), round(mid, t + s * 0.46), round(r0, t));
    pen.disc(b, ...round(mid, t), (r1 - r0) * 0.13);
  }),
  (pen, r0, r1, a, b) => turnBy(20, (t, i, s) => {
    const [x, y] = round(mix(r0, r1, 0.5), t);
    pen.disc(i % 2 ? a : b, x, y, (r1 - r0) * 0.52, (r1 - r0) * 0.2, t + s * 2);
  }),
  (pen, _, r1, a, b) => turnBy(16, (t) => {
    const [x, y] = round(r1 - 0.075, t);
    pen.disc(a, x, y, 0.078, 0.056);
    pen.disc(b, x, y, 0.038, 0.028);
  }),
  (pen, r0, r1, a, b) => [0.18, 0.5, 0.82].forEach((t, i) => pen.stroke(i === 1 ? b : a, (r1 - r0) * 0.15, (c) => c.ellipse(0, 0, WIDE * mix(r0, r1, t), FLAT * mix(r0, r1, t), 0, 0, TAU))),
  (pen, r0, r1, a, b) => turnBy(14, (t, i) => {
    const [x, y] = round((r0 + r1) / 2, t);
    pen.facet(i % 2 ? a : b, ...Array.from({ length: 10 }, (_, n): Dot => {
      const [px, py] = polar((r1 - r0) * (n % 2 ? 0.18 : 0.42), n * 0.628 + t);
      return [x + px, y + py * 0.75];
    }));
  }),
  (pen, r0, r1, a, b) => turnBy(24, (t, i, s) => pen.line(i % 3 ? a : b, 0.03, round(r0 + 0.02, t), round(r1 - 0.02, t + s * 0.8))),
];

interface Bowl {
  glaze: string;
  inner: string;
  a: string;
  b: string;
  rim: number;
  side: number;
  /** How much is left in it, 0 to 1 */
  full: number;
  top: number;
  turn: number;
}

function drawBowl(pen: Pen, table: Table, { glaze, inner, a, b, rim, side, full, top, turn }: Bowl, inside?: (pen: Pen) => void) {
  const { look, oats, honey, berry } = table;
  // The outside, with bands
  const wall = (c: Ctx) => {
    c.moveTo(-WIDE, 0);
    c.bezierCurveTo(-WIDE, 0.42, -0.5, 0.74, -0.36, 0.8);
    c.quadraticCurveTo(0, 0.9, 0.36, 0.8);
    c.bezierCurveTo(0.5, 0.74, WIDE, 0.42, WIDE, 0);
    c.closePath();
  };
  pen.form(deep(look, glaze, 0.1), wall);
  pen.clip(wall, () => {
    for (const [y, w, tone] of [[0.17, 0.07, a], [0.3, 0.03, b]] as const) pen.stroke(tone, w, (c) => c.ellipse(0, y, WIDE * (1 - y * 0.24), FLAT, 0, 0, Math.PI));
    for (let i = 0; i < 9; i++) {
      const t = 0.35 + i * 0.305;
      const [x, y] = [Math.cos(t) * WIDE * 0.86, 0.08 + Math.sin(t) * FLAT * 0.92];
      if (side === 0) pen.disc(a, x, y, 0.05, 0.045);
      else if (side === 1) pen.facet(i % 2 ? a : b, [x - 0.08, y - 0.02], [x, y - 0.09], [x + 0.08, y - 0.02], [x, y + 0.05]);
      else if (side === 2) pen.line(b, 0.035, [x, y - 0.06], [x * 0.94, y + 0.05]);
    }
    pen.form(withAlpha(look.ink, 0.12), (c) => c.ellipse(0.62, 0.5, 0.42, 0.7, 0, 0, TAU), 0);
  });
  pen.form(glaze, (c) => c.ellipse(0, 0, WIDE, FLAT, 0, 0, TAU));
  RIMS[rim](pen, 0.77, 0.98, a, b);
  pen.form(deep(look, inner, 0.2), (c) => c.ellipse(0, 0, WIDE * 0.75, FLAT * 0.75, 0, 0, TAU), 0.02);
  pen.disc(inner, 0, 0.035, WIDE * 0.735, FLAT * 0.68);
  // Porridge
  const level = 0.42 + full * 0.28;
  const drop = (0.75 - level) * 0.3;
  pen.form(oats, (c) => c.ellipse(0, drop, WIDE * level, FLAT * level, 0, 0, TAU), 0.016);
  pen.stroke(deep(look, oats, 0.16), 0.028, (c) => {
    for (let i = 0; i <= 30; i++) {
      const r = level * (0.86 - i * 0.026);
      const [x, y] = round(r, turn + i * 0.42);
      c.lineTo(x, y + drop);
    }
  });
  const spot = (r: number, t: number): Dot => {
    const [x, y] = round(r * level, t);
    return [x, y + drop];
  };
  if (top === 0) for (let i = 0; i < 9; i++) pen.ball(berry[i % berry.length], ...spot(0.45 + (i % 3) * 0.18, turn + i * 2.4), 0.056, 0.048, 0, 0.014);
  else if (top === 1) {
    pen.stroke(honey, 0.06, (c) => {
      for (let i = 0; i <= 26; i++) c.lineTo(...spot(0.72 - i * 0.026, turn + i * 0.6));
    });
    pen.disc(light(look, honey, 0.5), ...spot(0.3, turn), 0.05, 0.03);
  } else if (top === 2) for (let i = 0; i < 6; i++) {
    const [x, y] = spot(0.56, turn + i * 1.047);
    pen.ball(light(look, table.tint(50, 84, 60), 0.35), x, y, 0.09, 0.062, 0, 0.014);
    for (const n of [0, 1, 2]) pen.disc(table.brown, x + (n - 1) * 0.024, y + (n % 2) * 0.012, 0.01);
  } else {
    pen.ball(light(look, honey, 0.4), ...spot(0.1, turn), 0.13, 0.085, 0.3, 0.016);
    for (let i = 0; i < 7; i++) pen.disc(table.brown, ...spot(0.66, turn + i * 0.9), 0.024, 0.02);
  }
  if (inside) {
    pen.at(0, 0, 1, inside);
    // The near wall hides what sits in the bowl
    const near = (c: Ctx) => {
      c.ellipse(0, 0, WIDE, FLAT, 0, 0, Math.PI);
      c.ellipse(0, 0, WIDE * 0.75, FLAT * 0.75, 0, Math.PI, 0, true);
      c.closePath();
    };
    pen.form(glaze, near, 0);
    pen.clip(near, () => RIMS[rim](pen, 0.77, 0.98, a, b));
    pen.stroke(deep(look, glaze, 0.72), pen.rim, (c) => c.ellipse(0, 0, WIDE, FLAT, 0, 0, Math.PI));
    pen.stroke(deep(look, glaze, 0.72), pen.rim * 0.8, (c) => c.ellipse(0, 0, WIDE * 0.75, FLAT * 0.75, 0, 0, Math.PI));
  }
}

const steam = (pen: Pen, color: string, x: number, y: number, high: number) => {
  for (const dx of [-0.2, 0, 0.2]) pen.curve(color, 0.045, [[x + dx, y], [x + dx + 0.07, y - high * 0.33], [x + dx - 0.05, y - high * 0.66], [x + dx + 0.04, y - high]]);
};

/** A wooden spoon from (0, 0) to the right, `long` units, its bowl at the end */
function drawSpoon(pen: Pen, { look, spoon }: Table, long: number) {
  pen.limb(spoon, [[0, 0], [long - 0.3, 0]], [0.045, 0.035]);
  pen.ball(spoon, long - 0.16, 0, 0.19, 0.12);
  pen.disc(deep(look, spoon, 0.2), long - 0.15, 0.01, 0.13, 0.075);
}

// ── Bears in dressing gowns: one unit high, feet at y = 0 ─────────

interface Bear {
  fur: string;
  dark: string;
  muzzle: string;
  gown: string;
  a: string;
  cloth: number;
  panda: boolean;
}
type Mien = 'smile' | 'hot' | 'cold' | 'sleep' | 'stern' | 'open';

function bearHead(pen: Pen, { look, line }: Table, { fur, dark, muzzle, panda }: Bear, mien: Mien, way = 0) {
  for (const s of [-1, 1]) {
    pen.ball(panda ? dark : fur, s * 0.17, -0.16, 0.085);
    pen.disc(panda ? deep(look, dark, 0.3) : muzzle, s * 0.17, -0.155, 0.045);
  }
  pen.ball(fur, 0, 0, 0.235, 0.205);
  if (panda) for (const s of [-1, 1]) pen.disc(dark, s * 0.095 + way * 0.03, -0.03, 0.062, 0.075, s * 0.5);
  pen.ball(muzzle, way * 0.06, 0.075, 0.115, 0.085, 0, 0.014);
  pen.ball(line, way * 0.075, 0.03, 0.044, 0.032, 0, 0);
  for (const s of [-1, 1]) {
    const x = s * 0.095 + way * 0.035;
    if (mien === 'sleep' || mien === 'hot') pen.arc(panda ? look.pale : line, 0.02, x, -0.04, 0.034, 0.2, Math.PI - 0.2);
    else {
      if (panda) pen.disc(look.pale, x, -0.03, 0.034);
      pen.disc(line, x, -0.03, 0.026);
      if (!panda) pen.disc(look.pale, x + 0.008, -0.038, 0.009);
    }
    if (mien === 'stern') pen.line(line, 0.024, [x + s * 0.045, -0.115], [x - s * 0.03, -0.08]);
  }
  const mx = way * 0.07;
  if (mien === 'open' || mien === 'hot') pen.ball(line, mx, 0.115, 0.034, 0.03, 0, 0);
  if (mien === 'hot') pen.ball(look.single ? look.pale : lerpColor(look.pale, '#e06060', 0.7), mx, 0.15, 0.03, 0.05, 0, 0.01);
  else if (mien === 'cold') pen.line(line, 0.017, [mx - 0.05, 0.11], [mx - 0.025, 0.095], [mx, 0.11], [mx + 0.025, 0.095], [mx + 0.05, 0.11]);
  else if (mien !== 'open') pen.arc(line, 0.017, mx, 0.08, 0.04, mien === 'stern' ? Math.PI + 0.5 : 0.3, mien === 'stern' ? TAU - 0.5 : Math.PI - 0.3);
}

function drawBear(pen: Pen, table: Table, bear: Bear, hands: readonly [Dot, Dot], mien: Mien, way = 0, held?: (pen: Pen) => void) {
  const { look, line } = table;
  const { fur, dark, gown, a, cloth, panda } = bear;
  const limbs = panda ? dark : fur;
  for (const s of [-1, 1]) {
    pen.limb(limbs, [[s * 0.11, -0.2], [s * 0.12, -0.05]], [0.09, 0.085]);
    pen.ball(limbs, s * 0.13, -0.035, 0.11, 0.06);
  }
  const robe = (c: Ctx) => traceSmooth(c, [[-0.13, -0.62], [0.13, -0.62], [0.26, -0.36], [0.27, -0.1], [0, -0.075], [-0.27, -0.1], [-0.26, -0.36]]);
  pen.form(gown, robe);
  pen.clip(robe, () => {
    if (cloth === 0) for (const x of [-0.24, -0.12, 0, 0.12, 0.24]) pen.line(a, 0.036, [x * 0.7, -0.64], [x * 1.1, -0.06]);
    else if (cloth === 1) for (let j = 0; j < 5; j++) for (let i = -2; i < 4; i++) pen.disc(a, (i - (j % 2) * 0.5) * 0.12, -0.58 + j * 0.115, 0.026);
    else if (cloth === 2) for (const y of [-0.52, -0.36, -0.2]) pen.line(a, 0.05, [-0.3, y], [0.3, y]);
    else if (cloth === 3) for (let j = 0; j < 4; j++) for (let i = -2; i < 3; i++) if ((i + j) % 2) pen.flat(a, i * 0.12, -0.6 + j * 0.13, 0.12, 0.13);
    pen.facet(light(look, fur, 0.3), [-0.075, -0.65], [0.075, -0.65], [0, -0.46]);
    pen.line(deep(look, gown, 0.35), 0.03, [0, -0.46], [0, -0.06]);
  });
  for (const s of [-1, 1]) pen.line(a, 0.045, [s * 0.09, -0.64], [0, -0.45]);
  pen.line(deep(look, gown, 0.35), 0.045, [-0.25, -0.33], [0.25, -0.33]);
  pen.line(deep(look, gown, 0.35), 0.03, [0.03, -0.33], [0.08, -0.2]);
  held?.(pen);
  hands.forEach((hand, i) => {
    const s = i ? 1 : -1;
    const from: Dot = [s * 0.17, -0.54];
    const joint = elbow(from, hand, 0.17, 0.17, s * (hand[1] < -0.7 ? 1 : -1) * -1);
    pen.limb(limbs, [between(joint, hand, 0.4), hand], [0.055, 0.06]);
    pen.limb(gown, [from, joint, between(joint, hand, 0.55)], [0.075, 0.07, 0.075]);
    pen.disc(line, hand[0], hand[1], 0);
  });
  pen.at(0, -0.8, 1, (p) => bearHead(p, table, bear, mien, way));
}

/** A clay pot, 0.7 wide */
const pot = (pen: Pen, tone: string, trim: string) => {
  pen.blob(tone, [[-0.34, 0.02], [-0.42, -0.26], [-0.32, -0.54], [0.32, -0.54], [0.42, -0.26], [0.34, 0.02]]);
  pen.curve(trim, 0.055, [[-0.39, -0.26], [0, -0.2], [0.39, -0.26]]);
  pen.box(tone, -0.36, -0.62, 0.72, 0.12, 0.05);
};

// scheme-mode: semantic — bg tints the wood, foregrounds for glaze and gowns
export const porridgeBowlBears: PatternGenerator = {
  name: 'porridge-bowl-bears',
  displayName: 'Porridge Bowl Bears',
  description:
    'The bears try every bowl: too hot, too cold, too small for a boat. One has fallen asleep inside, one bowl is guarded with a spoon, a girl with curls hides below the table, and the smallest eats from the pot while nobody looks.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bowlSize = getParam(options, paramDefs, 'bowlSize');
    const porridge = getParam(options, paramDefs, 'porridge');
    const breakfast = getParam(options, paramDefs, 'breakfast');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const kit = kitOf(look);
    const { tint } = kit;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.198, 36) * bowlSize;
    const [slideX, slideY, firstScene, firstPaint, firstRim, hue] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.024);

    const woodHue = pick([30, 24, 38, 18], hue);
    const planks = [0, 1, 2].map((i) => single ? lerpColor(ink, pale, night ? 0.14 + i * 0.045 : 0.6 + i * 0.05) : lerpColor(tint(woodHue, night ? 23 + i * 3.5 : 67 + i * 4, 42), bg, 0.06));
    const grain = night ? light(look, planks[2], 0.1) : deep(look, planks[0], 0.16);
    const table: Table = {
      ...kit,
      at: (i) => single ? lerpColor(ink, pale, [0.94, 0.3, 0.62, 0.16, 0.76][wrap(i, 5)]) : colorAt(kit, i + Math.floor(firstPaint * 30)),
      on: (behind, i = 0) => distinct(behind, [colorAt(kit, i + Math.floor(firstPaint * 30)), pale, kit.gold, kit.coal], 120),
      oats: single ? lerpColor(ink, pale, 0.86) : light(look, tint(40, 84, 40), 0.3),
      honey: single ? lerpColor(ink, pale, 0.56) : tint(40, 62, 82),
      berry: single ? [lerpColor(ink, pale, 0.3), lerpColor(ink, pale, 0.5)] : [tint(350, 46, 62), tint(232, 38, 46), tint(280, 40, 40)],
      spoon: single ? lerpColor(ink, pale, night ? 0.7 : 0.42) : night ? tint(34, 62, 40) : tint(24, 48, 44),
    };

    const PLACE = 2.72;
    const ROW = 1.94;
    const offX = (slideX - 0.5) * PLACE;
    const offY = (slideY - 0.5) * ROW;

    // The table: long planks with grain and knots
    const HIGH = 0.72;
    for (let j = Math.floor((-halfY - offY) / HIGH) - 1; offY + j * HIGH < halfY; j++) {
      const y = offY + j * HIGH;
      pen.flat(planks[wrap(j * 2, 3)], -halfX - 0.1, y, halfX * 2 + 0.2, HIGH);
      pen.line(deep(look, planks[0], 0.4), 0.026, [-halfX - 0.1, y], [halfX + 0.1, y]);
      for (let i = Math.floor((-halfX - offX) / 3) - 1; offX + i * 3 < halfX + 1; i++) {
        const [a, b, c] = rolls(placeAt(j, i, 8), 3);
        const x = offX + i * 3 + a * 0.8;
        for (const [n, t] of [0.2, 0.42, 0.66, 0.84].entries()) pen.curve(grain, 0.018, [[x - 0.4 + n * 0.2, y + HIGH * t], [x + 0.5, y + HIGH * (t + (b - 0.5) * 0.12)], [x + 1.3, y + HIGH * t], [x + 1.9 + n * 0.2, y + HIGH * (t + (c - 0.5) * 0.12)]]);
        for (const r of [0.13, 0.08, 0.035]) pen.stroke(grain, 0.018, (g) => g.ellipse(x + 2.3, y + HIGH * 0.5, r * 1.6, r, 0, 0, TAU));
        pen.line(deep(look, planks[0], 0.4), 0.02, [x + 2.75, y], [x + 2.75, y + HIGH]);
      }
    }

    for (let row = Math.floor((-halfY - offY) / ROW) - 1; offY + row * ROW - 1.5 < halfY; row++) {
      const base = offY + row * ROW;
      const shift = offX + wrap(row * 0.5, 1) * PLACE;
      const [from, to] = [Math.floor((-halfX - shift) / PLACE) - 1, Math.ceil((halfX - shift) / PLACE) + 1];
      // Spoons lie from bowl to bowl like paths; crumbs, berries and cloths between them
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i, 2), 8);
        const x = shift + (i + 0.5) * PLACE;
        if (Math.abs(x) > halfX + 1.8) continue;
        if (own[0] < 0.45) pen.at(x, base + 0.44, 1, (p) => {
          const tone = table.at(i + row * 2 + 1);
          p.poly(tone, [[-0.42, -0.2], [0.34, -0.26], [0.44, 0.16], [-0.34, 0.24]]);
          for (const t of [0.2, 0.5, 0.8]) p.line(table.on(tone, i), 0.03, between([-0.42, -0.2], [-0.34, 0.24], t), between([0.34, -0.26], [0.44, 0.16], t));
        });
        for (let n = 0; n < 5; n++) {
          const [a, b, c] = rolls(placeAt(row, i * 5 + n, 3), 3);
          if (c < breakfast * 0.9) pen.ball(c < 0.5 ? table.berry[n % table.berry.length] : table.oats, x + (a - 0.5) * 0.9, base + 0.2 + b * 0.7, c < 0.5 ? 0.055 : 0.035, undefined, 0, 0.014);
        }
        if (own[1] < 0.3 + breakfast * 0.5) pen.at(x - 0.95, base + (own[2] < 0.5 ? 0.3 : 0.62), 1, (p) => {
          p.at(0.03, 0.05, 1, (q) => q.disc(withAlpha(ink, 0.18), 0.95, 0.03, 0.95, 0.09));
          drawSpoon(p, table, 1.9);
        }, own[2] < 0.5 ? 0.1 : -0.12, false);
      }

      // Cubs have their own breakfast between the bowls
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i, 12), 8);
        const x = shift + (i + 0.5) * PLACE + (own[0] - 0.5) * 0.2;
        if (own[1] > breakfast * 0.8 || Math.abs(x) > halfX + 0.7) continue;
        const kind = Math.floor(own[2] * 5);
        const fur = single ? lerpColor(ink, pale, [0.4, 0.96, 0.66, 0.24, 0.52][kind]) : [tint(24, 44, 40), pale, tint(36, 64, 48), lerpColor(kit.coal, tint(24, 30, 20), 0.5), tint(16, 52, 44)][kind];
        const gown = distinct(fur, [table.at(i + row * 3), table.at(i + row * 3 + 2), table.at(i + row * 3 + 3)], 70);
        const cub: Bear = { fur, dark: kit.coal, muzzle: light(look, fur, 0.5), gown, a: table.on(gown, i + 1), cloth: Math.floor(own[3] * 5), panda: false };
        shadow(pen, x, base + 0.12, 0.3);
        pen.at(x, base + 0.11, 0.66, (p) => {
          const game = wrap(i + row * 2 + Math.floor(firstScene * 4), 4);
          if (game === 0) {
            // A berry as large as a ball
            drawBear(p, table, cub, [[0.22, -0.4], [0.36, -0.5]], 'smile', 1);
            p.ball(table.berry[i & 1], 0.52, -0.3, 0.27);
            p.disc(light(look, table.berry[i & 1], 0.5), 0.44, -0.4, 0.06, 0.045);
          } else if (game === 1) {
            // Rides on a spoon
            p.at(-0.7, -0.1, 1, (q) => drawSpoon(q, table, 1.5), -0.12);
            drawBear(p, table, cub, [[-0.3, -0.84], [0.3, -0.84]], 'open', 1);
          } else if (game === 2) {
            // Carries a bowl on the head
            drawBear(p, table, cub, [[-0.26, -0.98], [0.26, -0.98]], 'smile');
            p.at(0, -1.24, 0.5, (q) => drawBowl(q, table, { glaze: table.at(i + 4), inner: pale, a: table.on(table.at(i + 4), i), b: pale, rim: wrap(i + row, RIMS.length), side: 1, full: porridge, top: 0, turn: own[4] * 6 }));
          } else {
            // Still in the blanket
            drawBear(p, table, cub, [[0.08, -0.4], [-0.08, -0.36]], 'sleep');
            const sheet = table.on(gown, i + 2);
            p.blob(sheet, [[-0.3, -0.56], [-0.1, -0.5], [0.02, -0.3], [-0.04, 0.0], [-0.4, 0.02], [-0.38, -0.3]]);
            p.curve(light(look, sheet, 0.5), 0.04, [[-0.22, -0.46], [-0.16, -0.24], [-0.24, -0.04]]);
          }
        }, 0, own[5] < 0.5);
      }

      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i), 14);
        const x = shift + i * PLACE + (own[0] - 0.5) * 0.12;
        if (Math.abs(x) > halfX + 1.9) continue;
        const n = i * 5 + row * 3 + Math.floor(firstScene * 48);
        const scene = wrap(n, 12);
        const glaze = table.at(i * 2 + row * 3);
        const a = table.on(glaze, i * 2 + row * 3 + 1);
        const bowl: Bowl = {
          glaze,
          inner: lerpColor(pale, glaze, 0.22),
          a,
          b: distinct(glaze, [table.at(i * 2 + row * 3 + 3), light(look, glaze, 0.5), kit.gold, pale], 60),
          rim: wrap(i * 4 + row * 3 + Math.floor(firstRim * RIMS.length), RIMS.length),
          side: Math.floor(own[1] * 4),
          full: porridge * (0.7 + own[2] * 0.3),
          top: Math.floor(own[3] * 4),
          turn: own[4] * TAU,
        };
        const bearAt = (k: number): Bear => {
          const kind = Math.floor(own[5 + k] * 6);
          const fur = single
            ? lerpColor(ink, pale, [0.4, 0.96, 0.24, 0.66, 0.96, 0.52][kind])
            : [tint(24, 44, 40), pale, lerpColor(kit.coal, tint(24, 30, 20), 0.5), tint(36, 64, 48), pale, tint(16, 52, 44)][kind];
          const gown = distinct(fur, [table.at(n + k * 2 + 1), table.at(n + k * 2 + 2), table.at(n + k * 2 + 4)], 70);
          return { fur, dark: kit.coal, muzzle: light(look, fur, 0.5), gown, a: table.on(gown, n + k + 3), cloth: Math.floor(own[7 + k] * 5), panda: kind === 4 };
        };
        const bear = bearAt(0);
        const shows = own[9] < 0.12 + breakfast;
        const mirror = own[10] < 0.5;
        const ground = () => pen.disc(withAlpha(ink, 0.2), x + 0.05, base + 0.66, 0.92, 0.3);
        const plain = (inside?: (p: Pen) => void) => {
          ground();
          pen.at(x, base, 1, (p) => drawBowl(p, table, bowl, inside), 0, mirror);
        };
        /** Behind the bowl, or beside it */
        const behind = (draw: (p: Pen) => void, dx = 0, size = 1.06) => pen.at(x + (mirror ? -dx : dx), base - 0.22, size, draw, 0, mirror);
        const beside = (draw: (p: Pen) => void, dx = 0.92, size = 0.9, dy = 0.62) => {
          const bx = x + (mirror ? -dx : dx);
          shadow(pen, bx, base + dy, 0.34);
          pen.at(bx, base + dy, size, draw, 0, mirror);
        };
        const spoonUp = (px: number, py: number, turn: number, long = 0.8) => (p: Pen) => p.at(px, py, 1, (q) => drawSpoon(q, table, long), turn);
        const cloud = night ? pale : light(look, pale, 0.5);
        if (!shows) {
          plain();
          if (own[11] < 0.6) steam(pen, withAlpha(cloud, 0.85), x, base - 0.3, 0.6);
        } else if (scene === 0) {
          // Too hot
          behind((p) => drawBear(p, table, bear, [[-0.36, -0.86], [0.34, -0.9]], 'hot'));
          plain();
          steam(pen, cloud, x - 0.36, base - 0.24, 0.62);
          steam(pen, cloud, x + 0.4, base - 0.2, 0.56);
        } else if (scene === 1) {
          // Too cold
          behind((p) => {
            drawBear(p, table, { ...bear }, [[0.1, -0.44], [-0.1, -0.42]], 'cold');
            const wool = table.on(bear.gown, n + 2);
            p.limb(wool, [[-0.2, -0.62], [0, -0.57], [0.2, -0.62]], [0.06, 0.065, 0.06]);
            p.limb(wool, [[0.14, -0.6], [0.2, -0.34]], [0.055, 0.06]);
            for (const s of [-1, 1]) for (const y of [-0.76, -0.62]) p.line(cloud, 0.026, [s * 0.36, y], [s * 0.41, y + 0.05], [s * 0.36, y + 0.1]);
          });
          plain((p) => {
            for (const [cx, cy, r] of [[-0.3, -0.06, 0.12], [0.22, 0.1, 0.14], [0.1, -0.2, 0.09]]) for (let k = 0; k < 3; k++) p.line(kit.blue, 0.03, polar(r, k * 1.047, cx, cy), polar(-r, k * 1.047, cx, cy));
          });
        } else if (scene === 2) {
          // Too small for a boat
          plain((p) => {
            p.at(-0.02, 0.26, 1.04, (q) => drawBear(q, table, bear, [[0.24, -0.46], [0.34, -0.32]], 'smile', 1));
            p.at(0.12, -0.48, 1, (q) => drawSpoon(q, table, 1.36), 0.74);
          });
        } else if (scene === 3) {
          // Asleep inside
          plain((p) => {
            const sheet = table.at(n + 3);
            p.at(-0.3, -0.12, 1.1, (q) => bearHead(q, table, bear, 'sleep', 1), -0.45);
            p.blob(sheet, [[-0.18, 0.02], [0.0, -0.24], [0.36, -0.2], [0.58, 0.02], [0.44, 0.24], [0.02, 0.3]]);
            p.curve(table.on(sheet, n), 0.045, [[0.02, -0.14], [0.14, 0.04], [0.1, 0.24]]);
            p.curve(table.on(sheet, n), 0.045, [[0.24, -0.16], [0.36, 0.02], [0.3, 0.22]]);
            for (const [bx, by, r] of [[-0.5, -0.5, 0.04], [-0.6, -0.66, 0.06], [-0.52, -0.86, 0.08]]) p.ball(withAlpha(cloud, 0.85), bx, by, r, undefined, 0, 0.012);
          });
        } else if (scene === 4) {
          // On guard
          plain();
          beside((p) => {
            p.at(0.32, 0, 1, (q) => drawSpoon(q, table, 1.36), -Math.PI / 2);
            drawBear(p, table, bear, [[-0.26, -0.3], [0.32, -0.56]], 'stern');
          });
        } else if (scene === 5) {
          // A girl with curls below a small table
          pen.at(x, base + 0.62, 1, (p) => {
            shadow(p, 0, 0, 0.9);
            p.box(deep(look, table.spoon, 0.55), -0.6, -0.5, 1.2, 0.5, 0.02);
            drawPerson(p, { ...wearOf(look, wearAt(row, i), planks[0], kit.colors), child: true, style: 4, hat: 'bow', hair: single ? pale : tint(46, 68, 70) }, { hip: [0.0, -0.08], neck: [0.0, -0.3], hands: [[-0.14, -0.1], [0.06, -0.38]], feet: [[-0.2, 0], [0.2, 0]], legs: [1, -1], face: 0, mood: 'smile' });
            for (const lx of [-0.62, 0.62]) p.box(table.spoon, lx - 0.06, -0.62, 0.12, 0.64, 0.02);
            p.box(light(look, table.spoon, 0.16), -0.82, -0.74, 1.64, 0.15, 0.04);
            p.at(-0.3, -1.0, 0.42, (q) => drawBowl(q, table, bowl));
            p.at(0.42, -0.7, 0.8, (q) => drawBear(q, table, bear, [[-0.3, -0.5], [0.14, -0.44]], 'open', -1));
          }, 0, mirror);
        } else if (scene === 6) {
          // The smallest eats from the pot
          pen.at(x, base + 0.62, 1.16, (p) => {
            shadow(p, 0, 0.02, 0.8);
            const clay = table.at(n + 2);
            p.at(-0.12, -0.06, 1.06, (q) => {
              pot(q, clay, table.on(clay, n));
              q.disc(table.oats, 0, -0.6, 0.3, 0.05);
              q.limb(table.oats, [[0.26, -0.58], [0.34, -0.36]], [0.05, 0.035], 0.014);
            });
            p.at(-0.1, -0.5, 0.66, (q) => drawBear(q, table, bear, [[-0.2, -0.34], [0.2, -0.62]], 'smile', 1, spoonUp(0.24, -0.4, -1.2, 0.66)));
            p.box(clay, -0.5, -0.72, 0.76, 0.13, 0.05);
          }, 0, mirror);
        } else if (scene === 7) {
          // Honey, much honey
          behind((p) => {
            drawBear(p, table, bear, [[-0.24, -0.4], [0.34, -0.78]], 'smile', 1);
            p.at(0.46, -0.84, 0.62, (q) => pot(q, table.honey, pale), 1.9);
          });
          plain();
          pen.limb(table.honey, [[x + (mirror ? -0.72 : 0.72) * 0.42, base - 1.0], [x + (mirror ? -0.28 : 0.28), base - 0.6], [x + (mirror ? -0.2 : 0.2), base - 0.02]], [0.05, 0.04, 0.07], 0.014);
        } else if (scene === 8) {
          // One walks round on the rim and lays berries
          plain();
          beside((p) => {
            drawBear(p, table, bear, [[-0.36, -0.52], [-0.3, -0.36]], 'smile', -1);
            for (const [bx, by] of [[-0.4, -0.58], [-0.34, -0.66], [-0.28, -0.56]]) p.ball(table.berry[0], bx, by, 0.06, undefined, 0, 0.014);
          }, 0.86, 0.86);
        } else if (scene === 9) {
          // Two share
          for (const s of [-1, 1]) behind((p) => drawBear(p, table, bearAt(s > 0 ? 1 : 0), s > 0 ? [[-0.3, -0.5], [0.24, -0.36]] : [[-0.24, -0.36], [0.3, -0.5]], 'smile', -s, spoonUp(-s * 0.3, -0.42, s > 0 ? 2.2 : 0.94, 0.62)), s * 0.42, 0.92);
          plain();
        } else if (scene === 10) {
          // Just right
          behind((p) => {
            drawBear(p, table, bear, [[-0.22, -0.36], [0.2, -0.72]], 'smile', 0, spoonUp(0.26, -0.44, -1.7, 0.56));
            for (const [hx, hy, s] of [[-0.36, -0.98, 0.1], [0.42, -1.06, 0.075]]) p.form(kit.red, (c) => {
              c.moveTo(hx, hy + s);
              c.bezierCurveTo(hx - s * 1.6, hy - s * 0.2, hx - s * 0.7, hy - s * 1.2, hx, hy - s * 0.4);
              c.bezierCurveTo(hx + s * 0.7, hy - s * 1.2, hx + s * 1.6, hy - s * 0.2, hx, hy + s);
            });
          });
          plain();
        } else {
          // Leans over so far that the ears are in it
          plain();
          beside((p) => drawBear(p, table, bear, [[-0.4, -0.66], [-0.34, -0.5]], 'open', -1, spoonUp(-0.24, -0.6, -2.5, 0.7)), 0.8, 0.98, 0.5);
        }
      }
    }
    ctx.restore();
  },
};
