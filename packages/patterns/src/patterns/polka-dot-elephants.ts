import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'elephantSize', label: 'Elephant Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dotSize', label: 'Dot Size', min: 0.6, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'paint', label: 'Paint (neat to splashed)', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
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

/** A tint of the background: `by` of a colour, a little lighter or darker than the paper itself */
const tint = (look: Look, color: string, by: number, level?: number) => (level === undefined ? lerpColor(look.bg, color, by) : toned(look, lerpColor(look.bg, color, by), level));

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

// ── Dots that bend with a round body ─────────

const PLANS = ['big', 'small', 'one', 'rings', 'grow', 'pairs', 'rows', 'confetti', 'flowers', 'fade', 'moons', 'none'] as const;
type Plan = (typeof PLANS)[number];

/** Dots on a ball: rows and columns are angles, so dots get narrow towards the edge. Clip first. */
function ballDots(pen: Pen, plan: Plan, colors: readonly [string, string, string], [cx, cy, rx, ry]: Area, size: number) {
  if (plan === 'none') return;
  const { ctx } = pen;
  const [a, b, c] = colors;
  const batches = new Map<string, [number, number, number, number, number][]>();
  const drop = (lon: number, lat: number, r: number, color: string) => {
    if (Math.abs(lon) > 1.5 || Math.abs(lat) > 1.28) return;
    const flat = Math.cos(lat);
    const list = batches.get(color) ?? [];
    batches.set(color, list);
    list.push([cx + rx * flat * Math.sin(lon), cy + ry * Math.sin(lat), rx * r * (0.24 + 0.76 * Math.cos(lon) * (0.4 + 0.6 * flat)), ry * r * (0.3 + 0.7 * flat), 0]);
  };
  if (plan === 'one') {
    drop(-0.36, -0.1, 0.42 * size, a);
    drop(-0.36, -0.1, 0.3 * size, b);
  }
  const step = plan === 'small' ? 0.27 : plan === 'rows' ? 0.33 : plan === 'flowers' ? 0.62 : 0.46;
  const n = Math.ceil(1.5 / step);
  if (plan !== 'one') for (let j = -n; j <= n; j++) for (let i = -n - 1; i <= n + 1; i++) {
    const [lon, lat] = [(i + (wrap(j, 2) ? 0.5 : 0)) * step, j * step];
    const odd = wrap(i + (j - wrap(j, 2)) / 2, 2);
    const chance = wrap(i * 37 + j * 61 + i * j * 13, 17) / 17;
    if (plan === 'big') drop(lon, lat, 0.17 * size, a);
    else if (plan === 'small') drop(lon, lat, 0.085 * size, a);
    else if (plan === 'rings') {
      drop(lon, lat, 0.19 * size, a);
      drop(lon, lat, 0.115 * size, b);
      drop(lon, lat, 0.05 * size, c);
    } else if (plan === 'grow') drop(lon, lat, mix(0.04, 0.23, (lat + 1.4) / 2.8) * size, a);
    else if (plan === 'pairs') drop(lon, lat, (odd ? 0.19 : 0.09) * size, odd ? a : b);
    else if (plan === 'rows') drop(lon, lat, 0.135 * size, wrap(j, 3) === 0 ? a : wrap(j, 3) === 1 ? b : c);
    else if (plan === 'confetti') drop(lon + (chance - 0.5) * 0.2, lat, (0.07 + chance * 0.13) * size, [a, b, c][wrap(i * 2 + j, 3)]);
    else if (plan === 'flowers') {
      for (let k = 0; k < 6; k++) drop(lon + Math.cos((k / 6) * TAU) * 0.17 * size, lat + Math.sin((k / 6) * TAU) * 0.17 * size, 0.075 * size, a);
      drop(lon, lat, 0.075 * size, b);
    } else if (plan === 'fade') drop(lon, lat, Math.max(0, 0.13 - lon * 0.1) * size, a);
    else {
      drop(lon, lat, 0.18 * size, a);
      drop(lon + 0.09, lat - 0.06, 0.14 * size, b);
    }
  }
  for (const [color, list] of batches) {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const [x, y, w, h] of list) {
      if (w <= 0 || h <= 0) continue;
      ctx.moveTo(x + w, y);
      ctx.ellipse(x, y, w, h, 0, 0, TAU);
    }
    ctx.fill();
  }
}

// ── Elephants. One unit is the height of the back; they stand on y = 0 and look to the right. ─────────

