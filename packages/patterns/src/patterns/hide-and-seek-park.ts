import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'parkSize', label: 'Park Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'hiders', label: 'Hiders', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'cover', label: 'Cover', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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

/** Cuts everything out of paper: no rims, and each piece throws a small shadow on the one below */
class PaperPen extends Pen {
  constructor(
    ctx: Ctx,
    look: Look,
    pixel: number,
    /** Where the shadow falls, in units of this plane */
    readonly cast: Dot,
    rim = 0.03,
  ) {
    super(ctx, look, pixel, rim);
  }
  override at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, cast } = this;
    const far = 1 / size ** 0.55;
    const [a, b] = [(cast[0] * Math.cos(turn) + cast[1] * Math.sin(turn)) * far, (cast[1] * Math.cos(turn) - cast[0] * Math.sin(turn)) * far];
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new PaperPen(ctx, look, pixel * size, [mirror ? -a : a, b], rim));
    ctx.restore();
  }
  private shadow(draw: (color: string) => void) {
    const { ctx, cast } = this;
    ctx.save();
    ctx.translate(...cast);
    draw(withAlpha(this.look.ink, this.look.night ? 0.42 : 0.24));
    ctx.restore();
  }
  override form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim) {
    if (rim > 0) this.shadow((dark) => super.form(dark, trace, 0));
    super.form(color, trace, 0);
  }
  override limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    if (rim > 0) this.shadow((dark) => super.limb(dark, points, widths, 0));
    super.limb(color, points, widths, 0);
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

function drawDuck(pen: Pen, body: string, head: string, beak: string) {
  const { look } = pen;
  pen.blob(body, [[-0.6, -0.42], [-0.3, -0.3], [0.1, -0.36], [0.4, -0.3], [0.42, -0.06], [0.1, 0.06], [-0.36, 0.04]]);
  pen.limb(head, [[0.28, -0.24], [0.32, -0.46], [0.34, -0.56]], [0.13, 0.1, 0.15]);
  pen.blob(beak, [[0.46, -0.62], [0.66, -0.56], [0.7, -0.5], [0.46, -0.48]]);
  pen.disc(look.ink, 0.38, -0.62, 0.03);
  pen.blob(deep(look, body, 0.24), [[-0.42, -0.3], [0, -0.28], [0.16, -0.16], [-0.1, -0.04], [-0.32, -0.12]], 0);
}

/** Sheets of paper lie over each other like hills; every sheet has a row of hiding places */
const SHEET = 1.86;
const PLACE = 2.2;

interface Show {
  look: Look;
  colors: readonly string[];
  greens: readonly string[];
  water: string;
  gold: string;
  red: string;
  brown: string;
  steel: string;
  coal: string;
  stone: string;
  path: string;
}

// ── Scissors ─────────

/** A round piece, cut by hand: many short straight cuts */
const cutRound = (pen: Pen, color: string, x: number, y: number, rx: number, ry: number, k: number, n = 13) => pen.poly(color, Array.from({ length: n }, (_, i): Dot => {
  const r = 1 + 0.07 * Math.sin(i * 2.7 + k) + 0.04 * Math.sin(i * 5.1 + k * 2);
  return [x + Math.cos((i / n) * TAU) * rx * r, y + Math.sin((i / n) * TAU) * ry * r];
}));
/** A piece with round teeth along the top, flat below */
const cutBush = (pen: Pen, color: string, w: number, h: number, lobes: number, k: number, low = 0.04) => pen.form(color, (c) => {
  c.moveTo(-w, low);
  let [px, py] = [-w, -h * 0.2];
  c.lineTo(px, py);
  for (let i = 1; i <= lobes; i++) {
    const a = Math.PI + (i / lobes) * Math.PI;
    const [x, y] = [Math.cos(a) * w, Math.sin(a) * h * 0.82 - h * 0.18];
    const [mx, my] = [(px + x) / 2, (py + y) / 2];
    const out = 0.34 + 0.08 * Math.sin(i * 2.3 + k);
    c.quadraticCurveTo(mx + Math.cos(a - Math.PI / lobes / 2) * w * out, my + Math.sin(a - Math.PI / lobes / 2) * h * out, x, y);
    [px, py] = [x, y];
  }
  c.lineTo(w, low);
  c.closePath();
});
const leaf = (pen: Pen, color: string, x: number, y: number, size: number, turn: number, rim?: number) => pen.at(x, y, size, (p) => p.form(color, (c) => {
  c.moveTo(-0.5, 0);
  c.quadraticCurveTo(0, -0.42, 0.5, 0);
  c.quadraticCurveTo(0, 0.42, -0.5, 0);
}, rim), turn);
/** Marks of a crayon */
const scrawl = (pen: Pen, color: string, x: number, y: number, w: number, h: number, turns: number) => pen.curve(color, 0.035, Array.from({ length: turns }, (_, i): Dot => [x + (i / (turns - 1) - 0.5) * w, y + (i % 2 ? -0.5 : 0.5) * h]));

