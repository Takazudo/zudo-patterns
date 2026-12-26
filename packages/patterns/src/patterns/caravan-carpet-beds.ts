import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'carpetSize', label: 'Carpet Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'sleepers', label: 'Sleepers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'courtyard', label: 'Courtyard (arches, lamps, shoes)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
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
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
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

/** The first colour that is easy to tell from `base`, by hue or by brightness */
function distinct(base: string, candidates: readonly string[], far = 105): string {
  const [r, g, b] = hexToRgb(base);
  const distance = (color: string) => {
    const [r2, g2, b2] = hexToRgb(color);
    return Math.hypot(r - r2, g - g2, b - b2);
  };
  return candidates.find((color) => distance(color) >= far) ?? contrastingColor(base, candidates);
}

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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top';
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
  legs: 'trousers' | 'shorts' | 'skirt' | 'robe' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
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
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

/** Hair and hats behind, face, hair and hats in front. The head has a radius of one. */
function drawHead(pen: Pen, { skin, hair, style, hat, hatColor }: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor'>, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawHead(other, { skin, hair, style, hat, hatColor }, 1, mood), 0, true);
    return;
  }
  const { look } = pen;
  const front = face === 0;
  const under = hat === 'baker' || hat === 'helmet' || hat === 'turban';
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
  else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
}

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  if (pen.pixel < 26) return drawTinyPerson(pen, wear, pose);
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
    }, point ? shin : shin + (front ? toe * 0.5 : 0), !point && toe > 0 ? false : !point);
  };

  if (extra.back) pen.at(neck[0], neck[1], 1, extra.back, axis);
  arm(0);
  leg(0);
  leg(1);
  if (wear.legs === 'skirt' || wear.legs === 'robe') {
    // The hem swings with the knees
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.228, 0.222, legs[i]));
    const [a, b] = knees[0][0] < knees[1][0] ? [knees[0], knees[1]] : [knees[1], knees[0]];
    const drop = wear.legs === 'robe' ? Math.max(feet[0][1], feet[1][1]) - 0.055 : Math.max(a[1], b[1], hip[1] + 0.1) + 0.02;
    const spread = wear.legs === 'robe' ? [a[0], b[0], feet[0][0], feet[1][0]] : [a[0], b[0]];
    const [x0, x1] = [Math.min(...spread) - 0.05 - (build - 1) * 0.06, Math.max(...spread) + 0.05 + (build - 1) * 0.06].map((x, i) => (i ? Math.max(x, hip[0] + 0.13 * build) : Math.min(x, hip[0] - 0.13 * build)));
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
    drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

type Area = readonly [number, number, number, number];

/** A person only some pixels tall */
function drawTinyPerson(pen: Pen, wear: Wear, { hip, neck, hands, feet }: Pose) {
  const under = wear.legs === 'bare' ? wear.skin : wear.low;
  for (const i of [0, 1]) pen.line(under, 0.09, hip, feet[i]);
  if (wear.legs === 'robe' || wear.legs === 'skirt') pen.facet(wear.low, [hip[0] - 0.06, hip[1] - 0.05], [hip[0] + 0.06, hip[1] - 0.05], [Math.max(feet[0][0], feet[1][0]) + 0.06, feet[1][1] - 0.08], [Math.min(feet[0][0], feet[1][0]) - 0.06, feet[0][1] - 0.08]);
  pen.line(wear.top, 0.19, between(neck, hip, 0.2), between(neck, hip, 0.9));
  for (const i of [0, 1]) pen.line(wear.top, 0.075, between(neck, hip, 0.15), hands[i]);
  const size = wear.child ? 0.13 : 0.11;
  const far = Math.hypot(neck[0] - hip[0], neck[1] - hip[1]) || 1;
  const [x, y] = [neck[0] + ((neck[0] - hip[0]) / far) * size, neck[1] + ((neck[1] - hip[1]) / far) * size];
  pen.disc(wear.hat === 'none' ? wear.hair : wear.hatColor, x, y - size * 0.3, size * 1.1);
  pen.disc(wear.skin, x, y + size * 0.15, size * 0.85, size * 0.8);
}

const STANCES = {
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.98], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.28, -0.96]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  walk: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.16, -0.54], [-0.12, -0.5]], feet: [[-0.17, -0.02], [0.15, 0]] },
  carry: { hip: [0, -0.46], neck: [-0.02, -0.78], hands: [[0.25, -0.62], [0.27, -0.58]], feet: [[-0.13, 0], [0.12, 0]] },
  lift: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.12, -1.1], [0.12, -1.1]], feet: [[-0.1, 0], [0.1, 0]], face: 0 },
  reach: { hip: [-0.02, -0.46], neck: [0.03, -0.78], hands: [[0.16, -1.05], [0.24, -1]], feet: [[-0.11, 0], [0.08, 0]], arms: [-1, -1] },
  sit: { hip: [-0.08, -0.3], neck: [-0.08, -0.62], hands: [[0.16, -0.42], [0.18, -0.4]], feet: [[0.17, 0], [0.22, 0]], legs: [-1, -1] },
  squat: { hip: [-0.06, -0.16], neck: [0.02, -0.46], hands: [[0.26, -0.24], [0.28, -0.2]], feet: [[0, 0], [0.08, 0]] },
  kneel: { hip: [-0.1, -0.18], neck: [-0.05, -0.5], hands: [[0.17, -0.3], [0.2, -0.27]], feet: [[-0.2, -0.03], [-0.17, 0]], legs: [-1, -1] },
  floor: { hip: [-0.08, -0.08], neck: [-0.1, -0.4], hands: [[0.12, -0.24], [0.16, -0.2]], feet: [[0.2, 0], [0.32, 0]], legs: [-1, -1] },
  bow: { hip: [-0.08, -0.46], neck: [0.17, -0.62], hands: [[0.32, -0.32], [0.34, -0.28]], feet: [[-0.1, 0], [0.08, 0]] },
  leap: { hip: [0, -0.46], neck: [0.12, -0.74], hands: [[-0.18, -0.86], [0.42, -0.86]], feet: [[-0.36, -0.36], [0.34, -0.2]], arms: [-1, -1], mood: 'open' },
  dance: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[-0.26, -0.9], [0.24, -1.02]], feet: [[-0.04, 0], [0.24, -0.2]], face: 0, mood: 'laugh', legs: [1, -1] },
  akimbo: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.5], [0.1, -0.5]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'puff' },
  balance: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.33, -0.8], [0.33, -0.8]], feet: [[-0.05, 0], [0.12, 0]], face: 1 },
  climb: { hip: [-0.06, -0.42], neck: [0, -0.74], hands: [[0.14, -1], [0.16, -0.78]], feet: [[0.1, -0.16], [0.08, 0]] },
  lie: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.5], [0.12, -0.6]], feet: [[-0.05, 0], [0.06, -0.02]], face: 0, mood: 'sleep' },
  curl: { hip: [-0.05, -0.42], neck: [-0.02, -0.74], hands: [[0.14, -0.72], [0.17, -0.66]], feet: [[0.02, -0.1], [0.08, -0.06]], face: 1, mood: 'sleep' },
  sprawl: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.28, -0.94], [0.3, -0.72]], feet: [[-0.2, -0.02], [0.2, -0.08]], face: 0, mood: 'sleep' },
} satisfies Record<string, Pose>;

