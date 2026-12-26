import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'caveSize', label: 'Cave size', type: 'slider', min: 0.7, max: 1.3, step: 0.05, defaultValue: 1 },
  { key: 'glow', label: 'Glow', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  { key: 'boats', label: 'Boats', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.7 }),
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

function drawDog(pen: Pen, fur: string, dark: string, collar: string, sits = false) {
  const { look } = pen;
  if (sits) {
    pen.limb(fur, [[-0.26, -0.1], [-0.46, -0.16], [-0.54, -0.36]], [0.05, 0.05, 0.03]);
    pen.form(fur, (c) => {
      c.moveTo(-0.34, 0);
      c.bezierCurveTo(-0.42, -0.4, -0.06, -0.46, 0, -0.74);
      c.lineTo(0.24, -0.74);
      c.quadraticCurveTo(0.3, -0.36, 0.24, 0);
      c.closePath();
    });
  } else {
    pen.limb(fur, [[-0.42, -0.5], [-0.6, -0.66], [-0.62, -0.84]], [0.05, 0.045, 0.025]);
    for (const [x, to] of [[-0.34, -0.46], [0.24, 0.36]]) pen.limb(deep(look, fur, 0.22), [[x, -0.36], [to, 0]], [0.08, 0.05]);
    pen.blob(fur, [[-0.46, -0.56], [0, -0.56], [0.36, -0.66], [0.4, -0.36], [0.02, -0.28], [-0.42, -0.28]]);
    for (const [x, to] of [[-0.32, -0.24], [0.28, 0.18]]) pen.limb(fur, [[x, -0.38], [to, 0]], [0.085, 0.05]);
  }
  const [hx, hy] = sits ? [0.14, -0.86] : [0.46, -0.82];
  pen.line(collar, 0.07, [hx - 0.16, hy + 0.18], [hx + 0.06, hy + 0.2]);
  pen.blob(fur, [[hx - 0.2, hy - 0.12], [hx, hy - 0.22], [hx + 0.16, hy - 0.1], [hx + 0.42, hy - 0.02], [hx + 0.42, hy + 0.1], [hx + 0.1, hy + 0.18], [hx - 0.18, hy + 0.12]]);
  pen.ball(dark, hx + 0.42, hy, 0.05, 0.04, 0, 0);
  pen.disc(dark, hx + 0.1, hy - 0.06, 0.028, 0.036);
  pen.limb(deep(look, fur, 0.4), [[hx - 0.1, hy - 0.14], [hx - 0.2, hy + 0.04], [hx - 0.16, hy + 0.2]], [0.05, 0.075, 0.05]);
}

interface Show {
  look: Look;
  colors: readonly string[];
  air: string;
  gold: string;
  red: string;
  brown: string;
  steel: string;
  coal: string;
}

type Party = (pen: Pen, show: Show, wear: (j: number) => Wear, tone: string, second: string) => void;

/** One boat place is this wide, and two rivers are this far apart */
const PLACE = 3.5;
const ROW = 4.25;

/** Fingers of an open hand; the pen stands at the hand */
const palm = (skin: string, turn = 0) => (pen: Pen) => pen.at(0, 0, 1, (p) => {
  for (const a of [-0.75, -0.25, 0.22, 0.62]) p.limb(skin, [[Math.sin(a) * 0.02, -Math.cos(a) * 0.02], [Math.sin(a) * 0.075, -Math.cos(a) * 0.075]], [0.013, 0.011], 0.014);
  p.disc(skin, 0, 0, 0.03);
}, turn);

/** Someone who sits in a boat and looks up. `lift` puts the hands up. */
function drawGuest(pen: Pen, wear: Wear, x: number, face: -1 | 0 | 1, lift: number, mood: Mood = 'open', extra: Extras = {}, size = 1.34) {
  const way = face || 1;
  const hands: [Dot, Dot] = face === 0
    ? [mix2([-0.13, -0.24], [-0.27, -0.72], lift), mix2([0.13, -0.24], [0.27, -0.7], lift)]
    : [mix2([way * 0.2, -0.22], [way * 0.32, -0.7], lift), mix2([way * 0.16, -0.2], [way * 0.14, -0.82], lift)];
  const open = lift > 0.5;
  pen.at(x, 0.02, size, (p) => drawPerson(p, wear, {
    hip: [0, -0.14],
    neck: [face * -0.03, -0.46],
    hands,
    feet: [[way * 0.3, 0.05], [way * 0.34, 0.05]],
    face,
    nod: face * -0.5,
    mood,
    arms: face === 0 ? [-1, 1] : [way, way],
  }, { held: open ? [palm(wear.skin, face === 0 ? -0.4 : way * 0.5), palm(wear.skin, face === 0 ? 0.4 : way * 0.1)] : undefined, ...extra }));
}

const mix2 = (a: Dot, b: Dot, t: number): Dot => between(a, b, t);

