import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bandWidth', label: 'Band Width', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'weaving', label: 'Weaving', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'street', label: 'Street', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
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

// ── Small helpers ─────────

const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];

// ── What the bands are made of: each figure fills a piece that is `l` long and `w` wide ─────────

interface Yarn { ground: string; one: string; two: string; three: string }
type Figure = (pen: Pen, yarn: Yarn, l: number, w: number) => void;

const FIGURES: readonly Figure[] = [
  (pen, { one, two }, l, w) => { // Zigzag
    for (const [k, color] of [[-0.3, one], [0.0, two], [0.3, one]] as const) pen.line(color, w * 0.13, ...[0, 1, 2, 3, 4].map((i): Dot => [(i / 4) * l, k * w + (i % 2 ? 0.13 : -0.13) * w]));
  },
  (pen, { one, two }, l, w) => { // Checks
    for (let i = 0; i < 6; i++) for (let j = 0; j < 4; j++) if ((i + j) % 2) pen.flat(j < 2 ? one : two, (i * l) / 6, (j / 4 - 0.5) * w, l / 6, w / 4);
  },
  (pen, { one, two, three }, l, w) => { // Diamonds in each other
    pen.facet(one, [0, 0], [l / 2, -w / 2], [l, 0], [l / 2, w / 2]);
    pen.facet(two, [l * 0.18, 0], [l / 2, -w * 0.32], [l * 0.82, 0], [l / 2, w * 0.32]);
    pen.facet(three, [l * 0.35, 0], [l / 2, -w * 0.15], [l * 0.65, 0], [l / 2, w * 0.15]);
  },
  (pen, { one, two }, l, w) => { // Stairs from both sides
    for (let i = 0; i < 4; i++) {
      const long = l * (1 - i * 0.24);
      pen.flat(i % 2 ? two : one, (l - long) / 2, -w / 2 + i * w * 0.115, long, w * 0.12);
      pen.flat(i % 2 ? one : two, (l - long) / 2, w / 2 - (i + 1) * w * 0.115, long, w * 0.12);
    }
  },
  (pen, { one, two, three }, l, w) => { // Arrows that go to the stone
    for (let i = 0; i < 4; i++) pen.facet([one, two, three, two][i], [i * l * 0.25, -w / 2], [i * l * 0.25 + l * 0.1, -w / 2], [i * l * 0.25 + l * 0.24, 0], [i * l * 0.25 + l * 0.1, w / 2], [i * l * 0.25, w / 2], [i * l * 0.25 + l * 0.14, 0]);
  },
  (pen, { one, two }, l, w) => { // Combs
    for (let i = 0; i < 6; i++) pen.flat(i % 2 ? one : two, (i + 0.2) * (l / 6), i % 2 ? -w / 2 : -w * 0.1, l * 0.1, w * 0.6);
  },
  (pen, { one, two, three }, l, w) => { // Hourglass
    pen.facet(one, [0, -w / 2], [l, w / 2], [l, -w / 2], [0, w / 2]);
    pen.facet(two, [l * 0.2, -w / 2], [l * 0.8, -w / 2], [l / 2, -w * 0.12]);
    pen.facet(two, [l * 0.2, w / 2], [l * 0.8, w / 2], [l / 2, w * 0.12]);
    pen.disc(three, l / 2, 0, w * 0.09);
  },
  (pen, { one, two, three }, l, w) => { // Boxes
    pen.flat(one, l * 0.08, -w * 0.4, l * 0.84, w * 0.8);
    pen.flat(two, l * 0.24, -w * 0.25, l * 0.52, w * 0.5);
    pen.flat(three, l * 0.4, -w * 0.11, l * 0.2, w * 0.22);
  },
  (pen, { one, two }, l, w) => { // Bars
    for (let i = 0; i < 5; i++) pen.flat(i % 2 ? two : one, (i + 0.15) * (l / 5), -w / 2, l * (i % 2 ? 0.05 : 0.12), w);
  },
  (pen, { one, two }, l, w) => { // Fish bones
    pen.flat(two, 0, -w * 0.045, l, w * 0.09);
    for (let i = 0; i < 5; i++) for (const s of [-1, 1]) pen.line(one, w * 0.11, [(i + 0.1) * (l / 5), s * w * 0.42], [(i + 0.75) * (l / 5), s * w * 0.1]);
  },
  (pen, { one, two, three }, l, w) => { // A small fish
    pen.facet(one, [l * 0.08, 0], [l * 0.36, -w * 0.36], [l * 0.66, 0], [l * 0.36, w * 0.36]);
    pen.facet(two, [l * 0.6, 0], [l * 0.9, -w * 0.34], [l * 0.9, w * 0.34]);
    pen.flat(three, l * 0.24, -w * 0.12, l * 0.08, w * 0.14);
  },
  (pen, { one, two, three }, l, w) => { // Plus signs
    for (const [x, y, color] of [[0.24, -0.2, one], [0.74, -0.2, two], [0.49, 0.2, three], [0.0, 0.2, two], [0.98, 0.2, one]] as const) {
      pen.flat(color, x * l - l * 0.11, y * w - w * 0.06, l * 0.22, w * 0.12);
      pen.flat(color, x * l - l * 0.035, y * w - w * 0.18, l * 0.07, w * 0.36);
    }
  },
  (pen, { one, two }, l, w) => { // Long stripes with a gate
    for (const [y, color] of [[-0.36, one], [-0.12, two], [0.12, two], [0.36, one]] as const) pen.flat(color, 0, (y - 0.06) * w, l, w * 0.12);
    pen.flat(one, l * 0.42, -w / 2, l * 0.16, w);
  },
  (pen, { one, two, three }, l, w) => { // Teeth
    for (let i = 0; i < 3; i++) {
      pen.facet(one, [(i * l) / 3, -w / 2], [((i + 1) * l) / 3, -w / 2], [((i + 0.5) * l) / 3, w * 0.02]);
      pen.facet(two, [(i * l) / 3, w / 2], [((i + 1) * l) / 3, w / 2], [((i + 0.5) * l) / 3, w * 0.08]);
      pen.disc(three, ((i + 0.5) * l) / 3, -w * 0.34, w * 0.05);
    }
  },
];

