import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'wedgeSize', label: 'Wedge Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'holes', label: 'Holes', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'townLife', label: 'Town Life', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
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

/** Fur instead of skin, and the head of an animal on the shoulders */
function asBeast(look: Look, wear: Wear, beast: Beast, roll: number): Wear {
  const coat = coatOf(look, beast, roll);
  return { ...wear, skin: coat.fur, beast, coat, top: distinct(coat.fur, [wear.top, wear.trim, wear.low, look.pale, look.ink], 85) };
}

// ── Seen at a slant ─────────

const ACROSS = Math.cos(Math.PI / 6);
/** x goes down to the right, y down to the left, z up */
const iso = (x: number, y: number, z = 0): Dot => [(x - y) * ACROSS, (x + y) * 0.5 - z];

/** Draws on an upright wall from a to b: x runs along it, y = 0 is the ground */
function onWall(pen: Pen, a: Dot, b: Dot, draw: (pen: Pen, long: number) => void) {
  const { ctx } = pen;
  const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const [ax, ay] = iso(...a);
  const [bx, by] = iso(...b);
  ctx.save();
  ctx.transform((bx - ax) / long, (by - ay) / long, 0, 1, ax, ay);
  draw(pen, long);
  ctx.restore();
}

interface Cheese {
  cut: string;
  rind: string;
  /** Holes, veins, herbs or nothing */
  inside: 'holes' | 'veins' | 'herbs' | 'plain';
}

interface Block {
  /** Seen from above; the walls that face us go from the left to the right */
  ground: readonly Dot[];
  tall: number;
  cheese: Cheese;
  /** Walls that are rind, by their number */
  skin?: readonly number[];
  /** Height at each corner, for slanting roofs */
  tops?: readonly number[];
  roof?: boolean;
}

interface Town {
  look: Look;
  holes: number;
  mouse: (hue?: number, change?: Partial<Wear>) => Wear;
  life: (index: number) => boolean;
  roll: (index: number) => number;
}

/** Light on top, a light wall on the left and a dark one on the right */
function drawBlock(pen: Pen, { ground, tall, cheese, skin = [], tops, roof }: Block, town: Town, wall?: (pen: Pen, index: number, long: number, tall: number) => void) {
  const { look } = pen;
  const n = ground.length;
  const height = (i: number) => tops?.[i] ?? tall;
  const seen: number[] = [];
  for (let i = 0; i < n; i++) {
    const [a, b] = [ground[i], ground[(i + 1) % n]];
    // Outward side of a wall in a ring that runs with the clock on the picture
    if (b[1] - a[1] - (b[0] - a[0]) < -0.001) seen.push(i);
  }
  for (const i of seen) {
    const [a, b] = [ground[i], ground[(i + 1) % n]];
    const turn = Math.atan2(a[1] - b[1], b[0] - a[0]);
    const shade = mix(0.03, 0.34, Math.max(0, Math.min(1, (turn + 0.2) / 1.9)));
    const base = lerpColor(skin.includes(i) ? cheese.rind : cheese.cut, look.ink, shade);
    const [ha, hb] = [height(i), height((i + 1) % n)];
    pen.poly(base, [iso(...a), iso(...b), iso(...b, hb), iso(...a, ha)]);
    onWall(pen, a, b, (p, long) => {
      const outline = (c: Ctx) => {
        c.moveTo(0, 0);
        c.lineTo(long, 0);
        c.lineTo(long, -hb);
        c.lineTo(0, -ha);
        c.closePath();
      };
      p.clip(outline, () => {
        if (!skin.includes(i)) inside(p, cheese, base, long, Math.max(ha, hb), i, town);
        // The rind is seen as an edge below and, where there is no roof, above
        if (!skin.includes(i)) p.flat(lerpColor(cheese.rind, look.ink, shade), 0, -0.06, long, 0.08);
        wall?.(p, i, long, Math.min(ha, hb));
      });
    });
  }
  pen.poly(roof ? cheese.rind : lerpColor(cheese.cut, look.pale, 0.3), ground.map((spot, i) => iso(...spot, height(i))));
  if (!roof) pen.ctx.save();
  if (!roof) {
    pen.ctx.beginPath();
    ground.forEach((spot, i) => pen.ctx.lineTo(...iso(...spot, height(i))));
    pen.ctx.clip();
    const [cx, cy] = [ground.reduce((sum, p) => sum + p[0], 0) / n, ground.reduce((sum, p) => sum + p[1], 0) / n];
    const tone = lerpColor(cheese.cut, look.ink, 0.1);
    if (cheese.inside === 'holes') for (const [dx, dy, r] of [[-0.24, 0.1, 0.1], [0.16, -0.16, 0.07], [0.2, 0.22, 0.09], [-0.1, -0.3, 0.05]]) pen.disc(tone, ...iso(cx + dx, cy + dy, tall), r * 1.2, r * 0.7);
    if (cheese.inside === 'veins') for (const k of [-0.24, 0.02, 0.26]) pen.curve(near(look, 214, 0.46), 0.035, [iso(cx + k, cy - 0.4, tall), iso(cx + k + 0.12, cy - 0.1, tall), iso(cx + k - 0.06, cy + 0.12, tall), iso(cx + k + 0.05, cy + 0.44, tall)]);
    if (cheese.inside === 'herbs') for (let i = 0; i < 9; i++) pen.disc(near(look, 125, 0.4), ...iso(cx - 0.4 + ((i * 0.37) % 0.8), cy - 0.4 + ((i * 0.53) % 0.8), tall), 0.035, 0.022);
    pen.ctx.restore();
  }
}

