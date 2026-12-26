import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hatSize', label: 'Hat Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'making', label: 'Making', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'customers', label: 'Customers', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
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

// ── Hats ─────────

interface Felt {
  color: string;
  band: string;
  trim: string;
}

/** Felt is hair pressed flat: short threads in every direction, darker below */
function felted(pen: Pen, color: string, trace: (c: Ctx) => void, rim?: number) {
  const { look, pixel } = pen;
  pen.form(color, trace, rim);
  pen.clip(trace, () => {
    pen.disc(withAlpha(look.pale, 0.16), -0.26, -0.62, 0.34, 0.5, 0.3);
    pen.form(withAlpha(look.ink, 0.17), (c) => {
      c.moveTo(0.95, -1.5);
      c.quadraticCurveTo(0.3, -0.7, 0.42, 0.2);
      c.lineTo(1.2, 0.3);
      c.closePath();
    }, 0);
    if (pixel > 55) for (const [tone, k] of [[withAlpha(look.pale, 0.34), 0], [withAlpha(look.ink, 0.26), 1]] as const) pen.stroke(tone, 0.011, (c) => {
      for (let i = k; i < 110; i += 2) {
        const [x, y] = [-0.85 + ((i * 0.6181) % 1) * 1.7, -1.3 + ((i * 0.7549) % 1) * 1.4];
        const a = i * 2.4;
        c.moveTo(x, y);
        c.quadraticCurveTo(x + Math.cos(a) * 0.025, y + Math.sin(a) * 0.025 + 0.012, x + Math.cos(a) * 0.05, y + Math.sin(a) * 0.05);
      }
    });
  });
}

function stitches(pen: Pen, color: string, ...points: Dot[]) {
  pen.ctx.setLineDash([0.045, 0.035]);
  pen.curve(color, 0.018, points);
  pen.ctx.setLineDash([]);
}

function feather(pen: Pen, color: string, x: number, y: number, turn: number, size = 1) {
  pen.at(x, y, size, (p) => {
    p.blob(color, [[0, 0], [-0.09, -0.2], [-0.05, -0.5], [0.06, -0.62], [0.1, -0.36], [0.06, -0.1]]);
    p.curve(deep(p.look, color, 0.5), 0.016, [[0, 0.04], [0.01, -0.26], [0.05, -0.54]]);
    for (const k of [0.16, 0.3, 0.42]) p.line(deep(p.look, color, 0.5), 0.012, [0.01, -k + 0.04], [-0.05, -k - 0.05]);
  }, turn);
}

/** The brim is an ellipse; the front half lies before the crown */
const brim = (rx: number, ry: number, y = -0.1, tilt = 0) => (c: Ctx) => c.ellipse(0, y, rx, ry, tilt, 0, TAU);

