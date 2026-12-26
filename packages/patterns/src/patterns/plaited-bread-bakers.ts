import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'strandSize', label: 'Strand Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'plaiting', label: 'Plaiting (simple to out of hand)', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'bakery', label: 'Bakery', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

/** A colour that is only changed when it is darker or brighter than this range */
function within(look: Look, color: string, low: number, high: number): string {
  const span = Math.log(lightness(look.pale) / lightness(look.ink));
  if (span < 0.05) return color;
  const now = Math.log(lightness(color) / lightness(look.ink)) / span;
  return now < low ? toned(look, color, low) : now > high ? toned(look, color, high) : color;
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
  /** Draws the arms alone, for hands that lie on something in front of the body */
  armsOnly?: boolean;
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
  else if (style === 1) pen.blob(hair, front ? [[0, -1.15], [1.05, -0.7], [1.2, 0.5], [1.05, 1.5], [0.66, 1.3], [0.5, 0.5], [-0.5, 0.5], [-0.66, 1.3], [-1.05, 1.5], [-1.2, 0.5], [-1.05, -0.7]] : [[-0.1, -1.12], [-1.05, -0.7], [-1.35, 0.3], [-1.3, 1.4], [-0.55, 1.45], [0, 0.8]]);
  else if (style === 7) pen.blob(hair, front ? [[0, -1.15], [1.1, -0.6], [1.15, 0.6], [0.7, 0.95], [0.45, 0.5], [-0.45, 0.5], [-0.7, 0.95], [-1.15, 0.6], [-1.1, -0.6]] : [[-0.1, -1.12], [-1.1, -0.6], [-1.22, 0.5], [-0.7, 0.95], [0, 0.7]]);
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

/** A hand that points along x: open with four fingers, or closed round something */
function drawHand(pen: Pen, skin: string, x: number, y: number, r: number, turn: number, thumbUp: boolean, closed = false) {
  pen.at(x, y, r, (p) => {
    const s = thumbUp ? -1 : 1;
    if (p.pixel < 3.4) {
      p.ball(skin, 0.3, 0, 1.15, 0.9);
      return;
    }
    if (closed) {
      p.ball(skin, 0.35, 0, 1.12, 1.05);
      p.limb(skin, [[-0.1, s * 0.7], [0.75, s * 0.85]], [0.34, 0.3]);
      for (const k of [-0.42, 0, 0.42]) p.line(deep(p.look, skin, 0.5), 0.12, [0.75, k - s * 0.12], [1.4, k - s * 0.12]);
      return;
    }
    p.limb(skin, [[0, s * 0.5], [0.55, s * 1.15], [1.0, s * 1.3]], [0.4, 0.3, 0.24]);
    for (const k of [0, 1, 2, 3]) p.limb(skin, [[0.4, -0.58 + k * 0.39], [k === 0 || k === 3 ? 1.55 : 1.9, -0.74 + k * 0.49]], [0.27, 0.22]);
    p.disc(skin, 0.28, 0, 0.98, 0.84);
  }, turn, false, 0.17);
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
    const outward = ([1, -1] as const).map((bend) => elbow(start, hands[i], 0.168, 0.162, bend)).sort((a, b) => side * (b[0] - a[0]))[0];
    const joint = front && !pose.arms ? outward : elbow(start, hands[i], 0.168, 0.162, arms[i]);
    const tone = i || front ? top : deep(look, top, 0.16);
    pen.limb(skin, [start, joint, hands[i]], [0.036 * thin, 0.03 * thin, 0.022 * thin]);
    if (sleeve > 0) pen.limb(tone, sleeve > 0.6 ? [start, joint, between(joint, hands[i], sleeve * 0.82)] : [start, between(start, joint, sleeve * 1.7)], [0.046 * thin, 0.038 * thin, 0.034 * thin]);
    const held = extra.held?.[i];
    drawHand(pen, skin, hands[i][0], hands[i][1], 0.029 * (wear.child ? 1.1 : 1), Math.atan2(hands[i][1] - joint[1], hands[i][0] - joint[0]), side * (front ? 1 : way) > 0, held !== undefined && held !== null);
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

  if (extra.armsOnly) {
    arm(0);
    arm(1);
    return;
  }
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

// ── Ways and plaits ─────────

interface Way {
  length: number;
  /** x, y and the heading at a share of the length */
  at: (t: number) => readonly [number, number, number];
}

/** A smooth line through the points that can be walked at an even pace */
function wayOf(points: readonly Dot[], closed = false): Way {
  const line = closed ? [...points, points[0], points[1], points[2]] : points;
  const all = sampleLimb(line, [1], 14).map(([x, y]): Dot => [x, y]);
  const spots = closed ? all.slice(14, all.length - 14) : all;
  const far = [0];
  for (let i = 1; i < spots.length; i++) far.push(far[i - 1] + Math.hypot(spots[i][0] - spots[i - 1][0], spots[i][1] - spots[i - 1][1]));
  const length = far[far.length - 1];
  return {
    length,
    at: (share) => {
      const want = (closed ? share - Math.floor(share) : Math.max(0, Math.min(1, share))) * length;
      let i = 1;
      while (i < spots.length - 1 && far[i] < want) i++;
      const [a, b] = [spots[i - 1], spots[i]];
      const [x, y] = between(a, b, (want - far[i - 1]) / Math.max(1e-6, far[i] - far[i - 1]));
      return [x, y, Math.atan2(b[1] - a[1], b[0] - a[0])];
    },
  };
}
const ringWay = (x: number, y: number, rx: number, ry = rx) => wayOf(Array.from({ length: 12 }, (_, i): Dot => [x + Math.cos((i / 12) * TAU) * rx, y + Math.sin((i / 12) * TAU) * ry]), true);

interface Plait {
  way: Way;
  strands: number;
  width: number;
  /** Which strand goes on top: in turns, towards the middle from both sides, or always the same */
  weave?: 'flat' | 'chevron' | 'rope';
  closed?: boolean;
  /** Width at both ends, as a share of the full one */
  ends?: readonly [number, number];
  /** One colour for each strand, or one for all */
  colors: readonly string[];
  baked?: boolean;
  seeds?: string;
  /** Where the open strands lead that nobody has plaited yet */
  open?: readonly (readonly Dot[])[];
}

/**
 * Strands that really go over and under each other. In every step the strands on
 * neighbouring places change sides, first the pairs from an even place, then the
 * others. The weave decides which one of a pair lies on top.
 */
function drawPlait(pen: Pen, { way, strands: n, width, weave = 'flat', closed = false, ends = [1, 1], colors, baked = false, seeds, open }: Plait, tight = 1) {
  const { ctx, look, pixel } = pen;
  const gap = width / (n + 0.25);
  const count = Math.max(4, Math.round(way.length / gap / 0.98 / tight / 2) * 2);
  const taper = (t: number) => (closed ? 1 : mix(ends[0], 1, Math.min(1, Math.max(0, t) / 0.16) ** 0.7) * mix(ends[1], 1, Math.min(1, Math.max(0, 1 - t) / 0.16) ** 0.7));
  const place = (slot: number, step: number): Dot => {
    const t = step / count;
    const [x, y, turn] = way.at(t);
    const off = (slot - (n - 1) / 2) * gap * taper(t);
    const beyond = closed ? 0 : (Math.max(0, t - 1) + Math.min(0, t)) * way.length;
    return [x - Math.sin(turn) * off + Math.cos(turn) * beyond, y + Math.cos(turn) * off + Math.sin(turn) * beyond];
  };
  // Who is where after each step
  const rows = [Array.from({ length: n }, (_, i) => i)];
  for (let k = 0; k < count + 1; k++) {
    const next = [...rows[k]];
    for (let c = k % 2; c < n - 1; c += 2) [next[c], next[c + 1]] = [next[c + 1], next[c]];
    rows.push(next);
  }
  const slotOf = (strand: number, step: number) => {
    if (step < 0) return rows[0].indexOf(strand) + (rows[0].indexOf(strand) % 2 ? -1 : 1);
    return rows[Math.min(count + 1, step)].indexOf(strand);
  };
  interface Piece { points: Dot[]; r: number; color: string; over: boolean; id: number }
  const pieces: Piece[] = [];
  for (let k = 0; k < count; k++) for (let c = 0; c < n; c++) {
    const strand = rows[k][c];
    const to = rows[k + 1].indexOf(strand);
    const low = Math.min(c, to);
    const right = to > c;
    const over = to !== c && (weave === 'rope' ? right : weave === 'chevron' ? right === low < (n - 1) / 2 : right === (low % 2 === 0));
    const [before, after] = [closed && k === 0 ? c + (c % 2 ? 1 : -1) : slotOf(strand, k - 1), slotOf(strand, k + 2)];
    const four = [place(before, k - 1), place(c, k), place(to, k + 1), place(after, k + 2)];
    const points = [-0.05, 0.14, 0.32, 0.5, 0.68, 0.86, 1.05].map((t): Dot => {
      const [p, q, s, u] = four;
      const at = (i: 0 | 1) => 0.5 * (2 * q[i] + (s[i] - p[i]) * t + (2 * p[i] - 5 * q[i] + 4 * s[i] - u[i]) * t * t + (3 * q[i] - p[i] - 3 * s[i] + u[i]) * t * t * t);
      return [at(0), at(1)];
    });
    pieces.push({ points, r: gap * 0.66 * taper((k + 0.5) / count), color: colors[strand % colors.length], over, id: k * n + c });
  }
  const swell = [0.9, 0.99, 1.05, 1.07, 1.05, 0.99, 0.9];
  const side = (points: readonly Dot[], r: number, off: number): Dot[] => points.map(([x, y], i) => {
    const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(points.length - 1, i + 1)]];
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
    return [x - Math.sin(turn) * r * swell[i] * off, y + Math.cos(turn) * r * swell[i] * off];
  });
  const run = (points: readonly Dot[]) => points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point)));
  const rim = Math.max(0.011, 1.1 / pixel);
  const draw = ({ points, r, color, over, id }: Piece) => {
    const tone = baked && !over ? lerpColor(color, look.pale, 0.3) : color;
    const edge = deep(look, color, 0.66);
    const [left, right] = [side(points, r, -1), side(points, r, 1)];
    if (over) {
      // The shadow on the strand below
      ctx.strokeStyle = withAlpha(deep(look, color, 0.8), 0.32);
      ctx.lineWidth = r * 0.62;
      ctx.lineCap = 'butt';
      ctx.beginPath();
      run(left.slice(1, 6));
      run(right.slice(1, 6));
      ctx.stroke();
    }
    ctx.fillStyle = tone;
    ctx.beginPath();
    run([...left, ...right.reverse()]);
    ctx.fill();
    right.reverse();
    // Light comes from the upper left
    const [a, b] = [points[1], points[5]];
    const lit = (b[0] - a[0]) * 0.84 - (b[1] - a[1]) * 0.54 > 0 ? -1 : 1;
    if (r * pixel > 2.2) {
      ctx.lineCap = 'butt';
      ctx.strokeStyle = deep(look, tone, baked ? 0.24 : 0.13);
      ctx.lineWidth = r * 0.5;
      ctx.beginPath();
      run(side(points, r, -lit * 0.72));
      ctx.stroke();
    }
    ctx.strokeStyle = edge;
    ctx.lineWidth = rim;
    ctx.beginPath();
    run(left);
    run(right);
    ctx.stroke();
    if (over && r * pixel > 3) {
      ctx.lineCap = 'round';
      ctx.strokeStyle = light(look, color, baked ? 0.62 : 0.75);
      ctx.lineWidth = r * 0.24;
      ctx.beginPath();
      run(side(points, r, lit * 0.45).slice(2, 5));
      ctx.stroke();
      if (seeds && r * pixel > 5) for (const s of [0, 1, 2]) {
        const [u, v] = [(id * 0.618 + s * 0.37) % 1, (id * 0.414 + s * 0.61) % 1];
        const [x, y] = points[1 + Math.floor(u * 5)];
        pen.disc(seeds, x + (v - 0.5) * r * 0.8, y + (u - 0.4) * r * 0.7, r * 0.15, r * 0.085, id + s * 2);
      }
    }
  };
  // Loose strands first, they come out from below the last step
  if (open) rows[count].forEach((strand, slot) => {
    const target = open[slot % open.length];
    const from = [place(slotOf(strand, count - 1), count - 1), place(slot, count)];
    const r = gap * 0.62;
    const line = [...from, ...target];
    pen.limb(colors[strand % colors.length], line, line.map((_, i) => r * mix(1, 0.8, i / (line.length - 1))), 0.022);
    pen.curve(light(look, colors[strand % colors.length], 0.7), r * 0.26, line.slice(1).map(([x, y]): Dot => [x - r * 0.25, y - r * 0.3]));
  });
  if (!closed) for (const [t, share] of [[0, ends[0]], [1, ends[1]]] as const) if (share < 0.8 && !(open && t === 1)) {
    const [x, y, turn] = way.at(t);
    pen.at(x, y, 1, (p) => p.ball(baked ? deep(look, colors[0], 0.1) : colors[0], t ? -0.01 : 0.01, 0, gap * 1.05, Math.max(gap * 0.8, width * share * 0.4), 0, 0.022), turn);
  }
  for (const piece of pieces) if (!piece.over) draw(piece);
  for (const piece of pieces) if (piece.over) draw(piece);
}