function inside(pen: Pen, cheese: Cheese, base: string, long: number, tall: number, index: number, town: Town) {
  const { look } = pen;
  if (cheese.inside === 'veins') {
    const blue = near(look, 214, 0.36);
    for (let i = 0; i < Math.ceil(long / 0.26); i++) {
      const x = 0.1 + i * 0.26;
      pen.curve(blue, 0.045, [[x, -tall], [x + 0.09, -tall * 0.7], [x - 0.05, -tall * 0.42], [x + 0.06, 0]]);
      pen.curve(blue, 0.028, [[x - 0.05, -tall * 0.42], [x - 0.14, -tall * 0.3], [x - 0.12, -tall * 0.14]]);
      pen.disc(blue, x + 0.13, -tall * (0.3 + (i % 3) * 0.2), 0.045, 0.03, 0.5);
    }
  } else if (cheese.inside === 'herbs') {
    for (let i = 0; i < 16; i++) pen.disc(near(look, 125, 0.4), (0.07 + i * 0.6181 * long) % long, -((0.09 + i * 0.7549 * tall) % tall), 0.032, 0.02, i);
  } else if (cheese.inside === 'holes') {
    // Small bubbles between the windows
    for (let i = 0; i < 12; i++) if (town.roll(i + index * 13 + 40) < town.holes) pen.disc(lerpColor(base, look.ink, 0.2), (0.05 + i * 0.6181 * long) % long, -((0.12 + i * 0.7549 * tall) % tall), 0.028 + (i % 3) * 0.012);
  }
}

/** A hole in the cheese is a window */
function hole(pen: Pen, cheese: Cheese, x: number, y: number, r: number, guest: ((pen: Pen) => void) | null, lit = true) {
  const { look } = pen;
  pen.disc(lerpColor(cheese.cut, look.ink, 0.5), x, y, r);
  pen.disc(lit ? near(look, 44, 0.84) : lerpColor(look.ink, cheese.cut, 0.24), x + r * 0.1, y + r * 0.1, r * 0.86);
  if (guest) pen.clip((c) => c.arc(x, y, r, 0, TAU), () => pen.at(x, y, r, guest, 0, false, 0.1));
  pen.arc(withAlpha(look.pale, 0.7), r * 0.14, x, y, r, 0.2, 1.5);
}

const door = (pen: Pen, color: string, x: number, tall = 0.36) => {
  pen.form(color, (c) => {
    c.moveTo(x - 0.11, 0);
    c.lineTo(x - 0.11, -tall + 0.11);
    c.arc(x, -tall + 0.11, 0.11, Math.PI, 0);
    c.lineTo(x + 0.11, 0);
    c.closePath();
  }, 0.016);
  pen.disc(near(pen.look, 46, 0.8), x + 0.06, -tall * 0.4, 0.018);
};

const face = (town: Town, index: number, mood: Mood = 'smile') => (pen: Pen) => {
  const coat = coatOf(town.look, 'mouse', town.roll(index));
  pen.at(0, 0.3, 0.62, (p) => drawBeast(p, 'mouse', coat, town.roll(index + 1) - 0.5, mood));
};

/** Windows in rows, as many as the cheese has holes */
function windows(pen: Pen, cheese: Cheese, town: Town, long: number, tall: number, from: number, skip: (x: number, y: number) => boolean = () => false, lit = true) {
  let k = from;
  for (let row = 0; row * 0.42 + 0.3 < tall; row++) for (let i = 0; i < Math.floor(long / 0.36); i++) {
    k++;
    const r = 0.095 + town.roll(k + 20) * 0.055;
    const x = 0.2 + i * 0.36 + (row % 2) * 0.08 + (town.roll(k + 60) - 0.5) * 0.06;
    const y = -0.26 - row * 0.4 - (town.roll(k + 80) - 0.5) * 0.08;
    if (x + r > long - 0.03 || -y + r > tall - 0.02 || skip(x, y) || town.roll(k) > town.holes) continue;
    hole(pen, cheese, x, y, r, town.life(k) && k % 3 !== 1 ? face(town, k, k % 4 ? 'smile' : 'open') : null, lit && k % 5 !== 0);
  }
}

