import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hornSize', label: 'Horn Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'music', label: 'Music', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'garden', label: 'Garden', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Gramophones ─────────

interface Bed {
  look: Look;
  line: string;
  stem: string;
  leaf: string;
  leafDark: string;
  gold: string;
  wood: string;
  woodDark: string;
  record: string;
  cream: string;
  red: string;
  /** Colours of this plant */
  horn: string;
  inside: string;
  rib: string;
  size: number;
}

/** A horn that opens towards +x. Its tube starts at [0, 0]; the mouth is about 1.2 high. */
function horn(pen: Pen, b: Bed, style: number) {
  const lobes = [7, 9, 6, 11][style % 4];
  const pointed = style % 4 === 2;
  const [cx, rx, ry] = [0.94, 0.27, 0.62];
  const { look } = b;
  const edge = (i: number, grow = 1): Dot => {
    const a = (i / (lobes * 8)) * TAU;
    const wave = pointed ? 1 - Math.abs(((i / 8) % 1) * 2 - 1) * 0.3 : 0.84 + Math.abs(Math.sin((i / 8) * Math.PI)) * 0.2;
    return [cx + Math.cos(a) * rx * wave * grow, Math.sin(a) * ry * wave * grow];
  };
  const bell = (c: Ctx) => {
    c.moveTo(-0.02, -0.055);
    c.bezierCurveTo(0.42, -0.08, 0.72, -0.24, cx, -ry * 0.9);
    c.lineTo(cx, ry * 0.9);
    c.bezierCurveTo(0.72, 0.24, 0.42, 0.08, -0.02, 0.055);
    c.closePath();
  };
  pen.form(b.horn, bell, 0.035);
  pen.clip(bell, () => {
    pen.form(withAlpha(b.line, 0.2), (c) => {
      c.moveTo(0, 0.02);
      c.bezierCurveTo(0.5, 0.03, 0.75, 0.16, cx, 0.3);
      c.lineTo(cx, 0.8);
      c.lineTo(0, 0.4);
      c.closePath();
    }, 0);
    pen.stroke(b.rib, 0.026, (c) => {
      for (const t of [-0.62, -0.2, 0.24, 0.66]) {
        c.moveTo(0.1, t * 0.06);
        c.bezierCurveTo(0.44, t * 0.1, 0.72, t * 0.3, cx, t * ry * 0.95);
      }
    });
  });
  for (const [x, h] of [[0.03, 0.085], [0.2, 0.1]]) pen.box(b.gold, x - 0.025, -h, 0.05, h * 2, 0.02, 0.022);
  // The mouth with its petals
  const mouth = (grow: number) => (c: Ctx) => {
    for (let i = 0; i < lobes * 8; i++) c.lineTo(...edge(i, grow));
    c.closePath();
  };
  pen.form(b.gold, mouth(1.07), 0.035);
  pen.form(b.inside, mouth(0.98), 0);
  pen.clip(mouth(0.98), () => {
    for (let i = 0; i < lobes; i++) pen.facet(b.rib, [cx - 0.09, 0], edge(i * 8 + 1.6, 1.1), edge(i * 8 + 4, 1.16), edge(i * 8 + 6.4, 1.1));
    pen.disc(b.inside, cx - 0.06, 0, rx * 0.56, ry * 0.52);
    pen.disc(b.horn, cx - 0.07, 0, rx * 0.44, ry * 0.4);
    pen.disc(deep(look, b.horn, 0.7), cx - 0.085, 0, rx * 0.28, ry * 0.25);
  });
  pen.stroke(withAlpha(b.cream, 0.8), 0.022, (c) => {
    for (let i = Math.round(lobes * 5.2); i < lobes * 6.6; i++) c.lineTo(...edge(i, 1.025));
  });
}

