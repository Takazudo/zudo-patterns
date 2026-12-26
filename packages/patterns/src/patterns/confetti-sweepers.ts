import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'confettiSize', label: 'Confetti Size', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'heaps', label: 'Heaps and Trails', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'crew', label: 'Crew', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Confetti ─────────

/** Evenly scattered numbers from 0 to 1 that need no luck of their own */
const scatter = (i: number, salt: number, step = 0.7548777) => (salt + i * step) % 1;

interface Street {
  look: Look;
  line: string;
  ground: string;
  joint: string;
  papers: readonly string[];
  cream: string;
  gold: string;
  steel: string;
  wood: string;
  red: string;
  blue: string;
  bird: string;
  /** Size of the paper, and how much of it lies around */
  dot: number;
  much: number;
}

/** Confetti is collected and then painted colour by colour */
class Paper {
  private readonly piles: [number, number, number, number, number][][];
  constructor(private readonly street: Street) {
    this.piles = street.papers.map(() => []);
  }
  /** Three sizes; flat on the ground or turning in the air */
  drop(x: number, y: number, i: number, salt: number, air = false, grow = 1) {
    const size = [0.028, 0.041, 0.057][i % 5 === 0 ? 2 : i % 2] * this.street.dot * grow;
    const squeeze = air ? 0.45 + scatter(i, salt, 0.317) * 0.55 : 0.72;
    this.piles[Math.floor(scatter(i, salt, 0.2360679) * this.piles.length)].push([x, y, size, size * squeeze, air ? scatter(i, salt, 0.419) * 3 : 0]);
  }
  paint(pen: Pen) {
    this.piles.forEach((pile, k) => {
      for (let from = 0; from < pile.length; from += 120) pen.form(this.street.papers[k], (c) => {
        for (const [x, y, rx, ry, turn] of pile.slice(from, from + 120)) {
          c.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
          c.ellipse(x, y, rx, ry, turn, 0, TAU);
        }
      }, 0);
    });
  }
}

/** A hill made of nothing but dots */
function heap(pen: Pen, s: Street, x: number, y: number, wide: number, high: number, salt: number) {
  const grow = 0.55 + s.much * 0.5;
  const [w, h] = [(wide / 2) * grow, high * grow];
  const outline = (t: number) => h * Math.max(0, 1 - Math.abs(t) ** 2.2) ** 0.8;
  pen.form(deep(s.look, s.papers[0], 0.45), (c) => {
    c.moveTo(x - w, y + 0.02);
    for (let i = 0; i <= 16; i++) c.lineTo(x - w + (i / 16) * w * 2, y - outline((i / 16) * 2 - 1));
    c.lineTo(x + w, y + 0.02);
    c.quadraticCurveTo(x, y + 0.09, x - w, y + 0.02);
  }, 0);
  const step = 0.062 * s.dot;
  const rows = Math.ceil(h / step) + 1;
  // From the top to the foot, so that every row lies on the one behind it
  for (let row = rows; row >= -1; row--) {
    const paper = new Paper(s);
    const level = row * step;
    const half = w * Math.max(0, 1 - Math.max(0, level / h) ** 1.25) ** 0.455 + (row < 1 ? 0.05 : 0);
    const n = Math.floor((half * 2) / (step * 1.22));
    for (let i = 0; i <= n; i++) {
      const k = i + row * 31 + 40;
      paper.drop(x - half + ((i + 0.3 + scatter(k, salt) * 0.4) / (n + 1)) * half * 2, y - level + (scatter(k, salt, 0.57) - 0.5) * step, k, salt, false, 1.16);
    }
    paper.paint(pen);
  }
}

/** Bands of dots that curl away from a broom */
function swirl(paper: Paper, s: Street, x: number, y: number, from: number, to: number, r0: number, r1: number, count: number, salt: number, flat = 0.5, air = false) {
  const n = Math.round((count * (0.35 + s.much * 0.75)) / s.dot);
  for (let i = 0; i < n; i++) {
    const t = (i + scatter(i, salt)) / n;
    const lane = scatter(i, salt, 0.57) - 0.5;
    const r = mix(r0, r1, t) + lane * 0.36 * (0.5 + t * 0.7);
    const a = mix(from, to, t);
    paper.drop(x + Math.cos(a) * r, y + Math.sin(a) * r * flat, i, salt, air);
  }
}

// ── The crew ─────────

