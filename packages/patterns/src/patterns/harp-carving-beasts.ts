import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'harpSize', label: 'Harp Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'carving', label: 'Carving', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'players', label: 'Players', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── Rope ─────────

/** Points close together along a smooth line */
const dense = (points: readonly Dot[], steps = 8): Dot[] => sampleLimb(points, [0], steps).map(([x, y]) => [x, y]);

interface Hall extends Kit {
  at: (i: number) => string;
  wood: string;
  string: string;
  glow: string;
}

// ── Carved bands ─────────

/** Points of a line with the way across at each of them, and how far along it they lie */
interface Track {
  points: { x: number; y: number; nx: number; ny: number; s: number }[];
  long: number;
}
function trackOf(points: readonly Dot[]): Track {
  const fine = dense(points, 14);
  let long = 0;
  const out = fine.map(([x, y], i) => {
    const [a, b] = [fine[Math.max(0, i - 1)], fine[Math.min(fine.length - 1, i + 1)]];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    if (i) long += Math.hypot(x - fine[i - 1][0], y - fine[i - 1][1]);
    return { x, y, nx: -(b[1] - a[1]) / l, ny: (b[0] - a[0]) / l, s: long };
  });
  return { points: out, long };
}
function onTrack({ points, long }: Track, s: number, across: number): Dot {
  const goal = Math.min(long, Math.max(0, s));
  let i = 1;
  while (i < points.length - 1 && points[i].s < goal) i++;
  const [a, b] = [points[i - 1], points[i]];
  const t = (goal - a.s) / (b.s - a.s || 1);
  return [mix(a.x, b.x, t) + mix(a.nx, b.nx, t) * across, mix(a.y, b.y, t) + mix(a.ny, b.ny, t) * across];
}

/** Two or more strands that cross. Every strand goes over and under in turn. */
function plait(pen: Pen, track: Track, half: number, strands: number, colors: readonly string[], rim: string, pitch: number) {
  const width = (half * 0.92) / (strands < 3 ? 1.7 : 2.2);
  const turns = Math.max(1, Math.round(track.long / pitch));
  const wave = (TAU * turns) / track.long;
  const reach = half - width * 0.62;
  const height = (k: number, s: number) => Math.sin(s * wave + (k * TAU) / strands + 0.4) * reach;
  const steps = turns * (pen.pixel > 60 ? 16 : 9);
  const piece = (k: number, from: number, to: number) => {
    const { ctx } = pen;
    for (const [tone, w] of [[rim, width + Math.max(0.03, 1.4 / pen.pixel)], [colors[k % colors.length], width]] as const) {
      ctx.strokeStyle = tone;
      ctx.lineWidth = w;
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      const more = tone === rim ? 0 : 0.012;
      const count = Math.max(2, Math.ceil(((to - from) / track.long) * steps));
      for (let i = 0; i <= count; i++) {
        const s = mix(from - more, to + more, i / count);
        ctx.lineTo(...onTrack(track, s, height(k, s)));
      }
      ctx.stroke();
    }
  };
  for (let k = 0; k < strands; k++) piece(k, 0, track.long);
  const over = Array<boolean>(strands).fill(false);
  const cell = track.long / steps / 2;
  for (let s = cell; s < track.long; s += cell) for (let i = 0; i < strands; i++) for (let j = i + 1; j < strands; j++) {
    if (Math.sign(height(i, s) - height(j, s)) === Math.sign(height(i, s - cell) - height(j, s - cell))) continue;
    const top = over[i] ? j : i;
    over[i] = top === i;
    over[j] = top === j;
    piece(top, Math.max(0, s - width * 1.05), Math.min(track.long, s + width * 1.05));
  }
}

