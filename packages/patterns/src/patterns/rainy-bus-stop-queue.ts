import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'queueSize', label: 'Queue Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'rain', label: 'Rain', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'patience', label: 'Patience', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top' | 'swim' | 'sou';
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
  /** 0 plain, 1 stripes, 2 dots, 3 a band, 4 diamonds, 5 checks, 6 stripes along the body, 7 flowers */
  cloth: number;
  legs: 'trousers' | 'shorts' | 'skirt' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
  /** Grey hair and a few lines */
  old?: boolean;
  /** Rims of tinted glasses */
  glasses?: string;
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
    cloth: Math.floor(own[9] * 8),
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
function drawHead(pen: Pen, { skin, hair, style, hat, hatColor, old, glasses }: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor' | 'old' | 'glasses'>, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawHead(other, { skin, hair, style, hat, hatColor, old, glasses }, 1, mood), 0, true);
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
  if (old && pen.pixel > 9) for (const side of front ? [-1, 1] : [-1]) pen.arc(withAlpha(feature, 0.55), 0.06, front ? side * 0.62 : 0.1, 0.12, 0.2, side < 0 ? Math.PI * 0.8 : -Math.PI * 0.2, side < 0 ? Math.PI * 1.2 : Math.PI * 0.2);
  if (glasses) {
    for (const side of [-1, 1]) {
      pen.disc(withAlpha(glasses, 0.35), cx + side * (gap + 0.03), 0.02, 0.25, 0.24);
      pen.arc(glasses, 0.085, cx + side * (gap + 0.03), 0.02, 0.25, 0, TAU);
    }
    if (!front) pen.line(glasses, 0.08, [cx - gap - 0.26, 0], [-0.3, 0.02]);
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
  else if (hat === 'swim') {
    pen.form(color, dome(-0.22, -1.62));
    for (const [x, y] of [[-0.6, -0.72], [0, -0.98], [0.6, -0.72]]) {
      for (let i = 0; i < 5; i++) pen.disc(light(look, color, 0.65), ...polar(0.16, (i / 5) * TAU, x, y), 0.13);
      pen.disc(deep(look, color, 0.4), x, y, 0.09);
    }
  } else if (hat === 'sou') {
    pen.ball(color, front ? 0 : -0.24, -0.42, 1.42, 0.34, front ? 0 : -0.24);
    pen.form(color, dome(-0.42, -1.6));
  } else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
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
    if (cloth === 5) {
      for (const a of [0.2, 0.5, 0.8]) pen.line(trim, 0.024, at(a, -0.2), at(a, 0.2));
      for (const b of [-0.06, 0, 0.06]) pen.line(trim, 0.012, at(0, b), at(1.1, b));
    }
    if (cloth === 6) for (const b of [-0.09, -0.045, 0, 0.045, 0.09]) pen.line(trim, 0.017, at(0, b), at(1.2, b));
    if (cloth === 7) for (let i = 0; i < 8; i++) {
      const [x, y] = at(0.18 + Math.floor(i / 2) * 0.24, (i % 2 ? 0.045 : -0.045) + (Math.floor(i / 2) % 2) * 0.03);
      for (let k = 0; k < 4; k++) pen.disc(trim, ...polar(0.012, k * 1.57 + i, x, y), 0.0115);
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

/** The middle of the picture is the origin, and one unit is `share` of its short side. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, 0.012), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

// ── Umbrellas and what else keeps the rain off ─────────

const DESIGNS = 12;

/** An umbrella from the side. The hand holds it at (0, 0), the canopy is `high` above. */
function drawUmbrella(pen: Pen, color: string, trim: string, design: number, high = 0.5, r = 0.38) {
  const { look, pixel } = pen;
  const wood = distinct(color, [lerpColor(near(look, 28, 0.36), look.ink, 0.1), look.pale], 60);
  pen.stroke(wood, 0.02, (c) => {
    c.moveTo(0, -high - r * 0.7);
    c.lineTo(0, 0.05);
    c.quadraticCurveTo(0, 0.1, 0.04, 0.1);
    c.quadraticCurveTo(0.075, 0.1, 0.075, 0.05);
  });
  pen.at(0, -high, r, (p) => {
    const dome = (c: Ctx) => {
      c.moveTo(-1, 0);
      c.bezierCurveTo(-0.92, -1.12, 0.92, -1.12, 1, 0);
      for (let i = 0; i < 5; i++) c.quadraticCurveTo(0.8 - i * 0.4, -0.2, 0.6 - i * 0.4, 0);
      c.closePath();
    };
    if (design === 8) for (const s of [-1, 1]) p.poly(color, [[s * 0.42, -0.72], [s * 0.72, -1.18], [s * 0.82, -0.44]]);
    if (design === 9) for (const s of [-1, 1]) {
      p.ball(color, s * 0.42, -0.86, 0.24);
      p.disc(look.pale, s * 0.42, -0.9, 0.14);
      p.disc(look.ink, s * 0.42, -0.9, 0.08);
    }
    p.line(wood, 0.05, [0, -0.8], [0, -1.02]);
    p.form(color, dome);
    p.clip(dome, () => {
      const rib = (x: number): Dot => [x, 0.05];
      if (design === 0) for (const x of [-0.8, 0, 0.8]) p.form(trim, (c) => {
        c.moveTo(0, -0.9);
        c.quadraticCurveTo(x - 0.25, -0.7, ...rib(x - 0.2));
        c.lineTo(...rib(x + 0.2));
        c.quadraticCurveTo(x + 0.25, -0.7, 0, -0.9);
      }, 0);
      if (design === 1 || design === 9) for (let j = 0; j < 4; j++) for (let i = -4; i < 5; i++) p.disc(trim, i * 0.32 + (j % 2) * 0.16, -0.78 + j * 0.22, 0.075);
      if (design === 2) for (const y of [-0.66, -0.4, -0.14]) p.curve(trim, 0.12, [[-1.1, y + 0.22], [0, y - 0.04], [1.1, y + 0.22]]);
      if (design === 3) for (const [x, y] of [[-0.62, -0.24], [-0.24, -0.56], [0.2, -0.28], [0.6, -0.42], [-0.16, -0.12], [0.32, -0.7]]) {
        for (let k = 0; k < 5; k++) p.disc(trim, ...polar(0.095, k * 1.257, x, y), 0.07);
        p.disc(color, x, y, 0.05);
      }
      if (design === 4) for (let j = 0; j < 5; j++) for (let i = -6; i < 7; i++) if (wrap(i + j, 2)) p.flat(trim, i * 0.2 - 0.1, -0.9 + j * 0.2, 0.2, 0.2);
      if (design === 5) for (const y of [-0.62, -0.32]) p.line(trim, 0.09, ...Array.from({ length: 13 }, (_, i): Dot => [-1.2 + i * 0.2, y + (i % 2) * 0.17]));
      if (design === 6) {
        // Half a lemon
        p.form(light(look, color, 0.75), (c) => c.ellipse(0, 0.06, 0.86, 0.76, 0, Math.PI, TAU), 0);
        for (let k = 0; k < 5; k++) p.form(trim, (c) => {
          c.moveTo(...polar(0.1, Math.PI * (1.1 + k * 0.2), 0, 0));
          c.arc(0, 0.04, 0.7, Math.PI * (1.025 + k * 0.2), Math.PI * (1.175 + k * 0.2));
          c.closePath();
        }, 0);
      }
      if (design === 7) {
        // A ladybird
        p.line(trim, 0.05, [0, -1], [0, 0.1]);
        for (const [x, y] of [[-0.56, -0.24], [-0.3, -0.58], [0.3, -0.58], [0.56, -0.24], [-0.22, -0.22], [0.22, -0.22]]) p.disc(trim, x, y, 0.1);
      }
      if (design === 8) {
        for (const s of [-1, 1]) p.arc(trim, 0.05, s * 0.32, -0.42, 0.11, Math.PI, TAU);
        p.disc(trim, 0, -0.3, 0.06, 0.045);
        for (const s of [-1, 1]) for (const k of [-1, 1]) p.line(trim, 0.03, [s * 0.4, -0.24 + k * 0.03], [s * 0.72, -0.24 + k * 0.08]);
      }
      if (design === 10) for (let j = 0; j < 4; j++) for (let i = -4; i < 5; i++) p.arc(trim, 0.05, i * 0.3 + (j % 2) * 0.15, -0.6 + j * 0.2, 0.14, Math.PI, TAU);
      if (design === 11) for (let i = -8; i < 9; i++) p.line(trim, 0.07, [i * 0.22, -1], [i * 0.22 + 0.4, 0.1]);
      if (pixel * r > 26) for (const x of [-0.6, -0.2, 0.2, 0.6]) p.curve(withAlpha(look.ink, 0.35), 0.025, [[0, -0.86], [x * 0.78, -0.5], [x, 0.02]]);
      p.form(withAlpha(look.ink, 0.13), (c) => {
        c.moveTo(0.1, -1);
        c.quadraticCurveTo(0.6, -0.6, 0.5, 0.1);
        c.lineTo(1.1, 0.1);
        c.lineTo(1.1, -1);
        c.closePath();
      }, 0);
    });
  }, 0, false, 0.04);
  // Drops that jump off
  if (pixel > 45) for (const [x, y, turn] of [[-0.3, -0.72, -0.7], [-0.1, -0.86, -0.2], [0.14, -0.86, 0.3], [0.32, -0.7, 0.8]]) pen.line(withAlpha(look.pale, 0.9), 0.012, [x * (r / 0.38), -high + (y + 0.5) * (r / 0.38) * 0.98], [x * (r / 0.38) + Math.sin(turn) * 0.05, -high + (y + 0.5) * (r / 0.38) - Math.cos(turn) * 0.05]);
}

// ── The queue ─────────

interface Place {
  pen: Pen;
  look: Look;
  line: string;
  colors: readonly string[];
  brass: string;
  patience: number;
  wear: (k: number, behind?: string) => Wear;
  /** A colour that stands out from another one */
  tone: (k: number, from: string) => string;
  /** From 0 to 1, the same for the same place */
  roll: (k: number) => number;
}

const STAND: readonly Pose[] = [
  { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.13, -0.47], [0.13, -0.62]], feet: [[-0.06, 0], [0.06, 0]], arms: [1, -1], face: 0, mood: 'smile' },
  { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.08, -0.44], [0.16, -0.62]], feet: [[-0.06, 0], [0.07, 0]], arms: [1, 1], face: 1, mood: 'shut' },
  { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.12, -0.46], [0.13, -0.62]], feet: [[-0.07, 0], [0.05, 0]], arms: [1, -1], face: -1, mood: 'smile' },
];
/** Leans out and looks for the bus, stamps, looks at the wrist */
const WAIT: readonly Pose[] = [
  { hip: [-0.04, -0.46], neck: [0.09, -0.75], hands: [[-0.2, -0.5], [0.18, -0.6]], feet: [[-0.06, 0], [0.07, 0]], arms: [1, 1], face: 1, mood: 'open' },
  { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.56], [0.13, -0.62]], feet: [[-0.1, 0], [0.12, -0.1]], arms: [1, -1], legs: [1, -1], face: 0, nod: -0.24, mood: 'open' },
  { hip: [-0.03, -0.46], neck: [-0.08, -0.77], hands: [[-0.36, -0.86], [0.12, -0.62]], feet: [[-0.09, 0], [0.09, 0]], arms: [1, -1], face: -1, mood: 'open' },
];