/** They stand on y = 0, reach to x = ±0.75 and to y = -1.1 */
const HATS: readonly ((pen: Pen, felt: Felt) => void)[] = [
  // Bowler
  (pen, { color, band }) => {
    felted(pen, color, brim(0.72, 0.13));
    felted(pen, color, (c) => {
      c.moveTo(-0.47, -0.14);
      c.bezierCurveTo(-0.56, -0.98, 0.56, -0.98, 0.47, -0.14);
      c.quadraticCurveTo(0, -0.02, -0.47, -0.14);
    });
    pen.form(band, (c) => {
      c.moveTo(-0.475, -0.18);
      c.quadraticCurveTo(0, -0.05, 0.475, -0.18);
      c.lineTo(0.5, -0.33);
      c.quadraticCurveTo(0, -0.2, -0.5, -0.33);
      c.closePath();
    });
  },
  // Top hat
  (pen, { color, band, trim }) => {
    felted(pen, color, brim(0.68, 0.13));
    felted(pen, color, (c) => {
      c.moveTo(-0.4, -0.14);
      c.quadraticCurveTo(-0.38, -0.6, -0.5, -1.02);
      c.quadraticCurveTo(0, -1.14, 0.5, -1.02);
      c.quadraticCurveTo(0.38, -0.6, 0.4, -0.14);
      c.quadraticCurveTo(0, -0.02, -0.4, -0.14);
    });
    pen.ball(deep(pen.look, color, 0.24), 0, -1.02, 0.49, 0.08);
    pen.form(band, (c) => {
      c.moveTo(-0.4, -0.17);
      c.quadraticCurveTo(0, -0.05, 0.4, -0.17);
      c.lineTo(0.41, -0.4);
      c.quadraticCurveTo(0, -0.28, -0.41, -0.4);
      c.closePath();
    });
    pen.ball(trim, 0.2, -0.24, 0.06);
  },
  // Creased crown with a turned brim
  (pen, { color, band, trim }) => {
    felted(pen, color, (c) => {
      c.moveTo(-0.78, -0.22);
      c.quadraticCurveTo(-0.3, 0.1, 0.3, 0.02);
      c.quadraticCurveTo(0.7, -0.02, 0.78, -0.16);
      c.quadraticCurveTo(0.2, -0.32, -0.78, -0.22);
    });
    felted(pen, color, (c) => {
      c.moveTo(-0.44, -0.16);
      c.bezierCurveTo(-0.5, -0.5, -0.42, -0.86, -0.26, -0.86);
      c.quadraticCurveTo(-0.06, -0.72, 0.1, -0.84);
      c.bezierCurveTo(0.38, -0.9, 0.44, -0.5, 0.44, -0.13);
      c.quadraticCurveTo(0, -0.03, -0.44, -0.16);
    });
    pen.form(band, (c) => {
      c.moveTo(-0.44, -0.18);
      c.quadraticCurveTo(0, -0.05, 0.44, -0.15);
      c.lineTo(0.44, -0.31);
      c.quadraticCurveTo(0, -0.21, -0.46, -0.34);
      c.closePath();
    });
    feather(pen, trim, -0.34, -0.22, -0.5, 0.75);
  },
  // Bell shaped, with a flower of felt
  (pen, { color, band, trim }) => {
    felted(pen, color, (c) => {
      c.moveTo(-0.56, -0.04);
      c.bezierCurveTo(-0.36, -0.3, -0.52, -0.92, 0, -0.94);
      c.bezierCurveTo(0.52, -0.92, 0.36, -0.3, 0.56, -0.04);
      c.quadraticCurveTo(0, 0.1, -0.56, -0.04);
    });
    stitches(pen, pen.look.pale, [-0.5, -0.07], [0, 0.02], [0.5, -0.07]);
    pen.form(band, (c) => {
      c.moveTo(-0.42, -0.24);
      c.quadraticCurveTo(0, -0.12, 0.42, -0.24);
      c.lineTo(0.42, -0.36);
      c.quadraticCurveTo(0, -0.24, -0.42, -0.36);
      c.closePath();
    });
    for (let i = 0; i < 6; i++) pen.ball(trim, ...polar(0.1, (i * TAU) / 6, 0.26, -0.32), 0.075);
    pen.ball(band, 0.26, -0.32, 0.06);
  },
  // A wide soft brim that falls in waves
  (pen, { color, band }) => {
    felted(pen, color, (c) => {
      c.moveTo(-0.92, -0.12);
      c.bezierCurveTo(-0.7, 0.14, -0.46, -0.08, -0.2, 0.02);
      c.bezierCurveTo(0.06, 0.12, 0.3, -0.06, 0.5, 0.02);
      c.bezierCurveTo(0.74, 0.1, 0.86, 0, 0.92, -0.16);
      c.bezierCurveTo(0.6, -0.42, -0.6, -0.42, -0.92, -0.12);
    });
    felted(pen, color, (c) => {
      c.moveTo(-0.38, -0.2);
      c.bezierCurveTo(-0.44, -0.78, 0.44, -0.78, 0.38, -0.2);
      c.quadraticCurveTo(0, -0.08, -0.38, -0.2);
    });
    pen.form(band, (c) => {
      c.moveTo(-0.38, -0.22);
      c.quadraticCurveTo(0, -0.1, 0.38, -0.22);
      c.lineTo(0.4, -0.36);
      c.quadraticCurveTo(0, -0.24, -0.4, -0.36);
      c.closePath();
    });
    for (const x of [0.38, 0.5]) pen.poly(band, [[0.32, -0.28], [x + 0.04, -0.02], [x + 0.14, -0.08]]);
  },
  // Pointed, and tired at the tip
  (pen, { color, band, trim }) => {
    felted(pen, color, brim(0.76, 0.14));
    felted(pen, color, (c) => {
      c.moveTo(-0.42, -0.14);
      c.quadraticCurveTo(-0.2, -0.7, -0.04, -1.08);
      c.quadraticCurveTo(0.16, -1.24, 0.44, -0.98);
      c.quadraticCurveTo(0.2, -0.98, 0.2, -0.82);
      c.quadraticCurveTo(0.3, -0.5, 0.42, -0.14);
      c.quadraticCurveTo(0, -0.02, -0.42, -0.14);
    });
    pen.form(band, (c) => {
      c.moveTo(-0.42, -0.17);
      c.quadraticCurveTo(0, -0.05, 0.42, -0.17);
      c.lineTo(0.36, -0.34);
      c.quadraticCurveTo(0, -0.24, -0.35, -0.34);
      c.closePath();
    });
    pen.box(trim, -0.1, -0.3, 0.2, 0.19, 0.02);
    pen.flat(band, -0.05, -0.25, 0.1, 0.09);
    for (const [x, y] of [[-0.1, -0.5], [0.12, -0.6], [0, -0.78]]) pen.disc(trim, x, y, 0.04);
  },
  // For the mountains, with a cord and a tuft
  (pen, { color, band, trim }) => {
    felted(pen, color, (c) => {
      c.moveTo(-0.66, -0.2);
      c.quadraticCurveTo(-0.3, 0.08, 0.4, 0);
      c.quadraticCurveTo(0.7, -0.02, 0.82, 0.02);
      c.quadraticCurveTo(0.5, -0.24, -0.66, -0.2);
    });
    felted(pen, color, (c) => {
      c.moveTo(-0.44, -0.14);
      c.quadraticCurveTo(-0.36, -0.62, -0.12, -0.92);
      c.quadraticCurveTo(0.08, -0.84, 0.26, -0.86);
      c.quadraticCurveTo(0.4, -0.5, 0.46, -0.1);
      c.quadraticCurveTo(0, -0.02, -0.44, -0.14);
    });
    for (const y of [-0.19, -0.26]) pen.curve(band, 0.045, [[-0.42, y], [0, y + 0.1], [0.44, y + 0.03]]);
    feather(pen, trim, -0.3, -0.16, -0.32, 1.1);
  },
  // Flat and round, with a stalk
  (pen, { color, band }) => {
    felted(pen, color, (c) => {
      c.moveTo(-0.34, 0);
      c.bezierCurveTo(-0.96, -0.1, -0.8, -0.56, -0.1, -0.6);
      c.bezierCurveTo(0.6, -0.64, 0.98, -0.2, 0.42, -0.02);
      c.quadraticCurveTo(0, 0.06, -0.34, 0);
    });
    pen.limb(color, [[-0.06, -0.58], [0, -0.72]], [0.035, 0.025]);
    pen.curve(band, 0.075, [[-0.36, -0.02], [0, 0.03], [0.42, -0.04]]);
    stitches(pen, pen.look.pale, [-0.62, -0.26], [-0.1, -0.16], [0.6, -0.26]);
  },
  // Low, with a flat top and a button
  (pen, { color, band, trim }) => {
    felted(pen, color, brim(0.66, 0.12));
    felted(pen, color, (c) => {
      c.moveTo(-0.44, -0.14);
      c.lineTo(-0.46, -0.52);
      c.quadraticCurveTo(0, -0.68, 0.46, -0.52);
      c.lineTo(0.44, -0.14);
      c.quadraticCurveTo(0, -0.02, -0.44, -0.14);
    });
    pen.ball(lerpColor(color, pen.look.pale, 0.18), 0, -0.53, 0.42, 0.07);
    pen.form(band, (c) => {
      c.moveTo(-0.44, -0.17);
      c.quadraticCurveTo(0, -0.05, 0.44, -0.17);
      c.lineTo(0.45, -0.3);
      c.quadraticCurveTo(0, -0.18, -0.45, -0.3);
      c.closePath();
    });
    for (const x of [-0.12, 0.02, 0.16]) pen.ball(trim, x, -0.17, 0.045);
  },
  // Three corners
  (pen, { color, band, trim }) => {
    felted(pen, color, (c) => {
      c.moveTo(-0.36, -0.2);
      c.bezierCurveTo(-0.4, -0.84, 0.4, -0.84, 0.36, -0.2);
      c.closePath();
    });
    felted(pen, color, (c) => {
      c.moveTo(-0.84, -0.36);
      c.quadraticCurveTo(-0.3, -0.26, 0, -0.5);
      c.quadraticCurveTo(0.3, -0.26, 0.84, -0.36);
      c.quadraticCurveTo(0.5, 0.04, 0, 0.02);
      c.quadraticCurveTo(-0.5, 0.04, -0.84, -0.36);
    });
    pen.curve(band, 0.045, [[-0.8, -0.34], [-0.4, -0.29], [-0.14, -0.36], [0, -0.46], [0.14, -0.36], [0.4, -0.29], [0.8, -0.34]]);
    for (let i = 0; i < 5; i++) pen.disc(trim, ...polar(0.055, (i * TAU) / 5, 0.32, -0.16), 0.045);
    pen.disc(band, 0.32, -0.16, 0.04);
  },
  // For winter, with flaps and laces
  (pen, { color, band, trim }) => {
    for (const side of [-1, 1]) {
      felted(pen, color, (c) => {
        c.moveTo(side * 0.3, -0.34);
        c.lineTo(side * 0.58, -0.36);
        c.quadraticCurveTo(side * 0.7, 0.02, side * 0.46, 0.02);
        c.quadraticCurveTo(side * 0.32, -0.04, side * 0.3, -0.34);
      });
      pen.curve(band, 0.03, [[side * 0.5, 0], [side * 0.6, -0.06], [side * 0.74, 0]]);
    }
    felted(pen, color, (c) => {
      c.moveTo(-0.56, -0.28);
      c.bezierCurveTo(-0.6, -1.02, 0.6, -1.02, 0.56, -0.28);
      c.quadraticCurveTo(0, -0.14, -0.56, -0.28);
    });
    pen.limb(band, [[-0.54, -0.32], [0, -0.23], [0.54, -0.32]], [0.085, 0.085, 0.085]);
    pen.ball(trim, 0, -0.86, 0.12);
    stitches(pen, pen.look.pale, [0, -0.72], [0.01, -0.36]);
  },
  // Two tongues with bells
  (pen, { color, band, trim }) => {
    felted(pen, color, (c) => {
      c.moveTo(0.44, -0.12);
      c.bezierCurveTo(0.44, -0.5, 0.5, -0.8, 0.8, -0.44);
      c.bezierCurveTo(0.76, -1.04, 0.2, -1.1, 0, -0.68);
      c.lineTo(0, -0.1);
      c.closePath();
    });
    felted(pen, band, (c) => {
      c.moveTo(-0.44, -0.12);
      c.bezierCurveTo(-0.44, -0.5, -0.5, -0.8, -0.8, -0.44);
      c.bezierCurveTo(-0.76, -1.04, -0.2, -1.1, 0, -0.68);
      c.lineTo(0, -0.1);
      c.closePath();
    });
    for (const side of [-1, 1]) pen.ball(trim, side * 0.8, -0.38, 0.075);
    pen.form(trim, (c) => {
      c.moveTo(-0.48, -0.2);
      for (let i = 0; i < 6; i++) c.lineTo(-0.4 + i * 0.16, i % 2 ? -0.2 : 0.02);
      c.lineTo(0.48, -0.2);
      c.quadraticCurveTo(0, -0.12, -0.48, -0.2);
    });
  },
  // For riding, with the brim rolled up
  (pen, { color, band, trim }) => {
    felted(pen, color, (c) => {
      c.moveTo(-0.44, -0.14);
      c.bezierCurveTo(-0.44, -0.5, -0.4, -0.84, -0.24, -0.86);
      c.quadraticCurveTo(0, -0.7, 0.24, -0.86);
      c.bezierCurveTo(0.4, -0.84, 0.44, -0.5, 0.44, -0.14);
      c.closePath();
    });
    pen.form(band, (c) => {
      c.rect(-0.44, -0.34, 0.88, 0.16);
    });
    for (const x of [-0.3, -0.1, 0.1, 0.3]) pen.facet(trim, [x - 0.06, -0.26], [x, -0.32], [x + 0.06, -0.26], [x, -0.2]);
    felted(pen, color, (c) => {
      c.moveTo(-0.9, -0.44);
      c.bezierCurveTo(-0.84, 0.02, -0.4, 0.06, 0, 0.04);
      c.bezierCurveTo(0.4, 0.06, 0.84, 0.02, 0.9, -0.44);
      c.bezierCurveTo(0.66, -0.16, 0.34, -0.2, 0, -0.18);
      c.bezierCurveTo(-0.34, -0.2, -0.66, -0.16, -0.9, -0.44);
    });
  },
  // A mushroom
  (pen, { color, band, trim }) => {
    felted(pen, band, (c) => c.roundRect(-0.34, -0.36, 0.68, 0.38, 0.06));
    felted(pen, color, (c) => {
      c.moveTo(-0.76, -0.24);
      c.bezierCurveTo(-0.66, -1.06, 0.66, -1.06, 0.76, -0.24);
      c.quadraticCurveTo(0, -0.44, -0.76, -0.24);
    });
    for (const [x, y, r] of [[-0.36, -0.54, 0.09], [0.02, -0.74, 0.1], [0.36, -0.5, 0.08], [0, -0.48, 0.06]]) pen.disc(trim, x, y, r);
    stitches(pen, pen.look.pale, [-0.26, -0.1], [0, -0.05], [0.26, -0.1]);
  },
  // Small, round and proud of its pompom
  (pen, { color, band, trim }) => {
    felted(pen, color, (c) => {
      c.moveTo(-0.44, -0.02);
      c.lineTo(-0.4, -0.5);
      c.quadraticCurveTo(0, -0.62, 0.4, -0.5);
      c.lineTo(0.44, -0.02);
      c.quadraticCurveTo(0, 0.1, -0.44, -0.02);
    });
    pen.ball(lerpColor(color, pen.look.pale, 0.2), 0, -0.5, 0.4, 0.07);
    for (let i = 0; i < 5; i++) pen.facet(i % 2 ? trim : band, [-0.36 + i * 0.18, -0.02], [-0.27 + i * 0.18, -0.4], [-0.18 + i * 0.18, -0.02]);
    pen.ball(trim, 0, -0.62, 0.11);
  },
];

