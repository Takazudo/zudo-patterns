import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'terrainSize', label: 'Terrain Size', min: 0.8, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'paths', label: 'Paths', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'hutLife', label: 'Hut Life', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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

function drawSheep(pen: Pen, { look }: Kit, wool: string, grazes = false) {
  const face = lerpColor(look.ink, look.pale, 0.2);
  for (const x of [-0.24, -0.1, 0.14, 0.26]) pen.limb(face, [[x, -0.2], [x, -0.02]], [0.03, 0.028]);
  pen.blob(wool, [[-0.44, -0.36], [-0.36, -0.58], [-0.14, -0.66], [0.12, -0.67], [0.34, -0.56], [0.42, -0.36], [0.28, -0.18], [0, -0.14], [-0.28, -0.18]]);
  if (pen.pixel > 34) for (const [x, y] of [[-0.24, -0.46], [0, -0.52], [0.22, -0.44], [-0.12, -0.3], [0.12, -0.3]]) pen.arc(deep(look, wool, 0.25), 0.028, x, y, 0.065, 0.4, 4.6);
  pen.at(0.44, grazes ? -0.18 : -0.58, 1, (p) => {
    p.ball(face, -0.13, -0.04, 0.08, 0.035, -0.4);
    p.blob(face, [[-0.1, -0.12], [0.06, -0.12], [0.16, 0.06], [0.1, 0.15], [-0.02, 0.12], [-0.1, 0]]);
    p.blob(wool, [[-0.13, -0.1], [-0.04, -0.2], [0.08, -0.15], [0.05, -0.06], [-0.08, -0.05]]);
    p.disc(look.pale, 0.03, -0.01, 0.022);
  }, grazes ? 0.7 : 0);
}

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

interface Alps extends Kit {
  snow: string;
  stone: string;
  wood: string;
  door: string;
}

// ── Huts and what people do near them; feet at y = 0 ─────────

/** All of them have the same red door */
function drawHut(pen: Pen, { look, snow, stone, wood, door, gold }: Alps, wall: string, tall: boolean, smokes: boolean) {
  const h = tall ? 0.52 : 0.38;
  if (smokes) for (const [x, y, r] of [[0.3, -h - 0.5, 0.07], [0.37, -h - 0.66, 0.09], [0.3, -h - 0.85, 0.11]]) pen.ball(look.pale, x, y, r, undefined, 0, 0.016);
  pen.box(stone, 0.18, -h - 0.42, 0.14, 0.36);
  pen.box(stone, -0.42, -0.12, 0.84, 0.14, 0.02);
  pen.poly(wall, [[-0.38, -0.1], [-0.38, -h], [0, -h - 0.34], [0.38, -h], [0.38, -0.1]]);
  if (pen.pixel > 24) for (let y = -0.2; y > -h; y -= 0.1) pen.line(deep(look, wall, 0.24), 0.016, [-0.37, y], [0.37, y]);
  pen.box(door, -0.28, -0.34, 0.2, 0.33, [0.04, 0.04, 0, 0]);
  pen.disc(gold, -0.12, -0.17, 0.018);
  pen.box(gold, 0.04, -0.34, 0.2, 0.16, 0.01, 0.018);
  pen.line(wood, 0.018, [0.14, -0.34], [0.14, -0.18]);
  if (tall) pen.box(gold, -0.07, -h - 0.08, 0.14, 0.13, 0.01, 0.018);
  // A thick roof of snow
  pen.form(snow, (c) => {
    c.moveTo(-0.54, -h + 0.08);
    c.lineTo(-0.03, -h - 0.44);
    c.quadraticCurveTo(0, -h - 0.47, 0.03, -h - 0.44);
    c.lineTo(0.54, -h + 0.08);
    c.quadraticCurveTo(0.56, -h + 0.17, 0.46, -h + 0.13);
    c.lineTo(0, -h - 0.27);
    c.lineTo(-0.46, -h + 0.13);
    c.quadraticCurveTo(-0.56, -h + 0.17, -0.54, -h + 0.08);
  });
}

