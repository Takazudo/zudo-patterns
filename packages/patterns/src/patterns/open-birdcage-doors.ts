import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cageSize', label: 'Cage Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'freedom', label: 'Freedom', min: 0.25, max: 1, step: 0.05, defaultValue: 0.85 },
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

interface Things {
  white: string;
  red: string;
  blue: string;
  gold: string;
  green: string;
  plum: string;
  coral: string;
  coal: string;
  wood: string;
  bark: string;
  sky: string;
  leaf: string;
  metals: readonly string[];
  plumes: readonly string[];
}

// ── Birds, about one unit long, turned to the right ─────────

interface Breed {
  tail: 'short' | 'long' | 'fork' | 'fan';
  beak: 'small' | 'hook' | 'huge' | 'needle';
  crest: boolean;
  /** Length of the neck */
  neck: number;
  /** Stoutness */
  round: number;
  size: number;
  /** Places in the list of plumes: body, wing, belly, beak */
  paint: readonly [number, number, number, number];
}

const BREEDS: readonly Breed[] = [
  // Swallow, parrot, toucan, canary, hoopoe, hummingbird, dove, bullfinch, heron
  { tail: 'fork', beak: 'small', crest: false, neck: 0, round: 0.85, size: 0.95, paint: [1, 7, 6, 7] },
  { tail: 'long', beak: 'hook', crest: false, neck: 0.03, round: 1.05, size: 1.1, paint: [3, 1, 2, 7] },
  { tail: 'short', beak: 'huge', crest: false, neck: 0.02, round: 1.05, size: 1.05, paint: [7, 7, 6, 2] },
  { tail: 'short', beak: 'small', crest: false, neck: 0, round: 1.15, size: 0.8, paint: [2, 5, 6, 0] },
  { tail: 'fan', beak: 'needle', crest: true, neck: 0.05, round: 0.9, size: 1, paint: [5, 7, 6, 7] },
  { tail: 'short', beak: 'needle', crest: false, neck: 0, round: 0.75, size: 0.66, paint: [3, 4, 6, 7] },
  { tail: 'fan', beak: 'small', crest: false, neck: 0.03, round: 1.1, size: 1, paint: [6, 1, 6, 5] },
  { tail: 'short', beak: 'small', crest: false, neck: 0, round: 1.3, size: 0.85, paint: [0, 7, 0, 2] },
  { tail: 'short', beak: 'needle', crest: true, neck: 0.3, round: 0.9, size: 1.1, paint: [4, 1, 6, 2] },
];

interface Flap {
  /** Wings up, down or folded */
  wings: 'up' | 'down' | 'shut';
  sleepy?: boolean;
  sings?: boolean;
  legs?: boolean;
  over?: (head: Pen) => void;
}