// ── Workshop ─────────

const standing = (hands: readonly [Dot, Dot], face: -1 | 0 | 1 = 1, mood: Mood = 'smile'): Pose => ({ hip: [0, -0.46], neck: [0, -0.77], hands, feet: [[-0.1, -0.03], [0.1, -0.03]], face, mood, arms: face ? undefined : [-1, 1] });

function steam(pen: Pen, x: number, y: number, size: number) {
  const { look } = pen;
  const cloud = withAlpha(look.pale, 0.78);
  for (const [dx, dy, r] of [[0, 0, 0.1], [0.14, -0.08, 0.13], [0.02, -0.2, 0.14], [0.2, -0.28, 0.12], [0.1, -0.42, 0.1]]) pen.disc(cloud, x + dx * size, y + dy * size, r * size);
  pen.arc(withAlpha(look.ink, 0.2), 0.018, x + 0.05 * size, y - 0.18 * size, 0.08 * size, 0, 4.4);
}

function kettle(pen: Pen, x: number) {
  const { look } = pen;
  const copper = near(look, 20, 0.52);
  pen.at(x, 0, 1, (p) => {
    p.box(lerpColor(look.ink, look.pale, 0.12), -0.2, -0.1, 0.4, 0.1, 0.02);
    for (const k of [-0.1, 0, 0.1]) p.facet(near(look, 34, 0.66), [k - 0.05, -0.1], [k, -0.18], [k + 0.05, -0.1]);
    p.limb(copper, [[0.12, -0.26], [0.26, -0.32], [0.32, -0.46]], [0.06, 0.04, 0.03]);
    p.blob(copper, [[-0.22, -0.16], [-0.23, -0.32], [-0.12, -0.45], [0.12, -0.45], [0.23, -0.32], [0.22, -0.16]]);
    p.arc(lerpColor(look.ink, look.pale, 0.12), 0.035, 0, -0.44, 0.15, Math.PI, TAU);
    p.ball(near(look, 46, 0.76), 0, -0.48, 0.04);
    p.arc(withAlpha(look.pale, 0.6), 0.025, 0, -0.28, 0.15, 3.4, 4.3);
  });
}