/** The side of a boat. Bow and stern rise by `curl`, the ends are cut off when `square`. */
function drawHull(pen: Pen, tone: string, trim: string, half: number, curl: number, square = 0) {
  const { look } = pen;
  const side = (c: Ctx) => {
    c.moveTo(-half, -0.24 - curl);
    c.quadraticCurveTo(-half * 0.6, -0.22, 0, -0.22);
    c.quadraticCurveTo(half * 0.6, -0.22, half, -0.24 - curl);
    c.quadraticCurveTo(half * (0.94 + square * 0.02), 0.02, half * (0.74 + square * 0.12), 0.14);
    c.lineTo(-half * (0.74 + square * 0.12), 0.14);
    c.quadraticCurveTo(-half * (0.94 + square * 0.02), 0.02, -half, -0.24 - curl);
    c.closePath();
  };
  pen.form(tone, side);
  pen.clip(side, () => {
    pen.curve(trim, 0.07, [[-half * 1.05, -0.16 - curl * 1.1], [-half * 0.55, -0.135], [0, -0.125], [half * 0.55, -0.135], [half * 1.05, -0.16 - curl * 1.1]]);
    pen.curve(deep(look, tone, 0.3), 0.04, [[-half, 0.02 - curl * 0.5], [-half * 0.5, 0.03], [half * 0.5, 0.03], [half, 0.02 - curl * 0.5]]);
  });
}

/** The far side of a boat, behind the guests */
function drawInside(pen: Pen, tone: string, half: number, curl: number) {
  pen.form(deep(pen.look, tone, 0.45), (c) => {
    c.moveTo(-half, -0.24 - curl);
    c.quadraticCurveTo(-half * 0.5, -0.34, 0, -0.33);
    c.quadraticCurveTo(half * 0.5, -0.34, half, -0.24 - curl);
    c.quadraticCurveTo(0, 0, -half, -0.24 - curl);
  });
}

