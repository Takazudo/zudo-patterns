import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'coatSize', label: 'Coat Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stitching', label: 'Stitching', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'tailors', label: 'Tailors (few to many)', min: 0.35, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

// ── Cloth ─────────

interface Room {
  look: Look;
  line: string;
  /** Strong colours, never empty */
  paints: string[];
  cream: string;
  gold: string;
  red: string;
  green: string;
  wood: string;
  steel: string;
  sea: string;
  /** The one thread that runs through all of it */
  thread: string;
}

/** Keeps a colour of the palette as it is, unless it is very dark or very pale */
function vivid(look: Look, color: string): string {
  const level = Math.log(lightness(color) / lightness(look.ink)) / Math.max(0.05, Math.log(lightness(look.pale) / lightness(look.ink)));
  return level < 0.34 ? toned(look, color, 0.36) : level > 0.76 ? toned(look, color, 0.7) : color;
}

type Weave = 'herringbone' | 'hound' | 'plaid' | 'pin' | 'cord' | 'knit' | 'dots' | 'basket';
const WEAVES: readonly Weave[] = ['herringbone', 'plaid', 'cord', 'hound', 'knit', 'pin', 'basket', 'dots'];

/** Fills the current clip with a weave, tone on tone, so that people stay clear in front of it. */
function weaveCloth(pen: Pen, kind: Weave, color: string, [x0, y0, x1, y1]: Area, size = 1) {
  const { ctx, look, pixel } = pen;
  const dark = lerpColor(color, look.ink, 0.2);
  const pale = lerpColor(color, look.pale, 0.2);
  const cell = (base: number) => Math.max(base * size, 7 / pixel);
  let paint = () => {};
  // Many small paths are far faster than a long one
  const each = (step: number, draw: (x: number, y: number, i: number, j: number) => void, stepY = step) => {
    let count = 0;
    for (let j = Math.floor(y0 / stepY); j * stepY <= y1; j++) for (let i = Math.floor(x0 / step); i * step <= x1; i++) {
      draw(i * step, j * stepY, i, j);
      if (++count % 40) continue;
      paint();
      ctx.beginPath();
    }
  };
  const lines = (tone: string, width: number, draw: () => void) => {
    ctx.strokeStyle = tone;
    ctx.lineWidth = Math.max(width, 0.7 / pixel);
    ctx.lineCap = 'butt';
    paint = () => ctx.stroke();
    ctx.beginPath();
    draw();
    paint();
  };
  const fills = (tone: string, draw: () => void) => {
    ctx.fillStyle = tone;
    paint = () => ctx.fill();
    ctx.beginPath();
    draw();
    paint();
  };
  if (kind === 'herringbone') {
    const s = cell(0.075);
    lines(dark, s * 0.2, () => each(s, (x, y, i) => {
      const up = wrap(i, 2) ? 1 : -1;
      ctx.moveTo(x, y);
      ctx.lineTo(x + s, y + up * s * 0.62);
    }, s * 0.5));
    lines(pale, s * 0.08, () => each(s, (x) => {
      ctx.moveTo(x, y0);
      ctx.lineTo(x, y1);
    }, y1 - y0));
  } else if (kind === 'hound') {
    const s = cell(0.1);
    fills(dark, () => each(s, (x, y) => {
      const h = s / 4;
      for (const [k, [a, b]] of [[0, 0], [0.5, 0], [1, -0.5], [2, -0.5], [1.5, 0], [2, 0], [2, 1], [3, 0], [3, 0.5], [2, 1.5], [2, 2], [1.5, 2], [1, 2.5], [1, 3], [0.5, 3], [1, 2.5], [1, 2], [0, 2], [-0.5, 2.5], [-0.5, 1.5], [0, 1]].entries()) ctx[k ? 'lineTo' : 'moveTo'](x + a * h, y + b * h);
      ctx.closePath();
    }));
  } else if (kind === 'plaid') {
    const s = cell(0.34);
    for (const [at, wide, tone, alpha] of [[0, 0.3, dark, 0.55], [0.5, 0.08, pale, 0.8], [0.66, 0.04, pale, 0.7], [0.36, 0.04, dark, 0.8]] as const) {
      fills(withAlpha(tone, alpha), () => {
        for (let i = Math.floor(x0 / s); i * s <= x1; i++) ctx.rect((i + at) * s, y0, wide * s, y1 - y0);
      });
      fills(withAlpha(tone, alpha), () => {
        for (let j = Math.floor(y0 / s); j * s <= y1; j++) ctx.rect(x0, (j + at) * s, x1 - x0, wide * s);
      });
    }
  } else if (kind === 'pin') {
    const s = cell(0.1);
    lines(lerpColor(color, look.pale, 0.42), s * 0.1, () => each(s, (x) => {
      ctx.moveTo(x, y0);
      ctx.lineTo(x, y1);
    }, y1 - y0 + 1));
  } else if (kind === 'cord') {
    const s = cell(0.07);
    lines(dark, s * 0.34, () => each(s, (x) => {
      ctx.moveTo(x, y0);
      ctx.lineTo(x, y1);
    }, y1 - y0 + 1));
    lines(pale, s * 0.12, () => each(s, (x) => {
      ctx.moveTo(x + s * 0.4, y0);
      ctx.lineTo(x + s * 0.4, y1);
    }, y1 - y0 + 1));
  } else if (kind === 'knit') {
    const s = cell(0.085);
    fills(dark, () => each(s, (x, y) => {
      for (const side of [-1, 1]) {
        ctx.moveTo(x + side * s * 0.23, y);
        ctx.ellipse(x + side * s * 0.23, y, s * 0.29, s * 0.14, side * -0.95, 0, TAU);
      }
    }, s * 0.62));
    fills(pale, () => each(s, (x, y) => {
      for (const side of [-1, 1]) {
        ctx.moveTo(x + side * s * 0.23, y);
        ctx.ellipse(x + side * s * 0.23, y - s * 0.03, s * 0.16, s * 0.045, side * -0.95, 0, TAU);
      }
    }, s * 0.62));
  } else if (kind === 'dots') {
    const s = cell(0.13);
    fills(lerpColor(color, look.pale, 0.4), () => each(s, (x, y, _, j) => {
      const cx = x + (wrap(j, 2) ? s / 2 : 0);
      ctx.moveTo(cx + s * 0.16, y);
      ctx.arc(cx, y, s * 0.16, 0, TAU);
    }, s * 0.62));
  } else {
    const s = cell(0.09);
    lines(dark, s * 0.13, () => each(s, (x, y, i, j) => {
      for (const k of [0.2, 0.5, 0.8]) if (wrap(i + j, 2)) {
        ctx.moveTo(x + s * 0.06, y + k * s);
        ctx.lineTo(x + s * 0.94, y + k * s);
      } else {
        ctx.moveTo(x + k * s, y + s * 0.06);
        ctx.lineTo(x + k * s, y + s * 0.94);
      }
    }));
  }
}