const WORK = {
  sweep: { hip: [-0.02, -0.46], neck: [0.07, -0.76], hands: [[0.1, -0.74], [0.27, -0.5]], feet: [[-0.16, 0], [0.12, 0]], nod: 0.12 },
  push: { hip: [-0.06, -0.44], neck: [0.12, -0.71], hands: [[0.2, -0.64], [0.33, -0.46]], feet: [[-0.3, -0.02], [0.08, 0]], mood: 'puff' },
  dance: { hip: [0, -0.48], neck: [-0.05, -0.79], hands: [[0.2, -0.86], [0.24, -0.56]], feet: [[-0.2, -0.16], [0.05, 0]], mood: 'shut', nod: -0.12 },
  show: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.17, -0.5], [0.24, -0.98]], feet: [[-0.09, 0], [0.09, 0]], mood: 'open', nod: -0.2 },
  pull: { hip: [-0.14, -0.38], neck: [-0.22, -0.68], hands: [[0.12, -0.56], [0.14, -0.5]], feet: [[0.12, 0], [0.16, 0]], mood: 'puff', nod: -0.1 },
  wonder: { hip: [0, -0.46], neck: [0.05, -0.77], hands: [[0.17, -0.5], [0.11, -0.93]], feet: [[-0.09, 0], [0.09, 0]], mood: 'open', nod: 0.25 },
  lean: { hip: [0, -0.46], neck: [0.05, -0.77], hands: [[0.2, -0.72], [0.22, -0.74]], feet: [[-0.1, 0], [0.12, 0]], mood: 'smile', nod: 0.18 },
  hold: { hip: [-0.02, -0.44], neck: [-0.09, -0.74], hands: [[0.24, -0.72], [-0.02, -0.98]], feet: [[-0.2, 0], [0.13, 0]], mood: 'open', nod: -0.14 },
  shovel: { hip: [-0.03, -0.45], neck: [0.05, -0.76], hands: [[0.12, -0.54], [0.32, -0.62]], feet: [[-0.14, 0], [0.13, 0]] },
  barrow: { hip: [-0.02, -0.46], neck: [0.04, -0.77], hands: [[0.25, -0.44], [0.27, -0.42]], feet: [[-0.2, -0.04], [0.14, 0]] },
  kneel: { hip: [-0.05, -0.24], neck: [0.1, -0.5], hands: [[0.32, -0.12], [0.34, -0.3]], feet: [[-0.26, -0.02], [0.13, 0]], mood: 'puff', nod: 0.3 },
  drive: { hip: [0, -0.22], neck: [0.02, -0.53], hands: [[0.24, -0.4], [0.25, -0.38]], feet: [[0.2, -0.02], [0.22, 0]], mood: 'laugh' },
} satisfies Record<string, Pose>;

/** A broom whose brush stands at [x, y], seen from the hand */
const broom = (s: Street, x: number, y: number, top: Dot, color: string) => (pen: Pen) => {
  pen.line(s.line, 0.05, top, [x, y - 0.1]);
  pen.line(s.wood, 0.028, top, [x, y - 0.1]);
  pen.poly(color, [[x - 0.1, y - 0.07], [x + 0.12, y - 0.07], [x + 0.17, y + 0.03], [x - 0.13, y + 0.03]], 0.022);
  pen.stroke(deep(s.look, color, 0.4), 0.012, (c) => {
    for (let i = 0; i < 5; i++) {
      c.moveTo(x - 0.07 + i * 0.045, y - 0.05);
      c.lineTo(x - 0.09 + i * 0.056, y + 0.02);
    }
  });
  pen.box(s.wood, x - 0.12, y - 0.12, 0.26, 0.055, 0.015, 0.02);
};

interface Morning {
  pen: Pen;
  s: Street;
  salt: number;
  color: string;
  color2: string;
  /** Confetti under the people */
  floor: Paper;
  here: boolean;
  worker: (n: number, x: number, y: number, pose: Pose, extra?: Extras, mirror?: boolean) => void;
}

