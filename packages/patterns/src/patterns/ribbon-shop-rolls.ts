import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'rollSize', label: 'Roll Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'patternPlay', label: 'Woven Patterns', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'shop', label: 'Customers and Tools', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Ribbons ─────────

interface Silk {
  base: string;
  a: string;
  b: string;
  /** The side that nobody is meant to see */
  back: string;
  weave: number;
}

/** Along the ribbon in ribbon widths, and across it from -1 to 1 */
type Place = (along: number, across: number) => Dot;
type Weave = (pen: Pen, at: Place, from: number, to: number, silk: Silk, wide: number) => void;

/** Calls for every repeat whose middle lies between the ends */
function repeat(from: number, to: number, step: number, draw: (u: number, i: number) => void) {
  for (let i = Math.ceil(from / step - 0.5); (i + 0.5) * step <= to; i++) draw((i + 0.5) * step, i);
}

const shape = (c: Ctx, at: Place, points: readonly Dot[]) => {
  points.forEach(([u, v], i) => (i ? c.lineTo(...at(u, v)) : c.moveTo(...at(u, v))));
  c.closePath();
};

function lane(pen: Pen, at: Place, from: number, to: number, across: number, width: number, color: string, wide: number) {
  pen.stroke(color, width * wide, (c) => {
    const n = Math.max(2, Math.ceil((to - from) * 2));
    for (let i = 0; i <= n; i++) c.lineTo(...at(mix(from, to, i / n), across));
  });
}

const spots = (pen: Pen, color: string, list: readonly Dot[], r: number) => pen.form(color, (c) => {
  for (const [x, y] of list) {
    c.moveTo(x + r, y);
    c.arc(x, y, r, 0, TAU);
  }
}, 0);

