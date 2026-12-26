import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'frameSize', label: 'Frame Size', min: 0.8, max: 1.12, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'lensWorlds', label: 'Lens Worlds (some to all)', min: 0.35, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'shop', label: 'Shop (quiet to busy)', min: 0.25, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── The street behind the glasses ─────────

interface Paint {
  look: Look;
  line: string;
  /** Strong colours, never empty */
  paints: string[];
  cream: string;
  gold: string;
  red: string;
  green: string;
  wood: string;
  water: string;
  steel: string;
}

/** Keeps a colour of the palette as it is, unless it is very dark or very pale */
function vivid(look: Look, color: string): string {
  const level = Math.log(lightness(color) / lightness(look.ink)) / Math.max(0.05, Math.log(lightness(look.pale) / lightness(look.ink)));
  return level < 0.34 ? toned(look, color, 0.36) : level > 0.76 ? toned(look, color, 0.7) : color;
}

interface Home {
  x: number;
  w: number;
  h: number;
  roof: number;
  tint: number;
  lit: number;
}

/** What a pair of glasses makes of the street. All in the measures of the row: the street lies at y = 0. */
interface World {
  sky: string;
  ground: string;
  wall: (color: string, home: Home) => string;
  top: (color: string) => string;
  glass: string;
  line: string;
  /** No houses, or houses seen from high above */
  houses?: 'none' | 'tiny' | 'flip';
  /** Drawn on each house, which is `w` wide and `h` high up to the eaves */
  trim?: (pen: Pen, home: Home, peak: number) => void;
  behind?: (pen: Pen, own: readonly number[], k: number) => void;
  /** Around the middle of the lens, which lies half a unit over the street */
  before?: (pen: Pen, own: readonly number[], k: number) => void;
}

const PEAK = [0.17, 0.13, 0.03, 0.15];

function drawHome(pen: Pen, world: World, home: Home, paints: readonly string[]) {
  const { x, w, h, roof, tint, lit } = home;
  const color = paints[Math.floor(tint * paints.length)];
  const other = paints[Math.floor(tint * paints.length + 1) % paints.length];
  const { line } = world;
  const wall = world.wall(color, home);
  const tone = world.top(other);
  const half = w / 2;
  pen.at(x, 0, 1, (p) => {
    const peak = PEAK[roof];
    p.form(wall, (c) => c.rect(-half, -h, w, h), 0.012, line);
    if (roof === 0) p.form(tone, (c) => {
      c.moveTo(-half - 0.02, -h);
      c.lineTo(0, -h - peak);
      c.lineTo(half + 0.02, -h);
      c.closePath();
    }, 0.012, line);
    else if (roof === 1) p.form(wall, (c) => {
      for (const [a, b] of [[-half, 0], [-half, 0.045], [-half * 0.66, 0.045], [-half * 0.66, 0.09], [-half * 0.3, 0.09], [-half * 0.3, 0.13], [half * 0.3, 0.13], [half * 0.3, 0.09], [half * 0.66, 0.09], [half * 0.66, 0.045], [half, 0.045], [half, 0]]) c.lineTo(a, -h - b);
      c.closePath();
    }, 0.012, line);
    else if (roof === 2) p.form(tone, (c) => c.rect(-half - 0.018, -h - 0.03, w + 0.036, 0.04), 0.012, line);
    else p.form(tone, (c) => {
      c.moveTo(-half, -h);
      c.bezierCurveTo(-half, -h - 0.08, -half * 0.4, -h - 0.05, -half * 0.36, -h - peak);
      c.lineTo(half * 0.36, -h - peak);
      c.bezierCurveTo(half * 0.4, -h - 0.05, half, -h - 0.08, half, -h);
      c.closePath();
    }, 0.012, line);
    const floors = Math.max(2, Math.round((h - 0.1) / 0.115));
    const across = w > 0.3 ? 3 : 2;
    for (let j = 0; j < floors; j++) for (let i = 0; i < across; i++) {
      const [wx, wy] = [((i + 0.5) / across - 0.5) * w * 0.86, -h + 0.065 + j * 0.115];
      if (wy > -0.13) continue;
      const open = wrap(i * 3 + j * 5 + Math.floor(lit * 9), 4) > 0;
      p.form(open ? world.glass : lerpColor(world.glass, line, 0.45), (c) => (roof === 3 ? c.roundRect(wx - 0.027, wy - 0.036, 0.054, 0.072, [0.027, 0.027, 0, 0]) : c.rect(wx - 0.027, wy - 0.036, 0.054, 0.072)), 0.008, line);
      p.line(line, 0.006, [wx, wy - 0.036], [wx, wy + 0.036]);
    }
    p.form(lerpColor(tone, line, 0.25), (c) => c.roundRect(-0.042 + (lit - 0.5) * 0.08, -0.115, 0.084, 0.115, [0.04, 0.04, 0, 0]), 0.01, line);
    world.trim?.(p, home, peak);
  });
}

/** A small walker of the street, `size` tall, on y = 0 */
function walker(pen: Pen, look: Look, x: number, size: number, own: Rand, behind: string, hat: Hat, colors: readonly string[], mirror: boolean) {
  const wear = wearOf(look, own, behind, colors);
  wear.hat = hat;
  if (hat === 'top') Object.assign(wear, { hatColor: look.ink, legs: 'trousers' });
  pen.at(x, 0, size, (p) => drawPerson(p, wear, STROLL), 0, mirror, 0.05);
}
const STROLL: Pose = { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[-0.14, -0.52], [0.18, -0.54]], feet: [[-0.15, -0.02], [0.14, 0]] };