const eyesOf = (pen: Pen, look: Look, x: number, y: number, size: number, way = 1) => {
  for (const s of [-1, 1]) {
    pen.disc(look.single ? look.pale : lerpColor(look.pale, '#ffffff', 0.6), x + s * size * 0.75, y, size * 0.62, size * 0.8);
    pen.disc(look.ink, x + s * size * 0.75 + way * size * 0.2, y + size * 0.1, size * 0.3, size * 0.38);
  }
};
/** Two legs that were forgotten; they start at the origin and go to the right */
const legsOut = (pen: Pen, wear: Wear, long = 0.52) => {
  for (const [i, lift] of [[0, -0.09], [1, 0.04]] as const) {
    const end: Dot = [long + i * 0.1, lift - (i ? 0 : 0.05)];
    pen.limb(i ? wear.low : deep(pen.look, wear.low, 0.16), [[0, lift], end], [0.075, 0.055]);
    pen.limb(wear.shoe, [[end[0] + 0.02, end[1] + 0.02], [end[0] + 0.05, end[1] - 0.15]], [0.056, 0.042]);
  }
};

// ── Hiding places, on y = 0, about two units high ─────────

type Cover = (pen: Pen, show: Show, wear: Wear, k: number, hides: boolean, other: Wear) => void;

const flower = (pen: Pen, { look, gold }: Show, x: number, y: number, r: number, color: string, k: number) => {
  for (let i = 0; i < 5; i++) pen.disc(color, ...polar(r * 0.6, k + i * 1.257, x, y), r * 0.52);
  pen.disc(distinct(color, [gold, look.pale], 70), x, y, r * 0.36);
};

