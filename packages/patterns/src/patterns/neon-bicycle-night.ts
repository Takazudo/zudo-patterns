import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bikeSize', label: 'Bike Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'trails', label: 'Trails', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'riders', label: 'Riders', min: 0, max: 1, step: 0.05, defaultValue: 0.95 },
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
  /** Another head instead of a human one, with a radius of one */
  mask?: (pen: Pen) => void;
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
    if (extra.mask) extra.mask(head);
    else drawHead(head, wear, face, mood);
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

// ── Animals ─────────

type Beast = 'cat' | 'mouse' | 'bear' | 'rabbit' | 'dog' | 'frog' | 'pig' | 'fox' | 'goat';

/** The head of an animal from the front, with a radius of one */
function beastHead(pen: Pen, kind: Beast, fur: string, mood: Mood = 'smile') {
  const { look } = pen;
  const dark = distinct(fur, [look.ink, look.pale], 90);
  const soft = lerpColor(fur, look.pale, 0.55);
  const pink = lerpColor(near(look, 355, 0.62), look.pale, 0.2);
  const eyes = (gap: number, y: number, r = 0.13) => {
    for (const side of [-1, 1]) {
      if (mood === 'shut' || mood === 'laugh') pen.arc(dark, 0.11, side * gap, y + 0.08, 0.17, Math.PI + 0.2, TAU - 0.2);
      else if (mood === 'sleep') pen.arc(dark, 0.11, side * gap, y - 0.06, 0.17, 0.2, Math.PI - 0.2);
      else pen.disc(dark, side * gap, y, r, r * 1.3);
    }
  };
  const mouth = (y: number, w = 0.24) => {
    if (mood === 'open') pen.disc(dark, 0, y + 0.14, 0.14, 0.18);
    else if (mood === 'laugh') pen.form(dark, (c) => {
      c.moveTo(-w, y);
      c.quadraticCurveTo(0, y + 0.08, w, y);
      c.quadraticCurveTo(0, y + 0.56, -w, y);
    }, 0);
    else if (mood === 'puff') pen.line(dark, 0.09, [-0.1, y + 0.1], [0.1, y + 0.1]);
    else for (const side of [-1, 1]) pen.arc(dark, 0.08, side * w * 0.5, y, w * 0.5, 0.1, Math.PI - 0.1);
  };
  if (kind === 'frog') {
    for (const side of [-1, 1]) pen.ball(fur, side * 0.52, -0.62, 0.42);
    pen.ball(fur, 0, 0.06, 1.16, 0.86);
    pen.disc(fur, 0, -0.3, 0.8, 0.4);
    pen.disc(soft, 0, 0.5, 0.78, 0.36);
    for (const side of [-1, 1]) {
      if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(dark, 0.11, side * 0.52, -0.62, 0.2, mood === 'sleep' ? 0.2 : Math.PI + 0.2, mood === 'sleep' ? Math.PI - 0.2 : TAU - 0.2);
      else {
        pen.disc(lerpColor(near(look, 48, 0.76), look.pale, 0.3), side * 0.52, -0.64, 0.27);
        pen.disc(look.ink, side * 0.5, -0.62, 0.12, 0.2);
      }
      pen.disc(lerpColor(fur, pink, 0.6), side * 0.82, 0.16, 0.16, 0.12);
    }
    if (mood === 'open' || mood === 'laugh') mouth(0.2, 0.46);
    else pen.arc(dark, 0.09, 0, -0.32, 0.72, 0.3, Math.PI - 0.3);
    return;
  }
  if (kind === 'rabbit') for (const side of [-1, 1]) {
    pen.at(side * 0.4, -0.7, 1, (ear) => {
      ear.ball(fur, 0, -0.72, 0.27, 0.84);
      ear.disc(pink, 0, -0.66, 0.12, 0.6);
    }, side * 0.16);
  } else if (kind === 'mouse') for (const side of [-1, 1]) {
    pen.ball(fur, side * 0.86, -0.72, 0.62);
    pen.disc(pink, side * 0.86, -0.7, 0.4);
  } else if (kind === 'bear') for (const side of [-1, 1]) {
    pen.ball(fur, side * 0.72, -0.72, 0.38);
    pen.disc(soft, side * 0.72, -0.7, 0.2);
  } else if (kind === 'cat' || kind === 'fox' || kind === 'pig') for (const side of [-1, 1]) {
    const high = kind === 'pig' ? -1.12 : -1.42;
    pen.poly(fur, [[side * 0.98, -0.2], [side * 0.92, high], [side * 0.2, -0.8]]);
    pen.facet(kind === 'fox' ? dark : pink, [side * 0.86, -0.56], [side * 0.84, high * 0.84], [side * 0.46, -0.76]);
  } else if (kind === 'goat') for (const side of [-1, 1]) {
    pen.limb(near(look, 38, 0.5), [[side * 0.32, -0.8], [side * 0.5, -1.3], [side * 0.86, -1.5]], [0.17, 0.13, 0.04]);
    pen.limb(fur, [[side * 0.8, -0.4], [side * 1.4, -0.2]], [0.2, 0.08]);
  }
  if (kind === 'fox') {
    pen.blob(fur, [[0, -0.92], [0.82, -0.66], [1.08, 0], [0.56, 0.56], [0, 1.04], [-0.56, 0.56], [-1.08, 0], [-0.82, -0.66]]);
    for (const side of [-1, 1]) pen.blob(look.pale, [[side * 0.1, 0.3], [side * 0.6, 0.02], [side * 0.98, 0.1], [side * 0.54, 0.56], [side * 0.04, 0.98]], 0);
  } else if (kind === 'goat') pen.blob(fur, [[0, -0.95], [0.66, -0.7], [0.72, 0], [0.5, 0.66], [0, 0.96], [-0.5, 0.66], [-0.72, 0], [-0.66, -0.7]]);
  else pen.ball(fur, 0, 0, 1, 0.92);
  if (kind === 'dog') for (const side of [-1, 1]) pen.blob(deep(look, fur, 0.4), [[side * 0.6, -0.86], [side * 1.05, -0.6], [side * 1.3, 0.2], [side * 1.04, 0.6], [side * 0.82, 0.1]]);
  if (kind === 'bear' || kind === 'dog') pen.disc(soft, 0, 0.36, 0.46, 0.38);
  if (kind === 'goat') pen.disc(soft, 0, 0.56, 0.38, 0.32);
  if (kind === 'cat') for (const x of [-0.26, 0, 0.26]) pen.line(deep(look, fur, 0.45), 0.09, [x, -0.84], [x * 0.8, -0.54]);
  eyes(kind === 'pig' || kind === 'goat' ? 0.44 : 0.4, kind === 'goat' ? -0.24 : -0.1);
  if (kind === 'pig') {
    pen.ball(lerpColor(fur, pink, 0.5), 0, 0.26, 0.36, 0.26, 0, 0.06);
    for (const side of [-1, 1]) pen.disc(dark, side * 0.13, 0.26, 0.06, 0.1);
    mouth(0.6, 0.2);
    return;
  }
  const nose = kind === 'fox' ? 0.8 : kind === 'goat' ? 0.44 : 0.2;
  pen.form(kind === 'cat' || kind === 'mouse' || kind === 'rabbit' ? deep(look, pink, 0.2) : dark, (c) => c.ellipse(0, nose, 0.16, 0.11, 0, 0, TAU), 0);
  if (kind !== 'fox') mouth(nose + 0.16);
  if (kind === 'rabbit') pen.flat(look.pale, -0.11, nose + 0.26, 0.22, 0.2, 0.04);
  if ((kind === 'cat' || kind === 'mouse') && pen.pixel > 10) for (const side of [-1, 1]) for (const dy of [0.24, 0.44]) pen.line(dark, 0.045, [side * 0.6, dy], [side * 1.3, dy + (dy - 0.34) * 0.8]);
  if (kind === 'goat') pen.blob(soft, [[-0.2, 0.86], [0.2, 0.86], [0.06, 1.4]], 0.04);
}

