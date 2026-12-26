import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.65, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'sliding', label: 'Things that Slide', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'team', label: 'Team', min: 0.25, max: 1, step: 0.05, defaultValue: 0.9 },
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
    else drawHead(head, wear, face, mood);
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

function drawPenguin(pen: Pen, coat: string, belly: string, beak: string, wave = false) {
  for (const x of [-0.1, 0.14]) pen.ball(beak, x + 0.03, -0.03, 0.11, 0.045);
  pen.limb(coat, [[-0.2, -0.62], [-0.32, -0.42], [-0.32, -0.26]], [0.06, 0.07, 0.03]);
  pen.form(coat, (c) => {
    c.moveTo(-0.22, -0.06);
    c.bezierCurveTo(-0.38, -0.5, -0.2, -0.72, -0.18, -0.84);
    c.bezierCurveTo(-0.14, -1.06, 0.2, -1.06, 0.22, -0.84);
    c.bezierCurveTo(0.24, -0.7, 0.36, -0.5, 0.24, -0.06);
    c.closePath();
  });
  pen.form(belly, (c) => {
    c.moveTo(-0.06, -0.08);
    c.bezierCurveTo(-0.18, -0.46, -0.04, -0.62, 0.02, -0.7);
    c.bezierCurveTo(-0.04, -0.9, 0.18, -0.96, 0.19, -0.8);
    c.bezierCurveTo(0.28, -0.56, 0.3, -0.36, 0.2, -0.08);
    c.closePath();
  }, 0);
  pen.facet(beak, [0.17, -0.86], [0.36, -0.79], [0.17, -0.75]);
  pen.disc(coat, 0.12, -0.85, 0.026, 0.032);
  pen.limb(coat, wave ? [[0.16, -0.62], [0.34, -0.7], [0.42, -0.88]] : [[0.12, -0.62], [0.16, -0.42], [0.12, -0.26]], [0.055, 0.065, 0.03]);
}

// ── Animals that stand and work like people ─────────

type Beast = 'bear' | 'pig' | 'mouse' | 'cat' | 'dog' | 'rabbit' | 'hippo' | 'elephant' | 'fox' | 'frog';

