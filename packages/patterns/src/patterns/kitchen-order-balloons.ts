import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'balloonSize', label: 'Balloon Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'orders', label: 'Orders in the Air', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'rush', label: 'Rush', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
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

// ── The kitchen ─────────

interface Kitchen {
  look: Look;
  line: string;
  cream: string;
  gold: string;
  red: string;
  green: string;
  blue: string;
  pink: string;
  brown: string;
  steel: string;
  steelDark: string;
  dark: string;
  /** Strong colours, never empty */
  paints: string[];
}

/** Keeps a colour of the palette as it is, unless it is very dark or very pale */
function vivid(look: Look, color: string): string {
  const level = Math.log(lightness(color) / lightness(look.ink)) / Math.max(0.05, Math.log(lightness(look.pale) / lightness(look.ink)));
  return level < 0.36 ? toned(look, color, 0.38) : level > 0.76 ? toned(look, color, 0.7) : color;
}

type Trace = (c: Ctx) => void;

// ── Orders, drawn in a circle with a radius of one ─────────

const eye = (pen: Pen, k: Kitchen, x: number, y: number, r = 0.05) => pen.disc(k.line, x, y, r);

function plate(pen: Pen, k: Kitchen, y: number, wide = 0.95) {
  pen.ball(k.cream, 0, y, wide, 0.16, 0, 0.06);
  pen.ball(lerpColor(k.cream, k.line, 0.1), 0, y - 0.02, wide * 0.72, 0.09, 0, 0);
}

function bowTie(pen: Pen, color: string, x: number, y: number, s: number, turn = 0) {
  pen.at(x, y, s, (p) => {
    for (const m of [-1, 1]) p.form(color, (c) => {
      c.moveTo(0, 0);
      c.quadraticCurveTo(m * 0.5, -0.62, m * 0.95, -0.42);
      c.quadraticCurveTo(m * 1.1, 0, m * 0.95, 0.42);
      c.quadraticCurveTo(m * 0.5, 0.62, 0, 0);
    }, 0.14);
    p.ball(color, 0, 0, 0.2, 0.24, 0, 0.12);
  }, turn);
}

function crown(pen: Pen, k: Kitchen, x: number, y: number, s: number) {
  pen.at(x, y, s, (p) => p.poly(k.gold, [[-0.6, 0], [-0.72, -0.8], [-0.3, -0.36], [0, -0.95], [0.3, -0.36], [0.72, -0.8], [0.6, 0]], 0.16));
}

