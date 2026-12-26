import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'potSize', label: 'Pot Size', min: 0.75, max: 1.12, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'faces', label: 'Faces', min: 0.2, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pottery', label: 'Pottery Work', min: 0.1, max: 1, step: 0.05, defaultValue: 0.8 },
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

/** The far half of a figure that is only a few pixels tall needs no fingers. */
function drawTinyPerson(pen: Pen, wear: Wear, { hip, neck, hands, feet }: Pose) {
  const { skin, top, low, hair, hat, hatColor, shoe } = wear;
  for (const foot of feet) pen.line(wear.legs === 'bare' ? skin : low, 0.1, hip, foot);
  for (const foot of feet) pen.disc(shoe, foot[0], foot[1], 0.06, 0.04);
  for (const hand of hands) pen.line(top, 0.075, [neck[0], neck[1] + 0.06], hand);
  pen.line(top, 0.17, [neck[0], neck[1] + 0.08], hip);
  const [x, y] = [neck[0] + (neck[0] - hip[0]) * 0.3, neck[1] - 0.12];
  pen.disc(hair, x, y - 0.02, 0.125);
  pen.disc(skin, x, y + 0.02, 0.1);
  if (hat !== 'none') pen.flat(hatColor, x - 0.13, y - 0.13, 0.26, 0.09, 0.04);
}

const POSES = {
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.98], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  walk: { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[-0.18, -0.5], [0.2, -0.52]], feet: [[-0.16, -0.02], [0.15, 0]] },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.3, -0.84]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  up: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.06, -1.09], [0.2, -1.05]], feet: [[-0.09, 0], [0.09, 0]], nod: -0.25 },
  hold: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[0.23, -0.6], [0.24, -0.56]], feet: [[-0.09, 0], [0.09, 0]], arms: [-1, -1] },
  push: { hip: [-0.08, -0.45], neck: [0.09, -0.74], hands: [[0.33, -0.6], [0.35, -0.55]], feet: [[-0.3, 0], [0.02, 0]], arms: [-1, -1] },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.2, -0.98], [0.21, -0.8]], feet: [[0.1, -0.14], [0.02, 0]] },
  /** The seat is at y = 0 */
  sit: { hip: [0, -0.06], neck: [-0.02, -0.38], hands: [[0.2, -0.16], [0.21, -0.12]], feet: [[0.24, 0.36], [0.27, 0.38]], arms: [-1, -1] },
  /** Sits on the ground with the legs stretched out */
  ground: { hip: [0, -0.07], neck: [-0.06, -0.39], hands: [[0.16, -0.2], [0.18, -0.15]], feet: [[0.42, -0.03], [0.44, 0]], arms: [-1, -1] },
  kneel: { hip: [-0.06, -0.24], neck: [0.08, -0.54], hands: [[0.3, -0.24], [0.33, -0.2]], feet: [[-0.2, -0.02], [0.14, 0]], arms: [-1, -1], nod: 0.25 },
  crouch: { hip: [-0.1, -0.16], neck: [0.08, -0.44], hands: [[0.28, -0.12], [0.32, -0.1]], feet: [[-0.04, 0], [0.06, 0]], arms: [-1, -1], nod: 0.3 },
} satisfies Record<string, Pose>;

const person = (pen: Pen, x: number, y: number, size: number, wear: Wear, pose: Pose, mirror = false, extra?: Extras, turn = 0) =>
  pen.at(x, y, size, (p) => (p.pixel < 17 ? drawTinyPerson(p, wear, pose) : drawPerson(p, wear, pose, extra)), turn, mirror, 0.045);

