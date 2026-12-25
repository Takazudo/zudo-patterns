import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cookieSize', label: 'Cookie Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'icing', label: 'Icing', min: 0.15, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'bakers', label: 'Bakers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.7 }),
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

interface Kit {
  look: Look;
  sky: string;
  line: string;
  dough: string;
  baked: string;
  brown: string;
  wood: string;
  metal: string;
  glow: string;
  sugar: string;
  creams: readonly string[];
  cloths: readonly string[];
}

// ── Stars ─────────

interface Form {
  points: number;
  /** Radius of the notches */
  notch: number;
  /** Radius of every second point */
  other: number;
  round: number;
  twist: number;
}
/** Six points keep a deep notch, so that the star never looks like two triangles */
const FORMS: readonly Form[] = [
  { points: 5, notch: 0.54, other: 1, round: 0.16, twist: 0 },
  { points: 8, notch: 0.5, other: 0.7, round: 0.08, twist: 0 },
  { points: 7, notch: 0.56, other: 1, round: 0.1, twist: 0 },
  { points: 4, notch: 0.42, other: 1, round: 0.12, twist: 0 },
  { points: 12, notch: 0.62, other: 0.8, round: 0.05, twist: 0 },
  { points: 5, notch: 0.64, other: 1, round: 0.34, twist: 0 },
  { points: 6, notch: 0.4, other: 1, round: 0.13, twist: 0 },
  { points: 10, notch: 0.56, other: 0.76, round: 0.06, twist: 0 },
  { points: 5, notch: 0.5, other: 1, round: 0.13, twist: 0.34 },
  { points: 9, notch: 0.6, other: 1, round: 0.07, twist: 0 },
  { points: 8, notch: 0.56, other: 1, round: 0.12, twist: 0.14 },
  { points: 11, notch: 0.68, other: 1, round: 0.06, twist: 0 },
];

function starOf({ points, notch, other, round, twist }: Form, scale = 1, dx = 0, dy = 0, softer = 0) {
  const spots = Array.from({ length: points * 2 }, (_, i): Dot => {
    const angle = (i / points) * Math.PI - Math.PI / 2;
    return i % 2 ? polar(notch * scale, angle + twist, dx, dy) : polar((i % 4 ? (points % 2 ? 1 : other) : 1) * scale, angle, dx, dy);
  });
  return (c: Ctx) => {
    const n = spots.length;
    c.moveTo(...between(spots[n - 1], spots[0], 0.5));
    spots.forEach((spot, i) => {
      const [before, next] = [spots[(i + n - 1) % n], spots[(i + 1) % n]];
      const [ax, ay, bx, by] = [before[0] - spot[0], before[1] - spot[1], next[0] - spot[0], next[1] - spot[1]];
      const [a, b] = [Math.hypot(ax, ay), Math.hypot(bx, by)];
      const half = Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (a * b)))) / 2;
      const most = Math.min(a, b) * 0.48 * Math.tan(half);
      c.arcTo(...spot, ...between(spot, next, 0.5), Math.min(most, ((i % 2 ? 0.05 : round) + softer) * scale));
    });
    c.closePath();
  };
}

const ICINGS = 13;

