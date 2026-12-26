import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'eggSize', label: 'Egg Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'shells', label: 'Shells (alike to all different)', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'hatching', label: 'Hatching', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'bow' | 'top' | 'iron' | 'wreath' | 'cone' | 'hood';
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
  /** A tunic hangs over trousers, a chiton over bare legs */
  legs: 'trousers' | 'shorts' | 'skirt' | 'tunic' | 'chiton';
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
  const under = hat === 'baker' || hat === 'helmet' || hat === 'turban' || hat === 'iron' || hat === 'cone' || hat === 'hood';
  // What hangs down behind
  if (style === 1) pen.blob(hair, front ? [[0, -1.15], [1.05, -0.7], [1.2, 0.5], [1.05, 1.5], [0, 1.2], [-1.05, 1.5], [-1.2, 0.5], [-1.05, -0.7]] : [[-0.1, -1.12], [-1.05, -0.7], [-1.35, 0.3], [-1.3, 1.4], [-0.55, 1.45], [0, 0.8]]);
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
  } else if (hat === 'scarf' || hat === 'hood') {
    pen.form(color, (c) => {
      c.moveTo(front ? 1.02 : 0.8, -0.36);
      c.bezierCurveTo(1, -1.5, -0.7, -1.6, -1.12, -0.5);
      c.quadraticCurveTo(-1.34, 0.4, -0.9, front ? 0.3 : 0.95);
      c.quadraticCurveTo(-0.8, 0, front ? -0.72 : -0.5, -0.3);
      c.quadraticCurveTo(0.1, -0.74, front ? 1.02 : 0.8, -0.36);
    });
    pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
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
  else if (hat === 'iron') {
    // A round helmet with a brow band and a nose guard
    pen.form(color, dome(-0.34, -1.66));
    pen.limb(light(look, color, 0.45), [[-1.04, -0.42], [0, -0.58], [1.02, -0.46]], [0.13, 0.13, 0.13]);
    pen.limb(light(look, color, 0.45), front ? [[0, -0.6], [0, -0.02]] : [[0.72, -0.56], [0.84, -0.06]], [0.11, 0.07]);
    pen.line(light(look, color, 0.45), 0.13, [0.02, -0.6], [0.02, -1.42]);
  } else if (hat === 'wreath') for (let i = 0; i < 9; i++) {
    const t = i / 8 - 0.5;
    pen.ball(color, t * 2.1, -0.62 + Math.cos(t * 2.6) * -0.14, 0.24, 0.12, t < 0 ? -0.9 : 0.9);
  } else if (hat === 'cone') {
    pen.form(color, (c) => {
      c.moveTo(-1.75, -0.32);
      c.quadraticCurveTo(-0.7, -0.86, 0, -1.6);
      c.quadraticCurveTo(0.7, -0.86, 1.75, -0.36);
      c.quadraticCurveTo(0, -0.08, -1.75, -0.32);
    });
    for (const k of [-0.9, -0.3, 0.3, 0.9]) pen.line(deep(look, color, 0.3), 0.05, [k * 0.12, -1.38], [k * 1.3, -0.3]);
  } else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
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
    if (wear.legs === 'trousers' || wear.legs === 'tunic') pen.limb(i || front ? low : deep(look, low, 0.16), [start, knee, between(knee, ankle, 0.96)], wide);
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
  const short = wear.legs === 'tunic' || wear.legs === 'chiton';
  if (wear.legs === 'skirt' || short) {
    // The hem swings with the knees
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.228, 0.222, legs[i]));
    const [a, b] = knees[0][0] < knees[1][0] ? [knees[0], knees[1]] : [knees[1], knees[0]];
    const long = Math.max(a[1], b[1], hip[1] + 0.1) + 0.02;
    const drop = short ? mix(hip[1], long, 0.72) : long;
    const [x0, x1] = [Math.min(a[0] - 0.05, hip[0] - 0.13 * build), Math.max(b[0] + 0.05, hip[0] + 0.13 * build)];
    const skirt = (c: Ctx) => {
      c.moveTo(...at(0.72, -0.062 * build));
      c.quadraticCurveTo(hip[0] - 0.11 * build, hip[1] + 0.02, x0, drop);
      c.quadraticCurveTo((x0 + x1) / 2, drop + 0.05, x1, drop);
      c.quadraticCurveTo(hip[0] + 0.11 * build, hip[1] + 0.02, ...at(0.72, 0.062 * build));
      c.closePath();
    };
    pen.form(short ? top : low, skirt);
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
  if (short) pen.line(trim, 0.03, at(0.8, -0.078 * build * w), at(0.8, 0.078 * build * w));
  if (extra.chest) pen.at(neck[0], neck[1], 1, extra.chest, axis);
  const size = wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    drawHead(head, wear.child && wear.style === 6 ? { ...wear, style: 7 } : wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Stances ─────────

const STANCES = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.98], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  hello: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.47], [0.2, -1.04]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'laugh' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.28, -0.96]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  wonder: { hip: [-0.02, -0.46], neck: [-0.04, -0.78], hands: [[0.12, -0.55], [0.1, -0.74]], feet: [[-0.09, 0], [0.08, 0]], arms: [-1, -1], nod: -0.16, mood: 'open' },
  walk: { hip: [0, -0.45], neck: [0.02, -0.78], hands: [[0.18, -0.52], [-0.16, -0.5]], feet: [[-0.17, -0.03], [0.15, 0]] },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  carry: { hip: [0, -0.45], neck: [0, -0.78], hands: [[0.24, -0.62], [0.28, -0.58]], feet: [[-0.13, 0], [0.13, 0]], arms: [-1, -1] },
  push: { hip: [-0.1, -0.42], neck: [0.1, -0.68], hands: [[0.36, -0.64], [0.38, -0.56]], feet: [[-0.34, 0], [0.04, 0]], arms: [-1, -1], mood: 'puff' },
  pull: { hip: [-0.12, -0.4], neck: [-0.24, -0.7], hands: [[0.14, -0.6], [0.06, -0.56]], feet: [[0.12, 0], [0.22, 0]], arms: [-1, -1], mood: 'puff' },
  reach: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.2, -1.04], [0.26, -0.98]], feet: [[-0.09, 0], [0.09, 0]], arms: [-1, -1], nod: -0.1 },
  hammer: { hip: [-0.02, -0.44], neck: [0.1, -0.74], hands: [[0.32, -0.5], [0.22, -1.0]], feet: [[-0.14, 0], [0.12, 0]], arms: [-1, 1], nod: 0.14 },
  kneel: { hip: [-0.06, -0.25], neck: [0.08, -0.55], hands: [[0.3, -0.28], [0.34, -0.36]], feet: [[-0.3, -0.02], [0.1, 0]], arms: [-1, -1], nod: 0.2 },
  crouch: { hip: [-0.06, -0.2], neck: [0.08, -0.5], hands: [[0.28, -0.2], [0.34, -0.3]], feet: [[-0.02, 0], [0.1, 0]], arms: [-1, -1], nod: 0.16 },
  sit: { hip: [0, -0.07], neck: [-0.02, -0.4], hands: [[0.2, -0.24], [0.24, -0.22]], feet: [[0.36, 0], [0.42, 0]], arms: [-1, -1] },
  perch: { hip: [0, -0.05], neck: [0.01, -0.38], hands: [[0.14, -0.1], [0.2, -0.14]], feet: [[0.17, 0.34], [0.25, 0.32]], arms: [-1, -1] },
  lie: { hip: [0, -0.07], neck: [-0.3, -0.14], hands: [[-0.44, -0.04], [-0.12, -0.16]], feet: [[0.42, -0.03], [0.44, -0.05]], arms: [1, 1], nod: 0.5, mood: 'sleep' },
  slide: { hip: [-0.08, -0.08], neck: [-0.14, -0.4], hands: [[-0.28, -0.66], [0.04, -0.7]], feet: [[0.32, -0.06], [0.33, -0.02]], arms: [-1, -1], mood: 'laugh' },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.24, -0.92], [0.26, -0.7]], feet: [[0.12, -0.16], [0.08, 0]], arms: [-1, -1] },
  jump: { hip: [0, -0.62], neck: [0.03, -0.94], hands: [[-0.22, -1.12], [0.26, -1.16]], feet: [[-0.2, -0.3], [0.16, -0.26]], mood: 'laugh' },
} satisfies Record<string, Pose>;