type Stance = keyof typeof STANCES;

interface Role extends Partial<Wear> {
  /** What lies behind, so that the clothes stand out */
  behind?: string;
  colors?: readonly string[];
  turn?: number;
  mirror?: boolean;
  mood?: Mood;
  face?: -1 | 0 | 1;
  extra?: Extras;
}

/** One person with clothes of their own; what the role names wins */
function who(pen: Pen, rand: Rand, x: number, y: number, size: number, stance: Stance | Pose, role: Role = {}): Wear {
  const { behind = pen.look.bg, colors, turn = 0, mirror, mood, face, extra, ...own } = role;
  const wear = wearOf(pen.look, rand, behind, colors);
  Object.assign(wear, own);
  const pose: Pose = typeof stance === 'string' ? STANCES[stance] : stance;
  pen.at(x, y, wear.child ? size * 0.72 : size, (p) => drawPerson(p, wear, { ...pose, ...(mood && { mood }), ...(face !== undefined && { face }) }, extra), turn, mirror, 0.036);
  return wear;
}

type Weave = 'stripes' | 'bands' | 'checks' | 'dots' | 'diamonds' | 'zigzag' | 'scales' | 'triangles' | 'stars' | 'squares' | 'waves' | 'tartan' | 'flowers' | 'bricks' | 'steps' | 'eyes';
const WEAVES: readonly Weave[] = ['zigzag', 'diamonds', 'stripes', 'checks', 'scales', 'stars', 'triangles', 'dots', 'squares', 'waves', 'flowers', 'tartan', 'steps', 'eyes', 'bricks', 'bands'];

