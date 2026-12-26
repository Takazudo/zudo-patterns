import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'octopusSize', label: 'Octopus Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stones', label: 'Stone Size', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bathers', label: 'Bathers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Stones ─────────

/** Collects stones by colour and paints them in bundles, because there are tens of thousands. */
class Mosaic {
  private readonly heaps = new Map<string, number[]>();
  constructor(
    readonly ctx: Ctx,
    /** Side of a stone */
    readonly side: number,
  ) {}
  /** A stone at a place, turned, a little smaller than its room so that the mortar shows */
  lay(color: string, x: number, y: number, turn: number, w = this.side, h = this.side) {
    let heap = this.heaps.get(color);
    if (!heap) this.heaps.set(color, (heap = []));
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    const [ax, ay, bx, by] = [cos * w * 0.43, sin * w * 0.43, -sin * h * 0.43, cos * h * 0.43];
    heap.push(x - ax - bx, y - ay - by, x + ax - bx, y + ay - by, x + ax + bx, y + ay + by, x - ax + bx, y - ay + by);
  }
  paint() {
    const { ctx } = this;
    for (const [color, heap] of this.heaps) {
      ctx.fillStyle = color;
      for (let from = 0; from < heap.length; from += 1600) {
        ctx.beginPath();
        for (let i = from; i < Math.min(heap.length, from + 1600); i += 8) {
          ctx.moveTo(heap[i], heap[i + 1]);
          ctx.lineTo(heap[i + 2], heap[i + 3]);
          ctx.lineTo(heap[i + 4], heap[i + 5]);
          ctx.lineTo(heap[i + 6], heap[i + 7]);
        }
        ctx.fill();
      }
    }
    this.heaps.clear();
  }
}

/** Rows of stones that follow an oval, from the rim to the middle */
function layOval(floor: Mosaic, [x, y]: Dot, rx: number, ry: number, tone: (row: number, i: number) => string | null) {
  const s = floor.side;
  const rows = Math.max(1, Math.round(Math.min(rx, ry) / s));
  for (let row = 0; row < rows; row++) {
    const [a, b] = [rx - (row + 0.5) * s, ry - (row + 0.5) * s];
    if (a < s * 0.3 || b < s * 0.3) {
      const color = tone(row, 0);
      if (color) floor.lay(color, x, y, 0);
      break;
    }
    const count = Math.max(4, Math.round((Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)))) / s));
    for (let i = 0; i < count; i++) {
      const t = (i / count) * TAU;
      const color = tone(row, i);
      if (color) floor.lay(color, x + Math.cos(t) * a, y + Math.sin(t) * b, Math.atan2(Math.cos(t) * b, -Math.sin(t) * a));
    }
  }
  // A tall oval has a row left in the middle
  for (let d = s / 2; d < ry - rx + s * 0.6; d += s) for (const e of [-1, 1]) {
    const color = tone(rows, Math.round(d / s));
    if (color) floor.lay(color, x, y + e * d, 0);
  }
}

/** Points at equal steps along a smooth line, with heading and width */
function evenSteps(points: readonly Dot[], widths: readonly number[], step: number): [number, number, number, number][] {
  const fine = sampleLimb(points, widths, 7);
  const result: [number, number, number, number][] = [];
  let rest = step / 2;
  for (let i = 1; i < fine.length; i++) {
    const [[x0, y0, w0], [x1, y1, w1]] = [fine[i - 1], fine[i]];
    const long = Math.hypot(x1 - x0, y1 - y0);
    while (rest <= long) {
      const t = rest / long;
      result.push([mix(x0, x1, t), mix(y0, y1, t), Math.atan2(y1 - y0, x1 - x0), mix(w0, w1, t)]);
      rest += step;
    }
    rest -= long;
  }
  return result;
}

interface Tones {
  dark: string;
  body: readonly string[];
  belly: string;
  cup: string;
  pale: string;
  mortar: string;
}