interface Elephant {
  hide: string;
  dots: readonly [string, string, string];
  plan: Plan;
  /** Inside of the ears */
  ear: string;
  size: number;
}
type Trunk = 'down' | 'up' | 'forward' | 'curl';
type Face = 'calm' | 'happy' | 'proud';

const TRUNKS: Record<Trunk, readonly Dot[]> = {
  down: [[0.6, -0.72], [0.78, -0.52], [0.76, -0.26], [0.9, -0.13]],
  up: [[0.6, -0.72], [0.86, -0.7], [0.97, -0.94], [0.92, -1.2]],
  forward: [[0.6, -0.72], [0.84, -0.6], [1.04, -0.62], [1.18, -0.76]],
  curl: [[0.6, -0.72], [0.78, -0.48], [0.7, -0.28], [0.54, -0.36]],
};
const trunkEnd = (trunk: Trunk): Dot => TRUNKS[trunk][3];

function eyeAndCheek(pen: Pen, hide: string, x: number, y: number, face: Face, cheekX: number) {
  const { look } = pen;
  const dark = distinct(hide, [look.ink, look.pale], 90);
  if (face === 'calm') pen.disc(dark, x, y, 0.024, 0.032);
  else pen.arc(dark, 0.02, x, y + (face === 'happy' ? 0.015 : -0.01), 0.034, face === 'happy' ? Math.PI * 1.1 : 0.1 * Math.PI, face === 'happy' ? Math.PI * 1.9 : 0.9 * Math.PI);
  pen.disc(lerpColor(hide, look.single ? look.ink : near(look, 6, 0.55), 0.4), cheekX, y + 0.1, 0.048, 0.034);
}

function trunkLimb(pen: Pen, hide: string, points: readonly Dot[]) {
  pen.limb(hide, points, [0.115, 0.092, 0.066, 0.056]);
  const crease = deep(pen.look, hide, 0.3);
  if (pen.pixel > 70) for (const [x, y, w] of sampleLimb(points, [0.115, 0.092, 0.066, 0.056], 3).slice(3, 8)) pen.line(crease, 0.011, [x - w * 0.3, y + w * 0.2], [x + w * 0.4, y - w * 0.1]);
}

const nails = (pen: Pen, color: string, x: number, w: number) => {
  if (pen.pixel > 60) for (const k of [0.22, 0.5, 0.78]) pen.disc(color, x + w * k, -0.012, w * 0.12, 0.024);
};

function sideElephant(pen: Pen, { hide, dots, plan, ear, size }: Elephant, trunk: Trunk, face: Face, over?: (pen: Pen) => void) {
  const { look } = pen;
  const shade = deep(look, hide, 0.2);
  const nail = light(look, hide, 0.65);
  for (const x of [-0.2, 0.2]) pen.box(shade, x, -0.36, 0.2, 0.35, [0, 0, 0.04, 0.04]);
  pen.limb(hide, [[-0.5, -0.68], [-0.6, -0.56], [-0.62, -0.38]], [0.026, 0.02, 0.014]);
  pen.ball(dots[0], -0.62, -0.35, 0.034, 0.055, 0.1);
  const body = (c: Ctx) => {
    c.moveTo(-0.48, 0);
    c.bezierCurveTo(-0.5, -0.12, -0.5, -0.2, -0.52, -0.36);
    c.bezierCurveTo(-0.62, -0.78, -0.36, -1.0, -0.04, -1.0);
    c.bezierCurveTo(0.28, -1.0, 0.44, -0.84, 0.42, -0.52);
    c.lineTo(0.36, -0.02);
    c.quadraticCurveTo(0.35, 0, 0.32, 0);
    c.lineTo(0.13, 0);
    c.lineTo(0.09, -0.24);
    c.quadraticCurveTo(-0.06, -0.33, -0.21, -0.24);
    c.lineTo(-0.23, 0);
    c.closePath();
  };
  pen.form(hide, body);
  pen.clip(body, () => {
    pen.disc(light(look, hide, 0.22), -0.1, -0.24, 0.42, 0.14);
    ballDots(pen, plan, dots, [-0.05, -0.52, 0.56, 0.55], size);
    over?.(pen);
  });
  nails(pen, nail, -0.46, 0.23);
  nails(pen, nail, 0.13, 0.22);
  trunkLimb(pen, hide, TRUNKS[trunk]);
  pen.ball(hide, 0.46, -0.78, 0.25, 0.26);
  pen.disc(hide, 0.6, -0.72, 0.1, 0.1);
  pen.limb(look.pale, [[0.6, -0.56], [0.7, -0.5], [0.8, -0.56]], [0.032, 0.026, 0.008], 0.022);
  pen.arc(distinct(hide, [look.ink, look.pale], 90), 0.018, 0.52, -0.62, 0.06, 0.3, 1.9);
  eyeAndCheek(pen, hide, 0.6, -0.86, face, 0.5);
  const flap: Dot[] = [[0.36, -1.0], [0.16, -1.04], [-0.04, -0.86], [-0.02, -0.6], [0.14, -0.44], [0.28, -0.54], [0.38, -0.72]];
  pen.blob(hide, flap);
  const inner = (c: Ctx) => traceSmooth(c, flap.map(([x, y]) => between([x, y], [0.18, -0.76], 0.2)));
  pen.form(ear, inner, 0);
  if (plan !== 'none') pen.clip(inner, () => ballDots(pen, plan === 'one' ? 'none' : plan === 'flowers' ? 'small' : plan, plan === 'moons' ? [dots[0], ear, ear] : dots, [0.18, -0.74, 0.32, 0.4], size * 0.85));
}

