import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ticketSize', label: 'Ticket Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ticketPictures', label: 'Ticket Pictures', min: 2, max: 10, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'travellers', label: 'Travellers', min: 0.35, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Poses for people ─────────

const STANCES = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.2, -1.04]], feet: [[-0.07, 0], [0.07, 0]], arms: [1, 1], face: 0, mood: 'laugh' },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -1.02], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  shrug: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.26, -0.68], [0.26, -0.68]], feet: [[-0.07, 0], [0.07, 0]], arms: [-1, 1], face: 0, mood: 'open' },
  reach: { hip: [0, -0.46], neck: [0.04, -0.77], hands: [[0.2, -1.03], [0.28, -0.96]], feet: [[-0.1, 0], [0.08, 0]] },
  dance: { hip: [0.02, -0.46], neck: [-0.03, -0.77], hands: [[-0.28, -0.9], [0.26, -0.96]], feet: [[-0.02, 0], [0.28, -0.14]], arms: [1, -1], legs: [1, -1], face: 0, mood: 'laugh' },
} satisfies Record<string, Pose>;

/** The same clothes on a child: no beard and no grey hair */
const young = (look: Look, wear: Wear): Wear => ({ ...wear, child: true, style: wear.style === 6 ? 7 : wear.style, hair: look.hairs.includes(wear.hair) ? wear.hair : distinct(wear.skin, look.hairs, 60), build: Math.min(wear.build, 1.1) });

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

// ── Birds ─────────

/** Looks to the right and stands on y = 0, one unit high */
function bird(pen: Pen, { base, wing, beak, kind = 'pigeon', mood = 'awake' }: { base: string; wing: string; beak: string; kind?: 'pigeon' | 'gull' | 'hen'; mood?: 'awake' | 'sleep' }) {
  const { look } = pen;
  for (const x of [-0.08, 0.1]) pen.line(beak, 0.05, [x, -0.3], [x, -0.02], [x + 0.12, 0]);
  if (kind === 'hen') pen.blob(wing, [[-0.4, -0.5], [-0.85, -1.02], [-0.6, -1.05], [-0.5, -0.92], [-0.3, -0.96], [-0.1, -0.6]]);
  else pen.poly(wing, [[-0.3, -0.52], [-0.92, -0.34], [-0.86, -0.24], [-0.2, -0.28]]);
  const body: Dot[] = [[0.4, -0.96], [0.56, -0.78], [0.46, -0.46], [0.16, -0.24], [-0.24, -0.26], [-0.5, -0.5], [-0.1, -0.64], [0.12, -0.84], [0.2, -0.95]];
  pen.blob(base, body);
  pen.blob(wing, [[0.1, -0.58], [0.12, -0.4], [-0.2, -0.32], [-0.62, -0.44], [-0.3, -0.58]]);
  pen.poly(beak, [[0.53, -0.88], [0.76, -0.78], [0.52, -0.72]]);
  if (kind === 'hen') {
    for (const x of [0.22, 0.34, 0.46]) pen.ball(near(look, 4, 0.5), x, -0.99, 0.08);
    pen.ball(near(look, 4, 0.5), 0.54, -0.64, 0.06, 0.09);
  }
  const eye = distinct(base, [look.ink, look.pale], 95);
  if (mood === 'sleep') pen.arc(eye, 0.035, 0.4, -0.84, 0.06, 0.1, Math.PI);
  else pen.disc(eye, 0.4, -0.82, 0.045);
}

// ── Tickets. One unit long and 0.66 high around (0, 0). ─────────

const HIGH = 0.66;

