import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'garmentSize', label: 'Garment Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'mapDetail', label: 'Map Detail', min: 0.5, max: 1.6, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'customers', label: 'Customers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Maps ─────────

const MAPS = ['river', 'streets', 'sea', 'fields', 'contours', 'mountains', 'lines', 'forest', 'islands', 'coast'] as const;
type MapKind = (typeof MAPS)[number];

interface Sheet {
  kind: MapKind;
  land: string;
  water: string;
  mark: string;
  road: string;
  accent: string;
  /** Size of one repeat */
  s: number;
  /** Which piece of the country */
  n: number;
}

/** Always the same number between 0 and 1 for the same place on a sheet */
const spotOf = (n: number, i: number, j: number) => wrap(Math.sin(n * 7.31 + i * 12.9898 + j * 78.233) * 437.585, 1);

function drawMap(pen: Pen, { kind, land, water, mark, road, accent, s: size, n }: Sheet, [x0, y0, x1, y1]: Area) {
  const { ctx, pixel, look } = pen;
  const s = Math.max(size, 3 / pixel);
  const [i0, i1, j0, j1] = [Math.floor(x0 / s) - 1, Math.ceil(x1 / s) + 1, Math.floor(y0 / s) - 1, Math.ceil(y1 / s) + 1];
  const each = (draw: (x: number, y: number, i: number, j: number) => void) => {
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) draw(i * s, j * s, i, j);
  };
  const fine = s * pixel > 16;
  const island = (x: number, y: number, r: number, k: number): Dot[] => Array.from({ length: 7 }, (_, i) => polar(r * (0.66 + 0.5 * spotOf(n, k, i)), (i / 7) * TAU, x, y));
  const bend = (x: number, lift: number) => (c: Ctx) => {
    c.moveTo(x, y0 - s);
    for (let y = y0 - s, k = 0; y < y1 + s; y += s * 1.1, k++) c.bezierCurveTo(x + s * lift * (k % 2 ? -1 : 1), y + s * 0.3, x + s * lift * (k % 2 ? -1 : 1), y + s * 0.8, x, y + s * 1.1);
  };
  pen.flat(kind === 'sea' || kind === 'islands' ? water : land, x0, y0, x1 - x0, y1 - y0);
  if (kind === 'river') {
    if (fine) each((x, y, i, j) => {
      if (spotOf(n, i, j) > 0.45) pen.disc(mark, x + s * 0.4, y + s * 0.4, s * 0.17, s * 0.13);
    });
    for (let x = i0 * s; x < x1 + s * 2; x += s * 2.3) {
      pen.stroke(water, s * 0.5, bend(x, 0.9));
      pen.stroke(light(look, water, 0.5), s * 0.09, bend(x, 0.9));
      for (let j = j0; j < j1; j += 2) pen.stroke(water, s * 0.2, (c) => {
        c.moveTo(x, j * s);
        c.quadraticCurveTo(x + s * 0.8, j * s + s * 0.1, x + s * 1.2, (j - 0.9) * s);
      });
    }
    pen.stroke(road, s * 0.13, (c) => {
      for (let j = j0; j <= j1; j += 3) {
        c.moveTo(x0, j * s + s * 0.4);
        c.lineTo(x1, j * s - s * 0.2);
      }
    });
  } else if (kind === 'streets') {
    each((x, y, i, j) => {
      const roll = spotOf(n, i, j);
      const color = roll < 0.18 ? mark : roll < 0.28 ? water : roll < 0.42 ? accent : light(look, land, 0.45);
      if (roll > 0.7) {
        pen.flat(color, x, y, s * 0.36, s * 0.8);
        pen.flat(deep(look, land, 0.24), x + s * 0.46, y, s * 0.34, s * 0.34);
        pen.flat(color, x + s * 0.46, y + s * 0.44, s * 0.34, s * 0.36);
      } else pen.flat(color, x, y, s * 0.8, s * (roll < 0.5 ? 0.8 : 0.36));
    });
    pen.line(road, s * 0.26, [x0, mix(y0, y1, 0.3)], [x1, mix(y0, y1, 0.62)]);
    pen.disc(road, 0.02, mix(y0, y1, 0.47), s * 0.42);
    pen.disc(mark, 0.02, mix(y0, y1, 0.47), s * 0.24);
  } else if (kind === 'sea') {
    if (fine) pen.stroke(light(look, water, 0.45), s * 0.07, (c) => each((x, y, _, j) => {
      const left = x + (wrap(j, 2) ? s / 2 : 0);
      c.moveTo(left, y);
      c.quadraticCurveTo(left + s * 0.16, y - s * 0.2, left + s * 0.32, y);
      c.quadraticCurveTo(left + s * 0.48, y - s * 0.2, left + s * 0.64, y);
    }));
    each((x, y, i, j) => {
      if (wrap(i + j * 2, 5) !== 0) return;
      pen.form(land, (c) => traceSmooth(c, island(x, y, s * 0.95, i * 7 + j)), s * 0.12, light(look, water, 0.6));
      pen.disc(mark, x - s * 0.1, y, s * 0.26, s * 0.2);
    });
    ctx.save();
    ctx.setLineDash([s * 0.24, s * 0.3]);
    pen.stroke(accent, s * 0.13, (c) => {
      c.moveTo(x0, y1);
      c.bezierCurveTo(mix(x0, x1, 0.2), mix(y0, y1, 0.3), mix(x0, x1, 0.8), mix(y0, y1, 0.9), x1, y0);
    });
    ctx.restore();
  } else if (kind === 'fields') {
    const skew = 0.34;
    each((x, y, i, j) => {
      const color = [mark, accent, land, light(look, mark, 0.4), road][Math.floor(spotOf(n, i, j) * 5)];
      const at = (u: number, v: number): Dot => [x + u * s + (y + v * s) * skew, y + v * s - (x + u * s) * 0.16];
      pen.facet(color, at(0.04, 0.04), at(0.96, 0.04), at(0.96, 0.96), at(0.04, 0.96));
      if (fine && spotOf(n, j, i) > 0.35) for (let k = 0; k < 4; k++) pen.line(deep(look, color, 0.28), s * 0.06, spotOf(n, i + 5, j) > 0.5 ? at(0.14 + k * 0.24, 0.1) : at(0.1, 0.14 + k * 0.24), spotOf(n, i + 5, j) > 0.5 ? at(0.14 + k * 0.24, 0.9) : at(0.9, 0.14 + k * 0.24));
    });
    pen.stroke(water, s * 0.24, bend(mix(x0, x1, 0.62), 0.5));
  } else if (kind === 'contours') each((x, y, i, j) => {
    if (wrap(i + j * 2, 4) !== 0) return;
    for (const [k, r] of [1.5, 1.15, 0.8, 0.46].entries()) pen.form(lerpColor(land, mark, (k + 1) * 0.22), (c) => traceSmooth(c, island(x, y, s * r, i * 7 + j)), s * 0.07, deep(look, mark, 0.3));
  });
  else if (kind === 'mountains') {
    each((x, y, i, j) => {
      const [cx, high] = [x + (wrap(j, 2) ? s / 2 : 0), s * (0.72 + spotOf(n, i, j) * 0.42)];
      pen.facet(mark, [cx - s * 0.5, y], [cx, y - high], [cx + s * 0.5, y]);
      pen.facet(deep(look, mark, 0.32), [cx, y - high], [cx + s * 0.5, y], [cx + s * 0.08, y]);
      pen.facet(look.pale, [cx - s * 0.16, y - high * 0.68], [cx, y - high], [cx + s * 0.16, y - high * 0.68], [cx + s * 0.04, y - high * 0.56]);
    });
    pen.stroke(road, s * 0.13, bend(mix(x0, x1, 0.4), 1.1));
  } else if (kind === 'lines') {
    for (const [k, color] of [mark, accent, road, water].entries()) {
      const width = s * 0.24;
      const y = mix(y0, y1, 0.12 + k * 0.23);
      const x = mix(x0, x1, 0.2 + k * 0.2);
      const route: Dot[] = k % 2 ? [[x0, y + s], [x - s, y + s], [x, y], [x, y1]] : [[x0, y], [x, y], [x + s, y + s], [x1, y + s]];
      pen.line(color, width, ...route);
      for (const [a, b] of [[route[0], route[1]], [route[1], route[2]], [route[2], route[3]]]) for (const t of [0.35, 0.8]) pen.ball(look.pale, ...between(a, b, t), s * 0.17, s * 0.17, 0, s * 0.09);
    }
  } else if (kind === 'forest') {
    each((x, y, i, j) => {
      const roll = spotOf(n, i, j);
      const cx = x + (wrap(j, 2) ? s / 2 : 0);
      if (roll < 0.2) pen.disc(water, cx, y, s * 0.42, s * 0.28);
      else {
        pen.line(deep(look, mark, 0.5), s * 0.08, [cx, y], [cx, y + s * 0.34]);
        if (roll < 0.6) pen.facet(mark, [cx - s * 0.27, y + s * 0.1], [cx, y - s * 0.52], [cx + s * 0.27, y + s * 0.1]);
        else pen.disc(deep(look, mark, 0.16), cx, y - s * 0.14, s * 0.27, s * 0.3);
      }
    });
    ctx.save();
    ctx.setLineDash([s * 0.22, s * 0.28]);
    pen.stroke(accent, s * 0.12, bend(mix(x0, x1, 0.5), 1.2));
    ctx.restore();
  } else if (kind === 'islands') each((x, y, i, j) => {
    const cx = x + (wrap(j, 2) ? s / 2 : 0);
    const r = s * (0.24 + 0.26 * spotOf(n, i, j));
    pen.form([land, mark, accent][Math.floor(spotOf(n, j, i) * 3)], (c) => traceSmooth(c, island(cx, y, r, i * 7 + j)), s * 0.14, light(look, water, 0.55));
  });
  else {
    const edge = (shift: number) => (c: Ctx) => {
      c.moveTo(x1 + s * 9, y0 - s);
      for (let y = y0 - s, k = 0; y <= y1 + s; y += s * 0.8, k++) c.lineTo(mix(x0, x1, 0.42) + shift + (spotOf(n, k, 3) - 0.5) * s * 1.5, y);
      c.lineTo(x1 + s * 9, y1 + s);
      c.closePath();
    };
    for (const [k, by] of [0.55, 0.35, 0.18].entries()) pen.form(light(look, water, by), edge(-s * (0.9 - k * 0.32)), 0);
    pen.form(water, edge(0), 0);
    if (fine) each((x, y, i, j) => {
      if (x < mix(x0, x1, 0.3) && spotOf(n, i, j) > 0.3) pen.facet(mark, [x - s * 0.24, y], [x, y - s * 0.44], [x + s * 0.24, y]);
    });
    pen.stroke(accent, s * 0.1, (c) => {
      const [cx, cy] = [mix(x0, x1, 0.76), mix(y0, y1, 0.6)];
      starAt(cx, cy, s * 0.8, 4, 0.24)(c);
      c.moveTo(cx + s * 0.5, cy);
      c.arc(cx, cy, s * 0.5, 0, TAU);
    });
  }
}

