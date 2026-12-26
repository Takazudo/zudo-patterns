import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'giantSize', label: 'Giant Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'breaks', label: 'Breaks', min: 0.1, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'facade', label: 'Facade', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

/** A pen at the middle of the picture, and half of the picture's size in its units. The caller restores the context. */
function stageOf(ctx: Ctx, { width, height }: PatternOptions, look: Look, unit: number, rim = 0.026) {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

interface Street extends Kit {
  at: (i: number) => string;
  on: (behind: string, i?: number) => string;
  trim: string;
  glass: string;
  leaf: string;
}

// ── Giants of stone, feet on y = 0, about 1.8 high ─────────

interface Stone {
  base: string;
  dark: string;
  high: string;
  woman: boolean;
  /** 0 curls, 1 waves, 2 pointed, 3 only a moustache */
  beard: number;
  wreath?: string;
}
interface Stance {
  hip: Dot;
  neck: Dot;
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  arms?: readonly [number, number];
  knees?: readonly [number, number];
  nod?: number;
  way?: number;
  mien?: 'calm' | 'sleep' | 'smile' | 'open' | 'strain';
  /** What the hands hold, the pen stands at the hand */
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  /** Something on the head, which has a radius of about 0.2 */
  over?: (pen: Pen) => void;
}

function giantHead(pen: Pen, { base, dark, high, woman, beard, wreath }: Stone, way: number, mien: Stance['mien'], over?: (pen: Pen) => void) {
  const curl = (x: number, y: number, r: number, turn = 0) => {
    pen.ball(base, x, y, r);
    pen.arc(dark, 0.018, x, y, r * 0.5, turn, turn + 4);
  };
  if (woman) {
    pen.blob(base, [[0, -0.24], [0.21, -0.12], [0.23, 0.1], [0.14, 0.2], [-0.14, 0.2], [-0.23, 0.1], [-0.21, -0.12]]);
    curl(0, -0.27, 0.095);
  } else for (let i = 0; i < 9; i++) curl(...polar(0.185, Math.PI * (0.94 + i * 0.14), 0, -0.03), 0.066, i);
  for (const s of [-1, 1]) pen.ball(base, s * 0.175, 0.01, 0.035, 0.05);
  pen.ball(base, 0, 0, 0.17, 0.195);
  pen.disc(withAlpha(dark, 0.5), way < 0 ? 0.12 : -0.12, 0.02, 0.05, 0.14);
  if (woman) for (const s of [-1, 1]) pen.blob(base, [[0, -0.2], [s * 0.17, -0.12], [s * 0.19, 0.04], [s * 0.13, -0.05], [s * 0.04, -0.12]], 0.018);
  else for (let i = 0; i < 5; i++) curl(-0.12 + i * 0.06, -0.15 - (i % 2) * 0.02, 0.047, i * 2);
  const x = way * 0.03;
  // Brow and nose in one line, as on old statues
  for (const s of [-1, 1]) {
    pen.line(dark, 0.024, [x + s * 0.11, mien === 'strain' ? -0.075 : -0.05], [x + s * 0.03, mien === 'strain' ? -0.035 : -0.055]);
    if (mien === 'sleep' || mien === 'strain') pen.arc(dark, 0.02, x + s * 0.068, -0.012, 0.028, 0.2, Math.PI - 0.2);
    else {
      pen.disc(high, x + s * 0.068, -0.01, 0.034, 0.023);
      pen.disc(dark, x + s * 0.068 + way * 0.01, -0.01, 0.016, 0.02);
    }
  }
  pen.poly(base, [[x - 0.016, -0.05], [x + 0.016, -0.05], [x + 0.034 + way * 0.012, 0.055], [x - 0.034 + way * 0.012, 0.055]], 0.016);
  if (woman || beard === 3) {
    if (mien === 'open') pen.disc(dark, x, 0.115, 0.03, 0.035);
    else pen.arc(dark, 0.02, x, mien === 'strain' ? 0.15 : 0.085, 0.045, mien === 'strain' ? Math.PI + 0.4 : 0.3, mien === 'strain' ? TAU - 0.4 : Math.PI - 0.3);
  }
  if (!woman) {
    if (beard === 0) for (const [bx, by, r] of [[-0.15, 0.1, 0.055], [0.15, 0.1, 0.055], [-0.1, 0.18, 0.06], [0.1, 0.18, 0.06], [0, 0.21, 0.068], [-0.05, 0.28, 0.05], [0.05, 0.28, 0.05]]) curl(bx, by, r, bx * 20);
    else if (beard === 1) {
      pen.blob(base, [[-0.165, 0.05], [-0.08, 0.1], [0, 0.12], [0.08, 0.1], [0.165, 0.05], [0.16, 0.25], [0.09, 0.44], [0, 0.5], [-0.09, 0.44], [-0.16, 0.25]]);
      for (const k of [-0.09, -0.03, 0.03, 0.09]) pen.curve(dark, 0.018, [[k, 0.15], [k * 1.3 + 0.02, 0.24], [k * 1.1 - 0.02, 0.33], [k * 0.7, 0.42]]);
    } else if (beard === 2) {
      pen.poly(base, [[-0.16, 0.05], [0, 0.11], [0.16, 0.05], [0.12, 0.19], [0, 0.42], [-0.12, 0.19]]);
      for (const k of [0.18, 0.25, 0.32]) pen.line(dark, 0.018, [-0.08 + (k - 0.18) * 0.4, k - 0.03], [0, k], [0.08 - (k - 0.18) * 0.4, k - 0.03]);
    }
    if (beard < 3) pen.disc(dark, x, 0.13, 0.03, mien === 'open' ? 0.036 : 0.012);
    for (const s of [-1, 1]) pen.limb(base, [[x, 0.08], [x + s * 0.07, 0.085], [x + s * 0.12, 0.055]], [0.02, 0.024, 0.009], 0.016);
  }
  if (wreath) for (let i = 0; i < 9; i++) pen.ball(wreath, ...polar(0.2, Math.PI * (1.04 + i * 0.115), 0, 0.0), 0.055, 0.026, Math.PI * (1.04 + i * 0.115) + (i < 4 ? 1.2 : -1.2) + Math.PI / 2, 0.014);
  over?.(pen);
}

function drawGiant(pen: Pen, stone: Stone, stance: Stance) {
  const { base, dark, high, woman } = stone;
  const { hip, neck, hands, feet, nod = 0, way = 0, mien = 'calm', held, over } = stance;
  const knees = stance.knees ?? [1, -1];
  const far = lerpColor(base, dark, 0.3);
  // Legs with strong calves
  const bent = ([0, 1] as const).map((i): Dot => elbow([hip[0] + (i ? 0.11 : -0.11), hip[1]], feet[i], 0.42, 0.42, knees[i]));
  for (const i of [0, 1] as const) {
    const s = i ? 1 : -1;
    const [x, y] = feet[i];
    pen.limb(base, [[hip[0] + s * 0.11, hip[1]], bent[i], between(bent[i], [x, y], 0.45), [x, y - 0.07]], [0.15, 0.1, 0.112, 0.06]);
    pen.blob(base, [[x - 0.07, y - 0.1], [x + 0.07, y - 0.1], [x + s * 0.05 + 0.08, y], [x + s * 0.05 - 0.09, y]]);
    for (const k of [-0.03, 0.02]) pen.line(dark, 0.014, [x + s * 0.05 + k, y - 0.035], [x + s * 0.05 + k, y - 0.005]);
    pen.arc(dark, 0.02, bent[i][0], bent[i][1], 0.055, 0.5, 2.6);
    pen.curve(dark, 0.018, [between(bent[i], [x, y], 0.2), [mix(bent[i][0], x, 0.42) + s * 0.03, mix(bent[i][1], y, 0.42)], between(bent[i], [x, y], 0.68)]);
  }
  // Cloth about the hips, or a long robe
  const [l, r] = bent[0][0] < bent[1][0] ? [bent[0], bent[1]] : [bent[1], bent[0]];
  if (woman) {
    const hem = Math.max(feet[0][1], feet[1][1]) - 0.1;
    const [a, b] = [Math.min(feet[0][0], l[0]) - 0.14, Math.max(feet[1][0], r[0]) + 0.14];
    const robe = (c: Ctx) => traceSmooth(c, [[hip[0] - 0.17, hip[1] - 0.12], [hip[0] + 0.17, hip[1] - 0.12], [Math.max(r[0] + 0.14, hip[0] + 0.24), r[1]], [b, hem], [(a + b) / 2, hem + 0.05], [a, hem], [Math.min(l[0] - 0.14, hip[0] - 0.24), l[1]]]);
    pen.form(base, robe);
    pen.clip(robe, () => {
      for (let k = 0; k < 7; k++) {
        const t = k / 6;
        const fold: Dot[] = [[hip[0] - 0.13 + t * 0.26, hip[1] - 0.1], [mix(l[0] - 0.1, r[0] + 0.1, t), (l[1] + r[1]) / 2 + 0.05], [mix(a, b, t), hem + 0.05]];
        pen.curve(k % 2 ? high : dark, k % 2 ? 0.04 : 0.022, fold);
      }
    });
  } else {
    // A cloth that hangs in folds, longer on one side
    const [a, b] = [Math.min(hip[0] - 0.21, l[0] - 0.1), Math.max(hip[0] + 0.21, r[0] + 0.1)];
    const hem = (t: number) => mix(l[1] + 0.1, r[1] - 0.06, t);
    const cloth = (c: Ctx) => {
      c.moveTo(hip[0] - 0.19, hip[1] - 0.12);
      c.lineTo(hip[0] + 0.19, hip[1] - 0.13);
      c.quadraticCurveTo(hip[0] + 0.25, hip[1] + 0.06, b, hem(1));
      for (let k = 5; k >= 0; k--) c.quadraticCurveTo(mix(a, b, (k + 0.6) / 6), hem((k + 0.5) / 6) + 0.075, mix(a, b, k / 6), hem(k / 6) - (k ? 0.012 : 0));
      c.quadraticCurveTo(hip[0] - 0.25, hip[1] + 0.06, hip[0] - 0.19, hip[1] - 0.12);
      c.closePath();
    };
    pen.form(high, cloth);
    pen.clip(cloth, () => {
      for (let k = 1; k < 6; k++) pen.curve(dark, 0.022, [[hip[0] + 0.17 - (5 - k) * 0.03, hip[1] - 0.1], [mix(hip[0], mix(a, b, k / 6), 0.62) + 0.03, mix(hip[1], hem(k / 6), 0.5)], [mix(a, b, k / 6), hem(k / 6)]]);
      pen.form(withAlpha(dark, 0.2), (c) => c.ellipse(a, hem(0), 0.13, 0.5, 0, 0, TAU), 0);
    });
    pen.limb(high, [[hip[0] - 0.22, hip[1] - 0.09], [hip[0], hip[1] - 0.05], [hip[0] + 0.22, hip[1] - 0.11]], [0.045, 0.05, 0.045]);
  }
  // Trunk
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const long = Math.hypot(ux, uy);
  pen.at(neck[0], neck[1], 1, (p) => {
    const w = woman ? 0.84 : 1;
    const trunk = (c: Ctx) => traceSmooth(c, [[-0.1, -0.04], [0.1, -0.04], [0.29 * w, 0.06], [0.27 * w, 0.24], [0.185, long * 0.74], [0.19, long + 0.0], [0, long + 0.04], [-0.19, long + 0.0], [-0.185, long * 0.74], [-0.27 * w, 0.24], [-0.29 * w, 0.06]]);
    p.form(base, trunk);
    p.clip(trunk, () => {
      p.form(withAlpha(dark, 0.32), (c) => c.ellipse(way < 0 ? 0.3 : -0.3, long * 0.6, 0.15, long, 0, 0, TAU), 0);
      if (woman) {
        for (let k = 0; k < 6; k++) p.curve(k % 2 ? high : dark, k % 2 ? 0.036 : 0.02, [[-0.2 + k * 0.08, 0], [-0.13 + k * 0.052, long * 0.5], [-0.12 + k * 0.048, long]]);
        p.curve(high, 0.055, [[-0.24, long * 0.55], [0, long * 0.61], [0.24, long * 0.55]]);
        p.curve(dark, 0.018, [[-0.24, long * 0.61], [0, long * 0.67], [0.24, long * 0.61]]);
      } else {
        for (const s of [-1, 1]) {
          p.curve(dark, 0.024, [[s * 0.02, 0.18], [s * 0.12, 0.23], [s * 0.22, 0.17]]);
          p.disc(high, s * 0.12, 0.12, 0.075, 0.035);
          for (const k of [0.5, 0.65]) p.arc(dark, 0.018, s * 0.055, long * k, 0.05, 0.4, 2.6);
        }
        p.line(dark, 0.02, [0, 0.2], [0, long * 0.82]);
      }
    });
  }, Math.atan2(uy, ux) - Math.PI / 2);
  pen.limb(base, [[neck[0], neck[1] + 0.02], [neck[0], neck[1] - 0.1]], [0.09, 0.08]);
  const drawHead = () => pen.at(neck[0] + Math.sin(nod) * 0.2, neck[1] - 0.23 * Math.cos(nod), 1.06, (p) => giantHead(p, stone, way, mien, over), nod);
  const up = hands.some(([x, y]) => y < neck[1] - 0.16 && Math.abs(x - neck[0]) < 0.24);
  if (up) drawHead();
  // Arms
  for (const i of [0, 1] as const) {
    const s = i ? 1 : -1;
    const from: Dot = [neck[0] + s * (woman ? 0.2 : 0.25), neck[1] + 0.09];
    const hand = hands[i];
    const joint = elbow(from, hand, 0.34, 0.32, stance.arms?.[i] ?? -s);
    const strong = woman ? 0.72 : 1;
    pen.limb(i === (way < 0 ? 1 : 0) ? lerpColor(base, far, 0.5) : base, [from, between(from, joint, 0.5), joint, between(joint, hand, 0.4), hand], [0.1 * strong, 0.112 * strong, 0.075 * strong, 0.083 * strong, 0.045]);
    const m = between(from, joint, 0.55);
    if (!woman) pen.arc(dark, 0.018, m[0], m[1], 0.055, Math.atan2(joint[1] - from[1], joint[0] - from[0]) + 0.5, Math.atan2(joint[1] - from[1], joint[0] - from[0]) + 2.4);
    const item = held?.[i];
    if (item) pen.at(hand[0], hand[1], 1, item);
    pen.ball(base, hand[0], hand[1], 0.07);
    for (const k of [-0.02, 0.018]) pen.line(dark, 0.013, [hand[0] + k, hand[1] - 0.05], [hand[0] + k, hand[1] - 0.005]);
  }
  if (!up) drawHead();
}

const STAND: Stance = { hip: [0, -0.8], neck: [0, -1.34], hands: [[-0.42, -1.76], [0.42, -1.76]], feet: [[-0.17, 0], [0.2, 0]] };

// ── House fronts ─────────

/** Ornament of a wall, 2.6 by 2.96, from its lower left corner upwards */
type Front = (pen: Pen, a: string, b: string) => void;
const [WALL, HIGH] = [2.6, 2.96];
const FRONTS: readonly Front[] = [
  (pen, a) => {
    for (let j = 0; j < 14; j++) for (let i = 0; i < 7; i++) if ((i * 2 + j * 3) % 5 < 2) pen.flat(a, -WALL / 2 + (i + (j % 2) * 0.5) * 0.4, -j * 0.22 - 0.2, 0.36, 0.18, 0.02);
  },
  (pen, a) => {
    for (let i = 0; i < 7; i++) pen.flat(a, -WALL / 2 + 0.08 + i * 0.38, -HIGH, 0.17, HIGH);
  },
  (pen, a, b) => {
    for (let j = 0; j < 8; j++) for (let i = 0; i < 7; i++) {
      const [x, y] = [-WALL / 2 + 0.2 + i * 0.37, -0.2 - j * 0.37];
      pen.facet((i + j) % 2 ? a : b, [x - 0.15, y], [x, y - 0.15], [x + 0.15, y], [x, y + 0.15]);
    }
  },
  (pen, a) => {
    for (let j = 0; j < 14; j++) for (let i = 0; i < 12; i++) pen.arc(a, 0.026, -WALL / 2 + (i + (j % 2) * 0.5) * 0.23, -j * 0.22, 0.115, Math.PI, TAU);
  },
  (pen, a, b) => {
    for (let j = 0; j < 8; j++) for (let i = 0; i < 7; i++) {
      const [x, y] = [-WALL / 2 + 0.2 + i * 0.37, -0.2 - j * 0.37];
      for (let k = 0; k < 4; k++) pen.disc(a, ...polar(0.075, k * 1.571 + 0.785, x, y), 0.055, 0.03, k * 1.571 + 0.785);
      pen.disc(b, x, y, 0.028);
    }
  },
  (pen, a) => {
    for (let j = 0; j < 8; j++) pen.flat(a, -WALL / 2, -0.2 - j * 0.37, WALL, 0.16);
  },
];

function drawWindow(pen: Pen, { look, trim, glass, at, on, leaf, red, gold }: Street, tone: string, own: number, i: number) {
  const shutter = on(tone, i + 1);
  for (const s of [-1, 1]) {
    pen.box(shutter, s * 0.26 - 0.085, -0.74, 0.17, 0.62, 0.02);
    if (pen.pixel > 30) for (const y of [-0.64, -0.54, -0.44, -0.34, -0.24]) pen.line(deep(look, shutter, 0.35), 0.022, [s * 0.26 - 0.05, y], [s * 0.26 + 0.05, y]);
  }
  pen.box(trim, -0.19, -0.79, 0.38, 0.7, [0.19, 0.19, 0, 0]);
  pen.box(glass, -0.135, -0.73, 0.27, 0.6, [0.135, 0.135, 0, 0], 0.018);
  if (own < 0.4) pen.facet(light(look, at(i + 2), 0.3), [-0.13, -0.6], [0, -0.7], [0.13, -0.6], [0.06, -0.34], [0, -0.6], [-0.06, -0.34]);
  pen.line(trim, 0.03, [0, -0.72], [0, -0.13]);
  pen.line(trim, 0.03, [-0.13, -0.42], [0.13, -0.42]);
  pen.box(trim, -0.25, -0.12, 0.5, 0.07, 0.02);
  if (own > 0.3) {
    for (const [k, x] of [-0.15, -0.05, 0.05, 0.15].entries()) {
      pen.disc(leaf, x, -0.17, 0.07, 0.05);
      pen.ball(k % 2 ? red : gold, x, -0.22, 0.042, undefined, 0, 0.012);
    }
    pen.box(at(i + 3), -0.22, -0.15, 0.44, 0.1, 0.02);
  }
}

/** Swags of leaves and flowers between knots */
const garland = (pen: Pen, { leaf, red, gold }: Street, y: number, count: number, wide: number) => {
  for (let i = 0; i < count; i++) {
    const [x0, x1] = [-wide / 2 + (i * wide) / count, -wide / 2 + ((i + 1) * wide) / count];
    for (let k = 0; k <= 6; k++) {
      const t = k / 6;
      pen.disc(leaf, mix(x0, x1, t), y + Math.sin(t * Math.PI) * 0.13, 0.062, 0.05);
    }
    for (const t of pen.pixel > 30 ? [0.17, 0.5, 0.83] : [0.5]) pen.ball(t === 0.5 ? red : gold, mix(x0, x1, t), y + Math.sin(t * Math.PI) * 0.13, 0.036, undefined, 0, 0.012);
  }
};

/** Floor at y = 0, its underside at 0.17, the rail 0.42 above */
function drawBalcony(pen: Pen, { look, trim }: Street, half: number, form: number, iron: string) {
  const shade = deep(look, trim, 0.22);
  if (form === 0) {
    for (let x = -half + 0.12; x < half - 0.05; x += 0.2) pen.blob(trim, [[x - 0.035, -0.37], [x + 0.035, -0.37], [x + 0.03, -0.29], [x + 0.065, -0.15], [x + 0.035, -0.02], [x - 0.035, -0.02], [x - 0.065, -0.15], [x - 0.03, -0.29]], 0.02);
    pen.box(trim, -half - 0.03, -0.46, half * 2 + 0.06, 0.1, 0.03);
  } else {
    pen.stroke(iron, 0.034, (c) => {
      for (let x = -half + 0.08; x <= half; x += 0.21) {
        c.moveTo(x, -0.4);
        c.lineTo(x, 0);
        if (x + 0.2 < half) {
          c.moveTo(x + 0.17, -0.2);
          c.arc(x + 0.105, -0.2, 0.065, 0, TAU);
        }
      }
    });
    pen.line(iron, 0.06, [-half, -0.42], [half, -0.42]);
  }
  pen.box(trim, -half - 0.06, 0, half * 2 + 0.12, 0.1, 0.02);
  pen.box(shade, -half + 0.03, 0.1, half * 2 - 0.06, 0.08, 0.02);
}

// scheme-mode: semantic — bg tints glass and stone, foregrounds for the house fronts
export const atlasFiguresOnBreak: PatternGenerator = {
  name: 'atlas-figures-on-break',
  displayName: 'Atlas Figures On Break',
  description:
    'The stone giants who hold up the balconies take turns: one has gone for coffee and a broom does his work, one scratches his nose and the house tilts, two play cards behind the backs, one holds a real cloud, and a lady waters his hair.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const giantSize = getParam(options, paramDefs, 'giantSize');
    const breaks = getParam(options, paramDefs, 'breaks');
    const facade = getParam(options, paramDefs, 'facade');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const kit = kitOf(look);
    const { tint } = kit;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.158, 32) * giantSize;
    const [slideX, slideY, firstScene, firstPaint, firstFront] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.028);
    const paint = Math.floor(firstPaint * 30);

    const street: Street = {
      ...kit,
      at: (i) => single ? lerpColor(ink, pale, [0.44, 0.22, 0.56, 0.32][wrap(i, 4)]) : colorAt(kit, i + paint),
      on: (behind, i = 0) => distinct(behind, [colorAt(kit, i + paint), pale, kit.gold, kit.coal], 110),
      trim: light(look, single ? lerpColor(ink, pale, 0.8) : tint(40, 86, 30), 0.5),
      glass: single ? lerpColor(ink, pale, night ? 0.08 : 0.12) : lerpColor(tint(215, 26, 34), bg, 0.12),
      leaf: single ? lerpColor(ink, pale, 0.14) : tint(130, 34, 44),
    };
    /** Sandstone, marble, granite */
    const stones = [0, 1, 2].map((i) => single ? lerpColor(ink, pale, [0.9, 0.74, 0.98][i]) : [tint(38, 80, 32), lerpColor(ink, pale, 0.76), light(look, tint(14, 80, 34), 0.25)][i]);

    const PLACE = WALL;
    const ROW = HIGH;
    const offX = (slideX - 0.5) * PLACE;
    const offY = (slideY - 0.5) * ROW;

    for (let row = Math.floor((-halfY - offY) / ROW) - 1; offY + (row - 1) * ROW < halfY; row++) {
      const base = offY + row * ROW;
      const shift = offX + wrap(row * 0.5, 1) * PLACE;
      const [from, to] = [Math.floor((-halfX - shift) / PLACE) - 1, Math.ceil((halfX - shift) / PLACE) + 1];
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i), 14);
        const x = shift + i * PLACE;
        if (Math.abs(x) > halfX + WALL) continue;
        const n = i * 4 + row * 7 + Math.floor(firstScene * 44);
        const wall = street.at(i * 2 + row * 3);
        const soft = light(look, wall, night ? 0.16 : 0.2);
        const wear = wearOf(look, wearAt(row, i), street.glass, kit.colors);
        const mirror = own[0] < 0.5;
        const works = own[1] > breaks;
        const scene = works ? 0 : wrap(n, 11);
        pen.at(x, base, 1, (p) => {
          p.box(wall, -WALL / 2, -HIGH, WALL, HIGH, 0);
          p.clip((c) => c.rect(-WALL / 2, -HIGH, WALL, HIGH), () => {
            FRONTS[wrap(i + row * 2 + Math.floor(firstFront * 6), FRONTS.length)](p, soft, deep(look, wall, 0.14));
          });
          for (const s of [-1, 1]) for (let j = 0; j < 8; j++) p.box(street.trim, s * (WALL / 2 - 0.09) - 0.09, -0.36 - j * 0.37, 0.18, j % 2 ? 0.32 : 0.33, 0.02, 0.018);
          // The upper floor
          p.box(street.trim, -0.38, -HIGH + 0.16, 0.76, 0.98, [0.38, 0.38, 0, 0]);
          p.box(street.glass, -0.3, -HIGH + 0.24, 0.6, 0.9, [0.3, 0.3, 0, 0], 0.02);
          if (own[2] < facade) for (const s of [-1, 1]) p.at(s * 0.84, -HIGH + 1.08, 0.94, (q) => drawWindow(q, street, wall, own[3 + (s > 0 ? 1 : 0)], i + row * 2 + s));
          // Windows and doors beside the giant
          for (const s of [-1, 1]) if (own[5 + (s > 0 ? 1 : 0)] < facade * 1.05 && scene !== 3) p.at(s * 0.84, -0.42, 0.94, (q) => drawWindow(q, street, wall, own[7 + (s > 0 ? 1 : 0)], i + row * 2 + s + 1));
          // A niche behind the giant
          p.box(deep(look, wall, 0.42), -0.5, -1.62, 1.0, 1.5, [0.3, 0.3, 0, 0]);
          // Cornice
          p.box(street.trim, -WALL / 2 - 0.02, -HIGH - 0.06, WALL + 0.04, 0.15, 0.02);
          for (let k = 0; k < 13; k++) p.flat(deep(look, street.trim, 0.3), -WALL / 2 + 0.05 + k * 0.2, -HIGH + 0.09, 0.1, 0.05);
          if (own[9] < facade) garland(p, street, -HIGH + 0.16, 5, WALL - 0.4);
        });
      }
      // Balconies, residents and giants stand before all walls of the row
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i), 14);
        const x = shift + i * PLACE;
        if (Math.abs(x) > halfX + WALL) continue;
        const n = i * 4 + row * 7 + Math.floor(firstScene * 44);
        const wall = street.at(i * 2 + row * 3);
        const works = own[1] > breaks;
        const scene = works ? 0 : wrap(n, 11);
        const mirror = own[0] < 0.5;
        const wear = wearOf(look, wearAt(row, i), street.glass, kit.colors);
        const stone = (k: number, woman = false): Stone => {
          const base = stones[wrap(n + k, 3)];
          return { base, dark: deep(look, base, night ? 0.5 : 0.46), high: light(look, base, 0.6), woman, beard: wrap(n + k * 2 + row, 4), wreath: own[10] < 0.4 ? street.leaf : undefined };
        };
        pen.at(x, base, 1, (p) => {
          const FLOOR = -1.94;
          const iron = distinct(wall, [kit.coal, pale], 90);
          const tilt = scene === 2 ? 0.13 : scene === 1 ? -0.05 : 0;
          const resident = (pose: Partial<Pose>, extra: Extras = {}, dx = 0, more: Partial<Wear> = {}) => {
            const child = more.child ?? false;
            p.at(dx, FLOOR, 0.86, (q) => drawPerson(q, { ...wear, ...more }, { hip: [0, child ? -0.35 : -0.44], neck: [0, child ? -0.62 : -0.78], hands: [[-0.2, -0.5], [0.2, -0.5]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'smile', ...pose }, extra));
          };
          const balcony = () => p.at(0, FLOOR, 1, (q) => drawBalcony(q, street, 0.86, wrap(i + row, 2), iron), tilt);
          const giant = (who: Stone, stance: Partial<Stance>, dx = 0, size = 1, dy = -0.12) => p.at(dx, dy, size, (q) => drawGiant(q, who, { ...STAND, ...stance }));
          const plinth = (wide = 0.5) => {
            p.box(street.trim, -wide, -0.12, wide * 2, 0.14, 0.02);
            p.box(deep(look, street.trim, 0.18), -wide - 0.07, -0.02, wide * 2 + 0.14, 0.09, 0.02);
          };
          const pigeon = (px: number, py: number, pecks = false, size = 0.27) => p.at(px, py, size, (q) => drawBird(q, distinct(wall, [lerpColor(ink, pale, 0.62), pale]), lerpColor(ink, pale, 0.4), kit.gold, pecks), 0, false);
          if (scene === 0) {
            const woman = own[11] < 0.45;
            if (own[12] < 0.5) resident({ hands: [[-0.2, -0.5], [0.24, -0.9]] });
            else resident({}, {}, 0.1, { child: true });
            balcony();
            plinth();
            giant(stone(0, woman), { mien: own[12] < 0.4 ? 'strain' : 'calm', nod: 0.12, hip: [0.05, -0.8], feet: [[-0.17, 0], [0.24, 0]] });
            pigeon(-0.62, FLOOR - 0.44);
          } else if (scene === 1) {
            // Gone for coffee
            resident({ hands: [[-0.16, -0.94], [0.16, -0.94]], mood: 'open' });
            balcony();
            plinth();
            p.line(deep(look, kit.brown, 0.4), 0.09, [-0.34, -0.42], [-0.3, FLOOR + 0.2]);
            p.line(single ? pale : tint(32, 58, 48), 0.055, [-0.34, -0.42], [-0.3, FLOOR + 0.2]);
            p.poly(kit.gold, [[-0.42, -0.5], [-0.26, -0.5], [-0.16, -0.13], [-0.54, -0.13]]);
            for (const t of [-0.44, -0.35, -0.26]) p.line(deep(look, kit.gold, 0.4), 0.02, [(t + 0.35) * 0.5 - 0.34, -0.44], [t, -0.16]);
            p.line(kit.red, 0.05, [-0.42, -0.46], [-0.26, -0.46]);
            giant(stone(0), {
              hip: [0, -0.8], neck: [0.03, -1.32], hands: [[-0.28, -0.72], [0.24, -1.12]], arms: [1, -1], way: 1, mien: 'smile',
              held: [null, (q) => {
                q.box(pale, -0.11, -0.2, 0.22, 0.2, [0.01, 0.01, 0.07, 0.07]);
                q.arc(pale, 0.035, 0.14, -0.1, 0.05, -1.6, 1.6);
                q.curve(pale, 0.03, [[-0.03, -0.26], [0.02, -0.34], [-0.03, -0.42]]);
              }],
            }, 0.42, 0.98, 0.0);
          } else if (scene === 2) {
            // The nose itches
            p.at(0, 0, 1, () => resident({ hands: [[-0.3, -0.8], [0.3, -0.9]], feet: [[-0.14, 0.02], [0.1, 0.05]], mood: 'open' }, {}, 0.16));
            balcony();
            for (const [px, turn] of [[0.98, 0.8], [1.12, 1.6]]) p.at(px, FLOOR + 0.24 + turn * 0.2, 1, (q) => {
              q.disc(street.leaf, 0, -0.12, 0.08, 0.07);
              q.ball(kit.red, 0.03, -0.17, 0.045, undefined, 0, 0.012);
              q.poly(kit.gold, [[-0.08, -0.1], [0.08, -0.1], [0.05, 0.05], [-0.05, 0.05]]);
            }, turn);
            plinth();
            giant(stone(0), { hip: [-0.05, -0.78], hands: [[-0.42, -1.86], [0.06, -1.47]], arms: [1, -1], mien: 'strain', nod: -0.08 });
          } else if (scene === 3) {
            // Cards behind the backs
            resident({ hands: [[-0.1, -0.56], [0.1, -0.56]], nod: 0.2 });
            balcony();
            plinth(0.95);
            for (const s of [-1, 1]) giant(stone(s + 1), {
              hip: [0, -0.78], hands: s < 0 ? [[-0.3, -1.84], [0.38, -0.98]] : [[-0.38, -0.98], [0.3, -1.84]], arms: [-s, -s], way: -s, mien: s < 0 ? 'smile' : 'calm', feet: [[-0.15, 0], [0.15, 0]],
              held: ([0, 1] as const).map((k) => (k === 1) === (s < 0) ? (q: Pen) => {
                for (const t of [-0.45, 0, 0.45]) q.at(0, 0, 1, (h) => {
                  h.box(pale, -0.065, -0.24, 0.13, 0.2, 0.02, 0.018);
                  h.facet(t === 0 ? kit.red : kit.coal, [0, -0.2], [0.035, -0.14], [0, -0.08], [-0.035, -0.14]);
                }, t);
              } : null) as [((q: Pen) => void) | null, ((q: Pen) => void) | null],
            }, s * 0.58, 0.95);
          } else if (scene === 4) {
            // A real cloud
            resident({ hands: [[-0.06, -0.62], [0.22, -0.98]], mood: 'laugh' });
            balcony();
            for (const s of [-1, 1]) p.form(street.trim, (c) => {
              c.moveTo(s * 0.8, FLOOR + 0.17);
              c.quadraticCurveTo(s * 0.8, FLOOR + 0.5, s * 0.6, FLOOR + 0.17);
              c.closePath();
            });
            plinth();
            giant(stone(0), { hip: [0, -0.6], neck: [0, -1.05], hands: [[-0.5, -1.46], [0.5, -1.46]], feet: [[-0.22, 0], [0.24, 0]], mien: 'smile' });
            const cloud = night ? lerpColor(ink, pale, 0.92) : light(look, tint(212, 88, 40), 0.55);
            p.blob(cloud, [[-0.78, -1.62], [-0.72, -1.82], [-0.5, -1.86], [-0.34, -2.04], [-0.06, -2.02], [0.1, -2.12], [0.4, -2.02], [0.5, -1.88], [0.74, -1.82], [0.78, -1.62], [0.4, -1.54], [-0.4, -1.54]]);
            for (const [cx, cy] of [[-0.4, -1.76], [0.12, -1.84], [0.5, -1.72]]) p.arc(lerpColor(cloud, kit.blue, 0.4), 0.03, cx, cy, 0.12, 3.4, 5.9);
          } else if (scene === 5) {
            // His hair gets water
            resident({ hands: [[-0.1, -0.5], [0.4, -0.52]], face: 1, mood: 'smile' }, {
              held: [null, (q) => q.at(0.12, 0.02, 1, (h) => {
                h.box(kit.blue, -0.14, -0.12, 0.24, 0.22, 0.04);
                h.limb(kit.blue, [[0.08, 0.02], [0.28, -0.12]], [0.035, 0.03]);
                h.poly(kit.blue, [[0.24, -0.18], [0.36, -0.12], [0.3, -0.04]]);
                h.arc(kit.blue, 0.035, -0.04, -0.12, 0.09, Math.PI, TAU);
              }, 0.7)],
            }, 0.2, { style: 2, legs: 'skirt' });
            balcony();
            plinth();
            giant({ ...stone(0), wreath: undefined }, {
              hands: [[-0.42, -1.76], [0.36, -0.9]], arms: [1, 1], mien: 'smile', nod: 0.2, way: 1,
              over: (q) => {
                for (let k = 0; k < 11; k++) {
                  const [gx, gy] = polar(0.2, Math.PI * (1 + k * 0.1), 0, -0.02);
                  q.limb(street.leaf, [[gx, gy], [gx * 1.5, gy * 1.35], [gx * 1.9, gy * 1.3 + 0.02]], [0.045, 0.05, 0.015], 0.016);
                }
                for (const [k, a] of [1.12, 1.36, 1.62, 1.86].entries()) {
                  const [fx, fy] = polar(0.29, Math.PI * a, 0, -0.02);
                  for (let m = 0; m < 5; m++) q.disc(k % 2 ? kit.gold : kit.red, ...polar(0.045, m * 1.257, fx, fy), 0.034);
                  q.disc(pale, fx, fy, 0.024);
                }
              },
            }, -0.02);
            for (const [dx, dy] of [[0.72, 0.36], [0.66, 0.5], [0.52, 0.42], [0.46, 0.56], [0.6, 0.66]]) p.ball(light(look, kit.blue, 0.4), dx - 0.1, FLOOR + dy - 0.1, 0.026, 0.045, 0.3, 0.012);
          } else if (scene === 6) {
            // She reads, with the house on her head
            resident({ hands: [[-0.18, -0.52], [0.18, -0.52]] }, {}, -0.1, { child: true });
            balcony();
            plinth();
            p.box(street.trim, -0.24, FLOOR + 0.17, 0.48, 0.1, 0.03);
            giant(stone(0, true), {
              hands: [[-0.1, -1.0], [0.12, -1.0]], arms: [1, -1], mien: 'smile', nod: 0.02,
              held: [null, (q) => {
                const cover = street.at(n + 1);
                q.poly(cover, [[-0.11, -0.03], [-0.36, -0.12], [-0.36, 0.2], [-0.11, 0.28], [0.14, 0.2], [0.14, -0.12]]);
                q.line(deep(look, cover, 0.5), 0.02, [-0.11, -0.02], [-0.11, 0.27]);
                for (const s of [-1, 1]) q.line(street.on(cover, n), 0.026, [-0.11 + s * 0.07, 0.08], [-0.11 + s * 0.18, 0.05]);
              }],
            });
          } else if (scene === 7) {
            // Asleep below a cushion
            resident({ hands: [[-0.04, -0.62], [0.2, -0.4]], mood: 'shut' });
            balcony();
            plinth(0.56);
            const sill = street.at(n + 1);
            p.box(street.trim, -0.42, -0.52, 0.84, 0.4, 0.02);
            giant(stone(0), { hip: [0, -0.52], neck: [0, -0.98], hands: [[-0.22, -0.46], [0.22, -0.46]], feet: [[-0.26, 0], [0.26, 0]], mien: 'sleep', nod: 0.1 });
            p.blob(sill, [[-0.34, FLOOR + 0.2], [0.36, FLOOR + 0.2], [0.42, FLOOR + 0.3], [0.32, FLOOR + 0.42], [-0.28, FLOOR + 0.42], [-0.4, FLOOR + 0.3]]);
            p.line(street.on(sill, n), 0.03, [-0.28, FLOOR + 0.31], [0.3, FLOOR + 0.31]);
            for (const [bx, by, r] of [[0.36, -1.3, 0.045], [0.5, -1.42, 0.065], [0.68, -1.5, 0.09]]) p.ball(withAlpha(pale, 0.9), bx, by, r, undefined, 0, 0.014);
          } else if (scene === 8) {
            // She does her hair
            resident({ hands: [[-0.2, -0.5], [0.12, -0.72]], mood: 'laugh' });
            balcony();
            plinth();
            giant(stone(0, true), {
              hands: [[-0.4, -1.78], [0.36, -1.32]], arms: [1, -1], way: 1, mien: 'smile',
              held: [null, (q) => {
                q.line(kit.gold, 0.055, [0, 0.12], [0.03, -0.14]);
                q.ball(kit.gold, 0.05, -0.28, 0.15, 0.17);
                q.disc(light(look, kit.blue, 0.62), 0.05, -0.28, 0.105, 0.125);
                q.line(pale, 0.025, [0.0, -0.28], [0.06, -0.35]);
              }],
            });
          } else if (scene === 9) {
            // On one knee he feeds the pigeons
            resident({ hands: [[-0.22, -0.46], [0.22, -0.46]] });
            balcony();
            plinth(0.85);
            giant(stone(0), { hip: [-0.1, -0.62], neck: [-0.02, -1.14], hands: [[-0.36, -1.8], [0.44, -0.66]], arms: [1, 1], feet: [[-0.38, 0], [0.24, 0]], knees: [-1, -1], way: 1, mien: 'smile' });
            p.limb(stones[wrap(n, 3)], [[-0.34, -1.72], [-0.34, FLOOR + 0.2]], [0.06, 0.06]);
            pigeon(0.52, -0.82);
            pigeon(0.68, -0.12, true);
            pigeon(-0.72, -0.12, true);
            for (const cx of [0.36, 0.5, 0.9]) p.disc(kit.gold, cx, -0.14, 0.02);
          } else {
            // Someone brushes the ear of the giant
            balcony();
            pigeon(0.3, FLOOR - 0.45);
            pigeon(-0.3, FLOOR - 0.45);
            plinth(0.6);
            giant(stone(0), { mien: 'smile', nod: 0.12, feet: [[-0.2, 0], [0.16, 0]] }, -0.12);
            for (const s of [-1, 1]) p.line(kit.gold, 0.045, [0.66 + s * 0.11, 0.02], [0.56 + s * 0.11, -0.98]);
            for (let k = 0; k < 6; k++) p.line(kit.gold, 0.04, [0.54 - k * 0.018, -0.12 - k * 0.16], [0.76 - k * 0.018, -0.12 - k * 0.16]);
            p.at(0.58, -0.76, 0.82, (q) => drawPerson(q, { ...wear, child: false }, { hip: [0, -0.42], neck: [-0.06, -0.75], hands: [[-0.36, -0.92], [0.12, -0.44]], feet: [[-0.05, 0], [0.09, 0.0]], face: -1, mood: 'smile' }, {
              held: [(h) => {
                h.line(kit.brown, 0.04, [0.06, 0.04], [-0.12, -0.08]);
                h.box(pale, -0.2, -0.17, 0.1, 0.12, 0.02);
              }, null],
            }));
          }
        }, 0, mirror);
      }
    }
    ctx.restore();
  },
};
