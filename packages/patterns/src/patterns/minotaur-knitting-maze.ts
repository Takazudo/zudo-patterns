import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'mazeSize', label: 'Maze Size', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'thread', label: 'Thread', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Labyrinths of walls around a room, seen from above at a slant ─────────

/** How flat the ground looks, and how high walls stand */
const SLANT = 0.74;
const WALL = 0.062;
const THICK = 0.021;
/** The walls, from the room in the middle outwards */
const RINGS = [0.45, 0.66, 0.87, 1.08] as const;
const DEGREE = TAU / 360;
const STEP = 7.5;

interface Yard {
  look: Look;
  line: string;
  colors: readonly string[];
  a: string;
  b: string;
  c: string;
  gold: string;
  wool: string;
  stone: string;
  clay: string;
  leaf: string;
  wood: string;
  hide: string;
  wear: (k: number) => Wear;
}
type Drawing = (pen: Pen, yard: Yard) => void;

/** A place on the ground: round, or the same way around a square */
const spotOf = (square: boolean, r: number, degrees: number): Dot => {
  const [c, s] = [Math.cos(degrees * DEGREE), Math.sin(degrees * DEGREE)];
  const reach = square ? (r * 0.9) / Math.max(Math.abs(c), Math.abs(s)) : r;
  return [c * reach, s * reach * SLANT];
};

// ── The host ─────────

/** One unit tall, sits on y = 0 and knits */
function drawHost(pen: Pen, yard: Yard) {
  const { look, line, a, b, c, gold, wool, wood, hide } = yard;
  const shade = deep(look, hide, 0.24);
  const muzzle = light(look, hide, 0.5);
  pen.disc(withAlpha(look.ink, 0.22), 0, 0, 0.5, 0.12);
  // An armchair with ears
  pen.box(deep(look, c, 0.24), -0.4, -0.78, 0.8, 0.74, [0.2, 0.2, 0.06, 0.06]);
  pen.box(c, -0.33, -0.7, 0.66, 0.6, 0.14, 0);
  for (const s of [-1, 1]) pen.box(wood, s * 0.33 - 0.035, -0.07, 0.07, 0.09, 0.02);
  // Legs, with slippers
  for (const s of [-1, 1]) {
    pen.limb(b, [[s * 0.12, -0.26], [s * 0.21, -0.2], [s * 0.2, -0.02]], [0.1, 0.095, 0.07]);
    pen.blob(a, [[s * 0.1, -0.02], [s * 0.2, -0.07], [s * 0.33, 0.02], [s * 0.28, 0.07], [s * 0.12, 0.06]]);
  }
  // The jumper
  const body: readonly Dot[] = [[-0.12, -0.72], [-0.3, -0.62], [-0.31, -0.36], [-0.24, -0.2], [0, -0.16], [0.24, -0.2], [0.31, -0.36], [0.3, -0.62], [0.12, -0.72]];
  pen.blob(a, body);
  pen.clip((ctx) => traceSmooth(ctx, body), () => {
    for (const y of [-0.58, -0.36]) for (let i = -3; i < 4; i++) pen.facet(look.pale, [i * 0.1 - 0.05, y], [i * 0.1, y - 0.06], [i * 0.1 + 0.05, y], [i * 0.1, y + 0.06]);
    pen.line(gold, 0.025, [-0.4, -0.47], [0.4, -0.47]);
  });
  for (const s of [-1, 1]) pen.box(c, s * 0.38 - 0.07, -0.42, 0.14, 0.36, 0.06);
  // What he is knitting grows and grows
  const scarf: readonly Dot[] = [[0, -0.4], [0.02, -0.22], [-0.05, -0.04], [0.06, 0.08], [0.3, 0.12], [0.52, 0.08]];
  pen.limb(wool, scarf, [0.1, 0.1, 0.095, 0.085, 0.08, 0.08]);
  const spots = sampleLimb(scarf, [0.1, 0.1, 0.095, 0.085, 0.08, 0.08], 4);
  spots.forEach(([x, y, w], i) => {
    if (i % 3 !== 1 || i === spots.length - 1) return;
    const [nx, ny] = [spots[i + 1][0] - x, spots[i + 1][1] - y];
    const l = Math.hypot(nx, ny);
    pen.line(gold, 0.035, [x - (ny / l) * w * 0.86, y + (nx / l) * w * 0.86], [x + (ny / l) * w * 0.86, y - (nx / l) * w * 0.86]);
  });
  for (const s of [-1, 1]) pen.line(line, 0.05, [s * -0.02, -0.36], [s * 0.2, -0.55]);
  for (const s of [-1, 1]) {
    pen.line(light(look, wood, 0.6), 0.03, [s * -0.02, -0.36], [s * 0.2, -0.55]);
    pen.disc(gold, s * 0.2, -0.55, 0.026);
    pen.limb(a, [[s * 0.25, -0.6], [s * 0.35, -0.42], [s * 0.14, -0.41]], [0.095, 0.085, 0.068]);
    pen.ball(hide, s * 0.1, -0.42, 0.065, 0.06);
  }
  // A large, friendly head
  for (const s of [-1, 1]) {
    pen.limb(light(look, gold, 0.6), [[s * 0.13, -0.98], [s * 0.3, -1.02], [s * 0.34, -1.2]], [0.06, 0.045, 0.012]);
    pen.blob(shade, [[s * 0.17, -0.92], [s * 0.36, -0.95], [s * 0.4, -0.86], [s * 0.2, -0.82]]);
  }
  pen.blob(hide, [[-0.2, -0.95], [0, -1.05], [0.2, -0.95], [0.19, -0.76], [0.13, -0.64], [-0.13, -0.64], [-0.19, -0.76]]);
  pen.ball(muzzle, 0, -0.7, 0.175, 0.115);
  for (const s of [-1, 1]) {
    pen.disc(line, s * 0.07, -0.73, 0.022, 0.03);
    pen.arc(line, 0.022, s * 0.09, -0.875, 0.035, 0.2, Math.PI - 0.2);
    pen.arc(gold, 0.018, s * 0.09, -0.87, 0.066, 0, TAU);
  }
  pen.arc(line, 0.02, 0, -0.71, 0.075, 0.5, Math.PI - 0.5);
  for (const [x, y] of [[-0.1, -1.0], [0, -1.05], [0.1, -1.0], [0, -0.97]]) pen.ball(shade, x, y, 0.065);
}