/** The feet are at y = 0.3, the middle of the body is the origin */
function drawFowl(pen: Pen, things: Things, breed: Breed, { wings, sleepy, sings, legs, over }: Flap) {
  pen.at(0, 0, breed.size, (p) => {
    const [body, wing, belly, beak] = breed.paint.map((at) => things.plumes[at]);
    const { round } = breed;
    const feather = (near2: boolean) => {
      const color = near2 ? wing : deep(p.look, wing, 0.25);
      const s = wings === 'up' ? -1 : 1;
      const dx = near2 ? 0 : 0.14;
      p.form(color, (c) => {
        c.moveTo(0.16 + dx, -0.04);
        c.quadraticCurveTo(0.1 + dx, s * 0.44, -0.24 + dx, s * 0.76);
        for (const [x, y] of [[-0.24, 0.58], [-0.38, 0.6], [-0.33, 0.42], [-0.44, 0.38], [-0.35, 0.22]]) c.lineTo(x + dx, s * y);
        c.quadraticCurveTo(-0.3 + dx, s * 0.08, -0.22 + dx, -0.02);
        c.closePath();
      });
    };
    if (wings !== 'shut') feather(false);
    if (legs) for (const x of [-0.03, 0.09]) p.line(distinct(things.sky, [beak, things.coal], 60), 0.032, [x, 0.12], [x, 0.3], [x + 0.08, 0.3]);
    if (breed.tail === 'fork') for (const k of [-0.13, 0.1]) p.poly(wing, [[-0.28, -0.06], [-0.92, k - 0.02], [-0.3, 0.08]]);
    else if (breed.tail === 'long') for (const [k, color] of [[0.24, wing], [0.1, belly], [0.0, body]] as const) p.limb(color, [[-0.26, 0], [-0.7, 0.04 + k * 0.5], [-1.02, 0.06 + k]], [0.09, 0.07, 0.03]);
    else if (breed.tail === 'fan') p.poly(wing, [[-0.24, -0.06], [-0.74, -0.2], [-0.8, -0.03], [-0.74, 0.14], [-0.24, 0.08]]);
    else p.poly(wing, [[-0.24, -0.06], [-0.6, -0.1], [-0.56, 0.08], [-0.24, 0.08]]);
    const [hx, hy] = [0.34 + breed.neck * 0.3, -0.16 - breed.neck];
    if (breed.neck > 0.1) p.limb(body, [[0.18, 0], [0.38, -0.1], [hx - 0.08, hy + 0.06]], [0.13, 0.09, 0.08]);
    if (breed.crest) for (const a of [-2.6, -2.2, -1.8]) p.limb(wing, [[hx - 0.03, hy - 0.06], polar(0.34, a, hx, hy)], [0.05, 0.025]);
    const shape = (c: Ctx) => {
      c.moveTo(-0.4, -0.02);
      c.bezierCurveTo(-0.2, -0.26 * round, 0.16, -0.26 * round, 0.38, -0.1);
      c.bezierCurveTo(0.4, 0.2 * round, -0.1, 0.32 * round, -0.4, -0.02);
    };
    p.form(body, shape);
    p.clip(shape, () => p.ball(belly, 0.16, 0.2 * round, 0.34, 0.16 * round, 0, 0));
    // Beak behind the head
    const open = sings ? 0.09 : 0.02;
    if (breed.beak === 'huge') {
      p.form(beak, (c) => {
        c.moveTo(hx + 0.08, hy - 0.12);
        c.quadraticCurveTo(hx + 0.52, hy - 0.2, hx + 0.6, hy + 0.12);
        c.quadraticCurveTo(hx + 0.36, hy + 0.02, hx + 0.08, hy + 0.1);
        c.closePath();
      });
      p.disc(things.coal, hx + 0.53, hy - 0.01, 0.05, 0.06);
    } else if (breed.beak === 'hook') p.form(beak, (c) => {
      c.moveTo(hx + 0.08, hy - 0.1);
      c.quadraticCurveTo(hx + 0.32, hy - 0.08, hx + 0.24, hy + 0.14);
      c.quadraticCurveTo(hx + 0.18, hy + 0.06, hx + 0.08, hy + 0.08);
      c.closePath();
    });
    else {
      const long = breed.beak === 'needle' ? 0.42 : 0.26;
      p.poly(beak, [[hx + 0.1, hy - 0.05], [hx + long, hy - open], [hx + 0.1, hy + 0.02]]);
      p.poly(beak, [[hx + 0.1, hy], [hx + long * 0.94, hy + open], [hx + 0.1, hy + 0.06]]);
    }
    p.ball(body, hx, hy, 0.165);
    const eye = distinct(body, [p.look.ink, p.look.pale], 110);
    if (sleepy) p.arc(eye, 0.028, hx + 0.05, hy - 0.03, 0.04, 0.2, Math.PI - 0.2);
    else p.disc(eye, hx + 0.06, hy - 0.025, 0.029);
    if (wings === 'shut') p.blob(wing, [[-0.46, 0], [-0.16, -0.13], [0.16, -0.1], [0.12, 0.09], [-0.12, 0.12]]);
    else feather(true);
    if (over) p.at(hx, hy, 0.165, over);
  });
}

// ── Cages. The floor is y = 0, the ring at the top is y = -high ─────────

interface Form {
  high: number;
  /** Half the width at a share of the height */
  side: readonly Dot[];
  /** Straight walls instead of round ones */
  flat?: boolean;
  /** Corners stay sharp */
  sharp?: boolean;
  /** Roofs over the wires: bottom, top, half width at the bottom and at the top, as shares of the height */
  roofs?: readonly (readonly [number, number, number, number])[];
  rings: readonly number[];
}

const FORMS = {
  dome: { high: 2.9, side: [[0, 1.0], [0.5, 1.02], [0.72, 0.94], [0.88, 0.66], [0.96, 0.34], [1, 0.05]], rings: [0.32, 0.6] },
  bell: { high: 2.9, side: [[0, 1.2], [0.1, 1.02], [0.36, 0.86], [0.68, 0.76], [0.88, 0.5], [1, 0.05]], rings: [0.16, 0.5, 0.74] },
  house: { high: 2.75, side: [[0, 1.05], [0.58, 1.05]], flat: true, sharp: true, roofs: [[0.56, 1, 1.32, 0.12]], rings: [0.3] },
  pagoda: { high: 3.2, side: [[0, 1.0], [0.36, 1.0], [0.361, 0.72], [0.66, 0.72], [0.661, 0.46], [0.86, 0.46]], flat: true, sharp: true, roofs: [[0.34, 0.45, 1.36, 0.74], [0.62, 0.72, 1.06, 0.5], [0.84, 1, 0.82, 0.05]], rings: [] },
  ball: { high: 2.6, side: [[0, 0.62], [0.12, 0.98], [0.3, 1.22], [0.5, 1.3], [0.7, 1.22], [0.88, 0.86], [1, 0.08]], rings: [0.5, 0.78] },
  tower: { high: 3.3, side: [[0, 0.86], [0.66, 0.86]], sharp: true, roofs: [[0.64, 1, 1.08, 0.04]], rings: [0.22, 0.46] },
  lantern: { high: 2.8, side: [[0, 0.62], [0.26, 1.12], [0.68, 1.12], [0.9, 0.5]], sharp: true, flat: true, roofs: [[0.88, 1, 0.66, 0.1]], rings: [0.26, 0.68] },
  balloon: { high: 3.1, side: [[0, 0.58], [0.2, 0.62], [0.42, 0.98], [0.66, 1.18], [0.86, 0.9], [0.96, 0.4], [1, 0.05]], rings: [0.2, 0.44, 0.68] },
  cone: { high: 2.9, side: [[0, 1.24], [0.9, 0.16]], sharp: true, roofs: [[0.78, 1, 0.42, 0.04]], rings: [0.24, 0.5] },
} as const satisfies Record<string, Form>;

