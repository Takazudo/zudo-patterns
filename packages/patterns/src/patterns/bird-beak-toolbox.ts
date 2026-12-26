import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'birdSize', label: 'Bird Size', min: 0.85, max: 1.12, step: 0.03, defaultValue: 1 },
  { type: 'slider', key: 'beakTools', label: 'Beak Tools', min: 3, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'workers', label: 'Workers', min: 0.5, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.75 }),
];

// ── Tools ─────────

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
  legs: 'trousers' | 'shorts' | 'skirt' | 'robe' | 'bare';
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
  if (pen.pixel < 26) return drawTinyPerson(pen, wear, pose);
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
  if (wear.legs === 'skirt' || wear.legs === 'robe') {
    // The hem swings with the knees
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.228, 0.222, legs[i]));
    const [a, b] = knees[0][0] < knees[1][0] ? [knees[0], knees[1]] : [knees[1], knees[0]];
    const drop = wear.legs === 'robe' ? Math.max(feet[0][1], feet[1][1]) - 0.055 : Math.max(a[1], b[1], hip[1] + 0.1) + 0.02;
    const spread = wear.legs === 'robe' ? [a[0], b[0], feet[0][0], feet[1][0]] : [a[0], b[0]];
    const [x0, x1] = [Math.min(...spread) - 0.05 - (build - 1) * 0.06, Math.max(...spread) + 0.05 + (build - 1) * 0.06].map((x, i) => (i ? Math.max(x, hip[0] + 0.13 * build) : Math.min(x, hip[0] - 0.13 * build)));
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

/** A person only some pixels tall */
function drawTinyPerson(pen: Pen, wear: Wear, { hip, neck, hands, feet }: Pose) {
  const under = wear.legs === 'bare' ? wear.skin : wear.low;
  for (const i of [0, 1]) pen.line(under, 0.09, hip, feet[i]);
  if (wear.legs === 'robe' || wear.legs === 'skirt') pen.facet(wear.low, [hip[0] - 0.06, hip[1] - 0.05], [hip[0] + 0.06, hip[1] - 0.05], [Math.max(feet[0][0], feet[1][0]) + 0.06, feet[1][1] - 0.08], [Math.min(feet[0][0], feet[1][0]) - 0.06, feet[0][1] - 0.08]);
  pen.line(wear.top, 0.19, between(neck, hip, 0.2), between(neck, hip, 0.9));
  for (const i of [0, 1]) pen.line(wear.top, 0.075, between(neck, hip, 0.15), hands[i]);
  const size = wear.child ? 0.13 : 0.11;
  const far = Math.hypot(neck[0] - hip[0], neck[1] - hip[1]) || 1;
  const [x, y] = [neck[0] + ((neck[0] - hip[0]) / far) * size, neck[1] + ((neck[1] - hip[1]) / far) * size];
  pen.disc(wear.hat === 'none' ? wear.hair : wear.hatColor, x, y - size * 0.3, size * 1.1);
  pen.disc(wear.skin, x, y + size * 0.15, size * 0.85, size * 0.8);
}

/** The whole numbers from the first to the last place of a row that can show */
function span(from: number, to: number, step: number, shift: number, margin = 1): number[] {
  const first = Math.floor((from - shift) / step) - margin;
  const last = Math.ceil((to - shift) / step) + margin;
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
}

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}

/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}

/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];
/** Bold ornament over an area, for cloth, shells and tiles. Clip first. */
function ornament(pen: Pen, kind: number, color: string, second: string, [x0, y0, x1, y1]: readonly [number, number, number, number], step: number) {
  const gap = Math.max(step, 3.2 / pen.pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / gap), Math.ceil((y1 - y0) / gap)];
  const way = wrap(kind, 8);
  if (way === 0) for (let i = 0; i <= rows; i++) pen.flat(i % 4 === 2 ? second : color, x0, y0 + i * gap, x1 - x0, gap * 0.45);
  else if (way === 1) for (let i = 0; i <= cols; i++) pen.flat(i % 4 === 2 ? second : color, x0 + i * gap, y0, gap * 0.45, y1 - y0);
  else if (way === 3) for (let j = 0; j <= rows; j++) pen.stroke(j % 2 ? color : second, gap * 0.3, (c) => {
    for (let i = 0; i <= cols * 2; i++) c.lineTo(x0 + i * gap * 0.5, y0 + (j + (i % 2 ? 0 : 0.5)) * gap);
  });
  else for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
    const [x, y] = [x0 + (i + (j % 2 ? 0.5 : 0)) * gap, y0 + (j + 0.3) * gap];
    const tone = (i + j) % 3 ? color : second;
    if (way === 2) pen.disc(tone, x, y, gap * 0.27);
    else if (way === 4) { if ((i + j) % 2) pen.flat(color, x0 + i * gap, y0 + j * gap, gap, gap); }
    else if (way === 5) pen.facet(tone, [x, y - gap * 0.42], [x + gap * 0.32, y], [x, y + gap * 0.42], [x - gap * 0.32, y]);
    else if (way === 6) {
      for (let k = 0; k < 5; k++) pen.disc(color, ...polar(gap * 0.22, (k / 5) * TAU - 1.57, x, y), gap * 0.13);
      pen.disc(second, x, y, gap * 0.11);
    } else {
      pen.arc(color, gap * 0.13, x, y, gap * 0.42, 0, Math.PI);
      pen.arc(second, gap * 0.1, x, y, gap * 0.18, 0, Math.PI);
    }
  }
}

type Kind = 'mouse' | 'cat' | 'bear' | 'rabbit' | 'fox' | 'frog' | 'wombat' | 'beaver' | 'otter' | 'dog' | 'pig' | 'mole' | 'goat' | 'sheep' | 'kangaroo' | 'lion' | 'monkey' | 'penguin' | 'duck' | 'elephant' | 'hedgehog' | 'owl' | 'raccoon' | 'koala';

interface Coat {
  kind: Kind;
  base: string;
  mark: string;
  muzzle: string;
  nose: string;
  inner: string;
  /** For eyes and mouth on the fur, and on the muzzle */
  line: string;
  lip: string;
}

const FURS: Record<Kind, readonly [hue: number, level: number]> = {
  mouse: [-1, 0.66], cat: [32, 0.6], bear: [24, 0.38], rabbit: [-1, 0.86], fox: [18, 0.52], frog: [120, 0.55], wombat: [24, 0.44], beaver: [22, 0.36],
  otter: [24, 0.4], dog: [36, 0.72], pig: [350, 0.72], mole: [250, 0.46], goat: [-1, 0.9], sheep: [-1, 0.94], kangaroo: [22, 0.56], lion: [42, 0.68],
  monkey: [24, 0.4], penguin: [220, 0.2], duck: [48, 0.8], elephant: [215, 0.58], hedgehog: [28, 0.42], owl: [30, 0.46], raccoon: [-1, 0.52], koala: [-1, 0.6],
};

