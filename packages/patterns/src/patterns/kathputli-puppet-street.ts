import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'puppetSize', label: 'Puppet Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'strings', label: 'Strings', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'show', label: 'Show', min: 0.25, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** Dots on a slanted grid. `full` gives their size from 0 to 0.7, and they never sit closer than some pixels. */
function screenTone(pen: Pen, color: string, [x0, y0, x1, y1]: Area, full: (x: number, y: number) => number, gap = 0.02) {
  const { ctx } = pen;
  const step = Math.max(gap, 4.4 / pen.pixel);
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let j = Math.floor(y0 / step); j * step <= y1; j++) for (let i = Math.floor(x0 / step); i * step <= x1; i++) {
    const [x, y] = [(i + (j % 2 ? 0.5 : 0)) * step, j * step];
    const r = Math.min(0.66, full(x, y)) * step;
    if (r < step * 0.1) continue;
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  }
  ctx.fill();
}

/** The middle of the picture is the origin, and one unit is `share` of its short side. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, 0.012), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

// ── Cats. One unit is about as high as a cat that sits. ─────────

interface Fur {
  base: string;
  mark: string;
  second: string;
  belly: string;
  /** Ears, paws and the end of the tail */
  tips: string;
  kind: 'plain' | 'tabby' | 'patches' | 'spots' | 'mask' | 'bib';
  eye: string;
  pink: string;
  line: string;
  shade: string;
}
type CatMood = 'calm' | 'happy' | 'sleep' | 'keen';

/** Fur with its marks and a tone on the side away from the light */
function pelt(pen: Pen, fur: Fur, points: readonly Dot[], [x0, y0, x1, y1]: Area, lying = true, more?: () => void) {
  const trace = (c: Ctx) => traceSmooth(c, points);
  const [w, h] = [x1 - x0, y1 - y0];
  pen.form(fur.base, trace, pen.rim, fur.line);
  pen.clip(trace, () => {
    if (fur.kind === 'tabby') {
      const count = Math.round((lying ? w : h) / 0.115);
      for (let i = 0; i < count; i++) {
        const t = (i + 0.4) / count;
        if (lying) pen.limb(fur.mark, [[x0 + w * t, y0 - 0.02], [x0 + w * t + 0.025, y0 + h * 0.24], [x0 + w * t - 0.015, y0 + h * (0.44 + (i % 2) * 0.12)]], [0.026, 0.02, 0.003], 0);
        else for (const s of [0, 1]) pen.limb(fur.mark, [[s ? x1 : x0, y0 + h * t], [mix(s ? x1 : x0, x0 + w / 2, 0.42), y0 + h * t + 0.02], [mix(s ? x1 : x0, x0 + w / 2, 0.72), y0 + h * t]], [0.026, 0.02, 0.003], 0);
      }
    }
    if (fur.kind === 'patches') for (const [x, y, rx, ry, which] of [[0.2, 0.2, 0.2, 0.34, 0], [0.62, 0.12, 0.17, 0.28, 1], [0.9, 0.55, 0.16, 0.34, 0], [0.42, 0.72, 0.1, 0.14, 1]]) {
      pen.blob(which ? fur.second : fur.mark, Array.from({ length: 7 }, (_, i): Dot => polar(1 + (i % 2 ? 0.16 : -0.12), (i / 7) * TAU + x * 5)).map(([a, b]): Dot => [x0 + w * x + a * w * rx, y0 + h * y + b * h * ry]), 0);
    }
    if (fur.kind === 'spots') for (let j = 0; j * 0.1 < h; j++) for (let i = 0; i * 0.13 < w; i++) pen.disc(fur.mark, x0 + i * 0.13 + (j % 2) * 0.065, y0 + 0.03 + j * 0.1, 0.027 + ((i * 3 + j) % 3) * 0.007, 0.021, i + j);
    more?.();
    screenTone(pen, fur.shade, [x0, y0, x1, y1], (x, y) => ((y - y0) / h - 0.42) * 0.62 + ((x - x0) / w - 0.5) * 0.34);
  });
}

function furLimb(pen: Pen, fur: Fur, points: readonly Dot[], widths: readonly number[], tail = false, far = false) {
  const base = far ? lerpColor(fur.base, fur.line, 0.2) : fur.base;
  pen.limb(base, points, widths);
  const spots = sampleLimb(points, widths, 5);
  if (fur.kind === 'tabby' || (tail && fur.kind === 'spots')) for (let i = 2; i < spots.length - 1; i += tail ? 2 : 3) {
    const [[x, y, r], [nx, ny]] = [spots[i], spots[i + 1]];
    const a = Math.atan2(ny - y, nx - x) + Math.PI / 2;
    pen.line(far ? deep(pen.look, fur.mark, 0.2) : fur.mark, 0.032, [x + Math.cos(a) * r * 0.92, y + Math.sin(a) * r * 0.92], tail ? [x - Math.cos(a) * r * 0.92, y - Math.sin(a) * r * 0.92] : [x + Math.cos(a) * r * 0.1, y + Math.sin(a) * r * 0.1]);
  }
  if (fur.tips !== fur.base) {
    const from = Math.floor(spots.length * (tail ? 0.72 : 0.7));
    pen.limb(far ? lerpColor(fur.tips, fur.line, 0.2) : fur.tips, spots.slice(from).map(([x, y]): Dot => [x, y]), spots.slice(from).map(([, , r]) => r), 0);
  }
}

function paw(pen: Pen, fur: Fur, x: number, y: number, r = 0.062, turn = 0) {
  pen.at(x, y, r, (p) => {
    p.form(fur.tips, (c) => c.ellipse(0.15, 0, 1.32, 0.86, 0, 0, TAU), 0.17, fur.line);
    for (const k of [0.45, 0.95]) p.line(fur.tips === fur.line ? pen.look.pale : fur.line, 0.13, [k, 0.02], [k + 0.08, 0.56]);
  }, turn);
}

