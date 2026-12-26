import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'islandSize', label: 'Island Size', min: 0.7, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'routes', label: 'Routes', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'quarrel', label: 'Quarrel', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Poses ─────────

const STAND: Pose = { hip: [0, -0.44], neck: [0, -0.78], hands: [[-0.2, -0.5], [0.2, -0.5]], feet: [[-0.08, 0], [0.08, 0]], face: 0 };
const posed = (base: Pose, change: Partial<Pose>): Pose => ({ ...base, ...change });

/** A person with the feet at (x, y) */
const person = (pen: Pen, wear: Wear, x: number, y: number, size: number, pose: Pose, extra: Extras = {}, mirror = false) =>
  pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), 0, mirror);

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

// ── Signs of the map ─────────

interface Isle {
  stage: Stage;
  land: string;
  line: string;
  n: number;
}

function hill(pen: Pen, { land, stage }: Isle, x: number, y: number, size = 1) {
  const color = deep(stage.look, land, 0.16);
  pen.form(color, (c) => {
    c.moveTo(x - 0.2 * size, y);
    c.quadraticCurveTo(x - 0.04 * size, y - 0.42 * size, x + 0.03 * size, y - 0.36 * size);
    c.quadraticCurveTo(x + 0.12 * size, y - 0.3 * size, x + 0.22 * size, y);
    c.closePath();
  });
  for (const k of [0, 1, 2]) pen.line(deep(stage.look, land, 0.5), 0.02, [x + (0.05 + k * 0.045) * size, y - (0.27 - k * 0.07) * size], [x + (0.02 + k * 0.05) * size, y - 0.04 * size]);
}

function palm(pen: Pen, { stage }: Isle, x: number, y: number, size = 1) {
  pen.at(x, y, size, (p) => {
    p.limb(stage.brown, [[0, 0], [0.05, -0.24], [0.0, -0.46]], [0.045, 0.035, 0.03]);
    for (const [dx, dy] of [[-0.28, 0.02], [-0.22, -0.18], [0.04, -0.24], [0.26, -0.14], [0.27, 0.06]]) p.blob(stage.green, [[0, -0.46], [dx * 0.6, -0.54 + dy * 0.8], [dx, -0.44 + dy], [dx * 0.5, -0.45 + dy * 0.5]]);
  });
}

function hut(pen: Pen, { stage, n }: Isle, x: number, y: number, size = 1, i = 0) {
  pen.at(x, y, size, (p) => {
    p.box(stage.look.pale, -0.12, -0.2, 0.24, 0.2);
    p.poly(stage.at(n + i), [[-0.17, -0.19], [0.0, -0.36], [0.17, -0.19]]);
    p.box(stage.coal, -0.035, -0.12, 0.07, 0.12, [0.03, 0.03, 0, 0], 0);
  });
}

function town(pen: Pen, isle: Isle, x: number, y: number, size = 1) {
  for (const [i, [dx, dy]] of ([[-0.2, -0.06], [0.16, -0.08], [-0.02, 0.05]] as const).entries()) hut(pen, isle, x + dx * size, y + dy * size, size * 0.9, i);
}

/** Two crossed strokes of a brush */
function crossOut(pen: Pen, color: string, x: number, y: number, r: number) {
  for (const s of [-1, 1]) pen.limb(color, [[x - r, y - r * s], [x + r * 0.1, y + r * 0.08 * s], [x + r, y + r * s]], [0.028, 0.045, 0.024], 0);
}

function flagPole(pen: Pen, stage: Stage, color: string, x: number, y: number, tall = 0.6) {
  pen.line(stage.look.ink, 0.03, [x, y], [x, y - tall]);
  pen.poly(color, [[x, y - tall], [x + 0.3, y - tall + 0.09], [x, y - tall + 0.2]]);
}

function sail(pen: Pen, stage: Stage, color: string) {
  const { look } = stage;
  pen.line(look.ink, 0.04, [0.02, -0.1], [0.02, -0.78]);
  pen.blob(color, [[-0.2, -0.66], [0.06, -0.7], [0.3, -0.62], [0.36, -0.42], [0.26, -0.2], [0, -0.24], [-0.16, -0.18], [-0.08, -0.42]]);
  pen.disc(look.pale, 0.1, -0.44, 0.09);
  pen.form(stage.brown, (c) => {
    c.moveTo(-0.46, -0.24);
    c.quadraticCurveTo(-0.3, -0.06, 0.1, -0.1);
    c.quadraticCurveTo(0.4, -0.1, 0.56, -0.2);
    c.quadraticCurveTo(0.44, 0.14, 0.2, 0.14);
    c.lineTo(-0.26, 0.14);
    c.quadraticCurveTo(-0.44, 0.04, -0.46, -0.24);
  });
  pen.poly(stage.red, [[0.02, -0.78], [-0.2, -0.74], [0.02, -0.68]]);
}

function whale(pen: Pen, stage: Stage, color: string) {
  pen.blob(color, [[-0.6, -0.3], [-0.42, -0.02], [-0.1, -0.24], [0.3, -0.26], [0.5, 0.0], [0.4, 0.14], [-0.3, 0.14], [-0.56, 0], [-0.78, -0.24]]);
  pen.disc(stage.look.ink, 0.3, -0.04, 0.03);
  for (const s of [-1, 1]) pen.curve(stage.look.pale, 0.035, [[0.12, -0.26], [0.12 + s * 0.02, -0.42], [0.12 + s * 0.14, -0.46]]);
}

