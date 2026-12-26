import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'buttonSize', label: 'Button Size', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'drawers', label: 'Drawers (cloth shelves to drawers)', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'customers', label: 'Customers', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top' | 'crown' | 'paper';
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
  /** Nothing below the hip, for people with a tail or behind a table */
  legless?: boolean;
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
  } else if (hat === 'crown') {
    pen.poly(color, [[-0.86, -0.5], [-1, -1.5], [-0.5, -1.04], [0, -1.66], [0.5, -1.04], [1, -1.5], [0.86, -0.5]]);
    for (const x of [-1, 0, 1]) pen.disc(light(look, color, 0.6), x, x ? -1.5 : -1.66, 0.14);
  } else if (hat === 'paper') {
    pen.poly(color, [[-1.4, -0.5], [0, -1.8], [1.4, -0.5]]);
    pen.facet(deep(look, color, 0.14), [0, -1.8], [1.4, -0.5], [0.2, -0.5]);
    pen.poly(light(look, color, 0.5), [[-1.4, -0.42], [-1.15, -0.8], [1.15, -0.8], [1.4, -0.42]]);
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
  if (!extra.legless) {
    leg(0);
    leg(1);
  }
  if (wear.legs === 'skirt' && !extra.legless) {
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
  const size = wear.child ? 0.15 : 0.112;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

// ── Stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Half of the picture, in drawing units */
  halfX: number;
  halfY: number;
  /** Line colour with a little of the palette */
  line: string;
  /** Strong colours at one brightness, for clothes and things */
  paints: string[];
}

/** Moves the origin to the middle of the picture and scales to drawing units. The pattern calls `ctx.restore()`. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): Stage {
  const { width, height } = options;
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
  return {
    pen: new Pen(ctx, look, unit, rim),
    look,
    halfX: width / 2 / unit,
    halfY: height / 2 / unit,
    line: lerpColor(look.ink, colors[0], 0.06),
    paints: colors.map((color) => toned(look, color, look.night ? 0.6 : 0.52)),
  };
}

// ── Cloth ─────────

const CLOTHS = ['stripes', 'bands', 'dots', 'checks', 'zigzag', 'diamonds', 'scales', 'gingham', 'waves', 'flowers', 'stars', 'triangles', 'slant', 'rings', 'plaid', 'leaves', 'bricks', 'hearts'] as const;
type Cloth = (typeof CLOTHS)[number];

/** Fills an area with a woven or printed pattern. Clip first. `s` is the size of one repeat. */
function drawCloth(pen: Pen, kind: Cloth, [base, mark, extra]: readonly [string, string, string], [x0, y0, x1, y1]: Area, size: number) {
  const { ctx, pixel } = pen;
  const s = Math.max(size, 5 / pixel);
  pen.flat(base, x0, y0, x1 - x0, y1 - y0);
  const [i0, i1, j0, j1] = [Math.floor(x0 / s) - 1, Math.ceil(x1 / s) + 1, Math.floor(y0 / s) - 1, Math.ceil(y1 / s) + 1];
  const each = (color: string, draw: (x: number, y: number, i: number, j: number) => void) => {
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) draw(i * s, j * s, i, j);
    ctx.fillStyle = color;
    ctx.fill();
  };
  const dot = (x: number, y: number, r: number) => {
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  };
  const odd = (n: number) => wrap(n, 2) === 1;
  const rows = (color: string, width: number, trace: (y: number) => void) => {
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) trace(j * s);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / pixel);
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    ctx.stroke();
  };
  if (kind === 'stripes') for (let i = i0; i <= i1; i++) {
    pen.flat(mark, i * s, y0, s * 0.5, y1 - y0);
    pen.flat(extra, i * s + s * 0.68, y0, s * 0.12, y1 - y0);
  }
  else if (kind === 'bands') for (let j = j0; j <= j1; j++) pen.flat(odd(j) ? mark : extra, x0, j * s, x1 - x0, s * 0.5);
  else if (kind === 'dots') {
    each(mark, (x, y, _, j) => dot(x + (odd(j) ? s / 2 : 0), y, s * 0.27));
  } else if (kind === 'checks') each(mark, (x, y, i, j) => {
    if (odd(i + j)) ctx.rect(x, y, s, s);
  });
  else if (kind === 'zigzag') for (const [color, shift] of [[mark, 0], [extra, 0.5]] as const) rows(color, s * 0.26, (y) => {
    for (let i = 0; i <= (i1 - i0) * 2; i++) ctx[i ? 'lineTo' : 'moveTo']((i0 + i / 2) * s, y + shift * s + (odd(i) ? -s * 0.22 : s * 0.22));
  });
  else if (kind === 'diamonds') {
    for (const [color, r] of [[mark, 0.5], [extra, 0.2]] as const) each(color, (x, y) => {
      ctx.moveTo(x, y - s * r);
      ctx.lineTo(x + s * r, y);
      ctx.lineTo(x, y + s * r);
      ctx.lineTo(x - s * r, y);
      ctx.closePath();
    });
  } else if (kind === 'scales') for (let j = j0; j <= j1 * 2; j++) {
    if (j * s * 0.5 > y1 + s) break;
    ctx.beginPath();
    for (let i = i0; i <= i1; i++) dot(i * s + (odd(j) ? s / 2 : 0), y1 - (j - j0) * s * 0.5 + s * 0.2, s * 0.5);
    ctx.fillStyle = odd(j) ? mark : base;
    ctx.fill();
    ctx.strokeStyle = extra;
    ctx.lineWidth = s * 0.09;
    ctx.stroke();
  }
  else if (kind === 'gingham') {
    for (let i = i0; i <= i1; i++) pen.flat(withAlpha(mark, 0.5), i * s, y0, s * 0.5, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(withAlpha(mark, 0.6), x0, j * s, x1 - x0, s * 0.5);
  } else if (kind === 'waves') for (const [color, shift, w] of [[mark, 0, 0.32], [extra, 0.5, 0.12]] as const) rows(color, s * w, (y) => {
    ctx.moveTo(i0 * s, y + shift * s);
    for (let i = i0; i <= i1; i++) ctx.quadraticCurveTo((i + 0.5) * s, y + shift * s + (odd(i) ? -s * 0.42 : s * 0.42), (i + 1) * s, y + shift * s);
  });
  else if (kind === 'flowers') {
    each(mark, (x, y, _, j) => {
      const cx = x + (odd(j) ? s / 2 : 0);
      for (let k = 0; k < 5; k++) dot(...polar(s * 0.2, (k / 5) * TAU, cx, y), s * 0.15);
    });
    each(extra, (x, y, _, j) => dot(x + (odd(j) ? s / 2 : 0), y, s * 0.12));
  } else if (kind === 'stars') each(mark, (x, y, _, j) => {
    const cx = x + (odd(j) ? s / 2 : 0);
    for (let k = 0; k < 10; k++) {
      const [a, b] = polar(s * (k % 2 ? 0.15 : 0.36), (k / 10) * TAU - Math.PI / 2, cx, y);
      if (k) ctx.lineTo(a, b);
      else ctx.moveTo(a, b);
    }
    ctx.closePath();
  });
  else if (kind === 'triangles') for (const [color, turn] of [[mark, 0], [extra, 1]] as const) each(color, (x, y, i, j) => {
    if (turn && odd(i + j)) return;
    const flip = turn ? 1 : 0;
    ctx.moveTo(x + flip * s * 0.5, y + (flip ? 0 : s));
    ctx.lineTo(x + s * 0.5 + flip * s * 0.5, y + (flip ? s : 0));
    ctx.lineTo(x + s + flip * s * 0.5, y + (flip ? 0 : s));
    ctx.closePath();
  });
  else if (kind === 'slant') {
    ctx.beginPath();
    const drop = y1 - y0;
    for (let x = x0 - drop - s; x < x1 + s; x += s) {
      ctx.moveTo(x, y1);
      ctx.lineTo(x + drop, y0);
      ctx.lineTo(x + drop + s * 0.48, y0);
      ctx.lineTo(x + s * 0.48, y1);
      ctx.closePath();
    }
    ctx.fillStyle = mark;
    ctx.fill();
  } else if (kind === 'rings') for (const [color, r] of [[mark, 0.44], [base, 0.3], [extra, 0.17]] as const) each(color, (x, y, _, j) => dot(x + (odd(j) ? s / 2 : 0), y, s * r));
  else if (kind === 'plaid') {
    for (let i = i0; i <= i1; i++) pen.flat(withAlpha(mark, 0.62), i * s, y0, s * 0.42, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(withAlpha(mark, 0.62), x0, j * s, x1 - x0, s * 0.42);
    for (let i = i0; i <= i1; i++) pen.flat(extra, i * s + s * 0.66, y0, s * 0.08, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(extra, x0, j * s + s * 0.66, x1 - x0, s * 0.08);
  } else if (kind === 'leaves') each(mark, (x, y, i, j) => {
    const cx = x + (odd(j) ? s / 2 : 0);
    const lean = odd(i + j) ? 1 : -1;
    ctx.moveTo(cx - lean * s * 0.32, y + s * 0.32);
    ctx.quadraticCurveTo(cx - lean * s * 0.34, y - s * 0.3, cx + lean * s * 0.32, y - s * 0.32);
    ctx.quadraticCurveTo(cx + lean * s * 0.34, y + s * 0.3, cx - lean * s * 0.32, y + s * 0.32);
  });
  else if (kind === 'bricks') each(mark, (x, y, _, j) => ctx.rect(x + (odd(j) ? s * 0.5 : 0) + s * 0.06, y + s * 0.1, s * 0.88, s * 0.8));
  else each(mark, (x, y, _, j) => {
    const cx = x + (odd(j) ? s / 2 : 0);
    const r = s * 0.3;
    ctx.moveTo(cx, y + r);
    ctx.bezierCurveTo(cx - r * 1.9, y - r * 0.2, cx - r * 0.9, y - r * 1.5, cx, y - r * 0.45);
    ctx.bezierCurveTo(cx + r * 0.9, y - r * 1.5, cx + r * 1.9, y - r * 0.2, cx, y + r);
  });
}

/** Three colours of one cloth that can be told apart */
function clothColors(look: Look, paints: readonly string[], a: number, b: number, c: number): [string, string, string] {
  const base = pick([...paints, look.pale], a);
  const rest = [...paints.slice(Math.floor(b * paints.length)), ...paints, look.pale, look.ink];
  const mark = distinct(base, rest, 95);
  const third = distinct(mark, [pick([...paints, look.pale], c), look.pale, look.ink, base].filter((color) => color !== base), 80);
  return [base, mark, third];
}

/** A form filled with cloth */
function clothForm(pen: Pen, trace: (ctx: Ctx) => void, kind: Cloth, colors: readonly [string, string, string], area: Area, size: number, rim = pen.rim, edge?: string) {
  pen.form(colors[0], trace, rim, edge);
  if (pen.pixel * size > 1.6) pen.clip(trace, () => drawCloth(pen, kind, colors, area, size));
}

// ── Animals on four legs. They look to the right and stand on y = 0; the back is about 0.5 high. ─────────

interface Beast {
  kind: 'dog' | 'cat' | 'cow' | 'sheep' | 'goat' | 'horse' | 'pig';
  coat: string;
  mark: string;
  belly: string;
  /** Ears, muzzle, hooves */
  dark: string;
  patches?: boolean;
}
type BeastPose = 'stand' | 'walk' | 'run' | 'sit' | 'lie';

function beastHead(pen: Pen, { kind, coat, mark, belly, dark, patches }: Beast, mood: 'calm' | 'happy' | 'sleep') {
  const { look } = pen;
  const eyeOn = (base: string) => distinct(base, [look.ink, look.pale], 90);
  if (kind === 'cat') {
    for (const [x, c] of [[-0.6, patches ? mark : coat], [0.55, coat]] as const) pen.poly(c, [[x - 0.4, -0.42], [x + (x < 0 ? -0.12 : 0.14), -1.32], [x + 0.42, -0.62]]);
    pen.ball(coat, 0, 0, 1.04, 0.86);
    if (patches) pen.clip((c) => c.ellipse(0, 0, 1.02, 0.84, 0, 0, TAU), () => pen.disc(mark, -0.62, -0.5, 0.6, 0.6));
    pen.disc(belly, 0.16, 0.34, 0.46, 0.34);
    for (const x of [-0.26, 0.6]) {
      if (mood === 'calm') pen.disc(eyeOn(coat), x, -0.08, 0.13, 0.19);
      else pen.arc(eyeOn(coat), 0.1, x, mood === 'happy' ? 0.04 : -0.12, 0.18, mood === 'happy' ? Math.PI * 1.1 : 0.1 * Math.PI, mood === 'happy' ? Math.PI * 1.9 : 0.9 * Math.PI);
    }
    pen.disc(dark, 0.18, 0.16, 0.12, 0.09);
    pen.curve(eyeOn(belly), 0.07, [[-0.06, 0.32], [0.06, 0.42], [0.18, 0.26], [0.3, 0.42], [0.42, 0.32]]);
    for (const s of [-1, 1]) for (const k of [0, 1]) pen.line(eyeOn(coat), 0.04, [0.16 + s * 0.55, 0.3 + k * 0.14], [0.16 + s * 1.15, 0.2 + k * 0.28]);
    return;
  }
  const shape: Record<Exclude<Beast['kind'], 'cat'>, { skull: Dot[]; ear: Dot[]; nose: Dot; eye: Dot }> = {
    dog: { skull: [[-0.7, -0.3], [-0.2, -0.86], [0.45, -0.66], [0.75, -0.2], [1.5, -0.08], [1.62, 0.3], [1.1, 0.56], [0.2, 0.62], [-0.55, 0.42]], ear: [[-0.42, -0.62], [-0.1, -0.5], [-0.12, 0.3], [-0.5, 0.62], [-0.86, 0.2], [-0.76, -0.34]], nose: [1.54, -0.02], eye: [0.46, -0.2] },
    cow: { skull: [[-0.62, -0.42], [0, -0.78], [0.62, -0.56], [1.2, 0.1], [1.56, 0.44], [1.4, 0.92], [0.92, 0.92], [0.2, 0.5], [-0.5, 0.3]], ear: [[-0.3, -0.5], [-0.8, -0.86], [-1.24, -0.62], [-0.86, -0.22]], nose: [1.36, 0.5], eye: [0.5, -0.12] },
    sheep: { skull: [[-0.4, -0.4], [0.2, -0.62], [0.72, -0.34], [1.16, 0.22], [1.2, 0.62], [0.74, 0.76], [0, 0.44]], ear: [[0, -0.36], [-0.5, -0.3], [-0.86, 0.04], [-0.4, 0.08]], nose: [1.1, 0.34], eye: [0.5, -0.08] },
    goat: { skull: [[-0.44, -0.4], [0.1, -0.7], [0.62, -0.42], [1.24, 0.26], [1.22, 0.66], [0.7, 0.7], [0, 0.42]], ear: [[-0.1, -0.4], [-0.66, -0.36], [-0.98, 0.02], [-0.4, 0.04]], nose: [1.2, 0.36], eye: [0.44, -0.12] },
    horse: { skull: [[-0.6, -0.3], [-0.1, -0.7], [0.5, -0.5], [1.3, 0.3], [1.6, 0.74], [1.3, 1.06], [0.86, 0.94], [0.2, 0.52], [-0.5, 0.4]], ear: [[-0.3, -0.5], [-0.34, -1.2], [0.1, -0.64]], nose: [1.42, 0.66], eye: [0.38, -0.14] },
    pig: { skull: [[-0.7, -0.4], [0, -0.8], [0.6, -0.5], [1.1, -0.2], [1.36, 0], [1.34, 0.42], [1, 0.52], [0.2, 0.66], [-0.6, 0.4]], ear: [[-0.3, -0.7], [0.1, -1.1], [0.36, -0.36], [-0.1, -0.3]], nose: [1.3, 0.12], eye: [0.42, -0.2] },
  };
  const { skull, ear, nose, eye } = shape[kind];
  if (kind === 'cow' || kind === 'goat') for (const s of kind === 'cow' ? [0, 1] : [0]) pen.limb(lerpColor(look.pale, dark, 0.25), kind === 'cow' ? [[-0.2 + s * 0.36, -0.62], [-0.34 + s * 0.6, -1], [-0.1 + s * 0.34, -1.26]] : [[0, -0.6], [-0.3, -1.1], [-0.8, -1.3]], [0.15, 0.12, 0.04]);
  if (kind === 'pig') pen.blob(coat, ear);
  pen.blob(coat, skull);
  if (patches) pen.clip((c) => traceSmooth(c, skull), () => pen.disc(mark, -0.1, -0.3, 0.62, 0.7, 0.4));
  if (kind === 'cow' || kind === 'dog' || kind === 'horse' || kind === 'pig') pen.clip((c) => traceSmooth(c, skull), () => pen.disc(kind === 'pig' ? mark : belly, nose[0], nose[1] + 0.24, kind === 'pig' ? 0.26 : 0.56, 0.5));
  if (kind === 'sheep') for (const [x, y, r] of [[-0.3, -0.5, 0.36], [0.12, -0.7, 0.32], [-0.5, -0.1, 0.34]]) pen.ball(belly, x, y, r);
  if (kind !== 'pig') pen.blob(kind === 'dog' || kind === 'sheep' ? dark : coat, ear);
  if (kind === 'dog') pen.disc(look.ink, nose[0], nose[1], 0.2, 0.16);
  else pen.disc(lerpColor(dark, look.ink, 0.5), nose[0] - 0.1, nose[1], 0.09, 0.07);
  const face = eyeOn(patches && kind === 'cow' ? mark : coat);
  if (mood === 'calm') pen.disc(face, eye[0], eye[1], 0.12, 0.16);
  else pen.arc(face, 0.1, eye[0], eye[1] + (mood === 'happy' ? 0.08 : -0.06), 0.17, mood === 'happy' ? Math.PI * 1.1 : 0.1 * Math.PI, mood === 'happy' ? Math.PI * 1.9 : 0.9 * Math.PI);
  if (kind === 'dog') pen.curve(look.ink, 0.07, [[1.42, 0.26], [1.1, 0.36], [0.82, 0.26]]);
  if (kind === 'goat') pen.limb(belly, [[0.86, 0.7], [0.8, 1.2]], [0.16, 0.03]);
}

function drawBeast(pen: Pen, beast: Beast, pose: BeastPose, mood: 'calm' | 'happy' | 'sleep' = 'calm') {
  const { kind, coat, mark, belly, dark, patches } = beast;
  const heavy = kind === 'cow' || kind === 'horse' || kind === 'pig';
  const hoof = kind === 'cat' || kind === 'dog' ? belly : dark;
  const far = deep(pen.look, coat, 0.18);
  const thick = heavy ? 0.055 : 0.042;
  const leg = (color: string, points: readonly Dot[]) => {
    pen.limb(color, points, points.map((_, i) => thick * (i ? 0.82 : 1.5)));
    const [x, y] = points[points.length - 1];
    pen.ball(hoof, x + 0.018, y - 0.004, thick * 1.05, thick * 0.72);
  };
  const tail = (points: readonly Dot[]) => {
    if (kind === 'horse') pen.limb(mark, points, [0.04, 0.07, 0.05, 0.02]);
    else pen.limb(coat, points, kind === 'cat' ? [0.034, 0.034, 0.034, 0.026] : [0.03, 0.024, 0.018, kind === 'cow' ? 0.034 : 0.02]);
  };
  const head = (x: number, y: number, size: number, turn = 0) => pen.at(x, y, size, (h) => beastHead(h, beast, mood), turn, false, 0.1);
  const size = kind === 'cat' ? 0.15 : kind === 'cow' ? 0.15 : kind === 'horse' ? 0.15 : 0.145;
  const marks = (trace: (c: Ctx) => void) => {
    pen.clip(trace, () => {
      if (kind !== 'sheep') pen.disc(belly, 0, -0.16, 0.3, 0.08);
      if (patches) for (const [x, y, rx, ry] of [[-0.2, -0.46, 0.13, 0.1], [0.14, -0.36, 0.1, 0.12], [-0.04, -0.2, 0.08, 0.06]]) pen.disc(mark, x, y, rx, ry, 0.3);
    });
  };
  const wool = (points: readonly Dot[]) => {
    for (const [x, y] of points) pen.ball(belly, x, y, 0.1);
    for (const [x, y] of points) pen.disc(belly, x, y, 0.088);
  };
  if (pose === 'sit') {
    tail(kind === 'cat' ? [[-0.2, -0.06], [-0.36, -0.03], [-0.42, -0.16], [-0.34, -0.3]] : [[-0.2, -0.06], [-0.32, -0.1], [-0.38, -0.2], [-0.4, -0.28]]);
    leg(far, [[0.12, -0.4], [0.17, -0.2], [0.17, -0.03]]);
    const body: Dot[] = [[0.06, -0.62], [0.2, -0.5], [0.18, -0.24], [0.12, -0.02], [-0.18, 0], [-0.29, -0.12], [-0.2, -0.36], [-0.08, -0.56]];
    pen.blob(coat, body);
    marks((c) => traceSmooth(c, body));
    pen.curve(deep(pen.look, coat, 0.5), 0.014, [[-0.16, -0.24], [0, -0.2], [0.04, -0.04]]);
    leg(coat, [[0.1, -0.42], [0.1, -0.2], [0.09, -0.03]]);
    head(0.1, -0.7, size * 1.1);
    return;
  }
  if (pose === 'lie') {
    tail([[-0.34, -0.1], [-0.48, -0.05], [-0.58, -0.08], [-0.62, -0.16]]);
    const body: Dot[] = [[-0.38, -0.05], [-0.36, -0.2], [-0.12, -0.3], [0.2, -0.27], [0.36, -0.14], [0.34, 0], [-0.3, 0]];
    pen.blob(coat, body);
    if (kind === 'sheep') wool([[-0.28, -0.14], [-0.12, -0.24], [0.06, -0.26], [0.2, -0.18], [0, -0.12], [-0.14, -0.1]]);
    pen.clip((c) => traceSmooth(c, body), () => {
      if (patches) pen.disc(mark, -0.1, -0.24, 0.12, 0.08);
    });
    leg(coat, [[0.2, -0.06], [0.42, -0.03]]);
    head(0.36, mood === 'sleep' ? -0.14 : -0.32, size, mood === 'sleep' ? 0.2 : 0);
    return;
  }
  const strides: Record<'stand' | 'walk' | 'run', readonly (readonly Dot[])[]> = {
    stand: [[[-0.2, -0.26], [-0.18, -0.02]], [[0.24, -0.26], [0.26, -0.02]], [[-0.28, -0.3], [-0.29, 0]], [[0.18, -0.28], [0.17, 0]]],
    walk: [[[-0.2, -0.26], [-0.14, -0.12], [-0.08, -0.02]], [[0.22, -0.26], [0.32, -0.14], [0.36, -0.03]], [[-0.27, -0.3], [-0.31, -0.14], [-0.38, 0]], [[0.18, -0.28], [0.14, -0.14], [0.08, 0]]],
    run: [[[-0.24, -0.3], [-0.38, -0.2], [-0.52, -0.16]], [[0.24, -0.28], [0.4, -0.24], [0.54, -0.2]], [[-0.28, -0.3], [-0.36, -0.14], [-0.5, -0.06]], [[0.22, -0.28], [0.36, -0.16], [0.5, -0.08]]],
  };
  const [a, b, c1, d] = strides[pose];
  leg(far, a);
  leg(far, b);
  tail(kind === 'cat' ? [[-0.32, -0.42], [-0.46, -0.48], [-0.5, -0.64], [-0.44, -0.76]] : kind === 'dog' ? [[-0.32, -0.44], [-0.42, -0.5], [-0.48, -0.6], [-0.47, -0.7]] : [[-0.34, -0.46], [-0.42, -0.4], [-0.43, -0.28], [-0.42, -0.16]]);
  const body: Dot[] = kind === 'pig' || kind === 'cow' ? [[-0.36, -0.42], [-0.2, -0.54], [0.12, -0.52], [0.34, -0.5], [0.36, -0.3], [0.2, -0.17], [-0.16, -0.16], [-0.34, -0.24]] : [[-0.34, -0.4], [-0.2, -0.51], [0.1, -0.48], [0.32, -0.52], [0.34, -0.32], [0.2, -0.21], [-0.14, -0.23], [-0.32, -0.26]];
  if (kind === 'horse' || kind === 'goat') pen.limb(coat, [[0.24, -0.42], [0.36, -0.6], [0.42, -0.76]], [0.12, 0.09, 0.07]);
  pen.blob(coat, body);
  marks((c) => traceSmooth(c, body));
  if (kind === 'sheep') wool([[-0.28, -0.32], [-0.26, -0.44], [-0.12, -0.52], [0.04, -0.52], [0.2, -0.5], [0.28, -0.38], [0.18, -0.26], [0.02, -0.23], [-0.14, -0.24], [-0.02, -0.38], [0.12, -0.38], [-0.14, -0.38]]);
  leg(coat, c1);
  leg(coat, d);
  if (kind === 'horse') {
    pen.limb(mark, [[0.36, -0.88], [0.26, -0.7], [0.2, -0.52]], [0.04, 0.05, 0.02]);
    head(0.45, -0.82, size, 0.1);
  } else if (kind === 'goat') head(0.43, -0.82, size * 0.9);
  else head(0.4, kind === 'cat' ? -0.6 : -0.58, size);
}

// ── Small birds, about one unit long. They look to the right and stand on y = 0. ─────────

function drawBird(pen: Pen, coat: string, wing: string, belly: string, beak: string, pose: 'stand' | 'fly' | 'sit' = 'stand') {
  const { look } = pen;
  const flying = pose === 'fly';
  if (pose === 'stand') for (const x of [-0.04, 0.1]) pen.line(beak, 0.035, [x, -0.24], [x + 0.02, 0], [x + 0.12, 0]);
  if (flying) pen.blob(deep(look, wing, 0.2), [[0.02, -0.52], [0.1, -0.86], [0.32, -1.08], [0.3, -0.72], [0.2, -0.48]]);
  pen.poly(wing, [[-0.3, -0.42], [-0.76, -0.4], [-0.72, -0.24], [-0.28, -0.26]]);
  const body: Dot[] = [[-0.4, -0.34], [-0.1, -0.54], [0.12, -0.72], [0.34, -0.74], [0.46, -0.58], [0.38, -0.36], [0.16, -0.17], [-0.16, -0.18]];
  pen.blob(coat, body);
  pen.clip((c) => traceSmooth(c, body), () => pen.disc(belly, 0.2, -0.22, 0.3, 0.17, -0.5));
  if (flying) pen.blob(wing, [[-0.12, -0.42], [-0.32, -0.8], [-0.56, -1.0], [-0.16, -0.94], [0.14, -0.62], [0.12, -0.42]]);
  else pen.blob(wing, [[0.1, -0.46], [-0.1, -0.5], [-0.46, -0.36], [-0.1, -0.24], [0.1, -0.32]]);
  pen.poly(beak, [[0.43, -0.65], [0.68, -0.57], [0.43, -0.52]]);
  pen.disc(distinct(coat, [look.ink, look.pale], 90), 0.32, -0.61, 0.036, 0.045);
}

// ── Poses for people ─────────

const STANCES = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.2, -1.04]], feet: [[-0.07, 0], [0.07, 0]], arms: [1, 1], face: 0, mood: 'laugh' },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -1.02], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  shrug: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.26, -0.68], [0.26, -0.68]], feet: [[-0.07, 0], [0.07, 0]], arms: [-1, 1], face: 0, mood: 'open' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.3, -0.88]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  look: { hip: [-0.02, -0.46], neck: [0.03, -0.77], hands: [[0.12, -0.56], [0.17, -0.55]], feet: [[-0.08, 0], [0.06, 0]] },
  walk: { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[0.14, -0.5], [-0.12, -0.5]], feet: [[-0.17, -0.02], [0.14, 0]] },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  carry: { hip: [0, -0.45], neck: [-0.02, -0.77], hands: [[0.24, -0.62], [0.27, -0.58]], feet: [[-0.15, -0.01], [0.13, 0]] },
  lift: { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.13, -1.08], [0.13, -1.08]], feet: [[-0.1, 0], [0.1, 0]], face: 0 },
  push: { hip: [-0.08, -0.42], neck: [0.12, -0.68], hands: [[0.38, -0.62], [0.4, -0.54]], feet: [[-0.36, 0], [-0.02, 0]], mood: 'puff' },
  pull: { hip: [-0.14, -0.4], neck: [-0.22, -0.7], hands: [[0.08, -0.58], [0.1, -0.54]], feet: [[0.02, 0], [0.14, 0]], mood: 'puff' },
  reach: { hip: [0, -0.46], neck: [0.04, -0.77], hands: [[0.2, -1.03], [0.28, -0.96]], feet: [[-0.1, 0], [0.08, 0]] },
  bend: { hip: [-0.1, -0.43], neck: [0.14, -0.6], hands: [[0.24, -0.34], [0.32, -0.36]], feet: [[-0.12, 0], [0.04, 0]] },
  kneel: { hip: [-0.06, -0.24], neck: [0.02, -0.55], hands: [[0.24, -0.36], [0.27, -0.32]], feet: [[-0.26, 0], [0.08, 0]] },
  crawl: { hip: [-0.2, -0.26], neck: [0.12, -0.33], hands: [[0.16, -0.02], [0.28, -0.02]], feet: [[-0.42, -0.01], [-0.36, -0.01]], arms: [1, 1], nod: -1.1 },
  /** On a seat at the height of 0.26 */
  sit: { hip: [-0.06, -0.28], neck: [-0.04, -0.6], hands: [[0.14, -0.34], [0.17, -0.32]], feet: [[0.17, 0], [0.22, 0]] },
  sitFront: { hip: [0, -0.28], neck: [0, -0.6], hands: [[-0.12, -0.32], [0.12, -0.32]], feet: [[-0.1, 0], [0.1, 0]], face: 0 },
  floor: { hip: [-0.1, -0.07], neck: [-0.12, -0.39], hands: [[0.1, -0.2], [0.14, -0.18]], feet: [[0.26, 0], [0.32, 0]] },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.16, -1.0], [0.18, -0.8]], feet: [[0.12, -0.14], [0.06, 0]] },
  dance: { hip: [0.02, -0.46], neck: [-0.03, -0.77], hands: [[-0.28, -0.9], [0.26, -0.96]], feet: [[-0.02, 0], [0.28, -0.14]], arms: [1, -1], legs: [1, -1], face: 0, mood: 'laugh' },
} satisfies Record<string, Pose>;