interface Street {
  look: Look;
  yarns: readonly Yarn[];
  hues: Record<'red' | 'blue' | 'gold' | 'green' | 'orange' | 'plum' | 'teal', string>;
  white: string;
  wood: string;
  dark: string;
  straw: string;
  stone: string;
  shadow: string;
}

/** A finished piece along x from 0 to `long`; `k` chooses the two figures that take turns */
function strip(pen: Pen, street: Street, k: number, long: number, w: number, from = 0, seg = 0.3) {
  const yarn = nth(street.yarns, k);
  const [a, b] = [nth(FIGURES, k), nth(FIGURES, k * 3 + 5)];
  const l = seg * 0.78;
  const area = (c: Ctx) => c.rect(from, -w / 2, long - from, w);
  pen.form(yarn.ground, area, 0);
  pen.clip(area, () => {
    for (let i = Math.floor(from / seg); i * seg < long; i++) {
      pen.at(i * seg + seg * 0.12, 0, 1, (p) => (i % 2 ? b : a)(p, i % 4 < 2 ? yarn : { ...yarn, one: yarn.two, two: yarn.one }, l, w));
      pen.flat(yarn.three, i * seg - seg * 0.055, -w / 2, seg * 0.11, w);
    }
  });
}

// ── The street ─────────

interface Place { street: Street; own: readonly number[]; k: number; who: (i: number, change?: Partial<Wear>) => Wear }
const TALL = 0.74;

function basket(pen: Pen, { straw, look }: Street, w: number, h: number) {
  pen.form(straw, (c) => {
    c.moveTo(-w / 2, -h);
    c.quadraticCurveTo(-w * 0.52, -h * 0.2, -w * 0.34, 0);
    c.lineTo(w * 0.34, 0);
    c.quadraticCurveTo(w * 0.52, -h * 0.2, w / 2, -h);
    c.closePath();
  });
  const dark = deep(look, straw, 0.3);
  for (const t of [0.3, 0.62]) pen.line(dark, 0.02, ...[0, 1, 2, 3, 4, 5, 6].map((i): Dot => [(i / 6 - 0.5) * w * 0.88, -h * t + (i % 2 ? 0.014 : -0.014)]));
  pen.ball(light(look, straw, 0.25), 0, -h, w / 2, w * 0.13);
}

function spools(pen: Pen, street: Street, k: number) {
  basket(pen, street, 0.4, 0.2);
  for (const [i, [x, y]] of ([[-0.11, -0.23], [0.1, -0.23], [0, -0.28], [-0.02, -0.2]] as const).entries()) {
    const { ground, one } = nth(street.yarns, k + i * 2);
    const color = i % 2 ? ground : one;
    pen.ball(color, x, y, 0.082, 0.074);
    for (const s of [-1, 0, 1]) pen.arc(deep(street.look, color, 0.3), 0.009, x + s * 0.02, y + 0.05, 0.075, -2.3, -0.9);
  }
}