// ── The bakery. A row is a wall, a table seen from above and bakers between them. ─────────

interface Tones {
  raw: string;
  gold: string;
  brown: string;
  doughs: readonly string[];
  wood: string;
  metal: string;
  linen: string;
  seed: string;
  shade: string;
}
interface Kitchen {
  pen: Pen;
  look: Look;
  tones: Tones;
  /** Colours for cloths and things */
  paints: readonly string[];
  size: number;
  /** 0.8 to 1.25, fewer turns at the low end */
  tight: number;
  /** 0 to 1: more strands, more trouble */
  wild: number;
  roll: number;
}
interface Baker {
  x: number;
  /** On the table, from the middle of the scene */
  hands: readonly [Dot, Dot];
  mood?: Mood;
  nod?: number;
  face?: -1 | 0 | 1;
  down?: number;
  hat?: Hat;
  head?: (pen: Pen) => void;
  /** A helper who only comes when the bakery is busy */
  extra?: boolean;
}
interface Scene {
  bakers: readonly Baker[];
  draw: (kitchen: Kitchen) => void;
  wall?: (kitchen: Kitchen) => void;
  free: readonly Dot[];
}
/** More strands when plaiting gets out of hand, always an odd number */
const oddOf = (low: number, high: number, wild: number) => low + 2 * Math.round(((high - low) / 2) * wild);

