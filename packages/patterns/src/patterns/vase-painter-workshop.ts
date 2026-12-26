import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'vaseSize', label: 'Vase Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'painting', label: 'Painting', min: 0.25, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'helpers', label: 'Helpers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Pots. They stand on y = 0 and are one unit high. ─────────

/** The two tones of all pots and of everything that is painted on them */
interface Tones {
  clay: string;
  dark: string;
  shine: string;
}

interface Form {
  /** Height and half width, from the lip to the foot */
  profile: readonly Dot[];
  handles: readonly (readonly Dot[])[];
  /** The field for the picture: top and bottom */
  field: Dot;
  /** Height of the band on the neck, if there is a neck */
  neck?: Dot;
}
const both = (points: readonly Dot[]): readonly (readonly Dot[])[] => [points, points.map(([x, y]): Dot => [-x, y])];

const FORMS = {
  amphora: { profile: [[-1, 0.17], [-0.95, 0.185], [-0.92, 0.13], [-0.75, 0.12], [-0.66, 0.2], [-0.54, 0.31], [-0.4, 0.335], [-0.22, 0.25], [-0.08, 0.12], [-0.05, 0.1], [-0.04, 0.17], [0, 0.18]], handles: both([[0.12, -0.92], [0.27, -0.92], [0.31, -0.76], [0.26, -0.58]]), field: [-0.58, -0.24], neck: [-0.92, -0.76] },
  krater: { profile: [[-0.84, 0.45], [-0.79, 0.45], [-0.76, 0.39], [-0.55, 0.35], [-0.36, 0.33], [-0.22, 0.24], [-0.13, 0.11], [-0.08, 0.1], [-0.05, 0.22], [0, 0.23]], handles: both([[0.31, -0.32], [0.46, -0.32], [0.5, -0.46], [0.44, -0.54]]), field: [-0.74, -0.32] },
  hydria: { profile: [[-0.96, 0.16], [-0.92, 0.17], [-0.89, 0.095], [-0.76, 0.1], [-0.68, 0.22], [-0.56, 0.34], [-0.42, 0.37], [-0.24, 0.29], [-0.09, 0.13], [-0.05, 0.11], [-0.04, 0.18], [0, 0.19]], handles: both([[0.33, -0.5], [0.46, -0.54], [0.48, -0.42], [0.35, -0.38]]), field: [-0.62, -0.24], neck: [-0.88, -0.76] },
  kylix: { profile: [[-0.62, 0.5], [-0.58, 0.5], [-0.46, 0.42], [-0.36, 0.22], [-0.31, 0.07], [-0.14, 0.055], [-0.06, 0.1], [-0.04, 0.21], [0, 0.22]], handles: both([[0.46, -0.52], [0.6, -0.56], [0.66, -0.66], [0.56, -0.64], [0.48, -0.56]]), field: [-0.6, -0.38] },
  lekythos: { profile: [[-1, 0.115], [-0.95, 0.125], [-0.91, 0.1], [-0.89, 0.05], [-0.76, 0.055], [-0.72, 0.16], [-0.66, 0.205], [-0.4, 0.2], [-0.2, 0.15], [-0.08, 0.075], [-0.05, 0.13], [0, 0.14]], handles: [[[0.05, -0.86], [0.17, -0.9], [0.22, -0.8], [0.17, -0.69]]], field: [-0.66, -0.2] },
  jug: { profile: [[-0.92, 0.15], [-0.87, 0.14], [-0.8, 0.095], [-0.7, 0.11], [-0.58, 0.24], [-0.4, 0.31], [-0.22, 0.27], [-0.08, 0.17], [-0.04, 0.2], [0, 0.21]], handles: [[[0.1, -0.88], [0.24, -1.04], [0.38, -0.84], [0.29, -0.5]]], field: [-0.6, -0.18], neck: [-0.82, -0.7] },
  skyphos: { profile: [[-0.62, 0.35], [-0.57, 0.35], [-0.36, 0.33], [-0.2, 0.27], [-0.07, 0.18], [-0.04, 0.2], [0, 0.2]], handles: both([[0.33, -0.56], [0.48, -0.57], [0.5, -0.47], [0.33, -0.45]]), field: [-0.56, -0.16] },
  cooler: { profile: [[-0.86, 0.16], [-0.82, 0.17], [-0.76, 0.14], [-0.68, 0.24], [-0.56, 0.355], [-0.42, 0.36], [-0.31, 0.24], [-0.24, 0.14], [-0.08, 0.13], [-0.04, 0.18], [0, 0.19]], handles: [], field: [-0.68, -0.32] },
  pelike: { profile: [[-0.92, 0.19], [-0.88, 0.19], [-0.84, 0.13], [-0.7, 0.14], [-0.5, 0.24], [-0.32, 0.33], [-0.18, 0.34], [-0.07, 0.25], [-0.04, 0.24], [0, 0.24]], handles: both([[0.13, -0.84], [0.26, -0.82], [0.28, -0.66], [0.22, -0.54]]), field: [-0.56, -0.14], neck: [-0.82, -0.7] },
  storage: { profile: [[-1, 0.24], [-0.95, 0.25], [-0.92, 0.19], [-0.86, 0.2], [-0.7, 0.36], [-0.5, 0.42], [-0.3, 0.35], [-0.1, 0.2], [-0.03, 0.16], [0, 0.17]], handles: both([[0.25, -0.86], [0.42, -0.84], [0.41, -0.66]]), field: [-0.72, -0.28] },
} satisfies Record<string, Form>;
type FormName = keyof typeof FORMS;

/** Half width of a pot at a height */
function halfWidth({ profile }: Form, y: number): number {
  for (let i = 1; i < profile.length; i++) if (y <= profile[i][0]) return mix(profile[i - 1][1], profile[i][1], Math.max(0, (y - profile[i - 1][0]) / (profile[i][0] - profile[i - 1][0])));
  return profile[profile.length - 1][1];
}
const outlineOf = ({ profile }: Form) => (c: Ctx) => traceSmooth(c, [...profile.map(([y, w]): Dot => [w, y]), ...[...profile].reverse().map(([y, w]): Dot => [-w, y])]);

/** A place on the round wall: `turn` from -1 (left edge) to 1, and a height */
const onWall = (form: Form, turn: number, y: number): Dot => {
  const w = halfWidth(form, y);
  return [Math.sin((turn * Math.PI) / 2) * w, y + Math.cos((turn * Math.PI) / 2) * w * 0.13];
};
const ring = (form: Form, y: number) => Array.from({ length: 13 }, (_, i) => onWall(form, i / 6 - 1, y));

