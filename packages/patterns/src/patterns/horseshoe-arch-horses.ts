import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'archSize', label: 'Arch Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'horses', label: 'Horses', min: 0.35, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'archPlans', label: 'Arch Plans', min: 1, max: 6, step: 1, defaultValue: 6 },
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

/** A form filled with cloth */
function clothForm(pen: Pen, trace: (ctx: Ctx) => void, kind: Cloth, colors: readonly [string, string, string], area: Area, size: number, rim = pen.rim, edge?: string) {
  pen.form(colors[0], trace, rim, edge);
  if (pen.pixel * size > 1.6) pen.clip(trace, () => drawCloth(pen, kind, colors, area, size));
}

// ── Poses for people ─────────

const STANCES = {
  bend: { hip: [-0.1, -0.43], neck: [0.14, -0.6], hands: [[0.24, -0.34], [0.32, -0.36]], feet: [[-0.12, 0], [0.04, 0]] },
} satisfies Record<string, Pose>;

/** Puts a person on the ground at a place, `size` units tall */
const actor = (pen: Pen, wear: Wear, pose: Pose, x: number, y: number, size: number, mirror = false, extra?: Extras, turn = 0) => pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), turn, mirror, 0.024);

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

// ── Horses. They look to the right, stand on y = 0 and are about one unit high. ─────────

interface Horse {
  coat: string;
  mane: string;
  muzzle: string;
  hoof: string;
  blanket: readonly [string, string, string];
  plan: Cloth;
  tassel: string;
  strap: string;
}

function tassel(pen: Pen, color: string, x: number, y: number, size: number) {
  pen.ball(color, x, y, size * 0.36, undefined, 0, 0.01);
  pen.poly(color, [[x - size * 0.2, y + size * 0.2], [x + size * 0.2, y + size * 0.2], [x + size * 0.34, y + size], [x - size * 0.34, y + size]], 0.01);
}

/** The muzzle points to the lower right */
function horseHead(pen: Pen, { coat, mane, muzzle, strap, tassel: tuft }: Horse, mood: 'awake' | 'happy' | 'shut') {
  const { look } = pen;
  const mark = distinct(coat, [look.ink, look.pale], 90);
  pen.poly(deep(look, coat, 0.2), [[0.02, -0.1], [0.09, -0.25], [0.11, -0.06]]);
  const skull: Dot[] = [[-0.1, -0.02], [-0.02, -0.13], [0.1, -0.12], [0.2, 0.0], [0.33, 0.15], [0.34, 0.23], [0.26, 0.28], [0.15, 0.22], [0.02, 0.15], [-0.09, 0.1]];
  pen.blob(coat, skull);
  pen.clip((c) => traceSmooth(c, skull), () => pen.disc(muzzle, 0.33, 0.25, 0.13, 0.11, 0.7));
  pen.poly(coat, [[-0.06, -0.09], [-0.03, -0.27], [0.06, -0.1]]);
  pen.disc(deep(look, muzzle, 0.6), 0.292, 0.182, 0.016, 0.012, 0.6);
  pen.arc(deep(look, muzzle, 0.6), 0.012, 0.25, 0.21, 0.045, 0.6, 2.2);
  // Bridle
  pen.line(strap, 0.024, [0.14, 0.215], [0.24, 0.045]);
  pen.line(strap, 0.02, [0.185, 0.13], [-0.03, -0.04]);
  tassel(pen, tuft, 0.05, -0.1, 0.075);
  // Forelock
  pen.blob(mane, [[-0.05, -0.16], [0.05, -0.17], [0.13, -0.06], [0.07, -0.08], [0, -0.09]]);
  if (mood === 'awake') {
    pen.ball(look.pale, 0.1, 0.0, 0.032, 0.036, 0, 0.012);
    pen.disc(look.ink, 0.107, 0.002, 0.021, 0.026);
  } else pen.arc(mark, 0.017, 0.1, mood === 'happy' ? 0.015 : -0.015, 0.034, mood === 'happy' ? Math.PI * 1.1 : 0.1 * Math.PI, mood === 'happy' ? Math.PI * 1.9 : 0.9 * Math.PI);
}

type Gait = 'stand' | 'walk' | 'measure' | 'bow';

