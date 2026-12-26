import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hillSize', label: 'Hill Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tracks', label: 'Tracks', min: 0.25, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'riders', label: 'Riders', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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

function drawCat(pen: Pen, fur: string, dark: string, pose: 'sit' | 'sleep' | 'walk' | 'reach') {
  const { look } = pen;
  const head = (x: number, y: number, shut = false) => pen.at(x, y, 0.24, (h) => {
    h.poly(fur, [[-0.95, -0.2], [-0.85, -1.35], [-0.2, -0.85], [0.2, -0.85], [0.85, -1.35], [0.95, -0.2]]);
    h.ball(fur, 0, 0, 1.02, 0.86);
    h.facet(fur, [-0.8, -0.2], [-0.7, -0.95], [0.7, -0.95], [0.8, -0.2]);
    if (shut) for (const side of [-1, 1]) h.arc(dark, 0.12, side * 0.42, -0.08, 0.2, 0.2, Math.PI - 0.2);
    else for (const side of [-1, 1]) h.disc(dark, side * 0.42, -0.02, 0.13, 0.2);
    h.facet(near(look, 350, 0.6), [-0.13, 0.22], [0.13, 0.22], [0, 0.38]);
    if (h.pixel > 16) for (const side of [-1, 1]) for (const dy of [0.22, 0.42]) h.line(dark, 0.05, [side * 0.55, dy], [side * 1.25, dy + (dy - 0.32) * 0.8]);
  }, 0, false, 0.1);
  if (pose === 'sleep') {
    pen.ball(fur, 0, -0.24, 0.52, 0.25);
    for (const x of [-0.14, 0.04, 0.22]) pen.curve(dark, 0.04, [[x, -0.47 + Math.abs(x) * 0.05], [x + 0.05, -0.38], [x + 0.03, -0.3]]);
    pen.limb(fur, [[-0.42, -0.14], [-0.4, -0.03], [0.05, -0.02], [0.26, -0.05]], [0.06, 0.07, 0.065, 0.05]);
    head(0.4, -0.24, true);
  } else if (pose === 'sit') {
    pen.limb(fur, [[-0.24, -0.08], [-0.5, -0.06], [-0.56, -0.3], [-0.46, -0.42]], [0.06, 0.06, 0.055, 0.04]);
    pen.form(fur, (c) => {
      c.moveTo(-0.3, 0);
      c.bezierCurveTo(-0.46, -0.4, -0.12, -0.5, -0.04, -0.78);
      c.lineTo(0.22, -0.78);
      c.quadraticCurveTo(0.3, -0.4, 0.26, 0);
      c.closePath();
    });
    pen.line(dark, 0.02, [0.12, 0], [0.12, -0.26]);
    head(0.1, -0.88);
  } else if (pose === 'walk') {
    pen.limb(fur, [[-0.4, -0.42], [-0.62, -0.56], [-0.6, -0.86], [-0.48, -0.94]], [0.05, 0.05, 0.05, 0.035]);
    for (const [x, to] of [[-0.3, -0.38], [0.22, 0.32]]) pen.limb(deep(look, fur, 0.2), [[x, -0.34], [to, 0]], [0.07, 0.05]);
    pen.blob(fur, [[-0.42, -0.5], [0, -0.52], [0.36, -0.56], [0.36, -0.3], [0, -0.24], [-0.4, -0.26]]);
    for (const [x, to] of [[-0.28, -0.2], [0.26, 0.18]]) pen.limb(fur, [[x, -0.34], [to, 0]], [0.075, 0.05]);
    for (const x of [-0.2, -0.02, 0.16]) pen.line(dark, 0.04, [x, -0.52], [x + 0.02, -0.4]);
    head(0.46, -0.68);
  } else {
    // Stands on its hind legs with a paw up
    pen.limb(fur, [[-0.1, -0.12], [-0.4, -0.04], [-0.6, -0.16], [-0.58, -0.36]], [0.05, 0.05, 0.05, 0.035]);
    pen.limb(fur, [[-0.04, -0.2], [0, 0]], [0.11, 0.06]);
    pen.limb(fur, [[0.08, -0.7], [0.32, -0.98], [0.36, -1.18]], [0.06, 0.05, 0.055]);
    pen.limb(fur, [[-0.06, -0.24], [0.02, -0.52], [0.06, -0.78]], [0.17, 0.14, 0.11]);
    pen.limb(fur, [[0.06, -0.7], [0.24, -0.6], [0.32, -0.7]], [0.06, 0.05, 0.05]);
    head(0.02, -0.98);
  }
}

