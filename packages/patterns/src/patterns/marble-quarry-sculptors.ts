import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'blockSize', label: 'Block Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'veins', label: 'Veins', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'carving', label: 'Carving', min: 0.35, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

// ── Marble ─────────

interface Marble {
  /** The lit side, the front and the side away from the light */
  high: string;
  front: string;
  side: string;
  /** Rough, freshly broken stone */
  rough: string;
  line: string;
  vein: string;
  second: string;
  /** How much of the veins shows, 0.3 to 1 */
  amount: number;
}

type Vein = readonly Dot[];
/** Bold veins that run through a block and the figure in it alike. In units of the scene. */
const VEINS: readonly (readonly Vein[])[] = [
  [[[-0.7, -0.95], [-0.38, -0.7], [-0.2, -0.44], [0.1, -0.34], [0.32, -0.08], [0.6, 0.05]], [[-0.7, -0.42], [-0.44, -0.34], [-0.3, -0.12], [-0.05, 0.05]], [[-0.1, -1.1], [0.06, -0.86], [0.3, -0.76], [0.44, -0.5], [0.8, -0.42]]],
  [[[-0.62, 0.05], [-0.4, -0.24], [-0.36, -0.5], [-0.08, -0.7], [0.02, -1.1]], [[-0.2, 0.05], [0.02, -0.24], [0.26, -0.3], [0.4, -0.62], [0.72, -0.8]], [[-0.8, -0.66], [-0.6, -0.72], [-0.44, -1.1]]],
  [[[-0.8, -0.8], [-0.46, -0.86], [-0.24, -0.62], [0.06, -0.62], [0.24, -0.88], [0.6, -1]], [[-0.8, -0.24], [-0.48, -0.36], [-0.16, -0.22], [0.14, -0.4], [0.46, -0.24], [0.8, -0.3]], [[-0.34, 0.05], [-0.22, -0.1], [0.1, -0.06], [0.3, 0.05]]],
];

function drawVeins(pen: Pen, stone: Marble, set: number, strength = 1) {
  const lines = VEINS[wrap(set, VEINS.length)];
  const [alpha, wide] = [0.35 + stone.amount * 0.5, 0.45 + stone.amount * 0.75];
  lines.forEach((points, i) => {
    if (i === 2 && stone.amount < 0.55) return;
    const widths = points.map((_, k) => (0.008 + wrap(k * 5 + i * 3 + set, 4) * 0.007) * wide * strength);
    pen.limb(withAlpha(i % 2 ? stone.second : stone.vein, alpha), points, widths, 0);
    // A thin companion that leaves and comes back
    pen.curve(withAlpha(stone.vein, alpha * 0.8), 0.005, points.map(([x, y], k): Dot => [x + 0.035 + (k % 2) * 0.03, y - 0.03 - ((k + i) % 2) * 0.035]));
    const [bx, by] = points[Math.floor(points.length / 2)];
    pen.curve(withAlpha(stone.vein, alpha * 0.8), 0.006, [[bx, by], [bx + 0.06, by + 0.07], [bx + 0.05, by + 0.16], [bx + 0.12, by + 0.22]]);
  });
}

/** A part of a figure: smooth stone with the veins of its block */
function carve(pen: Pen, stone: Marble, set: number, tone: string, trace: (ctx: Ctx) => void, inside?: () => void) {
  pen.form(tone, trace, pen.rim, stone.line);
  pen.clip(trace, () => {
    drawVeins(pen, stone, set, 0.8);
    inside?.();
  });
}
const blobOf = (points: readonly Dot[]) => (c: Ctx) => traceSmooth(c, points);

/** Legs, necks and trunks of stone, with a dark side below */
function carvedLimb(pen: Pen, stone: Marble, points: readonly Dot[], widths: readonly number[], far = false) {
  const [tone, shade] = far ? [stone.side, stone.rough] : [stone.high, stone.front];
  pen.limb(stone.line, points, widths.map((w) => w + pen.rim / 2), 0);
  pen.limb(shade, points, widths, 0);
  pen.limb(tone, points.map(([x, y], i): Dot => [x - widths[i] * 0.16, y - widths[i] * 0.22]), widths.map((w) => w * 0.72), 0);
}

/** A block with a light top, a front and a dark side. The front may be broken open on the right. */
function block(pen: Pen, stone: Marble, set: number, [x0, y0, x1, y1]: Area, { depth = 0.1, broken = false, holes = true, inside }: { depth?: number; broken?: boolean; holes?: boolean; inside?: () => void } = {}) {
  const [dx, dy] = [depth, -depth * 0.55];
  const { line } = stone;
  if (!broken) pen.form(stone.side, (c) => {
    c.moveTo(x1, y0);
    c.lineTo(x1 + dx, y0 + dy);
    c.lineTo(x1 + dx, y1 + dy);
    c.lineTo(x1, y1);
    c.closePath();
  }, pen.rim, line);
  pen.form(stone.high, (c) => {
    c.moveTo(x0, y0);
    c.lineTo(x0 + dx, y0 + dy);
    c.lineTo(x1 + dx * (broken ? 0.4 : 1), y0 + dy);
    c.lineTo(x1, y0);
    c.closePath();
  }, pen.rim, line);
  const h = y1 - y0;
  const teeth: Dot[] = broken ? [[0, 0], [0.05, 0.1], [-0.02, 0.2], [0.07, 0.31], [0.01, 0.43], [0.08, 0.56], [0.02, 0.68], [0.09, 0.8], [0.03, 0.9], [0.06, 1]] : [[0, 0], [0, 1]];
  if (broken) pen.poly(stone.rough, [...teeth.map(([x, t]): Dot => [x1 + x + 0.055 + (t * 7 % 1) * 0.03, y0 + h * t]), [x1 - 0.1, y1], [x1 - 0.1, y0]]);
  inside?.();
  const front = (c: Ctx) => {
    c.moveTo(x0, y0);
    for (const [x, t] of teeth) c.lineTo(x1 + x, y0 + h * t);
    c.lineTo(x0, y1);
    c.closePath();
  };
  pen.form(stone.front, front, pen.rim, line);
  pen.clip(front, () => {
    drawVeins(pen, stone, set);
    // Half drill holes from the split
    if (holes) for (let x = x0 + 0.05; x < x1 - 0.02; x += 0.075) pen.line(withAlpha(line, 0.4), 0.012, [x, y0], [x, y0 + 0.07]);
    // Chisel marks beside the break
    if (broken) for (let i = 0; i < 9; i++) pen.line(withAlpha(line, 0.32), 0.007, [x1 - 0.12 + (i % 3) * 0.05, y0 + h * (0.06 + i * 0.105)], [x1 - 0.08 + (i % 3) * 0.05, y0 + h * (0.06 + i * 0.105) - 0.05]);
    pen.flat(withAlpha(line, 0.14), x0, y1 - 0.035, x1 - x0 + 0.2, 0.05);
  });
}

