import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'threadWidth', label: 'Thread Width', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tangle', label: 'Tangle', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'rooms', label: 'Rooms (bare to furnished)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── The house: three storeys that repeat. A unit is a little less than a room is high. ─────────

const WIDE = 7.2;
const STOREY = 1.12;
/** From the ceiling to the back of the floor, and from there to its front edge */
const WALL = 0.9;
const FLOOR = 0.14;
const floorOf = (row: number) => row * STOREY + WALL;

interface Room {
  row: number;
  x: number;
  w: number;
  paper: number;
  /** Whether the wall on the right has a doorway */
  door: boolean;
  draw: (place: Place) => void;
}
interface Place {
  /** Stands at the left end of the back of the floor */
  pen: Pen;
  look: Look;
  w: number;
  /** Colours of the furniture in this room */
  paint: (k: number) => string;
  wood: string;
  metal: string;
  cream: string;
  glow: string;
  /** Whether small things of this share have come */
  busy: (share: number) => boolean;
  person: (x: number, y: number, size: number, k: number, pose: Pose, dress?: Partial<Wear>, extra?: Extras) => void;
  yarn: (k: number) => string;
}

/** A pattern on a wall or a cloth; `size` is the length of its repeat */
function ornament(pen: Pen, kind: number, color: string, second: string, [x0, y0, x1, y1]: readonly [number, number, number, number], size: number) {
  const across = Math.ceil((x1 - x0) / size) + 1;
  const down = Math.ceil((y1 - y0) / size) + 1;
  const { ctx } = pen;
  const each = (draw: (x: number, y: number, i: number, j: number) => void) => {
    for (let j = 0; j < down; j++) for (let i = 0; i < across; i++) draw(x0 + i * size, y0 + j * size, i, j);
  };
  if (kind === 0) for (let i = 0; i < across; i++) {
    pen.flat(color, x0 + i * size, y0, size * 0.42, y1 - y0);
    pen.flat(second, x0 + (i + 0.66) * size, y0, size * 0.09, y1 - y0);
  } else if (kind === 1) each((x, y, i, j) => pen.disc(i % 3 ? color : second, x + (j % 2) * size * 0.5, y + size / 2, size * 0.2));
  else if (kind === 2) each((x, y, i, j) => {
    const s = size / 2;
    const [cx, cy] = [x + (j % 2) * s, y + s * 0.5];
    pen.facet((i + j) % 3 ? color : second, [cx, cy - s * 0.86], [cx + s * 0.5, cy], [cx, cy + s * 0.86], [cx - s * 0.5, cy]);
  });
  else if (kind === 3) each((x, y, i, j) => {
    const [cx, cy] = [x + (j % 2) * size * 0.5, y + size * 0.5];
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let k = 0; k < 5; k++) {
      const [px, py] = polar(size * 0.17, (k / 5) * TAU + i, cx, cy);
      ctx.moveTo(px + size * 0.12, py);
      ctx.arc(px, py, size * 0.12, 0, TAU);
    }
    ctx.fill();
    pen.disc(second, cx, cy, size * 0.09);
  });
  else if (kind === 4) for (let j = 0; j < down; j++) pen.line(j % 2 ? color : second, size * 0.2, ...Array.from({ length: across * 2 + 1 }, (_, i): Dot => [x0 + i * size * 0.5, y0 + (j + (i % 2 ? 0.2 : 0.6)) * size]));
  else if (kind === 5) each((x, y, i, j) => {
    if ((i + j) % 2) pen.flat(color, x, y, size * 1.01, size * 1.01);
  });
  else if (kind === 6) for (let j = down; j >= 0; j--) for (let i = 0; i <= across; i++) {
    const [cx, cy] = [x0 + (i + (j % 2) * 0.5) * size, y0 + j * size * 0.5];
    pen.disc((i + j) % 2 ? color : second, cx, cy, size * 0.5);
    pen.disc(color, cx, cy, size * 0.3);
  } else {
    for (let i = 0; i < across; i++) pen.flat(withAlpha(color, 0.7), x0 + i * size, y0, size * 0.45, y1 - y0);
    for (let j = 0; j < down; j++) pen.flat(withAlpha(color, 0.7), x0, y0 + j * size, x1 - x0, size * 0.45);
  }
}
/** A piece of cloth with a pattern */
function cloth(pen: Pen, base: string, kind: number, color: string, second: string, trace: (c: Ctx) => void, area: readonly [number, number, number, number], size = 0.09) {
  pen.form(base, trace);
  pen.clip(trace, () => ornament(pen, kind, color, second, area, size));
}

function woolBall(pen: Pen, x: number, y: number, r: number, color: string, turn = 0) {
  pen.at(x, y, r, (p) => {
    p.ball(color, 0, 0, 1);
    p.clip((c) => c.arc(0, 0, 0.97, 0, TAU), () => {
      const [dark, bright] = [lerpColor(color, p.look.ink, 0.4), lerpColor(color, p.look.pale, 0.45)];
      for (const [a, tone] of [[0.4, dark], [2.5, bright], [4.5, dark]] as const) for (const k of [0, 1, 2, 3]) p.arc(tone, 0.1, ...polar(1.3, a), 0.72 + k * 0.24, 0, TAU);
    });
  }, turn, false, 0.016 / r);
}

// ── Kittens. One unit is a little more than the height of one that sits. ─────────

interface Fur {
  base: string;
  mark: string;
  second: string;
  belly: string;
  tips: string;
  kind: 'plain' | 'tabby' | 'patches' | 'spots' | 'mask' | 'bib';
  eye: string;
  pink: string;
}
function fursOf(look: Look): Fur[] {
  const { ink, pale, single } = look;
  const white = lerpColor(pale, ink, 0.03);
  const coal = lerpColor(ink, pale, 0.14);
  const ginger = single ? lerpColor(ink, pale, 0.66) : within(look, nearestHue(look.brights, 30), 0.55, 0.72);
  const grey = lerpColor(ink, pale, 0.52);
  const brown = single ? lerpColor(ink, pale, 0.4) : lerpColor(near(look, 26, 0.4), ink, 0.12);
  const sand = lerpColor(near(look, 40, 0.8), pale, 0.55);
  const eye = near(look, 95, 0.8);
  const pink = near(look, 355, 0.62);
  const coat = (kind: Fur['kind'], base: string, mark: string, second = mark, belly = lerpColor(base, pale, 0.6), tips = base): Fur => ({ kind, base, mark, second, belly, tips, eye, pink });
  return [
    coat('tabby', ginger, lerpColor(ginger, ink, 0.38), ginger, lerpColor(ginger, pale, 0.65), white),
    coat('bib', coal, coal, coal, white, white),
    coat('patches', white, ginger, coal, white),
    coat('tabby', grey, lerpColor(grey, ink, 0.5)),
    coat('mask', sand, brown, brown, sand, lerpColor(brown, ink, 0.2)),
    coat('spots', lerpColor(ginger, pale, 0.45), brown),
    coat('plain', white, grey, grey, white),
    coat('plain', coal, coal, coal, lerpColor(coal, pale, 0.25)),
    coat('patches', white, grey, coal, white),
    coat('tabby', brown, lerpColor(brown, ink, 0.5), brown, sand, sand),
    coat('bib', lerpColor(grey, near(look, 215, 0.5), 0.35), grey, grey, white, white),
  ];
}
type CatMood = 'calm' | 'happy' | 'sleep' | 'keen';

function pelt(pen: Pen, fur: Fur, points: readonly Dot[], [x0, y0, x1, y1]: readonly [number, number, number, number], lying: boolean, more?: () => void) {
  const trace = (c: Ctx) => traceSmooth(c, points);
  const [w, h] = [x1 - x0, y1 - y0];
  pen.form(fur.base, trace);
  if (pen.pixel > 24) pen.clip(trace, () => {
    if (fur.kind === 'tabby') {
      const count = Math.round((lying ? w : h) / 0.13);
      for (let i = 0; i < count; i++) {
        const t = (i + 0.4) / count;
        if (lying) pen.limb(fur.mark, [[x0 + w * t, y0 - 0.02], [x0 + w * t + 0.025, y0 + h * 0.24], [x0 + w * t - 0.015, y0 + h * 0.5]], [0.032, 0.024, 0.003], 0);
        else for (const s of [0, 1]) pen.limb(fur.mark, [[s ? x1 : x0, y0 + h * t], [mix(s ? x1 : x0, x0 + w / 2, 0.62), y0 + h * t + 0.02]], [0.032, 0.004], 0);
      }
    }
    if (fur.kind === 'patches') for (const [x, y, rx, ry, which] of [[0.2, 0.2, 0.24, 0.36, 0], [0.72, 0.12, 0.2, 0.28, 1], [0.9, 0.62, 0.2, 0.34, 0]]) pen.disc(which ? fur.second : fur.mark, x0 + w * x, y0 + h * y, w * rx, h * ry, x * 3);
    if (fur.kind === 'spots') for (let j = 0; j * 0.12 < h; j++) for (let i = 0; i * 0.15 < w; i++) pen.disc(fur.mark, x0 + i * 0.15 + (j % 2) * 0.075, y0 + 0.03 + j * 0.12, 0.034, 0.026);
    more?.();
  });
}
function furLimb(pen: Pen, fur: Fur, points: readonly Dot[], widths: readonly number[], tail = false, far = false) {
  const dim = (color: string) => (far ? lerpColor(color, pen.look.ink, 0.18) : color);
  pen.limb(dim(tail && fur.kind === 'patches' ? fur.mark : fur.kind === 'mask' && tail ? fur.tips : fur.base), points, widths);
  if (fur.tips !== fur.base && !(tail && fur.kind === 'mask') && pen.pixel > 24) {
    const spots = sampleLimb(points, widths, 5);
    const end = spots.slice(Math.floor(spots.length * 0.68));
    pen.limb(dim(fur.tips), end.map(([x, y]): Dot => [x, y]), end.map(([, , r]) => r), 0);
  }
  if (fur.kind === 'tabby' && tail && pen.pixel > 40) {
    const spots = sampleLimb(points, widths, 5);
    for (let i = 2; i < spots.length - 1; i += 3) {
      const [[x, y, r], [nx, ny]] = [spots[i], spots[i + 1]];
      const a = Math.atan2(ny - y, nx - x) + Math.PI / 2;
      pen.line(fur.mark, 0.035, [x + Math.cos(a) * r * 0.9, y + Math.sin(a) * r * 0.9], [x - Math.cos(a) * r * 0.9, y - Math.sin(a) * r * 0.9]);
    }
  }
}
const paw = (pen: Pen, fur: Fur, x: number, y: number, r = 0.075, turn = 0) => pen.at(x, y, r, (p) => {
  p.ball(fur.tips, 0.1, 0, 1.2, 0.88);
  if (p.pixel > 5) for (const k of [0.45, 0.9]) p.line(distinct(fur.tips, [pen.look.ink, pen.look.pale], 90), 0.13, [k, 0.02], [k + 0.06, 0.5]);
}, turn, false, 0.2);