/** The same clothes on a child: no beard and no grey hair */
const young = (look: Look, wear: Wear): Wear => ({ ...wear, child: true, style: wear.style === 6 ? 7 : wear.style, hair: look.hairs.includes(wear.hair) ? wear.hair : distinct(wear.skin, look.hairs, 60), build: Math.min(wear.build, 1.1) });

/** Puts a person on the ground at a place, `size` units tall */
const actor = (pen: Pen, wear: Wear, pose: Pose, x: number, y: number, size: number, mirror = false, extra?: Extras, turn = 0) => pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), turn, mirror, 0.05);

const heartAt = (x: number, y: number, r: number) => (c: Ctx) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.45);
  c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
};
const starAt = (x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) {
    const [a, b] = polar(i % 2 ? r * inner : r, (i / points) * Math.PI + turn, x, y);
    if (i) c.lineTo(a, b);
    else c.moveTo(a, b);
  }
  c.closePath();
};
/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── Buttons. Each is one unit in radius. ─────────

const BUTTONS = ['plain', 'rimmed', 'flower', 'star', 'heart', 'square', 'swirl', 'toggle', 'pie', 'anchor', 'scallop', 'ladybird', 'wheel', 'hexagon', 'eye', 'cat', 'sun', 'moon', 'split', 'pearl', 'leaf', 'target', ...(['dots', 'stripes', 'gingham', 'zigzag', 'stars', 'plaid', 'waves', 'checks'] as const)] as const;
type ButtonKind = (typeof BUTTONS)[number];

