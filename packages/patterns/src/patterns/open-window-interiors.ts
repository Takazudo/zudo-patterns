import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'roomSize', label: 'Room Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ornament', label: 'Ornament', min: 0.1, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'view', label: 'View', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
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

/** The palette's strong colours, none of them too dark or too pale for a painted thing */
function paintsOf(look: Look, low = 0.36, high = 0.74): string[] {
  const { ink, pale, brights, single } = look;
  if (single) return [0.36, 0.66, 0.5].map((level) => toned(look, brights[0], level));
  const span = Math.log(lightness(pale) / lightness(ink)) + 0.001;
  return brights.map((color) => toned(look, color, Math.max(low, Math.min(high, Math.log(lightness(color) / lightness(ink)) / span))));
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

// ── Ornaments: they run on over walls, cloth and floors, without perspective ─────────

/** One figure of an ornament, about one unit large; `odd` tells neighbours apart */
type Figure = (pen: Pen, tone: string, second: string, odd: boolean) => void;
const ORNAMENTS: readonly Figure[] = [
  // Sea leaves
  (pen, tone) => {
    pen.limb(tone, [[-0.04, 0.46], [0.04, 0.1], [-0.02, -0.42]], [0.05, 0.06, 0.04], 0);
    for (const [y, s, l] of [[0.26, 1, 0.34], [0.12, -1, 0.38], [-0.04, 1, 0.36], [-0.18, -1, 0.3]] as const) pen.limb(tone, [[0, y], [s * l * 0.6, y - 0.06], [s * l, y - 0.24]], [0.06, 0.09, 0.05], 0);
  },
  // Flowers with five petals
  (pen, tone, second) => {
    for (let i = 0; i < 5; i++) pen.disc(tone, ...polar(0.24, (i / 5) * TAU - 1.57), 0.19);
    pen.disc(second, 0, 0, 0.13);
  },
  // Arabesques with a bud
  (pen, tone, second, odd) => pen.at(0, 0, 1, (p) => {
    p.curve(tone, 0.1, [[-0.46, 0.3], [-0.1, 0.36], [0.12, 0.08], [-0.02, -0.16], [-0.2, -0.04]]);
    p.curve(tone, 0.1, [[0.12, 0.08], [0.3, -0.1], [0.28, -0.32]]);
    p.disc(second, 0.27, -0.36, 0.13, 0.16);
    p.disc(tone, -0.36, -0.22, 0.1);
  }, 0, odd),
  // Rings
  (pen, tone, second) => {
    pen.disc(tone, 0, 0, 0.34);
    pen.disc(second, 0, 0, 0.15);
  },
  // Checks
  (pen, tone) => {
    pen.flat(tone, -0.5, -0.5, 0.5, 0.5);
    pen.flat(tone, 0, 0, 0.5, 0.5);
  },
  // Waves
  (pen, tone) => {
    for (const y of [-0.25, 0.25]) pen.curve(tone, 0.13, [[-0.52, y], [-0.25, y - 0.13], [0, y], [0.25, y + 0.13], [0.52, y]]);
  },
  // Rays
  (pen, tone) => {
    for (let i = 0; i < 4; i++) pen.line(tone, 0.1, polar(0.36, (i / 4) * Math.PI), polar(-0.36, (i / 4) * Math.PI));
  },
  // Lozenges
  (pen, tone, second) => {
    pen.facet(tone, [-0.42, 0], [0, -0.48], [0.42, 0], [0, 0.48]);
    pen.facet(second, [-0.17, 0], [0, -0.2], [0.17, 0], [0, 0.2]);
  },
  // Scales
  (pen, tone) => {
    for (const r of [0.44, 0.24]) pen.arc(tone, 0.1, 0, 0.3, r, Math.PI, TAU);
  },
  // Stripes
  (pen, tone) => pen.flat(tone, -0.25, -0.52, 0.5, 1.04),
  // Twigs
  (pen, tone, second, odd) => pen.at(0, 0, 1, (p) => {
    p.line(tone, 0.07, [-0.34, 0.36], [0.34, -0.36]);
    for (const t of [0.2, 0.5, 0.8]) for (const s of [-1, 1]) p.disc(s > 0 ? tone : second, -0.34 + t * 0.68 + s * 0.13, 0.36 - t * 0.72 + s * 0.13, 0.15, 0.08, s > 0 ? 0.2 : 1.4);
  }, 0, odd),
  // Commas
  (pen, tone, second, odd) => {
    pen.limb(odd ? tone : second, [[-0.1, 0.28], [0.12, 0.08], [0.02, -0.24]], [0.04, 0.1, 0.17], 0);
  },
];
/** Fills a box with an ornament; everything outside must be clipped by the caller */
function adorn(pen: Pen, kind: number, tone: string, second: string, x: number, y: number, w: number, h: number, size: number) {
  if (pen.pixel * size < 3) return;
  const joined = kind === 4 || kind === 5 || kind === 9;
  const rise = joined ? size : size * 0.86;
  for (let j = 0; j * rise < h + rise; j++) for (let i = 0; i * size < w + size; i++) {
    const shift = joined ? 0 : (j % 2) * 0.5;
    pen.at(x + (i + shift) * size, y + (j + 0.5) * rise, size * (joined ? 1.01 : 0.92), (p) => ORNAMENTS[kind](p, tone, second, (i + j) % 2 === 0));
  }
}

interface Yard {
  look: Look;
  line: string;
  /** Wall, floor and three colours that go with them */
  wall: string;
  floor: string;
  a: string;
  b: string;
  c: string;
  red: string;
  gold: string;
  leaf: string;
  wood: string;
  water: string;
  /** Ornaments for cloth */
  one: number;
  two: number;
  much: number;
  wear: (k: number) => Wear;
}
type Drawing = (pen: Pen, yard: Yard) => void;

/** A shape in one colour with an ornament that ignores its folds */
function cloth(pen: Pen, yard: Yard, color: string, tone: string, trace: (c: Ctx) => void, box: readonly [number, number, number, number], kind: number, size = 0.17) {
  pen.form(color, trace);
  if (yard.much > 0.2) pen.clip(trace, () => adorn(pen, kind, tone, lerpColor(color, tone, 0.45), ...box, size));
  pen.form('rgba(0,0,0,0)', trace, undefined, deep(pen.look, color, 0.72));
  pen.stroke(deep(pen.look, color, 0.72), pen.rim * 0.6, trace);
}
const person = (pen: Pen, yard: Yard, k: number, x: number, y: number, size: number, pose: Pose, extra: Extras = {}, more: Partial<Wear> = {}) =>
  pen.at(x, y, size, (p) => drawPerson(new Pen(p.ctx, yard.look, p.pixel, 0.026), { ...yard.wear(k), ...more }, pose, extra));
const legs = (pen: Pen, color: string, spots: readonly (readonly [number, number, number, number])[], w = 0.035) => {
  for (const [x0, y0, x1, y1] of spots) pen.limb(color, [[x0, y0], [x1, y1]], [w, w * 0.6]);
};
const vase = (pen: Pen, yard: Yard, x: number, y: number, s: number, tone: string) => pen.at(x, y, s, (v) => {
  const { leaf, red, gold, look } = yard;
  for (const [fx, fy, color] of [[-0.2, -0.62, red], [0.02, -0.76, gold], [0.23, -0.6, look.pale], [-0.06, -0.52, gold], [0.12, -0.48, red]] as const) {
    v.curve(leaf, 0.035, [[0, -0.2], [fx * 0.4, fy * 0.6], [fx, fy]]);
    for (let i = 0; i < 5; i++) v.disc(color, ...polar(0.07, (i / 5) * TAU, fx, fy), 0.06);
    v.disc(yard.line, fx, fy, 0.035);
  }
  for (const s2 of [-1, 1]) v.blob(leaf, [[s2 * 0.03, -0.3], [s2 * 0.22, -0.42], [s2 * 0.3, -0.3], [s2 * 0.14, -0.26]], 0.02);
  v.blob(tone, [[-0.07, -0.32], [-0.13, -0.14], [-0.07, 0], [0.07, 0], [0.13, -0.14], [0.07, -0.32]]);
});
const fruit = (pen: Pen, yard: Yard, x: number, y: number, s = 1) => pen.at(x, y, s, (f) => {
  for (const [fx, fy, tone] of [[-0.09, 0, yard.gold], [0.03, -0.04, yard.red], [0.12, 0.02, yard.gold], [0.01, 0.05, yard.leaf]] as const) f.ball(tone, fx, fy, 0.065, 0.06, 0, 0.02);
});

// ── Who lives here; the floor is at y = 0, about 1.4 wide ─────────

const HOMES: readonly Drawing[] = [
  // Reads with her feet up
  (pen, yard) => {
    const { a, b, wood, look } = yard;
    legs(pen, wood, [[-0.48, -0.2, -0.54, 0], [0.08, -0.2, 0.14, 0], [0.42, -0.25, 0.38, 0], [0.7, -0.25, 0.74, 0]]);
    cloth(pen, yard, a, b, (c) => traceSmooth(c, [[-0.62, -0.95], [-0.4, -1.1], [-0.18, -0.95], [-0.12, -0.5], [0.14, -0.52], [0.2, -0.18], [-0.56, -0.16], [-0.68, -0.5]]), [-0.75, -1.15, 1, 1], yard.one);
    cloth(pen, yard, b, a, (c) => c.roundRect(0.34, -0.38, 0.44, 0.16, 0.05), [0.3, -0.45, 0.6, 0.2], yard.two, 0.12);
    person(pen, yard, 0, -0.1, 0.08, 1.16, { hip: [-0.02, -0.46], neck: [-0.17, -0.74], hands: [[0.12, -0.7], [0.15, -0.68]], feet: [[0.52, -0.42], [0.6, -0.42]], legs: [-1, -1], mood: 'smile', nod: 0.1 }, {
      held: [null, (p) => {
        p.poly(yard.red, [[-0.05, -0.15], [0.03, -0.12], [0.12, -0.17], [0.12, 0.07], [0.03, 0.11], [-0.05, 0.08]]);
        p.line(look.pale, 0.02, [0.03, -0.1], [0.03, 0.08]);
      }],
    }, { legs: 'skirt' });
  },
  // The striped chair is taken
  (pen, yard) => {
    const { a, c, wood, look, line } = yard;
    legs(pen, wood, [[-0.3, -0.5, -0.4, 0], [0.32, -0.5, 0.42, 0], [-0.14, -0.4, -0.2, -0.06], [0.16, -0.4, 0.22, -0.06]], 0.045);
    cloth(pen, yard, a, look.pale, (k) => traceSmooth(k, [[-0.32, -1.32], [0, -1.42], [0.32, -1.32], [0.3, -0.66], [-0.3, -0.66]]), [-0.4, -1.45, 0.8, 0.9], 9, 0.15);
    cloth(pen, yard, a, look.pale, (k) => traceSmooth(k, [[-0.4, -0.68], [0, -0.76], [0.4, -0.68], [0.42, -0.46], [0, -0.4], [-0.42, -0.46]]), [-0.5, -0.8, 1, 0.45], 9, 0.15);
    pen.at(-0.03, -0.54, 0.86, (p) => drawCat(new Pen(p.ctx, look, p.pixel, 0.034), distinct(a, [near(look, 30, 0.66), look.pale, c], 70), line, 'sit'));
  },
  // A table that shows all its legs, and the goldfish
  (pen, yard) => {
    const { b, c, red, wood, look, water } = yard;
    person(pen, yard, 1, 0.52, -0.12, 0.95, { hip: [0.06, -0.5], neck: [0, -0.8], hands: [[-0.2, -0.76], [-0.16, -0.7]], feet: [[0, -0.02], [0.14, 0]], face: -1, mood: 'open' }, {}, { child: true });
    legs(pen, wood, [[-0.52, -0.6, -0.68, 0], [0.4, -0.6, 0.52, 0], [-0.3, -0.45, -0.38, 0.06], [0.2, -0.45, 0.24, 0.06]], 0.045);
    cloth(pen, yard, b, c, (k) => k.ellipse(-0.06, -0.66, 0.62, 0.27, 0, 0, TAU), [-0.75, -0.95, 1.4, 0.6], yard.two);
    fruit(pen, yard, -0.4, -0.62, 1.1);
    pen.ball(lerpColor(look.pale, water, 0.16), 0, -0.82, 0.25, 0.23);
    pen.clip((k) => k.ellipse(0, -0.82, 0.23, 0.21, 0, 0, TAU), () => pen.flat(light(look, water, 0.35), -0.3, -0.9, 0.6, 0.4));
    for (const [x, y, s] of [[-0.07, -0.8, 1], [0.08, -0.73, -1]]) {
      pen.blob(red, [[x - s * 0.07, y], [x, y - 0.04], [x + s * 0.07, y], [x, y + 0.04]], 0.014);
      pen.facet(red, [x - s * 0.06, y], [x - s * 0.13, y - 0.05], [x - s * 0.13, y + 0.05]);
    }
    pen.ball(light(look, water, 0.6), 0, -1.02, 0.15, 0.035, 0, 0.018);
  },
  // Plays for the boats
  (pen, yard) => {
    const { a, b, wood, line, look } = yard;
    legs(pen, wood, [[-0.2, -0.4, -0.26, 0], [0.2, -0.4, 0.26, 0]], 0.045);
    cloth(pen, yard, a, b, (c) => c.roundRect(-0.3, -0.56, 0.6, 0.18, 0.08), [-0.35, -0.6, 0.7, 0.25], yard.two, 0.13);
    person(pen, yard, 2, 0, 0.02, 1.28, { hip: [0, -0.44], neck: [-0.03, -0.76], hands: [[-0.2, -0.62], [0.08, -0.5]], feet: [[-0.13, 0], [0.16, 0]], legs: [1, -1], arms: [1, -1], face: 0, mood: 'shut', nod: -0.14 }, {
      chest: (p) => p.at(0, 0.22, 1, (g) => {
        g.box(wood, -0.37, -0.024, 0.3, 0.048, 0.01);
        g.blob(near(look, 28, 0.6), [[-0.12, -0.07], [0, -0.06], [0.1, -0.12], [0.22, 0], [0.1, 0.12], [0, 0.06], [-0.12, 0.07]]);
        g.disc(line, 0.0, 0, 0.032);
        g.line(look.pale, 0.01, [-0.36, 0], [0.13, 0]);
      }, 0.24),
    });
  },
  // The whole sofa
  (pen, yard) => {
    const { a, b, c, wood, look, line, red } = yard;
    legs(pen, wood, [[-0.68, -0.2, -0.72, 0], [0.68, -0.2, 0.72, 0]], 0.045);
    cloth(pen, yard, a, b, (k) => traceSmooth(k, [[-0.82, -0.62], [-0.7, -0.8], [-0.4, -0.98], [0.1, -1.0], [0.6, -0.84], [0.8, -0.64], [0.82, -0.2], [0, -0.14], [-0.82, -0.2]]), [-0.95, -1.05, 1.9, 1], yard.one, 0.2);
    cloth(pen, yard, c, look.pale, (k) => traceSmooth(k, [[-0.76, -0.7], [-0.5, -0.78], [-0.4, -0.54], [-0.66, -0.46]]), [-0.8, -0.8, 0.5, 0.4], yard.two, 0.11);
    person(pen, yard, 3, -0.02, -0.1, 1.2, { hip: [0.02, -0.34], neck: [-0.27, -0.46], hands: [[-0.4, -0.24], [-0.1, -0.33]], feet: [[0.44, -0.26], [0.5, -0.24]], legs: [-1, -1], mood: 'sleep', nod: 0.3 }, {}, { legs: 'skirt' });
    pen.at(0.3, 0.04, 0.5, (p) => drawDog(new Pen(p.ctx, look, p.pixel, 0.05), distinct(yard.floor, [near(look, 32, 0.64), look.pale], 70), line, red, true), 0, true);
  },
  // Paints what is outside
  (pen, yard) => {
    const { wood, look, red, gold, water, leaf } = yard;
    legs(pen, wood, [[0.36, -1.24, 0.2, 0], [0.42, -1.24, 0.64, 0], [0.4, -1.24, 0.42, -0.06]], 0.035);
    pen.poly(look.pale, [[0.12, -1.16], [0.7, -1.2], [0.68, -0.62], [0.14, -0.6]]);
    pen.flat(light(look, water, 0.5), 0.17, -1.1, 0.47, 0.22);
    pen.flat(water, 0.18, -0.9, 0.46, 0.12);
    pen.facet(leaf, [0.18, -0.65], [0.3, -0.84], [0.45, -0.72], [0.62, -0.8], [0.63, -0.66]);
    pen.facet(red, [0.38, -0.84], [0.44, -1.04], [0.5, -0.84]);
    pen.line(wood, 0.05, [0.1, -0.59], [0.72, -0.61]);
    person(pen, yard, 4, -0.34, 0, 1.26, { hip: [0, -0.45], neck: [0.02, -0.77], hands: [[-0.06, -0.5], [0.33, -0.7]], feet: [[-0.1, 0], [0.09, 0]], mood: 'smile' }, {
      held: [(p) => {
        p.ball(wood, -0.03, 0, 0.13, 0.09, 0.3);
        for (const [x, y, tone] of [[-0.1, 0, red], [-0.05, -0.04, gold], [0.02, -0.03, water], [-0.03, 0.05, leaf]] as const) p.disc(tone, x, y, 0.024);
      }, (p) => p.line(yard.line, 0.022, [-0.05, 0.05], [0.09, -0.07])],
    }, { hat: 'cap', hatColor: red });
  },
  // Coffee, and nothing else today
  (pen, yard) => {
    const { a, b, c, wood, look } = yard;
    legs(pen, wood, [[0.22, -0.5, 0.32, 0], [0.44, -1.05, 0.44, 0]], 0.04);
    person(pen, yard, 5, 0.32, 0, 1.24, { hip: [0, -0.42], neck: [0, -0.74], hands: [[-0.14, -0.78], [-0.24, -0.56]], feet: [[-0.2, 0], [-0.1, 0.02]], face: -1, mood: 'shut', nod: -0.05 }, {
      held: [(p) => {
        p.box(look.pale, -0.07, -0.06, 0.1, 0.09, [0.01, 0.01, 0.04, 0.04]);
      }, null],
    });
    cloth(pen, yard, a, b, (k) => {
      k.moveTo(-0.7, -0.68);
      k.quadraticCurveTo(-0.28, -0.86, 0.1, -0.68);
      k.lineTo(0.16, -0.12);
      k.quadraticCurveTo(0, -0.22, -0.1, -0.08);
      k.quadraticCurveTo(-0.28, -0.2, -0.44, -0.06);
      k.quadraticCurveTo(-0.62, -0.2, -0.76, -0.1);
      k.closePath();
    }, [-0.85, -0.9, 1.1, 0.9], yard.one, 0.2);
    vase(pen, yard, -0.42, -0.66, 0.86, c);
    fruit(pen, yard, -0.12, -0.68, 0.9);
  },
  // The plant has won
  (pen, yard) => {
    const { leaf, a, b, look, gold } = yard;
    for (const [i, [x, y]] of ([[-0.1, -1.42], [0.62, -1.3], [0.3, -1.6], [-0.12, -0.88], [0.72, -0.82], [0.28, -1.08]] as const).entries()) {
      pen.curve(deep(look, leaf, 0.3), 0.04, [[0.3, -0.4], [0.3 + (x - 0.3) * 0.3, y * 0.7], [x, y]]);
      pen.at(x, y, 0.8, (l) => {
        const tone = i % 2 ? leaf : light(look, leaf, 0.24);
        l.blob(tone, [[0, 0.24], [-0.24, 0.16], [-0.27, -0.06], [0, -0.3], [0.27, -0.06], [0.24, 0.16]]);
        for (const [dx, dy] of [[-0.18, 0.04], [0.18, 0.04], [-0.14, -0.12], [0.14, -0.12]]) l.line(yard.wall, 0.045, [dx * 0.6, dy + 0.02], [dx * 1.6, dy - 0.03]);
        l.line(deep(look, leaf, 0.35), 0.025, [0, 0.22], [0, -0.2]);
      }, (x - 0.3) * 1.3);
    }
    cloth(pen, yard, a, b, (c) => {
      c.moveTo(0.06, -0.44);
      c.lineTo(0.54, -0.44);
      c.lineTo(0.46, 0);
      c.lineTo(0.14, 0);
      c.closePath();
    }, [0, -0.5, 0.6, 0.6], yard.two, 0.13);
    person(pen, yard, 6, -0.42, 0, 1.24, { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[0.2, -0.56], [0.26, -0.52]], feet: [[-0.1, 0], [0.09, 0]], mood: 'laugh' }, {
      held: [null, (p) => {
        p.line(gold, 0.03, [0.06, 0.02], [0.2, -0.06]);
        p.box(gold, -0.08, -0.04, 0.16, 0.14, 0.02);
      }],
    });
  },
  // One piano for two
  (pen, yard) => {
    const { b, c, wood, look, line } = yard;
    const case_ = deep(look, yard.a, 0.24);
    cloth(pen, yard, case_, yard.a, (k) => k.roundRect(0.12, -1.02, 0.56, 1, 0.04), [0.1, -1.05, 0.7, 1.1], yard.two, 0.18);
    pen.poly(case_, [[-0.08, -0.62], [0.14, -0.66], [0.14, -0.5], [-0.08, -0.48]]);
    pen.poly(look.pale, [[-0.07, -0.66], [0.13, -0.7], [0.13, -0.63], [-0.07, -0.6]], 0.016);
    for (let i = 0; i < 4; i++) pen.line(line, 0.022, [-0.03 + i * 0.045, -0.665 - i * 0.008], [-0.02 + i * 0.045, -0.635 - i * 0.008]);
    legs(pen, wood, [[-0.05, -0.5, -0.05, 0], [-0.52, -0.38, -0.58, 0], [-0.3, -0.38, -0.26, 0]], 0.035);
    pen.box(b, -0.62, -0.44, 0.42, 0.1, 0.04);
    person(pen, yard, 7, -0.42, 0, 1.12, { hip: [0, -0.46], neck: [0.03, -0.76], hands: [[0.32, -0.61], [0.36, -0.62]], feet: [[0.14, -0.05], [0.2, -0.05]], legs: [-1, -1], mood: 'laugh' }, {}, { child: true });
    pen.at(0.4, -1.0, 0.62, (p) => drawCat(new Pen(p.ctx, look, p.pixel, 0.045), distinct(yard.wall, [look.pale, near(look, 30, 0.66), c], 80), line, 'sleep'));
  },
  // Two, and a pot between them
  (pen, yard) => {
    const { a, b, wood, look, gold } = yard;
    person(pen, yard, 8, -0.52, 0, 1.18, { hip: [0, -0.4], neck: [0.02, -0.72], hands: [[0.24, -0.62], [0.2, -0.56]], feet: [[0.14, 0], [0.2, 0.02]], legs: [-1, -1], mood: 'laugh' });
    person(pen, yard, 9, 0.52, 0, 1.18, { hip: [0, -0.4], neck: [-0.02, -0.72], hands: [[-0.24, -0.62], [-0.2, -0.56]], feet: [[-0.14, 0], [-0.2, 0.02]], legs: [1, 1], face: -1, mood: 'smile' });
    legs(pen, wood, [[-0.1, -0.5, -0.24, 0.04], [0.1, -0.5, 0.24, 0.04], [0, -0.5, 0, 0]], 0.04);
    cloth(pen, yard, a, b, (k) => k.ellipse(0, -0.6, 0.42, 0.2, 0, 0, TAU), [-0.5, -0.85, 1, 0.5], yard.two, 0.15);
    pen.ball(gold, 0, -0.72, 0.12, 0.11);
    pen.curve(gold, 0.045, [[0.1, -0.7], [0.18, -0.76], [0.2, -0.82]]);
    pen.disc(look.pale, 0, -0.84, 0.03);
    for (const x of [-0.24, 0.24]) pen.ball(look.pale, x, -0.6, 0.06, 0.045, 0, 0.018);
  },
];