function bud(pen: Pen, b: Bed) {
  pen.form(b.horn, (c) => {
    c.moveTo(-0.02, -0.04);
    c.bezierCurveTo(0.2, -0.24, 0.42, -0.2, 0.68, 0);
    c.bezierCurveTo(0.42, 0.2, 0.2, 0.24, -0.02, 0.04);
    c.closePath();
  }, 0.035);
  pen.form(b.rib, (c) => {
    c.moveTo(0.12, 0);
    c.quadraticCurveTo(0.36, -0.14, 0.66, 0);
    c.quadraticCurveTo(0.36, 0.05, 0.12, 0);
  }, 0);
  pen.box(b.gold, -0.02, -0.075, 0.06, 0.15, 0.02, 0.026);
}

/** A long leaf that bends like a whip */
function blade(pen: Pen, color: string, dark: string, from: Dot, bend: Dot, tip: Dot, wide = 0.07) {
  pen.form(color, (c) => {
    c.moveTo(...from);
    c.quadraticCurveTo(bend[0] - wide, bend[1] - wide, ...tip);
    c.quadraticCurveTo(bend[0] + wide, bend[1] + wide, ...from);
  }, 0.022);
  pen.stroke(dark, 0.012, (c) => {
    c.moveTo(...from);
    c.quadraticCurveTo(...bend, ...tip);
  });
}

/** The stalk, and the flower at its end */
function bloom(pen: Pen, b: Bed, points: readonly Dot[], turn: number, size: number, style: number, closed = false) {
  const [x, y] = points[points.length - 1];
  const mirror = Math.cos(turn) < 0;
  pen.limb(b.stem, points, points.map((_, i) => mix(0.05, 0.03, i / (points.length - 1)) * (0.7 + size * 0.4)), 0.024);
  pen.at(x, y, size * b.size, (p) => (closed ? bud(p, b) : horn(p, b, style)), mirror ? turn + Math.PI : turn, mirror);
}

/** A record on the table, seen from the side */
function cabinet(pen: Pen, b: Bed, x: number, y: number, size = 1) {
  pen.at(x, y, size, (p) => {
    // Roots
    p.stroke(b.line, 0.05, (c) => roots(c));
    p.stroke(b.stem, 0.028, (c) => roots(c));
    p.box(b.wood, -0.27, -0.27, 0.54, 0.27, 0.03, 0.026);
    p.box(b.woodDark, -0.31, -0.05, 0.62, 0.07, 0.02, 0.024);
    p.box(b.woodDark, -0.31, -0.31, 0.62, 0.06, 0.02, 0.024);
    p.stroke(b.gold, 0.02, (c) => {
      for (const m of [-1, 1]) {
        c.moveTo(0, -0.09);
        c.bezierCurveTo(m * 0.12, -0.06, m * 0.22, -0.12, m * 0.18, -0.19);
        c.bezierCurveTo(m * 0.15, -0.24, m * 0.08, -0.2, m * 0.11, -0.16);
      }
    });
    p.disc(b.gold, 0, -0.17, 0.03);
    p.ball(b.record, 0, -0.33, 0.25, 0.055, 0, 0.022);
    p.disc(b.horn, 0, -0.33, 0.08, 0.018);
  });
}
function roots(c: Ctx) {
  for (const [x, dx, dy] of [[-0.24, -0.2, 0.12], [-0.1, -0.06, 0.2], [0.1, 0.09, 0.18], [0.24, 0.2, 0.13]]) {
    c.moveTo(x, 0);
    c.quadraticCurveTo(x + dx * 0.2, dy, x + dx, dy);
  }
}

/** Records lie on the water like leaves */
function pad(pen: Pen, b: Bed, x: number, y: number, r: number, label: string) {
  pen.ball(b.record, x, y, r, r * 0.36, 0, 0.022);
  pen.stroke(withAlpha(b.cream, 0.4), 0.01, (c) => {
    for (const k of [0.84, 0.68, 0.52]) {
      c.moveTo(x + r * k, y);
      c.ellipse(x, y, r * k, r * 0.36 * k, 0, 0, TAU);
    }
  });
  pen.stroke(withAlpha(b.cream, 0.65), 0.022, (c) => c.ellipse(x, y, r * 0.76, r * 0.27, 0, 3.5, 4.3));
  pen.disc(label, x, y, r * 0.34, r * 0.13);
  pen.disc(b.cream, x, y, r * 0.06, r * 0.03);
}