/** Head of wood */
function block(pen: Pen) {
  const wood = near(pen.look, 34, 0.6);
  pen.box(deep(pen.look, wood, 0.24), -0.22, -0.08, 0.44, 0.08, 0.02);
  pen.box(wood, -0.08, -0.22, 0.16, 0.16);
  pen.blob(wood, [[-0.3, -0.2], [-0.34, -0.42], [0, -0.56], [0.34, -0.42], [0.3, -0.2]]);
  for (const y of [-0.28, -0.36]) pen.curve(deep(pen.look, wood, 0.3), 0.012, [[-0.28, y], [0, y - 0.05], [0.28, y]]);
}

interface Shop {
  look: Look;
  dress: (change?: Partial<Wear>) => Wear;
  /** The next hat, on y = 0 */
  hat: (pen: Pen, x: number, y: number, size: number, turn?: number) => void;
  felt: () => Felt;
  hatSize: number;
}

/** Room from -1.1 to 1.1. The first eight are the makers' work. */
const SCENES: readonly ((pen: Pen, shop: Shop) => void)[] = [
  // Steam makes it soft
  (pen, { dress, hat }) => {
    block(pen);
    hat(pen, 0, -0.34, 0.95);
    kettle(pen, -0.74);
    steam(pen, -0.42, -0.56, 1.1);
    pen.at(0.86, 0, 1.12, (p) => drawPerson(p, dress(), standing([[-0.26, -0.56], [-0.3, -0.72]], -1, 'puff')));
  },
  // The brush on the ladder
  (pen, { look, dress, hat }) => {
    hat(pen, -0.22, 0, 1.25);
    const wood = near(look, 34, 0.52);
    for (const x of [0.5, 0.78]) pen.line(wood, 0.04, [x, 0], [x - 0.08, -0.72]);
    for (let i = 1; i < 6; i++) pen.line(wood, 0.035, [0.5 - i * 0.012, -i * 0.12], [0.78 - i * 0.012, -i * 0.12]);
    pen.at(0.6, -0.48, 0.9, (p) => drawPerson(p, dress(), { ...standing([[-0.24, -0.62], [-0.36, -0.7]], -1), feet: [[-0.06, 0.02], [0.08, -0.1]] }, { held: [null, (q) => {
      q.box(near(look, 24, 0.4), -0.17, -0.12, 0.09, 0.3, 0.03);
      for (let i = 0; i < 6; i++) q.line(look.pale, 0.02, [-0.17, -0.09 + i * 0.048], [-0.24, -0.09 + i * 0.048]);
      q.line(near(look, 24, 0.4), 0.04, [0, 0.02], [-0.1, 0.02]);
    }] }));
  },
  // Pulled into shape
  (pen, { dress, hat }) => {
    hat(pen, 0, -0.02, 1.02);
    for (const side of [-1, 1]) pen.at(side * 0.9, 0, 1.02, (p) => drawPerson(p, dress(side > 0 ? { build: 1.4 } : {}), { hip: [-0.06, -0.43], neck: [-0.2, -0.7], hands: [[0.12, -0.24], [0.16, -0.2]], feet: [[0.16, -0.03], [0.04, -0.03]], face: 1, mood: 'puff' }), 0, side > 0);
  },
  // This one rises and looks for a head
  (pen, { look, dress, hat }) => {
    for (const x of [-0.34, 0, 0.32]) pen.curve(withAlpha(look.pale, 0.75), 0.035, [[x - 0.2, -0.36], [x - 0.14, -0.46], [x - 0.24, -0.56], [x - 0.18, -0.68]]);
    hat(pen, -0.2, -0.72, 0.76, -0.2);
    pen.at(-0.2, 0, 0.92, (p) => drawPerson(p, dress({ hat: 'none' }), { ...standing([[-0.22, -0.98], [0.26, -0.96]], 0, 'open') }), 0);
    kettle(pen, 0.74);
  },
  // The needle is as long as the maker
  (pen, { look, dress, hat }) => {
    hat(pen, 0.26, 0, 1.2);
    pen.at(-0.66, 0, 1.12, (p) => drawPerson(p, dress({ style: 2 }), standing([[0.24, -0.5], [0.3, -0.62]]), { held: [null, (q) => {
      q.line(look.pale, 0.03, [-0.2, 0.12], [0.24, -0.13]);
      q.curve(near(look, 6, 0.52), 0.02, [[-0.2, 0.12], [-0.3, 0.26], [-0.12, 0.4], [0.16, 0.36]]);
    }] }));
  },
  // Rolls of felt, and somebody who measures
  (pen, { look, dress, felt }) => {
    const roll = (x: number, y: number) => {
      const { color } = felt();
      pen.box(color, x - 0.2, y - 0.2, 0.86, 0.4, 0.2);
      pen.ball(lerpColor(color, look.pale, 0.24), x, y, 0.2);
      for (const r of [0.14, 0.085]) pen.arc(deep(look, color, 0.4), 0.02, x, y, r, 0, TAU);
      pen.disc(near(look, 34, 0.62), x, y, 0.035);
    };
    roll(-0.78, -0.2);
    roll(0.08, -0.2);
    roll(-0.34, -0.56);
    pen.at(-0.05, -0.76, 0.74, (p) => {
      drawPerson(p, dress({ legs: 'trousers' }), { hip: [0, -0.08], neck: [0, -0.4], hands: [[-0.28, -0.3], [0.3, -0.36]], feet: [[-0.2, 0.2], [0.22, 0.2]], face: 0, mood: 'smile', arms: [-1, 1], legs: [-1, 1] });
      p.curve(near(look, 46, 0.78), 0.05, [[-0.28, -0.3], [0, -0.14], [0.3, -0.36]]);
    });
  },
  // Out of the dye
  (pen, { look, dress, hat, felt }) => {
    const { color } = felt();
    hat(pen, 0.1, -0.7, 0.62, 0.16);
    for (const [x, y] of [[-0.12, -0.6], [0.1, -0.54], [0.3, -0.6]]) pen.ball(color, x, y, 0.025, 0.05);
    pen.box(near(look, 30, 0.46), -0.42, -0.42, 1.04, 0.42, 0.04);
    for (const y of [-0.33, -0.1]) pen.flat(lerpColor(look.ink, look.pale, 0.2), -0.42, y, 1.04, 0.05);
    pen.ball(color, 0.1, -0.42, 0.51, 0.08);
    pen.at(-0.74, 0, 1.1, (p) => drawPerson(p, dress(), standing([[0.3, -0.88], [0.34, -0.92]]), { held: [null, (q) => q.line(near(look, 34, 0.6), 0.03, [-0.06, 0.02], [0.4, -0.06])] }));
  },
  // The mad one is calm. He has tea on the brim
  (pen, { look, dress, hat }) => {
    hat(pen, 0, 0, 1.3);
    pen.at(0.72, -0.12, 0.86, (p) => {
      drawPerson(p, dress({ hat: 'top', style: 4, legs: 'trousers' }), { hip: [0, -0.1], neck: [0.02, -0.42], hands: [[0.2, -0.36], [0.22, -0.38]], feet: [[0.26, 0.06], [0.3, 0.02]], legs: [-1, -1], face: 1, mood: 'shut' }, { held: [null, (q) => {
        q.box(look.pale, -0.04, -0.1, 0.13, 0.1, [0, 0, 0.05, 0.05]);
        q.curve(withAlpha(look.pale, 0.8), 0.014, [[0.02, -0.13], [0.04, -0.18], [0.01, -0.24]]);
      }] });
    });
  },
  // From here on they come to buy. A mirror, and nobody dares to say it
  (pen, { look, dress, hat }) => {
    pen.at(-0.42, 0, 1.16, (p) => drawPerson(p, dress({ style: 1, legs: 'skirt' }), standing([[-0.18, -0.5], [0.28, -0.64]])));
    hat(pen, -0.42, -0.98, 0.62, -0.08);
    const gold = near(look, 44, 0.66);
    pen.line(gold, 0.06, [0.52, 0], [0.52, -0.3]);
    pen.ball(gold, 0.52, -0.66, 0.34, 0.48);
    pen.disc(near(look, 200, 0.78), 0.52, -0.66, 0.27, 0.41);
    pen.facet(withAlpha(look.pale, 0.7), [0.38, -0.5], [0.6, -0.98], [0.68, -0.94], [0.44, -0.4]);
    pen.limb(gold, [[0.3, -0.02], [0.52, -0.08], [0.74, -0.02]], [0.03, 0.04, 0.03]);
  },
  // A rabbit has moved into the unfinished one
  (pen, { look, hat }) => {
    const coat = coatOf(look, 'rabbit', 0.1);
    pen.at(0.02, -0.92, 1.02, (p) => {
      p.disc(deep(look, near(look, 30, 0.3), 0.5), 0, 0.06, 0.44, 0.1);
      p.at(-0.06, -0.1, 0.24, (q) => drawBeast(q, 'rabbit', coat, 0.3), 0, false, 0.08);
    });
    // Upside down it is a house
    hat(pen, 0, -0.88, 1, Math.PI);
    pen.box(near(look, 30, 0.42), -0.12, -0.36, 0.24, 0.34, [0.12, 0.12, 0, 0]);
    pen.disc(near(look, 46, 0.76), 0.06, -0.18, 0.025);
    for (const x of [-0.42, 0.42]) pen.ball(coat.fur, x * 0.5, -0.9, 0.06, 0.05);
    pen.at(0.78, -0.02, 1, (p) => {
      p.line(near(look, 130, 0.42), 0.03, [0, 0], [0, -0.24]);
      for (let i = 0; i < 5; i++) p.disc(near(look, 6, 0.54), ...polar(0.06, (i * TAU) / 5, 0, -0.28), 0.045);
    });
  },
  // Too tall to be without a window
  (pen, { look, dress, felt }) => {
    const { color, band, trim } = felt();
    felted(pen, color, brim(0.72, 0.13));
    felted(pen, color, (c) => {
      c.moveTo(-0.38, -0.14);
      c.lineTo(-0.4, -1.4);
      c.quadraticCurveTo(0, -1.5, 0.4, -1.4);
      c.lineTo(0.38, -0.14);
      c.quadraticCurveTo(0, -0.02, -0.38, -0.14);
    });
    pen.form(band, (c) => {
      c.moveTo(-0.38, -0.17);
      c.quadraticCurveTo(0, -0.05, 0.38, -0.17);
      c.lineTo(0.385, -0.36);
      c.quadraticCurveTo(0, -0.24, -0.385, -0.36);
      c.closePath();
    });
    pen.ball(trim, 0.2, -0.25, 0.06);
    pen.box(near(look, 46, 0.84), -0.22, -1.2, 0.44, 0.46, 0.03);
    pen.clip((c) => c.rect(-0.22, -1.4, 0.44, 0.66), () => pen.at(0, -0.42, 0.72, (p) => drawPerson(p, dress({ hat: 'none' }), standing([[-0.2, -0.6], [0.24, -0.94]], 0, 'laugh'))));
    pen.box(near(look, 34, 0.6), -0.27, -0.76, 0.54, 0.07, 0.02);
    for (const side of [-1, 1]) pen.box(band, side * 0.29 - 0.07, -1.2, 0.14, 0.44, 0.02);
    pen.at(0.78, 0, 0.9, (p) => drawPerson(p, dress({ child: true }), standing([[-0.16, -0.5], [-0.26, -0.98]], -1, 'open')));
  },
  // The giant tries the thimble
  (pen, { look, dress }) => {
    const wear = dress({ hat: 'none', style: 6 });
    pen.at(-0.05, -0.5, 0.5, (p) => {
      drawHead(p, { ...wear, style: 6 }, 0, 'smile');
      const tin = lerpColor(look.pale, near(look, 212, 0.6), 0.4);
      p.poly(tin, [[-0.24, -0.98], [-0.17, -1.44], [0.17, -1.44], [0.24, -0.98]]);
      for (let i = 0; i < 9; i++) p.disc(deep(look, tin, 0.5), -0.12 + (i % 3) * 0.12, -1.34 + Math.floor(i / 3) * 0.1, 0.03);
      p.box(near(look, 6, 0.5), -0.28, -1.02, 0.56, 0.1, 0.04);
    }, 0, false, 0.05);
    // Two fingers hold on to the edge of the shelf
    for (const side of [-1, 1]) for (let k = 0; k < 4; k++) pen.limb(wear.skin, [[-0.05 + side * 0.72 + k * 0.1 - 0.15, -0.1], [-0.05 + side * 0.72 + k * 0.1 - 0.15, 0.05]], [0.05, 0.045]);
    pen.at(0.86, 0, 0.72, (p) => drawPerson(p, dress(), standing([[-0.24, -0.9], [-0.28, -0.98]], -1, 'laugh')));
  },
  // It fits. One sees it at the feet
  (pen, { dress, hat }) => {
    pen.at(-0.36, 0, 1.1, (p) => drawPerson(p, dress({ child: true, legs: 'shorts', hat: 'none' }), standing([[-0.24, -0.3], [0.24, -0.3]], 0)));
    hat(pen, -0.36, -0.42, 1.02, 0.05);
    pen.at(0.72, 0, 1.12, (p) => drawPerson(p, dress({ style: 1 }), standing([[-0.26, -0.72], [-0.1, -0.62]], -1, 'laugh')));
  },
  // For ears like these there is an extra charge
  (pen, { look, dress, hat }) => {
    const coat = coatOf(look, 'dog', 0.1);
    pen.blob(coat.fur, [[-0.5, 0], [-0.52, -0.3], [-0.3, -0.62], [-0.06, -0.62], [0.04, -0.3], [0.06, 0]]);
    for (const x of [-0.34, -0.14]) pen.limb(coat.fur, [[x, -0.3], [x, -0.04]], [0.07, 0.06]);
    pen.limb(coat.fur, [[-0.48, -0.08], [-0.72, -0.12], [-0.76, -0.3]], [0.05, 0.045, 0.025]);
    pen.at(-0.2, -0.76, 0.28, (p) => drawBeast(p, 'dog', coat, 0.6), 0, false, 0.07);
    hat(pen, -0.2, -0.95, 0.5, 0.06);
    pen.at(0.7, 0, 1.12, (p) => {
      drawPerson(p, dress({ style: 6 }), standing([[-0.34, -0.8], [-0.4, -0.66]], -1));
      p.curve(near(look, 46, 0.78), 0.035, [[-0.36, -0.8], [-0.52, -0.7], [-0.5, -0.5], [-0.4, -0.66]]);
    });
  },
  // Three at once are not too many
  (pen, { dress, hat }) => {
    pen.at(-0.05, 0, 1.12, (p) => drawPerson(p, dress({ build: 1.3, hat: 'none' }), standing([[-0.28, -0.96], [0.28, -0.96]], 0, 'laugh')));
    hat(pen, -0.05, -1.02, 0.5, 0.03);
    hat(pen, -0.75, 0, 0.62);
    hat(pen, 0.68, 0, 0.66);
  },
];
const MAKERS = 8;