/** `icing` is one of the kinds, or -1 for a cookie as it comes from the oven */
function cookie(pen: Pen, kit: Kit, x: number, y: number, r: number, form: number, icing: number, hue: number, turn = 0) {
  const { look, baked, brown, creams, sugar } = kit;
  const shape = FORMS[wrap(form, FORMS.length)];
  const fine = pen.pixel * r > 17;
  pen.at(x, y, r, (p) => {
    const full = starOf(shape);
    p.form(deep(look, brown, 0.34), starOf(shape, 1, Math.sin(turn) * 0.13, Math.cos(turn) * 0.13));
    p.form(brown, full, 0.05);
    p.form(lerpColor(brown, baked, 0.6), starOf(shape, 0.92, 0, 0, 0.03), 0);
    p.form(baked, starOf(shape, 0.84, 0, 0, 0.06), 0);
    const cream = creams[wrap(hue, creams.length)];
    const mark = distinct(cream, [creams[wrap(hue + 2, creams.length)], creams[wrap(hue + 1, creams.length)], sugar, look.ink], 110);
    const third = distinct(cream, [creams[wrap(hue + 3, creams.length)], sugar, look.ink], 110);
    const glaze = starOf(shape, 0.76, 0, 0, 0.09);
    const coat = () => {
      p.form(cream, glaze, 0.045, deep(look, cream, 0.4));
      if (fine) p.arc(light(look, cream, 0.6), 0.05, 0, 0, shape.notch * 0.6, Math.PI * 1.08, Math.PI * 1.42);
    };
    const inside = starOf(shape, 0.88, 0, 0, 0.05);
    if (icing < 0) {
      for (let i = 0; i < 6; i++) p.disc(brown, ...polar(shape.notch * 0.5, (i / 6) * TAU), 0.045);
      p.disc(brown, 0, 0, 0.045);
    } else if (icing === 0) { // Sprinkles
      coat();
      if (fine) p.clip(glaze, () => {
        for (let i = 0; i < 26; i++) {
          const at = polar(0.72 * Math.sqrt((i + 0.4) / 26), i * 2.4);
          p.line([mark, third, sugar][i % 3], 0.075, at, polar(0.09, i * 1.7, ...at));
        }
      });
    } else if (icing === 1) { // Pearls round the middle
      coat();
      for (let i = 0; i < 10; i++) p.ball(mark, ...polar(shape.notch * 0.58, (i / 10) * TAU), 0.075, undefined, 0, 0.03);
      p.ball(third, 0, 0, 0.13, undefined, 0, 0.03);
    } else if (icing === 2) p.clip(inside, () => { // Dipped on one side
      p.form(cream, (c) => traceSmooth(c, [[-1.1, 0.42], [-0.6, 0.2], [-0.2, 0.26], [0.2, -0.12], [0.56, -0.16], [1.1, -0.5], [1.4, 1.4], [-1.4, 1.4]]), 0.045, deep(look, cream, 0.4));
      for (let i = 0; i < 9; i++) p.disc(mark, -0.56 + (i % 5) * 0.29 + Math.floor(i / 5) * 0.12, 0.42 + Math.floor(i / 5) * 0.26 - (i % 5) * 0.09, 0.055);
    });
    else if (icing === 3) p.clip(inside, () => { // A thin thread, to and fro
      const thread = Array.from({ length: 11 }, (_, i): Dot => [-0.9 + i * 0.18, i % 2 ? -0.95 : 0.95]);
      p.line(deep(look, cream, 0.35), 0.15, ...thread);
      p.line(cream, 0.1, ...thread);
    });
    else if (icing === 4) { // Star in star
      for (const [k, tone] of [[0.72, cream], [0.48, mark], [0.24, third]] as const) {
        p.stroke(deep(look, tone, 0.4), 0.15, starOf(shape, k, 0, 0, 0.06));
        p.stroke(tone, 0.095, starOf(shape, k, 0, 0, 0.06));
      }
    } else if (icing === 5) { // Two colours
      coat();
      p.form(mark, starOf(shape, 0.48, 0, 0, 0.05), 0.035);
      p.disc(third, 0, 0, 0.11);
    } else if (icing === 6) { // Jam
      const jam = near(look, 350, 0.46);
      for (let i = 0; i < 14; i++) p.disc(sugar, ...polar(shape.notch * 0.94, (i / 14) * TAU + 0.1), 0.045);
      p.ball(jam, 0, 0, shape.notch * 0.7, undefined, 0, 0.06);
      p.arc(light(look, jam, 0.7), 0.07, 0, 0, shape.notch * 0.44, Math.PI * 1.05, Math.PI * 1.5);
    } else if (icing === 7) p.clip(inside, () => { // Coarse sugar
      for (let i = 0; i < 30; i++) {
        const [sx, sy] = polar(0.84 * Math.sqrt((i + 0.3) / 30), i * 2.4);
        p.facet(i % 4 ? sugar : cream, [sx - 0.055, sy], [sx, sy - 0.07], [sx + 0.055, sy], [sx, sy + 0.07]);
      }
    });
    else if (icing === 8) { // A net
      coat();
      p.clip(glaze, () => {
        for (let i = -4; i <= 4; i++) for (const s of [-1, 1]) p.line(mark, 0.05, [i * 0.25 - 0.8, -0.8 * s], [i * 0.25 + 0.8, 0.8 * s]);
      });
      p.stroke(mark, 0.07, glaze);
    } else if (icing === 9) { // A face
      coat();
      const eye = distinct(cream, [look.ink, look.pale], 90);
      for (const s of [-1, 1]) {
        p.disc(eye, s * 0.19, -0.05, 0.055, 0.075);
        p.disc(lerpColor(cream, near(look, 6, 0.5), 0.55), s * 0.32, 0.12, 0.09, 0.06);
      }
      p.arc(eye, 0.055, 0, 0.08, 0.12, 0.12 * Math.PI, 0.88 * Math.PI);
    } else if (icing === 10) { // Icing that runs down
      p.clip(inside, () => p.form(cream, (c) => {
        c.moveTo(-1.2, -1.2);
        c.lineTo(-1.2, 0);
        for (let i = 0; i < 8; i++) {
          const low = [0.3, 0.05, 0.42, 0.16, 0.5, 0.1, 0.34, 0.2][i];
          c.bezierCurveTo(-1.2 + i * 0.3, low + 0.12, -0.9 + i * 0.3, low + 0.12, -0.9 + i * 0.3, -0.02);
        }
        c.lineTo(1.2, -1.2);
        c.closePath();
      }, 0.045, deep(look, cream, 0.4)));
      for (const [dx, dy] of [[0, -0.52], [-0.26, -0.2], [0.24, -0.24], [0, -0.06]]) p.ball(mark, dx, dy, 0.07, undefined, 0, 0.025);
    } else if (icing === 11) { // A snail
      coat();
      p.clip(glaze, () => p.curve(mark, 0.1, Array.from({ length: 34 }, (_, i): Dot => polar(0.03 + i * 0.021, i * 0.52))));
    } else { // A line to each point, with a pearl
      const [step, long] = [TAU / shape.points, 0.68];
      for (let i = 0; i < shape.points; i++) {
        const reach = i % 2 && shape.points % 2 === 0 ? long * shape.other : long;
        p.line(cream, 0.085, [0, 0], polar(reach, i * step - Math.PI / 2));
        p.ball(mark, ...polar(reach, i * step - Math.PI / 2), 0.085, undefined, 0, 0.03);
      }
      p.ball(third, 0, 0, 0.17, undefined, 0, 0.03);
    }
  }, turn, false, 0.075);
}
function raw(pen: Pen, kit: Kit, x: number, y: number, r: number, form: number, turn = 0) {
  const shape = FORMS[wrap(form, FORMS.length)];
  pen.at(x, y, r, (p) => {
    p.form(deep(kit.look, kit.dough, 0.3), starOf(shape, 1, Math.sin(turn) * 0.14, Math.cos(turn) * 0.14));
    p.form(kit.dough, starOf(shape), 0.05);
  }, turn, false, 0.08);
}

// ── Mice. They look to the right. ─────────

