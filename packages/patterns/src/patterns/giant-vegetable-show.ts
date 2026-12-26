import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'vegetableSize', label: 'Vegetable Size', min: 0.8, max: 1.12, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'pride', label: 'Pride (rosettes)', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'fair', label: 'Fair (tents, bunting)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

// ── Vegetables ─────────

interface Paint {
  look: Look;
  line: string;
  /** Strong colours, never empty */
  paints: string[];
  grass: string;
  cream: string;
  gold: string;
  red: string;
  orange: string;
  green: string;
  leaf: string;
  violet: string;
  white: string;
  wood: string;
  steel: string;
}

/** Keeps a colour of the palette as it is, unless it is very dark or very pale */
function vivid(look: Look, color: string): string {
  const level = Math.log(lightness(color) / lightness(look.ink)) / Math.max(0.05, Math.log(lightness(look.pale) / lightness(look.ink)));
  return level < 0.34 ? toned(look, color, 0.36) : level > 0.76 ? toned(look, color, 0.7) : color;
}

/** A heavy shining body about (x, y): dark at the bottom right, light at the top left, with a hard glint */
function heavy(pen: Pen, color: string, trace: (c: Ctx) => void, [x, y, w, h]: Area, { shine = 1, skin }: { shine?: number; skin?: () => void } = {}) {
  const { ctx, look } = pen;
  const within = (scale: number, dx: number, dy: number, tone: string) => {
    ctx.save();
    ctx.translate(x + dx * w, y + dy * h);
    ctx.scale(scale, scale);
    ctx.translate(-x, -y);
    pen.form(tone, trace, 0);
    ctx.restore();
  };
  pen.form(deep(look, color, 0.3), trace, 0.026);
  pen.clip(trace, () => {
    within(0.95, -0.1, -0.11, color);
    within(0.6, -0.26, -0.28, lerpColor(color, look.pale, 0.16));
    skin?.();
    if (shine > 0) {
      pen.disc(withAlpha(look.pale, 0.85 * shine), x - w * 0.46, y - h * 0.5, w * 0.075, h * 0.2, 0.5);
      pen.disc(withAlpha(look.pale, 0.85 * shine), x - w * 0.6, y - h * 0.2, w * 0.035, h * 0.06, 0.2);
    }
  });
}

const shadow = (pen: Pen, x: number, y: number, rx: number, ry = 0.045) => pen.disc(withAlpha(pen.look.ink, 0.24), x, y, rx, ry);

/** A leaf from its foot to its tip, with a midrib */
function leaf(pen: Pen, color: string, from: Dot, to: Dot, wide: number, bend = 0) {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const at = (t: number, s: number): Dot => [from[0] + dx * t - dy * (s + bend * t * (1 - t) * 4), from[1] + dy * t + dx * (s + bend * t * (1 - t) * 4)];
  const k = wide / Math.max(0.01, Math.hypot(dx, dy));
  pen.blob(color, [at(0, 0), at(0.3, k * 0.8), at(0.65, k), at(1, 0), at(0.65, -k), at(0.3, -k * 0.8)], 0.02);
  pen.curve(lerpColor(color, pen.look.pale, 0.4), 0.014, [at(0.06, 0), at(0.5, 0), at(0.88, 0)]);
}

function pumpkin(pen: Pen, paint: Paint, color: string) {
  const { look, green } = paint;
  const rib = (x: number, rx: number, by: number) => {
    const tone = by > 0 ? deep(look, color, by) : lerpColor(color, look.pale, -by);
    pen.ball(tone, x, -0.36, rx, 0.36 - Math.abs(x) * 0.12, 0, 0.022);
    pen.stroke(withAlpha(look.pale, 0.5), 0.03, (c) => c.ellipse(x, -0.36, rx * 0.62, (0.36 - Math.abs(x) * 0.12) * 0.84, 0, Math.PI * 1.08, Math.PI * 1.36));
  };
  for (const [x, rx, by] of [[0.36, 0.17, 0.3], [-0.36, 0.17, 0.08], [0.24, 0.18, 0.18], [-0.25, 0.18, 0], [0.11, 0.17, 0.08], [-0.13, 0.17, -0.1], [0, 0.13, 0]] as const) rib(x, rx, by);
  pen.disc(withAlpha(look.pale, 0.85), -0.22, -0.56, 0.028, 0.06, 0.4);
  pen.limb(deep(look, green, 0.1), [[0, -0.68], [0.01, -0.78], [0.1, -0.86]], [0.06, 0.036, 0.045], 0.022);
  pen.curve(green, 0.02, [[-0.02, -0.72], [-0.14, -0.84], [-0.24, -0.78], [-0.2, -0.72], [-0.15, -0.77]]);
}

/** Lies along x, the roots on the right */
function leek(pen: Pen, paint: Paint) {
  const { look, green, white } = paint;
  const [dark, mid] = [deep(look, green, 0.15), lerpColor(green, white, 0.4)];
  for (const [x, y, w, b, tone] of [[-0.62, -0.18, 0.05, 0.1, dark], [-0.68, 0.06, 0.055, -0.12, dark], [-0.6, -0.08, 0.06, 0.05, green], [-0.54, 0.12, 0.05, -0.1, green]] as const) leaf(pen, tone, [-0.05, 0], [x, y], w, b);
  for (const [i, a] of [-0.5, -0.2, 0.1, 0.4, 0.65].entries()) pen.curve(deep(look, white, 0.3), 0.014, [[0.58, 0.05 * a], [0.66 + (i % 2) * 0.03, 0.08 * a], [0.7 + (i % 3) * 0.02, 0.16 * a + 0.02]]);
  const body = (c: Ctx) => {
    c.moveTo(-0.24, -0.07);
    c.lineTo(0.44, -0.075);
    c.bezierCurveTo(0.64, -0.13, 0.66, 0.12, 0.44, 0.078);
    c.lineTo(-0.24, 0.085);
    c.quadraticCurveTo(-0.32, 0.0, -0.24, -0.07);
  };
  heavy(pen, white, body, [0.1, 0, 0.44, 0.09], {
    shine: 0,
    skin: () => {
      pen.flat(mid, -0.4, -0.2, 0.32, 0.4);
      pen.flat(withAlpha(mid, 0.5), -0.08, -0.2, 0.14, 0.4);
      for (const y of [-0.03, 0.005, 0.04]) pen.line(withAlpha(dark, 0.35), 0.01, [-0.3, y], [0.38, y * 0.9]);
      pen.line(withAlpha(look.pale, 0.9), 0.022, [-0.14, -0.045], [0.4, -0.048]);
    },
  });
}

/** Walks on two roots, with one hand on its hip */
function carrot(pen: Pen, paint: Paint) {
  const { look, orange, green } = paint;
  for (const [x, y, b] of [[-0.24, -0.98, 0.1], [0.22, -1.0, -0.1], [-0.1, -1.06, 0.04], [0.09, -1.08, -0.04]] as const) {
    pen.curve(green, 0.03, [[0, -0.72], [x * 0.5 + b * 0.2, -0.86], [x, y]]);
    for (let i = 0; i < 4; i++) {
      const t = 0.42 + i * 0.19;
      const [px, py] = [x * t * (1.05 - b), -0.72 + (y + 0.72) * t];
      for (const s of [-1, 1]) pen.ball(i % 2 ? green : deep(look, green, 0.14), px + s * 0.036, py - 0.02, 0.04, 0.02, s * -0.7, 0.012);
    }
  }
  // Arms are side roots
  pen.limb(deep(look, orange, 0.12), [[-0.17, -0.56], [-0.31, -0.45], [-0.16, -0.37]], [0.04, 0.03, 0.014], 0.022);
  pen.limb(orange, [[0.16, -0.58], [0.29, -0.5], [0.36, -0.36]], [0.042, 0.03, 0.013], 0.022);
  const body = (c: Ctx) => {
    c.moveTo(0, -0.74);
    c.bezierCurveTo(0.16, -0.8, 0.27, -0.7, 0.23, -0.55);
    c.bezierCurveTo(0.2, -0.42, 0.18, -0.36, 0.19, -0.3);
    c.bezierCurveTo(0.24, -0.18, 0.28, -0.12, 0.38, -0.01);
    c.bezierCurveTo(0.22, -0.03, 0.1, -0.1, 0.03, -0.24);
    c.bezierCurveTo(-0.04, -0.12, -0.12, -0.06, -0.31, -0.02);
    c.bezierCurveTo(-0.22, -0.13, -0.17, -0.2, -0.17, -0.31);
    c.bezierCurveTo(-0.17, -0.38, -0.2, -0.45, -0.22, -0.56);
    c.bezierCurveTo(-0.25, -0.7, -0.14, -0.8, 0, -0.74);
  };
  heavy(pen, orange, body, [0, -0.44, 0.26, 0.36], {
    skin: () => {
      for (const [x0, x1, y] of [[-0.26, -0.1, -0.5], [0.05, 0.24, -0.6], [0.08, 0.22, -0.42], [-0.2, -0.06, -0.33], [0.12, 0.24, -0.21], [-0.18, -0.08, -0.14]] as const) pen.curve(deep(look, orange, 0.42), 0.014, [[x0, y], [(x0 + x1) / 2, y + 0.015], [x1, y]]);
    },
  });
}