type Life = (pen: Pen, alps: Alps, wear: Wear, k: number) => void;
const STAND: Pose = { hip: [0, -0.44], neck: [0, -0.78], hands: [[-0.2, -0.5], [0.2, -0.5]], feet: [[-0.08, 0], [0.08, 0]], face: 0 };

const LIFE: readonly Life[] = [
  // A bench for goats only
  (pen, alps) => {
    const { wood, tint, look } = alps;
    for (const x of [-0.6, 0.6]) pen.box(wood, x - 0.05, -0.28, 0.1, 0.28, 0.01);
    pen.box(light(look, wood, 0.3), -0.8, -0.66, 1.6, 0.13, 0.02);
    for (const [x, tone, m] of [[-0.4, look.pale, 0], [0.4, tint(30, 60, 34), 1]] as const) pen.at(x, -0.3, 0.62, (p) => {
      // Goats that sit like people
      p.limb(tone, [[0.1, -0.1], [0.42, -0.06], [0.46, 0.34]], [0.1, 0.07, 0.05]);
      p.blob(tone, [[-0.24, 0.02], [-0.22, -0.4], [-0.06, -0.66], [0.14, -0.62], [0.22, -0.3], [0.2, 0.02]]);
      p.limb(tone, [[0.06, -0.44], [0.26, -0.26], [0.4, -0.34]], [0.06, 0.05, 0.045]);
      p.limb(alps.stone, [[0.02, -1.0], [-0.1, -1.24], [-0.32, -1.24]], [0.05, 0.04, 0.012]);
      p.blob(tone, [[-0.1, -0.62], [-0.08, -0.98], [0.1, -1.08], [0.38, -0.84], [0.36, -0.72], [0.14, -0.7]]);
      p.limb(tone, [[-0.02, -0.96], [-0.22, -0.86]], [0.05, 0.03]);
      p.disc(alps.line, 0.12, -0.92, 0.035);
      p.limb(tone, [[0.28, -0.72], [0.26, -0.56]], [0.045, 0.012]);
    }, 0, m > 0);
    pen.box(light(look, wood, 0.3), -0.8, -0.34, 1.6, 0.1, 0.02);
  },
  // Smoke signals: no sugar left
  (pen, alps, wear) => {
    const { look, wood, gold, red } = alps;
    drawPerson(pen, { ...wear, legs: 'skirt', hat: 'scarf', child: false }, { hip: [-0.42, -0.42], neck: [-0.38, -0.76], hands: [[-0.12, -0.66], [-0.08, -0.6]], feet: [[-0.52, 0], [-0.32, 0]], face: 1, mood: 'smile' });
    pen.line(wood, 0.06, [0.06, 0], [0.46, -0.1]);
    pen.line(wood, 0.06, [0.46, 0], [0.06, -0.1]);
    pen.blob(red, [[0.1, -0.06], [0.14, -0.28], [0.24, -0.22], [0.3, -0.42], [0.42, -0.2], [0.42, -0.06]], 0.018);
    pen.blob(gold, [[0.2, -0.06], [0.22, -0.18], [0.3, -0.26], [0.34, -0.06]], 0);
    for (const [y, s, t] of [[-0.62, 0.13, 0.2], [-0.98, 0.16, -0.15], [-1.38, 0.19, 0.12]]) pen.at(0.3 + t * 0.4, y, 1, (p) => {
      p.box(look.pale, -s, -s, s * 2, s * 2, s * 0.5, 0.018);
      p.box(withAlpha(alps.stone, 0.4), 0, -s * 0.5, s * 0.6, s, s * 0.3, 0);
    }, t);
    pen.blob(wear.top, [[-0.12, -0.6], [0.1, -0.68], [0.3, -0.62], [0.22, -0.46], [0.02, -0.44]]);
  },
  // The post comes on skis
  (pen, alps, wear) => {
    const { look, gold, red } = alps;
    pen.at(0, 0, 1, (p) => {
      p.curve(red, 0.05, [[-0.66, 0.02], [0, 0.02], [0.54, 0.02], [0.7, -0.09]]);
      p.box(gold, -0.52, -0.92, 0.3, 0.36, 0.04);
      p.box(look.pale, -0.44, -1.04, 0.2, 0.16, 0.01, 0.016);
      drawPerson(p, { ...wear, hat: 'bobble', sleeve: 1, legs: 'trousers', child: false }, { hip: [-0.2, -0.4], neck: [0.02, -0.7], hands: [[0.24, -0.5], [0.28, -0.46]], feet: [[-0.06, -0.02], [0.08, -0.02]], face: 1, mood: 'laugh' });
      p.line(alps.wood, 0.026, [0.3, -0.5], [-0.24, -0.02]);
      p.at(0.36, -0.52, 1, (l) => {
        l.box(look.pale, -0.04, -0.08, 0.22, 0.15, 0.01, 0.018);
        l.line(red, 0.016, [-0.03, -0.07], [0.07, 0.01], [0.17, -0.07]);
      }, -0.2);
    }, 0.16);
  },
  // The dog brings soup
  (pen, alps, _, k) => {
    drawDog(pen, alps, alps.tint(28, 60, 44), alps.red, true);
    pen.ball(alps.wood, 0.34, -0.4, 0.12, 0.09);
    for (const x of [0.29, 0.39]) pen.line(alps.gold, 0.02, [x, -0.47], [x, -0.33]);
    if (k % 2) pen.blob(alps.snow, [[-0.3, -0.62], [0, -0.68], [0.1, -0.6], [-0.1, -0.56]], 0.016);
  },
  // Calls across the valley
  (pen, alps, wear) => {
    drawPerson(pen, { ...wear, hat: 'straw', legs: 'trousers', child: false }, { hip: [-0.1, -0.44], neck: [-0.06, -0.78], hands: [[0.14, -0.86], [0.16, -0.8]], feet: [[-0.2, 0], [0.02, 0]], face: 1, mood: 'open' });
    for (const r of [0.16, 0.3, 0.44]) pen.arc(alps.look.pale, 0.034, 0.16, -0.88, r, -0.6, 0.6);
  },
  // A cow that needs no map
  (pen, alps) => {
    const { look, line, tint, gold } = alps;
    const [coat, patch] = [look.pale, tint(20, 40, 48)];
    for (const x of [-0.34, -0.2, 0.16, 0.3]) pen.limb(coat, [[x, -0.3], [x, -0.03]], [0.055, 0.045]);
    const body = (c: Ctx) => traceSmooth(c, [[-0.44, -0.64], [0, -0.66], [0.36, -0.68], [0.44, -0.46], [0.32, -0.22], [-0.38, -0.22], [-0.48, -0.44]]);
    pen.form(coat, body);
    pen.clip(body, () => {
      pen.disc(patch, -0.26, -0.58, 0.18, 0.16);
      pen.disc(patch, 0.16, -0.36, 0.14, 0.18);
    });
    pen.at(0.48, -0.7, 1, (h) => {
      for (const s of [-1, 1]) {
        h.limb(gold, [[s * 0.07, -0.13], [s * 0.15, -0.24]], [0.026, 0.012]);
        h.limb(patch, [[s * 0.1, -0.08], [s * 0.23, -0.05]], [0.034, 0.034]);
      }
      h.blob(coat, [[-0.12, -0.14], [0.12, -0.14], [0.1, 0.18], [-0.1, 0.18]]);
      h.blob(tint(12, 74, 44), [[-0.1, 0.08], [0.1, 0.08], [0.1, 0.22], [-0.1, 0.22]]);
      for (const s of [-1, 1]) h.disc(line, s * 0.055, -0.02, 0.024);
      h.ball(gold, -0.04, 0.34, 0.06, 0.065);
    });
  },
  // Hikers, one behind the other
  (pen, alps, wear, k) => [0, 1].forEach((i) => pen.at(i * 0.6 - 0.32, 0, i ? 1 : 0.84, (p) => {
    p.box(colorAt(alps, k + 2 + i), -0.27, -0.84, 0.22, 0.34, 0.05);
    p.limb(alps.gold, [[-0.24, -0.9], [-0.08, -0.9]], [0.06, 0.06]);
    drawPerson(p, { ...wear, top: colorAt(alps, k + i * 3), child: false, legs: 'shorts', hat: i ? 'straw' : 'cap', style: i ? 6 : 3 }, { hip: [-0.02, -0.43], neck: [0.03, -0.76], hands: [[-0.12, -0.54], [0.26, -0.56]], feet: [[-0.16, 0], [0.14, -0.03]], face: 1 });
    p.line(alps.wood, 0.03, [0.27, -0.66], [0.32, 0]);
  })),
  // Three marmots whistle
  (pen, alps, _, k) => {
    const fur = alps.tint(28, 50, 36);
    for (const [x, s, m] of [[-0.42, 0.8, 1], [0, 1, 0], [0.42, 0.7, 0]]) pen.at(x, 0, s, (p) => {
      p.limb(alps.wood, [[-0.12, -0.05], [-0.3, -0.03]], [0.05, 0.03]);
      p.blob(fur, [[-0.16, 0], [-0.17, -0.3], [-0.12, -0.56], [0.06, -0.62], [0.17, -0.5], [0.14, -0.26], [0.16, 0]]);
      p.ball(light(alps.look, fur, 0.5), 0.04, -0.2, 0.09, 0.15, 0, 0);
      p.disc(alps.line, 0.06, -0.5, 0.024);
      p.ball(alps.line, 0.17, -0.47, 0.024, 0.02, 0, 0);
      p.limb(fur, [[0.02, -0.34], [0.15, -0.3]], [0.035, 0.03]);
      p.box(alps.look.pale, 0.12, -0.42, 0.04, 0.05, 0.005, 0.01);
      if (wrap(k + Math.round(x * 5), 3) === 0) for (const dy of [-0.06, 0.04]) p.line(alps.look.pale, 0.026, [0.24, -0.47 + dy], [0.36, -0.47 + dy * 2.4]);
    }, 0, m > 0);
  },
  // Carries the milk
  (pen, alps, wear) => {
    const { stone, look, wood } = alps;
    drawPerson(pen, { ...wear, legs: 'skirt', style: 5, hat: 'none', child: false }, { ...STAND, hands: [[-0.26, -0.68], [0.26, -0.68]], mood: 'smile' });
    pen.line(wood, 0.05, [-0.46, -0.72], [0.46, -0.72]);
    for (const s of [-1, 1]) {
      pen.line(wood, 0.02, [s * 0.42, -0.72], [s * 0.42, -0.42]);
      pen.box(light(look, stone, 0.35), s * 0.42 - 0.11, -0.34, 0.22, 0.28, 0.03);
      pen.box(light(look, stone, 0.35), s * 0.42 - 0.07, -0.43, 0.14, 0.1, 0.02);
      pen.disc(look.pale, s * 0.42, -0.43, 0.06, 0.018);
    }
  },
  // Snowman in a good mood
  (pen, alps, wear, k) => {
    const { snow, red, line, gold, wood } = alps;
    for (const s of [-1, 1]) pen.line(wood, 0.035, [s * 0.18, -0.6], [s * 0.46, -0.82]);
    pen.ball(snow, 0, -0.24, 0.3, 0.26);
    pen.ball(snow, 0, -0.6, 0.22, 0.2);
    pen.ball(snow, 0, -0.92, 0.17);
    pen.limb(colorAt(alps, k), [[-0.16, -0.78], [0, -0.74], [0.16, -0.78]], [0.045, 0.05, 0.045]);
    pen.limb(colorAt(alps, k), [[0.1, -0.76], [0.16, -0.52]], [0.045, 0.05]);
    for (const x of [-0.06, 0.06]) pen.disc(line, x, -0.96, 0.02);
    pen.facet(gold, [-0.01, -0.94], [0.17, -0.88], [0, -0.87]);
    pen.poly(red, [[-0.14, -1.05], [0.14, -1.05], [0.1, -1.24], [-0.1, -1.24]]);
    pen.at(-0.72, 0, 0.72, (p) => drawPerson(p, { ...wear, child: true, legs: 'trousers', sleeve: 1, hat: 'bobble' }, { ...STAND, hip: [0, -0.35], neck: [0, -0.63], hands: [[-0.2, -0.8], [0.2, -0.76]], mood: 'laugh' }));
  },
  (pen, alps, _, k) => {
    drawGoat(pen, alps, k % 2 ? alps.look.pale : alps.tint(26, 54, 36));
    pen.at(-0.66, 0.02, 0.6, (p) => drawGoat(p, alps, alps.look.pale));
  },
  // Sheep on the way up
  (pen, alps, _, k) => [-0.5, 0.3].forEach((x, i) => pen.at(x, 0, 0.86, (p) => drawSheep(p, alps, alps.look.pale, (k + i) % 2 > 0))),
];