/** Pictures in one flat colour, about 0.5 high */
const PRINTS: readonly ((c: Ctx) => void)[] = [
  // A train
  (c) => {
    c.roundRect(-0.3, -0.12, 0.42, 0.24, 0.03);
    c.roundRect(0.06, -0.2, 0.2, 0.32, 0.03);
    c.rect(-0.22, -0.23, 0.08, 0.13);
    for (const x of [-0.2, -0.04, 0.16]) {
      c.moveTo(x + 0.07, 0.15);
      c.arc(x, 0.15, 0.07, 0, TAU);
    }
  },
  (c) => starAt(0, 0.01, 0.27)(c),
  // The moon
  (c) => {
    c.arc(0, 0, 0.25, 0.9, TAU - 0.9);
    c.quadraticCurveTo(-0.06, 0, Math.cos(0.9) * 0.25, Math.sin(0.9) * 0.25);
    c.closePath();
  },
  // A cat
  (c) => {
    for (const [x, y] of [[-0.24, -0.26], [-0.08, -0.14], [0.08, -0.14], [0.24, -0.26], [0.25, 0.06], [0.14, 0.22], [-0.14, 0.22], [-0.25, 0.06]]) c.lineTo(x, y);
    c.closePath();
  },
  // A fish
  (c) => {
    c.moveTo(0.29, 0);
    c.quadraticCurveTo(0.06, -0.3, -0.16, -0.02);
    c.lineTo(-0.3, -0.18);
    c.lineTo(-0.3, 0.18);
    c.lineTo(-0.16, 0.02);
    c.quadraticCurveTo(0.06, 0.3, 0.29, 0);
    c.closePath();
  },
  // A boat
  (c) => {
    for (const run of [[[-0.28, 0.06], [0.28, 0.06], [0.18, 0.23], [-0.18, 0.23]], [[-0.02, -0.28], [-0.02, 0.02], [-0.24, 0.02]], [[0.03, -0.22], [0.22, 0.02], [0.03, 0.02]]]) {
      run.forEach(([x, y], i) => c[i ? 'lineTo' : 'moveTo'](x, y));
      c.closePath();
    }
  },
  // An umbrella
  (c) => {
    c.moveTo(-0.28, 0);
    c.bezierCurveTo(-0.26, -0.34, 0.26, -0.34, 0.28, 0);
    for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.21 - i * 0.14, -0.07, 0.14 - i * 0.14, 0);
    c.closePath();
    c.rect(-0.02, -0.02, 0.04, 0.27);
  },
  // Mountains
  (c) => {
    for (const run of [[[-0.32, 0.2], [-0.12, -0.22], [0.06, 0.2]], [[-0.04, 0.2], [0.14, -0.08], [0.32, 0.2]]]) {
      run.forEach(([x, y], i) => c[i ? 'lineTo' : 'moveTo'](x, y));
      c.closePath();
    }
  },
  // A bird
  (c) => {
    c.moveTo(0.3, -0.12);
    c.lineTo(0.19, -0.18);
    c.bezierCurveTo(0.12, -0.28, 0, -0.2, 0, -0.08);
    c.lineTo(-0.3, -0.02);
    c.bezierCurveTo(-0.16, 0.24, 0.18, 0.26, 0.21, -0.06);
    c.closePath();
  },
  // A balloon
  (c) => {
    c.moveTo(0.21, -0.08);
    c.arc(0, -0.08, 0.21, 0, TAU);
    c.moveTo(-0.07, 0.12);
    c.lineTo(0.07, 0.12);
    c.lineTo(0.05, 0.25);
    c.lineTo(-0.05, 0.25);
    c.closePath();
  },
];

interface Inks {
  paper: string;
  one: string;
  two: string;
}

/** Corners are punched out round, so that a hole appears between two tickets */
const ticketForm = (c: Ctx) => {
  const [w, h, r] = [0.5, HIGH / 2, 0.075];
  c.moveTo(-w + r, -h);
  c.lineTo(w - r, -h);
  c.arc(w, -h, r, Math.PI, Math.PI / 2, true);
  c.lineTo(w, h - r);
  c.arc(w, h, r, -Math.PI / 2, Math.PI, true);
  c.lineTo(-w + r, h);
  c.arc(-w, h, r, 0, -Math.PI / 2, true);
  c.lineTo(-w, -h + r);
  c.arc(-w, -h, r, Math.PI / 2, 0, true);
  c.closePath();
};