// ── Eggs that push against each other ─────────

/** What is left of a convex outline on the near side of the line half way between two centres */
function cutHalf(outline: readonly Dot[], [ax, ay]: Dot, [bx, by]: Dot, gap: number): Dot[] {
  const [dx, dy] = [bx - ax, by - ay];
  const far = Math.hypot(dx, dy);
  const limit = far / 2 - gap / 2;
  const depth = ([x, y]: Dot) => ((x - ax) * dx + (y - ay) * dy) / far - limit;
  return outline.flatMap((from, i) => {
    const to = outline[(i + 1) % outline.length];
    const [d0, d1] = [depth(from), depth(to)];
    const cross = between(from, to, d0 / (d0 - d1 || 1));
    if (d0 <= 0) return d1 <= 0 ? [from] : [from, cross];
    return d1 <= 0 ? [cross] : [];
  });
}

interface Egg {
  x: number;
  y: number;
  /** Outline around the origin, starts at the right and runs clockwise */
  outline: readonly Dot[];
  /** Half of its width and of its height */
  rx: number;
  ry: number;
}

/** A round egg in its cell: flat where neighbours press, round where there is room */
function pressedEgg(center: Dot, neighbours: readonly Dot[], size: number, gap: number, lean: number): Egg {
  const [x, y] = center;
  let cell: Dot[] = [[x - size, y - size], [x + size, y - size], [x + size, y + size], [x - size, y + size]];
  for (const other of neighbours) cell = cutHalf(cell, center, other, gap);
  const count = 30;
  const outline = Array.from({ length: count }, (_, i): Dot => {
    const a = (i / count) * TAU;
    const [cos, sin] = [Math.cos(a), Math.sin(a)];
    let wall = size;
    cell.forEach(([px, py], k) => {
      const [qx, qy] = cell[(k + 1) % cell.length];
      const [ex, ey] = [qx - px, qy - py];
      const det = cos * ey - sin * ex;
      if (Math.abs(det) < 1e-9) return;
      const r = ((px - x) * ey - (py - y) * ex) / det;
      if (r > 0) wall = Math.min(wall, r);
    });
    const b = a - lean;
    // Narrow at the top, heavy below
    const free = (size * 0.45) / Math.hypot(Math.cos(b) / (0.98 + Math.sin(b) * 0.12), Math.sin(b) / 1.17);
    const soft = (wall ** -9 + free ** -9) ** (-1 / 9);
    return [cos * soft, sin * soft];
  });
  return { x, y, outline, rx: (outline[0][0] - outline[count / 2][0]) / 2, ry: (outline[8][1] - outline[22][1]) / 2 };
}

/** Draws a pattern on a shell. The place (u, v) runs from -1 to 1 over the egg and bends with it. */
interface Shell {
  pen: Pen;
  on: (u: number, v: number) => Dot;
  r: number;
  base: string;
  mark: string;
  soft: string;
  own: readonly number[];
  /** Only a few pixels large: simpler forms do */
  small: boolean;
}

const ring = (n: number) => Array.from({ length: n }, (_, i) => i);
const band = ({ pen, on }: Shell, color: string, v0: number, v1: number, wave = 0, beats = 3) => pen.form(color, (c) => {
  for (let i = 0; i <= 12; i++) c.lineTo(...on(i / 6 - 1, v0 + Math.sin((i / 12) * Math.PI * beats) * wave));
  for (let i = 12; i >= 0; i--) c.lineTo(...on(i / 6 - 1, v1 + Math.sin((i / 12) * Math.PI * beats) * wave));
  c.closePath();
}, 0);

const SHELLS: readonly ((shell: Shell) => void)[] = [
  // Scales
  ({ pen, on, r, mark, soft, base, small }) => {
    if (small) {
      // The part of each scale that the next row leaves free, a whole row at once
      pen.flat(lerpColor(base, mark, 0.6), -r * 2, -r * 2, r * 4, r * 4);
      for (let row = -6; row <= 6; row++) pen.form(row % 2 ? base : soft, (c) => {
        for (let i = -3; i <= 3; i++) {
          const [x, y] = on((i + (row % 2 ? 0.5 : 0)) * 0.34, row * 0.18);
          c.moveTo(x - r * 0.15, y);
          c.lineTo(x - r * 0.08, y + r * 0.17);
          c.lineTo(x + r * 0.08, y + r * 0.17);
          c.lineTo(x + r * 0.15, y);
        }
      }, 0);
      return;
    }
    for (let row = -6; row <= 6; row++) for (let i = -3; i <= 3; i++) {
      const [x, y] = on((i + (row % 2 ? 0.5 : 0)) * 0.34, row * 0.18);
      pen.form(row % 2 ? base : soft, (c) => {
        c.moveTo(x - r * 0.18, y - r * 0.12);
        c.quadraticCurveTo(x - r * 0.17, y + r * 0.14, x, y + r * 0.2);
        c.quadraticCurveTo(x + r * 0.17, y + r * 0.14, x + r * 0.18, y - r * 0.12);
      }, r * 0.035, mark);
    }
  },
  // Speckles
  ({ pen, on, r, mark, soft, own }) => {
    for (const i of ring(34)) {
      const [u, v] = [((own[i % own.length] * 7 + i * 0.618) % 1) * 2 - 1, ((i * 0.381 + own[(i + 3) % own.length]) % 1) * 2 - 1];
      const size = r * (0.035 + (i % 4) * 0.022);
      pen.disc(i % 3 ? mark : soft, ...on(u, v), size, size * 0.84, i);
    }
  },
  // Stripes
  (shell) => {
    for (const i of ring(6)) band(shell, i % 2 ? shell.soft : shell.mark, -1 + i * 0.36, -0.84 + i * 0.36);
  },
  // Zigzag
  ({ pen, on, r, mark, soft, small }) => {
    if (small) {
      for (const row of ring(5)) pen.form(row % 2 ? soft : mark, (c) => {
        const half = r * (row % 2 ? 0.05 : 0.09);
        const spots = ring(13).map((i) => on(i / 6 - 1, -0.8 + row * 0.4 + (i % 2 ? 0.1 : -0.1)));
        for (const [x, y] of spots) c.lineTo(x, y - half);
        for (const [x, y] of spots.reverse()) c.lineTo(x, y + half);
        c.closePath();
      }, 0);
      return;
    }
    for (const row of ring(5)) pen.stroke(row % 2 ? soft : mark, r * (row % 2 ? 0.07 : 0.13), (c) => {
      for (const i of ring(13)) c.lineTo(...on(i / 6 - 1, -0.8 + row * 0.4 + (i % 2 ? 0.1 : -0.1)));
    });
  },
  // Rolled up snails
  ({ pen, on, r, mark, soft, small }) => {
    const step = small ? 2 : 1;
    for (const [u, v, k] of [[-0.4, -0.5, 0.3], [0.45, -0.3, 0.24], [-0.1, 0.12, 0.34], [0.55, 0.5, 0.3], [-0.65, 0.55, 0.26], [0.1, -0.85, 0.2], [0.0, 0.86, 0.22], [-0.85, -0.05, 0.2]]) {
      const [x, y] = on(u, v);
      pen.stroke(k > 0.25 ? mark : soft, r * 0.07, (c) => {
        for (let i = 0; i < 22; i += step) c.lineTo(...polar(r * k * (1 - i / 25), i * 0.52 + u * 9, x, y));
      });
    }
  },
  // Plates with six corners
  ({ pen, on, r, mark, soft }) => {
    for (let row = -3; row <= 3; row++) for (let i = -2; i <= 2; i++) {
      const [u, v] = [(i + (row % 2 ? 0.5 : 0)) * 0.52, row * 0.38];
      pen.form((row * 2 + i) % 3 ? mark : soft, (c) => {
        for (const k of ring(6)) c.lineTo(...on(u + Math.cos(k * 1.0472 + 0.5236) * 0.235, v + Math.sin(k * 1.0472 + 0.5236) * 0.205));
        c.closePath();
      }, 0);
    }
    void r;
  },
  // Rings like a leopard
  ({ pen, on, r, base, mark, soft, own, small }) => {
    for (const i of ring(15)) {
      const [x, y] = on(((i % 5) - 2) * 0.44 + (Math.floor(i / 5) % 2) * 0.2, (Math.floor(i / 5) - 1) * 0.62 + ((own[i % own.length] * 3) % 1) * 0.3 - 0.15);
      if (small) {
        // A ring with one gap
        const at = (radius: number, k: number) => polar(radius, i + k * 0.9, x, y);
        pen.facet(mark, ...ring(7).map((k) => at(r * 0.18, k)));
        pen.facet(base, ...ring(4).map((k) => at(r * 0.11, k * 1.75)), at(r * 0.2, 6.6));
        pen.facet(soft, ...ring(4).map((k) => at(r * 0.08, k * 1.75)));
        continue;
      }
      pen.disc(soft, x, y, r * 0.08);
      for (const a of [0.2, 2.4, 4.4]) pen.arc(mark, r * 0.075, x, y, r * 0.14, a + i, a + i + 1.4);
    }
  },
  // Diamonds
  ({ pen, on, mark, soft }) => {
    for (let row = -4; row <= 4; row++) for (let i = -3; i <= 3; i++) {
      const [u, v] = [(i + (row % 2 ? 0.5 : 0)) * 0.42, row * 0.26];
      pen.facet(row % 2 ? mark : soft, on(u - 0.17, v), on(u, v - 0.22), on(u + 0.17, v), on(u, v + 0.22));
    }
  },
  // Flames that climb from below
  ({ pen, on, mark, soft }) => {
    for (const [k, color] of [[0, mark], [1, soft]] as const) pen.form(color, (c) => {
      c.moveTo(...on(-1.1, 1.2));
      for (const i of ring(7)) {
        const u = -1 + i / 3;
        c.quadraticCurveTo(...on(u - 0.2, 0.3 + k * 0.4), ...on(u, (i % 2 ? -0.62 : -0.16) + k * 0.62));
        c.quadraticCurveTo(...on(u + 0.02, 0.3 + k * 0.4), ...on(u + 0.17, 0.42 + k * 0.4));
      }
      c.lineTo(...on(1.2, 1.2));
      c.closePath();
    }, 0);
  },
  // Stars
  ({ pen, on, r, mark, soft }) => {
    for (const i of ring(13)) {
      const [x, y] = on(((i * 0.618) % 1) * 1.8 - 0.9, ((i * 0.27) % 1) * 1.8 - 0.9);
      if (i % 3 === 2) pen.disc(soft, x, y, r * 0.06);
      else pen.form(i % 2 ? mark : soft, (c) => {
        for (const k of ring(10)) c.lineTo(...polar(r * (k % 2 ? 0.075 : 0.18), k * 0.628 + i, x, y));
        c.closePath();
      }, 0);
    }
  },
  // Waves of marble
  (shell) => {
    for (const i of ring(5)) band(shell, i % 2 ? shell.mark : shell.soft, -0.9 + i * 0.42, -0.72 + i * 0.42 + (i % 2) * 0.06, 0.14, 3 + (i % 2));
  },
  // Feathers
  ({ pen, on, r, mark, soft }) => {
    for (const i of [-1, 0, 1]) for (const row of ring(7)) {
      const v = -0.86 + row * 0.3;
      pen.stroke(row % 2 ? mark : soft, r * 0.075, (c) => {
        c.moveTo(...on(i * 0.62 - 0.27, v - 0.12));
        c.quadraticCurveTo(...on(i * 0.62 - 0.05, v + 0.06), ...on(i * 0.62, v + 0.14));
        c.quadraticCurveTo(...on(i * 0.62 + 0.05, v + 0.06), ...on(i * 0.62 + 0.27, v - 0.12));
      });
    }
  },
  // Dipped into paint
  ({ pen, on, r, mark, soft }) => {
    pen.form(mark, (c) => {
      c.moveTo(...on(-1.2, -1.3));
      c.lineTo(...on(-1.1, -0.1));
      for (const i of ring(6)) {
        const u = -0.92 + i * 0.37;
        c.bezierCurveTo(...on(u - 0.1, 0.24 + (i % 3) * 0.2), ...on(u + 0.12, 0.24 + (i % 3) * 0.2), ...on(u + 0.19, -0.12));
      }
      c.lineTo(...on(1.2, -1.3));
      c.closePath();
    }, 0);
    for (const i of ring(7)) pen.disc(soft, ...on(-0.75 + (i % 4) * 0.5 + (i > 3 ? 0.25 : 0), i > 3 ? -0.36 : -0.7), r * 0.075);
  },
];