function hen(pen: Pen, color: string, comb: string, beak: string, ink: string) {
  pen.blob(color, [[-0.2, -0.32], [-0.08, -0.2], [0.05, -0.22], [0.11, -0.36], [0.2, -0.36], [0.2, -0.22], [0.12, -0.08], [-0.04, -0.05], [-0.15, -0.14]]);
  pen.blob(lerpColor(color, ink, 0.25), [[-0.08, -0.18], [0.06, -0.17], [0.0, -0.09]], 0);
  for (const x of [0.11, 0.15, 0.19]) pen.disc(comb, x, -0.395, 0.024);
  pen.facet(beak, [0.2, -0.32], [0.27, -0.29], [0.2, -0.27]);
  pen.disc(ink, 0.165, -0.315, 0.013);
  for (const x of [-0.01, 0.06]) pen.line(beak, 0.016, [x, -0.06], [x, 0], [x + 0.04, 0]);
}

/** Weaver, stool and frame. The band leaves at 0.3 and runs to the right. */
function loom(pen: Pen, { street, k, own, who }: Place, roof: boolean) {
  const { wood, dark, look, straw, hues } = street;
  const yarn = nth(street.yarns, k);
  const old = own[2] < 0.25;
  const young = own[2] > 0.8;
  const size = young ? TALL * 0.84 : TALL * 0.98;
  // Far posts
  for (const x of [0.2, 0.66]) pen.box(dark, x, -0.86, 0.034, 0.8, 0.01);
  pen.box(wood, -0.32, -0.15, 0.3, 0.045, 0.012);
  for (const x of [-0.28, -0.08]) pen.box(wood, x, -0.12, 0.034, 0.12, 0.008);
  const wear = who(0, { ...(old ? { style: 6, hair: lerpColor(look.ink, look.pale, 0.8) } : {}), child: young, legs: own[3] < 0.4 ? 'skirt' : 'shorts' });
  pen.at(-0.17, 0, size, (p) => drawPerson(p, { ...wear, shoe: wear.skin }, {
    hip: [0, -0.24], neck: [0.05, -0.56], hands: [[0.38, -0.36], [0.32, -0.42]], feet: [[0.56, -0.09], [0.47, -0.05]], face: 1, mood: nth(['smile', 'shut', 'laugh', 'puff'] as const, k), nod: 0.12, legs: [-1, -1],
  }));
  // The finished part is rolled up on the lap
  pen.disc(deep(look, yarn.ground, 0.25), 0.03, -0.24, 0.07);
  pen.ball(yarn.ground, 0.03, -0.24, 0.062, 0.062);
  pen.disc(yarn.one, 0.03, -0.24, 0.036);
  pen.disc(yarn.three, 0.03, -0.24, 0.016);
  pen.poly(yarn.ground, [[0.03, -0.3], [0.24, -0.2], [0.42, -0.06], [0.36, 0.06], [0.18, -0.08], [0.03, -0.19]]);
  pen.facet(yarn.one, [0.1, -0.272], [0.15, -0.255], [0.15, -0.165], [0.1, -0.18]);
  pen.facet(yarn.two, [0.26, -0.185], [0.31, -0.145], [0.25, -0.022], [0.2, -0.065]);
  // Strings go to the toes
  for (const [x, foot] of [[0.33, 0.25], [0.43, 0.33]]) {
    pen.line(dark, 0.011, [x, -0.78], [x, -0.4]);
    pen.line(dark, 0.011, [x, -0.2], [foot, -0.06]);
    pen.box(nth([hues.gold, hues.red, hues.teal], k), x - 0.02, -0.42, 0.04, 0.26, 0.01);
    for (let i = 0; i < 4; i++) pen.line(look.pale, 0.009, [x - 0.016, -0.38 + i * 0.055], [x + 0.016, -0.38 + i * 0.055]);
  }
  // Near posts and beams
  for (const x of [0.14, 0.6]) pen.box(wood, x, -0.82, 0.042, 0.86, 0.012);
  pen.box(wood, 0.08, -0.82, 0.64, 0.045, 0.014);
  if (roof) {
    pen.box(dark, -0.44, -0.95, 0.034, 0.95, 0.01);
    pen.poly(straw, [[-0.62, -0.9], [-0.42, -1.16], [0.62, -1.16], [0.84, -0.9]]);
    const line = deep(look, straw, 0.26);
    for (let i = 0; i < 13; i++) pen.line(line, 0.014, [-0.4 + i * 0.083, -1.13], [-0.56 + i * 0.112, -0.93]);
    for (let i = 0; i < 12; i++) pen.facet(straw, [-0.6 + i * 0.118, -0.91], [-0.5 + i * 0.118, -0.91], [-0.55 + i * 0.118, -0.84]);
    pen.line(line, 0.016, [-0.53, -1.02], [0.74, -1.02]);
  }
}