function ticket(pen: Pen, { paper, one, two }: Inks, picture: number, rising: boolean) {
  pen.form(paper, ticketForm);
  // The second ink comes as dots that grow towards one side
  const [left, top] = [-0.4, -HIGH / 2 + 0.065];
  const [wide, high] = [0.8, HIGH - 0.13];
  const step = Math.max(0.062, 4 / pen.pixel);
  pen.clip((c) => c.rect(left, top, wide, high), () => {
    pen.form(two, (c) => {
      for (let j = 0; j * step * 0.87 <= high; j++) for (let i = -1; i * step <= wide; i++) {
        const [x, y] = [left + (i + (j % 2 ? 0.5 : 0)) * step, top + j * step * 0.87];
        const share = rising ? (y - top) / high : 1 - (y - top) / high;
        const r = step * (0.12 + share * 0.46);
        c.moveTo(x + r, y);
        c.arc(x, y, r, 0, TAU);
      }
    }, 0);
    // The plates never fit quite
    pen.form(paper, (c) => PRINTS[picture](c), 0.05, paper);
    pen.at(0.016, 0.014, 1, (p) => p.form(one, (c) => PRINTS[picture](c), 0));
    if (pen.pixel > 70) pen.clip((c) => PRINTS[picture](c), () => pen.form(withAlpha(paper, 0.62), (c) => {
      for (let j = 0; j < 6; j++) for (let i = 0; i < 12; i++) {
        const r = step * (0.4 - j * 0.055);
        const [x, y] = [-0.32 + (i + (j % 2 ? 0.5 : 0)) * step, -0.26 + j * step * 0.87];
        c.moveTo(x + r, y);
        c.arc(x, y, r, 0, TAU);
      }
    }, 0));
  });
  pen.stroke(one, 0.018, (c) => c.rect(left, top, wide, high));
  if (pen.pixel > 50) for (const s of [-1, 1]) for (const y of [-0.15, -0.05, 0.05, 0.15]) pen.disc(one, s * 0.45, y, 0.014);
}

// ── Machines ─────────

/** Stands on y = 0, one unit high. The tickets come out on the right. */
function printer(pen: Pen, body: string, dark: string, glass: string, lamp: string, knob: string, temper: number) {
  const { look } = pen;
  for (const s of [-1, 1]) pen.box(dark, s * 0.25 - 0.06, -0.08, 0.12, 0.08, 0.01);
  pen.box(body, -0.36, -1, 0.72, 0.94, 0.07);
  pen.flat(lerpColor(body, look.pale, 0.25), -0.31, -0.96, 0.05, 0.84, 0.025);
  pen.ball(lamp, 0, -1.02, 0.07, 0.06);
  pen.box(glass, -0.24, -0.9, 0.48, 0.32, 0.05);
  // It enjoys itself
  for (const s of [-1, 1]) {
    pen.ball(look.pale, s * 0.1, -0.78, 0.062, 0.07, 0, 0.012);
    const turn = temper * TAU;
    pen.disc(look.ink, s * 0.1 + Math.cos(turn) * 0.022, -0.78 + Math.sin(turn) * 0.02, 0.028);
  }
  pen.form(look.pale, (c) => {
    c.moveTo(-0.13, -0.69);
    c.quadraticCurveTo(0, -0.665, 0.13, -0.69);
    c.quadraticCurveTo(0, -0.56, -0.13, -0.69);
  }, 0.012);
  pen.ball(knob, -0.2, -0.46, 0.06);
  for (const y of [-0.3, -0.24, -0.18]) pen.line(deep(look, body, 0.45), 0.018, [-0.26, y], [-0.12, y]);
  pen.box(look.ink, 0.28, -0.56, 0.1, 0.44, 0.02);
}

