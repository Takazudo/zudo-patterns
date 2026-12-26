import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'houseSize', label: 'House Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wallPatterns', label: 'Wall Patterns', min: 0.5, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'painters', label: 'Painters', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

/** A colour for a surface: light by day, dark at night, and a mix of the two ends when there is only one colour */
function ground({ look, tint }: Kit, hue: number, day: number, dark: number, most = 48): string {
  const { ink, pale, night, single } = look;
  return single ? lerpColor(ink, pale, (night ? dark * 0.8 : 24 + day * 0.74) / 100) : tint(hue, night ? dark : day, most);
}

// ── Poses ─────────

const STAND: Pose = { hip: [0, -0.44], neck: [0, -0.78], hands: [[-0.2, -0.5], [0.2, -0.5]], feet: [[-0.08, 0], [0.08, 0]], face: 0 };
const CHEER: Pose = { hip: [0, -0.44], neck: [0, -0.78], hands: [[-0.24, -1.0], [0.24, -1.0]], feet: [[-0.1, 0], [0.1, 0]], face: 0, arms: [-1, 1], mood: 'laugh' };
const posed = (base: Pose, change: Partial<Pose>): Pose => ({ ...base, ...change });

/** A person with the feet at (x, y) */
const person = (pen: Pen, wear: Wear, x: number, y: number, size: number, pose: Pose, extra: Extras = {}, mirror = false) =>
  pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), 0, mirror);

// ── Animals, about one unit long, looking to the right ─────────

