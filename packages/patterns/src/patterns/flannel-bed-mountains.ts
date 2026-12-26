import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'checkSize', label: 'Check Size', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'hills', label: 'Hills (gentle to steep)', min: 0.7, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'climbers', label: 'Climbers', min: 0.25, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── A blanket is a landscape: a ridge from the shoulder to the feet, and the cloth that falls from it ─────────

/** Places on the ridge: how far along the bed, and how high */
type Ridge = readonly Dot[];
const EDGE = 0.17;
const HEM = 0.4;

class Land {
  readonly from: number;
  readonly to: number;
  constructor(
    readonly pen: Pen,
    readonly ridge: Ridge,
    readonly steep: number,
  ) {
    this.from = ridge[0][0];
    this.to = ridge[ridge.length - 1][0];
  }
  height(u: number): number {
    const { ridge } = this;
    let i = 1;
    while (i < ridge.length - 1 && ridge[i][0] < u) i++;
    const [a, b] = [ridge[i - 1], ridge[i]];
    const t = Math.max(0, Math.min(1, (u - a[0]) / (b[0] - a[0])));
    return mix(a[1], b[1], (1 - Math.cos(t * Math.PI)) / 2 * 0.72 + t * 0.28) * this.steep;
  }
  /** Where a place of the cloth lies, `d` below the ridge along the cloth */
  at(u: number, d: number): Dot {
    const top = -this.height(u);
    const wall = -top / 0.95;
    const flat = EDGE / 0.55;
    const x = u + 0.022 * Math.sin(d * 8 + u * 6) * Math.min(1, d * 4);
    const y = d < wall ? top + d * 0.95 : d < wall + flat ? (d - wall) * 0.55 : EDGE + (d - wall - flat);
    return [x, y];
  }
  /** Slope of the ridge */
  slope(u: number): number {
    const [a, b] = [this.at(u - 0.03, 0), this.at(u + 0.03, 0)];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  }
  outline(c: Ctx) {
    const steps = 44;
    for (let i = 0; i <= steps; i++) {
      const [x, y] = this.at(mix(this.from, this.to, i / steps), 0);
      if (i) c.lineTo(x, y);
      else c.moveTo(x, y);
    }
    for (let i = 24; i >= 0; i--) c.lineTo(mix(this.from, this.to, i / 24), HEM + (i % 2 ? 0.018 : 0));
    c.closePath();
  }
}

/** Stripes of a sett: where in the repeat, how wide, which colour (0 to 2, 3 is pale, 4 is ink) and how strong */
type Stripe = readonly [number, number, number, number];
const SETTS: readonly (readonly Stripe[])[] = [
  [[0.25, 0.5, 1, 0.62]],
  [[0.2, 0.36, 1, 0.6], [0.2, 0.05, 3, 0.8], [0.7, 0.06, 2, 0.9]],
  [[0.12, 0.2, 1, 0.55], [0.4, 0.2, 1, 0.55], [0.76, 0.05, 3, 0.9], [0.84, 0.05, 3, 0.9]],
  [[0.3, 0.5, 4, 0.34], [0.3, 0.12, 1, 0.8], [0.82, 0.05, 3, 0.85]],
  [[0.15, 0.08, 3, 0.85], [0.35, 0.22, 2, 0.6], [0.55, 0.08, 3, 0.85], [0.86, 0.04, 1, 0.9]],
  [[0.5, 0.62, 1, 0.42], [0.5, 0.34, 1, 0.5], [0.5, 0.08, 2, 0.9]],
  [[0.1, 0.07, 1, 0.9], [0.24, 0.07, 3, 0.85], [0.38, 0.07, 1, 0.9], [0.75, 0.26, 4, 0.3]],
  [[0.22, 0.42, 3, 0.62], [0.72, 0.14, 1, 0.75], [0.72, 0.03, 4, 0.8]],
  [[0.3, 0.3, 2, 0.6], [0.46, 0.04, 4, 0.75], [0.14, 0.04, 4, 0.75], [0.8, 0.08, 1, 0.9]],
  [[0.25, 0.5, 4, 0.3], [0.02, 0.04, 3, 0.9], [0.48, 0.04, 3, 0.9]],
];

