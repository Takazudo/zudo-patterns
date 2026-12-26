import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'capSize', label: 'Cap Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dots', label: 'Dots', min: 0.6, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'townLife', label: 'Town Life', min: 0.35, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Screen tone ─────────

const blobOf = (points: readonly Dot[]) => (c: Ctx) => traceSmooth(c, points);

// ── Caps. The half width is one unit, the rim lies at y = 0. ─────────

interface CapForm {
  h: number;
  /** Half width at a share of the height */
  wide: (t: number) => number;
}
const CAP_FORMS: readonly CapForm[] = [
  { h: 0.92, wide: (t) => Math.sqrt(Math.max(0, 1 - t * t)) },
  { h: 0.62, wide: (t) => Math.max(0, 1 - t ** 2.6) ** 0.62 },
  { h: 1.12, wide: (t) => Math.max(0, 1 - t ** 1.35) ** 0.8 },
  { h: 1.02, wide: (t) => Math.sqrt(Math.max(0, 1 - ((t - 0.22) / 0.78) ** 2)) },
  { h: 0.8, wide: (t) => Math.max(0, 1 - t ** 1.7) ** 0.55 },
];
const SAG = 0.16;

interface Surface {
  trace: (c: Ctx) => void;
  /** A place on the cap: around it (-1 to 1) and up (0 to 1), and how a round spot looks there */
  at: (u: number, t: number) => { x: number; y: number; kx: number; ky: number; turn: number };
}
/** A cap from the side, or `above`: tilted, so that its top shows */
function surfaceOf({ h, wide }: CapForm, above: boolean): Surface {
  if (above) return {
    trace: (c) => c.ellipse(0, -0.24, 1, 0.66, 0, 0, TAU),
    at: (u, t) => {
      const [r, a] = [0.86 * (1 - t), u * Math.PI + 0.3];
      return { x: Math.cos(a) * r, y: -0.28 + Math.sin(a) * r * 0.6, kx: 1 - r * 0.12, ky: 0.7 - r * 0.1, turn: 0 };
    },
  };
  const side = Array.from({ length: 10 }, (_, i): Dot => {
    const t = Math.sin(((i / 9) * Math.PI) / 2);
    return [wide(t), -h * t];
  });
  return {
    trace: (c) => {
      c.moveTo(-1, 0);
      const points = [...side.map(([x, y]): Dot => [-x, y]), ...side.slice(0, -1).reverse()];
      for (let i = 0; i < points.length - 1; i++) {
        const [a, b, d, e] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(points.length - 1, i + 2)]];
        c.bezierCurveTo(b[0] + (d[0] - a[0]) / 6, b[1] + (d[1] - a[1]) / 6, d[0] - (e[0] - b[0]) / 6, d[1] - (e[1] - b[1]) / 6, d[0], d[1]);
      }
      c.quadraticCurveTo(1.03, SAG * 0.7, 0.8, SAG * 0.72);
      c.quadraticCurveTo(0, SAG * 1.35, -0.8, SAG * 0.72);
      c.quadraticCurveTo(-1.03, SAG * 0.7, -1, 0);
      c.closePath();
    },
    at: (u, t) => {
      const w = wide(t);
      const x = Math.sin((u * Math.PI) / 2) * w;
      return { x, y: -h * t + SAG * 0.7 * (1 - (x / 1.05) ** 2) * (1 - t), kx: Math.max(0.3, Math.cos((u * Math.PI) / 2)), ky: Math.max(0.45, 1 - t * 0.45), turn: u * 0.25 };
    },
  };
}

interface Coat {
  base: string;
  spot: string;
  second: string;
  design: number;
}
/** Places of the spots: three rings that are set off against each other */
const RINGS: readonly (readonly [t: number, count: number, r: number, from: number])[] = [[0.14, 5, 0.17, -0.8], [0.5, 4, 0.155, -0.62], [0.8, 3, 0.11, -0.5]];
const placesOf = (above: boolean) => (above
  ? [...Array.from({ length: 7 }, (_, i) => [-1 + (i * 2) / 7, 0.1, 0.17] as const), ...Array.from({ length: 4 }, (_, i) => [-0.9 + i * 0.5, 0.58, 0.15] as const)]
  : RINGS.flatMap(([t, count, r, from]) => Array.from({ length: count }, (_, i) => [count === 1 ? 0 : mix(from, -from, i / (count - 1)), t, r] as const)));