type Band = (pen: Pen, form: Form, color: string, top: number, bottom: number, count: number) => void;
const each = (count: number, draw: (from: number, to: number, i: number) => void) => {
  for (let i = 0; i < count; i++) draw((i / count) * 2 - 1, ((i + 1) / count) * 2 - 1, i);
};
/** Borders that follow the round of the pot */
const BANDS: readonly Band[] = [
  // Running waves
  (pen, form, color, top, bottom, count) => each(count, (a, b) => {
    const at = (u: number, v: number) => onWall(form, mix(a, b, u), mix(top, bottom, v));
    pen.form(color, (c) => {
      c.moveTo(...at(0, 1));
      c.quadraticCurveTo(...at(0.1, 0), ...at(0.62, 0.1));
      c.quadraticCurveTo(...at(1.05, 0.3), ...at(0.8, 0.62));
      c.quadraticCurveTo(...at(0.78, 0.32), ...at(0.55, 0.42));
      c.quadraticCurveTo(...at(0.5, 0.9), ...at(1, 1));
      c.closePath();
    }, 0);
  }),
  // Tongues
  (pen, form, color, top, bottom, count) => each(Math.round(count * 1.5), (a, b) => pen.form(color, (c) => {
    c.moveTo(...onWall(form, mix(a, b, 0.18), top));
    c.lineTo(...onWall(form, mix(a, b, 0.82), top));
    c.quadraticCurveTo(...onWall(form, mix(a, b, 0.86), bottom), ...onWall(form, mix(a, b, 0.5), bottom));
    c.quadraticCurveTo(...onWall(form, mix(a, b, 0.14), bottom), ...onWall(form, mix(a, b, 0.18), top));
  }, 0)),
  // Teeth from both sides
  (pen, form, color, top, bottom, count) => each(count, (a, b) => pen.facet(color, onWall(form, a, bottom), onWall(form, mix(a, b, 0.5), top), onWall(form, b, bottom))),
  // Leaves on a stalk
  (pen, form, color, top, bottom, count) => {
    pen.curve(color, 0.008, ring(form, (top + bottom) / 2));
    each(count, (a, b, i) => {
      for (const side of [0, 1]) {
        const [x, y] = onWall(form, mix(a, b, side ? 0.75 : 0.25), mix(top, bottom, side ? 0.24 : 0.76));
        pen.disc(color, x, y, (halfWidth(form, y) * 0.8) / count, (bottom - top) * 0.2, side ? -0.6 : 0.6 + i * 0);
      }
    });
  },
  // Rings with a dot
  (pen, form, color, top, bottom, count) => each(count, (a, b) => {
    const [x, y] = onWall(form, (a + b) / 2, (top + bottom) / 2);
    const r = (bottom - top) * 0.36;
    const squeeze = Math.max(0.3, Math.cos(((a + b) / 4) * Math.PI));
    pen.stroke(color, 0.01, (c) => c.ellipse(x, y, r * squeeze, r, 0, 0, TAU));
    pen.disc(color, x, y, r * 0.42 * squeeze, r * 0.42);
  }),
  // Chequers
  (pen, form, color, top, bottom, count) => each(Math.round(count * 1.4), (a, b, i) => {
    const [from, to] = i % 2 ? [top, (top + bottom) / 2] : [(top + bottom) / 2, bottom];
    pen.facet(color, onWall(form, a, from), onWall(form, b, from), onWall(form, b, to), onWall(form, a, to));
  }),
];

interface Glaze {
  tones: Tones;
  /** Dark pot with clay figures, or the other way round */
  black: boolean;
  bands: number;
  /** Amount of painting, 0.25 to 1 */
  painting: number;
}
type Picture = (pen: Pen, on: string, off: string) => void;

/** One pot with its borders. The picture stands in the field, with y = 0 on its lower edge and one unit as its height. */
function drawPot(pen: Pen, form: Form, { tones, black, bands, painting }: Glaze, picture?: Picture, free = false) {
  const { look } = pen;
  const [body, on] = black ? [tones.dark, tones.clay] : [tones.clay, tones.dark];
  const line = deep(look, tones.dark, 0.4);
  const rim = pen.rim;
  for (const handle of form.handles) {
    pen.limb(black ? light(look, tones.clay, 0.1) : line, handle, handle.map(() => 0.03 + (black ? 0.008 : 0)), 0);
    pen.limb(tones.dark, handle, handle.map(() => 0.028), 0);
    pen.limb(withAlpha(tones.shine, 0.35), handle.map(([x, y]): Dot => [x - 0.006, y - 0.008]), handle.map(() => 0.006), 0);
  }
  const trace = outlineOf(form);
  pen.form(body, trace, rim * 1.3, black ? deep(look, tones.clay, 0.15) : line);
  const [top, bottom] = form.field;
  const room = bottom - top;
  pen.clip(trace, () => {
    const w = 0.6;
    const lip = form.profile[2][0];
    pen.flat(tones.dark, -w, -1.1, w * 2, lip + 1.1);
    const foot = form.profile[form.profile.length - 2][0];
    const count = (y: number) => Math.max(5, Math.round(halfWidth(form, y) * 34));
    const line2 = (y: number, width: number) => pen.curve(on, width, ring(form, y));
    line2(top - 0.018, 0.014);
    line2(bottom + 0.012, 0.014);
    if (form.neck) BANDS[wrap(bands + 1, BANDS.length)](pen, form, on, form.neck[0] + 0.025, form.neck[1] - 0.02, count(form.neck[0]));
    // Border below the picture, rays above the foot
    if (painting > 0.35) BANDS[wrap(bands, BANDS.length)](pen, form, on, bottom + 0.028, bottom + 0.085, count(bottom));
    if (painting > 0.35) line2(bottom + 0.1, 0.008);
    if (bottom < -0.2) {
      const rays = 11;
      each(rays, (a, b) => pen.facet(on, onWall(form, a, foot - 0.02), onWall(form, (a + b) / 2, bottom + 0.12), onWall(form, b, foot - 0.02)));
    }
    if (painting > 0.6 && form.neck) {
      BANDS[1](pen, form, on, top - 0.075, top - 0.03, count(top));
      line2(top - 0.085, 0.008);
    }
    // Rosettes fill the ground of the picture
    if (painting > 0.5) for (const [u, v] of [[-0.62, 0.12], [0.62, 0.16], [-0.74, 0.62], [0.74, 0.66], [0.1, 0.05]] as const) {
      const [x, y] = onWall(form, u, top + room * v);
      for (let i = 0; i < 6; i++) pen.disc(on, ...polar(0.017, (i / 6) * TAU, x, y), 0.0075);
    }
    pen.flat(tones.dark, -w, foot, w * 2, 0.2);
    if (picture && !free) pen.at(0, bottom - 0.006, room * 0.94, (p) => picture(p, on, body), 0, false, 0.02);
    // Light from the left, shade on the right
    const [a, b] = [form.profile[3][0], foot - 0.05];
    const side = (s: number, k: number) => Array.from({ length: 7 }, (_, i): Dot => [s * halfWidth(form, mix(a, b, i / 6)) * k, mix(a, b, i / 6)]);
    pen.facet(withAlpha(line, black ? 0.4 : 0.2), ...side(1, 1.1), ...side(1, 0.72).reverse());
    pen.limb(withAlpha(tones.shine, black ? 0.34 : 0.4), side(-1, 0.84).slice(1, 5), [0.004, 0.014, 0.014, 0.004], 0);
  });
  if (picture && free) pen.at(0, bottom - 0.006, room * 0.94, (p) => picture(p, on, body), 0, false, 0.02);
  // The opening
  const mouth = form.profile[0];
  pen.form(line, (c) => c.ellipse(0, mouth[0] + 0.004, mouth[1] * 0.96, mouth[1] * 0.12, 0, 0, TAU), rim, black ? deep(look, tones.clay, 0.15) : line);
}

// ── Painted people: one unit tall, in the two tones of the pots ─────────

type Gear = 'hero' | 'runner' | 'dancer' | 'wrestler' | 'elder' | 'sailor';

