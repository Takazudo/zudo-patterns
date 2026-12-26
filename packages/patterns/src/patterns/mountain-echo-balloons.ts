import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'echoSize', label: 'Echo Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'answers', label: 'Answers', min: 0.25, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'peaks', label: 'Peaks', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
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

/** A pigeon, a sparrow or a gull: about one unit long */
function drawBird(pen: Pen, body: string, wing: string, beak: string, pecks = false) {
  const { look } = pen;
  for (const x of [-0.04, 0.1]) pen.line(beak, 0.035, [x, -0.18], [x + 0.02, 0]);
  pen.blob(body, [[-0.72, -0.32], [-0.3, -0.52], [0.1, -0.6], [0.34, -0.5], [0.36, -0.28], [0.1, -0.13], [-0.26, -0.16]]);
  const [hx, hy] = pecks ? [0.5, -0.2] : [0.32, -0.7];
  pen.limb(body, [[0.2, -0.42], [hx, hy]], [0.17, 0.14]);
  pen.facet(beak, [hx + 0.1, hy - 0.07], [hx + (pecks ? 0.22 : 0.32), hy + (pecks ? 0.16 : 0.02)], [hx + 0.08, hy + 0.08]);
  pen.disc(look.ink, hx + 0.04, hy - 0.03, 0.032);
  pen.blob(wing, [[-0.62, -0.3], [-0.2, -0.5], [0.16, -0.44], [0.08, -0.26], [-0.24, -0.22]]);
}

function drawSheep(pen: Pen, wool: string, face: string, grazes = false) {
  const { look } = pen;
  for (const x of [-0.26, -0.12, 0.14, 0.27]) pen.limb(face, [[x, -0.26], [x + 0.01, 0]], [0.045, 0.035]);
  pen.form(wool, (c) => {
    const puffs = 11;
    for (let i = 0; i < puffs; i++) {
      const a = (i / puffs) * TAU;
      c.moveTo(Math.cos(a) * 0.36 + 0.15, -0.48 + Math.sin(a) * 0.2);
      c.arc(Math.cos(a) * 0.36, -0.48 + Math.sin(a) * 0.2, 0.15, 0, TAU);
    }
  });
  pen.disc(wool, 0, -0.48, 0.42, 0.26);
  for (const [x, y] of [[-0.2, -0.5], [0.05, -0.58], [0.0, -0.38]]) pen.arc(deep(look, wool, 0.22), 0.025, x, y, 0.08, 0.4, 3);
  const [hx, hy] = grazes ? [0.56, -0.2] : [0.5, -0.66];
  pen.at(hx, hy, 1, (h) => {
    h.limb(face, [[-0.02, -0.06], [-0.16, -0.04]], [0.04, 0.03]);
    h.blob(face, [[-0.1, -0.13], [0.06, -0.14], [0.22, 0.04], [0.16, 0.13], [0, 0.12], [-0.12, 0.02]]);
    h.disc(distinct(face, [look.pale, look.ink], 90), 0.05, -0.03, 0.022, 0.028);
    h.ball(wool, -0.06, -0.14, 0.11, 0.08);
  }, grazes ? 0.9 : 0);
}

function drawCow(pen: Pen, hide: string, patch: string, nose: string) {
  const { look } = pen;
  const horn = light(look, patch, 0.6);
  for (const x of [-0.34, 0.24]) pen.limb(deep(look, hide, 0.24), [[x, -0.32], [x - 0.02, 0]], [0.07, 0.05]);
  pen.curve(deep(look, hide, 0.4), 0.03, [[-0.5, -0.62], [-0.6, -0.5], [-0.58, -0.3]]);
  pen.ball(patch, -0.58, -0.26, 0.04, 0.07);
  const body: readonly Dot[] = [[-0.52, -0.66], [-0.2, -0.7], [0.2, -0.7], [0.44, -0.72], [0.46, -0.36], [0.2, -0.24], [-0.24, -0.22], [-0.5, -0.32]];
  pen.ball(nose, -0.22, -0.22, 0.1, 0.07);
  pen.blob(hide, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.disc(patch, -0.26, -0.62, 0.17, 0.14, 0.3);
    pen.disc(patch, 0.12, -0.4, 0.15, 0.12, -0.4);
    pen.disc(patch, 0.36, -0.74, 0.14, 0.12);
  });
  for (const x of [-0.42, 0.34]) pen.limb(hide, [[x, -0.34], [x, 0]], [0.08, 0.052]);
  pen.at(0.56, -0.78, 1, (h) => {
    for (const side of [-1, 1]) h.curve(horn, 0.05, [[side * 0.09, -0.12], [side * 0.18, -0.2], [side * 0.15, -0.3]]);
    for (const side of [-1, 1]) h.limb(patch, [[side * 0.1, -0.08], [side * 0.26, -0.06]], [0.045, 0.03]);
    h.blob(hide, [[-0.14, -0.14], [0, -0.18], [0.14, -0.14], [0.14, 0.1], [0.12, 0.2], [-0.12, 0.2], [-0.14, 0.1]]);
    h.ball(nose, 0, 0.16, 0.15, 0.1);
    for (const side of [-1, 1]) {
      h.disc(look.ink, side * 0.07, -0.02, 0.024, 0.034);
      h.disc(deep(look, nose, 0.5), side * 0.06, 0.16, 0.02, 0.026);
    }
  });
}

// ── What the echo says. Every thing fits a circle with a radius of 0.7. ─────────

interface Colors {
  look: Look;
  line: string;
  gold: string;
  red: string;
  leaf: string;
  blue: string;
  wood: string;
  steel: string;
  pink: string;
}
interface Thing {
  draw: (pen: Pen, colors: Colors) => void;
  /** Where a hat sits, and its size */
  crown: readonly [number, number, number];
}