/** Fills an area with a woven or printed pattern. Clip it to the shape of the cloth. */
function weave(pen: Pen, kind: Weave, [x0, y0, x1, y1]: Area, base: string, second: string, third: string, step: number) {
  const { ctx } = pen;
  const s = Math.max(step, 5 / pen.pixel);
  pen.flat(base, x0, y0, x1 - x0, y1 - y0);
  const [cols, rows] = [Math.ceil((x1 - x0) / s), Math.ceil((y1 - y0) / s)];
  const cells = (color: string, draw: (x: number, y: number, i: number, j: number) => void, test: (i: number, j: number) => boolean = () => true) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let j = 0; j < rows; j++) for (let i = -1; i <= cols; i++) if (test(i, j)) draw(x0 + (i + 0.5) * s, y0 + (j + 0.5) * s, i, j);
    ctx.fill();
  };
  const odd = (i: number, j: number) => (i + j) % 2 === 0;
  const shape = (x: number, y: number, ...points: Dot[]) => {
    points.forEach(([dx, dy], i) => (i ? ctx.lineTo(x + dx * s, y + dy * s) : ctx.moveTo(x + dx * s, y + dy * s)));
    ctx.closePath();
  };
  const round = (x: number, y: number, r: number) => {
    ctx.moveTo(x + r * s, y);
    ctx.arc(x, y, r * s, 0, TAU);
  };
  if (kind === 'stripes') for (let i = 0; i < cols; i++) pen.flat(i % 3 ? second : third, x0 + (i + 0.25) * s, y0, s * (i % 3 ? 0.5 : 0.22), y1 - y0);
  else if (kind === 'bands') for (let j = 0; j < rows; j++) pen.flat(j % 3 ? second : third, x0, y0 + (j + 0.25) * s, x1 - x0, s * (j % 3 ? 0.5 : 0.22));
  else if (kind === 'checks') {
    cells(second, (x, y) => ctx.rect(x - s / 2, y - s / 2, s, s), odd);
    cells(third, (x, y) => round(x, y, 0.17), odd);
  } else if (kind === 'dots') cells(second, (x, y, i) => round(x, y, i % 2 ? 0.3 : 0.17));
  else if (kind === 'diamonds') {
    cells(second, (x, y) => shape(x, y, [0, -0.95], [0.95, 0], [0, 0.95], [-0.95, 0]), (i, j) => odd(i, j) && j % 2 === 0);
    cells(third, (x, y) => shape(x, y, [0, -0.45], [0.45, 0], [0, 0.45], [-0.45, 0]), (i, j) => odd(i, j) && j % 2 === 0);
    cells(third, (x, y) => shape(x, y, [0, -0.3], [0.3, 0], [0, 0.3], [-0.3, 0]), (i, j) => odd(i, j) && j % 2 !== 0);
  } else if (kind === 'zigzag' || kind === 'waves') for (let j = -1; j <= rows; j++) pen.stroke(j % 2 ? second : third, s * (j % 2 ? 0.4 : 0.22), (c) => {
    for (let i = -1; i <= cols + 1; i++) {
      const [x, y] = [x0 + i * s, y0 + (j + (i % 2 ? 0.25 : 0.8)) * s];
      if (i < 0) c.moveTo(x, y);
      else if (kind === 'zigzag') c.lineTo(x, y);
      else c.bezierCurveTo(x - s / 2, y0 + (j + (i % 2 ? 0.8 : 0.25)) * s, x - s / 2, y, x, y);
    }
  });
  else if (kind === 'scales') for (let j = 0; j <= rows * 2 + 1; j++) for (let i = -1; i <= cols; i++) {
    const [x, y] = [x0 + (i + (j % 2 ? 0.5 : 0)) * s, y0 + j * s * 0.5];
    pen.disc(third, x, y, s * 0.52);
    pen.disc(j % 4 < 2 ? second : base, x, y, s * 0.4);
    if (pen.pixel * s > 12) pen.disc(third, x, y, s * 0.18);
  }
  else if (kind === 'triangles') {
    cells(second, (x, y) => shape(x, y, [-0.5, 0.5], [0, -0.5], [0.5, 0.5]));
    cells(third, (x, y) => shape(x, y, [-0.18, 0.5], [0, 0.12], [0.18, 0.5]));
  } else if (kind === 'stars') {
    const star = (r: number, inner: number): Dot[] => Array.from({ length: 16 }, (_, k) => polar(k % 2 ? inner : r, (k / 16) * TAU));
    cells(second, (x, y) => shape(x, y, ...star(0.98, 0.7)), (i, j) => i % 2 === 0 && j % 2 === 0);
    cells(third, (x, y) => shape(x, y, ...star(0.52, 0.32)), (i, j) => i % 2 === 0 && j % 2 === 0);
    cells(second, (x, y) => shape(x, y, [0, -0.4], [0.4, 0], [0, 0.4], [-0.4, 0]), (i, j) => i % 2 !== 0 && j % 2 !== 0);
  } else if (kind === 'squares') {
    cells(second, (x, y) => ctx.rect(x - s * 0.8, y - s * 0.8, s * 1.6, s * 1.6), (i, j) => i % 2 === 0 && j % 2 === 0);
    cells(base, (x, y) => ctx.rect(x - s * 0.5, y - s * 0.5, s, s), (i, j) => i % 2 === 0 && j % 2 === 0);
    cells(third, (x, y) => ctx.rect(x - s * 0.26, y - s * 0.26, s * 0.52, s * 0.52), (i, j) => i % 2 === 0 && j % 2 === 0);
  } else if (kind === 'tartan') {
    for (let i = 0; i < cols; i += 2) pen.flat(withAlpha(second, 0.6), x0 + i * s, y0, s, y1 - y0);
    for (let j = 0; j < rows; j += 2) pen.flat(withAlpha(second, 0.6), x0, y0 + j * s, x1 - x0, s);
    for (let i = 1; i < cols; i += 2) pen.flat(third, x0 + (i + 0.42) * s, y0, s * 0.16, y1 - y0);
    for (let j = 1; j < rows; j += 2) pen.flat(third, x0, y0 + (j + 0.42) * s, x1 - x0, s * 0.16);
  } else if (kind === 'flowers') {
    cells(second, (x, y) => {
      for (let k = 0; k < 5; k++) round(x + Math.cos(k * 1.257) * s * 0.42, y + Math.sin(k * 1.257) * s * 0.42, 0.32);
    }, (i, j) => odd(i, j) && j % 2 === 0);
    cells(third, (x, y) => round(x, y, 0.26), (i, j) => odd(i, j) && j % 2 === 0);
    cells(third, (x, y) => round(x, y, 0.15), (i, j) => odd(i, j) && j % 2 !== 0);
  } else if (kind === 'bricks') cells(second, (x, y, _, j) => ctx.roundRect(x - s * 0.9 + (j % 2) * s, y - s * 0.38, s * 1.8, s * 0.76, s * 0.12), (i) => i % 2 === 0);
  else if (kind === 'steps') {
    cells(second, (x, y) => {
      ctx.rect(x - s, y - s * 0.34, s * 2, s * 0.68);
      ctx.rect(x - s * 0.34, y - s, s * 0.68, s * 2);
    }, (i, j) => (i + j) % 4 === 0 && j % 2 === 0);
    cells(third, (x, y) => ctx.rect(x - s * 0.3, y - s * 0.3, s * 0.6, s * 0.6), (i, j) => (i + j) % 4 === 0 && j % 2 === 0);
    cells(third, (x, y) => ctx.rect(x - s * 0.4, y - s * 0.4, s * 0.8, s * 0.8), (i, j) => Math.abs(i + j) % 4 === 2 && j % 2 === 0);
  } else if (kind === 'eyes') {
    cells(second, (x, y) => {
      ctx.moveTo(x + s * 0.95, y);
      ctx.ellipse(x, y, s * 0.95, s * 0.46, 0, 0, TAU);
    }, (i, j) => odd(i, j));
    cells(third, (x, y) => round(x, y, 0.27), (i, j) => odd(i, j));
  }
}

/** Three colours for one cloth that can be told apart: base, figure and small figure */
function clothColors(look: Look, colors: readonly string[], roll: number, behind?: string): [string, string, string] {
  const from = Math.floor(roll * colors.length);
  const turned = [...colors.slice(from), ...colors.slice(0, from)];
  const base = behind ? distinct(behind, [...turned, look.pale, look.ink], 70) : turned[0];
  const second = distinct(base, [...(roll * 7.3 % 1 < 0.4 ? [look.pale] : []), ...turned.slice(1), look.pale, look.ink], 110);
  const third = distinct(second, [...turned.slice(2), look.pale, look.ink].filter((color) => color !== base), 90);
  return [base, second, third];
}

/** The whole numbers from the first to the last place of a row that can show */
function span(from: number, to: number, step: number, shift: number, margin = 1): number[] {
  const first = Math.floor((from - shift) / step) - margin;
  const last = Math.ceil((to - shift) / step) + margin;
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
}

/** Runs through all of `list` in a seeded order before anything comes back, along a row and from row to row */
function dealer(rand: Rand, count: number): (serial: number) => number {
  const order = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return (serial) => order[wrap(serial, count)];
}

/** A cat that sits, one unit tall, from the front */
function sittingCat(pen: Pen, color: string, mark: string, mood: 'calm' | 'sleep' = 'calm') {
  const { look } = pen;
  const dark = distinct(color, [look.ink, look.pale], 110);
  pen.limb(color, [[0.2, -0.06], [0.46, -0.06], [0.44, -0.36]], [0.055, 0.055, 0.04]);
  pen.blob(color, [[-0.26, 0], [-0.27, -0.26], [-0.15, -0.55], [0.15, -0.55], [0.27, -0.26], [0.26, 0]]);
  pen.disc(mark, 0, -0.22, 0.1, 0.17);
  for (const s of [-1, 1]) pen.poly(color, [[s * 0.23, -0.68], [s * 0.24, -1], [s * 0.05, -0.86]]);
  pen.ball(color, 0, -0.68, 0.26, 0.215);
  for (const s of [-1, 1]) {
    if (mood === 'sleep') pen.arc(dark, 0.025, s * 0.1, -0.71, 0.045, 0.1 * Math.PI, 0.9 * Math.PI);
    else pen.disc(dark, s * 0.1, -0.7, 0.03, 0.04);
    pen.line(dark, 0.012, [s * 0.12, -0.61], [s * 0.3, -0.63]);
    pen.disc(color, s * 0.09, -0.03, 0.07, 0.04);
  }
  pen.poly(mark, [[-0.03, -0.64], [0.03, -0.64], [0, -0.6]], 0.01);
}

