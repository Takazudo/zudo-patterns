import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'slopeSize', label: 'Slope Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tracks', label: 'Tracks', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'racers', label: 'Racers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** A fir with three skirts, one unit high */
function drawFir(pen: Pen, wood: string, dark: string, bright: string, snow?: string) {
  pen.box(wood, -0.045, -0.16, 0.09, 0.17, 0, 0.02);
  for (const [y, w, h] of [[-0.12, 0.3, 0.42], [-0.36, 0.24, 0.36], [-0.6, 0.17, 0.38]]) {
    const skirt = (c: Ctx) => {
      c.moveTo(0, y - h);
      c.quadraticCurveTo(w * 0.4, y - h * 0.35, w, y);
      c.quadraticCurveTo(w * 0.5, y + 0.05, 0, y + 0.03);
      c.quadraticCurveTo(-w * 0.5, y + 0.05, -w, y);
      c.quadraticCurveTo(-w * 0.4, y - h * 0.35, 0, y - h);
    };
    pen.form(dark, skirt, 0.022);
    pen.facet(bright, [0, y - h * 0.9], [-w * 0.22, y], [-w * 0.86, y - 0.01], [-w * 0.36, y - h * 0.36]);
    if (snow) pen.form(snow, (c) => {
      c.moveTo(0, y - h);
      c.quadraticCurveTo(w * 0.34, y - h * 0.45, w * 0.8, y - h * 0.14);
      c.quadraticCurveTo(w * 0.42, y - h * 0.18, w * 0.2, y - h * 0.32);
      c.quadraticCurveTo(0, y - h * 0.2, -w * 0.22, y - h * 0.36);
      c.quadraticCurveTo(-w * 0.2, y - h * 0.5, 0, y - h);
    }, 0);
  }
}

