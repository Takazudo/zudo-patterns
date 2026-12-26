import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'plusSize', label: 'Plus Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'planting', label: 'Planting', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'gardeners', label: 'Gardeners', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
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
  /** Another head instead of a human one, with a radius of one */
  mask?: (pen: Pen) => void;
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
    if (extra.mask) extra.mask(head);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Animals ─────────

type Beast = 'cat' | 'mouse' | 'bear' | 'rabbit' | 'dog' | 'frog' | 'pig' | 'fox' | 'goat';

/** The head of an animal from the front, with a radius of one */
function beastHead(pen: Pen, kind: Beast, fur: string, mood: Mood = 'smile') {
  const { look } = pen;
  const dark = distinct(fur, [look.ink, look.pale], 90);
  const soft = lerpColor(fur, look.pale, 0.55);
  const pink = lerpColor(near(look, 355, 0.62), look.pale, 0.2);
  const eyes = (gap: number, y: number, r = 0.13) => {
    for (const side of [-1, 1]) {
      if (mood === 'shut' || mood === 'laugh') pen.arc(dark, 0.11, side * gap, y + 0.08, 0.17, Math.PI + 0.2, TAU - 0.2);
      else if (mood === 'sleep') pen.arc(dark, 0.11, side * gap, y - 0.06, 0.17, 0.2, Math.PI - 0.2);
      else pen.disc(dark, side * gap, y, r, r * 1.3);
    }
  };
  const mouth = (y: number, w = 0.24) => {
    if (mood === 'open') pen.disc(dark, 0, y + 0.14, 0.14, 0.18);
    else if (mood === 'laugh') pen.form(dark, (c) => {
      c.moveTo(-w, y);
      c.quadraticCurveTo(0, y + 0.08, w, y);
      c.quadraticCurveTo(0, y + 0.56, -w, y);
    }, 0);
    else if (mood === 'puff') pen.line(dark, 0.09, [-0.1, y + 0.1], [0.1, y + 0.1]);
    else for (const side of [-1, 1]) pen.arc(dark, 0.08, side * w * 0.5, y, w * 0.5, 0.1, Math.PI - 0.1);
  };
  if (kind === 'frog') {
    for (const side of [-1, 1]) pen.ball(fur, side * 0.52, -0.62, 0.42);
    pen.ball(fur, 0, 0.06, 1.16, 0.86);
    pen.disc(fur, 0, -0.3, 0.8, 0.4);
    pen.disc(soft, 0, 0.5, 0.78, 0.36);
    for (const side of [-1, 1]) {
      if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(dark, 0.11, side * 0.52, -0.62, 0.2, mood === 'sleep' ? 0.2 : Math.PI + 0.2, mood === 'sleep' ? Math.PI - 0.2 : TAU - 0.2);
      else {
        pen.disc(lerpColor(near(look, 48, 0.76), look.pale, 0.3), side * 0.52, -0.64, 0.27);
        pen.disc(look.ink, side * 0.5, -0.62, 0.12, 0.2);
      }
      pen.disc(lerpColor(fur, pink, 0.6), side * 0.82, 0.16, 0.16, 0.12);
    }
    if (mood === 'open' || mood === 'laugh') mouth(0.2, 0.46);
    else pen.arc(dark, 0.09, 0, -0.32, 0.72, 0.3, Math.PI - 0.3);
    return;
  }
  if (kind === 'rabbit') for (const side of [-1, 1]) {
    pen.at(side * 0.4, -0.7, 1, (ear) => {
      ear.ball(fur, 0, -0.72, 0.27, 0.84);
      ear.disc(pink, 0, -0.66, 0.12, 0.6);
    }, side * 0.16);
  } else if (kind === 'mouse') for (const side of [-1, 1]) {
    pen.ball(fur, side * 0.86, -0.72, 0.62);
    pen.disc(pink, side * 0.86, -0.7, 0.4);
  } else if (kind === 'bear') for (const side of [-1, 1]) {
    pen.ball(fur, side * 0.72, -0.72, 0.38);
    pen.disc(soft, side * 0.72, -0.7, 0.2);
  } else if (kind === 'cat' || kind === 'fox' || kind === 'pig') for (const side of [-1, 1]) {
    const high = kind === 'pig' ? -1.12 : -1.42;
    pen.poly(fur, [[side * 0.98, -0.2], [side * 0.92, high], [side * 0.2, -0.8]]);
    pen.facet(kind === 'fox' ? dark : pink, [side * 0.86, -0.56], [side * 0.84, high * 0.84], [side * 0.46, -0.76]);
  } else if (kind === 'goat') for (const side of [-1, 1]) {
    pen.limb(near(look, 38, 0.5), [[side * 0.32, -0.8], [side * 0.5, -1.3], [side * 0.86, -1.5]], [0.17, 0.13, 0.04]);
    pen.limb(fur, [[side * 0.8, -0.4], [side * 1.4, -0.2]], [0.2, 0.08]);
  }
  if (kind === 'fox') {
    pen.blob(fur, [[0, -0.92], [0.82, -0.66], [1.08, 0], [0.56, 0.56], [0, 1.04], [-0.56, 0.56], [-1.08, 0], [-0.82, -0.66]]);
    for (const side of [-1, 1]) pen.blob(look.pale, [[side * 0.1, 0.3], [side * 0.6, 0.02], [side * 0.98, 0.1], [side * 0.54, 0.56], [side * 0.04, 0.98]], 0);
  } else if (kind === 'goat') pen.blob(fur, [[0, -0.95], [0.66, -0.7], [0.72, 0], [0.5, 0.66], [0, 0.96], [-0.5, 0.66], [-0.72, 0], [-0.66, -0.7]]);
  else pen.ball(fur, 0, 0, 1, 0.92);
  if (kind === 'dog') for (const side of [-1, 1]) pen.blob(deep(look, fur, 0.4), [[side * 0.6, -0.86], [side * 1.05, -0.6], [side * 1.3, 0.2], [side * 1.04, 0.6], [side * 0.82, 0.1]]);
  if (kind === 'bear' || kind === 'dog') pen.disc(soft, 0, 0.36, 0.46, 0.38);
  if (kind === 'goat') pen.disc(soft, 0, 0.56, 0.38, 0.32);
  if (kind === 'cat') for (const x of [-0.26, 0, 0.26]) pen.line(deep(look, fur, 0.45), 0.09, [x, -0.84], [x * 0.8, -0.54]);
  eyes(kind === 'pig' || kind === 'goat' ? 0.44 : 0.4, kind === 'goat' ? -0.24 : -0.1);
  if (kind === 'pig') {
    pen.ball(lerpColor(fur, pink, 0.5), 0, 0.26, 0.36, 0.26, 0, 0.06);
    for (const side of [-1, 1]) pen.disc(dark, side * 0.13, 0.26, 0.06, 0.1);
    mouth(0.6, 0.2);
    return;
  }
  const nose = kind === 'fox' ? 0.8 : kind === 'goat' ? 0.44 : 0.2;
  pen.form(kind === 'cat' || kind === 'mouse' || kind === 'rabbit' ? deep(look, pink, 0.2) : dark, (c) => c.ellipse(0, nose, 0.16, 0.11, 0, 0, TAU), 0);
  if (kind !== 'fox') mouth(nose + 0.16);
  if (kind === 'rabbit') pen.flat(look.pale, -0.11, nose + 0.26, 0.22, 0.2, 0.04);
  if ((kind === 'cat' || kind === 'mouse') && pen.pixel > 10) for (const side of [-1, 1]) for (const dy of [0.24, 0.44]) pen.line(dark, 0.045, [side * 0.6, dy], [side * 1.3, dy + (dy - 0.34) * 0.8]);
  if (kind === 'goat') pen.blob(soft, [[-0.2, 0.86], [0.2, 0.86], [0.06, 1.4]], 0.04);
}