/** Creases of the folded sheet: every second panel a little darker, light lines between them */
function drawFolds(pen: Pen, [x0, y0, x1, y1]: Area) {
  const [w, h] = [0.2, 0.27];
  for (let j = Math.floor(y0 / h); j * h < y1; j++) for (let i = Math.floor(x0 / w); i * w < x1; i++) if (wrap(i + j, 2)) pen.flat(withAlpha(pen.look.ink, 0.1), i * w, j * h, w, h);
  pen.stroke(withAlpha(pen.look.pale, 0.62), 0.007, (c) => {
    for (let x = Math.ceil(x0 / w) * w; x < x1; x += w) {
      c.moveTo(x, y0);
      c.lineTo(x, y1);
    }
    for (let y = Math.ceil(y0 / h) * h; y < y1; y += h) {
      c.moveTo(x0, y);
      c.lineTo(x1, y);
    }
  });
}

function mapForm(pen: Pen, sheet: Sheet, trace: (c: Ctx) => void, area: Area, rim = pen.rim) {
  pen.form(sheet.kind === 'sea' || sheet.kind === 'islands' ? sheet.water : sheet.land, trace, rim, pen.look.night ? undefined : pen.look.ink);
  pen.clip(trace, () => {
    drawMap(pen, sheet, area);
    drawFolds(pen, area);
  });
}