/** `on` is the tone of the body, `off` that of the tunic and of all scratched lines */
function paintedFigure(pen: Pen, on: string, off: string, pose: Pose, gear: Gear, held?: Extras['held']) {
  const { hip, neck, hands, feet, face = 1, nod = 0 } = pose;
  const way = face < 0 ? -1 : 1;
  const arms = pose.arms ?? [way, way];
  const legs = pose.legs ?? [-way, -way];
  const edge = Math.max(0.016, 1.1 / pen.pixel);
  const limb = (points: readonly Dot[], widths: readonly number[]) => {
    pen.limb(off, points, widths.map((w) => w + edge), 0);
    pen.limb(on, points, widths, 0);
  };
  const arm = (i: 0 | 1) => {
    const start: Dot = [neck[0] + (hip[0] - neck[0]) * 0.14 + (i ? 0.03 : -0.03) * way, neck[1] + (hip[1] - neck[1]) * 0.16];
    limb([start, elbow(start, hands[i], 0.17, 0.165, arms[i]), hands[i]], [0.04, 0.03, 0.02]);
    pen.disc(on, hands[i][0], hands[i][1], 0.03);
    const tool = held?.[i];
    if (tool) pen.at(hands[i][0], hands[i][1], 1, tool);
  };
  const leg = (i: 0 | 1) => {
    const start: Dot = [hip[0] + (i ? 0.03 : -0.03) * way, hip[1]];
    const knee = elbow(start, feet[i], 0.24, 0.235, legs[i]);
    limb([start, knee, between(knee, feet[i], 0.55), feet[i]], [0.07, 0.045, 0.045, 0.024]);
    limb([feet[i], [feet[i][0] + way * 0.09, feet[i][1] + 0.012]], [0.024, 0.014]);
    if (pen.pixel > 60) pen.curve(off, 0.009, [between(start, knee, 0.55), between(start, knee, 0.95)]);
  };
  arm(0);
  if (gear !== 'dancer' && gear !== 'elder') {
    leg(0);
    leg(1);
  }
  // Tunic, long for dancers and elders
  const long = gear === 'dancer' || gear === 'elder';
  const hem = long ? Math.max(feet[0][1], feet[1][1]) - 0.02 : hip[1] + 0.15;
  const wide = long ? 0.17 : 0.12;
  const middle = long ? (feet[0][0] + feet[1][0]) / 2 : hip[0] + way * 0.01;
  const tunic = blobOf([[neck[0] - 0.05, neck[1]], [neck[0] - 0.1, neck[1] + 0.06], [mix(neck[0], hip[0], 0.7) - 0.066, mix(neck[1], hip[1], 0.7)], [hip[0] - 0.1, hip[1] + 0.03], [middle - wide, hem], [middle, hem + 0.02], [middle + wide, hem], [hip[0] + 0.1, hip[1] + 0.03], [mix(neck[0], hip[0], 0.7) + 0.066, mix(neck[1], hip[1], 0.7)], [neck[0] + 0.1, neck[1] + 0.06], [neck[0] + 0.05, neck[1]]]);
  if (long) for (const foot of feet) limb([foot, [foot[0] + way * 0.08, foot[1] + 0.01]], [0.024, 0.014]);
  pen.form(off, tunic, edge * 1.6, on);
  pen.clip(tunic, () => {
    const waist = mix(neck[1], hip[1], 0.72);
    for (const k of [-0.75, -0.4, -0.05, 0.3, 0.65]) pen.curve(on, 0.012, [[mix(neck[0], hip[0], 0.7) + k * 0.05, waist], [middle + k * wide, hem + 0.03]]);
    pen.curve(on, 0.026, [[middle - wide - 0.02, hem - 0.018], [middle, hem], [middle + wide + 0.02, hem - 0.018]]);
    pen.line(on, 0.022, [hip[0] - 0.2, waist], [hip[0] + 0.2, waist]);
    if (gear === 'hero') for (const s of [-1, 1]) pen.curve(on, 0.011, [[neck[0] + s * 0.02, neck[1] + 0.12], [neck[0] + s * 0.055, neck[1] + 0.09], [neck[0] + s * 0.07, neck[1] + 0.13], [neck[0] + s * 0.035, neck[1] + 0.15]]);
    if (gear === 'dancer') for (let i = 0; i < 9; i++) pen.disc(on, middle + ((i % 3) - 1) * 0.08 + (Math.floor(i / 3) % 2) * 0.03, mix(waist, hem, 0.25 + Math.floor(i / 3) * 0.24), 0.012);
  });
  limb([[neck[0], neck[1] + 0.02], [neck[0] + nod * 0.05, neck[1] - 0.05]], [0.034, 0.03]);
  pen.at(neck[0] + Math.sin(nod) * 0.13, neck[1] - Math.cos(nod) * 0.12, 0.1, (head) => paintedHead(head, on, off, gear), nod, way < 0, 0.12);
  arm(1);
}

/** Head in profile with a radius of one, looking to the right */
function paintedHead(pen: Pen, on: string, off: string, gear: Gear) {
  if (gear === 'dancer') pen.ball(on, -1.05, -0.1, 0.42, 0.36, 0, 0.12);
  pen.form(on, blobOf([[-0.2, -1.02], [0.4, -0.95], [0.72, -0.5], [1.12, 0.1], [0.78, 0.2], [0.9, 0.42], [0.68, 0.52], [0.66, 0.86], [0.2, 0.98], [-0.3, 0.8], [-0.95, 0.2], [-0.85, -0.6]]), 0.16, off);
  if (gear === 'elder' || gear === 'hero') pen.form(on, blobOf([[0.72, 0.5], [0.95, 1.05], [0.62, 1.6], [0.1, 1.1], [-0.2, 0.7], [0.3, 0.5]]), 0.14, off);
  pen.disc(off, 0.34, -0.18, 0.3, 0.17, 0.05);
  pen.disc(on, 0.4, -0.18, 0.13);
  pen.curve(off, 0.09, [[0.1, -0.52], [0.4, -0.58], [0.66, -0.42]]);
  pen.curve(off, 0.08, [[0.42, 0.5], [0.74, 0.46]]);
  if (gear === 'hero') {
    // A high crest on an open helmet
    pen.form(on, (c) => {
      c.moveTo(-1.7, 1);
      c.bezierCurveTo(-2.3, -1.4, -0.6, -2.7, 1.1, -1.95);
      c.bezierCurveTo(0.2, -1.8, -0.7, -1.3, -1, -0.4);
      c.bezierCurveTo(-1.1, 0.2, -1.2, 0.7, -1.7, 1);
    }, 0.14, off);
    for (const [a, b] of [[[0.5, -2.05], [0.3, -1.75]], [[-0.3, -2.1], [-0.25, -1.55]], [[-1.05, -1.7], [-0.72, -1.2]], [[-1.6, -1], [-1.02, -0.65]], [[-1.8, -0.1], [-1.1, 0]]] as const) pen.line(off, 0.1, a, b);
    pen.form(off, (c) => {
      c.moveTo(0.78, -0.5);
      c.bezierCurveTo(0.6, -1.4, -1.2, -1.4, -1.1, 0);
      c.lineTo(-0.9, 0.5);
      c.quadraticCurveTo(-0.3, 0.3, -0.3, -0.35);
      c.quadraticCurveTo(0.2, -0.5, 0.78, -0.5);
    }, 0.12, on);
  } else {
    pen.curve(off, 0.12, [[-0.95, -0.25], [-0.2, -0.62], [0.66, -0.6]]);
    if (gear !== 'wrestler') for (const [x, y] of [[-0.7, 0.35], [-0.9, 0.05], [-0.45, 0.62]]) pen.arc(off, 0.07, x, y, 0.16, 0.4, 3);
  }
}
const blobOf = (points: readonly Dot[]) => (c: Ctx) => traceSmooth(c, points);

const LIVELY = {
  nose: { hip: [0, -0.48], neck: [0.04, -0.8], hands: [[-0.16, -0.52], [0.2, -0.92]], feet: [[-0.12, 0], [0.14, 0]], arms: [1, 1] },
  scold: { hip: [0, -0.48], neck: [0.03, -0.8], hands: [[-0.12, -0.56], [0.3, -0.92]], feet: [[-0.1, 0], [0.12, 0]], arms: [1, 1] },
  hang: { hip: [0.0, -0.42], neck: [0.02, -0.74], hands: [[-0.02, -1.04], [0.05, -0.96]], feet: [[0.1, -0.02], [0.02, 0.02]], arms: [-1, 1], nod: -0.2 },
  run: { hip: [0, -0.46], neck: [0.1, -0.77], hands: [[-0.2, -0.62], [0.34, -0.72]], feet: [[-0.32, -0.14], [0.22, 0]], arms: [1, 1] },
  dance: { hip: [0, -0.46], neck: [0.02, -0.79], hands: [[-0.28, -0.9], [0.28, -1.0]], feet: [[-0.06, 0], [0.12, -0.02]], arms: [-1, 1], nod: 0.15 },
  row: { hip: [0, -0.3], neck: [-0.08, -0.6], hands: [[0.2, -0.46], [0.22, -0.42]], feet: [[0.24, -0.06], [0.28, -0.04]] },
  grip: { hip: [-0.18, -0.4], neck: [0.05, -0.62], hands: [[0.3, -0.5], [0.3, -0.62]], feet: [[-0.42, 0], [-0.02, 0]], arms: [1, 1], nod: 0.4 },
  carry: { hip: [0, -0.47], neck: [0.02, -0.79], hands: [[0.22, -0.66], [0.26, -0.62]], feet: [[-0.15, 0], [0.13, 0]] },
} satisfies Record<string, Pose>;
type Lively = keyof typeof LIVELY;