const PARTIES: readonly Party[] = [
  // A quiet guide with a pole, two guests with open hands
  (pen, show, wear, tone, second) => {
    const { look, brown, gold } = show;
    drawInside(pen, tone, 1.5, 0.05);
    const guide = { ...wear(0), hat: 'straw' as Hat, hatColor: gold, legs: 'trousers' as const };
    pen.line(brown, 0.05, [-1.33, -1.86], [-1.12, 0.6]);
    pen.at(-1.02, -0.12, 1.34, (p) => drawPerson(p, guide, { hip: [0, -0.42], neck: [0.03, -0.75], hands: [[0.12, -0.84], [-0.18, -0.6]], feet: [[-0.07, 0], [0.12, 0]], face: 1, mood: 'shut', arms: [-1, -1] }));
    drawGuest(pen, wear(1), -0.1, 1, 1);
    drawGuest(pen, wear(2), 0.8, 0, 0.9, 'laugh');
    drawHull(pen, tone, second, 1.5, 0.05, 1);
    pen.line(look.pale, 0.02, [1.2, -0.12], [1.32, -0.13]);
  },
  // A child has something to whisper
  (pen, show, wear, tone, second) => {
    drawInside(pen, tone, 1.4, 0.16);
    const small = { ...wear(0), child: true, hat: 'bobble' as Hat };
    const big = { ...wear(1), style: 0, hat: 'none' as Hat };
    pen.at(-0.36, 0.02, 1.36, (p) => drawPerson(p, big, { hip: [0, -0.14], neck: [0.06, -0.46], hands: [[-0.2, -0.24], [-0.14, -0.2]], feet: [[-0.2, 0.05], [-0.2, 0.05]], face: -1, nod: 0.2, mood: 'smile' }));
    pen.at(0.22, 0.02, 1.3, (p) => drawPerson(p, small, { hip: [0.02, -0.16], neck: [-0.08, -0.43], hands: [[-0.27, -0.44], [-0.25, -0.52]], feet: [[0.14, 0.05], [0.14, 0.05]], face: -1, nod: 0.12, mood: 'open', arms: [1, 1] }));
    drawGuest(pen, wear(2), 0.95, 1, 0.2, 'smile');
    drawHull(pen, tone, second, 1.4, 0.16);
  },
  // One lies in a round boat and has the best view, the cat has the second best
  (pen, show, wear, tone, second) => {
    const { look, coalFur } = { ...show, coalFur: show.steel };
    drawInside(pen, tone, 1.15, 0.03);
    const me = { ...wear(0), hat: 'none' as Hat, legs: 'trousers' as const };
    pen.at(-0.1, -0.3, 1.36, (p) => drawPerson(p, me, { hip: [0.18, -0.02], neck: [-0.14, -0.12], hands: [[-0.34, -0.16], [-0.36, -0.12]], feet: [[0.62, -0.1], [0.66, -0.02]], legs: [-1, -1], arms: [-1, -1], face: 1, nod: -0.55, mood: 'smile' }));
    pen.at(-0.98, -0.24, 0.62, (p) => drawCat(p, coalFur, deep(look, coalFur, 0.6), 'sit'));
    drawHull(pen, tone, second, 1.15, 0.03, 0);
    for (let i = 0; i < 9; i++) pen.line(deep(look, tone, 0.35), 0.025, [-0.92 + i * 0.23, -0.07], [-0.86 + i * 0.215, 0.1]);
  },
  // The oars rest, and grandmother wants to catch a light
  (pen, show, wear, tone, second) => {
    const { brown, look } = show;
    drawInside(pen, tone, 1.45, 0.14);
    const rower = { ...wear(0), sleeve: 0.45 };
    pen.at(-0.5, 0.02, 1.36, (p) => drawPerson(p, rower, { hip: [0, -0.14], neck: [-0.05, -0.47], hands: [[0.17, -0.3], [0.2, -0.25]], feet: [[0.3, 0.1], [0.34, 0.1]], face: 1, nod: -0.3, mood: 'smile' }));
    drawGuest(pen, { ...wear(1), hair: lerpColor(look.ink, look.pale, 0.82), hat: 'scarf', style: 0, legs: 'skirt' }, 0.62, -1, 1, 'laugh');
    drawHull(pen, tone, second, 1.45, 0.14);
    pen.line(brown, 0.05, [-0.24, -0.36], [-1.15, 0.05]);
    pen.limb(light(look, brown, 0.3), [[-1.0, -0.01], [-1.36, 0.16]], [0.03, 0.08]);
    pen.ball(rower.skin, -0.23, -0.34, 0.05);
  },
  // A long canoe, a finger that points and a dog that says nothing
  (pen, show, wear, tone, second) => {
    const { look, brown, red } = show;
    drawInside(pen, tone, 1.55, 0.3);
    drawGuest(pen, wear(0), -0.82, 1, 0.1, 'smile');
    pen.at(-0.08, 0.02, 1.34, (p) => drawPerson(p, wear(1), { hip: [0, -0.14], neck: [-0.03, -0.46], hands: [[0.16, -0.24], [0.27, -0.72]], feet: [[0.3, 0.1], [0.34, 0.1]], face: 1, nod: -0.5, mood: 'open' }, { held: [null, (h) => h.limb(wear(1).skin, [[0.01, -0.01], [0.05, -0.075]], [0.014, 0.011], 0.014)] }));
    const fur = distinct(show.air, [light(look, brown, 0.4), brown, look.pale], 70);
    pen.at(0.72, -0.08, 0.72, (p) => drawDog(p, fur, deep(look, fur, 0.6), red, true), -0.16);
    drawHull(pen, tone, second, 1.55, 0.3);
  },
  // A raft on barrels has room for a wheelchair
  (pen, show, wear, tone, second) => {
    const { look, brown, steel, coal } = show;
    for (const x of [-1.0, 0, 1.0]) {
      pen.box(tone, x - 0.36, -0.1, 0.72, 0.3, 0.14);
      for (const dx of [-0.16, 0.16]) pen.line(deep(look, tone, 0.4), 0.035, [x + dx, -0.08], [x + dx, 0.18]);
    }
    pen.box(light(look, brown, 0.25), -1.5, -0.2, 3, 0.13, 0.03);
    for (let i = 1; i < 8; i++) pen.line(deep(look, brown, 0.2), 0.02, [-1.5 + i * 0.375, -0.18], [-1.5 + i * 0.375, -0.09]);
    const friend = { ...wear(0), legs: 'trousers' as const };
    pen.at(-0.72, -0.2, 1.34, (p) => drawPerson(p, friend, { hip: [0, -0.42], neck: [-0.02, -0.75], hands: [[0.26, -0.5], [-0.18, -0.98]], feet: [[-0.07, 0], [0.1, 0]], face: 1, nod: -0.5, mood: 'smile', arms: [1, -1] }, { held: [null, palm(friend.skin, -0.3)] }));
    pen.line(steel, 0.05, [-0.42, -0.9], [-0.28, -0.86], [-0.22, -0.52]);
    const guest = { ...wear(1), legs: 'trousers' as const };
    pen.at(-0.06, -0.2, 1.34, (p) => drawPerson(p, guest, { hip: [0, -0.3], neck: [-0.03, -0.62], hands: [[0.33, -0.76], [0.16, -0.92]], feet: [[0.28, -0.04], [0.32, -0.04]], face: 1, nod: -0.5, mood: 'laugh' }, { held: [palm(guest.skin, 0.4), palm(guest.skin, 0.1)] }));
    pen.stroke(coal, 0.07, (c) => c.ellipse(-0.06, -0.46, 0.25, 0.25, 0, 0, TAU));
    pen.stroke(second, 0.03, (c) => { for (let i = 0; i < 4; i++) { const a = i * 0.785; c.moveTo(-0.06 - Math.cos(a) * 0.22, -0.46 - Math.sin(a) * 0.22); c.lineTo(-0.06 + Math.cos(a) * 0.22, -0.46 + Math.sin(a) * 0.22); } });
    pen.disc(steel, -0.06, -0.46, 0.05);
    pen.stroke(coal, 0.04, (c) => c.ellipse(0.34, -0.27, 0.07, 0.07, 0, 0, TAU));
    // Somebody lets the legs hang
    pen.at(1.02, -0.2, 1.3, (p) => drawPerson(p, wear(2), { hip: [0, -0.06], neck: [-0.05, -0.38], hands: [[-0.16, -0.04], [-0.18, -0.02]], feet: [[0.28, 0.16], [0.36, 0.13]], legs: [-1, -1], face: 1, nod: -0.4, mood: 'smile' }));
  },
  // Two in a tub, back to back under one blanket
  (pen, show, wear, tone, second) => {
    const { look } = show;
    drawInside(pen, tone, 1.05, 0.02);
    for (const [j, way] of [[0, -1], [1, 1]] as const) pen.at(way * 0.24, 0.02, 1.36, (p) => drawPerson(p, wear(j), { hip: [way * 0.02, -0.16], neck: [way * -0.02, -0.54], hands: [[way * 0.14, -0.26], [way * 0.12, -0.24]], feet: [[way * 0.2, 0.1], [way * 0.2, 0.1]], face: way, nod: way * -0.45, mood: j ? 'smile' : 'open' }));
    const wool = distinct(tone, [light(look, second, 0.3), look.pale, second], 90);
    const cloth: Dot[] = [[-0.44, -0.5], [0, -0.56], [0.44, -0.5], [0.72, -0.2], [0.66, 0.02], [-0.66, 0.02], [-0.72, -0.2]];
    pen.blob(wool, cloth);
    pen.clip((c) => traceSmooth(c, cloth), () => {
      for (const [i, y] of [-0.4, -0.26, -0.12].entries()) pen.curve(i === 1 ? show.red : deep(look, second, 0.1), 0.055, [[-0.9, y + 0.14], [-0.3, y - 0.04], [0.3, y - 0.04], [0.9, y + 0.14]]);
    });
    drawHull(pen, tone, second, 1.05, 0.02, 1);
    for (const x of [-0.6, -0.2, 0.2, 0.6]) pen.line(deep(look, tone, 0.3), 0.025, [x, -0.05], [x * 0.94, 0.12]);
  },
  // An umbrella upside down catches every light that falls
  (pen, show, wear, tone, second) => {
    const { look, brown, red } = show;
    drawInside(pen, tone, 1.4, 0.1);
    drawGuest(pen, wear(0), -0.7, 1, 0.15, 'smile');
    const one = wear(1);
    pen.at(0.2, 0.02, 1.36, (p) => drawPerson(p, one, { hip: [0, -0.14], neck: [-0.03, -0.46], hands: [[0.24, -0.54], [0.24, -0.46]], feet: [[0.3, 0.1], [0.34, 0.1]], face: 1, nod: -0.4, mood: 'laugh' }));
    pen.line(brown, 0.045, [0.52, -0.42], [0.62, -1.1]);
    pen.at(0.62, -1.08, 1, (p) => {
      p.form(red, (c) => {
        c.moveTo(-0.62, -0.42);
        c.bezierCurveTo(-0.5, 0.1, 0.5, 0.1, 0.62, -0.42);
        c.quadraticCurveTo(0.42, -0.34, 0.22, -0.42);
        c.quadraticCurveTo(0, -0.34, -0.22, -0.42);
        c.quadraticCurveTo(-0.42, -0.34, -0.62, -0.42);
      });
      for (const s of [-1, 1]) p.curve(deep(look, red, 0.4), 0.025, [[0, -0.03], [s * 0.16, -0.16], [s * 0.22, -0.4]]);
      for (const [x, y] of [[-0.3, -0.5], [0.05, -0.56], [0.3, -0.49]]) { p.disc(withAlpha(show.gold, 0.35), x, y, 0.1); p.disc(show.gold, x, y, 0.045); }
    }, 0.14);
    pen.at(0.95, 0.02, 1.2, (p) => drawPerson(p, { ...wear(2), child: true }, { hip: [0, -0.14], neck: [-0.02, -0.42], hands: [[-0.12, -0.24], [0.02, -0.24]], feet: [[-0.2, 0.1], [-0.2, 0.1]], face: -1, nod: 0.45, mood: 'open' }));
    drawHull(pen, tone, second, 1.4, 0.1);
  },
  // No oar at all: the guide pulls the boat along a rope
  (pen, show, wear, tone, second) => {
    const { look, brown, red } = show;
    drawInside(pen, tone, 1.45, 0.08);
    const guide = { ...wear(0), hat: 'cap' as Hat, hatColor: red, legs: 'trousers' as const };
    const rope = distinct(show.air, [light(look, brown, 0.5), brown], 60);
    pen.curve(rope, 0.045, [[-1.75, -1.86], [-0.9, -1.72], [0, -1.66], [0.9, -1.72], [1.75, -1.86]]);
    pen.at(0.86, -0.12, 1.34, (p) => drawPerson(p, guide, { hip: [-0.02, -0.42], neck: [0.02, -0.74], hands: [[-0.16, -1.15], [0.2, -1.17]], feet: [[-0.1, 0], [0.1, 0]], face: 1, mood: 'smile', arms: [1, -1] }));
    drawGuest(pen, wear(1), -0.82, 0, 0.05, 'smile');
    drawGuest(pen, wear(2), -0.02, -1, 0.95, 'open');
    drawHull(pen, tone, second, 1.45, 0.08, 1);
  },
  // An old couple comes every year
  (pen, show, wear, tone, second) => {
    const { look } = show;
    const grey = lerpColor(look.ink, look.pale, 0.8);
    drawInside(pen, tone, 1.2, 0.2);
    const [a, b] = [wear(0), wear(1)];
    pen.at(-0.26, 0.02, 1.36, (p) => drawPerson(p, { ...a, hair: distinct(a.skin, [grey, look.pale], 40), style: 2, hat: 'none' }, { hip: [0, -0.14], neck: [0.04, -0.46], hands: [[-0.2, -0.24], [0.19, -0.2]], feet: [[0.2, 0.1], [0.24, 0.1]], face: 0, nod: 0.24, mood: 'shut' }));
    pen.at(0.3, 0.02, 1.4, (p) => drawPerson(p, { ...b, hair: distinct(b.skin, [grey, look.pale], 40), style: 6, hat: 'beret' }, { hip: [0, -0.14], neck: [-0.02, -0.47], hands: [[-0.18, -0.2], [0.2, -0.24]], feet: [[0.2, 0.1], [0.24, 0.1]], face: 0, nod: -0.16, mood: 'smile' }));
    drawHull(pen, tone, second, 1.2, 0.2);
  },
];