const under = (place: Place, k: number, x = 0, extra?: Partial<Wear>) => {
  const { pen, patience, wear, tone, roll } = place;
  const own = { ...wear(k), ...extra };
  const calm = roll(k + 1) < patience;
  const pose = pick(calm ? STAND : WAIT, roll(k + 2));
  const small = own.child ? 0.72 : 1;
  const color = tone(k, own.top);
  const design = Math.floor(roll(k + 3) * DESIGNS);
  pen.at(x, 0, small, (p) => drawPerson(p, own, pose, { held: [null, (h) => drawUmbrella(h, color, distinct(color, [place.look.pale, tone(k + 5, color), place.look.ink], 95), design, 0.42 + (own.hat === 'none' ? 0 : 0.03), 0.36)] }));
};

const hound = (pen: Pen, fur: string, ear: string) => {
  const { look } = pen;
  pen.limb(fur, [[-0.13, -0.08], [-0.2, -0.16], [-0.18, -0.24]], [0.02, 0.018, 0.01]);
  pen.blob(fur, [[-0.13, 0], [-0.14, -0.12], [0, -0.26], [0.1, -0.24], [0.12, 0]]);
  pen.ball(fur, 0.09, -0.29, 0.085, 0.075);
  pen.ball(fur, 0.17, -0.26, 0.055, 0.04);
  pen.ball(ear, 0.02, -0.27, 0.032, 0.07, 0.2);
  pen.disc(look.ink, 0.21, -0.275, 0.018);
  pen.disc(look.ink, 0.11, -0.31, 0.012);
};