const goat = (pen: Pen, { look, line, steel, wood }: Colors, coat: string) => {
  for (const x of [-0.26, 0.24]) pen.limb(deep(look, coat, 0.2), [[x, -0.3], [x - 0.02, 0]], [0.06, 0.045]);
  pen.blob(coat, [[-0.5, -0.62], [-0.16, -0.62], [0.24, -0.66], [0.36, -0.42], [0.18, -0.26], [-0.3, -0.24], [-0.46, -0.36]]);
  pen.limb(coat, [[-0.44, -0.56], [-0.58, -0.74]], [0.05, 0.03]);
  for (const x of [-0.34, 0.16]) pen.limb(coat, [[x, -0.32], [x + 0.02, 0]], [0.065, 0.05]);
  for (const s of [0, 0.1]) pen.limb(wood, [[0.36 - s, -0.92], [0.22 - s, -1.18], [0.02 - s, -1.16]], [0.045, 0.035, 0.015]);
  pen.limb(coat, [[0.22, -0.52], [0.42, -0.84]], [0.13, 0.13]);
  pen.limb(coat, [[0.42, -0.84], [0.64, -0.72]], [0.13, 0.075]);
  pen.poly(steel, [[0.56, -0.66], [0.68, -0.66], [0.6, -0.44]]);
  pen.disc(line, 0.48, -0.86, 0.03, 0.036);
  pen.blob(deep(look, coat, 0.2), [[0.32, -0.92], [0.16, -0.94], [0.12, -0.84], [0.3, -0.82]]);
};