/** A long eel, a unit and a half, with a fin like a ribbon */
function drawEel(pen: Pen, skin: string, belly: string) {
  const { look } = pen;
  const spine: Dot[] = [[-1.15, -0.1], [-0.8, 0.1], [-0.35, -0.08], [0.1, 0.1], [0.5, -0.06], [0.86, -0.02]];
  pen.limb(belly, spine.slice(0, 5).map(([x, y]): Dot => [x + 0.02, y - 0.07]), [0.015, 0.05, 0.065, 0.06, 0.02]);
  pen.limb(skin, spine, [0.012, 0.05, 0.085, 0.1, 0.1, 0.085]);
  pen.disc(look.pale, 0.86, -0.06, 0.036);
  pen.disc(look.ink, 0.87, -0.06, 0.018);
  pen.line(look.ink, 0.016, [0.86, 0.015], [0.93, 0.01]);
}

/** A glow-worm at home, hanging from the rock */
function drawWorm(pen: Pen, body: string, glow: string, sleeps: boolean, cap: string) {
  const { look } = pen;
  const spine: Dot[] = [[-0.36, 0.0], [-0.18, 0.09], [0.02, 0.05], [0.2, 0.1], [0.32, 0.03]];
  if (!sleeps) pen.disc(withAlpha(glow, 0.32), -0.34, 0.02, 0.22);
  pen.limb(body, spine, [0.055, 0.07, 0.075, 0.075, 0.08]);
  for (const [x, y] of [[-0.16, 0.08], [-0.02, 0.06], [0.11, 0.07]]) pen.line(deep(look, body, 0.35), 0.02, [x, y - 0.05], [x + 0.01, y + 0.05]);
  pen.ball(sleeps ? deep(look, body, 0.4) : glow, -0.36, 0, 0.085, 0.07);
  pen.at(0.34, 0.02, 0.115, (h) => drawFace(h, body, sleeps));
  if (sleeps) {
    pen.poly(cap, [[0.23, -0.04], [0.45, -0.07], [0.52, -0.02], [0.56, 0.14]]);
    pen.disc(look.pale, 0.56, 0.15, 0.03);
  }
}