function halfAt({ side, sharp }: Form, t: number): number {
  let i = 0;
  while (i < side.length - 2 && side[i + 1][0] < t) i++;
  const [[a, x], [b, y]] = [side[i], side[i + 1]];
  const s = Math.max(0, Math.min(1, (t - a) / (b - a)));
  if (sharp) return mix(x, y, s);
  const before = side[Math.max(0, i - 1)][1];
  const after = side[Math.min(side.length - 1, i + 2)][1];
  const s2 = s * s;
  return Math.max(0.03, 0.5 * (2 * x + (y - before) * s + (2 * before - 5 * x + 4 * y - after) * s2 + (3 * x - before - 3 * y + after) * s2 * s));
}

/** Door from its lower left corner: middle, half width, bottom and top as lengths */
const DOOR = { half: 0.44, low: 0.1, high: 1.16 };

function drawCage(pen: Pen, things: Things, form: Form, color: string, roof: string, open: number, inside: (pen: Pen) => void) {
  const { high, rings } = form;
  const last = form.side[form.side.length - 1][0];
  const { look } = pen;
  const wire = (points: readonly Dot[], wide: number, tone = color) => {
    pen.line(deep(look, tone, 0.62), wide + 0.03, ...points);
    pen.line(tone, wide, ...points);
  };
  const bar = (a: number, from = 0, to = last) => {
    const lean = form.flat ? a : Math.sin((a * Math.PI) / 2);
    const steps = 14;
    return Array.from({ length: steps + 1 }, (_, i): Dot => {
      const t = mix(from, to, i / steps);
      return [lean * halfAt(form, t), -t * high];
    });
  };
  const wall = (c: Ctx) => {
    for (const dot of bar(-1)) c.lineTo(...dot);
    for (const dot of bar(1).reverse()) c.lineTo(...dot);
    c.closePath();
  };
  const left = halfAt(form, 0);
  pen.form(withAlpha(look.night ? things.white : look.pale, look.night ? 0.13 : 0.5), wall, 0);
  // Wires at the back
  const faint = lerpColor(color, look.night ? things.sky : look.pale, 0.55);
  for (const a of [-0.7, -0.35, 0, 0.35, 0.7]) pen.line(faint, 0.024, ...bar(a));
  pen.clip((c) => {
    c.rect(-4, -high - 3, 8, high + 3.02);
  }, () => inside(pen));
  const hoop = (t: number, wide: number) => {
    const r = halfAt(form, t);
    const y = -t * high;
    if (form.flat) wire([[-r, y], [r, y]], wide);
    else {
      const arc = Array.from({ length: 13 }, (_, i): Dot => [r * Math.sin((i / 12 - 0.5) * Math.PI), y + 0.11 * r * Math.cos((i / 12 - 0.5) * Math.PI)]);
      wire(arc, wide);
    }
  };
  // Front wires leave the doorway free
  const doorTop = DOOR.high / high;
  for (const a of [-1, -0.76, -0.5, -0.25, 0, 0.25, 0.5, 0.76, 1]) {
    const x = Math.abs(form.flat ? a : Math.sin((a * Math.PI) / 2)) * halfAt(form, 0.2);
    wire(bar(a, x < DOOR.half - 0.02 ? doorTop : 0), Math.abs(a) === 1 ? 0.05 : 0.026);
  }
  for (const t of rings) {
    if (t * high > DOOR.high) hoop(t, 0.034);
    else {
      const r = halfAt(form, t);
      for (const s of [-1, 1]) wire([[s * r, -t * high], [s * (r + DOOR.half) * 0.5, -t * high + (form.flat ? 0 : 0.08)], [s * DOOR.half, -t * high + (form.flat ? 0 : 0.1)]], 0.034);
    }
  }
  // Doorway and the door that stands open
  wire([[-DOOR.half, -DOOR.low], [-DOOR.half, -DOOR.high], [DOOR.half, -DOOR.high], [DOOR.half, -DOOR.low]], 0.05);
  const swing = mix(0.4, 0.98, open);
  const at = (u: number, y: number): Dot => [DOOR.half + u * swing * 0.84, -y + u * mix(0.32, 0.14, open)];
  for (const u of [0.25, 0.5, 0.75]) wire([at(u, DOOR.low), at(u, DOOR.high)], 0.024);
  wire([at(0, DOOR.low), at(1, DOOR.low), at(1, DOOR.high), at(0, DOOR.high)], 0.05);
  wire([at(0, 0.62), at(1, 0.62)], 0.03);
  pen.ball(roof, ...at(0.88, 0.72), 0.06);
  // Roofs
  for (const [from, to, w, v] of form.roofs ?? []) {
    pen.form(roof, (c) => {
      c.moveTo(-w, -from * high);
      c.quadraticCurveTo(-v - (w - v) * 0.36, -mix(from, to, 0.3) * high, -v, -to * high);
      c.lineTo(v, -to * high);
      c.quadraticCurveTo(v + (w - v) * 0.36, -mix(from, to, 0.3) * high, w, -from * high);
      c.quadraticCurveTo(0, -from * high + 0.12, -w, -from * high);
    });
    for (const k of [-0.6, -0.2, 0.2, 0.6]) pen.line(light(look, roof, 0.4), 0.026, [k * w, -from * high + 0.02], [k * mix(w, v, 0.86), -mix(from, to, 0.8) * high]);
  }

  // Tray
  pen.box(roof, -left - 0.1, -0.08, left * 2 + 0.2, 0.2, 0.08);
  for (let i = 0; i < 5; i++) pen.disc(light(look, roof, 0.5), mix(-left, left, (i + 0.5) / 5), 0.02, 0.035);
  pen.stroke(deep(look, color, 0.62), 0.1, (c) => c.arc(0, -high - 0.1, 0.1, 0, TAU));
  pen.stroke(color, 0.065, (c) => c.arc(0, -high - 0.1, 0.1, 0, TAU));
}