type Act = readonly [onBand: boolean, draw: (pen: Pen, place: Place) => void];

const ACTS: readonly Act[] = [
  [true, (pen, { street, who }) => { // Jump!
    pen.disc(street.shadow, 0, 0.02, 0.2, 0.05);
    const child = who(1, { child: true, legs: 'shorts' });
    pen.at(0, -0.17, TALL * 0.84, (p) => drawPerson(p, { ...child, shoe: child.skin }, { hip: [0, -0.4], neck: [0.05, -0.7], hands: [[-0.24, -0.88], [0.3, -0.86]], feet: [[-0.28, -0.24], [0.28, -0.26]], face: 1, mood: 'laugh', point: true }));
  }],
  [true, (pen, { street, k }) => { // The hen has found a thread
    const { hues, white, look } = street;
    const { one } = nth(street.yarns, k);
    pen.curve(one, 0.02, [[0.52, 0.02], [0.44, -0.08], [0.36, 0.0], [0.24, -0.16], [0.17, -0.22]]);
    pen.at(-0.05, 0.1, 1.05, (p) => hen(p, nth([white, lerpColor(hues.orange, look.ink, 0.25), hues.gold], k), hues.red, hues.gold, look.ink));
    for (const x of [-0.42, -0.6]) pen.at(x, 0.12, 0.42, (p) => hen(p, hues.gold, hues.gold, hues.red, look.ink));
  }],
  [false, (pen, { street, k, who }) => { // Sews strips together
    const woman = who(2, { legs: 'skirt', hat: 'scarf' });
    pen.at(-0.1, 0, TALL, (p) => {
      drawPerson(p, woman, { hip: [0, -0.14], neck: [0.03, -0.47], hands: [[0.24, -0.36], [0.16, -0.44]], feet: [[0.4, -0.02], [0.34, 0]], face: 1, mood: 'shut', nod: 0.14 });
    });
    pen.at(-0.08, -0.05, 1, (p) => {
      for (let i = 0; i < 4; i++) p.at(0, i * 0.066 - 0.12, 1, (q) => strip(q, street, k + i * 2, 0.62 + (i % 2) * 0.07, 0.064, 0, 0.15));
      p.line(street.look.pale, 0.012, [0.1, -0.18], [0.16, -0.32]);
    });
    pen.at(-0.44, 0.03, 0.72, (p) => spools(p, street, k));
  }],
  [false, (pen, { street, k, who }) => { // One customer, three tests
    pen.at(0, 0, TALL * 1.04, (p) => {
      drawPerson(p, who(3, { hat: 'none', style: 0, build: 1.25, legs: 'trousers', child: false }), { hip: [0, -0.45], neck: [0, -0.78], hands: [[-0.3, -0.62], [0.32, -0.7]], feet: [[-0.09, 0], [0.1, 0]], face: 0, mood: 'laugh' });
      const wrap = (shape: Dot[], turn: number, i: number) => p.clip((c) => { for (const d of shape) c.lineTo(...d); c.closePath(); }, () => p.at(-0.5, -0.4, 1, (q) => {
        for (let j = -4; j < 7; j++) q.at(0, j * 0.1, 1, (r) => strip(r, street, k + i + (j + 4) * 2, 1.2, 0.1, 0, 0.17));
      }, turn));
      const shapes: Dot[][] = [
        [[-0.15, -0.46], [0.15, -0.46], [0.18, -0.12], [-0.18, -0.12]],
        [[-0.13, -0.74], [-0.03, -0.77], [0.15, -0.46], [0.13, -0.36], [-0.14, -0.6]],
      ];
      shapes.forEach((shape, i) => {
        p.poly(street.hues.gold, shape);
        wrap(shape, i ? 0.7 : 0, i * 3);
      });
      const hat: Dot[] = [[-0.13, -0.95], [-0.16, -1.08], [0.02, -1.14], [0.17, -1.06], [0.13, -0.95], [0, -0.985]];
      p.poly(street.hues.red, hat);
      wrap(hat, -0.3, 7);
    });
  }],
  [false, (pen, { street, k, who }) => { // Winds yarn, and the other one holds it
    const { one } = nth(street.yarns, k);
    const [a, b] = [who(4), who(5, { child: true })];
    pen.at(-0.32, 0, TALL, (p) => drawPerson(p, a, { hip: [0, -0.45], neck: [0.03, -0.78], hands: [[0.24, -0.62], [0.22, -0.72]], feet: [[-0.08, 0], [0.08, 0]], face: 1 }));
    pen.at(0.34, 0, TALL * 0.84, (p) => drawPerson(p, b, { hip: [0, -0.45], neck: [-0.02, -0.76], hands: [[-0.24, -0.74], [-0.24, -0.56]], feet: [[-0.08, 0], [0.08, 0]], face: -1, mood: 'sleep' }));
    for (let i = 0; i < 4; i++) pen.curve(one, 0.02, [[-0.14, -0.53 + i * 0.03], [0.0, -0.45 + i * 0.04], [0.14, -0.58 + i * 0.05]]);
    pen.ball(one, -0.14, -0.5, 0.075, 0.07);
  }],
  [false, (pen, { street, k, who }) => { // Rolls on the way to the market
    pen.at(0, 0, TALL, (p) => {
      drawPerson(p, who(6, { hat: 'none', style: 0, legs: 'skirt' }), { hip: [0, -0.45], neck: [0, -0.78], hands: [[-0.24, -0.5], [0.16, -1.02]], feet: [[-0.12, -0.01], [0.12, 0]], face: 1 });
      for (const [i, [x, y]] of ([[-0.14, -1.07], [0.02, -1.07], [0.18, -1.07], [-0.06, -1.2], [0.1, -1.2]] as const).entries()) {
        const { ground, one, two } = nth(street.yarns, k + i);
        p.ball(ground, x, y, 0.08, 0.08);
        p.disc(one, x, y, 0.05);
        p.disc(two, x, y, 0.024);
      }
    });
  }],
  [false, (pen, { street, k }) => { // A whole cloth, ready
    const { wood } = street;
    pen.disc(street.shadow, 0, 0.02, 0.46, 0.05);
    for (const s of [-1, 1]) pen.line(wood, 0.04, [s * 0.4, 0.02], [s * 0.38, -0.86]);
    pen.at(-0.35, -0.8, 1, (p) => {
      for (let i = 0; i < 7; i++) p.at(0.05 + i * 0.1, 0, 1, (q) => strip(q, street, k + (i % 3), 0.68 + (i % 2) * 0.03, 0.1, 0, 0.19), Math.PI / 2);
    });
    pen.box(wood, -0.46, -0.85, 0.92, 0.045, 0.014);
  }],
  [false, (pen, { street, k }) => { // Yarn in baskets
    pen.at(-0.16, 0, 1.05, (p) => spools(p, street, k));
    pen.at(0.2, 0.06, 0.8, (p) => spools(p, street, k + 3));
  }],
  [false, (pen, { street, k, who }) => { // The dog has a strip, the boy wants it back
    const { look, hues } = street;
    const boy = who(7, { child: true, legs: 'shorts' });
    pen.at(-0.36, 0, TALL * 0.84, (p) => drawPerson(p, boy, { hip: [0, -0.43], neck: [0.12, -0.72], hands: [[0.38, -0.62], [0.36, -0.76]], feet: [[-0.26, -0.08], [0.18, 0]], face: 1, mood: 'open' }));
    const coat = lerpColor(street.wood, look.pale, 0.4);
    pen.at(0.2, 0, 1, (p) => {
      p.curve(nth(street.yarns, k).ground, 0.075, [[0.22, -0.26], [0.08, -0.4], [-0.08, -0.34], [-0.24, -0.46]]);
      p.curve(nth(street.yarns, k).one, 0.026, [[0.22, -0.26], [0.08, -0.4], [-0.08, -0.34], [-0.24, -0.46]]);
      for (const [x, y] of [[-0.24, -0.02], [-0.12, -0.06], [0.14, -0.06], [0.24, -0.02]]) p.limb(coat, [[x < 0 ? -0.12 : 0.1, -0.18], [x, y]], [0.034, 0.02]);
      p.blob(coat, [[-0.2, -0.26], [0.02, -0.27], [0.16, -0.3], [0.17, -0.16], [-0.02, -0.13], [-0.19, -0.15]]);
      p.limb(coat, [[-0.17, -0.23], [-0.28, -0.32], [-0.26, -0.4]], [0.024, 0.018, 0.012]);
      p.ball(coat, 0.23, -0.31, 0.095, 0.075);
      p.ball(coat, 0.31, -0.28, 0.055, 0.04);
      p.disc(look.ink, 0.355, -0.295, 0.016);
      p.disc(look.ink, 0.25, -0.33, 0.013);
      p.blob(deep(look, coat, 0.35), [[0.17, -0.38], [0.21, -0.36], [0.2, -0.25], [0.14, -0.26]]);
    });
  }],
  [false, (pen, { street, who }) => { // Grandmother tells, two listen
    const { straw, look } = street;
    pen.box(street.wood, -0.36, -0.14, 0.26, 0.14, 0.02);
    pen.at(-0.24, 0, TALL, (p) => drawPerson(p, who(8, { legs: 'skirt', hat: 'scarf', hair: lerpColor(look.ink, look.pale, 0.75), build: 1.25, child: false }), { hip: [0, -0.24], neck: [0.02, -0.56], hands: [[0.24, -0.6], [0.28, -0.44]], feet: [[0.2, 0], [0.14, 0]], face: 1, mood: 'open' }));
    for (const [i, x] of [0.22, 0.46].entries()) pen.at(x, i * 0.05, TALL * 0.8, (p) => drawPerson(p, who(9 + i, { child: true, legs: 'shorts' }), { hip: [0, -0.1], neck: [-0.02, -0.42], hands: [[-0.18, -0.16], [-0.12, -0.12]], feet: [[-0.24, 0], [-0.16, 0]], face: -1, mood: i ? 'laugh' : 'smile' }));
    pen.disc(straw, 0.3, 0.06, 0.34, 0.035);
  }],
  [true, (pen, { street, who, k }) => { // Balances along the band
    const child = who(11, { child: true, legs: 'shorts' });
    pen.disc(street.shadow, 0, 0.02, 0.14, 0.035);
    pen.at(0, 0.02, TALL * 0.84, (p) => drawPerson(p, { ...child, shoe: child.skin }, { hip: [0, -0.45], neck: [0.01, -0.75], hands: [[-0.33, -0.74], [0.34, -0.7]], feet: [[0.01, 0], [0.2, -0.16]], face: 1, mood: 'puff', nod: (k % 2) * 0.1 }));
  }],
  [false, (pen, { street, own }) => { // Shade tree with pods
    const { hues, wood, look, dark } = street;
    pen.disc(street.shadow, 0.05, 0.02, 0.5, 0.07);
    pen.limb(wood, [[0, 0.02], [0, -0.3], [0.02, -0.66]], [0.17, 0.12, 0.09]);
    for (const [x, y] of [[-0.44, -0.86], [-0.2, -0.98], [0.24, -0.98], [0.46, -0.84]]) pen.limb(wood, [[0.01, -0.56], [x * 0.6, -0.76], [x, y]], [0.06, 0.04, 0.02]);
    for (const [i, [x, y, r]] of ([[-0.46, -0.9, 0.16], [-0.18, -1.02, 0.17], [0.16, -1.04, 0.17], [0.46, -0.9, 0.16]] as const).entries()) pen.ball(i % 2 ? hues.green : deep(look, hues.green, 0.14), x, y, r * 1.2, r * 0.72);
    for (const x of [-0.32, 0.06, 0.34]) {
      pen.line(dark, 0.012, [x, -0.84], [x, -0.72]);
      pen.ball(hues.gold, x, -0.67, 0.036, 0.06 + own[4] * 0.01);
    }
  }],
];

