import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'matSize', label: 'Mat Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bounce', label: 'Bounce', min: 0.35, max: 1.25, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'jumpers', label: 'Jumpers', min: 0.45, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── The park. A mat is a woven net in a frame; u goes across and v to the front, both from -1 to 1. ─────────

const CELL: Dot = [1.72, 1.32];
/** Half of the net */
const NET: Dot = [0.67, 0.495];
/** The rows lean, so that the columns become diagonals */
const LEAN = -0.24;
const spot = (u: number, v: number, z = 0): Dot => [u * NET[0] + v * NET[1] * LEAN, v * NET[1] + z];

interface Push {
  u: number;
  v: number;
  /** How far the net goes down (or up, below zero) */
  deep: number;
  /** Rings that run out over the net */
  ring: number;
  wide: number;
}

function sag(push: Push, u: number, v: number): number {
  const [dx, dy] = [(u - push.u) * NET[0], ((v - push.v) * NET[1]) / 0.76];
  const far = Math.hypot(dx, dy);
  const hold = Math.min(1, (1 - u * u) * 2.6) * Math.min(1, (1 - v * v) * 2.6);
  const dent = push.deep * Math.exp(-((far / push.wide) ** 2) * 1.6);
  const waves = push.ring * Math.cos(far * 17) * Math.exp(-far * 2.6);
  return hold * (dent + waves);
}

interface Weave {
  net: string;
  check: string;
  thread: string;
  pad: string;
  spring: string;
  hole: string;
}

function drawMat(pen: Pen, { net, check, thread, pad, spring, hole }: Weave, push: Push) {
  const { ctx, look } = pen;
  const quad = (a: number, b: number): Dot[] => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]): Dot => [u * a + v * b * LEAN, v * b]);
  const [cw, ch] = [CELL[0] / 2, CELL[1] / 2];
  pen.poly(pad, quad(cw, ch), 0.02);
  // The pads are sewn from pieces and catch some light at the back
  for (const k of [-0.5, 0, 0.5]) for (const s of [-1, 1]) pen.line(deep(look, pad, 0.34), 0.012, [k * cw * 2 + s * ch * LEAN, s * ch], [k * cw * 2 + s * (NET[1] + 0.09) * LEAN, s * (NET[1] + 0.09)]);
  pen.line(light(look, pad, 0.45), 0.022, [-cw - ch * LEAN + 0.05, -ch + 0.03], [cw - ch * LEAN - 0.05, -ch + 0.03]);
  pen.line(deep(look, pad, 0.34), 0.03, [-cw + ch * LEAN + 0.05, ch - 0.025], [cw + ch * LEAN - 0.05, ch - 0.025]);
  pen.poly(hole, quad(NET[0] + 0.09, NET[1] + 0.075), 0.014);
  pen.stroke(spring, 0.013, (c) => {
    for (let i = 0; i <= 22; i++) for (const s of [-1, 1]) {
      const u = -1 + i / 11;
      const [x0, y0] = spot(u, s);
      c.moveTo(x0, y0);
      c.lineTo(x0 + (i % 2 ? 0.012 : -0.012) + s * 0.07 * LEAN, y0 + s * 0.07);
    }
    for (let i = 0; i <= 12; i++) for (const s of [-1, 1]) {
      const [x0, y0] = spot(s, -1 + i / 6);
      c.moveTo(x0, y0);
      c.lineTo(x0 + s * 0.085, y0 + (i % 2 ? 0.01 : -0.01));
    }
  });
  const [nu, nv] = pen.pixel > 70 ? [16, 9] : [10, 6];
  const at = Array.from({ length: nv + 1 }, (_, j) => Array.from({ length: nu + 1 }, (_, i) => {
    const [u, v] = [(i / nu) * 2 - 1, (j / nv) * 2 - 1];
    return spot(u, v, sag(push, u, v));
  }));
  const rim = (c: Ctx) => {
    for (let i = 0; i <= nu; i++) c.lineTo(...at[0][i]);
    for (let i = nu; i >= 0; i--) c.lineTo(...at[nv][i]);
    c.closePath();
  };
  pen.form(net, rim, 0);
  ctx.beginPath();
  for (let j = 0; j < nv; j++) for (let i = j % 2; i < nu; i += 2) {
    ctx.moveTo(...at[j][i]);
    ctx.lineTo(...at[j][i + 1]);
    ctx.lineTo(...at[j + 1][i + 1]);
    ctx.lineTo(...at[j + 1][i]);
    ctx.closePath();
  }
  ctx.fillStyle = check;
  ctx.fill();
  pen.stroke(thread, 0.0095, (c) => {
    for (const row of at) row.forEach((p, i) => (i ? c.lineTo(...p) : c.moveTo(...p)));
    for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) if (j) c.lineTo(...at[j][i]);
    else c.moveTo(...at[j][i]);
  });
}

