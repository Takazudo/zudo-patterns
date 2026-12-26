import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ribbonWidth', label: 'Ribbon Width', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'parcels', label: 'Parcels', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'helpers', label: 'Helpers', min: 0.35, max: 1, step: 0.05, defaultValue: 0.9 },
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

interface Tones {
  line: string;
  white: string;
  wood: string;
  gold: string;
  steel: string;
  card: string;
  cloths: readonly string[];
}

// ── Ribbons. The band is as wide as one fixed slanted line, so it shows its dark side whenever it turns back. ─────────

interface Band {
  /** Where the lower edge runs. What comes later lies on top; the third number tells how far a spot is in front of the parcels */
  spots: readonly (readonly [x: number, y: number, z: number])[];
  color: string;
  mark: string;
  wide: number;
  /** 0 plain, 1 a stripe in the middle, 2 dots, 3 two edges, 4 cross stripes */
  look: number;
}

function drawBand(pen: Pen, { spots, color, mark, wide, look: kind }: Band, shown: (z: number) => boolean, slits = false) {
  const { ctx, look, pixel } = pen;
  const slant: Dot = [wide * 0.36, -wide * 0.94];
  const dark = deep(look, color, 0.36);
  const rim = deep(look, color, 0.74);
  const step = pixel > 90 ? 1 : 2;
  const pieces: number[] = [];
  for (let i = 0; i + step < spots.length; i += step) {
    if (shown((spots[i][2] + spots[i + step][2]) / 2)) pieces.push(i);
  }
  const at = (i: number, part: number): Dot => {
    const [x, y] = spots[Math.max(0, Math.min(spots.length - 1, i))];
    return [x + slant[0] * part, y + slant[1] * part];
  };
  const quad = (fill: string, i: number, j: number, from: number, to: number) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(...at(i, from));
    ctx.lineTo(...at(j, from));
    ctx.lineTo(...at(j, to));
    ctx.lineTo(...at(i, to));
    ctx.fill();
  };
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  for (const i of pieces) {
    const j = i + step;
    const [a, b] = [spots[i], spots[j]];
    const front = (b[0] - a[0]) * slant[1] - (b[1] - a[1]) * slant[0] < 0;
    quad(front ? color : dark, i, j, 0, 1);
    ctx.strokeStyle = front ? color : dark;
    ctx.lineWidth = 1.2 / pixel;
    ctx.beginPath();
    ctx.moveTo(...at(i, 0.1));
    ctx.lineTo(...at(i, 0.9));
    ctx.stroke();
    const printed = front && wide * pixel >= 9;
    if (printed && kind === 1) quad(mark, i, j, 0.36, 0.64);
    if (printed && kind === 3) {
      quad(mark, i, j, 0.1, 0.22);
      quad(mark, i, j, 0.78, 0.9);
    }
    if (printed && kind === 4 && Math.floor(i / 3) % 2 === 0) quad(mark, i, j, 0, 1);
    if (printed && kind === 2 && Math.floor(i / step) % 3 === 1) {
      ctx.fillStyle = mark;
      const [x, y] = at(i, 0.5);
      ctx.beginPath();
      ctx.arc(x, y, wide * 0.17, 0, TAU);
      ctx.fill();
    }
    // Both edges, a little longer than the piece
    ctx.strokeStyle = rim;
    ctx.lineWidth = Math.max(0.026, 2 / pixel);
    ctx.beginPath();
    for (const part of [0, 1]) {
      ctx.moveTo(...at(i - step, part));
      ctx.lineTo(...at(i, part));
      ctx.lineTo(...at(j, part));
    }
    ctx.stroke();
  }
  // The band vanishes through a slit in the paper
  if (slits) pieces.forEach((i, k) => {
    for (const [end, gone] of [[i, pieces[k - 1] !== i - step], [i + step, pieces[k + 1] !== i + step]] as const) if (gone) {
      ctx.lineCap = 'round';
      ctx.strokeStyle = deep(look, color, 0.86);
      ctx.lineWidth = Math.max(0.034, 2.4 / pixel);
      ctx.beginPath();
      ctx.moveTo(...at(end, -0.08));
      ctx.lineTo(...at(end, 1.08));
      ctx.stroke();
    }
  });
}