const WEAVES: readonly Weave[] = [
  (pen, at, from, to, s, w) => lane(pen, at, from, to, 0, 0.36, s.a, w),
  (pen, at, from, to, s, w) => {
    for (const v of [-0.62, 0.62]) lane(pen, at, from, to, v, 0.16, s.a, w);
    lane(pen, at, from, to, 0, 0.1, s.b, w);
  },
  (pen, at, from, to, s, w) => {
    const list: Dot[] = [];
    repeat(from, to, 0.62, (u, i) => list.push(at(u, i % 2 ? 0.36 : -0.36)));
    spots(pen, s.a, list, w * 0.15);
  },
  // Checks
  (pen, at, from, to, s) => pen.form(s.a, (c) => repeat(from, to, 0.5, (u, i) => {
    const v = wrap(i, 2) ? 0 : -0.84;
    shape(c, at, [[u - 0.25, v], [u + 0.25, v], [u + 0.25, v + 0.84], [u - 0.25, v + 0.84]]);
  }), 0),
  // Diamonds on a string
  (pen, at, from, to, s, w) => {
    lane(pen, at, from, to, 0, 0.06, s.b, w);
    pen.form(s.a, (c) => repeat(from, to, 0.9, (u) => shape(c, at, [[u - 0.36, 0], [u, -0.66], [u + 0.36, 0], [u, 0.66]])), 0);
    pen.form(s.b, (c) => repeat(from, to, 0.9, (u) => shape(c, at, [[u - 0.13, 0], [u, -0.25], [u + 0.13, 0], [u, 0.25]])), 0);
  },
  // Mountains
  (pen, at, from, to, s, w) => {
    pen.stroke(s.a, w * 0.15, (c) => repeat(from, to, 0.4, (u, i) => c.lineTo(...at(u, wrap(i, 2) ? 0.55 : -0.4))));
    lane(pen, at, from, to, 0.86, 0.1, s.b, w);
  },
  // Slanted stripes
  (pen, at, from, to, s) => {
    for (const [color, shift] of [[s.a, 0], [s.b, 0.36]] as const) pen.form(color, (c) => repeat(from + 0.3, to - 0.4, 0.9, (u) => {
      const x = u + shift;
      shape(c, at, [[x - 0.32, -0.94], [x - 0.12, -0.94], [x + 0.32, 0.94], [x + 0.12, 0.94]]);
    }), 0);
  },
  // Scallops
  (pen, at, from, to, s, w) => {
    pen.form(s.a, (c) => repeat(from, to, 0.56, (u) => shape(c, at, [[u - 0.27, -0.94], [u - 0.22, -0.4], [u, -0.12], [u + 0.22, -0.4], [u + 0.27, -0.94]])), 0);
    const list: Dot[] = [];
    repeat(from, to, 0.56, (u) => list.push(at(u + 0.0, 0.46)));
    spots(pen, s.b, list, w * 0.09);
  },
  // A wave and its peas
  (pen, at, from, to, s, w) => {
    pen.stroke(s.a, w * 0.13, (c) => {
      for (let u = from; u <= to; u += 0.14) c.lineTo(...at(u, Math.sin(u * 4) * 0.5));
    });
    const list: Dot[] = [];
    repeat(from, to, Math.PI / 4, (u) => list.push(at(u, Math.sin(u * 4) > 0 ? -0.4 : 0.4)));
    spots(pen, s.b, list, w * 0.1);
  },
  // Twigs
  (pen, at, from, to, s, w) => {
    lane(pen, at, from, to, 0, 0.07, s.b, w);
    pen.form(s.a, (c) => repeat(from, to, 0.44, (u, i) => {
      const m = wrap(i, 2) ? 1 : -1;
      shape(c, at, [[u - 0.1, m * 0.06], [u + 0.02, m * 0.62], [u + 0.28, m * 0.72], [u + 0.22, m * 0.26]]);
    }), 0);
  },
  // A ladder
  (pen, at, from, to, s, w) => {
    for (const v of [-0.6, 0.6]) lane(pen, at, from, to, v, 0.1, s.a, w);
    pen.form(s.b, (c) => repeat(from, to, 0.42, (u) => shape(c, at, [[u - 0.07, -0.6], [u + 0.07, -0.6], [u + 0.07, 0.6], [u - 0.07, 0.6]])), 0);
  },
  // Teeth from both sides
  (pen, at, from, to, s) => {
    pen.form(s.a, (c) => repeat(from, to, 0.6, (u) => shape(c, at, [[u - 0.3, -0.94], [u, 0.1], [u + 0.3, -0.94]])), 0);
    pen.form(s.b, (c) => repeat(from, to, 0.6, (u) => shape(c, at, [[u, 0.94], [u + 0.3, 0.14], [u + 0.56, 0.94]])), 0);
  },
  // Beads on the rim
  (pen, at, from, to, s, w) => {
    lane(pen, at, from, to, 0, 0.5, s.b, w);
    const list: Dot[] = [];
    repeat(from, to, 0.3, (u) => list.push(at(u, -0.74), at(u, 0.74)));
    spots(pen, s.a, list, w * 0.075);
  },
  // Flowers
  (pen, at, from, to, s, w) => {
    const [petals, eyes]: [Dot[], Dot[]] = [[], []];
    repeat(from, to, 0.95, (u) => {
      const middle = at(u, 0);
      eyes.push(middle);
      for (let k = 0; k < 5; k++) petals.push(polar(w * 0.19, (k / 5) * TAU, ...middle));
    });
    spots(pen, s.a, petals, w * 0.13);
    spots(pen, s.b, eyes, w * 0.11);
  },
  // Fish, all in the same direction
  (pen, at, from, to, s, w) => {
    pen.form(s.a, (c) => repeat(from, to, 1.05, (u) => shape(c, at, [[u + 0.4, 0], [u + 0.2, -0.42], [u - 0.06, -0.4], [u - 0.22, -0.06], [u - 0.4, -0.44], [u - 0.4, 0.44], [u - 0.22, 0.06], [u - 0.06, 0.4], [u + 0.2, 0.42]])), 0);
    const list: Dot[] = [];
    repeat(from, to, 1.05, (u) => list.push(at(u + 0.18, -0.08)));
    spots(pen, s.base, list, w * 0.05);
  },
  // Three colours in blocks
  (pen, at, from, to, s) => {
    pen.form(s.a, (c) => repeat(from, to, 1.2, (u) => shape(c, at, [[u - 0.2, -0.94], [u + 0.2, -0.94], [u + 0.2, 0.94], [u - 0.2, 0.94]])), 0);
    pen.form(s.b, (c) => repeat(from, to, 1.2, (u) => shape(c, at, [[u - 0.38, -0.94], [u - 0.28, -0.94], [u - 0.28, 0.94], [u - 0.38, 0.94]])), 0);
  },
];