function worldsOf(paint: Paint): World[] {
  const { look, line, gold, red, green, cream, water, wood, paints, steel } = paint;
  const { ink, pale, single, brights } = look;
  const hue = (h: number, level: number, k: number) => (single ? toned(look, brights[k % brights.length], level) : near(look, h, level));
  const petal = (p: Pen, x: number, y: number, r: number, color: string, count: number, stem = true) => {
    if (stem) {
      p.line(green, 0.022, [x, y], [x + 0.02, 0.1]);
      p.ball(green, x + 0.06, y + r * 1.7, 0.06, 0.022, -0.5, 0.01);
    }
    for (let i = 0; i < count; i++) p.at(x, y, 1, (q) => q.ball(color, r * 0.66, 0, r * 0.42, r * 0.27, 0, 0.012), (i / count) * TAU + 0.2);
    p.ball(gold, x, y, r * 0.36, r * 0.36, 0, 0.012);
    p.disc(line, x, y, r * 0.15);
  };
  return [
    { // Upside down
      sky: lerpColor(water, pale, 0.45),
      ground: lerpColor(steel, pale, 0.2),
      wall: (color) => lerpColor(color, pale, 0.18),
      top: (color) => color,
      glass: cream,
      line,
      houses: 'flip',
      before(pen, own) {
        walker(pen, look, 0.16 - own[0] * 0.3, 0.27, () => own[1], pale, 'cap', paints, own[2] < 0.5);
        pen.ball(red, -0.17, -0.02, 0.022, 0.022, 0, 0.009);
      },
    },
    { // A hundred years ago: brown like an old photograph
      sky: lerpColor(cream, wood, 0.18),
      ground: lerpColor(cream, wood, 0.55),
      wall: (_, home) => lerpColor(cream, wood, 0.24 + home.tint * 0.4),
      top: () => lerpColor(wood, ink, 0.25),
      glass: lerpColor(wood, ink, 0.5),
      line: lerpColor(wood, ink, 0.65),
      before(pen, own, k) {
        const brown = lerpColor(wood, ink, 0.6);
        // Gas lamp
        pen.line(brown, 0.022, [-0.25, 0.04], [-0.25, -0.44]);
        pen.poly(gold, [[-0.29, -0.55], [-0.21, -0.55], [-0.225, -0.44], [-0.275, -0.44]], 0.012);
        pen.poly(brown, [[-0.3, -0.55], [-0.2, -0.55], [-0.25, -0.61]], 0.01);
        if (k % 2) { // High wheel
          for (const [x, y, r] of [[0.06, -0.09, 0.13], [-0.13, -0.01, 0.045]]) {
            pen.arc(brown, 0.017, x, y, r, 0, TAU);
            for (let i = 0; i < 10; i++) pen.line(brown, 0.005, [x, y], polar(r, (i / 10) * TAU, x, y));
          }
          pen.curve(brown, 0.018, [[-0.13, -0.01], [-0.09, -0.17], [0.05, -0.25]]);
          pen.at(0.03, 0.0, 1, (p) => {
            const wear = { ...wearOf(look, () => own[1], cream, [wood]), hat: 'top' as Hat, hatColor: brown, legs: 'trousers' as const, top: brown, low: lerpColor(wood, cream, 0.4), cloth: 0 };
            p.at(0, 0.18, 0.36, (q) => drawPerson(q, wear, { hip: [-0.04, -1.2], neck: [0.0, -1.5], hands: [[0.16, -1.26], [0.2, -1.26]], feet: [[0.0, -0.78], [0.18, -0.92]] }), 0, false, 0.05);
          });
        } else { // Carriage
          pen.form(brown, (c) => c.roundRect(-0.1, -0.2, 0.21, 0.17, [0.03, 0.03, 0.05, 0.05]), 0.01);
          pen.flat(lerpColor(cream, wood, 0.3), -0.065, -0.17, 0.06, 0.07, 0.01);
          pen.flat(lerpColor(cream, wood, 0.3), 0.015, -0.17, 0.06, 0.07, 0.01);
          for (const x of [-0.06, 0.09]) {
            pen.ball(lerpColor(wood, cream, 0.5), x, -0.01, 0.052, 0.052, 0, 0.014);
            for (let i = 0; i < 3; i++) pen.line(brown, 0.008, polar(0.05, i * 1.05, x, -0.01), polar(-0.05, i * 1.05, x, -0.01));
          }
          pen.blob(lerpColor(wood, ink, 0.2), [[0.16, -0.13], [0.27, -0.15], [0.33, -0.25], [0.4, -0.2], [0.35, -0.16], [0.33, -0.08], [0.18, -0.06]], 0.01);
          for (const x of [0.19, 0.31]) pen.line(lerpColor(wood, ink, 0.35), 0.02, [x, -0.09], [x + 0.01, 0.03]);
        }
      },
    },
    { // For bees: only flowers count, in a grid of small eyes
      sky: hue(280, 0.42, 1),
      ground: hue(255, 0.3, 2),
      wall: (color) => color,
      top: (color) => color,
      glass: gold,
      line,
      houses: 'none',
      behind(pen) {
        const [r, tone] = [0.062, lerpColor(hue(280, 0.42, 1), pale, 0.22)];
        pen.stroke(tone, 0.008, (c) => {
          for (let j = -9; j <= 2; j++) for (let i = -6; i <= 6; i++) {
            const [x, y] = [(i + wrap(j, 2) * 0.5) * r * 1.74, j * r * 1.5 - 0.1];
            for (let a = 0; a < 4; a++) c[a ? 'lineTo' : 'moveTo'](...polar(r, (a / 6) * TAU - Math.PI / 6, x, y));
          }
        });
      },
      before(pen, own, k) {
        petal(pen, -0.19, -0.34, 0.17, hue(330, 0.62, 0), 9);
        petal(pen, 0.17, -0.54, 0.16, hue(50, 0.8, 2), 12);
        petal(pen, 0.16, -0.16, 0.13, hue(15, 0.56, 1), 7);
        const [bx, by] = [-0.08 + own[0] * 0.08, -0.7 + (k % 2) * 0.12];
        pen.at(bx, by, 1, (p) => {
          for (const s of [-1, 1]) p.ball(lerpColor(pale, water, 0.2), s * 0.028, -0.05, 0.028, 0.046, s * 0.4, 0.009);
          p.ball(gold, 0, 0, 0.07, 0.046, 0, 0.012);
          for (const x of [-0.02, 0.018]) p.line(line, 0.016, [x, -0.036], [x, 0.036]);
          p.disc(line, 0.052, -0.006, 0.009);
        }, 0.2);
      },
    },
    { // For giants: the town far below
      sky: lerpColor(green, pale, 0.42),
      ground: lerpColor(green, pale, 0.42),
      wall: (color) => lerpColor(color, pale, 0.35),
      top: (color) => color,
      glass: ink,
      line,
      houses: 'tiny',
      before(pen, own, k) {
        // A giant's boot takes care where it steps
        const boot = paints[Math.floor(own[1] * paints.length)];
        pen.at(k % 2 ? -0.2 : 0.02, k % 2 ? -0.42 : -0.16, 0.86, (p) => {
          p.disc(withAlpha(line, 0.3), 0.06, 0.03, 0.26, 0.05);
          p.form(boot, (c) => {
            c.moveTo(-0.1, -0.62);
            c.lineTo(-0.11, 0);
            c.lineTo(0.27, 0);
            c.bezierCurveTo(0.29, -0.12, 0.16, -0.14, 0.09, -0.16);
            c.lineTo(0.09, -0.62);
            c.closePath();
          }, 0.018);
          p.box(ink, -0.12, -0.015, 0.4, 0.04, 0.01, 0.01);
          for (const y of [-0.2, -0.27, -0.34]) p.line(cream, 0.016, [0.0, y], [0.09, y - 0.025]);
        });
      },
    },
    { // For mice: all of it is cheese
      sky: lerpColor(cream, water, 0.35),
      ground: lerpColor(gold, wood, 0.35),
      wall: (_, home) => lerpColor(gold, home.tint < 0.5 ? cream : hue(28, 0.6, 1), 0.15 + home.tint * 0.4),
      top: () => hue(12, 0.5, 2),
      glass: lerpColor(wood, ink, 0.3),
      line: lerpColor(wood, ink, 0.6),
      trim(pen, { w, h, tint }) {
        for (const [a, b, r] of [[-0.34, 0.24, 0.026], [0.3, 0.5, 0.034], [-0.1, 0.7, 0.022], [0.05, 0.16, 0.016]]) pen.ball(lerpColor(gold, wood, 0.5), a * w, -h * wrap(b + tint, 1), r, r * 0.9, 0, 0.008);
      },
      before(pen, own, k) {
        for (const [x, s] of k % 2 ? [[-0.12, 1], [0.14, 0.8]] : [[0.02, 1.15]]) pen.at(x, 0.03, s, (p) => {
          const grey = lerpColor(ink, pale, 0.6);
          p.curve(hue(350, 0.66, 0), 0.014, [[-0.08, -0.03], [-0.17, -0.02], [-0.2, -0.1], [-0.26, -0.09]]);
          p.blob(grey, [[-0.1, -0.02], [-0.07, -0.13], [0.03, -0.2], [0.09, -0.12], [0.08, -0.01]], 0.012);
          for (const e of [0.0, 0.09]) p.ball(grey, e, -0.25, 0.038, 0.038, 0, 0.011);
          p.blob(grey, [[-0.02, -0.2], [0.03, -0.25], [0.1, -0.22], [0.17, -0.16], [0.08, -0.14]], 0.011);
          p.disc(line, 0.165, -0.163, 0.013);
          p.disc(line, 0.085, -0.195, 0.01);
          p.poly(gold, [[0.09, -0.09], [0.2, -0.12], [0.2, -0.04]], 0.01);
          p.limb(grey, [[0.02, -0.12], [0.1, -0.08]], [0.018, 0.014], 0.01);
        }, 0, own[0] < 0.5 && k % 2 === 0);
      },
    },
    { // Under water
      sky: lerpColor(water, ink, 0.12),
      ground: lerpColor(cream, water, 0.3),
      wall: (color) => lerpColor(color, water, 0.58),
      top: (color) => lerpColor(color, water, 0.4),
      glass: lerpColor(water, ink, 0.45),
      line: lerpColor(water, ink, 0.7),
      before(pen, own, k) {
        const fish = (x: number, y: number, s: number, color: string, mirror: boolean) => pen.at(x, y, s, (p) => {
          p.poly(color, [[-0.13, 0], [-0.26, -0.1], [-0.22, 0], [-0.26, 0.1]], 0.014);
          p.poly(color, [[-0.04, -0.09], [0.05, -0.17], [0.08, -0.08]], 0.014);
          p.blob(color, [[-0.16, 0], [-0.04, -0.1], [0.1, -0.09], [0.2, 0], [0.1, 0.09], [-0.04, 0.1]], 0.014);
          for (const a of [-0.06, 0.02]) p.curve(cream, 0.018, [[a, -0.08], [a + 0.03, 0], [a, 0.08]]);
          p.disc(pale, 0.125, -0.02, 0.025);
          p.disc(line, 0.13, -0.02, 0.013);
        }, 0, mirror);
        fish(-0.02 + own[0] * 0.08, -0.55, 1.15, hue(15, 0.56, 0), k % 2 === 0);
        fish(0.15, -0.3, 0.6, gold, k % 2 === 0);
        fish(-0.2, -0.24, 0.5, hue(320, 0.6, 1), k % 2 > 0);
        for (const [x, h] of [[-0.27, 0.42], [0.27, 0.36], [-0.19, 0.24]]) pen.limb(green, [[x, 0.05], [x + 0.04, -h * 0.35], [x - 0.03, -h * 0.7], [x + 0.03, -h]], [0.016, 0.024, 0.02, 0.006], 0.01);
        for (const [x, y, r] of [[0.03, -0.74, 0.018], [0.07, -0.8, 0.012], [-0.24, -0.66, 0.015]]) pen.arc(pale, 0.009, x, y, r, 0, TAU);
      },
    },
    { // Night with fireworks
      sky: lerpColor(ink, hue(235, 0.3, 1), 0.35),
      ground: lerpColor(ink, pale, 0.16),
      wall: (color) => lerpColor(color, ink, 0.64),
      top: (color) => lerpColor(color, ink, 0.78),
      glass: gold,
      line: lerpColor(ink, pale, 0.04),
      behind(pen, own, k) {
        for (const [x, y, r, color] of [[-0.12, -0.7, 0.17, hue(350, 0.62, 0)], [0.18, -0.62 - (k % 2) * 0.1, 0.13, gold]] as const) for (let i = 0; i < 14; i++) {
          const a = (i / 14) * TAU + own[0];
          pen.line(color, 0.014, polar(r * 0.3, a, x, y), polar(r * 0.82, a, x, y));
          pen.disc(pale, ...polar(r, a, x, y), 0.013);
        }
      },
      before(pen, own) {
        walker(pen, look, -0.04, 0.24, () => own[1], ink, 'bobble', paints.map((color) => toned(look, color, 0.7)), own[2] < 0.5);
      },
    },
    { // Deep winter
      sky: lerpColor(steel, pale, 0.5),
      ground: pale,
      wall: (color) => lerpColor(color, steel, 0.3),
      top: () => pale,
      glass: gold,
      line,
      trim(pen, { w, h }, peak) {
        const y = -h - (peak < 0.05 ? 0.035 : 0);
        pen.form(pale, (c) => {
          c.moveTo(-w / 2 - 0.03, y - 0.022);
          c.lineTo(w / 2 + 0.03, y - 0.022);
          for (let i = 6; i >= 0; i--) c.quadraticCurveTo(((i + 0.5) / 7 - 0.5) * w, y + (i % 2 ? 0.055 : 0.03), (i / 7 - 0.5) * w, y + 0.004);
          c.closePath();
        }, 0.009);
      },
      before(pen, own, k) {
        for (const [x, r] of [[-0.24, 0.09], [0.25, 0.12]]) pen.ball(pale, x, 0.05, r * 1.6, r * 0.6, 0, 0.01);
        pen.at(k % 2 ? 0.1 : -0.06, 0.03, 1, (p) => {
          for (const [y, r] of [[-0.08, 0.1], [-0.23, 0.078], [-0.345, 0.058]]) p.ball(pale, 0, y, r, r * 0.95, 0, 0.012);
          p.box(ink, -0.05, -0.47, 0.1, 0.09, 0.005, 0.01);
          p.box(ink, -0.08, -0.395, 0.16, 0.018, 0.005, 0.01);
          p.poly(hue(20, 0.56, 0), [[0.005, -0.35], [0.08, -0.335], [0.005, -0.325]], 0.008);
          for (const x of [-0.02, 0.024]) p.disc(line, x, -0.36, 0.008);
          p.limb(red, [[-0.05, -0.29], [0.02, -0.28], [0.06, -0.3]], [0.018, 0.018, 0.018], 0.01);
          for (const s of [-1, 1]) p.line(wood, 0.014, [s * 0.07, -0.25], [s * 0.17, -0.34]);
        });
        for (let i = 0; i < 16; i++) pen.disc(i % 2 ? pale : cream, -0.33 + wrap(own[0] + i * 0.618, 1) * 0.66, -0.86 + ((i * 7) % 16) * 0.052, 0.012);
      },
    },
    { // Grown over by a jungle
      sky: lerpColor(green, pale, 0.62),
      ground: lerpColor(green, ink, 0.25),
      wall: (color) => lerpColor(color, green, 0.5),
      top: (color) => lerpColor(color, green, 0.6),
      glass: lerpColor(green, ink, 0.6),
      line: lerpColor(green, ink, 0.75),
      trim(pen, { w, h, lit }) {
        for (const s of [-0.38, 0.34]) for (let i = 0; i < 6; i++) pen.ball(lerpColor(green, i % 2 ? gold : ink, 0.16), s * w + Math.sin(i * 2 + lit * 6) * 0.024, -h + i * 0.055, 0.032, 0.02, i, 0.008);
      },
      before(pen, own, k) {
        for (const [x, s] of [[-0.3, 1], [0.32, -1]]) for (const a of [-2.3, -1.75, -1.2]) {
          const tip = polar(0.34, a, x, 0.06);
          pen.blob(green, [[x, 0.06], [mix(x, tip[0], 0.5) - 0.045, mix(0.06, tip[1], 0.5)], tip, [mix(x, tip[0], 0.5) + 0.045 * s, mix(0.06, tip[1], 0.5)]], 0.011);
        }
        if (k % 2) pen.at(0.05, -0.46, 1.1, (p) => { // Parrot on a vine
          p.curve(green, 0.022, [[-0.36, -0.05], [0, 0.08], [0.32, -0.06]]);
          p.blob(hue(215, 0.44, 1), [[-0.03, 0.08], [-0.07, 0.24], [0.0, 0.26], [0.03, 0.1]], 0.011);
          p.blob(red, [[-0.05, 0.08], [-0.06, -0.06], [0.0, -0.13], [0.07, -0.06], [0.06, 0.08]], 0.012);
          p.ball(red, 0.03, -0.14, 0.055, 0.055, 0, 0.012);
          p.blob(gold, [[-0.05, 0.08], [-0.05, -0.04], [0.02, -0.02], [0.01, 0.08]], 0.01);
          p.form(cream, (c) => {
            c.moveTo(0.07, -0.18);
            c.bezierCurveTo(0.13, -0.17, 0.13, -0.12, 0.1, -0.09);
            c.lineTo(0.07, -0.12);
            c.closePath();
          }, 0.01);
          p.disc(line, 0.045, -0.15, 0.01);
        });
        else pen.at(0.04, -0.5, 1, (p) => { // Monkey on a liana
          p.curve(green, 0.02, [[-0.1, -0.4], [0.03, -0.16], [0.06, 0.3]]);
          const fur = lerpColor(wood, ink, 0.1);
          p.curve(fur, 0.022, [[-0.06, 0.08], [-0.16, 0.14], [-0.17, 0.02], [-0.11, 0.02]]);
          p.limb(fur, [[0.0, 0.06], [0.08, 0.12], [0.06, 0.2]], [0.022, 0.018, 0.016], 0.011);
          p.ball(fur, -0.02, 0.03, 0.06, 0.08, 0.3, 0.012);
          p.limb(fur, [[-0.02, -0.02], [0.0, -0.13], [0.03, -0.2]], [0.02, 0.017, 0.016], 0.011);
          for (const s of [-1, 1]) p.ball(fur, -0.05 + s * 0.055, -0.08, 0.02, 0.02, 0, 0.01);
          p.ball(fur, -0.05, -0.08, 0.05, 0.048, 0, 0.012);
          p.ball(cream, -0.045, -0.068, 0.033, 0.03, 0, 0);
          for (const s of [-1, 1]) p.disc(line, -0.045 + s * 0.013, -0.077, 0.006);
          p.arc(line, 0.006, -0.045, -0.064, 0.012, 0.3, 2.8);
        });
      },
    },
    { // A long, long time ago
      sky: lerpColor(hue(30, 0.7, 0), pale, 0.4),
      ground: lerpColor(green, wood, 0.4),
      wall: (color) => color,
      top: (color) => color,
      glass: ink,
      line,
      houses: 'none',
      behind(pen) {
        pen.ball(lerpColor(gold, pale, 0.4), 0.16, -0.62, 0.13, 0.13, 0, 0);
        for (const [x, r] of [[-0.24, 0.24], [0.2, 0.3]]) pen.form(lerpColor(green, pale, 0.45), (c) => c.ellipse(x, 0, r, r * 0.72, 0, Math.PI, TAU), 0.01);
      },
      before(pen, own, k) {
        const skin = paints[Math.floor(own[1] * paints.length)];
        pen.at(k % 2 ? -0.06 : -0.04, 0.0, 0.86, (p) => {
          p.limb(skin, [[-0.06, -0.14], [-0.22, -0.08], [-0.34, -0.12]], [0.08, 0.04, 0.012], 0.014);
          for (const x of [-0.08, 0.06]) p.limb(deep(look, skin, 0.2), [[x + 0.04, -0.1], [x + 0.04, 0]], [0.034, 0.032], 0.013);
          p.limb(skin, [[0.06, -0.18], [0.14, -0.36], [0.12, -0.56], [0.2, -0.62]], [0.07, 0.04, 0.034, 0.03], 0.014);
          p.ball(skin, -0.01, -0.16, 0.14, 0.1, 0, 0.014);
          p.blob(skin, [[0.12, -0.6], [0.18, -0.69], [0.28, -0.65], [0.3, -0.59], [0.2, -0.57]], 0.013);
          for (const x of [-0.1, 0.04]) p.limb(skin, [[x, -0.12], [x, 0.01]], [0.038, 0.034], 0.013);
          for (const [x, y] of [[-0.07, -0.21], [0.0, -0.23], [0.07, -0.2]]) p.disc(deep(look, skin, 0.3), x, y, 0.02);
          p.disc(line, 0.2, -0.645, 0.011);
          p.line(green, 0.014, [0.3, -0.6], [0.36, -0.63]);
          p.ball(green, 0.37, -0.65, 0.03, 0.017, -0.6, 0.008);
        }, 0, own[2] < 0.5);
        for (const x of [-0.27, 0.27]) for (const a of [-2.2, -1.85, -1.3, -0.95]) pen.curve(lerpColor(green, ink, 0.25), 0.02, [[x, 0.06], polar(0.12, a, x, 0.04), polar(0.2, a + (a < -1.57 ? -0.35 : 0.35), x, 0.04)]);
      },
    },
    { // On a small planet
      sky: lerpColor(ink, hue(270, 0.3, 2), 0.3),
      ground: ink,
      wall: (color) => color,
      top: (color) => color,
      glass: gold,
      line,
      houses: 'none',
      behind(pen, own) {
        for (let i = 0; i < 18; i++) pen.disc(i % 4 ? pale : gold, -0.36 + wrap(own[0] + i * 0.618, 1) * 0.72, -0.88 + ((i * 11) % 18) * 0.05, 0.006 + (i % 3) * 0.003);
        pen.at(-0.17, -0.7, 1, (p) => {
          p.stroke(cream, 0.016, (c) => c.ellipse(0, 0, 0.15, 0.04, -0.3, 0, TAU));
          p.ball(hue(20, 0.6, 0), 0, 0, 0.082, 0.082, 0, 0.011);
          p.stroke(cream, 0.016, (c) => c.ellipse(0, 0, 0.15, 0.04, -0.3, 0.1, Math.PI - 0.1));
        });
      },
      before(pen, own, k) {
        pen.ball(hue(130, 0.5, 1), 0, 0.02, 0.3, 0.3, 0, 0.014);
        for (const [a, h] of [[-2.35, 0.17], [-1.85, 0.24], [-1.3, 0.2], [-0.8, 0.16]]) pen.at(...polar(0.29, a, 0, 0.02), 1, (p) => {
          p.form(lerpColor(paints[Math.floor(wrap(a * 3.7, 1) * paints.length)], pale, 0.25), (c) => c.rect(-0.048, -h, 0.096, h), 0.011);
          p.poly(red, [[-0.062, -h], [0.062, -h], [0, -h - 0.08]], 0.011);
          for (const y of [0.05, 0.11]) p.flat(gold, -0.02, -h + y - 0.02, 0.04, 0.036);
        }, a + Math.PI / 2);
        if (k % 2) pen.at(0.18, -0.62 + own[0] * 0.05, 1, (p) => {
          p.poly(gold, [[-0.03, 0.09], [0.03, 0.09], [0, 0.2]], 0.01);
          for (const s of [-1, 1]) p.poly(red, [[s * 0.03, 0.02], [s * 0.085, 0.1], [s * 0.03, 0.09]], 0.01);
          p.blob(pale, [[0, -0.15], [0.05, -0.03], [0.034, 0.09], [-0.034, 0.09], [-0.05, -0.03]], 0.012);
          p.ball(water, 0, -0.02, 0.02, 0.02, 0, 0.01);
        }, 0.5);
      },
    },
    { // Made of sweets
      sky: lerpColor(hue(340, 0.72, 0), pale, 0.45),
      ground: lerpColor(hue(340, 0.72, 0), pale, 0.1),
      wall: (color, home) => lerpColor(pale, color, 0.2 + home.tint * 0.3),
      top: (color) => color,
      glass: lerpColor(cream, gold, 0.4),
      line,
      trim(pen, { w, h, tint }) {
        for (const y of [0.3, 0.62]) for (let i = 0; i < 5; i++) pen.disc(paints[(i + Math.floor(tint * 5)) % paints.length], ((i + 0.5) / 5 - 0.5) * w * 0.9, -h * y, 0.012);
        pen.form(pale, (c) => {
          c.moveTo(-w / 2, -h);
          c.lineTo(w / 2, -h);
          for (let i = 5; i >= 0; i--) c.quadraticCurveTo(((i + 0.5) / 6 - 0.5) * w, -h + 0.03 + (i % 2) * 0.05, (i / 6 - 0.5) * w, -h);
        }, 0.008);
      },
      before(pen, own, k) {
        for (const [x, h, r] of [[-0.2, 0.42, 0.1], [0.2, 0.3 + (k % 2) * 0.16, 0.12]]) {
          pen.line(pale, 0.026, [x, 0.06], [x, -h]);
          pen.ball(paints[Math.floor((own[1] * 5 + x * 7 + 7) % paints.length)], x, -h, r, r, 0, 0.014);
          pen.curve(pale, 0.02, Array.from({ length: 14 }, (_, i) => polar(0.01 + (i / 14) * r * 0.86, i * 0.8, x, -h)));
        }
      },
    },
  ];
}

