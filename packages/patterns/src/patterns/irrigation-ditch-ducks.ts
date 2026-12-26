import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fieldSize', label: 'Field Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'channels', label: 'Channels', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ducks', label: 'Ducks', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Poses ─────────

const STAND: Pose = { hip: [0, -0.44], neck: [0, -0.78], hands: [[-0.2, -0.5], [0.2, -0.5]], feet: [[-0.08, 0], [0.08, 0]], face: 0 };
const WALK: Pose = { hip: [0, -0.44], neck: [0.03, -0.78], hands: [[0.2, -0.54], [-0.16, -0.5]], feet: [[-0.17, -0.01], [0.15, 0]], face: 1 };
const CHEER: Pose = { hip: [0, -0.44], neck: [0, -0.78], hands: [[-0.24, -1.0], [0.24, -1.0]], feet: [[-0.1, 0], [0.1, 0]], face: 0, arms: [-1, 1], mood: 'laugh' };
/** On a seat at y = 0 */
const SIT: Pose = { hip: [0, -0.06], neck: [-0.02, -0.41], hands: [[0.22, -0.12], [0.2, -0.16]], feet: [[0.3, 0.32], [0.24, 0.34]], face: 1 };
const posed = (base: Pose, change: Partial<Pose>): Pose => ({ ...base, ...change });

/** A person with the feet at (x, y) */
const person = (pen: Pen, wear: Wear, x: number, y: number, size: number, pose: Pose, extra: Extras = {}, mirror = false) =>
  pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), 0, mirror);