/** Chips on the ground */
function chips(pen: Pen, stone: Marble, x: number, width: number, count: number, turn: number) {
  for (let i = 0; i < count; i++) {
    const [cx, r] = [x + ((i * 0.618 + turn) % 1 - 0.5) * width, 0.012 + ((i * 7) % 4) * 0.006];
    pen.poly(i % 3 ? stone.high : stone.side, [[cx - r, 0.012 + (i % 3) * 0.012], [cx - r * 0.3, 0.012 + (i % 3) * 0.012 - r * 1.3], [cx + r, (i % 3) * 0.012 - r * 0.2], [cx + r * 0.7, 0.014 + (i % 3) * 0.012]], 0.007);
  }
}

// ── The figures in the stone. They look to the right and stand on y = 0. ─────────

const planes = (pen: Pen, stone: Marble, alpha: number, ...shapes: (readonly Dot[])[]) => {
  for (const shape of shapes) pen.facet(withAlpha(stone.line, alpha), ...shape);
};
/** Short parallel cuts, as a claw chisel leaves them */
function cuts(pen: Pen, stone: Marble, x: number, y: number, w: number, count: number, turn = 0.5) {
  for (let i = 0; i < count; i++) {
    const [px, py] = [x + (i % 4) * w * 0.27 + Math.floor(i / 4) * w * 0.12, y + Math.floor(i / 4) * w * 0.34];
    pen.line(withAlpha(stone.line, 0.4), 0.006, [px, py], [px + Math.cos(turn) * w * 0.2, py - Math.sin(turn) * w * 0.2]);
  }
}

function lionFace(pen: Pen, stone: Marble, set: number, asleep: boolean) {
  const { line, high, front, side, rough } = stone;
  const lock = (r: number, count: number, from: number, tone: string) => {
    for (let i = 0; i < count; i++) {
      const a = from + (i / count) * TAU;
      pen.form(tone, blobOf([polar(r * 0.5, a - 0.24), polar(r * 0.92, a - 0.24), polar(r * 1.2, a + 0.16), polar(r * 1.0, a + 0.24), polar(r * 0.5, a + 0.22)]), pen.rim, line);
    }
  };
  pen.disc(rough, 0, 0, 1.24);
  lock(1.34, 17, 0.2, side);
  lock(1.12, 15, 0.5, front);
  lock(0.92, 12, 0.1, high);
  for (const s of [-1, 1]) {
    pen.form(high, (c) => c.arc(s * 0.74, -0.7, 0.26, 0, TAU), pen.rim, line);
    pen.disc(rough, s * 0.74, -0.68, 0.13);
  }
  const face = blobOf([[0, -0.88], [0.5, -0.8], [0.78, -0.36], [0.66, 0.14], [0.46, 0.62], [0, 0.84], [-0.46, 0.62], [-0.66, 0.14], [-0.78, -0.36], [-0.5, -0.8]]);
  carve(pen, stone, set, high, face, () => {
    planes(pen, stone, 0.14, [[0.1, -0.9], [0.9, -0.9], [0.9, 0.9], [0.24, 0.9], [0.2, 0.2], [0.16, -0.3]]);
    planes(pen, stone, 0.1, [[-0.16, -0.34], [0.16, -0.34], [0.24, 0.16], [-0.24, 0.16]], [[-0.5, -0.7], [0, -0.46], [0.5, -0.7], [0.2, -0.95], [-0.2, -0.95]]);
  });
  for (const s of [-1, 1]) {
    pen.form(high, (c) => c.ellipse(s * 0.2, 0.36, 0.27, 0.2, 0, 0, TAU), 0.05, line);
    pen.curve(line, 0.08, [[s * 0.2, -0.4], [s * 0.38, -0.47], [s * 0.55, -0.38]]);
    if (asleep) pen.arc(line, 0.085, s * 0.36, -0.22, 0.15, 0.15 * Math.PI, 0.85 * Math.PI);
    else {
      pen.form(front, (c) => c.ellipse(s * 0.36, -0.14, 0.15, 0.1, 0, 0, TAU), 0.06, line);
      pen.disc(line, s * 0.36 + 0.03, -0.13, 0.06);
    }
    for (const [x, y] of [[0.16, 0.36], [0.27, 0.3], [0.3, 0.42]]) pen.disc(line, s * x, y, 0.028);
  }
  pen.form(rough, (c) => {
    c.moveTo(-0.2, 0.08);
    c.lineTo(0.2, 0.08);
    c.quadraticCurveTo(0.14, 0.24, 0, 0.28);
    c.quadraticCurveTo(-0.14, 0.24, -0.2, 0.08);
  }, 0.06, line);
  pen.curve(line, 0.06, [[-0.32, 0.46], [-0.16, 0.54], [0, 0.42], [0.16, 0.54], [0.32, 0.46]]);
}

/** A cat that sits, for the one of marble and the one of fur */
function sittingCat(pen: Pen, { base, light: chest, line, pink }: { base: string; light: string; line: string; pink: string }, stripes: string | null, trimTail: boolean) {
  if (!trimTail) for (const [w, c] of [[0.066, line], [0.05, base]] as const) pen.limb(c, [[0.2, -0.07], [0.42, -0.02], [0.52, -0.16], [0.44, -0.3]], [w, w, w * 0.9, w * 0.7], 0);
  const body = blobOf([[0, -0.74], [0.17, -0.62], [0.24, -0.4], [0.31, -0.12], [0.24, 0], [-0.24, 0], [-0.31, -0.12], [-0.24, -0.4], [-0.17, -0.62]]);
  pen.form(base, body, pen.rim, line);
  pen.clip(body, () => {
    if (stripes) for (const s of [-1, 1]) for (const y of [-0.5, -0.36, -0.22]) pen.limb(stripes, [[s * 0.34, y - 0.02], [s * 0.14, y + 0.03]], [0.026, 0.006], 0);
    pen.disc(chest, 0, -0.4, 0.1, 0.22);
  });
  for (const s of [-1, 1]) {
    pen.curve(line, 0.013, [[s * 0.03, -0.3], [s * 0.035, -0.1]]);
    pen.form(chest, (c) => c.ellipse(s * 0.075, -0.03, 0.068, 0.045, 0, 0, TAU), 0.014, line);
    pen.form(base, (c) => {
      c.moveTo(s * 0.2, -0.86);
      c.lineTo(s * 0.21, -1.12);
      c.lineTo(s * 0.03, -0.99);
      c.closePath();
    }, pen.rim, line);
    pen.facet(pink, [s * 0.165, -0.93], [s * 0.175, -1.05], [s * 0.08, -0.98]);
  }
  pen.form(base, (c) => c.ellipse(0, -0.84, 0.235, 0.185, 0, 0, TAU), pen.rim, line);
  if (stripes) for (const x of [-0.06, 0, 0.06]) pen.line(stripes, 0.022, [x, -1.01], [x * 0.8, -0.94]);
  for (const s of [-1, 1]) {
    pen.arc(line, 0.02, s * 0.1, -0.83, 0.042, Math.PI * 1.1, Math.PI * 1.9);
    for (const k of [-1, 1]) pen.line(withAlpha(line, 0.8), 0.007, [s * 0.13, -0.77 + k * 0.016], [s * 0.3, -0.78 + k * 0.045]);
  }
  pen.facet(line, [-0.025, -0.8], [0.025, -0.8], [0, -0.775]);
  pen.curve(line, 0.014, [[-0.05, -0.755], [-0.025, -0.74], [0, -0.77], [0.025, -0.74], [0.05, -0.755]]);
}