// ── What goes on inside ─────────

type Scene = (pen: Pen, things: Things, breed: Breed, other: Breed, sway: number) => void;

const potted = (pen: Pen, things: Things, x: number, y: number, size: number, kind: number) => pen.at(x, y, size, (p) => {
  if (kind === 0) for (let i = 0; i < 7; i++) {
    const a = -Math.PI / 2 + (i - 3) * 0.36;
    const [ex, ey] = polar(0.9, a, 0, -0.2);
    p.blob(i % 2 ? things.leaf : deep(p.look, things.leaf, 0.22), [[0, -0.2], [ex * 0.6 - 0.1, ey * 0.7], [ex, ey + Math.abs(i - 3) * 0.1], [ex * 0.6 + 0.12, ey * 0.62]]);
  } else if (kind === 1) {
    p.limb(things.leaf, [[0, -0.2], [0.02, -0.9]], [0.05, 0.035]);
    for (const [lx, ly, s] of [[0.02, -0.4, 1], [0.02, -0.55, -1], [0.02, -0.7, 1]]) p.blob(things.leaf, [[lx, ly], [lx + s * 0.18, ly - 0.14], [lx + s * 0.34, ly - 0.06], [lx + s * 0.16, ly + 0.05]]);
    for (let i = 0; i < 7; i++) p.ball(things.coral, ...polar(0.17, (i / 7) * TAU, 0.02, -1.0), 0.1);
    p.ball(things.gold, 0.02, -1.0, 0.11);
  } else {
    p.blob(things.leaf, [[-0.2, -0.2], [-0.24, -0.66], [0, -0.92], [0.24, -0.66], [0.2, -0.2]]);
    p.limb(things.leaf, [[0.18, -0.44], [0.4, -0.5], [0.42, -0.74]], [0.09, 0.09, 0.08]);
    for (const [px, py] of [[-0.1, -0.4], [0.08, -0.56], [-0.08, -0.7], [0.1, -0.34]]) p.line(things.white, 0.03, [px, py], [px + 0.05, py - 0.06]);
    p.ball(things.red, 0, -0.94, 0.08);
  }
  p.poly(things.coral, [[-0.27, -0.28], [0.27, -0.28], [0.2, 0.02], [-0.2, 0.02]]);
  p.box(things.coral, -0.31, -0.34, 0.62, 0.12, 0.03);
});