const flour = (pen: Pen, x: number, y: number, r: number, tone: string) => {
  pen.disc(tone, x, y, r, r * 0.52, 0.1);
  for (const [dx, dy, k] of [[-1.1, 0.3, 0.14], [1.15, -0.2, 0.1], [0.7, 0.62, 0.12], [-0.6, -0.66, 0.08]]) pen.disc(tone, x + dx * r, y + dy * r, r * k);
};
function bird(pen: Pen, color: string, wing: string, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    p.poly(wing, [[-0.75, -0.1], [-1.5, -0.42], [-1.36, 0.06]]);
    p.form(color, (c) => traceSmooth(c, [[-0.95, -0.05], [-0.4, -0.5], [0.2, -0.95], [0.72, -0.95], [0.92, -0.5], [0.7, 0.2], [0, 0.55], [-0.7, 0.35]]));
    p.blob(wing, [[-0.7, -0.05], [-0.1, -0.32], [0.3, -0.05], [-0.1, 0.25], [-0.6, 0.2]]);
    p.poly(near(p.look, 30, 0.6), [[0.9, -0.68], [1.32, -0.5], [0.88, -0.38]]);
    p.disc(p.look.ink, 0.56, -0.62, 0.09);
  }, 0, false, 0.09);
}
function mouse(pen: Pen, fur: string, x: number, y: number, size: number, hat: string) {
  pen.at(x, y, size, (p) => {
    const inner = lerpColor(fur, near(p.look, 355, 0.7), 0.5);
    p.curve(deep(p.look, fur, 0.35), 0.09, [[-0.4, 0.3], [-1.0, 0.34], [-1.2, -0.1], [-0.9, -0.3]]);
    p.blob(fur, [[0, -0.55], [0.42, -0.1], [0.44, 0.42], [0, 0.55], [-0.52, 0.42], [-0.44, -0.1]]);
    p.disc(light(p.look, fur, 0.5), 0.06, 0.18, 0.24, 0.3);
    for (const s of [-1, 1]) {
      p.ball(fur, s * 0.36, -1.14, 0.3);
      p.disc(inner, s * 0.36, -1.12, 0.18);
    }
    p.blob(fur, [[0, -1.24], [0.44, -0.94], [0.36, -0.54], [0, -0.38], [-0.36, -0.54], [-0.44, -0.94]]);
    for (const s of [-1, 1]) p.disc(p.look.ink, s * 0.16, -0.82, 0.055, 0.075);
    p.disc(inner, 0, -0.62, 0.085, 0.065);
    p.arc(p.look.ink, 0.045, 0, -0.6, 0.12, 0.3, Math.PI - 0.3);
    p.box(hat, -0.2, -1.42, 0.4, 0.24, 0.05);
    for (const s of [-0.16, 0, 0.16]) p.ball(hat, s, -1.46, 0.14);
    for (const s of [-1, 1]) p.limb(fur, [[s * 0.36, -0.1], [s * 0.5, 0.16], [s * 0.26, 0.3]], [0.1, 0.09, 0.08]);
  }, 0, false, 0.08);
}
const bow = (pen: Pen, color: string, x: number, y: number, size: number, turn = 0) => pen.at(x, y, size, (p) => {
  for (const s of [-1, 1]) {
    p.blob(color, [[s * 0.1, 0.1], [s * 0.5, 0.75], [s * 0.42, 1.2], [s * 0.2, 0.9]]);
    p.blob(color, [[0, 0], [s * 0.6, -0.62], [s * 1.15, -0.45], [s * 1.12, 0.3], [s * 0.5, 0.36]]);
    p.curve(deep(p.look, color, 0.4), 0.07, [[s * 0.2, -0.02], [s * 0.5, -0.14], [s * 0.8, -0.1]]);
  }
  p.ball(light(p.look, color, 0.2), 0, 0, 0.25, 0.28);
}, turn, false, 0.1);

