import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'leafSize', label: 'Leaf Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'brickwork', label: 'Brickwork', min: 0.15, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'residents', label: 'Residents', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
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

const blobOf = (points: readonly Dot[]) => (c: Ctx) => traceSmooth(c, points);

interface Paint {
  brick: string;
  mortar: string;
  stone: string;
  line: string;
  /** Three greens from the shade to the light, and the veins */
  greens: readonly [string, string, string];
  vein: string;
  stem: string;
  lamp: string;
  wood: string;
  colors: readonly string[];
}

// ── Bricks. A course is one unit high here, a stretcher two and a half long. ─────────

type Bond = (i: number, course: number) => readonly [x: number, width: number][];
const BONDS: readonly Bond[] = [
  // Running bond
  (i, course) => [[i * 5 + (course % 2 ? 1.25 : 0), 2.5], [i * 5 + 2.5 + (course % 2 ? 1.25 : 0), 2.5]],
  // Stretchers and headers in turn
  (i, course) => {
    const shift = course % 2 ? 1.875 : 0;
    return [[i * 3.75 + shift, 2.5], [i * 3.75 + 2.5 + shift, 1.25]];
  },
  // A course of headers on a course of stretchers
  (i, course) => (course % 2 ? [[i * 2.5 + 0.625, 1.25], [i * 2.5 + 1.875, 1.25]] : [[i * 2.5, 2.5]]),
];
const BOND_STEP = [5, 3.75, 2.5];

// ── Ivy ─────────

/** A leaf with five points. It hangs from (0, 0) and is about one unit long. */
function halfLeaf(c: Ctx, side: number, wide: number) {
  c.moveTo(0, -0.02);
  c.quadraticCurveTo(side * 0.2 * wide, -0.34, side * 0.56 * wide, -0.36);
  c.quadraticCurveTo(side * 0.5 * wide, -0.12, side * 0.5 * wide, 0.02);
  c.quadraticCurveTo(side * 0.78 * wide, 0.06, side * 0.86 * wide, 0.32);
  c.quadraticCurveTo(side * 0.56 * wide, 0.32, side * 0.36 * wide, 0.5);
  c.quadraticCurveTo(side * 0.26 * wide, 0.78, 0, 1.08);
  c.closePath();
}
function drawLeaf(pen: Pen, paint: Paint, x: number, y: number, size: number, turn: number, tone: number, wide: number, detail = true) {
  const { ctx } = pen;
  const color = paint.greens[tone];
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size, size);
  const px = pen.pixel * size;
  ctx.beginPath();
  halfLeaf(ctx, -1, wide);
  halfLeaf(ctx, 1, wide);
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(0.09, 1.6 / px);
  ctx.strokeStyle = paint.line;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.fillStyle = lerpColor(color, paint.line, 0.2);
  ctx.beginPath();
  halfLeaf(ctx, 1, wide);
  ctx.fill();
  if (detail && px > 14) {
    ctx.strokeStyle = paint.vein;
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.035, 0.7 / px);
    ctx.beginPath();
    for (const [vx, vy] of [[0, 0.9], [-0.68, 0.27], [0.68, 0.27], [-0.44, -0.25], [0.44, -0.25]]) {
      ctx.moveTo(0, 0);
      ctx.lineTo(vx * wide, vy);
    }
    ctx.stroke();
  }
  ctx.restore();
}

/** A shoot with leaves on both sides, for the parts of the ivy that have plans of their own */
function shoot(pen: Pen, paint: Paint, points: readonly Dot[], size: number, count: number, width = 0.018) {
  pen.curve(paint.line, width + 0.016, points);
  pen.curve(paint.stem, width, points);
  const spots = sampleLimb(points, [1], 8);
  for (let i = 0; i < count; i++) {
    const k = Math.min(spots.length - 2, Math.round(((i + 0.7) / count) * (spots.length - 1)));
    const [[x, y], [nx, ny]] = [spots[k], spots[k + 1]];
    const side = i % 2 ? 1 : -1;
    drawLeaf(pen, paint, x, y, size * (1 - (i / count) * 0.45), Math.atan2(ny - y, nx - x) - Math.PI / 2 + side * 1.1, 1 + (i % 2), 0.9);
  }
}

// ── Windows: one unit wide, the sill at y = 0 ─────────

interface WindowForm {
  trace: (c: Ctx) => void;
  /** Bars, drawn behind the people */
  bars: readonly (readonly [Dot, Dot])[];
  sill: boolean;
  shutters?: boolean;
  top: number;
}
const WINDOWS: readonly WindowForm[] = [
  { top: -1.12, sill: true, bars: [[[0, -1.2], [0, 0]], [[-0.5, -0.62], [0.5, -0.62]]], trace: (c) => c.roundRect(-0.5, -1.1, 1, 1.1, 0.02) },
  { top: -1.2, sill: true, bars: [[[0, -1.2], [0, 0]], [[-0.5, -0.7], [0.5, -0.7]]], trace: (c) => {
    c.moveTo(-0.5, 0);
    c.lineTo(-0.5, -0.7);
    c.arc(0, -0.7, 0.5, Math.PI, TAU);
    c.lineTo(0.5, 0);
    c.closePath();
  } },
  { top: -1.32, sill: true, bars: [[[0, -1.35], [0, 0]], [[-0.5, -0.66], [0.5, -0.66]]], trace: (c) => {
    c.moveTo(-0.48, 0);
    c.lineTo(-0.48, -0.66);
    c.quadraticCurveTo(-0.44, -1.1, 0, -1.34);
    c.quadraticCurveTo(0.44, -1.1, 0.48, -0.66);
    c.lineTo(0.48, 0);
    c.closePath();
  } },
  { top: -1.1, sill: false, bars: [[[0, -1.1], [0, 0]], [[-0.6, -0.54], [0.6, -0.54]]], trace: (c) => c.arc(0, -0.54, 0.56, 0, TAU) },
  { top: -1.1, sill: true, shutters: true, bars: [[[0, -1.1], [0, 0]], [[-0.5, -0.74], [0.5, -0.74]], [[-0.5, -0.37], [0.5, -0.37]]], trace: (c) => c.roundRect(-0.44, -1.06, 0.88, 1.06, 0.02) },
  { top: -1.18, sill: true, bars: [[[-0.18, -1.2], [-0.18, 0]], [[0.18, -1.2], [0.18, 0]]], trace: (c) => {
    c.moveTo(-0.55, 0);
    c.lineTo(-0.55, -0.76);
    c.arc(-0.365, -0.86, 0.19, Math.PI * 0.85, Math.PI * 1.75);
    c.arc(0, -0.98, 0.21, Math.PI * 1.12, Math.PI * 1.88);
    c.arc(0.365, -0.86, 0.19, Math.PI * 1.25, Math.PI * 0.15);
    c.lineTo(0.55, 0);
    c.closePath();
  } },
  { top: -1.12, sill: false, bars: [[[-0.6, -0.55], [0.6, -0.55]]], trace: (c) => {
    for (let i = 0; i < 8; i++) c.lineTo(...polar(0.6, (i + 0.5) * (Math.PI / 4), 0, -0.55));
    c.closePath();
  } },
  { top: -1.22, sill: false, bars: [[[0, -1.3], [0, 0.1]]], trace: (c) => c.ellipse(0, -0.58, 0.48, 0.64, 0, 0, TAU) },
  { top: -0.98, sill: true, bars: [[[-0.24, -1], [-0.24, 0]], [[0.24, -1], [0.24, 0]]], trace: (c) => {
    c.moveTo(-0.64, 0);
    c.lineTo(-0.64, -0.3);
    c.bezierCurveTo(-0.6, -1.2, 0.6, -1.2, 0.64, -0.3);
    c.lineTo(0.64, 0);
    c.closePath();
  } },
  { top: -1.25, sill: true, bars: [[[0, -1.3], [0, 0]], [[-0.5, -0.86], [0.5, -0.86]]], trace: (c) => {
    c.moveTo(-0.5, 0);
    c.lineTo(-0.5, -0.86);
    c.lineTo(-0.3, -0.86);
    c.arc(0, -0.92, 0.3, Math.PI, TAU);
    c.lineTo(0.5, -0.86);
    c.lineTo(0.5, 0);
    c.closePath();
  } },
];