const COVERS: readonly Cover[] = [
  (pen, show, wear, k, hides) => { // A bush with feet
    const [a, b] = [show.greens[wrap(k, 3)], show.greens[wrap(k + 1, 3)]];
    if (hides) pen.at(0.62, -0.06, 1, (p) => legsOut(p, wear, 0.42));
    cutBush(pen, a, 0.92, 1.16, 7, k);
    cutBush(pen, b, 0.6, 0.72, 5, k + 1);
    for (let i = 0; i < 7; i++) leaf(pen, light(show.look, a, 0.4), -0.62 + i * 0.2, -0.76 - Math.sin(i * 0.52) * 0.22, 0.17, i * 1.3 + k, 0);
    if (hides) {
      pen.form(show.coal, (c) => c.ellipse(-0.08, -0.4, 0.25, 0.14, 0, 0, TAU), 0);
      eyesOf(pen, show.look, -0.08, -0.4, 0.085);
    }
  },
  (pen, show, wear, k, hides, other) => { // A tree with legs in the crown, and somebody behind it
    const { brown, greens, look, gold, red } = show;
    if (hides) {
      pen.at(0.2, -0.86, 0.15, (h) => drawHead(h, other, 1, 'smile'));
      pen.limb(other.top, [[0.12, -0.56], [0.27, -0.5]], [0.05, 0.05]);
      pen.ball(other.skin, 0.2, -0.5, 0.045);
    }
    pen.poly(brown, [[-0.17, 0.04], [-0.12, -1.1], [-0.3, -1.6], [-0.18, -1.64], [0.02, -1.2], [0.26, -1.62], [0.36, -1.54], [0.13, -1.04], [0.2, 0.04]]);
    for (const x of [-0.05, 0.05]) pen.line(light(look, brown, 0.35), 0.026, [x, -0.2], [x - 0.02, -0.8]);
    if (hides) {
      for (const [x, i] of [[-0.42, 0], [-0.24, 1]] as const) {
        pen.limb(i ? wear.low : deep(look, wear.low, 0.16), [[x, -1.5], [x - 0.02, -1.0]], [0.07, 0.055]);
        pen.limb(wear.shoe, [[x, -0.98], [x - 0.14, -0.94]], [0.055, 0.042]);
      }
    }
    const crown = greens[wrap(k, 3)];
    cutRound(pen, deep(look, crown, 0.12), 0.38, -1.86, 0.62, 0.52, k);
    cutRound(pen, crown, -0.38, -1.88, 0.64, 0.5, k + 2);
    cutRound(pen, light(look, crown, 0.2), 0.0, -2.24, 0.6, 0.46, k + 4);
    scrawl(pen, light(look, crown, 0.5), 0.02, -2.24, 0.5, 0.2, 7);
    for (const [x, y] of [[-0.6, -1.84], [0.56, -1.8], [0.2, -1.98]]) cutRound(pen, k % 2 ? red : gold, x, y, 0.085, 0.085, k, 8);
  },
  (pen, show, wear, k, hides) => { // A statue on its stone, and a hat behind it
    const { stone, look } = show;
    if (hides) {
      pen.at(0.34, -0.94, 0.16, (h) => drawHead(h, { ...wear, hat: 'straw' }, 1, 'smile'));
      pen.limb(wear.top, [[0.36, -0.72], [0.52, -0.5], [0.42, -0.36]], [0.07, 0.055, 0.05]);
      pen.ball(wear.skin, 0.41, -0.36, 0.05);
    }
    const marble = light(look, stone, 0.3);
    // It dances with a fish
    pen.at(0, -0.92, 1.05, (p) => {
      drawPerson(p, { ...wear, skin: marble, hair: marble, top: marble, low: marble, trim: marble, shoe: marble, hat: 'none', style: 2, cloth: 0, legs: 'skirt', specs: undefined, child: false, build: 1 }, { hip: [0, -0.45], neck: [-0.04, -0.76], hands: [[-0.3, -0.98], [0.3, -0.98]], feet: [[0, 0], [0.24, -0.26]], legs: [1, -1], arms: [1, -1], mood: 'shut' });
      p.blob(marble, [[-0.42, -1.1], [-0.1, -1.24], [0.2, -1.18], [0.42, -1.3], [0.38, -1.08], [0.2, -1.08], [-0.1, -1.02]]);
      p.disc(deep(look, marble, 0.5), -0.26, -1.13, 0.024);
    });
    pen.poly(stone, [[-0.42, -0.94], [0.42, -0.94], [0.36, -0.82], [0.36, -0.16], [0.46, 0.04], [-0.46, 0.04], [-0.36, -0.16], [-0.36, -0.82]]);
    pen.box(light(look, stone, 0.35), -0.24, -0.72, 0.48, 0.44, 0.02);
    leaf(pen, deep(look, stone, 0.2), 0, -0.5, 0.36, -0.7, 0);
  },
  (pen, show, wear, k, hides) => { // Which lamp has shoes?
    const { coal, gold, look } = show;
    const lamp = (p: Pen, foot: boolean) => {
      if (foot) p.poly(coal, [[-0.16, 0.03], [-0.1, -0.14], [-0.045, -0.2], [-0.04, -1.5], [0.04, -1.5], [0.045, -0.2], [0.1, -0.14], [0.16, 0.03]]);
      p.poly(gold, [[-0.13, -1.5], [0.13, -1.5], [0.2, -1.86], [-0.2, -1.86]]);
      p.poly(coal, [[-0.26, -1.86], [0.26, -1.86], [0.08, -2.04], [-0.08, -2.04]]);
      p.ball(coal, 0, -2.08, 0.06);
      p.box(coal, -0.15, -1.52, 0.3, 0.06, 0.02);
    };
    for (const x of [-0.62, 0.62]) pen.at(x, 0, 1, (p) => {
      p.disc(withAlpha(gold, look.night ? 0.24 : 0.3), 0, -1.68, 0.5, 0.42);
      lamp(p, true);
    });
    if (hides) pen.at(0, 0, 1, (p) => {
      p.at(0, 0, 1.36, (q) => drawPerson(q, { ...wear, top: coal, low: coal, trim: coal, hair: coal, shoe: wear.shoe, hat: 'none', style: 0, cloth: 0, sleeve: 1, legs: 'trousers', build: 0.8, child: false }, { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.08, -0.42], [0.08, -0.42]], feet: [[-0.05, 0], [0.05, 0]], face: 0, arms: [1, -1], mood: 'puff' }));
      p.at(0, 0.18, 1, (q) => {
        q.poly(gold, [[-0.15, -1.52], [0.15, -1.52], [0.22, -1.82], [-0.22, -1.82]]);
        q.poly(coal, [[-0.28, -1.82], [0.28, -1.82], [0.08, -2.0], [-0.08, -2.0]]);
      });
    });
    else pen.at(0, 0, 1, (p) => lamp(p, true));
  },
  (pen, show, wear, k, hides, other) => { // Twins in one coat read the paper
    const { look, colors, brown } = show;
    const coat = colors[wrap(k, colors.length)];
    if (!hides) {
      cutBush(pen, show.greens[wrap(k, 3)], 0.66, 0.9, 6, k);
      return;
    }
    for (const [x, i] of [[-0.24, 0], [-0.1, 1], [0.12, 0], [0.26, 1]] as const) {
      pen.limb(i ? wear.low : deep(look, wear.low, 0.2), [[x, -0.5], [x, -0.05]], [0.06, 0.05]);
      pen.limb(show.coal, [[x, -0.02], [x + 0.13, 0]], [0.05, 0.04]);
    }
    for (const x of [-0.2, 0.22]) pen.at(x, -1.62, 0.18, (h) => drawHead(h, { ...wear, hat: 'cap', style: wear.style === 6 ? 0 : wear.style, hatColor: distinct(coat, colors, 90) }, x < 0 ? -1 : 1, 'smile'));
    pen.poly(coat, [[-0.4, -1.42], [-0.12, -1.5], [0.02, -1.4], [0.14, -1.5], [0.42, -1.4], [0.62, -0.36], [-0.6, -0.36]]);
    pen.line(deep(look, coat, 0.4), 0.03, [0.01, -1.38], [0.0, -0.36]);
    for (const y of [-1.0, -0.76, -0.54]) pen.disc(look.pale, 0.08, y, 0.035);
    for (const s of [-1, 1]) {
      pen.limb(deep(look, coat, 0.1), [[s * 0.4, -1.3], [s * 0.62, -0.98], [s * 0.4, -0.94]], [0.09, 0.08, 0.07]);
      pen.ball(wear.skin, s * 0.36, -0.94, 0.055);
    }
    pen.poly(look.pale, [[-0.36, -1.2], [0, -1.14], [0.36, -1.2], [0.36, -0.76], [0, -0.7], [-0.36, -0.76]]);
    for (const s of [-1, 1]) for (const y of [-1.04, -0.97, -0.9, -0.83]) pen.line(withAlpha(look.ink, 0.45), 0.02, [s * 0.07, y + 0.01], [s * 0.3, y - 0.03]);
  },
  (pen, show, wear, k, hides) => { // The pond with a straw
    const { look, water, red, gold, greens } = show;
    cutRound(pen, show.path, 0, -0.16, 1.06, 0.42, k, 15);
    cutRound(pen, water, 0, -0.17, 0.96, 0.35, k, 15);
    cutRound(pen, light(look, water, 0.24), -0.1, -0.2, 0.6, 0.18, k + 1, 13);
    if (hides) {
      pen.at(0.02, -0.18, 0.2, (h) => {
        h.clip((c) => c.rect(-3, -3, 6, 3.1), () => drawHead(h, { ...wear, hat: 'bath' }, 0, 'puff'));
      });
      pen.arc(light(look, water, 0.65), 0.035, 0.02, -0.17, 0.32, 0.1, Math.PI - 0.1);
      pen.limb(red, [[0.2, -0.14], [0.22, -0.6], [0.4, -0.72]], [0.036, 0.036, 0.036]);
      for (let i = 0; i < 3; i++) pen.line(look.pale, 0.03, [0.18, -0.26 - i * 0.12], [0.24, -0.29 - i * 0.12]);
      for (const [x, y, r] of [[0.44, -0.86, 0.05], [0.52, -1.0, 0.035]]) pen.stroke(look.pale, 0.025, (c) => c.arc(x, y, r, 0, TAU));
    }
    pen.at(-0.62, -0.18, 0.5, (p) => drawDuck(p, look.pale, lerpColor(look.pale, gold, 0.4), gold));
    for (const [x, h] of [[0.74, 0.8], [0.86, 0.96], [0.98, 0.7]]) {
      pen.line(greens[1], 0.04, [x, 0.02], [x + 0.02, -h]);
      pen.limb(show.brown, [[x + 0.02, -h], [x + 0.03, -h - 0.2]], [0.05, 0.05]);
    }
  },
  (pen, show, wear, k, hides) => { // The ostrich believes nobody sees it
    const { look, coal, colors } = show;
    const pink = look.single ? show.stone : lerpColor(near(look, 10, 0.66), look.pale, 0.3);
    for (const [x, i] of [[-0.3, 0], [-0.12, 1]] as const) pen.curve(i ? pink : deep(look, pink, 0.2), 0.065, [[x, -0.9], [x + 0.1, -0.46], [x - 0.02, 0], [x + 0.14, 0.01]]);
    for (const [x, y, r] of [[-0.86, -1.3, 0.24], [-0.8, -1.08, 0.2], [-0.66, -1.46, 0.2]]) cutRound(pen, look.pale, x, y, r, r * 0.8, k, 9);
    pen.at(-0.24, -0.76, 1, (p) => {
      cutRound(p, coal, 0, -0.34, 0.56, 0.4, k, 12);
      cutRound(p, lerpColor(coal, look.pale, 0.16), -0.12, -0.36, 0.34, 0.24, k + 1, 9);
      for (let i = 0; i < 4; i++) leaf(p, look.pale, -0.42 + i * 0.1, -0.12 + i * 0.03, 0.26, 2.6 - i * 0.1);
    });
    pen.limb(pink, [[0.16, -1.2], [0.42, -1.16], [0.62, -0.8], [0.66, -0.36]], [0.11, 0.08, 0.06, 0.06]);
    if (hides) {
      const pail = colors[wrap(k, colors.length)];
      pen.stroke(deep(look, pail, 0.4), 0.035, (c) => c.ellipse(0.68, -0.44, 0.24, 0.26, 0, Math.PI, TAU));
      pen.poly(pail, [[0.42, -0.46], [0.94, -0.46], [0.86, 0.03], [0.5, 0.03]]);
      pen.poly(light(look, pail, 0.4), [[0.44, -0.34], [0.92, -0.34], [0.91, -0.24], [0.46, -0.24]], 0);
    } else {
      pen.ball(pink, 0.72, -0.34, 0.13, 0.1);
      pen.disc(look.ink, 0.74, -0.36, 0.03);
      pen.poly(show.gold, [[0.8, -0.38], [1.02, -0.28], [0.8, -0.27]]);
    }
  },
  (pen, show, wear, k, hides) => { // Under the bench
    const { brown, look, colors, coal } = show;
    const wood = colors[wrap(k + 2, colors.length)];
    if (hides) drawPerson(pen, wear, { hip: [-0.24, -0.12], neck: [0.1, -0.16], hands: [[0.3, -0.05], [0.36, -0.08]], feet: [[-0.7, -0.06], [-0.74, -0.02]], legs: [1, 1], nod: -1.1, mood: 'shut' });
    for (const s of [-1, 1]) {
      pen.box(coal, s * 0.72 - 0.05, -0.98, 0.1, 0.66, 0.02);
      pen.box(coal, s * 0.72 - 0.05, -0.5, 0.1, 0.53, 0.02);
    }
    for (const y of [-1.04, -0.84]) pen.box(wood, -0.92, y, 1.84, 0.15, 0.03);
    pen.box(light(look, wood, 0.2), -0.98, -0.54, 1.96, 0.16, 0.03);
    // A bird sits on top and tells
    pen.at(0.44, -1.04, 0.56, (p) => drawBird(p, colors[wrap(k, colors.length)], deep(look, colors[wrap(k, colors.length)], 0.25), show.gold), 0, true);
  },
  (pen, show, wear, k, hides) => { // The bin looks back
    const { steel, look, colors } = show;
    const tone = colors[wrap(k + 1, colors.length)];
    if (hides) pen.at(0, -1.0, 0.2, (h) => drawHead(h, { ...wear, hat: 'none' }, 0, 'smile'));
    pen.poly(tone, [[-0.44, -0.86], [0.44, -0.86], [0.36, 0.04], [-0.36, 0.04]]);
    for (const x of [-0.22, 0, 0.22]) pen.line(light(look, tone, 0.35), 0.05, [x * 1.08, -0.72], [x * 0.94, -0.12]);
    if (hides) for (const s of [-1, 1]) for (let i = 0; i < 3; i++) pen.limb(wear.skin, [[s * 0.28 + (i - 1) * 0.055, -0.9], [s * 0.28 + (i - 1) * 0.055, -0.78]], [0.026, 0.026]);
    pen.at(0, hides ? -1.2 : -0.86, 1, (p) => {
      p.form(steel, (c) => {
        c.moveTo(-0.54, 0.03);
        c.quadraticCurveTo(-0.5, -0.26, 0, -0.28);
        c.quadraticCurveTo(0.5, -0.26, 0.54, 0.03);
        c.closePath();
      });
      p.box(steel, -0.12, -0.37, 0.24, 0.1, 0.04);
    }, hides ? -0.12 : 0);
    // Something fell beside it
    pen.poly(show.gold, [[0.56, 0.02], [0.62, -0.1], [0.84, -0.04], [0.74, 0.04]]);
  },
  (pen, show, wear, k, hides) => { // A hill in the picnic cloth
    const { look, colors, red, gold, brown } = show;
    const tone = colors[wrap(k, colors.length)];
    if (hides) pen.at(0.5, -0.08, 1, (p) => legsOut(p, wear, 0.46));
    const cloth = (c: Ctx) => traceSmooth(c, hides ? [[-0.96, 0.02], [-0.84, -0.16], [-0.56, -0.5], [-0.24, -0.64], [0.1, -0.42], [0.44, -0.36], [0.74, -0.14], [0.8, 0.04], [0, 0.12]] : [[-0.96, 0.02], [-0.8, -0.18], [-0.3, -0.22], [0.3, -0.2], [0.76, -0.18], [0.92, 0.04], [0, 0.12]]);
    pen.form(look.pale, cloth);
    pen.clip(cloth, () => {
      for (let i = -5; i < 6; i++) pen.flat(withAlpha(tone, 0.72), i * 0.24, -0.8, 0.12, 1);
      for (let i = 0; i < 6; i++) pen.flat(withAlpha(tone, 0.6), -1.1, -0.74 + i * 0.2, 2.2, 0.1);
    });
    // Basket and cake stay where they are
    pen.at(-0.52, hides ? -0.42 : -0.16, 0.8, (p) => {
      p.stroke(brown, 0.04, (c) => c.arc(0, -0.2, 0.2, Math.PI, TAU));
      p.poly(light(look, brown, 0.3), [[-0.26, -0.24], [0.26, -0.24], [0.2, 0.05], [-0.2, 0.05]]);
      scrawl(p, brown, 0, -0.1, 0.36, 0.12, 8);
    }, hides ? -0.4 : 0);
    pen.at(0.14, hides ? -0.42 : -0.16, 0.8, (p) => {
      p.poly(gold, [[-0.2, -0.16], [0.2, -0.16], [0.2, 0.04], [-0.2, 0.04]]);
      p.ball(red, 0, -0.2, 0.06);
    }, hides ? 0.1 : 0);
  },
  (pen, show, wear, k, hides, other) => { // Two of these are not flowers
    const { greens, colors } = show;
    for (const i of [0, 2, 3, 5, 6, 1, 4]) {
      const face = hides && (i === 1 || i === 4);
      const [x, h] = [-0.84 + i * 0.28, face ? 1.06 + 0.02 * i : 0.68 + 0.26 * Math.abs(Math.sin(i * 1.9 + k))];
      const color = colors[wrap(k + i, colors.length)];
      pen.limb(greens[wrap(i, 3)], [[x, 0], [x + 0.03, -h]], [0.035, 0.03]);
      leaf(pen, greens[wrap(i + 1, 3)], x + 0.1, -h * 0.45, 0.3, -0.6);
      const [n, r] = face ? [10, 0.27] : [8, 0.2];
      for (let j = 0; j < n; j++) leaf(pen, color, ...polar(r, (j / n) * TAU + k, x, -h), 0.24, (j / n) * TAU + k);
      if (face) pen.at(x, -h + 0.01, 0.17, (p) => drawHead(p, { ...(i === 1 ? wear : other), hat: 'none', style: 0 }, 0, i === 1 ? 'smile' : 'puff'));
      else cutRound(pen, distinct(color, [show.gold, show.look.pale], 80), x, -h, 0.11, 0.11, k + i, 9);
    }
    for (let i = 0; i < 6; i++) leaf(pen, greens[wrap(i, 3)], -0.86 + i * 0.34, -0.1, 0.4, i % 2 ? -0.9 : -2.2);
  },
  (pen, show, wear, k, hides) => { // A heap of leaves, nearly complete
    const { colors, brown, gold, red } = show;
    if (hides) pen.at(-0.08, -0.84, 0.19, (h) => drawHead(h, { ...wear, hat: 'none' }, k % 2 ? 1 : -1, 'smile'));
    const tones = [gold, red, colors[wrap(k, colors.length)], lerpColor(gold, brown, 0.4)];
    for (let i = 0; i < 34; i++) {
      const row = i < 6 ? 0 : i < 14 ? 1 : i < 23 ? 2 : 3;
      const [first, count] = [[0, 6], [6, 8], [14, 9], [23, 11]][row];
      const x = ((i - first + 0.5) / count - 0.5) * (0.9 + row * 0.36);
      leaf(pen, tones[wrap(i * 3 + (i >> 2), 4)], x, -0.62 + row * 0.19, 0.34, i * 2.1);
    }
    if (hides) leaf(pen, tones[1], -0.02, -1.06, 0.28, 0.4);
    pen.line(brown, 0.05, [0.66, 0.02], [0.92, -1.3]);
    pen.poly(show.steel, [[0.54, -0.02], [0.8, 0.03], [0.76, 0.12], [0.5, 0.07]]);
  },
  (pen, show, wear, k, hides) => { // Behind the ice cream cart
    const { look, colors, coal, gold, brown } = show;
    const tone = colors[wrap(k + 1, colors.length)];
    if (hides) for (const [x, i] of [[-0.16, 0], [0.04, 1]] as const) {
      pen.limb(i ? wear.low : deep(look, wear.low, 0.16), [[x, -0.5], [x, -0.06]], [0.065, 0.052]);
      pen.limb(wear.shoe, [[x, -0.02], [x + 0.13, 0]], [0.05, 0.04]);
    }
    pen.line(brown, 0.05, [0, -0.6], [0, -1.7]);
    for (let i = 0; i < 4; i++) pen.form(i % 2 ? look.pale : tone, (c) => {
      const [l, r] = [-0.8 + i * 0.4, -0.4 + i * 0.4];
      c.moveTo(0, -2.02);
      c.quadraticCurveTo(l, -1.94, l, -1.56);
      c.lineTo(r, -1.56);
      c.quadraticCurveTo(r, -1.94, 0, -2.02);
    });
    if (hides) {
      pen.at(0.32, -1.12, 0.16, (h) => drawHead(h, wear, 1, 'open'));
      pen.limb(wear.top, [[0.3, -0.9], [0.56, -0.98]], [0.05, 0.045]);
      pen.ball(wear.skin, 0.6, -1.0, 0.05);
      pen.poly(gold, [[0.55, -1.06], [0.68, -1.06], [0.61, -0.86]]);
      pen.ball(look.single ? look.pale : near(look, 350, 0.66), 0.615, -1.12, 0.08);
    }
    pen.box(look.pale, -0.62, -0.96, 1.24, 0.6, 0.06);
    pen.box(tone, -0.68, -1.0, 1.36, 0.14, 0.04);
    for (const x of [-0.34, 0, 0.34]) {
      pen.poly(gold, [[x - 0.07, -0.66], [x + 0.07, -0.66], [x, -0.44]]);
      pen.disc(colors[wrap(Math.round(x * 3) + k, colors.length)], x, -0.7, 0.085);
    }
    for (const x of [-0.42, 0.42]) {
      cutRound(pen, coal, x, -0.18, 0.21, 0.21, k, 12);
      pen.disc(look.pale, x, -0.18, 0.09);
    }
  },
  (pen, show, wear, k, hides) => { // Stuck in the hollow log
    const { brown, look, greens } = show;
    if (hides) {
      pen.at(0.62, -0.3, 1.1, (p) => {
        p.ball(wear.low, 0, -0.02, 0.2, 0.19);
        for (const [y, i] of [[0.02, 0], [-0.1, 1]] as const) {
          p.limb(i ? wear.low : deep(look, wear.low, 0.16), [[0.08, y], [0.36, y - 0.1 + i * 0.02], [0.44, y + 0.14 - i * 0.3]], [0.08, 0.065, 0.05]);
          p.limb(wear.shoe, [[0.45, y + 0.16 - i * 0.32], [0.56, y + 0.1 - i * 0.3]], [0.052, 0.04]);
        }
      });
    }
    pen.poly(brown, [[-0.86, -0.6], [0.6, -0.66], [0.66, -0.04], [-0.84, 0.03]]);
    for (const y of [-0.46, -0.28, -0.12]) pen.curve(deep(look, brown, 0.3), 0.03, [[-0.5, y], [-0.1, y - 0.05], [0.4, y]]);
    pen.ball(light(look, brown, 0.45), -0.86, -0.29, 0.17, 0.32);
    pen.ball(deep(look, brown, 0.6), -0.86, -0.29, 0.11, 0.23);
    if (hides) eyesOf(pen, look, -0.86, -0.32, 0.05, -1);
    for (const [x, y] of [[-0.3, -0.66], [0.16, -0.68]]) {
      pen.box(look.pale, x - 0.035, y - 0.12, 0.07, 0.16, 0.02);
      pen.form(show.red, (c) => c.arc(x, y - 0.1, 0.13, Math.PI, TAU));
      for (const d of [-0.06, 0.05]) pen.disc(look.pale, x + d, y - 0.15, 0.022);
    }
    leaf(pen, greens[wrap(k, 3)], 0.42, -0.68, 0.34, -0.9);
  },
];