/** The outline of a sleeve or a trouser leg */
const tube = (points: readonly Dot[], widths: readonly number[]) => (c: Ctx) => {
  const spots = sampleLimb(points, widths, 6);
  const side = (k: 1 | -1) => spots.map(([x, y, w], i): Dot => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
    return [x + Math.sin(turn) * w * k, y - Math.cos(turn) * w * k];
  });
  const outline = [...side(1), ...side(-1).reverse()];
  outline.forEach((point, i) => c[i ? 'lineTo' : 'moveTo'](...point));
  c.closePath();
};

// ── Clothes on people, on dummies and on hangers. A grown person is one unit tall. ─────────

type Garment = 'coat' | 'dress' | 'trousers' | 'cape';
type Arms = 'wide' | 'down' | 'up' | 'hips';
type Wearer = { kind: 'person'; wear: Wear; face: -1 | 0 | 1 | 'back'; mood: Mood } | { kind: 'dummy'; wood: string } | { kind: 'hanger'; wood: string };

const ARMS: Record<Arms, readonly Dot[]> = {
  wide: [[0.15, -0.75], [0.33, -0.73], [0.5, -0.75]],
  down: [[0.15, -0.75], [0.27, -0.6], [0.32, -0.42]],
  up: [[0.15, -0.75], [0.3, -0.8], [0.38, -0.98]],
  hips: [[0.15, -0.75], [0.33, -0.64], [0.22, -0.48]],
};

