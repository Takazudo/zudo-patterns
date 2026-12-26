import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'domeSize', label: 'Dome Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'courses', label: 'Courses of Blocks', min: 4, max: 9, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'builders', label: 'Builders', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.7 }),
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

interface Village {
  look: Look;
  line: string;
  snow: string;
  /** The side away from the sun */
  side: string;
  /** The side in the sun */
  sunny: string;
  inside: string;
  red: string;
  yellow: string;
  brown: string;
  blue: string;
  courses: number;
}

// ── Snow blocks ─────────

/** How far the eye looks down on a ring */
const TILT = 0.25;

/**
 * A wall of blocks around the origin in one long spiral, as real snow houses are built.
 * `rings` are radius and height of the joints, `done` the share that stands already.
 */
function wall(pen: Pen, rings: readonly Dot[], done: number, seed: number, { look, snow, side, sunny, inside }: Village) {
  const last = rings.length - 1;
  const joint = (k: number, angle: number): Dot => {
    const turn = angle / TAU;
    const [r, z] = k <= 0 ? rings[0] : between(rings[Math.min(last, k - 1)], rings[Math.min(last, k)], turn);
    return [Math.sin(angle) * -r, -z - Math.cos(angle) * r * TILT];
  };
  const total = done * (last + 1);
  const edge = lerpColor(side, look.ink, look.night ? 0.5 : 0.34);
  // Angle 0 lies at the back, half a turn at the front
  const blocks: { back: boolean; draw: () => void }[] = [];
  for (let k = 0; k <= last; k++) {
    const count = Math.max(6, Math.round(4 + (rings[Math.min(k, last)][0] / rings[0][0]) * 9));
    for (let i = 0; i < count; i++) {
      const [a, b] = [((i + (k % 2) * 0.5) / count) * TAU, ((i + 1 + (k % 2) * 0.5) / count) * TAU];
      if (k + b / TAU > total + 0.001) continue;
      const middle = (a + b) / 2;
      const front = Math.cos(middle) < 0.12;
      const chance = wrap(Math.sin((k * 17 + i) * 12.9898 + seed * 78.233) * 43758.5453, 1);
      blocks.push({
        back: !front,
        draw: () => {
          const [p0, p1, p2, p3] = [joint(k, a), joint(k, b), joint(k + 1, b), joint(k + 1, a)];
          const mid = (t: number, up: boolean) => joint(up ? k + 1 : k, mix(a, b, t));
          const points = [p0, mid(0.5, false), p1, p2, mid(0.5, true), p3];
          if (!front) {
            pen.poly(lerpColor(inside, side, chance * 0.4), points, 0.018);
            return;
          }
          // The sun stands low on the left
          const sun = 0.5 + 0.5 * Math.sin(middle);
          const base = sun > 0.5 ? lerpColor(snow, sunny, (sun - 0.5) * 1.5) : lerpColor(snow, side, (0.5 - sun) * 1.7);
          pen.form(lerpColor(base, chance < 0.5 ? side : snow, 0.18 * chance), (c) => {
            points.forEach((point) => c.lineTo(...point));
            c.closePath();
          }, 0.02, edge);
          const inner = (from: Dot, to: Dot, t: number) => between(from, to, t);
          // Light top, blue foot
          pen.facet(lerpColor(base, look.night ? look.pale : snow, 0.75), p3, mid(0.5, true), p2, inner(p2, p1, 0.2), inner(mid(0.5, true), mid(0.5, false), 0.2), inner(p3, p0, 0.2));
          pen.facet(lerpColor(base, side, 0.5), p0, mid(0.5, false), p1, inner(p1, p2, 0.16), inner(mid(0.5, false), mid(0.5, true), 0.16), inner(p0, p3, 0.16));
        },
      });
    }
  }
  for (const { back, draw } of blocks) if (back) draw();
  for (const { back, draw } of blocks) if (!back) draw();
}

const domeRings = (r: number, courses: number, tall = 1): Dot[] => Array.from({ length: courses + 1 }, (_, k): Dot => {
  const angle = (k / (courses + 0.4)) * (Math.PI / 2);
  return [Math.cos(angle) * r, Math.sin(angle) * r * tall];
});

const keystone = (pen: Pen, r: number, tall: number, { snow, side }: Village) => pen.ball(lerpColor(snow, side, 0.12), 0, -r * tall * 0.985, r * 0.13, r * 0.055, 0, 0.018);

