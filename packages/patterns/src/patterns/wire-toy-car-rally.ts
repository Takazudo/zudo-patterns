import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'carSize', label: 'Car Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1.05 },
  { type: 'slider', key: 'wireDetail', label: 'Wire Detail', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'village', label: 'Village', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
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

// ── Small helpers ─────────

const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];

// ── Bent wire ─────────

interface Yard {
  look: Look;
  red: string;
  gold: string;
  green: string;
  blue: string;
  pink: string;
  plum: string;
  steel: string;
  wood: string;
  white: string;
  road: string;
  brights: readonly string[];
}

/** Bends wire into things. As a shadow it bends the same things in one flat colour. */
class Smith {
  constructor(
    readonly pen: Pen,
    readonly tone: string,
    readonly steel: string,
    readonly detail: number,
    readonly caps: readonly string[],
    readonly shade?: string,
  ) {}
  /** One wire from point to point. At every bend it makes a loop, as wire does when it is turned round the pliers. */
  wire(points: readonly Dot[], { color = this.steel, wide = 0.026, closed = false, loops = false, round = false }: { color?: string; wide?: number; closed?: boolean; loops?: boolean; round?: boolean } = {}) {
    const { pen, shade } = this;
    const trace = (c: Ctx) => {
      if (round) traceSmooth(c, points, closed);
      else {
        for (const point of points) c.lineTo(...point);
        if (closed) c.closePath();
      }
      if (loops && this.detail > 0.3) points.forEach((p, i) => {
        if (!closed && (i === 0 || i === points.length - 1)) return;
        const [a, b] = [points[(i + points.length - 1) % points.length], points[(i + 1) % points.length]];
        const [la, lb] = [Math.hypot(a[0] - p[0], a[1] - p[1]) || 1, Math.hypot(b[0] - p[0], b[1] - p[1]) || 1];
        const [ox, oy] = [-((a[0] - p[0]) / la + (b[0] - p[0]) / lb), -((a[1] - p[1]) / la + (b[1] - p[1]) / lb)];
        const far = Math.hypot(ox, oy);
        if (far < 0.35) return;
        const [x, y] = [p[0] + (ox / far) * 0.026, p[1] + (oy / far) * 0.026];
        c.moveTo(x + 0.026, y);
        c.arc(x, y, 0.026, 0, TAU);
      });
    };
    const thick = Math.max(wide, 1.7 / pen.pixel);
    if (shade) {
      pen.stroke(shade, thick, trace);
      return;
    }
    pen.stroke(deep(pen.look, color, 0.74), thick + Math.max(0.018, 1 / pen.pixel), trace);
    pen.stroke(color, thick, trace);
    if (pen.pixel > 120) pen.stroke(light(pen.look, color, 0.55), thick * 0.28, trace);
  }
  /** The side of a body, twice, with bars in between */
  frame(points: readonly Dot[], round = false) {
    const [dx, dy] = [0.1, -0.075];
    const rear = points.map(([x, y]): Dot => [x + dx, y + dy]);
    const far = this.shade ? this.tone : deep(this.pen.look, this.tone, 0.3);
    this.wire(rear, { color: far, wide: 0.024, closed: true, round });
    points.forEach((p, i) => (round ? i % 2 === 0 : true) && this.wire([p, rear[i]], { wide: 0.018 }));
    this.wire(points, { color: this.tone, wide: 0.042, closed: true, loops: !round, round });
  }
  /** A few turns that hold two wires together */
  wrap(x: number, y: number, turn = 0) {
    if (this.detail < 0.45 || this.pen.pixel < 60) return;
    for (let i = -1.5; i < 2; i++) {
      const [cx, cy] = polar(i * 0.02, turn, x, y);
      this.wire([polar(0.034, turn + 1.2, cx, cy), polar(-0.034, turn + 1.2, cx, cy)], { wide: 0.013 });
    }
  }
  /** Bottle cap with a crimped edge */
  cap(x: number, y: number, r: number, k = 0) {
    const { pen, shade } = this;
    const edge = (c: Ctx) => {
      for (let i = 0; i < 28; i++) c.lineTo(...polar(i % 2 ? r : r * 0.88, (i / 28) * TAU, x, y));
      c.closePath();
    };
    if (shade) {
      pen.form(shade, edge, 0);
      return;
    }
    const color = nth(this.caps, k);
    pen.form(color, edge, 0.02);
    pen.disc(light(pen.look, color, 0.4), x, y, r * 0.66);
    pen.disc(color, x, y, r * 0.5);
    if (k % 3 === 0) pen.facet(pen.look.pale, ...Array.from({ length: 10 }, (_, i) => polar(i % 2 ? r * 0.18 : r * 0.4, (i / 10) * TAU + 0.3, x, y)));
    else if (k % 3 === 1) pen.disc(pen.look.pale, x, y, r * 0.24);
    else for (const s of [-1, 1]) pen.disc(pen.look.pale, x + s * r * 0.2, y, r * 0.14, r * 0.3);
    pen.disc(pen.look.ink, x, y, r * 0.09);
  }
  /** Wheel of wire with spokes */
  wheel(x: number, y: number, r: number, spokes = 6) {
    for (let i = 0; i < spokes; i++) this.wire([polar(r, (i / spokes) * Math.PI, x, y), polar(-r, (i / spokes) * Math.PI, x, y)], { wide: 0.013 });
    this.wire(Array.from({ length: 18 }, (_, i) => polar(r, (i / 18) * TAU, x, y)), { color: this.tone, wide: 0.036, closed: true, round: true });
    this.cap(x, y, r * 0.3, 1);
  }
  /** A driver bent from one short wire */
  driver(x: number, y: number, lean = 0.02) {
    if (this.detail < 0.55) return;
    this.wire([[x, y], [x + lean, y - 0.11]], { wide: 0.02 });
    this.wire([[x + 0.12, y - 0.05], [x + lean, y - 0.08]], { wide: 0.016 });
    this.wire(Array.from({ length: 10 }, (_, i) => polar(0.036, (i / 10) * TAU, x + lean, y - 0.15)), { wide: 0.018, closed: true, round: true });
  }
}

interface Machine {
  /** Where the steering stick is tied on */
  tie: Dot;
  draw: (smith: Smith) => void;
}