/** Eleven ways to wear dots */
function paintDots(pen: Pen, surface: Surface, { base, spot, second, design }: Coat, dots: number, above: boolean, skip = -1) {
  const round = (color: string, u: number, t: number, r: number, edge = 0) => {
    const { x, y, kx, ky, turn } = surface.at(u, t);
    pen.ball(color, x, y, r * kx * dots, r * ky * dots, turn, edge);
    return { x, y, kx, ky };
  };
  const places = placesOf(above).filter((_, i) => i !== skip);
  if (design === 2) { // Stripes that run up to the top
    const count = above ? 9 : 7;
    for (let i = 0; i < count; i++) {
      const [a, b] = [-1.06 + (i * 2.12) / count, -1.06 + ((i + 0.3 + dots * 0.22) * 2.12) / count];
      const points: Dot[] = [];
      for (let k = 0; k <= 8; k++) points.push([surface.at(a, k / 8).x, surface.at(a, k / 8).y]);
      for (let k = 8; k >= 0; k--) points.push([surface.at(b, k / 8).x, surface.at(b, k / 8).y]);
      if (!above) points.push([surface.at((a + b) / 2, 0).x, 0.3]);
      pen.poly(spot, points, 0);
    }
    return;
  }
  if (design === 5) { // Bands with small dots between them
    for (const [t, w] of [[0.02, 0.1], [0.42, 0.09], [0.74, 0.07]]) pen.curve(spot, w * dots, Array.from({ length: 11 }, (_, i): Dot => {
      const { x, y } = surface.at(-1 + i / 5, t);
      return [x, y];
    }));
    for (const [t, n] of [[0.24, 9], [0.59, 6]]) for (let i = 0; i < n; i++) round(second, -0.9 + (i * 1.8) / (n - 1), t, 0.05);
    return;
  }
  places.forEach(([u, t, r], i) => {
    if (design === 0) round(spot, u, t, r * 1.1, 0.02);
    else if (design === 1) { // Rings
      round(spot, u, t, r * 1.15);
      round(base, u, t, r * 0.62);
    } else if (design === 3) { // A dot in the dot
      round(spot, u, t, r * 1.2);
      round(second, u, t, r * 0.66);
      round(spot, u, t, r * 0.24);
    } else if (design === 4) { // Spots like a cow
      const { x, y, kx, ky } = surface.at(u, t);
      pen.blob(spot, Array.from({ length: 7 }, (_, k): Dot => polar(r * dots * (k % 2 ? 1.45 : 0.9), (k / 7) * TAU + i * 1.3)).map(([a, b]): Dot => [x + a * kx, y + b * ky]), 0);
    } else if (design === 6) { // Flowers
      const { x, y, kx, ky } = surface.at(u, t);
      for (let k = 0; k < 5; k++) {
        const [a, b] = polar(r * 0.62 * dots, (k / 5) * TAU + i);
        pen.disc(spot, x + a * kx, y + b * ky, r * 0.46 * dots * kx, r * 0.46 * dots * ky);
      }
      pen.disc(second, x, y, r * 0.38 * dots * kx, r * 0.38 * dots * ky);
    } else if (design === 7) { // Two colours in turn
      round(i % 2 ? spot : second, u, t, r * (i % 2 ? 1.2 : 0.8));
    } else if (design === 8) { // Half dots, like half moons
      const { x, y, kx, ky } = surface.at(u, t);
      round(second, u, t, r * 1.1);
      pen.form(spot, (c) => {
        c.ellipse(x, y, r * 1.1 * kx * dots, r * 1.1 * ky * dots, -0.5, 0, Math.PI);
        c.closePath();
      }, 0);
    } else if (design === 9) { // Many small ones
      round(spot, u, t, r * 0.5);
      round(spot, u + 0.18, t + 0.13, r * 0.42);
      round(spot, u + 0.2, Math.max(0, t - 0.1), r * 0.3);
    } else { // Diamonds
      const { x, y, kx, ky } = surface.at(u, t);
      const [a, b] = [r * 1.25 * kx * dots, r * 1.5 * ky * dots];
      pen.facet(spot, [x - a, y], [x, y - b], [x + a, y], [x, y + b]);
      pen.facet(second, [x - a * 0.4, y], [x, y - b * 0.4], [x + a * 0.4, y], [x, y + b * 0.4]);
    }
  });
}
const DESIGNS = 11;

interface Town {
  pen: Pen;
  look: Look;
  line: string;
  stem: string;
  stemShade: string;
  lamp: string;
  wood: string;
  colors: readonly string[];
  dots: number;
  /** People stand here; with less town life some of them stay in */
  person: (x: number, y: number, k: number, pose: keyof typeof POSES, mirror?: boolean, change?: Partial<Wear>, extra?: Extras, size?: number) => void;
}

function drawCap({ pen, look, dots }: Town, coat: Coat, form: CapForm, above: boolean, skip = -1, more?: (surface: Surface) => void) {
  const surface = surfaceOf(form, above);
  const { base } = coat;
  pen.form(base, surface.trace);
  pen.clip(surface.trace, () => {
    paintDots(pen, surface, coat, dots, above, skip);
    more?.(surface);
    // Shade on the right and a light rim on the left
    pen.form(withAlpha(look.ink, 0.16), (c) => {
      c.moveTo(0.5, -1.4);
      c.quadraticCurveTo(0.86, -0.3, 0.4, 0.5);
      c.lineTo(1.4, 0.5);
      c.lineTo(1.4, -1.4);
      c.closePath();
    }, 0);
    pen.stroke(withAlpha(look.pale, 0.35), 0.05, surface.trace);
  });
  pen.stroke(deep(look, base, 0.72), pen.rim, surface.trace);
  if (!above) {
    // The gills
    const gill = lerpColor(look.pale, base, 0.32);
    const under = (c: Ctx) => c.ellipse(0, SAG * 0.3, 0.88, SAG * 0.62, 0, 0, TAU);
    pen.form(gill, under, 0.018);
    if (pen.pixel > 14) pen.clip(under, () => {
      const step = pen.pixel > 40 ? 1 : 2;
      pen.stroke(lerpColor(gill, look.ink, 0.35), 0.013, (c) => {
        for (let i = -11; i <= 11; i += step) {
          c.moveTo(i * 0.03, -0.06);
          c.lineTo(i * 0.085, 0.2);
        }
      });
      pen.disc(lerpColor(gill, look.ink, 0.3), 0, 0.02, 0.36, 0.06);
    });
  }
}

