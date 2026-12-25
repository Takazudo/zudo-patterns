import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cheeseSize', label: 'Cheese Size', min: 0.7, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'steepness', label: 'Steepness', min: 8, max: 36, step: 1, defaultValue: 24 },
  { type: 'slider', key: 'runners', label: 'Runners', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Cheeses, with a radius of one ─────────

interface Cheese {
  /** The edge, and the round face */
  rind: string;
  face: string;
  /** What spins on the face */
  marks?: (pen: Pen) => void;
  /** What stays on the edge */
  edge?: (pen: Pen) => void;
  /** Another shape than a wheel */
  whole?: (pen: Pen) => void;
}

function cheeseKinds(look: Look): readonly Cheese[] {
  const { ink, pale } = look;
  const butter = near(look, 46, 0.8);
  const cream = lerpColor(pale, butter, look.single ? 0.15 : 0.3);
  const orange = near(look, 26, 0.6);
  const wax = near(look, 4, 0.44);
  const leaf = near(look, 125, 0.42);
  const blue = near(look, 215, 0.4);
  const brown = near(look, 24, 0.36);
  const ash = lerpColor(ink, pale, 0.14);
  const wedge = (pen: Pen, inside: string, from: number, wide: number) => {
    pen.form(inside, (c) => {
      c.moveTo(0, 0);
      c.arc(0, 0, 0.94, from, from + wide);
      c.closePath();
    }, 0.07);
    pen.line(deep(look, inside, 0.22), 0.06, polar(0.12, from + 0.16), polar(0.82, from + 0.16));
  };
  const holes: Cheese = { rind: deep(look, butter, 0.24), face: butter, marks: (p) => {
      for (const [x, y, r] of [[-0.42, -0.36, 0.22], [0.34, -0.46, 0.15], [0.46, 0.18, 0.24], [-0.14, 0.12, 0.13], [-0.4, 0.46, 0.18], [0.12, 0.62, 0.12], [-0.72, 0.08, 0.1]]) {
        p.disc(deep(look, butter, 0.42), x, y, r);
        p.disc(deep(look, butter, 0.16), x + r * 0.16, y + r * 0.2, r * 0.76);
      }
    } };
  return [
    holes,
    { rind: deep(look, wax, 0.25), face: wax, marks: (p) => {
      p.disc(light(look, wax, 0.4), -0.42, -0.5, 0.3, 0.14, -0.7);
      wedge(p, butter, 0.2, 0.95);
    } },
    { rind: lerpColor(blue, pale, 0.45), face: cream, marks: (p) => {
      for (const [x, y, a] of [[-0.5, -0.3, 0.4], [0.1, -0.56, 1.9], [0.5, -0.1, 0.9], [-0.1, 0.06, 2.6], [-0.44, 0.44, 1.2], [0.3, 0.5, 0.1]]) {
        p.limb(blue, [polar(0.24, a, x, y), [x, y], polar(0.2, a + 2.3, x, y)], [0.02, 0.1, 0.03], 0);
        p.disc(blue, x + 0.2, y - 0.14, 0.055);
      }
    } },
    { rind: lerpColor(cream, ink, 0.16), face: pale, marks: (p) => {
      for (const y of [-0.5, -0.18, 0.14, 0.46]) p.curve(lerpColor(pale, ink, 0.2), 0.05, [[-0.76 + Math.abs(y) * 0.3, y], [-0.2, y - 0.06], [0.3, y + 0.05], [0.76 - Math.abs(y) * 0.3, y]]);
      wedge(p, cream, 3.6, 0.8);
    } },
    { rind: deep(look, orange, 0.4), face: orange, marks: (p) => {
      for (let i = 0; i < 26; i++) p.disc(deep(look, orange, 0.36), ...polar(0.2 + ((i * 7) % 10) * 0.075, i * 2.4), 0.05 + (i % 3) * 0.018);
      p.stroke(deep(look, orange, 0.3), 0.09, (c) => c.arc(0, 0, 0.86, 0, TAU));
    } },
    { rind: lerpColor(cream, brown, 0.42), face: lerpColor(cream, brown, 0.22), marks: (p) => {
      for (const a of [0, Math.PI / 2]) p.line(brown, 0.12, polar(0.92, a), polar(0.92, a + Math.PI));
      p.ball(wax, 0, 0, 0.26, undefined, 0, 0.06);
      p.poly(pale, Array.from({ length: 10 }, (_, i): Dot => polar(i % 2 ? 0.08 : 0.18, (i / 10) * TAU)), 0);
    } },
    { rind: deep(look, leaf, 0.3), face: leaf, marks: (p) => {
      for (let i = 0; i < 6; i++) p.at(0, 0, 1, (q) => {
        q.form(light(look, leaf, i % 2 ? 0.14 : 0.32), (c) => {
          c.moveTo(0.06, 0);
          c.quadraticCurveTo(0.5, -0.36, 0.92, 0);
          c.quadraticCurveTo(0.5, 0.36, 0.06, 0);
        }, 0.04);
        q.line(deep(look, leaf, 0.2), 0.04, [0.12, 0], [0.8, 0]);
      }, (i / 6) * TAU);
    } },
    holes,
    { rind: ash, face: lerpColor(ash, pale, 0.16), marks: (p) => {
      p.stroke(lerpColor(ash, pale, 0.5), 0.05, (c) => c.arc(0, 0, 0.74, 0, TAU));
      wedge(p, pale, 1.4, 1.1);
    } },
    { rind: lerpColor(butter, brown, 0.42), face: lerpColor(butter, brown, 0.24), marks: (p) => {
      for (const [r, n] of [[0.8, 18], [0.6, 13], [0.4, 9]]) for (let i = 0; i < n; i++) p.disc(brown, ...polar(r, (i / n) * TAU), 0.045);
      p.ball(lerpColor(butter, brown, 0.6), 0, 0, 0.2, undefined, 0, 0.05);
    } },
    { rind: brown, face: butter, whole: (p) => {
      p.form(lerpColor(butter, brown, 0.3), (c) => traceSmooth(c, [[0, -0.7], [0.26, -0.5], [0.7, -0.05], [0.72, 0.6], [0, 1], [-0.72, 0.6], [-0.7, -0.05], [-0.26, -0.5]]), 0.08);
      p.ball(lerpColor(butter, brown, 0.22), 0, -0.82, 0.32, 0.26, 0, 0.08);
      p.curve(brown, 0.12, [[-0.26, -0.6], [0, -0.52], [0.26, -0.6]]);
      p.curve(brown, 0.08, [[0.2, -0.6], [0.6, -0.96], [0.36, -1.2], [0.1, -0.98]]);
      for (const s of [-1, 1]) p.curve(brown, 0.05, [[s * 0.1, -0.5], [s * 0.42, 0.1], [s * 0.3, 0.9]]);
      p.disc(pale, -0.3, 0.05, 0.1, 0.24, 0.3);
    } },
    { rind: deep(look, orange, 0.12), face: cream, marks: (p) => {
      for (const [r, tone] of [[0.92, wax], [0.68, cream], [0.6, orange], [0.36, cream], [0.28, wax]] as const) p.disc(tone, 0, 0, r);
    } },
    { rind: ash, face: pale, whole: (p) => {
      const trace: Dot[] = [[-0.36, -0.8], [0.36, -0.8], [0.92, 0.78], [-0.92, 0.78]];
      p.poly(lerpColor(pale, ink, 0.12), trace, 0.08);
      p.clip((c) => {
        trace.forEach((dot) => c.lineTo(...dot));
        c.closePath();
      }, () => {
        p.facet(lerpColor(pale, ink, 0.28), [0.1, -0.8], [0.36, -0.8], [0.92, 0.78], [0.3, 0.78]);
        for (let i = 0; i < 22; i++) p.disc(leaf, ((i * 0.37) % 1.7) - 0.85, ((i * 0.61) % 1.6) - 0.8, 0.055, 0.035, i);
      });
      p.poly(leaf, [[0, -0.76], [0.3, -1.12], [0.42, -0.8], [0.3, -0.62]], 0.06);
    } },
  ];
}

function drawCheese(pen: Pen, cheese: Cheese, x: number, y: number, r: number, spin: number) {
  pen.at(x, y, r, (p) => {
    if (cheese.whole) {
      p.at(0, 0, 1, cheese.whole, spin);
      return;
    }
    p.limb(cheese.rind, [[-0.42, -0.08], [-0.2, -0.04], [0, 0]], [1, 1, 1], 0.075);
    p.ball(cheese.face, 0, 0, 0.94, undefined, 0, 0.05);
    p.at(0, 0, 1, (face) => {
      cheese.marks?.(face);
    }, spin);
    p.arc(withAlpha(pen.look.pale, 0.75), 0.07, 0, 0, 0.8, 3.7, 4.5);
  }, 0, false, 0.07);
}

// ── People ─────────

/** All of them go to the right */
const POSES = {
  sprint: { hip: [0, -0.45], neck: [0.15, -0.73], hands: [[-0.17, -0.6], [0.46, -0.84]], feet: [[-0.38, -0.2], [0.2, 0]], mood: 'laugh' },
  grab: { hip: [0, -0.44], neck: [0.2, -0.69], hands: [[0.5, -0.6], [0.52, -0.76]], feet: [[-0.34, -0.06], [0.24, -0.08]], mood: 'open' },
  whoop: { hip: [0, -0.47], neck: [0.04, -0.79], hands: [[-0.2, -1.06], [0.3, -1.06]], feet: [[-0.3, -0.24], [0.26, -0.06]], mood: 'laugh' },
  leap: { hip: [0, -0.62], neck: [0.13, -0.91], hands: [[-0.16, -1.08], [0.42, -1.04]], feet: [[-0.43, -0.6], [0.4, -0.52]], legs: [1, -1], mood: 'laugh' },
  curl: { hip: [-0.1, -0.3], neck: [0.13, -0.5], hands: [[0.28, -0.26], [0.26, -0.22]], feet: [[0.12, -0.06], [0.16, -0.1]], nod: 0.7, mood: 'shut' },
  wheel: { hip: [0, -0.65], neck: [-0.02, -0.33], hands: [[-0.2, -0.02], [0.24, -0.03]], feet: [[-0.36, -0.92], [0.34, -0.94]], arms: [1, -1], legs: [1, -1], face: 0, mood: 'laugh' },
  slide: { hip: [0, -0.08], neck: [-0.15, -0.37], hands: [[-0.36, -0.6], [0.06, -0.68]], feet: [[0.4, -0.12], [0.43, -0.04]], arms: [-1, -1], mood: 'laugh' },
  belly: { hip: [-0.12, -0.1], neck: [0.2, -0.17], hands: [[0.52, -0.2], [0.53, -0.09]], feet: [[-0.55, -0.2], [-0.56, -0.06]], legs: [1, 1], nod: -0.9, mood: 'laugh' },
  back: { hip: [0.04, -0.08], neck: [-0.27, -0.1], hands: [[-0.24, -0.42], [-0.06, -0.4]], feet: [[0.26, -0.45], [0.38, -0.34]], mood: 'laugh' },
  trip: { hip: [0, -0.52], neck: [0.26, -0.68], hands: [[0.52, -0.46], [0.44, -0.94]], feet: [[-0.4, -0.62], [-0.18, -0.12]], mood: 'open' },
  sit: { hip: [0, -0.08], neck: [0.0, -0.4], hands: [[0.2, -0.24], [0.22, -0.2]], feet: [[0.34, 0], [0.4, 0]], mood: 'smile' },
  perch: { hip: [0, -0.04], neck: [-0.05, -0.36], hands: [[-0.3, -0.58], [0.24, -0.64]], feet: [[0.24, 0.26], [0.3, 0.2]], mood: 'laugh' },
  trot: { hip: [0, -0.43], neck: [0.03, -0.75], hands: [[0.2, -0.62], [0.24, -0.98]], feet: [[-0.2, -0.05], [0.18, 0]], mood: 'laugh' },
  hang: { hip: [-0.3, -0.42], neck: [-0.02, -0.56], hands: [[0.3, -0.62], [0.3, -0.58]], feet: [[-0.74, -0.42], [-0.72, -0.28]], legs: [1, 1], nod: 0.25, mood: 'open' },
} satisfies Record<string, Pose>;
type Stance = keyof typeof POSES;

interface Hill {
  pen: Pen;
  look: Look;
  line: string;
  colors: readonly string[];
  /** Radius of a cheese */
  r: number;
  /** Turns things that stand upright, half of the slope */
  up: number;
  cheese: (x: number, y: number, size?: number) => void;
  person: (k: number, x: number, y: number, pose: Stance, turn?: number, size?: number, extra?: Extras, change?: Partial<Wear>) => void;
}

function dust({ pen, look }: Hill, x: number, y: number, size = 1) {
  for (const [dx, dy, r] of [[0, 0, 0.055], [-0.09, -0.02, 0.045], [-0.17, 0.0, 0.032], [-0.05, -0.06, 0.036]]) pen.ball(look.night ? lerpColor(look.bg, look.pale, 0.5) : look.pale, x + dx * size, y + dy * size, r * size, r * size * 0.82, 0, 0.009);
}
function speed({ pen, line }: Hill, x: number, y: number, r: number) {
  for (const [dy, a, b] of [[-0.62, 1.7, 2.7], [-0.1, 1.9, 3.3], [0.44, 1.7, 2.5]]) pen.line(withAlpha(line, 0.7), 0.013, [x - r * a, y + r * dy], [x - r * b, y + r * dy]);
}
/** The way of something that hops */
function hop({ pen, line }: Hill, x: number, y: number, wide: number, high: number) {
  for (let i = 0; i < 7; i++) {
    const at = (t: number): Dot => [x - wide + wide * t, y - high * 4 * t * (1 - t)];
    pen.line(withAlpha(line, 0.7), 0.013, at(i / 7.5 + 0.02), at(i / 7.5 + 0.09));
  }
}
function bale({ pen, look, line }: Hill, x: number, y: number, r = 0.25) {
  const straw = near(look, 44, 0.72);
  pen.at(x, y - r * 0.92, r, (p) => {
    p.limb(deep(look, straw, 0.2), [[-0.8, 0], [-0.4, 0], [0, 0]], [1, 1, 1], 0.075);
    for (const [k, d] of [[-0.78, 0.6], [-0.5, 0.86], [-0.6, -0.7]]) p.line(line, 0.03, [k, d], [k + 0.3, d * 0.98]);
    p.ball(straw, 0, 0, 0.98, undefined, 0, 0.07);
    p.stroke(deep(look, straw, 0.35), 0.06, (c) => {
      for (let i = 0; i < 66; i++) {
        const dot = polar(0.05 + i * 0.0125, i * 0.3);
        if (i) c.lineTo(...dot);
        else c.moveTo(...dot);
      }
    });
    for (let i = 0; i < 26; i++) p.line(i % 3 ? light(look, straw, 0.5) : deep(look, straw, 0.35), 0.045, polar(0.16 + ((i * 7) % 11) * 0.07, i * 2.4), polar(0.3 + ((i * 7) % 11) * 0.07, i * 2.4 + 0.2));
    for (let i = 0; i < 15; i++) p.line(deep(look, straw, i % 2 ? 0.1 : 0.3), 0.055, polar(0.92, i * 0.42 + 0.3), polar(1.12 + (i % 3) * 0.1, i * 0.42 + 0.42));
  });
}
function bell(pen: Pen, look: Look, x: number, y: number, size: number, turn = 0) {
  const brass = near(look, 44, 0.7);
  pen.at(x, y, size, (p) => {
    p.ball(look.ink, 0, 0.92, 0.2, undefined, 0, 0);
    p.form(brass, (c) => {
      c.moveTo(-0.28, 0);
      c.quadraticCurveTo(0, -0.3, 0.28, 0);
      c.bezierCurveTo(0.42, 0.4, 0.5, 0.6, 0.72, 0.86);
      c.lineTo(-0.72, 0.86);
      c.bezierCurveTo(-0.5, 0.6, -0.42, 0.4, -0.28, 0);
    }, 0.12);
    p.line(light(look, brass, 0.6), 0.12, [-0.2, 0.2], [-0.36, 0.66]);
  }, turn);
}

function cow(hill: Hill, x: number, y: number) {
  const { pen, look, line, colors, up } = hill;
  const hide = look.night && look.single ? look.pale : distinct(look.bg, [look.pale, lerpColor(look.pale, look.ink, 0.5)], 30);
  const spot = lerpColor(look.ink, look.pale, 0.1);
  const pink = look.single ? lerpColor(look.pale, look.ink, 0.25) : lerpColor(near(look, 8, 0.6), look.pale, 0.4);
  pen.at(x, y, 1, (p) => {
    p.limb(line, [[-0.18, -0.3], [-0.34, -0.36], [-0.36, -0.16]], [0.016, 0.014, 0.012], 0);
    p.disc(spot, -0.36, -0.13, 0.03, 0.05);
    for (const s of [-1, 1]) {
      p.limb(hide, [[s * 0.1, -0.24], [s * 0.12, -0.05]], [0.068, 0.056]);
      p.box(spot, s * 0.12 - 0.06, -0.05, 0.12, 0.05, 0.012, 0.012);
    }
    const body = (c: Ctx) => traceSmooth(c, [[0, -0.72], [0.18, -0.62], [0.22, -0.36], [0.15, -0.18], [-0.15, -0.18], [-0.22, -0.36], [-0.18, -0.62]]);
    p.form(hide, body);
    p.clip(body, () => {
      p.flat(look.pale, -0.3, -0.76, 0.6, 0.4);
      for (let i = 0; i < 6; i++) p.flat(spot, -0.23 + i * 0.085, -0.76, 0.042, 0.4);
      p.line(line, 0.014, [-0.3, -0.36], [0.3, -0.36]);
      p.disc(spot, 0.12, -0.26, 0.08, 0.06);
    });
    p.disc(pink, 0, -0.21, 0.06, 0.036);
    // One hoof with the flag, one with the whistle
    p.limb(hide, [[-0.15, -0.6], [-0.28, -0.7], [-0.25, -0.92]], [0.056, 0.05, 0.044]);
    p.line(line, 0.02, [-0.25, -0.86], [-0.28, -1.3]);
    const checks: Dot = [-0.28, -1.3];
    p.poly(look.pale, [checks, [-0.62, -1.26], [-0.6, -1.04], [-0.265, -1.06]], 0.012);
    for (let j = 0; j < 3; j++) for (let i = 0; i < 4; i++) if ((i + j) % 2) p.flat(spot, -0.6 + i * 0.08, -1.265 + j * 0.072, 0.08, 0.072);
    p.at(0, -0.84, 0.16, (head) => {
      for (const s of [-1, 1]) {
        head.limb(light(look, near(look, 40, 0.7), 0.4), [[s * 0.5, -0.7], [s * 0.95, -1.0], [s * 0.85, -1.45]], [0.17, 0.13, 0.04]);
        head.blob(s < 0 ? hide : spot, [[s * 0.75, -0.5], [s * 1.5, -0.66], [s * 1.55, -0.24], [s * 0.8, -0.14]]);
      }
      const skull = (c: Ctx) => traceSmooth(c, [[0, -0.95], [0.72, -0.76], [0.8, 0], [0.62, 0.7], [0, 0.92], [-0.62, 0.7], [-0.8, 0], [-0.72, -0.76]]);
      head.form(hide, skull);
      head.clip(skull, () => head.disc(spot, 0.6, -0.4, 0.52, 0.66));
      head.ball(pink, 0, 0.6, 0.78, 0.46);
      for (const s of [-1, 1]) head.disc(deep(look, pink, 0.5), s * 0.3, 0.52, 0.09, 0.13);
      head.disc(look.ink, -0.34, -0.14, 0.12, 0.16);
      head.arc(look.pale, 0.1, 0.34, -0.08, 0.15, Math.PI, TAU);
      head.form(colors[0], (c) => {
        c.moveTo(-0.72, -0.72);
        c.bezierCurveTo(-0.6, -1.5, 0.6, -1.5, 0.72, -0.72);
        c.quadraticCurveTo(0, -0.94, -0.72, -0.72);
      });
      head.limb(deep(look, colors[0], 0.25), [[-0.72, -0.72], [-1.1, -0.56]], [0.1, 0.07]);
      head.box(near(look, 44, 0.7), 0.0, 0.74, 0.44, 0.24, 0.12, 0.1);
    }, 0, false, 0.11);
    p.limb(hide, [[0.15, -0.6], [0.28, -0.52], [0.16, -0.68]], [0.056, 0.05, 0.044]);
    for (const k of [0, 1, 2]) p.line(line, 0.011, polar(0.16, -0.7 + k * 0.5, 0.12, -0.72), polar(0.24, -0.7 + k * 0.5, 0.12, -0.72));
    bell(p, look, 0, -0.62, 0.07);
  }, up * 1.8);
}

function mouse(hill: Hill, x: number, y: number) {
  const { pen, look, line, colors, up } = hill;
  const fur = lerpColor(look.ink, look.pale, look.night ? 0.62 : 0.52);
  const pink = look.single ? lerpColor(look.pale, look.ink, 0.2) : lerpColor(near(look, 8, 0.6), look.pale, 0.35);
  pen.at(x, y, 1, (p) => {
    // The net
    p.line(line, 0.03, [0.02, -0.34], [0.5, -0.72]);
    p.line(near(look, 30, 0.5), 0.015, [0.02, -0.34], [0.5, -0.72]);
    p.form(withAlpha(look.pale, 0.55), (c) => {
      c.moveTo(0.46, -0.76);
      c.quadraticCurveTo(0.62, -0.36, 0.8, -0.44);
      c.quadraticCurveTo(0.92, -0.6, 0.72, -0.98);
      c.closePath();
    }, 0.011);
    for (let i = 1; i < 5; i++) {
      p.line(line, 0.007, between([0.46, -0.76], [0.72, -0.98], i / 5), between([0.6, -0.45], [0.88, -0.58], i / 5));
      p.line(line, 0.007, between([0.46, -0.76], [0.7, -0.4], i / 5), between([0.72, -0.98], [0.86, -0.5], i / 5));
    }
    p.stroke(line, 0.034, (c) => c.ellipse(0.59, -0.87, 0.17, 0.06, -0.7, 0, TAU));
    p.stroke(colors[0], 0.018, (c) => c.ellipse(0.59, -0.87, 0.17, 0.06, -0.7, 0, TAU));
    p.curve(line, 0.022, [[-0.14, -0.14], [-0.36, -0.08], [-0.44, -0.24], [-0.6, -0.2]]);
    p.limb(fur, [[-0.08, -0.12], [-0.22, -0.05]], [0.045, 0.036]);
    p.limb(fur, [[0.04, -0.12], [0.16, -0.03]], [0.045, 0.036]);
    p.blob(fur, [[0.06, -0.4], [0.16, -0.24], [0.08, -0.08], [-0.12, -0.08], [-0.18, -0.24], [-0.06, -0.38]]);
    p.form(colors[1 % colors.length], (c) => traceSmooth(c, [[0.06, -0.38], [0.15, -0.26], [0.13, -0.17], [-0.17, -0.17], [-0.16, -0.27], [-0.06, -0.38]]), 0.014);
    p.limb(fur, [[0.05, -0.32], [0.14, -0.3], [0.2, -0.46]], [0.034, 0.032, 0.03]);
    for (const [ex, ey] of [[0.1, -0.68], [-0.1, -0.62]]) {
      p.ball(fur, ex, ey, 0.095);
      p.disc(pink, ex, ey, 0.058);
    }
    p.blob(fur, [[-0.08, -0.56], [0.06, -0.6], [0.18, -0.52], [0.28, -0.42], [0.14, -0.36], [-0.04, -0.38], [-0.1, -0.46]]);
    p.disc(pink, 0.28, -0.43, 0.026);
    p.disc(look.ink, 0.13, -0.49, 0.02, 0.026);
    for (const k of [-1, 0, 1]) p.line(withAlpha(line, 0.8), 0.006, [0.2, -0.42], [0.34, -0.37 + k * 0.05]);
  }, up);
}

type Scene = (hill: Hill) => void;
const SCENES: readonly Scene[] = [
  (hill) => { // A chase
    speed(hill, 0.42, -hill.r, hill.r);
    hill.cheese(0.42, -hill.r);
    hill.person(0, -0.42, 0, 'grab');
    dust(hill, -0.78, -0.01);
    hill.person(1, -1.02, 0, 'sprint');
  },
  (hill) => { // Rides on the cheese
    hop(hill, 0.1, 0, 0.9, 0.34);
    speed(hill, 0.2, -hill.r - 0.14, hill.r);
    hill.cheese(0.2, -hill.r - 0.14);
    hill.person(0, 0.15, -hill.r * 2 - 0.13, 'perch', 0.1);
    hill.person(1, -0.85, 0, 'whoop');
    dust(hill, 0.02, 0.0, 0.8);
  },
  (hill) => { // Runs on top of it, as on a barrel
    hill.cheese(0.1, -hill.r);
    hill.person(0, 0.08, -hill.r * 2, 'whoop', -0.12);
    hill.person(1, -0.8, 0, 'slide');
    dust(hill, -0.28, -0.01);
  },
  (hill) => { // Flies behind it on a string
    const [x, y] = [0.62, -hill.r - 0.08];
    speed(hill, x, y, hill.r);
    const a = hill.up / 1.1;
    hill.pen.curve(hill.line, 0.016, [[x - hill.r * 0.9, y - 0.03], [0.06, -0.62], [-0.5 + 0.8 * (0.3 * Math.cos(a) + 0.6 * Math.sin(a)), -0.02 + 0.8 * (0.3 * Math.sin(a) - 0.6 * Math.cos(a))]]);
    hill.cheese(x, y);
    hill.person(0, -0.5, -0.02, 'hang');
    hill.person(1, -0.98, 0, 'trip', 0.1);
    dust(hill, 0.3, 0.0);
  },
  (hill) => { // Two end up in the hay
    const straw = near(hill.look, 44, 0.72);
    hill.person(0, -0.2, 0.06, 'wheel', 0.35);
    bale(hill, -0.1, 0.02, 0.31);
    for (let i = 0; i < 12; i++) {
      const [px, py] = polar(0.36 + (i % 3) * 0.08, 3.4 + i * 0.23, -0.24, -0.34);
      hill.pen.line(straw, 0.02, [px, py], polar(0.07, i * 1.7, px, py));
    }
    hop(hill, 0.72, -0.1, 0.9, 0.62);
    hill.cheese(0.74, -hill.r - 0.12);
    hill.person(1, -1.0, 0, 'back');
  },
  (hill) => { // The referee
    cow(hill, -0.62, 0);
    speed(hill, 0.5, -hill.r, hill.r);
    hill.cheese(0.5, -hill.r);
    hill.person(1, -0.08, 0, 'belly', 0, 0.95);
  },
  (hill) => { // A mouse has brought a net
    mouse(hill, -0.34, 0);
    hill.cheese(0.7, -hill.r - 0.05);
    hop(hill, 0.7, -0.03, 0.6, 0.24);
    hill.person(1, -0.98, 0, 'leap', 0.1);
    dust(hill, -0.62, 0, 0.7);
  },
  (hill) => { // One cheese has reached the sea
    const { pen, look, up } = hill;
    const sand = lerpColor(near(look, 42, 0.8), look.pale, 0.35);
    const water = lerpColor(near(look, 205, look.night ? 0.42 : 0.58), look.pale, look.night ? 0 : 0.12);
    pen.at(0, -0.12, 1, (sea) => {
      sea.form(sand, (c) => traceSmooth(c, [[-0.86, -0.2], [-0.4, -0.34], [0.3, -0.32], [0.8, -0.16], [0.86, 0.12], [0.36, 0.3], [-0.4, 0.3], [-0.84, 0.1]]), 0.013);
      const bay = (c: Ctx) => traceSmooth(c, [[-0.72, -0.12], [-0.3, -0.25], [0.3, -0.24], [0.7, -0.08], [0.72, 0.1], [0.3, 0.22], [-0.36, 0.22], [-0.7, 0.08]]);
      sea.form(water, bay, 0.012);
      sea.clip(bay, () => {
        for (let j = 0; j < 4; j++) for (let i = 0; i < 8; i++) sea.stroke(lerpColor(water, look.pale, 0.65), 0.016, (c) => {
          const [x, y] = [-0.8 + i * 0.22 + (j % 2) * 0.11, -0.16 + j * 0.11];
          c.moveTo(x, y);
          c.quadraticCurveTo(x + 0.055, y - 0.05, x + 0.11, y);
        });
      });
      const [x, y, r] = [0.05, -0.12, hill.r];
      sea.clip((c) => c.rect(-1, -1.5, 2, 1.46), () => hill.cheese(x, y - r * 0.2));
      sea.limb(look.pale, [[x - r * 1.6, y + 0.09], [x, y + 0.1], [x + r * 1.3, y + 0.08]], [0.02, 0.034, 0.02], 0.01);
      // A gull has taken the ship
      sea.at(x - 0.05, y - r * 1.16, 1, (gull) => {
        for (const s of [-0.02, 0.03]) gull.line(near(look, 34, 0.6), 0.012, [s, 0.01], [s, -0.05]);
        gull.form(look.pale, (c) => traceSmooth(c, [[-0.16, -0.12], [-0.02, -0.15], [0.06, -0.24], [0.13, -0.19], [0.1, -0.08], [-0.02, -0.04]]), 0.011);
        gull.limb(lerpColor(look.ink, look.pale, 0.5), [[-0.15, -0.115], [-0.04, -0.12], [0.03, -0.1]], [0.012, 0.026, 0.016], 0.008);
        gull.poly(near(look, 34, 0.6), [[0.12, -0.2], [0.2, -0.17], [0.12, -0.155]], 0.008);
        gull.disc(look.ink, 0.085, -0.195, 0.01);
      });
      sea.poly(hill.colors[0], [[-0.6, -0.2], [-0.42, -0.26], [-0.44, -0.14]], 0.01);
    }, up * 2);
    hill.person(1, -0.94, -0.02, 'trot');
  },
  (hill) => { // They tumble, one after another
    hill.person(0, -0.86, -0.06, 'curl', 0.6);
    hop(hill, -0.36, 0, 0.44, 0.22);
    hill.person(1, -0.24, -0.02, 'curl', 2.6);
    hop(hill, 0.26, 0, 0.44, 0.26);
    hill.person(2, 0.2, -0.02, 'wheel', 0.3);
    speed(hill, 0.92, -hill.r * 0.7, hill.r * 0.7);
    hill.cheese(0.92, -hill.r * 0.7, 0.7);
  },
  (hill) => { // Under the bells
    const { pen, look, line, colors, up } = hill;
    const posts: readonly Dot[] = [[-0.72, 0.06], [0.66, 0.06]];
    const tops = posts.map(([x, y]): Dot => [x + Math.sin(up * 2) * 1.12, y - Math.cos(up * 2) * 1.12]);
    posts.forEach((foot, i) => {
      pen.line(line, 0.062, foot, tops[i]);
      pen.line(near(look, 28, 0.42), 0.036, foot, tops[i]);
      pen.ball(colors[i % colors.length], ...tops[i], 0.05, undefined, 0, 0.012);
    });
    const rope = (t: number): Dot => [mix(tops[0][0], tops[1][0], t), mix(tops[0][1], tops[1][1], t) + 0.16 * 4 * t * (1 - t)];
    pen.curve(line, 0.013, [0, 0.25, 0.5, 0.75, 1].map(rope));
    for (let i = 0; i < 9; i++) {
      const [x, y] = rope((i + 0.5) / 9);
      if (i % 4 === 1 || i === 7) bell(pen, look, x, y + 0.02, 0.09, up * 2);
      else pen.at(x, y, 1, (flag) => flag.poly(colors[i % colors.length], [[-0.055, 0], [0.055, 0.0], [0, 0.13]], 0.01), up);
    }
    speed(hill, 0.42, -hill.r, hill.r);
    hill.cheese(0.42, -hill.r);
    hill.person(0, -0.34, 0, 'sprint');
    hill.person(1, -0.98, 0, 'wheel', 0.2);
  },
  (hill) => { // On the stomach
    hill.person(0, -0.06, 0.03, 'belly');
    hill.person(1, -0.78, -0.02, 'belly', -0.08);
    dust(hill, -0.66, 0.01);
    speed(hill, 0.84, -hill.r * 0.86, hill.r * 0.86);
    hill.cheese(0.84, -hill.r * 0.86, 0.86);
  },
  (hill) => { // Somebody waits with bread and butter
    const { pen, look, colors, up } = hill;
    const crust = near(look, 30, 0.5);
    pen.at(0.72, 0.02, 1, (p) => {
      const cloth = (u: number, v: number): Dot => [mix(-0.42, 0.52, u) - v * 0.16, mix(-0.07, 0.1, v)];
      p.poly(look.pale, [cloth(0, 0), cloth(1, 0), cloth(1, 1), cloth(0, 1)], 0.012);
      for (let j = 0; j < 3; j++) for (let i = 0; i < 8; i++) if ((i + j) % 2) p.facet(colors[0], cloth(i / 8, j / 3), cloth((i + 1) / 8, j / 3), cloth((i + 1) / 8, (j + 1) / 3), cloth(i / 8, (j + 1) / 3));
    }, up * 0.2);
    hill.person(0, 0.86, -0.0, 'sit', 0, 1, {
      held: [null, (p) => {
        p.form(crust, (c) => traceSmooth(c, [[-0.02, -0.03], [0.02, -0.26], [0.14, -0.32], [0.26, -0.26], [0.27, -0.03], [0.12, 0]]), 0.014);
        p.form(lerpColor(crust, look.pale, 0.7), (c) => traceSmooth(c, [[0.02, -0.04], [0.055, -0.23], [0.14, -0.275], [0.22, -0.23], [0.23, -0.04], [0.12, -0.025]]), 0);
        p.box(near(look, 48, 0.86), 0.09, -0.19, 0.1, 0.08, 0.01, 0.008);
      }],
    }, { hair: lerpColor(look.ink, look.pale, 0.76), style: 2, build: 1.35, legs: 'skirt' });
    speed(hill, -0.06, -hill.r - 0.1, hill.r);
    hop(hill, -0.06, 0, 0.7, 0.34);
    hill.cheese(-0.06, -hill.r - 0.1);
    hill.person(1, -0.9, 0, 'grab');
  },
];

// scheme-mode: semantic — bg tints the meadow, foregrounds for grass, cheeses and clothes
export const cheeseHillChase: PatternGenerator = {
  name: 'cheese-hill-chase',
  displayName: 'Cheese Hill Chase',
  description:
    'Runners race, slide and tumble down a steep meadow after great wheels of cheese, a mouse has brought a net, a cow is the referee, and one cheese already swims in the sea with a gull on board.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cheeseSize = getParam(options, paramDefs, 'cheeseSize');
    const steepness = (getParam(options, paramDefs, 'steepness') * Math.PI) / 180;
    const runners = getParam(options, paramDefs, 'runners');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.315, 62);
    const [slideX, slideY, firstScene, firstCheese, firstHue, sceneStep, cheeseStep] = rolls(forkRand(rand), 7);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const grassAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.rotate(steepness);
    const pen = new Pen(ctx, look, unit, 0.017);
    const reach = Math.hypot(width, height) / 2 / unit + 0.2;
    const [sin, cos] = [Math.sin(steepness), Math.cos(steepness)];
    const [halfX, halfY] = [(width * cos + height * sin) / 2 / unit, (width * sin + height * cos) / 2 / unit];
    const [across, down] = [2.55, 1.16];
    const [offX, offY] = [(slideX - 0.5) * across, 0.35 + (slideY - 0.5) * down];
    const colors = look.brights;
    const line = lerpColor(ink, colors[0], 0.05);
    const kinds = cheeseKinds(look);
    const stride = pick([1, 5, 7, 11], sceneStep);
    const cheeseStride = pick([2, 3, 10, 11], cheeseStep);
    const grass = look.single ? colors[0] : near(look, 110, 0.5);
    const cloths = colors.map((color) => toned(look, color, night ? 0.64 : 0.44));

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const shift = offX + row * across * 0.42;
      const tone = (by: number) => (night ? toned(look, lerpColor(bg, grass, 0.7), 0.16 + by * 0.5) : lerpColor(lerpColor(bg, pale, 0.2), grass, 0.24 + by));
      const meadow = tone([0.02, 0.12, 0.2][wrap(row, 3)] * (look.single ? 0.7 : 1));
      const crest = (x: number) => ground - 0.62 + Math.sin(x * 1.3 + row * 2) * 0.05;
      const first = Math.floor((-halfX - shift) / 0.11) - 1;
      const last = Math.ceil((halfX - shift) / 0.11) + 1;
      // The next fold of the hill, with a ragged edge
      const fold = (c: Ctx) => {
        c.moveTo(-reach, ground + down);
        c.lineTo(shift + first * 0.11, crest(shift + first * 0.11));
        for (let i = first; i <= last; i++) {
          const x = shift + i * 0.11;
          c.lineTo(x + 0.03, crest(x) - 0.05 - (wrap(i, 3) === 0 ? 0.035 : 0));
          c.lineTo(x + 0.055, crest(x + 0.055));
          c.lineTo(x + 0.09, crest(x) - 0.04);
          c.lineTo(x + 0.11, crest(x + 0.11));
        }
        c.lineTo(reach, ground + down);
        c.closePath();
      };
      pen.form(meadow, fold, 0.011, lerpColor(grass, ink, night ? 0.1 : 0.55));
      pen.clip(fold, () => {
        const stripe = night ? lerpColor(meadow, pale, 0.07) : lerpColor(meadow, grass, 0.16);
        for (let i = Math.floor((-halfX - shift) / 0.9) - 2; i * 0.9 + shift < halfX + 1; i++) {
          const x = shift + i * 0.9;
          pen.facet(stripe, [x, ground - 0.8], [x + 0.45, ground - 0.8], [x + 0.95, ground + down], [x + 0.35, ground + down]);
        }
      });
      for (let i = Math.floor((-halfX - shift) / 0.42) - 1; i * 0.42 + shift < halfX + 0.4; i++) {
        const [dx, dy, kind, tint] = rolls(grassAt(row, i), 4);
        const [x, y] = [shift + (i + dx) * 0.42, ground - 0.42 + dy * 0.62];
        const blade = night ? lerpColor(meadow, pale, 0.3) : lerpColor(meadow, ink, 0.4);
        if (kind < 0.5) for (const k of [-1, 0, 1]) pen.curve(blade, 0.014, [[x + k * 0.02, y], [x + k * 0.035, y - 0.045], [x + k * 0.06 + 0.02, y - 0.075]]);
        else if (kind < 0.85) {
          pen.line(blade, 0.012, [x, y], [x + 0.01, y - 0.08]);
          for (let k = 0; k < 5; k++) pen.disc(pick([pale, ...colors.map((color) => toned(look, color, 0.62))], tint), ...polar(0.027, (k / 5) * TAU, x + 0.01, y - 0.1), 0.021);
          pen.disc(near(look, 46, 0.7), x + 0.01, y - 0.1, 0.016);
        } else {
          pen.ball(lerpColor(ink, pale, 0.55), x, y, 0.045, 0.03, 0, 0.01);
          pen.disc(lerpColor(ink, pale, 0.8), x - 0.012, y - 0.01, 0.016, 0.008);
        }
      }

      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      for (let col = from; col <= to; col++) {
        const [spin, jitter, lost, extra] = rolls(cellAt(row, col), 4);
        const x = shift + col * across;
        const serial = col + row * 5;
        const cloth = colors.map((_, i) => cloths[wrap(i + serial + Math.floor(firstHue * 11), cloths.length)]);
        const cheese = kinds[wrap(serial * cheeseStride + Math.floor(firstCheese * kinds.length), kinds.length)];
        const second = kinds[wrap(serial * cheeseStride + Math.floor(firstCheese * kinds.length) + 6, kinds.length)];
        pen.at(x, ground + (jitter - 0.5) * 0.08, 1, (spot) => {
          const hill: Hill = {
            pen: spot,
            look,
            line,
            colors: cloth,
            r: 0.3 * cheeseSize,
            up: -steepness * 0.55,
            cheese: (cx, cy, size = 1) => {
              if (cy > -0.5 * cheeseSize) spot.disc(withAlpha(ink, 0.24), cx, 0.03, 0.27 * cheeseSize * size, 0.04);
              drawCheese(spot, cheese, cx, cy, 0.3 * cheeseSize * size, spin * TAU);
            },
            person: (k, px, py, pose, turn = 0, size = 1, extras = {}, change = {}) => {
              const own = wearAt(row, col, k);
              const wear = { ...wearOf(look, own, meadow, cloth), ...change };
              const [there, hat] = rolls(own, 2);
              if (k > 0 && there > runners) return;
              if (hat < 0.16) wear.hat = 'cap';
              else if (hat < 0.3) wear.hat = 'band';
              else if (hat < 0.42) wear.hat = 'bobble';
              wear.child = wear.style !== 6 && there < 0.2 && !change.style;
              const pivot = pose === 'curl' ? -0.3 : 0;
              if (pose !== 'perch' && pose !== 'hang') spot.disc(withAlpha(ink, 0.2), px, 0.02, 0.24, 0.032);
              spot.at(px, py + pivot * 0.8, 0.8 * size, (p) => {
                p.ctx.translate(0, -pivot);
                drawPerson(p, wear, POSES[pose], extras);
              }, turn - (pose === 'slide' || pose === 'belly' || pose === 'back' ? 0 : steepness * 0.5));
            },
          };
          SCENES[wrap(serial * stride + Math.floor(firstScene * SCENES.length), SCENES.length)](hill);
          // Between the scenes: a little cheese, a bale or a lost shoe
          if (extra < 0.45) {
            drawCheese(spot, second, -across / 2 + 0.04, -0.12 * cheeseSize, 0.12 * cheeseSize, lost * TAU);
            speed(hill, -across / 2 + 0.04, -0.12, 0.12);
          } else if (extra < 0.75) bale(hill, -across / 2 + 0.05, 0.02, 0.2);
          else {
            const shoe = cloth[1 % cloth.length];
            spot.at(-across / 2 + 0.02, -0.22, 1, (p) => {
              p.form(shoe, (c) => {
                c.moveTo(-0.07, -0.08);
                c.lineTo(0.0, -0.08);
                c.quadraticCurveTo(0.02, -0.02, 0.1, -0.01);
                c.lineTo(0.1, 0.03);
                c.lineTo(-0.07, 0.03);
                c.closePath();
              }, 0.012);
              p.line(pale, 0.016, [-0.07, 0.022], [0.1, 0.022]);
            }, lost * TAU);
          }
        });
      }
    }
    ctx.restore();
  },
};