// ── What one sees: calm, flat and without ornament. A window one wide and 1.2 high, its sill at y = 0 ─────────

const VIEWS: readonly Drawing[] = [
  // The bay with sails
  (pen, { look, water, leaf, red, gold }) => {
    pen.flat(light(look, water, 0.68), -0.6, -1.3, 1.2, 0.8);
    pen.flat(light(look, water, 0.12), -0.6, -0.62, 1.2, 0.7);
    pen.blob(light(look, leaf, 0.25), [[-0.7, -0.6], [-0.4, -0.82], [-0.1, -0.6]], 0);
    for (const [x, y, s, tone] of [[-0.18, -0.42, 1, look.pale], [0.25, -0.54, 0.7, red], [0.12, -0.18, 1.2, gold]] as const) pen.at(x, y, s, (b) => {
      b.facet(tone, [0.01, -0.28], [0.15, -0.05], [0.01, -0.05]);
      b.facet(tone, [-0.02, -0.23], [-0.02, -0.05], [-0.11, -0.05]);
      b.facet(look.ink, [-0.13, -0.03], [0.17, -0.03], [0.1, 0.03], [-0.08, 0.03]);
    });
  },
  // Hills
  (pen, { look, leaf, gold, red }) => {
    pen.flat(light(look, gold, 0.65), -0.6, -1.3, 1.2, 1.4);
    pen.disc(red, 0.2, -0.92, 0.13);
    pen.blob(light(look, leaf, 0.45), [[-0.8, 0.2], [-0.5, -0.66], [0, -0.5], [0.4, -0.72], [0.8, 0.2]], 0);
    pen.blob(leaf, [[-0.8, 0.3], [-0.4, -0.28], [0.2, -0.42], [0.8, 0.3]], 0);
    for (const [x, y] of [[-0.25, -0.24], [0.05, -0.33], [0.3, -0.26]]) pen.disc(deep(look, leaf, 0.35), x, y, 0.06, 0.12);
  },
  // Roofs
  (pen, { look, water, red, gold }) => {
    pen.flat(light(look, water, 0.55), -0.6, -1.3, 1.2, 1.4);
    for (const [x, y, w, tone] of [[-0.5, -0.56, 0.36, gold], [-0.12, -0.7, 0.32, look.pale], [0.22, -0.5, 0.4, light(look, red, 0.6)]] as const) {
      pen.flat(tone, x, y, w, 1);
      pen.facet(red, [x - 0.03, y], [x + w / 2, y - 0.16], [x + w + 0.03, y]);
      for (const dy of [0.12, 0.32]) for (const dx of [0.25, 0.65]) pen.flat(look.ink, x + w * dx - 0.02, y + dy, 0.055, 0.09);
    }
  },
  // Evening
  (pen, { look, water, gold, leaf }) => {
    const sky = deep(look, water, 0.45);
    pen.flat(sky, -0.6, -1.3, 1.2, 1.4);
    pen.disc(look.pale, 0.16, -0.92, 0.12);
    for (const [x, y] of [[-0.3, -1.02], [-0.12, -0.78], [0.36, -0.7], [-0.36, -0.68]]) pen.disc(gold, x, y, 0.018);
    pen.flat(deep(look, leaf, 0.45), -0.6, -0.36, 1.2, 0.5);
    for (const x of [-0.32, -0.05, 0.26]) pen.flat(gold, x, -0.3, 0.07, 0.09);
  },
  // A palm by the sea
  (pen, { look, water, leaf, wood, gold }) => {
    pen.flat(light(look, water, 0.62), -0.6, -1.3, 1.2, 0.9);
    pen.flat(water, -0.6, -0.5, 1.2, 0.3);
    pen.flat(light(look, gold, 0.5), -0.6, -0.24, 1.2, 0.4);
    pen.limb(wood, [[-0.08, 0], [-0.02, -0.4], [0.06, -0.76]], [0.045, 0.035, 0.03], 0);
    for (const t of [-2.9, -2.2, -1.5, -0.8, -0.1]) pen.limb(leaf, [[0.06, -0.76], polar(0.24, t, 0.06, -0.84), polar(0.4, t, 0.06, -0.68)], [0.025, 0.055, 0.01], 0);
  },
];