const mousePose = (hands: readonly [Dot, Dot], act: 'stand' | 'walk' | 'sit' = 'stand', facing: -1 | 0 | 1 = 1): Pose => (act === 'sit'
  ? { hip: [0, -0.1], neck: [0.02, -0.42], hands, feet: [[0.3, -0.03], [0.34, -0.05]], legs: [-1, -1], face: facing }
  : { hip: [0, -0.42], neck: [0.03, -0.72], hands, feet: act === 'walk' ? [[-0.18, -0.06], [0.15, -0.03]] : [[-0.08, -0.03], [0.09, -0.03]], face: facing, arms: facing ? undefined : [-1, 1] });

/** Mice are as tall as a door */
function mouse(pen: Pen, [x, y]: Dot, wear: Wear, pose: Pose, extra: Extras = {}, mirror = false, size = 0.42) {
  pen.disc(withAlpha(pen.look.ink, 0.3), x, y, size * 0.26, size * 0.09);
  pen.at(x, y, size, (p) => {
    p.curve(deep(p.look, wear.skin, 0.3), 0.03, [[-0.05, -0.38], [-0.26, -0.3], [-0.34, -0.1], [-0.5, -0.14]]);
    drawPerson(p, wear, pose, extra);
  }, 0, mirror, 0.045);
}

function lamp(pen: Pen, [x, y]: Dot) {
  const { look } = pen;
  pen.disc(withAlpha(near(look, 46, 0.86), 0.3), x, y - 0.66, 0.2);
  pen.line(lerpColor(look.ink, look.pale, 0.08), 0.035, [x, y], [x, y - 0.56]);
  pen.ball(near(look, 46, 0.86), x, y - 0.65, 0.075, 0.085);
  pen.poly(lerpColor(look.ink, look.pale, 0.08), [[x - 0.09, y - 0.72], [x + 0.09, y - 0.72], [x, y - 0.8]], 0.01);
}

const RECT = (w: number, d: number, x = 0, y = 0): Dot[] => [[x - w / 2, y + d / 2], [x + w / 2, y + d / 2], [x + w / 2, y - d / 2], [x - w / 2, y - d / 2]];

interface Kinds {
  hard: Cheese;
  blue: Cheese;
  red: Cheese;
  fresh: Cheese;
  orange: Cheese;
  white: Cheese;
  herb: Cheese;
  smoked: Cheese;
}

function wheel(pen: Pen, cheese: Cheese, r: number, tall: number) {
  const { look } = pen;
  const [rx, ry] = [r * 1.2, r * 0.69];
  pen.form(lerpColor(cheese.rind, look.ink, 0.16), (c) => {
    c.moveTo(-rx, -tall);
    c.lineTo(-rx, 0);
    c.ellipse(0, 0, rx, ry, 0, Math.PI, 0, true);
    c.lineTo(rx, -tall);
    c.closePath();
  });
  pen.clip((c) => {
    c.moveTo(-rx, -tall);
    c.lineTo(-rx, 0);
    c.ellipse(0, 0, rx, ry, 0, Math.PI, 0, true);
    c.lineTo(rx, -tall);
    c.closePath();
  }, () => {
    pen.facet(withAlpha(look.ink, 0.16), [rx * 0.4, -tall], [rx * 1.1, -tall], [rx * 1.1, ry * 1.2], [rx * 0.4, ry * 1.2]);
    pen.flat(withAlpha(look.pale, 0.18), -rx * 0.75, -tall, rx * 0.2, tall + ry);
  });
  pen.ball(lerpColor(cheese.rind, look.pale, 0.24), 0, -tall, rx, ry);
}