const BUMPS = [0.03, -0.05, 0.06, -0.02, 0.045, -0.06, 0.02];
/** A coast with small bays */
const coast = (points: readonly Dot[]): Dot[] => points.flatMap(([x, y], i): Dot[] => {
  const [nx, ny] = points[(i + 1) % points.length];
  const bump = BUMPS[i % 7] * 1.5;
  return [[x, y], [(x + nx) / 2 - (ny - y) * bump, (y + ny) / 2 + (nx - x) * bump]];
});

interface Island {
  /** More than one part is possible */
  parts: readonly (readonly Dot[])[];
  hue: number;
  draw: (pen: Pen, isle: Isle) => void;
}

const ISLANDS: readonly Island[] = [
  { // The dragon sits in the bath
    parts: [[[-1.4, 0.2], [-1.1, -0.6], [-0.3, -0.9], [0.6, -0.8], [1.3, -0.4], [1.45, 0.3], [0.8, 0.8], [-0.2, 0.7], [-0.9, 0.85]]], hue: 88,
    draw: (pen, isle) => {
      const { stage } = isle;
      const { look } = stage;
      hill(pen, isle, -1.0, -0.18);
      hill(pen, isle, 1.05, -0.16, 0.9);
      palm(pen, isle, -1.02, 0.5, 0.8);
      const scale = distinct(isle.land, [stage.red, stage.tint(300, 42, 50), look.pale], 90);
      for (const s of [-1, 1]) pen.blob(light(look, scale, 0.35), [[0.05, -0.3], [s * 0.5, -0.86], [s * 0.86, -0.72], [s * 0.7, -0.5], [s * 0.6, -0.26]]);
      pen.limb(scale, [[0.6, 0.0], [0.94, -0.06], [0.98, -0.32]], [0.1, 0.07, 0.02]);
      pen.limb(scale, [[0, 0.1], [0.02, -0.4], [0.12, -0.72]], [0.32, 0.17, 0.15]);
      pen.blob(scale, [[-0.06, -0.86], [0.1, -1.0], [0.3, -0.92], [0.62, -0.78], [0.6, -0.62], [0.2, -0.58], [-0.04, -0.66]]);
      for (const x of [-0.02, 0.12]) pen.poly(stage.gold, [[x, -0.92], [x - 0.07, -1.16], [x + 0.1, -0.96]]);
      pen.arc(look.ink, 0.035, 0.24, -0.8, 0.06, 0.1, Math.PI - 0.1);
      pen.box(look.pale, -0.78, 0.0, 1.5, 0.52, [0.08, 0.08, 0.28, 0.28]);
      pen.box(look.pale, -0.86, -0.06, 1.66, 0.13, 0.06);
      for (const x of [-0.5, 0.44]) pen.ball(stage.gold, x, 0.56, 0.08);
      const foam = light(look, stage.blue, 0.72);
      for (const [x, y, r] of [[-0.62, -0.08, 0.12], [-0.42, -0.14, 0.16], [-0.2, -0.08, 0.13], [0.24, -0.1, 0.14], [0.46, -0.13, 0.13], [0.62, -0.06, 0.1], [-0.5, -0.36, 0.07], [0.7, -0.36, 0.06]]) pen.disc(foam, x, y, r);
      pen.at(-0.42, -0.26, 0.24, (p) => drawBird(p, stage.gold, look.pale, stage.red));
    },
  },
  { // All paths lead to his mother
    parts: [[[-1.35, -0.1], [-1.0, -0.75], [-0.2, -0.85], [0.7, -0.9], [1.35, -0.3], [1.2, 0.5], [0.4, 0.85], [-0.6, 0.8], [-1.3, 0.55]]], hue: 52,
    draw: (pen, isle) => {
      const { stage, land, n } = isle;
      const { look } = stage;
      const way = light(look, land, 0.62);
      const ways: Dot[][] = [[[-1.3, 0.35], [-0.9, 0.6], [-0.5, 0.2], [0, 0.3]], [[1.25, 0.2], [0.8, 0.62], [0.5, 0.2], [0, 0.32]], [[-1.1, -0.5], [-0.7, -0.62], [-0.8, -0.1], [-0.2, 0.2]], [[1.1, -0.5], [0.7, -0.6], [0.85, -0.12], [0.2, 0.2]], [[-0.2, 0.8], [0.2, 0.62], [0, 0.3]]];
      for (const points of ways) pen.curve(way, 0.13, points);
      hill(pen, isle, -1.1, 0.2, 0.7);
      palm(pen, isle, 1.12, 0.12, 0.7);
      pen.box(look.pale, -0.4, -0.42, 0.8, 0.68);
      pen.poly(stage.red, [[-0.56, -0.38], [-0.32, -0.86], [0.32, -0.86], [0.56, -0.38]]);
      pen.box(stage.brown, 0.18, -1.08, 0.15, 0.24);
      pen.curve(look.pale, 0.05, [[0.26, -1.12], [0.4, -1.26], [0.28, -1.38], [0.44, -1.5]]);
      pen.box(stage.coal, -0.14, -0.24, 0.28, 0.5, [0.14, 0.14, 0, 0]);
      for (const s of [-1, 1]) pen.box(stage.gold, s * 0.27 - 0.07, -0.24, 0.14, 0.17, 0.02);
      const wear = stage.wearAt(n + 3);
      person(pen, { ...wear, hair: lerpColor(look.ink, look.pale, 0.66), style: 2, legs: 'skirt', build: 1.3, specs: stage.blue }, 0, 0.36, 0.72, posed(STAND, { hands: [[-0.16, -0.44], [0.3, -1.0]], mood: 'laugh' }), { held: [(p) => p.limb(stage.gold, [[-0.16, 0.02], [0.14, 0.0]], [0.02, 0.02]), null] });
      const heart = (x: number, y: number, r: number) => pen.form(stage.red, (c) => {
        c.moveTo(x, y + r);
        c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.8, y - r * 1.5, x, y - r * 0.4);
        c.bezierCurveTo(x + r * 0.8, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
      });
      heart(0, -0.62, 0.11);
      heart(-0.62, 0.5, 0.08);
    },
  },
  { // The island is a cat that sleeps
    parts: [[[-1.3, 0.25], [-1.35, -0.2], [-1.3, -0.85], [-0.85, -0.55], [-0.4, -0.55], [0.05, -0.85], [0.12, -0.35], [0.7, -0.5], [1.3, -0.1], [1.45, 0.45], [1.0, 0.85], [0, 0.8], [-0.8, 0.75]]], hue: 34,
    draw: (pen, isle) => {
      const { stage, line } = isle;
      const dark = lerpColor(line, isle.land, 0.15);
      for (const x of [-0.95, -0.3]) pen.arc(dark, 0.055, x, -0.02, 0.14, 0.2, Math.PI - 0.2);
      pen.blob(stage.red, [[-0.71, 0.16], [-0.53, 0.16], [-0.62, 0.27]]);
      for (const s of [-1, 1]) {
        pen.arc(dark, 0.04, -0.62 + s * 0.1, 0.27, 0.1, 0.1, Math.PI - 0.1);
        for (const k of [0, 1]) pen.line(dark, 0.025, [-0.62 + s * 0.34, 0.24 + k * 0.1], [-0.62 + s * 0.78, 0.16 + k * 0.2]);
      }
      hill(pen, isle, 0.5, -0.1, 0.9);
      hill(pen, isle, 0.86, 0.0, 1.05);
      hill(pen, isle, 1.18, 0.16, 0.8);
      town(pen, isle, 0.66, 0.5, 0.9);
      palm(pen, isle, -0.62, -0.32, 0.6);
      pen.curve(stage.at(2), 0.05, [[0.1, 0.52], [0.24, 0.34], [0.34, 0.44]]);
    },
  },
  { // The volcano cooks the soup
    parts: [[[-1.4, 0.4], [-0.95, -0.1], [-0.6, -0.7], [0.1, -0.8], [0.7, -0.65], [1.0, -0.05], [1.4, 0.35], [0.9, 0.85], [0, 0.72], [-0.8, 0.88]]], hue: 18,
    draw: (pen, isle) => {
      const { stage, land, n } = isle;
      const { look } = stage;
      pen.blob(deep(look, land, 0.25), [[-0.95, 0.35], [-0.3, -0.75], [0.3, -0.75], [0.95, 0.35], [0, 0.5]]);
      pen.ball(look.pale, 0, -0.78, 0.44, 0.13);
      pen.ball(stage.gold, 0, -0.79, 0.36, 0.09);
      for (const [x, y, c] of [[-0.18, -0.8, stage.red], [0.06, -0.76, stage.green], [0.2, -0.81, stage.red]] as const) pen.disc(c, x, y, 0.045);
      for (const [x, d] of [[-0.24, 0.5], [0.2, 0.42]]) pen.limb(stage.gold, [[x, -0.7], [x * 1.4, -0.4], [x * 1.3, -0.75 + d]], [0.07, 0.055, 0.075]);
      for (const x of [-0.2, 0.12]) pen.curve(look.pale, 0.05, [[x, -0.98], [x + 0.1, -1.14], [x - 0.04, -1.28], [x + 0.08, -1.44]]);
      person(pen, { ...stage.wearAt(n), hat: 'baker', hatColor: look.pale }, 0.66, -0.2, 0.62, posed(STAND, { face: 1, hands: [[0.36, -0.9], [0.3, -0.74]] }), { held: [(p) => {
        p.limb(stage.brown, [[-0.3, 0.42], [0.34, -0.14]], [0.026, 0.026]);
        p.ball(stage.brown, 0.42, -0.02, 0.13, 0.1);
      }, null] }, true);
      hut(pen, isle, -1.02, 0.52, 0.8);
      palm(pen, isle, 1.06, 0.56, 0.7);
    },
  },
  { // The treasure is here, and here, and here
    parts: [[[-1.35, 0.1], [-1.15, -0.55], [-0.55, -0.6], [-0.2, -0.9], [0.5, -0.75], [1.1, -0.7], [1.4, 0], [1.05, 0.6], [0.4, 0.6], [0, 0.9], [-0.75, 0.75]]], hue: 44,
    draw: (pen, isle) => {
      const { stage, line } = isle;
      const { look } = stage;
      hill(pen, isle, 0.55, -0.4, 0.9);
      for (const [x, y] of [[-0.98, -0.2], [-0.5, -0.32], [0.1, -0.6], [1.0, -0.3], [-0.95, 0.4], [0.1, 0.02], [1.02, 0.2], [0.42, 0.36]]) crossOut(pen, stage.red, x, y, 0.12);
      for (const [x, y] of [[0.62, 0.02], [-0.1, 0.62]]) {
        pen.ball(stage.coal, x, y, 0.17, 0.08);
        pen.blob(stage.brown, [[x + 0.16, y + 0.06], [x + 0.28, y - 0.12], [x + 0.42, y + 0.07]]);
      }
      // The mole has had it for a long time
      pen.ball(stage.coal, -0.48, 0.38, 0.32, 0.13);
      pen.blob(lerpColor(stage.coal, look.pale, 0.28), [[-0.74, 0.4], [-0.72, 0.04], [-0.48, -0.12], [-0.24, 0.04], [-0.22, 0.4]]);
      pen.ball(stage.tint(350, 70), -0.48, 0.09, 0.07, 0.055);
      for (const s of [-1, 1]) pen.arc(look.pale, 0.03, -0.48 + s * 0.12, 0.0, 0.05, 0.1, Math.PI - 0.1);
      pen.poly(stage.gold, [[-0.64, -0.08], [-0.68, -0.3], [-0.56, -0.2], [-0.48, -0.34], [-0.4, -0.2], [-0.28, -0.3], [-0.32, -0.08]]);
      pen.box(stage.brown, -0.68, 0.26, 0.4, 0.22, 0.03);
      for (const x of [-0.6, -0.48, -0.36]) pen.disc(stage.gold, x, 0.24, 0.05);
      pen.line(line, 0.025, [-0.68, 0.34], [-0.28, 0.34]);
    },
  },
  { // The monkeys have the hat
    parts: [[[-1.3, 0.4], [-1.4, -0.2], [-0.8, -0.6], [-0.1, -0.4], [0.5, -0.8], [1.25, -0.5], [1.35, 0.15], [0.85, 0.75], [0.1, 0.6], [-0.6, 0.85]]], hue: 104,
    draw: (pen, isle) => {
      const { stage } = isle;
      const { look } = stage;
      palm(pen, isle, -0.9, 0.42, 1.5);
      palm(pen, isle, 0.86, 0.36, 1.75);
      palm(pen, isle, 0.36, -0.2, 0.9);
      hill(pen, isle, -0.25, -0.02, 0.9);
      const fur = stage.tint(24, 34, 44);
      const face = lerpColor(look.pale, fur, 0.24);
      const monkey = (x: number, y: number, turn: number, up: number, hat: boolean) => pen.at(x, y, 0.72, (p) => {
        p.curve(fur, 0.05, [[0.1, 0.1], [0.36, 0.16], [0.42, -0.08], [0.3, -0.12]]);
        for (const s of [-1, 1]) {
          p.limb(fur, [[s * 0.08, -0.2], [s * 0.26, -0.3 - up * 0.1], [s * 0.24, -0.62 * up]], [0.05, 0.045, 0.04]);
          p.limb(fur, [[s * 0.08, 0.1], [s * 0.2, 0.2], [s * 0.12, 0.34]], [0.055, 0.05, 0.05]);
        }
        p.ball(fur, 0, -0.04, 0.17, 0.23);
        for (const s of [-1, 1]) p.ball(face, s * 0.2, -0.4, 0.075);
        p.ball(fur, 0, -0.4, 0.2, 0.19);
        p.ball(face, 0, -0.36, 0.15, 0.13, 0, 0);
        for (const s of [-1, 1]) p.disc(look.ink, s * 0.06, -0.4, 0.024, 0.03);
        p.arc(look.ink, 0.024, 0, -0.35, 0.07, 0.2, Math.PI - 0.2);
        if (hat) p.at(0, -0.4, 0.2, (q) => tricorne(q, stage.coal, stage.gold));
      }, turn);
      monkey(-0.38, 0.4, 0.05, 1, true);
      monkey(0.3, 0.3, -0.1, 0.4, false);
      monkey(1.02, -0.46, 0.3, 1.1, false);
      for (const [x, y] of [[-0.05, 0.6], [0.62, 0.52]]) pen.arc(stage.gold, 0.07, x, y - 0.1, 0.13, 0.4, 2.4);
    },
  },
  { // This is no island, and it is angry
    parts: [], hue: 210,
    draw: (pen, isle) => {
      const { stage } = isle;
      const { look } = stage;
      const skin = stage.tint(212, 50, 56);
      pen.blob(skin, [[-1.5, -0.6], [-1.24, -0.12], [-0.7, -0.42], [0.2, -0.56], [1.05, -0.4], [1.42, 0.12], [1.2, 0.62], [0.2, 0.78], [-0.8, 0.6], [-1.3, 0.16], [-1.66, -0.1], [-1.8, -0.5]]);
      pen.blob(light(look, skin, 0.66), [[1.36, 0.34], [1.16, 0.62], [0.2, 0.78], [-0.6, 0.64], [0.2, 0.5]], 0);
      for (let i = 0; i < 4; i++) pen.curve(deep(look, skin, 0.16), 0.03, [[1.2 - i * 0.05, 0.42 + i * 0.07], [0.5, 0.5 + i * 0.07], [-0.2, 0.56 + i * 0.05]]);
      pen.ball(look.pale, 0.92, 0.02, 0.11);
      pen.disc(look.ink, 0.94, 0.03, 0.055);
      pen.line(look.ink, 0.06, [0.76, -0.16], [1.06, -0.06]);
      pen.arc(look.ink, 0.045, 1.04, 0.36, 0.13, Math.PI + 0.3, TAU - 0.2);
      pen.blob(isle.land, [[-0.75, -0.36], [-0.3, -0.62], [0.3, -0.68], [0.7, -0.46], [0.2, -0.36], [-0.4, -0.28]]);
      hut(pen, isle, -0.22, -0.46, 1);
      palm(pen, isle, 0.3, -0.5, 0.9);
      flagPole(pen, stage, stage.red, 0.0, -0.5, 0.56);
      for (const s of [-1, 1]) pen.curve(look.pale, 0.06, [[0.72, -0.48], [0.72 + s * 0.05, -0.84], [0.72 + s * 0.24, -0.94], [0.72 + s * 0.32, -0.76]]);
      pen.blob(deep(look, skin, 0.16), [[0.1, 0.42], [0.4, 0.38], [0.3, 0.74], [0.02, 0.92]]);
    },
  },
  { // One island for two towns that do not speak to each other
    parts: [[[-1.45, 0.1], [-1.2, -0.65], [-0.6, -0.75], [-0.18, -0.5], [-0.32, -0.1], [-0.12, 0.3], [-0.4, 0.75], [-1.05, 0.7]], [[0.24, -0.6], [0.8, -0.85], [1.35, -0.4], [1.45, 0.3], [0.9, 0.8], [0.34, 0.66], [0.2, 0.3], [0.36, -0.1]]], hue: 66,
    draw: (pen, isle) => {
      const { stage } = isle;
      const { look } = stage;
      for (const s of [-1, 1]) {
        town(pen, isle, s * 0.82, 0.42, 1);
        hill(pen, isle, s * 1.02, -0.24, 0.9);
        flagPole(pen, stage, s < 0 ? stage.red : stage.blue, s * 0.58, -0.28, 0.6);
        // A canon that shoots flowers
        pen.limb(stage.coal, [[s * 0.66, 0.06], [s * 0.36, -0.08]], [0.09, 0.075]);
        pen.ball(stage.brown, s * 0.62, 0.12, 0.09);
      }
      for (const [x, y, c] of [[-0.12, -0.32, stage.gold], [0.13, -0.42, stage.red], [0.02, -0.7, look.pale]] as const) {
        for (let k = 0; k < 5; k++) pen.disc(c, ...polar(0.075, k * 1.257, x, y), 0.052);
        pen.disc(stage.coal, x, y, 0.035);
      }
    },
  },
  { // In the lagoon swims a duck that is much too big
    parts: [[[-1.45, 0], [-1.05, -0.65], [-0.2, -0.9], [0.8, -0.75], [1.42, -0.15], [1.2, 0.55], [0.3, 0.88], [-0.75, 0.75]]], hue: 74,
    draw: (pen, isle) => {
      const { stage } = isle;
      const { look } = stage;
      pen.blob(light(look, stage.blue, 0.42), [[-1.0, 0.05], [-0.7, -0.45], [0.1, -0.6], [0.8, -0.4], [1.02, 0.1], [0.5, 0.5], [-0.5, 0.52]]);
      const duck = distinct(light(look, stage.blue, 0.42), [stage.tint(50, 66, 80), look.pale, look.ink], 90);
      pen.blob(duck, [[-0.72, -0.24], [-0.4, 0.02], [0.1, -0.08], [0.56, 0.04], [0.5, 0.34], [0, 0.42], [-0.5, 0.32]]);
      pen.ball(duck, 0.3, -0.4, 0.36);
      pen.blob(stage.red, [[0.6, -0.46], [0.86, -0.5], [0.94, -0.36], [0.7, -0.26], [0.58, -0.3]]);
      pen.disc(look.ink, 0.42, -0.48, 0.05);
      pen.arc(deep(look, duck, 0.3), 0.045, -0.14, 0.1, 0.24, 0.1, 2.4);
      for (const [x, y] of [[-1.15, 0.0], [0.95, -0.42], [-0.6, -0.58]]) palm(pen, isle, x, y, 0.62);
      hut(pen, isle, 0.8, 0.5, 0.8);
      hut(pen, isle, -0.78, 0.56, 0.7, 1);
    },
  },
  { // The island looks just like its painter, he says
    parts: [[[-0.95, 0.1], [-0.9, -0.35], [-1.4, -0.4], [-0.95, -0.9], [0, -1.05], [0.95, -0.9], [1.4, -0.4], [0.9, -0.35], [0.95, 0.1], [0.75, 0.6], [0.3, 0.95], [-0.3, 0.95], [-0.75, 0.6]]], hue: 28,
    draw: (pen, isle) => {
      const { stage, line } = isle;
      const { look } = stage;
      pen.blob(stage.green, [[-1.22, -0.44], [-0.8, -0.82], [0, -0.96], [0.8, -0.82], [1.22, -0.44], [0, -0.32]]);
      for (const [x, y] of [[-0.75, -0.55], [-0.45, -0.68], [0.45, -0.68], [0.75, -0.55]]) pen.poly(deep(look, stage.green, 0.3), [[x - 0.12, y + 0.08], [x, y - 0.18], [x + 0.12, y + 0.08]]);
      pen.ball(look.pale, 0, -0.62, 0.17, 0.15);
      for (const s of [-1, 1]) pen.disc(stage.coal, s * 0.06, -0.64, 0.035);
      // A lake is one of the eyes, a town is the other one
      pen.ball(stage.blue, -0.38, 0.02, 0.2, 0.15);
      pen.line(stage.blue, 0.05, [-0.56, -0.06], [-0.86, -0.24]);
      pen.ball(look.pale, 0.38, 0.0, 0.17);
      pen.disc(look.ink, 0.4, 0.02, 0.08);
      hill(pen, isle, 0, 0.36, 1.1);
      pen.curve(line, 0.065, [[-0.4, 0.5], [-0.1, 0.64], [0.2, 0.62], [0.46, 0.44]]);
      for (const [x, y] of [[-0.5, 0.66], [-0.24, 0.8], [0.04, 0.84], [0.3, 0.78], [0.54, 0.62]]) palm(pen, isle, x, y + 0.08, 0.36);
    },
  },
];