/** A pen at the middle of the picture, and half of the picture's size in its units. The caller restores the context. */
function stageOf(ctx: Ctx, { width, height }: PatternOptions, look: Look, unit: number, rim = 0.026) {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

interface Hill extends Kit {
  snow: string;
  shade: string;
  rut: string;
  wood: string;
  grey: string;
}

// ── Knitting ─────────

type Weave = NonNullable<Wear['weave']>;
/** Eight invented jumpers, each in two tones on the ground of the wool */
const KNITS: readonly ((a: string, b: string) => Weave)[] = [
  // Zigzags
  (a, b) => (pen, at) => [0.2, 0.42, 0.64, 0.86].forEach((y, i) => pen.line(i % 2 ? b : a, 0.026, ...Array.from({ length: 9 }, (_, j) => at(y + (j % 2 ? 0.09 : -0.05), (j - 4) * 0.032)))),
  // Snow stars
  (a, b) => (pen, at) => {
    pen.line(b, 0.03, at(0.1, -0.2), at(0.1, 0.2));
    for (const [y, x] of [[0.34, -0.055], [0.34, 0.055], [0.66, 0], [0.66, -0.11], [0.66, 0.11], [0.95, 0.055], [0.95, -0.055]]) for (const k of [0, 1, 2]) {
      const [dx, dy] = polar(0.036, k * 1.047);
      pen.line(a, 0.014, at(y - dy * 3, x - dx), at(y + dy * 3, x + dx));
    }
  },
  // A round yoke with bands
  (a, b) => (pen, at) => {
    pen.facet(a, at(-0.1, -0.2), at(-0.1, 0.2), at(0.36, 0.2), at(0.36, -0.2));
    for (let i = -4; i < 5; i++) pen.facet(b, at(0.36, i * 0.044 - 0.022), at(0.12, i * 0.044), at(0.36, i * 0.044 + 0.022));
    pen.line(a, 0.028, at(0.82, -0.2), at(0.82, 0.2));
  },
  // Diamonds
  (a, b) => (pen, at) => {
    for (const x of [-0.09, 0, 0.09]) for (const [y, tone] of [[0.3, a], [0.72, b]] as const) pen.facet(tone, at(y - 0.2, x), at(y, x + 0.044), at(y + 0.2, x), at(y, x - 0.044));
  },
  // Hearts in rows
  (a, b) => (pen, at) => {
    for (const y of [0.3, 0.76]) for (const x of [-0.075, 0, 0.075]) {
      for (const s of [-1, 1]) pen.disc(a, ...at(y - 0.03, x + s * 0.013), 0.018);
      pen.facet(a, at(y, x - 0.03), at(y, x + 0.03), at(y + 0.12, x));
    }
    for (const y of [0.08, 0.54, 0.99]) pen.line(b, 0.022, at(y, -0.2), at(y, 0.2));
  },
  // Chess
  (a, b) => (pen, at) => {
    for (let i = 0; i < 24; i++) {
      const [y, x] = [Math.floor(i / 6) * 0.24 + 0.02, (i % 6) * 0.045 - 0.135];
      if ((i + Math.floor(i / 6)) % 2) pen.facet(i % 4 < 2 ? a : b, at(y, x), at(y, x + 0.045), at(y + 0.24, x + 0.045), at(y + 0.24, x));
    }
  },
  // Cables
  (a, b) => (pen, at) => {
    for (const x of [-0.07, 0, 0.07]) for (const s of [-1, 1]) pen.curve(s < 0 ? a : b, 0.018, Array.from({ length: 7 }, (_, j) => at(j * 0.18, x + s * (j % 2 ? 0.02 : -0.02))));
  },
  // Little firs
  (a, b) => (pen, at) => {
    for (const x of [-0.082, 0, 0.082]) for (const [top, w] of [[0.16, 0.024], [0.3, 0.036]]) pen.facet(a, at(top, x), at(top + 0.24, x + w), at(top + 0.24, x - w));
    for (const y of [0.68, 0.88]) for (let i = -4; i < 5; i++) pen.disc(b, ...at(y, i * 0.034), 0.011);
  },
];

/** Old people in jumpers; one in three is a grandfather, one in seven a grandchild */
function racerOf({ look, colors, grey, coal }: Hill, rand: Rand, snow: string, k: number): Wear {
  const wear = wearOf(look, rand, snow, colors);
  const [who, hat, glasses] = rolls(rand, 3);
  const knit = KNITS[wrap(k, KNITS.length)];
  const [a, b] = [distinct(wear.top, [look.pale, coal], 110), distinct(wear.top, [...colors.slice(wrap(k, colors.length)), ...colors, coal, look.pale], 90)];
  const man = who > 0.66;
  return {
    ...wear,
    hair: distinct(wear.skin, [grey, look.pale, coal], 40),
    style: man ? 6 : who < 0.4 ? 2 : who < 0.55 ? 4 : 7,
    hat: hat < 0.42 ? 'bobble' : hat < 0.6 ? 'scarf' : hat < 0.72 ? 'band' : 'none',
    specs: glasses < 0.5 ? coal : undefined,
    legs: man ? 'trousers' : hat < 0.5 ? 'skirt' : 'trousers',
    sleeve: 1,
    cloth: 0,
    build: 1 + glasses * 0.35,
    weave: knit(a, b),
  };
}

// ── Skis ─────────

function ski(pen: Pen, color: string, tip: string, x: number, y = 0) {
  pen.limb(color, [[x - 0.4, y], [x + 0.3, y], [x + 0.46, y - 0.03], [x + 0.54, y - 0.12]], [0.022, 0.026, 0.024, 0.014], 0.018);
  pen.limb(tip, [[x + 0.37, y - 0.01], [x + 0.46, y - 0.03], [x + 0.54, y - 0.12]], [0.022, 0.022, 0.012], 0);
}
const pole = (color: string, turn: number, long = 0.62) => (pen: Pen) => {
  const end = polar(long, turn);
  pen.line(color, 0.022, polar(-0.08, turn), end);
  pen.ball(color, ...polar(long - 0.07, turn), 0.05, 0.02, turn + Math.PI / 2, 0.012);
};

/** Snow that flies up behind the skis */
function spray(pen: Pen, { snow, rut }: Hill, big = 1) {
  for (const [x, y, r] of [[-0.44, -0.03, 0.09], [-0.56, -0.12, 0.075], [-0.66, -0.04, 0.06], [-0.7, -0.19, 0.04], [-0.8, -0.1, 0.03]]) pen.ball(snow, x, y * big, r * big, undefined, 0, 0.02);
  pen.line(rut, 0.016, [-0.9, -0.02], [-1.1, -0.03]);
}

// ── Racers. The pen stands on the snow, the hill goes down to the right. ─────────

type Ride = (pen: Pen, hill: Hill, wear: Wear, other: Wear, k: number, tilt: number) => void;

const skisOf = (pen: Pen, { colors, wood, look }: Hill, k: number, x = 0) => {
  const paint = distinct(wood, [colors[wrap(k, colors.length)], look.pale], 70);
  ski(pen, deep(look, wood, 0.2), paint, x + 0.12, -0.035);
  return () => ski(pen, wood, paint, x);
};

const RIDES: readonly Ride[] = [
  // Crouched, as fast as she can
  (pen, hill, wear, _, k) => {
    spray(pen, hill, 1.3);
    const near2 = skisOf(pen, hill, k);
    drawPerson(pen, wear, { hip: [-0.17, -0.33], neck: [0.13, -0.52], hands: [[0.34, -0.42], [0.38, -0.36]], feet: [[0.1, -0.06], [-0.02, -0.03]], legs: [-1, -1], face: 1, nod: -0.62, mood: 'laugh' }, { held: [pole(hill.wood, Math.PI * 0.98), pole(hill.wood, Math.PI * 0.95)] });
    near2();
  },
  // Knits as she goes
  (pen, hill, wear, _, k) => {
    const { look, colors } = hill;
    const wool = distinct(wear.top, [colors[wrap(k + 1, colors.length)], colors[wrap(k + 2, colors.length)], look.pale], 90);
    spray(pen, hill);
    const near2 = skisOf(pen, hill, k);
    pen.curve(wool, 0.026, [[0.2, -0.62], [0.0, -0.3], [-0.3, -0.42], [-0.62, -0.3], [-0.86, -0.12]]);
    pen.ball(wool, -0.9, -0.1, 0.1);
    for (const t of [0, 0.8, 1.6]) pen.arc(deep(look, wool, 0.35), 0.014, -0.9, -0.1, 0.06, t, t + 1.4);
    drawPerson(pen, { ...wear, specs: look.ink }, { hip: [-0.06, -0.43], neck: [-0.05, -0.76], hands: [[0.15, -0.6], [0.2, -0.57]], feet: [[0.12, -0.05], [-0.05, -0.03]], legs: [-1, -1], face: 1, nod: 0.22, mood: 'smile' });
    pen.poly(wool, [[0.12, -0.6], [0.32, -0.62], [0.34, -0.3], [0.24, -0.26], [0.12, -0.3]]);
    for (const y of [-0.52, -0.43, -0.35]) pen.line(deep(look, wool, 0.35), 0.014, [0.13, y], [0.32, y - 0.01]);
    for (const s of [-1, 1]) pen.line(hill.gold, 0.02, [0.2 + s * 0.13, -0.72 - (s > 0 ? 0.03 : 0)], [0.2 - s * 0.06, -0.57]);
    near2();
  },
  // The cake must arrive whole
  (pen, hill, wear, _, k) => {
    const { look, red, brown, tint } = hill;
    spray(pen, hill);
    const near2 = skisOf(pen, hill, k);
    drawPerson(pen, { ...wear, hat: 'none' }, { hip: [-0.1, -0.4], neck: [0, -0.72], hands: [[-0.42, -0.86], [0.2, -1.1]], feet: [[0.14, -0.05], [-0.06, -0.03]], legs: [-1, -1], face: 1, nod: -0.3, mood: 'open' }, { held: [pole(hill.wood, Math.PI * 0.72), null] });
    pen.at(0.22, -1.14, 1, (p) => {
      p.ball(look.pale, 0, 0, 0.26, 0.04);
      for (const [y, w, tone] of [[-0.02, 0.2, brown], [-0.15, 0.14, tint(340, 74)]] as const) {
        p.box(tone, -w, y - 0.13, w * 2, 0.14, 0.02);
        p.form(look.pale, (c) => {
          c.moveTo(-w, y - 0.13);
          for (let i = 0; i < 4; i++) c.quadraticCurveTo(-w + (i + 0.5) * w * 0.5, y - 0.02, -w + (i + 1) * w * 0.5, y - 0.1);
          c.lineTo(w, y - 0.14);
          c.closePath();
        }, 0.014);
      }
      p.ball(red, 0, -0.32, 0.04);
    }, 0.12);
    near2();
  },
  // Overtakes the elk
  (pen, hill, wear, _, k) => {
    const { look, brown, tint } = hill;
    pen.at(-0.72, -0.02, 1.12, (p) => {
      const fur = tint(26, 34, 34);
      const far = deep(look, fur, 0.35);
      for (const [x, kx, to] of [[-0.24, -0.42, -0.5], [0.2, 0.42, 0.44]]) p.limb(far, [[x, -0.5], [kx, -0.3], [to, -0.08]], [0.07, 0.036, 0.026]);
      p.blob(fur, [[-0.4, -0.62], [-0.1, -0.68], [0.16, -0.84], [0.34, -0.68], [0.3, -0.46], [-0.04, -0.42], [-0.36, -0.46]]);
      for (const [x, kx, to] of [[-0.3, -0.3, -0.42], [0.24, 0.42, 0.56]]) p.limb(fur, [[x, -0.5], [kx, -0.26], [to, 0]], [0.09, 0.04, 0.03]);
      const horn = tint(38, 74, 34);
      // Two broad palms with tines
      for (const s of [-1, 1]) p.at(0.42 + s * 0.05, -0.98, 1, (q) => {
        q.limb(horn, [[0, 0], [0.12, -0.08], [0.2, -0.2]], [0.03, 0.035, 0.05]);
        q.poly(horn, [[0.1, -0.12], [0.2, -0.13], [0.36, -0.1], [0.32, -0.19], [0.48, -0.24], [0.36, -0.29], [0.46, -0.41], [0.32, -0.38], [0.33, -0.53], [0.22, -0.43], [0.15, -0.54], [0.12, -0.36]]);
      }, s < 0 ? -0.25 : -0.1, s < 0);
      p.limb(fur, [[0.26, -0.7], [0.44, -0.9]], [0.13, 0.09]);
      p.blob(fur, [[0.36, -1.0], [0.52, -1.02], [0.74, -0.86], [0.8, -0.74], [0.66, -0.7], [0.4, -0.84]]);
      p.limb(brown, [[0.5, -0.76], [0.5, -0.62]], [0.05, 0.02]);
      p.disc(look.ink, 0.55, -0.93, 0.026);
      p.disc(look.ink, 0.76, -0.8, 0.02);
      p.line(look.ink, 0.024, [0.5, -1.0], [0.6, -0.99]);
    });
    pen.at(0.5, 0, 1, (p) => {
      const near2 = skisOf(p, hill, k);
      drawPerson(p, wear, { hip: [-0.12, -0.38], neck: [0.04, -0.68], hands: [[-0.34, -0.84], [0.3, -0.5]], feet: [[0.14, -0.05], [-0.04, -0.03]], legs: [-1, -1], face: -1, nod: 0.1, mood: 'laugh' }, { held: [null, pole(hill.wood, Math.PI * 0.8)] });
      near2();
    });
  },
  // Over the barn
  (pen, hill, wear, _, k, tilt) => {
    const { look, red, snow, rut, gold } = hill;
    pen.at(0.08, 0.02, 1, (p) => {
      p.box(red, -0.42, -0.42, 0.84, 0.44);
      for (let i = 1; i < 7; i++) p.line(deep(look, red, 0.3), 0.014, [-0.42 + i * 0.12, -0.42], [-0.42 + i * 0.12, 0]);
      p.box(look.pale, -0.13, -0.28, 0.26, 0.3, 0, 0.02);
      p.line(red, 0.03, [-0.12, -0.26], [0.12, 0]);
      p.line(red, 0.03, [0.12, -0.26], [-0.12, 0]);
      p.poly(snow, [[-0.52, -0.38], [-0.3, -0.68], [0.3, -0.68], [0.52, -0.38]]);
      p.box(gold, 0.24, -0.27, 0.11, 0.12, 0, 0.02);
    }, -tilt);
    for (const t of [0, 1, 2]) pen.arc(rut, 0.02, 0.1, 0.1, 1.36 + t * 0.07, Math.PI * (1.12 + t * 0.01), Math.PI * (1.34 - t * 0.03));
    pen.at(0.16, -0.94, 0.95, (p) => {
      const near2 = skisOf(p, hill, k);
      drawPerson(p, wear, { hip: [-0.02, -0.38], neck: [0.2, -0.62], hands: [[-0.12, -0.9], [0.5, -0.84]], feet: [[0.1, -0.06], [-0.02, -0.03]], legs: [-1, -1], face: 1, nod: -0.5, mood: 'laugh' }, { held: [pole(hill.wood, Math.PI * 1.1, 0.5), pole(hill.wood, -0.5, 0.5)] });
      near2();
    }, -0.16);
  },
  // The dog has two skis of its own
  (pen, hill, _, __, k) => {
    const { look, tint, colors } = hill;
    spray(pen, hill, 0.8);
    const near2 = skisOf(pen, hill, k);
    near2();
    pen.at(0, -0.02, 0.74, (p) => {
      drawDog(p, hill, lerpColor(tint(30, 60, 44), look.pale, 0.2), colors[wrap(k, colors.length)]);
      p.limb(colors[wrap(k, colors.length)], [[0.04, -0.6], [-0.26, -0.7], [-0.5, -0.62]], [0.05, 0.05, 0.06]);
      p.at(0.22, -0.8, 0.2, (h) => drawHat(h, 'bobble', colors[wrap(k + 2, colors.length)], false), -0.12, false, 0.1);
    });
  },
  // Grandfather loses his hat
  (pen, hill, wear, _, k) => {
    const { colors, rut } = hill;
    spray(pen, hill, 1.2);
    const near2 = skisOf(pen, hill, k);
    drawPerson(pen, { ...wear, style: 6, hat: 'none', legs: 'trousers' }, { hip: [-0.14, -0.4], neck: [-0.18, -0.72], hands: [[-0.46, -0.98], [0.16, -0.92]], feet: [[0.18, -0.06], [0.02, -0.03]], legs: [-1, -1], face: 1, nod: 0.05, mood: 'open' }, { held: [pole(hill.wood, -1.9, 0.56), pole(hill.wood, -0.9, 0.56)] });
    near2();
    pen.at(-0.66, -1.06, 0.12, (h) => drawHat(h, 'bobble', colors[wrap(k + 1, colors.length)], false), -0.7, false, 0.13);
    for (const y of [-1.0, -0.9]) pen.line(rut, 0.016, [-0.5, y], [-0.36, y + 0.05]);
  },
  // Two on one pair, with a teapot
  (pen, hill, wear, other, k) => {
    const { look, colors, rut } = hill;
    spray(pen, hill);
    const near2 = skisOf(pen, hill, k, 0.04);
    drawPerson(pen, other, { hip: [-0.24, -0.4], neck: [-0.2, -0.72], hands: [[0.04, -0.58], [0.06, -0.54]], feet: [[-0.1, -0.05], [-0.22, -0.03]], legs: [-1, -1], face: 1, mood: 'laugh' });
    drawPerson(pen, wear, { hip: [0.12, -0.41], neck: [0.17, -0.73], hands: [[0.38, -0.72], [0.4, -0.94]], feet: [[0.26, -0.05], [0.14, -0.03]], legs: [-1, -1], face: 1, mood: 'smile' }, { held: [(p) => {
      p.box(look.pale, 0, -0.1, 0.12, 0.1, [0.01, 0.01, 0.05, 0.05]);
      p.arc(look.pale, 0.02, 0.13, -0.05, 0.03, -1.5, 1.5);
    }, (p) => {
      const pot = colors[wrap(k + 3, colors.length)];
      p.limb(pot, [[0.12, -0.02], [0.22, 0.02], [0.24, 0.08]], [0.03, 0.022, 0.016]);
      p.ball(pot, 0.06, -0.02, 0.1, 0.085);
      p.ball(look.pale, 0.06, -0.12, 0.025);
      p.curve(rut, 0.016, [[0.06, -0.18], [0.02, -0.25], [0.08, -0.32]]);
    }] });
    near2();
  },
  // On one leg, arms wide
  (pen, hill, wear, _, k) => {
    spray(pen, hill, 0.8);
    const { wood, colors, look } = hill;
    pen.at(-0.4, -0.5, 1, (p) => ski(p, wood, distinct(wood, [colors[wrap(k, colors.length)], look.pale], 70), 0), -0.5);
    drawPerson(pen, { ...wear, legs: 'trousers' }, { hip: [0.0, -0.44], neck: [0.22, -0.68], hands: [[0.5, -0.92], [0.06, -1.02]], feet: [[-0.4, -0.54], [0.02, -0.03]], legs: [-1, -1], face: 1, nod: -0.5, mood: 'shut' });
    ski(pen, wood, distinct(wood, [colors[wrap(k, colors.length)], look.pale], 70), 0.04);
  },
  // Soup for everybody
  (pen, hill, wear, other, k) => {
    const { look, red, gold, tint, coal, rut, wood } = hill;
    for (const s of [-1, 1]) pen.line(wood, 0.035, [s * 0.32, 0], [0, -0.8]);
    pen.line(coal, 0.018, [0, -0.78], [0, -0.52]);
    for (const [x, h] of [[-0.12, 0.17], [0, 0.24], [0.12, 0.17]]) pen.limb(x ? red : gold, [[x, 0], [x * 0.7, -h]], [0.06, 0.012]);
    for (const s of [-1, 1]) pen.limb(wood, [[-0.18 * s, 0], [0.18 * s, -0.05]], [0.03, 0.03]);
    pen.form(coal, (c) => {
      c.moveTo(-0.24, -0.52);
      c.bezierCurveTo(-0.3, -0.14, 0.3, -0.14, 0.24, -0.52);
      c.closePath();
    });
    pen.ball(tint(28, 58, 60), 0, -0.52, 0.24, 0.055);
    for (const [x, s] of [[-0.08, 1], [0.08, -1]]) pen.curve(rut, 0.03, [[x, -0.6], [x + s * 0.06, -0.72], [x - s * 0.02, -0.84], [x + s * 0.05, -0.98]]);
    drawPerson(pen, { ...wear, hat: 'scarf' }, { hip: [-0.5, -0.45], neck: [-0.46, -0.78], hands: [[-0.2, -0.66], [-0.16, -0.72]], feet: [[-0.58, 0], [-0.42, 0]], face: 1, mood: 'smile' }, { held: [null, (p) => p.line(wood, 0.024, [-0.03, -0.12], [0.08, 0.24])] });
    drawPerson(pen, { ...other }, { hip: [0.5, -0.4], neck: [0.48, -0.72], hands: [[0.3, -0.62], [0.32, -0.6]], feet: [[0.36, 0], [0.6, 0]], face: -1, mood: 'shut' }, { held: [null, (p) => {
      p.form(look.pale, (c) => c.arc(-0.02, -0.03, 0.09, 0, Math.PI));
      p.curve(rut, 0.018, [[-0.02, -0.07], [0.02, -0.14], [-0.03, -0.2]]);
    }] });
    if (k % 2) pen.at(0.86, 0, 0.5, (p) => drawBird(p, red, coal, gold));
  },
];

// scheme-mode: semantic — bg for the snow, foregrounds for jumpers, barns and firs
export const skiGrandmotherSlopes: PatternGenerator = {
  name: 'ski-grandmother-slopes',
  displayName: 'Ski Grandmother Slopes',
  description:
    'Grandmothers in patterned jumpers race downhill on old wooden skis: one knits as she goes, one carries a cake, one overtakes the elk, one jumps over a barn, a dog has two skis of its own and at the bottom there is soup.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const slopeSize = getParam(options, paramDefs, 'slopeSize');
    const tracks = getParam(options, paramDefs, 'tracks');
    const racers = getParam(options, paramDefs, 'racers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const kit = kitOf(look);
    const { tint } = kit;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.27, 44) * slopeSize;
    const [slideX, slideY, firstRide, firstKnit, lean] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const treeAt = forkPlaces(rand);

    const snow = night ? lerpColor(tint(214, 33, 34), bg, 0.3) : lerpColor(tint(205, 93, 34), pale, single ? 0.2 : 0.4);
    const shade = night ? lerpColor(snow, ink, 0.24) : lerpColor(snow, tint(214, 68, 50), single ? 0.3 : 0.36);
    const rut = night ? lerpColor(snow, pale, 0.36) : lerpColor(snow, tint(216, 55, 52), 0.68);
    const hill: Hill = {
      ...kit,
      snow: night ? lerpColor(snow, pale, 0.72) : lerpColor(snow, pale, 0.5),
      shade,
      rut,
      wood: tint(32, 50, 50),
      grey: lerpColor(pale, ink, 0.16),
    };
    const warm = lerpColor(snow, tint(24, night ? 46 : 82, 60), night ? 0.16 : 0.24);
    const angle = 0.2 + lean * 0.08;
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.024);
    pen.flat(snow, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    ctx.rotate(angle);
    const shows = pictureTest({ width, height }, { unit, angle });

    const PLACE = 1.72;
    const ROW = 1.34;
    const far = Math.hypot(halfX, halfY);
    const offX = (slideX - 0.5) * PLACE;
    const offY = (slideY - 0.5) * ROW + 0.4;
    const [firstRow, lastRow] = [Math.floor((-far - offY) / ROW) - 1, Math.ceil((far - offY) / ROW) + 1];
    /** The line a race goes along */
    const path = (row: number, x: number) => offY + row * ROW + Math.sin(x * 0.86 + row * 1.9) * 0.2;
    const visible = (row: number, margin: number): number[] => {
      const list: number[] = [];
      for (let i = Math.floor((-far - offX) / PLACE) - 1; i * PLACE < far + PLACE; i++) if (shows(offX + (i + wrap(row, 2) * 0.5) * PLACE, offY + row * ROW - 0.5, margin)) list.push(i);
      return list;
    };

    for (let row = firstRow; row <= lastRow; row++) {
      const seen = visible(row, 2.4);
      if (seen.length === 0) continue;
      const shift = offX + wrap(row, 2) * 0.5 * PLACE;
      const [x0, x1] = [Math.floor((shift + (seen[0] - 2) * PLACE) / 0.3) * 0.3, shift + (seen[seen.length - 1] + 2) * PLACE];
      // The crest of the next hill, with evening light and a shaded foot
      const crest = (x: number) => path(row, x) - 0.52 + Math.sin(x * 0.5 + row) * 0.1;
      const line = (by: number, c: Ctx) => {
        for (let x = x0; x <= x1 + 0.3; x += 0.3) c.lineTo(x, crest(x) + by);
      };
      pen.form(shade, (c) => line(0, c), 0);
      const area = (by: number) => (c: Ctx) => {
        line(by, c);
        c.lineTo(x1 + 0.3, offY + (row + 1.3) * ROW);
        c.lineTo(x0, offY + (row + 1.3) * ROW);
        c.closePath();
      };
      pen.form(shade, area(-0.05), 0);
      pen.form(wrap(row, 2) ? warm : snow, area(0), 0);
      // Pairs of tracks swing and cross
      for (let n = 0; n < 4; n++) {
        const [on, swing, phase] = rolls(placeAt(row, 99999, n), 3);
        if (n > 0 && on * 0.9 > tracks) continue;
        const from = n === 0 ? 0 : 0.14 + 0.1 * n;
        for (const side of [-0.045, 0.045]) pen.stroke(rut, 0.034, (c) => {
          for (let x = x0; x <= x1 + 0.15; x += 0.15) c.lineTo(x, path(row, x) + from * 0.9 + side + (n === 0 ? 0 : Math.sin(x * (1.3 + swing) + phase * 6) * (0.14 + swing * 0.16)));
        });
      }
      // Firs with long blue shadows, and farms
      for (const i of seen) {
        const own = rolls(treeAt(row, i), 6);
        const x = shift + (i + 0.5) * PLACE + (own[0] - 0.5) * 0.3;
        const y = path(row, x) - 0.32;
        const h = 0.72 + own[1] * 0.5;
        const stand = (dx: number, size: number) => {
          pen.facet(withAlpha(hill.rut, 0.4), [x + dx - 0.05, y], [x + dx + 0.05, y], [x + dx - size * 0.9, y + size * 0.36], [x + dx - size * 0.86, y + size * 0.2]);
          pen.at(x + dx, y + 0.02, size, (p) => drawFir(p, kit.brown, tint(150, night ? 26 : 30, 40), tint(145, night ? 36 : 42, 40), hill.snow), -angle);
        };
        if (own[2] < 0.14) pen.at(x, y + 0.04, 0.72, (p) => {
          const { red } = kit;
          p.box(red, -0.4, -0.42, 0.8, 0.46);
          for (let j = 1; j < 6; j++) p.line(deep(look, red, 0.3), 0.016, [-0.4 + j * 0.13, -0.4], [-0.4 + j * 0.13, 0]);
          p.poly(red, [[-0.4, -0.42], [0, -0.74], [0.4, -0.42]]);
          p.box(kit.gold, -0.1, -0.24, 0.2, 0.28, 0, 0.02);
          p.limb(hill.snow, [[-0.5, -0.38], [0, -0.8], [0.5, -0.38]], [0.055, 0.07, 0.055]);
        }, -angle);
        else {
          stand(0, h);
          if (own[3] < 0.55) stand(own[4] < 0.5 ? -0.3 : 0.32, h * 0.7);
        }
      }
      for (const i of seen) {
        const own = rolls(placeAt(row, i), 4);
        const k = i * 3 + row * 4;
        const ride = wrap(k + Math.floor(firstRide * RIDES.length), RIDES.length);
        // Soup and the dog are always there
        if (own[0] > racers && ride !== 5 && ride < 9) continue;
        const x = shift + i * PLACE + (own[1] - 0.5) * 0.16;
        const slope = Math.atan((path(row, x + 0.2) - path(row, x - 0.2)) / 0.4);
        const wear = racerOf(hill, wearAt(row, i, 0), snow, i + row * 3 + Math.floor(firstKnit * 8));
        const other = racerOf(hill, wearAt(row, i, 1), snow, i + row * 3 + 3 + Math.floor(firstKnit * 8));
        pen.at(x, path(row, x) + 0.02, 1, (p) => {
          p.disc(withAlpha(hill.rut, 0.45), -0.12, 0.05, 0.56, 0.05);
          RIDES[ride](p, hill, wear, other, k, slope + angle);
        }, ride === 9 ? -angle : slope);
      }
    }
    ctx.restore();
  },
};