/** Clothes for an animal that stands and works like a person */
const furred = (wear: Wear, fur: string): Wear => ({ ...wear, skin: fur, hat: 'none', shoe: fur });

/** A person, or an animal that works like one */
interface Folk {
  wear: Wear;
  beast: Beast | null;
}

const FURS: readonly (readonly [Beast, number, number])[] = [['bear', 26, 0.44], ['pig', 350, 0.74], ['cat', 34, 0.7], ['mouse', 230, 0.66], ['rabbit', 40, 0.88], ['fox', 20, 0.58], ['frog', 120, 0.58], ['dog', 30, 0.76], ['goat', 44, 0.86]];

function folkOf(look: Look, rand: Rand, behind: string, colors: readonly string[], animals: number): Folk {
  const wear = wearOf(look, rand, behind, colors);
  const [a, b, c] = rolls(rand, 3);
  const [beast, hue, level] = FURS[Math.floor(b * FURS.length)];
  if (a < animals) return { wear: furred(wear, near(look, hue, level)), beast };
  return { wear: { ...wear, child: c > 0.8, hat: pick(['none', 'straw', 'none', 'scarf', 'none', 'cap', 'none', 'straw', 'bow'] as const, b) }, beast: null };
}

const STANDS = { hip: [-0.01, -0.47], neck: [-0.01, -0.79], feet: [[-0.085, -0.035], [0.075, -0.035]] } as const;