function bee(pen: Pen, b: Bed, x: number, y: number, size: number, turn: number, mirror: boolean) {
  pen.at(x, y, size, (p) => {
    for (const a of [-2.1, -1.35]) p.form(withAlpha(b.cream, 0.85), (c) => c.ellipse(Math.cos(a) * 0.36, Math.sin(a) * 0.44 - 0.06, 0.34, 0.19, a, 0, TAU), 0.05);
    p.ball(b.gold, 0, 0, 0.46, 0.3, 0, 0.06);
    p.clip((c) => c.ellipse(0, 0, 0.46, 0.3, 0, 0, TAU), () => {
      for (const sx of [-0.32, -0.08]) p.flat(b.line, sx, -0.4, 0.13, 0.8);
    });
    p.disc(b.line, 0.27, -0.06, 0.045);
    p.arc(b.line, 0.04, 0.29, 0.02, 0.09, 0.3, 1.8);
    p.curve(b.line, 0.04, [[0.3, -0.24], [0.4, -0.44], [0.52, -0.44]]);
  }, turn, mirror);
}

/** Tiny leaves in a band: that is the music */
function tune(pen: Pen, x: number, y: number, turn: number, long: number, much: number, colors: readonly string[], salt: number) {
  const n = 30;
  const groups = colors.map(() => [] as [number, number, number, number][]);
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    if ((salt + i * 0.618) % 1 > much) continue;
    const lane = (i % 3) - 1;
    const along = t * long;
    const off = Math.sin(t * 7 + salt * 6) * 0.14 * (0.3 + t) + lane * (0.075 + t * 0.13) + Math.sin(i * 2.4) * 0.02;
    const lean = Math.cos(t * 7 + salt * 6) * 0.5 + turn;
    groups[i % colors.length].push([x + Math.cos(turn) * along - Math.sin(turn) * off, y + Math.sin(turn) * along + Math.cos(turn) * off, lean, 0.036 + t * 0.026]);
  }
  groups.forEach((leaves, k) => pen.form(colors[k], (c) => {
    for (const [lx, ly, a, r] of leaves) {
      const [ux, uy] = [Math.cos(a) * r, Math.sin(a) * r];
      c.moveTo(lx - ux * 1.4, ly - uy * 1.4);
      c.quadraticCurveTo(lx - uy, ly + ux, lx + ux * 1.4, ly + uy * 1.4);
      c.quadraticCurveTo(lx + uy, ly - ux, lx - ux * 1.4, ly - uy * 1.4);
    }
  }, 0));
}

// ── In the garden ─────────

const POSES = {
  crank: { hip: [-0.03, -0.45], neck: [0.09, -0.75], hands: [[0.22, -0.62], [0.32, -0.42]], feet: [[-0.17, 0], [0.12, 0]], mood: 'puff', nod: 0.1 },
  water: { hip: [0, -0.46], neck: [0.05, -0.77], hands: [[0.18, -0.6], [0.26, -0.58]], feet: [[-0.09, 0], [0.1, 0]] },
  dance: { hip: [0, -0.47], neck: [0.02, -0.79], hands: [[0.17, -0.92], [0.24, -0.58]], feet: [[-0.1, 0], [0.09, 0]], mood: 'shut' },
  kick: { hip: [0, -0.47], neck: [-0.03, -0.79], hands: [[0.17, -0.92], [0.24, -0.58]], feet: [[-0.24, -0.18], [0.05, 0]], mood: 'laugh', nod: -0.12 },
  listen: { hip: [0, -0.45], neck: [0.09, -0.75], hands: [[-0.12, -0.56], [0.2, -0.9]], feet: [[-0.12, 0], [0.08, 0]], mood: 'shut', nod: 0.2 },
  rest: { hip: [0, -0.24], neck: [-0.2, -0.5], hands: [[-0.42, -0.6], [0.12, -0.3]], feet: [[0.36, -0.03], [0.44, 0]], mood: 'shut', nod: -0.2 },
} satisfies Record<string, Pose>;

