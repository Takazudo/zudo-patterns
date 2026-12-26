import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cakeSize', label: 'Cake Size', min: 0.8, max: 1.12, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'layers', label: 'Layers', min: 5, max: 11, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'expedition', label: 'Expedition', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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
  legs: 'trousers' | 'shorts' | 'skirt' | 'bare';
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
    drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── The cake ─────────

interface Cake {
  look: Look;
  line: string;
  cream: string;
  sponge: string;
  choco: string;
  jam: string;
  marzipan: string;
  nougat: string;
  jelly: string;
  wafer: string;
  gold: string;
  red: string;
  green: string;
  blue: string;
  brown: string;
  steel: string;
  cave: string;
  /** Strong colours, never empty */
  paints: string[];
}

type Trace = (c: Ctx) => void;
type Kind = 'sponge' | 'choco' | 'nougat' | 'marzipan' | 'cream' | 'jam' | 'jelly' | 'wafer';

interface Layer {
  kind: Kind;
  /** Depth of its upper side, 0 to 1 */
  from: number;
  to: number;
}

/** Keeps a colour of the palette as it is, unless it is very dark or very pale */
function vivid(look: Look, color: string): string {
  const level = Math.log(lightness(color) / lightness(look.ink)) / Math.max(0.05, Math.log(lightness(look.pale) / lightness(look.ink)));
  return level < 0.36 ? toned(look, color, 0.38) : level > 0.76 ? toned(look, color, 0.7) : color;
}

const THICK: readonly Kind[] = ['sponge', 'choco', 'nougat', 'sponge', 'choco', 'nougat'];
const THIN: readonly Kind[] = ['cream', 'jam', 'wafer', 'jelly', 'cream', 'jam'];

/** Thick and thin layers in turn. The marzipan with its mine always lies in the middle. */
function baked(count: number, luck: readonly number[]): Layer[] {
  const middle = Math.floor(count / 2) - (Math.floor(count / 2) % 2);
  const [a, b] = [Math.floor(luck[0] * 6), Math.floor(luck[1] * 6)];
  const kinds = Array.from({ length: count }, (_, i): Kind => (i === middle ? 'marzipan' : i % 2 ? THIN[(b + (i >> 1)) % 6] : THICK[(a + (i >> 1)) % 6]));
  const weights = kinds.map((_, i) => (i === middle ? 1.5 : i % 2 ? 0.42 + luck[2 + (i % 5)] * 0.22 : 0.95 + luck[2 + (i % 5)] * 0.4));
  const sum = weights.reduce((x, y) => x + y, 0);
  let at = 0;
  return kinds.map((kind, i) => {
    const from = at;
    at += weights[i] / sum;
    return { kind, from, to: at };
  });
}

/** Many small spots of one colour in a few paths */
function spots(pen: Pen, color: string, list: readonly (readonly [number, number, number, number, number])[]) {
  for (let i = 0; i < list.length; i += 150) pen.form(color, (c) => {
    for (const [x, y, rx, ry, turn] of list.slice(i, i + 150)) {
      c.moveTo(x + rx * Math.cos(turn), y + rx * Math.sin(turn));
      c.ellipse(x, y, rx, ry, turn, 0, TAU);
    }
  }, 0);
}

function dashes(pen: Pen, color: string, width: number, list: readonly (readonly [number, number, number, number])[]) {
  for (let i = 0; i < list.length; i += 150) pen.stroke(color, width, (c) => {
    for (const [x0, y0, x1, y1] of list.slice(i, i + 150)) {
      c.moveTo(x0, y0);
      c.lineTo(x1, y1);
    }
  });
}

/** What you see in the cut of each layer: pores, seeds, nuts */
function grain(pen: Pen, cake: Cake, kind: Kind, xs: Dot, top: (x: number) => number, base: (x: number) => number, luckAt: (i: number, j: number) => Rand) {
  const { choco, sponge, cream, nougat, line, gold, brown, jam, jelly, marzipan, wafer } = cake;
  const pitch = kind === 'jam' || kind === 'jelly' ? 0.13 : kind === 'nougat' ? 0.17 : 0.125;
  const dark: [number, number, number, number, number][] = [];
  const pale: [number, number, number, number, number][] = [];
  const lines: [number, number, number, number][] = [];
  for (let i = Math.floor(xs[0] / pitch); i <= Math.ceil(xs[1] / pitch); i++) {
    const x0 = i * pitch;
    if (kind === 'wafer') {
      lines.push([x0, top(x0) + 0.02, x0, base(x0) - 0.01]);
      lines.push([x0 + pitch / 2, top(x0 + pitch / 2) + 0.02, x0 + pitch / 2, base(x0 + pitch / 2) - 0.01]);
      continue;
    }
    const own = luckAt(i, 0);
    for (let j = 0; j < 9; j++) {
      const [a, b, size, which] = rolls(own, 4);
      const x = x0 + (a - 0.5) * pitch * 0.9;
      const y = top(x) + 0.045 + (j + b * 0.7) * pitch * 0.8;
      if (y > base(x) - 0.035) continue;
      if (kind === 'sponge' || kind === 'choco') {
        const r = 0.009 + size * size * 0.026;
        (which < 0.76 ? dark : pale).push([x, y, r * 1.35, r * 0.85, (a - 0.5) * 0.9]);
      } else if (kind === 'nougat') dark.push([x, y, 0.036 + size * 0.02, 0.022 + size * 0.01, b * 3]);
      else if (kind === 'marzipan') lines.push([x, y, x + 0.035, y - 0.03]);
      else if (kind === 'jam') dark.push([x, y, 0.011, 0.007, b * 3]);
      else if (kind === 'jelly') pale.push([x, y, 0.01 + size * 0.014, 0.01 + size * 0.014, 0]);
      else if (which < 0.3) dark.push([x, y, 0.024, 0.008, (a - 0.5) * 0.6]);
    }
  }
  const under = { sponge, choco, nougat, marzipan, cream, jam, jelly, wafer }[kind];
  if (kind === 'nougat') {
    spots(pen, lerpColor(brown, line, 0.4), dark.map(([x, y, a, b, t]) => [x, y, a + 0.009, b + 0.009, t]));
    spots(pen, lerpColor(brown, gold, 0.35), dark);
  } else if (dark.length) spots(pen, kind === 'jam' ? gold : lerpColor(under, kind === 'cream' ? sponge : line, kind === 'choco' ? 0.42 : kind === 'cream' ? 0.4 : 0.3), dark);
  if (pale.length) spots(pen, lerpColor(under, cream, kind === 'choco' ? 0.34 : 0.55), pale);
  if (lines.length) dashes(pen, lerpColor(under, line, kind === 'wafer' ? 0.46 : 0.3), kind === 'wafer' ? 0.014 : 0.013, lines);
}

// ── Finds in the layers, about one unit wide ─────────