// ── Residents. The pen stands on the sill, a window is one unit wide. ─────────

interface Home {
  pen: Pen;
  look: Look;
  paint: Paint;
  tone: (k: number) => string;
  person: (k: number, pose: Pose, change?: Partial<Wear>, extra?: Extras, x?: number, size?: number, mirror?: boolean) => void;
}
interface Resident {
  /** Behind the frame */
  inside: (home: Home) => void;
  /** Whatever comes out */
  outside?: (home: Home) => void;
}

const LEAN: Record<string, Pose> = {
  shave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.56], [0.12, -0.9]], feet: [[-0.08, 0], [0.08, 0]], face: 0, arms: [1, 1], nod: -0.1 },
  basket: { hip: [0, -0.46], neck: [0.02, -0.77], hands: [[0.08, -0.52], [0.22, -0.6]], feet: [[-0.08, 0], [0.08, 0]], face: 0, arms: [1, -1], mood: 'laugh', nod: 0.12 },
  read: { hip: [-0.02, -0.46], neck: [0, -0.77], hands: [[0.16, -0.58], [0.2, -0.62]], feet: [[-0.08, 0], [0.08, 0]], arms: [1, 1], nod: 0.14 },
  pour: { hip: [0, -0.46], neck: [0.02, -0.77], hands: [[0.12, -0.6], [0.26, -0.7]], feet: [[-0.08, 0], [0.08, 0]], arms: [1, 1], nod: 0.1 },
  blow: { hip: [0, -0.46], neck: [-0.02, -0.77], hands: [[0.14, -0.84], [0.22, -0.86]], feet: [[-0.08, 0], [0.08, 0]], arms: [1, 1], mood: 'puff', nod: -0.1 },
  spy: { hip: [0, -0.46], neck: [0, -0.77], hands: [[0.12, -0.86], [0.26, -0.92]], feet: [[-0.08, 0], [0.08, 0]], arms: [1, 1] },
  bake: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.19, -0.56], [0.19, -0.56]], feet: [[-0.08, 0], [0.08, 0]], face: 0, arms: [1, -1], mood: 'shut' },
  shears: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.9], [0.18, -0.6]], feet: [[-0.08, 0], [0.08, 0]], face: 0, arms: [1, -1], mood: 'open' },
};

function birdBody(pen: Pen, color: string, belly: string, line: string, beak: string) {
  pen.limb(color, [[-0.34, -0.1], [-0.56, 0.02]], [0.12, 0.07]);
  pen.form(color, blobOf([[-0.4, -0.12], [-0.24, -0.36], [0.0, -0.44], [0.08, -0.66], [0.26, -0.72], [0.4, -0.6], [0.4, -0.42], [0.34, -0.16], [0.12, 0.02], [-0.2, 0.02]]));
  pen.form(belly, blobOf([[0.12, -0.42], [0.36, -0.44], [0.3, -0.16], [0.08, -0.01], [0.0, -0.16]]), 0);
  pen.form(lerpColor(color, line, 0.25), blobOf([[-0.4, -0.12], [-0.16, -0.34], [0.08, -0.32], [0.04, -0.12], [-0.16, -0.02]]));
  pen.poly(beak, [[0.39, -0.62], [0.56, -0.54], [0.39, -0.5]]);
  pen.disc(line, 0.27, -0.58, 0.03);
}

function smallCat(pen: Pen, fur: string, light1: string, line: string, asleep = false) {
  pen.limb(fur, [[0.3, -0.06], [0.46, 0.04], [0.42, 0.28], [0.52, 0.36]], [0.06, 0.055, 0.05, 0.035]);
  pen.form(fur, blobOf([[-0.12, -0.44], [0.16, -0.4], [0.36, -0.16], [0.34, 0], [-0.3, 0], [-0.34, -0.2]]));
  for (const s of [-1, 1]) pen.poly(fur, [[-0.12 + s * 0.22, -0.5], [-0.12 + s * 0.2, -0.78], [-0.12 + s * 0.04, -0.62]]);
  pen.ball(fur, -0.12, -0.46, 0.25, 0.2);
  pen.disc(light1, -0.12, -0.39, 0.11, 0.075);
  for (const s of [-1, 1]) {
    if (asleep) pen.arc(line, 0.022, -0.12 + s * 0.1, -0.5, 0.045, 0.2, Math.PI - 0.2);
    else pen.disc(line, -0.12 + s * 0.1, -0.49, 0.03, 0.04);
    pen.form(light1, (c) => c.ellipse(-0.12 + s * 0.12, -0.02, 0.075, 0.05, 0, 0, TAU));
    pen.line(line, 0.01, [-0.12 + s * 0.14, -0.4], [-0.12 + s * 0.34, -0.42]);
  }
  pen.facet(line, [-0.15, -0.43], [-0.09, -0.43], [-0.12, -0.395]);
}