/** A row of stitches along a smooth line. The stitches are counted from `start`, a distance along the line. */
function stitches(pen: Pen, color: string, points: readonly Dot[], long = 0.055, width = 0.016, start = 0) {
  const { ctx, look } = pen;
  ctx.save();
  for (const [tone, w, extra] of [[deep(look, color, 0.6), width + 0.012, 0.008], [color, width, 0]] as const) {
    ctx.setLineDash([long + extra, long * 0.75 - extra]);
    ctx.lineDashOffset = extra / 2 - start;
    pen.curve(tone, w, points);
  }
  ctx.restore();
}

/** A piece of cloth with its weave, an edge that is turned over and a soft shadow */
function piece(pen: Pen, color: string, weave: Weave, trace: (c: Ctx) => void, area: Area, turn = 0) {
  const { ctx, look } = pen;
  ctx.save();
  ctx.translate(0.03, 0.045);
  pen.form(withAlpha(look.ink, 0.28), trace, 0);
  ctx.restore();
  pen.form(color, trace, 0.022);
  pen.clip(trace, () => {
    ctx.rotate(turn);
    weaveCloth(pen, weave, color, area);
  });
}

// ── Tools as large as trees ─────────

function needle(pen: Pen, room: Room, x: number, y: number, long: number, turn: number) {
  const { look, line, steel } = room;
  pen.at(x, y, 1, (p) => {
    p.form(steel, (c) => {
      c.moveTo(-long / 2, 0);
      c.quadraticCurveTo(-long / 2 + 0.01, -0.03, -long / 2 + 0.08, -0.03);
      c.lineTo(long * 0.2, -0.021);
      c.lineTo(long / 2, 0);
      c.lineTo(long * 0.2, 0.021);
      c.lineTo(-long / 2 + 0.08, 0.03);
      c.quadraticCurveTo(-long / 2 + 0.01, 0.03, -long / 2, 0);
    }, 0.018);
    p.line(look.pale, 0.012, [-long / 2 + 0.2, -0.01], [long * 0.24, -0.007]);
    p.box(line, -long / 2 + 0.035, -0.011, 0.1, 0.022, 0.011, 0);
  }, turn);
}

function pin(pen: Pen, room: Room, x: number, y: number, long: number, turn: number, color: string) {
  pen.at(x, y, 1, (p) => {
    p.line(room.line, 0.022, [0, 0], [0, -long]);
    p.line(room.steel, 0.011, [0, 0], [0, -long]);
    p.ball(color, 0, -long, 0.038, 0.038, 0, 0.014);
    p.disc(room.look.pale, -0.012, -long - 0.012, 0.01);
  }, turn);
}

function spool(pen: Pen, room: Room, x: number, y: number, size: number, color: string, turn = 0) {
  const { wood, look } = room;
  pen.at(x, y, size, (p) => {
    p.box(color, -0.13, -0.33, 0.26, 0.28, 0.03, 0.026);
    for (let i = 0; i < 6; i++) p.line(deep(look, color, 0.3), 0.014, [-0.125, -0.085 - i * 0.043], [0.125, -0.105 - i * 0.043]);
    p.box(wood, -0.18, -0.06, 0.36, 0.06, 0.02, 0.026);
    p.box(wood, -0.18, -0.39, 0.36, 0.06, 0.02, 0.026);
    p.disc(room.line, 0, -0.36, 0.04, 0.012);
  }, turn);
}

function button(pen: Pen, room: Room, x: number, y: number, r: number, color: string, flat = 1, sewn?: string) {
  const { look } = room;
  pen.at(x, y, 1, (p) => {
    p.disc(withAlpha(look.ink, 0.26), 0.03, 0.05 * flat + 0.02, r, r * flat);
    p.ball(deep(look, color, 0.3), 0, 0.045 * (1.2 - flat) + 0.012, r, r * flat, 0, 0.02);
    p.ball(color, 0, 0, r, r * flat, 0, 0.02);
    p.stroke(deep(look, color, 0.28), 0.018, (c) => c.ellipse(0, 0, r * 0.74, r * 0.74 * flat, 0, 0, TAU));
    p.stroke(lerpColor(color, look.pale, 0.5), 0.016, (c) => c.ellipse(0, 0, r * 0.87, r * 0.87 * flat, 0, 3.5, 4.9));
    const hole = r * 0.24;
    for (const a of [-1, 1]) for (const b of [-1, 1]) p.ball(look.ink, a * hole, b * hole * flat, r * 0.095, r * 0.095 * flat, 0, 0.008);
    if (sewn) for (const s of [-1, 1]) for (const [w, tone] of [[0.04, deep(look, sewn, 0.6)], [0.024, sewn]] as const) p.line(tone, w, [-hole, -s * hole * flat], [hole, s * hole * flat]);
  });
}

function ladder(pen: Pen, room: Room, from: Dot, to: Dot, wide = 0.075) {
  const turn = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const long = Math.hypot(to[1] - from[1], to[0] - from[0]);
  pen.at(from[0], from[1], 1, (p) => {
    const steps = Math.round(long / 0.065);
    for (const [w, tone] of [[0.03, room.line], [0.016, light(room.look, room.wood, 0.25)]] as const) {
      for (let i = 1; i < steps; i++) p.line(tone, w * 0.8, [(i / steps) * long, -wide / 2], [(i / steps) * long, wide / 2]);
      for (const s of [-1, 1]) p.line(tone, w, [0, (s * wide) / 2], [long, (s * wide) / 2]);
    }
  }, turn);
}

/** Tailor's chalk */
const chalk = (pen: Pen, room: Room, x: number, y: number, size: number, turn: number) => pen.at(x, y, size, (p) => {
  const body = lerpColor(room.sea, room.look.pale, 0.6);
  p.blob(body, [[-0.17, 0.02], [-0.1, -0.1], [0.1, -0.1], [0.17, 0.02], [0.1, 0.07], [-0.1, 0.07]], 0.024);
  p.line(lerpColor(body, room.line, 0.35), 0.016, [-0.08, -0.03], [0.08, -0.03]);
}, turn);