type Carving = (pen: Pen, track: Track, half: number, a: string, b: string, rim: string) => void;
const along = (track: Track, pitch: number, draw: (s: number, n: number) => void) => {
  const count = Math.max(1, Math.round(track.long / pitch));
  for (let i = 0; i < count; i++) draw(((i + 0.5) * track.long) / count, i);
};
const CARVINGS: readonly Carving[] = [
  (pen, track, half, a, b, rim) => plait(pen, track, half, 2, [a, b], rim, half * 5),
  (pen, track, half, a, b, rim) => plait(pen, track, half, 3, [a, b, a], rim, half * 6),
  // Scales
  (pen, track, half, a, b) => along(track, half * 0.8, (s, n) => {
    for (const t of n % 2 ? [-0.5, 0.5] : [-0.95, 0, 0.95]) pen.disc(n % 2 ? a : b, ...onTrack(track, s, t * half * 0.62), half * 0.36);
  }),
  // Spirals in a row
  (pen, track, half, a, b) => along(track, half * 2, (s, n) => pen.stroke(n % 2 ? a : b, half * 0.27, (c) => {
    const [x, y] = onTrack(track, s, 0);
    for (let i = 0; i < 16; i++) c.lineTo(...polar(half * (0.74 - i * 0.042), i * 0.62 * (n % 2 ? 1 : -1) + n, x, y));
  })),
  // A plait through rings
  (pen, track, half, a, b, rim) => {
    along(track, half * 2.6, (s) => pen.stroke(b, half * 0.24, (c) => c.arc(...onTrack(track, s, 0), half * 0.66, 0, TAU)));
    plait(pen, track, half * 0.94, 2, [a, a], rim, half * 5.2);
  },
  // Diamonds
  (pen, track, half, a, b) => along(track, half * 1.9, (s) => {
    pen.facet(a, onTrack(track, s - half * 0.86, 0), onTrack(track, s, half * 0.8), onTrack(track, s + half * 0.86, 0), onTrack(track, s, -half * 0.8));
    pen.facet(b, onTrack(track, s - half * 0.4, 0), onTrack(track, s, half * 0.38), onTrack(track, s + half * 0.4, 0), onTrack(track, s, -half * 0.38));
  }),
  // A vine with leaves
  (pen, track, half, a, b) => {
    const count = Math.max(2, Math.round(track.long / (half * 1.5)));
    pen.curve(b, half * 0.2, Array.from({ length: count + 1 }, (_, i): Dot => onTrack(track, (i * track.long) / count, (i % 2 ? 1 : -1) * half * 0.34)));
    along(track, half * 1.5, (s, n) => {
      const [x, y] = onTrack(track, s, (n % 2 ? -1 : 1) * half * 0.42);
      pen.disc(a, x, y, half * 0.46, half * 0.26, n * 1.3);
    });
  },
  (pen, track, half, a, b, rim) => plait(pen, track, half, 4, [a, b, b, a], rim, half * 7),
];

// ── Heads of beasts: the neck comes from below, they look to the right, about 0.8 wide ─────────

interface Beast {
  skin: string;
  trim: string;
  /** Closed eyes, for those that listen well */
  dreams: boolean;
}
type Head = (pen: Pen, hall: Hall, beast: Beast) => void;
const eye = (pen: Pen, { look, line }: Hall, x: number, y: number, r: number, dreams: boolean) => {
  if (dreams) pen.arc(line, r * 0.5, x, y - r * 0.3, r * 1.1, 0.2, Math.PI - 0.2);
  else {
    pen.ball(look.pale, x, y, r * 1.25, undefined, 0, 0.012);
    pen.disc(line, x + r * 0.35, y + r * 0.1, r * 0.72);
  }
};

