import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hairLength', label: 'Hair Length', min: 0.6, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'windForce', label: 'Wind Force', min: 0.3, max: 1.4, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'town', label: 'Town', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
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
const RUN: Pose = { hip: [0, -0.46], neck: [0.12, -0.78], hands: [[0.38, -0.68], [-0.2, -0.62]], feet: [[-0.34, -0.16], [0.24, -0.02]], face: 1, mood: 'open' };
/** On a seat at y = 0 */
const SIT: Pose = { hip: [0, -0.06], neck: [-0.02, -0.41], hands: [[0.22, -0.12], [0.2, -0.16]], feet: [[0.3, 0.32], [0.24, 0.34]], face: 1 };
const posed = (base: Pose, change: Partial<Pose>): Pose => ({ ...base, ...change });

/** A person with the feet at (x, y) */
const person = (pen: Pen, wear: Wear, x: number, y: number, size: number, pose: Pose, extra: Extras = {}, mirror = false) =>
  pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), 0, mirror);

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

// ── Hair ─────────

const HEAD = 0.42;

interface Lock {
  color: string;
  line: string;
  shine: string;
  trim: string;
  second: string;
  /** 0 straight, 1 waves, 2 curls, 3 a braid, 4 stripes, 5 ringlets, 6 many thin plaits, 7 zigzag */
  weave: number;
}

/** A band of hair in the wind, from (x, y) to the right, with three pointed ends */
function hairBand(stage: Stage, x: number, y: number, long: number, rise: number, blow: (x: number) => number, half: number): Band & { trace: (c: Ctx) => void } {
  const count = 15;
  const start = blow(x);
  const points = Array.from({ length: count }, (_, i): Dot => {
    const t = i / (count - 1);
    const s = Math.min(1, t * long * 0.62);
    return [x + t * long, y - rise * s * s * (3 - 2 * s) + (blow(x + t * long) - start) * Math.min(1, t * long * 0.8)];
  });
  const widths = points.map((_, i) => {
    const t = i / (count - 1);
    return half * (0.84 + 0.3 * Math.sin(Math.min(1, t * 1.7) * Math.PI)) * (1 - 0.5 * t ** 1.6);
  });
  const band = bandOf(points, widths, stage.pen.pixel > 60 ? 4 : 2);
  return {
    ...band,
    trace: (c) => {
      const steps = 26;
      for (let i = 0; i <= steps; i++) c.lineTo(...band.at((i / steps) * 0.78, -1));
      c.quadraticCurveTo(...band.at(0.86, -1), ...band.at(0.93, -0.72));
      c.quadraticCurveTo(...band.at(0.86, -0.42), ...band.at(0.8, -0.3));
      c.quadraticCurveTo(...band.at(0.92, -0.32), ...band.at(1, 0.1));
      c.quadraticCurveTo(...band.at(0.88, 0.14), ...band.at(0.78, 0.36));
      c.quadraticCurveTo(...band.at(0.86, 0.6), ...band.at(0.9, 0.98));
      c.quadraticCurveTo(...band.at(0.78, 1), ...band.at(0.7, 1));
      for (let i = 0; i <= steps; i++) c.lineTo(...band.at((1 - i / steps) * 0.7, 1));
      c.closePath();
    },
  };
}