function tricorne(pen: Pen, color: string, trim: string) {
  pen.form(color, (c) => {
    c.moveTo(-1.75, -0.8);
    c.quadraticCurveTo(-0.9, -0.94, -0.72, -1.5);
    c.quadraticCurveTo(0, -1.9, 0.72, -1.5);
    c.quadraticCurveTo(0.9, -0.94, 1.75, -0.8);
    c.quadraticCurveTo(0, 0.02, -1.75, -0.8);
  });
  pen.curve(trim, 0.13, [[-1.5, -0.74], [-0.6, -0.5], [0.6, -0.5], [1.5, -0.74]]);
  pen.disc(trim, 0, -1.08, 0.2);
}

// ── Those who have drawn it ─────────

const SPAT: readonly Pose[] = [
  posed(STAND, { face: 1, neck: [0.06, -0.77], hands: [[0.42, -0.78], [-0.22, -0.5]], arms: [1, -1], mood: 'open' }),
  posed(STAND, { face: 1, hands: [[0.3, -0.98], [-0.24, -0.96]], mood: 'open' }),
  posed(STAND, { face: 1, neck: [-0.04, -0.78], hands: [[0.14, -0.58], [0.1, -0.6]], mood: 'shut' }),
  posed(STAND, { face: 1, neck: [0.1, -0.76], feet: [[-0.2, 0], [0.14, 0]], hands: [[0.4, -0.62], [0.36, -0.86]], mood: 'open' }),
  posed(STAND, { face: 1, hands: [[0.34, -0.6], [-0.16, -0.42]], mood: 'laugh' }),
];

