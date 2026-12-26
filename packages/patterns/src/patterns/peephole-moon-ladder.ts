import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'holeSize', label: 'Hole Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'secrets', label: 'Secrets', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'openings', label: 'Openings', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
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

// ── What is behind the page. Each thing is about three units wide and high, and far too near. ─────────

interface Behind {
  stage: Stage;
  /** Colours of this thing: the main one, another one, a third one */
  a: string;
  b: string;
  c: string;
  n: number;
}

interface Secret {
  /** Where the page is open: x, y, radius. The first one shows the best part. */
  holes: readonly (readonly [number, number, number])[];
  hue: number;
  /** Colour of what lies behind the thing */
  sky: number;
  draw: (pen: Pen, own: Behind) => void;
  /** Comes out through the hole, over the page */
  out?: (pen: Pen, own: Behind) => void;
}

const eyeball = (pen: Pen, x: number, y: number, r: number, iris: string, look: Look, gaze: Dot = [0, 0]) => {
  pen.ball(look.pale, x, y, r, r * 0.9);
  pen.disc(iris, x + gaze[0] * r, y + gaze[1] * r, r * 0.6);
  pen.disc(look.ink, x + gaze[0] * r * 1.1, y + gaze[1] * r * 1.1, r * 0.34);
  pen.disc(look.pale, x + gaze[0] * r - r * 0.2, y + gaze[1] * r - r * 0.24, r * 0.13);
};
const smile = (pen: Pen, color: string, x: number, y: number, r: number, w = 0.05) => pen.arc(color, w, x, y, r, 0.35, Math.PI - 0.35);