const petals = (count: number, r: number, bump: number) => (c: Ctx) => {
  for (let k = 0; k < count; k++) {
    const [x, y] = polar(r, (k / count) * TAU);
    c.moveTo(x + bump, y);
    c.arc(x, y, bump, 0, TAU);
  }
};
const anchor = (pen: Pen, color: string) => {
  pen.arc(color, 0.12, 0, -0.5, 0.13, 0, TAU);
  pen.line(color, 0.15, [0, -0.36], [0, 0.56]);
  pen.line(color, 0.13, [-0.28, -0.18], [0.28, -0.18]);
  pen.arc(color, 0.15, 0, 0.08, 0.5, 0.25, Math.PI - 0.25);
};

function drawButton(pen: Pen, kind: ButtonKind, [base, mark, extra]: readonly [string, string, string], four: boolean) {
  const { look } = pen;
  const [dark, shine] = [deep(look, base, 0.42), light(look, base, 0.6)];
  const small = pen.pixel < 7;
  if (!small) pen.disc(withAlpha(look.ink, 0.22), 0.08, 0.14, 1.02);
  let holes = true;
  const round = (color = base) => pen.ball(color, 0, 0, 1);
  const cloth = CLOTHS.find((name) => name === kind);
  if (cloth) {
    clothForm(pen, (c) => c.arc(0, 0, 1, 0, TAU), cloth, [base, mark, extra], [-1, -1, 1, 1], 0.56);
    pen.arc(dark, 0.08, 0, 0, 0.86, 0, TAU);
    holes = false;
  } else if (kind === 'flower') {
    pen.form(base, petals(6, 0.62, 0.42), 0.16);
    pen.disc(base, 0, 0, 0.6);
    pen.ball(mark, 0, 0, 0.44, 0.44, 0, 0.05);
  } else if (kind === 'star') {
    pen.form(base, starAt(0, 0.04, 1.2, 5, 0.62));
    pen.stroke(mark, 0.09, starAt(0, 0.04, 0.88, 5, 0.62));
  } else if (kind === 'heart') pen.form(base, heartAt(0, 0.06, 0.94));
  else if (kind === 'square') {
    pen.box(base, -0.88, -0.88, 1.76, 1.76, 0.24);
    pen.box(mark, -0.6, -0.6, 1.2, 1.2, 0.14, 0.04);
  } else if (kind === 'hexagon') {
    pen.poly(base, Array.from({ length: 6 }, (_, k) => polar(1.05, (k / 6) * TAU)));
    pen.poly(mark, Array.from({ length: 6 }, (_, k) => polar(0.68, (k / 6) * TAU)), 0.04);
  } else if (kind === 'toggle') {
    pen.limb(base, [[-0.95, 0.42], [0, 0], [0.95, -0.42]], [0.2, 0.4, 0.2]);
    pen.line(shine, 0.09, [-0.5, 0.02], [0.4, -0.36]);
    pen.limb(mark, [[-0.14, -0.34], [0, 0], [0.14, 0.34]], [0.08, 0.08, 0.08], 0.04);
    return;
  } else if (kind === 'leaf') {
    pen.form(base, (c) => {
      c.moveTo(-0.95, 0.75);
      c.bezierCurveTo(-1.2, -0.7, 0.1, -1.1, 0.95, -0.85);
      c.bezierCurveTo(1.1, 0.3, 0.4, 1.15, -0.95, 0.75);
    });
    pen.line(dark, 0.08, [-0.9, 0.7], [0.72, -0.62]);
  } else if (kind === 'cat') {
    for (const s of [-1, 1]) pen.poly(base, [[s * 0.86, -0.3], [s * 0.78, -1.15], [s * 0.2, -0.82]]);
    round();
    for (const s of [-1, 1]) for (const y of [0.3, 0.5]) pen.line(dark, 0.06, [s * 0.36, y], [s * 0.76, y - 0.06]);
    pen.disc(mark, 0, 0.26, 0.13, 0.1);
  } else if (kind === 'sun') {
    pen.form(mark, starAt(0, 0, 1.12, 12, 0.72));
    pen.ball(base, 0, 0, 0.7, 0.7, 0, 0.05);
  } else if (kind === 'scallop') {
    pen.form(base, petals(12, 0.82, 0.24), 0.14);
    pen.disc(base, 0, 0, 0.9);
    pen.arc(mark, 0.1, 0, 0, 0.6, 0, TAU);
  } else if (kind === 'eye') {
    round(look.pale);
    pen.ball(mark, 0, 0, 0.6, 0.6, 0, 0.05);
  } else if (kind === 'moon') {
    round();
    pen.form(mark, (c) => {
      c.arc(0, 0, 0.72, 0.6, TAU - 0.6);
      c.quadraticCurveTo(-0.3, 0, 0.72 * Math.cos(0.6), 0.72 * Math.sin(0.6));
    }, 0);
    pen.form(extra, starAt(0.42, 0, 0.26), 0);
    holes = false;
  } else {
    round();
    if (kind === 'swirl') pen.curve(mark, 0.16, Array.from({ length: 22 }, (_, i) => polar(0.08 + i * 0.036, i * 0.62)));
    else if (kind === 'pie') for (let k = 0; k < 4; k++) pen.form(mark, (c) => {
      c.moveTo(0, 0);
      c.arc(0, 0, 0.96, (k / 4) * TAU, ((k + 0.5) / 4) * TAU);
    }, 0);
    else if (kind === 'anchor') {
      pen.arc(shine, 0.09, 0, 0, 0.84, 0, TAU);
      anchor(pen, deep(look, base, 0.62));
    } else if (kind === 'ladybird') {
      pen.clip((c) => c.arc(0, 0, 0.97, 0, TAU), () => pen.flat(look.ink, -1, -1, 2, 0.6));
      pen.line(look.ink, 0.1, [0, -0.5], [0, 0.96]);
      for (const s of [-1, 1]) for (const [x, y] of [[0.52, -0.1], [0.42, 0.46]]) pen.disc(look.ink, s * x, y, 0.17);
    } else if (kind === 'wheel') for (let k = 0; k < 10; k++) pen.line(mark, 0.12, polar(0.44, (k / 10) * TAU), polar(0.9, (k / 10) * TAU));
    else if (kind === 'split') pen.form(mark, (c) => c.arc(0, 0, 0.97, -0.8, Math.PI - 0.8), 0);
    else if (kind === 'target') for (const [color, r] of [[mark, 0.76], [base, 0.54], [extra, 0.34]] as const) pen.disc(color, 0, 0, r);
    else if (kind === 'rimmed') pen.arc(mark, 0.2, 0, 0, 0.82, 0, TAU);
    else if (kind === 'pearl') {
      pen.disc(light(look, base, 0.36), -0.12, -0.12, 0.78);
      pen.disc(look.pale, -0.34, -0.38, 0.26, 0.18, -0.6);
    } else pen.arc(dark, 0.08, 0, 0, 0.68, 0, TAU);
    holes = kind !== 'anchor' && kind !== 'ladybird' && kind !== 'pearl';
  }
  if (holes) {
    const [hole, d] = [look.night ? look.ink : deep(look, base, 0.75), four ? 0.17 : 0.2];
    for (const [x, y] of four && !small ? [[-d, -d], [d, -d], [-d, d], [d, d]] : [[-d, 0], [d, 0]]) pen.disc(hole, x, y, small ? 0.16 : 0.115);
  }
  if (!small) pen.arc(shine, 0.1, 0, 0, 0.8, Math.PI * 1.08, Math.PI * 1.42);
}