type Figure = (pen: Pen, stone: Marble, set: number) => void;
const FIGURES = {
  /** Lies half out of the block and takes its time */
  lion(pen, stone, set) {
    carvedLimb(pen, stone, [[0.12, -0.3], [0.36, -0.13], [0.62, -0.1]], [0.09, 0.066, 0.05], true);
    block(pen, stone, set, [-0.62, -0.8, 0, 0], { broken: true });
    carve(pen, stone, set, stone.high, blobOf([[-0.12, -0.6], [0.1, -0.66], [0.27, -0.5], [0.31, -0.26], [0.26, -0.04], [0.06, 0], [-0.1, -0.12]]), () => planes(pen, stone, 0.13, [[-0.1, -0.2], [0.34, -0.4], [0.34, 0.02], [-0.1, 0.02]]));
    carvedLimb(pen, stone, [[0.1, -0.24], [0.28, -0.075], [0.56, -0.055]], [0.1, 0.075, 0.056]);
    pen.form(stone.high, (c) => c.ellipse(0.61, -0.054, 0.082, 0.056, 0, 0, TAU), pen.rim, stone.line);
    for (const x of [0.61, 0.65]) pen.line(stone.line, 0.01, [x, -0.06], [x + 0.014, -0.012]);
    cuts(pen, stone, -0.06, -0.46, 0.12, 8);
    pen.at(0.2, -0.64, 0.235, (face) => lionFace(face, stone, set, false), 0.04, false, 0.055);
  },
  /** Jumps out of the stone, front half first */
  horse(pen, stone, set) {
    carvedLimb(pen, stone, [[0.14, -0.42], [0.4, -0.52], [0.5, -0.34]], [0.085, 0.055, 0.036], true);
    block(pen, stone, set, [-0.62, -0.74, -0.04, 0], { broken: true });
    carve(pen, stone, set, stone.high, blobOf([[-0.14, -0.6], [0.04, -0.72], [0.2, -0.62], [0.27, -0.42], [0.2, -0.2], [0.02, -0.12], [-0.14, -0.16]]), () => planes(pen, stone, 0.13, [[-0.2, -0.34], [0.3, -0.42], [0.3, 0], [-0.2, 0]]));
    // Neck, then the mane in five cut waves
    const neck = blobOf([[-0.06, -0.62], [0.02, -0.84], [0.14, -1.04], [0.27, -1.1], [0.36, -1.0], [0.34, -0.84], [0.28, -0.66], [0.24, -0.48], [0.06, -0.46]]);
    for (const [x, y, a] of [[-0.02, -0.68, 0.7], [0, -0.8, 0.8], [0.04, -0.92, 0.95], [0.1, -1.02, 1.1], [0.19, -1.1, 1.4]]) pen.at(x, y, 1, (lock) => {
      lock.form(stone.side, (c) => {
        c.moveTo(0.05, -0.06);
        c.bezierCurveTo(-0.08, -0.12, -0.2, -0.06, -0.2, 0.05);
        c.bezierCurveTo(-0.13, 0, -0.07, 0.02, 0.03, 0.09);
        c.closePath();
      }, lock.rim, stone.line);
      lock.curve(withAlpha(stone.line, 0.6), 0.006, [[0.02, 0], [-0.08, -0.04], [-0.17, 0.02]]);
    }, a - 0.9);
    carve(pen, stone, set, stone.high, neck, () => planes(pen, stone, 0.12, [[0.2, -1], [0.4, -0.9], [0.32, -0.4], [0.14, -0.4]]));
    pen.form(stone.front, (c) => {
      c.moveTo(0.2, -1.08);
      c.lineTo(0.22, -1.23);
      c.lineTo(0.31, -1.09);
      c.closePath();
    }, pen.rim, stone.line);
    carve(pen, stone, set, stone.high, blobOf([[0.18, -1.06], [0.31, -1.11], [0.44, -1.0], [0.58, -0.83], [0.62, -0.72], [0.56, -0.66], [0.45, -0.71], [0.34, -0.79], [0.21, -0.86]]), () => {
      planes(pen, stone, 0.13, [[0.2, -0.86], [0.42, -0.9], [0.6, -0.72], [0.56, -0.6], [0.3, -0.7]]);
    });
    pen.form(stone.front, (c) => c.ellipse(0.35, -0.98, 0.034, 0.025, 0.6, 0, TAU), 0.01, stone.line);
    pen.disc(stone.line, 0.358, -0.977, 0.014);
    pen.disc(stone.line, 0.56, -0.755, 0.014, 0.01, 0.8);
    pen.curve(stone.line, 0.011, [[0.58, -0.69], [0.52, -0.71], [0.47, -0.755]]);
    carvedLimb(pen, stone, [[0.12, -0.3], [0.38, -0.36], [0.41, -0.12]], [0.09, 0.06, 0.036]);
    for (const [x, y] of [[0.412, -0.08], [0.512, -0.29]]) pen.form(stone.rough, (c) => c.roundRect(x - 0.042, y - 0.03, 0.084, 0.06, [0.02, 0.02, 0.006, 0.006]), pen.rim, stone.line);
    cuts(pen, stone, -0.08, -0.44, 0.12, 8);
  },
  /** Only one foot is out */
  foot(pen, stone, set) {
    block(pen, stone, set, [-0.6, -0.92, 0.0, 0], {
      broken: true,
      inside: () => {
        for (const [x, y, r] of [[0.33, -0.31, 0.046], [0.4, -0.278, 0.055], [0.475, -0.235, 0.064], [0.555, -0.185, 0.073]]) {
          pen.form(stone.front, (c) => c.ellipse(x, y, r * 1.2, r, 0.35, 0, TAU), pen.rim, stone.line);
          pen.form(stone.high, (c) => c.ellipse(x + r * 0.55, y - r * 0.2, r * 0.5, r * 0.42, 0.5, 0, TAU), 0.009, stone.line);
        }
        // The leg goes on inside the block
        carve(pen, stone, set, stone.high, blobOf([[-0.3, -0.86], [0.06, -0.82], [0.13, -0.62], [0.19, -0.44], [0.36, -0.29], [0.56, -0.17], [0.62, -0.06], [0.5, 0], [0.24, -0.035], [0.1, -0.02], [-0.3, 0]]), () => {
          planes(pen, stone, 0.14, [[-0.1, -0.1], [0.24, -0.12], [0.66, -0.06], [0.66, 0.04], [-0.1, 0.04]]);
          planes(pen, stone, 0.08, [[0.05, -0.8], [0.14, -0.6], [0.24, -0.38], [0.5, -0.2], [0.24, -0.26], [0.08, -0.4]]);
        });
        pen.form(stone.high, (c) => c.ellipse(0.62, -0.088, 0.112, 0.088, 0.12, 0, TAU), pen.rim, stone.line);
        pen.form(stone.front, (c) => c.ellipse(0.685, -0.118, 0.05, 0.038, 0.5, 0, TAU), 0.01, stone.line);
        pen.curve(withAlpha(stone.line, 0.6), 0.009, [[0.1, -0.2], [0.15, -0.28], [0.22, -0.22]]);
        cuts(pen, stone, 0.09, -0.52, 0.12, 6);
      },
    });
  },
  /** A large head in profile that is about to sneeze */
  head(pen, stone, set) {
    block(pen, stone, set, [-0.6, -1.06, -0.06, 0], { broken: true });
    const face: Dot[] = [[0.0, -1.08], [0.2, -1.05], [0.3, -0.92], [0.31, -0.78], [0.36, -0.68], [0.45, -0.575], [0.34, -0.53], [0.385, -0.47], [0.34, -0.425], [0.37, -0.375], [0.325, -0.32], [0.35, -0.23], [0.26, -0.15], [0.1, -0.2], [0.1, 0], [-0.16, 0], [-0.18, -0.5]];
    carve(pen, stone, set, stone.high, blobOf(face), () => {
      planes(pen, stone, 0.13, [[-0.2, -0.3], [0.12, -0.24], [0.26, -0.15], [0.12, 0.02], [-0.2, 0.02]]);
      planes(pen, stone, 0.1, [[0.12, -0.6], [0.3, -0.52], [0.26, -0.28], [0.1, -0.3]], [[0.3, -0.76], [0.45, -0.57], [0.34, -0.55]]);
    });
    pen.curve(stone.line, 0.018, [[0.15, -0.8], [0.24, -0.835], [0.31, -0.79]]);
    pen.curve(stone.line, 0.014, [[0.18, -0.69], [0.24, -0.665], [0.3, -0.69]]);
    pen.curve(stone.line, 0.009, [[0.2, -0.72], [0.25, -0.735], [0.3, -0.71]]);
    pen.curve(stone.line, 0.01, [[0.36, -0.545], [0.335, -0.56], [0.33, -0.59]]);
    pen.curve(stone.line, 0.012, [[0.345, -0.425], [0.29, -0.42], [0.25, -0.4]]);
    pen.form(stone.high, (c) => c.ellipse(-0.02, -0.62, 0.05, 0.075, 0.15, 0, TAU), pen.rim, stone.line);
    pen.arc(stone.line, 0.009, -0.015, -0.62, 0.028, -2, 1.6);
    // Curls in rows
    const curls: Dot[] = [[-0.12, -0.72], [-0.14, -0.84], [-0.1, -0.97], [0, -1.07], [0.12, -1.09], [0.22, -1.03], [0.0, -0.93], [0.12, -0.97], [0.07, -0.84], [-0.02, -0.78], [0.2, -0.92]];
    curls.forEach(([x, y], i) => {
      pen.form(i % 2 ? stone.front : stone.side, (c) => c.arc(x, y, 0.074, 0, TAU), pen.rim, stone.line);
      pen.curve(stone.line, 0.01, [[x + 0.045, y], [x + 0.01, y + 0.04], [x - 0.035, y + 0.005], [x - 0.005, y - 0.03], [x + 0.018, y - 0.004]]);
    });
    cuts(pen, stone, -0.12, -0.4, 0.13, 8);
  },
  /** A hand that wants to help */
  hand(pen, stone, set) {
    carvedLimb(pen, stone, [[0.1, -0.76], [0.17, -0.88], [0.21, -1.0]], [0.045, 0.043, 0.036]);
    carvedLimb(pen, stone, [[0.035, -0.8], [0.06, -0.96], [0.07, -1.12]], [0.048, 0.047, 0.04]);
    carvedLimb(pen, stone, [[-0.045, -0.8], [-0.05, -1.0], [-0.06, -1.16]], [0.05, 0.048, 0.041]);
    carvedLimb(pen, stone, [[-0.125, -0.78], [-0.16, -0.94], [-0.19, -1.09]], [0.048, 0.047, 0.04]);
    carve(pen, stone, set, stone.high, blobOf([[-0.13, -0.3], [-0.13, -0.46], [-0.18, -0.6], [-0.18, -0.78], [-0.06, -0.84], [0.08, -0.82], [0.15, -0.74], [0.15, -0.58], [0.11, -0.44], [0.13, -0.3]]), () => planes(pen, stone, 0.13, [[0.02, -0.9], [0.2, -0.8], [0.2, -0.3], [0.04, -0.3]]));
    carvedLimb(pen, stone, [[-0.1, -0.54], [-0.24, -0.63], [-0.32, -0.78]], [0.066, 0.053, 0.042]);
    pen.curve(withAlpha(stone.line, 0.6), 0.009, [[-0.14, -0.7], [-0.02, -0.66], [0.12, -0.7]]);
    pen.curve(withAlpha(stone.line, 0.6), 0.009, [[-0.02, -0.48], [-0.04, -0.6], [-0.12, -0.66]]);
    block(pen, stone, set, [-0.38, -0.36, 0.36, 0]);
    pen.poly(stone.rough, [[-0.2, -0.33], [-0.15, -0.41], [-0.08, -0.37], [-0.02, -0.42], [0.06, -0.37], [0.13, -0.42], [0.2, -0.33], [0.1, -0.29], [0, -0.32], [-0.1, -0.28]]);
  },
  /** Trunk first */
  elephant(pen, stone, set) {
    carvedLimb(pen, stone, [[0.26, -0.4], [0.27, -0.2], [0.26, -0.05]], [0.09, 0.085, 0.085], true);
    block(pen, stone, set, [-0.62, -0.96, -0.1, 0], { broken: true });
    carve(pen, stone, set, stone.high, blobOf([[-0.2, -0.86], [0.02, -0.92], [0.24, -0.8], [0.32, -0.5], [0.24, -0.26], [-0.2, -0.18]]), () => planes(pen, stone, 0.13, [[-0.2, -0.36], [0.34, -0.46], [0.34, 0], [-0.2, 0]]));
    carvedLimb(pen, stone, [[0.02, -0.4], [0.04, -0.2], [0.03, -0.06]], [0.11, 0.095, 0.095]);
    for (const x of [-0.03, 0.03, 0.085]) pen.arc(stone.line, 0.009, x, -0.005, 0.026, Math.PI, TAU);
    carvedLimb(pen, stone, [[0.26, -0.62], [0.38, -0.4], [0.5, -0.3], [0.62, -0.38], [0.64, -0.56], [0.58, -0.68]], [0.13, 0.1, 0.075, 0.06, 0.05, 0.043]);
    for (const [x, y, a] of [[0.33, -0.48, 0.5], [0.38, -0.4, 0.7], [0.45, -0.33, 1], [0.53, -0.3, 1.6], [0.6, -0.36, 2.4]]) pen.line(withAlpha(stone.line, 0.55), 0.008, polar(0.05, a - 1.9, x, y), polar(0.05, a + 0.4 + Math.PI * 0.4, x, y));
    pen.form(stone.front, (c) => {
      c.moveTo(0.23, -0.46);
      c.quadraticCurveTo(0.34, -0.28, 0.5, -0.4);
      c.quadraticCurveTo(0.38, -0.4, 0.31, -0.52);
      c.closePath();
    }, pen.rim, stone.line);
    carve(pen, stone, set, stone.front, blobOf([[0.1, -0.86], [0.13, -0.66], [0.08, -0.42], [-0.06, -0.3], [-0.2, -0.4], [-0.26, -0.62], [-0.18, -0.86], [-0.02, -0.94]]), () => planes(pen, stone, 0.12, [[-0.3, -0.5], [0.1, -0.6], [0.1, -0.2], [-0.3, -0.2]]));
    pen.curve(withAlpha(stone.line, 0.5), 0.009, [[0.02, -0.8], [0.04, -0.62], [-0.02, -0.46]]);
    pen.disc(stone.line, 0.215, -0.69, 0.02, 0.022);
    pen.curve(stone.line, 0.01, [[0.17, -0.74], [0.215, -0.75], [0.25, -0.72]]);
    cuts(pen, stone, -0.22, -0.7, 0.13, 8);
  },
  /** The veins are the sea, and something dives in it */
  tail(pen, stone, set) {
    const fluke = (c: Ctx) => {
      c.moveTo(-0.16, -0.16);
      c.bezierCurveTo(-0.1, -0.42, -0.06, -0.56, -0.08, -0.68);
      c.bezierCurveTo(-0.24, -0.7, -0.48, -0.78, -0.56, -1.02);
      c.bezierCurveTo(-0.36, -0.98, -0.12, -1.0, 0, -0.84);
      c.bezierCurveTo(0.12, -1.0, 0.36, -0.98, 0.56, -1.02);
      c.bezierCurveTo(0.48, -0.78, 0.24, -0.7, 0.08, -0.68);
      c.bezierCurveTo(0.06, -0.56, 0.1, -0.42, 0.18, -0.16);
      c.closePath();
    };
    carve(pen, stone, set, stone.high, fluke, () => {
      planes(pen, stone, 0.14, [[0.02, -0.84], [0.6, -1.04], [0.5, -0.7], [0.1, -0.66], [0.2, -0.1], [0.04, -0.1]]);
      for (const s of [-1, 1]) for (const k of [0, 1, 2]) pen.curve(withAlpha(stone.line, 0.4), 0.008, [[s * (0.1 + k * 0.05), -0.76 - k * 0.02], [s * (0.22 + k * 0.06), -0.83 - k * 0.02], [s * (0.34 + k * 0.06), -0.95]]);
    });
    block(pen, stone, set, [-0.52, -0.2, 0.46, 0], { holes: false, depth: 0.12 });
    for (const [r, x] of [[0.24, 0.02], [0.33, 0.03]]) pen.stroke(withAlpha(stone.line, 0.6), 0.011, (c) => c.ellipse(x, -0.225, r, 0.034, 0, 0.15 * Math.PI, 0.92 * Math.PI));
  },
  /** Nearly done, only the tail is missing */
  cat(pen, stone, set) {
    block(pen, stone, set, [0.08, -0.34, 0.44, 0]);
    sittingCat(pen, { base: stone.high, light: stone.front, line: stone.line, pink: stone.side }, null, true);
    pen.clip(blobOf([[0, -0.74], [0.17, -0.62], [0.24, -0.4], [0.31, -0.12], [0.24, 0], [-0.24, 0], [-0.31, -0.12], [-0.24, -0.4], [-0.17, -0.62]]), () => drawVeins(pen, stone, set, 0.6));
    planes(pen, stone, 0.1, [[0.06, -0.68], [0.17, -0.6], [0.24, -0.38], [0.3, -0.1], [0.24, -0.02], [0.12, -0.02]]);
  },
} satisfies Record<string, Figure>;