/** Yellow tape with marks and no numbers, along a smooth line */
function tape(pen: Pen, room: Room, points: readonly Dot[], wide: number) {
  const { gold, line, look } = room;
  const spots = sampleLimb(points, [1], 14);
  pen.curve(line, wide + 0.024, points);
  const color = lerpColor(gold, look.pale, 0.25);
  pen.ctx.lineCap = 'butt';
  pen.curve(color, wide, points);
  let run = 0;
  let count = 0;
  const gap = Math.max(0.03, 5 / pen.pixel);
  for (let i = 1; i < spots.length - 1; i++) {
    const [[x0, y0], [x, y]] = [spots[i - 1], spots[i]];
    run += Math.hypot(x - x0, y - y0);
    if (run < gap) continue;
    run = 0;
    const turn = Math.atan2(y - y0, x - x0);
    const share = count % 5 === 0 ? 0.62 : 0.34;
    count++;
    const [nx, ny] = [Math.sin(turn), -Math.cos(turn)];
    pen.line(line, 0.008, [x + nx * wide * 0.5, y + ny * wide * 0.5], [x + nx * wide * (0.5 - share), y + ny * wide * (0.5 - share)]);
  }
}

// ── The crew ─────────

const POSES = {
  carry: { hip: [0, -0.46], neck: [0.03, -0.77], hands: [[-0.1, -0.86], [0.14, -0.88]], feet: [[-0.16, -0.02], [0.14, 0]] },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.3, -0.92]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.98], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.14, -0.6], [0.2, -0.64]], feet: [[-0.07, 0], [0.07, 0]] },
  pull: { hip: [-0.12, -0.38], neck: [-0.3, -0.62], hands: [[0.06, -0.52], [0.0, -0.5]], feet: [[0.12, 0], [0.04, 0]], mood: 'shut' },
  push: { hip: [-0.06, -0.4], neck: [0.14, -0.66], hands: [[0.38, -0.58], [0.38, -0.46]], feet: [[-0.34, -0.02], [-0.02, 0]], mood: 'puff' },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.2, -0.98], [0.22, -0.72]], feet: [[0.1, -0.18], [-0.02, 0]] },
  ski: { hip: [-0.14, -0.3], neck: [0.06, -0.56], hands: [[-0.1, -0.44], [0.24, -0.46]], feet: [[-0.06, -0.02], [0.06, 0]], legs: [-1, -1], mood: 'laugh' },
  sit: { hip: [0, -0.06], neck: [-0.02, -0.39], hands: [[0.16, -0.14], [0.2, -0.3]], feet: [[0.32, 0.1], [0.36, 0.06]], mood: 'smile' },
  sleep: { hip: [0, -0.06], neck: [-0.05, -0.38], hands: [[0.1, -0.1], [0.12, -0.12]], feet: [[0.38, -0.02], [0.4, 0]], mood: 'sleep', nod: 0.35 },
  kneel: { hip: [-0.06, -0.26], neck: [0.06, -0.55], hands: [[0.26, -0.2], [0.28, -0.12]], feet: [[-0.3, -0.03], [0.1, 0]], legs: [-1, -1], mood: 'smile' },
  balance: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.34, -0.8], [0.34, -0.82]], feet: [[-0.05, 0], [0.06, 0]], face: 0, mood: 'puff' },
  row: { hip: [0, -0.08], neck: [-0.08, -0.4], hands: [[0.2, -0.3], [0.22, -0.26]], feet: [[0.3, -0.02], [0.34, 0]], mood: 'laugh' },
} satisfies Record<string, Pose>;

interface Shop {
  /** Stands in the middle of the part */
  pen: Pen;
  room: Room;
  /** Three cloths that stand out from the one below */
  others: readonly string[];
  weave: number;
  stitching: number;
  /** Places tailor `k`, if it came to work today */
  tailor: (x: number, y: number, k: number, pose: keyof typeof POSES, options?: { mirror?: boolean; size?: number; turn?: number; hat?: Hat; held?: Extras['held'] }) => void;
}

/** A part of the coat. `line` tells how the thread passes, from left to right. */
interface Part {
  line: readonly Dot[];
  base: (shop: Shop) => void;
  crew: (shop: Shop) => void;
}

const SLEEVE = (t: number): Dot => [mix(-0.78, 0.6, t), mix(-0.6, 0.24, t ** 1.25)];