function drawDog(pen: Pen, fur: string, dark: string, collar: string, sits = false) {
  const { look } = pen;
  if (sits) {
    pen.limb(fur, [[-0.26, -0.1], [-0.46, -0.16], [-0.54, -0.36]], [0.05, 0.05, 0.03]);
    pen.form(fur, (c) => {
      c.moveTo(-0.34, 0);
      c.bezierCurveTo(-0.42, -0.4, -0.06, -0.46, 0, -0.74);
      c.lineTo(0.24, -0.74);
      c.quadraticCurveTo(0.3, -0.36, 0.24, 0);
      c.closePath();
    });
  } else {
    pen.limb(fur, [[-0.42, -0.5], [-0.6, -0.66], [-0.62, -0.84]], [0.05, 0.045, 0.025]);
    for (const [x, to] of [[-0.34, -0.46], [0.24, 0.36]]) pen.limb(deep(look, fur, 0.22), [[x, -0.36], [to, 0]], [0.08, 0.05]);
    pen.blob(fur, [[-0.46, -0.56], [0, -0.56], [0.36, -0.66], [0.4, -0.36], [0.02, -0.28], [-0.42, -0.28]]);
    for (const [x, to] of [[-0.32, -0.24], [0.28, 0.18]]) pen.limb(fur, [[x, -0.38], [to, 0]], [0.085, 0.05]);
  }
  const [hx, hy] = sits ? [0.14, -0.86] : [0.46, -0.82];
  pen.line(collar, 0.07, [hx - 0.16, hy + 0.18], [hx + 0.06, hy + 0.2]);
  pen.blob(fur, [[hx - 0.2, hy - 0.12], [hx, hy - 0.22], [hx + 0.16, hy - 0.1], [hx + 0.42, hy - 0.02], [hx + 0.42, hy + 0.1], [hx + 0.1, hy + 0.18], [hx - 0.18, hy + 0.12]]);
  pen.ball(dark, hx + 0.42, hy, 0.05, 0.04, 0, 0);
  pen.disc(dark, hx + 0.1, hy - 0.06, 0.028, 0.036);
  pen.limb(deep(look, fur, 0.4), [[hx - 0.1, hy - 0.14], [hx - 0.2, hy + 0.04], [hx - 0.16, hy + 0.2]], [0.05, 0.075, 0.05]);
}

interface Yard {
  look: Look;
  line: string;
  wood: string;
  gold: string;
  red: string;
  leaf: string;
  steel: string;
  snow: string;
  shade: string;
  colors: readonly string[];
  /** Winter clothes */
  wear: (k: number) => Wear;
}
type Rider = (pen: Pen, yard: Yard) => void;

const SIT: Pose = { hip: [0, -0.1], neck: [-0.05, -0.42], hands: [[0.2, -0.28], [0.22, -0.24]], feet: [[0.3, -0.03], [0.34, -0.02]], legs: [-1, -1] };
/** A person in winter; the end of the scarf flies behind */
function sledger(pen: Pen, wear: Wear, x: number, y: number, size: number, pose: Pose, extra: Extras = {}, mirror = false) {
  pen.at(x, y, size, (p) => {
    const flat = pose.face === 0;
    drawPerson(p, wear, pose, {
      back: (b) => {
        extra.back?.(b);
        if (!flat) b.limb(wear.trim, [[-0.02, 0], [-0.2, -0.04], [-0.32, 0.03], [-0.44, -0.03]], [0.035, 0.035, 0.032, 0.036]);
      },
      chest: (b) => {
        extra.chest?.(b);
        b.limb(wear.trim, [[-0.07, 0], [0.07, 0.005]], [0.036, 0.036]);
      },
      held: extra.held,
      head: extra.head,
    });
  }, 0, mirror, 0.026);
}
/** Snow in the air, from its corner outwards */
const spray = (pen: Pen, { snow, shade }: Yard, x: number, y: number, side: number) => {
  const flakes = [[0.08, -0.03, 0.055], [0.17, -0.1, 0.042], [0.2, 0.0, 0.034], [0.28, -0.15, 0.028], [0.3, -0.04, 0.022], [0.37, -0.12, 0.016]];
  for (const [color, more] of [[lerpColor(snow, shade, 0.7), 0.013], [snow, 0]] as const) for (const [dx, dy, size] of flakes) pen.disc(color, x + dx * side, y + dy, size + more);
};
function sledge(pen: Pen, { wood, line, look }: Yard, x: number, long: number) {
  const w = long / 2;
  pen.curve(line, 0.056, [[x - w, -0.02], [x + w * 0.7, -0.02], [x + w * 1.08, -0.08], [x + w, -0.19]]);
  pen.curve(wood, 0.032, [[x - w, -0.02], [x + w * 0.7, -0.02], [x + w * 1.08, -0.08], [x + w, -0.19]]);
  for (const t of [-0.7, 0, 0.6]) pen.line(line, 0.03, [x + t * w, -0.03], [x + t * w, -0.11]);
  pen.box(light(look, wood, 0.25), x - w, -0.145, long * 0.96, 0.05, 0.015);
}