const THINGS = {
  flower: {
    draw: (pen, { leaf, red, gold }) => {
      pen.line(leaf, 0.09, [0, 0], [0.04, 0.62]);
      pen.blob(leaf, [[0.04, 0.44], [0.3, 0.22], [0.38, 0.34], [0.16, 0.5]]);
      for (let i = 0; i < 7; i++) pen.ball(red, ...polar(0.28, i * 0.9, 0, -0.18), 0.17);
      pen.ball(gold, 0, -0.18, 0.18);
    },
    crown: [0, -0.46, 0.8],
  },
  goat: { draw: (pen, colors) => pen.at(-0.02, 0.56, 1, (p) => goat(p, colors, colors.look.pale)), crown: [0.4, -0.36, 0.62] },
  goatFlower: {
    draw: (pen, colors) => {
      pen.at(-0.08, 0.56, 1, (p) => goat(p, colors, colors.look.pale));
      pen.line(colors.leaf, 0.06, [0.52, -0.12], [0.68, -0.3]);
      for (let i = 0; i < 5; i++) pen.disc(colors.red, ...polar(0.09, i * 1.26, 0.7, -0.36), 0.075);
      pen.disc(colors.gold, 0.7, -0.36, 0.06);
    },
    crown: [0.34, -0.36, 0.62],
  },
  bell: {
    draw: (pen, { gold, line, red }) => {
      pen.arc(line, 0.09, 0, -0.52, 0.12, Math.PI, TAU);
      pen.ball(line, 0, 0.46, 0.13);
      pen.form(gold, (c) => {
        c.moveTo(-0.52, 0.4);
        c.quadraticCurveTo(-0.32, 0.2, -0.3, -0.2);
        c.bezierCurveTo(-0.28, -0.62, 0.28, -0.62, 0.3, -0.2);
        c.quadraticCurveTo(0.32, 0.2, 0.52, 0.4);
        c.closePath();
      });
      pen.line(red, 0.08, [-0.32, 0.12], [0.32, 0.12]);
    },
    crown: [0, -0.56, 0.7],
  },
  cow: {
    draw: (pen, { look, line, pink, gold }) => {
      pen.at(-0.06, 0.52, 1.05, (p) => drawCow(p, look.pale, distinct(look.pale, [line], 90), pink));
      pen.ball(gold, 0.42, 0.08, 0.09, 0.1);
    },
    crown: [0.46, -0.42, 0.66],
  },
  egg: {
    draw: (pen, { look, gold, line }) => {
      pen.blob(look.pale, [[-0.56, 0], [-0.34, -0.42], [0.08, -0.36], [0.46, -0.44], [0.6, 0], [0.34, 0.36], [0, 0.32], [-0.34, 0.48]]);
      pen.ball(gold, 0.02, -0.02, 0.25);
      pen.arc(look.pale, 0.06, 0.02, -0.02, 0.15, 3.4, 4.5);
      pen.arc(line, 0.05, 0.02, 0.0, 0.12, 0.4, 2.7);
    },
    crown: [0, -0.4, 0.7],
  },
  sun: {
    draw: (pen, { gold, line, red }) => {
      for (let i = 0; i < 10; i++) pen.facet(red, polar(0.44, i * 0.628 - 0.16), polar(0.44, i * 0.628 + 0.16), polar(0.7, i * 0.628));
      pen.ball(gold, 0, 0, 0.42);
      for (const s of [-1, 1]) pen.disc(line, s * 0.14, -0.06, 0.045, 0.06);
      pen.arc(line, 0.05, 0, 0.04, 0.16, 0.3, Math.PI - 0.3);
    },
    crown: [0, -0.36, 0.8],
  },
  chick: {
    draw: (pen, { gold, red, line, look }) => {
      for (const x of [-0.12, 0.1]) pen.line(red, 0.06, [x, 0.4], [x, 0.62], [x + 0.1, 0.62]);
      pen.blob(gold, [[-0.5, 0], [-0.2, 0.02], [0, -0.1], [0.36, 0.02], [0.38, 0.32], [0, 0.48], [-0.34, 0.34]]);
      pen.ball(gold, 0.18, -0.24, 0.28);
      pen.facet(red, [0.42, -0.32], [0.68, -0.2], [0.42, -0.12]);
      pen.disc(line, 0.26, -0.3, 0.045, 0.055);
      pen.blob(deep(look, gold, 0.16), [[-0.3, 0.12], [0, 0.1], [0.1, 0.24], [-0.1, 0.34]], 0);
    },
    crown: [0.16, -0.46, 0.62],
  },
  cheese: {
    draw: (pen, { gold, look }) => {
      pen.poly(light(look, gold, 0.3), [[-0.6, -0.04], [0.26, -0.44], [0.6, -0.04]]);
      pen.poly(gold, [[-0.6, -0.04], [0.6, -0.04], [0.6, 0.42], [-0.6, 0.42]]);
      for (const [x, y, r] of [[-0.3, 0.2, 0.12], [0.1, 0.1, 0.08], [0.34, 0.24, 0.13], [0, 0.32, 0.06]]) pen.disc(deep(look, gold, 0.3), x, y, r, r * 0.86);
    },
    crown: [0.26, -0.38, 0.6],
  },
  moon: {
    draw: (pen, { gold, look, line }) => {
      pen.form(gold, (c) => {
        c.arc(0.06, 0, 0.6, 0.9, TAU - 0.9);
        c.quadraticCurveTo(-0.1, 0, 0.433, 0.47);
        c.closePath();
      });
      for (const [x, y, r] of [[-0.34, -0.1, 0.08], [-0.2, 0.26, 0.1], [-0.08, -0.38, 0.07]]) pen.disc(deep(look, gold, 0.26), x, y, r);
      pen.arc(line, 0.05, -0.1, -0.02, 0.07, 0.2, 2.9);
    },
    crown: [0.0, -0.56, 0.56],
  },
  mouse: {
    draw: (pen, { steel, pink, line, gold }) => {
      pen.curve(pink, 0.07, [[-0.4, 0.34], [-0.66, 0.3], [-0.6, 0.02], [-0.72, -0.12]]);
      pen.blob(steel, [[-0.46, 0.42], [-0.44, 0.1], [-0.1, -0.14], [0.3, 0.02], [0.4, 0.42]]);
      pen.ball(steel, 0.02, -0.28, 0.2);
      pen.disc(pink, 0.02, -0.28, 0.11);
      pen.blob(steel, [[0, -0.1], [0.24, -0.28], [0.46, -0.14], [0.68, 0.04], [0.4, 0.14], [0.1, 0.14]]);
      pen.ball(line, 0.67, 0.03, 0.05);
      pen.disc(line, 0.38, -0.08, 0.04, 0.05);
      pen.poly(gold, [[0.36, 0.2], [0.66, 0.16], [0.62, 0.38], [0.36, 0.4]]);
    },
    crown: [0.22, -0.28, 0.52],
  },
  fish: {
    draw: (pen, { blue, look, line }) => {
      pen.poly(deep(look, blue, 0.2), [[-0.32, 0], [-0.68, -0.32], [-0.62, 0.34]]);
      pen.blob(blue, [[-0.4, 0], [-0.06, -0.34], [0.36, -0.28], [0.64, 0], [0.36, 0.28], [-0.06, 0.32]]);
      pen.disc(look.pale, 0.36, -0.08, 0.09);
      pen.disc(line, 0.38, -0.08, 0.045);
      for (const x of [-0.12, 0.06]) pen.arc(light(look, blue, 0.6), 0.05, x, 0, 0.16, -1, 1);
    },
    crown: [0.26, -0.28, 0.66],
  },
  boot: {
    draw: (pen, { wood, look, red, line }) => {
      pen.form(wood, (c) => {
        c.moveTo(-0.36, -0.52);
        c.lineTo(0.12, -0.52);
        c.lineTo(0.12, -0.02);
        c.quadraticCurveTo(0.6, 0.02, 0.6, 0.38);
        c.lineTo(-0.38, 0.38);
        c.closePath();
      });
      pen.box(line, -0.4, 0.36, 1.02, 0.13, 0.04, 0);
      pen.box(light(look, wood, 0.4), -0.42, -0.62, 0.6, 0.18, 0.06);
      for (const y of [-0.3, -0.14, 0.02]) pen.line(red, 0.06, [-0.04, y], [0.16, y + 0.03]);
    },
    crown: [-0.12, -0.6, 0.74],
  },
  bootFish: {
    draw: (pen, colors) => {
      pen.at(-0.12, -0.34, 0.6, (p) => THINGS.fish.draw(p, colors), -1.2);
      pen.at(0, 0.1, 0.94, (p) => THINGS.boot.draw(p, colors));
    },
    crown: [0.02, -0.78, 0.5],
  },
  apple: {
    draw: (pen, { red, leaf, wood, look }) => {
      pen.line(wood, 0.08, [0, -0.3], [0.06, -0.58]);
      pen.blob(leaf, [[0.06, -0.46], [0.3, -0.66], [0.42, -0.5], [0.2, -0.4]]);
      pen.blob(red, [[0, -0.32], [0.34, -0.42], [0.56, -0.08], [0.34, 0.46], [0, 0.4], [-0.34, 0.46], [-0.56, -0.08], [-0.34, -0.42]]);
      pen.arc(light(look, red, 0.6), 0.07, -0.12, 0, 0.3, 3, 4.1);
    },
    crown: [0, -0.4, 0.7],
  },
  worm: {
    draw: (pen, colors) => {
      THINGS.apple.draw(pen, colors);
      const { leaf, line, look } = colors;
      pen.disc(line, 0.2, 0.06, 0.13, 0.1);
      pen.limb(light(look, leaf, 0.35), [[0.2, 0.06], [0.36, -0.12], [0.5, 0.06], [0.62, -0.18]], [0.08, 0.085, 0.085, 0.1]);
      pen.disc(line, 0.65, -0.2, 0.03);
    },
    crown: [0.62, -0.26, 0.4],
  },
  bird: {
    draw: (pen, { blue, look, gold }) => pen.at(0.08, 0.42, 1, (p) => drawBird(p, blue, deep(look, blue, 0.22), gold)),
    crown: [0.4, -0.38, 0.6],
  },
  star: {
    draw: (pen, { gold }) => pen.poly(gold, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.3 : 0.68, i * 0.628 - Math.PI / 2))),
    crown: [0, -0.56, 0.6],
  },
  starfish: {
    draw: (pen, { red, line, look }) => {
      pen.blob(red, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.3 : 0.68, i * 0.628 - Math.PI / 2 + 0.1)));
      for (let i = 0; i < 5; i++) pen.disc(light(look, red, 0.6), ...polar(0.42, i * 1.257 - Math.PI / 2 + 0.1), 0.05);
      for (const s of [-1, 1]) pen.disc(line, s * 0.12, -0.04, 0.045, 0.06);
      pen.arc(line, 0.05, 0, 0.06, 0.12, 0.3, 2.8);
    },
    crown: [0.06, -0.56, 0.6],
  },
  sheep: { draw: (pen, { look, line }) => pen.at(-0.04, 0.5, 1, (p) => drawSheep(p, look.pale, distinct(look.pale, [line], 90))), crown: [0.44, -0.28, 0.54] },
  cloud: {
    draw: (pen, { look, blue }) => {
      pen.form(light(look, blue, 0.55), (c) => {
        for (const [x, y, r] of [[-0.36, 0.06, 0.24], [-0.1, -0.14, 0.32], [0.24, -0.06, 0.28], [0.44, 0.12, 0.18]]) {
          c.moveTo(x + r, y);
          c.arc(x, y, r, 0, TAU);
        }
        c.roundRect(-0.5, 0.02, 1.06, 0.28, 0.14);
      });
      for (const x of [-0.3, 0, 0.3]) pen.line(blue, 0.07, [x, 0.4], [x - 0.08, 0.6]);
    },
    crown: [-0.06, -0.38, 0.7],
  },
  cat: { draw: (pen, { gold, line }) => pen.at(0.02, 0.58, 1, (p) => drawCat(p, gold, line, 'sit')), crown: [0.12, -0.52, 0.56] },
  teapot: {
    draw: (pen, { red, look, line }) => {
      pen.arc(line, 0.16, -0.46, 0.06, 0.2, 1.4, 5);
      pen.arc(red, 0.1, -0.46, 0.06, 0.2, 1.4, 5);
      pen.limb(red, [[0.34, 0.16], [0.52, 0], [0.66, -0.24]], [0.12, 0.08, 0.06]);
      pen.ball(red, 0, 0.08, 0.46, 0.38);
      pen.ball(light(look, red, 0.4), 0, -0.28, 0.26, 0.09);
      pen.ball(line, 0, -0.4, 0.07);
      for (const x of [-0.2, 0, 0.2]) pen.disc(look.pale, x, 0.1, 0.055);
    },
    crown: [0, -0.4, 0.6],
  },
} satisfies Record<string, Thing>;
type Word = readonly [thing: keyof typeof THINGS, hat: boolean, loud: boolean];