/** Below this many pixels from the middle to the side an egg is painted in the short way */
const SMALL_EGG = 18;

function drawEgg(pen: Pen, { outline, rx, ry }: Egg, kind: number, base: string, mark: string, soft: string, glow: string, own: readonly number[]) {
  const { look } = pen;
  const small = rx * pen.pixel < SMALL_EGG;
  const plain = (c: Ctx) => {
    for (const point of outline) c.lineTo(...point);
    c.closePath();
  };
  const trace = small ? plain : (c: Ctx) => traceSmooth(c, outline);
  pen.form(base, trace);
  pen.clip(trace, () => {
    const on = (u: number, v: number): Dot => {
      const x = Math.sin(Math.max(-1.25, Math.min(1.25, u)) * 1.25);
      return [x * rx * 1.05, v * ry * 1.02 + (0.12 - x * x * 0.2) * ry];
    };
    SHELLS[kind]({ pen, on, r: rx, base, mark, soft, own, small });
    // Shade on the right and below, warm light from the gaps, one glint
    pen.form(withAlpha(look.ink, 0.24), (c) => {
      c.rect(-rx * 2, -ry * 2, rx * 4, ry * 4);
      c.ellipse(-rx * 0.24, -ry * 0.2, rx * 1.08, ry * 1.08, 0.3, 0, TAU, true);
    }, 0);
    pen.stroke(withAlpha(glow, 0.55), rx * 0.11, (c) => {
      const lit = outline.slice(0, 16).map(([x, y]): Dot => [x * 0.96, y * 0.96]);
      if (small) for (const point of lit) c.lineTo(...point);
      else traceSmooth(c, lit, false);
    });
    pen.ball(withAlpha(look.pale, 0.7), -rx * 0.46, -ry * 0.58, rx * 0.17, ry * 0.08, -0.7, 0);
    if (!small) pen.disc(withAlpha(look.pale, 0.7), -rx * 0.68, -ry * 0.3, rx * 0.05, ry * 0.05);
  });
}

// ── Little dragons ─────────

interface Hide {
  main: string;
  belly: string;
  trim: string;
  dark: string;
}

/** A head of about radius one that looks at us, a little to the right */
function babyHead(pen: Pen, { main, belly, trim, dark }: Hide, mood: 'awake' | 'happy' | 'sleep' | 'puff', looks = 0) {
  const { look } = pen;
  for (const s of [-1, 1]) {
    // Fins instead of ears, and little horns
    pen.form(trim, (c) => {
      c.moveTo(s * 0.7, -0.5);
      c.quadraticCurveTo(s * 1.1, -0.8, s * 1.5, -0.86);
      c.quadraticCurveTo(s * 1.24, -0.52, s * 1.52, -0.26);
      c.quadraticCurveTo(s * 1.2, -0.16, s * 1.22, 0.18);
      c.quadraticCurveTo(s * 0.98, 0.04, s * 0.74, 0.2);
      c.closePath();
    }, 0.09);
    pen.limb(belly, [[s * 0.4, -0.74], [s * 0.5, -1.08]], [0.14, 0.04], 0.09);
  }
  for (const [px, py] of [[-0.24, -0.94], [0.24, -0.94], [0, -1.06]]) pen.poly(trim, [[px - 0.17, -0.7], [px, py - 0.26], [px + 0.17, -0.7]], 0.08);
  pen.blob(main, [[0, -0.92], [0.56, -0.82], [0.88, -0.36], [0.84, 0.16], [0.94, 0.46], [0.66, 0.78], [0, 0.88], [-0.66, 0.78], [-0.94, 0.46], [-0.84, 0.16], [-0.88, -0.36], [-0.56, -0.82]], 0.1);
  const x = looks * 0.2;
  const jaw = (c: Ctx) => traceSmooth(c, [[x * 0.4, 0.44], [0.86, 0.42], [0.62, 0.8], [0, 0.9], [-0.62, 0.8], [-0.86, 0.42]]);
  pen.form(belly, jaw, 0);
  for (const s of [-1, 1]) {
    pen.disc(dark, x + s * 0.14, 0.22, 0.05, 0.035, s * 0.5);
    if (mood === 'sleep') pen.arc(dark, 0.09, x * 0.7 + s * 0.42, -0.3, 0.2, 0.2, Math.PI - 0.2);
    else if (mood === 'happy') pen.arc(dark, 0.1, x * 0.7 + s * 0.42, -0.14, 0.2, Math.PI * 1.1, Math.PI * 1.9);
    else {
      pen.disc(dark, x + s * 0.42, -0.2, 0.19, 0.24);
      pen.disc(look.pale, x + s * 0.42 + 0.07, -0.3, 0.075);
    }
    pen.disc(withAlpha(trim, 0.5), x * 0.6 + s * 0.62, 0.16, 0.15, 0.1);
  }
  if (mood === 'puff') pen.disc(dark, x, 0.52, 0.12, 0.13);
  else if (mood === 'happy') pen.form(dark, (c) => {
    c.moveTo(x - 0.28, 0.42);
    c.quadraticCurveTo(x, 0.54, x + 0.28, 0.42);
    c.quadraticCurveTo(x, 0.92, x - 0.28, 0.42);
  }, 0);
  else pen.arc(dark, 0.075, x, 0.36, 0.24, Math.PI * 0.2, Math.PI * 0.8);
}