const RESIDENTS: readonly Resident[] = [
  { // Shaves in the green, with a mirror that the ivy holds for him
    inside: ({ pen, look, person, paint }) => {
      person(0, LEAN.shave, { skin: look.skins[0], hair: look.hairs[0], style: 0, hat: 'none', cloth: 1, top: look.pale, trim: paint.colors[0], legs: 'trousers', sleeve: 0.45 }, {
        head: (h) => {
          h.form(lerpColor(look.pale, '#ffffff', 0.5), (c) => {
            c.moveTo(-0.94, 0.06);
            c.bezierCurveTo(-1.1, 1.5, 1.1, 1.5, 0.94, 0.06);
            c.quadraticCurveTo(0.7, 0.34, 0.3, 0.26);
            c.quadraticCurveTo(0, 0.16, -0.3, 0.26);
            c.quadraticCurveTo(-0.7, 0.34, -0.94, 0.06);
          });
          h.arc(look.ink, 0.1, 0, 0.42, 0.22, 0.3, Math.PI - 0.3);
        },
        held: [null, (h) => {
          h.limb(paint.wood, [[0, 0.02], [-0.06, -0.06]], [0.012, 0.012]);
          h.box(look.pale, -0.1, -0.09, 0.07, 0.03, 0.006, 0.01);
        }],
      });
      pen.disc(withAlpha(look.pale, 0.9), 0.34, -0.2, 0.05);
    },
    outside: ({ pen, look, paint }) => {
      shoot(pen, paint, [[0.62, 0.12], [0.72, -0.2], [0.56, -0.42]], 0.17, 4, 0.03);
      pen.ball(paint.wood, 0.44, -0.6, 0.16, 0.19, 0.3);
      pen.ball(lerpColor(look.pale, paint.lamp, 0.2), 0.44, -0.6, 0.12, 0.15, 0.3, 0.01);
      pen.line(look.pale, 0.02, [0.38, -0.6], [0.45, -0.7]);
    },
  },
  { // The bird has the best flat
    inside: ({ pen, look, paint, tone }) => {
      pen.box(tone(1), -0.42, -0.62, 0.84, 0.64, [0.2, 0.2, 0, 0]);
      for (const s of [-1, 1]) pen.box(lerpColor(tone(1), paint.line, 0.2), s * 0.38 - 0.1, -0.3, 0.2, 0.32, 0.08);
      pen.line(paint.line, 0.012, [0, -1.2], [0, -0.98]);
      for (const x of [-0.2, 0, 0.2]) {
        pen.arc(paint.line, 0.014, x / 2, -0.98, Math.abs(x) / 2 + 0.02, 0, Math.PI);
        pen.ball(paint.lamp, x, -0.98, 0.04, 0.055);
      }
      pen.at(-0.02, -0.06, 0.86, (p) => birdBody(p, tone(0), look.pale, paint.line, near(look, 40, 0.7)));
    },
    outside: ({ pen, look, paint, tone }) => {
      // Tea on the sill
      pen.at(0.3, -0.02, 1, (cup) => {
        cup.box(look.pale, -0.07, -0.13, 0.14, 0.13, [0.01, 0.01, 0.05, 0.05]);
        cup.arc(paint.line, 0.022, 0.08, -0.07, 0.035, -1.5, 1.5);
        for (const x of [-0.03, 0.03]) cup.curve(withAlpha(look.pale, 0.9), 0.018, [[x, -0.18], [x + 0.02, -0.24], [x, -0.3]]);
      });
      pen.poly(tone(2), [[0.11, -0.36], [0.22, -0.43], [0.2, -0.36], [0.24, -0.29]]);
    },
  },
  { // Swings a basket on a tendril
    inside: ({ person }) => person(0, LEAN.basket, { child: true, style: 5, hat: 'none', cloth: 2 }),
    outside: ({ pen, look, paint, tone }) => {
      const rope: readonly Dot[] = [[0.3, -0.32], [0.4, 0.02], [0.32, 0.3], [0.5, 0.56]];
      pen.curve(paint.line, 0.04, rope);
      pen.curve(paint.stem, 0.022, rope);
      for (const [x, y, a, s] of [[0.39, 0.0, -1.3, 0.12], [0.34, 0.24, 1.2, 0.12]]) drawLeaf(pen, paint, x, y, s, a, 2, 0.9, false);
      pen.at(0.54, 0.6, 1, (b) => {
        b.arc(paint.wood, 0.03, 0, 0.05, 0.13, Math.PI, TAU);
        for (const [x, y, k] of [[-0.08, 0.02, 0], [0.02, -0.01, 1], [0.1, 0.03, 2]]) b.ball(tone(k), x, y, 0.06);
        b.poly(paint.wood, [[-0.17, 0.05], [0.17, 0.05], [0.12, 0.24], [-0.12, 0.24]]);
        for (const y of [0.1, 0.16]) b.line(lerpColor(paint.wood, look.pale, 0.4), 0.018, [-0.13, y], [0.13, y]);
      }, -0.35);
      pen.arc(withAlpha(look.pale, 0.9), 0.02, 0.36, 0.2, 0.56, 0.5, 0.85);
    },
  },
  { // A shoot reads over the shoulder
    inside: ({ pen, person, tone, look, paint }) => {
      person(0, LEAN.read, { hat: 'none', style: 2 }, {
        held: [null, (h) => {
          h.poly(tone(0), [[-0.1, 0.03], [0.05, -0.02], [0.05, -0.18], [-0.1, -0.13]]);
          h.poly(tone(0), [[0.05, -0.02], [0.13, 0.02], [0.13, -0.14], [0.05, -0.18]]);
          h.poly(look.pale, [[-0.09, 0.01], [0.045, -0.035], [0.045, -0.19], [-0.09, -0.145]], 0.008);
        }],
      }, -0.08);
      pen.box(paint.wood, 0.32, -1.0, 0.24, 0.05, 0);
      for (const [x, k] of [[0.34, 0], [0.4, 2], [0.46, 1]]) pen.box(tone(k), x, -1.2, 0.05, 0.2, 0);
    },
    outside: ({ pen, look, paint }) => {
      const path: readonly Dot[] = [[-0.66, 0.05], [-0.6, -0.4], [-0.52, -0.84], [-0.3, -0.98], [-0.14, -0.84]];
      shoot(pen, paint, path, 0.2, 7, 0.032);
      // It has put on its glasses
      drawLeaf(pen, paint, -0.18, -0.9, 0.24, -0.5, 2, 1);
      for (const [x, y] of [[-0.17, -0.8], [-0.04, -0.77]]) {
        pen.form(lerpColor(paint.lamp, look.pale, 0.5), (c) => c.arc(x, y, 0.05, 0, TAU), 0.022, paint.colors[0]);
        pen.disc(paint.line, x + 0.015, y + 0.012, 0.018);
      }
    },
  },
  { // Naps on the sill
    inside: ({ pen, tone, look, paint }) => {
      for (const s of [-1, 1]) pen.form(tone(0), (c) => {
        c.moveTo(s * 0.7, -1.4);
        c.lineTo(s * 0.02, -1.4);
        c.quadraticCurveTo(s * 0.12, -0.6, s * 0.44, -0.34);
        c.lineTo(s * 0.7, 0);
        c.closePath();
      });
      pen.disc(withAlpha(look.pale, 0.4), 0, -0.7, 0.1);
      pen.line(paint.line, 0.014, [0, -1.3], [0, -0.92]);
      pen.poly(tone(2), [[-0.16, -0.74], [-0.06, -0.92], [0.06, -0.92], [0.16, -0.74]]);
    },
    outside: ({ pen, look, paint }) => pen.at(0, 0, 1.05, (p) => smallCat(p, distinct(paint.lamp, [near(look, 24, 0.5), look.ink], 80), look.pale, look.ink, true)),
  },
  { // Practises so loudly that the leaves fly
    inside: ({ person }) => person(0, LEAN.blow, { hat: 'none' }, {}, -0.16),
    outside: ({ pen, look, paint }) => {
      const brass = near(look, 45, 0.7);
      pen.at(0.06, -0.72, 1, (p) => {
        p.limb(brass, [[-0.04, 0], [0.36, -0.04]], [0.018, 0.022]);
        p.stroke(lerpColor(brass, paint.line, 0.72), 0.052, (c) => c.roundRect(0.06, -0.02, 0.2, 0.13, 0.05));
        p.stroke(brass, 0.028, (c) => c.roundRect(0.06, -0.02, 0.2, 0.13, 0.05));
        p.form(brass, (c) => {
          c.moveTo(0.3, -0.08);
          c.quadraticCurveTo(0.46, -0.08, 0.54, -0.2);
          c.lineTo(0.56, 0.12);
          c.quadraticCurveTo(0.46, 0.01, 0.3, 0.0);
          c.closePath();
        });
        for (const x of [0.11, 0.16, 0.21]) p.box(brass, x - 0.014, -0.1, 0.028, 0.07, 0.008);
      });
      for (const [x, y, a, s, t] of [[0.78, -0.96, -2.2, 0.17, 2], [0.94, -0.76, -1.7, 0.2, 1], [0.8, -0.5, -1.0, 0.16, 2]]) drawLeaf(pen, paint, x, y, s, a, t, 0.9);
      for (const [y, a] of [[-0.9, -0.5], [-0.76, 0], [-0.62, 0.5]]) pen.line(look.pale, 0.022, [0.66, y], [0.66 + 0.08 * Math.cos(a), y + 0.08 * Math.sin(a)]);
    },
  },
  { // Feeds it, although everybody has asked her not to
    inside: ({ person, look }) => person(0, LEAN.pour, { hat: 'none', style: 2, hair: lerpColor(look.ink, look.pale, 0.78), legs: 'skirt', cloth: 2 }, {
      head: (h) => {
        for (const x of [0.26, 0.76]) h.form(withAlpha(look.pale, 0.6), (c) => c.arc(x, 0.02, 0.2, 0, TAU), 0.07, look.ink);
      },
    }, -0.12),
    outside: ({ pen, look, paint, tone }) => {
      pen.at(0.3, -0.42, 1, (can) => {
        can.arc(lerpColor(tone(1), paint.line, 0.3), 0.034, -0.04, -0.12, 0.1, Math.PI, TAU);
        can.poly(tone(1), [[-0.14, -0.12], [0.08, -0.12], [0.11, 0.1], [-0.17, 0.1]]);
        can.limb(tone(1), [[0.09, 0.04], [0.3, -0.1]], [0.03, 0.02]);
        can.poly(tone(1), [[0.26, -0.15], [0.33, -0.18], [0.37, -0.06], [0.3, -0.05]]);
        for (let i = 0; i < 6; i++) can.limb(lerpColor(near(look, 205, 0.7), look.pale, 0.3), [[0.35 + i * 0.026, -0.02 + i * 0.02], [0.39 + i * 0.03, 0.1 + ((i * 3) % 4) * 0.05]], [0.012, 0.016], 0.006);
      }, 0.2);
      // It says thank you
      shoot(pen, paint, [[0.84, 0.36], [0.86, 0.16], [0.76, 0.02]], 0.2, 4, 0.03);
    },
  },
  { // A pie cools down, and a hand comes out of the leaves
    inside: ({ person, look }) => person(0, LEAN.bake, { hat: 'baker', hatColor: look.pale, top: look.pale, cloth: 0 }, {}, -0.12),
    outside: ({ pen, look, paint }) => {
      const crust = lerpColor(near(look, 34, 0.62), look.pale, 0.1);
      pen.at(0.2, -0.02, 1, (p) => {
        p.form(crust, (c) => {
          c.moveTo(-0.24, -0.1);
          c.bezierCurveTo(-0.2, -0.26, 0.2, -0.26, 0.24, -0.1);
          c.closePath();
        });
        for (let i = 0; i < 7; i++) p.disc(lerpColor(crust, paint.line, 0.25), -0.21 + i * 0.07, -0.1, 0.04, 0.03);
        p.poly(paint.colors[0], [[-0.25, -0.08], [0.25, -0.08], [0.2, 0.01], [-0.2, 0.01]]);
        for (const x of [-0.08, 0.02, 0.12]) p.curve(withAlpha(look.pale, 0.95), 0.022, [[x, -0.28], [x + 0.03, -0.35], [x, -0.42], [x + 0.03, -0.5]]);
      });
      // The arm of somebody who has not eaten since Tuesday
      const sleeve = near(look, 215, 0.42);
      pen.limb(look.skins[1], [[0.72, -0.2], [0.54, -0.18]], [0.045, 0.04]);
      pen.limb(sleeve, [[0.98, 0.02], [0.86, -0.12], [0.7, -0.2]], [0.075, 0.07, 0.062]);
      for (const [a, l] of [[2.7, 0.1], [3.05, 0.12], [3.4, 0.12], [3.75, 0.1]]) pen.limb(look.skins[1], [[0.53, -0.18], polar(l, a, 0.53, -0.18)], [0.022, 0.016]);
      drawLeaf(pen, paint, 0.94, -0.14, 0.24, 0.5, 2, 1);
      drawLeaf(pen, paint, 0.96, 0.02, 0.22, -0.6, 1, 1);
    },
  },
  { // Sleeps by day
    inside: ({ pen, look, paint, tone }) => {
      const coat = distinct(paint.lamp, [near(look, 28, 0.4), look.ink], 80);
      pen.form(coat, blobOf([[0, -0.92], [0.3, -0.86], [0.4, -0.5], [0.34, 0.1], [-0.34, 0.1], [-0.4, -0.5], [-0.3, -0.86]]));
      for (const s of [-1, 1]) pen.poly(coat, [[s * 0.12, -0.9], [s * 0.36, -1.06], [s * 0.34, -0.74]]);
      pen.form(light(look, coat, 0.6), blobOf([[0, -0.44], [0.22, -0.4], [0.24, -0.1], [0, 0.1], [-0.24, -0.1], [-0.22, -0.4]]), 0);
      for (let j = 0; j < 3; j++) for (let i = -1; i < 2; i++) pen.arc(coat, 0.024, i * 0.13 + (j % 2) * 0.06, -0.36 + j * 0.12, 0.05, 0.1, Math.PI - 0.1);
      for (const s of [-1, 1]) {
        pen.ball(light(look, coat, 0.6), s * 0.155, -0.64, 0.15);
        pen.arc(look.ink, 0.032, s * 0.155, -0.66, 0.08, 0.15, Math.PI - 0.15);
      }
      pen.poly(near(look, 40, 0.7), [[-0.05, -0.58], [0.05, -0.58], [0, -0.46]]);
      // A cap for the night
      pen.form(tone(0), blobOf([[-0.32, -0.84], [0, -0.96], [0.3, -0.86], [0.26, -1.08], [0.5, -1.0], [0.56, -0.86], [0.42, -1.2], [0.1, -1.24], [-0.2, -1.1]]));
      pen.ball(look.pale, 0.56, -0.84, 0.05);
    },
  },
  { // Looks for the end of the green
    inside: ({ person }) => person(0, LEAN.spy, { hat: 'cap', child: true }, {}, -0.16),
    outside: ({ pen, look, paint, tone }) => {
      const at: Dot = [0.12, -0.78];
      pen.at(at[0], at[1], 1, (t) => {
        for (const [x, w, r, k] of [[0.0, 0.18, 0.036, 0], [0.17, 0.18, 0.048, 1], [0.34, 0.18, 0.062, 0]] as const) t.poly(k ? look.pale : tone(1), [[x, -r], [x + w, -r - 0.008], [x + w, r + 0.008], [x, r]]);
        t.ball(lerpColor(near(look, 205, 0.7), look.pale, 0.4), 0.52, 0, 0.022, 0.066);
      }, -0.1);
      // At the other end sits a snail
      pen.at(0.7, -0.9, 0.62, (s) => {
        s.limb(near(look, 40, 0.7), [[-0.16, 0.1], [0.1, 0.1], [0.18, -0.02]], [0.03, 0.05, 0.04]);
        s.ball(tone(2), -0.02, -0.02, 0.12);
        s.arc(paint.line, 0.026, -0.02, -0.02, 0.06, 0, 5);
        for (const x of [0.17, 0.23]) s.line(paint.line, 0.018, [0.18, -0.05], [x, -0.14]);
      });
    },
  },
  { // Has the bath ready
    inside: ({ pen, look, paint, tone }) => {
      const coat = distinct(paint.lamp, [near(look, 22, 0.36), look.ink], 80);
      const snout = light(look, coat, 0.6);
      for (const s of [-1, 1]) {
        pen.ball(coat, s * 0.24, -0.92, 0.1);
        pen.disc(snout, s * 0.24, -0.92, 0.05);
      }
      pen.form(coat, blobOf([[0, -1.0], [0.28, -0.88], [0.32, -0.62], [0.42, -0.3], [0.4, 0], [-0.4, 0], [-0.42, -0.3], [-0.32, -0.62], [-0.28, -0.88]]));
      pen.ball(snout, 0, -0.6, 0.16, 0.12);
      pen.disc(look.ink, 0, -0.66, 0.05, 0.035);
      pen.arc(look.ink, 0.02, 0, -0.6, 0.06, 0.2, Math.PI - 0.2);
      for (const s of [-1, 1]) pen.disc(look.ink, s * 0.12, -0.78, 0.028);
      // A cap against the water
      pen.form(tone(1), (c) => {
        c.moveTo(-0.3, -0.86);
        c.bezierCurveTo(-0.26, -1.2, 0.26, -1.2, 0.3, -0.86);
        c.quadraticCurveTo(0, -0.96, -0.3, -0.86);
      });
      for (const [x, y] of [[-0.12, -0.98], [0.08, -1.04], [0.16, -0.92], [-0.02, -0.93]]) pen.disc(look.pale, x, y, 0.024);
    },
    outside: ({ pen, look, paint, tone }) => {
      pen.form(look.pale, (c) => c.roundRect(-0.52, -0.3, 1.04, 0.3, [0.04, 0.04, 0.2, 0.2]));
      pen.box(lerpColor(look.pale, paint.line, 0.12), -0.56, -0.33, 1.12, 0.06, 0.03);
      for (const [x, y, r] of [[-0.36, -0.36, 0.08], [-0.24, -0.41, 0.07], [-0.12, -0.36, 0.06], [0.3, -0.37, 0.08], [0.42, -0.35, 0.06], [-0.44, -0.55, 0.04], [0.42, -0.62, 0.05]]) pen.ball(lerpColor(look.pale, near(look, 205, 0.7), 0.2), x, y, r, r, 0, 0.012);
      pen.at(0.14, -0.33, 0.3, (duck) => birdBody(duck, near(look, 48, 0.8), near(look, 48, 0.8), paint.line, tone(0)));
    },
  },
  { // Two storeys share one line of washing
    inside: ({ person }) => person(0, LEAN.basket, { hat: 'scarf' }),
    outside: ({ pen, look, paint, tone }) => {
      pen.curve(paint.line, 0.014, [[-0.72, -0.18], [0, 0.0], [0.72, -0.18]]);
      for (const [x, y, k, kind] of [[-0.48, -0.09, 0, 0], [-0.18, -0.02, 1, 1], [0.14, -0.01, 2, 0], [0.46, -0.08, 0, 1]]) pen.at(x, y, 1, (cloth) => {
        if (kind) cloth.poly(tone(k), [[-0.12, 0], [0.12, 0], [0.16, 0.1], [0.1, 0.13], [0.09, 0.32], [-0.09, 0.32], [-0.1, 0.13], [-0.16, 0.1]]);
        else for (const dx of [-0.06, 0.06]) cloth.limb(tone(k), [[dx, 0.02], [dx, 0.2], [dx + 0.07, 0.24]], [0.035, 0.035, 0.03]);
        for (const dx of [-0.07, 0.07]) cloth.box(look.pale, dx - 0.012, -0.04, 0.024, 0.07, 0.005, 0.008);
      }, x * 0.1);
    },
  },
];