function comb(pen: Pen, band: Band, lock: Lock) {
  const { at, long } = band;
  const { line, shine, trim, second } = lock;
  const fine = pen.pixel > 45;
  const strand = (color: string, width: number, v: (t: number) => number, from = 0, to = 1, n = 28) => pen.stroke(color, width, (c) => {
    for (let i = 0; i <= n; i++) {
      const t = mix(from, to, i / n);
      c.lineTo(...at(t, v(t)));
    }
  });
  const n = Math.round(long / 0.24);
  if (lock.weave === 0) for (let i = 0; i < (fine ? 9 : 4); i++) strand(i % 3 ? line : shine, i % 3 ? 0.022 : 0.035, () => -0.84 + (i * 1.68) / (fine ? 8 : 3), (i % 4) * 0.06, 0.96 - (i % 3) * 0.08);
  else if (lock.weave === 1) for (let i = 0; i < 6; i++) strand(i % 2 ? shine : line, i % 2 ? 0.045 : 0.026, (t) => -0.75 + i * 0.3 + Math.sin(t * long * 5.4 + i * 0.5) * 0.16, 0, 0.95, 44);
  else if (lock.weave === 2) for (let i = 0; i < n; i++) for (let k = 0; k < 4; k++) {
    const [px, py] = at((i + (k % 2 ? 0.5 : 0) + 0.2) / n, -0.75 + k * 0.5);
    pen.arc(k % 2 ? line : shine, 0.034, px, py, 0.085, k + i, k + i + 4.4);
  } else if (lock.weave === 3) {
    const parts = Math.round(long / 0.2);
    for (let i = 0; i < parts; i++) for (const s of [-1, 1]) pen.blob(i % 2 ? lock.color : light(pen.look, lock.color, 0.12), [at(i / parts, s * 1.04), at((i + 1.0) / parts, s * 0.96), at((i + 2.1) / parts, -s * 0.08), at((i + 1.1) / parts, -s * 0.12)], 0.03);
    pen.poly(trim, [at(0.8, -1.1), at(0.84, -1.1), at(0.84, 1.1), at(0.8, 1.1)], 0.02);
  } else if (lock.weave === 4) for (const [k, color] of [second, shine, trim].entries()) {
    const [a, b] = [-0.72 + k * 0.52, -0.42 + k * 0.52];
    pen.form(color, (c) => {
      for (let i = 0; i <= 28; i++) c.lineTo(...at(i / 28, a));
      for (let i = 28; i >= 0; i--) c.lineTo(...at(i / 28, b));
      c.closePath();
    }, 0);
  } else if (lock.weave === 5) for (let k = 0; k < 4; k++) {
    const v = -0.75 + k * 0.5;
    if (k) strand(line, 0.022, () => v - 0.25);
    for (let i = 0; i < n * 1.3; i++) pen.curve(i % 2 ? shine : line, 0.03, [at((i + 0.1) / n / 1.3, v - 0.2), at((i + 0.7) / n / 1.3, v), at((i + 0.3) / n / 1.3, v + 0.2)]);
  } else if (lock.weave === 6) for (let k = 0; k < 6; k++) {
    if (k) strand(line, 0.03, () => -1 + k * 0.333);
    for (let i = 1; i < n * 0.8; i++) pen.disc((i + k) % 3 ? line : trim, ...at((i + (k % 2) * 0.5) / n / 0.8, -0.83 + k * 0.333), (i + k) % 3 ? 0.02 : 0.045);
  } else for (let k = 0; k < 4; k++) pen.stroke(k % 2 ? shine : line, 0.034, (c) => {
    for (let i = 0; i <= n * 2; i++) c.lineTo(...at(i / n / 2, -0.75 + k * 0.5 + (i % 2 ? 0.14 : -0.14)));
  });
}

function paintHair(pen: Pen, band: ReturnType<typeof hairBand>, lock: Lock) {
  pen.form(lock.color, band.trace, 0.034);
  pen.clip(band.trace, () => comb(pen, band, lock));
}

// ── Heads in profile, looking to the left into the wind, with a radius of one ─────────

interface Face {
  skin: string;
  lock: Lock;
  mood: 'calm' | 'laugh' | 'wow';
  bald?: boolean;
  beard?: boolean;
  tache?: boolean;
  specs?: string;
  child?: boolean;
}

