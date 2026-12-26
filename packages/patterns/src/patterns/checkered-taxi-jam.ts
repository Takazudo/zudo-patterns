import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'taxiSize', label: 'Taxi Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'checks', label: 'Checks', min: 0.1, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'jam', label: 'Jam', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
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

interface Yard {
  look: Look;
  line: string;
  /** Paint, second paint, and the two colours of the checks */
  a: string;
  b: string;
  dark: string;
  pale: string;
  gold: string;
  steel: string;
  red: string;
  wood: string;
  leaf: string;
  colors: readonly string[];
  wear: (k: number) => Wear;
}
type Thing = (pen: Pen, yard: Yard) => void;
interface Car {
  half: number;
  body: (c: Ctx) => void;
  windows: readonly (readonly Dot[])[];
  /** Middle of each seat, the driver last */
  seats: readonly number[];
  wheels: readonly (readonly [number, number])[];
  /** Checks between these two heights */
  band: readonly [number, number];
  /** Where people sit on it: middle, height, half of the width */
  roof: readonly [number, number, number];
  lamp: Dot;
  doors: readonly number[];
}
const BELT = -0.62;

/** All of them look to the right and stand on y = 0. */
const CARS: readonly Car[] = [
  // The bean
  {
    half: 1.16,
    body: (c) => {
      c.moveTo(-1.08, -0.17);
      c.bezierCurveTo(-1.22, -0.3, -1.18, -0.66, -0.92, -0.72);
      c.bezierCurveTo(-0.72, -1.3, 0.3, -1.32, 0.56, -0.72);
      c.bezierCurveTo(0.96, -0.74, 1.2, -0.6, 1.14, -0.17);
      c.closePath();
    },
    windows: [[[-0.74, -0.65], [-0.62, -0.92], [-0.42, -1.06], [-0.14, -1.09], [-0.14, -0.65]], [[-0.06, -0.65], [-0.06, -1.09], [0.2, -1.03], [0.38, -0.87], [0.46, -0.65]]],
    seats: [-0.4, 0.14],
    wheels: [[-0.68, 0.2], [0.7, 0.2]],
    band: [-0.56, -0.34],
    roof: [-0.16, -1.17, 0.36],
    lamp: [0.99, -0.5],
    doors: [-0.1, 0.44],
  },
  // The loaf
  {
    half: 1.2,
    body: (c) => {
      c.moveTo(-1.16, -0.17);
      c.lineTo(-1.18, -1.16);
      c.quadraticCurveTo(-1.16, -1.4, -0.92, -1.4);
      c.lineTo(0.5, -1.4);
      c.quadraticCurveTo(0.78, -1.38, 0.88, -0.86);
      c.quadraticCurveTo(1.18, -0.78, 1.18, -0.5);
      c.lineTo(1.16, -0.17);
      c.closePath();
    },
    windows: [[[-1.02, -0.68], [-1.02, -1.22], [-0.56, -1.22], [-0.56, -0.68]], [[-0.46, -0.68], [-0.46, -1.22], [0, -1.22], [0, -0.68]], [[0.1, -0.68], [0.1, -1.22], [0.5, -1.22], [0.72, -0.68]]],
    seats: [-0.8, -0.22, 0.36],
    wheels: [[-0.72, 0.2], [0.74, 0.2]],
    band: [-0.58, -0.36],
    roof: [-0.24, -1.4, 0.64],
    lamp: [1.04, -0.56],
    doors: [-0.51, 0.05],
  },
  // The gentleman with a boot
  {
    half: 1.24,
    body: (c) => {
      c.moveTo(-1.18, -0.17);
      c.bezierCurveTo(-1.28, -0.34, -1.24, -0.7, -1.02, -0.72);
      c.lineTo(-0.7, -0.74);
      c.quadraticCurveTo(-0.6, -1.24, -0.36, -1.26);
      c.lineTo(0.18, -1.26);
      c.quadraticCurveTo(0.42, -1.22, 0.54, -0.76);
      c.lineTo(1, -0.72);
      c.bezierCurveTo(1.26, -0.68, 1.26, -0.34, 1.2, -0.17);
      c.closePath();
    },
    windows: [[[-0.58, -0.68], [-0.5, -1.02], [-0.38, -1.15], [-0.12, -1.15], [-0.12, -0.68]], [[-0.03, -0.68], [-0.03, -1.15], [0.18, -1.14], [0.32, -1.0], [0.42, -0.68]]],
    seats: [-0.34, 0.16],
    wheels: [[-0.78, 0.2], [0.78, 0.2]],
    band: [-0.6, -0.38],
    roof: [-0.1, -1.26, 0.4],
    lamp: [1.07, -0.52],
    doors: [-0.08, 0.46],
  },
  // The egg
  {
    half: 0.86,
    body: (c) => {
      c.moveTo(-0.74, -0.17);
      c.bezierCurveTo(-1.02, -0.62, -0.72, -1.42, -0.08, -1.42);
      c.bezierCurveTo(0.6, -1.42, 0.98, -0.7, 0.8, -0.17);
      c.closePath();
    },
    windows: [[[-0.66, -0.7], [-0.52, -1.06], [-0.26, -1.26], [-0.04, -1.28], [-0.04, -0.7]], [[0.05, -0.7], [0.05, -1.28], [0.34, -1.16], [0.56, -0.92], [0.64, -0.7]]],
    seats: [-0.3, 0.26],
    wheels: [[-0.48, 0.19], [0.5, 0.19]],
    band: [-0.62, -0.4],
    roof: [-0.06, -1.41, 0.24],
    lamp: [0.76, -0.52],
    doors: [0.0],
  },
  // The long one, for large families
  {
    half: 1.34,
    body: (c) => {
      c.moveTo(-1.28, -0.17);
      c.bezierCurveTo(-1.38, -0.34, -1.36, -0.68, -1.18, -0.72);
      c.quadraticCurveTo(-1.08, -1.14, -0.86, -1.16);
      c.lineTo(0.42, -1.16);
      c.quadraticCurveTo(0.62, -1.14, 0.74, -0.74);
      c.lineTo(1.12, -0.7);
      c.bezierCurveTo(1.36, -0.66, 1.36, -0.34, 1.3, -0.17);
      c.closePath();
    },
    windows: [[[-1.04, -0.68], [-0.98, -0.94], [-0.86, -1.06], [-0.64, -1.06], [-0.64, -0.68]], [[-0.55, -0.68], [-0.55, -1.06], [-0.1, -1.06], [-0.1, -0.68]], [[-0.01, -0.68], [-0.01, -1.06], [0.4, -1.06], [0.52, -0.94], [0.6, -0.68]]],
    seats: [-0.82, -0.32, 0.26],
    wheels: [[-0.88, 0.2], [0.9, 0.2]],
    band: [-0.58, -0.38],
    roof: [-0.22, -1.16, 0.6],
    lamp: [1.17, -0.5],
    doors: [-0.6, -0.055, 0.64],
  },
  // The snail, with a high back
  {
    half: 1.14,
    body: (c) => {
      c.moveTo(-1.06, -0.17);
      c.bezierCurveTo(-1.3, -0.7, -1.06, -1.48, -0.5, -1.48);
      c.bezierCurveTo(-0.02, -1.48, 0.12, -1.24, 0.24, -1.16);
      c.quadraticCurveTo(0.48, -1.08, 0.6, -0.74);
      c.bezierCurveTo(0.98, -0.74, 1.18, -0.56, 1.12, -0.17);
      c.closePath();
    },
    windows: [[[-0.92, -0.7], [-0.88, -1.08], [-0.68, -1.32], [-0.46, -1.34], [-0.24, -1.22], [-0.16, -1.04], [-0.16, -0.7]], [[-0.06, -0.68], [-0.06, -1.02], [0.2, -1.03], [0.38, -0.92], [0.48, -0.68]]],
    seats: [-0.52, 0.16],
    wheels: [[-0.64, 0.21], [0.7, 0.18]],
    band: [-0.6, -0.36],
    roof: [-0.5, -1.47, 0.28],
    lamp: [0.97, -0.5],
    doors: [-0.11, 0.5],
  },
  // It carries what does not fit
  {
    half: 1.22,
    body: (c) => {
      c.moveTo(-1.18, -0.17);
      c.lineTo(-1.2, -0.72);
      c.lineTo(-0.14, -0.72);
      c.lineTo(-0.14, -1.18);
      c.quadraticCurveTo(-0.12, -1.3, 0.02, -1.3);
      c.lineTo(0.3, -1.3);
      c.quadraticCurveTo(0.52, -1.26, 0.62, -0.76);
      c.bezierCurveTo(1.0, -0.76, 1.24, -0.62, 1.18, -0.17);
      c.closePath();
    },
    windows: [[[0, -0.68], [0, -1.17], [0.28, -1.17], [0.4, -1.04], [0.5, -0.68]]],
    seats: [0.22],
    wheels: [[-0.74, 0.21], [0.74, 0.2]],
    band: [-0.6, -0.38],
    roof: [-0.66, -0.72, 0.5],
    lamp: [1.04, -0.52],
    doors: [-0.06, 0.52],
  },
];