const PARTS: readonly Part[] = [
  { // The needle walks along the seam
    line: [[-0.95, 0.16], [-0.82, 0.02], [-0.7, 0.24], [-0.58, 0.02], [-0.46, 0.24], [-0.34, 0.03], [-0.22, 0.24], [-0.12, 0.02], [-0.02, 0.2], [0.02, -0.06], [-0.3, -0.24], [-0.66, -0.23], [-0.4, -0.3], [-0.02, -0.4], [0.3, -0.42], [0.62, -0.38], [0.95, -0.12]],
    base({ pen, others, room, weave }) {
      const seam = (c: Ctx) => {
        c.moveTo(-1, 0.13);
        c.quadraticCurveTo(-0.3, 0.13, 0.02, 0.13);
        c.bezierCurveTo(0.3, 0.13, 0.5, 0.02, 0.98, -0.06);
      };
      // The second piece of cloth, sewn on as far as the zigzag goes
      piece(pen, others[2], WEAVES[wrap(weave + 3, WEAVES.length)], (c) => {
        seam(c);
        c.bezierCurveTo(1.04, 0.2, 0.98, 0.36, 0.9, 0.5);
        c.quadraticCurveTo(0.2, 0.62, -0.4, 0.54);
        c.quadraticCurveTo(-0.9, 0.56, -1.02, 0.46);
        c.closePath();
      }, [-1.1, -0.2, 1.1, 0.7]);
      pen.stroke(withAlpha(room.look.ink, 0.35), 0.04, seam);
      pen.form(room.look.night ? lerpColor(room.look.ink, others[0], 0.2) : lerpColor(others[0], room.look.ink, 0.5), (c) => {
        c.moveTo(0.02, 0.13);
        c.bezierCurveTo(0.3, 0.12, 0.5, 0.0, 0.98, -0.07);
        c.lineTo(0.98, 0.2);
        c.bezierCurveTo(0.6, 0.18, 0.3, 0.15, 0.02, 0.13);
      }, 0.014);
      pen.stroke(lerpColor(others[0], room.look.pale, 0.3), 0.014, (c) => {
        c.moveTo(0.02, 0.155);
        c.bezierCurveTo(0.3, 0.17, 0.6, 0.2, 0.98, 0.225);
      });
      for (const [x, y, t] of [[0.36, 0.2, 0.3], [0.6, 0.23, 0.2], [0.84, 0.24, 0.35]]) pin(pen, room, x, y + 0.02, 0.24, t, others[1]);
    },
    crew({ pen, room, tailor }) {
      for (const [i, x] of [-0.5, -0.28, -0.06, 0.17, 0.4].entries()) tailor(x, 0.02 - i * 0.012, i, 'carry');
      needle(pen, room, 0.02, -0.232, 1.36, -0.045);
      tailor(0.76, -0.1, 5, 'point', { mirror: true, held: [null, (h) => {
        h.line(room.line, 0.026, [0, 0.03], [0, -0.26]);
        h.poly(room.red, [[0, -0.26], [0.17, -0.2], [0, -0.13]], 0.016);
      }] });
      tailor(0.5, 0.36, 6, 'kneel', { mirror: true });
    },
  },
  { // Camp in the pocket
    line: [[-0.95, -0.12], [-0.8, -0.3], [-0.66, -0.16], [-0.74, 0.0], [-0.6, 0.1], [-0.52, -0.3], [-0.2, -0.47], [0.1, -0.44], [0.4, -0.5], [0.6, -0.3], [0.74, 0.1], [0.95, 0.12]],
    base({ pen, others, room }) {
      const { look, gold } = room;
      const cloth = others[0];
      // The dark opening with the camp inside
      pen.form(lerpColor(look.ink, cloth, 0.3), (c) => {
        c.moveTo(-0.6, 0.04);
        c.quadraticCurveTo(0, -0.42, 0.6, 0.04);
        c.closePath();
      }, 0.02);
      pen.disc(withAlpha(gold, 0.35), 0.12, -0.05, 0.34, 0.16);
    },
    crew({ pen, others, room, weave, stitching, tailor }) {
      const { line, gold, cream, red, wood } = room;
      const cloth = others[0];
      // Tent made of a handkerchief on two pins
      pen.poly(cream, [[-0.46, 0.06], [-0.24, -0.38], [0.02, 0.06]], 0.022);
      for (const k of [0, 1, 2, 3]) pen.line(red, 0.018, [-0.24 + (k - 1.5) * 0.028, -0.32], [-0.24 + (k - 1.5) * 0.13, 0.05]);
      pen.poly(lerpColor(line, red, 0.2), [[-0.31, 0.06], [-0.24, -0.16], [-0.16, 0.06]], 0.014);
      pen.line(room.steel, 0.016, [-0.24, -0.38], [-0.24, -0.46]);
      pen.ball(others[1], -0.24, -0.47, 0.03, 0.03, 0, 0.014);
      tailor(0.2, 0.1, 0, 'sit', { hat: 'bobble', held: [null, (h) => {
        h.line(wood, 0.02, [-0.02, 0.02], [0.24, -0.06]);
        h.ball(cream, 0.26, -0.07, 0.05, 0.04, 0, 0.014);
      }] });
      tailor(0.52, 0.12, 1, 'sit', { mirror: true });
      // A lantern as a fire
      pen.disc(withAlpha(gold, 0.4), 0.36, -0.06, 0.12);
      pen.box(gold, 0.335, -0.1, 0.05, 0.075, 0.01, 0.012);
      pen.arc(line, 0.01, 0.36, -0.1, 0.022, Math.PI, TAU);
      pen.box(line, 0.325, -0.03, 0.07, 0.016, 0.004, 0);
      // The pocket itself hides their legs
      const front = (c: Ctx) => {
        c.moveTo(-0.62, 0.02);
        c.quadraticCurveTo(0, 0.12, 0.62, 0.02);
        c.lineTo(0.62, 0.44);
        c.quadraticCurveTo(0.6, 0.6, 0.44, 0.61);
        c.lineTo(-0.44, 0.61);
        c.quadraticCurveTo(-0.6, 0.6, -0.62, 0.44);
        c.closePath();
      };
      piece(pen, cloth, WEAVES[wrap(weave + 3, WEAVES.length)], front, [-0.7, -0.02, 0.7, 0.65]);
      stitches(pen, room.thread, [[-0.57, 0.1], [0, 0.185], [0.57, 0.1]], 0.05);
      if (stitching > 0.4) stitches(pen, room.thread, [[-0.57, 0.16], [-0.56, 0.42], [-0.42, 0.56], [0.42, 0.56], [0.56, 0.42], [0.57, 0.16]], 0.05);
      ladder(pen, room, [-0.4, 0.62], [-0.3, 0.02]);
      tailor(-0.44, 0.4, 2, 'climb');
    },
  },
  { // Down the sleeve on skis
    line: [[-0.95, 0.16], [-0.86, -0.2], [-0.9, -0.66], [-0.6, -0.74], [-0.2, -0.6], [0.2, -0.46], [0.66, -0.34], [0.8, -0.1], [0.72, 0.26], [0.95, 0.12]],
    base({ pen, others, room, weave, stitching }) {
      const { look } = room;
      const cloth = others[1];
      const trace = (c: Ctx) => {
        c.moveTo(-0.92, -0.62);
        c.bezierCurveTo(-0.7, -0.76, -0.5, -0.5, -0.2, -0.36);
        c.bezierCurveTo(0.1, -0.22, 0.36, -0.04, 0.66, 0.02);
        c.lineTo(0.58, 0.5);
        c.bezierCurveTo(0.2, 0.46, -0.1, 0.34, -0.4, 0.2);
        c.bezierCurveTo(-0.66, 0.06, -0.9, 0.04, -1.0, -0.12);
        c.closePath();
      };
      piece(pen, cloth, WEAVES[wrap(weave + 2, WEAVES.length)], trace, [-1.1, -1, 1.2, 1.2], 0.46);
      pen.clip(trace, () => {
        for (const [a, b] of [[-0.62, 0.02], [-0.3, 0.12], [0.02, 0.24]]) pen.blob(withAlpha(look.ink, 0.2), [[a, b - 0.32], [a + 0.09, b - 0.14], [a + 0.06, b + 0.08], [a - 0.02, b + 0.14], [a + 0.02, b - 0.1]], 0);
        pen.stroke(withAlpha(look.pale, 0.4), 0.05, (c) => {
          c.moveTo(-0.92, -0.56);
          c.bezierCurveTo(-0.7, -0.68, -0.5, -0.42, -0.2, -0.28);
          c.bezierCurveTo(0.1, -0.14, 0.36, 0.02, 0.62, 0.08);
        });
      });
      // Cuff with buttons
      const cuff = (c: Ctx) => {
        c.moveTo(0.4, -0.12);
        c.lineTo(0.74, 0.0);
        c.quadraticCurveTo(0.8, 0.04, 0.78, 0.1);
        c.lineTo(0.68, 0.54);
        c.quadraticCurveTo(0.65, 0.6, 0.58, 0.58);
        c.lineTo(0.28, 0.5);
        c.closePath();
      };
      piece(pen, others[2], WEAVES[wrap(weave + 5, WEAVES.length)], cuff, [0, -0.6, 1.2, 1], 0.26);
      if (stitching > 0.3) stitches(pen, room.thread, [[0.45, -0.05], [0.39, 0.2], [0.33, 0.46]], 0.045);
      for (const [x, y] of [[0.66, 0.12], [0.62, 0.27], [0.58, 0.42]]) button(pen, room, x, y, 0.066, room.cream);
      // The lift: buttons on the thread
      for (const [x, y] of [[-0.46, -0.7], [0.02, -0.53], [0.44, -0.4]]) {
        pen.line(room.line, 0.012, [x, y], [x, y + 0.12]);
        button(pen, room, x, y + 0.13, 0.055, room.gold, 0.4);
      }
    },
    crew({ pen, room, tailor }) {
      const skis = (x: number, y: number, turn: number) => pen.at(x, y, 1, (p) => {
        for (const k of [0, 0.018]) p.limb(room.steel, [[-0.17, k], [0.13, k], [0.19, k - 0.03]], [0.008, 0.01, 0.004], 0.012);
      }, turn);
      for (const [i, t] of [0.18, 0.46, 0.74].entries()) {
        const [x, y] = SLEEVE(t);
        const turn = [0.42, 0.5, 0.34][i];
        skis(x, y + 0.05, turn);
        tailor(x, y + 0.045, i, 'ski', { turn: turn * 0.7, hat: 'bobble', held: [null, (h) => pin(h, room, -0.02, 0.22, 0.4, -0.7, room.red)] });
        for (const k of [0, 1]) pen.curve(withAlpha(room.look.pale, 0.8), 0.012, [[x - 0.22, y - 0.06 + k * 0.05], [x - 0.34, y - 0.13 + k * 0.05], [x - 0.44, y - 0.16 + k * 0.05]]);
      }
      tailor(-0.46, -0.52, 3, 'sit', { size: 0.86 });
      tailor(0.84, 0.44, 4, 'wave');
    },
  },
  { // Out at sea on the silk lining
    line: [[-0.95, 0.12], [-0.8, -0.24], [-0.62, -0.42], [-0.4, -0.28], [-0.5, -0.08], [-0.3, 0.0], [-0.16, -0.1], [-0.1, -0.02], [0.0, 0.08], [0.12, -0.02], [0.3, -0.1], [0.56, -0.3], [0.78, -0.2], [0.95, -0.12]],
    base({ pen, others, room, stitching }) {
      const { look, sea } = room;
      const opening: readonly Dot[] = [[-0.86, -0.1], [-0.6, -0.36], [-0.1, -0.44], [0.46, -0.36], [0.84, -0.08], [0.72, 0.24], [0.2, 0.42], [-0.42, 0.38], [-0.8, 0.16]];
      const trace = (c: Ctx) => traceSmooth(c, opening);
      pen.form(sea, trace, 0.024);
      pen.clip(trace, () => {
        for (let j = 0; j < 9; j++) for (let i = -5; i < 6; i++) {
          const [x, y] = [(i + (j % 2) * 0.5) * 0.19, -0.4 + j * 0.105];
          pen.stroke(lerpColor(sea, j % 3 ? look.pale : look.ink, j % 3 ? 0.4 : 0.25), 0.013, (c) => {
            c.moveTo(x - 0.065, y);
            c.quadraticCurveTo(x - 0.03, y - 0.04, x, y);
            c.quadraticCurveTo(x + 0.03, y + 0.035, x + 0.065, y);
          });
        }
        pen.stroke(withAlpha(look.ink, 0.35), 0.09, (c) => traceSmooth(c, opening.map(([x, y]) => [x + 0.02, y + 0.03] as const)));
      });
      // The turned-back cloth round the opening
      pen.stroke(deep(look, others[1], 0.6), 0.09, trace);
      pen.stroke(others[1], 0.066, trace);
      if (stitching > 0.25) stitches(pen, room.thread, [...opening, opening[0]], 0.05, 0.014);
    },
    crew({ pen, room, tailor, others }) {
      const { look, line, red, gold, cream, steel } = room;
      const foam = (x: number, y: number, r: number) => {
        pen.stroke(look.pale, 0.02, (c) => c.ellipse(x, y, r, r * 0.36, 0, 0.1, Math.PI - 0.1));
        pen.stroke(withAlpha(look.pale, 0.6), 0.014, (c) => c.ellipse(x, y + 0.01, r * 1.18, r * 0.44, 0, 0.35, Math.PI - 0.35));
      };
      // Thimble as a lighthouse
      pen.form(steel, (c) => {
        c.moveTo(0.4, -0.04);
        c.lineTo(0.44, -0.27);
        c.quadraticCurveTo(0.52, -0.36, 0.6, -0.27);
        c.lineTo(0.64, -0.04);
        c.closePath();
      }, 0.02);
      for (let j = 0; j < 3; j++) for (let i = 0; i < 4; i++) pen.disc(deep(look, steel, 0.4), 0.46 + i * 0.04 + (j % 2) * 0.012, -0.24 + j * 0.055, 0.011);
      pen.box(steel, 0.385, -0.05, 0.27, 0.035, 0.015, 0.016);
      // Button with a mast
      button(pen, room, -0.14, 0.12, 0.31, red, 0.36);
      foam(-0.14, 0.17, 0.32);
      pen.line(line, 0.032, [-0.12, 0.1], [-0.12, -0.64]);
      pen.line(steel, 0.016, [-0.12, 0.1], [-0.12, -0.64]);
      pen.ball(gold, -0.12, -0.66, 0.038, 0.038, 0, 0.014);
      const sail = (c: Ctx) => {
        c.moveTo(-0.1, -0.6);
        c.quadraticCurveTo(0.26, -0.44, 0.24, -0.08);
        c.lineTo(-0.1, -0.06);
        c.closePath();
      };
      pen.form(cream, sail, 0.02);
      pen.clip(sail, () => {
        for (let k = 0; k < 4; k++) pen.flat(others[0], -0.2, -0.54 + k * 0.14, 0.6, 0.06);
      });
      tailor(-0.3, 0.12, 0, 'row');
      tailor(0.06, 0.16, 1, 'point');
      button(pen, room, 0.38, 0.24, 0.14, gold, 0.4);
      foam(0.38, 0.27, 0.15);
      tailor(0.36, 0.24, 2, 'balance', { size: 0.85 });
      tailor(-0.72, -0.2, 3, 'wave', { size: 0.9 });
    },
  },
  { // A road of tape, and a chalk line
    line: [[-0.95, -0.12], [-0.8, -0.34], [-0.56, -0.42], [-0.36, -0.24], [-0.5, -0.14], [-0.62, -0.28], [-0.4, -0.44], [0.0, -0.4], [0.3, -0.34], [0.5, -0.46], [0.68, -0.34], [0.95, 0.16]],
    base({ pen, room }) {
      const { look, gold } = room;
      const { ctx } = pen;
      // Chalk line
      ctx.save();
      ctx.setLineDash([0.07, 0.05]);
      pen.curve(look.pale, 0.028, [[-0.9, 0.42], [-0.4, 0.36], [0.1, 0.4], [0.42, 0.34]]);
      ctx.restore();
      tape(pen, room, [[-0.7, 0.22], [-0.44, 0.2], [-0.1, 0.02], [0.22, 0.1], [0.44, 0.0], [0.62, -0.16]], 0.15);
      const color = lerpColor(gold, look.pale, 0.25);
      pen.ball(deep(look, color, 0.2), -0.72, 0.12, 0.21, 0.2, 0, 0.024);
      pen.ball(color, -0.72, 0.08, 0.21, 0.2, 0, 0.02);
      pen.curve(deep(look, color, 0.5), 0.016, Array.from({ length: 26 }, (_, i) => polar(0.02 + i * 0.0068, i * 0.62, -0.72, 0.08)));
      // The metal end with its rivets
      pen.at(0.64, -0.18, 1, (p) => {
        p.box(room.steel, -0.03, -0.1, 0.09, 0.2, 0.02, 0.018);
        for (const y of [-0.055, 0.055]) p.disc(deep(look, room.steel, 0.4), 0.015, y, 0.016);
      }, -0.75);
    },
    crew({ pen, room, tailor, others }) {
      const { line, wood, steel, paints } = room;
      tailor(-0.28, 0.1, 0, 'stand', { held: [null, (h) => {
        h.box(wood, 0.0, -0.05, 0.13, 0.17, 0.015, 0.014);
        h.flat(room.look.pale, 0.015, -0.03, 0.1, 0.13);
      }] });
      tailor(0.46, -0.06, 1, 'kneel');
      // Wheelbarrow with pins
      pen.at(0.1, 0.08, 1, (p) => {
        for (const [i, a] of [-0.5, -0.15, 0.2, 0.5].entries()) pin(p, room, 0.0 + i * 0.03, -0.12, 0.17, a, paints[i % paints.length]);
        p.poly(others[1], [[-0.1, -0.16], [0.15, -0.16], [0.09, -0.04], [-0.05, -0.04]], 0.018);
        p.line(line, 0.024, [-0.08, -0.09], [-0.24, -0.13]);
        p.ball(steel, 0.12, -0.02, 0.042, 0.042, 0, 0.018);
      });
      tailor(-0.12, 0.09, 2, 'push', { size: 0.9 });
      chalk(pen, room, 0.5, 0.29, 0.9, -0.12);
      tailor(0.72, 0.36, 3, 'pull', { mirror: true });
      pen.line(line, 0.012, [0.6, 0.26], [0.7, 0.24]);
      tailor(0.34, 0.4, 4, 'push');
    },
  },
  { // Up the lapel, where a flower grows in the buttonhole
    line: [[-0.95, 0.16], [-0.7, 0.3], [-0.46, 0.28], [-0.3, 0.14], [-0.44, 0.04], [-0.24, -0.16], [0.04, -0.2], [0.12, -0.5], [0.3, -0.66], [0.52, -0.5], [0.56, -0.1], [0.7, 0.1], [0.95, 0.12]],
    base({ pen, others, room, weave, stitching }) {
      const { line, green, gold, cream } = room;
      const under = (c: Ctx) => {
        c.moveTo(-0.8, 0.62);
        c.lineTo(-0.66, -0.22);
        c.lineTo(-0.24, -0.6);
        c.lineTo(0.2, -0.62);
        c.lineTo(0.0, 0.62);
        c.closePath();
      };
      piece(pen, others[0], WEAVES[wrap(weave + 4, WEAVES.length)], under, [-1, -0.8, 0.4, 0.7]);
      const collar = (c: Ctx) => {
        c.moveTo(-0.34, -0.7);
        c.lineTo(0.42, -0.72);
        c.quadraticCurveTo(0.64, -0.6, 0.66, -0.42);
        c.lineTo(0.3, -0.2);
        c.quadraticCurveTo(-0.08, -0.36, -0.34, -0.7);
      };
      const lapel = (c: Ctx) => {
        c.moveTo(-0.26, -0.56);
        c.quadraticCurveTo(-0.0, -0.32, 0.26, -0.18);
        c.lineTo(0.58, -0.3);
        c.quadraticCurveTo(0.6, 0.1, -0.1, 0.62);
        c.quadraticCurveTo(-0.3, 0.1, -0.26, -0.56);
      };
      piece(pen, others[2], WEAVES[wrap(weave + 6, WEAVES.length)], collar, [-0.5, -0.8, 0.8, 0], 0.3);
      piece(pen, others[1], WEAVES[wrap(weave + 1, WEAVES.length)], lapel, [-0.7, -0.8, 0.8, 0.8], 0.5);
      if (stitching > 0.2) stitches(pen, room.thread, [[-0.2, -0.44], [-0.21, 0.0], [-0.08, 0.52], [0.24, 0.22], [0.46, -0.02], [0.53, -0.24]], 0.05);
      if (stitching > 0.55) stitches(pen, room.thread, [[-0.22, -0.65], [0.38, -0.67], [0.58, -0.55], [0.6, -0.44]], 0.05);
      // Buttonhole and flower
      pen.limb(line, [[0.14, -0.08], [0.34, -0.14]], [0.018, 0.018], 0);
      pen.curve(green, 0.03, [[0.25, -0.1], [0.28, -0.3], [0.2, -0.46]]);
      pen.blob(green, [[0.27, -0.26], [0.38, -0.36], [0.46, -0.32], [0.38, -0.25]], 0.014);
      for (let i = 0; i < 9; i++) pen.at(0.19, -0.52, 1, (p) => p.ball(cream, 0.115, 0, 0.085, 0.045, 0, 0.014), (i / 9) * TAU);
      pen.ball(gold, 0.19, -0.52, 0.062, 0.062, 0, 0.014);
    },
    crew({ pen, room, tailor }) {
      ladder(pen, room, [-0.5, 0.42], [-0.18, -0.24]);
      tailor(-0.42, 0.2, 0, 'climb');
      tailor(-0.27, -0.12, 1, 'climb', { size: 0.95 });
      tailor(0.02, 0.2, 2, 'kneel');
      chalk(pen, room, 0.12, 0.16, 0.5, 0.4);
      // Watering the flower
      tailor(0.44, -0.12, 3, 'point', { mirror: true, held: [null, (h) => {
        h.box(room.steel, -0.02, -0.05, 0.16, 0.14, 0.02, 0.016);
        h.line(room.steel, 0.03, [0.13, 0.02], [0.24, -0.07]);
        for (const k of [0, 1, 2]) h.line(room.sea, 0.014, [0.26 + k * 0.02, -0.04 + k * 0.02], [0.28 + k * 0.03, 0.05 + k * 0.02]);
      }] });
      tailor(0.6, 0.4, 4, 'stand', { mirror: true });
    },
  },
  { // All together: the thread through the giant button
    line: [[-0.95, 0.12], [-0.7, 0.18], [-0.42, 0.14], [-0.2, 0.08], [0.06, 0.0], [0.2, -0.1], [0.34, 0.02], [0.5, 0.2], [0.72, 0.3], [0.95, 0.16]],
    base({ pen, others, room }) {
      button(pen, room, 0.18, 0.0, 0.42, others[1], 0.72, room.thread);
      // Pin cushion
      const { look, green, red, paints } = room;
      pen.ball(withAlpha(look.ink, 0.26), -0.6, -0.12, 0.26, 0.08, 0, 0);
      pen.blob(red, [[-0.84, -0.24], [-0.74, -0.4], [-0.56, -0.44], [-0.38, -0.38], [-0.3, -0.22], [-0.42, -0.1], [-0.7, -0.1]], 0.022);
      for (const x of [-0.72, -0.57, -0.43]) pen.curve(deep(look, red, 0.4), 0.014, [[-0.57, -0.4], [x, -0.28], [x + (x + 0.57) * 0.1, -0.12]]);
      for (const a of [-2.4, -1.9, -1.2, -0.7]) pen.poly(green, [[-0.57, -0.42], polar(0.13, a - 0.2, -0.57, -0.4), polar(0.15, a + 0.1, -0.57, -0.4)], 0.012);
      for (const [i, [x, y, t]] of [[-0.74, -0.32, -0.5], [-0.4, -0.3, 0.5], [-0.66, -0.36, -0.2]].entries()) pin(pen, room, x, y, 0.2, t, paints[i % paints.length]);
    },
    crew({ pen, room, tailor }) {
      for (const [i, x] of [-0.62, -0.44, -0.26].entries()) tailor(x, 0.28 - i * 0.03, i, 'pull');
      tailor(0.3, -0.14, 3, 'wave');
      spool(pen, room, 0.76, -0.1, 0.72, room.thread, 0.08);
      tailor(0.76, -0.36, 4, 'sit', { size: 0.9, mirror: true });
      ladder(pen, room, [0.62, 0.46], [0.46, 0.08]);
      tailor(0.56, 0.32, 5, 'climb', { mirror: true });
    },
  },
];