function frontElephant(pen: Pen, { hide, dots, plan, ear, size }: Elephant, face: Face, pose: 'stand' | 'sit') {
  const { look } = pen;
  const nail = light(look, hide, 0.65);
  const sitting = pose === 'sit';
  const flap = (s: number): Dot[] => [[s * 0.2, -1.02], [s * 0.42, -1.12], [s * 0.66, -0.96], [s * 0.66, -0.7], [s * 0.46, -0.54], [s * 0.24, -0.62]];
  if (!sitting) for (const s of [-1, 1]) pen.box(hide, s * 0.24 - 0.14, -0.4, 0.28, 0.4, [0, 0, 0.05, 0.05]);
  const body = (c: Ctx) => c.ellipse(0, sitting ? -0.38 : -0.5, 0.5, sitting ? 0.4 : 0.42, 0, 0, TAU);
  pen.form(hide, body);
  pen.clip(body, () => {
    pen.disc(light(look, hide, 0.22), 0, -0.22, 0.34, 0.2);
    ballDots(pen, plan, dots, [0, sitting ? -0.36 : -0.48, 0.54, 0.48], size);
  });
  for (const s of [-1, 1]) if (sitting) {
    // The soles of the feet
    pen.ball(hide, s * 0.36, -0.13, 0.17, 0.17);
    pen.disc(light(look, hide, 0.4), s * 0.36, -0.12, 0.11, 0.11);
    if (pen.pixel > 60) for (const k of [-1, 0, 1]) pen.disc(nail, ...polar(0.142, -Math.PI / 2 + k * 0.6, s * 0.36, -0.13), 0.028, 0.022);
  } else nails(pen, nail, s * 0.24 - 0.13, 0.26);
  for (const s of [-1, 1]) {
    pen.blob(hide, flap(s));
    const inner = (c: Ctx) => traceSmooth(c, flap(s).map(([x, y]) => between([x, y], [s * 0.45, -0.82], 0.2)));
    pen.form(ear, inner, 0);
    pen.clip(inner, () => ballDots(pen, plan === 'one' ? 'none' : plan === 'flowers' ? 'small' : plan, plan === 'moons' ? [dots[0], ear, ear] : dots, [s * 0.4, -0.82, 0.36, 0.4], size * 0.85));
  }
  const skull = (c: Ctx) => c.ellipse(0, -0.8, 0.3, 0.31, 0, 0, TAU);
  pen.form(hide, skull);
  pen.clip(skull, () => ballDots(pen, plan === 'one' || plan === 'none' ? 'none' : 'small', [dots[0], dots[0], dots[0]], [0, -1.24, 0.62, 0.34], size));
  for (const s of [-1, 1]) pen.limb(look.pale, [[s * 0.13, -0.6], [s * 0.2, -0.5], [s * 0.18, -0.4]], [0.034, 0.028, 0.008], 0.022);
  trunkLimb(pen, hide, [[0, -0.72], [0.01, -0.5], [-0.05, -0.32], [0.09, -0.2]]);
  pen.disc(hide, 0, -0.74, 0.12, 0.11);
  for (const s of [-1, 1]) eyeAndCheek(pen, hide, s * 0.16, -0.82, face, s * 0.2);
}