function drawBlanket(land: Land, sett: readonly Stripe[], base: string, dyes: readonly string[], check: number, hem: string) {
  const { pen } = land;
  const { ctx, look, pixel } = pen;
  const outline = (c: Ctx) => land.outline(c);
  pen.form(base, outline);
  const depth = 0.75 * land.steep + EDGE / 0.55 + 0.26;
  pen.clip(outline, () => {
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    const stripe = (color: number, strong: number, w: number) => {
      ctx.strokeStyle = withAlpha([dyes[0], dyes[1], dyes[2], look.pale, look.ink][color], strong);
      ctx.lineWidth = Math.max(w * check, 0.8 / pixel);
    };
    for (const [at, w, color, strong] of sett) {
      stripe(color, strong, w);
      ctx.beginPath();
      for (let k = Math.floor(land.from / check) - 1; k * check < land.to; k++) {
        const u = (k + at) * check;
        for (let i = 0; i <= 14; i++) {
          const spot = land.at(u, (i / 14) * depth);
          if (i) ctx.lineTo(...spot);
          else ctx.moveTo(...spot);
        }
      }
      ctx.stroke();
      ctx.beginPath();
      for (let k = 0; k * check < depth; k++) {
        const d = (k + at) * check;
        for (let i = 0; i <= 40; i++) {
          const spot = land.at(mix(land.from - 0.03, land.to + 0.03, i / 40), d);
          if (i) ctx.lineTo(...spot);
          else ctx.moveTo(...spot);
        }
      }
      ctx.stroke();
    }
    // The light comes from the left, so every hill has a dark side
    const dark = withAlpha(look.ink, look.night ? 0.36 : 0.27);
    const bright = withAlpha(look.pale, look.night ? 0.14 : 0.2);
    const { ridge } = land;
    for (let i = 1; i < ridge.length - 1; i++) {
      const [u, h] = ridge[i];
      const [before, after] = [ridge[i - 1], ridge[i + 1]];
      if (h <= before[1] || h <= after[1]) continue;
      const spine = (t: number): Dot => land.at(u + 0.05 * Math.sin(t * 5 + i) + 0.07 * t, t * (h * land.steep + 0.2));
      const side = (v: number) => Array.from({ length: 9 }, (_, k): Dot => land.at(mix(v, u, k / 8), 0));
      const right = [...Array.from({ length: 8 }, (_, k) => spine(k / 7)), land.at(mix(u, after[0], 0.62), h * land.steep * 0.7 + 0.2), ...side(after[0])];
      pen.poly(dark, right, 0);
      const left = [...Array.from({ length: 6 }, (_, k) => spine(k / 9)), land.at(mix(u, before[0], 0.5), h * land.steep * 0.4 + 0.05), ...side(mix(u, before[0], 0.72))];
      pen.poly(bright, left, 0);
    }
    // Folds run down from the ridge and hang over the edge
    ridge.slice(1, -1).forEach(([u, h], i) => {
      for (const s of [-1, 1]) {
        const line = [0.05, 0.35, 0.7, 1].map((t): Dot => land.at(u + s * (0.05 + t * 0.16), t * (h * land.steep * 0.8 + 0.1)));
        pen.limb(dark, line, [0.003, 0.014, 0.01, 0.002], 0);
        if ((i + s) % 2) pen.limb(bright, line.map(([x, y]): Dot => [x - 0.018, y]), [0.002, 0.01, 0.008, 0.002], 0);
      }
    });
    for (let u = land.from + 0.09; u < land.to; u += 0.19) pen.limb(dark, [[u, EDGE + 0.02], [u + 0.012, HEM + 0.02]], [0.003, 0.022], 0);
    pen.flat(bright, land.from - 0.1, EDGE - 0.012, land.to - land.from + 0.2, 0.014);
    pen.flat(hem, land.from - 0.1, HEM - 0.045, land.to - land.from + 0.2, 0.09);
    pen.flat(deep(look, hem, 0.35), land.from - 0.1, HEM - 0.047, land.to - land.from + 0.2, 0.009);
  });
}

// ── Those who live and climb on it ─────────

const STANCES = {
  climb: { hip: [-0.05, -0.42], neck: [0.07, -0.72], hands: [[0.32, -0.62], [0.28, -0.9]], feet: [[-0.2, -0.02], [0.18, -0.2]], face: 1 },
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.16, -0.5], [0.16, -0.5]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -1.02], [0.2, -1.04]], feet: [[-0.1, 0], [0.1, 0]], face: 0, mood: 'laugh' },
  hike: { hip: [0, -0.45], neck: [0.05, -0.76], hands: [[-0.14, -0.5], [0.24, -0.52]], feet: [[-0.2, -0.03], [0.16, 0]], face: 1 },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.32, -0.92]], feet: [[-0.1, 0], [0.08, 0]], face: 1, mood: 'open' },
  sit: { hip: [0, -0.06], neck: [-0.03, -0.38], hands: [[0.2, -0.26], [0.24, -0.2]], feet: [[0.34, -0.02], [0.38, 0]], legs: [-1, -1], face: 1 },
  fall: { hip: [0, -0.4], neck: [0.16, -0.66], hands: [[0.02, -1.0], [0.42, -0.94]], feet: [[-0.3, -0.24], [-0.16, -0.04]], face: 1, mood: 'open' },
  hush: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[-0.14, -0.52], [0.14, -0.82]], feet: [[-0.1, 0], [0.12, 0]], face: 1, mood: 'puff' },
} satisfies Record<string, Pose>;

