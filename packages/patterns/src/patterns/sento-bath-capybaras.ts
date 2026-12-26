import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'capybaraSize', label: 'Capybara Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'steam', label: 'Steam', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'bathHouse', label: 'Bath House Guests', min: 0.25, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Capybaras. One unit is the head's half width in front views. ─────────

interface Coat {
  fur: string;
  dark: string;
  nose: string;
  line: string;
  cloth: string;
  stripe: string;
}
type Calm = 'open' | 'half' | 'shut' | 'bliss';

function drawEye(pen: Pen, coat: Coat, x: number, y: number, calm: Calm, r = 0.13) {
  if (calm === 'open' || calm === 'half') {
    pen.disc(coat.line, x, y, r, r * 1.1);
    pen.disc(pen.look.pale, x - r * 0.3, y - r * 0.35, r * 0.32);
    if (calm === 'half') pen.form(coat.fur, (c) => c.rect(x - r * 1.5, y - r * 1.8, r * 3, r * 1.6), 0);
    if (calm === 'half') pen.line(coat.line, r * 0.55, [x - r * 1.25, y - r * 0.2], [x + r * 1.25, y - r * 0.2]);
  } else pen.arc(coat.line, r * 0.6, x, y + (calm === 'bliss' ? r * 0.6 : -r * 0.6), r * 1.1, calm === 'bliss' ? Math.PI * 1.08 : Math.PI * 0.08, calm === 'bliss' ? Math.PI * 1.92 : Math.PI * 0.92);
}

/** A folded towel that lies on a head */
function drawTowel(pen: Pen, { cloth, stripe }: Coat, x: number, y: number, turn = 0) {
  pen.at(x, y, 1, (p) => {
    p.box(cloth, -0.56, -0.2, 1.12, 0.24, 0.09);
    p.box(cloth, -0.5, -0.4, 1.02, 0.24, 0.1);
    for (const s of [0.24, 0.36]) p.flat(stripe, s, -0.37, 0.06, 0.18);
    for (const s of [0.28, 0.4]) p.flat(stripe, s, -0.17, 0.06, 0.18);
  }, turn);
}

function frontCapybara(pen: Pen, coat: Coat, calm: Calm, top: 'towel' | 'orange' | 'none') {
  const { fur, dark, nose, line } = coat;
  // Shoulders come out of the water
  pen.blob(fur, [[0, -0.1], [0.9, 0.05], [1.36, 0.75], [1.45, 1.7], [-1.45, 1.7], [-1.36, 0.75], [-0.9, 0.05]]);
  for (const s of [-1, 1]) pen.curve(dark, 0.07, [[s * 1.02, 0.62], [s * 1.12, 0.86], [s * 1.12, 1.1]]);
  for (const s of [-1, 1]) {
    pen.ball(fur, s * 0.7, -0.92, 0.22, 0.25, s * 0.5);
    pen.disc(dark, s * 0.71, -0.89, 0.1, 0.13, s * 0.5);
  }
  pen.blob(fur, [[0, -1.02], [0.5, -0.98], [0.8, -0.64], [0.86, 0], [0.92, 0.5], [0.66, 0.92], [0, 1.02], [-0.66, 0.92], [-0.92, 0.5], [-0.86, 0], [-0.8, -0.64], [-0.5, -0.98]]);
  pen.blob(lerpColor(fur, nose, 0.35), [[0, -0.08], [0.46, 0], [0.72, 0.36], [0.56, 0.8], [0, 0.9], [-0.56, 0.8], [-0.72, 0.36], [-0.46, 0]], 0);
  for (const s of [-1, 1]) {
    pen.disc(line, s * 0.24, 0.2, 0.1, 0.075, s * 0.5);
    drawEye(pen, coat, s * 0.62, -0.32, calm);
    for (let k = 0; k < 3; k++) pen.disc(line, s * (0.36 + (k % 2) * 0.13), 0.44 + k * 0.08, 0.026);
  }
  pen.line(line, 0.07, [0, 0.32], [0, 0.56]);
  pen.curve(line, 0.075, [[-0.32, 0.6], [-0.15, 0.7], [0, 0.56], [0.15, 0.7], [0.32, 0.6]]);
  if (top === 'towel') drawTowel(pen, coat, 0, -0.96);
}

