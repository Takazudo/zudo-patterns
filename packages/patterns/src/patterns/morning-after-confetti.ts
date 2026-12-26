import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'confettiSize', label: 'Confetti Size', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'heaps', label: 'Heaps', min: 0.4, max: 1.3, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'sweepers', label: 'Sweepers', min: 0.25, max: 1, step: 0.05, defaultValue: 0.9 },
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

/** Natural colours for an animal, as near as the palette allows */
function coatOf(look: Look, beast: Beast, roll: number): Coat {
  const { ink, pale } = look;
  const hues: Record<Beast, readonly (readonly [number, number])[]> = {
    mouse: [[230, 0.62], [30, 0.6]],
    cat: [[32, 0.66], [230, 0.4], [40, 0.9]],
    dog: [[30, 0.55], [40, 0.86], [20, 0.36]],
    bear: [[24, 0.42], [30, 0.55]],
    rabbit: [[40, 0.92], [28, 0.7]],
    frog: [[120, 0.56], [90, 0.66]],
    pig: [[350, 0.76], [10, 0.8]],
    fox: [[18, 0.56], [24, 0.6]],
    duck: [[46, 0.84], [42, 0.92]],
    penguin: [[225, 0.16], [215, 0.24]],
  };
  const fur = near(look, ...pick(hues[beast], roll));
  return { fur, belly: lerpColor(fur, pale, beast === 'penguin' ? 0.94 : 0.72), mark: lerpColor(fur, ink, 0.42) };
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

/** Fur instead of skin, and the head of an animal on the shoulders */
function asBeast(look: Look, wear: Wear, beast: Beast, roll: number): Wear {
  const coat = coatOf(look, beast, roll);
  return { ...wear, skin: coat.fur, beast, coat, top: distinct(coat.fur, [wear.top, wear.trim, wear.low, look.pale, look.ink], 85) };
}

// ── Confetti ─────────

/** Paper dots, sorted by colour so that every colour is filled only once */
class Dots {
  private readonly lists: (readonly [number, number, number, number, number])[][];
  constructor(
    readonly pen: Pen,
    readonly colours: readonly string[],
    /** Radius of a dot */
    readonly size: number,
  ) {
    this.lists = colours.map(() => []);
  }
  add(rand: Rand, x: number, y: number, only?: readonly number[]) {
    const [colour, r, tilt, turn] = rolls(rand, 4);
    this.lists[only ? pick(only, colour) : Math.floor(colour * this.lists.length)].push([x, y, this.size * (0.72 + r * 0.5), 0.55 + tilt * 0.45, turn * 3]);
  }
  /** Lays them down: a thin shadow first when they are large enough */
  lay(shadow: string | null) {
    const { ctx, pixel } = this.pen;
    const flat = this.size * pixel < 3;
    const fill = (list: (typeof this.lists)[number], color: string, dx: number) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      for (const [x, y, r, tilt, turn] of list) {
        if (flat) ctx.rect(x + dx - r * 0.8, y + dx - r * 0.7, r * 1.6, r * 1.4);
        else {
          const [px, py] = [x + dx, y + dx * 1.3];
          ctx.moveTo(px + Math.cos(turn) * r, py + Math.sin(turn) * r);
          ctx.ellipse(px, py, r, r * tilt, turn, 0, TAU);
        }
      }
      ctx.fill();
    };
    if (shadow && !flat) for (const list of this.lists) fill(list, shadow, this.size * 0.2);
    this.lists.forEach((list, i) => {
      fill(list, this.colours[i], 0);
      list.length = 0;
    });
  }
}

interface Street {
  pen: Pen;
  look: Look;
  dots: (pen: Pen, size?: number) => Dots;
  rand: Rand;
  /** Height of the heaps */
  heaps: number;
  person: (x: number, y: number, size: number, pose: Pose, options?: { turn?: number; mirror?: boolean; child?: boolean; hat?: Hat; extra?: Extras; beast?: Beast; work?: boolean }) => void;
  paint: (hue: number, level: number) => string;
  /** The ground colour of heaps, seen between the dots */
  deepPaper: string;
  shade: string;
  street: string;
}