/** The head of an animal with a radius of one. `way` turns the snout: -1 left, 0 to us, 1 right. */
function beastHead(pen: Pen, kind: Beast, fur: string, muzzle: string, way = 1, mood: Mood = 'smile') {
  const { look } = pen;
  const dark = deep(look, fur, 0.3);
  const inner = lerpColor(muzzle, near(look, 8, 0.55), look.single ? 0 : 0.35);
  const eye = distinct(fur, [look.ink, look.pale], 55);
  const dx = way * 0.26;
  if (kind === 'bear') for (const s of [-1, 1]) {
    pen.ball(fur, s * 0.72 - dx * 0.4, -0.74, 0.36);
    pen.disc(inner, s * 0.72 - dx * 0.4, -0.72, 0.19);
  }
  if (kind === 'mouse') for (const s of [-1, 1]) {
    pen.ball(fur, s * 0.84 - dx, -0.8, 0.62);
    pen.disc(inner, s * 0.84 - dx, -0.78, 0.4);
  }
  if (kind === 'cat' || kind === 'fox') for (const s of [-1, 1]) {
    pen.poly(fur, [[s * 0.98 - dx * 0.4, -0.2], [s * 0.86 - dx * 0.4, -1.42], [s * 0.14 - dx * 0.4, -0.78]]);
    pen.facet(kind === 'fox' ? look.ink : inner, [s * 0.82 - dx * 0.4, -0.6], [s * 0.8 - dx * 0.4, -1.18], [s * 0.4 - dx * 0.4, -0.82]);
  }
  if (kind === 'rabbit') for (const s of [-1, 1]) {
    pen.limb(fur, [[s * 0.4 - dx, -0.7], [s * 0.52 - dx * 2, -1.5], [s * 0.7 - dx * 3, -2.1]], [0.25, 0.3, 0.14]);
    pen.limb(inner, [[s * 0.42 - dx, -0.9], [s * 0.52 - dx * 2, -1.5], [s * 0.66 - dx * 3, -1.95]], [0.1, 0.15, 0.06], 0);
  }
  if (kind === 'hippo') for (const s of [-1, 1]) pen.ball(fur, s * 0.6 - dx * 0.5, -0.86, 0.22);
  if (kind === 'elephant') for (const s of [-1, 1]) {
    pen.blob(fur, [[s * 0.6 - dx, -0.7], [s * 1.5 - dx, -0.98], [s * 1.9 - dx, -0.2], [s * 1.5 - dx, 0.7], [s * 0.7 - dx, 0.46]]);
    pen.blob(inner, [[s * 0.8 - dx, -0.46], [s * 1.36 - dx, -0.66], [s * 1.62 - dx, -0.16], [s * 1.34 - dx, 0.42], [s * 0.86 - dx, 0.26]], 0);
  }
  if (kind === 'frog') for (const s of [-1, 1]) pen.ball(fur, s * 0.5 + dx * 0.6, -0.74, 0.36);
  if (kind === 'hippo') {
    pen.ball(fur, 0, -0.16, 0.86, 0.82);
    pen.ball(light(look, fur, 0.14), dx * 1.3, 0.44, 1.02, 0.6);
    for (const s of [-1, 1]) pen.disc(dark, dx * 1.3 + s * 0.4, 0.2, 0.11, 0.08);
    pen.curve(dark, 0.09, [[dx * 1.3 - 0.6, 0.62], [dx * 1.3, 0.78], [dx * 1.3 + 0.6, 0.62]]);
  } else if (kind === 'fox') {
    pen.blob(fur, [[0, -0.9], [0.86, -0.5], [0.98, 0.1], [0.4 + dx, 0.8], [dx * 1.6, 1.04], [-0.4 + dx, 0.8], [-0.98, 0.1], [-0.86, -0.5]]);
    for (const s of [-1, 1]) pen.blob(muzzle, [[s * 0.92, 0.12], [s * 0.4 + dx, 0.24], [dx * 1.4, 0.9], [s * 0.42 + dx, 0.76]], 0);
  } else pen.ball(fur, 0, 0, 1, kind === 'frog' ? 0.84 : 0.94);
  if (kind === 'dog') for (const s of [-1, 1]) pen.limb(dark, [[s * 0.76 - dx * 0.5, -0.66], [s * 1.16 - dx * 0.5, -0.2], [s * 1.08 - dx * 0.5, 0.5]], [0.16, 0.27, 0.2]);
  if (kind === 'pig') for (const s of [-1, 1]) pen.poly(dark, [[s * 0.86 - dx * 0.4, -0.5], [s * 0.96 - dx * 0.4, -1.24], [s * 0.2 - dx * 0.4, -0.84]]);
  if (kind === 'elephant') {
    pen.limb(fur, [[dx, 0.24], [dx * 1.5, 0.95], [dx * 2.6 + 0.1, 1.42], [dx * 4 + 0.3, 1.2]], [0.36, 0.27, 0.2, 0.17]);
    for (const y of [0.62, 0.9]) pen.line(dark, 0.07, [dx * 1.3 - 0.18, y], [dx * 1.3 + 0.2, y]);
  }
  if (kind === 'bear' || kind === 'dog' || kind === 'mouse') {
    pen.ball(muzzle, dx, 0.4, 0.5, 0.4, 0, kind === 'mouse' ? 0 : undefined);
    pen.ball(kind === 'mouse' ? inner : look.ink, dx * 1.2, 0.2, 0.19, 0.14, 0, 0);
  }
  if (kind === 'cat' || kind === 'rabbit') {
    pen.disc(muzzle, dx, 0.42, 0.44, 0.32);
    pen.facet(inner, [dx * 1.1 - 0.14, 0.18], [dx * 1.1 + 0.14, 0.18], [dx * 1.1, 0.34]);
    for (const s of [-1, 1]) for (const y of [0.3, 0.48]) pen.line(eye, 0.045, [dx + s * 0.56, y], [dx + s * 1.16, y + (y - 0.38) * 0.7]);
  }
  if (kind === 'fox') pen.ball(look.ink, dx * 1.6, 0.94, 0.17, 0.13, 0, 0);
  if (kind === 'pig') {
    pen.ball(muzzle, dx * 1.2, 0.24, 0.42, 0.32);
    for (const s of [-1, 1]) pen.disc(deep(look, muzzle, 0.5), dx * 1.2 + s * 0.15, 0.24, 0.08, 0.12);
  }
  const eyes = kind === 'frog' ? [0.5, -0.74, dx * 0.7] : kind === 'hippo' ? [0.36, -0.42, dx * 0.6] : [0.4, kind === 'pig' ? -0.2 : -0.1, dx * 0.8];
  for (const s of [-1, 1]) {
    const [x, y] = [s * eyes[0] + eyes[2], eyes[1]];
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(eye, 0.11, x, mood === 'sleep' ? y - 0.05 : y + 0.06, 0.15, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(eye, x, y, 0.105, 0.14);
  }
  const low = { bear: 0.46, dog: 0.46, mouse: 0.46, cat: 0.42, rabbit: 0.42, pig: 0.64, frog: 0.14, hippo: 9, elephant: 9, fox: 9 }[kind];
  if (low < 9) {
    const line = kind === 'frog' || kind === 'pig' ? eye : distinct(muzzle, [look.ink, look.pale], 55);
    if (mood === 'laugh' || mood === 'open') pen.disc(line, dx, low + 0.1, 0.16, mood === 'open' ? 0.18 : 0.12);
    else pen.arc(line, 0.08, dx, low - 0.12, kind === 'frog' ? 0.5 : 0.24, 0.18 * Math.PI, 0.82 * Math.PI);
  }
}

/** The floor is seen from a steep angle: depth on it is this much shorter on the picture */
const FLAT = 0.7;
/** One game on a lane, from the thrower to the target, and the space for a lane */
const GAME = 11.4;
const LANE = 3.1;
const HOUSE = 8.3;

interface Tones {
  look: Look;
  colors: readonly string[];
  steel: string;
  copper: string;
  cream: string;
  red: string;
  blue: string;
  gold: string;
  green: string;
  brown: string;
  pink: string;
  coal: string;
}

// ── Things that slide. They stand on y = 0 and are about one unit wide. ─────────

type Slider = (pen: Pen, tones: Tones, k: number) => void;

/** A handle like that of a curling stone */
const grip = (pen: Pen, color: string, y: number, w = 0.2) => {
  pen.limb(color, [[-w, y + 0.02], [-w * 0.8, y - 0.12], [w * 0.5, y - 0.15], [w, y - 0.12]], [0.034, 0.04, 0.04, 0.034]);
};
const shine = (pen: Pen, color: string, points: readonly Dot[], width = 0.045) => pen.curve(withAlpha(pen.look.pale, 0.75), width, points);
/** A round vessel: rim ellipse on top, straight or bulging sides */
const vessel = (wTop: number, wLow: number, top: number, bulge = 0, low = 0.12) => (c: Ctx) => {
  c.moveTo(-wTop, top);
  c.bezierCurveTo(-wTop - bulge, top * 0.6, -wLow - bulge, -0.12, -wLow, -low * 0.5);
  c.quadraticCurveTo(0, low * 0.75, wLow, -low * 0.5);
  c.bezierCurveTo(wLow + bulge, -0.12, wTop + bulge, top * 0.6, wTop, top);
  c.closePath();
};

const kettle: Slider = (pen, { colors, look }, k) => {
  const body = colors[wrap(k, colors.length)];
  const dark = deep(look, body, 0.3);
  pen.limb(body, [[0.3, -0.28], [0.52, -0.42], [0.62, -0.64]], [0.13, 0.08, 0.055]);
  pen.stroke(deep(look, body, 0.75), 0.12, (c) => c.arc(0, -0.56, 0.32, Math.PI * 1.06, Math.PI * 1.94));
  pen.stroke(lerpColor(look.ink, look.pale, 0.2), 0.075, (c) => c.arc(0, -0.56, 0.32, Math.PI * 1.06, Math.PI * 1.94));
  const shell = (c: Ctx) => {
    c.moveTo(-0.46, -0.08);
    c.bezierCurveTo(-0.52, -0.5, -0.3, -0.66, 0, -0.66);
    c.bezierCurveTo(0.3, -0.66, 0.52, -0.5, 0.46, -0.08);
    c.quadraticCurveTo(0, 0.09, -0.46, -0.08);
  };
  pen.form(body, shell);
  pen.clip(shell, () => {
    pen.disc(dark, 0, 0.02, 0.6, 0.15);
    for (let i = -2; i < 3; i++) pen.disc(look.pale, i * 0.2, -0.3 + Math.abs(i) * 0.02, 0.05, 0.06);
  });
  pen.ball(dark, 0, -0.65, 0.2, 0.06);
  pen.ball(look.pale, 0, -0.73, 0.06);
  shine(pen, body, [[-0.36, -0.24], [-0.33, -0.42], [-0.2, -0.54]]);
  for (const s of [0, 1]) pen.curve(withAlpha(look.pale, 0.9), 0.045, [[0.66 + s * 0.08, -0.72], [0.74 + s * 0.08, -0.82], [0.64 + s * 0.1, -0.92], [0.74 + s * 0.1, -1.04]]);
};
const pot: Slider = (pen, { look, steel, red, copper }, k) => {
  const metal = k % 2 ? copper : steel;
  for (const s of [-1, 1]) pen.stroke(deep(look, metal, 0.6), 0.07, (c) => c.ellipse(s * 0.5, -0.4, 0.12, 0.08, 0, 0, TAU));
  pen.form(metal, vessel(0.47, 0.45, -0.52));
  pen.clip(vessel(0.47, 0.45, -0.52), () => pen.facet(deep(look, metal, 0.2), [0.2, -0.7], [0.6, -0.7], [0.6, 0.2], [0.26, 0.2]));
  pen.ball(light(look, metal, 0.35), 0, -0.52, 0.5, 0.13);
  pen.form(metal, (c) => {
    c.moveTo(-0.46, -0.55);
    c.quadraticCurveTo(0, -0.86, 0.46, -0.55);
    c.quadraticCurveTo(0, -0.42, -0.46, -0.55);
  });
  grip(pen, red, -0.71, 0.13);
  shine(pen, metal, [[-0.36, -0.38], [-0.35, -0.12]]);
};
const cake: Slider = (pen, { look, cream, pink, brown, red, colors }) => {
  pen.ball(look.pale, 0, -0.02, 0.62, 0.15);
  for (const s of [-1, 1]) pen.limb(cream, [[s * 0.42, -0.34], [s * 0.6, -0.46], [s * 0.66, -0.68]], [0.04, 0.036, 0.045]);
  pen.form(cream, vessel(0.46, 0.46, -0.62));
  pen.clip(vessel(0.46, 0.46, -0.62), () => {
    pen.flat(brown, -0.6, -0.24, 1.2, 0.08);
    pen.flat(pink, -0.6, -0.16, 1.2, 0.04);
  });
  pen.form(pink, (c) => {
    c.moveTo(-0.47, -0.64);
    for (let i = 0; i < 6; i++) {
      const x = -0.47 + i * 0.157;
      c.bezierCurveTo(x, -0.46 + (i % 2) * 0.06, x + 0.12, -0.46 + (i % 2) * 0.06, x + 0.157, -0.56);
    }
    c.lineTo(0.47, -0.64);
    c.ellipse(0, -0.64, 0.47, 0.13, 0, 0, Math.PI, true);
  });
  pen.ball(light(look, pink, 0.35), 0, -0.65, 0.44, 0.11, 0, 0);
  for (const [x, y] of [[-0.28, -0.68], [0.26, -0.7]]) pen.ball(look.pale, x, y, 0.09, 0.075);
  pen.ball(red, 0, -0.78, 0.095);
  pen.curve(deep(look, brown, 0.4), 0.03, [[0.02, -0.86], [0.08, -0.98], [0.18, -1.0]]);
  // It did not expect this
  const eye = look.night && look.single ? look.ink : deep(look, brown, 0.7);
  for (const s of [-1, 1]) {
    pen.disc(eye, s * 0.15, -0.36, 0.045, 0.06);
    pen.curve(eye, 0.028, [[s * 0.09, -0.46], [s * 0.16, -0.49], [s * 0.23, -0.45]]);
    pen.disc(lerpColor(cream, colors[0], 0.4), s * 0.27, -0.27, 0.06, 0.04);
  }
  pen.disc(eye, 0, -0.23, 0.055, 0.075);
};
const pan: Slider = (pen, { look, coal, gold, brown }) => {
  pen.limb(brown, [[0.44, -0.14], [0.74, -0.26], [0.98, -0.34]], [0.05, 0.055, 0.06]);
  pen.form(coal, (c) => {
    c.moveTo(-0.52, -0.16);
    c.quadraticCurveTo(-0.44, 0.08, 0, 0.09);
    c.quadraticCurveTo(0.44, 0.08, 0.52, -0.16);
    c.closePath();
  });
  pen.ball(lerpColor(coal, look.pale, 0.22), 0, -0.16, 0.53, 0.2);
  pen.blob(look.pale, [[-0.34, -0.2], [-0.12, -0.3], [0.1, -0.25], [0.32, -0.26], [0.34, -0.12], [0.08, -0.06], [-0.16, -0.08], [-0.32, -0.1]]);
  for (const x of [-0.13, 0.15]) {
    pen.form(gold, (c) => {
      c.moveTo(x - 0.1, -0.18);
      c.bezierCurveTo(x - 0.09, -0.34, x + 0.09, -0.34, x + 0.1, -0.18);
      c.quadraticCurveTo(x, -0.12, x - 0.1, -0.18);
    });
    pen.disc(look.pale, x - 0.03, -0.25, 0.022);
  }
};
const teapot: Slider = (pen, { look, cream, colors }, k) => {
  const dots = colors[wrap(k + 1, colors.length)];
  pen.stroke(deep(look, dots, 0.7), 0.13, (c) => c.ellipse(-0.44, -0.36, 0.2, 0.2, 0, Math.PI * 0.4, Math.PI * 1.7));
  pen.stroke(dots, 0.075, (c) => c.ellipse(-0.44, -0.36, 0.2, 0.2, 0, Math.PI * 0.4, Math.PI * 1.7));
  pen.limb(cream, [[0.34, -0.2], [0.54, -0.34], [0.64, -0.58]], [0.12, 0.08, 0.05]);
  const shell = (c: Ctx) => c.ellipse(0, -0.34, 0.46, 0.37, 0, 0, TAU);
  pen.form(cream, shell);
  pen.clip(shell, () => {
    for (let j = 0; j < 4; j++) for (let i = 0; i < 6; i++) pen.disc(dots, -0.5 + i * 0.2 + (j % 2) * 0.1, -0.62 + j * 0.18, 0.05);
  });
  pen.ball(dots, 0, -0.68, 0.22, 0.08);
  pen.ball(cream, 0, -0.79, 0.075);
};
const toaster: Slider = (pen, { look, steel, gold, brown, red }) => {
  for (const [x, y] of [[-0.17, -0.86], [0.14, -0.76]]) pen.form(gold, (c) => {
    c.moveTo(x - 0.15, y + 0.4);
    c.lineTo(x - 0.15, y + 0.1);
    c.bezierCurveTo(x - 0.27, y - 0.1, x + 0.27, y - 0.1, x + 0.15, y + 0.1);
    c.lineTo(x + 0.15, y + 0.4);
    c.closePath();
  }, undefined, brown);
  pen.box(steel, -0.5, -0.56, 1, 0.54, [0.18, 0.18, 0.06, 0.06]);
  pen.flat(deep(look, steel, 0.45), -0.36, -0.56, 0.72, 0.05, 0.02);
  pen.flat(deep(look, steel, 0.2), -0.48, -0.16, 0.96, 0.12, 0.04);
  pen.box(red, 0.47, -0.42, 0.12, 0.09, 0.03);
  pen.ball(red, -0.3, -0.3, 0.07);
  shine(pen, steel, [[-0.12, -0.4], [0.2, -0.4]]);
  for (const x of [-0.34, 0.34]) pen.box(look.ink, x - 0.07, -0.04, 0.14, 0.06, 0.02, 0);
};
const flan: Slider = (pen, { look, gold, brown }) => {
  pen.ball(look.pale, 0, -0.02, 0.62, 0.15);
  pen.form(light(look, gold, 0.3), vessel(0.3, 0.46, -0.6, 0.02));
  pen.form(brown, (c) => {
    c.moveTo(-0.33, -0.56);
    c.quadraticCurveTo(-0.4, -0.3, -0.34, -0.26);
    c.quadraticCurveTo(-0.28, -0.24, -0.24, -0.4);
    c.quadraticCurveTo(-0.16, -0.5, -0.1, -0.36);
    c.quadraticCurveTo(-0.04, -0.14, 0.04, -0.2);
    c.quadraticCurveTo(0.1, -0.44, 0.2, -0.42);
    c.quadraticCurveTo(0.3, -0.3, 0.36, -0.38);
    c.lineTo(0.31, -0.58);
    c.ellipse(0, -0.6, 0.31, 0.1, 0, 0, Math.PI, true);
  });
  pen.disc(light(look, brown, 0.25), -0.04, -0.62, 0.22, 0.05);
  for (const s of [-1, 1]) pen.curve(withAlpha(look.ink, 0.55), 0.03, [[s * 0.6, -0.56], [s * 0.66, -0.42], [s * 0.6, -0.3]]);
};
const fruit: Slider = (pen, { look, blue, red, gold, green, cream }) => {
  for (const [x, y, r, tone] of [[-0.24, -0.6, 0.17, red], [0.24, -0.6, 0.17, gold], [0, -0.7, 0.18, green]] as const) {
    pen.ball(tone, x, y, r);
    pen.line(look.ink, 0.03, [x, y - r + 0.02], [x + 0.04, y - r - 0.07]);
  }
  pen.limb(gold, [[-0.42, -0.62], [-0.2, -0.5], [0.12, -0.5]], [0.03, 0.07, 0.05]);
  pen.form(blue, vessel(0.52, 0.24, -0.48, 0.1));
  pen.clip(vessel(0.52, 0.24, -0.48, 0.1), () => {
    pen.curve(cream, 0.05, [[-0.6, -0.36], [-0.4, -0.3], [-0.2, -0.36], [0, -0.3], [0.2, -0.36], [0.4, -0.3], [0.6, -0.36]]);
  });
};
const melon: Slider = (pen, { look, green, red }) => {
  const shell = (c: Ctx) => c.ellipse(0, -0.36, 0.54, 0.39, 0, 0, TAU);
  pen.form(light(look, green, 0.18), shell);
  pen.clip(shell, () => {
    for (const x of [-0.42, -0.2, 0.02, 0.24, 0.45]) pen.limb(deep(look, green, 0.3), [[x * 0.5, -0.78], [x + 0.03, -0.54], [x - 0.02, -0.34], [x, -0.14], [x * 0.5, 0.06]], [0.02, 0.05, 0.035, 0.05, 0.02], 0);
  });
  grip(pen, red, -0.75, 0.18);
  shine(pen, green, [[-0.4, -0.42], [-0.3, -0.6]]);
};
const casserole: Slider = (pen, { look, red, cream, gold }) => {
  for (const s of [-1, 1]) pen.box(deep(look, red, 0.2), s * 0.56 - 0.1, -0.36, 0.2, 0.1, 0.04);
  pen.form(red, vessel(0.54, 0.48, -0.36, 0.03));
  pen.clip(vessel(0.54, 0.48, -0.36, 0.03), () => {
    for (let i = -3; i < 4; i++) pen.poly(cream, [[i * 0.17, -0.27], [i * 0.17 + 0.065, -0.18], [i * 0.17, -0.09], [i * 0.17 - 0.065, -0.18]], 0);
  });
  pen.form(red, (c) => {
    c.moveTo(-0.56, -0.38);
    c.bezierCurveTo(-0.4, -0.7, 0.4, -0.7, 0.56, -0.38);
    c.quadraticCurveTo(0, -0.26, -0.56, -0.38);
  });
  pen.ball(gold, 0, -0.65, 0.09, 0.07);
  shine(pen, red, [[-0.36, -0.46], [-0.18, -0.54]]);
};
const cheese: Slider = (pen, { look, gold, red }) => {
  pen.form(gold, vessel(0.52, 0.52, -0.36));
  for (const [x, y, r] of [[-0.3, -0.16, 0.07], [0.08, -0.1, 0.05], [0.34, -0.2, 0.06]]) pen.disc(deep(look, gold, 0.35), x, y, r, r * 0.9);
  pen.ball(light(look, gold, 0.35), 0, -0.36, 0.52, 0.17);
  for (const [x, y, r] of [[-0.24, -0.38, 0.08], [0.26, -0.32, 0.07], [0.12, -0.43, 0.05]]) pen.disc(deep(look, gold, 0.25), x, y, r, r * 0.45);
  grip(pen, red, -0.4, 0.17);
};
const moka: Slider = (pen, { look, steel, coal, brown }) => {
  const side = deep(look, steel, 0.22);
  pen.limb(coal, [[-0.24, -0.86], [-0.5, -0.82], [-0.52, -0.5]], [0.045, 0.05, 0.05]);
  pen.poly(steel, [[-0.3, -0.42], [0.3, -0.42], [0.4, 0], [-0.4, 0]]);
  pen.facet(side, [0.1, -0.42], [0.3, -0.42], [0.4, 0], [0.13, 0]);
  pen.poly(steel, [[-0.32, -0.92], [0.32, -0.92], [0.24, -0.46], [-0.24, -0.46]]);
  pen.facet(side, [0.1, -0.92], [0.32, -0.92], [0.24, -0.46], [0.08, -0.46]);
  pen.poly(steel, [[0.3, -0.92], [0.5, -0.92], [0.27, -0.74]]);
  pen.box(brown, -0.28, -0.49, 0.56, 0.08, 0.02);
  pen.poly(steel, [[-0.32, -0.92], [0, -1.06], [0.32, -0.92]]);
  pen.ball(coal, 0, -1.09, 0.06);
};
const SLIDERS: readonly Slider[] = [kettle, cake, casserole, toaster, teapot, melon, pot, flan, pan, fruit, cheese, kettle, moka, pot];

// ── People and animals ─────────

const SWEEP: Pose = { hip: [-0.06, -0.42], neck: [0.17, -0.68], hands: [[0.27, -0.52], [0.4, -0.35]], feet: [[-0.28, 0], [0.12, 0]], mood: 'open' };
const SWEEP2: Pose = { hip: [-0.08, -0.4], neck: [0.2, -0.62], hands: [[0.27, -0.52], [0.4, -0.35]], feet: [[-0.06, 0], [0.2, 0]], mood: 'puff' };
const THROW: Pose = { hip: [-0.1, -0.2], neck: [0.13, -0.44], hands: [[-0.16, -0.24], [0.47, -0.3]], feet: [[-0.56, -0.05], [0.13, 0]], mood: 'smile', nod: -0.2 };
const CHEER: Pose = { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.24, -1.06], [0.24, -1.08]], feet: [[-0.1, 0], [0.1, 0]], face: 0, mood: 'laugh' };
const POINT: Pose = { hip: [0, -0.45], neck: [0.02, -0.77], hands: [[-0.16, -0.56], [0.4, -0.8]], feet: [[-0.1, 0], [0.12, 0]], mood: 'open' };