/** Clothes for an animal that stands and works like a person */
const furred = (wear: Wear, fur: string): Wear => ({ ...wear, skin: fur, hat: 'none', shoe: fur });

/** A person, or an animal that works like one */
interface Folk {
  wear: Wear;
  beast: Beast | null;
}

const FURS: readonly (readonly [Beast, number, number])[] = [['bear', 26, 0.44], ['pig', 350, 0.74], ['cat', 34, 0.7], ['mouse', 230, 0.66], ['rabbit', 40, 0.88], ['fox', 20, 0.58], ['frog', 120, 0.58], ['dog', 30, 0.76], ['goat', 44, 0.86]];

function folkOf(look: Look, rand: Rand, behind: string, colors: readonly string[], animals: number): Folk {
  const wear = wearOf(look, rand, behind, colors);
  const [a, b, c] = rolls(rand, 3);
  const [beast, hue, level] = FURS[Math.floor(b * FURS.length)];
  if (a < animals) return { wear: furred(wear, near(look, hue, level)), beast };
  return { wear: { ...wear, child: c > 0.8, hat: pick(['none', 'straw', 'none', 'scarf', 'none', 'cap', 'none', 'straw', 'bow'] as const, b) }, beast: null };
}

const STANDS = { hip: [-0.01, -0.47], neck: [-0.01, -0.79], feet: [[-0.085, -0.035], [0.075, -0.035]] } as const;

/** Stands on y = 0, one unit tall; elbows point away from the face when a hand goes up */
function drawFolk(pen: Pen, { wear, beast }: Folk, pose: Partial<Pose> & Pick<Pose, 'hands'>, extra: Extras = {}) {
  const { hands, face = 0, mood = 'smile' } = pose;
  const high = pose.neck ? pose.neck[1] : STANDS.neck[1];
  drawPerson(pen, wear, { ...STANDS, arms: face ? undefined : [hands[0][1] < high ? -1 : 1, hands[1][1] < high ? 1 : -1], ...pose, face, mood }, {
    ...extra,
    mask: beast ? (h) => h.at(0, -0.1, 1.2, (b) => beastHead(b, beast, wear.skin, mood), 0, false, 0.11) : undefined,
  });
}

interface Tones {
  lawn: string;
  far: string;
  soil: string;
  crumb: string;
  stem: string;
  leaf: string;
  wood: string;
  steel: string;
  water: string;
  gold: string;
  line: string;
  cloths: readonly string[];
}

// ── Pluses with a radius of one. Fat arms, round tips, never on a white ground. ─────────

const FAT = 0.36;
const plus = (c: Ctx) => {
  const reach = 1 - FAT;
  c.moveTo(-FAT, -FAT);
  c.lineTo(-FAT, -reach);
  c.arc(0, -reach, FAT, Math.PI, TAU);
  c.lineTo(FAT, -FAT);
  c.lineTo(reach, -FAT);
  c.arc(reach, 0, FAT, -Math.PI / 2, Math.PI / 2);
  c.lineTo(FAT, FAT);
  c.lineTo(FAT, reach);
  c.arc(0, reach, FAT, 0, Math.PI);
  c.lineTo(-FAT, FAT);
  c.lineTo(-reach, FAT);
  c.arc(-reach, 0, FAT, Math.PI / 2, Math.PI * 1.5);
  c.closePath();
};

