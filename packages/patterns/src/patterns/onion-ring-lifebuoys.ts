import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ringSize', label: 'Ring Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bathers', label: 'Bathers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'pan', label: 'Pan', min: 0.8, max: 1.08, step: 0.02, defaultValue: 1 },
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

// ── Faces ─────────

type Face = 'smile' | 'laugh' | 'fear' | 'cool' | 'sleep' | 'proud';

function face(pen: Pen, stage: Stage, on: string, x: number, y: number, size: number, mood: Face) {
  const { look } = stage;
  const dark = distinct(on, [look.ink, look.pale], 90);
  pen.at(x, y, size, (p) => {
    if (mood === 'cool') {
      for (const s of [-1, 1]) p.box(stage.coal, s * 0.2 - 0.15, -0.14, 0.3, 0.2, 0.07);
      p.line(stage.coal, 0.05, [-0.1, -0.08], [0.1, -0.08]);
      for (const s of [-1, 1]) p.line(look.pale, 0.03, [s * 0.2 - 0.06, 0], [s * 0.2 + 0.02, -0.08]);
    } else for (const s of [-1, 1]) {
      if (mood === 'sleep' || mood === 'proud') p.arc(dark, 0.05, s * 0.2, -0.04, 0.08, mood === 'sleep' ? 0.2 : Math.PI + 0.2, mood === 'sleep' ? Math.PI - 0.2 : TAU - 0.2);
      else {
        p.disc(look.pale, s * 0.19, -0.05, mood === 'fear' ? 0.14 : 0.115);
        p.disc(look.ink, s * 0.19 + 0.02, -0.04, mood === 'fear' ? 0.05 : 0.065);
      }
    }
    if (mood === 'laugh' || mood === 'proud') p.form(deep(look, stage.red, 0.5), (c) => { c.arc(0, 0.12, 0.13, 0, Math.PI); c.closePath(); }, 0.03);
    else if (mood === 'fear') p.curve(dark, 0.05, [[-0.13, 0.22], [-0.05, 0.16], [0.04, 0.22], [0.13, 0.16]]);
    else p.arc(dark, 0.05, 0, 0.08, 0.13, 0.3, Math.PI - 0.3);
    for (const s of [-1, 1]) p.disc(withAlpha(stage.tint(350, 64), 0.6), s * 0.36, 0.1, 0.07, 0.05);
  });
}

// ── Who is in the pool. All are about one wide, the middle of the body is at (0, 0) and what is below the water is left out. ─────────

type Bather = (pen: Pen, stage: Stage, mood: Face) => void;

const arms = (pen: Pen, color: string, w: number, up = 0) => {
  for (const s of [-1, 1]) {
    const lift = up && s > 0 ? up : 0;
    pen.limb(color, [[s * w, 0.06], [s * (w + 0.18), 0.02 - lift * 0.5], [s * (w + (lift ? 0.16 : 0.3)), 0.2 - lift]], [0.05, 0.045, 0.045]);
    pen.ball(color, s * (w + (lift ? 0.16 : 0.3)), 0.2 - lift, 0.07);
  }
};
const shine = (pen: Pen, color: string, x: number, y: number, r: number) => pen.arc(light(pen.look, color, 0.55), 0.055, x, y, r, 3.5, 4.5);