/** Nobody at home: a plant, or closed curtains */
const EMPTY: readonly Resident[] = [
  { inside: ({ pen, tone, look }) => {
    for (const s of [-1, 1]) for (const k of [0, 1, 2]) pen.form(k % 2 ? tone(0) : lerpColor(tone(0), look.pale, 0.2), (c) => {
      c.moveTo(s * (0.66 - k * 0.2), -1.4);
      c.lineTo(s * (0.46 - k * 0.2), -1.4);
      c.quadraticCurveTo(s * (0.46 - k * 0.2), -0.5, s * (0.44 - k * 0.19), 0.05);
      c.lineTo(s * (0.66 - k * 0.2), 0.05);
      c.closePath();
    });
  } },
  { inside: ({ pen, look, paint, tone }) => {
    pen.poly(tone(1), [[-0.16, -0.24], [0.16, -0.24], [0.11, 0.02], [-0.11, 0.02]]);
    for (let i = 0; i < 7; i++) pen.limb(paint.greens[1 + (i % 2)], [[0, -0.24], polar(0.3, -2.7 + i * 0.38, 0, -0.26), polar(0.5, -2.9 + i * 0.44, 0, -0.26)], [0.03, 0.05, 0.008]);
    pen.ball(near(look, 340, 0.6), 0, -0.74, 0.08);
  } },
];