// ── Frames: one lens around the origin with a radius of about one; the outer side is on the right ─────────

interface FrameShape {
  points: readonly Dot[];
  straight?: boolean;
  /** One lens with a chain or a handle */
  single?: 'chain' | 'handle';
}
const ring = (count: number, r: (angle: number, i: number) => number, turn = 0): Dot[] => Array.from({ length: count }, (_, i) => {
  const angle = (i / count) * TAU + turn;
  return polar(r(angle, i), angle);
});
const FRAMES: readonly FrameShape[] = [
  { points: ring(12, () => 0.96) },
  { points: [[-0.86, -0.78], [0, -0.84], [0.9, -0.82], [0.98, -0.2], [0.9, 0.62], [0.3, 0.84], [-0.5, 0.8], [-0.94, 0.3]] },
  { points: [[-0.92, -0.3], [-0.3, -0.66], [0.5, -0.82], [1.26, -1.02], [1.12, -0.2], [0.7, 0.58], [0, 0.78], [-0.68, 0.5]] },
  { points: ring(6, () => 1.04), straight: true },
  { points: [[0, -0.5], [0.42, -0.92], [0.92, -0.72], [0.98, -0.18], [0.56, 0.44], [0, 0.98], [-0.56, 0.44], [-0.98, -0.18], [-0.92, -0.72], [-0.42, -0.92]] },
  { points: ring(24, (_, i) => (i % 4 < 2 ? 1.06 : 0.86), 0.12) },
  { points: [[-0.8, -0.72], [0, -0.82], [0.86, -0.74], [1.02, -0.1], [0.7, 0.66], [0.1, 0.94], [-0.5, 0.6], [-0.88, -0.04]] },
  { points: ring(8, () => 1.02, Math.PI / 8), straight: true },
  { points: ring(12, (a) => 1 / Math.hypot(Math.cos(a) / 1.08, Math.sin(a) / 0.72)) },
  { points: [[-1, -0.42], [0, -0.46], [1, -0.42], [0.94, 0.2], [0.5, 0.68], [0, 0.8], [-0.5, 0.68], [-0.94, 0.2]] },
  { points: ring(10, (_, i) => (i % 2 ? 0.7 : 1.16), -Math.PI / 2) },
  { points: [[-0.86, -0.2], [-0.2, -0.56], [0.6, -1.06], [1.24, -0.92], [1.16, -0.3], [0.84, 0.0], [1.06, 0.46], [0.66, 0.94], [0.02, 0.7], [-0.66, 0.42]] },
  { points: ring(20, (_, i) => (i % 4 < 2 ? 1.0 : 0.88), 0.3) },
  { points: ring(14, () => 1.16), single: 'chain' },
  { points: ring(16, (a) => 1.08 + Math.cos(a * 8) * 0.05), single: 'handle' },
];