const claws = (pen: Pen, { main, dark }: Hide, x: number, y: number, r: number) => {
  pen.ball(main, x, y, r, r * 0.8);
  for (const k of [-1, 0, 1]) pen.line(dark, r * 0.16, [x + k * r * 0.4, y + r * 0.2], [x + k * r * 0.46, y + r * 0.72]);
};

/** A broken edge from left to right */
const jagged = (from: Dot, to: Dot, teeth: number, high: number, own: readonly number[]): Dot[] =>
  Array.from({ length: teeth * 2 + 1 }, (_, i) => {
    const [x, y] = between(from, to, i / (teeth * 2));
    return [x, y + (i % 2 ? -1 : 1) * high * (0.6 + own[i % own.length] * 0.8)];
  });

const puffs = (pen: Pen, color: string, x: number, y: number, r: number) => {
  for (const [dx, dy, k] of [[0, 0, 0.5], [0.6, -0.9, 0.75], [0.1, -2, 0.95], [0.9, -3.1, 0.7]]) {
    pen.ball(color, x + dx * r, y + dy * r, r * k, r * k * 0.86, 0, 0);
    pen.arc(withAlpha(pen.look.ink, 0.3), r * 0.12, x + dx * r, y + dy * r, r * k * 0.5, 2.6, 5.4);
  }
};

interface Scene {
  pen: Pen;
  look: Look;
  egg: Egg;
  hide: Hide;
  shell: string;
  inside: string;
  glow: string;
  steam: string;
  steel: string;
  own: readonly number[];
  wool: readonly string[];
  crowd: Rand;
}

/** The top of the egg is gone. What is drawn by `inner` stands in the opening. */
function openTop({ pen, egg, shell, inside, own }: Scene, share: number, inner: () => void) {
  const { rx, ry } = egg;
  const y = -ry * share;
  const half = rx * Math.sqrt(Math.max(0.1, 1 - share * share)) * 1.02;
  const rim = jagged([-half, y], [half, y], 4, ry * 0.09, own);
  const { ctx, look } = pen;
  // Cover the top with the dark of the cave, then show the inside of the back
  ctx.save();
  ctx.beginPath();
  ctx.rect(-rx * 1.3, -ry * 1.3, rx * 2.6, ry * 1.3 + y);
  for (const [i, point] of rim.entries()) if (i === 0) ctx.moveTo(...point); else ctx.lineTo(...point);
  ctx.lineTo(rx * 1.3, y - ry * 0.02);
  ctx.lineTo(-rx * 1.3, y - ry * 0.02);
  ctx.closePath();
  ctx.clip();
  ctx.beginPath();
  traceSmooth(ctx, egg.outline);
  ctx.fillStyle = look.night ? lerpColor(look.ink, inside, 0.4) : inside;
  ctx.fill();
  ctx.restore();
  pen.form(deep(look, shell, 0.42), (c) => {
    c.moveTo(-half, y);
    for (const [px, py] of [...rim].reverse()) c.lineTo(px, py * 1.0 - ry * 0.13 + Math.abs(px) * 0.12);
    for (const point of rim) c.lineTo(...point);
    c.closePath();
  });
  inner();
  // The front rim comes last
  pen.form(shell, (c) => {
    for (const point of rim) c.lineTo(...point);
    c.quadraticCurveTo(half * 1.04, y + ry * 0.2, half * 1.0, y + ry * 0.22);
    c.quadraticCurveTo(0, y + ry * 0.36, -half * 1.0, y + ry * 0.22);
    c.quadraticCurveTo(-half * 1.04, y + ry * 0.2, ...rim[0]);
  });
  for (const k of [-0.5, 0.1, 0.62]) pen.line(deep(look, shell, 0.6), rx * 0.03, [half * k, y + ry * 0.06], [half * k + rx * 0.06, y + ry * 0.2], [half * k - rx * 0.02, y + ry * 0.3]);
}

function crackHole({ pen, egg, shell, inside, own }: Scene, x: number, y: number, r: number, inner: (trace: (c: Ctx) => void) => void) {
  const points = Array.from({ length: 11 }, (_, i): Dot => polar(r * (i % 2 ? 0.8 : 1.16 + own[i % own.length] * 0.2), (i / 11) * TAU, x, y));
  const trace = (c: Ctx) => {
    for (const point of points) c.lineTo(...point);
    c.closePath();
  };
  const line = deep(pen.look, shell, 0.66);
  for (const i of [0, 4, 8]) {
    const a = (i / 11) * TAU;
    pen.line(line, egg.rx * 0.035, polar(r * 1.1, a, x, y), polar(r * 1.42, a + 0.18, x, y), polar(r * 1.62, a - 0.12, x, y), polar(r * 1.9, a + 0.1, x, y));
  }
  pen.form(inside, trace);
  pen.clip(trace, () => inner(trace));
}

