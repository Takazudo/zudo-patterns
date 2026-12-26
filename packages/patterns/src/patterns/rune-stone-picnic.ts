import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stoneSize', label: 'Stone Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'carving', label: 'Carving', min: 0.7, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'picnic', label: 'Picnic', min: 0.25, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

/** The middle of the picture is the origin, and one unit is `share` of its short side. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, 0.012), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

/** Usual ways to stand and sit; hands are added per person */
const STAND = { hip: [0, -0.46], neck: [0, -0.78], feet: [[-0.07, 0], [0.07, 0]] } as const;
const WALK = { hip: [0, -0.46], neck: [0.04, -0.77], feet: [[-0.2, -0.03], [0.17, 0]] } as const;
/** On the ground */
const LOW = { hip: [-0.1, -0.07], neck: [-0.08, -0.39], feet: [[0.24, 0], [0.3, 0]] } as const;
const KNEEL = { hip: [-0.08, -0.24], neck: [0.02, -0.55], feet: [[-0.26, 0], [0.12, 0]] } as const;

// ── Cloth ─────────

const PRINTS = 16;
/** Fills an area with one of sixteen patterns. Clip to the shape first. The repeat never gets smaller than some pixels. */
function print(pen: Pen, kind: number, [x0, y0, x1, y1]: Area, one: string, two: string, size: number) {
  const { ctx } = pen;
  const s = Math.max(size, 5 / pen.pixel);
  pen.flat(one, x0, y0, x1 - x0, y1 - y0);
  const [i0, i1, j0, j1] = [Math.floor(x0 / s) - 1, Math.ceil(x1 / s) + 1, Math.floor(y0 / s) - 1, Math.ceil(y1 / s) + 1];
  const each = (step: number, draw: (x: number, y: number, i: number, j: number) => void) => {
    for (let j = Math.floor(j0 / step); j * step <= j1; j++) for (let i = Math.floor(i0 / step); i * step <= i1; i++) draw((i + (wrap(j, 2) ? 0.5 : 0)) * s * step, j * s * step, i, j);
  };
  const shape = (points: readonly Dot[]) => {
    ctx.moveTo(...points[0]);
    for (const point of points.slice(1)) ctx.lineTo(...point);
    ctx.closePath();
  };
  const k = wrap(kind, PRINTS);
  if (k === 8 || k === 9 || k === 5) {
    // Rings, scales and zigzags are lines
    if (k === 5) for (let j = j0; j <= j1; j++) pen.stroke(two, s * 0.36, (c) => {
      for (let i = i0; i <= i1; i++) c.lineTo(i * s * 0.5 + (x0 + x1) / 4, j * s + (wrap(i, 2) ? s * 0.42 : 0));
    });
    else if (k === 8) each(1.25, (x, y) => pen.arc(two, s * 0.17, x, y, s * 0.36, 0, TAU));
    else for (let j = j0; j * 0.5 <= j1; j++) for (let i = i0; i <= i1; i++) {
      const [x, y] = [(i + (wrap(j, 2) ? 0.5 : 0)) * s, j * s * 0.5];
      pen.disc(wrap(j, 2) ? two : lerpColor(one, two, 0.3), x, y, s * 0.5);
      pen.arc(one, s * 0.09, x, y, s * 0.48, 0, Math.PI);
    }
    return;
  }
  if (k === 6 || k === 13) {
    const soft = withAlpha(two, 0.5);
    for (let i = i0; i <= i1; i++) pen.flat(soft, i * s, y0, s * 0.5, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(soft, x0, j * s, x1 - x0, s * 0.5);
    if (k === 13) {
      for (let i = i0; i <= i1; i++) pen.flat(two, (i + 0.7) * s, y0, s * 0.1, y1 - y0);
      for (let j = j0; j <= j1; j++) pen.flat(two, x0, (j + 0.7) * s, x1 - x0, s * 0.1);
    }
    return;
  }
  ctx.fillStyle = two;
  ctx.beginPath();
  if (k === 0) for (let i = i0; i <= i1; i++) ctx.rect(i * s, y0, s * 0.5, y1 - y0);
  if (k === 1) for (let j = j0; j <= j1; j++) ctx.rect(x0, j * s, x1 - x0, s * 0.5);
  if (k === 2) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (wrap(i + j, 2)) ctx.rect(i * s, j * s, s, s);
  if (k === 3) each(0.9, (x, y) => {
    ctx.moveTo(x + s * 0.27, y);
    ctx.arc(x, y, s * 0.27, 0, TAU);
  });
  if (k === 4) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) shape([[(i + 0.5) * s, j * s * 1.6], [(i + 1) * s, (j + 0.5) * s * 1.6], [(i + 0.5) * s, (j + 1) * s * 1.6], [i * s, (j + 0.5) * s * 1.6]]);
  if (k === 7) each(1.4, (x, y) => shape(Array.from({ length: 8 }, (_, n): Dot => polar(s * (n % 2 ? 0.2 : 0.56), (n / 8) * TAU, x, y))));
  if (k === 10) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) shape([[(i + 0.5) * s, j * s], [(i + 1) * s, (j + 1) * s], [i * s, (j + 1) * s]]);
  if (k === 11) each(1.35, (x, y) => {
    for (let n = 0; n < 5; n++) {
      const [a, b] = polar(s * 0.28, n * 1.257 - 1.57, x, y);
      ctx.moveTo(a + s * 0.2, b);
      ctx.arc(a, b, s * 0.2, 0, TAU);
    }
  });
  if (k === 12) for (let i = i0 - (j1 - j0); i <= i1; i++) shape([[i * s, y1], [(i + 0.5) * s, y1], [(i + 0.5) * s + y1 - y0, y0], [i * s + y1 - y0, y0]]);
  if (k === 14) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    if (wrap(i + j, 2)) for (const t of [0.08, 0.42, 0.76]) ctx.rect((i + t) * s, (j + 0.06) * s, s * 0.18, s * 0.88);
    else for (const t of [0.08, 0.42, 0.76]) ctx.rect((i + 0.06) * s, (j + t) * s, s * 0.88, s * 0.18);
  }
  if (k === 15) each(1.1, (x, y, i) => {
    const turn = wrap(i, 2) ? 0.7 : -0.7;
    ctx.moveTo(...polar(s * 0.5, turn - 1.57, x, y));
    ctx.quadraticCurveTo(...polar(s * 0.36, turn, x, y), ...polar(s * 0.5, turn + 1.57, x, y));
    ctx.quadraticCurveTo(...polar(s * 0.36, turn + Math.PI, x, y), ...polar(s * 0.5, turn - 1.57, x, y));
  });
  ctx.fill();
  if (k === 11) each(1.35, (x, y) => pen.disc(one, x, y, s * 0.13));
}