/** The drawing plane of a pattern: the middle of the canvas is its origin. */
function stage(ctx: Ctx, options: PatternOptions, look: Look, share: number, smallest: number, granularity: number, rim: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

// ── Pots with opinions. A pot stands on y = 0, and the light comes from the left. ─────────

/** Half the width of a pot at some heights, from the rim down to the foot */
type Profile = readonly (readonly [y: number, wide: number])[];

interface Clay {
  pen: Pen;
  look: Look;
  clay: string;
  glaze: string;
  second: string;
  /** Pattern of the glaze, 0 to 6 */
  kind: number;
  face: boolean;
}

type Mind = 'proud' | 'cry' | 'kiss' | 'wise' | 'glad' | 'sing' | 'angry' | 'sleep' | 'sly';

const bodyOf = (profile: Profile) => (c: Ctx) => {
  const right = profile.map(([y, w]): Dot => [w, y]);
  const all = [...right, ...right.map(([x, y]): Dot => [-x, y]).reverse()];
  c.moveTo(...all[0]);
  for (let i = 1; i < all.length; i++) {
    const turn = i === right.length;
    if (turn) c.lineTo(...all[i]);
    else {
      const [a, b] = [all[i - 1], all[i]];
      c.bezierCurveTo(a[0], (a[1] + b[1]) / 2, b[0], (a[1] + b[1]) / 2, b[0], b[1]);
    }
  }
  c.closePath();
};

const widthAt = (profile: Profile, y: number) => {
  const i = Math.max(1, profile.findIndex(([py]) => py >= y));
  const [[y0, w0], [y1, w1]] = [profile[i - 1], profile[i]];
  return mix(w0, w1, Math.max(0, Math.min(1, (y - y0) / (y1 - y0))));
};

/** Three clear tones and a bold glaze round the upper half */
function vessel({ pen, look, clay, glaze, second, kind }: Clay, profile: Profile, { inside = true }: { inside?: boolean } = {}) {
  const trace = bodyOf(profile);
  const [top, rim] = profile[0];
  const wide = Math.max(...profile.map(([, w]) => w));
  const tall = -top;
  pen.form(clay, trace);
  pen.clip(trace, () => {
    const edge = top + tall * 0.34;
    const drips = (c: Ctx) => {
      c.moveTo(-wide - 0.1, top - 0.1);
      c.lineTo(wide + 0.1, top - 0.1);
      c.lineTo(wide + 0.1, edge);
      for (let i = 5; i > 0; i--) c.quadraticCurveTo((((i - 0.5) / 5) * 2 - 1) * (wide + 0.1), edge + (i % 2 ? 0.11 : -0.04) * (kind === 0 ? 1.6 : 1), (((i - 1) / 5) * 2 - 1) * (wide + 0.1), edge);
      c.closePath();
    };
    if (kind < 3) pen.form(glaze, drips, 0);
    if (kind === 1) for (let i = -4; i < 5; i++) pen.disc(second, i * 0.1, top + tall * 0.2, 0.026);
    if (kind === 2) pen.flat(second, -wide - 0.1, -tall * 0.14, wide * 2 + 0.2, tall * 0.07);
    if (kind === 3) for (const y of [0.88, 0.76, 0.12]) pen.flat(y === 0.76 ? second : glaze, -wide - 0.1, -tall * y, wide * 2 + 0.2, tall * 0.08);
    if (kind === 4) {
      pen.flat(glaze, -wide - 0.1, top + tall * 0.08, wide * 2 + 0.2, tall * 0.24);
      pen.line(second, 0.026, ...Array.from({ length: 15 }, (_, i): Dot => [(i - 7) * 0.07, top + tall * (i % 2 ? 0.14 : 0.27)]));
    }
    if (kind === 5) {
      pen.flat(glaze, -wide - 0.1, -tall * 0.24, wide * 2 + 0.2, tall * 0.3);
      for (let i = -4; i < 5; i++) pen.disc(second, i * 0.115, -tall * 0.1, 0.032);
    }
    if (kind === 6) {
      pen.flat(glaze, -wide - 0.1, top, wide * 2 + 0.2, tall + 0.1);
      pen.flat(second, -wide - 0.1, top + tall * 0.2, wide * 2 + 0.2, tall * 0.05);
      pen.flat(second, -wide - 0.1, -tall * 0.1, wide * 2 + 0.2, tall * 0.05);
    }
    // The dark side follows the outline
    pen.form(withAlpha(look.ink, 0.2), (c) => {
      const steps = 14;
      for (let i = 0; i <= steps; i++) c.lineTo(widthAt(profile, top + (tall * i) / steps) * 0.5, top + (tall * i) / steps);
      c.lineTo(wide + 0.2, 0.1);
      c.lineTo(wide + 0.2, top - 0.1);
      c.closePath();
    }, 0);
    pen.curve(withAlpha(look.pale, 0.62), 0.036, [0.3, 0.42, 0.56, 0.68].map((t): Dot => [-widthAt(profile, top + tall * t) * 0.76, top + tall * t]));
  });
  if (inside) {
    pen.ball(light(look, clay, 0.2), 0, top, rim, rim * 0.26);
    pen.disc(deep(look, clay, 0.62), 0, top + rim * 0.03, rim * 0.78, rim * 0.17);
  }
}

/** Eyes, a modelled nose and a mouth. `s` is half of the width of the face. */
function visage({ pen, look, clay, kind, glaze, face }: Clay, x: number, y: number, s: number, mind: Mind, nose = 1) {
  if (!face) return;
  const skin = kind === 6 ? glaze : clay;
  const mark = contrastingColor(skin, [look.ink, look.pale]);
  pen.at(x, y, s, (p) => {
    const lid = deep(look, skin, 0.25);
    for (const side of [-1, 1]) {
      const ex = side * 0.46;
      if (mind === 'sleep' || mind === 'kiss' || mind === 'sing') p.arc(mark, 0.1, ex, -0.12, 0.2, mind === 'sing' ? Math.PI + 0.2 : 0.2, mind === 'sing' ? TAU - 0.2 : Math.PI - 0.2);
      else {
        // Almond eyes under a heavy lid
        p.blob(look.pale, [[ex - 0.24, -0.06], [ex, -0.24], [ex + 0.24, -0.06], [ex, 0.08]], 0.06);
        p.disc(look.ink, ex + (mind === 'sly' ? 0.09 : 0.02), -0.06, 0.09, 0.12);
        p.stroke(mark, 0.1, (c) => {
          c.moveTo(ex - 0.26, -0.06 + (mind === 'cry' ? side * -0.05 : 0));
          c.quadraticCurveTo(ex, mind === 'proud' ? -0.16 : -0.28, ex + 0.26, -0.06 + (mind === 'cry' ? side * 0.05 : 0));
        });
      }
      const [inner, outer] = mind === 'angry' ? [-0.28, -0.5] : mind === 'cry' ? [-0.52, -0.34] : [-0.42, -0.46];
      p.curve(mark, mind === 'wise' ? 0.17 : 0.11, [[ex - side * 0.22, inner], [ex, Math.min(inner, outer) - 0.05], [ex + side * 0.26, outer]]);
    }
    // The nose stands out, so it has a lit and a dark side
    const n = nose;
    p.blob(lid, [[-0.02, -0.18], [0.12 * n, 0.12 * n], [0.24 * n, 0.3 * n], [0.02, 0.42 * n], [-0.2 * n, 0.3 * n], [-0.09 * n, 0.08]], 0.06);
    p.blob(light(look, skin, 0.24), [[-0.04, -0.14], [0.03 * n, 0.1 * n], [0.06 * n, 0.3 * n], [-0.06, 0.36 * n], [-0.16 * n, 0.27 * n], [-0.07 * n, 0.08]], 0);
    const my = 0.42 * n + 0.22;
    if (mind === 'glad' || mind === 'proud' || mind === 'sly') p.arc(mark, 0.1, mind === 'sly' ? 0.1 : 0, my - 0.2, mind === 'proud' ? 0.24 : 0.34, 0.35, Math.PI - 0.35);
    else if (mind === 'sing') p.disc(mark, 0, my + 0.08, 0.17, 0.23);
    else if (mind === 'angry') p.line(mark, 0.1, [-0.28, my + 0.06], [-0.1, my], [0.1, my + 0.08], [0.28, my]);
    else if (mind === 'cry') p.arc(mark, 0.1, 0, my + 0.26, 0.24, Math.PI + 0.35, TAU - 0.35);
    else if (mind === 'sleep' || mind === 'wise') p.line(mark, 0.09, [-0.16, my + 0.02], [0.16, my + 0.02]);
  }, 0, false, 0.05);
}

/** A handle at the side, like an ear or an arm on the hip */
function handle({ pen, look, clay }: Clay, side: number, x: number, y0: number, y1: number, out = 0.13) {
  pen.limb(side < 0 ? light(look, clay, 0.12) : deep(look, clay, 0.14), [[side * x, y0], [side * (x + out), y0 + (y1 - y0) * 0.12], [side * (x + out * 0.9), y0 + (y1 - y0) * 0.62], [side * x * 0.94, y1]], [0.032, 0.03, 0.028, 0.03]);
}

const JUG: Profile = [[-0.78, 0.14], [-0.68, 0.12], [-0.38, 0.27], [-0.14, 0.24], [0, 0.15]];
const ROUND: Profile = [[-0.6, 0.17], [-0.54, 0.15], [-0.3, 0.32], [-0.1, 0.27], [0, 0.17]];
const SMALL: Profile = [[-0.38, 0.12], [-0.34, 0.11], [-0.18, 0.2], [-0.05, 0.17], [0, 0.12]];
const TALL: Profile = [[-0.92, 0.16], [-0.84, 0.1], [-0.52, 0.22], [-0.24, 0.19], [0, 0.13]];
const BOWL: Profile = [[-0.36, 0.36], [-0.24, 0.34], [-0.06, 0.2], [0, 0.17]];
const SQUAT: Profile = [[-0.5, 0.24], [-0.44, 0.23], [-0.24, 0.31], [-0.06, 0.28], [0, 0.22]];

const POTS: readonly ((pot: Clay) => void)[] = [
  (pot) => { // Proud of the nose
    handle(pot, -1, 0.13, -0.66, -0.3, 0.16);
    vessel(pot, JUG);
    visage(pot, 0.02, -0.4, 0.21, 'proud', 1.75);
  },
  (pot) => { // Cries water
    const { pen, look, face } = pot;
    const water = near(look, 205, 0.66);
    if (face) pen.blob(water, [[-0.36, 0.0], [-0.12, -0.03], [0.2, -0.03], [0.4, 0.01], [0.16, 0.04], [-0.2, 0.04]]);
    vessel(pot, SMALL);
    visage(pot, 0, -0.21, 0.15, 'cry', 0.7);
    if (face) for (const s of [-1, 1]) pen.limb(water, [[s * 0.075, -0.2], [s * 0.13, -0.16], [s * 0.19, -0.08], [s * 0.21, 0.0]], [0.012, 0.016, 0.018, 0.022]);
  },
  (pot) => { // Fired like that
    const { pen, face } = pot;
    for (const s of [-1, 1]) pen.at(s * 0.215, 0, 0.86, (p) => {
      const one = { ...pot, pen: p, glaze: s < 0 ? pot.glaze : pot.second, second: s < 0 ? pot.second : pot.glaze };
      vessel(one, [[-0.68, 0.14], [-0.6, 0.12], [-0.34, 0.25], [-0.1, 0.2], [0, 0.15]]);
      visage(one, -s * 0.1, -0.35, 0.15, 'kiss', 0.6);
      if (face) p.blob(near(p.look, 4, 0.5), [[-s * 0.2, -0.28], [-s * 0.26, -0.27], [-s * 0.25, -0.21], [-s * 0.19, -0.2]], 0.014);
    });
    if (face) for (const [x, y, r] of [[0, -0.7, 0.055], [0.1, -0.84, 0.04]]) pen.form(near(pen.look, 4, 0.52), (c) => {
      c.moveTo(x, y + r);
      c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.5);
      c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
    });
  },
  (pot) => { // Cracked, and the wisest
    const { pen, look } = pot;
    handle(pot, 1, 0.24, -0.46, -0.16);
    vessel(pot, ROUND);
    for (const crack of [[[-0.12, -0.6], [-0.07, -0.5], [-0.13, -0.44], [-0.1, -0.39]], [[0.17, -0.02], [0.13, -0.12], [0.19, -0.18], [0.15, -0.25]], [[0.13, -0.12], [0.08, -0.15]]] as Dot[][]) pen.line(look.ink, 0.017, ...crack);
    pen.facet(look.ink, [0.05, -0.645], [0.14, -0.63], [0.09, -0.55]);
    visage(pot, 0, -0.31, 0.21, 'wise');
    if (pot.face) for (const s of [-1, 1]) pen.arc(near(look, 45, 0.6), 0.02, s * 0.1, -0.325, 0.082, 0, TAU);
  },
  (pot) => { // A plant as hair
    const { pen, look } = pot;
    const leaf = near(look, 125, 0.46);
    for (const [x, y] of [[-0.3, -0.72], [-0.17, -0.88], [0.0, -0.95], [0.17, -0.88], [0.3, -0.72]]) pen.blob(leaf, [[0, -0.46], [x * 0.5 - 0.055, (y - 0.46) / 2], [x, y], [x * 0.5 + 0.055, (y - 0.46) / 2]]);
    for (const [x, y] of [[-0.36, -0.55], [0.36, -0.55]]) pen.blob(light(look, leaf, 0.22), [[0, -0.47], [x * 0.55, -0.62], [x, y + 0.12], [x * 0.5, -0.5]]);
    vessel(pot, SQUAT);
    visage(pot, 0, -0.25, 0.21, 'glad');
  },
  (pot) => { // A bowl full of fruit
    const { pen, look } = pot;
    for (const [x, y, hue, r] of [[-0.17, -0.42, 6, 0.12], [0.16, -0.43, 45, 0.12], [0, -0.47, 100, 0.13], [-0.03, -0.37, 28, 0.1]]) {
      pen.ball(near(look, hue, 0.56), x, y, r);
      pen.disc(withAlpha(look.pale, 0.6), x - r * 0.35, y - r * 0.4, r * 0.18);
    }
    vessel(pot, BOWL, { inside: false });
    visage(pot, 0, -0.17, 0.19, 'glad', 0.8);
  },
  (pot) => { // Sings, with both arms on the hips
    handle(pot, -1, 0.15, -0.66, -0.36, 0.15);
    handle(pot, 1, 0.15, -0.66, -0.36, 0.15);
    vessel(pot, TALL);
    visage(pot, 0, -0.5, 0.18, 'sing');
    if (pot.face) note(pot, 0.33, -0.84);
  },
  (pot) => { // Steam comes out
    const { pen, look, clay } = pot;
    pen.limb(clay, [[0.2, -0.16], [0.36, -0.24], [0.42, -0.42]], [0.06, 0.042, 0.03]);
    handle(pot, -1, 0.26, -0.38, -0.12, 0.13);
    vessel(pot, [[-0.42, 0.13], [-0.4, 0.15], [-0.22, 0.3], [-0.06, 0.25], [0, 0.17]], { inside: false });
    pen.form(light(look, clay, 0.15), (c) => {
      c.moveTo(-0.15, -0.41);
      c.quadraticCurveTo(0, -0.58, 0.15, -0.41);
      c.closePath();
    });
    pen.ball(pot.glaze, 0, -0.52, 0.035);
    visage(pot, 0, -0.23, 0.19, 'angry', 0.9);
    if (pot.face) for (const [x, y, r] of [[0.44, -0.52, 0.035], [0.5, -0.6, 0.05], [0.44, -0.71, 0.06]]) pen.ball(light(look, look.bg, 0.6), x, y, r);
  },
  (pot) => { // Lifts the lid
    const { pen, look, clay } = pot;
    vessel(pot, SQUAT);
    visage(pot, 0, -0.25, 0.21, 'sly');
    pen.limb(clay, [[0.28, -0.3], [0.42, -0.42], [0.33, -0.6]], [0.03, 0.028, 0.03]);
    pen.limb(clay, [[-0.28, -0.3], [-0.38, -0.2], [-0.3, -0.1]], [0.03, 0.028, 0.03]);
    pen.at(0.12, -0.64, 1, (p) => {
      p.form(pot.kind === 6 ? pot.glaze : light(look, clay, 0.12), (c) => {
        c.moveTo(-0.27, 0);
        c.quadraticCurveTo(0, -0.24, 0.27, 0);
        c.closePath();
      });
      p.ball(pot.second, 0, -0.14, 0.045);
    }, 0.24);
  },
  (pot) => { // The gentleman with the moustache
    const { pen, look } = pot;
    handle(pot, -1, 0.11, -0.8, -0.5, 0.17);
    handle(pot, 1, 0.11, -0.8, -0.5, 0.17);
    vessel(pot, [[-0.95, 0.15], [-0.88, 0.09], [-0.74, 0.1], [-0.5, 0.26], [-0.2, 0.17], [-0.06, 0.09], [0, 0.13]]);
    visage(pot, 0, -0.49, 0.2, 'proud', 0.9);
    if (pot.face) for (const s of [-1, 1]) pen.blob(look.ink, [[0, -0.4], [s * 0.09, -0.4], [s * 0.18, -0.44], [s * 0.1, -0.345]], 0);
  },
  (pot) => { // Three cups, asleep
    [[0, 0, 1], [0.03, -0.27, 0.92], [-0.02, -0.52, 0.84]].forEach(([x, y, s], i) => pot.pen.at(x, y, s, (p) => {
      const cup = { ...pot, pen: p, kind: wrap(pot.kind + i * 2, 7), glaze: i % 2 ? pot.second : pot.glaze, second: i % 2 ? pot.glaze : pot.second };
      p.stroke(deep(pot.look, pot.clay, 0.72), 0.066, (c) => c.arc(0.19, -0.16, 0.08, -1.4, 1.4));
      p.stroke(pot.clay, 0.04, (c) => c.arc(0.19, -0.16, 0.08, -1.4, 1.4));
      vessel(cup, [[-0.3, 0.2], [-0.14, 0.19], [0, 0.13]], { inside: i === 2 });
      visage(cup, 0, -0.15, 0.13, 'sleep', 0.7);
    }));
  },
  (pot) => { // Somebody has moved in
    const { pen, look } = pot;
    const fur = near(look, 28, 0.55);
    pen.at(0, -0.68, 0.14, (p) => {
      for (const s of [-1, 1]) p.poly(fur, [[s * 0.95, -0.2], [s * 0.85, -1.3], [s * 0.15, -0.85]]);
      p.ball(fur, 0, 0, 1, 0.86);
      for (const s of [-1, 1]) p.disc(look.ink, s * 0.4, -0.1, 0.13, 0.2);
      p.disc(near(look, 4, 0.5), 0, 0.16, 0.13, 0.09);
      p.arc(look.ink, 0.09, 0, 0.26, 0.2, 0.3, Math.PI - 0.3);
    }, 0, false, 0.1);
    vessel(pot, ROUND, { inside: false });
    pen.form(light(look, pot.clay, 0.2), (c) => {
      c.ellipse(0, -0.6, 0.18, 0.045, 0, 0, Math.PI);
      c.ellipse(0, -0.6, 0.18, 0.02, 0, Math.PI, 0, true);
    });
    for (const s of [-1, 1]) pen.ball(fur, s * 0.09, -0.585, 0.04, 0.03);
    visage(pot, 0, -0.29, 0.21, 'sly');
  },
];