const FINDS: readonly ((pen: Pen, cake: Cake) => void)[] = [
  (pen, { red, green, cream }) => { // Two cherries
    for (const s of [-1, 1]) pen.curve(green, 0.07, [[s * 0.24, 0.02], [s * 0.1, -0.26], [0.04, -0.5]]);
    pen.ball(green, 0.2, -0.5, 0.2, 0.09, 0.2, 0.05);
    for (const s of [-1, 1]) {
      pen.ball(red, s * 0.26, 0.2, 0.25, 0.25, 0, 0.06);
      pen.disc(cream, s * 0.26 - 0.09, 0.1, 0.05, 0.07, 0.6);
    }
  },
  (pen, { gold, brown, cream, line }) => { // A cinnamon roll, as old as the sea
    pen.ball(gold, 0, 0, 0.48, 0.44, 0, 0.06);
    pen.curve(brown, 0.085, Array.from({ length: 26 }, (_, i) => polar(0.04 + i * 0.0145, i * 0.62)));
    for (let i = 0; i < 9; i++) pen.line(withAlpha(line, 0.4), 0.026, polar(0.38, i * 0.7), polar(0.46, i * 0.7));
    pen.ball(gold, 0.38, 0.3, 0.17, 0.11, 0.7, 0.05);
    pen.disc(cream, -0.18, -0.24, 0.07, 0.035, -0.6);
  },
  (pen, { brown, gold, cream, line }) => { // A gingerbread man, well preserved
    const tan = lerpColor(brown, gold, 0.45);
    pen.limb(tan, [[-0.4, -0.12], [0, -0.04], [0.42, -0.16]], [0.1, 0.12, 0.1], 0.06);
    pen.limb(tan, [[0, -0.02], [0, 0.2]], [0.16, 0.16], 0.06);
    for (const s of [-1, 1]) pen.limb(tan, [[s * 0.06, 0.16], [s * 0.2, 0.46]], [0.12, 0.1], 0.06);
    pen.ball(tan, 0, -0.32, 0.2, 0.19, 0, 0.06);
    pen.limb(tan, [[0, -0.04], [0, 0.18]], [0.13, 0.14], 0);
    for (const s of [-1, 1]) {
      pen.disc(line, s * 0.07, -0.35, 0.026);
      pen.line(cream, 0.034, [s * 0.32, -0.2], [s * 0.36, -0.06]);
      pen.line(cream, 0.034, [s * 0.1, 0.4], [s * 0.26, 0.34]);
    }
    pen.arc(cream, 0.03, 0, -0.31, 0.08, 0.3, Math.PI - 0.3);
    for (const y of [-0.06, 0.08]) pen.disc(cream, 0, y, 0.032);
  },
  (pen, { gold, red, cream }) => { // Half an orange
    const half: Trace = (c) => {
      c.arc(0, -0.16, 0.48, 0, Math.PI);
      c.closePath();
    };
    pen.form(lerpColor(gold, red, 0.42), half, 0.06);
    pen.form(cream, (c) => {
      c.arc(0, -0.15, 0.4, 0, Math.PI);
      c.closePath();
    }, 0);
    for (let i = 0; i < 5; i++) pen.form(lerpColor(gold, red, 0.3), (c) => {
      const a = (i / 5) * Math.PI;
      const [x, y] = polar(0.045, a + 0.31, 0, -0.14);
      c.moveTo(x, y);
      c.arc(x, y, 0.32, a + 0.05, a + 0.58);
      c.closePath();
    }, 0);
  },
  (pen, { cream, line }) => { // The bones of a fish cracker
    pen.line(line, 0.13, [-0.36, 0], [0.34, 0]);
    for (let i = 0; i < 4; i++) pen.line(line, 0.11, [-0.14 + i * 0.13, -0.2 + i * 0.03], [-0.08 + i * 0.13, 0], [-0.14 + i * 0.13, 0.2 - i * 0.03]);
    pen.line(cream, 0.07, [-0.36, 0], [0.34, 0]);
    for (let i = 0; i < 4; i++) pen.line(cream, 0.055, [-0.14 + i * 0.13, -0.2 + i * 0.03], [-0.08 + i * 0.13, 0], [-0.14 + i * 0.13, 0.2 - i * 0.03]);
    pen.poly(cream, [[0.32, 0], [0.5, -0.17], [0.46, 0], [0.5, 0.17]], 0.05);
    pen.form(cream, (c) => {
      c.moveTo(-0.52, 0.02);
      c.quadraticCurveTo(-0.38, -0.24, -0.2, -0.13);
      c.lineTo(-0.2, 0.14);
      c.quadraticCurveTo(-0.38, 0.22, -0.52, 0.02);
    }, 0.05);
    pen.disc(line, -0.35, -0.02, 0.035);
  },
  (pen, { red, green, gold }) => { // A strawberry
    pen.form(red, (c) => {
      c.moveTo(0, 0.5);
      c.bezierCurveTo(-0.3, 0.36, -0.5, 0, -0.32, -0.22);
      c.quadraticCurveTo(0, -0.34, 0.32, -0.22);
      c.bezierCurveTo(0.5, 0, 0.3, 0.36, 0, 0.5);
    }, 0.06);
    for (const [x, y] of [[-0.2, -0.04], [0.02, -0.08], [0.22, -0.02], [-0.1, 0.14], [0.12, 0.14], [0, 0.32]]) pen.disc(gold, x, y, 0.026, 0.04);
    for (const a of [-2.6, -2.1, -1.57, -1.04, -0.54]) pen.limb(green, [[0, -0.24], polar(0.26, a, 0, -0.24)], [0.05, 0.02], 0.04);
  },
];

// ── The expedition ─────────

const POSES = {
  pick: { hip: [-0.02, -0.45], neck: [0.05, -0.76], hands: [[0.14, -1.0], [0.24, -0.9]], feet: [[-0.13, 0], [0.12, 0]] },
  push: { hip: [-0.1, -0.42], neck: [0.08, -0.7], hands: [[0.31, -0.6], [0.33, -0.52]], feet: [[-0.3, -0.02], [-0.02, 0]], nod: -0.2 },
  look: { hip: [-0.06, -0.45], neck: [0.09, -0.73], hands: [[-0.04, -0.46], [0.28, -0.78]], feet: [[-0.12, 0], [0.06, 0]], nod: 0.1 },
  hang: { hip: [0, -0.42], neck: [0.0, -0.74], hands: [[0.03, -1.03], [0.26, -0.74]], feet: [[0.2, -0.16], [0.24, -0.26]], nod: -0.05 },
  brush: { hip: [-0.06, -0.28], neck: [0.08, -0.56], hands: [[0.24, -0.34], [0.3, -0.28]], feet: [[-0.12, 0], [0.12, 0]], nod: 0.25 },
  sleep: { hip: [0.3, -0.07], neck: [-0.02, -0.09], hands: [[0.14, -0.12], [0.18, -0.1]], feet: [[0.68, -0.04], [0.7, -0.03]], mood: 'sleep' },
  row: { hip: [0, -0.16], neck: [-0.08, -0.47], hands: [[0.17, -0.34], [0.2, -0.3]], feet: [[0.26, -0.06], [0.3, -0.05]] },
  point: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.5], [0.3, -0.84]], feet: [[-0.08, 0], [0.08, 0]] },
  map: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.14, -0.62], [0.22, -0.58]], feet: [[-0.07, 0], [0.08, 0]], nod: 0.15 },
  taste: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.5], [0.17, -0.85]], feet: [[-0.08, 0], [0.08, 0]], mood: 'laugh' },
  crank: { hip: [-0.03, -0.45], neck: [0.05, -0.76], hands: [[0.28, -0.62], [0.32, -0.52]], feet: [[-0.16, 0], [0.1, 0]] },
  ears: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.13, -0.9], [0.13, -0.9]], feet: [[-0.08, 0], [0.08, 0]], face: 0, arms: [-1, 1] },
  climb: { hip: [-0.03, -0.42], neck: [0.02, -0.74], hands: [[0.17, -0.94], [0.17, -0.78]], feet: [[0.14, 0], [0.11, -0.13]], nod: -0.15 },
  drive: { hip: [0, -0.24], neck: [0, -0.56], hands: [[0.18, -0.44], [0.2, -0.4]], feet: [[0.2, 0], [0.24, 0]] },
} satisfies Record<string, Pose>;