/** What was called, and what the mountains made of it */
const TALKS: readonly (readonly Word[])[] = [
  [['flower', false, false], ['flower', true, false], ['goatFlower', false, false], ['goat', true, true]],
  [['bell', false, false], ['bell', false, true], ['cow', false, false], ['cow', true, false]],
  [['egg', false, false], ['sun', false, true], ['chick', false, false], ['chick', true, false]],
  [['cheese', false, false], ['moon', false, false], ['mouse', false, true], ['mouse', true, false]],
  [['fish', false, false], ['fish', true, true], ['boot', false, false], ['bootFish', false, false]],
  [['apple', false, false], ['worm', false, false], ['worm', true, false], ['bird', false, true]],
  [['star', false, true], ['starfish', false, false], ['starfish', true, false], ['fish', false, false]],
  [['cloud', false, false], ['sheep', false, false], ['sheep', true, false], ['goat', false, true]],
  [['teapot', false, true], ['teapot', true, false], ['cat', false, false], ['cat', true, false]],
];

function alpineHat(pen: Pen, color: string, feather: string) {
  const { look } = pen;
  pen.limb(feather, [[0.24, -0.22], [0.5, -0.62]], [0.05, 0.03]);
  pen.form(color, (c) => {
    c.moveTo(-0.32, -0.04);
    c.lineTo(-0.2, -0.46);
    c.quadraticCurveTo(0, -0.3, 0.16, -0.46);
    c.lineTo(0.32, -0.04);
    c.closePath();
  });
  pen.line(light(look, color, 0.6), 0.07, [-0.28, -0.1], [0.28, -0.1]);
  pen.ball(color, 0, 0, 0.5, 0.09);
}

function balloon(pen: Pen, [thing, hat, loud]: Word, fill: string, tail: number, reach: number, colors: Colors, mirror: boolean) {
  const { ctx } = pen;
  const trace = (c: Ctx) => {
    if (loud) for (let i = 0; i < 26; i++) c.lineTo(...polar(i % 2 ? 0.98 : 1.24 + ((i * 7) % 5) * 0.03, (i / 26) * TAU));
    else c.ellipse(0, 0, 1.06, 0.98, 0, 0, TAU);
    c.closePath();
  };
  const [a, b] = [polar(0.86, tail - 0.24), polar(0.86, tail + 0.2)];
  const tip = polar(reach, tail);
  const spike = (c: Ctx) => {
    c.moveTo(...a);
    c.quadraticCurveTo(...polar(1.14, tail - 0.02), ...tip);
    c.quadraticCurveTo(...polar(1.2, tail + 0.12), ...b);
    c.closePath();
  };
  pen.stroke(colors.line, 0.13, (c) => {
    trace(c);
    spike(c);
  });
  ctx.fillStyle = fill;
  ctx.beginPath();
  trace(ctx);
  spike(ctx);
  ctx.fill('nonzero');
  pen.at(0, 0.02, 1.12, (p) => {
    const { draw, crown }: Thing = THINGS[thing];
    draw(p, colors);
    if (hat) p.at(crown[0], crown[1], crown[2], (h) => alpineHat(h, colors.leaf, colors.red), 0.1);
  }, 0, mirror, 0.05);
}

// ── The mountains ─────────