const MOMENTS: readonly ((scene: Scene) => void)[] = [
  // An eye looks out
  (scene) => crackHole(scene, 0, -scene.egg.ry * 0.12, scene.egg.rx * 0.46, () => {
    const { pen, egg, hide, look } = scene;
    const [y, r] = [-egg.ry * 0.12, egg.rx * 0.4];
    const eye = near(look, 48, 0.8);
    pen.disc(hide.main, 0, y, r * 1.6);
    pen.ball(eye, 0, y, r * 0.92, r * 0.8);
    pen.disc(hide.dark, r * 0.12, y, r * 0.2, r * 0.66);
    pen.disc(look.pale, -r * 0.22, y - r * 0.32, r * 0.15);
    pen.form(deep(look, hide.main, 0.16), (c) => {
      c.moveTo(-r * 1.5, y - r * 1.5);
      c.lineTo(-r * 1.2, y - r * 0.28);
      c.quadraticCurveTo(0, y - r * 0.82, r * 1.2, y - r * 0.34);
      c.lineTo(r * 1.5, y - r * 1.5);
    });
  }),
  // Wears the top of the shell as a hat
  (scene) => openTop(scene, 0.12, () => {
    const { pen, egg, hide, shell, own } = scene;
    const r = egg.rx * 0.56;
    pen.at(0, -egg.ry * 0.42, r, (head) => {
      babyHead(head, hide, 'awake', own[0] < 0.5 ? -1 : 1);
      head.form(shell, (c) => {
        const rim = jagged([-0.92, -0.66], [0.92, -0.66], 4, 0.12, own);
        for (const point of rim) c.lineTo(...point);
        c.bezierCurveTo(0.9, -1.9, -0.9, -1.9, ...rim[0]);
      }, 0.09);
    });
    for (const s of [-1, 1]) claws(pen, hide, s * egg.rx * 0.56, -egg.ry * 0.12, egg.rx * 0.17);
  }),
  // So hot that the kettle boils
  (scene) => {
    const { pen, egg, look, steel, steam, glow } = scene;
    const [top, r] = [-egg.ry * 0.94, egg.rx];
    for (const [a, b] of [[-0.5, 0.1], [0.42, 0.24], [0.0, 0.5]]) pen.line(glow, r * 0.07, [a * r, b * egg.ry - r * 0.3], [(a + 0.12) * r, b * egg.ry - r * 0.08], [(a - 0.02) * r, b * egg.ry + r * 0.08], [(a + 0.1) * r, b * egg.ry + r * 0.28]);
    puffs(pen, steam, r * 0.62, top - r * 0.62, r * 0.17);
    pen.limb(steel, [[r * 0.26, top - r * 0.14], [r * 0.48, top - r * 0.24], [r * 0.6, top - r * 0.44]], [r * 0.08, r * 0.06, r * 0.05]);
    pen.arc(look.ink, r * 0.07, 0, top - r * 0.4, r * 0.32, Math.PI * 1.08, Math.PI * 1.92);
    pen.blob(steel, [[-r * 0.38, top - r * 0.02], [-r * 0.42, top - r * 0.26], [-r * 0.2, top - r * 0.48], [r * 0.2, top - r * 0.48], [r * 0.42, top - r * 0.26], [r * 0.38, top - r * 0.02], [0, top + r * 0.06]]);
    pen.ball(light(look, steel, 0.4), 0, top - r * 0.52, r * 0.08);
    pen.curve(light(look, steel, 0.6), r * 0.05, [[-r * 0.28, top - r * 0.12], [-r * 0.3, top - r * 0.26], [-r * 0.18, top - r * 0.38]]);
  },
  // A knight knits a warm cover
  (scene) => {
    const { pen, egg, look, wool, steel, crowd } = scene;
    const { rx, ry } = egg;
    const trace = (c: Ctx) => traceSmooth(c, egg.outline);
    const [yarn, stripe] = [wool[0], distinct(wool[0], [look.pale, look.ink], 100)];
    pen.clip(trace, () => {
      const edge = -ry * 0.06;
      pen.flat(yarn, -rx * 1.2, -ry * 1.2, rx * 2.4, ry * 1.2 + edge);
      for (let row = 0; row < 6; row++) {
        const y = -ry * 0.98 + row * ry * 0.18;
        if (row % 3 === 1) pen.flat(stripe, -rx * 1.2, y - ry * 0.02, rx * 2.4, ry * 0.15);
        for (let i = -6; i <= 6; i++) pen.line(deep(look, row % 3 === 1 ? stripe : yarn, 0.3), rx * 0.028, [i * rx * 0.17 - rx * 0.05, y], [i * rx * 0.17, y + ry * 0.1], [i * rx * 0.17 + rx * 0.05, y]);
      }
      pen.box(stripe, -rx * 1.2, edge - ry * 0.06, rx * 2.4, ry * 0.16, 0);
      for (let i = -7; i <= 7; i++) pen.line(deep(look, stripe, 0.35), rx * 0.03, [i * rx * 0.14, edge - ry * 0.05], [i * rx * 0.14, edge + ry * 0.09]);
    });
    pen.ball(stripe, 0, -ry * 1.02, rx * 0.24, rx * 0.22);
    for (const a of ring(8)) pen.line(deep(look, stripe, 0.3), rx * 0.03, polar(rx * 0.08, a * 0.785, 0, -ry * 1.02), polar(rx * 0.17, a * 0.785, 0, -ry * 1.02));
    // The knight sits in front, with a ball of wool
    const wear = wearOf(look, crowd, look.ink, wool);
    Object.assign(wear, { top: steel, low: deep(look, steel, 0.22), trim: wool[1 % wool.length], cloth: 3, hat: 'iron', hatColor: light(look, steel, 0.2), legs: 'trousers', sleeve: 0.95, shoe: deep(look, steel, 0.45), style: 0 });
    pen.curve(yarn, rx * 0.045, [[rx * 0.3, ry * 0.02], [rx * 0.5, ry * 0.4], [rx * 0.2, ry * 0.55], [-rx * 0.02, ry * 0.55]]);
    pen.at(-rx * 0.24, ry * 1.0, rx * 1.28, (p) => drawPerson(p, wear, { ...STANCES.sit, hands: [[0.17, -0.34], [0.2, -0.28]], nod: 0.18 }, {
      held: [(h) => h.line(look.pale, 0.03, [-0.1, 0.08], [0.16, -0.12]), (h) => h.line(look.pale, 0.03, [-0.1, -0.1], [0.14, 0.12])],
    }), 0, false, 0.045);
    pen.ball(yarn, rx * 0.62, ry * 0.9, rx * 0.2);
    for (const a of [0.3, 1.2, 2.2]) pen.arc(deep(look, yarn, 0.35), rx * 0.03, rx * 0.62, ry * 0.9, rx * 0.12, a, a + 1.6);
  },
  // Two in one egg, and no agreement
  (scene) => openTop(scene, 0.05, () => {
    const { pen, egg, hide, own } = scene;
    const other: Hide = { ...hide, main: hide.trim, trim: hide.main };
    for (const s of [-1, 1]) pen.at(s * egg.rx * 0.42, -egg.ry * (s < 0 ? 0.44 : 0.38), egg.rx * 0.42, (head) => babyHead(head, s < 0 ? hide : other, own[1] < 0.5 === s < 0 ? 'puff' : 'happy', -s), s * 0.12);
  }),
  // The legs are out already, and the tail
  (scene) => {
    const { pen, egg, hide } = scene;
    const { rx, ry } = egg;
    for (const s of [-1, 1]) {
      crackHole(scene, s * rx * 0.38, ry * 0.6, rx * 0.2, () => undefined);
      pen.limb(hide.main, [[s * rx * 0.38, ry * 0.58], [s * rx * 0.44, ry * 0.86]], [rx * 0.14, rx * 0.12]);
      claws(pen, hide, s * rx * 0.46, ry * 0.94, rx * 0.2);
    }
    crackHole(scene, rx * 0.5, -ry * 0.12, rx * 0.2, () => undefined);
    pen.limb(hide.main, [[rx * 0.5, -ry * 0.12], [rx * 0.86, -ry * 0.26], [rx * 0.9, -ry * 0.6], [rx * 0.7, -ry * 0.74]], [rx * 0.14, rx * 0.12, rx * 0.08, rx * 0.03]);
    pen.poly(hide.trim, [[rx * 0.74, -ry * 0.64], [rx * 0.4, -ry * 0.74], [rx * 0.7, -ry * 0.96]]);
  },
  // Sleeps on in half a shell
  (scene) => openTop(scene, -0.12, () => {
    const { pen, egg, hide, wool, look } = scene;
    pen.limb(hide.main, [[egg.rx * 0.5, egg.ry * 0.1], [egg.rx * 0.2, -egg.ry * 0.16], [-egg.rx * 0.3, -egg.ry * 0.04]], [egg.rx * 0.2, egg.rx * 0.3, egg.rx * 0.24]);
    pen.at(-egg.rx * 0.14, -egg.ry * 0.2, egg.rx * 0.5, (head) => {
      babyHead(head, hide, 'sleep');
      head.blob(wool[1 % wool.length], [[-0.86, -0.44], [0, -0.66], [0.86, -0.44], [0.9, -1.1], [1.5, -1.0], [0.7, -1.6], [-0.4, -1.4]], 0.09);
      head.ball(look.pale, 1.52, -0.94, 0.2, 0.2, 0, 0.08);
    }, -0.14);
  }),
  // The first little flame
  (scene) => openTop(scene, 0.1, () => {
    const { pen, egg, hide, look } = scene;
    pen.at(-egg.rx * 0.1, -egg.ry * 0.4, egg.rx * 0.54, (head) => babyHead(head, hide, 'puff', 1));
    const [x, y, r] = [egg.rx * 0.3, -egg.ry * 0.2, egg.rx];
    for (const [hue, level, k] of [[10, 0.52, 1], [42, 0.78, 0.6]]) pen.blob(near(look, hue, level), [[x, y], [x + r * 0.22 * k, y - r * 0.22 * k], [x + r * 0.42 * k, y - r * 0.12 * k], [x + r * 0.78 * k, y - r * 0.3 * k], [x + r * 0.56 * k, y + r * 0.06 * k], [x + r * 0.24 * k, y + r * 0.13 * k]], k === 1 ? pen.rim : 0);
    claws(pen, hide, -egg.rx * 0.56, -egg.ry * 0.1, egg.rx * 0.17);
  }),
  // Wings first
  (scene) => {
    const { pen, egg, hide } = scene;
    const { rx, ry } = egg;
    for (const s of [-1, 1]) {
      crackHole(scene, s * rx * 0.44, -ry * 0.18, rx * 0.2, () => undefined);
      pen.form(hide.trim, (c) => {
        c.moveTo(s * rx * 0.44, -ry * 0.1);
        c.quadraticCurveTo(s * rx * 0.56, -ry * 0.7, s * rx * 1.14, -ry * 0.88);
        c.quadraticCurveTo(s * rx * 1.02, -ry * 0.56, s * rx * 1.2, -ry * 0.34);
        c.quadraticCurveTo(s * rx * 0.94, -ry * 0.34, s * rx * 0.86, -ry * 0.1);
        c.quadraticCurveTo(s * rx * 0.66, -ry * 0.2, s * rx * 0.44, -ry * 0.1);
      });
      for (const [x, y] of [[1.14, -0.88], [1.2, -0.34], [0.86, -0.1]]) pen.limb(hide.main, [[s * rx * 0.44, -ry * 0.14], [s * rx * mix(0.44, x, 0.55), ry * (mix(-0.14, y, 0.55) - 0.1)], [s * rx * x, ry * y]], [rx * 0.06, rx * 0.045, rx * 0.02]);
    }
  },
  // Only a snout, and a ring of smoke
  (scene) => {
    const { pen, egg, hide, steam } = scene;
    const { rx, ry } = egg;
    crackHole(scene, 0, -ry * 0.1, rx * 0.44, () => pen.disc(deep(pen.look, hide.main, 0.1), 0, -ry * 0.1, rx * 0.5));
    pen.ball(hide.main, 0, -ry * 0.06, rx * 0.36, rx * 0.27);
    pen.ball(hide.belly, 0, rx * 0.0, rx * 0.3, rx * 0.16, 0, 0);
    for (const s of [-1, 1]) pen.disc(hide.dark, s * rx * 0.13, -ry * 0.13, rx * 0.045, rx * 0.06);
    pen.arc(hide.dark, rx * 0.04, 0, -ry * 0.06, rx * 0.17, 0.4, Math.PI - 0.4);
    pen.ctx.save();
    pen.stroke(steam, rx * 0.1, (c) => c.ellipse(rx * 0.3, -ry * 0.62, rx * 0.22, rx * 0.15, -0.3, 0, TAU));
    pen.stroke(steam, rx * 0.08, (c) => c.ellipse(rx * 0.56, -ry * 0.96, rx * 0.3, rx * 0.2, -0.3, 0, TAU));
    pen.ctx.restore();
  },
  // Somebody has put a plaster on the crack
  ({ pen, egg, look, shell, wool }) => {
    const { rx, ry } = egg;
    pen.line(deep(look, shell, 0.66), rx * 0.05, [-rx * 0.6, -ry * 0.5], [-rx * 0.3, -ry * 0.3], [-rx * 0.34, -ry * 0.1], [rx * 0.02, ry * 0.02], [rx * 0.04, ry * 0.26], [rx * 0.36, ry * 0.42]);
    for (const [x, y, a] of [[-0.3, -0.26, 0.9], [0.06, 0.12, -0.5]]) pen.at(x * rx, y * ry, rx, (tape) => {
      tape.box(light(look, near(look, 24, 0.7), 0.3), -0.34, -0.1, 0.68, 0.2, 0.1, 0.03);
      tape.flat(look.pale, -0.1, -0.085, 0.2, 0.17);
      for (const s of [-1, 1]) for (const dy of [-0.03, 0.03]) tape.disc(deep(look, near(look, 24, 0.7), 0.3), s * 0.2, dy, 0.016);
    }, a);
    // And a scarf, to be sure
    pen.limb(wool[0], [[-rx * 0.94, ry * 0.42], [0, ry * 0.66], [rx * 0.9, ry * 0.38]], [rx * 0.12, rx * 0.13, rx * 0.12]);
    pen.limb(wool[0], [[rx * 0.44, ry * 0.58], [rx * 0.56, ry * 0.98]], [rx * 0.12, rx * 0.14]);
    for (const k of [-0.6, -0.2, 0.2, 0.62]) pen.line(distinct(wool[0], [look.pale, look.ink]), rx * 0.06, [k * rx, ry * (0.62 - k * k * 0.3) - rx * 0.1], [k * rx, ry * (0.62 - k * k * 0.3) + rx * 0.1]);
  },
  // All out, and proud of it
  (scene) => openTop(scene, -0.2, () => {
    const { pen, egg, hide } = scene;
    const { rx, ry } = egg;
    for (const s of [-1, 1]) pen.poly(hide.trim, [[s * rx * 0.26, -ry * 0.1], [s * rx * 0.86, -ry * 0.56], [s * rx * 0.8, -ry * 0.22], [s * rx * 0.96, -ry * 0.04], [s * rx * 0.5, ry * 0.08]]);
    pen.blob(hide.main, [[0, -ry * 0.44], [rx * 0.36, -ry * 0.1], [rx * 0.4, ry * 0.36], [0, ry * 0.5], [-rx * 0.4, ry * 0.36], [-rx * 0.36, -ry * 0.1]]);
    pen.ball(hide.belly, 0, ry * 0.12, rx * 0.24, ry * 0.3, 0, 0);
    for (const y of [-0.04, 0.08, 0.2]) pen.line(deep(pen.look, hide.belly, 0.2), rx * 0.03, [-rx * 0.18, ry * y], [rx * 0.18, ry * y]);
    pen.at(0, -ry * 0.6, rx * 0.5, (head) => babyHead(head, hide, 'happy'));
    for (const s of [-1, 1]) pen.limb(hide.main, [[s * rx * 0.3, -ry * 0.12], [s * rx * 0.56, -ry * 0.34], [s * rx * 0.62, -ry * 0.64]], [rx * 0.1, rx * 0.08, rx * 0.09]);
  }),
];