/** Entrance: an arch of blocks around the dark, `r` wide */
function door(pen: Pen, x: number, y: number, r: number, { look, snow, side, sunny, line }: Village) {
  pen.at(x, y, r, (p) => {
    // The tunnel comes towards us
    p.form(lerpColor(side, look.ink, 0.12), (c) => {
      c.moveTo(-0.7, -0.3);
      c.arc(0.12, -0.34, 1, Math.PI, TAU);
      c.lineTo(1.12, 0);
      c.lineTo(-0.7, 0);
      c.closePath();
    }, 0.08);
    for (let i = 0; i < 7; i++) {
      const [a, b] = [Math.PI + (i / 7) * Math.PI, Math.PI + ((i + 1) / 7) * Math.PI];
      p.form(lerpColor(i < 3 ? sunny : snow, side, i * 0.09), (c) => {
        c.arc(0, 0, 1, a, b);
        c.arc(0, 0, 0.62, b, a, true);
        c.closePath();
      }, 0.08, lerpColor(side, look.ink, 0.34));
    }
    p.form(line, (c) => {
      c.arc(0, 0, 0.62, Math.PI, TAU);
      c.closePath();
    }, 0);
  });
}

// ── The people and their guests ─────────

const only = (wear: Wear, more: Partial<Wear>): Wear => ({ ...wear, ...more });

/** A person in a coat with fur at hood, hem and hands */
function builder(p: Pen, wear: Wear, pose: Pose, village: Village, held: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null] = [null, null]) {
  const { look } = village;
  const fur = distinct(wear.top, [look.pale, lerpColor(look.pale, village.brown, 0.4), look.ink], 70);
  const face = pose.face ?? 1;
  const mitten = (own: ((pen: Pen) => void) | null) => (h: Pen) => {
    own?.(h);
    h.ball(wear.trim, 0, 0, 0.042, 0.042, 0, 0.022);
  };
  drawPerson(p, only(wear, { hat: 'none', style: 0, legs: 'trousers', sleeve: 0.95 }), pose, {
    back: (h) => h.ball(wear.top, 0, -0.1, 0.155, 0.16, 0, 0.026),
    chest: (h) => {
      const wide = 0.105 * wear.build;
      h.limb(wear.top, [[-wide * 0.9, 0.3], [0, 0.35], [wide * 0.9, 0.3]], [0.05, 0.06, 0.05], 0.026);
      h.limb(fur, [[-wide * 1.12, 0.36], [0, 0.4], [wide * 1.12, 0.36]], [0.03, 0.032, 0.03], 0.02);
      for (let i = 0; i < 5; i++) h.facet(wear.trim, [(-0.5 + i * 0.25 - 0.1) * wide * 2, 0.32], [(-0.5 + i * 0.25) * wide * 2, 0.265], [(-0.5 + i * 0.25 + 0.1) * wide * 2, 0.32]);
    },
    head: (h) => {
      const way = face === 0 ? 0 : face * 0.24;
      for (let i = 0; i < 11; i++) h.ball(fur, ...polar(1.12, Math.PI * (0.72 + i * 0.156), way * 0.4, 0), 0.29, 0.27, 0, 0.09);
      for (let i = 0; i < 11; i++) h.disc(fur, ...polar(1.1, Math.PI * (0.72 + i * 0.156), way * 0.4, 0), 0.25);
    },
    held: [mitten(held[0]), mitten(held[1])],
  });
}

const block = (p: Pen, x: number, y: number, size: number, { snow, side, look }: Village, turn = 0) => p.at(x, y, size, (q) => {
  const edge = lerpColor(side, look.ink, 0.36);
  q.form(lerpColor(snow, side, 0.16), (c) => c.rect(-0.5, -0.3, 1, 0.6), 0.09, edge);
  q.form(snow, (c) => {
    c.moveTo(-0.5, -0.3);
    c.lineTo(-0.34, -0.5);
    c.lineTo(0.64, -0.5);
    c.lineTo(0.5, -0.3);
    c.closePath();
  }, 0.09, edge);
  q.form(side, (c) => {
    c.moveTo(0.5, -0.3);
    c.lineTo(0.64, -0.5);
    c.lineTo(0.64, 0.12);
    c.lineTo(0.5, 0.3);
    c.closePath();
  }, 0.09, edge);
}, turn);