interface Turn {
  wide: number;
  draw: (place: Place) => void;
}

const QUEUE: readonly Turn[] = [
  { wide: 0.6, draw: (place) => under(place, 0) },
  { // The tuba keeps two people dry
    wide: 1,
    draw: (place) => {
      const { pen, look, brass, wear } = place;
      const shade = deep(look, brass, 0.35);
      drawPerson(pen, wear(0), { hip: [-0.2, -0.46], neck: [-0.2, -0.78], hands: [[-0.34, -0.5], [-0.02, -1.02]], feet: [[-0.27, 0], [-0.13, 0]], arms: [1, -1], face: 0, mood: 'smile' });
      drawPerson(pen, wear(20), { hip: [0.22, -0.46], neck: [0.22, -0.78], hands: [[0.03, -1.02], [0.36, -0.52]], feet: [[0.15, 0], [0.29, 0]], arms: [1, -1], face: 0, mood: 'laugh' });
      pen.at(0, -0.12, 1, (horn) => {
        horn.limb(brass, [[0, -0.86], [0, -1.18]], [0.03, 0.06]);
        horn.form(brass, (c) => {
          c.moveTo(-0.56, -1);
          c.quadraticCurveTo(-0.16, -1.08, -0.09, -1.3);
          c.lineTo(0.09, -1.3);
          c.quadraticCurveTo(0.16, -1.08, 0.56, -1);
          c.quadraticCurveTo(0, -0.93, -0.56, -1);
        });
        horn.stroke(light(look, brass, 0.6), 0.02, (c) => {
          c.moveTo(-0.4, -1.02);
          c.quadraticCurveTo(-0.14, -1.09, -0.06, -1.24);
        });
        horn.stroke(shade, 0.09, (c) => c.ellipse(0.04, -1.36, 0.17, 0.09, 0, 0, TAU));
        horn.stroke(brass, 0.062, (c) => c.ellipse(0.04, -1.36, 0.17, 0.09, 0, 0, TAU));
        for (const x of [-0.04, 0.03, 0.1]) horn.box(light(look, brass, 0.4), x, -1.47, 0.04, 0.11, 0.01);
      });
    },
  },
  { wide: 0.6, draw: (place) => under(place, 0) },
  { // The newspaper, the man, and the dog under the man
    wide: 0.62,
    draw: (place) => {
      const { pen, look, wear, tone } = place;
      const own = wear(0);
      Object.assign(own, { legs: 'trousers', hat: 'none', style: 6 });
      const fur = lerpColor(near(look, 30, 0.6), look.pale, 0.2);
      drawPerson(pen, own, { hip: [0, -0.48], neck: [0, -0.8], hands: [[-0.2, -1.06], [0.2, -1.06]], feet: [[-0.17, 0], [0.17, 0]], arms: [1, -1], legs: [1, -1], face: 0, mood: 'open' });
      pen.at(-0.02, 0, 0.95, (p) => hound(p, fur, lerpColor(tone(3, fur), look.ink, 0.3)));
      pen.poly(look.pale, [[-0.36, -1.0], [0, -1.17], [0.36, -1.0], [0.36, -1.05], [0, -1.24], [-0.36, -1.05]]);
      for (const s of [-1, 1]) {
        pen.poly(s < 0 ? look.pale : lerpColor(look.pale, look.ink, 0.12), [[0, -1.24], [s * 0.38, -1.04], [s * 0.35, -1.0], [0, -1.17]]);
        for (const k of [0.2, 0.4, 0.6, 0.8]) pen.line(lerpColor(look.pale, look.ink, 0.5), 0.011, [s * 0.38 * k, -1.24 + 0.2 * k + 0.02], [s * 0.37 * k, -1.24 + 0.2 * k + 0.052]);
      }
    },
  },
  { wide: 0.56, draw: (place) => under(place, 0, 0, { child: true }) },
  { // The frog likes it
    wide: 0.7,
    draw: (place) => {
      const { pen, look, tone } = place;
      const skin = near(look, 125, 0.5);
      const pants = tone(1, skin);
      pen.ball(withAlpha(look.pale, 0.5), 0, 0.03, 0.34, 0.05, 0, 0.008);
      for (const s of [-1, 1]) {
        pen.limb(skin, [[s * 0.1, -0.24], [s * 0.26, -0.2], [s * 0.18, 0]], [0.07, 0.06, 0.03]);
        pen.ball(skin, s * 0.22, 0.01, 0.09, 0.028);
        pen.limb(skin, [[s * 0.12, -0.5], [s * 0.3, -0.64], [s * 0.3, -0.84]], [0.05, 0.038, 0.028]);
        for (const k of [-1, 0, 1]) pen.limb(skin, [[s * 0.3, -0.84], [s * 0.3 + k * 0.045, -0.92]], [0.018, 0.016]);
      }
      pen.blob(skin, [[-0.16, -0.5], [0.16, -0.5], [0.2, -0.24], [0, -0.14], [-0.2, -0.24]]);
      pen.disc(light(look, skin, 0.65), 0, -0.36, 0.11, 0.13);
      pen.poly(pants, [[-0.19, -0.3], [0.19, -0.3], [0.2, -0.17], [0, -0.1], [-0.2, -0.17]]);
      for (const s of [-1, 1]) pen.ball(skin, s * 0.12, -0.78, 0.075);
      pen.ball(skin, 0, -0.64, 0.23, 0.17);
      for (const s of [-1, 1]) {
        pen.arc(look.ink, 0.02, s * 0.12, -0.77, 0.035, Math.PI, TAU);
        pen.disc(lerpColor(skin, near(look, 8, 0.6), 0.5), s * 0.16, -0.62, 0.035, 0.025);
      }
      pen.stroke(look.ink, 0.02, (c) => {
        c.moveTo(-0.13, -0.62);
        c.quadraticCurveTo(0, -0.5, 0.13, -0.62);
      });
    },
  },
  { // A family in one wide coat
    wide: 1.24,
    draw: (place) => {
      const { pen, look, wear, tone } = place;
      const people = [0, 20, 40, 60].map((k) => wear(k));
      const coat = tone(7, people[0].skin);
      const trim = distinct(coat, [look.pale, tone(8, coat), look.ink], 100);
      const heads: [number, number, number][] = [[-0.34, -0.92, 0.106], [0.02, -1.0, 0.106], [0.35, -0.86, 0.11]];
      for (const x of [-0.42, -0.28, -0.06, 0.08, 0.3, 0.44]) pen.limb(x < -0.1 ? people[0].low : x < 0.2 ? people[1].low : people[2].low, [[x, -0.3], [x, -0.04]], [0.045, 0.036]);
      for (const x of [-0.42, -0.28, -0.06, 0.08, 0.3, 0.44]) pen.box(look.ink, x - 0.05, -0.05, 0.11, 0.055, [0.03, 0.04, 0.01, 0.01]);
      const shape = (c: Ctx) => traceSmooth(c, [[-0.46, -0.76], [-0.34, -0.84], [-0.16, -0.8], [0.02, -0.9], [0.18, -0.78], [0.35, -0.8], [0.46, -0.72], [0.58, -0.3], [0.58, -0.17], [0, -0.13], [-0.58, -0.17], [-0.58, -0.3]]);
      pen.form(coat, shape);
      pen.clip(shape, () => {
        for (let i = -5; i < 6; i++) pen.line(trim, 0.022, [i * 0.12, -1], [i * 0.135, 0]);
        for (const y of [-0.7, -0.54, -0.38, -0.22]) pen.line(trim, 0.022, [-0.7, y], [0.7, y]);
        pen.line(deep(look, coat, 0.6), 0.014, [0.02, -0.92], [0.02, 0]);
      });
      for (const y of [-0.74, -0.3]) pen.ball(look.pale, 0.07, y, 0.026);
      people.slice(0, 3).forEach((own, i) => {
        const [x, y, r] = heads[i];
        own.hat = pick(['sou', 'none', 'bobble', 'cap'] as const, (i * 0.31 + place.roll(9)) % 1);
        pen.at(x, y, r, (h) => drawHead(h, own, 0, i === 1 ? 'smile' : 'shut'), 0, false, 0.13);
      });
      pen.ball(deep(look, coat, 0.7), 0.04, -0.5, 0.13, 0.14);
      pen.at(0.04, -0.49, 0.1, (h) => drawHead(h, { ...people[3], hat: 'none', style: 2 }, 0, 'laugh'), 0, false, 0.13);
    },
  },
  { wide: 0.6, draw: (place) => under(place, 0) },
  { // One umbrella for two
    wide: 0.74,
    draw: (place) => {
      const { pen, look, wear, tone, roll } = place;
      drawPerson(pen, wear(0), { hip: [-0.14, -0.46], neck: [-0.12, -0.78], hands: [[-0.24, -0.48], [0.02, -0.66]], feet: [[-0.2, 0], [-0.08, 0]], arms: [1, -1], face: 1, mood: 'shut' });
      const other = wear(20);
      const color = tone(4, other.top);
      drawPerson(pen, other, { hip: [0.16, -0.45], neck: [0.13, -0.76], hands: [[0.0, -0.62], [0.27, -0.46]], feet: [[0.1, 0], [0.22, 0]], arms: [1, -1], face: -1, mood: 'shut' }, { held: [(h) => drawUmbrella(h, color, distinct(color, [look.pale, look.ink], 95), Math.floor(roll(5) * DESIGNS), 0.48, 0.5), null] });
    },
  },
  { // A leaf does it too
    wide: 0.56,
    draw: (place) => {
      const { pen, look, wear } = place;
      const own = wear(0);
      own.child = true;
      const green = near(look, 130, 0.5);
      pen.at(0, 0, 0.8, (p) => drawPerson(p, own, { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.48], [0.16, -0.64]], feet: [[-0.07, 0], [0.07, 0]], arms: [1, -1], face: 0, mood: 'laugh' }, { held: [null, (h) => {
        h.limb(green, [[0.02, 0.12], [0.03, -0.2], [-0.06, -0.52]], [0.014, 0.016, 0.02]);
        const leaf = (c: Ctx) => traceSmooth(c, [[-0.06, -0.5], [0.24, -0.4], [0.42, -0.42], [0.3, -0.62], [-0.04, -0.72], [-0.36, -0.6], [-0.5, -0.36], [-0.28, -0.42]]);
        h.form(green, leaf);
        for (const [x, y] of [[0.36, -0.44], [0.18, -0.66], [-0.2, -0.66], [-0.42, -0.42]]) h.line(light(look, green, 0.5), 0.02, [-0.05, -0.52], [x, y]);
      }] }));
    },
  },
  { // Turned inside out
    wide: 0.66,
    draw: (place) => {
      const { pen, look, wear, tone } = place;
      const own = wear(0);
      const color = tone(2, own.top);
      drawPerson(pen, own, { hip: [-0.04, -0.45], neck: [-0.1, -0.76], hands: [[0.1, -0.7], [0.15, -0.76]], feet: [[-0.14, 0], [0.12, 0]], arms: [-1, -1], legs: [1, -1], face: 1, mood: 'open' }, { held: [null, (h) => h.at(0, 0, 1, (p) => {
        p.line(deep(look, color, 0.6), 0.02, [0, 0.12], [0, -0.32]);
        p.form(color, (c) => {
          c.moveTo(0, -0.28);
          c.bezierCurveTo(-0.24, -0.32, -0.32, -0.5, -0.32, -0.66);
          for (let i = 0; i < 4; i++) c.quadraticCurveTo(-0.24 + i * 0.16, -0.56, -0.16 + i * 0.16, -0.66 + (i % 2) * 0.03);
          c.bezierCurveTo(0.32, -0.5, 0.24, -0.32, 0, -0.28);
        });
        for (const x of [-0.16, 0, 0.16]) p.line(light(look, color, 0.6), 0.016, [0, -0.29], [x, -0.63]);
      }, 0.3)] });
    },
  },
  { // The shelter has one dry place, and somebody sleeps there
    wide: 1.34,
    draw: (place) => {
      const { pen, look, line, wear, tone } = place;
      const own = wear(0);
      const paint = tone(1, look.pale);
      const steel = deep(look, paint, 0.25);
      pen.form(withAlpha(look.pale, 0.35), (c) => c.rect(-0.56, -1.06, 1.12, 0.94), 0.014, steel);
      for (const x of [-0.19, 0.18]) pen.line(steel, 0.02, [x, -1.06], [x, -0.12]);
      pen.line(withAlpha(look.pale, 0.7), 0.03, [-0.46, -0.7], [-0.28, -0.96]);
      pen.box(deep(look, near(look, 28, 0.44), 0.1), -0.5, -0.34, 0.86, 0.06, 0.015);
      for (const x of [-0.42, 0.26]) pen.box(steel, x, -0.28, 0.04, 0.28, 0.01);
      drawPerson(pen, own, { hip: [-0.2, -0.36], neck: [-0.24, -0.68], hands: [[-0.12, -0.42], [-0.06, -0.44]], feet: [[-0.02, 0], [0.06, 0]], arms: [1, 1], legs: [-1, -1], face: 1, nod: 0.34, mood: 'sleep' });
      const bag = tone(4, own.low);
      pen.box(bag, 0.06, -0.5, 0.24, 0.16, 0.03);
      pen.arc(deep(look, bag, 0.4), 0.018, 0.18, -0.5, 0.05, Math.PI, TAU);
      for (const x of [-0.58, 0.54]) pen.box(steel, x, -1.1, 0.045, 1.12, 0.01);
      pen.form(paint, (c) => {
        c.moveTo(-0.68, -1.08);
        c.quadraticCurveTo(0, -1.36, 0.68, -1.08);
        c.lineTo(0.68, -1.02);
        c.quadraticCurveTo(0, -1.28, -0.68, -1.02);
        c.closePath();
      }, pen.rim, line);
    },
  },
  { // Suitcase, pot on the head
    wide: 0.62,
    draw: (place) => {
      const { pen, look, wear, tone } = place;
      const own = wear(0);
      Object.assign(own, { hat: 'none', legs: 'trousers' });
      const case_ = tone(6, own.low);
      pen.box(case_, -0.24, -0.28, 0.4, 0.28, 0.03);
      for (const x of [-0.16, 0.06]) pen.flat(distinct(case_, [look.pale, look.ink], 90), x, -0.28, 0.035, 0.28);
      const metal = lerpColor(look.ink, look.pale, 0.62);
      drawPerson(pen, own, { hip: [-0.04, -0.34], neck: [-0.03, -0.65], hands: [[0.1, -0.5], [0.12, -0.46]], feet: [[0.14, 0], [0.24, 0]], arms: [1, 1], legs: [-1, -1], face: 1, nod: 0.1, mood: 'sleep' }, { head: (h) => {
        h.box(metal, -1.15, -1.75, 2.3, 1.35, [0.16, 0.16, 0.05, 0.05]);
        h.box(deep(look, metal, 0.2), -1.25, -0.62, 2.5, 0.2, 0.08);
        h.box(look.ink, 1.2, -1.2, 1.1, 0.22, 0.1);
        h.line(light(look, metal, 0.7), 0.14, [-0.8, -1.5], [-0.8, -0.85]);
      } });
    },
  },
];