/** A spear, a shield, a mirror, a lyre: things in the hands of painted people */
const THINGS = (on: string, off: string) => ({
  spear: (p: Pen) => {
    p.line(off, 0.035, [0, 0.5], [0, -0.75]);
    p.line(on, 0.02, [0, 0.5], [0, -0.75]);
    p.facet(on, [-0.03, -0.72], [0, -0.88], [0.03, -0.72]);
  },
  shield: (p: Pen) => {
    p.ball(on, 0, 0.02, 0.2, 0.2, 0, 0.02);
    p.stroke(off, 0.016, (c) => c.arc(0, 0.02, 0.16, 0, TAU));
    for (let i = 0; i < 5; i++) p.limb(off, [polar(0.02, (i / 5) * TAU, 0, 0.02), polar(0.12, (i / 5) * TAU + 0.5, 0, 0.02)], [0.02, 0.006], 0);
  },
  mirror: (p: Pen) => {
    p.line(on, 0.026, [0, 0.04], [0, -0.1]);
    p.form(off, (c) => c.arc(0, -0.2, 0.1, 0, TAU), 0.03, on);
  },
  brush: (p: Pen) => {
    p.line(off, 0.04, [-0.05, 0.12], [0.1, -0.24]);
    p.line(on, 0.022, [-0.05, 0.12], [0.1, -0.24]);
  },
});

// ── Pictures on the pots, in a field of one unit in height ─────────

const PICTURES = {
  hero: (pen, on, off) => paintedFigure(pen, on, off, { hip: [0, -0.46], neck: [0, -0.76], hands: [[-0.24, -0.56], [0.28, -0.6]], feet: [[-0.2, -0.02], [0.18, -0.02]] }, 'hero', [THINGS(on, off).shield, THINGS(on, off).spear]),
  dancers: (pen, on, off) => {
    for (const s of [-1, 1]) pen.at(s * 0.32, 0, 0.94, (p) => paintedFigure(p, on, off, LIVELY.dance, 'dancer'), 0, s > 0);
  },
  rooster: (pen, on, off) => {
    for (const s of [-1, 1]) pen.at(s * 0.38, -0.02, 0.8, (p) => painted.rooster(p, on, off), 0, s > 0);
  },
  octopus: (pen, on, off) => painted.octopus(pen, on, off),
  lion: (pen, on, off) => pen.at(0.02, -0.02, 0.9, (p) => painted.lion(p, on, off)),
  ship: (pen, on, off) => {
    pen.at(0, -0.04, 0.95, (p) => painted.ship(p, on, off));
  },
  owl: (pen, on, off) => pen.at(0, -0.02, 0.96, (p) => painted.owl(p, on, off)),
  empty: () => undefined,
} satisfies Record<string, Picture>;