const SCENES: readonly Scene[] = [
  // Office hours
  (pen, things, breed) => {
    pen.at(-0.5, -0.62, 0.92, (p) => drawFowl(p, things, breed, {
      wings: 'shut',
      legs: true,
      over: (h) => {
        for (const x of [0.1, 0.75]) h.stroke(things.gold, 0.16, (c) => c.arc(x, -0.1, 0.34, 0, TAU));
      },
    }));
    pen.box(things.wood, -0.86, -0.36, 0.5, 0.12, 0.03);
    pen.limb(things.wood, [[-0.6, -0.26], [-0.6, -0.08]], [0.035, 0.05]);
    pen.box(things.wood, -0.16, -0.62, 0.94, 0.1, 0.02);
    for (const x of [-0.08, 0.68]) pen.box(things.wood, x - 0.03, -0.52, 0.07, 0.46, 0);
    // A typewriter, papers and a lamp
    pen.poly(things.red, [[0.02, -0.62], [0.1, -0.82], [0.38, -0.82], [0.44, -0.62]]);
    pen.poly(things.white, [[0.13, -0.82], [0.12, -1.08], [0.36, -1.08], [0.35, -0.82]]);
    for (const y of [-1.0, -0.93]) pen.line(things.blue, 0.022, [0.17, y], [0.31, y]);
    for (let i = 0; i < 4; i++) pen.box(things.white, 0.5 + (i % 2) * 0.03, -0.67 - i * 0.045, 0.24, 0.045, 0);
    pen.curve(things.gold, 0.045, [[0.66, -0.8], [0.76, -1.12], [0.5, -1.34]]);
    pen.poly(things.gold, [[0.52, -1.44], [0.62, -1.28], [0.36, -1.16], [0.28, -1.36]]);
  },
  // Only for the swing
  (pen, things, breed, _other, sway) => {
    pen.at(0, -2.25, 1, (p) => {
      for (const x of [-0.42, 0.42]) p.line(things.coal, 0.03, [x * 0.5, 0], [x, 1.06]);
      p.limb(things.wood, [[-0.54, 1.06], [0.54, 1.06]], [0.055, 0.055]);
      p.at(0, 0.76, 1, (q) => drawFowl(q, things, breed, { wings: 'up', legs: true, sings: true }), -0.1);
    }, (sway - 0.5) * 0.7);
  },
  // The biggest one, and still he sulks
  (pen, things) => {
    const fur = pen.look.single ? things.white : things.coral;
    const dark = deep(pen.look, fur, 0.55);
    pen.box(things.blue, -0.86, -0.22, 1.72, 0.18, 0.08);
    pen.limb(fur, [[-0.5, -0.26], [-0.86, -0.3], [-0.9, -0.72], [-0.7, -0.84]], [0.1, 0.1, 0.09, 0.06]);
    pen.form(fur, (c) => {
      c.moveTo(-0.6, -0.18);
      c.bezierCurveTo(-0.72, -0.9, -0.4, -1.3, 0, -1.3);
      c.bezierCurveTo(0.44, -1.3, 0.72, -0.9, 0.6, -0.18);
      c.closePath();
    });
    for (const y of [-0.92, -0.72, -0.52]) for (const s of [-1, 1]) pen.line(dark, 0.055, [s * 0.6, y], [s * 0.38, y + 0.06]);
    // Folded arms
    pen.limb(fur, [[-0.42, -0.86], [-0.28, -0.6], [0.26, -0.6]], [0.1, 0.1, 0.08]);
    pen.limb(fur, [[0.42, -0.86], [0.3, -0.54], [-0.26, -0.5]], [0.1, 0.1, 0.08]);
    for (const s of [-1, 1]) pen.ball(fur, s * 0.3, -0.18, 0.17, 0.1);
    pen.at(0, -1.42, 0.52, (h) => {
      h.poly(fur, [[-1.0, -0.1], [-0.94, -1.42], [-0.24, -0.76], [0.24, -0.76], [0.94, -1.42], [1.0, -0.1]]);
      h.ball(fur, 0, 0, 1.04, 0.84);
      h.facet(fur, [-0.86, -0.1], [-0.7, -0.84], [0.7, -0.84], [0.86, -0.1]);
      for (const s of [-1, 1]) h.facet(things.red, [s * 0.86, -0.7], [s * 0.84, -1.12], [s * 0.5, -0.78]);
      for (const s of [-1, 1]) {
        h.disc(dark, s * 0.4, 0, 0.13, 0.12);
        h.line(dark, 0.11, [s * 0.66, -0.2], [s * 0.2, -0.08]);
        for (const y of [0.24, 0.4]) h.line(dark, 0.045, [s * 0.6, y], [s * 1.2, y + 0.1]);
      }
      for (const x of [-0.16, 0, 0.16]) h.line(dark, 0.08, [x, -0.72], [x, -0.46]);
      h.disc(things.red, 0, 0.2, 0.1, 0.07);
      h.curve(dark, 0.08, [[-0.26, 0.54], [0, 0.4], [0.26, 0.54]]);
    });
  },
  // Plants have moved in
  (pen, things) => {
    potted(pen, things, -0.5, -0.06, 1.05, 0);
    potted(pen, things, 0.52, -0.06, 0.95, 1);
    potted(pen, things, 0.04, -0.06, 0.76, 2);
    pen.curve(things.leaf, 0.05, [[-0.5, -0.9], [-0.86, -1.3], [-0.6, -1.8], [0.2, -2.0], [0.9, -1.8], [1.3, -2.1], [1.5, -1.8]]);
    for (const [x, y, a] of [[-0.8, -1.24, 0.6], [-0.7, -1.66, 2.4], [-0.26, -1.96, -0.6], [0.24, -1.98, 0.8], [0.74, -1.9, -0.9], [1.2, -2.06, 0.6], [1.5, -1.84, 1.4]]) pen.disc(things.leaf, ...polar(0.13, a, x, y), 0.17, 0.09, a);
  },
  // Tea for two
  (pen, things, breed, other) => {
    pen.at(-0.56, -0.38, 0.86, (p) => drawFowl(p, things, breed, { wings: 'shut', legs: true }));
    pen.at(0.6, -0.38, 0.86, (p) => drawFowl(p, things, other, { wings: 'shut', legs: true, sings: true }), 0, true);
    pen.box(things.white, -0.24, -0.6, 0.48, 0.09, 0.03);
    pen.limb(things.wood, [[0, -0.5], [0, -0.08]], [0.04, 0.07]);
    pen.ball(things.red, 0, -0.72, 0.13, 0.11);
    pen.line(things.red, 0.05, [0.1, -0.7], [0.22, -0.8]);
    pen.disc(things.gold, 0, -0.85, 0.035);
    for (const [x, y] of [[-0.06, -1.0], [0.05, -1.14]]) pen.curve(withAlpha(things.white, 0.8), 0.035, [[x, y + 0.08], [x + 0.05, y], [x, y - 0.08]]);
  },
  // A nest that nobody guards
  (pen, things, breed) => {
    for (const [x, y] of [[-0.24, -0.5], [0.02, -0.56], [0.28, -0.5]]) pen.ball(pen.look.single ? things.white : light(pen.look, things.blue, 0.6), x, y, 0.17, 0.22);
    pen.blob(things.wood, [[-0.74, -0.44], [0, -0.32], [0.74, -0.44], [0.56, -0.08], [-0.56, -0.08]]);
    for (const [a, b] of [[[-0.6, -0.34], [0.2, -0.16]], [[-0.2, -0.32], [0.62, -0.24]], [[-0.44, -0.16], [0.4, -0.3]]] as [Dot, Dot][]) pen.line(light(pen.look, things.wood, 0.4), 0.035, a, b);
    pen.limb(things.wood, [[-0.7, -1.42], [0.7, -1.42]], [0.045, 0.045]);
    pen.at(0, -1.72, 0.92, (p) => drawFowl(p, things, breed, { wings: 'shut', legs: true, sleepy: true }));
  },
  // Rehearsal on the roof
  (pen, things, breed) => {
    pen.limb(things.wood, [[-0.66, -1.36], [0.66, -1.36]], [0.045, 0.045]);
    for (const [x, y, color] of [[-0.3, -1.1, things.red], [0.06, -0.98, things.gold], [0.38, -1.1, things.blue]] as const) {
      pen.line(things.coal, 0.022, [x, -1.32], [x, y]);
      pen.poly(color, [[x, y], [x + 0.11, y + 0.24], [x - 0.11, y + 0.24]]);
      pen.disc(things.coal, x, y + 0.26, 0.035);
    }
    pen.at(-0.1, -0.36, 0.86, (p) => drawFowl(p, things, breed, { wings: 'down', legs: true, sings: true }));
  },
];