const HEADS: readonly Head[] = [
  // A dragon that hums along
  (pen, hall, { skin, trim, dreams }) => {
    for (const [x, y, t] of [[-0.24, 0.02, -1.0], [-0.2, -0.16, -0.7], [-0.08, -0.28, -0.35]]) pen.at(x, y, 1, (p) => p.poly(trim, [[-0.07, 0.03], [0, -0.17], [0.07, 0.03]]), t);
    pen.blob(skin, [[-0.22, 0.3], [-0.24, -0.02], [-0.08, -0.24], [0.14, -0.24], [0.3, -0.14], [0.52, -0.16], [0.62, -0.04], [0.5, 0.06], [0.24, 0.04], [0.12, 0.12], [0.1, 0.3]]);
    pen.blob(skin, [[0.06, 0.1], [0.3, 0.12], [0.46, 0.14], [0.42, 0.22], [0.2, 0.24], [0.04, 0.22]]);
    pen.disc(hall.line, 0.54, -0.08, 0.02);
    pen.limb(trim, [[-0.04, -0.2], [-0.2, -0.36], [-0.36, -0.36]], [0.05, 0.035, 0.012]);
    eye(pen, hall, 0.12, -0.11, 0.055, dreams);
  },
  // A hound
  (pen, hall, { skin, trim, dreams }) => {
    pen.blob(skin, [[-0.2, 0.3], [-0.2, -0.02], [-0.06, -0.22], [0.12, -0.24], [0.26, -0.12], [0.54, -0.06], [0.6, 0.04], [0.5, 0.12], [0.2, 0.14], [0.12, 0.3]]);
    pen.blob(trim, [[-0.08, -0.2], [-0.26, -0.18], [-0.34, 0.08], [-0.22, 0.12], [-0.06, -0.04]]);
    pen.ball(hall.line, 0.58, -0.02, 0.05, 0.04, 0, 0);
    pen.curve(hall.line, 0.02, [[0.54, 0.07], [0.38, 0.06], [0.24, 0.03]]);
    for (const x of [0.34, 0.42, 0.5]) pen.facet(hall.look.pale, [x - 0.022, 0.06], [x, 0.115], [x + 0.022, 0.065]);
    eye(pen, hall, 0.13, -0.1, 0.05, dreams);
  },
  // A bird that hears every wrong tone
  (pen, hall, { skin, trim, dreams }) => {
    for (const [t, l] of [[-0.9, 0.24], [-0.5, 0.3], [-0.1, 0.26]]) pen.at(-0.06, -0.2, 1, (p) => p.limb(trim, [[0, 0.04], [0, -l]], [0.04, 0.05]), t);
    pen.blob(skin, [[-0.2, 0.3], [-0.22, 0], [-0.1, -0.22], [0.12, -0.24], [0.24, -0.08], [0.18, 0.1], [0.12, 0.3]]);
    pen.blob(hall.gold, [[0.18, -0.18], [0.44, -0.14], [0.56, 0.06], [0.48, 0.16], [0.4, 0.02], [0.2, 0.04]]);
    eye(pen, hall, 0.08, -0.08, 0.062, dreams);
    pen.arc(trim, 0.03, 0.08, -0.08, 0.11, 0.6, 5);
  },
  // A horse
  (pen, hall, { skin, trim, dreams }) => {
    pen.limb(trim, [[-0.04, -0.28], [-0.24, -0.12], [-0.28, 0.26]], [0.08, 0.1, 0.05]);
    for (const x of [-0.04, 0.08]) pen.poly(skin, [[x - 0.05, -0.2], [x + 0.01, -0.42], [x + 0.07, -0.2]]);
    pen.blob(skin, [[-0.2, 0.3], [-0.18, -0.04], [-0.06, -0.24], [0.12, -0.24], [0.34, -0.02], [0.5, 0.12], [0.44, 0.24], [0.28, 0.2], [0.12, 0.1], [0.1, 0.3]]);
    pen.disc(hall.line, 0.42, 0.13, 0.022);
    pen.line(hall.gold, 0.032, [0.24, -0.08], [0.18, 0.12]);
    eye(pen, hall, 0.1, -0.1, 0.05, dreams);
  },
  // A stag
  (pen, hall, { skin, trim, dreams }) => {
    for (const s of [0, 0.13]) {
      pen.limb(trim, [[-0.04 + s, -0.2], [-0.16 + s, -0.44], [-0.06 + s, -0.66]], [0.035, 0.03, 0.01]);
      for (const [x, y, tx, ty] of [[-0.14, -0.36, 0.04, -0.46], [-0.14, -0.48, -0.3, -0.58]]) pen.limb(trim, [[x + s, y], [tx + s, ty]], [0.028, 0.009]);
    }
    pen.limb(skin, [[-0.08, -0.14], [-0.3, -0.2]], [0.06, 0.03]);
    pen.blob(skin, [[-0.2, 0.3], [-0.18, -0.02], [-0.06, -0.2], [0.12, -0.2], [0.34, 0.0], [0.48, 0.06], [0.46, 0.16], [0.26, 0.16], [0.12, 0.3]]);
    pen.ball(hall.line, 0.47, 0.08, 0.04, 0.034, 0, 0);
    eye(pen, hall, 0.1, -0.07, 0.048, dreams);
  },
  // A lion, or what they believe a lion is
  (pen, hall, { skin, trim, dreams }) => {
    for (let i = 0; i < 9; i++) pen.disc(hall.line, ...polar(0.26, i * 0.7, 0.02, 0.0), 0.13);
    for (let i = 0; i < 9; i++) pen.disc(trim, ...polar(0.26, i * 0.7, 0.02, 0.0), 0.112);
    pen.blob(skin, [[-0.18, 0.06], [-0.12, -0.18], [0.1, -0.2], [0.24, -0.08], [0.38, -0.02], [0.36, 0.14], [0.14, 0.18], [-0.06, 0.18]]);
    pen.ball(hall.line, 0.36, 0.0, 0.05, 0.04, 0, 0);
    pen.arc(hall.line, 0.02, 0.28, 0.05, 0.07, 0.3, 2.4);
    eye(pen, hall, 0.1, -0.06, 0.05, dreams);
    eye(pen, hall, -0.04, -0.05, 0.05, dreams);
  },
  // A serpent with its tongue out
  (pen, hall, { skin, trim, dreams }) => {
    pen.line(hall.red, 0.026, [0.44, 0.06], [0.62, 0.08], [0.7, 0.03]);
    pen.line(hall.red, 0.026, [0.62, 0.08], [0.7, 0.14]);
    pen.blob(skin, [[-0.16, 0.3], [-0.2, 0.02], [-0.08, -0.18], [0.14, -0.2], [0.38, -0.1], [0.5, 0.02], [0.44, 0.12], [0.2, 0.14], [0.1, 0.3]]);
    for (const [x, y] of [[-0.08, -0.04], [-0.06, 0.1], [0.02, -0.12]]) pen.disc(trim, x, y, 0.036);
    pen.curve(hall.line, 0.018, [[0.46, 0.06], [0.3, 0.06], [0.16, 0.02]]);
    eye(pen, hall, 0.18, -0.08, 0.05, dreams);
  },
  // A ram
  (pen, hall, { skin, trim, dreams }) => {
    pen.blob(skin, [[-0.2, 0.3], [-0.18, -0.06], [-0.04, -0.22], [0.14, -0.2], [0.36, 0.0], [0.48, 0.1], [0.42, 0.2], [0.24, 0.18], [0.12, 0.3]]);
    pen.disc(hall.line, 0.42, 0.1, 0.02);
    pen.limb(trim, [[0.02, -0.18], [-0.2, -0.28], [-0.34, -0.06], [-0.22, 0.14], [-0.06, 0.06], [-0.12, -0.04]], [0.075, 0.075, 0.065, 0.05, 0.035, 0.012]);
    eye(pen, hall, 0.15, -0.07, 0.048, dreams);
  },
];