/** Large, at a large tree, and not finished with counting */
function drawSeeker(pen: Pen, show: Show, wear: Wear, k: number) {
  const { look, brown, greens, colors, red } = show;
  pen.poly(brown, [[0.52, 0.06], [0.62, -1.5], [0.36, -2.3], [0.56, -2.36], [0.84, -1.8], [1.1, -2.4], [1.28, -2.3], [1.08, -1.4], [1.24, 0.06]]);
  for (const x of [0.78, 0.92, 1.04]) pen.line(light(look, brown, 0.35), 0.035, [x, -0.3], [x - 0.02, -1.3]);
  const crown = greens[wrap(k + 1, 3)];
  cutRound(pen, deep(look, crown, 0.14), 1.44, -2.62, 0.84, 0.66, k, 15);
  cutRound(pen, crown, 0.34, -2.66, 0.9, 0.64, k + 2, 15);
  cutRound(pen, light(look, crown, 0.2), 0.9, -3.1, 0.86, 0.6, k + 4, 15);
  scrawl(pen, light(look, crown, 0.5), 0.9, -3.1, 0.8, 0.26, 9);
  for (const [x, y] of [[0.1, -2.5], [1.5, -2.5], [0.7, -2.74], [1.2, -2.98]]) leaf(pen, show.gold, x, y, 0.26, x * 7);
  const coat = distinct(crown, [red, colors[0], look.pale], 120);
  pen.at(0.12, 0.06, 2.0, (p) => drawPerson(p, { ...wear, top: coat, trim: look.pale, cloth: 1, sleeve: 0.95, legs: 'shorts', hat: 'cap', hatColor: distinct(coat, colors, 100), child: true, build: 1.1 }, { hip: [-0.02, -0.42], neck: [0.08, -0.72], hands: [[0.26, -0.86], [0.24, -0.84]], feet: [[-0.16, 0], [0.04, 0]], arms: [1, 1], mood: 'shut', nod: 0.1 }));
  // The count goes up in small paper dots
  for (let i = 0; i < 6; i++) cutRound(pen, colors[wrap(i + k, colors.length)], -0.36 - i * 0.12 - Math.sin(i) * 0.1, -1.9 - i * 0.24, 0.07 + i * 0.012, 0.07 + i * 0.012, i, 8);
}