/** The natural colour as far as the palette has it, and clear of what lies behind */
function coatOf(look: Look, kind: Kind, behind: string, shift = 0): Coat {
  const [hue, level] = FURS[kind];
  const wanted = hue < 0 ? lerpColor(look.ink, look.pale, level) : near(look, hue, Math.max(0.12, Math.min(0.95, level + shift)));
  // A pale fur has its dark outline on a pale ground
  let base = level > 0.8 && !look.night ? wanted : distinct(behind, [wanted, light(look, wanted, 0.35), deep(look, wanted, 0.4), look.pale, look.ink], 58);
  // Fur is never so dark that eyes would have to be pale
  if (kind !== 'penguin') for (let k = 0; k < 7 && distinct(base, [look.ink, look.pale], 90) !== look.ink; k++) base = lerpColor(base, look.pale, 0.1);
  const muzzle = distinct(base, [kind === 'sheep' || kind === 'goat' ? deep(look, base, 0.24) : light(look, base, 0.62), deep(look, base, 0.35)], 34);
  const line = distinct(base, [look.ink, look.pale], 90);
  return { kind, base, mark: distinct(base, [deep(look, base, 0.45), light(look, base, 0.5)], 40), muzzle, nose: kind === 'pig' ? deep(look, base, 0.2) : line, inner: lerpColor(base, look.single ? look.pale : near(look, 355, 0.68), 0.6), line, lip: distinct(muzzle, [look.ink, look.pale], 90) };
}

/** The bend of an arm or a leg that points out and down */
function bent(from: Dot, to: Dot, upper: number, lower: number, side: number, way?: number): Dot {
  if (way) return elbow(from, to, upper, lower, way);
  const [a, b] = [elbow(from, to, upper, lower, 1), elbow(from, to, upper, lower, -1)];
  return a[0] * side + a[1] * 0.8 > b[0] * side + b[1] * 0.8 ? a : b;
}

/** Which animals have which ears */
const EARS: Partial<Record<Kind, 'round' | 'point' | 'long' | 'flop' | 'wide'>> = {
  mouse: 'wide', cat: 'point', bear: 'round', rabbit: 'long', fox: 'point', wombat: 'round', beaver: 'round', otter: 'round', dog: 'flop', pig: 'point', goat: 'flop', sheep: 'flop',
  kangaroo: 'long', lion: 'round', monkey: 'round', hedgehog: 'round', raccoon: 'point', koala: 'wide',
};