const BATHERS: readonly Bather[] = [
  (pen, stage, mood) => { // Tomato
    arms(pen, stage.green, 0.4, mood === 'fear' ? 0.6 : 0);
    pen.ball(stage.red, 0, 0, 0.46, 0.4);
    shine(pen, stage.red, 0, 0, 0.34);
    pen.poly(stage.green, Array.from({ length: 10 }, (_, k) => polar(k % 2 ? 0.08 : 0.25, k * 0.628 + 0.3, 0, -0.36)));
    pen.limb(stage.green, [[0, -0.36], [0.04, -0.54]], [0.035, 0.03]);
    face(pen, stage, stage.red, 0, 0.02, 0.9, mood);
  },
  (pen, stage, mood) => { // Carrot
    const color = stage.tint(24, 58, 62);
    for (const [x, y] of [[-0.24, -0.84], [0, -0.98], [0.24, -0.84]]) pen.limb(stage.green, [[0, -0.48], [x, y]], [0.05, 0.085]);
    arms(pen, color, 0.28, 0.5);
    pen.blob(color, [[-0.3, -0.42], [0, -0.52], [0.3, -0.42], [0.3, 0.1], [0.2, 0.5], [-0.2, 0.5], [-0.3, 0.1]]);
    for (const [x, y] of [[-0.24, -0.32], [0.14, -0.38], [0.18, 0.24], [-0.2, 0.3]]) pen.line(deep(stage.look, color, 0.3), 0.035, [x, y], [x + 0.1, y]);
    face(pen, stage, color, 0, -0.08, 0.8, mood);
  },
  (pen, stage, mood) => { // Mushroom
    const stem = stage.tint(40, 84, 20);
    arms(pen, stem, 0.24);
    pen.blob(stem, [[-0.25, -0.1], [0.25, -0.1], [0.3, 0.44], [-0.3, 0.44]]);
    const cap = stage.tint(18, 50, 44);
    pen.form(cap, (c) => { c.moveTo(-0.56, -0.12); c.bezierCurveTo(-0.52, -0.76, 0.52, -0.76, 0.56, -0.12); c.quadraticCurveTo(0, 0.04, -0.56, -0.12); c.closePath(); });
    for (const [x, y, r] of [[-0.26, -0.3, 0.09], [0.06, -0.46, 0.11], [0.32, -0.26, 0.07]]) pen.disc(stem, x, y, r, r * 0.8);
    face(pen, stage, stem, 0, 0.12, 0.66, mood);
  },
  (pen, stage, mood) => { // Broccoli
    const stem = stage.tint(92, 66, 40);
    arms(pen, stem, 0.24, 0.55);
    pen.blob(stem, [[-0.24, -0.16], [0.24, -0.16], [0.28, 0.46], [-0.28, 0.46]]);
    for (const [x, y, r] of [[-0.36, -0.24, 0.24], [0.36, -0.24, 0.24], [-0.2, -0.5, 0.26], [0.2, -0.5, 0.26], [0, -0.3, 0.28]]) pen.ball(stage.green, x, y, r);
    for (const [x, y] of [[-0.4, -0.3], [-0.2, -0.58], [0.16, -0.6], [0.4, -0.3], [0, -0.4], [0.1, -0.26], [-0.16, -0.3]]) pen.disc(light(stage.look, stage.green, 0.25), x, y, 0.045);
    face(pen, stage, stem, 0, 0.12, 0.66, mood);
  },
  (pen, stage, mood) => { // Aubergine
    const color = stage.tint(285, 34, 40);
    arms(pen, color, 0.32);
    pen.blob(color, [[-0.2, -0.5], [0.16, -0.54], [0.3, -0.2], [0.42, 0.24], [0.2, 0.52], [-0.26, 0.5], [-0.42, 0.16], [-0.3, -0.2]]);
    pen.arc(light(stage.look, color, 0.4), 0.055, 0.04, 0.04, 0.32, 3.4, 4.3);
    pen.blob(stage.green, [[-0.3, -0.36], [-0.16, -0.62], [0.12, -0.62], [0.28, -0.4], [0.1, -0.46], [0, -0.32], [-0.12, -0.46]]);
    pen.limb(stage.green, [[0, -0.56], [0.1, -0.76]], [0.05, 0.045]);
    face(pen, stage, color, 0, 0.08, 0.84, mood);
  },
  (pen, stage, mood) => { // Sweetcorn
    arms(pen, stage.green, 0.3, 0.5);
    pen.blob(stage.gold, [[-0.24, -0.6], [0, -0.76], [0.24, -0.6], [0.32, 0], [0.26, 0.46], [-0.26, 0.46], [-0.32, 0]]);
    for (let k = 0; k < 24; k++) pen.arc(deep(stage.look, stage.gold, 0.28), 0.03, -0.18 + (k % 4) * 0.12, -0.56 + Math.floor(k / 4) * 0.13, 0.05, 0.2, Math.PI - 0.2);
    pen.disc(stage.gold, 0, -0.04, 0.27, 0.2);
    for (const s of [-1, 1]) pen.blob(stage.green, [[s * 0.06, 0.5], [s * 0.42, 0.42], [s * 0.42, -0.2], [s * 0.24, 0.12]]);
    face(pen, stage, stage.gold, 0, -0.04, 0.72, mood);
  },
  (pen, stage, mood) => { // Octopus
    const color = stage.tint(335, 58, 48);
    for (const [k, s] of [-1, 1, -1, 1].entries()) pen.limb(color, [[s * 0.2, 0.14], [s * (0.5 + (k >> 1) * 0.1), 0.2 - (k >> 1) * 0.3], [s * (0.66 - (k >> 1) * 0.12), -0.08 - (k >> 1) * 0.36]], [0.09, 0.075, 0.035]);
    pen.blob(color, [[-0.34, 0.3], [-0.36, -0.2], [-0.26, -0.56], [0, -0.68], [0.26, -0.56], [0.36, -0.2], [0.34, 0.3], [0, 0.42]]);
    for (const [x, y] of [[-0.14, -0.46], [0.06, -0.54], [0.18, -0.38]]) pen.disc(light(stage.look, color, 0.4), x, y, 0.05);
    face(pen, stage, color, 0, -0.06, 0.86, mood);
  },
  (pen, stage, mood) => { // Lime
    const lime = light(stage.look, stage.green, 0.32);
    arms(pen, lime, 0.42, 0.5);
    pen.blob(lime, [[-0.56, 0], [-0.4, -0.2], [-0.16, -0.38], [0.2, -0.38], [0.42, -0.18], [0.56, 0], [0.4, 0.24], [0, 0.42], [-0.4, 0.24]]);
    for (const [x, y] of [[-0.3, 0.16], [0.3, -0.18], [0.34, 0.14], [-0.28, -0.16], [0.1, -0.3]]) pen.disc(deep(stage.look, lime, 0.25), x, y, 0.022);
    pen.blob(deep(stage.look, stage.green, 0.3), [[0.02, -0.38], [0.2, -0.6], [0.44, -0.6], [0.26, -0.42]]);
    face(pen, stage, lime, 0, 0.0, 0.86, mood);
  },
  (pen, stage, mood) => { // Peas share a pod
    const pea = stage.tint(98, 66, 50);
    for (const [k, x] of [-0.36, 0, 0.36].entries()) {
      pen.ball(pea, x, -0.18 - (k % 2) * 0.12, 0.24);
      face(pen, stage, pea, x, -0.2 - (k % 2) * 0.12, 0.46, k === 1 ? mood : 'laugh');
    }
    pen.blob(stage.green, [[-0.8, -0.24], [-0.4, 0.0], [0.4, 0.0], [0.8, -0.24], [0.5, 0.36], [-0.5, 0.36]]);
    pen.curve(light(stage.look, stage.green, 0.35), 0.04, [[-0.6, 0.0], [0, 0.17], [0.6, 0.0]]);
  },
  (pen, stage, mood) => { // Garlic
    const color = stage.tint(300, 88, 12);
    arms(pen, color, 0.38);
    pen.blob(color, [[-0.06, -0.72], [0.08, -0.7], [0.12, -0.44], [0.42, -0.1], [0.4, 0.34], [0, 0.46], [-0.4, 0.34], [-0.42, -0.1], [-0.12, -0.44]]);
    for (const s of [-1, 1]) pen.curve(stage.tint(300, 60, 30), 0.035, [[s * 0.04, -0.5], [s * 0.26, -0.2], [s * 0.28, 0.32]]);
    face(pen, stage, color, 0, 0.04, 0.84, mood);
  },
  (pen, stage, mood) => { // Chilli
    const color = stage.tint(2, 50, 64);
    arms(pen, color, 0.22, 0.6);
    pen.limb(color, [[0.04, 0.4], [-0.04, -0.1], [0.06, -0.54]], [0.27, 0.27, 0.2]);
    pen.blob(stage.green, [[-0.18, -0.56], [0.06, -0.78], [0.32, -0.56], [0.06, -0.5]]);
    pen.limb(stage.green, [[0.06, -0.7], [0.0, -0.9], [0.14, -1.0]], [0.045, 0.04, 0.03]);
    face(pen, stage, color, -0.02, -0.12, 0.76, mood);
  },
  (pen, stage, mood) => { // Mussel
    const shell = stage.tint(228, 34, 34);
    pen.ball(shell, 0, -0.18, 0.56, 0.46);
    for (const r of [0.2, 0.32]) pen.arc(light(stage.look, shell, 0.3), 0.035, 0, 0.0, r + 0.12, 3.5, 5.9);
    const meat = stage.tint(28, 68, 52);
    pen.ball(meat, 0, 0.06, 0.42, 0.24);
    face(pen, stage, meat, 0, 0.06, 0.66, mood);
    pen.form(shell, (c) => { c.moveTo(-0.6, 0.02); c.quadraticCurveTo(0, 0.36, 0.6, 0.02); c.quadraticCurveTo(0.5, 0.6, 0, 0.58); c.quadraticCurveTo(-0.5, 0.6, -0.6, 0.02); c.closePath(); });
  },
];