const STRUT = 0.4;
interface Lens {
  x: number;
  y: number;
  r: number;
  mirror: boolean;
  shape: FrameShape;
}
function traceLens(c: Ctx, { x, y, r, mirror, shape }: Lens, grow = 1) {
  const points = shape.points.map(([a, b]): Dot => [x + (mirror ? -a : a) * r * grow, y + b * r * grow]);
  if (!shape.straight) return traceSmooth(c, points);
  for (const point of points) c.lineTo(...point);
  c.closePath();
}

/** The rim: a dark line, the colour, a light on the upper side, and stripes, spots or a second colour */
function drawRim(pen: Pen, paint: Paint, lens: Lens, color: string, second: string, kind: number) {
  const { ctx } = pen;
  const { line, look } = paint;
  const wide = 0.054;
  ctx.lineJoin = 'round';
  const pass = (tone: string, width: number) => {
    ctx.strokeStyle = tone;
    ctx.lineWidth = Math.max(width, 0.8 / pen.pixel);
    ctx.beginPath();
    traceLens(ctx, lens);
    ctx.stroke();
  };
  pass(line, wide + 0.028);
  pass(color, wide);
  if (kind > 0) {
    ctx.save();
    ctx.lineCap = kind === 2 ? 'round' : 'butt';
    ctx.setLineDash(kind === 1 ? [0.045, 0.045] : kind === 2 ? [0.001, 0.075] : [0.13, 0.2]);
    if (kind === 3) ctx.lineCap = 'round';
    pass(second, kind === 1 ? wide : kind === 2 ? 0.032 : 0.02);
    ctx.restore();
  } else pass(lerpColor(color, look.pale, 0.4), 0.012);
  // Thin rim of the glass itself
  ctx.strokeStyle = withAlpha(look.pale, 0.75);
  ctx.lineWidth = Math.max(0.01, 0.8 / pen.pixel);
  ctx.beginPath();
  traceLens(ctx, lens, 1 - (wide + 0.02) / 2 / lens.r);
  ctx.stroke();
}