/** A head with a radius of one. `turn` from -1 to 1 looks to a side. */
function beastHead(pen: Pen, coat: Coat, mood: Mood = 'smile', turn = 0) {
  const { look } = pen;
  const { kind, base, mark, muzzle, nose, inner, line, lip } = coat;
  const ears = EARS[kind];
  const dx = turn * 0.3;
  if (kind === 'lion') pen.form(mark, (c) => {
    for (let i = 0; i < 14; i++) c.arc(...polar(1.12, (i / 14) * TAU, 0, 0.02), 0.34, (i / 14) * TAU - 1.3, (i / 14) * TAU + 1.3);
    c.closePath();
  });
  if (kind === 'hedgehog') pen.poly(mark, Array.from({ length: 34 }, (_, i): Dot => polar(i % 2 ? 1.08 : 1.48, (i / 34) * TAU, -dx * 0.6, -0.12)));
  if (kind === 'sheep') pen.form(base, (c) => {
    for (let i = 0; i < 10; i++) c.arc(...polar(0.92, (i / 10) * TAU, 0, -0.16), 0.4, (i / 10) * TAU - 1.2, (i / 10) * TAU + 1.2);
    c.closePath();
  });
  if (kind === 'goat') for (const s of [-1, 1]) pen.limb(light(look, nose, 0.35), [[s * 0.3, -0.7], [s * 0.5, -1.4], [s * 0.95, -1.66]], [0.17, 0.14, 0.04]);
  if (kind === 'elephant') for (const s of [-1, 1]) {
    const ear: Dot[] = [[s * 0.6, -0.72], [s * 1.35, -0.95], [s * 1.9, -0.35], [s * 1.7, 0.5], [s * 1.1, 0.75], [s * 0.7, 0.4]];
    pen.blob(base, ear);
    pen.blob(inner, ear.map(([x, y]): Dot => [s * 1.15 + (x - s * 1.15) * 0.66, y * 0.66 - 0.03]), 0);
  }
  if (ears) for (const s of [-1, 1]) {
    if (kind === 'otter') pen.ball(base, s * 0.9 + dx * 0.4, -0.5, 0.22);
    else if (ears === 'round') {
      pen.ball(base, s * 0.7 + dx * 0.4, -0.66, 0.34);
      pen.disc(inner, s * 0.7 + dx * 0.4, -0.64, 0.18);
    } else if (ears === 'wide') {
      pen.ball(base, s * 0.92 + dx * 0.4, -0.62, 0.55);
      pen.disc(inner, s * 0.92 + dx * 0.4, -0.6, 0.35);
    } else if (ears === 'point') {
      const up = kind === 'pig' ? 0.24 : 0;
      pen.poly(base, [[s * 0.2, -0.72], [s * 0.86, -1.36 + up], [s * 1.0, -0.2]]);
      pen.facet(inner, [s * 0.44, -0.74], [s * 0.8, -1.1 + up], [s * 0.84, -0.5]);
    } else if (ears === 'long') {
      pen.limb(base, [[s * 0.36, -0.6], [s * 0.48, -1.35], [s * (kind === 'rabbit' ? 0.62 : 0.86), -1.95]], [0.2, 0.3, 0.12]);
      pen.limb(inner, [[s * 0.4, -0.85], [s * 0.49, -1.35], [s * (kind === 'rabbit' ? 0.58 : 0.76), -1.76]], [0.08, 0.15, 0.05], 0);
    } else pen.limb(kind === 'dog' ? mark : muzzle, [[s * 0.66, -0.56], [s * 1.18, -0.3], [s * 1.2, 0.35]], [0.2, 0.3, 0.2]);
  }
  if (kind === 'frog') for (const s of [-1, 1]) pen.ball(base, s * 0.5 + dx, -0.72, 0.38);
  const wide = kind === 'frog' || kind === 'otter' ? 1.14 : kind === 'wombat' || kind === 'beaver' ? 1.08 : kind === 'goat' || kind === 'kangaroo' || kind === 'sheep' ? 0.8 : 1;
  const face = kind === 'sheep' ? muzzle : base;
  const skull: Dot[] = [[0, -0.92], [0.62 * wide, -0.76], [0.98 * wide, -0.12], [0.9 * wide, 0.5], [0.42 * wide, 0.9], [0, 0.96], [-0.42 * wide, 0.9], [-0.9 * wide, 0.5], [-0.98 * wide, -0.12], [-0.62 * wide, -0.76]];
  const outline = (c: Ctx) => traceSmooth(c, skull);
  pen.form(face, outline);
  pen.clip(outline, () => {
    if (kind === 'cat') for (const x of [-0.3, 0, 0.3]) pen.limb(mark, [[x * 1.2 + dx, -1], [x * 0.8 + dx, -0.5]], [0.11, 0.03], 0);
    if (kind === 'fox') for (const s of [-1, 1]) pen.disc(muzzle, s * 0.72 + dx, 0.62, 0.62, 0.5);
    if (kind === 'raccoon') for (const s of [-1, 1]) pen.disc(mark, s * 0.46 + dx, -0.05, 0.42, 0.27, s * 0.35);
    if (kind === 'penguin' || kind === 'owl' || kind === 'monkey') for (const s of [-1, 1]) pen.disc(muzzle, s * 0.38 + dx, 0.05, 0.5, 0.52);
    if (kind === 'monkey') pen.disc(muzzle, dx, 0.5, 0.68, 0.48);
    if (kind === 'hedgehog') pen.disc(muzzle, dx, 0.3, 0.78, 0.72);
    if (kind === 'dog') pen.disc(mark, 0.5 + dx, -0.2, 0.42, 0.5, 0.2);
  });
  const patched = kind === 'penguin' || kind === 'owl' || kind === 'monkey' || kind === 'hedgehog' || kind === 'sheep';
  const [ey, gap] = kind === 'frog' ? [-0.74, 0.5] : [-0.08, kind === 'goat' || kind === 'kangaroo' || kind === 'sheep' ? 0.4 : 0.44];
  for (const s of [-1, 1]) {
    const tone = kind === 'raccoon' ? distinct(mark, [look.pale, look.ink], 90) : kind === 'dog' && s > 0 ? distinct(mark, [look.ink, look.pale], 90) : patched ? lip : line;
    const x = s * gap + dx;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(tone, 0.11, x, mood === 'sleep' ? ey - 0.08 : ey + 0.1, 0.17, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else {
      pen.disc(tone, x, ey, 0.13, 0.17);
      pen.disc(distinct(tone, [look.pale, look.ink], 90), x - 0.04, ey - 0.06, 0.045);
    }
    if (kind !== 'frog' && kind !== 'raccoon') pen.disc(withAlpha(inner, 0.7), s * 0.68 + dx, 0.24, 0.18, 0.12);
  }
  const mx = dx * 1.7;
  if (kind === 'duck' || kind === 'penguin' || kind === 'owl') {
    const bill = distinct(muzzle, [look.single ? look.ink : near(look, 34, 0.62), look.ink, look.pale], 60);
    if (kind === 'duck') {
      if (mood === 'open' || mood === 'laugh') pen.ball(deep(look, bill, 0.35), mx, 0.52, 0.4, 0.26);
      pen.ball(bill, mx, 0.34, 0.6, 0.24);
      for (const s of [-1, 1]) pen.disc(deep(look, bill, 0.6), mx + s * 0.14, 0.27, 0.05, 0.03);
    } else pen.poly(bill, [[mx - 0.2, 0.12], [mx + 0.2, 0.12], [mx, 0.56]]);
    return;
  }
  if (kind === 'elephant') {
    pen.limb(base, [[mx, 0.1], [mx * 1.2, 0.7], [mx * 1.4 + 0.1, 1.25], [mx * 1.4 + 0.42, 1.42]], [0.32, 0.27, 0.2, 0.16]);
    for (const y of [0.45, 0.72, 0.98]) pen.arc(mark, 0.05, mx * 1.2, y - 0.1, 0.24, 0.8, 2.34);
    for (const s of [-1, 1]) pen.limb(look.pale, [[mx * 0.6 + s * 0.42, 0.55], [mx * 0.6 + s * 0.62, 0.85]], [0.1, 0.05]);
    return;
  }
  if (kind === 'pig') {
    pen.ball(nose, mx, 0.28, 0.42, 0.3);
    for (const s of [-1, 1]) pen.disc(deep(look, nose, 0.7), mx + s * 0.15, 0.28, 0.07, 0.11);
  } else if (kind !== 'frog' && kind !== 'sheep' && kind !== 'monkey' && kind !== 'hedgehog') {
    const big = kind === 'goat' || kind === 'kangaroo' ? 1.1 : 1;
    pen.disc(muzzle, mx, 0.42 * big, 0.5, 0.38 * big);
  }
  const my = kind === 'frog' ? 0.14 : 0.44;
  const mouth = kind === 'frog' ? line : lip;
  // The nose
  if (kind === 'mole') pen.ball(inner, mx, 0.16, 0.26, 0.2);
  else if (kind === 'koala') pen.ball(nose, mx, 0.12, 0.22, 0.34);
  else if (kind === 'wombat') pen.ball(nose, mx, 0.16, 0.34, 0.2);
  else if (kind === 'frog') for (const s of [-1, 1]) pen.disc(line, mx + s * 0.12, -0.18, 0.04);
  else if (kind === 'monkey') for (const s of [-1, 1]) pen.disc(lip, mx + s * 0.09, 0.26, 0.05);
  else if (kind !== 'pig') pen.form(kind === 'mouse' || kind === 'rabbit' || kind === 'cat' ? deep(look, inner, 0.25) : lip, (c) => {
    c.moveTo(mx - 0.2, 0.12);
    c.quadraticCurveTo(mx, 0.04, mx + 0.2, 0.12);
    c.quadraticCurveTo(mx + 0.12, 0.33, mx, 0.35);
    c.quadraticCurveTo(mx - 0.12, 0.33, mx - 0.2, 0.12);
  }, 0);
  if (kind === 'beaver') {
    for (const s of [-1, 1]) pen.box(look.pale, mx + (s < 0 ? -0.17 : 0), 0.58, 0.17, 0.32, [0, 0, 0.05, 0.05], 0.06);
  }
  if (mood === 'open' || mood === 'laugh') pen.form(deep(look, near(look, 5, 0.35), 0.3), (c) => {
    const [w, h] = mood === 'open' ? [0.17, 0.4] : [0.3, 0.46];
    c.moveTo(mx - w, my + 0.1);
    c.quadraticCurveTo(mx, my + 0.16, mx + w, my + 0.1);
    c.bezierCurveTo(mx + w, my + h, mx - w, my + h, mx - w, my + 0.1);
  }, 0);
  else if (kind === 'frog') pen.arc(mouth, 0.09, mx, -0.25, 0.7, 0.2 * Math.PI, 0.8 * Math.PI);
  else if (mood === 'puff') pen.line(mouth, 0.09, [mx - 0.14, my + 0.2], [mx + 0.14, my + 0.2]);
  else for (const s of [-1, 1]) pen.arc(mouth, 0.075, mx + s * 0.15, my + 0.02, 0.15, s < 0 ? 0.1 : 0.15 * Math.PI, s < 0 ? 0.85 * Math.PI : Math.PI - 0.1);
  if (kind === 'goat') pen.poly(base, [[mx - 0.2, 0.86], [mx + 0.2, 0.86], [mx + 0.05, 1.35]]);
  if ((kind === 'mouse' || kind === 'cat' || kind === 'otter' || kind === 'rabbit') && pen.pixel > 9) for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(withAlpha(line, 0.8), 0.035, [mx + s * 0.42, 0.38 + k * 0.07], [mx + s * 1.12, 0.36 + k * 0.17]);
  if (kind === 'sheep') pen.form(base, (c) => {
    for (const x of [-0.34, 0, 0.34]) c.ellipse(x + dx, -0.78, 0.27, 0.27, 0, 0, TAU);
  }, 0);
}

interface Gear {
  /** Cloth on the body */
  top?: string;
  /** Ornament on the cloth */
  cloth?: number;
  trim?: string;
  apron?: string;
  scarf?: string;
  hat?: Hat;
  hatColor?: string;
  glasses?: string;
}

interface BeastPose {
  hands: readonly [Dot, Dot];
  hip?: Dot;
  neck?: Dot;
  feet?: readonly [Dot, Dot];
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  turn?: number;
  nod?: number;
  mood?: Mood;
  /** Shown before everything, about the hand */
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  tail?: boolean;
}

/** Tinted glass in a coloured frame, on a head with a radius of one */
function spectacles(pen: Pen, color: string, dx = 0, y = -0.08, gap = 0.44, r = 0.3) {
  for (const s of [-1, 1]) {
    pen.disc(withAlpha(near(pen.look, 200, 0.75), 0.35), dx + s * gap, y, r);
    pen.arc(color, 0.09, dx + s * gap, y, r, 0, TAU);
  }
  pen.line(color, 0.09, [dx - gap + r, y], [dx + gap - r, y]);
}

function drawBeast(pen: Pen, coat: Coat, pose: BeastPose, gear: Gear = {}) {
  const { look, pixel } = pen;
  const { kind, base, mark, muzzle } = coat;
  const { hands, hip = [0, -0.2], neck = [0, -0.58], feet = [[-0.09, 0], [0.09, 0]], arms, legs, turn = 0, nod = 0, mood = 'smile', held, tail = true } = pose;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const bird = kind === 'penguin' || kind === 'duck' || kind === 'owl';
  if (tail) {
    const side = turn > 0 ? -1 : 1;
    const start = at(1, side * 0.1);
    const end = (x: number, y: number): Dot => [start[0] + side * x, start[1] + y];
    if (kind === 'beaver') {
      pen.at(...start, 1, (t) => {
        const flat: Dot[] = [[-0.02, -0.04], [0.14, -0.07], [0.3, -0.04], [0.36, 0.04], [0.3, 0.13], [0.14, 0.13], [-0.02, 0.05]];
        t.blob(deep(look, base, 0.35), flat);
        if (pixel > 40) t.clip((c) => traceSmooth(c, flat), () => {
          for (let i = 0; i < 9; i++) for (const s of [-1, 1]) t.line(withAlpha(look.pale, 0.35), 0.008, [i * 0.06 - 0.1, -0.1], [i * 0.06 - 0.1 + s * 0.2, 0.16]);
        });
      }, 0, side < 0);
    } else if (kind === 'fox' || kind === 'raccoon') {
      pen.limb(base, [start, end(0.18, 0.02), end(0.28, -0.16), end(0.22, -0.32)], [0.04, 0.08, 0.1, 0.02]);
      pen.limb(kind === 'fox' ? muzzle : mark, [end(0.28, -0.19), end(0.22, -0.32)], [0.085, 0.02], 0);
    } else if (kind === 'kangaroo' || kind === 'otter') pen.limb(base, [start, end(0.16, 0.12), end(0.38, 0.16)], [0.09, 0.06, 0.02]);
    else if (kind === 'cat' || kind === 'lion' || kind === 'monkey' || kind === 'mouse' || kind === 'dog') {
      const w = kind === 'mouse' ? 0.014 : 0.026;
      pen.limb(kind === 'mouse' ? coat.inner : base, [start, end(0.16, 0.04), end(0.24, -0.12), end(0.16, -0.24)], [w, w, w, w * 0.7]);
      if (kind === 'lion') pen.ball(mark, ...end(0.16, -0.25), 0.05);
    }
  }
  const leg = (i: 0 | 1) => {
    const start = at(0.96, (i ? 1 : -1) * 0.085);
    const knee = bent(start, feet[i], 0.13, 0.13, i ? 1 : -1, legs?.[i]);
    const tone = bird ? distinct(base, [near(look, 34, 0.62), look.ink], 50) : base;
    pen.limb(tone, [start, knee, feet[i]], bird ? [0.03, 0.026, 0.024] : [0.075, 0.066, 0.05]);
    pen.ball(bird ? tone : kind === 'wombat' || kind === 'beaver' || kind === 'mole' ? deep(look, base, 0.25) : muzzle, feet[i][0] + (turn > 0 ? 0.03 : turn < 0 ? -0.03 : (i ? 1 : -1) * 0.02), feet[i][1] - 0.028, 0.078, 0.036);
  };
  leg(0);
  leg(1);
  const body = [at(-0.06, 0), at(0.02, 0.09), at(0.35, 0.145), at(0.78, 0.19), at(1.08, 0.15), at(1.2, 0), at(1.08, -0.15), at(0.78, -0.19), at(0.35, -0.145), at(0.02, -0.09)];
  const shape = (c: Ctx) => traceSmooth(c, body);
  pen.form(kind === 'hedgehog' ? mark : base, shape);
  pen.clip(shape, () => {
    pen.at(neck[0], neck[1], 1, (b) => {
      b.disc(muzzle, turn * 0.04, spine * 0.72, 0.13, spine * 0.52);
      if (gear.top) {
        b.flat(gear.top, -0.3, -0.1, 0.6, spine * 1.02 + 0.1);
        if (gear.cloth !== undefined && pixel > 30) ornament(b, gear.cloth, gear.trim ?? look.pale, gear.trim ?? look.pale, [-0.24, 0, 0.24, spine], 0.075);
        b.line(deep(look, gear.top, 0.5), 0.014, [-0.3, spine * 1.02], [0.3, spine * 1.02]);
      }
      if (gear.apron) {
        b.form(gear.apron, (c) => {
          c.moveTo(turn * 0.05 - 0.075, 0.06);
          c.lineTo(turn * 0.05 + 0.075, 0.06);
          c.lineTo(turn * 0.05 + 0.1, spine * 0.5);
          c.lineTo(0.2, spine * 0.56);
          c.lineTo(0.17, spine * 1.12);
          c.lineTo(-0.17, spine * 1.12);
          c.lineTo(-0.2, spine * 0.56);
          c.lineTo(turn * 0.05 - 0.1, spine * 0.5);
          c.closePath();
        });
        b.line(deep(look, gear.apron, 0.5), 0.014, [turn * 0.05 - 0.07, spine * 0.72], [turn * 0.05 - 0.05, spine * 0.86], [turn * 0.05 + 0.05, spine * 0.86], [turn * 0.05 + 0.07, spine * 0.72]);
      }
    }, axis);
  });
  const lean = axis * 0.6 + nod;
  pen.at(neck[0] + Math.sin(lean) * 0.17, neck[1] - Math.cos(lean) * 0.17, 0.205, (head) => {
    beastHead(head, coat, mood, turn);
    if (gear.glasses) spectacles(head, gear.glasses, turn * 0.3, kind === 'frog' ? -0.74 : -0.08);
    if (gear.hat && gear.hat !== 'none') head.at(0, kind === 'frog' ? -0.5 : -0.12, 1, (h) => drawHat(h, gear.hat as Hat, gear.hatColor ?? look.pale, true));
  }, lean, false, 0.13);
  if (gear.scarf) {
    pen.limb(gear.scarf, [at(0.02, -0.12), at(0.1, 0), at(0.02, 0.12)], [0.035, 0.042, 0.035]);
    pen.limb(gear.scarf, [at(0.08, 0.06), at(0.42, 0.1)], [0.034, 0.04]);
  }
  for (const i of [0, 1] as const) {
    const start = at(0.2, (i ? 1 : -1) * 0.12);
    const joint = bent(start, hands[i], 0.16, 0.15, i ? 1 : -1, arms?.[i]);
    pen.limb(base, [start, joint, hands[i]], bird ? [0.05, 0.06, 0.02] : [0.05, 0.044, 0.04]);
    if (gear.top) pen.limb(gear.top, [start, joint], [0.058, 0.052]);
    const thing = held?.[i];
    if (thing) pen.at(...hands[i], 1, thing);
    if (!bird) pen.ball(kind === 'wombat' || kind === 'beaver' || kind === 'mole' ? deep(look, base, 0.25) : base, ...hands[i], 0.043);
  }
}

type Thing = (pen: Pen, a: string, b: string) => void;
const flowerThing: Thing = (pen, a, b) => {
  pen.form(a, (c) => {
    for (let i = 0; i < 6; i++) {
      const [x, y] = polar(0.5, (i / 6) * TAU);
      c.moveTo(x + 0.36, y);
      c.arc(x, y, 0.36, 0, TAU);
    }
  }, 0.08);
  pen.disc(b, 0, 0, 0.32);
};

const heartThing: Thing = (pen, a) => pen.form(a, (c) => {
  c.moveTo(0, 0.8);
  c.bezierCurveTo(-1.35, -0.08, -0.8, -1.02, 0, -0.38);
  c.bezierCurveTo(0.8, -1.02, 1.35, -0.08, 0, 0.8);
}, 0.08);

const fishThing: Thing = (pen, a, b) => {
  pen.poly(b, [[-0.36, 0], [-0.92, -0.42], [-0.78, 0], [-0.92, 0.42]], 0.07);
  pen.ball(a, 0.14, 0, 0.7, 0.42, 0, 0.08);
  for (const x of [-0.2, 0.08]) pen.arc(b, 0.08, x - 0.1, 0, 0.26, -0.9, 0.9);
  pen.disc(distinct(a, [pen.look.ink, pen.look.pale], 90), 0.5, -0.1, 0.08);
};

const soupThing: Thing = (pen, a, b) => {
  for (const x of [-0.34, 0.04, 0.42]) pen.curve(deep(pen.look, a, 0.4), 0.08, [[x, -0.36], [x + 0.12, -0.54], [x - 0.04, -0.72], [x + 0.06, -0.9]]);
  pen.form(a, (c) => {
    c.moveTo(-0.86, -0.12);
    c.bezierCurveTo(-0.72, 0.96, 0.72, 0.96, 0.86, -0.12);
    c.closePath();
  }, 0.08);
  pen.ball(b, 0, -0.12, 0.84, 0.17, 0, 0.07);
  pen.flat(a, -0.3, 0.62, 0.6, 0.16, 0.05);
};

const cakeThing: Thing = (pen, a, b) => {
  pen.box(b, -0.76, 0.06, 1.52, 0.68, 0.08, 0.08);
  pen.form(a, (c) => {
    c.moveTo(-0.8, 0.12);
    c.quadraticCurveTo(-0.8, -0.22, -0.5, -0.22);
    c.lineTo(0.5, -0.22);
    c.quadraticCurveTo(0.8, -0.22, 0.8, 0.12);
    for (const x of [0.4, 0, -0.4, -0.8]) c.quadraticCurveTo(x + 0.2, 0.52, x, 0.12);
  }, 0.08);
  pen.line(deep(pen.look, a, 0.4), 0.12, [0, -0.26], [0, -0.58]);
  pen.disc(near(pen.look, 44, 0.75), 0, -0.76, 0.11, 0.17);
};

const bootThing: Thing = (pen, a, b) => {
  pen.blob(a, [[-0.34, -0.8], [0.18, -0.8], [0.2, -0.1], [0.76, 0.12], [0.84, 0.52], [-0.34, 0.54], [-0.38, 0]], 0.08);
  pen.flat(b, -0.42, 0.48, 1.3, 0.2, 0.06);
};

const keyThing: Thing = (pen, a) => {
  for (const [color, w] of [[deep(pen.look, a, 0.6), 0.28], [a, 0.17]] as const) {
    pen.arc(color, w, -0.5, 0, 0.3, 0, TAU);
    pen.line(color, w, [-0.2, 0], [0.84, 0], [0.84, 0.3]);
    pen.line(color, w, [0.5, 0], [0.5, 0.26]);
  }
};

/** Colours from the palette with an even strength for large areas; at least four */
function dyes(look: Look, level = look.night ? 0.54 : 0.48): string[] {
  if (look.single) return [0.36, 0.62, 0.48, 0.76].map((by) => lerpColor(look.ink, look.pale, by));
  const list = [...new Set(look.brights)].map((color) => toned(look, color, level));
  while (list.length < 4) list.push(lerpColor(list[list.length - 1], list.length % 2 ? look.pale : look.ink, 0.32));
  return list;
}

/** The colours of `list` from a place on, clear of what lies behind first */
function turned(list: readonly string[], from: number): string[] {
  const start = wrap(Math.floor(from), list.length);
  return [...list.slice(start), ...list.slice(0, start)];
}

/** One figure, a person or an animal that behaves like one, standing on y = 0. Hands are given for a person. */
interface Part {
  hands: readonly [Dot, Dot];
  hip?: Dot;
  neck?: Dot;
  feet?: readonly [Dot, Dot];
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  face?: -1 | 0 | 1;
  nod?: number;
  mood?: Mood;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  /** On the head, with a radius of one */
  head?: (pen: Pen) => void;
  hat?: Hat;
  hatColor?: string;
  top?: string;
  style?: number;
  legwear?: Wear['legs'];
  child?: boolean;
}

/** Draws a person, or the animal `kind`, in clothes that stand out from `behind` */
function actor(pen: Pen, rand: Rand, kind: Kind | null, behind: string, colors: readonly string[], part: Part) {
  const { look } = pen;
  const { hands, hip, neck, feet, arms, legs, face = 0, nod, mood = 'smile', held, head, child } = part;
  if (!kind) {
    const wear = wearOf(look, rand, behind, colors);
    if (part.top) wear.top = distinct(wear.skin, [part.top, look.pale, look.ink], 60);
    if (part.style !== undefined) wear.style = part.style;
    if (part.legwear) wear.legs = part.legwear;
    wear.hat = part.hat ?? 'none';
    if (part.hatColor) wear.hatColor = part.hatColor;
    wear.child = child ?? false;
    const bends = arms ?? (face ? undefined : [hands[0][1] < -0.72 ? -1 : 1, hands[1][1] < -0.72 ? 1 : -1] as const);
    drawPerson(pen, wear, { hip: hip ?? [0, -0.46], neck: neck ?? [0, -0.78], hands, feet: feet ?? [[-0.09, 0], [0.09, 0]], arms: bends, legs, face, nod, mood }, { held, head });
    return;
  }
  const coat = coatOf(look, kind, behind);
  const roll = rand();
  const top = part.top ?? distinct(coat.base, [...turned(colors, roll * colors.length), look.pale, look.ink], 70);
  // An animal has a larger head and lower shoulders
  const lower = ([x, y]: Dot): Dot => [x, y + 0.19];
  drawBeast(pen, coat, { hands: [lower(hands[0]), lower(hands[1])], hip: hip && [hip[0], hip[1] + 0.26], neck: neck && lower(neck), feet, turn: face * 0.8, nod, mood, held }, {
    top,
    cloth: Math.floor(roll * 97) % 8,
    trim: distinct(top, [...turned(colors, roll * 31), look.pale, look.ink], 70),
    hat: part.hat,
    hatColor: part.hatColor ?? distinct(coat.base, [...turned(colors, roll * 13), look.pale], 80),
  });
  if (head) pen.at((neck?.[0] ?? 0), (neck ? neck[1] + 0.19 : -0.58) - 0.17, 0.205, head, nod ?? 0, false, 0.13);
}

// ── This pattern ─────────

interface Chart {
  look: Look;
  plate: string;
  white: string;
  steel: string;
  wood: string;
  gold: string;
  red: string;
}

/** Tools stand upright with the hand at (0, 0.5); they fill a box of one unit to each side */
const TOOLS = {
  bucket: (pen, { steel, look }) => {
    pen.arc(deep(look, steel, 0.4), 0.09, 0, -0.2, 0.62, Math.PI, TAU);
    pen.poly(steel, [[-0.7, -0.25], [0.7, -0.25], [0.5, 0.85], [-0.5, 0.85]]);
    pen.ball(near(look, 200, 0.6), 0, -0.25, 0.7, 0.17);
    pen.line(deep(look, steel, 0.25), 0.08, [-0.62, 0.2], [0.62, 0.2]);
  },
  pliers: (pen, { steel, red }) => {
    for (const s of [-1, 1]) {
      pen.limb(red, [[s * 0.05, 0.02], [s * 0.32, 0.4], [s * 0.24, 0.95]], [0.12, 0.12, 0.09]);
      pen.poly(steel, [[s * -0.02, 0.12], [s * 0.24, -0.06], [s * 0.16, -0.95], [s * 0.03, -0.95]]);
    }
    pen.ball(steel, 0, 0.04, 0.16);
  },
  nutcracker: (pen, { wood, gold, look }) => {
    pen.ball(gold, 0, -0.3, 0.26, 0.3);
    for (const s of [-1, 1]) pen.limb(wood, [[s * 0.08, -0.85], [s * 0.36, -0.3], [s * 0.2, 0.3], [s * 0.34, 0.95]], [0.11, 0.12, 0.1, 0.09]);
    pen.ball(deep(look, wood, 0.3), 0, -0.86, 0.17);
  },
  spoon: (pen, { steel, look }) => {
    pen.limb(steel, [[0, 0.95], [0, -0.2]], [0.11, 0.07]);
    pen.ball(steel, 0, -0.52, 0.32, 0.43);
    pen.disc(deep(look, steel, 0.16), 0, -0.5, 0.2, 0.3);
  },
  hammer: (pen, { steel, wood }) => {
    pen.box(wood, -0.1, -0.5, 0.2, 1.45, 0.06);
    pen.poly(steel, [[-0.62, -0.88], [0.34, -0.88], [0.72, -0.6], [0.34, -0.42], [-0.62, -0.42]]);
  },
  straw: (pen, { red, white, look }) => {
    pen.poly(lerpColor(white, near(look, 200, 0.7), 0.3), [[-0.44, -0.1], [0.44, -0.1], [0.32, 0.95], [-0.32, 0.95]]);
    pen.poly(near(look, 30, 0.6), [[-0.39, 0.25], [0.39, 0.25], [0.32, 0.92], [-0.32, 0.92]], 0);
    pen.limb(white, [[0, 0.75], [0.08, -0.55], [0.5, -0.86]], [0.08, 0.08, 0.08]);
    for (const y of [-0.1, -0.4]) pen.line(red, 0.1, [-0.05, y + 0.06], [0.15, y - 0.04]);
  },
  tongs: (pen, { steel, look }) => {
    pen.stroke(deep(look, steel, 0.5), 0.22, (c) => {
      c.moveTo(-0.3, -0.9);
      c.bezierCurveTo(-0.5, 0.2, -0.24, 0.9, 0, 0.9);
      c.bezierCurveTo(0.24, 0.9, 0.5, 0.2, 0.3, -0.9);
    });
    pen.stroke(steel, 0.13, (c) => {
      c.moveTo(-0.3, -0.9);
      c.bezierCurveTo(-0.5, 0.2, -0.24, 0.9, 0, 0.9);
      c.bezierCurveTo(0.24, 0.9, 0.5, 0.2, 0.3, -0.9);
    });
    pen.ball(near(look, 5, 0.5), 0, -0.72, 0.22);
  },
  sieve: (pen, { steel, wood, look }) => {
    pen.limb(wood, [[0, 0.2], [0, 0.95]], [0.09, 0.11]);
    pen.ball(steel, 0, -0.36, 0.58);
    pen.disc(light(look, steel, 0.6), 0, -0.36, 0.44);
    for (const k of [-0.22, 0, 0.22]) {
      pen.line(deep(look, steel, 0.2), 0.05, [k, -0.74], [k, 0.02]);
      pen.line(deep(look, steel, 0.2), 0.05, [-0.38, -0.36 + k], [0.38, -0.36 + k]);
    }
  },
  scissors: (pen, { steel, red, look }) => {
    for (const s of [-1, 1]) pen.at(0, 0, 1, (p) => {
      p.poly(steel, [[-0.1, 0.1], [0.1, 0.1], [s * -0.04, -0.95]]);
      p.arc(deep(look, red, 0.5), 0.2, s * 0.16, 0.6, 0.2, 0, TAU);
      p.arc(red, 0.12, s * 0.16, 0.6, 0.2, 0, TAU);
    }, s * 0.32);
    pen.disc(look.ink, 0, 0.02, 0.07);
  },
  needle: (pen, { steel, red, look }) => {
    pen.curve(red, 0.07, [[0.04, -0.72], [0.6, -0.5], [0.3, 0.05], [0.72, 0.4], [0.4, 0.85]]);
    pen.poly(steel, [[-0.1, -0.86], [0.12, -0.9], [0.06, 0.95]]);
    pen.disc(look.ink, 0.02, -0.7, 0.045, 0.1);
  },
  saw: (pen, { steel, wood }) => {
    pen.poly(steel, [[-0.28, 0.4], ...Array.from({ length: 9 }, (_, k): Dot => [k % 2 ? -0.4 : -0.24, 0.3 - k * 0.15]), [0.1, -0.95], [0.3, 0.4]]);
    pen.box(wood, -0.32, 0.36, 0.66, 0.58, 0.16);
    pen.box(steel, -0.12, 0.54, 0.26, 0.2, 0.08);
  },
  trowel: (pen, { steel, wood, look }) => {
    pen.poly(steel, [[-0.42, -0.1], [0.42, -0.1], [0.3, -0.6], [0, -0.96], [-0.3, -0.6]]);
    pen.line(deep(look, steel, 0.25), 0.06, [0, -0.7], [0, -0.16]);
    pen.limb(wood, [[0, 0], [0, 0.92]], [0.08, 0.14]);
  },
} satisfies Record<string, (pen: Pen, chart: Chart) => void>;

type Tool = keyof typeof TOOLS;
/** The things that the worker is busy with, on a table that is one unit wide */
const WORK: Record<Tool, Thing> = {
  pliers: keyThing,
  scissors: heartThing,
  // A plank with a nail
  hammer: (pen, a, b) => {
    pen.box(a, -1.3, 0.4, 2.6, 0.5, 0.05);
    pen.line(b, 0.16, [0, 0.4], [0, -0.7]);
    pen.line(b, 0.16, [-0.26, -0.7], [0.26, -0.7]);
  },
  sieve: (pen, a, b) => {
    pen.form(b, (c) => {
      c.moveTo(-1.2, 0.9);
      c.quadraticCurveTo(0, -1.5, 1.2, 0.9);
      c.closePath();
    });
    for (const [x, y] of [[-0.4, 0.5], [0.3, 0.3], [0, -0.1]]) pen.disc(a, x, y, 0.14);
  },
  // A log, half way through
  saw: (pen, a, b) => {
    pen.box(a, -1.4, 0, 2.6, 0.9, 0.2);
    pen.ball(b, 1.2, 0.45, 0.26, 0.45);
    pen.poly(b, [[-0.3, 0], [0, 0], [-0.15, 0.55]], 0);
  },
  trowel: (pen, a, b) => {
    pen.limb(b, [[0, 0.2], [0, -0.5]], [0.08, 0.06]);
    for (const s of [-1, 1]) pen.ball(b, s * 0.36, -0.5, 0.4, 0.2, s * -0.5);
    pen.poly(a, [[-0.6, 0.1], [0.6, 0.1], [0.42, 0.9], [-0.42, 0.9]]);
  },
  bucket: fishThing, nutcracker: (pen, a, b) => {
    for (const x of [-0.5, 0.5]) pen.ball(a, x, 0.5, 0.4, 0.46);
    for (const x of [-0.5, 0.5]) pen.ball(b, x, 0.12, 0.34, 0.14);
  }, spoon: soupThing, straw: flowerThing, tongs: cakeThing, needle: bootThing,
};

/** A bird's head in profile, looking to the right: the eye is near (0, 0), the head has a radius of 0.36 */
interface Fowl {
  tool: Tool;
  hue: number;
  level: number;
  beak: number;
  beakLevel: number;
  /** Upper and lower half of the open beak, from the root to the tip */
  upper: readonly Dot[];
  lower: readonly Dot[];
  /** Where the small tool stands in the beak, its size and its turn */
  holds: readonly [x: number, y: number, size: number, turn: number];
  neck?: 'thin' | 'thick';
  crest?: 'comb' | 'plume' | 'tuft';
  cheek?: number;
}

const FOWLS: readonly Fowl[] = [
  // Pelican
  { tool: 'bucket', hue: 40, level: 0.88, beak: 36, beakLevel: 0.62, upper: [[0.24, -0.12], [0.7, -0.2], [1.2, -0.16], [1.24, -0.08], [0.7, -0.08], [0.24, 0.02]], lower: [[0.22, 0.06], [0.7, 0.08], [1.18, 0.06], [1.0, 0.36], [0.62, 0.54], [0.3, 0.38]], holds: [0.68, -0.01, 0.16, 0], neck: 'thick', crest: 'tuft' },
  // Heron
  { tool: 'pliers', hue: 215, level: 0.62, beak: 42, beakLevel: 0.62, upper: [[0.24, -0.12], [1.22, -0.26], [0.26, 0.02]], lower: [[0.24, 0.06], [1.18, 0.28], [0.22, 0.18]], holds: [0.86, 0.0, 0.2, 1.57], neck: 'thin', crest: 'plume' },
  // Parrot
  { tool: 'nutcracker', hue: 5, level: 0.5, beak: 40, beakLevel: 0.8, upper: [[0.2, -0.24], [0.54, -0.26], [0.74, -0.04], [0.7, 0.2], [0.58, 0.04], [0.24, 0.02]], lower: [[0.2, 0.12], [0.46, 0.2], [0.54, 0.34], [0.36, 0.42], [0.18, 0.32]], holds: [0.94, 0.2, 0.22, 0], neck: 'thick', cheek: 46 },
  // Duckling
  { tool: 'spoon', hue: 48, level: 0.8, beak: 24, beakLevel: 0.6, upper: [[0.24, -0.08], [0.5, -0.1], [0.78, -0.12], [0.8, -0.02], [0.5, 0.02], [0.24, 0.05]], lower: [[0.24, 0.1], [0.5, 0.12], [0.7, 0.14], [0.66, 0.22], [0.4, 0.22], [0.22, 0.18]], holds: [0.88, 0.0, 0.26, 1.2], crest: 'tuft' },
  // Woodpecker
  { tool: 'hammer', hue: 150, level: 0.4, beak: 210, beakLevel: 0.5, upper: [[0.24, -0.12], [0.94, -0.03], [0.26, 0.02]], lower: [[0.24, 0.08], [0.86, 0.12], [0.22, 0.18]], holds: [0.92, 0.02, 0.24, 0.3], crest: 'comb', neck: 'thick' },
  // Hummingbird
  { tool: 'straw', hue: 170, level: 0.52, beak: 260, beakLevel: 0.3, upper: [[0.26, -0.06], [0.8, -0.08], [1.24, -0.02], [0.8, -0.02], [0.26, 0.02]], lower: [[0.26, 0.05], [0.8, 0.06], [1.12, 0.09], [0.8, 0.1], [0.24, 0.11]], holds: [1.06, 0.26, 0.2, 0], cheek: 330 },
  // Toucan
  { tool: 'tongs', hue: 250, level: 0.24, beak: 30, beakLevel: 0.62, upper: [[0.18, -0.28], [0.66, -0.36], [1.1, -0.2], [1.2, 0.02], [0.9, -0.05], [0.24, 0.0]], lower: [[0.22, 0.1], [0.8, 0.12], [1.1, 0.18], [0.7, 0.34], [0.2, 0.32]], holds: [1.04, 0.06, 0.18, 1.57], cheek: 46, neck: 'thick' },
  // Flamingo
  { tool: 'sieve', hue: 345, level: 0.7, beak: 40, beakLevel: 0.84, upper: [[0.2, -0.18], [0.56, -0.18], [0.78, 0.06], [0.76, 0.3], [0.62, 0.24], [0.5, 0.06], [0.22, 0.02]], lower: [[0.2, 0.1], [0.42, 0.16], [0.54, 0.34], [0.62, 0.46], [0.44, 0.44], [0.2, 0.28]], holds: [0.94, 0.36, 0.23, 0.4], neck: 'thin' },
  // Eagle
  { tool: 'scissors', hue: 28, level: 0.36, beak: 46, beakLevel: 0.72, upper: [[0.2, -0.22], [0.52, -0.24], [0.8, -0.08], [0.84, 0.16], [0.68, 0.02], [0.24, 0.02]], lower: [[0.22, 0.1], [0.56, 0.14], [0.66, 0.24], [0.44, 0.3], [0.2, 0.26]], holds: [0.98, 0.06, 0.22, 1.2], cheek: 40, neck: 'thick', crest: 'tuft' },
  // Curlew
  { tool: 'needle', hue: 32, level: 0.6, beak: 24, beakLevel: 0.36, upper: [[0.26, -0.08], [0.72, -0.06], [1.1, 0.16], [1.26, 0.44], [1.04, 0.2], [0.7, 0.02], [0.26, 0.02]], lower: [[0.26, 0.05], [0.64, 0.1], [0.96, 0.28], [1.1, 0.5], [0.88, 0.32], [0.6, 0.18], [0.24, 0.14]], holds: [1.2, 0.08, 0.2, -0.5], neck: 'thin' },
  // Sawbill
  { tool: 'saw', hue: 165, level: 0.36, beak: 8, beakLevel: 0.5, upper: [[0.24, -0.12], [0.94, -0.16], [1.0, -0.04], [0.92, 0.0], [0.8, -0.06], [0.7, 0.01], [0.6, -0.05], [0.5, 0.02], [0.38, -0.03], [0.26, 0.02]], lower: [[0.24, 0.1], [0.4, 0.04], [0.52, 0.12], [0.64, 0.05], [0.76, 0.13], [0.9, 0.08], [0.88, 0.2], [0.24, 0.24]], holds: [1.02, 0.02, 0.23, 1.2], crest: 'plume' },
  // Shoebill, for the garden
  { tool: 'trowel', hue: 210, level: 0.5, beak: 40, beakLevel: 0.74, upper: [[0.16, -0.24], [0.6, -0.2], [0.98, -0.16], [1.06, 0.06], [0.9, 0.0], [0.22, 0.02]], lower: [[0.2, 0.1], [0.86, 0.1], [0.9, 0.26], [0.6, 0.42], [0.18, 0.34]], holds: [1.06, 0.06, 0.22, 1.3], neck: 'thick', crest: 'tuft' },
];

function birdHead(pen: Pen, chart: Chart, fowl: Fowl) {
  const { look, plate } = chart;
  const color = distinct(plate, [near(look, fowl.hue, fowl.level), near(look, fowl.hue, 0.4), look.ink], 40);
  const beak = distinct(color, [near(look, fowl.beak, fowl.beakLevel), near(look, fowl.beak, 0.76), look.pale], 40);
  const second = fowl.cheek === undefined ? light(look, color, 0.35) : distinct(color, [near(look, fowl.cheek, 0.78), look.pale], 50);
  if (fowl.crest === 'plume') for (const k of [0, 1, 2]) pen.limb(color, [[-0.2, -0.2 - k * 0.04], [-0.5, -0.38 + k * 0.1], [-0.72, -0.3 + k * 0.16]], [0.06, 0.045, 0.02]);
  if (fowl.crest === 'comb') pen.poly(look.single ? second : near(look, 5, 0.5), [[0.16, -0.3], [0.02, -0.6], [-0.1, -0.44], [-0.28, -0.58], [-0.3, -0.36], [-0.5, -0.36], [-0.3, -0.1]]);
  if (fowl.crest === 'tuft') for (const k of [-1, 0, 1]) pen.limb(color, [[-0.06 + k * 0.05, -0.32], [-0.14 + k * 0.14, -0.52]], [0.045, 0.022]);
  // Neck and shoulders go down to the edge of the plate
  if (fowl.neck === 'thin') pen.limb(color, [[-0.02, 0.1], [-0.3, 0.4], [-0.12, 0.72], [-0.3, 1.02]], [0.2, 0.13, 0.13, 0.26]);
  else pen.limb(color, [[-0.02, 0.05], [-0.1, 0.42], [-0.16, 1.02]], fowl.neck === 'thick' ? [0.32, 0.34, 0.5] : [0.3, 0.24, 0.46]);
  pen.at(...([fowl.holds[0], fowl.holds[1]] as const), fowl.holds[2] * 1.25, (p) => TOOLS[fowl.tool](p, chart), fowl.holds[3], false, 0.07);
  if (fowl.tool === 'bucket') pen.blob(deep(look, beak, 0.16), fowl.lower);
  else pen.poly(deep(look, beak, 0.16), fowl.lower);
  pen.ball(color, 0, 0, 0.37, 0.35);
  pen.disc(second, 0.06, 0.1, 0.22, 0.17, 0.2);
  pen.poly(beak, fowl.upper);
  pen.line(deep(look, beak, 0.4), 0.02, between(fowl.upper[0], fowl.upper[fowl.upper.length - 1], 0.4), between(fowl.upper[1], fowl.upper[fowl.upper.length - 1], 0.45));
  pen.ball(distinct(color, [look.pale, second], 60), 0.08, -0.08, 0.085, undefined, 0, 0.016);
  pen.disc(look.ink, 0.1, -0.08, 0.045);
  pen.disc(look.pale, 0.115, -0.1, 0.014);
}

const HANDS: readonly (Kind | null)[] = [null, 'mouse', null, 'frog', null, 'cat', 'pig', null, 'raccoon', null];
// scheme-mode: semantic
export const birdBeakToolbox: PatternGenerator = {
  name: 'bird-beak-toolbox',
  displayName: 'Bird Beak Toolbox',
  description:
    'The birds open their beaks and there is a tool in each: the pelican is a bucket, the heron the pliers, the parrot cracks the hard cases, and the duckling has a spoon and is needed for the soup.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const birdSize = getParam(options, paramDefs, 'birdSize');
    const beakTools = getParam(options, paramDefs, 'beakTools');
    const workers = getParam(options, paramDefs, 'workers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3, 70);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.022);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, FOWLS.length);
    const [shiftX, shiftY, hue] = rolls(forkRand(rand), 3);

    const cloths = turned(dyes(look, 0.48), hue * 8);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.4);
    const paper = night ? lerpColor(bg, pale, 0.06) : lerpColor(pale, '#ffffff', 0.2);
    const plates = single
      ? [lerpColor(bg, night ? pale : ink, 0.13), lerpColor(bg, night ? pale : ink, 0.22)]
      : night ? [lerpColor(bg, near(look, 215, 0.42), 0.4), lerpColor(bg, near(look, 160, 0.42), 0.4)] : [lerpColor(near(look, 200, 0.8), white, 0.3), lerpColor(near(look, 40, 0.84), white, 0.25)];

    const [cell, row] = [2.72, 1.72];
    const [sx, sy] = [shiftX * cell, shiftY * row];
    pen.flat(paper, -hx, -hy, hx * 2, hy * 2);
    for (const j of span(-hy, hy, row, sy, 1)) for (const i of span(-hx, hx, cell, sx + wrap(j, 2) * cell * 0.5)) {
      const [x, y] = [sx + wrap(j, 2) * cell * 0.5 + i * cell, sy + j * row];
      if (!see(x, y, 1.7)) continue;
      const own = rolls(place(i, j), 6);
      const plate = plates[wrap(i + j, 2)];
      const chart: Chart = {
        look, plate, white,
        steel: lerpColor(ink, pale, 0.68),
        wood: single ? lerpColor(ink, pale, 0.38) : near(look, 28, 0.46),
        gold: single ? lerpColor(ink, pale, 0.76) : near(look, 44, 0.68),
        red: single ? lerpColor(ink, pale, 0.54) : near(look, 5, 0.5),
      };
      const fowl = FOWLS[dealt(deck, i + j * 5) % beakTools];
      const line = distinct(plate, [cloths[wrap(i + j * 2, cloths.length)], ink, pale], 70);
      pen.at(x, y, 1, (p) => {
        const inside = (c: Ctx) => c.roundRect(-cell / 2 + 0.06, -row / 2 + 0.06, cell - 0.12, row - 0.12, 0.12);
        p.form(plate, inside);
        p.clip(inside, () => {
          p.flat(lerpColor(plate, night ? pale : ink, 0.08), -cell / 2, 0.56, cell, 0.4);
          p.disc(lerpColor(plate, night ? pale : '#ffffff', night ? 0.08 : 0.45), -0.68, -0.08, 0.72);
          p.at(-0.84, -0.12, birdSize, (q) => birdHead(q, chart, fowl));
        });
        // The arrow: this beak is that tool
        const from: Dot = [-0.3, -0.56];
        const to: Dot = [0.42, -0.56];
        for (let k = 0; k < 5; k++) p.disc(line, mix(from[0], to[0], k / 5), from[1] - Math.sin((k / 5) * Math.PI) * 0.12, 0.034);
        p.facet(line, [to[0] - 0.08, to[1] - 0.1], [to[0] + 0.1, to[1] + 0.03], [to[0] - 0.09, to[1] + 0.12]);
        p.ball(white, 0.86, -0.42, 0.34, undefined, 0, 0);
        p.arc(line, 0.04, 0.86, -0.42, 0.34, 0, TAU);
        p.at(0.86, -0.42, 0.25, (q) => TOOLS[fowl.tool](q, { ...chart, plate: white }), 0.25, false, 0.07);
        if (own[0] >= workers) return;
        // And somebody uses it at once
        const kind = HANDS[Math.floor(own[1] * HANDS.length)];
        const job = WORK[fowl.tool];
        p.disc(withAlpha(ink, 0.16), 0.86, 0.7, 0.42, 0.045);
        p.at(1.06, 0.69, 0.68, (q) => actor(q, place(i, j, 1), kind, plate, turned(cloths, i + j), {
          hands: [[-0.31, -0.6], [0.16, -0.46]], neck: [-0.04, -0.74], mood: own[2] < 0.5 ? 'laugh' : 'puff',
          held: [(h) => h.at(-0.02, -0.12, 0.2, (t) => TOOLS[fowl.tool](t, chart), -0.4, false, 0.09), null],
        }), 0, false, 0.026);
        p.box(chart.wood, 0.32, 0.5, 0.44, 0.06, 0.015);
        for (const s of [0.38, 0.7]) p.line(chart.wood, 0.04, [s, 0.55], [s, 0.69]);
        const main = distinct(plate, [cloths[wrap(i + j + 1, cloths.length)], ink], 60);
        p.at(0.53, 0.38, 0.15, (q) => job(q, main, distinct(main, [chart.gold, white, ink], 60)), 0, false, 0.1);
      });
    }
    ctx.restore();
  },
};