/** Head with a radius of one */
function catHead(pen: Pen, fur: Fur, mood: CatMood, gaze: Dot = [0, 0]) {
  const { look } = pen;
  const { base, mark, second, belly, tips, kind, eye, pink, line } = fur;
  for (const s of [-1, 1]) {
    const tone = kind === 'mask' ? tips : kind === 'patches' ? (s < 0 ? mark : second) : base;
    pen.form(tone, (c) => {
      c.moveTo(s * 1.0, 0);
      c.quadraticCurveTo(s * 1.14, -0.8, s * 1.0, -1.26);
      c.quadraticCurveTo(s * 0.52, -1.08, s * 0.16, -0.74);
      c.closePath();
    }, pen.rim, line);
    pen.facet(pink, [s * 0.84, -0.5], [s * 0.9, -1.02], [s * 0.44, -0.8]);
  }
  const skull: Dot[] = [[0, -0.84], [0.56, -0.76], [0.98, -0.26], [1.12, 0.2], [0.76, 0.66], [0, 0.82], [-0.76, 0.66], [-1.12, 0.2], [-0.98, -0.26], [-0.56, -0.76]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  pen.form(base, trace, pen.rim, line);
  pen.clip(trace, () => {
    if (kind === 'tabby') {
      for (const x of [-0.28, 0, 0.28]) pen.limb(mark, [[x * 1.2, -0.95], [x * 0.8, -0.44]], [0.1, 0.03], 0);
      for (const s of [-1, 1]) for (const y of [0, 0.26]) pen.limb(mark, [[s * 1.2, y - 0.05], [s * 0.74, y + 0.04]], [0.075, 0.02], 0);
    }
    if (kind === 'patches') {
      pen.disc(mark, -0.62, -0.42, 0.56, 0.6, 0.4);
      pen.disc(second, 0.78, -0.56, 0.42, 0.44);
    }
    if (kind === 'spots') for (const [x, y] of [[-0.3, -0.62], [0, -0.68], [0.3, -0.62], [-0.84, 0.1], [0.84, 0.1], [-0.72, 0.34], [0.72, 0.34]]) pen.disc(mark, x, y, 0.09, 0.07);
    if (kind === 'mask') pen.disc(tips, 0, 0.16, 0.66, 0.6);
    if (kind === 'bib') pen.facet(belly, [0, -0.6], [0.34, 0.2], [0.8, 1], [-0.8, 1], [-0.34, 0.2]);
    screenTone(pen, fur.shade, [-1.2, -0.2, 1.2, 0.9], (x, y) => (y - 0.2) * 0.62 + x * 0.2, 0.1);
  });
  const muzzle = kind === 'mask' ? lerpColor(tips, base, 0.3) : belly;
  for (const s of [-1, 1]) pen.disc(muzzle, s * 0.2, 0.36, 0.3, 0.25);
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.46, -0.06];
    const dark = distinct(kind === 'patches' ? (s < 0 ? mark : base) : kind === 'mask' ? tips : base, [look.ink, look.pale], 95);
    if (mood === 'calm' || mood === 'keen') {
      const r = mood === 'keen' ? 0.29 : 0.25;
      pen.ball(eye, x, y, r, r * 1.04, 0, 0.07);
      pen.disc(look.ink, x + gaze[0] * 0.08, y + gaze[1] * 0.06, mood === 'keen' ? 0.2 : 0.1, mood === 'keen' ? 0.22 : 0.21);
      pen.disc(look.pale, x + gaze[0] * 0.08 - 0.07, y + gaze[1] * 0.06 - 0.1, 0.065);
    } else pen.arc(dark, 0.095, x, y + (mood === 'happy' ? 0.12 : -0.08), 0.22, mood === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, mood === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
  }
  const lip = distinct(muzzle, [look.ink, look.pale], 95);
  pen.form(pink, (c) => {
    c.moveTo(-0.13, 0.17);
    c.quadraticCurveTo(0, 0.12, 0.13, 0.17);
    c.quadraticCurveTo(0.08, 0.3, 0, 0.31);
    c.quadraticCurveTo(-0.08, 0.3, -0.13, 0.17);
  }, 0.03, look.ink);
  pen.curve(lip, 0.055, [[-0.26, 0.4], [-0.12, 0.49], [0, 0.32], [0.12, 0.49], [0.26, 0.4]]);
  for (const s of [-1, 1]) for (const k of [-1, 0, 1]) pen.line(withAlpha(look.ink, 0.85), 0.03, [s * 0.62, 0.34 + k * 0.09], [s * 1.5, 0.3 + k * 0.24]);
}
const headAt = (pen: Pen, fur: Fur, x: number, y: number, r: number, mood: CatMood, turn = 0, gaze: Dot = [0, 0]) => pen.at(x, y, r, (head) => catHead(head, fur, mood, gaze), turn, false, 0.07);

const POSES = {
  sleep(pen: Pen, fur: Fur) {
    pelt(pen, fur, [[-0.7, -0.08], [-0.68, -0.3], [-0.42, -0.5], [-0.02, -0.54], [0.34, -0.44], [0.54, -0.2], [0.5, 0], [-0.54, 0]], [-0.7, -0.55, 0.56, 0.02], true);
    pen.curve(fur.line, 0.013, [[-0.2, -0.3], [-0.42, -0.34], [-0.55, -0.16], [-0.4, -0.02]]);
    furLimb(pen, fur, [[-0.62, -0.12], [-0.54, -0.02], [-0.2, 0], [0.14, -0.03]], [0.06, 0.066, 0.06, 0.036], true);
    furLimb(pen, fur, [[0.2, -0.14], [0.4, -0.03], [0.7, -0.03]], [0.07, 0.058, 0.052]);
    paw(pen, fur, 0.74, -0.03);
    headAt(pen, fur, 0.47, -0.24, 0.215, 'sleep', 0.16);
  },
  belly(pen: Pen, fur: Fur) {
    furLimb(pen, fur, [[-0.5, -0.1], [-0.76, -0.04], [-0.96, -0.12], [-1.02, -0.28]], [0.055, 0.055, 0.05, 0.028], true);
    furLimb(pen, fur, [[-0.24, -0.34], [-0.2, -0.56], [-0.08, -0.62]], [0.1, 0.066, 0.05], false, true);
    furLimb(pen, fur, [[0.34, -0.3], [0.42, -0.5], [0.52, -0.5]], [0.07, 0.054, 0.05], false, true);
    pelt(pen, fur, [[-0.56, -0.04], [-0.6, -0.22], [-0.42, -0.4], [-0.02, -0.46], [0.34, -0.38], [0.54, -0.18], [0.5, 0], [-0.4, 0.01]], [-0.62, -0.47, 0.56, 0.02], true, () => pen.disc(lerpColor(fur.belly, fur.base, 0.12), 0, -0.42, 0.46, 0.17));
    furLimb(pen, fur, [[-0.4, -0.26], [-0.44, -0.54], [-0.3, -0.64]], [0.13, 0.075, 0.054]);
    paw(pen, fur, -0.27, -0.66, 0.058, -0.6);
    furLimb(pen, fur, [[0.2, -0.32], [0.18, -0.54], [0.3, -0.58]], [0.08, 0.06, 0.05]);
    paw(pen, fur, 0.33, -0.585, 0.056, 0.4);
    headAt(pen, fur, 0.68, -0.27, 0.215, 'happy', 1.75);
  },
};