/** Head from the side, looking to the right */
function sideHead(pen: Pen, coat: Coat, calm: Calm, top: boolean) {
  const { fur, dark, nose, line } = coat;
  pen.ball(fur, -0.42, -0.86, 0.2, 0.24, -0.4);
  pen.disc(dark, -0.4, -0.84, 0.09, 0.13, -0.4);
  pen.blob(fur, [[-0.86, 0.1], [-0.72, -0.62], [-0.24, -0.86], [0.42, -0.78], [1.02, -0.66], [1.32, -0.36], [1.34, 0.24], [1.06, 0.6], [0.3, 0.72], [-0.5, 0.78]]);
  pen.blob(lerpColor(fur, nose, 0.35), [[0.78, -0.56], [1.1, -0.56], [1.28, -0.28], [1.28, 0.2], [1.02, 0.5], [0.74, 0.3]], 0);
  pen.disc(line, 1.12, -0.24, 0.075, 0.1, 0.4);
  pen.curve(line, 0.075, [[1.28, 0.16], [1, 0.24], [0.74, 0.12]]);
  drawEye(pen, coat, 0.22, -0.36, calm);
  if (top) drawTowel(pen, coat, 0.04, -0.8, 0.05);
}

/** In the water from the side */
function sideCapybara(pen: Pen, coat: Coat, calm: Calm, top: boolean) {
  pen.blob(coat.fur, [[-2.3, 1.8], [-2.4, 0.9], [-1.7, 0.1], [-0.8, -0.16], [0.2, 0.2], [0.7, 0.9], [0.8, 1.8]]);
  for (const [x, y] of [[-1.7, 0.6], [-1.3, 0.42], [-1.45, 0.8], [-0.95, 0.66]]) pen.line(coat.dark, 0.07, [x, y], [x - 0.16, y + 0.16]);
  sideHead(pen, coat, calm, top);
}

/** On the floor: a barrel on short legs. Stands on y = 0, about 1.8 head units high. */
function wholeCapybara(pen: Pen, coat: Coat, calm: Calm, foam: string | null, sits = false) {
  const { fur, dark } = coat;
  const far = lerpColor(fur, dark, 0.5);
  if (!sits) for (const x of [-1.5, 0.35]) pen.limb(far, [[x, -0.7], [x + 0.06, -0.12]], [0.22, 0.14]);
  pen.blob(fur, sits ? [[-2, -0.1], [-2.1, -0.8], [-1.6, -1.6], [-0.7, -2.1], [0.1, -1.9], [0.4, -1.1], [0.3, -0.2], [-0.8, 0]] : [[-2.3, -0.8], [-2.1, -1.6], [-1.2, -1.95], [-0.2, -1.9], [0.6, -1.7], [0.8, -0.9], [0.2, -0.45], [-1, -0.36], [-2, -0.42]]);
  for (const [x, y] of [[-1.6, -1.2], [-1.2, -1.45], [-1.1, -1], [-0.7, -1.3]]) pen.line(dark, 0.07, [x, y], [x - 0.18, y + 0.14]);
  if (sits) {
    pen.blob(fur, [[-1.7, -0.1], [-1.7, -0.8], [-1, -1], [-0.6, -0.5], [-0.7, -0.06]]);
    pen.limb(fur, [[0.1, -1.1], [0.24, -0.5], [0.3, -0.1]], [0.26, 0.17, 0.14]);
    for (const x of [-0.7, 0.36]) pen.ball(dark, x, -0.08, 0.3, 0.12);
  } else for (const x of [-1.78, 0.2]) {
    pen.limb(fur, [[x, -0.7], [x + 0.02, -0.12]], [0.28, 0.16]);
    pen.ball(dark, x + 0.08, -0.08, 0.26, 0.11);
  }
  if (foam) for (const [x, y, r] of [[-1.7, -1.8, 0.3], [-1.3, -2.02, 0.36], [-0.86, -2, 0.3], [-0.5, -1.98, 0.36], [-1.46, -1.58, 0.24], [-0.9, -1.66, 0.28], [-2.05, -1.4, 0.2], [-0.2, -1.74, 0.2]]) if (!sits || x > -1.6) pen.ball(foam, x, y, r, undefined, 0, 0.08);
  pen.at(sits ? 0.36 : 0.96, sits ? -2.1 : -1.75, 1, (head) => sideHead(head, coat, calm, !foam), sits ? -0.06 : -0.1);
}