/** A bow around (0, 0) that reaches from -1 to 1, with two open loops, a knot and two cut ends */
function drawBow(pen: Pen, color: string, mark: string, kind: number, ends = 1) {
  const { look } = pen;
  const dark = deep(look, color, 0.42);
  for (const s of [-1, 1]) if (ends > 0) {
    const trace = (c: Ctx) => {
      c.moveTo(s * 0.02, 0);
      c.bezierCurveTo(s * 0.2, 0.2, s * 0.2, 0.44 * ends, s * 0.42, 0.72 * ends);
      c.lineTo(s * 0.52, 0.5 * ends);
      c.lineTo(s * 0.72, 0.5 * ends);
      c.bezierCurveTo(s * 0.5, 0.3 * ends, s * 0.4, 0.1, s * 0.14, -0.04);
      c.closePath();
    };
    pen.form(deep(look, color, 0.14), trace);
    if (kind) pen.curve(mark, 0.05, [[s * 0.12, 0.08], [s * 0.3, 0.3 * ends], [s * 0.5, 0.53 * ends]]);
  }
  for (const s of [-1, 1]) {
    // The inside of the loop, then the band around it
    pen.form(dark, (c) => {
      c.moveTo(0, 0.02);
      c.bezierCurveTo(s * 0.36, -0.5, s * 1.02, -0.72, s * 1.0, -0.16);
      c.bezierCurveTo(s * 1.0, 0.36, s * 0.4, 0.3, 0, 0.02);
    });
    const band = (c: Ctx) => {
      c.moveTo(0, -0.06);
      c.bezierCurveTo(s * 0.36, -0.66, s * 1.06, -0.8, s * 1.02, -0.14);
      c.bezierCurveTo(s * 1.0, 0.34, s * 0.4, 0.34, 0, 0.1);
      c.bezierCurveTo(s * 0.36, 0.08, s * 0.78, 0.02, s * 0.8, -0.16);
      c.bezierCurveTo(s * 0.8, -0.4, s * 0.4, -0.3, 0, -0.06);
    };
    pen.form(color, band);
    if (kind) pen.clip(band, () => {
      if (kind === 2) for (const [x, y] of [[0.22, -0.26], [0.44, -0.44], [0.7, -0.5], [0.9, -0.34], [0.93, -0.08], [0.74, 0.12], [0.48, 0.16], [0.24, 0.12]]) pen.disc(mark, s * x, y, 0.055);
      else if (kind === 4) for (let i = 0; i < 7; i++) pen.facet(mark, [s * (0.12 + i * 0.15), -0.8], [s * (0.19 + i * 0.15), -0.8], [s * (0.14 + i * 0.15), 0.4], [s * (0.07 + i * 0.15), 0.4]);
      else pen.stroke(mark, 0.06, (c) => {
        c.moveTo(0, -0.12);
        c.bezierCurveTo(s * 0.4, -0.56, s * 0.92, -0.66, s * 0.91, -0.15);
        c.bezierCurveTo(s * 0.9, 0.2, s * 0.4, 0.22, 0, 0.08);
      });
    });
  }
  pen.blob(color, [[-0.13, -0.16], [0, -0.19], [0.13, -0.16], [0.15, 0.02], [0.12, 0.17], [0, 0.2], [-0.12, 0.17], [-0.15, 0.02]]);
  for (const x of [-0.05, 0.05]) pen.line(dark, 0.025, [x, -0.1], [x * 1.2, 0.1]);
}

// ── Paper and parcels ─────────

interface Paper {
  kind: number;
  color: string;
  mark: string;
}
interface Tie {
  color: string;
  mark: string;
  kind: number;
}

/** Twelve printed papers; `step` is the size of the print */
function print(pen: Pen, { kind, mark }: Paper, [x0, y0, x1, y1]: readonly [number, number, number, number], step = 0.13) {
  if (step * pen.pixel < 9) step = 9 / pen.pixel;
  const cols = Math.ceil((x1 - x0) / step) + 1;
  const rows = Math.ceil((y1 - y0) / step) + 1;
  const each = (draw: (x: number, y: number, i: number, j: number) => void) => {
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) draw(x0 + (i + (j % 2) * 0.5) * step, y0 + (j + 0.5) * step, i, j);
  };
  if (kind === 0) for (let i = 0; i < cols; i++) pen.flat(mark, x0 + i * step, y0, step * 0.45, y1 - y0);
  if (kind === 1) each((x, y) => pen.disc(mark, x, y, step * 0.25));
  if (kind === 2) each((_, y, i, j) => (i + j) % 2 === 0 && pen.flat(mark, x0 + i * step, y - step / 2, step, step));
  if (kind === 3) each((x, y) => pen.facet(mark, ...Array.from({ length: 10 }, (_, k): Dot => polar(step * (k % 2 ? 0.17 : 0.4), (k / 10) * TAU - Math.PI / 2, x, y))));
  if (kind === 4) for (let j = 0; j < rows; j++) pen.line(mark, step * 0.24, ...Array.from({ length: cols * 2 + 1 }, (_, i): Dot => [x0 + (i * step) / 2, y0 + (j + (i % 2 ? 0.2 : 0.7)) * step]));
  if (kind === 5) for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) pen.arc(mark, step * 0.13, x0 + (i + (j % 2) * 0.5) * step, y0 + j * step, step * 0.42, 0, Math.PI);
  if (kind === 6) each((x, y) => pen.form(mark, (c) => {
    c.moveTo(x, y + step * 0.34);
    c.bezierCurveTo(x - step * 0.7, y - step * 0.1, x - step * 0.24, y - step * 0.5, x, y - step * 0.12);
    c.bezierCurveTo(x + step * 0.24, y - step * 0.5, x + step * 0.7, y - step * 0.1, x, y + step * 0.34);
  }, 0));
  if (kind === 7) each((x, y) => pen.facet(mark, [x, y - step * 0.36], [x + step * 0.36, y + step * 0.26], [x - step * 0.36, y + step * 0.26]));
  if (kind === 8) each((x, y, i) => {
    pen.disc(mark, x - step * 0.12, y, step * 0.13, step * 0.3, 0.6);
    pen.disc(mark, x + step * 0.16, y - (i % 2) * 0.01, step * 0.13, step * 0.3, -0.6);
  });
  if (kind === 9) {
    for (let i = 0; i < cols; i++) pen.line(mark, step * 0.12, [x0 + i * step, y0], [x0 + i * step, y1]);
    for (let j = 0; j < rows; j++) pen.line(mark, step * 0.12, [x0, y0 + j * step], [x1, y0 + j * step]);
  }
  if (kind === 10) for (let i = -rows; i < cols; i++) pen.facet(mark, [x0 + i * step * 1.2, y1], [x0 + (i + 0.5) * step * 1.2, y1], [x0 + (i + 0.5) * step * 1.2 + (y1 - y0), y0], [x0 + i * step * 1.2 + (y1 - y0), y0]);
  if (kind === 11) each((x, y) => {
    for (let k = 0; k < 5; k++) pen.disc(mark, ...polar(step * 0.22, (k / 5) * TAU, x, y), step * 0.14);
  });
}

