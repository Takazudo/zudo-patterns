import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'loopSize', label: 'Loop Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'throws', label: 'Throws', min: 0.6, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'yard', label: 'Yard', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

/** A soft shadow on the ground */
const shadow = (pen: Pen, x: number, y: number, rx: number, ry = rx * 0.14) => pen.disc(withAlpha(pen.look.ink, 0.22), x, y, rx, ry);

/** A pen at the middle of the picture, and half of the picture's size in its units. The caller restores the context. */
function stageOf(ctx: Ctx, { width, height }: PatternOptions, look: Look, unit: number, rim = 0.026) {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

// ── Rope ─────────

/** Points close together along a smooth line */
const dense = (points: readonly Dot[], steps = 8): Dot[] => sampleLimb(points, [0], steps).map(([x, y]) => [x, y]);

/**
 * A twisted rope through close points. Where it crosses itself, it goes over and
 * under in turn, so the eye can follow it from one end to the other.
 */
function drawRope(pen: Pen, color: string, dark: string, width: number, points: readonly Dot[]) {
  const { pixel } = pen;
  const rim = Math.max(0.05, 2 / pixel);
  const thick = Math.max(width, 2.2 / pixel);
  const { ctx } = pen;
  // Pieces from the start to the end: a later one lies over an earlier one
  const PIECE = 6;
  pen.stroke(dark, thick + rim, (c) => points.forEach((p) => c.lineTo(...p)));
  for (let i = 0; i < points.length - 1; i += PIECE) {
    const to = Math.min(points.length - 1, i + PIECE);
    // The rim ends before the piece does, so that it leaves no line across the last one
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    for (const [tone, w] of [[dark, thick + rim], [color, thick]] as const) {
      ctx.strokeStyle = tone;
      ctx.lineWidth = w;
      ctx.beginPath();
      for (let j = Math.max(0, i - (tone === color ? 1 : 0)); j <= to; j++) ctx.lineTo(...points[j]);
      ctx.stroke();
    }
  }
  const crossings: number[] = [];
  for (let i = 0; i < points.length - 1; i++) for (let j = i + 4; j < points.length - 1; j++) {
    const [a, b, c, d] = [points[i], points[i + 1], points[j], points[j + 1]];
    if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) || Math.max(c[0], d[0]) < Math.min(a[0], b[0]) || Math.max(a[1], b[1]) < Math.min(c[1], d[1]) || Math.max(c[1], d[1]) < Math.min(a[1], b[1])) continue;
    const turn = (p: Dot, q: Dot, r: Dot) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
    if (turn(a, b, c) !== turn(a, b, d) && turn(c, d, a) !== turn(c, d, b)) crossings.push(i);
  }
  crossings.forEach((i, n) => {
    if (n % 2) return;
    ctx.lineCap = 'butt';
    const reach = (thick + rim) * 0.9;
    // A short piece about the crossing
    let [from, to] = [i, i + 1];
    while (from > 0 && Math.hypot(points[from][0] - points[i][0], points[from][1] - points[i][1]) < reach) from--;
    while (to < points.length - 1 && Math.hypot(points[to][0] - points[i][0], points[to][1] - points[i][1]) < reach) to++;
    for (const [tone, w, more] of [[dark, thick + rim, 0], [color, thick, 1]] as const) {
      ctx.strokeStyle = tone;
      ctx.lineWidth = w;
      ctx.beginPath();
      for (let j = Math.max(0, from - more); j <= Math.min(points.length - 1, to + more); j++) ctx.lineTo(...points[j]);
      ctx.stroke();
    }
  });
  // The twist
  if (thick * pixel > 4) pen.stroke(lerpColor(color, dark, 0.45), thick * 0.16, (c) => {
    let gone = 0;
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1], points[i]];
      const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
      gone += long;
      if (gone < thick * 0.95) continue;
      gone = 0;
      const [ux, uy] = [(b[0] - a[0]) / (long || 1), (b[1] - a[1]) / (long || 1)];
      const h = thick * 0.36;
      c.moveTo(b[0] - ux * h * 0.7 - uy * h, b[1] - uy * h * 0.7 + ux * h);
      c.lineTo(b[0] + ux * h * 0.7 + uy * h, b[1] + uy * h * 0.7 - ux * h);
    }
  });
}