/** A heap of dots that stands on y */
function heap({ pen, dots, rand, heaps, deepPaper, shade }: Street, x: number, y: number, w: number, h: number) {
  const tall = h * (0.55 + heaps * 0.5);
  const own = forkRand(rand);
  pen.disc(withAlpha(shade, 0.3), x + 0.03, y + 0.01, w * 1.08, 0.07);
  pen.form(deepPaper, (c) => {
    c.moveTo(x - w * 0.96, y);
    c.quadraticCurveTo(x - w * 0.6, y - tall * 0.9, x, y - tall * 0.92);
    c.quadraticCurveTo(x + w * 0.6, y - tall * 0.9, x + w * 0.96, y);
    c.quadraticCurveTo(x, y + 0.08, x - w * 0.96, y);
  }, 0);
  const all = dots(pen);
  const step = Math.max(all.size * 1.15, 2.6 / pen.pixel);
  for (let v = 0; v <= tall + 0.05; v += step) {
    const u = Math.min(1, v / tall);
    const half = w * (1 - u) ** 0.6 * (1 - u * 0.12) + 0.03;
    for (let k = -Math.floor(half / step); k * step <= half; k++) {
      const [a, b] = rolls(own, 2);
      all.add(own, x + (k + a - 0.5) * step, y + 0.045 - v + (b - 0.5) * step);
    }
  }
  all.lay(shade);
}

/** Dots in the air */
function burst({ pen, dots, rand }: Street, x: number, y: number, r: number, count: number, spread: number) {
  const own = forkRand(rand);
  const all = dots(pen);
  for (let i = 0; i < count; i++) {
    const [a, b] = rolls(own, 2);
    all.add(own, ...polar(r * (0.25 + 0.75 * Math.sqrt(a)), -Math.PI / 2 + (b - 0.5) * spread, x, y));
  }
  all.lay(null);
}

/** A broom from the hands to the ground */
function broom({ pen, look, paint }: Street, from: Dot, to: Dot, wide = 0.12) {
  const wood = paint(30, 0.42);
  pen.line(deep(look, wood, 0.7), 0.036, from, to);
  pen.line(wood, 0.022, from, to);
  pen.poly(paint(46, 0.62), [[to[0] - wide * 0.5, to[1] - 0.02], [to[0] + wide * 0.6, to[1] - 0.03], [to[0] + wide, to[1] + 0.09], [to[0] - wide * 0.7, to[1] + 0.09]]);
  if (pen.pixel > 80) for (const k of [-0.3, 0, 0.3, 0.6]) pen.line(deep(look, paint(46, 0.62), 0.4), 0.007, [to[0] + wide * k * 0.8, to[1]], [to[0] + wide * k, to[1] + 0.08]);
}

const partyHat = (color: string, trim: string) => (pen: Pen) => {
  pen.poly(color, [[-0.72, -0.62], [0.66, -0.7], [0.1, -2.2]]);
  for (const [x, y] of [[-0.2, -0.95], [0.25, -1.05], [0.05, -1.5]]) pen.disc(trim, x, y, 0.13);
  pen.ball(trim, 0.1, -2.2, 0.24);
};