function penguin(p: Pen, x: number, y: number, size: number, village: Village, extra: 'none' | 'camera' | 'bag' | 'scarf', way: number) {
  const { look, line, yellow, red, brown } = village;
  p.at(x, y, size, (q) => {
    const coat = look.night ? lerpColor(look.ink, village.blue, 0.4) : line;
    for (const s of [-1, 1]) q.ball(yellow, s * 0.08, -0.01, 0.07, 0.03, 0, 0.02);
    q.blob(coat, [[0, -0.72], [-0.13, -0.66], [-0.17, -0.46], [-0.21, -0.2], [-0.14, -0.02], [0.14, -0.02], [0.21, -0.2], [0.17, -0.46], [0.13, -0.66]], 0.024);
    q.blob(look.pale, [[0.03, -0.44], [-0.1, -0.36], [-0.12, -0.16], [0, -0.04], [0.13, -0.16], [0.13, -0.36]], 0);
    q.ball(look.pale, 0.05, -0.56, 0.085, 0.075, 0, 0);
    q.poly(yellow, [[0.1, -0.58], [0.22, -0.53], [0.1, -0.5]], 0.016);
    q.disc(line, 0.05, -0.575, 0.02);
    if (extra === 'camera') {
      q.line(brown, 0.022, [-0.08, -0.46], [0.02, -0.26], [0.12, -0.46]);
      q.box(brown, -0.07, -0.31, 0.19, 0.12, 0.02, 0.02);
      q.ball(look.pale, 0.03, -0.25, 0.04, 0.04, 0, 0.016);
      q.limb(coat, [[0.16, -0.42], [0.22, -0.3], [0.13, -0.25]], [0.035, 0.03, 0.022], 0.02);
    } else {
      q.limb(coat, [[-0.15, -0.44], [-0.24, -0.28], [-0.25, -0.16]], [0.035, 0.034, 0.02], 0.02);
      if (extra === 'bag') {
        q.box(red, -0.42, -0.19, 0.28, 0.19, 0.025, 0.022);
        q.arc(line, 0.026, -0.28, -0.2, 0.05, Math.PI, TAU);
        for (const bx of [-0.36, -0.2]) q.line(light(look, red, 0.5), 0.022, [bx, -0.18], [bx, -0.015]);
      }
    }
    if (extra === 'scarf') {
      q.limb(red, [[-0.13, -0.46], [0, -0.43], [0.13, -0.46]], [0.035, 0.035, 0.035], 0.02);
      q.limb(red, [[-0.08, -0.44], [-0.13, -0.26]], [0.032, 0.036], 0.02);
    }
  }, 0, way < 0);
}

type Site = (p: Pen, village: Village, people: readonly Wear[], seed: number) => void;

const LIFT: Pose = { hip: [0, -0.45], neck: [0.02, -0.75], hands: [[0.1, -1.0], [0.24, -0.98]], feet: [[-0.1, 0], [0.12, 0]] };