/** A horse of about 1.3 units, turned to the right: it stands, or it leaps with bent legs */
function drawHorse(pen: Pen, { look, line }: Kit, coat: string, mane: string, leaps = false) {
  const far = deep(look, coat, 0.28);
  const leg = (tone: string, points: readonly Dot[], thigh: number) => {
    pen.limb(tone, points, [thigh, 0.052, 0.045]);
    const [a, b] = [points[1], points[2]];
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]) - Math.PI / 2;
    pen.at(b[0], b[1], 1, (p) => p.box(line, -0.06, -0.02, 0.13, 0.07, 0.02, 0), turn);
  };
  if (leaps) {
    leg(far, [[-0.34, -0.5], [-0.5, -0.24], [-0.74, -0.16]], 0.1);
    leg(far, [[0.3, -0.52], [0.56, -0.4], [0.5, -0.16]], 0.085);
  } else {
    leg(far, [[-0.32, -0.5], [-0.26, -0.25], [-0.3, -0.05]], 0.1);
    leg(far, [[0.3, -0.5], [0.33, -0.25], [0.33, -0.05]], 0.08);
  }
  pen.limb(mane, leaps ? [[-0.6, -0.72], [-0.86, -0.78], [-1.04, -0.6]] : [[-0.6, -0.72], [-0.8, -0.58], [-0.76, -0.22]], [0.05, 0.1, 0.03]);
  pen.blob(coat, [[-0.64, -0.66], [-0.42, -0.84], [0, -0.77], [0.3, -0.86], [0.46, -0.64], [0.34, -0.42], [-0.05, -0.36], [-0.5, -0.42]]);
  if (leaps) {
    leg(coat, [[-0.48, -0.54], [-0.62, -0.26], [-0.9, -0.24]], 0.14);
    leg(coat, [[0.26, -0.54], [0.56, -0.5], [0.58, -0.24]], 0.12);
  } else {
    leg(coat, [[-0.48, -0.55], [-0.4, -0.26], [-0.46, -0.05]], 0.14);
    leg(coat, [[0.22, -0.55], [0.24, -0.26], [0.22, -0.05]], 0.12);
  }
  pen.limb(coat, [[0.24, -0.66], [0.42, -0.9], [0.54, -1.08]], [0.19, 0.13, 0.11]);
  pen.blob(mane, [[0.12, -0.86], [0.28, -1.08], [0.42, -1.24], [0.54, -1.16], [0.38, -0.96], [0.28, -0.76]]);
  pen.poly(coat, [[0.44, -1.14], [0.38, -1.32], [0.56, -1.2]]);
  pen.limb(coat, [[0.52, -1.08], [0.7, -0.98], [0.86, -0.86]], [0.12, 0.095, 0.085]);
  pen.disc(light(look, coat, 0.45), 0.89, -0.84, 0.08, 0.075, 0.5);
  pen.disc(line, 0.92, -0.88, 0.018);
  pen.disc(line, 0.64, -1.04, 0.03);
  pen.arc(line, 0.02, 0.84, -0.88, 0.1, 0.9, 1.7);
  pen.blob(mane, [[0.5, -1.2], [0.66, -1.16], [0.7, -1.06], [0.58, -1.1]], 0.016);
}

interface Rodeo extends Kit {
  rope: string;
  ropeDark: string;
  sky: string;
  dust: string;
  wood: string;
  cloud: string;
}

/** A hat with a wide, turned up brim. The head has a radius of one. */
function rodeoHat(pen: Pen, { look }: Rodeo, color: string, face: number) {
  const band = distinct(color, [near(look, 4, 0.42), look.pale, look.ink], 80);
  pen.form(color, (c) => {
    c.moveTo(-0.84, -0.52);
    c.bezierCurveTo(-0.86, -1.5, -0.56, -1.76, -0.2, -1.6);
    c.quadraticCurveTo(0.04, -1.42, 0.26, -1.62);
    c.bezierCurveTo(0.66, -1.74, 0.86, -1.4, 0.82, -0.52);
    c.closePath();
  });
  pen.stroke(band, 0.2, (c) => {
    c.moveTo(-0.8, -0.76);
    c.quadraticCurveTo(0, -0.62, 0.79, -0.76);
  });
  pen.form(color, (c) => {
    c.moveTo(-1.86, -0.96);
    c.bezierCurveTo(-1.2, -0.62, -0.8, -0.66, 0, -0.62);
    c.bezierCurveTo(0.8, -0.66, 1.2, -0.62, face < 0 ? 1.7 : 1.86, -0.96);
    c.bezierCurveTo(1.5, -0.24, 0.8, -0.22, 0, -0.26);
    c.bezierCurveTo(-0.8, -0.22, -1.5, -0.24, -1.86, -0.96);
  });
}