/** About one unit long, on wheels at y = 0, driving to the right */
const MACHINES: readonly Machine[] = [
  { // Family car
    tie: [0.12, -0.44],
    draw: (s) => {
      s.driver(0.02, -0.26);
      s.frame([[-0.5, -0.12], [-0.5, -0.28], [-0.3, -0.3], [-0.2, -0.47], [0.14, -0.47], [0.26, -0.3], [0.48, -0.26], [0.5, -0.12]]);
      s.wire([[-0.3, -0.3], [0.26, -0.3]], { color: s.tone, wide: 0.03 });
      s.wire([[-0.02, -0.47], [-0.02, -0.12]], { color: s.tone, wide: 0.03 });
      s.wire([[0.42, -0.22], [0.5, -0.22]], { wide: 0.05 });
      s.wrap(-0.02, -0.3);
      for (const x of [-0.3, 0.3]) s.cap(x, -0.11, 0.115, x < 0 ? 0 : 3);
    },
  },
  { // Bus with a full roof
    tie: [0.36, -0.58],
    draw: (s) => {
      s.frame([[-0.62, -0.14], [-0.62, -0.58], [0.5, -0.58], [0.6, -0.4], [0.62, -0.14]]);
      s.wire([[-0.62, -0.34], [0.6, -0.34]], { color: s.tone, wide: 0.032 });
      for (const x of [-0.4, -0.18, 0.04, 0.26]) s.wire([[x, -0.58], [x, -0.34]], { wide: 0.024 });
      for (const x of [-0.5, -0.06, 0.16]) s.driver(x, -0.32, 0);
      s.wire(Array.from({ length: 13 }, (_, i): Dot => [-0.56 + i * 0.085, i % 2 ? -0.18 : -0.29]), { wide: 0.018 });
      s.wire([[-0.5, -0.6], [-0.5, -0.68], [0.3, -0.68], [0.3, -0.6]], { wide: 0.02, loops: true });
      if (s.detail > 0.4) {
        s.wire([[-0.42, -0.68], [-0.42, -0.8], [-0.18, -0.8], [-0.18, -0.68]], { color: s.tone, wide: 0.026, loops: true });
        s.wire(Array.from({ length: 9 }, (_, i) => polar(0.07, (i / 9) * TAU, 0.0, -0.75)), { wide: 0.024, closed: true, round: true });
      }
      for (const x of [-0.38, 0.36]) s.cap(x, -0.12, 0.125, x < 0 ? 1 : 4);
    },
  },
  { // Pick-up with a load of oranges
    tie: [0.2, -0.48],
    draw: (s) => {
      if (!s.shade) for (const [x, y] of [[-0.4, -0.34], [-0.26, -0.36], [-0.12, -0.34], [-0.33, -0.45], [-0.19, -0.45]]) s.pen.ball(near(s.pen.look, 32, 0.66), x, y, 0.075, undefined, 0, 0.022);
      s.driver(0.16, -0.27);
      s.frame([[-0.56, -0.14], [-0.56, -0.32], [0.02, -0.32], [0.06, -0.52], [0.28, -0.52], [0.36, -0.32], [0.56, -0.28], [0.58, -0.14]]);
      for (const x of [-0.42, -0.28, -0.14]) s.wire([[x, -0.32], [x, -0.14]], { wide: 0.02 });
      s.wire([[0.02, -0.32], [0.36, -0.32]], { color: s.tone, wide: 0.03 });
      s.wire([[0.02, -0.32], [0.02, -0.14]], { color: s.tone, wide: 0.03 });
      s.wrap(0.02, -0.24);
      for (const x of [-0.36, 0.36]) s.cap(x, -0.12, 0.125, x < 0 ? 2 : 5);
    },
  },
  { // Racing car
    tie: [0.02, -0.34],
    draw: (s) => {
      s.driver(-0.1, -0.26, 0.04);
      s.frame([[-0.56, -0.12], [-0.5, -0.3], [-0.24, -0.34], [0.0, -0.22], [0.36, -0.2], [0.66, -0.1]]);
      s.wire([[-0.5, -0.3], [-0.6, -0.48], [-0.4, -0.48], [-0.38, -0.34]], { color: s.tone, wide: 0.034, loops: true });
      s.wire([[-0.42, -0.14], [-0.3, -0.24], [-0.18, -0.14], [-0.06, -0.22], [0.06, -0.12], [0.2, -0.18], [0.34, -0.12]], { wide: 0.02 });
      s.cap(-0.34, -0.15, 0.15, 3);
      s.cap(0.4, -0.1, 0.1, 6);
    },
  },
  { // Tractor
    tie: [0.0, -0.52],
    draw: (s) => {
      s.driver(-0.14, -0.38);
      s.frame([[-0.2, -0.24], [-0.16, -0.42], [0.1, -0.42], [0.12, -0.36], [0.48, -0.36], [0.5, -0.14], [0.1, -0.14]]);
      s.wire([[-0.34, -0.44], [-0.32, -0.68], [0.08, -0.68], [0.08, -0.42]], { color: s.tone, wide: 0.034, loops: true });
      s.wire([[0.34, -0.36], [0.34, -0.58], [0.4, -0.62]], { wide: 0.032 });
      for (const y of [-0.3, -0.24, -0.18]) s.wire([[0.2, y], [0.46, y]], { wide: 0.016 });
      s.wheel(-0.26, -0.25, 0.25, 5);
      s.cap(0.38, -0.12, 0.125, 4);
    },
  },
  { // Bicycle with a rider who pedals
    tie: [0.28, -0.52],
    draw: (s) => {
      s.wheel(-0.32, -0.2, 0.2, 6);
      s.wheel(0.34, -0.2, 0.2, 6);
      s.wire([[-0.32, -0.2], [-0.14, -0.42], [0.22, -0.42], [0.02, -0.18], [-0.32, -0.2]], { color: s.tone, wide: 0.036, loops: true });
      s.wire([[0.34, -0.2], [0.2, -0.54], [0.32, -0.56]], { color: s.tone, wide: 0.036 });
      s.wire([[-0.14, -0.42], [-0.17, -0.5]], { wide: 0.03 });
      s.wire([[-0.24, -0.51], [-0.09, -0.51]], { color: s.tone, wide: 0.044 });
      s.wire([[0.08, -0.06], [0.08, -0.3], [-0.16, -0.54], [0.0, -0.76], [0.28, -0.58]], { wide: 0.03, round: true });
      s.wire([[-0.05, -0.28], [0.02, -0.34], [-0.16, -0.54]], { wide: 0.024, round: true });
      s.wire(Array.from({ length: 10 }, (_, i) => polar(0.075, (i / 10) * TAU, 0.05, -0.86)), { wide: 0.028, closed: true, round: true });
    },
  },
  { // Aeroplane that has not left the ground yet
    tie: [0.0, -0.46],
    draw: (s) => {
      s.wire([[-0.08, -0.36], [-0.3, -0.66], [-0.06, -0.68], [0.2, -0.38]], { color: s.shade ? s.tone : deep(s.pen.look, s.tone, 0.25), wide: 0.032, loops: true });
      s.driver(0.12, -0.42);
      s.frame([[0.52, -0.3], [0.3, -0.42], [-0.1, -0.42], [-0.6, -0.36], [-0.6, -0.3], [-0.1, -0.2], [0.34, -0.2]]);
      s.wire([[-0.46, -0.36], [-0.68, -0.62], [-0.5, -0.62], [-0.32, -0.38]], { color: s.tone, wide: 0.034, loops: true });
      s.wire([[0.2, -0.28], [-0.06, 0.02], [-0.34, 0.02], [-0.12, -0.28]], { color: s.tone, wide: 0.036, loops: true });
      if (s.detail > 0.35) for (const t of [0.3, 0.6]) s.wire([[mix(0.2, -0.06, t), mix(-0.28, 0.02, t)], [mix(-0.12, -0.34, t), mix(-0.28, 0.02, t)]], { wide: 0.018 });
      s.wire([[0.62, -0.52], [0.58, -0.4], [0.62, -0.3], [0.66, -0.2], [0.62, -0.08], [0.58, -0.2], [0.62, -0.3], [0.66, -0.4]], { wide: 0.026, closed: true, round: true });
      s.cap(0.62, -0.3, 0.045, 0);
      s.wire([[0.24, -0.2], [0.3, -0.1]], { wide: 0.026 });
      s.cap(0.31, -0.09, 0.095, 3);
    },
  },
  { // Motorcycle with a sidecar
    tie: [0.2, -0.5],
    draw: (s) => {
      s.driver(-0.1, -0.44, 0.04);
      s.wire([[-0.42, -0.14], [-0.3, -0.4], [0.0, -0.4], [0.1, -0.48], [0.24, -0.42], [0.1, -0.16], [-0.42, -0.14]], { color: s.tone, wide: 0.036, loops: true });
      s.wire([[0.46, -0.14], [0.24, -0.5], [0.16, -0.58]], { color: s.tone, wide: 0.036 });
      s.wire([[-0.2, -0.16], [-0.06, -0.3], [0.08, -0.18]], { wide: 0.024, round: true });
      s.cap(-0.42, -0.14, 0.14, 0);
      s.cap(0.46, -0.14, 0.14, 3);
      s.frame([[-0.26, -0.05], [-0.32, -0.24], [-0.02, -0.24], [0.16, -0.06]]);
      s.cap(-0.08, -0.06, 0.08, 1);
    },
  },
  { // Fire engine
    tie: [0.34, -0.5],
    draw: (s) => {
      s.driver(0.32, -0.3);
      s.frame([[-0.58, -0.14], [-0.58, -0.36], [0.18, -0.36], [0.2, -0.54], [0.46, -0.54], [0.54, -0.34], [0.56, -0.14]]);
      s.wire([[0.2, -0.34], [0.54, -0.34]], { color: s.tone, wide: 0.03 });
      for (const k of [0, 0.1]) s.wire([[-0.6, -0.44 - k], [0.32, -0.7 - k]], { wide: 0.024 });
      for (let i = 0; i < 8; i++) {
        const t = (i + 0.5) / 8;
        s.wire([[mix(-0.6, 0.32, t), mix(-0.44, -0.7, t)], [mix(-0.6, 0.32, t), mix(-0.54, -0.8, t)]], { wide: 0.018 });
      }
      s.wire(Array.from({ length: 20 }, (_, i) => polar(0.03 + i * 0.0035, i * 0.9, -0.2, -0.24)), { wide: 0.018, round: true });
      for (const x of [-0.38, 0.36]) s.cap(x, -0.12, 0.125, x < 0 ? 5 : 2);
    },
  },
  { // Giraffe on wheels, the slowest
    tie: [0.02, -0.38],
    draw: (s) => {
      s.wire([[-0.42, -0.12], [-0.4, -0.38], [0.14, -0.42], [0.34, -0.84], [0.56, -0.8], [0.54, -0.72], [0.4, -0.72], [0.28, -0.3], [0.3, -0.12]], { color: s.tone, wide: 0.042, loops: true });
      s.wire([[-0.22, -0.12], [-0.22, -0.26], [0.12, -0.26], [0.14, -0.12]], { color: s.tone, wide: 0.034, loops: true });
      s.wire([[0.36, -0.86], [0.34, -0.94]], { wide: 0.022 });
      s.wire([[-0.4, -0.38], [-0.52, -0.3], [-0.5, -0.2]], { wide: 0.022, round: true });
      for (const [x, y] of [[-0.26, -0.33], [-0.1, -0.34], [0.06, -0.35], [0.22, -0.48], [0.28, -0.62]]) s.wire(Array.from({ length: 7 }, (_, i) => polar(0.034, (i / 7) * TAU, x, y)), { wide: 0.017, closed: true, round: true });
      s.wire([[-0.5, -0.1], [0.42, -0.1]], { wide: 0.03 });
      for (const x of [-0.36, 0.28]) s.cap(x, -0.09, 0.095, x < 0 ? 6 : 1);
    },
  },
];