function drawGarment(pen: Pen, garment: Garment, sheet: Sheet, wearer: Wearer, pose: Arms = 'down', far: Arms = pose) {
  const { look } = pen;
  const area: Area = [-0.6, -0.95, 0.6, 0.02];
  const person = wearer.kind === 'person' ? wearer : null;
  const arms = ([[-1, far], [1, pose]] as const).map(([s, name]) => ARMS[name].map(([x, y]): Dot => [x * s, y]));
  const cloth = distinct(sheet.land, [sheet.accent, look.pale, look.ink], 80);
  if (person) {
    const { wear } = person;
    for (const s of [-1, 1]) {
      if (garment !== 'trousers') pen.limb(garment === 'coat' ? wear.low : wear.skin, [[s * 0.075, -0.3], [s * 0.08, -0.03]], [0.04, 0.032]);
      pen.blob(wear.shoe, [[s * 0.04, -0.045], [s * 0.12, -0.05], [s * 0.18, -0.005], [s * 0.05, 0.005]]);
    }
  } else if (wearer.kind === 'dummy') {
    pen.line(deep(look, wearer.wood, 0.4), 0.05, [0, -0.3], [0, 0]);
    pen.box(wearer.wood, -0.15, -0.035, 0.3, 0.04, 0.02);
    pen.box(light(look, wearer.wood, 0.45), -0.05, -0.92, 0.1, 0.14, 0.02);
    pen.ball(wearer.wood, 0, -0.94, 0.055, 0.045);
  } else if (wearer.kind === 'hanger') {
    pen.stroke(look.ink, 0.018, (c) => c.arc(0, -0.91, 0.035, Math.PI * 0.8, Math.PI * 2.4));
    pen.limb(wearer.wood, [[-0.17, -0.8], [0, -0.87], [0.17, -0.8]], [0.018, 0.018, 0.018]);
  }
  const sleeve = (points: readonly Dot[]) => {
    if (garment === 'coat') mapForm(pen, sheet, tube(points, [0.066, 0.075, 0.082]), area);
    else if (person) {
      pen.limb(person.wear.skin, points, [0.034, 0.032, 0.026]);
      if (garment === 'trousers') pen.limb(person.wear.top, points.slice(0, 2), [0.052, 0.046]);
      if (garment === 'dress') mapForm(pen, sheet, tube(points.slice(0, 2), [0.07, 0.085]), area);
    }
  };
  if (person) for (const points of arms) {
    const [a, b] = [points[1], points[2]];
    const reach = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (garment !== 'cape') pen.ball(person.wear.skin, b[0] + ((b[0] - a[0]) / reach) * 0.03, b[1] + ((b[1] - a[1]) / reach) * 0.03, 0.038);
  }
  if (garment !== 'cape') for (const points of arms) sleeve(points);
  if (garment === 'trousers') {
    if (person) pen.blob(person.wear.top, [[0, -0.82], [0.13, -0.8], [0.15, -0.62], [0.13, -0.46], [-0.13, -0.46], [-0.15, -0.62], [-0.13, -0.8]]);
    const legs = (c: Ctx) => {
      c.moveTo(-0.14, -0.54);
      c.lineTo(0.14, -0.54);
      c.quadraticCurveTo(0.22, -0.3, 0.27, -0.03);
      c.quadraticCurveTo(0.15, 0.0, 0.04, -0.03);
      c.lineTo(0.0, -0.34);
      c.lineTo(-0.04, -0.03);
      c.quadraticCurveTo(-0.15, 0.0, -0.27, -0.03);
      c.quadraticCurveTo(-0.22, -0.3, -0.14, -0.54);
      c.closePath();
    };
    mapForm(pen, sheet, legs, area);
    if (person) for (const s of [-1, 1]) {
      pen.line(cloth, 0.026, [s * 0.09, -0.54], [s * 0.075, -0.8]);
      pen.ball(look.pale, s * 0.09, -0.52, 0.016, 0.016, 0, 0.008);
    }
  } else {
    const body = (c: Ctx) => {
      const waist = garment === 'dress' ? 0.1 : garment === 'coat' ? 0.17 : 0.27;
      const [hem, low] = garment === 'dress' ? [0.44, -0.12] : garment === 'coat' ? [0.31, -0.15] : [0.43, -0.13];
      c.moveTo(-0.055, -0.83);
      c.lineTo(0.055, -0.83);
      c.quadraticCurveTo(0.18, -0.82, 0.19, -0.74);
      c.quadraticCurveTo(waist + 0.02, -0.64, waist, -0.54);
      c.quadraticCurveTo(hem * 0.78, -0.42, hem, low);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(hem - (i + 0.5) * hem * 0.5, low + 0.05, hem - (i + 1) * hem * 0.5, low);
      c.quadraticCurveTo(-hem * 0.78, -0.42, -waist, -0.54);
      c.quadraticCurveTo(-waist - 0.02, -0.64, -0.19, -0.74);
      c.quadraticCurveTo(-0.18, -0.82, -0.055, -0.83);
      c.closePath();
    };
    mapForm(pen, sheet, body, area);
    if (garment === 'dress') pen.limb(cloth, [[-0.105, -0.54], [0, -0.525], [0.105, -0.54]], [0.024, 0.024, 0.024]);
    else if (person?.face === 'back') pen.line(deep(look, sheet.land, 0.6), 0.012, [0, -0.8], [0, -0.14]);
    else {
      pen.line(deep(look, sheet.land, 0.65), 0.014, [0, -0.72], [0, -0.12]);
      for (const s of [-1, 1]) pen.poly(cloth, [[0, -0.7], [s * 0.05, -0.84], [s * 0.15, -0.78], [s * 0.09, -0.72]]);
      if (garment === 'coat') for (const y of [-0.62, -0.5, -0.38]) pen.ball(cloth, 0.045, y, 0.018, 0.018, 0, 0.009);
    }
  }
  if (person) {
    const { wear, face, mood } = person;
    pen.limb(wear.skin, [[0, -0.8], [0, -0.88]], [0.032, 0.032]);
    const size = wear.child ? 0.15 : 0.12;
    pen.at(0, -0.84 - size, size, (h) => {
      if (face === 'back') {
        h.ball(wear.skin, 0, 0, 0.96, 1);
        h.blob(wear.hair, [[0, -1.18], [0.96, -0.72], [1.06, 0.1], [0.62, 0.74], [-0.62, 0.74], [-1.06, 0.1], [-0.96, -0.72]]);
        drawHat(h, wear.hat, wear.hatColor, true);
      } else drawHead(h, wear, face, mood);
    }, 0, false, 0.11);
  }
}