function sparrow(pen: Pen, s: Street, x: number, y: number, size: number, mirror: boolean, splash: boolean) {
  pen.at(x, y, size, (p) => {
    p.poly(deep(s.look, s.bird, 0.3), [[-0.5, -0.36], [-0.95, -0.52], [-0.92, -0.3], [-0.45, -0.14]], 0.06);
    p.ball(s.bird, 0, -0.3, 0.56, 0.36, 0, 0.06);
    p.disc(s.cream, 0.14, -0.18, 0.36, 0.18);
    p.ball(s.bird, 0.42, -0.62, 0.29, 0.27, 0, 0.06);
    p.disc(s.cream, 0.5, -0.54, 0.15, 0.13);
    p.poly(s.gold, [[0.68, -0.68], [0.92, -0.58], [0.68, -0.52]], 0.05);
    p.disc(s.line, 0.5, -0.69, 0.05);
    if (splash) for (const a of [-2.3, -1.7]) p.form(deep(s.look, s.bird, 0.24), (c) => c.ellipse(-0.16 + Math.cos(a) * 0.42, -0.42 + Math.sin(a) * 0.42, 0.42, 0.16, a, 0, TAU), 0.06);
    else p.form(deep(s.look, s.bird, 0.24), (c) => c.ellipse(-0.18, -0.34, 0.36, 0.18, 0.2, 0, TAU), 0.05);
  }, 0, mirror);
}

function partyHat(pen: Pen, s: Street, x: number, y: number, size: number, turn: number, color: string) {
  pen.at(x, y, size, (p) => {
    p.poly(color, [[-0.5, 0], [0, -1.2], [0.5, 0]], 0.08);
    for (const [dx, dy] of [[-0.14, -0.24], [0.16, -0.36], [0, -0.68]]) p.disc(s.cream, dx, dy, 0.1);
    p.ball(s.gold, 0, -1.22, 0.18, 0.18, 0, 0.07);
  }, turn);
}

type Scene = (m: Morning) => void;