// ── Painted walls. All of the ornament is made up here. ─────────

type Paint = (pen: Pen, w: number, h: number, colors: readonly string[], line: string) => void;

/** Each fills a panel from 0, 0 to w, h and is the same on both sides */
const PAINTS: readonly Paint[] = [
  (pen, w, h, colors, line) => { // Steps round a window that is not there
    for (let k = 0; k < 4; k++) {
      const [dx, dy] = [(w / 2) * (1 - k * 0.25), (h / 2) * (1 - k * 0.25)];
      const steps: Dot[] = [[-1, -0.4], [-0.66, -0.4], [-0.66, -0.72], [-0.33, -0.72], [-0.33, -1], [0.33, -1], [0.33, -0.72], [0.66, -0.72], [0.66, -0.4], [1, -0.4]];
      pen.poly(nth(colors, k), [...steps, ...steps.map(([x, y]): Dot => [-x, -y])].map(([x, y]): Dot => [w / 2 + x * dx, h / 2 + y * dy]), 0.022);
    }
    pen.ball(line, w / 2, h / 2, 0.03, undefined, 0, 0);
  },
  (pen, w, h, colors, line) => { // Peaks in three rows
    for (let j = 0; j < 3; j++) for (let i = 0; i < 4; i++) {
      const [x, y] = [(i * w) / 4, ((j + 1) * h) / 3];
      pen.poly(nth(colors, i === 0 || i === 3 ? j : j + 1), [[x, y], [x + w / 8, y - h / 3], [x + w / 4, y]], 0.018);
      pen.line(line, 0.014, [x + w / 8, y - h * 0.05], [x + w / 8, y - h * 0.17]);
    }
  },
  (pen, w, h, colors, line) => { // Fans from the corners
    for (const [sx, sy] of [[0, 0], [1, 1], [0, 1], [1, 0]]) for (let k = 0; k < 3; k++) {
      const r = Math.min(w, h) * (0.5 - k * 0.15);
      const from = sx === 0 ? (sy === 0 ? 0 : -Math.PI / 2) : sy === 0 ? Math.PI / 2 : Math.PI;
      pen.form(nth(colors, k + (sx === sy ? 0 : 1)), (c) => {
        c.moveTo(sx * w, sy * h);
        c.arc(sx * w, sy * h, r, from, from + Math.PI / 2);
        c.closePath();
      }, 0.018);
    }
    pen.poly(line, [[w / 2, h * 0.36], [w * 0.56, h / 2], [w / 2, h * 0.64], [w * 0.44, h / 2]], 0);
  },
  (pen, w, h, colors) => { // Combs and bars
    pen.flat(nth(colors, 0), 0, 0, w, h);
    for (let i = 0; i < 7; i++) {
      const x = (i / 7) * w;
      const tall = h * [0.3, 0.55, 0.8, 0.95, 0.8, 0.55, 0.3][i];
      pen.box(nth(colors, 1 + Math.abs(3 - i)), x + w * 0.02, (h - tall) / 2, w * 0.1, tall, 0, 0.018);
    }
  },
  (pen, w, h, colors, line) => { // One big eye of diamonds
    for (let k = 0; k < 4; k++) {
      const s = 1 - k * 0.24;
      pen.poly(nth(colors, k + 1), [[w / 2 - (w / 2) * s, h / 2], [w / 2, h / 2 - (h / 2) * s], [w / 2 + (w / 2) * s, h / 2], [w / 2, h / 2 + (h / 2) * s]], 0.02);
    }
    for (const [x, y] of [[0.1, 0.14], [0.9, 0.14], [0.1, 0.86], [0.9, 0.86]]) pen.ball(line, x * w, y * h, 0.026, undefined, 0, 0);
  },
];