const SEAT: Pose = { hip: [0, -0.1], neck: [-0.02, -0.42], hands: [[0.18, -0.3], [0.2, -0.26]], feet: [[0.26, -0.03], [0.3, 0]], legs: [-1, -1] };
const STAND: Pose = { hip: [0, -0.45], neck: [0.01, -0.77], hands: [[-0.16, -0.5], [0.2, -0.54]], feet: [[-0.06, -0.02], [0.06, 0]] };
const RIM = 0.026;
const steam = (pen: Pen, color: string, x: number, y: number) => {
  for (const dx of [-0.08, 0.03, 0.13]) pen.curve(color, 0.022, [[x + dx, y], [x + dx + 0.04, y - 0.09], [x + dx - 0.02, y - 0.18], [x + dx + 0.03, y - 0.27]]);
};

/** What happens on the roof. y = 0 is the roof, about one unit is free. */
const ROOFS: readonly Thing[] = [
  // Draughts
  (pen, yard) => {
    const { look, red, wood, line } = yard;
    pen.at(-0.32, 0, 0.72, (p) => drawPerson(p, yard.wear(20), { ...SEAT, feet: [[0.16, -0.02], [0.2, 0]], hands: [[0.08, -0.46], [0.36, -0.28]], mood: 'smile', nod: 0.12 }), 0, false, 0.036);
    pen.at(0.32, 0, 0.72, (p) => drawPerson(p, { ...yard.wear(21), style: 6 }, { ...SEAT, feet: [[0.16, -0.02], [0.2, 0]], hands: [[0.14, -0.5], [0.12, -0.5]], mood: 'puff', nod: 0.14 }), 0, true, 0.036);
    pen.box(wood, -0.16, -0.14, 0.32, 0.14, 0.01);
    pen.poly(look.pale, [[-0.2, -0.14], [-0.14, -0.22], [0.14, -0.22], [0.2, -0.14]]);
    for (let i = 0; i < 8; i++) if (i % 2) pen.facet(line, [-0.2 + i * 0.05, -0.14], [-0.17 + i * 0.0425, -0.18], [-0.13 + i * 0.0425, -0.18], [-0.15 + i * 0.05, -0.14]);
    for (const [x, c] of [[-0.09, red], [0.02, look.pale], [0.1, red]] as const) pen.ball(c, x, -0.2, 0.032, 0.018, 0, 0.014);
  },
  // Lesson three on the tuba
  (pen, yard) => pen.at(-0.06, 0, 0.84, (p) => {
    const { gold, look, line } = yard;
    p.limb(gold, [[0.12, -0.12], [0.26, -0.08], [0.34, -0.24], [0.34, -0.6]], [0.05, 0.06, 0.08, 0.12]);
    drawPerson(p, yard.wear(22), { ...SEAT, hands: [[0.24, -0.34], [0.2, -0.24]], mood: 'puff' });
    p.stroke(line, 0.075, (c) => c.ellipse(0.2, -0.24, 0.13, 0.17, 0, 0, TAU));
    p.stroke(gold, 0.045, (c) => c.ellipse(0.2, -0.24, 0.13, 0.17, 0, 0, TAU));
    p.curve(line, 0.05, [[0.1, -0.5], [0.2, -0.5], [0.24, -0.4]]);
    p.curve(gold, 0.026, [[0.1, -0.5], [0.2, -0.5], [0.24, -0.4]]);
    p.poly(gold, [[0.24, -0.62], [0.46, -0.62], [0.62, -0.92], [0.12, -0.92]]);
    p.ball(deep(look, gold, 0.4), 0.37, -0.92, 0.26, 0.08);
    p.disc(yard.wear(22).skin, 0.21, -0.25, 0.032);
    for (const [x, y, r] of [[0.5, -1.1, 0.04], [0.32, -1.16, 0.055], [0.66, -1.16, 0.03]]) p.disc(yard.pale, x, y, r);
  }, 0, false, 0.032),
  // Soup for everybody
  (pen, yard) => {
    const { look, steel, gold, line, pale } = yard;
    pen.at(-0.26, 0, 0.8, (p) => drawPerson(p, { ...yard.wear(23), hat: 'baker', hatColor: look.pale, low: look.pale }, { ...STAND, hip: [0.02, -0.42], neck: [0.06, -0.72], hands: [[0.3, -0.36], [0.4, -0.58]], mood: 'laugh' }, {
      held: [null, (q) => {
        q.line(line, 0.03, [0, 0], [0.14, 0.2]);
        q.ball(steel, 0.0, -0.02, 0.05, 0.03);
      }],
    }), 0, false, 0.033);
    pen.box(steel, 0.02, -0.3, 0.42, 0.3, [0.02, 0.02, 0.07, 0.07]);
    pen.ball(near(look, 30, 0.6), 0.23, -0.3, 0.21, 0.05);
    for (const x of [0.0, 0.46]) pen.arc(line, 0.03, x, -0.2, 0.04, 0, TAU);
    for (const [x, y] of [[0.17, -0.3], [0.28, -0.31]]) pen.disc(gold, x, y, 0.024, 0.014);
    steam(pen, pale, 0.2, -0.38);
  },
  // They change cars for good luck
  (pen, yard) => {
    const { look, line, red } = yard;
    const bride = { ...yard.wear(24), top: look.pale, low: look.pale, trim: light(look, red, 0.4), hat: 'veil' as Hat, hatColor: lerpColor(look.pale, line, 0.08), legs: 'skirt' as const, cloth: 0 };
    const groom = { ...yard.wear(25), top: line, low: lerpColor(line, look.pale, 0.16), trim: look.pale, legs: 'trousers' as const, cloth: 0, hat: 'top' as Hat, hatColor: line };
    pen.at(0.26, 0, 0.8, (p) => drawPerson(p, groom, { ...STAND, hip: [0.02, -0.45], hands: [[-0.22, -0.56], [0.26, -0.9]], feet: [[-0.1, -0.02], [0.16, -0.06]], mood: 'laugh' }, {
      chest: (b) => b.disc(red, 0.05, 0.1, 0.026),
    }), 0, false, 0.033);
    pen.at(-0.2, 0, 0.8, (p) => drawPerson(p, bride, { ...STAND, hands: [[-0.22, -0.62], [0.32, -0.57]], feet: [[-0.1, -0.02], [0.08, -0.02]], mood: 'laugh' }, {
      held: [(q) => {
        for (const [i, c] of [red, yard.gold, look.pale, red].entries()) q.ball(c, ...polar(0.05, i * 1.6, -0.02, -0.03), 0.04, 0.04, 0, 0.02);
      }, null],
    }), 0, false, 0.033);
  },
  // It pays exactly
  (pen, yard) => pen.at(0.08, 0, 0.86, (p) => {
    const { look, red, gold, line, wood } = yard;
    for (const x of [-0.06, 0.06]) p.line(gold, 0.03, [x, -0.14], [x + 0.03, 0]);
    p.blob(look.pale, [[-0.36, -0.52], [-0.2, -0.36], [0.04, -0.4], [0.14, -0.62], [0.26, -0.62], [0.26, -0.3], [0.1, -0.12], [-0.12, -0.12], [-0.28, -0.24]]);
    for (const x of [0.13, 0.19, 0.25]) p.ball(red, x, -0.69, 0.04, 0.045, 0, 0.016);
    p.ball(look.pale, 0.19, -0.58, 0.1);
    p.poly(gold, [[0.27, -0.62], [0.39, -0.57], [0.27, -0.53]], 0.018);
    p.disc(line, 0.22, -0.6, 0.018);
    p.ball(red, 0.27, -0.48, 0.026, 0.04, 0, 0.014);
    p.blob(lerpColor(look.pale, wood, 0.3), [[-0.24, -0.38], [0.02, -0.34], [0.14, -0.26], [0, -0.18], [-0.18, -0.24]], 0.018);
    // Handbag and coins
    p.box(red, -0.52, -0.2, 0.2, 0.17, 0.03);
    p.arc(red, 0.024, -0.42, -0.2, 0.07, Math.PI, TAU);
    for (const [x, y] of [[0.4, -0.04], [0.42, -0.08], [0.39, -0.12], [0.54, -0.04]]) p.ball(gold, x, y, 0.06, 0.03, 0, 0.018);
  }, 0, false, 0.03),
  // Better than the office
  (pen, yard) => {
    const { colors, look, pale } = yard;
    pen.limb(colors[1 % colors.length], [[-0.6, -0.03], [0.62, -0.03]], [0.035, 0.035]);
    pen.at(0, -0.05, 0.84, (p) => drawPerson(p, { ...yard.wear(26), hat: 'none' }, { hip: [0.02, -0.07], neck: [-0.3, -0.12], hands: [[-0.48, -0.3], [-0.12, -0.24]], feet: [[0.3, -0.3], [0.46, -0.03]], legs: [-1, -1], arms: [-1, -1], nod: 0.5, mood: 'sleep' }, {
      head: (h) => {
        h.ball(yard.gold, 0.3, -0.5, 1.5, 0.36, 0.2);
        h.ball(yard.gold, 0.3, -0.7, 0.8, 0.5, 0.2);
      },
    }), 0, false, 0.032);
    pen.ball(light(look, pale, 0.2), 0.62, -0.14, 0.05, 0.1);
  },
  // Slow dance
  (pen, yard) => {
    pen.at(-0.13, 0, 0.82, (p) => drawPerson(p, { ...yard.wear(27), legs: 'skirt' }, { ...STAND, neck: [0.04, -0.77], hands: [[0.34, -0.92], [0.24, -0.66]], feet: [[-0.16, -0.1], [0.06, 0]], arms: [1, 1], mood: 'shut' }), 0, false, 0.032);
    pen.at(0.17, 0, 0.82, (p) => drawPerson(p, { ...yard.wear(28), legs: 'trousers' }, { ...STAND, neck: [0.02, -0.78], hands: [[0.03, -0.94], [0.2, -0.56]], arms: [1, 1], mood: 'smile' }), 0, true, 0.032);
  },
  // Everything they own, and the cat
  (pen, yard) => {
    const { a, b, colors, wood, line, look } = yard;
    const [one, two] = [colors[0], colors[2 % colors.length]];
    pen.box(distinct(a, [one, two, wood], 70), -0.46, -0.28, 0.52, 0.28, 0.04);
    pen.box(distinct(a, [two, b, one], 70), 0.1, -0.22, 0.4, 0.22, 0.03);
    pen.box(wood, -0.34, -0.46, 0.36, 0.18, 0.03);
    for (const [x, y] of [[-0.2, -0.28], [0.3, -0.22], [-0.16, -0.46]]) pen.arc(line, 0.026, x, y, 0.05, Math.PI, TAU);
    for (const x of [-0.36, -0.04]) pen.line(line, 0.026, [x, -0.27], [x, -0.01]);
    pen.at(0.3, -0.24, 0.5, (p) => drawCat(p, light(look, near(look, 28, 0.7), 0.2), line, 'sleep'), 0, false, 0.05);
  },
  // Upside down one sees farther
  (pen, yard) => pen.at(0, 0, 0.84, (p) => {
    const wear = { ...yard.wear(29), hat: 'none' as Hat, legs: 'trousers' as const };
    p.at(0, -0.02, 1, (q) => drawPerson(q, wear, { hip: [0, 0.6], neck: [0, 0.28], hands: [[-0.2, 0.03], [0.2, 0.03]], feet: [[-0.03, 1.05], [0.04, 1.05]], face: 0, arms: [1, -1], legs: [1, -1], mood: 'shut', point: true }), Math.PI, true);
    p.limb(yard.b, [[-0.24, -0.02], [0.24, -0.02]], [0.024, 0.024]);
  }, 0, false, 0.032),
  // One plain, one purl
  (pen, yard) => {
    const { look, line, red, colors } = yard;
    const yarn = colors[1 % colors.length];
    for (const s of [-1, 1]) pen.line(line, 0.035, [-0.02 - s * 0.16, 0], [-0.02 + s * 0.16, -0.24]);
    pen.box(red, -0.2, -0.27, 0.36, 0.05, 0.01);
    pen.line(line, 0.035, [-0.2, -0.26], [-0.28, -0.58]);
    pen.at(-0.04, -0.2, 0.78, (p) => drawPerson(p, { ...yard.wear(30), style: 2, hat: 'none', legs: 'skirt', hair: look.single ? yard.wear(30).hair : lerpColor(line, look.pale, 0.76) }, { ...SEAT, feet: [[0.24, 0.22], [0.28, 0.25]], hands: [[0.2, -0.28], [0.23, -0.25]], mood: 'smile', nod: 0.1 }, {
      held: [null, (q) => {
        q.line(line, 0.022, [-0.08, -0.12], [0.08, 0.06]);
        q.line(line, 0.022, [0.14, -0.12], [0.0, 0.06]);
        q.poly(yarn, [[-0.04, 0], [0.1, 0], [0.12, 0.3], [-0.02, 0.32]]);
        for (const y of [0.08, 0.16, 0.24]) q.line(light(look, yarn, 0.5), 0.02, [-0.02, y], [0.1, y]);
      }],
    }), 0, false, 0.034);
    pen.ball(yarn, 0.44, -0.08, 0.08);
    pen.curve(yarn, 0.016, [[0.38, -0.06], [0.3, -0.02], [0.2, -0.1]]);
  },
  // The roof garden
  (pen, yard) => {
    const { wood, leaf, red, gold, steel, look } = yard;
    pen.box(wood, 0.0, -0.16, 0.56, 0.16, 0.01);
    for (const [i, x] of [0.08, 0.2, 0.33, 0.46].entries()) {
      const high = 0.26 + (i % 2) * 0.12;
      pen.line(leaf, 0.026, [x, -0.15], [x, -high]);
      for (const s of [-1, 1]) pen.ball(leaf, x + s * 0.045, -high + 0.07, 0.05, 0.024, -s * 0.6, 0.012);
      pen.ball([red, gold, look.pale][i % 3], x, -high - 0.02, 0.055);
    }
    pen.at(-0.28, 0, 0.76, (p) => drawPerson(p, { ...yard.wear(31), hat: 'straw', hatColor: gold }, { ...STAND, neck: [0.05, -0.75], hands: [[0.2, -0.62], [0.26, -0.58]], mood: 'smile' }, {
      held: [null, (q) => {
        q.box(steel, -0.06, 0, 0.17, 0.15, 0.03, 0.022);
        q.line(steel, 0.03, [0.1, 0.1], [0.24, 0.0]);
        q.arc(steel, 0.022, 0.02, 0, 0.06, Math.PI, TAU);
      }],
    }), 0, false, 0.034);
  },
];
/** A cap for a taxi that sleeps, on the front edge of the roof */
function nightCap(pen: Pen, { a, look, colors, gold }: Yard) {
  const cap = distinct(a, [near(look, 250, 0.44), ...colors], 60);
  const shape: readonly Dot[] = [[-0.3, 0.05], [-0.16, -0.3], [0.16, -0.38], [0.56, -0.2], [0.6, 0.12], [0.36, -0.1], [0.3, 0.08]];
  const trace = (c: Ctx) => {
    for (const point of shape) c.lineTo(...point);
    c.closePath();
  };
  pen.form(cap, trace);
  pen.clip(trace, () => {
    for (let i = 0; i < 5; i++) pen.curve(light(look, cap, 0.5), 0.05, [[-0.24 + i * 0.19, 0.1], [-0.16 + i * 0.19, -0.16], [0.02 + i * 0.17, -0.42]]);
  });
  pen.limb(light(look, cap, 0.25), [[-0.32, 0.03], [0, -0.03], [0.32, 0.06]], [0.045, 0.045, 0.045]);
  pen.ball(gold, 0.61, 0.16, 0.065);
}