/** Neckerchief */
const scarfOf = (color: string) => (pen: Pen) => {
  pen.poly(color, [[-0.075, -0.02], [0.075, -0.02], [0.02, 0.1]], 0.014);
};

function calf(pen: Pen, { look, line, tint }: Rodeo, patch: string, upright: boolean) {
  const coat = look.pale;
  const head = (x: number, y: number, turn = 0) => pen.at(x, y, 1, (p) => {
    for (const s of [-1, 1]) p.limb(patch, [[s * 0.12, -0.04], [s * 0.28, 0.0]], [0.045, 0.03]);
    p.blob(coat, [[-0.13, -0.14], [0, -0.18], [0.13, -0.14], [0.12, 0.04], [0.1, 0.2], [-0.1, 0.2], [-0.12, 0.04]]);
    p.blob(patch, [[0.02, -0.17], [0.13, -0.13], [0.12, 0.04], [0.04, 0]], 0);
    p.blob(tint(12, 76, 50), [[-0.11, 0.1], [0.11, 0.1], [0.12, 0.2], [0, 0.26], [-0.12, 0.2]]);
    for (const s of [-1, 1]) {
      p.disc(line, s * 0.065, -0.03, 0.026);
      p.disc(line, s * 0.04, 0.16, 0.016);
    }
    for (const s of [-1, 1]) p.limb(lerpColor(look.pale, line, 0.2), [[s * 0.07, -0.15], [s * 0.09, -0.23]], [0.03, 0.016]);
  }, turn);
  if (upright) {
    pen.limb(coat, [[-0.14, -0.2], [-0.4, -0.12], [-0.46, 0.02]], [0.03, 0.02, 0.03]);
    for (const s of [-1, 1]) {
      pen.limb(coat, [[s * 0.1, -0.28], [s * 0.15, -0.04]], [0.09, 0.05]);
      pen.box(line, s * 0.15 - 0.06, -0.06, 0.12, 0.07, 0.02, 0);
    }
    const belly = (c: Ctx) => traceSmooth(c, [[-0.12, -0.78], [-0.2, -0.5], [-0.22, -0.26], [0, -0.16], [0.22, -0.26], [0.2, -0.5], [0.12, -0.78]]);
    pen.form(coat, belly);
    pen.clip(belly, () => { pen.disc(patch, -0.16, -0.5, 0.14, 0.12); pen.disc(patch, 0.16, -0.28, 0.1, 0.12); });
    return () => {
      pen.limb(coat, [[-0.14, -0.64], [-0.3, -0.56], [-0.34, -0.7]], [0.055, 0.045, 0.04]);
      pen.limb(coat, [[0.14, -0.66], [0.3, -0.8], [0.32, -1]], [0.055, 0.045, 0.04]);
      head(0, -0.9);
    };
  }
  for (const x of [-0.26, -0.14, 0.16, 0.26]) pen.limb(coat, [[x, -0.3], [x, -0.03]], [0.055, 0.036]);
  pen.limb(coat, [[-0.34, -0.5], [-0.48, -0.62]], [0.03, 0.03]);
  const body = (c: Ctx) => traceSmooth(c, [[-0.38, -0.56], [0, -0.6], [0.32, -0.62], [0.36, -0.36], [0, -0.24], [-0.36, -0.28]]);
  pen.form(coat, body);
  pen.clip(body, () => { pen.disc(patch, -0.2, -0.52, 0.13); pen.disc(patch, 0.12, -0.36, 0.1); });
  return () => {
    pen.limb(coat, [[0.24, -0.54], [0.4, -0.7]], [0.13, 0.1]);
    head(0.44, -0.78, 0.1);
  };
}