/** A stem that is a house. `h` is its height in the unit of the cap; the ground lies at y = h. */
function drawStem(town: Town, h: number, kind: number, tint: string, balcony: boolean) {
  const { pen, look, stem, stemShade, lamp, wood, line } = town;
  const trace = (c: Ctx) => {
    c.moveTo(-0.27, 0.02);
    c.quadraticCurveTo(-0.25, h * 0.45, -0.4, h * 0.8);
    c.quadraticCurveTo(-0.46, h * 1.02, -0.3, h + 0.02);
    c.lineTo(0.3, h + 0.02);
    c.quadraticCurveTo(0.46, h * 1.02, 0.4, h * 0.8);
    c.quadraticCurveTo(0.25, h * 0.45, 0.27, 0.02);
    c.quadraticCurveTo(0, 0.1, -0.27, 0.02);
    c.closePath();
  };
  pen.form(stem, trace);
  pen.clip(trace, () => {
    pen.facet(stemShade, [0.12, -0.1], [0.6, -0.1], [0.6, h + 0.1], [0.22, h + 0.1], [0.14, h * 0.5]);
    for (const [x, y] of [[-0.24, 0.24], [0.2, 0.34], [-0.3, 0.66], [0.32, 0.72]]) pen.curve(lerpColor(stemShade, line, 0.2), 0.014, [[x, y * h], [x + 0.02, y * h + 0.07], [x, y * h + 0.13]]);
  });
  // Door
  const [dw, dh] = [0.135, Math.min(0.44, h * 0.46)];
  const doorX = kind % 3 === 1 ? -0.12 : kind % 3 === 2 ? 0.1 : 0;
  const door = (c: Ctx) => {
    c.moveTo(doorX - dw, h);
    c.lineTo(doorX - dw, h - dh + dw);
    c.arc(doorX, h - dh + dw, dw, Math.PI, TAU);
    c.lineTo(doorX + dw, h);
    c.closePath();
  };
  pen.stroke(wood, 0.075, door);
  pen.form(tint, door);
  pen.line(deep(look, tint, 0.4), 0.014, [doorX, h - dh + 0.02], [doorX, h]);
  pen.disc(lamp, doorX + dw * 0.55, h - dh * 0.42, 0.024);
  pen.box(lerpColor(stem, line, 0.2), doorX - dw - 0.05, h - 0.02, dw * 2 + 0.1, 0.045, 0.01);
  // Windows
  const y = Math.max(0.2, h * 0.3);
  for (const x of kind % 2 ? [0] : [-0.11, 0.12]) {
    pen.ball(lamp, x, y, 0.075, 0.075, 0, 0.035);
    pen.line(line, 0.014, [x - 0.07, y], [x + 0.07, y]);
    pen.line(line, 0.014, [x, y - 0.07], [x, y + 0.07]);
  }
  if (balcony) {
    // The ring of the stem carries a railing
    const by = h * 0.48;
    pen.form(lerpColor(stem, line, 0.12), (c) => c.ellipse(0, by, 0.46, 0.075, 0, 0, TAU));
    for (let i = 0; i <= 10; i++) {
      const a = Math.PI * (i / 10);
      const [x, py] = [Math.cos(a) * 0.45, by + Math.sin(a) * 0.07];
      pen.line(wood, 0.022, [x, py], [x, py - 0.13]);
    }
    pen.stroke(line, 0.045, (c) => c.ellipse(0, by - 0.13, 0.45, 0.07, 0, 0, Math.PI));
    pen.stroke(wood, 0.026, (c) => c.ellipse(0, by - 0.13, 0.45, 0.07, 0, 0, Math.PI));
    // Stairs lead up to it from the street
    const [foot, head]: Dot[] = [[1.02, h], [0.44, by + 0.02]];
    pen.limb(wood, [[foot[0], foot[1] - 0.02], head], [0.028, 0.028]);
    for (let i = 0; i < 8; i++) {
      const [x, sy] = [mix(foot[0], head[0], i / 7.5), mix(foot[1], head[1], i / 7.5)];
      pen.box(lerpColor(stem, line, 0.2), x - 0.075, sy - 0.05, 0.13, 0.034, 0.008);
      if (i % 2 === 0) pen.line(wood, 0.018, [x, sy - 0.05], [x, sy - 0.22]);
    }
    pen.line(wood, 0.028, [foot[0], foot[1] - 0.25], [head[0], head[1] - 0.17]);
  }
}

// ── The people of the town ─────────

const POSES = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.54], [0.22, -1.02]], feet: [[-0.09, 0], [0.09, 0]], face: 0, arms: [1, -1], mood: 'laugh' },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.22, -1.02], [0.22, -1.04]], feet: [[-0.1, 0], [0.1, 0]], face: 0, mood: 'laugh' },
  walk: { hip: [0, -0.46], neck: [0.03, -0.77], hands: [[-0.16, -0.5], [0.2, -0.58]], feet: [[-0.18, 0], [0.17, 0]] },
  carry: { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.18, -0.6], [0.22, -0.64]], feet: [[-0.13, 0], [0.12, 0]], arms: [1, 1] },
  paint: { hip: [0, -0.44], neck: [0.03, -0.75], hands: [[-0.1, -0.56], [0.28, -0.86]], feet: [[-0.06, 0], [0.12, -0.06]], arms: [1, 1] },
  umbrella: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.16, -0.5], [0.12, -0.86]], feet: [[-0.09, 0], [0.12, -0.08]], arms: [1, 1], mood: 'laugh' },
  sit: { hip: [0, -0.06], neck: [-0.02, -0.39], hands: [[0.16, -0.24], [0.18, -0.28]], feet: [[0.32, 0.12], [0.38, 0.06]], arms: [1, 1] },
  lie: { hip: [0, -0.05], neck: [-0.32, -0.12], hands: [[-0.42, -0.26], [-0.36, -0.28]], feet: [[0.42, -0.03], [0.44, -0.05]], arms: [1, 1], legs: [-1, -1], mood: 'sleep', nod: 0.7 },
  dive: { hip: [-0.04, -0.46], neck: [0.14, -0.72], hands: [[0.4, -0.96], [0.44, -0.94]], feet: [[-0.04, 0], [0.0, 0]], mood: 'shut' },
  slide: { hip: [-0.06, -0.06], neck: [-0.12, -0.38], hands: [[-0.26, -0.66], [0.06, -0.7]], feet: [[0.34, 0.02], [0.36, 0.04]], arms: [-1, -1], mood: 'laugh' },
  climb: { hip: [0, -0.46], neck: [0.05, -0.77], hands: [[0.2, -0.98], [0.24, -0.86]], feet: [[0.06, -0.12], [0.02, 0]] },
  sweep: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.02, -1.02], [0.12, -0.9]], feet: [[-0.09, 0], [0.09, 0]], arms: [1, 1] },
} satisfies Record<string, Pose>;

function beetle({ pen, look, line }: Town, x: number, y: number, size: number, shell: string, spot: string, turn: number, hat: boolean) {
  pen.at(x, y, size, (p) => {
    for (const lx of [-0.4, 0, 0.4]) p.line(line, 0.09, [lx * 0.8, -0.2], [lx * 1.2, 0.02]);
    p.ball(line, 0.62, -0.34, 0.26, 0.24);
    p.disc(look.pale, 0.72, -0.4, 0.06);
    for (const dx of [0.1, 0.26]) p.curve(line, 0.06, [[0.68, -0.54], [0.72 + dx * 0.5, -0.76], [0.8 + dx, -0.8]]);
    p.form(shell, (c) => {
      c.moveTo(-0.72, -0.14);
      c.bezierCurveTo(-0.72, -0.98, 0.54, -0.98, 0.56, -0.14);
      c.closePath();
    });
    p.curve(line, 0.05, [[-0.68, -0.32], [-0.1, -0.44], [0.5, -0.28]]);
    for (const [dx, dy, r] of [[-0.4, -0.5, 0.11], [0.02, -0.58, 0.12], [0.3, -0.42, 0.08], [-0.16, -0.26, 0.09]]) p.disc(spot, dx, dy, r);
    if (hat) {
      p.box(shell, 0.46, -0.94, 0.34, 0.3, 0.03);
      p.box(shell, 0.34, -0.66, 0.58, 0.08, 0.03);
    }
  }, turn, false, 0.08);
}