const SCENES: readonly Scene[] = [
  { // Three strands, as it should be
    bakers: [{ x: 0.3, hands: [[0.14, 0.13], [0.45, 0.13]], mood: 'smile', nod: -0.08 }],
    free: [[-0.6, 0.18], [0.62, 0.62], [-0.32, 0.17]],
    draw: ({ pen, tones, size, tight }) => drawPlait(pen, {
      way: wayOf([[-0.7, 0.64], [-0.44, 0.52], [-0.18, 0.62], [0.08, 0.52], [0.26, 0.36]]),
      strands: 3,
      width: 0.25 * size,
      ends: [0.45, 1],
      colors: [tones.raw],
      open: [[[0.17, 0.24], [0.13, 0.1]], [[0.36, 0.24], [0.46, 0.1]], [[0.46, 0.36], [0.66, 0.4], [0.72, 0.3]]],
    }, tight),
  },
  { // Many hands around a maypole of dough
    bakers: [{ x: -0.44, hands: [[-0.62, 0.12], [-0.22, 0.1]], mood: 'laugh', nod: 0.1 }, { x: 0.44, hands: [[0.22, 0.1], [0.62, 0.12]], mood: 'smile', nod: -0.1 }],
    free: [[-0.64, 0.6], [0.66, 0.34]],
    draw: ({ pen, tones, size, tight }) => drawPlait(pen, {
      way: wayOf([[0.66, 0.6], [0.36, 0.64], [0.08, 0.6], [-0.08, 0.46], [-0.02, 0.32]]),
      strands: 5,
      width: 0.32 * size,
      ends: [0.4, 1],
      weave: 'chevron',
      colors: [tones.raw, tones.doughs[0], tones.raw, tones.doughs[1], tones.raw],
      open: [[[0.12, 0.2], [0.64, 0.12]].map(([x, y]): Dot => [x, y]), [[0.1, 0.18], [0.2, 0.07]], [[0, 0.18], [0.02, 0.06], [-0.05, -0.02]], [[-0.12, 0.18], [-0.22, 0.07]], [[-0.2, 0.24], [-0.63, 0.1]]],
    }, tight),
  },
  { // Nine strands: nobody knows any more which one is next
    bakers: [{ x: 0.42, hands: [[0.24, 0.2], [0.62, 0.16]], mood: 'open', nod: 0.16 }, { x: -0.42, hands: [[-0.58, 0.05], [-0.26, 0.05]], mood: 'laugh', extra: true }],
    free: [],
    draw: ({ pen, tones, size, tight, wild }) => {
      const n = oddOf(5, 9, wild);
      const ends: Dot[][] = [
        [[0.5, 0.68], [0.7, 0.72], [0.76, 0.6]], [[0.48, 0.62], [0.74, 0.5], [0.66, 0.4]], [[0.46, 0.55], [0.6, 0.44], [0.74, 0.3]], [[0.42, 0.46], [0.56, 0.32], [0.63, 0.14]], [[0.38, 0.4], [0.46, 0.24], [0.5, -0.02], [0.44, -0.17]],
        [[0.34, 0.34], [0.38, 0.18], [0.34, -0.1], [0.28, -0.16]], [[0.28, 0.32], [0.26, 0.18]], [[0.22, 0.26], [0.1, 0.12], [0.16, 0.0]], [[0.14, 0.22], [-0.02, 0.1], [-0.1, 0.16]],
      ];
      drawPlait(pen, {
        way: wayOf([[-0.76, 0.42], [-0.4, 0.46], [-0.06, 0.42], [0.22, 0.46]]),
        strands: n,
        width: 0.52 * Math.min(1.1, size),
        ends: [0.5, 1],
        colors: [tones.raw, tones.doughs[0], tones.raw, tones.doughs[1], tones.doughs[2]],
        open: Array.from({ length: n }, (_, i) => ends[8 - Math.round((i / (n - 1)) * 8)]),
      }, tight);
    },
  },
  { // A wreath with tenants
    bakers: [{ x: 0.36, hands: [[0.18, -0.28], [0.56, -0.28]], mood: 'open' }],
    free: [[0.52, 0.58], [0.4, 0.26], [-0.7, 0.18]],
    draw: ({ pen, look, tones, size, tight, paints }) => {
      const [x, y] = [-0.18, 0.43];
      pen.disc(tones.shade, x + 0.02, y + 0.04, 0.34, 0.33);
      drawPlait(pen, { way: ringWay(x, y, 0.235), strands: 3, width: 0.19 * size, closed: true, colors: [tones.gold], baked: true, seeds: tones.seed }, tight);
      const straw = lerpColor(tones.gold, look.pale, 0.35);
      pen.disc(deep(look, tones.brown, 0.25), x, y, 0.135);
      for (let i = 0; i < 34; i++) {
        const a = i * 2.4;
        pen.line(i % 3 ? straw : tones.brown, 0.011, polar(0.06 + (i % 5) * 0.018, a, x, y), polar(0.07 + (i % 4) * 0.021, a + 0.9, x, y));
      }
      for (const [dx, dy] of [[-0.06, 0.055], [0.005, 0.075], [0.065, 0.05]]) pen.ball(light(look, paints[1 % paints.length], 0.65), x + dx, y + dy, 0.03, 0.038, dx * 4, 0.012);
      bird(pen, paints[0], deep(look, paints[0], 0.3), x, y - 0.03, 0.098);
    },
  },
  { // One of them is plaited in
    bakers: [{ x: 0.12, hands: [[-0.02, -0.22], [0.27, -0.22]], mood: 'open', hat: 'baker' }],
    free: [[-0.66, 0.14], [0.6, 0.18]],
    draw: ({ pen, look, tones, size, tight, wild, paints, roll }) => {
      const n = oddOf(3, 7, wild);
      const skin = pick(look.skins, roll);
      const hair = distinct(skin, look.hairs, 60);
      pen.disc(tones.shade, 0.04, 0.6, 0.66, 0.13);
      for (const dy of [-0.055, 0.065]) {
        pen.limb(deep(look, paints[0], 0.2), [[0.36, 0.5 + dy], [0.56, 0.5 + dy]], [0.055, 0.045]);
        pen.at(0.58, 0.5 + dy, 1, (shoe) => shoe.blob(look.single ? look.ink : deep(look, paints[1 % paints.length], 0.3), [[0, -0.05], [0.05, -0.1], [0.1, -0.09], [0.09, 0.03], [0.02, 0.05]]));
      }
      pen.box(tones.linen, -0.72, 0.36, 0.26, 0.3, 0.07);
      pen.at(-0.545, 0.5, 0.118, (head) => drawHead(head, { skin, hair, style: 0, hat: 'baker', hatColor: tones.linen }, 0, 'smile'), -1.35, false, 0.12);
      drawPlait(pen, { way: wayOf([[-0.4, 0.5], [-0.1, 0.49], [0.2, 0.52], [0.44, 0.5]]), strands: n, width: 0.36 * Math.min(1.12, size), ends: [0.72, 0.6], weave: 'chevron', colors: [tones.raw] }, tight);
      for (const [x, y, turn] of [[-0.24, 0.32, -1.9], [0.02, 0.3, -1.1]]) {
        pen.limb(paints[0], [[x, y + 0.06], polar(0.07, turn, x, y)], [0.036, 0.03]);
        drawHand(pen, skin, ...polar(0.085, turn, x, y), 0.03, turn, turn > -1.5);
      }
    },
  },
  { // The big loaf comes out of the oven, with a bow
    bakers: [{ x: 0.5, hands: [[0.38, 0.2], [0.6, 0.24]], mood: 'laugh', nod: -0.12 }],
    free: [[0.62, 0.62]],
    wall: ({ pen, look, tones, paints }) => {
      const brick = lerpColor(paints[0], tones.brown, 0.4);
      pen.form(brick, (c) => {
        c.moveTo(-0.72, 0.02);
        c.lineTo(-0.72, -0.2);
        c.bezierCurveTo(-0.7, -0.62, 0.16, -0.62, 0.18, -0.2);
        c.lineTo(0.18, 0.02);
        c.closePath();
      });
      for (let i = 0; i < 9; i++) {
        const a = Math.PI + (i + 0.5) * (Math.PI / 9);
        pen.line(deep(look, brick, 0.5), 0.012, [-0.27 + Math.cos(a) * 0.31, -0.14 + Math.sin(a) * 0.24], [-0.27 + Math.cos(a) * 0.45, -0.14 + Math.sin(a) * 0.35]);
      }
      const glow = near(look, 18, 0.5);
      const mouth = (inset: number) => (c: Ctx) => {
        c.moveTo(-0.57 + inset, 0.02);
        c.lineTo(-0.57 + inset, -0.12);
        c.bezierCurveTo(-0.55 + inset, -0.44 + inset * 1.2, 0.01 - inset, -0.44 + inset * 1.2, 0.03 - inset, -0.12);
        c.lineTo(0.03 - inset, 0.02);
        c.closePath();
      };
      pen.form(deep(look, glow, 0.75), mouth(0));
      pen.form(glow, mouth(0.06), 0);
      pen.form(lerpColor(near(look, 46, 0.8), glow, 0.2), mouth(0.13), 0);
    },
    draw: ({ pen, look, tones, size, tight, paints }) => {
      pen.at(-0.2, 0.42, 1, (p) => {
        p.disc(tones.shade, 0.02, 0.05, 0.52, 0.27);
        p.limb(tones.wood, [[0.4, -0.06], [0.82, -0.16]], [0.032, 0.026]);
        p.form(tones.wood, (c) => c.roundRect(-0.52, -0.23, 0.98, 0.46, 0.14));
        for (const dy of [-0.12, 0.02, 0.14]) p.line(deep(look, tones.wood, 0.22), 0.009, [-0.44, dy], [0.38, dy + 0.01]);
        drawPlait(p, { way: wayOf([[-0.46, 0.02], [-0.18, -0.02], [0.14, -0.02], [0.42, 0.02]]), strands: 5, width: 0.38 * Math.min(1.15, size), ends: [0.35, 0.35], weave: 'chevron', colors: [tones.gold], baked: true, seeds: tones.seed }, tight);
        const ribbon = distinct(tones.gold, [...paints, look.pale], 120);
        p.limb(ribbon, [[-0.03, -0.215 * size], [0.02, 0], [-0.02, 0.21 * size]], [0.034, 0.036, 0.034]);
        bow(p, ribbon, 0.01, -0.03, 0.125);
      });
    },
  },
  { // A plait around a table
    bakers: [{ x: -0.5, hands: [[-0.56, 0.2], [-0.34, 0.14]], mood: 'puff', nod: 0.1 }, { x: 0.46, hands: [[0.32, 0.12], [0.6, 0.06]], mood: 'laugh', extra: true }],
    free: [[-0.66, 0.66], [0.66, 0.6]],
    draw: ({ pen, look, tones, size, tight, paints }) => {
      const [x, y, r] = [0.02, 0.43, 0.2];
      pen.disc(tones.shade, x + 0.02, y + 0.04, 0.37, 0.36);
      pen.ball(tones.linen, x, y, r + 0.03);
      pen.clip((c) => c.arc(x, y, r + 0.02, 0, TAU), () => {
        for (let i = -4; i <= 4; i++) {
          pen.flat(withAlpha(paints[0], 0.55), x + i * 0.076 - 0.019, y - 0.3, 0.038, 0.6);
          pen.flat(withAlpha(paints[0], 0.55), x - 0.3, y + i * 0.076 - 0.019, 0.6, 0.038);
        }
      });
      for (const [dx, dy] of [[-0.08, 0.05], [0.075, -0.05]]) {
        pen.ball(look.pale, x + dx, y + dy, 0.052, undefined, 0, 0.012);
        pen.ball(paints[1 % paints.length], x + dx, y + dy, 0.03, undefined, 0, 0.012);
        pen.disc(deep(look, tones.brown, 0.3), x + dx, y + dy, 0.02);
      }
      pen.ball(tones.gold, x + 0.07, y + 0.08, 0.026, 0.018, 0.4, 0.01);
      drawPlait(pen, { way: ringWay(x, y, 0.275, 0.268), strands: 4, width: 0.17 * size, closed: true, colors: [tones.raw] }, tight);
      pen.limb(tones.raw, [[x - 0.26, y - 0.14], [x - 0.4, y - 0.19], [-0.46, 0.17]], [0.026, 0.024, 0.02]);
    },
  },
  { // A tray for the oven, and one loaf on the head
    bakers: [{
      x: 0.34,
      hands: [[0.16, 0.14], [0.56, 0.1]],
      mood: 'shut',
      hat: 'none',
      head: (head) => {
        const { look } = head;
        const crust = lerpColor(near(look, 38, 0.6), near(look, 18, 0.4), 0.25);
        drawPlait(head, { way: wayOf([[-1.5, -1.3], [-0.5, -1.46], [0.5, -1.46], [1.5, -1.3]]), strands: 3, width: 0.82, ends: [0.4, 0.4], colors: [crust], baked: true });
      },
    }],
    free: [[0.6, 0.6], [0.56, 0.3]],
    draw: ({ pen, look, tones, size, tight }) => {
      pen.disc(tones.shade, -0.18, 0.5, 0.56, 0.3);
      pen.box(tones.metal, -0.72, 0.18, 1.06, 0.54, 0.06);
      pen.box(deep(look, tones.metal, 0.3), -0.68, 0.215, 0.98, 0.47, 0.04, 0.01);
      drawPlait(pen, { way: wayOf([[-0.56, 0.3], [-0.56, 0.44], [-0.55, 0.62]]), strands: 2, width: 0.17 * size, weave: 'rope', ends: [0.5, 0.5], colors: [tones.gold], baked: true }, tight * 1.25);
      drawPlait(pen, { way: wayOf([[-0.29, 0.26], [-0.28, 0.44], [-0.29, 0.64]]), strands: 6, width: 0.27 * size, weave: 'chevron', ends: [0.4, 0.4], colors: [tones.gold], baked: true, seeds: tones.seed }, tight);
      drawPlait(pen, { way: wayOf([[0.03, 0.27], [-0.02, 0.38], [0.06, 0.5], [0.03, 0.63]]), strands: 3, width: 0.19 * size, ends: [0.4, 0.4], colors: [tones.gold, lerpColor(tones.gold, tones.brown, 0.75), tones.gold], baked: true }, tight);
    },
  },
  { // The smallest baker works on a crumb
    bakers: [{ x: -0.34, hands: [[-0.54, 0.02], [-0.16, 0.02]], mood: 'smile', nod: 0.3, down: 0.07 }],
    free: [[-0.62, 0.62], [0.62, 0.2]],
    draw: ({ pen, look, tones, size, tight, paints }) => {
      pen.disc(tones.shade, 0.1, 0.52, 0.44, 0.23);
      pen.form(tones.wood, (c) => c.roundRect(-0.28, 0.28, 0.74, 0.42, 0.06));
      pen.ball(deep(look, tones.wood, 0.6), 0.4, 0.34, 0.022);
      for (const dy of [0.37, 0.48, 0.6]) pen.line(deep(look, tones.wood, 0.2), 0.008, [-0.22, dy], [0.36, dy + 0.012]);
      mouse(pen, lerpColor(look.ink, look.pale, look.night ? 0.6 : 0.5), 0.05, 0.5, 0.16, look.pale);
      drawPlait(pen, { way: wayOf([[0.36, 0.62], [0.24, 0.63], [0.12, 0.6]]), strands: 3, width: 0.075 * size, ends: [0.5, 1], colors: [tones.gold], baked: true, open: [[[0.075, 0.545]], [[0.05, 0.57]], [[0.02, 0.55]]] }, tight);
      for (const [x, y, r] of [[-0.18, 0.62, 0.034], [-0.13, 0.4, 0.02], [0.28, 0.4, 0.026], [-0.08, 0.65, 0.016]]) pen.ball(tones.gold, x, y, r, r * 0.8, x * 9, 0.011);
      // Half of a loaf waits beside it
      drawPlait(pen, { way: wayOf([[-0.78, 0.36], [-0.6, 0.34], [-0.42, 0.36]]), strands: 3, width: 0.22 * size, ends: [0.4, 0.4], colors: [tones.gold], baked: true, seeds: tones.seed }, tight);
      pen.box(paints[0], 0.55, 0.42, 0.14, 0.2, 0.02);
      pen.flat(tones.linen, 0.565, 0.47, 0.11, 0.07, 0.01);
    },
  },
  { // A heart for two
    bakers: [{ x: -0.4, hands: [[-0.56, 0.14], [-0.2, 0.14]], mood: 'shut', nod: 0.12, face: 1 }, { x: 0.4, hands: [[0.2, 0.14], [0.56, 0.14]], mood: 'smile', nod: -0.12, face: -1 }],
    free: [[-0.62, 0.56], [0.62, 0.56]],
    draw: ({ pen, look, tones, size, tight, paints }) => {
      const heart: Dot[] = [[0, 0.24], [0.1, 0.165], [0.22, 0.17], [0.31, 0.27], [0.28, 0.42], [0.16, 0.56], [0, 0.69], [-0.16, 0.56], [-0.28, 0.42], [-0.31, 0.27], [-0.22, 0.17], [-0.1, 0.165]];
      pen.form(tones.shade, (c) => traceSmooth(c, heart.map(([x, y]): Dot => [x * 1.3 + 0.02, y * 1.14 - 0.01])), 0);
      pen.blob(tones.linen, heart.map(([x, y]): Dot => [x * 1.02, y]), 0.02);
      for (const [x, y] of [[-0.14, 0.32], [0.13, 0.3], [0.02, 0.42], [-0.09, 0.47], [0.12, 0.44], [0.01, 0.55]]) pen.disc(paints[0], x, y, 0.026);
      drawPlait(pen, { way: wayOf(heart, true), strands: 3, width: 0.16 * size, closed: true, colors: [tones.gold], baked: true, seeds: tones.seed }, tight);
    },
  },
];