/** A soft line through the points */
function glide(points: readonly Dot[]): Dot[] {
  const at = (i: number) => points[Math.max(0, Math.min(points.length - 1, i))];
  const line: Dot[] = [];
  for (let i = 0; i < points.length - 1; i++) for (let k = 0; k < 8; k++) {
    const t = k / 8;
    const soft = (n: 0 | 1) => {
      const [a, b, c, d] = [at(i - 1)[n], at(i)[n], at(i + 1)[n], at(i + 2)[n]];
      return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
    };
    line.push([soft(0), soft(1)]);
  }
  return [...line, points[points.length - 1]];
}

/** A ribbon along a line. Where it runs backwards, its other side shows. */
function ribbon(pen: Pen, silk: Silk, points: readonly Dot[], wide: number, line: string, twist = true) {
  const spine = glide(points);
  const far = [0];
  for (let i = 1; i < spine.length; i++) far.push(far[i - 1] + Math.hypot(spine[i][0] - spine[i - 1][0], spine[i][1] - spine[i - 1][1]) / wide);
  const heading = spine.map((_, i) => {
    const [a, b] = [spine[Math.max(0, i - 1)], spine[Math.min(spine.length - 1, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  const at: Place = (u, v) => {
    let i = 1;
    while (i < far.length - 1 && far[i] < u) i++;
    const t = Math.max(0, Math.min(1, (u - far[i - 1]) / (far[i] - far[i - 1] || 1)));
    const h = heading[i - 1] + Math.atan2(Math.sin(heading[i] - heading[i - 1]), Math.cos(heading[i] - heading[i - 1])) * t;
    const [x, y] = [mix(spine[i - 1][0], spine[i][0], t), mix(spine[i - 1][1], spine[i][1], t)];
    return [x - Math.sin(h) * v * wide * 0.5, y + Math.cos(h) * v * wide * 0.5];
  };
  const reverse = (i: number) => twist && Math.cos(heading[i]) < -0.15;
  let start = 0;
  for (let i = 1; i < spine.length; i++) {
    if (i < spine.length - 1 && reverse(i) === reverse(start)) continue;
    const [u0, u1] = [far[start], far[i]];
    const back = reverse(start);
    const n = Math.max(2, Math.ceil((u1 - u0) * 6));
    const rim = (v: number) => Array.from({ length: n + 1 }, (_, k) => at(mix(u0, u1, k / n), v));
    const [up, low] = [rim(-1), rim(1)];
    pen.line(line, 0.026, ...up);
    pen.line(line, 0.026, ...low);
    pen.facet(back ? silk.back : silk.base, ...up, ...low.reverse());
    if (!back && u1 - u0 > 0.3) WEAVES[silk.weave](pen, at, u0, u1, silk, wide);
    start = i;
  }
}

/** A roll from the side: the ribbon between two discs of card */
function rollSide(pen: Pen, silk: Silk, x: number, y: number, wide: number, high: number, card: string) {
  const at: Place = (u, v) => [x + v * wide * 0.5, y - high + u * wide];
  pen.box(silk.base, x - wide / 2, y - high, wide, high, 0.02, 0.026);
  pen.clip((c) => c.rect(x - wide / 2, y - high, wide, high), () => {
    WEAVES[silk.weave](pen, at, -0.5, high / wide + 0.6, silk, wide);
    pen.flat(withAlpha(pen.look.ink, 0.16), x - wide, y - high * 0.22, wide * 2, high * 0.3);
    pen.flat(withAlpha(pen.look.pale, 0.24), x - wide, y - high * 0.82, wide * 2, high * 0.12);
  });
  for (const m of [-1, 1]) pen.box(card, x + m * (wide / 2 + 0.014) - 0.016, y - high - 0.02, 0.032, high + 0.02, 0.012, 0.02);
}

/** A roll from its end */
function rollEnd(pen: Pen, silk: Silk, x: number, y: number, r: number, card: string, spin = 0) {
  pen.ball(silk.base, x, y - r, r, r, 0, 0.026);
  const turns = Math.max(3, Math.round(r * 18));
  const coil = Array.from({ length: turns * 20 + 1 }, (_, i) => polar(r * 0.3 + (i / (turns * 20)) * r * 0.66, spin + (i / 20) * TAU, x, y - r));
  pen.stroke(silk.a, r * 0.055, (c) => {
    for (const point of coil) c.lineTo(...point);
  });
  pen.ball(card, x, y - r, r * 0.28, r * 0.28, 0, 0.02);
  pen.disc(pen.look.ink, x, y - r, r * 0.12);
}

function bow(pen: Pen, silk: Silk, x: number, y: number, size: number, line: string) {
  pen.at(x, y, size, (p) => {
    for (const m of [-1, 1]) p.poly(silk.back, [[0, 0], [m * 0.36, 0.62], [m * 0.5, 0.5], [m * 0.62, 0.52], [m * 0.1, -0.02]], 0.07);
    for (const m of [-1, 1]) {
      const loop = (c: Ctx) => {
        c.moveTo(0, 0);
        c.bezierCurveTo(m * 0.2, -0.5, m * 0.9, -0.56, m * 0.82, 0);
        c.bezierCurveTo(m * 0.86, 0.36, m * 0.24, 0.34, 0, 0);
      };
      p.form(silk.base, loop, 0.07, line);
      p.form(silk.back, (c) => c.ellipse(m * 0.56, -0.04, 0.16, 0.2, m * 0.3, 0, TAU), 0.04);
    }
    p.box(silk.a, -0.12, -0.14, 0.24, 0.27, 0.07, 0.07);
  });
}

// ── The shop ─────────

interface Shop {
  look: Look;
  line: string;
  cream: string;
  wood: string;
  woodDark: string;
  gold: string;
  steel: string;
  red: string;
  fur: string;
  size: number;
}

const POSES = {
  cut: { hip: [0, -0.46], neck: [0.05, -0.77], hands: [[0.22, -0.64], [0.32, -0.58]], feet: [[-0.09, 0], [0.09, 0]] },
  wait: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.14, -0.6], [0.2, -0.62]], feet: [[-0.08, 0], [0.08, 0]], mood: 'smile' },
  stuck: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.28, -0.98], [0.28, -0.98]], feet: [[-0.1, 0], [0.1, 0]], face: 0, mood: 'open', arms: [-1, 1] },
  measure: { hip: [-0.03, -0.42], neck: [0.09, -0.7], hands: [[0.32, -0.56], [0.3, -0.5]], feet: [[-0.16, 0], [0.09, 0]], nod: 0.1 },
  climb: { hip: [0, -0.5], neck: [0.06, -0.81], hands: [[0.16, -0.72], [0.2, -1.12]], feet: [[0.12, -0.17], [0.06, 0]], nod: -0.3 },
  haul: { hip: [-0.14, -0.4], neck: [-0.24, -0.69], hands: [[0.12, -0.6], [0.14, -0.52]], feet: [[0.12, 0], [0.17, 0]], mood: 'puff' },
  tie: { hip: [0, -0.46], neck: [0, -0.77], hands: [[-0.12, -0.98], [0.12, -0.98]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'puff', arms: [-1, 1] },
  stand: { hip: [0, -0.46], neck: [0, -0.77], hands: [[-0.15, -0.46], [0.15, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'smile' },
  mother: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.88], [0.26, -0.66]], feet: [[-0.08, 0], [0.08, 0]], face: 0, mood: 'open', arms: [-1, -1] },
  chase: { hip: [0, -0.46], neck: [0.11, -0.75], hands: [[0.32, -0.76], [0.36, -0.66]], feet: [[-0.28, -0.16], [0.15, 0]], mood: 'laugh' },
  roll: { hip: [-0.05, -0.44], neck: [0.12, -0.7], hands: [[0.3, -0.66], [0.33, -0.52]], feet: [[-0.26, -0.02], [0.06, 0]], mood: 'puff' },
} satisfies Record<string, Pose>;