// ── The mother ─────────

const BODY: readonly Dot[] = [[0.62, 0.7], [0.18, 0.94], [-0.42, 0.9], [-0.96, 0.52], [-1.12, -0.08], [-0.82, -0.62], [-0.24, -0.88], [0.36, -0.9], [0.84, -0.74], [1.02, -0.44]];
const BULK = [0.02, 0.07, 0.12, 0.19, 0.25, 0.24, 0.19, 0.15, 0.13, 0.12];

function drawMother(pen: Pen, hide: Hide, glasses: string, bead: readonly string[], wood: string, shade: string) {
  const { look } = pen;
  const { main, belly, trim, dark } = hide;
  // Shadow on the eggs
  pen.limb(shade, BODY.map(([x, y]): Dot => [x + 0.05, y + 0.08]), BULK.map((w) => w * 1.12), 0);
  // The wing spreads behind her back
  const root: Dot = [-0.86, -0.5];
  const tips: readonly Dot[] = [[-1.92, -0.12], [-1.94, -0.74], [-1.56, -1.24], [-0.9, -1.42], [-0.26, -1.28]];
  const skin = lerpColor(trim, main, 0.1);
  pen.form(skin, (c) => {
    c.moveTo(-0.98, 0.12);
    c.quadraticCurveTo(-1.4, -0.1, ...tips[0]);
    for (let i = 1; i < tips.length; i++) {
      const [mx, my] = between(tips[i - 1], tips[i], 0.5);
      c.quadraticCurveTo(...between([mx, my], root, 0.3), ...tips[i]);
    }
    c.quadraticCurveTo(-0.5, -1.0, -0.4, -0.7);
    c.closePath();
  }, 0.02);
  for (const [i, tip] of tips.entries()) {
    pen.limb(main, [root, [mix(root[0], tip[0], 0.55) + (i - 2) * 0.02, mix(root[1], tip[1], 0.55) - 0.07], tip], [0.06, 0.042, 0.014], 0.02);
    if (i < 4) pen.curve(withAlpha(dark, 0.3), 0.012, [between(root, between(tip, tips[i + 1], 0.5), 0.35), between(root, between(tip, tips[i + 1], 0.5), 0.66)]);
  }
  pen.poly(belly, [[-1.0, -0.62], [-1.16, -0.84], [-0.88, -0.74]], 0.014);
  // The far hand holds the counting frame
  pen.limb(deep(look, main, 0.16), [[-0.1, -0.78], [-0.04, -0.52], [0.16, -0.42]], [0.1, 0.07, 0.055], 0.02);
  // Plates along the back
  const spots = sampleLimb(BODY, BULK, 8);
  const outward = spots.map(([x, y], i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]) - Math.PI / 2;
    return { x, y, turn };
  });
  for (let i = 5; i < spots.length - 3; i += 4) {
    const { x, y, turn } = outward[i];
    const w = spots[i][2];
    pen.at(...polar(w * 0.86, turn, x, y), 0.06 + w * 0.42, (p) => p.poly(trim, [[-0.62, 0.1], [-0.3, -0.7], [0, -1], [0.62, 0.1]], 0.014 / (0.06 + w * 0.42)), turn + Math.PI / 2);
  }
  // The end of the tail
  pen.blob(trim, [[0.56, 0.72], [0.66, 0.52], [0.92, 0.5], [0.84, 0.66], [0.94, 0.8], [0.7, 0.8]], 0.02);
  pen.limb(main, BODY, BULK, 0.022);
  // Belly on the inner side, scales on the back
  pen.form(belly, (c) => {
    for (let i = 2; i < spots.length; i++) c.lineTo(...polar(-spots[i][2] * 0.98, outward[i].turn, spots[i][0], spots[i][1]));
    for (let i = spots.length - 1; i >= 2; i--) c.lineTo(...polar(-spots[i][2] * 0.4, outward[i].turn, spots[i][0], spots[i][1]));
    c.closePath();
  }, 0);
  if (pen.pixel > 60) {
    for (let i = 4; i < spots.length - 1; i += 2) pen.line(deep(look, belly, 0.28), 0.011, polar(-spots[i][2] * 0.96, outward[i].turn, spots[i][0], spots[i][1]), polar(-spots[i][2] * 0.42, outward[i].turn, spots[i][0], spots[i][1]));
    const mark = lerpColor(main, dark, 0.34);
    for (let i = 14; i < spots.length - 4; i += 2) for (const k of i % 4 ? [0.02, 0.62] : [0.34]) pen.arc(mark, 0.014, ...polar(spots[i][2] * k, outward[i].turn, spots[i][0], spots[i][1]), spots[i][2] * 0.2, outward[i].turn + 0.3, outward[i].turn + Math.PI - 0.3);
  }
  // Hind leg
  pen.blob(main, [[-1.2, 0.2], [-0.92, 0.08], [-0.66, 0.3], [-0.7, 0.62], [-1.0, 0.72], [-1.22, 0.5]], 0.02);
  pen.limb(main, [[-0.88, 0.58], [-0.62, 0.7], [-0.46, 0.66]], [0.11, 0.09, 0.08], 0.02);
  for (const [dx, dy] of [[0.03, -0.06], [0.07, 0.0], [0.03, 0.06]]) pen.limb(belly, [[-0.44 + dx * 0.4, 0.66 + dy], [-0.37 + dx, 0.66 + dy * 1.1]], [0.03, 0.008], 0.014);
  // The counting frame
  pen.at(0.26, -0.36, 1, (frame) => {
    for (const s of [-1, 1]) frame.box(wood, s * 0.17 - 0.018, -0.15, 0.036, 0.34, 0.01, 0.014);
    for (const [i, y] of [-0.1, -0.01, 0.08, 0.16].entries()) {
      frame.line(dark, 0.01, [-0.16, y], [0.16, y]);
      for (let k = 0; k < 5; k++) frame.ball(bead[i % bead.length], k < (i * 2 + 1) % 5 ? -0.13 + k * 0.045 : 0.13 - (4 - k) * 0.045, y, 0.021, 0.028, 0, 0.008);
    }
  }, -0.12);
  for (const [x, y] of [[0.1, -0.44], [0.12, -0.38], [0.11, -0.32]]) pen.limb(main, [[x - 0.03, y], [x + 0.05, y + 0.01]], [0.026, 0.02], 0.014);
  // The near hand points at an egg
  pen.limb(main, [[0.3, -0.74], [0.5, -0.48], [0.52, -0.16]], [0.12, 0.085, 0.066], 0.02);
  for (const [dx, dy, l] of [[-0.05, 0.03, 0.05], [0.0, 0.05, 0.15], [0.05, 0.03, 0.05]]) pen.limb(main, [[0.52 + dx * 0.6, -0.12], [0.52 + dx, -0.12 + dy + l]], [0.034, 0.024], 0.016);
  pen.limb(belly, [[0.52, 0.06], [0.52, 0.12]], [0.02, 0.006], 0.012);
  // Head, bent over the clutch
  pen.at(1.02, -0.36, 0.44, (h) => {
    const rim = 0.045;
    for (const [x, y, l] of [[0.3, -0.42, 1], [0.06, -0.5, 0.9]]) h.limb(belly, [[x, y], [x + 0.24 * l, y - 0.36 * l], [x + 0.62 * l, y - 0.44 * l]], [0.1, 0.075, 0.02], rim);
    h.blob(trim, [[0.36, -0.2], [0.84, -0.4], [0.72, -0.12], [0.86, 0.1], [0.36, 0.12]], rim);
    h.blob(main, [[0.46, -0.2], [0.2, -0.56], [-0.2, -0.52], [-0.42, -0.2], [-0.84, -0.1], [-1.14, 0.1], [-1.1, 0.36], [-0.66, 0.44], [-0.1, 0.42], [0.36, 0.3]], rim);
    h.blob(belly, [[-1.06, 0.34], [-0.66, 0.42], [-0.1, 0.4], [0.3, 0.28], [0.0, 0.54], [-0.6, 0.62]], rim);
    h.curve(dark, 0.045, [[-1.12, 0.24], [-0.7, 0.38], [-0.24, 0.36], [0.08, 0.16], [0.1, 0.06]]);
    h.disc(withAlpha(trim, 0.55), 0.08, 0.02, 0.15, 0.1);
    for (const y of [0.04, 0.1]) h.disc(dark, -1.0 + (y - 0.04) * 1.6, y, 0.035, 0.05);
    // Half shut eyes, because she counts
    const eye = (c: Ctx) => c.ellipse(-0.12, -0.2, 0.17, 0.19, 0, 0, TAU);
    h.form(look.pale, eye, 0.04);
    h.clip(eye, () => {
      h.disc(dark, -0.16, -0.12, 0.1, 0.12);
      h.disc(look.pale, -0.2, -0.17, 0.035);
      h.form(light(look, main, 0.2), (c) => {
        c.rect(-0.4, -0.5, 0.6, 0.24);
        c.ellipse(-0.12, -0.28, 0.22, 0.04, 0.16, 0, TAU);
      }, 0);
    });
    h.curve(dark, 0.035, [[-0.28, -0.29], [-0.12, -0.24], [0.04, -0.22]]);
    for (const [x, y] of [[0.03, -0.25], [-0.02, -0.23]]) h.curve(dark, 0.026, [[x, y], [x + 0.08, y - 0.02], [x + 0.12, y - 0.08]]);
    h.curve(dark, 0.035, [[-0.38, -0.5], [-0.22, -0.57], [-0.04, -0.47]]);
    // Reading glasses, far down the nose
    h.form(withAlpha(glasses, 0.3), (c) => c.ellipse(-0.52, 0.0, 0.19, 0.16, -0.2, 0, TAU), 0);
    h.stroke(glasses, 0.045, (c) => c.ellipse(-0.52, 0.0, 0.19, 0.16, -0.2, 0, TAU));
    h.line(glasses, 0.04, [-0.34, -0.04], [0.16, -0.1]);
  }, -0.18, false, 0.045);
}