interface Inn {
  look: Look;
  floor: string;
  wall: string;
  cloths: string[];
  gold: string;
  lamp: string;
  camel: string;
  wood: string;
}
type Trio = readonly [string, string, string];

// ── Carpets. The middle is (0, 0). ─────────

/** Straight ornament of a field: figures around the middle, or a net over all of it */
const FIELDS: readonly ((pen: Pen, w: number, h: number, colors: Trio) => void)[] = [
  (pen, w, h, [, b, c]) => {
    // Three eight-pointed stars, each in the next
    for (const y of [-h / 3, 0, h / 3]) for (const [r, color] of [[0.62, b], [0.46, c], [0.3, b], [0.14, c]] as const) {
      const s = w * r * 0.78;
      pen.at(0, y, 1, (p) => {
        for (const turn of [0, Math.PI / 4]) p.at(0, 0, 1, (q) => q.flat(color, -s / 1.41, -s / 1.41, s * 1.41, s * 1.41), turn);
      });
    }
    for (const y of [-h / 2, -h / 6, h / 6, h / 2]) for (const x of [-w / 2, w / 2]) pen.facet(c, [x - w * 0.16, y], [x, y - w * 0.16], [x + w * 0.16, y], [x, y + w * 0.16]);
  },
  (pen, w, h, [, b, c]) => {
    // Diamonds in diamonds
    for (const [k, color] of [[1, b], [0.82, c], [0.64, b], [0.42, c], [0.2, b]] as const) pen.facet(color, [0, -h * 0.5 * k], [w * 0.5 * k, 0], [0, h * 0.5 * k], [-w * 0.5 * k, 0]);
    for (const x of [-1, 1]) for (const y of [-1, 1]) pen.facet(c, [x * w * 0.5, y * h * 0.5], [x * w * 0.5, y * h * 0.26], [x * w * 0.22, y * h * 0.5]);
  },
  (pen, w, h, colors) => weave(pen, 'zigzag', [-w / 2, -h / 2, w / 2, h / 2], ...colors, w / 6),
  (pen, w, h, [, b, c]) => {
    // Stepped medallions
    for (const y of [-h / 4, h / 4]) for (const [k, color] of [[1, b], [0.66, c], [0.33, b]] as const) for (const [sx, sy] of [[0.46, 0.09], [0.34, 0.15], [0.2, 0.21]]) pen.flat(color, -w * sx * k, y - h * sy * k, w * sx * 2 * k, h * sy * 2 * k);
    for (const x of [-0.42, 0.42]) for (const y of [-0.46, 0, 0.46]) pen.flat(c, w * x - w * 0.06, h * y - w * 0.06, w * 0.12, w * 0.12);
  },
  (pen, w, h, colors) => weave(pen, 'stars', [-w / 2, -h / 2, w / 2, h / 2], ...colors, w / 5),
  (pen, w, h, [, b, c]) => {
    // Six-sided cells
    const r = w / 4.2;
    for (let j = -3; j <= 3; j++) for (let i = -2; i <= 2; i++) {
      const [x, y] = [(i + (wrap(j, 2) ? 0.5 : 0)) * r * 1.74, j * r * 1.5];
      if (Math.abs(y) > h / 2 + r) continue;
      for (const [k, color] of [[0.92, wrap(i + j, 2) ? b : c], [0.5, wrap(i + j, 2) ? c : b]] as const) pen.facet(color, ...Array.from({ length: 6 }, (_, n) => polar(r * k, (n + 0.5) * (TAU / 6), x, y)));
    }
  },
  (pen, w, h, colors) => weave(pen, 'steps', [-w / 2, -h / 2, w / 2, h / 2], ...colors, w / 7),
  (pen, w, h, [, b, c]) => {
    // Frames of teeth around a lozenge
    for (const [k, color] of [[0.98, b], [0.78, c], [0.58, b]] as const) {
      const [hw, hh] = [(w / 2) * k, (h / 2) * k];
      pen.facet(color, [-hw, -hh + hw * 0.5], [-hw * 0.5, -hh], [hw * 0.5, -hh], [hw, -hh + hw * 0.5], [hw, hh - hw * 0.5], [hw * 0.5, hh], [-hw * 0.5, hh], [-hw, hh - hw * 0.5]);
    }
    for (let i = 0; i < 5; i++) pen.facet(c, [-w * 0.16, (i - 2) * h * 0.12], [0, (i - 2.45) * h * 0.12], [w * 0.16, (i - 2) * h * 0.12], [0, (i - 1.55) * h * 0.12]);
  },
  (pen, w, h, colors) => weave(pen, 'triangles', [-w / 2, -h / 2, w / 2, h / 2], ...colors, w / 5),
  (pen, w, h, colors) => weave(pen, 'diamonds', [-w / 2, -h / 2, w / 2, h / 2], ...colors, w / 6),
  (pen, w, h, [, b, c]) => {
    // Stripes that meet in the middle
    for (let i = 7; i > 0; i--) {
      const k = i / 7;
      pen.facet(i % 2 ? b : c, [-w / 2, -h * k * 0.62], [0, -h * k * 0.62 + w * 0.36], [w / 2, -h * k * 0.62], [w / 2, h * k * 0.62], [0, h * k * 0.62 - w * 0.36], [-w / 2, h * k * 0.62]);
    }
  },
  (pen, w, h, colors) => weave(pen, 'eyes', [-w / 2, -h / 2, w / 2, h / 2], ...colors, w / 4),
];
const BORDERS: readonly Weave[] = ['triangles', 'checks', 'diamonds', 'zigzag', 'squares', 'dots'];