function cabbage(pen: Pen, paint: Paint, color: string, bites = false) {
  const { look } = paint;
  const vein = lerpColor(color, look.pale, 0.55);
  const leafAt = (points: readonly Dot[], tone: string, ribs: readonly (readonly Dot[])[]) => {
    pen.blob(tone, points, 0.024);
    for (const [i, rib] of ribs.entries()) pen.curve(vein, i ? 0.013 : 0.026, rib);
  };
  leafAt([[-0.16, 0], [-0.46, -0.06], [-0.6, -0.26], [-0.55, -0.44], [-0.62, -0.56], [-0.42, -0.62], [-0.2, -0.4]], deep(look, color, 0.3), [[[-0.2, -0.06], [-0.42, -0.28], [-0.52, -0.5]], [[-0.36, -0.22], [-0.5, -0.22]], [[-0.44, -0.33], [-0.4, -0.48]]]);
  leafAt([[0.16, 0], [0.44, -0.04], [0.58, -0.2], [0.56, -0.38], [0.66, -0.5], [0.46, -0.62], [0.2, -0.42]], deep(look, color, 0.38), [[[0.2, -0.06], [0.42, -0.26], [0.54, -0.48]], [[0.36, -0.2], [0.5, -0.18]], [[0.44, -0.31], [0.42, -0.46]]]);
  leafAt([[-0.3, -0.5], [-0.24, -0.72], [-0.04, -0.77], [0.1, -0.72], [0.3, -0.72], [0.34, -0.46]], deep(look, color, 0.2), []);
  heavy(pen, lerpColor(color, look.pale, 0.12), (c) => c.ellipse(0, -0.36, 0.38, 0.36, 0, 0, TAU), [0, -0.36, 0.38, 0.36], {
    skin: () => {
      for (const s of [-1, 1]) for (const k of [0.1, 0.22, 0.33]) pen.curve(vein, 0.015, [[s * 0.02, -0.02], [s * k, -0.3], [s * k * 1.05, -0.6]]);
    },
  });
  leafAt([[-0.34, 0], [-0.42, -0.24], [-0.34, -0.44], [-0.18, -0.38], [-0.02, -0.16], [0.02, 0]], color, [[[-0.18, -0.01], [-0.26, -0.18], [-0.32, -0.38]], [[-0.23, -0.12], [-0.12, -0.2]], [[-0.27, -0.2], [-0.37, -0.22]]]);
  leafAt([[-0.06, 0.01], [0.06, -0.22], [0.24, -0.36], [0.4, -0.3], [0.42, -0.12], [0.32, 0]], lerpColor(color, look.pale, 0.08), [[[0.14, 0], [0.22, -0.16], [0.36, -0.28]], [[0.18, -0.08], [0.32, -0.1]], [[0.22, -0.16], [0.2, -0.27]]]);
  if (bites) for (const [x, y, r] of [[0.4, -0.66, 0.1], [0.52, -0.6, 0.08], [0.31, -0.56, 0.05], [0.56, -0.42, 0.06]]) pen.disc(paint.grass, x, y, r);
}

function tomato(pen: Pen, paint: Paint) {
  const { look, red, green } = paint;
  const body: readonly Dot[] = [[0, -0.66], [0.2, -0.72], [0.42, -0.62], [0.52, -0.36], [0.42, -0.1], [0.2, 0], [0, -0.02], [-0.22, 0], [-0.44, -0.1], [-0.52, -0.36], [-0.42, -0.62], [-0.2, -0.72]];
  heavy(pen, red, (c) => traceSmooth(c, body), [0, -0.36, 0.52, 0.36], {
    skin: () => {
      for (const s of [-1, 1]) for (const k of [0.16, 0.36]) pen.curve(deep(look, red, 0.32), 0.016, [[s * 0.03, -0.64], [s * k, -0.52], [s * k * 1.2, -0.3]]);
    },
  });
  for (let i = 0; i < 6; i++) leaf(pen, i % 2 ? green : deep(look, green, 0.14), [0, -0.66], [Math.cos(i * 1.05 + 0.3) * 0.25, -0.66 + Math.sin(i * 1.05 + 0.3) * 0.12], 0.034, 0.06);
  pen.limb(green, [[0, -0.66], [0.01, -0.75], [0.06, -0.8]], [0.03, 0.022, 0.028], 0.02);
}

/** Lies along x, the cap on the left */
function aubergine(pen: Pen, paint: Paint) {
  const { look, violet, green } = paint;
  const body: readonly Dot[] = [[-0.42, -0.02], [-0.2, -0.14], [0.1, -0.22], [0.38, -0.2], [0.52, 0.0], [0.4, 0.19], [0.1, 0.2], [-0.2, 0.12], [-0.42, 0.08]];
  heavy(pen, violet, (c) => traceSmooth(c, body), [0.08, 0, 0.46, 0.21], { skin: () => pen.curve(withAlpha(look.pale, 0.75), 0.03, [[-0.1, -0.11], [0.12, -0.155], [0.32, -0.135]]) });
  for (const [x, y] of [[-0.18, -0.13], [-0.14, 0.02], [-0.2, 0.14]]) leaf(pen, green, [-0.46, 0.02], [x, y], 0.05);
  pen.limb(green, [[-0.42, 0.02], [-0.54, 0.0], [-0.62, -0.07]], [0.06, 0.036, 0.045], 0.022);
}

/** An arch, standing on both ends */
function cucumber(pen: Pen, paint: Paint) {
  const { look, green, gold } = paint;
  const color = deep(look, green, 0.05);
  const path: readonly Dot[] = [[-0.6, -0.1], [-0.42, -0.34], [0, -0.46], [0.42, -0.34], [0.6, -0.1]];
  pen.limb(color, path, [0.1, 0.125, 0.135, 0.125, 0.1], 0.026);
  pen.limb(deep(look, color, 0.3), path.map(([x, y]) => [x * 0.93, y + 0.06] as const), [0.03, 0.045, 0.05, 0.045, 0.03], 0);
  for (const [d, w] of [[-0.075, 0.016], [-0.02, 0.012], [0.03, 0.012]]) pen.curve(lerpColor(color, look.pale, 0.45), w, path.map(([x, y]) => [x * (1 - d * 0.9), y + d] as const));
  pen.curve(withAlpha(look.pale, 0.85), 0.024, [[-0.38, -0.42], [-0.2, -0.505], [-0.02, -0.53]]);
  for (let i = 0; i < 12; i++) {
    const a = Math.PI + 0.35 + i * 0.22;
    pen.disc(deep(look, color, 0.45), Math.cos(a) * (0.55 + (i % 3) * 0.02), -0.05 + Math.sin(a) * (0.4 + (i % 2) * 0.05), 0.012);
  }
  // The flower still sits at one end
  for (let i = 0; i < 5; i++) pen.ball(gold, ...polar(0.05, i * 1.256 + 0.3, 0.64, -0.03), 0.042, 0.03, i * 1.256 + 0.3, 0.014);
}

function onion(pen: Pen, paint: Paint, color: string) {
  const { look, green } = paint;
  for (const [x, y, b] of [[-0.12, -1.02, 0.1], [0.14, -1.0, -0.1], [0.02, -1.08, 0]] as const) pen.limb(green, [[0, -0.72], [x * 0.5 + b * 0.4, -0.88], [x, y]], [0.035, 0.028, 0.008], 0.02);
  for (const a of [-0.3, -0.15, 0, 0.16, 0.3]) pen.curve(deep(look, color, 0.35), 0.014, [[a * 0.4, -0.02], [a * 0.7, 0.03], [a, 0.035]]);
  const body = (c: Ctx) => {
    c.moveTo(-0.04, -0.8);
    c.bezierCurveTo(-0.06, -0.62, -0.46, -0.62, -0.46, -0.3);
    c.bezierCurveTo(-0.46, -0.08, -0.22, 0, 0, 0);
    c.bezierCurveTo(0.22, 0, 0.46, -0.08, 0.46, -0.3);
    c.bezierCurveTo(0.46, -0.62, 0.06, -0.62, 0.05, -0.8);
    c.closePath();
  };
  heavy(pen, color, body, [0, -0.32, 0.46, 0.34], {
    skin: () => {
      for (const s of [-1, 1]) for (const k of [0.1, 0.24, 0.37]) pen.curve(deep(look, color, 0.3), 0.014, [[s * 0.012, -0.78], [s * k * 0.7, -0.55], [s * k * 1.05, -0.3], [s * k * 0.5, -0.01]]);
    },
  });
}