const ORDERS: readonly ((pen: Pen, k: Kitchen) => void)[] = [
  (pen, k) => { // A soup with a star in it
    for (const x of [-0.42, 0.44]) pen.curve(withAlpha(k.line, 0.5), 0.05, [[x, -0.5], [x + 0.1, -0.64], [x - 0.06, -0.8], [x + 0.04, -0.94]]);
    pen.form(k.blue, (c) => {
      c.moveTo(-0.92, -0.14);
      c.quadraticCurveTo(-0.82, 0.72, -0.26, 0.74);
      c.lineTo(0.26, 0.74);
      c.quadraticCurveTo(0.82, 0.72, 0.92, -0.14);
      c.closePath();
    }, 0.07);
    pen.ball(lerpColor(k.red, k.gold, 0.35), 0, -0.14, 0.92, 0.24, 0, 0.07);
    pen.poly(k.gold, Array.from({ length: 10 }, (_, i) => {
      const [x, y] = polar(i % 2 ? 0.2 : 0.46, (i / 10) * TAU - Math.PI / 2);
      return [x, y * 0.86 - 0.3] as const;
    }), 0.07);
    pen.line(k.cream, 0.08, [-0.62, 0.22], [-0.48, 0.48]);
  },
  (pen, k) => { // Three eggs with a hat
    for (const [x, y, r] of [[-0.48, 0.28, 0.46], [0.5, 0.3, 0.44], [0, -0.06, 0.52]] as const) {
      pen.blob(k.cream, Array.from({ length: 7 }, (_, i) => polar(r * (0.95 + (i % 2) * 0.2), i * 0.9, x, y) as Dot).map(([a, b]) => [a, y + (b - y) * 0.76] as const), 0.06);
      pen.ball(k.gold, x, y - 0.02, r * 0.42, r * 0.36, 0, 0.045);
      pen.disc(lerpColor(k.gold, k.cream, 0.7), x - r * 0.14, y - 0.09, r * 0.1);
    }
    pen.at(0.02, -0.38, 0.62, (p) => {
      p.box(k.dark, -0.34, -0.72, 0.68, 0.72, 0.04, 0.1);
      p.flat(k.red, -0.34, -0.22, 0.68, 0.16);
      p.ball(k.dark, 0, 0, 0.62, 0.12, 0, 0.1);
    }, -0.12);
  },
  (pen, k) => { // A fish with a bow
    plate(pen, k, 0.52);
    pen.form(k.blue, (c) => {
      c.moveTo(-0.92, 0.12);
      c.bezierCurveTo(-0.6, -0.46, 0.16, -0.48, 0.5, 0.04);
      c.lineTo(0.94, -0.36);
      c.quadraticCurveTo(0.8, 0.1, 0.94, 0.52);
      c.lineTo(0.5, 0.18);
      c.bezierCurveTo(0.16, 0.62, -0.6, 0.6, -0.92, 0.12);
    }, 0.07);
    pen.stroke(lerpColor(k.blue, k.line, 0.4), 0.045, (c) => {
      c.moveTo(-0.44, -0.18);
      c.quadraticCurveTo(-0.26, 0.1, -0.44, 0.38);
      for (const [x, y] of [[-0.12, -0.02], [0.12, -0.02], [0, 0.18], [0.24, 0.18]]) {
        c.moveTo(x, y);
        c.quadraticCurveTo(x + 0.1, y + 0.1, x, y + 0.18);
      }
    });
    eye(pen, k, -0.62, 0.02, 0.06);
    pen.arc(k.line, 0.045, -0.78, 0.14, 0.12, 0.1, 1.4);
    bowTie(pen, k.red, -0.16, -0.44, 0.36, -0.1);
  },
  (pen, k) => { // A birthday
    plate(pen, k, 0.66);
    pen.box(k.pink, -0.7, 0.06, 1.4, 0.56, 0.06, 0.07);
    pen.box(k.brown, -0.46, -0.36, 0.92, 0.42, 0.06, 0.07);
    pen.form(k.cream, (c) => {
      c.moveTo(-0.7, 0.04);
      c.lineTo(0.7, 0.04);
      c.lineTo(0.7, 0.2);
      for (let i = 0; i < 5; i++) c.quadraticCurveTo(0.7 - i * 0.28 - 0.14, 0.2 + (i % 2 ? 0.2 : 0.3), 0.7 - (i + 1) * 0.28, 0.2);
      c.closePath();
    }, 0.05);
    for (const [i, x] of [-0.28, 0, 0.28].entries()) {
      pen.box([k.red, k.blue, k.green][i], x - 0.05, -0.62, 0.1, 0.28, 0.02, 0.05);
      pen.ball(k.gold, x, -0.76, 0.07, 0.12, 0, 0.05);
    }
  },
  (pen, k) => { // An onion. It is always crossed out.
    pen.curve(k.green, 0.12, [[0, -0.4], [-0.08, -0.66], [-0.24, -0.86]]);
    pen.curve(k.green, 0.12, [[0, -0.4], [0.06, -0.7], [0.24, -0.84]]);
    const bulb: Trace = (c) => {
      c.moveTo(0, -0.56);
      c.bezierCurveTo(0.14, -0.3, 0.78, -0.24, 0.74, 0.2);
      c.bezierCurveTo(0.7, 0.62, 0.2, 0.66, 0, 0.72);
      c.bezierCurveTo(-0.2, 0.66, -0.7, 0.62, -0.74, 0.2);
      c.bezierCurveTo(-0.78, -0.24, -0.14, -0.3, 0, -0.56);
    };
    pen.form(lerpColor(k.gold, k.brown, 0.3), bulb, 0.07);
    pen.clip(bulb, () => {
      for (const s of [-1, 1]) for (const w of [0.24, 0.52]) pen.curve(lerpColor(k.brown, k.gold, 0.25), 0.05, [[0, -0.5], [s * w, 0], [s * w * 0.9, 0.4], [0, 0.74]]);
    });
    for (const s of [-1, 1]) {
      eye(pen, k, s * 0.2, 0.12, 0.055);
      pen.form(k.blue, (c) => c.ellipse(s * 0.24, 0.34, 0.05, 0.09, 0, 0, TAU), 0.035);
    }
    pen.arc(k.line, 0.05, 0, 0.42, 0.13, Math.PI * 1.15, Math.PI * 1.85);
  },
  (pen, k) => { // A tower of pancakes with an umbrella
    plate(pen, k, 0.72);
    for (let i = 0; i < 6; i++) pen.box(i % 2 ? lerpColor(k.gold, k.brown, 0.4) : k.gold, -0.62 + (i % 3) * 0.05, 0.5 - i * 0.17, 1.18, 0.18, 0.09, 0.055);
    pen.form(k.red, (c) => {
      c.moveTo(-0.5, -0.38);
      c.quadraticCurveTo(0, -0.62, 0.56, -0.38);
      c.lineTo(0.56, -0.14);
      c.quadraticCurveTo(0.46, 0.02, 0.36, -0.14);
      c.lineTo(0.34, -0.24);
      c.lineTo(-0.16, -0.24);
      c.lineTo(-0.18, 0.14);
      c.quadraticCurveTo(-0.28, 0.28, -0.38, 0.14);
      c.lineTo(-0.4, -0.24);
      c.closePath();
    }, 0.055);
    pen.line(k.line, 0.06, [0.12, -0.4], [0.26, -0.98]);
    pen.poly(k.green, [[-0.24, -0.74], [0.24, -1.02], [0.7, -0.56]], 0.06);
  },
  (pen, k) => { // Noodles with one enormous meatball
    plate(pen, k, 0.62);
    for (let i = 0; i < 7; i++) pen.arc(i % 2 ? k.gold : lerpColor(k.gold, k.cream, 0.45), 0.12, -0.48 + i * 0.16, 0.48, 0.3, Math.PI, TAU);
    for (let i = 0; i < 6; i++) pen.arc(lerpColor(k.gold, k.brown, 0.35), 0.035, -0.4 + i * 0.16, 0.48, 0.3, Math.PI, TAU);
    pen.form(k.red, (c) => {
      c.moveTo(-0.5, 0.2);
      c.quadraticCurveTo(-0.2, 0.0, 0.2, 0.02);
      c.quadraticCurveTo(0.5, 0.06, 0.56, 0.28);
      c.quadraticCurveTo(0.4, 0.4, 0.26, 0.26);
      c.quadraticCurveTo(0, 0.5, -0.2, 0.28);
      c.quadraticCurveTo(-0.4, 0.42, -0.5, 0.2);
    }, 0.05);
    pen.ball(k.brown, 0, -0.32, 0.5, 0.46, 0, 0.07);
    for (const [x, y] of [[-0.24, -0.5], [0.16, -0.58], [0.28, -0.24], [-0.1, -0.14], [-0.32, -0.24]]) pen.disc(lerpColor(k.brown, k.line, 0.3), x, y, 0.05);
    pen.arc(withAlpha(k.cream, 0.8), 0.06, 0, -0.32, 0.36, Math.PI * 1.1, Math.PI * 1.45);
  },
  (pen, k) => { // A slice with a moustache
    const slice: readonly Dot[] = [[-0.74, -0.5], [0.74, -0.5], [0, 0.94]];
    pen.poly(k.gold, slice, 0.08);
    pen.box(lerpColor(k.brown, k.gold, 0.3), -0.86, -0.72, 1.72, 0.3, 0.15, 0.07);
    for (const [x, y] of [[-0.3, -0.24], [0.34, -0.2], [0, 0.52]]) pen.ball(k.red, x, y, 0.13, 0.13, 0, 0.05);
    for (const s of [-1, 1]) {
      eye(pen, k, s * 0.13, 0.02, 0.055);
      pen.form(k.line, (c) => {
        c.moveTo(0, 0.18);
        c.quadraticCurveTo(s * 0.18, 0.08, s * 0.4, 0.26);
        c.quadraticCurveTo(s * 0.46, 0.16, s * 0.44, 0.08);
        c.quadraticCurveTo(s * 0.52, 0.42, s * 0.16, 0.34);
        c.closePath();
      }, 0);
    }
  },
  (pen, k) => { // A sausage that is a dog
    for (const x of [-0.5, -0.32, 0.36, 0.54]) pen.box(k.brown, x - 0.06, 0.3, 0.13, 0.42, 0.05, 0.055);
    pen.curve(k.line, 0.16, [[0.8, 0], [0.96, -0.2], [0.92, -0.42]]);
    pen.curve(k.red, 0.09, [[0.8, 0], [0.96, -0.2], [0.92, -0.42]]);
    pen.box(lerpColor(k.gold, k.brown, 0.3), -0.76, 0.04, 1.52, 0.42, 0.21, 0.07);
    pen.box(k.red, -0.96, -0.2, 1.86, 0.34, 0.17, 0.07);
    pen.curve(k.gold, 0.08, [[-0.4, -0.08], [-0.22, 0.02], [-0.04, -0.12], [0.14, 0.02], [0.32, -0.12], [0.5, 0.02], [0.66, -0.08]]);
    pen.ball(k.red, -0.76, -0.3, 0.28, 0.24, 0.1, 0.07);
    pen.ball(k.brown, -0.58, -0.28, 0.1, 0.24, -0.3, 0.06);
    eye(pen, k, -0.84, -0.36, 0.045);
    pen.disc(k.line, -1.01, -0.27, 0.06);
  },
  (pen, k) => { // An ice with everything
    pen.poly(lerpColor(k.gold, k.brown, 0.35), [[-0.34, 0.12], [0.34, 0.12], [0, 0.98]], 0.07);
    pen.stroke(k.brown, 0.04, (c) => {
      for (const t of [-0.16, 0.1]) {
        c.moveTo(t - 0.1, 0.16);
        c.lineTo(t + 0.16, 0.56);
        c.moveTo(-t + 0.1, 0.16);
        c.lineTo(-t - 0.16, 0.56);
      }
    });
    for (const [x, y, color] of [[-0.28, 0, k.pink], [0.28, 0, k.green], [0, -0.38, k.cream]] as const) pen.ball(color, x, y, 0.34, 0.32, 0, 0.065);
    pen.ball(k.red, 0.02, -0.76, 0.12, 0.12, 0, 0.05);
    pen.curve(k.line, 0.04, [[0.04, -0.86], [0.12, -0.98], [0.22, -1.0]]);
    pen.box(k.brown, 0.26, -0.8, 0.1, 0.6, 0.03, 0.05);
    eye(pen, k, -0.1, -0.4, 0.04);
    eye(pen, k, 0.1, -0.4, 0.04);
    pen.arc(k.line, 0.04, 0, -0.36, 0.09, 0.3, Math.PI - 0.3);
  },
  (pen, k) => { // Cheese, with its owner
    pen.poly(k.gold, [[-0.9, 0.3], [0.72, -0.34], [0.86, 0.3]], 0.07);
    pen.box(lerpColor(k.gold, k.brown, 0.18), -0.9, 0.28, 1.76, 0.4, 0.03, 0.07);
    for (const [x, y, r] of [[-0.42, 0.48, 0.1], [0.12, 0.5, 0.13], [0.62, 0.44, 0.09], [0.4, 0.06, 0.12]]) pen.ball(lerpColor(k.gold, k.brown, 0.5), x, y, r, r * 0.86, 0, 0.04);
    const fur = lerpColor(k.line, k.look.pale, 0.62);
    pen.curve(k.line, 0.05, [[-0.4, 0.08], [-0.66, 0.06], [-0.74, -0.2], [-0.92, -0.2]]);
    pen.ball(fur, -0.2, -0.16, 0.2, 0.26, 0.2, 0.06);
    pen.ball(fur, -0.02, -0.5, 0.2, 0.16, 0.2, 0.06);
    for (const x of [-0.18, 0.0]) pen.ball(k.pink, x, -0.68, 0.11, 0.12, 0, 0.055);
    eye(pen, k, 0.04, -0.53, 0.035);
    pen.disc(k.line, 0.18, -0.46, 0.04);
  },
  (pen, k) => { // Something very hot. Sometimes crossed out.
    for (const [x, y, t] of [[-0.42, 0.2, -0.3], [0.06, 0.28, 0], [0.5, 0.16, 0.34]] as const) pen.at(x, y, 1, (p) => {
      p.form(k.red, (c) => {
        c.moveTo(-0.17, -0.42);
        c.quadraticCurveTo(-0.24, 0.3, 0.1, 0.62);
        c.quadraticCurveTo(0.0, 0.2, 0.2, -0.42);
        c.quadraticCurveTo(0.02, -0.56, -0.17, -0.42);
      }, 0.065);
      p.curve(k.green, 0.11, [[0.02, -0.46], [0.04, -0.62], [0.14, -0.72]]);
      p.line(withAlpha(k.cream, 0.8), 0.05, [-0.08, -0.26], [-0.08, 0.02]);
    }, t);
  },
  (pen, k) => { // A sock in the soup. Always crossed out.
    pen.form(k.green, (c) => {
      c.moveTo(-0.34, -0.8);
      c.lineTo(0.2, -0.8);
      c.lineTo(0.2, 0.1);
      c.quadraticCurveTo(0.76, 0.2, 0.76, 0.5);
      c.quadraticCurveTo(0.7, 0.78, 0.3, 0.76);
      c.lineTo(-0.1, 0.74);
      c.quadraticCurveTo(-0.4, 0.66, -0.34, 0.2);
      c.closePath();
    }, 0.07);
    for (const y of [-0.42, -0.16]) pen.line(k.cream, 0.12, [-0.3, y], [0.16, y]);
    pen.box(k.red, -0.42, -0.9, 0.7, 0.22, 0.05, 0.06);
    pen.disc(k.red, 0.62, 0.56, 0.1, 0.13);
  },
  (pen, k) => { // A turkey in sun glasses
    plate(pen, k, 0.62);
    for (const s of [-1, 1]) {
      pen.at(s * 0.62, 0.02, 1, (p) => {
        p.box(k.cream, -0.05, -0.56, 0.1, 0.34, 0.03, 0.05);
        for (const t of [-1, 1]) p.ball(k.cream, t * 0.06, -0.58, 0.07, 0.07, 0, 0.05);
        p.ball(k.brown, 0, 0, 0.22, 0.34, 0, 0.06);
      }, s * 0.5);
    }
    pen.ball(lerpColor(k.brown, k.gold, 0.3), 0, 0.12, 0.64, 0.46, 0, 0.07);
    pen.arc(withAlpha(k.cream, 0.7), 0.06, 0, 0.12, 0.44, Math.PI * 1.12, Math.PI * 1.4);
    for (const s of [-1, 1]) pen.box(k.line, s * 0.22 - 0.17, 0.02, 0.34, 0.2, [0.03, 0.03, 0.1, 0.1], 0.03);
    pen.line(k.line, 0.05, [-0.4, 0.05], [0.4, 0.05]);
    pen.arc(k.line, 0.045, 0.02, 0.26, 0.16, 0.4, Math.PI - 0.6);
  },
  (pen, k) => { // A royal cabbage
    for (const [x, y, r] of [[-0.44, 0.06, 0.36], [0.44, 0.06, 0.36], [0, -0.16, 0.44], [-0.24, 0.3, 0.32], [0.26, 0.3, 0.32]] as const) pen.ball(y > 0.2 ? lerpColor(k.green, k.cream, 0.3) : k.green, x, y, r, r * 0.92, 0, 0.065);
    pen.box(lerpColor(k.green, k.cream, 0.6), -0.2, 0.42, 0.4, 0.4, [0, 0, 0.12, 0.12], 0.065);
    for (const s of [-1, 1]) {
      eye(pen, k, s * 0.17, 0.08, 0.055);
      pen.disc(withAlpha(k.red, 0.6), s * 0.32, 0.22, 0.08, 0.05);
    }
    pen.arc(k.line, 0.05, 0, 0.14, 0.13, 0.3, Math.PI - 0.3);
    crown(pen, k, 0, -0.52, 0.44);
  },
  (pen, k) => { // Tea for the whole table
    pen.stroke(k.line, 0.24, (c) => c.arc(-0.62, 0.12, 0.26, 1.2, 5.1));
    pen.stroke(k.red, 0.12, (c) => c.arc(-0.62, 0.12, 0.26, 1.2, 5.1));
    pen.limb(k.red, [[0.46, 0.3], [0.76, 0.14], [0.94, -0.3]], [0.18, 0.12, 0.08], 0.07);
    pen.ball(k.red, 0, 0.16, 0.62, 0.52, 0, 0.07);
    pen.ball(lerpColor(k.red, k.line, 0.2), 0, -0.3, 0.34, 0.1, 0, 0.06);
    pen.ball(k.gold, 0, -0.46, 0.1, 0.1, 0, 0.055);
    for (let i = 0; i < 6; i++) pen.disc(k.cream, ...polar(0.17, i * 1.047, 0, 0.18), 0.085);
    pen.disc(k.gold, 0, 0.18, 0.09);
    pen.curve(withAlpha(k.line, 0.5), 0.05, [[0.98, -0.46], [1.04, -0.6], [0.92, -0.72], [1.0, -0.88]]);
  },
];