function horse(pen: Pen, own: Horse, gait: Gait, mood: 'awake' | 'happy' | 'shut', foal = false) {
  const { look } = pen;
  const { coat, mane, hoof, blanket, plan, tassel: tuft, strap } = own;
  const far = deep(look, coat, 0.2);
  const low = foal ? 0.05 : 0;
  const leg = (color: string, points: readonly Dot[]) => {
    pen.limb(color, points, points.map((_, i) => (i ? 0.036 : 0.075)));
    const [x, y] = points[points.length - 1];
    pen.at(x, y, 1, (p) => p.poly(hoof, [[-0.036, -0.03], [0.036, -0.03], [0.056, 0.022], [-0.044, 0.022]]), points.length > 2 && y < -0.15 ? -0.5 : 0);
  };
  const legs: Record<Gait, readonly (readonly Dot[])[]> = {
    stand: [[[-0.22, -0.34], [-0.23, -0.18], [-0.2, -0.02]], [[0.24, -0.34], [0.26, -0.02]], [[-0.3, -0.38], [-0.36, -0.19], [-0.33, -0.02]], [[0.16, -0.36], [0.15, -0.02]]],
    walk: [[[-0.22, -0.34], [-0.16, -0.18], [-0.1, -0.02]], [[0.24, -0.34], [0.36, -0.22], [0.34, -0.06]], [[-0.3, -0.38], [-0.4, -0.2], [-0.44, -0.02]], [[0.16, -0.36], [0.12, -0.19], [0.06, -0.02]]],
    // One hoof goes up along the stone
    measure: [[[-0.22, -0.34], [-0.23, -0.18], [-0.2, -0.02]], [[0.24, -0.4], [0.42, -0.46], [0.56, -0.62]], [[-0.3, -0.38], [-0.36, -0.19], [-0.33, -0.02]], [[0.16, -0.36], [0.15, -0.02]]],
    bow: [[[-0.22, -0.34], [-0.23, -0.18], [-0.2, -0.02]], [[0.24, -0.24], [0.42, -0.1], [0.5, -0.02]], [[-0.3, -0.38], [-0.36, -0.19], [-0.33, -0.02]], [[0.16, -0.26], [0.26, -0.08], [0.12, -0.02]]],
  };
  const [a, b, c1, d] = legs[gait];
  leg(far, a);
  leg(far, b);
  pen.limb(mane, foal ? [[-0.38, -0.52], [-0.48, -0.5], [-0.5, -0.38]] : [[-0.38, -0.54], [-0.5, -0.52], [-0.54, -0.32], [-0.49, -0.12]], foal ? [0.04, 0.05, 0.015] : [0.04, 0.07, 0.066, 0.015]);
  const down = gait === 'bow' ? 0.1 : 0;
  const neckTop: Dot = gait === 'bow' ? [0.5, -0.5] : [0.42, -0.84];
  pen.limb(coat, [[0.2, -0.46 + down], [0.33, -0.62 + down], neckTop], [0.15, 0.11, 0.085]);
  const body: Dot[] = [[-0.4, -0.5], [-0.24, -0.61 + low], [0.06, -0.57 + low + down * 0.4], [0.27, -0.6 + down], [0.35, -0.44 + down], [0.26, -0.31 + down * 0.8], [0, -0.28 + low], [-0.26, -0.3], [-0.42, -0.38]];
  pen.blob(coat, body);
  leg(coat, c1);
  leg(coat, d);
  // The mane lies in thick locks
  const locks = 5;
  for (let i = 0; i < locks; i++) {
    const t = i / (locks - 1);
    const [x, y] = [mix(0.13, neckTop[0] - 0.08, t), mix(-0.56 + down, neckTop[1] - 0.05, t)];
    pen.ball(mane, x, y + 0.02, 0.062, 0.05, -0.8);
  }
  if (!foal) {
    const rug = (c: Ctx) => {
      c.moveTo(-0.24, -0.625);
      c.quadraticCurveTo(-0.04, -0.55, 0.14, -0.6 + down * 0.7);
      c.lineTo(0.17, -0.26 + down * 0.5);
      c.lineTo(-0.27, -0.25);
      c.closePath();
    };
    clothForm(pen, rug, plan, blanket, [-0.3, -0.64, 0.2, -0.2], 0.13);
    pen.line(blanket[2], 0.03, [-0.262, -0.275], [0.16, -0.285 + down * 0.5]);
    for (let i = 0; i < 5; i++) tassel(pen, tuft, -0.24 + i * 0.098, mix(-0.245, -0.255 + down * 0.5, i / 4), 0.075);
    pen.curve(strap, 0.03, [[0.15, -0.5 + down], [0.25, -0.42 + down], [0.345, -0.47 + down]]);
    tassel(pen, tuft, 0.26, -0.42 + down, 0.09);
  }
  pen.at(neckTop[0] + 0.02, neckTop[1] - 0.05, foal ? 1.12 : 1, (h) => horseHead(h, own, mood), gait === 'bow' ? 0.5 : gait === 'measure' ? -0.35 : 0);
}