// ── Shop scenes. y = 0 is the floor, the counter is in the middle. ─────────

const TOP = -0.42;

interface Shop {
  pen: Pen;
  look: Look;
  line: string;
  wood: string;
  paints: readonly string[];
  /** Draws a button at a place; `n` chooses which */
  button(n: number, x: number, y: number, r: number, pen?: Pen, kind?: ButtonKind): void;
  /** Customers come in this order; the 0th is always there */
  guest(k: number, pose: Pose, x: number, y: number, options?: { mirror?: boolean; extra?: Extras; change?: Partial<Wear>; child?: boolean; coat?: boolean; size?: number }): void;
  /** The shopkeeper, with an apron full of buttons */
  keeper(pose: Pose, x: number, y: number, mirror?: boolean, extra?: Extras): void;
  counter(x: number, w: number, n: number): void;
  ladder(x: number, y: number): void;
}

const bubble = (pen: Pen, x: number, y: number, r: number, to: Dot) => {
  pen.poly(pen.look.pale, [[x - 0.05, y + r * 0.7], to, [x + 0.05, y + r * 0.7]]);
  pen.ball(pen.look.pale, x, y, r * 1.15, r);
  pen.facet(pen.look.pale, [x - 0.04, y + r * 0.6], between([x, y], to, 0.72), [x + 0.04, y + r * 0.6]);
};