interface MouseLook {
  hands?: readonly [Dot, Dot];
  hat?: boolean;
  coat?: string;
  mirror?: boolean;
  turn?: number;
}
function mouse(pen: Pen, kit: Kit, x: number, y: number, size: number, { hands = [[0.42, -0.4], [0.36, -0.34]], hat = true, coat, mirror = false, turn = 0 }: MouseLook = {}) {
  const { look } = kit;
  const fur = look.night ? lerpColor(look.ink, look.pale, 0.62) : lerpColor(look.ink, look.pale, 0.56);
  const pink = lerpColor(near(look, 8, 0.62), look.pale, 0.25);
  pen.at(x, y, size, (p) => {
    p.curve(deep(look, pink, 0.3), 0.07, [[-0.16, -0.1], [-0.5, -0.04], [-0.62, -0.26], [-0.84, -0.3]]);
    for (const s of [-0.12, 0.12]) p.ball(pink, s + 0.05, -0.03, 0.13, 0.055);
    p.limb(deep(look, fur, 0.2), [[0.1, -0.5], hands[0]], [0.07, 0.045]);
    p.blob(fur, [[0.04, -0.72], [0.22, -0.44], [0.24, -0.14], [0, -0.03], [-0.25, -0.14], [-0.2, -0.46]]);
    if (coat) {
      const body = (c: Ctx) => traceSmooth(c, [[0.04, -0.66], [0.22, -0.44], [0.25, -0.16], [0, -0.1], [-0.26, -0.16], [-0.2, -0.46]]);
      p.form(coat, body);
      for (const dy of [-0.46, -0.28]) p.disc(look.pale, 0.12, dy, 0.03);
    }
    const nearArm = () => {
      p.limb(fur, [[0.02, -0.5], hands[1]], [0.07, 0.045]);
      p.ball(pink, ...hands[1], 0.055, undefined, 0, 0.03);
    };
    // A raised arm goes up behind the ears
    if (hands[1][1] < -0.85) nearArm();
    p.ball(fur, 0.16, -1.02, 0.17);
    p.blob(fur, [[-0.16, -0.94], [0.1, -1.04], [0.34, -0.88], [0.56, -0.7], [0.3, -0.6], [-0.06, -0.62]]);
    p.ball(fur, -0.1, -1.0, 0.22);
    p.disc(pink, -0.1, -1.0, 0.13);
    p.ball(pink, 0.55, -0.71, 0.055, undefined, 0, 0.03);
    p.disc(look.ink, 0.27, -0.82, 0.042, 0.05);
    p.arc(look.ink, 0.03, 0.34, -0.72, 0.08, 0.2, 2);
    if (hat) p.at(0.1, -1.0, 0.2, (cap) => drawHat(cap, 'baker', look.pale, false), 0.12);
    if (hands[1][1] >= -0.85) nearArm();
  }, turn, mirror, 0.05);
}

// ── Things in the bakery ─────────

function sack(pen: Pen, kit: Kit, x: number, y: number, size: number, turn = 0) {
  const { look } = kit;
  const cloth = lerpColor(kit.dough, kit.brown, 0.24);
  pen.at(x, y, size, (p) => {
    p.blob(cloth, [[-0.2, -0.84], [0.2, -0.84], [0.46, -0.6], [0.5, -0.1], [0.3, 0], [-0.3, 0], [-0.5, -0.1], [-0.46, -0.6]]);
    p.blob(light(look, cloth, 0.3), [[-0.14, -0.84], [-0.3, -1.04], [-0.04, -0.98], [0.1, -1.08], [0.28, -1.02], [0.14, -0.84]]);
    p.line(kit.cloths[0], 0.07, [-0.17, -0.84], [0.17, -0.84]);
    p.form(kit.cloths[1 % kit.cloths.length], starOf(FORMS[0], 0.24, 0, -0.4), 0);
  }, turn, false, 0.045);
}
function tray(pen: Pen, kit: Kit, x: number, y: number, half: number, form: number) {
  for (let i = 0; i < 3; i++) cookie(pen, kit, x + (i - 1) * half * 0.62, y - half * 0.26, half * 0.31, form + i * 2, pen.pixel * half > 26 ? form + i * 5 : -1, form + i);
  pen.box(kit.metal, x - half, y - half * 0.1, half * 2, half * 0.17, half * 0.06, 0.014);
}
function ladder(pen: Pen, kit: Kit, from: Dot, to: Dot, half: number, count: number) {
  const { line, wood } = kit;
  for (const [color, more] of [[line, 0.018], [wood, 0]] as const) {
    for (const s of [-1, 1]) pen.line(color, 0.024 + more, [from[0] + s * half, from[1]], [to[0] + s * half * 0.8, to[1]]);
    for (let i = 1; i <= count; i++) {
      const [x, y] = between(from, to, i / (count + 0.6));
      pen.line(color, 0.016 + more, [x - half, y], [x + half, y]);
    }
  }
}
/** A cone of cloth with a nozzle; the hand holds the top */
function pipingBag(pen: Pen, kit: Kit, color: string, turn: number) {
  pen.at(0, 0, 1, (p) => {
    p.poly(color, [[-0.075, -0.07], [0.075, -0.07], [0.022, 0.15], [-0.022, 0.15]]);
    p.poly(kit.metal, [[-0.022, 0.15], [0.022, 0.15], [0.01, 0.21], [-0.01, 0.21]]);
    p.blob(color, [[0, -0.06], [0.07, -0.14], [0, -0.12], [-0.07, -0.15]]);
  }, turn);
}

// ── What happens on a sheet of dough. Every scene stands on y = 0, between -0.7 and 0.7, below 1. ─────────

interface Stage {
  kit: Kit;
  /** A number that gives other cookies in every place */
  serial: number;
  size: number;
  person: (pen: Pen, k: number, x: number, y: number, pose: Pose, change?: Partial<Wear>, extra?: Extras, size?: number, mirror?: boolean) => void;
}
interface Scene {
  people: boolean;
  draw: (pen: Pen, stage: Stage) => void;
}

const REACH: Pose = { hip: [0, -0.45], neck: [0.05, -0.77], hands: [[0.3, -0.84], [0.33, -0.72]], feet: [[-0.1, 0], [0.1, 0]], mood: 'smile' };
const CARRY: Pose = { hip: [0, -0.45], neck: [-0.03, -0.77], hands: [[0.24, -0.62], [0.27, -0.56]], feet: [[-0.13, 0], [0.13, 0]], mood: 'smile' };
const LIFT: Pose = { hip: [0, -0.45], neck: [0.01, -0.77], hands: [[-0.14, -1.06], [0.18, -1.04]], feet: [[-0.1, 0], [0.1, 0]], arms: [1, -1], mood: 'laugh' };
const SIT: Pose = { hip: [0, -0.07], neck: [-0.02, -0.39], hands: [[0.2, -0.32], [0.22, -0.26]], feet: [[0.4, -0.01], [0.42, 0]], mood: 'smile' };