function drawFace(pen: Pen, color: string, sleeps: boolean) {
  const { ink } = pen.look;
  pen.ball(color, 0, 0, 1, 1, 0, 0.14);
  const eye = distinct(color, [ink, pen.look.pale], 60);
  for (const x of [-0.05, 0.6]) {
    if (sleeps) pen.arc(eye, 0.12, x, -0.05, 0.18, 0.1, Math.PI - 0.1);
    else pen.disc(eye, x, 0, 0.14, 0.19);
  }
  pen.arc(eye, 0.1, 0.28, 0.28, 0.2, 0.1 * Math.PI, 0.9 * Math.PI);
}

// scheme-mode: semantic — rock is always the darkest colour and the lights the clearest, boats and clothes use the palette
export const glowWormCaveBoats: PatternGenerator = {
  name: 'glow-worm-cave-boats',
  displayName: 'Glow-Worm Cave Boats',
  description:
    'Quiet boats drift through a cave whose ceiling looks like the night sky: thousands of glow-worms, threads that hang like strings of beads, visitors with open hands, a child that whispers, an eel below and one worm that went to sleep.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const caveSize = getParam(options, paramDefs, 'caveSize');
    const glow = getParam(options, paramDefs, 'glow');
    const boats = getParam(options, paramDefs, 'boats');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.126, 28) * caveSize;
    const [slideX, slideY, firstParty, firstTone, hue] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const rockAt = forkPlaces(rand);
    const lightAt = forkPlaces(rand);
    const colors = look.brights;
    const n = colors.length;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.034);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    // The darkest hue is the rock, its neighbour the water
    const [rockHue, waterHue] = pick([[225, 175], [262, 205], [225, 290], [200, 235], [285, 175]] as const, hue);
    const tint = (h: number, day: number, dark: number, most: number) => (single ? lerpColor(ink, pale, (night ? dark : day) / 100) : vivid(look, h, night ? dark : day, most));
    const rock = tint(rockHue, 24, 11, 40);
    const rockEdge = tint(rockHue, 33, 17, 38);
    const rockFar = tint(rockHue, 62, 20, 30);
    const airs = [tint(waterHue, 90, 27, 42), tint(waterHue, 84, 23, 40), tint(waterHue, 78, 19, 38)];
    const water = tint(waterHue, 42, 18, 48);
    const waterDeep = tint(waterHue, 33, 14, 48);
    const ripple = tint(waterHue, 60, 36, 46);
    const beads = single ? [lerpColor(ink, pale, 0.96), lerpColor(ink, pale, 0.84)] : [vivid(look, 48, 72, 90), vivid(look, 165, 70, 62), vivid(look, 190, 80, 60)];
    /** Beads in front of pale air have to be darker */
    const strings = night ? beads : single ? [lerpColor(ink, pale, 0.3), lerpColor(ink, pale, 0.42)] : [vivid(look, 42, 46, 80), vivid(look, 165, 36, 55), vivid(look, 200, 42, 60)];
    const show: Show = {
      look,
      colors,
      air: airs[1],
      gold: near(look, 45, 0.8),
      red: near(look, 6, 0.5),
      brown: single ? lerpColor(ink, pale, 0.42) : lerpColor(near(look, 26, 0.44), ink, 0.06),
      steel: lerpColor(ink, pale, 0.66),
      coal: lerpColor(ink, pale, night ? 0.3 : 0.16),
    };
    const offX = (slideX - 0.5) * PLACE;
    const offY = 1.5 + (slideY - 0.5) * 1.2;

    /** Soft hills between fixed posts, 0.9 apart */
    const hills = new Map<string, number>();
    const post = (row: number, i: number, layer: number) => {
      const key = `${row},${i},${layer}`;
      const known = hills.get(key);
      if (known !== undefined) return known;
      const height = rolls(rockAt(row * 4 + layer, i), 1)[0];
      hills.set(key, height);
      return height;
    };
    const hill = (row: number, x: number, layer: number, step = 0.9) => {
      const at = x / step;
      const i = Math.floor(at);
      const t = at - i;
      return mix(post(row, i, layer), post(row, i + 1, layer), t * t * (3 - 2 * t));
    };
    const columnsOf = (row: number) => offX + wrap(row, 2) * PLACE * 0.5 - PLACE / 2;
    const hasColumn = (row: number, i: number) => rolls(placeAt(row, i + 500), 1)[0] < 0.62;
    /** The lower edge of the ceiling. It bows down to every column. */
    const ceiling = (row: number, x: number) => {
      const first = columnsOf(row);
      const i = Math.round((x - first) / PLACE);
      const far = Math.abs(x - first - i * PLACE);
      const t = hasColumn(row, i) ? Math.max(0, 1 - far / 1.25) : 0;
      return mix(-2.44 + (hill(row, x, 0) - 0.5) * 0.7, -1.7, t * t * (3 - 2 * t));
    };
    const floor = (row: number, x: number) => 0.86 + (hill(row, x, 1) - 0.5) * 0.36;
    const STEP = 0.15;
    const [stepFrom, stepTo] = [Math.floor(-halfX / STEP) - 2, Math.ceil(halfX / STEP) + 2];
    const edge = (at: (x: number) => number): Dot[] => Array.from({ length: stepTo - stepFrom + 1 }, (_, i) => [(stepFrom + i) * STEP, at((stepFrom + i) * STEP)]);
    const under = (color: string, line: Dot[], bottom: number) => pen.facet(color, ...line, [line[line.length - 1][0], bottom], [line[0][0], bottom]);

    pen.flat(rock, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (let row = Math.floor((-halfY - offY) / ROW) - 1; row * ROW + offY - 3 < halfY; row++) {
      const y0 = offY + row * ROW;
      const top = edge((x) => y0 + ceiling(row, x));
      const bottom = edge((x) => y0 + floor(row, x));
      const cave = (c: Ctx) => {
        for (const p of top) c.lineTo(...p);
        for (const p of [...bottom].reverse()) c.lineTo(...p);
        c.closePath();
      };
      ctx.save();
      ctx.beginPath();
      cave(ctx);
      ctx.clip();
      // The glow fades with the way down
      pen.flat(airs[2], -halfX - 0.3, y0 - 4, halfX * 2 + 0.6, 4.2);
      for (const [i, drop] of [1.15, 0.5].entries()) {
        const line = edge((x) => y0 + ceiling(row, x) + drop + 0.22 * hill(row, x + 7, 2, 0.6));
        pen.facet(airs[1 - i], ...line, [line[line.length - 1][0], y0 - 4], [line[0][0], y0 - 4]);
      }
      // Rock far away
      for (let i = Math.floor((-halfX - offX) / 1.3) - 1; i * 1.3 + offX < halfX + 1; i++) {
        const own = rolls(rockAt(row * 4 + 3, i), 4);
        const x = offX + (i + own[0] * 0.6) * 1.3;
        const w = 0.16 + own[1] * 0.22;
        if (own[2] < 0.3) pen.facet(rockFar, [x - w * 1.5, y0 - 2.7], [x + w * 1.5, y0 - 2.7], [x + w * 0.5, y0 - 1.5], [x + w * 0.42, y0 - 0.7], [x + w * 0.9, y0 + 0.1], [x - w * 0.9, y0 + 0.1], [x - w * 0.42, y0 - 0.7], [x - w * 0.5, y0 - 1.5]);
        else pen.facet(rockFar, [x - w * 1.2, y0 - 2.7], [x + w * 1.2, y0 - 2.7], [x + w * 0.4, y0 - 1.75 - own[3] * 0.3], [x, y0 - 1.3 - own[3] * 0.4]);
      }
      // Water, darker further down
      pen.flat(water, -halfX - 0.3, y0, halfX * 2 + 0.6, 2);
      under(waterDeep, edge((x) => y0 + 0.62 + 0.16 * hill(row, x + 3, 2, 0.7)), y0 + 2);
      ctx.restore();

      const reflect: Record<number, Dot[]> = { 0: [], 1: [], 2: [] };
      const first = columnsOf(row);
      const [from, to] = [Math.floor((-halfX - first) / PLACE) - 1, Math.ceil((halfX - first) / PLACE) + 1];

      // ── Threads like strings of beads ──
      const THREAD = 0.13;
      const threads: Record<number, [number, number, number][]> = { 0: [], 1: [], 2: [] };
      const lines: [number, number, number][] = [];
      for (let i = Math.floor(-halfX / THREAD) - 1; i * THREAD < halfX + 0.2; i++) {
        const own = rolls(lightAt(row, i), 5);
        const x = (i + (own[0] - 0.5) * 0.7) * THREAD;
        const crowd = hill(row, x + 20, 2, 1.1);
        if (own[1] > 0.12 + glow * 0.72 * (0.28 + crowd * 1.3)) continue;
        const nearColumn = Math.abs(x - first - Math.round((x - first) / PLACE) * PLACE);
        if (nearColumn < 0.42 && hasColumn(row, Math.round((x - first) / PLACE))) continue;
        const y = y0 + ceiling(row, x);
        const long = (0.22 + glow * 0.85 * own[2] * (0.45 + crowd * 0.75)) * 1.05;
        const kind = wrap(Math.floor(crowd * 5 + own[3] * 1.3), beads.length);
        lines.push([x, y - 0.04, y + long]);
        const gap = 0.105;
        const count = Math.max(2, Math.round(long / gap));
        for (let b = 1; b <= count; b++) threads[kind].push([x + Math.sin(b * 0.7 + own[4] * 6) * 0.008, y + (b / count) * long, b === count ? 0.056 : 0.022 + 0.014 * ((b + i) % 2 ? 1 : 0)]);
        reflect[kind].push([x, long]);
      }
      pen.stroke(night ? withAlpha(beads[1 % beads.length], 0.5) : withAlpha(strings[1 % strings.length], 0.6), 0.012, (c) => {
        for (const [x, a, b] of lines) { c.moveTo(x, a); c.lineTo(x, b); }
      });
      const dots = (color: string, spots: readonly [number, number, number][], more = 0) => {
        if (spots.length === 0) return;
        ctx.fillStyle = color;
        ctx.beginPath();
        for (const [x, y, r] of spots) {
          const wide = Math.max(r + more, 0.55 / unit);
          ctx.moveTo(x + wide, y);
          ctx.arc(x, y, wide, 0, TAU);
        }
        ctx.fill();
      };
      for (const kind of beads.keys()) {
        dots(withAlpha(night ? beads[kind] : beads[kind], night ? 0.2 : 0.5), threads[kind].filter(([, , r]) => r > 0.05), 0.075);
        dots(strings[kind], threads[kind]);
      }

      // ── Mirror ──
      for (const kind of beads.keys()) {
        pen.stroke(withAlpha(beads[kind], night ? 0.7 : 0.85), 0.04, (c) => {
          for (const [x, long] of reflect[kind]) for (let b = 0; b < 3; b++) {
            const y = y0 + 0.86 - long * (0.12 + b * 0.22) - b * 0.04;
            const w = 0.055 - b * 0.014;
            if (y > y0 + 0.08 && y < y0 + floor(row, x) - 0.08) { c.moveTo(x - w, y); c.lineTo(x + w, y); }
          }
        });
      }

      // ── Boats ──
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i), 8);
        const x = first + PLACE / 2 + i * PLACE + (own[1] - 0.5) * 0.3;
        const k = i * 3 + row * 5 + Math.floor(firstParty * PARTIES.length);
        const flip = own[2] < 0.42;
        const has = own[0] < 0.12 + boats * 0.92;
        if (own[3] < 0.36) pen.at(x + (own[4] - 0.5) * 1.2, y0 + 0.62, 0.92, (p) => drawEel(p, single ? lerpColor(ink, pale, night ? 0.5 : 0.62) : vivid(look, 100, night ? 40 : 60, 34), single ? pale : vivid(look, 50, night ? 60 : 78, 50)), 0, own[4] < 0.5);
        if (!has) {
          for (const dx of [-0.5, 0.1, 0.6]) pen.curve(ripple, 0.03, [[x + dx - 0.2, y0 + 0.2 + dx * 0.1], [x + dx, y0 + 0.17 + dx * 0.1], [x + dx + 0.2, y0 + 0.2 + dx * 0.1]]);
          continue;
        }
        const at = wrap(i + row * 2 + Math.floor(firstTone * n), n);
        const tone = single ? lerpColor(ink, pale, wrap(k, 2) ? 0.7 : 0.5) : distinct(water, [colors[at], colors[(at + 1) % n], pale], 80);
        const second = distinct(tone, [colors[(at + 2) % n], colors[(at + 3) % n], pale, ink], 85);
        const party = PARTIES[wrap(k, PARTIES.length)];
        // The mirror of the boat, broken by small waves
        pen.form(deep(look, water, night ? 0.55 : 0.4), (c) => {
          c.moveTo(x - 1.3, y0 + 0.05);
          for (let j = 0; j < 8; j++) c.quadraticCurveTo(x - 1.14 + j * 0.325, y0 + 0.5 - Math.abs(j - 3.5) * 0.07, x - 0.975 + j * 0.325, y0 + 0.36 - Math.abs(j - 3) * 0.05);
          c.lineTo(x + 1.3, y0 + 0.05);
          c.closePath();
        }, 0);
        pen.at(x, y0 + 0.03, 1, (p) => {
          // Nothing of the guests shows below the water
          p.clip((c) => c.rect(-2.4, -3, 4.8, 3.17), () => party(p, show, (j) => wearOf(look, wearAt(row, i, j), airs[1], colors), tone, second));
        }, 0, flip);
        for (const s of [-1, 1]) pen.curve(ripple, 0.035, [[x + s * 1.02, y0 + 0.14], [x + s * 1.35, y0 + 0.12], [x + s * 1.66, y0 + 0.17]]);
        pen.curve(ripple, 0.03, [[x - 0.7, y0 + 0.21], [x - 0.1, y0 + 0.18], [x + 0.5, y0 + 0.21]]);
      }

      // ── Rock in front ──
      for (let i = from; i <= to; i++) if (hasColumn(row, i)) {
        const own = rolls(rockAt(row * 4 + 3, i + 900), 14);
        const x = first + i * PLACE;
        const w = 0.27 + own[0] * 0.13;
        // One stone grew down, one grew up, and in the middle they met
        const levels = [-2.7, -2.25, -1.85, -1.45, -1.08, -0.72, -0.36, 0, 0.4, 0.95, 1.4];
        const wide = [3.6, 2.35, 1.6, 1.16, 0.88, 0.8, 0.98, 1.24, 1.55, 2.2, 3];
        const side = (s: number): Dot[] => levels.flatMap((y, j): Dot[] => {
          const out = w * wide[j] * (0.92 + own[1 + ((j * 2 + (s > 0 ? 1 : 0)) % 12)] * 0.24);
          return [[x + s * out, y0 + y], [x + s * out * (y < -0.75 ? 0.8 : 1.12), y0 + y + 0.2]];
        });
        const around = [...side(-1), ...side(1).reverse()];
        const both = (c: Ctx) => traceSmooth(c, around);
        pen.form(rock, both, 0);
        // Ledges run around it
        pen.clip(both, () => {
          for (const [j, y] of levels.slice(1, 10).entries()) {
            const out = w * wide[j + 1] * 0.95;
            const dy = y < -0.75 ? -0.12 : 0.1;
            pen.curve(rockEdge, 0.04, [[x - out, y0 + y + 0.14], [x - out * 0.35, y0 + y + 0.14 - dy * 0.9 + own[j] * 0.06], [x + out * 0.3, y0 + y + 0.14 - dy], [x + out * (0.4 + own[j + 2] * 0.5), y0 + y + 0.14 - dy * 0.3]]);
          }
        });
        pen.curve(ripple, 0.035, [[x - w * 2, y0 + 0.13], [x, y0 + 0.19], [x + w * 2, y0 + 0.13]]);
      }
      // Stone drops
      for (let i = Math.floor(-halfX / 0.5) - 1; i * 0.5 < halfX + 0.4; i++) {
        const own = rolls(rockAt(row * 4 + 2, i + 300), 3);
        if (own[0] > 0.55) continue;
        const x = (i + own[1]) * 0.5;
        const y = y0 + ceiling(row, x);
        const long = 0.14 + own[2] * 0.3;
        pen.form(rock, (c) => {
          c.moveTo(x - 0.17, y - 0.12);
          c.quadraticCurveTo(x - 0.05, y, x, y + long);
          c.quadraticCurveTo(x + 0.05, y, x + 0.17, y - 0.12);
          c.closePath();
        }, 0);
      }

      // ── Streams of light on the rock ──
      for (const drop of [0.22, 0.5]) pen.curve(rockEdge, 0.035, edge((x) => y0 + ceiling(row, x) - drop - 0.12 * hill(row, x + 11, 2)).filter((_, i) => i % 3 === 0));
      const sparks: Record<number, [number, number, number][]> = { 0: [], 1: [], 2: [] };
      const stars: [number, number, number][] = [];
      const SPARK = 0.085;
      for (let i = Math.floor(-halfX / SPARK) - 1; i * SPARK < halfX + 0.2; i++) {
        for (let j = 0; j < 8; j++) {
          const own = rolls(lightAt(row, i, j + 1), 4);
          const x = (i + own[0]) * SPARK;
          const crowd = hill(row, x + 20, 2, 1.1);
          const stream = 0.48 + 0.24 * Math.sin(x * 1.1 + row * 2) + 0.1 * (hill(row, x, 2) - 0.5);
          if (own[1] > (0.05 + glow * 0.72) * (0.3 + crowd * 0.85)) continue;
          // Half of them near the edge, half along the stream
          const y = y0 + ceiling(row, x) - (j < 2 ? 0.04 + own[2] ** 2 * 0.24 : j < 7 ? Math.max(0.05, stream + (own[2] - 0.5) ** 3 * 1.7) : own[2] * 0.95);
          const kind = wrap(Math.floor(crowd * 5 + own[3] * 1.3), beads.length);
          const r = 0.019 + own[3] ** 4 * 0.036;
          if (own[3] > 0.955) stars.push([x, y, 0.1]);
          else sparks[kind].push([x, y, r]);
        }
      }
      // Some also sit on the columns
      for (let i = from; i <= to; i++) if (hasColumn(row, i)) for (let j = 0; j < 26; j++) {
        const own = rolls(lightAt(row, i + 4000, j), 4);
        if (own[0] > 0.08 + glow * 0.8) continue;
        sparks[j % beads.length].push([first + i * PLACE + (own[1] - 0.5) * (0.36 + own[2] ** 4 * 0.6), y0 - 0.1 - own[2] ** 0.8 * 2.1, 0.015 + own[3] ** 4 * 0.03]);
      }
      for (const kind of beads.keys()) {
        dots(withAlpha(beads[kind], 0.2), sparks[kind].filter(([, , r]) => r > 0.026), 0.05);
        dots(beads[kind], sparks[kind]);
      }
      pen.form(beads[0], (c) => {
        for (const [x, y, r] of stars) {
          c.moveTo(x, y - r);
          for (let q = 1; q <= 8; q++) c.lineTo(...polar(q % 2 ? r * 0.3 : r, -Math.PI / 2 + (q * Math.PI) / 4, x, y));
          c.closePath();
        }
      }, 0);
      dots(withAlpha(beads[0], 0.16), stars, 0.06);

      // ── Worms you can see, and one that sleeps ──
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i + 900), 4);
        const x = first + PLACE / 2 + i * PLACE + (own[0] - 0.5) * 1.5;
        if (wrap(i + row, 2)) continue;
        const slope = Math.atan2(ceiling(row, x + 0.2) - ceiling(row, x - 0.2), 0.4);
        const sleeps = wrap(i + row * 2, 4) === 0;
        pen.at(x, y0 + ceiling(row, x) + 0.03, 1.12, (p) => drawWorm(p, single ? lerpColor(ink, pale, 0.7) : light(look, vivid(look, 40, 66, 60), 0.15), beads[wrap(i, beads.length)], sleeps, show.red), slope, own[1] < 0.5);
      }
    }
    ctx.restore();
  },
};