/** Loops like those of a spring, `n` of them */
const coil = (n: number, r: number, side: 1 | -1): readonly Dot[] => Array.from({ length: n * 8 + 1 }, (_, i) => {
  const [t, a] = [i / (n * 8), (i / 8) * TAU];
  return [0.05 + t * 0.32 + r * Math.sin(a), side * r * (Math.cos(a) - 1)] as const;
});

/** What the thread does between two parts: a loop up, a loop down, a spring, a bow */
const PLAYS: readonly (readonly Dot[])[] = [
  coil(1, 0.13, 1),
  coil(3, 0.075, 1),
  [[0.04, 0.12], [0.2, 0.0], [0.06, -0.14], [-0.02, -0.04], [0.08, 0.02], [0.22, -0.02], [0.36, -0.15], [0.46, -0.06], [0.36, 0.03], [0.22, 0.0], [0.38, 0.14]],
  coil(2, 0.1, -1),
];

// scheme-mode: semantic — bg mixed into the cloth, foregrounds for weaves, thread and clothes
export const tinyTailorWorkshop: PatternGenerator = {
  name: 'tiny-tailor-workshop',
  displayName: 'Tiny Tailor Workshop',
  description:
    'Tiny tailors sew a coat for a giant: they carry a needle along the seam, ski down a sleeve, sail on a button over the silk lining, measure with tape and camp in the pocket, and one thread runs through all of it.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const coatSize = getParam(options, paramDefs, 'coatSize');
    const stitching = getParam(options, paramDefs, 'stitching');
    const crew = getParam(options, paramDefs, 'tailors');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.42, 92);
    const [slideX, slideY, firstPart, firstHue, firstWeave, partStep, waveA, waveB] = rolls(forkRand(rand), 8);
    const partAt = forkPlaces(rand);
    const crewAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const reach = halfX + 0.15;
    const [across, down] = [2.12 * coatSize, 1.1 * coatSize];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down * 0.6];
    const line = lerpColor(ink, pale, night ? 0.02 : 0.05);
    const paints = single ? [look.brights[1], look.brights[0], look.brights[2]] : look.brights.map((color) => vivid(look, color));
    const room: Room = {
      look,
      line,
      paints,
      cream: lerpColor(pale, near(look, 44, 0.85), single ? 0 : 0.18),
      gold: near(look, 46, 0.74),
      red: near(look, 4, 0.48),
      green: single ? toned(look, look.brights[0], 0.44) : near(look, 130, 0.48),
      wood: single ? toned(look, look.brights[0], 0.42) : near(look, 28, 0.44),
      steel: lerpColor(ink, pale, 0.74),
      sea: single ? toned(look, look.brights[0], 0.6) : near(look, 208, 0.56),
      thread: lerpColor(pale, near(look, 46, 0.86), 0.3),
    };
    // Cloth is a little calmer than the clothes of the tailors
    const cloths = single
      ? (night ? [0.3, 0.5, 0.16, 0.4, 0.22] : [0.7, 0.4, 0.84, 0.56, 0.26]).map((level) => toned(look, paints[0], level))
      : paints.map((color) => toned(look, lerpColor(color, bg, 0.04), night ? 0.36 : 0.54));
    const rows = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 1];
    const stride = pick([1, 2, 3, 4], partStep);

    for (let row = rows[0]; row <= rows[1]; row++) {
      const middle = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const top = (x: number) => middle - down * 0.52 + 0.07 * Math.sin(x * 1.5 + row * 2.1 + waveA * TAU) + 0.045 * Math.sin(x * 3.1 + row * 1.3 + waveB * TAU);
      const index = row + Math.floor(firstHue * cloths.length);
      const cloth = cloths[wrap(index * 2, cloths.length)];
      const others = [1, 3, 5].map((by) => distinct(cloth, [cloths[wrap(index * 2 + by, cloths.length)], ...cloths, room.cream], single ? 30 : 60));
      const weave = wrap(row * 3 + Math.floor(firstWeave * WEAVES.length), WEAVES.length);
      const edge = (c: Ctx, lift = 0) => {
        for (let x = -reach; x <= reach + 0.1; x += 0.1) c.lineTo(x, top(x) + lift);
      };
      const area = (c: Ctx) => {
        edge(c);
        c.lineTo(reach, middle + down);
        c.lineTo(-reach, middle + down);
        c.closePath();
      };
      ctx.save();
      ctx.translate(0, -0.05);
      pen.form(withAlpha(ink, 0.3), area, 0);
      ctx.restore();
      pen.form(cloth, area, 0.024);
      pen.clip(area, () => {
        // Flatter in a long picture, where a tilted cloth would need far more threads
        const tilt = (wrap(row, 2) ? 0.05 : -0.05) * Math.min(1, (3 * getOversampleScale(options)) / halfX);
        ctx.save();
        ctx.translate(0, middle);
        ctx.rotate(tilt);
        const far = down * 0.62 + reach * Math.abs(tilt) + 0.1;
        weaveCloth(pen, WEAVES[weave], cloth, [-reach - 0.1, -far, reach + 0.1, far]);
        ctx.restore();
        // Folds run down from the edge
        const step = 0.62;
        for (let i = Math.floor((-halfX - shift) / step) - 1; i * step + shift < halfX + step; i++) {
          const [dx, long, lean, kind] = rolls(partAt(row, i, 7), 4);
          const x = shift + (i + dx * 0.7) * step;
          const y = top(x);
          const bend = (lean - 0.5) * 0.3;
          const h = 0.35 + long * 0.6;
          pen.blob(kind < 0.62 ? withAlpha(ink, 0.17) : withAlpha(pale, 0.1), [[x - 0.05, y - 0.02], [x + 0.07, y - 0.02], [x + bend * 0.5 + 0.06, y + h * 0.5], [x + bend, y + h], [x + bend * 0.5 - 0.03, y + h * 0.5]], 0);
        }
      });
      // Turned-over hem
      const hem = (c: Ctx) => {
        edge(c);
        for (let x = reach + 0.1; x >= -reach; x -= 0.1) c.lineTo(x, top(x) + 0.085);
        c.closePath();
      };
      pen.form(light(look, cloth, 0.2), hem, 0.014);
      const seam: Dot[] = [];
      for (let x = Math.floor((-halfX - 0.4) / 0.2) * 0.2; x <= halfX + 0.4; x += 0.2) seam.push([x, top(x) + 0.05]);
      // Counted from the middle of the picture, so that a larger canvas shows the same stitches
      const first = seam.reduce((sum, [x, y], i) => (i > 0 && x < 0.01 ? sum + Math.hypot(x - seam[i - 1][0], y - seam[i - 1][1]) : sum), 0);
      stitches(pen, room.thread, seam, 0.05, 0.015, first);
      if (stitching > 0.6) stitches(pen, others[0], seam.map(([x, y]) => [x, y + 0.075] as const), 0.03, 0.012, first);

      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const spots = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const x = shift + col * across;
        const serial = col + row * 3;
        const own = partAt(row, col, 1);
        const [lift, play] = rolls(own, 2);
        const part = PARTS[wrap(serial * stride + Math.floor(firstPart * PARTS.length), PARTS.length)];
        const y = middle + 0.07 + (lift - 0.5) * 0.08;
        const shopWith = (p: Pen): Shop => ({
          pen: p,
          room,
          others,
          weave,
          stitching,
          tailor(tx, ty, k, pose, { mirror = false, size = 1, turn = 0, hat, held } = {}) {
            const person = crewAt(row, col, k);
            const [there, hatRoll, bow] = rolls(person, 3);
            // The first two always come to work
            if (k > 1 && there > crew) return;
            const wear = wearOf(look, person, cloth, paints);
            wear.hat = hat ?? (hatRoll < 0.22 ? 'cap' : hatRoll < 0.36 ? 'scarf' : hatRoll < 0.46 ? 'band' : 'none');
            p.disc(withAlpha(ink, 0.26), tx + 0.02, ty + 0.01, 0.075 * size, 0.022 * size);
            p.at(tx, ty, 0.33 * size, (q) => drawPerson(q, wear, POSES[pose], {
              // Some wear their tape round the neck
              chest: bow < 0.6 ? (r) => r.curve(room.gold, 0.02, [[-0.05, 0.26], [-0.045, 0.06], [0.0, 0.03], [0.045, 0.06], [0.05, 0.22]]) : undefined,
              held,
            }), turn, mirror, 0.045);
          },
        });
        return { x, y, part, shopWith, play };
      });
      const run = (draw: (part: Part, shop: Shop) => void) => {
        for (const { x, y, part, shopWith } of spots) pen.at(x, y, coatSize, (p) => draw(part, shopWith(p)), 0, false, 0.018);
      };
      const loose: Dot[] = [];
      for (const { x, y, part, play } of spots) {
        const wide = across / coatSize;
        for (const [a, b] of part.line) loose.push([x + a * coatSize, y + b * coatSize]);
        for (const [a, b] of pick(PLAYS, play)) loose.push([x + (0.95 + (a / 0.4) * (wide - 1.9)) * coatSize, y + b * coatSize]);
      }
      run((part, shop) => part.base(shop));
      ctx.save();
      ctx.translate(0.012, 0.02);
      pen.curve(withAlpha(ink, 0.3), 0.03, loose);
      ctx.restore();
      pen.curve(line, 0.036, loose);
      pen.curve(room.thread, 0.02, loose);
      run((part, shop) => part.crew(shop));
    }
    ctx.restore();
  },
};