function note({ pen, look }: Clay, x: number, y: number) {
  const mark = look.night ? look.pale : look.ink;
  pen.disc(mark, x, y, 0.036, 0.028, -0.3);
  pen.curve(mark, 0.018, [[x + 0.032, y - 0.01], [x + 0.032, y - 0.15], [x + 0.1, y - 0.11]]);
}

interface Shop extends Clay {
  potter: (x: number, y: number, k: number, pose: Pose, mirror?: boolean, held?: (pen: Pen) => void) => void;
}

/** The potters at their work */
const WORK: readonly ((shop: Shop) => void)[] = [
  (shop) => { // At the wheel
    const { pen, look, clay } = shop;
    const wood = near(look, 28, 0.36);
    shop.potter(-0.42, -0.36, 0, { ...POSES.sit, hands: [[0.27, -0.3], [0.3, -0.24]], neck: [0.05, -0.37], nod: 0.2 });
    pen.box(wood, -0.6, -0.33, 0.3, 0.05, 0.02);
    for (const x of [-0.57, -0.36]) pen.box(wood, x, -0.28, 0.03, 0.28);
    pen.box(wood, 0.14, -0.34, 0.06, 0.34);
    pen.ball(deep(look, wood, 0.2), 0.17, -0.05, 0.26, 0.06);
    pen.ball(light(look, wood, 0.3), 0.17, -0.36, 0.25, 0.055);
    pen.at(0.17, -0.37, 0.82, (p) => {
      const wet = { ...shop, pen: p, kind: 9, clay: light(look, clay, 0.14) };
      vessel(wet, [[-0.44, 0.15], [-0.36, 0.13], [-0.18, 0.24], [0, 0.16]]);
      visage(wet, 0, -0.19, 0.16, 'glad', 0.8);
    });
    for (const s of [-1, 1]) pen.arc(look.night ? look.pale : look.ink, 0.014, 0.17, -0.36, 0.33, s < 0 ? 2.8 : -0.2, s < 0 ? 3.4 : 0.4);
  },
  (shop) => { // The kiln hums
    const { pen, look, face } = shop;
    const brick = near(look, 16, 0.44);
    pen.box(brick, 0.13, -1.12, 0.17, 0.4, 0.02);
    const dome = (c: Ctx) => {
      c.moveTo(-0.5, 0);
      c.bezierCurveTo(-0.55, -1.18, 0.55, -1.18, 0.5, 0);
      c.closePath();
    };
    pen.form(brick, dome);
    pen.clip(dome, () => {
      for (let j = 0; j < 8; j++) {
        pen.line(deep(look, brick, 0.3), 0.012, [-0.6, -j * 0.12], [0.6, -j * 0.12]);
        for (let i = -4; i < 5; i++) pen.line(deep(look, brick, 0.3), 0.012, [i * 0.2 + (j % 2) * 0.1, -j * 0.12], [i * 0.2 + (j % 2) * 0.1, -j * 0.12 - 0.12]);
      }
      pen.facet(withAlpha(look.ink, 0.2), [0.24, -1], [0.7, -1], [0.7, 0.1], [0.3, 0.1]);
    });
    pen.form(deep(look, brick, 0.8), (c) => {
      c.moveTo(-0.21, 0);
      c.lineTo(-0.21, -0.2);
      c.quadraticCurveTo(0, -0.42, 0.21, -0.2);
      c.lineTo(0.21, 0);
      c.closePath();
    });
    for (const [x, h, hue] of [[-0.09, 0.2, 20], [0.08, 0.22, 20], [0, 0.28, 45]]) pen.blob(near(look, hue, 0.64), [[x - 0.07, 0], [x - 0.06, -h * 0.45], [x, -h], [x + 0.06, -h * 0.45], [x + 0.07, 0]], 0);
    if (face) {
      for (const s of [-1, 1]) {
        pen.arc(look.ink, 0.034, s * 0.17, -0.53, 0.065, 0.2, Math.PI - 0.2);
        pen.disc(near(look, 6, 0.6), s * 0.31, -0.43, 0.055, 0.035);
      }
      note(shop, -0.42, -1.0);
      note(shop, 0.45, -0.9);
    }
    shop.potter(0.78, 0, 0, { ...POSES.hold, hands: [[0.2, -0.56], [0.22, -0.52]] }, true, (h) => {
      h.at(0.09, 0.06, 0.5, (p) => {
        const one = { ...shop, pen: p };
        vessel(one, SMALL);
        visage(one, 0, -0.2, 0.15, 'cry');
      });
    });
  },
  (shop) => { // A face is painted on
    const { pen, look } = shop;
    const wood = near(look, 28, 0.36);
    pen.box(wood, 0.0, -0.32, 0.52, 0.06, 0.02);
    for (const x of [0.05, 0.43]) pen.box(wood, x, -0.26, 0.04, 0.26);
    pen.at(0.27, -0.32, 0.86, (p) => {
      const one = { ...shop, pen: p, kind: 3 };
      vessel(one, SQUAT);
      visage(one, 0, -0.24, 0.2, 'sly');
    });
    shop.potter(-0.26, 0, 0, { ...POSES.hold, hands: [[0.12, -0.5], [0.27, -0.64]], nod: 0.05 }, false, (h) => {
      h.line(look.ink, 0.022, [-0.04, -0.03], [0.1, 0.06]);
      h.disc(shop.glaze, 0.11, 0.07, 0.025);
    });
  },
  (shop) => { // Carries the tallest one
    const { pen } = shop;
    shop.potter(0, 0, 0, { ...POSES.walk, hands: [[0.17, -0.52], [0.21, -0.4]], nod: -0.1 });
    pen.at(0.25, -0.34, 0.72, (p) => {
      const one = { ...shop, pen: p };
      vessel(one, TALL);
      visage(one, 0, -0.5, 0.18, 'glad');
    }, 0.12);
  },
];