const SCENES: readonly ((shop: Shop) => void)[] = [
  // She brought the whole coat for one button
  (s) => {
    s.keeper(STANCES.lift, 0.22, -0.12, false, { held: [(p) => s.button(3, 0.12, -0.12, 0.13, p), null] });
    s.counter(0.24, 0.9, 0);
    s.guest(0, STANCES.carry, -0.92, 0, { change: { hat: 'straw' } });
    const coat = distinct(s.look.pale, [s.paints[0]], 50);
    s.pen.at(0.18, 0.12, 1, (p) => {
      clothForm(p, (c) => {
        for (const [i, dot] of ([[-0.74, -0.86], [-0.58, -0.86], [-0.42, -0.68], [-0.38, -0.4], [-0.47, -0.4], [-0.5, -0.58], [-0.46, -0.16], [-0.86, -0.16], [-0.82, -0.58], [-0.85, -0.4], [-0.94, -0.4], [-0.9, -0.68]] as Dot[]).entries()) if (i) c.lineTo(...dot);
        else c.moveTo(...dot);
        c.closePath();
      }, 'plaid', [coat, light(s.look, coat, 0.55), s.look.pale], [-1, -0.9, -0.3, -0.1], 0.14);
      p.line(s.line, 0.018, [-0.66, -0.84], [-0.66, -0.17]);
      for (const y of [-0.7, -0.41, -0.27]) s.button(3, -0.6, y, 0.045, p);
      // The thread is all that is left of the one she lost
      p.curve(s.line, 0.014, [[-0.6, -0.57], [-0.56, -0.54], [-0.6, -0.51]]);
    });
    s.button(9, 0.3, TOP - 0.06, 0.06);
    s.guest(1, STANCES.look, 0.86, 0, { mirror: true });
  },
  // The sailor wants an anchor and nothing else
  (s) => {
    s.keeper(STANCES.shrug, 0.24, -0.12, true);
    s.counter(0.16, 1.0, 1);
    s.guest(0, STANCES.point, -0.52, 0, { coat: false, change: { hat: 'cap', hatColor: near(s.look, 215, 0.4), top: s.look.pale, trim: near(s.look, 215, 0.4), cloth: 1 } });
    bubble(s.pen, -0.72, -1.04, 0.17, [-0.52, -0.78]);
    s.pen.at(-0.72, -1.03, 0.13, (p) => anchor(p, near(s.look, 215, 0.36)));
    for (const [i, x] of [-0.2, 0, 0.2, 0.42].entries()) s.button(i * 5 + 1, x, TOP - 0.07, 0.07);
    s.guest(2, STANCES.stand, 0.92, 0, { child: true });
    s.guest(1, STANCES.look, -0.98, 0, {});
  },
  // The shopkeeper knows every drawer
  (s) => {
    s.ladder(-0.42, 0);
    s.keeper(STANCES.climb, -0.44, -0.42, false);
    s.counter(0.42, 0.8, 2);
    s.guest(0, STANCES.point, 0.0, 0, { mirror: true });
    s.button(12, 0.28, TOP - 0.07, 0.07);
    s.button(17, 0.56, TOP - 0.085, 0.085);
    s.guest(1, STANCES.carry, 1.0, 0, { mirror: true, extra: { held: [null, (p) => p.box(s.paints[1 % s.paints.length], -0.02, -0.16, 0.24, 0.2, 0.02)] } });
    s.guest(2, STANCES.cheer, -0.94, 0, { child: true });
  },
  // A child has built a town
  (s) => {
    s.keeper(STANCES.stand, 0.42, -0.12, true);
    s.counter(0.3, 1.0, 3);
    const tower = (x: number, y: number, floors: number, w: number, n: number) => {
      for (let k = 0; k < floors; k++) {
        const color = s.paints[wrap(n + k, s.paints.length)];
        s.pen.box(color, x - w, y - (k + 1) * 0.055, w * 2, 0.05, 0.02);
        s.pen.line(light(s.look, color, 0.5), 0.012, [x - w * 0.7, y - (k + 0.66) * 0.055], [x + w * 0.2, y - (k + 0.66) * 0.055]);
      }
      s.button(n, x, y - floors * 0.055 - w * 0.95, w * 0.95);
    };
    tower(-0.06, TOP, 5, 0.08, 1);
    tower(0.12, TOP, 2, 0.07, 6);
    tower(0.68, TOP, 3, 0.07, 14);
    s.guest(0, STANCES.kneel, -0.86, 0, { child: true, coat: false });
    tower(-0.58, 0.02, 6, 0.09, 2);
    tower(-0.38, 0.03, 3, 0.08, 9);
    s.guest(1, STANCES.shrug, 1.0, 0, {});
  },
  // The magpie pays cash
  (s) => {
    const gold = near(s.look, 46, 0.8);
    s.keeper(STANCES.reach, -0.16, -0.12, false);
    s.counter(0.1, 1.1, 4);
    s.pen.at(0.38, TOP, 0.46, (p) => {
      drawBird(p, p.look.ink, lerpColor(p.look.ink, near(p.look, 215, 0.4), 0.45), p.look.pale, lerpColor(p.look.ink, p.look.pale, 0.35));
      p.ball(gold, 0.74, -0.56, 0.12, 0.12, 0, 0.03);
    }, 0, true);
    for (let k = 0; k < 4; k++) s.pen.ball(gold, 0.02 + (k % 2) * 0.01, TOP - 0.02 - k * 0.035, 0.07, 0.026);
    s.button(9, -0.22, TOP - 0.08, 0.08, s.pen, 'pearl');
    s.guest(0, STANCES.look, 0.92, 0, { mirror: true });
    s.guest(1, STANCES.shrug, -0.72, 0, {});
    s.guest(2, STANCES.stand, -1.04, 0, { child: true });
  },
  // The right button is on the cat
  (s) => {
    s.keeper(STANCES.shrug, 0.5, -0.12, true);
    s.counter(0.2, 1.0, 5);
    s.pen.at(0.08, TOP, 0.62, (p) => drawBeast(p, { kind: 'cat', coat: near(p.look, 30, 0.62), mark: near(p.look, 24, 0.4), belly: p.look.pale, dark: near(p.look, 8, 0.4), patches: true }, 'sit', 'happy'), 0, true, 0.04);
    s.pen.limb(s.paints[1 % s.paints.length], [[-0.05, TOP - 0.36], [0.02, TOP - 0.32], [0.1, TOP - 0.35]], [0.02, 0.022, 0.02], 0.012);
    s.button(3, 0.02, TOP - 0.27, 0.065);
    s.guest(0, STANCES.point, -0.56, 0, {});
    bubble(s.pen, -0.7, -1.04, 0.15, [-0.54, -0.8]);
    s.button(3, -0.7, -1.04, 0.1);
    s.guest(1, STANCES.wave, 1.0, 0, { mirror: true });
  },
  // Cloth by the arm's length
  (s) => {
    s.keeper(STANCES.stand, 0.3, -0.12);
    s.counter(0.12, 1.1, 6);
    const [a, b] = [s.paints[0], s.paints[1 % s.paints.length]];
    clothForm(s.pen, (c) => {
      c.moveTo(-0.62, -0.62);
      c.quadraticCurveTo(-0.4, -0.36, -0.1, TOP - 0.03);
      c.lineTo(0.2, TOP - 0.02);
      c.lineTo(0.16, TOP + 0.16);
      c.quadraticCurveTo(-0.3, TOP + 0.24, -0.62, -0.46);
      c.closePath();
    }, 'flowers', [a, s.look.pale, b], [-0.7, -0.7, 0.3, 0], 0.12);
    s.pen.limb(b, [[0.12, TOP - 0.08], [0.6, TOP - 0.08]], [0.085, 0.085]);
    s.pen.ball(s.look.pale, 0.62, TOP - 0.08, 0.045, 0.085);
    s.guest(0, STANCES.carry, -0.82, 0, {});
    s.guest(1, STANCES.look, 1.0, 0, { mirror: true });
    s.guest(2, STANCES.stand, -1.06, 0.03, { child: true });
  },
  // Buttons by weight, and a dog who needs three
  (s) => {
    s.keeper(STANCES.wave, -0.02, -0.12, true);
    s.counter(-0.06, 0.9, 7);
    const metal = near(s.look, 44, 0.66);
    s.pen.line(metal, 0.035, [0.16, TOP], [0.16, TOP - 0.34]);
    s.pen.line(metal, 0.03, [-0.06, TOP - 0.26], [0.38, TOP - 0.36]);
    for (const [x, y] of [[-0.06, TOP - 0.1], [0.38, TOP - 0.2]]) {
      s.pen.line(metal, 0.012, [x, y - 0.16], [x - 0.09, y]);
      s.pen.line(metal, 0.012, [x, y - 0.16], [x + 0.09, y]);
      for (const [i, dx] of [-0.05, 0.03, 0].entries()) s.button(i * 4 + Math.round(x * 10), x + dx, y - 0.03 - (i === 2 ? 0.05 : 0), 0.045);
      s.pen.form(metal, (c) => c.arc(x, y, 0.1, 0, Math.PI));
    }
    s.guest(0, STANCES.look, -0.82, 0, {});
    s.pen.at(0.78, 0, 0.72, (p) => {
      drawBeast(p, { kind: 'dog', coat: near(p.look, 34, 0.68), mark: near(p.look, 24, 0.4), belly: p.look.pale, dark: near(p.look, 24, 0.34) }, 'stand', 'happy');
      clothForm(p, (c) => traceSmooth(c, [[-0.3, -0.5], [0, -0.53], [0.26, -0.52], [0.27, -0.28], [0.1, -0.17], [-0.2, -0.17], [-0.32, -0.3]]), 'gingham', [p.look.pale, s.paints[0], s.paints[0]], [-0.35, -0.6, 0.3, -0.1], 0.12);
      for (const [i, x] of [-0.18, 0, 0.18].entries()) if (i < 2) s.button(3, x, -0.3, 0.05, p);
      else p.line(p.look.ink, 0.016, [x - 0.02, -0.3], [x + 0.04, -0.25]);
    }, 0, true, 0.03);
    s.guest(1, STANCES.stand, 1.12, 0.02, {});
  },
];