const painted = {
  rooster(pen: Pen, on: string, off: string) {
    for (const [i, a] of [[0, -2.5], [1, -2.2], [2, -1.9]] as const) pen.limb(on, [[-0.2, -0.45], polar(0.42, a, -0.2, -0.4), polar(0.5, a - 0.6 - i * 0.1, -0.22, -0.38)], [0.05, 0.05, 0.014], 0.02);
    pen.form(on, blobOf([[-0.3, -0.5], [-0.1, -0.36], [0.06, -0.52], [0.14, -0.86], [0.26, -0.92], [0.32, -0.8], [0.3, -0.5], [0.16, -0.26], [-0.06, -0.2], [-0.26, -0.3]]), 0.02, off);
    pen.form(on, blobOf([[0.12, -0.9], [0.13, -1.02], [0.19, -0.95], [0.24, -1.05], [0.28, -0.95], [0.34, -0.98], [0.32, -0.86]]), 0.016, off);
    pen.facet(on, [0.31, -0.86], [0.44, -0.8], [0.31, -0.76]);
    pen.disc(on, 0.31, -0.69, 0.035, 0.06);
    pen.disc(off, 0.25, -0.84, 0.028);
    for (const k of [0, 1, 2]) pen.curve(off, 0.018, [[-0.18 + k * 0.06, -0.42 + k * 0.02], [0 + k * 0.04, -0.36 + k * 0.03], [0.14, -0.44 + k * 0.03]]);
    for (const x of [-0.02, 0.1]) {
      pen.line(on, 0.03, [x, -0.24], [x + 0.02, 0]);
      pen.line(on, 0.022, [x - 0.05, 0], [x + 0.1, 0]);
    }
  },
  /** Its arms go where they want */
  octopus(pen: Pen, on: string, off: string) {
    const arms: readonly (readonly Dot[])[] = [
      [[-0.1, -0.4], [-0.4, -0.2], [-0.66, -0.4], [-0.86, -0.24], [-0.98, -0.46], [-0.84, -0.56]],
      [[0.1, -0.4], [0.4, -0.22], [0.66, -0.44], [0.9, -0.34], [1.04, -0.6], [0.88, -0.68]],
      [[-0.12, -0.46], [-0.46, -0.52], [-0.62, -0.82], [-0.88, -0.9], [-0.86, -1.12], [-0.7, -1.06]],
      [[0.12, -0.46], [0.46, -0.56], [0.56, -0.9], [0.8, -1.04], [0.74, -1.26], [0.6, -1.18]],
      [[-0.08, -0.36], [-0.24, -0.06], [-0.5, 0.04], [-0.56, 0.3], [-0.38, 0.34]],
      [[0.08, -0.36], [0.26, -0.06], [0.44, 0.08], [0.46, 0.36], [0.62, 0.36]],
      [[-0.03, -0.34], [-0.08, -0.08], [-0.2, 0.14], [-0.08, 0.26]],
      [[0.03, -0.34], [0.1, -0.1], [0.16, 0.12], [0.06, 0.24]],
    ];
    const widths = [0.085, 0.07, 0.056, 0.042, 0.03, 0.016];
    for (const points of arms) {
      pen.limb(off, points, widths.slice(6 - points.length).map((w) => w + 0.02), 0);
      pen.limb(on, points, widths.slice(6 - points.length), 0);
      sampleLimb(points, widths, 3).slice(3).forEach(([x, y, w], i) => {
        if (i % 2 === 0) pen.disc(off, x, y + w * 0.3, Math.max(0.01, w * 0.32));
      });
    }
    pen.form(on, blobOf([[0, -1.02], [0.24, -0.9], [0.27, -0.64], [0.16, -0.4], [0, -0.33], [-0.16, -0.4], [-0.27, -0.64], [-0.24, -0.9]]), 0.03, off);
    for (const s of [-1, 1]) {
      pen.disc(off, s * 0.11, -0.54, 0.085, 0.075);
      pen.disc(on, s * 0.1, -0.53, 0.036);
      pen.curve(off, 0.014, [[s * 0.06, -0.94], [s * 0.15, -0.82], [s * 0.17, -0.68]]);
    }
    pen.arc(off, 0.018, 0, -0.45, 0.04, 0.2, Math.PI - 0.2);
  },
  lion(pen: Pen, on: string, off: string) {
    pen.limb(on, [[-0.48, -0.5], [-0.68, -0.62], [-0.62, -0.88], [-0.76, -0.94]], [0.032, 0.03, 0.028, 0.05], 0.02);
    for (const [x, k] of [[-0.34, -0.06], [0.2, 0.08]] as const) pen.limb(on, [[x, -0.36], [x + k, -0.18], [x + k * 0.6, -0.02], [x + k + 0.08, -0.02]], [0.1, 0.055, 0.045, 0.03], 0.02);
    pen.form(on, blobOf([[-0.52, -0.52], [-0.3, -0.62], [0.06, -0.58], [0.34, -0.64], [0.38, -0.36], [0.06, -0.3], [-0.3, -0.26], [-0.5, -0.32]]), 0.02, off);
    for (const [x, k] of [[-0.44, 0.02], [0.3, 0.12]] as const) pen.limb(on, [[x, -0.38], [x + k, -0.18], [x + k * 0.6, -0.02], [x + k + 0.08, -0.02]], [0.11, 0.06, 0.045, 0.03], 0.02);
    for (let i = 0; i < 13; i++) pen.limb(on, [polar(0.12, (i / 13) * TAU, 0.4, -0.72), polar(0.27, (i / 13) * TAU + 0.18, 0.4, -0.72)], [0.055, 0.014], 0.014);
    pen.ball(on, 0.42, -0.72, 0.16, 0.16, 0, 0.022);
    for (const s of [-1, 1]) pen.disc(off, 0.42 + s * 0.06, -0.75, 0.024);
    pen.form(off, blobOf([[0.36, -0.66], [0.42, -0.69], [0.48, -0.66], [0.42, -0.61]]), 0);
    pen.curve(off, 0.013, [[-0.1, -0.52], [-0.18, -0.42], [-0.1, -0.34]]);
    pen.curve(off, 0.013, [[-0.36, -0.52], [-0.28, -0.42], [-0.36, -0.32]]);
  },
  owl(pen: Pen, on: string, off: string) {
    for (const s of [-1, 1]) pen.facet(on, [s * 0.32, -0.84], [s * 0.36, -1.04], [s * 0.1, -0.92]);
    pen.form(on, blobOf([[0, -0.94], [0.3, -0.86], [0.34, -0.6], [0.3, -0.24], [0.1, -0.06], [-0.1, -0.06], [-0.3, -0.24], [-0.34, -0.6], [-0.3, -0.86]]), 0.02, off);
    for (const s of [-1, 1]) {
      pen.disc(off, s * 0.14, -0.72, 0.13);
      pen.disc(on, s * 0.14, -0.72, 0.075);
      pen.disc(off, s * 0.14, -0.72, 0.026);
      pen.line(on, 0.04, [s * 0.08, -0.08], [s * 0.08, 0]);
      pen.curve(off, 0.02, [[s * 0.2, -0.52], [s * 0.26, -0.34], [s * 0.18, -0.16]]);
    }
    pen.facet(off, [-0.05, -0.62], [0.05, -0.62], [0, -0.52]);
    for (let j = 0; j < 4; j++) for (let i = 0; i <= 3 - (j % 2); i++) pen.arc(off, 0.016, (i - 1.5 + (j % 2) * 0.5) * 0.1, -0.46 + j * 0.09, 0.04, 0.2, Math.PI - 0.2);
  },
  ship(pen: Pen, on: string, off: string) {
    pen.line(on, 0.03, [0, -0.2], [0, -0.98]);
    pen.form(off, (c) => {
      c.moveTo(-0.38, -0.92);
      c.quadraticCurveTo(0, -0.98, 0.38, -0.92);
      c.quadraticCurveTo(0.5, -0.62, 0.36, -0.42);
      c.quadraticCurveTo(0, -0.34, -0.36, -0.42);
      c.quadraticCurveTo(-0.24, -0.66, -0.38, -0.92);
    }, 0.03, on);
    for (const k of [-0.2, 0, 0.2]) pen.curve(on, 0.022, [[k, -0.94], [k * 1.2 + 0.05, -0.66], [k, -0.4]]);
    pen.form(on, blobOf([[-0.62, -0.52], [-0.5, -0.3], [-0.2, -0.26], [0.3, -0.26], [0.56, -0.34], [0.7, -0.58], [0.62, -0.3], [0.4, -0.1], [-0.34, -0.1], [-0.56, -0.26]]), 0.02, off);
    pen.disc(off, 0.5, -0.24, 0.03);
    for (let i = 0; i < 6; i++) pen.line(on, 0.02, [-0.3 + i * 0.12, -0.12], [-0.42 + i * 0.12, 0.02]);
    for (let i = -4; i < 5; i++) pen.arc(on, 0.02, i * 0.17, 0.02, 0.085, Math.PI, TAU);
  },
};

// ── The workshop ─────────

const PAINTERS = {
  paint: { hip: [-0.04, -0.27], neck: [0.04, -0.58], hands: [[0.2, -0.34], [0.32, -0.6]], feet: [[0.2, 0], [0.26, -0.02]], arms: [1, 1], nod: 0.05 },
  stand: { hip: [0, -0.47], neck: [0.05, -0.78], hands: [[0.12, -0.46], [0.33, -0.76]], feet: [[-0.1, 0], [0.1, 0]], arms: [1, 1] },
  think: { hip: [0, -0.47], neck: [-0.02, -0.79], hands: [[0.14, -0.5], [0.06, -0.96]], feet: [[-0.08, 0], [0.09, 0]], arms: [1, -1], nod: -0.12, mood: 'open' },
  shout: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[-0.24, -0.98], [0.26, -0.96]], feet: [[-0.09, 0], [0.11, 0]], arms: [-1, 1], mood: 'open' },
  climb: { hip: [0, -0.46], neck: [0.05, -0.77], hands: [[0.14, -0.6], [0.3, -0.84]], feet: [[0.06, -0.12], [0.02, 0]], arms: [1, 1], nod: -0.1 },
  spin: { hip: [-0.06, -0.27], neck: [0.0, -0.58], hands: [[0.2, -0.36], [0.3, -0.52]], feet: [[0.22, 0], [0.3, -0.04]], arms: [1, 1], mood: 'open', nod: -0.1 },
  bake: { hip: [-0.02, -0.46], neck: [0.06, -0.76], hands: [[0.06, -0.52], [0.28, -0.56]], feet: [[-0.16, 0], [0.1, 0]], arms: [1, 1], mood: 'puff' },
} satisfies Record<string, Pose>;

interface Shop {
  pen: Pen;
  look: Look;
  tones: Tones;
  wood: string;
  line: string;
  glaze: (black: boolean, k: number) => Glaze;
  /** A living person */
  painter: (x: number, y: number, k: number, pose: keyof typeof PAINTERS, mirror?: boolean, tool?: boolean) => void;
  /** A painted person who has come down. Some stay at home when there are few helpers. */
  small: (x: number, y: number, k: number, pose: Lively, gear: Gear, mirror?: boolean, held?: Extras['held'], size?: number, turn?: number) => boolean;
}

function stool({ pen, wood }: Shop, x: number, h: number) {
  for (const s of [-1, 1]) pen.limb(deep(pen.look, wood, 0.15), [[x + s * 0.045, -h], [x + s * 0.066, 0.01]], [0.013, 0.01]);
  pen.box(wood, x - 0.08, -h - 0.02, 0.16, 0.03, 0.01);
}
function plinth({ pen, look, wood }: Shop, x: number, w: number, h: number) {
  pen.box(deep(look, wood, 0.12), x - w / 2 + 0.03, -h + 0.02, w - 0.06, h, 0);
  pen.box(wood, x - w / 2, -h, w, 0.035, 0.008);
  pen.box(wood, x - w / 2, -0.025, w, 0.035, 0.008);
}
function paintBowl({ pen, tones }: Shop, x: number, y: number, dark = true) {
  pen.form(tones.clay, (c) => {
    c.moveTo(x - 0.06, y - 0.045);
    c.quadraticCurveTo(x - 0.04, y, x, y);
    c.quadraticCurveTo(x + 0.04, y, x + 0.06, y - 0.045);
    c.closePath();
  });
  pen.ball(dark ? tones.dark : tones.clay, x, y - 0.046, 0.058, 0.014);
}
function rope({ pen, wood, look }: Shop, x: number, from: number, to: number) {
  pen.line(deep(look, wood, 0.6), 0.016, [x, from], [x, to]);
  pen.line(light(look, wood, 0.5), 0.008, [x, from], [x, to]);
}