/** Which orders are crossed out: 0 never, 1 always, 2 now and then */
const CROSSED = [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 2, 1, 0, 0, 0];

// ── Balloons ─────────

/** Outlines of about one unit from the middle, wider than high */
const SHAPES: readonly ((c: Ctx) => void)[] = [
  (c) => { // A shout
    for (let i = 0; i < 26; i++) {
      const r = i % 2 ? 0.86 : 1.08 + (i % 3) * 0.07;
      const [x, y] = polar(r, (i / 26) * TAU);
      c.lineTo(x * 1.14, y * 0.94);
    }
    c.closePath();
  },
  (c) => c.ellipse(0, 0, 1.18, 0.92, 0, 0, TAU),
  (c) => { // Hot steam
    const n = 9;
    for (let i = 0; i < n; i++) {
      const [x, y] = polar(0.8, ((i + 0.5) / n) * TAU);
      c.ellipse(x * 1.14, y * 0.94, 0.42, 0.38, 0, ((i + 0.5) / n) * TAU - 1.2, ((i + 0.5) / n) * TAU + 1.2);
    }
    c.closePath();
  },
  (c) => c.roundRect(-1.12, -0.86, 2.24, 1.72, 0.34),
  (c) => { // Wavy, from somebody who is tired
    for (let i = 0; i < 80; i++) {
      const a = (i / 80) * TAU;
      const [x, y] = polar(0.98 + Math.sin(a * 11) * 0.05, a);
      c.lineTo(x * 1.16, y * 0.92);
    }
    c.closePath();
  },
  (c) => { // A corner sticks up: somebody is in a hurry
    c.moveTo(-1.1, -0.6);
    c.lineTo(0.92, -0.98);
    c.lineTo(1.24, 0.68);
    c.lineTo(-1.16, 0.9);
    c.closePath();
  },
];