const POSES = {
  sweep: { hip: [-0.03, -0.47], neck: [0.07, -0.77], hands: [[0.3, -0.62], [0.36, -0.46]], feet: [[-0.2, -0.04], [0.12, -0.03]], face: 1, mood: 'smile' },
  push: { hip: [-0.06, -0.46], neck: [0.09, -0.75], hands: [[0.33, -0.56], [0.36, -0.52]], feet: [[-0.26, -0.04], [0.08, -0.03]], face: 1, mood: 'puff' },
  throw: { hip: [0, -0.47], neck: [0, -0.79], hands: [[-0.25, -1.08], [0.25, -1.08]], feet: [[-0.12, -0.03], [0.12, -0.03]], face: 0, arms: [-1, 1], mood: 'laugh' },
  angel: { hip: [0, -0.47], neck: [0, -0.79], hands: [[-0.33, -0.86], [0.33, -0.86]], feet: [[-0.18, -0.03], [0.18, -0.03]], face: 0, arms: [-1, 1], mood: 'shut' },
  sit: { hip: [0, -0.3], neck: [-0.03, -0.62], hands: [[0.12, -0.36], [0.17, -0.42]], feet: [[0.26, -0.03], [0.31, -0.03]], face: 1, legs: [-1, -1], mood: 'sleep', nod: 0.4 },
  danceA: { hip: [0, -0.47], neck: [0.03, -0.79], hands: [[0.3, -0.66], [0.32, -0.94]], feet: [[-0.1, -0.03], [0.09, -0.03]], face: 1, mood: 'shut' },
  kneel: { hip: [-0.1, -0.24], neck: [0.07, -0.52], hands: [[0.27, -0.2], [0.31, -0.26]], feet: [[-0.13, -0.03], [0.06, -0.03]], face: 1, legs: [-1, -1], mood: 'smile' },
} satisfies Record<string, Pose>;

function pigeon(pen: Pen, look: Look, hat: string | null) {
  const grey = lerpColor(near(look, 220, 0.5), lerpColor(look.ink, look.pale, 0.55), 0.5);
  for (const x of [-0.05, 0.1]) pen.line(near(look, 6, 0.5), 0.05, [x, -0.2], [x, 0], [x + 0.12, 0]);
  pen.blob(grey, [[-0.95, -0.3], [-0.4, -0.62], [0.1, -0.68], [0.3, -0.98], [0.52, -1.02], [0.66, -0.84], [0.5, -0.4], [0.16, -0.16], [-0.3, -0.18]], 0.05);
  pen.blob(deep(look, grey, 0.3), [[-0.7, -0.34], [-0.2, -0.54], [0.12, -0.48], [-0.14, -0.26]], 0.04);
  pen.limb(near(look, 160, 0.48), [[0.24, -0.72], [0.56, -0.62]], [0.07, 0.07], 0);
  pen.poly(near(look, 40, 0.7), [[0.62, -0.88], [0.86, -0.78], [0.62, -0.74]], 0.04);
  pen.disc(look.ink, 0.5, -0.86, 0.05);
  if (hat) pen.poly(hat, [[0.22, -1], [0.62, -1.04], [0.44, -1.5]], 0.05);
}