const DEEP = 0.13;
/** A box in its paper; (0, 0) is the middle of its lower edge */
function drawBox(pen: Pen, paper: Paper, w: number, h: number, knot?: Tie, bow = 0.2, tilt = 0) {
  const { look } = pen;
  pen.at(0, 0, 1, (p) => {
    const [l, r] = [-w / 2, w / 2];
    const front = (c: Ctx) => c.rect(l, -h, w, h);
    p.form(paper.color, front);
    p.clip(front, () => print(p, paper, [l, -h, r, 0]));
    const side: Dot[] = [[r, 0], [r + DEEP, -DEEP * 0.7], [r + DEEP, -h - DEEP * 0.7], [r, -h]];
    const top: Dot[] = [[l, -h], [r, -h], [r + DEEP, -h - DEEP * 0.7], [l + DEEP, -h - DEEP * 0.7]];
    p.poly(deep(look, paper.color, 0.34), side);
    p.poly(light(look, paper.color, 0.3), top);
    if (!knot) return;
    const band = Math.min(0.09, w * 0.2);
    const dark = deep(look, knot.color, 0.34);
    p.form(knot.color, (c) => c.rect(-band / 2, -h, band, h), 0.012);
    p.form(knot.color, (c) => c.rect(l, -h * 0.55 - band / 2, w, band), 0.012);
    p.poly(knot.color, [[-band / 2, -h], [band / 2, -h], [band / 2 + DEEP, -h - DEEP * 0.7], [-band / 2 + DEEP, -h - DEEP * 0.7]], 0.012);
    p.poly(dark, [[r, -h * 0.55 - band / 2], [r + DEEP, -h * 0.55 - band / 2 - DEEP * 0.7], [r + DEEP, -h * 0.55 + band / 2 - DEEP * 0.7], [r, -h * 0.55 + band / 2]], 0.012);
    if (bow > 0) p.at(DEEP / 2, -h - DEEP * 0.45, bow, (b) => drawBow(b, knot.color, knot.mark, knot.kind, 0.7), 0, false, 0.07);
  }, tilt);
}

/** A round box for a hat */
function drawDrum(pen: Pen, paper: Paper, w: number, h: number, knot: Tie, bow = 0.2) {
  const { look } = pen;
  const trace = (c: Ctx) => {
    c.moveTo(-w / 2, -h);
    c.lineTo(-w / 2, -0.03);
    c.quadraticCurveTo(0, 0.07, w / 2, -0.03);
    c.lineTo(w / 2, -h);
    c.closePath();
  };
  pen.form(paper.color, trace);
  pen.clip(trace, () => {
    print(pen, paper, [-w / 2, -h, w / 2, 0.05]);
    pen.flat(withAlpha(look.ink, 0.16), w * 0.28, -h, w, h + 0.1);
  });
  const lid = light(look, paper.color, 0.3);
  pen.form(deep(look, lid, 0.12), (c) => {
    c.moveTo(-w / 2 - 0.02, -h - 0.02);
    c.lineTo(-w / 2 - 0.02, -h + 0.07);
    c.quadraticCurveTo(0, -h + 0.17, w / 2 + 0.02, -h + 0.07);
    c.lineTo(w / 2 + 0.02, -h - 0.02);
    c.closePath();
  });
  pen.ball(lid, 0, -h - 0.02, w / 2 + 0.02, w * 0.15);
  if (bow > 0) pen.at(0, -h - 0.04, bow, (b) => drawBow(b, knot.color, knot.mark, knot.kind, 0.6), 0, false, 0.07);
}

// ── What happened at the tables. Everything stands on y = 0; people are one unit tall here. ─────────

interface Mess {
  tones: Tones;
  papers: readonly Paper[];
  ties: readonly Tie[];
  wears: readonly Wear[];
  /** All helpers are here */
  full: boolean;
}

const STAND: Pose = { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.2, -0.56], [0.2, -0.56]], feet: [[-0.08, 0], [0.08, 0]], face: 0 };

function wound(pen: Pen, knot: Tie, x: number, top: number, bottom: number, half: (y: number) => number) {
  const { look } = pen;
  const count = 6;
  for (let i = 0; i < count; i++) {
    const y = mix(top, bottom, i / (count - 1));
    const w = half(y);
    pen.form(i % 2 ? deep(look, knot.color, 0.2) : knot.color, (c) => {
      c.moveTo(x - w, y - 0.05);
      c.quadraticCurveTo(x, y + 0.03, x + w, y - 0.015);
      c.lineTo(x + w, y + 0.055);
      c.quadraticCurveTo(x, y + 0.1, x - w, y + 0.02);
      c.closePath();
    }, 0.014);
    if (knot.kind) pen.curve(knot.mark, 0.018, [[x - w * 0.9, y - 0.012], [x, y + 0.062], [x + w * 0.9, y + 0.022]]);
  }
}