function corn(pen: Pen, paint: Paint) {
  const { look, gold, green } = paint;
  const cob = (c: Ctx) => {
    c.moveTo(-0.19, -0.1);
    c.bezierCurveTo(-0.24, -0.5, -0.17, -0.94, 0, -0.98);
    c.bezierCurveTo(0.17, -0.94, 0.24, -0.5, 0.19, -0.1);
    c.closePath();
  };
  for (const [x, y] of [[-0.12, -1.08], [0.02, -1.12], [0.13, -1.06]]) pen.curve(deep(look, gold, 0.3), 0.018, [[0, -0.94], [x * 0.5, -1.04], [x, y]]);
  heavy(pen, deep(look, gold, 0.28), cob, [0, -0.52, 0.22, 0.46], {
    shine: 0,
    skin: () => {
      for (let j = 0; j < 12; j++) for (let i = -2; i <= 2; i++) {
        const y = -0.93 + j * 0.075;
        const bulge = Math.sin(Math.PI * Math.min(0.62, 0.16 + (j / 12) * 0.62));
        const tone = i > 0 ? deep(look, gold, i * 0.1) : lerpColor(gold, look.pale, i === -1 ? 0.35 : 0.1);
        pen.box(tone, i * 0.08 * bulge - 0.036 * bulge, y + Math.abs(i) * 0.012, 0.072 * bulge, 0.066, 0.026, 0);
      }
    },
  });
  leaf(pen, deep(look, green, 0.2), [0.04, 0], [0.4, -0.62], 0.13, -0.14);
  leaf(pen, deep(look, green, 0.12), [-0.04, 0], [-0.42, -0.56], 0.13, 0.14);
  pen.form(green, (c) => {
    c.moveTo(0.0, 0.01);
    c.bezierCurveTo(-0.26, 0, -0.27, -0.3, -0.24, -0.54);
    c.bezierCurveTo(-0.14, -0.38, -0.04, -0.3, 0.02, -0.2);
    c.bezierCurveTo(0.08, -0.3, 0.16, -0.36, 0.25, -0.48);
    c.bezierCurveTo(0.28, -0.2, 0.24, 0, 0, 0.01);
  }, 0.024);
  for (const s of [-1, 1]) for (const k of [0.07, 0.14]) pen.curve(lerpColor(green, look.pale, 0.4), 0.012, [[s * k * 0.6, -0.02], [s * (k + 0.03), -0.18], [s * (k + 0.07), -0.36]]);
}

/** An open pod as long as a boat */
function peaPod(pen: Pen, paint: Paint) {
  const { look, green, leaf: fresh } = paint;
  pen.blob(deep(look, green, 0.32), [[-0.68, -0.34], [-0.4, -0.42], [0, -0.4], [0.4, -0.42], [0.68, -0.36], [0.4, -0.12], [0, -0.06], [-0.4, -0.12]], 0.024);
  for (let i = 0; i < 6; i++) {
    const r = [0.085, 0.105, 0.12, 0.12, 0.105, 0.085][i];
    const x = [-0.46, -0.29, -0.09, 0.13, 0.33, 0.5][i];
    heavy(pen, fresh, (c) => c.ellipse(x, -0.3, r, r, 0, 0, TAU), [x, -0.3, r, r]);
  }
  heavy(pen, green, (c) => {
    c.moveTo(-0.74, -0.38);
    c.bezierCurveTo(-0.5, -0.16, 0.5, -0.16, 0.74, -0.4);
    c.bezierCurveTo(0.6, 0.06, -0.6, 0.06, -0.74, -0.38);
  }, [0, -0.14, 0.7, 0.16], { shine: 0, skin: () => pen.curve(withAlpha(look.pale, 0.7), 0.022, [[-0.5, -0.17], [-0.2, -0.1], [0.1, -0.09]]) });
  pen.limb(green, [[-0.74, -0.38], [-0.82, -0.44], [-0.84, -0.52]], [0.026, 0.02, 0.026], 0.02);
  pen.curve(green, 0.02, [[0.73, -0.39], [0.8, -0.46], [0.86, -0.42], [0.82, -0.36], [0.78, -0.41]]);
}

/** As tall as a tree */
function broccoli(pen: Pen, paint: Paint) {
  const { look, green, leaf: fresh } = paint;
  const stem = lerpColor(fresh, look.pale, 0.35);
  heavy(pen, stem, (c) => {
    c.moveTo(-0.13, 0);
    c.quadraticCurveTo(-0.09, -0.3, -0.36, -0.52);
    c.lineTo(0.36, -0.52);
    c.quadraticCurveTo(0.09, -0.3, 0.13, 0);
    c.closePath();
  }, [0, -0.26, 0.3, 0.28], { shine: 0, skin: () => {
    for (const x of [-0.05, 0.03]) pen.curve(deep(look, stem, 0.25), 0.013, [[x, -0.03], [x * 0.9, -0.22], [x * 3, -0.45]]);
  } });
  const dark = deep(look, green, 0.12);
  for (const [x, y, r, by] of [[0.4, -0.56, 0.16, 0.24], [-0.4, -0.56, 0.16, 0.1], [0.24, -0.72, 0.19, 0.14], [-0.24, -0.74, 0.19, 0], [0, -0.82, 0.21, 0], [0.13, -0.56, 0.17, 0.1], [-0.14, -0.56, 0.17, 0]] as const) {
    const tone = deep(look, dark, by);
    const bumps = Array.from({ length: 11 }, (_, i) => polar(r * (i % 2 ? 1.1 : 0.94), (i / 11) * TAU, x, y));
    pen.blob(tone, bumps, 0.024);
    for (let i = 0; i < 9; i++) pen.disc(lerpColor(tone, look.pale, 0.3), ...polar(r * (0.25 + (i % 3) * 0.24), i * 2.4, x - r * 0.15, y - r * 0.15), r * 0.1);
  }
}

function turnip(pen: Pen, paint: Paint) {
  const { look, violet, white, green } = paint;
  for (const [x, y, b] of [[-0.42, -0.86, 0.12], [0.4, -0.84, -0.12], [-0.16, -1.02, 0.06], [0.18, -1.0, -0.06]] as const) leaf(pen, b > 0 ? green : deep(look, green, 0.16), [x * 0.1, -0.46], [x, y], 0.1, b);
  const body: readonly Dot[] = [[0, -0.52], [0.28, -0.48], [0.44, -0.26], [0.36, 0], [0.16, 0.14], [-0.16, 0.14], [-0.36, 0], [-0.44, -0.26], [-0.28, -0.48]];
  heavy(pen, white, (c) => traceSmooth(c, body), [0, -0.2, 0.44, 0.33], {
    skin: () => {
      pen.blob(violet, [[-0.6, -0.6], [0.6, -0.6], [0.5, -0.24], [0.2, -0.3], [0, -0.22], [-0.24, -0.29], [-0.5, -0.2]], 0);
      pen.blob(withAlpha(look.pale, 0.18), [[-0.4, -0.5], [-0.05, -0.5], [-0.12, -0.3], [-0.4, -0.28]], 0);
    },
  });
}

function pepper(pen: Pen, paint: Paint, color: string) {
  const { look, green } = paint;
  const lobe = (x: number, rx: number, by: number) => {
    const tone = deep(look, color, by);
    const trace = (c: Ctx) => traceSmooth(c, [[x, -0.62], [x + rx, -0.56], [x + rx * 1.05, -0.3], [x + rx * 0.66, -0.02], [x - rx * 0.5, 0], [x - rx * 1.0, -0.28], [x - rx, -0.56]]);
    heavy(pen, tone, trace, [x, -0.3, rx, 0.3], { shine: by ? 0.5 : 1 });
  };
  lobe(0.2, 0.18, 0.18);
  lobe(-0.2, 0.18, 0.08);
  lobe(0.0, 0.19, 0);
  pen.blob(green, [[-0.12, -0.58], [0, -0.66], [0.12, -0.58], [0.06, -0.55], [0, -0.52], [-0.06, -0.55]], 0.02);
  pen.limb(green, [[0, -0.6], [0.0, -0.7], [0.08, -0.77]], [0.034, 0.028, 0.036], 0.02);
}