function drawBus(pen: Pen, color: string, trim: string, line: string, glow: string) {
  const { look } = pen;
  const wide = 2.5;
  pen.form(color, (c) => c.roundRect(-wide / 2, -0.86, wide, 0.74, [0.16, 0.08, 0.05, 0.05]), 0.02, line);
  pen.flat(trim, -wide / 2 + 0.01, -0.36, wide - 0.02, 0.07);
  pen.flat(light(look, color, 0.4), -wide / 2 + 0.12, -0.84, wide - 0.2, 0.035);
  for (let i = 0; i < 6; i++) {
    const x = -wide / 2 + 0.09 + i * 0.395;
    pen.form(glow, (c) => c.roundRect(x, -0.75, 0.34, 0.32, 0.04), 0.014, line);
    // Nobody on the seats
    if (i) pen.box(lerpColor(trim, glow, 0.35), x + 0.09, -0.6, 0.15, 0.165, [0.04, 0.04, 0, 0], 0.01);
    else pen.arc(line, 0.016, x + 0.1, -0.5, 0.05, 0, TAU);
  }
  for (const x of [-0.78, 0.72]) {
    pen.ball(look.ink, x, -0.12, 0.16);
    pen.disc(lerpColor(look.ink, look.pale, 0.6), x, -0.12, 0.075);
  }
  pen.ball(glow, -wide / 2 + 0.04, -0.24, 0.045, 0.06);
  pen.form(withAlpha(glow, 0.3), (c) => {
    c.moveTo(-wide / 2, -0.28);
    c.lineTo(-wide / 2 - 0.6, -0.36);
    c.lineTo(-wide / 2 - 0.6, 0.02);
    c.closePath();
  }, 0);
}