// scheme-mode: semantic — bg tints the cave, foregrounds for shells, dragons and the glow between the eggs
export const dragonEggClutch: PatternGenerator = {
  name: 'dragon-egg-clutch',
  displayName: 'Dragon Egg Clutch',
  description:
    'A warm cave full of tightly packed dragon eggs in scales, speckles and stripes: an eye looks out of a crack, a kettle boils on a hot shell, a small knight knits a cover and the mother counts everything for the third time.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const eggSize = getParam(options, paramDefs, 'eggSize');
    const shells = getParam(options, paramDefs, 'shells');
    const hatching = getParam(options, paramDefs, 'hatching');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4, 84);
    const [slideX, slideY, firstShell, firstHue, firstMoment, motherRoll] = rolls(forkRand(rand), 6);
    const eggAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const motherAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // Colours
    const flat = (level: number) => toned(look, look.brights[0], level);
    const glow = single ? flat(night ? 0.36 : 0.94) : lerpColor(near(look, 40, 0.8), near(look, 18, 0.6), 0.25);
    const ember = single ? flat(night ? 0.16 : 0.74) : lerpColor(near(look, 14, 0.42), ink, 0.25);
    const cave = lerpColor(ink, single ? look.brights[0] : near(look, 14, 0.3), night ? 0.3 : 0.24);
    const palette = single ? (night ? [0.9, 0.5, 0.74, 0.62, 0.36] : [0.5, 0.2, 0.64, 0.34, 0.1]).map(flat) : look.brights;
    const inside = lerpColor(cave, ember, 0.4);
    const steam = lerpColor(pale, glow, 0.12);
    const steel = lerpColor(lerpColor(ink, pale, 0.62), single ? pale : near(look, 212, 0.6), 0.24);

    // Light glows in the gaps, brighter here and darker there
    pen.flat(ember, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const lamp = 1.15;
    for (let j = Math.floor(-halfY / lamp) - 1; j * lamp < halfY + lamp; j++) for (let i = Math.floor(-halfX / lamp) - 1; i * lamp < halfX + lamp; i++) {
      const [dx, dy, r] = rolls(eggAt(i, j, 7), 3);
      const [x, y, reach] = [(i + dx) * lamp, (j + dy) * lamp, 0.6 + r * 0.5];
      const shine = ctx.createRadialGradient(x, y, 0, x, y, reach);
      shine.addColorStop(0, glow);
      shine.addColorStop(0.5, withAlpha(glow, 0.65));
      shine.addColorStop(1, withAlpha(glow, 0));
      pen.disc(shine, x, y, reach);
    }

    // Centres on a loose grid
    const [stepX, stepY] = [0.5 * eggSize, 0.53 * eggSize];
    const [offX, offY] = [(slideX - 0.5) * stepX, (slideY - 0.5) * stepY];
    const known = new Map<string, Dot>();
    const centre = (col: number, row: number): Dot => {
      const key = `${col},${row}`;
      const found = known.get(key);
      if (found) return found;
      const [dx, dy] = rolls(eggAt(col, row, 0), 2);
      const at: Dot = [offX + (col + (wrap(row, 2) ? 0.5 : 0) + (dx - 0.5) * 0.34) * stepX, offY + (row + (dy - 0.5) * 0.3) * stepY];
      known.set(key, at);
      return at;
    };
    const kinds = Math.round(mix(2, SHELLS.length, shells));
    const wool = palette.map((color) => toned(look, color, 0.56));
    const eggs: { egg: Egg; col: number; row: number }[] = [];
    for (let row = Math.floor((-halfY - offY) / stepY) - 1; row <= Math.ceil((halfY - offY) / stepY) + 2; row++) for (let col = Math.floor((-halfX - offX) / stepX) - 2; col <= Math.ceil((halfX - offX) / stepX) + 1; col++) {
      const at = centre(col, row);
      if (Math.abs(at[0]) > halfX + 0.9 * eggSize || Math.abs(at[1]) > halfY + 0.9 * eggSize) continue;
      const neighbours: Dot[] = [];
      for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) if (i || j) neighbours.push(centre(col + i, row + j));
      const [, , lean] = rolls(eggAt(col, row, 0), 3);
      eggs.push({ egg: pressedEgg(at, neighbours, 0.62 * eggSize, 0.032, (lean - 0.5) * 0.7), col, row });
    }
    const paint = ({ col, row }: { col: number; row: number }) => {
      const own = rolls(eggAt(col, row, 1), 9);
      const index = wrap(col + row * 2 + Math.floor(firstHue * 9), palette.length);
      const base = single ? palette[index] : toned(look, palette[index], 0.5 + own[0] * 0.24);
      const mark = distinct(base, [single ? (night ? ink : pale) : lerpColor(palette[wrap(index + 1 + Math.floor(own[1] * 3), palette.length)], own[2] < 0.5 ? pale : ink, 0.24), lerpColor(base, ink, 0.6), lerpColor(base, pale, 0.7)], 85);
      return { own, base, mark, soft: lerpColor(base, own[3] < 0.5 ? pale : mark, own[3] < 0.5 ? 0.42 : 0.4), index };
    };
    for (const item of eggs) {
      const { egg, col, row } = item;
      if (Math.abs(egg.x) > halfX + egg.rx * 1.4 || Math.abs(egg.y) > halfY + egg.ry * 1.4) continue;
      const { own, base, mark, soft } = paint(item);
      const kind = wrap(wrap(col * 3 + row * 5, 13) % kinds + Math.floor(firstShell * SHELLS.length), SHELLS.length);
      pen.at(egg.x, egg.y, 1, (p) => drawEgg(p, egg, kind, base, mark, soft, glow, own));
    }

    // Where the mothers lie
    const [wide, high] = [4.3, 2.75];
    const [mx, my] = [(motherRoll - 0.5) * 1.6 + 0.2, (slideY - 0.5) * 0.7 + 0.06];
    const mothers: { x: number; y: number; flip: boolean; hue: number }[] = [];
    for (let row = Math.floor((-halfY - my) / high) - 1; row <= Math.ceil((halfY - my) / high) + 1; row++) for (let col = Math.floor((-halfX - mx) / wide) - 2; col <= Math.ceil((halfX - mx) / wide) + 1; col++) {
      const [flip, hue, dy] = rolls(motherAt(col, row), 3);
      mothers.push({ x: mx + (col + (wrap(row, 2) ? 0.5 : 0)) * wide, y: my + row * high + (dy - 0.5) * 0.2, flip: flip < 0.5, hue });
    }
    for (const item of eggs) {
      const { egg, col, row } = item;
      if (Math.abs(egg.x) > halfX + egg.rx * 2.5 || egg.y > halfY + egg.ry * 4 || egg.y < -halfY - egg.ry * 2.5) continue;
      const roll = eggAt(col, row, 2)();
      const covered = mothers.some(({ x, y, flip }) => {
        const [dx, dy] = [(egg.x - x) * (flip ? -1 : 1), egg.y - y];
        return Math.abs(dx) < 1.45 && Math.abs(dy) < 1.15 && (dx / 0.86) ** 2 + (dy / 0.56) ** 2 > 1;
      });
      if (covered || roll > 0.16 + hatching * 0.6) continue;
      const { own, base, index } = paint(item);
      const main = distinct(base, [toned(look, palette[wrap(index + 2 + Math.floor(own[4] * 2), palette.length)], 0.52), ...palette], 80);
      const hide: Hide = { main, belly: lerpColor(main, pale, 0.68), trim: distinct(main, [toned(look, palette[wrap(index + 4, palette.length)], 0.6), ...palette, pale], 80), dark: ink };
      const moment = MOMENTS[wrap(col * 5 + row * 7 + Math.floor(firstMoment * MOMENTS.length), MOMENTS.length)];
      pen.at(egg.x, egg.y, 1, (p) => moment({
        pen: p,
        look,
        egg,
        hide,
        shell: base,
        inside,
        glow,
        steam,
        steel,
        own,
        wool: [wool[wrap(index + 3, wool.length)], wool[wrap(index + 1, wool.length)]],
        crowd: crowdAt(col, row),
      }));
    }
    for (const { x, y, flip, hue } of mothers) {
      if (Math.abs(x) > halfX + 2 || Math.abs(y) > halfY + 1.5) continue;
      const main = single ? flat(night ? 0.62 : 0.4) : lerpColor(near(look, hue < 0.4 ? 150 : hue < 0.7 ? 345 : 215, 0.46), ink, 0.04);
      const hide: Hide = { main, belly: lerpColor(pale, single ? look.brights[0] : near(look, 42, 0.76), 0.24), trim: distinct(main, [single ? flat(night ? 0.34 : 0.74) : near(look, hue < 0.4 ? 14 : 42, 0.54), ...palette], 80), dark: ink };
      pen.at(x, y, 1, (p) => drawMother(p, hide, distinct(main, [near(look, 46, 0.76), pale, ink], 110), wool, lerpColor(single ? flat(0.4) : near(look, 26, 0.46), ink, 0.1), withAlpha(ink, 0.34)), 0, flip);
    }
    ctx.restore();
  },
};