/** Head with a radius of one */
function catHead(pen: Pen, fur: Fur, mood: CatMood, gaze: Dot) {
  const { look } = pen;
  const { base, mark, second, belly, tips, kind, eye, pink } = fur;
  for (const s of [-1, 1]) {
    pen.poly(kind === 'mask' ? tips : kind === 'patches' ? (s < 0 ? mark : second) : base, [[s * 1.02, 0], [s * 1.02, -1.2], [s * 0.14, -0.72]]);
    pen.facet(pink, [s * 0.86, -0.5], [s * 0.88, -0.96], [s * 0.46, -0.76]);
  }
  const skull: Dot[] = [[0, -0.82], [0.56, -0.76], [1, -0.28], [1.14, 0.2], [0.78, 0.68], [0, 0.82], [-0.78, 0.68], [-1.14, 0.2], [-1, -0.28], [-0.56, -0.76]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  pen.form(base, trace);
  pen.clip(trace, () => {
    if (kind === 'tabby') {
      for (const x of [-0.28, 0, 0.28]) pen.limb(mark, [[x * 1.2, -0.95], [x * 0.8, -0.44]], [0.1, 0.03], 0);
      for (const s of [-1, 1]) pen.limb(mark, [[s * 1.2, 0.02], [s * 0.78, 0.1]], [0.08, 0.02], 0);
    }
    if (kind === 'patches') {
      pen.disc(mark, -0.62, -0.42, 0.56, 0.6, 0.4);
      pen.disc(second, 0.78, -0.56, 0.42, 0.44);
    }
    if (kind === 'spots') for (const [x, y] of [[-0.3, -0.62], [0, -0.68], [0.3, -0.62], [-0.88, 0.1], [0.88, 0.1]]) pen.disc(mark, x, y, 0.1, 0.08);
    if (kind === 'mask') pen.disc(tips, 0, 0.16, 0.66, 0.6);
    if (kind === 'bib') pen.facet(belly, [0, -0.6], [0.34, 0.2], [0.8, 1], [-0.8, 1], [-0.34, 0.2]);
  });
  const muzzle = kind === 'mask' ? lerpColor(tips, base, 0.3) : belly;
  for (const s of [-1, 1]) pen.disc(muzzle, s * 0.2, 0.38, 0.3, 0.25);
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.48, 0];
    const dark = distinct(kind === 'patches' ? (s < 0 ? mark : base) : kind === 'mask' ? tips : base, [look.ink, look.pale], 95);
    if (mood === 'calm' || mood === 'keen') {
      const r = mood === 'keen' ? 0.32 : 0.28;
      pen.ball(eye, x, y, r, r * 1.04, 0, 0.07);
      pen.disc(look.ink, x + gaze[0] * 0.1, y + gaze[1] * 0.1, 0.18, 0.2);
      pen.disc(look.pale, x + gaze[0] * 0.1 - 0.06, y + gaze[1] * 0.1 - 0.08, 0.07);
    } else pen.arc(dark, 0.11, x, y + (mood === 'happy' ? 0.12 : -0.08), 0.22, mood === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, mood === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
  }
  pen.ball(pink, 0, 0.24, 0.12, 0.09, 0, 0.03);
  pen.curve(distinct(muzzle, [look.ink, look.pale], 95), 0.065, [[-0.24, 0.43], [-0.12, 0.51], [0, 0.36], [0.12, 0.51], [0.24, 0.43]]);
  if (pen.pixel > 9) for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(withAlpha(look.ink, 0.8), 0.035, [s * 0.66, 0.36 + k * 0.08], [s * 1.46, 0.34 + k * 0.2]);
}
const headAt = (pen: Pen, fur: Fur, x: number, y: number, mood: CatMood, turn = 0, gaze: Dot = [0, 0], r = 0.265) => pen.at(x, y, r, (head) => catHead(head, fur, mood, gaze), turn, false, 0.075);

type CatPose = 'sit' | 'push' | 'sleep' | 'reach' | 'belly' | 'peek' | 'walk';
/** Where the paw is that holds the thread */
const PAWS: Record<CatPose, Dot> = { sit: [0.07, -0.05], push: [-0.46, -0.5], sleep: [0.72, -0.03], reach: [0.38, -0.98], belly: [-0.24, -0.6], peek: [-0.34, -0.2], walk: [0.42, -0.04] };

const POSES: Record<CatPose, (pen: Pen, fur: Fur, mood: CatMood, gaze: Dot) => void> = {
  sit(pen, fur, mood, gaze) {
    furLimb(pen, fur, [[0.2, -0.08], [0.46, -0.03], [0.62, -0.16], [0.54, -0.34]], [0.065, 0.065, 0.06, 0.035], true);
    pelt(pen, fur, [[0, -0.66], [0.18, -0.58], [0.29, -0.36], [0.35, -0.1], [0.26, 0], [-0.26, 0], [-0.35, -0.1], [-0.29, -0.36], [-0.18, -0.58]], [-0.36, -0.68, 0.36, 0.02], false, () => pen.disc(fur.belly, 0, -0.36, 0.13, 0.22));
    for (const s of [-1, 1]) {
      furLimb(pen, fur, [[s * 0.1, -0.4], [s * 0.09, -0.2], [s * 0.08, -0.06]], [0.07, 0.06, 0.056]);
      paw(pen, fur, s * 0.08, -0.035);
    }
    headAt(pen, fur, 0, -0.8, mood, 0, gaze);
  },
  push(pen, fur, mood, gaze) {
    furLimb(pen, fur, [[0.2, -0.08], [0.46, -0.03], [0.62, -0.16], [0.54, -0.34]], [0.065, 0.065, 0.06, 0.035], true);
    pelt(pen, fur, [[0, -0.66], [0.18, -0.58], [0.29, -0.36], [0.35, -0.1], [0.26, 0], [-0.26, 0], [-0.35, -0.1], [-0.29, -0.36], [-0.18, -0.58]], [-0.36, -0.68, 0.36, 0.02], false, () => pen.disc(fur.belly, 0, -0.36, 0.13, 0.22));
    furLimb(pen, fur, [[0.07, -0.4], [0.08, -0.2], [0.06, -0.06]], [0.07, 0.06, 0.056]);
    paw(pen, fur, 0.06, -0.035);
    furLimb(pen, fur, [[-0.12, -0.46], [-0.28, -0.4], [-0.42, -0.49]], [0.08, 0.066, 0.06]);
    paw(pen, fur, -0.46, -0.5, 0.075, 3.4);
    headAt(pen, fur, 0, -0.8, mood, 0.08, gaze);
  },
  walk(pen, fur, mood, gaze) {
    furLimb(pen, fur, [[-0.46, -0.44], [-0.66, -0.56], [-0.7, -0.8], [-0.56, -0.92]], [0.055, 0.055, 0.05, 0.034], true);
    furLimb(pen, fur, [[-0.26, -0.3], [-0.22, -0.14], [-0.14, -0.04]], [0.09, 0.066, 0.055], false, true);
    furLimb(pen, fur, [[0.24, -0.3], [0.2, -0.14], [0.18, -0.04]], [0.08, 0.064, 0.055], false, true);
    pelt(pen, fur, [[-0.5, -0.34], [-0.46, -0.5], [-0.26, -0.57], [0.08, -0.54], [0.36, -0.58], [0.46, -0.42], [0.4, -0.24], [0.14, -0.18], [-0.2, -0.18], [-0.44, -0.22]], [-0.5, -0.6, 0.48, -0.16], true);
    furLimb(pen, fur, [[-0.36, -0.32], [-0.44, -0.16], [-0.42, -0.05]], [0.12, 0.074, 0.058]);
    paw(pen, fur, -0.4, -0.04);
    furLimb(pen, fur, [[0.33, -0.34], [0.38, -0.18], [0.4, -0.05]], [0.09, 0.066, 0.058]);
    paw(pen, fur, 0.42, -0.04);
    headAt(pen, fur, 0.48, -0.7, mood, 0.05, gaze);
  },
  sleep(pen, fur) {
    pelt(pen, fur, [[-0.66, -0.08], [-0.64, -0.3], [-0.4, -0.48], [-0.02, -0.52], [0.34, -0.42], [0.54, -0.2], [0.5, 0], [-0.5, 0]], [-0.67, -0.53, 0.56, 0.02], true);
    furLimb(pen, fur, [[-0.6, -0.12], [-0.5, -0.02], [-0.2, 0], [0.12, -0.03]], [0.064, 0.07, 0.064, 0.04], true);
    furLimb(pen, fur, [[0.2, -0.12], [0.4, -0.03], [0.68, -0.03]], [0.074, 0.062, 0.056]);
    paw(pen, fur, 0.72, -0.03);
    headAt(pen, fur, 0.42, -0.26, 'sleep', 0.14);
  },
  reach(pen, fur, mood, gaze) {
    furLimb(pen, fur, [[-0.22, -0.14], [-0.44, -0.05], [-0.6, -0.2], [-0.54, -0.4]], [0.064, 0.06, 0.054, 0.034], true);
    furLimb(pen, fur, [[0.02, -0.24], [0.14, -0.12], [0.1, -0.05]], [0.11, 0.07, 0.055], false, true);
    paw(pen, fur, 0.14, -0.035);
    furLimb(pen, fur, [[0.1, -0.6], [0.28, -0.62], [0.42, -0.74]], [0.075, 0.062, 0.056], false, true);
    pelt(pen, fur, [[0.03, -0.76], [0.17, -0.68], [0.18, -0.44], [0.15, -0.22], [0, -0.1], [-0.22, -0.1], [-0.32, -0.26], [-0.24, -0.5], [-0.12, -0.7]], [-0.33, -0.78, 0.19, -0.08], false, () => pen.disc(fur.belly, 0.13, -0.42, 0.09, 0.26, 0.05));
    furLimb(pen, fur, [[-0.16, -0.24], [-0.02, -0.14], [-0.12, -0.05]], [0.13, 0.09, 0.06]);
    paw(pen, fur, -0.08, -0.035);
    furLimb(pen, fur, [[0.06, -0.6], [0.26, -0.76], [0.36, -0.94]], [0.085, 0.068, 0.058]);
    paw(pen, fur, 0.38, -0.98, 0.07, -1.1);
    headAt(pen, fur, 0, -0.88, mood, -0.12, gaze);
  },
  belly(pen, fur, mood, gaze) {
    furLimb(pen, fur, [[-0.46, -0.1], [-0.72, -0.04], [-0.9, -0.12], [-0.96, -0.28]], [0.06, 0.06, 0.054, 0.032], true);
    furLimb(pen, fur, [[-0.2, -0.3], [-0.14, -0.5], [-0.02, -0.56]], [0.1, 0.07, 0.056], false, true);
    furLimb(pen, fur, [[0.3, -0.28], [0.36, -0.46], [0.46, -0.48]], [0.074, 0.06, 0.055], false, true);
    pelt(pen, fur, [[-0.52, -0.04], [-0.56, -0.2], [-0.38, -0.36], [0, -0.42], [0.32, -0.36], [0.52, -0.18], [0.48, 0], [-0.36, 0.01]], [-0.58, -0.43, 0.54, 0.02], true, () => pen.disc(fur.belly, 0, -0.4, 0.44, 0.17));
    furLimb(pen, fur, [[-0.36, -0.24], [-0.4, -0.5], [-0.28, -0.58]], [0.12, 0.08, 0.06]);
    paw(pen, fur, -0.24, -0.6, 0.072, -0.6);
    furLimb(pen, fur, [[0.18, -0.3], [0.16, -0.5], [0.26, -0.56]], [0.08, 0.066, 0.056]);
    paw(pen, fur, 0.29, -0.57, 0.07, 0.4);
    headAt(pen, fur, 0.62, -0.28, mood, 1.5, gaze);
  },
  peek(pen, fur, mood, gaze) {
    pelt(pen, fur, [[0, -0.42], [0.26, -0.32], [0.36, -0.02], [0.3, 0.1], [-0.3, 0.1], [-0.36, -0.02], [-0.26, -0.32]], [-0.37, -0.42, 0.37, 0.1], false);
    headAt(pen, fur, 0, -0.42, mood, 0, gaze, 0.29);
    for (const s of [-1, 1]) paw(pen, fur, s * 0.32, -0.02, 0.1, Math.PI / 2 - 0.1);
  },
};

interface Kitten {
  row: number;
  x: number;
  y: number;
  size: number;
  fur: number;
  pose: CatPose;
  mood?: CatMood;
  gaze?: Dot;
  mirror?: boolean;
  turn?: number;
  /** Drawn before the threads in front, so that they lie over it */
  under?: boolean;
}
const kitten = (row: number, x: number, y: number, fur: number, pose: CatPose, more: Partial<Kitten> = {}): Kitten => ({ row, x, y, fur, pose, size: 0.36, ...more });
const drawKitten = (pen: Pen, furs: readonly Fur[], one: Kitten, turnFur: number) => pen.at(one.x, floorOf(one.row) + one.y, one.size, (p) => POSES[one.pose](p, furs[(one.fur + turnFur) % furs.length], one.mood ?? 'calm', one.gaze ?? [0, 0]), one.turn ?? 0, one.mirror, 0.036);