function scissors(pen: Pen, handle: string, steel: string) {
  pen.poly(steel, [[-0.04, 0.02], [0.05, 0.02], [0.16, -0.56], [0.1, -0.52]]);
  pen.poly(light(pen.look, steel, 0.3), [[0.04, 0.02], [-0.05, 0.02], [-0.16, -0.56], [-0.1, -0.52]]);
  for (const s of [-1, 1]) pen.stroke(handle, 0.055, (c) => c.ellipse(s * 0.11, 0.17, 0.09, 0.13, s * -0.4, 0, TAU));
  pen.disc(pen.look.ink, 0, -0.02, 0.022);
}

const MESSES: readonly ((pen: Pen, mess: Mess) => void)[] = [
  // A helper is part of the parcel
  (pen, { papers: [one, two], ties: [knot, other], wears: [wear] }) => {
    pen.at(-0.42, 0, 1, (p) => drawBox(p, two, 0.3, 0.26, other, 0.13));
    for (const s of [-1, 1]) {
      pen.limb(wear.low, [[s * 0.12 + 0.06, -0.1], [s * 0.14 + 0.06, -0.05]], [0.05, 0.05]);
      pen.box(wear.shoe, s * 0.14 + 0.06 - (s < 0 ? 0.11 : 0.04), -0.045, 0.15, 0.06, 0.03);
    }
    pen.at(0.02, -0.12, 1, (p) => {
      p.limb(wear.skin, [[0.06, -0.6], [0.06, -0.72]], [0.04, 0.04]);
      drawBox(p, one, 0.5, 0.5, knot, 0);
      p.at(0.07, -0.75, 0.13, (h) => {
        drawHead(h, wear, 0, 'open');
        h.at(0, -1.1, 0.95, (b) => drawBow(b, knot.color, knot.mark, knot.kind, 0), 0.1, false, 0.1);
      }, 0.12, false, 0.12);
      for (const s of [-1, 1]) {
        const x = s < 0 ? -0.24 : 0.37;
        p.limb(wear.skin, [[x, -0.36], [x + s * 0.12, -0.42], [x + s * 0.14, -0.58]], [0.036, 0.032, 0.026]);
        p.limb(wear.top, [[x, -0.36], [x + s * 0.09, -0.41]], [0.05, 0.045]);
        p.ball(wear.skin, x + s * 0.14, -0.6, 0.034);
      }
    });
  },
  // The cat is wrapped and calm
  (pen, { tones, papers: [paper, second], ties: [knot, other], wears: [wear], full }) => {
    const fur = distinct(paper.color, [lerpColor(tones.line, tones.white, 0.16), tones.gold, tones.white], 90);
    if (full) pen.at(-0.42, 0, 0.98, (p) => drawPerson(p, wear, { ...STAND, face: 1, hands: [[0.12, -0.5], [0.16, -0.62]], neck: [0.05, -0.76], mood: 'puff', nod: 0.2 }, { held: [null, (q) => q.stroke(tones.gold, 0.035, (c) => c.arc(0.04, -0.03, 0.055, 0, TAU))] }));
    else pen.at(-0.42, 0, 1, (p) => drawDrum(p, second, 0.36, 0.3, other, 0.16));
    pen.at(0.16, 0, 1, (p) => {
      p.limb(fur, [[-0.26, -0.08], [-0.42, -0.1], [-0.46, -0.28]], [0.04, 0.04, 0.03]);
      const body = (c: Ctx) => traceSmooth(c, [[-0.3, 0], [-0.33, -0.2], [-0.14, -0.42], [0.1, -0.56], [0.24, -0.5], [0.3, -0.2], [0.28, 0]]);
      p.form(paper.color, body);
      p.clip(body, () => {
        print(p, paper, [-0.4, -0.6, 0.4, 0.05]);
        p.facet(withAlpha(pen.look.ink, 0.14), [0.16, -0.6], [0.4, -0.6], [0.4, 0.1], [0.2, 0.1]);
        p.line(knot.color, 0.075, [-0.4, -0.2], [0.4, -0.14]);
        p.line(knot.color, 0.075, [-0.06, -0.6], [0.0, 0.1]);
      });
      p.at(-0.03, -0.18, 0.17, (b) => drawBow(b, knot.color, knot.mark, knot.kind, 0.8), 0, false, 0.08);
      p.at(0.15, -0.66, 0.2, (h) => beastHead(h, 'cat', fur, 'shut'), 0, false, 0.09);
    });
  },
  // One bow is as large as a car
  (pen, { tones, papers: [paper], ties: [knot], wears: [wear], full }) => {
    pen.at(0, 0, 1, (p) => drawBox(p, paper, 0.34, 0.24, undefined));
    if (full) pen.at(-0.42, 0, 0.94, (p) => drawPerson(p, wear, { ...STAND, face: 1, hands: [[0.16, -1.0], [0.24, -0.98]], neck: [0.03, -0.77], feet: [[-0.14, 0], [0.12, 0]], mood: 'puff' }));
    pen.at(0.08, -0.46, 0.78, (b) => drawBow(b, knot.color, knot.mark, knot.kind || 1, 0.62), 0.05, false, 0.024);
    pen.box(tones.white, 0.42, -0.2, 0.17, 0.11, 0.02);
    pen.line(tones.line, 0.012, [0.42, -0.145], [0.3, -0.24]);
  },
  // Somebody has packed the scissors
  (pen, { papers: [paper, second], ties: [knot, other], wears: [wear], full }) => {
    pen.at(0.3, -0.02, 1.0, (p) => {
      p.at(0, -0.44, 1, (q) => {
        const trace = (c: Ctx) => {
          traceSmooth(c, [[0, 0.02], [0.22, 0.1], [0.26, 0.32], [0.1, 0.42], [0, 0.3], [-0.1, 0.42], [-0.26, 0.32], [-0.22, 0.1]]);
          c.moveTo(-0.07, 0.06);
          c.lineTo(-0.27, -0.5);
          c.lineTo(-0.12, -0.56);
          c.lineTo(0, -0.18);
          c.lineTo(0.12, -0.56);
          c.lineTo(0.27, -0.5);
          c.lineTo(0.07, 0.06);
          c.closePath();
        };
        q.form(paper.color, trace);
        q.clip(trace, () => print(q, paper, [-0.3, -0.58, 0.3, 0.45]));
        q.at(0, 0.03, 0.17, (b) => drawBow(b, knot.color, knot.mark, knot.kind, 0.7), 0, false, 0.08);
      }, 0.12);
    });
    if (full) pen.at(-0.26, 0, 0.98, (p) => drawPerson(p, wear, { ...STAND, face: 1, hands: [[0.2, -0.5], [0.09, -0.8]], arms: [1, 1], nod: 0.15, mood: 'open' }));
    else pen.at(-0.3, 0, 1, (p) => drawBox(p, second, 0.36, 0.4, other, 0.16));
  },
  // Wound up from top to toe
  (pen, { papers: [paper, second], ties: [knot, other], wears: [wear] }) => {
    pen.at(0.42, 0, 1, (p) => drawBox(p, paper, 0.32, 0.36, other, 0.16));
    pen.at(0.44, -0.42, 1, (p) => drawBox(p, second, 0.22, 0.18, undefined, 0, -0.1));
    pen.at(-0.2, -0.03, 1, (p) => {
      drawPerson(p, wear, { ...STAND, hands: [[-0.1, -0.5], [0.1, -0.5]], feet: [[-0.04, 0], [0.05, 0]], mood: 'open' });
      wound(p, knot, 0, -0.66, -0.14, (y) => (y < -0.5 ? 0.145 : 0.125));
      p.at(0.02, -0.72, 0.18, (b) => drawBow(b, knot.color, knot.mark, knot.kind, 0.9), 0, false, 0.08);
    }, -0.1);
  },
  // She carries five and sees none of them
  (pen, { papers, ties, wears: [wear], full }) => {
    if (full) pen.at(-0.24, 0, 1, (p) => drawPerson(p, wear, { ...STAND, face: 1, neck: [-0.05, -0.76], hands: [[0.16, -0.42], [0.2, -0.4]], feet: [[-0.2, 0], [0.16, 0]], mood: 'puff' }));
    pen.at(0.12, -0.38, 1, (p) => {
      drawBox(p, papers[0], 0.42, 0.18, ties[0], 0);
      p.at(0.02, -0.19, 1, (q) => drawBox(q, papers[1], 0.32, 0.22, ties[1], 0), -0.04);
      p.at(-0.0, -0.42, 1, (q) => drawDrum(q, papers[2], 0.3, 0.16, ties[0], 0), 0.05);
      p.at(0.03, -0.6, 1, (q) => drawBox(q, papers[3], 0.2, 0.15, ties[1], 0.13), 0.08);
    });
    if (full) pen.at(-0.24, 0, 1, (p) => p.ball(wear.skin, 0.19, -0.4, 0.035));
    else pen.at(0.12, 0, 1, (p) => drawBox(p, papers[4], 0.5, 0.38, undefined));
  },
  // Nobody can find the child, except the child
  (pen, { papers: [paper, second], ties: [knot, other], wears: [, child, big], full }) => {
    pen.at(0.18, 0, 1, (p) => {
      p.poly(deep(pen.look, paper.color, 0.55), [[-0.26, -0.36], [0.26, -0.36], [0.36, -0.46], [-0.16, -0.46]]);
      p.at(0.04, -0.1, 0.9, (q) => drawPerson(q, { ...child, child: true, style: child.style === 6 ? 4 : child.style }, { ...STAND, hip: [0, -0.2], neck: [0, -0.5], hands: [[-0.26, -0.78], [0.26, -0.8]], arms: [-1, 1], mood: 'laugh' }, {
        head: (h) => h.poly(knot.color, [[-0.9, -0.5], [0.9, -0.5], [0.06, -1.9]]),
      }));
      drawBox(p, paper, 0.52, 0.36);
      p.flat(paper.color, -0.255, -0.36, 0.51, 0.1);
      p.clip((c) => c.rect(-0.26, -0.36, 0.52, 0.36), () => print(p, paper, [-0.26, -0.36, 0.26, 0]));
      p.poly(light(pen.look, paper.color, 0.3), [[-0.26, -0.36], [-0.42, -0.24], [-0.4, -0.18], [-0.26, -0.28]]);
    });
    if (full) pen.at(-0.42, 0, 1, (p) => drawPerson(p, big, { ...STAND, face: -1, hands: [[-0.16, -0.5], [0.0, -0.98]], nod: -0.1, mood: 'open' }));
    else pen.at(-0.4, 0, 1, (p) => drawBox(p, second, 0.28, 0.42, other, 0.15));
  },
  // The dog helps, too
  (pen, { tones, papers: [paper], ties: [knot, other], wears: [wear], full }) => {
    const fur = lerpColor(tones.wood, tones.gold, 0.5);
    const y = -0.5;
    pen.at(0.02, 0, 1, (p) => drawBox(p, paper, 0.26, 0.3, other, 0.14));
    pen.line(tones.line, 0.1, [-0.32, y], [0.3, y + 0.03]);
    pen.line(knot.color, 0.075, [-0.32, y], [0.3, y + 0.03]);
    if (knot.kind) pen.line(knot.mark, 0.02, [-0.32, y], [0.3, y + 0.03]);
    pen.at(0.44, 0, 1, (p) => {
      for (const [x, to] of [[0.2, 0.12], [-0.02, -0.12]]) p.limb(deep(pen.look, fur, 0.2), [[x, -0.24], [to, 0]], [0.05, 0.035]);
      p.limb(fur, [[0.24, -0.3], [0.36, -0.44], [0.3, -0.56]], [0.035, 0.03, 0.02]);
      p.limb(fur, [[-0.04, -0.34], [0.22, -0.28]], [0.11, 0.1]);
      for (const [x, to] of [[0.24, 0.2], [0.02, -0.06]]) p.limb(fur, [[x, -0.24], [to, 0]], [0.055, 0.036]);
      p.at(-0.12, -0.5, 0.17, (h) => beastHead(h, 'dog', fur, 'shut'), 0.1, false, 0.1);
    });
    if (full) pen.at(-0.5, 0, 1, (p) => drawPerson(p, wear, { ...STAND, face: 1, hip: [-0.05, -0.42], neck: [-0.13, -0.73], hands: [[0.18, -0.5], [0.22, -0.5]], feet: [[-0.02, 0], [0.18, 0]], mood: 'puff' }));
  },
  // The tape sticks to everything but the paper
  (pen, { tones, papers: [paper, second], ties: [, other], wears: [wear], full }) => {
    const tape = lerpColor(tones.gold, tones.white, 0.5);
    pen.at(0.36, 0, 1, (p) => {
      drawBox(p, paper, 0.44, 0.44);
      for (const [x, y, turn] of [[-0.1, -0.34, 0.5], [0.1, -0.2, -0.4], [-0.06, -0.12, 0.1]]) p.at(x, y, 1, (q) => q.poly(tape, [[-0.12, -0.03], [-0.1, 0], [-0.12, 0.03], [0.12, 0.03], [0.1, 0], [0.12, -0.03]], 0.01), turn);
    });
    pen.at(0.3, -0.52, 1, (p) => drawBox(p, second, 0.24, 0.2, other, 0.13));
    if (!full) return;
    pen.at(-0.26, 0, 1, (p) => {
      drawPerson(p, wear, { ...STAND, hands: [[-0.27, -0.86], [0.27, -0.82]], arms: [1, -1], mood: 'open', nod: -0.1 }, { head: (h) => h.poly(tape, [[-0.5, 0.06], [0.44, -0.02], [0.46, 0.3], [-0.48, 0.38]], 0.08) });
      p.curve(tones.line, 0.075, [[-0.27, -0.86], [-0.1, -0.52], [0.1, -0.56], [0.27, -0.82]]);
      p.curve(tape, 0.055, [[-0.27, -0.86], [-0.1, -0.52], [0.1, -0.56], [0.27, -0.82]]);
      p.at(0.3, -0.86, 1, (q) => {
        q.ball(tape, 0, 0, 0.09);
        q.ball(tones.card, 0, 0, 0.05);
      });
      p.poly(tape, [[-0.1, -0.24], [0.02, -0.28], [0.03, -0.21], [-0.09, -0.17]], 0.01);
    });
  },
  // What can it be?
  (pen, { papers: [paper, second], ties: [knot, other], wears: [wear], full }) => {
    pen.at(0.22, -0.02, 1, (p) => {
      const trace = (c: Ctx) => {
        c.moveTo(-0.05, -0.56);
        c.lineTo(-0.045, -0.94);
        c.lineTo(-0.1, -1.0);
        c.lineTo(-0.06, -1.14);
        c.lineTo(0.06, -1.14);
        c.lineTo(0.1, -1.0);
        c.lineTo(0.045, -0.94);
        c.lineTo(0.05, -0.56);
        c.bezierCurveTo(0.26, -0.6, 0.22, -0.4, 0.17, -0.34);
        c.bezierCurveTo(0.38, -0.2, 0.26, 0.02, 0, 0.02);
        c.bezierCurveTo(-0.26, 0.02, -0.38, -0.2, -0.17, -0.34);
        c.bezierCurveTo(-0.22, -0.4, -0.26, -0.6, -0.05, -0.56);
      };
      p.form(paper.color, trace);
      p.clip(trace, () => print(p, paper, [-0.4, -1.2, 0.4, 0.05], 0.12));
      p.at(0, -0.36, 0.2, (b) => drawBow(b, knot.color, knot.mark, knot.kind, 0.8), 0, false, 0.08);
    }, 0.1);
    if (full) pen.at(-0.36, 0, 0.98, (p) => drawPerson(p, wear, { ...STAND, face: 1, hands: [[0.24, -0.66], [0.3, -0.74]], neck: [0.04, -0.77], mood: 'smile' }));
    else pen.at(-0.32, 0, 1, (p) => drawDrum(p, second, 0.38, 0.36, other, 0.18));
  },
  // A nap on the largest one
  (pen, { papers: [paper, second], ties: [knot, other], wears: [wear], full }) => {
    pen.at(-0.06, 0, 1, (p) => drawBox(p, paper, 0.92, 0.32, knot, full ? 0 : 0.2));
    if (!full) return pen.at(-0.24, -0.4, 1, (p) => drawBox(p, second, 0.26, 0.22, other, 0.14));
    pen.at(0, -0.36, 1, (p) => {
      p.at(-0.36, -0.07, 0.2, (b) => drawBow(b, knot.color, knot.mark, knot.kind, 0.4), 0, false, 0.08);
      p.limb(deep(pen.look, wear.low, 0.16), [[0.08, -0.08], [0.3, -0.18], [0.42, -0.03]], [0.06, 0.05, 0.036]);
      p.limb(wear.low, [[0.08, -0.08], [0.3, -0.08], [0.5, -0.05]], [0.065, 0.05, 0.036]);
      p.limb(wear.shoe, [[0.52, -0.05], [0.54, -0.13]], [0.034, 0.026]);
      p.limb(wear.top, [[-0.2, -0.12], [0.08, -0.09]], [0.075, 0.085]);
      p.at(-0.34, -0.2, 0.11, (h) => drawHead(h, wear, 0, 'sleep'), -1.15, false, 0.12);
      p.limb(wear.skin, [[-0.17, -0.12], [-0.02, -0.2], [0.12, -0.12]], [0.04, 0.034, 0.026]);
      p.limb(wear.top, [[-0.17, -0.12], [-0.03, -0.19]], [0.05, 0.042]);
    });
  },
];