function mountain(pen: Pen, high: number, wide: readonly [number, number], rock: string, snow: string, jag: readonly number[]) {
  const { look } = pen;
  const [left, right] = wide;
  // Ridges with a few steps; the middle one parts light from shade
  const ridge = (to: number, k: number): Dot[] => [0.18, 0.42, 0.7, 1].map((t, i) => [to * (t + (i < 3 ? (jag[(k + i) % jag.length] - 0.5) * 0.12 : 0)), -high * (1 - t) + (i < 3 ? (jag[(k + i + 3) % jag.length] - 0.5) * 0.08 : 0)]);
  const [west, east] = [ridge(-left, 0), ridge(right, 4)];
  const shade: Dot[] = [[0, -high], [0.06, -high * 0.8], [-0.05, -high * 0.62], [0.12, -high * 0.4], [0.02, -high * 0.2], [0.2, 0]];
  pen.poly(rock, [[0, -high], ...east, ...[...west].reverse()], 0.022);
  pen.facet(deep(look, rock, 0.24), ...shade, ...[...east].reverse());
  // Snow with a zigzag hem
  const t = 0.4;
  const [w, e] = [between([0, -high], west[1], t / 0.42), between([0, -high], east[1], t / 0.42)];
  const hem = Array.from({ length: 9 }, (_, i): Dot => [mix(w[0], e[0], i / 8), mix(w[1], e[1], i / 8) + (i % 8 === 0 ? 0 : i % 2 ? 0.1 + jag[i % jag.length] * 0.08 : -0.04)]);
  const cap = (c: Ctx) => {
    c.moveTo(0, -high);
    c.lineTo(...west[0]);
    for (const point of hem) c.lineTo(...point);
    c.lineTo(...east[0]);
    c.closePath();
  };
  pen.form(snow, cap, 0.02);
  pen.clip(cap, () => pen.facet(lerpColor(snow, rock, 0.36), ...shade, ...[...east].reverse()));
  for (const [x, y, s] of [[-0.42, 0.52, 1], [-0.62, 0.72, 0.8], [0.44, 0.6, 1.1], [-0.3, 0.8, 0.9], [0.66, 0.8, 0.8]]) pen.line(deep(look, rock, x > 0 ? 0.42 : 0.2), 0.022, [x * (x < 0 ? left : right), -high * (1 - y)], [(x + 0.05 * s) * (x < 0 ? left : right), -high * (1 - y) + 0.09 * s], [(x + 0.03) * (x < 0 ? left : right), -high * (1 - y) + 0.17 * s]);
}

const fir = (pen: Pen, leaf: string, trunk: string, x: number, y: number, h: number) => {
  pen.line(trunk, 0.04 * h * 2, [x, y], [x, y - h * 0.3]);
  for (const [k, w] of [[0.18, 0.3], [0.42, 0.24], [0.66, 0.17]]) pen.poly(k === 0.42 ? light(pen.look, leaf, 0.08) : leaf, [[x - w * h, y - h * k], [x + w * h, y - h * k], [x, y - h * (k + 0.4)]], 0.014);
};

function hut(pen: Pen, { look, line, wood, red, gold, leaf }: Colors, cloud: string, wide: boolean) {
  pen.form(cloud, (c) => {
    for (const [x, y, r] of [[0.2, -0.5, 0.05], [0.26, -0.6, 0.07], [0.36, -0.7, 0.09]]) {
      c.moveTo(x + r, y);
      c.arc(x, y, r, 0, TAU);
    }
  }, 0);
  pen.box(light(look, line, 0.4), 0.13, -0.46, 0.08, 0.16, 0.01);
  const w = wide ? 0.34 : 0.27;
  pen.box(light(look, wood, 0.75), -w, -0.13, w * 2, 0.13);
  pen.poly(wood, [[-w, -0.13], [-w, -0.26], [0, -0.44], [w, -0.26], [w, -0.13]]);
  for (const y of [-0.17, -0.22, -0.27]) pen.line(deep(look, wood, 0.3), 0.01, [-w * (y < -0.25 ? 0.8 : 1), y], [w * (y < -0.25 ? 0.8 : 1), y]);
  pen.line(line, 0.085, [-w - 0.1, -0.22], [0, -0.46], [w + 0.1, -0.22]);
  pen.line(look.pale, 0.055, [-w - 0.1, -0.225], [0, -0.465], [w + 0.1, -0.225]);
  for (const x of [-0.14, 0.14]) {
    pen.box(gold, x - 0.045, -0.29, 0.09, 0.08, 0.005, 0.014);
    pen.line(line, 0.01, [x, -0.29], [x, -0.21]);
    for (const d of [-0.04, 0, 0.04]) pen.disc(red, x + d, -0.2, 0.024);
    pen.line(leaf, 0.02, [x - 0.06, -0.18], [x + 0.06, -0.18]);
  }
  pen.box(red, -0.055, -0.13, 0.11, 0.13, [0.03, 0.03, 0, 0], 0.014);
}

// ── Those who call and those who have to listen ─────────

const CALL: Pose = { hip: [-0.02, -0.45], neck: [0.05, -0.76], hands: [[0.17, -0.86], [0.2, -0.82]], feet: [[-0.1, 0], [0.1, 0]], arms: [1, 1], mood: 'open', nod: -0.12 };
const pack = (color: string, line: string) => (pen: Pen) => {
  pen.box(color, -0.2, 0.02, 0.16, 0.26, 0.04, 0.022);
  pen.limb(light(pen.look, color, 0.5), [[-0.2, 0], [-0.05, 0]], [0.04, 0.04], 0.022);
  pen.line(line, 0.02, [-0.18, 0.16], [-0.06, 0.16]);
};

