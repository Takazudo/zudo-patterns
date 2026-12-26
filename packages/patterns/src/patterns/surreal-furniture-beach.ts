import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'furnitureSize', label: 'Furniture Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'oddness', label: 'Oddness', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'beach', label: 'Beach', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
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
  /** An animal in clothes: it gets this head */
  beast?: Beast;
  coat?: Coat;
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
  const size = wear.beast ? 0.135 : wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    if (wear.beast && wear.coat) drawBeast(head, wear.beast, wear.coat, face, mood);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

/** A shuffled copy. Give it a stream of its own. */
function shuffled<T>(list: readonly T[], rand: Rand): T[] {
  const result = [...list];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

// ── Animals ─────────

type Beast = 'mouse' | 'cat' | 'dog' | 'bear' | 'rabbit' | 'frog' | 'pig' | 'fox' | 'duck' | 'penguin';

interface Coat {
  fur: string;
  belly: string;
  mark: string;
}

/** The head of an animal with a radius of one. It looks to us, or a little to one side. */
function drawBeast(pen: Pen, beast: Beast, { fur, belly, mark }: Coat, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawBeast(other, beast, { fur, belly, mark }, 1, mood), 0, true);
    return;
  }
  const { look } = pen;
  const dx = face * 0.22;
  const pink = lerpColor(near(look, 355, 0.6), look.pale, 0.2);
  const bill = near(look, 32, 0.66);
  const eyes = (x: number, y: number, r = 0.12, base = fur) => {
    const feature = distinct(base, [look.ink, look.pale], 90);
    for (const side of [-1, 1]) {
      if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(feature, 0.1, dx + side * x, y, r * 1.25, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
      else pen.disc(feature, dx + side * x, y, r, r * 1.25);
    }
  };
  const snout = (y: number, rx: number, ry: number, nose: string, base = belly) => {
    pen.disc(base, dx * 1.7, y, rx, ry);
    pen.disc(nose, dx * 2, y - ry * 0.5, rx * 0.36, ry * 0.34);
    const feature = distinct(base, [look.ink, look.pale], 90);
    if (mood === 'open') pen.disc(feature, dx * 1.9, y + ry * 0.42, 0.13, 0.17);
    else for (const side of [-1, 1]) pen.arc(feature, 0.08, dx * 1.9 + side * 0.15, y + ry * 0.1, 0.15, 0.1, Math.PI - 0.1);
  };
  if (beast === 'mouse') {
    for (const side of [-1, 1]) {
      pen.ball(fur, side * 0.86 - dx, -0.72, 0.6);
      pen.disc(pink, side * 0.86 - dx, -0.7, 0.38);
    }
    pen.blob(fur, [[0, -0.94], [0.86, -0.5], [0.92, 0.2], [0.5, 0.78], [dx * 2, 0.98], [-0.5, 0.78], [-0.92, 0.2], [-0.86, -0.5]]);
    eyes(0.38, -0.1);
    snout(0.46, 0.4, 0.32, pink);
  } else if (beast === 'cat' || beast === 'fox') {
    for (const side of [-1, 1]) {
      pen.poly(fur, [[side * 0.95, 0], [side * 0.92, -1.42], [side * 0.18, -0.8]]);
      pen.facet(beast === 'fox' ? mark : pink, [side * 0.82, -0.6], [side * 0.8, -1.12], [side * 0.42, -0.8]);
    }
    if (beast === 'fox') {
      pen.blob(fur, [[0, -0.92], [0.8, -0.6], [1.12, 0.12], [0.5, 0.62], [dx * 2, 1.02], [-0.5, 0.62], [-1.12, 0.12], [-0.8, -0.6]]);
      for (const side of [-1, 1]) pen.facet(belly, [side * 1.02, 0.14], [dx * 2, 0.96], [dx, 0.24]);
    } else {
      pen.ball(fur, 0, 0, 1.05, 0.93);
      for (const x of [-0.24, 0, 0.24]) pen.line(mark, 0.11, [x + dx * 0.5, -0.84], [x * 0.8 + dx * 0.6, -0.5]);
    }
    eyes(0.42, -0.08);
    if (beast === 'cat') {
      snout(0.38, 0.4, 0.27, pink);
      for (const side of [-1, 1]) for (const k of [0, 1]) pen.line(mark, 0.045, [side * 0.55 + dx, 0.34 + k * 0.14], [side * 1.25 + dx, 0.24 + k * 0.28]);
    } else pen.disc(look.ink, dx * 2, 0.86, 0.17, 0.13);
  } else if (beast === 'dog') {
    pen.ball(fur, 0, 0, 0.94, 0.98);
    pen.disc(belly, dx * 1.2, -0.42, 0.2, 0.5);
    eyes(0.4, -0.12);
    snout(0.42, 0.5, 0.4, look.ink);
    for (const side of [-1, 1]) pen.blob(mark, [[side * 0.55, -0.92], [side * 1.12, -0.7], [side * 1.3, 0.2], [side * 1.05, 0.62], [side * 0.8, 0.1]]);
  } else if (beast === 'bear') {
    for (const side of [-1, 1]) {
      pen.ball(fur, side * 0.74, -0.74, 0.36);
      pen.disc(belly, side * 0.74, -0.72, 0.19);
    }
    pen.ball(fur, 0, 0, 1.02, 0.96);
    eyes(0.4, -0.14);
    snout(0.34, 0.44, 0.35, look.ink);
  } else if (beast === 'rabbit') {
    for (const side of [-1, 1]) {
      pen.ball(fur, side * 0.42 - dx, -1.5, 0.29, 0.86, side * 0.16);
      pen.disc(pink, side * 0.42 - dx, -1.46, 0.13, 0.6, side * 0.16);
    }
    pen.ball(fur, 0, 0, 0.94, 0.92);
    eyes(0.4, -0.1);
    snout(0.38, 0.38, 0.28, pink);
  } else if (beast === 'frog') {
    for (const side of [-1, 1]) pen.ball(fur, side * 0.56 + dx * 0.6, -0.68, 0.4);
    pen.ball(fur, 0, 0.06, 1.12, 0.84);
    pen.disc(belly, dx, 0.52, 0.76, 0.32);
    const feature = distinct(fur, [look.ink, look.pale], 90);
    for (const side of [-1, 1]) {
      const x = side * 0.56 + dx;
      if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(feature, 0.1, x, -0.68, 0.18, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
      else pen.disc(feature, x, -0.7, 0.15, 0.18);
    }
    if (mood === 'open') pen.disc(feature, dx, 0.3, 0.2, 0.17);
    else pen.arc(feature, 0.1, dx, -0.12, 0.6, 0.18 * Math.PI, 0.82 * Math.PI);
  } else if (beast === 'pig') {
    for (const side of [-1, 1]) pen.poly(fur, [[side * 0.94, -0.3], [side * 1, -1.14], [side * 0.26, -0.84]]);
    pen.ball(fur, 0, 0, 1.03, 0.94);
    eyes(0.46, -0.16);
    pen.ball(lerpColor(fur, mark, 0.3), dx * 1.8, 0.28, 0.4, 0.29);
    for (const side of [-1, 1]) pen.disc(mark, dx * 1.8 + side * 0.15, 0.28, 0.07, 0.1);
    pen.arc(mark, 0.08, dx * 1.8, 0.5, 0.24, 0.2 * Math.PI, 0.8 * Math.PI);
  } else if (beast === 'duck') {
    pen.ball(fur, 0, 0, 0.92, 0.95);
    pen.curve(fur, 0.14, [[0, -0.9], [-0.1, -1.24], [-0.36, -1.3]]);
    eyes(0.4, -0.18);
    pen.ball(bill, dx * 2, 0.3, 0.5, 0.24);
    pen.arc(lerpColor(bill, look.ink, 0.5), 0.07, dx * 2, 0.08, 0.42, 0.22 * Math.PI, 0.78 * Math.PI);
  } else {
    pen.ball(fur, 0, 0, 0.96, 0.98);
    for (const side of [-1, 1]) pen.disc(belly, dx + side * 0.34, 0.1, 0.42, 0.56);
    eyes(0.36, -0.02, 0.12, belly);
    pen.poly(bill, [[dx * 1.6 - 0.24, 0.24], [dx * 1.6 + 0.24, 0.24], [dx * 2.4, 0.66]], 0.05);
  }
}

// ── Fabrics ─────────

interface Stuff {
  look: Look;
  /** The cover, its pattern and the second colour */
  cover: string;
  mark: string;
  other: string;
  wood: string;
  kind: number;
  /** Something impossible happens too */
  odd: boolean;
  sea: string;
  sand: string;
  wear: (change?: Partial<Wear>) => Wear;
}

type Shape = (c: Ctx) => void;
const block = (x: number, y: number, w: number, h: number): Shape => (c) => c.rect(x, y, w, h);

/** A piece with a bold pattern in it. The pattern is laid from x, y over w and h */
function cloth(pen: Pen, { cover, mark, kind }: Stuff, shape: Shape, x: number, y: number, w: number, h: number, base = cover) {
  pen.form(base, shape);
  pen.clip(shape, () => {
    if (kind === 0) for (let i = 0; x + i * 0.18 < x + w; i++) pen.flat(mark, x + i * 0.18 + 0.05, y, 0.085, h);
    else if (kind === 1) {
      for (let j = 0; j * 0.15 < h + 0.1; j++) for (let i = 0; i * 0.19 < w + 0.1; i++) pen.disc(mark, x + i * 0.19 + (j % 2) * 0.095, y + j * 0.15 + 0.04, 0.05);
    } else if (kind === 2) {
      for (let j = 0; j * 0.17 < h + 0.1; j++) {
        const points: Dot[] = [];
        for (let i = 0; i * 0.09 < w + 0.18; i++) points.push([x - 0.04 + i * 0.09, y + j * 0.17 + (i % 2) * 0.075]);
        pen.line(mark, 0.05, ...points);
      }
    } else if (kind === 3) {
      for (let j = 0; j * 0.14 < h; j++) for (let i = j % 2; i * 0.14 < w; i += 2) pen.flat(mark, x + i * 0.14, y + j * 0.14, 0.14, 0.14);
    } else if (kind === 4) {
      for (let j = 0; j * 0.24 < h + 0.1; j++) for (let i = 0; i * 0.26 < w + 0.13; i++) {
        const [cx, cy] = [x + i * 0.26 + (j % 2) * 0.13, y + j * 0.24 + 0.1];
        for (let k = 0; k < 5; k++) pen.disc(mark, ...polar(0.05, (k * TAU) / 5, cx, cy), 0.034);
        pen.disc(base, cx, cy, 0.026);
      }
    } else {
      for (let j = 0; j * 0.13 < h + 0.13; j++) for (let i = 0; i * 0.22 < w + 0.22; i++) pen.stroke(mark, 0.034, (c) => c.ellipse(x + i * 0.22 + (j % 2) * 0.11, y + j * 0.13, 0.08, 0.08, 0, 0, Math.PI));
    }
  });
}

/** A chest: front, dark side and light top */
function chest(pen: Pen, stuff: Stuff, x: number, y: number, w: number, h: number, d = 0.14) {
  const { wood, look } = stuff;
  pen.poly(lerpColor(wood, look.ink, 0.34), [[x + w, y], [x + w + d, y - d * 0.5], [x + w + d, y + h - d * 0.5], [x + w, y + h]]);
  pen.poly(lerpColor(wood, look.pale, 0.35), [[x, y], [x + d, y - d * 0.5], [x + w + d, y - d * 0.5], [x + w, y]]);
  pen.box(wood, x, y, w, h);
}

const legs = (pen: Pen, color: string, xs: readonly number[], top: number, width = 0.05) => {
  for (const x of xs) pen.facet(color, [x - width / 2, top], [x + width / 2, top], [x + width * 0.3, 0], [x - width * 0.3, 0]);
};

function fishOf(pen: Pen, look: Look, color: string, x: number, y: number, size: number, turn = 0, flip = false) {
  pen.at(x, y, size, (p) => {
    p.poly(color, [[-0.7, 0], [-1.25, -0.42], [-1.1, 0], [-1.25, 0.42]]);
    p.ball(color, 0, 0, 0.85, 0.46);
    p.stroke(look.pale, 0.09, (c) => c.ellipse(0.2, 0, 0.24, 0.36, 0, 1.7, 4.6));
    p.disc(look.ink, 0.5, -0.1, 0.09);
  }, turn, flip);
}

/** Sun glasses make a bather of anything */
function shades(pen: Pen, look: Look, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    p.line(look.ink, 0.12, [-0.9, -0.1], [0.9, -0.1]);
    for (const side of [-1, 1]) {
      p.ball(look.ink, side * 0.46, 0.04, 0.38, 0.3);
      p.line(look.pale, 0.08, [side * 0.46 - 0.18, 0.04], [side * 0.46 + 0.02, -0.12]);
    }
  });
}