function carpet(pen: Pen, inn: Inn, w: number, h: number, kind: number, tint: number) {
  const { look, cloths } = inn;
  const colors = clothColors(look, cloths, tint, inn.floor);
  const [a, b, c] = colors;
  const wool = lerpColor(look.pale, inn.camel, 0.3);
  const n = Math.max(6, Math.round(w / 0.045));
  for (const s of [-1, 1]) for (let i = 0; i <= n; i++) {
    const x = -w / 2 + 0.012 + ((w - 0.024) * i) / n;
    pen.line(contrastRatio(wool, inn.floor) > 1.35 ? wool : deep(look, wool, 0.5), 0.013, [x, (s * h) / 2], [x + (i % 2 ? 0.008 : -0.006), s * (h / 2 + 0.05)]);
  }
  pen.box(b, -w / 2, -h / 2, w, h, 0.005);
  const edge = w * 0.13;
  pen.clip((g) => g.rect(-w / 2, -h / 2, w, h), () => {
    weave(pen, pick(BORDERS, (kind * 0.37 + tint) % 1), [-w / 2, -h / 2, w / 2, h / 2], b, c, a, edge);
    pen.flat(c, -w / 2 + edge, -h / 2 + edge, w - edge * 2, h - edge * 2);
    const [fw, fh] = [w - edge * 2 - 0.03, h - edge * 2 - 0.03];
    pen.clip((g) => g.rect(-fw / 2, -fh / 2, fw, fh), () => {
      pen.flat(a, -fw / 2, -fh / 2, fw, fh);
      FIELDS[wrap(kind, FIELDS.length)](pen, fw, fh, colors);
    });
  });
}

// ── Sleepers. They lie on a carpet with its middle at (0, 0). ─────────

function pillow(pen: Pen, inn: Inn, tint: number, y = -0.36) {
  const [a, b, c] = clothColors(inn.look, inn.cloths, tint);
  const trace = (g: Ctx) => traceSmooth(g, [[-0.17, y - 0.07], [0, y - 0.085], [0.17, y - 0.07], [0.155, y], [0.17, y + 0.07], [0, y + 0.085], [-0.17, y + 0.07], [-0.155, y]]);
  pen.form(a, trace);
  pen.clip(trace, () => weave(pen, 'bands', [-0.2, y - 0.1, 0.2, y + 0.1], a, b, c, 0.05));
}

function blanket(pen: Pen, inn: Inn, tint: number, kind: number, w = 0.36, from = -0.1, to = 0.4) {
  const [a, b, c] = clothColors(inn.look, inn.cloths, tint);
  const trace = (g: Ctx) => traceSmooth(g, [[-w / 2, from + 0.02], [0, from - 0.015], [w / 2, from + 0.02], [w / 2 + 0.03, (from + to) / 2], [w / 2, to], [0.02, to + 0.02], [-w / 2, to], [-w / 2 - 0.025, (from + to) / 2]]);
  pen.form(a, trace);
  pen.clip(trace, () => {
    weave(pen, pick(WEAVES, (kind * 0.31) % 1), [-w / 2 - 0.04, from - 0.03, w / 2 + 0.04, to + 0.03], a, b, c, 0.065);
    pen.flat(b, -w / 2 - 0.04, from - 0.03, w + 0.08, 0.075);
  });
}

/** A plain sheet, so that a sleeper does not get lost in the ornament */
function bedSheet(pen: Pen, inn: Inn, x = 0, w = 0.32) {
  const linen = lerpColor(inn.look.pale, inn.camel, 0.16);
  pen.blob(linen, [[x - w / 2, -0.33], [x, -0.36], [x + w / 2, -0.33], [x + w / 2 - 0.015, 0], [x + w / 2 + 0.01, 0.35], [x, 0.33], [x - w / 2 - 0.01, 0.35], [x - w / 2 + 0.012, 0]]);
  for (const [dx, y] of [[-0.3, -0.1], [0.32, 0.2], [-0.24, 0.34]]) pen.line(deep(inn.look, linen, 0.2), 0.008, [x + w * dx, y - 0.05], [x + w * dx * 1.15, y + 0.05]);
}

function sleeper(pen: Pen, inn: Inn, rand: Rand, x: number, y: number, stance: Stance | Pose, role: Role = {}, size = 0.8) {
  const [legRoll, hatRoll] = rolls(rand, 2);
  who(pen, rand, x, y, size, stance, {
    colors: inn.cloths,
    behind: inn.floor,
    legs: legRoll < 0.45 ? 'robe' : 'trousers',
    hat: hatRoll < 0.25 ? 'turban' : hatRoll < 0.35 ? 'scarf' : 'none',
    sleeve: 0.95,
    ...role,
  });
}

/** The camel sleeps on its side of the yard, which is two carpets wide */
function camel(pen: Pen, inn: Inn, tint: number) {
  const { look, camel: fur } = inn;
  const dark = deep(look, fur, 0.35);
  pen.limb(dark, [[0.4, -0.02], [0.62, 0.02], [0.6, 0.1]], [0.05, 0.03, 0.012]);
  for (const [x, w] of [[-0.24, 0.3], [0.3, 0.3]]) pen.limb(dark, [[x, 0.14], [x - w, 0.25], [x + 0.02, 0.29]], [0.085, 0.055, 0.045]);
  pen.blob(fur, [[-0.46, 0.06], [-0.38, -0.12], [-0.2, -0.18], [-0.05, -0.4], [0.08, -0.42], [0.2, -0.2], [0.42, -0.12], [0.5, 0.08], [0.4, 0.27], [0, 0.31], [-0.36, 0.27]]);
  pen.limb(fur, [[-0.34, 0.06], [-0.52, 0.1], [-0.62, -0.04], [-0.6, -0.24]], [0.14, 0.09, 0.072, 0.07]);
  for (const [x, w] of [[-0.12, 0.26], [0.36, 0.26]]) pen.limb(fur, [[x, 0.2], [x - w, 0.31], [x + 0.04, 0.35]], [0.09, 0.055, 0.045]);
  // Head
  pen.ball(dark, -0.52, -0.36, 0.035, 0.05, 0.6);
  pen.blob(fur, [[-0.5, -0.32], [-0.6, -0.38], [-0.74, -0.34], [-0.9, -0.28], [-0.92, -0.19], [-0.82, -0.16], [-0.66, -0.18], [-0.54, -0.2]]);
  pen.disc(dark, -0.57, -0.39, 0.055, 0.035);
  pen.arc(look.ink, 0.014, -0.7, -0.285, 0.035, 0.1 * Math.PI, 0.9 * Math.PI);
  for (const k of [-0.02, 0.01, 0.035]) pen.line(look.ink, 0.008, [-0.7 + k, -0.252], [-0.705 + k * 1.3, -0.232]);
  pen.disc(look.ink, -0.89, -0.25, 0.009);
  pen.curve(look.ink, 0.01, [[-0.9, -0.2], [-0.84, -0.195], [-0.78, -0.21]]);
  // Saddle cloth
  const [a, b, c] = clothColors(look, inn.cloths, tint, fur);
  const trace = (g: Ctx) => traceSmooth(g, [[-0.2, -0.18], [-0.05, -0.41], [0.08, -0.43], [0.2, -0.21], [0.25, 0.1], [0.02, 0.14], [-0.22, 0.1]]);
  pen.form(a, trace);
  pen.clip(trace, () => weave(pen, 'diamonds', [-0.26, -0.45, 0.28, 0.16], a, b, c, 0.075));
  for (let i = 0; i < 6; i++) {
    const x = -0.2 + i * 0.085;
    pen.line(b, 0.014, [x, 0.11], [x, 0.17]);
    pen.disc(b, x, 0.18, 0.018);
  }
}