/** An arm of stones: dark rims, rows along the arm and cups on one side */
function layArm(floor: Mosaic, pen: Pen, points: readonly Dot[], widths: readonly number[], tones: Tones, side: number) {
  const s = floor.side;
  pen.limb(tones.mortar, points, widths.map((w) => w + s * 1.05), 0);
  evenSteps(points, widths, s).forEach(([x, y, a, w], i) => {
    const across = Math.max(1, Math.round((w * 2) / s));
    const [nx, ny] = [-Math.sin(a), Math.cos(a)];
    const room = (w * 2) / across;
    for (const e of [-1, 1]) floor.lay(tones.pale, x + nx * e * (w + s * 0.52), y + ny * e * (w + s * 0.52), a);
    for (let k = 0; k < across; k++) {
      const out = (k + 0.5) * room - w;
      const inner = side > 0 ? across - 1 - k : k;
      const color = across > 2 && (k === 0 || k === across - 1) ? tones.dark : across > 3 && inner === 1 ? (i % 2 ? tones.cup : tones.belly) : tones.body[(i * 3 + k * 5 + (i % 4 ? 0 : 1)) % tones.body.length];
      floor.lay(color, x + nx * out, y + ny * out, a, s, room);
    }
  });
}

const ARMS: readonly (readonly Dot[])[] = [
  [[0.2, -0.02], [0.52, -0.06], [0.84, -0.34], [1.02, -0.68], [0.86, -0.92], [0.68, -0.8], [0.76, -0.66]],
  [[0.08, 0.2], [0.18, 0.56], [0.46, 0.84], [0.4, 1.08], [0.18, 1.04], [0.2, 0.9]],
  [[0.16, 0.14], [0.44, 0.42], [0.86, 0.48], [1.1, 0.72], [0.94, 0.92], [0.76, 0.8]],
  [[0.2, 0.06], [0.62, 0.16], [1.04, -0.02], [1.32, 0.12], [1.26, 0.38], [1.08, 0.34], [1.1, 0.22]],
];
const ARM_WIDTH = [0.13, 0.125, 0.105, 0.085, 0.066, 0.05, 0.04];

// ── Bathers ─────────

type Bath = 'stand' | 'over' | 'count' | 'sit' | 'jug' | 'scrub' | 'talk';
const BATHS: readonly Bath[] = ['over', 'count', 'jug', 'sit', 'stand', 'scrub', 'talk', 'over', 'stand', 'count', 'sit'];

function drawBather(pen: Pen, wear: Wear, what: Bath, look: Look, wood: string) {
  const base = { hip: [0, -0.46], neck: [0, -0.78], feet: [[-0.07, 0], [0.07, 0]] } as const;
  const jug = (color: string) => (p: Pen) => {
    p.poly(color, [[-0.08, -0.04], [0.08, -0.04], [0.06, 0.1], [-0.06, 0.1]]);
    p.line(deep(look, color, 0.4), 0.014, [-0.075, 0], [0.075, 0]);
  };
  if (what === 'over') drawPerson(pen, wear, { hip: [0, -0.48], neck: [0.03, -0.8], hands: [[-0.2, -0.62], [0.26, -0.66]], feet: [[-0.13, 0], [0.24, -0.2]], mood: 'open', nod: 0.16 });
  else if (what === 'count') drawPerson(pen, wear, { ...base, hands: [[-0.09, -0.62], [0.27, -0.6]], face: 0, mood: 'open', nod: 0.08 }, { held: [(p) => {
    for (let i = 0; i < 4; i++) p.line(wear.skin, 0.016, [(i - 1.5) * 0.018, -0.01], [(i - 1.5) * 0.026, -0.07]);
  }, null] });
  else if (what === 'jug') drawPerson(pen, wear, { ...base, hands: [[-0.1, -1.1], [0.14, -1.12]], face: 0, mood: 'shut' }, { held: [null, (p) => {
    p.at(-0.12, -0.04, 1, jug(wood), 2.7);
    for (const [x, y] of [[-0.15, 0.08], [-0.08, 0.14], [-0.2, 0.18]]) p.ball(near(look, 205, 0.7), x, y, 0.016, 0.03, 0, 0.01);
  }] });
  else if (what === 'sit') {
    pen.box(wood, -0.14, -0.24, 0.28, 0.07, 0.02);
    for (const x of [-0.1, 0.1]) pen.line(deep(look, wood, 0.3), 0.035, [x, -0.18], [x * 1.2, 0]);
    drawPerson(pen, wear, { hip: [0, -0.28], neck: [0.02, -0.6], hands: [[0.16, -0.36], [0.24, -0.42]], feet: [[0.26, 0], [0.32, 0]], mood: 'shut', arms: [-1, -1] }, { held: [null, (p) => p.box(near(look, 340, 0.72), -0.04, -0.03, 0.09, 0.05, 0.02)] });
  } else if (what === 'scrub') {
    drawPerson(pen, wear, { hip: [-0.1, -0.3], neck: [0.12, -0.5], hands: [[0.2, -0.2], [0.34, -0.22]], feet: [[-0.3, 0], [0.02, 0]], mood: 'smile', nod: 0.1 }, { held: [null, (p) => {
      p.box(wood, -0.08, 0.02, 0.17, 0.05, 0.02);
      for (let i = 0; i < 6; i++) p.line(look.pale, 0.014, [-0.065 + i * 0.026, 0.075], [-0.065 + i * 0.026, 0.12]);
    }] });
  } else if (what === 'talk') drawPerson(pen, wear, { ...base, hands: [[-0.16, -0.5], [0.24, -0.86]], feet: [[-0.07, 0], [0.08, 0]], mood: 'laugh' });
  else drawPerson(pen, wear, { ...base, hands: [[-0.08, -0.56], [0.08, -0.56]], face: 0, mood: 'smile' });
}