// ── Carved bands that truly go over and under themselves ─────────

/** Middle lines of the bands inside a stone, from about -1 to 1 */
const bend = (n: number, at: (t: number) => Dot): Dot[] => Array.from({ length: n }, (_, i) => at(i / n));
const KNOTS: readonly { line: Dot[]; closed: boolean; beast: 'none' | 'snake' | 'bird' | 'wolf' }[] = [
  // Two loops through three
  { line: bend(96, (t) => [Math.sin(t * TAU * 3 + 0.5) * 0.86, Math.cos(t * TAU * 2) * 0.95]), closed: true, beast: 'none' },
  // A snake through its own loops
  { line: bend(96, (t) => [Math.cos((0.05 + t * 0.9) * TAU * 2) * 0.84, Math.sin((0.05 + t * 0.9) * TAU * 3 + 0.5) * 0.95]), closed: false, beast: 'snake' },
  // A knot of three leaves
  { line: bend(96, (t) => [(Math.sin(t * TAU) + 1.7 * Math.sin(t * TAU * 2)) * 0.34, (Math.cos(t * TAU) - 1.7 * Math.cos(t * TAU * 2)) * 0.36 + 0.06]), closed: true, beast: 'none' },
  // A bird in a large eight
  { line: bend(80, (t) => [Math.sin((0.07 + t * 0.88) * TAU * 2) * 0.8, -Math.cos((0.07 + t * 0.88) * TAU) * 0.95]), closed: false, beast: 'bird' },
  // Five petals
  { line: bend(120, (t) => polar(0.62 + 0.34 * Math.cos(t * TAU * 5), t * TAU * 2 + 0.3)), closed: true, beast: 'none' },
  // A wolf plaited in two strands
  { line: bend(100, (t) => [Math.sin((0.04 + t * 0.91) * TAU * 3) * 0.6, -Math.cos((0.04 + t * 0.91) * TAU) * 0.98]), closed: false, beast: 'wolf' },
  // Four loops at the corners
  { line: bend(120, (t) => [Math.sin(t * TAU * 3) * 0.62 + Math.sin(t * TAU) * 0.34, Math.cos(t * TAU * 3) * 0.62 - Math.cos(t * TAU) * 0.34]), closed: true, beast: 'none' },
  // A long snake, three loops wide
  { line: bend(100, (t) => [Math.cos((0.09 + t * 0.88) * TAU) * 0.84, Math.sin((0.09 + t * 0.88) * TAU * 3 + 0.15) * 0.62]), closed: false, beast: 'snake' },
];

interface Band {
  line: readonly Dot[];
  closed: boolean;
  /** Places along the line where it passes over itself */
  over: number[];
}