const SECRETS: readonly Secret[] = [
  { // An eye
    holes: [[0, -0.1, 0.92], [1.35, 0.75, 0.4], [-1.3, 0.9, 0.28]], hue: 150, sky: 48,
    draw: (pen, { stage, a, b, c }) => {
      pen.blob(a, [[-1.7, 0.4], [-1.5, -1.1], [0, -1.7], [1.5, -1.1], [1.7, 0.4], [0.9, 1.7], [-0.9, 1.7]]);
      for (const [x, y] of [[-1.3, 0.9], [1.3, 0.7], [1.5, 0.94], [-1.0, 1.1], [1.15, 1.05], [-1.42, 0.66]]) pen.disc(b, x, y, 0.12);
      eyeball(pen, 0, -0.06, 0.72, c, stage.look, [-0.12, 0.06]);
      pen.form(a, (p) => {
        p.moveTo(-0.95, -0.3);
        p.quadraticCurveTo(0, -0.62, 0.95, -0.3);
        p.quadraticCurveTo(0.6, -1.1, 0, -1.1);
        p.quadraticCurveTo(-0.6, -1.1, -0.95, -0.3);
      });
      for (const s of [-0.6, -0.2, 0.2, 0.6]) pen.line(stage.look.ink, 0.06, [s, -0.46 + Math.abs(s) * 0.16], [s * 1.25, -0.72 + Math.abs(s) * 0.2]);
    },
  },
  { // A bit of a whale
    holes: [[-1.05, 0.1, 0.76], [1.3, -0.72, 0.55], [0.35, 0.5, 0.42], [-0.72, -1.1, 0.3]], hue: 212, sky: 190,
    draw: (pen, { stage, a, b }) => {
      const { look } = stage;
      const body: Dot[] = [[-1.9, 0.2], [-1.6, -0.62], [-0.7, -0.74], [0.3, -0.3], [0.95, -0.35], [1.2, -0.7], [1.4, -0.6], [1.35, 0.1], [0.7, 0.75], [-0.4, 1.05], [-1.5, 0.9]];
      for (const s of [-1, 1]) pen.blob(a, [[1.25, -0.6], [1.25 + s * 0.3, -1.05], [1.25 + s * 0.72, -1.16], [1.25 + s * 0.6, -0.72]]);
      pen.blob(a, body);
      pen.clip((c) => traceSmooth(c, body), () => {
        pen.blob(light(look, a, 0.72), [[-2, 0.45], [-1.2, 0.5], [0, 0.55], [0.9, 0.3], [0.8, 1.2], [-1.6, 1.3]], 0);
        for (let i = 0; i < 7; i++) pen.curve(deep(look, a, 0.2), 0.035, [[-1.9, 0.56 + i * 0.1], [-0.6, 0.66 + i * 0.09], [0.8, 0.44 + i * 0.13]]);
      });
      pen.disc(look.ink, -0.92, 0.12, 0.1, 0.12);
      pen.disc(look.pale, -0.95, 0.08, 0.035);
      pen.arc(deep(look, a, 0.5), 0.05, -1.35, 0.1, 0.32, 0.3, 1.9);
      pen.blob(deep(look, a, 0.2), [[-0.2, 0.6], [0.2, 0.55], [0.62, 0.86], [0.3, 0.95]]);
      for (const s of [-1, 1]) pen.curve(b, 0.1, [[-0.72, -0.74], [-0.72 + s * 0.06, -1.1], [-0.72 + s * 0.22, -1.3], [-0.72 + s * 0.4, -1.14]]);
    },
  },
  { // A cat tail, and the rest of the cat
    holes: [[-0.6, -0.55, 0.78], [1.15, 0.35, 0.5], [-0.62, 1.15, 0.38]], hue: 26, sky: 330,
    draw: (pen, { stage, a, b }) => {
      const { look } = stage;
      pen.blob(a, [[-1.3, 1.6], [-1.1, 0.4], [-0.5, 0.1], [0.3, 0.3], [0.7, 1.0], [0.7, 1.6]]);
      pen.limb(a, [[0.5, 1.3], [1.25, 1.1], [1.4, 0.3], [1.02, -0.1], [1.2, -0.5]], [0.2, 0.2, 0.19, 0.17, 0.1]);
      for (const [x, y, t] of [[1.38, 0.72, 0.2], [1.38, 0.4, -0.2], [1.2, 0.08, -0.8]]) pen.limb(b, [[x - 0.14, y + t * 0.1], [x + 0.14, y - t * 0.1]], [0.05, 0.05], 0);
      for (const s of [-1, 1]) {
        pen.poly(a, [[-0.55 + s * 0.68, -0.8], [-0.55 + s * 0.62, -1.62], [-0.55 + s * 0.12, -1.1]]);
        pen.poly(light(look, a, 0.6), [[-0.55 + s * 0.55, -0.98], [-0.55 + s * 0.55, -1.36], [-0.55 + s * 0.3, -1.1]], 0);
      }
      pen.ball(a, -0.55, -0.5, 0.78, 0.66);
      for (const x of [-0.2, 0, 0.2]) pen.limb(b, [[-0.55 + x, -1.12], [-0.55 + x * 0.8, -0.86]], [0.05, 0.02], 0);
      for (const s of [-1, 1]) {
        pen.ball(stage.tint(80, 78, 60), -0.55 + s * 0.32, -0.56, 0.17, 0.2);
        pen.disc(look.ink, -0.52 + s * 0.32, -0.56, 0.055, 0.16);
        for (const k of [0, 1]) pen.line(look.pale, 0.03, [-0.55 + s * 0.3, -0.22 + k * 0.1], [-0.55 + s * 0.86, -0.3 + k * 0.22]);
        smile(pen, look.ink, -0.55 + s * 0.11, -0.28, 0.12, 0.045);
      }
      pen.blob(stage.tint(350, 62), [[-0.64, -0.36], [-0.46, -0.36], [-0.55, -0.25]], 0.02);
      const wool = distinct(a, [stage.blue, stage.gold, look.pale], 90);
      pen.ball(wool, -0.68, 1.2, 0.3);
      for (const t of [0.2, 0.9, 2.3]) pen.at(-0.68, 1.2, 1, (p) => p.arc(deep(look, wool, 0.3), 0.03, 0, 0.3, 0.34, -2.2, -0.94), t);
      pen.limb(a, [[-0.1, 0.7], [-0.3, 1.02]], [0.17, 0.15]);
      for (const k of [-0.06, 0.03]) pen.line(deep(look, a, 0.5), 0.025, [-0.38 + k, 1.06 - k], [-0.42 + k, 1.0 - k]);
    },
  },
  { // A hand with a cookie
    holes: [[0.1, -0.5, 0.8], [0.7, 0.85, 0.44], [-1.15, 0.6, 0.27]], hue: 8, sky: 200,
    draw: (pen, { stage, a, b, n }) => {
      const { look } = stage;
      const skin = pick(look.skins, wrap(n, 5) / 5);
      const dough = stage.tint(34, 58, 50);
      pen.limb(a, [[1.7, 2.0], [0.85, 0.95]], [0.5, 0.42]);
      pen.limb(b, [[1.06, 0.72], [0.62, 1.22]], [0.1, 0.1]);
      pen.blob(skin, [[0.5, 1.0], [0.2, 0.6], [0.2, 0.0], [0.6, -0.1], [0.95, 0.3], [1.0, 0.7]]);
      pen.limb(skin, [[0.75, 0.1], [0.78, -0.4], [0.5, -0.7]], [0.16, 0.14, 0.12]);
      pen.ball(dough, 0, -0.52, 0.62);
      for (const [x, y] of [[-0.28, -0.7], [0.1, -0.86], [0.16, -0.36], [-0.2, -0.3], [0.38, -0.66], [-0.02, -0.58]]) pen.blob(stage.tint(20, 24, 40), [[x - 0.09, y], [x, y - 0.08], [x + 0.09, y + 0.01], [x, y + 0.08]], 0);
      // One bite is gone
      for (const [x, y] of [[-0.62, -0.72], [-0.6, -0.5], [-0.5, -0.92]]) pen.disc(ground(stage, 200, 78, 34), x, y, 0.16);
      for (const [k, y] of [-0.24, -0.0, 0.22].entries()) pen.limb(skin, [[0.5, y + 0.2], [0.2, y + 0.1], [-0.08 + k * 0.08, y + 0.02]], [0.15, 0.14, 0.12]);
      for (const [x, y] of [[-1.2, 0.5], [-1.05, 0.7], [-1.28, 0.74]]) pen.disc(dough, x, y, 0.05);
    },
    out: (pen, { stage }) => {
      for (const [x, y, r] of [[-0.86, 0.1, 0.05], [-1.02, 0.26, 0.035], [-0.72, 0.34, 0.03]]) pen.disc(stage.tint(34, 58, 50), x, y, r);
    },
  },
  { // A moon that is far too near, with a ladder
    holes: [[-0.1, -0.35, 0.94], [0.62, 1.12, 0.46], [1.3, -0.9, 0.3], [-1.2, 0.62, 0.3]], hue: 46, sky: 230,
    draw: (pen, { stage, a, n }) => {
      const { look } = stage;
      pen.ball(a, -0.2, -0.4, 1.5);
      for (const [x, y, r] of [[-1.2, 0.4, 0.24], [0.5, -1.2, 0.2], [0.9, -0.6, 0.15], [-0.9, -1.2, 0.17], [0.62, 0.3, 0.13]]) {
        pen.disc(deep(look, a, 0.16), x, y, r);
        pen.arc(deep(look, a, 0.35), 0.035, x, y, r, Math.PI, Math.PI * 1.7);
      }
      for (const s of [-1, 1]) pen.arc(look.ink, 0.07, -0.2 + s * 0.38, -0.5, 0.15, 0.2, Math.PI - 0.2);
      smile(pen, look.ink, -0.2, -0.34, 0.34, 0.065);
      for (const s of [-1, 1]) pen.disc(stage.tint(8, 66, 60), -0.2 + s * 0.62, -0.26, 0.14, 0.1);
      const wood = stage.tint(26, 42, 46);
      for (let i = 0; i < 7; i++) pen.line(wood, 0.07, [0.36 - i * 0.02 + 0.03, 1.8 - i * 0.26], [0.9 - i * 0.02 - 0.03, 1.8 - i * 0.26]);
      for (const x of [0.34, 0.92]) pen.line(wood, 0.085, [x, 2], [x - 0.13, 0.16]);
      person(pen, { ...stage.wearAt(n), child: true, hat: 'bobble', legs: 'trousers' }, 0.6, 1.5, 0.74, { hip: [0, -0.34], neck: [0, -0.6], hands: [[-0.2, -0.86], [0.2, -0.72]], feet: [[-0.1, 0.0], [0.1, -0.12]], face: 0, mood: 'laugh' });
      star(pen, look.pale, 1.3, -0.92, 0.17);
    },
  },
  { // An octopus feels its way
    holes: [[-0.4, -0.55, 0.8], [1.1, 0.5, 0.48], [-1.1, 1.0, 0.36], [0.3, 1.12, 0.27]], hue: 285, sky: 170,
    draw: (pen, { stage, a, b }) => {
      const { look } = stage;
      const arms: Dot[][] = [[[0, 0], [0.9, 0.2], [1.36, 0.6], [1.1, 1.0], [0.86, 0.74]], [[-0.7, 0.1], [-1.3, 0.6], [-1.3, 1.2], [-0.86, 1.24], [-0.9, 0.9]], [[-0.3, 0.2], [0.1, 0.8], [0.5, 1.2], [0.3, 1.6]]];
      for (const points of arms) {
        pen.limb(a, points, points.map((_, i) => 0.25 - i * 0.04));
        const band = bandOf(points, points.map((_, i) => 0.25 - i * 0.04));
        for (let i = 1; i < 11; i++) pen.disc(b, ...band.at(i / 11, 0.45), 0.075 - i * 0.004);
      }
      pen.blob(a, [[-1.15, -0.3], [-1.2, -1.1], [-0.4, -1.6], [0.4, -1.1], [0.35, -0.3], [0.1, 0.24], [-0.9, 0.24]]);
      for (const s of [-1, 1]) eyeball(pen, -0.4 + s * 0.3, -0.5, 0.2, stage.gold, look, [0.2, 0.1]);
      smile(pen, look.ink, -0.4, -0.22, 0.17);
      for (const [x, y] of [[-0.8, -1.1], [-0.5, -1.3], [0, -1.15]]) pen.disc(b, x, y, 0.1);
    },
    out: (pen, { a, b }) => {
      // One arm has found the edge
      pen.limb(a, [[1.05, 0.28], [1.34, 0.02], [1.62, 0.0], [1.7, 0.2], [1.56, 0.28]], [0.13, 0.13, 0.11, 0.09, 0.05]);
      for (const [x, y] of [[1.26, 0.13], [1.42, 0.07], [1.56, 0.08]]) pen.disc(b, x, y, 0.045);
    },
  },
  { // A giraffe goes by
    holes: [[-0.35, -0.72, 0.74], [0.56, 0.42, 0.5], [0.95, 1.3, 0.34], [-1.3, 0.3, 0.26]], hue: 40, sky: 140,
    draw: (pen, { stage, a, b }) => {
      const { look } = stage;
      const neck: Dot[] = [[-0.1, -0.7], [0.35, 0.1], [0.7, 0.9], [1.1, 1.9]];
      pen.limb(a, neck, [0.26, 0.3, 0.38, 0.5]);
      const band = bandOf(neck, [0.26, 0.3, 0.38, 0.5]);
      for (let i = 1; i < 10; i++) for (const v of [-0.5, 0.5]) {
        const t = (i + (v > 0 ? 0.5 : 0)) / 11;
        pen.poly(b, [band.at(t - 0.035, v - 0.3), band.at(t + 0.01, v - 0.38), band.at(t + 0.04, v), band.at(t + 0.025, v + 0.33), band.at(t - 0.03, v + 0.28)], 0);
      }
      for (const [x, tilt] of [[-0.22, -0.1], [0.08, 0.14]]) {
        pen.limb(a, [[x, -1.1], [x + tilt, -1.44]], [0.06, 0.05]);
        pen.ball(b, x + tilt, -1.48, 0.085);
      }
      pen.blob(a, [[0.2, -1.1], [0.62, -1.24], [0.66, -1.0], [0.26, -0.86]]);
      pen.blob(a, [[0.22, -1.05], [-0.2, -1.2], [-0.55, -0.92], [-1.1, -0.62], [-1.12, -0.36], [-0.8, -0.3], [-0.1, -0.45], [0.26, -0.7]]);
      pen.blob(light(look, a, 0.6), [[-0.76, -0.76], [-1.1, -0.62], [-1.12, -0.36], [-0.8, -0.3], [-0.62, -0.42]], 0);
      pen.disc(look.ink, -0.96, -0.56, 0.04);
      pen.arc(look.ink, 0.055, -0.3, -0.84, 0.11, 0.1, Math.PI - 0.1);
      pen.curve(look.ink, 0.045, [[-1.06, -0.4], [-0.8, -0.4], [-0.62, -0.5]]);
      pen.curve(stage.green, 0.04, [[-1.1, -0.38], [-1.3, 0.1], [-1.28, 0.5]]);
      for (const [x, y, t] of [[-1.24, 0.12, 0.5], [-1.34, 0.32, 2.4], [-1.22, 0.44, 0.6]]) pen.ball(stage.green, x, y, 0.13, 0.06, t);
    },
  },
  { // A rocket, with a guest
    holes: [[0, -0.2, 0.62], [0, 1.15, 0.46], [-0.05, -1.5, 0.3], [1.15, 0.6, 0.27]], hue: 6, sky: 235,
    draw: (pen, { stage, a, b, n }) => {
      const { look } = stage;
      for (const s of [-1, 1]) pen.blob(a, [[s * 0.5, 0.2], [s * 1.2, 0.8], [s * 1.2, 1.3], [s * 0.4, 0.8]]);
      for (const [w, h, color] of [[0.36, 0.9, a], [0.24, 0.66, stage.gold], [0.12, 0.42, look.pale]] as const) pen.blob(color, [[-w, 0.8], [w, 0.8], [w * 0.7, 0.8 + h * 0.6], [0, 0.8 + h], [-w * 0.7, 0.8 + h * 0.6]]);
      pen.blob(look.pale, [[-0.62, 0.9], [-0.72, -0.2], [-0.4, -1.1], [0, -1.6], [0.4, -1.1], [0.72, -0.2], [0.62, 0.9]]);
      pen.blob(a, [[-0.4, -1.06], [0, -1.62], [0.4, -1.06], [0, -0.98]]);
      pen.ball(b, 0, -0.2, 0.48);
      pen.ball(ground(stage, 200, 82, 60), 0, -0.2, 0.37);
      pen.clip((c) => c.arc(0, -0.2, 0.37, 0, TAU), () => pen.at(0, -0.12, 0.23, (p) => drawHead(p, { ...stage.wearAt(n), hat: 'none' }, 0, 'laugh'), 0, false, 0.13));
      pen.flat(b, -0.66, 0.56, 1.32, 0.14);
      star(pen, look.pale, 1.14, 0.6, 0.15);
    },
  },
  { // A snail moves house
    holes: [[0.45, 0.0, 0.84], [-1.05, -0.35, 0.44], [-0.75, 0.95, 0.32]], hue: 330, sky: 95,
    draw: (pen, { stage, a, b, c }) => {
      const { look } = stage;
      const skin = stage.tint(40, 76, 40);
      pen.blob(skin, [[-1.4, 0.4], [-1.2, -0.02], [-0.8, 0.1], [-0.6, 0.6], [1.0, 0.7], [1.7, 1.06], [0, 1.16], [-1.0, 1.04]]);
      for (const x of [-1.2, -0.92]) {
        pen.limb(skin, [[x, 0.1], [x - 0.06, -0.5]], [0.07, 0.05]);
        pen.ball(look.pale, x - 0.06, -0.52, 0.14);
        pen.disc(look.ink, x - 0.1, -0.52, 0.065);
      }
      smile(pen, look.ink, -1.1, 0.24, 0.14);
      pen.ball(a, 0.42, 0, 0.9);
      pen.stroke(b, 0.15, (p) => {
        for (let i = 0; i <= 44; i++) p.lineTo(...polar(0.78 - i * 0.0168, i * 0.33, 0.42, 0));
      });
      for (let i = 0; i < 12; i++) pen.disc(c, ...polar(0.62 - i * 0.03, i * 0.62 + 0.3, 0.42, 0), 0.05);
    },
  },
  { // An elephant with a flower
    holes: [[0.35, -0.5, 0.82], [-1.15, 0.72, 0.46], [-0.72, -1.15, 0.28], [0.7, 1.05, 0.3]], hue: 215, sky: 20,
    draw: (pen, { stage, a, b }) => {
      const { look } = stage;
      const hide = look.single ? a : lerpColor(stage.tint(215, 64, 20), look.ink, 0.04);
      pen.blob(hide, [[0, 0.4], [0.2, -0.2], [1.6, -0.4], [2, 1.8], [0.2, 1.8]]);
      pen.limb(hide, [[-0.1, -0.4], [-0.6, 0.3], [-0.72, 1.0], [-1.1, 1.26], [-1.36, 0.96]], [0.4, 0.27, 0.2, 0.16, 0.13]);
      pen.blob(hide, [[-0.55, -0.6], [-0.2, -1.3], [0.6, -1.4], [1.1, -0.8], [0.8, 0.0], [0.1, 0.2], [-0.4, 0.0]]);
      pen.blob(deep(look, hide, 0.12), [[0.4, -1.0], [1.1, -1.36], [1.7, -0.8], [1.5, 0.1], [0.9, 0.4], [0.5, -0.1]]);
      pen.blob(look.single ? light(look, hide, 0.4) : stage.tint(350, 74, 40), [[0.62, -0.86], [1.08, -1.08], [1.46, -0.7], [1.32, -0.04], [0.92, 0.16], [0.68, -0.2]], 0);
      pen.disc(look.ink, -0.02, -0.62, 0.08, 0.1);
      pen.disc(look.pale, -0.05, -0.66, 0.028);
      pen.limb(look.pale, [[-0.24, -0.02], [-0.36, 0.32], [-0.76, 0.36]], [0.09, 0.07, 0.02]);
      for (let i = 0; i < 5; i++) pen.line(deep(look, hide, 0.25), 0.03, [-0.76 + i * 0.03, 0.2 + i * 0.17], [-0.42 - i * 0.02, 0.24 + i * 0.17]);
      for (let i = 0; i < 6; i++) pen.ball(b, ...polar(0.17, i * 1.05, -1.3, 0.62), 0.11);
      pen.disc(stage.gold, -1.3, 0.62, 0.1);
      pen.line(stage.green, 0.05, [-1.34, 1.0], [-1.31, 0.78]);
    },
  },
  { // A parrot looks back
    holes: [[-0.25, -0.5, 0.8], [0.62, 0.72, 0.44], [-0.95, 0.9, 0.3]], hue: 135, sky: 40,
    draw: (pen, { stage, a, b, c }) => {
      const { look } = stage;
      pen.limb(b, [[0.6, 0.8], [1.2, 1.9]], [0.22, 0.12]);
      pen.blob(a, [[-0.7, 0.1], [-0.2, -0.3], [0.6, -0.1], [0.95, 0.7], [0.6, 1.4], [-0.4, 1.3], [-0.8, 0.7]]);
      for (const [k, color] of [b, c, a].entries()) pen.blob(color, [[0.05 + k * 0.12, 0.1 + k * 0.2], [0.9, 0.36 + k * 0.2], [1.2 - k * 0.1, 1.3 + k * 0.1], [0.4 + k * 0.05, 0.8 + k * 0.16]]);
      for (const [x, y] of [[-0.3, -1.4], [-0.05, -1.5], [0.2, -1.42]]) pen.limb(c, [[-0.05, -1.0], [x, y]], [0.12, 0.05]);
      pen.ball(a, -0.15, -0.55, 0.66, 0.62);
      pen.ball(look.pale, -0.3, -0.56, 0.32, 0.28);
      eyeball(pen, -0.3, -0.6, 0.17, stage.gold, look, [-0.1, 0]);
      pen.blob(stage.coal, [[-0.68, -0.72], [-1.1, -0.6], [-1.2, -0.2], [-1.02, 0.04], [-0.94, -0.24], [-0.62, -0.26]]);
      for (const x of [-0.5, -0.2]) pen.limb(stage.gold, [[x, 1.2], [x, 1.45]], [0.06, 0.06]);
      pen.box(stage.brown, -1.7, 1.42, 3.2, 0.16, 0.05);
      pen.curve(stage.green, 0.05, [[-0.6, 1.44], [-0.9, 1.1], [-1.0, 0.7]]);
      for (const [x, y, t] of [[-0.8, 1.0, 0.8], [-1.06, 0.84, 2.3]]) pen.ball(stage.green, x, y, 0.17, 0.08, t);
    },
  },
  { // Tea for one mouse
    holes: [[0.45, -0.3, 0.8], [-0.95, 0.75, 0.52], [-0.62, -0.95, 0.27]], hue: 6, sky: 195,
    draw: (pen, { stage, a, b, c }) => {
      const { look } = stage;
      pen.arc(a, 0.2, 1.24, -0.2, 0.42, -1.5, 1.6);
      pen.limb(a, [[-0.1, 0.0], [-0.5, -0.3], [-0.82, -0.66]], [0.26, 0.17, 0.11]);
      pen.blob(a, [[-0.3, 0.1], [-0.2, -0.6], [0.5, -0.88], [1.2, -0.6], [1.3, 0.1], [0.9, 0.6], [0.1, 0.6]]);
      for (let i = 0; i < 6; i++) pen.disc(i % 2 ? b : look.pale, -0.05 + i * 0.22, -0.12 + Math.sin(i) * 0.05, 0.1);
      pen.box(a, 0.05, -0.92, 0.9, 0.16, 0.08);
      pen.ball(c, 0.5, -1.04, 0.13);
      pen.curve(stage.tint(26, 52, 50), 0.075, [[-0.84, -0.7], [-0.98, -0.2], [-0.98, 0.4]]);
      pen.blob(look.pale, [[-1.5, 0.4], [-0.4, 0.4], [-0.56, 1.0], [-0.76, 1.16], [-1.16, 1.16], [-1.36, 1.0]]);
      pen.ball(stage.tint(26, 52, 50), -0.95, 0.42, 0.5, 0.11);
      pen.at(-1.26, 0.42, 0.3, (p) => {
        const fur = lerpColor(look.ink, look.pale, 0.62);
        for (const s of [-1, 1]) p.ball(fur, s * 0.45, -0.95, 0.34);
        p.ball(fur, 0, -0.42, 0.56, 0.52);
        for (const s of [-1, 1]) p.disc(look.ink, s * 0.2, -0.5, 0.075);
        p.disc(stage.tint(350, 62), 0, -0.3, 0.09, 0.07);
      });
      pen.disc(b, -0.95, 0.8, 0.12);
    },
    out: (pen, { stage }) => pen.curve(lerpColor(stage.look.pale, stage.look.ink, 0.2), 0.05, [[-0.66, -1.12], [-0.56, -1.34], [-0.7, -1.5], [-0.58, -1.7]]),
  },
  { // A crocodile brushes its teeth
    holes: [[-0.55, 0.15, 0.82], [0.85, -0.62, 0.52], [1.2, 0.75, 0.3], [-1.55, -0.75, 0.26]], hue: 120, sky: 350,
    draw: (pen, { stage, a, b, c }) => {
      const { look } = stage;
      const gum = stage.tint(352, 62, 52);
      pen.blob(a, [[0.6, 0.2], [1.4, -0.6], [2.2, 0], [2.2, 1.4], [0.6, 1.2]]);
      pen.blob(gum, [[-1.8, 0.0], [0.6, -0.2], [0.9, 0.5], [-1.7, 0.66]]);
      pen.blob(a, [[-1.9, 0.5], [0.4, 0.46], [1.2, 0.3], [1.4, 0.9], [0.2, 1.1], [-1.8, 0.86]]);
      pen.blob(a, [[-1.95, -0.1], [-1.8, -0.5], [-0.6, -0.36], [0.4, -0.7], [1.2, -0.7], [1.4, 0.1], [0.4, 0.06], [-1.8, 0.14]]);
      for (let i = 0; i < 9; i++) {
        pen.poly(look.pale, [[-1.7 + i * 0.25, 0.1], [-1.48 + i * 0.25, 0.1], [-1.59 + i * 0.25, 0.36]]);
        pen.poly(look.pale, [[-1.6 + i * 0.25, 0.52], [-1.38 + i * 0.25, 0.52], [-1.49 + i * 0.25, 0.28]]);
      }
      pen.ball(a, 0.8, -0.72, 0.36, 0.34);
      eyeball(pen, 0.8, -0.74, 0.22, stage.gold, look, [-0.24, 0.05]);
      pen.disc(look.ink, -1.68, -0.36, 0.06, 0.04);
      for (const [x, y] of [[-0.9, -0.24], [-0.4, -0.26], [0.1, -0.4], [1.2, 0.7], [1.0, 0.86], [1.4, 0.9]]) pen.disc(deep(look, a, 0.22), x, y, 0.08);
      pen.line(deep(look, b, 0.6), 0.19, [-0.8, 0.28], [-0.2, 1.7]);
      pen.line(b, 0.14, [-0.8, 0.28], [-0.2, 1.7]);
      pen.at(-0.8, 0.3, 1, (p) => {
        p.box(b, -0.36, 0.0, 0.62, 0.13, 0.05);
        for (let i = 0; i < 6; i++) p.flat(look.pale, -0.33 + i * 0.1, -0.17, 0.07, 0.18);
      }, 0.0);
      for (const [x, y, r] of [[-1.2, 0.34, 0.12], [-1.02, 0.2, 0.1], [-0.4, 0.22, 0.11], [-0.36, 0.44, 0.08]]) pen.ball(look.pale, x, y, r, undefined, 0, 0.018);
      pen.disc(c, -1.55, -0.76, 0.08);
      pen.at(-1.55, -0.52, 0.42, (p) => drawBird(p, c, look.pale, stage.gold));
    },
  },
  { // A fox asleep in its own tail
    holes: [[-0.55, 0.0, 0.8], [0.72, 0.78, 0.5], [0.1, -1.08, 0.32]], hue: 14, sky: 170,
    draw: (pen, { stage, a, c }) => {
      const { look } = stage;
      pen.blob(a, [[-1.2, 0.2], [-0.9, -0.8], [0.1, -1.24], [1.1, -0.8], [1.5, 0.2], [1.0, 1.0], [-0.6, 1.1]]);
      for (const s of [-1, 1]) {
        pen.poly(a, [[-0.62 + s * 0.56, -0.3], [-0.6 + s * 0.6, -0.92], [-0.6 + s * 0.1, -0.52]]);
        pen.poly(stage.coal, [[-0.6 + s * 0.53, -0.62], [-0.6 + s * 0.6, -0.92], [-0.6 + s * 0.32, -0.7]], 0);
      }
      pen.blob(a, [[-1.32, -0.3], [-0.6, -0.58], [0.1, -0.3], [-0.2, 0.24], [-0.6, 0.6], [-1.0, 0.24]]);
      for (const s of [-1, 1]) {
        pen.blob(look.pale, [[-0.6 + s * 0.68, -0.22], [-0.6 + s * 0.3, -0.06], [-0.6 + s * 0.06, 0.46], [-0.6 + s * 0.4, 0.2]], 0);
        pen.arc(look.ink, 0.06, -0.6 + s * 0.28, -0.14, 0.12, 0.2, Math.PI - 0.2);
      }
      pen.ball(look.ink, -0.6, 0.54, 0.1, 0.075);
      const tail: Dot[] = [[1.3, 0.1], [1.3, 0.8], [0.6, 1.1], [-0.3, 0.9]];
      pen.limb(a, tail, [0.26, 0.38, 0.38, 0.1]);
      pen.blob(look.pale, [[0.62, 0.74], [0.76, 1.1], [0.56, 1.46], [0, 1.24], [-0.4, 0.94], [0.1, 0.76]]);
      pen.disc(c, 0.1, -1.1, 0.07);
      pen.at(0.1, -1.02, 0.4, (p) => drawBird(p, c, look.pale, stage.gold));
    },
  },
  { // A frog under a mushroom keeps dry
    holes: [[-0.15, -0.62, 0.78], [0.1, 0.72, 0.56], [-1.25, 0.35, 0.28], [1.25, 0.3, 0.32]], hue: 6, sky: 210,
    draw: (pen, { stage, a }) => {
      const { look } = stage;
      pen.blob(lerpColor(look.pale, stage.gold, 0.2), [[-0.32, 1.7], [-0.24, -0.2], [0.24, -0.2], [0.34, 1.7]]);
      pen.form(a, (c) => {
        c.moveTo(-1.5, -0.16);
        c.bezierCurveTo(-1.4, -1.9, 1.3, -1.9, 1.4, -0.16);
        c.quadraticCurveTo(0, 0.2, -1.5, -0.16);
      });
      for (const [x, y, r] of [[-0.75, -0.7, 0.24], [0.1, -1.0, 0.28], [0.82, -0.6, 0.2], [-0.05, -0.36, 0.17], [-1.1, -0.3, 0.12]]) pen.disc(look.pale, x, y, r, r * 0.86);
      pen.at(0.12, 1.24, 1.05, (p) => drawFrog(p, stage, light(look, stage.green, 0.2), stage.tint(56, 82, 60)));
      for (const [x, y] of [[-1.3, 0.2], [-1.15, 0.5], [1.2, 0.16], [1.36, 0.42], [1.14, 0.46]]) pen.blob(stage.blue, [[x, y - 0.14], [x + 0.06, y + 0.02], [x, y + 0.08], [x - 0.06, y + 0.02]], 0);
    },
  },
];