interface Counter {
  pen: Pen;
  shop: Shop;
  silk: (n: number) => Silk;
  here: (n: number) => boolean;
  person: (n: number, x: number, y: number, pose: Pose, extra?: Extras, mirror?: boolean, tall?: number) => void;
}

const SHELF = -1.12;

function scissors(pen: Pen, s: Shop) {
  for (const m of [-1, 1]) {
    pen.line(s.line, 0.06, [-0.02, m * 0.04], [0.2, -m * 0.05]);
    pen.line(s.steel, 0.034, [-0.02, m * 0.04], [0.2, -m * 0.05]);
    pen.stroke(s.red, 0.03, (c) => c.arc(-0.06, m * 0.06, 0.04, 0, TAU));
  }
}

function tape(pen: Pen, s: Shop, points: readonly Dot[]) {
  pen.curve(s.line, 0.085, points);
  pen.curve(s.gold, 0.055, points);
  const spine = sampleLimb(points, points.map(() => 1), 8);
  pen.stroke(s.line, 0.012, (c) => {
    for (let i = 1; i < spine.length - 1; i++) {
      const a = Math.atan2(spine[i + 1][1] - spine[i - 1][1], spine[i + 1][0] - spine[i - 1][0]);
      const [x, y] = [spine[i][0], spine[i][1]];
      c.moveTo(x - Math.sin(a) * 0.026, y + Math.cos(a) * 0.026);
      c.lineTo(x, y);
    }
  });
}