interface Crewman {
  mirror?: boolean;
  held?: Extras['held'];
  size?: number;
  mood?: Mood;
  hat?: Hat;
}

interface Dig {
  /** The ground of the scene is y = 0 */
  pen: Pen;
  cake: Cake;
  person(x: number, y: number, pose: keyof typeof POSES, more?: Crewman): void;
}

function fork(pen: Pen, cake: Cake, long = 0.6) {
  // Held in the middle, prongs up
  const w = long * 0.14;
  pen.line(cake.line, long * 0.1, [0, long * 0.5], [0, -long * 0.2]);
  pen.line(cake.steel, long * 0.055, [0, long * 0.5], [0, -long * 0.2]);
  pen.form(cake.steel, (c) => {
    c.moveTo(-long * 0.02, -long * 0.14);
    c.quadraticCurveTo(-w, -long * 0.18, -w, -long * 0.3);
    c.lineTo(-w, -long * 0.52);
    for (const i of [-1, 0, 1]) {
      c.lineTo(i * w * 0.66 - w * 0.14, -long * 0.5);
      c.lineTo(i * w * 0.66 - w * 0.1, -long * 0.33);
      c.lineTo(i * w * 0.66 + w * 0.16, -long * 0.33);
      c.lineTo(i * w * 0.66 + w * 0.2, -long * 0.52);
    }
    c.lineTo(w, -long * 0.3);
    c.quadraticCurveTo(w, -long * 0.18, long * 0.02, -long * 0.14);
    c.closePath();
  }, 0.014);
}

function hammer(pen: Pen, cake: Cake) {
  pen.line(cake.line, 0.052, [0, 0.12], [0, -0.17]);
  pen.line(cake.brown, 0.028, [0, 0.12], [0, -0.17]);
  pen.poly(cake.steel, [[-0.07, -0.21], [0.05, -0.21], [0.14, -0.16], [0.05, -0.13], [-0.07, -0.13]], 0.016);
}

function pickaxe(pen: Pen, cake: Cake) {
  pen.line(cake.line, 0.052, [-0.14, 0.18], [0.1, -0.2]);
  pen.line(cake.brown, 0.028, [-0.14, 0.18], [0.1, -0.2]);
  pen.form(cake.steel, (c) => {
    c.moveTo(-0.1, -0.31);
    c.quadraticCurveTo(0.12, -0.32, 0.26, -0.06);
    c.quadraticCurveTo(0.1, -0.2, -0.1, -0.31);
  }, 0.02);
}

function magnifier(pen: Pen, cake: Cake) {
  pen.line(cake.line, 0.05, [0, 0], [0.04, -0.08]);
  pen.ball(lerpColor(cake.blue, cake.cream, 0.7), 0.08, -0.17, 0.1, 0.1, 0, 0.03);
  pen.arc(cake.gold, 0.022, 0.08, -0.17, 0.1, 0, TAU);
  pen.arc(cake.cream, 0.018, 0.08, -0.17, 0.06, 3.4, 4.6);
}

/** Room in the cake with crumbs on its edge */
function hollow(pen: Pen, cake: Cake, w: number, h: number, floor = 0): Trace {
  const trace: Trace = (c) => traceSmooth(c, [[-w, floor], [-w * 1.02, -h * 0.5], [-w * 0.72, -h * 0.94], [-w * 0.2, -h * 1.04], [w * 0.34, -h * 0.98], [w * 0.8, -h * 0.9], [w * 1.03, -h * 0.42], [w * 0.98, floor], [w * 0.4, floor + 0.035], [-w * 0.4, floor + 0.035]]);
  pen.form(cake.cave, trace, 0.05, lerpColor(cake.cream, cake.sponge, 0.35));
  pen.stroke(cake.line, 0.018, trace);
  return trace;
}

function lamp(pen: Pen, cake: Cake, x: number, y: number) {
  pen.disc(withAlpha(cake.gold, 0.2), x, y, 0.17);
  pen.disc(withAlpha(cake.gold, 0.28), x, y, 0.1);
  pen.line(cake.line, 0.014, [x, y - 0.12], [x, y - 0.03]);
  pen.ball(cake.gold, x, y, 0.034, 0.04, 0, 0.014);
}

function ladder(pen: Pen, cake: Cake, x: number, y0: number, y1: number) {
  const count = Math.round(Math.abs(y1 - y0) / 0.09);
  const tan = lerpColor(cake.sponge, cake.brown, 0.3);
  for (let i = 0; i < count; i++) {
    const y = mix(y0, y1, (i + 0.5) / count);
    pen.line(cake.line, 0.036, [x - 0.06, y], [x + 0.06, y]);
    pen.line(tan, 0.018, [x - 0.06, y], [x + 0.06, y]);
  }
  for (const s of [-1, 1]) {
    pen.line(cake.line, 0.044, [x + s * 0.065, y0], [x + s * 0.065, y1]);
    pen.line(tan, 0.024, [x + s * 0.065, y0], [x + s * 0.065, y1]);
  }
}

const crumb = (pen: Pen, cake: Cake, x: number, y: number, r: number, color = cake.sponge) => pen.blob(color, [[x - r, y], [x - r * 0.5, y - r * 0.9], [x + r * 0.6, y - r * 0.8], [x + r, y - r * 0.1], [x + r * 0.5, y + r * 0.3], [x - r * 0.6, y + r * 0.3]], 0.014);