/** Every scene stands around the middle of its place, about two people wide */
const SCENES: readonly Scene[] = [
  ({ pen, s, salt, color, floor, here, worker }) => {
    // Push
    swirl(floor, s, -0.32, -0.02, 2.0, 5.1, 0.3, 0.95, 90, salt);
    floor.paint(pen);
    heap(pen, s, 0.5, 0.08, 0.95, 0.5, salt);
    worker(0, -0.36, 0.06, WORK.push, { held: [null, broom(s, 0.3, 0.46, [-0.24, -0.33], color)] });
    if (!here) broom(s, 0, 0.1, [-0.4, -0.7], color)(pen);
  },
  ({ pen, s, salt, color, floor, worker }) => {
    // Whose shoe is this?
    swirl(floor, s, 0.15, 0.04, 0.4, 4.6, 0.42, 0.95, 80, salt);
    floor.paint(pen);
    heap(pen, s, -0.44, 0.1, 0.9, 0.42, salt);
    worker(0, 0.24, 0.1, WORK.show, { held: [broom(s, 0.0, 0.5, [0.02, -0.4], color), (p) => p.at(0.04, -0.02, 1, (q) => {
      q.form(s.red, (c) => {
        c.moveTo(-0.16, -0.12);
        c.quadraticCurveTo(-0.02, -0.1, 0.06, 0);
        c.quadraticCurveTo(0.2, 0.0, 0.22, 0.08);
        c.lineTo(0.02, 0.08);
        c.quadraticCurveTo(-0.08, -0.02, -0.12, -0.01);
        c.lineTo(-0.14, 0.09);
        c.lineTo(-0.17, 0.09);
        c.closePath();
      }, 0.024);
      q.disc(s.gold, 0.1, 0.03, 0.03);
    })] }, true);
  },
  ({ pen, s, salt, floor, worker }) => {
    // It still plays
    swirl(floor, s, -0.2, 0, 1.6, 4.4, 0.55, 0.95, 60, salt);
    floor.paint(pen);
    const brass = (color: string, wide: number) => {
      pen.line(color, wide, [-0.24, -0.5], [0.52, -0.22]);
      pen.line(color, wide, [-0.2, -0.6], [0.56, -0.32]);
      pen.arc(color, wide, -0.22, -0.55, 0.05, 1.9, 5.1);
    };
    brass(s.line, 0.062);
    brass(s.gold, 0.036);
    pen.form(s.gold, (c) => {
      c.moveTo(0.3, -0.45);
      c.quadraticCurveTo(0.52, -0.42, 0.5, -0.84);
      c.lineTo(0.92, -0.7);
      c.quadraticCurveTo(0.62, -0.42, 0.56, -0.24);
      c.closePath();
    }, 0.026);
    pen.ball(deep(s.look, s.gold, 0.4), 0.71, -0.77, 0.23, 0.07, 0.32, 0.03);
    heap(pen, s, 0.52, 0.1, 1.0, 0.44, salt);
    worker(0, -0.44, 0.08, WORK.pull);
  },
  ({ pen, s, salt, color, color2, floor, worker }) => {
    // The last guest
    swirl(floor, s, 0.3, 0.02, 3.0, 6.0, 0.5, 0.98, 70, salt);
    floor.paint(pen);
    heap(pen, s, 0.4, 0.05, 1.1, 0.4, salt);
    worker(2, 0.36, 0.34, { hip: [0, -0.3], neck: [0, -0.56], hands: [[-0.42, -0.5], [0.42, -0.42]], feet: [[-0.1, 0], [0.1, 0]], face: 0, mood: 'sleep', nod: 0.22, arms: [1, -1] }, { head: (p) => partyHat(p, s, 0, -0.85, 0.8, 0.1, color2) });
    heap(pen, s, 0.36, 0.2, 1.24, 0.36, (salt + 0.3) % 1);
    worker(0, -0.52, 0.14, WORK.wonder, { held: [broom(s, 0.03, 0.5, [0.0, -0.32], color), null] });
  },
  ({ pen, s, salt, color, color2, floor, worker }) => {
    // The machine with coloured brushes
    swirl(floor, s, 0.62, 0.05, 0.4, 5.6, 0.12, 0.5, 90, salt);
    swirl(floor, s, -0.9, 0.04, 2.4, 4.2, 0.2, 0.6, 30, salt);
    floor.paint(pen);
    pen.box(deep(s.look, color, 0.2), -0.72, -0.52, 0.72, 0.5, [0.16, 0.04, 0.06, 0.06], 0.03);
    pen.box(s.cream, -0.62, -0.42, 0.42, 0.16, 0.05, 0.022);
    for (let i = 0; i < 4; i++) pen.disc(s.papers[i % s.papers.length], -0.55 + i * 0.1, -0.34, 0.034);
    worker(0, 0.1, -0.1, WORK.drive);
    pen.form(color, (c) => {
      c.moveTo(-0.1, -0.02);
      c.lineTo(-0.1, -0.3);
      c.lineTo(0.3, -0.32);
      c.quadraticCurveTo(0.52, -0.28, 0.54, -0.02);
      c.closePath();
    }, 0.03);
    for (const x of [-0.06, 0.46]) {
      pen.line(s.line, 0.06, [x, -0.28], [x, -0.98]);
      pen.line(s.steel, 0.034, [x, -0.28], [x, -0.98]);
    }
    pen.box(color2, -0.16, -1.08, 0.74, 0.11, 0.05, 0.028);
    pen.ball(s.gold, 0.2, -1.12, 0.07, 0.06, 0, 0.022);
    pen.ball(s.gold, 0.47, -0.2, 0.055, 0.055, 0, 0.022);
    for (const x of [-0.5, 0.2]) {
      pen.ball(s.line, x, 0.0, 0.14, 0.14, 0, 0);
      pen.ball(s.steel, x, 0.0, 0.07, 0.07, 0, 0.02);
    }
    for (const [x, tones] of [[0.66, [s.red, s.gold, s.blue]], [-0.14, [s.blue, s.red, s.gold]]] as const) {
      tones.forEach((tone, i) => {
        const r = 0.24 - i * 0.07;
        pen.form(tone, (c) => {
          for (let k = 0; k <= 26; k++) c.lineTo(x + Math.cos((k / 26) * TAU) * (k % 2 ? r : r * 0.86), 0.1 + Math.sin((k / 26) * TAU) * (k % 2 ? r : r * 0.86) * 0.4);
        }, 0.018);
      });
    }
  },
  ({ pen, s, salt, color, floor, here, worker }) => {
    // Bath time
    swirl(floor, s, -0.4, 0.02, 5.6, 8.6, 0.6, 1.0, 50, salt);
    floor.paint(pen);
    for (const [x, y] of [[-0.02, -0.18], [0.62, -0.16]]) sparrow(pen, s, x, y, 0.24, x > 0.3, true);
    heap(pen, s, 0.3, 0.06, 1.05, 0.26, salt);
    sparrow(pen, s, 0.3, -0.12, 0.28, false, true);
    const splash = new Paper(s);
    for (let i = 0; i < 16; i++) splash.drop(0.3 + (scatter(i, salt) - 0.5) * 1.0, -0.4 - scatter(i, salt, 0.57) * 0.4, i, salt, true);
    splash.paint(pen);
    sparrow(pen, s, 0.02, 0.22, 0.2, false, false);
    sparrow(pen, s, 0.7, 0.2, 0.19, true, false);
    worker(0, -0.56, 0.08, WORK.lean, { held: [null, broom(s, 0.04, 0.72, [0, -0.04], color)] });
    if (!here) broom(s, -0.5, 0.12, [-0.7, -0.62], color)(pen);
  },
  ({ pen, s, salt, color, color2, floor, worker }) => {
    // And everything starts again
    swirl(floor, s, 0.34, 0.02, 0, 7, 0.1, 0.75, 70, salt, 0.34);
    floor.paint(pen);
    const wind = new Paper(s);
    const n = Math.round((110 * (0.35 + s.much * 0.75)) / s.dot);
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      const a = t * TAU * 3.2;
      const r = 0.1 + t * 0.44 + (scatter(i, salt) - 0.5) * 0.1;
      wind.drop(0.36 + Math.cos(a) * r + t * 0.1, 0.02 - t * 1.08 + Math.sin(a) * r * 0.26, i, salt, true);
    }
    wind.paint(pen);
    partyHat(pen, s, 0.5, -0.7, 0.2, 0.7, color2);
    worker(0, -0.5, 0.1, WORK.hold, { held: [broom(s, 0.2, 0.62, [-0.1, -0.2], color), null] });
  },
  ({ pen, s, salt, color, color2, floor, worker }) => {
    // Full to the brim
    swirl(floor, s, -0.1, 0.05, 1.8, 4.6, 0.6, 1.02, 60, salt);
    floor.paint(pen);
    heap(pen, s, 0.36, -0.34, 0.74, 0.36, salt);
    pen.poly(color2, [[-0.02, -0.38], [0.78, -0.42], [0.62, -0.08], [0.16, -0.08]], 0.03);
    pen.line(s.line, 0.05, [-0.28, -0.35], [0.1, -0.3]);
    pen.line(s.line, 0.05, [0.14, -0.1], [0.08, 0.1]);
    pen.ball(s.line, 0.66, 0.0, 0.12, 0.12, 0, 0);
    pen.ball(s.steel, 0.66, 0.0, 0.06, 0.06, 0, 0.02);
    worker(0, -0.54, 0.1, WORK.barrow);
    heap(pen, s, 0.92, 0.16, 0.42, 0.2, (salt + 0.5) % 1);
    void color;
  },
  ({ pen, s, salt, color, floor, here, worker }) => {
    // Nobody is looking
    for (const [r, k] of [[0.5, 70], [0.86, 90]]) swirl(floor, s, 0, 0.06, salt * 6, salt * 6 + TAU * 0.86, r, r + 0.12, k, salt, 0.42);
    floor.paint(pen);
    worker(0, -0.12, 0.08, WORK.dance, { held: [null, broom(s, 0.06, 0.52, [0.02, -0.52], color)] });
    if (!here) broom(s, 0, 0.1, [-0.2, -0.8], color)(pen);
  },
  ({ pen, s, salt, color, color2, floor, worker }) => {
    // Only this one is left
    swirl(floor, s, -0.3, 0.02, 1.4, 4.9, 0.4, 0.95, 80, salt);
    floor.paint(pen);
    worker(0, -0.16, 0.08, WORK.kneel, { held: [(p) => p.poly(color2, [[-0.06, 0.06], [0.14, 0.12], [0.24, 0.0], [0.04, -0.06]], 0.022), (p) => {
      p.line(s.wood, 0.05, [-0.04, -0.04], [0.1, 0.08]);
      p.poly(color, [[0.06, 0.08], [0.16, 0.04], [0.24, 0.18], [0.12, 0.2]], 0.02);
    }] });
    pen.ball(s.red, 0.52, 0.06, 0.09 * s.dot, 0.065 * s.dot, 0, 0.022);
    for (const a of [-2.3, -1.57, -0.84]) pen.line(s.line, 0.02, [0.52 + Math.cos(a) * 0.15, 0.02 + Math.sin(a) * 0.13], [0.52 + Math.cos(a) * 0.22, 0.02 + Math.sin(a) * 0.2]);
  },
];