function crossingsOf(line: readonly Dot[], closed: boolean): Band {
  const n = line.length;
  const count = closed ? n : n - 1;
  const found: number[] = [];
  for (let i = 0; i < count; i++) for (let j = i + 2; j < count; j++) {
    if (closed && i === 0 && j === n - 1) continue;
    const [a, b, c, d] = [line[i], line[(i + 1) % n], line[j], line[(j + 1) % n]];
    const [ux, uy, vx, vy] = [b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]];
    const cross = ux * vy - uy * vx;
    if (Math.abs(cross) < 1e-9) continue;
    const s = ((c[0] - a[0]) * vy - (c[1] - a[1]) * vx) / cross;
    const t = ((c[0] - a[0]) * uy - (c[1] - a[1]) * ux) / cross;
    if (s >= 0 && s < 1 && t >= 0 && t < 1) found.push(i + s, j + t);
  }
  // Along a single line every second crossing goes over: that is what makes a knot
  return { line, closed, over: found.sort((a, b) => a - b).filter((_, i) => i % 2 === 0) };
}

/** A band with a dark edge and a pale vein; the parts on top are drawn once more */
function drawBand(pen: Pen, { line, closed, over }: Band, [sx, sy]: Dot, width: number, color: string, edge: string, vein: string, tail = false) {
  const { ctx } = pen;
  const n = line.length;
  const at = (i: number): Dot => {
    const k = closed ? wrap(i, n) : Math.max(0, Math.min(n - 1, i));
    return [line[k][0] * sx, line[k][1] * sy];
  };
  const path = (color2: string, w: number, from: number, to: number, cap: 'round' | 'butt') => {
    ctx.strokeStyle = color2;
    ctx.lineWidth = Math.max(w, 0.8 / pen.pixel);
    ctx.lineCap = cap;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (let i = from; i <= to; i++) ctx.lineTo(...at(i));
    ctx.stroke();
  };
  const layers = (from: number, to: number, cap: 'round' | 'butt') => {
    path(edge, width + 0.05, from, to, cap);
    path(color, width, from - (cap === 'butt' ? 1 : 0), to + (cap === 'butt' ? 1 : 0), cap);
    if (width * pen.pixel > 5) path(vein, width * 0.24, from - (cap === 'butt' ? 1 : 0), to + (cap === 'butt' ? 1 : 0), cap);
  };
  layers(0, closed ? n : n - 1, 'round');
  const near2 = (i: number) => Math.hypot(at(i + 1)[0] - at(i)[0], at(i + 1)[1] - at(i)[1]);
  for (const spot of over) {
    const i = Math.round(spot);
    const reach = Math.max(1, Math.min(5, Math.ceil((width * 0.62 + 0.03) / Math.max(0.004, near2(i)))));
    layers(i - reach, i + reach, 'butt');
  }
  if (tail) {
    const [a, b] = [at(0), at(2)];
    const turn = Math.atan2(a[1] - b[1], a[0] - b[0]);
    pen.poly(color, [polar(width * 0.55, turn + 1.57, ...a), polar(width * 2.1, turn, ...a), polar(width * 0.55, turn - 1.57, ...a)], 0.02);
  }
}

/** Heads for the end of a band, looking to the right; a unit is the width of the band */
function drawBeastHead(pen: Pen, kind: 'snake' | 'bird' | 'wolf', color: string, edge: string, eye: string) {
  if (kind === 'bird') {
    pen.blob(color, [[-0.5, -0.5], [0.4, -0.85], [1.1, -0.5], [1.2, 0.1], [0.6, 0.7], [-0.5, 0.5]], 0.14);
    pen.poly(color, [[1.05, -0.45], [2.3, 0.1], [1.9, 0.6], [1.0, 0.35]], 0.14);
    pen.limb(color, [[0.1, -0.7], [-0.5, -1.4], [-1.2, -1.3]], [0.26, 0.2, 0.06], 0.14);
  } else {
    pen.blob(color, [[-0.5, -0.5], [0.5, -0.95], [1.4, -0.7], [2.3, -0.5], [2.4, -0.1], [1.4, 0.1], [2.1, 0.5], [1.8, 0.8], [0.6, 0.8], [-0.5, 0.5]], 0.14);
    pen.limb(color, kind === 'wolf' ? [[0.2, -0.7], [0, -1.5], [-0.5, -1.9]] : [[0.2, -0.75], [-0.5, -1.2], [-1.2, -1.0]], [0.32, 0.26, 0.05], 0.14);
    if (kind === 'wolf') for (const x of [1.5, 1.9]) pen.facet(eye, [x, -0.02], [x + 0.26, 0.02], [x + 0.12, 0.34]);
  }
  pen.ball(eye, 0.7, -0.25, 0.32, 0.26, 0.2, 0.1);
  pen.disc(edge, 0.78, -0.24, 0.15);
}

interface Carved {
  stone: string;
  shade: string;
  one: string;
  two: string;
  edge: string;
  vein: string;
  moss: string;
}