// ── Customers. One unit tall, on y = 0, they look to the right. ─────────

/** Small glasses on a face; the origin lies between the eyes and the head has a radius of one. */
const littleGlasses = (paint: Paint, color: string, front: boolean) => (head: Pen) => {
  const { look, water, line } = paint;
  const [x0, gap, r] = front ? [0, 0.4, 0.33] : [0.52, 0.32, 0.27];
  head.line(line, 0.13, [x0 - gap, 0], [x0 + gap, 0]);
  if (!front) head.line(color, 0.1, [x0 - gap, -0.02], [-0.3, -0.02]);
  for (const s of [-1, 1]) {
    head.ball(lerpColor(water, look.pale, 0.35), x0 + s * gap, 0.02, r, r, 0, 0);
    head.arc(line, 0.2, x0 + s * gap, 0.02, r, 0, TAU);
    head.arc(color, 0.11, x0 + s * gap, 0.02, r, 0, TAU);
    head.disc(line, x0 + s * gap, 0.03, 0.09, 0.11);
  }
};

function mole(pen: Pen, paint: Paint, coat: string, rims: string) {
  const { look, line, water } = paint;
  const fur = lerpColor(line, look.pale, look.night ? 0.42 : 0.24);
  const skin = look.single ? lerpColor(look.pale, line, 0.2) : lerpColor(near(look, 355, 0.68), look.pale, 0.3);
  for (const s of [-1, 1]) pen.ball(skin, s * 0.12 + 0.03, -0.03, 0.1, 0.045);
  const body: readonly Dot[] = [[-0.27, -0.12], [-0.28, -0.42], [-0.18, -0.68], [0.06, -0.72], [0.22, -0.46], [0.24, -0.14], [0, -0.03]];
  pen.blob(fur, body, 0.022);
  // Waistcoat
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.poly(coat, [[-0.4, -0.52], [0.12, -0.54], [0.4, -0.5], [0.4, -0.16], [-0.4, -0.16]], 0.016);
    for (const y of [-0.42, -0.3]) pen.disc(look.pale, 0.16, y, 0.02);
  });
  // Head with a long nose
  pen.blob(fur, [[-0.17, -0.72], [-0.12, -0.92], [0.08, -0.98], [0.26, -0.86], [0.44, -0.74], [0.3, -0.66], [0.06, -0.6]], 0.022);
  pen.ball(skin, 0.45, -0.75, 0.055, 0.05, 0, 0.018);
  for (const [a, b] of [[-0.1, 0.0], [0, 0.03], [0.08, 0.07]]) pen.line(lerpColor(line, look.pale, 0.6), 0.009, [0.36, -0.72 + b * 0.4], [0.27, -0.66 + a * 0.4 + b]);
  pen.arc(line, 0.014, 0.28, -0.72, 0.07, 0.4, 1.7);
  for (const [x, r] of [[0.06, 0.105], [0.27, 0.095]]) {
    pen.ball(lerpColor(water, look.pale, 0.4), x, -0.83, r, r, 0, 0.02);
    pen.arc(line, 0.044, x, -0.83, r, 0, TAU);
    pen.arc(rims, 0.026, x, -0.83, r, 0, TAU);
    pen.disc(line, x + 0.015, -0.825, 0.026, 0.032);
    pen.line(look.pale, 0.014, [x - 0.05, -0.85], [x - 0.02, -0.885]);
  }
  pen.line(rims, 0.03, [0.155, -0.84], [0.18, -0.84]);
  pen.line(rims, 0.03, [-0.04, -0.84], [-0.16, -0.82]);
  // Large digging hands
  const hand = (x: number, y: number, turn: number) => pen.at(x, y, 1, (h) => {
    for (const a of [-0.6, -0.2, 0.2, 0.6]) h.limb(skin, [[0, 0], [Math.cos(a) * 0.115, Math.sin(a) * 0.115]], [0.034, 0.02], 0.016);
    h.ball(skin, 0, 0, 0.06, 0.066, 0, 0);
  }, turn);
  pen.limb(fur, [[0.08, -0.5], [0.22, -0.38], [0.36, -0.5]], [0.06, 0.055, 0.04], 0.02);
  hand(0.39, -0.54, -1.1);
}

type Scene = (pen: Pen, paint: Paint, own: Rand, wall: string, pick2: readonly [string, string]) => void;

const clothed = (paint: Paint, own: Rand, wall: string) => wearOf(paint.look, own, wall, paint.paints);
function optician(pen: Pen, paint: Paint, own: Rand, wall: string, pose: Pose, held?: Extras['held']) {
  const { look, water, paints } = paint;
  const wear = clothed(paint, own, wall);
  Object.assign(wear, { top: look.pale, cloth: 0, sleeve: 0.95, legs: 'trousers', low: lerpColor(look.ink, look.pale, 0.24), hat: 'none' });
  if (contrastRatio(wear.top, wear.skin) < 1.25) wear.skin = distinct(look.pale, [look.skins[2 % look.skins.length], ...look.skins], 90);
  drawPerson(pen, wear, pose, {
    head: littleGlasses(paint, paints[0], pose.face === 0),
    chest: (p) => {
      p.line(lerpColor(look.ink, look.pale, 0.55), 0.01, [0, 0.05], [0, 0.4]);
      p.box(water, 0.02, 0.13, 0.045, 0.05, 0.008, 0.008);
    },
    held,
  });
}

/** A pair of glasses as a small thing: centre between the lenses, about one unit wide */
function pairSmall(pen: Pen, paint: Paint, x: number, y: number, size: number, color: string, shape: number, turn = 0) {
  const { look, line, water } = paint;
  pen.at(x, y, size, (p) => {
    for (const s of [-1, 1]) {
      const lens: Lens = { x: s * 0.25, y: 0, r: 0.2, mirror: s < 0, shape: FRAMES[shape % 13] };
      p.form(lerpColor(water, look.pale, 0.45), (c) => traceLens(c, lens), 0);
      p.stroke(line, 0.105, (c) => traceLens(c, lens));
      p.stroke(color, 0.06, (c) => traceLens(c, lens));
      p.line(color, 0.05, [s * 0.45, -0.06], [s * 0.53, -0.09]);
    }
    p.arc(line, 0.09, 0, 0.0, 0.06, Math.PI, TAU);
    p.arc(color, 0.05, 0, 0.0, 0.06, Math.PI, TAU);
  }, turn);
}

/** Animals and shapes, smaller from row to row */
function testChart(pen: Pen, paint: Paint, x: number, y: number, size: number) {
  const { look, line, wood } = paint;
  pen.at(x, y, size, (p) => {
    p.line(wood, 0.035, [0, -0.9], [0, 0]);
    for (const s of [-1, 1]) p.line(wood, 0.03, [0, -0.14], [s * 0.15, 0]);
    p.box(look.pale, -0.27, -1.16, 0.54, 0.86, 0.02, 0.022);
    p.box(wood, -0.3, -1.19, 0.6, 0.045, 0.015, 0.014);
    const sign = (cx: number, cy: number, s: number, kind: number) => p.at(cx, cy, s, (q) => {
      if (kind === 0) { // Elephant
        q.blob(line, [[-0.5, 0], [-0.4, -0.32], [0, -0.42], [0.32, -0.34], [0.48, -0.1], [0.3, 0.1], [-0.4, 0.14]], 0);
        for (const a of [-0.36, 0.1]) q.flat(line, a, 0, 0.17, 0.42);
        q.curve(line, 0.1, [[0.42, -0.1], [0.54, 0.12], [0.5, 0.32], [0.62, 0.36]]);
      } else if (kind === 1) { // Fish
        q.ball(line, 0, 0, 0.36, 0.22, 0, 0);
        q.poly(line, [[-0.26, 0], [-0.52, -0.2], [-0.52, 0.2]], 0);
        q.disc(look.pale, 0.2, -0.05, 0.05);
      } else if (kind === 2) q.poly(line, [[0, -0.36], [0.36, 0.28], [-0.36, 0.28]], 0);
      else if (kind === 3) { // Snail
        q.disc(line, -0.06, -0.06, 0.26);
        q.curve(line, 0.12, [[-0.44, 0.24], [0.1, 0.24], [0.36, 0.18], [0.42, -0.08]]);
        q.arc(look.pale, 0.05, -0.06, -0.06, 0.13, 0, 4.4);
      } else if (kind === 4) { // Duck
        q.blob(line, [[-0.44, -0.02], [-0.14, 0.0], [0.08, -0.02], [0.3, 0.06], [0.1, 0.3], [-0.26, 0.26]], 0);
        q.disc(line, 0.16, -0.2, 0.16);
        q.poly(line, [[0.28, -0.26], [0.5, -0.17], [0.28, -0.12]], 0);
      } else q.disc(line, 0, 0, 0.27);
    });
    sign(0, -0.98, 0.27, 0);
    for (const [i, kind] of [4, 2].entries()) sign(-0.1 + i * 0.2, -0.76, 0.17, kind);
    for (const [i, kind] of [3, 5, 1].entries()) sign(-0.15 + i * 0.15, -0.59, 0.115, kind);
    for (const [i, kind] of [2, 4, 5, 3].entries()) sign(-0.17 + i * 0.113, -0.46, 0.08, kind);
    for (const [i, kind] of [5, 2, 1, 5, 2].entries()) sign(-0.18 + i * 0.09, -0.37, 0.055, kind);
  });
}