function pirate(pen: Pen, stage: Stage, n: number, kind: number, size: number, mirror: boolean, paper: string) {
  const { look } = stage;
  const wear = stage.wearAt(n, paper);
  const color = distinct(paper, [stage.coal, stage.at(n)], 70);
  const hat = wrap(kind, 5);
  const pose = SPAT[wrap(kind * 2 + n, SPAT.length)];
  const things: readonly ((p: Pen) => void)[] = [
    (p) => {
      p.limb(stage.gold, [[-0.02, 0.1], [0.05, -0.24]], [0.02, 0.018]);
      p.blob(stage.red, [[0.02, -0.22], [0.1, -0.26], [0.12, -0.4], [0.03, -0.34]]);
    },
    (p) => {
      p.box(light(look, stage.gold, 0.5), -0.05, -0.24, 0.12, 0.42, 0.05);
      p.line(stage.red, 0.03, [-0.05, -0.02], [0.07, -0.02]);
    },
    (p) => {
      p.limb(stage.gold, [[0, 0.04], [0.16, -0.06], [0.34, -0.16]], [0.045, 0.055, 0.065]);
    },
  ];
  pen.at(0, 0, size, (p) => {
    p.ball(withAlpha(look.ink, 0.2), 0, 0.01, 0.26, 0.05, 0, 0);
    const extra: Extras = {
      head: hat < 2 ? (q) => tricorne(q, color, distinct(color, [stage.gold, look.pale], 80)) : undefined,
      held: pose.mood === 'shut' ? undefined : [things[wrap(n, things.length)], null],
      back: wrap(n, 4) === 1 ? (q) => q.at(-0.2, -0.02, 0.32, (b) => drawBird(b, distinct(paper, [stage.green, stage.red], 60), stage.gold, stage.gold)) : undefined,
    };
    drawPerson(p, {
      ...wear,
      hat: hat < 2 ? 'none' : (['scarf', 'band', 'sailor'] as const)[hat - 2],
      child: wrap(kind, 7) === 3,
      cloth: wrap(n, 3) ? 1 : wear.cloth,
      build: wrap(kind, 4) === 2 ? 1.35 : wear.build,
      hair: wrap(kind, 6) === 5 ? lerpColor(look.ink, look.pale, 0.7) : wear.hair,
    }, pose, extra);
  }, 0, mirror);
}