/** Who walks between the cars, on y = 0 */
const WALKERS: readonly Thing[] = [
  // One bowl for the passenger
  (pen, yard) => pen.at(0, 0, 0.98, (p) => drawPerson(p, yard.wear(40), { ...STAND, hip: [-0.02, -0.45], hands: [[0.24, -0.62], [0.28, -0.6]], feet: [[-0.16, -0.01], [0.1, 0]], mood: 'smile' }, {
    held: [null, (q) => {
      q.form(yard.red, (c) => c.ellipse(0.06, -0.04, 0.09, 0.08, 0, 0, Math.PI));
      steam(q, yard.pale, 0.04, -0.08);
    }],
  }), 0, false, RIM),
  // Balloons
  (pen, yard) => {
    const { colors, line } = yard;
    for (const [i, [x, y]] of ([[0.02, -1.4], [0.24, -1.32], [0.34, -1.12], [0.14, -1.16]] as const).entries()) {
      pen.line(line, 0.014, [0.2, -0.62], [x, y + 0.12]);
      pen.ball(colors[i % colors.length], x, y, 0.11, 0.135);
      pen.disc(yard.pale, x - 0.04, y - 0.05, 0.022, 0.034);
    }
    pen.at(0, 0, 0.98, (p) => drawPerson(p, yard.wear(41), { ...STAND, hands: [[-0.14, -0.48], [0.2, -0.63]], mood: 'laugh' }), 0, false, RIM);
  },
  // Out for a walk, since nothing moves
  (pen, yard) => {
    pen.at(-0.2, 0, 0.98, (p) => drawPerson(p, yard.wear(42), { ...STAND, hands: [[-0.16, -0.5], [0.22, -0.46]], feet: [[-0.16, -0.02], [0.14, 0]], mood: 'smile' }), 0, false, RIM);
    pen.curve(yard.red, 0.02, [[0.02, -0.45], [0.16, -0.3], [0.38, -0.34]]);
    pen.at(0.44, 0, 0.5, (p) => drawDog(p, near(yard.look, 34, 0.7), yard.line, yard.red), 0, false, 0.052);
  },
  // Ice cream
  (pen, yard) => pen.at(0, 0, 0.72, (p) => drawPerson(p, { ...yard.wear(43), child: true }, { ...STAND, hands: [[-0.2, -0.42], [0.22, -0.66]], mood: 'laugh' }, {
    held: [null, (q) => {
      q.poly(yard.gold, [[-0.045, -0.02], [0.055, -0.02], [0.005, 0.12]], 0.024);
      q.ball(light(yard.look, yard.red, 0.45), 0.005, -0.06, 0.066, 0.066, 0, 0.024);
      q.ball(yard.pale, 0.005, -0.16, 0.056, 0.056, 0, 0.024);
    }],
  }), 0, false, 0.036),
  // Drums on what there is
  (pen, yard) => {
    pen.at(-0.14, 0, 0.98, (p) => drawPerson(p, yard.wear(44), { ...STAND, hands: [[0.08, -0.6], [0.32, -0.68]], arms: [1, 1], mood: 'shut' }, {
      held: [(q) => q.line(yard.line, 0.02, [0, 0], [0.14, 0.12]), (q) => q.line(yard.line, 0.02, [0, 0], [0.02, 0.18])],
    }), 0, false, RIM);
    pen.box(yard.red, 0.04, -0.48, 0.34, 0.24, 0.02);
    for (let i = 0; i < 4; i++) pen.line(yard.gold, 0.02, [0.06 + i * 0.08, -0.46], [0.1 + i * 0.08, -0.26]);
    pen.ball(yard.pale, 0.21, -0.48, 0.17, 0.045);
    for (const x of [0.08, 0.34]) pen.line(yard.steel, 0.03, [x, -0.24], [x, 0]);
  },
];