function star(pen: Pen, color: string, x: number, y: number, r: number) {
  pen.poly(color, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? r * 0.48 : r, -Math.PI / 2 + (i * Math.PI) / 5, x, y)), 0.02);
}

// ── The page ─────────

/** Fingers that hold on to the edge from behind */
function fingers(pen: Pen, skin: string, r: number, turn: number) {
  for (let i = 0; i < 4; i++) {
    const a = turn + (i - 1.5) * (0.15 / r);
    pen.limb(skin, [polar(r - 0.09, a), polar(r + 0.12, a)], [0.055, 0.055], 0.022);
    pen.disc(light(pen.look, skin, 0.4), ...polar(r + 0.12, a), 0.027);
  }
}

/** The page is mended here, with a plaster */
function plaster(pen: Pen, stage: Stage, paper: string, r: number, n: number) {
  const { look } = stage;
  const color = look.single ? look.pale : stage.tint(26, 74, 48);
  const patch = light(look, paper, 0.16);
  pen.poly(patch, Array.from({ length: 11 }, (_, i) => polar(r * (1.02 + ((i * 7) % 3) * 0.09), (i / 11) * TAU)), 0.02);
  for (let i = 0; i < 12; i++) pen.line(light(look, paper, 0.5), 0.022, polar(r * 0.98, (i / 12) * TAU), polar(r * 1.24, (i / 12) * TAU + 0.06));
  pen.at(0, 0, r, (p) => {
    p.box(color, -1.25, -0.36, 2.5, 0.72, 0.36);
    p.flat(light(look, color, 0.45), -0.42, -0.36, 0.84, 0.72);
    for (let i = 0; i < 9; i++) p.disc(deep(look, color, 0.3), -0.24 + (i % 3) * 0.24, -0.2 + Math.floor(i / 3) * 0.2, 0.04);
    for (const s of [-1, 1]) for (let i = 0; i < 4; i++) p.disc(deep(look, color, 0.3), s * (0.62 + Math.floor(i / 2) * 0.24), i % 2 ? 0.13 : -0.13, 0.035);
  }, n % 2 ? 0.5 : -0.6);
}