interface Range {
  land: Land;
  pen: Pen;
  look: Look;
  paints: readonly string[];
  /** Draws a small person who stands on the cloth */
  climber: (u: number, d: number, stance: keyof typeof STANCES, k: number, mirror?: boolean, extra?: Extras) => void;
  /** Whether the next group has come today */
  busy: (share: number) => boolean;
  wool: string;
}
const TALL = 0.19;
const rope = ({ pen, land, look }: Range, places: readonly (readonly [number, number])[]) => {
  const tone = lerpColor(near(look, 46, 0.8), look.pale, 0.3);
  const line = places.flatMap(([u, d], i): Dot[] => {
    const [x, y] = land.at(u, d);
    const here: Dot = [x, y - TALL * 0.5];
    if (i === places.length - 1) return [here];
    const [nx, ny] = land.at(...places[i + 1]);
    return [here, [(x + nx) / 2, (y + ny) / 2 - TALL * 0.32]];
  });
  pen.curve(look.ink, 0.017, line);
  pen.curve(tone, 0.009, line);
};
function flag({ pen, land, look, paints }: Range, u: number, d: number, k: number) {
  const [x, y] = land.at(u, d);
  pen.line(look.ink, 0.011, [x, y], [x, y - 0.25]);
  pen.blob(paints[k % paints.length], [[x + 0.004, y - 0.25], [x + 0.07, y - 0.265], [x + 0.14, y - 0.235], [x + 0.13, y - 0.18], [x + 0.06, y - 0.185], [x + 0.004, y - 0.165]], 0.01);
}
function sheep({ pen, land, look, wool }: Range, u: number, d: number, size: number, mirror = false, scared = false) {
  const [x, y] = land.at(u, d);
  pen.at(x, y, size, (p) => {
    const face = lerpColor(look.ink, look.pale, 0.2);
    for (const k of [-0.3, -0.12, 0.2, 0.36]) p.limb(face, [[k, -0.4], [k + (scared ? k * 0.5 : 0), 0]], [0.055, 0.05]);
    p.form(wool, (c) => {
      for (let i = 0; i < 10; i++) c.arc(Math.cos((i / 10) * TAU) * 0.42, -0.58 + Math.sin((i / 10) * TAU) * 0.24, 0.17, (i / 10) * TAU - 1.3, (i / 10) * TAU + 1.3);
      c.closePath();
    });
    p.arc(lerpColor(wool, look.ink, 0.3), 0.05, -0.1, -0.6, 0.13, 0.4, 3.6);
    const [hx, hy] = scared ? [0.6, -0.92] : [0.68, -0.36];
    p.blob(face, [[hx - 0.16, hy - 0.16], [hx + 0.06, hy - 0.2], [hx + 0.24, hy + 0.06], [hx + 0.12, hy + 0.18], [hx - 0.08, hy + 0.1]]);
    p.disc(face, hx - 0.18, hy - 0.08, 0.13, 0.06, -0.5);
    p.disc(look.pale, hx + 0.03, hy - 0.05, 0.035);
    if (!scared) for (const k of [0, 1, 2]) p.curve(near(look, 8, 0.5), 0.045, [[0.8 + k * 0.08, 0], [0.84 + k * 0.06, -0.14], [0.76 + k * 0.1, -0.22]]);
  }, scared ? -0.12 : land.slope(u) * 0.4, mirror, 0.06);
}
function hut(range: Range, u: number, k: number) {
  const { pen, land, look, paints } = range;
  const [x, y] = land.at(u, 0.03);
  pen.at(x, y, 1, (p) => {
    const wood = lerpColor(near(look, 24, 0.4), look.ink, 0.12);
    for (const s of [-1, 1]) p.line(look.ink, 0.013, [s * 0.09, -0.02], [s * 0.1, 0.05]);
    p.box(wood, -0.12, -0.15, 0.24, 0.16);
    for (const t of [-0.11, -0.07, -0.03]) p.line(deep(look, wood, 0.4), 0.007, [-0.115, t], [0.115, t]);
    p.box(near(look, 48, 0.84), 0.025, -0.115, 0.055, 0.055, 0, 0.009);
    p.box(near(look, 48, 0.84), -0.085, -0.115, 0.055, 0.055, 0, 0.009);
    p.box(lerpColor(look.ink, look.pale, 0.5), 0.055, -0.3, 0.035, 0.09, 0, 0.01);
    p.poly(paints[k % paints.length], [[-0.17, -0.14], [0, -0.27], [0.17, -0.14]]);
    for (const [dx, dy, r] of [[0.085, -0.34, 0.022], [0.12, -0.39, 0.03], [0.17, -0.46, 0.038]]) p.disc(withAlpha(look.pale, 0.75), dx, dy, r);
  }, 0, false, 0.014);
}
function tent({ pen, land, look, paints }: Range, u: number, d: number, k: number, turn = 0) {
  const [x, y] = land.at(u, d);
  pen.at(x, y, 1, (p) => {
    const cloth = paints[k % paints.length];
    p.poly(deep(look, cloth, 0.3), [[-0.02, -0.17], [0.12, -0.16], [0.18, 0.01], [0.09, 0.01]]);
    p.poly(cloth, [[-0.13, 0.01], [-0.02, -0.17], [0.09, 0.01]]);
    p.poly(near(look, 46, 0.86), [[-0.055, 0.005], [-0.02, -0.11], [0.02, 0.005]], 0.008);
  }, turn, false, 0.014);
}

// ── Sleepers ─────────

interface Sleeper {
  skin: string;
  hair: string;
  /** Nightcap, a mask over the eyes, or curlers */
  cap: 'none' | 'cap' | 'mask' | 'curlers';
  style: number;
  color: string;
}
/** A head on its side. The top of the head points away from the blanket. */
function drawSleeper(pen: Pen, { skin, hair, cap, style, color }: Sleeper, x: number, y: number, r: number, turn: number, mood: Mood = 'sleep') {
  pen.at(x, y, r, (p) => {
    drawHead(p, { skin, hair, style, hat: 'none', hatColor: color }, 0, mood);
    const { look } = p;
    if (cap === 'cap') {
      p.blob(color, [[-1.06, -0.36], [-0.8, -1.2], [-0.1, -1.72], [0.7, -2.0], [1.5, -1.62], [1.72, -1.0], [1.3, -1.2], [0.96, -0.9], [1.06, -0.36], [0, -0.56]]);
      for (const k of [0, 1]) p.curve(light(look, color, 0.55), 0.13, k ? [[-0.55, -1.35], [0.1, -1.18], [0.84, -1.24]] : [[0.0, -1.68], [0.4, -1.5], [0.9, -1.62]]);
      p.limb(light(look, color, 0.7), [[-1.04, -0.42], [0, -0.64], [1.04, -0.42]], [0.17, 0.17, 0.17]);
      p.ball(light(look, color, 0.7), 1.74, -0.84, 0.28);
    } else if (cap === 'mask') {
      p.line(color, 0.12, [-1.02, -0.12], [1.02, -0.12]);
      for (const s of [-1, 1]) p.ball(color, s * 0.38, 0, 0.36, 0.28);
      for (const s of [-1, 1]) p.arc(light(look, color, 0.75), 0.07, s * 0.38, -0.04, 0.17, 0.3, Math.PI - 0.3);
    } else if (cap === 'curlers') for (const [cx, cy, a] of [[-0.8, -0.78, -0.8], [-0.3, -1.12, -0.25], [0.3, -1.12, 0.25], [0.8, -0.78, 0.8]]) p.at(cx, cy, 1, (q) => {
      q.box(color, -0.26, -0.18, 0.52, 0.36, 0.14);
      for (const k of [-0.1, 0.1]) q.line(light(look, color, 0.6), 0.05, [k, -0.14], [k, 0.14]);
    }, a);
  }, turn, false, 0.06);
}
const breath = (pen: Pen, x: number, y: number) => {
  for (const [dx, dy, r] of [[0, 0, 0.02], [0.05, -0.06, 0.032], [0.12, -0.14, 0.045]]) pen.ball(withAlpha(pen.look.pale, 0.85), x + dx, y + dy, r * 1.25, r, 0, 0);
};