// ── The harp: 1.7 wide, 2.2 high, foot at (0.1, 0), its player sits on the left ─────────

interface Harp {
  body: string;
  a: string;
  b: string;
  carving: number;
  rich: number;
  head: number;
  beast: Beast;
  /** One string is bitten */
  bites: boolean;
}

const PILLAR: readonly Dot[] = [[0.2, -0.04], [0.62, -0.36], [0.84, -0.94], [0.7, -1.5], [0.6, -1.76]];
const NECK: readonly Dot[] = [[-0.78, -1.5], [-0.48, -1.64], [-0.14, -1.46], [0.24, -1.42], [0.58, -1.7]];
const CHEST: readonly Dot[] = [[0.12, -0.08], [-0.34, -0.8], [-0.76, -1.5]];

function drawHarp(pen: Pen, hall: Hall, { body, a, b, carving, rich, head, beast, bites }: Harp) {
  const { look, string, gold } = hall;
  const rim = deep(look, body, 0.66);
  // Strings, from the sounding box to the neck
  const [chest, neck] = [trackOf(CHEST), trackOf(NECK)];
  const count = pen.pixel > 34 ? 11 : 7;
  for (let i = 0; i < count; i++) {
    const t = (i + 1) / (count + 1);
    const low = onTrack(chest, chest.long * (1 - t) * 0.92, 0);
    const high = onTrack(neck, neck.long * t, 0);
    if (bites && i === count - 1) {
      pen.curve(string, 0.026, [high, [high[0] + 0.05, high[1] + 0.3], [high[0] - 0.08, high[1] + 0.42]]);
      pen.curve(string, 0.026, [low, [low[0] + 0.12, low[1] - 0.14], [low[0] + 0.24, low[1] - 0.06]]);
    } else pen.line(string, 0.036, low, high);
  }
  // Sounding box, neck, pillar
  pen.limb(body, CHEST, [0.19, 0.155, 0.1]);
  const inner = light(look, body, 0.16);
  pen.limb(inner, CHEST, [0.14, 0.11, 0.06], 0);
  if (rich > 0.45) CARVINGS[(carving + 3) % CARVINGS.length](pen, trackOf([[0.05, -0.2], [-0.34, -0.8], [-0.7, -1.4]]), 0.095, a, b, rim);
  pen.limb(body, NECK, [0.075, 0.1, 0.085, 0.09, 0.11]);
  if (rich > 0.65) CARVINGS[(carving + 5) % CARVINGS.length](pen, trackOf(NECK), 0.06, b, a, rim);
  for (let i = 0; i < count; i += 1) pen.disc(gold, ...onTrack(neck, (neck.long * (i + 1)) / (count + 1), -0.03), 0.026);
  pen.limb(body, PILLAR, [0.13, 0.17, 0.19, 0.16, 0.15]);
  CARVINGS[carving](pen, trackOf(PILLAR), 0.125 + rich * 0.03, a, b, rim);
  pen.limb(body, [[-0.1, 0], [0.42, 0]], [0.08, 0.08]);
  pen.ball(gold, 0.16, -0.02, 0.06);
  pen.at(0.64, -2.02, 1, (p) => HEADS[head](p, hall, beast), 0.06);
}