/** Eight who have a thread and look innocent, and others who only live here */
const GUILTY: readonly Kitten[] = [
  kitten(1, 1.02, -0.19, 0, 'push', { gaze: [0.6, -0.9], mirror: true }),
  kitten(0, 0.72, -0.3, 1, 'push', { gaze: [-0.8, -0.8], mirror: true }),
  kitten(1, 4.68, -0.555, 2, 'sit', { mood: 'happy', size: 0.33 }),
  kitten(1, 7.42, -0.52, 3, 'sit', { gaze: [-0.9, -0.5], size: 0.33 }),
  kitten(0, 4.17, -0.57, 4, 'sit', { gaze: [0.8, -0.8], size: 0.33 }),
  kitten(2, 2.1, -0.46, 5, 'peek', { gaze: [-0.7, -0.8] }),
  kitten(1, 6.78, -0.2, 6, 'peek', { gaze: [0, -1] }),
  kitten(0, 6.9, -0.53, 9, 'sleep', { size: 0.31, mirror: true }),
];
const IDLE: readonly (Kitten & { share: number })[] = [
  { ...kitten(0, 4.86, -0.13, 8, 'peek', { mood: 'keen', gaze: [-1, 0.6], size: 0.32 }), share: 0.1 },
  { ...kitten(2, 0.88, -0.2, 10, 'peek', { gaze: [-1, 0.4], mood: 'keen', size: 0.32 }), share: 0.2 },
  { ...kitten(1, 2.28, 0.08, 7, 'belly', { mood: 'happy', size: 0.33, under: true }), share: 0.3 },
  { ...kitten(2, 3.72, 0.1, 1, 'reach', { mood: 'keen', gaze: [0.4, -1], size: 0.32, mirror: true }), share: 0.5 },
  { ...kitten(2, 6.02, -0.02, 0, 'reach', { mood: 'keen', gaze: [0.8, -0.9], mirror: true }), share: 0.4 },
  { ...kitten(1, 3.2, -0.44, 10, 'walk', { gaze: [0.9, 0.8], size: 0.3 }), share: 0.25 },
  { ...kitten(2, 4.5, -0.5, 3, 'sit', { mood: 'keen', gaze: [0, 1], size: 0.3 }), share: 0.55 },
  { ...kitten(0, 6.02, -0.02, 7, 'sit', { mood: 'happy', size: 0.32 }), share: 0.6 },
  { ...kitten(2, 5.36, 0.1, 6, 'sleep', { size: 0.34 }), share: 0.7 },
];

// ── Threads: from a ball to a paw ─────────

/** Storey, place, height above the floor, radius of a loop, and whether it runs behind the furniture */
type Way = readonly [row: number, x: number, y: number, loop?: number, behind?: 1];
interface Route {
  /** Size of the ball at the beginning */
  ball: number;
  ways: readonly Way[];
}
const ROUTES: readonly Route[] = [
  // From the knitting room through the bath and down the stairs to the sofa
  { ball: 0.12, ways: [[0, 4.62, 0.03], [0, 4.54, 0.11], [0, 4.42, 0.07, 0.07], [0, 4.24, 0.11], [0, 4.16, -0.12], [0, 4.13, -0.38], [0, 4.05, -0.42], [0, 3.95, -0.3, 0, 1], [0, 3.6, -0.2, 0, 1], [0, 3.36, -0.3, 0, 1], [0, 3.27, -0.42], [0, 3.2, -0.34], [0, 3.17, -0.08], [0, 3.1, 0.1, 0.06], [0, 2.95, 0.06], [0, 2.8, 0.1], [0, 2.66, 0.08], [1, 2.58, -0.95], [1, 2.46, -0.76], [1, 2.32, -0.62], [1, 2.2, -0.46], [1, 2.06, -0.33], [1, 1.94, -0.16], [1, 1.82, -0.02], [1, 1.7, 0.1], [1, 1.55, 0.06, 0.08], [1, 1.38, 0.1], [1, 1.24, 0.02], [1, 1.21, -0.2]] },
  // From the kitchen round the piano and up the banisters to the bed
  { ball: 0.11, ways: [[1, 5.72, -0.47], [1, 5.62, -0.41], [1, 5.54, -0.3], [1, 5.5, -0.02], [1, 5.38, 0.1, 0.07], [1, 5.1, 0.06], [1, 4.85, 0.03], [1, 4.6, 0.045], [1, 4.35, 0.03], [1, 4.16, 0.09], [1, 3.92, 0.12], [1, 3.72, 0.11], [1, 3.62, 0.05], [1, 3.7, 0, 0, 1], [1, 3.81, 0.02, 0, 1], [1, 3.84, 0.08], [1, 3.66, 0.13], [1, 3.4, 0.08], [1, 3.12, 0.11, 0.07], [1, 2.9, 0.05], [1, 2.72, 0.08], [1, 2.5, 0.12], [1, 2.2, 0.11], [1, 1.96, 0.12], [1, 1.78, 0.06], [1, 1.73, -0.16], [1, 1.84, -0.38], [1, 1.94, -0.42, 0, 1], [1, 2.02, -0.62], [1, 2.14, -0.66, 0, 1], [1, 2.22, -0.86], [1, 2.3, -0.98], [0, 2.27, 0.08], [0, 2.16, 0.04], [0, 2.02, 0.08, 0.06], [0, 1.84, 0.11], [0, 1.62, 0.05], [0, 1.44, 0.1, 0.07], [0, 1.28, 0.04], [0, 1.22, -0.16], [0, 1.08, -0.34], [0, 0.96, -0.4]] },
  // From the cellar over the dining table, past the grandmother and up to the shelf
  { ball: 0.13, ways: [[2, 0.42, 0.02], [2, 0.55, 0.1], [2, 0.74, 0.08, 0.08], [2, 1.0, 0.1], [2, 1.2, 0.05], [2, 1.36, 0.11], [2, 1.52, 0.08], [2, 1.62, 0.02], [2, 1.7, -0.2], [2, 1.76, -0.42], [2, 1.9, -0.4], [2, 2.1, -0.36], [2, 2.32, -0.39], [2, 2.46, -0.36], [2, 2.53, -0.1], [2, 2.62, 0.09], [2, 2.78, 0.05], [2, 2.98, 0.1, 0.07], [2, 3.18, 0], [2, 3.32, -0.22], [2, 3.46, -0.27], [2, 3.6, -0.18], [2, 3.74, 0.02], [2, 3.92, 0.08], [2, 4.06, 0.03], [2, 4.18, -0.12], [2, 4.3, -0.25], [2, 4.42, -0.42], [2, 4.55, -0.55], [2, 4.67, -0.72], [2, 4.8, -0.86], [1, 4.88, 0.14], [1, 4.99, 0.09], [1, 5.04, -0.1, 0.06], [1, 5.05, -0.36], [1, 4.98, -0.56], [1, 4.86, -0.6], [1, 4.76, -0.57]] },
  // From the washing machine over the line and through the wall to the chimney
  { ball: 0.12, ways: [[1, 6.26, -0.55], [1, 6.4, -0.46], [1, 6.5, -0.56], [1, 6.56, -0.76], [1, 6.63, -0.7, 0, 1], [1, 6.7, -0.52], [1, 6.8, -0.7], [1, 6.86, -0.78, 0, 1], [1, 6.94, -0.66], [1, 7.03, -0.5, 0.06], [1, 7.08, -0.14], [1, 7.16, 0.08], [1, 7.3, 0.11], [1, 7.5, 0.1, 0.07], [1, 7.72, 0.07], [1, 7.82, -0.12], [1, 7.78, -0.4], [1, 7.68, -0.56], [1, 7.54, -0.55]] },
  // From the toys over the rocking horse to the towels
  { ball: 0.11, ways: [[0, 6.88, 0.04], [0, 6.78, 0.11], [0, 6.62, 0.09], [0, 6.56, -0.08], [0, 6.52, -0.33], [0, 6.42, -0.3, 0, 1], [0, 6.34, -0.44], [0, 6.2, -0.42], [0, 6.12, -0.2], [0, 6.0, 0.08, 0.07], [0, 5.78, 0.04], [0, 5.6, 0.1], [0, 5.42, 0.03, 0, 1], [0, 5.24, 0.04, 0, 1], [0, 5.12, 0.11, 0.06], [0, 4.86, 0.1], [0, 4.62, 0.12], [0, 4.45, 0.03], [0, 4.36, 0], [0, 4.33, -0.2], [0, 4.36, -0.42], [0, 4.3, -0.6], [0, 4.2, -0.59]] },
  // From the winter garden back to the soup
  { ball: 0.14, ways: [[2, 6.9, 0], [2, 6.76, 0.1], [2, 6.56, 0.08, 0.08], [2, 6.4, 0, 0, 1], [2, 6.24, -0.02, 0, 1], [2, 6.12, 0.11], [2, 5.94, 0.02], [2, 5.86, -0.3], [2, 5.72, -0.5], [2, 5.6, -0.42, 0.07], [2, 5.5, -0.16], [2, 5.36, 0.1], [2, 5.14, 0.12], [2, 4.96, 0.06], [2, 4.76, 0.1, 0.07], [2, 4.5, 0.05], [2, 4.24, 0.1], [2, 4.0, 0.12], [2, 3.78, 0.11], [2, 3.5, 0.12], [2, 3.2, 0.1], [2, 2.94, 0.04], [2, 2.74, 0.1], [2, 2.6, 0.03], [2, 2.52, -0.26], [2, 2.44, -0.5], [2, 2.3, -0.56]] },
  // From the piano over the lamp and through the kitchen into the laundry
  { ball: 0.11, ways: [[1, 3.46, -0.54], [1, 3.58, -0.47], [1, 3.74, -0.55], [1, 3.9, -0.74], [1, 4.05, -0.72, 0.06], [1, 4.22, -0.52], [1, 4.27, -0.2], [1, 4.32, 0.06], [1, 4.48, 0.1], [1, 4.72, 0.02], [1, 4.94, 0.02], [1, 5.18, 0.12], [1, 5.42, 0.05], [1, 5.66, 0.1, 0.08], [1, 5.92, 0.06], [1, 6.1, 0.1], [1, 6.36, 0.11], [1, 6.5, 0.03], [1, 6.56, -0.14], [1, 6.64, -0.27]] },
  // From under the bed through the wall to the toy shelf
  { ball: 0.12, ways: [[0, 7.86, 0.04], [0, 7.72, 0.11], [0, 7.56, 0.08, 0.07], [0, 7.36, 0.11], [0, 7.2, 0.05], [0, 7.06, 0.1], [0, 6.98, -0.02], [0, 7.05, -0.24], [0, 7.08, -0.44], [0, 7.0, -0.58], [0, 6.84, -0.52], [0, 6.72, -0.55]] },
];

interface Strand {
  spots: [x: number, y: number, along: number, behind: boolean][];
}
/** Lays a route as a smooth line, with a loop where there is some slack */
function lay({ ways }: Route, end: Dot, tangle: number, order: number): Strand {
  const points: Dot[] = [];
  const hidden: boolean[] = [];
  const places = ways.map(([row, x, y]): Dot => [x, floorOf(row) + y]);
  places.push(end);
  places.forEach((place, i) => {
    const [loop = 0, behind] = i < ways.length ? [ways[i][3], ways[i][4]] : [0];
    points.push(place);
    hidden.push(behind === 1);
    const threshold = ((i * 0.37 + order * 0.21) % 1) * 0.8 + 0.08;
    if (!loop || tangle < threshold) return;
    const next = places[i + 1];
    const before = places[i - 1];
    const heading = Math.atan2(next[1] - before[1], next[0] - before[0]);
    const r = loop * (0.75 + tangle * 0.5);
    // Loops always stand up, so they stay clear of the floor's edge
    const side = Math.cos(heading) >= 0 ? -1 : 1;
    for (let k = 1; k <= 7; k++) {
      const a = heading - side * (Math.PI / 2) + side * (k / 8) * TAU;
      const [cx, cy] = polar(r, heading + side * (Math.PI / 2), ...place);
      const [x, y] = polar(r, a, cx, cy);
      points.push([x + Math.cos(heading) * r * 0.09 * k, y + Math.sin(heading) * r * 0.09 * k]);
      hidden.push(false);
    }
  });
  const steps = 5;
  let along = 0;
  const spots = sampleLimb(points, [1], steps).map(([x, y], i, all): Strand['spots'][number] => {
    if (i) along += Math.hypot(x - all[i - 1][0], y - all[i - 1][1]);
    return [x, y, along, hidden[Math.round(i / steps)] ?? false];
  });
  return { spots };
}