/** Buildings; half their width is about 0.7, the ground lies on y = 0 */
const HOUSES: readonly Site[] = [
  // Finished, with a pipe for the smoke
  (p, v, [one]) => {
    p.limb(v.brown, [[0.2, -0.5], [0.22, -0.82]], [0.04, 0.04]);
    p.ball(v.brown, 0.22, -0.84, 0.06, 0.03);
    for (const [x, y, r] of [[0.27, -0.94, 0.05], [0.34, -1.04, 0.07], [0.43, -1.15, 0.09]]) p.disc(lerpColor(v.side, v.snow, 0.5), x, y, r);
    wall(p, domeRings(0.66, v.courses), 1, 1, v);
    keystone(p, 0.66, 1, v);
    door(p, -0.08, 0.2, 0.22, v);
    if (one) p.at(0.5, 0.24, 0.62, (q) => builder(q, one, { hip: [0, -0.45], neck: [0, -0.75], hands: [[-0.22, -0.5], [0.25, -0.95]], feet: [[-0.08, 0], [0.08, 0]], face: 0, mood: 'smile' }, v));
  },
  // Half way up, the master stands inside
  (p, v, [one, two], seed) => {
    const rings = domeRings(0.68, v.courses);
    // First what lies behind him
    wall(p, rings, 0.56, seed, v);
    if (one) {
      p.at(0.02, -0.02, 0.66, (q) => builder(q, one, { hip: [0, -0.45], neck: [0, -0.78], hands: [[-0.2, -1.12], [0.2, -1.12]], feet: [[-0.06, 0], [0.06, 0]], arms: [1, -1], face: 0, mood: 'smile' }, v));
      block(p, 0.02, -0.84, 0.32, v, 0.06);
      p.clip((c) => c.rect(-1, -0.42, 2, 1), () => wall(p, rings, 0.56, seed, v));
    }
    if (two) p.at(-0.76, 0.16, 0.6, (q) => {
      builder(q, two, { hip: [0, -0.45], neck: [0.05, -0.74], hands: [[0.2, -0.56], [0.26, -0.52]], feet: [[-0.14, 0], [0.1, 0]], mood: 'shut' }, v);
      block(q, 0.32, -0.62, 0.34, v, -0.1);
    });
  },
  // The one that wanted to be a tower
  (p, v, [one]) => {
    const n = v.courses + 2;
    const rings: Dot[] = Array.from({ length: n + 1 }, (_, k): Dot => {
      const t = k / n;
      return t < 0.62 ? [0.42 - t * 0.09, t * 1.5] : [0.364 * Math.cos(((t - 0.62) / 0.42) * (Math.PI / 2)), 0.93 + Math.sin(((t - 0.62) / 0.42) * (Math.PI / 2)) * 0.36];
    });
    wall(p, rings, 1, 3, v);
    p.line(v.brown, 0.03, [0, -1.26], [0, -1.6]);
    p.form(v.red, (c) => {
      c.moveTo(0.01, -1.6);
      c.quadraticCurveTo(0.14, -1.66, 0.3, -1.57);
      c.lineTo(0.24, -1.5);
      c.lineTo(0.3, -1.42);
      c.quadraticCurveTo(0.14, -1.48, 0.01, -1.42);
    }, 0.022);
    // Ice in the window, and somebody who enjoys the view
    p.form(v.line, (c) => c.roundRect(-0.11, -1.0, 0.24, 0.27, [0.11, 0.11, 0.02, 0.02]), 0.035, v.side);
    if (one) p.at(0.01, -0.83, 0.075, (h) => {
      h.ball(one.top, 0, 0, 1.35, 1.35, 0, 0.13);
      drawHead(h, only(one, { hat: 'none', style: 0 }), 0, 'open');
    }, 0, false, 0.13);
    door(p, 0, 0.14, 0.19, v);
  },
  // The bay window
  (p, v, [one]) => {
    wall(p, domeRings(0.62, v.courses), 1, 5, v);
    keystone(p, 0.62, 1, v);
    door(p, -0.24, 0.17, 0.2, v);
    p.at(0.32, 0.12, 1, (q) => {
      wall(q, [[0.25, 0], [0.25, 0.12]], 1, 6, v);
      const glass = lerpColor(v.yellow, v.look.pale, 0.25);
      for (let i = 0; i < 4; i++) q.poly(glass, [[-0.24 + i * 0.12, -0.12 + (i === 0 ? -0.02 : 0.04)], [-0.12 + i * 0.12, -0.12 + (i === 3 ? -0.02 : 0.04)], [-0.12 + i * 0.12, -0.34 + (i === 3 ? -0.02 : 0.03)], [-0.24 + i * 0.12, -0.34 + (i === 0 ? -0.02 : 0.03)]], 0.024);
      q.form(v.snow, (c) => {
        c.moveTo(-0.29, -0.32);
        c.quadraticCurveTo(0, -0.62, 0.29, -0.32);
        c.quadraticCurveTo(0, -0.22, -0.29, -0.32);
      }, 0.022, lerpColor(v.side, v.look.ink, 0.36));
      // A plant, somehow
      q.limb(v.red, [[0.02, -0.13], [0.02, -0.17]], [0.035, 0.045], 0.016);
      for (const a of [-0.5, 0, 0.5]) q.line(v.look.single ? v.line : near(v.look, 130, 0.4), 0.026, [0.02, -0.18], [0.02 + a * 0.12, -0.27]);
    });
    if (one) p.at(0.82, 0.2, 0.58, (q) => builder(q, one, { hip: [0, -0.45], neck: [-0.03, -0.75], hands: [[-0.17, -0.5], [-0.14, -0.72]], feet: [[-0.08, 0], [0.08, 0]], face: -1, nod: -0.1, mood: 'smile' }, v));
  },
  // The house of the dog, who has his own ideas
  (p, v, [one]) => {
    wall(p, domeRings(0.42, Math.max(3, v.courses - 1)), 1, 7, v);
    keystone(p, 0.42, 1, v);
    door(p, 0, 0.16, 0.22, v);
    const coat = v.look.single ? toned(v.look, v.look.brights[0], 0.66) : lerpColor(near(v.look, 32, 0.6), v.look.pale, 0.25);
    const dark = deep(v.look, coat, 0.5);
    p.at(0, 0.14, 1, (q) => {
      for (const s of [-1, 1]) q.limb(coat, [[s * 0.07, -0.02], [s * 0.09, 0.05]], [0.045, 0.045], 0.02);
      q.ball(coat, 0, -0.1, 0.125, 0.115, 0, 0.022);
      for (const s of [-1, 1]) {
        q.blob(dark, [[s * 0.07, -0.2], [s * 0.15, -0.22], [s * 0.19, -0.08], [s * 0.13, -0.05]], 0.02);
        q.disc(v.line, s * 0.045, -0.12, 0.016);
      }
      q.ball(v.look.pale, 0, -0.055, 0.06, 0.045, 0, 0.014);
      q.ball(v.line, 0, -0.08, 0.026, 0.018, 0, 0);
    });
    // A bone over the door
    p.limb(v.look.pale, [[-0.08, -0.13], [0.08, -0.13]], [0.02, 0.02], 0.02);
    for (const s of [-1, 1]) for (const d of [-1, 1]) p.ball(v.look.pale, s * 0.1, -0.13 + d * 0.02, 0.026, 0.026, 0, 0.012);
    if (one) p.at(-0.62, 0.18, 0.6, (q) => builder(q, one, { hip: [-0.04, -0.3], neck: [0.05, -0.58], hands: [[0.22, -0.36], [0.28, -0.44]], feet: [[-0.2, 0], [0.12, 0]], mood: 'laugh' }, v));
  },
  // Only the first turn, and much good will
  (p, v, [one, two], seed) => {
    const rings = domeRings(0.64, v.courses);
    wall(p, rings, 0.29, seed + 8, v);
    if (one) {
      p.at(0.1, -0.04, 0.6, (q) => builder(q, one, { hip: [-0.02, -0.45], neck: [-0.06, -0.75], hands: [[-0.3, -0.52], [-0.24, -0.62]], feet: [[-0.06, 0], [0.06, 0]], face: -1, mood: 'puff' }, v));
      p.clip((c) => c.rect(-1, -0.18, 2, 1), () => wall(p, rings, 0.29, seed + 8, v));
    }
    if (two) p.at(-0.8, 0.12, 0.58, (q) => {
      builder(q, two, LIFT, v);
      block(q, 0.18, -1.12, 0.34, v, 0.05);
    });
  },
  // Three quarters, over a ladder
  (p, v, [one], seed) => {
    wall(p, domeRings(0.66, v.courses), 0.8, seed + 4, v);
    door(p, 0.2, 0.19, 0.21, v);
    for (const s of [-1, 1]) p.line(deep(v.look, v.brown, 0.2), 0.036, [-0.62 + s * 0.08, 0.2], [-0.36 + s * 0.07, -0.72]);
    for (let i = 0; i < 6; i++) p.line(v.brown, 0.03, [-0.665 + i * 0.045, 0.1 - i * 0.15], [-0.525 + i * 0.045, 0.1 - i * 0.15]);
    if (one) {
      p.at(-0.5, -0.24, 0.6, (q) => builder(q, one, { hip: [0, -0.42], neck: [0.07, -0.72], hands: [[0.26, -0.78], [0.36, -0.82]], feet: [[-0.03, 0], [0.09, -0.22]], legs: [1, 1], mood: 'smile' }, v));
      block(p, -0.22, -0.78, 0.22, v, -0.1);
    }
  },
];
const HOUSE_ORDER = [1, 0, 2, 6, 3, 5, 4];