interface Speech {
  x: number;
  y: number;
  size: number;
  shape: number;
  order: number;
  crossed: boolean;
  paint: number;
  turn: number;
  /** The mouth that shouts */
  mouth: Dot | null;
}

function balloon(pen: Pen, k: Kitchen, speech: Speech, paper: string) {
  const { x, y, size, shape, order, crossed, turn, mouth } = speech;
  const body: Trace = SHAPES[shape];
  const ink = k.line;
  const tail: Trace = (c) => {
    if (!mouth) return;
    const [mx, my] = [(mouth[0] - x) / size, (mouth[1] - y) / size];
    const far = Math.hypot(mx, my);
    const [ux, uy] = [mx / far, my / far];
    const bend = (mx > 0 ? 1 : -1) * 0.22;
    c.moveTo(ux * 0.4 - uy * 0.34, uy * 0.4 + ux * 0.34);
    c.quadraticCurveTo(ux * far * 0.66 - uy * (0.1 + bend), uy * far * 0.66 + ux * (0.1 + bend), mx, my);
    c.quadraticCurveTo(ux * far * 0.6 - uy * (bend - 0.12), uy * far * 0.6 + ux * (bend - 0.12), ux * 0.4 + uy * 0.34, uy * 0.4 - ux * 0.34);
    c.closePath();
  };
  pen.at(x, y, size, (p) => {
    // The shadow, the rims of both parts, then the paper of both
    p.at(0.07, 0.1, 1, (q) => {
      q.form(withAlpha(ink, 0.26), body, 0);
    }, turn);
    p.at(0, 0, 1, (q) => q.form(paper, body, 0.12, ink), turn);
    p.form(paper, tail, 0.12, ink);
    p.at(0, 0, 1, (q) => q.form(paper, body, 0), turn);
    p.at(0, 0, 0.75, (q) => {
      ORDERS[order](q, k);
      if (!crossed) return;
      q.line(k.line, 0.32, [-0.96, 0.9], [0.96, -0.9]);
      q.line(k.red, 0.2, [-0.96, 0.9], [0.96, -0.9]);
    }, turn * 0.6);
  });
}

// ── The crew ─────────

const POSES = {
  stir: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.12, -0.56], [0.24, -0.62]], feet: [[-0.08, 0], [0.08, 0]] },
  flip: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.52], [0.26, -0.58]], feet: [[-0.08, 0], [0.08, 0]], nod: -0.3 },
  shout: { hip: [0, -0.46], neck: [0.03, -0.77], hands: [[0.16, -0.84], [0.15, -0.98]], feet: [[-0.08, 0], [0.08, 0]], mood: 'open', nod: -0.25 },
  point: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.5], [0.24, -1.0]], feet: [[-0.08, 0], [0.08, 0]], mood: 'open', nod: -0.2 },
  chop: { hip: [0, -0.46], neck: [0.04, -0.77], hands: [[0.17, -0.5], [0.24, -0.6]], feet: [[-0.08, 0], [0.08, 0]] },
  wash: { hip: [0, -0.46], neck: [0.04, -0.77], hands: [[0.2, -0.52], [0.26, -0.56]], feet: [[-0.08, 0], [0.08, 0]] },
  throw: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -1.1], [0.15, -1.1]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh', arms: [-1, 1] },
  dread: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.13, -0.9], [0.13, -0.9]], feet: [[-0.08, 0], [0.08, 0]], face: 0, mood: 'open', arms: [-1, 1] },
  run: { hip: [0, -0.48], neck: [0.09, -0.78], hands: [[0.25, -0.64], [0.28, -0.7]], feet: [[-0.28, -0.16], [0.18, -0.02]], mood: 'open' },
  tray: { hip: [0, -0.48], neck: [0.05, -0.79], hands: [[-0.18, -0.56], [0.12, -1.02]], feet: [[-0.26, -0.12], [0.19, -0.02]] },
} satisfies Record<string, Pose>;