type Scene = (at: Counter) => void;

const SCENES: readonly Scene[] = [
  ({ pen, shop, silk, person }) => {
    // A little longer, please
    person(0, -0.44, -0.02, POSES.cut, { held: [null, (p) => scissors(p, shop)] });
    person(1, 0.66, 0.08, POSES.wait, {}, true);
    ribbon(pen, silk(0), [[0.42, -0.5], [0.2, -0.52], [-0.02, -0.5], [-0.08, -0.38]], 0.17, shop.line);
    pen.box(shop.wood, -0.86, -0.4, 1.3, 0.07, 0.01, 0.026);
    pen.box(shop.woodDark, -0.82, -0.33, 1.22, 0.4, 0.01, 0.026);
    for (let i = 0; i < 3; i++) pen.box(shop.wood, -0.76 + i * 0.39, -0.27, 0.33, 0.27, 0.02, 0.02);
    ribbon(pen, silk(0), [[0.36, -0.42], [0.42, -0.24], [0.34, -0.02], [0.48, 0.14], [0.66, 0.2]], 0.17, shop.line);
    rollEnd(pen, silk(1), -0.68, -0.4, 0.11, shop.cream);
  },
  ({ pen, shop, silk, here, person }) => {
    // This was only a customer who asked for the door
    person(0, 0.12, 0.06, POSES.stuck);
    if (here(0)) {
      for (const [y, w] of [[-0.44, 0.17], [-0.3, 0.16], [-0.54, 0.16]]) tape(pen, shop, [[0.12 - w, y - 0.03], [0.12, y + 0.04], [0.12 + w, y - 0.02]]);
      if (here(1)) tape(pen, shop, [[0.0, -0.44], [-0.16, -0.42], [-0.3, -0.36]]);
    }
    person(1, -0.54, 0.08, POSES.measure);
    ribbon(pen, silk(2), [[0.86, -0.92], [0.7, -0.6], [0.92, -0.36], [0.68, -0.1], [0.84, 0.12]], 0.13, shop.line);
  },
  ({ pen, shop, silk, here, person }) => {
    // It lay down on the paper for a moment
    pen.box(shop.wood, -0.3, -0.34, 1.16, 0.07, 0.01, 0.026);
    for (const x of [-0.22, 0.74]) pen.box(shop.woodDark, x, -0.27, 0.07, 0.36, 0, 0.024);
    const s = silk(0);
    pen.limb(shop.fur, [[0.66, -0.4], [0.86, -0.44], [0.84, -0.66]], [0.045, 0.04, 0.03], 0.026);
    pen.box(silk(1).base, -0.12, -0.74, 0.76, 0.4, 0.05, 0.028);
    ribbon(pen, s, [[0.26, -0.74], [0.26, -0.55], [0.26, -0.34]], 0.13, shop.line, false);
    ribbon(pen, s, [[-0.12, -0.54], [0.26, -0.54], [0.64, -0.54]], 0.13, shop.line, false);
    pen.at(-0.14, -0.82, 1, (p) => {
      for (const m of [-1, 1]) p.poly(shop.fur, [[m * 0.17, -0.02], [m * 0.17, -0.24], [m * 0.02, -0.14]], 0.028);
      p.ball(shop.fur, 0, 0, 0.19, 0.165, 0, 0.028);
      for (const m of [-1, 1]) {
        p.line(shop.cream, 0.024, [m * 0.05, -0.02], [m * 0.12, -0.05]);
        p.disc(shop.cream, m * 0.085, 0.0, 0.024);
        p.line(shop.cream, 0.012, [m * 0.08, 0.06], [m * 0.24, 0.05]);
      }
      p.disc(shop.red, 0, 0.045, 0.026, 0.02);
    });
    bow(pen, s, 0.28, -0.76, 0.3, shop.line);
    if (here(0)) person(0, -0.66, 0.08, { ...POSES.wait, hands: [[0.12, -0.56], [0.1, -0.92]], mood: 'open' });
  },
  ({ silk, pen, shop, here, person }) => {
    // Nine bows, and all of the same length
    person(0, -0.74, 0.04, POSES.mother);
    for (let i = 0; i < 9; i++) {
      if (!here(i < 5 ? 1 : 2)) continue;
      const tall = 0.62 - i * 0.034;
      const [x, y] = [-0.46 + i * 0.165 - i * i * 0.002, 0.04 + (i % 2) * 0.1];
      person(i + 1, x, y, POSES.stand, {}, false, tall);
      bow(pen, silk(i % 3), x, y - tall * 1.05, 0.1, shop.line);
    }
  },
  ({ pen, shop, silk, person }) => {
    // Pull!
    person(2, 0, -0.27, POSES.tie);
    pen.box(shop.wood, -0.24, -0.27, 0.48, 0.07, 0.01, 0.026);
    for (const x of [-0.18, 0.12]) pen.box(shop.woodDark, x, -0.2, 0.06, 0.3, 0, 0.022);
    const s = silk(0);
    ribbon(pen, s, [[-0.02, -0.5], [-0.22, -0.3], [-0.42, -0.2], [-0.62, -0.42]], 0.16, shop.line, false);
    ribbon(pen, s, [[0.02, -0.5], [0.22, -0.3], [0.42, -0.2], [0.62, -0.42]], 0.16, shop.line, false);
    for (const m of [-1, 1]) {
      ribbon(pen, { ...s, base: s.back, a: s.base }, [[0, -0.52], [m * 0.24, -0.6], [m * 0.46, -0.66]], 0.2, shop.line, false);
      ribbon(pen, s, [[m * 0.02, -0.54], [m * 0.2, -0.84], [m * 0.46, -0.92], [m * 0.56, -0.74], [m * 0.4, -0.56], [m * 0.04, -0.5]], 0.2, shop.line, false);
    }
    pen.box(s.a, -0.12, -0.66, 0.24, 0.27, 0.07, 0.03);
    person(0, -0.72, 0.08, POSES.haul);
    person(1, 0.72, 0.08, POSES.haul, {}, true);
  },
  ({ pen, shop, silk, here, person }) => {
    // The one at the very top
    for (const x of [-0.1, 0.12]) {
      pen.line(shop.line, 0.06, [x - 0.12, 0.1], [x + 0.04, SHELF + 0.04]);
      pen.line(shop.wood, 0.036, [x - 0.12, 0.1], [x + 0.04, SHELF + 0.04]);
    }
    for (let i = 0; i < 8; i++) {
      const t = (i + 0.6) / 8.4;
      pen.line(shop.wood, 0.034, [mix(-0.22, -0.06, t), mix(0.1, SHELF, t)], [mix(0.0, 0.16, t), mix(0.1, SHELF, t)]);
    }
    person(0, -0.1, -0.4, POSES.climb);
    ribbon(pen, silk(0), [[0.3, SHELF + 0.05], [0.42, -0.86], [0.66, -0.72], [0.5, -0.5], [0.34, -0.36], [0.6, -0.16], [0.82, 0.06], [0.66, 0.2]], 0.16, shop.line);
    if (here(1)) person(1, -0.7, 0.1, { ...POSES.chase, feet: [[-0.1, 0], [0.1, 0]], hands: [[0.18, -0.92], [0.24, -0.86]], nod: -0.25 }, {}, false, 0.52);
  },
  ({ pen, shop, silk, person }) => {
    // Everybody out of the way
    ribbon(pen, silk(0), [[0.32, 0.1], [-0.1, 0.12], [-0.5, 0.06], [-0.9, 0.14]], 0.19, shop.line, false);
    rollEnd(pen, silk(0), 0.36, 0.14, 0.43 * shop.size, shop.cream);
    person(0, -0.4, 0.06, POSES.roll);
  },
  ({ pen, shop, silk, here, person }) => {
    // Off to see the street
    person(0, -0.56, 0.06, POSES.chase, { held: [null, (p) => scissors(p, shop)] });
    ribbon(pen, silk(0), [[-0.16, 0.12], [0.06, -0.1], [0.3, -0.36], [0.14, -0.6], [-0.06, -0.42], [0.2, -0.16], [0.52, -0.24], [0.72, -0.56], [0.94, -0.62]], 0.18, shop.line);
    if (here(1)) for (const [x, y] of [[0.94, -0.66], [1.02, -0.58]]) pen.ball(shop.cream, x, y, 0.045, 0.045, 0, 0.02);
  },
];