function drawHen(pen: Pen, { look, red, gold }: Kit, body: string, pecks = false) {
  for (const x of [-0.06, 0.1]) pen.line(gold, 0.04, [x, -0.24], [x, 0], [x + 0.09, 0]);
  pen.blob(body, [[-0.5, -0.78], [-0.3, -0.52], [0.04, -0.5], [0.2, -0.62], [0.36, -0.46], [0.24, -0.22], [-0.08, -0.16], [-0.38, -0.3], [-0.6, -0.56]]);
  const [hx, hy] = pecks ? [0.46, -0.14] : [0.3, -0.84];
  pen.limb(body, [[0.2, -0.46], [hx, hy]], [0.18, 0.12]);
  for (const k of [-0.07, 0.01, 0.09]) pen.disc(red, hx + k - 0.02, hy - 0.13, 0.055, 0.075);
  pen.limb(body, [[hx - 0.05, hy + 0.04], [hx, hy]], [0.1, 0.11], 0);
  pen.facet(gold, [hx + 0.08, hy - 0.05], [hx + 0.25, hy + 0.02], [hx + 0.08, hy + 0.06]);
  pen.disc(look.ink, hx + 0.03, hy - 0.02, 0.025);
  pen.blob(deep(look, body, 0.22), [[-0.36, -0.5], [0, -0.46], [0.08, -0.34], [-0.1, -0.26]]);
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

// ── Walls: u runs from 0 to 1 along the wall, v from 0 at the top to 1 on the ground ─────────

interface Wall {
  w: number;
  h: number;
  round: boolean;
}

const onWall = ({ w, h, round }: Wall, u: number, v: number): Dot => {
  if (!round) return [(u - 0.5) * w * (0.9 + 0.1 * v), (v - 1) * h];
  const turn = (u - 0.5) * Math.PI;
  return [(Math.sin(turn) * w * (0.92 + 0.08 * v)) / 2, (v - 1) * h + Math.cos(turn) * (0.05 + 0.07 * v)];
};

interface Paint {
  /** Fills a form given in places on the wall */
  fill: (color: string, ...points: Dot[]) => void;
  ring: (color: string, u: number, v: number, r: number, inner?: number) => void;
  line: (color: string, width: number, ...points: Dot[]) => void;
  /** Height of one unit of u, so that a square stays a square */
  tall: number;
  /** How many parts of about this height fit along the wall */
  count: (v: number) => number;
}

type Ornament = (p: Paint, a: string, b: string, c: string) => void;

/** Rows of parts: the callback gets the left edge, the width and the number of a part */
const along = (n: number, draw: (u: number, du: number, i: number) => void) => {
  for (let i = 0; i < n; i++) draw(i / n, 1 / n, i);
};
const stripe = (p: Paint, color: string, v0: number, v1: number) => along(8, (u, du) => p.fill(color, [u, v0], [u + du * 1.05, v0], [u + du * 1.05, v1], [u, v1]));
const teeth = (p: Paint, a: string, b: string, v0: number, v1: number) => along(p.count((v1 - v0) * 0.95), (u, du, i) => p.fill(i % 2 ? a : b, [u, v1], [u + du / 2, v0], [u + du, v1]));

const ORNAMENTS: readonly Ornament[] = [
  // Diamonds in diamonds
  (p, a, b, c) => {
    stripe(p, a, 0.04, 0.09);
    along(p.count(0.62), (u, du) => [[1, a], [0.7, b], [0.42, c], [0.18, a]].forEach(([s, color]) => p.fill(color as string, [u + du * (0.5 - 0.48 * (s as number)), 0.5], [u + du / 2, 0.5 - 0.36 * (s as number)], [u + du * (0.5 + 0.48 * (s as number)), 0.5], [u + du / 2, 0.5 + 0.36 * (s as number)])));
    stripe(p, a, 0.9, 1);
  },
  // Zigzags over the whole wall
  (p, a, b, c) => along(p.count(0.34), (u, du) => {
    for (let k = 0; k < 5; k++) {
      const v = 0.02 + k * 0.2;
      p.fill([a, b, c][k % 3], [u, v + 0.14], [u + du / 2, v], [u + du, v + 0.14], [u + du, v + 0.25], [u + du / 2, v + 0.11], [u, v + 0.25]);
    }
  }),
  // Great circles
  (p, a, b, c) => {
    along(p.count(0.7), (u, du) => {
      p.ring(a, u + du / 2, 0.47, 0.37, 0.28);
      p.ring(b, u + du / 2, 0.47, 0.22, 0.13);
      p.ring(c, u + du / 2, 0.47, 0.09);
      for (const v of [0.12, 0.84]) p.ring(c, u, v, 0.05);
    });
    stripe(p, a, 0.93, 1);
  },
  // Three bands of teeth
  (p, a, b, c) => {
    teeth(p, a, b, 0.06, 0.3);
    stripe(p, c, 0.33, 0.38);
    teeth(p, b, c, 0.42, 0.66);
    stripe(p, a, 0.69, 0.74);
    teeth(p, c, a, 0.78, 0.98);
  },
  // Checks of triangles
  (p, a, b, c) => along(p.count(0.24), (u, du, i) => {
    for (let k = 0; k < 4; k++) {
      const v = k * 0.245 + 0.02;
      p.fill((i + k) % 2 ? a : b, [u, v], [u + du, v], [u, v + 0.24]);
      if ((i + k) % 3 === 0) p.fill(c, [u + du, v], [u + du, v + 0.24], [u, v + 0.24]);
    }
  }),
  // Arches drawn with four fingers
  (p, a, b, c) => {
    along(p.count(0.4), (u, du) => {
      for (const [k, color] of [a, b, c, a].entries()) for (const v of [0.48, 0.98]) {
        const r = du * (0.46 - k * 0.11);
        p.line(color, 0.035, ...Array.from({ length: 17 }, (_, i): Dot => [u + du / 2 - Math.cos((i / 16) * Math.PI) * r, v - Math.sin((i / 16) * Math.PI) * r * p.tall]));
      }
    });
    stripe(p, c, 0.02, 0.07);
  },
  // Lizards between dots
  (p, a, b, c) => {
    stripe(p, b, 0.03, 0.1);
    along(p.count(0.5), (u, du, i) => {
      const [x, way] = [u + du / 2, i % 2 ? 1 : -1];
      const at = (dx: number, dy: number): Dot => [x + (dx * way) / p.tall, 0.52 + dy];
      // Pointed head, slim body, a tail that curls away
      p.fill(a, at(0.0, -0.36), at(0.07, -0.26), at(0.045, -0.18), at(0.075, 0.0), at(0.03, 0.14), at(-0.03, 0.14), at(-0.075, 0.0), at(-0.045, -0.18), at(-0.07, -0.26));
      p.line(a, 0.045, at(0, 0.1), at(0.02, 0.2), at(0.08, 0.27), at(0.15, 0.26), at(0.17, 0.2), at(0.13, 0.17));
      for (const s of [-1, 1]) {
        p.line(a, 0.035, at(0, -0.1), at(s * 0.13, -0.07), at(s * 0.17, -0.17));
        p.line(a, 0.035, at(0, 0.06), at(s * 0.13, 0.04), at(s * 0.17, 0.13));
      }
      p.ring(c, ...at(0, -0.08), 0.03);
      p.ring(c, ...at(0, 0.03), 0.03);
      for (const v of [0.2, 0.48, 0.76]) p.ring(v === 0.48 ? b : c, u, v, 0.045);
    });
    teeth(p, b, c, 0.88, 1);
  },
  // Steps that climb
  (p, a, b, c) => along(p.count(0.5), (u, du) => {
    for (const [v, x, y] of [[0.04, a, b], [0.52, c, a]] as const) for (let k = 0; k < 3; k++) {
      p.fill(x, [u + (du * k) / 6, v + 0.44], [u + (du * k) / 6, v + 0.3 - k * 0.14], [u + (du * (k + 1)) / 6, v + 0.3 - k * 0.14], [u + (du * (k + 1)) / 6, v + 0.44]);
      p.fill(y, [u + du * (0.5 + k / 6), v + 0.44], [u + du * (0.5 + k / 6), v + 0.02 + k * 0.14], [u + du * (0.5 + (k + 1) / 6), v + 0.02 + k * 0.14], [u + du * (0.5 + (k + 1) / 6), v + 0.44]);
    }
  }),
  // Hourglasses with a frame
  (p, a, b, c) => {
    stripe(p, a, 0.02, 0.1);
    along(p.count(0.42), (u, du, i) => {
      const color = i % 2 ? b : c;
      p.fill(color, [u + du * 0.12, 0.16], [u + du * 0.88, 0.16], [u + du * 0.5, 0.5]);
      p.fill(color, [u + du * 0.5, 0.5], [u + du * 0.88, 0.84], [u + du * 0.12, 0.84]);
      p.fill(a, [u, 0.3], [u + du * 0.26, 0.5], [u, 0.7]);
      p.fill(a, [u + du, 0.3], [u + du * 0.74, 0.5], [u + du, 0.7]);
    });
    stripe(p, a, 0.9, 0.98);
  },
  // Dots from the finger tips
  (p, a, b, c) => along(p.count(0.155), (u, du, i) => {
    for (let k = 0; k < 6; k++) p.ring([a, b, c][(k + Math.floor(i / 2)) % 3], u + du * (k % 2 ? 0.95 : 0.45), 0.09 + k * 0.165, k % 2 ? 0.045 : 0.065);
  }),
  // Waves of the river with fish
  (p, a, b, c) => {
    for (const [v, color] of [[0.12, a], [0.24, b], [0.76, b], [0.88, a]] as const) p.line(color, 0.06, ...Array.from({ length: 41 }, (_, i): Dot => [i / 40, v + Math.sin(i * 0.95) * 0.035]));
    along(p.count(0.46), (u, du) => {
      const r = du * 0.32;
      p.fill(c, [u + du * 0.1, 0.5], [u + du * 0.4, 0.38], [u + du * 0.72, 0.46], [u + du * 0.76, 0.5], [u + du * 0.72, 0.54], [u + du * 0.4, 0.62]);
      p.fill(c, [u + du * 0.68, 0.5], [u + du * 0.95, 0.4], [u + du * 0.95, 0.6]);
      p.ring(a, u + du * 0.27, 0.48, r * p.tall * 0.12);
    });
  },
  // Suns
  (p, a, b, c) => {
    along(p.count(0.62), (u, du) => {
      for (let i = 0; i < 12; i++) {
        const [t0, t1, t2] = [i, i + 0.5, i + 1].map((k) => (k * TAU) / 12);
        const spot = (r: number, t: number): Dot => [u + du / 2 + (Math.cos(t) * r) / p.tall, 0.5 + Math.sin(t) * r];
        p.fill(i % 2 ? a : b, spot(0.18, t0), spot(0.34, t1), spot(0.18, t2));
      }
      p.ring(c, u + du / 2, 0.5, 0.16);
      p.ring(a, u + du / 2, 0.5, 0.08);
    });
    stripe(p, b, 0.03, 0.08);
    stripe(p, b, 0.92, 0.97);
  },
  // Woven bars
  (p, a, b, c) => along(p.count(0.34), (u, du, i) => {
    for (let k = 0; k < 3; k++) for (let s = 0; s < 3; s++) {
      const color = [a, b, c][s];
      const [v, t] = [0.03 + k * 0.32, 0.1 + s * 0.3];
      if ((i + k) % 2) p.fill(color, [u + du * 0.06, v + t * 0.3], [u + du * 0.94, v + t * 0.3], [u + du * 0.94, v + (t + 0.2) * 0.3], [u + du * 0.06, v + (t + 0.2) * 0.3]);
      else p.fill(color, [u + du * t, v + 0.02], [u + du * (t + 0.2), v + 0.02], [u + du * (t + 0.2), v + 0.29], [u + du * t, v + 0.29]);
    }
  }),
  // Tall leaves
  (p, a, b, c) => {
    along(p.count(0.4), (u, du, i) => {
      p.line(a, 0.035, [u + du / 2, 0.96], [u + du / 2, 0.1]);
      for (let k = 0; k < 4; k++) for (const s of [-1, 1]) p.fill(i % 2 ? b : c, [u + du / 2, 0.36 + k * 0.17], [u + du * (0.5 + s * 0.22), 0.16 + k * 0.17], [u + du * (0.5 + s * 0.42), 0.14 + k * 0.17], [u + du * (0.5 + s * 0.32), 0.28 + k * 0.17]);
    });
    stripe(p, a, 0.02, 0.06);
  },
];

interface Coat {
  clay: string;
  paints: readonly [string, string, string];
  ornament: number;
  /** Share of the wall that is painted already */
  done: number;
  /** The painters work from the right to the left */
  back: boolean;
}

function paintWall(pen: Pen, wall: Wall, coat: Coat, scale: number) {
  const { look } = pen;
  const { clay, done, back } = coat;
  const place = (u: number, v: number) => onWall(wall, back ? 1 - u : u, v);
  const outline: Dot[] = [...Array.from({ length: 13 }, (_, i) => onWall(wall, i / 12, 0)), ...Array.from({ length: 13 }, (_, i) => onWall(wall, 1 - i / 12, 1))];
  const trace = (c: Ctx) => {
    for (const point of outline) c.lineTo(...point);
    c.closePath();
  };
  pen.form(clay, trace);
  const chalk = lerpColor(clay, lightness(clay) > 6 ? look.ink : look.pale, 0.35);
  const wide = wall.round ? (wall.w * Math.PI) / 2 : wall.w;
  const tall = wide / wall.h;
  // Paint is there, or only the first line of chalk
  const state = (u: number) => (u <= done ? 2 : u <= done + 0.24 ? 1 : 0);
  pen.clip(trace, () => {
    const paint: Paint = {
      tall,
      count: (v) => Math.max(2, Math.round((tall / v) * scale)),
      fill: (color, ...points) => {
        const now = state(points.reduce((sum, [u]) => sum + u, 0) / points.length);
        const spots = points.map(([u, v]) => place(u, v));
        if (now === 2) pen.poly(color, spots, 0);
        else if (now === 1 && pen.pixel > 40) pen.line(chalk, 0.012, ...spots, spots[0]);
      },
      ring: (color, u, v, r, inner = 0) => {
        const now = state(u);
        if (!now) return;
        const spots = (size: number) => Array.from({ length: size > 0.12 ? 32 : 16 }, (_, i): Dot => {
          const turn = (i / (size > 0.12 ? 32 : 16)) * TAU;
          return place(Math.max(0, Math.min(1, u + (Math.cos(turn) * size) / tall)), v + Math.sin(turn) * size);
        });
        if (now === 1) {
          if (pen.pixel > 40) pen.curve(chalk, 0.012, spots(r), true);
          return;
        }
        pen.form(color, (c) => {
          for (const point of spots(r)) c.lineTo(...point);
          c.closePath();
          if (inner > 0) {
            for (const [i, point] of spots(inner).reverse().entries()) if (i) c.lineTo(...point); else c.moveTo(...point);
            c.closePath();
          }
        }, 0);
      },
      line: (color, width, ...points) => {
        const wet = points.filter(([u]) => state(u) === 2);
        if (wet.length > 1) pen.stroke(color, width * wall.h, (c) => {
          for (const [u, v] of wet) c.lineTo(...place(u, v));
        });
      },
    };
    ORNAMENTS[wrap(coat.ornament, ORNAMENTS.length)](paint, ...coat.paints);
    // What was painted last is still wet and dark, and it shines
    if (done < 1) {
      const wet = (u0: number, u1: number, by: number) => pen.poly(withAlpha(look.ink, by), [place(u0, 0), place(u1, 0), place(u1 + 0.025, 0.2), place(u1 - 0.01, 0.42), place(u1 + 0.02, 0.66), place(u1, 0.85), place(u1 + 0.02, 1), place(u0, 1.1)], 0);
      wet(Math.max(0, done - 0.16), done + 0.03, 0.16);
      wet(Math.max(0, done - 0.07), done + 0.03, 0.14);
    }
    // The wall turns away from the light
    pen.poly(withAlpha(look.ink, 0.15), wall.round ? [onWall(wall, 0.8, 0), onWall(wall, 1, 0), onWall(wall, 1, 1), onWall(wall, 0.8, 1)] : [onWall(wall, 0, 0), onWall(wall, 1, 0), onWall(wall, 1, 0.045), onWall(wall, 0, 0.045)], 0);
  });
}

function thatch(pen: Pen, straw: string, { w, h }: Wall, tall: number) {
  const { look } = pen;
  const reach = w / 2 + 0.22;
  const edge = (t: number): Dot => [Math.sin(t * Math.PI / 2) * reach, -h + 0.1 + Math.cos(t * Math.PI / 2) * 0.17];
  pen.form(straw, (c) => {
    c.moveTo(0, -h - tall);
    c.quadraticCurveTo(-reach * 0.42, -h - tall * 0.42, ...edge(-1));
    for (let i = -11; i <= 12; i++) c.lineTo(edge(i / 12)[0], edge(i / 12)[1] + (i % 2 ? 0.05 : 0));
    c.quadraticCurveTo(reach * 0.42, -h - tall * 0.42, 0, -h - tall);
  });
  for (const [k, by] of [[0.36, 0.3], [0.68, 0.3]]) pen.stroke(deep(look, straw, by), 0.035, (c) => {
    for (let i = -8; i <= 8; i++) {
      const [x, y] = edge(i / 8);
      c.lineTo(x * k * (0.82 + k * 0.18), mix(-h - tall, y, k * 0.96 + 0.03) + (i % 2 ? 0.035 : 0));
    }
  });
  if (pen.pixel > 40) for (let i = -5; i <= 5; i++) {
    const [x, y] = edge(i / 6);
    pen.line(deep(look, straw, 0.22), 0.02, [x * 0.78, mix(-h - tall, y, 0.76)], [x * 0.95, y - 0.04]);
  }
  pen.poly(deep(look, straw, 0.2), [[-0.1, -h - tall + 0.12], [-0.05, -h - tall - 0.16], [0.07, -h - tall - 0.13], [0.1, -h - tall + 0.12]]);
}

function flatRoof(pen: Pen, stage: Stage, clay: string, { w, h }: Wall, n: number) {
  const { look, brown, at } = stage;
  const top = w * 0.45;
  for (let x = -top + 0.2; x < top; x += 0.32) pen.box(brown, x - 0.045, -h + 0.1, 0.09, 0.13, 0.03);
  pen.form(light(look, clay, 0.16), (c) => {
    c.moveTo(-top - 0.06, -h + 0.08);
    c.lineTo(-top - 0.02, -h - 0.3);
    c.quadraticCurveTo(-top + 0.13, -h - 0.36, -top + 0.24, -h - 0.12);
    c.lineTo(-0.2, -h - 0.12);
    c.quadraticCurveTo(0, -h - 0.36, 0.2, -h - 0.12);
    c.lineTo(top - 0.24, -h - 0.12);
    c.quadraticCurveTo(top - 0.13, -h - 0.36, top + 0.02, -h - 0.3);
    c.lineTo(top + 0.06, -h + 0.08);
    c.closePath();
  });
  // Things that dry on the roof
  if (n % 3 === 0) for (const [k, x] of [0.36, 0.62].entries()) jar(pen, at(n + k), look.pale, top * x, -h - 0.1, 0.4 - k * 0.08);
  if (n % 3 === 1) for (let i = 0; i < 4; i++) pen.ball(stage.gold, top * 0.32 + i * 0.13, -h - 0.17, 0.075);
}

function jar(pen: Pen, body: string, trim: string, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    p.blob(body, [[-0.2, 0], [-0.42, -0.36], [-0.16, -0.74], [-0.22, -0.92], [0.22, -0.92], [0.16, -0.74], [0.42, -0.36], [0.2, 0]]);
    p.line(trim, 0.07, [-0.34, -0.44], [-0.17, -0.34], [0, -0.44], [0.17, -0.34], [0.34, -0.44]);
  });
}