/** A cloak behind the back; the pen stands at the neck */
const cloak = (color: string, trim: string, long: number) => (pen: Pen) => {
  pen.blob(color, [[-0.02, -0.06], [-0.2, 0.06], [-0.32, long * 0.7], [-0.36, long], [0.0, long], [0.12, long * 0.5], [0.1, 0.0]]);
  pen.curve(trim, 0.03, [[-0.33, long - 0.04], [-0.16, long - 0.01], [0, long - 0.04]]);
};

// ── Who listens; feet at y = 0 ─────────

type Listener = (pen: Pen, hall: Hall, wear: Wear, n: number) => void;
const LISTENERS: readonly Listener[] = [
  // The fire
  (pen, { wood, red, gold, glow, look, coal }) => {
    for (const r of [0.95, 0.7]) pen.disc(withAlpha(glow, 0.16), 0, -0.4, r);
    for (let i = -3; i < 4; i++) pen.ball(light(look, coal, 0.3 + (i % 2) * 0.1), i * 0.17, 0.02, 0.11, 0.08);
    pen.limb(wood, [[-0.4, -0.06], [0.36, -0.16]], [0.07, 0.07]);
    pen.limb(wood, [[0.4, -0.06], [-0.34, -0.18]], [0.07, 0.07]);
    pen.blob(red, [[-0.34, -0.14], [-0.38, -0.46], [-0.22, -0.4], [-0.16, -0.76], [0.02, -0.56], [0.14, -0.92], [0.24, -0.5], [0.38, -0.56], [0.34, -0.14]]);
    pen.blob(gold, [[-0.2, -0.14], [-0.22, -0.34], [-0.08, -0.3], [0.02, -0.54], [0.12, -0.34], [0.24, -0.36], [0.2, -0.14]], 0);
  },
  // Two children dance
  (pen, hall, wear, n) => {
    for (const s of [-1, 1]) drawPerson(pen, { ...wear, top: hall.at(n + s), child: true, legs: s > 0 ? 'skirt' : 'trousers', style: s > 0 ? 5 : 4 }, { hip: [s * 0.32, -0.36], neck: [s * 0.32, -0.63], hands: s < 0 ? [[-0.5, -0.9], [-0.02, -0.76]] : [[0.02, -0.76], [0.52, -0.9]], feet: [[s * 0.32 - 0.12, 0], [s * 0.32 + 0.12, s > 0 ? -0.1 : 0]], face: 0, mood: 'laugh' });
  },
  // The dog sings too
  (pen, hall, _, n) => {
    pen.at(0, 0, 1.05, (p) => drawDog(p, hall, hall.tint(30, 62, 40), hall.at(n)));
    for (const [r, x] of [[0.14, 0.5], [0.26, 0.5]]) pen.arc(hall.look.pale, 0.032, x, -0.84, r, -0.9, 0.5);
  },
  // Grandmother keeps time
  (pen, hall, wear, n) => {
    pen.box(hall.wood, -0.24, -0.3, 0.4, 0.3, 0.04);
    drawPerson(pen, { ...wear, child: false, legs: 'skirt', hat: 'scarf', hair: hall.look.hairs[hall.look.hairs.length - 1] }, { hip: [-0.06, -0.34], neck: [-0.08, -0.68], hands: [[0.16, -0.5], [0.24, -0.62]], feet: [[0.2, 0], [0.32, -0.02]], legs: [-1, -1], face: 1, mood: 'shut' }, { back: cloak(hall.at(n + 2), hall.gold, 0.5) });
  },
  // The cat pretends not to listen
  (pen, hall, _, n) => {
    pen.box(hall.wood, -0.3, -0.26, 0.6, 0.26, 0.04);
    pen.at(0, -0.26, 0.72, (p) => drawCat(p, n % 2 ? hall.coal : hall.tint(28, 62, 56), n % 2 ? hall.look.pale : hall.brown, 'sit'));
  },
];