// ── Workers ─────────

const WORK = {
  chisel: { hip: [-0.02, -0.47], neck: [0.05, -0.78], hands: [[-0.1, -0.98], [0.3, -0.7]], feet: [[-0.17, 0], [0.12, 0]], arms: [-1, 1] },
  high: { hip: [0, -0.47], neck: [0.03, -0.79], hands: [[0.02, -1.08], [0.26, -0.98]], feet: [[-0.1, 0], [0.1, 0]], arms: [1, 1], nod: -0.2 },
  wait: { hip: [-0.02, -0.26], neck: [0, -0.58], hands: [[0.16, -0.48], [0.2, -0.62]], feet: [[0.26, 0], [0.32, -0.02]], arms: [1, 1], mood: 'sleep' },
  pull: { hip: [-0.1, -0.4], neck: [-0.22, -0.7], hands: [[0.12, -0.6], [0.2, -0.64]], feet: [[0.06, 0], [0.24, 0]], arms: [1, 1], legs: [-1, -1], mood: 'puff' },
  brush: { hip: [0, -0.47], neck: [0.04, -0.78], hands: [[0.16, -0.5], [0.26, -0.7]], feet: [[-0.1, 0], [0.12, 0]], arms: [1, 1] },
  climb: { hip: [0, -0.46], neck: [0.05, -0.77], hands: [[0.2, -0.98], [0.24, -0.86]], feet: [[0.06, -0.12], [0.02, 0]], nod: -0.15 },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.22, -1.02], [0.22, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  five: { hip: [0, -0.46], neck: [0.02, -0.77], hands: [[-0.14, -0.5], [0.24, -1.0]], feet: [[-0.05, 0], [0.06, -0.1]], arms: [1, -1], mood: 'laugh' },
  guide: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.26, -0.9], [0.26, -0.9]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'open' },
  lunch: { hip: [0, -0.02], neck: [0.03, -0.35], hands: [[0.15, -0.24], [0.17, -0.44]], feet: [[0.2, 0.32], [0.27, 0.3]], arms: [1, 1], mood: 'smile' },
  nap: { hip: [0, -0.04], neck: [-0.3, -0.12], hands: [[-0.02, -0.1], [0.02, -0.12]], feet: [[0.42, -0.02], [0.44, -0.04]], arms: [-1, -1], legs: [-1, -1], face: 1, mood: 'sleep', nod: 0.5 },
  carry: { hip: [0, -0.47], neck: [0.02, -0.79], hands: [[-0.15, -0.44], [0.16, -0.44]], feet: [[-0.15, 0], [0.13, -0.02]] },
} satisfies Record<string, Pose>;
type Job = keyof typeof WORK;

