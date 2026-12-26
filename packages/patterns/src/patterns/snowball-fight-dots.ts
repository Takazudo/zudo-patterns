import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ballSize', label: 'Ball Size', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'teams', label: 'Teams', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'winterStreet', label: 'Winter Street', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Snow ─────────

interface Winter {
  look: Look;
  line: string;
  snow: string;
  blue: string;
  wood: string;
  gold: string;
  colors: readonly string[];
}

/** A round ball of snow with a shaded side */
function drawBall(pen: Pen, { snow, blue, line }: Winter, x: number, y: number, r: number) {
  pen.form(snow, (c) => c.arc(x, y, r, 0, TAU), Math.min(pen.rim, r * 0.24), line);
  pen.form(blue, (c) => {
    c.arc(x, y, r * 0.93, -0.35, Math.PI * 0.86);
    c.quadraticCurveTo(x + r * 0.16, y + r * 0.5, x + r * 0.87, y - r * 0.32);
    c.closePath();
  }, 0);
  if (r * pen.pixel > 5) pen.disc(blue, x - r * 0.34, y - r * 0.3, r * 0.14);
}
/** A ball that has just hit something */
function drawBurst(pen: Pen, { snow, blue, line }: Winter, x: number, y: number, r: number, turn: number) {
  const star = (by: number): Dot[] => Array.from({ length: 18 }, (_, i): Dot => polar(by * (i % 2 ? 0.56 : i % 4 ? 1 : 1.28), turn + i * TAU / 18, x, y));
  pen.form(snow, (c) => traceSmooth(c, star(r)), Math.min(pen.rim, r * 0.16), line);
  pen.form(blue, (c) => traceSmooth(c, star(r * 0.52)), 0);
  pen.disc(snow, x, y, r * 0.24);
  for (let i = 0; i < 6; i++) pen.ball(snow, ...polar(r * (1.62 + (i % 3) * 0.16), turn + 0.3 + i * 1.047, x, y), r * (0.13 + (i % 2) * 0.07), undefined, 0, Math.min(pen.rim, r * 0.08));
}
const drawPile = (pen: Pen, winter: Winter, x: number, y: number, r: number, rows = 3) => {
  for (let k = 0; k < rows; k++) for (let i = 0; i < rows - k; i++) drawBall(pen, winter, x + (i - (rows - k - 1) / 2) * r * 1.9, y - r - k * r * 1.6, r);
};
const drift = (x: number, y: number, w: number, h: number) => (c: Ctx) => {
  c.moveTo(x - w / 2, y);
  c.bezierCurveTo(x - w * 0.45, y - h * 1.1, x - w * 0.16, y - h * 1.2, x, y - h);
  c.bezierCurveTo(x + w * 0.2, y - h * 1.3, x + w * 0.46, y - h * 0.8, x + w / 2, y);
  c.closePath();
};