const SCENES: readonly Scene[] = [
  (pen, paint, own, wall, [a, b]) => { // The mole tries on the next pair
    const { look, wood, steel } = paint;
    // Table with rejected pairs
    pen.box(wood, 0.0, -0.36, 0.44, 0.04, 0.01);
    for (const x of [0.05, 0.37]) pen.box(wood, x, -0.32, 0.03, 0.32, 0.005, 0.012);
    for (const [i, x] of [0.09, 0.23, 0.36].entries()) pairSmall(pen, paint, x, -0.395 - (i % 2) * 0.03, 0.17, paint.paints[i % paint.paints.length], i * 3 + 1, i * 0.2 - 0.2);
    // Mirror
    pen.box(wood, 0.2, -0.45, 0.04, 0.08, 0.01, 0.012);
    pen.ball(paint.gold, 0.22, -0.66, 0.15, 0.2, 0, 0.018);
    pen.ball(lerpColor(steel, look.pale, 0.55), 0.22, -0.66, 0.115, 0.165, 0, 0.01);
    pen.line(look.pale, 0.02, [0.17, -0.63], [0.23, -0.73]);
    pen.at(-0.24, 0, 0.72, (p) => mole(p, paint, a, b));
    pen.at(0.62, 0, 0.86, (p) => optician(p, paint, own, wall, { hip: [0, -0.46], neck: [-0.03, -0.77], hands: [[-0.26, -0.72], [-0.3, -0.6]], feet: [[-0.07, 0], [0.07, 0]], face: -1 }, [null, (h) => pairSmall(h, paint, -0.08, -0.02, 0.24, a, 2, -0.1)]));
  },
  (pen, paint, own, wall, [a]) => { // Eye test: which animal is it?
    const { wood, gold } = paint;
    testChart(pen, paint, 0.6, 0, 0.74);
    pen.at(0.18, 0, 0.84, (p) => optician(p, paint, forkRand(own), wall, { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.12, -0.5], [0.25, -0.72]], feet: [[-0.07, 0], [0.08, 0]], arms: [1, -1] }, [null, (h) => h.line(gold, 0.014, [0, 0], [0.16, -0.05])]));
    const wear = clothed(paint, own, wall);
    pen.box(wood, -0.6, -0.27, 0.27, 0.035, 0.01);
    for (const x of [-0.58, -0.37]) pen.box(wood, x, -0.24, 0.025, 0.24, 0.005, 0.012);
    pen.box(wood, -0.61, -0.6, 0.03, 0.36, 0.01);
    pen.at(-0.44, 0, 0.86, (p) => drawPerson(p, wear, { hip: [0, -0.35], neck: [0.0, -0.68], hands: [[0.12, -0.76], [0.17, -0.36]], feet: [[0.26, 0], [0.24, 0]], mood: 'open' }, { held: [(h) => {
      h.ball(a, 0.0, -0.045, 0.045, 0.055, 0, 0.012);
      h.line(a, 0.016, [0, 0], [0, 0.07]);
    }, null] }));
  },
  (pen, paint, own, wall) => { // Eight eyes need four pairs
    const { look, line, wood, paints } = paint;
    pen.box(wood, -0.62, -0.2, 0.9, 0.045, 0.01);
    for (const x of [-0.56, 0.18]) pen.box(wood, x, -0.16, 0.04, 0.16, 0.005, 0.012);
    const coat = lerpColor(line, paints[1 % paints.length], 0.3);
    const [x, y] = [-0.18, -0.42];
    for (const s of [-1, 1]) for (let i = 0; i < 4; i++) {
      const [dx, dy] = [[0.25, 0.22], [0.36, 0.22], [0.4, 0.0], [0.3, -0.24]][i];
      pen.limb(coat, [[x + s * 0.1, y + 0.02], [x + s * dx * 0.78, y - 0.12 + i * -0.03], [x + s * dx, y + dy]], [0.022, 0.018, 0.012], 0.014);
    }
    pen.ball(coat, x, y - 0.03, 0.2, 0.19, 0, 0.018);
    pen.disc(light(look, coat, 0.22), x - 0.07, y - 0.13, 0.07, 0.035, -0.5);
    pairSmall(pen, paint, x, y - 0.13, 0.22, paints[0], 0);
    pairSmall(pen, paint, x, y - 0.045, 0.3, paints[2 % paints.length], 3);
    pairSmall(pen, paint, x, y + 0.05, 0.24, paints[3 % paints.length], 8);
    pairSmall(pen, paint, x + 0.3, y - 0.27, 0.2, paints[1 % paints.length], 10, 0.3);
    pen.arc(look.pale, 0.014, x, y + 0.075, 0.05, 0.4, Math.PI - 0.4);
    pen.at(0.52, 0, 0.84, (p) => optician(p, paint, own, wall, { hip: [0, -0.46], neck: [-0.02, -0.78], hands: [[-0.25, -0.6], [-0.27, -0.66]], feet: [[-0.07, 0], [0.07, 0]], face: -1, mood: 'laugh' }, [null, (h) => {
      h.box(paints[0], -0.12, -0.03, 0.2, 0.05, 0.012, 0.012);
      pairSmall(h, paint, -0.02, -0.055, 0.15, paint.gold, 6);
    }]));
  },
  (pen, paint, own, wall) => { // Cannot decide: a tower of glasses on the head
    const { paints, wood, look, line } = paint;
    const wear = clothed(paint, own, wall);
    Object.assign(wear, { style: 7, hat: 'none' });
    pen.at(-0.32, 0, 0.8, (p) => drawPerson(p, wear, { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.17, -0.9], [0.17, -0.9]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'smile' }, { head: (h) => {
      for (let i = 0; i < 4; i++) pairSmall(h, paint, (i % 2) * 0.1 - 0.05, 0.04 - i * 0.46, 1.9 - i * 0.18, paints[i % paints.length], [0, 2, 3, 4][i], (i % 2 ? 0.1 : -0.08) * i * 0.5);
    } }));
    // Cabinet with drawers and a cat that sees well
    pen.box(wood, 0.02, -0.52, 0.66, 0.5, 0.015);
    for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) {
      pen.box(lerpColor(wood, look.pale, 0.16), 0.045 + i * 0.208, -0.49 + j * 0.155, 0.19, 0.13, 0.01, 0.01);
      pen.disc(paint.gold, 0.14 + i * 0.208, -0.425 + j * 0.155, 0.016);
    }
    const fur = lerpColor(line, look.pale, 0.3);
    pen.at(0.36, -0.52, 1, (c) => {
      c.limb(fur, [[-0.12, -0.03], [-0.25, 0.0], [-0.27, 0.12]], [0.03, 0.026, 0.02], 0.014);
      c.blob(fur, [[-0.14, 0.0], [-0.13, -0.15], [0.0, -0.24], [0.13, -0.15], [0.14, 0.0]], 0.016);
      for (const s of [-1, 1]) c.poly(fur, [[s * 0.02, -0.38], [s * 0.1, -0.46], [s * 0.115, -0.32]], 0.016);
      c.ball(fur, 0, -0.29, 0.12, 0.105, 0, 0.016);
      pairSmall(c, paint, 0, -0.3, 0.24, paints[2 % paints.length], 2);
      for (const s of [-1, 1]) c.disc(line, s * 0.06, -0.298, 0.012, 0.018);
      c.poly(look.pale, [[-0.012, -0.25], [0.012, -0.25], [0, -0.236]], 0);
    });
  },
  (pen, paint, own, wall, [a, b]) => { // A snail, a child, and a bust with a monocle
    const { look, line, paints, gold } = paint;
    const skin = lerpColor(look.pale, near(look, 90, 0.7), 0.3);
    pen.limb(skin, [[-0.66, -0.03], [-0.36, -0.045], [-0.14, -0.08], [-0.08, -0.32]], [0.02, 0.05, 0.065, 0.055], 0.018);
    pen.ball(a, -0.4, -0.25, 0.21, 0.2, 0, 0.018);
    pen.curve(deep(look, a, 0.45), 0.026, Array.from({ length: 18 }, (_, i) => polar(0.012 + i * 0.0095, i * 0.66 + 1, -0.4, -0.25)));
    for (const [dx, dy] of [[-0.05, -0.2], [0.08, -0.17]]) pen.limb(skin, [[-0.08, -0.33], [-0.08 + dx, -0.33 + dy]], [0.022, 0.018], 0.014);
    pairSmall(pen, paint, -0.065, -0.54, 0.31, b, 0, 0.18);
    for (const [x, y] of [[-0.138, -0.553], [0.012, -0.525]]) pen.disc(line, x, y, 0.016);
    pen.arc(line, 0.012, -0.05, -0.36, 0.04, 0.2, 1.8);
    const wear = clothed(paint, own, wall);
    Object.assign(wear, { child: true, style: 5, hat: 'none' });
    pen.at(0.24, 0, 0.62, (p) => drawPerson(p, wear, { hip: [0, -0.44], neck: [0, -0.74], hands: [[-0.28, -0.82], [0.24, -0.6]], feet: [[-0.06, 0], [0.09, 0]], face: -1, mood: 'laugh' }, { head: littleGlasses(paint, paints[1 % paints.length], false) }));
    // Bust on a column
    pen.box(lerpColor(look.pale, line, 0.12), 0.5, -0.34, 0.2, 0.34, 0.01);
    pen.box(lerpColor(look.pale, line, 0.06), 0.47, -0.38, 0.26, 0.05, 0.01);
    const stone = lerpColor(look.pale, line, 0.22);
    pen.blob(stone, [[0.48, -0.38], [0.52, -0.47], [0.57, -0.5], [0.63, -0.5], [0.68, -0.47], [0.72, -0.38]], 0.014);
    pen.ball(stone, 0.6, -0.61, 0.095, 0.115, 0, 0.014);
    pen.blob(lerpColor(stone, line, 0.2), [[0.5, -0.6], [0.51, -0.72], [0.6, -0.75], [0.69, -0.72], [0.7, -0.6], [0.66, -0.68], [0.55, -0.68]], 0.012);
    pairSmall(pen, paint, 0.6, -0.61, 0.24, gold, 9);
    pen.arc(line, 0.01, 0.6, -0.56, 0.03, 0.4, 2.7);
  },
];