/** A small sea in a frame, with another weather than here */
function otherSea(pen: Pen, stuff: Stuff, x: number, y: number, w: number, h: number) {
  const { look, sea } = stuff;
  const dusk = look.single ? lerpColor(look.ink, look.bg, look.night ? 0.05 : 0.3) : near(look, 262, 0.3);
  const shape = block(x, y, w, h);
  pen.form(dusk, shape);
  pen.clip(shape, () => {
    pen.disc(look.pale, x + w * 0.64, y + h * 0.24, 0.085);
    for (const [px, py] of [[0.2, 0.1], [0.36, 0.3], [0.14, 0.42], [0.9, 0.1]]) pen.disc(look.pale, x + w * px, y + h * py, 0.014);
    const line = y + h * 0.56;
    pen.flat(lerpColor(sea, look.ink, 0.3), x, line, w, h);
    for (let i = 0; i < 3; i++) pen.line(withAlpha(look.pale, 0.85), 0.016, [x + w * 0.64 - 0.09 + i * 0.03, line + 0.06 + i * 0.06], [x + w * 0.64 + 0.09 - i * 0.03, line + 0.06 + i * 0.06]);
    pen.facet(look.pale, [x + w * 0.24, line - 0.02], [x + w * 0.24, line - 0.2], [x + w * 0.24 + 0.11, line - 0.04]);
    pen.facet(near(look, 6, 0.55), [x + w * 0.24 - 0.09, line - 0.01], [x + w * 0.24 + 0.13, line - 0.01], [x + w * 0.24 + 0.07, line + 0.05], [x + w * 0.24 - 0.04, line + 0.05]);
  });
}

// ── The guests. Each stands on y = 0, from -0.62 to 0.62, up to -1.3 ─────────