/** Eight coats for cats */
function furList(look: Look, line: string): Fur[] {
  const { ink, pale, single } = look;
  const [orange, dark, grey] = [lerpColor(near(look, 14, 0.62), near(look, 42, 0.76), 0.5), lerpColor(ink, pale, 0.1), lerpColor(ink, pale, 0.6)];
  const cream = lerpColor(pale, near(look, 40, 0.8), single ? 0 : 0.3);
  const brown = lerpColor(near(look, 24, 0.34), ink, 0.2);
  const sand = lerpColor(near(look, 40, 0.68), pale, 0.2);
  const pink = single ? lerpColor(pale, ink, 0.3) : near(look, 352, 0.66);
  const coats: Pick<Fur, 'base' | 'mark' | 'second' | 'belly' | 'tips' | 'kind'>[] = [
    { base: orange, mark: lerpColor(near(look, 14, 0.42), near(look, 30, 0.4), 0.4), second: dark, belly: pale, tips: pale, kind: 'tabby' },
    { base: pale, mark: orange, second: dark, belly: pale, tips: pale, kind: 'patches' },
    { base: dark, mark: dark, second: dark, belly: pale, tips: pale, kind: 'bib' },
    { base: grey, mark: lerpColor(ink, pale, 0.28), second: dark, belly: lerpColor(grey, pale, 0.7), tips: grey, kind: 'tabby' },
    { base: cream, mark: brown, second: brown, belly: cream, tips: brown, kind: 'mask' },
    { base: sand, mark: brown, second: brown, belly: pale, tips: sand, kind: 'spots' },
    { base: brown, mark: lerpColor(brown, ink, 0.4), second: sand, belly: sand, tips: sand, kind: 'tabby' },
    { base: grey, mark: grey, second: grey, belly: grey, tips: grey, kind: 'plain' },
  ];
  return coats.map((coat) => ({ ...coat, eye: near(look, 62, 0.84), pink, line: coat.base === dark ? lerpColor(ink, pale, 0.45) : line, shade: withAlpha(ink, 0.2) }));
}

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

// ── Puppets of wood and cloth. One unit tall, the hem is at y = 0. ─────────

interface Costume {
  wood: string;
  skirt: string;
  print: string;
  kind: number;
  top: string;
  turban: string;
  trim: string;
  line: string;
  pale: string;
  hair: string;
}
type Head = 'turban' | 'crown' | 'veil' | 'cap';
interface Act {
  head: Head;
  beard: boolean;
  /** Hands from the shoulders: left, right */
  hands: readonly [Dot, Dot];
  /** Bow of the upper body */
  bow: number;
  /** Swing of the skirt */
  swing: number;
  wide: number;
}

/** Carved face with large almond eyes; radius about one */
function drawMask(pen: Pen, { wood, turban, trim, line, pale, hair }: Costume, head: Head, beard: boolean) {
  if (head === 'veil') pen.blob(turban, [[0, -1.42], [0.96, -1.0], [1.3, 0.4], [1.5, 1.9], [-1.5, 1.9], [-1.3, 0.4], [-0.96, -1.0]]);
  for (const s of [-1, 1]) {
    pen.ball(wood, s * 0.88, 0.14, 0.18, 0.28);
    pen.ball(trim, s * 0.93, 0.5, 0.13);
  }
  pen.blob(wood, [[0, -1.0], [0.68, -0.86], [0.92, -0.1], [0.66, 0.74], [0, 1.14], [-0.66, 0.74], [-0.92, -0.1], [-0.68, -0.86]]);
  for (const s of [-1, 1]) {
    const eye = (c: Ctx) => {
      c.moveTo(s * 0.12, 0.02);
      c.quadraticCurveTo(s * 0.4, -0.36, s * 0.76, -0.1);
      c.quadraticCurveTo(s * 0.44, 0.24, s * 0.12, 0.02);
      c.closePath();
    };
    pen.form(lerpColor(wood, pale, 0.72), eye, 0.13, line);
    pen.disc(line, s * 0.43, -0.05, 0.13, 0.155);
    pen.curve(line, 0.11, [[s * 0.14, -0.36], [s * 0.44, -0.52], [s * 0.78, -0.34]]);
  }
  pen.line(line, 0.07, [0.02, -0.04], [0.1, 0.32], [-0.06, 0.34]);
  if (beard) for (const s of [-1, 1]) pen.limb(line, [[s * 0.02, 0.46], [s * 0.34, 0.54], [s * 0.66, 0.36], [s * 0.72, 0.16]], [0.09, 0.1, 0.06, 0.02], 0);
  pen.form(near(pen.look, 4, 0.44), (c) => {
    c.moveTo(-0.24, 0.62);
    c.quadraticCurveTo(0, 0.86, 0.24, 0.62);
    c.quadraticCurveTo(0, 0.68, -0.24, 0.62);
  }, 0.04);
  pen.disc(trim, 0, -0.56, 0.1);
  if (head === 'veil') {
    pen.form(hair, (c) => {
      c.moveTo(-0.9, -0.14);
      c.quadraticCurveTo(-0.7, -0.6, 0, -0.76);
      c.quadraticCurveTo(0.7, -0.6, 0.9, -0.14);
      c.quadraticCurveTo(1.0, -1.1, 0, -1.2);
      c.quadraticCurveTo(-1.0, -1.1, -0.9, -0.14);
    });
    pen.stroke(turban, 0.26, (c) => {
      c.moveTo(-1.02, 0.1);
      c.bezierCurveTo(-1.2, -1.5, 1.2, -1.5, 1.02, 0.1);
    });
    for (let i = 0; i < 7; i++) pen.disc(trim, ...polar(1.08, Math.PI * (1.08 + i * 0.14), 0, -0.1), 0.075);
  } else if (head === 'cap') {
    pen.form(turban, (c) => {
      c.moveTo(-0.86, -0.42);
      c.bezierCurveTo(-0.8, -1.5, 0.8, -1.5, 0.86, -0.42);
      c.quadraticCurveTo(0, -0.74, -0.86, -0.42);
    });
    pen.curve(trim, 0.14, [[-0.82, -0.5], [0, -0.8], [0.82, -0.5]]);
  } else {
    pen.blob(turban, [[-0.98, -0.42], [-1.24, -0.96], [-0.7, -1.5], [0, -1.66], [0.7, -1.5], [1.24, -0.96], [0.98, -0.42], [0, -0.72]]);
    for (const k of [0, 1, 2]) pen.curve(trim, 0.085, [[-1.04 + k * 0.3, -0.6 - k * 0.3], [k * 0.1, -0.86 - k * 0.26], [1.06 - k * 0.2, -0.66 - k * 0.26]]);
    if (head === 'crown') {
      pen.limb(trim, [[0, -1.0], [0.04, -1.7], [0.3, -2.1]], [0.1, 0.16, 0.05]);
      pen.ball(pale, 0, -0.98, 0.18);
    } else pen.limb(turban, [[0.9, -0.5], [1.3, 0.1], [1.2, 0.8]], [0.2, 0.2, 0.14]);
  }
}