function panel(pen: Pen, yard: Yard, x: number, y: number, w: number, h: number, kind: number, k: number) {
  const colors = [0, 1, 2, 3].map((i) => (i === 2 ? yard.white : nth(yard.brights, k + i)));
  pen.box(yard.white, x, y, w, h, 0, 0.024);
  pen.at(x, y, 1, (p) => p.clip((c) => c.rect(0, 0, w, h), () => nth(PAINTS, kind)(p, w, h, colors, yard.look.ink)));
  pen.stroke(yard.look.ink, 0.022, (c) => c.rect(x, y, w, h));
}

/** Its foot stands on y = 0, in the middle */
function house(pen: Pen, yard: Yard, kind: number, k: number, own: readonly number[], painted: boolean) {
  const { look, white, wood, steel, green } = yard;
  const base = nth(yard.brights, k + 1);
  const wall = lerpColor(white, nth(yard.brights, k), 0.12);
  const door = (x: number, tall = 0.42) => {
    pen.box(nth(yard.brights, k + 2), x - 0.11, -tall, 0.22, tall, [0.02, 0.02, 0, 0], 0.024);
    pen.line(look.ink, 0.013, [x, -tall], [x, 0]);
    pen.disc(look.ink, x + 0.03, -tall * 0.5, 0.012);
  };
  const paint = Math.floor(own[0] * 5) + k;
  if (kind === 0) { // Flat roof with steps
    const [w, h] = [1.34, 0.72];
    pen.poly(wall, [[-w / 2, 0], [-w / 2, -h], [-0.42, -h], [-0.42, -h - 0.1], [-0.2, -h - 0.1], [-0.2, -h - 0.2], [0.2, -h - 0.2], [0.2, -h - 0.1], [0.42, -h - 0.1], [0.42, -h], [w / 2, -h], [w / 2, 0]], 0.03);
    pen.flat(base, -w / 2 + 0.01, -0.13, w - 0.02, 0.12);
    if (painted) {
      for (const s of [-1, 1]) panel(pen, yard, s * 0.42 - 0.2, -h + 0.1, 0.4, 0.44, paint, k);
      panel(pen, yard, -0.16, -h - 0.12, 0.32, 0.2, paint + 2, k + 1);
    } else for (const s of [-1, 1]) pen.box(deep(look, wall, 0.7), s * 0.42 - 0.08, -0.48, 0.16, 0.16, 0, 0.022);
    door(0, 0.46);
  } else if (kind === 1) { // Round, with a roof of grass
    const straw = near(look, 40, 0.56);
    pen.form(wall, (c) => {
      c.moveTo(-0.42, 0);
      c.lineTo(-0.42, -0.5);
      c.lineTo(0.42, -0.5);
      c.lineTo(0.42, 0);
      c.quadraticCurveTo(0, 0.06, -0.42, 0);
    });
    if (painted) {
      for (const [x, w] of [[-0.41, 0.27], [0.14, 0.27]]) panel(pen, yard, x, -0.4, w, 0.24, paint + 1, k);
      for (let i = 0; i < 8; i++) pen.facet(i % 2 ? base : white, [-0.41 + i * 0.103, -0.02], [-0.36 + i * 0.103, -0.12], [-0.31 + i * 0.103, -0.02]);
    }
    door(0, 0.4);
    const roof = (c: Ctx) => {
      c.moveTo(-0.6, -0.4);
      c.quadraticCurveTo(-0.2, -0.76, -0.03, -1.0);
      c.lineTo(0.03, -1.0);
      c.quadraticCurveTo(0.2, -0.76, 0.6, -0.4);
      for (let i = 0; i < 10; i++) c.lineTo(0.6 - (i + 0.5) * 0.12, i % 2 ? -0.36 : -0.42);
      c.closePath();
    };
    pen.form(straw, roof);
    pen.clip(roof, () => {
      for (let i = -6; i < 7; i++) pen.line(deep(look, straw, 0.26), 0.014, [i * 0.015, -0.98], [i * 0.1, -0.36]);
      for (const y of [-0.8, -0.62]) pen.curve(deep(look, straw, 0.4), 0.02, [[-0.5, y + 0.02], [0, y + 0.06], [0.5, y + 0.02]]);
    });
    pen.ball(base, 0, -1.01, 0.045);
  } else if (kind === 2) { // Yard wall, a tree and washing
    pen.limb(wood, [[-0.1, 0], [-0.06, -0.4], [-0.16, -0.7]], [0.06, 0.045, 0.03]);
    pen.limb(wood, [[-0.06, -0.4], [0.14, -0.66]], [0.035, 0.025]);
    for (const [x, y, r] of [[-0.3, -0.72, 0.2], [0.18, -0.74, 0.2], [-0.06, -0.86, 0.24]]) pen.ball(green, x, y, r);
    for (const [x, y] of [[-0.3, -0.78], [-0.05, -0.92], [0.2, -0.8], [0.06, -0.72], [-0.16, -0.7]]) pen.ball(near(look, 32, 0.66), x, y, 0.035, undefined, 0, 0.016);
    pen.box(wall, -0.66, -0.4, 1.32, 0.4, 0.02);
    pen.box(base, -0.7, -0.46, 1.4, 0.09, 0.03);
    if (painted) for (let i = 0; i < 3; i++) panel(pen, yard, -0.6 + i * 0.42, -0.32, 0.36, 0.24, paint + (i === 1 ? 1 : 0), k + (i === 1 ? 1 : 0));
  } else { // Gable and a roof of tin
    const [w, h] = [1.1, 0.56];
    pen.poly(wall, [[-w / 2, 0], [-w / 2, -h], [0, -h - 0.3], [w / 2, -h], [w / 2, 0]], 0.03);
    if (painted) {
      for (const s of [-1, 1]) panel(pen, yard, s * 0.35 - 0.15, -0.5, 0.3, 0.34, paint, k);
      pen.clip((c) => {
        for (const [x, y] of [[-0.4, -h - 0.02], [0, -h - 0.25], [0.4, -h - 0.02]]) c.lineTo(x, y);
        c.closePath();
      }, () => {
        const top = Math.floor(own[1] * 3);
        for (let i = 0; i < 5; i++) {
          if (top === 0) pen.arc(nth(yard.brights, k + i), 0.045, 0, -h, 0.05 + i * 0.05, Math.PI, 0);
          else if (top === 1) for (const s of [-1, 1]) pen.poly(i % 2 ? white : nth(yard.brights, k + i), [[s * i * 0.085, -h], [s * (i + 1) * 0.085, -h], [0, -h - 0.27]], 0.016);
          else pen.poly(i % 2 ? white : nth(yard.brights, k + i), [[-0.4 + i * 0.075, -h], [0, -h - 0.25 + i * 0.045], [0.4 - i * 0.075, -h]], 0.016);
        }
      });
    }
    pen.flat(base, -w / 2 + 0.01, -0.1, w - 0.02, 0.09);
    door(0, 0.44);
    for (const s of [-1, 1]) {
      pen.line(look.ink, 0.1, [s * (w / 2 + 0.08), -h + 0.05], [0, -h - 0.31]);
      pen.line(steel, 0.066, [s * (w / 2 + 0.08), -h + 0.05], [0, -h - 0.31]);
    }
  }
}