interface Crossing {
  strand: number;
  /** Blocks to the right that the strand belongs to */
  shift: number;
  along: number;
}
/** Finds where threads meet, and decides who lies on top: over, under, over */
function meet(strands: readonly Strand[]): Crossing[] {
  const found: Crossing[] = [];
  const boxes = strands.map(({ spots }) => [Math.min(...spots.map(([x]) => x)), Math.max(...spots.map(([x]) => x))]);
  strands.forEach(({ spots: a }, i) => strands.forEach(({ spots: b }, j) => {
    for (const shift of i === j ? [0, 1] : [-1, 0, 1]) {
      if (j < i || boxes[i][0] > boxes[j][1] + shift * WIDE || boxes[i][1] < boxes[j][0] + shift * WIDE) continue;
      for (let m = 0; m < a.length - 1; m++) for (let n = i === j && !shift ? m + 3 : 0; n < b.length - 1; n++) {
        const [p, q] = [a[m], a[m + 1]];
        const [r, s] = [b[n], b[n + 1]];
        const [rx, sx] = [r[0] + shift * WIDE, s[0] + shift * WIDE];
        if (Math.min(p[0], q[0]) > Math.max(rx, sx) || Math.max(p[0], q[0]) < Math.min(rx, sx) || Math.min(p[1], q[1]) > Math.max(r[1], s[1]) || Math.max(p[1], q[1]) < Math.min(r[1], s[1])) continue;
        const [ux, uy, vx, vy] = [q[0] - p[0], q[1] - p[1], sx - rx, s[1] - r[1]];
        const cross = ux * vy - uy * vx;
        if (Math.abs(cross) < 1e-9) continue;
        const t = ((rx - p[0]) * vy - (r[1] - p[1]) * vx) / cross;
        const o = ((rx - p[0]) * uy - (r[1] - p[1]) * ux) / cross;
        if (t < 0 || t >= 1 || o < 0 || o >= 1 || p[3] !== r[3]) continue;
        found.push(found.length % 2 ? { strand: i, shift: 0, along: mix(p[2], q[2], t) } : { strand: j, shift, along: mix(r[2], s[2], o) });
      }
    }
  }));
  return found;
}

interface Wool {
  color: string;
  /** 0 and 1 are twisted, 2 has two colours, 3 is knotted */
  style: number;
}
/** Draws a part of a thread */
function drawYarn(pen: Pen, { spots }: Strand, { color, style }: Wool, width: number, from: number, to: number) {
  const { ctx, look, pixel } = pen;
  const part = spots.filter(([, , s]) => s >= from && s <= to);
  if (part.length < 2) return;
  const stroke = (tone: string, w: number) => {
    ctx.strokeStyle = tone;
    ctx.lineWidth = w;
    ctx.beginPath();
    for (const [x, y] of part) ctx.lineTo(x, y);
    ctx.stroke();
  };
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  stroke(lerpColor(color, look.ink, 0.8), width + Math.max(0.02, 2.2 / pixel));
  stroke(color, width);
  if (width * pixel < 3) return;
  const mark = lightness(color) > 7 || style === 1 ? lerpColor(color, look.ink, 0.42) : lerpColor(color, look.pale, 0.62);
  const gap = style === 2 ? width * 4 : style === 3 ? width * 2.2 : width * 0.85;
  ctx.strokeStyle = mark;
  ctx.lineWidth = style === 2 ? width : style === 3 ? width * 0.5 : width * 0.24;
  ctx.lineCap = style === 3 ? 'round' : 'butt';
  ctx.beginPath();
  let next = Math.ceil(part[0][2] / gap) * gap;
  for (let i = 1; i < part.length; i++) {
    const [[ax, ay, as], [bx, by, bs]] = [part[i - 1], part[i]];
    const [dx, dy] = [(bx - ax) / (bs - as || 1), (by - ay) / (bs - as || 1)];
    for (; next < bs; next += gap) {
      const [x, y] = [ax + dx * (next - as), ay + dy * (next - as)];
      const h = width * 0.42;
      if (style === 2) {
        ctx.moveTo(x - dx * width, y - dy * width);
        ctx.lineTo(x + dx * width, y + dy * width);
      } else if (style === 3) {
        ctx.moveTo(x, y);
        ctx.lineTo(x + dx * 0.001, y + dy * 0.001);
      } else {
        ctx.moveTo(x - dy * h - dx * h * 0.7, y + dx * h - dy * h * 0.7);
        ctx.lineTo(x + dy * h + dx * h * 0.7, y - dx * h + dy * h * 0.7);
      }
    }
  }
  ctx.stroke();
}
/** The parts of a thread that are in front of the furniture, or behind it */
function runs({ spots }: Strand, behind: boolean): [number, number][] {
  const result: [number, number][] = [];
  spots.forEach(([, , along, hidden], i) => {
    if (hidden !== behind) return;
    if (i > 0 && spots[i - 1][3] === behind) result[result.length - 1][1] = along;
    else result.push([along, along]);
  });
  return result.map(([a, b]) => [a - 0.05, b + 0.05]);
}

// ── Furniture ─────────

const HOLES: readonly (readonly [row: number, from: number, to: number])[] = [[0, 2.2, 2.7], [1, 4.48, 4.96]];

/** Stairs from the floor up to the right, `w` wide and one storey high */
function stairs({ pen, look, wood, paint }: Place, x: number, w: number, carpet: number) {
  const n = 7;
  const [dx, dy] = [w / n, STOREY / n];
  const y0 = FLOOR * 0.6;
  pen.poly(wood, [[x, y0], ...Array.from({ length: n }, (_, i): Dot[] => [[x + i * dx, y0 - (i + 1) * dy], [x + (i + 1) * dx, y0 - (i + 1) * dy]]).flat().slice(0, -1), [x + w, y0 - STOREY], [x + w, y0 - STOREY + dy * 1.5], [x + dx * 1.4, y0]]);
  for (let i = 0; i < n; i++) {
    pen.box(light(look, wood, 0.35), x + i * dx - 0.015, y0 - (i + 1) * dy, dx + 0.015, 0.022, 0.006, 0.01);
    pen.flat(paint(carpet), x + i * dx - 0.004, y0 - (i + 1) * dy + 0.024, 0.02, dy - 0.028);
  }
  for (let i = 0; i < n - 1; i++) pen.line(light(look, wood, 0.55), 0.013, [x + (i + 0.5) * dx, y0 - (i + 1) * dy], [x + (i + 0.5) * dx, y0 - (i + 1) * dy - 0.27]);
  const rail: Dot[] = [[x + 0.02, y0 - 0.38], [x + (n - 1) * dx, y0 - n * dy - 0.22]];
  pen.line(deep(look, wood, 0.5), 0.048, ...rail);
  pen.line(light(look, wood, 0.2), 0.03, ...rail);
  pen.box(wood, x - 0.03, y0 - 0.42, 0.045, 0.42, 0.01);
  pen.ball(paint(carpet), x - 0.008, y0 - 0.44, 0.035);
}
function windowAt({ pen, look, cream }: Place, x: number, y: number, w: number, h: number, night: boolean, curtain?: string) {
  pen.box(cream, x - 0.025, y - 0.025, w + 0.05, h + 0.05, 0.01);
  const sky = night ? lerpColor(look.ink, near(look, 225, 0.3), 0.6) : lerpColor(near(look, 200, 0.75), look.pale, 0.4);
  pen.box(sky, x, y, w, h, 0, 0.008);
  pen.clip((c) => c.rect(x, y, w, h), () => {
    if (night) {
      pen.disc(near(look, 48, 0.9), x + w * 0.68, y + h * 0.3, 0.06);
      pen.disc(sky, x + w * 0.68 + 0.026, y + h * 0.3 - 0.012, 0.05);
      for (const [dx, dy] of [[0.2, 0.2], [0.36, 0.5], [0.16, 0.7]]) pen.disc(look.pale, x + w * dx, y + h * dy, 0.008);
    } else {
      for (const [dx, dy, r] of [[0.25, 0.35, 0.05], [0.4, 0.32, 0.065], [0.55, 0.36, 0.045]]) pen.disc(look.pale, x + w * dx, y + h * dy, r * 1.2, r);
      pen.disc(near(look, 120, 0.5), x + w * 0.3, y + h * 1.12, w * 0.5, h * 0.4);
      pen.disc(near(look, 140, 0.4), x + w * 0.9, y + h * 1.1, w * 0.4, h * 0.3);
    }
  });
  pen.line(cream, 0.018, [x + w / 2, y], [x + w / 2, y + h]);
  pen.line(cream, 0.018, [x, y + h / 2], [x + w, y + h / 2]);
  if (curtain) for (const s of [0, 1]) {
    const [a, b] = s ? [x + w + 0.05, x + w * 0.72] : [x - 0.05, x + w * 0.28];
    pen.blob(curtain, [[a, y - 0.05], [b, y - 0.05], [mix(a, b, 0.75), y + h * 0.4], [mix(a, b, 0.2), y + h * 0.7], [mix(a, b, 0.7), y + h + 0.06], [a, y + h + 0.06]]);
  }
}
function picture({ pen, look, paint, wood }: Place, x: number, y: number, w: number, h: number, kind: number) {
  pen.box(wood, x, y, w, h, 0.008);
  const [a, b, c, d] = [x + 0.022, y + 0.022, w - 0.044, h - 0.044];
  pen.flat(light(look, paint(kind), 0.7), a, b, c, d);
  pen.clip((k) => k.rect(a, b, c, d), () => {
    if (kind % 3 === 0) {
      pen.disc(paint(kind + 1), a + c * 0.5, b + d * 1.1, c * 0.55, d * 0.6);
      pen.disc(near(look, 45, 0.8), a + c * 0.72, b + d * 0.28, d * 0.15);
    } else if (kind % 3 === 1) {
      // A fish, of course
      pen.disc(paint(kind + 1), a + c * 0.44, b + d * 0.5, c * 0.26, d * 0.24);
      pen.facet(paint(kind + 1), [a + c * 0.62, b + d * 0.5], [a + c * 0.86, b + d * 0.28], [a + c * 0.86, b + d * 0.72]);
      pen.disc(look.ink, a + c * 0.32, b + d * 0.45, 0.009);
    } else {
      pen.disc(paint(kind + 2), a + c / 2, b + d * 0.95, c * 0.34, d * 0.34);
      pen.disc(paint(kind + 1), a + c / 2, b + d * 0.45, d * 0.24);
      for (const s of [-1, 1]) pen.facet(paint(kind + 1), [a + c / 2 + s * d * 0.22, b + d * 0.46], [a + c / 2 + s * d * 0.23, b + d * 0.1], [a + c / 2 + s * d * 0.04, b + d * 0.26]);
    }
  });
}
function lampAt({ pen, look, glow, metal }: Place, x: number, y: number, color: string, r = 0.13) {
  pen.disc(withAlpha(glow, look.night ? 0.16 : 0.3), x, y + 0.08, r * 1.9);
  pen.line(metal, 0.014, [x, -WALL], [x, y - r * 0.5]);
  pen.disc(glow, x, y + r * 0.5, r * 0.34);
  pen.form(color, (c) => {
    c.moveTo(x - r * 0.3, y - r * 0.6);
    c.lineTo(x + r * 0.3, y - r * 0.6);
    c.quadraticCurveTo(x + r * 0.9, y - r * 0.4, x + r, y + r * 0.42);
    c.lineTo(x - r, y + r * 0.42);
    c.quadraticCurveTo(x - r * 0.9, y - r * 0.4, x - r * 0.3, y - r * 0.6);
  });
}
function plant({ pen, look, paint }: Place, x: number, y: number, size: number, kind: number, pot: number) {
  pen.at(x, y, size, (p) => {
    const [leaf, other] = [near(look, 130, 0.42), near(look, 100, 0.56)];
    if (kind === 0) for (const [a, l] of [[-1.1, 0.5], [-0.65, 0.7], [-0.2, 0.86], [0.25, 0.84], [0.7, 0.68], [1.15, 0.48]]) {
      const tip: Dot = [Math.sin(a) * l, -0.22 - Math.cos(a) * l];
      p.limb(a * 10 % 2 > 0 ? leaf : other, [[0, -0.2], [tip[0] * 0.5, mix(-0.24, tip[1], 0.62)], tip], [0.03, 0.09, 0.008]);
    } else if (kind === 1) {
      p.line(deep(look, leaf, 0.3), 0.04, [0, -0.2], [0, -0.86]);
      for (let i = 0; i < 6; i++) p.ball(i % 2 ? leaf : other, (i % 2 ? 0.17 : -0.17) * (1 - i * 0.09), -0.34 - i * 0.12, 0.17 - i * 0.014, 0.085, i % 2 ? -0.5 : 0.5);
      p.ball(other, 0, -0.94, 0.07, 0.11);
    } else {
      p.ball(leaf, 0, -0.52, 0.2, 0.34);
      p.limb(leaf, [[0.16, -0.48], [0.34, -0.5], [0.36, -0.7]], [0.07, 0.075, 0.065]);
      p.limb(leaf, [[-0.16, -0.4], [-0.32, -0.42], [-0.34, -0.58]], [0.065, 0.07, 0.06]);
      for (const [dx, dy] of [[-0.08, -0.7], [0.06, -0.6], [-0.06, -0.48], [0.08, -0.4]]) p.line(look.pale, 0.02, [dx - 0.03, dy], [dx + 0.03, dy]);
      p.ball(near(look, 350, 0.6), 0, -0.88, 0.08, 0.06);
    }
    p.poly(paint(pot), [[-0.2, -0.24], [0.2, -0.24], [0.15, 0.06], [-0.15, 0.06]]);
    p.box(light(look, paint(pot), 0.25), -0.23, -0.28, 0.46, 0.08, 0.02);
  }, 0, false, 0.016 / size);
}
const SIT_LEFT: Pose = { hip: [0, -0.34], neck: [-0.03, -0.67], hands: [[-0.3, -0.5], [-0.33, -0.48]], feet: [[-0.2, -0.02], [-0.16, 0]], legs: [1, 1], face: -1 };