/** Bowls, eggs and tools for the free places of a table */
function utensil({ pen, look, tones, paints }: Kitchen, kind: number, x: number, y: number, turn: number) {
  pen.at(x, y, 1, (p) => {
    p.disc(tones.shade, 0.015, 0.03, 0.115, 0.1);
    if (kind === 0) {
      p.ball(paints[0], 0, 0, 0.11);
      p.ball(light(look, paints[0], 0.4), 0, 0, 0.088, undefined, 0, 0.01);
      p.blob(look.pale, Array.from({ length: 9 }, (_, i): Dot => polar(i % 2 ? 0.064 : 0.076, (i / 9) * TAU)), 0);
      p.limb(tones.wood, [[0.02, 0.01], [0.15, -0.1]], [0.026, 0.013]);
    } else if (kind === 1) {
      p.box(paints[1 % paints.length], -0.11, -0.075, 0.22, 0.15, 0.03);
      for (let i = 0; i < 6; i++) p.ball(i % 4 ? lerpColor(look.pale, tones.gold, 0.35) : look.pale, -0.07 + (i % 3) * 0.07, i < 3 ? -0.034 : 0.034, 0.029, 0.034, 0, 0.01);
    } else if (kind === 2) {
      p.at(0, 0, 1, (pin) => {
        pin.limb(tones.wood, [[-0.17, 0], [0.17, 0]], [0.017, 0.017]);
        pin.box(light(look, tones.wood, 0.25), -0.115, -0.036, 0.23, 0.072, 0.025);
        pin.line(light(look, tones.wood, 0.65), 0.013, [-0.08, -0.015], [0.07, -0.015]);
      }, turn);
    } else if (kind === 3) {
      p.ball(look.pale, 0, 0, 0.1);
      p.ball(near(look, 46, 0.7), 0, 0, 0.07, undefined, 0, 0.012);
      p.disc(look.pale, -0.025, -0.025, 0.018);
      p.limb(tones.wood, [[-0.01, 0.01], [0.13, 0.09]], [0.014, 0.012]);
      p.box(paints[0], -0.045, -0.022, 0.05, 0.05, 0.012, 0.01);
    } else {
      p.ball(tones.wood, 0, 0, 0.092);
      p.disc(light(look, tones.wood, 0.3), 0, 0, 0.072);
      for (let i = 0; i < 16; i++) p.disc(i % 3 ? tones.seed : look.pale, ...polar(0.012 + (i % 4) * 0.015, i * 2.4), 0.011, 0.007, i);
    }
  });
}