/** Stands on y = 0, one unit tall; elbows point away from the face when a hand goes up */
function drawFolk(pen: Pen, { wear, beast }: Folk, pose: Partial<Pose> & Pick<Pose, 'hands'>, extra: Extras = {}) {
  const { hands, face = 0, mood = 'smile' } = pose;
  const high = pose.neck ? pose.neck[1] : STANDS.neck[1];
  drawPerson(pen, wear, { ...STANDS, arms: face ? undefined : [hands[0][1] < high ? -1 : 1, hands[1][1] < high ? 1 : -1], ...pose, face, mood }, {
    ...extra,
    mask: beast ? (h) => h.at(0, -0.1, 1.2, (b) => beastHead(b, beast, wear.skin, mood), 0, false, 0.11) : undefined,
  });
}

interface Tones {
  sky: string;
  road: string;
  far: string;
  near: string;
  glass: string;
  white: string;
  line: string;
  neons: readonly string[];
}

// ── Light: a wide dark step, a middle step and a bright core ─────────

const glow = (pen: Pen, color: string, width: number, behind: string, trace: (ctx: Ctx) => void) => {
  pen.stroke(lerpColor(behind, color, 0.28), width * 3.1, trace);
  pen.stroke(color, width * 1.5, trace);
  pen.stroke(lerpColor(color, pen.look.pale, 0.72), width * 0.55, trace);
};
const bent = (points: readonly Dot[], closed = false) => (c: Ctx) => traceSmooth(c, points, closed);
const straight = (...points: readonly Dot[]) => (c: Ctx) => points.forEach((point, i) => (i ? c.lineTo(...point) : c.moveTo(...point)));

const wheel = (pen: Pen, color: string, behind: string, x: number, r: number, spokes: number, turn: number) => {
  pen.disc(lerpColor(behind, color, 0.14), x, -r, r);
  pen.stroke(lerpColor(behind, color, 0.55), 0.016, (c) => {
    for (let i = 0; i < spokes; i++) {
      const a = turn + (i * TAU) / spokes;
      c.moveTo(x, -r);
      c.lineTo(...polar(r * 0.9, a, x, -r));
    }
  });
  glow(pen, color, 0.034, behind, (c) => c.arc(x, -r, r, 0, TAU));
  pen.disc(lerpColor(color, pen.look.pale, 0.7), x, -r, 0.045);
};

// ── Bicycles. They stand on y = 0 and drive to the right, their middle is x = 0. ─────────

type Build = 'town' | 'tandem' | 'cargo' | 'high' | 'low' | 'uni' | 'trike' | 'small' | 'racer';
const BUILDS: readonly Build[] = ['town', 'tandem', 'cargo', 'high', 'uni', 'racer', 'trike', 'low', 'small'];

/** Where somebody sits: hip, hands and feet */
interface Seat {
  hip: Dot;
  hand: Dot;
  foot: Dot;
  size: number;
  lean: number;
}