/** Scenes inside the cake, a bit more than one unit wide and half a unit high */
const DIGS: readonly ((dig: Dig) => void)[] = [
  ({ pen, cake, person }) => { // The marzipan mine
    const room = hollow(pen, cake, 0.68, 0.54);
    pen.clip(room, () => {
      for (const x of [-0.42, 0.12, 0.56]) {
        pen.line(cake.line, 0.05, [x, 0.02], [x, -0.5]);
        pen.line(cake.brown, 0.028, [x, 0.02], [x, -0.5]);
      }
      pen.line(cake.line, 0.05, [-0.6, -0.47], [0.64, -0.47]);
      pen.line(cake.brown, 0.028, [-0.6, -0.47], [0.64, -0.47]);
    });
    lamp(pen, cake, -0.14, -0.38);
    pen.line(cake.line, 0.016, [-0.66, 0.0], [0.66, 0.0]);
    person(-0.44, 0, 'push');
    pen.at(-0.02, 0, 1, (p) => {
      for (const [x, y, r] of [[-0.1, -0.24, 0.07], [0.02, -0.27, 0.08], [0.12, -0.24, 0.06]]) crumb(p, cake, x, y, r, cake.marzipan);
      p.poly(cake.red, [[-0.21, -0.25], [0.21, -0.25], [0.15, -0.07], [-0.15, -0.07]], 0.02);
      for (const x of [-0.1, 0.1]) p.ball(cake.steel, x, -0.045, 0.048, 0.048, 0, 0.018);
    });
    person(0.38, 0, 'pick', { held: [null, (p) => pickaxe(p, cake)] });
  },
  ({ pen, cake, person }) => { // On a rope beside a find, with a hammer
    pen.line(cake.line, 0.026, [0.012, -0.44], [0.012, -1.5]);
    pen.line(cake.cream, 0.013, [0.012, -0.44], [0.012, -1.5]);
    pen.at(0.32, -0.3, 0.38, (p) => FINDS[0](p, cake));
    person(0, 0.04, 'hang', { held: [null, (p) => hammer(p, cake)] });
    for (const [x, y] of [[0.14, -0.05], [0.22, 0.02], [0.17, 0.09]]) pen.disc(cake.cream, x, y, 0.012);
  },
  ({ pen, cake, person }) => { // A very old gingerbread man
    pen.at(0.22, -0.26, 0.56, (p) => FINDS[2](p, cake), 0.16);
    pen.box(lerpColor(cake.sponge, cake.brown, 0.35), -0.5, 0, 1.0, 0.045, 0.01, 0.018);
    for (const x of [-0.4, 0.4]) pen.poly(cake.brown, [[x - 0.03, 0.045], [x + 0.03, 0.045], [x, 0.14]], 0.016);
    person(-0.24, 0, 'look', { held: [null, (p) => magnifier(p, cake)] });
  },
  ({ pen, cake, person }) => { // A lake of jam
    const room = hollow(pen, cake, 0.66, 0.56);
    pen.clip(room, () => {
      for (const [x, h] of [[-0.44, 0.14], [-0.24, 0.09], [0.3, 0.13], [0.48, 0.1]]) pen.poly(cake.cream, [[x - 0.05, -0.6], [x + 0.05, -0.6], [x, -0.48 + h]], 0.012);
      pen.flat(cake.jam, -0.8, -0.13, 1.6, 0.3);
      pen.line(lerpColor(cake.jam, cake.cream, 0.55), 0.016, [-0.7, -0.128], [0.7, -0.128]);
      for (const [x, y] of [[-0.42, -0.07], [0.44, -0.08], [0.3, -0.02]]) pen.line(lerpColor(cake.jam, cake.cream, 0.45), 0.014, [x - 0.05, y], [x + 0.05, y]);
    });
    lamp(pen, cake, 0.4, -0.36);
    person(-0.02, -0.1, 'row', { hat: 'straw' });
    pen.form(cake.gold, (c) => {
      c.moveTo(-0.27, -0.19);
      c.lineTo(0.29, -0.19);
      c.quadraticCurveTo(0.24, -0.06, 0.12, -0.06);
      c.lineTo(-0.12, -0.06);
      c.quadraticCurveTo(-0.24, -0.06, -0.27, -0.19);
    }, 0.018);
    pen.line(cake.line, 0.034, [0.1, -0.23], [-0.12, -0.02]);
    pen.line(cake.cream, 0.018, [0.1, -0.23], [-0.12, -0.02]);
  },
  ({ pen, cake }) => { // A mole at home
    hollow(pen, cake, 0.46, 0.4);
    lamp(pen, cake, 0.26, -0.22);
    const fur = lerpColor(cake.line, cake.brown, 0.4);
    pen.ball(cake.cream, -0.24, -0.06, 0.12, 0.06, 0, 0.016);
    pen.ball(fur, 0.02, -0.12, 0.2, 0.12, 0, 0.018);
    pen.ball(fur, -0.18, -0.13, 0.1, 0.085, 0, 0.018);
    pen.disc(cake.red, -0.275, -0.115, 0.024);
    pen.arc(cake.cream, 0.012, -0.2, -0.15, 0.022, 0.1, Math.PI - 0.1);
    pen.box(cake.blue, -0.06, -0.21, 0.3, 0.22, [0.1, 0.1, 0.02, 0.02], 0.018);
    for (const [x, y] of [[0.02, -0.13], [0.12, -0.08], [0.17, -0.16], [0.04, -0.04]]) pen.disc(cake.cream, x, y, 0.016);
    pen.poly(cake.red, [[-0.22, -0.2], [-0.08, -0.2], [-0.02, -0.33]], 0.016);
    pen.disc(cake.cream, -0.02, -0.33, 0.026);
  },
  ({ pen, cake, person }) => { // A digger with a spoon
    const room = hollow(pen, cake, 0.7, 0.54);
    pen.clip(room, () => {
      for (const [x, r] of [[0.48, 0.12], [0.6, 0.18], [0.36, 0.07]]) crumb(pen, cake, x, -0.02, r, cake.sponge);
    });
    pen.at(-0.2, 0, 1, (p) => {
      p.box(cake.steel, -0.26, -0.1, 0.46, 0.1, 0.05, 0.02);
      for (const x of [-0.19, -0.03, 0.13]) p.disc(cake.line, x, -0.05, 0.026);
      p.box(cake.gold, -0.24, -0.24, 0.42, 0.15, 0.03, 0.02);
      for (const [a, b] of [[[0.16, -0.2], [0.34, -0.44]], [[0.34, -0.44], [0.52, -0.2]]] as const) {
        p.line(cake.line, 0.066, a, b);
        p.line(cake.gold, 0.036, a, b);
      }
      p.ball(cake.steel, 0.56, -0.14, 0.095, 0.06, 0.9, 0.02);
      p.disc(cake.line, 0.34, -0.44, 0.02);
      p.line(cake.line, 0.03, [-0.2, -0.24], [-0.2, -0.36]);
    });
    person(-0.24, -0.2, 'drive', { size: 0.86 });
    pen.box(cake.gold, -0.42, -0.22, 0.36, 0.1, 0.02, 0.018);
  },
  ({ pen, cake, person }) => { // Two with one opinion each
    hollow(pen, cake, 0.52, 0.56);
    lamp(pen, cake, 0.02, -0.46);
    person(-0.25, 0, 'map', { mood: 'open' });
    person(0.27, 0, 'point', { mirror: true, mood: 'puff' });
    pen.poly(cake.cream, [[-0.19, -0.36], [-0.03, -0.32], [0.06, -0.36], [0.06, -0.2], [-0.03, -0.16], [-0.19, -0.2]], 0.016);
    for (const [y, color] of [[-0.31, cake.jam], [-0.27, cake.green], [-0.23, cake.brown]] as const) pen.curve(color, 0.018, [[-0.17, y], [-0.09, y + 0.026], [-0.03, y + 0.02], [0.04, y]]);
  },
  ({ pen, cake, person }) => { // Bones of a biscuit dinosaur, brushed free
    pen.at(0.18, -0.2, 1, (p) => {
      const bone = lerpColor(cake.cream, cake.gold, 0.18);
      p.blob(lerpColor(cake.cave, cake.choco, 0.4), [[-0.36, 0.1], [-0.34, -0.16], [-0.06, -0.24], [0.3, -0.22], [0.44, 0.0], [0.3, 0.17], [-0.1, 0.18]], 0.014);
      const spine: Dot[] = [[-0.24, -0.07], [-0.12, -0.1], [0.02, -0.12], [0.16, -0.1], [0.27, -0.02], [0.35, 0.08]];
      p.curve(cake.line, 0.05, spine);
      for (let i = 0; i < 4; i++) p.curve(cake.line, 0.038, [[-0.06 + i * 0.065, -0.11], [-0.1 + i * 0.065, -0.02], [-0.05 + i * 0.065, 0.06]]);
      p.curve(bone, 0.028, spine);
      for (let i = 0; i < 4; i++) p.curve(bone, 0.018, [[-0.06 + i * 0.065, -0.11], [-0.1 + i * 0.065, -0.02], [-0.05 + i * 0.065, 0.06]]);
      p.form(bone, (c) => {
        c.moveTo(-0.34, -0.03);
        c.quadraticCurveTo(-0.32, -0.15, -0.2, -0.12);
        c.quadraticCurveTo(-0.16, -0.05, -0.22, -0.02);
        c.lineTo(-0.34, 0.01);
        c.closePath();
      }, 0.016);
      p.disc(cake.line, -0.24, -0.08, 0.017);
      for (const x of [-0.02, 0.14]) p.line(bone, 0.022, [x, 0.06], [x - 0.02, 0.13]);
    });
    pen.box(lerpColor(cake.sponge, cake.brown, 0.35), -0.52, 0, 1.1, 0.045, 0.01, 0.018);
    for (const x of [-0.42, 0.48]) pen.poly(cake.brown, [[x - 0.03, 0.045], [x + 0.03, 0.045], [x, 0.14]], 0.016);
    person(-0.34, 0, 'brush', { held: [null, (p) => {
      p.line(cake.line, 0.045, [-0.02, -0.02], [0.05, 0.03]);
      p.box(cake.red, 0.04, 0.0, 0.07, 0.07, 0.015, 0.014);
    }] });
  },
  ({ pen, cake, person }) => { // A break in the sponge
    hollow(pen, cake, 0.5, 0.36);
    pen.box(lerpColor(cake.jam, cake.cream, 0.5), -0.42, -0.06, 0.84, 0.07, 0.03, 0.016);
    person(-0.24, -0.06, 'sleep', {});
    pen.at(0.38, 0, 1, (p) => {
      p.arc(cake.line, 0.02, 0.05, -0.05, 0.026, -1.4, 1.4);
      p.box(cake.red, -0.045, -0.09, 0.09, 0.09, 0.012, 0.016);
    });
  },
  ({ pen, cake, person }) => { // Up a wafer ladder with a basket
    ladder(pen, cake, 0.12, 0.12, -1.1);
    person(-0.01, 0.0, 'climb', { held: [null, null] });
    pen.at(-0.12, -0.28, 1, (p) => {
      p.box(cake.gold, -0.12, -0.08, 0.16, 0.16, 0.02, 0.018);
      p.line(cake.brown, 0.012, [-0.11, 0], [0.03, 0]);
      for (const x of [-0.09, -0.04, 0.01]) p.ball(cake.red, x, -0.09, 0.034, 0.034, 0, 0.014);
    });
  },
];