function profile(pen: Pen, { skin, lock, mood, bald, beard, tache, specs, child }: Face) {
  const { look } = pen;
  const nose = child ? -1.06 : -1.2;
  pen.form(skin, (c) => {
    c.moveTo(0.1, -1);
    c.bezierCurveTo(-0.5, -1.04, -0.92, -0.72, -0.92, -0.26);
    c.quadraticCurveTo(-0.92, -0.12, nose, 0.1);
    c.quadraticCurveTo(nose - 0.02, 0.24, -0.94, 0.24);
    c.quadraticCurveTo(-1.06, 0.36, -0.93, 0.42);
    c.quadraticCurveTo(-1.02, 0.54, -0.88, 0.58);
    c.quadraticCurveTo(-0.96, 0.84, -0.62, 0.92);
    c.quadraticCurveTo(-0.2, 0.96, 0.3, 0.66);
    c.bezierCurveTo(1.15, 0.5, 1.1, -1, 0.1, -1);
  });
  const feature = distinct(skin, [look.ink, look.pale], 55);
  pen.disc(lerpColor(skin, look.single ? look.ink : near(look, 8, 0.5), 0.26), -0.42, 0.3, 0.2, 0.16);
  if (mood === 'wow') {
    pen.disc(feature, -0.62, -0.08, 0.075, 0.11);
    pen.disc(feature, -0.86, 0.46, 0.09, 0.13);
  } else {
    pen.arc(feature, 0.075, -0.6, mood === 'laugh' ? 0.02 : -0.14, 0.15, mood === 'laugh' ? Math.PI + 0.2 : 0.25, mood === 'laugh' ? TAU - 0.2 : Math.PI - 0.25);
    if (mood === 'laugh') pen.form(feature, (c) => {
      c.moveTo(-0.98, 0.4);
      c.quadraticCurveTo(-0.7, 0.44, -0.52, 0.34);
      c.quadraticCurveTo(-0.6, 0.72, -0.92, 0.56);
    }, 0);
    else pen.curve(feature, 0.065, [[-0.95, 0.42], [-0.76, 0.46], [-0.6, 0.36]]);
  }
  const hair = bald ? deep(look, skin, 0.4) : lock.color;
  pen.curve(distinct(skin, [hair, feature], 40), 0.09, [[-0.78, -0.34], [-0.62, -0.42], [-0.44, -0.34]]);
  if (beard) pen.blob(lock.color, [[0.1, 0.2], [-0.1, 0.36], [-0.46, 0.52], [-0.9, 0.62], [-0.8, 1.0], [-0.3, 1.12], [0.2, 0.8]]);
  if (tache) pen.limb(lock.color, [[-1.0, 0.27], [-0.5, 0.34], [0.2, 0.16], [0.9, 0.3]], [0.07, 0.12, 0.09, 0.02]);
  pen.blob(skin, [[0.1, -0.06], [0.28, -0.12], [0.34, 0.1], [0.18, 0.3], [0.08, 0.16]]);
  pen.arc(deep(look, skin, 0.4), 0.05, 0.2, 0.06, 0.09, 2.6, 5.4);
  if (specs) {
    pen.disc(withAlpha(specs, 0.25), -0.62, -0.06, 0.26, 0.27);
    pen.stroke(specs, 0.08, (c) => c.ellipse(-0.62, -0.06, 0.26, 0.27, 0, 0, TAU));
    pen.line(specs, 0.08, [-0.36, -0.08], [0.1, -0.06]);
  }
}

/** The part of the hair that lies on the skull and meets the band behind it */
function scalp(pen: Pen, { lock }: Face, parting: number) {
  const shape = (c: Ctx) => {
    c.moveTo(-0.84, -0.6);
    c.bezierCurveTo(-0.6, -1.24, 0.3, -1.36, 0.86, -0.92);
    c.quadraticCurveTo(1.3, -0.3, 1.05, 0.72);
    c.quadraticCurveTo(0.7, 0.8, 0.42, 0.56);
    c.quadraticCurveTo(0.44, 0.1, 0.24, -0.2);
    c.quadraticCurveTo(-0.1, -0.24, -0.26, -0.6);
    c.quadraticCurveTo(-0.5, -0.62, -0.84, -0.6);
  };
  pen.form(lock.color, shape, 0);
  pen.stroke(deep(pen.look, lock.color, 0.72), 0.08, (c) => {
    c.moveTo(0.42, 0.56);
    c.quadraticCurveTo(0.44, 0.1, 0.24, -0.2);
    c.quadraticCurveTo(-0.1, -0.24, -0.26, -0.6);
    c.quadraticCurveTo(-0.5, -0.62, -0.84, -0.6);
    c.bezierCurveTo(-0.6, -1.24, 0.3, -1.36, 0.86, -0.92);
  });
  for (let i = 0; i < 4; i++) pen.curve(i % 2 ? lock.shine : lock.line, 0.055, [[-0.5 + i * 0.12, -0.72 + i * 0.08], [0.1, -0.98 + i * 0.22 + parting * 0.05], [0.95, -0.74 + i * 0.32]]);
}

// ── Things that fly along ─────────