interface Quarry {
  pen: Pen;
  look: Look;
  stone: Marble;
  wood: string;
  steel: string;
  rope: string;
  dust: string;
  worker: (x: number, y: number, k: number, job: Job, mirror?: boolean, held?: Extras['held']) => void;
}

/** Figures are drawn at this share of a scene's unit */
const FIGURE = 0.78;
const TALL = 0.3;

function ladder({ pen, wood }: Quarry, x: number, y: number, h: number, lean = 0.1) {
  for (const [color, w] of [[deep(pen.look, wood, 0.7), 0.022], [wood, 0.011]] as const) {
    for (const s of [-1, 1]) pen.line(color, w, [x + s * 0.035, y], [x + s * 0.03 + lean, y - h]);
    for (let i = 1; i * 0.055 < h; i++) pen.line(color, w * 0.9, [x - 0.033 + (lean * i * 0.055) / h, y - i * 0.055], [x + 0.033 + (lean * i * 0.055) / h, y - i * 0.055]);
  }
}
const puff = ({ pen, dust }: Quarry, x: number, y: number, size: number) => {
  for (const [dx, dy, r] of [[0, 0, 1], [0.9, -0.4, 0.7], [-0.7, -0.5, 0.6], [0.3, -1.1, 0.5]]) pen.disc(dust, x + dx * size, y + dy * size, r * size);
};