interface Plot {
  pen: Pen;
  b: Bed;
  style: number;
  labels: readonly string[];
  /** Whether a helper of the garden is here today */
  here: (n: number) => boolean;
  person: (n: number, x: number, y: number, pose: Pose, extra?: Extras, mirror?: boolean, child?: boolean) => void;
  /** The mouths of the horns, for the music */
  sing: (x: number, y: number, turn: number, long: number) => void;
}

type Patch = (plot: Plot) => void;

const PATCHES: readonly Patch[] = [
  ({ pen, b, style, here, person, sing }) => {
    // Somebody has to wind it up
    sing(0.42, -1.3, -0.5, 1.0);
    blade(pen, b.leaf, b.leafDark, [-0.02, -0.28], [0.44, -0.5], [0.62, -0.26]);
    bloom(pen, b, [[-0.08, -0.3], [-0.26, -0.62], [-0.2, -0.95], [0.02, -1.06]], -0.42, 0.72, style);
    blade(pen, b.leaf, b.leafDark, [-0.16, -0.46], [-0.42, -0.86], [-0.68, -0.6]);
    cabinet(pen, b, 0.02, 0.02);
    const crank: Dot[] = [[-0.29, -0.15], [-0.4, -0.15], [-0.4, -0.26], [-0.48, -0.26]];
    pen.line(b.line, 0.052, ...crank);
    pen.line(b.gold, 0.03, ...crank);
    if (here(0)) person(0, -0.68, 0.06, POSES.crank);
  },
  ({ pen, b, style, labels, here, sing }) => {
    // The pond
    sing(-0.38, -1.12, -2.5, 0.9);
    sing(0.5, -0.74, -0.6, 0.7);
    bloom(pen, b, [[0.0, 0.2], [0.14, -0.3], [0.06, -0.72], [-0.08, -0.86]], -2.55, 0.62, style);
    bloom(pen, { ...b, horn: b.inside, inside: b.horn }, [[0.1, 0.22], [0.3, -0.14], [0.26, -0.42], [0.34, -0.54]], -0.6, 0.42, style + 1);
    bloom(pen, b, [[-0.14, 0.2], [-0.4, -0.04], [-0.44, -0.34]], -1.7, 0.5, style, true);
    for (const [i, [x, y, r]] of ([[-0.62, 0.14, 0.24], [0.5, 0.12, 0.27], [-0.12, 0.27, 0.3], [0.86, 0.3, 0.2], [-0.92, 0.36, 0.2], [0.36, 0.44, 0.24], [-0.46, 0.48, 0.23]] as const).entries()) pad(pen, b, x, y, r, labels[i % labels.length]);
    if (here(0)) pen.at(0.52, 0.09, 0.2, (p) => {
      // A frog on side one
      p.ball(b.leaf, 0, -0.36, 0.56, 0.4, 0, 0.08);
      for (const x of [-0.26, 0.26]) {
        p.ball(b.leaf, x, -0.78, 0.2, 0.2, 0, 0.08);
        p.disc(b.cream, x, -0.8, 0.12);
        p.disc(b.line, x, -0.8, 0.06);
        p.ball(b.leaf, x * 2, -0.08, 0.24, 0.12, 0, 0.07);
      }
      p.arc(b.line, 0.07, 0, -0.52, 0.3, 0.3, Math.PI - 0.3);
    });
  },
  ({ pen, b, style, here, person, sing }) => {
    // The last dance
    sing(0.12, -1.24, -2.2, 0.7);
    bloom(pen, b, [[0.62, 0.02], [0.8, -0.44], [0.7, -0.9], [0.5, -1.04]], -2.72, 0.66, style);
    bloom(pen, b, [[-0.7, 0.02], [-0.84, -0.36], [-0.74, -0.66], [-0.62, -0.74]], -0.5, 0.4, style + 2);
    blade(pen, b.leaf, b.leafDark, [0.64, 0.0], [0.92, -0.5], [1.04, -0.16]);
    cabinet(pen, b, 0.64, 0.05, 0.8);
    if (here(0)) {
      person(0, -0.27, 0.12, POSES.dance);
      person(1, -0.07, 0.12, POSES.kick, {}, true);
    }
  },
  ({ pen, b, style, here, sing }) => {
    // Too much bass
    sing(-0.4, -1.12, -2.7, 0.8);
    bloom(pen, b, [[0.34, 0.0], [0.6, -0.4], [0.46, -0.8], [0.22, -0.86]], -2.85, 0.92, style);
    blade(pen, b.leaf, b.leafDark, [0.4, -0.02], [0.8, -0.44], [0.94, -0.1]);
    cabinet(pen, b, 0.38, 0.04, 1.06);
    pen.form(b.woodDark, (c) => {
      c.moveTo(-0.96, 0.18);
      c.quadraticCurveTo(-0.72, -0.12, -0.5, -0.1);
      c.quadraticCurveTo(-0.26, -0.12, -0.04, 0.18);
      c.closePath();
    }, 0.026);
    if (here(0)) pen.at(-0.5, 0.0, 1, (p) => {
      const fur = lerpColor(b.line, b.wood, 0.36);
      p.box(fur, -0.17, -0.46, 0.34, 0.5, [0.17, 0.17, 0.02, 0.02], 0.026);
      p.ball(lerpColor(fur, b.cream, 0.4), 0, -0.17, 0.09, 0.1, 0, 0);
      for (const x of [-0.06, 0.06]) {
        p.stroke(b.cream, 0.03, (c) => c.arc(x, -0.32, 0.045, 0, TAU));
        p.line(b.cream, 0.022, [x * 2.4, -0.4], [x * 0.5, -0.36]);
      }
      p.ball(b.red, 0, -0.26, 0.045, 0.036, 0, 0.018);
      p.disc(b.line, 0, -0.17, 0.045, 0.05);
      p.limb(fur, [[-0.15, -0.16], [-0.32, -0.2], [-0.34, -0.42]], [0.05, 0.045, 0.045], 0.024);
      p.ball(b.red, -0.34, -0.45, 0.065, 0.055, 0, 0.022);
      p.limb(fur, [[0.15, -0.16], [0.24, -0.24], [0.17, -0.34]], [0.05, 0.045, 0.045], 0.024);
    });
  },
  ({ pen, b, style, here, sing }) => {
    // A concert for bees
    sing(0.08, -1.2, -0.9, 0.8);
    bloom(pen, b, [[-0.3, 0.0], [-0.52, -0.42], [-0.42, -0.84], [-0.24, -0.96]], -0.36, 0.7, style);
    blade(pen, b.leaf, b.leafDark, [-0.36, -0.1], [-0.72, -0.56], [-0.92, -0.2]);
    cabinet(pen, b, -0.3, 0.04, 0.9);
    pen.box(b.wood, 0.22, -0.1, 0.66, 0.06, 0.02, 0.024);
    for (const x of [0.3, 0.8]) pen.box(b.woodDark, x - 0.025, -0.05, 0.05, 0.16, 0, 0.02);
    if (here(0)) for (const [i, x] of [0.34, 0.55, 0.76].entries()) bee(pen, b, x, -0.17 - (i === 1 ? 0.03 : 0), 0.19, -0.2, true);
    if (here(1)) for (const [x, y, t] of [[0.62, -0.62, 0.2], [0.86, -0.92, -0.2]]) bee(pen, b, x, y, 0.19, t, true);
  },
  ({ pen, b, style, here, person, sing }) => {
    // Water twice a day, waltz once
    sing(0.52, -0.92, -0.9, 0.6);
    bloom(pen, b, [[0.34, 0.05], [0.24, -0.3], [0.36, -0.6], [0.46, -0.68]], -0.65, 0.46, style);
    bloom(pen, b, [[0.62, 0.05], [0.74, -0.18], [0.66, -0.4]], -1.75, 0.5, style, true);
    bloom(pen, b, [[0.1, 0.06], [0.0, -0.16], [0.06, -0.3]], -1.3, 0.36, style, true);
    for (const x of [0.1, 0.36, 0.62]) blade(pen, b.leaf, b.leafDark, [x, 0.06], [x + 0.14, -0.2], [x + 0.24, -0.02], 0.04);
    pen.form(b.woodDark, (c) => c.ellipse(0.36, 0.08, 0.46, 0.08, 0, 0, TAU), 0.024);
    if (here(0)) {
      person(0, -0.5, 0.08, POSES.water, { held: [null, (p) => {
        p.arc(b.line, 0.04, 0.06, 0.0, 0.1, Math.PI, TAU);
        p.poly(b.red, [[-0.04, 0.0], [0.17, 0.0], [0.19, 0.2], [-0.06, 0.2]], 0.024);
        p.line(b.line, 0.06, [0.17, 0.14], [0.36, -0.0]);
        p.line(b.red, 0.034, [0.17, 0.14], [0.36, -0.0]);
        p.poly(b.red, [[0.32, -0.04], [0.42, 0.02], [0.38, 0.06], [0.3, 0.02]], 0.02);
      }] });
      pen.stroke(withAlpha(b.cream, 0.9), 0.016, (c) => {
        for (let i = 0; i < 4; i++) {
          c.moveTo(-0.08 + i * 0.04, -0.2 + i * 0.01);
          c.quadraticCurveTo(0.02 + i * 0.05, -0.18, 0.04 + i * 0.06, 0.02);
        }
      });
    }
  },
  ({ pen, b, style, here, person, sing }) => {
    // Nobody disturbs this one
    sing(-0.06, -1.24, -2.0, 0.6);
    bloom(pen, b, [[0.7, 0.0], [0.94, -0.44], [0.72, -0.94], [0.44, -0.98]], -3.3, 0.7, style);
    blade(pen, b.leaf, b.leafDark, [0.74, 0], [0.62, -0.5], [0.42, -0.34]);
    cabinet(pen, b, 0.72, 0.05, 0.78);
    const cloth: Dot[] = [[-0.62, -0.42], [-0.34, -0.06], [0.02, -0.12]];
    pen.line(b.line, 0.05, [-0.66, -0.48], [-0.1, 0.12]);
    pen.line(b.line, 0.05, [-0.46, 0.12], [0.04, -0.16]);
    pen.curve(b.line, 0.1, cloth);
    pen.curve(b.red, 0.07, cloth);
    if (here(0)) person(0, -0.24, 0.04, POSES.rest);
  },
  ({ pen, b, style, here, person, sing }) => {
    // What is in there?
    sing(-0.46, -1.0, -2.3, 0.7);
    bloom(pen, b, [[0.0, 0.02], [-0.1, -0.5], [-0.16, -0.86], [-0.3, -0.9]], -2.9, 0.5, style + 1);
    bloom(pen, { ...b, horn: b.inside, inside: b.horn }, [[0.04, 0.02], [0.34, -0.34], [0.26, -0.66], [0.06, -0.6]], -3.5, 0.52, style);
    blade(pen, b.leaf, b.leafDark, [0.04, 0.0], [0.46, -0.4], [0.7, -0.08]);
    cabinet(pen, b, 0.06, 0.05, 0.9);
    if (here(0)) person(0, -0.74, 0.1, POSES.listen, {}, false, true);
    if (here(1)) bee(pen, b, 0.62, -0.66, 0.2, -0.2, true);
  },
];