// ── Mountains, built from flat steps ─────────

interface Step {
  /** Middle of the step, and how far it reaches */
  y: number;
  wide: number;
  tall: number;
}
const STEPS: readonly Step[] = [
  { y: 0, wide: 1.94, tall: 1.06 },
  { y: -0.24, wide: 1.52, tall: 0.8 },
  { y: -0.5, wide: 1.12, tall: 0.58 },
  { y: -0.8, wide: 0.76, tall: 0.39 },
  { y: -1.12, wide: 0.45, tall: 0.23 },
];
const DROP = 0.2;

// scheme-mode: semantic — bg tints the valley, foregrounds for the height steps and huts
export const mountainHutNetwork: PatternGenerator = {
  name: 'mountain-hut-network',
  displayName: 'Mountain Hut Network',
  description:
    'A map of small huts high in the mountains, all with the same red door. Baskets on ropes carry milk and gossip, dotted paths lead past a bench for goats only, smoke signals ask for sugar and one hut hangs upside down on a cliff.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'terrainSize');
    const paths = getParam(options, paramDefs, 'paths');
    const hutLife = getParam(options, paramDefs, 'hutLife');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const kit = kitOf(look);
    const { tint } = kit;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.178, 31);
    const [slideX, slideY, firstLife, hue, turned] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.024);

    const alps: Alps = {
      ...kit,
      snow: night ? lerpColor(pale, ink, 0.06) : pale,
      stone: single ? lerpColor(ink, pale, 0.5) : lerpColor(tint(214, 52, 14), ink, 0.08),
      wood: single ? lerpColor(ink, pale, night ? 0.4 : 0.24) : kit.brown,
      door: kit.red,
    };
    const climb = pick([[128, 92, 46, 24], [160, 128, 60, 36], [112, 70, 34, 300], [140, 180, 210, 240]], hue);
    const tops = [0, 1, 2, 3, 4, 5].map((i) => {
      if (single) return lerpColor(ink, pale, (night ? 0.1 : 0.4) + i * (night ? 0.09 : 0.105));
      if (i === 5) return lerpColor(pale, tint(212, 78, 24), night ? 0.3 : 0.12);
      const base = i ? tint(climb[i - 1], (night ? 20 : 46) + i * 8, 44) : tint(climb[0] + 8, night ? 18 : 48, 40);
      return lerpColor(base, bg, 0.1);
    });
    const sides = tops.map((tone) => deep(look, tone, night ? 0.36 : 0.3));
    const fir = single ? [lerpColor(ink, pale, 0.2), lerpColor(ink, pale, 0.42)] : [tint(150, night ? 14 : 26, 34), tint(140, night ? 34 : 40, 36)];
    const walls = [alps.wood, light(look, alps.wood, 0.3), single ? alps.stone : tint(30, 58, 44)];
    const lake = single ? lerpColor(ink, pale, night ? 0.5 : 0.84) : tint(206, night ? 44 : 66, 50);
    const track = night ? light(look, tops[5], 0.4) : single ? ink : deep(look, tint(20, 26, 40), 0.3);

    const PLACE = 4.1 * size;
    const ROW = 2.62 * size;
    const offX = (slideX - 0.5) * PLACE;
    const offY = (slideY - 0.5) * ROW;
    pen.flat(tops[0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const [row0, row1] = [Math.floor((-halfY - offY) / ROW) - 1, Math.ceil((halfY - offY + 2 * size + 1.4) / ROW) + 1];
    const massifAt = (i: number, row: number) => {
      const own = rolls(placeAt(i, row), 14);
      const x = offX + (i + wrap(row, 2) * 0.5) * PLACE + (own[0] - 0.5) * 0.3 * size;
      const y = offY + row * ROW + (own[1] - 0.5) * 0.2 * size;
      const height = own[2] < 0.36 ? 4 : 5;
      const reach = (a: number) => 1 + Math.sin(a * 2 + own[3] * 6) * 0.07 + Math.sin(a * 3 + own[4] * 6) * 0.07 + Math.sin(a * 5 + own[5] * 6) * 0.045;
      /** A place on a step: 1 is its rim, smaller values lie further in */
      const spot = (step: number, a: number, far = 0.88): Dot => {
        const { y: up, wide, tall } = STEPS[step];
        const r = reach(a) * far * size;
        return [x + Math.cos(a) * wide * r, y + up * size + Math.sin(a) * tall * r];
      };
      const mirror = own[6] < 0.5;
      const turn = (a: number) => (mirror ? Math.PI - a : a);
      const last = height - 1;
      const [hx, hy] = spot(last, turn(1.5), 0.2);
      return { own, x, y, height, reach, spot, turn, mirror, low: spot(0, turn(2.5), 0.86), high: spot(1, turn(0.62), 0.86), top: [hx, hy + 0.04] as Dot };
    };
    type Massif = ReturnType<typeof massifAt>;

    /** A dotted path */
    const walk = (points: readonly Dot[]) => {
      const fine = sampleLimb(points, [0], 14);
      let left = 0;
      for (let i = 1; i < fine.length; i++) {
        const [ax, ay] = fine[i - 1];
        const [bx, by] = fine[i];
        const long = Math.hypot(bx - ax, by - ay);
        for (; left < long; left += 0.13) pen.disc(track, mix(ax, bx, left / long), mix(ay, by, left / long), 0.036, 0.03);
        left -= long;
      }
    };

    /** A hut hangs upside down on the lowest cliff */
    const hangs = (i: number, row: number) => wrap(i * 2 + row * 3 + Math.floor(turned * 5), 5) === 0;
    const seen: { i: number; row: number; m: Massif }[] = [];
    for (let row = row0; row <= row1; row++) {
      const [i0, i1] = [Math.floor((-halfX - offX) / PLACE) - 2, Math.ceil((halfX - offX) / PLACE) + 1];
      // Lakes and woods lie between the mountains
      for (let i = i0; i <= i1; i++) {
        const own = rolls(placeAt(i, row, 2), 12);
        const x = offX + (i + wrap(row + 1, 2) * 0.5) * PLACE;
        const y = offY + row * ROW - 1.0 * size;
        // From the mountain on the left to the one on the right
        const [from, to] = [massifAt(i, row - 1), massifAt(i + 1, row - 1)];
        if (own[8] < 0.2 + paths) {
          const [a, b] = [from.spot(0, 0.75, 0.9), to.spot(0, 2.4, 0.9)];
          walk([a, [mix(a[0], b[0], 0.3), a[1] + 0.42 * size], [mix(a[0], b[0], 0.7), b[1] + 0.42 * size], b]);
        }
        if (Math.abs(x) > halfX + 2.4 || hangs(i, row - 1)) continue;
        const bank = Array.from({ length: 9 }, (_, n): Dot => polar(0.62 + own[n] * 0.16, n * 0.698)).map(([a, b]): Dot => [x + a * 1.15 * size, y + b * 0.5 * size]);
        pen.blob(sides[0], bank.map(([a, b]): Dot => [a, b - 0.05]), 0);
        pen.blob(lake, bank);
        for (const [dx, dy] of [[-0.24, -0.06], [0.14, 0.08], [-0.06, 0.18]]) pen.curve(light(look, lake, 0.5), 0.028, [[x + dx - 0.13, y + dy], [x + dx, y + dy - 0.03], [x + dx + 0.13, y + dy]]);
        if (own[9] < hutLife) pen.at(x + 0.1, y + 0.1, 0.5, (p) => {
          p.at(0, -0.06, 1, (q) => drawPerson(q, { ...wearOf(look, wearAt(i, row, 9), lake, kit.colors), hat: 'straw' }, { hip: [0, -0.12], neck: [-0.04, -0.44], hands: [[0.2, -0.3], [0.24, -0.32]], feet: [[0.24, -0.04], [0.28, -0.04]], legs: [-1, -1], face: 1 }));
          p.line(alps.wood, 0.03, [0.2, -0.32], [0.74, -0.78]);
          p.line(pale, 0.018, [0.74, -0.78], [0.8, -0.04]);
          p.form(colorAt(kit, Math.floor(own[10] * 40)), (c) => {
            c.moveTo(-0.6, -0.2);
            c.quadraticCurveTo(0, -0.06, 0.6, -0.2);
            c.quadraticCurveTo(0.44, 0.1, 0.24, 0.1);
            c.lineTo(-0.24, 0.1);
            c.quadraticCurveTo(-0.44, 0.1, -0.6, -0.2);
          });
        }, 0, own[11] < 0.5);
      }
      for (let i = i0; i <= i1; i++) {
        const m = massifAt(i, row);
        seen.push({ i, row, m });
        if (Math.abs(m.x) > halfX + 2.4 * size + 0.6 || m.y - 3.2 * size > halfY + 1) continue;
        const { own, spot, turn, height } = m;
        const life = (step: number, a: number, n: number, far = 0.86) => {
          const luck = rolls(placeAt(i, row, 20 + n), 3);
          const [x, y] = spot(step, turn(a), far);
          if (luck[0] > hutLife) return;
          const k = i * 5 + row * 7 + n * 4 + Math.floor(firstLife * 60);
          pen.at(x, y, 0.56, (p) => {
            shadow(p, 0, 0, 0.5);
            LIFE[wrap(k, LIFE.length)](p, alps, wearOf(look, wearAt(i, row, n), tops[step + 1], kit.colors), k);
          }, 0, luck[1] < 0.5);
        };
        const hut = ([x, y]: Dot, n: number, large = 0.84) => {
          shadow(pen, x, y + 0.01, 0.5 * large);
          pen.at(x, y, large, (p) => drawHut(p, alps, walls[wrap(n + i, 3)], n === 2, n !== 1), 0, own[7 + n] < 0.5);
        };
        const woods = (step: number, a: number, count: number, n: number) => {
          for (let t = 0; t < count; t++) {
            const [r1, r2] = rolls(placeAt(i, row, 40 + n * 5 + t), 2);
            const [x, y] = spot(step, turn(a + (t - (count - 1) / 2) * 0.13), 0.9 + (t % 2) * 0.07 + r1 * 0.02);
            pen.at(x, y, 0.44 + r2 * 0.14, (p) => drawFir(p, alps.wood, fir[0], fir[1], step > 1 ? alps.snow : undefined));
          }
        };

        for (let step = 0; step < height; step++) {
          const { y: up, wide, tall } = STEPS[step];
          const loop = (dy: number) => Array.from({ length: 36 }, (_, n): Dot => {
            const a = (n * TAU) / 36;
            const r = m.reach(a) * size;
            return [m.x + Math.cos(a) * wide * r, m.y + up * size + Math.sin(a) * tall * r + dy];
          });
          const tone = Math.min(5, step + 1 + (step === height - 1 ? 1 : 0));
          // The cliff below the step: its two outlines and the wall between them
          const drop = DROP * size;
          const [upper, lower] = [loop(0), loop(drop)];
          pen.form(sides[tone], (c) => {
            for (let n = 0; n <= 18; n++) c.lineTo(...lower[n]);
            for (let n = 18; n <= 36; n++) c.lineTo(...upper[n % 36]);
            c.closePath();
          });
          if (pen.pixel > 24) for (let n = 1; n < 18; n += 1) pen.line(light(look, sides[tone], 0.2), 0.02, [upper[n][0], upper[n][1] + 0.03], [mix(upper[n][0], lower[n][0], 0.6) + 0.02, upper[n][1] + drop * (0.5 + (n % 3) * 0.16)]);
          pen.form(tops[tone], (c) => {
            upper.forEach((dot) => c.lineTo(...dot));
            c.closePath();
          });
          // A ridge runs down towards us, one side of it in the shade
          pen.at(0, 0, 1, (p) => p.clip((c) => {
            upper.forEach((dot) => c.lineTo(...dot));
            c.closePath();
          }, () => p.flat(withAlpha(ink, night ? 0.16 : 0.07), m.mirror ? m.x : m.x - 4 * size, m.y - 4 * size, 4 * size, 8 * size)));
        }

        // Paths first, then all that stands on the steps, from the back to the front
        if (own[10] < 0.25 + paths) {
          walk([m.low, spot(0, turn(1.9), 0.9), spot(0, turn(1.35), 0.93), spot(1, turn(1.1), 0.9), m.high]);
          walk([m.high, spot(1, turn(1.2), 0.84), spot(2, turn(1.8), 0.84), spot(Math.min(3, height - 1), turn(1.5), 0.9), m.top]);
        }
        woods(2, 2.55, 3, 0);
        hut(m.top, 2, 0.8);
        life(2, 1.0, 1);
        woods(1, 2.75, 3, 1);
        hut(m.high, 1);
        life(1, 1.95, 2);
        woods(0, 0.24, 4, 2);
        hut(m.low, 0);
        life(0, 1.0, 3, 0.86);
        life(0, 1.72, 4, 0.9);
        if (hangs(i, row)) {
          // Nobody knows how this one got there, but the coffee stays in the cup
          const [x, y] = spot(0, turn(1.36), 1.0);
          pen.at(x, y + 0.02, 0.8, (p) => drawHut(p, alps, walls[1], false, false), Math.PI);
        }
      }
    }

    // Ropes from summit to summit, with baskets
    const placeOf = (i: number, row: number) => seen.find((one) => one.i === i && one.row === row)?.m;
    for (const { i, row, m } of seen) {
      const own = rolls(placeAt(i, row, 60), 8);
      const next = [placeOf(i + 1, row), placeOf(wrap(row, 2) ? i + 1 : i, row + 1)];
      next.forEach((other, n) => {
        if (!other || own[n] > 0.15 + paths * [0.8, 0.3][n]) return;
        const [ax, ay] = [m.top[0], m.top[1] - 0.96];
        const [bx, by] = n ? [other.high[0], other.high[1] - 0.8] : [other.top[0], other.top[1] - 0.96];
        const sag = 0.3;
        const at = (t: number): Dot => [mix(ax, bx, t), mix(ay, by, t) + Math.sin(t * Math.PI) * sag];
        pen.curve(night ? pale : ink, 0.03, [0, 0.25, 0.5, 0.75, 1].map(at));
        for (const [x, y] of [at(0), at(1)]) pen.ball(kit.gold, x, y, 0.06, undefined, 0, 0.018);
        for (const [s, t] of (n ? [0.5] : [0.3, 0.66]).entries()) {
          const [x, y] = at(t + (own[2 + s] - 0.5) * 0.12);
          const paint = colorAt(kit, Math.floor(own[4 + s] * 40));
          pen.at(x, y, 0.6, (p) => {
            p.ball(alps.stone, 0, 0, 0.06, undefined, 0, 0.018);
            p.line(alps.wood, 0.03, [-0.26, 0.44], [0, 0.03], [0.26, 0.44]);
            if ((i + row + s) % 2) {
              // Milk
              for (const dx of [-0.13, 0.13]) {
                p.box(light(look, alps.stone, 0.4), dx - 0.1, 0.2, 0.2, 0.3, 0.03);
                p.box(light(look, alps.stone, 0.4), dx - 0.06, 0.12, 0.12, 0.1, 0.02);
              }
            } else {
              // Gossip
              for (const side of [-1, 1]) {
                const wear = wearOf(look, wearAt(i, row, 70 + n * 4 + s * 2 + side), tops[2], kit.colors);
                p.box(wear.top, side * 0.15 - 0.1, 0.34, 0.2, 0.2, 0.06);
                p.at(side * 0.15, 0.24, 0.135, (h) => drawHead(h, wear, -side, side > 0 ? 'open' : 'laugh'), 0, false, 0.16);
              }
            }
            p.poly(paint, [[-0.36, 0.42], [0.36, 0.42], [0.28, 0.76], [-0.28, 0.76]]);
            for (const dy of [0.52, 0.64]) p.line(light(look, paint, 0.45), 0.035, [-0.3, dy], [0.3, dy]);
          });
        }
      });
    }
    ctx.restore();
  },
};