/** Root vegetables that two arms can hold: 0 beetroot, 1 garlic, 2 radish, 3 potato, 4 chilli, 5 artichoke. The size is one unit. */
function smallOne(pen: Pen, paint: Paint, kind: number) {
  const { look, red, violet, white, green, wood } = paint;
  if (kind === 0 || kind === 2) {
    const color = kind ? red : lerpColor(violet, red, 0.4);
    for (const [x, b] of [[-0.3, 0.1], [0.32, -0.1], [0, 0.02]] as const) leaf(pen, green, [0, -0.62], [x, -1.15], 0.12, b);
    heavy(pen, color, (c) => {
      c.moveTo(0, -0.72);
      c.bezierCurveTo(0.5, -0.74, 0.52, -0.2, 0.08, -0.08);
      c.quadraticCurveTo(0.03, 0.02, 0.05, 0.14);
      c.quadraticCurveTo(-0.03, 0.04, -0.08, -0.08);
      c.bezierCurveTo(-0.52, -0.2, -0.5, -0.74, 0, -0.72);
    }, [0, -0.4, 0.38, 0.32], { skin: () => {
      if (kind) pen.disc(white, 0, 0, 0.2, 0.17);
    } });
  } else if (kind === 1) heavy(pen, white, (c) => {
    c.moveTo(-0.06, -0.92);
    c.bezierCurveTo(-0.08, -0.62, -0.46, -0.6, -0.42, -0.24);
    c.bezierCurveTo(-0.38, 0, -0.14, 0.02, 0, 0);
    c.bezierCurveTo(0.14, 0.02, 0.38, 0, 0.42, -0.24);
    c.bezierCurveTo(0.46, -0.6, 0.08, -0.62, 0.05, -0.94);
    c.closePath();
  }, [0, -0.36, 0.42, 0.4], { shine: 0.6, skin: () => {
    for (const s of [-1, 1]) pen.curve(withAlpha(violet, 0.6), 0.025, [[s * 0.02, -0.8], [s * 0.16, -0.5], [s * 0.14, 0]]);
  } });
  else if (kind === 3) heavy(pen, lerpColor(wood, look.pale, 0.36), (c) => traceSmooth(c, [[-0.4, -0.5], [-0.05, -0.72], [0.38, -0.6], [0.5, -0.24], [0.2, 0], [-0.24, -0.02], [-0.48, -0.2]]), [0, -0.36, 0.46, 0.34], { shine: 0.4, skin: () => {
    for (const [x, y] of [[-0.2, -0.4], [0.16, -0.5], [0.2, -0.2], [-0.12, -0.14]]) pen.arc(deep(look, wood, 0.4), 0.03, x, y, 0.05, 0.2, 2.6);
  } });
  else if (kind === 4) {
    pen.limb(red, [[0.24, -0.7], [0.22, -0.36], [-0.05, -0.1], [-0.4, -0.12]], [0.15, 0.15, 0.1, 0.012], 0.03);
    pen.curve(withAlpha(look.pale, 0.8), 0.035, [[0.17, -0.62], [0.15, -0.38], [-0.02, -0.2]]);
    pen.limb(green, [[0.24, -0.74], [0.24, -0.86], [0.34, -0.96]], [0.13, 0.05, 0.06], 0.03);
  } else {
    pen.limb(green, [[0, -0.1], [0, 0.06]], [0.08, 0.08], 0.03);
    for (let row = 0; row < 4; row++) for (let i = 0; i < 4 - (row % 2); i++) {
      const x = (i - (3 - (row % 2)) / 2) * (0.24 - row * 0.03);
      pen.blob(row % 2 ? green : lerpColor(green, violet, 0.25), [[x - 0.12, -0.6 + row * 0.13], [x, -0.86 + row * 0.13], [x + 0.12, -0.6 + row * 0.13], [x, -0.42 + row * 0.13]], 0.026);
    }
  }
}

// ── The fair ─────────

function rosette(pen: Pen, paint: Paint, x: number, y: number, r: number, color: string) {
  const { look, cream, gold } = paint;
  pen.at(x, y, r, (p) => {
    for (const s of [-1, 1]) p.poly(deep(look, color, 0.14), [[s * 0.1, 0.5], [s * 0.75, 2.05], [s * 0.42, 1.85], [s * 0.12, 2.2]], 0.16);
    const pleats = Array.from({ length: 24 }, (_, i) => polar(i % 2 ? 1.16 : 0.96, (i / 24) * TAU));
    p.poly(color, pleats, 0.16);
    p.disc(cream, 0, 0, 0.68);
    p.disc(gold, 0, 0, 0.44);
    p.disc(withAlpha(look.pale, 0.8), -0.14, -0.16, 0.12);
  });
}

function tent(pen: Pen, paint: Paint, color: string, wide: number, high: number, form: number) {
  const { look, cream, line, paints } = paint;
  const w = wide / 2;
  const eave = -high * 0.52;
  const top = -high;
  const n = 6;
  for (let i = 0; i < n; i++) pen.facet(i % 2 ? cream : color, [-w * 0.9 + (i / n) * w * 1.8, eave - 0.02], [-w * 0.9 + ((i + 1) / n) * w * 1.8, eave - 0.02], [-w * 0.94 + ((i + 1) / n) * w * 1.88, 0], [-w * 0.94 + (i / n) * w * 1.88, 0]);
  pen.stroke(line, 0.02, (c) => {
    c.moveTo(-w * 0.9, eave);
    c.lineTo(-w * 0.94, 0);
    c.lineTo(w * 0.94, 0);
    c.lineTo(w * 0.9, eave);
  });
  pen.form(deep(look, color, 0.7), (c) => {
    c.moveTo(-w * 0.3, 0);
    c.quadraticCurveTo(-w * 0.22, eave * 0.7, 0, eave);
    c.quadraticCurveTo(w * 0.22, eave * 0.7, w * 0.3, 0);
    c.closePath();
  }, 0.018);
  // The roof runs up to one or two poles
  const peaks = form < 0.6 ? [0] : [-w * 0.36, w * 0.36];
  const roof = (c: Ctx) => {
    c.moveTo(-w * 1.04, eave);
    if (peaks.length === 1) {
      c.quadraticCurveTo(-w * 0.3, eave - (high + eave) * 0.42, 0, top);
      c.quadraticCurveTo(w * 0.3, eave - (high + eave) * 0.42, w * 1.04, eave);
    } else {
      c.quadraticCurveTo(-w * 0.55, eave - 0.08, peaks[0], top * 0.94);
      c.quadraticCurveTo(0, top * 0.7, peaks[1], top * 0.94);
      c.quadraticCurveTo(w * 0.55, eave - 0.08, w * 1.04, eave);
    }
    c.closePath();
  };
  pen.form(cream, roof, 0.022);
  pen.clip(roof, () => {
    for (let i = 0; i < n; i += 2) {
      const [a, b] = [-w * 1.04 + (i / n) * w * 2.08, -w * 1.04 + ((i + 1) / n) * w * 2.08];
      const peak = peaks.length === 1 ? 0 : peaks[i < n / 2 ? 0 : 1];
      pen.facet(color, [a, eave], [b, eave], [peak + b * 0.05, top], [peak + a * 0.05, top]);
    }
  });
  for (let i = 0; i < n; i++) pen.form(i % 2 ? cream : color, (c) => {
    const [a, b] = [-w * 1.04 + (i / n) * w * 2.08, -w * 1.04 + ((i + 1) / n) * w * 2.08];
    c.moveTo(a, eave - 0.01);
    c.lineTo(b, eave - 0.01);
    c.quadraticCurveTo(b, eave + 0.07, (a + b) / 2, eave + 0.07);
    c.quadraticCurveTo(a, eave + 0.07, a, eave - 0.01);
  }, 0.016);
  for (const [i, x] of peaks.entries()) {
    const y = peaks.length === 1 ? top : top * 0.94;
    pen.line(line, 0.02, [x, y + 0.02], [x, y - 0.13]);
    pen.poly(paints[(i + 1) % paints.length], [[x + 0.005, y - 0.13], [x + 0.14, y - 0.095], [x + 0.005, y - 0.055]], 0.014);
  }
}

function ladder(pen: Pen, paint: Paint, from: Dot, to: Dot, wide = 0.11) {
  const turn = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const long = Math.hypot(to[1] - from[1], to[0] - from[0]);
  pen.at(from[0], from[1], 1, (p) => {
    const steps = Math.round(long / 0.09);
    for (const [w, tone] of [[0.04, paint.line], [0.022, lerpColor(paint.wood, paint.look.pale, 0.35)]] as const) {
      for (let i = 1; i < steps; i++) p.line(tone, w * 0.85, [(i / steps) * long, -wide / 2], [(i / steps) * long, wide / 2]);
      for (const s of [-1, 1]) p.line(tone, w, [0, (s * wide) / 2], [long, (s * wide) / 2]);
    }
  }, turn);
}