/** Where the strings are tied on: head, left hand, right hand */
function anchors({ hands, bow }: Act): readonly [Dot, Dot, Dot] {
  const turn = ([x, y]: Dot): Dot => [Math.cos(bow) * x - Math.sin(bow) * (y + 0.44), Math.sin(bow) * x + Math.cos(bow) * (y + 0.44) - 0.44];
  return [turn([0, -1.02]), turn([hands[0][0], hands[0][1] - 0.66]), turn([hands[1][0], hands[1][1] - 0.66])];
}

function drawPuppet(pen: Pen, costume: Costume, act: Act, held?: (pen: Pen) => void, skirtExtra?: (pen: Pen) => void) {
  const { wood, skirt, print: second, kind, top, trim, line, pale } = costume;
  const { bow, swing, wide, hands, head, beard } = act;
  const hem = (c: Ctx) => {
    c.moveTo(-0.075, -0.48);
    c.bezierCurveTo(-0.14, -0.3, -wide * 0.8 + swing * 0.5, -0.12, -wide + swing, -0.02);
    for (let i = 0; i < 5; i++) c.quadraticCurveTo(mix(-wide, wide, (i + 0.5) / 5) + swing, 0.05, mix(-wide, wide, (i + 1) / 5) + swing, -0.01);
    c.bezierCurveTo(wide * 0.8 + swing * 0.5, -0.12, 0.14, -0.3, 0.075, -0.48);
    c.closePath();
  };
  pen.form(skirt, hem);
  pen.clip(hem, () => {
    print(pen, kind, [-wide - 0.1 + Math.min(0, swing), -0.5, wide + 0.1 + Math.max(0, swing), 0.06], skirt, second, 0.095);
    pen.flat(trim, -1, -0.12, 2, 0.2);
    // Little mirrors on the border
    for (let i = -5; i <= 5; i++) {
      pen.disc(line, i * 0.1 + swing * 0.8, -0.055, 0.034);
      pen.disc(pale, i * 0.1 + swing * 0.8, -0.055, 0.023);
    }
    for (const x of [-0.5, 0.1, 0.6]) pen.facet(withAlpha(line, 0.16), [x * 0.1, -0.5], [x * wide + 0.09, 0.08], [x * wide - 0.06, 0.08]);
  });
  pen.stroke(line, 0.026, hem);
  if (skirtExtra) skirtExtra(pen);
  pen.ctx.save();
  pen.ctx.translate(0, -0.44);
  pen.ctx.rotate(bow);
  pen.ctx.translate(0, 0.44);
  for (const [i, s] of [-1, 1].entries()) {
    const hand: Dot = [hands[i][0], hands[i][1] - 0.66];
    const from: Dot = [s * 0.11, -0.64];
    const mid = elbow(from, hand, 0.17, 0.17, -s);
    pen.limb(top, [from, mid, between(mid, hand, 0.8)], [0.052, 0.05, 0.062]);
    pen.ball(wood, hand[0], hand[1], 0.042);
    pen.ball(trim, ...between(mid, hand, 0.8), 0.04);
  }
  pen.poly(top, [[-0.14, -0.68], [0.14, -0.68], [0.085, -0.43], [-0.085, -0.43]]);
  pen.poly(trim, [[-0.05, -0.69], [0.05, -0.69], [0, -0.52]], 0.014);
  pen.box(trim, -0.1, -0.48, 0.2, 0.05, 0.015, 0.016);
  pen.limb(wood, [[0, -0.66], [0, -0.74]], [0.042, 0.042]);
  pen.at(0, -0.845, 0.125, (p) => drawMask(p, costume, head, beard), -bow * 0.3, false, 0.15);
  if (held) held(pen);
  pen.ctx.restore();
}

// ── People of the street ─────────