type SceneOf = (shop: Shop, size: number) => void;
const SCENES: readonly SceneOf[] = [
  // The hero has left his field and shows how his nose should be
  (shop, size) => {
    const { pen, tones } = shop;
    const base = 0.1;
    plinth(shop, 0.14, 0.42, base);
    pen.at(0.14, -base, 0.8 * size, (p) => drawPot(p, FORMS.amphora, shop.glaze(false, 0), PICTURES.empty));
    // He steps over the edge of the pot
    shop.small(-0.09, -base - 0.15 * size, 0, 'nose', 'hero', true, undefined, 0.46 * size);
    stool(shop, -0.36, 0.115);
    shop.painter(-0.35, 0, 0, 'paint', false, true);
    shop.small(0.46, 0.01, 1, 'carry', 'runner', true, [null, THINGS(tones.dark, tones.clay).mirror], 0.25);
    paintBowl(shop, -0.15, 0.01);
  },
  // Too many arms for one jar
  (shop, size) => {
    const { pen } = shop;
    pen.at(0.02, 0, 0.88 * size, (p) => drawPot(p, FORMS.hydria, shop.glaze(false, 1), PICTURES.octopus, true));
    shop.painter(0.51, 0.01, 0, 'think', true, false);
    shop.small(-0.5, 0.01, 1, 'scold', 'elder', false, undefined, 0.24);
    paintBowl(shop, 0.42, 0.03);
  },
  // The wrestlers need more room
  (shop, size) => {
    const { pen, tones } = shop;
    plinth(shop, 0.02, 1.0, 0.2);
    pen.at(0.33, -0.2, 0.74 * size, (p) => drawPot(p, FORMS.skyphos, shop.glaze(true, 2), PICTURES.empty));
    shop.small(-0.22, -0.2, 0, 'grip', 'wrestler', false, undefined, 0.36);
    shop.small(0.0, -0.2, 0, 'grip', 'wrestler', true, undefined, 0.36);
    for (const [x, a] of [[-0.3, -2.4], [-0.11, -1.57], [0.08, -0.7]]) pen.line(shop.line, 0.011, [x, -0.44], [x + Math.cos(a) * 0.05, -0.44 + Math.sin(a) * 0.05]);
    shop.painter(-0.53, 0.01, 0, 'shout');
    shop.small(0.33, -0.2 - 0.6 * size * 0.74, 1, 'dance', 'runner', false, undefined, 0.22);
    shop.small(0.62, 0.015, 2, 'run', 'runner', true, [null, THINGS(tones.dark, tones.clay).brush], 0.22);
  },
  // The wheel is too fast, and the horse has no end
  (shop, size) => {
    const { pen, look, tones, line } = shop;
    pen.limb(shop.wood, [[0.1, 0], [0.1, -0.2]], [0.05, 0.04]);
    pen.form(deep(look, shop.wood, 0.1), (c) => c.ellipse(0.1, -0.03, 0.24, 0.045, 0, 0, TAU));
    pen.form(light(look, shop.wood, 0.15), (c) => c.ellipse(0.1, -0.2, 0.27, 0.05, 0, 0, TAU));
    pen.at(0.1, -0.21, 0.76 * size, (p) => {
      drawPot(p, FORMS.pelike, shop.glaze(false, 3), PICTURES.empty);
      const trace = outlineOf(FORMS.pelike);
      p.clip(trace, () => {
        // Three rounds of the same horse
        for (const [y, shift] of [[-0.46, 0.1], [-0.3, 0.55], [-0.14, 0.0]] as const) {
          const back = Array.from({ length: 9 }, (_, i) => onWall(FORMS.pelike, i / 4 - 1, y - 0.055 + (i % 2) * 0.004));
          p.limb(tones.dark, back, back.map(() => 0.026), 0);
          for (let i = -6; i < 8; i++) {
            const [x0, y0] = onWall(FORMS.pelike, (i + shift) / 7, y - 0.05);
            const [x1, y1] = onWall(FORMS.pelike, (i + shift + (i % 2 ? 0.5 : -0.2)) / 7, y + 0.015);
            p.limb(tones.dark, [[x0, y0], [(x0 + x1) / 2 + 0.012, (y0 + y1) / 2], [x1, y1]], [0.014, 0.01, 0.007], 0);
          }
        }
      });
      // The head comes round the corner, still running
      p.at(0.2, -0.5, 0.36, (h) => horseHead(h, tones.dark, tones.clay), -0.12);
      p.limb(tones.dark, [[-0.22, -0.52], [-0.34, -0.56], [-0.4, -0.48]], [0.02, 0.026, 0.008], 0.014);
    });
    for (const [y, x0, x1] of [[-0.86, 0.5, 0.36], [-0.64, 0.56, 0.38], [-0.4, 0.55, 0.4], [-0.72, -0.24, -0.12]]) pen.curve(withAlpha(line, 0.65), 0.012, [[x0, y - 0.02], [(x0 + x1) / 2, y + 0.02], [x1, y + 0.015]]);
    for (const [x, y] of [[-0.12, -0.78], [0.5, -0.94], [0.58, -0.76], [-0.2, -0.9]]) pen.ball(tones.dark, x, y, 0.017, 0.024, x * 2);
    stool(shop, -0.4, 0.115);
    shop.painter(-0.38, 0, 0, 'spin', false, true);
    shop.small(0.52, 0.015, 1, 'scold', 'elder', true, undefined, 0.24);
  },
  // They come down on ropes to correct him
  (shop, size) => {
    const { pen } = shop;
    pen.at(-0.05, 0, 0.92 * size, (p) => drawPot(p, FORMS.krater, shop.glaze(true, 4), PICTURES.dancers));
    const [x, top] = [0.3 * size, -0.76 * size];
    rope(shop, x, top, -0.12);
    shop.small(x - 0.01, top + 0.32, 0, 'hang', 'runner', false, undefined, 0.24);
    shop.small(x + 0.005, top + 0.6, 1, 'hang', 'wrestler', true, undefined, 0.24);
    shop.small(-0.1, top - 0.015, 2, 'scold', 'elder', true, undefined, 0.25);
    shop.painter(-0.58, 0.01, 0, 'stand', false, true);
    shop.small(0.55, 0.015, 3, 'dance', 'dancer', false, undefined, 0.26);
  },
  // The kiln
  (shop) => {
    const { pen, look, tones, wood, line } = shop;
    const brick = lerpColor(tones.clay, look.pale, 0.34);
    const dome = (c: Ctx) => {
      c.moveTo(-0.3, 0.01);
      c.bezierCurveTo(-0.34, -0.5, -0.16, -0.72, 0.04, -0.74);
      c.lineTo(0.04, -0.86);
      c.lineTo(0.2, -0.86);
      c.lineTo(0.2, -0.74);
      c.bezierCurveTo(0.42, -0.7, 0.58, -0.5, 0.54, 0.01);
      c.closePath();
    };
    for (const [x, y, r] of [[0.13, -0.94, 0.05], [0.18, -1.02, 0.065], [0.1, -1.07, 0.05]]) pen.disc(withAlpha(look.pale, 0.55), x, y, r);
    pen.form(brick, dome);
    pen.clip(dome, () => {
      for (let j = 0; j < 14; j++) {
        pen.line(withAlpha(line, 0.35), 0.007, [-0.4, -j * 0.065], [0.6, -j * 0.065]);
        for (let i = 0; i < 9; i++) pen.line(withAlpha(line, 0.35), 0.007, [-0.4 + i * 0.13 + (j % 2) * 0.065, -j * 0.065], [-0.4 + i * 0.13 + (j % 2) * 0.065, -(j + 1) * 0.065]);
      }
      pen.facet(withAlpha(line, 0.18), [0.36, -0.9], [0.7, -0.9], [0.7, 0.1], [0.42, 0.1]);
    });
    const fire = near(look, 45, 0.78);
    const gate = (c: Ctx) => {
      c.moveTo(-0.13, -0.14);
      c.lineTo(-0.13, -0.36);
      c.arc(0.12, -0.36, 0.25, Math.PI, TAU);
      c.lineTo(0.37, -0.14);
      c.closePath();
    };
    pen.form(deep(look, near(look, 14, 0.4), 0.2), gate, 0.03, tones.dark);
    pen.clip(gate, () => {
      for (let i = 0; i < 6; i++) pen.form(i % 2 ? fire : near(look, 14, 0.52), (c) => {
        const x = -0.1 + i * 0.09;
        c.moveTo(x - 0.07, -0.1);
        c.quadraticCurveTo(x - 0.05, -0.3, x + 0.02, -0.42 - (i % 3) * 0.05);
        c.quadraticCurveTo(x + 0.08, -0.26, x + 0.07, -0.1);
        c.closePath();
      }, 0);
    });
    pen.at(0.0, -0.14, 0.24, (p) => drawPot(p, FORMS.jug, shop.glaze(false, 1), PICTURES.empty));
    pen.at(0.24, -0.14, 0.27, (p) => drawPot(p, FORMS.lekythos, shop.glaze(true, 2), PICTURES.empty));
    pen.box(brick, -0.2, -0.14, 0.64, 0.04, 0.005);
    pen.form(tones.dark, (c) => c.roundRect(0.02, -0.08, 0.2, 0.09, [0.05, 0.05, 0, 0]));
    pen.disc(fire, 0.12, -0.015, 0.06, 0.03);
    // A flat shovel holds the next cup
    pen.limb(wood, [[-0.62, -0.26], [-0.2, -0.24]], [0.012, 0.012]);
    pen.box(wood, -0.27, -0.255, 0.16, 0.025, 0.008);
    pen.at(-0.19, -0.255, 0.2, (p) => drawPot(p, FORMS.kylix, shop.glaze(false, 0), PICTURES.empty));
    shop.painter(-0.68, 0.01, 0, 'bake');
    shop.small(0.13, -0.855, 0, 'dance', 'runner', false, undefined, 0.2);
  },
  // The lion has taken the seat
  (shop, size) => {
    const { pen, tones } = shop;
    pen.at(0.26, 0, 0.86 * size, (p) => drawPot(p, FORMS.cooler, shop.glaze(true, 5), PICTURES.rooster));
    stool(shop, -0.2, 0.17);
    pen.at(-0.19, -0.185, 0.3, (p) => painted.lion(p, tones.dark, tones.clay));
    shop.painter(-0.48, 0.01, 0, 'think');
    shop.small(0.26, -0.865 * 0.86 * size, 1, 'hang', 'wrestler', true, undefined, 0.22);
    paintBowl(shop, 0.02, 0.03);
  },
  // A tall one needs a ladder and four small hands
  (shop, size) => {
    const { pen, wood } = shop;
    pen.at(0.16, 0, 0.98 * size, (p) => drawPot(p, FORMS.lekythos, shop.glaze(false, 3), PICTURES.owl));
    for (const s of [-1, 1]) pen.limb(wood, [[-0.34 + s * 0.04, 0.02], [-0.12 + s * 0.035, -0.56 * size]], [0.012, 0.011]);
    for (let i = 1; i < 9; i++) pen.line(deep(pen.look, wood, 0.1), 0.016, [mix(-0.38, -0.155, i / 9), mix(0.02, -0.56 * size, i / 9)], [mix(-0.3, -0.085, i / 9), mix(0.02, -0.56 * size, i / 9)]);
    shop.painter(-0.2, -0.36 * size, 0, 'climb', false, true);
    // Two carry the paint
    const there = shop.small(0.42, 0.02, 1, 'carry', 'runner', false, undefined, 0.23);
    shop.small(0.66, 0.02, 1, 'carry', 'sailor', true, undefined, 0.23);
    paintBowl(shop, 0.54, there ? -0.13 : 0.03);
  },
  // On the great plate the ship has reached the rim
  (shop, size) => {
    const { pen, tones, wood } = shop;
    const r = 0.36 * size;
    for (const s of [-1, 1]) pen.limb(wood, [[s * 0.03, -0.9 * size], [s * 0.26, 0.02]], [0.014, 0.014]);
    pen.box(wood, -0.3, -0.13, 0.6, 0.035, 0.008);
    pen.ball(tones.dark, 0, -0.13 - r, r, r, 0, 0.02);
    pen.ball(tones.clay, 0, -0.13 - r, r * 0.8, r * 0.8, 0, 0);
    for (let i = 0; i < 22; i++) pen.disc(tones.clay, ...polar(r * 0.9, (i / 22) * TAU, 0, -0.13 - r), r * 0.05);
    pen.at(0.12 * size, -0.13 - r * 0.62, 0.42 * size, (p) => painted.ship(p, tones.dark, tones.clay), 0.04, false, 0.03);
    shop.small(0.13 * size, -0.13 - r * 0.72, 0, 'row', 'sailor', true, undefined, 0.22);
    shop.painter(-0.52, 0.01, 0, 'stand', false, true);
    shop.small(0.5, 0.015, 1, 'scold', 'hero', true, undefined, 0.27);
    paintBowl(shop, -0.32, 0.03);
  },
];