// ── The bath house ─────────

function drawOrange(pen: Pen, fruit: string, leaf: string, x: number, y: number, r: number) {
  pen.ball(fruit, x, y, r);
  pen.disc(light(pen.look, fruit, 0.5), x - r * 0.35, y - r * 0.38, r * 0.2);
  pen.blob(leaf, [[x, y - r * 0.8], [x + r * 0.7, y - r * 1.5], [x + r * 0.95, y - r * 0.95]]);
}

/** A bold curl of steam that rises from its foot */
function drawCurl(pen: Pen, color: string, edge: string, high: number, way: number) {
  const spine: Dot[] = [[0, 0], [way * 0.07, -high * 0.16], [-way * 0.05, -high * 0.36], [way * 0.06, -high * 0.58], [0, -high * 0.78], [way * 0.1, -high * 0.95], [way * 0.21, -high * 0.86], [way * 0.18, -high * 0.76], [way * 0.12, -high * 0.8]];
  const wide = [0.006, 0.028, 0.036, 0.038, 0.036, 0.033, 0.028, 0.022, 0.012];
  pen.limb(edge, spine, wide.map((w) => w + 0.016), 0);
  pen.limb(color, spine, wide, 0);
}

function drawBottle(pen: Pen, glass: string, milk: string, cap: string, x: number, y: number, h: number) {
  const trace = (c: Ctx) => {
    c.moveTo(x - h * 0.2, y);
    c.lineTo(x - h * 0.2, y - h * 0.55);
    c.quadraticCurveTo(x - h * 0.18, y - h * 0.7, x - h * 0.11, y - h * 0.76);
    c.lineTo(x - h * 0.11, y - h * 0.92);
    c.lineTo(x + h * 0.11, y - h * 0.92);
    c.lineTo(x + h * 0.11, y - h * 0.76);
    c.quadraticCurveTo(x + h * 0.18, y - h * 0.7, x + h * 0.2, y - h * 0.55);
    c.lineTo(x + h * 0.2, y);
    c.closePath();
  };
  pen.form(milk, trace, 0.012);
  pen.clip(trace, () => pen.flat(glass, x + h * 0.08, y - h, h * 0.2, h));
  pen.box(cap, x - h * 0.15, y - h, h * 0.3, h * 0.13, h * 0.03, 0.01);
}

function drawTub(pen: Pen, wood: string, band: string, x: number, y: number, w: number) {
  pen.poly(wood, [[x - w * 0.5, y - w * 0.52], [x + w * 0.5, y - w * 0.52], [x + w * 0.42, y], [x - w * 0.42, y]]);
  for (const t of [-0.24, 0, 0.24]) pen.line(deep(pen.look, wood, 0.4), 0.01, [x + t * w, y - w * 0.5], [x + t * w * 0.88, y]);
  pen.facet(band, [x - w * 0.47, y - w * 0.34], [x + w * 0.47, y - w * 0.34], [x + w * 0.455, y - w * 0.22], [x - w * 0.455, y - w * 0.22]);
}

interface Scene {
  sky: string;
  haze: string;
  mount: string;
  shade: string;
  snow: string;
  sea: string;
  wave: string;
  pine: string;
  sun: string;
  trunk: string;
}