/** Words that are better not written: a small storm */
function grumble(pen: Pen, stage: Stage, color: string, x: number, y: number, n: number) {
  pen.blob(stage.look.pale, [[x - 0.34, y], [x - 0.24, y - 0.2], [x, y - 0.22], [x + 0.26, y - 0.18], [x + 0.35, y + 0.02], [x + 0.14, y + 0.18], [x - 0.02, y + 0.32], [x - 0.08, y + 0.17], [x - 0.26, y + 0.14]]);
  if (wrap(n, 3) === 0) pen.stroke(color, 0.035, (c) => {
    for (let i = 0; i <= 26; i++) c.lineTo(...polar(0.012 + i * 0.0046, i * 0.72, x, y - 0.02));
  });
  else if (wrap(n, 3) === 1) pen.poly(color, [[x - 0.02, y - 0.16], [x + 0.1, y - 0.16], [x + 0.04, y - 0.05], [x + 0.12, y - 0.05], [x - 0.06, y + 0.14], [x - 0.01, y + 0.0], [x - 0.1, y + 0.0]], 0.015);
  else crossOut(pen, color, x, y - 0.02, 0.1);
}

/** It holds four sheets at once */
function kraken(pen: Pen, stage: Stage, skin: string, W: number, H: number) {
  const { look } = stage;
  const dots = light(look, skin, 0.6);
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    const points: Dot[] = [[sx * 0.2, sy * 0.1], [sx * 0.75, sy * 0.24], [sx * 1.05, sy * 0.62], [sx * 0.86, sy * 0.98], [sx * 0.6, sy * 0.84], [sx * 0.7, sy * 0.66]];
    const wide = [0.2, 0.17, 0.14, 0.11, 0.08, 0.04];
    pen.limb(skin, points, wide);
    const band = bandOf(points, wide);
    for (let i = 2; i < 13; i++) pen.disc(dots, ...band.at(i / 14, sx * sy * 0.4), 0.06 - i * 0.003);
  }
  for (const s of [-1, 1]) pen.limb(skin, [[s * 0.2, 0.2], [s * 0.34, H * 0.16], [s * 0.16, H * 0.24]], [0.12, 0.09, 0.03]);
  for (const s of [-1, 1]) pen.limb(skin, [[s * 0.3, 0], [W * 0.2 * s, -0.1], [W * 0.27 * s, 0.06]], [0.12, 0.09, 0.03]);
  pen.blob(skin, [[-0.44, 0.2], [-0.5, -0.3], [-0.3, -0.72], [0, -0.86], [0.3, -0.72], [0.5, -0.3], [0.44, 0.2], [0, 0.34]]);
  for (const s of [-1, 1]) {
    pen.ball(stage.gold, s * 0.2, -0.1, 0.14);
    pen.disc(look.ink, s * 0.19, -0.08, 0.065, 0.085);
  }
  pen.arc(look.ink, 0.045, 0, 0.08, 0.13, 0.2, Math.PI - 0.2);
  for (const [x, y] of [[-0.2, -0.5], [0.06, -0.62], [0.26, -0.44]]) pen.disc(dots, x, y, 0.07);
}