// scheme-mode: semantic — bg tints part of the walls, foregrounds paint the loud rooms
export const openWindowInteriors: PatternGenerator = {
  name: 'open-window-interiors',
  displayName: 'Open Window Interiors',
  description:
    'Rooms in loud flat colours, where the wallpaper climbs down onto the carpet and an open window is the calm part: sails in the bay, a table that shows all its legs, a cat on a striped chair, goldfish, and a reader with feet up.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const roomSize = getParam(options, paramDefs, 'roomSize');
    const ornament = getParam(options, paramDefs, 'ornament');
    const view = getParam(options, paramDefs, 'view');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.236, 64) * roomSize;
    const [slideX, slideY, firstHome, homeStep, firstView, firstColor] = rolls(forkRand(rand), 6);
    const roomAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const line = lerpColor(ink, look.brights[0], 0.05);
    const colors = paintsOf(look, night ? 0.3 : 0.4, night ? 0.62 : 0.74);
    const soft = look.single ? lerpColor(bg, look.brights[0], 0.35) : lerpColor(bg, nearestHue(look.brights, 45), 0.45);
    const paints = [...colors, soft];
    const down = 2.04;
    const wide = 2.36;
    const [offX, offY] = [(slideX - 0.5) * wide, (slideY - 0.5) * down];
    const stride = pick([1, 3, 7, 9], homeStep);
    /** Walls between rooms lean a little, each in its own way */
    const wallAt = (row: number, col: number): readonly [number, number] => {
      const [place, lean] = rolls(roomAt(row, col, 1), 2);
      const x = (col + wrap(row, 2) * 0.5) * wide + offX + (place - 0.5) * 0.3;
      return [x + (lean - 0.5) * 0.12, x - (lean - 0.5) * 0.12];
    };
    for (let row = Math.floor((-halfY - offY - 0.06) / down); row * down + offY < halfY + 0.06; row++) for (let col = Math.floor((-halfX - offX) / wide) - 2; col * wide + offX < halfX + 0.3; col++) {
      const [l0, l1] = wallAt(row, col);
      const [r0, r1] = wallAt(row, col + 1);
      if (Math.max(r0, r1) < -halfX - 0.1 || Math.min(l0, l1) > halfX + 0.1) continue;
      const top = row * down + offY;
      const floorY = top + down;
      const middle = (l0 + l1 + r0 + r1) / 4;
      const room = Math.min(r0, r1) - Math.max(l0, l1);
      const [k0, k1, k2, k3, white, side, horizon, shade] = rolls(roomAt(row, col), 8);
      const first = wrap(col * 2 + row * 3 + Math.floor(firstColor * paints.length), paints.length);
      const wall = paints[first];
      const others = [...paints.slice(first + 1), ...paints.slice(0, first)];
      const turned = (roll: number) => [...others.slice(Math.floor(roll * others.length)), ...others];
      const floor = distinct(wall, [...turned(k0), pale], 70);
      const a = distinct(wall, [...turned(k1).filter((color) => color !== floor), pale], 90);
      const b = distinct(a, [...turned(k2), pale], 90);
      const kinds = [k1, k2, k3, shade].map((roll, i) => wrap(Math.floor(roll * 3) + col * 5 + row * 7 + i * 3, ORNAMENTS.length));
      const yard: Yard = {
        look,
        line,
        wall,
        floor,
        a,
        b,
        c: distinct(b, [...turned(k3).filter((color) => color !== a), pale], 80),
        red: near(look, 5, 0.52),
        gold: near(look, 45, 0.78),
        leaf: toned(look, look.single ? look.brights[0] : nearestHue(look.brights, 140), 0.46),
        wood: near(look, 26, 0.36),
        water: near(look, 210, 0.56),
        one: kinds[1],
        two: kinds[2],
        much: ornament,
        wear: (n) => wearOf(look, wearAt(row, col, n), wall, colors),
      };
      // Contours in black or in white
      const contour = white < 0.36 ? pale : ink;
      const pen = new Pen(ctx, { ...look, ink: contour }, unit, 0.034);
      const shape = (c: Ctx) => {
        c.moveTo(l0, top);
        c.lineTo(r0, top);
        c.lineTo(r1, floorY);
        c.lineTo(l1, floorY);
        c.closePath();
      };
      ctx.save();
      ctx.beginPath();
      shape(ctx);
      ctx.clip();
      const left = Math.min(l0, l1) - 0.05;
      const span = Math.max(r0, r1) - left + 0.05;
      pen.flat(wall, left, top, span, down);
      const ground = floorY - 0.62 - horizon * 0.14;
      pen.flat(floor, left, ground, span, floorY - ground);
      // The wallpaper does not stop at the floor
      const size = 0.36 - ornament * 0.06;
      const strong = 0.25 + ornament * 0.6;
      const tone = distinct(wall, turned(k3), 70);
      const falls = ornament > 0.45 ? 0.36 : 0;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(left, top);
      ctx.lineTo(left + span, top);
      for (let i = 0; i <= 12; i++) ctx.lineTo(left + span - (i / 12) * span, ground + (i % 2 ? falls : falls * 0.55));
      ctx.closePath();
      ctx.clip();
      if (ornament > 0.15) adorn(pen, kinds[0], lerpColor(wall, tone, strong), lerpColor(wall, pale, strong * 0.8), left, top, span, ground + falls - top, size);
      ctx.restore();
      if (falls === 0) pen.line(deep(pen.look, wall, 0.72), 0.034, [left, ground], [left + span, ground]);
      // The carpet stands up as if it were a picture
      const tilt = (k0 - 0.5) * 0.12;
      const rug = (c: Ctx) => {
        c.moveTo(middle - room * 0.4, floorY - 0.42 + tilt);
        c.lineTo(middle + room * 0.38, floorY - 0.42 - tilt);
        c.lineTo(middle + room * 0.43, floorY - 0.07);
        c.lineTo(middle - room * 0.44, floorY - 0.05);
        c.closePath();
      };
      const carpet = distinct(floor, turned(shade).filter((color) => color !== a), 80);
      cloth(pen, yard, carpet, distinct(carpet, [pale, ...turned(k2)], 90), rug, [middle - room / 2, floorY - 0.55, room, 0.55], kinds[3], 0.17);

      // ── The window, open to both sides ─────────
      const way = side < 0.5 ? -1 : 1;
      const w = 0.62 + view * 0.5;
      const h = 0.78 + view * 0.44;
      const wx = middle + way * (room * 0.5 - w * 0.5 - 0.2);
      const sill = top + 0.2 + h;
      const frame = distinct(wall, [pale, ...others], 100);
      ctx.save();
      ctx.beginPath();
      ctx.rect(wx - w / 2, sill - h, w, h);
      ctx.clip();
      const scene = wrap(col * 2 + row + Math.floor(firstView * VIEWS.length), VIEWS.length);
      const zoom = Math.max(w / 1.06, h / 1.2);
      pen.at(wx, sill, zoom, (p) => VIEWS[scene](new Pen(ctx, look, p.pixel, 0.02), yard));
      ctx.restore();
      // A balcony in front of the view
      for (let i = 0; i <= 5; i++) pen.line(line, 0.022, [wx - w / 2 + (i / 5) * w, sill], [wx - w / 2 + (i / 5) * w, sill - 0.17]);
      pen.line(line, 0.03, [wx - w / 2, sill - 0.17], [wx + w / 2, sill - 0.17]);
      pen.stroke(deep(pen.look, frame, 0.72), 0.1, (c) => c.rect(wx - w / 2, sill - h, w, h));
      pen.stroke(frame, 0.055, (c) => c.rect(wx - w / 2, sill - h, w, h));
      for (const s of [-1, 1]) {
        const x = wx + (s * w) / 2;
        pen.poly(light(look, yard.water, 0.6), [[x, sill - h], [x + s * 0.2, sill - h - 0.07], [x + s * 0.2, sill + 0.1], [x, sill]]);
        pen.line(frame, 0.045, [x + s * 0.02, sill - h * 0.5], [x + s * 0.18, sill - h * 0.5 + 0.01]);
      }
      const drape = distinct(wall, [yard.c, ...turned(k1), pale], 80);
      const cx = wx - way * (w / 2 + 0.12);
      cloth(pen, yard, drape, distinct(drape, [pale, ...turned(k3)], 90), (c) => traceSmooth(c, [[cx - 0.17, top + 0.02], [cx + 0.17, top + 0.02], [cx + 0.1, sill - h * 0.4], [cx + 0.16, sill + 0.3], [cx - 0.16, sill + 0.34], [cx - 0.09, sill - h * 0.4]]), [cx - 0.3, top - 0.05, 0.6, h + 0.7], kinds[2], 0.14);
      pen.line(line, 0.035, [wx - w / 2 - 0.32, top + 0.08], [wx + w / 2 + 0.32, top + 0.08]);

      // Who is at home
      const home = wrap((col + row * 3) * stride + Math.floor(firstHome * HOMES.length), HOMES.length);
      pen.at(middle - way * room * 0.13, floorY - 0.2, 0.98, (p) => HOMES[home](p, yard), 0, way > 0, 0.034);
      ctx.restore();
      new Pen(ctx, look, unit).stroke(line, 0.062, shape);
    }
    ctx.restore();
  },
};
