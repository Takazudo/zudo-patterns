import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'treeSize', label: 'Tree Size', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stories', label: 'Stories', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'listeners', label: 'Listeners', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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
/** On a seat at y = 0 */
const SIT: Pose = { hip: [0, -0.06], neck: [-0.02, -0.41], hands: [[0.22, -0.12], [0.2, -0.16]], feet: [[0.3, 0.32], [0.24, 0.34]], face: 1 };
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

/** Sits and looks at us */
function drawCat(pen: Pen, { look, tint }: Kit, fur: string, mark: string) {
  pen.limb(fur, [[0.2, -0.08], [0.5, -0.1], [0.52, -0.4]], [0.07, 0.07, 0.05]);
  pen.blob(fur, [[-0.28, 0], [-0.26, -0.36], [-0.12, -0.62], [0.12, -0.62], [0.26, -0.36], [0.28, 0]]);
  for (const s of [-1, 1]) pen.poly(fur, [[s * 0.28, -0.8], [s * 0.26, -1.12], [s * 0.05, -0.96]]);
  pen.ball(fur, 0, -0.76, 0.3, 0.25);
  for (const x of [-0.08, 0, 0.08]) pen.line(mark, 0.035, [x, -0.98], [x * 0.8, -0.88]);
  const eye = distinct(fur, [look.ink, look.pale], 90);
  for (const s of [-1, 1]) {
    pen.disc(eye, s * 0.12, -0.78, 0.03, 0.045);
    pen.arc(eye, 0.022, s * 0.045, -0.69, 0.045, 0.1, Math.PI - 0.1);
  }
  pen.disc(tint(350, 62), 0, -0.71, 0.03, 0.022);
  pen.line(deep(look, fur, 0.35), 0.022, [0, -0.02], [0, -0.22]);
}