// scheme-mode: semantic — sheets of paper from bg and pale tones, foregrounds for coasts, signs and people
export const pirateAtlasQuarrel: PatternGenerator = {
  name: 'pirate-atlas-quarrel',
  displayName: 'Pirate Atlas Quarrel',
  description:
    'An atlas drawn by pirates who quarrel: each has drawn the island as he likes it, one with a dragon in the bath, one where all paths lead to his mother, a kraken holds the pages flat, and the sea is full of crossed-out routes.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const islandSize = getParam(options, paramDefs, 'islandSize');
    const routes = getParam(options, paramDefs, 'routes');
    const quarrel = getParam(options, paramDefs, 'quarrel');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.142, 26);
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const stage = stageFor(ctx, options, colors, unit, 0.026);
    const { pen, halfX, halfY, look, own: rollAt } = stage;
    const { ink, pale, night } = look;

    const W = 4.9;
    const H = 3.75;
    const [offX, offY] = [(slideX - 0.5) * W, (slideY - 0.5) * H];
    const table = ground(stage, 22, 34, 14, 36);
    pen.flat(table, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const order = orderOf(ISLANDS.length, first);
    const rows = placesIn(halfY, offY, H, H * 0.5 + 0.9);
    const shift = (row: number) => offX + wrap(row, 2) * W * 0.42;
    const colsOf = (row: number) => placesIn(halfX, shift(row), W, W * 0.5 + 0.9);
    const papers = [[40, 86], [190, 80], [96, 82], [18, 84], [226, 82], [52, 80]] as const;
    const paperOf = (row: number, i: number) => {
      const [hue, day] = papers[wrap(i + row * 2 + Math.floor(first * 6), papers.length)];
      return ground(stage, hue, day, 24 + (day - 80) * 1.4, 34);
    };
    const line = night ? pale : ink;
    /** The height at which the good route crosses a border */
    const portAt = (row: number, i: number) => -0.55 + rollAt(2, row, i, 3)[0] * 0.75;
    const dashes = (points: readonly Dot[], color: string, width: number, step = 0.2) => {
      const band = bandOf(points, points.map(() => 0.1));
      const count = Math.max(2, Math.round(band.long / step));
      for (let k = 0; k < count; k++) pen.line(color, width, band.at((k + 0.2) / count, 0), band.at((k + 0.72) / count, 0));
    };

    for (const row of rows) for (const i of colsOf(row)) {
      const [x, y] = [shift(row) + i * W, offY + row * H];
      const island = ISLANDS[order[wrap(i + row * 3, ISLANDS.length)]];
      const paper = paperOf(row, i);
      const [hw, hh] = [W / 2 + 0.05, H / 2 + 0.05];
      pen.at(x, y, 1, (p) => {
        // The sheet, with a worn edge
        const edge: Dot[] = [];
        const side = (from: Dot, to: Dot, n: number, k: number) => {
          for (let j = 0; j < n; j++) {
            const bump = BUMPS[(j * 3 + k + wrap(i, 7)) % 7] * 0.9;
            edge.push([mix(from[0], to[0], j / n) + (from[0] === to[0] ? bump : 0), mix(from[1], to[1], j / n) + (from[1] === to[1] ? bump : 0)]);
          }
        };
        side([-hw, -hh], [hw, -hh], 9, 0);
        side([hw, -hh], [hw, hh], 7, 2);
        side([hw, hh], [-hw, hh], 9, 4);
        side([-hw, hh], [-hw, -hh], 7, 5);
        p.poly(withAlpha(ink, 0.3), edge.map(([a, b]): Dot => [a + 0.07, b + 0.1]), 0);
        p.poly(lerpColor(paper, pale, night ? 0.1 : 0.45), edge);
        p.box(paper, -hw + 0.2, -hh + 0.2, hw * 2 - 0.4, hh * 2 - 0.4, 0.05, 0.02);
        for (const s of [-1, 1]) p.line(lerpColor(paper, line, 0.16), 0.02, [s * W * 0.17, -hh + 0.2], [s * W * 0.17, hh - 0.2]);
        p.line(lerpColor(paper, line, 0.16), 0.02, [-hw + 0.2, 0], [hw - 0.2, 0]);
        // Waves
        for (let k = 0; k < 9; k++) {
          const [wx, wy] = [-1.95 + ((k * 5 + wrap(i, 3)) % 9) * 0.48, -1.5 + k * 0.37];
          p.curve(lerpColor(paper, stage.blue, 0.5), 0.028, [[wx - 0.14, wy], [wx - 0.07, wy - 0.06], [wx, wy], [wx + 0.07, wy - 0.06], [wx + 0.14, wy]]);
        }
        const land = distinct(paper, [ground(stage, island.hue, 70, 48, 52), ground(stage, wrap(island.hue + 30, 360), 58, 60, 56)], 45);
        const isle: Isle = { stage, land, line, n: i * 5 + row * 3 };
        p.at(0, -0.14, islandSize, (q) => {
          for (const [width, blend] of [[0.42, 0.14], [0.22, 0.32]] as const) for (const part of island.parts) q.stroke(lerpColor(paper, stage.blue, blend), width, (c) => traceSmooth(c, coast(part)));
          for (const part of island.parts) {
            q.form(land, (c) => traceSmooth(c, coast(part)));
            q.stroke(line, 0.045, (c) => traceSmooth(c, coast(part)));
          }
          island.draw(q, isle);
        });
      });
    }

    // The good routes run on over all sheets of a row
    for (const row of rows) for (const i of colsOf(row)) {
      const own = rollAt(12, row, i, 1);
      const [x, y] = [shift(row) + i * W, offY + row * H];
      const under = wrap(i + row, 2) === 0 ? 1 : -1;
      const good = stage.red;
      const way: Dot[] = [[-W / 2, portAt(row, i)], [-1.75 * islandSize, 0.55 * under], [-0.8, 1.12 * under * (under > 0 ? 1 : 1.14)], [0.8, 1.12 * under * (under > 0 ? 1 : 1.14)], [1.75 * islandSize, 0.55 * under], [W / 2, portAt(row, i + 1)]];
      dashes(way.map(([a, b]): Dot => [x + a, y + b]), good, 0.06);
      // The other ones have been crossed out
      const false1: Dot[][] = [
        [[-1.9, -1.5], [-1.5, -1.42], [-1.2, -1.15 * 1.1], [-1.65, -1.0], [-1.95, -0.7]],
        [[1.0, -1.45], [1.45, -1.55], [1.9, -1.3], [1.95, -0.8]],
        [[-1.0, 1.45], [-0.4, 1.28], [0.1, 1.5], [0.7, 1.36], [1.0, 1.5]],
      ];
      for (const [k, points] of false1.entries()) {
        if (own[k] > routes) continue;
        const color = stage.at(i + k);
        dashes(points.map(([a, b]): Dot => [x + a, y + b]), distinct(paperOf(row, i), [color, line], 80), 0.04, 0.15);
        const [cx, cy] = points[Math.floor(points.length / 2)];
        crossOut(pen, line, x + cx, y + cy, 0.17);
      }
      const sea = lerpColor(paperOf(row, i), stage.blue, 0.75);
      if (own[4] < 0.75) pen.at(x + 1.05, y + 1.12 * under * (under > 0 ? 1.05 : 1.2), 0.78, (p) => sail(p, stage, stage.on(sea, i)), 0.05, own[5] < 0.4);
      else pen.at(x + 0.9, y + 1.12 * under * 1.1, 0.8, (p) => whale(p, stage, sea));
      if (own[6] < 0.75 && (under < 0 || own[0] > routes)) pen.at(x - 1.35, y - 1.12 * under, 0.6, (p) => own[7] < 0.6 ? whale(p, stage, sea) : drawFish(p, stage, sea, light(look, sea, 0.5), i), 0, own[8] < 0.5);
    }

    // They stand on both sides of the borders
    for (const row of rows) for (const i of [...colsOf(row), colsOf(row).length + (colsOf(row)[0] ?? 0)]) {
      const own = rollAt(5, row, i, 2);
      const [x, y] = [shift(row) + (i - 0.5) * W, offY + row * H + H * 0.36];
      const n = i * 7 + row * 5;
      if (own[0] > quarrel) continue;
      for (const s of [-1, 1]) {
        const paper = paperOf(row, s < 0 ? i - 1 : i);
        pen.at(x + s * (0.42 + own[1] * 0.06), y + s * 0.04, 1, (p) => pirate(p, stage, n * 2 + (s > 0 ? 1 : 0), i * 2 + row * 3 + (s > 0 ? 1 : 0) + Math.floor(first * 20), 0.98, s > 0, paper));
        if (own[s > 0 ? 2 : 3] < 0.6) grumble(pen, stage, distinct(pale, [stage.red, ink], 70), x + s * 0.3, y - 1.3 - (s > 0 ? 0.12 : 0), n + (s > 0 ? 1 : 0));
      }
    }
    // Where three sheets meet
    for (const row of rows) for (const i of colsOf(row)) {
      if (wrap(i * 2 + row * 3, 5) !== 1) continue;
      pen.at(shift(row) + i * W, offY + (row + 0.5) * H, 1, (p) => kraken(p, stage, stage.tint(318, night ? 56 : 48, 46), W, H));
    }
    ctx.restore();
  },
};