/** Everybody slides to the right; the snow is at y = 0. */
const RIDERS: readonly Rider[] = [
  // The good old sledge
  (pen, yard) => {
    sledge(pen, yard, 0, 0.7);
    sledger(pen, yard.wear(0), -0.08, -0.13, 0.56, { ...SIT, mood: 'laugh' });
    pen.curve(yard.line, 0.014, [[0.06, -0.27], [0.2, -0.24], [0.38, -0.18]]);
  },
  // The best tray
  (pen, yard) => {
    const { look, red, gold } = yard;
    pen.ball(red, 0.02, -0.04, 0.38, 0.06);
    pen.disc(light(look, red, 0.4), 0.02, -0.055, 0.3, 0.03);
    sledger(pen, yard.wear(1), -0.06, -0.05, 0.58, { ...SIT, hands: [[-0.16, -0.82], [0.16, -0.84]], arms: [-1, 1], mood: 'laugh' });
    // The cup comes along
    pen.at(0.44, -0.4, 1, (p) => {
      p.box(look.pale, -0.05, -0.05, 0.1, 0.09, [0.01, 0.01, 0.03, 0.03], 0.014);
      for (const [x, y] of [[-0.07, -0.1], [-0.12, -0.06]]) p.disc(gold, x, y, 0.018);
    }, 0.6);
  },
  // Nobody wanted to get out of the bath
  (pen, yard) => {
    const { look, steel, gold, line } = yard;
    const wear = yard.wear(2);
    pen.at(-0.08, -0.12, 0.6, (p) => drawPerson(p, { ...wear, hat: 'none', top: wear.skin, cloth: 0, sleeve: 0 }, { ...SIT, hip: [0, -0.2], neck: [0, -0.52], hands: [[-0.24, -0.72], [0.24, -0.44]], arms: [-1, 1], mood: 'laugh' }, {
      head: (h) => {
        h.blob(gold, [[-1.1, -0.3], [-1.2, -1], [-0.4, -1.5], [0.6, -1.4], [1.1, -0.8], [0.94, -0.4], [0, -0.66]]);
        for (const [x, y] of [[-0.6, -0.9], [0, -1.1], [0.5, -0.9]]) h.disc(look.pale, x, y, 0.12);
      },
      held: [(q) => {
        q.line(line, 0.05, [0, 0.04], [-0.06, -0.14]);
        q.box(look.pale, -0.13, -0.24, 0.14, 0.09, 0.02, 0.022);
      }, null],
    }), 0, false, 0.026);
    for (let i = 0; i < 9; i++) pen.ball(look.pale, -0.34 + i * 0.085, -0.34 - (i % 3) * 0.02, 0.055, undefined, 0, 0.012);
    pen.form(steel, (c) => {
      c.moveTo(-0.44, -0.34);
      c.lineTo(0.48, -0.34);
      c.quadraticCurveTo(0.44, -0.07, 0.24, -0.06);
      c.lineTo(-0.22, -0.06);
      c.quadraticCurveTo(-0.42, -0.07, -0.44, -0.34);
    });
    pen.line(look.pale, 0.04, [-0.43, -0.33], [0.47, -0.33]);
    for (const x of [-0.24, 0.24]) pen.ball(gold, x, -0.03, 0.045, 0.036);
    for (const [x, y, r] of [[-0.5, -0.5, 0.04], [-0.6, -0.4, 0.026], [-0.56, -0.62, 0.02]]) pen.arc(line, 0.012, x, y, r, 0, TAU);
  },
  // Grandmother on the lid of the big pot
  (pen, yard) => {
    const { look, steel, line, red } = yard;
    pen.ball(steel, 0, -0.04, 0.38, 0.09);
    pen.disc(light(look, steel, 0.5), 0, -0.06, 0.3, 0.055);
    sledger(pen, { ...yard.wear(3), hat: 'none', style: 2, legs: 'skirt', hair: look.single ? yard.wear(3).hair : lerpColor(line, look.pale, 0.74), build: 1.2 }, 0, -0.06, 0.6, { ...SIT, neck: [0, -0.42], hands: [[0.2, -0.34], [0.26, -0.36]], feet: [[0.24, 0], [0.3, 0.01]], mood: 'laugh' }, {
      held: [null, (q) => {
        q.box(red, -0.06, 0, 0.18, 0.14, 0.03, 0.022);
        q.arc(red, 0.024, 0.03, 0, 0.05, Math.PI, TAU);
      }],
    });
    for (const s of [-1, 1]) pen.curve(line, 0.018, [[s * 0.44, -0.16], [s * 0.54, -0.06], [s * 0.4, 0.04]]);
  },
  // Seven on one board
  (pen, yard) => {
    const { wood, look } = yard;
    pen.limb(wood, [[-0.78, -0.04], [0.6, -0.04], [0.78, -0.1], [0.82, -0.22]], [0.035, 0.035, 0.035, 0.03]);
    pen.line(light(look, wood, 0.45), 0.018, [-0.7, -0.05], [0.56, -0.05]);
    const moods: readonly Mood[] = ['open', 'laugh', 'shut', 'laugh', 'puff', 'laugh', 'smile'];
    for (let i = 0; i < 7; i++) {
      const last = i === 0;
      pen.at(-0.66 + i * 0.19, -0.06, i % 3 === 1 ? 0.42 : 0.47, (p) => drawPerson(p, { ...yard.wear(4 + i), child: true }, { ...SIT, neck: last ? [-0.12, -0.38] : [0, -0.42], hands: last ? [[-0.3, -0.7], [0.14, -0.74]] : [[0.24, -0.34], [0.28, -0.32]], arms: last ? [-1, 1] : undefined, feet: [[0.26, 0], [0.3, 0.01]], mood: moods[i] }), 0, false, 0.032);
    }
  },
  // On the belly
  (pen, yard) => {
    sledge(pen, yard, 0.04, 0.74);
    pen.at(-0.02, -0.21, 0.6, (p) => drawPerson(p, yard.wear(11), { hip: [-0.18, -0.02], neck: [0.15, -0.05], hands: [[0.46, 0.0], [0.46, 0.04]], feet: [[-0.62, -0.12], [-0.6, 0.02]], legs: [1, 1], nod: -1.1, mood: 'laugh', point: true }), 0, false, 0.026);
  },
  // This one has become a snowball
  (pen, yard) => {
    const { snow, shade, line } = yard;
    const wear = yard.wear(12);
    for (const [a, r] of [[-2.5, 0.52], [-1.1, 0.54], [0.5, 0.5]] as const) {
      pen.limb(a < -2 ? wear.top : wear.low, [polar(0.2, a, 0, -0.32), polar(r, a, 0, -0.32)], [0.055, 0.045]);
      if (a < -2) pen.ball(wear.trim, ...polar(r + 0.02, a, 0, -0.32), 0.05);
      else pen.at(...polar(r, a, 0, -0.32), 0.62, (p) => p.box(wear.shoe, -0.06, -0.06, 0.16, 0.11, 0.04, 0.03), a + 1.4);
    }
    pen.ball(snow, 0, -0.32, 0.33);
    pen.curve(shade, 0.04, Array.from({ length: 15 }, (_, i): Dot => polar(0.03 + i * 0.0165, 2.1 + i * 0.52, 0, -0.32)));
    pen.at(0.17, -0.44, 0.115, (h) => drawHead(h, wear, 1, 'open'), 0.7, false, 0.13);
    pen.ball(snow, 0.02, -0.4, 0.09, undefined, 0, 0);
    pen.arc(line, 0.014, -0.46, -0.4, 0.16, 2.4, 3.9);
    pen.arc(line, 0.014, -0.5, -0.4, 0.22, 2.6, 3.7);
  },
  // Reading, and warm feet
  (pen, yard) => {
    const { look, wood, colors, gold, line } = yard;
    const cloth = colors[1 % colors.length];
    for (const x of [-0.24, 0.2]) pen.line(line, 0.045, [x, -0.1], [x, -0.03]);
    pen.curve(wood, 0.045, [[-0.36, -0.02], [0.3, -0.02], [0.42, -0.1]]);
    pen.blob(cloth, [[-0.34, -0.14], [-0.38, -0.62], [-0.24, -0.76], [-0.08, -0.66], [-0.06, -0.3], [0.2, -0.26], [0.22, -0.12]]);
    sledger(pen, { ...yard.wear(13), style: 6 }, 0, -0.18, 0.56, { ...SIT, hands: [[0.2, -0.4], [0.23, -0.38]], nod: 0.16, mood: 'smile' }, {
      held: [null, (q) => q.poly(look.pale, [[-0.06, -0.12], [0.05, -0.08], [0.18, -0.14], [0.18, 0.05], [0.05, 0.1], [-0.06, 0.06]], 0.024)],
    });
    pen.blob(cloth, [[-0.26, -0.12], [-0.28, -0.34], [-0.12, -0.38], [0.16, -0.36], [0.24, -0.28], [0.18, -0.12]]);
    for (const x of [-0.16, 0, 0.12]) pen.disc(gold, x, -0.22, 0.026);
  },
  // The cat has taken the frying pan
  (pen, yard) => {
    const { line, look, wood } = yard;
    pen.limb(wood, [[-0.3, -0.1], [-0.52, -0.2], [-0.72, -0.24]], [0.035, 0.03, 0.036]);
    pen.at(0.04, -0.08, 0.5, (p) => drawCat(p, near(look, 30, 0.6), line, 'sit'), 0, false, 0.045);
    pen.form(lerpColor(line, look.pale, 0.2), (c) => {
      c.moveTo(-0.38, -0.16);
      c.lineTo(0.42, -0.16);
      c.lineTo(0.32, -0.02);
      c.lineTo(-0.28, -0.02);
      c.closePath();
    });
    pen.line(look.pale, 0.016, [-0.32, -0.12], [0.34, -0.12]);
  },
  // Two, and soon only one
  (pen, yard) => {
    const wear = yard.wear(15);
    sledge(pen, yard, 0.1, 0.72);
    sledger(pen, yard.wear(14), 0.12, -0.13, 0.56, { ...SIT, mood: 'laugh' });
    sledger(pen, { ...wear, hat: 'none' }, -0.42, -0.24, 0.54, { hip: [0, -0.16], neck: [-0.14, -0.44], hands: [[-0.4, -0.62], [0.2, -0.66]], feet: [[0.32, -0.34], [0.36, -0.14]], arms: [-1, 1], legs: [-1, -1], mood: 'open' });
    pen.at(-0.7, -0.76, 0.06, (h) => drawHat(h, 'bobble', wear.hatColor, false), -0.7, false, 0.14);
  },
  // A swimming ring floats on snow as well
  (pen, yard) => {
    const { look, gold, red, line } = yard;
    sledger(pen, { ...yard.wear(16), child: true }, -0.02, -0.12, 0.54, { ...SIT, hands: [[-0.24, -0.66], [0.26, -0.6]], arms: [-1, 1], mood: 'laugh' });
    pen.limb(gold, [[0.3, -0.14], [0.42, -0.34], [0.42, -0.46]], [0.08, 0.06, 0.09]);
    pen.facet(red, [0.49, -0.5], [0.62, -0.44], [0.49, -0.42]);
    pen.disc(line, 0.45, -0.5, 0.018);
    pen.ball(gold, 0, -0.11, 0.4, 0.11);
    for (const x of [-0.26, -0.04, 0.18]) pen.disc(look.pale, x, -0.1, 0.045, 0.034);
  },
  // Too high, that jump
  (pen, yard) => {
    const { snow, shade, line } = yard;
    pen.at(-0.62, 0.1, 1, (p) => {
      p.form(snow, (c) => {
        c.moveTo(-0.5, 0);
        c.quadraticCurveTo(-0.06, -0.02, 0.18, -0.42);
        c.quadraticCurveTo(0.26, -0.46, 0.27, -0.36);
        c.lineTo(0.3, 0.02);
        c.closePath();
      });
      p.poly(yard.red, [[0.16, -0.02], [0.16, -0.62], [0.36, -0.54], [0.18, -0.46], [0.18, -0.02]], 0.014);
      for (const [x, y] of [[-0.04, -0.08], [0.06, -0.2]]) p.line(shade, 0.024, [x, y], [0.22, y]);
    }, -0.36);
    pen.at(0.18, -0.62, 1, (p) => sledge(p, yard, 0, 0.64), 0.35);
    sledger(pen, yard.wear(17), 0.0, -0.92, 0.58, { hip: [0, -0.1], neck: [0.04, -0.42], hands: [[-0.28, -0.6], [0.32, -0.6]], feet: [[-0.2, 0.2], [0.26, 0.18]], arms: [1, -1], legs: [1, -1], face: 0, mood: 'open' });
    for (const x of [-0.24, 0.02, 0.26]) pen.line(line, 0.016, [x, -0.28 + x * 0.3], [x, -0.12 + x * 0.3]);
  },
];

