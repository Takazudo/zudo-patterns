import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'kitchenSize', label: 'Kitchen Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'gadgets', label: 'Gadgets', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'mishaps', label: 'Mishaps', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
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

// ── Animals, about one unit long, feet at y = 0, turned to the right ─────────

function drawCat(pen: Pen, fur: string, dark: string, pose: 'sit' | 'sleep' | 'walk' | 'reach') {
  const { look } = pen;
  const head = (x: number, y: number, shut = false) => pen.at(x, y, 0.24, (h) => {
    h.poly(fur, [[-0.95, -0.2], [-0.85, -1.35], [-0.2, -0.85], [0.2, -0.85], [0.85, -1.35], [0.95, -0.2]]);
    h.ball(fur, 0, 0, 1.02, 0.86);
    h.facet(fur, [-0.8, -0.2], [-0.7, -0.95], [0.7, -0.95], [0.8, -0.2]);
    if (shut) for (const side of [-1, 1]) h.arc(dark, 0.12, side * 0.42, -0.08, 0.2, 0.2, Math.PI - 0.2);
    else for (const side of [-1, 1]) h.disc(dark, side * 0.42, -0.02, 0.13, 0.2);
    h.facet(near(look, 350, 0.6), [-0.13, 0.22], [0.13, 0.22], [0, 0.38]);
    if (h.pixel > 16) for (const side of [-1, 1]) for (const dy of [0.22, 0.42]) h.line(dark, 0.05, [side * 0.55, dy], [side * 1.25, dy + (dy - 0.32) * 0.8]);
  }, 0, false, 0.1);
  if (pose === 'sleep') {
    pen.ball(fur, 0, -0.24, 0.52, 0.25);
    for (const x of [-0.14, 0.04, 0.22]) pen.curve(dark, 0.04, [[x, -0.47 + Math.abs(x) * 0.05], [x + 0.05, -0.38], [x + 0.03, -0.3]]);
    pen.limb(fur, [[-0.42, -0.14], [-0.4, -0.03], [0.05, -0.02], [0.26, -0.05]], [0.06, 0.07, 0.065, 0.05]);
    head(0.4, -0.24, true);
  } else if (pose === 'sit') {
    pen.limb(fur, [[-0.24, -0.08], [-0.5, -0.06], [-0.56, -0.3], [-0.46, -0.42]], [0.06, 0.06, 0.055, 0.04]);
    pen.form(fur, (c) => {
      c.moveTo(-0.3, 0);
      c.bezierCurveTo(-0.46, -0.4, -0.12, -0.5, -0.04, -0.78);
      c.lineTo(0.22, -0.78);
      c.quadraticCurveTo(0.3, -0.4, 0.26, 0);
      c.closePath();
    });
    pen.line(dark, 0.02, [0.12, 0], [0.12, -0.26]);
    head(0.1, -0.88);
  } else if (pose === 'walk') {
    pen.limb(fur, [[-0.4, -0.42], [-0.62, -0.56], [-0.6, -0.86], [-0.48, -0.94]], [0.05, 0.05, 0.05, 0.035]);
    for (const [x, to] of [[-0.3, -0.38], [0.22, 0.32]]) pen.limb(deep(look, fur, 0.2), [[x, -0.34], [to, 0]], [0.07, 0.05]);
    pen.blob(fur, [[-0.42, -0.5], [0, -0.52], [0.36, -0.56], [0.36, -0.3], [0, -0.24], [-0.4, -0.26]]);
    for (const [x, to] of [[-0.28, -0.2], [0.26, 0.18]]) pen.limb(fur, [[x, -0.34], [to, 0]], [0.075, 0.05]);
    for (const x of [-0.2, -0.02, 0.16]) pen.line(dark, 0.04, [x, -0.52], [x + 0.02, -0.4]);
    head(0.46, -0.68);
  } else {
    // Stands on its hind legs with a paw up
    pen.limb(fur, [[-0.1, -0.12], [-0.4, -0.04], [-0.6, -0.16], [-0.58, -0.36]], [0.05, 0.05, 0.05, 0.035]);
    pen.limb(fur, [[-0.04, -0.2], [0, 0]], [0.11, 0.06]);
    pen.limb(fur, [[0.08, -0.7], [0.32, -0.98], [0.36, -1.18]], [0.06, 0.05, 0.055]);
    pen.limb(fur, [[-0.06, -0.24], [0.02, -0.52], [0.06, -0.78]], [0.17, 0.14, 0.11]);
    pen.limb(fur, [[0.06, -0.7], [0.24, -0.6], [0.32, -0.7]], [0.06, 0.05, 0.05]);
    head(0.02, -0.98);
  }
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

/** A small dog, sitting or on the run, turned to the right */
function drawDog(pen: Pen, { look }: Kit, fur: string, band: string, runs = false) {
  const dark = deep(look, fur, 0.38);
  if (runs) {
    pen.limb(fur, [[-0.36, -0.42], [-0.56, -0.56], [-0.62, -0.72]], [0.06, 0.045, 0.025]);
    pen.limb(dark, [[-0.28, -0.32], [-0.5, -0.2], [-0.62, -0.08]], [0.08, 0.05, 0.04]);
    pen.limb(dark, [[0.22, -0.34], [0.42, -0.24], [0.6, -0.18]], [0.07, 0.045, 0.04]);
    pen.blob(fur, [[-0.42, -0.42], [-0.2, -0.54], [0.14, -0.52], [0.34, -0.56], [0.36, -0.34], [0.1, -0.26], [-0.26, -0.26]]);
    pen.limb(fur, [[-0.28, -0.34], [-0.36, -0.18], [-0.48, -0.02]], [0.1, 0.055, 0.045]);
    pen.limb(fur, [[0.26, -0.36], [0.4, -0.18], [0.52, -0.06]], [0.085, 0.05, 0.045]);
  } else {
    pen.limb(fur, [[-0.24, -0.1], [-0.44, -0.18], [-0.46, -0.4]], [0.06, 0.05, 0.025]);
    pen.blob(fur, [[-0.3, -0.01], [-0.3, -0.26], [-0.02, -0.58], [0.2, -0.6], [0.24, -0.3], [0.2, -0.01]]);
    pen.limb(fur, [[0.14, -0.4], [0.2, -0.04]], [0.075, 0.055]);
  }
  pen.at(runs ? 0.42 : 0.16, runs ? -0.68 : -0.74, 1, (p) => {
    p.limb(band, [[-0.12, 0.13], [0.1, 0.14]], [0.045, 0.045]);
    p.blob(fur, [[-0.2, -0.04], [-0.12, -0.19], [0.08, -0.2], [0.2, -0.08], [0.36, -0.03], [0.36, 0.08], [0.14, 0.12], [-0.12, 0.13]]);
    p.blob(dark, [[-0.1, -0.18], [-0.26, -0.06], [-0.24, 0.14], [-0.12, 0.12], [-0.03, -0.08]]);
    p.disc(look.ink, 0.37, -0.03, 0.042, 0.034);
    p.disc(look.ink, 0.1, -0.06, 0.028);
    p.arc(look.ink, 0.02, 0.24, 0.0, 0.08, 0.5, 2);
  });
}

/** A pen at the middle of the picture, and half of the picture's size in its units. The caller restores the context. */
function stageOf(ctx: Ctx, { width, height }: PatternOptions, look: Look, unit: number, rim = 0.026) {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

interface Kitchen extends Kit {
  at: (i: number) => string;
  /** Pastel paint of the machines */
  soft: (i: number) => string;
  metal: string;
  wood: string;
  /** How much goes wrong, 0 to 1 */
  mess: number;
}

// ── Wall papers of that time: a cell of one unit about the pen ─────────

type Paper = (pen: Pen, a: string, b: string, n: number) => void;
const PAPERS: readonly Paper[] = [
  // Stars like atoms
  (pen, a, b, n) => {
    for (let i = 0; i < 4; i++) pen.line(i % 2 ? a : b, 0.035, polar(0.3 - (i % 2) * 0.08, i * 0.785 + n), polar(-0.3 + (i % 2) * 0.08, i * 0.785 + n));
    for (let i = 0; i < 4; i++) pen.disc(b, ...polar(0.32, i * 1.571 + n), 0.045);
    pen.disc(a, 0, 0, 0.075);
  },
  // Harlequin
  (pen, a, b, n) => {
    pen.facet(n % 2 ? a : b, [0, -0.5], [0.34, 0], [0, 0.5], [-0.34, 0]);
    pen.disc(b, 0.5, 0, 0.06);
  },
  // Boomerangs
  (pen, a, b, n) => pen.at(0, 0, 1, (p) => {
    p.limb(n % 2 ? a : b, [[-0.28, 0.16], [0, -0.16], [0.28, 0.14]], [0.05, 0.12, 0.05], 0);
    p.disc(n % 2 ? b : a, 0.02, 0.2, 0.06);
  }, n * 1.9),
  // Leaves on a stem
  (pen, a, b) => {
    pen.line(b, 0.03, [0, 0.5], [0, -0.42]);
    for (const [y, r] of [[0.26, 0.2], [0.0, 0.17], [-0.24, 0.13]]) for (const s of [-1, 1]) pen.disc(s > 0 ? a : b, s * r * 0.95, y - 0.03, r * 0.85, r * 0.42, s * -0.4);
  },
  // Ovals, one in the other
  (pen, a, b, n) => {
    pen.disc(a, 0, 0, 0.36, 0.44);
    pen.disc(b, 0, n % 2 ? 0.08 : -0.08, 0.24, 0.3);
    pen.disc(a, 0, n % 2 ? 0.14 : -0.14, 0.11, 0.15);
  },
  // Broad and narrow stripes
  (pen, a, b) => {
    pen.flat(a, -0.4, -0.52, 0.34, 1.04);
    for (const x of [0.06, 0.2, 0.34]) pen.flat(b, x, -0.52, 0.05, 1.04);
  },
];

/** Thin legs that stand apart */
const legs = (pen: Pen, { wood, gold }: Kitchen, xs: readonly number[], y: number) => {
  for (const x of xs) {
    pen.limb(wood, [[x, y], [x + Math.sign(x) * 0.09, 0]], [0.034, 0.018]);
    pen.disc(gold, x + Math.sign(x) * 0.09, -0.015, 0.024);
  }
};
const heart = (pen: Pen, color: string, x: number, y: number, r: number, turn = 0) => pen.at(x, y, r, (p) => p.form(color, (c) => {
  c.moveTo(0, 0.9);
  c.bezierCurveTo(-1.5, -0.2, -0.7, -1.2, 0, -0.45);
  c.bezierCurveTo(0.7, -1.2, 1.5, -0.2, 0, 0.9);
}, pen.rim * 0.7 / r), turn);
const steam = (pen: Pen, color: string, puffs: readonly (readonly [number, number, number])[]) => puffs.forEach(([x, y, r]) => pen.ball(color, x, y, r, r * 0.9, 0, 0.016));
const dials = (pen: Pen, { gold, red, line }: Kitchen, x: number, y: number, count: number) => {
  for (let i = 0; i < count; i++) {
    pen.ball(i % 2 ? red : gold, x + i * 0.13, y, 0.045, undefined, 0, 0.014);
    pen.line(line, 0.014, [x + i * 0.13, y], [x + i * 0.13 + 0.02, y - 0.03]);
  }
};
const toast = (pen: Pen, { tint, look }: Kitchen, x: number, y: number, turn: number, butter: boolean) => pen.at(x, y, 1, (p) => {
  const crust = tint(28, 56, 50);
  p.box(crust, -0.09, -0.09, 0.18, 0.18, [0.06, 0.06, 0.02, 0.02], 0.018);
  p.flat(butter ? light(look, tint(48, 80, 70), 0.2) : tint(36, 78, 44), -0.06, -0.06, 0.12, 0.12, 0.03);
}, turn);

const STAND: Pose = { hip: [0, -0.44], neck: [0, -0.78], hands: [[-0.2, -0.5], [0.2, -0.5]], feet: [[-0.08, 0], [0.08, 0]], face: 0 };

/** What stands in the kitchen: 1.6 wide, up to 1.7 high, on y = 0 */
type Scene = (pen: Pen, kitchen: Kitchen, wear: Wear, n: number) => void;

const SCENES: readonly Scene[] = [
  // Butters the toast, on both sides
  (pen, k, wear, n) => {
    const { metal, gold, soft, look } = k;
    legs(pen, k, [-0.5, 0.3], -0.5);
    pen.box(soft(n), -0.66, -0.56, 1.1, 0.13, 0.06);
    for (let i = 0; i < 6; i++) pen.disc(metal, -0.56 + i * 0.18, -0.495, 0.035);
    pen.box(soft(n + 1), -0.62, -1.24, 0.98, 0.34, [0.17, 0.17, 0.04, 0.04]);
    dials(pen, k, -0.44, -1.08, 3);
    pen.ball(look.pale, 0.16, -1.07, 0.09);
    pen.line(k.red, 0.02, [0.16, -1.07], [0.21, -1.12]);
    for (const [x, s] of [[-0.34, 1], [0.12, -1]] as const) {
      pen.line(metal, 0.045, [x, -0.92], [x + s * 0.05, -0.82], [x - s * 0.02, -0.74]);
      pen.box(gold, x - 0.07, -0.75, 0.16, 0.055, 0.02, 0.016);
    }
    toast(pen, k, -0.35, -0.65, 0, false);
    toast(pen, k, 0.12, -0.65, 0, true);
    if (k.mess > 0.35) for (const [x, y, t] of [[0.34, -1.42, 0.5], [0.02, -1.5, -0.4]]) toast(pen, k, x, y, t, true);
    drawPerson(pen, { ...wear, child: false }, { ...STAND, hip: [0.64, -0.44], neck: [0.64, -0.78], hands: [[0.42, -0.66], [0.88, -0.56]], feet: [[0.56, 0], [0.72, 0]], face: -1, mood: 'open' });
  },
  // In love with the kettle
  (pen, k, _, n) => {
    const { metal, soft, look, red, line } = k;
    legs(pen, k, [-0.6, 0.6], -0.52);
    pen.blob(k.at(n + 1), [[-0.78, -0.56], [-0.3, -0.64], [0.1, -0.59], [0.5, -0.64], [0.78, -0.55], [0.5, -0.47], [-0.5, -0.47]]);
    pen.box(soft(n), -0.68, -0.78, 0.36, 0.2, [0.1, 0.1, 0.02, 0.02]);
    pen.limb(metal, [[-0.5, -0.8], [-0.62, -1.24]], [0.06, 0.05]);
    pen.limb(metal, [[-0.62, -1.24], [-0.16, -1.36]], [0.05, 0.045]);
    for (const [x, y] of [[-0.5, -0.8], [-0.62, -1.24]]) pen.ball(soft(n), x, y, 0.09);
    // The hand holds a flower
    pen.at(-0.12, -1.34, 1, (p) => {
      p.ball(soft(n), 0, 0, 0.13);
      for (const x of [-0.045, 0.055]) {
        p.disc(look.pale, x, -0.02, 0.042);
        p.disc(line, x + 0.014, -0.01, 0.024);
      }
      p.arc(line, 0.018, 0.005, 0.03, 0.05, 0.3, Math.PI - 0.3);
      for (const s of [-1, 1]) p.curve(metal, 0.045, [[0.06, s * 0.1], [0.2, s * 0.12], [0.24, s * 0.03]]);
      p.line(k.green, 0.028, [0.22, 0.12], [0.24, -0.14]);
      for (let i = 0; i < 5; i++) p.disc(red, ...polar(0.055, i * 1.257, 0.24, -0.18), 0.04);
      p.disc(k.gold, 0.24, -0.18, 0.03);
    });
    pen.at(0.42, -0.6, 1, (p) => {
      const tone = k.at(n + 3);
      p.limb(tone, [[0.16, -0.16], [0.32, -0.2], [0.36, -0.38]], [0.06, 0.04, 0.03]);
      p.arc(k.wood, 0.045, 0, -0.32, 0.17, Math.PI + 0.2, TAU - 0.2);
      p.blob(tone, [[-0.24, -0.01], [-0.22, -0.2], [-0.1, -0.33], [0.1, -0.33], [0.22, -0.2], [0.24, -0.01]]);
      p.ball(k.gold, 0, -0.37, 0.04);
      for (const x of [-0.1, 0.06]) p.arc(line, 0.02, x, -0.17, 0.035, Math.PI + 0.2, TAU - 0.2);
      for (const x of [-0.15, 0.12]) p.disc(withAlpha(red, 0.5), x, -0.11, 0.035, 0.024);
      p.arc(line, 0.018, -0.02, -0.12, 0.04, 0.3, Math.PI - 0.3);
    });
    for (const [x, y, r, t] of [[0.2, -1.2, 0.07, -0.2], [0.42, -1.36, 0.1, 0.2], [0.16, -1.54, 0.08, 0.1]]) heart(pen, red, x, y, r, t);
  },
  // The dog is washed by mistake
  (pen, k, wear, n) => {
    const { soft, look, metal, blue, gold, tint, line } = k;
    legs(pen, k, [-0.52, 0.24], -0.2);
    pen.box(soft(n), -0.68, -1.12, 1.06, 0.96, 0.12);
    pen.ball(metal, -0.15, -0.58, 0.37);
    const glass = (c: Ctx) => c.arc(-0.15, -0.58, 0.3, 0, TAU);
    pen.form(light(look, blue, 0.55), glass);
    pen.clip(glass, () => {
      for (const x of [-0.36, 0.1]) pen.ball(look.pale, x, -0.44, 0.09, 0.17, 0.3);
      pen.at(-0.2, -0.24, 0.72, (p) => drawDog(p, k, tint(30, 60, 46), k.red));
      pen.form(withAlpha(blue, 0.4), (c) => {
        c.moveTo(-0.5, -0.36);
        c.quadraticCurveTo(-0.3, -0.44, -0.15, -0.36);
        c.quadraticCurveTo(0, -0.28, 0.2, -0.38);
        c.lineTo(0.2, -0.2);
        c.lineTo(-0.5, -0.2);
      }, 0);
    });
    dials(pen, k, -0.54, -1.02, 4);
    for (const [x, y, r] of [[0.1, -1.2, 0.08], [0.24, -1.32, 0.06], [-0.1, -1.26, 0.06], [0.02, -1.42, 0.09], [-0.4, -1.2, 0.05]]) if (k.mess > 0.15) {
      pen.ball(withAlpha(look.pale, 0.85), x, y, r, undefined, 0, 0.014);
      pen.disc(gold, x - r * 0.3, y - r * 0.3, r * 0.2);
    }
    drawPerson(pen, { ...wear, child: true }, { ...STAND, hip: [0.62, -0.35], neck: [0.62, -0.62], hands: [[0.44, -0.56], [0.78, -0.4]], feet: [[0.54, 0], [0.7, 0]], face: -1, mood: 'open' });
    pen.line(line, 0.012, [-0.68, -0.98], [-0.68, -0.98]);
  },
  // Father reads while it all smokes
  (pen, k, wear, n) => {
    const { soft, coal, red, gold, look, metal } = k;
    legs(pen, k, [-0.66, -0.3], -0.16);
    pen.box(soft(n + 2), -0.78, -0.96, 0.62, 0.82, 0.06);
    pen.box(coal, -0.69, -0.62, 0.44, 0.34, 0.05);
    pen.blob(red, [[-0.6, -0.32], [-0.58, -0.46], [-0.5, -0.42], [-0.46, -0.54], [-0.38, -0.42], [-0.34, -0.32]], 0.014);
    dials(pen, k, -0.66, -0.76, 4);
    pen.box(metal, -0.66, -1.08, 0.36, 0.12, 0.03);
    const smoke = lerpColor(coal, look.pale, 0.55);
    steam(pen, smoke, ([[-0.46, -1.2, 0.1], [-0.36, -1.36, 0.13], [-0.52, -1.52, 0.14], [-0.28, -1.6, 0.12], [-0.1, -1.5, 0.09]] as const).slice(0, 2 + Math.round(k.mess * 3)));
    // An egg of a chair
    pen.line(metal, 0.05, [0.4, -0.02], [0.4, -0.24]);
    pen.box(metal, 0.18, -0.05, 0.44, 0.05, 0.02);
    pen.blob(k.at(n), [[0.06, -0.3], [0.2, -0.98], [0.5, -1.2], [0.8, -0.96], [0.76, -0.4], [0.5, -0.2]]);
    pen.blob(light(look, k.at(n), 0.4), [[0.18, -0.36], [0.28, -0.9], [0.5, -1.06], [0.68, -0.88], [0.66, -0.44], [0.46, -0.3]], 0);
    drawPerson(pen, { ...wear, child: false, legs: 'trousers', style: 0, hat: 'none', build: 1.15, specs: k.line }, { hip: [0.46, -0.38], neck: [0.48, -0.72], hands: [[0.2, -0.64], [0.26, -0.56]], feet: [[0.02, -0.02], [0.14, -0.02]], face: -1, mood: 'smile' });
    pen.poly(look.pale, [[-0.02, -0.82], [0.14, -0.76], [0.3, -0.84], [0.3, -0.5], [0.14, -0.44], [-0.02, -0.5]]);
    for (const y of [-0.7, -0.62, -0.54]) pen.line(metal, 0.018, [0.19, y + 0.01], [0.27, y - 0.02]);
    pen.box(gold, 0.03, -0.72, 0.07, 0.1, 0, 0);
  },
  // Eggs, straight from the source
  (pen, k, wear, n) => {
    const { look, red, gold, line, soft, metal, coal } = k;
    legs(pen, k, [-0.42, 0.06], -0.62);
    pen.box(soft(n + 1), -0.62, -0.7, 0.84, 0.12, 0.05);
    pen.box(k.at(n), -0.56, -1.12, 0.6, 0.42, 0.08);
    pen.blob(gold, [[-0.6, -1.12], [-0.4, -1.2], [-0.1, -1.2], [0.08, -1.12]]);
    pen.blob(look.pale, [[-0.52, -1.42], [-0.38, -1.3], [-0.2, -1.32], [-0.14, -1.52], [0, -1.55], [0.06, -1.4], [0.0, -1.16], [-0.42, -1.16]]);
    pen.blob(red, [[-0.13, -1.52], [-0.12, -1.64], [-0.06, -1.58], [-0.01, -1.66], [0.03, -1.54]], 0.016);
    pen.facet(gold, [0.05, -1.46], [0.15, -1.42], [0.05, -1.38]);
    pen.disc(line, -0.03, -1.45, 0.02);
    pen.curve(metal, 0.12, [[0.02, -0.9], [0.24, -0.88], [0.26, -0.66], [0.42, -0.6]]);
    pen.ball(look.pale, 0.26, -0.72, 0.05, 0.065, 0, 0.014);
    pen.ball(look.pale, 0.12, -0.9, 0.065, 0.05, 0, 0.014);
    drawPerson(pen, { ...wear, child: false, legs: 'trousers', hat: 'baker', style: 6 }, { ...STAND, hip: [0.66, -0.44], neck: [0.66, -0.78], hands: [[0.44, -0.4], [0.84, -0.6]], feet: [[0.58, 0], [0.74, 0]], face: -1, mood: 'smile' });
    pen.line(coal, 0.04, [0.44, -0.4], [0.3, -0.38]);
    pen.ball(coal, 0.18, -0.36, 0.16, 0.05);
    pen.disc(look.pale, 0.16, -0.385, 0.1, 0.03);
    pen.disc(gold, 0.16, -0.395, 0.04, 0.02);
    dials(pen, k, -0.46, -0.92, 3);
  },
  // The mixer means it
  (pen, k, wear, n) => {
    const { soft, metal, look } = k;
    const dough = light(look, k.tint(42, 82, 40), 0.2);
    legs(pen, k, [-0.52, 0.2], -0.44);
    pen.box(soft(n), -0.68, -0.5, 1.04, 0.1, 0.05);
    pen.box(k.at(n), -0.62, -1.18, 0.24, 0.7, 0.08);
    pen.box(k.at(n), -0.66, -1.36, 0.86, 0.3, [0.15, 0.15, 0.1, 0.1]);
    pen.disc(look.pale, 0.08, -1.21, 0.06);
    pen.line(metal, 0.04, [0.0, -1.06], [0.0, -0.8]);
    for (const w of [0.1, 0.05]) pen.stroke(metal, 0.022, (c) => c.ellipse(0, -0.78, w, 0.13, 0, 0, TAU));
    pen.form(metal, (c) => {
      c.moveTo(-0.3, -0.84);
      c.quadraticCurveTo(-0.26, -0.5, -0.1, -0.5);
      c.lineTo(0.1, -0.5);
      c.quadraticCurveTo(0.26, -0.5, 0.3, -0.84);
      c.closePath();
    });
    pen.blob(dough, [[-0.28, -0.82], [-0.14, -0.9], [0, -0.85], [0.14, -0.91], [0.28, -0.82], [0, -0.78]]);
    if (k.mess > 0.2) for (const [x, y, r] of [[-0.24, -1.5, 0.05], [0.28, -1.02, 0.07], [0.38, -1.3, 0.055], [0.12, -1.52, 0.07], [0.36, -0.7, 0.05]]) pen.ball(dough, x, y, r, r * 1.3, x * 2, 0.014);
    // An umbrella helps
    drawPerson(pen, { ...wear, child: false, legs: 'skirt' }, { ...STAND, hip: [0.66, -0.44], neck: [0.68, -0.78], hands: [[0.46, -0.76], [0.8, -0.52]], feet: [[0.58, 0], [0.74, 0]], face: -1, mood: 'shut' });
    pen.at(0.46, -0.76, 1, (p) => {
      p.line(k.line, 0.026, [0.08, 0.06], [-0.1, -0.36]);
      p.form(k.at(n + 2), (c) => {
        c.moveTo(-0.36, -0.2);
        c.quadraticCurveTo(-0.24, -0.6, 0.12, -0.52);
        c.quadraticCurveTo(0.24, -0.48, 0.24, -0.36);
        c.quadraticCurveTo(0.12, -0.44, 0.04, -0.32);
        c.quadraticCurveTo(-0.1, -0.4, -0.16, -0.24);
        c.quadraticCurveTo(-0.28, -0.3, -0.36, -0.2);
      });
    });
  },
  // Coffee through seven bulbs
  (pen, k, wear, n) => {
    const { metal, look, wood, soft, red } = k;
    const brew = k.tint(24, 32, 46);
    legs(pen, k, [-0.6, 0.12], -0.5);
    pen.box(soft(n + 1), -0.76, -0.56, 1.06, 0.1, 0.05);
    const glass = light(look, k.blue, 0.72);
    pen.curve(metal, 0.036, [[-0.56, -1.0], [-0.4, -1.46], [-0.24, -1.2], [-0.1, -1.5], [0.08, -1.3], [0.14, -0.82]]);
    for (const [x, y, r, f] of [[-0.56, -0.82, 0.19, 0.2], [-0.22, -1.1, 0.13, 0.3], [0.08, -1.24, 0.11, 0.1]]) {
      const bulb = (c: Ctx) => c.arc(x, y, r, 0, TAU);
      pen.box(glass, x - 0.045, y - r - 0.1, 0.09, 0.14, 0.02);
      pen.form(glass, bulb);
      pen.clip(bulb, () => pen.flat(brew, x - r, y + r * f - r * 0.3, r * 2, r * 2));
      pen.disc(look.pale, x - r * 0.4, y - r * 0.4, r * 0.18);
    }
    pen.blob(red, [[-0.62, -0.57], [-0.6, -0.66], [-0.55, -0.62], [-0.5, -0.68], [-0.48, -0.57]], 0.012);
    pen.line(wood, 0.03, [-0.22, -0.56], [-0.22, -0.96]);
    pen.box(look.pale, 0.06, -0.7, 0.16, 0.14, [0, 0, 0.06, 0.06]);
    pen.disc(brew, 0.14, -0.74, 0.02, 0.04);
    drawPerson(pen, { ...wear, child: false }, { ...STAND, hip: [0.58, -0.44], neck: [0.6, -0.78], hands: [[0.44, -0.8], [0.76, -0.54]], feet: [[0.5, 0], [0.66, 0]], face: -1, mood: 'laugh' });
    pen.box(look.pale, 0.34, -0.92, 0.13, 0.13, [0, 0, 0.05, 0.05]);
    steam(pen, look.pale, [[0.4, -1.06, 0.04], [0.44, -1.16, 0.05]]);
  },
  // Pancakes by catapult
  (pen, k, wear, n) => {
    const { metal, coal, soft, gold } = k;
    const cake = k.tint(34, 70, 56);
    pen.box(soft(n), -0.76, -0.42, 0.62, 0.42, 0.06);
    dials(pen, k, -0.6, -0.22, 3);
    pen.line(metal, 0.05, [-0.45, -0.42], [-0.45, -0.66]);
    pen.line(k.at(n), 0.065, [-0.76, -0.5], [-0.12, -0.84]);
    pen.ball(gold, -0.45, -0.66, 0.055);
    pen.ball(coal, -0.1, -0.86, 0.18, 0.05, -0.45);
    for (const [x, y, t] of [[-0.04, -1.14, -0.5], [0.16, -1.42, 0.2], [0.44, -1.46, 0.5]]) pen.ball(cake, x, y, 0.14, 0.045, t);
    drawPerson(pen, { ...wear, child: false, legs: 'trousers', build: 1.2 }, { ...STAND, hip: [0.54, -0.44], neck: [0.52, -0.78], hands: [[0.32, -1.04], [0.76, -1.06]], feet: [[0.42, 0], [0.66, 0]], mood: 'laugh' });
    for (const x of [0.3, 0.78]) {
      pen.ball(k.look.pale, x, -1.1, 0.16, 0.04);
      if (x > 0.5) for (const i of [0, 1, 2]) pen.ball(cake, x, -1.14 - i * 0.05, 0.12, 0.035, 0, 0.016);
    }
  },
  // The spoon finds the child, mostly
  (pen, k, wear, n) => {
    const { metal, soft, wood, look } = k;
    const mash = k.tint(24, 64, 70);
    legs(pen, k, [-0.5, -0.24], -0.3);
    pen.box(soft(n), -0.64, -0.94, 0.54, 0.66, 0.16);
    dials(pen, k, -0.5, -0.42, 3);
    pen.disc(look.pale, -0.46, -0.72, 0.065);
    pen.disc(look.pale, -0.26, -0.72, 0.065);
    pen.disc(k.line, -0.44, -0.71, 0.035);
    pen.disc(k.line, -0.24, -0.71, 0.035);
    pen.arc(k.line, 0.022, -0.35, -0.62, 0.07, 0.3, Math.PI - 0.3);
    pen.line(metal, 0.045, [-0.36, -0.94], [-0.3, -1.3], [0.16, -1.12]);
    pen.ball(k.at(n), -0.3, -1.3, 0.06);
    pen.ball(metal, 0.22, -1.08, 0.09, 0.045, 0.3);
    pen.disc(mash, 0.22, -1.11, 0.065, 0.035);
    pen.line(wood, 0.04, [0.38, -0.5], [0.28, 0]);
    pen.line(wood, 0.04, [0.68, -0.5], [0.78, 0]);
    pen.box(k.at(n + 2), 0.66, -0.98, 0.08, 0.5, 0.03);
    drawPerson(pen, { ...wear, child: true, style: 4, hat: 'none', legs: 'bare' }, { hip: [0.54, -0.54], neck: [0.53, -0.82], hands: [[0.3, -0.92], [0.76, -0.98]], feet: [[0.4, -0.3], [0.62, -0.28]], legs: [1, -1], face: 0, mood: 'laugh' });
    pen.box(light(look, wood, 0.4), 0.26, -0.64, 0.46, 0.07, 0.03);
    if (k.mess > 0.1) for (const [x, y] of [[0.42, -1.16], [0.66, -0.88], [0.34, -0.72], [0.86, -0.7]]) pen.disc(mash, x, y, 0.035);
  },
  // The refrigerator is polite
  (pen, k, wear, n) => {
    const { soft, look, metal, line, gold, red, green } = k;
    legs(pen, k, [-0.6, -0.2], -0.1);
    const tone = soft(n + 1);
    pen.box(tone, -0.76, -1.5, 0.7, 1.42, 0.16);
    pen.line(deep(look, tone, 0.3), 0.024, [-0.74, -1.0], [-0.08, -1.0]);
    pen.line(metal, 0.045, [-0.16, -0.9], [-0.16, -0.66]);
    for (const x of [-0.54, -0.3]) {
      pen.disc(look.pale, x, -1.26, 0.075);
      pen.disc(line, x + 0.02, -1.25, 0.04);
    }
    pen.arc(line, 0.026, -0.42, -1.18, 0.09, 0.3, Math.PI - 0.3);
    pen.curve(metal, 0.055, [[-0.1, -0.8], [0.06, -0.66], [0.22, -0.74]]);
    pen.curve(metal, 0.055, [[-0.72, -0.8], [-0.84, -0.6], [-0.62, -0.52]]);
    pen.box(look.pale, 0.17, -0.98, 0.14, 0.26, [0.05, 0.05, 0.02, 0.02]);
    pen.box(k.blue, 0.2, -1.04, 0.08, 0.07, 0.01, 0.014);
    for (const [x, y, tone2] of [[-0.62, -1.56, red], [-0.46, -1.56, green], [-0.54, -1.66, gold]] as const) pen.ball(tone2, x, y, 0.075);
    drawPerson(pen, { ...wear, child: true, legs: 'shorts' }, { ...STAND, hip: [0.58, -0.35], neck: [0.58, -0.62], hands: [[0.36, -0.76], [0.72, -0.42]], feet: [[0.5, 0], [0.66, 0]], face: -1, mood: 'laugh' });
  },
  // The cat has a car now
  (pen, k, wear, n) => {
    const { at, metal, coal, gold } = k;
    pen.curve(coal, 0.05, [[-0.3, -0.14], [-0.6, -0.3], [-0.72, -0.8], [-0.9, -1.0]]);
    pen.form(at(n), (c) => {
      c.moveTo(-0.46, -0.04);
      c.bezierCurveTo(-0.46, -0.4, 0.3, -0.42, 0.38, -0.04);
      c.closePath();
    });
    pen.box(metal, -0.5, -0.09, 0.94, 0.09, 0.04);
    pen.ball(gold, 0.24, -0.16, 0.05);
    pen.at(-0.06, -0.3, 0.72, (p) => drawCat(p, n % 2 ? coal : k.tint(30, 62, 58), n % 2 ? k.look.pale : k.brown, 'sit'));
    for (const y of [-0.1, -0.22]) pen.line(k.look.pale, 0.03, [-0.8, y], [-0.6, y]);
    drawPerson(pen, { ...wear, child: false, legs: 'skirt' }, { ...STAND, hip: [0.68, -0.44], neck: [0.7, -0.78], hands: [[0.5, -0.9], [0.84, -0.92]], feet: [[0.6, -0.04], [0.78, 0]], face: -1, mood: 'open' });
  },
  // Peeled potatoes ride home
  (pen, k, wear, n) => {
    const { soft, metal, at, gold } = k;
    const skin = k.tint(34, 62, 40);
    legs(pen, k, [-0.42, 0.06], -0.4);
    pen.box(soft(n), -0.6, -0.46, 0.84, 0.12, 0.06);
    pen.line(metal, 0.05, [-0.18, -0.46], [-0.18, -1.3]);
    for (let i = 0; i < 6; i++) pen.form(i % 2 ? k.look.pale : at(n), (c) => {
      const [a, b] = [-0.18 + (i - 3) * 0.04, -0.66 + i * 0.16];
      c.moveTo(-0.18, -1.52);
      c.lineTo(b, -1.18);
      c.quadraticCurveTo(b + 0.08, -1.1, b + 0.16, -1.18);
      c.lineTo(a * 0 - 0.18, -1.52);
    }, 0.018);
    pen.ball(gold, -0.18, -1.54, 0.05);
    for (const [x, y] of [[-0.56, -0.8], [-0.3, -0.7], [-0.02, -0.84], [0.2, -0.74]]) {
      pen.line(metal, 0.02, [x, -1.14], [x, y]);
      pen.ball(x > -0.1 ? light(k.look, k.tint(48, 82, 50), 0.2) : skin, x, y, 0.09, 0.07, x * 2);
    }
    drawPerson(pen, { ...wear, child: false, legs: 'trousers', style: 6 }, { ...STAND, hip: [0.62, -0.44], neck: [0.62, -0.78], hands: [[0.4, -0.76], [0.8, -0.5]], feet: [[0.54, 0], [0.7, 0]], face: -1 });
    pen.at(0.32, -0.8, 1, (p) => p.ball(skin, 0, 0, 0.08, 0.06, 0.4));
  },
];

/** Clock, shelf, lamp or window on the wall */
function onWall(pen: Pen, k: Kitchen, sort: number, n: number) {
  const { gold, look, line, metal, wood, at } = k;
  if (sort === 0) {
    // A clock like an atom
    for (let i = 0; i < 12; i++) {
      const long = i % 3 ? 0.26 : 0.34;
      pen.line(wood, 0.026, [0, 0], polar(long, i * 0.5236));
      pen.ball(i % 2 ? gold : at(n), ...polar(long, i * 0.5236), 0.045, undefined, 0, 0.014);
    }
    pen.ball(look.pale, 0, 0, 0.17);
    pen.line(line, 0.028, [0, -0.11], [0, 0], [0.07, 0.03]);
  } else if (sort === 1) {
    pen.box(wood, -0.42, 0.1, 0.84, 0.06, 0.02);
    pen.box(at(n), -0.34, -0.1, 0.16, 0.2, 0.03);
    pen.ball(at(n + 1), -0.04, 0.0, 0.1);
    pen.box(at(n + 2), 0.12, -0.16, 0.1, 0.26, 0.04);
    pen.box(gold, 0.26, -0.04, 0.12, 0.14, 0.02);
  } else if (sort === 2) {
    // A lamp of three cones
    for (const [x, y] of [[-0.24, 0.06], [0.02, 0.2], [0.28, -0.02]]) {
      pen.line(line, 0.018, [x, -0.6], [x, y - 0.14]);
      pen.disc(withAlpha(gold, 0.25), x, y + 0.06, 0.22);
      pen.poly(at(n + Math.round(x * 5)), [[x - 0.04, y - 0.16], [x + 0.04, y - 0.16], [x + 0.15, y + 0.04], [x - 0.15, y + 0.04]]);
      pen.disc(look.pale, x, y + 0.05, 0.05, 0.03);
    }
  } else {
    const pane = (c: Ctx) => c.roundRect(-0.36, -0.28, 0.72, 0.52, 0.04);
    pen.form(light(look, k.blue, 0.5), pane, 0.05, wood);
    pen.clip(pane, () => {
      pen.disc(gold, 0.18, -0.1, 0.09);
      pen.disc(k.green, -0.2, 0.34, 0.34, 0.26);
      pen.disc(light(look, k.green, 0.3), 0.22, 0.36, 0.3, 0.2);
    });
    pen.line(metal, 0.025, [0, -0.28], [0, 0.24]);
  }
}

// scheme-mode: semantic — bg tints the walls, foregrounds for machines and people
export const midCenturyGadgetKitchens: PatternGenerator = {
  name: 'mid-century-gadget-kitchens',
  displayName: 'Mid-Century Gadget Kitchens',
  description:
    'The kitchen of tomorrow, as it was hoped for. A machine butters the toast on both sides, a robot arm has fallen in love with the kettle, dinner comes by rail, the dog is washed with the plates and father reads while it all smokes.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const kitchenSize = getParam(options, paramDefs, 'kitchenSize');
    const gadgets = getParam(options, paramDefs, 'gadgets');
    const mishaps = getParam(options, paramDefs, 'mishaps');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const kit = kitOf(look);
    const { tint } = kit;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.2, 36) * kitchenSize;
    const [slideX, slideY, firstScene, firstPaint, firstPaper] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.024);

    const hues = [176, 42, 350, 206, 88, 20];
    const start = Math.floor(firstPaint * 6);
    const walls = hues.map((h, i) => single
      ? lerpColor(ink, pale, night ? 0.12 + (i % 3) * 0.06 : 0.66 + (i % 3) * 0.08)
      : lerpColor(tint(h, night ? 26 + (i % 2) * 5 : 80 - (i % 2) * 5, 42), bg, 0.14));
    const kitchen: Kitchen = {
      ...kit,
      at: (i) => colorAt(kit, i + start),
      soft: (i) => single ? lerpColor(ink, pale, [0.72, 0.9, 0.56][wrap(i, 3)]) : tint(pick([168, 44, 356, 200, 24], wrap(i * 0.23, 1)), night ? 66 : 70, 46),
      metal: single ? lerpColor(ink, pale, 0.48) : lerpColor(tint(210, 62, 10), pale, 0.12),
      wood: single ? lerpColor(ink, pale, night ? 0.44 : 0.3) : light(look, kit.brown, 0.12),
      mess: mishaps,
    };
    const beam = single ? lerpColor(ink, pale, night ? 0.5 : 0.18) : night ? light(look, kitchen.wood, 0.25) : deep(look, kitchen.wood, 0.25);

    const PLACE = 1.86;
    const ROOM = PLACE * 2;
    const ROW = 2.42;
    const offX = (slideX - 0.5) * PLACE;
    const offY = (slideY - 0.5) * ROW;
    for (let row = Math.floor((-halfY - offY) / ROW) - 1; offY + row * ROW - ROW < halfY; row++) {
      const base = offY + row * ROW;
      const shift = offX + wrap(row * 1.5, 2) * PLACE;
      for (let room = Math.floor((-halfX - shift) / ROOM) - 1; shift + room * ROOM < halfX + 0.3; room++) {
        const left = shift + room * ROOM;
        if (left + ROOM < -halfX - 0.3) continue;
        const n = wrap(room * 5 + row * 7 + Math.floor(firstScene * 60), 9973);
        const own = rolls(placeAt(room, row, 1), 6);
        const wall = walls[wrap(room * 2 + row * 3 + start, 6)];
        const [a, b] = night
          ? [light(look, wall, 0.14), light(look, wall, 0.24)]
          : [light(look, wall, 0.42), deep(look, wall, 0.14)];
        const box = (c: Ctx) => c.rect(left, base - ROW, ROOM, ROW);
        pen.form(wall, box, 0);
        pen.clip(box, () => {
          const paper = PAPERS[wrap(room + row * 2 + Math.floor(firstPaper * 6), PAPERS.length)];
          const cell = 0.465;
          for (let j = 0; j < 5; j++) for (let i = 0; i < 9; i++) pen.at(left + (i + (j % 2) * 0.5) * cell, base - ROW + (j + 0.4) * cell, cell, (p) => paper(p, a, b, i + j * 2));
          // Floor of tiles
          const floor = distinct(wall, [walls[wrap(room * 2 + row * 3 + start + 3, 6)], pale], 60);
          pen.flat(deep(look, floor, night ? 0 : 0.08), left, base - 0.36, ROOM, 0.4);
          for (let i = 0; i < 11; i++) pen.facet(i % 2 ? light(look, floor, night ? 0.16 : 0.4) : deep(look, floor, 0.24), [left + i * 0.372 - 0.1, base - 0.18], [left + i * 0.372 + 0.272, base - 0.18], [left + i * 0.372 + 0.29, base], [left + i * 0.372 - 0.12, base]);
          pen.line(beam, 0.045, [left, base - 0.36], [left + ROOM, base - 0.36]);
        });
        // Dinner comes by rail
        const rail = own[0] < 0.2 + gadgets * 0.4;
        if (rail) {
          const y = base - 1.86;
          pen.line(kitchen.metal, 0.045, [left, y], [left + ROOM, y]);
          for (let i = 0; i < 6; i++) pen.line(kitchen.metal, 0.03, [left + 0.3 + i * 0.62, y], [left + 0.3 + i * 0.62, y + 0.12]);
          const at = left + 0.7 + own[1] * 0.9;
          for (let i = 0; i < 4; i++) pen.at(at + i * 0.46, y, 1, (p) => {
            for (const x of [-0.12, 0.12]) p.ball(kit.coal, x, -0.045, 0.05, undefined, 0, 0.014);
            if (i === 3) {
              p.box(kitchen.at(n), -0.2, -0.28, 0.4, 0.22, [0.03, 0.14, 0.03, 0.03]);
              p.box(kitchen.at(n), -0.2, -0.42, 0.18, 0.16, 0.03);
              p.box(kit.coal, 0.06, -0.4, 0.07, 0.13, 0.01);
              p.ball(pale, 0.14, -0.48, 0.05, undefined, 0, 0.014);
            } else {
              p.box(kitchen.soft(n + i), -0.2, -0.16, 0.4, 0.1, 0.03);
              p.ball(pale, 0, -0.18, 0.2, 0.04);
              if (i % 2) p.blob(kit.tint(26, 52, 54), [[-0.14, -0.19], [-0.1, -0.31], [0.06, -0.34], [0.15, -0.22], [0.1, -0.18]]);
              else for (const x of [-0.08, 0.02, 0.11]) p.ball(x > 0.05 ? kit.red : kit.green, x, -0.24, 0.055, undefined, 0, 0.014);
            }
          });
        }
        for (const half of [0, 1]) {
          const luck = rolls(placeAt(room, row, 3 + half), 4);
          const x = left + (half + 0.5) * PLACE + (half ? -0.04 : 0.04);
          if (!rail && luck[0] < 0.35 + gadgets * 0.65) pen.at(x + (half ? 0.36 : -0.3), base - 1.98, 1, (p) => onWall(p, kitchen, wrap(n + half * 2, 4), n));
          shadow(pen, x, base - 0.14, 0.76);
          // What went wrong today: a cloud under the ceiling, spots on the wall, a puddle and shards
          const [cloud, spots, puddle, tone] = rolls(placeAt(room, row, 7 + half), 4);
          const spill = [kit.gold, light(look, kit.green, 0.2), kitchen.soft(n), light(look, kit.brown, 0.3)][Math.floor(tone * 4)];
          if (!rail && cloud < mishaps * 0.7) steam(pen, lerpColor(kit.coal, pale, 0.5 + tone * 0.3), [[x - 0.5, base - 2.1, 0.2], [x - 0.2, base - 2.2, 0.26], [x + 0.14, base - 2.12, 0.24], [x + 0.42, base - 2.2, 0.2], [x - 0.02, base - 1.96, 0.18]]);
          if (spots < mishaps) for (const [dx, dy, r] of [[-0.3, -1.5, 0.1], [-0.12, -1.66, 0.055], [0.02, -1.44, 0.07], [0.2, -1.6, 0.045], [-0.42, -1.3, 0.05]]) {
            pen.disc(spill, x + dx, base + dy, r);
            pen.limb(spill, [[x + dx, base + dy], [x + dx, base + dy + r * 3]], [r * 0.4, r * 0.24], 0);
          }
          if (puddle < mishaps) pen.blob(spill, [[x - 0.6, base - 0.06], [x - 0.3, base - 0.14], [x + 0.1, base - 0.1], [x + 0.5, base - 0.14], [x + 0.62, base - 0.05], [x + 0.2, base - 0.01], [x - 0.3, base - 0.02]], 0.014);
          const scene = wrap((room * 2 + half + row * 5 + Math.floor(firstScene * 12)) * 5, SCENES.length);
          if (luck[1] < 0.15 + gadgets * 0.95) pen.at(x, base - 0.14, 1.04, (p) => SCENES[scene](p, kitchen, wearOf(look, wearAt(room, row, half), wall, kit.colors), n + half * 3), 0, half === 1);
          else pen.at(x, base - 0.14, 1, (p) => {
            // A plant where a machine may stand one day
            legs(p, kitchen, [-0.14, 0.14], -0.2);
            for (const [t, l] of [[-0.6, 0.7], [-0.2, 0.95], [0.25, 0.86], [0.7, 0.66]]) p.limb(kit.green, [[0, -0.4], [t * 0.36, -0.4 - l * 0.6], [t * 0.7, -0.4 - l]], [0.03, 0.1, 0.012]);
            p.poly(kitchen.at(n), [[-0.24, -0.5], [0.24, -0.5], [0.15, -0.18], [-0.15, -0.18]]);
          });
        }
        pen.flat(beam, left - 0.055, base - ROW, 0.11, ROW);
      }
      pen.flat(beam, -halfX - 0.1, base - 0.02, halfX * 2 + 0.2, 0.15);
    }
    ctx.restore();
  },
};