/** A fish that looks to the right. `kind` changes its form and its pattern. */
function drawFish(pen: Pen, { look }: Kit, body: string, trim: string, kind: number) {
  const tall = [0.2, 0.32, 0.15, 0.26, 0.4, 0.22, 0.12, 0.3][wrap(kind, 8)];
  const points: Dot[] = [[-0.36, 0], [-0.1, -tall], [0.24, -tall * 0.92], [0.5, 0.02], [0.24, tall * 0.86], [-0.1, tall * 0.92]];
  pen.blob(trim, kind % 2 ? [[-0.28, 0], [-0.58, -0.26], [-0.5, 0], [-0.58, 0.26]] : [[-0.28, 0], [-0.5, -0.24], [-0.66, -0.2], [-0.52, 0], [-0.66, 0.2], [-0.5, 0.24]]);
  pen.blob(trim, [[-0.12, -tall * 0.8], [0, -tall - 0.13], [0.2, -tall - 0.1], [0.24, -tall * 0.7]]);
  pen.blob(body, points);
  pen.clip((c) => traceSmooth(c, points), () => {
    const k = wrap(kind, 8);
    if (k === 0) for (const x of [-0.22, -0.08, 0.06]) pen.flat(trim, x, -0.5, 0.06, 1);
    if (k === 1) for (let i = 0; i < 12; i++) pen.disc(trim, -0.26 + (i % 4) * 0.13, -0.2 + Math.floor(i / 4) * 0.18, 0.035);
    if (k === 2) pen.flat(trim, -0.5, -0.035, 0.76, 0.07);
    if (k === 3) for (let i = 0; i < 4; i++) pen.line(trim, 0.035, [-0.3 + i * 0.13, -0.4], [-0.18 + i * 0.13, 0], [-0.3 + i * 0.13, 0.4]);
    if (k === 4) pen.facet(trim, [-0.4, -0.5], [0.0, -0.5], [0.1, 0], [0, 0.5], [-0.4, 0.5]);
    if (k === 5) pen.flat(light(look, body, 0.6), -0.5, 0.05, 0.9, 0.4);
    if (k === 6) for (const x of [-0.24, -0.08, 0.08]) pen.facet(trim, [x, 0], [x + 0.06, -0.08], [x + 0.12, 0], [x + 0.06, 0.08]);
    if (k === 7) for (let i = 0; i < 9; i++) pen.arc(trim, 0.022, -0.22 + (i % 3) * 0.15, -0.16 + Math.floor(i / 3) * 0.16, 0.075, -1.3, 1.3);
    pen.arc(deep(look, body, 0.35), 0.025, 0.12, 0, 0.2, -0.9, 0.9);
  });
  pen.disc(look.pale, 0.35, -0.05, 0.05);
  pen.disc(look.ink, 0.36, -0.05, 0.028);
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

// ── What grows out of the branches. Each story is about 1.8 wide, about its own middle. ─────────

interface Tale {
  stage: Stage;
  /** Three colours that stand out from the leaves and from each other */
  a: string;
  b: string;
  c: string;
  n: number;
}
type Story = (pen: Pen, tale: Tale) => void;

/** Ornament on a flat body */
const dress = (pen: Pen, points: readonly Dot[], draw: () => void) => pen.clip((c) => traceSmooth(c, points), draw);
const dots = (pen: Pen, color: string, r = 0.05, step = 0.2) => {
  for (let i = -5; i <= 5; i++) for (let j = -5; j <= 5; j++) pen.disc(color, (i + (wrap(j, 2) ? 0.5 : 0)) * step, j * step * 0.86, r);
};
const zigzag = (pen: Pen, color: string, y: number, w = 0.06, high = 0.1) => pen.line(color, w, ...Array.from({ length: 21 }, (_, i): Dot => [-1 + i * 0.1, y + (i % 2 ? high : 0)]));
const eye = (pen: Pen, x: number, y: number, r = 0.05) => {
  pen.disc(pen.look.pale, x, y, r * 1.5);
  pen.disc(pen.look.ink, x + r * 0.2, y, r * 0.8);
};
const grin = (pen: Pen, x: number, y: number, r: number) => pen.arc(pen.look.ink, 0.045, x, y, r, 0.3, Math.PI - 0.3);

const STORIES: readonly Story[] = [
  (pen, { stage, a, b, c }) => {
    // A hare rides a lion
    const body: Dot[] = [[-0.72, 0.1], [-0.5, -0.12], [0.2, -0.1], [0.5, 0.1], [0.4, 0.38], [-0.6, 0.38]];
    pen.limb(a, [[-0.66, 0.1], [-0.94, -0.1], [-0.86, -0.4]], [0.05, 0.045, 0.04]);
    pen.disc(b, -0.86, -0.44, 0.1);
    for (const x of [-0.55, -0.32, 0.12, 0.34]) pen.limb(a, [[x, 0.26], [x + 0.03, 0.66]], [0.09, 0.07]);
    pen.blob(a, body);
    dress(pen, body, () => dots(pen, b, 0.045));
    pen.poly(b, Array.from({ length: 22 }, (_, i) => polar(i % 2 ? 0.34 : 0.46, (i / 22) * TAU, 0.56, -0.02)));
    pen.ball(a, 0.56, 0, 0.27, 0.27);
    for (const s of [-1, 1]) eye(pen, 0.56 + s * 0.1, -0.06, 0.035);
    pen.blob(stage.coal, [[0.5, 0.04], [0.62, 0.04], [0.56, 0.11]], 0);
    grin(pen, 0.56, 0.08, 0.1);
    pen.blob(c, [[-0.34, -0.06], [-0.4, -0.42], [-0.16, -0.62], [0.02, -0.36], [0.02, -0.06]]);
    for (const x of [-0.18, -0.04]) pen.limb(c, [[x, -0.72], [x - 0.12, -1.1]], [0.07, 0.04]);
    pen.ball(c, -0.08, -0.66, 0.18, 0.15);
    pen.disc(pen.look.ink, -0.02, -0.68, 0.03);
    pen.limb(c, [[-0.06, -0.36], [0.24, -0.4]], [0.05, 0.04]);
  },
  (pen, { stage, a, b, c }) => {
    // A drum has got legs
    for (const s of [-1, 1]) {
      pen.limb(c, [[s * 0.2, 0.3], [s * 0.42, 0.52], [s * 0.3, 0.8]], [0.07, 0.06, 0.055]);
      pen.limb(c, [[s * 0.28, 0.82], [s * 0.3 + 0.16, 0.82]], [0.06, 0.05]);
      pen.limb(c, [[s * 0.36, -0.2], [s * 0.72, -0.1], [s * 0.78, -0.5]], [0.06, 0.05, 0.05]);
    }
    const body: Dot[] = [[-0.46, -0.52], [0.46, -0.52], [0.36, -0.06], [0.22, 0.42], [-0.22, 0.42], [-0.36, -0.06]];
    pen.blob(a, body);
    dress(pen, body, () => {
      for (const y of [-0.24, 0.12]) pen.flat(b, -0.6, y, 1.2, 0.17);
      zigzag(pen, pen.look.pale, -0.21);
      zigzag(pen, pen.look.pale, 0.15);
    });
    pen.ball(pen.look.pale, 0, -0.54, 0.48, 0.14);
    for (const s of [-1, 1]) eye(pen, s * 0.13, -0.05, 0.05);
    grin(pen, 0, 0.0, 0.1);
    for (const [x, y] of [[-0.42, -0.86], [0.1, -0.98], [0.5, -0.82]]) pen.arc(stage.gold, 0.05, x, y, 0.09, 3.6, 5.8);
  },
  (pen, { a, b, c }) => {
    // The river talks back
    const body: Dot[] = [[-0.9, 0.62], [-0.72, 0.0], [-0.2, -0.62], [0.42, -0.62], [0.68, -0.2], [0.4, 0.04], [0.2, -0.14], [0.02, 0.1], [0.3, 0.44], [0.9, 0.56], [0.7, 0.76], [-0.6, 0.78]];
    pen.blob(a, body);
    dress(pen, body, () => {
      for (let k = 0; k < 5; k++) pen.curve(pen.look.pale, 0.05, [[-0.86 + k * 0.17, 0.74], [-0.6 + k * 0.17, 0.02], [-0.12 + k * 0.1, -0.5 + k * 0.1], [0.36, -0.52 + k * 0.1], [0.6, -0.2]]);
    });
    pen.ball(a, 0.12, -0.36, 0.3, 0.22, 0, 0);
    eye(pen, 0.06, -0.4, 0.06);
    eye(pen, 0.3, -0.38, 0.06);
    pen.blob(c, [[0.42, -0.24], [0.74, -0.34], [0.84, -0.22], [0.74, -0.08], [0.44, -0.12]]);
    pen.at(0.5, 0.42, 0.42, (p) => drawFish(p, { look: pen.look } as Kit, b, c, 3));
    for (const [x, y] of [[-0.62, -0.5], [-0.42, -0.78], [0.7, -0.68]]) pen.blob(a, [[x, y - 0.12], [x + 0.06, y + 0.02], [x, y + 0.08], [x - 0.06, y + 0.02]]);
  },
  (pen, { stage, a, b, c, n }) => {
    // The boy sleeps, and is now in the story
    pen.blob(a, [[-0.9, 0.2], [-0.7, 0.62], [0, 0.78], [0.7, 0.6], [0.94, 0.12], [0.6, 0.3], [0, 0.4], [-0.6, 0.34]]);
    for (const s of [-1, 1]) pen.limb(a, [[s * 0.86, 0.22], [s * 1.0, -0.1]], [0.08, 0.04]);
    const cloth: Dot[] = [[-0.3, 0.02], [0.3, -0.06], [0.78, 0.1], [0.72, 0.34], [0, 0.44], [-0.4, 0.34]];
    const wear = stage.wearAt(n);
    pen.at(-0.44, 0.08, 0.24, (p) => drawHead(p, { ...wear, style: 0, hat: 'none' }, 0, 'sleep'), -0.5, false, 0.1);
    pen.blob(b, cloth);
    dress(pen, cloth, () => { for (let i = 0; i < 7; i++) pen.flat(c, -0.3 + i * 0.18, -0.3, 0.07, 1); });
    pen.limb(wear.skin, [[-0.18, 0.08], [0.1, 0.18]], [0.05, 0.05]);
    for (const [x, y, r] of [[-0.12, -0.34, 0.05], [0.04, -0.52, 0.08], [0.3, -0.76, 0.17]]) pen.disc(pen.look.pale, x, y, r);
  },
  (pen, { stage, a, b, c }) => {
    // The spider has all the threads in its hands
    for (const s of [-1, 1]) for (const k of [0, 1, 2, 3]) pen.limb(a, [[s * 0.2, 0], [s * (0.6 + k * 0.06), -0.5 + k * 0.24], [s * (0.92 - k * 0.12), -0.3 + k * 0.32]], [0.05, 0.045, 0.03]);
    pen.ball(a, 0, 0.12, 0.44, 0.4);
    pen.clip((q) => q.ellipse(0, 0.12, 0.44, 0.4, 0, 0, TAU), () => {
      for (const y of [0.0, 0.2, 0.4]) zigzag(pen, b, y, 0.07);
    });
    pen.ball(a, 0, -0.36, 0.28, 0.24);
    for (const s of [-1, 1]) eye(pen, s * 0.11, -0.38, 0.055);
    grin(pen, 0, -0.3, 0.1);
    pen.blob(c, [[-0.24, -0.56], [-0.18, -0.86], [0.18, -0.86], [0.24, -0.56]]);
    pen.box(c, -0.36, -0.62, 0.72, 0.1, 0.05);
    pen.line(stage.gold, 0.05, [-0.2, -0.66], [0.2, -0.66]);
  },
  (pen, { a, b, c }) => {
    // The tortoise carries the whole village
    for (const x of [-0.44, 0.4]) pen.limb(a, [[x, 0.4], [x + 0.03, 0.68]], [0.12, 0.1]);
    pen.limb(a, [[0.5, 0.3], [0.78, 0.12], [0.88, -0.06]], [0.12, 0.1, 0.13]);
    eye(pen, 0.9, -0.1, 0.04);
    pen.arc(pen.look.ink, 0.035, 0.94, -0.04, 0.09, 0.2, 1.8);
    const shell: Dot[] = [[-0.76, 0.44], [-0.6, 0.02], [0, -0.22], [0.52, 0.02], [0.64, 0.44], [0, 0.5]];
    pen.blob(b, shell);
    dress(pen, shell, () => { for (const x of [-0.5, -0.05, 0.4]) for (const r of [0.2, 0.1]) pen.arc(pen.look.pale, 0.05, x, 0.26, r, 0, TAU); });
    for (const [x, y, s] of [[-0.36, -0.06, 0.9], [0.3, -0.06, 0.8], [-0.03, -0.18, 1.15]]) pen.at(x, y, s, (p) => {
      p.box(p.look.pale, -0.15, -0.24, 0.3, 0.26);
      p.flat(p.look.ink, -0.05, -0.15, 0.1, 0.17);
      p.poly(c, [[-0.24, -0.22], [0, -0.54], [0.24, -0.22]]);
    });
  },
  (pen, { stage, a, b, c }) => {
    // A bird with too many feathers
    for (let k = 0; k < 5; k++) {
      const [x, y] = polar(0.82, 2.5 + k * 0.36, 0.06, 0.1);
      pen.limb(k % 2 ? b : c, [[-0.1, 0.06], [x, y]], [0.09, 0.13]);
      pen.disc(pen.look.pale, x, y, 0.07);
    }
    const body: Dot[] = [[-0.36, 0.1], [0, -0.16], [0.36, -0.1], [0.4, 0.24], [0.1, 0.46], [-0.26, 0.36]];
    for (const x of [0.02, 0.18]) pen.line(stage.gold, 0.055, [x, 0.4], [x + 0.04, 0.76], [x + 0.16, 0.78]);
    pen.blob(a, body);
    dress(pen, body, () => dots(pen, pen.look.pale, 0.04, 0.16));
    pen.limb(a, [[0.28, 0.04], [0.46, -0.3], [0.4, -0.56]], [0.16, 0.1, 0.15]);
    pen.facet(stage.gold, [0.52, -0.64], [0.84, -0.52], [0.52, -0.46]);
    eye(pen, 0.42, -0.6, 0.045);
    pen.poly(stage.gold, [[0.26, -0.68], [0.2, -0.94], [0.32, -0.82], [0.4, -0.98], [0.46, -0.82], [0.58, -0.92], [0.54, -0.68]]);
  },
  (pen, { a, b, c }) => {
    // The snake has told itself into a knot
    const points: Dot[] = [[-0.8, 0.5], [-0.2, 0.62], [0.5, 0.3], [0.4, -0.3], [-0.2, -0.4], [-0.44, 0.1], [0.0, 0.34], [0.6, 0.62], [0.9, 0.3]];
    const wide = [0.04, 0.12, 0.15, 0.15, 0.15, 0.15, 0.15, 0.13, 0.1];
    pen.limb(a, points, wide);
    const band = bandOf(points, wide);
    for (let k = 1; k < 24; k++) pen.poly(k % 2 ? b : c, [band.at(k / 25, -0.7), band.at((k + 0.45) / 25, 0), band.at(k / 25, 0.7), band.at((k - 0.45) / 25, 0)], 0);
    pen.blob(a, [[0.8, 0.36], [0.74, 0.1], [0.9, -0.08], [1.06, 0.1], [1.0, 0.36]]);
    for (const s of [-1, 1]) eye(pen, 0.9 + s * 0.08, 0.12, 0.035);
    pen.curve(pen.look.ink, 0.035, [[0.84, 0.22], [0.9, 0.27], [0.98, 0.22]]);
  },
  (pen, { stage, a, b, c }) => {
    // The crocodile shows all its teeth, the small bird counts them
    pen.limb(a, [[-0.3, 0.2], [-0.7, 0.3], [-0.98, 0.0]], [0.24, 0.14, 0.03]);
    for (const x of [-0.36, 0.1]) pen.limb(a, [[x, 0.3], [x - 0.06, 0.6], [x + 0.1, 0.62]], [0.1, 0.07, 0.06]);
    const body: Dot[] = [[-0.5, 0.1], [-0.1, -0.08], [0.24, -0.02], [0.3, 0.34], [-0.1, 0.46], [-0.5, 0.36]];
    pen.poly(b, Array.from({ length: 11 }, (_, i): Dot => [-0.56 + i * 0.09, (i % 2 ? -0.18 : 0.04) + Math.abs(i - 6) * 0.02]));
    pen.blob(a, body);
    dress(pen, body, () => dots(pen, b, 0.045, 0.17));
    pen.blob(a, [[0.14, 0.12], [0.5, 0.3], [0.98, 0.3], [0.96, 0.44], [0.4, 0.5], [0.14, 0.4]]);
    pen.blob(a, [[0.1, 0.1], [0.2, -0.2], [0.42, -0.24], [0.96, -0.36], [1.0, -0.22], [0.4, 0.08]]);
    for (let i = 0; i < 5; i++) {
      pen.poly(pen.look.pale, [[0.46 + i * 0.1, 0.02 - i * 0.045], [0.54 + i * 0.1, -0.02 - i * 0.045], [0.52 + i * 0.1, 0.12 - i * 0.03]]);
      pen.poly(pen.look.pale, [[0.48 + i * 0.1, 0.32], [0.56 + i * 0.1, 0.32], [0.52 + i * 0.1, 0.18]]);
    }
    eye(pen, 0.28, -0.18, 0.055);
    pen.at(0.72, -0.36, 0.42, (p) => drawBird(p, c, pen.look.pale, stage.gold), 0, true);
  },
  (pen, { stage, a, b, n }) => {
    // The moon has come down to dance
    for (const s of [-1, 1]) {
      pen.limb(b, [[s * 0.2, 0.4], [s * 0.44, 0.6], [s * 0.26 + 0.1, 0.84]], [0.06, 0.055, 0.05]);
      pen.limb(b, [[s * 0.44, 0.0], [s * 0.8, -0.1 * s], [s * 0.86, -0.44 * s]], [0.06, 0.05, 0.045]);
    }
    pen.disc(stage.gold, 0, 0, 0.54);
    pen.form(a, (q) => {
      q.arc(0, 0, 0.54, 1.35, 4.95);
      q.quadraticCurveTo(-0.34, 0, 0.118, 0.527);
    });
    for (const s of [-1, 1]) pen.arc(pen.look.ink, 0.045, s * 0.16 + 0.06, -0.06, 0.08, Math.PI + 0.2, TAU - 0.2);
    grin(pen, 0.06, 0.06, 0.18);
    for (const [k, [x, y]] of ([[-0.72, -0.62], [0.66, 0.62], [0.2, -0.82]] as const).entries()) {
      pen.poly(pen.look.pale, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.05 : 0.12, i * 0.628 + n + k, x, y)), 0.015);
    }
  },
  (pen, { stage, a, b, c }) => {
    // The antelope wears the whole sky on its horns
    for (const x of [-0.44, -0.3, 0.16, 0.3]) pen.limb(a, [[x, 0.2], [x + 0.04, 0.8]], [0.07, 0.035]);
    const body: Dot[] = [[-0.56, 0.02], [-0.2, -0.04], [0.26, -0.12], [0.42, 0.12], [0.2, 0.34], [-0.44, 0.32]];
    pen.blob(a, body);
    dress(pen, body, () => { for (let i = 0; i < 8; i++) pen.line(b, 0.06, [-0.6 + i * 0.14, -0.2], [-0.5 + i * 0.14, 0.14], [-0.6 + i * 0.14, 0.5]); });
    pen.limb(a, [[0.26, 0.04], [0.48, -0.32]], [0.14, 0.09]);
    pen.blob(a, [[0.4, -0.46], [0.56, -0.44], [0.86, -0.18], [0.74, -0.1], [0.46, -0.24]]);
    pen.disc(pen.look.ink, 0.6, -0.34, 0.035);
    for (const k of [0, 1]) pen.limb(c, [[0.46 + k * 0.06, -0.44], [0.3 + k * 0.24, -0.72], [0.4 + k * 0.32, -1.0]], [0.05, 0.045, 0.02]);
    for (const [x, y] of [[0.22, -0.7], [0.4, -1.04], [0.76, -1.02], [0.62, -0.72], [0.02, -0.52]]) pen.disc(stage.gold, x, y, 0.06);
  },
];