/** A hat that is a mountain, with somebody on the way up */
function mountainHat(pen: Pen, sheet: Sheet, flag: string) {
  const { look } = pen;
  pen.ball(sheet.mark, 0, 0, 0.32, 0.055);
  const rock: Dot[] = [[-0.23, 0.01], [-0.12, -0.2], [-0.07, -0.18], [0.03, -0.42], [0.1, -0.27], [0.14, -0.29], [0.24, 0.01]];
  const trace = (c: Ctx) => {
    for (const point of rock) c.lineTo(...point);
    c.closePath();
  };
  mapForm(pen, { ...sheet, kind: 'contours', s: sheet.s * 0.8 }, trace, [-0.3, -0.45, 0.3, 0.05]);
  pen.poly(look.pale, [[-0.03, -0.29], [0.03, -0.42], [0.09, -0.29], [0.05, -0.31], [0.02, -0.26]], 0.012);
  pen.line(look.ink, 0.013, [0.03, -0.42], [0.03, -0.58]);
  pen.poly(flag, [[0.03, -0.58], [0.15, -0.54], [0.03, -0.49]], 0.01);
}

// ── The shop ─────────

const TALL = 1.12;

interface Shop {
  pen: Pen;
  look: Look;
  line: string;
  paints: readonly string[];
  wood: string;
  sheet: (k: number, kind?: MapKind) => Sheet;
  client: (k: number, garment: Garment, sheet: Sheet, x: number, y: number, change?: { arms?: Arms; far?: Arms; face?: -1 | 0 | 1 | 'back'; mood?: Mood; wear?: Partial<Wear>; size?: number; over?: (pen: Pen) => void }) => void;
  helper: (k: number, pose: Pose, x: number, y: number, mirror?: boolean, extra?: Extras, change?: Partial<Wear>, size?: number) => void;
}

function scissors(pen: Pen, x: number, y: number, size: number, turn: number, grip: string) {
  const { look } = pen;
  const steel = lerpColor(look.ink, look.pale, 0.72);
  pen.at(x, y, size, (p) => {
    for (const s of [-1, 1]) {
      p.poly(steel, [[0, s * 0.02], [0.62, s * 0.2], [0.02, -s * 0.07], [-0.1, -s * 0.09]]);
      p.stroke(deep(look, grip, 0.6), 0.13, (c) => c.ellipse(-0.3, -s * 0.17, 0.14, 0.1, s * 0.4, 0, TAU));
      p.stroke(grip, 0.08, (c) => c.ellipse(-0.3, -s * 0.17, 0.14, 0.1, s * 0.4, 0, TAU));
    }
    p.disc(look.ink, 0, 0, 0.035);
  }, turn, false, 0.03);
}

const tape = (pen: Pen, color: string, points: readonly Dot[]) => {
  pen.limb(color, points, points.map(() => 0.02), 0.012);
  if (pen.pixel > 90) for (const [x, y] of sampleLimb(points, [0.02], 4)) pen.line(pen.look.ink, 0.007, [x, y - 0.015], [x, y + 0.006]);
};

const lens = (look: Look) => (p: Pen) => {
  p.line(near(look, 28, 0.36), 0.045, [0, 0.03], [0.05, -0.08]);
  p.ball(near(look, 46, 0.72), 0.1, -0.18, 0.105, 0.105, 0, 0.02);
  p.ball(light(look, near(look, 200, 0.75), 0.5), 0.1, -0.18, 0.076, 0.076, 0, 0.012);
};