// scheme-mode: semantic — bg for the shop and the pale street, foregrounds for frames and worlds
export const spectacleShopLenses: PatternGenerator = {
  name: 'spectacle-shop-lenses',
  displayName: 'Spectacle Shop Lenses',
  description:
    'In the shop window of an optician every pair of spectacles shows another world: the street upside down, a hundred years ago, under water, made of cheese, for bees or for giants, while a mole tries on one pair after another.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const frameSize = getParam(options, paramDefs, 'frameSize');
    const lensWorlds = getParam(options, paramDefs, 'lensWorlds');
    const shop = getParam(options, paramDefs, 'shop');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 78);
    const [slideX, slideY, firstWorld, firstFrame, firstScene, firstHue, worldStep] = rolls(forkRand(rand), 7);
    const pairAt = forkPlaces(rand);
    const homeAt = forkPlaces(rand);
    const sceneAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const reach = halfX + 0.1;
    const [across, down] = [1.86, 1.84];
    const [offX, offY] = [(slideX - 0.5) * across, 0.16 + (slideY - 0.5) * 0.36];
    const line = lerpColor(ink, pale, night ? 0.02 : 0.05);
    const paints = single ? [look.brights[1], look.brights[0], look.brights[2]] : look.brights.map((color) => vivid(look, color));
    const paint: Paint = {
      look,
      line,
      paints,
      cream: lerpColor(pale, near(look, 44, 0.85), single ? 0 : 0.2),
      gold: near(look, 46, 0.74),
      red: near(look, 5, 0.48),
      green: single ? toned(look, look.brights[0], 0.44) : near(look, 130, 0.46),
      wood: single ? toned(look, look.brights[0], 0.42) : lerpColor(near(look, 28, 0.42), ink, 0.08),
      water: single ? toned(look, look.brights[0], 0.68) : near(look, 205, 0.6),
      steel: lerpColor(ink, pale, 0.66),
    };
    const worlds = worldsOf(paint);
    const wStride = pick([1, 5, 7, 11], worldStep);
    const rows = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 1];

    for (let row = rows[0]; row <= rows[1]; row++) {
      // The window reaches from `top` to `sill`, the shop from there to `floor`
      const street = offY + row * down - 0.1;
      const [top, sill, floor] = [street - 0.88, street + 0.2, street + down - 0.88];
      if (top > halfY || floor < -halfY) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const hue = look.brights[wrap(row + Math.floor(firstHue * 7), look.brights.length)];
      const calm = night ? toned(look, lerpColor(bg, hue, 0.4), 0.2) : lerpColor(bg, hue, 0.1);
      const plain: World = {
        sky: calm,
        ground: night ? lerpColor(calm, pale, 0.1) : lerpColor(calm, ink, 0.12),
        wall: (color) => lerpColor(calm, color, night ? 0.2 : 0.22),
        top: (color) => lerpColor(calm, color, night ? 0.32 : 0.36),
        glass: lerpColor(calm, night ? paint.gold : pale, night ? 0.3 : 0.7),
        line: lerpColor(calm, line, night ? 0.5 : 0.36),
      };
      const step = 0.36;
      const homes = (from: number, to: number): Home[] => Array.from({ length: Math.max(0, Math.ceil((to - from) / step) + 2) }, (_, k) => {
        const i = Math.floor((from - shift) / step) + k;
        const [w, h, roof, tint, lit] = rolls(homeAt(row, i), 5);
        return { x: shift + i * step, w: 0.27 + w * 0.085, h: 0.44 + h * 0.24, roof: Math.floor(roof * 4), tint, lit };
      });
      const drawStreet = (p: Pen, world: World, from: number, to: number) => {
        p.flat(world.sky, from, -0.9, to - from, 1.05);
        const range = homes(from, to);
        if (world.houses !== 'none') for (const home of range) drawHome(p, world, home, paints);
        p.flat(world.ground, from, 0, to - from, 0.2);
      };
      pen.at(0, street, 1, (p) => {
        drawStreet(p, plain, -reach, reach);
        p.line(plain.line, 0.012, [-reach, 0], [reach, 0]);
      });

      // The shop below the window
      const wall = night ? toned(look, lerpColor(bg, hue, 0.5), 0.13) : lerpColor(bg, hue, single ? 0.24 : 0.34);
      const panel = night ? lerpColor(wall, pale, 0.07) : lerpColor(wall, hue, 0.14);
      pen.flat(wall, -reach, sill, reach * 2, floor - sill);
      const width0 = 0.31;
      for (let i = Math.floor((-halfX - shift) / width0) - 1; i * width0 + shift < halfX; i++) pen.box(panel, shift + i * width0 + 0.03, sill + 0.13, width0 - 0.06, 0.42, 0.02, 0);
      pen.flat(night ? lerpColor(wall, ink, 0.5) : lerpColor(wall, ink, 0.3), -reach, floor - 0.1, reach * 2, 0.12);
      pen.box(paint.wood, -reach, sill - 0.02, reach * 2, 0.07, 0, 0.012);
      pen.flat(light(look, paint.wood, 0.3), -reach, sill - 0.015, reach * 2, 0.014);
      // Beam over the window
      pen.box(paint.wood, -reach, top - 0.03, reach * 2, 0.075, 0, 0.012);

      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      for (let col = from; col <= to; col++) {
        const own = sceneAt(row, col);
        const [there, flip, a, b] = rolls(own, 4);
        const x = shift + (col + 0.5) * across;
        const people = forkRand(own);
        const colors = [pick(paints, a), distinct(pick(paints, a), [pick(paints, b), ...paints, paint.cream], 80)] as const;
        if (there < shop) {
          const scene = SCENES[wrap(col + row * 2 + Math.floor(firstScene * SCENES.length), SCENES.length)];
          pen.at(x, floor - 0.045, 0.98, (p) => scene(p, paint, people, wall, colors), 0, flip < 0.5);
        }
        else { // Nobody here: a low cabinet with cases
          for (const s of [-0.34, 0.34]) {
            pen.box(paint.wood, x + s - 0.3, floor - 0.42, 0.6, 0.38, 0.012);
            for (const [i, y] of [0, 1, 0, 1].entries()) pen.box(lerpColor(paint.wood, pale, 0.14), x + s - 0.27 + (i > 1 ? 0.28 : 0), floor - 0.39 + y * 0.165, 0.26, 0.145, 0.01, 0.01);
            for (const [i, y] of [0, 1, 0, 1].entries()) pen.disc(paint.gold, x + s - 0.14 + (i > 1 ? 0.28 : 0), floor - 0.32 + y * 0.165, 0.014);
          }
          for (const [i, dx] of [-0.5, -0.2, 0.18, 0.46].entries()) {
            pen.box(paints[wrap(i + col, paints.length)], x + dx - 0.1, floor - 0.49, 0.2, 0.07, 0.035);
            pen.line(line, 0.009, [x + dx - 0.09, floor - 0.455], [x + dx + 0.09, floor - 0.455]);
          }
          pairSmall(pen, paint, x + 0.01, floor - 0.52, 0.3, colors[1], Math.floor(a * 13), 0.1);
        }
        // Between the scenes: a stand with glasses for small customers
        const sx = shift + col * across;
        if (there < shop * 1.15) {
          pen.line(line, 0.05, [sx, floor - 0.06], [sx, floor - 0.56]);
          pen.line(paint.gold, 0.026, [sx, floor - 0.06], [sx, floor - 0.56]);
          pen.ball(paint.gold, sx, floor - 0.055, 0.12, 0.028, 0, 0.014);
          for (let j = 0; j < 3; j++) {
            pen.line(line, 0.026, [sx - 0.1, floor - 0.5 + j * 0.14], [sx + 0.1, floor - 0.5 + j * 0.14]);
            pairSmall(pen, paint, sx, floor - 0.475 + j * 0.14, 0.27, paints[wrap(j + col, paints.length)], j * 4 + wrap(col, 5) + 1);
          }
        }
      }

      // The spectacles
      for (let col = from - 1; col <= to + 1; col++) {
        const own = pairAt(row, col);
        const [dy, grow, there, there2, mixed, tint, second, kind, tilt] = rolls(own, 9);
        const serial = col + row * 3;
        const shape = FRAMES[wrap(serial * 4 + Math.floor(firstFrame * FRAMES.length), FRAMES.length)];
        const [x, y] = [shift + (col + 0.5) * across, street - 0.36 + (dy - 0.5) * 0.05];
        const r = 0.36 * frameSize * (0.97 + grow * 0.07);
        if (x + 1.1 < -halfX || x - 1.1 > halfX) continue;
        const color = pick(paints, tint);
        const trim = distinct(color, [pick(paints, second), paint.cream, ...paints], 90);
        const rim = Math.floor(kind * 4);
        const world = (k: number) => worlds[wrap(serial * wStride + k * 3 + Math.floor(firstWorld * worlds.length), worlds.length)];
        const lenses: Lens[] = shape.single
          ? [{ x: 0, y: 0, r: r * 1.04, mirror: false, shape }]
          : [-1, 1].map((s) => ({ x: s * (r * 1.02 + STRUT * 0.17), y: 0, r, mirror: s < 0, shape }));
        const edge = lenses[lenses.length - 1].x + r;
        pen.at(x, y, 1, (p) => {
          // Threads from the beam, a soft shadow on the pane
          for (const s of shape.single ? [0] : [-1, 1]) p.line(line, 0.009, [s * (edge - r * 0.3), top - y + 0.04], [s * (edge - r * 0.12), shape.single ? -r * 1.1 : -r * 0.6]);
          for (const lens of lenses) p.stroke(withAlpha(ink, night ? 0.5 : 0.2), 0.06, (c) => traceLens(c, { ...lens, x: lens.x + 0.035, y: 0.045 }));
          if (shape.single === 'handle') {
            p.limb(color, [[r * 0.7, r * 0.8], [r * 1.25, r * 1.5]], [0.03, 0.04], 0.02);
            p.ball(trim, r * 1.27, r * 1.53, 0.05, 0.05, 0, 0.018);
          }
          lenses.forEach((lens, k) => {
            const seen = there < lensWorlds || (k > 0 && there2 < lensWorlds * 0.5) ? world(mixed < 0.24 ? k : 0) : null;
            const extra = rolls(forkRand(own), 4);
            p.clip((c) => traceLens(c, lens), () => {
              const { ctx: c } = p;
              const [x0, x1] = [x + lens.x - r * 1.3, x + lens.x + r * 1.3];
              c.save();
              c.translate(-x, street - y);
              const q = p;
              if (!seen) {
                // Ordinary glasses: the same street, only larger and in strong colours
                c.translate(x + lens.x, 0);
                c.scale(1.25, 1.25);
                c.translate(-x - lens.x, 0);
                drawStreet(q, { ...plain, sky: lerpColor(paint.water, pale, 0.6), wall: (tone) => lerpColor(tone, pale, 0.3), top: (tone) => tone, glass: paint.cream, line, ground: lerpColor(paint.steel, pale, 0.2) }, x0, x1);
              } else {
                if (seen.houses === 'flip') {
                  c.translate(0, -0.72);
                  c.scale(1, -1);
                }
                if (seen.houses === 'tiny') {
                  q.flat(seen.sky, x0, -1.1, x1 - x0, 1.4);
                  q.stroke(paint.water, 0.05, (path) => {
                    path.moveTo(x0, -0.62);
                    path.bezierCurveTo(x + lens.x - 0.1, -0.7, x + lens.x, -0.2, x1, -0.3);
                  });
                  for (let j = 0; j < 6; j++) for (let i = 0; i < 7; i++) {
                    const [hx, hy] = [x0 + (i + (j % 2) * 0.5) * 0.14, -0.64 + j * 0.14];
                    const [skip, turn] = [wrap(i * 7 + j * 3, 5), wrap(i * 5 + j * 11, 7) / 7];
                    if (skip === 0) q.ball(paint.green, hx, hy - 0.03, 0.034, 0.034, 0, 0.008);
                    else q.at(hx, hy, 0.2, (h) => drawHome(h, seen, { x: 0, w: 0.4, h: 0.26, roof: skip % 2 ? 0 : 3, tint: turn, lit: 0.5 }, paints));
                  }
                } else if (seen.houses === 'none') {
                  q.flat(seen.sky, x0, -1.1, x1 - x0, 1.4);
                  q.at(x + lens.x, 0, 1, (z) => seen.behind?.(z, extra, k));
                  q.flat(seen.ground, x0, 0, x1 - x0, 0.3);
                } else {
                  q.flat(seen.sky, x0, -1.1, x1 - x0, 1.4);
                  q.at(x + lens.x, 0, 1, (z) => seen.behind?.(z, extra, k));
                  for (const home of homes(x0, x1)) drawHome(q, seen, home, paints);
                  q.form(seen.ground, (path) => path.rect(x0, 0, x1 - x0, 0.3), 0.01, seen.line);
                }
                q.at(x + lens.x, 0, 0.92, (z) => seen.before?.(z, extra, k));
              }
              c.restore();
              // Glint
              for (const [dx, w] of [[-0.62, 0.17], [-0.32, 0.06]]) p.poly(withAlpha(pale, 0.26), [[lens.x + dx * r, r * 1.2], [lens.x + (dx + w) * r, r * 1.2], [lens.x + (dx + w + 0.9) * r, -r * 1.2], [lens.x + (dx + 0.9) * r, -r * 1.2]], 0);
            });
          });
          // Bridge, hinges and chain
          if (!shape.single) {
            const y0 = -r * 0.18;
            const gap = STRUT * 0.17 + 0.03;
            for (const [w, tone] of [[0.082, line], [0.054, color]] as const) p.stroke(tone, w, (c) => {
              c.moveTo(-gap, y0 + 0.03);
              c.quadraticCurveTo(0, y0 - 0.075, gap, y0 + 0.03);
            });
            for (const s of [-1, 1]) p.poly(color, [[s * (edge - 0.01), -r * 0.5], [s * (edge + 0.11), -r * 0.58], [s * (edge + 0.12), -r * 0.4], [s * (edge - 0.01), -r * 0.24]], 0.02);
          } else if (shape.single === 'chain') {
            for (const [w, tone] of [[0.03, line], [0.014, paint.gold]] as const) {
              ctx.setLineDash([0.018, 0.034]);
              p.stroke(tone, w, (c) => {
                c.moveTo(r * 1.15, r * 0.4);
                c.bezierCurveTo(r * 1.7, r * 1.3, r * 2.2, -r * 0.2, r * 1.9, r * 1.2);
              });
              ctx.setLineDash([]);
            }
          }
          for (const lens of lenses) drawRim(p, paint, lens, color, trim, rim);
        }, (tilt - 0.5) * 0.09);
      }
    }
    ctx.restore();
  },
};