// ── The guests, one unit tall ─────────

const STAND: Pose = { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.17, -0.46], [0.17, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 };
const GUESTS: readonly Drawing[] = [
  // Heroes bring cake now
  (pen, yard) => {
    const { look, a, gold, wool } = yard;
    drawPerson(pen, { ...yard.wear(0), hat: 'helmet', hatColor: gold }, { ...STAND, hands: [[-0.17, -0.58], [0.17, -0.58]], arms: [-1, 1], mood: 'laugh' }, {
      head: (h) => {
        for (const x of [-0.5, -0.25, 0, 0.25, 0.5]) h.limb(wool, [[x * 0.4, -1.35], [x, -2 + Math.abs(x) * 0.5]], [0.14, 0.17], 0.08);
      },
    });
    pen.ball(gold, 0, -0.56, 0.24, 0.05);
    pen.box(look.pale, -0.17, -0.72, 0.34, 0.16, 0.03);
    pen.flat(a, -0.17, -0.67, 0.34, 0.045);
    for (const x of [-0.1, 0, 0.1]) pen.disc(wool, x, -0.735, 0.035);
  },
  // Lost since spring, and quite at home
  (pen, yard) => {
    const { look, b, c, gold, line, wood } = yard;
    pen.ball(b, 0.05, 0.02, 0.6, 0.14);
    pen.line(line, 0.045, [0.46, 0], [0.46, -0.72], [0.3, -0.86]);
    pen.poly(gold, [[0.16, -0.72], [0.26, -0.95], [0.4, -0.9], [0.44, -0.72]]);
    pen.ball(light(look, gold, 0.6), 0.3, -0.7, 0.06, 0.05);
    drawPerson(pen, yard.wear(1), { hip: [-0.12, -0.12], neck: [-0.14, -0.45], hands: [[0.02, -0.3], [0.08, -0.3]], feet: [[0.2, 0.02], [0.26, 0.05]], legs: [-1, -1], face: 0, arms: [1, -1], mood: 'smile', nod: 0.12 }, {
      held: [null, (p) => {
        p.poly(c, [[-0.16, -0.07], [-0.03, -0.02], [0.1, -0.07], [0.1, 0.08], [-0.03, 0.12], [-0.16, 0.08]]);
        p.line(look.pale, 0.025, [-0.03, -0.01], [-0.03, 0.1]);
      }],
    });
    pen.box(wood, -0.52, -0.16, 0.2, 0.17, 0.02);
    pen.ball(look.pale, -0.42, -0.2, 0.07, 0.05);
  },
  // Holds on to the thread
  (pen, yard) => {
    drawPerson(pen, yard.wear(2), { hip: [-0.02, -0.45], neck: [0.05, -0.76], hands: [[0.24, -0.54], [0.28, -0.5]], feet: [[-0.16, 0], [0.12, 0]], face: 1, mood: 'smile' });
    pen.curve(yard.wool, 0.05, [[0.28, -0.5], [0.4, -0.3], [0.36, -0.1], [0.5, 0.02]]);
  },
  // More wool
  (pen, yard) => {
    const { look, wool, gold } = yard;
    drawPerson(pen, yard.wear(3), { ...STAND, hands: [[-0.2, -0.5], [0.2, -0.5]], arms: [1, -1], mood: 'shut' });
    for (const [x, y, tone] of [[-0.12, -0.56, gold], [0.13, -0.55, wool], [0, -0.7, wool]] as const) {
      pen.ball(tone, x, y, 0.13);
      for (const d of [-0.05, 0.02]) pen.arc(light(look, tone, 0.45), 0.022, x + d, y + 0.06, 0.12, 3.8, 5.4);
    }
  },
  // Tea for two
  (pen, yard) => {
    const { look, clay, gold, line } = yard;
    pen.at(-0.34, 0, 1, (p) => drawPerson(p, yard.wear(4), { hip: [0, -0.22], neck: [0.02, -0.54], hands: [[0.2, -0.42], [0.2, -0.4]], feet: [[0.14, 0], [0.18, 0.02]], legs: [-1, -1], face: 1, mood: 'laugh' }));
    pen.at(0.36, 0, 1, (p) => drawPerson(p, yard.wear(5), { hip: [0, -0.22], neck: [-0.02, -0.54], hands: [[-0.2, -0.42], [-0.2, -0.4]], feet: [[-0.14, 0], [-0.18, 0.02]], legs: [1, 1], face: -1, mood: 'smile' }));
    pen.box(light(look, yard.stone, 0.2), -0.06, -0.2, 0.12, 0.2, 0.02);
    pen.ball(light(look, yard.stone, 0.3), 0, -0.22, 0.2, 0.06);
    pen.ball(clay, 0, -0.32, 0.09, 0.08);
    pen.line(clay, 0.035, [0.08, -0.33], [0.15, -0.38]);
    pen.disc(gold, 0, -0.41, 0.025);
    for (const x of [-0.13, 0.13]) pen.disc(line, x, -0.24, 0.03, 0.018);
  },
  // The wrong way, with confidence
  (pen, yard) => {
    drawPerson(pen, yard.wear(6), { ...STAND, hands: [[-0.36, -0.7], [0.1, -0.5]], arms: [-1, -1], face: -1, mood: 'open' }, {
      held: [null, (p) => {
        p.poly(yard.look.pale, [[-0.1, -0.12], [0.12, -0.1], [0.14, 0.1], [-0.1, 0.12]]);
        for (const r of [0.03, 0.07]) p.arc(yard.wool, 0.022, 0.01, 0, r, r * 20, r * 20 + 4.9);
      }],
    });
  },
  // Has brought the lyre
  (pen, yard) => {
    const { gold, look } = yard;
    drawPerson(pen, { ...yard.wear(7), hat: 'band', hatColor: yard.leaf }, { ...STAND, hands: [[0.1, -0.66], [0.24, -0.52]], face: 1, mood: 'shut' });
    pen.limb(gold, [[0.1, -0.82], [0.08, -0.55], [0.22, -0.46], [0.34, -0.56], [0.32, -0.82]], [0.025, 0.03, 0.035, 0.03, 0.025]);
    pen.line(gold, 0.035, [0.08, -0.76], [0.35, -0.76]);
    for (const x of [0.16, 0.21, 0.26]) pen.line(look.pale, 0.014, [x, -0.75], [x, -0.52]);
  },
  // Tries it on
  (pen, yard) => {
    const { wool, gold } = yard;
    drawPerson(pen, yard.wear(8), { ...STAND, hands: [[-0.3, -0.62], [0.3, -0.62]], arms: [1, -1], mood: 'laugh' });
    pen.limb(wool, [[-0.34, -0.36], [-0.3, -0.62], [-0.1, -0.76], [0.1, -0.76], [0.3, -0.62], [0.34, -0.3]], [0.055, 0.055, 0.06, 0.06, 0.055, 0.055]);
    for (const [x, y] of [[-0.33, -0.45], [-0.23, -0.68], [0, -0.77], [0.23, -0.68], [0.33, -0.42]]) pen.line(gold, 0.03, [x - 0.03, y - 0.03], [x + 0.03, y + 0.04]);
  },
  // A child who counts the corners
  (pen, yard) => pen.at(0, 0, 0.74, (p) => drawPerson(p, { ...yard.wear(9), child: true }, { ...STAND, hip: [0, -0.5], hands: [[-0.3, -0.86], [0.3, -0.86]], arms: [1, -1], feet: [[-0.1, -0.12], [0.1, 0]], mood: 'laugh' })),
];