/** The one for whom they play: asleep, with his boots on. 2.4 wide. */
function giant(pen: Pen, hall: Hall, wear: Wear, n: number) {
  const { look, gold, brown, coal } = hall;
  pen.box(hall.wood, -0.86, -0.42, 1.1, 0.42, 0.05);
  pen.box(hall.wood, -1.02, -1.5, 0.26, 1.5, 0.08);
  pen.at(-0.94, -1.56, 0.5, (p) => p.ball(gold, 0, 0, 0.22));
  pen.at(-0.42, -0.36, 2.05, (p) => drawPerson(p, { ...wear, child: false, style: 6, hat: 'crown', legs: 'trousers', build: 1.4, sleeve: 1, shoe: coal }, { hip: [0, -0.06], neck: [-0.06, -0.42], hands: [[0.1, -0.14], [0.14, -0.16]], feet: [[0.42, 0.03], [0.54, 0.05]], legs: [-1, -1], face: 1, nod: 0.4, mood: 'sleep' }, { back: cloak(hall.at(n + 3), gold, 0.42) }));
  // Boots
  for (const [x, y] of [[0.46, -0.02], [0.72, 0]]) {
    pen.blob(brown, [[x - 0.14, y - 0.46], [x + 0.1, y - 0.46], [x + 0.1, y - 0.2], [x + 0.36, y - 0.14], [x + 0.38, y], [x - 0.12, y]]);
    pen.box(light(look, brown, 0.5), x - 0.17, y - 0.52, 0.3, 0.12, 0.05);
  }
  for (const [x, y, r] of [[0.12, -1.66, 0.05], [0.26, -1.86, 0.075], [0.44, -2.1, 0.1]]) pen.ball(withAlpha(look.pale, 0.85), x, y, r, undefined, 0, 0.016);
}