/** The outline: a snake runs around the whole stone and crosses itself below */
const FRAME: Dot[] = bend(74, (t) => {
  const a = Math.PI * (0.64 + t * 1.72);
  const squareness = 1 - 0.08 * Math.sin(a * 2) ** 2;
  const y = Math.sin(a) * squareness;
  return [Math.cos(a) * squareness * (t < 0.05 || t > 0.95 ? 0.9 : 1), y];
});
const LOOSE: Dot[] = [...bend(9, (t): Dot => [0.4 - t * 0.72, 1.02 - Math.sin(t * Math.PI) * 0.02]), ...FRAME, ...bend(9, (t): Dot => [0.44 - (t + 0.11) * 0.8, 0.88 + t * 0.13])];

function drawStone(pen: Pen, { stone, shade, one, two, edge, vein, moss }: Carved, w: number, h: number, frame: Band, inner: Band, beast: 'none' | 'snake' | 'bird' | 'wolf', thick: number, reaching: boolean) {
  const shape: Dot[] = [[-w * 0.98, 0.04], [-w * 1.04, -h * 0.4], [-w * 0.94, -h * 0.78], [-w * 0.46, -h * 0.98], [w * 0.1, -h * 1.02], [w * 0.62, -h * 0.92], [w * 0.98, -h * 0.68], [w * 1.02, -h * 0.3], [w * 0.96, 0.04]];
  const trace = (c: Ctx) => traceSmooth(c, shape);
  pen.form(stone, trace, 0.03);
  pen.clip(trace, () => {
    pen.blob(shade, [[w * 0.8, -h * 1.1], [w * 0.9, -h * 0.5], [w * 0.8, 0.1], [w * 1.4, 0.1], [w * 1.4, -h]], 0);
    for (const [x, y, r] of [[-0.94, -0.1, 0.16], [-0.7, 0.0, 0.2], [0.72, -0.01, 0.18], [0.98, -0.12, 0.14]]) pen.disc(moss, x * w, y * h, r, r * 0.7);
  });
  const cy = -h * 0.5;
  const wide = 0.105 * thick;
  pen.at(0, cy, 1, (p) => {
    p.poly(shade, bend(40, (t) => polar(1, t * TAU)).map(([x, y]): Dot => [x * w * 0.66, y * h * 0.35]), 0);
    drawBand(p, inner, [w * 0.6, h * 0.31], wide * 0.94, two, edge, vein, beast !== 'none');
    if (beast !== 'none') {
      const last = inner.line.length - 1;
      const [a, b] = [inner.line[last - 3], inner.line[last]];
      const turn = Math.atan2((b[1] - a[1]) * h * 0.31, (b[0] - a[0]) * w * 0.6);
      p.at(b[0] * w * 0.6, b[1] * h * 0.31, wide * 0.72, (head) => drawBeastHead(head, beast, two, edge, vein), turn, false, 0.14);
    }
    drawBand(p, frame, [w * 0.83, h * 0.42], wide * 1.1, one, edge, vein, true);
    if (!reaching) {
      const [ax, ay] = frame.line[frame.line.length - 1];
      p.at(ax * w * 0.83, ay * h * 0.42, wide * 0.8, (head) => drawBeastHead(head, 'snake', one, edge, vein), 0.1, true, 0.14);
    }
  });
}

// ── Food and guests ─────────

function drawSandwich(pen: Pen, bread: string, green: string, red: string) {
  pen.poly(bread, [[-0.13, 0.02], [0.13, 0.02], [0, -0.17]], 0.014);
  pen.line(green, 0.03, [-0.13, 0.045], [0.13, 0.045]);
  pen.line(red, 0.024, [-0.11, 0.07], [0.11, 0.07]);
  pen.box(bread, -0.14, 0.08, 0.28, 0.035, 0.012, 0.014);
}

function drawBasket(pen: Pen, wicker: string, dark: string, cloth: string, pale: string) {
  pen.stroke(dark, 0.05, (c) => c.arc(0, -0.26, 0.24, Math.PI, 0));
  pen.box(wicker, -0.3, -0.28, 0.6, 0.28, [0.02, 0.02, 0.08, 0.08]);
  for (let j = 0; j < 3; j++) for (let i = 0; i < 6; i++) if ((i + j) % 2) pen.flat(dark, -0.29 + i * 0.098, -0.24 + j * 0.08, 0.09, 0.06);
  pen.poly(cloth, [[-0.32, -0.32], [0.32, -0.32], [0.24, -0.16], [0.12, -0.24], [0, -0.14], [-0.12, -0.24], [-0.24, -0.16]]);
  for (const x of [-0.2, 0, 0.2]) pen.disc(pale, x, -0.27, 0.022);
}