/** A broom through both hands of a sweeper, or a giant tooth brush */
function broom(pen: Pen, tones: Tones, kind: number, color: string) {
  const { look, gold } = tones;
  const wood = lerpColor(near(look, 30, 0.6), look.pale, 0.15);
  const [a, b]: Dot[] = [[0.12, -0.72], [0.63, -0.05]];
  const stick = kind === 1 ? color : wood;
  pen.line(deep(look, stick, 0.7), 0.06, a, b);
  pen.line(stick, 0.034, a, b);
  pen.at(b[0], b[1], 1, (p) => {
    if (kind === 1) {
      p.box(color, -0.12, -0.05, 0.26, 0.06, 0.03);
      p.box(look.pale, -0.11, 0.01, 0.24, 0.08, 0.01);
      for (const x of [-0.05, 0.01, 0.07]) p.line(near(look, 205, 0.5), 0.02, [x, 0.02], [x, 0.08]);
    } else if (kind === 2) {
      p.box(color, -0.16, -0.04, 0.32, 0.06, 0.02);
      for (let i = 0; i < 7; i++) p.line(look.ink, 0.018, [-0.14 + i * 0.047, 0.02], [-0.16 + i * 0.053, 0.08]);
    } else {
      p.poly(gold, [[-0.05, -0.06], [0.06, -0.06], [0.17, 0.08], [-0.13, 0.08]]);
      p.line(color, 0.03, [-0.07, -0.02], [0.09, -0.02]);
    }
  });
}
const apron = (color: string, trim: string, front: boolean) => (pen: Pen) => {
  const x = front ? 0 : 0.045;
  const w = front ? 0.085 : 0.05;
  pen.form(color, (c) => {
    c.moveTo(x - w * 0.6, 0.08);
    c.lineTo(x + w * 0.6, 0.08);
    c.lineTo(x + w, 0.24);
    c.quadraticCurveTo(x + w * 1.5, 0.4, x + w * 1.2, 0.5);
    c.lineTo(x - w * 1.2, 0.5);
    c.quadraticCurveTo(x - w * 1.5, 0.4, x - w, 0.24);
    c.closePath();
  }, 0.024);
  pen.line(trim, 0.02, [x - w, 0.25], [x + w, 0.25]);
  pen.flat(trim, x - w * 0.6, 0.32, w * 1.2, 0.07, 0.02);
  pen.line(trim, 0.016, [x - w * 1.1, 0.475], [x + w * 1.1, 0.475]);
  if (front) for (const s of [-1, 1]) pen.line(color, 0.02, [s * w * 0.5, 0.08], [s * 0.05, 0]);
};