const coin = (pen: Pen, inn: Inn, x: number, y: number) => {
  pen.ball(inn.gold, x, y, 0.036, 0.03, 0, 0.007);
  pen.disc(deep(inn.look, inn.gold, 0.25), x, y, 0.016, 0.012);
};

function snore(pen: Pen, inn: Inn, x: number, y: number, way = 1) {
  const color = distinct(inn.floor, [inn.look.pale, inn.look.ink], 90);
  for (const [i, r] of [0.018, 0.028, 0.042].entries()) pen.arc(color, 0.012, x + way * i * 0.07, y - i * 0.075, r, 0, TAU);
}

/** Two carpets at a time. `spots` are their middles. */
type Party = (pen: Pen, inn: Inn, rand: Rand, spots: readonly [number, number], kind: number, full: boolean, size: number) => void;

const PARTIES: readonly Party[] = [
  (pen, inn, rand, [a, b], kind, _full, size) => {
    // One camel, two carpets
    pen.at((a + b) / 2 + 0.17, 0.04, 0.95 * size, (p) => camel(p, inn, rand()));
    pen.at(b + 0.14, -0.35, 0.3, (p) => sittingCat(p, inn.look.pale, inn.camel, 'sleep'));
    snore(pen, inn, a - 0.1, -0.36);
    void kind;
  },
  (pen, inn, rand, [a, b], kind, full) => {
    // A bed of money is hard
    pen.blob(inn.gold, [[a - 0.26, -0.24], [a, -0.32], [a + 0.27, -0.22], [a + 0.24, 0.2], [a + 0.26, 0.4], [a, 0.45], [a - 0.25, 0.4], [a - 0.22, 0.1]]);
    for (let i = 0; i < 26; i++) {
      const [r, s] = rolls(rand, 2);
      coin(pen, inn, a + (r - 0.5) * 0.5, -0.24 + s * 0.64);
    }
    sleeper(pen, inn, rand, a, 0.44, { ...STANCES.sprawl, hands: [[-0.16, -0.5], [0.17, -0.52]], mood: 'puff' }, { hat: 'turban', legs: 'robe', style: 6, build: 1.5 });
    for (const [x, y] of [[-0.2, -0.3], [0.22, 0.1], [0.05, 0.42], [-0.17, 0.34]]) coin(pen, inn, a + x, y);
    if (full) {
      pen.at(b, 0, 1, (p) => {
        pillow(p, inn, (0.2 + kind * 0.13) % 1);
        sleeper(p, inn, rand, 0, 0.42, 'lie');
        blanket(p, inn, (kind * 0.41) % 1, kind);
      });
    }
  },
  (pen, inn, rand, [a, b], kind, full) => {
    // The storyteller has told himself to sleep
    const { look } = inn;
    bedSheet(pen, inn, a, 0.36);
    sleeper(pen, inn, rand, a, 0.32, { hip: [0, -0.16], neck: [0.02, -0.5], hands: [[-0.14, -0.14], [0.15, -0.14]], feet: [[0.17, -0.02], [-0.17, -0.02]], legs: [-1, 1], face: 0, mood: 'sleep', nod: 0.3 }, { hair: lerpColor(look.pale, look.ink, 0.1), style: 6, hat: 'turban', legs: 'trousers', build: 1.3 }, 0.92);
    pen.poly(look.pale, [[a - 0.15, 0.1], [a, 0.13], [a + 0.15, 0.1], [a + 0.17, 0.27], [a, 0.3], [a - 0.17, 0.27]]);
    pen.line(look.ink, 0.01, [a, 0.13], [a, 0.3]);
    for (const s of [-1, 1]) for (const k of [0, 1, 2]) pen.line(lerpColor(look.ink, look.pale, 0.3), 0.009, [a + s * 0.035, 0.165 + k * 0.035], [a + s * 0.125, 0.15 + k * 0.035]);
    snore(pen, inn, a + 0.2, -0.38);
    bedSheet(pen, inn, b, 0.4);
    for (const [i, x] of (full ? [-0.14, 0.14] : [0]).entries()) {
      sleeper(pen, inn, rand, b + x * 0.75, 0.16 + i * 0.16, 'curl', { child: true, hat: 'none', legs: 'trousers', mirror: i > 0, turn: (i ? -1 : 1) * 0.25 }, 0.82);
    }
    void kind;
  },
  (pen, inn, rand, [a, b], kind, full, size) => {
    // The boy flies a little. His carpet lifts off, its shadow stays.
    const { look } = inn;
    pen.at(b + 0.02, -0.12, size * 1.05, (p) => {
      carpet(p, inn, 0.62, 0.98, kind + 5, (kind * 0.27 + 0.5) % 1);
      bedSheet(p, inn, 0, 0.34);
      sleeper(p, inn, rand, 0, 0.36, 'sprawl', { child: true, hat: 'none', legs: 'trousers', mood: 'laugh' }, 1.05);
    }, 0.16);
    for (const [x, y] of [[-0.42, 0.3], [0.44, 0.36]]) for (const k of [0, 0.06]) pen.arc(distinct(inn.floor, [look.pale, look.ink], 80), 0.014, b + x, y + k, 0.1, 0.2 * Math.PI, 0.8 * Math.PI);
    pen.at(a, 0, 1, (p) => {
      bedSheet(p, inn);
      pillow(p, inn, (kind * 0.17) % 1);
      sleeper(p, inn, rand, 0, 0.42, full ? 'sprawl' : 'lie', { build: 1.3 });
    });
  },
  (pen, inn, rand, [a, b], kind, full) => {
    // One has all of the blanket
    pen.at(a, 0, 1, (p) => {
      pillow(p, inn, (kind * 0.23) % 1);
      sleeper(p, inn, rand, 0.02, 0.42, 'lie', { style: 1 });
      blanket(p, inn, (kind * 0.31 + 0.3) % 1, kind + 2, 0.5, -0.12, 0.44);
    });
    pen.at(b, 0, 1, (p) => {
      bedSheet(p, inn);
      pillow(p, inn, (kind * 0.47) % 1);
      sleeper(p, inn, rand, 0, 0.4, { ...STANCES.curl, hands: [[0.08, -0.6], [0.02, -0.56]], mood: 'puff' }, { mirror: true, legs: 'trousers' });
    });
    if (full) snore(pen, inn, a + 0.2, -0.42);
  },
  (pen, inn, rand, [a, b], kind, full) => {
    // The musicians, and an instrument that has its own place
    const { look, wood } = inn;
    pen.at(a, 0, 1, (p) => {
      bedSheet(p, inn);
      pillow(p, inn, (kind * 0.37 + 0.2) % 1);
      sleeper(p, inn, rand, 0, 0.42, 'sprawl', { style: 6 });
    });
    pen.at(b, 0.1, 1, (p) => {
      p.blob(wood, [[0, -0.12], [0.16, 0.02], [0.17, 0.2], [0, 0.31], [-0.17, 0.2], [-0.16, 0.02]]);
      p.disc(deep(look, wood, 0.6), 0, 0.1, 0.05);
      p.box(deep(look, wood, 0.4), -0.022, -0.4, 0.044, 0.34, 0.01);
      p.poly(deep(look, wood, 0.4), [[-0.03, -0.4], [0.03, -0.4], [0.14, -0.48], [0.09, -0.51]]);
      for (const x of [-0.012, 0, 0.012]) p.line(look.pale, 0.005, [x, -0.38], [x, 0.24]);
      p.flat(inn.gold, -0.07, 0.22, 0.14, 0.022);
    }, 0.14);
    if (full) pen.at(b + 0.17, 0.4, 0.3, (p) => sittingCat(p, look.ink, look.pale, 'calm'));
  },
  (pen, inn, rand, [a, b], kind, full) => {
    // Grandmother, the little ones, and all their cats
    const { look } = inn;
    pen.at(a, 0, 1, (p) => {
      bedSheet(p, inn);
      pillow(p, inn, (kind * 0.19 + 0.6) % 1);
      sleeper(p, inn, rand, -0.03, 0.42, 'lie', { hair: lerpColor(look.pale, look.ink, 0.12), style: 2, hat: 'none', legs: 'robe', build: 1.3 });
      p.at(0.17, 0.12, 0.3, (q) => sittingCat(q, inn.camel, look.pale, 'sleep'));
      if (full) p.at(-0.2, 0.36, 0.24, (q) => sittingCat(q, look.pale, inn.camel, 'sleep'));
    });
    for (const [i, x] of [-0.15, 0.15].entries()) pen.at(b + x, 0, 1, (p) => sleeper(p, inn, rand, 0, 0.16 + i * 0.12, i ? 'sprawl' : 'lie', { child: true, hat: 'none' }, 0.88));
    pen.at(b, 0, 1, (p) => blanket(p, inn, (kind * 0.29 + 0.1) % 1, kind + 4, 0.5, -0.02, 0.36));
  },
];