/** Work on the icing. `down` leads to the plate. */
const CAMPS: readonly ((dig: Dig, down: number) => void)[] = [
  ({ pen, cake, person }, down) => { // The drill has reached the plate
    pen.line(cake.line, 0.09, [0, -0.4], [0, down - 0.1]);
    pen.line(cake.steel, 0.056, [0, -0.4], [0, down - 0.1]);
    dashes(pen, cake.line, 0.016, Array.from({ length: Math.floor(down / 0.09) }, (_, i) => [-0.026, i * 0.09 + 0.04, 0.026, i * 0.09]));
    pen.poly(cake.steel, [[-0.07, down - 0.13], [0.07, down - 0.13], [0.03, down - 0.03], [0, down], [-0.03, down - 0.03]], 0.02);
    for (const a of [-2.9, -2.5, -2.1, -1.04, -0.64, -0.24]) pen.line(cake.red, 0.022, polar(0.12, a, 0, down), polar(0.2, a, 0, down));
    // A tower of candy canes
    for (const s of [-1, 1]) {
      pen.line(cake.line, 0.062, [s * 0.3, 0.06], [s * 0.05, -0.92]);
      pen.line(cake.cream, 0.038, [s * 0.3, 0.06], [s * 0.05, -0.92]);
      for (let i = 0; i < 9; i++) {
        const [x, y] = between([s * 0.3, 0.06], [s * 0.05, -0.92], (i + 0.5) / 9);
        pen.line(cake.red, 0.026, [x - 0.012, y + 0.02], [x + 0.012, y - 0.02]);
      }
    }
    for (const y of [-0.24, -0.54]) pen.line(cake.line, 0.03, [-0.24 - (y + 0.24) * -0.26 * -1, y], [0.24 + (y + 0.24) * 0.26, y]);
    pen.box(cake.gold, -0.12, -0.99, 0.24, 0.09, 0.02, 0.02);
    pen.ball(cake.red, 0, -1.03, 0.06, 0.06, 0, 0.02);
    pen.ball(cake.steel, 0, -0.38, 0.09, 0.09, 0, 0.02);
    pen.line(cake.line, 0.04, [0, -0.38], [-0.17, -0.3]);
    person(-0.34, 0.04, 'crank');
    person(0.5, 0.06, 'ears');
  },
  ({ pen, cake, person }, down) => { // A spring of chocolate
    const chamber = down * 0.3;
    const flow: Dot[] = [[0, -0.2], [0.05, chamber * 0.3], [-0.04, chamber * 0.65], [0.03, chamber]];
    pen.curve(cake.line, 0.17, flow);
    pen.ball(cake.choco, 0.03, chamber, 0.36, 0.16, 0, 0.026);
    pen.curve(cake.choco, 0.13, flow);
    pen.arc(lerpColor(cake.choco, cake.cream, 0.4), 0.022, 0.03, chamber, 0.12, 3.6, 5.4);
    pen.form(cake.choco, (c) => {
      c.moveTo(-0.07, 0.04);
      c.quadraticCurveTo(-0.05, -0.4, -0.05, -0.52);
      c.bezierCurveTo(-0.1, -0.72, -0.36, -0.66, -0.36, -0.36);
      c.quadraticCurveTo(-0.36, -0.28, -0.3, -0.34);
      c.bezierCurveTo(-0.3, -0.52, -0.2, -0.56, -0.16, -0.46);
      c.quadraticCurveTo(-0.14, -0.4, -0.12, -0.46);
      c.bezierCurveTo(-0.16, -0.98, 0.18, -0.98, 0.12, -0.46);
      c.quadraticCurveTo(0.14, -0.38, 0.17, -0.46);
      c.bezierCurveTo(0.22, -0.56, 0.3, -0.5, 0.3, -0.3);
      c.quadraticCurveTo(0.36, -0.22, 0.38, -0.32);
      c.bezierCurveTo(0.38, -0.66, 0.12, -0.74, 0.06, -0.52);
      c.quadraticCurveTo(0.06, -0.4, 0.08, 0.04);
      c.closePath();
    }, 0.024);
    pen.curve(lerpColor(cake.choco, cake.cream, 0.4), 0.02, [[-0.02, -0.1], [-0.03, -0.4], [-0.02, -0.7]]);
    for (const [x, y] of [[-0.36, -0.16], [0.36, -0.12], [-0.22, -0.84], [0.24, -0.86], [-0.34, -0.02]]) pen.ball(cake.choco, x, y, 0.026, 0.038, 0, 0.014);
    pen.ball(cake.choco, 0, 0.06, 0.28, 0.05, 0, 0.02);
    person(-0.55, 0.05, 'taste', { held: [null, (p) => {
      p.line(cake.line, 0.03, [0, 0.02], [0.02, -0.4]);
      p.form(cake.red, (c) => {
        c.moveTo(-0.28, -0.32);
        c.quadraticCurveTo(0.02, -0.66, 0.34, -0.36);
        c.closePath();
      }, 0.024);
    }] });
    person(0.56, 0.05, 'crank', { mirror: true, held: [null, (p) => {
      p.ball(cake.cream, 0.02, -0.03, 0.08, 0.055, 0, 0.02);
      p.disc(cake.choco, 0.02, -0.045, 0.055, 0.025);
    }] });
  },
  ({ pen, cake, person }) => { // The camp with a tent of paper napkin
    pen.poly(cake.red, [[-0.5, 0.06], [-0.18, -0.46], [0.16, 0.06]], 0.024);
    for (const t of [0.24, 0.5, 0.76]) pen.line(cake.cream, 0.036, [-0.18, -0.44], [mix(-0.48, 0.14, t), 0.04]);
    pen.poly(cake.cave, [[-0.26, 0.06], [-0.18, -0.24], [-0.09, 0.06]], 0.018);
    pen.line(cake.line, 0.02, [-0.18, -0.46], [-0.18, -0.6]);
    pen.poly(cake.gold, [[-0.18, -0.6], [-0.02, -0.55], [-0.18, -0.5]], 0.016);
    person(0.36, 0.06, 'taste', { held: [null, (p) => p.at(0.02, -0.06, 1, (q) => fork(q, cake, 0.42), -0.5)] });
    pen.at(0.62, 0.06, 1, (p) => {
      crumb(p, cake, -0.05, -0.02, 0.06, cake.choco);
      crumb(p, cake, 0.06, -0.02, 0.05, cake.sponge);
      p.form(cake.gold, (c) => {
        c.moveTo(-0.06, -0.05);
        c.quadraticCurveTo(-0.07, -0.16, 0.0, -0.24);
        c.quadraticCurveTo(0.08, -0.14, 0.06, -0.05);
        c.closePath();
      }, 0.016);
      p.disc(cake.red, 0, -0.08, 0.024, 0.036);
    });
  },
  ({ pen, cake, person }) => { // A great fork lifts a piece
    crumb(pen, cake, 0.14, -0.05, 0.17, cake.sponge);
    pen.flat(cake.jam, 0.02, -0.14, 0.24, 0.036);
    pen.at(0.08, -0.42, 1, (p) => fork(p, cake, 1.1), Math.PI - 0.5);
    person(-0.42, 0.05, 'push', { mood: 'puff' });
    person(0.5, 0.06, 'point', { mirror: true, mood: 'laugh' });
    for (const [x, y] of [[0.32, -0.26], [0.0, -0.32], [0.36, -0.08]]) pen.disc(cake.sponge, x, y, 0.02);
  },
  ({ pen, cake, person }) => { // Somebody measures the mountains
    for (const [a, b] of [[[-0.02, -0.34], [-0.16, 0.06]], [[0, -0.34], [0.02, 0.07]], [[0.02, -0.34], [0.16, 0.05]]] as const) {
      pen.line(cake.line, 0.036, a, b);
      pen.line(cake.gold, 0.018, a, b);
    }
    pen.at(0, -0.4, 1, (p) => {
      p.box(cake.blue, -0.12, -0.05, 0.22, 0.1, 0.02, 0.018);
      p.box(cake.steel, 0.1, -0.034, 0.06, 0.068, 0.01, 0.016);
    }, -0.2);
    person(-0.26, 0.05, 'look');
    person(0.52, 0.06, 'point', { mirror: true, held: [null, (p) => {
      p.line(cake.line, 0.05, [0, -0.5], [0, 0.8]);
      for (let i = 0; i < 6; i++) p.line(i % 2 ? cake.red : cake.cream, 0.028, [0, -0.5 + i * 0.216], [0, -0.3 + i * 0.216]);
    }] });
  },
];