// ── Between the labyrinths, about one unit tall ─────────

const PLACES: readonly Drawing[] = [
  // Columns, one of them has lain down
  (pen, yard) => {
    const { look, stone, line } = yard;
    const column = (p: Pen, tall: number) => {
      p.box(stone, -0.17, -0.09, 0.34, 0.1, 0.02);
      p.box(stone, -0.11, -tall, 0.22, tall - 0.08);
      for (const x of [-0.055, 0, 0.055]) p.line(deep(look, stone, 0.26), 0.02, [x, -tall + 0.03], [x, -0.11]);
      p.flat(withAlpha(look.ink, 0.14), 0.04, -tall, 0.07, tall - 0.09);
      p.box(light(look, stone, 0.3), -0.18, -tall - 0.1, 0.36, 0.1, 0.02);
      for (const s of [-1, 1]) {
        p.ball(light(look, stone, 0.3), s * 0.15, -tall + 0.02, 0.055);
        p.disc(line, s * 0.15, -tall + 0.02, 0.018);
      }
    };
    pen.at(-0.28, -0.1, 1, (p) => column(p, 1));
    pen.at(0.12, 0, 1, (p) => column(p, 0.62));
    pen.at(0.62, 0.02, 0.8, (p) => column(p, 0.6), 1.45);
  },
  // Urns
  (pen, yard) => {
    const { look, clay, line, a, gold } = yard;
    for (const [x, y, s, tone] of [[-0.24, -0.05, 1, clay], [0.26, 0, 0.8, a]] as const) pen.at(x, y, s, (u) => {
      u.stroke(line, 0.07, (c) => c.ellipse(0, -0.68, 0.22, 0.14, 0, 0, TAU));
      u.stroke(tone, 0.04, (c) => c.ellipse(0, -0.68, 0.22, 0.14, 0, 0, TAU));
      const jar: readonly Dot[] = [[-0.1, -0.88], [-0.09, -0.7], [-0.29, -0.5], [-0.2, -0.16], [-0.1, 0], [0.1, 0], [0.2, -0.16], [0.29, -0.5], [0.09, -0.7], [0.1, -0.88]];
      u.blob(tone, jar);
      u.clip((c) => traceSmooth(c, jar), () => {
        u.flat(line, -0.4, -0.58, 0.8, 0.05);
        u.flat(line, -0.4, -0.27, 0.8, 0.05);
        for (let i = -3; i < 4; i++) u.line(line, 0.035, [i * 0.12 - 0.06, -0.34], [i * 0.12 - 0.06, -0.46], [i * 0.12 + 0.02, -0.46], [i * 0.12 + 0.02, -0.4]);
        u.flat(withAlpha(look.pale, 0.3), -0.2, -0.9, 0.05, 0.9);
      });
      u.ball(gold, 0, -0.89, 0.14, 0.045);
    });
  },
  // An old olive tree with a bench
  (pen, yard) => {
    const { look, leaf, wood, stone } = yard;
    pen.limb(wood, [[-0.1, 0], [-0.02, -0.3], [-0.12, -0.6]], [0.13, 0.08, 0.06]);
    pen.limb(wood, [[-0.02, -0.3], [0.18, -0.6]], [0.06, 0.05]);
    for (const [x, y, r] of [[-0.28, -0.72, 0.24], [0.26, -0.74, 0.23], [-0.02, -0.92, 0.27], [0.02, -0.68, 0.2]]) pen.ball(leaf, x, y, r * 1.15, r);
    for (let i = 0; i < 14; i++) pen.disc(i % 4 ? light(look, leaf, 0.3) : yard.a, -0.42 + ((i * 0.37) % 0.86), -0.98 + ((i * 0.23) % 0.38), 0.045, 0.024, i);
    pen.box(stone, 0.2, -0.17, 0.5, 0.08, 0.02);
    for (const x of [0.25, 0.57]) pen.box(stone, x, -0.09, 0.08, 0.1);
  },
  // New guests, with what one brings
  (pen, yard) => {
    pen.at(-0.3, 0, 0.92, (p) => GUESTS[2](p, yard));
    pen.at(0.36, 0.03, 0.92, (p) => GUESTS[0](p, yard));
  },
];