/** The picture on the wall, `w` wide and `h` high, standing on y = 0 */
function drawPainting(pen: Pen, s: Scene, w: number, h: number, shift: number) {
  pen.flat(s.sky, 0, -h, w, h);
  pen.flat(s.haze, 0, -h * 0.55, w, h * 0.55);
  const peak = w * (0.36 + shift * 0.28);
  pen.disc(s.sun, peak + (shift < 0.5 ? 0.95 : -0.95), -h * 0.74, h * 0.13);
  const slope = (c: Ctx) => {
    c.moveTo(peak - 1.6, 0);
    c.quadraticCurveTo(peak - 0.52, -h * 0.3, peak - 0.17, -h * 0.9);
    c.lineTo(peak - 0.05, -h * 0.87);
    c.lineTo(peak + 0.05, -h * 0.91);
    c.lineTo(peak + 0.17, -h * 0.88);
    c.quadraticCurveTo(peak + 0.52, -h * 0.3, peak + 1.6, 0);
    c.closePath();
  };
  pen.form(s.mount, slope, 0.02);
  pen.clip(slope, () => {
    pen.facet(s.shade, [peak + 0.08, -h], [peak + 2, -h], [peak + 2, 0], [peak + 0.5, 0], [peak + 0.22, -h * 0.5]);
    pen.facet(s.snow, [peak - 0.6, -h], [peak + 0.6, -h], [peak + 0.4, -h * 0.55], [peak + 0.27, -h * 0.48], [peak + 0.2, -h * 0.62], [peak + 0.08, -h * 0.44], [peak, -h * 0.6], [peak - 0.13, -h * 0.42], [peak - 0.2, -h * 0.58], [peak - 0.34, -h * 0.46], [peak - 0.46, -h * 0.6]);
  });
  // Flat clouds
  for (const [x, y, l] of [[0.14, 0.72, 0.5], [0.8, 0.5, 0.6], [0.5, 0.36, 0.44]]) for (const [dx, dy, k] of [[0, 0, 1], [0.12, 0.06, 0.7]]) pen.box(s.snow, x * w + dx, -h * y + dy, l * k, 0.055, 0.03, 0);
  pen.flat(s.sea, 0, -h * 0.26, w, h * 0.26);
  for (let j = 0; j < 3; j++) for (let i = 0; i * 0.3 < w; i++) pen.arc(s.wave, 0.016, i * 0.3 + (j % 2) * 0.15, -h * 0.2 + j * h * 0.08, 0.08, Math.PI * 1.1, Math.PI * 1.9);
  // A pine leans in from each side
  for (const side of [0, 1]) {
    const [x, way] = [side ? w - 0.3 : 0.3, side ? -1 : 1];
    pen.limb(s.trunk, [[x - way * 0.1, 0], [x, -h * 0.3], [x + way * 0.14, -h * 0.66]], [0.05, 0.04, 0.02]);
    for (const [dx, dy, r] of [[0.16, 0.7, 0.2], [-0.08, 0.52, 0.2], [0.3, 0.44, 0.18]]) {
      pen.form(s.pine, (c) => {
        c.moveTo(x + way * dx - r, -h * dy);
        c.quadraticCurveTo(x + way * dx - r * 0.7, -h * dy - r * 0.8, x + way * dx, -h * dy - r * 0.62);
        c.quadraticCurveTo(x + way * dx + r * 0.7, -h * dy - r * 0.8, x + way * dx + r, -h * dy);
        c.closePath();
      }, 0.014);
    }
  }
}