interface Bloom {
  color: string;
  mark: string;
  look: number;
}

const four = (pen: Pen, draw: (p: Pen) => void) => {
  for (let i = 0; i < 4; i++) pen.at(0, 0, 1, draw, (i * Math.PI) / 2);
};
const TIPS: readonly Dot[] = [[0, -0.62], [0.62, 0], [0, 0.62], [-0.62, 0]];

const LOOKS: readonly ((pen: Pen, bloom: Bloom) => void)[] = [
  // Bands across every arm
  (pen, { mark }) => four(pen, (p) => {
    for (const y of [-0.5, -0.8]) p.flat(mark, -0.5, y - 0.07, 1, 0.14);
  }),
  (pen, { mark }) => {
    for (const [x, y] of [[0, 0], ...TIPS]) pen.disc(mark, x, y, 0.17);
  },
  // Another plus inside
  (pen, { mark, color }) => {
    pen.at(0, 0, 0.72, (p) => p.form(mark, plus, 0));
    pen.at(0, 0, 0.42, (p) => p.form(color, plus, 0));
  },
  // Dipped tips
  (pen, { mark }) => four(pen, (p) => p.facet(mark, [-0.5, -1.1], [0.5, -1.1], [0.5, -0.6], [0.16, -0.72], [0, -0.58], [-0.16, -0.72], [-0.5, -0.6])),
  // Seeds
  (pen, { mark }) => {
    for (const [x, y] of [[-0.14, -0.76], [0.14, -0.6], [-0.14, -0.42], [0.14, -0.16], [-0.16, 0], [0.12, 0.2], [-0.14, 0.46], [0.14, 0.62], [-0.1, 0.8], [0.46, -0.12], [0.62, 0.14], [0.82, -0.08], [-0.44, 0.14], [-0.6, -0.14], [-0.8, 0.08]]) pen.disc(mark, x, y, 0.05, 0.085);
  },
  // Checks
  (pen, { mark }) => {
    for (let i = -4; i < 4; i++) for (let k = -4; k < 4; k++) if ((i + k) % 2) pen.flat(mark, i * 0.25, k * 0.25, 0.25, 0.25);
  },
  // Light and dark half
  (pen, { mark }) => pen.facet(mark, [0, -1.1], [1.1, -1.1], [1.1, 1.1], [0, 1.1]),
  // Veins like in a leaf
  (pen, { mark }) => four(pen, (p) => {
    p.line(mark, 0.07, [0, -0.2], [0, -0.86]);
    for (const y of [-0.42, -0.64]) for (const s of [-1, 1]) p.line(mark, 0.06, [0, y], [s * 0.22, y - 0.13]);
  }),
  // Stars
  (pen, { mark }) => {
    for (const [x, y] of [[0, 0], ...TIPS]) pen.at(x, y, 1, (p) => p.poly(mark, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.1 : 0.22, (i / 5 - 0.5) * Math.PI)), 0));
  },
  // Rings around the middle
  (pen, { mark, color }) => {
    for (const [r, tone] of [[0.9, mark], [0.72, color], [0.52, mark], [0.34, color], [0.17, mark]] as const) pen.disc(tone, 0, 0, r);
  },
  // Zigzag along the arms
  (pen, { mark }) => four(pen, (p) => p.line(mark, 0.1, [-0.16, -0.3], [0.16, -0.46], [-0.16, -0.62], [0.16, -0.78])),
  // It is glad
  (pen, { color }) => {
    const dark = distinct(color, [pen.look.ink, pen.look.pale], 90);
    for (const s of [-1, 1]) {
      pen.disc(dark, s * 0.2, -0.1, 0.07, 0.1);
      pen.disc(lerpColor(color, near(pen.look, 355, 0.5), 0.45), s * 0.36, 0.12, 0.1, 0.07);
    }
    pen.arc(dark, 0.07, 0, 0.06, 0.16, 0.15 * Math.PI, 0.85 * Math.PI);
  },
];

function drawPlus(pen: Pen, bloom: Bloom) {
  pen.form(bloom.color, plus, 0.07);
  if (pen.pixel > 7) pen.clip(plus, () => {
    LOOKS[bloom.look](pen, bloom);
    if (pen.pixel > 20) pen.facet(withAlpha(pen.look.ink, 0.12), [-1.1, 0.2], [-0.1, 0.2], [-0.1, 0.72], [1.1, 0.72], [1.1, 1.1], [-1.1, 1.1]);
  });
}

const leafAt = (pen: Pen, tones: Tones, x: number, y: number, side: number, size: number) => pen.at(x, y, size, (p) => {
  p.blob(tones.leaf, [[0, 0.03], [side * 0.3, -0.2], [side * 0.68, -0.22], [side * 0.42, 0.06]]);
  p.line(deep(pen.look, tones.leaf, 0.3), 0.03, [side * 0.1, -0.03], [side * 0.5, -0.16]);
});

/** A tall flower with one plus; its foot is y = 0 */
function drawFlower(pen: Pen, tones: Tones, bloom: Bloom, high: number, r: number, sway: number) {
  pen.limb(tones.stem, [[0, 0.04], [sway * 0.4, -high * 0.5], [sway, -high]], [0.04, 0.034, 0.034]);
  leafAt(pen, tones, sway * 0.2, -high * 0.24, -1, 0.42);
  leafAt(pen, tones, sway * 0.36, -high * 0.4, 1, 0.42);
  pen.at(sway, -high, r, (p) => drawPlus(p, bloom), sway * 0.9);
}