/** An open bowl of paint */
function pot(pen: Pen, { look }: Stage, paint: string, clay: string, x: number, y: number, size = 1) {
  pen.at(x, y, size, (p) => {
    p.form(clay, (c) => {
      c.moveTo(-0.2, -0.22);
      c.bezierCurveTo(-0.24, 0.05, 0.24, 0.05, 0.2, -0.22);
      c.closePath();
    });
    p.ball(paint, 0, -0.22, 0.2, 0.07);
    p.blob(paint, [[0.07, -0.17], [0.16, -0.18], [0.14, -0.02], [0.08, -0.05]], 0);
    p.arc(light(look, paint, 0.5), 0.02, 0, -0.21, 0.12, 3.5, 5);
  });
}

function doorway(pen: Pen, stage: Stage, [x, y]: Dot, w: number, h: number, rims: readonly string[], bold = false) {
  const { look } = stage;
  const arch = (grow: number) => (c: Ctx) => {
    c.moveTo(x - w / 2 - grow, y + 0.02);
    c.lineTo(x - w / 2 - grow, y - h + w / 2);
    c.arc(x, y - h + w / 2, w / 2 + grow, Math.PI, 0);
    c.lineTo(x + w / 2 + grow, y + 0.02);
    c.closePath();
  };
  if (bold) {
    // Rays all around
    const [cy, r] = [y - h + w / 2, w / 2 + 0.2];
    for (let i = 0; i <= 10; i++) {
      const [a, b, m] = [Math.PI + ((i - 0.5) * Math.PI) / 10, Math.PI + ((i + 0.5) * Math.PI) / 10, Math.PI + (i * Math.PI) / 10];
      pen.poly(rims[i % rims.length], [polar(r, a, x, cy), polar(r + 0.24, m, x, cy), polar(r, b, x, cy)], 0.014);
    }
  }
  rims.forEach((rim, i) => pen.form(rim, arch(0.07 * (rims.length - i)), i ? 0 : undefined));
  if (!bold) {
    pen.form(deep(look, stage.brown, 0.66), arch(0));
    return;
  }
  const leaf = stage.on(rims[rims.length - 1], 5);
  pen.form(leaf, arch(0));
  pen.clip(arch(0), () => {
    for (let k = 0; k < 4; k++) for (const s of [-1, 1]) pen.facet([look.pale, rims[0], stage.coal, rims[1]][k], [x, y - 0.06 - k * h * 0.24], [x + s * w * 0.5, y - h * 0.14 - k * h * 0.24], [x + s * w * 0.5, y - h * 0.26 - k * h * 0.24], [x, y - h * 0.16 - k * h * 0.24]);
  });
  pen.disc(stage.gold, x + w * 0.32, y - h * 0.42, 0.035);
}