const CALLERS: readonly ((pen: Pen, wear: Wear, colors: Colors) => void)[] = [
  // A yodeller
  (pen, wear, { leaf, red, line, wood }) => drawPerson(pen, { ...wear, hat: 'none', legs: 'shorts', low: wood, cloth: 0 }, CALL, {
    head: (h) => h.at(-0.1, -0.62, 2.1, (p) => alpineHat(p, leaf, red), -0.1),
    chest: (p) => {
      for (const s of [-1, 1]) p.line(line, 0.022, [s * 0.05, 0.02], [s * 0.05, 0.3]);
      p.line(line, 0.022, [-0.05, 0.14], [0.05, 0.14]);
    },
  }),
  // A hiker with a pack
  (pen, wear, { red, line, wood }) => {
    pen.line(wood, 0.03, [-0.26, 0], [-0.2, -0.62]);
    drawPerson(pen, { ...wear, hat: 'bobble' }, { ...CALL, hands: [[-0.2, -0.56], [0.2, -0.82]] }, { back: pack(red, line) });
  },
  // A grandmother with an alpine horn
  (pen, wear, { wood, look, red }) => {
    pen.limb(wood, [[0.2, -0.82], [0.6, -0.5], [0.96, -0.2], [1.16, -0.16], [1.3, -0.3]], [0.016, 0.026, 0.042, 0.06, 0.11]);
    pen.ball(deep(look, wood, 0.5), 1.33, -0.34, 0.11, 0.05, 0.62);
    for (const [x, y] of [[0.6, -0.5], [0.9, -0.24]]) pen.line(red, 0.03, [x - 0.03, y - 0.04], [x + 0.03, y + 0.04]);
    drawPerson(pen, { ...wear, hat: 'none', legs: 'skirt', style: 2, hair: look.single ? wear.hair : lerpColor(look.ink, look.pale, 0.74) }, { ...CALL, hands: [[0.34, -0.7], [0.27, -0.76]], mood: 'puff' });
  },
  // A child on tiptoe
  (pen, wear, { gold, look, line }) => pen.at(0, 0, 0.8, (p) => {
    drawPerson(p, { ...wear, child: true, hat: 'none' }, { ...CALL, neck: [0.02, -0.74], hands: [[-0.2, -1.02], [0.2, -0.8]], mood: 'laugh' }, {
      head: (h) => {
        h.box(look.pale, -0.4, -1.1, 1.3, 0.34, 0.16, 0.13);
        h.disc(line, 0.3, -0.93, 0.13);
      },
      chest: (q) => q.disc(gold, 0, 0.12, 0.03),
    });
  }),
  // A climber who has only one hand free
  (pen, wear, { red, line, steel }) => {
    pen.line(line, 0.022, [0, -0.4], [-0.22, -0.1], [-0.3, 0.5]);
    drawPerson(pen, { ...wear, hat: 'helmet', hatColor: red }, { ...CALL, hands: [[-0.32, -0.94], [0.2, -0.82]], arms: [-1, 1] }, {
      held: [(q) => {
        q.line(line, 0.034, [0, 0.12], [0, -0.16]);
        q.curve(steel, 0.04, [[-0.13, -0.1], [0, -0.17], [0.12, -0.1]]);
      }, null],
      chest: (q) => q.line(line, 0.03, [-0.08, 0.3], [0.08, 0.28]),
    });
  },
];

const LISTENERS: readonly ((pen: Pen, wear: Wear, colors: Colors) => void)[] = [
  // A rescue dog with one ear up
  (pen, _wear, { look, wood, red, line, gold }) => {
    pen.at(0, 0, 0.56, (p) => {
      drawDog(p, look.pale, wood, red, true);
      p.limb(wood, [[0.06, -0.98], [-0.01, -1.14], [-0.1, -1.24]], [0.07, 0.085, 0.03]);
      p.ball(wood, 0.3, -0.6, 0.15, 0.11);
      for (const x of [0.22, 0.38]) p.line(line, 0.03, [x, -0.69], [x, -0.51]);
      p.disc(gold, 0.3, -0.6, 0.04);
    }, 0, false, 0.045);
  },
  // The hiker who wanted only silence
  (pen, wear, { red, look, line, gold }) => {
    drawPerson(pen, { ...wear, hat: 'cap', cloth: 1 }, { hip: [0, -0.07], neck: [-0.02, -0.38], hands: [[0.13, -0.5], [-0.05, -0.49]], feet: [[0.3, 0.02], [0.34, 0.03]], legs: [-1, -1], arms: [1, -1], mood: 'shut', nod: 0.16 }, { back: pack(red, line) });
    pen.box(look.pale, 0.42, -0.1, 0.09, 0.1, 0.02, 0.018);
    pen.poly(gold, [[0.54, -0.02], [0.7, -0.02], [0.66, -0.09], [0.58, -0.09]], 0.018);
  },
  // Somebody cannot believe their ears
  (pen, wear, { red, line }) => drawPerson(pen, { ...wear, hat: 'band' }, { hip: [0, -0.45], neck: [0.05, -0.76], hands: [[0.22, -0.52], [-0.02, -0.92]], feet: [[-0.09, 0], [0.09, 0]], arms: [1, -1], mood: 'open' }, { back: pack(red, line) }),
  // A goat finds it all quite normal
  (pen, _wear, colors) => pen.at(0, 0, 0.56, (p) => goat(p, colors, colors.look.pale), 0, false, 0.045),
  // Two marmots
  (pen, _wear, { wood, look, line }) => {
    for (const [x, s] of [[-0.1, 1], [0.16, 0.76]]) pen.at(x, 0, s * 0.46, (p) => {
      p.blob(wood, [[-0.24, 0], [-0.24, -0.4], [-0.12, -0.74], [0.12, -0.74], [0.24, -0.4], [0.24, 0]]);
      p.disc(light(look, wood, 0.5), 0.06, -0.3, 0.12, 0.22);
      for (const e of [-0.14, 0.12]) p.ball(wood, e, -1.0, 0.07);
      p.ball(wood, 0.02, -0.84, 0.23, 0.2);
      p.disc(line, 0.06, -0.88, 0.034);
      p.disc(line, 0.19, -0.86, 0.03);
      p.facet(look.pale, [0.1, -0.76], [0.18, -0.76], [0.14, -0.66]);
      p.limb(wood, [[-0.1, -0.5], [0.1, -0.44]], [0.06, 0.05]);
    }, 0, false, 0.05);
  },
];