function drawDog(pen: Pen, coat: string, patch: string, nose: string, collar: string) {
  pen.limb(coat, [[-0.3, -0.3], [-0.46, -0.44], [-0.44, -0.62]], [0.05, 0.045, 0.02]);
  for (const x of [-0.24, -0.12, 0.16, 0.26]) pen.limb(coat, [[x, -0.24], [x + 0.01, -0.01]], [0.06, 0.045]);
  pen.blob(coat, [[-0.34, -0.38], [0, -0.42], [0.3, -0.46], [0.36, -0.28], [0.2, -0.16], [-0.26, -0.18]]);
  pen.disc(patch, -0.12, -0.32, 0.12, 0.09);
  pen.limb(coat, [[0.26, -0.36], [0.34, -0.54]], [0.11, 0.1]);
  pen.blob(coat, [[0.22, -0.72], [0.4, -0.78], [0.5, -0.66], [0.68, -0.6], [0.66, -0.5], [0.4, -0.46], [0.24, -0.52]]);
  pen.limb(patch, [[0.28, -0.72], [0.18, -0.62], [0.2, -0.5]], [0.05, 0.075, 0.05]);
  pen.disc(nose, 0.67, -0.58, 0.036);
  pen.disc(nose, 0.45, -0.65, 0.026);
  pen.line(collar, 0.05, [0.24, -0.42], [0.42, -0.46]);
}

/** Large, grey and mossy, sits on the grass */
function drawTroll(pen: Pen, stone: string, moss: string, line: string, pale: string, cheek: string) {
  const dark = lerpColor(stone, line, 0.2);
  pen.limb(dark, [[-0.12, -0.7], [-0.44, -0.44], [-0.24, -0.3]], [0.13, 0.12, 0.09]);
  pen.blob(stone, [[-0.42, 0], [-0.5, -0.5], [-0.3, -0.92], [0.12, -0.98], [0.42, -0.7], [0.5, -0.24], [0.44, 0]]);
  for (const x of [-0.3, 0.32]) pen.ball(stone, x, -0.05, 0.2, 0.13);
  for (const x of [-0.42, -0.32, -0.22, 0.24, 0.34, 0.44]) pen.ball(pale, x, -0.02, 0.035, 0.028, 0, 0.012);
  pen.at(0.02, -1.02, 0.36, (p) => {
    for (const s of [-1, 1]) {
      p.poly(stone, [[s * 0.8, -0.2], [s * 1.6, -0.5], [s * 0.9, 0.3]], 0.07);
    }
    p.blob(stone, [[-0.9, -0.6], [0, -0.95], [0.9, -0.6], [1, 0.3], [0.5, 0.9], [-0.5, 0.9], [-1, 0.3]], 0.07);
    for (let i = 0; i < 9; i++) p.ball(moss, -0.9 + i * 0.225, -0.74 - 0.26 * Math.sin((i / 8) * Math.PI), 0.24, 0.26, 0, 0.05);
    for (const s of [-1, 1]) {
      p.disc(line, s * 0.38, -0.1, 0.09, 0.12);
      p.line(line, 0.09, [s * 0.2, -0.36], [s * 0.6, -0.3]);
      p.disc(cheek, s * 0.64, 0.3, 0.18, 0.12);
    }
    p.ball(lerpColor(stone, cheek, 0.4), 0, 0.2, 0.26, 0.34, 0, 0.07);
    p.arc(line, 0.09, 0, 0.42, 0.4, 0.3, Math.PI - 0.3);
    for (const s of [-1, 1]) p.poly(pale, [[s * 0.2, 0.74], [s * 0.32, 0.72], [s * 0.26, 0.5]], 0.04);
  }, -0.04, false, 0.07);
  for (const [x, y] of [[-0.36, -0.7], [0.36, -0.5], [-0.42, -0.24]]) pen.disc(moss, x, y, 0.09, 0.06);
}

type Guest = 'reach' | 'troll' | 'finger' | 'rain' | 'dog' | 'nap';
const GUESTS: readonly Guest[] = ['reach', 'troll', 'finger', 'rain', 'dog', 'nap'];