/** A brush, or only a finger, full of paint */
const loaded = (stage: Stage, paint: string, finger = false) => (pen: Pen) => {
  if (!finger) pen.line(light(stage.look, stage.brown, 0.3), 0.022, [-0.07, 0.05], [0.07, -0.06]);
  pen.blob(paint, finger ? [[0, -0.05], [0.04, -0.03], [0.03, 0.02], [-0.02, 0.01]] : [[0.05, -0.08], [0.13, -0.11], [0.09, -0.02]], 0.01);
};
const bowlHeld = (paint: string, clay: string) => (pen: Pen) => {
  pen.form(clay, (c) => {
    c.moveTo(-0.075, -0.03);
    c.bezierCurveTo(-0.08, 0.07, 0.08, 0.07, 0.075, -0.03);
    c.closePath();
  });
  pen.ball(paint, 0, -0.03, 0.075, 0.025);
};

function ladder(pen: Pen, wood: string, from: Dot, to: Dot) {
  const steps = Math.round(Math.hypot(to[0] - from[0], to[1] - from[1]) / 0.21);
  for (let i = 1; i < steps; i++) {
    const [x, y] = between(from, to, i / steps);
    pen.line(deep(pen.look, wood, 0.6), 0.055, [x - 0.12, y], [x + 0.12, y]);
    pen.line(wood, 0.035, [x - 0.12, y], [x + 0.12, y]);
  }
  for (const s of [-0.13, 0.13]) {
    pen.line(deep(pen.look, wood, 0.6), 0.075, [from[0] + s, from[1]], [to[0] + s, to[1]]);
    pen.line(wood, 0.05, [from[0] + s, from[1]], [to[0] + s, to[1]]);
  }
}