/** A house and what goes on before it. The middle of the lot is at 0, 0 */
const LOTS: readonly ((pen: Pen, kinds: Kinds, town: Town) => void)[] = [
  // The classic wedge, with the washing out
  (pen, { hard }, town) => {
    const { look } = pen;
    drawBlock(pen, { ground: [[-0.62, 0.56], [0.62, 0.56], [0.5, -0.6]], tall: 0.92, cheese: hard, skin: [2] }, town, (p, i, long, tall) => {
      if (i === 0) {
        windows(p, hard, town, long, tall, 1, (x, y) => (x > 0.72 && y > -0.42) || (y < -0.4 && x < 0.9 && y > -0.64));
        door(p, near(look, 6, 0.46), 0.98);
        p.curve(look.ink, 0.012, [[0.06, -0.62], [0.42, -0.56], [0.82, -0.62]]);
        for (const [x, hue] of [[0.12, 6], [0.34, 200], [0.58, 130]]) {
          p.poly(x === 0.34 ? look.pale : near(look, hue, 0.52), [[x, -0.59], [x + 0.17, -0.58], [x + 0.17, -0.38], [x + 0.09, -0.41], [x, -0.38]], 0.01);
        }
      } else windows(p, hard, town, long, tall, 12);
    });
    if (town.life(1)) mouse(pen, iso(0.1, 0.92), town.mouse(330, { legs: 'skirt' }), mousePose([[0.2, -0.7], [0.24, -0.6]], 'stand', -1), {}, false);
  },
  // The bad quarter
  (pen, { blue }, town) => {
    const { look } = pen;
    drawBlock(pen, { ground: RECT(1.1, 1.1), tall: 0.86, tops: [0.8, 1.02, 0.86, 0.66], cheese: blue }, town, (p, i, long, tall) => {
      windows(p, blue, town, long, tall, i * 9, (x, y) => i === 0 && x > 0.62 && y > -0.42, false);
      if (i === 0) {
        door(p, lerpColor(look.ink, look.pale, 0.12), 0.84, 0.38);
        for (const a of [-0.3, -0.2]) p.line(near(look, 30, 0.5), 0.045, [0.1, a - 0.04], [0.42, a + 0.03]);
      }
    });
    lamp(pen, iso(-0.42, 0.84));
    if (town.life(1)) {
      const wear = town.mouse(0, { top: lerpColor(look.ink, look.pale, 0.14), hat: 'cap', hatColor: look.ink });
      mouse(pen, iso(0.02, 0.86), wear, mousePose([[0.12, -0.44], [0.14, -0.46]], 'stand', -1));
    }
    if (town.life(2)) mouse(pen, iso(0.86, 0.36), town.mouse(24), mousePose([[0.1, -0.98], [-0.14, -0.96]], 'walk', 0), {}, false, 0.38);
  },
  // Fresh cheese does not like the rain
  (pen, { fresh }, town) => {
    const { look } = pen;
    pen.disc(near(look, 200, 0.68), 0.02, 0.24, 0.98, 0.5);
    pen.stroke(withAlpha(look.pale, 0.7), 0.02, (c) => c.ellipse(-0.5, 0.42, 0.18, 0.08, 0, 0, TAU));
    const side = lerpColor(fresh.cut, look.ink, 0.1);
    pen.blob(side, [[-0.86, 0.22], [-0.78, -0.12], [-0.6, -0.5], [0, -0.74], [0.62, -0.42], [0.76, -0.08], [0.88, 0.26], [0.5, 0.5], [0.1, 0.62], [-0.44, 0.48]]);
    pen.blob(lerpColor(fresh.cut, look.ink, 0.24), [[0.12, 0.6], [0.08, 0], [0.62, -0.36], [0.74, -0.06], [0.86, 0.26], [0.5, 0.48]], 0);
    pen.blob(lerpColor(fresh.cut, look.pale, 0.5), [[-0.58, -0.46], [0, -0.72], [0.6, -0.4], [0.1, -0.06]], 0.012);
    pen.at(-0.3, 0.14, 1, (p) => {
      hole(p, fresh, -0.18, -0.12, 0.12, town.life(3) ? face(town, 3, 'open') : null);
      hole(p, fresh, 0.14, -0.02, 0.1, null, false);
    }, 0.14);
    pen.at(0.46, 0.06, 1, (p) => hole(p, fresh, 0, 0, 0.11, town.life(4) ? face(town, 4) : null), -0.2);
    const cloud = lerpColor(look.pale, near(look, 214, 0.4), 0.4);
    for (const [x, y, r] of [[-0.24, -1.12, 0.17], [0.02, -1.2, 0.22], [0.28, -1.1, 0.16]]) pen.disc(cloud, x, y, r);
    for (let i = 0; i < 7; i++) pen.line(near(look, 206, 0.62), 0.022, [-0.32 + i * 0.11, -0.9 + (i % 2) * 0.06], [-0.35 + i * 0.11, -0.8 + (i % 2) * 0.06]);
    if (town.life(1)) mouse(pen, iso(0.34, 0.92), town.mouse(46), mousePose([[0.1, -0.5], [0.16, -0.78]], 'walk'), { held: [null, (q) => {
      q.line(look.ink, 0.03, [0, 0.05], [0, -0.42]);
      q.form(near(look, 6, 0.5), (c) => {
        c.arc(0, -0.36, 0.34, Math.PI, 0);
        c.closePath();
      });
    }] });
  },
  // Somebody has eaten the stairs
  (pen, { orange }, town) => {
    const { look } = pen;
    drawBlock(pen, { ground: RECT(1.14, 1), tall: 1.14, cheese: orange }, town, (p, i, long, tall) => {
      windows(p, orange, town, long, tall, i * 9 + 2, (x, y) => i === 0 && (x < 0.3 || y > -0.62));
      if (i === 0) door(p, near(look, 150, 0.4), 0.18, 1.02);
      if (i === 0) p.flat(lerpColor(orange.cut, look.ink, 0.14), 0, -0.64, 0.36, 0.66);
    });
    for (const [k, eaten] of [[4, false], [3, false], [2, true], [1, true], [0, false]] as const) {
      const x = -0.42 + (4 - k) * 0.2;
      if (eaten) {
        pen.ball(lerpColor(orange.cut, look.ink, 0.2), ...iso(x, 0.62), 0.06, 0.035);
        continue;
      }
      drawBlock(pen, { ground: RECT(0.2, 0.24, x, 0.63), tall: 0.13 + k * 0.13, cheese: { ...orange, inside: 'plain' } }, town);
    }
    if (town.life(1)) mouse(pen, iso(0.3, 1), town.mouse(210, { build: 1.6 }), mousePose([[-0.06, -0.26], [0.1, -0.26]], 'sit', 1), {}, true, 0.5);
    if (town.life(2)) mouse(pen, iso(-0.38, 0.62, 0.65), town.mouse(330), mousePose([[-0.28, -0.96], [0.26, -0.96]], 'stand', 0), {}, false, 0.36);
  },
  // The hill to which nobody goes
  (pen, _kinds, town) => {
    const { look } = pen;
    const tin = lerpColor(look.pale, near(look, 212, 0.5), 0.42);
    const corners = RECT(1, 0.86);
    const high = RECT(0.62, 0.5);
    for (const i of [0, 1]) {
      const [a, b] = [corners[i], corners[i + 1]];
      const [c, d] = [high[i + 1], high[i]];
      const quad = [iso(...a), iso(...b), iso(...c, 1.28), iso(...d, 1.28)];
      const tone = lerpColor(tin, look.ink, i ? 0.3 : 0.08);
      pen.poly(tone, quad);
      for (let row = 0; row < 6; row++) for (let k = 0; k < 4; k++) {
        const [t, s] = [(k + 0.75 + (row % 2) * 0.4) / 5, (row + 0.8) / 6.6];
        const p = between(between(quad[0], quad[1], t), between(quad[3], quad[2], t), s);
        pen.disc(lerpColor(tin, look.ink, 0.72), p[0], p[1], 0.055, 0.032, i ? -0.5 : 0.5);
        pen.arc(look.pale, 0.02, p[0], p[1] + 0.012, 0.045, 0.2, 2.6);
      }
    }
    pen.poly(lerpColor(tin, look.pale, 0.4), high.map((p) => iso(...p, 1.28)));
    pen.stroke(near(look, 6, 0.48), 0.09, (c) => {
      c.moveTo(...iso(-0.16, 0.16, 1.28));
      c.bezierCurveTo(-0.34, -1.74, 0.34, -1.74, ...iso(0.16, -0.16, 1.28));
    });
    if (town.life(1)) mouse(pen, iso(0.5, 0.96), town.mouse(46, { child: true }), mousePose([[-0.28, -0.92], [0.28, -0.92]], 'walk', 0), {}, false, 0.38);
  },
  // Everybody likes the baker
  (pen, { hard }, town) => {
    const { look } = pen;
    drawBlock(pen, { ground: RECT(1.16, 1.04), tall: 0.84, tops: [0.7, 0.7, 1.12, 1.12], cheese: hard, roof: true }, town, (p, i, long, tall) => {
      if (i === 1) windows(p, hard, town, long, tall + 0.1, 5);
      else {
        p.box(near(look, 30, 0.34), 0.1, -0.5, 0.62, 0.32, 0.02, 0.014);
        for (const [x, hue] of [[0.2, 30], [0.36, 24], [0.54, 36]]) p.ball(near(look, hue, 0.6), x, -0.24, 0.085, 0.055, 0, 0.01);
        door(p, near(look, 6, 0.46), 0.96, 0.46);
      }
    });
    // Its awning
    for (let k = 0; k < 7; k++) {
      const [x0, x1] = [-0.54 + k * 0.105, -0.54 + (k + 1) * 0.105];
      pen.poly(k % 2 ? look.pale : near(look, 6, 0.5), [iso(x0, 0.52, 0.6), iso(x1, 0.52, 0.6), iso(x1, 0.74, 0.44), iso(x0, 0.74, 0.44)], 0.01);
    }
    pen.poly(near(look, 24, 0.46), [iso(-0.3, -0.2, 0.96), iso(-0.14, -0.2, 0.96), iso(-0.14, -0.2, 1.3), iso(-0.3, -0.2, 1.3)]);
    for (const [x, y, r] of [[0.02, -1.36, 0.07], [0.1, -1.5, 0.09], [0.04, -1.66, 0.1]]) pen.disc(withAlpha(look.pale, 0.7), x, y, r);
    for (const [k, x] of [[1, 0.42], [2, 0.14], [3, -0.14], [4, -0.42]]) if (town.life(k)) mouse(pen, iso(x, 0.98), town.mouse([210, 46, 330, 150][k - 1], { child: k === 3 }), mousePose([[0.12, -0.4], [0.2, -0.5]], 'stand', 1), k === 1 ? { held: [null, (q) => q.limb(near(look, 34, 0.6), [[0, 0.1], [0.1, -0.34]], [0.045, 0.045])] } : {}, false, k === 3 ? 0.34 : 0.42);
  },
  // A red wheel
  (pen, { red }, town) => {
    const { look } = pen;
    wheel(pen, red, 0.66, 0.74);
    for (const [x, y, r] of [[-0.5, -0.24, 0.12], [-0.16, -0.36, 0.13], [0.22, -0.34, 0.11], [0.54, -0.22, 0.1]]) if (town.roll(Math.round(x * 10) + 9) < town.holes + 0.2) hole(pen, { ...red, cut: red.rind }, x, y, r, town.life(Math.round(y * -100)) ? face(town, Math.round(x * 10) + 9) : null);
    pen.at(0.04, 0.45, 1, (p) => door(p, near(look, 46, 0.72), 0, 0.42));
    if (town.life(1)) pen.at(0, -0.76, 1, (p) => {
      // Dancing on the roof
      for (const [x, y, hue] of [[-0.34, 0.04, 210], [0.02, 0.16, 46], [0.36, 0.02, 130]]) mouse(p, [x, y], town.mouse(hue), mousePose([[-0.26, -0.94], [0.26, -0.94]], 'walk', 0), {}, x > 0, 0.38);
    });
  },
  // A slice of the wheel is missing: that is the café
  (pen, { white }, town) => {
    const { look } = pen;
    wheel(pen, white, 0.7, 0.56);
    const [a, b, middle]: Dot[] = [polar(1, 1.05), polar(1, 2.05), [0, 0]];
    const spot = ([x, y]: Dot, z: number): Dot => [x * 0.84, y * 0.483 - z];
    const cut = lerpColor(white.cut, near(look, 44, 0.8), 0.35);
    pen.facet(cut, spot(middle, 0), spot(b, 0), spot(b, 0.56), spot(middle, 0.56));
    pen.facet(lerpColor(cut, look.ink, 0.22), spot(middle, 0), spot(a, 0), spot(a, 0.56), spot(middle, 0.56));
    pen.facet(lerpColor(cut, look.ink, 0.4), spot(middle, 0), spot(a, 0), spot([0.05, 1.04], 0), spot(b, 0));
    pen.line(deep(look, cut, 0.6), 0.016, spot(b, 0.56), spot(middle, 0.56), spot(a, 0.56));
    pen.line(deep(look, cut, 0.6), 0.016, spot(middle, 0.56), spot(middle, 0));
    for (const [x, y, r] of [[-0.62, -0.18, 0.1], [0.62, -0.16, 0.1]]) hole(pen, white, x, y, r, town.life(Math.round(x * 9) + 7) ? face(town, Math.round(x * 9) + 9) : null);
    // A table with two chairs
    if (town.life(1)) mouse(pen, [-0.24, 0.52], town.mouse(6), mousePose([[0.2, -0.36], [0.24, -0.34]], 'sit'), {}, false, 0.46);
    if (town.life(2)) mouse(pen, [0.32, 0.54], town.mouse(210), mousePose([[0.2, -0.36], [0.24, -0.34]], 'sit'), {}, true, 0.46);
    pen.line(look.ink, 0.03, [0.04, 0.56], [0.04, 0.34]);
    pen.ball(near(look, 6, 0.52), 0.04, 0.33, 0.16, 0.055);
    pen.box(look.pale, 0, 0.25, 0.07, 0.06, [0, 0, 0.03, 0.03], 0.01);
    pen.poly(near(look, 46, 0.8), [[0.04 - 0.3, -0.12], [0.04, -0.32], [0.34, -0.12]], 0.016);
    pen.line(look.ink, 0.022, [0.04, 0.3], [0.04, -0.12]);
  },
  // Three cubes on top of each other
  (pen, { herb, orange, hard }, town) => {
    const { look } = pen;
    drawBlock(pen, { ground: RECT(0.98, 0.98), tall: 0.6, cheese: herb }, town, (p, i, long, tall) => {
      windows(p, herb, town, long, tall, i * 7 + 1, (x) => i === 0 && x > 0.52);
      if (i === 0) door(p, near(look, 262, 0.4), 0.76, 0.38);
    });
    pen.at(0, -0.6, 1, (p) => drawBlock(p, { ground: RECT(0.72, 0.72, -0.05, -0.05), tall: 0.48, cheese: orange }, town, (q, i, long, tall) => windows(q, orange, town, long, tall, i * 7 + 3)));
    pen.at(0, -1.08, 1, (p) => drawBlock(p, { ground: RECT(0.46, 0.46, -0.08, -0.08), tall: 0.36, cheese: hard }, town, (q, i, long, tall) => hole(q, hard, long / 2, -tall * 0.5, 0.11, i === 0 && town.life(5) ? face(town, 5, 'open') : null)));
    const wood = near(look, 30, 0.42);
    const [foot, top] = [iso(0.9, 0.12), iso(0.44, 0.02, 1.02)];
    for (const x of [-0.06, 0.06]) pen.line(wood, 0.03, [foot[0] + x, foot[1]], [top[0] + x, top[1]]);
    for (let i = 1; i < 9; i++) {
      const [x, y] = between(foot, top, i / 9);
      pen.line(wood, 0.024, [x - 0.06, y], [x + 0.06, y]);
    }
    if (town.life(1)) mouse(pen, between(foot, top, 0.42), town.mouse(46), { hip: [0, -0.42], neck: [-0.04, -0.72], hands: [[-0.12, -0.94], [-0.2, -0.76]], feet: [[-0.1, -0.16], [0.02, -0.02]], face: -1 }, {}, false, 0.4);
  },
  // Slanting rind for a roof, a flag for the mayor
  (pen, { smoked }, town) => {
    const { look } = pen;
    drawBlock(pen, { ground: RECT(1.2, 0.92), tall: 0.9, tops: [0.6, 1.14, 1.14, 0.6], cheese: smoked, roof: true }, town, (p, i, long, tall) => {
      if (i === 0) {
        door(p, near(look, 46, 0.7), 0.6, 0.44);
        windows(p, smoked, town, long, tall + 0.4, 4, (x, y) => (x > 0.38 && x < 0.84 && y > -0.52) || (x < 0.5 && y < -0.42) || (x < 0.95 && y < -0.7));
      } else windows(p, smoked, town, long, tall, 15);
    });
    const [x, y] = iso(0.5, -0.36, 1.14);
    pen.line(look.ink, 0.026, [x, y], [x, y - 0.4]);
    pen.poly(near(look, 6, 0.52), [[x, y - 0.4], [x + 0.32, y - 0.33], [x, y - 0.22]], 0.012);
    lamp(pen, iso(-0.62, 0.72));
    if (town.life(1)) mouse(pen, iso(0.3, 0.82), town.mouse(262, { build: 1.5, hat: 'top', hatColor: look.ink }), mousePose([[-0.2, -0.4], [0.26, -0.9]], 'stand', 0));
  },
  // On the roof one lies in the sun
  (pen, { herb }, town) => {
    const { look } = pen;
    drawBlock(pen, { ground: [[-0.58, 0.6], [0.6, 0.34], [0.6, -0.56], [-0.3, -0.56]], tall: 0.68, cheese: herb, skin: [2, 3] }, town, (p, i, long, tall) => {
      windows(p, herb, town, long, tall, i * 11 + 3, (x) => i === 0 && x > 0.72);
      if (i === 0) door(p, near(look, 6, 0.46), 0.94, 0.4);
    });
    pen.poly(near(look, 200, 0.6), [iso(-0.2, 0.2, 0.69), iso(0.38, 0.12, 0.69), iso(0.34, -0.22, 0.69), iso(-0.18, -0.16, 0.69)], 0.012);
    if (town.life(1)) pen.at(...iso(0.12, 0, 0.69), 0.44, (p) => drawPerson(p, town.mouse(330, { legs: 'shorts' }), { hip: [0.02, -0.09], neck: [-0.29, -0.1], hands: [[-0.44, -0.2], [-0.4, -0.22]], feet: [[0.42, -0.04], [0.3, -0.24]], legs: [-1, -1], face: 0, nod: 1, mood: 'sleep' }), 0.12, false, 0.04);
    if (town.life(2)) mouse(pen, iso(0.72, 0.8), town.mouse(46), mousePose([[0.2, -0.7], [0.26, -0.66]], 'walk', -1), {}, false);
  },
  // Rolls go to the market
  (pen, { white, red, hard }, town) => {
    const { look } = pen;
    drawBlock(pen, { ground: [[-0.66, -0.6], [0.6, 0.2], [0.66, -0.66]], tall: 0.8, cheese: hard, skin: [1] }, town, (p, i, long, tall) => windows(p, hard, town, long, tall, i * 6 + 2));
    const [x, y] = iso(0.3, 0.72);
    pen.disc(withAlpha(look.ink, 0.3), x, y + 0.06, 0.5, 0.12);
    for (const [dx, dy, cheese] of [[-0.16, -0.36, red], [0.14, -0.36, white], [-0.01, -0.52, red]] as const) pen.ball(cheese.rind, x + dx, y + dy, 0.16, 0.13);
    pen.poly(near(look, 30, 0.44), [[x - 0.42, y - 0.32], [x + 0.4, y - 0.32], [x + 0.32, y - 0.08], [x - 0.34, y - 0.08]]);
    for (const dx of [-0.22, 0.2]) {
      pen.ball(near(look, 34, 0.62), x + dx, y - 0.02, 0.12);
      pen.disc(look.ink, x + dx, y - 0.02, 0.035);
    }
    pen.line(near(look, 30, 0.36), 0.035, [x - 0.4, y - 0.24], [x - 0.7, y - 0.3]);
    if (town.life(1)) mouse(pen, [x - 0.76, y + 0.04], town.mouse(150), mousePose([[-0.12, -0.6], [0.16, -0.62]], 'walk', -1), {}, false, 0.46);
  },
];