const bat = (pen: Pen, yard: Yard) => {
  const { look, line, wool } = yard;
  const fur = lerpColor(line, look.pale, 0.24);
  // The pattern for the next row
  for (const s of [-1, 1]) pen.line(line, 0.025, [s * 0.05, 0.05], [s * 0.13, 0.22]);
  pen.box(look.pale, -0.2, 0.2, 0.4, 0.32, 0.02);
  for (let i = 0; i < 15; i++) if ([1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 0][i]) pen.flat(wool, -0.15 + (i % 5) * 0.062, 0.26 + Math.floor(i / 5) * 0.07, 0.05, 0.055);
  for (const s of [-1, 1]) pen.form(fur, (c) => {
    c.moveTo(s * 0.06, -0.1);
    c.quadraticCurveTo(s * 0.25, -0.32, s * 0.55, -0.16);
    c.quadraticCurveTo(s * 0.44, -0.1, s * 0.42, 0.04);
    c.quadraticCurveTo(s * 0.32, -0.05, s * 0.25, 0.08);
    c.quadraticCurveTo(s * 0.16, 0, s * 0.06, 0.06);
    c.closePath();
  });
  for (const s of [-1, 1]) pen.poly(fur, [[s * 0.02, -0.16], [s * 0.11, -0.3], [s * 0.12, -0.12]]);
  pen.ball(fur, 0, -0.03, 0.12, 0.15);
  for (const s of [-1, 1]) pen.disc(look.pale, s * 0.045, -0.07, 0.028);
  for (const s of [-1, 1]) pen.disc(line, s * 0.045, -0.065, 0.013);
};