// scheme-mode: semantic — bg tints the wall, foregrounds for silk, shelves and clothes
export const ribbonShopRolls: PatternGenerator = {
  name: 'ribbon-shop-rolls',
  displayName: 'Ribbon Shop Rolls',
  description:
    'A shop with ribbons up to the ceiling, in rolls of every width and sixteen woven patterns. Ribbons run off to see the street, a customer is measured by accident, a cat is now a parcel, a mother comes with nine daughters, and one bow needs three people.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const rollSize = getParam(options, paramDefs, 'rollSize');
    const patternPlay = getParam(options, paramDefs, 'patternPlay');
    const visitors = getParam(options, paramDefs, 'shop');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.27, 78);
    const [slideX, slideY, first, firstWall, ...shuffle] = rolls(forkRand(rand), 4 + SCENES.length);
    const placeAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);
    const order = SCENES.map((_, i) => i).sort((a, b) => shuffle[a] - shuffle[b]);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.024);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.0, 1.86];
    const tone = (level: number) => toned(look, look.brights[0], level);
    const wash = (hue: number, level: number, plain: number) => (single ? tone(plain) : near(look, hue, level));
    const cream = lerpColor(pale, bg, night ? 0 : 0.02);
    const shop: Shop = {
      look, cream, size: rollSize,
      line: lerpColor(ink, night ? bg : pale, 0.04),
      wood: wash(32, 0.6, 0.6),
      woodDark: wash(24, 0.42, 0.4),
      gold: wash(46, 0.78, 0.84),
      steel: lerpColor(ink, pale, 0.76),
      red: wash(4, 0.52, 0.44),
      fur: wash(26, 0.36, 0.28),
    };
    const dyes = single ? [tone(0.34), tone(0.5), tone(0.66), tone(0.82)] : [...look.brights.map((color) => toned(look, color, 0.52)), ...look.brights.slice(0, 2).map((color) => toned(look, color, 0.76))];
    const silkOf = (roll: number, pattern: number): Silk => {
      const start = Math.floor(roll * dyes.length);
      const base = dyes[start];
      const others = dyes.map((_, i) => dyes[wrap(start + 1 + Math.floor(pattern * 5) + i, dyes.length)]);
      const a = distinct(base, [...(pattern < 0.5 ? [cream] : []), ...others, cream], 100);
      return { base, a, b: distinct(base, [...others.slice(2), cream, shop.gold], 80), back: deep(look, base, 0.34), weave: 0 };
    };
    const weaveOf = (roll: number, play: number) => (play < patternPlay ? 2 + Math.floor(roll * (WEAVES.length - 2)) : roll < 0.5 ? 0 : 1);
    const walls = [0, 1, 2].map((i) => {
      if (night) return lerpColor(single ? tone(0.24 + i * 0.05) : near(look, [215, 280, 165][i], 0.27), bg, 0.35);
      return lerpColor(single ? tone(0.72) : near(look, [165, 345, 48][i], 0.76), pale, 0.46 + i * 0.1);
    });

    const offY = (slideY - 0.5) * 0.7 + 0.86;
    for (let row = Math.floor((-halfY - offY - 0.6) / down); row <= Math.ceil((halfY - offY + 1.8) / down); row++) {
      const y = offY + row * down;
      const offX = (slideX + (wrap(row, 2) ? 0.5 : 0)) * across;
      const [from, to] = [Math.floor((-halfX - offX - 1.4) / across), Math.ceil((halfX - offX + 1.4) / across)];
      const wall = walls[wrap(row + Math.floor(firstWall * 3), walls.length)];
      const floor = night ? lerpColor(wall, pale, 0.1) : deep(look, wall, 0.12);
      pen.flat(wall, -halfX - 0.1, y - down + 0.22, halfX * 2 + 0.2, down - 0.2);
      pen.flat(floor, -halfX - 0.1, y - 0.1, halfX * 2 + 0.2, 0.36);
      pen.line(shop.line, 0.024, [-halfX - 0.1, y - 0.1], [halfX + 0.1, y - 0.1]);

      // The shelf with its rolls
      for (let col = from; col <= to; col++) {
        const luck = rolls(placeAt(row, col, 1), 40);
        const left = offX + (col - 0.5) * across;
        pen.box(shop.woodDark, left - 0.035, y + SHELF - 0.52, 0.07, 0.62, 0, 0.022);
        let x = left + 0.1;
        for (let i = 0; i < 8; i++) {
          const end = luck[i * 5] < 0.42;
          const wide = (0.09 + luck[i * 5 + 1] * 0.17) * (0.72 + rollSize * 0.28);
          const high = (0.3 + luck[i * 5 + 2] * 0.14) * (0.5 + rollSize * 0.5);
          const step = end ? high + 0.05 : wide + 0.1;
          if (x + step > left + across - 0.06) break;
          const silk = { ...silkOf(luck[i * 5 + 3], luck[i * 5 + 4]), weave: weaveOf(luck[i * 5 + 1], luck[i * 5 + 4]) };
          if (end) rollEnd(pen, silk, x + high / 2, y + SHELF, high / 2, cream, luck[i * 5 + 1] * 6);
          else rollSide(pen, silk, x + wide / 2 + 0.03, y + SHELF - 0.005, wide, high, cream);
          x += step;
        }
      }
      pen.box(shop.wood, -halfX - 0.3, y + SHELF, halfX * 2 + 0.6, 0.07, 0, 0.026);

      // Loose ends hang over the edge
      for (let col = from; col <= to; col++) {
        const luck = rolls(placeAt(row, col, 2), 8);
        const left = offX + (col - 0.5) * across;
        for (const [i, dx] of [-0.08, 0.1].entries()) {
          const silk = { ...silkOf(luck[i], luck[i + 2]), weave: weaveOf(luck[i + 4], luck[i + 2]) };
          const [px, long] = [left + dx, 0.34 + luck[i + 6] * 0.3];
          ribbon(pen, silk, [[px, y + SHELF - 0.05], [px + 0.04, y + SHELF + long * 0.5], [px - 0.02, y + SHELF + long], [px + 0.05, y + SHELF + long + 0.1]], 0.12, shop.line, false);
        }
      }

      for (let col = from; col <= to; col++) {
        const luck = rolls(placeAt(row, col, 3), 20);
        const people = guestAt(row, col);
        const guests = Array.from({ length: 10 }, () => ({ own: forkRand(people), age: rolls(people, 2) }));
        const x = offX + col * across;
        const kind = order[wrap(col + row * 3 + Math.floor(first * SCENES.length), SCENES.length)];
        const here = (n: number) => luck[n] < visitors;
        pen.at(x, y, 1, (p) => SCENES[kind]({
          pen: p, shop, here,
          silk: (n) => ({ ...silkOf(luck[4 + n], luck[8 + n]), weave: weaveOf(luck[12 + n], luck[8 + n]) }),
          person: (n, px, py, pose, extra = {}, mirror = false, tall = 0.86) => {
            if (n < 3 && !here(n)) return;
            const { own, age } = guests[n];
            const wear = wearOf(look, own, wall);
            if (tall < 0.7) Object.assign(wear, { child: true, build: 1, legs: n % 3 ? 'skirt' : 'shorts', style: [1, 3, 5, 7, 4][n % 5] });
            else if (age[0] < 0.3) Object.assign(wear, { hair: lerpColor(ink, pale, 0.76), style: age[1] < 0.5 ? 6 : 2 });
            if (pose === POSES.mother) Object.assign(wear, { style: 2, legs: 'skirt' });
            p.at(px, py, tall, (q) => drawPerson(q, wear, pose, extra), 0, mirror, 0.024 / tall);
          },
        }), 0, luck[16] < 0.5);
        // Something small on the floor
        const px = x + across / 2;
        if (luck[17] < visitors) {
          const silk = { ...silkOf(luck[18], luck[19]), weave: 0 };
          if (luck[19] < 0.5) rollEnd(pen, silk, px, y + 0.2, 0.12 * rollSize, cream, luck[18] * 6);
          else {
            const curl = Array.from({ length: 22 }, (_, i): Dot => [px - 0.24 + i * 0.022 + Math.cos(i * 0.9) * 0.05, y + 0.14 + Math.sin(i * 0.9) * 0.05]);
            pen.curve(shop.line, 0.056, curl);
            pen.curve(silk.base, 0.034, curl);
          }
        }
      }
    }
    ctx.restore();
  },
};