function stool(pen: Pen, wood: string, x: number, y: number, h: number) {
  for (const s of [-1, 1]) pen.line(deep(pen.look, wood, 0.3), 0.05, [x + s * 0.11, y - h], [x + s * 0.17, y]);
  pen.box(wood, x - 0.2, y - h - 0.03, 0.4, 0.07, 0.03);
}

const PAINT_HIGH: Pose = { hip: [0, -0.44], neck: [0.04, -0.78], hands: [[-0.14, -0.55], [0.26, -1.0]], feet: [[-0.09, 0], [0.09, 0]], face: 1 };
const PAINT_LEVEL: Pose = posed(PAINT_HIGH, { hands: [[-0.02, -0.52], [0.33, -0.76]] });
const PAINT_LOW: Pose = { hip: [-0.05, -0.24], neck: [0.06, -0.55], hands: [[0.12, -0.3], [0.35, -0.5]], feet: [[0.1, 0], [-0.16, 0]], face: 1, legs: [-1, -1] };

interface Yard {
  stage: Stage;
  wall: Wall;
  coat: Coat;
  n: number;
  pots: readonly string[];
  clay: string;
  /** Clothes of the person k of this yard */
  wear: (k: number, change?: Partial<Wear>) => Wear;
  life: number;
}

type Story = { round: boolean; w: number; h: number; done: number; door?: number; bold?: boolean; act: (pen: Pen, yard: Yard) => void };