interface Bed {
  ridge: Ridge;
  heads: readonly { x: number; y: number; r: number; turn: number; cap?: Sleeper['cap']; mood?: Mood }[];
  /** What grows, stands and climbs on the blanket */
  life: (range: Range, sleeper: Sleeper) => void;
  /** Behind the blanket, in front of the pillow */
  before?: (range: Range, sleeper: Sleeper) => void;
}
/** One foot looks out at the end of the bed */
function drawFoot({ pen, look }: Range, skin: string, x: number, y: number) {
  pen.at(x, y, 1, (p) => {
    p.blob(skin, [[-0.1, 0.12], [-0.1, -0.1], [-0.075, -0.24], [0.02, -0.29], [0.1, -0.25], [0.12, -0.1], [0.1, 0.12]]);
    p.ball(skin, -0.055, -0.3, 0.058, 0.066);
    for (const [dx, dy, r] of [[0.025, -0.325, 0.036], [0.075, -0.305, 0.032], [0.115, -0.275, 0.028], [0.145, -0.235, 0.024]]) p.ball(skin, dx, dy, r);
    p.arc(deep(look, skin, 0.35), 0.01, 0.01, -0.12, 0.07, 0.4, 2.4);
  }, 0.1);
}

const BEDS: readonly Bed[] = [
  { // On her side: a hut stands on the hip, a rope team is on the shoulder
    ridge: [[0.4, 0.13], [0.72, 0.44], [1.02, 0.25], [1.36, 0.55], [1.75, 0.26], [2.05, 0.15], [2.2, 0.05]],
    heads: [{ x: 0.2, y: -0.2, r: 0.17, turn: -1.15 }],
    life: (range) => {
      hut(range, 1.37, 0);
      if (range.busy(0.3)) {
        rope(range, [[0.5, 0.05], [0.6, 0.05], [0.7, 0.02]]);
        range.climber(0.5, 0.05, 'climb', 0);
        range.climber(0.6, 0.05, 'climb', 1);
        range.climber(0.71, 0.02, 'wave', 2);
      }
      sheep(range, 1.03, 0.09, 0.13);
      if (range.busy(0.6)) sheep(range, 0.92, 0.22, 0.12, true);
      if (range.busy(0.5)) range.climber(1.58, 0.05, 'hike', 3, true);
      if (range.busy(0.8)) range.climber(1.74, 0.05, 'hike', 4, true);
    },
  },
  { // The knee is the famous wall
    ridge: [[0.4, 0.12], [0.68, 0.32], [0.98, 0.25], [1.42, 0.72], [1.72, 0.22], [2.0, 0.2], [2.2, 0.05]],
    heads: [{ x: 0.2, y: -0.2, r: 0.17, turn: -0.95, cap: 'cap' }],
    life: (range) => {
      const { land, pen, look, paints } = range;
      rope(range, [[1.06, 0.03], [1.16, 0.05], [1.27, 0.06], [1.4, 0.02]]);
      range.climber(1.06, 0.03, 'climb', 0);
      range.climber(1.16, 0.05, 'climb', 1);
      if (range.busy(0.4)) range.climber(1.27, 0.06, 'climb', 2);
      range.climber(1.4, 0.02, 'wave', 3);
      flag(range, 1.46, 0.02, 1);
      if (range.busy(0.5)) tent(range, 0.7, 0.06, 2);
      if (range.busy(0.7)) range.climber(0.84, 0.05, 'point', 4);
      if (range.busy(0.45)) {
        // The lazy take the cable car
        const [a, b] = [land.at(1.47, 0.04), land.at(2.02, 0)];
        const [ax, ay, bx, by] = [a[0] + 0.02, a[1] - 0.06, b[0], b[1] - 0.16];
        pen.line(look.ink, 0.012, b, [bx, by]);
        pen.line(look.ink, 0.009, [ax, ay], [bx, by]);
        const [cx, cy] = between([ax, ay], [bx, by], 0.55);
        pen.line(look.ink, 0.01, [cx, cy], [cx, cy + 0.06]);
        pen.box(paints[2 % paints.length], cx - 0.075, cy + 0.055, 0.15, 0.105, 0.03, 0.014);
        for (const s of [-1, 1]) pen.box(lerpColor(look.pale, near(look, 205, 0.7), 0.3), cx + s * 0.034 - 0.026, cy + 0.073, 0.052, 0.042, 0.01, 0.008);
      }
    },
  },
  { // The big belly, and the toe with its famous view
    ridge: [[0.4, 0.13], [0.62, 0.3], [1.1, 0.64], [1.55, 0.26], [1.86, 0.22], [2.09, 0.12]],
    heads: [{ x: 0.2, y: -0.2, r: 0.18, turn: -1.0 }],
    before: (range, { skin }) => drawFoot(range, skin, 2.06, 0.0),
    life: (range) => {
      const { pen, look, land } = range;
      const [x, y] = [2.0, -0.345];
      const wood = near(look, 28, 0.5);
      pen.box(wood, x - 0.12, y, 0.21, 0.022, 0.005, 0.012);
      for (const dx of [-0.11, -0.04, 0.03, 0.08]) pen.line(wood, 0.012, [x + dx, y], [x + dx, y - 0.075]);
      pen.line(wood, 0.013, [x - 0.115, y - 0.075], [x + 0.085, y - 0.075]);
      const visitor = (dx: number, k: number, stance: keyof typeof STANCES) => {
        const [u0, y0] = land.at(1.5, 0);
        pen.ctx.save();
        pen.ctx.translate(x + dx - u0, y - y0);
        range.climber(1.5, 0, stance, k);
        pen.ctx.restore();
      };
      visitor(-0.05, 5, 'point');
      if (range.busy(0.6)) visitor(0.04, 6, 'stand');
      const path = [[0.62, 0.3], [0.86, 0.34], [1.12, 0.36], [0.98, 0.26], [0.84, 0.2], [1.02, 0.14], [1.1, 0.02]].map(([u, d]) => land.at(u, d));
      const steps = sampleLimb(path, [1], 5);
      for (const [px, py] of steps) pen.disc(look.pale, px, py, 0.011, 0.008);
      range.climber(0.88, 0.33, 'hike', 0);
      if (range.busy(0.4)) range.climber(1.0, 0.27, 'hike', 1, true);
      if (range.busy(0.75)) range.climber(0.97, 0.16, 'hike', 2);
      flag(range, 1.12, 0.01, 0);
      if (range.busy(0.5)) sheep(range, 1.38, 0.1, 0.13, true);
      if (range.busy(0.8)) sheep(range, 1.56, 0.12, 0.11);
    },
  },
  { // Somebody turns over: an earthquake
    ridge: [[0.42, 0.14], [0.6, 0.5], [0.8, 0.3], [1.04, 0.66], [1.24, 0.36], [1.46, 0.56], [1.7, 0.24], [1.98, 0.28], [2.2, 0.05]],
    heads: [{ x: 0.19, y: -0.18, r: 0.17, turn: -1.5, mood: 'puff', cap: 'curlers' }],
    life: (range) => {
      const { pen, look, land } = range;
      for (const [u, s] of [[0.6, 1], [1.04, 1], [1.46, 1]] as const) for (const k of [0, 1]) {
        const [x, y] = land.at(u, 0);
        pen.arc(look.pale, 0.016, x, y + 0.08, 0.17 + k * 0.05, Math.PI * 1.25, Math.PI * 1.75 * s);
      }
      range.climber(1.22, 0.02, 'fall', 0);
      if (range.busy(0.35)) range.climber(0.86, 0.04, 'fall', 1, true);
      range.climber(1.62, 0.08, 'fall', 2);
      tent(range, 0.76, 0.16, 1, 0.5);
      sheep(range, 1.84, 0.06, 0.14, false, true);
      if (range.busy(0.6)) sheep(range, 1.36, 0.2, 0.12, true, true);
      for (const [u, d, a] of [[0.94, 0.3, 0.5], [1.52, 0.26, 2], [0.62, 0.24, 1.2]]) {
        const [x, y] = land.at(u, d);
        pen.at(x, y - 0.06, 1, (p) => p.box(near(look, 30, 0.5), -0.035, -0.02, 0.07, 0.04, 0.012, 0.01), a);
      }
    },
  },
  { // Two under one blanket, and a pass between them
    ridge: [[0.6, 0.12], [0.86, 0.46], [1.14, 0.22], [1.44, 0.52], [1.78, 0.24], [2.02, 0.17], [2.2, 0.05]],
    heads: [{ x: 0.17, y: -0.29, r: 0.155, turn: -0.95 }, { x: 0.43, y: -0.15, r: 0.155, turn: -0.75, cap: 'mask' }],
    life: (range) => {
      const { pen, look, land, paints } = range;
      const [x, y] = land.at(1.15, 0.14);
      pen.poly(paints[0], [[x - 0.17, y], [x + 0.14, y - 0.015], [x + 0.19, y + 0.05], [x - 0.14, y + 0.07]], 0.012);
      for (const k of [-0.06, 0.05]) pen.line(look.pale, 0.012, [x + k, y], [x + k + 0.03, y + 0.06]);
      range.climber(1.08, 0.17, 'sit', 0);
      range.climber(1.24, 0.16, 'sit', 1, true);
      hut(range, 0.87, 2);
      if (range.busy(0.4)) {
        rope(range, [[1.32, 0.05], [1.43, 0.02]]);
        range.climber(1.32, 0.05, 'climb', 2);
        range.climber(1.43, 0.02, 'wave', 3);
      }
      if (range.busy(0.6)) sheep(range, 1.68, 0.1, 0.13);
      if (range.busy(0.8)) sheep(range, 1.84, 0.12, 0.11, true);
    },
  },
  { // A child and a bear, with a camp in the lowlands
    ridge: [[0.6, 0.12], [0.84, 0.36], [1.1, 0.2], [1.38, 0.42], [1.66, 0.16], [1.95, 0.12], [2.2, 0.04]],
    heads: [{ x: 0.18, y: -0.26, r: 0.16, turn: -0.9 }],
    before: ({ pen, look }) => pen.at(0.46, -0.17, 0.14, (p) => {
      const fur = lerpColor(near(look, 28, 0.55), look.pale, 0.15);
      for (const s of [-1, 1]) {
        p.ball(fur, s * 0.74, -0.76, 0.36);
        p.disc(lerpColor(fur, look.pale, 0.5), s * 0.74, -0.74, 0.2);
      }
      p.ball(fur, 0, 0, 1, 0.94);
      p.ball(lerpColor(fur, look.pale, 0.6), 0, 0.34, 0.42, 0.34);
      p.ball(look.ink, 0, 0.2, 0.15, 0.11);
      for (const s of [-1, 1]) p.ball(look.ink, s * 0.4, -0.12, 0.1);
      p.arc(look.ink, 0.07, 0, 0.3, 0.16, 0.3, Math.PI - 0.3);
    }, 0.35, false, 0.07),
    life: (range) => {
      const { pen, look, land } = range;
      tent(range, 1.06, 0.14, 0);
      if (range.busy(0.4)) tent(range, 1.6, 0.14, 1);
      if (range.busy(0.7)) tent(range, 1.84, 0.12, 2);
      const [x, y] = land.at(1.3, 0.22);
      pen.disc(withAlpha(near(look, 46, 0.85), 0.35), x, y - 0.04, 0.12);
      pen.box(look.ink, x - 0.022, y - 0.075, 0.044, 0.075, 0.01, 0);
      pen.box(near(look, 46, 0.88), x - 0.015, y - 0.06, 0.03, 0.045, 0.006, 0);
      range.climber(1.2, 0.23, 'sit', 0);
      range.climber(1.42, 0.22, 'sit', 1, true);
      range.climber(0.84, 0.02, 'wave', 2);
      flag(range, 1.4, 0.01, 0);
      if (range.busy(0.5)) sheep(range, 1.74, 0.16, 0.12, true);
      if (range.busy(0.8)) range.climber(0.68, 0.06, 'climb', 3);
    },
  },
  { // The beard is a glacier with ski runs
    ridge: [[0.42, 0.14], [0.76, 0.5], [1.08, 0.36], [1.34, 0.44], [1.72, 0.2], [2.0, 0.24], [2.2, 0.05]],
    heads: [{ x: 0.2, y: -0.22, r: 0.17, turn: -0.9, cap: 'cap' }],
    life: (range) => {
      const { pen, look, land } = range;
      const snow = lerpColor(look.pale, look.ink, 0.06);
      const beard = [[0.44, 0.0], [0.58, -0.04], [0.76, 0.03], [0.9, 0.14], [0.98, 0.36], [0.88, 0.52], [0.76, 0.42], [0.66, 0.56], [0.58, 0.38], [0.44, 0.32]].map(([u, d]): Dot => {
        const [x, y] = land.at(u, Math.max(0, d));
        return [x, y + Math.min(0, d)];
      });
      pen.blob(snow, beard);
      for (const [u0, u1] of [[0.52, 0.6], [0.62, 0.72], [0.72, 0.84]]) pen.curve(lerpColor(snow, look.ink, 0.25), 0.011, [land.at(u0, 0.08), land.at(mix(u0, u1, 0.6), 0.2), land.at(u1, 0.4)]);
      const skis = (u: number, d: number, k: number) => {
        const [x, y] = land.at(u, d);
        for (const s of [0, 0.02]) pen.line(range.paints[k % range.paints.length], 0.013, [x - 0.08, y - 0.02 + s], [x + 0.1, y + 0.03 + s]);
        range.climber(u, d, 'hike', k);
      };
      skis(0.68, 0.16, 0);
      if (range.busy(0.4)) skis(0.84, 0.32, 1);
      if (range.busy(0.6)) skis(0.58, 0.3, 2);
      hut(range, 1.35, 1);
      if (range.busy(0.5)) {
        rope(range, [[1.0, 0.04], [1.12, 0.05], [1.22, 0.05]]);
        for (const [i, u] of [1.0, 1.12, 1.22].entries()) range.climber(u, 0.05, i ? 'climb' : 'point', 3 + i);
      }
      sheep(range, 1.62, 0.12, 0.13);
    },
  },
  { // The cat sleeps on top, so everybody goes on tiptoe
    ridge: [[0.4, 0.13], [0.7, 0.38], [1.0, 0.3], [1.36, 0.34], [1.72, 0.3], [2.02, 0.22], [2.2, 0.05]],
    heads: [{ x: 0.2, y: -0.2, r: 0.17, turn: -1.1, cap: 'mask' }],
    life: (range) => {
      const { pen, look, land } = range;
      const [x, y] = land.at(1.36, 0.03);
      const fur = lerpColor(near(look, 30, 0.6), look.pale, look.single ? 0 : 0.1);
      const mark = deep(look, fur, 0.35);
      pen.at(x, y, 0.92, (p) => {
        const body: Dot[] = [[-0.42, 0], [-0.44, -0.2], [-0.24, -0.38], [0.04, -0.4], [0.3, -0.28], [0.4, -0.08], [0.34, 0.02]];
        p.blob(fur, body);
        p.clip((c) => traceSmooth(c, body), () => {
          for (const k of [-0.32, -0.2, -0.08, 0.04]) p.limb(mark, [[k, -0.42], [k + 0.03, -0.28], [k, -0.18]], [0.024, 0.02, 0.003], 0);
          p.disc(withAlpha(look.ink, 0.15), 0.1, 0.02, 0.5, 0.12);
        });
        p.limb(fur, [[-0.4, -0.06], [-0.28, 0.02], [0, 0.03], [0.14, 0.0]], [0.05, 0.055, 0.05, 0.03]);
        p.at(0.26, -0.15, 0.17, (h) => {
          for (const s of [-1, 1]) {
            h.poly(fur, [[s * 0.95, -0.1], [s * 0.94, -1.16], [s * 0.2, -0.78]]);
            h.poly(lerpColor(fur, near(look, 355, 0.7), 0.6), [[s * 0.8, -0.42], [s * 0.82, -0.9], [s * 0.42, -0.74]], 0);
          }
          h.blob(fur, [[0, -0.86], [0.62, -0.74], [1.06, -0.1], [0.82, 0.6], [0, 0.8], [-0.82, 0.6], [-1.06, -0.1], [-0.62, -0.74]]);
          for (const k of [-0.26, 0, 0.26]) h.limb(mark, [[k * 1.2, -0.84], [k * 0.8, -0.44]], [0.09, 0.03], 0);
          h.disc(light(look, fur, 0.5), 0, 0.38, 0.42, 0.28);
          for (const s of [-1, 1]) h.arc(look.ink, 0.09, s * 0.42, -0.1, 0.2, 0.2, Math.PI - 0.2);
          h.ball(near(look, 355, 0.55), 0, 0.2, 0.09, 0.07);
          h.curve(look.ink, 0.06, [[-0.2, 0.38], [-0.1, 0.46], [0, 0.32], [0.1, 0.46], [0.2, 0.38]]);
        }, 0.2, false, 0.07);
      });
      range.climber(0.82, 0.05, 'hush', 0);
      if (range.busy(0.4)) range.climber(0.69, 0.02, 'hush', 1);
      if (range.busy(0.6)) range.climber(0.56, 0.05, 'hush', 2);
      range.climber(1.9, 0.03, 'hush', 3, true);
      if (range.busy(0.5)) sheep(range, 2.03, 0.1, 0.12, true);
      if (range.busy(0.8)) tent(range, 0.94, 0.26, 1);
    },
  },
];