const SHOP: readonly ((shop: Shop) => void)[] = [
  ({ pen, look, paints, wood, sheet, client, helper }) => { // The river runs down the sleeve
    pen.ball(wood, 0, 0.0, 0.42, 0.075);
    client(0, 'coat', sheet(0, 'river'), 0, -0.04, { arms: 'wide', mood: 'smile' });
    helper(1, { ...STANCES.kneel, hands: [[0.2, -0.3], [0.27, -0.24]], mood: 'puff' }, -0.72, 0.1, false, { head: (h) => {
      for (const a of [-0.2, 0.1, 0.4]) h.line(look.ink, 0.07, [0.62, 0.46], [1.1, 0.46 + a]);
    } });
    tape(pen, near(look, 48, 0.8), [[0.56, -0.84], [0.6, -0.5], [0.54, -0.3], [0.62, -0.06]]);
    helper(2, { ...STANCES.reach, hands: [[0.16, -0.94], [0.2, -0.98]] }, 0.86, 0.06, true, {}, { hat: 'scarf' }, 0.86);
    pen.box(paints[1 % paints.length], -1.0, -0.12, 0.2, 0.16, 0.03);
  },
  ({ pen, look, paints, wood, sheet, client }) => { // A mountain is a hat
    const own = sheet(0, 'forest');
    client(0, 'dress', own, -0.36, 0.04, { arms: 'hips', mood: 'shut', wear: { hat: 'none' }, over: (p) => p.at(0, -1.05, 1, (h) => mountainHat(h, sheet(2), paints[0])) });
    // The mirror sees it too
    pen.ball(wood, 0.52, -0.66, 0.34, 0.62);
    pen.line(wood, 0.06, [0.3, 0.06], [0.4, -0.14]);
    pen.line(wood, 0.06, [0.74, 0.06], [0.64, -0.14]);
    const glass = (c: Ctx) => c.ellipse(0.52, -0.66, 0.28, 0.55, 0, 0, TAU);
    pen.form(light(look, near(look, 200, 0.76), 0.3), glass);
    pen.clip(glass, () => {
      client(0, 'dress', own, 0.56, 0.12, { arms: 'hips', mood: 'smile', size: 0.86, wear: { hat: 'none' }, over: (p) => p.at(0, -1.05, 1, (h) => mountainHat(h, sheet(2), paints[0])) });
      pen.facet(withAlpha(look.pale, 0.3), [0.3, -0.6], [0.56, -1.3], [0.68, -1.3], [0.36, -0.4]);
    });
  },
  ({ pen, look, sheet, client, helper, paints }) => { // His village is on the back of a stranger
    client(0, 'coat', sheet(0, 'fields'), 0.16, 0.02, { arms: 'down', face: 'back', size: 1.14, over: (p) => {
      for (const [i, [x, y]] of ([[-0.1, -0.44], [0.0, -0.4], [0.09, -0.46], [-0.02, -0.53]] as const).entries()) {
        p.box(look.pale, x - 0.032, y - 0.04, 0.064, 0.05, 0, 0.01);
        p.poly(i === 3 ? paints[1 % paints.length] : near(look, 8, 0.48), [[x - 0.045, y - 0.04], [x, y - (i === 3 ? 0.14 : 0.085)], [x + 0.045, y - 0.04]], 0.01);
      }
      p.stroke(near(look, 4, 0.5), 0.016, (c) => c.ellipse(0, -0.47, 0.17, 0.12, 0, 0, TAU));
    } });
    helper(1, { ...STANCES.reach, hands: [[0.24, -0.5], [0.24, -0.56]], mood: 'open' }, -0.52, 0.08, false, { held: [null, lens(look)], back: (p) => p.box(paints[0], -0.24, 0.02, 0.2, 0.3, 0.06, 0.016) }, { hat: 'cap' });
    helper(2, STANCES.point, 0.86, 0.08, true, {}, {}, 0.8);
  },
  ({ pen, wood, sheet, client, helper, paints }) => { // Cut out of a large sheet
    const own = sheet(0, 'coast');
    pen.line(wood, 0.05, [-0.98, -1.3], [0.34, -1.3]);
    pen.at(-0.32, 0, 1, (p) => {
      const torn = (c: Ctx) => {
        c.moveTo(-0.56, -1.28);
        c.lineTo(0.56, -1.28);
        c.lineTo(0.56, -0.62);
        for (const [x, y] of [[0.44, -0.5], [0.4, -0.58], [0.28, -0.44], [0.16, -0.5], [0.08, -0.26], [-0.06, -0.34], [-0.16, -0.16], [-0.3, -0.24], [-0.42, -0.08], [-0.56, -0.14]]) c.lineTo(x, y);
        c.closePath();
      };
      mapForm(p, { ...own, s: own.s * 1.3 }, torn, [-0.6, -1.3, 0.6, 0]);
    });
    helper(0, { ...STANCES.reach, hands: [[0.24, -0.6], [0.27, -0.58]], mood: 'puff' }, 0.44, 0.1, true, {}, { hat: 'none' });
    scissors(pen, -0.02, -0.52, 0.52, 2.9, paints[0]);
    pen.at(0.84, 0.02, TALL * 0.86, (p) => drawGarment(p, 'dress', sheet(1), { kind: 'dummy', wood }));
    client(3, 'cape', sheet(3), -0.72, 0.14, { size: 0.68, mood: 'laugh' });
  },
  ({ pen, look, sheet, client, helper, paints }) => { // A town has come out at the knee
    client(0, 'trousers', sheet(0, 'streets'), -0.1, 0.02, { arms: 'up', mood: 'open', size: 1.16, over: (p) => {
      p.ball(look.ink, 0.15, -0.25, 0.08, 0.05, 0.2);
      for (const [i, [x, h]] of ([[0.09, 0.1], [0.14, 0.17], [0.2, 0.12]] as const).entries()) {
        p.box(i === 1 ? look.pale : light(look, paints[i % paints.length], 0.5), x - 0.025, -0.25 - h, 0.055, h, 0, 0.01);
        p.poly(paints[(i + 1) % paints.length], [[x - 0.04, -0.25 - h], [x + 0.003, -0.31 - h], [x + 0.045, -0.25 - h]], 0.01);
        p.flat(look.ink, x - 0.008, -0.235 - h + 0.02, 0.016, 0.026);
      }
    } });
    helper(1, { ...STANCES.kneel, hands: [[0.2, -0.36], [0.26, -0.34]], mood: 'open' }, 0.64, 0.1, true, { held: [null, lens(look)] });
    helper(2, STANCES.shrug, -0.82, 0.08, false, {});
  },
  ({ pen, look, wood, sheet, helper, paints }) => { // A coat is chalked on the table
    helper(0, { ...STANCES.look, hands: [[0.24, -0.62], [0.28, -0.6]] }, -0.74, -0.18, false, {}, { hat: 'none' });
    helper(1, { ...STANCES.look, hands: [[0.24, -0.62], [0.28, -0.6]], mood: 'puff' }, 0.76, -0.16, true, {});
    for (const x of [-0.84, 0.76]) pen.box(wood, x, -0.3, 0.09, 0.42, 0.02);
    pen.poly(light(look, wood, 0.2), [[-0.78, -0.68], [0.78, -0.68], [1, -0.26], [-1, -0.26]]);
    pen.box(wood, -1, -0.27, 2, 0.08, 0.01);
    const cloth = (c: Ctx) => {
      c.moveTo(-0.66, -0.66);
      c.lineTo(0.68, -0.66);
      c.lineTo(0.84, -0.28);
      c.lineTo(0.8, -0.04);
      c.lineTo(0.44, -0.1);
      c.lineTo(0.1, -0.03);
      c.lineTo(-0.3, -0.1);
      c.lineTo(-0.82, -0.04);
      c.lineTo(-0.82, -0.28);
      c.closePath();
    };
    mapForm(pen, sheet(0, 'sea'), cloth, [-0.9, -0.7, 0.9, 0]);
    pen.ctx.save();
    pen.ctx.setLineDash([0.04, 0.035]);
    pen.stroke(look.pale, 0.02, (c) => {
      for (const [x, y] of [[-0.12, -0.62], [0.14, -0.62], [0.46, -0.52], [0.42, -0.46], [0.2, -0.5], [0.3, -0.3], [-0.26, -0.3], [-0.18, -0.5], [-0.4, -0.46], [-0.44, -0.52]]) c.lineTo(x, y);
      c.closePath();
    });
    pen.ctx.restore();
    scissors(pen, 0.52, -0.42, 0.34, -0.3, paints[0]);
    pen.at(-0.52, -0.42, 0.5, (p) => drawBeast(p, { kind: 'cat', coat: lerpColor(look.ink, look.pale, 0.34), mark: look.pale, belly: look.pale, dark: near(look, 350, 0.6) }, 'lie', 'sleep'), 0, false, 0.034);
    helper(2, { ...STANCES.crawl, mood: 'open' }, 0.1, 0.18, false, {}, {}, 0.8);
  },
  ({ pen, wood, line, sheet, client }) => { // The rail
    pen.line(line, 0.05, [-1, -1.3], [1, -1.3]);
    pen.line(wood, 0.03, [-1, -1.3], [1, -1.3]);
    for (const [i, garment] of (['coat', 'dress', 'trousers', 'coat'] as const).entries()) pen.at(-0.72 + i * 0.48, -0.4, 0.94, (p) => drawGarment(p, garment, sheet(i), { kind: 'hanger', wood }, 'down'));
    client(1, 'cape', sheet(4), -0.38, 0.16, { size: 0.86, face: 1, mood: 'open' });
    client(2, 'trousers', sheet(5), 0.46, 0.16, { size: 0.9, face: -1, arms: 'hips' });
  },
  ({ pen, look, sheet, client, helper, paints, line }) => { // The dog has a coat as well
    client(0, 'dress', sheet(0, 'islands'), -0.3, 0.02, { arms: 'up', far: 'hips', mood: 'laugh', wear: { hat: 'straw', hatColor: near(look, 44, 0.74) } });
    pen.at(0.52, 0.08, 0.92, (p) => {
      drawBeast(p, { kind: 'dog', coat: near(look, 30, 0.66), mark: near(look, 24, 0.4), belly: light(look, near(look, 36, 0.82), 0.4), dark: near(look, 24, 0.34) }, 'stand', 'happy');
      const coat = (c: Ctx) => traceSmooth(c, [[-0.35, -0.42], [-0.18, -0.54], [0.1, -0.52], [0.25, -0.53], [0.27, -0.3], [0.1, -0.2], [-0.14, -0.2], [-0.36, -0.26]]);
      mapForm(p, sheet(1, 'mountains'), coat, [-0.4, -0.6, 0.35, -0.15], 0.022);
      p.limb(paints[0], [[0.27, -0.54], [0.32, -0.4], [0.28, -0.3]], [0.024, 0.024, 0.024], 0.016);
    }, 0, false, 0.034);
    pen.stroke(line, 0.014, (c) => {
      c.moveTo(0.13, -1.1);
      c.quadraticCurveTo(0.4, -0.9, 0.78, -0.42);
    });
    helper(1, { ...STANCES.kneel, mood: 'laugh' }, -0.9, 0.12, false, {});
  },
];