const SCENES: readonly Scene[] = [
  { people: true, draw: (pen, { kit, person, serial, size }) => { // The big one gets its icing
    const r = 0.42 * Math.min(1.1, size);
    cookie(pen, kit, 0.2, -r * 0.94, r, serial, wrap(serial, 2) ? 12 : 4, serial, 0.06);
    ladder(pen, kit, [-0.44, 0], [-0.32, -0.46], 0.085, 4);
    person(pen, 0, -0.38, -0.27, { hip: [0, -0.44], neck: [0.05, -0.76], hands: [[0.24, -0.86], [0.36, -0.7]], feet: [[-0.05, 0], [0.05, 0]], mood: 'puff' }, {}, { held: [null, (hand) => pipingBag(hand, kit, kit.creams[wrap(serial + 1, kit.creams.length)], -1.1)] }, 0.5);
    mouse(pen, kit, 0.52, 0, 0.27, { mirror: true, hands: [[0.44, -0.78], [0.42, -0.6]], coat: kit.cloths[0] });
  } },
  { people: false, draw: (pen, { kit, serial }) => { // A star passes over many heads
    for (let i = 0; i < 4; i++) mouse(pen, kit, -0.5 + i * 0.32, (i % 2) * 0.012, 0.3, { hands: [[-0.06, -1.36], [0.18, -1.34]], hat: i !== 1, coat: kit.cloths[wrap(serial + i, kit.cloths.length)] });
    pen.at(0, -0.56, 1, (p) => {
      p.ctx.scale(1, 0.62);
      cookie(p, kit, 0, 0, 0.42, serial, wrap(serial, 2) ? 0 : 5, serial, 0.3);
    });
    mouse(pen, kit, -0.02, -0.56, 0.27, { hands: [[0.3, -0.7], [0.46, -1.0]], coat: kit.creams[0] });
    pen.line(kit.line, 0.026, [0.1, -0.83], [0.17, -0.96]);
    pen.ball(kit.metal, 0.18, -0.97, 0.028, 0.038, 0.4, 0.01);
  } },
  { people: true, draw: (pen, { kit, person, serial }) => { // A round oven
    const { look, glow, metal } = kit;
    const enamel = kit.cloths[wrap(serial, kit.cloths.length)];
    pen.limb(metal, [[0.44, -0.7], [0.46, -0.94]], [0.05, 0.05], 0.014);
    pen.box(metal, 0.38, -0.98, 0.16, 0.05, 0.015, 0.014);
    for (const x of [0.02, 0.46]) pen.poly(kit.wood, [[x - 0.05, -0.1], [x + 0.05, -0.1], [x + 0.03, 0.02], [x - 0.03, 0.02]]);
    pen.ball(enamel, 0.24, -0.43, 0.42, 0.4);
    pen.arc(light(look, enamel, 0.45), 0.03, 0.24, -0.43, 0.35, Math.PI * 1.1, Math.PI * 1.45);
    pen.ball(metal, 0.24, -0.41, 0.29);
    pen.disc(deep(look, near(look, 14, 0.4), 0.35), 0.24, -0.41, 0.245);
    pen.disc(near(look, 24, 0.56), 0.24, -0.36, 0.2, 0.17);
    pen.disc(glow, 0.24, -0.34, 0.15, 0.12);
    for (const y of [-0.46, -0.28]) {
      for (let i = 0; i < 3; i++) cookie(pen, kit, 0.11 + i * 0.13, y - 0.03, 0.058, serial + i, -1, 0);
      pen.line(kit.line, 0.016, [0.02, y + 0.035], [0.46, y + 0.035]);
    }
    for (let i = 0; i < 4; i++) pen.ball(i === wrap(serial, 4) ? glow : metal, 0.12 + i * 0.08, -0.775, 0.018, undefined, 0, 0.01);
    person(pen, 0, -0.46, 0, REACH, {}, { held: [null, (hand) => {
      hand.line(kit.line, 0.045, [-0.26, 0.1], [0.5, -0.08]);
      hand.line(kit.wood, 0.024, [-0.26, 0.1], [0.5, -0.08]);
      hand.ball(kit.wood, 0.58, -0.09, 0.15, 0.045, -0.2, 0.02);
      cookie(hand, kit, 0.58, -0.17, 0.12, serial + 4, -1, 0, 0.2);
    }] }, 0.56);
  } },
  { people: true, draw: (pen, { kit, person, serial }) => { // A nap on the flour
    const { look } = kit;
    sack(pen, kit, -0.38, 0, 0.42);
    sack(pen, kit, 0.44, 0, 0.42, 0.05);
    sack(pen, kit, 0.03, 0.01, 0.43, -0.03);
    person(pen, 0, 0.0, -0.38, { hip: [0.08, -0.07], neck: [-0.24, -0.12], hands: [[-0.02, -0.18], [0.02, -0.21]], feet: [[0.52, 0.02], [0.54, -0.05]], nod: 0.1, mood: 'sleep' }, { style: 6 }, {}, 0.66);
    // A sheet of dough is a good blanket
    const quilt = (c: Ctx) => traceSmooth(c, [[-0.06, -0.55], [0.12, -0.56], [0.34, -0.47], [0.38, -0.3], [0.24, -0.24], [0.1, -0.29], [-0.04, -0.25], [-0.09, -0.38]]);
    pen.form(kit.dough, quilt);
    for (const [x, y, f] of [[0.03, -0.4, 0], [0.19, -0.38, 3]]) pen.form(kit.cloths[0], starOf(FORMS[f], 0.062, x, y), 0.01);
    mouse(pen, kit, 0.57, -0.36, 0.25, { mirror: true, hands: [[0.6, -0.3], [0.66, -0.4]], coat: kit.cloths[wrap(serial, kit.cloths.length)] });
    for (const [x, y, r] of [[-0.42, -0.72, 0.03], [-0.5, -0.82, 0.045], [-0.42, -0.94, 0.065]]) pen.form(light(look, kit.glow, 0.3), starOf(FORMS[0], r, x, y), 0.01);
  } },
  { people: true, draw: (pen, { kit, person, serial }) => { // Too many trays
    person(pen, 0, -0.08, 0, CARRY, {}, { held: [null, (hand) => {
      for (let i = 0; i < 3; i++) tray(hand, kit, 0.1 + Math.sin(i * 1.4) * 0.05, -0.02 - i * 0.2, 0.26, serial + i * 3);
      mouse(hand, kit, 0.06, -0.6, 0.34, { hands: [[0.4, -0.9], [-0.36, -0.94]], coat: kit.cloths[0] });
    }] }, 0.62);
    mouse(pen, kit, -0.5, 0, 0.3, { hands: [[0.42, -0.9], [0.44, -0.72]], coat: kit.cloths[wrap(serial + 1, kit.cloths.length)] });
    cookie(pen, kit, 0.54, -0.07, 0.1, serial, serial % 5, serial, 0.5);
  } },
  { people: true, draw: (pen, { kit, person, serial }) => { // The big bowl
    const { look } = kit;
    const clay = kit.cloths[wrap(serial + 1, kit.cloths.length)];
    pen.box(kit.wood, -0.58, -0.2, 0.3, 0.05, 0.01);
    for (const x of [-0.54, -0.32]) pen.line(kit.wood, 0.035, [x, -0.15], [x, 0]);
    person(pen, 0, -0.43, -0.2, { ...REACH, hands: [[0.32, -0.7], [0.36, -0.8]], mood: 'laugh' }, {}, {}, 0.54);
    pen.line(kit.line, 0.05, [-0.27, -0.72], [0.12, -0.42]);
    pen.line(kit.wood, 0.03, [-0.27, -0.72], [0.12, -0.42]);
    pen.ball(deep(look, clay, 0.3), 0.18, -0.46, 0.44, 0.1);
    pen.blob(kit.dough, [[-0.2, -0.46], [-0.04, -0.56], [0.14, -0.52], [0.3, -0.62], [0.46, -0.52], [0.58, -0.45], [0.4, -0.38], [0, -0.38]]);
    mouse(pen, kit, 0.3, -0.5, 0.27, { hands: [[0.36, -0.94], [-0.3, -0.96]] });
    const bowl = (c: Ctx) => {
      c.moveTo(-0.27, -0.46);
      c.bezierCurveTo(-0.24, -0.08, 0, 0, 0.18, 0);
      c.bezierCurveTo(0.36, 0, 0.6, -0.08, 0.63, -0.46);
      c.quadraticCurveTo(0.18, -0.3, -0.27, -0.46);
      c.closePath();
    };
    pen.form(clay, bowl);
    pen.clip(bowl, () => {
      pen.curve(look.pale, 0.03, [[-0.3, -0.3], [0.18, -0.17], [0.66, -0.3]]);
      for (let i = 0; i < 7; i++) pen.form(look.pale, starOf(FORMS[0], 0.035, -0.12 + i * 0.1, -0.2 + Math.abs(i - 3) * -0.018 + 0.1), 0);
    });
    pen.blob(kit.dough, [[0.4, -0.42], [0.48, -0.44], [0.5, -0.28], [0.46, -0.2], [0.42, -0.28]], 0.012);
    for (const [x, s] of [[-0.12, 1], [0.6, -1]]) pen.form(look.pale, (c) => {
      c.arc(x, -0.045, 0.05, 0, Math.PI);
      for (let i = 0; i < 5; i++) c.lineTo(x - 0.05 + i * 0.025, -0.045 - (i % 2 ? 0.02 * s : 0));
      c.closePath();
    });
  } },
  { people: true, draw: (pen, { kit, person, serial }) => { // The cutter comes down
    const { look, metal } = kit;
    const form = FORMS[wrap(serial, FORMS.length)];
    person(pen, 0, -0.26, 0, LIFT, {}, {}, 0.58);
    pen.at(-0.25, -0.76, 1, (p) => {
      p.stroke(deep(look, metal, 0.72), 0.062, starOf(form, 0.21));
      p.stroke(metal, 0.036, starOf(form, 0.21));
      p.stroke(light(look, metal, 0.7), 0.012, starOf(form, 0.215));
    });
    [[0.2, -0.045, 0], [0.42, -0.045, 0.1], [0.3, -0.15, 0.4], [0.52, -0.15, -0.3], [0.38, -0.26, 0.2]].forEach(([x, y, turn], i) => pen.at(x, y, 1, (p) => {
      p.ctx.scale(1, 0.6);
      raw(p, kit, 0, 0, 0.13, serial + i, turn);
    }));
    mouse(pen, kit, 0.4, -0.3, 0.29, { hands: [[0.32, -1.24], [-0.16, -1.24]], coat: kit.cloths[wrap(serial, kit.cloths.length)] });
    raw(pen, kit, 0.42, -0.73, 0.1, serial + 7, 0.2);
  } },
  { people: false, draw: (pen, { kit, serial }) => { // One star weighs as much as three mice
    const { line, metal } = kit;
    pen.poly(kit.wood, [[-0.16, 0], [0.16, 0], [0.05, -0.1], [-0.05, -0.1]]);
    pen.limb(metal, [[0, -0.1], [0, -0.78]], [0.024, 0.018], 0.014);
    pen.limb(metal, [[-0.46, -0.74], [0, -0.8], [0.46, -0.78]], [0.014, 0.022, 0.014], 0.014);
    pen.ball(kit.glow, 0, -0.84, 0.045);
    for (const [x, top, y] of [[-0.44, -0.74, -0.2], [0.44, -0.78, -0.22]]) {
      for (const s of [-1, 1]) pen.line(line, 0.012, [x, top], [x + s * 0.23, y]);
      pen.form(metal, (c) => {
        c.moveTo(x - 0.26, y);
        c.quadraticCurveTo(x, y + 0.2, x + 0.26, y);
        c.closePath();
      });
    }
    cookie(pen, kit, -0.44, -0.4, 0.19, serial, serial % ICINGS, serial, -0.1);
    mouse(pen, kit, 0.32, -0.21, 0.23, { mirror: true, hat: false, coat: kit.cloths[0] });
    mouse(pen, kit, 0.56, -0.21, 0.23, { hat: false, coat: kit.cloths[1 % kit.cloths.length] });
    mouse(pen, kit, 0.44, -0.4, 0.23, { hands: [[0.3, -1.0], [-0.24, -1.02]] });
    mouse(pen, kit, 0.02, 0.0, 0.2, { hands: [[-0.4, -0.7], [0.44, -0.8]] });
  } },
  { people: true, draw: (pen, { kit, person, serial }) => { // Two at the table
    const { look, creams } = kit;
    person(pen, 0, -0.42, 0, { ...REACH, hands: [[0.24, -0.62], [0.3, -0.68]] }, { hair: lerpColor(look.ink, look.pale, 0.78), style: 2, build: 1.3, legs: 'skirt' }, { held: [null, (hand) => pipingBag(hand, kit, creams[0], -0.5)] }, 0.58);
    pen.box(kit.wood, 0.36, -0.14, 0.24, 0.14, 0.01);
    person(pen, 1, 0.48, -0.14, { ...REACH, hands: [[0.26, -0.8], [0.3, -0.98]], mood: 'laugh' }, { child: true, style: 5, legs: 'shorts' }, { held: [null, (hand) => hand.at(0.02, -0.02, 1, (jar) => {
      jar.box(creams[1 % creams.length], -0.05, -0.02, 0.1, 0.15, 0.02);
      jar.box(kit.metal, -0.05, 0.12, 0.1, 0.03, 0.01);
    }, 0.5)] }, 0.48, true);
    for (let i = 0; i < 12; i++) pen.line(creams[i % creams.length], 0.016, [0.14 + (i % 4) * 0.045 - i * 0.004, -0.55 + i * 0.022], [0.155 + (i % 4) * 0.045 - i * 0.004, -0.53 + i * 0.022]);
    for (const x of [-0.2, 0.26]) pen.line(kit.line, 0.045, [x, -0.2], [x * 1.05, 0]);
    pen.box(kit.cloths[wrap(serial, kit.cloths.length)], -0.28, -0.24, 0.62, 0.06, 0.02);
    pen.at(0.05, -0.28, 1, (p) => {
      p.ctx.scale(1, 0.62);
      cookie(p, kit, 0, 0, 0.23, serial, serial % 4 === 3 ? 9 : serial % 4, serial, 0.2);
    });
  } },
  { people: true, draw: (pen, { kit, person, serial }) => { // The best ones go up
    const { line } = kit;
    const balloons: [number, number, number][] = [[0.1, -0.78, 0], [0.44, -0.8, 1], [0.27, -0.88, 2]];
    for (const [x, y] of balloons) pen.curve(line, 0.013, [[x, y], [(x + 0.27) / 2, y + 0.24], [0.27, -0.54]]);
    for (const [x, y, k] of balloons) {
      const tone = kit.creams[wrap(serial + k, kit.creams.length)];
      pen.ball(tone, x, y, 0.135, 0.155);
      pen.arc(light(kit.look, tone, 0.65), 0.02, x, y, 0.09, Math.PI * 1.05, Math.PI * 1.45);
    }
    cookie(pen, kit, 0.27, -0.36, 0.23, serial, wrap(serial * 5 + 1, ICINGS), serial, 0.1);
    person(pen, 0, -0.3, 0, { ...REACH, hands: [[0.3, -0.92], [-0.24, -1.04]], arms: [1, -1], mood: 'laugh' }, {}, {}, 0.58);
    mouse(pen, kit, 0.62, 0, 0.27, { mirror: true, hands: [[0.44, -1.2], [-0.2, -1.36]], coat: kit.cloths[wrap(serial, kit.cloths.length)] });
  } },
  { people: true, draw: (pen, { kit, person, serial }) => { // A large rolling pin
    const { look, wood } = kit;
    pen.blob(kit.dough, [[0.2, 0.02], [0.3, -0.12], [0.44, -0.16], [0.56, -0.06], [0.62, 0.02]]);
    pen.ball(wood, 0.1, -0.21, 0.22);
    for (const r of [0.16, 0.1]) pen.arc(deep(look, wood, 0.35), 0.014, 0.1, -0.21, r, 0.3, 5.6);
    pen.ball(kit.cloths[wrap(serial, kit.cloths.length)], 0.1, -0.21, 0.055);
    person(pen, 0, -0.34, 0, { hip: [-0.1, -0.42], neck: [0.1, -0.68], hands: [[0.4, -0.52], [0.42, -0.42]], feet: [[-0.34, 0], [0.02, 0]], mood: 'puff' }, {}, {}, 0.6);
    mouse(pen, kit, 0.1, -0.42, 0.32, { hands: [[0.46, -0.66], [-0.38, -0.7]], coat: kit.cloths[0] });
    mouse(pen, kit, 0.6, 0.02, 0.26, { mirror: true, hands: [[0.4, -1.04], [0.2, -1.1]] });
  } },
  { people: true, draw: (pen, { kit, person, serial }) => { // Someone has to taste them
    const { look } = kit;
    person(pen, 0, -0.32, 0, { ...SIT, hands: [[0.17, -0.42], [0.2, -0.38]], mood: 'laugh' }, { build: 1.35 }, { held: [null, (hand) => cookie(hand, kit, 0.06, -0.1, 0.19, serial, serial % ICINGS, serial, 0.3)] }, 0.72);
    pen.box(look.pale, 0.2, -0.24, 0.16, 0.24, [0.01, 0.01, 0.04, 0.04]);
    pen.arc(look.pale, 0.026, 0.37, -0.13, 0.05, -1.4, 1.4);
    pen.flat(kit.cloths[wrap(serial, kit.cloths.length)], 0.2, -0.16, 0.16, 0.05);
    mouse(pen, kit, 0.28, -0.2, 0.25, { hands: [[0.4, -0.6], [0.36, -0.7]], mirror: true });
    mouse(pen, kit, 0.56, 0, 0.29, { mirror: true, hands: [[0.44, -0.56], [0.36, -0.36]], coat: kit.cloths[0] });
    pen.line(kit.line, 0.03, [0.52, -0.32], [0.38, -0.05]);
    pen.poly(kit.glow, [[0.41, -0.08], [0.34, -0.1], [0.28, 0.02], [0.42, 0.03]]);
  } },
  { people: true, draw: (pen, { kit, person, serial }) => { // Sugar falls like snow
    const { look, metal } = kit;
    const r = 0.27;
    cookie(pen, kit, 0.3, -r * 0.9, r, serial, 7, serial, -0.05);
    person(pen, 0, -0.32, 0, { ...REACH, hands: [[0.32, -1.0], [0.4, -0.98]], mood: 'smile' }, {}, { held: [null, (hand) => {
      hand.form(metal, (c) => {
        c.moveTo(0.02, -0.06);
        c.quadraticCurveTo(0.2, 0.18, 0.38, -0.06);
        c.closePath();
      });
      hand.ball(look.pale, 0.2, -0.06, 0.18, 0.05);
    }] }, 0.6);
    for (let i = 0; i < 16; i++) pen.disc(look.pale, 0.1 + wrap(i * 5, 11) * 0.036, -0.6 + i * 0.026, 0.012);
    mouse(pen, kit, 0.6, 0, 0.24, { mirror: true, hands: [[0.3, -1.2], [-0.1, -1.24]], coat: kit.cloths[wrap(serial, kit.cloths.length)] });
  } },
];