const FLYERS: readonly ((pen: Pen, stage: Stage, color: string) => void)[] = [
  (pen, { look }, color) => { // A straw hat with a ribbon
    pen.ball(color, 0, 0.1, 0.62, 0.17);
    pen.blob(color, [[-0.3, 0.08], [-0.26, -0.26], [0, -0.34], [0.26, -0.26], [0.3, 0.08]]);
    pen.limb(distinct(color, [look.pale, look.ink]), [[-0.29, 0], [0, 0.07], [0.29, 0], [0.6, -0.1], [0.8, 0.04]], [0.05, 0.05, 0.05, 0.05, 0.02]);
  },
  (pen, _, color) => { // A comb
    pen.box(color, -0.5, -0.2, 1, 0.16, 0.06);
    for (let i = 0; i < 9; i++) pen.box(color, -0.47 + i * 0.106, -0.07, 0.055, 0.28, 0.02);
    pen.flat(color, -0.46, -0.12, 0.92, 0.08);
  },
  (pen, { look }, color) => { // A leaf
    pen.blob(color, [[-0.34, 0.1], [-0.05, -0.2], [0.36, -0.14], [0.08, 0.16]]);
    pen.line(deep(look, color, 0.4), 0.035, [-0.44, 0.16], [0.26, -0.1]);
  },
  (pen, { look }, color) => { // A bowler
    pen.ball(look.ink, 0, 0.12, 0.5, 0.12);
    pen.blob(look.ink, [[-0.32, 0.1], [-0.3, -0.22], [0, -0.36], [0.3, -0.22], [0.32, 0.1]]);
    pen.line(color, 0.1, [-0.31, 0.02], [0, 0.07], [0.31, 0.02]);
  },
  (pen, { look }, color) => { // Scissors
    for (const s of [-1, 1]) {
      pen.line(lerpColor(look.ink, look.pale, 0.62), 0.09, [-0.1, 0], [0.5, s * 0.16]);
      pen.arc(color, 0.09, -0.3, s * 0.16, 0.13, 0, TAU);
      pen.line(color, 0.08, [-0.2, s * 0.08], [-0.05, 0]);
    }
  },
];

// ── The parade ─────────

type Kind = 'plain' | 'nest' | 'barber' | 'sail' | 'bald' | 'dog' | 'granny' | 'beard' | 'child';
const PARADE: readonly Kind[] = ['nest', 'plain', 'dog', 'beard', 'child', 'sail', 'granny', 'barber', 'plain', 'bald', 'plain'];

interface Walker {
  stage: Stage;
  kind: Kind;
  wear: Wear;
  face: Face;
  high: boolean;
  own: readonly number[];
  long: number;
  /** The wind around this person; x counts from the person */
  blow: (x: number) => number;
}

const STRIDE: Pose = { hip: [0.03, -0.44], neck: [0.1, -0.79], hands: [[0.24, -0.5], [-0.1, -0.52]], feet: [[-0.16, 0], [0.17, -0.01]], face: -1, legs: [1, 1], arms: [-1, -1] };
const nothing = () => undefined;

function drawDogOfHair({ stage, face, long, blow }: Walker, pen: Pen) {
  const { look } = stage;
  const { lock } = face;
  for (const x of [-0.2, 0.05, 0.75, 1.0]) pen.limb(deep(look, lock.color, 0.25), [[x, -0.4], [x - 0.04, -0.03]], [0.08, 0.075]);
  paintHair(pen, hairBand(stage, -0.1, -0.62, long * 0.82, 0.12, blow, 0.48), lock);
  // Only a nose and a tongue look out
  pen.blob(lock.color, [[0.14, -1.08], [-0.24, -1.16], [-0.56, -0.92], [-0.6, -0.58], [-0.34, -0.32], [0.1, -0.24]], 0.034);
  pen.disc(lock.color, 0.08, -0.66, 0.24, 0.38);
  for (let i = 0; i < 5; i++) pen.curve(i % 2 ? lock.shine : lock.line, 0.03, [[-0.42 + i * 0.05, -0.98 + i * 0.13], [-0.1, -1.0 + i * 0.16], [0.3, -0.98 + i * 0.17]]);
  pen.blob(look.single ? look.pale : near(look, 350, 0.6), [[-0.6, -0.56], [-0.46, -0.52], [-0.4, -0.34], [-0.52, -0.28], [-0.6, -0.4]]);
  pen.ball(look.ink, -0.62, -0.7, 0.1, 0.075);
}