function cactus(pen: Pen, { look, tint, red }: Rodeo, h: number) {
  const green = tint(140, look.night ? 38 : 40, 42);
  pen.limb(green, [[0, 0], [0, -h]], [0.12, 0.11]);
  pen.limb(green, [[0, -h * 0.4], [-0.28, -h * 0.44], [-0.3, -h * 0.72]], [0.07, 0.075, 0.07]);
  pen.limb(green, [[0, -h * 0.54], [0.26, -h * 0.58], [0.28, -h * 0.84]], [0.065, 0.07, 0.065]);
  for (let i = 1; i < 6; i++) for (const s of [-1, 1]) pen.line(light(look, green, 0.5), 0.016, [s * 0.05, (-h * i) / 6], [s * 0.05, (-h * i) / 6 - 0.05]);
  pen.ball(red, 0.02, -h - 0.12, 0.055);
}

/** Points on a ring that starts at an angle, with an optional drift for each turn */
const ring = (x: number, y: number, rx: number, ry: number, from: number, turns: number, [dx, dy]: Dot = [0, 0], shrink = 0): Dot[] => {
  const steps = Math.ceil(Math.abs(turns) * 34);
  return Array.from({ length: steps + 1 }, (_, i): Dot => {
    const t = i / steps;
    const a = from + t * turns * TAU;
    const size = 1 - shrink * t;
    return [x + dx * t + Math.cos(a) * rx * size, y + dy * t + Math.sin(a) * ry * size];
  });
};

// ── Throws. Everybody stands on y = 0, the rope goes up to about y = -2.1. ─────────

interface Hand {
  wear: Wear;
  other: Wear;
  k: number;
  /** Size of the loops */
  s: number;
}
type Throw = (pen: Pen, r: Rodeo, hand: Hand) => void;

/** The rider in the hat; the rope ends or starts in the hand */
function thrower(pen: Pen, r: Rodeo, wear: Wear, k: number, pose: Pose, hatless = false) {
  const face = pose.face ?? 1;
  const hat = distinct(wear.hair, [colorAt(r, k + 1), r.look.pale, r.brown], 70);
  drawPerson(pen, wear, pose, { chest: scarfOf(distinct(wear.top, [r.red, colorAt(r, k + 2), r.look.pale], 80)), head: hatless ? undefined : (h) => rodeoHat(h, r, hat, face) });
}
const rope = (pen: Pen, r: Rodeo, points: readonly Dot[]) => drawRope(pen, r.rope, r.ropeDark, 0.055, points);