/** A yellow tape with marks and no numbers */
function tape(pen: Pen, paint: Paint, points: readonly Dot[], wide = 0.045) {
  const { gold, line, look } = paint;
  pen.curve(line, wide + 0.02, points);
  pen.curve(lerpColor(gold, look.pale, 0.3), wide, points);
  const spots = sampleLimb(points, [1], 5);
  for (let i = 1; i < spots.length - 1; i++) {
    const turn = Math.atan2(spots[i + 1][1] - spots[i - 1][1], spots[i + 1][0] - spots[i - 1][0]);
    const [nx, ny] = [Math.sin(turn) * wide * 0.5, -Math.cos(turn) * wide * 0.5];
    pen.line(line, 0.008, [spots[i][0] + nx, spots[i][1] + ny], [spots[i][0] - nx * (i % 3 ? -0.1 : 0.7), spots[i][1] - ny * (i % 3 ? -0.1 : 0.7)]);
  }
}

function wheel(pen: Pen, paint: Paint, x: number, y: number, r: number) {
  pen.ball(paint.line, x, y, r, r, 0, 0);
  pen.disc(paint.steel, x, y, r * 0.66);
  pen.disc(paint.line, x, y, r * 0.2);
}

function sparkle(pen: Pen, color: string, x: number, y: number, r: number) {
  pen.form(color, (c) => {
    c.moveTo(x, y - r);
    for (const [cx, cy, px, py] of [[0.12, -0.12, 0.7, 0], [0.12, 0.12, 0, 1], [-0.12, 0.12, -0.7, 0], [-0.12, -0.12, 0, -1]]) c.quadraticCurveTo(x + cx * r, y + cy * r, x + px * r, y + py * r);
  }, 0);
}

// ── People at the show ─────────

const POSES = {
  ahead: { hip: [0, -0.46], neck: [0.05, -0.77], hands: [[0.1, -0.44], [0.14, -0.45]], feet: [[-0.17, -0.03], [0.13, 0]], mood: 'puff' },
  behind: { hip: [0, -0.46], neck: [0.05, -0.77], hands: [[-0.12, -0.45], [-0.1, -0.44]], feet: [[-0.15, -0.03], [0.15, 0]], arms: [1, 1] },
  proud: { hip: [0, -0.46], neck: [0, -0.79], hands: [[-0.17, -0.5], [0.2, -1.0]], feet: [[-0.08, 0], [0.08, 0]], arms: [1, -1], face: 0, mood: 'laugh' },
  hug: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.13, -0.5], [0.13, -0.5]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'puff' },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -1.0], [0.2, -1.04]], feet: [[-0.1, 0], [0.1, 0]], face: 0, mood: 'laugh' },
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.14, -0.6], [0.2, -0.64]], feet: [[-0.07, 0], [0.07, 0]] },
  polish: { hip: [-0.02, -0.46], neck: [0.05, -0.77], hands: [[0.24, -0.6], [0.3, -0.82]], feet: [[-0.13, 0], [0.09, 0]], mood: 'smile' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.3, -0.84]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  climb: { hip: [-0.04, -0.44], neck: [0.04, -0.75], hands: [[0.22, -0.94], [0.24, -0.7]], feet: [[0.1, -0.18], [-0.02, 0]] },
  push: { hip: [-0.06, -0.4], neck: [0.14, -0.66], hands: [[0.36, -0.48], [0.38, -0.44]], feet: [[-0.34, -0.02], [-0.02, 0]], mood: 'puff' },
  pull: { hip: [-0.12, -0.38], neck: [-0.3, -0.62], hands: [[0.08, -0.5], [0.02, -0.47]], feet: [[0.14, 0], [0.06, 0]], mood: 'puff' },
  weep: { hip: [0, -0.46], neck: [0.02, -0.77], hands: [[0.1, -0.52], [0.18, -0.76]], feet: [[-0.07, 0], [0.07, 0]], mood: 'shut', nod: 0.12 },
  sit: { hip: [0, -0.06], neck: [-0.03, -0.39], hands: [[0.14, -0.16], [0.2, -0.2]], feet: [[0.26, 0.26], [0.3, 0.24]], mood: 'laugh' },
  nap: { hip: [0, -0.24], neck: [-0.14, -0.54], hands: [[0.08, -0.32], [0.1, -0.3]], feet: [[0.32, 0], [0.36, 0]], mood: 'sleep', nod: -0.12 },
  bend: { hip: [-0.1, -0.46], neck: [0.12, -0.7], hands: [[0.2, -0.44], [0.27, -0.66]], feet: [[-0.1, 0], [0.04, 0]], mood: 'open', nod: 0.15 },
  whistle: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.12, -0.82], [0.32, -0.7]], feet: [[-0.1, 0], [0.1, 0]], mood: 'puff' },
} satisfies Record<string, Pose>;

type Tool = (pen: Pen) => void;

interface Guest {
  mirror?: boolean;
  size?: number;
  turn?: number;
  child?: boolean;
  judge?: boolean;
  hat?: Hat;
  mood?: Mood;
  chest?: Tool;
  held?: readonly [Tool | null, Tool | null];
}

interface Show {
  /** Stands on the grass in the middle of the scene */
  pen: Pen;
  paint: Paint;
  /** Size of the vegetables */
  v: number;
  person(x: number, y: number, k: number, pose: keyof typeof POSES, guest?: Guest): void;
  /** Rosette `k` of this scene, when there is enough pride for it */
  prize(x: number, y: number, r: number, k: number): void;
}

const cloth = (color: string): Tool => (h) => h.blob(color, [[-0.02, -0.08], [0.08, -0.05], [0.07, 0.06], [-0.03, 0.09], [-0.08, 0.02]], 0.02);
const clipboard = (paint: Paint): Tool => (h) => {
  h.box(paint.wood, -0.02, -0.08, 0.13, 0.18, 0.015, 0.02);
  h.flat(paint.look.pale, 0, -0.055, 0.09, 0.13);
};