// scheme-mode: semantic — bg and ink for the wet street, foregrounds for umbrellas, coats and buses
export const rainyBusStopQueue: PatternGenerator = {
  name: 'rainy-bus-stop-queue',
  displayName: 'Rainy Bus Stop Queue',
  description:
    'Rain, and the bus does not come: a long queue under patterned umbrellas, a tuba that keeps two people dry, a man under a newspaper with a dog under the man, a family in one wide coat, a happy frog, and an empty bus the other way.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const queueSize = getParam(options, paramDefs, 'queueSize');
    const rain = getParam(options, paramDefs, 'rain');
    const patience = getParam(options, paramDefs, 'patience');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, firstTurn, firstHue] = rolls(forkRand(rand), 4);
    const personAt = forkPlaces(rand);
    const streetAt = forkPlaces(rand);
    const dropAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.315 * queueSize, 66);

    const colors = look.single ? [...look.brights, toned(look, look.brights[0], 0.9)] : look.brights.map((color) => toned(look, color, 0.54));
    const line = lerpColor(ink, colors[0], 0.06);
    const down = 1.62;
    const offY = 0.72 + (slideY - 0.5) * 0.3;
    const glow = lerpColor(near(look, 46, 0.86), pale, 0.45);
    const full = QUEUE.reduce((sum, { wide }) => sum + wide, 0);

    for (let row = Math.floor((-halfY - offY) / down); row * down + offY < halfY + 1.5; row++) {
      const ground = offY + row * down;
      const top = ground + 0.36 - down;
      const hue = colors[wrap(row + Math.floor(firstHue * 7), colors.length)];
      const cool = look.single ? colors[0] : near(look, 212, 0.4);
      const sky = night ? toned(look, lerpColor(bg, cool, 0.45), 0.16) : lerpColor(lerpColor(bg, cool, look.single ? 0.24 : 0.36), hue, look.single ? 0 : 0.12);
      const wet = night ? lerpColor(ink, cool, 0.35) : lerpColor(sky, ink, 0.4);
      const slide = slideX * full + row * 2.9;
      pen.flat(sky, -halfX, top, halfX * 2, down);

      // Houses in the mist
      const far = lerpColor(sky, night ? pale : ink, 0.12);
      for (let i = Math.floor((-halfX - slideX) / 0.62) - 1; i * 0.62 + slideX < halfX; i++) {
        const [h, w, lit] = rolls(streetAt(row, i), 3);
        const x = i * 0.62 + slideX;
        const high = 0.86 + h * 0.36;
        pen.flat(far, x, ground - high, 0.6, high);
        if (w < 0.5) pen.facet(far, [x - 0.03, ground - high], [x + 0.3, ground - high - 0.2], [x + 0.63, ground - high]);
        for (let k = 0; k < 4; k++) pen.flat(lit * 4 > k && lit * 4 < k + 1.4 ? lerpColor(sky, glow, 0.75) : lerpColor(sky, far, 0.3), x + 0.1 + (k % 2) * 0.25, ground - high + 0.12 + Math.floor(k / 2) * 0.3, 0.14, 0.18, 0.01);
      }
      pen.flat(lerpColor(wet, ink, 0.2), -halfX, ground - 0.28, halfX * 2, 0.14);

      // Rain behind the people
      const lean = 0.2;
      const shower = (layer: number, color: string, wide: number, share: number) => {
        const cell = 0.3;
        for (let j = Math.floor(top / cell) - 1; j * cell < top + down; j++) for (let i = Math.floor(-halfX / cell) - 1; i * cell < halfX + cell; i++) {
          const [x, y, there, long] = rolls(dropAt(row, i, j, layer), 4);
          const [px, py] = [(i + x) * cell, (j + y) * cell];
          if (there > rain * share || py < top - 0.05 || py > ground + 0.16) continue;
          const size = 0.14 + long * 0.16;
          pen.line(color, wide, [px, py], [px - lean * size, py + size]);
        }
      };
      shower(0, withAlpha(night ? lerpColor(sky, pale, 0.6) : pale, 0.8), 0.016, 1);

      // The bus goes the other way
      const between_ = 5.6;
      for (let i = Math.floor((-halfX - slide) / between_) - 1; i * between_ + slide < halfX + 2; i++) {
        const [dx, tint] = rolls(streetAt(row, i, 3), 2);
        const paint = colors[wrap(Math.floor(tint * colors.length) + i, colors.length)];
        pen.at(slide + (i + dx * 0.3) * between_, ground - 0.16, 1.02, (p) => drawBus(p, paint, distinct(paint, [pale, ...colors], 100), line, glow), 0, false, 0.014);
      }
      pen.flat(wet, -halfX, ground - 0.14, halfX * 2, 0.52);
      pen.flat(lerpColor(wet, pale, 0.3), -halfX, ground - 0.14, halfX * 2, 0.03);

      // Lamps
      const post = lerpColor(ink, pale, night ? 0.4 : 0.12);
      for (let i = Math.floor((-halfX - slide) / 3.7) - 1; i * 3.7 + slide < halfX + 1; i++) {
        const x = slide + i * 3.7 + 0.62;
        pen.box(post, x - 0.018, ground - 1.12, 0.036, 1.2, 0.01);
        pen.box(post, x - 0.05, ground + 0.02, 0.1, 0.07, 0.01);
        pen.disc(withAlpha(glow, 0.25), x, ground - 1.14, 0.2);
        pen.box(glow, x - 0.06, ground - 1.2, 0.12, 0.14, 0.03);
        pen.poly(post, [[x - 0.1, ground - 1.2], [x + 0.1, ground - 1.2], [x, ground - 1.29]]);
        if (wrap(i + row, 2) === 0) {
          // They have waited so long that something grows here
          const green = near(look, 130, night ? 0.56 : 0.46);
          const tall = 0.2 + patience * 0.8;
          pen.curve(green, 0.02, Array.from({ length: 9 }, (_, k): Dot => [x + Math.sin(k * 1.6) * 0.04, ground + 0.04 - (k / 8) * tall]));
          for (let k = 1; k < 9; k++) pen.ball(green, x + Math.sin(k * 1.6) * 0.04 + (k % 2 ? 0.05 : -0.05), ground + 0.04 - (k / 8) * tall, 0.045, 0.028, k % 2 ? -0.5 : 0.5, 0.01);
        }
      }
      // The queue, each one with a mirror on the ground
      const wears = lerpColor(sky, far, 0.5);
      const cycle = Math.floor((-halfX - slide) / full) - 1;
      for (let loop = cycle; loop * full + slide < halfX + 1; loop++) {
        let x = slide + loop * full;
        for (let i = 0; i < QUEUE.length; i++) {
          const index = (i + Math.floor(firstTurn * QUEUE.length)) % QUEUE.length;
          const turn = QUEUE[index];
          const middle = x + turn.wide / 2;
          x += turn.wide;
          if (Math.abs(middle) > halfX + 0.8) continue;
          const roll = (k: number) => personAt(row, loop, i, 100 + k)();
          const shift = Math.floor(roll(99) * colors.length);
          const coatOf = (k: number, behind = wears) => {
            const own = wearOf(look, personAt(row, loop, i, k), behind, colors);
            own.sleeve = 0.95;
            if (own.legs === 'shorts') own.legs = 'trousers';
            if (own.style === 1) own.style = 7;
            return own;
          };
          const tone = (k: number, from: string) => distinct(from, [...colors.slice((shift + k) % colors.length), ...colors, pale], 100);
          // Broken colour in the puddles
          const shine = tone(0, wet);
          for (let k = 0; k < 4; k++) pen.flat(lerpColor(wet, shine, 0.5 - k * 0.08), middle - turn.wide * (0.34 - k * 0.05), ground + 0.05 + k * 0.075, turn.wide * (0.68 - k * 0.1), 0.034, 0.017);
          pen.at(middle, ground + 0.02, 0.94, (p) => turn.draw({ pen: p, look, line, colors, brass: near(look, 44, 0.72), patience, wear: coatOf, tone, roll }), 0, false, 0.014);
        }
      }

      shower(1, withAlpha(pale, night ? 0.6 : 0.85), 0.013, 0.32);
      // Rings where drops fall
      for (let i = Math.floor(-halfX / 0.42) - 1; i * 0.42 < halfX + 1; i++) {
        const [dx, dy, there] = rolls(dropAt(row, i, 0, 5), 3);
        if (there < rain) pen.stroke(lerpColor(wet, pale, 0.55), 0.011, (c) => c.ellipse((i + dx) * 0.42, ground + 0.1 + dy * 0.2, 0.07, 0.02, 0, 0, TAU));
      }
    }
    ctx.restore();
  },
};