function backElephant(pen: Pen, { hide, dots, plan, ear, size }: Elephant) {
  const { look } = pen;
  for (const s of [-1, 1]) pen.blob(ear, [[s * 0.2, -1.02], [s * 0.44, -1.14], [s * 0.7, -0.98], [s * 0.68, -0.74], [s * 0.4, -0.66]]);
  pen.ball(hide, 0, -0.95, 0.26, 0.2);
  for (const s of [-1, 1]) pen.box(deep(look, hide, 0.08), s * 0.27 - 0.15, -0.4, 0.3, 0.4, [0, 0, 0.05, 0.05]);
  const body = (c: Ctx) => {
    c.moveTo(-0.44, -0.18);
    c.bezierCurveTo(-0.72, -0.62, -0.4, -1.02, 0, -1.02);
    c.bezierCurveTo(0.4, -1.02, 0.72, -0.62, 0.44, -0.18);
    c.quadraticCurveTo(0.24, -0.08, 0, -0.2);
    c.quadraticCurveTo(-0.24, -0.08, -0.44, -0.18);
  };
  pen.form(hide, body);
  pen.clip(body, () => ballDots(pen, plan, dots, [0, -0.52, 0.58, 0.54], size));
  pen.limb(hide, [[0, -0.66], [0.05, -0.46], [-0.03, -0.3]], [0.034, 0.026, 0.018]);
  pen.ball(dots[0], -0.04, -0.26, 0.036, 0.06, 0.2);
}

// ── The fair ─────────

const PAINTER = 0.56;

interface Place {
  pen: Pen;
  look: Look;
  line: string;
  paints: readonly string[];
  wood: string;
  /** How much paint has gone past the elephants */
  mess: number;
  hide: (k: number, plan: Plan) => Elephant;
  big: (x: number, y: number, size: number, draw: (pen: Pen) => void, mirror?: boolean) => void;
  painter: (k: number, pose: Pose, x: number, y: number, mirror?: boolean, extra?: Extras, change?: Partial<Wear>) => void;
}

const brush = (look: Look, color: string, turn = 0) => (p: Pen) => p.at(0, 0, 1, (b) => {
  b.line(near(look, 30, 0.5), 0.034, [-0.02, 0.1], [0.05, -0.16]);
  b.blob(color, [[0.02, -0.15], [0.02, -0.26], [0.1, -0.36], [0.11, -0.24], [0.09, -0.14]], 0.02);
}, turn);

function bucket(pen: Pen, x: number, y: number, size: number, paint: string) {
  const { look } = pen;
  const tin = lerpColor(look.ink, look.pale, 0.66);
  pen.at(x, y, size, (p) => {
    p.stroke(look.ink, 0.04, (c) => c.arc(0, -0.72, 0.42, Math.PI, TAU));
    p.poly(tin, [[-0.42, -0.72], [-0.32, 0], [0.32, 0], [0.42, -0.72]]);
    p.facet(paint, [-0.4, -0.52], [-0.36, -0.2], [0.36, -0.2], [0.4, -0.52]);
    p.ball(paint, 0, -0.72, 0.42, 0.12);
    p.limb(paint, [[0.26, -0.66], [0.28, -0.4]], [0.07, 0.06], 0);
  }, 0, false, 0.05);
}

/** Paint on the ground with a few drops around it */
function splash(pen: Pen, x: number, y: number, size: number, color: string, drops: number) {
  pen.at(x, y, size, (p) => {
    p.blob(color, [[-0.5, 0], [-0.34, -0.12], [-0.1, -0.09], [0.12, -0.15], [0.36, -0.08], [0.54, 0.02], [0.3, 0.12], [0.05, 0.08], [-0.24, 0.13]], 0);
    for (let i = 0; i < drops; i++) p.disc(color, ...polar(0.62 + (i % 3) * 0.1, i * 2.4, 0, 0), 0.05 + (i % 2) * 0.03, 0.03 + (i % 2) * 0.015);
  });
}