/** What a party leaves behind */
function leftover(pen: Pen, s: Street, kind: number, color: string, turn: number) {
  if (kind === 0) {
    const curl = Array.from({ length: 26 }, (_, i): Dot => [-0.4 + i * 0.032 + Math.cos(i * 0.9) * 0.055, Math.sin(i * 0.9) * 0.06 + Math.sin(i * 0.2) * 0.08]);
    pen.curve(s.line, 0.052, curl);
    pen.curve(color, 0.034, curl);
  } else if (kind === 1) partyHat(pen, s, 0.05, 0, 0.24, 1.5 + turn * 0.5, color);
  else if (kind === 2) pen.at(0, 0, 1, (p) => {
    p.poly(color, [[-0.08, -0.2], [0.08, -0.2], [0.058, 0.02], [-0.058, 0.02]], 0.022);
    p.ball(s.cream, 0, -0.2, 0.08, 0.025, 0, 0.02);
    p.facet(s.cream, [-0.072, -0.13], [0.072, -0.13], [0.066, -0.07], [-0.066, -0.07]);
  }, turn < 0.5 ? 1.4 : -1.3);
  else {
    // A hat for better occasions
    pen.ball(color, 0, 0, 0.23, 0.08, 0, 0.024);
    pen.form(color, (c) => {
      c.moveTo(-0.13, -0.01);
      c.quadraticCurveTo(-0.14, -0.2, 0, -0.17);
      c.quadraticCurveTo(0.14, -0.2, 0.13, -0.01);
      c.quadraticCurveTo(0, 0.04, -0.13, -0.01);
    }, 0.024);
    pen.line(s.cream, 0.036, [-0.125, -0.035], [0, -0.01], [0.125, -0.035]);
  }
}