// scheme-mode: semantic
export const feltHatMakers: PatternGenerator = {
  name: 'felt-hat-makers',
  displayName: 'Felt Hat Makers',
  description: 'Hat makers steam, pull and brush soft felt, and the hats have a will of their own: one rises and looks for a head, a rabbit has moved into an unfinished one, one is so tall that it has a window, and a giant tries on a thimble.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hatSize = getParam(options, paramDefs, 'hatSize');
    const making = getParam(options, paramDefs, 'making');
    const customers = getParam(options, paramDefs, 'customers');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.38, 62);
    const place = forkPlaces(rand);
    const [slideX, slideY, first, firstWall] = rolls(place(0), 4);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const makers = shuffled(Array.from({ length: MAKERS }, (_, i) => i), place(1));
    const buyers = shuffled(Array.from({ length: SCENES.length - MAKERS }, (_, i) => i + MAKERS), place(2));
    const forms = shuffled(HATS.map((_, i) => i), place(3));
    const walls = shuffled([[196, 0.72], [40, 0.8], [340, 0.72], [110, 0.7]] as const, place(4));

    const colorsOn = (wall: string) => {
      const hues = [6, 210, 46, 150, 262, 330, 24, 190];
      const levels = night ? [0.5, 0.56, 0.7, 0.52, 0.56, 0.6, 0.46, 0.62] : [0.44, 0.36, 0.62, 0.38, 0.4, 0.5, 0.3, 0.46];
      return hues.map((hue, i) => (single ? lerpColor(ink, pale, night ? [0.42, 0.6, 0.8][i % 3] : [0.06, 0.24, 0.4][i % 3]) : near(look, hue, levels[i]))).map((color) => distinct(wall, [color, night ? pale : ink], 60));
    };

    const down = 1.68;
    const step = 2.32;
    for (let row = Math.floor(-halfY / down) - 1; (row - 1) * down < halfY + 0.6; row++) {
      const shelf = (row + (slideY - 0.5) * 0.3) * down + 0.62;
      if (shelf + 0.4 < -halfY || shelf - 1.7 > halfY) continue;
      const [hue, level] = walls[wrap(row + Math.floor(firstWall * 4), 4)];
      const wall = single ? lerpColor(ink, bg, night ? 0.55 + wrap(row, 2) * 0.25 : 0.86 - wrap(row, 2) * 0.12) : night ? near(look, hue, 0.24) : lerpColor(near(look, hue, level), pale, 0.1);
      pen.flat(wall, -halfX, shelf - down + 0.13, halfX * 2, down);
      // The wall is quilted
      const quilt = lerpColor(wall, night ? pale : ink, 0.13);
      ctx.setLineDash([0.06, 0.05]);
      for (let i = Math.floor((-halfX - 1.8) / 0.62) - 1; i * 0.62 < halfX + 1.8; i++) for (const side of [-1, 1]) pen.line(quilt, 0.018, [i * 0.62, shelf - down + 0.14], [i * 0.62 + side * 0.93, shelf]);
      ctx.setLineDash([]);
      const colors = colorsOn(wall);
      const shift = (slideX + wrap(row * 0.382, 1)) * step;
      for (let i = Math.floor((-halfX - shift) / step) - 1; i * step + shift < halfX + 1.6; i++) {
        const x = i * step + shift;
        const own = place(5, row, i);
        const [kindRoll, share, turned, start] = rolls(own, 4);
        const people = forkRand(own);
        let count = Math.floor(start * 40);
        const felt = (): Felt => {
          const k = count++;
          const color = colors[wrap(k * 3 + i, colors.length)];
          const band = distinct(color, [colors[wrap(k * 3 + i + 2, colors.length)], pale, ink], 85);
          return { color, band, trim: distinct(band, [near(look, 46, 0.8), pale, near(look, 6, 0.5), ink], 80) };
        };
        const hat: Shop['hat'] = (target, hx, hy, size, turn = 0) => {
          const kind = forms[wrap(count + i * 2 + row, forms.length)];
          target.at(hx, hy, size * (0.55 + hatSize * 0.45), (p) => HATS[kind](p, felt()), turn);
        };
        const dress: Shop['dress'] = (change = {}) => {
          const wear = wearOf(look, people, wall, colors);
          if (wear.legs === 'bare') wear.legs = 'trousers';
          return { ...wear, ...change, hatColor: distinct(wear.hair, [colors[Math.floor(start * 8)], pale], 60) };
        };
        const work = wrap(i + row, 2) === 0;
        const busy = share < (work ? making : customers);
        pen.disc(withAlpha(ink, 0.18), x, shelf + 0.01, 1, 0.06);
        pen.at(x, shelf, 1, (p) => {
          if (busy) {
            const list = work ? makers : buyers;
            SCENES[list[wrap(Math.floor(i / 2) + row * 3 + Math.floor(first * list.length), list.length)]](p, { look, dress, hat, felt, hatSize });
          } else {
            // Hats wait on their blocks
            for (const [bx, size] of kindRoll < 0.5 ? [[-0.52, 0.86], [0.58, 0.7]] : [[-0.62, 0.66], [0.42, 0.92]]) {
              p.at(bx, 0, size, block);
              hat(p, bx, -0.34 * size, size);
            }
          }
        }, 0, turned < 0.5);
      }
      const wood = near(look, 32, night ? 0.4 : 0.52);
      pen.box(wood, -halfX - 1, shelf, halfX * 2 + 2, 0.14, 0);
      pen.flat(lerpColor(wood, ink, 0.3), -halfX, shelf + 0.09, halfX * 2, 0.05);
      for (let i = Math.floor(-halfX / 0.9) - 1; i * 0.9 < halfX + 1; i++) pen.curve(lerpColor(wood, ink, 0.28), 0.014, [[i * 0.9, shelf + 0.045], [i * 0.9 + 0.3, shelf + 0.035], [i * 0.9 + 0.56, shelf + 0.055]]);
    }
    ctx.restore();
  },
};