const tools = ({ look, wood, steel }: Quarry) => ({
  hammer: (p: Pen) => p.at(0, 0, 1, (h) => {
    h.limb(wood, [[0, 0.05], [0, -0.13]], [0.015, 0.013]);
    h.box(steel, -0.07, -0.18, 0.14, 0.065, 0.015);
  }, -0.5),
  chisel: (p: Pen) => p.at(0, 0, 1, (h) => {
    h.limb(steel, [[-0.07, 0], [0.12, 0]], [0.017, 0.012]);
    h.box(steel, -0.09, -0.024, 0.03, 0.048, 0.006);
  }, 0.12),
  brush: (p: Pen) => p.at(0, 0, 1, (h) => {
    h.limb(wood, [[0, 0.08], [0, -0.24]], [0.012, 0.012]);
    h.form(near(look, 45, 0.7), (c) => {
      c.moveTo(-0.03, -0.24);
      c.lineTo(0.03, -0.24);
      c.quadraticCurveTo(0.07, -0.34, 0.02, -0.44);
      c.quadraticCurveTo(-0.06, -0.34, -0.03, -0.24);
    });
  }, 0.8),
  cup: (p: Pen) => {
    p.box(look.pale, -0.01, -0.045, 0.07, 0.07, 0.012);
    p.arc(withAlpha(look.pale, 0.9), 0.012, 0.03, -0.1, 0.022, 1.6, 4.6);
  },
  bucket: (p: Pen) => {
    p.poly(steel, [[-0.07, 0.04], [0.07, 0.04], [0.05, 0.19], [-0.05, 0.19]]);
    p.arc(deep(look, steel, 0.6), 0.01, 0, 0.04, 0.05, Math.PI, TAU);
  },
  sandwich: (p: Pen) => p.box(near(look, 40, 0.72), -0.01, -0.05, 0.1, 0.05, 0.02),
});

type SceneOf = (site: Quarry, set: number, size: number) => void;
const SCENES: readonly SceneOf[] = [
  (site, set, size) => {
    site.pen.at(-0.1, 0, size, (p) => FIGURES.lion(p, site.stone, set));
    const x = 0.5 * size;
    // Sits on his toolbox until the lion is ready
    site.pen.box(site.wood, x + 0.0, -0.075, 0.11, 0.075, 0.006, 0.008);
    site.worker(x + 0.06, 0, 0, 'wait', true, [null, tools(site).cup]);
    site.worker(-0.46 * size, -0.8 * size, 1, 'lunch', false, [null, tools(site).sandwich]);
  },
  (site, set, size) => {
    site.pen.at(-0.08, 0, size, (p) => FIGURES.horse(p, site.stone, set));
    puff(site, 0.36 * size, -0.08, 0.034);
    site.worker(0.42 * size, 0.01, 0, 'chisel', true, [tools(site).hammer, tools(site).chisel]);
    site.worker(-0.42 * size, -0.74 * size, 1, 'brush', true, [null, tools(site).brush]);
  },
  (site, set, size) => {
    site.pen.at(-0.12, 0, size, (p) => FIGURES.foot(p, site.stone, set));
    const x = 0.52 * size;
    // Tickles the toes
    site.worker(x, 0.015, 0, 'brush', true, [null, tools(site).brush]);
    site.worker(-0.32 * size, -0.92 * size, 1, 'nap');
    for (const [dx, dy, a] of [[0.36, -0.36, -0.7], [0.44, -0.33, -0.35], [0.28, -0.4, -1]]) site.pen.line(site.stone.line, 0.009, [dx * size, dy * size], [dx * size + Math.cos(a) * 0.05, dy * size + Math.sin(a) * 0.05]);
  },
  (site, set, size) => {
    site.pen.at(-0.04, 0, size, (p) => FIGURES.head(p, site.stone, set));
    const x = 0.47 * size;
    ladder(site, x, 0.02, 0.4 * size, -0.03);
    site.worker(x - 0.01, -0.3 * size, 0, 'brush', true, [null, tools(site).brush]);
    site.worker(-0.38 * size, 0.02, 1, 'chisel', false, [tools(site).hammer, tools(site).chisel]);
    puff(site, -0.24 * size, -0.21, 0.028);
  },
  (site, set, size) => {
    site.pen.at(0.04, 0, size, (p) => FIGURES.hand(p, site.stone, set));
    const x = -0.36 * size;
    ladder(site, x, 0.02, 0.56 * size, 0.05);
    site.worker(x - 0.01, -0.56 * size, 0, 'five');
    for (const a of [-2.4, -1.9, -1.4]) site.pen.line(site.stone.line, 0.01, polar(0.05, a, x + 0.09, -0.56 * size - 0.32), polar(0.09, a, x + 0.09, -0.56 * size - 0.32));
    site.worker(0.46 * size, 0.015, 1, 'cheer');
  },
  (site, set, size) => {
    site.pen.at(-0.06, 0, size, (p) => {
      FIGURES.elephant(p, site.stone, set);
      // It has taken the hammer
      p.at(0.57, -0.74, 0.62, (h) => tools(site).hammer(h), 0.7);
    });
    site.worker(0.55 * size, 0.015, 0, 'cheer');
    site.worker(-0.42 * size, -0.96 * size, 1, 'chisel', true, [tools(site).hammer, tools(site).chisel]);
  },
  (site, set, size) => {
    site.pen.at(0, 0, size, (p) => FIGURES.tail(p, site.stone, set));
    site.worker(-0.47 * size, 0.02, 0, 'high', false, [tools(site).hammer, tools(site).chisel]);
    site.worker(0.44 * size, 0.015, 1, 'carry', true, [tools(site).bucket, tools(site).bucket]);
  },
  (site, set, size) => {
    const { pen, look, stone } = site;
    const fur = distinct(stone.high, [near(look, 24, 0.48), look.ink], 120);
    pen.at(0.17, 0, size * 0.92, (p) => FIGURES.cat(p, stone, set));
    pen.at(-0.22 * size, 0.015, size * 0.84, (p) => sittingCat(p, { base: fur, light: light(look, fur, 0.7), line: deep(look, fur, 0.75), pink: light(look, near(look, 5, 0.6), 0.3) }, deep(look, fur, 0.35), false), 0.07, true);
    const [hx, hy] = [-0.02, -1.04 * size];
    pen.form(near(look, 4, 0.5), (c) => {
      c.moveTo(hx, hy + 0.05);
      c.bezierCurveTo(hx - 0.09, hy - 0.01, hx - 0.05, hy - 0.08, hx, hy - 0.03);
      c.bezierCurveTo(hx + 0.05, hy - 0.08, hx + 0.09, hy - 0.01, hx, hy + 0.05);
    });
    site.worker(0.58 * size, 0.015, 0, 'chisel', true, [tools(site).hammer, tools(site).chisel]);
  },
  (site, set, size) => {
    // A block comes down with great care, onto a cushion
    const { pen, stone, wood, rope, look } = site;
    const post = (a: Dot, b: Dot, w: number) => pen.limb(wood, [a, b], [w, w * 0.8]);
    const tip: Dot = [0.2, -0.93 * size];
    post([-0.12, 0.02], [-0.02, -0.8 * size], 0.02);
    post([0.02, 0.02], [-0.02, -0.8 * size], 0.02);
    post([-0.04, -0.5 * size], tip, 0.017);
    pen.line(rope, 0.009, [-0.02, -0.8 * size], tip);
    pen.ball(site.steel, tip[0], tip[1], 0.028);
    pen.line(rope, 0.011, tip, [0.2, -0.62 * size]);
    pen.line(rope, 0.011, [-0.02, -0.8 * size], [-0.2, -0.24], [-0.62, -0.2]);
    pen.line(rope, 0.009, [0.05, -0.5 * size], [0.2, -0.64 * size], [0.35, -0.5 * size]);
    pen.at(0.2, -0.24 * size, size * 0.9, (p) => {
      block(p, stone, set, [-0.2, -0.3, 0.18, 0], { depth: 0.08 });
      p.flat(rope, -0.1, -0.3, 0.02, 0.3);
      p.flat(rope, 0.06, -0.3, 0.02, 0.3);
    }, 0.03);
    const cushion = near(look, 350, 0.5);
    pen.at(0.2, -0.045, 1, (pillow) => {
      const trace = (c: Ctx) => {
        c.moveTo(-0.26, -0.055);
        c.quadraticCurveTo(0, -0.095, 0.26, -0.055);
        c.quadraticCurveTo(0.2, 0, 0.27, 0.05);
        c.quadraticCurveTo(0, 0.085, -0.27, 0.05);
        c.quadraticCurveTo(-0.2, 0, -0.26, -0.055);
      };
      for (const [x, y] of [[-0.265, -0.06], [0.265, -0.06], [-0.275, 0.055], [0.275, 0.055]]) pillow.ball(near(look, 45, 0.7), x, y, 0.022);
      pillow.form(cushion, trace);
      pillow.clip(trace, () => {
        for (let i = -7; i < 8; i++) for (const s of [-1, 1]) pillow.line(light(look, cushion, 0.4), 0.007, [i * 0.055, 0], [i * 0.055 + s * 0.08, 0.1], [i * 0.055 - s * 0.08, -0.1]);
      });
    });
    site.worker(-0.33, 0.015, 0, 'pull', true);
    site.worker(-0.5, 0.02, 1, 'pull', true);
    site.worker(0.54, 0.015, 2, 'guide');
  },
];