// scheme-mode: semantic — bg for the floor, foregrounds for octopuses, fish, borders and towels
export const bathMosaicOctopus: PatternGenerator = {
  name: 'bath-mosaic-octopus',
  displayName: 'Bath Mosaic Octopus',
  description:
    'On the floor of the old bath a mosaic octopus stretches its arms: one holds the soap, one an old slipper. Bathers in towels step over it, some stones are missing where it winked, and a child counts the arms once more.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const octopusSize = getParam(options, paramDefs, 'octopusSize');
    const stones = getParam(options, paramDefs, 'stones');
    const bathers = getParam(options, paramDefs, 'bathers');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, firstBath, firstHue, shape] = rolls(forkRand(rand), 5);
    const octopusAt = forkPlaces(rand);
    const batherAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.37 * octopusSize, 82);

    const colors = look.single ? [look.brights[0]] : look.brights.map((color) => toned(look, color, 0.46));
    const line = lerpColor(ink, colors[0], 0.06);
    const ground = night ? toned(look, bg, 0.2) : lerpColor(bg, near(look, 40, 0.8), look.single ? 0.05 : 0.18);
    const mortar = lerpColor(ground, ink, night ? 0.4 : 0.34);
    const blue = look.single ? toned(look, colors[0], night ? 0.7 : 0.3) : near(look, 205, night ? 0.6 : 0.4);
    const wood = near(look, 28, 0.46);
    const floor = new Mosaic(ctx, Math.max(0.056, 5 / pen.pixel) * stones);
    const s = floor.side;
    const [across, down] = [2.72, 2.16];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];

    // The floor in long rows that wave a little
    pen.flat(mortar, -halfX, -halfY, halfX * 2, halfY * 2);
    const tints = [ground, lerpColor(ground, pale, night ? 0.09 : 0.4), lerpColor(ground, blue, 0.14), ground];
    for (let j = Math.floor(-halfY / s) - 3; j * s < halfY + s * 3; j++) for (let i = Math.floor(-halfX / s) - 1; i * s < halfX + s; i++) {
      const x = (i + wrap(j, 2) * 0.5) * s;
      const y = j * s + Math.sin(x * 2.1 + shape * 6) * s * 1.2;
      const [a, b] = [wrap(i * 7 + j * 13 + ((i * j) & 7), 11), Math.cos(x * 2.1 + shape * 6) * s * 2.5];
      floor.lay(tints[a % 4], x, y, b);
    }
    floor.paint();

    const rowsFrom = Math.floor((-halfY - offY) / down) - 1;
    const cells: [number, number, number, number][] = [];
    for (let row = rowsFrom; row * down + offY < halfY + down; row++) for (let col = Math.floor((-halfX - offX) / across) - 2; col * across + offX < halfX + across; col++) cells.push([row, col, offX + (col + wrap(row, 2) * 0.5) * across, offY + row * down]);

    // Borders with running waves
    for (let row = rowsFrom; row * down + offY < halfY + down; row++) {
      const y = offY + (row + 0.5) * down + 0.02;
      const wave = 0.5;
      const edge = distinct(ground, [colors[wrap(row + Math.floor(firstHue * 7), colors.length)], ...colors, ink], 90);
      pen.flat(mortar, -halfX, y - 0.19, halfX * 2, 0.38);
      for (let i = Math.floor(-halfX / s) - 1; i * s < halfX + s; i++) for (const e of [-1, 1]) floor.lay(edge, i * s, y + e * 0.19, 0);
      for (let i = Math.floor((-halfX - offX) / wave) - 1; i * wave + offX < halfX + wave; i++) {
        const x = offX + i * wave;
        for (const [px, py, a] of evenSteps([[x - 0.06, y + 0.12], [x + 0.14, y + 0.1], [x + 0.26, y - 0.06], [x + 0.4, y - 0.1], [x + 0.47, y], [x + 0.38, y + 0.05]], [0.1], s)) floor.lay(blue, px, py, a);
        for (const [px, py, a] of evenSteps([[x + 0.02, y - 0.12], [x + 0.13, y - 0.03]], [0.1], s)) floor.lay(tints[1], px, py, a);
      }
    }
    floor.paint();

    // Fish and shells between the arms
    for (const [row, col, x0, y0] of cells) {
      const [hue, dx, dy, flip, kind] = rolls(octopusAt(row, col, 1), 5);
      const [x, y] = [x0 + across / 2 + (dx - 0.5) * 0.2, y0 - 0.42 + (dy - 0.5) * 0.24];
      if (Math.abs(x) > halfX + 0.6 || Math.abs(y) > halfY + 0.6) continue;
      const f = flip < 0.5 ? -1 : 1;
      const tone = distinct(ground, [colors[wrap(col * 2 + row + Math.floor(hue * 3), colors.length)], ...colors, ink], 100);
      const [dark, lit] = [deep(look, tone, 0.45), light(look, tone, 0.4)];
      if (kind < 0.7) {
        pen.disc(mortar, x, y, 0.36 + s, 0.17 + s);
        pen.facet(mortar, [x - f * 0.26, y], [x - f * 0.62, y - 0.24], [x - f * 0.62, y + 0.24]);
        layOval(floor, [x, y], 0.36 + s, 0.17 + s, (r, i) => (r === 0 ? tints[1] : r === 1 ? dark : (r + (i >> 1)) % 2 ? tone : lit));
        for (let k = 1; k * s < 0.32; k++) for (let j = -k; j <= k; j++) if (Math.abs(j) * s * 0.62 < 0.2) floor.lay(j % 2 ? dark : tone, x - f * (0.3 + k * s), y + j * s * 0.66, f * j * 0.08, s, s * 0.7);
        floor.paint();
        pen.disc(pale, x + f * 0.22, y - 0.035, Math.max(s * 0.8, 0.045));
        pen.disc(ink, x + f * 0.225, y - 0.035, Math.max(s * 0.42, 0.024));
      } else {
        // A fan shell
        pen.disc(mortar, x, y - 0.06, 0.3, 0.27);
        for (let k = 1; k * s < 0.34; k++) {
          const count = Math.max(2, Math.round((k * s * 2.5) / s));
          for (let i = 0; i <= count; i++) {
            const a = -Math.PI / 2 + ((i / count) * 2 - 1) * 1.15;
            floor.lay((k + 1) * s > 0.34 ? dark : (Math.floor(((i + 0.5) / (count + 1)) * 7) % 2) ? tone : lit, x + Math.cos(a) * k * s, y + 0.13 + Math.sin(a) * k * s, a);
          }
        }
        floor.paint();
      }
    }

    // The octopuses
    for (const [row, col, x0, y0] of cells) {
      if (Math.abs(x0) > halfX + 1.5 || Math.abs(y0) > halfY + 1.3) continue;
      const own = octopusAt(row, col);
      const [hue, dx, tilt, wink, thing] = rolls(own, 5);
      const bends = rolls(own, 16);
      const x = x0 + (dx - 0.5) * 0.14;
      const y = y0;
      const serial = col + row * 2;
      const main = distinct(ground, [colors[wrap(serial + Math.floor(firstHue * 7 + hue), colors.length)], ...colors, ink], 105);
      const tones: Tones = {
        dark: deep(look, main, night ? 0.35 : 0.5),
        body: [main, light(look, main, 0.14), main, deep(look, main, 0.12), light(look, main, 0.24)],
        belly: light(look, main, 0.3),
        cup: lerpColor(pale, main, 0.06),
        pale: tints[1],
        mortar,
      };
      const place = ([px, py]: Dot): Dot => [x + px, y + py + 0.08];
      const tips: Dot[] = [];
      for (let k = 0; k < 8; k++) {
        const side = k % 2 ? 1 : -1;
        const [a, b] = [bends[k * 2] - 0.5, bends[k * 2 + 1] - 0.5];
        const arm = ARMS[k >> 1].map(([px, py], i): Dot => place([side * (px + a * 0.05 * i), py * 0.93 + b * 0.05 * i]));
        layArm(floor, pen, arm, ARM_WIDTH, tones, side * (k < 2 ? -1 : 1));
        floor.paint();
        tips.push(arm[Math.min(4, arm.length - 1)]);
      }
      const head: Dot = place([(tilt - 0.5) * 0.12, -0.44]);
      const neck: Dot = place([0, 0.12]);
      pen.disc(mortar, neck[0], neck[1], 0.29, 0.2);
      layOval(floor, neck, 0.29, 0.2, (r, i) => tones.body[(i * 3 + r) % 5]);
      floor.paint();
      const [rx, ry] = [0.41, 0.5];
      pen.disc(mortar, head[0], head[1], rx + s, ry + s);
      layOval(floor, head, rx + s, ry + s, (r, i) => (r === 0 ? tones.pale : r === 1 ? tones.dark : r === 3 && i % 5 === 0 ? tones.cup : r % 3 === 1 ? tones.belly : tones.body[(i * 3 + r) % 5]));
      floor.paint();
      // Eyes. Where it winked the stones have come loose.
      const winks = wink < 0.45;
      for (const side of [-1, 1]) {
        const [ex, ey] = [head[0] + side * 0.17, head[1] + 0.17];
        const shut = winks && side > 0;
        if (shut) {
          pen.blob(lerpColor(mortar, ink, 0.25), [[ex - 0.17, ey - 0.06], [ex - 0.02, ey - 0.15], [ex + 0.16, ey - 0.1], [ex + 0.19, ey + 0.06], [ex + 0.05, ey + 0.13], [ex - 0.14, ey + 0.1]], 0);
          for (const [px, py, a] of evenSteps([[ex - 0.13, ey - 0.02], [ex, ey + 0.05], [ex + 0.13, ey - 0.02]], [0.1], s)) floor.lay(pale, px, py, a);
          for (const [px, py, a] of [[0.62, -0.3, 0.4], [0.7, -0.16, 1.1], [0.56, -0.08, 0.7], [0.78, -0.3, 0.2]]) {
            pen.at(head[0] + px * 0.9, head[1] + py, s * 1.1, (q) => {
              q.flat(withAlpha(ink, 0.35), -0.35, -0.3, 1, 1);
              q.box(main, -0.5, -0.5, 1, 1, 0.1, 0.12);
            }, a);
          }
        } else {
          layOval(floor, [ex, ey], Math.max(0.135, s * 2.4), Math.max(0.135, s * 2.4), (r) => (r === 0 ? tones.dark : pale));
          floor.paint();
          pen.disc(ink, ex + 0.012, ey + 0.012, 0.062, 0.07);
          pen.disc(pale, ex - 0.012, ey - 0.02, 0.02);
        }
      }
      for (const [px, py, a] of evenSteps([[head[0] - 0.09, head[1] + 0.32], [head[0], head[1] + 0.365], [head[0] + 0.09, head[1] + 0.32]], [0.1], Math.min(s, 0.06))) floor.lay(tones.dark, px, py, a, s, s * 0.8);
      floor.paint();

      // What it holds is real
      const [sx, sy] = tips[0];
      pen.at(sx + 0.08, sy - 0.02, 1, (p) => {
        p.disc(withAlpha(ink, 0.25), 0.02, 0.05, 0.17, 0.09);
        p.box(near(look, 340, 0.7), -0.15, -0.1, 0.3, 0.17, 0.07);
        p.box(light(look, near(look, 340, 0.7), 0.4), -0.1, -0.07, 0.2, 0.08, 0.04, 0);
        for (const [bx, by, r] of [[0.13, -0.13, 0.055], [0.2, -0.05, 0.036], [0.05, -0.17, 0.034], [0.17, -0.22, 0.028]]) p.ball(withAlpha(pale, 0.75), bx, by, r, r, 0, 0.01);
      }, (thing - 0.5) * 0.7);
      const [tx, ty] = tips[7];
      const sole = distinct(main, [colors[wrap(serial + 2, colors.length)], ...colors, pale], 90);
      pen.at(tx, ty, 1, (p) => {
        p.disc(withAlpha(ink, 0.25), 0.02, 0.04, 0.2, 0.09);
        p.ball(lerpColor(wood, pale, 0.3), 0, 0, 0.2, 0.085);
        p.form(sole, (c) => {
          c.moveTo(0, -0.1);
          c.quadraticCurveTo(0.26, -0.13, 0.22, 0.03);
          c.quadraticCurveTo(0.16, 0.12, 0, 0.09);
          c.quadraticCurveTo(0.06, 0, 0, -0.1);
        });
        p.ball(pale, 0.13, -0.04, 0.034);
      }, -0.5 + thing * 0.5);
    }

    // Bathers stand on it
    const guests: [number, () => void][] = [];
    for (const [row, col, x0, y0] of cells) [[-0.86, 0.5], [0.72, 0.62], [1.34, -0.16], [-0.06, 1.02], [-1.0, -0.42]].forEach(([gx, gy], k) => {
      const own = batherAt(row, col, k);
      const [there, dx, dy, flip, towel, hat, kind] = rolls(own, 7);
      const wear = wearOf(look, own, ground, colors);
      const [x, y] = [x0 + gx + (dx - 0.5) * 0.16, y0 + gy + (dy - 0.5) * 0.12];
      if (there > bathers || Math.abs(x) > halfX + 0.4 || y < -halfY - 0.1 || y > halfY + 0.8) return;
      const what = BATHS[wrap(col * 5 + row * 3 + k + Math.floor(firstBath * BATHS.length), BATHS.length)];
      const cloth = distinct(wear.skin, [colors[Math.floor(towel * colors.length)], ...colors, pale], 90);
      const wrapped = kind < 0.55;
      const child = what === 'count';
      const dress: Wear = {
        ...wear,
        top: wrapped ? cloth : wear.skin,
        low: cloth,
        trim: distinct(cloth, [pale, ink], 90),
        cloth: wrapped ? 1 + Math.floor(kind * 9) : 0,
        legs: 'skirt',
        sleeve: 0,
        shoe: wear.skin,
        hat: pick(['turban', 'none', 'swim', 'none', 'turban', 'band'] as const, hat),
        hatColor: distinct(wear.hair, [pale, cloth], 60),
        child,
      };
      guests.push([y, () => pen.at(x, y, child ? 0.5 : 0.62, (p) => {
        p.disc(withAlpha(ink, 0.3), 0.06, 0.01, 0.2, 0.055);
        drawBather(p, dress, what, look, wood);
      }, 0, flip < 0.5, 0.02)]);
    });
    guests.sort((a, b) => a[0] - b[0]);
    for (const [, draw] of guests) draw();

    // Steam
    for (const [row, col, x0, y0] of cells) {
      const [there, dx, size] = rolls(octopusAt(row, col, 3), 3);
      const [x, y] = [x0 + 0.3 + dx * 1.2, y0 + 0.98];
      if (there > 0.6 || Math.abs(x) > halfX + 1 || Math.abs(y) > halfY + 0.6) continue;
      pen.at(x, y, 0.7 + size * 0.4, (p) => {
        const puff = (c: Ctx) => {
          for (const [px, py, r] of [[-0.42, 0, 0.13], [-0.2, -0.08, 0.19], [0.06, -0.12, 0.23], [0.3, -0.04, 0.17], [0.48, 0.02, 0.11]]) {
            c.moveTo(px + r, py);
            c.arc(px, py, r, 0, TAU);
          }
          c.rect(-0.42, -0.02, 0.9, 0.15);
        };
        p.form(withAlpha(pale, night ? 0.3 : 0.72), puff, 0);
        for (const [px, py, r] of [[-0.18, -0.06, 0.1], [0.08, -0.1, 0.13], [0.31, -0.02, 0.09]]) p.arc(withAlpha(line, 0.5), 0.016, px, py, r, 2.9, 5.4);
      });
    }
    ctx.restore();
  },
};