// scheme-mode: semantic — bg sets the light on the heath, foregrounds for carving, heather, blankets and clothes
export const runeStonePicnic: PatternGenerator = {
  name: 'rune-stone-picnic',
  displayName: 'Rune Stone Picnic',
  description:
    'Between the old carved stones they have spread their blankets. The snake on a stone reaches for a sandwich, a troll is taken for a stone and gets a plate, rain comes and nobody moves, and a child follows the carved line with a finger.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stoneSize = getParam(options, paramDefs, 'stoneSize');
    const carving = getParam(options, paramDefs, 'carving');
    const picnic = getParam(options, paramDefs, 'picnic');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, firstGuest, firstHue, firstKnot] = rolls(forkRand(rand), 5);
    const guestAt = forkPlaces(rand);
    const heathAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.355, 72);

    const colors = single ? [toned(look, look.brights[0], 0.4), toned(look, look.brights[0], 0.66)] : look.brights.map((color) => toned(look, color, 0.52));
    const tone = (hue: number, level: number) => (single ? toned(look, colors[0], level) : near(look, hue, level));
    const line = lerpColor(ink, colors[0], 0.06);
    const sky = night ? lerpColor(tone(225, 0.2), ink, 0.1) : lerpColor(tone(205, 0.72), pale, 0.08);
    const grass = night ? tone(120, 0.32) : lerpColor(tone(110, 0.62), tone(60, 0.7), 0.3);
    const heather = single ? toned(look, colors[0], 0.52) : near(look, 310, night ? 0.44 : 0.56);
    const stoneTone = single ? toned(look, colors[0], 0.72) : lerpColor(lerpColor(ink, pale, night ? 0.56 : 0.72), tone(210, 0.6), 0.16);
    const gold = single ? toned(look, colors[0], 0.8) : near(look, 44, 0.72);
    const moss = tone(110, 0.44);
    const wicker = lerpColor(tone(30, 0.56), gold, 0.3);
    const knots = KNOTS.map(({ line: knotLine, closed }) => crossingsOf(knotLine, closed));
    const frame = crossingsOf(LOOSE, false);

    const down = 2.46;
    const step = 2.05;
    const offY = (slideY - 0.5) * down + 1.2;
    pen.flat(sky, -halfX, -halfY, halfX * 2, halfY * 2);
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + down; row++) {
      const base = offY + row * down;
      const top = base - down;
      if (top > halfY || base + 0.1 < -halfY) continue;
      const slide = (slideX * 8 + row * 1.37) * step;
      pen.flat(sky, -halfX, top, halfX * 2, down);
      pen.flat(lerpColor(sky, night ? heather : pale, 0.18), -halfX, top + 0.55, halfX * 2, down);
      // Hills in flat bands
      const hill = (y: number, high: number, long: number, shift: number, color: string) => pen.form(color, (c) => {
        c.moveTo(-halfX - 0.1, base);
        for (let x = -halfX - 0.1; x < halfX + 0.2; x += 0.14) c.lineTo(x, y - high * (0.5 + 0.5 * Math.sin((x - slide) / long + shift)));
        c.lineTo(halfX + 0.2, base);
        c.closePath();
      }, 0);
      hill(base - 1.12, 0.42, 0.9, row, lerpColor(sky, heather, 0.4));
      hill(base - 0.86, 0.26, 1.3, row * 2, lerpColor(grass, heather, 0.5));
      hill(base - 0.66, 0.14, 1.7, row + 1, grass);
      pen.flat(lerpColor(grass, ink, 0.1), -halfX, base - 0.3, halfX * 2, 0.31);

      const guestOf = (i: number) => GUESTS[wrap(i + row * 2 + Math.floor(firstGuest * 6), 6)];
      const cloud = lerpColor(lerpColor(ink, pale, night ? 0.4 : 0.62), sky, 0.25);
      for (let i = Math.floor((-halfX - slide) / step) - 1; i * step + slide < halfX + step; i++) if (guestOf(i) === 'rain') {
        const cx = slide + (i + 0.5) * step + (wrap(row, 2) ? -0.44 : 0.44);
        const cy = top + 0.52;
        for (const [ox, oy, r] of [[-0.5, 0.06, 0.24], [-0.16, -0.12, 0.34], [0.26, -0.04, 0.3], [0.58, 0.08, 0.2]]) pen.disc(cloud, cx + ox, cy + oy, r);
        pen.flat(cloud, cx - 0.6, cy + 0.06, 1.24, 0.22, 0.1);
      }
      // The guests sit before all stones
      const later: (() => void)[] = [];
      for (let i = Math.floor((-halfX - slide) / step) - 1; i * step + slide < halfX + step; i++) {
        const x = slide + (i + 0.5) * step;
        if (Math.abs(x) > halfX + 1.8) continue;
        const own = guestAt(row, i);
        const shades = colors.map((color) => light(look, color, 0.12));
        const [, high, wide, a, b, c3, tint, dog, hatRoll, old] = rolls(own, 10);
        const crew = [0, 1, 2].map(() => wearOf(look, own, grass, shades));
        const n = i * 5 + row * 7;
        const guest = guestOf(i);
        const m = wrap(row, 2) ? -1 : 1;
        const lives = (roll: number) => roll * 0.95 <= picnic;
        const at = (k: number) => colors[wrap(n + k + Math.floor(firstHue * 7), colors.length)];
        const sx = x - 0.5 * m;
        const ground = base - 0.44;
        const stone = lerpColor(stoneTone, tint < 0.5 ? pale : at(0), tint < 0.5 ? 0.25 : 0.12);
        const edge = distinct(stone, [lerpColor(ink, stone, 0.1), pale], 90);
        const one = distinct(stone, [at(0), at(1), ink, pale], 95);
        const two = distinct(stone, [at(2) === one ? at(3) : at(2), at(4), gold, ink], 80);
        const kind = wrap(i * 3 + row * 5 + Math.floor(firstKnot * 8), 8);
        const w = (0.56 + wide * 0.08) * stoneSize;
        const h = (1.42 + high * 0.2) * stoneSize;
        // Heather around the foot
        const bush = (bx: number, by: number, size: number, k: number) => {
          const [r1, r2] = rolls(heathAt(row, i, k), 2);
          pen.disc(lerpColor(moss, ink, 0.2), bx, by, size * 1.3, size * 0.5);
          for (let q = 0; q < 9; q++) pen.disc(q % 3 === 0 ? light(look, heather, 0.4) : heather, bx + ((q % 5) - 2 + r1 * 0.4) * size * 0.5, by - size * (0.2 + (q % 3) * 0.3 + r2 * 0.1), size * 0.26);
        };
        pen.disc(withAlpha(ink, 0.24), sx + 0.08, ground + 0.05, w * 1.25, 0.09);
        pen.at(sx, ground + 0.04, 1, (p) => drawStone(p, { stone, shade: lerpColor(stone, ink, 0.14), one, two, edge, vein: distinct(one, [pale, ink], 90), moss }, w, h, frame, knots[kind], KNOTS[kind].beast, carving, guest === 'reach'), (high - 0.5) * 0.08, m < 0, 0.024);
        bush(sx - w * 1.02, ground + 0.08, 0.15, 0);
        bush(sx + w * 0.98, ground + 0.1, 0.12, 1);

        const front = base - 0.12;
        const cloth = at(1);
        const mx = x + 0.4 * m;
        const blanket = (bx: number, half: number) => {
          const shape: Dot[] = [[bx - half + 0.16, front - 0.2], [bx + half - 0.12, front - 0.2], [bx + half, front + 0.08], [bx - half, front + 0.08]];
          pen.poly(cloth, shape, 0.022);
          pen.clip((c) => shape.forEach((dot) => c.lineTo(dot[0], dot[1])), () => {
            pen.at(bx, front, 1, (p) => {
              p.ctx.transform(1, 0, -0.3, 0.5, 0, 0);
              print(p, [13, 2, 6, 12, 4][wrap(n, 5)], [-half - 0.4, -0.6, half + 0.4, 0.4], cloth, distinct(cloth, [pale, ink], 90), 0.17);
            });
          });
        };
        const person = (who: number, px: number, dy: number, size: number, pose: Pose, flip: boolean, roll: number, more: Partial<Wear> = {}, extra?: Extras) => {
          if (!lives(roll)) return;
          const hat = pick(['none', 'bobble', 'none', 'straw', 'band', 'scarf'] as const, (hatRoll + who * 0.37) % 1);
          pen.at(px, front + dy, size, (p) => drawPerson(p, { ...crew[who], hat, hatColor: distinct(crew[who].hair, [at(who + 2), ...colors, pale], 80), ...more }, pose, extra), 0, flip, 0.026);
        };
        const food = (p: Pen) => p.at(0.05, -0.04, 0.8, (q) => drawSandwich(q, lerpColor(gold, pale, 0.5), moss, tone(4, 0.46)));
        const plate = (px: number, py: number) => {
          pen.ball(pale, px, py, 0.17, 0.05, 0, 0.018);
          for (const [d, color] of [[-0.06, tone(4, 0.46)], [0.04, gold], [0.0, moss]] as const) pen.ball(color, px + d, py - 0.045, 0.05, undefined, 0, 0.014);
        };
        const basket = (px: number, dy: number) => pen.at(px, front + dy, 0.72, (p) => drawBasket(p, wicker, lerpColor(wicker, ink, 0.4), at(3), pale), 0, false, 0.03);

        later.push(() => {
        // A child runs on the heath behind them
        person(2, mx + 0.2 * m, -0.36, 0.52, { ...WALK, hands: [[-0.2, -0.5], [0.24, -0.66]], mood: 'laugh' }, old < 0.5, c3, { child: true });
        if (guest === 'troll') {
          blanket(mx, 0.72);
          pen.at(mx + 0.12 * m, front - 0.12, 0.92, (p) => drawTroll(p, lerpColor(stoneTone, moss, 0.25), moss, line, pale, near(look, 8, 0.6)), 0, m < 0, 0.026);
          if (lives(a)) plate(mx - 0.16 * m, front - 0.42);
          person(0, mx - 0.6 * m, 0.04, 0.82, { ...KNEEL, hands: [[0.24, -0.4], [0.34, -0.44]], mood: 'smile' }, m < 0, a);
          person(1, mx + 0.78 * m, 0.06, 0.6, { ...LOW, hands: [[0.12, -0.3], [0.2, -0.36]], mood: 'laugh' }, m > 0, b, { child: true }, { held: [null, food] });
        } else {
          blanket(mx, 0.7);
          if (guest === 'reach') {
            // The snake leaves its stone
            const from: Dot = [sx + w * 0.68 * m, ground - h * 0.3];
            const goal: Dot = [mx + 0.02 * m, front - 0.68];
            const neck: Dot[] = [from, [from[0] + 0.24 * m, from[1] - 0.34], [goal[0] - 0.3 * m, goal[1] - 0.3], [goal[0] - 0.14 * m, goal[1] - 0.06]];
            pen.limb(one, neck, [0.06 * carving, 0.062 * carving, 0.06 * carving, 0.056 * carving], 0.034);
            pen.curve(distinct(one, [pale, ink], 90), 0.028, neck);
            pen.at(goal[0] - 0.12 * m, goal[1] - 0.05, 0.088 * carving, (p) => drawBeastHead(p, 'snake', one, edge, distinct(one, [pale, ink], 90)), 0.45 * m, m < 0, 0.14);
            person(0, mx + 0.42 * m, 0.02, 0.86, { ...LOW, hands: [[0.12, -0.24], [0.3, -0.44]], mood: 'shut' }, m > 0, a, {}, { held: [null, food] });
            basket(mx - 0.02 * m, 0.04);
            person(1, mx + 0.86 * m, 0.05, 0.8, { ...LOW, hands: [[0.16, -0.26], [0.26, -0.7]], mood: 'open' }, m > 0, b);
          } else if (guest === 'finger') {
            person(0, sx + w * 1.08 * m, -0.18, 0.74, { ...STAND, hands: [[0.06, -0.5], [0.27, -0.9]], mood: 'smile' }, m > 0, a, { child: true });
            person(1, mx + 0.42 * m, 0.02, 0.86, { ...LOW, hands: [[0.14, -0.24], [0.2, -0.36]], mood: 'smile' }, m > 0, b, { old: true, hair: distinct(crew[1].skin, [lerpColor(ink, pale, 0.84), ink], 40) }, { held: [null, (p) => p.box(at(4), 0, -0.08, 0.09, 0.1, 0.02, 0.014)] });
            basket(mx + 0.72 * m, 0.08);
          } else if (guest === 'rain') {
            // It rains, and they go on eating
            for (let q = 0; q < 16; q++) {
              const rx = mx - 0.68 + (q % 8) * 0.2 + (q > 7 ? 0.1 : 0);
              const ry = top + 0.86 + ((q * 5) % 7) * 0.13;
              pen.line(single ? pale : near(look, 205, night ? 0.66 : 0.4), 0.024, [rx, ry], [rx - 0.05, ry + 0.17]);
            }
            person(0, mx - 0.3 * m, 0.02, 0.88, { ...LOW, hands: [[0.14, -0.26], [0.18, -0.36]], mood: 'smile' }, m < 0, a, { hat: 'sou', hatColor: gold }, { held: [null, food] });
            person(1, mx + 0.62 * m, 0.04, 0.88, { ...LOW, hands: [[0.14, -0.26], [0.22, -0.34]], mood: 'laugh' }, m > 0, b, { style: 6 }, { held: [null, (p) => {
              p.box(at(2), 0, -0.08, 0.1, 0.11, 0.02, 0.014);
            }] });
            plate(mx + 0.16 * m, front - 0.06);
          } else if (guest === 'dog') {
            person(0, mx - 0.24 * m, 0.02, 0.88, { ...LOW, hands: [[0.12, -0.26], [0.3, -0.42]], mood: 'laugh' }, m < 0, a, {}, { held: [null, food] });
            pen.at(mx + 0.46 * m, front + 0.06, 0.74, (p) => drawDog(p, [pale, tone(28, 0.5), lerpColor(ink, pale, 0.2)][wrap(n, 3)], [tone(28, 0.36), pale, pale][wrap(n, 3)], line, at(0)), 0, m > 0, 0.03);
            person(1, mx + 0.92 * m, 0.0, 0.92, { ...STAND, hands: [[0.1, -0.44], [0.26, -0.62]], mood: 'smile' }, m > 0, b, {}, { held: [null, (p) => p.at(0.06, 0.02, 0.5, (q) => drawBasket(q, wicker, lerpColor(wicker, ink, 0.4), at(3), pale), 0, false, 0.05)] });
          } else {
            // One sleeps against the stone
            person(0, sx + w * 1.1 * m, 0, 0.88, { hip: [0.02, -0.07], neck: [-0.12, -0.37], hands: [[0.08, -0.18], [0.14, -0.14]], feet: [[0.4, 0], [0.46, 0]], nod: -0.1, mood: 'sleep' }, m < 0, a, { hat: 'straw', hatColor: gold });
            person(1, mx + 0.6 * m, 0.03, 0.88, { ...LOW, hands: [[0.12, -0.3], [0.2, -0.24]], mood: 'smile' }, m > 0, b, { style: 6 });
            plate(mx + 0.2 * m, front + 0.0);
            if (dog < 0.6) basket(mx + 0.98 * m, 0.08);
          }
        }
        });
        bush(x + step * 0.5, base - 0.05, 0.12, 2);
      }
      for (const draw of later) draw();
      pen.line(line, 0.028, [-halfX, base], [halfX, base]);
    }
    ctx.restore();
  },
};