const GUESTS: readonly ((pen: Pen, stuff: Stuff) => void)[] = [
  // An armchair that forgot the cream
  (pen, stuff) => {
    const { look, wood, wear, odd } = stuff;
    const burnt = near(look, 4, look.night ? 0.62 : 0.6);
    const fair = lerpColor(burnt, look.pale, 0.72);
    legs(pen, wood, [-0.38, 0.38], -0.14, 0.07);
    pen.form(burnt, (c) => {
      c.moveTo(-0.38, -0.3);
      c.bezierCurveTo(-0.5, -1.2, 0.5, -1.2, 0.38, -0.3);
      c.closePath();
    });
    // The straps of the bathing suit are still to be seen
    pen.line(fair, 0.09, [-0.2, -0.88], [-0.17, -0.5]);
    pen.line(fair, 0.09, [0.2, -0.88], [0.17, -0.5]);
    cloth(pen, stuff, block(-0.34, -0.5, 0.68, 0.16), -0.34, -0.5, 0.7, 0.18);
    pen.box(burnt, -0.36, -0.36, 0.72, 0.24, 0.04);
    for (const side of [-1, 1]) {
      pen.box(burnt, side * 0.44 - 0.11, -0.52, 0.22, 0.42, 0.1);
      pen.ball(lerpColor(burnt, look.pale, 0.22), side * 0.44, -0.5, 0.13, 0.11);
    }
    shades(pen, look, 0, -0.78, 0.24);
    for (const x of [-0.24, 0, 0.24]) pen.curve(burnt, 0.026, [[x, -1.06], [x + 0.03, -1.12], [x - 0.02, -1.17], [x + 0.01, -1.23]]);
    if (odd) {
      pen.limb(wear().skin, [[0.5, -0.5], [0.62, -0.66], [0.52, -0.82]], [0.05, 0.042]);
      pen.poly(near(look, 34, 0.7), [[0.45, -0.88], [0.59, -0.88], [0.52, -0.68]]);
      pen.ball(near(look, 340, 0.76), 0.52, -0.94, 0.085, 0.08);
    }
  },
  // In the wardrobe there is another sea
  (pen, stuff) => {
    const { look, wood, cover, odd, sea } = stuff;
    legs(pen, lerpColor(wood, look.ink, 0.3), [-0.32, 0.32], -0.08, 0.08);
    pen.box(wood, -0.4, -1.26, 0.8, 1.2, 0.02);
    pen.form(lerpColor(wood, look.pale, 0.25), (c) => {
      c.moveTo(-0.46, -1.24);
      c.quadraticCurveTo(0, -1.46, 0.46, -1.24);
      c.closePath();
    });
    otherSea(pen, stuff, -0.33, -1.18, 0.66, 1.04);
    // The water comes out over the sill
    pen.form(lerpColor(sea, look.pale, 0.2), (c) => {
      c.moveTo(-0.28, -0.24);
      c.lineTo(0.28, -0.24);
      c.quadraticCurveTo(0.24, -0.06, 0.5, 0.06);
      c.quadraticCurveTo(0, 0.18, -0.44, 0.05);
      c.quadraticCurveTo(-0.22, -0.06, -0.28, -0.24);
    });
    for (const x of [-0.12, 0.08]) pen.line(look.pale, 0.02, [x, -0.18], [x * 1.4, 0.03]);
    for (const side of [-1, 1]) {
      const door: Shape = (c) => {
        c.moveTo(side * 0.38, -1.18);
        c.lineTo(side * 0.64, -1.26);
        c.lineTo(side * 0.64, 0.04);
        c.lineTo(side * 0.38, -0.12);
        c.closePath();
      };
      cloth(pen, stuff, door, side > 0 ? 0.38 : -0.66, -1.26, 0.28, 1.3);
      pen.disc(look.ink, side * 0.58, -0.6, 0.026);
    }
    if (odd) fishOf(pen, look, distinct(cover, [near(look, 24, 0.6), look.pale], 60), 0.1, -0.44, 0.17, -0.6);
  },
  // The lamp fishes with its own light
  (pen, stuff) => {
    const { look, wood, sea, odd } = stuff;
    pen.ball(sea, 0.4, -0.02, 0.3, 0.1);
    pen.stroke(look.pale, 0.016, (c) => c.ellipse(0.4, -0.02, 0.17, 0.05, 0, 0, TAU));
    pen.ball(wood, -0.4, -0.02, 0.2, 0.05);
    pen.curve(wood, 0.05, [[-0.4, -0.04], [-0.44, -0.6], [-0.36, -1.02], [-0.06, -1.18]]);
    cloth(pen, stuff, (c) => {
      c.moveTo(-0.16, -1.3);
      c.lineTo(0.1, -1.36);
      c.lineTo(0.34, -1.02);
      c.lineTo(-0.22, -0.88);
      c.closePath();
    }, -0.24, -1.36, 0.62, 0.5);
    pen.curve(look.ink, 0.018, [[0.12, -0.98], [0.32, -0.8], [0.4, -0.44]]);
    const glow = near(look, 50, 0.86);
    pen.disc(withAlpha(glow, 0.4), 0.4, -0.34, 0.2);
    pen.ball(glow, 0.4, -0.33, 0.085, 0.1);
    pen.box(lerpColor(look.ink, look.pale, 0.4), 0.36, -0.46, 0.08, 0.06, 0.01);
    fishOf(pen, look, near(look, 24, 0.58), 0.18, -0.16, 0.14, -0.7);
    if (odd) fishOf(pen, look, near(look, 330, 0.62), 0.62, -0.2, 0.12, -0.8, true);
    // The bucket for the catch
    pen.poly(near(look, 212, 0.5), [[-0.2, -0.2], [0.02, -0.2], [-0.02, 0.02], [-0.16, 0.02]]);
    fishOf(pen, look, near(look, 46, 0.72), -0.09, -0.25, 0.1, -1.57);
  },
  // The bed has been swimming
  (pen, stuff) => {
    const { look, wood, sea, odd, wear } = stuff;
    pen.ball(withAlpha(sea, 0.9), 0.04, 0.01, 0.66, 0.1);
    legs(pen, wood, [-0.52, 0.52], -0.3, 0.07);
    pen.box(wood, -0.6, -0.98, 0.12, 0.84, 0.05);
    pen.box(look.pale, -0.5, -0.5, 1.02, 0.2, 0.05);
    // The pillow keeps its bathing cap on
    pen.ball(look.pale, -0.3, -0.62, 0.2, 0.13, -0.3);
    pen.form(near(look, 330, 0.62), (c) => {
      c.moveTo(-0.5, -0.66);
      c.bezierCurveTo(-0.5, -0.94, -0.12, -0.96, -0.12, -0.68);
      c.quadraticCurveTo(-0.3, -0.62, -0.5, -0.66);
    });
    for (const [x, y] of [[-0.4, -0.78], [-0.3, -0.72], [-0.22, -0.8]]) pen.disc(look.pale, x, y, 0.026);
    cloth(pen, stuff, (c) => {
      c.moveTo(-0.14, -0.58);
      c.quadraticCurveTo(0.2, -0.7, 0.54, -0.54);
      c.lineTo(0.56, -0.16);
      c.quadraticCurveTo(0.4, -0.1, 0.26, -0.18);
      c.quadraticCurveTo(0.06, -0.1, -0.12, -0.18);
      c.closePath();
    }, -0.16, -0.66, 0.74, 0.56);
    pen.box(wood, 0.5, -0.74, 0.1, 0.6, 0.04);
    for (const x of [-0.42, -0.06, 0.2, 0.44]) pen.ball(lerpColor(sea, look.pale, 0.35), x, -0.06, 0.022, 0.04, 0, 0.01);
    if (odd) {
      pen.at(0.26, -0.58, 0.5, (p) => drawPerson(p, wear({ child: true }), { hip: [0, -0.06], neck: [-0.02, -0.38], hands: [[-0.3, -0.66], [0.3, -0.7]], feet: [[-0.2, -0.01], [0.26, -0.01]], face: 0, mood: 'laugh', legs: [1, -1], arms: [-1, 1] }));
    }
  },
  // A clock, soft from the sun, hangs beside the towels
  (pen, stuff) => {
    const { look, wood, odd } = stuff;
    for (const x of [-0.56, 0.56]) pen.line(wood, 0.05, [x, 0], [x, -1.06]);
    pen.line(wood, 0.05, [-0.62, -1.02], [0.62, -1.02]);
    cloth(pen, stuff, (c) => {
      c.moveTo(-0.5, -1.05);
      c.lineTo(-0.16, -1.05);
      c.lineTo(-0.14, -0.3);
      c.lineTo(-0.52, -0.3);
      c.closePath();
    }, -0.52, -1.05, 0.4, 0.76);
    const face: Shape = (c) => {
      c.moveTo(-0.08, -1.06);
      c.quadraticCurveTo(0.2, -1.12, 0.46, -1.06);
      c.bezierCurveTo(0.52, -0.8, 0.44, -0.62, 0.38, -0.5);
      c.bezierCurveTo(0.34, -0.36, 0.42, -0.2, 0.28, -0.18);
      c.bezierCurveTo(0.14, -0.17, 0.2, -0.38, 0.06, -0.48);
      c.bezierCurveTo(-0.1, -0.6, -0.14, -0.84, -0.08, -1.06);
    };
    pen.form(near(look, 46, 0.72), face, 0.02);
    pen.at(0.19, -0.78, 1, (p) => {
      p.ball(look.pale, 0, 0, 0.21, 0.23);
      for (let k = 0; k < 12; k++) p.line(look.ink, k % 3 ? 0.012 : 0.026, polar(0.15, (k * TAU) / 12), polar(0.19, (k * TAU) / 12));
      p.curve(look.ink, 0.03, [[0, 0], [-0.05, 0.06], [-0.04, 0.12]]);
      p.curve(look.ink, 0.022, [[0, 0], [0.07, -0.02], [0.12, 0.06]]);
      p.disc(near(look, 6, 0.5), 0, 0, 0.026);
    }, 0.1);
    for (const x of [-0.4, -0.26, 0.04, 0.34]) pen.box(near(look, 6, 0.56), x, -1.1, 0.045, 0.12, 0.01, 0.012);
    if (odd) {
      // It drips seconds
      for (const [y, r] of [[-0.09, 0.03], [0, 0.045]]) pen.ball(near(look, 46, 0.72), 0.29, y, r, r * (y ? 1.4 : 0.6), 0, 0.012);
    }
  },
  // A door knocks and asks for the way in
  (pen, stuff) => {
    const { look, wood, sand, odd, wear } = stuff;
    const wet = lerpColor(sand, look.ink, 0.24);
    pen.form(wet, (c) => {
      c.moveTo(0.2, 0.02);
      c.lineTo(0.26, -0.42);
      for (let i = 0; i < 4; i++) {
        c.lineTo(0.26 + i * 0.1, i % 2 ? -0.42 : -0.5);
        c.lineTo(0.36 + i * 0.1, i % 2 ? -0.42 : -0.5);
      }
      c.lineTo(0.68, 0.02);
      c.closePath();
    });
    pen.form(lerpColor(wet, look.ink, 0.5), (c) => {
      c.moveTo(0.38, 0.02);
      c.lineTo(0.38, -0.14);
      c.arc(0.46, -0.14, 0.08, Math.PI, TAU);
      c.lineTo(0.54, 0.02);
      c.closePath();
    }, 0.012);
    pen.line(look.ink, 0.018, [0.46, -0.5], [0.46, -0.74]);
    pen.facet(near(look, 6, 0.56), [0.46, -0.74], [0.62, -0.67], [0.46, -0.6]);
    const skin = wear().skin;
    for (const [x, foot] of [[-0.36, -0.42], [-0.12, -0.02]]) {
      pen.limb(skin, [[x, -0.24], [foot, -0.04]], [0.05, 0.04]);
      pen.ball(near(look, 212, 0.5), foot + 0.05, -0.02, 0.1, 0.035);
    }
    pen.at(-0.24, -0.16, 1, (p) => {
      p.poly(lerpColor(wood, look.ink, 0.35), [[-0.27, 0], [-0.33, -0.04], [-0.33, -1.1], [-0.27, -1.08]]);
      cloth(p, stuff, block(-0.27, -1.08, 0.54, 1.08), -0.27, -1.08, 0.56, 1.1);
      for (const y of [-0.98, -0.46]) p.box(wood, -0.18, y, 0.36, 0.38, 0.02);
      p.disc(near(look, 46, 0.78), 0.215, -0.5, 0.035);
      shades(p, look, 0.02, -0.8, 0.17);
    }, 0.1);
    pen.limb(skin, [[0.06, -0.66], [0.2, -0.76], [0.34, -0.6]], [0.045, 0.04]);
    if (odd) for (const [x, y] of [[0.24, -0.62], [0.42, -0.72], [0.52, -0.6]]) pen.line(look.ink, 0.018, [x, y - 0.06], [x + 0.02, y - 0.13]);
  },
  // The best pool is in the third drawer
  (pen, stuff) => {
    const { look, wood, sea, odd, wear } = stuff;
    legs(pen, lerpColor(wood, look.ink, 0.3), [-0.36, 0.36], -0.1, 0.07);
    chest(pen, stuff, -0.42, -1.06, 0.78, 0.98);
    for (const [y, out] of [[-0.98, 0.04], [-0.7, 0.12], [-0.4, 0.22]] as const) {
      const [x0, x1] = [-0.37, 0.31];
      pen.flat(look.ink, x0, y, x1 - x0, 0.07);
      if (out > 0.1) {
        pen.form(sea, (c) => {
          c.moveTo(x0, y + 0.05);
          c.lineTo(x1, y + 0.05);
          c.lineTo(x1 + out * 0.3, y + out);
          c.lineTo(x0 - out * 0.3, y + out);
          c.closePath();
        });
        if (out > 0.2) {
          pen.at(0, y + 0.18, 0.62, (p) => drawPerson(p, wear({ hat: 'none', style: 1 }), { hip: [0, 0.1], neck: [-0.02, -0.18], hands: [[-0.34, -0.04], [0.32, -0.06]], feet: [[-0.1, 0.4], [0.1, 0.4]], face: 0, mood: 'shut', arms: [-1, 1] }));
          shades(pen, look, -0.01, y - 0.05, 0.08);
        } else if (odd) fishOf(pen, look, near(look, 24, 0.6), 0.1, y - 0.03, 0.13, -0.5);
      }
      const front = block(x0 - out * 0.3, y + out, x1 - x0 + out * 0.6, 0.18);
      cloth(pen, stuff, front, x0 - out * 0.3, y + out, x1 - x0 + out * 0.7, 0.18);
      pen.ball(near(look, 46, 0.78), -0.03, y + out + 0.09, 0.04, 0.035, 0, 0.012);
    }
    pen.line(look.pale, 0.02, [0.16, -1.08], [0.24, -1.3]);
    pen.poly(near(look, 150, 0.6), [[0.08, -1.24], [0.28, -1.24], [0.22, -1.08], [0.13, -1.08]]);
    pen.ball(near(look, 340, 0.62), -0.2, -1.12, 0.12, 0.04);
  },
  // The table goes diving
  (pen, stuff) => {
    const { look, wood, odd, wear } = stuff;
    const skin = wear().skin;
    const fin = near(look, 24, 0.56);
    for (const [hip, knee, foot] of [[-0.44, -0.54, -0.36], [-0.14, -0.06, -0.2], [0.14, 0.26, 0.14], [0.44, 0.56, 0.44]]) {
      pen.limb(odd ? skin : wood, [[hip, -0.6], [knee, -0.34], [foot, -0.06]], [0.06, 0.05, 0.04]);
      pen.poly(fin, [[foot - 0.05, -0.09], [foot + 0.04, -0.09], [foot + 0.24, 0.02], [foot - 0.06, 0.02]]);
    }
    cloth(pen, stuff, (c) => {
      c.moveTo(-0.6, -0.74);
      c.lineTo(0.6, -0.74);
      c.lineTo(0.66, -0.42);
      for (let i = 0; i < 6; i++) c.quadraticCurveTo(0.55 - i * 0.22, -0.32, 0.44 - i * 0.22, -0.42);
      c.closePath();
    }, -0.7, -0.76, 1.4, 0.46);
    pen.ball(lerpColor(look.pale, wood, 0.1), 0, -0.76, 0.62, 0.08);
    // Mask and snorkel over the edge
    pen.box(near(look, 212, 0.5), -0.24, -0.66, 0.48, 0.22, 0.09);
    pen.box(lerpColor(look.pale, near(look, 200, 0.7), 0.4), -0.18, -0.62, 0.36, 0.14, 0.06, 0.012);
    pen.curve(near(look, 6, 0.56), 0.05, [[0.12, -0.46], [0.32, -0.46], [0.36, -0.8], [0.35, -1.1]]);
    // The plate with the fish has come along
    pen.ball(near(look, 200, 0.74), -0.24, -0.82, 0.2, 0.05);
    fishOf(pen, look, near(look, 330, 0.6), -0.22, -0.89, 0.14);
  },
  // On the high chair sits a cloud
  (pen, stuff) => {
    const { look, wood, sea, odd } = stuff;
    pen.ball(sea, 0, 0, 0.42, 0.07);
    for (const [a, b] of [[-0.18, -0.34], [0.18, 0.34], [-0.1, -0.14], [0.14, 0.2]]) pen.line(wood, 0.036, [a, -0.62], [b, 0]);
    for (const y of [-0.24, -0.42]) pen.line(wood, 0.03, [-0.27, y], [0.27, y]);
    cloth(pen, stuff, (c) => {
      c.moveTo(0.14, -0.62);
      c.lineTo(0.2, -1.3);
      c.quadraticCurveTo(0.34, -1.36, 0.38, -1.28);
      c.lineTo(0.3, -0.6);
      c.closePath();
    }, 0.12, -1.36, 0.3, 0.78);
    cloth(pen, stuff, block(-0.27, -0.68, 0.56, 0.1), -0.28, -0.68, 0.6, 0.1);
    pen.blob(look.pale, [[-0.42, -0.72], [-0.44, -0.86], [-0.28, -0.92], [-0.22, -1.08], [0, -1.12], [0.12, -0.98], [0.24, -0.92], [0.24, -0.74], [0, -0.68]]);
    for (const x of [-0.2, -0.04]) pen.stroke(look.ink, 0.02, (c) => c.ellipse(x, -0.88, 0.035, 0.03, 0, 0, Math.PI));
    pen.stroke(look.ink, 0.018, (c) => c.ellipse(-0.12, -0.83, 0.04, 0.03, 0, 0.3, 2.8));
    if (odd) for (const [x, y] of [[-0.34, -0.6], [-0.36, -0.46], [-0.32, -0.32], [-0.38, -0.2]]) pen.line(sea, 0.026, [x, y], [x - 0.02, y + 0.07]);
  },
  // In the mirror it is winter
  (pen, stuff) => {
    const { look, wood, odd } = stuff;
    pen.line(wood, 0.05, [0.24, -0.9], [0.46, 0]);
    const oval: Shape = (c) => c.ellipse(0, -0.68, 0.42, 0.64, 0, 0, TAU);
    cloth(pen, stuff, oval, -0.44, -1.34, 0.9, 1.34);
    const glass: Shape = (c) => c.ellipse(0, -0.68, 0.32, 0.53, 0, 0, TAU);
    const cold = look.single ? lerpColor(look.ink, look.bg, look.night ? 0.05 : 0.3) : near(look, 212, 0.34);
    pen.form(cold, glass);
    pen.clip(glass, () => {
      pen.ball(look.pale, -0.12, -0.2, 0.5, 0.26, 0.1, 0);
      for (const [x, s] of [[-0.2, 1], [0.18, 0.8]]) for (let k = 0; k < 3; k++) pen.facet(near(look, 150, 0.52), [x - (0.13 - k * 0.02) * s, -0.36 - k * 0.1 * s], [x, -0.58 - k * 0.1 * s], [x + (0.13 - k * 0.02) * s, -0.36 - k * 0.1 * s]);
      for (const [x, y] of [[-0.2, -1], [0, -1.12], [0.16, -0.94], [-0.04, -0.86], [0.22, -0.72], [-0.26, -0.8], [0.04, -0.7]]) pen.disc(look.pale, x, y, 0.024);
      pen.line(withAlpha(look.pale, 0.6), 0.04, [0.08, -1.2], [0.28, -0.94]);
    });
    legs(pen, wood, [-0.28, 0.28], -0.16, 0.07);
    // A snowball has come through
    if (odd) {
      pen.ball(look.pale, -0.3, -0.1, 0.13, 0.13);
      pen.ball(look.pale, -0.3, -0.29, 0.09, 0.09);
      pen.disc(look.ink, -0.33, -0.3, 0.013);
      pen.disc(look.ink, -0.27, -0.3, 0.013);
      pen.facet(near(look, 24, 0.58), [-0.3, -0.29], [-0.3, -0.25], [-0.2, -0.26]);
    }
  },
  // The stools go to the water one behind the other
  (pen, stuff) => {
    const { look, wood, odd } = stuff;
    for (const [x, s, k] of [[0.34, 1, 0], [-0.1, 0.62, 1], [-0.36, 0.5, 2], [-0.57, 0.4, 3]] as const) pen.at(x, 0, s, (p) => {
      for (const [a, b] of [[-0.18, -0.28], [0, 0.08], [0.18, 0.26]]) p.limb(wood, [[a, -0.6], [mix(a, b, 0.5) - 0.02, -0.3], [b, -0.02]], [0.04, 0.034, 0.03]);
      cloth(p, { ...stuff, kind: (stuff.kind + k) % 6 }, (c) => {
        c.moveTo(-0.28, -0.76);
        c.quadraticCurveTo(0, -0.9, 0.28, -0.76);
        c.lineTo(0.28, -0.6);
        c.quadraticCurveTo(0, -0.54, -0.28, -0.6);
        c.closePath();
      }, -0.3, -0.88, 0.62, 0.34);
      if (k) p.at(0, 0, 1, (q) => {
        // A swimming ring for the small ones
        q.stroke(near(look, 6, 0.58), 0.1, (c) => c.ellipse(0, -0.38, 0.26, 0.09, 0, 0, Math.PI));
        for (const a of [0.5, 1.4, 2.4]) q.stroke(look.pale, 0.1, (c) => c.ellipse(0, -0.38, 0.26, 0.09, 0, a, a + 0.3));
      });
      else if (odd) {
        p.ball(near(look, 46, 0.78), 0, -0.84, 0.36, 0.07);
        p.form(near(look, 46, 0.78), (c) => {
          c.moveTo(-0.18, -0.85);
          c.bezierCurveTo(-0.18, -1.12, 0.18, -1.12, 0.18, -0.85);
          c.closePath();
        });
        p.line(near(look, 6, 0.54), 0.05, [-0.18, -0.88], [0.18, -0.88]);
      }
    });
  },
  // The bath tub has its own beach
  (pen, stuff) => {
    const { look, wood, sand, odd } = stuff;
    for (const x of [-0.4, 0.4]) {
      pen.ball(near(look, 46, 0.7), x, -0.05, 0.08, 0.055);
      pen.line(near(look, 46, 0.7), 0.06, [x, -0.05], [x * 0.9, -0.16]);
    }
    const heap = lerpColor(sand, look.pale, 0.3);
    pen.blob(heap, [[-0.56, -0.5], [-0.3, -0.66], [0, -0.74], [0.3, -0.64], [0.56, -0.5], [0, -0.42]]);
    if (odd) {
      pen.curve(wood, 0.06, [[-0.2, -0.64], [-0.14, -0.9], [-0.2, -1.12]]);
      for (const [x, y] of [[-0.5, -1.02], [-0.46, -1.24], [-0.18, -1.36], [0.08, -1.24], [0.1, -1.02]]) pen.blob(near(look, 150, 0.5), [[-0.2, -1.1], [mix(-0.2, x, 0.5), mix(-1.14, y, 0.5) - 0.07], [x, y], [mix(-0.2, x, 0.5), mix(-1.12, y, 0.5) + 0.03]], 0.012);
    }
    // The duck lies in the sun
    pen.at(0.26, -0.72, 0.8, (p) => {
      p.blob(near(look, 48, 0.76), [[-0.2, -0.14], [0, -0.16], [0.12, -0.06], [0.04, 0.05], [-0.14, 0.04]]);
      p.ball(near(look, 48, 0.76), 0.08, -0.22, 0.1, 0.095);
      p.poly(near(look, 24, 0.58), [[0.16, -0.24], [0.27, -0.2], [0.16, -0.17]], 0.012);
      shades(p, look, 0.1, -0.24, 0.07);
    });
    cloth(pen, stuff, (c) => {
      c.moveTo(-0.62, -0.52);
      c.lineTo(0.62, -0.52);
      c.bezierCurveTo(0.56, -0.12, 0.44, -0.12, 0.3, -0.12);
      c.lineTo(-0.3, -0.12);
      c.bezierCurveTo(-0.44, -0.12, -0.56, -0.12, -0.62, -0.52);
    }, -0.64, -0.5, 1.3, 0.42);
    pen.box(look.pale, -0.66, -0.58, 1.32, 0.09, 0.045);
  },
  // The piano plays the waves
  (pen, stuff) => {
    const { look, wood, sea, odd } = stuff;
    legs(pen, lerpColor(wood, look.ink, 0.3), [-0.44, 0.3], -0.42, 0.08);
    chest(pen, stuff, -0.52, -1.08, 0.9, 0.5);
    cloth(pen, stuff, block(-0.45, -1.02, 0.76, 0.32), -0.45, -1.02, 0.78, 0.34);
    pen.box(wood, -0.52, -0.62, 0.9, 0.36, 0.01);
    // The keys run off to the sea
    const edge = (t: number): Dot => [mix(-0.52, 0.72, t), -0.56 + (t < 0.6 ? 0 : (odd ? 0.5 : 0) * ((t - 0.6) / 0.4) ** 1.7)];
    for (let i = 0; i < 14; i++) {
      const [a, b] = [edge(i / 14), edge((i + 1) / 14)];
      if (!odd && b[0] > 0.4) break;
      pen.poly(look.pale, [a, b, [b[0] + 0.02, b[1] + 0.17], [a[0] + 0.02, a[1] + 0.17]], 0.012);
      if (i % 7 !== 2 && i % 7 !== 6) pen.facet(look.ink, [mix(a[0], b[0], 0.7), b[1]], [b[0] + 0.03, b[1]], [b[0] + 0.035, b[1] + 0.1], [mix(a[0], b[0], 0.7) + 0.01, b[1] + 0.1]);
    }
    if (odd) pen.ball(sea, 0.62, 0.06, 0.24, 0.06);
    // A gull turns the pages
    pen.at(-0.16, -1.14, 1, (p) => {
      p.blob(look.pale, [[-0.2, -0.1], [0, -0.16], [0.1, -0.26], [0.2, -0.22], [0.14, -0.04], [0, 0.02], [-0.12, -0.02]]);
      p.blob(lerpColor(look.ink, look.pale, 0.5), [[-0.26, -0.1], [-0.04, -0.13], [0.04, -0.05], [-0.1, -0.03]], 0.01);
      p.disc(look.ink, 0.14, -0.2, 0.014);
      p.poly(near(look, 34, 0.62), [[0.19, -0.21], [0.3, -0.17], [0.18, -0.16]], 0.01);
    });
  },
  // Every shelf keeps a different day
  (pen, stuff) => {
    const { look, wood, sea, odd } = stuff;
    chest(pen, stuff, -0.44, -1.24, 0.8, 1.22);
    const days = look.single ? [0.1, 0.5, 0.3, 0.7].map((t) => lerpColor(look.ink, look.pale, t)) : [near(look, 262, 0.32), near(look, 34, 0.76), near(look, 200, 0.66), near(look, 330, 0.72)];
    for (let k = 0; k < 6; k++) {
      const [x, y] = [-0.39 + (k % 2) * 0.37, -1.18 + Math.floor(k / 2) * 0.38];
      const cell = block(x, y, 0.33, 0.33);
      pen.form(days[(k * 3) % 4], cell, 0.012);
      pen.clip(cell, () => pen.at(x + 0.165, y + 0.165, 1, (p) => {
        if (k === 0) {
          p.disc(look.pale, 0, -0.02, 0.09);
          for (const [a, b] of [[-0.11, -0.1], [0.12, 0.08], [-0.1, 0.1]]) p.disc(look.pale, a, b, 0.014);
        } else if (k === 1) {
          p.disc(near(look, 6, 0.56), 0, 0.1, 0.12);
          for (let q = 0; q < 3; q++) p.line(sea, 0.03, [-0.2, 0.06 + q * 0.05], [0.2, 0.06 + q * 0.05]);
        } else if (k === 2) {
          p.flat(sea, -0.2, -0.06, 0.4, 0.3);
          fishOf(p, look, near(look, 24, 0.58), 0, 0.05, 0.1);
        } else if (k === 3) {
          for (let q = 0; q < 6; q++) p.facet(q % 2 ? look.pale : near(look, 6, 0.54), [0, -0.12], polar(0.17, Math.PI + (q * Math.PI) / 6, 0, 0.02), polar(0.17, Math.PI + ((q + 1) * Math.PI) / 6, 0, 0.02));
          p.line(look.ink, 0.018, [0, 0.02], [0, 0.18]);
        } else if (k === 4) {
          for (let q = 0; q < 5; q++) p.facet(q % 2 ? near(look, 340, 0.76) : look.pale, [0, 0.13], polar(0.17, 3.5 + q * 0.47, 0, 0.09), polar(0.17, 3.97 + q * 0.47, 0, 0.09));
        } else for (const [a, h, hue] of [[-0.12, 0.24, 6], [-0.05, 0.2, 212], [0.02, 0.26, 46], [0.09, 0.18, 150]]) p.box(near(look, hue, 0.54), a - 0.02, 0.165 - h, 0.06, h, 0, 0.01);
      }));
    }
    if (odd) {
      // The third shelf leaks
      pen.form(sea, (c) => {
        c.moveTo(-0.38, -0.52);
        c.lineTo(-0.26, -0.52);
        c.lineTo(-0.28, -0.04);
        c.quadraticCurveTo(-0.2, 0.06, -0.06, 0.08);
        c.quadraticCurveTo(-0.4, 0.14, -0.62, 0.06);
        c.quadraticCurveTo(-0.38, 0.02, -0.38, -0.52);
      });
      pen.line(look.pale, 0.018, [-0.32, -0.46], [-0.33, -0.1]);
    }
  },
  // The table lamp gives shade to a cushion
  (pen, stuff) => {
    const { look, wood, odd, wear } = stuff;
    pen.line(wood, 0.06, [0.1, 0], [0.1, -0.9]);
    pen.ball(wood, 0.1, -0.02, 0.22, 0.05);
    cloth(pen, stuff, (c) => {
      c.moveTo(-0.14, -1.32);
      c.lineTo(0.34, -1.32);
      c.lineTo(0.66, -0.84);
      c.quadraticCurveTo(0.1, -0.74, -0.46, -0.84);
      c.closePath();
    }, -0.46, -1.32, 1.14, 0.54);
    for (let i = 0; i < 9; i++) pen.line(stuff.other, 0.03, [-0.42 + i * 0.13, -0.82 + Math.sin((i / 8) * Math.PI) * 0.04], [-0.42 + i * 0.13, -0.74 + Math.sin((i / 8) * Math.PI) * 0.04]);
    if (odd) {
      // A long guest under a round lamp
      pen.at(-0.24, -0.04, 0.72, (p) => drawPerson(p, wear({ hat: 'none', legs: 'shorts', sleeve: 0 }), { hip: [0, -0.09], neck: [-0.24, -0.26], hands: [[-0.36, -0.05], [0.12, -0.3]], feet: [[0.36, -0.03], [0.46, -0.03]], legs: [-1, -1], arms: [1, -1], face: 1, mood: 'shut' }));
    } else pen.ball(stuff.other, -0.2, -0.12, 0.26, 0.12);
    pen.ball(stuff.cover, 0.46, -0.12, 0.17, 0.13, -0.3);
    shades(pen, look, 0.45, -0.15, 0.1);
  },
  // A carpet makes the wave, a stool rides it
  (pen, stuff) => {
    const { look, wood, odd, other } = stuff;
    const wave: Shape = (c) => {
      c.moveTo(-0.66, 0.02);
      c.bezierCurveTo(-0.3, -0.06, -0.24, -0.98, 0.24, -0.98);
      c.bezierCurveTo(0.56, -0.98, 0.62, -0.62, 0.42, -0.54);
      c.bezierCurveTo(0.44, -0.72, 0.2, -0.76, 0.16, -0.5);
      c.bezierCurveTo(0.12, -0.18, 0.4, -0.02, 0.64, 0.02);
      c.closePath();
    };
    cloth(pen, stuff, wave, -0.68, -1, 1.34, 1.04);
    for (let i = 0; i < 6; i++) pen.line(look.pale, 0.022, [0.38 + i * 0.03, -0.54 - i * 0.03], [0.34 + i * 0.035, -0.44 - i * 0.025]);
    pen.curve(other, 0.05, [[-0.6, -0.02], [-0.32, -0.3], [-0.12, -0.72], [0.2, -0.93]]);
    pen.at(-0.32, -0.42, 0.62, (p) => {
      p.ball(near(look, 46, 0.78), 0, 0, 0.46, 0.055);
      legs(p, wood, [-0.16, 0.16], -0.4, 0.07);
      p.box(near(look, 6, 0.56), -0.26, -0.5, 0.52, 0.13, 0.05);
      if (odd) {
        p.limb(wood, [[-0.24, -0.44], [-0.44, -0.56], [-0.5, -0.74]], [0.045, 0.035]);
        p.limb(wood, [[0.24, -0.44], [0.46, -0.5], [0.56, -0.66]], [0.045, 0.035]);
      }
    }, -0.75);
  },
];