/** Not started yet: raw blocks with wedges in them */
const RAW: SceneOf = (site, set, size) => {
  const { pen, stone, steel } = site;
  pen.at(0, 0, size, (p) => {
    block(p, stone, set, [-0.52, -0.42, 0.06, 0]);
    block(p, stone, set + 1, [0.1, -0.36, 0.5, 0.01]);
    block(p, stone, set + 2, [-0.38, -0.82, 0.12, -0.42]);
    for (const x of [-0.42, -0.3, -0.18, -0.06]) p.poly(steel, [[x - 0.02, -0.47], [x + 0.02, -0.47], [x, -0.36]]);
  });
  site.worker(0.2 * size, -0.36 * size, 0, 'chisel', true, [tools(site).hammer, tools(site).chisel]);
  site.worker(-0.4 * size - 0.12, 0.02, 1, 'carry', false, [null, tools(site).bucket]);
};

function cypress(pen: Pen, color: string, line: string, x: number, y: number, h: number) {
  pen.line(line, h * 0.05, [x, y], [x, y - h * 0.14]);
  const trace = (c: Ctx) => {
    c.moveTo(x, y - h);
    c.bezierCurveTo(x + h * 0.1, y - h * 0.7, x + h * 0.17, y - h * 0.2, x, y - h * 0.08);
    c.bezierCurveTo(x - h * 0.17, y - h * 0.2, x - h * 0.1, y - h * 0.7, x, y - h);
  };
  pen.form(color, trace, 0.01, line);
  pen.clip(trace, () => {
    pen.flat(withAlpha(line, 0.22), x + h * 0.02, y - h, h * 0.2, h);
    for (let i = 0; i < 5; i++) pen.curve(withAlpha(line, 0.45), 0.006, [[x - h * 0.05 + (i % 2) * h * 0.07, y - h * (0.18 + i * 0.13)], [x - h * 0.02 + (i % 2) * h * 0.07, y - h * (0.27 + i * 0.13)]]);
  });
}