/** On its back, and very happy */
function rollingHorse(pen: Pen, own: Horse) {
  const { coat, mane, hoof, blanket, plan, tassel: tuft } = own;
  const far = deep(pen.look, coat, 0.2);
  const leg = (color: string, points: readonly Dot[]) => {
    pen.limb(color, points, [0.072, 0.044, 0.036]);
    const [x, y] = points[2];
    pen.poly(hoof, [[x - 0.036, y + 0.02], [x + 0.036, y + 0.02], [x + 0.05, y - 0.035], [x - 0.045, y - 0.035]]);
  };
  pen.limb(mane, [[-0.38, -0.12], [-0.52, -0.1], [-0.62, -0.02], [-0.76, -0.03]], [0.04, 0.066, 0.06, 0.015]);
  const rug: Dot[] = [[-0.34, -0.02], [0.24, -0.02], [0.32, 0.02], [-0.42, 0.02]];
  pen.poly(blanket[0], rug);
  leg(far, [[-0.2, -0.26], [-0.12, -0.44], [-0.24, -0.56]]);
  leg(far, [[0.18, -0.26], [0.28, -0.44], [0.2, -0.58]]);
  pen.limb(coat, [[0.2, -0.16], [0.36, -0.12], [0.5, -0.11]], [0.14, 0.1, 0.085]);
  pen.blob(coat, [[-0.4, -0.16], [-0.3, -0.28], [0, -0.32], [0.26, -0.27], [0.32, -0.14], [0.22, -0.02], [-0.1, -0.01], [-0.34, -0.03]]);
  clothForm(pen, (c) => {
    c.moveTo(-0.2, -0.02);
    c.lineTo(-0.16, -0.16);
    c.quadraticCurveTo(0, -0.2, 0.1, -0.15);
    c.lineTo(0.14, -0.02);
    c.closePath();
  }, plan, blanket, [-0.22, -0.2, 0.16, 0], 0.1);
  leg(coat, [[-0.28, -0.22], [-0.32, -0.42], [-0.44, -0.5]]);
  leg(coat, [[0.1, -0.24], [0.08, -0.44], [-0.02, -0.54]]);
  for (const x of [0.26, 0.36, 0.46, 0.55]) pen.ball(mane, x, -0.03, 0.058, 0.04);
  pen.at(0.58, -0.13, 1, (h) => horseHead(h, own, 'happy'), Math.PI + 0.45, true);
  tassel(pen, tuft, -0.02, -0.13, 0.07);
}

// ── Arches ─────────

const RING = 0.355;
const CENTER = -0.84;

/** How far the ring goes on below its middle */
const MORE = 0.62;

const JAMB = RING * Math.cos(MORE);
const IMPOST = CENTER + RING * Math.sin(MORE);

const opening = (more = 0) => (c: Ctx) => {
  c.moveTo(JAMB + more * 0.6, 0);
  c.lineTo(JAMB + more * 0.6, IMPOST);
  c.arc(0, CENTER, RING + more, MORE, Math.PI - MORE, true);
  c.lineTo(-JAMB - more * 0.6, 0);
  c.closePath();
};