// ── Jumpers ─────────

interface Jump {
  /** Height of the lowest point above the net; zero and less means that the net is pushed down */
  lift: number;
  /** How much of the net they touch */
  wide?: number;
  dress?: (wear: Wear, look: Look) => void;
  draw: (pen: Pen, wear: Wear, more: (n: number) => Wear) => void;
}

const inkOn = (pen: Pen, color: string) => distinct(color, [pen.look.ink, pen.look.pale], 90);
/** Turned about the middle of the body */
const spun = (pen: Pen, turn: number, draw: (pen: Pen) => void, middle = 0.55) => pen.at(0, -middle, 1, (p) => p.at(0, middle, 1, draw), turn);
const glasses = (head: Pen) => {
  const { look } = head;
  for (const x of [-0.38, 0.38]) head.ball(lerpColor(near(look, 200, 0.5), look.pale, 0.2), x, 0, 0.27, 0.25, 0, 0.1);
  head.line(look.ink, 0.09, [-0.12, 0], [0.12, 0]);
};
const swoosh = (pen: Pen, x: number, y: number, r: number, from: number, to: number) => {
  const tone = lerpColor(pen.look.pale, near(pen.look, 200, 0.7), 0.2);
  for (const k of [0, 0.055]) pen.arc(withAlpha(tone, 0.85), 0.018, x, y, r + k, from + k * 2, to - k * 3);
};