// scheme-mode: semantic — bg for tiles and steam, foregrounds for the wall picture, water, towels and tubs
export const sentoBathCapybaras: PatternGenerator = {
  name: 'sento-bath-capybaras',
  displayName: 'Sento Bath Capybaras',
  description:
    'The bath house has capybara day. They sit in rows with a towel on the head, oranges float past, one is scrubbed with foam and smiles, a mountain is painted on the wall, an old man has not noticed anything, and cold milk waits in small bottles.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const capybaraSize = getParam(options, paramDefs, 'capybaraSize');
    const steam = getParam(options, paramDefs, 'steam');
    const bathHouse = getParam(options, paramDefs, 'bathHouse');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, firstHue, firstPlace] = rolls(forkRand(rand), 4);
    const hallAt = forkPlaces(rand);
    const bathAt = forkPlaces(rand);
    const steamAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.3, 64);

    const colors = single ? [look.brights[0], toned(look, look.brights[0], 0.72)] : look.brights.map((color) => toned(look, color, night ? 0.6 : 0.5));
    const line = lerpColor(ink, colors[0], 0.06);
    const tile = night ? toned(look, lerpColor(bg, near(look, 200, 0.5), 0.5), 0.36) : lerpColor(pale, near(look, 190, 0.7), 0.18);
    const joint = lerpColor(tile, ink, night ? 0.3 : 0.16);
    const water = single ? toned(look, colors[0], night ? 0.42 : 0.62) : near(look, 190, night ? 0.44 : 0.6);
    const deepWater = lerpColor(water, ink, 0.22);
    const wood = single ? lerpColor(colors[0], pale, 0.5) : near(look, 34, night ? 0.6 : 0.66);
    const brown = single ? lerpColor(colors[0], ink, 0.2) : lerpColor(near(look, 26, 0.5), near(look, 38, 0.5), 0.5);
    const orange = single ? pale : near(look, 28, 0.68);
    const leaf = single ? deep(look, colors[0], 0.5) : near(look, 135, 0.44);
    const vapour = night ? lerpColor(pale, water, 0.16) : pale;
    const scene: Scene = {
      sky: single ? toned(look, colors[0], night ? 0.26 : 0.72) : near(look, 212, night ? 0.4 : 0.6),
      haze: single ? toned(look, colors[0], night ? 0.36 : 0.82) : lerpColor(near(look, 212, night ? 0.5 : 0.7), near(look, 20, 0.72), 0.35),
      mount: single ? toned(look, colors[0], night ? 0.56 : 0.36) : near(look, 222, night ? 0.54 : 0.36),
      shade: single ? toned(look, colors[0], night ? 0.44 : 0.22) : near(look, 226, night ? 0.4 : 0.22),
      snow: pale,
      sea: single ? toned(look, colors[0], night ? 0.3 : 0.55) : near(look, 205, night ? 0.36 : 0.48),
      wave: pale,
      pine: single ? toned(look, colors[0], night ? 0.18 : 0.18) : near(look, 140, night ? 0.4 : 0.34),
      sun: single ? pale : near(look, 6, 0.56),
      trunk: single ? line : near(look, 24, 0.3),
    };
    const furs = [brown, lerpColor(brown, pale, 0.24), lerpColor(brown, ink, 0.24), lerpColor(brown, wood, 0.5)];
    const coatOf = (n: number): Coat => {
      const fur = furs[wrap(n * 3 + Math.floor(n / 2), furs.length)];
      return { fur, dark: lerpColor(fur, ink, 0.4), nose: lerpColor(fur, ink, 0.5), line, cloth: night ? pale : lerpColor(pale, '#ffffff', 0.5), stripe: colors[wrap(n + Math.floor(firstHue * 5), colors.length)] };
    };
    const rim = 0.022;
    const down = 2.46;
    const block = 5.95;
    const offY = (slideY - 0.5) * down + 1.1;
    pen.flat(tile, -halfX, -halfY, halfX * 2, halfY * 2);

    /** Tiles with joints */
    const tiles = (x0: number, y0: number, x1: number, y1: number, face: string, seam: string, s: number) => {
      const [a, b] = [Math.max(x0, -halfX - 0.1), Math.min(x1, halfX + 0.1)];
      if (a >= b) return;
      pen.flat(face, a, y0, b - a, y1 - y0);
      for (let x = Math.ceil((a - x0) / s) * s + x0; x < b; x += s) pen.line(seam, 0.012, [x, y0], [x, y1]);
      for (let y = y0; y <= y1 + 0.001; y += s) pen.line(seam, 0.012, [a, y], [b, y]);
    };

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + down; row++) {
      const base = offY + row * down;
      if (base - down - 0.2 > halfY || base + 0.1 < -halfY) continue;
      const slide = (slideX + row * 0.43) * block;
      const top = base - down;
      for (let i = Math.floor((-halfX - slide) / block) - 1; i * block + slide < halfX + block; i++) {
        const x0 = slide + i * block;
        if (x0 > halfX + 0.8 || x0 + block < -halfX - 0.8) continue;
        const own = hallAt(row, i);
        const [shift, hue, who, guest] = rolls(own, 4);
        const hall = Math.floor(firstHue * 7 + hue * 3) + i * 2 + row;
        const accent = colors[wrap(hall, colors.length)];
        const poolW = 3.62;
        const x1 = x0 + poolW;
        // The wall with its picture
        tiles(x0, top, x0 + block, base - 0.4, tile, joint, 0.17);
        ctx.save();
        ctx.translate(x0 + 0.1, top + 1.24);
        ctx.beginPath();
        ctx.rect(0, -1.1, poolW - 0.2, 1.1);
        ctx.clip();
        drawPainting(pen, scene, poolW - 0.2, 1.1, shift);
        ctx.restore();
        pen.stroke(line, 0.07, (c) => c.rect(x0 + 0.1, top + 0.14, poolW - 0.2, 1.1));
        pen.stroke(wood, 0.035, (c) => c.rect(x0 + 0.1, top + 0.14, poolW - 0.2, 1.1));

        // The pool
        const [edge, front] = [top + 1.34, base - 0.42];
        pen.box(lerpColor(tile, pale, 0.5), x0 + 0.02, edge - 0.06, poolW - 0.04, 0.1, 0.02, rim);
        const basin = (c: Ctx) => c.rect(x0 + 0.06, edge + 0.04, poolW - 0.12, front - edge);
        pen.form(water, basin, rim);
        pen.clip(basin, () => {
          pen.flat(deepWater, x0, edge, poolW, 0.13);
          for (let k = 0; k < 13; k++) {
            const [wx, wy] = [x0 + ((k * 0.617 + shift) % 1) * poolW, edge + 0.24 + ((k * 0.383) % 1) * 0.7];
            pen.curve(withAlpha(pale, 0.7), 0.018, [[wx - 0.16, wy], [wx - 0.05, wy - 0.03], [wx + 0.05, wy + 0.02], [wx + 0.16, wy - 0.01]]);
          }
        });
        // Steam rises between the bathers and the picture
        for (let k = 0; k < 11; k++) {
          const [there, sx, sy, high] = rolls(steamAt(row, i, k), 4);
          if (there > steam) continue;
          pen.at(x0 + 0.24 + ((k + sx * 0.3) / 11) * (poolW - 0.5), edge + 0.16 - sy * 0.1, 1, (p) => drawCurl(p, vapour, line, 0.66 + high * 0.44, k % 2 ? 1 : -1));
        }
        // Bathers in two rows, the far one first
        const bather = (x: number, level: number, draw: () => void, wide: number) => {
          if (x < -halfX - 0.9 || x > halfX + 0.9) return;
          pen.disc(withAlpha(pale, 0.55), x, level, wide + 0.06, 0.06);
          pen.clip((c) => c.rect(x - 2, level - 3, 4, 3 + 0.01), draw);
          pen.curve(pale, 0.024, [[x - wide, level - 0.004], [x - wide * 0.4, level + 0.03], [x + wide * 0.4, level + 0.03], [x + wide, level - 0.004]]);
        };
        for (const line2 of [0, 1]) {
          const level = line2 ? front - 0.1 : edge + 0.36;
          const count = line2 ? 4 : 5;
          for (let k = 0; k < count; k++) {
            const [kind, calm, dx, mirror, orangeAt] = rolls(bathAt(row, i, line2, k), 5);
            const wear = wearOf(look, bathAt(row, i, line2 + 5, k), water, colors);
            const x = x0 + 0.42 + ((k + 0.5 + (dx - 0.5) * 0.12) / count) * (poolW - 0.84) + (line2 ? 0 : 0.08);
            const turn = Math.floor(firstPlace * 60) + i + row * 2;
            const slot = line2 ? [1, 2, 0, 2][wrap(k + turn, 4)] : wrap(k + turn, 5);
            const mood = pick<Calm>(['half', 'shut', 'open', 'bliss', 'half'], calm);
            const n = hall + k * 2 + line2;
            const size = 0.265 * capybaraSize * (line2 ? 1.06 : 0.94);
            // One place per row is for a person. The old man in front stays whatever happens.
            const old = line2 === 1 && slot === 1;
            if (old || ((slot === 3 || (slot === 1 && kind < bathHouse)) && who < bathHouse + 0.1 && !line2)) {
              const more: Partial<Wear> = old ? { style: 6, hair: distinct(wear.skin, [lerpColor(pale, ink, 0.08), ink], 50), old: true, hat: 'none' } : { style: Math.floor(kind * 4) + 1, hat: 'none', child: kind > 0.6 };
              bather(x, level, () => pen.at(x, level + 0.36, 0.78, (p) => {
                drawPerson(p, { ...wear, ...more, top: distinct(wear.skin, [accent, pale, ink], 90), sleeve: 0, cloth: 1, legs: 'shorts' }, { hip: [0, -0.42], neck: [0, -0.76], hands: old ? [[-0.12, -0.42], [0.12, -0.42]] : [[-0.26, -0.56], [0.22, -0.84]], feet: [[-0.05, 0], [0.05, 0]], face: 0, mood: old ? 'sleep' : 'laugh' }, { head: old ? (h) => drawTowel(h, coatOf(n), 0, -0.86) : undefined });
              }, 0, false, 0.03), 0.2);
            } else if (slot === 0 || slot === 4) bather(x + (mirror < 0.5 ? 0.12 : -0.12), level, () => pen.at(x + (mirror < 0.5 ? 0.12 : -0.12), level - size * 0.86, size, (p) => sideCapybara(p, coatOf(n), mood, true), 0, mirror >= 0.5, 0.09), size * 1.9);
            else bather(x, level, () => pen.at(x, level - size * 0.92, size, (p) => frontCapybara(p, coatOf(n), mood, 'towel'), (dx - 0.5) * 0.1, false, 0.09), size * 1.45);
            const ox = x + 0.4;
            if (k < count - 1 && ox < x1 - 0.2) {
              pen.disc(deepWater, ox, level + 0.03, 0.1, 0.03);
              pen.clip((c) => c.rect(ox - 1, level - 1, 2, 1.03), () => drawOrange(pen, orange, leaf, ox, level - 0.01, 0.075 + orangeAt * 0.02));
            }
          }
        }
        for (const [k, at] of [0.13, 0.42, 0.66, 0.9].entries()) {
          const ox = x0 + at * poolW + shift * 0.16;
          const oy = front - 0.05 + (k % 2) * 0.02;
          pen.clip((c) => c.rect(ox - 1, oy - 1, 2, 1.03), () => drawOrange(pen, orange, leaf, ox, oy - 0.03, 0.08));
          pen.line(pale, 0.02, [ox - 0.12, oy + 0.03], [ox + 0.12, oy + 0.03]);
        }
        // The front wall of the pool
        pen.box(lerpColor(tile, pale, 0.6), x0 - 0.04, front - 0.03, poolW + 0.08, 0.11, 0.03, rim);
        for (let k = 0; k * 0.18 < poolW - 0.02; k++) pen.box(k % 2 ? accent : lerpColor(tile, pale, 0.5), x0 + 0.01 + k * 0.18, front + 0.08, 0.18, 0.16, 0, 0.012);

        // The place to wash
        const floor = base - 0.12;
        const washW = block - poolW;
        const wx = x1 + washW / 2 - 0.3;
        tiles(x1 + 0.04, base - 0.18, x0 + block, base, lerpColor(tile, ink, 0.2), joint, 0.18);
        if (x0 > -halfX - 0.8) tiles(x0, base - 0.18, x1 + 0.04, base, lerpColor(tile, ink, 0.2), joint, 0.18);
        else tiles(-halfX - 0.2, base - 0.18, x1 + 0.04, base, lerpColor(tile, ink, 0.2), joint, 0.18);
        if (wx + washW < -halfX || wx - washW > halfX) continue;
        // Shelf with cold milk
        const shelf = top + 0.66;
        pen.box(line, x1 + 0.2, top + 0.2, washW - 0.4, 0.62, 0.03, rim);
        pen.flat(lerpColor(water, pale, 0.4), x1 + 0.24, top + 0.24, washW - 0.48, 0.54);
        for (let k = 0; k < 7; k++) if (((hue * 7 + k * 0.37) % 1) < bathHouse + 0.1) drawBottle(pen, withAlpha(water, 0.5), k % 3 === 1 ? wood : pale, k % 3 === 1 ? accent : colors[wrap(hall + 1, colors.length)], x1 + 0.42 + k * 0.245, shelf + 0.06, 0.32);
        pen.box(wood, x1 + 0.18, shelf + 0.06, washW - 0.36, 0.06, 0.01, 0.014);
        // Taps
        for (const k of [0.3, 0.76]) {
          const tx = x1 + washW * k;
          pen.ball(lerpColor(water, pale, 0.55), tx, top + 1.18, 0.17, 0.21, 0, rim);
          pen.line(pale, 0.03, [tx - 0.08, top + 1.2], [tx + 0.02, top + 1.06]);
          pen.limb(near(look, 48, 0.72), [[tx, top + 1.5], [tx + 0.12, top + 1.5], [tx + 0.13, top + 1.58]], [0.03, 0.026, 0.026], 0.014);
        }
        pen.ball(withAlpha(water, 0.6), wx, floor - 0.02, 0.8, 0.08, 0, 0);
        const scrubber = wearOf(look, bathAt(row, i, 9), tile, colors);
        const helper = wearOf(look, bathAt(row, i, 10), tile, colors);
        const towelled = (wear: Wear): Partial<Wear> => ({ top: distinct(wear.skin, [wear.top, accent, pale, ink], 90), sleeve: 0.45, legs: 'shorts', hat: 'band', hatColor: distinct(wear.hair, [pale, accent, ink], 80), shoe: wear.skin });
        const b = 0.25 * capybaraSize;
        if (wrap(hall, 2) === 0) {
          // One is scrubbed and smiles
          pen.at(wx + 0.12, floor, b, (p) => wholeCapybara(p, coatOf(hall + 1), 'bliss', night ? pale : lerpColor(pale, '#ffffff', 0.4)), 0, false, 0.09);
          if (guest < bathHouse + 0.15) pen.at(wx - 0.62, floor + 0.03, 0.78, (p) => drawPerson(p, { ...scrubber, ...towelled(scrubber) }, { hip: [-0.02, -0.44], neck: [0.09, -0.74], hands: [[0.34, -0.68], [0.4, -0.62]], feet: [[-0.14, 0], [0.12, 0]], mood: 'laugh' }, { held: [null, (h) => {
            h.box(wood, -0.05, -0.02, 0.13, 0.05, 0.015);
            h.flat(pale, -0.04, 0.03, 0.11, 0.03);
          }] }), 0, false, 0.03);
          drawTub(pen, wood, accent, wx - 0.86, floor + 0.1, 0.22);
        } else {
          // One sits and waits while a child pours
          pen.at(wx - 0.02, floor, b, (p) => wholeCapybara(p, coatOf(hall + 2), 'half', null, true), 0, false, 0.09);
          if (guest < bathHouse + 0.15) pen.at(wx + 0.62, floor + 0.03, 0.66, (p) => drawPerson(p, { ...helper, ...towelled(helper), child: true }, { ...STAND, hands: [[0.2, -0.62], [0.28, -0.6]], mood: 'smile' }, { held: [null, (h) => drawTub(h, wood, accent, 0, 0.06, 0.24)] }), 0, true, 0.03);
          drawTub(pen, wood, colors[wrap(hall + 1, colors.length)], wx - 0.68, floor + 0.05, 0.26);
          drawOrange(pen, orange, leaf, wx - 0.68, floor - 0.14, 0.07);
        }
        // Cold milk after the bath, one hand on the hip
        const drinker = wearOf(look, bathAt(row, i, 11), tile, colors);
        if (hue < bathHouse + 0.1) pen.at(x0 + block - 0.26, floor + 0.05, 0.8, (p) => drawPerson(p, { ...drinker, legs: 'skirt', sleeve: 0.95, low: drinker.top, cloth: 3 + (hall % 3), hat: 'none', shoe: drinker.skin, old: guest > 0.6, hair: guest > 0.6 ? distinct(drinker.skin, [lerpColor(ink, pale, 0.8), ink], 50) : drinker.hair }, { hip: [0, -0.44], neck: [-0.01, -0.77], hands: [[-0.13, -0.5], [0.17, -0.89]], feet: [[-0.09, 0], [0.09, 0]], nod: -0.24, mood: 'shut', arms: [1, -1] }, { held: [null, (h) => h.at(0, 0, 1, (q) => drawBottle(q, withAlpha(water, 0.5), pale, accent, 0, 0.05, 0.17), -1.1)] }), 0, true, 0.03);
      }

      pen.line(line, 0.03, [-halfX - 0.2, base], [halfX + 0.2, base]);
    }
    ctx.restore();
  },
};