const ROOMS: readonly Room[] = [
  { // The bedroom
    row: 0, x: 0, w: 1.55, paper: 3, door: true,
    draw(place) {
      const { pen, look, paint, wood, cream, busy } = place;
      windowAt(place, 0.72, -0.76, 0.34, 0.3, true, paint(1));
      if (busy(0.4)) picture(place, 1.22, -0.74, 0.2, 0.25, 1);
      if (busy(0.3)) pen.ball(paint(3), 0.95, 0.09, 0.36, 0.045);
      // The bed
      for (const x of [0.2, 1.24]) pen.box(wood, x, -0.2, 0.045, 0.28, 0.01);
      pen.box(wood, 0.12, -0.62, 0.09, 0.62, [0.04, 0.04, 0, 0]);
      pen.box(cream, 0.2, -0.28, 1.08, 0.12, 0.03);
      pen.box(wood, 1.26, -0.38, 0.06, 0.4, [0.03, 0.03, 0, 0]);
      pen.blob(cream, [[0.2, -0.3], [0.22, -0.46], [0.4, -0.44], [0.48, -0.3], [0.36, -0.26]]);
      const quilt = (c: Ctx) => {
        c.moveTo(0.46, -0.31);
        c.quadraticCurveTo(0.9, -0.4, 1.28, -0.3);
        c.lineTo(1.28, -0.08);
        c.lineTo(0.46, -0.08);
        c.closePath();
      };
      pen.form(paint(0), quilt);
      pen.clip(quilt, () => {
        for (let j = 0; j < 4; j++) for (let i = 0; i < 9; i++) {
          const [x, y] = [0.46 + i * 0.092, -0.4 + j * 0.092];
          pen.flat(paint(i * 2 + j * 3), x, y, 0.094, 0.094);
          if ((i + j) % 2) pen.disc(cream, x + 0.046, y + 0.046, 0.02);
          else pen.facet(light(look, paint(i * 2 + j * 3 + 1), 0.3), [x, y], [x + 0.092, y], [x, y + 0.092]);
        }
      });
      if (busy(0.6)) for (const s of [0, 0.1]) pen.ball(paint(2), 0.42 + s, 0.05, 0.055, 0.025);
    },
  },
  { // The library, with somebody asleep
    row: 0, x: 1.55, w: 1.4, paper: 0, door: true,
    draw(place) {
      const { pen, look, paint, wood, cream, busy, person } = place;
      const shelf = (x: number, w: number) => {
        pen.box(wood, x, -0.84, w, 0.86, 0.01);
        for (let j = 0; j < 4; j++) {
          pen.flat(deep(look, wood, 0.5), x + 0.025, -0.81 + j * 0.205, w - 0.05, 0.18);
          for (let bx = x + 0.03, i = 0; bx < x + w - 0.06; i++) {
            const b = 0.03 + ((i * 7 + j * 5) % 4) * 0.007;
            const h = 0.12 + ((i * 3 + j) % 4) * 0.014;
            if (busy(((i * 5 + j * 3) % 10) / 12)) pen.box(paint(i * 3 + j), bx, -0.63 + j * 0.205 - h, b, h, 0, 0.007);
            bx += b + 0.004;
          }
        }
      };
      shelf(0.62, 0.46);
      if (busy(0.35)) picture(place, 0.16, -0.78, 0.3, 0.22, 0);
      if (busy(0.5)) shelf(1.12, 0.22);
      // The armchair
      const chair = paint(1);
      pen.box(wood, 0.16, -0.06, 0.04, 0.13);
      pen.box(wood, 0.52, -0.06, 0.04, 0.13);
      cloth(pen, chair, 1, light(look, chair, 0.45), paint(2), (c) => c.roundRect(0.1, -0.56, 0.22, 0.54, [0.09, 0.06, 0.02, 0.03]), [0.1, -0.56, 0.6, 0]);
      person(0.33, 0.08, 0.74, 1, { hip: [0, -0.32], neck: [-0.06, -0.66], hands: [[0.16, -0.42], [0.14, -0.43]], feet: [[0.3, -0.02], [0.34, 0]], legs: [-1, -1], face: 1, nod: 0.25, mood: 'sleep' }, { style: 6, legs: 'trousers', child: false, hat: 'none', hair: lerpColor(look.ink, look.pale, 0.86), shoe: paint(3) }, {
        chest: (p) => p.at(0.11, 0.14, 1, (b) => b.poly(paint(3), [[-0.09, -0.04], [0, -0.075], [0.09, -0.04], [0.09, 0.05], [0, 0.015], [-0.09, 0.05]]), 0.2),
      });
      cloth(pen, chair, 1, light(look, chair, 0.45), paint(2), (c) => c.roundRect(0.13, -0.27, 0.42, 0.25, [0.05, 0.08, 0.02, 0.02]), [0.13, -0.27, 0.56, 0]);
      if (busy(0.2)) for (const [k, r] of [[0, 0.016], [1, 0.024], [2, 0.034]]) pen.ball(cream, 0.42 + k * 0.05, -0.68 - k * 0.05, r);
      // Rail at the hole for the stairs
      for (const x of [1.18, 1.27]) pen.line(wood, 0.018, [x, 0.02], [x, -0.26]);
      pen.line(wood, 0.026, [1.15, -0.27], [1.33, -0.27]);
    },
  },
  { // The bathroom
    row: 0, x: 2.95, w: 1.5, paper: 5, door: true,
    draw(place) {
      const { pen, look, paint, metal, cream, wood, busy, person } = place;
      windowAt(place, 0.5, -0.78, 0.26, 0.24, false);
      // Shelf with towels
      pen.box(wood, 1.0, -0.57, 0.44, 0.03, 0.008);
      for (const [i, k] of [0, 1, 2].entries()) if (busy(0.3)) pen.box(paint(k + 1), 1.0, -0.61 - i * 0.035, 0.1, 0.035, 0.014, 0.01);
      if (busy(0.55)) {
        pen.box(cream, 0.06, -0.34, 0.2, 0.09, [0.02, 0.02, 0.08, 0.08]);
        pen.box(cream, 0.13, -0.26, 0.06, 0.28, 0.01);
        pen.ball(lerpColor(look.pale, near(look, 200, 0.75), 0.4), 0.16, -0.56, 0.1, 0.13);
        pen.line(look.pale, 0.014, [0.11, -0.58], [0.16, -0.64]);
      }
      person(0.92, 0.06, 0.78, 2, { hip: [0, -0.24], neck: [-0.02, -0.58], hands: [[-0.24, -0.8], [0.18, -0.5]], feet: [[0, -0.14], [0.05, -0.14]], face: 0, mood: 'laugh' }, { hat: 'scarf', cloth: 1, sleeve: 0.45, legs: 'shorts', style: 4 }, {
        held: [(p) => {
          p.line(wood, 0.026, [0.02, 0.05], [-0.05, -0.12]);
          p.ball(paint(0), -0.07, -0.16, 0.055, 0.035, -1.1);
        }, null],
      });
      // Water, foam and the bath on its feet
      const foam: readonly (readonly [number, number, number])[] = [[0.42, -0.38, 0.07], [0.52, -0.42, 0.085], [0.64, -0.4, 0.075], [0.75, -0.41, 0.07], [0.88, -0.39, 0.07], [0.99, -0.41, 0.075], [1.08, -0.38, 0.06]];
      for (const [x, y, r] of foam) pen.ball(cream, x, y, r);
      for (const [x, y, r] of foam) pen.disc(cream, x, y + 0.02, r * 0.94);
      for (const x of [0.46, 1.04]) pen.limb(metal, [[x, -0.06], [x + (x < 0.7 ? -0.03 : 0.03), 0.02], [x, 0.06]], [0.035, 0.024, 0.03]);
      const tub = (c: Ctx) => {
        c.moveTo(0.36, -0.36);
        c.lineTo(1.16, -0.36);
        c.quadraticCurveTo(1.16, -0.03, 0.98, -0.02);
        c.lineTo(0.54, -0.02);
        c.quadraticCurveTo(0.36, -0.03, 0.36, -0.36);
      };
      cloth(pen, paint(0), 4, light(look, paint(0), 0.5), paint(1), tub, [0.34, -0.36, 1.18, 0], 0.11);
      pen.box(cream, 0.32, -0.385, 0.88, 0.045, 0.022);
      if (busy(0.25)) {
        const duck = near(look, 48, 0.78);
        pen.ball(duck, 0.6, -0.44, 0.045, 0.03);
        pen.ball(duck, 0.565, -0.485, 0.026);
        pen.facet(near(look, 20, 0.55), [0.545, -0.49], [0.51, -0.48], [0.545, -0.47]);
      }
      if (busy(0.7)) for (const [x, y, r] of [[0.4, -0.58, 0.03], [0.46, -0.68, 0.02], [0.3, -0.7, 0.036]]) pen.stroke(withAlpha(look.pale, 0.9), 0.01, (c) => c.arc(x, y, r, 0, TAU));
    },
  },
  { // Where the wool lives
    row: 0, x: 4.45, w: 1.3, paper: 2, door: true,
    draw(place) {
      const { pen, look, paint, wood, cream, busy, yarn } = place;
      for (const [j, y] of [-0.52, -0.7].entries()) {
        pen.box(wood, 0.62, y, 0.58, 0.028, 0.006);
        for (let i = 0; i < 5; i++) if (busy(((i * 3 + j * 2) % 7) / 8)) woolBall(pen, 0.69 + i * 0.11, y - 0.052, 0.052, yarn(i + j * 3), i);
      }
      // A rocking chair that still swings
      pen.at(0.9, 0.07, 1, (p) => {
        p.arc(wood, 0.032, 0, -0.5, 0.52, 1.1, 2.05);
        for (const [a, b] of [[[-0.15, -0.26], [-0.18, -0.02]], [[0.14, -0.26], [0.17, -0.02]]] as const) p.line(wood, 0.03, a, b);
        cloth(p, paint(2), 7, light(look, paint(2), 0.4), cream, (c) => {
          c.moveTo(0.12, -0.28);
          c.lineTo(0.2, -0.66);
          c.quadraticCurveTo(0.27, -0.72, 0.29, -0.64);
          c.lineTo(0.2, -0.24);
          c.closePath();
        }, [0.1, -0.72, 0.3, -0.2], 0.07);
        p.box(wood, -0.19, -0.29, 0.38, 0.045, 0.015);
        p.limb(paint(1), [[-0.16, -0.32], [0, -0.335], [0.14, -0.32]], [0.03, 0.036, 0.03]);
        p.line(wood, 0.026, [-0.17, -0.42], [0.2, -0.44]);
        p.line(wood, 0.022, [-0.15, -0.42], [-0.15, -0.28]);
        for (const [s, r] of [[-1, 0.62], [1, 0.62]]) p.arc(withAlpha(look.pale, 0.8), 0.014, 0, -0.5, r, s < 0 ? 2.2 : 0.7, s < 0 ? 2.45 : 0.95);
      }, 0.1);
      if (busy(0.3)) {
        // A pullover that never ends
        pen.box(yarn(0), 0.1, -0.7, 0.3, 0.28, 0.04);
        for (const s of [-1, 1]) pen.limb(yarn(0), [[0.25 + s * 0.12, -0.66], [0.25 + s * 0.22, -0.5]], [0.05, 0.045]);
        for (const y of [-0.64, -0.56, -0.48]) pen.line(light(look, yarn(0), 0.6), 0.022, [0.11, y], [0.39, y]);
        pen.line(wood, 0.02, [0.04, -0.72], [0.46, -0.72]);
      }
      // The basket; the kitten sits in it
      for (const [i, x] of [0.31, 0.4, 0.5].entries()) woolBall(pen, x, -0.14, 0.07, yarn(i + 2), i * 2);
    },
  },
  { // The children's room
    row: 0, x: 5.75, w: 1.45, paper: 1, door: true,
    draw(place) {
      const { pen, look, paint, wood, cream, busy, person } = place;
      windowAt(place, 0.4, -0.78, 0.3, 0.28, false, paint(2));
      pen.box(wood, 0.92, -0.535, 0.5, 0.03, 0.008);
      if (busy(0.5)) {
        for (const [x, y, k] of [[1.02, -0.26, 0], [1.12, -0.26, 1], [1.07, -0.355, 2]]) pen.box(paint(k), x, y, 0.095, 0.095, 0.01);
        pen.box(wood, 0.96, -0.165, 0.34, 0.2, 0.01);
        for (const x of [1.04, 1.21]) pen.disc(look.pale, x, -0.07, 0.018);
      }
      // The rocking horse
      pen.at(0.62, 0.06, 1, (p) => {
        const horse = lerpColor(cream, paint(1), 0.2);
        p.arc(paint(0), 0.034, 0, -0.62, 0.62, 1.1, 2.05);
        for (const [a, b] of [[[-0.13, -0.22], [-0.2, -0.03]], [[0.13, -0.22], [0.2, -0.03]]] as const) p.limb(horse, [a, b], [0.035, 0.026]);
        p.limb(paint(3), [[0.18, -0.3], [0.29, -0.28], [0.29, -0.12]], [0.03, 0.035, 0.01]);
        p.blob(horse, [[-0.18, -0.2], [-0.2, -0.36], [0, -0.33], [0.2, -0.36], [0.2, -0.2], [0, -0.16]]);
        p.limb(paint(3), [[-0.09, -0.36], [-0.15, -0.52], [-0.24, -0.6]], [0.03, 0.045, 0.02]);
        p.limb(horse, [[-0.14, -0.3], [-0.22, -0.5], [-0.24, -0.54], [-0.35, -0.46]], [0.085, 0.07, 0.066, 0.045]);
        p.poly(horse, [[-0.24, -0.58], [-0.2, -0.67], [-0.17, -0.58]]);
        p.disc(look.ink, -0.27, -0.52, 0.013);
        p.blob(paint(2), [[-0.08, -0.37], [0.08, -0.37], [0.08, -0.26], [-0.08, -0.26]]);
      }, -0.05);
      person(1.03, 0.1, 0.6, 3, { hip: [0, -0.09], neck: [0, -0.4], hands: [[-0.2, -0.66], [0.2, -0.64]], feet: [[-0.26, 0], [0.26, 0]], legs: [1, -1], face: 0, mood: 'laugh' }, { child: true, legs: 'shorts', style: 7 });
      if (busy(0.7)) for (let i = 0; i < 4; i++) pen.box(paint(i), 0.12 + (i % 2) * 0.012, -0.05 - i * 0.088, 0.09, 0.09, 0.01);
    },
  },
  { // The living room
    row: 1, x: 0, w: 1.6, paper: 6, door: true,
    draw(place) {
      const { pen, look, paint, wood, cream, metal, busy } = place;
      // The chimney
      const stone = lerpColor(cream, paint(3), 0.25);
      pen.box(stone, 0.1, -0.9, 0.32, 0.38);
      pen.box(stone, 0.06, -0.48, 0.42, 0.5);
      for (const [x, y] of [[0.08, -0.4], [0.39, -0.33], [0.08, -0.2], [0.39, -0.12]]) pen.flat(deep(look, stone, 0.16), x, y, 0.07, 0.06, 0.01);
      pen.box(look.ink, 0.16, -0.3, 0.22, 0.32, [0.1, 0.1, 0, 0]);
      for (const [x, h, k] of [[0.22, 0.13, 20], [0.27, 0.2, 38], [0.32, 0.12, 20]]) pen.limb(near(look, k, 0.66), [[x, -0.01], [x + 0.012, -h * 0.5], [x, -h]], [0.032, 0.03, 0.004], 0);
      pen.box(wood, 0.02, -0.52, 0.5, 0.045, 0.01);
      if (busy(0.4)) picture(place, 1.0, -0.8, 0.34, 0.24, 1);
      if (busy(0.6)) picture(place, 0.66, -0.76, 0.24, 0.26, 2);
      if (busy(0.3)) pen.ball(paint(2), 1.0, 0.09, 0.46, 0.045);
      // The sofa
      const [base, mark] = [paint(0), light(look, paint(0), 0.55)];
      for (const x of [0.68, 1.3]) pen.box(wood, x, -0.04, 0.04, 0.1);
      cloth(pen, base, 3, mark, paint(1), (c) => c.roundRect(0.64, -0.46, 0.74, 0.4, [0.09, 0.09, 0, 0]), [0.62, -0.48, 1.4, 0], 0.12);
      cloth(pen, base, 3, mark, paint(1), (c) => c.roundRect(0.68, -0.21, 0.66, 0.18, 0.03), [0.62, -0.21, 1.4, 0], 0.12);
      for (const x of [0.56, 1.32]) cloth(pen, deep(look, base, 0.1), 3, mark, paint(1), (c) => c.roundRect(x, -0.3, 0.14, 0.29, [0.07, 0.07, 0.02, 0.02]), [x, -0.3, x + 0.14, 0], 0.12);
      if (busy(0.2)) pen.poly(paint(3), [[0.72, -0.2], [0.75, -0.38], [0.9, -0.36], [0.88, -0.2]]);
      if (busy(0.5)) {
        pen.line(metal, 0.018, [1.5, 0.05], [1.5, -0.56]);
        pen.ball(metal, 1.5, 0.05, 0.07, 0.02);
        pen.disc(withAlpha(place.glow, 0.3), 1.5, -0.6, 0.2);
        pen.poly(paint(2), [[1.44, -0.72], [1.55, -0.72], [1.59, -0.54], [1.4, -0.54]]);
      }
    },
  },
  { // The first stairs
    row: 1, x: 1.6, w: 1.15, paper: 0, door: true,
    draw(place) {
      const { pen, look, paint, cream, busy } = place;
      if (busy(0.4)) {
        // The clock without figures
        pen.ball(cream, 0.2, -0.66, 0.095);
        pen.line(look.ink, 0.016, [0.2, -0.66], [0.2, -0.725]);
        pen.line(look.ink, 0.016, [0.2, -0.66], [0.24, -0.64]);
      }
      if (busy(0.6)) picture(place, 0.44, -0.84, 0.17, 0.2, 2);
      stairs(place, 0.18, 0.9, 1);
      if (busy(0.7)) plant(place, 1.0, 0.04, 0.3, 2, 2);
      if (busy(0.5)) pen.ball(paint(3), 0.65, 0.1, 0.34, 0.035);
    },
  },
  { // The piano
    row: 1, x: 2.75, w: 1.6, paper: 4, door: true,
    draw(place) {
      const { pen, look, paint, wood, cream, busy, person } = place;
      const black = distinct(place.paint(0), [lerpColor(look.ink, look.pale, 0.08), look.ink], 40);
      if (busy(0.4)) picture(place, 0.12, -0.8, 0.22, 0.26, 2);
      if (busy(0.6)) picture(place, 0.5, -0.84, 0.3, 0.2, 0);
      lampAt(place, 1.3, -0.74, paint(2), 0.11);
      if (busy(0.3)) pen.ball(paint(1), 0.75, 0.09, 0.62, 0.05);
      // A grand piano seen from the side
      pen.line(light(look, black, 0.25), 0.014, [0.34, -0.46], [0.24, -0.68]);
      for (const x of [0.3, 0.98]) {
        pen.limb(black, [[x, -0.3], [x, 0.03]], [0.042, 0.024]);
        pen.ball(place.metal, x, 0.05, 0.022);
      }
      pen.box(black, 0.14, -0.46, 0.92, 0.17, [0.08, 0.02, 0.02, 0.05]);
      pen.line(light(look, black, 0.45), 0.016, [0.2, -0.34], [0.94, -0.34]);
      pen.box(black, 0.9, -0.38, 0.24, 0.06, 0.01);
      pen.box(cream, 0.98, -0.4, 0.16, 0.026, 0.004, 0.01);
      pen.poly(cream, [[0.86, -0.46], [0.8, -0.62], [0.83, -0.62], [0.9, -0.46]]);
      for (const [x, y] of [[0.63, -0.68], [0.72, -0.76], [0.56, -0.8]]) if (busy(0.35)) {
        pen.disc(look.ink, x, y, 0.024, 0.018, -0.3);
        pen.line(look.ink, 0.011, [x + 0.022, y], [x + 0.022, y - 0.085], [x + 0.055, y - 0.065]);
      }
      pen.box(paint(3), 1.24, -0.27, 0.22, 0.055, 0.02);
      for (const x of [1.28, 1.41]) pen.line(wood, 0.024, [x, -0.21], [x + (x < 1.35 ? -0.02 : 0.02), 0.07]);
      person(1.36, 0.07, 0.76, 4, { ...SIT_LEFT, mood: 'shut' }, { legs: 'trousers' });
    },
  },
  { // The kitchen
    row: 1, x: 4.35, w: 1.65, paper: 7, door: true,
    draw(place) {
      const { pen, look, paint, wood, cream, metal, busy, person } = place;
      pen.box(wood, 0.1, -0.555, 0.58, 0.03, 0.008);
      for (const x of [0.14, 0.6]) pen.line(wood, 0.018, [x, -0.53], [x, -0.46]);
      if (busy(0.4)) for (const [i, x] of [0.15, 0.62].entries()) {
        pen.box(paint(i + 1), x - 0.035, -0.635, 0.07, 0.08, 0.02);
        pen.box(cream, x - 0.03, -0.655, 0.06, 0.022, 0.006, 0.01);
      }
      if (busy(0.5)) for (const [i, x] of [0.2, 0.32, 0.44].entries()) {
        pen.line(metal, 0.012, [x, -0.52], [x, -0.47]);
        pen.ball(paint(i), x, -0.42, 0.05);
      }
      // Counter and stove
      pen.box(paint(0), 0.78, -0.36, 0.8, 0.38, 0.015);
      cloth(pen, light(look, paint(1), 0.2), 5, paint(1), cream, (c) => c.rect(1.18, -0.3, 0.36, 0.26), [1.18, -0.3, 1.54, -0.04], 0.09);
      pen.box(look.ink, 0.84, -0.26, 0.26, 0.17, 0.02);
      pen.disc(near(look, 32, 0.6), 0.97, -0.15, 0.08, 0.035);
      pen.box(cream, 0.75, -0.385, 0.86, 0.045, 0.012);
      lampAt(place, 1.28, -0.7, paint(3), 0.14);
      // Spaghetti, or is it wool?
      pen.box(metal, 0.98, -0.52, 0.24, 0.14, [0.01, 0.01, 0.05, 0.05]);
      pen.line(metal, 0.02, [0.94, -0.47], [1.26, -0.47]);
      if (busy(0.2)) for (const k of [0, 1, 2]) pen.curve(near(look, 45, 0.8), 0.018, [[1.03 + k * 0.05, -0.52], [1.0 + k * 0.05, -0.6], [1.06 + k * 0.05, -0.62], [1.04 + k * 0.05, -0.54]]);
      person(0.8, 0.09, 0.74, 5, { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.16, -0.62], [0.27, -0.82]], feet: [[-0.07, 0], [0.09, 0]], face: 1, mood: 'open' }, { hat: 'baker', hatColor: cream, legs: 'trousers' }, {
        held: [null, (p) => {
          p.line(wood, 0.024, [-0.05, -0.04], [0.09, 0.1]);
          for (const k of [0, 1, 2]) p.curve(near(look, 45, 0.8), 0.02, [[0.07 + k * 0.02, 0.07], [0.05 + k * 0.03, 0.15], [0.08 + k * 0.025, 0.24]]);
        }],
      });
      if (busy(0.6)) pen.limb(near(look, 34, 0.62), [[1.46, -0.42], [1.55, -0.43]], [0.032, 0.03]);
    },
  },
  { // The laundry
    row: 1, x: 6, w: 1.2, paper: 1, door: true,
    draw(place) {
      const { pen, look, paint, wood, cream, metal, busy } = place;
      pen.box(cream, 0.08, -0.42, 0.42, 0.46, 0.03);
      pen.box(light(look, paint(1), 0.3), 0.1, -0.4, 0.38, 0.07, 0.01, 0.01);
      for (const x of [0.36, 0.42]) pen.disc(paint(0), x, -0.365, 0.016);
      pen.ball(metal, 0.29, -0.15, 0.145);
      pen.ball(near(look, 205, 0.6), 0.29, -0.15, 0.11);
      pen.clip((c) => c.arc(0.29, -0.15, 0.11, 0, TAU), () => {
        for (const [i, a] of [0.3, 1.7, 3.2, 4.6].entries()) pen.disc(paint(i), ...polar(0.07, a, 0.29, -0.14), 0.06, 0.035, a);
        pen.arc(look.pale, 0.018, 0.29, -0.15, 0.085, 3.4, 4.4);
      });
      pen.curve(wood, 0.014, [[0, -0.76], [0.6, -0.72], [1.2, -0.76]]);
      const socks = [0.1, 0.24, 0.4].filter((_, i) => busy(i / 4));
      for (const [i, x] of socks.entries()) {
        pen.limb(paint(i), [[x, -0.72], [x, -0.6], [x + 0.05, -0.57]], [0.032, 0.03, 0.028]);
        pen.line(cream, 0.014, [x - 0.03, -0.69], [x + 0.03, -0.69]);
      }
      if (busy(0.45)) pen.poly(paint(3), [[0.99, -0.74], [1.13, -0.74], [1.17, -0.62], [1.12, -0.6], [1.11, -0.46], [1.0, -0.46], [1.0, -0.6], [0.95, -0.62]]);
      // The basket; the kitten sits in it
      for (const [i, x] of [0.66, 0.78, 0.9].entries()) pen.ball(paint(i + 1), x, -0.24, 0.09, 0.06, i);
    },
  },
  { // The cellar
    row: 2, x: 0, w: 1.2, paper: 5, door: true,
    draw(place) {
      const { pen, look, paint, wood, metal, cream, busy } = place;
      for (const [y, k] of [[-0.8, 0], [-0.73, 2]]) {
        pen.line(deep(look, paint(k), 0.6), 0.062, [0, y], [1.2, y]);
        pen.line(paint(k), 0.042, [0, y], [1.2, y]);
        for (const x of [0.3, 0.86]) pen.box(metal, x, y - 0.035, 0.035, 0.07, 0.008);
      }
      pen.line(deep(look, paint(2), 0.6), 0.062, [0.23, -0.73], [0.23, -0.5]);
      pen.line(paint(2), 0.042, [0.23, -0.73], [0.23, -0.5]);
      // A stove that does its best
      pen.box(paint(1), 0.08, -0.52, 0.3, 0.52, [0.1, 0.1, 0.02, 0.02]);
      for (const x of [0.12, 0.31]) pen.line(metal, 0.028, [x, 0], [x, 0.05]);
      for (const x of [0.17, 0.29]) pen.ball(cream, x, -0.4, 0.034);
      pen.line(look.ink, 0.012, [0.17, -0.4], [0.185, -0.42]);
      pen.line(look.ink, 0.012, [0.29, -0.4], [0.275, -0.42]);
      pen.box(look.ink, 0.13, -0.3, 0.2, 0.13, [0.02, 0.02, 0.07, 0.07]);
      pen.disc(near(look, 30, 0.66), 0.23, -0.2, 0.06, 0.03);
      for (const [j, y] of [-0.36, -0.56].entries()) {
        pen.box(wood, 0.56, y, 0.56, 0.026, 0.006);
        for (let i = 0; i < 5; i++) if (busy(((i * 2 + j) % 6) / 7)) {
          pen.box(paint(i + j), 0.59 + i * 0.105, y - 0.095, 0.075, 0.095, 0.018);
          pen.box(cream, 0.585 + i * 0.105, y - 0.115, 0.085, 0.024, 0.006, 0.01);
        }
      }
    },
  },
  { // The dining room
    row: 2, x: 1.2, w: 1.55, paper: 3, door: true,
    draw(place) {
      const { pen, look, paint, wood, cream, busy } = place;
      if (busy(0.4)) picture(place, 0.16, -0.78, 0.3, 0.26, 0);
      if (busy(0.6)) picture(place, 1.16, -0.76, 0.24, 0.28, 1);
      lampAt(place, 0.82, -0.72, paint(1), 0.16);
      const chair = (x: number, s: number) => {
        pen.line(wood, 0.034, [x - s * 0.12, 0.06], [x - s * 0.15, -0.5]);
        pen.line(wood, 0.03, [x + s * 0.1, 0.06], [x + s * 0.1, -0.2]);
        for (const y of [-0.46, -0.36]) pen.line(wood, 0.026, [x - s * 0.145, y], [x - s * 0.14 + s * 0.02, y + 0.03]);
        pen.box(paint(2), x - 0.14, -0.24, 0.28, 0.05, 0.02);
      };
      chair(0.32, 1);
      chair(1.42, -1);
      for (const x of [0.6, 1.1]) pen.line(wood, 0.04, [x, -0.3], [x, 0.05]);
      const linen = (c: Ctx) => {
        c.moveTo(0.48, -0.36);
        c.lineTo(1.24, -0.36);
        c.lineTo(1.28, -0.12);
        for (let i = 1; i <= 8; i++) c.quadraticCurveTo(1.28 - (i - 0.5) * 0.105, i % 2 ? -0.07 : -0.1, 1.28 - i * 0.105, -0.12);
        c.closePath();
      };
      cloth(pen, cream, 7, paint(0), paint(0), linen, [0.42, -0.36, 1.3, -0.04], 0.11);
      if (busy(0.3)) for (const x of [0.62, 1.16]) {
        pen.ball(cream, x, -0.365, 0.07, 0.018);
        pen.box(withAlpha(near(look, 200, 0.75), 0.8), x + (x < 0.8 ? 0.08 : -0.13), -0.45, 0.045, 0.09, 0.012);
      }
    },
  },
  { // The hall
    row: 2, x: 2.75, w: 1.15, paper: 2, door: true,
    draw(place) {
      const { pen, look, paint, wood, metal, busy, person, yarn } = place;
      // Coats, hats and umbrellas
      pen.line(wood, 0.03, [0.2, 0.06], [0.2, -0.78]);
      pen.box(wood, 0.08, -0.76, 0.34, 0.03, 0.01);
      if (busy(0.2)) pen.blob(paint(0), [[0.12, -0.72], [0.02, -0.4], [0.04, -0.16], [0.24, -0.16], [0.24, -0.6]]);
      if (busy(0.4)) pen.blob(paint(1), [[0.34, -0.72], [0.24, -0.5], [0.25, -0.24], [0.42, -0.26], [0.42, -0.6]]);
      if (busy(0.6)) {
        pen.ball(paint(3), 0.16, -0.77, 0.12, 0.026);
        pen.ball(paint(3), 0.16, -0.8, 0.07, 0.05);
      }
      if (busy(0.5)) picture(place, 0.78, -0.74, 0.26, 0.3, 2);
      person(0.52, 0.08, 0.76, 0, { hip: [-0.02, -0.45], neck: [0.05, -0.76], hands: [[-0.2, -0.46], [0.23, -0.45]], feet: [[-0.17, -0.03], [0.13, 0]], face: 1, mood: 'smile' }, GRANNY(look), {
        held: [(p) => {
          p.box(yarn(0), -0.1, 0, 0.13, 0.26, 0.02);
          for (const y of [0.06, 0.12, 0.18]) p.line(light(look, yarn(0), 0.55), 0.016, [-0.09, y], [0.02, y]);
          for (const s of [-1, 1]) p.line(metal, 0.014, [-0.04 - s * 0.1, -0.09], [-0.04 + s * 0.08, 0.04]);
        }, null],
      });
    },
  },
  { // The second stairs
    row: 2, x: 3.9, w: 1.1, paper: 6, door: true,
    draw(place) {
      const { pen, paint, busy } = place;
      if (busy(0.5)) picture(place, 0.12, -0.8, 0.24, 0.2, 1);
      stairs(place, 0.16, 0.86, 2);
      if (busy(0.4)) for (const [x, k] of [[0.72, 0], [0.86, 3]]) {
        pen.limb(paint(k), [[x, -0.22], [x, 0.02], [x + 0.07, 0.03]], [0.04, 0.036, 0.034]);
      }
    },
  },
  { // The winter garden
    row: 2, x: 5, w: 2.2, paper: 8, door: false,
    draw(place) {
      const { pen, look, paint, cream, wood, metal, busy, person } = place;
      const sky = look.night ? lerpColor(look.ink, near(look, 215, 0.35), 0.7) : lerpColor(look.pale, near(look, 200, 0.75), 0.42);
      pen.box(sky, 0.1, -0.84, 2.0, 0.72, 0.01);
      pen.clip((c) => c.rect(0.1, -0.84, 2.0, 0.72), () => {
        for (const [x, r] of [[0.3, 0.3], [0.9, 0.4], [1.5, 0.34], [2.0, 0.3]]) pen.disc(toned(look, near(look, 125, 0.5), look.night ? 0.3 : 0.62), x, 0, r * 1.3, r);
        if (look.night) for (let i = 0; i < 12; i++) pen.disc(look.pale, 0.16 + i * 0.17, -0.76 + ((i * 5) % 7) * 0.05, 0.008);
      });
      for (const x of [0.1, 0.5, 0.9, 1.3, 1.7, 2.1]) pen.line(cream, 0.026, [x, -0.84], [x, -0.12]);
      for (const y of [-0.84, -0.48, -0.12]) pen.line(cream, 0.026, [0.1, y], [2.1, y]);
      // A trellis for beans and threads
      for (const x of [0.5, 0.62, 0.74, 0.86]) pen.line(wood, 0.018, [x, 0.04], [x, -0.62]);
      for (const y of [-0.16, -0.34, -0.52]) pen.line(wood, 0.018, [0.46, y], [0.9, y]);
      for (const [x, y, a] of [[0.5, -0.24, 0.5], [0.62, -0.42, -0.5], [0.76, -0.24, 0.6], [0.86, -0.46, -0.4], [0.7, -0.6, 0.3]]) if (busy(0.3)) pen.ball(near(look, 125, 0.45), x, y, 0.055, 0.036, a);
      plant(place, 0.2, 0.05, 0.62, 0, 0);
      plant(place, 1.3, 0.04, 0.78, 1, 1);
      if (busy(0.4)) plant(place, 2.05, 0.05, 0.56, 2, 2);
      if (busy(0.6)) {
        pen.line(metal, 0.012, [1.62, -0.9], [1.62, -0.72]);
        for (const [dx, l] of [[-0.1, 0.24], [-0.03, 0.3], [0.05, 0.26], [0.1, 0.18]]) pen.limb(near(look, 110, 0.5), [[1.62 + dx * 0.5, -0.68], [1.62 + dx * 1.3, -0.68 + l * 0.5], [1.62 + dx * 1.2, -0.68 + l]], [0.025, 0.024, 0.006]);
        pen.box(paint(3), 1.53, -0.74, 0.18, 0.09, [0.01, 0.01, 0.06, 0.06]);
      }
      person(1.68, 0.07, 0.74, 6, { hip: [0, -0.46], neck: [-0.04, -0.78], hands: [[-0.24, -0.55], [-0.27, -0.58]], feet: [[-0.09, 0], [0.09, 0]], face: -1, mood: 'smile' }, { hat: 'straw', legs: 'trousers' }, {
        held: [null, (p) => {
          p.poly(paint(0), [[-0.09, 0.02], [0.04, 0.02], [0.05, 0.16], [-0.08, 0.16]]);
          p.line(paint(0), 0.03, [-0.07, 0.12], [-0.2, 0.0]);
          for (const k of [0, 1, 2]) p.line(near(look, 205, 0.65), 0.014, [-0.22 - k * 0.025, 0.02 + k * 0.01], [-0.25 - k * 0.03, 0.12]);
        }],
      });
    },
  },
];
const GRANNY = (look: Look): Partial<Wear> => ({ hair: lerpColor(look.ink, look.pale, 0.84), style: 2, legs: 'skirt', sleeve: 0.95, build: 1.15, child: false, hat: 'none' });