// scheme-mode: semantic
export const ivyWallWindows: PatternGenerator = {
  name: 'ivy-wall-windows',
  displayName: 'Ivy Wall Windows',
  description: 'A brick house has let the ivy in, and the large leaves leave free only the windows: a man shaves in the green, a bird has the best flat, a gardener is lost, and one shoot reads over a shoulder.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const leafSize = getParam(options, paramDefs, 'leafSize');
    const brickwork = getParam(options, paramDefs, 'brickwork');
    const residents = getParam(options, paramDefs, 'residents');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.53, 115);
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const [slideX, slideY, firstHome, homeStride, firstForm, formStride, firstBond, hueRoll] = rolls(rand, 8);
    const homeAt = forkPlaces(rand);
    const wallAt = forkPlaces(rand);
    const ivyAt = forkPlaces(rand);
    const crewAt = forkPlaces(rand);
    const stride = pick([1, 5, 7, 11], homeStride);
    const stride2 = pick([1, 3, 7, 9], formStride);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const line = lerpColor(ink, brights[0], 0.05);
    const single = look.single;
    const brick = single ? toned(look, brights[0], night ? 0.34 : 0.7) : lerpColor(near(look, 12, night ? 0.36 : 0.5), near(look, pick([12, 24, 36, 350], hueRoll), night ? 0.36 : 0.52), 0.4);
    const greenHue = single ? toned(look, brights[0], 0.4) : distinct(brick, [near(look, 140, night ? 0.5 : 0.4), near(look, 170, 0.45), near(look, 90, 0.45), ...brights, ink], 85);
    const greens = [night ? 0.34 : 0.24, night ? 0.5 : 0.38, night ? 0.64 : 0.54].map((level) => toned(look, greenHue, single && night ? level + 0.16 : level)) as unknown as Paint['greens'];
    const paint: Paint = {
      brick,
      mortar: lerpColor(brick, night ? ink : pale, night ? 0.5 : 0.5),
      stone: lerpColor(pale, brick, night ? 0.3 : 0.12),
      line,
      greens,
      vein: lerpColor(greens[2], pale, 0.45),
      stem: toned(look, single ? brights[0] : near(look, 30, 0.45), night ? 0.5 : 0.42),
      lamp: single ? lerpColor(pale, brights[0], 0.1) : lerpColor(near(look, 46, 0.84), pale, 0.35),
      wood: toned(look, near(look, 30, 0.42), 0.42),
      colors: brights.map((color) => toned(look, color, 0.48)),
    };

    const [across, down] = [1.0, 0.98];
    const size = 0.47;
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down * 0.7 + 0.25];
    const [topRow, lowRow] = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 2];
    const shiftOf = (row: number) => offX + (wrap(row, 2) * across) / 2;
    const colsOf = (row: number): Dot => [Math.floor((-halfX - shiftOf(row)) / across) - 1, Math.ceil((halfX - shiftOf(row)) / across) + 1];
    /** The sill of a window */
    const sillOf = (row: number, col: number): Dot => [shiftOf(row) + col * across + (homeAt(row, col, 5)() - 0.5) * 0.1, offY + row * down + (homeAt(row, col, 6)() - 0.5) * 0.08];
    const formOf = (row: number, col: number) => WINDOWS[wrap((col + row * 3) * stride2 + Math.floor(firstForm * WINDOWS.length), WINDOWS.length)];

    // Bricks, storey by storey
    const course = 0.052;
    for (let row = topRow; row <= lowRow; row++) {
      const bond = wrap(row + Math.floor(firstBond * 3), 3);
      const base = offY + row * down + 0.2;
      const storey = lerpColor(paint.brick, brights[wrap(row, brights.length)], single ? 0 : 0.12);
      pen.flat(paint.mortar, -halfX - 0.1, base - down, halfX * 2 + 0.2, down + 0.01);
      const courses = Math.round(down / course);
      const step = BOND_STEP[bond] * course;
      const tone = (roll: number) => lerpColor(storey, roll < 0.5 ? ink : pale, (roll < 0.5 ? 0.5 - roll : roll - 0.5) * (0.24 + brickwork * 0.7));
      const shades = Array.from({ length: 9 }, (_, i) => tone((i + 0.5) / 9));
      for (let k = 0; k < courses; k++) {
        const y = base - (k + 1) * course;
        if (y > halfY || y < -halfY - course) continue;
        for (let i = Math.floor((-halfX - offX) / step) - 1; i * step + offX < halfX; i++) {
          const own = wallAt(row, k, i);
          for (const [bx, w] of BONDS[bond](i, k)) {
            const roll = own();
            ctx.fillStyle = shades[Math.floor(mix(0.5, roll, 0.55 + brickwork * 0.45) * 9)];
            ctx.fillRect(offX + bx * course + 0.004, y + 0.004, w * course - 0.008, course - 0.008);
          }
        }
      }
      // A course of stone between the storeys
      pen.box(paint.stone, -halfX - 0.1, base - 0.03, halfX * 2 + 0.2, 0.045, 0, 0.008);
      for (let i = Math.floor((-halfX - offX) / 0.3) - 1; i * 0.3 + offX < halfX; i++) pen.line(withAlpha(line, 0.5), 0.006, [offX + i * 0.3, base - 0.03], [offX + i * 0.3, base + 0.015]);
    }

    // Windows and who lives there
    const outside: (() => void)[] = [];
    for (let row = topRow; row <= lowRow; row++) {
      const [from, to] = colsOf(row);
      for (let col = from; col <= to; col++) {
        const [there, mirror, tint, curtain] = rolls(homeAt(row, col), 4);
        const [x, y] = sillOf(row, col);
        if (y - size * 1.5 > halfY || y + 0.3 < -halfY) continue;
        const form = formOf(row, col);
        const serial = col + row * 5;
        const home = there < residents ? RESIDENTS[wrap(serial * stride + Math.floor(firstHome * RESIDENTS.length), RESIDENTS.length)] : pick(EMPTY, curtain);
        const colors = paint.colors;
        const homeOf = (p: Pen): Home => ({
          pen: p,
          look,
          paint,
          tone: (k) => colors[wrap(Math.floor(tint * 7) + k, colors.length)],
          person: (k, pose, change = {}, extra = {}, px = 0, grow = 1.42, turned = false) => {
            const wear = wearOf(look, crewAt(row, col, k), paint.lamp, colors);
            p.at(px, grow * 0.42, grow, (body) => drawPerson(body, { ...wear, build: Math.max(1, wear.build), ...change }, pose, extra), 0, turned, 0.012);
          },
        });
        pen.at(x, y, size, (p) => {
          // Bricks on end around the opening
          ctx.lineJoin = 'round';
          p.stroke(paint.mortar, 0.3, form.trace);
          ctx.save();
          ctx.setLineDash([0.1, 0.018]);
          ctx.lineCap = 'butt';
          ctx.beginPath();
          form.trace(ctx);
          ctx.lineWidth = 0.26;
          ctx.strokeStyle = lerpColor(paint.brick, night ? pale : ink, 0.2);
          ctx.stroke();
          ctx.restore();
          if (form.shutters) for (const s of [-1, 1]) {
            const board = colors[wrap(Math.floor(tint * 7) + 1, colors.length)];
            p.box(board, s * 0.72 - 0.2, -1.1, 0.4, 1.12, 0.02);
            for (let i = 0; i < 9; i++) p.line(lerpColor(board, line, 0.4), 0.018, [s * 0.72 - 0.14, -1.0 + i * 0.115], [s * 0.72 + 0.14, -1.0 + i * 0.115]);
          }
          p.stroke(line, 0.15, form.trace);
          p.stroke(paint.stone, 0.11, form.trace);
          p.clip(form.trace, () => {
            const wall = lerpColor(paint.lamp, colors[wrap(Math.floor(tint * 7) + 2, colors.length)], 0.12);
            p.flat(wall, -0.8, -1.5, 1.6, 1.8);
            for (let i = -6; i < 7; i++) p.flat(lerpColor(wall, pale, 0.4), i * 0.12, -1.5, 0.05, 1.8);
            for (const [a, b] of form.bars) p.line(paint.stone, 0.045, a, b);
            home.inside(homeOf(p));
            p.stroke(withAlpha(line, 0.22), 0.08, form.trace);
          });
          p.stroke(line, 0.018, form.trace);
          if (form.sill) {
            p.box(paint.stone, -0.7, -0.01, 1.4, 0.1, 0.02);
            p.flat(withAlpha(line, 0.2), -0.68, 0.055, 1.36, 0.03);
          }
        }, 0, mirror < 0.5, 0.026);
        if (home.outside) outside.push(() => pen.at(x, y, size, (p) => home.outside?.(homeOf(p)), 0, mirror < 0.5, 0.026));
      }
    }

    /** Nothing grows in front of a window */
    const isFree = (row: number, x: number, y: number, margin: number) => {
      for (const r of [row - 1, row, row + 1]) {
        const near1 = Math.round((x - shiftOf(r)) / across);
        const [wx, wy] = sillOf(r, near1);
        const { top, shutters } = formOf(r, near1);
        const [dx, dy] = [(x - wx) / (size * (shutters ? 0.62 : 0.52) + margin), (y - (wy + (top * size) / 2)) / ((-top * size) / 2 + margin * 1.1)];
        if (Math.abs(dx) ** 3 + Math.abs(dy) ** 3 < 1) return false;
      }
      return true;
    };

    // Stems come up from below and take the gaps between the windows
    interface Leaf { x: number; y: number; size: number; turn: number; tone: number; wide: number }
    const leaves: Leaf[] = [];
    const stems: (() => void)[] = [];
    const gapAt = (row: number, i: number): Dot => [shiftOf(row) + (i + 0.5) * across + (ivyAt(row, i, 1)() - 0.5) * 0.12, offY + row * down - 0.28];
    const wide = 0.182 * leafSize;
    for (let row = lowRow; row >= topRow; row--) {
      const [from, to] = colsOf(row);
      const dir = ivyAt(row, 0, 2)() < 0.5 ? 0 : 1;
      for (let i = from - 1; i <= to; i++) {
        const [x0, y0] = gapAt(row, i);
        // The gap above, half a window to the left or right
        const above = wrap(row, 2) === 0 ? i - 1 + dir : i + dir;
        const [x1, y1] = gapAt(row - 1, above);
        const [sway, swayB, ...own] = rolls(ivyAt(row, i, 3), 40);
        const middle: Dot = [mix(x0, x1, 0.5), mix(y0, y1, 0.52)];
        const main: readonly Dot[] = [[x0, y0 + 0.02], [x0 + (sway - 0.5) * 0.12, y0 - down * 0.24], middle, [x1 + (swayB - 0.5) * 0.12, y1 + down * 0.24], [x1, y1]];
        const side = x1 > x0 ? -1 : 1;
        // A side shoot that goes round the next window
        const arm: readonly Dot[] = [[x0, y0 + 0.1], [x0 + side * 0.13, y0 - 0.08], [x0 + side * 0.16, y0 - 0.34], [x0 + side * 0.4, y0 - 0.5]];
        const twin = main.map(([x, y], k): Dot => [x + (k % 2 ? 0.035 : -0.03), y]);
        stems.push(() => {
          for (const [points, w] of [[arm, 0.01], [twin, 0.011], [main, 0.018]] as const) pen.limb(paint.stem, points, points.map(() => w));
          for (const [x, y] of main.slice(0, 4)) pen.line(withAlpha(line, 0.6), 0.006, [x - 0.012, y - 0.03], [x + 0.006, y - 0.07]);
        });
        [main, arm].forEach((points, which) => {
          const spots = sampleLimb(points, [1], 6);
          for (let k = 1; k < spots.length - 1; k += which ? 2 : 1) {
            const [r1, r2, r3] = [own[(k + which * 11) % own.length], own[(k * 3 + 5 + which * 7) % own.length], own[(k * 7 + 2) % own.length]];
            if (r2 < 0.1 + brickwork * 0.42) continue;
            const [[px, py], [nx, ny]] = [spots[k], spots[k + 1]];
            const flank = k % 2 ? 1 : -1;
            const heading = Math.atan2(ny - py, nx - px);
            const [lx, ly] = polar(0.045 + r1 * 0.06, heading + flank * 1.3, px, py);
            leaves.push({ x: lx, y: ly, size: wide * (0.6 + r2 * 0.55), turn: flank * (0.5 + r1 * 0.7) + (r3 - 0.5) * 0.4, tone: r3 < 0.45 ? 1 : 2, wide: 0.86 + r1 * 0.24 });
          }
        });
      }
      // Leaves between, the fewer the more brickwork is wanted
      const grid = 0.128;
      const [y0, y1] = [offY + (row - 1) * down, offY + row * down];
      for (let j = Math.floor(y0 / grid); j * grid < y1; j++) for (let i = Math.floor((-halfX - offX) / grid) - 1; i * grid + offX < halfX + grid; i++) {
        const [r1, r2, r3, r4, r5] = rolls(ivyAt(j, i, 9), 5);
        // Clumps with bare wall between them
        const clump = 0.5 + 0.5 * Math.sin(i * 0.62 + Math.sin(j * 0.5) * 1.6) * Math.cos(j * 0.47 + i * 0.11);
        if (r1 * 0.5 + clump * 0.5 < 0.2 + brickwork * 0.58) continue;
        leaves.push({ x: offX + (i + r2) * grid, y: (j + r3) * grid, size: wide * (0.62 + r4 * 0.5), turn: (r5 - 0.5) * 1.9, tone: r4 < 0.62 ? 0 : 1, wide: 0.86 + r2 * 0.24 });
      }
    }
    // The dark ones lie below the stems, and the higher ones hang over the lower ones
    leaves.sort((a, b) => b.y - a.y);
    const drawLeaves = (dark: boolean) => {
      for (const { x, y, size: s, turn, tone, wide: broad } of leaves) {
        if ((tone === 0) !== dark || Math.abs(x) > halfX + s || y > halfY + s || y < -halfY - s * 1.2) continue;
        const [tipX, tipY] = [x - Math.sin(turn) * s * 0.45, y + Math.cos(turn) * s * 0.45];
        if (isFree(Math.round((tipY + 0.28 - offY) / down), tipX, tipY, s * 0.36)) drawLeaf(pen, paint, x, y, s, turn, tone, broad);
      }
    };
    drawLeaves(true);
    for (const draw of stems) draw();
    drawLeaves(false);

    // Birds, butterflies and the gardener who is still in there
    for (let row = topRow; row <= lowRow; row++) {
      const [from, to] = colsOf(row);
      for (let i = from - 1; i <= to; i++) {
        const [what, mirror, tint, dy] = rolls(ivyAt(row, i, 12), 4);
        const [gx, gy] = gapAt(row, i);
        const color = paint.colors[Math.floor(tint * paint.colors.length)];
        if (what < 0.11) pen.at(gx, gy + 0.05 + dy * 0.1, 0.37, (p) => {
          const straw = near(look, 46, 0.78);
          const wear = wearOf(look, crewAt(row, i, 9), greens[1], paint.colors);
          p.clip((c) => c.rect(-1, -1.4, 2, 1.42), () => p.at(0, 0.36, 1.12, (body) => drawPerson(body, { ...wear, hat: 'straw', hatColor: straw, top: near(look, 215, 0.42), cloth: 1, trim: pale }, LEAN.shears, {
            held: [(h) => {
              // Shears against so many leaves
              for (const s of [-1, 1]) {
                h.limb(paint.colors[0], [[0, 0.0], [s * 0.05, 0.09]], [0.014, 0.016]);
                h.poly(lerpColor(pale, ink, 0.25), [[-s * 0.01, 0.01], [s * 0.07, -0.2], [s * 0.03, -0.02]], 0.008);
              }
            }, null],
          }), 0, false, 0.018));
          for (const [x, y, a, t] of [[-0.3, -0.1, 0.4, 1], [0.0, -0.16, -0.1, 2], [0.28, -0.12, -0.5, 1], [-0.16, 0.04, 0.2, 2], [0.18, 0.04, -0.3, 0]]) drawLeaf(p, paint, x, y, 0.36 * leafSize, a, t, 1);
        }, 0, mirror < 0.5, 0.03);
        else if (what < 0.55) pen.at(gx, gy + (dy - 0.5) * 0.3, 0.2, (p) => {
          birdBody(p, distinct(greens[1], [color, pale], 90), lerpColor(pale, color, 0.2), line, distinct(color, [near(look, 40, 0.72), pale], 60));
          for (const x of [-0.04, 0.1]) p.line(line, 0.035, [x, 0], [x + 0.02, 0.12]);
        }, 0, mirror < 0.5, 0.045);
        else if (what < 0.75) pen.at(gx + 0.04, gy - 0.1 + dy * 0.2, 0.09, (p) => {
          for (const s of [-1, 1]) {
            p.form(color, blobOf([[0, 0], [s * 0.5, -0.8], [s * 1.0, -0.6], [s * 0.7, 0.05], [s * 0.76, 0.6], [s * 0.3, 0.6]]));
            p.disc(pale, s * 0.6, -0.4, 0.16);
          }
          p.limb(line, [[0, -0.5], [0, 0.6]], [0.09, 0.05], 0);
        }, (mirror - 0.5) * 1.2, false, 0.1);
      }
    }
    for (const draw of outside) draw();
    ctx.restore();
  },
};