/** Smaller scenes between the buildings, about half a unit to each side */
const YARDS: readonly Site[] = [
  // Sawing blocks from the hard snow
  (p, v, [one]) => {
    p.poly(lerpColor(v.side, v.line, 0.2), [[-0.1, 0.0], [0.42, 0.0], [0.5, 0.1], [-0.06, 0.1]], 0.02);
    block(p, 0.24, -0.06, 0.3, v);
    if (one) p.at(-0.2, 0.04, 0.6, (q) => builder(q, one, { hip: [-0.06, -0.38], neck: [0.12, -0.62], hands: [[0.34, -0.42], [0.36, -0.36]], feet: [[-0.2, 0], [0.1, 0]], mood: 'puff' }, v, [null, (h) => {
      h.poly(lerpColor(v.look.pale, v.line, 0.3), [[0.0, 0.0], [0.42, 0.28], [0.36, 0.36], [-0.03, 0.08]], 0.02);
      h.box(v.brown, -0.07, -0.05, 0.12, 0.1, 0.03, 0.02);
    }]));
  },
  // Hot soup
  (p, v, [one, two]) => {
    for (const [x, turn] of [[-0.1, 0.35], [0.1, -0.35]]) p.at(x, 0.02, 1, (q) => q.limb(v.brown, [[-0.14, 0], [0.14, 0]], [0.028, 0.028], 0.02), turn);
    for (const [x, h, color] of [[-0.09, 0.15, v.red], [0.07, 0.17, v.red], [-0.01, 0.14, v.yellow]] as const) p.blob(color, [[x - 0.05, 0.02], [x - 0.04, -h * 0.5], [x, -h], [x + 0.045, -h * 0.5], [x + 0.05, 0.02]], 0.016);
    p.form(lerpColor(v.line, v.look.pale, 0.18), (c) => {
      c.moveTo(-0.24, -0.34);
      c.bezierCurveTo(-0.28, -0.04, 0.28, -0.04, 0.24, -0.34);
      c.closePath();
    }, 0.024);
    p.ball(v.yellow, 0, -0.34, 0.24, 0.06, 0, 0.024);
    for (const [x, y, color] of [[-0.1, -0.345, v.red], [0.04, -0.33, v.look.pale], [0.12, -0.35, v.red]] as const) p.disc(color, x, y, 0.028, 0.016);
    for (const x of [-0.1, 0.04, 0.16]) p.curve(lerpColor(v.side, v.snow, 0.4), 0.026, [[x, -0.44], [x + 0.05, -0.53], [x - 0.02, -0.63], [x + 0.04, -0.75]]);
    if (one) p.at(-0.44, 0.06, 0.6, (q) => builder(q, one, { hip: [0, -0.45], neck: [0.03, -0.75], hands: [[-0.14, -0.5], [0.36, -0.72]], feet: [[-0.07, 0], [0.09, 0]], mood: 'smile' }, v, [null, (h) => h.limb(v.brown, [[-0.02, -0.06], [0.14, 0.2]], [0.018, 0.018], 0.018)]));
    if (two) p.at(0.42, 0.08, 0.46, (q) => builder(q, only(two, { child: true }), { hip: [0, -0.42], neck: [0, -0.72], hands: [[-0.22, -0.62], [-0.18, -0.6]], feet: [[-0.08, 0], [0.08, 0]], face: -1, mood: 'laugh' }, v, [null, (h) => h.poly(v.red, [[-0.1, -0.05], [0.06, -0.05], [0.02, 0.05], [-0.06, 0.05]], 0.022)]));
  },
  // Guests from far away: they came by ship and only watch
  (p, v) => {
    p.at(0.24, -0.08, 0.8, (q) => {
      q.line(v.brown, 0.036, [0.02, -0.3], [0.02, -1.08]);
      q.form(v.look.pale, (c) => {
        c.moveTo(0.06, -1.02);
        c.quadraticCurveTo(0.42, -0.72, 0.4, -0.4);
        c.lineTo(0.06, -0.38);
        c.closePath();
      }, 0.026);
      q.poly(v.yellow, [[-0.03, -0.96], [-0.03, -0.42], [-0.3, -0.42]], 0.026);
      const hull = (c: Ctx) => {
        c.moveTo(-0.5, -0.36);
        c.quadraticCurveTo(-0.36, 0.05, -0.2, 0.06);
        c.lineTo(0.3, 0.06);
        c.quadraticCurveTo(0.5, -0.04, 0.58, -0.38);
        c.quadraticCurveTo(0, -0.22, -0.5, -0.36);
      };
      q.form(v.red, hull, 0.028);
      q.clip(hull, () => q.stroke(v.look.pale, 0.07, (c) => {
        c.moveTo(-0.6, -0.2);
        c.quadraticCurveTo(0, -0.06, 0.65, -0.2);
      }));
      for (const x of [-0.16, 0.06, 0.28]) q.ball(v.look.pale, x, -0.03, 0.04, 0.04, 0, 0.018);
    });
    penguin(p, -0.42, 0.08, 0.56, v, 'bag', 1);
    penguin(p, -0.16, 0.12, 0.62, v, 'camera', -1);
    penguin(p, 0.1, 0.1, 0.5, v, 'scarf', 1);
  },
  // A sledge full of blocks
  (p, v, [one]) => {
    p.at(0.2, 0.02, 1, (q) => {
      for (const y of [0.05, 0]) q.curve(deep(v.look, v.red, y ? 0 : 0.3), 0.034, [[0.34, y], [-0.24, y], [-0.36, y - 0.05], [-0.38, y - 0.14]]);
      for (const x of [-0.2, 0.06, 0.28]) q.line(v.brown, 0.03, [x, 0.04], [x, -0.07]);
      q.box(v.brown, -0.3, -0.11, 0.64, 0.05, 0.02, 0.02);
      block(q, -0.12, -0.2, 0.26, v);
      block(q, 0.17, -0.2, 0.26, v);
      block(q, 0.04, -0.39, 0.26, v, 0.04);
    });
    p.curve(v.line, 0.018, [[-0.16, -0.02], [-0.3, -0.2], [-0.42, -0.27]]);
    if (one) p.at(-0.54, 0.05, 0.6, (q) => builder(q, one, { hip: [0, -0.43], neck: [-0.12, -0.71], hands: [[0.16, -0.5], [0.22, -0.52]], feet: [[-0.22, 0], [0.18, -0.02]], arms: [-1, -1], face: -1, mood: 'shut' }, v));
  },
  // Children, and a snow figure that looks like the master
  (p, v, [one, two]) => {
    p.at(0.06, 0.05, 1, (q) => {
      q.ball(v.snow, 0, -0.17, 0.2, 0.19, 0, 0.022);
      q.disc(v.side, 0.09, -0.12, 0.09, 0.11, 0.2);
      q.ball(v.snow, 0, -0.44, 0.135, 0.13, 0, 0.022);
      for (const x of [-0.05, 0.05]) q.disc(v.line, x, -0.46, 0.018);
      q.poly(v.look.single ? v.red : near(v.look, 24, 0.6), [[-0.01, -0.43], [0.14, -0.4], [-0.01, -0.39]], 0.014);
      q.limb(v.red, [[-0.12, -0.33], [0, -0.3], [0.12, -0.33]], [0.03, 0.03, 0.03], 0.018);
      q.limb(v.red, [[0.08, -0.31], [0.13, -0.16]], [0.028, 0.034], 0.018);
      q.form(v.brown, (c) => {
        c.moveTo(-0.11, -0.54);
        c.lineTo(-0.09, -0.7);
        c.lineTo(0.09, -0.7);
        c.lineTo(0.11, -0.54);
        c.closePath();
      }, 0.02);
    });
    if (one) p.at(-0.34, 0.08, 0.44, (q) => builder(q, only(one, { child: true }), { hip: [0, -0.42], neck: [0.04, -0.72], hands: [[0.2, -0.7], [0.32, -0.84]], feet: [[-0.08, 0], [0.12, 0]], mood: 'laugh' }, v));
    if (two) p.at(0.46, 0.09, 0.4, (q) => builder(q, only(two, { child: true, build: 1.1 }), { hip: [0, -0.42], neck: [0, -0.72], hands: [[-0.26, -0.96], [0.26, -0.96]], feet: [[-0.12, 0], [0.12, 0]], face: 0, mood: 'laugh' }, v));
  },
];
const YARD_ORDER = [0, 1, 2, 3, 4];