const THROWS: readonly Throw[] = [
  // She has caught her own hat
  (pen, r, { wear, k, s }) => {
    const [x, y] = [0.3, -1.86];
    pen.at(x, y + 0.16, 0.15, (h) => rodeoHat(h, r, colorAt(r, k + 1), 1), 0.3, false, 0.13);
    rope(pen, r, [...dense([[-0.3, -0.98], [-0.62, -1.3], [-0.52, -1.72], [-0.1, -1.86 - 0.3 * s]]), ...ring(x, y, 0.5 * s, 0.34 * s, -2.6, 1.3)]);
    thrower(pen, r, { ...wear, style: 5, legs: 'skirt' }, k, { hip: [0, -0.45], neck: [-0.02, -0.77], hands: [[0.2, -0.5], [-0.3, -0.98]], feet: [[-0.14, 0], [0.16, 0]], face: 1, nod: -0.4, mood: 'open', arms: [1, 1] }, true);
  },
  // One has caught a cloud
  (pen, r, { wear, k, s }) => {
    const { cloud, look, tint } = r;
    const [x, y, w] = [0.4, -1.72, 0.76 * (0.4 + 0.6 * s)];
    rope(pen, r, ring(x, y + 0.04, w, 0.14, Math.PI, 0.5));
    const puffs: readonly (readonly [number, number, number])[] = [[-0.44, 0.02, 0.21], [-0.18, -0.14, 0.27], [0.17, -0.16, 0.28], [0.46, 0, 0.21], [-0.2, 0.13, 0.22], [0.16, 0.14, 0.24]];
    for (const [dx, dy, size] of puffs) pen.ball(cloud, x + dx, y + dy, size);
    for (const [dx, dy, size] of puffs) pen.disc(cloud, x + dx, y + dy, size);
    for (const side of [-1, 1]) {
      pen.disc(look.ink, x + side * 0.13, y - 0.16, 0.03, 0.042);
      pen.disc(tint(8, 74, 60), x + side * 0.26, y - 0.08, 0.06, 0.04);
    }
    pen.disc(look.ink, x, y - 0.05, 0.035, 0.04);
    rope(pen, r, [...dense([[0.32, -0.62], [0.62, -0.84], [0.34, -1.02], [0.66, -1.24], [x + w * 0.7, y + 0.22]]), ...ring(x, y + 0.04, w, 0.14, 0.4, 0.44)]);
    thrower(pen, r, wear, k, { hip: [-0.18, -0.4], neck: [-0.32, -0.7], hands: [[0.16, -0.58], [0.32, -0.62]], feet: [[0.12, 0], [-0.1, 0]], legs: [-1, -1], face: 1, nod: -0.2, mood: 'puff' });
  },
  // A calf throws better than all of them
  (pen, r, { k, s }) => {
    const front = calf(pen, r, colorAt(r, k), true);
    rope(pen, r, [...dense([[0.32, -1.02], [0.52, -1.3], [0.36, -1.56]]), ...ring(0, -1.62, 0.36 * s, 0.13, 0.2, 1, [0, -0.13]), ...ring(0, -1.76, 0.56 * s, 0.17, 0.2, 1, [0, -0.17]), ...ring(0, -1.94, 0.78 * s, 0.22, 0.2, 1.1, [0, -0.03])]);
    front();
    pen.at(0, -0.9, 0.13, (h) => rodeoHat(h, r, colorAt(r, k + 2), 0), 0, false, 0.13);
  },
  // The horse jumps the rope
  (pen, r, { wear, other, k, s }) => {
    const { look, tint } = r;
    const [coat, mane] = [[tint(22, 44, 44), look.ink], [look.pale, tint(30, 50, 40)], [lerpColor(look.ink, look.pale, 0.24), look.pale]][wrap(k, 3)];
    shadow(pen, 0, 0, 0.6);
    const arc = (from: number, to: number) => Array.from({ length: 26 }, (_, i): Dot => {
      const a = mix(from, to, i / 25);
      return [Math.cos(a) * 1.02, -0.72 + Math.sin(a) * (Math.sin(a) < 0 ? 1.3 * s : 0.62)];
    });
    rope(pen, r, arc(Math.PI, TAU));
    pen.at(0, -0.3, 0.92, (p) => {
      drawHorse(p, r, coat, mane, true);
      p.blob(colorAt(r, k), [[-0.3, -0.84], [0.1, -0.82], [0.12, -0.6], [-0.32, -0.6]]);
    }, -0.08);
    rope(pen, r, arc(Math.PI, 0));
    for (const side of [-1, 1]) pen.at(side * 1.2, 0, 0.84, (p) => thrower(p, r, { ...(side < 0 ? wear : other), child: true }, k + side, { hip: [0, -0.4], neck: [side * 0.02, -0.7], hands: [[-side * 0.1, -0.5], [-side * 0.2, -0.86]], feet: [[-0.1, 0], [0.1, 0]], face: side < 0 ? 1 : -1, mood: 'laugh' }));
  },
  // Writes a flower into the air
  (pen, r, { wear, k, s }) => {
    const petals = Array.from({ length: 121 }, (_, i): Dot => {
      const a = (i / 120) * TAU;
      return polar((0.44 + 0.24 * Math.cos(6 * a + 0.4)) * s, a + Math.PI / 2, 0.1, -1.62);
    });
    pen.disc(r.gold, 0.1, -1.62, 0.12);
    rope(pen, r, [...dense([[-0.32, -0.9], [-0.5, -1.02], [-0.24, -0.96], [0.02, -0.94]]), ...petals, ...petals.slice(1, 16)]);
    thrower(pen, r, { ...wear, style: 1 }, k, { hip: [-0.02, -0.45], neck: [-0.05, -0.77], hands: [[0.2, -0.46], [-0.32, -0.9]], feet: [[-0.12, 0], [0.14, 0]], face: 0, mood: 'shut' });
  },
  // The sheriff has tied himself to a post, very neatly
  (pen, r, { wear, k, s }) => {
    const { wood, gold, look } = r;
    pen.box(wood, -0.11, -1.24, 0.22, 1.24, [0.05, 0.05, 0, 0]);
    pen.line(deep(look, wood, 0.4), 0.02, [-0.03, -1.2], [-0.03, 0]);
    thrower(pen, r, { ...wear, style: 6, build: 1.35, cloth: 0 }, k, { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.15, -0.44], [0.15, -0.44]], feet: [[-0.13, 0], [0.13, 0]], face: 0, mood: 'open' });
    pen.form(gold, (c) => {
      for (let i = 0; i < 10; i++) c.lineTo(...polar(i % 2 ? 0.022 : 0.05, -Math.PI / 2 + (i * Math.PI) / 5, 0.09, -0.69));
      c.closePath();
    }, 0.012);
    const wraps: Dot[] = [];
    for (let i = 0; i <= 5; i++) wraps.push([i % 2 ? 0.25 : -0.25, -0.24 - i * 0.075], [0, -0.215 - i * 0.075 - 0.03]);
    rope(pen, r, dense([[0.74, -0.02], [0.4, -0.05], [0.3, -0.16], ...wraps.slice(0, 11)], 5));
    // Finished with a bow
    rope(pen, r, dense([[0.02, -0.56], [0.36 * s, -0.86], [0.5 * s, -0.6], [0.02, -0.56], [-0.36 * s, -0.86], [-0.5 * s, -0.6], [0, -0.55], [0.18, -0.36]], 9));
  },
  // Stands inside of the great hoop
  (pen, r, { wear, k, s }) => {
    const hoop = (from: number, turns: number) => ring(0, -0.98, 1.0 * s, 0.98 * s, from, turns);
    rope(pen, r, hoop(-0.5, 1));
    thrower(pen, r, wear, k, { hip: [0, -0.62], neck: [0.03, -0.94], hands: [[-0.34, -1.12], [0.32, -1.28]], feet: [[-0.2, -0.16], [0.2, -0.3]], legs: [1, -1], face: 1, nod: -0.1, mood: 'laugh' });
    rope(pen, r, dense([[0.32, -1.28], [0.5, -1.42], [0.72, -1.38], polar(0.99 * s, -0.5, 0, -0.98)]));
    shadow(pen, 0, 0.01, 0.4);
  },
  // From the saddle, over a cactus
  (pen, r, { wear, k, s }) => {
    const { look, tint } = r;
    pen.at(0.98, 0, 1, (p) => cactus(p, r, 0.98));
    pen.at(-0.3, 0, 0.92, (p) => {
      const coat = [tint(16, 38, 46), lerpColor(look.pale, look.ink, 0.24), tint(38, 64, 44)][wrap(k, 3)];
      drawHorse(p, r, coat, [look.ink, look.pale, look.pale][wrap(k, 3)]);
      p.blob(colorAt(r, k + 3), [[-0.34, -0.86], [0.1, -0.84], [0.12, -0.56], [-0.34, -0.56]]);
    });
    thrower(pen, r, { ...wear, legs: 'trousers' }, k, { hip: [-0.36, -0.82], neck: [-0.34, -1.14], hands: [[-0.08, -0.94], [-0.1, -1.36]], feet: [[-0.2, -0.46], [-0.24, -0.42]], legs: [-1, -1], face: 1, mood: 'smile' });
    rope(pen, r, [...dense([[-0.1, -1.36], [-0.3, -1.7], [0.06, -2.0], [0.42, -1.76], [0.2, -1.5], [0.02, -1.74], [0.4, -2.08], [0.74, -1.72], [0.98 - 0.42 * s, -1.3]], 7), ...ring(0.98, -1.18, 0.46 * s, 0.13, 3.5, 1.15)]);
  },
  // The calf takes him for a walk
  (pen, r, { wear, k }) => {
    pen.at(0.78, 0, 1, (p) => calf(p, r, colorAt(r, k + 1), false)());
    thrower(pen, r, wear, k, { hip: [-0.62, -0.38], neck: [-0.76, -0.66], hands: [[-0.42, -0.6], [-0.38, -0.56]], feet: [[-0.32, -0.02], [-0.42, 0]], legs: [-1, -1], face: 1, mood: 'open', nod: -0.12 });
    // A long wave runs along the slack
    rope(pen, r, dense([[-0.38, -0.56], [-0.16, -1.02], [-0.42, -1.5], [-0.1, -1.86], [0.22, -1.5], [-0.02, -1.1], [0.3, -0.98], [0.56, -1.4], [0.86, -1.74], [1.14, -1.42], [0.98, -1.04], [1.1, -0.72], [1.22, -0.5], [1.06, -0.52]], 7));
  },
  // Spring after spring to the birds
  (pen, r, { wear, k, s }) => {
    const spring = ring(-0.2, -1.12, 0.26 * s, 0.17 * s, 0.9, 4.2, [0.86, -0.84]);
    rope(pen, r, [...dense([[0.26, -0.96], [0.22, -1.06], spring[0]]), ...spring, ...dense([spring[spring.length - 1], [0.96, -2.0], [1.12, -1.8]])]);
    pen.at(1.12, -1.62, 0.34, (p) => drawBird(p, colorAt(r, k), r.look.ink, r.gold), 0, true);
    thrower(pen, r, { ...wear, hair: lerpColor(r.look.pale, r.look.ink, 0.14), specs: r.look.ink, style: 2 }, k, { hip: [0.0, -0.44], neck: [0.02, -0.76], hands: [[-0.2, -0.5], [0.26, -0.96]], feet: [[-0.14, 0], [0.12, 0]], face: 1, nod: -0.3, mood: 'smile' });
  },
];