const STORIES: readonly Story[] = [
  { // An aunt on the ladder, another one below, and their pots
    round: true, w: 2.45, h: 1.68, done: 0.66, door: 0.3,
    act: (pen, { stage, wear, pots, clay, wall }) => {
      const wood = light(stage.look, stage.brown, 0.25);
      ladder(pen, wood, [0.72, 0.16], [0.36, -1.32]);
      person(pen, wear(0, { legs: 'skirt', hat: 'turban', build: 1.25 }), 0.56, -0.52, 0.92, PAINT_HIGH, { held: [bowlHeld(pots[0], clay), loaded(stage, pots[0])] }, true);
      person(pen, wear(1, { legs: 'skirt', hat: 'scarf' }), 1.16, 0.2, 0.96, PAINT_LEVEL, { held: [bowlHeld(pots[1], clay), loaded(stage, pots[1], true)] }, true);
      pot(pen, stage, pots[1], clay, wall.w * 0.68, 0.3);
      pot(pen, stage, pots[2], clay, wall.w * 0.5, 0.36, 1.2);
    },
  },
  { // Two neighbours compete with zigzags
    round: false, w: 2.75, h: 1.55, done: 0.74, door: 0.87,
    act: (pen, { stage, wear, pots, clay }) => {
      const wood = light(stage.look, stage.brown, 0.25);
      stool(pen, wood, 0.12, 0.16, 0.3);
      person(pen, wear(0, { style: 6, legs: 'trousers' }), 0.14, -0.17, 0.94, posed(PAINT_HIGH, { mood: 'puff' }), { held: [bowlHeld(pots[0], clay), loaded(stage, pots[0])] });
      person(pen, wear(1, { legs: 'skirt', hat: 'band' }), 1.16, 0.18, 0.96, posed(PAINT_LEVEL, { mood: 'laugh', hands: [[-0.16, -0.5], [0.3, -0.92]] }), { held: [null, loaded(stage, pots[1])] }, true);
      person(pen, wear(2, { child: true, style: 4, legs: 'shorts' }), -0.95, 0.26, 0.72, posed(CHEER, { mood: 'laugh' }));
      pot(pen, stage, pots[0], clay, 0.5, 0.3);
      pot(pen, stage, pots[1], clay, 0.88, 0.34, 0.9);
    },
  },
  { // The smallest house with the boldest door
    round: true, w: 1.5, h: 1.2, done: 1, door: 0.5, bold: true,
    act: (pen, { stage, wear, pots, clay }) => {
      person(pen, wear(0, { child: true, style: 5, legs: 'skirt' }), 1.0, 0.16, 0.78, posed(PAINT_LEVEL, { face: 0, hands: [[-0.2, -0.46], [0.3, -0.9]], arms: [1, 1], mood: 'laugh' }), { held: [null, loaded(stage, pots[0])] });
      person(pen, wear(1, { hat: 'turban', legs: 'skirt', build: 1.2 }), -1.06, 0.16, 0.94, posed(STAND, { hands: [[-0.27, -0.98], [0.27, -0.98]], arms: [-1, 1], mood: 'open' }));
      pot(pen, stage, pots[0], clay, 0.66, 0.26, 0.8);
      pot(pen, stage, pots[2], clay, 1.34, 0.28);
    },
  },
  { // A girl paints her brother by accident
    round: false, w: 2.6, h: 1.62, done: 0.56, door: 0.88,
    act: (pen, { stage, wear, pots, clay }) => {
      const { look } = stage;
      const brother = wear(1, { child: true, style: 0, legs: 'shorts', hat: 'none' });
      const smear = distinct(brother.skin, [pots[0], look.pale, look.ink], 90);
      const own: Wear = { ...brother, weave: (p, at) => {
        for (const a of [0.24, 0.52, 0.8]) p.line(smear, 0.05, at(a, -0.12), at(a + 0.12, 0), at(a, 0.12));
      } };
      person(pen, own, 0.62, 0.2, 0.86, posed(STAND, { hands: [[-0.26, -0.62], [0.26, -0.62]], mood: 'open' }), {
        head: (p) => {
          p.line(smear, 0.2, [-0.7, -0.2], [-0.3, 0.12], [0.1, -0.16]);
          p.disc(smear, 0.5, 0.4, 0.14);
        },
      });
      person(pen, wear(0, { child: true, style: 5, legs: 'skirt' }), 0.06, 0.24, 0.86, posed(PAINT_LEVEL, { face: 0, hands: [[-0.28, -0.86], [0.34, -0.8]], arms: [-1, 1], mood: 'shut' }), { held: [loaded(stage, pots[1]), loaded(stage, smear)] });
      person(pen, wear(2, { hat: 'scarf', legs: 'skirt' }), 1.26, 0.18, 0.94, posed(PAINT_HIGH, { face: 0, hands: [[-0.27, -0.98], [0.27, -0.98]], arms: [-1, 1], mood: 'open' }), {}, true);
      pot(pen, stage, pots[0], clay, 0.32, 0.36);
    },
  },
  { // A goat has walked through the wet part
    round: true, w: 2.4, h: 1.6, done: 0.8, door: 0.32,
    act: (pen, { stage, wear, pots, clay }) => {
      const { look } = stage;
      const fur = distinct(stage.on(look.bg), [look.pale, look.ink], 60);
      pen.at(0.62, 0.24, 1.02, (p) => {
        drawGoat(p, stage, look.single ? look.pale : light(look, fur, 0.7));
        // Its side now has a zigzag too
        for (const [k, color] of [pots[0], pots[1]].entries()) p.line(color, 0.06, ...Array.from({ length: 7 }, (_, i): Dot => [-0.3 + i * 0.085, -0.6 + k * 0.12 + (i % 2 ? 0.07 : 0)]));
      });
      person(pen, wear(0, { legs: 'skirt', hat: 'turban' }), 1.62, 0.2, 0.96, posed(CHEER, { mood: 'open' }), { held: [loaded(stage, pots[1]), null] });
      person(pen, wear(1, { legs: 'trousers' }), -0.98, 0.22, 0.94, posed(PAINT_LOW, {}), { held: [null, loaded(stage, pots[2], true)] });
      pen.blob(pots[0], [[0.0, 0.34], [0.2, 0.28], [0.42, 0.34], [0.3, 0.42], [0.08, 0.41]], 0);
      for (const x of [0.62, 0.86, 1.1]) pen.disc(pots[0], x, 0.37, 0.045, 0.025);
      pen.at(0.02, 0.3, 1, (p) => pot(p, stage, pots[0], clay, 0, 0), 1.2);
    },
  },
  { // Grandfather holds the stool, three children paint
    round: false, w: 2.4, h: 1.85, done: 0.54, door: 0.12,
    act: (pen, { stage, wear, pots, clay }) => {
      const wood = light(stage.look, stage.brown, 0.25);
      stool(pen, wood, 0.22, 0.18, 0.5);
      person(pen, wear(0, { child: true, style: 4, legs: 'shorts' }), 0.22, -0.35, 0.78, posed(PAINT_HIGH, { mood: 'laugh' }), { held: [null, loaded(stage, pots[0])] });
      person(pen, wear(1, { child: true, style: 3, legs: 'skirt' }), 0.62, 0.26, 0.76, PAINT_HIGH, { held: [bowlHeld(pots[1], clay), loaded(stage, pots[1])] });
      person(pen, wear(2, { style: 6, legs: 'trousers', hair: lerpColor(stage.look.ink, stage.look.pale, 0.8) }), -0.24, 0.2, 0.96, posed(PAINT_LEVEL, { hands: [[0.28, -0.52], [0.32, -0.48]], mood: 'smile' }));
      person(pen, wear(3, { child: true, style: 2, legs: 'skirt' }), 1.24, 0.24, 0.72, posed(PAINT_LOW, {}), { held: [null, loaded(stage, pots[2], true)] }, true);
      pot(pen, stage, pots[1], clay, 0.92, 0.36);
    },
  },
];