function sittingCat(pen: Pen, tones: Tones, own: number) {
  const { look } = tones;
  const fur = own < 0.35 ? lerpColor(look.ink, look.pale, look.night ? 0.42 : 0.14) : own < 0.7 ? near(look, 30, 0.62) : lerpColor(look.ink, look.pale, 0.66);
  drawCat(pen, fur, distinct(fur, [look.ink, look.pale], 70), own < 0.75 ? 'sit' : 'sleep');
}

/** The dog hangs up a bone for every point */
function scoreDog(pen: Pen, tones: Tones) {
  const { look, colors, brown, cream } = tones;
  const bone = (x: number, y: number, turn: number) => pen.at(x, y, 1, (p) => {
    const tone = look.pale;
    const trace = (grow: number, color: string) => {
      p.line(color, 0.05 + grow, [-0.07, 0], [0.07, 0]);
      for (const s of [-1, 1]) for (const t of [-1, 1]) p.disc(color, s * 0.09, t * 0.03, 0.036 + grow / 2);
    };
    trace(0.03, deep(look, brown, 0.6));
    trace(0, tone);
  }, turn);
  for (const x of [0.12, 1.1]) pen.line(deep(look, brown, 0.5), 0.07, [x, -0.7], [x + (x < 0.5 ? -0.08 : 0.08), 0]);
  pen.box(brown, -0.08, -1.5, 1.38, 0.9, 0.05);
  pen.box(lerpColor(look.ink, near(look, 150, 0.4), 0.35), 0, -1.42, 1.22, 0.74, 0.02);
  [colors[0], colors[wrap(1, colors.length)]].forEach((color, j) => {
    const y = -1.22 + j * 0.36;
    pen.ball(color, 0.14, y, 0.09);
    for (let i = 0; i < (j ? 4 : 3); i++) bone(0.4 + i * 0.22, y, 1.2 + (i % 2) * 0.5);
  });
  pen.line(withAlpha(cream, 0.6), 0.02, [0.06, -1.04], [1.16, -1.04]);
  const fur = lerpColor(near(look, 34, 0.72), look.pale, 0.35);
  pen.at(-0.44, 0, 1.05, (p) => {
    drawDog(p, fur, look.ink, colors[0], true);
    p.limb(fur, [[0.08, -0.52], [0.34, -0.66], [0.44, -0.86]], [0.07, 0.055, 0.05]);
    p.at(0.5, -0.9, 1, (q) => {
      q.line(look.pale, 0.05, [-0.06, 0.03], [0.08, -0.05]);
      for (const [x, y] of [[-0.08, 0.0], [-0.04, 0.06], [0.06, -0.08], [0.1, -0.02]]) q.disc(look.pale, x, y, 0.036);
    });
    p.at(0.16, -0.92, 0.2, (q) => q.form(colors[wrap(2, colors.length)], (c) => {
      c.moveTo(-0.9, -0.5);
      c.bezierCurveTo(-0.8, -1.5, 0.7, -1.5, 0.8, -0.5);
      c.lineTo(1.5, -0.3);
      c.lineTo(0.7, -0.3);
      c.closePath();
    }, 0.14));
  });
}