function snail({ pen, look, line, wood }: Town, x: number, y: number, size: number, shell: string, spot: string) {
  pen.at(x, y, size, (p) => {
    const skin = lerpColor(near(look, 38, 0.72), look.pale, 0.3);
    for (const dx of [0.62, 0.78]) {
      p.limb(skin, [[0.6, -0.3], [dx + 0.04, -0.62]], [0.045, 0.03]);
      p.disc(line, dx + 0.04, -0.64, 0.05);
    }
    p.form(skin, blobOf([[-0.86, 0], [-0.5, -0.14], [0.2, -0.16], [0.42, -0.34], [0.62, -0.42], [0.76, -0.28], [0.7, -0.06], [0.5, 0.02]]));
    p.arc(line, 0.03, 0.66, -0.22, 0.07, 0.3, 2);
    p.ball(shell, -0.12, -0.42, 0.42);
    p.curve(spot, 0.09, Array.from({ length: 20 }, (_, i): Dot => polar(0.32 * (1 - i / 21), i * 0.62 + 0.6, -0.12, -0.42)));
    // Bread for everybody
    for (const [bx, a] of [[-0.42, -0.35], [-0.24, -0.12], [-0.04, 0.05], [0.14, 0.24]]) p.at(bx, -1.0, 1, (b) => {
      b.limb(near(look, 34, 0.62), [[0, 0.1], [0, -0.32]], [0.075, 0.065]);
      for (const dy of [-0.06, -0.2]) b.line(look.pale, 0.03, [-0.03, dy], [0.03, dy - 0.05]);
    }, a);
    p.poly(wood, [[-0.56, -1.0], [0.3, -1.0], [0.2, -0.72], [-0.46, -0.72]]);
    for (const dy of [-0.92, -0.82]) p.line(lerpColor(wood, look.pale, 0.4), 0.03, [-0.48, dy], [0.22, dy]);
  }, 0, false, 0.05);
}

function fern(pen: Pen, color: string, line: string, x: number, y: number, h: number, lean: number) {
  const spine: readonly Dot[] = [[x, y], [x + lean * h * 0.12, y - h * 0.5], [x + lean * h * 0.42, y - h * 0.86], [x + lean * h * 0.72, y - h * 0.9]];
  if (h * pen.pixel < 36) {
    // Only some pixels high: all leaves in one outline
    const few = sampleLimb(spine, [1], 2);
    pen.form(color, (c) => {
      for (let i = 1; i < few.length; i++) {
        const [[ax, ay], [bx, by]] = [few[i - 1], few[i]];
        const [a, l] = [Math.atan2(by - ay, bx - ax), h * 0.27 * Math.sin((1 - i / (few.length + 1)) * 2.2)];
        for (const s of [-1, 1]) {
          c.moveTo(ax, ay);
          c.lineTo(...polar(l, a + s * 0.9, bx, by));
          c.lineTo(bx, by);
          c.closePath();
        }
      }
    }, 0.004, line);
    pen.line(line, h * 0.022, ...spine);
    return;
  }
  const spots = sampleLimb(spine, [1], 4);
  for (let i = 1; i < spots.length; i++) {
    const [[ax, ay], [bx, by]] = [spots[i - 1], spots[i]];
    const [a, l] = [Math.atan2(by - ay, bx - ax), h * 0.27 * Math.sin((1 - i / (spots.length + 1)) * 2.2)];
    for (const s of [-1, 1]) pen.limb(color, [[bx, by], polar(l * 0.6, a + s * 1.0, bx, by), polar(l, a + s * 0.8, bx, by)], [h * 0.026, h * 0.036, h * 0.006], 0.006);
  }
  pen.curve(line, h * 0.022, spine);
}
const BLADES = [[-0.3, -0.4, 0.7], [-0.1, -0.12, 1], [0.12, 0.16, 0.9], [0.32, 0.44, 0.65]] as const;
function grass(pen: Pen, color: string, x: number, y: number, h: number, turn: number) {
  if (h * pen.pixel < 16) {
    pen.form(color, (c) => {
      for (const [dx, a, k] of BLADES) {
        c.moveTo(x + dx * h * 0.4 - h * 0.05, y);
        c.lineTo(x + dx * h * 0.7 + (a + turn) * h * 0.9, y - h * k);
        c.lineTo(x + dx * h * 0.4 + h * 0.05, y);
        c.closePath();
      }
    }, 0);
    return;
  }
  for (const [dx, a, k] of BLADES) pen.limb(color, [[x + dx * h * 0.4, y], [x + dx * h * 0.6 + (a + turn) * h * 0.3, y - h * k * 0.6], [x + dx * h * 0.7 + (a + turn) * h * 0.9, y - h * k]], [h * 0.05, h * 0.04, h * 0.004], 0);
}

function note(pen: Pen, color: string, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    p.line(color, 0.2, [0.3, 0], [0.3, -1.5], [0.95, -1.25]);
    p.disc(color, 0, 0, 0.38, 0.28, -0.3);
  });
}

// ── Stories. The ground lies at y = 0; the large house stands in the middle. ─────────

interface House {
  town: Town;
  coat: Coat;
  form: CapForm;
  /** Half width of the cap, and the height of its rim over the ground */
  w: number;
  rim: number;
  kind: number;
  tint: string;
}
/** The large house with its cap. `on` draws in the unit of the cap. */
function build({ town, coat, form, w, rim, kind, tint }: House, { above = false, balcony = false, skip = -1, on, behind }: { above?: boolean; balcony?: boolean; skip?: number; on?: (surface: Surface, pen: Pen) => void; behind?: (pen: Pen) => void } = {}) {
  const { pen } = town;
  pen.at(0, -rim, w, (p) => {
    const local = { ...town, pen: p };
    behind?.(p);
    if (above) drawStem(local, rim / w, kind, tint, balcony);
    drawCap(local, coat, form, above, skip, (surface) => on?.(surface, p));
    if (!above) drawStem(local, rim / w, kind, tint, balcony);
  }, 0, false, 0.034);
}
function chimney(pen: Pen, brick: string, smoke: string, x: number, y: number) {
  for (const [dx, dy, r] of [[0.02, -0.52, 0.08], [0.1, -0.68, 0.11], [0.04, -0.88, 0.14]]) pen.disc(smoke, x + dx, y + dy, r);
  pen.box(brick, x - 0.08, y - 0.36, 0.16, 0.4, 0);
  pen.box(brick, x - 0.11, y - 0.42, 0.22, 0.08, 0.01);
}