/** Sits and looks at us */
function drawFrog(pen: Pen, { look }: Kit, skin: string, belly: string, sings = false) {
  for (const s of [-1, 1]) {
    pen.blob(skin, [[s * 0.14, 0], [s * 0.5, 0.0], [s * 0.42, -0.3], [s * 0.16, -0.26]]);
    pen.ball(skin, s * 0.2, -0.68, 0.13);
  }
  pen.blob(skin, [[-0.32, -0.02], [-0.36, -0.44], [0, -0.68], [0.36, -0.44], [0.32, -0.02], [0, 0.03]]);
  pen.disc(belly, 0, -0.16, 0.2, 0.15);
  for (const s of [-1, 1]) {
    pen.disc(look.pale, s * 0.2, -0.7, 0.075);
    pen.disc(look.ink, s * 0.19, -0.7, 0.04);
  }
  if (sings) pen.form(deep(look, skin, 0.7), (c) => c.ellipse(0, -0.4, 0.16, 0.1, 0, 0, TAU));
  else pen.arc(deep(look, skin, 0.7), 0.035, 0, -0.52, 0.2, 0.3, Math.PI - 0.3);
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

// ── Ducks, about one long, looking to the right. The feet or the water are at y = 0. ─────────

interface Feather {
  body: string;
  head: string;
  wing: string;
  beak: string;
}

function dabbler(pen: Pen, { body, head, wing, beak }: Feather, swims: boolean, mood: 'open' | 'shut' | 'calls' = 'open') {
  const { look } = pen;
  const low = swims ? 0.12 : 0;
  if (!swims) for (const x of [-0.1, 0.08]) {
    pen.line(beak, 0.055, [x, -0.2], [x, -0.02]);
    pen.poly(beak, [[x - 0.03, -0.05], [x + 0.16, 0.01], [x - 0.03, 0.03]]);
  }
  pen.at(0, low, 1, (p) => {
    p.limb(head, [[0.24, -0.4], [0.3, -0.66], [0.32, -0.78]], [0.14, 0.1, 0.17]);
    p.blob(body, [[-0.62, -0.56], [-0.42, -0.46], [0.0, -0.5], [0.3, -0.5], [0.42, -0.34], [0.26, -0.14], [-0.2, -0.12], [-0.48, -0.26]]);
    p.blob(wing, [[-0.44, -0.44], [-0.1, -0.46], [0.16, -0.38], [0.02, -0.22], [-0.24, -0.24]]);
    p.line(deep(look, wing, 0.3), 0.03, [-0.26, -0.34], [-0.04, -0.32]);
    if (mood === 'calls') {
      p.poly(beak, [[0.45, -0.84], [0.74, -0.92], [0.5, -0.76]]);
      p.poly(beak, [[0.45, -0.74], [0.7, -0.66], [0.44, -0.7]]);
    } else p.blob(beak, [[0.45, -0.84], [0.72, -0.76], [0.7, -0.69], [0.44, -0.7]]);
    if (mood === 'shut') p.arc(look.ink, 0.035, 0.36, -0.82, 0.05, 0.2, Math.PI - 0.2);
    else {
      p.disc(look.pale, 0.36, -0.82, 0.055);
      p.disc(look.ink, 0.37, -0.82, 0.032);
    }
  });
  if (swims) {
    pen.curve(look.pale, 0.045, [[-0.56, -0.02], [-0.3, 0.05], [0.1, 0.04], [0.44, -0.04]]);
    pen.curve(withAlpha(look.pale, 0.7), 0.035, [[-0.86, 0.0], [-0.72, 0.04], [-0.6, 0.02]]);
  }
}

// ── What grows ─────────

type Plant = (pen: Pen, stage: Stage, k: number) => void;
interface Crop {
  soil: readonly [hue: number, lightness: number, most: number];
  /** Plants along and into the field */
  plants: readonly [number, number];
  size: number;
  draw: Plant;
}
const leaves = (pen: Pen, color: string, high: number, wide: number) => {
  for (const s of [-1, 1]) pen.blob(color, [[0, 0], [s * wide * 0.5, -high * 0.7], [s * wide, -high], [s * wide * 0.7, -high * 0.3]]);
};
const CROPS: readonly Crop[] = [
  { soil: [28, 40, 34], plants: [5, 4], size: 0.4, draw: (pen, stage) => { // Cabbage
    pen.ball(stage.green, 0, -0.26, 0.5, 0.36);
    pen.ball(stage.tint(110, 66, 40), 0, -0.36, 0.34, 0.3);
    for (const s of [-1, 0, 1]) pen.curve(light(stage.look, stage.green, 0.7), 0.05, [[0, -0.12], [s * 0.1, -0.34], [s * 0.18, -0.56]]);
  } },
  { soil: [44, 52, 40], plants: [6, 3], size: 0.62, draw: (pen, stage, k) => { // Maize
    pen.limb(stage.green, [[0, 0], [0, -1.3]], [0.06, 0.035]);
    for (const [s, y] of [[-1, -0.3], [1, -0.5], [-1, -0.8]]) pen.limb(stage.green, [[0, y], [s * 0.26, y - 0.3], [s * 0.44, y - 0.1]], [0.07, 0.06, 0.012]);
    pen.ball(stage.gold, k % 2 ? 0.1 : -0.1, -0.68, 0.11, 0.24, k % 2 ? 0.2 : -0.2);
    for (const s of [-1, 0, 1]) pen.line(stage.gold, 0.05, [0, -1.26], [s * 0.14, -1.5]);
  } },
  { soil: [18, 34, 34], plants: [6, 4], size: 0.42, draw: (pen, stage) => { // Carrots
    pen.blob(stage.tint(24, 58, 62), [[-0.17, -0.16], [0.17, -0.16], [0.12, 0.05], [-0.12, 0.05]]);
    for (const s of [-1, 0, 1]) pen.limb(stage.green, [[0, -0.14], [s * 0.2, -0.5], [s * 0.36, -0.76 + Math.abs(s) * 0.1]], [0.04, 0.08, 0.05]);
  } },
  { soil: [96, 40, 40], plants: [5, 3], size: 0.6, draw: (pen, stage, k) => { // Sunflowers
    pen.limb(stage.green, [[0, 0], [0.03, -0.9]], [0.05, 0.045]);
    leaves(pen, stage.green, 0.6, 0.36);
    pen.poly(stage.gold, Array.from({ length: 20 }, (_, i) => polar(i % 2 ? 0.25 : 0.4, (i / 20) * TAU, 0.03, -1.0)));
    pen.ball(stage.brown, 0.03, -1.0, 0.18);
    if (k % 3) return;
    for (const s of [-1, 1]) pen.disc(stage.look.pale, 0.03 + s * 0.07, -1.02, 0.03);
    pen.arc(stage.look.pale, 0.03, 0.03, -0.98, 0.07, 0.3, 2.8);
  } },
  { soil: [200, 56, 40], plants: [7, 5], size: 0.34, draw: (pen, stage) => { // Rice stands in the water
    pen.disc(withAlpha(stage.look.pale, 0.5), 0, 0.02, 0.36, 0.1);
    for (const s of [-1, -0.35, 0.35, 1]) pen.limb(stage.green, [[s * 0.06, 0], [s * 0.2, -0.5], [s * 0.42, -0.74]], [0.05, 0.05, 0.015], 0.02);
  } },
  { soil: [30, 48, 40], plants: [4, 3], size: 0.52, draw: (pen, stage, k) => { // Pumpkins
    const color = stage.tint(26, 58, 64);
    pen.curve(stage.green, 0.06, [[-0.6, 0.0], [-0.3, 0.08], [0.2, 0.06], [0.6, 0.0]]);
    pen.blob(stage.green, [[-0.62, -0.02], [-0.7, -0.3], [-0.42, -0.34], [-0.34, -0.06]]);
    for (const x of [-0.22, 0.22, 0]) pen.ball(color, x, -0.26, x ? 0.22 : 0.19, x ? 0.26 : 0.29);
    pen.limb(stage.green, [[0, -0.5], [0.05, -0.7]], [0.05, 0.045]);
    if (k % 5 !== 2) return;
    for (const s of [-1, 1]) pen.disc(stage.look.ink, s * 0.1, -0.3, 0.035);
    pen.arc(stage.look.ink, 0.035, 0, -0.22, 0.09, 0.2, 2.9);
  } },
  { soil: [120, 48, 32], plants: [8, 4], size: 0.46, draw: (pen, stage) => { // Lavender
    const color = stage.tint(275, 58, 48);
    for (const s of [-1, 0, 1]) {
      pen.line(stage.green, 0.045, [0, 0], [s * 0.24, -0.5]);
      pen.limb(color, [[s * 0.2, -0.42], [s * 0.34, -0.86]], [0.09, 0.05], 0.02);
    }
  } },
  { soil: [42, 60, 54], plants: [10, 5], size: 0.46, draw: (pen, stage) => { // Wheat
    pen.line(stage.tint(38, 48, 54), 0.05, [0, 0], [0.04, -0.6]);
    pen.limb(stage.gold, [[0.03, -0.5], [0.1, -0.96]], [0.09, 0.05], 0.02);
    for (const s of [-1, 1]) pen.line(stage.gold, 0.035, [0.06, -0.7], [0.06 + s * 0.16, -1.04]);
  } },
  { soil: [104, 54, 36], plants: [6, 4], size: 0.46, draw: (pen, stage, k) => { // Tulips
    pen.line(stage.green, 0.06, [0, 0], [0, -0.5]);
    leaves(pen, stage.green, 0.4, 0.2);
    pen.poly([stage.red, stage.look.pale, stage.tint(330, 58, 54)][k % 3], [[-0.19, -0.86], [-0.08, -0.72], [0, -0.92], [0.08, -0.72], [0.19, -0.86], [0.15, -0.5], [-0.15, -0.5]]);
  } },
  { soil: [22, 44, 40], plants: [5, 3], size: 0.6, draw: (pen, stage) => { // Tomatoes on sticks
    pen.line(stage.gold, 0.06, [0, 0.04], [0, -1.14]);
    for (const [x, y, r] of [[-0.16, -0.28, 0.2], [0.16, -0.5, 0.22], [-0.1, -0.78, 0.2]]) pen.ball(stage.green, x, y, r);
    for (const [x, y] of [[-0.2, -0.24], [0.2, -0.44], [0.0, -0.62], [-0.16, -0.8]]) pen.ball(stage.red, x, y, 0.095);
  } },
  { soil: [350, 44, 26], plants: [5, 4], size: 0.42, draw: (pen, stage) => { // Beetroot
    pen.ball(stage.tint(325, 40, 48), 0, -0.08, 0.24, 0.17);
    for (const s of [-1, 0, 1]) pen.limb(stage.tint(325, 40, 48), [[0, -0.2], [s * 0.2, -0.56]], [0.04, 0.03], 0);
    for (const s of [-1, 0, 1]) pen.ball(stage.green, s * 0.24, -0.66 - (s ? 0 : 0.1), 0.12, 0.2, s * 0.5);
  } },
];

// ── Things at the water ─────────

/** Slope of the picture: what is further down is further to the right */
const SLOPE = 0.34;

/** A gate across a channel that goes away from us. Its board is up or down. */
function gate(pen: Pen, stage: Stage, w: number, up: number) {
  const wood = stage.brown;
  pen.box(light(stage.look, wood, 0.3), -w, -0.34 - up, w * 2, 0.4, 0.03);
  for (const y of [-0.22, -0.08]) pen.line(deep(stage.look, wood, 0.3), 0.03, [-w * 0.9, y - up], [w * 0.9, y - up]);
  for (const s of [-1, 1]) pen.box(wood, s * w - 0.07, -0.92, 0.14, 1.04, 0.03);
  pen.box(wood, -w - 0.16, -1.02, w * 2 + 0.32, 0.14, 0.04);
  pen.line(stage.coal, 0.05, [0, -0.96], [0, -0.32 - up]);
  pen.stroke(stage.red, 0.06, (c) => c.ellipse(0, -1.12, 0.17, 0.08, 0, 0, TAU));
}

function bridge(pen: Pen, stage: Stage, w: number) {
  const wood = stage.tint(32, 62, 46);
  const high = (x: number) => -0.24 * (1 - (x / (w + 0.4)) ** 2);
  const deck: Dot[] = [];
  for (let k = 0; k <= 8; k++) deck.push([mix(-w - 0.4, w + 0.4, k / 8), high(mix(-w - 0.4, w + 0.4, k / 8)) - 0.14]);
  for (let k = 8; k >= 0; k--) deck.push([mix(-w - 0.4, w + 0.4, k / 8) + 0.1, high(mix(-w - 0.4, w + 0.4, k / 8)) + 0.32]);
  pen.poly(wood, deck);
  for (let k = 1; k < 8; k++) pen.line(deep(stage.look, wood, 0.3), 0.03, deck[k], deck[17 - k]);
}

/** A plank across a channel that runs along the picture */
function bridgeAcross(pen: Pen, stage: Stage, w: number) {
  const wood = stage.tint(32, 62, 46);
  const [a, b] = [-w - 0.24, w + 0.24];
  pen.poly(wood, [[a * SLOPE - 0.26, a - 0.05], [a * SLOPE + 0.26, a - 0.05], [b * SLOPE + 0.26, b], [b * SLOPE - 0.26, b]]);
  for (let k = 1; k < 6; k++) {
    const y = mix(a, b, k / 6);
    pen.line(deep(stage.look, wood, 0.3), 0.03, [y * SLOPE - 0.24, y], [y * SLOPE + 0.24, y]);
  }
}

/** The frog reads how high the water is */
function levelReader(pen: Pen, stage: Stage) {
  pen.box(stage.look.pale, 0.2, -1.1, 0.2, 1.16, 0.03);
  for (let k = 0; k < 6; k++) pen.flat(k % 2 ? stage.red : stage.coal, 0.2, -1.02 + k * 0.17, k % 2 ? 0.2 : 0.12, 0.075);
  pen.ball(stage.green, -0.3, 0.04, 0.42, 0.13);
  pen.at(-0.3, 0.0, 0.68, (p) => {
    drawFrog(p, stage, stage.tint(120, 50, 44), stage.look.pale);
    for (const s of [-1, 1]) p.arc(stage.coal, 0.035, s * 0.19, -0.7, 0.11, 0, TAU);
    p.box(stage.look.pale, -0.24, -0.34, 0.36, 0.26, 0.02);
    p.limb(stage.gold, [[0.36, -0.42], [0.14, -0.24]], [0.03, 0.02], 0);
  });
}

/** Only one drop comes, and it takes off its hat */
function politeDrop(pen: Pen, stage: Stage) {
  const water = stage.tint(205, 56, 48);
  pen.disc(withAlpha(stage.look.ink, 0.22), 0.03, 0.0, 0.34, 0.09);
  pen.blob(water, [[0, -0.98], [0.14, -0.7], [0.36, -0.36], [0.28, -0.06], [0, 0.02], [-0.28, -0.06], [-0.36, -0.36], [-0.14, -0.7]]);
  pen.arc(stage.look.pale, 0.05, 0, -0.32, 0.25, 2.4, 3.4);
  for (const s of [-1, 1]) {
    pen.arc(stage.look.ink, 0.04, s * 0.11, -0.4, 0.05, 0.2, Math.PI - 0.2);
    pen.limb(water, [[s * 0.3, -0.3], [s * 0.5, s > 0 ? -0.6 : -0.16]], [0.04, 0.04]);
  }
  pen.arc(stage.look.ink, 0.04, 0, -0.27, 0.09, 0.3, 2.8);
  pen.box(stage.coal, 0.36, -0.98, 0.32, 0.28, 0.04);
  pen.box(stage.coal, 0.26, -0.74, 0.52, 0.08, 0.03);
  pen.flat(stage.red, 0.36, -0.82, 0.32, 0.07);
}

const parcel = (pen: Pen, stage: Stage) => {
  pen.box(stage.look.pale, -0.3, -0.78, 0.44, 0.3, 0.02);
  pen.line(stage.red, 0.03, [-0.28, -0.76], [-0.08, -0.62], [0.12, -0.76]);
  for (const [k, y] of [-0.5, -0.32, -0.12].entries()) pen.line(stage.look.pale, 0.05, [-0.78 - k * 0.07, y], [-1.2 - (k % 2) * 0.24, y]);
};

/** A slice of melon with its red side up */
const melon = (pen: Pen, stage: Stage, x: number, y: number, r: number) => {
  pen.form(stage.green, (c) => { c.arc(x, y, r, 0, Math.PI); c.closePath(); });
  pen.form(stage.look.pale, (c) => { c.arc(x, y, r * 0.86, 0, Math.PI); c.closePath(); }, 0);
  pen.form(stage.red, (c) => { c.arc(x, y, r * 0.76, 0, Math.PI); c.closePath(); }, 0);
  for (const s of [-1, 0, 1]) pen.disc(stage.look.ink, x + s * r * 0.36, y + r * (s ? 0.24 : 0.42), r * 0.07);
};

// scheme-mode: semantic — banks from bg and warm tones, water from the bluest tone, foregrounds for crops, clothes and ducks
export const irrigationDitchDucks: PatternGenerator = {
  name: 'irrigation-ditch-ducks',
  displayName: 'Irrigation Ditch Ducks',
  description:
    'The ducks run the water of the fields: one opens a gate, one is the gate, a duckling is express post, two farmers wait for the same water and share a melon, a frog reads the level, and at the last field only a drop arrives, politely.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const fieldSize = getParam(options, paramDefs, 'fieldSize');
    const channels = getParam(options, paramDefs, 'channels');
    const ducks = getParam(options, paramDefs, 'ducks');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.142, 26);
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const stage = stageFor(ctx, options, colors, unit, 0.026);
    const { pen, halfX, halfY, look, tint, own: rollAt } = stage;
    const { ink, pale, single, night } = look;

    const W = 3.5 * fieldSize;
    const H = 2.85 * fieldSize;
    // The spring lies near the middle of the picture. All water comes from it.
    const [offX, offY] = [(slideX - 0.5) * W * 1.2, (slideY - 0.5) * H * 1.1];
    const order = orderOf(CROPS.length, first);
    const path = ground(stage, pick([46, 34, 86], hue), 80, 26, 34);
    const bank = single ? lerpColor(ink, pale, night ? 0.36 : 0.72) : lerpColor(path, stage.brown, 0.36);
    const water = single ? lerpColor(ink, pale, night ? 0.2 : 0.42) : tint(206, night ? 46 : 56, 50);
    const at = (u: number, v: number): Dot => [offX + u + v * SLOPE, offY + v];
    const rows = placesIn(halfY, offY, H, H + 1.2);
    const columns = (row: number, margin = W + 1) => placesIn(halfX, offX + (row + 0.5) * H * SLOPE, W, margin);
    /** How far a channel lies above or below its row between two of its bends */
    const level = (i: number, row: number) => row * H + [0, 0.42, -0.16, 0.26, -0.3][wrap(i * 2 + row * 3, 5)] * 0.9;
    const widthAt = (i: number) => channels * Math.max(0.17, 0.3 - Math.abs(i) * 0.022);
    pen.flat(path, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    // The branches and their side channels, as lines with a half width
    const lines: { points: Dot[]; wide: number; n: number }[] = rows.map((row) => ({ points: [at(0, row * H), at(0, (row + 1) * H)], wide: 0.34 * channels, n: wrap(row, 6) }));
    for (const row of rows) for (const i of columns(row)) {
      const n = wrap(i + row * 2, 6);
      const y = level(i, row);
      lines.push({ points: [at(i * W + 0.32, y), at((i + 1) * W - 0.32, y), at((i + 1) * W + 0.32, level(i + 1, row))], wide: widthAt(i < 0 ? i + 1 : i), n });
      if (i) lines.push({ points: [at(i * W, (level(i - 1, row) + y) / 2), at(i * W, (level(i - 1, row + 1) + level(i, row + 1)) / 2 - 0.78)], wide: widthAt(i) * 0.86, n: n + 1 });
    }
    const flow = (color: string, more: number, dy = 0) => {
      for (const { points, wide } of lines) pen.stroke(color, (wide + more) * 2, (c) => { for (const [x, y] of points) c.lineTo(x, y + dy); });
    };
    const spring = at(0, (level(-1, 0) + level(0, 0)) / 2);
    const round = (color: string, r: number, dy = 0, rim?: number) => pen.ball(color, spring[0], spring[1] + dy, r, r * 0.68, 0, rim);
    flow(deep(look, bank, 0.6), 0.185);
    round(deep(look, bank, 0.6), 1.28, 0, 0);
    flow(bank, 0.16);
    round(bank, 1.25, 0, 0);
    flow(deep(look, bank, 0.5), 0.0);
    flow(water, -0.02, 0.045);
    round(deep(look, bank, 0.5), 0.99, 0, 0);
    round(water, 0.96, 0.05, 0);
    // The current
    for (const { points, wide, n } of lines) for (let k = 1; k < points.length; k++) {
      const [a, b] = [points[k - 1], points[k]];
      const far = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const steps = Math.floor(far / 0.75);
      for (let s = 0; s < steps; s++) {
        const [t, side] = [(s + 0.3 + (n % 3) * 0.15) / steps, ((s + n) % 2 ? 0.36 : -0.36) * wide];
        const [dx, dy] = [(b[0] - a[0]) / far, (b[1] - a[1]) / far];
        const [x, y] = between(a, b, t);
        if (Math.abs(y) < halfY + 1) pen.line(lerpColor(water, pale, night ? 0.35 : 0.6), 0.035, [x - dy * side, y + dx * side + 0.04], [x - dy * side + dx * 0.26, y + dx * side + dy * 0.26 + 0.04]);
      }
    }
    for (const k of [1, 2, 4, 5, 7, 8, 10, 11]) {
      const angle = (k / 12) * TAU;
      pen.ball(lerpColor(ink, pale, night ? 0.5 : 0.7), spring[0] + Math.cos(angle) * 1.12, spring[1] + Math.sin(angle) * 0.76, 0.19, 0.14);
    }

    const kinds: readonly Feather[] = [
      { body: pale, head: pale, wing: lerpColor(pale, ink, 0.12), beak: stage.gold },
      { body: tint(30, 58, 34), head: stage.green, wing: stage.brown, beak: stage.gold },
      { body: stage.brown, head: stage.brown, wing: tint(32, 60, 40), beak: stage.gold },
      { body: stage.coal, head: stage.coal, wing: stage.blue, beak: stage.red },
    ].map((f) => (contrastRatio(f.body, water) < 1.25 ? { ...f, body: pale } : f));
    const young: Feather = { body: light(look, stage.gold, 0.25), head: light(look, stage.gold, 0.25), wing: stage.gold, beak: stage.red };
    const feather = (n: number) => kinds[wrap(n, 4)];

    const fieldOf = (i: number, row: number) => {
      const n = i * 3 + row * 5;
      const own = rollAt(6, i, row);
      const dry = wrap(i * 2 + row * 5, 11) === 4;
      const crop = CROPS[order[wrap(i * 4 + row * 3, CROPS.length)]];
      const gap = 0.4 * channels + 0.12;
      const [u0, u1, v0, v1] = [i * W + gap, (i + 1) * W - gap, level(i, row) + gap, level(i, row + 1) - gap - 0.04];
      const spot = (u: number, v: number): Dot => at(mix(u0, u1, u), mix(v0, v1, v));
      const soil = single ? lerpColor(ink, pale, night ? 0.26 + own[0] * 0.08 : 0.54 + own[0] * 0.1) : dry ? tint(34, night ? 44 : 66, 30) : tint(crop.soil[0], crop.soil[1] + (night ? -8 : 8), crop.soil[2]);
      return { n, own, dry, crop, spot, soil };
    };
    // The four fields at the spring lose the corner where it is
    for (const row of rows) for (const i of columns(row)) {
      const { spot, soil } = fieldOf(i, row);
      const cut = i === 0 || i === -1 ? (row === 0 ? (i ? 1 : 0) : row === -1 ? (i ? 2 : 3) : -1) : -1;
      const square = [spot(0, 0), spot(1, 0), spot(1, 1), spot(0, 1)];
      pen.poly(soil, square.flatMap((corner, k) => (k === cut ? [between(corner, square[(k + 3) % 4], 0.26), between(corner, square[(k + 1) % 4], 0.26)] : [corner])));
    }

    for (const row of rows) {
      const seen = columns(row);
      // Fields
      for (const i of seen) {
        const { n, own, dry, crop, spot, soil } = fieldOf(i, row);
        const [many, deepRows] = [Math.max(2, Math.round(crop.plants[0] * fieldSize)), Math.max(2, Math.round(crop.plants[1] * fieldSize))];
        if (dry) {
          for (let k = 0; k < 9; k++) {
            const [x, y] = spot(0.12 + (k % 5) * 0.19, 0.2 + ((k * 3) % 7) * 0.1);
            pen.line(deep(look, soil, 0.4), 0.035, [x - 0.2, y - 0.08], [x, y], [x + 0.06, y + 0.16]);
            pen.line(deep(look, soil, 0.4), 0.035, [x, y], [x + 0.22, y - 0.07]);
          }
        } else for (let r = 0; r < deepRows; r++) {
          const v = (r + 0.72) / deepRows;
          pen.line(deep(look, soil, 0.2), 0.09, spot(0.04, v), spot(0.96, v));
          for (let k = 0; k < many; k++) {
            // The people need some room at the front
            if (v > 0.62 && k > many * 0.52 && k < many * 0.9 && own[1] < 0.8) continue;
            const [x, y] = spot((k + 0.5) / many, v);
            if (Math.hypot(x - spring[0], (y - spring[1]) * 1.3) < 1.6) continue;
            pen.at(x, y, crop.size, (p) => crop.draw(p, stage, wrap(k * 3 + r + n, 30)));
          }
        }
        // Who works or waits here
        const wear = (k: number): Wear => ({ ...stage.wearAt(n * 7 + k, soil), hat: pick(['straw', 'scarf', 'cap', 'straw', 'turban'] as const, own[2 + (k % 3)]) });
        const [px, py] = spot(0.72, 0.94);
        const job = wrap(i + row * 2, 5);
        if (dry) {
          pen.at(...spot(0.3, 0.86), 0.86, (p) => politeDrop(p, stage));
          person(pen, wear(0), px, py, 1.5, posed(STAND, { hip: [0, -0.44], neck: [-0.13, -0.72], hands: [[-0.34, -0.66], [-0.2, -0.5]], face: -1, nod: -0.1, mood: 'smile' }));
        } else if (own[1] < 0.8) {
          if (job === 0) {
            // Two wait for the same water
            for (const s of [-1, 1]) {
              pen.box(stage.brown, px + s * 0.42 - 0.2, py - 0.28, 0.4, 0.28, 0.05);
              person(pen, { ...wear(s + 2), legs: 'trousers' }, px + s * 0.42, py - 0.28, 1.4, posed(SIT, { hands: [[0.17, -0.32], [0.2, -0.3]], feet: [[0.17, 0.16], [0.1, 0.18]], mood: 'laugh' }), {}, s > 0);
            }
            melon(pen, stage, px, py - 0.74, 0.2);
          } else if (job === 1) person(pen, wear(0), px, py, 1.5, posed(WALK, { neck: [0.12, -0.74], hands: [[0.3, -0.5], [0.16, -0.42]], feet: [[-0.14, 0], [0.14, 0]] }), {
            held: [null, (p) => {
              p.limb(stage.brown, [[-0.12, -0.24], [0.26, 0.4]], [0.016, 0.016], 0.014);
              p.poly(stage.coal, [[0.22, 0.4], [0.34, 0.36], [0.3, 0.46]]);
            }],
          });
          else if (job === 2) person(pen, wear(1), px, py, 1.5, posed(STAND, { hands: [[-0.17, -0.5], [0.17, -0.5]], mood: 'smile' }), {
            held: [null, (p) => {
              p.form(stage.tint(34, 64, 46), (c) => { c.moveTo(-0.42, -0.02); c.lineTo(0.06, -0.02); c.lineTo(0, 0.18); c.lineTo(-0.36, 0.18); c.closePath(); });
              for (const x of [-0.34, -0.22, -0.1, 0.0]) p.ball(x < -0.2 ? stage.red : stage.gold, x, -0.05, 0.07);
            }],
          });
          else if (job === 3) {
            // A scarecrow is a good place to sit
            pen.line(stage.brown, 0.08, [px, py], [px, py - 1.3]);
            pen.line(stage.brown, 0.07, [px - 0.5, py - 0.9], [px + 0.5, py - 0.96]);
            pen.poly(stage.at(n), [[px - 0.46, py - 1.02], [px + 0.46, py - 1.06], [px + 0.44, py - 0.8], [px + 0.2, py - 0.76], [px + 0.26, py - 0.3], [px - 0.24, py - 0.28], [px - 0.2, py - 0.76], [px - 0.44, py - 0.76]]);
            pen.ball(stage.gold, px, py - 1.26, 0.2);
            for (const s of [-1, 1]) pen.disc(ink, px + s * 0.07, py - 1.28, 0.025);
            pen.arc(ink, 0.03, px, py - 1.22, 0.08, 0.2, 2.9);
            pen.at(px + 0.02, py - 1.42, 0.5, (p) => dabbler(p, feather(n + 1), false));
          } else person(pen, wear(2), px, py, 1.5, posed(CHEER, { hands: [[-0.26, -0.96], [0.2, -0.5]], arms: [-1, -1], mood: 'open' }));
        }
        // Ducks between the plants
        for (const [k, [u, v]] of ([[0.2, 1.0], [0.42, 1.03]] as const).entries()) if (!dry && own[4 + k] < ducks * 0.62) {
          const [x, y] = spot(u, v);
          pen.at(x, y, k ? 0.36 : 0.56, (p) => dabbler(p, k ? young : feather(n + 2), false, own[3] < 0.3 ? 'calls' : 'open'), 0, wrap(n + k, 3) === 0);
        }
      }
      // What stands and swims at the channel in front of these fields
      for (const i of seen) {
        const own = rollAt(8, i, row + 1, 5);
        const n = i * 4 + row * 7;
        const y = level(i, row + 1);
        const w = widthAt(i < 0 ? i + 1 : i);
        const swim = (t: number, size: number, f: Feather, mood: 'open' | 'shut' | 'calls' = 'open', extra?: (p: Pen) => void) => pen.at(...at(mix(i * W + 0.5, (i + 1) * W - 0.4, t), y + 0.12), size, (p) => {
          dabbler(p, f, true, mood);
          extra?.(p);
        }, 0, i < 0);
        const act = wrap(i + row * 3, 4);
        if (i < 5 && i > -6) {
          if (act === 0 && own[0] < ducks) swim(0.62, 0.54, young, 'calls', (p) => parcel(p, stage));
          if (act === 1) for (const [k, t] of [0.16, 0.34, 0.48, 0.62].entries()) if (own[k] < ducks) swim(i < 0 ? 1 - t : 0.8 - t, k === 3 ? 0.66 : 0.36, k === 3 ? feather(n) : young);
          if (act === 2 && own[1] < ducks) swim(0.3, 0.64, feather(n + 1), 'shut');
          if (act >= 2 && own[2] < ducks) swim(0.72, 0.62, feather(n), own[3] < 0.4 ? 'calls' : 'open');
          if (act === 3) {
            const [bx, by] = at((i + 0.34) * W, y);
            pen.at(bx, by, 1, (p) => bridgeAcross(p, stage, w));
          }
        }
        if (!i) continue;
        // At the head of each side channel
        const [hx, hy] = at(i * W + 0.1, (level(i - 1, row + 1) + y) / 2 + 0.62 * Math.max(0.8, fieldSize));
        const side = widthAt(i) * 0.86;
        const what = wrap(i + row * 2 + Math.floor(first * 5), 5);
        if (what === 0) {
          pen.at(hx, hy, 1, (p) => gate(p, stage, side + 0.04, 0.26));
          if (own[5] < ducks) pen.at(hx + side + 0.44, hy - 0.02, 0.66, (p) => {
            dabbler(p, feather(n + 3), false, 'calls');
            p.limb(feather(n + 3).wing, [[0.06, -0.44], [0.4, -0.72], [0.66, -1.36]], [0.09, 0.08, 0.05]);
          }, 0, true);
        } else if (what === 1) {
          // This duck is the gate
          pen.disc(lerpColor(water, pale, 0.5), hx, hy - 0.2, side * 1.1, 0.1);
          pen.at(hx, hy + 0.16, 0.86, (p) => {
            const f = feather(n * 2);
            for (const s of [-1, 1]) {
              p.limb(f.wing, [[s * 0.2, -0.42], [s * 0.46, -0.52], [s * (0.56 + side * 0.4), -0.32]], [0.11, 0.1, 0.05]);
              p.poly(f.beak, [[s * 0.12 - 0.09, 0.04], [s * 0.12 + 0.09, 0.04], [s * 0.12, -0.1]]);
            }
            p.ball(f.body, 0, -0.32, 0.4, 0.34);
            p.ball(f.head, 0, -0.76, 0.23, 0.22);
            for (const s of [-1, 1]) p.disc(distinct(f.head, [ink, pale], 90), s * 0.1, -0.8, 0.032);
            p.blob(f.beak, [[-0.13, -0.7], [0, -0.76], [0.13, -0.7], [0, -0.62]]);
          });
        } else if (what === 2) {
          pen.at(hx, hy, 1, (p) => bridge(p, stage, side));
          const wear = { ...stage.wearAt(n * 3 + 1, bank), hat: 'straw' as const };
          person(pen, wear, hx + 0.02, hy - 0.16, 1.45, posed(WALK, { hands: [[0.24, -0.56], [0.12, -0.52]], mood: 'smile' }), {
            held: [null, (p) => {
              p.box(stage.at(n), 0.04, -0.02, 0.2, 0.2, 0.03);
              p.arc(stage.coal, 0.018, 0.14, -0.01, 0.09, Math.PI, TAU);
            }],
          }, own[6] < 0.5);
        } else if (what === 3) pen.at(hx, hy + 0.1, 0.94, (p) => levelReader(p, stage));
        else {
          pen.at(hx, hy, 1, (p) => gate(p, stage, side + 0.04, 0));
          if (own[5] < ducks) pen.at(hx, hy - 1.02, 0.56, (p) => dabbler(p, feather(n + 1), false, 'shut'));
        }
      }
      // The spring and the one who says who gets water
      if (row === -1) {
        const [sx, sy] = spring;
        for (const [dx, h] of [[-0.16, 0.5], [0.16, 0.6], [0, 0.86]]) pen.limb(lerpColor(water, pale, 0.55), [[sx + dx * 0.6, sy], [sx + dx, sy - h], [sx + dx * 2.2, sy - h * 0.8]], [0.09, 0.075, 0.05], 0.02);
        for (const [dx, dy] of [[-0.46, -0.6], [0.5, -0.66], [0.1, -1.06], [-0.2, -0.94]]) pen.ball(lerpColor(water, pale, 0.55), sx + dx, sy + dy, 0.05, undefined, 0, 0.018);
        for (const k of [0, 1, 2]) pen.arc(lerpColor(water, pale, 0.6), 0.04, sx, sy + 0.05, 0.34 + k * 0.22, 0.4 + k * 0.4, 1.6 + k * 0.4);
        pen.at(sx + 0.86, sy + 0.62, 0.92, (p) => {
          dabbler(p, kinds[0], false, 'calls');
          p.at(0.32, -0.8, 0.16, (q) => drawHat(q, 'cap', stage.red, true), 0, false, 0.13);
          p.limb(kinds[0].wing, [[0, -0.42], [0.3, -0.5], [0.66, -0.42]], [0.1, 0.08, 0.05]);
        }, 0, true);
        if (rollAt(1, 0, 0, 9)[0] < ducks) pen.at(sx - 0.5, sy + 0.24, 0.5, (p) => dabbler(p, young, true));
      }
    }
    ctx.restore();
  },
};