/** Hair that stays behind the next heads, then the person, then what lies on top */
function drawWalker(pen: Pen, walker: Walker): (pen: Pen) => void {
  const { stage, kind, wear, face, high, own, long, blow } = walker;
  const { look, coal, gold, red } = stage;
  if (kind === 'dog') {
    drawDogOfHair(walker, pen);
    return nothing;
  }
  const size = kind === 'child' ? 0.92 : 1.16;
  const [hx, hy] = [0.1 * size - 0.02, -0.79 * size - 0.33];
  const r = kind === 'child' ? HEAD * 0.94 : HEAD;
  const band = hairBand(stage, hx + 0.24, hy - 0.08, long, high ? 0.9 : -0.06, blow, r * 0.9);
  const hair = (p: Pen) => {
    if (kind === 'child') {
      for (const [dy, up] of [[0.1, 0.02], [-0.12, 0.42]]) paintHair(p, hairBand(stage, hx + 0.3, hy + dy, long * 0.72, up, blow, 0.17), { ...face.lock, weave: 3 });
    } else paintHair(p, band, face.lock);
    if (kind === 'nest') {
      const [x, y] = band.at(Math.min(0.5, 1.22 / long), -0.9);
      p.at(x, y, 0.46, (q) => {
        for (const s of [-1, 1]) q.at(s * 0.2, -0.1, 0.62, (b) => drawBird(b, s < 0 ? red : gold, look.pale, gold), 0, s > 0);
        q.blob(stage.brown, [[-0.62, -0.22], [0, -0.1], [0.62, -0.22], [0.44, 0.2], [0, 0.32], [-0.44, 0.2]]);
        for (let i = 0; i < 7; i++) q.line(light(look, stage.brown, 0.4), 0.04, [-0.5 + i * 0.13, -0.08], [-0.34 + i * 0.12, 0.18]);
      });
    }
  };
  if (!high && kind !== 'bald' && kind !== 'barber' && kind !== 'sail') hair(pen);
  shadow(pen, 0.05, 0.02, 0.5, 0.07);
  const cloth = { ...wear, hat: 'none' as const };
  const throat = (p: Pen, x: number, y: number) => p.limb(face.skin, [[x + 0.05, y], [x + 0.03, y + 0.42]], [0.12, 0.13]);
  const body = (pose: Partial<Pose>, extra: Extras = {}) => {
    // A coat and a scarf stream back too
    throat(pen, hx, hy);
    person(pen, { ...cloth, build: Math.max(1.15, cloth.build), sleeve: 0.95 }, 0, 0, size, posed(STRIDE, pose), {
      skull: nothing,
      ...extra,
      back: (p) => p.blob(deep(look, cloth.top, 0.14), [[-0.06, 0.06], [0.08, 0.05], [0.3, 0.2 + blow(1) * 0.2], [0.52, 0.22], [0.42, 0.42], [0.2, 0.44], [0.04, 0.4]]),
    });
  };
  const scarf = distinct(cloth.top, [cloth.hatColor, stage.gold, look.pale], 80);
  const head = (p: Pen) => p.at(hx, hy, r, (q) => {
    profile(q, face);
    if (!face.bald && kind !== 'barber') scalp(q, face, own[1]);
    q.limb(scarf, [[-0.24, 0.98], [0.2, 1.1], [0.62, 0.92]], [0.17, 0.2, 0.15]);
    if (kind === 'granny') for (const [x, y] of [[-0.3, -1.0], [0.2, -1.12], [0.7, -0.96]]) {
      q.box(face.lock.trim, x - 0.2, y - 0.12, 0.4, 0.25, 0.08);
      q.line(look.pale, 0.05, [x - 0.08, y - 0.1], [x - 0.08, y + 0.1]);
    }
  }, 0, false, 0.07);

  if (kind === 'sail') {
    // Her braid is the sail of a small cart
    const wood = light(look, stage.brown, 0.2);
    pen.line(deep(look, wood, 0.6), 0.09, [0.74, -0.3], [0.74, -2.2]);
    pen.line(wood, 0.06, [0.74, -0.3], [0.74, -2.2]);
    paintHair(pen, hairBand(stage, 0.2, -1.12, 0.9, 0.5, blow, 0.17), { ...face.lock, weave: 3 });
    const sail = (c: Ctx) => {
      c.moveTo(0.78, -2.16);
      c.quadraticCurveTo(1.9, -1.9, 2.0 + blow(2) * 0.3, -0.78);
      c.quadraticCurveTo(1.3, -0.5, 0.78, -0.62);
      c.closePath();
    };
    pen.form(face.lock.color, sail, 0.034);
    pen.clip(sail, () => {
      for (let i = 0; i < 6; i++) for (let k = 0; k < 8; k++) pen.blob((i + k) % 2 ? face.lock.color : light(look, face.lock.color, 0.18), [[0.7 + i * 0.25, -2.2 + k * 0.22], [0.98 + i * 0.25, -2.1 + k * 0.22], [0.98 + i * 0.25, -1.92 + k * 0.22], [0.7 + i * 0.25, -2.02 + k * 0.22]], 0.026);
    });
    pen.at(0, -0.36, 1, (p) => {
      throat(p, 0.05, -0.76);
      person(p, { ...cloth, sleeve: 0.95, build: 1.2, legs: 'trousers' }, 0.1, -0.02, 1, posed(SIT, { hands: [[0.3, -0.42], [0.26, -0.3]], feet: [[0.32, 0.12], [0.26, 0.14]], mood: 'laugh' }), { skull: nothing }, true);
      p.at(0.05, -0.76, 0.4, (q) => {
        profile(q, face);
        scalp(q, face, own[1]);
      }, 0, false, 0.07);
    });
    pen.poly(stage.at(3), [[-0.5, -0.42], [1.5, -0.42], [1.36, -0.12], [-0.36, -0.12]]);
    pen.line(look.pale, 0.05, [-0.38, -0.28], [1.38, -0.28]);
    for (const x of [-0.1, 1.08]) {
      pen.ball(coal, x, -0.1, 0.17);
      pen.disc(gold, x, -0.1, 0.07);
    }
    return nothing;
  }
  if (kind === 'barber') {
    // He runs after his work, with a lock of it still in reach
    const lock = { ...face.lock, weave: 0 };
    paintHair(pen, hairBand(stage, 0.62, -1.5, 1.35, 0.3, blow, 0.2), { ...lock, color: stage.tint(22, 40, 60), line: deep(look, stage.tint(22, 40, 60), 0.4), shine: light(look, stage.tint(22, 40, 60), 0.4) });
    throat(pen, 0.07, -1.16);
    person(pen, { ...cloth, build: 1.2, top: look.pale, low: coal, trim: red, cloth: 1, legs: 'trousers', sleeve: 0.95 }, 0, 0, 1.1, posed(RUN, { hands: [[0.42, -0.92], [0.4, -0.72]] }), {
      skull: nothing,
      held: [null, (p) => p.at(0.12, -0.03, 0.3, (q) => FLYERS[4](q, stage, red))],
    });
    pen.at(0.16, -1.17, 0.4, (q) => {
      profile(q, { ...face, mood: 'wow', tache: true });
      q.blob(face.lock.color, [[-0.5, -0.78], [0.2, -1.1], [0.9, -0.6], [0.94, 0.1], [0.4, 0.44], [0.3, -0.1], [-0.1, -0.4]]);
    }, 0, true, 0.07);
    return nothing;
  }
  if (kind === 'bald') {
    body({ hands: [[0.2, -0.5], [-0.26, -0.7]] }, { held: [null, (p) => {
      p.poly(gold, [[-0.045, -0.02], [0.045, -0.02], [0, 0.13]], 0.014);
      p.ball(look.single ? look.pale : near(look, 350, 0.7), 0, -0.05, 0.062, undefined, 0, 0.014);
      p.ball(look.pale, 0.01, -0.13, 0.05, undefined, 0, 0.014);
    }] });
    pen.at(0, 0, 1, head);
    // Only his tie flies
    pen.limb(red, [[0.05, -0.8], [0.4, -0.86 + blow(0.4) * 0.3], [0.86, -0.78 + blow(0.9) * 0.4]], [0.04, 0.07, 0.03]);
    return nothing;
  }
  body(own[2] < 0.5 ? {} : { hands: [[0.24, -0.5], [-0.2, -0.96]] });
  if (high) return (p) => {
    hair(p);
    head(p);
    if (kind === 'beard') paintHair(p, hairBand(stage, hx - 0.1, hy + 0.3, long * 0.5, -0.12, blow, 0.16), face.lock);
  };
  head(pen);
  if (kind === 'beard') paintHair(pen, hairBand(stage, hx - 0.1, hy + 0.34, long * 0.4, -0.12, blow, 0.17), face.lock);
  return nothing;
}