const ACROSS = 1.36;
const DOWN = 1.44;

// scheme-mode: semantic — bg for the wall, foregrounds for ribbons, papers and helpers
export const giftRibbonChaos: PatternGenerator = {
  name: 'gift-ribbon-chaos',
  displayName: 'Gift Ribbon Chaos',
  description:
    'The ribbons have won in the packing room: wide bands loop around parcels in printed papers, a helper is part of a parcel, a cat is wrapped and calm, one bow is as large as a car and somebody has packed the scissors.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ribbonWidth = getParam(options, paramDefs, 'ribbonWidth');
    const parcels = getParam(options, paramDefs, 'parcels');
    const helpers = getParam(options, paramDefs, 'helpers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33, 76);
    const [slideX, slideY, first, hue, strideRoll, curl] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const bandAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.017);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = single ? [0.26, 0.5, 0.72].map((level) => toned(look, look.brights[0], night ? level + 0.12 : level)) : look.brights;
    const cloths = single ? colors : colors.map((color, i) => toned(look, color, (night ? 0.64 : 0.5) + [0, 0.12, -0.07][i % 3]));
    const wall = night ? toned(look, lerpColor(bg, colors[Math.floor(hue * colors.length)], 0.3), 0.14) : lerpColor(lerpColor(bg, colors[Math.floor(hue * colors.length)], single ? 0.08 : 0.16), pale, 0.1);
    const tones: Tones = {
      line: lerpColor(ink, colors[0], 0.05),
      white: pale,
      wood: near(look, 26, night ? 0.42 : 0.5),
      gold: near(look, 44, 0.74),
      steel: lerpColor(ink, pale, 0.62),
      card: near(look, 30, 0.6),
      cloths,
    };
    pen.flat(wall, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const paperOf = (rolls3: readonly number[], shift: number): Paper => {
      const color = distinct(wall, [cloths[Math.floor(rolls3[0] * cloths.length)], ...cloths, pale, ink], 70);
      const base = rolls3[1] < 0.35 ? distinct(wall, [lerpColor(color, pale, 0.72), color], 40) : color;
      return { kind: Math.floor(((rolls3[2] + shift / 12) % 1) * 12), color: base, mark: distinct(base, [cloths[Math.floor(rolls3[1] * 7.7 * cloths.length) % cloths.length], pale, ...cloths, ink], 95) };
    };
    const tieOf = (roll: number, kind: number, not: string): Tie => {
      const start = Math.floor(roll * cloths.length);
      const color = distinct(not, [...cloths.slice(start), ...cloths, pale, ink], 100);
      return { color, mark: distinct(color, [pale, cloths[(start + 2) % cloths.length], tones.gold, ink], 95), kind: Math.floor(kind * 5) };
    };

    const offX = (slideX - 0.5) * ACROSS;
    const offY = 0.46 + (slideY - 0.5) * 0.7;
    const stride = pick([1, 5, 7], strideRoll);
    const count = MESSES.length;
    const [r0, r1] = [Math.floor((-halfY - offY) / DOWN) - 1, Math.ceil((halfY - offY) / DOWN) + 1];
    for (let row = r0; row <= r1; row++) {
      const y = offY + row * DOWN;
      if (y - 1.4 > halfY || y + 0.8 < -halfY) continue;
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / ACROSS) - 1, Math.ceil((halfX - shift) / ACROSS) + 1];
      // Table, with rolls of paper below
      const wood = lerpColor(tones.wood, pale, night ? 0.06 : 0.26);
      pen.flat(night ? deep(look, wall, 0.45) : lerpColor(wall, ink, 0.16), -halfX - 0.1, y + 0.1, halfX * 2 + 0.2, 0.3);
      for (let col = from; col <= to; col++) for (const k of [0, 1, 2, 3]) {
        const [a, b, c] = rolls(placeAt(row, col, 10 + k), 3);
        const x = shift + (col + (k + a * 0.4) / 4) * ACROSS;
        const paper = paperOf([a, b, c], k * 3);
        pen.at(x, y + 0.27, 1, (p) => {
          p.box(paper.color, 0, -0.07, 0.3, 0.14, 0.02);
          p.clip((d) => d.rect(0, -0.07, 0.3, 0.14), () => print(p, paper, [0, -0.07, 0.3, 0.07], 0.08));
          p.ball(lerpColor(paper.color, pale, 0.5), 0.3, 0, 0.036, 0.07);
          p.disc(tones.card, 0.3, 0, 0.015, 0.03);
        });
      }
      pen.flat(lerpColor(wood, pale, 0.2), -halfX - 0.1, y - 0.07, halfX * 2 + 0.2, 0.13);
      pen.flat(wood, -halfX - 0.1, y + 0.05, halfX * 2 + 0.2, 0.09);
      pen.flat(deep(look, wood, 0.5), -halfX - 0.1, y + 0.13, halfX * 2 + 0.2, 0.025);

      // The long ribbon of this row: it runs behind some things and in front of others, with round loops
      const [bandHue, bandKind, phase, mood] = rolls(bandAt(row), 4);
      const knot = tieOf(bandHue, Math.max(0.2, bandKind), wall);
      const wide = 0.15 * ribbonWidth;
      const spots: [number, number, number][] = [];
      const perCell = unit > 110 ? 128 : 72;
      // Counted from a place that belongs to the row, so a larger canvas shows the same band
      for (let i = (from - 1) * perCell; i <= (to + 2) * perCell; i++) {
        const t = i / perCell;
        // Four curls for each scene: two hang in front of the parcels beside it, the others lie low behind it
        const beat = t * TAU * 4;
        const place = Math.cos(t * TAU);
        const swell = 0.5 + 0.5 * Math.sin(t * 2.1 + mood * TAU);
        const x = shift + t * ACROSS + Math.sin(beat) * (0.15 + 0.03 * curl + swell * 0.05);
        const high = -0.6 - 0.06 * Math.sin(t * 1.7 + phase * 9) + place * 0.14 + Math.cos(beat) * (0.15 + swell * 0.06);
        spots.push([x, y + high, -place]);
      }
      const band: Band = { spots, color: knot.color, mark: knot.mark, wide, look: knot.kind };
      drawBand(pen, band, (z) => z < 0.1);

      for (let col = from; col <= to; col++) {
        const x = shift + col * ACROSS;
        if (x < -halfX - 1.2 || x > halfX + 1.2) continue;
        const own = placeAt(row, col);
        const [flip, more, extra, size, ...rest] = rolls(own, 26);
        const papers = [0, 1, 2, 3, 4].map((i) => paperOf(rest.slice(i * 3, i * 3 + 3), i * 5));
        const ties = [tieOf(rest[15], Math.max(0.2, rest[16]), papers[0].color), tieOf(rest[17], rest[18], papers[1].color)];
        const wears = [0, 1, 2].map((i) => {
          const wear = wearOf(look, wearAt(row, col, i), wall, cloths);
          return { ...wear, hat: (['none', 'band', 'none', 'scarf'] as const)[Math.floor(rest[19 + i] * 4)] } as Wear;
        });
        const serial = wrap(col * stride + row * 5 + Math.floor(first * count), count);
        // Between two scenes a pile of parcels
        if (extra < parcels) pen.at(x + ACROSS * 0.5, y - 0.035, 1, (p) => {
          p.disc(withAlpha(ink, 0.18), 0.04, 0, 0.26, 0.03);
          if (size < 0.5) drawBox(p, papers[4], 0.3 + size * 0.2, 0.26 + size * 0.24, ties[1], 0.15);
          else drawDrum(p, papers[4], 0.4, 0.2 + (size - 0.5) * 0.4, ties[1], 0.17);
        });
        pen.at(x, y - 0.01, 0.94, (p) => {
          p.disc(withAlpha(ink, 0.18), 0.03, 0, 0.58, 0.035);
          MESSES[serial](p, { tones, papers, ties, wears, full: more < helpers });
        }, 0, flip < 0.5);
      }
      drawBand(pen, band, (z) => z >= 0.1, true);
      // Scraps on the table and one end that hangs down
      for (let col = from; col <= to; col++) for (const k of [0, 1, 2, 3, 4]) {
        const [a, b, c, d] = rolls(placeAt(row, col, 50 + k), 4);
        const scrap = cloths[Math.floor(b * cloths.length)];
        const x = shift + (col + a) * ACROSS;
        if (k === 0) pen.at(x, y + 0.02, 0.42, (p) => scissors(p, scrap, tones.steel), 1.4 + d * 0.4);
        else pen.at(x, y + 0.01 + c * 0.06, 1, (p) => p.poly(c < 0.5 ? scrap : pale, [[-0.04, -0.02], [0.03, -0.035], [0.05, 0.015], [-0.02, 0.03]], 0.01), d * TAU);
      }
    }
    ctx.restore();
  },
};