// ── Rings and other swimmers ─────────

function onionRing(pen: Pen, stage: Stage, crisp: string, r: number, bumps: readonly number[], front = false) {
  const { look } = stage;
  const wide = r * 0.3;
  const edge = (radius: number, rough: number) => (c: Ctx) => {
    for (let k = 0; k <= 36; k++) c.lineTo(...polar(radius + rough * (((k * 7) % 5) - 2) * 0.5 + rough * (bumps[wrap(k, 36) % bumps.length] - 0.5), (k / 36) * TAU));
  };
  const trace = (c: Ctx) => {
    edge(r, r * 0.045)(c);
    c.closePath();
    c.moveTo(r - wide * 2, 0);
    for (let k = 36; k >= 0; k--) c.lineTo(...polar(r - wide * 2 + r * 0.03 * (((k * 5) % 4) - 1.5) * 0.5, (k / 36) * TAU));
    c.closePath();
  };
  const draw = () => {
    pen.form(crisp, trace);
    // The onion itself looks out inside
    pen.stroke(light(look, crisp, 0.72), r * 0.075, (c) => c.arc(0, 0, r - wide * 2 + r * 0.03, 0, TAU));
    if (pen.pixel * r < 9) return;
    pen.arc(light(look, crisp, 0.42), r * 0.1, 0, 0, r - wide * 0.72, 3.4, 5.0);
    for (let k = 0; k < 34; k++) {
      const [x, y] = polar(r - wide * (0.4 + ((k * 13) % 11) / 9), k * 0.8 + bumps[k % bumps.length]);
      pen.disc(k % 3 ? deep(look, crisp, 0.24) : light(look, crisp, 0.5), x, y, r * (k % 2 ? 0.028 : 0.042));
    }
  };
  if (front) pen.clip((c) => c.rect(-r * 1.2, r * 0.27, r * 2.4, r * 1.2), draw);
  else draw();
}