/** A lamp is the moon of this country */
function lamp(pen: Pen, look: Look, x: number, y: number, kind: number, color: string, metal: string) {
  const glow = near(look, 47, 0.88);
  for (const [r, a] of [[0.46, 0.1], [0.34, 0.13], [0.25, 0.16]]) pen.disc(withAlpha(glow, a), x, y, r);
  if (kind === 0) {
    pen.stroke(metal, 0.022, (c) => {
      c.moveTo(x + 0.34, y + 0.9);
      c.lineTo(x + 0.34, y - 0.06);
      c.quadraticCurveTo(x + 0.34, y - 0.24, x + 0.14, y - 0.24);
      c.quadraticCurveTo(x, y - 0.24, x, y - 0.14);
    });
    pen.ball(lerpColor(glow, look.pale, 0.4), x, y, 0.155);
    for (const [dx, dy, r] of [[-0.05, -0.04, 0.03], [0.05, 0.03, 0.04], [-0.03, 0.07, 0.02]]) pen.disc(lerpColor(glow, look.ink, 0.14), x + dx, y + dy, r);
  } else if (kind === 1) {
    pen.line(metal, 0.022, [x, y], [x, y + 0.9]);
    pen.form(lerpColor(color, glow, 0.45), (c) => {
      c.moveTo(x - 0.11, y - 0.14);
      c.lineTo(x + 0.11, y - 0.14);
      c.lineTo(x + 0.21, y + 0.1);
      c.quadraticCurveTo(x, y + 0.15, x - 0.21, y + 0.1);
      c.closePath();
    });
    for (const k of [-0.09, 0, 0.09]) pen.line(lerpColor(color, look.ink, 0.12), 0.011, [x + k * 0.6, y - 0.13], [x + k * 1.6, y + 0.11]);
    pen.disc(glow, x, y + 0.15, 0.05, 0.03);
  } else {
    pen.line(metal, 0.012, [x, y - 0.7], [x, y - 0.12]);
    pen.ball(lerpColor(glow, look.pale, 0.55), x, y, 0.17, 0.135);
    for (const k of [0.35, 0.72]) pen.stroke(lerpColor(glow, look.ink, 0.2), 0.009, (c) => c.ellipse(x, y, 0.17 * k, 0.135, 0, 0, TAU));
    pen.box(metal, x - 0.04, y - 0.15, 0.08, 0.025, 0.006, 0.01);
  }
}