// scheme-mode: semantic — bg tints the ground, foregrounds paint floors, wool and tunics
export const minotaurKnittingMaze: PatternGenerator = {
  name: 'minotaur-knitting-maze',
  displayName: 'Minotaur Knitting Maze',
  description:
    'Round and square labyrinths, and in the middle a gentle bull man in a jumper who only wanted company: the red thread of his visitors is his wool, heroes arrive with cake, somebody has settled in with a lamp, and bats carry the patterns.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const mazeSize = getParam(options, paramDefs, 'mazeSize');
    const thread = getParam(options, paramDefs, 'thread');
    const visitors = getParam(options, paramDefs, 'visitors');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.43, 120) * mazeSize;
    const [slideX, slideY, firstGuest, firstPlace, corner] = rolls(forkRand(rand), 5);
    const mazeAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.01);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const line = lerpColor(ink, look.brights[0], 0.05);
    const colors = paintsOf(look, 0.36, 0.74);
    const sand = near(look, 42, 0.8);
    const ground = night ? lerpColor(toned(look, look.single ? look.brights[0] : nearestHue(look.brights, 210), 0.26), bg, 0.35) : lerpColor(lerpColor(sand, pale, 0.45), bg, 0.3);
    const stone = night ? lerpColor(ink, pale, 0.72) : lerpColor(pale, lerpColor(ink, sand, 0.6), 0.16);
    const side = deep(look, stone, night ? 0.45 : 0.4);
    const wool = near(look, 5, 0.5);
    const gold = near(look, 45, 0.76);
    pen.flat(ground, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const [across, down] = [2.72, 1.98];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    // Paving
    const joint = lerpColor(ground, night ? pale : line, 0.1);
    for (let i = Math.floor((-halfY - offY) / 0.22); i * 0.22 + offY < halfY + 0.1; i++) {
      const y = i * 0.22 + offY;
      pen.line(joint, 0.008, [-halfX - 0.1, y], [halfX + 0.1, y]);
      for (let k = Math.floor((-halfX - offX) / 0.34) - 1; k * 0.34 + offX < halfX + 0.4; k++) pen.line(joint, 0.008, [k * 0.34 + offX + wrap(i, 2) * 0.17, y], [k * 0.34 + offX + wrap(i, 2) * 0.17, y + 0.22]);
    }

    const things: { y: number; draw: () => void }[] = [];
    const flying: (() => void)[] = [];
    const tooFar = (x: number, y: number) => Math.abs(x) > halfX + 1.5 || y < -halfY - 1.2 || y > halfY + 1.7;
    for (let row = Math.floor((-halfY - offY - 1.2) / down); row * down + offY < halfY + 1.8; row++) for (let col = Math.floor((-halfX - offX) / across) - 2; col * across + offX < halfX + 1.6; col++) {
      const x = (col + wrap(row, 2) / 2) * across + offX;
      const y = row * down + offY;
      const [tint, mirrored, second, third] = rolls(mazeAt(row, col), 4);
      const floor = lerpColor(ground, colors[Math.floor(tint * colors.length)], night ? 0.34 : 0.26);
      const yardOf = (k: number, roll: number): Yard => {
        const a = distinct(floor, [...colors.slice(Math.floor(roll * colors.length)), ...colors, pale], 80);
        const b = distinct(a, [...colors.slice(Math.floor(((roll * 5) % 1) * colors.length)), ...colors, pale], 80);
        return {
          look,
          line,
          colors,
          a,
          b,
          c: distinct(b, [...colors.slice(Math.floor(((roll * 11) % 1) * colors.length)), ...colors, pale].filter((color) => color !== a), 80),
          gold,
          wool,
          stone,
          clay: near(look, 18, 0.52),
          leaf: toned(look, look.single ? look.brights[0] : nearestHue(look.brights, 130), 0.46),
          wood: lerpColor(near(look, 28, 0.42), near(look, 36, 0.52), 0.4),
          hide: lerpColor(near(look, 24, 0.4), lerpColor(ink, pale, 0.45), 0.3),
          wear: (n) => {
            const wear = wearOf(look, wearAt(row * 64 + col, k, n), floor, colors);
            return { ...wear, legs: wear.legs === 'trousers' ? 'bare' : 'skirt', low: wear.top, cloth: 1 + (Math.floor(wear.build * 100) % 4) };
          },
        };
      };
      // Between this labyrinth and the next one
      const [px, py] = [x + across / 2, y + 0.18];
      if (!tooFar(px, py)) {
        const kind = wrap(col + row * 2 + Math.floor(firstPlace * PLACES.length), PLACES.length);
        things.push({ y: py, draw: () => {
          pen.disc(withAlpha(ink, 0.13), px + 0.02, py, 0.2, 0.035);
          pen.at(px, py, 0.33, (p) => PLACES[kind](p, yardOf(200, third)), 0, false, 0.034);
        } });
      }
      if (tooFar(x, y)) continue;
      const square = wrap(row + col, 2) === (corner < 0.5 ? 0 : 1);
      const flip = mirrored < 0.5 ? -1 : 1;
      const at = (r: number, degrees: number): Dot => {
        const [dx, dy] = spotOf(square, r, 90 + (degrees - 90) * flip);
        return [x + dx, y + dy];
      };
      const outline = (r: number, lift = 0) => (c: Ctx) => {
        for (let d = 0; d < 360; d += 5) {
          const [px2, py2] = at(r, d);
          c.lineTo(px2, py2 - lift);
        }
        c.closePath();
      };
      // The base, with a border of steps
      pen.form(withAlpha(ink, 0.14), outline(1.26, -0.05), 0);
      pen.form(side, outline(1.21, -0.04), 0.014);
      pen.form(stone, outline(1.21));
      pen.form(floor, outline(1.16), 0);
      for (let d = 0; d < 360; d += 9) pen.facet(colors[Math.floor(tint * colors.length)], at(1.205, d), at(1.205, d + 4.5), at(1.165, d + 4.5), at(1.165, d));
      pen.form(lerpColor(floor, pale, 0.4), outline(RINGS[0]), 0);
      // One opening in each wall; the way to it leads around, past a wall across the corridor
      const gaps = [90 + 150 * (second < 0.5 ? 1 : 0.8), 90 - 40, 90 + 185, 90];
      const half = [17, 11.5, 9, 7.5];
      const wallPiece = (r: number, d0: number, d1: number, r1 = r) => {
        const corners = r1 === r ? [at(r - THICK, d0), at(r - THICK, d1), at(r + THICK, d1), at(r + THICK, d0)] : [at(r, d0), at(r, d1), at(r1, d1), at(r1, d0)];
        const middle = corners.reduce((sum, [, cy]) => sum + cy / 4, 0);
        const odd = Math.round(d0 / STEP) % 2 === 0;
        things.push({ y: middle, draw: () => {
          const up = corners.map(([cx, cy]): Dot => [cx, cy - WALL]);
          for (let i = 0; i < 4; i++) {
            const k = (i + 1) % 4;
            pen.facet(odd ? side : light(look, side, 0.1), corners[i], corners[k], up[k], up[i]);
          }
          const [i0, k0] = corners[0][1] + corners[1][1] > corners[2][1] + corners[3][1] ? [0, 1] : [2, 3];
          pen.line(line, 0.008, corners[i0], corners[k0]);
          if (odd) for (const i of [0, 3]) pen.line(deep(look, side, 0.3), 0.006, corners[i], up[i]);
          pen.poly(stone, up, 0.004);
          pen.poly(odd ? stone : light(look, stone, 0.35), up, 0);
          for (const [i, k] of r1 === r ? [[0, 1], [2, 3]] : [[0, 3], [1, 2]]) pen.line(deep(look, stone, 0.6), 0.009, up[i], up[k]);
        } });
      };
      RINGS.forEach((r, j) => {
        const [from, to] = [gaps[j] + half[j], gaps[j] + 360 - half[j]];
        // Corners of square walls are always the end of a piece
        const stops = [from, ...Array.from({ length: 100 }, (_, i) => i * STEP).filter((d) => d > from + 2 && d < to - 2), to];
        for (let i = 0; i < stops.length - 1; i++) wallPiece(r, stops[i], stops[i + 1]);
      });
      // Which way around: away from the wall that closes the corridor
      const way = [1, -1, 1];
      way.forEach((turn, j) => {
        const d = gaps[j + 1] - turn * (half[j + 1] + 9);
        wallPiece(RINGS[j] + THICK, d - 1.2, d + 1.2, RINGS[j + 1] - THICK);
      });

      // The thread, from outside to the needles
      const lane = (j: number) => (RINGS[j] + RINGS[j + 1]) / 2 - 0.012;
      const path: Dot[] = [];
      const loose = thread * 0.05;
      const outside: Dot[] = [[x + flip * 0.52, y + 1.13], [x + flip * 0.36, y + 1.04], [x + flip * (0.3 + loose), y + 0.96], [x + flip * 0.17, y + 1.03 - loose], [x + flip * 0.12, y + 0.95]];
      path.push(...outside, at(1.16, 90), at(RINGS[3], 90));
      for (let j = 2; j >= 0; j--) {
        const [from, turn] = [gaps[j + 1], way[j]];
        const far = wrap((gaps[j] - from) * turn, 360);
        const count = Math.max(2, Math.round(far / 10));
        for (let i = 0; i <= count; i++) {
          const d = from + ((turn * far) / count) * i;
          path.push(at(lane(j) + Math.sin(i * 1.7) * 0.022 * (0.4 + thread), d));
        }
        path.push(at(RINGS[j], gaps[j]));
      }
      path.push(at(0.33, gaps[0]), [x - flip * 0.16, y + 0.2], [x, y + 0.17]);
      const wide = 0.013 + thread * 0.021;
      pen.curve(withAlpha(ink, 0.2), wide + 0.02, path.map(([px2, py2]): Dot => [px2 + 0.006, py2 + 0.012]));
      pen.curve(deep(look, wool, 0.72), wide + 0.014, path);
      pen.curve(wool, wide, path);
      if (wide * unit > 5) {
        ctx.setLineDash([0.012, 0.03]);
        ctx.lineCap = 'butt';
        ctx.strokeStyle = light(look, wool, 0.4);
        ctx.lineWidth = wide * 0.35;
        ctx.beginPath();
        traceSmooth(ctx, path, false);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      const [bx, by] = outside[0];
      things.push({ y: by, draw: () => {
        const r = 0.055 + thread * 0.05;
        pen.disc(withAlpha(ink, 0.2), bx + 0.015, by + 0.01, r, r * 0.4);
        pen.ball(wool, bx, by - r * 0.8, r);
        for (const d of [-0.5, 0, 0.5]) pen.arc(light(look, wool, 0.45), 0.01, bx + d * r * 0.7, by, r * 1.1, 3.9, 5.3);
      } });

      // Scarves on the walls show the way out
      const cloth = yardOf(100, second);
      RINGS.forEach((r, j) => {
        const [sx, sy] = at(r, gaps[j] + half[j] + 5);
        things.push({ y: sy + 0.03, draw: () => {
          const tone = [cloth.a, wool, cloth.b, cloth.c][j];
          pen.box(tone, sx - 0.032, sy - WALL - 0.02, 0.064, 0.13, 0.008);
          for (const k of [0, 1, 2]) pen.flat(gold, sx - 0.032, sy - WALL + 0.0 + k * 0.034, 0.064, 0.013);
          for (const k of [-1, 0, 1]) pen.line(tone, 0.009, [sx + k * 0.022, sy + 0.045], [sx + k * 0.022, sy + 0.065]);
        } });
      });

      // He and his guests
      things.push({ y: y + 0.17, draw: () => pen.at(x, y + 0.2, 0.53, (p) => drawHost(p, yardOf(0, third)), 0, mirrored > 0.5, 0.02) });
      const seats: readonly (readonly [number, number])[] = [[2, 18], [2, 62], [2, 122], [2, 160], [2, 212], [2, 252], [2, 292], [2, 334], [1, 40], [1, 140], [1, 196], [1, 232], [1, 306], [1, 350]];
      seats.forEach(([j, degrees], i) => {
        const [there, dx, turn] = rolls(guestAt(row, col, i), 3);
        if (there > visitors * 0.86) return;
        const [gx, gy] = at((RINGS[j] + RINGS[j + 1]) / 2 + 0.02, degrees + (dx - 0.5) * 10);
        const kind = wrap(i * 4 + (row * 2 + col) * 5 + Math.floor(firstGuest * GUESTS.length), GUESTS.length);
        things.push({ y: gy + 0.015, draw: () => {
          pen.disc(withAlpha(ink, 0.18), gx + 0.01, gy + 0.01, 0.07, 0.022);
          pen.at(gx, gy + 0.015, 0.3, (p) => GUESTS[kind](p, yardOf(i + 1, turn)), 0, turn > 0.5, 0.03);
        } });
      });
      for (const i of [0, 1]) {
        const [dx, dy, there, turn] = rolls(guestAt(row, col, 40 + i), 4);
        if (there < 0.3 + visitors * 0.6) flying.push(() => pen.at(x + (i ? 0.62 : -0.66) + (dx - 0.5) * 0.3, y - 0.5 + (dy - 0.5) * 0.3 + i * 0.12, 0.25, (p) => bat(p, yardOf(150, turn)), (turn - 0.5) * 0.4, false, 0.034));
      }
    }
    for (const thing of things.sort((a, b) => a.y - b.y)) thing.draw();
    for (const draw of flying) draw();
    ctx.restore();
  },
};