/** The shadow of each guest: half width and length */
const WIDTHS = [0.46, 0.44, 0.2, 0.58, 0.56, 0.3, 0.42, 0.5, 0.3, 0.36, 0.5, 0.5, 0.5, 0.44, 0.24, 0.6];
/** Those that may stay in the water, behind */
const SWIMMERS = [0, 3, 7, 10, 11];

// scheme-mode: semantic
export const surrealFurnitureBeach: PatternGenerator = {
  name: 'surreal-furniture-beach',
  displayName: 'Surreal Furniture Beach',
  description: 'The furniture has gone on holiday to the sea: an armchair with a sunburn, a wardrobe that opens to another sea, a lamp fishing with its own light, a bed that has been swimming, a soft clock on the towel rail, and a door that asks for the way in.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const furnitureSize = getParam(options, paramDefs, 'furnitureSize');
    const oddness = getParam(options, paramDefs, 'oddness');
    const beach = getParam(options, paramDefs, 'beach');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.222, 47);
    const place = forkPlaces(rand);
    const [slideX, slideY, firstSky] = rolls(place(0), 3);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const guests = shuffled(GUESTS.map((_, i) => i), place(1));
    const swimmers = shuffled(SWIMMERS, place(2));

    const step = 1.72 * (0.3 + furnitureSize * 0.7);
    // From one horizon to the next
    const down = 3.04;
    const sand = single ? lerpColor(ink, bg, night ? 0.72 : 0.95) : near(look, 40, night ? 0.34 : 0.85);
    const sea = single ? lerpColor(ink, bg, night ? 0.9 : 0.7) : near(look, 196, night ? 0.38 : 0.6);
    const skies = single ? [0.96, 0.86, 0.91].map((t) => lerpColor(ink, bg, night ? t - 0.2 : t)) : [near(look, 18, night ? 0.24 : 0.82), near(look, 210, night ? 0.2 : 0.82), near(look, 320, night ? 0.24 : 0.82)];
    const skyAt = (row: number) => skies[wrap(row + Math.floor(firstSky * 3), 3)];
    const coverHues = [212, 6, 150, 46, 330, 262, 24];
    const woods = [near(look, 26, night ? 0.6 : 0.44), near(look, 20, night ? 0.52 : 0.34), near(look, 34, night ? 0.66 : 0.6)];

    const stuffOf = (own: Rand, index: number): Stuff => {
      const [markRoll, kindRoll, woodRoll, oddRoll] = rolls(own, 4);
      const hue = coverHues[wrap(index, 7)];
      const cover = single ? lerpColor(ink, pale, night ? 0.7 : [0.12, 0.34][wrap(index, 2)]) : near(look, hue, night ? 0.6 : 0.5);
      const mark = distinct(cover, [markRoll < 0.65 ? pale : near(look, 46, 0.82), pale, ink], 100);
      const people = forkRand(own);
      return {
        look, cover, mark, sea, sand, wood: woods[Math.floor(woodRoll * 3)], kind: Math.floor(kindRoll * 6), odd: oddRoll < oddness,
        other: single ? lerpColor(ink, pale, night ? 0.9 : 0.6) : near(look, coverHues[wrap(index + 3, 7)], night ? 0.66 : 0.56),
        wear: (change = {}) => {
          const wear = wearOf(look, people, sand, look.brights.map((color) => toned(look, color, night ? 0.68 : 0.46)));
          return { ...wear, legs: 'shorts', ...change };
        },
      };
    };

    const firstRow = Math.floor(-halfY / down) - 2;
    let started = false;
    for (let row = firstRow; (row - 1) * down < halfY + 1; row++) {
      // The horizon of this beach; the sand ends below the next one
      const line = (row + (slideY - 0.5) * 0.4) * down;
      const [shore, front, end] = [line + 0.58, line + 1.92, line + 2.2];
      if (end + 0.3 < -halfY || line - 1.6 > halfY) continue;
      if (!started) pen.flat(skyAt(row), -halfX, -halfY, halfX * 2, halfY * 2);
      started = true;
      const shift = (slideX + wrap(row * 0.382, 1)) * step;
      const first = Math.floor((-halfX - shift) / step) - 1;
      const last = Math.ceil((halfX - shift) / step) + 1;

      // What the sky keeps in stock
      for (let i = first; i <= last; i++) {
        const own = place(8, row, i);
        const [show, kind, dx, dy, look2] = rolls(own, 5);
        const [x, y] = [(i - 0.12 + dx * 0.24) * step + shift, line - 0.24 - dy * 0.1];
        if (show < 0.35 + oddness * 0.55) pen.at(x, y, 0.8, (p) => {
          const color = near(look, coverHues[Math.floor(look2 * 7)], night ? 0.6 : 0.62);
          if (kind < 0.4 || oddness < 0.05) {
            // A cloud, upholstered
            p.blob(pale, [[-0.4, 0.06], [-0.34, -0.1], [-0.16, -0.1], [-0.04, -0.24], [0.18, -0.2], [0.24, -0.08], [0.42, -0.04], [0.4, 0.08], [0, 0.11]], 0.014);
            if (oddness > 0.05) for (const [a, b] of [[-0.24, 0], [-0.02, -0.08], [0.2, 0]]) {
              p.disc(color, a, b, 0.028);
              p.line(withAlpha(ink, 0.35), 0.01, [a - 0.07, b + 0.03], [a, b], [a + 0.07, b + 0.03]);
            }
          } else if (kind < 0.6) {
            // A window with the night in it
            p.box(woods[2], -0.2, -0.28, 0.4, 0.46, 0.01);
            p.flat(single ? lerpColor(ink, bg, night ? 0.1 : 0.25) : near(look, 262, 0.28), -0.15, -0.23, 0.3, 0.36);
            p.disc(pale, 0.05, -0.12, 0.05);
            for (const [a, b] of [[-0.08, -0.16], [-0.1, 0.04], [0.09, 0.06]]) p.disc(pale, a, b, 0.012);
            p.line(woods[2], 0.022, [0, -0.24], [0, 0.14]);
            for (const side of [-1, 1]) p.poly(color, [[side * 0.2, -0.28], [side * 0.36, -0.33], [side * 0.36, 0.23], [side * 0.2, 0.18]], 0.012);
          } else if (kind < 0.8) {
            fishOf(p, look, color, 0, 0, 0.22, -0.15);
            p.line(ink, 0.012, [0.02, 0.1], [0.02, 0.26]);
            p.box(woods[0], -0.06, 0.24, 0.16, 0.08, 0.01, 0.01);
          } else {
            // A tea pot on the wing
            p.stroke(color, 0.045, (c) => c.ellipse(-0.2, -0.02, 0.1, 0.1, 0, 1.2, 5));
            p.poly(color, [[0.14, 0.02], [0.32, -0.14], [0.36, -0.1], [0.18, 0.1]], 0.012);
            p.ball(color, 0, 0, 0.2, 0.16);
            p.ball(pale, 0, -0.16, 0.09, 0.035, 0, 0.012);
            p.disc(color, 0, -0.21, 0.03);
            p.blob(pale, [[-0.06, -0.02], [-0.16, -0.24], [-0.32, -0.34], [-0.26, -0.12], [-0.14, 0.02]], 0.012);
          }
        }, 0, dx < 0.5);
      }

      // Sea and foam
      pen.flat(sea, -halfX, line, halfX * 2, shore - line + 0.3);
      pen.line(lerpColor(sea, pale, 0.6), 0.02, [-halfX, line], [halfX, line]);
      for (let i = Math.floor(-halfX / 0.9) - 1; i * 0.9 < halfX + 1; i++) {
        const [dx, k] = rolls(place(9, row, i), 2);
        const [x, y] = [(i + dx * 0.5) * 0.9, line + 0.1 + Math.floor(k * 3) * 0.12];
        pen.curve(lerpColor(sea, pale, 0.5), 0.018, [[x, y], [x + 0.1, y - 0.03], [x + 0.2, y], [x + 0.3, y - 0.03], [x + 0.4, y]]);
      }
      const flips = (i: number) => rolls(place(6, row, i), 3);
      // Behind, and up to the seat in the water
      for (let i = first; i <= last; i++) {
        const own = place(7, row, i);
        const [show, spot] = rolls(own, 2);
        const stuff = stuffOf(own, i * 3 + row + 2);
        if (show > 0.72) continue;
        const [x, y] = [(i + 0.5 + (spot - 0.5) * 0.16) * step + shift, shore + 0.02];
        pen.at(x, y, 0.58 * furnitureSize, (p) => GUESTS[swimmers[wrap(i + row * 2, SWIMMERS.length)]](p, stuff), 0, spot < 0.5, 0.022);
        pen.form(lerpColor(sea, pale, 0.16), (c) => {
          c.moveTo(x - 0.48, y + 0.02);
          c.quadraticCurveTo(x - 0.24, y - 0.16, x, y - 0.08);
          c.quadraticCurveTo(x + 0.24, y - 0.16, x + 0.48, y + 0.02);
          c.quadraticCurveTo(x, y + 0.1, x - 0.48, y + 0.02);
        }, 0);
        pen.curve(pale, 0.022, [[x - 0.44, y - 0.02], [x - 0.24, y - 0.1], [x, y - 0.07], [x + 0.24, y - 0.1], [x + 0.44, y - 0.02]]);
      }
      const wavy = (y: number, tall: number, size: number, c: Ctx) => {
        const from = Math.floor(-halfX / size) - 1;
        c.moveTo(from * size, y);
        for (let i = from; i * size < halfX + size; i++) c.quadraticCurveTo((i + 0.5) * size, y + (wrap(i, 2) ? tall : -tall), (i + 1) * size, y);
      };
      const right = (Math.ceil(halfX / 0.8) + 2) * 0.8;
      for (const [lift, color] of [[0, pale], [0.07, lerpColor(sand, ink, 0.12)], [0.14, sand]] as const) pen.form(color, (c) => {
        wavy(shore + lift, 0.07, 0.8, c);
        c.lineTo(right, end);
        c.lineTo(-right, end);
        c.closePath();
      }, 0);
      pen.flat(skyAt(row + 1), -halfX, end - 0.02, halfX * 2, down);
      // The beach is a towel, and has a hem
      const hem = 0.15;
      const hues = [near(look, 6, night ? 0.56 : 0.6), pale];
      for (let i = Math.floor(-halfX / 0.2) - 1; i * 0.2 < halfX + 0.2; i++) {
        const color = single ? [lerpColor(ink, pale, 0.4), pale][wrap(i, 2)] : hues[wrap(i, 2)];
        pen.flat(color, i * 0.2, end - 0.02, 0.205, hem);
        for (let k = 0; k < 3; k++) pen.line(color, 0.024, [i * 0.2 + 0.035 + k * 0.066, end + hem - 0.03], [i * 0.2 + 0.035 + k * 0.066, end + hem + 0.08]);
      }
      pen.line(lerpColor(sand, ink, 0.35), 0.02, [-halfX, end - 0.02], [halfX, end - 0.02]);

      // Towels, laid out between the guests
      for (let i = first; i <= last; i++) {
        const [show, dx, hueRoll, lie] = rolls(place(15, row, i), 4);
        if (show * 0.9 > beach) continue;
        const x = (i + 0.5 + (dx - 0.5) * 0.1) * step + shift;
        const [y0, y1] = [front - 0.66 + lie * 0.06, front - 0.1 + lie * 0.1];
        const color = single ? lerpColor(ink, bg, night ? 0.5 : 0.66) : near(look, coverHues[Math.floor(hueRoll * 7)], night ? 0.5 : 0.64);
        const slant = dx < 0.5 ? 0.24 : -0.24;
        pen.poly(color, [[x - 0.3 + slant, y0], [x + 0.3 + slant, y0], [x + 0.42 - slant, y1], [x - 0.42 - slant, y1]], 0.014);
        for (let k = 0; k < 4; k++) {
          const [t0, t1] = [(k + 0.35) / 4, (k + 0.8) / 4];
          pen.facet(lerpColor(color, pale, night ? 0.5 : 0.75), [x - 0.3 + slant + t0 * 0.6, y0], [x - 0.3 + slant + t1 * 0.6, y0], [x - 0.42 - slant + t1 * 0.84, y1], [x - 0.42 - slant + t0 * 0.84, y1]);
        }
      }

      // Things that lie about
      for (let i = first * 2; i <= last * 2; i++) {
        const [show, kind, dx, dy, hueRoll] = rolls(place(10, row, i), 5);
        if (show > beach) continue;
        const [x, y] = [((i + dx * 0.6) * step) / 2 + shift, shore + 0.36 + dy * 0.26];
        const color = near(look, coverHues[Math.floor(hueRoll * 7)], night ? 0.6 : 0.58);
        pen.at(x, y, 1.3, (p) => {
          p.disc(withAlpha(ink, 0.14), 0.12, 0.05, 0.16, 0.03);
          if (kind < 0.3) {
            p.ball(pale, 0, -0.08, 0.12, 0.12);
            for (const a of [0.4, 2.5, 4.6]) p.facet(color, [0, -0.08], polar(0.11, a, 0, -0.08), polar(0.11, a + 0.5, 0, -0.08), polar(0.11, a + 1, 0, -0.08));
          } else if (kind < 0.55) {
            p.form(lerpColor(color, pale, 0.4), (c) => {
              c.moveTo(-0.04, 0.03);
              c.lineTo(-0.14, -0.09);
              c.quadraticCurveTo(0, -0.21, 0.14, -0.09);
              c.lineTo(0.04, 0.03);
              c.closePath();
            }, 0.014);
            for (const a of [-0.07, 0, 0.07]) p.line(color, 0.014, [a * 0.3, 0.01], [a, -0.12]);
          } else if (kind < 0.8) for (let k = 0; k < 5; k++) p.ball(lerpColor(sand, ink, 0.24), -0.3 + k * 0.15, (k % 2) * 0.05, 0.036, 0.016, 0, 0);
          else {
            p.poly(color, [[-0.09, -0.16], [0.09, -0.16], [0.065, 0.03], [-0.065, 0.03]], 0.014);
            p.stroke(ink, 0.014, (c) => c.ellipse(0, -0.16, 0.09, 0.09, 0, Math.PI, TAU));
            p.line(near(look, 46, 0.76), 0.03, [0.14, 0.03], [0.2, -0.18]);
          }
        });
      }

      // The evening gives everybody a long shadow, always to the same side
      const shade = withAlpha(ink, night ? 0.3 : 0.17);
      for (let i = first; i <= last; i++) {
        const [spot] = flips(i);
        const w = WIDTHS[guests[wrap(i + row * 6, GUESTS.length)]] * furnitureSize;
        const x = (i + (spot - 0.5) * 0.12) * step + shift;
        pen.facet(shade, [x - w, front], [x + w, front], [x + w * 0.8 + 1.15, front - 0.34], [x - w * 0.5 + 1.15, front - 0.4]);
      }
      for (let i = first; i <= last; i++) {
        const [spot, flip] = flips(i);
        const stuff = stuffOf(place(5, row, i), i + row * 2);
        const x = (i + (spot - 0.5) * 0.12) * step + shift;
        pen.at(x, front, furnitureSize * 1.08, (p) => GUESTS[guests[wrap(i + row * 6, GUESTS.length)]](p, stuff), 0, flip < 0.5);
      }
    }
    ctx.restore();
  },
};