// scheme-mode: semantic
export const cheeseWedgeHouses: PatternGenerator = {
  name: 'cheese-wedge-houses',
  displayName: 'Cheese Wedge Houses',
  description: 'A town of cheese in which the holes are the windows: mice hang out washing, the blue one is the bad quarter, a fresh one has settled in the rain, somebody has eaten the stairs, and the grater is a hill nobody goes to.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const wedgeSize = getParam(options, paramDefs, 'wedgeSize');
    const holes = getParam(options, paramDefs, 'holes');
    const townLife = getParam(options, paramDefs, 'townLife');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.25, 44);
    const place = forkPlaces(rand);
    const [slideX, slideY, hueRoll] = rolls(place(0), 3);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const tone = (hue: number, level: number, plain: number) => (single ? lerpColor(ink, pale, plain) : near(look, hue, level));
    const kinds: Kinds = {
      hard: { cut: tone(46, 0.8, 0.86), rind: tone(34, 0.58, 0.6), inside: 'holes' },
      blue: { cut: tone(200, 0.86, 0.72), rind: tone(212, 0.5, 0.4), inside: 'veins' },
      red: { cut: tone(46, 0.8, 0.8), rind: tone(4, 0.48, 0.44), inside: 'holes' },
      fresh: { cut: lerpColor(pale, tone(44, 0.86, 0.9), 0.12), rind: pale, inside: 'plain' },
      orange: { cut: tone(24, 0.62, 0.62), rind: tone(14, 0.4, 0.34), inside: 'plain' },
      white: { cut: tone(46, 0.88, 0.9), rind: lerpColor(pale, tone(30, 0.6, 0.7), 0.12), inside: 'plain' },
      herb: { cut: lerpColor(tone(52, 0.86, 0.84), pale, 0.4), rind: tone(130, 0.44, 0.5), inside: 'herbs' },
      smoked: { cut: tone(36, 0.72, 0.74), rind: tone(20, 0.36, 0.28), inside: 'holes' },
    };

    const street = single ? lerpColor(ink, bg, night ? 0.75 : 0.18) : near(look, pick([212, 340, 168], hueRoll), night ? 0.2 : 0.34);
    pen.flat(street, -halfX, -halfY, halfX * 2, halfY * 2);
    // A tablecloth with broad checks
    const lot = 2;
    const [dx, dy] = iso((slideX - 0.5) * lot, (slideY - 0.5) * lot);
    const check = lot / 2;
    const reach = Math.ceil((halfX / ACROSS + halfY * 2) / check / 2) + 3;
    const paler = lerpColor(street, night ? pale : single ? pale : near(look, 40, 0.8), 0.13);
    for (let a = -reach; a <= reach; a++) for (let b = -reach; b <= reach; b++) {
      if (wrap(a + b, 2)) continue;
      const [x, y] = iso(a * check, b * check);
      if (Math.abs(x + dx) > halfX + 1.6 || Math.abs(y + dy) > halfY + 1.1) continue;
      const at = (i: number, j: number): Dot => {
        const [px, py] = iso((a + i) * check, (b + j) * check);
        return [px + dx, py + dy];
      };
      pen.facet(paler, at(-0.5, -0.5), at(0.5, -0.5), at(0.5, 0.5), at(-0.5, 0.5));
    }

    const lots = Math.ceil((halfX / ACROSS + halfY * 2) / lot / 2) + 3;
    for (let s = -lots * 2; s <= lots * 2; s++) for (let i = Math.max(-lots, s - lots); i <= Math.min(lots, s + lots); i++) {
      const j = s - i;
      const [ix, iy] = iso(i * lot, j * lot);
      const [x, y] = [ix + dx, iy + dy];
      if (Math.abs(x) > halfX + 1.5 || y > halfY + 2.1 || y < -halfY - 1.2) continue;
      const own = place(5, i, j);
      const many = rolls(own, 110);
      const people = forkRand(own);
      const town: Town = {
        look,
        holes,
        roll: (index) => many[wrap(index, 110)],
        life: (index) => many[wrap(index * 7 + 3, 110)] < townLife * 1.1,
        mouse: (hue, change = {}) => {
          const wear = wearOf(look, people, street, look.brights.map((color) => toned(look, color, night ? 0.66 : 0.62)));
          if (hue && !single) wear.top = near(look, hue, night ? 0.64 : 0.6);
          if (wear.legs === 'bare') wear.legs = 'trousers';
          const beast = asBeast(look, { ...wear, ...change }, 'mouse', people());
          return { ...beast, low: distinct(beast.top, [wear.low, pale, ink], 70) };
        },
      };
      const size = 0.55 + wedgeSize * 0.45;
      pen.facet(withAlpha(ink, night ? 0.4 : 0.26), [x - 0.9 * size, y + 0.1], [x, y - 0.5 * size], [x + 1.3 * size, y + 0.14], [x + 0.32, y + 0.7 * size]);
      // Each quarter of four by three lots has every house once
      const order = shuffled(LOTS.map((_, k) => k), place(6, Math.floor(i / 4), Math.floor(j / 3)));
      const number = wrap(i, 4) * 3 + wrap(j, 3);
      pen.at(x, y, size, (p) => LOTS[order[number]](p, kinds, town));
    }
    ctx.restore();
  },
};