const SEATS: Record<Build, readonly Seat[]> = {
  town: [{ hip: [-0.22, -0.82], hand: [0.3, -0.88], foot: [0.0, -0.2], size: 1, lean: 0.06 }],
  tandem: [{ hip: [-0.58, -0.82], hand: [-0.14, -0.84], foot: [-0.38, -0.2], size: 0.96, lean: 0.06 }, { hip: [0.16, -0.82], hand: [0.66, -0.88], foot: [0.38, -0.2], size: 0.96, lean: 0.06 }],
  cargo: [{ hip: [-0.56, -0.82], hand: [-0.08, -0.88], foot: [-0.34, -0.2], size: 1, lean: 0.05 }],
  high: [{ hip: [0.02, -1.36], hand: [0.36, -1.32], foot: [0.2, -0.5], size: 0.94, lean: 0.02 }],
  low: [{ hip: [-0.3, -0.36], hand: [0.14, -0.58], foot: [0.5, -0.34], size: 0.96, lean: -0.2 }],
  uni: [{ hip: [0, -0.98], hand: [0.36, -1.28], foot: [0.06, -0.3], size: 1, lean: 0.02 }],
  trike: [{ hip: [-0.24, -0.72], hand: [0.24, -0.86], foot: [0.12, -0.2], size: 0.96, lean: 0.03 }],
  small: [{ hip: [-0.12, -0.56], hand: [0.18, -0.68], foot: [0.04, -0.14], size: 0.68, lean: 0.05 }],
  racer: [{ hip: [-0.24, -0.86], hand: [0.36, -0.68], foot: [0.02, -0.2], size: 1, lean: 0.24 }],
};

function drawBike(pen: Pen, build: Build, a: string, b: string, behind: string, turn: number) {
  const { look } = pen;
  const frame = (...points: readonly Dot[]) => glow(pen, a, 0.028, behind, straight(...points));
  const saddle = ([x, y]: Dot) => pen.box(look.pale, x - 0.11, y + 0.01, 0.22, 0.06, 0.03, 0);
  const lamp = (x: number, y: number) => {
    pen.facet(lerpColor(behind, near(look, 52, 0.86), 0.4), [x, y - 0.03], [x + 0.62, y - 0.08], [x + 0.62, y + 0.3], [x, y + 0.03]);
    pen.disc(near(look, 52, 0.9), x, y, 0.055);
  };
  const pedals = (x: number) => {
    pen.arc(b, 0.03, x, -0.3, 0.085, 0, TAU);
    pen.line(look.pale, 0.03, [x - 0.02, -0.4], [x + 0.02, -0.2]);
  };
  if (build === 'uni') {
    wheel(pen, b, behind, 0, 0.36, 8, turn);
    frame([0, -0.36], [0, -0.92]);
    saddle([0, -0.94]);
    return;
  }
  if (build === 'high') {
    lamp(0.3, -1.1);
    wheel(pen, b, behind, 0.12, 0.6, 12, turn);
    wheel(pen, b, behind, -0.72, 0.17, 5, turn);
    glow(pen, a, 0.028, behind, bent([[-0.72, -0.17], [-0.6, -0.72], [-0.28, -1.16], [0.1, -1.3]]));
    frame([0.12, -0.6], [0.16, -1.3], [0.34, -1.3]);
    saddle([-0.02, -1.33]);
    return;
  }
  if (build === 'low') {
    lamp(0.72, -0.4);
    wheel(pen, b, behind, -0.62, 0.3, 8, turn);
    wheel(pen, b, behind, 0.62, 0.22, 7, turn);
    glow(pen, a, 0.028, behind, bent([[-0.62, -0.3], [-0.2, -0.26], [0.3, -0.24], [0.62, -0.22]]));
    glow(pen, a, 0.026, behind, bent([[-0.36, -0.28], [-0.5, -0.5], [-0.56, -0.76]]));
    frame([0.1, -0.26], [0.14, -0.56]);
    return;
  }
  const small = build === 'small' ? 0.72 : 1;
  const back: Dot = [build === 'tandem' ? -0.94 : build === 'cargo' ? -0.92 : -0.5 * small, -0.31 * small];
  const front: Dot = [build === 'tandem' ? 0.94 : build === 'cargo' ? 0.98 : 0.56 * small, build === 'cargo' ? -0.2 : -0.31 * small];
  const [seat] = SEATS[build];
  const grip = SEATS[build][SEATS[build].length - 1].hand;
  const lampAt: Dot = build === 'cargo' ? [1.06, -0.5] : [grip[0] + 0.1, grip[1] + 0.13];
  lamp(...lampAt);
  wheel(pen, b, behind, back[0], -back[1], 9, turn);
  wheel(pen, b, behind, front[0], -front[1], 9, turn + 0.3);
  if (build === 'trike') wheel(pen, b, behind, back[0] - 0.12, 0.24, 7, turn);
  const crank: Dot = [seat.foot[0] + 0.02, -0.3 * small];
  if (build === 'cargo') {
    frame(back, [-0.34, -0.3], [-0.5, -0.8], back);
    frame([-0.34, -0.3], [-0.12, -0.62], [-0.14, -0.88], [-0.04, -0.88]);
    frame([-0.2, -0.24], [0.7, -0.22], front);
    const box: readonly Dot[] = [[-0.02, -0.66], [0.84, -0.66], [0.74, -0.22], [0.06, -0.22]];
    pen.facet(lerpColor(behind, a, 0.34), ...box);
    glow(pen, a, 0.028, behind, (c) => {
      straight(...box)(c);
      c.closePath();
    });
  } else if (build === 'tandem') {
    frame(back, [-0.36, -0.3], [0.4, -0.3], [0.62, -0.72], [0.0, -0.72], [0.4, -0.3]);
    frame(back, [-0.54, -0.76], [-0.36, -0.3], [0.0, -0.72], [-0.52, -0.72]);
    frame([0.18, -0.78], [0.22, -0.72]);
    frame(front, [0.62, -0.88], [0.72, -0.9]);
    frame([-0.1, -0.72], [-0.1, -0.86]);
    pedals(0.4);
    saddle([0.16, -0.82]);
  } else if (build === 'racer') {
    frame(back, crank, [-0.2, -0.8], back);
    frame(crank, [0.36, -0.7], [-0.18, -0.74]);
    frame(front, [0.36, -0.74]);
    glow(pen, a, 0.026, behind, bent([[0.34, -0.76], [0.5, -0.76], [0.48, -0.6], [0.36, -0.62]]));
  } else {
    // A low step-through frame
    frame(back, crank, [seat.hip[0] + 0.02, seat.hip[1] + 0.06], back);
    glow(pen, a, 0.028, behind, bent([crank, [crank[0] + 0.16, crank[1] - 0.06], [front[0] - 0.22, front[1] - 0.3], [grip[0] + 0.02, grip[1] + 0.12]]));
    frame(front, [grip[0] + 0.02, grip[1] + 0.02], [grip[0] - 0.08, grip[1]]);
    if (build === 'trike') {
      pen.facet(lerpColor(behind, b, 0.34), [-0.86, -0.78], [-0.4, -0.78], [-0.46, -0.5], [-0.8, -0.5]);
      glow(pen, b, 0.024, behind, (c) => c.rect(-0.84, -0.78, 0.42, 0.28));
    }
  }
  pedals(crank[0]);
  saddle(seat.hip);
}