/** Baskets and a boot in front of kittens that sit in them */
function fronts(pen: Pen, look: Look, wood: string, paint: (k: number) => string, busy: (share: number) => boolean) {
  const basket = (row: number, x: number, w: number, h: number, color: string) => pen.at(x, floorOf(row), 1, (p) => {
    const trace = (c: Ctx) => {
      c.moveTo(-w / 2, -h);
      c.lineTo(w / 2, -h);
      c.lineTo(w * 0.42, 0.07);
      c.lineTo(-w * 0.42, 0.07);
      c.closePath();
    };
    p.form(color, trace);
    p.clip(trace, () => {
      for (let j = 0; j < 6; j++) for (let i = 0; i < 9; i++) if ((i + j) % 2) p.flat(deep(look, color, 0.28), -w / 2 + (i * w) / 9, -h + j * 0.045, w / 9, 0.045);
    });
    p.box(light(look, color, 0.25), -w / 2 - 0.02, -h - 0.02, w + 0.04, 0.045, 0.02);
  });
  basket(0, 4.86, 0.4, 0.13, near(look, 34, 0.56));
  basket(1, 6.78, 0.42, 0.2, paint(4));
  if (busy(0.2)) {
    pen.box(wood, 0.68, floorOf(2) - 0.2, 0.4, 0.27, 0.01);
    for (const y of [-0.13, -0.04]) pen.line(deep(look, wood, 0.35), 0.012, [0.69, floorOf(2) + y], [1.07, floorOf(2) + y]);
  }
  // The soup tureen
  pen.at(2.1, floorOf(2) - 0.36, 1, (p) => {
    p.ball(paint(5), 0, 0, 0.12, 0.022);
    p.form(light(look, paint(5), 0.62), (c) => {
      c.moveTo(-0.17, -0.13);
      c.lineTo(0.17, -0.13);
      c.quadraticCurveTo(0.17, 0, 0.07, 0);
      c.lineTo(-0.07, 0);
      c.quadraticCurveTo(-0.17, 0, -0.17, -0.13);
    });
    for (const s of [-1, 1]) p.stroke(paint(5), 0.018, (c) => c.arc(s * 0.18, -0.085, 0.032, 0, TAU));
    for (const k of [-0.09, 0, 0.09]) p.disc(paint(5), k, -0.075, 0.022);
    p.box(paint(5), -0.185, -0.145, 0.37, 0.03, 0.012, 0.012);
  });
}