/** Houses with their heads drawn in, and trees that bow */
function townRow(pen: Pen, stage: Stage, x: number, own: readonly number[], paper: string, wind: number) {
  const { look } = stage;
  const wall = lerpColor(paper, stage.at(Math.floor(own[0] * 9)), look.single ? 0.16 : 0.3);
  const edge = lerpColor(wall, look.ink, 0.25);
  const [w, h] = [0.72 + own[1] * 0.4, 1.0 + own[2] * 0.6];
  const lean = 0.08 * wind;
  if (own[3] < 0.24) {
    pen.limb(edge, [[x, 0], [x + 0.05, -0.5], [x + 0.3 * wind, -1]], [0.05, 0.04, 0.03], 0);
    pen.blob(lerpColor(paper, stage.green, 0.45), [[x - 0.16, -0.8], [x + 0.1, -1.5], [x + 0.6 + wind * 0.3, -1.42], [x + 0.9 + wind * 0.3, -1.02], [x + 0.4, -0.72]], 0);
    return;
  }
  pen.form(wall, (c) => {
    c.moveTo(x - w / 2, 0);
    c.lineTo(x - w / 2 + lean, -h);
    c.lineTo(x + lean * 1.4, -h - 0.42);
    c.lineTo(x + w / 2 + lean, -h);
    c.lineTo(x + w / 2, 0);
    c.closePath();
  }, 0.02, edge);
  pen.poly(lerpColor(edge, stage.red, look.single ? 0 : 0.3), [[x - w / 2 + lean - 0.08, -h + 0.03], [x + lean * 1.4, -h - 0.48], [x + w / 2 + lean + 0.08, -h + 0.03]], 0);
  for (const [a, b] of [[-0.2, 0.3], [0.2, 0.3], [-0.2, 0.68], [0.2, 0.68]]) if (h > b + 0.3) pen.flat(lerpColor(wall, look.night ? stage.gold : look.ink, look.night ? 0.5 : 0.35), x + a * w - 0.08 + lean * 0.6, -h + b - 0.12, 0.16, 0.24, 0.02);
}