type Story = (house: House) => void;
const STORIES: readonly Story[] = [
  (house) => { // The dots get a new coat of paint
    const { town, w, rim, form, coat } = house;
    const { pen, wood } = town;
    build(house, { skip: 8, on: (surface, p) => {
      // One dot is only half done, and it runs
      const { x, y } = surface.at(0.62, 0.5);
      p.form(coat.spot, (c) => {
        c.arc(x, y, 0.15, Math.PI * 0.9, Math.PI * 2.2);
        c.closePath();
      }, 0);
      for (const [dx, l] of [[-0.09, 0.16], [0, 0.26], [0.07, 0.14]]) p.limb(coat.spot, [[x + dx, y], [x + dx, y + l]], [0.022, 0.028], 0);
    } });
    const [lx, top] = [w * 1.12, -rim - w * form.h * 0.42];
    for (const s of [-1, 1]) pen.limb(wood, [[lx + s * 0.03, 0.02], [lx - 0.1 + s * 0.026, top + 0.04]], [0.008, 0.008]);
    for (let i = 1; i < 11; i++) pen.line(wood, 0.012, [mix(lx - 0.03, lx - 0.126, i / 11), mix(0.02, top + 0.04, i / 11)], [mix(lx + 0.03, lx - 0.074, i / 11), mix(0.02, top + 0.04, i / 11)]);
    town.person(lx - 0.055, top + 0.16, 0, 'paint', true, { hat: 'cap' }, {
      held: [(h) => {
        h.poly(town.colors[0], [[-0.06, 0.03], [0.06, 0.03], [0.05, 0.16], [-0.05, 0.16]]);
        h.disc(coat.spot, 0, 0.035, 0.05, 0.016);
      }, (h) => {
        h.limb(wood, [[0, 0], [0.12, -0.06]], [0.014, 0.012]);
        h.box(coat.spot, 0.1, -0.13, 0.05, 0.12, 0.01);
      }],
    }, 0.2);
    town.person(-w * 1.05, 0.01, 1, 'wave');
  },
  (house) => { // One dot is a window
    const { town, w, rim } = house;
    build(house, { skip: 5, behind: (p) => chimney(p, lerpColor(near(town.look, 14, 0.45), town.look.ink, 0.1), withAlpha(town.look.pale, 0.6), -0.5, -0.62), on: (surface, p) => {
      const { x, y } = surface.at(-0.14, 0.44);
      const r = 0.25;
      p.ball(town.lamp, x, y, r, r, 0, 0.05);
      p.clip((c) => c.arc(x, y, r, 0, TAU), () => p.at(x - 0.03, y + 0.8, 0.92, (q) => {
        const wear = wearOf(town.look, forkRand(() => 0.37), town.lamp, town.colors);
        drawPerson(q, { ...wear, style: 4, hat: 'none' }, POSES.wave);
      }, 0, false, 0.02));
      p.stroke(town.look.pale, 0.055, (c) => c.arc(x, y, r, 0, TAU));
      p.stroke(town.line, 0.016, (c) => c.arc(x, y, r + 0.03, 0, TAU));
    } });
    town.person(w * 0.98, 0.01, 0, 'walk', true);
    town.person(w * 0.98 + 0.15, 0.02, 1, 'carry', true, { child: true }, { held: [null, (h) => h.ball(town.colors[1 % town.colors.length], 0.05, -0.02, 0.07)] });
  },
  (house) => { // One dot is a swimming pool
    const { town, w, rim } = house;
    const { look, pen } = town;
    build(house, { above: true, on: (_, p) => {
      const water = near(look, 200, 0.64);
      p.ball(look.pale, 0.06, -0.24, 0.56, 0.33, 0, 0.03);
      p.ball(water, 0.06, -0.24, 0.49, 0.275, 0, 0.02);
      for (const [x, y, r] of [[-0.08, -0.32, 0.1], [0.24, -0.16, 0.13], [0.0, -0.12, 0.07]]) p.stroke(lerpColor(water, look.pale, 0.7), 0.018, (c) => c.ellipse(x, y, r, r * 0.45, 0, 0.3, 5.4));
      p.ball(near(look, 8, 0.5), 0.24, -0.2, 0.12, 0.07);
      p.ball(water, 0.24, -0.2, 0.055, 0.032);
    } });
    const deck = -rim - w * 0.24;
    // Swimmers show only the head and a hand
    for (const [x, y, k] of [[-0.12, 0.04, 5], [0.18, -0.06, 6]]) pen.clip((c) => c.rect(x * w - 0.2, deck + y - 0.5, 0.4, 0.5), () => town.person(x * w, deck + y + 0.12, k, 'cheer', false, { hat: 'cap' }));
    pen.box(town.wood, -w * 0.98, deck - 0.1, 0.02, 0.13, 0);
    pen.box(look.pale, -w * 1.0, deck - 0.115, w * 0.42, 0.018, 0.004);
    town.person(-w * 0.66, deck - 0.115, 0, 'dive', false, { hat: 'none', legs: 'shorts' });
    town.person(w * 0.72, deck - 0.05, 1, 'lie', false, { hat: 'straw' });
    town.person(w * 0.96, 0.01, 2, 'walk', true);
  },
  (house) => { // The bread comes by snail
    const { town, w, coat } = house;
    build(house, { behind: (p) => chimney(p, lerpColor(near(town.look, 14, 0.45), town.look.ink, 0.1), withAlpha(town.look.pale, 0.6), 0.42, -0.66) });
    snail(town, w * 1.12, 0.05, 0.25, coat.second, coat.spot);
    town.person(-w * 0.5, 0.015, 0, 'wave', false, { hat: 'baker', hatColor: town.look.pale, top: town.look.pale });
    town.person(-w * 1.02, 0.01, 1, 'carry', false, {}, { held: [null, (h) => h.limb(near(town.look, 34, 0.62), [[-0.02, 0.04], [0.12, -0.24]], [0.035, 0.03])] });
  },
  (house) => { // Rain drums a tune
    const { town, w, rim } = house;
    const { pen, look, line, colors } = town;
    const form = CAP_FORMS[1];
    build({ ...house, form });
    const top = -rim - w * form.h;
    const cloud = lerpColor(look.pale, near(look, 215, 0.5), 0.35);
    const drop = near(look, 205, look.night ? 0.7 : 0.5);
    for (let i = 0; i < 9; i++) {
      const x = -0.24 + i * 0.06;
      const y = top + (Math.abs(x) / w) ** 2 * w * form.h * 0.8 - 0.02;
      pen.limb(drop, [[x - 0.012, y - 0.1 - (i % 3) * 0.02], [x, y - 0.05 - (i % 3) * 0.02]], [0.003, 0.009], 0);
      if (i % 2) for (const s of [-1, 1]) pen.line(drop, 0.007, [x + s * 0.012, y], [x + s * 0.028, y - 0.02]);
    }
    pen.form(cloud, (c) => {
      const y = top - 0.12;
      c.moveTo(-0.27, y);
      c.arc(-0.2, y - 0.06, 0.07, Math.PI * 0.6, Math.PI * 1.5);
      c.arc(-0.06, y - 0.12, 0.1, Math.PI * 1.05, Math.PI * 1.8);
      c.arc(0.12, y - 0.09, 0.085, Math.PI * 1.2, Math.PI * 1.95);
      c.arc(0.23, y - 0.045, 0.055, Math.PI * 1.4, Math.PI * 0.45);
      c.closePath();
    });
    for (const [x, y, s, k] of [[-w - 0.04, top + 0.06, 0.036, 0], [w + 0.03, top + 0.02, 0.042, 1], [w + 0.12, top + 0.14, 0.032, 2]]) note(pen, distinct(line, [colors[k % colors.length], look.pale], 90), x, y, s);
    // An umbrella is a small cap
    town.person(w * 0.98, 0.01, 0, 'umbrella', false, { child: true }, { held: [null, (h) => {
      h.line(line, 0.025, [0, 0.06], [0, -0.34]);
      h.form(colors[0], (c) => {
        c.moveTo(-0.32, -0.32);
        c.bezierCurveTo(-0.28, -0.68, 0.28, -0.68, 0.32, -0.32);
        c.quadraticCurveTo(0, -0.24, -0.32, -0.32);
      });
      for (const [dx, dy, r] of [[-0.15, -0.42, 0.045], [0.02, -0.48, 0.05], [0.17, -0.4, 0.04]]) h.disc(look.pale, dx, dy, r);
    }] });
    town.person(-w * 1.0, 0.01, 1, 'cheer');
  },
  (house) => { // Coffee on the balcony
    const { town, w, rim } = house;
    const { pen, look, colors, line } = town;
    build(house, { balcony: true });
    const floor = -rim * 0.52;
    for (const [x, k, pose] of [[-w * 0.3, 0, 'wave'], [w * 0.28, 1, 'carry']] as const) pen.clip((c) => c.rect(x - 0.2, floor - 0.6, 0.4, 0.6 - w * 0.085), () => {
      town.person(x, floor + 0.02, k, pose, x > 0, {}, pose === 'carry' ? { held: [null, (h) => h.box(look.pale, -0.02, -0.08, 0.08, 0.08, 0.01)] } : {}, 0.165);
    });
    // Washing between the houses
    const y = -rim * 0.5;
    pen.curve(line, 0.008, [[w * 0.36, y - 0.1], [w * 1.2, y - 0.05], [w * 1.7, y - 0.13]]);
    for (const [x, dy, k] of [[0.95, -0.066, 0], [1.2, -0.05, 1], [1.45, -0.075, 2]]) pen.poly(k === 1 ? look.pale : colors[k % colors.length], [[x * w - 0.03, y + dy], [x * w + 0.03, y + dy], [x * w + 0.034, y + dy + 0.075], [x * w - 0.034, y + dy + 0.075]], 0.007);
    town.person(-w * 1.02, 0.01, 2, 'walk');
  },
  (house) => { // The sweep and his ladder
    const { town, w, rim, form } = house;
    const { look } = town;
    build(house, { behind: (p) => chimney(p, lerpColor(near(look, 14, 0.45), look.ink, 0.1), withAlpha(look.pale, 0), 0.1, -form.h * 0.86) });
    const top = -rim - w * form.h;
    town.person(-0.05, top + 0.02, 0, 'sweep', false, { hat: 'top', hatColor: look.ink, top: lerpColor(look.ink, look.pale, 0.16), low: lerpColor(look.ink, look.pale, 0.1), cloth: 0, legs: 'trousers' }, { held: [null, (h) => {
      h.line(town.wood, 0.02, [0.06, 0.12], [0.06, -0.3]);
      for (let i = 0; i < 9; i++) h.line(town.line, 0.018, [0.06, -0.32], polar(0.11, (i / 9) * TAU, 0.06, -0.34));
    }] });
    town.person(w * 0.98, 0.01, 1, 'cheer');
    town.person(-w * 0.98, 0.02, 2, 'walk');
  },
  (house) => { // The next beetle goes at once
    const { town, w, coat } = house;
    const { pen, look, colors, wood } = town;
    build(house);
    beetle(town, w * 1.06, 0.04, 0.2, coat.second === look.pale ? colors[1 % colors.length] : coat.second, look.pale, 0, false);
    for (const [x, k] of [[-0.05, 0], [0.05, 1]]) town.person(w * 1.02 + x, -0.115, k, 'sit', false, {}, {}, 0.15);
    // The stop
    pen.line(wood, 0.016, [-w * 0.86, 0.02], [-w * 0.86, -0.27]);
    pen.ball(colors[0], -w * 0.86, -0.29, 0.05);
    beetle({ ...town, pen }, -w * 0.86 - 0.003, -0.275, 0.034, look.pale, colors[0], 0, false);
    town.person(-w * 1.08, 0.01, 2, 'stand');
    town.person(-w * 1.36, 0.015, 3, 'wave');
  },
  (house) => { // Down from the roof
    const { town, w, rim } = house;
    const { pen, look, colors } = town;
    build(house);
    const slide: readonly Dot[] = [[w * 0.74, -rim - w * 0.34], [w * 1.12, -rim * 0.86], [w * 1.22, -rim * 0.4], [w * 1.62, -0.03]];
    const tone = distinct(house.coat.base, [near(look, 46, 0.76), ...colors], 90);
    pen.limb(deep(look, tone, 0.3), slide.map(([x, y]): Dot => [x, y + 0.016]), slide.map(() => 0.034));
    pen.limb(tone, slide, slide.map(() => 0.026), 0);
    const spots = sampleLimb(slide, [1], 6);
    for (const [k, at] of [[0, 6], [1, 13]]) {
      const [[x, y], [nx, ny]] = [spots[at], spots[at + 1]];
      pen.at(x, y - 0.018, 1, (p) => {
        p.ctx.rotate(Math.atan2(ny - y, nx - x));
        p.ctx.translate(-x, -y + 0.018);
        town.person(x, y - 0.018, k, 'slide', false, { child: true }, {}, 0.15);
      });
    }
    town.person(-w * 0.98, 0.01, 2, 'cheer');
  },
];