// scheme-mode: semantic — bg for the shop, foregrounds for the maps and clothes
export const tornMapTailor: PatternGenerator = {
  name: 'torn-map-tailor',
  displayName: 'Torn Map Tailor',
  description:
    'A tailor makes clothes from old maps: a river runs down a sleeve, a mountain is a hat, a town has come out at the knee, a traveller finds his village on the back of a stranger, and the scraps on the floor are islands.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const garmentSize = getParam(options, paramDefs, 'garmentSize');
    const detail = getParam(options, paramDefs, 'mapDetail');
    const customers = getParam(options, paramDefs, 'customers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.355, 64);
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.016);
    const [slideX, slideY, first, step, mapRoll] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const [across, down] = [2.12, 1.64];
    const [offX, offY] = [(slideX - 0.5) * across, 0.66 + (slideY - 0.5) * 0.4];
    const stride = pick([1, 3, 5], step);
    const wood = near(look, 28, 0.5);
    const wall = night ? toned(look, bg, 0.05) : bg;
    const sea = night ? tint(look, near(look, 210, 0.5), 0.6, 0.24) : lerpColor(bg, near(look, 205, 0.6), 0.5);
    pen.flat(wall, -halfX, -halfY, halfX * 2, halfY * 2);
    // The wall is squared like the sheet of an atlas, very quietly
    const quiet = tint(look, paints[1 % paints.length], night ? 0.24 : 0.17);
    pen.stroke(quiet, 0.014, (c) => {
      for (let i = Math.floor((-halfX - offX) / 0.36); i * 0.36 + offX < halfX; i++) {
        c.moveTo(i * 0.36 + offX, -halfY);
        c.lineTo(i * 0.36 + offX, halfY);
      }
      for (let j = Math.floor((-halfY - offY) / 0.328); j * 0.328 + offY < halfY; j++) {
        c.moveTo(-halfX, j * 0.328 + offY);
        c.lineTo(halfX, j * 0.328 + offY);
      }
    });

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      if (ground + 0.4 < -halfY || ground - 1.9 > halfY) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      // The floor is the sea, and what falls down becomes an island
      if (ground - 0.24 < halfY && ground + 0.34 > -halfY) {
        pen.flat(sea, -halfX, ground - 0.2, halfX * 2, 0.5);
        pen.flat(light(look, sea, 0.4), -halfX, ground - 0.2, halfX * 2, 0.03);
        pen.stroke(light(look, sea, 0.35), 0.014, (c) => {
          for (let i = Math.floor((-halfX - offX) / 0.4); i * 0.4 + offX < halfX; i++) for (const k of [0, 1, 2]) {
            const [wx, wy] = [(i + k * 0.37) * 0.4 + offX, ground - 0.09 + k * 0.14];
            c.moveTo(wx, wy);
            c.quadraticCurveTo(wx + 0.04, wy - 0.035, wx + 0.08, wy);
            c.quadraticCurveTo(wx + 0.12, wy - 0.035, wx + 0.16, wy);
          }
        });
      }
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        if (Math.abs(x) > halfX + across * 0.6) continue;
        const serial = col + row * 3;
        const hues = paints.map((_, i) => paints[wrap(i + serial, paints.length)]);
        const [turn] = rolls(placeAt(row, col, 50), 1);
        const sheet = (k: number, kind?: MapKind): Sheet => {
          const n = serial * 3 + k * 5 + Math.floor(mapRoll * 20);
          const water = near(look, 205, night ? 0.56 : 0.6);
          const land = [light(look, near(look, 46, 0.82), 0.35), light(look, near(look, 110, 0.7), 0.3), light(look, near(look, 24, 0.72), 0.35), light(look, near(look, 80, 0.8), 0.5)][wrap(n, 4)];
          const mark = distinct(land, [near(look, [130, 24, 8, 150][wrap(n + k, 4)], 0.46), hues[0], ink], 80);
          return {
            kind: kind ?? MAPS[wrap(n, MAPS.length)],
            land,
            water: distinct(land, [water, near(look, 200, 0.4), ink], 70),
            mark,
            road: distinct(land, [near(look, 40, 0.68), hues[1 % hues.length], pale], 75),
            accent: distinct(land, [near(look, 4, 0.5), hues[2 % hues.length], ink], 90),
            s: Math.max(0.15, 7 / unit) / detail,
            n,
          };
        };
        pen.at(x, ground, 1, (at) => {
          for (let i = 0; i < 4; i++) {
            const [px, py, size] = rolls(placeAt(row, col, 60 + i), 3);
            const [cx, cy] = [mix(-1.02, 1.02, (i + px * 0.7) / 4), mix(0.06, 0.24, py)];
            const r = 0.09 + size * 0.06;
            const scrap = Array.from({ length: 8 }, (_, k): Dot => {
              const [a, b] = polar(r * (k % 2 ? 0.78 : 1.15), (k / 8) * TAU + size);
              return [cx + a, cy + b * 0.42];
            });
            mapForm(at, sheet(i + 3), (c) => {
              for (const point of scrap) c.lineTo(...point);
              c.closePath();
            }, [cx - 0.2, cy - 0.1, cx + 0.2, cy + 0.1], 0.01);
          }
          cycle(SHOP, (col + row * 3) * stride, first)({
            pen: at,
            look,
            line,
            paints: hues,
            wood,
            sheet,
            client: (k, garment, own, px, py, { arms = 'down', far = arms, face = 0, mood = 'smile', wear: change = {}, size = 1, over } = {}) => {
              const roll = crowdAt(row, col, k);
              const wear = wearOf(look, roll, wall, paints);
              const [hat] = rolls(roll, 1);
              if (k > 0 && k / 3.5 > customers) return;
              const dressed: Wear = { ...wear, hat: hat < 0.2 ? 'turban' : hat < 0.35 ? 'bobble' : hat < 0.5 ? 'bow' : 'none', ...change };
              at.at(px, py, TALL * size * garmentSize, (p) => {
                drawGarment(p, garment, own, { kind: 'person', wear: size < 0.8 ? young(look, dressed) : dressed, face, mood }, arms, far);
                over?.(p);
              }, 0, false, 0.018);
            },
            helper: (k, pose, px, py, mirror = false, extra = {}, change = {}, size = 1) => {
              const roll = crowdAt(row, col, k);
              const wear = wearOf(look, roll, wall, paints);
              const [age, hat] = rolls(roll, 2);
              if (k > 0 && k / 3.5 > customers) return;
              const dressed: Wear = { ...wear, hat: hat < 0.2 ? 'cap' : hat < 0.4 ? 'band' : 'none', ...change };
              const small = age < 0.3 && k > 0;
              actor(at, small ? young(look, dressed) : dressed, pose, px, py, 0.88 * size * (small ? 0.8 : 1), mirror, extra);
            },
          });
        }, 0, turn < 0.4);
      }
    }
    ctx.restore();
  },
};