// scheme-mode: semantic — bg and foregrounds for the night, foregrounds for the setts, pale tones for pillows and lamps
export const flannelBedMountains: PatternGenerator = {
  name: 'flannel-bed-mountains',
  displayName: 'Flannel Bed Mountains',
  description:
    'Checked blankets are mountains, and the sleepers lie below them like giants: climbers rope up the knee, a hut stands on a hip, sheep graze on wool, somebody turns over, and a toe is a rare viewpoint.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const check = 0.2 * getParam(options, paramDefs, 'checkSize');
    const steep = getParam(options, paramDefs, 'hills');
    const crowd = getParam(options, paramDefs, 'climbers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.35, 72);
    const [slideX, slideY, firstBed, bedStep, firstHue, firstSett] = rolls(forkRand(rand), 6);
    const stride = pick([1, 3, 5, 7], bedStep);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.24, 1.24];
    const [offX, offY] = [(slideX - 0.5) * across, 0.35 + (slideY - 0.5) * 0.5];
    const reach = halfX + 0.1;
    const paints = brights.map((color) => within(look, color, night ? 0.5 : 0.42, 0.72));
    const strong = brights.map((color) => within(look, color, night ? 0.4 : 0.36, night ? 0.66 : 0.6));

    for (let row = Math.floor((-halfY - offY - 0.6) / down); row <= Math.ceil((halfY - offY + 1) / down); row++) {
      const ground = offY + row * down;
      const top = ground + HEM - down;
      const shift = offX + wrap(row, 2) * across * 0.5 + wrap(row, 3) * 0.23;
      const hue = brights[wrap(row + Math.floor(firstHue * 9), brights.length)];
      const sky = single ? lerpColor(ink, pale, night ? 0.1 : 0.12) : toned(look, lerpColor(hue, near(look, 230, 0.3), 0.4), night ? 0.16 : 0.2);
      const haze = lerpColor(sky, pale, 0.2);

      // Night with small crosses for stars, and far blankets in the haze
      pen.flat(sky, -reach, top - 0.02, reach * 2, down + 0.04);
      const step = 0.2;
      for (let j = 0; j < 4; j++) for (let i = Math.floor((-halfX - shift) / step) - 1; i * step + shift < halfX; i++) {
        const [x, y] = [shift + (i + (j % 2) * 0.5) * step, top + 0.09 + j * 0.16];
        for (const s of [0, 1]) pen.line(withAlpha(pale, 0.3), 0.01, [x - (s ? 0.016 : 0), y - (s ? 0 : 0.016)], [x + (s ? 0.016 : 0), y + (s ? 0 : 0.016)]);
      }
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across)];
      const cells = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        return { col, x: shift + col * across, own: rolls(cellAt(row, col), 9) };
      });
      const far = (x: number) => ground - 0.2 - 0.24 * steep * Math.abs(Math.sin(x * 1.9 + row * 2)) - 0.1 * Math.sin(x * 4.3 + row);
      const farLine = (dy: number) => Array.from({ length: Math.ceil(reach * 2 / 0.12) + 2 }, (_, i): Dot => [-reach + i * 0.12, far(-reach + i * 0.12) + dy]);
      for (const { x, own } of cells) lamp(pen, look, x + 0.02 + (own[0] - 0.5) * 0.3, top + 0.3, Math.floor(own[1] * 3), pick(paints, own[2]), lerpColor(ink, pale, 0.6));
      pen.form(haze, (c) => {
        farLine(0).forEach((point) => c.lineTo(...point));
        c.lineTo(reach, ground + 0.1);
        c.lineTo(-reach, ground + 0.1);
        c.closePath();
      }, 0.012);
      pen.clip((c) => {
        farLine(0).forEach((point) => c.lineTo(...point));
        c.lineTo(reach, ground + 0.1);
        c.lineTo(-reach, ground + 0.1);
        c.closePath();
      }, () => {
        const line = withAlpha(pale, 0.16);
        for (let k = 0; k < 5; k++) pen.curve(line, 0.035, farLine(0.05 + k * 0.11));
        for (let x = Math.floor(-reach / 0.11) * 0.11; x < reach; x += 0.11) pen.line(line, 0.035, [x, far(x)], [x + 0.03, ground + 0.1]);
      });

      // The mattress
      pen.flat(lerpColor(pale, ink, 0.14), -reach, ground - 0.02, reach * 2, 0.3);
      pen.flat(lerpColor(ink, near(look, 28, 0.4), 0.4), -reach, ground + 0.27, reach * 2, 0.14);
      for (let i = Math.floor((-halfX - shift) / 0.09) - 1; i * 0.09 + shift < halfX; i++) pen.flat(lerpColor(pale, paints[0], 0.4), shift + i * 0.09, ground + 0.06, 0.03, 0.21);
      pen.flat(lerpColor(pale, ink, 0.32), -reach, ground + 0.055, reach * 2, 0.012);

      for (const { col, x, own } of cells) {
        const serial = col + row * 3;
        const bed = BEDS[wrap(serial * stride + Math.floor(firstBed * BEDS.length), BEDS.length)];
        const order = wrap(serial * 2 + row + Math.floor(own[3] * 2), strong.length);
        const base = strong[order];
        const dyes = [1, 2, 3].map((k) => distinct(base, [strong[(order + k) % strong.length], pale, ink], 70));
        const sett = SETTS[wrap(serial * 3 + Math.floor(firstSett * SETTS.length), SETTS.length)];
        const mirror = own[4] < 0.5;
        pen.at(mirror ? x + across : x, ground, 1, (p) => {
          const land = new Land(p, bed.ridge, steep);
          // Pillows
          const slip = lerpColor(pale, paints[(order + 2) % paints.length], 0.14);
          const wide = bed.heads.length > 1 ? 0.24 : bed.ridge[0][0] > 0.5 ? 0.18 : 0;
          const pillow: Dot[] = [[-0.02, 0.05], [-0.1, -0.1], [-0.04, -0.36], [0.08, -0.4], [0.3 + wide, -0.33], [0.52 + wide, -0.3], [0.56 + wide, -0.06], [0.46 + wide, 0.08], [0.2, 0.05]];
          p.blob(slip, pillow);
          p.clip((c) => traceSmooth(c, pillow), () => {
            for (let k = 0; k < 9; k++) p.line(lerpColor(slip, paints[(order + 2) % paints.length], 0.3), 0.018, [-0.1 + k * 0.1, -0.5], [-0.04 + k * 0.1, 0.12]);
            p.disc(withAlpha(ink, 0.16), 0.36, 0.08, 0.5, 0.13);
          });
          const sleepers = bed.heads.map((head, k): Sleeper => {
            const wear = wearOf(look, crowdAt(row, col, 50 + k), slip, paints);
            const bearded = bed.ridge === BEDS[6].ridge;
            return {
              skin: wear.skin,
              hair: bearded ? lerpColor(ink, pale, 0.9) : wear.hair,
              style: bearded ? 6 : wear.style === 6 ? 0 : wear.style,
              cap: head.cap ?? pick(['none', 'cap', 'none', 'mask', 'curlers'] as const, own[5]),
              color: distinct(wear.hair, [paints[(order + 1 + k) % paints.length], ...paints], 80),
            };
          });
          const range: Range = {
            land,
            pen: p,
            look,
            paints: [paints[(order + 1) % paints.length], paints[(order + 3) % paints.length], paints[(order + 2) % paints.length]].map((color) => distinct(base, [light(look, color, 0.2), pale], 80)),
            wool: lerpColor(pale, near(look, 40, 0.8), single ? 0 : 0.08),
            busy: (share) => share < crowd,
            climber: (u, d, stance, k, turned = false, extra) => {
              const stream = crowdAt(row, col, k);
              const wear = wearOf(look, stream, base, paints.map((color) => light(look, color, 0.16)));
              const [hatRoll] = rolls(stream, 1);
              wear.hat = hatRoll < 0.45 ? 'helmet' : hatRoll < 0.75 ? 'bobble' : 'cap';
              const [px, py] = land.at(u, d);
              const pack = wear.trim;
              p.at(px, py, TALL, (q) => drawPerson(q, wear, STANCES[stance], {
                back: stance === 'climb' || stance === 'hike' || stance === 'point' ? (b) => b.box(pack, -0.17, 0.02, 0.13, 0.25, 0.05) : undefined,
                ...extra,
              }), stance === 'climb' ? land.slope(u) * 0.35 : 0, turned, 0.055);
            },
          };
          bed.heads.forEach(({ x: hx, y: hy, r, turn, mood }, k) => {
            drawSleeper(p, sleepers[k], hx, hy, r, turn, mood);
            if (!mood) breath(p, hx + r * 1.2, hy - r * 1.35);
          });
          bed.before?.(range, sleepers[0]);
          drawBlanket(land, sett, base, dyes, check, lerpColor(pale, base, 0.12));
          // The striped sheet is turned over the edge of the blanket, and a hand holds it
          const edge = [0, 0.1, 0.2, 0.3, 0.42, 0.56, 0.7].map((d): Dot => land.at(land.from, d)).filter(([, fy]) => fy < HEM - 0.02);
          const wave = (k: number, broad: number): Dot => [edge[k][0] + broad + 0.016 * Math.sin(k * 2.1), edge[k][1]];
          const linen = lerpColor(pale, strong[(order + 1) % strong.length], 0.1);
          const cuff: Dot[] = [...edge.map((_, k) => wave(k, -0.035)), [edge[0][0] + 0.02, HEM], [edge[0][0] + 0.14, HEM], ...edge.map((_, k) => wave(edge.length - 1 - k, 0.11 + 0.03 * ((edge.length - 1 - k) / edge.length)))];
          p.poly(linen, cuff);
          for (const t of [0.028, 0.065]) p.curve(strong[(order + 1) % strong.length], 0.014, [...edge.map((_, k) => wave(k, t)), [edge[0][0] + t + 0.03, HEM - 0.01]]);
          const [gx, gy] = land.at(land.from + 0.03, 0.05);
          drawHand(p, sleepers[sleepers.length - 1].skin, gx - 0.015, gy + 0.03, 0.05, 0.5, true);
          bed.life(range, sleepers[0]);
        }, 0, mirror);
      }
    }
    ctx.restore();
  },
};