// ── The tree ─────────

/** Middle of each story, seen from the foot of the trunk */
const PERCHES: readonly Dot[] = [[-2.5, -2.55], [-1.12, -3.75], [1.12, -3.75], [2.5, -2.55]];

const LEAVES: readonly (readonly [number, number, number])[] = [[-0.72, 0.12, 0.42], [-0.62, -0.42, 0.42], [-0.12, -0.72, 0.46], [0.46, -0.6, 0.44], [0.8, -0.1, 0.42], [0.52, 0.42, 0.42], [-0.2, 0.5, 0.44]];

function baobab(pen: Pen, stage: Stage, bark: string, leaf: string, n: number, open: readonly boolean[], order: readonly number[], first: number) {
  const { look } = stage;
  const dark = deep(look, bark, 0.24);
  for (const [k, [x, y]] of PERCHES.entries()) pen.limb(k % 2 ? bark : dark, [[x * 0.14, -1.7], [x * 0.42, -2.36 - (k === 1 || k === 2 ? 0.3 : 0)], [x * 0.86, y + 0.5]], [0.42, 0.26, 0.1]);
  pen.limb(bark, [[0, -1.8], [0.05, -2.7], [-0.1, -3.2]], [0.34, 0.17, 0.05]);
  pen.form(bark, (c) => {
    c.moveTo(-1.62, 0.1);
    c.bezierCurveTo(-0.92, -0.1, -1.24, -1.1, -0.86, -2.02);
    c.quadraticCurveTo(0, -2.3, 0.86, -2.02);
    c.bezierCurveTo(1.24, -1.1, 0.92, -0.1, 1.62, 0.1);
    c.quadraticCurveTo(1.1, 0.16, 0.9, 0.06);
    c.quadraticCurveTo(0, 0.26, -0.9, 0.06);
    c.quadraticCurveTo(-1.1, 0.16, -1.62, 0.1);
  });
  for (const x of [-0.72, -0.36, 0.02, 0.4, 0.74]) pen.curve(dark, 0.04, [[x * 1.14, -0.06], [x * 1.02, -0.8], [x * 0.92, -1.86]]);
  // Bands that were painted long ago
  pen.clip((c) => {
    c.moveTo(-1.62, 0.1);
    c.bezierCurveTo(-0.92, -0.1, -1.24, -1.1, -0.86, -2.02);
    c.lineTo(0.86, -2.02);
    c.bezierCurveTo(1.24, -1.1, 0.92, -0.1, 1.62, 0.1);
  }, () => {
    const [one, two] = [stage.on(bark, n), stage.on(bark, n + 2)];
    pen.limb(one, [[-1.2, -1.44], [0, -1.3], [1.2, -1.44]], [0.15, 0.15, 0.15]);
    for (let i = 0; i < 12; i++) pen.poly(distinct(one, [look.pale, look.ink]), [[-1.14 + i * 0.2, -1.32 + Math.abs(i - 5.5) * -0.02], [-1.04 + i * 0.2, -1.52 + Math.abs(i - 5) * -0.012], [-0.94 + i * 0.2, -1.32 + Math.abs(i - 4.5) * -0.02]], 0);
    for (let i = 0; i < 9; i++) pen.disc(two, -1.0 + i * 0.25, -0.98 - (i - 4) ** 2 * 0.008, 0.07);
  });
  for (const [k, [x, y]] of PERCHES.entries()) pen.at(x, y, 1, (p) => {
    const crown = lerpColor(leaf, k % 2 ? look.pale : look.ink, 0.06);
    for (const [lx, ly, r] of LEAVES) p.disc(crown, lx * 1.12, ly * 1.02, r + 0.03);
    for (const [lx, ly, r] of LEAVES) p.disc(crown, lx * 1.12, ly * 1.02, r, undefined);
    p.ball(crown, 0, 0, 0.98, 0.84, 0, 0);
    for (const [lx, ly, r] of LEAVES) p.arc(light(look, crown, 0.22), 0.04, lx * 1.14, ly * 1.04, r * 0.72, Math.atan2(ly, lx) - 0.7, Math.atan2(ly, lx) + 0.7);
    if (!open[k]) return;
    const which = order[wrap(first + k, STORIES.length)];
    const a = distinct(crown, [stage.at(which * 2 + n), stage.gold, look.pale, look.ink], 105);
    const b = distinct(a, [stage.at(which + n + 3), stage.coal, look.pale], 100);
    p.at(0, 0.02, 0.88, (q) => STORIES[which](q, { stage, a, b, c: distinct(crown, [stage.at(which + n + 1), look.pale, stage.gold].filter((color) => color !== a), 95), n: n + k }), 0, x > 0);
  });
}