function drawHouse(pen: Pen, winter: Winter, wide: number, high: number, wall: string, trim: string, kind: number, detail: boolean) {
  const { look, line, snow, blue, wood, gold } = winter;
  const roof = deep(look, distinct(wall, [near(look, 14, 0.36), look.ink], 50), 0.25);
  const top = -high - wide * 0.34;
  pen.poly(wall, [[0, 0], [0, -high], [wide / 2, top], [wide, -high], [wide, 0]]);
  if (detail) for (let i = 1; i < 6; i++) pen.line(deep(look, wall, 0.12), 0.016, [0.02, (-high * i) / 6], [wide - 0.02, (-high * i) / 6]);
  // Chimney, roof and the thick snow on it
  pen.box(roof, wide * 0.73, top + 0.02, 0.15, 0.36);
  pen.ball(snow, wide * 0.73 + 0.075, top + 0.01, 0.115, 0.055);
  pen.limb(roof, [[-0.1, -high + 0.07], [wide / 2, top], [wide + 0.1, -high + 0.07]], [0.05, 0.05, 0.05]);
  const caps: Dot[] = [[-0.17, -high + 0.02], [wide * 0.2, -high - wide * 0.23], [wide / 2, top - 0.13], [wide * 0.8, -high - wide * 0.23], [wide + 0.17, -high + 0.02], [wide + 0.07, -high + 0.07], [wide * 0.86, -high - 0.02], [wide * 0.74, -high - 0.05], [wide * 0.62, top + 0.17], [wide / 2, top + 0.07], [wide * 0.36, top + 0.2], [wide * 0.24, -high - 0.05], [wide * 0.12, -high - 0.02], [-0.07, -high + 0.07]];
  pen.blob(snow, caps);
  pen.curve(blue, 0.03, [[wide * 0.08, -high + 0.0], [wide * 0.24, -high - 0.1], [wide * 0.37, top + 0.15]]);
  const window = (x: number, y: number, w: number, h: number) => {
    pen.box(trim, x - w / 2 - 0.035, y - h - 0.035, w + 0.07, h + 0.07, 0.02);
    pen.box(gold, x - w / 2, y - h, w, h, 0.01, 0.012);
    pen.line(trim, 0.028, [x, y - h], [x, y]);
    pen.line(trim, 0.028, [x - w / 2, y - h * 0.55], [x + w / 2, y - h * 0.55]);
    pen.ball(snow, x, y + 0.03, w * 0.68, 0.045);
  };
  const door = wide * (kind < 0.5 ? 0.27 : 0.73);
  pen.box(trim, door - 0.19, -0.62, 0.38, 0.62, [0.19, 0.19, 0, 0]);
  pen.box(wood, door - 0.145, -0.57, 0.29, 0.57, [0.145, 0.145, 0, 0], 0.014);
  pen.ball(near(look, 130, 0.38), door, -0.36, 0.085, undefined, 0, 0.012);
  pen.disc(wood, door, -0.36, 0.036);
  pen.disc(near(look, 4, 0.5), door, -0.285, 0.03);
  pen.disc(line, door + 0.1, -0.2, 0.018);
  window(wide - door, -0.24, 0.32, 0.32);
  if (high > 0.95) for (const k of [0.27, 0.73]) window(wide * k, -0.72, 0.22, 0.2);
  pen.ball(gold, wide / 2, -high - 0.05, 0.09, undefined, 0, 0.02);
}

type Scene = 'fort' | 'postman' | 'snowman' | 'hat' | 'trays' | 'dog' | 'soup' | 'sledge' | 'granny' | 'duel';
/** Each with its width and the way it faces */
const SCENES: readonly [Scene, number][] = [['fort', 1.75], ['postman', 0.95], ['duel', 1.6], ['dog', 1.0], ['trays', 1.75], ['snowman', 1.5], ['hat', 1.45], ['soup', 1.6], ['sledge', 1.75], ['granny', 1.0]];
const FULL = SCENES.reduce((sum, [, wide]) => sum + wide, 0);