// scheme-mode: semantic — bg tints the hall, foregrounds for wood, bands and cloaks
export const harpCarvingBeasts: PatternGenerator = {
  name: 'harp-carving-beasts',
  displayName: 'Harp Carving Beasts',
  description:
    'The harps have carved beasts on the front, and they listen. A dragon hums along, a hound has bitten the lowest string, a bird corrects the tuning, one harp plays the player and the giant for whom they play has fallen asleep with his boots on.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const harpSize = getParam(options, paramDefs, 'harpSize');
    const carving = getParam(options, paramDefs, 'carving');
    const players = getParam(options, paramDefs, 'players');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const kit = kitOf(look);
    const { tint } = kit;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.172, 31) * harpSize;
    const [slideX, slideY, firstHead, firstPaint, hue] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.024);

    const wallHue = pick([24, 38, 208, 350], hue);
    const walls = [0, 1].map((i) => single ? lerpColor(ink, pale, night ? 0.12 + i * 0.05 : 0.56 + i * 0.05) : lerpColor(tint(wallHue, night ? 19 + i * 4 : 62 + i * 5, 34), bg, 0.08));
    const floor = single ? lerpColor(ink, pale, night ? 0.26 : 0.74) : lerpColor(tint(30, night ? 32 : 76, 36), bg, 0.06);
    const hall: Hall = {
      ...kit,
      at: (i) => colorAt(kit, i + Math.floor(firstPaint * 30)),
      wood: single ? lerpColor(ink, pale, night ? 0.42 : 0.26) : kit.brown,
      string: night ? pale : light(look, pale, 0.5),
      glow: single ? pale : tint(42, 74, 84),
    };
    const post = night ? light(look, hall.wood, 0.14) : deep(look, hall.wood, 0.2);

    const PLACE = 2.72;
    const ROW = 3.12;
    const offX = (slideX - 0.5) * PLACE;
    const offY = (slideY - 0.5) * ROW;

    for (let row = Math.floor((-halfY - offY) / ROW) - 1; offY + row * ROW - ROW < halfY; row++) {
      const base = offY + row * ROW;
      const top = base - ROW + 0.36;
      const shift = offX + wrap(row * 0.5, 1) * PLACE;
      const [from, to] = [Math.floor((-halfX - shift) / PLACE) - 1, Math.ceil((halfX - shift) / PLACE) + 1];
      // Planks of the wall and of the floor
      pen.flat(walls[0], -halfX - 0.1, top, halfX * 2 + 0.2, ROW - 0.4);
      for (let i = Math.floor(-halfX / 0.44) - 1; i * 0.44 < halfX + 0.5; i++) if (wrap(i, 2)) pen.flat(walls[1], i * 0.44, top, 0.44, ROW - 0.4);
      pen.flat(floor, -halfX - 0.1, base - 0.26, halfX * 2 + 0.2, 0.64);
      for (const y of [-0.08, 0.14]) pen.line(deep(look, floor, 0.2), 0.026, [-halfX - 0.1, base + y], [halfX + 0.1, base + y]);
      // Beam with a carved band
      pen.flat(post, -halfX - 0.1, top - 0.02, halfX * 2 + 0.2, 0.24);
      const beam = [hall.at(row * 2), hall.at(row * 2 + 3)];
      for (let i = Math.floor(-halfX / 0.36) - 1; i * 0.36 < halfX + 0.4; i++) {
        const x = i * 0.36;
        pen.facet(distinct(post, [beam[wrap(i, 2)], pale], 70), [x - 0.13, top + 0.1], [x, top + 0.02], [x + 0.13, top + 0.1], [x, top + 0.18]);
      }
      for (let i = from; i <= to; i++) {
        const x = shift + (i - 0.5) * PLACE - 0.04;
        if (Math.abs(x) > halfX + 0.4) continue;
        // Posts, each with its own band
        pen.box(post, x - 0.14, top + 0.2, 0.28, ROW - 0.78, 0.02);
        const tone = distinct(post, [hall.at(i + row), pale], 80);
        CARVINGS[wrap(i * 3 + row, CARVINGS.length)](pen, trackOf([[x, top + 0.34], [x, top + 1.2], [x, base - 0.5]]), 0.1, tone, lerpColor(tone, post, 0.45), deep(look, post, 0.4));
        for (const y of [top + 0.2, base - 0.5]) pen.box(light(look, post, 0.16), x - 0.19, y, 0.38, 0.12, 0.03);
      }
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i), 10);
        const x = shift + i * PLACE;
        if (Math.abs(x) > halfX + 2) continue;
        const n = wrap(i * 3 + row * 5 + Math.floor(firstHead * 48), 48);
        const y = base + 0.02;
        const mirror = wrap(i + row, 2) === 1;
        const side = mirror ? -1 : 1;
        if (wrap(i * 2 + row * 3 + Math.floor(firstHead * 7), 7) === 0) {
          shadow(pen, x + side * 0.1, y + 0.02, 1.2);
          pen.at(x, y, 1, (p) => giant(p, hall, wearOf(look, wearAt(row, i), walls[0], kit.colors), n), 0, mirror);
          continue;
        }
        const body = hall.at(n);
        const a = distinct(body, [pale, hall.gold, hall.at(n + 2), kit.coal], 120);
        const b = distinct(body, [hall.at(n + 2), hall.at(n + 4), hall.gold, pale], 90);
        const head = wrap(n, HEADS.length);
        const plays = own[1] < players;
        const turned = plays && n % 5 === 3;
        shadow(pen, x, y + 0.03, 1.1);
        pen.at(x + side * 0.12, y, 1, (p) => {
          drawHarp(p, hall, { body, a, b, carving: wrap(n * 3 + row, CARVINGS.length), rich: carving, head, beast: { skin: light(look, body, 0.14), trim: b, dreams: own[2] < 0.45 && head !== 2 }, bites: head === 1 });
          // The dragon hums
          if (head === 0) for (const r of [0.14, 0.26]) p.arc(pale, 0.03, 1.2, -1.94, r, -0.7, 0.7);
          if (!plays) return;
          const wear = wearOf(look, wearAt(row, i), walls[0], kit.colors.filter((c) => c !== body).concat(body));
          const child = own[3] < 0.24;
          const mantle = distinct(wear.top, [hall.at(n + 3), hall.at(n + 5), hall.red], 60);
          const seat = child ? -0.46 : -0.36;
          p.box(hall.wood, -1.18, seat, 0.42, 0.08, 0.02);
          for (const lx of [-1.12, -0.82]) p.line(hall.wood, 0.06, [lx, seat + 0.08], [lx + (lx < -1 ? -0.03 : 0.03), 0]);
          const at = 1.16;
          p.at(-0.98, 0, at, (q) => {
            const hip: Dot = [0, seat / at - 0.05];
            const up = child ? 0.27 : 0.34;
            if (turned) {
              // This harp plays the player: it plucks the long plait
              drawPerson(q, { ...wear, child, legs: 'trousers', style: 0, hat: 'none' }, { hip, neck: [-0.04, hip[1] - up], hands: [[-0.26, hip[1] - 0.2], [0.26, hip[1] - 0.08]], feet: [[0.28, 0], [0.38, 0]], legs: [-1, -1], face: 0, mood: 'laugh' }, { back: cloak(mantle, hall.gold, up + 0.22) });
              for (const dy of [-0.04, 0.01, 0.06]) q.line(wear.hair, 0.024, [0.06, hip[1] - up - 0.14 + dy], [0.66, hip[1] - up - 0.3 + dy * 1.6]);
              q.limb(body, [[0.94, hip[1] - 0.4], [0.8, hip[1] - up - 0.4], [0.62, hip[1] - up - 0.28]], [0.06, 0.05, 0.05]);
              q.limb(body, [[0.62, hip[1] - 0.2], [0.44, hip[1] - 0.02], [0.24, hip[1] - 0.12]], [0.05, 0.045, 0.045]);
            } else {
              drawPerson(q, { ...wear, child, legs: wear.legs === 'bare' ? 'trousers' : wear.legs, sleeve: 1 }, { hip, neck: [0.06, hip[1] - up], hands: [[0.6, hip[1] - up - 0.08], [0.5, hip[1] - 0.14]], feet: [[0.26, 0], [0.38, 0]], legs: [-1, -1], face: 1, mood: own[4] < 0.4 ? 'shut' : own[4] < 0.7 ? 'open' : 'smile' }, { back: cloak(mantle, hall.gold, up + 0.24) });
            }
          });
        }, 0, mirror);
      }
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i, 4), 4);
        const x = shift + (i - 0.5) * PLACE + (own[0] - 0.5) * 0.2;
        const n = wrap(i * 2 + row * 3 + Math.floor(firstHead * 40), 997);
        if (own[1] > players * 0.85 || Math.abs(x) > halfX + 1.2) continue;
        shadow(pen, x, base + 0.27, 0.42);
        pen.at(x, base + 0.26, 0.86, (p) => LISTENERS[n % LISTENERS.length](p, hall, wearOf(look, wearAt(row, i, 5), floor, kit.colors), n), 0, own[2] < 0.5);
      }
    }
    ctx.restore();
  },
};