/** One place in the street. The swept lane runs along y = 0, and things may lie up to 1.1 above it. */
const SCENES: readonly ((street: Street) => void)[] = [
  // A wave of paper before the broom
  (s) => {
    heap(s, 0.52, 0.06, 0.34, 0.5);
    s.person(-0.28, 0.06, 0.86, POSES.sweep, { work: true });
    broom(s, [-0.05, -0.58], [0.22, 0.02], 0.15);
  },
  // As in fresh snow
  (s) => {
    const { pen, street, deepPaper, shade } = s;
    pen.disc(deepPaper, 0, -0.36, 0.76, 0.52);
    const bed = s.dots(pen);
    const own = forkRand(s.rand);
    for (let i = 0; i < Math.min(700, 1.1 / (bed.size * bed.size)); i++) {
      const [a, b] = rolls(own, 2);
      bed.add(own, Math.cos(b * TAU) * Math.sqrt(a) * 0.78, -0.36 + Math.sin(b * TAU) * Math.sqrt(a) * 0.54);
    }
    bed.lay(shade);
    for (const side of [-1, 1]) for (const k of [0, 1, 2]) pen.limb(street, [[0, -0.52], [side * 0.36, -0.44 - k * 0.14]], [0.08, 0.11], 0);
    pen.facet(street, [0, -0.4], [-0.3, 0.12], [0.3, 0.12]);
    s.person(0, 0.1, 0.82, POSES.angel, { extra: { head: partyHat(s.paint(4, 0.46), s.paint(46, 0.8)) } });
  },
  // The rake has drawn a garden
  (s) => {
    const { pen, street, shade } = s;
    pen.disc(street, 0.12, -0.28, 0.72, 0.42);
    for (const [r, x] of [[0.62, 0.12], [0.5, 0.12], [0.38, 0.12]]) pen.stroke(withAlpha(shade, 0.55), 0.018, (c) => c.ellipse(x, -0.28, r, r * 0.57, 0, 0, TAU));
    heap(s, 0.16, -0.2, 0.17, 0.26);
    heap(s, -0.04, -0.34, 0.1, 0.16);
    s.person(-0.5, 0.1, 0.84, POSES.sweep, { hat: 'straw' });
    const wood = s.paint(30, 0.42);
    pen.line(wood, 0.024, [-0.34, -0.52], [0.14, 0.02]);
    pen.line(wood, 0.03, [0.06, 0.06], [0.24, -0.04]);
    for (let k = 0; k < 5; k++) pen.line(wood, 0.014, [0.07 + k * 0.04, 0.05 - k * 0.022], [0.09 + k * 0.04, 0.1 - k * 0.022]);
  },
  // The pigeon wears a paper hat
  (s) => {
    const { pen, look, paint } = s;
    heap(s, 0.3, -0.12, 0.42, 0.3);
    pen.at(0.26, -0.38, 0.4, (p) => pigeon(p, look, paint(4, 0.46)));
    pen.at(-0.32, 0.06, 0.32, (p) => pigeon(p, look, null));
    pen.at(-0.05, 0.12, 0.26, (p) => pigeon(p, look, paint(46, 0.8)), 0, true);
  },
  // Up with it once more
  (s) => {
    heap(s, 0.06, -0.08, 0.5, 0.26);
    s.person(0, 0.02, 0.72, POSES.throw, { child: true });
    burst(s, 0, -0.66, 0.62, 46, 3);
  },
  // Found under a heap: the trumpeter
  (s) => {
    const { pen, paint, look } = s;
    s.person(0.02, 0.02, 0.9, { ...POSES.sit, mood: 'sleep', hands: [[0.2, -0.48], [0.24, -0.5]] }, { extra: { head: partyHat(paint(212, 0.46), look.pale) } });
    heap(s, 0.04, 0.08, 0.56, 0.38);
    const brass = paint(46, 0.72);
    pen.limb(brass, [[0.16, -0.5], [0.52, -0.6]], [0.022, 0.03]);
    pen.poly(brass, [[0.5, -0.63], [0.74, -0.8], [0.8, -0.56], [0.52, -0.57]]);
    pen.stroke(brass, 0.028, (c) => c.ellipse(0.33, -0.5, 0.12, 0.05, -0.27, 0, TAU));
    for (const x of [-0.42, -0.3]) pen.limb(look.ink, [[x, 0.04], [x - 0.02, -0.08]], [0.045, 0.04]);
  },
  // The cart is full, and the dog is on top
  (s) => {
    const { pen, paint, look } = s;
    const red = paint(8, 0.46);
    heap(s, 0.34, -0.36, 0.38, 0.32);
    pen.poly(red, [[-0.08, -0.42], [0.76, -0.42], [0.66, -0.06], [0.04, -0.06]]);
    pen.line(light(look, red, 0.5), 0.02, [-0.02, -0.32], [0.7, -0.32]);
    pen.line(look.ink, 0.03, [-0.08, -0.4], [-0.26, -0.46]);
    for (const x of [0.14, 0.56]) {
      pen.ball(look.ink, x, 0, 0.11);
      pen.disc(paint(46, 0.75), x, 0, 0.05);
    }
    const coat = coatOf(look, 'dog', 0.5);
    pen.blob(coat.fur, [[0.2, -0.62], [0.24, -0.86], [0.42, -0.9], [0.5, -0.62]]);
    pen.at(0.38, -0.98, 0.13, (p) => drawBeast(p, 'dog', coat, 1, 'laugh'), 0, false, 0.08);
    s.person(-0.52, 0.08, 0.86, POSES.push, { work: true });
  },
  // Still asleep on the bench
  (s) => {
    const { pen, paint } = s;
    const wood = paint(28, 0.44);
    for (const x of [-0.42, 0.42]) pen.line(deep(s.look, wood, 0.6), 0.04, [x, 0.04], [x, -0.52]);
    for (const y of [-0.5, -0.38]) pen.box(wood, -0.52, y, 1.04, 0.08, 0.02);
    pen.box(wood, -0.54, -0.24, 1.08, 0.08, 0.02);
    s.person(-0.2, 0.04, 0.86, POSES.sit, { extra: { head: partyHat(paint(300, 0.44), paint(46, 0.8)) } });
    s.person(0.2, 0.04, 0.86, { ...POSES.sit, face: -1, hands: [[-0.12, -0.36], [-0.17, -0.42]], neck: [0.03, -0.62], feet: [[-0.26, -0.03], [-0.31, -0.03]], legs: [1, 1], nod: -0.4 }, {});
    burst(s, 0, -0.2, 0.44, 12, TAU);
  },
  // The sweeping machine
  (s) => {
    const { pen, paint, look } = s;
    const green = paint(150, 0.44);
    heap(s, 0.7, 0.08, 0.2, 0.26);
    pen.box(lerpColor(paint(212, 0.75), look.pale, 0.3), -0.02, -0.76, 0.42, 0.46, [0.05, 0.14, 0, 0]);
    s.person(0.13, -0.06, 0.62, { ...POSES.sit, mood: 'smile', nod: 0 }, { work: true, hat: 'cap' });
    pen.box(green, -0.52, -0.62, 0.52, 0.56, [0.12, 0.02, 0, 0.06]);
    pen.box(green, -0.52, -0.32, 0.98, 0.28, [0, 0.08, 0.05, 0.05]);
    pen.box(green, -0.04, -0.82, 0.48, 0.07, 0.03);
    pen.flat(look.pale, -0.46, -0.24, 0.8, 0.05);
    for (const x of [-0.32, 0.2]) {
      pen.ball(look.ink, x, 0.01, 0.12);
      pen.disc(look.pale, x, 0.01, 0.05);
    }
    pen.ball(paint(46, 0.72), 0.5, 0.05, 0.17, 0.065);
    for (let k = 0; k < 9; k++) pen.line(deep(look, paint(46, 0.72), 0.45), 0.01, [0.5, 0.05], polar(0.17, (k * TAU) / 9, 0.5, 0.05).map((v, i) => (i ? 0.05 + (v - 0.05) * 0.38 : v)) as unknown as Dot);
    pen.ball(paint(28, 0.62), -0.1, -0.88, 0.06, 0.05);
  },
  // One blows it all to the neighbour
  (s) => {
    const { pen, paint } = s;
    s.person(-0.44, 0.06, 0.86, { ...POSES.sweep, hands: [[-0.02, -0.5], [0.26, -0.5]], mood: 'smile' }, { work: true, extra: { back: (p) => p.box(paint(28, 0.56), -0.2, 0, 0.16, 0.26, 0.04) } });
    pen.limb(paint(28, 0.56), [[-0.36, -0.42], [-0.08, -0.36], [0.12, -0.26]], [0.045, 0.045, 0.06]);
    const own = forkRand(s.rand);
    const all = s.dots(pen);
    for (let i = 0; i < 80; i++) {
      const [a, b] = rolls(own, 2);
      const far = a ** 0.7;
      all.add(own, 0.16 + far * 0.75, -0.22 - Math.sin(far * 2.4) * 0.2 + (b - 0.5) * (0.12 + far * 0.62));
    }
    all.lay(null);
  },
  // A castle is made of it
  (s) => {
    const { pen, paint } = s;
    heap(s, 0.3, 0.02, 0.44, 0.42);
    pen.at(0.3, -0.36, 1, (p) => {
      p.box(paint(46, 0.78), -0.12, -0.2, 0.24, 0.22, 0.02);
      for (const x of [-0.11, -0.02, 0.07]) p.box(paint(46, 0.78), x, -0.26, 0.05, 0.07, 0);
      p.line(s.look.ink, 0.014, [0, -0.22], [0, -0.48]);
      p.poly(paint(4, 0.46), [[0, -0.48], [0.16, -0.42], [0, -0.36]]);
    });
    s.person(-0.36, 0.08, 0.7, POSES.kneel, { child: true });
    pen.poly(paint(212, 0.48), [[-0.1, -0.1], [0.06, -0.1], [0.03, 0.07], [-0.07, 0.07]]);
  },
  // The last dance
  (s) => {
    s.person(-0.17, 0.08, 0.86, POSES.danceA, { extra: { head: partyHat(s.paint(135, 0.46), s.look.pale) } });
    s.person(0.2, 0.08, 0.82, { ...POSES.danceA, face: -1, neck: [-0.03, -0.79], hands: [[-0.3, -0.66], [-0.32, -0.96]] });
    burst(s, 0, -0.9, 0.42, 14, 3);
  },
  // The cat likes it too
  (s) => {
    const { pen, look } = s;
    const coat = coatOf(look, 'cat', 0.5);
    pen.limb(coat.fur, [[-0.36, -0.1], [-0.52, -0.4], [-0.42, -0.6]], [0.05, 0.05, 0.03]);
    pen.at(0.02, -0.42, 0.21, (p) => drawBeast(p, 'cat', coat, 1, 'open'), 0.08, false, 0.07);
    heap(s, 0, 0.06, 0.5, 0.42);
    for (const x of [-0.1, 0.16]) pen.ball(coat.fur, x, -0.26, 0.055, 0.045);
    s.person(-0.66, 0.08, 0.66, { ...POSES.sweep, mood: 'laugh' }, { child: true });
  },
];