function fir(pen: Pen, { wood, snow }: Yard, leaf: string, x: number, y: number, h: number) {
  pen.line(deep(pen.look, wood, 0.4), h * 0.09, [x, y], [x, y - h * 0.26]);
  for (const [k, w] of [[0.14, 0.33], [0.38, 0.27], [0.62, 0.2]] as const) {
    pen.poly(leaf, [[x - w * h, y - h * k], [x + w * h, y - h * k], [x, y - h * (k + 0.42)]], 0.018);
    pen.poly(snow, [[x, y - h * (k + 0.42)], [x + w * h * 0.52, y - h * (k + 0.2)], [x + w * h * 0.22, y - h * (k + 0.23)], [x, y - h * (k + 0.16)], [x - w * h * 0.24, y - h * (k + 0.24)], [x - w * h * 0.5, y - h * (k + 0.21)]], 0);
  }
}
function snowman(pen: Pen, { snow, line, look, red, wood }: Yard, color: string, waves: boolean) {
  for (const s of [-1, 1]) {
    pen.line(wood, 0.026, [s * 0.12, -0.42], [s * 0.3, waves && s > 0 ? -0.64 : -0.36]);
    pen.line(wood, 0.018, [s * 0.25, waves && s > 0 ? -0.58 : -0.375], [s * 0.33, waves && s > 0 ? -0.56 : -0.44]);
  }
  pen.ball(snow, 0, -0.16, 0.2, 0.18);
  pen.ball(snow, 0, -0.4, 0.145);
  pen.ball(snow, 0, -0.6, 0.11);
  for (const y of [-0.44, -0.36]) pen.disc(line, 0.02, y, 0.014);
  for (const s of [-1, 1]) pen.disc(line, 0.02 + s * 0.035, -0.62, 0.012);
  pen.facet(near(look, 28, 0.6), [0.03, -0.6], [0.03, -0.57], [0.15, -0.575]);
  pen.limb(color, [[-0.1, -0.51], [0.1, -0.51]], [0.024, 0.024], 0.014);
  pen.limb(color, [[0.07, -0.5], [0.1, -0.34]], [0.022, 0.024], 0.014);
  pen.box(red, -0.08, -0.82, 0.16, 0.13, 0.02, 0.016);
  pen.box(red, -0.13, -0.71, 0.26, 0.03, 0.012, 0.014);
}
function hut(pen: Pen, { look, line, wood, red, gold, snow }: Yard, cloud: string) {
  pen.form(cloud, (c) => {
    for (const [x, y, r] of [[0.24, -0.84, 0.05], [0.3, -0.94, 0.07], [0.42, -1.04, 0.095], [0.58, -1.12, 0.12]]) {
      c.moveTo(x + r, y);
      c.arc(x, y, r, 0, TAU);
    }
  }, 0);
  pen.box(lerpColor(line, look.pale, 0.45), 0.17, -0.8, 0.12, 0.26, 0.01);
  pen.poly(wood, [[-0.42, 0], [-0.42, -0.36], [0, -0.66], [0.42, -0.36], [0.42, 0]]);
  for (const y of [-0.08, -0.17, -0.26, -0.35, -0.44]) pen.line(deep(look, wood, 0.32), 0.013, [y < -0.38 ? -0.28 : -0.41, y], [y < -0.38 ? 0.28 : 0.41, y]);
  pen.line(line, 0.14, [-0.52, -0.33], [0, -0.69], [0.52, -0.33]);
  pen.line(snow, 0.1, [-0.52, -0.34], [0, -0.7], [0.52, -0.34]);
  pen.box(red, -0.3, -0.27, 0.17, 0.27, [0.08, 0.08, 0, 0]);
  pen.box(gold, 0.04, -0.28, 0.24, 0.16, 0.01);
  pen.line(line, 0.018, [0.16, -0.28], [0.16, -0.12]);
  pen.line(line, 0.018, [0.04, -0.2], [0.28, -0.2]);
  for (const [x, w] of [[-0.62, 0.1], [0.62, 0.12]]) pen.ball(snow, x, 0, w, 0.06, 0, 0);
}