/** Someone who floats in a ring. The far side of the ring is behind them, the near side in front. */
function floater(pen: Pen, stage: Stage, crisp: string, r: number, kind: number, mood: Face, bumps: readonly number[]) {
  onionRing(pen, stage, crisp, r, bumps);
  const size = Math.min(1.0, r * 1.16);
  pen.at(0, -0.2 * r, size, (p) => p.clip((c) => c.rect(-2, -3, 4, 3.62), () => BATHERS[wrap(kind, BATHERS.length)](p, stage, mood)));
  onionRing(pen, stage, crisp, r, bumps, true);
}

const splash = (pen: Pen, look: Look, r: number) => {
  for (const k of [0, 1, 2, 6, 7, 8]) {
    const angle = -Math.PI * (0.06 + k * 0.11);
    pen.limb(look.pale, [polar(r * 0.8, angle), polar(r * (1.3 + (k % 3) * 0.18), angle)], [0.05, 0.022], 0.018);
    pen.disc(look.pale, ...polar(r * (1.52 + (k % 3) * 0.2), angle), 0.035);
  }
};

/** The best stroke in the pan */
function shrimp(pen: Pen, stage: Stage) {
  const color = stage.tint(12, 66, 58);
  const points: Dot[] = [[0.42, 0.06], [0.14, -0.16], [-0.24, -0.14], [-0.5, 0.14], [-0.42, 0.42]];
  const wide = [0.17, 0.2, 0.18, 0.13, 0.08];
  for (const s of [-1, 1]) pen.limb(color, [[-0.42, 0.42], [-0.42 + s * 0.12, 0.66]], [0.05, 0.08]);
  pen.limb(color, points, wide);
  const band = bandOf(points, wide);
  for (let k = 1; k < 7; k++) pen.line(light(stage.look, color, 0.55), 0.045, band.at(0.25 + k * 0.1, -0.85), band.at(0.27 + k * 0.1, 0.85));
  for (let k = 0; k < 4; k++) pen.limb(color, [band.at(0.34 + k * 0.12, -0.9), [0.04 - k * 0.14, 0.24 + (k % 2) * 0.06]], [0.035, 0.02], 0.016);
  for (const s of [0, 1]) pen.curve(color, 0.03, [[0.5, 0], [0.8, -0.3 + s * 0.12], [0.5 - s * 0.3, -0.62 + s * 0.12]]);
  pen.limb(color, [[0.2, -0.1], [0.4, -0.42], [0.86, -0.14]], [0.065, 0.055, 0.045]);
  pen.ball(stage.gold, 0.42, -0.06, 0.1, 0.08);
  pen.disc(stage.look.ink, 0.44, -0.06, 0.04);
  pen.line(stage.coal, 0.035, [0.34, -0.08], [0.12, -0.16]);
  pen.arc(stage.look.ink, 0.03, 0.46, 0.08, 0.06, 0.2, 2.6);
  for (const [x, y] of [[-0.7, 0.3], [-0.86, 0.12], [-0.76, -0.1]]) pen.arc(stage.look.pale, 0.04, x, y, 0.11, 1.8, 4.4);
}