// ── The people and the animals of the village ─────────

const RUNS: readonly Pick<Pose, 'hip' | 'neck' | 'feet'>[] = [
  { hip: [-0.02, -0.46], neck: [0.09, -0.76], feet: [[-0.3, -0.16], [0.2, 0]] },
  { hip: [-0.02, -0.47], neck: [0.07, -0.78], feet: [[0.26, -0.09], [-0.17, 0]] },
  { hip: [-0.02, -0.52], neck: [0.08, -0.82], feet: [[-0.3, -0.24], [0.28, -0.1]] },
  { hip: [-0.02, -0.45], neck: [0.1, -0.75], feet: [[0.06, -0.12], [-0.02, 0]] },
];

function dust(pen: Pen, color: string, x: number, y: number, size: number) {
  pen.form(color, (c) => {
    for (const [dx, dy, r] of [[0, 0, 0.09], [-0.12, -0.03, 0.12], [-0.27, 0, 0.09], [-0.14, 0.03, 0.09]]) {
      c.moveTo(x + (dx + r) * size, y + dy * size);
      c.arc(x + dx * size, y + dy * size, r * size, 0, TAU);
    }
  }, 0);
  pen.arc(deep(pen.look, color, 0.16), 0.014, x - 0.12 * size, y - 0.03 * size, 0.07 * size, 2.6, 5.4);
}

function hen(pen: Pen, { look, red, gold }: Yard, x: number, y: number, size: number, color: string, flies: boolean, mirror = false) {
  pen.at(x, y, size, (p) => {
    for (const [a, b] of flies ? [[-0.2, -0.06], [0.02, 0.0]] : [[-0.02, 0.08], [0.08, 0.0]]) p.line(gold, 0.04, [a * 0.4, -0.3], [a, -0.06 - b], [a + 0.1, -0.05 - b]);
    p.blob(color, [[-0.52, -0.72], [-0.3, -0.5], [0.0, -0.52], [0.18, -0.84], [0.36, -0.82], [0.36, -0.52], [0.2, -0.26], [-0.12, -0.2], [-0.4, -0.36]]);
    for (const k of [0, 1, 2]) p.limb(deep(look, color, 0.3 + k * 0.1), [[-0.34, -0.46], [-0.56 - k * 0.04, -0.62 - k * 0.12]], [0.07, 0.03], 0.03);
    if (flies) p.blob(deep(look, color, 0.16), [[-0.06, -0.44], [-0.22, -0.92], [-0.04, -1.04], [0.14, -0.6]]);
    else p.blob(deep(look, color, 0.16), [[-0.22, -0.46], [0.06, -0.46], [0.08, -0.32], [-0.16, -0.3]]);
    p.blob(red, [[0.18, -0.84], [0.2, -0.98], [0.28, -0.9], [0.34, -0.98], [0.38, -0.82]], 0.03);
    p.poly(gold, [[0.36, -0.76], [0.52, -0.7], [0.36, -0.65]], 0.03);
    p.disc(look.ink, 0.29, -0.74, 0.03);
  }, 0, mirror, 0.05);
}