/** What there is to see. Every scene is about 1.5 wide and at most one high. */
const SCENES: readonly ((show: Show) => void)[] = [
  // The leek goes to the judges on a stretcher
  ({ pen, paint, v, person, prize }) => {
    shadow(pen, 0, 0.01, 0.8);
    person(0.04, -0.03, 2, 'cheer', { size: 0.52, mood: 'open', held: [null, (h) => {
      h.line(paint.line, 0.03, [0, 0.06], [0, -0.3]);
      const top = (c: Ctx) => {
        c.moveTo(-0.44, -0.2);
        c.quadraticCurveTo(-0.3, -0.52, 0, -0.52);
        c.quadraticCurveTo(0.3, -0.52, 0.44, -0.2);
        c.quadraticCurveTo(0.22, -0.28, 0, -0.2);
        c.quadraticCurveTo(-0.22, -0.28, -0.44, -0.2);
      };
      h.form(paint.red, top, 0.03);
      h.clip(top, () => h.facet(paint.cream, [0, -0.54], [-0.16, -0.18], [0.16, -0.18]));
    }] });
    person(-0.72, 0, 0, 'ahead');
    for (const y of [-0.235, -0.215]) pen.line(paint.line, 0.03, [-0.66, y], [0.68, y]);
    pen.blob(paint.cream, [[-0.56, -0.25], [0, -0.24], [0.56, -0.25], [0.44, -0.16], [0, -0.13], [-0.44, -0.16]], 0.022);
    pen.at(0, -0.31, 0.98 * v, (p) => leek(p, paint), -0.02);
    pen.line(paint.wood, 0.026, [-0.66, -0.215], [0.68, -0.215]);
    prize(0.24, -0.2, 0.05, 0);
    person(0.74, 0, 1, 'behind');
  },
  // The pumpkin needs a trailer
  ({ pen, paint, v, person, prize }) => {
    shadow(pen, 0, 0.01, 0.72, 0.06);
    person(-0.74, 0, 0, 'pull');
    pen.curve(paint.line, 0.024, [[-0.72, -0.24], [-0.62, -0.2], [-0.5, -0.11]]);
    for (const x of [-0.34, 0.34]) wheel(pen, paint, x, -0.06, 0.085);
    pen.at(0, -0.13, v, (p) => pumpkin(p, paint, paint.orange));
    pen.box(paint.wood, -0.56, -0.17, 1.12, 0.07, 0.02, 0.024);
    tape(pen, paint, [[-0.53 * v, -0.13 - 0.4 * v], [-0.26 * v, -0.13 - 0.3 * v], [0.1 * v, -0.13 - 0.28 * v], [0.42 * v, -0.13 - 0.36 * v]]);
    person(-0.2 * v, -0.12 - 0.69 * v, 1, 'sit', { size: 0.36, child: true });
    ladder(pen, paint, [0.72, 0.02], [0.44 * v, -0.13 - 0.52 * v]);
    person(0.62, -0.18, 2, 'climb', { mirror: true, judge: true, size: 0.48 });
    prize(-0.03, -0.42 * v, 0.07, 0);
  },
  // A carrot on a walk
  ({ pen, paint, v, person, prize }) => {
    shadow(pen, 0.02, 0.0, 0.42);
    // A camera on three legs
    for (const x of [-0.14, 0, 0.13]) pen.line(paint.line, 0.022, [-0.42, -0.36], [-0.42 + x, 0]);
    person(-0.68, 0, 0, 'bend');
    pen.box(paint.wood, -0.52, -0.48, 0.18, 0.14, 0.02, 0.022);
    pen.poly(deep(paint.look, paint.wood, 0.4), [[-0.34, -0.45], [-0.26, -0.47], [-0.26, -0.35], [-0.34, -0.37]], 0.018);
    pen.disc(paint.steel, -0.262, -0.41, 0.016, 0.04);
    pen.at(0.08, 0, 0.92 * v, (p) => carrot(p, paint));
    person(0.08 + 0.45 * v, 0, 1, 'cheer', { size: 0.36, child: true });
    prize(0.08 - 0.02 * v, -0.42 * v, 0.055, 0);
  },
  // The smallest radish wins
  ({ pen, paint, v, person, prize }) => {
    const { look, gold, red, wood } = paint;
    shadow(pen, 0, 0.0, 0.7);
    pen.box(lerpColor(wood, look.pale, 0.3), -0.62, -0.17, 0.44, 0.17, 0.01, 0.024);
    pen.box(lerpColor(wood, look.pale, 0.3), 0.18, -0.11, 0.44, 0.11, 0.01, 0.024);
    pen.box(lerpColor(wood, look.pale, 0.45), -0.22, -0.3, 0.44, 0.3, 0.01, 0.024);
    person(-0.42, -0.17, 1, 'hug', { mood: 'shut' });
    pen.at(-0.44, -0.29, 0.33 * v, (p) => smallOne(p, paint, 0), -0.55);
    person(0.42, -0.11, 2, 'hug', { mood: 'open' });
    pen.at(0.43, -0.2, 0.32 * v, (p) => smallOne(p, paint, 1), 0.35);
    person(0, -0.3, 0, 'proud', { size: 0.54, hat: 'straw', held: [null, (h) => {
      h.blob(red, [[-0.15, -0.04], [0, -0.07], [0.15, -0.04], [0.14, 0.03], [0, 0.045], [-0.14, 0.03]], 0.02);
      for (const x of [-0.15, 0.15]) h.disc(gold, x, 0, 0.022);
      h.at(0, -0.05, 0.13, (q) => smallOne(q, paint, 2), 0, false, 0.12);
      for (const a of [-2.5, -1.9, -1.25, -0.65]) h.line(gold, 0.018, polar(0.24, a, 0, -0.1), polar(0.31, a, 0, -0.1));
    }] });
    prize(0, -0.18, 0.075, 0);
    prize(-0.42, -0.1, 0.035, 1);
    prize(0.42, -0.07, 0.03, 2);
  },
  // The cabbage passes a hard test
  ({ pen, paint, v, person, prize }) => {
    shadow(pen, 0, 0.0, 0.62);
    pen.at(0.06, 0, 0.96 * v, (p) => cabbage(p, paint, paint.leaf));
    person(-0.62, 0, 0, 'point', { judge: true, held: [clipboard(paint), (h) => {
      h.line(paint.line, 0.036, [0, 0], [0.08, -0.05]);
      h.ball(withAlpha(paint.look.pale, 0.7), 0.18, -0.1, 0.12, 0.12, 0, 0.034);
    }] });
    person(0.1, -0.73 * v, 2, 'cheer', { size: 0.34, child: true });
    person(0.7, 0, 1, 'stand', { mirror: true, mood: 'puff' });
    prize(0.2, -0.36 * v, 0.06, 0);
  },
  // Two children polish the tomato
  ({ pen, paint, v, person, prize }) => {
    shadow(pen, 0, 0.0, 0.6);
    pen.at(0, 0, 1.0 * v, (p) => tomato(p, paint));
    pen.box(paint.wood, -0.76, -0.15, 0.26, 0.15, 0.015, 0.024);
    pen.line(deep(paint.look, paint.wood, 0.4), 0.014, [-0.74, -0.075], [-0.52, -0.075]);
    person(-0.64, -0.15, 0, 'polish', { size: 0.44, child: true, held: [null, cloth(paint.cream)] });
    person(0.66, 0, 1, 'polish', { mirror: true, held: [null, cloth(paint.paints[0])] });
    for (const [x, y, r] of [[-0.3, -0.62, 0.07], [0.36, -0.68, 0.055], [0.2, -0.24, 0.045]]) sparkle(pen, paint.look.pale, x * v, y * v, r);
    prize(0.02, -0.34 * v, 0.065, 0);
  },
  // An aubergine by wheelbarrow
  ({ pen, paint, v, person, prize }) => {
    const { look, line, green, wood } = paint;
    shadow(pen, 0.05, 0.0, 0.62);
    person(-0.68, 0, 0, 'push');
    pen.line(line, 0.036, [-0.5, -0.23], [0.36, -0.1]);
    pen.line(line, 0.03, [-0.1, -0.16], [-0.14, 0]);
    pen.at(0.17, -0.37 - 0.04 * v, 0.92 * v, (p) => aubergine(p, paint), -0.1);
    pen.poly(lerpColor(green, wood, 0.3), [[-0.24, -0.34], [0.46, -0.34], [0.34, -0.12], [-0.12, -0.12]], 0.026);
    pen.line(withAlpha(look.pale, 0.6), 0.016, [-0.18, -0.3], [0.4, -0.3]);
    wheel(pen, paint, 0.42, -0.08, 0.09);
    person(0.72, 0, 1, 'cheer', { size: 0.36, child: true });
    prize(0.1, -0.24, 0.045, 0);
  },
  // How long is a cucumber
  ({ pen, paint, v, person, prize }) => {
    shadow(pen, -0.6 * v, 0.0, 0.14);
    shadow(pen, 0.6 * v, 0.0, 0.14);
    person(0.0, 0, 3, 'nap', { size: 0.42 });
    pen.at(0, 0, v, (p) => cucumber(p, paint));
    tape(pen, paint, [[-0.72 * v, -0.18 * v], [-0.5 * v, -0.46 * v], [0, -0.62 * v], [0.5 * v, -0.46 * v], [0.72 * v, -0.18 * v]], 0.036);
    person(-0.84 * v, 0, 0, 'stand', { judge: true });
    person(0.84 * v, 0, 1, 'polish', { mirror: true, judge: true });
    person(0.06, -0.6 * v, 2, 'sit', { size: 0.38, child: true });
    prize(-0.34 * v, -0.3 * v, 0.05, 0);
  },
  // Nobody can look at the onion
  ({ pen, paint, v, person, prize }) => {
    shadow(pen, 0, 0.02, 0.5);
    pen.at(0, 0, 0.96 * v, (p) => onion(p, paint, lerpColor(paint.gold, paint.orange, 0.45)));
    const tissue: Tool = (h) => h.blob(paint.look.pale, [[-0.04, -0.05], [0.05, -0.03], [0.07, 0.07], [0.0, 0.12], [-0.05, 0.05]], 0.02);
    const drops: Tool = (h) => {
      for (const [x, y] of [[0.1, 0.02], [0.12, 0.12], [0.07, 0.2]]) h.ball(lerpColor(paint.steel, paint.look.pale, 0.5), x, y, 0.018, 0.028, 0, 0.014);
    };
    person(-0.6, 0, 0, 'weep', { held: [null, tissue], chest: drops });
    person(-0.84, 0.02, 2, 'weep', { size: 0.4, child: true, held: [null, tissue] });
    person(0.62, 0, 1, 'weep', { mirror: true, judge: true, held: [clipboard(paint), tissue] });
    prize(0.06, -0.24 * v, 0.06, 0);
  },
  // Corn as high as a house
  ({ pen, paint, v, person, prize }) => {
    shadow(pen, 0, 0.0, 0.4);
    pen.at(0, 0, 0.98 * v, (p) => corn(p, paint));
    ladder(pen, paint, [-0.52, 0.02], [-0.2 * v, -0.84 * v]);
    person(-0.42, -0.24, 0, 'climb', { judge: true, size: 0.48 });
    person(0.62, 0, 1, 'point', { mirror: true });
    person(0.42, 0.04, 2, 'stand', { size: 0.34, child: true, held: [null, (h) => {
      for (const [x, y] of [[-0.05, -0.16], [0.03, -0.2], [0.09, -0.15], [0.02, -0.13]]) h.ball(paint.cream, x, y, 0.05, 0.05, 0, 0.018);
      h.poly(paint.red, [[-0.1, -0.13], [0.13, -0.13], [0.09, 0.09], [-0.06, 0.09]], 0.022);
      h.facet(paint.cream, [-0.02, -0.12], [0.05, -0.12], [0.04, 0.08], [0, 0.08]);
    }] });
    prize(0.02, -0.2 * v, 0.06, 0);
  },
  // Peas like cannon balls
  ({ pen, paint, v, person, prize }) => {
    shadow(pen, 0, 0.0, 0.66);
    person(-0.14, -0.1, 2, 'cheer', { size: 0.42, child: true });
    person(0.3, -0.1, 3, 'sit', { size: 0.4, child: true });
    pen.at(0, 0, 0.92 * v, (p) => peaPod(p, paint));
    person(-0.8, 0, 0, 'push', { size: 0.46 });
    pen.at(-0.52, -0.12 * v, v, (p) => heavy(p, paint.leaf, (c) => c.ellipse(0, 0, 0.12, 0.12, 0, 0, TAU), [0, 0, 0.12, 0.12]));
    person(0.8, 0, 1, 'stand', { mirror: true, judge: true, held: [null, clipboard(paint)] });
    prize(0.05, -0.14 * v, 0.05, 0);
  },
  // Grandmother naps in the shade of the broccoli
  ({ pen, paint, v, person, prize }) => {
    const { look, red, cream, wood, line } = paint;
    shadow(pen, 0, 0.02, 0.72, 0.09);
    pen.at(0, 0, 0.94 * v, (p) => broccoli(p, paint));
    // A deck chair
    for (const [a, b] of [[[-0.62, 0.02], [-0.32, -0.22]], [[-0.36, 0.02], [-0.64, -0.36]]] as const) pen.line(line, 0.03, a, b);
    pen.curve(red, 0.06, [[-0.64, -0.36], [-0.54, -0.13], [-0.32, -0.2]]);
    person(-0.5, 0.02, 0, 'nap', { hat: 'straw' });
    // Picnic
    pen.poly(cream, [[0.2, 0.05], [0.66, 0.05], [0.74, -0.03], [0.28, -0.03]], 0.02);
    for (const [i, x] of [0.3, 0.42, 0.54, 0.64].entries()) pen.facet(withAlpha(red, 0.8), [x - 0.02 + (i % 2) * 0.02, i % 2 ? 0.01 : 0.05], [x + 0.04 + (i % 2) * 0.02, i % 2 ? 0.01 : 0.05], [x + 0.07, i % 2 ? -0.03 : 0.01], [x + 0.01, i % 2 ? -0.03 : 0.01]);
    pen.box(wood, 0.32, -0.12, 0.17, 0.12, 0.02, 0.022);
    pen.arc(deep(look, wood, 0.3), 0.022, 0.405, -0.12, 0.07, Math.PI, TAU);
    person(0.64, -0.02, 1, 'sit', { mirror: true, size: 0.4, child: true });
    prize(0, -0.2 * v, 0.05, 0);
  },
  // The turnip does not want to come out
  ({ pen, paint, v, person, prize }) => {
    const { look, wood, line } = paint;
    const soil = deep(look, wood, 0.25);
    pen.at(0.42, 0, 0.9 * v, (p) => turnip(p, paint));
    pen.blob(soil, [[0.42 - 0.52 * v, 0.06], [0.42 - 0.44 * v, -0.04], [0.42 - 0.3 * v, 0.0], [0.42 - 0.1 * v, -0.03], [0.42 + 0.12 * v, 0.01], [0.42 + 0.34 * v, -0.04], [0.42 + 0.52 * v, 0.06], [0.42, 0.11]], 0.022);
    for (const [x, y] of [[-0.06, 0.05], [0.24, 0.06], [0.78, 0.05]]) pen.ball(soil, x, y, 0.025, 0.018, 0, 0.014);
    pen.curve(line, 0.026, [[0.36, -0.52 * v], [0.05, -0.36], [-0.2, -0.24], [-0.62, -0.2]]);
    person(-0.08, 0, 0, 'pull');
    person(-0.4, 0, 1, 'pull', { size: 0.46 });
    person(-0.7, 0.01, 2, 'pull', { size: 0.36, child: true });
    prize(0.44, -0.22 * v, 0.06, 0);
  },
  // Somebody has already tasted the lettuce
  ({ pen, paint, v, person, prize }) => {
    const { look, orange, gold, leaf: fresh, line } = paint;
    shadow(pen, -0.02, 0.0, 0.8);
    pen.at(-0.3, 0, 0.8 * v, (p) => cabbage(p, paint, lerpColor(fresh, gold, 0.25), true));
    const slug = lerpColor(gold, look.pale, 0.4);
    // The snail looks away
    pen.limb(slug, [[0.86, -0.02], [0.6, -0.05], [0.34, -0.06], [0.22, -0.2], [0.2, -0.36]], [0.012, 0.045, 0.07, 0.066, 0.06], 0.024);
    for (const [x, y] of [[0.12, -0.52], [0.26, -0.54]]) {
      pen.line(line, 0.034, [0.2, -0.38], [x, y]);
      pen.line(slug, 0.02, [0.2, -0.38], [x, y]);
      pen.ball(slug, x, y, 0.028, 0.028, 0, 0.018);
      pen.disc(line, x + 0.01, y, 0.012);
    }
    pen.arc(line, 0.014, 0.18, -0.33, 0.025, 0.2, 2.4);
    for (const [x, y] of [[0.1, -0.28], [0.06, -0.2], [0.12, -0.16]]) pen.ball(fresh, x, y, 0.02, 0.014, 0.4, 0.012);
    heavy(pen, orange, (c) => c.ellipse(0.52, -0.27, 0.23, 0.22, 0, 0, TAU), [0.52, -0.27, 0.23, 0.22], { skin: () => pen.curve(deep(look, orange, 0.45), 0.026, Array.from({ length: 20 }, (_, i) => polar(0.19 - i * 0.0092, i * 0.66 + 1.2, 0.52, -0.26))) });
    person(-0.86, 0, 0, 'whistle', { judge: true });
    prize(-0.3, -0.24 * v, 0.05, 0);
  },
  // The table of the smaller ones
  ({ pen, paint, v, person, prize }) => {
    const { cream, paints, look } = paint;
    shadow(pen, 0, 0.01, 0.7);
    person(-0.3, 0.0, 1, 'stand', { mood: 'open' });
    person(0.36, 0.0, 2, 'cheer', { size: 0.48 });
    for (const [i, x] of [-0.46, -0.16, 0.14, 0.44].entries()) pen.at(x, -0.27, 0.235 * v, (p) => smallOne(p, paint, [3, 5, 4, 0][i]), 0, false, 0.08);
    pen.box(cream, -0.64, -0.29, 1.28, 0.27, 0.01, 0.024);
    for (let i = 0; i < 8; i++) pen.form(paints[i % paints.length], (c) => {
      c.moveTo(-0.64 + i * 0.16, -0.29);
      c.lineTo(-0.48 + i * 0.16, -0.29);
      c.quadraticCurveTo(-0.56 + i * 0.16, -0.13, -0.64 + i * 0.16, -0.29);
    }, 0.014);
    pen.line(deep(look, cream, 0.3), 0.014, [-0.62, -0.05], [0.62, -0.05]);
    person(-0.76, 0.02, 0, 'bend', { judge: true });
    for (const [i, x] of [-0.46, 0.14, 0.44].entries()) prize(x, -0.12, 0.034, i);
  },
  // The pepper weighs more than three people
  ({ pen, paint, v, person, prize }) => {
    const { wood, line, steel, red } = paint;
    shadow(pen, -0.4, 0.01, 0.4);
    shadow(pen, 0.05, 0.02, 0.2);
    pen.poly(steel, [[-0.04, -0.3], [0.14, -0.3], [0.24, 0], [-0.14, 0]], 0.024);
    const beam = (x: number, y: number): Dot => [0.05 + x * 0.955 + y * 0.29, -0.3 - x * 0.29 + y * 0.955];
    person(...beam(0.42, -0.02), 1, 'sit', { size: 0.4, mirror: true });
    person(...beam(0.68, -0.02), 2, 'cheer', { size: 0.4, child: true });
    pen.line(line, 0.07, beam(-0.8, 0), beam(0.8, 0));
    pen.line(wood, 0.044, beam(-0.8, 0), beam(0.8, 0));
    pen.disc(line, 0.05, -0.3, 0.03);
    pen.at(...beam(-0.56, -0.02), 0.82 * v, (p) => pepper(p, paint, red), -0.29);
    prize(...beam(-0.56, -0.24 * v), 0.055, 0);
    person(0.36, 0.02, 0, 'point', { judge: true, size: 0.46, mirror: true });
  },
];