// ── The house around the yard ─────────

const archPath = (x: number, w: number, base: number, h: number) => (c: Ctx) => {
  c.moveTo(x - w / 2, base);
  c.lineTo(x - w / 2, base - h * 0.52);
  c.bezierCurveTo(x - w / 2, base - h * 0.8, x - w * 0.2, base - h * 0.86, x, base - h);
  c.bezierCurveTo(x + w * 0.2, base - h * 0.86, x + w / 2, base - h * 0.8, x + w / 2, base - h * 0.52);
  c.lineTo(x + w / 2, base);
  c.closePath();
};

function lamp(pen: Pen, inn: Inn, x: number, y: number, size: number, chain = 0) {
  const { gold } = inn;
  if (chain > 0) pen.line(gold, 0.01, [x, y - chain], [x, y - size]);
  pen.disc(withAlpha(inn.lamp, 0.28), x, y - size * 0.3, size * 1.7);
  pen.poly(inn.lamp, [[x - size * 0.32, y - size * 0.75], [x + size * 0.32, y - size * 0.75], [x + size * 0.46, y - size * 0.2], [x, y + size * 0.15], [x - size * 0.46, y - size * 0.2]]);
  for (const k of [-0.16, 0.16]) pen.line(gold, size * 0.08, [x + size * k, y - size * 0.7], [x + size * k * 1.4, y - size * 0.08]);
  pen.poly(gold, [[x - size * 0.4, y - size * 0.72], [x, y - size * 1.15], [x + size * 0.4, y - size * 0.72]]);
}