// scheme-mode: semantic
export const marbleQuarrySculptors: PatternGenerator = {
  name: 'marble-quarry-sculptors',
  displayName: 'Marble Quarry Sculptors',
  description: 'In a white marble quarry the figures already live in the veined blocks: a foot looks out, a horse jumps half free, a lion keeps its sculptor waiting, and a stone cat has a real friend.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const blockSize = getParam(options, paramDefs, 'blockSize');
    const veins = getParam(options, paramDefs, 'veins');
    const carving = getParam(options, paramDefs, 'carving');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.545, 140);
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const [slideX, slideY, firstScene, strideRoll, firstHue, firstVein] = rolls(rand, 6);
    const cellAt = forkPlaces(rand);
    const wallAt = forkPlaces(rand);
    const crewAt = forkPlaces(rand);
    const stride = pick([1, 2, 4, 5, 7, 8], strideRoll);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.16 * (0.4 + blockSize * 0.6), 1.13 * (0.2 + blockSize * 0.8)];
    const [offX, offY] = [(slideX - 0.5) * across, 0.42 + (slideY - 0.5) * 0.2];
    const reach = halfX + 0.2;
    const cool = look.single ? lerpColor(pale, ink, 0.5) : near(look, 215, 0.44);
    const line = lerpColor(ink, cool, look.single ? 0 : 0.22);
    const wood = toned(look, near(look, 30, 0.42), 0.42);
    const cloth = brights.map((color) => toned(look, color, 0.46));

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const top = ground + 0.17 - down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const hue = brights[wrap(row + Math.floor(firstHue * 7), brights.length)];
      const veinHue = brights[wrap(row + Math.floor(firstVein * 7), brights.length)];
      const sky = night ? toned(look, lerpColor(bg, hue, 0.45), 0.16) : toned(look, lerpColor(pale, hue, look.single ? 0.45 : 0.5), look.single ? 0.62 : 0.66);
      const haze = night ? toned(look, sky, 0.26) : lerpColor(sky, pale, 0.4);
      const tint = lerpColor(pale, look.single ? ink : lerpColor(cool, hue, 0.4), 0.1);
      const shadow = lerpColor(line, hue, look.single ? 0 : 0.3);
      const shade = (by: number) => lerpColor(tint, line, by);
      const stone: Marble = { high: lerpColor(tint, pale, 0.75), front: shade(0.09), side: shade(0.3), rough: shade(0.44), line, vein: lerpColor(veinHue, line, 0.25), second: lerpColor(cool, line, 0.1), amount: veins };
      const dim = (by: number) => lerpColor(tint, shadow, by);
      const far: Marble = { ...stone, high: dim(0.24), front: dim(night ? 0.5 : 0.4), side: dim(night ? 0.66 : 0.56), rough: dim(0.6), vein: lerpColor(line, tint, 0.24), second: lerpColor(line, tint, 0.12), amount: veins * 0.8 };
      const green = lerpColor(look.single ? toned(look, brights[0], 0.4) : near(look, 140, 0.36), line, 0.2);

      pen.flat(sky, -reach, top, reach * 2, down);
      // Long clouds of dust
      for (let i = Math.floor((-halfX - shift) / 0.8) - 1; i * 0.8 + shift < halfX + 1; i++) {
        const [a, b, c1] = rolls(wallAt(row, i, 1), 3);
        const [x, y] = [shift + (i + a * 0.6) * 0.8, top + 0.08 + b * 0.2];
        pen.flat(haze, x - 0.2, y, 0.42 + c1 * 0.2, 0.05, 0.025);
        pen.flat(haze, x - 0.06, y - 0.036, 0.26, 0.05, 0.025);
      }

      // The stepped wall of the quarry, with trees on its steps
      const step = 0.44 * blockSize;
      const from = Math.floor((-halfX - shift) / step) - 2;
      const to = Math.ceil((halfX - shift) / step) + 1;
      const levelOf = (i: number) => {
        const [a, b] = [wallAt(row, Math.floor(i / 2), 2)(), wallAt(row, i, 3)()];
        return 0.3 + Math.floor(a * 3) * 0.17 + (b < 0.4 ? 0.09 : 0);
      };
      for (let i = to; i >= from; i--) {
        const [t1, t2, t3] = rolls(wallAt(row, i, 4), 3);
        const [x, h] = [shift + i * step, levelOf(i) * (0.3 + blockSize * 0.7)];
        if (t1 < 0.5) cypress(pen, green, line, x + step * (0.3 + t2 * 0.5), ground - h - 0.02, 0.26 + t3 * 0.16);
      }
      for (let i = to; i >= from; i--) {
        const [x, h] = [shift + i * step, levelOf(i) * (0.3 + blockSize * 0.7)];
        pen.at(x, ground, 1, (p) => {
          block(p, far, i * 2 + row, [0, -h, step, 0.02], { depth: 0.07 });
          if (h > 0.45) p.line(withAlpha(line, 0.55), 0.007, [0, -h * 0.5], [step, -h * 0.5]);
        });
      }

      // The floor of the terrace, cut from the same stone
      pen.form(stone.high, (c) => c.rect(-reach, ground - 0.03, reach * 2, 0.11), pen.rim, line);
      pen.form(stone.side, (c) => c.rect(-reach, ground + 0.08, reach * 2, 0.09), pen.rim, line);
      for (let i = Math.floor((-halfX - shift) / 0.3) - 1; i * 0.3 + shift < halfX + 0.1; i++) {
        const [a, b] = rolls(wallAt(row, i, 5), 2);
        const x = shift + (i + a * 0.4) * 0.3;
        pen.line(line, 0.007, [x, ground + 0.08], [x, ground + 0.17]);
        pen.curve(withAlpha(stone.vein, 0.4 + veins * 0.4), 0.007 + veins * 0.006, [[x, ground + 0.1 + b * 0.05], [x + 0.1, ground + 0.13], [x + 0.19, ground + 0.105], [x + 0.3, ground + 0.14]]);
      }

      const first = Math.floor((-halfX - shift) / across) - 1;
      const last = Math.ceil((halfX - shift) / across) + 1;
      for (let col = first; col <= last; col++) {
        const [there, side, scale, chipTurn, set] = rolls(cellAt(row, col), 5);
        const serial = col + row * 3;
        const carved = there < carving;
        const scene = carved ? SCENES[wrap(serial * stride + Math.floor(firstScene * SCENES.length), SCENES.length)] : RAW;
        const size = FIGURE * blockSize * (0.95 + scale * 0.1);
        pen.at(shift + col * across, ground, 1, (spot) => {
          spot.disc(withAlpha(line, 0.2), 0, 0.012, 0.56 * size, 0.03);
          const site: Quarry = {
            pen: spot,
            look,
            stone,
            wood,
            steel: lerpColor(ink, pale, 0.42),
            rope: lerpColor(near(look, 42, 0.6), wood, 0.35),
            dust: withAlpha(stone.high, 0.85),
            worker: (x, y, k, job, mirror = false, held) => {
              const own = crewAt(row, col, k);
              const wear = wearOf(look, own, sky, cloth);
              // White with dust from the hair to the shoes
              wear.hair = lerpColor(wear.hair, pale, 0.3);
              wear.trim = lerpColor(wear.top, pale, 0.72);
              wear.cloth = pick([2, 2, 1, 3], own());
              if (wear.legs === 'skirt') wear.legs = 'trousers';
              const paper = own() < 0.6;
              spot.at(x, y, TALL, (p) => drawPerson(p, wear, WORK[job], {
                held,
                head: (h) => {
                  // The square cap that masons fold from a sheet of paper
                  if (!paper) return;
                  h.poly(stone.high, [[-0.98, -0.42], [-0.86, -1.32], [0.82, -1.38], [0.98, -0.5]]);
                  h.poly(stone.front, [[-1.04, -0.36], [-1, -0.76], [1, -0.84], [1.02, -0.44]]);
                  h.line(stone.line, 0.07, [-0.3, -0.8], [-0.24, -1.34]);
                },
              }), 0, mirror, 0.017);
            },
          };
          scene(site, Math.floor(set * 3), size);
          chips(spot, stone, 0.1, 1.1, 9, chipTurn);
        }, 0, side < 0.5);
      }
    }
    ctx.restore();
  },
};
