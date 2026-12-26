import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stripeWidth', label: 'Stripe Width', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'sleepers', label: 'Sleepers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'noon', label: 'Noon', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.75 }),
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
  /** An animal in clothes: it gets this head */
  beast?: Beast;
  coat?: Coat;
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
  const size = wear.beast ? 0.135 : wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    if (wear.beast && wear.coat) drawBeast(head, wear.beast, wear.coat, face, mood);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

/** A shuffled copy. Give it a stream of its own. */
function shuffled<T>(list: readonly T[], rand: Rand): T[] {
  const result = [...list];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

// ── Animals ─────────

type Beast = 'mouse' | 'cat' | 'dog' | 'bear' | 'rabbit' | 'frog' | 'pig' | 'fox' | 'duck' | 'penguin';

interface Coat {
  fur: string;
  belly: string;
  mark: string;
}

/** Natural colours for an animal, as near as the palette allows */
function coatOf(look: Look, beast: Beast, roll: number): Coat {
  const { ink, pale } = look;
  const hues: Record<Beast, readonly (readonly [number, number])[]> = {
    mouse: [[230, 0.62], [30, 0.6]],
    cat: [[32, 0.66], [230, 0.4], [40, 0.9]],
    dog: [[30, 0.55], [40, 0.86], [20, 0.36]],
    bear: [[24, 0.42], [30, 0.55]],
    rabbit: [[40, 0.92], [28, 0.7]],
    frog: [[120, 0.56], [90, 0.66]],
    pig: [[350, 0.76], [10, 0.8]],
    fox: [[18, 0.56], [24, 0.6]],
    duck: [[46, 0.84], [42, 0.92]],
    penguin: [[225, 0.16], [215, 0.24]],
  };
  const fur = near(look, ...pick(hues[beast], roll));
  return { fur, belly: lerpColor(fur, pale, beast === 'penguin' ? 0.94 : 0.72), mark: lerpColor(fur, ink, 0.42) };
}

/** The head of an animal with a radius of one. It looks to us, or a little to one side. */
function drawBeast(pen: Pen, beast: Beast, { fur, belly, mark }: Coat, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawBeast(other, beast, { fur, belly, mark }, 1, mood), 0, true);
    return;
  }
  const { look } = pen;
  const dx = face * 0.22;
  const pink = lerpColor(near(look, 355, 0.6), look.pale, 0.2);
  const bill = near(look, 32, 0.66);
  const eyes = (x: number, y: number, r = 0.12, base = fur) => {
    const feature = distinct(base, [look.ink, look.pale], 90);
    for (const side of [-1, 1]) {
      if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(feature, 0.1, dx + side * x, y, r * 1.25, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
      else pen.disc(feature, dx + side * x, y, r, r * 1.25);
    }
  };
  const snout = (y: number, rx: number, ry: number, nose: string, base = belly) => {
    pen.disc(base, dx * 1.7, y, rx, ry);
    pen.disc(nose, dx * 2, y - ry * 0.5, rx * 0.36, ry * 0.34);
    const feature = distinct(base, [look.ink, look.pale], 90);
    if (mood === 'open') pen.disc(feature, dx * 1.9, y + ry * 0.42, 0.13, 0.17);
    else for (const side of [-1, 1]) pen.arc(feature, 0.08, dx * 1.9 + side * 0.15, y + ry * 0.1, 0.15, 0.1, Math.PI - 0.1);
  };
  if (beast === 'mouse') {
    for (const side of [-1, 1]) {
      pen.ball(fur, side * 0.86 - dx, -0.72, 0.6);
      pen.disc(pink, side * 0.86 - dx, -0.7, 0.38);
    }
    pen.blob(fur, [[0, -0.94], [0.86, -0.5], [0.92, 0.2], [0.5, 0.78], [dx * 2, 0.98], [-0.5, 0.78], [-0.92, 0.2], [-0.86, -0.5]]);
    eyes(0.38, -0.1);
    snout(0.46, 0.4, 0.32, pink);
  } else if (beast === 'cat' || beast === 'fox') {
    for (const side of [-1, 1]) {
      pen.poly(fur, [[side * 0.95, 0], [side * 0.92, -1.42], [side * 0.18, -0.8]]);
      pen.facet(beast === 'fox' ? mark : pink, [side * 0.82, -0.6], [side * 0.8, -1.12], [side * 0.42, -0.8]);
    }
    if (beast === 'fox') {
      pen.blob(fur, [[0, -0.92], [0.8, -0.6], [1.12, 0.12], [0.5, 0.62], [dx * 2, 1.02], [-0.5, 0.62], [-1.12, 0.12], [-0.8, -0.6]]);
      for (const side of [-1, 1]) pen.facet(belly, [side * 1.02, 0.14], [dx * 2, 0.96], [dx, 0.24]);
    } else {
      pen.ball(fur, 0, 0, 1.05, 0.93);
      for (const x of [-0.24, 0, 0.24]) pen.line(mark, 0.11, [x + dx * 0.5, -0.84], [x * 0.8 + dx * 0.6, -0.5]);
    }
    eyes(0.42, -0.08);
    if (beast === 'cat') {
      snout(0.38, 0.4, 0.27, pink);
      for (const side of [-1, 1]) for (const k of [0, 1]) pen.line(mark, 0.045, [side * 0.55 + dx, 0.34 + k * 0.14], [side * 1.25 + dx, 0.24 + k * 0.28]);
    } else pen.disc(look.ink, dx * 2, 0.86, 0.17, 0.13);
  } else if (beast === 'dog') {
    pen.ball(fur, 0, 0, 0.94, 0.98);
    pen.disc(belly, dx * 1.2, -0.42, 0.2, 0.5);
    eyes(0.4, -0.12);
    snout(0.42, 0.5, 0.4, look.ink);
    for (const side of [-1, 1]) pen.blob(mark, [[side * 0.55, -0.92], [side * 1.12, -0.7], [side * 1.3, 0.2], [side * 1.05, 0.62], [side * 0.8, 0.1]]);
  } else if (beast === 'bear') {
    for (const side of [-1, 1]) {
      pen.ball(fur, side * 0.74, -0.74, 0.36);
      pen.disc(belly, side * 0.74, -0.72, 0.19);
    }
    pen.ball(fur, 0, 0, 1.02, 0.96);
    eyes(0.4, -0.14);
    snout(0.34, 0.44, 0.35, look.ink);
  } else if (beast === 'rabbit') {
    for (const side of [-1, 1]) {
      pen.ball(fur, side * 0.42 - dx, -1.5, 0.29, 0.86, side * 0.16);
      pen.disc(pink, side * 0.42 - dx, -1.46, 0.13, 0.6, side * 0.16);
    }
    pen.ball(fur, 0, 0, 0.94, 0.92);
    eyes(0.4, -0.1);
    snout(0.38, 0.38, 0.28, pink);
  } else if (beast === 'frog') {
    for (const side of [-1, 1]) pen.ball(fur, side * 0.56 + dx * 0.6, -0.68, 0.4);
    pen.ball(fur, 0, 0.06, 1.12, 0.84);
    pen.disc(belly, dx, 0.52, 0.76, 0.32);
    const feature = distinct(fur, [look.ink, look.pale], 90);
    for (const side of [-1, 1]) {
      const x = side * 0.56 + dx;
      if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(feature, 0.1, x, -0.68, 0.18, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
      else pen.disc(feature, x, -0.7, 0.15, 0.18);
    }
    if (mood === 'open') pen.disc(feature, dx, 0.3, 0.2, 0.17);
    else pen.arc(feature, 0.1, dx, -0.12, 0.6, 0.18 * Math.PI, 0.82 * Math.PI);
  } else if (beast === 'pig') {
    for (const side of [-1, 1]) pen.poly(fur, [[side * 0.94, -0.3], [side * 1, -1.14], [side * 0.26, -0.84]]);
    pen.ball(fur, 0, 0, 1.03, 0.94);
    eyes(0.46, -0.16);
    pen.ball(lerpColor(fur, mark, 0.3), dx * 1.8, 0.28, 0.4, 0.29);
    for (const side of [-1, 1]) pen.disc(mark, dx * 1.8 + side * 0.15, 0.28, 0.07, 0.1);
    pen.arc(mark, 0.08, dx * 1.8, 0.5, 0.24, 0.2 * Math.PI, 0.8 * Math.PI);
  } else if (beast === 'duck') {
    pen.ball(fur, 0, 0, 0.92, 0.95);
    pen.curve(fur, 0.14, [[0, -0.9], [-0.1, -1.24], [-0.36, -1.3]]);
    eyes(0.4, -0.18);
    pen.ball(bill, dx * 2, 0.3, 0.5, 0.24);
    pen.arc(lerpColor(bill, look.ink, 0.5), 0.07, dx * 2, 0.08, 0.42, 0.22 * Math.PI, 0.78 * Math.PI);
  } else {
    pen.ball(fur, 0, 0, 0.96, 0.98);
    for (const side of [-1, 1]) pen.disc(belly, dx + side * 0.34, 0.1, 0.42, 0.56);
    eyes(0.36, -0.02, 0.12, belly);
    pen.poly(bill, [[dx * 1.6 - 0.24, 0.24], [dx * 1.6 + 0.24, 0.24], [dx * 2.4, 0.66]], 0.05);
  }
}

// ── Sleepers ─────────

type Dress = (hue: number, change?: Partial<Wear>) => Wear;

interface Camp {
  look: Look;
  dress: Dress;
  /** Hides a guest when the camp is not full */
  guest: (index: number) => boolean;
}

/** Flat on the back with the head on the left, on the ground at y = 0 */
const ON_BACK: Pose = { hip: [0.02, -0.09], neck: [-0.3, -0.1], hands: [[-0.06, -0.19], [-0.02, -0.2]], feet: [[0.44, -0.04], [0.42, -0.05]], legs: [-1, -1], face: 1, nod: -0.5, mood: 'sleep' };
const ON_BELLY: Pose = { hip: [0.05, -0.09], neck: [-0.27, -0.09], hands: [[-0.52, -0.03], [-0.5, -0.05]], feet: [[0.48, -0.03], [0.47, -0.05]], legs: [1, 1], face: -1, nod: 0.5, mood: 'sleep' };
const CURLED: Pose = { hip: [0.08, -0.1], neck: [-0.22, -0.11], hands: [[-0.36, -0.03], [-0.3, -0.04]], feet: [[0.2, -0.03], [0.24, -0.05]], legs: [1, 1], face: -1, nod: 0.55, mood: 'sleep' };
const SITTING: Pose = { hip: [0, -0.09], neck: [0.03, -0.41], hands: [[0.16, -0.12], [0.2, -0.14]], feet: [[0.34, -0.03], [0.4, -0.04]], legs: [-1, -1], face: 1, nod: 0.5, mood: 'sleep' };

/** Breath of a sleeper: small bubbles, no letters */
function breath(pen: Pen, x: number, y: number) {
  for (const [dx, dy, r] of [[0, 0, 0.022], [-0.05, -0.08, 0.032], [-0.02, -0.18, 0.045]]) pen.arc(withAlpha(pen.look.pale, 0.9), 0.015, x + dx, y + dy, r, 0, TAU);
}

function cushion(pen: Pen, x: number, y: number, hue: number, w = 0.2) {
  const color = near(pen.look, hue, 0.56);
  pen.blob(color, [[x - w, y - 0.12], [x, y - 0.1], [x + w, y - 0.13], [x + w * 0.9, y], [x, y + 0.012], [x - w * 0.9, y]]);
  for (const side of [-1, 1]) pen.disc(near(pen.look, 46, 0.78), x + side * w, y - 0.12, 0.022);
}

function rug(pen: Pen, x: number, w: number, hue: number, other: number) {
  const { look } = pen;
  const color = near(look, hue, 0.46);
  const mark = distinct(color, [near(look, other, 0.76), look.pale], 80);
  const h = 0.2;
  const lean = 0.12;
  pen.poly(color, [[x - w + lean, -h], [x + w + lean, -h], [x + w - lean, h * 0.7], [x - w - lean, h * 0.7]]);
  for (const s of [-0.86, 0.86]) pen.line(mark, 0.035, [x + s * w + lean, -h], [x + s * w - lean, h * 0.7]);
  const n = Math.round(w / 0.16);
  for (let i = 0; i < n; i++) {
    const cx = x + ((i + 0.5) / n - 0.5) * 1.56 * w;
    pen.facet(mark, [cx - 0.09, -0.03], [cx + 0.03, -0.12], [cx + 0.09, -0.03], [cx - 0.03, 0.07]);
  }
}

const jug = (pen: Pen, x: number, y: number, hue: number) => {
  const clay = near(pen.look, hue, 0.5);
  pen.arc(clay, 0.03, x + 0.08, y - 0.2, 0.06, -1.6, 1.5);
  pen.blob(clay, [[x - 0.05, y - 0.32], [x + 0.05, y - 0.32], [x + 0.04, y - 0.25], [x + 0.11, y - 0.12], [x + 0.06, y], [x - 0.06, y], [x - 0.11, y - 0.12], [x - 0.04, y - 0.25]]);
  pen.line(pen.look.pale, 0.02, [x - 0.095, y - 0.14], [x + 0.095, y - 0.14]);
};

/** Each scene has room from -1.2 to 1.2 */
const CAMPS: readonly ((pen: Pen, camp: Camp) => void)[] = [
  // A long man, and a small child on the hill of his belly
  (pen, { dress, guest }) => {
    rug(pen, 0.1, 0.98, 6, 46);
    cushion(pen, -0.6, 0.03, 210);
    pen.at(-0.02, 0.02, 1.35, (p) => drawPerson(p, dress(210, { build: 1.5, style: 6, legs: 'trousers' }), ON_BACK));
    if (guest(1)) pen.at(0, -0.24, 0.72, (p) => drawPerson(p, dress(46, { child: true, legs: 'shorts' }), { ...ON_BELLY, feet: [[0.4, 0.04], [0.42, 0.02]] }));
    breath(pen, -0.66, -0.4);
  },
  // The cook has his face in the pan
  (pen, { look, dress, guest }) => {
    pen.disc(near(look, 24, 0.34), 0.42, 0.08, 0.3, 0.07);
    for (const [x, t] of [[0.3, 0.3], [0.44, -0.2], [0.54, 0.4]]) pen.at(x, 0.07, 1, (p) => p.box(near(look, 28, 0.36), -0.14, -0.03, 0.28, 0.06, 0.03), t);
    pen.at(-0.22, 0.04, 1.3, (p) => {
      drawPerson(p, dress(0, { top: look.pale, hat: 'baker', hatColor: look.pale, build: 1.35 }), { hip: [0, -0.1], neck: [0.24, -0.3], hands: [[0.3, -0.02], [0.24, -0.02]], feet: [[-0.3, -0.03], [-0.26, -0.04]], legs: [-1, -1], face: 1, nod: 0.5, mood: 'sleep' });
      const iron = lerpColor(look.ink, look.pale, 0.2);
      p.box(iron, 0.24, -0.15, 0.36, 0.13, [0, 0, 0.05, 0.05]);
      p.box(iron, 0.58, -0.14, 0.3, 0.04, 0.02);
      for (const x of [0.3, 0.38, 0.5]) p.ball(near(look, 46, 0.72), x, -0.16, 0.045, 0.03);
    });
    if (guest(1)) pen.at(0.94, 0.04, 1, (p) => drawBeastSleeping(p, 'cat', look));
    breath(pen, 0.44, -0.5);
  },
  // The best place belongs to the camel
  (pen, { look, dress, guest }) => {
    rug(pen, -0.1, 0.96, 330, 46);
    const fur = near(look, 34, 0.56);
    pen.limb(fur, [[0.48, -0.24], [0.72, -0.22], [0.78, -0.5], [0.76, -0.66]], [0.14, 0.11, 0.08, 0.06]);
    pen.blob(fur, [[-0.66, 0.03], [-0.76, -0.24], [-0.56, -0.44], [-0.4, -0.72], [-0.22, -0.5], [0.02, -0.5], [0.18, -0.74], [0.36, -0.46], [0.6, -0.3], [0.56, 0.02], [0, 0.06]]);
    pen.blob(fur, [[0.66, -0.8], [0.82, -0.84], [1.06, -0.72], [1.04, -0.6], [0.84, -0.58], [0.68, -0.64]]);
    pen.ball(fur, 0.7, -0.84, 0.035, 0.06, -0.4);
    pen.arc(look.ink, 0.02, 0.84, -0.73, 0.045, 0.1, Math.PI - 0.1);
    pen.arc(look.ink, 0.016, 1.0, -0.66, 0.05, 0.5, 2.2);
    pen.limb(fur, [[0.4, 0], [0.66, 0.04], [0.46, 0.07]], [0.06, 0.045, 0.045]);
    pen.poly(near(look, 6, 0.48), [[-0.3, -0.54], [0.08, -0.54], [0.12, -0.14], [-0.34, -0.14]]);
    for (const y of [-0.44, -0.24]) pen.line(near(look, 46, 0.78), 0.035, [-0.3, y], [0.09, y]);
    if (guest(1)) pen.at(-0.62, 0.05, 1.1, (p) => drawPerson(p, dress(190, { style: 5 }), { hip: [-0.02, -0.09], neck: [0.12, -0.38], hands: [[-0.1, -0.14], [-0.12, -0.12]], feet: [[-0.4, -0.03], [-0.44, -0.04]], legs: [1, 1], face: -1, nod: 0.3, mood: 'sleep' }));
  },
  // The tailor has gone on sewing while he slept
  (pen, { look, dress, guest }) => {
    rug(pen, 0, 1.02, 262, 24);
    const one = dress(46, { style: 0, cloth: 1 });
    const two = dress(130, { style: 1, cloth: 2 });
    cushion(pen, -0.92, 0.03, 6, 0.15);
    pen.at(-0.42, 0.03, 1.08, (p) => drawPerson(p, one, ON_BACK));
    if (guest(1)) {
      cushion(pen, 0.86, 0.03, 6, 0.15);
      pen.at(0.38, 0.03, 1.08, (p) => drawPerson(p, two, { ...ON_BACK, mood: 'laugh' }), 0, true);
      // One pair of trousers for two
      pen.poly(near(look, 6, 0.5), [[-0.12, -0.12], [0.1, -0.12], [0.12, 0.04], [-0.12, 0.04]]);
      for (let i = 0; i < 4; i++) pen.line(look.pale, 0.018, [-0.09 + i * 0.05, -0.08], [-0.06 + i * 0.05, -0.02]);
    }
    pen.at(-0.02, -0.12, 0.92, (p) => drawPerson(p, dress(330, { style: 6, hat: 'none', legs: 'trousers' }), { ...SITTING, hip: [-0.02, -0.12], neck: [0.02, -0.43], hands: [[0.18, -0.2], [0.26, -0.3]], feet: [[-0.18, -0.03], [0.16, -0.03]], legs: [-1, 1] }, { held: [null, (q) => {
      q.line(look.pale, 0.02, [0, 0], [0.09, -0.09]);
      q.curve(look.ink, 0.01, [[0.09, -0.09], [0.16, 0.02], [0.02, 0.18]]);
    }] }));
  },
  // Granny in the only hammock
  (pen, { look, dress, guest }) => {
    const net = near(look, 46, 0.72);
    pen.disc(withAlpha(look.ink, 0.25), 0, 0.06, 0.7, 0.08);
    for (const side of [-1, 1]) pen.line(net, 0.025, [side * 1.24, -0.72], [side * 0.72, -0.4]);
    pen.at(0, -0.24, 1.2, (p) => drawPerson(p, dress(340, { style: 2, legs: 'skirt', hair: lerpColor(look.ink, look.pale, 0.75) }), { ...ON_BACK, neck: [-0.29, -0.16], feet: [[0.44, -0.16], [0.42, -0.18]] }));
    pen.form(net, (c) => {
      c.moveTo(-0.74, -0.42);
      c.quadraticCurveTo(0, -0.24, 0.74, -0.42);
      c.quadraticCurveTo(0, 0.12, -0.74, -0.42);
    });
    for (let i = -4; i <= 4; i++) pen.line(near(look, 6, 0.5), 0.03, [i * 0.13, -0.34 + Math.abs(i) * 0.002], [i * 0.125, -0.17 - Math.abs(i) ** 2 * 0.009]);
    if (guest(1)) pen.at(0.1, 0.12, 0.9, (p) => drawBeastSleeping(p, 'dog', look));
    breath(pen, -0.5, -0.66);
  },
  // Three in a row, sorted by size
  (pen, { dress, guest }) => {
    rug(pen, 0, 1, 150, 46);
    for (const [i, x, size, hue] of [[0, -0.52, 1.02, 24], [1, 0.12, 0.84, 210], [2, 0.66, 0.68, 340]]) if (i === 0 || guest(i)) {
      cushion(pen, x - 0.36 * size, 0.03, [46, 6, 190][i], 0.15);
      pen.at(x, 0.02 + i * 0.01, size, (p) => drawPerson(p, dress(hue, { child: i > 0, style: [3, 0, 5][i], legs: ['trousers', 'shorts', 'skirt'][i] as Wear['legs'] }), i === 1 ? { ...ON_BACK, hands: [[-0.1, -0.2], [-0.5, -0.05]], feet: [[0.42, -0.04], [0.3, -0.42]] } : CURLED));
    }
  },
  // The song was a lullaby
  (pen, { look, dress, guest }) => {
    rug(pen, 0.05, 0.96, 24, 200);
    cushion(pen, -0.5, 0.03, 330, 0.22);
    pen.at(-0.42, 0.03, 1.22, (p) => {
      drawPerson(p, dress(160, { style: 6, hat: 'turban', hatColor: look.pale, legs: 'trousers' }), { ...SITTING, hands: [[0.34, -0.36], [0.12, -0.17]], feet: [[0.3, -0.03], [0.24, -0.05]] });
      p.line(near(look, 28, 0.36), 0.035, [0.12, -0.2], [0.42, -0.42]);
      p.ball(near(look, 30, 0.54), 0.08, -0.17, 0.14, 0.1, -0.6);
      p.disc(look.ink, 0.11, -0.19, 0.035);
      p.line(look.pale, 0.008, [0.02, -0.12], [0.4, -0.41]);
      p.ball(p.look === look ? dress(160).skin : look.pale, 0.12, -0.16, 0.03);
    });
    if (guest(1)) pen.at(0.5, 0.05, 1, (p) => drawPerson(p, dress(6, { style: 1 }), CURLED));
    if (guest(2)) pen.at(1.04, 0.05, 0.62, (p) => drawBeastSleeping(p, 'dog', look));
  },
  // Back to back
  (pen, { look, dress, guest }) => {
    rug(pen, 0, 0.94, 200, 24);
    if (guest(1)) pen.at(-0.09, 0.04, 1.25, (p) => drawPerson(p, dress(46, { style: 1, hat: 'straw', hatColor: near(look, 46, 0.76) }), SITTING), 0, true);
    pen.at(0.09, 0.04, 1.25, (p) => drawPerson(p, dress(6, { style: 6, build: 1.3 }), { ...SITTING, mood: 'open', nod: -0.35 }));
    jug(pen, 0.92, 0.06, 18);
    breath(pen, 0.34, -0.72);
  },
  // The carpet dealer lies on the whole stock, and the goat has found the price
  (pen, { look, dress, guest }) => {
    for (let i = 0; i < 4; i++) {
      const w = 0.62 - i * 0.03;
      pen.box(near(look, [6, 210, 46, 150][i], [0.46, 0.44, 0.7, 0.46][i]), -0.3 - w, -0.07 - i * 0.09, w * 2, 0.09, 0.04);
      for (let k = 0; k < 7; k++) pen.flat(look.pale, -0.3 - w + 0.1 + k * 0.15, -0.045 - i * 0.09, 0.07, 0.03);
    }
    pen.at(-0.3, -0.35, 1.12, (p) => drawPerson(p, dress(330, { style: 0, build: 1.35, hat: 'none', legs: 'trousers' }), { ...ON_BACK, hands: [[-0.06, -0.19], [-0.2, 0.1]] }));
    if (guest(1)) pen.at(0.74, 0.05, 1, (p) => {
      const fur = look.pale;
      for (const x of [-0.16, -0.08, 0.12, 0.19]) p.limb(lerpColor(fur, look.ink, 0.08), [[x, -0.2], [x, 0]], [0.03, 0.022]);
      p.blob(fur, [[-0.24, -0.36], [0.2, -0.38], [0.28, -0.26], [0.2, -0.16], [-0.18, -0.16], [-0.28, -0.24]]);
      p.limb(fur, [[-0.18, -0.32], [-0.3, -0.5]], [0.07, 0.05]);
      p.blob(fur, [[-0.26, -0.6], [-0.34, -0.6], [-0.5, -0.48], [-0.46, -0.4], [-0.3, -0.42]]);
      p.curve(near(look, 34, 0.5), 0.035, [[-0.28, -0.6], [-0.2, -0.74], [-0.08, -0.72]]);
      p.poly(fur, [[-0.44, -0.4], [-0.36, -0.4], [-0.42, -0.28]]);
      p.disc(look.ink, -0.36, -0.53, 0.018);
      p.poly(near(look, 210, 0.44), [[-0.48, -0.46], [-0.72, -0.4], [-0.62, -0.28], [-0.46, -0.4]]);
    });
    breath(pen, -0.62, -0.72);
  },
  // Somebody has only sat down for a moment, with the shopping
  (pen, { look, dress, guest }) => {
    pen.at(-0.5, 0.04, 1.2, (p) => drawPerson(p, dress(210, { style: 4, legs: 'skirt' }), { ...SITTING, hands: [[0.24, -0.16], [0.28, -0.14]] }));
    pen.at(0.18, 0.05, 1, (p) => {
      p.ball(near(look, 30, 0.5), 0, -0.13, 0.24, 0.14);
      for (const [x, y, hue, r] of [[-0.13, -0.26, 6, 0.08], [0.02, -0.29, 46, 0.09], [0.15, -0.25, 130, 0.075]]) p.ball(near(look, hue, 0.56), x, y, r);
      p.box(near(look, 30, 0.6), -0.26, -0.22, 0.52, 0.06, 0.02);
    });
    if (guest(1)) pen.at(0.84, 0.05, 0.94, (p) => drawPerson(p, dress(330, { style: 0, child: true }), { ...ON_BELLY, neck: [-0.27, -0.1] }));
    if (guest(2)) pen.at(0.84, -0.13, 0.42, (p) => drawBeastSleeping(p, 'cat', look));
  },
];

/** Rolled up on the ground, with the chin on the paws */
function drawBeastSleeping(pen: Pen, beast: Beast, look: Look) {
  const coat = coatOf(look, beast, beast === 'cat' ? 0.1 : 0.1);
  pen.curve(coat.fur, 0.07, [[0.28, -0.08], [0.42, -0.04], [0.36, 0.03], [0.1, 0.02]]);
  pen.blob(coat.fur, [[-0.24, -0.02], [-0.2, -0.22], [0.08, -0.29], [0.32, -0.17], [0.32, 0], [0, 0.02]]);
  for (const x of [0.04, 0.14, 0.23]) if (beast === 'cat') pen.line(coat.mark, 0.03, [x, -0.25], [x + 0.02, -0.15]);
  pen.at(-0.24, -0.12, 0.13, (p) => drawBeast(p, beast, coat, -0.3, 'sleep'), -0.12, false, 0.12);
}

// scheme-mode: semantic
export const stripedTentSiesta: PatternGenerator = {
  name: 'striped-tent-siesta',
  displayName: 'Striped Tent Siesta',
  description: 'At noon the whole camp sleeps in the shade of striped cloths, and the stripes fall on faces and bellies: a cook snores into the pan, a camel has the best place, a tailor has sewn two sleepers together, and only a fly is awake.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
    const sleepers = getParam(options, paramDefs, 'sleepers');
    const noon = getParam(options, paramDefs, 'noon');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 62);
    const place = forkPlaces(rand);
    const [slideX, slideY, first] = rolls(place(0), 3);
    const order = shuffled(CAMPS.map((_, i) => i), place(1));

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const sand = single ? lerpColor(ink, bg, night ? 0.7 : 0.86) : near(look, 40, night ? 0.22 : 0.84);
    const sandDark = lerpColor(sand, single ? (night ? pale : ink) : near(look, 26, night ? 0.4 : 0.56), 0.24);
    pen.flat(sand, -halfX, -halfY, halfX * 2, halfY * 2);

    const step = 3.02;
    const down = 2.04;
    const pairs = shuffled([[6, -1], [212, -1], [46, 6], [150, -1], [330, 46], [24, 200], [262, -1], [190, 46]] as const, place(2));

    for (let row = Math.floor((-halfY - 1) / down) - 1; row * down < halfY + 2.4; row++) {
      const ground = (row + (slideY - 0.5) * 0.4) * down + 0.62;
      if (ground + 0.6 < -halfY || ground - 1.8 > halfY) continue;
      const shift = (slideX + wrap(row * 0.5, 1) + 0.06 * Math.sin(row * 2)) * step;
      // Ripples of sand
      for (let i = Math.floor((-halfX - 1) / 1.3) - 1; i * 1.3 < halfX + 1; i++) {
        const [dx, dy, w] = rolls(place(3, row, i), 3);
        const [x, y] = [(i + dx * 0.6) * 1.3, ground - 0.34 + dy * 0.9 - 0.3];
        pen.curve(sandDark, 0.035, [[x - 0.3 - w * 0.2, y], [x - 0.1, y - 0.04], [x + 0.12, y + 0.02], [x + 0.34 + w * 0.2, y - 0.02]]);
      }
      for (let i = Math.floor((-halfX - shift) / step) - 1; i * step + shift < halfX + step; i++) {
        const own = place(5, row, i);
        const [dx, dy, kindRoll, sagRoll, foldRoll, flyRoll, turned, foldTurn, guests] = rolls(own, 9);
        const x = i * step + shift + (dx - 0.5) * 0.14;
        const y = ground + (dy - 0.5) * 0.14;
        if (Math.abs(x) > halfX + 1.9) continue;
        const number = wrap(i * 3 + row * 5 + Math.floor(first * 10), CAMPS.length);
        const [hueA, hueB] = pairs[wrap(i * 3 + row * 2, pairs.length)];
        const one = single ? (night ? lerpColor(ink, bg, 0.2) : ink) : near(look, hueA, night ? 0.5 : 0.46);
        const other = hueB < 0 || single ? pale : distinct(one, [near(look, hueB, 0.72), pale], 80);
        const stripes = Math.max(6, Math.round(17 / stripeWidth));
        const half = 1.4;
        const twoBays = kindRoll < 0.34;
        const across = kindRoll > 0.76;
        const waves = 2 + Math.floor(foldRoll * 3);
        const lift = (foldTurn - 0.5) * 0.22;
        /** The cloth: s goes along it, t from the far edge to the near one */
        const cloth = (s: number, t: number): Dot => {
          const bay = twoBays ? Math.abs(Math.sin(s * TAU)) ** 0.9 * 0.7 : 4 * s * (1 - s);
          return [(s - 0.5) * 2 * half * mix(0.86, 1, t), -1.7 + t * 0.58 + bay * mix(0.1, 0.22 + sagRoll * 0.08, t) + (s - 0.5) * lift + Math.sin(s * Math.PI * waves + 0.6) * 0.022 * t];
        };
        const strip = (p: Pen, color: string, s0: number, s1: number, t0: number, t1: number, spot: (s: number, t: number) => Dot) => p.form(color, (c) => {
          const n = across ? 18 : 5;
          for (let k = 0; k <= n; k++) c.lineTo(...(across ? spot(mix(s0, s1, k / n), t0) : spot(s0, mix(t0, t1, k / n))));
          for (let k = n; k >= 0; k--) c.lineTo(...(across ? spot(mix(s0, s1, k / n), t1) : spot(s1, mix(t0, t1, k / n))));
          c.closePath();
        }, 0);

        pen.at(x, y, 1, (p) => {
          // Shade on the sand, and the light between the threads
          const slant = mix(0.62, 0.05, noon) * (single ? 0.6 : 1);
          const deepShade = withAlpha(lerpColor(ink, near(look, 262, 0.3), 0.3), night ? 0.5 : 0.3 + noon * 0.12);
          const shadeSpot = (s: number, t: number): Dot => [(s - 0.5) * 2 * half * 1.02 + slant * (0.5 - t) + 0.1, mix(-0.44, 0.26, t) + Math.sin(s * Math.PI) * 0.05 * (t - 0.4)];
          const edge = (c: Ctx) => {
            for (let k = 0; k <= 12; k++) c.lineTo(...shadeSpot(k / 12, 0));
            for (let k = 12; k >= 0; k--) c.lineTo(...shadeSpot(k / 12, 1));
            c.closePath();
          };
          p.form(withAlpha(lerpColor(ink, near(look, 262, 0.3), 0.3), night ? 0.32 : 0.2), edge, 0);
          // The far poles
          for (const s of [0, 1]) p.line(near(look, 30, 0.42), 0.045, [cloth(s, 0)[0], -0.36], cloth(s, 0));
          if (twoBays) p.line(near(look, 30, 0.42), 0.045, [0, -0.38], cloth(0.5, 0));
          const base = lerpColor(sand, ink, night ? 0.3 : 0.24);
          const dress: Dress = (hue, change = {}) => {
            const wear = wearOf(look, own, base, look.brights.map((color) => toned(look, color, night ? 0.7 : 0.5)));
            if (!single && hue > 0) wear.top = distinct(wear.skin, [near(look, hue, night ? 0.66 : 0.54), wear.top], 70);
            if (wear.legs === 'bare') wear.legs = 'trousers';
            wear.trim = distinct(wear.top, [pale, ink], 80);
            return { ...wear, low: distinct(wear.top, [wear.low, pale, ink], 70), ...change };
          };
          const present = guests < sleepers * 1.02;
          if (present) p.at(0, 0.02, 1, (q) => CAMPS[order[number]](q, { look, dress, guest: (index) => wrap(guests * 7.3 + index * 0.37, 1) < sleepers }), 0, turned < 0.5);
          else {
            rug(p, 0, 0.8, hueA, 46);
            jug(p, 0.5, 0.05, 18);
          }
          // The stripes fall on everything below and climb over it
          p.clip(edge, () => {
            for (let k = 0; k < stripes; k += 2) {
              const climb = (s: number, t: number): Dot => {
                const [sx, sy] = shadeSpot(s, t);
                return [sx + Math.sin(t * Math.PI) * 0.07 * Math.sin(s * 9 + 1), sy];
              };
              const n = 9;
              p.form(deepShade, (c) => {
                for (let q = 0; q <= n; q++) c.lineTo(...climb(k / stripes, q / n));
                for (let q = n; q >= 0; q--) c.lineTo(...climb((k + 1) / stripes, q / n));
                c.closePath();
              }, 0);
            }
          });
          // Ropes
          for (const s of [0, 1]) {
            const [cx, cy] = cloth(s, 1);
            const out = s ? 1 : -1;
            p.line(lerpColor(sand, ink, 0.55), 0.018, [cx, cy], [cx + out * 0.22, 0.12]);
            p.line(near(look, 30, 0.42), 0.04, [cx + out * 0.24, 0.05], [cx + out * 0.21, 0.16]);
          }
          // The cloth from above
          const n = across ? Math.max(4, Math.round(stripes * 0.42)) : stripes;
          p.form(one, (c) => {
            for (let k = 0; k <= 24; k++) c.lineTo(...cloth(k / 24, 0));
            for (let k = 24; k >= 0; k--) c.lineTo(...cloth(k / 24, 1));
            c.closePath();
          }, 0.03);
          for (let k = 1; k < n; k += 2) if (across) strip(p, other, 0, 1, k / n, (k + 1) / n, cloth);
          else strip(p, other, k / n, (k + 1) / n, 0, 1, cloth);
          // It sags: light on the far side, dark in the hollow
          p.form(withAlpha(pale, night ? 0.1 : 0.2), (c) => {
            for (let k = 0; k <= 16; k++) c.lineTo(...cloth(k / 16, 0));
            for (let k = 16; k >= 0; k--) c.lineTo(...cloth(k / 16, 0.26));
            c.closePath();
          }, 0);
          p.form(withAlpha(ink, 0.14), (c) => {
            for (let k = 0; k <= 16; k++) c.lineTo(...cloth(k / 16, 0.72 - Math.sin((k / 16) * Math.PI) * 0.16));
            for (let k = 16; k >= 0; k--) c.lineTo(...cloth(k / 16, 1));
            c.closePath();
          }, 0);
          // The front hangs down in tongues
          const tongues = across ? 14 : n;
          for (let k = 0; k < tongues; k++) {
            const [a, b] = [cloth(k / tongues, 1), cloth((k + 1) / tongues, 1)];
            const drop = across ? 0.16 : 0.17;
            p.form(k % 2 ? other : one, (c) => {
              c.moveTo(...a);
              c.lineTo(...b);
              c.lineTo(b[0], b[1] + drop * 0.6);
              c.quadraticCurveTo((a[0] + b[0]) / 2, Math.max(a[1], b[1]) + drop * 1.35, a[0], a[1] + drop * 0.6);
              c.closePath();
            }, 0.012);
          }
          for (const s of twoBays ? [0, 0.5, 1] : [0, 1]) {
            const [cx, cy] = cloth(s, 1);
            if (s !== 0.5) {
              p.line(deep(look, near(look, 30, 0.42), 0.6), 0.075, [cx, 0.14], [cx, cy - 0.06]);
              p.line(near(look, 34, 0.56), 0.045, [cx, 0.14], [cx, cy - 0.06]);
            }
            p.ball(near(look, 46, 0.76), cx, cy - 0.09, 0.045);
          }
          // The only one awake
          if (present && flyRoll < 0.6) {
            const fx = -0.8 + flyRoll * 2.4;
            ctx.setLineDash([0.035, 0.05]);
            p.curve(pale, 0.016, [[fx - 0.5, -0.5], [fx - 0.3, -0.7], [fx - 0.12, -0.52], [fx - 0.22, -0.44], [fx - 0.2, -0.62], [fx, -0.68]]);
            ctx.setLineDash([]);
            for (const side of [-1, 1]) p.disc(withAlpha(pale, 0.95), fx + 0.03 + side * 0.022, -0.73, 0.032, 0.018, side * -0.7);
            p.disc(ink, fx + 0.03, -0.69, 0.03, 0.022);
          }
        });
        if (noon > 0.3 && !twoBays) for (const k of [0, 1]) pen.curve(withAlpha(night ? pale : near(look, 24, 0.66), 0.35), 0.022, [[x + step / 2 - 0.08 + k * 0.12, y - 0.52], [x + step / 2 - 0.04 + k * 0.12, y - 0.66], [x + step / 2 - 0.1 + k * 0.12, y - 0.8], [x + step / 2 - 0.05 + k * 0.12, y - 0.95]]);
      }
    }
    ctx.restore();
  },
};