// ── Round the fire ─────────

/** It listens as well */
function fire(pen: Pen, stage: Stage) {
  const { look } = stage;
  for (const [a, b] of [[-0.42, 0.3], [0.42, -0.3]]) pen.limb(stage.brown, [[a, 0.08], [b, -0.08]], [0.08, 0.07]);
  pen.blob(stage.red, [[-0.4, 0], [-0.46, -0.42], [-0.28, -0.8], [-0.2, -0.5], [0.02, -1.12], [0.18, -0.62], [0.36, -0.84], [0.46, -0.36], [0.36, 0], [0, 0.08]]);
  pen.blob(stage.gold, [[-0.26, 0], [-0.3, -0.34], [-0.14, -0.4], [0.02, -0.74], [0.16, -0.42], [0.3, -0.32], [0.26, 0], [0, 0.05]]);
  for (const s of [-1, 1]) pen.disc(look.ink, s * 0.11 + 0.02, -0.26, 0.036, 0.055);
  pen.arc(look.ink, 0.035, 0.02, -0.2, 0.08, 0.2, Math.PI - 0.2);
  for (const [x, y] of [[-0.3, -1.06], [0.22, -1.2], [0.42, -1.04]]) pen.disc(stage.gold, x, y, 0.04);
}

/** On the ground, with crossed legs under the cloth */
function sitter(pen: Pen, stage: Stage, wear: Wear, x: number, y: number, size: number, pose: Partial<Pose>, mirror: boolean, extra: Extras = {}) {
  pen.at(x, y, size, (p) => {
    p.ball(withAlpha(stage.look.ink, 0.22), 0, 0.03, 0.36, 0.07, 0, 0);
    const lap: Dot[] = [[-0.36, 0.05], [-0.33, -0.04], [-0.15, -0.16], [-0.08, -0.25], [0.09, -0.25], [0.16, -0.16], [0.34, -0.04], [0.37, 0.05], [0, 0.07]];
    drawPerson(p, { ...wear, legs: 'bare' }, { hip: [0, -0.12], neck: [0, -0.46], hands: [[-0.17, -0.12], [0.2, -0.14]], feet: [[-0.2, 0], [0.2, 0]], face: 1, ...pose }, extra);
    p.blob(wear.low, lap);
    p.clip((c) => traceSmooth(c, lap), () => {
      if (wear.cloth % 2) for (let i = 0; i < 7; i++) p.line(wear.trim, 0.03, [-0.32 + i * 0.1, 0.06], [-0.28 + i * 0.1, -0.2]);
      else for (let i = 0; i < 9; i++) p.disc(wear.trim, -0.28 + i * 0.07, i % 2 ? -0.1 : 0.0, 0.022);
    });
    for (const s of [-1, 1]) p.ball(wear.skin, s * 0.14, 0.045, 0.06, 0.03);
  }, 0, mirror);
}