function ladder(pen: Pen, wood: string, x: number, height: number, lean: number) {
  for (const s of [-0.07, 0.07]) pen.line(deep(pen.look, wood, 0.55), 0.044, [x + s, 0], [x + s + lean, -height]);
  for (let y = 0.1; y < height; y += 0.12) pen.line(deep(pen.look, wood, 0.55), 0.034, [x - 0.07 + (lean * y) / height, -y], [x + 0.07 + (lean * y) / height, -y]);
  for (const s of [-0.07, 0.07]) pen.line(wood, 0.024, [x + s, 0], [x + s + lean, -height]);
  for (let y = 0.1; y < height; y += 0.12) pen.line(wood, 0.016, [x - 0.07 + (lean * y) / height, -y], [x + 0.07 + (lean * y) / height, -y]);
}

const FAIR: readonly ((place: Place) => void)[] = [
  ({ pen, look, wood, big, hide, painter, paints }) => { // A painter on the ladder
    big(0.02, 0, 1, (p) => sideElephant(p, hide(0, 'big'), 'curl', 'happy'));
    ladder(pen, wood, -0.66, 0.66, 0.12);
    painter(0, { ...STANCES.reach, feet: [[-0.06, 0], [0.08, -0.1]] }, -0.6, -0.44, false, { held: [null, brush(look, paints[0], 0.7)] });
    bucket(pen, -0.86, 0.04, 0.24, paints[0]);
  },
  ({ pen, look, big, hide, painter }) => { // Only one dot, but a good one
    big(-0.12, 0, 1.02, (p) => sideElephant(p, hide(0, 'one'), 'up', 'proud'));
    painter(0, { ...STANCES.cheer, face: -1 }, 0.74, 0.08, false, {});
    for (const [i, x] of [-0.62, -0.34, 0.34].entries()) pen.form(near(look, 46, 0.76), starAt(x, -1.22 - (i % 2) * 0.1, 0.06, 4, 0.3), 0.014);
  },
  ({ look, big, hide, painter, paints, pen }) => { // Dots out of the trunk, and a calf where they land
    big(-0.42, 0, 0.92, (p) => sideElephant(p, hide(0, 'confetti'), 'up', 'happy'));
    big(0.62, 0.1, 0.52, (p) => frontElephant(p, hide(1, 'pairs'), 'happy', 'sit'));
    for (let i = 0; i < 9; i++) {
      const t = (i + 0.6) / 9;
      const [x, y] = [mix(0.46, 0.68, t) + (i % 2) * 0.08, -1.16 - Math.sin(t * Math.PI) * 0.16 + t * t * 0.52];
      pen.ball(paints[i % paints.length], x + (i % 3) * 0.07, y, 0.032 + (i % 3) * 0.012, undefined, 0, 0.012);
    }
    painter(0, { ...STANCES.look, mood: 'laugh' }, -0.02, 0.1, false, { held: [null, brush(look, paints[1 % paints.length])] });
  },
  ({ pen, look, wood, big, hide, painter, paints }) => { // From behind, by a stool
    big(0.06, 0, 1.02, (p) => backElephant(p, hide(0, 'rings')));
    pen.box(wood, -0.8, -0.24, 0.3, 0.05, 0.015);
    for (const x of [-0.77, -0.56]) pen.box(wood, x, -0.2, 0.04, 0.2, 0.01);
    painter(0, { ...STANCES.reach, hands: [[0.2, -0.78], [0.32, -0.86]] }, -0.64, -0.24, false, { held: [null, brush(look, paints[1 % paints.length], 0.9)] });
    painter(1, { ...STANCES.reach, mood: 'puff' }, 0.78, 0.06, true, { held: [null, brush(look, paints[0], 0.6)] });
  },
  ({ pen, look, big, hide, painter, paints }) => { // The grey one has them inside
    const inside = hide(0, 'rows');
    big(-0.02, 0, 1, (p) => sideElephant(p, { ...inside, plan: 'none', hide: lerpColor(look.ink, look.pale, 0.62), ear: lerpColor(look.ink, look.pale, 0.5) }, 'down', 'proud'));
    painter(0, { ...STANCES.reach, mood: 'open', hands: [[0.2, -0.86], [0.27, -0.88]] }, -0.66, 0.08, false, {});
    pen.line(near(look, 28, 0.36), 0.05, [-0.52, -0.4], [-0.4, -0.5]);
    pen.ball(near(look, 46, 0.74), -0.2, -0.62, 0.23, 0.23, 0, 0.02);
    const glass = (c: Ctx) => c.arc(-0.2, -0.62, 0.185, 0, TAU);
    pen.form(look.pale, glass, 0.014);
    pen.clip(glass, () => ballDots(pen, 'rows', [paints[0], paints[1 % paints.length], look.ink], [-0.2, -0.6, 0.42, 0.42], 1));
  },
  ({ pen, big, hide, painter, look, paints }) => { // Mother in flowers, the calf holds her tail and has all colours
    big(0.24, 0, 0.98, (p) => sideElephant(p, hide(0, 'flowers'), 'forward', 'calm'));
    big(-0.72, 0.06, 0.48, (p) => sideElephant(p, hide(1, 'rows'), 'forward', 'happy'));
    bucket(pen, 0.3, 0.12, 0.22, paints[0]);
    painter(0, { ...STANCES.kneel, mood: 'smile' }, 0.02, 0.13, false, { held: [null, brush(look, paints[0], 0.5)] });
  },
  ({ pen, look, big, hide, painter, paints }) => { // The elephant paints the painter
    big(-0.24, 0, 0.98, (p) => {
      const own = hide(0, 'grow');
      const [x, y] = trunkEnd('forward');
      p.at(x, y, 1.3, brush(look, own.dots[0], 0.7));
      sideElephant(p, own, 'forward', 'happy');
    });
    painter(0, { ...STANCES.stand, hands: [[-0.24, -0.62], [0.24, -0.62]], mood: 'open' }, 0.86, 0.04, false, { back: (p) => {
      for (const [i, [x, y]] of ([[-0.26, 0.02], [0.27, 0.1], [0.24, -0.26]] as const).entries()) p.disc(paints[i % paints.length], x, y, 0.045);
    }, head: (h) => {
      for (const [x, y] of [[-0.5, -0.35], [0.45, 0.5], [0.4, -0.5]]) h.disc(paints[0], x, y, 0.17);
    } }, { hat: 'none', cloth: 2 });
    bucket(pen, 0.52, 0.1, 0.24, paints[1 % paints.length]);
  },
  ({ big, hide, painter, look, paints, pen }) => { // From the front, with birds that wanted dots too
    big(0, 0, 1.02, (p) => frontElephant(p, hide(0, 'moons'), 'calm', 'stand'));
    for (const [i, [x, y, flip]] of ([[-0.22, -1.1, 0], [0.24, -1.12, 1], [-0.82, 0.08, 0]] as const).entries()) {
      const coat = paints[(i + 1) % paints.length];
      pen.at(x, y, 0.3, (p) => {
        drawBird(p, coat, deep(look, coat, 0.2), look.pale, near(look, 36, 0.66));
        for (const [a, b] of [[-0.2, -0.42], [0, -0.5], [-0.06, -0.33], [0.2, -0.42]]) p.disc(look.pale, a, b, 0.045);
      }, 0, flip === 1, 0.05);
    }
    painter(0, { ...STANCES.bend, mood: 'smile' }, 0.84, 0.1, true, { held: [null, brush(look, paints[0], 0.4)] });
  },
  ({ pen, big, hide, painter, look, paints }) => { // One sits still for the finest dots
    big(0.02, 0.04, 1.02, (p) => frontElephant(p, hide(0, 'small'), 'proud', 'sit'));
    painter(0, { ...STANCES.look, hands: [[0.2, -0.66], [0.3, -0.66]] }, -0.78, 0.12, false, { held: [null, brush(look, paints[1 % paints.length], 0.8)] });
    painter(1, STANCES.carry, 0.84, 0.12, true, {});
    bucket(pen, 0.66, -0.18, 0.2, paints[2 % paints.length]);
  },
  ({ pen, big, hide, painter, look, paints }) => { // The paint ran out half way
    big(-0.02, 0, 1, (p) => sideElephant(p, hide(0, 'fade'), 'down', 'calm'));
    painter(0, { ...STANCES.shrug, mood: 'open' }, 0.9, 0.1, false, {});
    pen.at(0.62, 0.06, 0.26, (p) => {
      p.poly(lerpColor(look.ink, look.pale, 0.66), [[0, -0.3], [0.7, -0.42], [0.7, 0.42], [0, 0.3]]);
      p.ball(look.ink, 0.7, 0, 0.12, 0.42);
      p.disc(paints[0], 0.84, 0.34, 0.12, 0.06);
    }, 0, false, 0.05);
  },
];