/** Head first, only the feet can still be seen */
function diver(pen: Pen, stage: Stage) {
  const color = stage.tint(34, 58, 40);
  for (const s of [-1, 1]) {
    pen.limb(color, [[s * 0.14, -0.42], [s * 0.2, -0.76], [s * 0.12, -1.0]], [0.055, 0.05, 0.045]);
    pen.ball(stage.gold, s * 0.16, -1.02, 0.12, 0.05, s * 0.3);
  }
  pen.blob(color, [[-0.32, 0.14], [-0.4, -0.2], [-0.16, -0.54], [0.2, -0.52], [0.4, -0.16], [0.3, 0.14]]);
  for (const [x, y] of [[-0.2, -0.24], [0.1, -0.38], [0.22, -0.08]]) pen.disc(deep(stage.look, color, 0.35), x, y, 0.035, 0.025);
  const suit: Dot[] = [[-0.4, -0.2], [-0.27, -0.4], [0, -0.33], [0.27, -0.4], [0.4, -0.16], [0, -0.04]];
  pen.blob(stage.red, suit);
  pen.ball(stage.look.pale, 0, 0.16, 0.54, 0.13, 0, 0);
  pen.at(0, 0.12, 1, (p) => splash(p, stage.look, 0.46));
}

/** A leaf of salad is an island, with a radish on it */
function island(pen: Pen, stage: Stage, mood: Face) {
  const { look } = stage;
  const leaf = stage.tint(98, 58, 52);
  const points = Array.from({ length: 22 }, (_, k) => {
    const [x, y] = polar(k % 2 ? 0.94 : 0.8, (k / 22) * TAU);
    return [x, y * 0.72] as Dot;
  });
  pen.blob(leaf, points);
  pen.curve(light(look, leaf, 0.5), 0.07, [[-0.76, 0.06], [0, 0.0], [0.8, -0.1]]);
  for (const [x, s] of [[-0.45, 1], [-0.45, -1], [0, 1], [0, -1], [0.42, 1], [0.42, -1]]) pen.curve(light(look, leaf, 0.4), 0.04, [[x, 0], [x + 0.12, s * 0.2], [x + 0.26, s * 0.42]]);
  // Dill is the palm tree
  pen.limb(stage.green, [[0.44, 0.06], [0.4, -0.5], [0.5, -0.96]], [0.05, 0.04, 0.035]);
  for (let k = 0; k < 7; k++) {
    const angle = -Math.PI * (k / 6);
    pen.curve(stage.green, 0.045, [[0.5, -0.96], polar(0.3, angle - 0.1, 0.5, -1.06), polar(0.5, angle, 0.5, -0.92)]);
  }
  const radish = stage.tint(340, 50, 58);
  pen.box(stage.at(2), -0.66, -0.16, 0.98, 0.46, 0.05);
  for (const x of [-0.5, -0.24, 0.02]) pen.flat(look.pale, x, -0.16, 0.12, 0.46);
  pen.limb(look.pale, [[0.1, 0.08], [0.34, 0.2]], [0.08, 0.015]);
  pen.ball(radish, -0.14, 0.04, 0.3, 0.27);
  for (const y of [-0.12, 0.02, 0.14]) pen.limb(stage.green, [[-0.4, 0.02], [-0.68, y * 1.6]], [0.05, 0.08]);
  face(pen, stage, radish, -0.12, 0.04, 0.62, mood === 'fear' ? 'sleep' : 'cool');
}