// scheme-mode: semantic — bg for the paper's tint, foregrounds for the park and everybody in it
export const hideAndSeekPark: PatternGenerator = {
  name: 'hide-and-seek-park',
  displayName: 'Hide and Seek Park',
  description:
    'A park cut out of paper where everybody hides badly: feet under a bush, a hat behind a statue, somebody dressed as a lamp, twins in one coat, a straw in the pond, an ostrich in a bucket. The seeker still counts.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const parkSize = getParam(options, paramDefs, 'parkSize');
    const hiders = getParam(options, paramDefs, 'hiders');
    const cover = getParam(options, paramDefs, 'cover');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.15 * parkSize, 28);
    const [slideX, slideY, firstCover, firstTone, hue, side] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const scrapAt = forkPlaces(rand);
    const colors = look.brights;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new PaperPen(ctx, look, unit, [0.035, 0.03]);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const green = (level: number, turn = 0) => (single ? (night ? lerpColor(bg, colors[0], level / 110) : lerpColor(ink, pale, level / 100)) : vivid(look, 140 + turn, level, night ? 38 : 44));
    const hills = single
      ? [0.1, 0.18, 0.26, 0.14].map((level) => lerpColor(bg, colors[0], level))
      : (night ? [22, 28, 18, 25] : [72, 64, 78, 68]).map((level, i) => vivid(look, [140, 140, 95, 165][wrap(i + Math.floor(hue * 4), 4)], level, night ? 34 : 44));
    const show: Show = {
      look,
      colors,
      greens: night ? [green(42), green(50, -20), green(36, 15)] : [green(36), green(46, -20), green(28, 15)],
      water: single ? lerpColor(ink, pale, 0.6) : vivid(look, 205, night ? 44 : 58, 55),
      gold: near(look, 45, night ? 0.84 : 0.76),
      red: near(look, 6, 0.5),
      brown: single ? lerpColor(ink, pale, 0.36) : lerpColor(near(look, 26, 0.4), ink, 0.06),
      steel: lerpColor(ink, pale, 0.68),
      coal: lerpColor(ink, pale, night ? 0.3 : 0.14),
      stone: lerpColor(ink, pale, 0.72),
      path: single ? lerpColor(bg, colors[0], 0.06) : night ? vivid(look, 40, 40, 34) : lerpColor(near(look, 40, 0.86), pale, 0.4),
    };
    const offX = (slideX - 0.5) * PLACE * 0.8;
    const offY = 1.0 + (slideY - 0.5) * 0.9;
    const top = (row: number, x: number) => offY + row * SHEET + 0.2 * Math.sin(x * 0.55 + row * 2.1 + firstTone * 6) + 0.08 * Math.sin(x * 1.5 + row * 4);
    pen.flat(hills[0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const [firstRow, lastRow] = [Math.floor((-halfY - offY) / SHEET) - 1, Math.ceil((halfY - offY + 3.4) / SHEET)];
    for (let row = firstRow; row <= lastRow; row++) {
      const sheet = hills[wrap(row + Math.floor(firstTone * 4), 4)];
      const isPath = wrap(row, 3) === 1;
      // The sheet, a little torn along the upper edge, throws its shadow on the one behind
      const step = 0.24;
      const first = Math.floor((-halfX - 0.4) / step);
      const last = Math.ceil((halfX + 0.4) / step);
      const edge = (lift: number) => (c: Ctx) => {
        c.moveTo(first * step, halfY + 0.2);
        for (let i = first; i <= last; i++) {
          const x = i * step;
          c.lineTo(x, top(row, x) - 0.62 + 0.022 * Math.sin(i * 2.9 + row) + lift);
        }
        c.lineTo(last * step, halfY + 0.2);
        c.closePath();
      };
      if (top(row, 0) - 1.2 > halfY + 0.6 && top(row, halfX) - 1.2 > halfY + 0.6) {
        // Only what is tall reaches into the picture from here
      } else {
        pen.form(withAlpha(ink, night ? 0.3 : 0.16), edge(-0.06), 0);
        pen.form(lerpColor(sheet, pale, night ? 0.24 : 0.6), edge(-0.025), 0);
        pen.form(sheet, edge(0.01), 0);
      }
      const shift = offX + wrap(row, 2) * PLACE * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / PLACE) - 2, Math.ceil((halfX - shift) / PLACE) + 1];
      if (isPath) {
        // A path of another paper
        const way = (low: number) => Array.from({ length: last - first + 1 }, (_, j): Dot => {
          const i = first + j;
          const x = i * step;
          return [x, top(row, x) + low + 0.03 * Math.sin(i * 1.7)];
        });
        pen.poly(show.path, [...way(0.14), ...way(0.52).reverse()]);
      }
      for (let i = Math.floor(-halfX / 0.7) - 1; i * 0.7 < halfX + 0.7; i++) {
        const own = rolls(scrapAt(row, i), 7);
        const x = (i + own[0]) * 0.7;
        const y = top(row, x) - 0.4 + own[1] * 1.1;
        if (own[2] > cover * 0.62) continue;
        if (own[3] < 0.4) for (const t of [-0.5, 0, 0.5]) leaf(pen, show.greens[wrap(i + row, 3)], x + t * 0.12, y - 0.07, 0.2, -Math.PI / 2 + t);
        else if (own[3] < 0.75) {
          pen.line(show.greens[0], 0.026, [x, y], [x, y - 0.16]);
          flower(pen, show, x, y - 0.2, 0.09, pick(colors, own[4]), own[5] * 6);
        } else leaf(pen, pick(colors, own[4]), x, y, 0.17, own[5] * 6);
      }
      for (let i = from; i <= to; i++) {
        const own = rolls(placeAt(row, i), 7);
        const seeks = wrap(row, 4) === 0 && wrap(i + row, 6) === 0;
        const after = wrap(row, 4) === 0 && wrap(i - 1 + row, 6) === 0;
        const x = shift + i * PLACE + (seeks || after ? 0 : (own[0] - 0.5) * 0.4);
        if (Math.abs(x) > halfX + 2.6) continue;
        const y = top(row, x) + 0.06;
        const wear = wearOf(look, wearAt(row, i, 0), sheet, colors);
        const other = wearOf(look, wearAt(row, i, 1), sheet, colors);
        if (seeks) {
          pen.at(x + (side < 0.5 ? 0.2 : 0.9), y + 0.1, 1, (p) => drawSeeker(p, show, wear, row + i), 0, side >= 0.5);
          continue;
        }
        const k = i * 5 + row * 3 + Math.floor(firstCover * COVERS.length);
        // The seeker needs room, so only something low stands beside
        // The same goes for the places in front of the seeker's feet
        const seekerX = offX + wrap(row - 1, 2) * PLACE * 0.5 - (row - 1) * PLACE;
        const before = wrap(row, 4) === 1 && Math.abs(wrap(x - seekerX + 3 * PLACE, 6 * PLACE) - 3 * PLACE) < PLACE * 0.85;
        const kind = after || before ? [0, 5, 9, 13][Math.floor(own[1] * 4)] : wrap(k, COVERS.length);
        pen.at(x + (after ? 0.62 : 0), y, after ? 0.86 : 0.98, (p) => COVERS[kind](p, show, wear, k, own[2] < hiders, other), 0, own[3] < 0.5);
        // More green between two places
        if (own[4] < cover * 0.6 && !after) pen.at(x + PLACE * 0.5, y + 0.16, 0.5 + own[5] * 0.24, (p) => {
          const tone = show.greens[wrap(i + row, 3)];
          if (own[6] < 0.5) cutBush(p, tone, 0.7, 0.8, 6, k);
          else {
            p.poly(show.brown, [[-0.07, 0.04], [-0.05, -0.4], [0.05, -0.4], [0.07, 0.04]]);
            for (const [low, w] of [[-0.3, 0.52], [-0.8, 0.42], [-1.26, 0.3]]) p.poly(low === -0.8 ? light(look, tone, 0.14) : tone, [[-w, low], [0, low - 0.76], [w, low]]);
          }
        });
      }
    }
    ctx.restore();
  },
};