function drawRider(pen: Pen, folk: Folk, seat: Seat, mood: Mood, extra: Extras = {}, wave = false) {
  const { hip, hand, foot, size, lean } = seat;
  const s = size * 1.12;
  const at = ([x, y]: Dot): Dot => [(x - hip[0]) / s, (y - hip[1]) / s];
  const [hx, hy] = at(hand);
  const [fx, fy] = at(foot);
  pen.at(hip[0], hip[1], s, (p) => drawFolk(p, folk, {
    hip: [0, 0], neck: [0.05 + lean, -0.32 + lean * 0.34],
    hands: [wave ? [-0.2, -0.56] : [hx - 0.03, hy - 0.01], [hx, hy]],
    feet: [[fx - 0.04, fy - 0.12], [fx + 0.06, fy]],
    arms: [wave ? -1 : 1, 1], legs: [-1, -1], face: 1, mood,
  }, extra));
}

function drawHedgehog(pen: Pen, tones: Tones) {
  const { look } = pen;
  const [spine, snout] = [near(look, 26, 0.34), near(look, 34, 0.76)];
  pen.form(spine, (c) => {
    for (let i = 0; i <= 18; i++) {
      const a = Math.PI + (i / 18) * Math.PI * 1.02;
      c.lineTo(...polar(i % 2 ? 0.42 : 0.33, a, 0, -0.1));
    }
    c.closePath();
  });
  pen.blob(snout, [[0.14, -0.34], [0.34, -0.3], [0.58, -0.12], [0.36, -0.04], [0.12, -0.06]]);
  pen.disc(look.ink, 0.58, -0.13, 0.045);
  pen.disc(look.ink, 0.34, -0.21, 0.03);
  for (const x of [-0.18, 0.2]) pen.box(snout, x, -0.08, 0.12, 0.08, 0.03);
  // The lamp on a hoop
  pen.line(tones.white, 0.03, [0.1, -0.42], [0.14, -0.68], [0.38, -0.66]);
  pen.disc(lerpColor(tones.road, tones.neons[0], 0.4), 0.4, -0.52, 0.22);
  pen.disc(near(look, 52, 0.88), 0.4, -0.52, 0.1);
}