/** What goes up again on the lift */
const PASSENGERS: readonly Rider[] = [
  (pen, yard) => pen.at(-0.02, 0, 0.5, (p) => {
    drawDog(p, near(yard.look, 32, 0.56), yard.line, yard.red, true);
    p.limb(yard.gold, [[-0.02, -0.7], [0.22, -0.64]], [0.05, 0.05]);
    p.limb(yard.gold, [[-0.04, -0.7], [-0.2, -0.62], [-0.34, -0.7]], [0.05, 0.045, 0.05]);
  }, 0, false, 0.045),
  () => {},
  (pen, yard) => {
    sledger(pen, { ...yard.wear(20), child: true }, 0, -0.02, 0.52, { ...SIT, feet: [[0.2, 0.18], [0.24, 0.2]], hands: [[-0.1, -0.62], [0.2, -0.26]], arms: [-1, 1], mood: 'smile' });
    pen.at(0.34, 0.06, 1, (p) => sledge(p, yard, 0, 0.5), 1.35);
  },
];

// scheme-mode: semantic — bg tints the snow, foregrounds paint coats, sledges and tracks
export const sledgeHillTracks: PatternGenerator = {
  name: 'sledge-hill-tracks',
  displayName: 'Sledge Hill Tracks',
  description:
    'First snow day on the big hill: zigzag tracks fold down between firs and snowmen to a grandmother on a pot lid, a bathtub, seven children on one board, a cat in a frying pan and a jump that is too high. The dog takes the lift.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hillSize = getParam(options, paramDefs, 'hillSize');
    const tracks = getParam(options, paramDefs, 'tracks');
    const riders = getParam(options, paramDefs, 'riders');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.225, 54) * hillSize;
    const [slideX, slideY, firstRider, firstHue, firstLift, riderStep, slant] = rolls(forkRand(rand), 7);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const hillAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const line = lerpColor(ink, look.brights[0], 0.05);
    const colors = look.single ? [0.36, 0.62, 0.48].map((level) => toned(look, look.brights[0], level)) : look.brights.map((color, i) => toned(look, color, 0.5 + [0, 0.12, -0.06][i % 3]));
    const blue = look.single ? look.brights[0] : nearestHue(look.brights, 215);
    const snow = night ? toned(look, lerpColor(bg, blue, 0.5), 0.26) : lerpColor(pale, lerpColor(bg, blue, 0.12), 0.4);
    const shade = night ? lerpColor(snow, ink, 0.24) : lerpColor(snow, toned(look, blue, 0.62), 0.24);
    const fresh = night ? lerpColor(snow, pale, 0.88) : lerpColor(pale, '#ffffff', look.single ? 0 : 0.4);
    const leaf = toned(look, look.single ? look.brights[0] : nearestHue(look.brights, 150), night ? 0.42 : 0.36);
    pen.flat(snow, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    // Lanes run down the hill, and all of them fold at the same height
    const [lane, fold, swing] = [1.12, 0.6, 0.46];
    const lean = (slant < 0.5 ? -1 : 1) * 0.16;
    const [offX, offY] = [(slideX - 0.5) * lane, (slideY - 0.5) * fold * 2];
    const wave = (t: number) => (Math.asin(0.975 * Math.sin(t * Math.PI)) * 2) / Math.PI / 0.86;
    const slope = (col: number, y: number) => offX + col * lane + y * lean + wave((y - offY) / fold + 0.5) * swing;
    const reach = halfX + Math.abs(lean) * halfY + 1.2;
    const [firstCol, lastCol] = [Math.floor((-reach - offX) / lane), Math.ceil((reach - offX) / lane)];
    // Soft drifts
    for (let j = Math.floor(-halfY / 1.05) - 1; j <= halfY / 1.05 + 1; j++) for (let i = Math.floor(-halfX / 2.2) - 1; i <= halfX / 2.2 + 1; i++) {
      const [dx, dy, wide, tone] = rolls(hillAt(j, i), 4);
      const [x, y, w] = [(i + dx) * 2.2, (j + dy) * 1.05, 0.8 + wide * 0.8];
      pen.form(lerpColor(snow, tone < 0.6 ? shade : fresh, 0.5), (c) => {
        c.moveTo(x - w, y);
        c.bezierCurveTo(x - w * 0.4, y - 0.34, x + w * 0.4, y - 0.3, x + w, y);
        c.bezierCurveTo(x + w * 0.4, y - 0.12, x - w * 0.4, y - 0.14, x - w, y);
      }, 0);
    }

    // Every lane has a rider in every third fold
    const every = 3;
    const lift = (col: number) => wrap(col + Math.floor(firstLift * 6), 6) === 0;
    const stride = pick([1, 3, 5, 9, 11, 13], riderStep);
    const slotY = (col: number, k: number) => offY + (k * every + wrap(col * 2, every)) * fold + fold * 0.62;
    const spots: { x: number; y: number; draw: () => void }[] = [];
    const taken: Dot[] = [];
    const kinds = RIDERS.length + 2;
    const yardAt = (col: number, k: number): Yard => ({
      look,
      line,
      wood: lerpColor(near(look, 28, 0.5), near(look, 36, 0.62), 0.4),
      gold: near(look, 45, 0.76),
      red: near(look, 5, 0.5),
      leaf,
      steel: lerpColor(ink, pale, 0.68),
      snow: fresh,
      shade,
      colors,
      wear: (n) => {
        const own = wearOf(look, wearAt(col, k, n), snow, colors);
        const hats: readonly Hat[] = ['bobble', 'bobble', 'cap', 'scarf', 'bobble', 'helmet'];
        return { ...own, hat: hats[n % hats.length], sleeve: 0.95, legs: 'trousers' };
      },
    });
    for (let col = firstCol; col <= lastCol; col++) {
      if (lift(col)) {
        // The lift goes straight up
        const at = (y: number): Dot => [offX + col * lane + y * lean, y];
        for (let k = Math.floor(-halfY / 2.4) - 1; k * 2.4 < halfY + 2.6; k++) {
          const [x, y] = at(offY + k * 2.4);
          taken.push([x, y - 0.2], [x, y + 0.7], [x, y + 1.5]);
          const yard = yardAt(col, k);
          spots.push({ x, y: y + 0.3, draw: () => pen.at(x, y + 0.3, 1, (p) => {
            p.poly(yard.steel, [[-0.06, 0], [-0.035, -1.24], [0.035, -1.24], [0.06, 0]]);
            p.box(yard.steel, -0.26, -1.28, 0.52, 0.07, 0.02);
            for (const s of [-1, 1]) p.ball(line, s * 0.22, -1.26, 0.045);
            p.ball(fresh, 0, 0, 0.18, 0.07, 0, 0);
          }) });
          for (const [half, dy] of [[0, 0.75], [1, 1.95]] as const) {
            const [cx, cy] = at(y + dy);
            const who = wrap(k * 2 + half + Math.floor(firstRider * 5), PASSENGERS.length);
            spots.push({ x: cx, y: cy + 0.01, draw: () => pen.at(cx + 0.22, cy, 0.94, (p) => {
              const top: Dot = [lean * -0.86, -0.86];
              p.line(line, 0.036, top, [-0.17, -0.7], [-0.19, 0.0]);
              p.disc(line, ...top, 0.045);
              PASSENGERS[who](p, yard);
              p.line(line, 0.05, [-0.2, 0.0], [0.24, 0.0]);
              p.line(yard.red, 0.03, [-0.2, 0.0], [0.24, 0.0]);
            }) });
          }
        }
        const [top, bottom] = [at(-halfY - 3), at(halfY + 3)];
        spots.push({ x: 0, y: -1e6, draw: () => {
          for (const s of [-1, 1]) pen.line(line, 0.02, [top[0] + s * 0.22, top[1]], [bottom[0] + s * 0.22, bottom[1]]);
        } });
        continue;
      }
      for (let k = Math.floor((-halfY - offY) / (fold * every)) - 2; k <= Math.ceil((halfY - offY) / (fold * every)) + 2; k++) {
        const y = slotY(col, k);
        const x = slope(col, y);
        const [there, more] = rolls(cellAt(col, k), 2);
        const serial = col * 5 + k * 3;
        const kind = wrap(serial * stride + Math.floor(firstRider * kinds), kinds);
        const yard = yardAt(col, k);
        const right = slope(col, y + 0.05) > slope(col, y - 0.05);
        taken.push([x, y - 0.25]);
        if (kind >= RIDERS.length || there > riders) {
          if (kind === RIDERS.length) {
            taken.push([x - 0.3, y - 0.5], [x + 0.3, y - 0.5]);
            spots.push({ x, y, draw: () => pen.at(x, y + 0.1, 0.98, (p) => hut(p, yard, lerpColor(snow, night ? pale : line, 0.16))) });
          } else if (kind !== RIDERS.length + 1 && more < 0.6) spots.push({ x, y, draw: () => {
            for (const [dx, dy, h] of [[0.02, -0.16, 0.7], [-0.27, 0, 0.62], [0.3, 0.06, 0.5]] as const) {
              pen.disc(shade, x + dx + 0.04, y + dy, 0.22, 0.05);
              fir(pen, yard, dx > 0.1 ? leaf : deep(look, leaf, dx < 0 ? 0.08 : 0.2), x + dx, y + dy, h);
            }
          } });
          else spots.push({ x, y, draw: () => {
            for (const [dx, s] of [[-0.16, 0.92], [0.28, 0.66]] as const) pen.at(x + dx, y + (1 - s) * 0.1, s, (p) => snowman(p, yard, colors[wrap(col + (dx > 0 ? 1 : 0), colors.length)], more < 0.8), 0, dx > 0);
          } });
          continue;
        }
        // Its track comes down from above
        const long = mix(1.2, every - 0.2, (tracks - 0.25) / 0.75) * fold;
        const tint = lerpColor(shade, colors[wrap(col * 2 + k + Math.floor(firstHue * colors.length), colors.length)], look.single ? 0.2 : 0.42);
        const steps = 60;
        const path = Array.from({ length: steps + 1 }, (_, i): Dot => [slope(col, y - long + (i / steps) * long), y - long + (i / steps) * long]);
        const broad = mix(0.15, 0.25, tracks);
        const groove = night ? lerpColor(tint, pale, 0.3) : lerpColor(tint, line, 0.34);
        const bed = night ? lerpColor(tint, snow, 0.3) : lerpColor(tint, snow, 0.45);
        for (const [color, w] of [[groove, broad], [bed, broad - mix(0.056, 0.086, tracks)]] as const) pen.stroke(color, w, (c) => {
          c.lineCap = 'butt';
          for (const point of path) c.lineTo(...point);
        });
        // Snow flies in the corners
        for (let f = 1; f < long / fold; f++) {
          const cy = offY + (Math.floor((y - offY) / fold) - f + 1) * fold;
          if (cy < y - long + 0.1 || cy > y - 0.2) continue;
          const cx = slope(col, cy);
          const out = Math.sign(cx - (offX + col * lane + cy * lean));
          spray(pen, yard, cx + out * 0.09, cy + 0.03, out);
        }
        spots.push({ x, y, draw: () => pen.at(x, y + 0.03, kind === 6 ? 0.86 : 0.94, (p) => {
          p.disc(withAlpha(night ? ink : shade, night ? 0.35 : 0.8), 0.05, 0.03, 0.5, 0.07);
          RIDERS[kind](p, yard);
          if (kind !== 11) spray(p, yard, kind === 4 ? -0.74 : -0.36, 0.0, -1);
        }, (right ? 1 : -1) * (kind === 4 ? 0.3 : 0.36), !right) });
      }
      // Trees and fences between two lanes
      for (let k = Math.floor((-halfY - offY) / fold) - 1; k <= (halfY - offY) / fold + 2; k++) {
        const [there, dx, dy, size, what] = rolls(cellAt(col, k, 1), 5);
        const y = offY + (k + dy * 0.7) * fold;
        const x = slope(col, y) + lane * 0.5 + (dx - 0.5) * 0.12;
        if (there > 0.62 || taken.some(([tx, ty]) => Math.abs(tx - x) < 0.6 && Math.abs(ty - (y - 0.25)) < 0.6)) continue;
        const next = [0, 1, 2].some((d) => { const sy = slotY(col + 1, d + Math.floor((y - offY) / (fold * every)) - 1); return Math.abs(slope(col + 1, sy) - x) < 0.86 && Math.abs(sy - y) < 0.6; });
        if (next || lift(col + 1)) continue;
        taken.push([x, y - 0.25]);
        const yard = yardAt(col, 500 + k);
        if (what < 0.82) spots.push({ x, y, draw: () => {
          pen.disc(shade, x + 0.04, y, 0.22, 0.05);
          fir(pen, yard, what < 0.4 ? leaf : deep(look, leaf, 0.16), x, y, 0.56 + size * 0.26);
        } });
        else spots.push({ x, y, draw: () => {
          for (const d of [-0.24, 0, 0.24]) {
            pen.line(line, 0.062, [x + d, y], [x + d, y - 0.24]);
            pen.line(yard.wood, 0.036, [x + d, y], [x + d, y - 0.24]);
            pen.ball(fresh, x + d, y - 0.26, 0.05, 0.03, 0, 0.012);
          }
          for (const h of [0.08, 0.17]) {
            pen.line(line, 0.05, [x - 0.34, y - h], [x + 0.34, y - h]);
            pen.line(yard.wood, 0.026, [x - 0.34, y - h], [x + 0.34, y - h]);
          }
        } });
      }
    }
    for (const spot of spots.sort((a, b) => a.y - b.y || a.x - b.x)) spot.draw();
    ctx.restore();
  },
};