const JUMPS: readonly Jump[] = [
  { // Star
    lift: 0.42,
    draw: (pen, wear) => drawPerson(pen, wear, { hip: [0, -0.5], neck: [0, -0.82], hands: [[-0.3, -1.01], [0.3, -1.01]], feet: [[-0.3, -0.14], [0.3, -0.14]], face: 0, mood: 'laugh' }),
  },
  { // Somersault, rolled up
    lift: 0.4,
    draw: (pen, wear) => {
      swoosh(pen, 0.02, -0.42, 0.44, -2.5, -0.9);
      swoosh(pen, 0.02, -0.42, 0.44, 0.7, 2.3);
      spun(pen, -2.2, (p) => drawPerson(p, { ...wear, legs: 'trousers' }, { hip: [-0.12, -0.3], neck: [0.02, -0.58], hands: [[0.2, -0.24], [0.17, -0.27]], feet: [[0.1, -0.12], [0.06, -0.1]], mood: 'shut', nod: 0.5, point: true }), 0.4);
    },
  },
  { // Grandmother in the splits
    lift: 0.36,
    dress: (wear, look) => {
      Object.assign(wear, { hair: lerpColor(look.ink, look.pale, 0.78), style: 2, legs: 'trousers', cloth: 2, build: 1.2, sleeve: 0.95 });
    },
    draw: (pen, wear) => drawPerson(pen, wear, { hip: [0, -0.5], neck: [0, -0.8], hands: [[-0.35, -0.64], [0.35, -0.64]], feet: [[-0.46, -0.6], [0.46, -0.6]], legs: [-1, 1], face: 0, mood: 'laugh', point: true }, { head: glasses }),
  },
  { // Dog with flying ears
    lift: 0.34,
    draw: (pen, wear) => {
      const { look } = pen;
      const coat = look.single ? wear.top : lerpColor(near(look, 30, 0.66), look.pale, 0.3);
      const dark = distinct(coat, [near(look, 22, 0.3), look.ink], 60);
      pen.limb(coat, [[-0.34, -0.42], [-0.5, -0.58], [-0.46, -0.72]], [0.05, 0.036, 0.018]);
      for (const [x, k, to] of [[-0.24, 0.1, -0.5], [0.2, 0.1, 0.5]]) pen.limb(deep(look, coat, 0.2), [[x, -0.36], [mix(x, to, 0.5), -0.24], [to, -0.26]], [0.075, 0.05, 0.042 + k * 0.05]);
      pen.blob(coat, [[-0.38, -0.36], [-0.32, -0.54], [0, -0.55], [0.28, -0.6], [0.34, -0.4], [0.14, -0.28], [-0.24, -0.26]]);
      pen.disc(dark, -0.12, -0.46, 0.13, 0.08, 0.2);
      for (const [x, to, y] of [[-0.3, -0.52, -0.14], [0.26, 0.5, -0.14]]) {
        pen.limb(coat, [[x, -0.36], [mix(x, to, 0.55), -0.22], [to, y]], [0.085, 0.055, 0.045]);
        pen.ball(wear.top, to, y, 0.055, 0.05);
      }
      pen.limb(wear.top, [[0.19, -0.6], [0.36, -0.52]], [0.035, 0.035]);
      pen.at(0.38, -0.7, 0.18, (head) => {
        head.blob(coat, [[-0.9, -0.2], [-0.5, -0.95], [0.3, -0.95], [0.8, -0.3], [1.4, -0.06], [1.36, 0.42], [0.5, 0.75], [-0.5, 0.7]]);
        head.blob(dark, [[-0.4, -0.8], [-0.9, -1.5], [-1.7, -1.3], [-1.5, -0.8], [-0.8, -0.3]]);
        head.disc(look.ink, 0.36, -0.28, 0.13, 0.17);
        head.disc(look.ink, 1.36, -0.02, 0.17, 0.14);
        head.form(near(look, 355, 0.5), (c) => c.ellipse(0.86, 0.72, 0.2, 0.36, -0.2, 0, TAU), 0.06);
        head.curve(look.ink, 0.09, [[1.24, 0.26], [0.9, 0.46], [0.48, 0.34]]);
      }, -0.2, false, 0.13);
    },
  },
  { // Just married
    lift: 0.26,
    draw: (pen, wear, more) => {
      const { look } = pen;
      const groom = { ...wear, top: lerpColor(look.ink, look.pale, 0.1), low: lerpColor(look.ink, look.pale, 0.2), cloth: 0, sleeve: 0.95, hat: 'top' as const, hatColor: lerpColor(look.ink, look.pale, 0.12), style: 0, legs: 'trousers' as const, build: 1 };
      const white = lerpColor(look.pale, look.brights[0], 0.05);
      const second = more(1);
      const bride = { ...second, top: white, low: white, trim: lerpColor(look.pale, near(look, 350, 0.6), 0.5), shoe: near(look, 350, 0.6), hat: 'none' as const, cloth: 0, sleeve: 0.45, legs: 'skirt' as const, style: 2, build: 0.95 };
      pen.at(-0.24, 0, 0.94, (p) => drawPerson(p, groom, { hip: [0, -0.48], neck: [0.02, -0.8], hands: [[-0.26, -0.98], [0.26, -0.7]], feet: [[-0.16, -0.12], [0.12, -0.06]], face: 0, mood: 'laugh' }, {
        chest: (c) => {
          c.facet(look.pale, [-0.035, 0.02], [0.035, 0.02], [0, 0.17]);
          for (const s of [-1, 1]) c.facet(near(look, 4, 0.5), [0, 0.045], [s * 0.05, 0.015], [s * 0.05, 0.075]);
        },
      }));
      pen.at(0.27, 0, 0.9, (p) => drawPerson(p, bride, { hip: [0, -0.5], neck: [-0.02, -0.81], hands: [[-0.27, -0.72], [0.22, -1.03]], feet: [[-0.15, -0.16], [0.17, -0.12]], face: 0, mood: 'laugh' }, {
        back: (c) => c.blob(white, [[-0.02, -0.24], [0.2, -0.2], [0.46, -0.34], [0.66, -0.16], [0.5, 0.06], [0.24, 0.16], [0.06, 0.04]]),
        head: (h) => {
          for (const x of [-0.5, 0, 0.5]) h.ball(x ? near(look, 350, 0.62) : look.pale, x, -0.92, 0.24, undefined, 0, 0.08);
        },
        held: [null, (h) => {
          for (const [x, y, hue] of [[-0.03, -0.05, 350], [0.045, -0.06, 45], [0, -0.1, 280], [0.05, -0.01, 8], [-0.045, 0, 45]]) h.ball(near(look, hue, 0.62), x, y, 0.04, undefined, 0, 0.012);
        }],
      }));
    },
  },
  { // Pike: touches the toes
    lift: 0.3,
    dress: (wear) => { wear.legs = 'shorts'; },
    draw: (pen, wear) => drawPerson(pen, wear, { hip: [-0.14, -0.46], neck: [-0.02, -0.76], hands: [[0.26, -0.58], [0.26, -0.55]], feet: [[0.31, -0.56], [0.32, -0.5]], legs: [1, 1], nod: 0.15, mood: 'puff', point: true }),
  },
  { // Lands on the seat
    lift: -0.3,
    wide: 0.36,
    draw: (pen, wear) => drawPerson(pen, wear, { hip: [-0.1, -0.09], neck: [-0.16, -0.4], hands: [[0.02, -0.68], [-0.36, -0.62]], feet: [[0.34, -0.14], [0.35, -0.08]], arms: [-1, -1], mood: 'laugh' }),
  },
  { // Deep down before the big one
    lift: -0.4,
    wide: 0.26,
    draw: (pen, wear) => drawPerson(pen, wear, { hip: [-0.12, -0.27], neck: [0.03, -0.54], hands: [[-0.28, -0.44], [-0.24, -0.38]], feet: [[-0.06, -0.03], [0.05, -0.03]], nod: -0.25, mood: 'puff' }),
  },
  { // Flies like a hero with a towel
    lift: 0.4,
    draw: (pen, wear) => {
      const cape = distinct(wear.top, [near(pen.look, 4, 0.5), wear.trim], 80);
      drawPerson(pen, { ...wear, legs: 'trousers' }, { hip: [-0.2, -0.46], neck: [0.1, -0.54], hands: [[0.41, -0.64], [0.39, -0.56]], feet: [[-0.62, -0.42], [-0.6, -0.36]], nod: -0.1, mood: 'smile', point: true });
      pen.blob(cape, [[0.07, -0.6], [-0.1, -0.62], [-0.36, -0.68], [-0.68, -0.8], [-0.74, -0.62], [-0.56, -0.54], [-0.2, -0.52], [0.04, -0.52]]);
      pen.curve(deep(pen.look, cape, 0.35), 0.012, [[-0.06, -0.58], [-0.36, -0.61], [-0.62, -0.68]]);
    },
  },
  { // Back flip
    lift: 0.44,
    dress: (wear) => { wear.legs = 'trousers'; },
    draw: (pen, wear) => {
      swoosh(pen, 0, -0.55, 0.62, -2.6, -1.4);
      spun(pen, 2.5, (p) => drawPerson(p, wear, { hip: [0, -0.46], neck: [0.05, -0.77], hands: [[-0.14, -1.02], [-0.05, -1.06]], feet: [[-0.24, -0.14], [-0.31, -0.2]], arms: [1, 1], legs: [-1, -1], nod: -0.4, point: true }));
    },
  },
  { // Straight from the office
    lift: 0.3,
    dress: (wear, look) => {
      Object.assign(wear, { top: distinct(wear.skin, [toned(look, near(look, 215, 0.4), 0.42), look.pale], 70), low: toned(look, near(look, 215, 0.4), 0.3), cloth: 0, legs: 'trousers', sleeve: 0.95 });
    },
    draw: (pen, wear) => {
      const { look } = pen;
      drawPerson(pen, wear, { hip: [0, -0.46], neck: [0.06, -0.77], hands: [[-0.23, -0.62], [0.32, -0.66]], feet: [[-0.38, -0.3], [0.32, -0.16]], mood: 'open' }, {
        held: [(h) => {
          h.box(near(look, 26, 0.42), -0.13, 0.02, 0.26, 0.18, 0.02);
          h.line(look.ink, 0.018, [-0.05, 0.02], [-0.05, -0.02], [0.05, -0.02], [0.05, 0.02]);
          h.flat(near(look, 46, 0.76), -0.02, 0.07, 0.04, 0.04);
        }, null],
        chest: (c) => c.facet(look.pale, [0, 0.03], [0.075, 0.04], [0.05, 0.16]),
      });
      pen.limb(near(look, 4, 0.5), [[0.1, -0.72], [-0.04, -0.84], [-0.2, -0.82], [-0.32, -0.9]], [0.018, 0.028, 0.034, 0.02]);
      for (const [x, y, t] of [[-0.44, -0.86, 0.4], [-0.56, -0.62, -0.3]]) pen.at(x, y, 1, (p) => p.box(look.pale, -0.06, -0.08, 0.12, 0.16, 0.006, 0.01), t);
    },
  },
  { // Lies on the back and kicks
    lift: -0.24,
    wide: 0.42,
    draw: (pen, wear) => drawPerson(pen, { ...wear, legs: wear.legs === 'skirt' ? 'trousers' : wear.legs }, { hip: [0.06, -0.1], neck: [-0.24, -0.16], hands: [[-0.2, -0.46], [0, -0.42]], feet: [[0.24, -0.5], [0.42, -0.36]], arms: [1, 1], nod: 0.3, mood: 'laugh' }),
  },
  { // Catches the ball
    lift: 0.38,
    dress: (wear) => { Object.assign(wear, { legs: 'shorts', sleeve: 0, cloth: 3, hat: 'band' }); },
    draw: (pen, wear) => drawPerson(pen, wear, { hip: [0, -0.48], neck: [0.05, -0.8], hands: [[-0.2, -0.6], [0.2, -1.05]], feet: [[-0.26, -0.24], [0.16, -0.12]], arms: [1, -1], mood: 'laugh' }, {
      held: [null, (h) => {
        const orange = near(h.look, 26, 0.56);
        h.ball(orange, 0.03, -0.11, 0.115);
        h.arc(h.look.ink, 0.011, -0.1, -0.11, 0.13, -0.8, 0.8);
        h.line(h.look.ink, 0.011, [0.0, -0.22], [0.06, 0]);
      }],
    }),
  },
  { // A dancer in a stiff skirt
    lift: 0.36,
    dress: (wear) => { Object.assign(wear, { legs: 'bare', style: 2, sleeve: 0, build: 0.88, cloth: 0 }); },
    draw: (pen, wear) => drawPerson(pen, { ...wear, shoe: wear.top }, { hip: [0, -0.48], neck: [0.03, -0.8], hands: [[-0.24, -1.0], [0.32, -0.92]], feet: [[-0.44, -0.4], [0.44, -0.44]], legs: [-1, -1], arms: [-1, 1], mood: 'shut', point: true }, {
      chest: (c) => {
        const tulle = lerpColor(wear.top, pen.look.pale, 0.62);
        c.ball(tulle, 0, 0.31, 0.27, 0.075);
        c.ball(lerpColor(tulle, wear.top, 0.3), 0, 0.29, 0.2, 0.05);
      },
    }),
  },
  { // Turns pancakes
    lift: 0.24,
    dress: (wear, look) => { Object.assign(wear, { hat: 'baker', hatColor: look.pale, legs: 'trousers', cloth: 0, build: 1.25 }); },
    draw: (pen, wear) => {
      const { look } = pen;
      drawPerson(pen, wear, { hip: [-0.04, -0.44], neck: [-0.02, -0.75], hands: [[-0.26, -0.9], [0.26, -0.68]], feet: [[-0.2, -0.16], [0.1, -0.04]], arms: [1, -1], nod: -0.2, mood: 'open' }, {
        chest: (c) => c.box(look.pale, -0.07, 0.1, 0.15, 0.24, 0.03, 0.012),
        held: [null, (h) => {
          h.line(look.ink, 0.03, [0, 0], [0.16, -0.02]);
          h.box(lerpColor(look.ink, look.pale, 0.16), 0.14, -0.06, 0.26, 0.06, [0, 0, 0.05, 0.05]);
        }],
      });
      const dough = near(look, 40, 0.74);
      for (const [x, y, t] of [[0.46, -1.0, -0.3], [0.6, -1.22, 0.4]]) {
        pen.ball(deep(look, dough, 0.3), x, y + 0.016, 0.1, 0.034, t);
        pen.disc(dough, x, y, 0.09, 0.026, t);
      }
    },
  },
  { // Handstand
    lift: -0.26,
    wide: 0.24,
    dress: (wear) => { wear.legs = 'trousers'; },
    draw: (pen, wear) => spun(pen, Math.PI, (p) => drawPerson(p, wear, { hip: [0, -0.5], neck: [0, -0.81], hands: [[-0.14, -1.09], [0.14, -1.09]], feet: [[-0.3, -0.16], [0.22, -0.1]], face: 0, mood: 'puff' }), 0.56),
  },
  { // Two children hold on to each other
    lift: 0.3,
    draw: (pen, wear, more) => {
      for (const s of [-1, 1]) pen.at(s * 0.25, s * 0.04, 0.74, (p) => drawPerson(p, { ...(s < 0 ? wear : more(1)), child: true, legs: s < 0 ? 'shorts' : 'skirt' }, { hip: [0, -0.42], neck: [s * -0.02, -0.72], hands: s < 0 ? [[-0.26, -0.96], [0.33, -0.72]] : [[-0.33, -0.76], [0.26, -0.96]], feet: [[-0.2, -0.12], [0.18, -0.1]], face: 0, mood: 'laugh' }));
    },
  },
  { // A cat that did not want to come
    lift: 0.38,
    draw: (pen, wear) => {
      const { look } = pen;
      const coat = distinct(wear.top, [lerpColor(near(look, 28, 0.6), look.pale, 0.1), lerpColor(look.ink, look.pale, 0.62)], 40);
      const mark = deep(look, coat, 0.45);
      pen.limb(coat, [[-0.3, -0.44], [-0.46, -0.6], [-0.4, -0.84]], [0.06, 0.075, 0.03]);
      for (const [x, tx, ty] of [[-0.24, -0.46, -0.16], [-0.16, -0.2, -0.08], [0.16, 0.26, -0.1], [0.24, 0.52, -0.2]]) {
        pen.limb(coat, [[x, -0.42], [tx, ty]], [0.07, 0.045]);
        for (const k of [-0.02, 0.02]) pen.line(look.pale, 0.012, [tx + k, ty + 0.03], [tx + k * 1.4, ty + 0.075]);
      }
      const fur = Array.from({ length: 22 }, (_, i): Dot => {
        const [x, y] = polar(i % 2 ? 1 : 1.14, (i / 22) * TAU);
        return [x * 0.33, -0.44 + y * 0.15];
      });
      pen.poly(coat, fur);
      for (const x of [-0.2, -0.08, 0.04]) pen.limb(mark, [[x, -0.59], [x + 0.02, -0.44]], [0.02, 0.006], 0);
      pen.at(0.28, -0.62, 0.17, (head) => {
        for (const s of [-1, 1]) head.poly(coat, [[s * 0.95, -0.1], [s * 1.02, -1.15], [s * 0.2, -0.8]]);
        head.ball(coat, 0, 0, 1.06, 0.9);
        for (const s of [-1, 1]) {
          head.ball(near(look, 70, 0.82), s * 0.42, -0.1, 0.32, 0.34, 0, 0.08);
          head.disc(look.ink, s * 0.42, -0.1, 0.1, 0.1);
        }
        head.disc(look.ink, 0, 0.46, 0.17, 0.2);
        for (const s of [-1, 1]) for (const k of [-1, 1]) head.line(inkOn(head, coat), 0.05, [s * 0.6, 0.3 + k * 0.08], [s * 1.5, 0.2 + k * 0.3]);
      }, 0, false, 0.12);
    },
  },
  { // Reads the newspaper all the same
    lift: -0.18,
    wide: 0.4,
    dress: (wear) => { Object.assign(wear, { style: 6, build: 1.3, legs: 'trousers' }); },
    draw: (pen, wear) => {
      const { look } = pen;
      drawPerson(pen, wear, { hip: [-0.16, -0.12], neck: [-0.14, -0.44], hands: [[0.12, -0.36], [0.1, -0.32]], feet: [[0.06, -0.03], [0.3, -0.05]], arms: [1, 1], nod: 0.14 });
      pen.poly(look.pale, [[0.09, -0.24], [0.06, -0.54], [0.2, -0.5], [0.36, -0.56], [0.38, -0.26], [0.23, -0.2]], 0.014);
      for (let i = 0; i < 4; i++) for (const [a, b] of [[0.1, 0.18], [0.24, 0.34]]) pen.line(lerpColor(look.ink, look.pale, 0.35), 0.012, [a + 0.005 * i, -0.46 + i * 0.06], [b, -0.45 + i * 0.06]);
    },
  },
];