// ── What a rider can write into the dark. It ends in a line at the lower right. ─────────

type Sign = readonly (readonly Dot[])[];
const SIGNS: readonly Sign[] = [
  // A dog in one line
  [[[1.3, 0.1], [0.9, 0.02], [0.74, 0.0], [0.72, -0.5], [0.74, -0.62], [0.9, -0.9], [0.8, -0.98], [0.66, -0.74], [0.2, -0.66], [-0.28, -0.68], [-0.44, -1.06], [-0.66, -1.14], [-0.7, -0.98], [-0.98, -0.86], [-0.94, -0.7], [-0.6, -0.66], [-0.5, -0.5], [-0.52, 0], [-0.36, 0], [-0.3, -0.36], [0.3, -0.34], [0.5, -0.3], [0.54, 0.02]], [[-0.52, -1.02], [-0.42, -0.78], [-0.36, -0.92]]],
  // A heart
  [[[1.3, 0.1], [0.7, 0.06], [0.0, 0.0], [-0.62, -0.48], [-0.66, -0.94], [-0.3, -1.1], [0.0, -0.76], [0.3, -1.1], [0.66, -0.94], [0.62, -0.48], [0.06, 0.04]]],
  // A cat with its tail up
  [[[1.3, 0.1], [0.86, 0.06], [0.6, 0.0], [0.62, -0.5], [0.86, -0.86], [0.76, -1.14], [0.62, -1.06]], [[0.6, -0.56], [0.1, -0.62], [-0.2, -0.6]], [[-0.2, -0.6], [-0.18, -1.12], [-0.4, -0.94], [-0.6, -0.94], [-0.8, -1.12], [-0.8, -0.72], [-0.52, -0.54], [-0.24, -0.62]], [[-0.44, -0.5], [-0.42, 0], [-0.24, 0], [-0.18, -0.28], [0.34, -0.28], [0.42, 0.02], [0.6, 0.02]]],
  // A fish
  [[[1.3, 0.1], [1.0, -0.16], [0.72, -0.24], [0.2, -0.04], [-0.4, -0.12], [-0.86, -0.5], [-0.4, -0.9], [0.2, -0.94], [0.7, -0.3], [0.9, -0.2]], [[0.62, -0.5], [0.96, -0.86], [0.94, -0.5], [1.0, -0.2]]],
  // A whale with water
  [[[1.3, 0.1], [1.0, -0.3], [1.06, -0.72], [0.86, -0.92]], [[1.04, -0.66], [1.28, -0.88]], [[1.0, -0.3], [0.5, -0.06], [-0.3, 0.02], [-0.86, -0.16], [-0.84, -0.56], [-0.4, -0.72], [0.2, -0.6], [0.7, -0.36], [1.0, -0.3]], [[-0.36, -0.8], [-0.36, -1.0], [-0.56, -1.12]], [[-0.36, -1.0], [-0.14, -1.12]]],
  // A snail. Even it is on the way.
  [[[1.3, 0.1], [0.9, 0.04], [0.2, 0.04], [-0.5, 0.02], [-0.9, -0.14], [-0.88, -0.62], [-0.72, -0.7], [-0.62, -0.5], [-0.5, -0.24], [-0.34, 0.0]], [[-0.4, -0.14], [-0.38, -0.7], [0.1, -1.06], [0.66, -0.76], [0.66, -0.26], [0.2, -0.08], [-0.12, -0.4], [0.1, -0.74], [0.4, -0.6], [0.3, -0.38], [0.14, -0.46]], [[-0.86, -0.68], [-0.98, -0.96]], [[-0.76, -0.7], [-0.74, -0.98]]],
];

const WIDE = 3.9;
const DOWN = 2.5;