/** The cook looks after them all, high on a ladder */
function lifeguard(pen: Pen, stage: Stage, wear: Wear, n: number) {
  const wood = stage.tint(30, 70, 40);
  for (const s of [-1, 1]) pen.limb(wood, [[s * 0.28, -1.28], [s * 0.46, 0]], [0.055, 0.055]);
  for (const y of [-0.28, -0.6, -0.92]) pen.line(deep(stage.look, wood, 0.24), 0.07, [-0.4 + (0.28 + y * 0.12) * 0.2, y], [0.4 - (0.28 + y * 0.12) * 0.2, y]);
  pen.box(stage.red, -0.4, -2.0, 0.8, 0.72, 0.08);
  pen.box(wood, -0.46, -1.36, 0.92, 0.12, 0.04);
  drawPersonAt(pen, { ...wear, hat: 'baker', hatColor: stage.look.pale, top: stage.look.pale, trim: stage.red, cloth: n % 2 ? 1 : 0, low: stage.red, legs: 'shorts', build: 1.35 }, 0, -1.34, 1.75, {
    hip: [0, -0.06], neck: [0, -0.42], hands: n % 2 ? [[-0.24, -0.66], [0.06, -0.47]] : [[-0.06, -0.47], [0.26, -0.7]], feet: [[-0.1, 0.32], [0.1, 0.32]], face: 0, arms: [n % 2 ? -1 : 1, n % 2 ? -1 : 1], legs: [1, -1], mood: 'puff',
  }, {
    head: (p) => {
      p.limb(stage.gold, [[0.02, 0.5], [0.42, 0.56]], [0.13, 0.16]);
      p.disc(stage.coal, 0.4, 0.55, 0.06);
      for (const [x, y] of [[0.9, 0.3], [1.0, 0.62], [0.84, 0.9]]) p.line(stage.red, 0.09, [x, y], [x + 0.36, y + (y - 0.6) * 0.5]);
    },
  });
}
const drawPersonAt = (pen: Pen, wear: Wear, x: number, y: number, size: number, pose: Pose, extra: Extras) => pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra));

function towel(pen: Pen, stage: Stage, n: number) {
  const color = stage.at(n);
  const trim = stage.on(color, n);
  const points: Dot[] = [[-0.36, -0.42], [0.36, -0.42], [0.38, 0.5], [-0.38, 0.5]];
  for (let k = 0; k < 8; k++) pen.line(trim, 0.035, [-0.34 + k * 0.097, 0.48], [-0.34 + k * 0.097, 0.6]);
  pen.poly(color, points);
  if (n % 3 === 0) for (const y of [-0.3, 0, 0.3]) pen.flat(trim, -0.37, y - 0.06, 0.74, 0.12);
  else if (n % 3 === 1) for (let k = 0; k < 9; k++) pen.disc(trim, -0.22 + (k % 3) * 0.22, -0.24 + Math.floor(k / 3) * 0.26, 0.07);
  else for (const x of [-0.24, 0, 0.24]) pen.flat(trim, x - 0.05, -0.42, 0.1, 0.92);
  pen.line(withAlpha(stage.look.ink, 0.25), 0.05, [-0.36, -0.06], [0.36, -0.06]);
}