// scheme-mode: semantic — bg tints the shop, foregrounds are buttons and coats
export const buttonShopCounter: PatternGenerator = {
  name: 'button-shop-counter',
  displayName: 'Button Shop Counter',
  description:
    'A drawer for every button, with one on the front to show it: a lady brings her coat, a sailor wants an anchor, a child builds a town, a magpie pays cash, and the right button turns out to be on the cat.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const buttonSize = getParam(options, paramDefs, 'buttonSize');
    const drawers = getParam(options, paramDefs, 'drawers');
    const customers = getParam(options, paramDefs, 'customers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4, 70);
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.016);
    const [slideX, slideY, first, step, hueRoll, kindRoll] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const wallAt = forkPlaces(rand);
    const [across, down] = [2.5, 1.62];
    const [offX, offY] = [(slideX - 0.5) * across, 0.5 + (slideY - 0.5) * 0.4];
    const stride = pick([1, 3, 5], step);
    const wood = near(look, 28, night ? 0.4 : 0.48);
    const wall = toned(look, lerpColor(bg, wood, 0.55), night ? 0.2 : 0.42);
    const front = night ? toned(look, lerpColor(bg, wood, 0.4), 0.3) : lerpColor(bg, near(look, 34, 0.76), 0.2);
    const floor = night ? toned(look, lerpColor(bg, wood, 0.4), 0.38) : lerpColor(bg, wood, 0.34);
    pen.flat(wall, -halfX, -halfY, halfX * 2, halfY * 2);

    /** The wall is filled in whole drawers from the floor up */
    const [bayW, wallH] = [across / 2, 1.42];
    const cols = Math.max(2, Math.round(bayW / (0.31 * buttonSize)));
    const lines = Math.max(3, Math.round(wallH / (0.285 * buttonSize)));
    const [dw, dh] = [bayW / cols, wallH / lines];
    const radius = Math.min(dw, dh) * 0.37;
    /** Neighbours get colours that are far apart in the palette */
    const hueAt = (n: number) => paints[Math.floor(wrap(n * 0.618 + hueRoll, 1) * paints.length)];
    const buttonColors = (n: number, on: string): [string, string, string] => {
      const base = distinct(on, [hueAt(n), hueAt(n + 2), ink, pale], 60);
      const mark = distinct(base, [wrap(n, 2) ? pale : hueAt(n + 1), pale, ink], 90);
      return [base, mark, distinct(mark, [hueAt(n + 3), base, ink, pale], 80)];
    };
    const kindOf = (n: number): ButtonKind => BUTTONS[wrap(n * 7 + Math.floor(kindRoll * BUTTONS.length), BUTTONS.length)];
    const buttonOn = (p: Pen, n: number, x: number, y: number, r: number, on: string, kind = kindOf(n)) => p.at(x, y, r, (b) => {
      const colors = buttonColors(n, on);
      if (kind === 'anchor' || kind === 'sun') colors[0] = distinct(on, [near(look, 46, 0.72), colors[0]], 50);
      if (kind === 'ladybird') colors[0] = distinct(ink, [near(look, 4, 0.48), pale], 60);
      drawButton(b, kind, colors, wrap(n, 3) > 0);
    }, 0, false, 0.11);

    const rowsOf: number[] = [];
    for (let row = Math.floor((-halfY - offY) / down) - 1; offY + row * down - 1.6 < halfY; row++) if (offY + row * down > -halfY - 0.3) rowsOf.push(row);
    for (const row of rowsOf) {
      const y = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      // Wall, two bays for every group of people
      const first2 = Math.floor((-halfX - shift) / bayW) - 1;
      for (let bay = first2; shift + bay * bayW < halfX; bay++) {
        const x0 = shift + bay * bayW;
        if (x0 + bayW < -halfX) continue;
        const [what] = rolls(wallAt(row, bay), 1);
        const top = y - wallH - 0.08;
        if (what < 0.12 + drawers * 0.88) for (let j = 0; j < lines; j++) for (let i = 0; i < cols; i++) {
          const [dx, dy] = [x0 + i * dw, top + j * dh];
          if (dx > halfX || dx + dw < -halfX || dy > halfY || dy + dh < -halfY) continue;
          const n = bay * 13 + i * 5 + j * 11 + row * 3;
          const card = wrap(i + j, 2) ? front : lerpColor(front, wood, night ? 0.24 : 0.2);
          pen.box(card, dx + dw * 0.05, dy + dh * 0.05, dw * 0.9, dh * 0.9, 0.02, 0.012);
          buttonOn(pen, n, dx + dw / 2, dy + dh * 0.45, radius, card);
          pen.line(deep(look, wood, 0.4), 0.022, [dx + dw * 0.36, dy + dh * 0.885], [dx + dw * 0.64, dy + dh * 0.885]);
        }
        else for (let j = 0; j < 3; j++) {
          const [sy, h] = [top + ((j + 1) * wallH) / 3, wallH / 3];
          pen.flat(lerpColor(front, wood, 0.3), x0 + 0.03, sy - h + 0.03, bayW - 0.06, h - 0.03);
          for (let i = 0; i < 5; i++) {
            const n = bay * 7 + i * 3 + j * 5 + row;
            const cx = x0 + ((i + 0.5) * bayW) / 5;
            const [base, mark, extra] = buttonColors(n, front);
            if (wrap(n, 4) === 0) {
              // A card of buttons
              pen.box(pale, cx - 0.1, sy - 0.36, 0.2, 0.34, 0.015);
              for (let k = 0; k < 6; k++) buttonOn(pen, n, cx + (k % 2 ? 0.045 : -0.045), sy - 0.3 + Math.floor(k / 2) * 0.1, 0.036, pale);
            } else {
              const tall = 0.32 + wrap(n, 3) * 0.035;
              clothForm(pen, (c) => c.roundRect(cx - 0.085, sy - tall, 0.17, tall, 0.03), CLOTHS[wrap(n * 5, CLOTHS.length)], [base, mark, extra], [cx - 0.09, sy - tall, cx + 0.09, sy], 0.095);
              pen.ball(pale, cx, sy - tall, 0.085, 0.032);
            }
          }
          pen.box(wood, x0, sy - 0.02, bayW, 0.05, 0.01);
        }
        pen.box(light(look, wood, 0.1), x0 - 0.03, top - 0.03, 0.06, wallH + 0.06, 0.01);
      }
      // Floor and the beam over the next wall
      pen.flat(floor, -halfX, y - 0.09, halfX * 2, 0.17);
      pen.flat(deep(look, wood, 0.3), -halfX, y + 0.08, halfX * 2, 0.05);
      pen.line(line, 0.016, [-halfX, y - 0.09], [halfX, y - 0.09]);
      pen.line(line, 0.016, [-halfX, y + 0.08], [halfX, y + 0.08]);
      for (let col = Math.floor((-halfX - shift) / across) - 1; shift + (col - 0.7) * across < halfX; col++) {
        const cx = shift + (col + 0.5) * across;
        if (cx < -halfX - across * 0.6 || cx > halfX + across * 0.6) continue;
        const serial = col + row * 3;
        const [turn] = rolls(placeAt(row, col), 1);
        const hues = paints.map((_, i) => paints[wrap(i + serial, paints.length)]);
        pen.at(cx, y, 1, (at) => {
          const button: Shop['button'] = (n, x, by, r, p = at, kind) => buttonOn(p, n + serial * 5, x, by, r, wood, kind);
          cycle(SCENES, serial * stride, first)({
            pen: at, look, line, wood, paints: hues, button,
            guest: (k, pose, x, gy, { mirror = false, extra = {}, change = {}, child = false, coat = true, size = 1 } = {}) => {
              const own = crowdAt(row, col, k);
              const wear = wearOf(look, own, front, paints);
              const [cut, plan] = rolls(own, 2);
              if (k > 0 && k / 3.4 >= customers) return;
              const colors = clothColors(look, [distinct(wear.skin, [hues[k % hues.length], hues[(k + 2) % hues.length], pale], 60)], 0, 0, cut);
              const dressed: Wear = { ...wear, ...(coat ? { top: colors[0], cloth: 0 } : {}), ...change };
              const coatOn = (p: Pen) => {
                const w = dressed.build * 0.02;
                clothForm(p, (c) => traceSmooth(c, [[-0.075 - w, 0.02], [0, 0.03], [0.075 + w, 0.02], [0.1 + w, 0.28], [0.15 + w, 0.56], [0, 0.58], [-0.15 - w, 0.56], [-0.1 - w, 0.28]]), CLOTHS[wrap(Math.floor(plan * CLOTHS.length) + k * 5, CLOTHS.length)], colors, [-0.22, 0, 0.22, 0.6], 0.11, 0.02);
                p.line(deep(look, colors[0], 0.7), 0.012, [0.02, 0.05], [0.03, 0.56]);
                for (const by of [0.14, 0.27, 0.4]) p.ball(distinct(colors[0], [near(look, 46, 0.8), pale, ink], 90), 0.05, by, 0.024, 0.024, 0, 0.01);
              };
              actor(at, child ? young(look, dressed) : dressed, pose, x, gy, 0.74 * size * (child ? 0.72 : 1), mirror, { ...(coat ? { chest: coatOn } : {}), ...extra });
            },
            keeper: (pose, x, ky, mirror = false, extra = {}) => {
              const wear = wearOf(look, crowdAt(row, col, 9), front, paints);
              const apron = distinct(wear.top, [near(look, 150, 0.4), pale, ink], 80);
              actor(at, { ...wear, hat: 'none' }, pose, x, ky, 0.74, mirror, {
                chest: (p) => {
                  p.blob(apron, [[-0.05, 0.08], [0.06, 0.08], [0.085, 0.3], [0.1, 0.5], [-0.09, 0.5], [-0.075, 0.28]], 0.016);
                  for (const [k, [bx, by]] of [[0, 0.16], [0.03, 0.27], [-0.03, 0.34]].entries()) p.ball(hues[(k + 1) % hues.length], bx, by, 0.022, 0.022, 0, 0.01);
                },
                ...extra,
              });
            },
            counter: (x, w, n) => {
              at.box(wood, x - w / 2 + 0.03, TOP + 0.05, w - 0.06, -TOP - 0.04, 0.01);
              const k = Math.max(2, Math.round(w / 0.3));
              for (let i = 0; i < k; i++) {
                const px = x - w / 2 + 0.06 + (i * (w - 0.12)) / k;
                at.box(lerpColor(wood, pale, night ? 0.24 : 0.4), px + 0.015, TOP + 0.1, (w - 0.12) / k - 0.03, 0.26, 0.015, 0.01);
                buttonOn(at, n * 3 + i * 5 + serial, px + (w - 0.12) / k / 2, TOP + 0.23, 0.088, pale);
              }
              at.box(light(look, wood, 0.3), x - w / 2, TOP, w, 0.065, 0.02);
            },
            ladder: (x, ly) => {
              for (const s of [-1, 1]) at.line(line, 0.05, [x + s * 0.13, ly], [x + s * 0.1, ly - 1.36]);
              for (const s of [-1, 1]) at.line(light(look, wood, 0.35), 0.03, [x + s * 0.13, ly], [x + s * 0.1, ly - 1.36]);
              for (let k = 1; k < 10; k++) at.line(light(look, wood, 0.35), 0.026, [x - 0.12, ly - k * 0.14], [x + 0.12, ly - k * 0.14]);
            },
          });
        }, 0, turn < 0.4);
      }
    }
    ctx.restore();
  },
};