function drawBush(pen: Pen, tones: Tones, bloom: Bloom, r: number) {
  pen.form(tones.leaf, (c) => {
    c.moveTo(-0.5, 0.04);
    for (const [x, y, k] of [[-0.36, -0.2, 0.2], [-0.26, -0.5, 0.21], [0.02, -0.64, 0.23], [0.3, -0.46, 0.21], [0.37, -0.18, 0.2]]) c.arc(x, y, k, Math.PI * 0.8 + x * 1.4, Math.PI * 1.9 + x * 1.4);
    c.lineTo(0.52, 0.04);
    c.closePath();
  });
  const dark = deep(pen.look, tones.leaf, 0.24);
  for (const [x, y] of [[-0.12, -0.1], [0.12, -0.32], [-0.3, -0.36], [0.34, -0.1]]) pen.arc(dark, 0.03, x, y, 0.09, Math.PI * 1.1, Math.PI * 1.9);
  for (const [x, y] of [[-0.24, -0.2], [0.02, -0.52], [0.24, -0.22]]) pen.at(x, y, r * 0.52, (p) => drawPlus(p, bloom), x * 0.5);
}

/** A small tree with fruit that hangs */
function drawTree(pen: Pen, tones: Tones, bloom: Bloom, r: number) {
  pen.limb(tones.wood, [[0, 0.04], [0, -0.7]], [0.07, 0.05]);
  pen.blob(tones.leaf, [[-0.5, -0.74], [-0.46, -1.12], [-0.14, -1.42], [0.24, -1.38], [0.5, -1.04], [0.46, -0.7], [0, -0.6]]);
  for (const [x, y] of [[-0.24, -0.98], [0.04, -1.2], [0.27, -0.92], [0.0, -0.72]]) {
    pen.line(tones.stem, 0.026, [x, y - r * 0.5], [x, y - r * 0.75]);
    pen.at(x, y, r * 0.46, (p) => drawPlus(p, bloom));
  }
}

const sprout = (pen: Pen, tones: Tones, bloom: Bloom, size: number) => {
  pen.limb(tones.stem, [[0, 0.02], [0, -0.16 * size]], [0.022, 0.018]);
  for (const s of [-1, 1]) leafAt(pen, tones, 0, -0.05 * size, s, 0.2 * size);
  pen.at(0, -0.22 * size, 0.1 * size, (p) => drawPlus(p, bloom));
};

interface Scene {
  tones: Tones;
  crew: readonly Folk[];
  blooms: readonly Bloom[];
  full: boolean;
}

const holdBar = (pen: Pen, color: string, from: Dot, to: Dot, wide = 0.02) => pen.limb(color, [from, to], [wide, wide]);