/** The ice comes from here */
function fridge(pen: Pen, tones: Tones) {
  const { look, colors, red, green, gold, blue } = tones;
  const shell = lerpColor(colors[wrap(2, colors.length)], look.pale, 0.45);
  const cold = lerpColor(blue, look.pale, 0.72);
  pen.box(shell, -0.5, -1.8, 1.0, 1.78, 0.12);
  pen.box(cold, -0.4, -1.7, 0.8, 1.6, 0.05);
  for (const y of [-1.24, -0.8]) pen.line(deep(look, cold, 0.4), 0.03, [-0.4, y], [0.4, y]);
  pen.ball(red, -0.2, -1.34, 0.1);
  pen.box(green, 0.04, -1.6, 0.12, 0.36, 0.04);
  pen.box(gold, 0.2, -1.46, 0.14, 0.22, 0.02);
  drawPenguinSmall(pen, look, 0.0, -0.8);
  pen.box(shell, -1.02, -1.86, 0.5, 1.8, [0.12, 0.03, 0.03, 0.12]);
  pen.box(look.pale, -0.94, -1.1, 0.06, 0.4, 0.03);
  pen.poly(red, [[-0.72, -1.5], [-0.6, -1.5], [-0.6, -1.36], [-0.72, -1.36]], 0.02);
  const snow = look.night ? light(look, cold, 0.5) : look.pale;
  pen.form(snow, (c) => {
    c.moveTo(-1.1, 0.06);
    c.bezierCurveTo(-0.9, -0.16, -0.6, -0.1, -0.44, -0.22);
    c.bezierCurveTo(-0.3, -0.5, 0.3, -0.5, 0.46, -0.24);
    c.bezierCurveTo(0.7, -0.24, 0.94, -0.06, 1.0, 0.06);
    c.quadraticCurveTo(0, 0.2, -1.1, 0.06);
  });
  for (const [x, y] of [[-0.2, -0.16], [0.24, -0.1], [-0.6, 0.0], [0.6, 0.0]]) pen.arc(withAlpha(blue, 0.5), 0.025, x, y, 0.09, Math.PI * 1.1, Math.PI * 1.8);
}
function drawPenguinSmall(pen: Pen, look: Look, x: number, y: number) {
  pen.at(x, y + 0.4, 0.6, (p) => drawPenguin(p, lerpColor(look.ink, look.pale, 0.14), look.pale, near(look, 36, 0.62), true));
}