// scheme-mode: semantic — night sky and ground from bg and the darkest tones, foregrounds for stories and cloth
export const baobabStoryNight: PatternGenerator = {
  name: 'baobab-story-night',
  displayName: 'Baobab Story Night',
  description:
    'Under the old baobab a grandmother tells stories, and each one grows out of the branches: a hare rides a lion, a drum has legs, a river talks back, a boy has fallen asleep and is now in the story, and the fire listens.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const treeSize = getParam(options, paramDefs, 'treeSize');
    const stories = getParam(options, paramDefs, 'stories');
    const listeners = getParam(options, paramDefs, 'listeners');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.142, 26);
    const [slideX, slideY, first, dusk] = rolls(forkRand(rand), 4);
    const stage = stageFor(ctx, options, colors, unit, 0.026);
    const { pen, halfX, halfY, look, tint, own: rollAt } = stage;
    const { ink, pale, single, night } = look;

    const PLACE = 6.7;
    const ROW = 5.9;
    const [offX, offY] = [(slideX - 0.5) * PLACE, (slideY - 0.5) * ROW];
    const order = orderOf(STORIES.length, first);
    const hue = pick([228, 268, 205], dusk);
    const skies = [0, 1].map((k) => (single ? lerpColor(ink, pale, 0.12 + k * 0.05) : lerpColor(tint(hue + k * 24, night ? 22 : 30, 42), ink, 0.12)));
    const soil = single ? lerpColor(ink, pale, 0.3) : tint(pick([14, 338, 30], dusk), night ? 28 : 36, 40);
    const leaf = single ? lerpColor(ink, pale, 0.4) : tint(168, night ? 38 : 40, 34);
    const barks = [24, 350, 285].map((h, k) => (single ? lerpColor(ink, pale, 0.52 + k * 0.05) : tint(h, 50 + k * 2, 26)));
    pen.flat(skies[0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (const row of placesIn(halfY, offY, ROW, 5)) {
      const y = offY + row * ROW;
      const shift = offX + wrap(row, 2) * PLACE * 0.5;
      const sky = skies[wrap(row, 2)];
      const edge = (x: number, k: number) => y + Math.sin(x * 0.8 + row * 1.7 + k) * 0.14;
      const strip = (color: string, top: number, bottom: number, k: number) => pen.form(color, (c) => {
        for (let x = -halfX - 0.6; x < halfX + 0.9; x += 0.3) c.lineTo(x, edge(x, k) + top);
        c.lineTo(halfX + 0.9, y + bottom);
        c.lineTo(-halfX - 0.6, y + bottom);
        c.closePath();
      });
      strip(sky, -4.35, 0, 2);
      for (const i of placesIn(halfX, offX, 0.9, 0.3)) {
        const own = rollAt(4, i, row, 5);
        const [x, up] = [offX + (i + own[0]) * 0.9, -4.05 + own[1] * 2.6];
        pen.disc(lerpColor(sky, stage.gold, 0.5 + own[2] * 0.4), x, y + up, 0.025 + own[3] * 0.03);
      }
      strip(soil, -0.22, 1.7, 0);
      const seen = placesIn(halfX, shift, PLACE, 3.8);
      for (const i of seen) {
        const own = rollAt(8, i, row);
        const [x, n] = [shift + i * PLACE, i * 5 + row * 3];
        // The light of the fire
        for (const [r, by] of [[2.5, 0.12], [1.7, 0.26]] as const) pen.ball(lerpColor(soil, stage.gold, by), x + 1.55, y + 0.62, r, r * 0.3, 0, 0);
        const open = PERCHES.map((_, k) => own[k] < stories || k === wrap(i, 4));
        pen.at(x, y, treeSize, (p) => baobab(p, stage, barks[wrap(n, 3)], leaf, n, open, order, i * 4 + row * 7));
      }
      for (const i of seen) {
        const [x, n] = [shift + i * PLACE, i * 13 + row * 7];
        const own = rollAt(14, i, row, 3);
        const place = (k: number): Dot => (k < 6 ? [-2.95 + k * 0.98, 0.34 + (k % 2) * 0.1] : [-3.1 + (k - 6) * 0.86, 1.02 + (k % 2) * 0.1]);
        const back = [0, 1, 2, 3, 4, 5].filter((k) => k !== 3);
        const wearOfAge = (k: number): Wear => {
          const wear = stage.wearAt(n + k, soil);
          const age = wrap(k * 3 + n, 5);
          return { ...wear, child: age === 1 || age === 3, cloth: 1 + wrap(k + n, 4), hair: age === 4 ? lerpColor(ink, pale, 0.68) : wear.hair, hat: age === 0 ? 'turban' : age === 2 ? 'scarf' : 'none' };
        };
        const listen = (k: number) => {
          if (own[k] > listeners) return;
          const [px, py] = place(k);
          const wear = wearOfAge(k);
          const mood = pick(['smile', 'open', 'laugh', 'smile', 'sleep'] as const, own[(k + 5) % 14]);
          sitter(pen, stage, wear, x + px, y + py, wear.child ? 1.0 : 1.24, { mood, nod: mood === 'sleep' ? 0.35 : -0.14, hands: mood === 'open' ? [[0.1, -0.32], [0.16, -0.3]] : [[-0.17, -0.12], [0.2, -0.14]] }, px > 1.2);
        };
        for (const k of back) listen(k);
        pen.at(x + 1.5, y + 0.92, 0.86, (p) => fire(p, stage));
        // The grandmother on her stool
        pen.at(x + 0.42, y + 0.86, 1, (p) => {
          p.box(stage.brown, -0.26, -0.3, 0.52, 0.12, 0.05);
          for (const s of [-1, 1]) p.limb(stage.brown, [[s * 0.14, -0.2], [s * 0.2, 0.02]], [0.05, 0.05]);
        });
        const granny = stage.wearAt(n + 40, soil);
        person(pen, { ...granny, hair: lerpColor(ink, pale, 0.76), hat: 'turban', legs: 'skirt', cloth: 2 + wrap(n, 3), style: 2, build: 1.25, specs: stage.gold }, x + 0.42, y + 0.6, 1.34, posed(SIT, { hands: ([[[0.36, -0.62], [-0.26, -0.7]], [[0.42, -0.36], [0.3, -0.62]], [[0.22, -0.76], [0.3, -0.2]]] as const)[wrap(n, 3)], arms: [1, wrap(n, 3) ? 1 : -1], mood: 'open' }));
        for (const k of [6, 7, 8, 9, 10, 11, 12, 13].filter((q) => q !== 10 && q !== 11)) listen(k);
        const pet = wrap(n, 3);
        if (own[2] < 0.75) pen.at(x + 2.35, y + 1.2, 0.6, (p) => (pet === 0 ? drawGoat(p, stage, pale) : pet === 1 ? drawCat(p, stage, stage.gold, stage.brown) : drawHen(p, stage, pale)), 0, true);
      }
    }
    ctx.restore();
  },
};
