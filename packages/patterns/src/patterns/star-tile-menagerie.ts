import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'tileSize', label: 'Tile size', type: 'slider', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { key: 'animals', label: 'Animals', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.95 },
  { key: 'glaze', label: 'Glaze', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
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

/** The colours of one animal on its tile */
interface Paint {
  main: string;
  second: string;
  pale: string;
  dark: string;
  accent: string;
}

type Beast = (pen: Pen, paint: Paint) => void;

/** Two squares over each other: the points touch the neighbours, and what is left between four stars is a cross */
const INNER = Math.SQRT1_2 / Math.cos(Math.PI / 8);
const STAR: readonly Dot[] = Array.from({ length: 16 }, (_, k) => polar(k % 2 ? INNER : 1, (k * Math.PI) / 8));
/** The cross around (1, 1), when stars stand at even places */
const CROSS: readonly Dot[] = [0, 1, 2, 3].flatMap((q) => {
  const a = (q * Math.PI) / 2;
  // One quarter runs along the star at the upper left
  return [STAR[0], STAR[1], STAR[2], STAR[3]].map(([x, y]): Dot => {
    const [dx, dy] = [x - 1, y - 1];
    return [dx * Math.cos(a) - dy * Math.sin(a), dx * Math.sin(a) + dy * Math.cos(a)];
  }).reverse();
});

const eye = (pen: Pen, x: number, y: number, r: number, { pale, dark }: Paint, look: number = 0.25) => {
  pen.disc(pale, x, y, r);
  pen.disc(dark, x + r * look, y, r * 0.56);
};

const sleepy = (pen: Pen, x: number, y: number, r: number, color: string) => pen.arc(color, r * 0.45, x, y - r * 0.4, r, 0.25, Math.PI - 0.25);

const BEASTS: readonly Beast[] = [
  // A hare that looks back
  (pen, c) => {
    for (const [to, x] of [[[0.68, 0.36], 0.3], [[0.56, 0.52], 0.2]] as const) pen.limb(c.main, [[x, 0.14], [x + 0.2, 0.34], to], [0.1, 0.06, 0.045]);
    pen.limb(c.main, [[-0.3, 0.26], [-0.16, 0.5], [-0.62, 0.56]], [0.15, 0.07, 0.05]);
    pen.ball(c.pale, -0.6, 0.06, 0.12);
    pen.blob(c.main, [[-0.56, 0.26], [-0.5, -0.06], [-0.16, -0.18], [0.2, -0.16], [0.42, 0.02], [0.34, 0.26], [0.02, 0.36], [-0.34, 0.42]]);
    pen.arc(c.dark, 0.026, -0.28, 0.16, 0.22, Math.PI * 1.1, Math.PI * 1.95);
    for (const [x, y] of [[-0.06, 0.0], [0.08, 0.1], [0.02, -0.08], [-0.02, 0.18]]) pen.disc(c.second, x, y, 0.035);
    pen.limb(c.main, [[0.26, -0.02], [0.24, -0.26]], [0.15, 0.1]);
    for (const [x, y] of [[0.66, -0.52], [0.52, -0.7]] as const) {
      pen.limb(c.main, [[0.2, -0.44], [(0.2 + x) / 2 + 0.02, (-0.44 + y) / 2 - 0.04], [x, y]], [0.06, 0.1, 0.03]);
      pen.limb(c.second, [[0.32, (-0.44 + y) / 2 + 0.05], [x * 0.92, y * 0.92 - 0.02]], [0.04, 0.015], 0);
    }
    pen.blob(c.main, [[0.3, -0.46], [0.14, -0.56], [-0.06, -0.48], [-0.16, -0.34], [-0.02, -0.26], [0.22, -0.26]]);
    pen.disc(c.accent, -0.145, -0.37, 0.034);
    eye(pen, 0.08, -0.42, 0.055, c, -0.3);
    for (const y of [-0.34, -0.3]) pen.line(c.dark, 0.012, [-0.06, y], [-0.26, y + 0.02 + (y + 0.32) * 2]);
  },
  // A gazelle on its toes
  (pen, c) => {
    for (const [a, b] of [[-0.34, [[-0.44, 0.34], [-0.3, 0.66]]], [0.2, [[0.4, 0.2], [0.3, 0.42]]]] as const) pen.limb(c.second, [[a, 0.1], ...b], [0.09, 0.045, 0.032]);
    pen.blob(c.main, [[-0.52, 0.0], [-0.36, -0.14], [0.0, -0.1], [0.24, -0.2], [0.36, -0.02], [0.22, 0.18], [-0.08, 0.16], [-0.4, 0.22]]);
    pen.limb(c.pale, [[-0.36, 0.15], [-0.06, 0.11], [0.2, 0.13]], [0.03, 0.045, 0.02], 0);
    pen.curve(c.dark, 0.045, [[-0.42, 0.05], [-0.06, 0.03], [0.24, 0.04]]);
    pen.limb(c.main, [[-0.5, -0.02], [-0.66, 0.1], [-0.68, 0.24]], [0.05, 0.035, 0.05]);
    for (const [a, b] of [[-0.32, [[-0.18, 0.38], [-0.12, 0.7]]], [0.2, [[0.24, 0.42], [0.14, 0.72]]]] as const) pen.limb(c.main, [[a, 0.08], ...b], [0.12, 0.05, 0.032]);
    pen.limb(c.main, [[0.2, -0.04], [0.36, -0.26], [0.32, -0.44]], [0.15, 0.085, 0.08]);
    for (const d of [0, 0.12]) pen.limb(c.dark, [[0.3 + d * 0.5, -0.52], [0.16 + d * 1.2, -0.68], [0.04 + d * 1.6, -0.72 - d * 0.6]], [0.034, 0.03, 0.012]);
    pen.limb(c.main, [[0.24, -0.46], [0.08, -0.5]], [0.05, 0.02]);
    pen.limb(c.main, [[0.34, -0.47], [0.5, -0.42], [0.62, -0.34]], [0.095, 0.075, 0.05]);
    pen.disc(c.dark, 0.655, -0.335, 0.03);
    pen.line(c.pale, 0.03, [0.44, -0.42], [0.56, -0.35]);
    eye(pen, 0.4, -0.48, 0.045, c);
  },
  // A peacock is careful with its feathers
  (pen, c) => {
    for (let i = 0; i < 9; i++) {
      const a = 1.72 + i * 0.262;
      const r = 0.68 + 0.17 * Math.abs(Math.cos(a * 4)) ** 2;
      pen.limb(i % 2 ? c.second : c.main, [[-0.06, 0.1], polar(r * 0.55, a + 0.05, -0.03, 0.05), polar(r, a, 0, 0)], [0.04, 0.075, 0.1]);
      pen.disc(c.accent, ...polar(r - 0.01, a), 0.07);
      pen.disc(c.dark, ...polar(r + 0.01, a), 0.036);
    }
    for (const x of [0.06, 0.18]) pen.line(c.dark, 0.03, [x, 0.26], [x + 0.02, 0.6], [x + 0.12, 0.62]);
    pen.blob(c.main, [[-0.22, 0.1], [-0.04, -0.08], [0.2, -0.12], [0.34, 0.04], [0.26, 0.24], [0.02, 0.32], [-0.16, 0.24]]);
    pen.blob(c.second, [[-0.16, 0.12], [0.02, 0.0], [0.18, 0.04], [0.12, 0.18], [-0.04, 0.22]], 0.016);
    pen.limb(c.main, [[0.2, 0.0], [0.32, -0.2], [0.2, -0.36]], [0.13, 0.075, 0.07]);
    pen.ball(c.main, 0.2, -0.4, 0.105);
    for (const a of [-2.2, -1.8, -1.4]) {
      pen.line(c.dark, 0.016, polar(0.1, a, 0.2, -0.4), polar(0.2, a, 0.2, -0.4));
      pen.disc(c.accent, ...polar(0.215, a, 0.2, -0.4), 0.026);
    }
    pen.poly(c.accent, [[0.29, -0.44], [0.43, -0.37], [0.28, -0.35]], 0.014);
    eye(pen, 0.23, -0.42, 0.04, c);
    // The umbrella is small, but it is the thought that counts
    pen.line(c.dark, 0.026, [0.38, 0.12], [0.44, -0.62]);
    pen.limb(c.second, [[0.24, 0.06], [0.39, 0.02]], [0.06, 0.035]);
    pen.form(c.pale, (g) => {
      g.moveTo(0.12, -0.58);
      g.bezierCurveTo(0.14, -0.94, 0.72, -0.98, 0.76, -0.62);
      g.quadraticCurveTo(0.66, -0.68, 0.55, -0.61);
      g.quadraticCurveTo(0.44, -0.68, 0.33, -0.59);
      g.quadraticCurveTo(0.22, -0.66, 0.12, -0.58);
    });
    for (const x of [0.32, 0.56]) pen.curve(c.accent, 0.03, [[0.44, -0.86], [mix(0.44, x, 0.7), -0.76], [x, -0.63]]);
  },
  // A fish that swims around the point
  (pen, c) => {
    const R = 0.47;
    const at = (a: number, r = R): Dot => polar(r, a);
    for (const [a, r] of [[-2.35, 0.86], [-1.57, 0.88], [-0.78, 0.84], [0, 0.78]] as const) pen.poly(c.second, [at(a - 0.34, 0.6), at(a - 0.04, r), at(a + 0.26, 0.6)]);
    pen.poly(c.second, [at(-3.5, 0.42), at(-4.1, 0.86), at(-3.95, 0.5), at(-4.25, 0.24)]);
    const line = Array.from({ length: 9 }, (_, i): Dot => at(-3.7 + i * 0.52));
    pen.limb(c.main, line, [0.05, 0.12, 0.18, 0.21, 0.225, 0.22, 0.21, 0.19, 0.12]);
    for (let i = 0; i < 9; i++) for (const d of i % 2 ? [-0.075, 0.075] : [0]) pen.arc(c.dark, 0.022, ...at(-3.0 + i * 0.3, R + d), 0.065, -3.0 + i * 0.3 + Math.PI / 2 + 0.9, -3.0 + i * 0.3 + Math.PI * 1.5 - 0.9 + 0.9);
    pen.curve(c.pale, 0.045, [at(-0.25, 0.29), at(-0.12, 0.42), at(-0.16, 0.6)]);
    eye(pen, ...at(0.14, 0.53), 0.06, c, 0);
    pen.arc(c.dark, 0.022, ...at(0.52, 0.42), 0.07, 0.2, 1.7);
    traceTiny(pen, c.accent, 0, 0, 0.17);
    for (const [a, r, s] of [[0.86, 0.56, 0.045], [1.05, 0.68, 0.034], [0.86, 0.76, 0.025]]) pen.stroke(c.main, 0.018, (g) => g.ellipse(...at(a, r), s, s, 0, 0, TAU));
  },
  // A camel with cold feet
  (pen, c) => {
    const sock = (x: number, y: number, tone: string) => {
      pen.limb(tone, [[x, y - 0.24], [x, y - 0.04], [x + 0.09, y - 0.01]], [0.062, 0.058, 0.05]);
      pen.line(c.pale, 0.035, [x - 0.05, y - 0.2], [x + 0.05, y - 0.2]);
      pen.line(c.pale, 0.025, [x - 0.045, y - 0.11], [x + 0.045, y - 0.11]);
    };
    for (const [x, y] of [[-0.24, 0.62], [0.24, 0.62]]) {
      pen.limb(c.second, [[x, 0.14], [x, y - 0.1]], [0.09, 0.04]);
      sock(x, y, c.accent);
    }
    pen.limb(c.main, [[-0.46, 0.04], [-0.62, 0.18], [-0.6, 0.32]], [0.04, 0.03, 0.045]);
    pen.blob(c.main, [[-0.5, 0.12], [-0.48, -0.1], [-0.34, -0.44], [-0.2, -0.46], [-0.08, -0.22], [0.04, -0.44], [0.18, -0.44], [0.3, -0.12], [0.38, 0.06], [0.24, 0.26], [-0.36, 0.28]]);
    pen.poly(c.second, [[-0.24, -0.46], [0.08, -0.46], [0.02, -0.16], [0.1, 0.12], [-0.28, 0.12], [-0.16, -0.16]], 0.016);
    for (const y of [-0.02, 0.06]) pen.line(c.pale, 0.026, [-0.2, y], [0.04, y]);
    for (const x of [-0.24, -0.15, -0.06, 0.03, 0.1]) pen.line(c.accent, 0.022, [x, 0.13], [x, 0.19]);
    for (const [x, y] of [[-0.4, 0.68], [0.1, 0.7]]) {
      pen.limb(c.main, [[x, 0.16], [x, y - 0.1]], [0.1, 0.045]);
      sock(x, y, c.accent);
    }
    pen.limb(c.main, [[0.3, 0.08], [0.52, 0.06], [0.56, -0.22], [0.5, -0.4]], [0.12, 0.09, 0.07, 0.07]);
    pen.limb(c.main, [[0.46, -0.52], [0.4, -0.6]], [0.035, 0.02]);
    pen.limb(c.main, [[0.48, -0.44], [0.62, -0.42], [0.74, -0.36]], [0.09, 0.075, 0.065]);
    eye(pen, 0.55, -0.47, 0.045, c, 0.2);
    pen.line(c.dark, 0.018, [0.5, -0.56], [0.6, -0.53]);
    pen.curve(c.dark, 0.018, [[0.68, -0.32], [0.73, -0.34], [0.78, -0.31]]);
    for (const [x, y] of [[0.46, 0.5], [0.56, 0.56], [-0.6, 0.5]]) pen.curve(c.dark, 0.02, [[x, y], [x + 0.03, y + 0.05], [x - 0.01, y + 0.09], [x + 0.03, y + 0.14]]);
  },
  // A fox that is its own pillow
  (pen, c) => {
    const at = (a: number, r: number): Dot => polar(r, a, 0, 0.03);
    pen.limb(c.main, Array.from({ length: 8 }, (_, i): Dot => at(-2.5 + i * 0.5, 0.4)), [0.22, 0.28, 0.3, 0.31, 0.31, 0.3, 0.28, 0.22]);
    pen.curve(c.dark, 0.026, [at(-0.1, 0.24), at(0.4, 0.2), at(0.9, 0.24)]);
    pen.limb(c.second, Array.from({ length: 7 }, (_, i): Dot => at(0.75 + i * 0.36, 0.54 - i * 0.012)), [0.08, 0.14, 0.18, 0.2, 0.19, 0.16, 0.1]);
    pen.limb(c.pale, [at(2.45, 0.49), at(2.7, 0.47), at(2.95, 0.46)], [0.17, 0.14, 0.05], 0);
    pen.at(-0.28, -0.1, 0.36, (h) => {
      for (const s of [-1, 1]) {
        h.poly(c.main, [[s * 0.18, -0.6], [s * 0.86, -1.06], [s * 0.88, -0.2]]);
        h.facet(c.dark, [s * 0.46, -0.6], [s * 0.76, -0.84], [s * 0.76, -0.44]);
      }
      h.blob(c.main, [[0, -0.62], [0.72, -0.46], [0.8, -0.02], [0.3, 0.42], [0, 0.72], [-0.3, 0.42], [-0.8, -0.02], [-0.72, -0.46]]);
      for (const s of [-1, 1]) {
        h.form(c.pale, (g) => {
          g.moveTo(s * 0.02, 0.66);
          g.quadraticCurveTo(s * 0.1, 0.2, s * 0.76, -0.02);
          g.quadraticCurveTo(s * 0.4, 0.42, s * 0.02, 0.66);
        }, 0);
        sleepy(h, s * 0.36, -0.02, 0.15, c.dark);
      }
      h.disc(c.dark, 0, 0.64, 0.12);
    }, -0.55, false, 0.06);
  },
  // A lion whose mane was made for this tile
  (pen, c) => {
    pen.poly(c.second, Array.from({ length: 32 }, (_, k): Dot => polar(k % 2 ? 0.58 : k % 4 ? 0.74 : 0.87, (k * Math.PI) / 16)));
    pen.poly(c.main, Array.from({ length: 24 }, (_, k): Dot => polar(k % 2 ? 0.47 : 0.62, (k * Math.PI) / 12)), 0.016);
    for (const s of [-1, 1]) {
      pen.ball(c.main, s * 0.32, -0.32, 0.12);
      pen.disc(c.accent, s * 0.32, -0.32, 0.06);
    }
    pen.ball(c.pale, 0, 0.02, 0.4, 0.38);
    for (const s of [-1, 1]) {
      eye(pen, s * 0.16, -0.06, 0.07, c, -s * 0.2);
      pen.line(c.dark, 0.024, [s * 0.09, -0.18], [s * 0.24, -0.17]);
      pen.ball(c.pale, s * 0.095, 0.2, 0.115, 0.09, 0, 0.018);
      for (const d of [-0.02, 0.05]) pen.line(c.dark, 0.014, [s * 0.18, 0.2 + d], [s * 0.42, 0.18 + d * 2.4]);
    }
    pen.poly(c.accent, [[-0.075, 0.08], [0.075, 0.08], [0, 0.17]], 0.016);
    pen.arc(c.dark, 0.02, 0, 0.26, 0.07, 0.2, Math.PI - 0.2);
  },
  // An owl with its arms full of star
  (pen, c) => {
    for (const s of [-1, 1]) {
      for (const [a, r] of [[-2.36, 0.88], [-2.75, 0.76], [-3.14, 0.86], [-3.55, 0.7]] as const) {
        const [x, y] = polar(r, a);
        pen.limb(c.second, [[s * -0.1, 0.0], [s * x * 0.6, y * 0.6 + 0.02], [s * x, y]], [0.12, 0.13, 0.04]);
      }
      pen.limb(c.main, [[s * 0.12, -0.02], [s * 0.36, -0.14], [s * 0.5, -0.3]], [0.18, 0.15, 0.06]);
    }
    pen.poly(c.second, [[-0.16, 0.4], [0.16, 0.4], [0.1, 0.74], [0, 0.84], [-0.1, 0.74]]);
    pen.blob(c.main, [[0, -0.46], [0.26, -0.4], [0.32, -0.08], [0.28, 0.3], [0, 0.52], [-0.28, 0.3], [-0.32, -0.08], [-0.26, -0.4]]);
    for (const s of [-1, 1]) pen.poly(c.main, [[s * 0.06, -0.42], [s * 0.28, -0.68], [s * 0.3, -0.32]]);
    for (let j = 0; j < 3; j++) for (let i = 0; i <= 2 - (j > 1 ? 1 : 0); i++) pen.arc(c.pale, 0.034, (i - (j > 1 ? 0.5 : 1)) * 0.15, 0.1 + j * 0.1, 0.06, 0.1, Math.PI - 0.1);
    for (const s of [-1, 1]) {
      pen.ball(c.pale, s * 0.135, -0.24, 0.14, undefined, 0, 0.018);
      pen.disc(c.dark, s * 0.115, -0.24, 0.07);
      pen.disc(c.pale, s * 0.1, -0.265, 0.024);
      for (const d of [0.05, 0.12]) pen.line(c.accent, 0.03, [s * d, 0.5], [s * d, 0.58]);
    }
    pen.poly(c.accent, [[-0.05, -0.17], [0.05, -0.17], [0, -0.05]], 0.014);
  },
  // A snake that likes order
  (pen, c) => {
    const line = Array.from({ length: 19 }, (_, i): Dot => {
      const a = -0.8 - i * 0.6;
      return polar(0.77 - i * 0.034, a);
    });
    pen.limb(c.main, line, line.map((_, i) => 0.016 + Math.min(1, i / 7) * 0.082));
    line.slice(3, -1).forEach(([x, y], i) => pen.at(x, y, 1, (p) => p.facet(i % 2 ? c.second : c.accent, [-0.07, 0], [0, -0.05], [0.07, 0], [0, 0.05]), -0.8 - (i + 3) * 0.6 - Math.PI / 2));
    const [hx, hy] = line[18];
    pen.at(hx, hy, 1, (p) => {
      p.line(c.accent, 0.022, [0.14, 0], [0.24, 0], [0.29, -0.04]);
      p.line(c.accent, 0.022, [0.24, 0], [0.29, 0.04]);
      p.blob(c.main, [[-0.12, -0.08], [0.04, -0.13], [0.17, -0.05], [0.17, 0.05], [0.04, 0.13], [-0.12, 0.08]]);
      for (const s of [-1, 1]) eye(p, 0.05, s * 0.07, 0.035, c);
    }, 0.3);
  },
  // A tortoise carries its own tiles
  (pen, c) => {
    for (const a of [-2.36, -0.78, 0.78, 2.36]) pen.limb(c.second, [polar(0.4, a), polar(0.66, a + 0.06), polar(0.82, a)], [0.13, 0.11, 0.06]);
    pen.limb(c.second, [[0, 0.5], [0.04, 0.78]], [0.07, 0.015]);
    pen.limb(c.second, [[0, -0.42], [0, -0.66]], [0.11, 0.13]);
    for (const s of [-1, 1]) eye(pen, s * 0.065, -0.7, 0.038, c, 0);
    pen.arc(c.dark, 0.016, 0, -0.63, 0.04, 0.2, Math.PI - 0.2);
    const ring = (r: number, k = 8, from = Math.PI / 8): Dot[] => Array.from({ length: k }, (_, i) => polar(r, from + (i * TAU) / k));
    pen.poly(c.main, ring(0.56));
    for (const p of ring(0.56)) pen.line(c.dark, 0.026, [p[0] * 0.5, p[1] * 0.5], p);
    pen.poly(c.accent, Array.from({ length: 16 }, (_, k): Dot => polar(k % 2 ? 0.2 : 0.29, (k * Math.PI) / 8)), 0.02);
    pen.disc(c.pale, 0, 0, 0.09);
    for (let k = 0; k < 8; k++) pen.disc(c.pale, ...polar(0.41, (k * Math.PI) / 4), 0.045);
  },
  // Eight points, eight arms
  (pen, c) => {
    for (let k = 0; k < 8; k++) {
      const a = Math.PI / 2 + (k * Math.PI) / 4;
      if (k === 4) continue;
      pen.limb(c.main, [polar(0.16, a, 0, 0.06), polar(0.42, a + (k % 2 ? 0.26 : -0.26), 0, 0.04), polar(0.66, a + (k % 2 ? 0.1 : -0.1)), polar(0.86, a)], [0.13, 0.1, 0.06, 0.022]);
      for (const [r, t] of [[0.36, 0.2], [0.49, 0.17], [0.61, 0.08]]) pen.disc(c.pale, ...polar(r, a + (k % 2 ? t : -t), 0, 0.03), 0.034 - r * 0.02);
    }
    pen.blob(c.main, [[0, -0.8], [0.25, -0.68], [0.31, -0.4], [0.24, -0.12], [0.26, 0.1], [0, 0.2], [-0.26, 0.1], [-0.24, -0.12], [-0.31, -0.4], [-0.25, -0.68]]);
    for (const [x, y, r] of [[-0.12, -0.62, 0.04], [0.06, -0.68, 0.03], [0.14, -0.55, 0.036]]) pen.disc(c.second, x, y, r);
    for (const s of [-1, 1]) {
      eye(pen, s * 0.12, -0.2, 0.085, c, s * 0.12);
      pen.disc(c.accent, s * 0.2, -0.06, 0.045);
    }
    pen.arc(c.dark, 0.024, 0, -0.08, 0.07, 0.25, Math.PI - 0.25);
  },
  // A heron folds itself
  (pen, c) => {
    pen.line(c.dark, 0.034, [-0.04, 0.3], [-0.02, 0.8], [0.1, 0.82]);
    pen.line(c.dark, 0.034, [0.06, 0.3], [0.24, 0.5], [0.0, 0.56]);
    pen.blob(c.main, [[-0.72, 0.42], [-0.46, 0.1], [-0.12, -0.12], [0.2, -0.08], [0.3, 0.1], [0.14, 0.32], [-0.24, 0.36]]);
    pen.blob(c.second, [[-0.6, 0.36], [-0.38, 0.1], [-0.08, 0.0], [0.1, 0.08], [-0.02, 0.22], [-0.3, 0.3]], 0.018);
    for (const d of [0, 0.09]) pen.curve(c.pale, 0.022, [[-0.42 + d, 0.3 - d * 0.4], [-0.22 + d, 0.16 - d * 0.3], [-0.02 + d * 0.6, 0.1 - d * 0.3]]);
    pen.limb(c.main, [[0.18, 0.02], [0.5, -0.06], [0.54, -0.34], [0.2, -0.38], [0.02, -0.56], [0.16, -0.72]], [0.13, 0.09, 0.075, 0.065, 0.06, 0.07]);
    pen.limb(c.accent, [[0.24, -0.72], [0.42, -0.66], [0.62, -0.6]], [0.05, 0.03, 0.01]);
    pen.ball(c.main, 0.18, -0.74, 0.095);
    for (const d of [0, 0.06]) pen.limb(c.dark, [[0.12, -0.8 + d], [-0.1, -0.84 + d], [-0.24, -0.76 + d]], [0.022, 0.018, 0.006], 0);
    eye(pen, 0.2, -0.75, 0.04, c);
  },
  // An elephant that salutes
  (pen, c) => {
    for (const x of [-0.38, 0.12]) pen.limb(c.second, [[x + 0.08, 0.2], [x + 0.08, 0.58]], [0.12, 0.1]);
    pen.limb(c.main, [[-0.56, -0.04], [-0.72, 0.12], [-0.7, 0.28]], [0.03, 0.022, 0.035]);
    pen.blob(c.main, [[-0.6, 0.08], [-0.52, -0.24], [-0.2, -0.4], [0.16, -0.36], [0.32, -0.08], [0.26, 0.28], [-0.1, 0.36], [-0.5, 0.32]]);
    for (const x of [-0.42, 0.1]) {
      pen.limb(c.main, [[x, 0.2], [x, 0.62]], [0.14, 0.115]);
      for (const d of [-0.05, 0.03]) pen.arc(c.pale, 0.02, x + d, 0.7, 0.03, Math.PI, TAU);
    }
    pen.poly(c.accent, [[-0.44, -0.3], [0.0, -0.4], [0.04, 0.06], [-0.4, 0.1]], 0.018);
    for (const y of [-0.16, -0.02]) for (const x of [-0.32, -0.2, -0.08]) pen.facet(c.pale, [x, y - 0.05], [x + 0.045, y], [x, y + 0.05], [x - 0.045, y]);
    pen.limb(c.main, [[0.42, -0.16], [0.62, -0.1], [0.74, -0.3], [0.64, -0.54], [0.72, -0.7]], [0.13, 0.095, 0.075, 0.06, 0.05]);
    pen.limb(c.pale, [[0.42, 0.0], [0.56, 0.08], [0.66, 0.04]], [0.04, 0.03, 0.01]);
    pen.ball(c.main, 0.3, -0.24, 0.25, 0.24);
    pen.blob(c.second, [[0.2, -0.42], [0.04, -0.46], [-0.08, -0.26], [0.0, 0.0], [0.16, 0.02], [0.24, -0.18]]);
    eye(pen, 0.4, -0.28, 0.045, c);
  },
  // A hedgehog has points of its own
  (pen, c) => {
    pen.poly(c.second, Array.from({ length: 27 }, (_, k): Dot => {
      const a = 2.5 + k * 0.158;
      return k === 0 || k === 26 ? polar(0.42, a, 0, 0.1) : polar(k % 2 ? 0.86 - 0.12 * Math.abs(Math.sin(a * 2)) : 0.6, a, 0, 0.04);
    }));
    for (let k = 0; k < 14; k++) pen.line(c.pale, 0.026, polar(0.34 + (k % 2) * 0.1, 2.9 + k * 0.24, 0, 0.08), polar(0.46 + (k % 2) * 0.1, 2.9 + k * 0.24, 0, 0.08));
    for (const x of [-0.2, 0.16]) pen.limb(c.main, [[x, 0.38], [x + 0.03, 0.52]], [0.07, 0.055]);
    pen.blob(c.main, [[-0.42, 0.3], [-0.16, 0.12], [0.16, 0.06], [0.38, 0.0], [0.56, 0.12], [0.74, 0.28], [0.5, 0.42], [0.1, 0.48], [-0.3, 0.46]]);
    pen.disc(c.dark, 0.75, 0.27, 0.05);
    pen.ball(c.main, 0.24, 0.02, 0.09, 0.1);
    eye(pen, 0.48, 0.2, 0.05, c);
    pen.arc(c.dark, 0.02, 0.56, 0.3, 0.07, 0.4, 2.2);
    pen.disc(c.accent, 0.38, 0.32, 0.05);
    // An apple for later
    pen.ball(c.accent, -0.16, -0.5, 0.13, 0.12);
    pen.limb(c.main, [[-0.15, -0.62], [-0.04, -0.7]], [0.02, 0.04]);
  },
];

function traceTiny(pen: Pen, color: string, x: number, y: number, r: number) {
  pen.poly(color, Array.from({ length: 16 }, (_, k): Dot => polar(k % 2 ? r * 0.62 : r, (k * Math.PI) / 8, x, y)), 0.016);
}

/** Leaves that grow into the points of a star */
function drawLeaves(pen: Pen, leaf: string, bud: string, kind: number) {
  for (let k = 0; k < 8; k++) pen.at(0, 0, 1, (p) => {
    p.line(leaf, 0.02, [0.5, 0], [0.8, 0]);
    if ((k + kind) % 2) {
      for (const s of [-1, 1]) p.form(leaf, (c) => {
        c.moveTo(0.6, 0);
        c.quadraticCurveTo(0.66, s * 0.17, 0.82, s * 0.09);
        c.quadraticCurveTo(0.76, s * 0.01, 0.6, 0);
      }, 0);
      p.disc(bud, 0.86, 0, 0.034);
    } else {
      p.disc(leaf, 0.78, 0, 0.085, 0.042);
      for (const s of [-1, 1]) {
        p.disc(bud, 0.66, s * 0.08, 0.032);
        p.line(leaf, 0.016, [0.56, 0], [0.66, s * 0.08]);
      }
    }
  }, (k * Math.PI) / 4);
  // Tendrils between the points
  for (let k = 0; k < 8; k++) {
    const a = ((k + 0.5) * Math.PI) / 4;
    pen.arc(leaf, 0.018, ...polar(0.6, a), 0.07, a + (k % 2 ? 0.6 : 2.2), a + (k % 2 ? 4.6 : 6.2));
  }
}

/** A star without an animal: a rosette */
function drawRosette(pen: Pen, a: string, b: string, c: string) {
  for (let k = 0; k < 8; k++) pen.at(0, 0, 1, (p) => p.form(k % 2 ? a : b, (g) => {
    g.moveTo(0.16, 0);
    g.quadraticCurveTo(0.4, -0.2, 0.68, 0);
    g.quadraticCurveTo(0.4, 0.2, 0.16, 0);
  }), (k * Math.PI) / 4);
  traceTiny(pen, c, 0, 0, 0.24);
}

/** Shine, dark edge and fine cracks */
function drawGlaze(pen: Pen, outline: readonly Dot[], glaze: number, dark: string, own: readonly number[]) {
  const { ctx, look } = pen;
  pen.clip((c) => {
    for (const p of outline) c.lineTo(...p);
    c.closePath();
  }, () => {
    // The glaze runs together at the edge
    ctx.strokeStyle = withAlpha(dark, 0.12 + glaze * 0.2);
    ctx.lineWidth = 0.07 + glaze * 0.05;
    ctx.beginPath();
    for (const p of outline) ctx.lineTo(...p);
    ctx.closePath();
    ctx.stroke();
    if (glaze > 0.75 - own[0] * 0.5) {
      const from = polar(0.95, own[1] * TAU);
      const to = polar(0.95, own[1] * TAU + 2.1 + own[2] * 1.6);
      const middle = polar(0.2 + own[3] * 0.2, own[1] * TAU + 1.2);
      pen.line(withAlpha(dark, 0.22 + glaze * 0.14), 0.011, from, between(from, middle, 0.45), middle, between(middle, to, 0.4), to);
      pen.line(withAlpha(dark, 0.22 + glaze * 0.14), 0.011, middle, polar(0.9, own[1] * TAU - 1.4));
    }
  });
  if (glaze > 0.05) {
    const shine = withAlpha(lerpColor(look.pale, '#ffffff', 0.7), 0.2 + glaze * 0.5);
    const edge = outline.length;
    // Light from the upper left
    const [a, b, c] = [outline[Math.round(edge * 0.56)], outline[Math.round(edge * 0.62)], outline[Math.round(edge * 0.68)]];
    const pull = (p: Dot): Dot => [p[0] * 0.87, p[1] * 0.87];
    pen.line(shine, 0.03 + glaze * 0.025, between(pull(a), pull(b), 0.3), pull(b), between(pull(b), pull(c), 0.5));
  }
}

// scheme-mode: semantic — crosses keep one quiet colour, stars change between pale and deep, animals use the palette
export const starTileMenagerie: PatternGenerator = {
  name: 'star-tile-menagerie',
  displayName: 'Star Tile Menagerie',
  description:
    'Walls of star and cross tiles with an animal in every star: a hare looks back, a peacock has a small umbrella, a fish swims around the point and a camel has cold feet. A few tiles are missing, and the tile maker brings the last one.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const animals = getParam(options, paramDefs, 'animals');
    const glaze = getParam(options, paramDefs, 'glaze');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.148, 34) * tileSize;
    const [slideX, slideY, firstBeast, hue, turn] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const crossAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const colors = look.brights;
    const n = colors.length;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.024);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [crossHue, deepHue] = pick([[175, 220], night ? [195, 285] : [45, 215], [220, 15], [150, 285], [12, 175]] as const, hue);
    const tint = (h: number, day: number, dark: number, most: number) => (single ? lerpColor(ink, pale, (night ? dark : day) / 100) : vivid(look, h, night ? dark : day, most));
    const cross = tint(crossHue, crossHue === 45 ? 57 : 46, 34, crossHue === 45 ? 70 : 56);
    const deepGround = tint(deepHue, 27, 17, 56);
    const paleGround = single ? lerpColor(ink, pale, night ? 0.86 : 0.97) : light(look, vivid(look, 42, night ? 84 : 91, 50), 0.35);
    const mortar = lerpColor(lerpColor(ink, pale, night ? 0.36 : 0.74), bg, 0.3);
    const [offX, offY] = [(slideX - 0.5) * 1.4, (slideY - 0.5) * 1.4];

    pen.flat(mortar, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    // Rough plaster below the tiles
    const spots = lerpColor(mortar, ink, 0.12);

    const [fromX, toX] = [Math.floor((-halfX - offX) / 2) - 1, Math.ceil((halfX - offX) / 2) + 1];
    const [fromY, toY] = [Math.floor((-halfY - offY) / 2) - 1, Math.ceil((halfY - offY) / 2) + 1];
    const side = turn < 0.5 ? 1 : -1;
    /** 1 where the tile maker stands, 2 where the last tile belongs */
    const workAt = (i: number, j: number) => {
      const dx = wrap(i * side + Math.floor(j / 6) * 4, 10);
      return wrap(j, 6) === 0 && dx < 2 ? dx + 1 : 0;
    };
    const paintOf = (ground: string, k: number): Paint => {
      const from = wrap(k, n);
      const rest = [...colors.slice(from), ...colors.slice(0, from)];
      const main = single ? lerpColor(ink, pale, ground === paleGround ? (night ? 0.24 : 0.42) : night ? 0.72 : 0.84) : distinct(ground, [...rest, pale, ink], 130);
      const second = distinct(main, [...rest.slice(1).filter((color) => spread(color, ground) > 70), light(look, main, 0.45), deep(look, main, 0.4)], 70);
      return {
        main,
        second: single ? lerpColor(main, ground === paleGround ? ink : pale, 0.4) : second,
        pale: light(look, pale, 0.5),
        dark: lerpColor(ink, '#000000', night ? 0.3 : 0),
        accent: distinct(main, [near(look, 45, 0.74), near(look, 6, 0.5), pale, ink].filter((color) => spread(color, second) > 60), 80),
      };
    };

    // ── Crosses ──
    for (let j = fromY; j <= toY; j++) for (let i = fromX; i <= toX; i++) {
      const own = rolls(crossAt(i, j), 7);
      const [x, y] = [offX + i * 2 + 1, offY + j * 2 + 1];
      if (own[0] < 0.025) {
        for (let q = 0; q < 4; q++) pen.disc(spots, x + (own[q + 1] - 0.5) * 0.7, y + (own[q + 2] - 0.5) * 0.5, 0.03);
        continue;
      }
      const tone = lerpColor(cross, own[1] < 0.5 ? ink : pale, own[2] * 0.12);
      const shape = CROSS.map(([a, b], q): Dot => [a * 0.955 + (own[q % 7] - 0.5) * 0.014, b * 0.955 + (own[(q + 3) % 7] - 0.5) * 0.014]);
      pen.at(x, y, 1, (p) => {
        p.poly(tone, shape);
        const [line, bud] = [light(look, tone, night ? 0.32 : 0.46), light(look, tone, 0.72)];
        for (let q = 0; q < 4; q++) p.at(0, 0, 1, (a) => {
          a.line(line, 0.024, [0.12, 0], [0.62, 0]);
          a.form(line, (c) => {
            c.moveTo(0.56, 0);
            c.quadraticCurveTo(0.66, 0.1, 0.8, 0);
            c.quadraticCurveTo(0.66, -0.1, 0.56, 0);
          }, 0);
          for (const s of [-1, 1]) {
            a.arc(line, 0.022, 0.4, s * 0.085, 0.085, s > 0 ? -1.57 : -0.6, s > 0 ? 2.2 : 1.57);
            a.disc(bud, 0.37, s * 0.1, 0.024);
          }
        }, (q * Math.PI) / 2);
        p.form(bud, (c) => {
          for (let q = 0; q < 8; q++) c.lineTo(...polar(q % 2 ? 0.075 : 0.16, (q * Math.PI) / 4));
          c.closePath();
        }, 0);
        p.disc(tone, 0, 0, 0.045);
        drawGlaze(p, shape, glaze, ink, own.slice(3));
      }, (own[4] - 0.5) * 0.014);
    }

    // ── Stars ──
    const drawStar = (p: Pen, i: number, j: number, k: number, own: readonly number[], filled: boolean) => {
      const ground = wrap(i + j, 2) ? deepGround : paleGround;
      const tone = lerpColor(ground, own[2] < 0.5 ? ink : ground === paleGround ? near(look, 45, 0.7) : pale, own[3] * 0.09);
      const outline = STAR.map(([a, b], q): Dot => [a * 0.965 + (own[q % 8] - 0.5) * 0.014, b * 0.965 + (own[(q + 3) % 8] - 0.5) * 0.014]);
      const paint = paintOf(ground, k);
      const rimTone = ground === paleGround ? cross : light(look, cross, 0.25);
      p.poly(rimTone, outline);
      p.poly(tone, STAR.map(([a, b]): Dot => [a * 0.89, b * 0.89]), 0.014);
      const leaf = ground === paleGround ? light(look, cross, 0.3) : light(look, deepGround, 0.38);
      p.at(0, 0, 0.93, (q) => drawLeaves(q, leaf, ground === paleGround ? light(look, near(look, 45, 0.72), 0.1) : light(look, cross, 0.5), wrap(k, 2)));
      if (filled) p.at(0, 0, 0.93, (q) => BEASTS[wrap(k, BEASTS.length)](q, paint), (own[4] - 0.5) * 0.06, own[5] < 0.5);
      else drawRosette(p, paint.main, paint.second, paint.accent);
      drawGlaze(p, outline, glaze, ink, own.slice(4));
    };
    const beastOf = (i: number, j: number) => i * 3 + j * 5 + Math.floor(firstBeast * BEASTS.length);
    const work: [number, number][] = [];
    for (let j = fromY; j <= toY; j++) for (let i = fromX; i <= toX; i++) {
      const own = rolls(placeAt(i, j), 9);
      const [x, y] = [offX + i * 2, offY + j * 2];
      const job = workAt(i, j);
      if (job === 1) work.push([i, j]);
      if (job === 2 || (job === 0 && own[0] < 0.045)) {
        // A gap: plaster, a scratched star, and sometimes a visitor
        for (let q = 0; q < 7; q++) pen.disc(spots, x + (own[q] - 0.5) * 1.1, y + (own[q + 2] - 0.5) * 1.1, 0.025 + own[q + 1] * 0.03);
        pen.stroke(spots, 0.02, (c) => {
          for (const [a, b] of STAR) c.lineTo(x + a * 0.6, y + b * 0.6);
          c.closePath();
        });
        if (job === 0) pen.at(x, y + 0.42, 0.72, (p) => drawBird(p, near(look, 30, 0.5), deep(look, near(look, 30, 0.5), 0.4), near(look, 45, 0.76)), 0, own[7] < 0.5);
        continue;
      }
      const filled = job === 0 && own[1] < animals * 1.02;
      pen.at(x, y, 1, (p) => drawStar(p, i, j, beastOf(i, j), own, filled), (own[6] - 0.5) * 0.02);
    }

    // ── The tile maker brings the last one ──
    for (const [i, j] of work) {
      const [x, y] = [offX + i * 2, offY + j * 2];
      const own = rolls(placeAt(i + side, j), 9);
      const wood = single ? lerpColor(ink, pale, 0.44) : lerpColor(near(look, 26, 0.48), ink, 0.06);
      const rope = single ? lerpColor(ink, pale, 0.7) : near(look, 40, 0.7);
      pen.at(x, y, 1, (p) => {
        const floor = 1.3;
        for (const rx of [-1.0, 1.0]) {
          p.line(ink, 0.075, [rx, -2.98], [rx, floor]);
          p.line(rope, 0.045, [rx, -2.98], [rx, floor]);
          p.ball(wood, rx, -3, 0.08);
        }
        p.box(wood, -1.28, floor, 2.56, 0.13, 0.03);
        for (const dx of [-0.7, 0.1, 0.8]) p.line(deep(look, wood, 0.25), 0.02, [dx, floor + 0.06], [dx + 0.3, floor + 0.07]);
        // Mortar and a glass of tea
        p.poly(near(look, 6, 0.5), [[-0.9, floor - 0.34], [-0.44, floor - 0.34], [-0.52, floor], [-0.82, floor]]);
        p.ball(mortar, -0.67, floor - 0.34, 0.23, 0.05);
        p.line(wood, 0.05, [-0.6, floor - 0.38], [-0.48, floor - 0.62]);
        const wear = wearOf(look, wearAt(i, j), cross, colors);
        const maker: Wear = { ...wear, hat: 'scarf', legs: 'trousers', sleeve: 0.95, build: 1.15 };
        p.at(-0.06, floor, 2.62, (q) => drawPerson(q, maker, { hip: [0, -0.43], neck: [0.03, -0.77], hands: [[0.3, -0.6], [0.25, -0.42]], feet: [[-0.09, 0], [0.11, 0]], face: 1, nod: 0.02, mood: 'smile' }, {
          chest: (c) => {
            c.box(near(look, 45, 0.76), -0.075, 0.12, 0.16, 0.24, 0.03, 0.016);
            c.flat(deep(look, near(look, 45, 0.76), 0.3), -0.04, 0.24, 0.09, 0.012);
          },
        }), 0, false, 0.022);
        p.at(1.44, -0.12, 1, (q) => drawStar(q, i + side, j, beastOf(i, j) + 2, own, true), 0.16);
        // The fingers hold it
        for (const [hx, hy] of [[0.745, -0.26], [0.62, 0.2]]) for (let f = 0; f < 3; f++) p.limb(wear.skin, [[hx - 0.06, hy + f * 0.05 - 0.05], [hx + 0.07, hy + f * 0.05 - 0.06]], [0.032, 0.028]);
      }, 0, side < 0);
    }
    ctx.restore();
  },
};

const spread = (a: string, b: string) => {
  const [p, q] = [hexToRgb(a), hexToRgb(b)];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
};