// scheme-mode: semantic — bg tints the snow, foregrounds for houses, coats and trays
export const snowballFightDots: PatternGenerator = {
  name: 'snowball-fight-dots',
  displayName: 'Snowball Fight Dots',
  description:
    'The whole street throws snowballs, which fly in dotted arcs past the lit houses. The postman holds up a lid, a snowman has changed sides, one ball has a hat now, two mothers build a wall of trays, a dog has caught one, and one has landed in the soup.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ballSize = getParam(options, paramDefs, 'ballSize');
    const teams = getParam(options, paramDefs, 'teams');
    const winterStreet = getParam(options, paramDefs, 'winterStreet');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, firstScene, firstHue, slideHouse] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const houseAt = forkPlaces(rand);
    const ballAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.245, 58);

    const colors = look.brights.map((color) => toned(look, color, night ? 0.52 : 0.46));
    const cold = look.single ? look.brights[0] : nearestHue(look.brights, 212);
    const ground = toned(look, lerpColor(cold, bg, 0.3), night ? 0.36 : 0.74);
    const line = lerpColor(ink, cold, 0.1);
    const snow = lerpColor(pale, cold, 0.03);
    const blue = lerpColor(toned(look, cold, 0.72), pale, 0.3);
    const gold = look.single ? lerpColor(ink, pale, 0.86) : near(look, 46, 0.8);
    const wood = look.single ? toned(look, look.brights[0], 0.3) : near(look, 24, 0.34);
    const winter: Winter = { look, line, snow, blue, wood, gold, colors };
    const down = 2.36;
    const offY = (slideY - 0.5) * down + 0.5;
    const ballR = 0.088 * ballSize;
    pen.flat(ground, -halfX, -halfY, halfX * 2, halfY * 2);
    const [teamA, teamB] = [colors[Math.floor(firstHue * colors.length)], distinct(colors[Math.floor(firstHue * colors.length)], [...colors, pale, ink], 90)];

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + down; row++) {
      const base = offY + row * down;
      if (base - 2.7 > halfY || base + 0.6 < -halfY) continue;
      const back = base - 0.42;
      // Houses, trees and lamps
      const step = 1.72;
      const slideH = slideHouse * step + row * 0.77;
      for (let i = Math.floor((-halfX - slideH) / step) - 1; i * step + slideH < halfX + 0.4; i++) {
        const x = i * step + slideH;
        const [there, hue, kind, tall, trimHue] = rolls(houseAt(row, i), 5);
        pen.form(deep(look, ground, 0.12), drift(x + 0.8, back + 0.12, 1.9, 0.2), 0);
        if (there < winterStreet) {
          const wall = colors[wrap(Math.floor(hue * 2) + i * 2 + row, colors.length)];
          const trim = distinct(wall, [trimHue < 0.6 ? pale : colors[Math.floor(trimHue * colors.length)], pale, ink], 80);
          pen.at(x + 0.14, back, 0.9, (p) => drawHouse(p, winter, 1.26 + kind * 0.1, 0.8 + tall * 0.34, wall, trim, trimHue, pen.pixel > 70));
        } else {
          // Fir trees where no house stands
          for (const [dx, h] of [[0.35, 1.2 + tall * 0.2], [1.02, 0.9 + kind * 0.3]]) {
            pen.flat(wood, x + dx - 0.05, back - 0.2, 0.1, 0.22);
            for (let k = 0; k < 3; k++) {
              const [w, y] = [0.38 - k * 0.09, back - 0.14 - (k * h) / 3.4];
              pen.poly(near(look, 140, 0.36), [[x + dx - w, y], [x + dx, y - h * 0.46], [x + dx + w, y]]);
              pen.blob(snow, [[x + dx - w * 0.52, y - h * 0.18], [x + dx, y - h * 0.48], [x + dx + w * 0.52, y - h * 0.18], [x + dx + w * 0.2, y - h * 0.2], [x + dx, y - h * 0.13], [x + dx - w * 0.24, y - h * 0.21]], 0.012);
            }
          }
        }
        // Lamp
        const lx = x - 0.06;
        pen.disc(withAlpha(gold, 0.28), lx, back - 1.02, 0.26);
        pen.line(line, 0.05, [lx, back + 0.1], [lx, back - 0.9]);
        pen.box(line, lx - 0.07, back + 0.04, 0.14, 0.08, 0.02, 0);
        pen.poly(gold, [[lx - 0.07, back - 0.88], [lx - 0.1, back - 1.12], [lx + 0.1, back - 1.12], [lx + 0.07, back - 0.88]], 0.02);
        pen.ball(snow, lx, back - 1.14, 0.14, 0.055);
      }
      pen.flat(ground, -halfX, back + 0.08, halfX * 2, 0.75);
      // Footprints and small heaps
      const slideF = slideX * 0.6 + row * 0.23;
      for (let i = Math.floor((-halfX - slideF) / 0.6) - 1; i * 0.6 + slideF < halfX; i++) {
        const [dx, dy, kind] = rolls(ballAt(row, i, 3), 3);
        const [x, y] = [i * 0.6 + slideF + dx * 0.3, base + 0.06 + dy * 0.3];
        if (kind < 0.55) for (let k = 0; k < 3; k++) pen.disc(deep(look, ground, 0.2), x + k * 0.13, y + (k % 2) * 0.05, 0.036, 0.02);
        else pen.form(snow, drift(x + 0.1, y, 0.3 + kind * 0.2, 0.06), 0);
      }

      const slide = slideX * FULL + row * FULL * 0.39;
      const flights: [Dot, Dot, number, number, number][] = [];
      const scenes: (() => void)[] = [];
      const first = Math.floor(firstScene * SCENES.length);
      for (let loop = Math.floor((-halfX - slide) / FULL) - 1; loop * FULL + slide < halfX + 2; loop++) {
        let at = slide + loop * FULL;
        SCENES.forEach((_, k) => {
          const [scene, wide] = SCENES[(k + first) % SCENES.length];
          const x = at + wide / 2;
          at += wide;
          if (Math.abs(x) > halfX + 4.6) return;
          const [there, flip, low, far, high, hue, hit] = rolls(placeAt(row, loop, k), 7);
          if (there > teams) return;
          const mirror = flip < 0.5;
          const side = mirror ? -1 : 1;
          const y = base + (low - 0.4) * 0.16;
          const team = mirror ? teamA : teamB;
          const people = wearAt(row, loop, k);
          const wearer = (more: Partial<Wear> = {}): Wear => {
            const wear = wearOf(look, people, ground, colors);
            const roll = people();
            return { ...wear, sleeve: 0.95, legs: wear.legs === 'shorts' ? 'trousers' : wear.legs, cloth: wear.cloth || 2, hat: pick(['bobble', 'bobble', 'scarf', 'cap', 'band', 'none'] as const, roll), ...more };
          };
          const start: Partial<Record<Scene, Dot>> = { fort: [-0.32, -1.02], snowman: [0.55, -1.09], duel: [-0.6, -1.06], sledge: [-0.36, -1.0], granny: [-0.14, -1.02] };
          const hand = start[scene];
          if (hand) {
            const x0 = x + side * hand[0] * 1.1;
            flights.push([[x0, y + hand[1] * 1.1], [x0 + side * (2.3 + far * 1.5), y - 0.25 - hit * 0.5], 0.85 + high * 0.4, hue, hit]);
          }
          if (Math.abs(x) > halfX + 1.8) return;
          scenes.push(() => pen.at(x, y, 1.1, (p) => {
            const mitten = (color: string, more?: (h: Pen) => void) => (h: Pen) => {
              h.ball(color, 0, 0, 0.062, 0.07);
              more?.(h);
            };
            const holding = (r = 0.1) => (h: Pen) => drawBall(h, winter, 0, -0.1, r * ballSize);
            const stand = (wear: Wear, dx: number, dy: number, size: number, pose: Pose, extra: Extras = {}, back_ = false, scarf = team) => {
              p.disc(withAlpha(ink, 0.18), dx, dy, 0.2 * size, 0.03);
              const knit = distinct(wear.top, [scarf, wear.trim, pale, ink], 80);
              const [one, two] = extra.held ?? [null, null];
              const mitt = distinct(wear.top, [scarf, pale, ink], 80);
              p.at(dx, dy, size, (q) => drawPerson(q, wear, pose, {
                ...extra,
                held: [mitten(mitt, one ?? undefined), mitten(mitt, two ?? undefined)],
                chest: (c) => {
                  extra.chest?.(c);
                  c.limb(knit, [[-0.03, 0.02], [-0.06, 0.14], [-0.05, 0.27]], [0.026, 0.03, 0.034]);
                  c.limb(knit, [[-0.08, -0.01], [0, 0.03], [0.08, -0.01]], [0.034, 0.042, 0.034]);
                  for (const t of [0.15, 0.22]) c.line(distinct(knit, [pale, ink], 80), 0.018, [-0.085, t], [-0.03, t + 0.005]);
                },
              }), 0, back_, 0.024);
            };
            const throwing: Pose = { hip: [0, -0.46], neck: [-0.05, -0.78], hands: [[0.3, -0.84], [-0.26, -1.08]], feet: [[0.2, 0], [-0.14, 0]], arms: [-1, 1], mood: 'laugh' };
            const child = (): Wear => wearer({ child: true, legs: 'trousers' });

            if (scene === 'fort') {
              // A fort of snow blocks with a pennant
              stand(child(), -0.32, -0.12, 0.66, throwing, { held: [null, holding()] });
              stand(child(), 0.34, -0.12, 0.62, { hip: [0, -0.44], neck: [0.03, -0.75], hands: [[0.17, -0.62], [0.25, -0.62]], feet: [[-0.06, 0], [0.06, 0]], mood: 'puff' }, { held: [null, (h) => drawBall(h, winter, -0.04, -0.04, 0.1 * ballSize)] });
              p.line(wood, 0.04, [0.72, 0], [0.72, -1.08]);
              p.poly(team, [[0.72, -1.08], [0.34, -0.97], [0.72, -0.84]]);
              for (let r = 0; r < 3; r++) for (let i = 0; i < 5 - (r === 2 ? 1 : 0); i++) {
                if (r === 2 && i % 2) continue;
                p.box(i % 2 === r % 2 ? snow : lerpColor(snow, blue, 0.4), -0.78 + i * 0.32 + (r % 2) * 0.08, 0.06 - (r + 1) * 0.17, 0.32, 0.17, 0.04);
              }
              drawPile(p, winter, -0.92, 0.1, 0.075 * ballSize);
            } else if (scene === 'postman') {
              // The lid of a bin is a good shield
              const coat = near(look, 214, 0.34);
              const post: Wear = { ...wearer(), top: coat, low: deep(look, coat, 0.3), trim: gold, hat: 'cap', hatColor: coat, cloth: 3, legs: 'trousers' };
              stand(post, 0, 0, 0.86, { hip: [-0.04, -0.47], neck: [-0.02, -0.79], hands: [[-0.16, -0.5], [0.24, -0.72]], feet: [[-0.18, 0], [0.12, 0]], legs: [1, 1], mood: 'open' }, {
                chest: (c) => {
                  c.line(wood, 0.04, [-0.12, 0.02], [0.14, 0.32]);
                  c.box(wood, -0.3, 0.26, 0.28, 0.22, 0.03);
                  for (const s of [0, 1]) c.poly(pale, [[-0.27 + s * 0.1, 0.27], [-0.25 + s * 0.1, 0.14], [-0.1 + s * 0.1, 0.16], [-0.12 + s * 0.1, 0.27]], 0.012);
                },
                held: [null, (h) => {
                  const lid = lerpColor(ink, pale, 0.62);
                  h.ball(lid, 0.1, 0, 0.2, 0.36);
                  h.arc(deep(look, lid, 0.3), 0.025, 0.1, 0, 0.13, 0, TAU);
                  h.limb(lid, [[0.09, -0.08], [0.0, 0], [0.09, 0.08]], [0.02, 0.025, 0.02]);
                }],
              });
              drawBurst(p, winter, 0.37, -0.74, 0.15 * ballSize ** 0.5, hue * 6);
            } else if (scene === 'snowman') {
              // He has changed sides
              for (const [cy, r] of [[-0.24, 0.31], [-0.65, 0.23]]) {
                p.ball(snow, 0.22, cy, r, r * 0.95);
                p.form(blue, (c) => {
                  c.ellipse(0.22, cy, r * 0.93, r * 0.88, 0, -0.3, 2.3);
                  c.quadraticCurveTo(0.28, cy + r * 0.5, 0.22 + r * 0.88, cy - r * 0.26);
                  c.closePath();
                }, 0);
              }
              for (const cy of [-0.18, -0.32, -0.6]) p.disc(line, 0.25, cy, 0.032);
              p.limb(wood, [[0.4, -0.7], [0.56, -0.8], [0.55, -0.98]], [0.03, 0.026, 0.022]);
              p.limb(wood, [[0.06, -0.66], [-0.08, -0.56], [0.02, -0.46]], [0.03, 0.026, 0.022]);
              for (const s of [-1, 1]) p.line(wood, 0.03, [0.55, -0.97], [0.55 + s * 0.07, -1.05]);
              drawBall(p, winter, 0.55, -1.09, 0.1 * ballSize);
              p.at(0.22, -0.98, 0.19, (h) => {
                h.ball(snow, 0, 0, 1);
                h.disc(blue, -0.42, 0.5, 0.4, 0.3, 0.6);
                for (const e of [0.12, 0.62]) {
                  h.disc(line, e, -0.18, 0.13);
                  h.line(line, 0.12, [e - 0.2, -0.56 + (e > 0.3 ? 0.14 : 0)], [e + 0.18, -0.42 - (e > 0.3 ? 0.14 : 0)]);
                }
                h.poly(near(look, 26, 0.6), [[0.4, 0], [1.5, 0.2], [0.4, 0.34]]);
                h.arc(line, 0.12, 0.3, 0.3, 0.36, 0.5, 2.4);
                drawHat(h, 'top', line, false);
              }, 0, false, 0.11);
              const scarf = distinct(snow, [mirror ? teamB : teamA], 40);
              p.limb(scarf, [[0.03, -0.81], [0.22, -0.77], [0.41, -0.82]], [0.055, 0.06, 0.055]);
              p.limb(scarf, [[0.1, -0.78], [0.04, -0.6], [0.08, -0.46]], [0.05, 0.055, 0.06]);
              stand(child(), -0.42, 0.06, 0.62, { hip: [0, -0.4], neck: [-0.04, -0.71], hands: [[-0.2, -0.98], [0.2, -0.96]], feet: [[-0.1, 0], [0.12, 0]], arms: [1, -1], face: 1, mood: 'open' });
            } else if (scene === 'hat') {
              // The ball has a hat now
              const r = 0.27 * ballSize ** 0.4;
              p.disc(withAlpha(ink, 0.18), 0.34, 0.02, 0.3, 0.05);
              drawBall(p, winter, 0.34, -r, r);
              p.at(0.34, -r * 1.5, r * 0.78, (h) => drawHat(h, 'top', line, true), 0.14, false, 0.08);
              stand({ ...wearer(), style: 6, hat: 'none', glasses: line, old: true, legs: 'trousers' }, -0.36, 0, 0.84, { hip: [0, -0.47], neck: [0.02, -0.79], hands: [[0.32, -0.66], [0.08, -1.22]], feet: [[-0.08, 0], [0.1, 0]], arms: [-1, 1], mood: 'open' });
              for (const s of [-1, 1]) p.curve(line, 0.024, [[0.34 + s * 0.38, -0.5], [0.34 + s * 0.45, -0.6], [0.34 + s * 0.4, -0.7]]);
            } else if (scene === 'trays') {
              // Two mothers build a wall of trays
              stand(wearer({ style: 2, legs: 'skirt', hat: 'none' }), -0.42, 0, 0.84, { hip: [0, -0.46], neck: [0.04, -0.78], hands: [[0.24, -0.84], [0.32, -0.8]], feet: [[-0.1, 0], [0.1, 0]], arms: [-1, -1], mood: 'smile' });
              stand(wearer({ hat: 'scarf', legs: 'skirt' }), 0.66, 0, 0.84, { hip: [0, -0.47], neck: [0.02, -0.79], hands: [[0.27, -0.92], [0.3, -0.72]], feet: [[-0.08, 0], [0.1, 0]], arms: [-1, -1], mood: 'laugh' }, {}, true);
              for (let i = 0; i < 9; i++) {
                const [tx, ty] = [-0.08 + (i % 3) * 0.2 + (Math.floor(i / 3) % 2) * 0.03, -0.13 - Math.floor(i / 3) * 0.26];
                const tray = colors[wrap(i * 2 + Math.floor(hue * 9), colors.length)];
                p.box(tray, tx - 0.1, ty - 0.13, 0.2, 0.26, 0.05);
                const inner = distinct(tray, [pale, ink], 80);
                p.stroke(inner, 0.02, (c) => c.roundRect(tx - 0.065, ty - 0.095, 0.13, 0.19, 0.03));
                if (i % 2) p.disc(inner, tx, ty, 0.034);
                else for (const s of [-0.03, 0.03]) p.line(inner, 0.018, [tx - 0.03, ty + s], [tx + 0.03, ty + s]);
              }
              p.box(gold, 0.02, -0.99, 0.28, 0.2, 0.05);
              p.stroke(wood, 0.02, (c) => c.roundRect(0.06, -0.955, 0.2, 0.13, 0.03));
              drawBurst(p, winter, 0.3, -0.42, 0.14 * ballSize ** 0.5, hue * 6);
            } else if (scene === 'dog') {
              // Caught, and very cold
              const coat = pick([near(look, 24, 0.56), lerpColor(ink, pale, 0.86), lerpColor(ink, pale, 0.2), near(look, 18, 0.4)], hue);
              const spot = distinct(coat, [near(look, 20, 0.4), pale, ink], 70);
              p.disc(withAlpha(ink, 0.18), 0, 0.03, 0.34, 0.04);
              p.limb(coat, [[-0.3, -0.46], [-0.46, -0.6], [-0.44, -0.78]], [0.05, 0.04, 0.03]);
              for (const [fx, fy, tx, ty] of [[-0.22, -0.32, -0.36, -0.1], [-0.12, -0.32, -0.2, -0.08], [0.2, -0.42, 0.34, -0.24], [0.12, -0.38, 0.22, -0.18]]) p.limb(coat, [[fx, fy], [tx, ty]], [0.075, 0.05]);
              p.blob(coat, [[-0.34, -0.5], [0.02, -0.62], [0.3, -0.68], [0.34, -0.44], [0.06, -0.32], [-0.28, -0.26]]);
              p.disc(spot, -0.1, -0.5, 0.11, 0.075, -0.1);
              p.limb(team, [[0.16, -0.66], [0.26, -0.6], [0.38, -0.6]], [0.05, 0.055, 0.05]);
              p.at(0.32, -0.82, 0.19, (h) => {
                h.ball(coat, 0, 0, 1, 0.95);
                h.limb(coat, [[0.5, 0.0], [1.3, -0.14]], [0.42, 0.24]);
                h.ball(line, 1.5, -0.28, 0.2, 0.16);
                h.limb(coat, [[0.3, 0.62], [0.96, 0.92]], [0.26, 0.16]);
                h.blob(spot, [[-0.5, -0.8], [-1.3, -1.0], [-1.7, -0.3], [-1.0, -0.1]]);
                for (const e of [0.05, 0.58]) {
                  h.ball(pale, e, -0.44, 0.28, 0.34, 0, 0.08);
                  h.disc(line, e + 0.09, -0.4, 0.11);
                }
              }, -0.1, false, 0.1);
              drawBall(p, winter, 0.55, -0.74, 0.095 * ballSize);
              for (const [dx, dy] of [[0.5, -1.16], [0.66, -1.08], [0.76, -0.94]]) p.line(line, 0.024, [dx, dy], [dx + (dx - 0.4) * 0.3, dy - 0.07]);
            } else if (scene === 'soup') {
              // One lands in the soup
              const cook = { ...wearer(), top: pale, trim: team, hat: 'baker' as const, hatColor: snow, cloth: 0 };
              stand(cook, -0.1, -0.1, 0.84, { hip: [0, -0.47], neck: [-0.02, -0.79], hands: [[-0.3, -1.0], [0.24, -1.08]], feet: [[-0.06, 0], [0.06, 0]], arms: [1, -1], face: 0, mood: 'open' }, { held: [null, (h) => {
                h.line(wood, 0.032, [0, 0.08], [0.06, -0.24]);
                h.ball(wood, 0.07, -0.27, 0.06, 0.045);
              }] });
              p.box(distinct(ground, [team, ...colors], 80), -0.66, -0.38, 1.32, 0.4, 0.02);
              for (let i = 0; i < 5; i++) p.poly(pale, [[-0.62 + i * 0.26, -0.37], [-0.42 + i * 0.26, -0.37], [-0.52 + i * 0.26, -0.2]], 0.014);
              const pot = lerpColor(ink, pale, 0.28);
              const soup = near(look, 28, 0.6);
              p.box(pot, 0.14, -0.7, 0.42, 0.33, [0.03, 0.03, 0.1, 0.1]);
              p.ball(soup, 0.35, -0.7, 0.23, 0.06);
              for (const [a, h] of [[-0.8, 0.2], [-0.3, 0.32], [0.35, 0.3], [0.85, 0.18]]) p.limb(soup, [[0.35 + a * 0.12, -0.7], [0.35 + a * 0.2, -0.7 - h * 0.6], [0.35 + a * 0.3, -0.7 - h]], [0.03, 0.025, 0.04], 0.018);
              drawBall(p, winter, 0.35, -0.76, 0.12 * ballSize);
              for (const bx of [-0.5, -0.3]) {
                p.form(gold, (c) => {
                  c.arc(bx, -0.47, 0.09, 0, Math.PI);
                  c.closePath();
                });
                p.disc(soup, bx, -0.475, 0.07, 0.018);
              }
            } else if (scene === 'sledge') {
              // More balls are coming on the sledge
              stand(child(), 0.62, 0, 0.66, { hip: [0, -0.45], neck: [0.12, -0.74], hands: [[-0.1, -0.5], [-0.14, -0.52]], feet: [[0.2, 0], [-0.2, 0]], arms: [-1, -1], mood: 'puff' });
              p.curve(line, 0.024, [[0.53, -0.35], [0.36, -0.26], [0.2, -0.16]]);
              p.limb(team, [[-0.76, -0.02], [0.1, -0.02], [0.24, -0.1], [0.18, -0.2]], [0.025, 0.025, 0.025, 0.025]);
              for (const lx of [-0.56, -0.06]) p.line(wood, 0.045, [lx, -0.03], [lx, -0.16]);
              p.box(wood, -0.74, -0.21, 0.88, 0.07, 0.03);
              stand(child(), -0.2, -0.2, 0.62, throwing, { held: [null, holding()] });
              drawPile(p, winter, -0.54, -0.2, 0.08 * ballSize);
            } else if (scene === 'granny') {
              // Nobody throws as well as she does
              stand({ ...wearer(), hair: lerpColor(ink, pale, 0.82), style: 2, hat: 'none', old: true, legs: 'skirt', glasses: line }, 0.08, 0, 0.82, throwing, { held: [null, holding(0.12)] });
              p.box(near(look, 34, 0.5), -0.44, -0.18, 0.26, 0.2, [0.02, 0.02, 0.06, 0.06]);
              for (const [bx, by] of [[-0.39, -0.2], [-0.25, -0.2], [-0.32, -0.3]]) drawBall(p, winter, bx, by, 0.08 * ballSize);
            } else {
              // One throws, the other gets it in the neck
              stand(wearer(), -0.4, 0, 0.86, throwing, { held: [null, holding()] });
              stand(wearer(), 0.46, 0.04, 0.84, { hip: [0, -0.4], neck: [0.12, -0.68], hands: [[0.34, -0.72], [-0.02, -0.98]], feet: [[0.18, 0], [-0.14, 0]], arms: [-1, 1], legs: [1, 1], mood: 'shut', nod: 0.12 }, {}, false, mirror ? teamB : teamA);
              drawBurst(p, winter, 0.36, -0.74, 0.14 * ballSize ** 0.5, hue * 6);
            }
          }, 0, mirror, 0.02));
        });
      }
      // The balls fly in dotted arcs, then the people stand before them
      for (const [from, to, high, roll, hit] of flights) {
        const count = 8;
        const fly = (t: number): Dot => {
          const [x, y] = between(from, to, t);
          return [x, y - Math.sin(t * Math.PI) * high];
        };
        for (let i = 1; i <= count; i++) {
          for (const k of [1 / 3, 2 / 3]) pen.ball(snow, ...fly((i - k) / count), ballR * 0.26, undefined, 0, 0.012);
          const [x, y] = fly(i / count);
          if (i === count && hit < 0.62) drawBurst(pen, winter, x, y, ballR * 2.1, roll * 6);
          else drawBall(pen, winter, x, y, ballR * (0.72 + (i / count) * 0.72));
        }
      }
      for (const scene of scenes) scene();
    }
    ctx.restore();
  },
};