/** Somebody who sits with the back to us; the ground is y = 0 */
function drawViewer(pen: Pen, { skin, hair, top, trim, style, hat, hatColor }: Wear, tilt: number, arm: number) {
  if (arm) {
    pen.limb(top, [[arm * 0.16, -0.26], [arm * 0.3, -0.4], [arm * 0.34, -0.54]], [0.055, 0.046, 0.04]);
    pen.limb(skin, [[arm * 0.34, -0.54], [arm * 0.35, -0.64], [arm * 0.38, -0.72]], [0.034, 0.03, 0.013]);
  }
  pen.blob(top, [[0, -0.36], [0.16, -0.31], [0.24, -0.1], [0.27, 0.06], [-0.27, 0.06], [-0.24, -0.1], [-0.16, -0.31]]);
  pen.curve(trim, 0.03, [[-0.2, -0.13], [0, -0.09], [0.2, -0.13]]);
  pen.at(0, -0.46, 0.145, (p) => {
    p.limb(skin, [[0, 0.5], [0, 1.0]], [0.4, 0.42]);
    for (const s of [-1, 1]) p.ball(skin, s * 0.98, 0.14, 0.18, 0.26);
    p.ball(hair, 0, 0, 1, 1.02);
    if (style === 5 || style === 1) for (const s of [-1, 1]) p.limb(hair, [[s * 0.5, 0.5], [s * 0.6, 1.1], [s * 0.5, 1.8]], [0.3, 0.26, 0.1]);
    if (style === 2 || style === 3) p.ball(hair, 0, -0.9, 0.46);
    if (style === 4) for (let i = 0; i < 9; i++) p.ball(hair, ...polar(0.9, i * 0.7, 0, 0), 0.36);
    if (style === 4) p.disc(hair, 0, 0, 0.94);
    if (hat === 'turban') p.blob(hatColor, [[-1.1, -0.06], [-1.24, -0.7], [-0.6, -1.26], [0.4, -1.3], [1.2, -0.76], [1.08, -0.06], [0, 0.14]]);
    if (hat === 'scarf') p.blob(hatColor, [[0, -1.16], [0.9, -0.8], [1.16, 0.1], [1.3, 1.4], [-1.3, 1.4], [-1.16, 0.1], [-0.9, -0.8]]);
    if (hat === 'turban') for (const y of [-0.3, -0.7]) p.curve(deep(p.look, hatColor, 0.3), 0.08, [[-1.1, y], [0, y - 0.2], [1.1, y]]);
  }, tilt, false, 0.14);
}

function drawDrum(pen: Pen, body: string, skin: string, cord: string) {
  pen.poly(body, [[-0.3, -0.36], [0.3, -0.36], [0.22, 0], [-0.22, 0]]);
  for (let i = 0; i < 6; i++) pen.line(cord, 0.02, [-0.28 + i * 0.112, -0.34], [-0.18 + ((i + 1) % 6) * 0.075, -0.01]);
  pen.ball(skin, 0, -0.36, 0.31, 0.085);
  pen.ball(pen.look.ink, 0, -0.36, 0.13, 0.036, 0, 0);
}

type Show = 'court' | 'charmer' | 'revolt' | 'riders';
const SHOWS: readonly Show[] = ['court', 'revolt', 'charmer', 'riders'];