/** Mice on a tower of cups, with small flags */
function mouseStand(pen: Pen, tones: Tones) {
  const { look, colors } = tones;
  const cup = (x: number, y: number, tone: string) => {
    pen.poly(tone, [[x - 0.2, y - 0.3], [x + 0.2, y - 0.3], [x + 0.27, y], [x - 0.27, y]]);
    pen.stroke(deep(look, tone, 0.5), 0.04, (c) => c.arc(x + 0.29, y - 0.15, 0.07, -1.4, 1.6));
    pen.line(distinct(tone, [look.pale, look.ink], 80), 0.045, [x - 0.235, y - 0.15], [x + 0.235, y - 0.15]);
  };
  [[-0.32, 0], [0.32, 0], [0, -0.31]].forEach(([x, y], i) => cup(x, y, [colors[0], look.pale, colors[wrap(1, colors.length)]][i]));
  const fur = lerpColor(look.ink, look.pale, 0.62);
  for (const [x, y, k] of [[-0.42, -0.3, 0], [0, -0.61, 1], [0.44, -0.3, 2]]) pen.at(x, y, 0.4, (p) => {
    const pose: Pose = { ...CHEER, hands: k % 2 ? [[-0.24, -1.0], [0.24, -1.04]] : [[-0.2, -0.5], [0.24, -1.04]] };
    const shirt = colors[wrap(k + 2, colors.length)];
    drawPerson(p, { skin: fur, hair: fur, top: shirt, low: fur, trim: look.pale, shoe: fur, hat: 'none', hatColor: shirt, style: 0, cloth: 1, legs: 'bare', sleeve: 0, build: 1.2, child: true }, pose, {
      skull: (h) => beastHead(h, 'mouse', fur, look.pale, 0, 'laugh'),
      held: [null, (h) => {
        h.line(look.ink, 0.03, [0, 0.05], [0.02, -0.46]);
        h.poly(shirt, [[0.02, -0.46], [0.42, -0.34], [0.02, -0.2]]);
      }],
    });
  });
}
/** Somebody who only came for a biscuit */
function stool(pen: Pen, tones: Tones, wear: Wear) {
  const { look, brown, red, cream } = tones;
  for (const x of [-0.24, 0.24]) pen.limb(brown, [[x * 0.8, -0.5], [x * 1.2, 0]], [0.04, 0.035]);
  pen.line(brown, 0.05, [-0.26, -0.18], [0.26, -0.18]);
  pen.box(red, -0.3, -0.58, 0.6, 0.13, 0.06);
  drawPerson(pen, wear, { hip: [0, -0.68], neck: [0.02, -1.0], hands: [[0.2, -0.76], [0.16, -0.94]], feet: [[0.26, -0.24], [0.33, -0.3]], mood: 'smile' }, {
    held: [null, (p) => {
      p.ball(lerpColor(brown, cream, 0.3), 0.02, -0.03, 0.06);
      for (const [x, y] of [[0, -0.05], [0.04, -0.02], [0.01, 0]]) p.disc(look.ink, x, y, 0.011);
    }],
  });
}

interface Actor {
  /** Place on the picture */
  x: number;
  y: number;
  draw: (pen: Pen) => void;
  mirror?: boolean;
}