type Task = keyof typeof POSES;

function spoon(pen: Pen, k: Kitchen) {
  pen.line(k.line, 0.05, [0.02, -0.08], [-0.03, 0.18]);
  pen.line(k.brown, 0.026, [0.02, -0.08], [-0.03, 0.18]);
}

function pan(pen: Pen, k: Kitchen) {
  pen.line(k.line, 0.052, [0, 0], [0.16, 0.0]);
  pen.form(k.dark, (c) => {
    c.moveTo(0.14, -0.035);
    c.lineTo(0.44, -0.035);
    c.quadraticCurveTo(0.42, 0.05, 0.36, 0.05);
    c.lineTo(0.22, 0.05);
    c.quadraticCurveTo(0.16, 0.05, 0.14, -0.035);
  }, 0.024, k.line);
  // The pancake is on its way
  pen.at(0.32, -0.34, 1, (p) => p.ball(k.gold, 0, 0, 0.13, 0.042, 0, 0.022), -0.5);
  for (const s of [-1, 1]) pen.curve(k.line, 0.014, [[0.3 + s * 0.09, -0.09], [0.3 + s * 0.12, -0.16], [0.3 + s * 0.1, -0.23]]);
}

function plates(pen: Pen, k: Kitchen, count: number, lean = 0.012) {
  for (let i = 0; i < count; i++) {
    const x = Math.sin(i * 0.9) * lean * 2;
    pen.box(i % 3 === 1 ? k.pink : k.cream, x - 0.14, -0.032 - i * 0.034, 0.28, 0.03, 0.015, 0.016);
  }
}

function pot(pen: Pen, k: Kitchen, x: number, y: number, w: number, h: number, color: string) {
  for (const s of [-1, 1]) pen.box(k.dark, x + s * (w / 2 + 0.024) - 0.03, y - h * 0.78, 0.06, 0.035, 0.012, 0.014);
  pen.box(color, x - w / 2, y - h, w, h, [0.012, 0.012, 0.045, 0.045], 0.02);
  pen.flat(withAlpha(k.cream, 0.5), x - w * 0.36, y - h * 0.8, w * 0.1, h * 0.55, 0.012);
  pen.box(lerpColor(color, k.line, 0.25), x - w / 2 - 0.014, y - h - 0.02, w + 0.028, 0.036, 0.012, 0.016);
}

function flames(pen: Pen, k: Kitchen, x: number, y: number, w: number, height: number) {
  for (let i = 0; i < 4; i++) {
    const fx = x - w / 2 + (i + 0.5) * (w / 4);
    const h = height * (i % 2 ? 1 : 0.72);
    pen.form(i % 2 ? k.red : k.gold, (c) => {
      c.moveTo(fx - w * 0.13, y);
      c.quadraticCurveTo(fx - w * 0.16, y - h * 0.5, fx + 0.006, y - h);
      c.quadraticCurveTo(fx + w * 0.16, y - h * 0.5, fx + w * 0.13, y);
      c.closePath();
    }, 0.012);
  }
}

const TOP = -0.46;
const HALF = 0.95;