// scheme-mode: semantic
export const morningAfterConfetti: PatternGenerator = {
  name: 'morning-after-confetti',
  displayName: 'Morning After Confetti',
  description: 'The morning after the feast: sweepers clear lanes through seas of confetti, one guest lies in it as in snow, a rake has drawn a garden, a pigeon wears a paper hat, a boy throws it all up again, and a trumpeter is found in a heap.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const confettiSize = getParam(options, paramDefs, 'confettiSize');
    const heaps = getParam(options, paramDefs, 'heaps');
    const sweepers = getParam(options, paramDefs, 'sweepers');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.27, 46);
    const place = forkPlaces(rand);
    const [slideX, slideY, phase, leanRoll, firstTint] = rolls(place(0), 5);
    const deck = shuffled(SCENES, place(1));

    const street = lerpColor(ink, pale, night ? 0.13 : 0.86);
    const shade = lerpColor(ink, near(look, 260, 0.2), 0.3);
    const papers = single
      ? [0.3, 0.5, 0.68, 0.86, 1].map((t) => lerpColor(ink, pale, t))
      : [...look.brights.map((color) => toned(look, color, 0.52)), ...look.brights.slice(0, 3).map((color) => toned(look, color, 0.76)), pale];
    const deepPaper = lerpColor(ink, near(look, 260, 0.3), 0.5);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const size = Math.max(0.05 * confettiSize, 1.6 / unit);
    const dots = (own: Pen, scale = 1) => new Dots(own, papers, size * scale);
    const [across, down] = [1.86, 1.5];

    const lane = (x: number, row: number) => (row + 0.5 + (slideY - 0.5) * 0.5) * down + 0.42 + Math.sin(x * 0.95 + phase * TAU + row * 2.2) * 0.17 + x * (leanRoll - 0.5) * 0.06;
    // The whole street lies under paper. Between two lanes it has few colours, so that the bands read from afar.
    const quiet = (color: string, level: number) => lerpColor(toned(look, color, night ? level * 0.52 : level), lerpColor(ink, pale, night ? level * 0.5 : level), 0.18);
    const tints = single
      ? [0.62, 0.7, 0.78, 0.86].map((t) => lerpColor(ink, pale, night ? t * 0.55 : t))
      : look.brights.flatMap((color) => [quiet(color, 0.7), quiet(color, 0.82)]);
    const seaFloor = lerpColor(ink, single ? pale : quiet(look.brights[0], 0.6), night ? 0.35 : 0.62);
    pen.flat(seaFloor, -halfX, -halfY, halfX * 2, halfY * 2);
    const sea = new Dots(pen, tints, size);
    const step = size * 1.42;
    const seaAt = place(2);
    // Numbers for a tile that repeats far apart, so that a banner stays fast
    const jitter = Array.from({ length: 64 * 64 }, () => rolls(seaAt, 2));
    const colourAt = Array.from({ length: 997 }, () => seaAt());
    const [i0, j0] = [Math.floor(-halfX / step) - 1, Math.floor(-halfY / step) - 1];
    const main = Math.floor(firstTint * look.brights.length);
    const bands = Array.from({ length: look.brights.length }, (_, k) => {
      const [a, c] = [k, (k + 1) % look.brights.length];
      return single ? [[0, 1, 2], [1, 2, 3], [0, 2, 3]][k % 3] : [a * 2, a * 2 + 1, a * 2 + 1, c * 2 + 1];
    });
    for (let i = i0; i * step < halfX + step; i++) {
      const [flat, bend] = [lane(i * step, 0) - Math.sin(i * step * 0.95 + phase * TAU) * 0.17, i * step * 0.95 + phase * TAU];
      for (let j = j0; j * step < halfY + step; j++) {
        const [a, b] = jitter[wrap(i, 64) + wrap(j, 64) * 64];
        const y = (j + b) * step;
        let band = Math.floor((y - flat + 0.25) / down);
        if (y + 0.25 > flat + (band + 1) * down + Math.sin(bend + (band + 1) * 2.2) * 0.17) band++;
        else if (y + 0.25 < flat + band * down + Math.sin(bend + band * 2.2) * 0.17) band--;
        let k = wrap(i * 7 + j * 131, 997);
        sea.add(() => colourAt[(k = (k + 1) % 997)], (i + a) * step, y, bands[wrap(band + main, bands.length)]);
      }
    }
    sea.lay(withAlpha(shade, night ? 0.5 : 0.3));

    const rows: number[] = [];
    for (let row = Math.floor((-halfY - 1.4) / down) - 1; row * down < halfY + 1.6; row++) rows.push(row);
    // Bold lanes, with the stones of the street
    for (const row of rows) {
      const first = Math.floor(-halfX / 0.24) - 2;
      const points = Array.from({ length: Math.ceil((halfX * 2) / 0.24) + 6 }, (_, i): Dot => [(first + i) * 0.24, lane((first + i) * 0.24, row)]);
      const wide = 0.62 + sweepers * 0.2;
      const middle = 0.18 - wide * 0.5;
      const body = (c: Ctx, half: number) => {
        points.forEach(([x, y], i) => c.lineTo(x, y + middle - half - (wrap(first + i, 3) ? 0 : 0.045)));
        [...points].reverse().forEach(([x, y], i) => c.lineTo(x, y + middle + half + (wrap(first + points.length - 1 - i, 4) ? 0 : 0.04)));
        c.closePath();
      };
      pen.form(withAlpha(shade, 0.4), (c) => body(c, wide * 0.5 + 0.03), 0);
      pen.form(street, (c) => body(c, wide * 0.5), 0);
      if (unit > 60) pen.clip((c) => body(c, wide * 0.5), () => {
        const stone = lerpColor(street, ink, night ? 0.6 : 0.16);
        for (let i = 0; i < points.length - 1; i++) {
          const [x, y] = points[i];
          [-0.72, -0.52, -0.34, -0.17, 0].forEach((dy, k) => {
            pen.line(stone, 0.007, [x, y + dy], [points[i + 1][0], points[i + 1][1] + dy]);
            pen.line(stone, 0.007, [x + (k % 2) * 0.12, y + dy], [x + (k % 2) * 0.12 + 0.02, y + dy + 0.18]);
          });
        }
      });
      // Paper that came back
      const stray = dots(pen);
      for (const [x, y] of points) {
        const own = place(3, row, Math.round(x / 0.24));
        for (let k = 0; k < 5; k++) {
          const [a, b, c] = rolls(own, 3);
          if (k < 3) stray.add(own, x + a * 0.24, y + middle + (b < 0.5 ? -1 : 1) * (wide * 0.5 - 0.02 + c * 0.05));
          else if (c < 0.4) stray.add(own, x + a * 0.24, y + middle + (b - 0.5) * wide);
          else stray.add(own, x + a * 0.24, y + middle - wide * 0.5 - 0.03);
        }
      }
      stray.lay(shade);
    }

    for (const row of rows) {
      const shift = (slideX + wrap(row, 2) * 0.5) * across;
      for (let col = Math.floor((-halfX - shift) / across) - 1; col * across + shift < halfX + 1.1; col++) {
        const own = place(4, row, col);
        const [there, way, kind, dx, colour] = rolls(own, 5);
        const x = col * across + shift + (dx - 0.5) * 0.16;
        const y = lane(x, row);
        if (Math.abs(x) > halfX + 1.1 || y < -halfY - 0.35 || y > halfY + 1.3) continue;
        // Between the scenes: streamers, a cup, a tired balloon
        pen.at(x + across * 0.5, lane(x + across * 0.5, row) - 0.1, 0.85, (p) => {
          const color = papers[Math.floor(colour * papers.length)];
          if (kind < 0.5) {
            const curl = Array.from({ length: 22 }, (_, i): Dot => [-0.28 + i * 0.026 + Math.cos(i * 1.05) * 0.07, 0.02 + Math.sin(i * 1.05) * 0.09]);
            p.curve(shade, 0.062, curl);
            p.curve(distinct(color, [color, pale], 0), 0.04, curl);
          } else if (kind < 0.75) {
            p.curve(ink, 0.012, [[0, 0.02], [0.08, 0.12], [-0.02, 0.22]]);
            p.ball(near(look, 6, 0.5), 0, -0.1, 0.14, 0.15, 0.4);
            p.disc(withAlpha(pale, 0.6), -0.05, -0.16, 0.025, 0.04, 0.6);
          } else p.poly(near(look, 300, 0.46), [[-0.2, 0.08], [-0.06, -0.14], [0.2, 0.02]]);
        });
        if (there > sweepers) continue;
        const scene = deck[wrap(col + row * 4, deck.length)];
        const mirror = way < 0.5;
        pen.at(x, y, 1, (p) => {
          let number = 0;
          scene({
            pen: p, look, heaps, deepPaper, shade, street, rand: place(5, row, col), dots,
            paint: (hue, level) => near(look, hue, night ? Math.max(level, 0.4) : level),
            person: (px, py, tall, pose, { turn = 0, mirror: turned = false, child = false, hat = 'none', extra = {}, beast, work = false } = {}) => {
              const who = place(6, row, col, number++);
              let wear = wearOf(look, who, street, look.brights.map((color) => toned(look, color, night ? 0.6 : 0.4)));
              if (work) Object.assign(wear, { top: near(look, 28, 0.62), low: near(look, 28, 0.5), cloth: 3, trim: pale, legs: 'trousers', hat: hat === 'none' ? pick(['cap', 'bobble', 'none'] as const, who()) : hat, hatColor: near(look, 28, 0.62), sleeve: 0.95 });
              else wear.hat = hat;
              wear.child = child;
              if (child) wear.hair = distinct(wear.skin, [pick(look.hairs, who()), ...look.hairs, ink], 60);
              if (beast) wear = asBeast(look, wear, beast, who());
              p.disc(withAlpha(shade, 0.3), px + 0.02, py, tall * 0.22, tall * 0.05);
              p.at(px, py, tall, (body) => drawPerson(body, wear, pose, extra), turn, turned, 0.018);
            },
          });
        }, 0, mirror);
      }
    }
    ctx.restore();
  },
};