// scheme-mode: semantic
export const toadstoolCapTown: PatternGenerator = {
  name: 'toadstool-cap-town',
  displayName: 'Toadstool Cap Town',
  description: 'A town lives under dotted caps: toadstools are houses with doors and chimneys, a painter renews the dots, one dot is a window and one a pool, a snail brings the bread, and rain drums a tune on the roofs.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const capSize = getParam(options, paramDefs, 'capSize');
    const dots = getParam(options, paramDefs, 'dots');
    const townLife = getParam(options, paramDefs, 'townLife');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.62, 140);
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights, single } = look;
    const [slideX, slideY, firstStory, strideRoll, firstCoat, firstDesign] = rolls(rand, 6);
    const cellAt = forkPlaces(rand);
    const landAt = forkPlaces(rand);
    const crewAt = forkPlaces(rand);
    const stride = pick([1, 2, 4, 5, 7, 8], strideRoll);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.06, 0.92];
    const [offX, offY] = [(slideX - 0.5) * across, 0.4 + (slideY - 0.5) * 0.24];
    const reach = halfX + 0.2;
    const line = lerpColor(ink, brights[0], 0.05);
    const colors = brights.map((color) => toned(look, color, night ? 0.56 : 0.46));
    const greenHue = single ? toned(look, brights[0], 0.6) : near(look, 130, 0.5);
    const stem = lerpColor(pale, single ? pale : near(look, 40, 0.8), 0.22);

    const [topRow, lowRow] = [Math.floor((-halfY - offY) / down), Math.ceil((halfY - offY) / down) + 1];
    for (let row = topRow; row <= lowRow; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const even = wrap(row, 2);
      const hue = brights[wrap(row + Math.floor(firstCoat * 5), brights.length)];
      const land = night ? toned(look, lerpColor(greenHue, hue, 0.16), 0.2 + even * 0.05) : lerpColor(lerpColor(pale, greenHue, single ? 0.24 : 0.4 + even * 0.1), hue, 0.08);
      const back = night ? toned(look, land, 0.27) : lerpColor(land, greenHue, 0.3);
      const leaf = night ? toned(look, greenHue, 0.42) : toned(look, greenHue, single ? 0.5 : 0.4);
      const deepLeaf = night ? toned(look, greenHue, 0.13) : toned(look, greenHue, single ? 0.3 : 0.24);
      const hill = (y: number, a: number, x: number) => y - Math.sin(x * 2.1 + row * 2.3) * a - Math.sin(x * 4.7 + row) * a * 0.35;
      const field = (color: string, y: number, a: number, edge = 0) => pen.form(color, (c) => {
        c.moveTo(-reach, y + down * 1.3);
        const steps = Math.ceil(reach * 12);
        for (let i = 0; i <= steps; i++) {
          const x = mix(-reach, reach, i / steps);
          c.lineTo(x, hill(y, a, x - offX));
        }
        c.lineTo(reach, y + down * 1.3);
        c.closePath();
      }, edge, line);

      const coatOf = (place: number, tier: number): Coat => {
        const [a, b, c1] = rolls(landAt(row, place, tier, 3), 3);
        const base = colors[Math.floor(a * colors.length)];
        return {
          base,
          spot: distinct(base, b < 0.75 ? [pale, ink] : [toned(look, near(look, 46, 0.7), 0.8), pale, ink], 100),
          second: distinct(base, [colors[(Math.floor(a * colors.length) + 1 + Math.floor(c1 * 3)) % colors.length], ...colors, ink], 80),
          design: wrap(place * 3 + tier * 2 + row * 5 + Math.floor(firstDesign * DESIGNS), DESIGNS),
        };
      };

      // Far caps look over the hill
      field(back, ground - 0.4, 0.035);
      const townOf = (p: Pen, col: number): Town => ({
        pen: p,
        look,
        line,
        stem,
        stemShade: lerpColor(stem, line, 0.14),
        lamp: single ? lerpColor(pale, ink, night ? 0.05 : 0.5) : lerpColor(near(look, 47, 0.86), pale, 0.15),
        wood: toned(look, near(look, 28, 0.42), 0.4),
        colors,
        dots,
        person: (x, y, k, pose, mirror = false, change = {}, extra = {}, size = 0.18) => {
          const own = crewAt(row, col, k);
          if (own() >= townLife && k > 0) return;
          const wear = wearOf(look, own, land, colors);
          const [hat] = rolls(own, 1);
          p.at(x, y, size, (q) => drawPerson(q, { ...wear, hat: hat < 0.3 ? 'none' : hat < 0.55 ? 'bobble' : hat < 0.75 ? 'scarf' : 'cap', ...change }, POSES[pose], extra), 0, mirror, 0.026);
        },
      });
      const farStep = across / 2;
      for (let i = Math.floor((-halfX - shift) / farStep) - 1; i * farStep + shift < halfX + 0.4; i++) {
        const [a, b, f] = rolls(landAt(row, i, 1), 3);
        const x = shift + (i + 0.25 + a * 0.5) * farStep;
        const coat = coatOf(i, 1);
        const dim = (color: string) => lerpColor(color, back, 0.5);
        const w = (0.13 + b * 0.07) * (0.5 + capSize * 0.5);
        const high = 0.42 + w * 0.7 + b * 0.1;
        pen.at(x, ground - high, w, (p) => {
          const foot = (high - 0.08) / w;
          p.poly(dim(stem), [[-0.2, 0], [0.2, 0], [0.3, foot], [-0.3, foot]]);
          drawCap({ ...townOf(p, 0), dots: dots * 1.05 }, { ...coat, base: dim(coat.base), spot: dim(coat.spot), second: dim(coat.second) }, pick(CAP_FORMS, f), false);
        }, 0, false, 0.05);
      }
      field(land, ground - 0.16, 0.02);
      for (let i = Math.floor((-halfX - shift) / 0.17) - 1; i * 0.17 + shift < halfX + 0.1; i++) {
        const [a, b, t] = rolls(landAt(row, i, 2), 3);
        grass(pen, lerpColor(land, leaf, 0.7), shift + (i + a) * 0.17, ground - 0.09 - b * 0.09, 0.05 + b * 0.04, t - 0.5);
      }
      // The street
      const street = lerpColor(land, single ? pale : near(look, 40, 0.8), night ? 0.16 : 0.5);
      pen.form(street, (c) => {
        c.moveTo(-reach, ground + 0.07);
        const steps = Math.ceil(reach * 8);
        for (let i = 0; i <= steps; i++) c.lineTo(mix(-reach, reach, i / steps), ground - 0.06 + Math.sin(i * 1.3 + row) * 0.006);
        c.lineTo(reach, ground + 0.07);
        c.closePath();
      }, 0);
      for (let i = Math.floor((-halfX - shift) / 0.11) - 1; i * 0.11 + shift < halfX + 0.1; i++) {
        const [a, b] = rolls(landAt(row, i, 4), 2);
        pen.disc(lerpColor(street, line, 0.2), shift + (i + a) * 0.11, ground - 0.02 + b * 0.07, 0.016, 0.007);
      }

      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      for (let col = from; col <= to; col++) {
        const [side, big, tall, formRoll, tintRoll, kind, sx, sForm, beetleRoll] = rolls(cellAt(row, col), 9);
        const x = shift + col * across;
        const serial = col + row * 4;
        const story = wrap(serial * stride + Math.floor(firstStory * STORIES.length), STORIES.length);
        if (ground + 0.12 < -halfY || ground - 1.12 > halfY) continue;
        // A smaller neighbour between two large ones, a little behind
        if (Math.abs(x + across * 0.47) < halfX + 0.4) pen.at(x + across * (0.47 + (sx - 0.5) * 0.08), ground - 0.075, 1, (spot) => {
          const w = 0.165 * capSize * (0.9 + sForm * 0.3);
          const rim = 0.2 + sForm * 0.1;
          const coat = coatOf(col, 5);
          spot.disc(withAlpha(line, 0.2), 0, 0.0, w * 0.9, 0.02);
          build({ town: townOf(spot, col), coat, form: pick(CAP_FORMS, sForm), w, rim, kind: Math.floor(kind * 6) + 1, tint: colors[Math.floor(tintRoll * colors.length)] }, { above: story !== 2 && sx < 0.3 });
          const passer = pick(['walk', 'carry', 'wave', 'stand'] as const, tall);
          if (story !== 3 && story !== 8) townOf(spot, col).person((kind - 0.5) * 0.12, 0.03, 7, passer, sForm < 0.5, {}, passer === 'carry' ? { held: [null, (h) => h.poly(colors[Math.floor(kind * colors.length)], [[-0.02, 0.02], [0.18, 0.02], [0.15, 0.17], [0.01, 0.17]])] } : {}, 0.165);
        });
        if (Math.abs(x) < halfX + 0.75) pen.at(x, ground, 1, (spot) => {
          const coat = coatOf(col, 0);
          const w = 0.33 * capSize * (0.94 + big * 0.12);
          const town = townOf(spot, col);
          spot.disc(withAlpha(line, 0.2), 0, 0.012, w * 0.9, 0.026);
          STORIES[story]({ town, coat, form: CAP_FORMS[wrap(col * 2 + row + Math.floor(formRoll * 2), CAP_FORMS.length)], w, rim: 0.36 + tall * 0.06, kind: Math.floor(kind * 6), tint: distinct(stem, [colors[Math.floor(tintRoll * colors.length)], ...colors], 90) });
          if (beetleRoll < townLife) beetle(town, (beetleRoll - 0.5) * 0.5, 0.075, 0.065, distinct(land, [coat.second, ...colors], 80), pale, 0, beetleRoll < 0.4);
        }, 0, side < 0.5);
      }

      if (ground + 0.24 < -halfY || ground - 0.1 > halfY) continue;
      // Ferns and small caps from above in front
      for (let i = Math.floor((-halfX - shift) / 0.27) - 1; i * 0.27 + shift < halfX + 0.3; i++) {
        const [a, b, d, tint] = rolls(landAt(row, i, 6), 4);
        const x = shift + (i + a * 0.8) * 0.27;
        const y = ground + 0.2;
        if (d < 0.62) {
          for (const [lean, k] of [[-1, 0.8], [1, 0.9], [d < 0.3 ? -0.4 : 0.4, 1]]) fern(pen, lerpColor(leaf, deepLeaf, k > 0.95 ? 0 : 0.45), deepLeaf, x, y, (0.15 + b * 0.07) * k, lean);
        } else {
          const w = 0.055 + b * 0.035;
          pen.at(x, y - 0.06, w, (p) => {
            p.box(stem, -0.22, 0, 0.44, 1.2, 0.1);
            drawCap(townOf(p, 0), coatOf(i, 7), CAP_FORMS[0], tint < 0.6);
          }, 0, false, 0.09);
        }
      }
      for (let i = Math.floor((-halfX - shift) / 0.1) - 1; i * 0.1 + shift < halfX + 0.1; i++) {
        const [a, b, t] = rolls(landAt(row, i, 8), 3);
        grass(pen, i % 2 ? leaf : deepLeaf, shift + (i + a) * 0.1, ground + 0.24, 0.09 + b * 0.05, t - 0.5);
      }
    }
    ctx.restore();
  },
};