function candle(pen: Pen, cake: Cake, x: number, y: number, h: number, color: string) {
  pen.disc(withAlpha(cake.gold, 0.22), x, y - h - 0.08, 0.13);
  pen.box(cake.cream, x - 0.034, y - h, 0.068, h, 0.01, 0.02);
  pen.clip((c) => c.rect(x - 0.034, y - h, 0.068, h), () => dashes(pen, color, 0.03, Array.from({ length: Math.ceil(h / 0.075) + 1 }, (_, i) => [x - 0.05, y - i * 0.075 + 0.03, x + 0.05, y - i * 0.075 - 0.03])));
  pen.line(cake.line, 0.014, [x, y - h], [x, y - h - 0.035]);
  pen.form(cake.gold, (c) => {
    c.moveTo(x, y - h - 0.17);
    c.quadraticCurveTo(x + 0.062, y - h - 0.06, x, y - h - 0.02);
    c.quadraticCurveTo(x - 0.062, y - h - 0.06, x, y - h - 0.17);
  }, 0.016);
  pen.disc(cake.red, x, y - h - 0.056, 0.014, 0.022);
}

/** A mountain of piped icing with its tip bent over */
function peak(pen: Pen, cake: Cake, x: number, y: number, w: number, h: number, color: string, lean: number) {
  const shape: Trace = (c) => {
    c.moveTo(x - w, y);
    c.bezierCurveTo(x - w * 0.9, y - h * 0.34, x - w * 0.42, y - h * 0.4, x - w * 0.36, y - h * 0.62);
    c.bezierCurveTo(x - w * 0.24, y - h * 0.82, x - w * 0.06, y - h * 0.8, x + lean * w * 0.24, y - h);
    c.bezierCurveTo(x + w * 0.16, y - h * 0.82, x + w * 0.34, y - h * 0.78, x + w * 0.38, y - h * 0.6);
    c.bezierCurveTo(x + w * 0.44, y - h * 0.38, x + w * 0.92, y - h * 0.34, x + w, y);
    c.closePath();
  };
  pen.form(color, shape, 0.024);
  pen.clip(shape, () => {
    for (const t of [0.24, 0.5, 0.74]) pen.curve(lerpColor(color, cake.line, 0.2), 0.024, [[x - w * (1.05 - t), y - h * t + 0.02], [x, y - h * (t - 0.1) + 0.03], [x + w * (1.05 - t), y - h * (t + 0.1)]]);
  });
}