/** What hangs and stands on the wall behind the bakers */
function wallThing({ pen, look, tones, paints }: Kitchen, kind: number, x: number, top: number) {
  const { ctx } = pen;
  ctx.save();
  ctx.translate(0, top);
  if (kind === 0) {
    // A shelf with a basket of long loaves
    pen.box(tones.wood, x - 0.27, -0.2, 0.54, 0.03, 0.008);
    for (const [dx, tall, turn] of [[-0.17, 0.2, -0.16], [-0.1, 0.24, 0.02], [-0.03, 0.2, 0.18]]) pen.at(x + dx, -0.24, 1, (p) => {
      p.limb(tones.gold, [[0, 0], [0, -tall]], [0.036, 0.03]);
      for (const k of [0.35, 0.6, 0.85]) p.line(light(look, tones.gold, 0.55), 0.012, [-0.018, -tall * k], [0.018, -tall * k - 0.022]);
    }, turn);
    pen.poly(tones.brown, [[x - 0.23, -0.32], [x + 0.03, -0.32], [x, -0.2], [x - 0.2, -0.2]]);
    for (const k of [0.03, 0.07]) pen.line(light(look, tones.brown, 0.4), 0.01, [x - 0.215 + k * 0.2, -0.32 + k], [x + 0.015 - k * 0.2, -0.32 + k]);
    pen.ball(paints[1 % paints.length], x + 0.15, -0.262, 0.064, 0.062);
    pen.box(tones.linen, x + 0.11, -0.345, 0.08, 0.028, 0.01);
  } else if (kind === 1) {
    // Pans on a rail
    pen.line(tones.metal, 0.018, [x - 0.26, -0.44], [x + 0.26, -0.44]);
    [[-0.17, 0.085], [0.03, 0.07], [0.19, 0.055]].forEach(([dx, r], i) => {
      pen.limb(tones.metal, [[x + dx, -0.43], [x + dx, -0.3]], [0.012, 0.012]);
      pen.ball(i === 1 ? near(look, 20, 0.45) : tones.metal, x + dx, -0.3 + r * 0.8, r);
      pen.disc(light(look, i === 1 ? near(look, 20, 0.45) : tones.metal, 0.35), x + dx - r * 0.2, -0.3 + r * 0.55, r * 0.55);
    });
  } else {
    // A window with a cloth
    pen.box(tones.linen, x - 0.2, -0.52, 0.4, 0.36, [0.18, 0.18, 0.01, 0.01]);
    pen.box(look.night ? deep(look, near(look, 215, 0.4), 0.35) : lerpColor(near(look, 205, 0.7), look.pale, 0.4), x - 0.165, -0.485, 0.33, 0.3, [0.15, 0.15, 0, 0], 0.012);
    if (look.night) pen.disc(near(look, 48, 0.85), x + 0.07, -0.39, 0.035);
    pen.line(tones.linen, 0.022, [x, -0.48], [x, -0.18]);
    for (const s of [-1, 1]) pen.form(paints[0], (c) => {
      c.moveTo(x + s * 0.18, -0.5);
      c.quadraticCurveTo(x + s * 0.05, -0.42, x + s * 0.03, -0.45);
      c.quadraticCurveTo(x + s * 0.08, -0.28, x + s * 0.19, -0.25);
      c.closePath();
    });
  }
  ctx.restore();
}