// scheme-mode: semantic — bg for the ground, foregrounds for hides, dots and paint
export const polkaDotElephants: PatternGenerator = {
  name: 'polka-dot-elephants',
  displayName: 'Polka Dot Elephants',
  description:
    'The elephants got their dots at the paint fair and are proud of them: one has only one, but a good one, another blows dots from the trunk, a calf stands where they land, and a grey one says that the dots are inside.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const elephantSize = getParam(options, paramDefs, 'elephantSize');
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const mess = getParam(options, paramDefs, 'paint');

    const look = lookOf(bg, fgColors);
    const { night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36, 62);
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.02);
    const [slideX, slideY, first, step, hueRoll] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const [across, down] = [2.04, 1.46];
    const [offX, offY] = [(slideX - 0.5) * across, 0.64 + (slideY - 0.5) * 0.3];
    const stride = pick([1, 3, 7], step);
    const wood = near(look, 30, 0.54);

    // The ground keeps calm: two sizes of dots in tints of the paper
    const soft = [tint(look, paints[0], night ? 0.22 : 0.2), tint(look, paints[1 % paints.length], night ? 0.26 : 0.24)];
    const grid = 0.34;
    for (const k of [0, 1]) {
      ctx.fillStyle = soft[k];
      ctx.beginPath();
      for (let j = Math.floor((-halfY - offY) / grid) - 1; j * grid + offY < halfY + grid; j++) for (let i = Math.floor((-halfX - offX) / grid) - 1; i * grid + offX < halfX + grid; i++) {
        const [x, y] = [offX + (i + k * 0.5) * grid, offY + (j + k * 0.5) * grid];
        const r = k ? 0.05 : 0.1;
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, TAU);
      }
      ctx.fill();
    }

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      if (ground + 0.5 < -halfY || ground - 1.7 > halfY) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        if (Math.abs(x) > halfX + across * 0.64) continue;
        const serial = col + row * 3;
        const hues = paints.map((_, i) => paints[wrap(i + serial + Math.floor(hueRoll * 7), paints.length)]);
        const [turn, tone] = rolls(placeAt(row, col, 50), 2);
        pen.at(x, ground, 1, (at) => {
          splash(at, 0, 0.04, 1.7, tint(look, hues[2 % hues.length], 0.62), 0);
          for (let i = 0; i < 4; i++) {
            const [px, py, s] = rolls(placeAt(row, col, 60 + i), 3);
            if (i / 4 < mess) splash(at, mix(-1, 1, px), mix(0.12, 0.24, py), 0.2 + s * 0.16, hues[i % hues.length], 5);
          }
          cycle(FAIR, (col + row * 3) * stride, first)({
            pen: at,
            look,
            line,
            paints: hues,
            wood,
            mess,
            hide: (k, plan) => {
              // Pale hides with strong dots, and now and then a strong one with pale dots
              const strong = wrap(serial + k, 3) === 0;
              const base = hues[k % hues.length];
              const hide = strong ? toned(look, base, 0.46) : light(look, toned(look, base, 0.7), 0.42);
              const dots = strong ? look.pale : distinct(hide, [toned(look, hues[(k + 1) % hues.length], 0.42), ...hues, look.ink], 105);
              const other = distinct(dots, [toned(look, hues[(k + 2) % hues.length], strong ? 0.3 : 0.5), ...hues, look.pale, look.ink].filter((color) => color !== hide), 90);
              const third = distinct(other, [toned(look, hues[(k + 3) % hues.length], 0.62), look.pale, look.ink], 90);
              return { hide, dots: [dots, plan === 'moons' ? hide : other, third], plan, ear: strong ? deep(look, hide, 0.24) : light(look, near(look, 8 + tone * 30, 0.72), 0.3), size: dotSize };
            },
            big: (px, py, size, draw, mirror = false) => at.at(px, py, size * elephantSize, draw, 0, mirror, 0.024),
            painter: (k, pose, px, py, mirror = false, extra = {}, change = {}) => {
              const own = crowdAt(row, col, k);
              const wear = wearOf(look, own, bg, paints);
              const [hat, age] = rolls(own, 2);
              const dressed: Wear = { ...wear, hat: hat < 0.3 ? 'paper' : hat < 0.45 ? 'cap' : hat < 0.6 ? 'scarf' : 'none', ...change };
              const small = age < 0.4;
              actor(at, small ? young(look, dressed) : dressed, pose, px, py, PAINTER * (small ? 0.86 : 1), mirror, extra);
            },
          });
        }, 0, turn < 0.4);
      }
    }
    ctx.restore();
  },
};
