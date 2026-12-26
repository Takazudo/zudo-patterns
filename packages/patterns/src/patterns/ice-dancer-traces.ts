import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'traceSize', label: 'Trace Size', min: 0.75, max: 1.12, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'figures', label: 'Figures', min: 0.5, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'skaters', label: 'Skaters', min: 0.25, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** Usual ways to stand and sit; hands are added per person */
const STAND = { hip: [0, -0.46], neck: [0, -0.78], feet: [[-0.07, 0], [0.07, 0]] } as const;

// ── Traces on the ice, from -1 to 1 each way. The dancer stands at the last point. ─────────

const along = (n: number, at: (t: number) => Dot): Dot[] => Array.from({ length: n + 1 }, (_, i) => at(i / n));
type Trace = 'heart' | 'eight' | 'rose' | 'spiral' | 'loops' | 'star' | 'comma' | 'knot' | 'waves';
const TRACES: Record<Trace, readonly Dot[]> = {
  heart: along(56, (t) => {
    const a = t * TAU + Math.PI;
    return [Math.sin(a) ** 3 * 0.98, -(0.8 * Math.cos(a) - 0.32 * Math.cos(2 * a) - 0.13 * Math.cos(3 * a) - 0.06 * Math.cos(4 * a)) * 0.95 + 0.02];
  }),
  // Two eights, one almost on the other
  eight: along(90, (t) => [Math.sin(t * TAU * 2) * (0.94 - t * 0.12), Math.sin(t * TAU * 4) * (0.72 - t * 0.1)]),
  rose: along(200, (t) => polar(0.98 * Math.cos(5 * t * Math.PI), t * Math.PI + 0.31)),
  spiral: along(180, (t) => polar(0.98 - t * 0.86, t * TAU * 3.75 + 0.5)),
  // A ring made of loops
  loops: along(300, (t) => {
    const a = t * TAU;
    return [0.66 * Math.cos(a) + 0.32 * Math.cos(9 * a), 0.66 * Math.sin(a) + 0.32 * Math.sin(9 * a)];
  }),
  star: along(200, (t) => {
    const a = t * TAU * 2;
    return [0.62 * Math.cos(a) + 0.38 * Math.cos(1.5 * a), 0.62 * Math.sin(a) - 0.38 * Math.sin(1.5 * a)];
  }),
  comma: along(30, (t) => polar(0.16 + t * 0.62, -0.6 + t * 3.6, 0.0, -0.3 + t * 0.3)),
  knot: along(110, (t) => [Math.sin(t * TAU * 3 + 0.6) * 0.95, Math.sin(t * TAU * 2) * 0.92]),
  waves: along(90, (t) => [-1 + t * 2 + 0.17 * Math.sin(t * TAU * 5), 0.5 * Math.cos(t * TAU * 5)]),
};

/** A pose with blades: from the side, in front or in the air */
const FIGURES = {
  /** One leg high behind */
  spiral: { hip: [0, -0.47], neck: [0.24, -0.66], hands: [[-0.02, -0.86], [0.54, -0.76]], feet: [[-0.42, -0.62], [0.02, 0]], nod: -0.5, mood: 'smile' },
  /** Turns with both arms up */
  spin: { hip: [0, -0.47], neck: [0, -0.79], hands: [[-0.06, -1.24], [0.08, -1.24]], feet: [[0.0, 0], [0.13, -0.24]], nod: 0, mood: 'shut' },
  /** Wide step with open arms */
  glide: { hip: [-0.02, -0.4], neck: [0.06, -0.71], hands: [[-0.26, -0.78], [0.38, -0.76]], feet: [[-0.36, -0.03], [0.17, 0]], nod: -0.1, mood: 'smile' },
  leap: { hip: [0, -0.62], neck: [0.05, -0.94], hands: [[-0.26, -1.1], [0.36, -1.06]], feet: [[-0.38, -0.42], [0.36, -0.36]], nod: -0.1, mood: 'laugh' },
  /** Hands on the back, for connoisseurs */
  stroll: { hip: [0, -0.45], neck: [0.09, -0.75], hands: [[-0.1, -0.5], [-0.09, -0.48]], feet: [[-0.2, -0.1], [0.08, 0]], nod: 0.05, mood: 'shut' },
  sit: { hip: [-0.04, -0.2], neck: [0.08, -0.5], hands: [[0.34, -0.42], [0.4, -0.32]], feet: [[0.0, 0], [0.4, -0.16]], nod: 0, mood: 'smile' },
} satisfies Record<string, Pose>;