/** Pieces of the long kitchen counter: a stove, an oven, a sink, a table, a shelf for plates */
const COUNTERS: readonly ((pen: Pen, k: Kitchen, luck: readonly number[], rush: number) => void)[] = [
  (pen, k, luck, rush) => { // Stove
    pen.box(k.steel, -HALF / 2, TOP + 0.05, HALF, -TOP - 0.05, 0.01, 0.02);
    pen.box(k.dark, -HALF / 2 + 0.03, TOP + 0.02, HALF - 0.06, 0.05, 0.01, 0.016);
    for (let i = 0; i < 5; i++) pen.ball(k.red, -0.3 + i * 0.15, TOP + 0.13, 0.03, 0.03, 0, 0.014);
    pen.box(k.steelDark, -0.36, TOP + 0.2, 0.72, 0.2, 0.02, 0.018);
    pen.line(k.cream, 0.02, [-0.28, TOP + 0.245], [0.28, TOP + 0.245]);
    for (const [i, x] of [0.02, 0.34].entries()) {
      flames(pen, k, x, TOP + 0.024, 0.24, 0.07 + rush * 0.06);
      pot(pen, k, x, TOP - 0.05 - rush * 0.02, i ? 0.22 : 0.3, (i ? 0.13 : 0.2) + luck[0] * 0.05, i ? k.gold : k.paints[Math.floor(luck[1] * k.paints.length)]);
    }
  },
  (pen, k, luck) => { // Oven
    pen.box(k.paints[Math.floor(luck[2] * k.paints.length)], -HALF / 2, TOP + 0.05, HALF, -TOP - 0.05, 0.01, 0.02);
    pen.box(k.steelDark, -HALF / 2 - 0.005, TOP, HALF + 0.01, 0.055, 0.008, 0.018);
    pen.box(k.dark, -0.32, TOP + 0.13, 0.64, 0.27, 0.03, 0.02);
    const glow: Trace = (c) => c.roundRect(-0.28, TOP + 0.165, 0.56, 0.2, 0.02);
    pen.form(lerpColor(k.gold, k.red, 0.35), glow, 0);
    pen.clip(glow, () => {
      for (const x of [-0.17, 0.02, 0.2]) pen.ball(k.brown, x, TOP + 0.33, 0.09, 0.07, 0, 0.016);
      pen.line(k.dark, 0.014, [-0.3, TOP + 0.345], [0.3, TOP + 0.345]);
    });
    pen.line(k.line, 0.034, [-0.24, TOP + 0.1], [0.24, TOP + 0.1]);
    pen.line(k.cream, 0.018, [-0.24, TOP + 0.1], [0.24, TOP + 0.1]);
    // A roast on top
    pen.box(k.steel, 0.02, TOP - 0.06, 0.38, 0.06, 0.02, 0.018);
    pen.ball(lerpColor(k.brown, k.gold, 0.3), 0.2, TOP - 0.1, 0.13, 0.08, 0, 0.018);
    for (const s of [-1, 1]) pen.line(k.cream, 0.024, [0.2 + s * 0.12, TOP - 0.12], [0.2 + s * 0.18, TOP - 0.17]);
  },
  (pen, k, luck) => { // Sink
    pen.box(k.cream, -HALF / 2, TOP + 0.05, HALF, -TOP - 0.05, 0.01, 0.02);
    for (const x of [-0.24, 0.24]) {
      pen.box(lerpColor(k.cream, k.blue, 0.4), x - 0.2, TOP + 0.12, 0.4, 0.3, 0.015, 0.016);
      pen.ball(k.gold, x + (x > 0 ? -0.15 : 0.15), TOP + 0.27, 0.018, 0.018, 0, 0.01);
    }
    pen.at(-0.33, TOP, 1, (p) => plates(p, k, 7 + Math.floor(luck[0] * 5), 0.014));
    pen.box(k.steelDark, -HALF / 2 - 0.005, TOP, HALF + 0.01, 0.055, 0.008, 0.018);
    pen.curve(k.line, 0.056, [[0.42, TOP], [0.42, TOP - 0.24], [0.32, TOP - 0.3], [0.24, TOP - 0.22]]);
    pen.curve(k.steel, 0.03, [[0.42, TOP], [0.42, TOP - 0.24], [0.32, TOP - 0.3], [0.24, TOP - 0.22]]);
    for (const [x, y, r] of [[0.02, -0.02, 0.07], [0.12, -0.05, 0.085], [0.24, -0.03, 0.08], [0.33, -0.01, 0.055], [-0.05, 0, 0.045], [0.08, -0.17, 0.03], [0.32, -0.15, 0.022]]) {
      pen.ball(lerpColor(k.cream, k.blue, 0.16), x, TOP + y, r, r, 0, 0.012);
      pen.disc(k.cream, x - r * 0.3, TOP + y - r * 0.3, r * 0.26);
    }
  },
  (pen, k, luck) => { // Table
    const wood = lerpColor(k.brown, k.gold, 0.25);
    for (const x of [-0.4, 0.4]) pen.box(wood, x - 0.03, TOP + 0.05, 0.06, -TOP - 0.05, 0.006, 0.018);
    pen.box(wood, -0.42, -0.12, 0.84, 0.04, 0.006, 0.016);
    // Crates below
    for (const [i, x] of [-0.21, 0.19].entries()) {
      const stuff = i ? k.red : k.green;
      for (const dx of [-0.1, 0, 0.1]) pen.ball(stuff, x + dx, -0.27, 0.062, 0.062, 0, 0.014);
      pen.box(k.gold, x - 0.17, -0.26, 0.34, 0.14, 0.01, 0.016);
      pen.line(k.brown, 0.012, [x - 0.16, -0.19], [x + 0.16, -0.19]);
    }
    pen.box(k.cream, -HALF / 2, TOP, HALF, 0.055, 0.01, 0.018);
    // Things to cut
    for (let i = 0; i < 4; i++) pen.ball(i % 2 ? k.red : lerpColor(k.red, k.gold, 0.6), 0.1 + i * 0.045, TOP - 0.03, 0.03, 0.03, 0, 0.012);
    pen.ball(luck[1] < 0.5 ? k.green : k.pink, 0.36, TOP - 0.07, 0.075, 0.07, 0, 0.018);
    pen.curve(k.green, 0.02, [[0.36, TOP - 0.13], [0.35, TOP - 0.18], [0.4, TOP - 0.21]]);
  },
  (pen, k, luck) => { // The place where dishes wait
    pen.box(k.paints[Math.floor(luck[2] * k.paints.length)], -HALF / 2, TOP + 0.05, HALF, -TOP - 0.05, 0.01, 0.02);
    for (let i = 0; i < 4; i++) pen.box(lerpColor(k.cream, k.gold, 0.2), -0.42 + i * 0.215, TOP + 0.13, 0.19, 0.27, [0.09, 0.09, 0.01, 0.01], 0.014);
    pen.box(k.cream, -HALF / 2 - 0.005, TOP, HALF + 0.01, 0.055, 0.008, 0.018);
    // A cover and a bell
    pen.ball(k.cream, 0.02, TOP - 0.012, 0.19, 0.022, 0, 0.016);
    pen.form(k.steel, (c) => {
      c.arc(0.02, TOP - 0.024, 0.15, Math.PI, 0);
      c.closePath();
    }, 0.018);
    pen.ball(k.gold, 0.02, TOP - 0.19, 0.02, 0.02, 0, 0.012);
    pen.arc(withAlpha(k.cream, 0.9), 0.016, 0.02, TOP - 0.024, 0.105, Math.PI * 1.15, Math.PI * 1.45);
    pen.form(k.gold, (c) => {
      c.arc(0.34, TOP - 0.014, 0.07, Math.PI, 0);
      c.closePath();
    }, 0.016);
    pen.box(k.dark, 0.26, TOP - 0.018, 0.16, 0.02, 0.006, 0.01);
    pen.ball(k.red, 0.34, TOP - 0.092, 0.016, 0.016, 0, 0.01);
  },
];

/** What people do behind each piece of the counter */
const TASKS: readonly (readonly Task[])[] = [
  ['stir', 'flip', 'shout'],
  ['point', 'shout', 'dread'],
  ['wash', 'wash', 'throw'],
  ['chop', 'throw', 'point'],
  ['shout', 'point', 'throw'],
];

function drawCat(pen: Pen, k: Kitchen) {
  // Runs off with a fish
  const fur = k.dark;
  pen.curve(k.line, 0.05, [[-0.2, -0.2], [-0.34, -0.3], [-0.32, -0.46]]);
  pen.curve(fur, 0.034, [[-0.2, -0.2], [-0.34, -0.3], [-0.32, -0.46]]);
  for (const [x, dx] of [[-0.15, -0.1], [-0.1, 0.04], [0.1, -0.05], [0.14, 0.1]]) pen.limb(fur, [[x, -0.12], [x + dx, 0]], [0.034, 0.022], 0.018);
  pen.ball(fur, 0, -0.18, 0.2, 0.09, -0.06, 0.02);
  for (const x of [0.17, 0.28]) pen.poly(fur, [[x - 0.035, -0.33], [x + 0.01, -0.42], [x + 0.04, -0.31]], 0.018);
  pen.ball(fur, 0.23, -0.28, 0.095, 0.08, 0, 0.02);
  pen.disc(k.gold, 0.25, -0.3, 0.016);
  pen.form(k.blue, (c) => {
    c.ellipse(0.34, -0.22, 0.045, 0.12, 0.2, 0, TAU);
    c.moveTo(0.36, -0.1);
    c.lineTo(0.27, -0.05);
    c.lineTo(0.37, -0.04);
    c.closePath();
  }, 0.016);
}

