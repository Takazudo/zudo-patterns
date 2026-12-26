import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'smokeSize', label: 'Smoke Size', min: 0.7, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'curls', label: 'Curls', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'kitchen', label: 'Kitchen', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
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

// ── Poses ─────────

const STAND: Pose = { hip: [0, -0.44], neck: [0, -0.78], hands: [[-0.2, -0.5], [0.2, -0.5]], feet: [[-0.08, 0], [0.08, 0]], face: 0 };
const CHEER: Pose = { hip: [0, -0.44], neck: [0, -0.78], hands: [[-0.24, -1.0], [0.24, -1.0]], feet: [[-0.1, 0], [0.1, 0]], face: 0, arms: [-1, 1], mood: 'laugh' };
const posed = (base: Pose, change: Partial<Pose>): Pose => ({ ...base, ...change });

/** A person with the feet at (x, y) */
const person = (pen: Pen, wear: Wear, x: number, y: number, size: number, pose: Pose, extra: Extras = {}, mirror = false) =>
  pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), 0, mirror);

/** Sits and looks at us */
function drawCat(pen: Pen, { look, tint }: Kit, fur: string, mark: string) {
  pen.limb(fur, [[0.2, -0.08], [0.5, -0.1], [0.52, -0.4]], [0.07, 0.07, 0.05]);
  pen.blob(fur, [[-0.28, 0], [-0.26, -0.36], [-0.12, -0.62], [0.12, -0.62], [0.26, -0.36], [0.28, 0]]);
  for (const s of [-1, 1]) pen.poly(fur, [[s * 0.28, -0.8], [s * 0.26, -1.12], [s * 0.05, -0.96]]);
  pen.ball(fur, 0, -0.76, 0.3, 0.25);
  for (const x of [-0.08, 0, 0.08]) pen.line(mark, 0.035, [x, -0.98], [x * 0.8, -0.88]);
  const eye = distinct(fur, [look.ink, look.pale], 90);
  for (const s of [-1, 1]) {
    pen.disc(eye, s * 0.12, -0.78, 0.03, 0.045);
    pen.arc(eye, 0.022, s * 0.045, -0.69, 0.045, 0.1, Math.PI - 0.1);
  }
  pen.disc(tint(350, 62), 0, -0.71, 0.03, 0.022);
  pen.line(deep(look, fur, 0.35), 0.022, [0, -0.02], [0, -0.22]);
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

// ── Smoke in flat tones ─────────

/** From thin to thick */
type Tones = readonly [string, string, string];
/** A thick line of smoke */
type Wisp = readonly [points: readonly Dot[], widths: readonly number[]];

const puff = (x: number, y: number, r: number): Wisp => [[[x - 0.01, y], [x + 0.01, y]], [r, r]];
/** A curl that rolls in, `way` is 1 or -1 */
const curl = (x: number, y: number, r: number, from: number, way: number, w = 0.1): Wisp => {
  const points = Array.from({ length: 8 }, (_, i) => polar(r * (1 - i * 0.115), from + way * i * 0.78, x, y));
  return [points, points.map((_, i) => w * (1 - i * 0.09))];
};

/** All wisps melt into one body: a thin rim, the body, and light from above */
function smoke(pen: Pen, tones: Tones, wisps: readonly Wisp[], rim = 0.075) {
  for (const [points, widths] of wisps) pen.limb(tones[0], points, widths.map((w) => w + rim), 0);
  for (const [points, widths] of wisps) pen.limb(tones[1], points, widths, 0);
  for (const [points, widths] of wisps) pen.limb(tones[2], points.map(([x, y]): Dot => [x - 0.03, y - 0.045]), widths.map((w) => Math.max(0.012, w - 0.075)), 0);
}

/** Lines inside the smoke */
const crease = (pen: Pen, tones: Tones, ...points: Dot[]) => pen.curve(tones[1], 0.05, points);

const look2 = (pen: Pen, x: number, y: number, shut = false, r = 0.055) => {
  if (shut) pen.arc(pen.look.ink, 0.045, x, y - 0.03, r * 1.5, 0.2, Math.PI - 0.2);
  else pen.disc(pen.look.ink, x, y, r, r * 1.25);
};

interface Shape {
  /** Curls at the edge are only there when there are many curls */
  body: readonly Wisp[];
  curls: readonly Wisp[];
  face?: (pen: Pen, tones: Tones, stage: Stage) => void;
}

/** A ring that we see a little from below. The bird flies through it. */
function ring(pen: Pen, tones: Tones, x: number, y: number, r: number, tilt: number, bird?: (pen: Pen) => void) {
  const at = (a: number): Dot => {
    const [dx, dy] = [Math.cos(a) * r, Math.sin(a) * r * 0.42];
    return [x + dx * Math.cos(tilt) - dy * Math.sin(tilt), y + dx * Math.sin(tilt) + dy * Math.cos(tilt)];
  };
  const part = (from: number, to: number, w: number): Wisp => {
    const points = Array.from({ length: 19 }, (_, i) => at(from + ((to - from) * i) / 18));
    return [points, points.map((_, i) => w * r * (1 + 0.13 * Math.sin(i * 0.9)))];
  };
  smoke(pen, tones, [part(Math.PI * 0.98, TAU + 0.06, 0.15)], 0.06);
  if (bird) pen.at(x, y - 0.02, 1, bird);
  smoke(pen, tones, [part(-0.04, Math.PI * 1.02, 0.2)], 0.06);
}

/** Each one is about two units wide and stands over (0, 0) */
const SHAPES: Record<'dragon' | 'cat' | 'elephant' | 'whale' | 'rabbit' | 'swan' | 'fish' | 'owl' | 'bear', Shape> = {
  dragon: {
    body: [
      [[[0, 0.1], [0.55, -0.25], [0.35, -0.75], [-0.25, -0.85], [-0.3, -1.3], [0.1, -1.55]], [0.14, 0.24, 0.3, 0.28, 0.2, 0.2]],
      [[[0.1, -1.58], [0.4, -1.55], [0.72, -1.4]], [0.23, 0.17, 0.11]],
      [[[0.15, -1.38], [0.42, -1.3], [0.62, -1.2]], [0.1, 0.08, 0.05]],
      [[[-0.2, -0.9], [-0.7, -1.4], [-1.05, -1.35]], [0.12, 0.1, 0.03]],
      [[[-0.2, -0.85], [-0.8, -1.05], [-1.1, -0.85]], [0.14, 0.1, 0.03]],
      [[[-0.1, -0.8], [-0.7, -0.75], [-0.88, -0.45]], [0.14, 0.1, 0.03]],
      [[[0, -1.7], [-0.2, -1.95]], [0.08, 0.02]], [[[0.16, -1.74], [0.08, -2.0]], [0.08, 0.02]],
    ],
    curls: [curl(0.8, -0.35, 0.24, 2.6, 1, 0.08), curl(0.95, -1.5, 0.15, 2.8, 1, 0.05)],
    face: (pen, tones, stage) => {
      look2(pen, 0.24, -1.62);
      pen.line(pen.look.ink, 0.045, [0.14, -1.76], [0.32, -1.7]);
      pen.blob(stage.red, [[0.68, -1.3], [0.92, -1.36], [1.18, -1.2], [1.0, -1.18], [1.12, -1.04], [0.86, -1.1]]);
      crease(pen, tones, [0.1, -0.62], [0.36, -0.52], [0.46, -0.3]);
    },
  },
  cat: {
    body: [
      [[[0, 0.1], [0, -0.3], [0, -0.75]], [0.42, 0.48, 0.34]],
      puff(0, -1.2, 0.46),
      [[[-0.3, -1.4], [-0.36, -1.78]], [0.17, 0.02]], [[[0.3, -1.4], [0.36, -1.78]], [0.17, 0.02]],
      [[[0.3, 0], [0.85, -0.1], [0.95, -0.55], [0.7, -0.75]], [0.14, 0.13, 0.12, 0.07]],
    ],
    curls: [curl(0.66, -0.92, 0.18, 1.2, -1, 0.07), curl(-0.62, -0.05, 0.2, 0.5, 1, 0.08)],
    face: (pen, tones, stage) => {
      for (const s of [-1, 1]) {
        look2(pen, s * 0.18, -1.22);
        pen.arc(pen.look.ink, 0.035, s * 0.07, -1.06, 0.07, 0.1, Math.PI - 0.1);
        for (const k of [0, 1]) pen.line(tones[0], 0.03, [s * 0.28, -1.06 + k * 0.08], [s * 0.58, -1.1 + k * 0.16]);
        crease(pen, tones, [s * 0.14, 0.1], [s * 0.16, -0.12], [s * 0.1, -0.3]);
      }
      pen.disc(stage.red, 0, -1.1, 0.05, 0.035);
    },
  },
  elephant: {
    body: [
      [[[0.75, -0.55], [0.3, -0.65], [-0.1, -0.7]], [0.44, 0.5, 0.36]],
      [[[0.05, -0.4], [0.0, 0.08]], [0.19, 0.17]], [[[0.86, -0.4], [0.86, 0.08]], [0.2, 0.17]], [[[0.42, -0.3], [0.44, 0.0]], [0.18, 0.16]],
      puff(-0.4, -1.05, 0.4),
      [[[-0.62, -0.95], [-0.95, -0.55], [-1.2, -0.75], [-1.12, -1.15]], [0.2, 0.14, 0.11, 0.08]],
    ],
    curls: [curl(-1.0, -1.32, 0.2, 2.4, 1, 0.06), curl(1.24, -0.75, 0.16, 2.2, 1, 0.05)],
    face: (pen, tones) => {
      look2(pen, -0.58, -1.14);
      pen.blob(tones[1], [[-0.32, -1.3], [0.02, -1.38], [0.22, -1.05], [0.06, -0.72], [-0.2, -0.78]], 0);
      pen.blob(tones[2], [[-0.24, -1.22], [0, -1.27], [0.13, -1.04], [0.02, -0.83], [-0.14, -0.86]], 0);
      crease(pen, tones, [0.24, -0.1], [0.24, -0.32], [0.3, -0.42]);
    },
  },
  whale: {
    body: [
      [[[-0.62, -0.75], [-0.2, -0.72], [0.4, -0.55], [0.85, -0.75], [1.05, -1.1]], [0.4, 0.5, 0.34, 0.16, 0.08]],
      [[[1.05, -1.1], [0.82, -1.36]], [0.09, 0.02]], [[[1.05, -1.1], [1.32, -1.3]], [0.09, 0.02]],
      [[[0, 0.1], [0.1, -0.25]], [0.12, 0.2]],
    ],
    curls: [curl(-0.64, -1.62, 0.2, 1.3, 1, 0.07), curl(-0.14, -1.6, 0.18, 1.9, -1, 0.07), puff(-0.4, -1.32, 0.06)],
    face: (pen, tones) => {
      look2(pen, -0.7, -0.82);
      pen.arc(pen.look.ink, 0.04, -0.9, -0.72, 0.16, 0.3, 1.8);
      for (const k of [0, 1, 2]) crease(pen, tones, [-0.86 + k * 0.08, -0.46 + k * 0.05], [-0.4, -0.38 + k * 0.05], [0.1, -0.42 + k * 0.06]);
    },
  },
  rabbit: {
    body: [
      [[[0.1, 0.05], [0.16, -0.35], [0.0, -0.62]], [0.38, 0.44, 0.28]],
      puff(-0.18, -0.98, 0.34),
      [[[-0.28, -1.2], [-0.42, -1.6], [-0.3, -1.95]], [0.12, 0.14, 0.05]], [[[-0.04, -1.22], [0.1, -1.6], [0.36, -1.82]], [0.12, 0.14, 0.05]],
      puff(0.62, -0.1, 0.18), [[[-0.24, -0.02], [-0.02, 0.06]], [0.13, 0.15]],
    ],
    curls: [curl(0.86, -0.28, 0.2, 2.8, 1, 0.07), curl(-0.62, -0.2, 0.2, 0.4, -1, 0.07)],
    face: (pen, tones, stage) => {
      for (const s of [-1, 1]) look2(pen, -0.22 + s * 0.13, -1.02);
      pen.disc(stage.red, -0.23, -0.9, 0.045, 0.032);
      pen.line(pen.look.ink, 0.03, [-0.23, -0.87], [-0.23, -0.8]);
      crease(pen, tones, [0.36, 0.06], [0.16, -0.1], [0.26, -0.34]);
    },
  },
  swan: {
    body: [
      [[[0.72, -0.5], [0.3, -0.3], [-0.2, -0.32], [-0.5, -0.55]], [0.14, 0.32, 0.34, 0.2]],
      [[[-0.5, -0.5], [-0.75, -0.9], [-0.42, -1.25], [-0.45, -1.62], [-0.72, -1.66]], [0.18, 0.12, 0.1, 0.12, 0.13]],
      [[[0.1, -0.5], [0.5, -0.9], [0.95, -1.0]], [0.24, 0.17, 0.03]], [[[0, -0.55], [0.3, -1.1], [0.72, -1.36]], [0.22, 0.14, 0.03]],
      [[[0.05, 0.1], [0, -0.1]], [0.12, 0.18]],
    ],
    curls: [curl(1.02, -0.4, 0.2, 2.9, 1, 0.07), curl(-0.72, -0.1, 0.18, 0.2, 1, 0.07)],
    face: (pen, tones, stage) => {
      look2(pen, -0.74, -1.7, false, 0.036);
      pen.facet(stage.red, [-0.84, -1.72], [-1.12, -1.56], [-0.82, -1.58]);
      crease(pen, tones, [0.0, -0.4], [0.36, -0.62], [0.66, -0.72]);
    },
  },
  fish: {
    body: [
      [[[-0.7, -0.8], [-0.25, -0.8], [0.25, -0.78], [0.62, -0.78]], [0.24, 0.48, 0.38, 0.12]],
      [[[0.6, -0.78], [1.05, -1.2]], [0.13, 0.05]], [[[0.6, -0.78], [1.05, -0.38]], [0.13, 0.05]],
      [[[-0.2, -1.2], [0.12, -1.48]], [0.16, 0.03]], [[[0, 0.1], [0.05, -0.3]], [0.11, 0.18]],
    ],
    curls: [curl(-1.12, -1.35, 0.13, 1, 1, 0.045), curl(-1.28, -1.7, 0.09, 1, 1, 0.035), curl(1.2, -0.8, 0.14, 2, 1, 0.05)],
    face: (pen, tones) => {
      look2(pen, -0.56, -0.9);
      pen.arc(pen.look.ink, 0.04, -0.86, -0.72, 0.12, 0.1, 1.5);
      for (const [x, y] of [[-0.1, -1.0], [-0.1, -0.7], [0.18, -0.86], [0.18, -0.6]]) pen.arc(tones[1], 0.05, x, y, 0.14, -1.3, 1.3);
    },
  },
  owl: {
    body: [
      [[[0, 0.02], [0, -0.45], [0, -1.05]], [0.3, 0.52, 0.5]],
      [[[-0.32, -1.35], [-0.5, -1.72]], [0.16, 0.02]], [[[0.32, -1.35], [0.5, -1.72]], [0.16, 0.02]],
      [[[-0.45, -0.85], [-0.8, -0.45], [-0.68, -0.05]], [0.16, 0.14, 0.03]], [[[0.45, -0.85], [0.8, -0.45], [0.68, -0.05]], [0.16, 0.14, 0.03]],
    ],
    curls: [curl(-0.98, -0.85, 0.17, 0.4, -1, 0.06), curl(0.98, -0.85, 0.17, 2.7, 1, 0.06)],
    face: (pen, tones, stage) => {
      for (const s of [-1, 1]) {
        pen.disc(tones[0], s * 0.22, -1.12, 0.23);
        pen.disc(stage.gold, s * 0.22, -1.12, 0.15);
        look2(pen, s * 0.21, -1.11, false, 0.07);
      }
      pen.facet(stage.red, [-0.07, -1.0], [0.07, -1.0], [0, -0.82]);
      for (let k = 0; k < 5; k++) pen.arc(tones[1], 0.05, -0.2 + (k % 3) * 0.2 + (k > 2 ? 0.1 : 0), k > 2 ? -0.3 : -0.52, 0.09, 0.1, Math.PI - 0.1);
    },
  },
  bear: {
    body: [
      [[[0.75, -0.35], [0.25, -0.5], [-0.3, -0.4]], [0.36, 0.52, 0.36]],
      puff(-0.6, -0.5, 0.38), puff(-0.86, -0.86, 0.13), puff(-0.36, -0.9, 0.13),
      [[[-0.75, -0.05], [-0.25, 0.02], [0.2, 0.02]], [0.14, 0.15, 0.13]], puff(1.06, -0.42, 0.13),
    ],
    curls: [curl(-0.2, -1.3, 0.13, 1.4, 1, 0.045), curl(0.06, -1.6, 0.18, 1.4, 1, 0.055), curl(1.1, -0.86, 0.16, 2.2, 1, 0.05)],
    face: (pen, tones) => {
      for (const s of [-1, 1]) look2(pen, -0.62 + s * 0.15, -0.56, true, 0.05);
      pen.ball(tones[1], -0.62, -0.38, 0.15, 0.11, 0, 0);
      pen.disc(pen.look.ink, -0.62, -0.43, 0.06, 0.042);
      crease(pen, tones, [0.62, 0.02], [0.4, -0.2], [0.56, -0.5]);
    },
  },
};

// ── The kitchen. Fires stand on y = 0. Each one says where its smoke comes out. ─────────

function flames(pen: Pen, stage: Stage, x: number, y: number, size: number) {
  pen.blob(stage.red, [[x - 0.24 * size, y], [x - 0.2 * size, y - 0.2 * size], [x - 0.1 * size, y - 0.12 * size], [x, y - 0.36 * size], [x + 0.1 * size, y - 0.14 * size], [x + 0.2 * size, y - 0.22 * size], [x + 0.24 * size, y]]);
  pen.blob(stage.gold, [[x - 0.12 * size, y], [x - 0.02 * size, y - 0.2 * size], [x + 0.12 * size, y]], 0);
}

const FIRES: readonly { out: Dot; draw: (pen: Pen, stage: Stage, color: string) => void }[] = [
  { // A cauldron
    out: [0, -0.72],
    draw: (pen, stage, color) => {
      for (const s of [-1, 1]) pen.limb(stage.brown, [[s * -0.2, 0], [s * 0.2, -0.05]], [0.06, 0.06]);
      flames(pen, stage, 0, -0.04, 1);
      pen.blob(color, [[-0.42, -0.62], [-0.44, -0.34], [-0.2, -0.16], [0.2, -0.16], [0.44, -0.34], [0.42, -0.62]]);
      pen.ball(light(pen.look, color, 0.3), 0, -0.63, 0.44, 0.09);
      pen.ball(stage.gold, 0, -0.63, 0.35, 0.055);
      for (const s of [-1, 1]) pen.arc(stage.coal, 0.04, s * 0.45, -0.46, 0.08, 0, TAU);
    },
  },
  { // A clay oven
    out: [0.1, -1.0],
    draw: (pen, stage, color) => {
      pen.box(deep(pen.look, color, 0.14), 0.0, -1.0, 0.2, 0.4, 0.03);
      pen.form(color, (c) => {
        c.moveTo(-0.56, 0);
        c.bezierCurveTo(-0.6, -0.98, 0.6, -0.98, 0.56, 0);
        c.closePath();
      });
      pen.box(stage.coal, -0.24, -0.4, 0.48, 0.4, [0.24, 0.24, 0, 0]);
      flames(pen, stage, 0, 0, 0.8);
      for (const [x, y] of [[-0.36, -0.36], [0.36, -0.4], [-0.12, -0.6]]) pen.disc(light(pen.look, color, 0.4), x, y, 0.05);
    },
  },
  { // An iron stove with a pipe
    out: [0.32, -1.16],
    draw: (pen, stage, color) => {
      pen.limb(stage.coal, [[0.32, -0.5], [0.32, -1.08]], [0.075, 0.075]);
      pen.box(stage.coal, 0.2, -1.17, 0.24, 0.08, 0.03);
      for (const x of [-0.34, 0.34]) pen.line(stage.coal, 0.07, [x, -0.1], [x, 0]);
      pen.box(color, -0.48, -0.62, 0.96, 0.54, 0.06);
      pen.box(stage.coal, -0.54, -0.68, 1.08, 0.1, 0.04);
      pen.box(stage.coal, -0.36, -0.46, 0.38, 0.28, 0.05);
      flames(pen, stage, -0.17, -0.2, 0.6);
      for (const y of [-0.44, -0.28]) pen.disc(stage.gold, 0.26, y, 0.05);
      pen.box(stage.at(3), -0.34, -0.9, 0.42, 0.22, 0.05);
      pen.box(stage.at(3), -0.38, -0.94, 0.5, 0.06, 0.03);
    },
  },
];

type Smoky = keyof typeof SHAPES | 'one' | 'two' | 'three';
interface Dish {
  smoke: Smoky;
  /** What the cook does */
  pose: Pose;
  tool: 'ladle' | 'spoon' | 'pan' | 'plate' | 'none';
  child?: boolean;
}

const STIR = posed(STAND, { face: 1, neck: [0.05, -0.77], hands: [[0.44, -0.76], [0.36, -0.64]] });
const DISHES: readonly Dish[] = [
  { smoke: 'one', pose: posed(STAND, { face: 1, hands: [[0.2, -0.72], [-0.2, -0.46]], arms: [1, -1], mood: 'shut' }), tool: 'spoon' },
  { smoke: 'dragon', pose: posed(STAND, { face: 1, hands: [[0.2, -0.96], [-0.24, -0.96]], arms: [1, -1], mood: 'open' }), tool: 'pan' },
  { smoke: 'two', pose: posed(STAND, { face: 1, hands: [[0.34, -0.56], [-0.26, -1.02]], mood: 'laugh' }), tool: 'plate' },
  { smoke: 'cat', pose: posed(CHEER, { face: 1, hands: [[0.24, -0.96], [-0.2, -0.98]] }), tool: 'ladle', child: true },
  { smoke: 'elephant', pose: STIR, tool: 'ladle' },
  { smoke: 'three', pose: posed(STIR, { mood: 'puff' }), tool: 'ladle' },
  { smoke: 'whale', pose: posed(STAND, { face: 1, nod: -0.3, hands: [[0.3, -0.92], [-0.18, -0.46]], mood: 'laugh' }), tool: 'ladle' },
  { smoke: 'rabbit', pose: STIR, tool: 'ladle' },
  { smoke: 'one', pose: posed(STAND, { face: 1, hands: [[0.36, -0.58], [0.34, -0.5]], mood: 'smile' }), tool: 'pan' },
  { smoke: 'swan', pose: posed(STIR, { mood: 'shut' }), tool: 'ladle' },
  { smoke: 'fish', pose: posed(STAND, { face: 1, hands: [[0.22, -0.74], [-0.18, -0.46]], mood: 'puff' }), tool: 'spoon' },
  { smoke: 'owl', pose: posed(STAND, { face: 1, nod: -0.35, hands: [[0.1, -0.9], [-0.2, -0.48]], mood: 'open' }), tool: 'spoon' },
  { smoke: 'bear', pose: posed(STIR, { mood: 'sleep' }), tool: 'ladle' },
];

function tool(pen: Pen, stage: Stage, kind: Dish['tool'], color: string) {
  if (kind === 'ladle') {
    pen.line(stage.coal, 0.036, [-0.1, -0.24], [0.16, 0.14]);
    pen.blob(stage.gold, [[0.08, 0.14], [0.27, 0.1], [0.26, 0.24], [0.13, 0.26]]);
  } else if (kind === 'spoon') {
    pen.line(stage.brown, 0.036, [-0.05, 0.14], [0.02, -0.14]);
    pen.ball(stage.brown, 0.03, -0.19, 0.05, 0.075, 0.2);
  } else if (kind === 'pan') {
    pen.line(stage.coal, 0.05, [0, 0], [0.2, -0.02]);
    pen.box(stage.coal, 0.2, -0.08, 0.36, 0.13, [0.02, 0.02, 0.06, 0.06]);
    pen.ball(stage.gold, 0.38, -0.09, 0.13, 0.045);
  } else if (kind === 'plate') {
    pen.ball(pen.look.pale, 0.12, -0.03, 0.26, 0.05);
    for (const [x, y] of [[0, -0.1], [0.14, -0.13], [0.25, -0.1]]) pen.ball(color, x, y, 0.08, 0.065);
  }
}

/** What stands or hangs beside the fire */
const THINGS: readonly ((pen: Pen, stage: Stage) => void)[] = [
  (pen, stage) => {
    // A basket with vegetables
    for (const [x, color] of [[-0.14, stage.red], [0.02, stage.green], [0.16, stage.gold]] as const) pen.ball(color, x, -0.3, 0.12, 0.12);
    pen.box(stage.brown, -0.28, -0.26, 0.56, 0.26, [0.03, 0.03, 0.1, 0.1]);
    for (const x of [-0.14, 0, 0.14]) pen.line(deep(pen.look, stage.brown, 0.4), 0.025, [x, -0.24], [x, -0.03]);
  },
  (pen, stage) => {
    // A goat has come to taste
    drawGoat(pen, stage, pen.look.pale);
  },
  (pen, stage) => {
    // Bowls, one on the other
    for (const k of [0, 1, 2, 3]) pen.blob(stage.at(k), [[-0.2, -0.13 - k * 0.12], [0.2, -0.13 - k * 0.12], [0.12, 0 - k * 0.12], [-0.12, 0 - k * 0.12]]);
  },
  (pen, stage) => drawCat(pen, stage, stage.gold, pen.look.pale),
  (pen, stage) => {
    // Wood for the fire
    for (const [x, y] of [[-0.18, -0.1], [0.06, -0.1], [0.3, -0.1], [-0.06, -0.29], [0.18, -0.29]]) {
      pen.disc(stage.brown, x, y, 0.115);
      pen.disc(light(pen.look, stage.brown, 0.5), x, y, 0.065);
    }
  },
];

// scheme-mode: semantic — slopes from bg and dark tones, smoke from the palest colour, foregrounds for the kitchen
export const smokeRingCooks: PatternGenerator = {
  name: 'smoke-ring-cooks',
  displayName: 'Smoke Ring Cooks',
  description:
    'In a kitchen on the mountain the cooks speak with smoke: a ring means soup, two mean guests, a dragon means that it has burned, birds fly through the rings, and a small cook has made a perfect cat and nobody has seen it.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const smokeSize = getParam(options, paramDefs, 'smokeSize');
    const curls = getParam(options, paramDefs, 'curls');
    const kitchen = getParam(options, paramDefs, 'kitchen');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.15, 27);
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const stage = stageFor(ctx, options, colors, unit, 0.026);
    const { pen, halfX, halfY, look, tint, own: rollAt } = stage;
    const { ink, pale, single, night } = look;

    const PLACE = 3.05;
    const ROW = 3.75;
    const [offX, offY] = [(slideX - 0.5) * PLACE, (slideY - 0.5) * ROW];
    const order = orderOf(DISHES.length, first);
    const hues = pick([[215, 262, 190], [262, 335, 220], [172, 215, 150], [225, 190, 285]] as const, hue);
    const slopeOf = (row: number) => {
      const k = wrap(row, 3);
      return single ? lerpColor(ink, pale, [0.1, 0.2, 0.15][k]) : lerpColor(tint(hues[k], night ? 24 : 38, 36), ink, night ? 0.1 : 0.04);
    };
    const stone = single ? lerpColor(ink, pale, 0.46) : tint(28, night ? 40 : 58, 26);
    pen.flat(slopeOf(-1), -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (const row of placesIn(halfY, offY, ROW, 3.2)) {
      const y = offY + row * ROW;
      const shift = offX + wrap(row, 2) * PLACE * 0.5;
      const columns = placesIn(halfX, shift, PLACE, 1.9);
      const slope = slopeOf(row);
      /** Every second pair of kitchens stands a step higher */
      const lift = (i: number) => (wrap(i + row, 4) < 2 ? 0 : 0.34);
      // The slope behind this kitchen, with fir trees
      const ridge = (x: number) => -3.02 + Math.sin(x * 0.9 + row * 2) * 0.1 + Math.sin(x * 2.1 + row) * 0.05;
      pen.form(slope, (c) => {
        c.moveTo(-halfX - 1, y + 0.1);
        for (let x = -halfX - 1; x < halfX + 1.3; x += 0.3) c.lineTo(x, y + ridge(x));
        c.lineTo(halfX + 1.3, y + 0.1);
        c.closePath();
      });
      for (const i of placesIn(halfX, shift + PLACE * 0.5, PLACE, 0.8)) for (const [dx, up, size] of [[-0.24, -0.9, 0.62], [0.16, -0.7, 0.8], [0.02, -2.3, 0.4]] as const) {
        const x = shift + (i + 0.5) * PLACE + dx;
        for (const k of [0, 1, 2]) pen.poly(lerpColor(slope, ink, 0.2 + k * 0.03), [[x - 0.32 * size, y + up + (0.7 - k * 0.3) * size], [x, y + up + (0.1 - k * 0.3) * size], [x + 0.32 * size, y + up + (0.7 - k * 0.3) * size]], 0);
      }

      // Smoke of other kitchens drifts by
      for (const i of placesIn(halfX, shift + PLACE * 0.5, PLACE, 1.4)) {
        const own = rollAt(5, row, i, 8);
        if (own[0] > curls * 1.1) continue;
        const [way, x, tall] = [own[1] < 0.5 ? -1 : 1, shift + (i + 0.5) * PLACE + (own[2] - 0.5) * 0.3, 1.75 + own[3] * 0.35];
        const far = [0.16, 0.3, 0.42].map((by) => lerpColor(slope, pale, by)) as [string, string, string];
        const head = curl(x + way * 0.02, y - tall - 0.42, 0.34, Math.PI / 2 + way * 0.5, -way, 0.13);
        smoke(pen, far, [[[[x - way * 0.1, y - 0.5], [x + way * 0.26, y - 0.95], [x - way * 0.3, y - 1.4], [x - way * 0.1, y - tall], head[0][0]], [0.05, 0.12, 0.16, 0.15, 0.13]], head, ...(own[4] < curls ? [curl(x + way * 0.4, y - 1.38, 0.19, Math.PI / 2 + way * 1.2, way, 0.075)] : [])]);
      }

      for (const i of columns) {
        const own = rollAt(12, row, i);
        const dish = DISHES[order[wrap(i + row * 4, DISHES.length)]];
        const mirror = own[0] < 0.5;
        const n = i * 5 + row * 3;
        const fire = FIRES[wrap(n, FIRES.length)];
        const color = distinct(slope, [distinct(stage.coal, [stage.at(n), stage.gold], 60), stage.gold, pale], 70);
        const mist = single ? pale : lerpColor(pale, tint(pick([20, 200, 50, 330, 140], own[1]), 78, 50), 0.4);
        const tones: Tones = [lerpColor(slope, mist, 0.4), lerpColor(slope, mist, 0.72), lerpColor(mist, pale, 0.5)];
        const x = shift + i * PLACE + (own[2] - 0.5) * 0.2;
        const [ox, oy] = [fire.out[0] + 0.3, fire.out[1]];
        pen.at(x, y - lift(i), 1, (p) => {
          const foot: Dot = [0, -1.22];
          const stem: Wisp = [[[ox, oy + 0.04], [ox + 0.16, oy - 0.16], [foot[0] + 0.02, foot[1] - 0.02], [foot[0], foot[1] - 0.12]], [0.09, 0.13, 0.15, 0.15]];
          if (dish.smoke === 'one' || dish.smoke === 'two' || dish.smoke === 'three') {
            const count = { one: 1, two: 2, three: 3 }[dish.smoke];
            smoke(p, tones, [[[[ox, oy + 0.04], [ox + 0.12, oy - 0.2], [ox - 0.16, oy - 0.42]], [0.09, 0.12, 0.03]], ...(own[3] < curls ? [curl(ox + 0.34, oy - 0.26, 0.16, 2.6, 1, 0.055)] : [])]);
            p.at(-0.1, -1.4, smokeSize, (q) => {
              for (let k = 0; k < count; k++) {
                const [r, up] = count === 1 ? [0.86, -0.68] : count === 2 ? [0.62 + k * 0.14, -0.3 - k * 0.72] : [0.46 + k * 0.15, -0.12 - k * 0.52];
                const flies = count === 3 || (count === 1 && own[4] < 0.7);
                ring(q, tones, (k % 2 ? 0.14 : -0.08) * (count > 1 ? 1 : 0), up, r, -0.16 + k * 0.14, flies ? (b) => b.at(-0.12, 0.05, 0.56 + r * 0.2, (c) => drawBird(c, stage.at(n + k), pale, stage.gold), -0.15) : undefined);
              }
              if (count === 2 && own[5] < curls) smoke(q, tones, [curl(0.98, -0.2, 0.17, 2.6, 1, 0.06)]);
            });
          } else {
            const shape = SHAPES[dish.smoke];
            const extra = shape.curls.filter((_, k) => own[4 + k] < curls);
            smoke(p, tones, [stem]);
            p.at(0, -1.22, smokeSize * 0.9, (q) => {
              smoke(q, tones, [...shape.body, ...extra]);
              shape.face?.(q, tones, stage);
            });
            smoke(p, tones, own[8] < curls ? [curl(foot[0] - 0.36, foot[1] + 0.02, 0.17, 0.4, -1, 0.07), curl(foot[0] + 0.4, foot[1] - 0.02, 0.15, 2.8, 1, 0.06)] : [], 0.06);
          }
          p.ball(withAlpha(ink, 0.2), 0.3, 0.01, 0.6, 0.06, 0, 0);
          p.at(0.3, 0, 1, (q) => fire.draw(q, stage, color));
          const wear = stage.wearAt(n, slope);
          const size = dish.child ? 0.66 : 0.98;
          if (dish.child) {
            p.box(stage.brown, -0.72, -0.24, 0.42, 0.07, 0.02);
            for (const s of [-1, 1]) p.line(stage.brown, 0.05, [-0.51 + s * 0.13, -0.2], [-0.51 + s * 0.17, 0]);
          }
          person(p, { ...wear, hat: own[9] < 0.72 ? 'baker' : 'scarf', hatColor: own[9] < 0.72 ? distinct(slope, [pale, stage.gold], 60) : wear.hatColor, child: !!dish.child, trim: pale }, -0.51, dish.child ? -0.24 : 0, size, dish.pose, {
            chest: (c) => c.box(distinct(wear.top, [pale, stage.gold, ink], 60), -0.075, 0.12, 0.16, 0.42, [0.02, 0.02, 0.06, 0.06]),
            held: [(h) => tool(h, stage, dish.tool, stage.at(n + 1)), null],
          });
        }, 0, mirror);
        if (own[10] < kitchen) {
          const k = wrap(i * 2 + row * 3 + Math.floor(first * 5), THINGS.length);
          pen.at(shift + i * PLACE + (mirror ? -1 : 1) * 1.22, y - lift(i), k === 1 ? 0.75 : k === 3 ? 0.62 : 0.85, (p) => THINGS[k](p, stage), 0, own[11] < 0.5);
        }
      }

      // The terrace in front, a dry wall
      const band = row * 7;
      for (const i of columns) {
        const [left, top, tall] = [shift + (i - 0.5) * PLACE, y - lift(i), 0.72 + lift(i)];
        pen.box(stone, left, top, PLACE + 0.02, tall, 0);
        for (const level of [0, 1, 2]) for (const j of [0, 1, 2, 3, 4]) {
          const a = rollAt(2, i * 5 + j, band + level, 5);
          const [from, down] = [left + 0.04 + (j - (level % 2) * 0.5) * 0.61, y + 0.44 - level * 0.28];
          if (down < top + 0.1) continue;
          const [x, to] = [Math.max(left + 0.04, from), Math.min(left + PLACE - 0.03, from + 0.56 - a[1] * 0.06)];
          if (to - x > 0.1) pen.box(lerpColor(stone, a[0] < 0.5 ? ink : pale, 0.06 + a[1] * 0.14), x, down, to - x, 0.24, 0.08, 0.016);
        }
        pen.box(light(look, stone, 0.34), left - 0.05, top - 0.01, PLACE + 0.12, 0.12, 0.03);
      }
      for (const i of placesIn(halfX, shift, PLACE * 0.5, 0.6)) {
        const a = rollAt(3, i, band, 6);
        const y = offY + row * ROW - lift(Math.floor(i / 2));
        if (a[0] > kitchen) continue;
        const x = shift + (i * 0.5 - 0.25) * PLACE + (a[1] - 0.5) * 0.5;
        pen.line(stage.brown, 0.03, [x, y + 0.08], [x, y + 0.5]);
        if (a[2] < 0.5) for (const k of [0, 1, 2]) for (const s of [-1, 1]) pen.ball(a[2] < 0.25 ? stage.red : pale, x + s * 0.06, y + 0.22 + k * 0.13, a[2] < 0.25 ? 0.035 : 0.07, 0.075, s * 0.3);
        else {
          pen.ball(stage.at(i), x, y + 0.5, 0.14, 0.13);
          pen.disc(light(look, stage.gold, 0.5), x, y + 0.51, 0.06);
        }
      }
    }
    ctx.restore();
  },
};