function drawSkater(pen: Pen, wear: Wear, pose: Pose, blade: string, extra: Extras = {}) {
  // Blades lie across the end of each leg
  for (const [i, [x, y]] of pose.feet.entries()) {
    const knee = elbow(pose.hip, [x, y], 0.228, 0.222, -1);
    const turn = Math.atan2(y - knee[1], x - knee[0]);
    const [cx, cy] = polar(0.05, turn, x, y);
    const flat = y > -0.05 ? 0 : turn - Math.PI / 2;
    pen.line(blade, 0.022, polar(-0.05, flat, cx, y > -0.05 ? 0.034 : cy), polar(0.115, flat, cx, y > -0.05 ? 0.034 : cy));
    if (i > 1) break;
  }
  drawPerson(pen, wear, pose, extra);
}

function drawDog(pen: Pen, coat: string, patch: string, line: string, scarf: string) {
  // It slides on its seat
  pen.limb(coat, [[-0.28, -0.08], [-0.46, -0.12], [-0.52, -0.28]], [0.05, 0.045, 0.02]);
  pen.blob(coat, [[-0.32, -0.02], [-0.32, -0.26], [-0.08, -0.48], [0.12, -0.44], [0.16, -0.18], [0.04, 0]]);
  pen.limb(coat, [[-0.12, -0.08], [0.1, -0.1], [0.3, -0.02]], [0.1, 0.07, 0.045]);
  pen.limb(coat, [[0.08, -0.34], [0.24, -0.24], [0.36, -0.12]], [0.07, 0.05, 0.045]);
  pen.disc(patch, -0.16, -0.26, 0.1, 0.12);
  pen.blob(coat, [[-0.06, -0.62], [0.08, -0.74], [0.24, -0.66], [0.42, -0.58], [0.42, -0.48], [0.2, -0.42], [-0.02, -0.44]]);
  pen.limb(patch, [[0.0, -0.68], [-0.14, -0.7], [-0.24, -0.6]], [0.05, 0.075, 0.05]);
  pen.disc(line, 0.42, -0.55, 0.036);
  pen.disc(line, 0.18, -0.58, 0.026);
  pen.limb(scarf, [[-0.04, -0.42], [0.1, -0.38], [0.2, -0.42]], [0.045, 0.045, 0.045]);
  pen.limb(scarf, [[-0.02, -0.42], [-0.2, -0.5], [-0.34, -0.42]], [0.04, 0.045, 0.03]);
}

type Act = 'heart' | 'eight' | 'hockey' | 'rose' | 'dog' | 'fish' | 'loops' | 'knot';
const ACTS: readonly [Act, number][] = [['heart', 2.7], ['eight', 2.6], ['rose', 2.45], ['hockey', 2.5], ['loops', 2.5], ['dog', 2.3], ['fish', 2.6], ['knot', 2.6]];
const LAKE = ACTS.reduce((sum, [, wide]) => sum + wide, 0);