function goat(pen: Pen, yard: Yard) {
  const { look, white, red, gold, blue } = yard;
  const coat = white;
  const horn = lerpColor(look.ink, look.pale, 0.42);
  pen.at(0, 0, 0.86, (p) => {
    p.limb(deep(look, coat, 0.2), [[-0.3, -0.42], [-0.44, -0.24], [-0.62, -0.18]], [0.07, 0.045, 0.03]);
    p.limb(deep(look, coat, 0.2), [[0.26, -0.42], [0.46, -0.3], [0.56, -0.14]], [0.06, 0.04, 0.03]);
    p.limb(coat, [[-0.42, -0.58], [-0.54, -0.68], [-0.52, -0.76]], [0.05, 0.05, 0.02]);
    const body: Dot[] = [[-0.44, -0.56], [-0.2, -0.64], [0.14, -0.62], [0.34, -0.7], [0.42, -0.48], [0.2, -0.34], [-0.2, -0.32], [-0.42, -0.4]];
    p.blob(coat, body);
    p.clip((c) => traceSmooth(c, body), () => {
      p.disc(near(look, 24, 0.42), -0.24, -0.62, 0.2, 0.16);
      p.disc(near(look, 24, 0.42), 0.12, -0.38, 0.12, 0.1);
    });
    p.limb(coat, [[-0.36, -0.42], [-0.3, -0.24], [-0.44, -0.08]], [0.08, 0.05, 0.03]);
    p.limb(coat, [[0.3, -0.42], [0.5, -0.36], [0.66, -0.26]], [0.07, 0.045, 0.03]);
    for (const [x, y] of [[-0.64, -0.17], [0.57, -0.12], [-0.45, -0.06], [0.68, -0.24]]) p.ball(look.ink, x, y, 0.035, undefined, 0, 0);
    p.limb(coat, [[0.3, -0.6], [0.46, -0.84]], [0.11, 0.08]);
    for (const x of [0, 0.07]) p.curve(horn, 0.045, [[0.46 + x, -0.98], [0.42 + x, -1.12], [0.28 + x, -1.18]]);
    p.blob(coat, [[0.4, -0.98], [0.56, -1.0], [0.8, -0.82], [0.78, -0.74], [0.56, -0.76], [0.42, -0.84]]);
    p.blob(coat, [[0.42, -0.94], [0.24, -0.96], [0.2, -0.86], [0.38, -0.86]]);
    p.limb(coat, [[0.64, -0.75], [0.62, -0.62]], [0.045, 0.01]);
    p.arc(look.ink, 0.024, 0.58, -0.88, 0.035, Math.PI, 0);
    p.arc(look.ink, 0.018, 0.72, -0.82, 0.05, 0.5, 2.2);
    // Somebody's scarf, and the lead
    p.limb(red, [[0.28, -0.7], [0.46, -0.66]], [0.055, 0.055]);
    p.limb(red, [[0.28, -0.7], [0.06, -0.82], [-0.14, -0.78]], [0.05, 0.045, 0.05]);
    for (const [x, y, k] of [[0.02, -0.8, gold], [0.16, -0.76, blue]] as const) p.disc(k, x, y, 0.024);
  }, -0.06);
}

interface Rally {
  yard: Yard;
  smith: (pen: Pen, k: number, shade?: boolean) => Smith;
  size: number;
  cloud: string;
  shadow: string;
  wear: (k: number, hat?: Hat) => Wear;
  own: readonly number[];
}

/** A child runs behind and steers with a long stick */
function racer(pen: Pen, rally: Rally, k: number) {
  const { yard: { look }, size, cloud, shadow, own } = rally;
  const machine = nth(MACHINES, k);
  const x = 0.36;
  const tall = 0.92 + own[1] * 0.12;
  const run_ = RUNS[Math.floor(own[0] * RUNS.length)];
  const [wheelX, wheelY] = [-0.66 + 0.3 * tall, -0.57 * tall];
  const tie: Dot = [x + machine.tie[0] * size, machine.tie[1] * size];
  pen.disc(shadow, -0.68, 0.0, 0.26, 0.05);
  // The wire throws its shadow to the front
  const { ctx } = pen;
  ctx.save();
  ctx.translate(x, 0);
  ctx.transform(1, 0, -0.45, -0.3, 0, 0);
  ctx.scale(size, size);
  machine.draw(rally.smith(new Pen(ctx, look, pen.pixel * size, pen.rim), k, true));
  ctx.restore();
  for (const [dx, dy, s] of [[-0.62, -0.03, 0.8], [-0.3, 0.05, 0.6]]) dust(pen, cloud, x + dx * size, dy, s * (0.8 + own[2] * 0.5));
  dust(pen, cloud, -0.98, 0.02, 0.7);
  const wear = rally.wear(k);
  pen.at(-0.66, 0, tall, (p) => drawPerson(p, wear, {
    ...run_,
    hands: [[0.27, -0.59], [0.31, -0.54]],
    mood: (['laugh', 'smile', 'open', 'puff'] as const)[Math.floor(own[3] * 4)],
    nod: (own[4] - 0.5) * 0.2,
  }));
  pen.at(x, 0, size, (p) => machine.draw(rally.smith(p, k)));
  const smith = rally.smith(pen, k);
  smith.wire([tie, [wheelX + 0.02, wheelY]], { wide: 0.028 });
  smith.wire(Array.from({ length: 12 }, (_, i): Dot => [wheelX + Math.cos((i / 12) * TAU) * 0.055, wheelY + Math.sin((i / 12) * TAU) * 0.1]), { color: smith.tone, wide: 0.034, closed: true, round: true });
  smith.wrap(...tie, Math.atan2(wheelY - tie[1], wheelX - tie[0]));
}