// scheme-mode: semantic — bg tints the meadow, foregrounds for vegetables, tents and clothes
export const giantVegetableShow: PatternGenerator = {
  name: 'giant-vegetable-show',
  displayName: 'Giant Vegetable Show',
  description:
    'The day of the giant vegetable show: a leek rides on a stretcher, a pumpkin needs a trailer, a carrot walks on two legs, judges climb ladders with a tape, a tiny radish wins the first prize, and a snail has already tasted the lettuce.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const v = getParam(options, paramDefs, 'vegetableSize');
    const pride = getParam(options, paramDefs, 'pride');
    const fair = getParam(options, paramDefs, 'fair');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4, 84);
    const [slideX, slideY, firstScene, sceneStep, wave] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.86, 1.06];
    const [offX, offY] = [(slideX - 0.5) * across, 0.42 + (slideY - 0.5) * down * 0.5];
    const line = lerpColor(ink, pale, night ? 0.02 : 0.05);
    const paints = single ? [look.brights[1], look.brights[0], look.brights[2]] : look.brights.map((color) => vivid(look, color));
    const tone = (level: number) => toned(look, look.brights[0], level);
    const paint: Paint = {
      look,
      line,
      paints,
      grass: single ? tone(night ? 0.24 : 0.78) : lerpColor(near(look, 105, night ? 0.24 : 0.76), bg, night ? 0.2 : 0.25),
      cream: lerpColor(pale, near(look, 44, 0.85), single ? 0 : 0.18),
      gold: near(look, 46, 0.72),
      red: single ? tone(0.36) : near(look, 4, 0.48),
      orange: single ? tone(0.52) : toned(look, lerpColor(near(look, 6, 0.56), near(look, 46, 0.66), 0.5), 0.58),
      green: single ? tone(0.4) : near(look, 130, 0.46),
      leaf: single ? tone(0.6) : near(look, 100, 0.6),
      violet: single ? tone(0.26) : near(look, 285, night ? 0.44 : 0.36),
      white: lerpColor(pale, near(look, 80, 0.85), 0.1),
      wood: single ? tone(0.44) : near(look, 30, 0.44),
      steel: lerpColor(ink, pale, 0.72),
    };
    const rows = [Math.floor((-halfY - offY) / down), Math.ceil((halfY - offY + 1.0) / down)];
    const stride = pick([1, 3, 5, 7], sceneStep);

    for (let row = rows[0]; row <= rows[1]; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const ridge = (x: number) => ground - 0.6 + 0.06 * Math.sin(x * 1.3 + row * 2 + wave * TAU) + 0.03 * Math.sin(x * 2.9 + row);
      const meadow = wrap(row, 2) ? paint.grass : deep(look, paint.grass, 0.07);
      const hill = (c: Ctx) => {
        for (let x = -halfX - 0.2; x <= halfX + 0.3; x += 0.2) c.lineTo(x, ridge(x));
        c.lineTo(halfX + 0.3, ground + down);
        c.lineTo(-halfX - 0.2, ground + down);
        c.closePath();
      };
      pen.form(meadow, hill, 0.02);
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const cols = Array.from({ length: to - from + 1 }, (_, i) => from + i);

      // Tents, trees and bunting stand behind
      for (const [i, col] of cols.entries()) {
        if (i === 0) continue;
        const [a, b] = [shift + (col - 0.5) * across, shift + (col + 0.5) * across];
        const high = ground - 1.0;
        pen.line(line, 0.034, [a, ground - 0.33], [a, high]);
        pen.line(paint.wood, 0.018, [a, ground - 0.33], [a, high]);
        const sag = (t: number): Dot => [mix(a, b, t), high + 0.02 + Math.sin(t * Math.PI) * 0.16];
        pen.curve(line, 0.014, [0, 0.25, 0.5, 0.75, 1].map(sag));
        const flags = Math.round(5 + fair * 6);
        for (let k = 0; k < flags; k++) {
          const [[x0, y0], [x1, y1]] = [sag((k + 0.18) / flags), sag((k + 0.82) / flags)];
          pen.poly(paints[wrap(k + col, paints.length)], [[x0, y0], [x1, y1], [(x0 + x1) / 2, (y0 + y1) / 2 + 0.1]], 0.012);
        }
      }
      for (const col of cols) {
        const x = shift + (col + 0.5) * across;
        const [there, hue, form, dx, big, second] = rolls(placeAt(row, col, 1), 6);
        if (there < fair * 1.15) pen.at(x + (dx - 0.5) * 0.3, ground - 0.3, 0.9 + big * 0.25, (p) => tent(p, paint, pick(paints, hue), 0.72, 0.72, form), 0, false, 0.018);
        if (second < fair * 0.9 - 0.1) pen.at(x - across * 0.5 + (big - 0.5) * 0.6, ground - 0.36, 0.72, (p) => tent(p, paint, pick(paints, (hue + 0.4) % 1), 0.7, 0.66, 1 - form), 0, false, 0.02);
      }
      // Grass and daisies
      for (let i = Math.floor((-halfX - shift) / 0.31) - 1; i * 0.31 + shift < halfX + 0.3; i++) {
        const [dx, dy, kind] = rolls(placeAt(row, i, 2), 3);
        const [x, y] = [shift + (i + dx) * 0.31, ground + 0.1 + dy * 0.26];
        if (kind < 0.4) {
          for (const k of [0, 1, 2, 3]) pen.disc(pale, ...polar(0.017, k * 1.57, x, y), 0.013);
          pen.disc(paint.gold, x, y, 0.011);
        } else for (const k of [-1, 0, 1]) pen.line(deep(look, paint.grass, 0.24), 0.014, [x + k * 0.016, y], [x + k * 0.034, y - 0.05 - (k ? 0 : 0.02)]);
      }

      for (const col of cols) {
        const x = shift + col * across;
        const own = placeAt(row, col, 3);
        const prizes = rolls(own, 4);
        const ribbon = own();
        const serial = (col + row * 5) * stride + Math.floor(firstScene * SCENES.length);
        pen.at(x, ground, 1, (p) => SCENES[wrap(serial, SCENES.length)]({
          pen: p,
          paint,
          v,
          person(px, py, k, pose, { mirror = false, size = 0.5, turn = 0, child = false, judge = false, hat, mood, chest, held } = {}) {
            const own = guestAt(row, col, k);
            const wear = wearOf(look, own, paint.grass, paints);
            const hatRoll = own();
            wear.child = child;
            wear.hat = hat ?? (judge ? 'top' : hatRoll < 0.3 ? 'straw' : hatRoll < 0.42 ? 'scarf' : hatRoll < 0.54 ? 'cap' : hatRoll < 0.62 ? 'band' : 'none');
            if (child && wear.style === 6) wear.style = 5;
            if (judge) Object.assign(wear, { top: lerpColor(ink, pale, night ? 0.3 : 0.2), low: lerpColor(ink, pale, 0.5), hatColor: lerpColor(ink, pale, night ? 0.24 : 0.12), cloth: 0, legs: 'trousers', sleeve: 0.95 });
            const plan: Pose = POSES[pose];
            p.disc(withAlpha(ink, 0.2), px, py + 0.005, 0.12 * size, 0.03 * size);
            p.at(px, py, size, (q) => drawPerson(q, wear, mood ? { ...plan, mood } : plan, {
              chest: chest ?? (judge ? (r) => rosette(r, paint, 0.03, 0.12, 0.035, paint.red) : undefined),
              held,
            }), turn, mirror, 0.034);
          },
          prize(px, py, r, k) {
            if (prizes[k] < pride * 1.1) rosette(p, paint, px, py, r * (0.75 + pride * 0.45), paints[wrap(k + Math.floor(ribbon * 7), paints.length)]);
          },
        }), 0, false, 0.018);
      }
    }
    ctx.restore();
  },
};