function acacia(pen: Pen, { look, green, brown }: Stage, own: readonly number[]) {
  pen.limb(brown, [[0, 0], [0.05, -0.7], [-0.1, -1.4]], [0.09, 0.06, 0.05]);
  for (const x of [0.6, -0.55]) pen.limb(brown, [[0.04, -0.8], [x * 0.6, -1.25], [x, -1.6]], [0.05, 0.04, 0.025]);
  for (const [x, y, r] of [[0.55, -1.62, 0.62], [-0.62, -1.7, 0.66], [0, -1.94, 0.86]]) pen.blob(y < -1.8 ? light(look, green, 0.16) : green, [[x - r, y + 0.06], [x - r * 0.6, y - 0.2 - own[0] * 0.05], [x, y - 0.27], [x + r * 0.62, y - 0.18], [x + r, y + 0.06], [x, y + 0.14]]);
}

// scheme-mode: semantic — bg tints earth and sky, foregrounds for paints and cloth
export const mudWallPainters: PatternGenerator = {
  name: 'mud-wall-painters',
  displayName: 'Mud Wall Painters',
  description:
    'On painting day the whole village works on its clay walls: aunts draw with their fingers, a girl paints her brother by accident, a goat walks through the wet part, two neighbours compete with zigzags, and the smallest house has the boldest door.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const houseSize = getParam(options, paramDefs, 'houseSize');
    const patternScale = getParam(options, paramDefs, 'wallPatterns');
    const life = getParam(options, paramDefs, 'painters');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.168, 30);
    const [slideX, slideY, firstStory, firstOrnament, hue] = rolls(forkRand(rand), 5);
    const stage = stageFor(ctx, options, colors, unit, 0.024);
    const { pen, halfX, halfY, look } = stage;
    const { ink, pale, single } = look;

    const PLACE = 3.02 * houseSize + 0.22;
    const ROW = 2.55 * houseSize + 0.34;
    const [offX, offY] = [(slideX - 0.5) * PLACE, 1.0 + (slideY - 0.5) * 0.9];
    const order = orderOf(STORIES.length, firstStory);
    const skies = [0, 1].map((i) => ground(stage, pick([[190, 44], [42, 24], [200, 350]], hue)[i], 80, 17, 42));
    const earths = [ground(stage, 22, 66, 27, 46), ground(stage, 34, 74, 31, 50)];
    const clays = single
      ? [0.86, 0.3, 0.68, 0.97].map((by) => lerpColor(ink, pale, by))
      : [stage.tint(18, 50, 50), stage.tint(36, 80, 55), stage.tint(16, 30, 40), stage.tint(40, 90, 40), stage.tint(30, 62, 58)];

    for (const row of placesIn(halfY, offY, ROW, ROW)) {
      const base = offY + row * ROW;
      const shift = offX + wrap(row * 0.5, 1) * PLACE;
      const earth = earths[wrap(row, 2)];
      pen.flat(skies[wrap(row, 2)], -halfX - 0.1, base - ROW + 0.62, halfX * 2 + 0.2, ROW);
      // Hills far away
      for (const i of placesIn(halfX, shift, 1.7, 1.6)) {
        const [a, b] = stage.own(2, row, i, 5);
        pen.disc(lerpColor(skies[wrap(row, 2)], earth, 0.5), shift + (i + a * 0.4) * 1.7, base - 0.2, 1.2 + b * 0.5, 0.5 + b * 0.5);
      }
      for (const i of placesIn(halfX, shift, PLACE, 1.6)) {
        const own = stage.own(3, row, i, 6);
        const x = shift + (i + 0.5) * PLACE;
        if (own[2] < 0.7) pen.at(x, base - 0.18, 0.72 + own[1] * 0.25, (p) => acacia(p, stage, own), 0, own[2] < 0.35);
      }
      pen.form(earth, (c) => {
        c.rect(-halfX - 0.2, base - 0.2, halfX * 2 + 0.4, 0.83);
      }, 0.016);
      for (const i of placesIn(halfX, shift, 0.62, 0.4)) {
        const [a, b, d] = stage.own(3, row, i, 7);
        const [x, y] = [shift + (i + a) * 0.62, base + 0.1 + b * 0.5];
        if (d < 0.5) pen.disc(deep(look, earth, 0.14), x, y, 0.07 + d * 0.12, 0.03);
        else for (const s of [-1, 0, 1]) pen.line(lerpColor(stage.green, earth, 0.25), 0.026, [x + s * 0.03, y], [x + s * 0.09, y - 0.13]);
      }

      for (const i of placesIn(halfX, shift, PLACE, 2.2)) {
        const own = stage.own(8, row, i);
        const x = shift + i * PLACE + (own[0] - 0.5) * 0.2;
        const n = i * 5 + row * 7;
        const story = STORIES[order[wrap(i + row * 2, order.length)]];
        const wall: Wall = { w: story.w, h: story.h, round: story.round };
        const clay = clays[wrap(n + Math.floor(own[1] * 2), clays.length)];
        const choices = [look.pale, stage.coal, stage.at(n), stage.at(n + 1), stage.gold, stage.red, stage.at(n + 2)].filter((color) => contrastRatio(color, clay) >= 1.7);
        const turned = [...choices.slice(Math.floor(own[2] * 3)), ...choices, look.pale, ink];
        const pots: string[] = [];
        for (const color of turned) if (pots.length < 3 && pots.every((other) => distinct(other, [color], 70) === color && other !== color)) pots.push(color);
        while (pots.length < 3) pots.push(turned[pots.length]);
        const mirror = own[3] < 0.5;
        const coat: Coat = {
          clay,
          paints: [pots[0], pots[1], pots[2]],
          ornament: wrap(i * 5 + row * 3 + Math.floor(firstOrnament * ORNAMENTS.length), ORNAMENTS.length),
          done: story.done,
          back: false,
        };
        shadow(pen, x, base + 0.06, story.w * 0.66 * houseSize, 0.13);
        pen.at(x, base, houseSize, (p) => {
          const straw = single ? lerpColor(ink, pale, 0.62) : stage.tint(42, 66, 52);
          if (!wall.round) flatRoof(p, stage, clay, wall, wrap(n, 90));
          paintWall(p, wall, coat, patternScale);
          const at = onWall(wall, story.door ?? 0.5, 1);
          if (story.bold) doorway(p, stage, at, 0.46, 0.8, [pots[0], pots[1], pots[2]], true);
          else doorway(p, stage, at, wall.round ? 0.32 : 0.36, 0.68, [pots[1], pots[0]]);
          if (wall.round) thatch(p, straw, wall, story.w * 0.38);
        }, 0, mirror);
        const yard: Yard = {
          stage,
          wall,
          coat,
          n,
          pots,
          clay: distinct(earth, [clays[wrap(n + 2, clays.length)], stage.brown, pale], 60),
          wear: (k, change = {}) => ({ ...stage.wearAt(n * 9 + k, clay), ...change }),
          life,
        };
        if (own[4] <= life) pen.at(x, base, 0.35 + houseSize * 0.65, (p) => story.act(p, yard), 0, mirror);
        else pot(pen, stage, pots[0], yard.clay, x + 0.8, base + 0.3);
        // Hens keep an eye on it
        const hx = x + (mirror ? -1 : 1) * (story.w * 0.5 + 0.62);
        if (own[5] < 0.75) pen.at(hx, base + 0.44, 0.34, (p) => drawHen(p, stage, own[6] < 0.5 ? pale : stage.tint(20, 44, 50), own[7] < 0.5), 0, own[6] < 0.4);
        if (own[7] < 0.6) pen.at(hx + 0.42, base + 0.5, 0.28, (p) => drawHen(p, stage, stage.on(earth, i), own[5] < 0.5), 0, own[6] > 0.6);
      }
    }
    ctx.restore();
  },
};