// scheme-mode: semantic — bg becomes the night (or a pale evening), foregrounds the neon
export const neonBicycleNight: PatternGenerator = {
  name: 'neon-bicycle-night',
  displayName: 'Neon Bicycle Night',
  description:
    'At midnight all bicycles glow: one rider writes a dog into the dark, a tandem is a whole sentence of light, the unicycle is late for work, a child in the box holds a comet, and the hedgehog with a lamp has right of way.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bikeSize = getParam(options, paramDefs, 'bikeSize');
    const trails = getParam(options, paramDefs, 'trails');
    const riders = getParam(options, paramDefs, 'riders');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.272, 74);
    const [slideX, slideY, first, side] = rolls(forkRand(rand), 4);
    const placeAt = forkPlaces(rand);
    const folkAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    // It is night on every palette. A light one only makes the night a little brighter and warmer.
    const dark = lerpColor(ink, near(look, 245, 0.34), night ? 0.3 : 0.44);
    const neon = (single ? [0.6, 0.72, 0.84].map((level) => toned(look, brights[0], level)) : brights.map((color, i) => toned(look, color, 0.66 + (i % 2) * 0.08)));
    const neons = neon.length < 3 ? [...neon, ...neon, ...neon] : neon;
    const sky = lerpColor(dark, bg, night ? 0.2 : 0.05);
    const tones: Tones = {
      sky,
      road: lerpColor(sky, ink, 0.42),
      far: lerpColor(sky, pale, 0.07),
      near: lerpColor(sky, ink, 0.24),
      glass: lerpColor(sky, near(look, 48, 0.8), 0.34),
      white: pale,
      line: ink,
      neons,
    };
    const base = new Pen(ctx, look, unit, 0.014);
    base.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const offX = (slideX - 0.5) * WIDE;
    const offY = (slideY - 0.5) * DOWN * 0.8 + 0.9;
    const [r0, r1] = [Math.floor((-halfY - offY - 0.4) / DOWN), Math.ceil((halfY - offY + 2.2) / DOWN)];
    for (let row = r0; row <= r1; row++) {
      const y = offY + row * DOWN;
      const flip = wrap(row, 2) === (side < 0.5 ? 0 : 1);
      base.at(0, y, 1, (pen) => {
        const slide = (flip ? -offX : offX) + wrap(row, 3) * WIDE * 0.36;
        const [from, to] = [Math.floor((-halfX - slide) / WIDE) - 1, Math.ceil((halfX - slide) / WIDE) + 1];
        const plots = Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => {
          const col = from + i;
          const [a, b, c, d] = rolls(placeAt(row, col), 4);
          return { col, x: slide + col * WIDE, a, b, c, d };
        });
        // The town sleeps, only a few windows do not
        for (const { x, a, b, c } of plots) {
          for (const [dx, w, h, k] of [[0, 0.7, 1.1 + a * 0.4, 0], [0.7, 0.5, 1.6 - b * 0.3, 1], [1.2, 0.8, 0.9 + c * 0.4, 0], [2.0, 0.5, 1.5 + a * 0.2, 1], [2.5, 0.7, 1.0 + b * 0.4, 0], [3.2, 0.7, 1.4 - c * 0.3, 1]]) {
            const color = k ? tones.far : tones.near;
            if (k) pen.facet(color, [x + dx - 0.03, -h], [x + dx + w + 0.03, -h], [x + dx + w / 2, -h - 0.28]);
            pen.flat(color, x + dx, -h, w + 0.01, h + 0.1);
            for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) if (wrap(Math.floor(a * 30) + i * 3 + j * 5 + Math.floor(dx * 7), 4) === 0) pen.flat(tones.glass, x + dx + w * (0.22 + i * 0.34), -h + 0.16 + j * 0.3, w * 0.2, 0.17, 0.02);
          }
        }
        pen.flat(tones.road, -halfX - 4.2, -0.02, halfX * 2 + 8.4, 0.34);
        for (const { x } of plots) for (const dx of [0.2, 1.17, 2.15, 3.12]) pen.flat(lerpColor(tones.road, pale, 0.3), x + dx, 0.17, 0.5, 0.045, 0.02);

        // Light trails first, all bicycles stand in front of them
        const spots = plots.map((plot) => {
          const pickBuild = (k: number): Build => BUILDS[wrap(plot.col * 2 + row * 3 + k + Math.floor(first * 9), 9)];
          return { ...plot, main: pickBuild(0), second: pickBuild(5) };
        });
        for (const { col, x, a, b } of spots) {
          const [colorA, colorB] = [neons[wrap(col + row, neons.length)], neons[wrap(col + row + 1, neons.length)]];
          if (a < trails) {
            const sign = SIGNS[wrap(col + row * 2 + Math.floor(first * 6), SIGNS.length)];
            pen.at(x + 0.92, -1.06, 0.92, (p) => {
              // All in one go, the last piece leads down to the bicycle
              const lines = [...sign, [[1.3, 0.1], [1.56, 0.3], [1.74, 0.62], [2.0, 0.7]] as const];
              glow(p, colorB, 0.036, sky, (g) => {
                for (const line of lines) bent(line)(g);
              });
            });
          }
          if (b < trails) for (const [k, dy] of [[0, -0.24], [1, -0.36], [2, -0.48]]) {
            const color = k === 1 ? colorB : colorA;
            glow(pen, color, 0.022, sky, bent([[x - 0.86 + k * 0.12, dy - 0.04], [x - 0.36, dy + 0.05], [x, dy - 0.05], [x + 0.44, dy]]));
          }
        }
        const ride = (x: number, build: Build, plot: (typeof spots)[number], k: number, size: number) => {
          const { col, d } = plot;
          const a = neons[wrap(col * 2 + row + k, neons.length)];
          const b = neons[wrap(col * 2 + row + k + 1 + Math.floor(d * 2), neons.length)];
          pen.at(x, 0.1, size, (p) => {
            const seats = SEATS[build];
            const team = seats.map((_, i) => folkOf(look, folkAt(row, col, k * 4 + i), sky, neons, 0.45));
            const present = seats.map((_, i) => rolls(folkAt(row, col, 50 + k * 4 + i), 1)[0] < riders);
            // The child sits deep in the box
            if (build === 'cargo') {
              const child = folkOf(look, folkAt(row, col, 80), sky, neons, 0.3);
              p.at(0.4, -0.12, 0.78, (q) => drawFolk(q, child, { hands: [[-0.16, -0.62], [0.3, -1.12]], feet: [[-0.1, -0.24], [0.08, -0.24]], mood: 'laugh' }));
            }
            drawBike(p, build, a, b, sky, d * 3);
            seats.forEach((seat, i) => {
              if (!present[i]) return;
              const late = build === 'uni';
              drawRider(p, team[i], seat, late ? 'open' : build === 'racer' ? 'puff' : i ? 'smile' : 'laugh', late ? {
                held: [null, (h) => {
                  // The bag for work
                  h.box(near(look, 28, 0.42), -0.12, 0.02, 0.28, 0.2, 0.03);
                  h.arc(near(look, 28, 0.42), 0.025, 0.02, 0.02, 0.06, Math.PI, TAU);
                }],
              } : {}, late || (build === 'tandem' && i === 0));
            });
            if (build === 'cargo') {
              // A comet on a string
              const color = near(look, 50, 0.86);
              p.line(pale, 0.014, [0.63, -0.98], [0.86, -1.34]);
              for (const [dy, long] of [[-0.06, 0.4], [0.02, 0.62], [0.09, 0.44]]) glow(p, neons[wrap(col + 1, neons.length)], 0.02, sky, bent([[0.84, -1.42 + dy], [0.84 - long * 0.5, -1.46 + dy], [0.84 - long, -1.38 + dy]]));
              p.disc(lerpColor(sky, color, 0.34), 0.9, -1.42, 0.2);
              p.disc(color, 0.9, -1.42, 0.12);
              p.disc(lerpColor(color, pale, 0.7), 0.9, -1.42, 0.055);
            } else if (build === 'trike' && present[0]) {
              // Flowers or a cat, as the case may be
              if (d < 0.5) p.at(-0.64, -0.62, 0.42, (q) => drawCat(q, near(look, 28, 0.62), near(look, 24, 0.36), 'sit'));
              else for (const [fx, fy, c] of [[-0.74, -0.98, 0], [-0.62, -1.08, 1], [-0.5, -0.96, 2]]) {
                p.line(near(look, 130, 0.54), 0.024, [fx * 0.6 - 0.25, -0.72], [fx, fy]);
                p.disc(neons[c], fx, fy, 0.075);
                p.disc(pale, fx, fy, 0.03);
              }
            }
          });
        };
        for (const plot of spots) {
          const size = 0.94 * bikeSize;
          ride(plot.x + 1.06, plot.second, plot, 1, size * 0.9);
          ride(plot.x + 2.98, plot.main, plot, 0, size);
          if (wrap(plot.col + row, 3) === 0) pen.at(plot.x + 2.06, 0.26, 0.6, (p) => drawHedgehog(p, tones));
        }
      }, 0, flip);
    }
    ctx.restore();
  },
};