// scheme-mode: semantic — bg for the sky, foregrounds for coats and some of the hair
export const windyHairParade: PatternGenerator = {
  name: 'windy-hair-parade',
  displayName: 'Windy Hair Parade',
  description:
    'A storm goes through town and everyone has long hair: it streams from person to person, birds nest in it, a barber runs after his work, one uses her braid as a sail, a bald man enjoys his ice cream, and a dog is only hair.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const hairLength = getParam(options, paramDefs, 'hairLength');
    const wind = getParam(options, paramDefs, 'windForce');
    const town = getParam(options, paramDefs, 'town');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.166, 28);
    const [slideX, slideY, first, phase, hue] = rolls(forkRand(rand), 5);
    const stage = stageFor(ctx, options, colors, unit, 0.024);
    const { pen, halfX, halfY, look, tint } = stage;
    const { ink, pale, single, night } = look;

    const PLACE = 2.35;
    const ROW = 2.5;
    const [offX, offY] = [(slideX - 0.5) * PLACE, 1.15 + (slideY - 0.5) * 1.2];
    const order = orderOf(PARADE.length, first);
    const skies = [0, 1].map((i) => ground(stage, pick([[200, 180], [44, 200], [190, 340]], hue)[i], 82, 16, 40));
    const street = single ? lerpColor(ink, pale, night ? 0.26 : 0.72) : lerpColor(ground(stage, 30, 72, 28, 20), skies[0], 0.25);
    const wave = (row: number) => (x: number) => (Math.sin(x * 1.15 + phase * 6.3 + row * 1.9) * 0.2 + Math.sin(x * 2.3 + row) * 0.05) * wind;
    const tones = single
      ? [0.06, 0.5, 0.9, 0.3, 0.72, 0.16, 0.6, 0.98, 0.4].map((by) => lerpColor(ink, pale, by))
      : [tint(20, night ? 26 : 16, 30), tint(8, 48, 62), tint(44, 64, 62), lerpColor(ink, pale, 0.76), tint(24, 34, 48), stage.at(0), tint(16, 62, 58), lerpColor(pale, tint(44, 80), 0.25), stage.at(3), tint(280, 52, 45)];

    for (const row of placesIn(halfY, offY, ROW, 2.4)) {
      const base = offY + row * ROW;
      const shift = offX + wrap(row * 0.46, 1) * PLACE;
      const sky = skies[wrap(row, 2)];
      const gust = wave(row);
      pen.flat(sky, -halfX - 0.1, base - ROW + 0.26, halfX * 2 + 0.2, ROW);
      // The wind itself, and the town
      for (const i of placesIn(halfX, shift, 1.02, 0.8)) {
        const own = stage.own(4, row, i, 5);
        if (own[3] * 0.94 + 0.06 <= town * 1.1) pen.at(0, base - 0.28, 1, (p) => townRow(p, stage, shift + i * 1.02, [own[0], own[1], own[2], own[3] / Math.max(0.1, town * 1.1)], sky, wind));
      }
      for (const [k, dy] of [-1.95, -1.5, -0.75].entries()) for (const i of placesIn(halfX, shift, 3.1, 2.4)) {
        const [a, b] = stage.own(2, row, i, 20 + k);
        const x = shift + (i + a) * 3.1;
        pen.stroke(lerpColor(sky, pale, night ? 0.32 : 0.75), 0.05 + b * 0.05, (c) => {
          for (let s = 0; s <= 16; s++) c.lineTo(x + s * 0.12, base + dy + gust(x + s * 0.12) * 0.9);
          const [ex, ey] = [x + 1.92, base + dy + gust(x + 1.92) * 0.9];
          if (b < 0.5) c.arc(ex, ey - 0.13, 0.13, Math.PI / 2, -Math.PI, true);
        });
      }
      pen.form(street, (c) => c.rect(-halfX - 0.2, base - 0.28, halfX * 2 + 0.4, 0.56), 0.018);
      for (const i of placesIn(halfX, shift, 0.5, 0.4)) pen.line(deep(look, street, 0.16), 0.024, [shift + i * 0.5, base + 0.14], [shift + i * 0.5 + 0.26, base + 0.14]);

      const later: (() => void)[] = [];
      for (const i of placesIn(halfX, shift, PLACE, 6)) {
        const own = stage.own(7, row, i);
        const n = i + row * 4;
        const kind = PARADE[order[wrap(n, order.length)]];
        const x = shift + i * PLACE + (own[0] - 0.5) * 0.3;
        const long = (2.7 + own[3] * 1.7) * hairLength;
        if (x + long + 1 < -halfX) continue;
        const wear = stage.wearAt(i * 5 + row * 31, sky);
        const grey = kind === 'granny';
        let color = grey ? lerpColor(ink, pale, night ? 0.82 : 0.66) : tones[wrap(i * 4 + row * 3 + Math.floor(first * 40), tones.length)];
        if (Math.min(contrastRatio(color, sky), 9) < 1.25) color = distinct(sky, [tones[0], stage.at(n), pale, ink], 90);
        const lock: Lock = {
          color,
          line: lightness(color) < 2.6 ? light(look, color, 0.22) : deep(look, color, 0.34),
          shine: light(look, color, lightness(color) < 2.6 ? 0.4 : 0.45),
          trim: distinct(color, [stage.at(n + 1), stage.gold, pale], 90),
          second: distinct(color, [stage.at(n + 2), stage.red, pale, ink], 90),
          weave: kind === 'beard' ? 1 : wrap(i * 3 + row * 5, 8),
        };
        const walker: Walker = {
          stage,
          kind,
          wear: { ...wear, child: false },
          own,
          long,
          high: kind !== 'nest' && (wrap(i, 2) === 0 || own[4] < 0.2),
          blow: (dx) => gust(x + dx),
          face: {
            skin: wear.skin,
            lock,
            mood: own[5] < 0.45 ? 'laugh' : 'calm',
            bald: kind === 'bald',
            beard: kind === 'beard',
            child: kind === 'child',
            specs: grey || own[6] < 0.12 ? distinct(wear.skin, [stage.red, stage.coal, pale]) : undefined,
          },
        };
        if (contrastRatio(wear.skin, color) < 1.25) walker.face.lock.color = distinct(wear.skin, [tones[1], tones[2], pale, ink], 80);
        const top = { act: nothing as (pen: Pen) => void };
        pen.at(x, base, 1, (p) => {
          top.act = drawWalker(p, walker);
        });
        if (top.act !== nothing) later.push(() => pen.at(x, base, 1, top.act));
      }
      for (const draw of later) draw();
      for (const i of placesIn(halfX, shift, 1.25, 0.6)) {
        const [a, b, c, d] = stage.own(4, row, i, 6);
        if (c > 0.35 + wind * 0.35) continue;
        const x = shift + (i + a) * 1.25;
        const leaf = d < 0.56;
        const y = base + (leaf ? -2.0 + b * 1.9 : -0.14 + b * 0.2) + gust(x);
        pen.at(x, y, leaf ? 0.34 : 0.4, (p) => FLYERS[leaf ? 2 : pick([0, 1, 3, 4], (d - 0.56) / 0.44)](p, stage, leaf ? pick([stage.green, stage.gold, stage.red], a) : stage.at(i + row)), a * 1.6 - 0.8);
      }
    }
    ctx.restore();
  },
};