// scheme-mode: semantic — two foreground inks for each strip on pale paper, bg tints the wall
export const ticketPrinterRush: PatternGenerator = {
  name: 'ticket-printer-rush',
  displayName: 'Ticket Printer Rush',
  description:
    'The machine prints tickets and does not stop any more: the inspector is up to his neck in them, a pigeon has got one to the moon, two have made a dress of theirs, and somebody would only like to go to the next stop.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ticketSize = getParam(options, paramDefs, 'ticketSize');
    const pictures = Math.round(getParam(options, paramDefs, 'ticketPictures'));
    const crowd = getParam(options, paramDefs, 'travellers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.43, 78);
    const [slideX, slideY, firstColor, firstPicture, firstStory] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.012);

    const by = (level: number) => lerpColor(ink, pale, level);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const paper = single ? by(0.96) : lerpColor(near(look, 45, 0.92), white, 0.5);
    const gold = single ? by(0.76) : near(look, 46, 0.74);
    const wall = single ? by(night ? 0.14 : 0.82) : night ? toned(look, lerpColor(bg, cycle(look.brights, 1, firstColor), 0.35), 0.2) : toned(look, cycle(look.brights, 1, firstColor), 0.82);
    const wallDot = lerpColor(wall, single ? (night ? pale : ink) : cycle(look.brights, 1, firstColor), night ? 0.16 : 0.24);

    pen.flat(wall, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const down = 0.96;
    const offY = (slideY - 0.5) * down + 0.1;
    const long = 0.68 * ticketSize;
    const gap = 3.05;
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 0.95 < halfY; row++) {
      const y = row * down + offY;
      // Printed air, between two rows
      pen.form(wallDot, (c) => {
        const step = 0.13;
        for (let j = 0; j < 5; j++) for (let i = Math.floor(-halfX / step) - 1; i * step < halfX + step; i++) {
          const [x, dy] = [(i + (j % 2 ? 0.5 : 0)) * step, y - 0.74 + j * step * 0.87];
          const r = 0.018 + j * 0.0085;
          c.moveTo(x + r, dy);
          c.arc(x, dy, r, 0, TAU);
        }
      }, 0);
    }
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 0.95 < halfY; row++) {
      const y = row * down + offY;
      if (y + 0.5 < -halfY) continue;
      const mine = rolls(placeAt(row, 0, 99), 4);
      const shift = (slideX - 0.5) * gap + wrap(row, 3) * gap * 0.37;
      const wave = (x: number) => y + 0.075 * Math.sin(x * 2.05 + mine[0] * TAU) + 0.03 * Math.sin(x * 4.7 + mine[1] * TAU);
      const from = Math.floor((-halfX - shift) / gap) - 1;
      const to = Math.ceil((halfX - shift) / gap) + 1;
      const inksOf = (col: number): Inks => {
        const one = single ? by([0.24, 0.4][wrap(col + row, 2)]) : toned(look, cycle(look.brights, col * 2 + row, firstColor), 0.42);
        return { paper, one, two: single ? by([0.62, 0.74][wrap(col + row, 2)]) : lerpColor(distinct(one, [toned(look, cycle(look.brights, col * 2 + row + 1, firstColor), 0.68), toned(look, cycle(look.brights, col * 2 + row + 2, firstColor), 0.68), gold], 100), paper, 0.12) };
      };
      const behind: (() => void)[] = [];
      const before: (() => void)[] = [];
      for (let col = from; col <= to; col++) {
        const mx = shift + col * gap;
        const inks = inksOf(col);
        const spots = 4;
        for (let i = 0; i < spots; i++) {
          const own = rolls(placeAt(row, col, i), 12);
          const x = mx + 0.66 + (i + (own[0] - 0.5) * 0.2) * ((gap - 1.45) / (spots - 1));
          if (Math.abs(x) > halfX + 0.5) continue;
          const kind = wrap(i + (col + row * 2) * 3 + Math.floor(firstStory * 7), 7);
          // Two need more room than there is next to a machine
          const story = kind === 4 && (i === 0 || i === spots - 1) ? 3 : kind;
          const floor = wave(x);
          const flip = own[1] < 0.5;
          const wear = wearOf(look, placeAt(row, col, i + 10), wall, paints);
          const mini = (n: number, size: number, turn: number): Extras['held'] => [null, (q) => q.at(0.02, -0.09, size, (t) => ticket(t, inks, n % PRINTS.length, true), turn, false, 0.03)];
          if (story === 0) {
            // He has punched the first three thousand
            behind.push(() => actor(pen, { ...wear, hat: 'cap', hatColor: distinct(wall, [single ? by(0.2) : near(look, 225, 0.32), white], 80), style: 6, top: single ? by(0.2) : near(look, 225, 0.32), cloth: 0 }, { ...STANCES.stand, hands: [[-0.25, -0.98], [0.24, -0.6]], mood: 'open' }, x, floor + 0.46, 0.86, false, { legless: true, held: [(q) => {
              q.limb(gold, [[-0.03, 0.02], [-0.02, -0.1], [0.05, -0.16]], [0.016, 0.018, 0.02], 0.018);
              q.limb(gold, [[0.03, 0.02], [0.0, -0.1], [-0.05, -0.15]], [0.016, 0.018, 0.02], 0.018);
            }, null] }));
          } else if (story === 2) {
            // To the moon, please
            before.push(() => pen.at(x, floor - 0.2, 0.42, (p) => {
              const base = single ? by(0.6) : near(look, 215, 0.62);
              bird(p, { base, wing: deep(look, base, 0.35), beak: gold });
              p.at(0.98, -0.82, 0.6, (t) => ticket(t, inks, 2, false), -0.2, false, 0.035);
            }, 0, flip, 0.035));
          } else if (story === 4) {
            // Hers and his, cut from the same roll
            before.push(() => {
              for (const [k, dx] of [-0.17, 0.17].entries()) {
                const model = { ...wearOf(look, placeAt(row, col, i + 20 + k), wall, paints), legs: 'bare' as const, top: paper, cloth: 0, sleeve: 0, hat: 'none' as const, child: false };
                actor(pen, model, k ? { ...STANCES.dance, feet: [[-0.06, 0], [0.09, 0]] as [Dot, Dot] } : { ...STANCES.wave, feet: [[-0.09, 0], [0.06, 0]] as [Dot, Dot] }, x + dx, floor + 0.26, 0.7, false, { chest: (q) => {
                  q.form(paper, (c) => {
                    c.moveTo(-0.075, 0.06);
                    c.lineTo(0.075, 0.06);
                    c.lineTo(0.08, 0.3);
                    c.lineTo(0.2, 0.53);
                    c.lineTo(-0.2, 0.53);
                    c.lineTo(-0.08, 0.3);
                    c.closePath();
                  });
                  for (const [tx, ty, turn, n] of [[-0.01, 0.17, 0, 1], [-0.11, 0.42, 0.24, 4], [0.11, 0.42, -0.24, 0]]) q.at(tx, ty, 0.19, (t) => ticket(t, inks, n, true), turn, false, 0.05);
                } });
              }
            });
          } else if (own[2] < crowd) {
            const child = own[3] < 0.2;
            wear.hat = pick(['none', 'top', 'straw', 'none', 'scarf', 'cap', 'bow'] as const, own[4]);
            const deepIn = own[5] * 0.16;
            const pose = pick<Pose>([
              { ...STANCES.stand, hands: [[-0.2, -0.56], [0.23, -0.92]], mood: 'laugh' },
              { ...STANCES.shrug },
              { ...STANCES.stand, hands: [[-0.1, -0.6], [0.16, -0.68]], mood: 'smile', face: 1 },
              { ...STANCES.cheer, mood: 'open' },
            ], own[6]);
            behind.push(() => actor(pen, child ? young(look, wear) : wear, pose, x, floor + 0.3 + deepIn, child ? 0.76 : 0.84, flip, { legless: true, held: mini(Math.floor(own[7] * 10), 0.3, own[8] * 0.6 - 0.3) }));
          }
        }
      }
      for (const draw of behind) draw();
      for (let col = from; col <= to; col++) {
        const mx = shift + col * gap;
        const inks = inksOf(col);
        // From this machine to the next one
        const count = Math.round((gap - 0.3) / long);
        const step = (gap - 0.3) / count;
        for (let i = count - 1; i >= 0; i--) {
          const x = mx + 0.24 + (i + 0.5) * step;
          if (Math.abs(x) > halfX + 0.5) continue;
          const [a, b] = [wave(x - step / 2), wave(x + step / 2)];
          pen.at(x, (a + b) / 2, Math.hypot(step, b - a) * 1.01, (p) => ticket(p, inks, wrap(i + col * 3 + row * 4 + Math.floor(firstPicture * 10), pictures), wrap(i, 2) === 0), Math.atan2(b - a, step), false, 0.018);
        }
      }
      for (let col = from; col <= to; col++) {
        const mx = shift + col * gap;
        if (Math.abs(mx) > halfX + 0.9) continue;
        const own = rolls(placeAt(row, col, 50), 6);
        const body = distinct(wall, [cycle(paints, col * 2 + row + 3, firstColor), ...paints, white], 85);
        pen.at(mx, y + 0.36, 0.9, (p) => {
          p.disc(withAlpha(ink, 0.25), 0, 0, 0.44, 0.04);
          printer(p, body, deep(look, body, 0.5), distinct(body, [single ? by(0.3) : near(look, 205, 0.4), gold], 60), distinct(wall, [single ? by(0.95) : near(look, 5, 0.52), gold], 60), distinct(body, [gold, white], 60), own[0]);
        }, 0, false, 0.02);
        // Only to the next stop
        const wear = { ...wearOf(look, placeAt(row, col, 51), wall, paints), hat: 'bobble' as const };
        actor(pen, wear, { ...STANCES.reach, hands: [[0.08, -0.5], [0.24, -0.7]], mood: 'puff' }, mx - 0.42, y + 0.38, 0.68, false);
        pen.at(mx - 0.56, y + 0.4, 0.2, (p) => {
          p.box(distinct(wear.low, [cycle(paints, col, firstColor), gold], 80), -0.5, -0.7, 0.9, 0.7, 0.08);
          p.stroke(ink, 0.07, (c) => c.arc(-0.05, -0.7, 0.16, Math.PI, 0));
        }, 0, false, 0.06);
      }
      for (const draw of before) draw();
    }
    ctx.restore();
  },
};