// scheme-mode: semantic — bg tints the tiles, foregrounds for balloons, food and aprons
export const kitchenOrderBalloons: PatternGenerator = {
  name: 'kitchen-order-balloons',
  displayName: 'Kitchen Order Balloons',
  description:
    'A kitchen at the busiest hour, where all orders fly through the hot air as drawn balloons: a soup with a star in it, three eggs with a hat, a fish with a bow, a birthday, and no onions, while cooks stir and waiters run.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const balloonSize = getParam(options, paramDefs, 'balloonSize');
    const orders = getParam(options, paramDefs, 'orders');
    const rush = getParam(options, paramDefs, 'rush');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.32, 88);
    const [slideX, slideY, firstOrder, orderStep, firstCounter, firstWall] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [HALF * 2, 2.24];
    const paints = single ? [look.brights[1], look.brights[0], look.brights[2]] : look.brights.map((color) => vivid(look, color));
    const tone = (level: number) => toned(look, look.brights[0], level);
    const wash = (hue: number, level: number, plain: number) => (single ? tone(plain) : near(look, hue, level));
    const k: Kitchen = {
      look,
      line: lerpColor(ink, night ? bg : pale, night ? 0.2 : 0.04),
      cream: lerpColor(pale, wash(46, 0.7, 0.8), 0.1),
      gold: wash(44, 0.7, 0.72),
      red: wash(6, 0.5, 0.36),
      green: wash(140, 0.52, 0.56),
      blue: wash(210, 0.54, 0.6),
      pink: single ? tone(0.74) : near(look, 345, 0.68),
      brown: wash(26, 0.42, 0.44),
      steel: lerpColor(ink, pale, 0.76),
      steelDark: lerpColor(ink, pale, 0.52),
      dark: lerpColor(ink, pale, 0.2),
      paints,
    };
    const papers = single
      ? [k.cream, lerpColor(tone(0.7), pale, 0.4), k.cream]
      : [k.cream, lerpColor(k.gold, pale, 0.45), k.cream, lerpColor(k.blue, pale, 0.68), k.cream, lerpColor(k.pink, pale, 0.5)];
    const stride = [1, 3, 5, 7, 9, 11, 13, 15][Math.floor(orderStep * 8)];
    const orderOf = (n: number) => wrap(n * stride + Math.floor(firstOrder * ORDERS.length), ORDERS.length);

    const offY = (slideY - 0.5) * down * 0.5 + 0.86;
    const speeches: { speech: Speech; paper: string }[] = [];

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY + down) / down); row++) {
      const y = offY + row * down;
      const offX = (slideX + row * 0.37) * across;
      const [from, to] = [Math.floor((-halfX - offX - 1.4) / across), Math.ceil((halfX - offX + 1.4) / across)];
      const wall = paints[wrap(row + Math.floor(firstWall * paints.length), paints.length)];
      const tile = night ? lerpColor(bg, single ? tone(0.3) : toned(look, wall, 0.32), 0.6) : lerpColor(lerpColor(bg, pale, 0.3), single ? tone(0.6) : toned(look, wall, 0.62), 0.62);
      const left = -halfX - 0.1;
      const wide = halfX * 2 + 0.2;
      pen.flat(tile, left, y - down + 0.2, wide, down);
      // Tiles with a pale joint and a frieze
      pen.stroke(lerpColor(tile, night ? pale : k.cream, night ? 0.1 : 0.4), 0.014, (c) => {
        for (let i = 0; i < 6; i++) {
          c.moveTo(left, y - 0.5 - i * 0.24);
          c.lineTo(left + wide, y - 0.5 - i * 0.24);
        }
        for (let i = Math.floor((left - offX) / 0.24); i < (left + wide - offX) / 0.24; i++) {
          c.moveTo(offX + i * 0.2375, y - 0.4);
          c.lineTo(offX + i * 0.2375, y - 1.7);
        }
      });
      // The rail with slips of paper and ladles
      const railY = y - 1.88;
      pen.flat(lerpColor(tile, k.line, 0.32), left, y - down + 0.18, wide, 0.12);
      pen.flat(k.line, left, railY - 0.022, wide, 0.044);
      pen.flat(k.steel, left, railY - 0.012, wide, 0.024);
      for (let col = from; col <= to; col++) {
        const luck = rolls(placeAt(row, col, 1), 12);
        for (let i = 0; i < 6; i++) {
          const x = offX + (col - 0.42 + i / 6) * across;
          if (i % 3 === 2) {
            // A ladle or a pan on its hook
            pen.line(k.line, 0.05, [x, railY], [x, railY + 0.26]);
            pen.line(k.steel, 0.028, [x, railY], [x, railY + 0.26]);
            if (luck[i] < 0.5) pen.ball(k.steel, x, railY + 0.31, 0.085, 0.07, 0, 0.018);
            else pen.ball(k.dark, x, railY + 0.4, 0.16, 0.16, 0, 0.02);
          } else if (luck[i] < 0.35 + rush * 0.65) pen.at(x, railY, 1, (p) => {
            p.box(i % 2 ? k.cream : lerpColor(k.gold, pale, 0.5), -0.085, 0.0, 0.17, 0.24, 0.008, 0.014);
            const [a, b] = [k.red, k.green];
            if (luck[i + 6] < 0.33) p.disc(a, 0, 0.1, 0.04);
            else if (luck[i + 6] < 0.66) p.poly(b, [[-0.045, 0.14], [0.045, 0.14], [0, 0.06]], 0);
            else p.disc(k.blue, 0, 0.1, 0.055, 0.026);
            p.line(withAlpha(k.line, 0.5), 0.01, [-0.04, 0.19], [0.04, 0.19]);
          }, (luck[i + 6] - 0.5) * 0.3);
        }
      }
      // The floor
      pen.flat(lerpColor(k.line, k.steel, 0.3), left, y - 0.03, wide, 0.26);
      for (let i = Math.floor((left - offX) / 0.2); i < (left + wide - offX) / 0.2; i++) for (const r of [0, 1]) if (wrap(i + r, 2)) pen.flat(lerpColor(k.cream, k.line, 0.06), offX + i * 0.19, y + 0.0 + r * 0.115, 0.19, 0.115);

      for (let col = from; col <= to; col++) {
        const x = offX + col * across;
        const luck = rolls(placeAt(row, col, 2), 24);
        const mouths: Dot[] = [];
        const busy: boolean[] = [];
        for (const side of [0, 1]) {
          const cx = x + (side - 0.5) * HALF;
          const kind = wrap(col * 2 + side + row * 3 + Math.floor(firstCounter * COUNTERS.length), COUNTERS.length);
          const task = pick(TASKS[kind], luck[side]);
          const own = guestAt(row, col, side);
          const wear = wearOf(look, own, tile, paints);
          const [hatRoll, nerve] = rolls(own, 2);
          wear.hat = hatRoll < 0.5 ? 'baker' : hatRoll < 0.68 ? 'scarf' : hatRoll < 0.84 ? 'cap' : 'none';
          if (wear.hat === 'baker') wear.hatColor = k.cream;
          if (wear.legs === 'skirt') wear.legs = 'trousers';
          const plan: Pose = POSES[task];
          const px = cx - 0.17;
          // Steam rises behind everybody
          if (kind < 2) for (const [i, dx] of [0.04, 0.34].entries()) {
            const h = 0.5 + rush * 0.7;
            pen.curve(withAlpha(k.cream, 0.34 + rush * 0.2), 0.05 + rush * 0.05, Array.from({ length: 6 }, (_, j) => [cx + dx + Math.sin(j * 1.7 + i) * 0.06, y + TOP - 0.24 - (j / 5) * h] as const));
          }
          pen.at(px, y, 1, (p) => drawPerson(p, wear, { ...plan, mood: plan.mood ?? (nerve < rush * 0.5 ? 'puff' : 'smile') }, {
            chest: (c) => {
              const cloth = distinct(wear.top, [k.cream, k.gold, k.red], 80);
              c.form(cloth, (t) => {
                t.moveTo(-0.045, 0.08);
                t.lineTo(0.05, 0.08);
                t.lineTo(0.082, 0.24);
                t.lineTo(0.088, 0.5);
                t.lineTo(-0.076, 0.5);
                t.lineTo(-0.07, 0.24);
                t.closePath();
              }, 0.016);
            },
            held: [null, task === 'stir' ? (h) => spoon(h, k) : task === 'flip' ? (h) => pan(h, k) : task === 'chop' ? (h) => {
              h.box(k.brown, -0.02, -0.03, 0.08, 0.04, 0.01, 0.014);
              h.poly(k.steel, [[0.06, -0.035], [0.24, -0.03], [0.2, 0.05], [0.06, 0.05]], 0.014);
            } : task === 'wash' ? (h) => h.ball(k.cream, 0.05, -0.05, 0.12, 0.05, -0.9, 0.018) : null],
          }), 0, false, 0.024);
          pen.at(cx, y, 1, (p) => COUNTERS[kind](p, k, luck.slice(8 + side * 4, 12 + side * 4), rush));
          mouths.push([px + 0.03, y - 0.98]);
          busy.push(task === 'throw');
          // Somebody who throws has a balloon of their own above the head
          if (task === 'throw') speeches.push({
            speech: { x: px, y: y - 1.1 - 0.2 * balloonSize, size: 0.2 * balloonSize, shape: 1, order: orderOf(row * 7 + col * 4 + side + 9), crossed: false, paint: 0, turn: 0, mouth: null },
            paper: papers[wrap(row + col + side, papers.length)],
          });
        }

        // Two loud orders above every piece of the counter, and a small one between them
        const swap = luck[2] < 0.5 ? 0 : 1;
        const spots: readonly (readonly [number, number, number, number])[] = swap
          ? [[0.36, -1.6, 0.42, 1], [-0.52, -1.42, 0.31, 0], [-0.18, -1.98, 0.2, -1]]
          : [[-0.42, -1.6, 0.42, 0], [0.5, -1.4, 0.31, 1], [0.08, -1.98, 0.2, -1]];
        spots.forEach(([dx, dy, size, speaker], i) => {
          const n = row * 11 + col * 3 + i;
          const order = orderOf(n);
          const shown = luck[3 + i] * 0.98 < orders || i === 0;
          if (!shown || (speaker >= 0 && busy[speaker])) return;
          const bx = x + dx + (luck[16 + i] - 0.5) * 0.14;
          // The tail ends beside the head, never on the face
          const mouth = speaker < 0 ? null : ([mouths[speaker][0] + (bx > mouths[speaker][0] ? 0.18 : -0.17), mouths[speaker][1]] as const);
          speeches.push({
            speech: {
              x: bx,
              y: y + dy + (luck[19 + i] - 0.5) * 0.12,
              size: size * balloonSize,
              shape: Math.floor(luck[6 + i] * SHAPES.length),
              order,
              crossed: CROSSED[order] === 1 || (CROSSED[order] === 2 && luck[22] < 0.5),
              paint: 0,
              turn: (luck[21] - 0.5) * 0.24,
              mouth,
            },
            paper: papers[wrap(n + Math.floor(luck[23] * 2), papers.length)],
          });
        });
      }

      // People who run in front of the counter
      for (let col = from; col <= to; col++) {
        const luck = rolls(placeAt(row, col, 3), 4);
        const own = guestAt(row, col, 7);
        const wear = wearOf(look, own, k.steel, paints);
        if (luck[0] > 0.12 + rush * 0.88) continue;
        const x = offX + (col + 0.5) * across + (luck[1] - 0.5) * 0.3;
        if (luck[2] < 0.2) {
          pen.at(x, y + 0.16, 1.05, (p) => drawCat(p, k), 0, luck[3] < 0.5);
          continue;
        }
        const carry = luck[2] < 0.6;
        pen.at(x, y + 0.17, 0.94, (p) => drawPerson(p, wear, POSES[carry ? 'run' : 'tray'], {
          chest: (c) => c.form(k.cream, (t) => {
            t.moveTo(-0.07, 0.34);
            t.lineTo(0.09, 0.34);
            t.lineTo(0.14, 0.62);
            t.lineTo(-0.06, 0.62);
            t.closePath();
          }, 0.016),
          held: [null, carry ? (h) => h.at(0.08, 0.05, 1, (q) => plates(q, k, 9, 0.02)) : (h) => {
            h.ball(k.steel, 0.02, -0.03, 0.22, 0.028, 0, 0.018);
            pot(h, k, -0.08, -0.05, 0.1, 0.09, k.red);
            h.ball(k.gold, 0.1, -0.1, 0.055, 0.055, 0, 0.016);
            h.box(k.green, 0.0, -0.2, 0.05, 0.15, 0.01, 0.014);
          }],
        }), 0, luck[3] < 0.5, 0.024);
      }
    }
    // The small ones first
    speeches.sort((a, b) => a.speech.y - b.speech.y);
    for (const { speech, paper } of speeches) balloon(pen, k, speech, paper);
    ctx.restore();
  },
};