function checked(pen: Pen, car: Car, { dark, pale }: Yard, x0: number, x1: number, y0: number, y1: number, lines: number) {
  const cell = (y1 - y0) / lines;
  pen.clip(car.body, () => {
    pen.flat(pale, x0, y0, x1 - x0, y1 - y0);
    pen.ctx.fillStyle = dark;
    pen.ctx.beginPath();
    const count = Math.ceil((x1 - x0) / cell);
    for (let j = 0; j < lines; j++) for (let i = 0; i < count; i++) if ((i + j) % 2) pen.ctx.rect(x0 + i * cell, y0 + j * cell, Math.min(cell, x1 - x0 - i * cell), cell);
    pen.ctx.fill();
  });
}

/** `mode` tells where the checks go: a band only, doors as well, or the roof as well */
function taxi(pen: Pen, car: Car, yard: Yard, mode: number, fine: number, asleep: boolean, guests: readonly number[]) {
  const { look, line, a, b, dark, pale, gold, steel, red } = yard;
  const { half, body, windows, seats, wheels, band, lamp, doors, roof } = car;
  pen.disc(withAlpha(line, 0.3), 0.03, 0.02, half * 1.04, 0.09);
  // Bumpers
  for (const s of [-1, 1]) pen.limb(steel, [[s * (half - 0.12), -0.22], [s * (half + 0.03), -0.23]], [0.05, 0.05]);
  pen.form(a, body, 0.034);
  pen.clip(body, () => {
    pen.flat(b, -half - 0.1, -0.32, half * 2 + 0.2, 0.3);
    pen.disc(light(look, a, 0.35), roof[0] - 0.1, roof[1] + 0.02, 0.34, 0.035);
  });
  if (mode > 1) checked(pen, car, yard, -half, half, -1.6, Math.min(...windows.flat().map(([, y]) => y)) - 0.02, fine > 2 ? 4 : 3);
  if (mode > 0 && doors.length > 1) checked(pen, car, yard, doors[0] + 0.01, doors[1] - 0.01, BELT + 0.02, -0.18, fine > 2 ? 4 : 3);
  checked(pen, car, yard, -half - 0.05, half + 0.05, band[0], band[1], fine);
  for (const y of band) pen.clip(body, () => pen.line(line, 0.016, [-half, y], [half, y]));
  // Windows with people
  const glass = lerpColor(line, lerpColor(pale, near(look, 200, 0.7), 0.4), 0.34);
  for (const [i, points] of windows.entries()) {
    const trace = (c: Ctx) => {
      for (const point of points) c.lineTo(...point);
      c.closePath();
    };
    pen.form(glass, trace, 0.05, light(look, a, 0.55));
    const guest = guests[i] ?? 0;
    const driver = i === windows.length - 1;
    const person = (p: Pen) => p.at(seats[i], 0.04, 1.08, (q) => {
      const wear = yard.wear(i);
      if (driver) drawPerson(q, { ...wear, hat: asleep ? 'none' : 'cap', hatColor: b }, { hip: [0, -0.45], neck: [asleep ? 0.05 : 0, -0.74], hands: [[0.2, -0.64], [0.24, -0.66]], feet: [[0, 0], [0, 0]], mood: asleep ? 'sleep' : guest < 0.5 ? 'smile' : 'laugh', nod: asleep ? 0.3 : 0 });
      else drawPerson(q, { ...wear, child: guest < 0.3 }, { hip: [0, -0.45], neck: [0, -0.74], hands: [[0.12, -0.6], [0.16, -0.6]], feet: [[0, 0], [0, 0]], face: guest < 0.35 ? 0 : guest < 0.6 ? -1 : 1, mood: asleep ? 'sleep' : guest < 0.7 ? 'laugh' : 'smile' });
    }, 0, false, 0.03);
    if (!driver && guest > 0.94) pen.clip(trace, () => pen.at(seats[i], -0.52, 0.6, (p) => drawDog(p, near(look, 34, 0.7), line, red, true), 0, false, 0.045));
    else if (guest > 0.62 && !asleep) {
      pen.clip(trace, () => person(pen));
      // One arm hangs out
      const wear = yard.wear(i);
      const x = seats[i] + (driver ? 0.1 : -0.06);
      pen.limb(wear.top, [[x - 0.12, BELT - 0.06], [x, BELT - 0.03]], [0.04, 0.038]);
      pen.limb(wear.skin, [[x, BELT - 0.03], [x + 0.1, BELT + 0.07]], [0.03, 0.028]);
    } else pen.clip(trace, () => person(pen));
    const [x0, x1] = [Math.min(...points.map(([x]) => x)), Math.max(...points.map(([x]) => x))];
    if (pen.pixel > 60) pen.clip(trace, () => pen.facet(withAlpha(look.pale, 0.2), [x1 - 0.16, -1.5], [x1 - 0.06, -1.5], [x1 - 0.24, BELT], [x1 - 0.34, BELT]));
    pen.line(light(look, a, 0.55), 0.035, [x0, BELT - 0.05], [x1, BELT - 0.05]);
  }
  // Doors, handles, lamps
  for (const x of doors) pen.line(deep(look, a, 0.5), 0.018, [x, BELT], [x + 0.01, -0.22]);
  for (const x of doors.slice(0, 2)) pen.limb(steel, [[x - 0.16, -0.31], [x - 0.08, -0.31]], [0.02, 0.02], 0.014);
  pen.at(...lamp, 1, (p) => {
    p.ball(asleep ? light(look, a, 0.2) : light(look, gold, 0.55), 0, 0, 0.09, 0.11);
    if (asleep) p.arc(line, 0.026, 0, -0.01, 0.065, 0.2, Math.PI - 0.2);
    else {
      p.disc(look.pale, -0.02, -0.03, 0.035, 0.045);
      p.arc(line, 0.02, 0, 0, 0.12, -2.4, -0.7);
    }
  });
  pen.box(red, -half + 0.0, -0.52, 0.07, 0.13, 0.03);
  for (const [x, r] of wheels) {
    pen.clip((c) => c.rect(x - r * 1.5, -r * 1.02 - 0.17, r * 3, r + 0.17), () => pen.disc(deep(look, a, 0.55), x, -r, r * 1.24));
    pen.ball(line, x, -r, r, r, 0, 0.02);
    pen.ball(steel, x, -r, r * 0.6, r * 0.6, 0, 0.014);
    pen.disc(dark, x, -r, r * 0.22);
    for (let i = 0; i < 5; i++) pen.disc(line, ...polar(r * 0.42, (i / 5) * TAU + x, x, -r), r * 0.07);
  }
}