// scheme-mode: semantic — the light end of the palette is snow, a blue hue its shade
export const iglooBlockBuilders: PatternGenerator = {
  name: 'igloo-block-builders',
  displayName: 'Igloo Block Builders',
  description:
    'A village of snow builders in the low sun: domes of cut blocks in every stage, a tall one that wanted to be a tower, a house for the dog, one with a bay window, hot soup, and penguins who only watch because they have come by ship from far away.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const domeSize = getParam(options, paramDefs, 'domeSize');
    const courses = getParam(options, paramDefs, 'courses');
    const crew = getParam(options, paramDefs, 'builders');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.285, 62);
    const [slideX, first, step, firstYard, sunAt] = rolls(forkRand(rand), 5);
    const houseAt = forkPlaces(rand);
    const yardAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const snowAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.024);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const edge = halfY / getOversampleScale(options);
    const reach = halfX + 0.2;

    const hue = (angle: number, level: number) => (single ? toned(look, brights[0], level) : near(look, angle, level));
    const blue = hue(212, 0.5);
    const warm = hue(34, 0.74);
    const snow = night ? lerpColor(pale, blue, 0.14) : pale;
    const village: Village = {
      look,
      line: lerpColor(ink, blue, 0.08),
      snow,
      side: lerpColor(snow, blue, 0.56),
      sunny: single ? snow : lerpColor(snow, warm, 0.4),
      inside: lerpColor(snow, night ? deep(look, blue, 0.4) : blue, 0.72),
      red: hue(6, single ? 0.4 : 0.5),
      yellow: hue(44, 0.78),
      brown: hue(26, 0.42),
      blue,
      courses,
    };
    const field = night ? lerpColor(toned(look, blue, 0.34), bg, 0.3) : lerpColor(snow, blue, single ? 0.3 : 0.36);
    const sky = night ? lerpColor(bg, hue(280, 0.36), 0.3) : lerpColor(bg, warm, single ? 0.16 : 0.42);
    // The low sun over the edge of the world
    const horizon = -edge + 0.5;
    pen.flat(sky, -reach, -halfY - 0.1, reach * 2, halfY * 2 + 0.2);
    for (let i = Math.floor(-reach / 7) - 1; i * 7 < reach + 7; i++) {
      const x = i * 7 + (sunAt - 0.5) * 2.6;
      const glow = night ? hue(20, 0.56) : hue(20, 0.7);
      for (const [r, by] of [[1.5, 0.2], [1.0, 0.42], [0.56, 0.7]]) pen.disc(lerpColor(sky, glow, by), x, horizon, r * 1.5, r * 0.7);
      pen.disc(village.yellow, x, horizon - 0.08, 0.25);
    }
    for (let i = Math.floor(-reach / 0.7) - 1; i * 0.7 < reach + 0.7; i++) {
      const [jx, tall, wide] = rolls(snowAt(i, 77), 3);
      const [x, h, w] = [(i + jx) * 0.7, 0.14 + tall * 0.2, 0.3 + wide * 0.2];
      const far = lerpColor(field, sky, 0.3);
      pen.facet(far, [x - w, horizon + 0.06], [x, horizon - h], [x + w, horizon + 0.06]);
      pen.facet(lerpColor(far, blue, 0.22), [x, horizon - h], [x + w, horizon + 0.06], [x + w * 0.1, horizon + 0.06]);
    }

    const [across, down] = [2.02, 1.3];
    const offX = (slideX - 0.5) * across;
    const stride = pick([1, 2, 3, 4, 5], step);
    for (let row = 0; horizon + 0.86 + (row - 1) * down < halfY + 0.4; row++) {
      const y = horizon + 0.86 + row * down;
      const shift = offX + (row % 2) * across * 0.5;
      const crest = (x: number) => y - 0.74 + Math.sin(x * 0.9 + row * 2.3) * 0.07;
      // Drifts, light where the sun reaches them
      const drift = (color: string, more: number) => pen.form(color, (c) => {
        for (let x = Math.floor(-reach / 0.2) * 0.2; x <= reach + 0.2; x += 0.2) c.lineTo(x, crest(x) + more);
        c.lineTo(reach + 0.2, halfY + 0.4);
        c.lineTo(-reach - 0.2, halfY + 0.4);
        c.closePath();
      }, 0);
      drift(lerpColor(field, village.sunny, night ? 0.3 : 0.75), 0);
      drift(field, 0.07);
      for (let i = Math.floor(-reach / 0.5) - 1; i * 0.5 < reach; i++) for (const k of [0, 1]) {
        const [jx, jy, size] = rolls(snowAt(row, i, k), 3);
        const [x, py] = [(i + jx) * 0.5, y - 0.5 + jy * 1.05];
        pen.curve(lerpColor(field, k ? blue : snow, k ? 0.28 : night ? 0.3 : 0.7), 0.026, [[x, py], [x + 0.08 + size * 0.06, py - 0.02], [x + 0.2 + size * 0.14, py]]);
      }
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const shade = withAlpha(night ? ink : lerpColor(blue, ink, 0.15), night ? 0.4 : 0.3);
      const dress = (col: number, k: number): Wear => {
        const stream = wearAt(row, col, k);
        const wear = wearOf(look, stream, field);
        return only(wear, { cloth: 1 + (wear.cloth % 4), build: wear.build * 1.12 });
      };
      for (let col = from; col <= to; col++) {
        const [jx, jy, seed, here, also] = rolls(houseAt(row, col), 5);
        const [x, py] = [shift + col * across + (jx - 0.5) * 0.12, y + (jy - 0.5) * 0.08];
        if (Math.abs(x) > halfX + 1.3) continue;
        const kind = HOUSE_ORDER[wrap((col + row * 3) * stride + Math.floor(first * 7), 7)];
        // Long shadows away from the sun
        const long = kind === 2 ? 1.5 : kind === 4 ? 0.8 : 1.15;
        pen.facet(shade, [x - 0.3, py + 0.14], [x + 0.4, py - 0.12], [x + 0.62 + long * 0.55, py + 0.06], [x + 0.6 + long * 0.6, py + 0.17], [x + 0.3, py + 0.2]);
        pen.at(x, py, domeSize, (p) => HOUSES[kind](p, village, [...(here < crew ? [dress(col, 0)] : []), ...(here < crew && also < crew ? [dress(col, 1)] : [])], seed));
      }
      for (let col = from; col <= to; col++) {
        const [jx, jy, seed, here, also, side] = rolls(yardAt(row, col), 6);
        const [x, py] = [shift + (col + 0.5) * across + (jx - 0.5) * 0.1, y + 0.3 + jy * 0.06];
        if (Math.abs(x) > halfX + 0.9) continue;
        const kind = YARD_ORDER[wrap(col + row * 2 + Math.floor(firstYard * 5), 5)];
        pen.facet(shade, [x - 0.4, py + 0.06], [x + 0.5, py - 0.02], [x + 0.86, py + 0.08], [x + 0.3, py + 0.14]);
        pen.at(x, py, 0.98, (p) => YARDS[kind](p, village, [...(here < crew ? [dress(col, 2)] : []), ...(here < crew && also < crew ? [dress(col, 3)] : [])], seed), 0, side < 0.4);
      }
    }
    ctx.restore();
  },
};