// scheme-mode: semantic — foregrounds for the stones of the arches and the blankets, bg tints the walls
export const horseshoeArchHorses: PatternGenerator = {
  name: 'horseshoe-arch-horses',
  displayName: 'Horseshoe Arch Horses',
  description:
    'The horses are sure that these arches were built for them: one measures the stone with a hoof, a very small one takes the mouse hole, a foal has painted stripes on a column, and the doorman bows to all of them.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const archSize = getParam(options, paramDefs, 'archSize');
    const crowd = getParam(options, paramDefs, 'horses');
    const plans = Math.round(getParam(options, paramDefs, 'archPlans'));

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.325 * archSize, 62);
    const [slideX, slideY, firstColor, firstStory, firstPlan] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.012);

    const by = (level: number) => lerpColor(ink, pale, level);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const cream = single ? by(0.93) : lerpColor(near(look, 45, 0.9), white, 0.35);
    const gold = single ? by(0.74) : near(look, 46, 0.72);
    const wall = single ? by(night ? 0.3 : 0.86) : night ? toned(look, lerpColor(bg, near(look, 30, 0.4), 0.4), 0.36) : lerpColor(near(look, 38, 0.82), white, 0.42);
    const skies = single ? [by(0.16), by(0.3)] : night ? [lerpColor(near(look, 235, 0.2), ink, 0.2), lerpColor(near(look, 200, 0.28), ink, 0.1)] : [near(look, 205, 0.74), near(look, 165, 0.7), near(look, 350, 0.82)];
    const coats = single ? [by(0.9), by(0.24), by(0.6), by(0.44)] : hasWarmth(look.brights) ? ['#8a4f2f', '#f1e7d8', '#3b3035', '#c98a4a', '#9c9793', '#5e3626'] : [by(0.3), by(0.92), by(0.16), by(0.6)];
    const prints: readonly Cloth[] = ['zigzag', 'diamonds', 'stripes', 'triangles', 'checks', 'flowers', 'bands', 'scales'];

    const horseOf = (serial: number, dress: number, behind: string): Horse => {
      const coat = distinct(behind, [cycle(coats, serial, firstColor), ...coats], 70);
      const base = distinct(coat, [cycle(paints, serial, firstColor + 0.3), ...paints, white], 100);
      const mark = distinct(base, [cream, cycle(paints, serial + 1, firstColor), ink], 90);
      return {
        coat,
        mane: distinct(coat, [cycle([coats[2 % coats.length], cream, coats[0]], serial, dress), ink, cream], 70),
        muzzle: lerpColor(coat, lightness(coat) > 8 ? (single ? ink : near(look, 5, 0.6)) : cream, 0.35),
        hoof: distinct(coat, [by(0.24), gold], 50),
        blanket: [base, mark, distinct(mark, [cycle(paints, serial + 2, firstColor), gold, ink], 60)],
        plan: cycle(prints, serial * 3, firstPlan),
        tassel: distinct(coat, [cycle(paints, serial + 2, firstColor), gold, ...paints, white], 85),
        strap: distinct(coat, [cycle(paints, serial + 1, firstColor), gold, ink, white], 85),
      };
    };

    const [across, down] = [1.02, 1.6];
    const offX = (slideX - 0.5) * across;
    const offY = (slideY - 0.5) * down * 0.55 + 0.72;
    const [from, to] = [Math.floor((-halfX - offX) / across) - 1, Math.ceil((halfX - offX) / across) + 1];
    pen.flat(wall, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let row = Math.floor((-halfY - offY) / down); row * down + offY - 1.45 < halfY; row++) {
      const y = row * down + offY;
      const pairAt = (col: number): readonly [string, string] => {
        const n = wrap(col + row * 2, plans);
        const one = single ? by([0.3, 0.6, 0.18, 0.45, 0.7, 0.36][n]) : cycle(paints, n, firstColor);
        return [one, distinct(one, [n % 3 === 2 ? gold : cream, cream, ink], 90)];
      };
      const bandAt = (y0: number, high: number, n: number) => {
        // Tiles: a strict band of stars and diamonds
        const [one, two] = pairAt(n);
        pen.box(cream, -halfX - 0.2, y0, halfX * 2 + 0.4, high, 0, 0.012);
        const step = across / 6;
        const x0 = Math.floor((-halfX - offX) / step) - 1;
        const x1 = Math.ceil((halfX - offX) / step) + 1;
        for (const odd of [0, 1]) pen.form(odd ? two === cream ? gold : two : one, (c) => {
          for (let i = x0; i <= x1; i++) if (wrap(i, 2) === odd) {
            const cx = offX + i * step;
            const cy = y0 + high / 2;
            if (odd) starAt(cx, cy, high * 0.42, 8, 0.7)(c);
            else {
              c.moveTo(cx, y0 + high * 0.06);
              c.lineTo(cx + step * 0.62, cy);
              c.lineTo(cx, y0 + high * 0.94);
              c.lineTo(cx - step * 0.62, cy);
              c.closePath();
            }
          }
        }, 0);
      };
      const guest: (() => void)[] = [];
      for (let col = from; col <= to; col++) {
        const x = col * across + offX;
        if (Math.abs(x) > halfX + 0.95) continue;
        const own = rolls(placeAt(row, col), 14);
        const story = wrap(col + row * 3 + Math.floor(firstStory * 7), 7);
        const [one, two] = pairAt(col);
        const sky = cycle(skies, col + row, firstColor);
        const flip = own[0] < 0.5;
        const front = flip ? -1 : 1;
        const beast = horseOf(col * 2 + row * 3, own[1], sky);
        pen.at(x, y, 1, (p) => {
          p.clip(opening(), () => {
            p.flat(sky, -0.5, -1.3, 1, 1.32);
            // Out there is a garden
            const leaf = single ? by(0.5) : near(look, 140, night ? 0.36 : 0.5);
            p.disc(single ? by(0.9) : night ? cream : lerpColor(gold, white, 0.4), (own[2] - 0.5) * 0.36, -1.0, 0.09);
            if (own[3] < 0.55) for (const dx of [-0.17, 0.18]) p.blob(leaf, [[dx, -0.74 - own[4] * 0.12], [dx + 0.065, -0.4], [dx + 0.05, 0], [dx - 0.05, 0], [dx - 0.065, -0.4]]);
            else {
              const px = (own[4] - 0.5) * 0.3;
              p.limb(single ? by(0.4) : near(look, 26, 0.42), [[px, 0], [px + 0.02, -0.4], [px, -0.72]], [0.036, 0.028, 0.024]);
              for (const a of [-2.8, -2.2, -1.57, -0.94, -0.34]) p.limb(leaf, [[px, -0.72], polar(0.17, a - 0.1, px, -0.72), [px + Math.cos(a) * 0.3, -0.72 + Math.sin(a) * 0.2 + 0.08]], [0.02, 0.042, 0.008]);
            }
            p.flat(lerpColor(leaf, line, 0.25), -0.5, -0.14, 1, 0.2);
            if (story === 2 && own[5] < crowd) p.at(-0.34, 0.06, 0.92, (q) => horse(q, beast, 'stand', own[6] < 0.6 ? 'awake' : 'happy'), 0, false, 0.014);
          });
          // Wedge stones in two colours
          const stones = 13;
          const start = Math.PI - MORE;
          const span = Math.PI + MORE * 2;
          p.ctx.lineJoin = 'round';
          for (const odd of [1, 0]) p.form(odd ? two : one, (c) => {
            for (let i = 0; i < stones; i++) if (i % 2 === odd) {
              const [a0, a1] = [start + (i * span) / stones, start + ((i + 1) * span) / stones];
              c.moveTo(...polar(RING, a0, 0, CENTER));
              c.lineTo(...polar(RING + 0.135, a0, 0, CENTER));
              c.arc(0, CENTER, RING + 0.135, a0, a1);
              c.lineTo(...polar(RING, a1, 0, CENTER));
              c.arc(0, CENTER, RING, a1, a0, true);
              c.closePath();
            }
          }, 0.014);
          p.stroke(line, 0.016, opening());
          for (const s of [-1, 1]) {
            const [tx, ty] = [s * 0.42, CENTER - 0.42];
            p.form(one, starAt(tx, ty, 0.05, 8, 0.7), 0.01);
            p.disc(cream, tx, ty, 0.018);
          }
        });
        // The column to the right of this arch
        const cx = x + across / 2;
        const painted = story === 4;
        pen.at(cx, y, 1, (p) => {
          const stone = distinct(wall, [cream, pairAt(col + 1)[0]], 26);
          p.box(stone, -0.075, IMPOST + 0.02, 0.15, -IMPOST - 0.06, 0);
          if (painted) p.clip((c) => c.rect(-0.075, IMPOST + 0.02, 0.15, -IMPOST - 0.06), () => {
            for (let i = 0; i < 7; i++) p.poly(ink, [[-0.09, -0.08 - i * 0.082], [0, -0.1 - i * 0.082], [0.09, -0.07 - i * 0.082], [0.09, -0.04 - i * 0.082], [0, -0.062 - i * 0.082], [-0.09, -0.045 - i * 0.082]], 0);
          });
          p.box(gold, -0.13, IMPOST - 0.02, 0.26, 0.06, 0.01);
          p.poly(gold, [[-0.125, IMPOST + 0.04], [0.125, IMPOST + 0.04], [0.08, IMPOST + 0.11], [-0.08, IMPOST + 0.11]]);
          p.box(gold, -0.115, -0.055, 0.23, 0.055, 0.01);
        });
        // Those who stand in front of the arches
        if (own[5] < crowd) guest.push(() => {
          if (story === 0) pen.at(x - front * 0.06, y + 0.04, 0.82, (p) => horse(p, beast, 'measure', 'awake'), 0, flip, 0.015);
          else if (story === 1) {
            // After you
            const wear = wearOf(look, placeAt(row, col, 1), sky, paints);
            actor(pen, { ...wear, hat: 'turban', hatColor: distinct(wear.hair, [cream, gold, ...paints], 90), legs: 'skirt', low: wear.top, cloth: 3, sleeve: 0.95, style: 6 }, { ...STANCES.bend, neck: [0.17, -0.62], hands: [[0.1, -0.4], [0.36, -0.3]], mood: 'smile' }, x - front * 0.43, y + 0.05, 0.62, flip);
            pen.at(x + front * 0.27, y + 0.04, 0.72, (p) => horse(p, beast, 'bow', 'shut'), 0, !flip, 0.017);
          } else if (story === 3) pen.at(x - front * 0.04, y + 0.05, 0.74, (p) => rollingHorse(p, beast), 0, flip, 0.016);
          else if (story === 4) {
            const foal = horseOf(col * 2 + row * 3 + 1, own[7], sky);
            pen.at(cx - 0.46, y + 0.05, 0.56, (p) => {
              horse(p, foal, 'stand', 'happy', true);
              p.limb(gold, [[0.68, -0.68], [0.9, -0.78]], [0.016, 0.016], 0.018);
              p.poly(ink, [[0.88, -0.83], [0.97, -0.84], [0.95, -0.76], [0.9, -0.74]], 0);
            }, 0, false, 0.02);
            pen.box(gold, cx - 0.14, y - 0.06, 0.13, 0.12, 0.01);
            pen.disc(ink, cx - 0.075, y - 0.055, 0.052, 0.014);
          } else if (story !== 2) pen.at(x, y + 0.04, 0.8, (p) => horse(p, beast, own[8] < 0.6 ? 'walk' : 'stand', own[9] < 0.5 ? 'awake' : 'happy'), 0, flip, 0.015);
        });
        if (story === 6 || story === 2) guest.push(() => {
          // The mouse hole is just the right size
          const small = horseOf(col * 2 + row * 3 + 2, own[10], ink);
          pen.at(cx, y + 0.015, 0.21, (p) => {
            p.form(one, opening(0.16), 0.05);
            p.form(ink, opening(), 0);
            p.clip((c) => {
              opening()(c);
              c.rect(0, -1.4, 2, 1.6);
            }, () => p.at(0.12, 0.02, 0.92, (q) => horse(q, small, 'walk', 'awake', true), 0, false, 0.03));
          });
        });
      }
      bandAt(y, 0.13, row * 2);
      pen.box(lerpColor(wall, line, 0.35), -halfX - 0.2, y + 0.13, halfX * 2 + 0.4, 0.035, 0, 0.01);
      for (const draw of guest) draw();
    }
    ctx.restore();
  },
};