// scheme-mode: semantic — bg for walls and paving, foregrounds for carpets and clothes
export const caravanCarpetBeds: PatternGenerator = {
  name: 'caravan-carpet-beds',
  displayName: 'Caravan Carpet Beds',
  description:
    'At the caravan inn everyone sleeps on carpets, in rows: the camel has two, a merchant lies on his money and badly, the storyteller has put himself to sleep, a boy flies a little, and the cook counts feet for breakfast.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const carpetSize = getParam(options, paramDefs, 'carpetSize');
    const sleepers = getParam(options, paramDefs, 'sleepers');
    const courtyard = getParam(options, paramDefs, 'courtyard');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36, 62);
    const [slideX, slideY, fieldRoll] = rolls(forkRand(rand), 3);
    const partyOf = dealer(forkRand(rand), PARTIES.length);
    const fieldOf = dealer(forkRand(rand), FIELDS.length);
    const [partyAt, carpetAt, archAt] = [forkPlaces(rand), forkPlaces(rand), forkPlaces(rand)];

    const sand = look.single ? look.brights[0] : near(look, 34, 0.6);
    const inn: Inn = {
      look,
      floor: night ? toned(look, lerpColor(bg, sand, 0.25), 0.24) : lerpColor(bg, sand, 0.24),
      wall: night ? toned(look, lerpColor(bg, sand, 0.45), 0.42) : lerpColor(bg, sand, 0.52),
      cloths: look.brights.map((color) => toned(look, color, night ? 0.56 : 0.46)),
      gold: near(look, 46, 0.76),
      lamp: lerpColor(near(look, 48, 0.88), pale, 0.35),
      camel: look.single ? toned(look, look.brights[0], 0.7) : lerpColor(near(look, 30, 0.6), near(look, 44, 0.7), 0.4),
      wood: toned(look, near(look, 24, 0.5), 0.44),
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const pair = 1.46 * carpetSize;
    const high = 0.3 + courtyard * 0.36;
    const down = 1.24 * carpetSize + high + 0.16;
    const [offX, offY] = [(slideX - 0.5) * pair, (slideY - 0.5) * 0.7 + high * 0.4];
    /** The left end of an ornament with cells of this size, on the same grid in every frame */
    const from = (cell: number) => {
      const twice = Math.max(cell, 5 / unit) * 2;
      return offX + Math.floor((-halfX - 0.1 - offX) / twice) * twice;
    };
    const [stone, seam] = [inn.floor, lerpColor(inn.floor, night ? pale : ink, 0.12)];

    for (const row of span(-halfY, halfY, down, offY)) {
      const middle = offY + row * down;
      const top = middle - 0.6 * carpetSize - 0.1;
      if (top - high > halfY || middle + down < -halfY) continue;
      const shift = offX + wrap(row, 2) * pair * 0.5;
      // Paving of stars and crosses
      weave(pen, 'stars', [from(0.22), top - 0.02, halfX + 0.1, top + down - high + 0.02], stone, lerpColor(stone, seam, 0.6), seam, 0.22);
      // Arches
      const arch = 0.56;
      pen.box(inn.wall, -halfX - 0.1, top - high, halfX * 2 + 0.2, high);
      for (const i of span(-halfX, halfX, arch, shift)) {
        const x = shift + i * arch;
        const own = archAt(row, i);
        const [what, tint] = rolls(own, 2);
        pen.form(deep(look, inn.wall, 0.22), archPath(x, arch * 0.84, top, high * 0.92));
        const inside = archPath(x, arch * 0.66, top, high * 0.8);
        pen.form(night ? lerpColor(ink, inn.wall, 0.12) : lerpColor(inn.wall, ink, 0.72), inside);
        pen.clip(inside, () => {
          if (what < 0.3) lamp(pen, inn, x, top - high * 0.36, 0.1, high);
          else if (what < 0.62) {
            // The cook counts, others cannot sleep
            const cook = what < 0.46;
            who(pen, own, x, top + (high < 0.55 ? 0.16 : 0.07), 0.48, cook ? { ...STANCES.point, hands: [[-0.14, -0.5], [0.26, -0.8]], mood: 'open' } : STANCES.akimbo, {
              hat: cook ? 'baker' : 'turban', hatColor: cook ? pale : inn.gold, colors: inn.cloths, behind: ink, legs: 'robe',
              extra: { held: [null, cook ? (p) => {
                p.line(inn.gold, 0.03, [0, 0.06], [0.05, -0.2]);
                p.disc(inn.gold, 0.06, -0.22, 0.05);
              } : null] },
            });
          } else if (what < 0.82) {
            const [a, b, c] = clothColors(look, inn.cloths, tint, ink);
            for (const s of [-1, 1]) pen.clip((g) => {
              g.moveTo(x + s * arch * 0.36, top - high);
              g.quadraticCurveTo(x + s * 0.02, top - high * 0.5, x + s * arch * 0.22, top - high * 0.24);
              g.lineTo(x + s * arch * 0.24, top);
              g.lineTo(x + s * arch * 0.36, top);
              g.closePath();
            }, () => weave(pen, 'stripes', [x - arch, top - high, x + arch, top], a, b, c, 0.06));
          } else {
            // Bundles for tomorrow
            for (const [dx, r] of [[-0.08, 0.1], [0.09, 0.085]]) pen.ball(inn.cloths[Math.floor(tint * inn.cloths.length)], x + dx, top - r * 0.8, r, r * 0.86);
            lamp(pen, inn, x, top - high * 0.5, 0.07, high);
          }
        });
        const d = 0.035;
        pen.facet(inn.gold, [x + arch / 2, top - high * 0.72 - d], [x + arch / 2 + d, top - high * 0.72], [x + arch / 2, top - high * 0.72 + d], [x + arch / 2 - d, top - high * 0.72]);
      }
      const [a, b, c] = clothColors(look, inn.cloths, wrap(row * 0.31 + fieldRoll, 1), inn.wall);
      pen.clip((g) => g.rect(-halfX - 0.1, top - high - 0.04, halfX * 2 + 0.2, 0.09), () => weave(pen, 'triangles', [from(0.09), top - high - 0.04, halfX + 0.1, top - high + 0.05], a, b, c, 0.09));

      for (const col of span(-halfX, halfX, pair, shift)) {
        const x = shift + col * pair;
        const own = partyAt(row, col);
        const [there, full, side] = rolls(own, 3);
        const crew = forkRand(own);
        const kind = col * 2 + row * 5;
        const party = partyOf(col + row * 3);
        pen.at(x, middle, carpetSize, (yard) => {
          const spots = [-0.365, 0.365] as const;
          spots.forEach((spot, k) => {
            const [turn, tint, slip] = rolls(carpetAt(row, col, k), 3);
            const flying = party === 3 && k === 1 && there < sleepers + 0.05;
            yard.at(spot, 0.04 + (slip - 0.5) * 0.05, 1, (p) => {
              if (flying) p.flat(withAlpha(ink, 0.3), -0.29, -0.4, 0.6, 0.9, 0.02);
              else carpet(p, inn, 0.62, 1.04, fieldOf(kind + k), tint);
            }, (turn - 0.5) * 0.06);
            // Shoes wait at the end of the carpet
            if (slip < courtyard) for (const s of [-1, 1]) yard.at(spot + 0.16 + s * 0.035, 0.63, 1, (p) => {
              p.blob(inn.cloths[Math.floor(tint * inn.cloths.length)], [[-0.02, 0.05], [0.02, 0.05], [0.026, -0.01], [0, -0.055], [-0.026, -0.01]], 0.007);
              p.disc(look.ink, 0, 0.022, 0.012, 0.018);
            }, s * 0.12);
          });
          if (there < sleepers + 0.05) PARTIES[party](yard, inn, crew, spots, wrap(kind, 11) + 1, full < sleepers, 1);
          else yard.at(-0.365, 0, 1, (p) => {
            bedSheet(p, inn);
            pillow(p, inn, side);
            sleeper(p, inn, crew, 0, 0.42, 'sprawl');
          });
          if (side < courtyard) lamp(yard, inn, 0.73, 0.5, 0.11);
        });
      }
    }
    ctx.restore();
  },
};