function drawSock(pen: Pen, color: string, trim: string) {
  pen.form(color, (c) => {
    c.moveTo(-0.5, -1);
    c.lineTo(0.35, -1);
    c.lineTo(0.38, 0);
    c.quadraticCurveTo(1.3, 0.2, 1.2, 0.72);
    c.quadraticCurveTo(0.5, 1, -0.3, 0.72);
    c.quadraticCurveTo(-0.62, 0.3, -0.5, -1);
  });
  for (const y of [-0.72, -0.36]) pen.line(trim, 0.18, [-0.42, y], [0.28, y]);
  pen.disc(trim, 0.92, 0.54, 0.24, 0.22);
}

// scheme-mode: semantic — foregrounds for pads and clothes, their dark tones for the nets
export const trampolineNetJumpers: PatternGenerator = {
  name: 'trampoline-net-jumpers',
  displayName: 'Trampoline Net Jumpers',
  description:
    'A trampoline park where every woven net bends under its jumper: star jumps, somersaults, a grandmother in the splits, a flying dog, a wedding couple, lost socks and somebody who sticks to the wall.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bounce = getParam(options, paramDefs, 'bounce');
    const jumpers = getParam(options, paramDefs, 'jumpers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.29 * getParam(options, paramDefs, 'matSize'), 46);
    const [slideX, slideY, firstJump, firstHue, stepRoll] = rolls(forkRand(rand), 5);
    const stride = pick([2, 5, 6, 7, 12, 13, 14, 17], stepRoll);
    const matAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.017);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = CELL;
    const [offX, offY] = [(slideX - 0.5) * across, 0.42 + (slideY - 0.5) * 0.36];
    const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const pads = colors.map((color) => toned(look, color, night ? 0.5 : look.single ? 0.66 : 0.6));
    const nets = colors.map((color) => toned(look, look.single ? color : lerpColor(near(look, 225, 0.3), color, 0.3), night ? 0.2 : 0.2));

    const cells: { x: number; y: number; row: number; col: number; net: string; push: Push; jump: Jump | null; turn: boolean; wall: boolean; own: number[] }[] = [];
    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const y = offY + row * down;
      const shift = offX + row * down * LEAN;
      for (let col = Math.floor((-halfX - shift) / across) - 1; col <= Math.ceil((halfX - shift) / across) + 1; col++) {
        const own = rolls(matAt(row, col), 12);
        const index = wrap(col * stride + row * 8 + Math.floor(firstJump * JUMPS.length), JUMPS.length);
        const wall = wrap(col + row * 3 + Math.floor(firstHue * 211), 8) === 0;
        const there = wall || own[0] < jumpers;
        const jump = there && !wall ? JUMPS[index] : null;
        const lift = jump?.lift ?? 0;
        const push: Push = {
          u: (own[1] - 0.5) * 0.5,
          v: 0.36 + (own[2] - 0.5) * 0.3,
          deep: jump ? (lift < 0 ? -lift * bounce : -0.1 * bounce * own[3]) : 0,
          ring: jump && lift >= 0 ? 0.075 * bounce : 0.03 * bounce,
          wide: jump?.wide ?? 0.36,
        };
        const hue = wrap(col + row * 2 + Math.floor(firstHue * 7), colors.length);
        // Every third net is pale, so that light and dark clothes both get their stage
        const bright = wrap(col + row, 3) === 0;
        const net = bright ? toned(look, look.single ? pale : lerpColor(pads[hue], pale, 0.5), night ? 0.62 : 0.86) : nets[hue];
        cells.push({ x: shift + col * across, y, row, col, net, push, jump, turn: own[4] < 0.5, wall, own });
        pen.at(cells[cells.length - 1].x, y, 1, (mat) => drawMat(mat, {
          net,
          check: bright ? lerpColor(net, pads[hue], 0.42) : lerpColor(net, night ? pale : pads[hue], night ? 0.15 : 0.32),
          thread: bright ? withAlpha(deep(look, pads[hue], 0.6), 0.6) : withAlpha(lerpColor(pale, pads[hue], 0.25), night ? 0.5 : 0.62),
          pad: pads[wrap(hue + 1, pads.length)],
          spring: lerpColor(pale, ink, 0.2),
          hole: lerpColor(ink, net, 0.3),
        }, push));
      }
    }

    const dressed = (row: number, col: number, k: number, net: string) => {
      const wear = wearOf(look, wearAt(row, col, k), net, [...colors.map((color) => toned(look, color, night ? 0.62 : 0.56)), lerpColor(pale, colors[0], 0.1)]);
      wear.shoe = distinct(wear.low, [wear.trim, pale], 60);
      return wear;
    };
    for (const { x, y, row, col, net, push, jump, turn, wall, own } of cells) {
      if (wall) {
        // The sticky wall at the back of a mat
        const cloth = pads[wrap(col + row, pads.length)];
        const [back, half] = [y - CELL[1] / 2 + 0.05, 0.8];
        const lean = -CELL[1] / 2 * LEAN;
        pen.at(x + lean, back, 1, (panel) => {
          panel.box(deep(look, cloth, 0.25), -half - 0.05, -1.32, half * 2 + 0.1, 1.36, 0.07);
          panel.box(cloth, -half + 0.03, -1.24, half * 2 - 0.06, 1.2, 0.05);
          const hook = deep(look, cloth, 0.3);
          for (let j = 0; j < 9; j++) for (let i = 0; i < 13; i++) panel.line(hook, 0.014, [-half + 0.12 + i * 0.118 + (j % 2) * 0.05, -1.14 + j * 0.128], [-half + 0.15 + i * 0.118 + (j % 2) * 0.05, -1.17 + j * 0.128]);
          for (const s of [-1, 1]) panel.box(lerpColor(ink, pale, 0.5), s * half - 0.045 + s * 0.05, -1.36, 0.09, 1.44, 0.03);
          const wear = dressed(row, col, 0, cloth);
          panel.at((own[5] - 0.5) * 0.3, -0.06, 1.08, (p) => spun(p, pick([0.5, -2.7, -0.7, 1.7, 0.1], own[6]), (q) => drawPerson(q, { ...wear, legs: 'trousers', sleeve: 0.95 }, { hip: [0, -0.5], neck: [0, -0.81], hands: [[-0.31, -0.94], [0.32, -0.76]], feet: [[-0.26, -0.13], [0.24, -0.1]], face: 0, mood: own[7] < 0.5 ? 'open' : 'laugh' })));
        });
        const helper = dressed(row, col, 1, net);
        const [hx, hy] = spot(0.55, 0.1);
        pen.disc(withAlpha(ink, 0.45), x + hx, y + hy, 0.2, 0.06);
        pen.at(x + hx, y + hy, 0.78, (p) => drawPerson(p, { ...helper, child: true }, { hip: [0.03, -0.42], neck: [-0.02, -0.72], hands: [[-0.22, -0.92], [-0.18, -0.98]], feet: [[-0.06, 0], [0.12, 0]], face: -1, nod: 0.25, mood: 'laugh' }));
        continue;
      }
      const [px, py] = spot(push.u, push.v);
      const down2 = sag(push, push.u, push.v);
      if (!jump) {
        // Nobody here: shoes that wait on the pad
        const shoe = pads[wrap(col, pads.length)];
        for (const k of [0, 1]) pen.at(x + 0.3 + k * 0.16, y + CELL[1] / 2 - 0.06 + k * 0.02, 0.075, (p) => {
          p.form(shoe, (c) => {
            c.moveTo(-0.9, -0.9);
            c.lineTo(0, -0.9);
            c.quadraticCurveTo(0.4, -0.2, 1.1, -0.1);
            c.lineTo(1.1, 0.4);
            c.lineTo(-0.9, 0.4);
            c.closePath();
          }, 0.2);
          p.flat(pale, -0.95, 0.25, 2.1, 0.3, 0.1);
        });
        continue;
      }
      const lift = jump.lift > 0 ? jump.lift * bounce * (0.62 + own[8] * 0.4) : 0;
      pen.disc(withAlpha(ink, 0.5), x + px, y + py + down2 + 0.01, jump.lift > 0 ? 0.3 - lift * 0.12 : 0.24, jump.lift > 0 ? 0.09 - lift * 0.03 : 0.07);
      const wear = dressed(row, col, 0, net);
      jump.dress?.(wear, look);
      // Landing jumpers sink in with the net
      pen.at(x + px, y + py + down2 - lift, 1.1, (body) => jump.draw(body, wear, (n) => dressed(row, col, n, net)), 0, turn);
      if (jump.lift > 0 && own[9] < 0.42) {
        const side = turn ? 1 : -1;
        const tone = pads[wrap(col * 2 + row, pads.length)];
        for (const k of [0, 1]) pen.at(x + px + side * (0.5 + k * 0.17), y + py - lift - 0.12 - k * 0.32 - own[10] * 0.2, 0.085, (p) => drawSock(p, tone, distinct(tone, [pale, ink], 80)), side * (0.5 + k * 1.3) + own[11], turn, 0.16);
      } else if (jump.lift > 0) for (const s of [-1, 0, 1]) pen.line(withAlpha(distinct(net, [pale, ink], 90), 0.8), 0.016, [x + px + s * 0.09, y + py - lift * 0.8 + Math.abs(s) * 0.04], [x + px + s * 0.12, y + py - 0.05]);
    }
    ctx.restore();
  },
};