const SCENES: readonly ((pen: Pen, scene: Scene) => void)[] = [
  // Who waters gets more
  (pen, { tones, crew, blooms }) => {
    pen.at(-0.28, 0, 1, (p) => {
      drawFolk(p, crew[0], { hands: [[-0.16, -0.42], [0.28, -0.56]], face: 1, mood: 'smile' });
      p.at(0.3, -0.5, 1, (q) => {
        q.arc(tones.steel, 0.03, 0.02, -0.04, 0.1, Math.PI, TAU);
        q.limb(tones.steel, [[0.1, 0.08], [0.32, -0.02]], [0.028, 0.02]);
        q.poly(tones.steel, [[0.28, -0.08], [0.38, -0.02], [0.32, 0.06]]);
        q.box(tones.cloths[0], -0.12, -0.06, 0.24, 0.22, 0.03);
      }, 0.35);
    });
    for (const [x, y] of [[0.36, -0.3], [0.44, -0.24], [0.38, -0.16], [0.5, -0.12], [0.44, -0.06]]) pen.limb(tones.water, [[x, y], [x + 0.02, y + 0.05]], [0.014, 0.02], 0);
    for (const [x, s] of [[0.32, 0.9], [0.5, 1.5], [0.72, 1.1]]) pen.at(x, 0.05, 1, (p) => sprout(p, tones, blooms[0], s));
  },
  // Two are grafted, and they are a star
  (pen, { tones, crew, blooms, full }) => {
    pen.limb(tones.stem, [[0.04, 0.04], [0.04, -0.62]], [0.036, 0.034]);
    leafAt(pen, tones, 0.04, -0.2, 1, 0.4);
    pen.at(0.04, -0.78, 0.34, (p) => {
      p.at(0, 0, 1, (q) => drawPlus(q, blooms[0]), Math.PI / 4);
      p.at(0, 0, 0.98, (q) => drawPlus(q, blooms[1]));
      p.ball(tones.gold, 0, 0, 0.24, 0.24, 0, 0.05);
    });
    pen.at(-0.52, 0, 1, (p) => drawFolk(p, crew[0], { hands: [[0.2, -0.56], [0.32, -0.7]], face: 1 }));
    if (full) pen.at(0.62, 0, 0.98, (p) => drawFolk(p, crew[1], { hands: [[-0.28, -0.62], [0.2, -0.5]], face: -1, mood: 'open' }));
    for (const y of [-0.42, -0.36]) pen.limb(tones.cloths[1 % tones.cloths.length], [[-0.02, y], [0.1, y - 0.02]], [0.018, 0.018]);
  },
  // A minus grew by mistake and is allowed to stay
  (pen, { tones, crew, blooms }) => {
    for (const x of [0.08, 0.28, 0.48, 0.68]) pen.poly(lerpColor(tones.wood, pen.look.pale, 0.35), [[x - 0.04, 0.06], [x - 0.04, -0.2], [x, -0.26], [x + 0.04, -0.2], [x + 0.04, 0.06]]);
    pen.limb(tones.stem, [[0.38, 0.02], [0.38, -0.5]], [0.034, 0.03]);
    pen.limb(lerpColor(tones.wood, pen.look.pale, 0.35), [[0.02, -0.1], [0.74, -0.1]], [0.022, 0.022]);
    pen.at(0.38, -0.58, 1, (p) => {
      p.box(blooms[0].color, -0.3, -0.12, 0.6, 0.24, 0.12);
      const dark = distinct(blooms[0].color, [pen.look.ink, pen.look.pale], 90);
      for (const s of [-1, 1]) p.disc(dark, s * 0.08, -0.025, 0.02, 0.03);
      p.arc(dark, 0.02, 0, 0.01, 0.045, 0.1, Math.PI - 0.1);
    });
    pen.at(-0.28, 0, 1, (p) => drawFolk(p, crew[0], { hands: [[-0.18, -0.4], [0.32, -0.72]], face: 1, mood: 'shut' }));
  },
  // So ripe that it falls, and is counted
  (pen, { tones, crew, blooms }) => {
    pen.at(0.42, -0.08, 0.2, (p) => drawPlus(p, blooms[0]), 0.4);
    pen.at(0.7, -0.05, 0.17, (p) => drawPlus(p, blooms[0]), -0.3);
    pen.at(0.52, -0.6, 0.2, (p) => drawPlus(p, blooms[0]), 0.2);
    for (const x of [0.44, 0.6]) pen.line(tones.line, 0.018, [x, -0.98], [x, -0.84]);
    pen.at(-0.24, 0, 1, (p) => {
      drawFolk(p, crew[0], { hands: [[-0.22, -0.5], [0.22, -0.52]], mood: 'puff' });
      // A counting frame
      p.box(tones.wood, -0.22, -0.66, 0.44, 0.3, 0.02);
      p.flat(tones.far, -0.18, -0.62, 0.36, 0.22);
      [-0.57, -0.51, -0.45].forEach((y, k) => {
        p.line(tones.line, 0.012, [-0.18, y], [0.18, y]);
        for (let i = 0; i < 4; i++) p.disc(tones.cloths[k % tones.cloths.length], -0.14 + i * 0.055 + (i > k ? 0.1 : 0), y, 0.025);
      });
      for (const s of [-1, 1]) p.ball(crew[0].wear.skin, s * 0.23, -0.5, 0.033);
    });
  },
  // Below, a mole adds it all up
  (pen, { tones, crew, blooms, full }) => {
    pen.ball(tones.crumb, 0.2, 0.06, 0.44, 0.14);
    const fur = near(pen.look, 250, 0.34);
    pen.at(0.2, -0.02, 1, (p) => {
      p.form(fur, (c) => {
        c.moveTo(-0.23, 0.04);
        c.bezierCurveTo(-0.26, -0.56, 0.26, -0.56, 0.23, 0.04);
        c.closePath();
      });
      p.blob(near(pen.look, 355, 0.68), [[0, -0.31], [0.07, -0.24], [0, -0.18], [-0.07, -0.24]]);
      for (const s of [-1, 1]) {
        p.arc(tones.line, 0.024, s * 0.095, -0.3, 0.055, 0, TAU);
        p.line(pen.look.pale, 0.02, [s * 0.075, -0.3], [s * 0.115, -0.3]);
        p.limb(near(pen.look, 355, 0.68), [[s * 0.2, -0.07], [s * 0.32, -0.12]], [0.05, 0.05]);
      }
    });
    // Two and one make three
    pen.at(0.68, -0.16, 1, (p) => {
      p.box(tones.wood, -0.2, -0.24, 0.4, 0.36, 0.02);
      p.flat(deep(pen.look, tones.far, 0.75), -0.165, -0.205, 0.33, 0.29);
      for (const [x, y] of [[-0.1, -0.13], [-0.03, -0.13], [0.1, -0.13], [-0.09, 0.02], [0, 0.02], [0.09, 0.02]]) p.disc(pen.look.pale, x, y, 0.024);
      p.line(pen.look.pale, 0.018, [-0.13, -0.055], [0.13, -0.055]);
    }, 0.1);
    if (full) pen.at(-0.44, 0, 0.98, (p) => drawFolk(p, crew[0], { hands: [[-0.2, -0.42], [0.2, -0.42]], face: 1, nod: 0.25, mood: 'open' }));
    pen.at(0.2, 0.12, 0.08, (p) => drawPlus(p, blooms[1]), 0.5);
  },
  // The rake
  (pen, { tones, crew, blooms }) => {
    pen.at(-0.2, 0, 1, (p) => {
      holdBar(p, tones.wood, [-0.06, -0.72], [0.62, -0.04]);
      p.limb(tones.steel, [[0.54, -0.1], [0.7, 0.04]], [0.022, 0.022]);
      for (let i = 0; i < 4; i++) p.line(tones.steel, 0.022, [0.55 + i * 0.05, -0.09 + i * 0.044], [0.52 + i * 0.05, -0.02 + i * 0.044]);
      drawFolk(p, crew[0], { hands: [[0.28, -0.39], [0.06, -0.6]], face: 1, neck: [0.04, -0.77] });
    });
    for (const [x, y, a] of [[0.62, -0.06, 0.3], [0.76, 0.02, 0.8], [0.86, -0.08, 0.1]]) pen.at(x, y, 0.1, (p) => drawPlus(p, blooms[1]), a);
  },
  // A barrow full
  (pen, { tones, crew, blooms }) => {
    for (const [x, y, k] of [[0.26, -0.5, 0], [0.48, -0.5, 1], [0.37, -0.64, 2], [0.6, -0.44, 0]]) pen.at(x, y, 0.17, (p) => drawPlus(p, blooms[k % blooms.length]), x * 2);
    for (const [from, to] of [[[-0.14, -0.44], [0.3, -0.2]]] as [Dot, Dot][]) holdBar(pen, tones.wood, from, to, 0.024);
    pen.poly(tones.cloths[0], [[0.08, -0.44], [0.76, -0.44], [0.62, -0.16], [0.24, -0.16]]);
    pen.limb(tones.wood, [[0.28, -0.16], [0.24, 0.02]], [0.024, 0.024]);
    pen.ball(tones.line, 0.62, -0.07, 0.12);
    pen.disc(tones.steel, 0.62, -0.07, 0.06);
    pen.at(-0.42, 0, 1, (p) => drawFolk(p, crew[0], { hands: [[0.26, -0.45], [0.28, -0.43]], face: 1, neck: [0.05, -0.77], hip: [-0.04, -0.47], feet: [[-0.2, -0.035], [0.09, -0.035]] }));
  },
  // This one leans, and must not become times
  (pen, { tones, crew, blooms, full }) => {
    pen.limb(tones.stem, [[0.1, 0.04], [0.16, -0.3], [0.1, -0.6]], [0.034, 0.03, 0.028]);
    leafAt(pen, tones, 0.14, -0.26, 1, 0.4);
    pen.at(0.1, -0.7, 0.32, (p) => drawPlus(p, blooms[0]), 0.5);
    pen.at(-0.5, 0, 1, (p) => drawFolk(p, crew[0], { hands: [[0.24, -0.62], [0.34, -0.8]], face: 1, mood: 'puff' }));
    if (full) pen.at(0.7, 0, 0.96, (p) => {
      drawFolk(p, crew[1], { hands: [[-0.26, -0.58], [0.16, -0.58]], mood: 'smile' });
      p.box(tones.gold, -0.32, -0.66, 0.54, 0.09, 0.015);
      p.box(tones.water, -0.12, -0.645, 0.14, 0.06, 0.02, 0.01);
      p.disc(pen.look.pale, -0.06, -0.615, 0.02);
      for (const x of [-0.26, 0.16]) p.ball(crew[1].wear.skin, x, -0.58, 0.032);
    });
  },
  // A goat has begun, and now it is less
  (pen, { tones, crew, blooms, full }) => {
    const coat = lerpColor(near(pen.look, 40, 0.9), pen.look.pale, 0.4);
    pen.limb(tones.stem, [[0.62, 0.04], [0.62, -0.5]], [0.034, 0.03]);
    pen.at(0.62, -0.6, 0.3, (p) => p.clip((c) => {
      c.rect(-0.5, -1.4, 2, 3);
      for (const y of [-0.24, 0.04, 0.3]) c.arc(-0.5, y, 0.17, Math.PI * 0.5, Math.PI * 1.5);
    }, () => drawPlus(p, blooms[0])));
    for (const x of [-0.3, -0.18, 0.06, 0.16]) pen.limb(x < -0.2 || x > 0.1 ? coat : deep(pen.look, coat, 0.2), [[x, -0.26], [x, 0]], [0.045, 0.032]);
    pen.blob(coat, [[-0.4, -0.42], [-0.2, -0.5], [0.14, -0.48], [0.26, -0.36], [0.18, -0.2], [-0.32, -0.2]]);
    pen.limb(coat, [[-0.38, -0.42], [-0.46, -0.52]], [0.035, 0.02]);
    pen.limb(coat, [[0.14, -0.4], [0.26, -0.6]], [0.1, 0.08]);
    pen.at(0.32, -0.7, 0.15, (p) => beastHead(p, 'goat', coat, 'shut'), 0.1, false, 0.12);
    if (full) pen.at(-0.66, 0, 0.94, (p) => drawFolk(p, crew[0], { hands: [[-0.24, -0.98], [0.24, -0.98]], mood: 'open' }));
  },
  // The harvest goes home on the head
  (pen, { tones, crew, blooms }) => {
    pen.at(0.02, 0, 1.02, (p) => {
      drawFolk(p, { ...crew[0], wear: { ...crew[0].wear, hat: 'none' } }, { hands: [[-0.26, -1.06], [0.24, -1.06]], feet: [[-0.14, -0.035], [0.14, -0.035]], mood: 'laugh' });
      for (const [x, y, k] of [[-0.18, -1.25, 0], [0.16, -1.25, 1], [0, -1.33, 2]]) p.at(x, y, 0.17, (q) => drawPlus(q, blooms[k % blooms.length]), x * 2);
      p.form(tones.wood, (c) => {
        c.moveTo(-0.36, -1.2);
        c.lineTo(0.36, -1.2);
        c.quadraticCurveTo(0.28, -1.02, 0.16, -1.02);
        c.lineTo(-0.16, -1.02);
        c.quadraticCurveTo(-0.28, -1.02, -0.36, -1.2);
      });
      for (const x of [-0.2, -0.07, 0.07, 0.2]) p.line(deep(pen.look, tones.wood, 0.4), 0.018, [x * 1.2, -1.18], [x * 0.8, -1.04]);
      for (const x of [-0.27, 0.25]) p.ball(crew[0].wear.skin, x, -1.07, 0.034);
    });
  },
  // The scarecrow is one, too, and the crow has understood
  (pen, { tones, crew, full }) => {
    const [cloth, patch] = [tones.cloths[0], tones.cloths[1 % tones.cloths.length]];
    pen.at(0.18, 0, 1, (p) => {
      p.limb(tones.wood, [[0, 0.05], [0, -0.9]], [0.03, 0.03]);
      p.limb(tones.wood, [[-0.5, -0.66], [0.5, -0.66]], [0.026, 0.026]);
      p.poly(cloth, [[-0.4, -0.74], [0.4, -0.74], [0.42, -0.56], [0.16, -0.56], [0.2, -0.22], [0.1, -0.26], [0, -0.2], [-0.1, -0.26], [-0.2, -0.22], [-0.16, -0.56], [-0.42, -0.56]]);
      p.box(patch, -0.02, -0.46, 0.14, 0.13, 0.01);
      for (const s of [-1, 1]) for (const d of [-0.05, 0, 0.05]) p.line(tones.gold, 0.022, [s * 0.42, -0.65], [s * 0.52, -0.65 + d]);
      p.ball(lerpColor(tones.gold, pen.look.pale, 0.5), 0, -0.88, 0.14);
      for (const s of [-1, 1]) p.disc(tones.line, s * 0.05, -0.89, 0.018, 0.024);
      p.arc(tones.line, 0.018, 0, -0.86, 0.06, 0.2, Math.PI - 0.2);
      p.ball(tones.gold, 0, -0.98, 0.24, 0.05);
      p.poly(tones.gold, [[-0.11, -0.98], [0.11, -0.98], [0.02, -1.16]]);
      // Crow with its wings out
      p.at(0.4, -0.74, 1, (q) => {
        q.blob(tones.line, [[-0.1, -0.02], [-0.05, -0.16], [0.04, -0.2], [0.08, -0.12], [0.04, 0]]);
        q.poly(tones.gold, [[0.07, -0.17], [0.17, -0.14], [0.07, -0.12]]);
        q.disc(pen.look.pale, 0.045, -0.155, 0.013);
      });
    });
    if (full) pen.at(-0.54, 0, 0.94, (p) => drawFolk(p, crew[0], { hands: [[-0.3, -0.72], [0.3, -0.72]], mood: 'smile' }));
  },
  // Enough for today
  (pen, { tones, crew, blooms }) => {
    pen.limb(tones.wood, [[-0.42, 0.04], [-0.3, -0.5]], [0.026, 0.026]);
    pen.limb(tones.wood, [[0.3, 0.04], [0.16, -0.24]], [0.026, 0.026]);
    pen.limb(tones.cloths[1 % tones.cloths.length], [[-0.38, -0.66], [-0.24, -0.26], [0.26, -0.22]], [0.03, 0.04, 0.03]);
    pen.at(-0.04, 0.08, 1, (p) => drawFolk(p, crew[0], { hip: [-0.12, -0.34], neck: [-0.24, -0.66], hands: [[0.02, -0.42], [0.04, -0.4]], feet: [[0.36, -0.06], [0.44, -0.05]], face: 1, mood: 'sleep', nod: -0.1 }));
    pen.at(0.72, -0.05, 0.16, (p) => drawPlus(p, blooms[0]), 0.25);
    pen.at(0.7, -0.34, 1, (p) => {
      for (const s of [-1, 1]) p.ball(tones.cloths[0], s * 0.07, -0.02, 0.07, 0.05, s * -0.6);
      p.limb(tones.line, [[0, -0.05], [0, 0.05]], [0.014, 0.012]);
    });
  },
];