/** While the bakers are away the mice take over, or cookies cool on a rack */
function quiet(pen: Pen, stage: Stage) {
  const { kit, serial } = stage;
  const turn = wrap(serial, 4);
  if (turn === 1) return SCENES[1].draw(pen, stage);
  if (turn === 2) return SCENES[7].draw(pen, stage);
  if (turn === 3) {
    const r = 0.4 * Math.min(1.1, stage.size);
    cookie(pen, kit, 0, -r * 0.94, r, serial, wrap(serial * 5, ICINGS), serial, 0.05);
    mouse(pen, kit, -0.5, 0, 0.3, { hands: [[0.4, -1.0], [0.44, -0.72]], coat: kit.cloths[0] });
    mouse(pen, kit, 0.5, 0, 0.27, { mirror: true, hands: [[0.44, -0.8], [0.4, -0.5]], coat: kit.cloths[1 % kit.cloths.length] });
    return;
  }
  for (const x of [-0.42, 0.42]) {
    pen.line(kit.line, 0.045, [x, 0], [x, -0.84]);
    pen.line(kit.metal, 0.024, [x, 0], [x, -0.84]);
  }
  for (let j = 0; j < 3; j++) tray(pen, kit, 0, -0.1 - j * 0.27, 0.4, serial + j * 4);
  mouse(pen, kit, 0.02, -0.84 + 0.02, 0.2, { hands: [[0.4, -0.8], [-0.34, -0.9]] });
  pen.box(kit.metal, -0.46, -0.84, 0.92, 0.03, 0.01, 0.014);
}