// scheme-mode: semantic — bg for the walls, foregrounds for tables, cloths and clothes, warm tones for the bread
export const plaitedBreadBakers: PatternGenerator = {
  name: 'plaited-bread-bakers',
  displayName: 'Plaited Bread Bakers',
  description:
    'Bakers plait soft dough and it gets out of hand: three strands, five, nine, a plait around a table, a wreath with a bird nest, a baker who is plaited in, a mouse with a crumb and a golden loaf with a bow.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'strandSize');
    const wild = getParam(options, paramDefs, 'plaiting');
    const busy = getParam(options, paramDefs, 'bakery');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.375, 72);
    const [slideX, slideY, firstScene, sceneStep, firstHue] = rolls(forkRand(rand), 5);
    const stride = pick([1, 3, 7, 9], sceneStep);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down, deepTable] = [1.62, 1.5, 0.8];
    const [offX, offY] = [(slideX - 0.5) * across, -0.42 + (slideY - 0.5) * 0.3];
    const gold = single ? lerpColor(ink, pale, night ? 0.72 : 0.66) : lerpColor(near(look, 40, 0.68), near(look, 18, 0.42), 0.24);
    const tones: Tones = {
      gold,
      raw: single ? lerpColor(ink, pale, 0.96) : lerpColor(pale, near(look, 42, 0.8), 0.16),
      brown: single ? lerpColor(ink, pale, 0.42) : lerpColor(near(look, 22, 0.36), ink, 0.18),
      doughs: single ? [0.72, 0.56, 0.82].map((by) => lerpColor(ink, pale, by)) : [near(look, 350, 0.66), near(look, 130, 0.62), near(look, 280, 0.62)].map((color) => lerpColor(color, pale, 0.28)),
      wood: single ? lerpColor(ink, pale, 0.52) : lerpColor(near(look, 30, 0.6), pale, 0.22),
      metal: lerpColor(ink, pale, night ? 0.62 : 0.68),
      linen: lerpColor(pale, brights[0], 0.06),
      seed: lerpColor(pale, gold, 0.18),
      shade: withAlpha(ink, night ? 0.36 : 0.24),
    };
    const reach = halfX + 0.1;
    // Bread is warm, so the tables take the cool colours first
    const cooler = withoutColor(brights, nearestHue(brights, 42));
    const cool = withoutColor(cooler, nearestHue(cooler, 25));

    for (let row = Math.floor((-halfY - offY - deepTable) / down); row <= Math.ceil((halfY - offY + 0.7) / down); row++) {
      const top = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const hue = cool[wrap(row + Math.floor(firstHue * 7), cool.length)];
      const other = brights[wrap(row + 1 + Math.floor(firstHue * 7), brights.length)];
      const table = single ? lerpColor(ink, pale, night ? 0.24 : 0.2) : toned(look, hue, night ? 0.36 : 0.42);
      const wall = night ? toned(look, lerpColor(bg, other, 0.4), 0.17) : lerpColor(bg, other, single ? 0.14 : 0.3);
      const tile = night ? lerpColor(wall, pale, 0.08) : lerpColor(wall, pale, 0.42);
      const paints = [...brights.filter((color) => contrastRatio(toned(look, color, 0.55), table) > 1.25), ...brights].map((color) => within(look, color, night ? 0.5 : 0.42, 0.7));

      // Tiles
      const wallTop = top - (down - deepTable - 0.09);
      pen.flat(wall, -reach, wallTop - 0.02, reach * 2, top - wallTop + 0.05);
      const step = 0.135;
      for (let j = 0; j < 5; j++) for (let i = Math.floor((-halfX - shift) / step) - 1; i * step + shift < halfX; i++) pen.flat(tile, shift + i * step + (j % 2) * step * 0.5 + 0.008, wallTop + 0.012 + j * step, step - 0.016, step - 0.016, 0.014);

      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const cells = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const own = rolls(cellAt(row, col), 9);
        const scene = SCENES[wrap((col + row * 4) * stride + Math.floor(firstScene * SCENES.length), SCENES.length)];
        const mine = [...paints.slice(Math.floor(own[0] * paints.length)), ...paints];
        const kitchen = (p: Pen): Kitchen => ({ pen: p, look, tones, paints: mine, size, tight: mix(1.18, 0.86, wild), wild, roll: own[1] });
        const bakers = scene.bakers.map((baker, k) => {
          const stream = crowdAt(row, col, k);
          const wear = wearOf(look, stream, wall, brights.map((color) => toned(look, color, night ? 0.62 : 0.5)));
          const [hatRoll] = rolls(stream, 1);
          wear.hat = baker.hat ?? (hatRoll < 0.6 ? 'baker' : hatRoll < 0.8 ? 'scarf' : 'cap');
          wear.hatColor = wear.hat === 'baker' ? tones.linen : wear.hatColor;
          wear.legs = 'trousers';
          return { baker, wear };
        }).filter(({ baker }) => !baker.extra || own[2] < busy);
        return { x: shift + col * across, scene, kitchen, bakers, own };
      });
      const stand = 0.6;
      const tall = 0.98;
      type Cell = (typeof cells)[number];
      const people = ({ x, bakers }: Cell, armsOnly: boolean) => {
        for (const { baker, wear } of bakers) {
          const floor = stand + (baker.down ?? 0);
          const local = ([hx, hy]: Dot): Dot => [(hx - baker.x) / tall, (hy - floor) / tall];
          const apron = (chest: Pen) => {
            chest.form(tones.linen, (c) => {
              c.moveTo(-0.055, 0.09);
              c.lineTo(0.055, 0.09);
              c.lineTo(0.09, 0.2);
              c.lineTo(0.1, 0.44);
              c.lineTo(-0.1, 0.44);
              c.lineTo(-0.09, 0.2);
              c.closePath();
            });
            for (const s of [-1, 1]) chest.line(tones.linen, 0.018, [s * 0.05, 0.1], [s * 0.04, 0.02]);
            chest.curve(wear.trim, 0.014, [[-0.09, 0.22], [0, 0.235], [0.09, 0.22]]);
          };
          pen.at(x + baker.x, top + floor, tall, (p) => drawPerson(p, wear, {
            hip: [0, -0.46],
            neck: [0, -0.78],
            hands: [local(baker.hands[0]), local(baker.hands[1])],
            feet: [[-0.07, 0], [0.07, 0]],
            face: baker.face ?? 0,
            nod: baker.nod,
            mood: baker.mood,
          }, { armsOnly, chest: apron, head: baker.head }), 0, false, 0.018);
        }
      };

      for (const cell of cells) {
        const { x, scene, kitchen, own } = cell;
        const taken = scene.bakers.map((baker) => baker.x);
        if (own[3] < busy) wallThing(kitchen(pen), Math.floor(own[4] * 3), x + across / 2, top);
        pen.at(x, top, 1, (p) => scene.wall?.(kitchen(p)));
        if (!scene.wall && own[5] < busy && taken.every((place) => Math.abs(place) > 0.24)) wallThing(kitchen(pen), 1 + Math.floor(own[6] * 2), x, top);
        else if (!scene.wall && own[5] < busy * 0.6 && taken.length === 1) wallThing(kitchen(pen), 2, x - Math.sign(taken[0]) * 0.28, top);
      }
      for (const cell of cells) people(cell, false);

      // The table from above, with its edge
      pen.flat(tones.shade, -reach, top + deepTable + 0.09, reach * 2, 0.07);
      pen.box(deep(look, table, 0.35), -reach, top + deepTable - 0.02, reach * 2, 0.11);
      pen.form(table, (c) => c.rect(-reach, top, reach * 2, deepTable));
      pen.flat(light(look, table, 0.24), -reach, top + deepTable - 0.028, reach * 2, 0.014);
      for (const cell of cells) {
        const { x, scene, kitchen, own } = cell;
        // A cloth lies under every second scene
        if (own[7] < 0.55) pen.at(x, top + 0.42, 1, (p) => {
          const cloth = lerpColor(table, single ? pale : cell.kitchen(p).paints[0], 0.4);
          const outline = (c: Ctx) => c.roundRect(-0.76, -0.36, 1.52, 0.72, 0.03);
          p.form(cloth, outline, 0.014);
          p.clip(outline, () => {
            const line = lerpColor(cloth, pale, 0.4);
            for (const s of [-1, 1]) for (const [at, w] of [[0.3, 0.018], [0.27, 0.007]]) {
              p.flat(line, -0.8, s * at - w / 2, 1.6, w);
              p.flat(line, s * (at + 0.4) - w / 2, -0.4, w, 0.8);
            }
          });
        }, (own[8] - 0.5) * 0.12);
        flour(pen, x + (own[1] - 0.5) * 0.7, top + 0.3 + own[4] * 0.3, 0.2 + own[6] * 0.1, withAlpha(pale, night ? 0.2 : 0.3));
        scene.free.forEach(([fx, fy], i) => {
          if (own[(i + 2) % 9] < busy) utensil(kitchen(pen), Math.floor(own[(i + 5) % 9] * 5), x + fx, top + fy, own[i] * 3);
        });
      }
      for (const cell of cells) pen.at(cell.x, top, 1, (p) => cell.scene.draw(cell.kitchen(p)));
      for (const cell of cells) people(cell, true);
    }
    ctx.restore();
  },
};