// scheme-mode: semantic — bg is the paving, foregrounds for confetti and overalls
export const confettiSweepers: PatternGenerator = {
  name: 'confetti-sweepers',
  displayName: 'Confetti Sweepers',
  description:
    'The morning after the great party. Sweepers push hills of confetti together and find a shoe, a trombone and one last guest. A street machine turns its coloured brushes, sparrows bathe in paper, and a gust of wind starts everything again.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const confettiSize = getParam(options, paramDefs, 'confettiSize');
    const heaps = getParam(options, paramDefs, 'heaps');
    const crew = getParam(options, paramDefs, 'crew');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.235, 68);
    const [slideX, slideY, first, slope, ...shuffle] = rolls(forkRand(rand), 4 + SCENES.length);
    const placeAt = forkPlaces(rand);
    const crewAt = forkPlaces(rand);
    const order = SCENES.map((_, i) => i).sort((a, b) => shuffle[a] - shuffle[b]);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.024);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.36, 1.52];
    const tone = (level: number) => toned(look, look.brights[0], level);
    const wash = (hue: number, level: number, plain: number) => (single ? tone(plain) : near(look, hue, level));
    const line = lerpColor(ink, night ? bg : pale, 0.04);
    const cream = lerpColor(pale, bg, night ? 0 : 0.02);
    const ground = night ? lerpColor(bg, single ? tone(0.3) : near(look, 230, 0.3), 0.4) : lerpColor(pale, single ? tone(0.7) : near(look, 36, 0.72), 0.13);
    const papers = single ? [tone(0.3), tone(0.46), tone(0.62), night ? cream : tone(0.2)] : [...look.brights.map((color) => toned(look, color, 0.56)), night ? cream : lerpColor(cream, bg, 0)];
    const street: Street = {
      look, line, ground, papers, cream,
      joint: lerpColor(ground, night ? pale : ink, 0.1),
      gold: wash(46, 0.74, 0.78),
      steel: lerpColor(ink, pale, 0.72),
      wood: wash(30, 0.6, 0.6),
      red: wash(4, 0.52, 0.4),
      blue: wash(210, 0.52, 0.56),
      bird: wash(26, 0.46, 0.42),
      dot: confettiSize,
      much: heaps,
    };
    const suits = single ? [tone(0.34), tone(0.5), tone(0.66)] : look.brights.map((color) => toned(look, color, 0.5));

    // Large slabs, swept clean
    pen.flat(ground, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const slab = 0.76;
    const tilt = (slope - 0.5) * 0.3;
    const offY = (slideY - 0.5) * 0.6 + 0.4;
    for (let r = Math.floor((-halfY - offY) / slab) - 1; r * slab + offY < halfY + 0.2; r++) {
      const y = r * slab + offY;
      pen.stroke(street.joint, 0.022, (c) => {
        c.moveTo(-halfX - 0.2, y);
        c.lineTo(halfX + 0.2, y);
      });
      const shift = wrap(r, 2) * 0.6 + slideX;
      pen.stroke(street.joint, 0.022, (c) => {
        for (let k = Math.floor((-halfX - 1) / 1.2) - 1; k * 1.2 + shift < halfX + 0.6; k++) {
          c.moveTo(k * 1.2 + shift, y);
          c.lineTo(k * 1.2 + shift + tilt, y + slab);
        }
      });
    }

    const [top, end] = [Math.floor((-halfY - offY - 0.8) / down), Math.ceil((halfY - offY + 1.3) / down)];
    const colsOf = (row: number) => {
      const offX = (slideX + (wrap(row, 2) ? 0.5 : 0)) * across;
      return { offX, from: Math.floor((-halfX - offX - 1.6) / across), to: Math.ceil((halfX - offX + 1.6) / across) };
    };
    // Rivers of paper run from place to place
    for (let row = top; row <= end; row++) {
      const { offX, from, to } = colsOf(row);
      const paper = new Paper(street);
      for (let col = from; col <= to; col++) {
        const [salt, bend] = rolls(placeAt(row, col, 1), 2);
        const n = Math.round((64 * (0.2 + heaps * 0.9)) / confettiSize);
        for (let i = 0; i < n; i++) {
          const t = i / n;
          const lane = scatter(i, salt) - 0.5;
          const x = offX + (col + t) * across;
          const wide = 0.1 + Math.sin(t * Math.PI) * 0.18;
          paper.drop(x, offY + row * down + 0.36 + Math.sin(t * TAU) * (0.12 + bend * 0.12) + lane * wide, i, salt);
        }
      }
      paper.paint(pen);
    }
    for (let row = top; row <= end; row++) {
      const { offX, from, to } = colsOf(row);
      const y = offY + row * down;
      for (let col = from; col <= to; col++) {
        const luck = rolls(placeAt(row, col, 2), 14);
        const x = offX + col * across;
        const people = crewAt(row, col);
        const crewRands = [0, 1, 2].map(() => ({ own: forkRand(people), age: rolls(people, 3) }));
        for (const [i, dx] of [-0.42, 0.44].entries()) {
          pen.at(x + dx * across + (luck[i] - 0.5) * 0.2, y + 0.5 + (luck[2 + i] - 0.5) * 0.14, 1, (p) => leftover(p, street, Math.floor(luck[4 + i] * 4), pick(papers.slice(0, -1), luck[6 + i]), luck[8 + i]), (luck[8 + i] - 0.5) * 0.7);
        }
        const kind = order[wrap(col + row * 3 + Math.floor(first * SCENES.length), SCENES.length)];
        const n = Math.floor(luck[10] * suits.length);
        const here = luck[11] < crew;
        pen.at(x, y, 1, (p) => SCENES[kind]({
          pen: p, s: street, salt: luck[12], here,
          color: suits[wrap(n + 1, suits.length)],
          color2: suits[wrap(n + 2, suits.length)],
          floor: new Paper(street),
          worker: (k, wx, wy, pose, extra = {}, mirror = false) => {
            if (!here) return;
            const { own, age } = crewRands[k];
            const wear = wearOf(look, own, ground);
            if (k < 2) {
              const suit = distinct(wear.skin, suits.map((_, i) => suits[wrap(n + i, suits.length)]), 80);
              Object.assign(wear, { top: suit, low: suit, trim: distinct(suit, [street.gold, cream], 80), cloth: 3, legs: 'trousers', sleeve: 0.95, hat: age[0] < 0.55 ? 'cap' : age[0] < 0.7 ? 'scarf' : 'none', hatColor: distinct(suit, [street.gold, cream, ...suits], 80) });
              if (age[1] < 0.3) Object.assign(wear, { hair: lerpColor(ink, pale, 0.76), style: age[2] < 0.5 ? 6 : 2 });
            }
            p.at(wx, wy, 1, (q) => drawPerson(q, wear, pose, extra), 0, mirror, 0.024);
          },
        }), 0, luck[13] < 0.5);
      }
    }
    ctx.restore();
  },
};