// scheme-mode: semantic — bg tints the night sky, foregrounds for icing, clothes and ovens
export const starCookieBakers: PatternGenerator = {
  name: 'star-cookie-bakers',
  displayName: 'Star Cookie Bakers',
  description:
    'A night bakery for star cookies: sheets of dough float in the dark with star shaped holes, bakers and mice roll, ice and sprinkle on top of them, trays wait in round ovens and the best cookies hang in the sky on strings.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cookieSize = getParam(options, paramDefs, 'cookieSize');
    const icing = getParam(options, paramDefs, 'icing');
    const bakers = getParam(options, paramDefs, 'bakers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3, 60);
    const [slideX, slideY, firstScene, firstForm, firstIcing] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const skyAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = look.brights;
    const blue = single ? colors[0] : near(look, 232, 0.4);
    const sky = night ? toned(look, lerpColor(bg, blue, 0.5), 0.1) : toned(look, blue, single ? 0.24 : 0.2);
    const cloths = colors.map((color, i) => toned(look, color, single ? [0.5, 0.74, 0.36][i % 3] : 0.52));
    const baked = single ? toned(look, colors[0], 0.8) : near(look, 40, 0.8);
    const tones = colors.map((color, i) => toned(look, color, single ? [0.62, 0.3, 0.9][i % 3] : 0.62));
    // Icing that looks like the cookie would not be seen
    const icings = single ? tones : tones.filter((color) => distinct(baked, [color, ink], 100) === color);
    const kit: Kit = {
      look,
      sky,
      line: lerpColor(ink, colors[0], 0.06),
      dough: single ? toned(look, colors[0], 0.94) : lerpColor(near(look, 44, 0.9), pale, 0.6),
      baked,
      brown: single ? toned(look, colors[0], 0.46) : lerpColor(near(look, 30, 0.46), '#b06a35', hasWarmth(fgColors) ? 0.4 : 0),
      wood: near(look, 26, 0.44),
      metal: lerpColor(ink, pale, 0.74),
      glow: near(look, 46, 0.82),
      sugar: pale,
      creams: [pale, ...icings],
      cloths,
    };
    const [across, down] = [1.62, 2.44];
    const [offX, offY] = [(slideX - 0.5) * across, 0.32 + (slideY - 0.5) * 0.6];
    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    // Large pale stars far away, and crumbs of light
    for (let row = Math.floor((-halfY - offY) / 0.78) - 1; row * 0.78 + offY < halfY + 0.6; row++) {
      for (let col = Math.floor((-halfX - offX) / 0.8) - 1; col * 0.8 + offX < halfX + 0.6; col++) {
        const [a, b, size, turn, kind] = rolls(skyAt(row, col), 5);
        const [x, y] = [offX + (col + (wrap(row, 2) ? 0.5 : 0) + (a - 0.5) * 0.5) * 0.8, offY + (row + (b - 0.5) * 0.5) * 0.78];
        if (wrap(row + col, 2)) pen.at(x, y, 0.24 + size * 0.2, (p) => p.form(lerpColor(sky, night ? blue : pale, 0.1), starOf(FORMS[Math.floor(kind * FORMS.length)]), 0), turn);
        for (let k = 0; k < 4; k++) {
          const at = polar(0.18 + k * 0.09, turn * TAU + k * 2.1, x, y);
          if (k === 0) pen.form(kit.glow, starOf(FORMS[3], 0.035 + size * 0.03, ...at), 0);
          else pen.disc(lerpColor(sky, pale, 0.6), ...at, 0.009 + (k % 2) * 0.005);
        }
      }
    }

    const cells: { col: number; row: number; x: number; y: number; serial: number }[] = [];
    for (let col = Math.floor((-halfX - offX) / across) - 1; col * across + offX < halfX + across; col++) {
      for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + down; row++) {
        const [x, y] = [offX + col * across, offY + (row + (wrap(col, 2) ? 0.5 : 0)) * down];
        if (Math.abs(x) < halfX + 0.9 && y > -halfY - 1.5 && y < halfY + 1.1) cells.push({ col, row, x, y, serial: wrap(col * 5 + row * 3, 156) });
      }
    }

    for (const { col, row, x, y, serial } of cells) {
      const cell = cellAt(row, col);
      const wobble = rolls(cell, 14);
      const [lift, there] = rolls(cell, 2);
      const strings = Array.from({ length: 3 }, () => rolls(cell, 6));
      const form = serial + Math.floor(firstForm * FORMS.length);
      const floor = y + (lift - 0.5) * 0.12;

      // The best cookies hang below
      strings.forEach(([long, sway, size, iced, kind, hue], i) => {
        const r = [0.23, 0.35, 0.25][wrap(i + (wrap(serial, 3) === 0 ? 1 : 0), 3)] * (0.94 + size * 0.14) * cookieSize;
        const cx = x + (i - 1) * 0.54 + (sway - 0.5) * 0.06;
        const cy = floor + 0.55 + r + (r > 0.3 * cookieSize ? 0.13 : 0.03) + long * 0.1;
        pen.line(lerpColor(sky, pale, 0.7), 0.014, [cx, floor + 0.4], [cx, cy - r * 0.8]);
        const turn = (sway - 0.5) * 0.5;
        cookie(pen, kit, cx, cy, r, form + i * 5, iced < icing ? wrap(serial * 2 + i * 4 + Math.floor(firstIcing * ICINGS) + (kind < 0.3 ? 1 : 0), ICINGS) : -1, serial + i + Math.floor(hue * 2), turn);
        const [tx, ty] = polar(r * 0.94, turn - Math.PI / 2, cx, cy);
        const ribbon = kit.cloths[wrap(serial + i, kit.cloths.length)];
        for (const s of [-1, 1]) pen.poly(ribbon, [[tx, ty], [tx + s * 0.075, ty - 0.045], [tx + s * 0.07, ty + 0.04]], 0.011);
        pen.ball(ribbon, tx, ty, 0.02, undefined, 0, 0.011);
      });

      // The sheet of dough
      const edge: Dot[] = [];
      for (let i = 0; i < 7; i++) edge.push([mix(-0.72, 0.72, i / 6), -0.02 + (i % 2) * 0.012]);
      edge.push([0.82, 0.12], [0.8, 0.32 + wobble[0] * 0.06]);
      for (let i = 0; i < 6; i++) edge.push([mix(0.66, -0.66, i / 5), 0.42 + (i % 2) * 0.05 + wobble[i + 1] * 0.07]);
      edge.push([-0.8, 0.32 + wobble[8] * 0.06], [-0.82, 0.12]);
      pen.at(x, floor, 1, (p) => {
        const { dough } = kit;
        const shade = deep(look, dough, 0.26);
        p.blob(shade, edge.map(([ex, ey]): Dot => [ex, ey + 0.05]));
        p.blob(dough, edge, 0.012);
        p.clip((c) => traceSmooth(c, edge), () => {
          p.curve(light(look, dough, 0.7), 0.035, [[-0.74, 0.03], [0, 0.015], [0.74, 0.03]]);
          for (let i = 0; i < 12; i++) p.disc(lerpColor(dough, kit.brown, 0.3), -0.72 + wrap(i * 5, 12) * 0.13, 0.08 + (wrap(i * 7, 12) / 12) * 0.36, 0.009);
        });
        // Large stars first, small ones from what is left between them
        const cuts: [number, number, number, number][] = [[-0.55, 0.23, 0.165, 0], [-0.03, 0.225, 0.165, 5], [0.48, 0.23, 0.165, 10], [-0.29, 0.125, 0.075, 3], [-0.29, 0.33, 0.085, 1], [0.23, 0.12, 0.08, 1], [0.225, 0.33, 0.075, 3], [0.71, 0.14, 0.07, 3]];
        cuts.forEach(([hx, hy, r, k], i) => {
          const own = FORMS[wrap(i < 3 ? form + k : k, FORMS.length)];
          const hole = starOf(own, r, hx, hy);
          p.form(deep(look, dough, 0.42), hole, 0.014);
          p.clip(hole, () => {
            p.form(sky, starOf(own, r, hx + r * 0.05, hy + r * 0.24), 0);
            if (i === wrap(serial + Math.floor(wobble[10] * 2), 3)) mouse(p, kit, hx - 0.03, hy + 0.215, 0.24, { hat: false });
          });
          if (i === wrap(serial + 2, 3)) raw(p, kit, hx + 0.05, hy + 0.07, r * 0.88, form + k, 0.35);
        });
      }, 0, wobble[9] < 0.5);

      // Who works here
      const scene = SCENES[wrap(serial + Math.floor(firstScene * SCENES.length), SCENES.length)];
      const stage: Stage = {
        kit,
        serial,
        size: cookieSize,
        person: (p, k, px, py, pose, change = {}, extra = {}, size = 0.58, mirror = false) => p.at(px, py, size, (q) => {
          const wear = wearOf(look, wearAt(row, col, k), sky, cloths);
          const apron = distinct(wear.top, [pale, cloths[wrap(serial, cloths.length)], ink], 70);
          drawPerson(q, { ...wear, legs: 'trousers', hat: 'baker', hatColor: pale, ...change }, pose, {
            chest: (body) => {
              for (const s of [-1, 1]) body.line(apron, 0.022, [s * 0.045, 0.02], [s * 0.05, 0.12]);
              body.poly(apron, [[-0.06, 0.1], [0.07, 0.1], [0.095, 0.24], [0.105, 0.47], [-0.085, 0.47], [-0.08, 0.24]], 0.02);
              body.line(deep(look, apron, 0.35), 0.018, [-0.075, 0.25], [0.095, 0.25]);
            },
            ...extra,
          });
        }, 0, mirror, 0.028),
      };
      pen.at(x, floor, 1, (spot) => {
        if (scene.people && there >= bakers) quiet(spot, stage);
        else scene.draw(spot, stage);
      }, 0, wobble[12] < 0.5);
      for (let i = 0; i < 5; i++) pen.disc(pale, x - 0.6 + i * 0.3 + wobble[i] * 0.08, floor + 0.01, 0.035 + wobble[i + 5] * 0.02, 0.014);
    }
    ctx.restore();
  },
};