// scheme-mode: semantic — bg and one colour for the tiles, foregrounds for things and clothes
export const kitchenFloorCurling: PatternGenerator = {
  name: 'kitchen-floor-curling',
  displayName: 'Kitchen Floor Curling',
  description:
    'A checked kitchen floor is an ice rink: kettles, pots and one surprised cake slide to the target, teams in slippers brush the way with brooms and tooth brushes, the cat sits in the middle and a dog keeps the score with bones.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const sliding = getParam(options, paramDefs, 'sliding');
    const team = getParam(options, paramDefs, 'team');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.158, 30);
    const [slideX, slideY, tilt, firstThing, firstProp, tileHue] = rolls(forkRand(rand), 6);
    const gameAt = forkPlaces(rand);
    const whoAt = forkPlaces(rand);
    const colors = single ? [look.brights[0], look.brights[1], look.brights[2]] : look.brights;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.026);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const angle = (tilt < 0.5 ? -1 : 1) * (0.32 + ((tilt * 2) % 1) * 0.2);
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    /** From the floor to the picture */
    const on = (u: number, v: number): Dot => [u * cos - v * sin, (u * sin + v * cos) * FLAT];
    const back = (x: number, y: number): Dot => [x * cos + (y / FLAT) * sin, -x * sin + (y / FLAT) * cos];
    const floor = (draw: (pen: Pen) => void) => {
      ctx.save();
      ctx.transform(cos, sin * FLAT, -sin, cos * FLAT, 0, 0);
      draw(pen);
      ctx.restore();
    };
    const corners = [back(-halfX, -halfY), back(halfX, -halfY), back(halfX, halfY), back(-halfX, halfY)];
    const [u0, u1] = [Math.min(...corners.map((dot) => dot[0])), Math.max(...corners.map((dot) => dot[0]))];
    const [v0, v1] = [Math.min(...corners.map((dot) => dot[1])), Math.max(...corners.map((dot) => dot[1]))];
    const seen = ([x, y]: Dot, r: number) => Math.abs(x) < halfX + r && Math.abs(y) < halfY + r;

    // Tiles
    const hue = pick([205, 160, 215, 8], tileHue);
    const cold = night ? vivid(look, hue, 24, 34) : lerpColor(pale, vivid(look, 205, 78, 40), single ? 0.15 : 0.35);
    const warm = single ? lerpColor(bg, colors[0], night ? 0.3 : 0.42) : vivid(look, hue, night ? 38 : hue === 8 ? 66 : 60, hue === 8 ? 60 : 38);
    const tile = 1.05 * tileSize;
    floor((p) => {
      p.flat(cold, u0 - 1, v0 - 1, u1 - u0 + 2, v1 - v0 + 2);
      for (let j = Math.floor(v0 / tile); j * tile < v1; j++) for (let i = Math.floor(u0 / tile); i * tile < u1; i++) {
        if (!seen(on((i + 0.5) * tile, (j + 0.5) * tile), tile)) continue;
        if (wrap(i + j, 2)) p.flat(warm, i * tile, j * tile, tile + 0.004, tile + 0.004);
        // Shine
        p.facet(withAlpha(pale, night ? 0.07 : 0.2), [(i + 0.12) * tile, (j + 0.5) * tile], [(i + 0.5) * tile, (j + 0.12) * tile], [(i + 0.68) * tile, (j + 0.12) * tile], [(i + 0.12) * tile, (j + 0.68) * tile]);
      }
      const grout = withAlpha(lerpColor(warm, ink, 0.3), 0.6);
      for (let i = Math.floor(u0 / tile); i * tile < u1; i++) p.line(grout, 0.02, [i * tile, v0], [i * tile, v1]);
      for (let j = Math.floor(v0 / tile); j * tile < v1; j++) p.line(grout, 0.02, [u0, j * tile], [u1, j * tile]);
    });

    const tones: Tones = {
      look,
      colors,
      steel: lerpColor(lerpColor(ink, pale, 0.68), near(look, 210, 0.6), single ? 0 : 0.25),
      copper: single ? lerpColor(ink, pale, 0.5) : lerpColor(near(look, 20, 0.55), near(look, 40, 0.6), 0.4),
      cream: lerpColor(pale, near(look, 42, 0.85), single ? 0.1 : 0.35),
      red: near(look, 6, 0.45),
      blue: near(look, 212, 0.42),
      gold: near(look, 44, 0.74),
      green: near(look, 125, 0.45),
      brown: single ? lerpColor(ink, pale, 0.34) : lerpColor(near(look, 26, 0.36), ink, 0.12),
      pink: single ? lerpColor(ink, pale, 0.72) : lerpColor(near(look, 350, 0.62), pale, 0.2),
      coal: lerpColor(ink, pale, 0.18),
    };
    const actors: Actor[] = [];
    const add = (u: number, v: number, draw: (pen: Pen) => void, mirror = false, reach = 1.6) => {
      const [x, y] = on(u, v);
      if (seen([x, y - 0.4], reach)) actors.push({ x, y, draw, mirror });
    };

    const shiftV = (slideY - 0.5) * LANE;
    const [firstLane, lastLane] = [Math.floor((v0 - shiftV) / LANE) - 1, Math.ceil((v1 - shiftV) / LANE) + 1];
    for (let lane = firstLane; lane <= lastLane; lane++) {
      const way = wrap(lane, 2) ? -1 : 1;
      const v = shiftV + lane * LANE;
      const shift = slideX * GAME + gameAt(lane)() * 0.8 + wrap(lane * 4.6, GAME);
      for (let game = Math.floor((u0 - shift) / GAME) - 1; game <= Math.ceil((u1 - shift) / GAME) + 1; game++) {
        const base = shift + game * GAME;
        /** A place on this lane, counted from the thrower */
        const at = (s: number) => (way > 0 ? base + s : base + GAME - s);
        if (!seen(on(base + GAME / 2, v), GAME * 0.72)) continue;
        const own = rolls(gameAt(lane, game), 16);
        const serial = lane * 5 + game * 3;
        const thing = serial + Math.floor(firstThing * SLIDERS.length);
        const spot = 4.1 + own[0] * 1.9;
        const [teamA, teamB] = [colors[wrap(serial, colors.length)], colors[wrap(serial + 1, colors.length)]];
        const dress = (k: number, front = false) => {
          const roll = whoAt(lane, game, k);
          const wear = wearOf(look, roll, warm, colors);
          const [hat, bald] = rolls(roll, 2);
          const cloth = distinct(wear.top, [k % 2 ? pale : teamA, pale, teamB, ink], 90);
          Object.assign(wear, { hat: hat < 0.25 ? 'scarf' : hat < 0.4 ? 'baker' : hat < 0.5 ? 'band' : 'none', shoe: distinct(warm, [k % 2 ? tones.red : tones.gold, pale, ink], 70), pom: distinct(warm, [pale, ink], 40), cloth: bald < 0.4 ? 1 : bald < 0.6 ? 2 : 0 });
          if (wear.hat === 'baker') wear.hatColor = pale;
          return { wear, chest: apron(cloth, distinct(cloth, [teamB, pale, ink], 80), front) };
        };

        // Painted target
        floor((p) => {
          const [tu, tv] = [at(HOUSE), v];
          if (!seen(on(tu, tv), 1.6)) return;
          const ring = (r: number, tone: string) => p.ball(tone, tu, tv, r, undefined, 0, 0.03);
          p.form(teamA, (c) => {
            for (let i = 0; i < 20; i++) {
              const [a, b] = [(i / 20) * TAU, ((i + 1) / 20) * TAU];
              if (i === 0) c.moveTo(...polar(1.36, a, tu, tv));
              c.quadraticCurveTo(...polar(1.54, (a + b) / 2, tu, tv), ...polar(1.36, b, tu, tv));
            }
            c.closePath();
          }, 0.035);
          ring(1.2, pale);
          for (let i = 0; i < 20; i++) p.disc(teamB, ...polar(1.08, (i / 20) * TAU, tu, tv), 0.055);
          ring(0.94, distinct(teamA, [teamB, colors[wrap(serial + 2, colors.length)], ink], 70));
          ring(0.6, pale);
          ring(0.3, teamA);
        });
        // The way that it has come, polished
        const slides = [{ s: spot, k: thing, side: 0 }];
        if (own[1] < sliding) slides.push({ s: 1.9 + own[2] * 0.9, k: thing + 5, side: -1.02 });
        for (const { s, side } of slides) floor((p) => {
          const curl = (t: number) => v + side + Math.sin(t * 2.4 + own[3]) * 0.13 - Math.sin(2.4 + own[3]) * 0.13;
          const from = side ? s - 2.6 : 0.9;
          const way2 = Array.from({ length: 7 }, (_, i): Dot => [at(mix(from, s, i / 6)), curl(i / 6)]);
          p.limb(withAlpha(pale, night ? 0.16 : 0.42), way2, [0.12, 0.3, 0.34, 0.36, 0.36, 0.36, 0.36], 0);
          for (const d of [-0.2, 0.05, 0.22]) p.curve(withAlpha(night ? pale : lerpColor(warm, ink, 0.3), 0.4), 0.025, way2.slice(d > 0.1 ? 2 : 1).map(([a, b]): Dot => [a, b + d]));
        });
        for (const { s, k, side } of slides) add(at(s), v + side, (p) => {
          p.disc(withAlpha(ink, 0.2), -0.06, 0.02, 0.62, 0.16);
          for (const [dx, dy, l] of [[-0.74, -0.42, 0.34], [-0.8, -0.24, 0.5], [-0.72, -0.08, 0.3]]) p.line(withAlpha(ink, 0.55), 0.03, [dx, dy], [dx - l, dy]);
          p.at(0, 0, 1.06, (q) => SLIDERS[wrap(k, SLIDERS.length)](q, tones, k), 0.05);
        }, way < 0, 2);
        // Those that came to rest before
        [[0.72, 2.5], [0.94, 5.2], [0.8, 0.3]].forEach(([r, a], i) => {
          if (own[4 + i] < sliding * 0.8) add(at(HOUSE + Math.cos(a + own[7]) * r), v + Math.sin(a + own[7]) * r, (p) => {
            p.disc(withAlpha(ink, 0.2), 0, 0.02, 0.5, 0.13);
            p.at(0, 0, 0.78, (q) => SLIDERS[wrap(thing + 7 + i * 2, SLIDERS.length)](q, tones, thing + i));
          }, own[8] < 0.5);
        });
        add(at(HOUSE), v + 0.03, (p) => {
          p.disc(withAlpha(ink, 0.22), 0, 0.02, 0.44, 0.12);
          p.at(0, 0, 0.92, (q) => sittingCat(q, tones, own[9]));
        }, own[10] < 0.5);

        // The team
        const joins = (k: number) => own[11 + (k % 4)] * 0.6 + k * 0.13 < team;
        const shadow = (p: Pen, x: number, w: number) => p.disc(withAlpha(ink, 0.2), x, 0.02, w, 0.08);
        {
          const { wear, chest } = dress(0);
          add(at(0.55), v, (p) => {
            shadow(p, -0.1, 0.52);
            p.at(0, 0, 1.12, (q) => drawPerson(q, wear, THROW, { chest }));
          }, way < 0);
        }
        if (joins(0)) {
          const { wear, chest } = dress(1);
          add(at(spot + 0.28), v - 0.72, (p) => {
            shadow(p, 0, 0.4);
            p.at(0, 0, 1.16, (q) => {
              broom(q, tones, serial % 3 === 0 ? 1 : 0, teamB);
              drawPerson(q, wear, SWEEP, { chest });
            });
          }, way < 0);
        }
        if (joins(1)) {
          const { wear, chest } = dress(2);
          add(at(spot + 1.72), v + 0.42, (p) => {
            shadow(p, 0, 0.4);
            p.at(0, 0, 1.16, (q) => {
              broom(q, tones, serial % 2 === 0 ? 1 : 2, teamA);
              drawPerson(q, wear, SWEEP2, { chest });
            });
          }, way > 0);
        }
        if (joins(2)) {
          const { wear, chest } = dress(3, own[12] < 0.5);
          add(at(HOUSE + 1.72), v - 0.5, (p) => {
            shadow(p, 0, 0.3);
            p.at(0, 0, 1.14, (q) => drawPerson(q, wear, own[12] < 0.5 ? CHEER : POINT, { chest, held: own[12] < 0.5 ? [(h) => {
              h.line(tones.brown, 0.045, [0, 0.2], [0, -0.1]);
              h.ball(tones.steel, 0, -0.18, 0.07, 0.1);
            }, null] : undefined }));
          }, own[12] < 0.5 ? false : way > 0);
        }
        // Between two games
        const prop = wrap(lane * 2 + game + Math.floor(firstProp * 4), 4);
        const [pu, pv] = [at(GAME - 0.75), v + 0.78];
        if (prop === 0) add(pu, pv, (p) => scoreDog(p, tones), false, 2.4);
        else if (prop === 1) add(pu, pv - 1.2, (p) => fridge(p, tones), own[13] < 0.5, 2.4);
        else if (prop === 2) add(pu, pv, (p) => mouseStand(p, tones));
        else add(pu, pv, (p) => stool(p, tones, dress(5).wear), own[13] < 0.5, 2);
        // Crumbs, a spoon, a lost sock
        for (let i = 0; i < 3; i++) {
          const [a, b, what, turn] = rolls(whoAt(lane, game, i, 50), 4);
          const [x, y] = on(at(1.4 + a * 5.6), v + (b < 0.5 ? 1.05 + b * 0.6 : -1.05 - (b - 0.5) * 0.6));
          if (!seen([x, y], 0.5)) continue;
          pen.at(x, y, 1, (p) => {
            if (what < 0.34) {
              p.limb(tones.steel, [[0.06, 0], [0.34, 0]], [0.018, 0.028]);
              p.ball(tones.steel, -0.02, 0, 0.1, 0.07);
            } else if (what < 0.67) {
              p.limb(teamB, [[-0.14, -0.14], [-0.1, 0], [0.12, 0.03]], [0.07, 0.07, 0.06]);
              p.line(pale, 0.04, [-0.2, -0.13], [-0.08, -0.15]);
            } else for (const [dx, dy, r] of [[0, 0, 0.05], [0.14, 0.05, 0.035], [-0.1, 0.08, 0.04], [0.06, -0.09, 0.03]]) p.ball(tones.green, dx, dy, r, undefined, 0, 0.015);
          }, turn * TAU);
        }
      }
    }
    actors.sort((a, b) => a.y - b.y);
    for (const { x, y, draw, mirror } of actors) pen.at(x, y, 1, draw, 0, mirror);
    ctx.restore();
  },
};