// scheme-mode: semantic — a dark page from bg and the darkest colour, foregrounds for what is behind it
export const peepholeMoonLadder: PatternGenerator = {
  name: 'peephole-moon-ladder',
  displayName: 'Peephole Moon Ladder',
  description:
    'A calm dark page with round holes, and behind it is something: an eye, a bit of a whale, the tail of a cat, a hand with a cookie, a crocodile with a toothbrush, a moon that is far too near, and one hole that is mended with a plaster.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const holeSize = getParam(options, paramDefs, 'holeSize');
    const secrets = getParam(options, paramDefs, 'secrets');
    const openings = getParam(options, paramDefs, 'openings');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.136, 25);
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const stage = stageFor(ctx, options, colors, unit, 0.034);
    const { pen, halfX, halfY, look, tint, own: rollAt } = stage;
    const { ink, pale, single } = look;

    const PLACE = 4.35;
    const ROW = 3.35;
    const [offX, offY] = [(slideX - 0.5) * PLACE, (slideY - 0.5) * ROW];
    const paper = single ? lerpColor(ink, pale, 0.13) : lerpColor(tint(pick([222, 285, 160, 14], hue), 21, 34), ink, 0.25);
    const cut = lerpColor(paper, pale, 0.66);
    pen.flat(paper, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const order = orderOf(SECRETS.length, first);

    /** Rim and shadow of the holes, on top of what they show */
    const edge = (p: Pen, holes: readonly (readonly [number, number, number])[], rim = 1) => {
      for (const [x, y, r] of holes) {
        p.form(withAlpha(ink, 0.4), (c) => {
          c.arc(x, y, r, 0, TAU);
          c.moveTo(x + r * 0.985 + 0.05, y + 0.09);
          c.arc(x + 0.05, y + 0.09, r * 0.985, 0, TAU, true);
        }, 0);
        p.stroke(cut, 0.055 * rim, (c) => c.arc(x, y, r + 0.02, 0, TAU));
        p.arc(lerpColor(paper, pale, 0.86), 0.035 * rim, x, y, r + 0.05 * rim, 0.3, 1.9);
      }
    };

    const taken: [number, number, number][] = [];
    for (const row of placesIn(halfY, offY, ROW, 2)) for (const i of placesIn(halfX, offX + wrap(row, 2) * PLACE * 0.5, PLACE, 2.4)) {
      const own = rollAt(7, row, i);
      const [x, y] = [offX + (i + wrap(row, 2) * 0.5) * PLACE + (own[0] - 0.5) * 0.5, offY + row * ROW + (own[1] - 0.5) * 0.36];
      const secret = SECRETS[order[wrap(i + row * 4, SECRETS.length)]];
      const mirror = own[2] < 0.5;
      const flip = mirror ? -1 : 1;
      const open = secret.holes.map(([hx, hy, r]) => [hx, hy, r * holeSize * (r > 0.5 ? 1.05 : 1)] as const);
      for (const [hx, hy, r] of open) taken.push([x + hx * flip, y + hy, r]);
      if (wrap(i * 3 + row * 5, 13) === 4) {
        // One hole is closed again
        const [hx, hy, r] = open[0];
        pen.at(x + hx * flip, y + hy, 1, (p) => plaster(p, stage, paper, r * 0.74, i + row));
        continue;
      }
      const shows = own[3] < secrets || wrap(i + row, 2) === 0;
      const sky = single ? pick([0.86, 0.62, 0.74], own[4]) : 0;
      const back = single ? lerpColor(ink, pale, sky) : tint(secret.sky, 78, 58);
      const a = single ? lerpColor(ink, pale, sky > 0.8 ? 0.5 : 0.95) : distinct(back, [tint(secret.hue, 54, 66), tint(wrap(secret.hue + 60, 360), 40, 60), ink], 70);
      const b = distinct(a, [stage.gold, pale, stage.at(i + row), ink], 85);
      const behind: Behind = { stage, a, b, c: distinct(a, [stage.at(i + 2), stage.red, stage.blue, pale, ink].filter((color) => color !== b), 85), n: i * 5 + row * 3 };
      pen.at(x, y, 1, (p) => {
        p.clip((c) => {
          for (const [hx, hy, r] of open) {
            c.moveTo(hx + r, hy);
            c.arc(hx, hy, r, 0, TAU);
          }
        }, () => {
          p.flat(back, -2.6, -2.4, 5.2, 4.8);
          if (shows) secret.draw(p, behind);
          else {
            // Nobody is there, only the night
            p.flat(single ? lerpColor(ink, pale, 0.3) : tint(228, 36, 60), -2.6, -2.4, 5.2, 4.8);
            const [mx, my, mr] = open[0];
            p.form(single ? pale : tint(48, 82, 66), (c) => {
              c.arc(mx, my, mr * 0.55, 0.5, 4.4);
              c.quadraticCurveTo(mx - mr * 0.12, my + mr * 0.12, mx + mr * 0.48, my + mr * 0.27);
            });
            for (let k = 0; k < 26; k++) star(p, pale, -2.1 + ((k * 11) % 26) * 0.165, -1.5 + k * 0.125, 0.05 + (k % 3) * 0.025);
          }
        });
        edge(p, open);
        if (shows) secret.out?.(p, behind);
        if (own[5] < 0.24) {
          const [hx, hy, r] = open[open.length - 1];
          p.at(hx, hy, 1, (q) => fingers(q, pick(look.skins, own[6]), r, own[6] * 1.6 + 0.7));
        }
      }, 0, mirror);
    }
    // Small openings between them, in a quiet grid
    const step = 0.84;
    for (const row of placesIn(halfY, offY, step, 0.4)) for (const i of placesIn(halfX, offX + wrap(row, 2) * step * 0.5, step, 0.4)) {
      const own = rollAt(3, row, i, 9);
      const [x, y] = [offX + (i + wrap(row, 2) * 0.5) * step, offY + row * step];
      const r = pick([0.07, 0.1, 0.15], own[1]);
      if (own[0] > openings || taken.some(([tx, ty, tr]) => Math.hypot(tx - x, ty - y) < tr + r + 0.24)) continue;
      const lit = own[2] < 0.7 ? (single ? lerpColor(ink, pale, 0.9) : tint(46, 78, 66)) : stage.at(i + row);
      pen.disc(lit, x, y, r);
      if (r > 0.12) pen.disc(own[2] < 0.35 ? ink : pale, x + r * 0.2, y + r * 0.15, r * 0.42);
      edge(pen, [[x, y, r]], 0.6);
    }
    ctx.restore();
  },
};