/** The head and neck of a galloping horse, about one unit wide */
function horseHead(pen: Pen, on: string, off: string) {
  pen.form(on, blobOf([[-0.5, 0.3], [-0.24, -0.1], [-0.06, -0.5], [0.06, -0.78], [0.13, -0.56], [0.36, -0.36], [0.56, -0.12], [0.54, 0.02], [0.4, 0.04], [0.18, -0.1], [0.08, 0.12], [-0.02, 0.4], [-0.3, 0.5]]), 0.035, off);
  for (const [x, y] of [[-0.08, -0.52], [-0.18, -0.34], [-0.28, -0.14], [-0.4, 0.04]]) pen.limb(on, [[x + 0.04, y], [x - 0.12, y - 0.1], [x - 0.24, y + 0.02]], [0.05, 0.045, 0.012], 0.025);
  pen.disc(off, 0.16, -0.36, 0.055, 0.04);
  pen.disc(on, 0.17, -0.36, 0.022);
  pen.curve(off, 0.03, [[0.5, -0.02], [0.4, -0.06], [0.34, -0.1]]);
  pen.curve(off, 0.025, [[-0.02, -0.42], [0.02, -0.16], [-0.12, 0.14]]);
}

// scheme-mode: semantic
export const vasePainterWorkshop: PatternGenerator = {
  name: 'vase-painter-workshop',
  displayName: 'Vase Painter Workshop',
  description: 'In the workshop of a vase painter the painted figures climb down from pots of clay and black to correct him: a hero wants a better nose, an octopus will not fit, wrestlers take the table and a horse never ends.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const vaseSize = getParam(options, paramDefs, 'vaseSize');
    const painting = getParam(options, paramDefs, 'painting');
    const helpers = getParam(options, paramDefs, 'helpers');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.56, 140);
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const [slideX, slideY, firstScene, strideRoll, firstHue, firstBand] = rolls(rand, 6);
    const cellAt = forkPlaces(rand);
    const shelfAt = forkPlaces(rand);
    const crewAt = forkPlaces(rand);
    const stride = pick([1, 2, 4, 5, 7, 8], strideRoll);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.31, 1.36];
    const [offX, offY] = [(slideX - 0.5) * across, 0.42 + (slideY - 0.5) * 0.2];
    const reach = halfX + 0.2;
    const line = lerpColor(ink, brights[0], 0.06);
    const warm = look.single ? lerpColor(ink, pale, 0.56) : lerpColor(near(look, 16, 0.55), near(look, 38, 0.62), 0.35);
    const tones: Tones = { clay: toned(look, warm, look.single ? (night ? 0.74 : 0.62) : 0.56), dark: look.single && night ? lerpColor(ink, pale, 0.05) : lerpColor(ink, warm, 0.08), shine: pale };
    const wood = toned(look, near(look, 30, 0.4), night ? 0.36 : 0.42);
    // The painters wear everything but clay
    const cloth = brights.filter((color) => distinct(tones.clay, [color, pale], 90) === color).map((color) => toned(look, color, night ? 0.6 : 0.44));
    const clothes = cloth.length > 0 ? cloth : [toned(look, brights[0], 0.8)];

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const top = ground + 0.15 - down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const hue = clothes[wrap(row + Math.floor(firstHue * 7), clothes.length)];
      const wall = night ? toned(look, lerpColor(bg, hue, 0.5), look.single ? 0.19 : 0.27) : toned(look, lerpColor(pale, hue, look.single ? 0.16 : 0.32), look.single ? 0.86 : 0.8);
      const panel = night ? toned(look, wall, look.single ? 0.13 : 0.2) : lerpColor(wall, hue, look.single ? 0.24 : 0.34);
      pen.flat(wall, -reach, top, reach * 2, down);
      // Painted lower part of the wall, with a border of our own
      pen.flat(panel, -reach, ground - 0.42, reach * 2, 0.42);
      pen.flat(lerpColor(panel, line, 0.35), -reach, ground - 0.435, reach * 2, 0.016);
      for (let i = Math.floor((-halfX - shift) / 0.12) - 1; i * 0.12 + shift < halfX + 0.1; i++) pen.disc(lerpColor(panel, line, 0.3), shift + i * 0.12, ground - 0.47, 0.014);
      for (let i = Math.floor((-halfX - shift) / 0.9) - 1; i * 0.9 + shift < halfX + 0.4; i++) {
        const [a, b] = rolls(shelfAt(row, i, 9), 2);
        const [x, y] = [shift + (i + a) * 0.9, ground - 0.6 - b * 0.16];
        pen.curve(withAlpha(line, 0.22), 0.007, [[x, y], [x + 0.05, y + 0.06], [x + 0.03, y + 0.12], [x + 0.09, y + 0.17]]);
      }

      const glazeOf = (black: boolean, k: number): Glaze => ({ tones, black, bands: k + row + Math.floor(firstBand * 6), painting });
      // The upper shelf with small pots
      const shelf = ground - 0.98;
      pen.flat(withAlpha(line, 0.2), -reach, shelf + 0.035, reach * 2, 0.035);
      const step = 0.23;
      const names: readonly FormName[] = ['jug', 'kylix', 'amphora', 'skyphos', 'lekythos', 'pelike', 'cooler', 'hydria', 'krater', 'storage'];
      for (let i = Math.floor((-halfX - shift) / step) - 1; i * step + shift < halfX + 0.3; i++) {
        const [what, tall, tone, there, turn] = rolls(shelfAt(row, i, 1), 5);
        const x = shift + i * step;
        if (there < 0.1) for (const [dx, a] of [[-0.03, -0.25], [0, 0], [0.03, 0.22]]) {
          pen.limb(wood, [[x + dx * 0.4, shelf - 0.05], [x + dx * 2, shelf - 0.17]], [0.006, 0.005]);
          pen.disc(tones.dark, x + dx * 2 + a * 0.02, shelf - 0.18, 0.011, 0.02);
        }
        if (there < 0.1) pen.box(tones.clay, x - 0.035, shelf - 0.08, 0.07, 0.08, 0.01);
        else pen.at(x, shelf, 0.17 + tall * 0.05, (p) => drawPot(p, FORMS[pick(names, what)], { ...glazeOf(tone < 0.5, i), painting: Math.min(painting, 0.5) }, PICTURES.empty), 0, turn < 0.5);
      }
      pen.box(wood, -reach, shelf, reach * 2, 0.04, 0);
      for (let i = Math.floor((-halfX - shift) / across) - 1; i * across + shift < halfX + 0.2; i++) pen.poly(deep(look, wood, 0.2), [[shift + (i + 0.5) * across - 0.02, shelf + 0.04], [shift + (i + 0.5) * across + 0.02, shelf + 0.04], [shift + (i + 0.5) * across + 0.012, shelf + 0.14], [shift + (i + 0.5) * across - 0.012, shelf + 0.14]]);

      // Floor
      const floor = night ? toned(look, wood, 0.24) : lerpColor(wood, pale, 0.45);
      pen.flat(floor, -reach, ground - 0.02, reach * 2, 0.15);
      pen.flat(line, -reach, ground - 0.024, reach * 2, 0.01);
      for (let i = Math.floor((-halfX - shift) / 0.34) - 1; i * 0.34 + shift < halfX + 0.1; i++) pen.line(withAlpha(line, 0.35), 0.007, [shift + i * 0.34, ground - 0.02], [shift + i * 0.34 - 0.03, ground + 0.13]);
      pen.box(deep(look, wood, 0.25), -reach, ground + 0.11, reach * 2, 0.05, 0);

      const first = Math.floor((-halfX - shift) / across) - 1;
      const last = Math.ceil((halfX - shift) / across) + 1;
      for (let col = first; col <= last; col++) {
        const [side, grow] = rolls(cellAt(row, col), 2);
        const serial = col + row * 4;
        const scene = SCENES[wrap(serial * stride + Math.floor(firstScene * SCENES.length), SCENES.length)];
        pen.at(shift + col * across, ground + 0.03, 1, (spot) => {
          spot.disc(withAlpha(line, 0.2), 0, 0.012, 0.56, 0.026);
          const shop: Shop = {
            pen: spot,
            look,
            tones,
            wood,
            line,
            glaze: glazeOf,
            painter: (x, y, k, pose, mirror = false, tool = false) => {
              const own = crewAt(row, col, k);
              const wear = wearOf(look, own, wall, clothes);
              const [hat, apron] = rolls(own, 2);
              Object.assign(wear, { hat: hat < 0.5 ? 'band' : 'none', hatColor: distinct(wear.hair, [pale, clothes[0], ink], 80) });
              spot.at(x, y, 0.5, (p) => drawPerson(p, wear, PAINTERS[pose], {
                chest: apron < 0.7 ? (body) => {
                  // An apron with traces of work
                  body.box(light(look, wood, 0.6), -0.05, 0.1, 0.1, 0.24, 0.016, 0.008);
                  for (const [dx, dy, r] of [[-0.02, 0.17, 0.011], [0.02, 0.22, 0.014], [-0.01, 0.29, 0.01]]) body.disc(dx < 0 ? tones.dark : tones.clay, dx, dy, r);
                } : undefined,
                held: [null, tool ? (h) => h.at(0, 0, 1, (b) => {
                  b.limb(light(look, wood, 0.3), [[-0.05, 0.02], [0.1, -0.02]], [0.009, 0.007]);
                  b.limb(tones.dark, [[0.1, -0.02], [0.15, -0.032]], [0.014, 0.003]);
                }, -0.1) : null],
              }), 0, mirror, 0.014);
            },
            small: (x, y, k, pose, gear, mirror = false, held, size = 0.25, turn = 0) => {
              if (k > 0 && crewAt(row, col, 20 + k)() >= helpers) return false;
              spot.at(x, y, size * 1.12, (p) => paintedFigure(p, tones.dark, tones.clay, LIVELY[pose], gear, held), turn, mirror, 0.02);
              return true;
            },
          };
          scene(shop, vaseSize * (0.96 + grow * 0.08));
        }, 0, side < 0.5);
      }
    }
    ctx.restore();
  },
};