// scheme-mode: semantic — bg tints the road, foregrounds paint taxis and people
export const checkeredTaxiJam: PatternGenerator = {
  name: 'checkered-taxi-jam',
  displayName: 'Checkered Taxi Jam',
  description:
    'Round taxis with checked bands, doors and roofs stand in a jam that has become a party: soup from a roof, a tuba lesson, a wedding that changes cars, draughts, a chicken that pays exactly and one taxi that is asleep.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const taxiSize = getParam(options, paramDefs, 'taxiSize');
    const checks = getParam(options, paramDefs, 'checks');
    const jam = getParam(options, paramDefs, 'jam');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.212, 54) * taxiSize;
    const [slideX, slideY, firstCar, firstRoof, firstColor, roofStep, firstWalker] = rolls(forkRand(rand), 7);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, RIM);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const line = lerpColor(ink, look.brights[0], 0.05);
    const colors = paintsOf(look, 0.4, 0.74);
    const cold = look.single ? look.brights[0] : nearestHue(look.brights, 225);
    const road = night ? toned(look, lerpColor(bg, cold, 0.3), 0.24) : toned(look, lerpColor(bg, cold, 0.3), 0.82);
    pen.flat(road, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const lane = 1.74;
    const room = mix(3.35, 2.5, jam);
    const [offX, offY] = [(slideX - 0.5) * room, (slideY - 0.5) * lane + 0.9];
    const stride = pick([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], roofStep);
    for (let row = Math.floor((-halfY - offY) / lane) - 1; row <= Math.ceil((halfY - offY) / lane) + 2; row++) {
      const y = row * lane + offY;
      const way = wrap(row, 2) ? -1 : 1;
      // Lane marks
      const paint = lerpColor(road, night ? pale : line, night ? 0.3 : 0.16);
      for (let i = Math.floor(-halfX / 1.1) - 1; i * 1.1 < halfX + 1; i++) pen.facet(paint, [i * 1.1, y + 0.13], [i * 1.1 + 0.66, y + 0.13], [i * 1.1 + 0.64, y + 0.2], [i * 1.1 - 0.02, y + 0.2]);
      const shift = offX + wrap(row, 2) * room * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / room) - 1, Math.ceil((halfX - shift) / room) + 1];
      const yardAt = (col: number): Yard => {
        const [one, two] = rolls(cellAt(row, col, 1), 2);
        const at = wrap(col + row * 2 + Math.floor(firstColor * colors.length), colors.length);
        const a = distinct(road, [colors[at], ...colors], 60);
        const b = distinct(a, [...colors.slice(Math.floor(one * colors.length)), ...colors, pale], 80);
        const dark = two < 0.55 ? line : distinct(pale, [distinct(a, [...colors.slice(Math.floor(two * colors.length)), ...colors, line], 90), line], 150);
        return {
          look,
          line,
          a,
          b,
          dark,
          pale: lerpColor(pale, look.single ? pale : '#ffffff', 0.2),
          gold: near(look, 45, 0.78),
          steel: lerpColor(ink, pale, 0.66),
          red: near(look, 5, 0.5),
          wood: lerpColor(near(look, 28, 0.5), near(look, 36, 0.62), 0.4),
          leaf: toned(look, look.single ? look.brights[0] : nearestHue(look.brights, 140), 0.44),
          colors,
          wear: (k) => wearOf(look, wearAt(row, col, k), k < 10 ? lerpColor(line, pale, 0.3) : road, colors),
        };
      };
      const spots: { x: number; draw: () => void }[] = [];
      for (let col = from; col <= to; col++) {
        const x = shift + col * room;
        const [dx, look1, look2, g0, g1, g2, party, walk, tiny] = rolls(cellAt(row, col), 9);
        const kind = wrap((col * 2 + row * 3) * 3 + Math.floor(firstCar * CARS.length), CARS.length);
        const car = CARS[kind];
        const yard = yardAt(col);
        const story = wrap((col * 3 + row * 4) * stride + Math.floor(firstRoof * ROOFS.length), ROOFS.length);
        const asleep = wrap(col + row * 3, 7) === 3;
        const mode = look1 < (checks - 0.35) * 0.9 ? 2 : look1 < checks * 1.15 ? 1 : 0;
        const cx = x + (dx - 0.5) * (room - car.half * 2) * 0.5;
        spots.push({ x: cx, draw: () => pen.at(cx, y, 1, (p) => {
          const [mid, top] = car.roof;
          if (!asleep && party < 0.15 + jam * 0.85) p.at(mid, top + 0.02, 1, (q) => ROOFS[story](q, yard));
          // The sign on the roof says nothing, it only shines
          taxi(p, car, yard, mode, look2 < 0.35 ? 3 : 2, asleep, [g0, g1, g2]);
          if (asleep) p.at(mid + car.roof[2] * 0.7, top + 0.02, 1, (q) => nightCap(q, yard), 0.2);
        }, 0, way < 0) });
        // Somebody stands where two bumpers meet
        if (walk < jam * 0.8) {
          const who = wrap((col + row * 2) * 2 + Math.floor(firstWalker * WALKERS.length), WALKERS.length);
          const wx = x + room * 0.5;
          spots.push({ x: wx, draw: () => pen.at(wx, y + 0.1, 1, (p) => {
            p.disc(withAlpha(line, 0.25), 0, 0.01, 0.24, 0.035);
            WALKERS[who](p, yardAt(col + 100));
          }, 0, tiny < 0.5) });
        }
      }
      for (const spot of spots) spot.draw();
    }
    ctx.restore();
  },
};