/** Everybody else at the roadside */
const EXTRAS: readonly ((pen: Pen, rally: Rally, k: number) => void)[] = [
  (pen, rally) => { // The goat is in the lead
    const { yard, cloud, shadow } = rally;
    pen.disc(shadow, 0.24, 0.0, 0.55, 0.06);
    for (const [x, s] of [[-0.3, 1], [-0.62, 0.7], [0.2, 0.5]]) dust(pen, cloud, x, 0.01, s);
    pen.at(0.24, 0, 1, (p) => goat(p, yard));
    hen(pen, yard, -0.7, 0.02, 0.38, yard.white, true, true);
  },
  (pen, rally, k) => { // Grandfather mends an axle
    const { yard: { look, wood, steel, red, gold, blue }, shadow, wear } = rally;
    pen.disc(shadow, -0.3, 0.02, 0.4, 0.06);
    pen.disc(shadow, 0.46, 0.02, 0.36, 0.05);
    pen.box(wood, -0.58, -0.3, 0.34, 0.07, 0.02);
    for (const x of [-0.55, -0.31]) pen.limb(wood, [[x, -0.24], [x, 0]], [0.024, 0.02]);
    const old = { ...wear(k, 'straw'), hair: lerpColor(look.ink, look.pale, 0.82), style: 6, hatColor: gold, legs: 'trousers' as const, child: false };
    pen.at(-0.42, 0, 1.04, (p) => drawPerson(p, old, { hip: [0, -0.31], neck: [0.05, -0.63], hands: [[0.32, -0.4], [0.36, -0.44]], feet: [[0.26, 0], [0.18, 0]], mood: 'shut', nod: 0.16 }, {
      held: [null, (hand) => {
        hand.line(look.ink, 0.04, [0, 0], [0.1, -0.03]);
        hand.line(steel, 0.026, [0, 0], [0.12, -0.035]);
        hand.line(red, 0.034, [-0.03, 0.02], [0.02, 0]);
      }],
    }));
    const smith = rally.smith(pen, k + 1);
    smith.wire([[0.0, -0.46], [0.42, -0.4]], { wide: 0.03 });
    smith.cap(0.44, -0.4, 0.1, 2);
    // The patient lies on its back
    pen.at(0.52, -0.18, 0.66, (p) => {
      const upside = rally.smith(p, k + 1);
      upside.frame([[-0.5, 0.18], [-0.46, 0.0], [-0.24, 0.0], [-0.14, 0.22], [0.16, 0.22], [0.26, 0.0], [0.5, 0.02], [0.5, 0.16]].map(([x, y]): Dot => [x, -y + 0.05]));
      upside.cap(0.32, -0.16, 0.12, 4);
    });
    for (const [x, tilt] of [[0.08, -0.03], [0.13, 0.02], [0.18, 0.04]]) pen.line(steel, 0.022, [x, -0.08], [x + tilt, -0.2]);
    pen.box(blue, 0.03, -0.12, 0.2, 0.13, [0.01, 0.01, 0.03, 0.03]);
    pen.line(gold, 0.03, [0.04, -0.06], [0.22, -0.06]);
    for (const r of [0.05, 0.075, 0.1]) pen.stroke(steel, 0.014, (c) => c.ellipse(0.82, -0.02, r, r * 0.4, 0, 0, TAU));
  },
  (pen, rally, k) => { // Two cheer, one has a flag of old cloth
    const { yard, shadow, wear } = rally;
    const { look, gold, red, white, wood } = yard;
    const poses: readonly Pose[] = [
      { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -1.0], [0.24, -1.02]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
      { hip: [0, -0.5], neck: [0, -0.82], hands: [[-0.24, -0.98], [0.2, -1.04]], feet: [[-0.13, -0.05], [0.12, -0.08]], face: 0, mood: 'laugh' },
      { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.62], [0.1, -0.62]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'open', arms: [1, -1] },
    ];
    [[-0.62, 0.94], [0.0, 0.8], [0.58, 1.06]].forEach(([x, tall], i) => {
      pen.disc(shadow, x, 0.0, 0.2, 0.045);
      const wide = { ...wear(k + i, i === 2 ? 'scarf' : i ? 'none' : 'cap'), child: i < 2, ...(i === 2 ? { legs: 'skirt' as const } : {}) };
      pen.at(x, 0, tall, (p) => drawPerson(p, wide, poses[i], i === 0 ? { held: [null, (hand) => {
        hand.limb(wood, [[-0.02, 0.06], [0.05, -0.3]], [0.013, 0.013], 0.014);
        hand.poly(gold, [[0.04, -0.3], [0.3, -0.27], [0.26, -0.12], [0.01, -0.12]]);
        for (const [dx, dy] of [[0.09, -0.24], [0.19, -0.2], [0.24, -0.24], [0.1, -0.16]]) hand.disc(red, dx, dy, 0.02);
      }] } : {}));
      if (i === 2) pen.at(x, -0.98 * tall, 1, (basket) => { // The market can wait
        for (const [dx, dy] of [[-0.1, -0.12], [0.0, -0.16], [0.1, -0.12]]) basket.ball(dx ? red : gold, dx, dy, 0.07);
        basket.form(near(look, 34, 0.56), (c) => {
          c.moveTo(-0.22, -0.12);
          c.quadraticCurveTo(-0.16, 0.05, 0, 0.05);
          c.quadraticCurveTo(0.16, 0.05, 0.22, -0.12);
          c.closePath();
        });
        for (const dx of [-0.12, -0.04, 0.04, 0.12]) basket.line(white, 0.018, [dx - 0.02, -0.08], [dx + 0.02, -0.02]);
      });
    });
  },
];

const SLOT = 2.02;
const DOWN = 1.86;
const PLOT = 1.36;