// scheme-mode: semantic — bg sets how late the dusk is, foregrounds for curtains, puppets, cloth and lamps
export const kathputliPuppetStreet: PatternGenerator = {
  name: 'kathputli-puppet-street',
  displayName: 'Kathputli Puppet Street',
  description:
    'A street of string puppets at dusk. A wooden king bows too low, a snake charmer has a rope that is not a snake, one puppet has taken over the strings and moves the man, and the children in the front row sit below and tell them all what comes next.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const puppetSize = getParam(options, paramDefs, 'puppetSize');
    const strings = getParam(options, paramDefs, 'strings');
    const show = getParam(options, paramDefs, 'show');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, firstShow, firstHue, firstPrint] = rolls(forkRand(rand), 5);
    const boothAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.292, 62);

    const colors = single ? [toned(look, look.brights[0], 0.4), toned(look, look.brights[0], 0.62)] : look.brights.map((color) => toned(look, color, 0.52));
    const line = lerpColor(ink, colors[0], 0.06);
    const gold = single ? toned(look, colors[0], 0.8) : near(look, 44, 0.7);
    const dusk = single ? toned(look, colors[0], night ? 0.18 : 0.5) : lerpColor(near(look, 330, night ? 0.22 : 0.5), near(look, 24, night ? 0.26 : 0.6), 0.45);
    const wall = single ? toned(look, colors[0], night ? 0.3 : 0.7) : lerpColor(near(look, 28, night ? 0.34 : 0.7), near(look, 340, night ? 0.3 : 0.66), 0.3);
    const ground = lerpColor(wall, ink, 0.3);
    const timber = single ? toned(look, colors[0], 0.3) : near(look, 24, 0.34);
    const woods = single ? [toned(look, colors[0], 0.84), toned(look, colors[0], 0.7)] : [lerpColor(near(look, 40, 0.74), pale, 0.1), lerpColor(near(look, 20, 0.66), near(look, 42, 0.7), 0.4), lerpColor(near(look, 8, 0.7), pale, 0.2)];
    const furs = furList(look, line);
    const costumeOf = (n: number, behind: string): Costume => {
      const skirt = distinct(behind, [colors[wrap(n * 2 + Math.floor(firstHue * 7), colors.length)], ...colors, pale], 90);
      const other = distinct(skirt, [colors[wrap(n * 2 + 3 + Math.floor(firstHue * 7), colors.length)], ...colors, pale, ink], 95);
      const kinds = [10, 11, 5, 4, 7, 0, 9, 3, 12, 15];
      return { wood: woods[wrap(n, woods.length)], skirt, print: distinct(skirt, [n % 2 ? gold : pale, other, ink], 90), kind: kinds[wrap(n * 3 + Math.floor(firstPrint * 10), 10)], top: other, turban: distinct(woods[wrap(n, woods.length)], [other === skirt ? colors[0] : skirt, other, ink], 90), trim: distinct(skirt, [gold, pale, ink], 80), line, pale, hair: line };
    };

    const down = 2.96;
    const block = 2.72;
    const offY = (slideY - 0.5) * down + 1.3;
    pen.flat(dusk, -halfX, -halfY, halfX * 2, halfY * 2);
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + down; row++) {
      const base = offY + row * down;
      const top = base - down;
      if (top > halfY || base + 0.1 < -halfY) continue;
      const slide = (slideX * 4 + row * 1.43) * block;
      pen.flat(dusk, -halfX, top, halfX * 2, down);
      // Houses far behind
      for (let i = Math.floor((-halfX - slide) / 0.8) - 1; i * 0.8 + slide < halfX + 0.8; i++) {
        const [hx, hh] = [slide + i * 0.8, 0.5 + wrap(i * 7 + row, 5) * 0.13];
        const tone = lerpColor(dusk, wall, 0.3 + wrap(i, 2) * 0.16);
        const roofY = base - 1.9 - hh;
        pen.flat(tone, hx, roofY, 0.8, 2);
        if (wrap(i, 3) === 0) {
          pen.form(tone, (c) => {
            c.moveTo(hx + 0.16, roofY + 0.01);
            c.bezierCurveTo(hx + 0.06, roofY - 0.2, hx + 0.36, roofY - 0.22, hx + 0.4, roofY - 0.36);
            c.bezierCurveTo(hx + 0.44, roofY - 0.22, hx + 0.74, roofY - 0.2, hx + 0.64, roofY + 0.01);
          }, 0);
        }
        for (const w of [0.18, 0.48]) pen.box(wrap(i + (w > 0.3 ? 1 : 0), 3) ? lerpColor(tone, ink, 0.3) : gold, hx + w, roofY + 0.12, 0.14, 0.22, [0.07, 0.07, 0, 0], 0);
      }
      pen.flat(wall, -halfX, base - 1.6, halfX * 2, 1.4);
      pen.flat(ground, -halfX, base - 0.62, halfX * 2, 0.64);

      const booths: { x: number; n: number; id: number; kind: Show; own: Rand }[] = [];
      for (let i = Math.floor((-halfX - slide) / block) - 1; i * block + slide < halfX + block; i++) {
        const x = slide + (i + 0.5) * block;
        if (Math.abs(x) > halfX + block) continue;
        const n = i + row * 3 + Math.floor(firstShow * 4);
        booths.push({ x, n, id: i, kind: SHOWS[wrap(n, 4)], own: boothAt(row, i) });
      }
      // Bunting with lamps between the booths
      for (const { x } of booths) {
        const [a, b]: Dot[] = [[x + 1.02, base - 2.02], [x + block - 1.02, base - 2.02]];
        pen.curve(line, 0.02, [a, [x + block / 2, base - 1.82], b]);
        for (const [k, t] of [0.2, 0.5, 0.8].entries()) {
          const [lx, ly] = [mix(a[0], b[0], t), base - 2.02 + Math.sin(t * Math.PI) * 0.2];
          for (const r of [0.24, 0.15]) pen.disc(withAlpha(gold, 0.22), lx, ly + 0.09, r);
          pen.ball(k === 1 ? gold : lerpColor(gold, pale, 0.4), lx, ly + 0.09, 0.07, 0.085, 0, 0.018);
        }
      }
      for (const { x, n, id, kind, own } of booths) {
        const floor = base - 0.56;
        const roll = rolls(own, 8);
        const crew = [0, 1].map(() => wearOf(look, own, dusk, colors.map((color) => light(look, color, 0.14))));
        const curtain = colors[wrap(n + Math.floor(firstHue * 7), colors.length)];
        const stripe = distinct(curtain, [gold, pale, ink], 80);
        const backdrop = single ? toned(look, colors[0], night ? 0.24 : 0.24) : lerpColor(near(look, 250, 0.26), ink, 0.12);
        // The stage
        pen.box(backdrop, x - 1.0, floor - 1.3, 2.0, 1.32, 0, 0.024);
        for (const r of [0.8, 0.56]) pen.clip((c) => c.rect(x - 1, floor - 1.3, 2, 1.3), () => pen.disc(withAlpha(gold, 0.16), x, floor - 0.5, r));
        const people = (who: 0 | 1): Wear => ({ ...crew[who], hat: 'turban', hatColor: distinct(crew[who].hair, [colors[wrap(n + who * 2 + 1, colors.length)], gold, pale], 90), style: roll[6 + who] < 0.5 ? 6 : crew[who].style === 6 ? 0 : crew[who].style });
        const S = 0.98 * puppetSize;
        const tie = (px: number, act: Act, mirror: boolean, bar: Dot, size = S) => {
          const m = mirror ? -1 : 1;
          const spots = anchors(act).map(([ax, ay]): Dot => [px + ax * size * m, floor - 0.05 + ay * size]);
          const ends: Dot[] = [bar, [bar[0] - 0.13 * m, bar[1]], [bar[0] + 0.13 * m, bar[1]]];
          const w = 0.008 + strings * 0.018;
          spots.forEach((spot, i) => {
            pen.line(line, w * 1.9, spot, ends[i]);
            pen.line(pale, w, spot, ends[i]);
          });
        };
        /** A puppet player behind the curtain rail, seen down to the belt */
        const player = (who: 0 | 1, px: number, hands: readonly [Dot, Dot], mood: Mood) => {
          pen.clip((c) => c.rect(x - 1.2, floor - 3, 2.4, 1.7), () => pen.at(px, floor - 1.02, 0.92, (p) => drawPerson(p, people(who), { hip: [0, -0.4], neck: [0, -0.78], hands, feet: [[-0.08, 0], [0.08, 0]], face: 0, nod: roll[5] * 0.3 - 0.15, mood }), 0, false, 0.026));
        };
        const bar = (at: Dot) => {
          for (const [dx, dy] of [[0.18, 0], [0.05, -0.05]]) {
            pen.line(line, 0.06, [at[0] - dx, at[1] - dy], [at[0] + dx, at[1] + dy]);
            pen.line(timber, 0.036, [at[0] - dx, at[1] - dy], [at[0] + dx, at[1] + dy]);
          }
        };
        const barL: Dot = [x - 0.48, floor - 1.42];
        const barR: Dot = [x + 0.46, floor - 1.42];
        const playing = roll[0] * 0.95 < show;
        const costumes = [0, 1, 2].map((k) => costumeOf(n * 3 + k + row, backdrop));
        const plain: Act = { head: 'turban', beard: true, hands: [[-0.28, 0.02], [0.28, 0.02]], bow: 0, swing: 0, wide: 0.32 };
        const flip = roll[1] < 0.5;
        const f = flip ? -1 : 1;
        const put = (k: number, px: number, act: Act, mirror: boolean, held?: (p: Pen) => void, more?: (p: Pen) => void, size = S) => pen.at(px, floor - 0.05, size, (p) => drawPuppet(p, costumes[k], act, held, more), 0, mirror, 0.026);
        const queen: Act = { ...plain, head: 'veil', beard: false, hands: [[-0.24, -0.16], [0.26, 0.1]], wide: 0.36 };
        if (kind === 'revolt') {
          // One puppet has taken over and moves the man
          const boss = costumes[0];
          pen.clip((c) => c.rect(x - 1.2, floor - 3, 2.4, 1.7), () => pen.at(x - 0.02, floor - 0.92, 1.24, (p) => drawPuppet(p, boss, { ...plain, head: 'crown', hands: [[-0.32, 0.12], [0.32, 0.12]], wide: 0.36 }), 0, false, 0.024));
          const handle: Dot = [x + 0.36, floor - 1.52];
          const other: Dot = [x - 0.42, floor - 1.52];
          bar(handle);
          bar(other);
          const manAt: Dot = [x + 0.38, floor - 0.06];
          if (playing) {
            for (const [hx, hy] of [[-0.3, -0.86], [0.02, -0.8], [0.32, -0.8]]) {
              pen.line(line, 0.03, [manAt[0] + hx * 0.8, manAt[1] + hy * 0.92], [handle[0] + hx * 0.5, handle[1]]);
              pen.line(pale, 0.015, [manAt[0] + hx * 0.8, manAt[1] + hy * 0.92], [handle[0] + hx * 0.5, handle[1]]);
            }
            pen.at(manAt[0], manAt[1], 0.8, (p) => drawPerson(p, people(0), { hip: [0, -0.42], neck: [0.02, -0.74], hands: [[-0.29, -0.86], [0.3, -0.84]], feet: [[-0.17, -0.02], [0.24, -0.14]], face: 0, nod: 0.2, mood: 'open' }), 0, false, 0.028);
          }
          tie(x - 0.46, queen, false, other, S * 0.94);
          put(1, x - 0.46, queen, false, undefined, undefined, S * 0.94);
        } else {
          if (playing) player(0, x - 0.48, [[-0.17, -0.46], [0.17, -0.46]], 'smile');
          if (roll[2] * 0.95 < show) player(1, x + 0.46, [[-0.17, -0.46], [0.17, -0.46]], roll[7] < 0.5 ? 'laugh' : 'shut');
          if (kind === 'court') {
            // The king bows too low
            const king: Act = { ...plain, head: 'crown', bow: 0.95, hands: [[-0.14, 0.24], [0.3, 0.2]], wide: 0.34, swing: -0.05 };
            tie(x - 0.42 * f, king, flip, flip ? barR : barL);
            tie(x + 0.5 * f, queen, !flip, flip ? barL : barR);
            put(1, x + 0.5 * f, queen, !flip);
            put(0, x - 0.42 * f, king, flip);
          } else if (kind === 'charmer') {
            const charmer: Act = { ...plain, hands: [[-0.06, 0.04], [0.16, -0.02]], wide: 0.34 };
            const dancer: Act = { ...plain, head: 'veil', beard: false, hands: [[-0.26, -0.3], [0.28, -0.28]], bow: -0.12, swing: 0.1, wide: 0.42 };
            tie(x - 0.5 * f, charmer, flip, flip ? barR : barL);
            tie(x + 0.56 * f, dancer, flip, flip ? barL : barR);
            put(1, x + 0.56 * f, dancer, flip);
            put(0, x - 0.5 * f, charmer, flip, (p) => {
              p.limb(p.look.ink, [[0.03, -0.76], [0.16, -0.68], [0.28, -0.56]], [0.022, 0.024, 0.024], 0);
              p.limb(gold, [[0.03, -0.76], [0.14, -0.7]], [0.02, 0.022]);
              p.ball(gold, 0.17, -0.67, 0.062);
              p.limb(timber, [[0.2, -0.64], [0.3, -0.55]], [0.026, 0.038]);
            });
            // It is a rope, with a knot and a loose end
            const rope: Dot[] = [[0.0, -0.12], [0.08, -0.32], [-0.08, -0.5], [0.06, -0.68], [0.0, -0.84]];
            const bx = x + 0.06 * f;
            pen.at(bx, floor - 0.03, 1, (p) => {
              p.limb(lerpColor(gold, pale, 0.3), rope, [0.04, 0.04, 0.04, 0.04, 0.04]);
              for (const [rx, ry] of sampleLimb(rope, [1, 1, 1, 1, 1], 5)) p.line(timber, 0.018, [rx - 0.03, ry + 0.02], [rx + 0.03, ry - 0.02]);
              p.ball(lerpColor(gold, pale, 0.3), 0.01, -0.74, 0.066, 0.05);
              for (const d of [-0.07, -0.02, 0.03, 0.08]) p.line(lerpColor(gold, pale, 0.3), 0.02, [0, -0.84], [d, -0.95]);
              p.form(timber, (c) => {
                c.moveTo(-0.16, -0.17);
                c.quadraticCurveTo(-0.21, 0, -0.1, 0.02);
                c.lineTo(0.1, 0.02);
                c.quadraticCurveTo(0.21, 0, 0.16, -0.17);
                c.closePath();
              });
              for (const y of [-0.12, -0.06]) p.curve(gold, 0.018, [[-0.16, y], [0, y + 0.02], [0.16, y]]);
            }, 0, false, 0.022);
          } else {
            const rider: Act = { ...plain, hands: [[-0.24, -0.2], [0.2, 0.1]], wide: 0.34, swing: -0.03 };
            const drummer: Act = { ...plain, head: 'cap', hands: [[-0.2, 0.14], [0.22, 0.16]], bow: 0.06, wide: 0.3 };
            tie(x - 0.46 * f, rider, flip, flip ? barR : barL);
            tie(x + 0.56 * f, drummer, !flip, flip ? barL : barR);
            put(1, x + 0.56 * f, drummer, !flip, (p) => {
              p.box(costumes[1].turban, -0.2, -0.58, 0.4, 0.2, 0.07);
              for (const s of [-1, 1]) p.ball(pale, s * 0.2, -0.48, 0.045, 0.1);
              p.line(pale, 0.02, [-0.14, -0.56], [-0.05, -0.4], [0.05, -0.56], [0.14, -0.4]);
            });
            // A horse of cloth goes round the rider
            put(0, x - 0.46 * f, rider, flip, undefined, (p) => {
              const coat = distinct(costumes[0].skirt, [pale, gold, ink], 90);
              p.limb(coat, [[-0.3, -0.3], [-0.46, -0.24], [-0.48, -0.04]], [0.05, 0.06, 0.025]);
              p.limb(coat, [[0.2, -0.28], [0.38, -0.46], [0.42, -0.66]], [0.13, 0.095, 0.075]);
              p.blob(coat, [[0.34, -0.74], [0.46, -0.78], [0.66, -0.6], [0.64, -0.52], [0.52, -0.54], [0.4, -0.58]]);
              p.poly(coat, [[0.38, -0.74], [0.4, -0.88], [0.46, -0.76]]);
              for (let k = 0; k < 5; k++) p.ball(costumes[0].turban, 0.33 - k * 0.045, -0.7 + k * 0.095, 0.05);
              p.disc(line, 0.49, -0.68, 0.022);
              p.line(costumes[0].trim, 0.03, [0.56, -0.7], [0.53, -0.54]);
              p.box(costumes[0].trim, -0.32, -0.34, 0.6, 0.09, 0.04);
            });
          }
          bar(barL);
          bar(barR);
        }
        // Curtains, rail and posts
        for (const s of [-1, 1]) {
          const drape = (c: Ctx) => {
            c.moveTo(x + s * 1.02, floor - 1.3);
            c.lineTo(x + s * 0.68, floor - 1.3);
            c.quadraticCurveTo(x + s * 0.8, floor - 0.8, x + s * 0.94, floor - 0.62);
            c.quadraticCurveTo(x + s * 0.8, floor - 0.3, x + s * 0.82, floor + 0.02);
            c.lineTo(x + s * 1.02, floor + 0.02);
            c.closePath();
          };
          pen.form(curtain, drape, 0.022);
          pen.clip(drape, () => {
            for (const d of [0.74, 0.84, 0.94]) pen.line(stripe, 0.034, [x + s * d, floor - 1.32], [x + s * (d + 0.1), floor - 0.62], [x + s * d, floor + 0.04]);
          });
          pen.ball(gold, x + s * 0.95, floor - 0.62, 0.055, undefined, 0, 0.018);
          pen.box(timber, x + s * 1.05 - 0.045, floor - 1.52, 0.09, 1.6, 0.02, 0.022);
          pen.ball(gold, x + s * 1.05, floor - 1.56, 0.07, undefined, 0, 0.02);
        }
        const valance = (c: Ctx) => {
          c.rect(x - 1.04, floor - 1.36, 2.08, 0.13);
          for (let k = 0; k < 8; k++) {
            c.moveTo(x - 1.04 + k * 0.26, floor - 1.24);
            c.lineTo(x - 0.91 + k * 0.26, floor - 1.08);
            c.lineTo(x - 0.78 + k * 0.26, floor - 1.24);
          }
        };
        // The rail is low enough for the hands; the strings pass before it
        pen.form(curtain, valance, 0.024);
        for (let k = 0; k < 8; k++) pen.ball(stripe, x - 0.91 + k * 0.26, floor - 1.21, 0.045, undefined, 0, 0.012);
        pen.flat(stripe, x - 1.03, floor - 1.35, 2.06, 0.035);
        // Front of the stage
        pen.box(timber, x - 1.12, floor, 2.24, 0.1, 0.02, 0.022);
        pen.box(lerpColor(curtain, ink, 0.2), x - 1.06, floor + 0.1, 2.12, 0.22, 0, 0.022);
        for (let k = 0; k < 8; k++) pen.poly(stripe, [[x - 0.93 + k * 0.265, floor + 0.14], [x - 0.85 + k * 0.265, floor + 0.21], [x - 0.93 + k * 0.265, floor + 0.28], [x - 1.01 + k * 0.265, floor + 0.21]], 0);

        // Beside the booth
        const gx = x + block / 2;
        if (wrap(id + row, 2)) {
          pen.at(gx, base - 0.24, 0.72, (p) => drawDrum(p, colors[wrap(n + 2, colors.length)], pale, gold), 0, false, 0.03);
          pen.at(gx + 0.02, base - 0.54, 0.34, (p) => POSES.sleep(p, furs[wrap(n, furs.length)]), 0, false, 0.036);
        } else {
          // Puppets for sale wait on a hook
          pen.line(timber, 0.06, [gx, base - 0.3], [gx, base - 1.62]);
          pen.line(timber, 0.05, [gx - 0.24, base - 1.5], [gx + 0.24, base - 1.5]);
          for (const s of [-1, 1]) {
            pen.line(line, 0.014, [gx + s * 0.16, base - 1.5], [gx + s * 0.16, base - 1.2]);
            pen.at(gx + s * 0.16, base - 0.68, 0.52, (p) => drawPuppet(p, costumeOf(n * 5 + s + 11, wall), { ...plain, head: s < 0 ? 'veil' : 'turban', beard: s > 0, hands: [[-0.16, 0.26], [0.16, 0.26]], wide: 0.26 }), s * 0.05, false, 0.034);
          }
        }

        // The front row knows the story
        for (let k = 0; k < 5; k++) {
          const crowd = crowdAt(row, id, k);
          const wear = wearOf(look, crowd, ground, colors.map((color) => light(look, color, 0.16)));
          const [there, size, tilt, arm, hat] = rolls(crowd, 5);
          if (there * 0.92 > show) continue;
          const s = 0.72 + size * 0.26;
          pen.at(x - 0.92 + k * 0.46 + (tilt - 0.5) * 0.1, base - 0.03 - (k % 2) * 0.03, s, (p) => drawViewer(p, { ...wear, hat: hat < 0.16 ? 'turban' : hat < 0.34 ? 'scarf' : 'none', hatColor: distinct(wear.top, [colors[wrap(n + k, colors.length)], ...colors, pale], 80) }, (tilt - 0.5) * 0.4, arm < 0.24 ? -1 : arm > 0.72 ? 1 : 0), 0, false, 0.028);
        }
      }
      pen.line(line, 0.03, [-halfX, base], [halfX, base]);
    }
    ctx.restore();
  },
};