// scheme-mode: semantic — bg for the wall, warm tones for clay, foregrounds for glazes and clothes
export const clayPotFaces: PatternGenerator = {
  name: 'clay-pot-faces',
  displayName: 'Clay Pot Faces',
  description:
    'The potter has given each pot a face, and now they have opinions: a jug is proud of its nose, a small one cries water, two kiss and were fired like that, a cracked one is the wisest, one wears a plant as hair, and the kiln hums a song.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const potSize = getParam(options, paramDefs, 'potSize');
    const faces = getParam(options, paramDefs, 'faces');
    const pottery = getParam(options, paramDefs, 'pottery');
    const look = lookOf(bg, fgColors);
    const { brights, ink, pale, night, single } = look;
    const [slideX, slideY, firstPot, firstWork] = rolls(forkRand(rand), 4);
    const placeAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    const { pen, halfX, halfY } = stage(ctx, options, look, 0.33, 78, getParam(options, paramDefs, 'granularity'), 0.014);
    const wall = night ? toned(look, bg, 0.08) : lerpColor(bg, pale, 0.2);
    const wood = near(look, 28, night ? 0.4 : 0.56);
    const glazes = brights.map((color) => toned(look, color, single ? (night ? 0.5 : 0.36) : 0.5));
    // Terracotta, ochre, red clay and a pale one
    const clays = single ? [0.8, 0.66, 0.88, 0.72].map((step) => lerpColor(ink, pale, step)) : [[18, 0.62], [38, 0.74], [10, 0.52], [30, 0.82]].map(([hue, step]) => near(look, hue, step));
    pen.flat(wall, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);

    const [across, down] = [0.92, 1.36];
    const [ox, oy] = [(slideX - 0.5) * across, 0.5 + (slideY - 0.5) * down * 0.6];
    for (let row = Math.floor((-halfY - oy) / down) - 1; row * down + oy < halfY + 1.3; row++) {
      const y = oy + row * down;
      // A shelf, and its shadow on the wall
      pen.flat(lerpColor(wall, ink, night ? 0.3 : 0.12), -halfX - 1, y + 0.08, halfX * 2 + 2, 0.12);
      pen.flat(light(look, wood, 0.25), -halfX - 1, y - 0.03, halfX * 2 + 2, 0.06);
      pen.flat(wood, -halfX - 1, y + 0.03, halfX * 2 + 2, 0.08);
      pen.flat(deep(look, wood, 0.6), -halfX - 1, y + 0.1, halfX * 2 + 2, 0.014);
      for (let i = Math.floor((-halfX - ox) / 1.84) - 1; ox + i * 1.84 < halfX + 1; i++) {
        const x = ox + (i + (wrap(row, 2) ? 0.5 : 0)) * 1.84 + 0.46;
        pen.poly(deep(look, wood, 0.18), [[x - 0.05, y + 0.11], [x + 0.05, y + 0.11], [x + 0.02, y + 0.27], [x - 0.02, y + 0.27]], 0.012);
      }
      for (let col = Math.floor((-halfX - ox) / across) - 2; col * across + ox < halfX + across; col++) {
        const [dx, tint, second, glazed, earth, busy, side] = rolls(placeAt(row, col), 7);
        // Every fifth place has room for two
        const wide = wrap(col + row * 2, 5);
        if (wide === 1) continue;
        const x = ox + (col + (wide === 0 ? 0.5 : 0)) * across + (dx - 0.5) * 0.05;
        if (Math.abs(x) > halfX + 1.2) continue;
        const glaze = glazes[Math.floor(tint * glazes.length)];
        const clay = clays[Math.floor(earth * clays.length)];
        const pot: Clay = {
          pen,
          look,
          clay,
          glaze: distinct(clay, [glaze, ...glazes, pale, ink], 70),
          second: distinct(glaze, [second < 0.5 ? pale : glazes[Math.floor(second * glazes.length)], pale, ink], 80),
          kind: Math.floor(glazed * 7),
          face: busy < faces,
        };
        const order = col * 5 + row * 7;
        pen.at(x, y - 0.03, potSize, (p) => {
          if (wide === 0 && side < pottery) WORK[wrap(Math.floor((col + row * 2) / 5) + row + Math.floor(firstWork * WORK.length), WORK.length)]({
            ...pot,
            pen: p,
            potter: (px, py, k, pose, mirror = false, held) => {
              const wear = { ...wearOf(look, crowdAt(row, col, k), wall, glazes), sleeve: 0.45 };
              const apron = distinct(wear.top, [pale, ...clays, ink], 70);
              person(p, px, py, 0.94, wear, pose, mirror, {
                chest: (c) => c.box(apron, pose.face === 0 ? -0.06 : -0.03, 0.09, 0.12, 0.27, 0.02, 0.02),
                ...(held ? { held: [null, held] as const } : {}),
              });
            },
          });
          else if (wide === 0) for (const s of [-1, 1]) p.at(s * 0.42, 0, 1, (q) => POTS[wrap(order + (s < 0 ? 0 : 1) + Math.floor(firstPot * POTS.length), POTS.length)]({ ...pot, pen: q, kind: wrap(pot.kind + s, 7) }));
          else POTS[wrap(order + Math.floor(firstPot * POTS.length), POTS.length)]({ ...pot, pen: p });
        }, 0, false);
      }
    }
    ctx.restore();
  },
};