// scheme-mode: semantic — foregrounds for wool, furniture and tinted walls, pale tones for the cut through the house
export const kittenYarnHouse: PatternGenerator = {
  name: 'kitten-yarn-house',
  displayName: 'Kitten Yarn House',
  description:
    'A house cut open and wrapped in wool: every thread runs from its ball through the bath, round the piano and up the stairs to a kitten who looks innocent, and the grandmother follows the wrong one.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const thread = 0.044 * getParam(options, paramDefs, 'threadWidth');
    const tangle = getParam(options, paramDefs, 'tangle');
    const full = getParam(options, paramDefs, 'rooms');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.35, 74);
    const [slideX, slideY, firstHue, firstPaper] = rolls(forkRand(rand), 4);
    const blockAt = forkPlaces(rand);
    const peopleAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const high = STOREY * 3;
    const [offX, offY] = [-slideX * WIDE, -Math.floor(slideY * 3) * STOREY - 0.62];

    const wools = [...brights.map((color) => within(look, color, night ? 0.56 : 0.4, night ? 0.85 : 0.66)), pale, lerpColor(ink, pale, night ? 0.4 : 0.1), ...brights.map((color) => light(look, color, 0.5))];
    const goods = brights.map((color) => within(look, color, night ? 0.36 : 0.44, night ? 0.6 : 0.7));
    const furs = fursOf(look);
    const cream = lerpColor(pale, near(look, 44, 0.9), single ? 0 : 0.1);
    const wood = lerpColor(near(look, 28, 0.42), ink, single ? 0 : 0.1);
    const metal = lerpColor(ink, pale, 0.62);
    const glow = near(look, 48, 0.9);
    const slab = night ? lerpColor(pale, ink, 0.12) : pale;

    const strands = ROUTES.map((route, i) => {
      const { row, x, y, size, pose, mirror } = GUILTY[i];
      const [px, py] = PAWS[pose];
      return lay(route, [x + (mirror ? -1 : 1) * px * size, floorOf(row) + y + py * size], tangle, i);
    });
    const crossings = meet(strands);

    interface Block {
      row: number;
      col: number;
      x: number;
      y: number;
      own: number[];
    }
    const blocks: Block[] = [];
    for (let row = Math.floor((-halfY - offY) / high); row * high + offY < halfY; row++) {
      const shift = offX + wrap(row, 4) * 3.1;
      for (let col = Math.floor((-halfX - shift) / WIDE) - 1; col * WIDE + shift < halfX; col++) blocks.push({ row, col, x: col * WIDE + shift, y: row * high + offY, own: rolls(blockAt(row, col), 4) });
    }
    const wool = ({ own }: Block, k: number): Wool => {
      const n = Math.min(8, wools.length);
      return { color: wools[(k * (n % 3 ? 3 : 1) + Math.floor(own[0] * n)) % n], style: wrap(k * 3 + Math.floor(own[1] * 4), 4) };
    };
    const paintOf = ({ row, col }: Block, room: number) => (k: number) => goods[wrap(room * 2 + row + col * 3 + k + Math.floor(firstHue * 9), goods.length)];
    const seen = (x: number, w: number) => x < halfX && x + w > -halfX;
    /** Runs a drawing for each block, from its own corner */
    const everyBlock = (draw: (p: Pen, block: Block) => void) => {
      for (const block of blocks) pen.at(block.x, block.y, 1, (p) => draw(p, block));
    };

    // Walls and floors
    everyBlock((p, block) => {
      ROOMS.forEach(({ row, x, w, paper }, i) => {
        if (!seen(block.x + x, w)) return;
        const hue = goods[wrap(i * 2 + 3 + block.row + block.col + Math.floor(firstHue * 9), goods.length)];
        const wall = toned(look, hue, night ? 0.2 : 0.78);
        const kind = wrap(paper + Math.floor(firstPaper * 8) + block.col, 8);
        const top = row * STOREY;
        const area = [x, top, x + w, top + WALL] as const;
        p.flat(wall, x, top, w, WALL);
        p.clip((c) => c.rect(x, top, w, WALL), () => ornament(p, kind, toned(look, hue, night ? 0.27 : 0.88), toned(look, hue, night ? 0.33 : 0.7), area, kind === 5 ? 0.13 : 0.17));
        p.flat(toned(look, hue, night ? 0.36 : 0.92), x, top + WALL - 0.06, w, 0.06);
        p.flat(deep(look, wall, 0.4), x, top + WALL - 0.066, w, 0.01);
        const ground = lerpColor(i % 3 === 2 ? toned(look, goods[(i + 1) % goods.length], night ? 0.36 : 0.62) : wood, pale, night ? 0.1 : 0.34);
        p.flat(ground, x, top + WALL, w, FLOOR);
        for (let k = 0; k * 0.15 < w; k++) p.line(deep(look, ground, 0.28), 0.009, [x + k * 0.15, top + WALL], [x + k * 0.15 + (k * 0.15 - w / 2) * 0.1, top + WALL + FLOOR]);
        p.flat(deep(look, ground, 0.5), x, top + WALL - 0.004, w, 0.012);
        for (const [holeRow, from, to] of HOLES) if (holeRow === row && from >= x && from < x + w) p.poly(deep(look, wall, 0.55), [[from + 0.05, top + WALL + 0.055], [to - 0.05, top + WALL + 0.055], [to, top + WALL + FLOOR], [from, top + WALL + FLOOR]]);
      });
      // The cut through floors and walls
      for (let row = 0; row < 3; row++) {
        const y = row * STOREY + WALL + FLOOR;
        const holes = HOLES.filter(([holeRow]) => holeRow === row);
        let from = 0;
        for (const [, a, b] of [...holes, [row, WIDE, WIDE] as const]) {
          p.box(slab, from - 0.003, y, a - from + 0.006, STOREY - WALL - FLOOR);
          from = b;
        }
      }
      for (const { row, x, w, door } of ROOMS) {
        const top = row * STOREY;
        const jamb = deep(look, slab, 0.28);
        if (door) p.box(jamb, x + w - 0.028, top + WALL - 0.6, 0.056, 0.62 + FLOOR * 0.55, 0);
        p.box(slab, x + w - 0.036, top - 0.002, 0.072, door ? WALL - 0.58 : WALL + FLOOR, 0);
      }
    });

    const yarns = (behind: boolean) => {
      if (!behind) everyBlock((p) => p.at(0.012, 0.026, 1, (q) => {
        ctx.lineCap = 'butt';
        for (const strand of strands) for (const [from, to] of runs(strand, false)) {
          ctx.strokeStyle = withAlpha(ink, night ? 0.42 : 0.24);
          ctx.lineWidth = thread * 1.2;
          ctx.beginPath();
          for (const [x, y, s] of strand.spots) if (s >= from && s <= to) ctx.lineTo(x, y);
          q.ctx.stroke();
        }
      }));
      everyBlock((p, block) => strands.forEach((strand, i) => {
        for (const [from, to] of runs(strand, behind)) drawYarn(p, strand, wool(block, i), thread, from, to);
      }));
      if (!behind) everyBlock((p, block) => {
        for (const { strand, shift, along } of crossings) {
          const owner = shift ? blocks.find((other) => other.row === block.row && other.col === block.col + shift) : block;
          if (owner) p.at(shift * WIDE, 0, 1, (q) => drawYarn(q, strands[strand], wool(owner, strand), thread, along - thread * 1.9, along + thread * 1.9));
        }
      });
    };
    yarns(true);

    // Furniture, people, and kittens under the threads
    const busy = (share: number) => share < full;
    const grannyPose: Pose = { hip: [-0.02, -0.45], neck: [0.05, -0.76], hands: [[-0.2, -0.46], [0.23, -0.45]], feet: [[-0.17, -0.03], [0.13, 0]], face: 1 };
    const wearFor = ({ row, col }: Block, k: number, behind: string) => wearOf(look, peopleAt(row, col, k), behind, goods.map((color) => light(look, color, night ? 0.3 : 0.05)));
    everyBlock((p, block) => {
      ROOMS.forEach(({ row, x, w, draw }, i) => {
        if (!seen(block.x + x - 0.1, w + 0.2)) return;
        const paint = paintOf(block, i);
        const wall = toned(look, goods[wrap(i * 2 + 3 + block.row + block.col + Math.floor(firstHue * 9), goods.length)], night ? 0.2 : 0.78);
        p.at(x, floorOf(row), 1, (place) => draw({
          pen: place,
          look,
          w,
          paint,
          wood,
          metal,
          cream,
          glow,
          busy,
          yarn: (k) => wool(block, k).color,
          person: (px, py, size, k, pose, dress, extra) => place.at(px, py, size, (q) => drawPerson(q, { ...wearFor(block, k, wall), ...dress }, pose, extra), 0, false, 0.02),
        }));
      });
      for (const cat of IDLE) if (cat.under && busy(cat.share)) drawKitten(p, furs, cat, Math.floor(block.own[2] * furs.length));
    });
    yarns(false);

    everyBlock((p, block) => {
      const dye = Math.floor(block.own[2] * furs.length);
      ROUTES.forEach(({ ball, ways: [[row, x, y]] }, i) => woolBall(p, x, floorOf(row) + y - ball * 0.3, ball, wool(block, i).color, block.own[3] * TAU));
      for (const cat of [...GUILTY, ...IDLE.filter(({ share, under }) => !under && busy(share))]) if (seen(block.x + cat.x - 0.4, 0.8)) drawKitten(p, furs, cat, dye);
      fronts(p, look, wood, paintOf(block, 0), busy);
      // Her hand on the wrong thread
      p.at(2.75 + 0.52, floorOf(2) + 0.08, 0.76, (q) => drawPerson(q, { ...wearFor(block, 0, toned(look, goods[wrap(12 * 2 + 3 + block.row + block.col + Math.floor(firstHue * 9), goods.length)], night ? 0.2 : 0.78)), ...GRANNY(look) }, { ...grannyPose, hands: [[0.12, -0.5], [0.23, -0.45]] }, { armsOnly: true }), 0, false, 0.02);
    });
    ctx.restore();
  },
};