// scheme-mode: semantic — bg sets the light over the lake, foregrounds for costumes, lamps and the bank
export const iceDancerTraces: PatternGenerator = {
  name: 'ice-dancer-traces',
  displayName: 'Ice Dancer Traces',
  description:
    'The ice dancers sign the lake. A pair draws a heart and denies it, an old man still does the figure eight, a hockey team waits politely, a dog adds a comma, and a fish looks up from below and gives marks.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const traceSize = getParam(options, paramDefs, 'traceSize');
    const figures = getParam(options, paramDefs, 'figures');
    const skaters = getParam(options, paramDefs, 'skaters');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, firstAct, firstHue] = rolls(forkRand(rand), 5);
    const actAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.35, 72);

    const colors = single ? [toned(look, look.brights[0], 0.4), toned(look, look.brights[0], 0.66)] : look.brights.map((color) => toned(look, color, 0.5));
    const tone = (hue: number, level: number) => (single ? toned(look, colors[0], level) : near(look, hue, level));
    const line = lerpColor(ink, colors[0], 0.06);
    const gold = single ? toned(look, colors[0], 0.84) : near(look, 46, 0.74);
    const ice = night ? tone(212, 0.36) : lerpColor(tone(205, 0.8), pale, 0.24);
    const iceLight = lerpColor(ice, pale, night ? 0.1 : 0.34);
    const cut = night ? lerpColor(tone(205, 0.86), pale, 0.6) : tone(218, 0.36);
    const core = night ? tone(218, 0.26) : lerpColor(tone(200, 0.9), pale, 0.6);
    const snow = night ? lerpColor(ice, pale, 0.62) : lerpColor(pale, ice, 0.06);
    const sky = night ? tone(230, 0.2) : tone(212, 0.6);
    const fir = tone(140, night ? 0.3 : 0.4);
    const blade = lerpColor(ink, pale, night ? 0.72 : 0.36);

    const down = 2.46;
    const offY = (slideY - 0.5) * down + 1.22;
    pen.flat(ice, -halfX, -halfY, halfX * 2, halfY * 2);
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + down; row++) {
      const base = offY + row * down;
      const top = base - down;
      if (top - 0.2 > halfY || base + 0.1 < -halfY) continue;
      const slide = (slideX + row * 0.37) * LAKE;
      pen.flat(ice, -halfX, top, halfX * 2, down);
      // Long lights on the ice
      for (const [y, h, k] of [[0.86, 0.2, 1], [1.36, 0.26, 2], [1.98, 0.22, 3]]) for (let i = Math.floor((-halfX - slide) / 2.2) - 1; i * 2.2 + slide < halfX + 2.2; i++) {
        const x = slide + (i + k * 0.37) * 2.2;
        pen.facet(withAlpha(iceLight, 0.6), [x, top + y + h], [x + 0.36, top + y], [x + 1.5, top + y], [x + 1.14, top + y + h]);
      }
      // Bank with firs, lamps and tea
      pen.flat(sky, -halfX, top, halfX * 2, 0.36);
      for (let i = Math.floor((-halfX - slide) / 0.32) - 1; i * 0.32 + slide < halfX + 0.32; i++) {
        const [x, h] = [slide + (i + 0.5) * 0.32, 0.3 + wrap(i * 5, 7) * 0.026];
        pen.facet(lerpColor(fir, sky, wrap(i, 2) ? 0.25 : 0.5), [x - 0.2, top + 0.38], [x, top + 0.38 - h], [x + 0.2, top + 0.38]);
        pen.facet(withAlpha(snow, 0.85), [x - 0.07, top + 0.38 - h * 0.66], [x, top + 0.38 - h], [x + 0.07, top + 0.38 - h * 0.66]);
      }
      pen.form(snow, (c) => {
        c.moveTo(-halfX - 0.1, top + 0.34);
        c.lineTo(halfX + 0.1, top + 0.34);
        const first = Math.floor((-halfX - slide) / 0.62) - 1;
        const last = Math.ceil((halfX - slide) / 0.62) + 1;
        for (let i = last; i > first; i--) c.quadraticCurveTo(slide + (i - 0.5) * 0.62, top + 0.62 + wrap(i, 3) * 0.05, slide + (i - 1) * 0.62, top + 0.5);
        c.closePath();
      }, 0.014, lerpColor(ice, ink, 0.3));

      const shown: { act: Act; x: number; n: number; own: Rand }[] = [];
      for (let loop = Math.floor((-halfX - slide) / LAKE) - 1; loop * LAKE + slide < halfX + 1; loop++) {
        let atX = slide + loop * LAKE;
        for (let k = 0; k < ACTS.length; k++) {
          const [act, wide] = ACTS[wrap(k + Math.floor(firstAct * 8), 8)];
          if (Math.abs(atX + wide / 2) < halfX + wide / 2 + 0.8) shown.push({ act, x: atX + wide / 2, n: k * 2 + loop * 16 + row * 5, own: actAt(row, loop, k) });
          atX += wide;
        }
      }
      for (const { act, x, n, own } of shown) {
        const shades = colors.map((color) => light(look, color, 0.06));
        const crew = [0, 1, 2, 3].map(() => wearOf(look, own, ice, shades));
        const odds = rolls(own, 14);
        const m = odds[0] < 0.5 ? -1 : 1;
        const lives = (roll: number) => roll * 0.95 <= skaters;
        const at = (k: number) => colors[wrap(n + k + Math.floor(firstHue * 7), colors.length)];
        const middle = top + 1.6;
        const bold = 0.075 * figures;
        /** Where a point of the trace lies on the slanted ice */
        const place = ([px, py]: Dot, rx: number, dx = 0): Dot => [x + dx + px * rx * traceSize * m, middle + py * rx * 0.52 * traceSize];
        const trace = (kind: Trace, rx: number, dx = 0) => {
          const line2 = TRACES[kind].map((dot) => place(dot, rx, dx));
          const path = (c: Ctx) => line2.forEach((dot) => c.lineTo(...dot));
          pen.stroke(withAlpha(iceLight, 0.9), bold + 0.07, path);
          pen.stroke(cut, bold, path);
          pen.stroke(core, bold * 0.36, path);
          return line2;
        };
        const hats = ['bobble', 'none', 'scarf', 'band', 'bobble', 'cap'] as const;
        const skater = (who: number, [px, py]: Dot, size: number, pose: Pose, flip: boolean, roll: number, more: Partial<Wear> = {}, extra?: Extras) => {
          if (!lives(roll)) return;
          pen.disc(withAlpha(ink, 0.2), px, py + 0.03, 0.26 * size, 0.05 * size);
          pen.at(px, py, size, (p) => drawSkater(p, { ...crew[who], cloth: 1 + (crew[who].cloth % 7), hat: pick(hats, (odds[10] + who * 0.31) % 1), hatColor: distinct(crew[who].hair, [at(who + 2), ...colors, pale], 80), sleeve: 0.95, ...more }, pose, blade, extra), 0, flip, 0.026);
        };

        // On the bank
        if (lives(odds[1])) {
          const lx = x - 0.9 * m;
          for (const r of [0.34, 0.2]) pen.disc(withAlpha(gold, night ? 0.26 : 0.34), lx, top + 0.1, r);
          pen.line(line, 0.035, [lx, top + 0.5], [lx, top + 0.16]);
          pen.box(gold, lx - 0.06, top + 0.02, 0.12, 0.15, 0.02, 0.022);
          pen.poly(line, [[lx - 0.1, top + 0.03], [lx, top - 0.06], [lx + 0.1, top + 0.03]], 0.012);
        }
        if (odds[2] < 0.6 && lives(odds[3])) {
          // Tea from a small table
          const bx = x + 0.36 * m;
          pen.at(bx + 0.34, top + 0.52, 0.5, (p) => drawPerson(p, { ...crew[3], hat: 'bobble', sleeve: 0.95 }, { ...STAND, hands: [[0.14, -0.6], [0.2, -0.64]], face: -1, mood: 'smile' }), 0, false, 0.04);
          pen.box(at(1), bx - 0.18, top + 0.28, 0.36, 0.25, 0.01, 0.02);
          for (let k = 0; k < 4; k++) pen.poly(k % 2 ? pale : at(3), [[bx - 0.18 + k * 0.09, top + 0.28], [bx - 0.09 + k * 0.09, top + 0.28], [bx - 0.135 + k * 0.09, top + 0.36]], 0.01);
          pen.ball(at(2), bx - 0.05, top + 0.2, 0.07, 0.065, 0, 0.016);
          pen.limb(at(2), [[bx + 0.01, top + 0.2], [bx + 0.07, top + 0.15]], [0.016, 0.01], 0.014);
          pen.curve(withAlpha(pale, 0.9), 0.022, [[bx - 0.06, top + 0.1], [bx - 0.02, top + 0.04], [bx - 0.07, top - 0.02]]);
        }

        if (act === 'heart') {
          // It is no heart, they say
          trace('heart', 1.16);
          const [hx, hy] = place([0, 0.95], 1.16);
          skater(0, [hx - 0.26, hy + 0.12], 0.94, { ...FIGURES.glide, hands: [[-0.28, -0.8], [0.27, -0.72]], mood: 'puff' }, false, odds[4], { legs: 'trousers' });
          skater(1, [hx + 0.34, hy + 0.12], 0.92, { ...FIGURES.spiral, hands: [[0.3, -0.9], [0.34, -0.74]], nod: -0.2, mood: 'shut' }, true, odds[4], { legs: 'skirt' });
        } else if (act === 'eight') {
          const spots = trace('eight', 1.14);
          const [ex, ey] = spots[Math.round(spots.length * 0.44)];
          skater(0, [ex, ey + 0.04], 0.94, FIGURES.stroll, m > 0, odds[4], { old: true, style: 6, hair: distinct(crew[0].skin, [lerpColor(ink, pale, 0.86), ink], 40), hat: 'cap', legs: 'trousers' });
          skater(1, place([0.9, 1.25], 1.0), 0.66, { ...FIGURES.glide, mood: 'open' }, m > 0, odds[5], { child: true });
        } else if (act === 'rose') {
          trace('rose', 1.1);
          skater(0, place([0, 0.1], 1), 1, FIGURES.spin, false, odds[4], { legs: 'skirt', hat: 'none' });
        } else if (act === 'loops') {
          trace(odds[6] < 0.5 ? 'loops' : 'star', 1.12);
          skater(0, place([0.62, 0.86], 1.12), 0.96, odds[7] < 0.5 ? FIGURES.leap : FIGURES.spiral, m < 0, odds[4], { legs: odds[8] < 0.5 ? 'skirt' : 'trousers' });
          skater(1, place([-0.72, 0.98], 1.05), 0.88, FIGURES.sit, m < 0, odds[5]);
        } else if (act === 'knot') {
          trace('knot', 1.16);
          skater(0, place([-0.2, 0.62], 1.1), 0.96, FIGURES.spiral, m < 0, odds[4], { legs: 'skirt' });
          skater(1, place([0.82, 1.02], 1.05), 0.68, { ...FIGURES.glide, mood: 'laugh' }, m > 0, odds[5], { child: true });
        } else if (act === 'hockey') {
          // They only want to play, but they can wait
          trace('waves', 1.18);
          const [a, b] = [at(1), distinct(at(1), [pale, gold, ink], 90)];
          for (let k = 0; k < 4; k++) {
            skater(k, [x - 0.84 + k * 0.52, middle + 0.5 + (k % 2) * 0.1], 0.9 - (k === 2 ? 0.14 : 0), { ...STAND, hands: [[0.12, -0.52], [0.16, -0.44]], face: 1, mood: (['puff', 'smile', 'shut', 'puff'] as const)[k] }, m < 0, odds[4 + k], { top: a, trim: b, cloth: 3, low: b, hat: 'helmet', hatColor: a, legs: 'trousers', child: k === 2 }, {
              held: [null, (p) => {
                for (const [w, color] of [[0.052, line], [0.03, lerpColor(gold, tone(28, 0.5), 0.4)]] as const) p.line(color, w, [-0.04, -0.3], [0.13, 0.42], [0.27, 0.44]);
              }],
            });
          }
          pen.ball(line, x + 1.0 * m, middle + 0.62, 0.075, 0.035);
        } else if (act === 'dog') {
          // The dog adds a comma
          const spots = trace('comma', 0.98, -0.3 * m);
          const [cx, cy] = spots[spots.length - 1];
          pen.disc(cut, spots[0][0], spots[0][1], bold * 1.5, bold * 0.9);
          pen.disc(withAlpha(ink, 0.2), cx, cy + 0.04, 0.34, 0.06);
          pen.at(cx, cy + 0.03, 0.86, (p) => drawDog(p, [pale, tone(28, 0.5), lerpColor(ink, pale, 0.24)][wrap(n, 3)], [tone(28, 0.36), pale, pale][wrap(n, 3)], line, at(0)), 0, m < 0, 0.03);
          skater(0, [x + 0.76 * m, middle + 0.36], 0.94, { ...FIGURES.glide, hands: [[-0.2, -0.6], [0.3, -0.9]], mood: 'laugh' }, m > 0, odds[4]);
        } else {
          // A fish below the ice gives marks
          trace('spiral', 1.14);
          const [fx, fy] = place([0.44, 1.0], 1);
          const deepIce = lerpColor(ice, tone(222, 0.3), night ? 0.5 : 0.55);
          pen.ball(deepIce, fx, fy, 0.5, 0.22, 0, 0.022);
          pen.arc(iceLight, 0.026, fx, fy, 0.46, 3.5, 4.1);
          pen.at(fx, fy + 0.02, 0.62, (p) => {
            const scale = single ? pale : near(look, 20, 0.6);
            p.poly(scale, [[-0.42, 0], [-0.66, -0.18], [-0.6, 0], [-0.66, 0.18]]);
            p.blob(scale, [[-0.46, 0], [-0.1, -0.23], [0.34, -0.16], [0.5, 0], [0.34, 0.16], [-0.1, 0.23]]);
            for (const k of [-0.2, -0.04, 0.12]) p.curve(deep(look, scale, 0.3), 0.03, [[k, -0.16], [k + 0.06, 0], [k, 0.16]]);
            p.disc(line, 0.32, -0.04, 0.045);
            p.curve(line, 0.028, [[0.36, 0.08], [0.42, 0.07], [0.46, 0.04]]);
          }, 0, m > 0, 0.034);
          // Three stars on paddles, of three
          for (let k = 0; k < 3; k++) {
            const px = fx + (k - 1) * 0.27;
            pen.line(line, 0.03, [px, fy - 0.12], [px, fy - 0.3]);
            pen.ball(pale, px, fy - 0.4, 0.115, undefined, 0, 0.022);
            pen.poly(k < 2 || odds[9] < 0.5 ? gold : lerpColor(pale, ink, 0.2), Array.from({ length: 10 }, (_, i): Dot => polar(i % 2 ? 0.036 : 0.085, (i / 10) * TAU - Math.PI / 2, px, fy - 0.4)), 0);
          }
          skater(0, place([-0.1, 0.24], 1), 0.98, odds[7] < 0.5 ? FIGURES.spin : FIGURES.spiral, m < 0, odds[4], { legs: 'skirt' });
        }
      }
    }
    ctx.restore();
  },
};