const ACROSS = 2.56;
const DOWN = 1.86;

// scheme-mode: semantic — bg tints the lawn, foregrounds for the pluses and the gardeners
export const plusSignGardeners: PatternGenerator = {
  name: 'plus-sign-gardeners',
  displayName: 'Plus Sign Gardeners',
  description:
    'In this garden only fat round pluses grow, as flowers, bushes and fruit: who waters them gets more, two are grafted to a star, a minus is allowed to stay, and a mole below adds it all up.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const plusSize = getParam(options, paramDefs, 'plusSize');
    const planting = getParam(options, paramDefs, 'planting');
    const gardeners = getParam(options, paramDefs, 'gardeners');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33, 86);
    const [slideX, slideY, first, stride, hue, shift0] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const folkAt = forkPlaces(rand);
    const plantAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = single ? [0.4, 0.6, 0.8].map((level) => toned(look, look.brights[0], level)) : look.brights;
    const lawn = night ? near(look, 160, 0.22) : lerpColor(near(look, 140, 0.8), bg, 0.36);
    const tones: Tones = {
      lawn,
      far: lerpColor(lawn, pale, night ? 0.12 : 0.36),
      soil: near(look, 24, night ? 0.32 : 0.36),
      crumb: near(look, 26, night ? 0.44 : 0.48),
      stem: near(look, 130, night ? 0.5 : 0.36),
      leaf: near(look, 135, night ? 0.44 : 0.48),
      wood: near(look, 32, night ? 0.54 : 0.5),
      steel: lerpColor(ink, pale, 0.66),
      water: near(look, 210, night ? 0.7 : 0.56),
      gold: near(look, 46, 0.76),
      line: lerpColor(ink, colors[0], 0.06),
      cloths: colors.map((color, i) => toned(look, color, (night ? 0.66 : 0.54) + [0, 0.12, -0.08][i % 3])),
    };
    const reddish = (color: string) => {
      const [r, g, b] = hexToRgb(color);
      return r > g * 1.45 && r > b * 1.35;
    };
    const bloomOf = (serial: number, roll: number): Bloom => {
      const pool = tones.cloths;
      const start = serial + Math.floor(hue * pool.length);
      // Clear of the leaves as well as of the lawn
      const clear = [...pool, tones.gold].filter((tone) => contrastRatio(tone, tones.leaf) > 1.2 && contrastRatio(tone, lawn) > 1.25);
      const color = clear.length > 0 ? clear[wrap(start, clear.length)] : night ? pale : ink;
      // Red and white never meet here
      const others = [roll < 0.5 ? pale : pool[wrap(start + 1, pool.length)], tones.gold, ...pool, ink];
      return { color, mark: distinct(color, others.filter((tone) => !(reddish(color) && contrastRatio(tone, pale) < 1.3) && !(reddish(tone) && contrastRatio(color, pale) < 1.3)).concat(ink), 80), look: wrap(serial * 5 + Math.floor(first * LOOKS.length), LOOKS.length) };
    };
    pen.flat(lawn, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const offY = (slideY - 0.5) * DOWN;
    const offX = (slideX - 0.5) * ACROSS;
    const step = pick([1, 5, 7, 11], stride);
    const [r0, r1] = [Math.floor((-halfY - offY - 0.6) / DOWN), Math.ceil((halfY - offY + 1.6) / DOWN)];
    const r = 0.34 * plusSize;
    for (let row = r0; row <= r1; row++) {
      const y = offY + row * DOWN + 0.4;
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      // The bed: a long ridge of soil with crumbs
      pen.flat(tones.far, -halfX - 0.2, y + 0.3, halfX * 2 + 0.4, 0.1);
      const hill = (up: number) => (c: Ctx) => {
        c.moveTo(-halfX - 0.2, y + 0.3);
        for (let x = Math.floor((-halfX - offX) / 0.64) - 1; x * 0.64 + offX < halfX + 0.7; x++) c.quadraticCurveTo((x + 0.5) * 0.64 + offX, y - 0.2 - up, (x + 1) * 0.64 + offX, y - 0.08 - up);
        c.lineTo(halfX + 0.9, y + 0.3);
        c.closePath();
      };
      pen.form(tones.soil, hill(0));
      const [from, to] = [Math.floor((-halfX - shift) / ACROSS) - 1, Math.ceil((halfX - shift) / ACROSS) + 1];
      for (let col = from; col <= to; col++) {
        const x = shift + col * ACROSS;
        if (x < -halfX - 1.9 || x > halfX + 1.6) continue;
        const [flip, more, some] = rolls(placeAt(row, col), 3);
        for (let i = 0; i < 7; i++) {
          const [a, b] = rolls(plantAt(row, col, 20 + i), 2);
          pen.disc(tones.crumb, x + (i / 7 - 0.5 + a * 0.1) * ACROSS, y + 0.02 + b * 0.22, 0.04 + a * 0.02, 0.022);
        }
        // Two plants stand between one gardener and the next, small ones behind them
        for (const [k, dx, size] of [[0, 0.98, 1], [1, 1.58, 1], [2, 0.42, 0.8], [3, -0.44, 0.8]] as const) {
          const [kind, high, sway, skip, mark] = rolls(plantAt(row, col, k), 5);
          const bloom = bloomOf(col * 2 + row * 3 + k, mark);
          if (skip > planting && k !== 0) {
            pen.at(x + dx, y - 0.06, 1, (p) => sprout(p, tones, bloom, 1.1));
            continue;
          }
          const form = k > 1 ? 0 : wrap(col * 2 + k + row + Math.floor(shift0 * 6), 6);
          if (k > 1) {
            // These look over the heads from the back of the bed
            if (kind < 0.55) pen.at(x + dx, y - 0.1, size, (p) => drawFlower(p, tones, bloom, 1.1 + high * 0.3, r * 0.9, (sway - 0.5) * 0.2));
          } else pen.at(x + dx, y, size, (p) => {
            if (form === 2) drawBush(p, tones, bloom, r);
            else if (form === 5) drawTree(p, tones, bloom, r);
            else drawFlower(p, tones, bloom, 0.66 + high * 0.5, r, (sway - 0.5) * 0.24);
          });
        }
        const serial = wrap(col * step + row * 5 + Math.floor(first * SCENES.length), SCENES.length);
        const crew = [0, 1].map((i) => folkOf(look, folkAt(row, col, i), lawn, tones.cloths, i ? 0.6 : 0.4));
        const blooms = [0, 1, 2].map((i) => bloomOf(col * 2 + row * 3 + 4 + i, some));
        pen.at(x - 0.02, y + 0.12, 1.06, (p) => SCENES[serial](p, { tones, crew, blooms, full: more < gardeners }), 0, flip < 0.5);
      }
      // Tufts of grass at the edge of the bed
      for (let i = Math.floor((-halfX - offX) / 0.5) - 1; i * 0.5 + offX < halfX + 0.3; i++) {
        const x = i * 0.5 + offX + wrap(i * 3, 5) * 0.05;
        for (const s of [-1, 0, 1]) pen.limb(tones.leaf, [[x, y + 0.4], [x + s * 0.06, y + 0.24]], [0.02, 0.006], 0);
      }
    }
    ctx.restore();
  },
};