/** Keys nobody needs any more */
function key(pen: Pen, x: number, y: number, size: number, color: string, turn: number) {
  pen.at(x, y, size, (p) => {
    p.stroke(deep(p.look, color, 0.62), 0.13, (c) => c.arc(0, 0.16, 0.13, 0, TAU));
    p.poly(color, [[-0.045, 0.28], [0.045, 0.28], [0.045, 0.72], [0.2, 0.72], [0.2, 0.6], [0.13, 0.6], [0.13, 0.54], [0.2, 0.54], [0.2, 0.46], [0.045, 0.46]].map(([a, b]): Dot => [a, b]));
    p.stroke(color, 0.085, (c) => c.arc(0, 0.16, 0.13, 0, TAU));
  }, turn);
}

/** The flock leaves and takes the washing along */
function washing(pen: Pen, things: Things, breeds: readonly Breed[], wave: number) {
  const line = (t: number): Dot => [mix(-1.9, 1.9, t), Math.sin(t * Math.PI * 4) * 0.13 + 0.1 - t * 0.5];
  const [a, b, c, d] = [things.white, things.red, things.gold, things.blue];
  pen.curve(things.coal, 0.035, Array.from({ length: 25 }, (_, i) => line(i / 24)));
  const hang = (t: number, draw: (p: Pen) => void) => pen.at(...line(t), 1, (p) => {
    draw(p);
    for (const x of [-0.14, 0.14]) p.box(things.wood, x - 0.025, -0.06, 0.05, 0.13, 0.01);
  }, 0.24 + wave * 0.12);
  hang(0.13, (p) => p.poly(b, [[-0.16, 0], [0.12, 0], [0.12, 0.42], [0.32, 0.5], [0.28, 0.66], [-0.1, 0.62]]));
  hang(0.36, (p) => {
    p.poly(a, [[-0.22, 0], [-0.46, 0.22], [-0.32, 0.36], [-0.22, 0.28], [-0.24, 0.8], [0.24, 0.8], [0.22, 0.28], [0.32, 0.36], [0.46, 0.22], [0.22, 0], [0, 0.09]]);
    for (const y of [0.4, 0.54, 0.68]) p.line(d, 0.05, [-0.22, y], [0.22, y]);
  });
  hang(0.63, (p) => {
    p.poly(d, [[-0.24, 0], [0.24, 0], [0.32, 0.8], [0.06, 0.82], [0, 0.34], [-0.08, 0.82], [-0.34, 0.8]]);
    p.line(c, 0.05, [-0.24, 0.06], [0.24, 0.06]);
  });
  hang(0.86, (p) => {
    p.poly(c, [[-0.18, 0], [0.18, 0], [0.34, 0.6], [-0.34, 0.6]]);
    for (const [x, y] of [[-0.1, 0.2], [0.1, 0.3], [-0.12, 0.44], [0.16, 0.5]]) p.disc(b, x, y, 0.045);
  });
  for (const [t, i] of [[0, 0], [0.25, 1], [0.5, 2], [0.75, 3], [1, 4]]) {
    const [x, y] = line(t);
    pen.at(x - 0.26, y - 0.04, 0.64, (p) => drawFowl(p, things, breeds[i % breeds.length], { wings: i % 2 ? 'down' : 'up' }), -0.16);
  }
}