// scheme-mode: semantic — bg is the sky above the icing, foregrounds for sponge, jam, cream and crew
export const cakeLayerGeology: PatternGenerator = {
  name: 'cake-layer-geology',
  displayName: 'Cake Layer Geology',
  description:
    'A giant cake cut open like the crust of the earth: folded and broken layers of sponge, cream and jam, fossil cherries, a marzipan mine, a spring of chocolate, mountains of icing, and a drill that has reached the plate.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cakeSize = getParam(options, paramDefs, 'cakeSize');
    const count = getParam(options, paramDefs, 'layers');
    const expedition = getParam(options, paramDefs, 'expedition');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.315, 92);
    const [slideX, slideY, foldA, foldB, foldC, firstCamp] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);
    const poreAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const paints = single ? [look.brights[1], look.brights[0], look.brights[2]] : look.brights.map((color) => vivid(look, color));
    const tone = (level: number) => toned(look, look.brights[0], level);
    const wash = (hue: number, level: number, plain: number) => (single ? tone(plain) : near(look, hue, level));
    const gold = wash(44, 0.72, 0.76);
    const brown = wash(24, 0.36, 0.3);
    const cream = lerpColor(pale, gold, 0.08);
    const cake: Cake = {
      look,
      line: lerpColor(ink, night ? bg : pale, 0.04),
      cream,
      sponge: single ? tone(0.78) : lerpColor(gold, pale, 0.22),
      choco: single ? tone(0.2) : lerpColor(near(look, 22, 0.28), ink, 0.12),
      jam: wash(352, 0.44, 0.42),
      marzipan: wash(130, 0.62, 0.62),
      nougat: single ? tone(0.88) : lerpColor(near(look, 20, 0.7), pale, 0.35),
      jelly: wash(285, 0.4, 0.34),
      wafer: single ? tone(0.66) : lerpColor(gold, brown, 0.35),
      gold,
      red: wash(6, 0.5, 0.4),
      green: wash(140, 0.48, 0.5),
      blue: wash(212, 0.52, 0.56),
      brown,
      steel: lerpColor(ink, pale, 0.72),
      cave: single ? tone(0.12) : lerpColor(near(look, 20, 0.2), ink, 0.45),
      paints,
    };

    const thick = 2.3 * cakeSize;
    const skyHigh = 1.14;
    const down = thick + skyHigh + 0.34;
    const across = 1.5;
    const mixed = rolls(guestAt(-1, -2), DIGS.length);
    const digs = DIGS.map((_, i) => i).slice(1).sort((a, b) => mixed[a] - mixed[b]);
    const turns = rolls(guestAt(-1, -3), CAMPS.length);
    const camps = CAMPS.map((_, i) => i).sort((a, b) => turns[a] - turns[b]);
    const layers = baked(count, rolls(guestAt(-1, -1), 8));
    const [waveA, waveB] = [1.5 + foldB * 0.7, 3.1 + foldC];
    /** The upper side of what lies at a depth of 0 to 1, bent by the folds */
    const bend = (depth: number, x: number) => {
      const give = Math.sin(Math.PI * Math.min(1, depth * 0.94 + 0.03));
      return depth * thick + give * (Math.sin(x * waveA + foldA * TAU) * 0.13 + Math.sin(x * waveB + foldB * TAU + depth * 2) * 0.045);
    };

    const sky = night ? lerpColor(bg, single ? tone(0.3) : near(look, 215, 0.26), 0.5) : lerpColor(bg, single ? tone(0.66) : near(look, 205, 0.7), 0.55);
    const offY = (slideY - 0.5) * 0.3 - down / 2 + skyHigh - 0.08;

    for (let row = Math.floor((-halfY - offY - 0.4) / down); row <= Math.ceil((halfY - offY + skyHigh) / down); row++) {
      const top = offY + row * down;
      const offX = (slideX + row * 0.43) * across;
      const [left, wide] = [-halfX - 0.1, halfX * 2 + 0.2];
      const [from, to] = [Math.floor((-halfX - offX - 1) / across), Math.ceil((halfX - offX + 1) / across)];
      pen.flat(sky, left, top - skyHigh - 0.1, wide, skyHigh + 0.4);
      // Sugar drifts through the sky, and mountains stand far away
      for (let col = from; col <= to; col++) {
        const luck = rolls(placeAt(row, col, 5), 9);
        const x = offX + col * across;
        for (let i = 0; i < 3; i++) pen.disc(withAlpha(cream, 0.75), x + (luck[i] - 0.5) * across, top - 0.5 - luck[i + 3] * 0.36, 0.014 + luck[i] * 0.012);
        pen.at(x + 0.4, top - 0.62 - luck[6] * 0.1, 1, (p) => p.form(withAlpha(cream, night ? 0.24 : 0.7), (c) => {
          for (const [dx, dy, r] of [[-0.13, 0, 0.07], [-0.02, -0.04, 0.1], [0.11, 0, 0.075]]) {
            c.moveTo(dx + r, dy);
            c.ellipse(dx, dy, r, r * 0.8, 0, 0, TAU);
          }
        }, 0));
        const far = lerpColor(sky, cream, night ? 0.24 : 0.42);
        pen.form(far, (c) => {
          c.moveTo(x - 0.8, top + 0.1);
          c.quadraticCurveTo(x - 0.2, top - 0.1, x - 0.1, top - 0.42 - luck[7] * 0.16);
          c.quadraticCurveTo(x + 0.1, top - 0.1, x + 0.8, top + 0.1);
          c.closePath();
        }, 0);
      }

      pen.at(0, top, 1, (p) => {
        // Slanted breaks cut the cake into blocks, and each block has moved
        const span = 2.7;
        const edge = (b: number) => {
          const [jump, lean] = rolls(placeAt(row, b, 6), 2);
          return { x: offX * 1.7 + b * span + (jump - 0.5) * 0.7, lean: (lean < 0.5 ? -1 : 1) * (0.2 + lean * 0.14) };
        };
        const first = Math.floor((-halfX - offX * 1.7 - 1.6) / span);
        const last = Math.ceil((halfX - offX * 1.7 + 1.6) / span);
        for (let b = first; b <= last; b++) {
          const [a, z] = [edge(b), edge(b + 1)];
          const at = (e: { x: number; lean: number }, y: number): Dot => [e.x + e.lean * (y - thick / 2), y];
          const xs: Dot = [Math.max(-halfX - 0.2, Math.min(at(a, 0)[0], at(a, thick)[0]) - 0.1), Math.min(halfX + 0.2, Math.max(at(z, 0)[0], at(z, thick)[0]) + 0.1)];
          if (xs[1] <= xs[0]) continue;
          const slip = (wrap(b, 2) ? 1 : -1) * (0.1 + rolls(placeAt(row, b, 7), 1)[0] * 0.07);
          const side = (depth: number) => (x: number) => (depth >= 1 ? thick : bend(depth, x) + (depth <= 0 ? 0 : slip));
          p.clip((c) => {
            c.moveTo(...at(a, -0.4));
            c.lineTo(...at(z, -0.4));
            c.lineTo(...at(z, thick + 0.02));
            c.lineTo(...at(a, thick + 0.02));
            c.closePath();
          }, () => {
            const step = 0.1;
            const from0 = Math.floor(xs[0] / step);
            const to0 = Math.ceil(xs[1] / step);
            for (const [i, { kind, from: d0, to: d1 }] of layers.entries()) {
              const [upper, lower] = [side(d0), side(d1)];
              p.form(cake[kind], (c) => {
                c.moveTo(from0 * step, thick + 0.1);
                for (let j = from0; j <= to0; j++) c.lineTo(j * step, upper(j * step) - (i ? 0 : 0.01));
                c.lineTo(to0 * step, thick + 0.1);
                c.closePath();
              }, 0);
              grain(p, cake, kind, xs, upper, lower, (gi, gj) => poreAt(row * 100 + i, gi, gj));
              if (kind === 'jam' || kind === 'jelly' || kind === 'cream') p.stroke(lerpColor(cake[kind], cream, kind === 'cream' ? 0 : 0.5), 0.018, (c) => {
                for (let j = from0; j <= to0; j++) c.lineTo(j * step, upper(j * step) + 0.034);
              });
              if (i) p.stroke(cake.line, 0.024, (c) => {
                for (let j = from0; j <= to0; j++) c.lineTo(j * step, upper(j * step));
              });
            }
          });
        }
        for (let b = first; b <= last + 1; b++) {
          const e = edge(b);
          const at = (y: number): Dot => [e.x + e.lean * (y - thick / 2), y];
          p.line(cake.line, 0.04, at(0.02), at(thick));
          // Half arrows tell which side went down
          const s = wrap(b, 2) ? 1 : -1;
          for (const m of [-1, 1]) {
            const [x, y] = at(thick * 0.36);
            const go = m * s;
            const [tx, ty] = [x + m * 0.07 + e.lean * 0.09 * go, y + 0.09 * go];
            p.line(cake.line, 0.05, [x + m * 0.07 - e.lean * 0.09 * go, y - 0.09 * go], [tx, ty], [tx + m * 0.05, ty - 0.06 * go]);
            p.line(cream, 0.024, [x + m * 0.07 - e.lean * 0.09 * go, y - 0.09 * go], [tx, ty], [tx + m * 0.05, ty - 0.06 * go]);
          }
        }

        // The plate with a painted rim
        const blue = cake.blue;
        p.flat(cake.line, left, thick - 0.012, wide, 0.21);
        p.flat(cream, left, thick + 0.012, wide, 0.15);
        p.flat(blue, left, thick + 0.032, wide, 0.02);
        p.flat(blue, left, thick + 0.122, wide, 0.02);
        for (let i = Math.floor((left - offX) / 0.25); i < (left + wide - offX) / 0.25; i++) {
          const x = offX + i * 0.25;
          p.disc(blue, x, thick + 0.087, 0.022);
          for (const s of [-1, 1]) p.disc(blue, x + s * 0.062, thick + 0.087, 0.032, 0.012, s * 0.4);
        }
        p.flat(lerpColor(sky, ink, 0.3), left, thick + 0.19, wide, 0.09);

        // Icing covers the top and runs down
        const mounds: { x: number; w: number; h: number; lean: number; tint: number }[] = [];
        const icing = cream;
        for (let col = from; col <= to; col++) {
          const luck = rolls(placeAt(row, col, 8), 10);
          const free = (col + 0.5) * across + offX;
          mounds.push({ x: free - 0.12, w: 0.42 + luck[0] * 0.08, h: 0.52 + luck[1] * 0.2, lean: luck[2] < 0.5 ? -1 : 1, tint: Math.floor(luck[3] * 3) });
          mounds.push({ x: free + 0.22, w: 0.28 + luck[4] * 0.08, h: 0.28 + luck[5] * 0.16, lean: luck[6] < 0.5 ? -1 : 1, tint: Math.floor(luck[7] * 3) });
          candle(p, cake, free - 0.42, 0.04, 0.2 + luck[8] * 0.14, paints[wrap(col, paints.length)]);
          if (luck[9] < 0.7) candle(p, cake, free + 0.46, 0.04, 0.16 + luck[2] * 0.12, paints[wrap(col + 2, paints.length)]);
        }
        for (const { x, w, h, lean, tint } of mounds) peak(p, cake, x, 0.06, w, h, tint === 0 ? lerpColor(cake.jam, cream, 0.62) : tint === 1 ? cream : lerpColor(cake.marzipan, cream, 0.6), lean);
        p.form(icing, (c) => {
          c.moveTo(left, -0.03);
          for (let i = Math.floor(left / 0.3); i <= Math.ceil((left + wide) / 0.3); i++) c.quadraticCurveTo(i * 0.3 + 0.15, i % 2 ? -0.06 : 0.0, (i + 1) * 0.3, -0.02);
          const n0 = Math.ceil((left + wide - offX) / 0.17) + 1;
          c.lineTo(offX + n0 * 0.17, 0.08);
          for (let i = n0; i > (left - offX) / 0.17 - 1; i--) {
            const drop = 0.05 + rolls(placeAt(row, i, 9), 1)[0] ** 2 * 0.24;
            const x = offX + i * 0.17;
            c.bezierCurveTo(x - 0.012, 0.09 + drop * 1.35, x - 0.125, 0.09 + drop * 1.35, x - 0.13, 0.09);
            c.quadraticCurveTo(x - 0.15, 0.06, x - 0.17, 0.08);
          }
          c.closePath();
        }, 0.024);
        // Coloured sugar on the icing
        const sprinkles = paints.map((): [number, number, number, number][] => []);
        for (let col = from; col <= to; col++) {
          const own = rolls(placeAt(row, col, 10), 36);
          for (let i = 0; i < 12; i++) {
            const [x, y, t] = [offX + (col + own[i]) * across, -0.02 + own[i + 12] * 0.085, own[i + 24] * 3];
            sprinkles[i % sprinkles.length].push([x - Math.cos(t) * 0.018, y - Math.sin(t) * 0.012, x + Math.cos(t) * 0.018, y + Math.sin(t) * 0.012]);
          }
        }
        sprinkles.forEach((list, i) => dashes(p, paints[i], 0.018, list));

        // Work below ground on three levels, the finds between
        const site = (q: Pen, col: number, level: number): Dig => {
          let who = 0;
          return {
            pen: q,
            cake,
            person(px, py, pose, { mirror = false, held, size = 1, mood, hat } = {}) {
              const own = guestAt(row, col * 8 + level, who++);
              const wear = wearOf(look, own, level ? cake.sponge : sky, paints);
              const [hatRoll, moodRoll] = rolls(own, 2);
              wear.hat = hat ?? (hatRoll < 0.72 ? 'helmet' : hatRoll < 0.86 ? 'straw' : 'cap');
              const plan: Pose = POSES[pose];
              q.at(px, py, 0.46 * size, (r) => drawPerson(r, wear, { ...plan, mood: mood ?? plan.mood ?? (moodRoll < 0.6 ? 'smile' : moodRoll < 0.8 ? 'laugh' : 'open') }, { held }), 0, mirror, 0.026);
            },
          };
        };
        for (const depth of [0.34, 0.6, 0.89]) {
          const level = depth < 0.4 ? 1 : depth < 0.7 ? 2 : 3;
          for (let col = from; col <= to; col++) {
            const luck = rolls(placeAt(row, col, level), 6);
            const middle = level === 2;
            const mine = middle && wrap(col, 3) === 0;
            const x = offX + (col + (middle ? 0.46 : 0.54) + (luck[0] - 0.5) * 0.1) * across;
            const y = bend(depth, x) + 0.02;
            // Digs and finds take turns, so that the layers show between them
            const dug = middle ? mine || wrap(col, 3) === 1 : wrap(col + level, 4) < 2;
            if (!dug || luck[5] * 0.98 > expedition) {
              if (!mine) {
                for (const m of middle ? [0] : [-0.2, 0.24]) if (m < 0 || luck[2] < 0.6) p.at(x + m * across, y - 0.2 + (luck[1] - 0.5) * 0.24 + m * 0.3, 0.32 + luck[2] * 0.1, (q) => FINDS[Math.floor((luck[3] + (m > 0 ? 0.37 : 0)) * FINDS.length) % FINDS.length](q, cake), (luck[4] - 0.5) * 0.9, luck[5] < 0.5);
                continue;
              }
            }
            const kind = mine ? 0 : digs[wrap(col + level * 3 + row * 2, digs.length)];
            p.at(x, y, 1, (q) => DIGS[kind](site(q, col, level)), 0, luck[4] < 0.4);
          }
        }
        // Camps on the icing, in the gaps between the mountains
        for (let col = from; col <= to; col++) {
          const [roll] = rolls(placeAt(row, col, 11), 1);
          if (roll > expedition * 1.1) continue;
          const x = offX + col * across;
          p.at(x, 0, 1, (q) => CAMPS[camps[wrap(col + row * 2 + Math.floor(firstCamp * CAMPS.length), CAMPS.length)]](site(q, col, 0), thick));
        }
      });
    }
    ctx.restore();
  },
};