// scheme-mode: semantic — bg tints the sky, foregrounds paint rock, balloons and clothes
export const mountainEchoBalloons: PatternGenerator = {
  name: 'mountain-echo-balloons',
  displayName: 'Mountain Echo Balloons',
  description:
    'Yodellers, climbers and an alpine horn call from snowy peaks, and the echo has ideas of its own: a flower comes back with a hat, then as a goat, a bell turns into a cow, while a dog listens and one hiker wanted silence.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const echoSize = getParam(options, paramDefs, 'echoSize');
    const answers = getParam(options, paramDefs, 'answers');
    const peaks = getParam(options, paramDefs, 'peaks');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.255, 60);
    const [slideX, slideY, firstTalk, firstCaller, firstListener, firstHue, talkStep, firstSky] = rolls(forkRand(rand), 8);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const airAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.72, 2.14];
    const [offX, offY] = [(slideX - 0.5) * across, 1.1 + (slideY - 0.5) * 0.9];
    const line = lerpColor(ink, look.brights[0], 0.05);
    const colors = look.single ? [0.4, 0.6, 0.5].map((level) => toned(look, look.brights[0], level)) : look.brights.map((color, i) => toned(look, color, 0.5 + [0, 0.12, -0.08][i % 3]));
    const blue = look.single ? look.brights[0] : nearestHue(look.brights, 210);
    const sky = night ? toned(look, lerpColor(bg, blue, 0.5), 0.2) : lerpColor(bg, toned(look, blue, 0.62), look.single ? 0.3 : 0.42);
    // Morning, noon and evening
    const skies = [sky, ...[18, 48].map((hue) => {
      const color = look.single ? look.brights[0] : nearestHue(look.brights, hue);
      return night ? lerpColor(sky, toned(look, color, 0.3), 0.3) : lerpColor(bg, toned(look, color, 0.76), look.single ? 0.16 : 0.5);
    })];
    const mist = night ? lerpColor(sky, pale, 0.1) : lerpColor(sky, pale, 0.4);
    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const palette: Colors = {
      look,
      line,
      gold: near(look, 45, 0.76),
      red: near(look, 5, 0.5),
      leaf: near(look, 140, 0.46),
      blue: toned(look, blue, 0.56),
      wood: lerpColor(near(look, 28, 0.46), near(look, 36, 0.56), 0.4),
      steel: lerpColor(ink, pale, 0.64),
      pink: near(look, 350, 0.72),
    };
    const rocks = [235, 280, 195].map((hue, i) => {
      const color = look.single ? look.brights[0] : nearestHue(look.brights, hue);
      return lerpColor(toned(look, color, night ? 0.42 : 0.54 + (i % 2) * 0.06), lerpColor(ink, pale, night ? 0.42 : 0.56), 0.35);
    });
    const stride = pick([1, 2, 4, 5], talkStep);
    const size = 0.5;

    for (let r = Math.floor((-halfY - offY) / down) - 1; r <= Math.ceil((halfY - offY) / down) + 2; r++) {
      const base = offY + r * down;
      const mirror = wrap(r, 2) === 1;
      const shift = offX + wrap(r, 2) * across * 0.5;
      const from = Math.floor((-halfX - shift) / across) - 2;
      const to = Math.ceil((halfX - shift) / across) + 2;
      const rock = rocks[wrap(r, rocks.length)];
      // A sea of clouds hides the feet of the row behind
      const air = skies[wrap(r + Math.floor(firstSky * 3), 3)];
      const bank = (color: string, high: number, seed: number) => pen.form(color, (c) => {
        for (let i = Math.floor(-halfX / 0.46) - 2; i * 0.46 < halfX + 1; i++) {
          const [lift, wide] = rolls(airAt(r, i, seed), 2);
          const [x, y, rx] = [(i + seed * 0.5) * 0.46, base + high + lift * 0.2, 0.36 + wide * 0.2];
          c.moveTo(x + rx, y);
          c.ellipse(x, y, rx, 0.2, 0, 0, TAU);
        }
        c.rect(-halfX - 1, base + high, halfX * 2 + 2, down + 0.4);
      }, 0);
      bank(lerpColor(air, pale, night ? 0.12 : 0.6), -1.9, 0);
      bank(lerpColor(air, pale, night ? 0.05 : 0.3), -1.74, 1);
      bank(air, -1.5, 2);
      const peakAt = (col: number) => {
        const [lift, lean, west, east, dx, ...jag] = rolls(cellAt(r, col), 13);
        return { x: shift + col * across + (dx - 0.5) * 0.24, high: mix(0.68, 1.1, peaks) + (lift - 0.5) * 0.44 * (0.3 + peaks), wide: [0.95 + west * 0.5, 0.95 + east * 0.5] as const, tone: lean, jag };
      };
      // The row as it looks from the caller: he always calls to the right
      const side = (x: number) => (mirror ? -x : x);
      pen.at(0, base, 1, (land) => {
        const cols = Array.from({ length: to - from + 1 }, (_, i) => from + i);
        // Far peaks
        for (const col of cols) {
          const [lift, dx, there, ...jag] = rolls(cellAt(r, col, 1), 11);
          if (there > peaks * 1.2) continue;
          land.at(shift + (col + 0.5) * across + (dx - 0.5) * 0.4, 0.1, 1, (p) => {
            const high = 0.74 + lift * 0.24;
            mountain(p, high, [0.8, 0.86], lerpColor(rock, air, 0.5), lerpColor(pale, air, 0.35), jag);
            // Far away somebody else has started too
            const looks = lift < 0.5 ? 1 : -1;
            if (there < answers * 0.8) {
              p.at(0, 0.03 - high, 0.34, (q) => CALLERS[lift * 7 % 1 < 0.5 ? 0 : 3](q, wearOf(look, wearAt(r, col, 3), air, colors), palette), 0, looks < 0, 0.04);
              for (const k of [0, 1, 2]) p.arc(night ? pale : line, 0.016, looks * 0.06, -high - 0.26, 0.12 + k * 0.07, looks > 0 ? -0.75 : Math.PI + 0.05, looks > 0 ? -0.05 : Math.PI + 0.75);
            }
          });
        }
        for (const col of cols) {
          const { x, high, wide, jag, tone } = peakAt(col);
          land.at(x, 0.12, 1, (p) => mountain(p, high + 0.12, wide, lerpColor(rock, tone < 0.5 ? rocks[wrap(r + 1, rocks.length)] : line, tone < 0.5 ? tone : (tone - 0.5) * 0.3), pale, jag));
        }
        // Woods and huts at the foot
        for (const col of cols) {
          const x = shift + (col + 0.5) * across;
          const [hutThere, hutAt, wideHut] = rolls(cellAt(r, col, 2), 3);
          land.blob(lerpColor(palette.leaf, rock, 0.2), [[x - 1.0, 0.34], [x - 0.6, 0.02], [x, -0.1], [x + 0.6, 0.0], [x + 1.0, 0.34], [x, 0.6]], 0.02);
          for (let i = 0; i < 7; i++) {
            const [dx, dy, h, there] = rolls(cellAt(r, col, 3, i), 4);
            const place = -0.95 + i * 0.3 + dx * 0.14;
            if (there < 0.8 && Math.abs(place - (hutAt - 0.5) * 0.7) > 0.4) fir(land, deep(look, palette.leaf, 0.16 + dy * 0.16), palette.wood, x + place, 0.12 + Math.abs(place) * 0.12 + dy * 0.05, 0.4 + h * 0.2);
          }
          const spot = x + (hutAt - 0.5) * 0.7;
          if (hutThere < 0.52) land.at(spot, 0.1, 0.98, (p) => hut(p, palette, lerpColor(pale, air, 0.3), wideHut < 0.5));
          else if (hutThere < 0.78) {
            for (const [dx, k] of [[-0.26, 0], [0.3, 1]] as const) land.at(spot + dx, 0.12 + k * 0.05, 0.36, (p) => drawCow(p, pale, distinct(pale, [k ? palette.wood : line], 90), palette.pink), 0, k > 0, 0.05);
          } else {
            // A tent, and the soup is ready
            land.poly(colors[wrap(col, colors.length)], [[spot - 0.3, 0.12], [spot, -0.24], [spot + 0.3, 0.12]]);
            land.facet(line, [spot - 0.1, 0.12], [spot, -0.16], [spot + 0.1, 0.12]);
            land.line(palette.wood, 0.018, [spot + 0.38, 0.14], [spot + 0.45, -0.06], [spot + 0.52, 0.14]);
            land.ball(palette.steel, spot + 0.45, 0.02, 0.055, 0.045);
            land.facet(palette.red, [spot + 0.4, 0.14], [spot + 0.45, 0.07], [spot + 0.5, 0.14]);
          }
        }
      });
      // Who stands where
      const spots = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const peak = peakAt(mirror ? to - i : col);
        return { ...peak, col: mirror ? to - i : col, order: i };
      });
      const people = (col: number, k: number) => wearOf(look, wearAt(r, col, k), pale, colors);
      spots.forEach((spot, i) => {
        const { x, high, col, wide } = spot;
        const serial = col + r * 2;
        const summit = base - high + 0.03;
        const caller = wrap(serial * 2 + r + Math.floor(firstCaller * CALLERS.length), CALLERS.length);
        // The listener sits on the slope where the echo comes in
        const slope = mirror ? wide[1] : wide[0];
        const [t, who] = [0.44, wrap(serial * 2 + Math.floor(firstListener * LISTENERS.length), LISTENERS.length)];
        const [there, small] = rolls(cellAt(r, col, 4), 2);
        const ledge: Dot = [x - side(slope * t - 0.1), base - (high + 0.12) * (1 - t) + 0.12];
        if (there < 0.35 + answers * 0.6) {
          pen.at(ledge[0], ledge[1], 1, (p) => {
            p.poly(deep(look, rock, 0.3), [[-0.26, 0.02], [0.32, 0.02], [0.3, 0.42], [0.1, 0.3], [-0.06, 0.22], [-0.16, 0.1]], 0);
            p.poly(pale, [[-0.29, 0.03], [-0.25, -0.03], [0.3, -0.03], [0.36, 0.06], [0.16, 0.05], [0.06, 0.1], [-0.08, 0.05], [-0.2, 0.09]], 0.018);
          }, 0, mirror);
          pen.at(ledge[0], ledge[1] + 0.02, size * 0.96, (p) => LISTENERS[who](p, people(col, 2), palette), 0, !mirror, 0.034);
        }
        pen.at(x, summit, size, (p) => CALLERS[caller](p, people(col, 1), palette), 0, mirror, 0.03);
        // Its echo, from peak to peak
        const next = spots[i + 1];
        if (!next) return;
        const talk = TALKS[wrap(serial * stride + Math.floor(firstTalk * TALKS.length), TALKS.length)];
        const [mouth, ear]: [Dot, Dot] = [[x + side(0.13), summit - 0.46], [next.x - side(0.26), base - next.high - 0.16]];
        const count = small < answers ? 4 : small < answers + 0.3 ? 3 : 2;
        const at = (s: number): Dot => [mix(mouth[0], ear[0], s), mix(mouth[1], ear[1], s) - Math.sin(Math.PI * s ** 0.8) * 0.46];
        const hue = colors[wrap(serial + Math.floor(firstHue * colors.length), colors.length)];
        const fill = light(look, hue, look.single ? 0.8 : 0.78);
        // Where it flies
        for (let k = 6; k < 26; k++) {
          const s = (k / 26) * (count === 4 ? 0.92 : count === 3 ? 0.76 : 0.52);
          pen.disc(night ? pale : line, ...at(s), 0.02);
        }
        const places = [0.235, 0.52, 0.75, 0.93];
        const sizes = [0.33, 0.255, 0.2, 0.155];
        for (let k = count - 1; k >= 0; k--) {
          const [px, py] = at(places[k]);
          const [qx, qy] = k ? at(places[k] - 0.1) : mouth;
          pen.at(px, py, sizes[k] * echoSize, (p) => balloon(p, talk[k], fill, Math.atan2(qy - py, qx - px), k ? 1.42 : Math.max(1.3, Math.hypot(qx - px, qy - py) / (sizes[k] * echoSize) - 0.12), palette, mirror));
        }
      });
    }
    ctx.restore();
  },
};