// scheme-mode: semantic
export const stripLoomWeavers: PatternGenerator = {
  name: 'strip-loom-weavers',
  displayName: 'Strip Loom Weavers',
  description:
    'A street of weavers: narrow bright bands run far across the sand, each from its loom to its stone. Weavers work with hands and toes, children jump over the bands, a hen pulls a thread, and a customer wears three tests at once.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bandWidth = getParam(options, paramDefs, 'bandWidth');
    const weaving = getParam(options, paramDefs, 'weaving');
    const busy = getParam(options, paramDefs, 'street');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.286, 76);
    const scene = rolls(forkRand(rand), 10);
    const deck = forkRand(rand);
    const loomAt = forkPlaces(rand);
    const actAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const sandAt = forkPlaces(rand);
    const shuffle = <T,>(list: readonly T[]): T[] => list.map((item) => ({ item, roll: deck() })).sort((a, b) => a.roll - b.roll).map(({ item }) => item);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    // Some streets go down to the left
    ctx.scale(scene[0] < 0.5 ? unit : -unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const at = (hue: number, level: number) => near(look, hue, level);

    const dim = night ? 0.9 : 1;
    const hues = { red: at(4, 0.48 * dim), blue: at(216, 0.36 * dim), gold: at(44, 0.76 * dim), green: at(148, 0.44 * dim), orange: at(24, 0.62 * dim), plum: at(300, 0.38 * dim), teal: at(182, 0.54 * dim) };
    const { red, blue, gold, green, orange, plum, teal } = hues;
    const white = night ? lerpColor(pale, ink, 0.08) : pale;
    const coal = night ? lerpColor(ink, blue, 0.35) : lerpColor(ink, red, 0.08);
    const wood = lerpColor(lerpColor(gold, red, 0.42), lerpColor(ink, pale, 0.4), single ? 0.2 : 0.34);
    const sand = night ? toned(look, at(26, 0.3), 0.17) : lerpColor(light(look, gold, 0.5), orange, 0.14);
    const yarns: Yarn[] = shuffle(([
      [red, gold, coal, white], [gold, red, green, coal], [blue, white, gold, red], [coal, gold, red, white], [green, gold, white, coal], [white, blue, red, coal], [orange, coal, white, blue],
      [plum, gold, white, teal], [teal, coal, gold, white], [blue, orange, white, coal], [white, coal, orange, red], [red, white, blue, gold], [coal, teal, white, orange],
    ] as const).map(([ground, one, two, three]) => ({ ground, one: distinct(ground, [one, white, coal], 80), two: distinct(ground, [two, coal, white], 70), three: distinct(ground, [three, white, coal], 60) })));
    const street: Street = {
      look, yarns, hues, white, wood, dark: lerpColor(wood, ink, 0.48),
      straw: lerpColor(lerpColor(gold, pale, 0.3), wood, 0.2), stone: lerpColor(lerpColor(ink, pale, night ? 0.45 : 0.55), wood, 0.16), shadow: withAlpha(ink, night ? 0.34 : 0.16),
    };

    pen.flat(sand, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    // Swept sand and footprints
    for (let j = Math.floor(-halfY / 0.5) - 1; j * 0.5 < halfY + 0.5; j++) for (let i = Math.floor(-halfX / 0.8) - 1; i * 0.8 < halfX + 0.8; i++) {
      const own = rolls(sandAt(i, j), 3);
      pen.curve(lerpColor(sand, night ? pale : wood, 0.17), 0.018, [[i * 0.8 + own[0] * 0.5, j * 0.5 + own[1] * 0.4], [i * 0.8 + own[0] * 0.5 + 0.12, j * 0.5 + own[1] * 0.4 + 0.02], [i * 0.8 + own[0] * 0.5 + 0.24, j * 0.5 + own[1] * 0.4 + 0.075]]);
    }

    const slope = 0.27 + scene[1] * 0.14;
    const turn = Math.atan(slope);
    const [GAP, LEN] = [0.98, 2.9];
    const w = 0.29 * bandWidth;
    const slideY = (scene[2] - 0.5) * GAP;
    const programme = shuffle(ACTS);
    interface Item { y: number; draw: () => void }
    const items: Item[] = [];
    interface Wish { ax: number; place: Place; act: Act; ground: (u: number) => number }
    const wishes: Wish[] = [];
    const taken: { x: number; y: number; half: number; high: number }[] = [];
    const rows = Math.ceil((halfY + halfX * slope + 1.4) / GAP) + 1;
    for (let row = -rows; row <= rows; row++) {
      const start = -((((row * 0.382 + scene[3]) % 1) + 1) % 1) * LEN;
      for (let lap = Math.floor((-halfX - 1.2 - start) / LEN) - 1; start + lap * LEN < halfX + 1.2; lap++) {
        const own = rolls(loomAt(row, lap), 9);
        const x = start + lap * LEN + (own[0] - 0.5) * 0.2;
        const ground = (u: number) => row * GAP + slideY + u * slope;
        const y = ground(x);
        const length = (LEN - 1.0 + own[1] * 0.12) / Math.cos(turn);
        const end = x + 0.3 + length * Math.cos(turn);
        if (ground(end) < -halfY - 1.3 || y > halfY + 1.4 || y - 1.2 > halfY) continue;
        const k = row * 3 + lap * 5 + Math.floor(scene[4] * 13);
        const place = (col: number): Place => ({
          street, own: col ? rolls(actAt(row, lap, col), 6) : own, k: k + col * 2,
          who: (i, change = {}) => {
            const mine = rolls(wearAt(row, lap, col * 20 + i), 3);
            const wear = wearOf(look, wearAt(row, lap, col * 20 + i + 900), sand, [red, blue, gold, green, orange, plum, teal, white]);
            return { ...wear, style: nth([0, 4, 2, 5, 0, 4, 6], Math.floor(mine[0] * 7)), hat: mine[1] < 0.2 ? 'scarf' : mine[1] < 0.42 ? 'cap' : 'none', cloth: Math.floor(mine[2] * 5), ...change };
          },
        });

        // The band: finished near the loom, only threads near the stone
        pen.at(x + 0.3, ground(x + 0.3), 1, (p) => {
          p.flat(street.shadow, -0.02, -w / 2 + 0.05, length + 0.04, w);
          const yarn = nth(yarns, k);
          const done = length * Math.min(1, weaving * (0.78 + own[5] * 0.34));
          for (let i = 0; i < 7; i++) p.flat(i % 3 === 1 ? yarn.one : i % 3 === 2 ? yarn.two : yarn.ground, 0, -w / 2 + (i * w) / 7 + 0.004, length + 0.02, w / 11);
          p.at(0, 0, 1, (q) => strip(q, street, k, done, w));
          for (const s of [-1, 1]) p.line(lerpColor(yarn.ground, ink, 0.4), 0.012, [0, (s * w) / 2], [done, (s * w) / 2]);
          if (done < length) p.box(wood, done - 0.02, -w / 2 - 0.05, 0.036, w + 0.1, 0.01);
        }, turn);

        items.push({ y, draw: () => pen.at(x, y + 0.02, 1, (p) => loom(p, place(0), own[4] < 0.2 + busy * 0.28)) });
        taken.push({ x: x + 0.15, y: y + 0.02, half: own[4] < 0.2 + busy * 0.28 ? 0.76 : 0.6, high: own[4] < 0.2 + busy * 0.28 ? 1.2 : 0.86 });
        // The stone on its sledge
        items.push({ y: ground(end) + 0.02, draw: () => pen.at(end + 0.1, ground(end) + 0.1, 1, (p) => {
          const { stone, dark } = street;
          p.disc(street.shadow, 0.02, 0.05, 0.25, 0.05);
          p.line(dark, 0.03, [-0.13, -0.07], [0.02, -0.12]);
          p.poly(wood, [[-0.24, 0.0], [0.2, 0.0], [0.27, -0.07], [0.24, 0.05], [-0.24, 0.06]]);
          p.blob(stone, [[-0.17, 0.0], [-0.18, -0.16], [-0.03, -0.25], [0.12, -0.2], [0.19, -0.06], [0.14, 0.01]]);
          p.blob(light(look, stone, 0.25), [[-0.12, -0.14], [-0.03, -0.21], [0.07, -0.18], [-0.02, -0.13]], 0);
        }) });
        for (const col of [1, 2, 3, 4]) {
          const here = place(col);
          const act = nth(programme, row * 5 + lap * 7 + col + Math.floor(scene[5] * 12));
          if (here.own[5] > busy * 1.06) continue;
          const ax = x + [0, 1.3, 2.3, 0.7, 1.8][col] + (here.own[0] - 0.5) * 0.16;
          wishes.push({ ax, place: here, act, ground });
        }
      }
    }
    // Nobody stands in front of a weaver, or behind a loom
    for (const { ax, place, act: [onBand, draw], ground } of wishes) {
      for (const move of [0, 0.25, -0.25, 0.5, -0.5, 0.75, -0.75]) {
        const x = ax + move;
        const y = ground(x) + (onBand ? 0 : 0.42 + (place.own[1] - 0.5) * 0.06);
        const half = onBand ? 0.2 : 0.34;
        if (taken.some((other) => Math.abs(other.x - x) < other.half + half && y > other.y - other.high && other.y > y - 0.68)) continue;
        taken.push({ x, y, half: half + 0.06, high: 0.7 });
        items.push({ y, draw: () => pen.at(x, y, 0.96, (p) => draw(p, place)) });
        break;
      }
    }
    for (const { draw } of items.sort((a, b) => a.y - b.y)) draw();
    ctx.restore();
  },
};