// scheme-mode: semantic
export const wireToyCarRally: PatternGenerator = {
  name: 'wire-toy-car-rally',
  displayName: 'Wire Toy Car Rally',
  description:
    'Children race through the dust with cars, buses, bicycles and an aeroplane bent from wire, with bottle caps as wheels and long steering sticks. Hens flee between painted houses, and a goat is in the lead.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const carSize = getParam(options, paramDefs, 'carSize');
    const wireDetail = getParam(options, paramDefs, 'wireDetail');
    const village = getParam(options, paramDefs, 'village');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.288, 58);
    const scene = rolls(forkRand(rand), 8);
    const deck = forkRand(rand);
    const slotAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const plotAt = forkPlaces(rand);
    const stoneAt = forkPlaces(rand);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.026);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const at = (hue: number, level: number) => near(look, hue, level);

    const earth = at(30, 0.6);
    const road = night ? toned(look, lerpColor(bg, earth, 0.5), 0.2) : lerpColor(lerpColor(bg, pale, 0.3), earth, single ? 0.16 : 0.34);
    const ground = night ? toned(look, lerpColor(bg, at(12, 0.5), 0.55), 0.13) : lerpColor(road, at(12, 0.5), 0.36);
    const track = night ? lerpColor(road, ink, 0.4) : deep(look, road, 0.14);
    const yard: Yard = {
      look,
      red: at(4, 0.5),
      gold: at(46, 0.74),
      green: at(135, 0.44),
      blue: at(212, 0.46),
      pink: at(345, 0.66),
      plum: at(285, 0.42),
      steel: lerpColor(ink, pale, night ? 0.82 : 0.62),
      wood: at(24, 0.36),
      white: night ? lerpColor(pale, ink, 0.1) : pale,
      road,
      brights: [at(4, 0.5), at(212, 0.44), at(46, 0.74), at(150, 0.44), at(345, 0.66), at(285, 0.42)],
    };
    // Wire in colours that show on the road
    const tones = (night ? [at(4, 0.62), at(46, 0.78), at(195, 0.66), at(345, 0.72), at(130, 0.64)] : [at(4, 0.42), at(212, 0.32), at(150, 0.32), at(285, 0.32), at(20, 0.36)]);
    const cloud = night ? lerpColor(road, pale, 0.22) : lerpColor(road, pale, 0.6);
    const shadow = withAlpha(ink, night ? 0.45 : 0.2);
    const flatShade = lerpColor(road, ink, night ? 0.5 : 0.2);

    const shuffle = <T,>(list: readonly T[]) => list.map((item) => ({ item, order: deck() })).sort((a, b) => a.order - b.order).map(({ item }) => item);
    const cars = shuffle(MACHINES.map((_, i) => i));
    // After every third car comes somebody else
    const programme: { car?: number; extra?: number }[] = cars.flatMap((car, i) => (i % 3 === 2 ? [{ car }, { extra: Math.floor(i / 3) }] : [{ car }]));
    const extras = shuffle(EXTRAS);

    const [slideX, slideY] = [(scene[0] - 0.5) * SLOT, (scene[1] - 0.5) * DOWN];
    for (let row = Math.floor((-halfY - slideY) / DOWN); (row - 1) * DOWN + slideY < halfY + 0.2; row++) {
      const y = row * DOWN + slideY;
      const mirror = wrapIndex(row, 2) === 1;
      const back = y - 0.62;
      pen.flat(ground, -halfX - 0.1, y - DOWN + 0.28, halfX * 2 + 0.2, DOWN);
      // Bushes behind the houses
      for (let i = Math.floor((-halfX - 1) / 0.62); i * 0.62 < halfX + 1; i++) {
        const own = rolls(plotAt(row, i, 1), 4);
        const x = (i + own[0] * 0.6) * 0.62;
        if (own[1] < 0.75) {
          const leaf = night ? toned(look, yard.green, 0.3) : lerpColor(yard.green, ground, 0.35 + own[2] * 0.2);
          for (const [dx, dy, r] of [[-0.14, 0, 0.14], [0.13, 0.02, 0.13], [0, -0.08, 0.17]]) pen.ball(leaf, x + dx, back - 0.68 - own[3] * 0.16 + dy, r, undefined, 0, 0.016);
        }
      }
      // Houses
      const plotShift = slideX * 0.6 + wrapIndex(row, 3) * 0.47;
      pen.flat(lerpColor(ground, road, 0.5), -halfX - 0.1, back - 0.06, halfX * 2 + 0.2, 0.1);
      for (let i = Math.floor((-halfX - plotShift) / PLOT) - 1; i * PLOT + plotShift < halfX + 0.9; i++) {
        const own = rolls(plotAt(row, i), 6);
        const x = i * PLOT + plotShift + (own[1] - 0.5) * 0.12;
        if (own[2] > 0.25 + village) continue;
        pen.at(x, back, 1.04, (p) => house(p, yard, wrapIndex(i * 3 + row * 2 + Math.floor(scene[2] * 4) + (own[3] < 0.25 ? 1 : 0), 4), i + row * 2 + Math.floor(scene[3] * 6), own.slice(4), own[5] < village * 1.2));
      }
      // Road with the marks of many wheels
      pen.flat(road, -halfX - 0.1, back, halfX * 2 + 0.2, 0.94);
      pen.line(lerpColor(road, ink, 0.3), 0.022, [-halfX - 0.1, back], [halfX + 0.1, back]);
      for (const k of [-0.42, -0.3, 0.12, 0.2]) pen.stroke(track, 0.024, (c) => {
        for (let x = -halfX - 0.2; x <= halfX + 0.2; x += 0.2) c.lineTo(x, y + k + Math.sin(x * 1.3 + k * 9 + row * 2) * 0.03);
      });
      for (let i = Math.floor((-halfX - 0.4) / 0.5); i * 0.5 < halfX + 0.4; i++) {
        const own = rolls(stoneAt(row, i), 5);
        const [x, sy] = [(i + own[0]) * 0.5, y - 0.52 + own[1] * 0.76];
        if (own[2] < 0.5) pen.ball(lerpColor(track, ink, 0.12), x, sy, 0.03 + own[3] * 0.03, 0.02 + own[3] * 0.014, 0, 0.01);
        else if (own[2] < 0.7) for (const k of [-1, 0, 1]) pen.line(night ? toned(look, yard.green, 0.4) : yard.green, 0.018, [x + k * 0.02, sy], [x + k * 0.05, sy - 0.08]);
      }
      // The race
      const shift = slideX + ((row * 0.38 + 4) % 1) * SLOT;
      const first = Math.floor((-halfX - Math.abs(shift)) / SLOT) - 2;
      for (let i = first; i * SLOT < halfX + Math.abs(shift) + SLOT; i++) {
        const x = i * SLOT + shift;
        const screenX = mirror ? -x : x;
        if (Math.abs(screenX) > halfX + 1.3) continue;
        const own = rolls(slotAt(row, i), 8);
        const turn = nth(programme, i + row * 5);
        const rally: Rally = {
          yard,
          size: carSize,
          cloud,
          shadow,
          own,
          smith: (p, k, shade = false) => new Smith(p, shade ? flatShade : nth(tones, k + row), shade ? flatShade : yard.steel, wireDetail, [yard.red, yard.gold, yard.blue, yard.green, yard.pink, yard.white], shade ? flatShade : undefined),
          wear: (k, hat) => {
            const own_ = wearOf(look, wearAt(row, i, k), lerpColor(road, yard.white, 0.3), yard.brights);
            const roll = wrapIndex(i * 2 + row * 3 + k, 6);
            return { ...own_, child: true, style: own_.style === 6 ? 4 : own_.style, hat: hat ?? (['none', 'cap', 'none', 'band', 'none', 'straw'] as const)[roll], legs: own_.legs === 'trousers' ? 'shorts' : own_.legs };
          },
        };
        pen.at(screenX, y + (own[5] - 0.5) * 0.08, 1, (p) => {
          if (turn.extra !== undefined && own[6] < village * 1.3) extras[turn.extra](p, rally, i + row);
          else racer(p, rally, turn.car ?? wrapIndex(i + row, MACHINES.length));
        }, 0, mirror);
        if (own[7] < village * 0.62) hen(pen, yard, screenX + (mirror ? -1 : 1) * 1.02, y + 0.16, 0.34, own[7] < 0.3 ? at(20, 0.42) : yard.white, own[4] < 0.6, mirror);
      }
    }
    ctx.restore();
  },
};