// scheme-mode: semantic — bg for the evening sky, foregrounds for shirts, hats, horses and the yard
export const lassoRodeoLoops: PatternGenerator = {
  name: 'lasso-rodeo-loops',
  displayName: 'Lasso Rodeo Loops',
  description:
    'Ropes swing in great loops over the yard: a cowgirl has caught her own hat and another one a cloud, a calf throws better than all, a horse jumps rope, one writes a flower into the air and the sheriff has tied himself to a post.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const loopSize = getParam(options, paramDefs, 'loopSize');
    const throws = getParam(options, paramDefs, 'throws');
    const yard = getParam(options, paramDefs, 'yard');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const kit = kitOf(look);
    const { tint, colors } = kit;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.168, 30);
    const [slideX, slideY, firstThrow, hue, order] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const smallAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.026);

    const air = pick([196, 14, 212, 170], hue);
    const sky = single ? lerpColor(ink, pale, night ? 0.1 : 0.72) : lerpColor(tint(air, night ? 24 : 70, 44), bg, night ? 0.3 : 0.1);
    const dust = single ? lerpColor(ink, pale, night ? 0.36 : 0.9) : tint(34, night ? 38 : 76, 46);
    const r: Rodeo = {
      ...kit,
      rope: single ? pale : lerpColor(pale, tint(44, 80, 60), 0.35),
      ropeDark: single && !night ? deep(look, ink, 0) : lerpColor(ink, tint(24, 24, 40), 0.5),
      sky,
      dust,
      wood: tint(24, night ? 42 : 40, 34),
      cloud: lerpColor(pale, sky, 0.08),
    };
    const PLACE = 2.42;
    const ROW = 2.66;
    const offX = (slideX - 0.5) * PLACE;
    const offY = 0.7 + (slideY - 0.5) * 0.9;
    const mesa = [lerpColor(sky, single ? ink : tint(12, night ? 34 : 50, 46), 0.3), lerpColor(sky, single ? ink : tint(12, night ? 34 : 46, 46), 0.55)];
    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (let row = Math.floor((-halfY - offY) / ROW); offY + row * ROW - 2.4 < halfY; row++) {
      const ground = offY + row * ROW;
      const shift = offX + wrap(row, 2) * PLACE * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / PLACE) - 1, Math.ceil((halfX - shift) / PLACE) + 1];
      // Bands of evening light
      for (const [j, y] of [0.36, 0.62, 0.95].entries()) pen.flat(withAlpha(night ? tint(18, 40) : pale, 0.08 + j * 0.05), -halfX - 0.1, ground - y - 0.1, halfX * 2 + 0.2, y + 0.1);
      // Table mountains
      for (const layer of [0, 1]) for (let i = from - 1; i <= to + 1; i++) {
        const [a, b, c] = rolls(smallAt(row, i, 10 + layer), 3);
        const [x, w, h] = [shift + (i + a + layer * 0.5) * PLACE, 0.4 + b * 0.5, (0.95 - layer * 0.35) * (0.6 + c * 0.5)];
        pen.facet(mesa[layer], [x - w - 0.24, ground], [x - w, ground - h * 0.5], [x - w * 0.8, ground - h * 0.55], [x - w * 0.72, ground - h], [x + w * 0.7, ground - h], [x + w * 0.8, ground - h * 0.5], [x + w, ground - h * 0.44], [x + w + 0.28, ground]);
      }
      // The yard
      const edge = (x: number) => ground + 0.36 + Math.sin(x * 2.3 + row) * 0.03 + Math.sin(x * 5.1) * 0.02;
      const land = (c: Ctx) => {
        c.moveTo(-halfX - 0.4, ground - 0.16);
        c.lineTo(halfX + 0.4, ground - 0.16);
        for (let i = Math.ceil(halfX / 0.2) + 2; i > -halfX / 0.2 - 2; i--) c.lineTo(i * 0.2, edge(i * 0.2));
        c.closePath();
      };
      pen.form(dust, land);
      pen.clip(land, () => {
        pen.stroke(deep(look, dust, 0.3), 0.12, (c) => {
          for (let i = Math.floor(-halfX / 0.2) - 2; i < halfX / 0.2 + 2; i++) c.lineTo(i * 0.2, edge(i * 0.2));
        });
        for (let i = Math.floor((-halfX - shift) / 0.7) - 1; i * 0.7 + shift < halfX; i++) {
          const [a, b, c] = rolls(smallAt(row, i, 20), 3);
          pen.line(deep(look, dust, 0.18), 0.024, [shift + (i + a) * 0.7, ground - 0.06 + b * 0.26], [shift + (i + a) * 0.7 + 0.1 + c * 0.16, ground - 0.06 + b * 0.26]);
        }
      });
      // Fence, with somebody on it now and then
      for (let i = Math.floor((-halfX - shift) / 0.86) - 1; i * 0.86 + shift < halfX + 1; i++) {
        const x = shift + i * 0.86;
        const [on, who, lean] = rolls(smallAt(row, i, 30), 3);
        const wood = lerpColor(r.wood, sky, 0.22);
        for (const y of [0.52, 0.32]) pen.limb(wood, [[x, ground - y - 0.1], [x + 0.86, ground - y - 0.12 + (lean - 0.5) * 0.05]], [0.026, 0.026]);
        pen.box(wood, x - 0.045, ground - 0.78, 0.09, 0.66, 0.02);
        if (on * 1.5 > yard) continue;
        if (who < 0.5) pen.at(x + 0.42, ground - 0.62, 0.34, (p) => drawBird(p, ink, deep(look, colorAt(r, i), 0.4), kit.gold), 0, lean < 0.5);
        else if (who < 0.75) pen.at(x + 0.43, ground - 0.14, 0.5, (p) => cactus(p, r, 0.7 + lean * 0.4));
        else pen.at(x + 0.43, ground - 0.12, 1, (p) => {
          p.ball(tint(42, 60, 54), 0, -0.17, 0.26, 0.17);
          for (const y of [-0.26, -0.17, -0.08]) p.curve(deep(look, tint(42, 60, 54), 0.35), 0.018, [[-0.2, y], [0, y + 0.03], [0.2, y - 0.01]]);
        });
      }
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i), 6);
        const x = shift + i * PLACE + (own[0] - 0.5) * 0.16;
        if (Math.abs(x) > halfX + 1.5) continue;
        const k = i * (order < 0.5 ? 3 : 7) + row;
        const calm = own[1] > throws;
        const behind = lerpColor(sky, dust, 0.4);
        const hand: Hand = { wear: wearOf(look, wearAt(row, i, 0), behind, colors), other: wearOf(look, wearAt(row, i, 1), behind, colors), k, s: loopSize };
        if (hand.wear.cloth === 0) hand.wear.cloth = 1 + Math.floor(own[2] * 4);
        pen.at(x, ground + 0.06, 1, (p) => {
          shadow(p, 0, 0, 0.5);
          if (calm) {
            // Rests, with the rope in a coil
            rope(p, r, ring(0.5, -0.06, 0.24 * loopSize, 0.07, 0.4, 3.1, [0, -0.16]));
            thrower(p, r, hand.wear, k, { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.17, -0.45], [0.17, -0.45]], feet: [[-0.1, 0], [0.12, 0]], face: 1, mood: 'smile' });
          } else THROWS[wrap(k + Math.floor(firstThrow * THROWS.length), THROWS.length)](p, r, hand);
          // Dust from the boots
          for (const [dx, a] of [[-0.42, 0.5], [0.46, 0.4]]) for (const [ox, oy, size] of [[0, 0, 0.07], [0.1, -0.05, 0.05], [-0.09, -0.03, 0.045]]) p.disc(withAlpha(light(look, dust, 0.5), a), dx + ox, oy, size);
        }, 0, own[3] < 0.4);
      }
    }
    ctx.restore();
  },
};