// scheme-mode: semantic — kitchen tiles from bg, water from the bluest tones, foregrounds for pans, towels and swimmers
export const onionRingLifebuoys: PatternGenerator = {
  name: 'onion-ring-lifebuoys',
  displayName: 'Onion Ring Lifebuoys',
  description:
    'A pool party in the frying pan: onion rings are lifebuoys, a potato dives, a tomato fears for its skin, a shrimp has the best stroke, the cook is the lifeguard with a whistle, and a leaf of salad is an island.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const ringSize = getParam(options, paramDefs, 'ringSize');
    const bathers = getParam(options, paramDefs, 'bathers');
    const pan = getParam(options, paramDefs, 'pan');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.142, 26);
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const stage = stageFor(ctx, options, colors, unit, 0.028);
    const { pen, halfX, halfY, look, tint, own: rollAt } = stage;
    const { ink, pale, single, night } = look;

    const PLACE = 6.2;
    const ROW = 5.0;
    const R = 2.62 * pan;
    const [offX, offY] = [(slideX - 0.5) * PLACE, (slideY - 0.5) * ROW];
    const order = orderOf(BATHERS.length, first);
    const floor = [0, 1].map((k) => ground(stage, pick([44, 350, 160], hue), 84 - k * 6, 20 + k * 4, 22));
    const waters = [0, 1, 2].map((k) => (single ? lerpColor(ink, pale, 0.36 + k * 0.05) : tint([202, 188, 216][k], (night ? 40 : 58) + k * 2, 44)));
    const metals = [stage.coal, stage.red, single ? stage.coal : tint(190, 28, 40)];
    const crisps = [0, 1, 2].map((k) => (single ? lerpColor(ink, pale, 0.76 + k * 0.05) : tint(34 + k * 4, 58 + k * 5, 62)));
    pen.flat(floor[0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const TILE = PLACE / 8;
    for (const j of placesIn(halfY, offY, TILE, TILE)) for (const i of placesIn(halfX, offX, TILE, TILE)) if (wrap(i + j, 2)) pen.flat(floor[1], offX + i * TILE, offY + j * TILE, TILE, TILE);

    const rows = placesIn(halfY, offY, ROW, R + 1.3);
    const shiftOf = (row: number) => offX + wrap(row, 2) * PLACE * 0.5;
    for (const row of rows) for (const i of placesIn(halfX, shiftOf(row), PLACE, R + 1.6)) {
      const own = rollAt(40, i, row);
      const n = i * 5 + row * 3;
      const [x, y] = [shiftOf(row) + i * PLACE, offY + row * ROW];
      const kind = wrap(i + row, 3);
      const [metal, water] = [metals[kind], waters[wrap(i + row * 2, 3)]];
      const pot = kind === 1;
      pen.disc(withAlpha(ink, 0.24), x + 0.2, y + 0.26, R * 1.02);
      if (pot) for (const s of [-1, 1]) {
        pen.stroke(deep(look, metal, 0.5), 0.34, (c) => c.arc(x + s * (R + 0.02), y, 0.5, 0, TAU));
        pen.stroke(metal, 0.28, (c) => c.arc(x + s * (R + 0.02), y, 0.5, 0, TAU));
      } else {
        // The handle lies in the gap between the pans
        const angle = (wrap(n, 2) ? -1 : 1) * 0.62 + (wrap(n, 4) > 1 ? Math.PI : 0);
        const [a, b] = [polar(R - 0.1, angle, x, y), polar(R + 1.5, angle, x, y)];
        pen.limb(withAlpha(ink, 0.24), [[a[0] + 0.16, a[1] + 0.2], [b[0] + 0.16, b[1] + 0.2]], [0.2, 0.26], 0);
        pen.limb(deep(look, metal, 0.2), [a, b], [0.2, 0.27]);
        pen.limb(single ? lerpColor(ink, pale, 0.5) : stage.brown, [between(a, b, 0.34), between(a, b, 0.98)], [0.18, 0.24]);
        pen.ball(floor[0], ...between(a, b, 0.92), 0.09);
      }
      pen.ball(metal, x, y, R);
      pen.arc(light(look, metal, 0.4), 0.07, x, y, R - 0.12, 3.3, 4.6);
      pen.ball(deep(look, metal, 0.35), x, y, R - 0.26);
      const deepR = R - 0.34;
      pen.disc(water, x, y, deepR);
      pen.clip((c) => c.arc(x, y, deepR, 0, TAU), () => {
        pen.stroke(withAlpha(ink, 0.18), 0.4, (c) => c.arc(x + 0.14, y + 0.2, deepR + 0.1, 0, TAU));
        const wave = lerpColor(water, pale, night ? 0.3 : 0.5);
        for (let k = 0; k < 16; k++) {
          const [wx, wy] = polar(deepR * (0.2 + ((k * 7) % 16) / 19), k * 2.4 + own[0] * 6, x, y);
          pen.curve(wave, 0.04, [[wx - 0.3, wy], [wx - 0.1, wy - 0.06], [wx + 0.1, wy], [wx + 0.3, wy - 0.05]]);
        }
        // Foam collects at the side
        for (let k = 0; k < 26; k++) {
          const t = own[1] * TAU + (k % 13) * 0.11 + (k > 12 ? 2.6 : 0);
          const r = 0.05 + ((k * 5) % 7) * 0.02;
          pen.ball(lerpColor(water, pale, 0.78), ...polar(deepR - 0.1 - ((k * 3) % 5) * 0.07, t, x, y), r, undefined, 0, 0.018);
        }
      });
      // Towels hang over the side
      const turns = own[2] * TAU;
      for (let k = 0; k < 3; k++) {
        const angle = turns + k * 2.1;
        pen.at(...polar(R - 0.04, angle, x, y), 0.86, (p) => towel(p, stage, wrap(n + k * 4, 12)), angle - Math.PI / 2);
      }

      // Six places around and one in the middle, painted from the back to the front
      const spots = [0, 1, 2, 3, 4, 5, 6].map((k) => {
        const wide = deepR * 0.665;
        const [px, py] = k === 6 ? [x, y] : polar(wide, k * (TAU / 6) + own[3] * 1.05, x, y);
        return { k, px: px + (own[4 + k] - 0.5) * 0.12, py: py + (own[11 + k] - 0.5) * 0.12 };
      }).sort((p, q) => p.py - q.py);
      const extra = wrap(n, 3);
      for (const { k, px, py } of spots) {
        const there = own[18 + k] < bathers;
        const r = (0.62 + own[25 + k] * 0.2) * ringSize * Math.min(1, pan + 0.02);
        const who = order[wrap(k + n * 5, BATHERS.length)];
        const mood: Face = who === 0 ? 'fear' : (['smile', 'laugh', 'cool', 'smile', 'sleep', 'proud'] as const)[wrap(k * 5 + n, 6)];
        const shade = (sx: number, sy = sx) => pen.disc(withAlpha(ink, 0.2), px + 0.13, py + 0.19, sx, sy);
        const crisp = crisps[wrap(k + n, 3)];
        const bumps = own.slice(k, k + 7);
        if (k === 6 && extra === 0) {
          shade(0.98, 0.7);
          pen.at(px, py, 1.06, (p) => island(p, stage, mood));
        } else if (k === 6 && extra === 1 && there) {
          shade(0.5, 0.2);
          pen.at(px, py + 0.24, 1.04, (p) => diver(p, stage));
        } else if (k === wrap(n, 6) && there) {
          pen.disc(withAlpha(ink, 0.2), px + 0.1, py + 0.3, 0.6, 0.24);
          pen.at(px, py, 0.98, (p) => shrimp(p, stage), 0, px > x);
        } else {
          shade(r);
          pen.at(px, py, 1, (p) => (there ? floater(p, stage, crisp, r, who, mood, bumps) : onionRing(p, stage, crisp, r, bumps)));
        }
      }
    }
    // The gaps between the pans are the lawn
    for (const row of rows) for (const i of placesIn(halfX, shiftOf(row) + PLACE / 2, PLACE, 1.4)) {
      const own = rollAt(4, i, row, 7);
      const n = i * 3 + row * 4;
      const [x, y] = [shiftOf(row) + PLACE / 2 + i * PLACE, offY + row * ROW];
      if (wrap(i + row, 2) === 0) {
        pen.disc(withAlpha(ink, 0.24), x + 0.1, y + 1.42, 0.62, 0.14);
        pen.at(x, y + 1.4, 1.12, (p) => lifeguard(p, stage, stage.wearAt(n), wrap(n, 2)));
      } else {
        pen.at(x, y + 0.2, 1.05, (p) => {
          p.flat(withAlpha(ink, 0.2), -0.44, -0.8, 1.0, 1.9, 0.08);
          p.at(0, 0, 1.45, (q) => towel(q, stage, wrap(n, 12)));
          p.at(0, 0.1, 0.94, (q) => BATHERS[order[wrap(n, BATHERS.length)]](q, stage, own[0] < 0.5 ? 'sleep' : 'cool'));
        }, (own[1] - 0.5) * 0.3);
      }
    }
    ctx.restore();
  },
};