// scheme-mode: semantic — bg tints the evening, foregrounds for horns, leaves and clothes
export const gramophoneFlowerGarden: PatternGenerator = {
  name: 'gramophone-flower-garden',
  displayName: 'Gramophone Flower Garden',
  description:
    'A garden where gramophones grow. Large horns bloom like lilies on long stalks, and records are the leaves on the pond. Bees sit on a bench and listen, a gardener winds up a flower, a couple dances, and a mole complains about the bass.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hornSize = getParam(options, paramDefs, 'hornSize');
    const music = getParam(options, paramDefs, 'music');
    const garden = getParam(options, paramDefs, 'garden');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.275, 80);
    const [slideX, slideY, first, firstHue, ...shuffle] = rolls(forkRand(rand), 4 + PATCHES.length);
    const placeAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);
    const order = PATCHES.map((_, i) => i).sort((a, b) => shuffle[a] - shuffle[b]);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.024);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.0, 1.48];
    const tone = (level: number) => toned(look, look.brights[0], level);
    const wash = (hue: number, level: number, plain: number) => (single ? tone(plain) : near(look, hue, level));
    const cream = lerpColor(pale, bg, night ? 0 : 0.02);
    const base: Omit<Bed, 'horn' | 'inside' | 'rib'> = {
      look, cream,
      line: lerpColor(ink, night ? bg : pale, 0.04),
      stem: wash(130, 0.44, 0.4),
      leaf: wash(130, 0.56, 0.52),
      leafDark: wash(130, 0.34, 0.3),
      gold: wash(46, 0.76, 0.82),
      wood: wash(26, 0.5, 0.56),
      woodDark: wash(22, 0.36, 0.34),
      record: lerpColor(ink, night ? bg : pale, 0.1),
      red: wash(4, 0.52, 0.5),
      size: hornSize,
    };
    const petals = single ? [tone(0.52), tone(0.76), tone(0.4)] : look.brights.map((color) => toned(look, color, 0.54));
    const hills = (single ? [0, 0, 0] : [140, 95, 185]).map((hue, i) => {
      if (night) return lerpColor(single ? tone(0.26 + i * 0.06) : near(look, hue, 0.3), bg, 0.35);
      return lerpColor(single ? tone(0.7) : near(look, hue, 0.72), pale, 0.16 + i * 0.13);
    });
    const water = night ? lerpColor(wash(215, 0.36, 0.42), bg, 0.2) : wash(215, 0.6, 0.6);
    const notes = [wash(46, 0.72, 0.84), cream, wash(345, night ? 0.66 : 0.5, 0.36)];

    pen.flat(hills[0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const offY = (slideY - 0.5) * 0.5 + 0.5;
    for (let row = Math.floor((-halfY - offY - 1) / down); row <= Math.ceil((halfY - offY + 1.6) / down); row++) {
      const y = offY + row * down;
      const offX = (slideX + (wrap(row, 2) ? 0.5 : 0)) * across;
      const [from, to] = [Math.floor((-halfX - offX - 1.7) / across), Math.ceil((halfX - offX + 1.7) / across)];
      const kindOf = (col: number) => order[wrap(col + row * 3 + Math.floor(first * PATCHES.length), PATCHES.length)];
      // Round beds, one in front of the other
      for (let col = from; col <= to; col++) {
        const x = offX + col * across;
        const pond = kindOf(col) === 1;
        const hill = hills[wrap(col * 2 + row, hills.length)];
        const rim = lerpColor(hill, night ? pale : base.stem, night ? 0.12 : 0.24);
        pen.form(hill, (c) => {
          c.ellipse(x, y + 0.86, 1.16, 1.06, 0, Math.PI, TAU);
          c.lineTo(x + 1.16, y + 3);
          c.lineTo(x - 1.16, y + 3);
          c.closePath();
        }, 0.03, base.line);
        for (const k of [0.92, 0.84]) pen.stroke(rim, 0.026, (c) => c.ellipse(x, y + 0.86, 1.16 * k, 1.06 * k, 0, Math.PI, TAU));
        if (pond) {
          pen.ball(cream, x, y + 0.32, 0.99, 0.42, 0, 0.026);
          pen.ball(water, x, y + 0.33, 0.93, 0.38, 0, 0.022);
          pen.stroke(withAlpha(cream, 0.6), 0.018, (c) => {
            for (const [dx, dy] of [[-0.4, 0.02], [0.2, 0.0], [0.62, 0.24], [-0.7, 0.28], [0.0, 0.42]]) {
              c.moveTo(x + dx - 0.1, y + 0.2 + dy);
              c.quadraticCurveTo(x + dx, y + 0.17 + dy, x + dx + 0.1, y + 0.2 + dy);
            }
          });
        }
      }
      for (let col = from; col <= to; col++) {
        const luck = rolls(placeAt(row, col, 1), 16);
        const people = guestAt(row, col);
        const guests = [0, 1].map(() => ({ own: forkRand(people), age: rolls(people, 2) }));
        const x = offX + col * across;
        const hill = hills[wrap(col * 2 + row, hills.length)];
        const hue = Math.floor(firstHue * petals.length) + col * 2 + row * 3 + Math.floor(luck[0] * 2);
        const own = distinct(hill, petals.map((_, i) => petals[wrap(hue + i, petals.length)]), 80);
        const second = distinct(own, petals.map((_, i) => petals[wrap(hue + 1 + i, petals.length)]), 90);
        const b: Bed = { ...base, horn: own, inside: light(look, luck[1] < 0.5 ? second : own, 0.55), rib: luck[1] < 0.5 ? own : second };
        pen.at(x, y, 1, (p) => {
          // Small flowers and grass
          for (let i = 0; i < 5; i++) if (kindOf(col) !== 1 && luck[2 + i] < garden) {
            const [fx, fy] = [-0.78 + i * 0.39 + (luck[7 + i] - 0.5) * 0.16, 0.24 + (i % 2) * 0.13];
            if (i % 2) {
              for (const [dx, dy] of [[-0.09, -0.12], [0, -0.17], [0.09, -0.11]]) blade(p, base.leaf, base.leafDark, [fx, fy + 0.03], [fx + dx * 0.3, fy + dy], [fx + dx * 1.4, fy + dy * 0.9], 0.02);
            } else {
              p.line(base.stem, 0.022, [fx, fy + 0.05], [fx, fy - 0.08]);
              p.form(pick(petals, luck[(3 + i) % 16]), (c) => {
                for (let k = 0; k < 5; k++) {
                  const [px, py] = polar(0.045, (k / 5) * TAU - 1.57, fx, fy - 0.1);
                  c.moveTo(px + 0.036, py);
                  c.ellipse(px, py, 0.036, 0.036, 0, 0, TAU);
                }
              }, 0.016);
              p.disc(base.gold, fx, fy - 0.1, 0.026);
            }
          }
          PATCHES[kindOf(col)]({
            pen: p, b, labels: petals, style: Math.floor(luck[12] * 4),
            here: (n) => luck[13 + n] < garden,
            person: (n, px, py, pose, extra = {}, mirror = false, child = false) => {
              const { own: roll, age } = guests[n];
              const wear = wearOf(look, roll, hill);
              if (age[0] < 0.3 && !child) Object.assign(wear, { hair: lerpColor(ink, pale, 0.76), style: age[1] < 0.5 ? 6 : 2 });
              if (child) Object.assign(wear, { child: true, build: 1, style: wear.style === 6 ? 0 : wear.style });
              if (n === 0 && age[1] < 0.6) Object.assign(wear, { hat: 'straw', hatColor: base.gold });
              p.at(px, py, child ? 0.6 : 0.7, (q) => drawPerson(q, wear, pose, extra), 0, mirror, 0.032);
            },
            sing: (sx, sy, turn, long) => tune(p, sx, sy, turn, long + 0.12, music, notes, luck[15]),
          });
        }, 0, luck[11] < 0.5);
      }
    }
    ctx.restore();
  },
};