// scheme-mode: semantic — bg tints the sky, foregrounds for cages, birds and leaves
export const openBirdcageDoors: PatternGenerator = {
  name: 'open-birdcage-doors',
  displayName: 'Open Birdcage Doors',
  description:
    'Cages of all forms hang with their doors open, and nobody is locked in: a bird has his office in one, another comes for the swing, a cat sulks in the biggest, plants have moved in, a flock leaves with the washing, and a boy hangs the keys on the tree.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cageSize = getParam(options, paramDefs, 'cageSize');
    const visitors = getParam(options, paramDefs, 'visitors');
    const freedom = getParam(options, paramDefs, 'freedom');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.094, 18);
    const [slideX, slideY, flip, sceneRoll, formRoll, strideRoll] = rolls(forkRand(rand), 6);
    const place = forkPlaces(rand);

    const day = (hue: number, level: number, after: number) => near(look, hue, night ? after : level);
    const sky = single ? toned(look, bg, night ? 0.14 : 0.86) : lerpColor(day(212, 0.68, 0.2), night ? ink : pale, night ? 0.1 : 0.22);
    const tone = (level: number) => toned(look, look.brights[0], level);
    const things: Things = {
      white: toned(look, pale, night ? 0.94 : 0.99),
      red: day(6, single ? 0.34 : 0.52, 0.6),
      blue: day(212, single ? 0.24 : 0.42, 0.56),
      gold: day(45, single ? 0.62 : 0.78, 0.8),
      green: day(150, 0.46, 0.56),
      plum: day(305, 0.44, 0.58),
      coral: single ? tone(0.7) : lerpColor(day(16, 0.66, 0.68), pale, 0.08),
      coal: toned(look, ink, night ? 0.06 : 0.08),
      wood: day(28, 0.46, 0.5),
      bark: day(28, 0.36, 0.4),
      sky,
      leaf: day(140, 0.48, 0.46),
      metals: [],
      plumes: [],
    };
    things.metals = single ? [tone(night ? 0.72 : 0.24), tone(night ? 0.9 : 0.4)] : [things.gold, things.plum, things.white, things.green, things.red, things.blue].filter((color) => contrastRatio(color, sky) >= 1.35);
    if (things.metals.length < 2) things.metals = [things.coal, things.red];
    things.plumes = [things.red, things.blue, things.gold, things.green, lerpColor(things.blue, things.white, 0.62), things.coral, things.white, lerpColor(things.coal, things.blue, night ? 0.4 : 0.2)];
    const clothes = single ? [things.white, things.coal, things.gold] : [things.red, things.gold, things.blue, things.plum, things.white];

    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);
    const [CELL, ROW] = [3.3, 5.5];
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit * (flip < 0.5 ? 1 : -1), unit);
    const root = new Pen(ctx, look, unit, 0.022);
    const offsetX = slideX * CELL;
    const offsetY = slideY * ROW;
    const [firstRow, lastRow] = [Math.floor((-halfY - offsetY) / ROW) - 1, Math.ceil((halfY - offsetY) / ROW) + 1];
    const [firstCol, lastCol] = [Math.floor((-halfX - offsetX) / CELL) - 1, Math.ceil((halfX - offsetX) / CELL) + 1];

    // Soft clouds
    const cloud = lerpColor(sky, pale, night ? 0.1 : 0.55);
    for (let row = firstRow; row <= lastRow; row++) for (let col = firstCol; col <= lastCol; col++) {
      const [a, b, c] = rolls(place(col + 500, row), 3);
      if (c > 0.62) continue;
      const [x, y] = [(col + a) * CELL + offsetX, (row + b) * ROW + offsetY];
      const s = 0.7 + c;
      ctx.fillStyle = cloud;
      ctx.beginPath();
      for (const [dx, dy, r] of [[-0.8, 0, 0.42], [-0.2, -0.26, 0.6], [0.5, -0.1, 0.48], [1.0, 0.06, 0.34]]) {
        ctx.moveTo(x + (dx + r) * s, y + dy * s);
        ctx.arc(x + dx * s, y + dy * s, r * s, 0, TAU);
      }
      ctx.roundRect(x - 1.2 * s, y - 0.06 * s, 2.5 * s, 0.46 * s, 0.23 * s);
      ctx.fill();
    }

    const bough = (x: number, row: number) => row * ROW + offsetY + Math.sin(x * 0.42 + row * 1.9) * 0.34 + Math.sin(x * 0.93 + row * 0.7) * 0.14;
    const cycle = 9;
    const stride = pick([4, 5], strideRoll);
    const slot = (col: number, row: number) => wrap(col + row * stride + Math.floor(sceneRoll * cycle), cycle);
    // The last two places of a round are the washing and the boy
    const [WASHING, BOY] = [5, 8];
    const names = Object.keys(FORMS) as (keyof typeof FORMS)[];

    for (let row = firstRow; row <= lastRow; row++) {
      const cells = Array.from({ length: lastCol - firstCol + 1 }, (_, i) => {
        const col = firstCol + i;
        const own = place(col, row);
        return { col, kind: slot(col, row), roll: rolls(own, 12), own, x: (col + 0.5) * CELL + offsetX };
      });
      // Leaves behind the bough
      const leaf = (x: number, y: number, a: number, r: number, dark: boolean) => root.form(dark ? deep(look, things.leaf, 0.22) : things.leaf, (c) => {
        const [tx, ty] = polar(r, a, x, y);
        const [ux, uy] = polar(r * 0.42, a + 1.2, x, y);
        const [vx, vy] = polar(r * 0.42, a - 1.2, x, y);
        c.moveTo(x, y);
        c.quadraticCurveTo(ux, uy, tx, ty);
        c.quadraticCurveTo(vx, vy, x, y);
      });
      for (const { x, roll } of cells) for (let i = 0; i < 6; i++) {
        const lx = x + (i / 6 - 0.5) * CELL + roll[0] * 0.3;
        leaf(lx, bough(lx, row), i % 2 ? 0.7 + roll[1] * 0.8 : -0.6 - roll[2] * 1.4, 0.46 + (i % 3) * 0.08, i % 3 === 0);
      }
      const spine: Dot[] = [];
      for (let i = Math.floor(-halfX / 0.6) - 2; i <= Math.ceil(halfX / 0.6) + 2; i++) spine.push([i * 0.6, bough(i * 0.6, row)]);
      root.curve(deep(look, things.bark, 0.6), 0.29, spine);
      root.curve(things.bark, 0.25, spine);
      root.curve(light(look, things.bark, 0.3), 0.05, spine.map(([x, y]): Dot => [x, y - 0.06]));

      for (const { x, kind, roll, own, col } of cells) {
        const y = bough(x, row);
        const breeds = [0, 1, 2, 3, 4].map((k) => BREEDS[wrap(Math.floor(roll[3] * BREEDS.length) + k * 2, BREEDS.length)]);
        const life = forkRand(own);
        if (kind === BOY) {
          const twigs: Dot[] = [[-1.25, 0.5], [-0.8, 1.1], [-0.34, 1.7], [0.16, 0.9], [0.62, 1.5], [1.06, 0.7], [1.42, 1.3]];
          twigs.forEach(([dx, drop], i) => {
            const top = bough(x + dx, row);
            root.line(things.red, 0.03, [x + dx, top], [x + dx, top + drop]);
            key(root, x + dx, top + drop, 1, i % 2 ? things.gold : things.metals[1], Math.sin(i * 2.4 + roll[4] * 6) * 0.14);
          });
          const wear = wearOf(look, life, sky, clothes);
          Object.assign(wear, { style: pick([0, 4, 0], roll[5]), legs: 'shorts', child: true, hair: distinct(wear.skin, [pick(look.hairs, roll[2]), ...look.hairs], 60) });
          root.at(x - 0.1, y - 0.1, 1.75, (p) => drawPerson(p, wear, { hip: [0, -0.06], neck: [0.02, -0.4], hands: [[0.24, -0.12], [0.3, -0.36]], feet: [[0.24, 0.24], [0.14, 0.26]], mood: 'laugh', nod: 0.12 }, {
            held: [null, (hand) => key(hand, 0, 0, 0.5, things.gold, -0.2)],
          }));
          continue;
        }
        if (kind === WASHING) {
          root.at(x, y + 2.5 + roll[4] * 0.5, 0.94, (p) => washing(p, things, breeds, roll[5]), roll[6] * 0.16 - 0.08);
          continue;
        }
        const scene = kind < WASHING ? kind : kind - 1;
        const cat = scene === 2;
        const name = cat ? pick(['ball', 'dome'] as const, roll[6]) : names[wrap(col * 2 + row * 3 + Math.floor(formRoll * names.length), names.length)];
        const form: Form = FORMS[name];
        const size = (cat ? 1.18 : 0.94 + roll[7] * 0.08) * cageSize * Math.min(1, 2.95 / form.high);
        const drop = cat ? 0.5 : 0.36 + roll[8] * 0.95;
        const at = Math.floor(roll[9] * things.metals.length);
        const color = things.metals[at];
        const roof = things.metals[wrap(at + 1 + Math.floor(roll[10] * (things.metals.length - 1)), things.metals.length)];
        root.at(x, y, 1, (p) => {
          p.line(roof, 0.055, [0, -0.1], [0, drop + 0.06]);
          p.at(0, drop + (form.high + 0.2) * size, size, (cage) => drawCage(cage, things, form, color, roof, freedom, (q) => {
            // Low roofs need smaller tenants
            const fit = name === 'cone' || name === 'balloon' || name === 'pagoda' || name === 'tower' ? 0.86 : 1;
            if (roll[11] < visitors) q.at(0, 0, scene === 1 ? 1 : cat ? 0.88 : fit * 1.04, (r) => SCENES[scene](r, things, breeds[0], breeds[1], roll[4]));
          }));
          // Bow on the ribbon
          for (const s of [-1, 1]) {
            p.poly(roof, [[0, drop - 0.02], [s * 0.3, drop - 0.2], [s * 0.3, drop + 0.08]]);
            p.curve(roof, 0.05, [[0, drop], [s * 0.14, drop + 0.2], [s * 0.1, drop + 0.4]]);
          }
          p.ball(roof, 0, drop - 0.02, 0.07);
        }, (roll[4] - 0.5) * 0.09);
      }
      // Out in the air
      for (const { x, kind, own, col } of cells) {
        const flights = [[-1.58, 1.2], [-1.66, 2.9], [0.4, 4.86], [-1.0, 4.7]] as const;
        flights.forEach(([dx, dy], i) => {
          const fly = forkRand(own);
          const [there, jx, jy, breed, way, beat, tilt] = rolls(fly, 7);
          if (there > freedom * (0.4 + visitors * 0.6) || kind === WASHING || (kind === WASHING + 1 && i !== 2)) return;
          // Nobody flies into the boy on the bough below
          if (i > 1 && [col - 1, col, col + 1].some((c) => slot(c, row + 1) === BOY)) return;
          root.at(x + dx + (jx - 0.5) * 0.4, bough(x, row) + dy + (jy - 0.5) * 0.7, 0.86, (p) => drawFowl(p, things, pick(BREEDS, breed), { wings: beat < 0.6 ? 'up' : 'down', sings: tilt > 0.7 }), -tilt * 0.4, way < 0.5);
        });
      }
    }
    ctx.restore();
  },
};
