import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stoveSize', label: 'Stove Size', min: 0.8, max: 1.08, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'relief', label: 'Relief of the Tiles', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'cosiness', label: 'Cosiness (cats, guests, light)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── The room ─────────

interface Room {
  look: Look;
  line: string;
  /** Strong colours, never empty */
  paints: string[];
  cream: string;
  gold: string;
  red: string;
  green: string;
  wood: string;
  plank: string;
  brass: string;
  steel: string;
  /** Evening behind the windows */
  dusk: string;
  relief: number;
  cosy: number;
}

/** Keeps a colour of the palette as it is, unless it is very dark or very pale */
function vivid(look: Look, color: string): string {
  const level = Math.log(lightness(color) / lightness(look.ink)) / Math.max(0.05, Math.log(lightness(look.pale) / lightness(look.ink)));
  return level < 0.34 ? toned(look, color, 0.36) : level > 0.76 ? toned(look, color, 0.7) : color;
}

// ── Tiles ─────────

/** Relief motifs in a square from -0.5 to 0.5 */
const MOTIFS: readonly ((c: Ctx) => void)[] = [
  (c) => { // Flower
    for (let i = 0; i < 6; i++) {
      const [x, y] = polar(0.19, (i / 6) * TAU);
      c.moveTo(x + 0.1, y);
      c.ellipse(x, y, 0.13, 0.085, (i / 6) * TAU, 0, TAU);
    }
  },
  (c) => { // Heart
    c.moveTo(0, 0.32);
    c.bezierCurveTo(-0.52, -0.02, -0.28, -0.4, 0, -0.15);
    c.bezierCurveTo(0.28, -0.4, 0.52, -0.02, 0, 0.32);
  },
  (c) => { // Bird
    c.moveTo(-0.36, -0.12);
    c.lineTo(-0.22, -0.2);
    c.quadraticCurveTo(-0.08, -0.34, 0.03, -0.12);
    c.quadraticCurveTo(0.16, 0, 0.38, -0.12);
    c.quadraticCurveTo(0.28, 0.24, -0.02, 0.24);
    c.quadraticCurveTo(-0.26, 0.2, -0.24, -0.06);
    c.closePath();
  },
  (c) => { // Star with eight points
    for (let i = 0; i < 16; i++) c.lineTo(...polar(i % 2 ? 0.17 : 0.36, (i / 16) * TAU));
    c.closePath();
  },
  (c) => { // Sprig
    for (const [x, y, a] of [[0, -0.24, -1.57], [-0.15, -0.1, -2.5], [0.15, -0.1, -0.64], [-0.16, 0.1, -2.5], [0.16, 0.1, -0.64]]) {
      c.moveTo(x + 0.1 * Math.cos(a), y + 0.1 * Math.sin(a));
      c.ellipse(x, y, 0.13, 0.06, a, 0, TAU);
    }
    c.rect(-0.02, -0.18, 0.04, 0.5);
  },
  (c) => { // Fish
    c.moveTo(-0.36, 0);
    c.quadraticCurveTo(-0.08, -0.3, 0.17, -0.02);
    c.lineTo(0.36, -0.2);
    c.lineTo(0.3, 0.02);
    c.lineTo(0.36, 0.22);
    c.lineTo(0.17, 0.04);
    c.quadraticCurveTo(-0.08, 0.3, -0.36, 0);
  },
  (c) => { // Tulip
    c.moveTo(-0.2, -0.3);
    c.lineTo(-0.07, -0.14);
    c.lineTo(0, -0.34);
    c.lineTo(0.07, -0.14);
    c.lineTo(0.2, -0.3);
    c.quadraticCurveTo(0.26, 0.04, 0.03, 0.05);
    c.lineTo(0.03, 0.18);
    c.quadraticCurveTo(0.2, 0.16, 0.26, 0.02);
    c.quadraticCurveTo(0.26, 0.3, 0.03, 0.34);
    c.lineTo(-0.03, 0.34);
    c.quadraticCurveTo(-0.26, 0.3, -0.26, 0.02);
    c.quadraticCurveTo(-0.2, 0.16, -0.03, 0.18);
    c.lineTo(-0.03, 0.05);
    c.quadraticCurveTo(-0.26, 0.04, -0.2, -0.3);
  },
  (c) => { // Sun
    c.moveTo(0.17, 0);
    c.arc(0, 0, 0.17, 0, TAU);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU;
      c.moveTo(...polar(0.22, a - 0.24));
      c.lineTo(...polar(0.38, a));
      c.lineTo(...polar(0.22, a + 0.24));
      c.closePath();
    }
  },
  (c) => { // Apple
    c.moveTo(0, -0.14);
    c.bezierCurveTo(0.36, -0.32, 0.4, 0.28, 0.08, 0.3);
    c.lineTo(-0.08, 0.3);
    c.bezierCurveTo(-0.4, 0.28, -0.36, -0.32, 0, -0.14);
    c.moveTo(0.02, -0.18);
    c.quadraticCurveTo(0.06, -0.38, 0.26, -0.34);
    c.quadraticCurveTo(0.22, -0.18, 0.02, -0.18);
  },
];

interface Glaze {
  color: string;
  /** Second colour, for edges and every other tile */
  trim: string;
  motifs: readonly number[];
}

/** One tile with its thickness, relief and glaze. `turn` runs from -1 (faces left) to 1 (faces right). */
function tile(pen: Pen, room: Room, glaze: Glaze, x: number, y: number, w: number, h: number, index: number, turn = 0) {
  const { look, relief } = room;
  const gap = Math.min(w, h) * 0.05;
  const size = Math.min(w, h);
  const base = index % 2 && glaze.trim !== glaze.color && index % 4 === 1 ? glaze.trim : glaze.color;
  const color = turn > 0 ? deep(look, base, turn * 0.34) : lerpColor(base, look.pale, -turn * 0.12);
  const [l, t, r, b] = [x + gap, y + gap, x + w - gap, y + h - gap];
  const edge = size * (0.03 + relief * 0.09);
  // The bevel: light above and on the left, dark below and on the right
  pen.flat(deep(look, color, 0.34), l, t, r - l, b - t, size * 0.08);
  pen.facet(lerpColor(color, look.pale, 0.42), [l, t], [r, t], [r - edge, t + edge], [l + edge, t + edge]);
  pen.facet(lerpColor(color, look.pale, 0.24), [l, t], [l + edge, t + edge], [l + edge, b - edge], [l, b]);
  pen.flat(color, l + edge, t + edge, r - l - edge * 2, b - t - edge * 2, size * 0.03);
  if (size * pen.pixel < 9) return;
  if (relief > 0.12) {
    const motif = MOTIFS[glaze.motifs[index % glaze.motifs.length]];
    const { ctx } = pen;
    const raised = (dx: number, dy: number, tone: string) => {
      ctx.save();
      ctx.translate((l + r) / 2 + dx * size, (t + b) / 2 + dy * size);
      ctx.scale(size * 0.92 * (w < h ? w / h + 0.1 : 1), size * 0.92);
      ctx.fillStyle = tone;
      ctx.beginPath();
      motif(ctx);
      ctx.fill();
      ctx.restore();
    };
    raised(0.012 + relief * 0.03, 0.015 + relief * 0.035, deep(look, color, 0.14 + relief * 0.34));
    raised(0, 0, lerpColor(color, look.pale, 0.1 + relief * 0.32));
  }
  pen.facet(withAlpha(look.pale, 0.6), [l + size * 0.12, t + size * 0.3], [l + size * 0.3, t + size * 0.12], [l + size * 0.4, t + size * 0.12], [l + size * 0.12, t + size * 0.4]);
}

/** A flat wall of tiles */
function tiles(pen: Pen, room: Room, glaze: Glaze, x: number, y: number, w: number, h: number, cols: number, rows: number, turn = 0) {
  pen.box(deep(room.look, glaze.color, 0.6), x, y, w, h, 0.01, 0.026);
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) tile(pen, room, glaze, x + (i * w) / cols, y + (j * h) / rows, w / cols, h / rows, i + j, turn);
}

/** A round column of tiles seen from the front */
function drum(pen: Pen, room: Room, glaze: Glaze, r: number, y: number, h: number, rows: number, half = 3) {
  pen.box(deep(room.look, glaze.color, 0.6), -r, y, r * 2, h, 0.01, 0.026);
  const edgeAt = (i: number) => r * Math.sin((i / (half * 2 - 1)) * Math.PI * 0.98);
  for (let j = 0; j < rows; j++) for (let i = -half + 1; i < half; i++) {
    const [a, b] = [edgeAt(i - 0.5), edgeAt(i + 0.5)];
    tile(pen, room, glaze, a, y + (j * h) / rows, b - a, h / rows, i + half + j, i / half);
  }
}

/** A moulding that sticks out, with a small shadow below */
function cornice(pen: Pen, room: Room, color: string, y: number, w: number, h: number, dents = 0) {
  const { look } = room;
  pen.disc(withAlpha(look.ink, 0.28), 0, y + h + 0.012, w * 0.46, 0.018);
  pen.box(color, -w / 2 + 0.03, y + h * 0.45, w - 0.06, h * 0.55, [0, 0, 0.02, 0.02], 0.022);
  pen.box(lerpColor(color, look.pale, 0.12), -w / 2, y, w, h * 0.55, h * 0.24, 0.022);
  pen.line(withAlpha(look.pale, 0.7), 0.012, [-w / 2 + 0.03, y + h * 0.16], [w * 0.1, y + h * 0.16]);
  for (let i = 0; i < dents; i++) pen.disc(deep(look, color, 0.3), -w / 2 + 0.05 + (i + 0.5) * ((w - 0.1) / dents), y + h * 0.74, h * 0.13);
}

/** A brass door with glowing slots, or an open one that shows the fire */
function door(pen: Pen, room: Room, x: number, y: number, w: number, h: number, open: boolean) {
  const { look, brass, gold, red } = room;
  const arch = (dx: number, inset: number) => (c: Ctx) => {
    c.moveTo(x - w / 2 + dx + inset, y + h - inset);
    c.lineTo(x - w / 2 + dx + inset, y + w * 0.35);
    c.quadraticCurveTo(x - w / 2 + dx + inset, y + inset, x + dx, y + inset);
    c.quadraticCurveTo(x + w / 2 + dx - inset, y + inset, x + w / 2 + dx - inset, y + w * 0.35);
    c.lineTo(x + w / 2 + dx - inset, y + h - inset);
    c.closePath();
  };
  const hot = lerpColor(gold, look.pale, 0.3);
  pen.form(brass, arch(0, -0.018), 0.022);
  pen.form(deep(look, red, 0.55), arch(0, 0.008), 0.012);
  if (open) {
    pen.clip(arch(0, 0.008), () => {
      flames(pen, room, x, y + h, w * 0.8, h * 0.8);
      for (const s of [-1, 1]) pen.line(deep(look, room.wood, 0.5), 0.04, [x - s * w * 0.4, y + h - 0.01], [x + s * w * 0.3, y + h - 0.05]);
    });
    // The door stands open to the left
    pen.poly(brass, [[x - w / 2 - 0.01, y + 0.02], [x - w * 0.86, y - 0.01], [x - w * 0.86, y + h + 0.03], [x - w / 2 - 0.01, y + h]], 0.02);
    pen.ball(gold, x - w * 0.8, y + h * 0.55, 0.013, 0.013, 0, 0.01);
    return;
  }
  for (const s of [-1, 1]) pen.box(lerpColor(brass, look.pale, 0.12), x + (s < 0 ? -w / 2 + 0.01 : 0.004), y + w * 0.3, w / 2 - 0.014, h - w * 0.3 - 0.012, 0.008, 0.014);
  for (const s of [-1, 1]) for (let i = 0; i < 3; i++) pen.flat(hot, x + s * w * 0.25 - w * 0.13, y + h * (0.46 + i * 0.16), w * 0.26, h * 0.075, 0.006);
  pen.disc(hot, x, y + w * 0.19, w * 0.1, w * 0.07);
  pen.ball(gold, x + 0.0, y + h * 0.4, 0.016, 0.016, 0, 0.01);
}

function flames(pen: Pen, room: Room, x: number, y: number, w: number, h: number) {
  const { gold, red, look } = room;
  const tongue = (tone: string, by: number) => pen.form(tone, (c) => {
    const [a, b] = [w * 0.5 * by, h * by];
    c.moveTo(x - a, y);
    c.quadraticCurveTo(x - a * 1.1, y - b * 0.5, x - a * 0.55, y - b * 0.72);
    c.quadraticCurveTo(x - a * 0.5, y - b * 0.4, x - a * 0.3, y - b * 0.42);
    c.quadraticCurveTo(x - a * 0.3, y - b * 0.86, x + a * 0.12, y - b);
    c.quadraticCurveTo(x + a * 0.06, y - b * 0.66, x + a * 0.36, y - b * 0.44);
    c.quadraticCurveTo(x + a * 0.56, y - b * 0.52, x + a * 0.6, y - b * 0.76);
    c.quadraticCurveTo(x + a * 1.15, y - b * 0.4, x + a, y);
    c.closePath();
  }, 0);
  tongue(lerpColor(red, gold, 0.35), 1);
  tongue(gold, 0.74);
  tongue(lerpColor(gold, look.pale, 0.6), 0.42);
}

const feet = (pen: Pen, color: string, xs: readonly number[]) => {
  for (const x of xs) {
    pen.ball(color, x, -0.05, 0.05, 0.05, 0, 0.022);
    pen.box(color, x - 0.034, -0.02, 0.068, 0.03, 0.01, 0.018);
  }
};

interface Stove {
  /** Half of the width on the floor */
  foot: number;
  /** Places to lie on: x, y and how wide */
  ledges: readonly (readonly [number, number, number])[];
  /** Height of the fire above the floor, for the light */
  fire: number;
  draw(pen: Pen, room: Room, glaze: Glaze, open: boolean): void;
}

const STOVES: readonly Stove[] = [
  { // A round column with a crown
    foot: 0.33,
    ledges: [[0.02, -1.29, 0.5], [0.24, -0.72, 0.2]],
    fire: 0.4,
    draw(pen, room, glaze, open) {
      const { trim } = glaze;
      feet(pen, trim, [-0.24, 0, 0.24]);
      cornice(pen, room, trim, -0.17, 0.68, 0.09, 0);
      drum(pen, room, glaze, 0.28, -0.7, 0.53, 3);
      door(pen, room, 0, -0.54, 0.2, 0.26, open);
      cornice(pen, room, trim, -0.76, 0.66, 0.07, 0);
      drum(pen, room, glaze, 0.25, -1.2, 0.44, 3);
      // The crown stands behind whoever lies on the top
      pen.form(glaze.color, (c) => {
        c.moveTo(-0.24, -1.28);
        c.quadraticCurveTo(-0.27, -1.42, -0.14, -1.4);
        c.quadraticCurveTo(-0.1, -1.56, 0, -1.56);
        c.quadraticCurveTo(0.1, -1.56, 0.14, -1.4);
        c.quadraticCurveTo(0.27, -1.42, 0.24, -1.28);
        c.closePath();
      }, 0.024);
      pen.at(0, -1.42, 0.2, (p) => p.form(lerpColor(glaze.color, room.look.pale, 0.4), MOTIFS[glaze.motifs[0]], 0.02));
      cornice(pen, room, trim, -1.29, 0.64, 0.1, 9);
    },
  },
  { // Two boxes with a bench around them
    foot: 0.62,
    ledges: [[-0.02, -1.36, 0.6], [-0.42, -0.86, 0.22], [0.44, -0.86, 0.22], [0.5, -0.33, 0.3]],
    fire: 0.5,
    draw(pen, room, glaze, open) {
      const { trim } = glaze;
      tiles(pen, room, glaze, -0.33, -1.27, 0.66, 0.44, 4, 3);
      cornice(pen, room, trim, -1.36, 0.8, 0.1, 11);
      tiles(pen, room, glaze, -0.45, -0.79, 0.9, 0.46, 5, 3);
      cornice(pen, room, trim, -0.86, 1.02, 0.08);
      door(pen, room, 0, -0.66, 0.24, 0.28, open);
      tiles(pen, room, { ...glaze, motifs: [glaze.motifs[1]] }, -0.6, -0.28, 1.2, 0.27, 8, 2);
      pen.box(room.plank, -0.67, -0.335, 1.34, 0.065, 0.02, 0.024);
      pen.line(lerpColor(room.plank, room.look.pale, 0.4), 0.012, [-0.63, -0.318], [0.6, -0.318]);
    },
  },
  { // An egg of bowls on a box, with a rail for socks
    foot: 0.42,
    ledges: [[-0.34, -0.5, 0.14], [0.35, -0.5, 0.16]],
    fire: 0.3,
    draw(pen, room, glaze, open) {
      const { look, plank } = room;
      const { color, trim } = glaze;
      const dome = (c: Ctx) => {
        c.moveTo(-0.34, -0.46);
        c.bezierCurveTo(-0.4, -1.1, -0.2, -1.34, 0, -1.34);
        c.bezierCurveTo(0.2, -1.34, 0.4, -1.1, 0.34, -0.46);
        c.closePath();
      };
      pen.form(color, dome, 0.026);
      pen.clip(dome, () => {
        for (let j = 0; j < 6; j++) for (let i = -3; i <= 3; i++) {
          const squeeze = [1, 1, 0.97, 0.88, 0.7, 0.42][j];
          const x = (i + (j % 2) * 0.5) * 0.148 * squeeze;
          const [y, r] = [-0.55 - j * 0.142 + (j > 3 ? 0.03 * (j - 3) : 0), 0.06 * Math.sqrt(squeeze)];
          const lean = Math.min(0.9, Math.abs(x) * 2.2);
          const rx = r * (1 - lean * 0.35);
          pen.disc(deep(look, color, 0.38 + x * 0.3), x, y, rx, r);
          pen.disc(deep(look, color, 0.14), x + 0.008, y + 0.012, rx * 0.8, r * 0.78);
          pen.stroke(lerpColor(color, look.pale, 0.5), 0.013, (c) => c.ellipse(x, y, rx, r, 0, 0.4, 2.4));
          pen.disc(withAlpha(look.pale, 0.8), x + rx * 0.3, y + r * 0.35, r * 0.17, r * 0.12);
        }
        pen.disc(withAlpha(look.ink, 0.12), 0.4, -0.7, 0.2, 0.6);
      });
      pen.ball(trim, 0, -1.38, 0.05, 0.06, 0, 0.022);
      tiles(pen, room, glaze, -0.42, -0.43, 0.84, 0.4, 5, 2);
      door(pen, room, 0, -0.34, 0.22, 0.25, open);
      cornice(pen, room, trim, -0.5, 0.94, 0.08);
      for (const x of [-0.45, 0.45]) pen.line(room.line, 0.03, [x, -0.5], [x, -0.74]);
      pen.line(room.line, 0.036, [-0.47, -0.74], [0.47, -0.74]);
      pen.line(plank, 0.022, [-0.47, -0.74], [0.47, -0.74]);
    },
  },
  { // A tower with six sides
    foot: 0.36,
    ledges: [[-0.28, -0.72, 0.14], [0.29, -0.72, 0.14]],
    fire: 0.36,
    draw(pen, room, glaze, open) {
      const { trim, color } = glaze;
      const { look } = room;
      feet(pen, trim, [-0.28, 0.28]);
      cornice(pen, room, trim, -0.15, 0.72, 0.07);
      tiles(pen, room, glaze, -0.33, -0.65, 0.66, 0.5, 4, 3);
      door(pen, room, 0, -0.52, 0.23, 0.27, open);
      cornice(pen, room, trim, -0.72, 0.78, 0.08, 9);
      // The two slanted sides are narrow
      tiles(pen, room, glaze, -0.25, -1.24, 0.12, 0.52, 1, 4, -0.7);
      tiles(pen, room, glaze, 0.13, -1.24, 0.12, 0.52, 1, 4, 0.9);
      tiles(pen, room, glaze, -0.13, -1.24, 0.26, 0.52, 2, 4);
      for (const x of [-0.25, -0.13, 0.13, 0.25]) pen.box(lerpColor(trim, look.pale, 0.1), x - 0.016, -1.25, 0.032, 0.53, 0.014, 0.014);
      pen.poly(color, [[-0.26, -1.32], [-0.13, -1.5], [0.13, -1.5], [0.26, -1.32]], 0.024);
      for (const x of [-0.12, 0, 0.12]) pen.line(deep(look, color, 0.35), 0.014, [x * 1.5, -1.33], [x, -1.49]);
      cornice(pen, room, trim, -1.33, 0.6, 0.09, 7);
      for (const x of [-0.28, 0.28]) {
        pen.poly(trim, [[x - 0.035, -1.32], [x, -1.45], [x + 0.035, -1.32]], 0.02);
        pen.ball(room.brass, x, -1.46, 0.02, 0.02, 0, 0.014);
      }
      pen.ball(room.brass, 0, -1.54, 0.04, 0.045, 0, 0.018);
    },
  },
  { // A wide oven to bake in and to sleep on
    foot: 0.6,
    ledges: [[-0.18, -0.86, 0.74]],
    fire: 0.42,
    draw(pen, room, glaze, open) {
      const { look, red, wood, gold } = room;
      const { trim } = glaze;
      tiles(pen, room, glaze, 0.2, -1.62, 0.34, 0.82, 2, 5);
      tiles(pen, room, glaze, -0.58, -0.78, 1.16, 0.77, 7, 5);
      const mouth = (k: number) => (c: Ctx) => {
        c.moveTo(-0.3 - k, -0.18);
        c.lineTo(-0.3 - k, -0.42);
        c.quadraticCurveTo(-0.28 - k, -0.62 - k, 0, -0.62 - k);
        c.quadraticCurveTo(0.28 + k, -0.62 - k, 0.3 + k, -0.42);
        c.lineTo(0.3 + k, -0.18);
        c.closePath();
      };
      pen.form(trim, mouth(0.045), 0.024);
      pen.form(deep(look, red, 0.6), mouth(-0.012), 0.016);
      pen.clip(mouth(-0.012), () => {
        pen.disc(withAlpha(gold, 0.4), 0.02, -0.2, 0.3, 0.3);
        flames(pen, room, -0.12, -0.19, 0.22, open ? 0.3 : 0.2);
        flames(pen, room, 0.14, -0.19, 0.16, 0.16);
        for (const s of [-1, 1]) pen.line(deep(look, wood, 0.4), 0.045, [-s * 0.2, -0.19], [s * 0.16, -0.22]);
      });
      pen.box(trim, -0.38, -0.19, 0.76, 0.05, 0.015, 0.022);
      cornice(pen, room, trim, -0.86, 1.28, 0.08, 15);
      pen.at(0.37, 0, 1, (p) => cornice(p, room, trim, -1.68, 0.46, 0.08));
    },
  },
  { // Three steps with a warm niche
    foot: 0.4,
    ledges: [[0.3, -0.64, 0.16], [-0.31, -0.64, 0.16], [0, -1.44, 0.3]],
    fire: 0.34,
    draw(pen, room, glaze, open) {
      const { trim } = glaze;
      const { look, line, green } = room;
      feet(pen, trim, [-0.3, 0.3]);
      cornice(pen, room, trim, -0.15, 0.82, 0.07);
      tiles(pen, room, glaze, -0.38, -0.57, 0.76, 0.42, 5, 3);
      door(pen, room, 0, -0.47, 0.24, 0.26, open);
      cornice(pen, room, trim, -0.64, 0.86, 0.08, 11);
      tiles(pen, room, glaze, -0.27, -1.04, 0.54, 0.4, 4, 3);
      cornice(pen, room, trim, -1.1, 0.62, 0.07);
      tiles(pen, room, glaze, -0.18, -1.38, 0.36, 0.28, 3, 2);
      cornice(pen, room, trim, -1.44, 0.46, 0.07, 5);
      // Apples bake in the niche
      const niche = (c: Ctx) => {
        c.moveTo(-0.15, -0.69);
        c.lineTo(-0.15, -0.84);
        c.quadraticCurveTo(-0.14, -0.96, 0, -0.96);
        c.quadraticCurveTo(0.14, -0.96, 0.15, -0.84);
        c.lineTo(0.15, -0.69);
        c.closePath();
      };
      pen.form(deep(look, glaze.color, 0.62), niche, 0.024, trim);
      pen.box(room.steel, -0.13, -0.715, 0.26, 0.026, 0.01, 0.014);
      for (const [i, x] of [-0.085, 0, 0.085].entries()) {
        pen.ball(lerpColor(room.red, room.gold, i * 0.25), x, -0.755, 0.042, 0.038, 0, 0.016);
        pen.line(line, 0.01, [x, -0.79], [x + 0.008, -0.815]);
        if (i === 1) pen.disc(green, x + 0.022, -0.815, 0.016, 0.009, -0.4);
        pen.disc(withAlpha(look.pale, 0.8), x - 0.014, -0.767, 0.009);
      }
    },
  },
];

// ── Those who enjoy the warmth ─────────

const CATS = 4;

/** Cats lie on (0, 0) and are about 0.3 long. 0 curled up, 1 a loaf, 2 stretched with a hanging paw, 3 on its back */
function cat(pen: Pen, room: Room, coat: string, kind: number) {
  const { look } = room;
  const dark = deep(look, coat, 0.3);
  const face = distinct(coat, [look.ink, look.pale], 90);
  const rose = room.red;
  const head = (p: Pen, x: number, y: number, r: number, turn: number) => p.at(x, y, r, (h) => {
    for (const s of [-1, 1]) {
      h.poly(coat, [[s * 0.32, -0.8], [s * 0.86, -1.24], [s * 0.94, -0.3]], 0.2);
      h.facet(rose, [s * 0.52, -0.78], [s * 0.78, -0.98], [s * 0.82, -0.5]);
    }
    h.ball(coat, 0, 0, 1.04, 0.88, 0, 0.2);
    for (const k of [-0.3, 0, 0.3]) h.line(dark, 0.13, [k, -0.74], [k * 0.8, -0.48]);
    for (const s of [-1, 1]) {
      h.arc(face, 0.13, s * 0.42, -0.04, 0.17, 0.1, Math.PI - 0.1);
      for (const k of [0, 1]) h.line(face, 0.05, [s * 0.66, 0.24 + k * 0.14], [s * 1.24, 0.16 + k * 0.26]);
    }
    h.disc(rose, 0, 0.24, 0.12, 0.09);
    for (const s of [-1, 1]) h.arc(face, 0.09, s * 0.11, 0.32, 0.11, 0.3, Math.PI - 0.2);
  }, turn);
  const stripes = (p: Pen, list: readonly (readonly [number, number, number])[]) => {
    for (const [x, y, t] of list) p.curve(dark, 0.02, [[x, y], [x + Math.cos(t) * 0.035, y + Math.sin(t) * 0.035], [x + Math.cos(t + 0.4) * 0.07, y + Math.sin(t + 0.4) * 0.07]]);
  };
  if (kind === 0) {
    pen.blob(coat, [[-0.17, -0.02], [-0.18, -0.12], [-0.06, -0.19], [0.09, -0.17], [0.17, -0.08], [0.15, -0.01], [0, 0]], 0.02);
    stripes(pen, [[-0.07, -0.18, 1.5], [0.0, -0.185, 1.4], [0.07, -0.17, 1.4]]);
    head(pen, -0.1, -0.075, 0.064, -0.25);
    pen.limb(coat, [[0.15, -0.05], [0.08, -0.01], [-0.06, -0.012], [-0.15, -0.025]], [0.034, 0.032, 0.028, 0.02], 0.02);
  } else if (kind === 1) {
    pen.limb(coat, [[0.14, -0.04], [0.2, -0.06], [0.2, 0.06], [0.24, 0.12]], [0.028, 0.026, 0.024, 0.018], 0.02);
    pen.blob(coat, [[-0.14, 0], [-0.15, -0.1], [-0.04, -0.15], [0.12, -0.14], [0.17, -0.05], [0.14, 0]], 0.02);
    stripes(pen, [[0.03, -0.145, 1.5], [0.09, -0.14, 1.5]]);
    head(pen, -0.1, -0.15, 0.068, 0.04);
    pen.disc(lerpColor(coat, look.pale, 0.5), -0.1, -0.016, 0.035, 0.016);
  } else if (kind === 2) {
    pen.limb(coat, [[0.17, -0.05], [0.24, -0.02], [0.23, 0.09], [0.18, 0.14]], [0.026, 0.026, 0.022, 0.016], 0.02);
    pen.limb(coat, [[-0.1, -0.04], [-0.12, 0.04], [-0.11, 0.1]], [0.03, 0.026, 0.026], 0.02);
    pen.blob(coat, [[-0.16, -0.01], [-0.15, -0.09], [0.02, -0.13], [0.16, -0.12], [0.2, -0.04], [0.15, 0], [0, 0]], 0.02);
    stripes(pen, [[-0.02, -0.125, 1.5], [0.05, -0.13, 1.5], [0.12, -0.125, 1.5]]);
    head(pen, -0.18, -0.055, 0.066, -0.2);
    pen.limb(coat, [[0.08, -0.03], [0.07, 0.04], [0.08, 0.075]], [0.032, 0.024, 0.024], 0.02);
  } else {
    pen.blob(coat, [[-0.16, 0], [-0.14, -0.09], [0, -0.15], [0.14, -0.11], [0.18, -0.02], [0.1, 0]], 0.02);
    pen.blob(lerpColor(coat, look.pale, 0.55), [[-0.09, -0.08], [0.0, -0.14], [0.12, -0.1], [0.1, -0.06], [0, -0.07]], 0);
    for (const [x, y, dx] of [[-0.06, -0.1, -0.02], [0.0, -0.13, 0.02], [0.13, -0.09, 0.05]]) pen.limb(coat, [[x, y], [x + dx, y - 0.07]], [0.026, 0.022], 0.018);
    head(pen, -0.18, -0.05, 0.064, 2.6);
  }
}

function sock(pen: Pen, room: Room, x: number, y: number, color: string, kind: number, s = 1) {
  const { look, gold, line } = room;
  pen.at(x, y, s, (p) => {
    const other = distinct(color, [room.cream, gold, line], 80);
    if (kind < 0.62) {
      const foot = (c: Ctx) => {
        c.moveTo(-0.035, 0);
        c.lineTo(0.035, 0);
        c.lineTo(0.036, 0.1);
        c.quadraticCurveTo(0.1, 0.11, 0.1, 0.145);
        c.quadraticCurveTo(0.08, 0.17, 0, 0.165);
        c.quadraticCurveTo(-0.04, 0.155, -0.035, 0.11);
        c.closePath();
      };
      p.form(color, foot, 0.016);
      p.clip(foot, () => {
        for (const k of [0.035, 0.07]) p.flat(other, -0.06, k, 0.12, 0.018);
        p.disc(other, 0.1, 0.15, 0.03, 0.04);
        p.disc(other, -0.03, 0.16, 0.026);
      });
      p.box(lerpColor(color, look.pale, 0.3), -0.04, -0.008, 0.08, 0.026, 0.008, 0.012);
    } else {
      p.blob(color, [[-0.035, 0.02], [0.035, 0.02], [0.045, 0.09], [0.0, 0.14], [-0.045, 0.09]], 0.016);
      p.limb(color, [[0.03, 0.06], [0.068, 0.045]], [0.018, 0.016], 0.016);
      p.box(other, -0.04, -0.008, 0.08, 0.032, 0.01, 0.012);
    }
    p.line(line, 0.014, [0, -0.02], [0, 0.012]);
  });
}

const POSES = {
  tell: { hip: [-0.05, -0.32], neck: [-0.08, -0.64], hands: [[0.12, -0.78], [0.22, -0.62]], feet: [[0.2, 0], [0.26, 0]], mood: 'open' },
  doze: { hip: [-0.06, -0.3], neck: [-0.14, -0.6], hands: [[0.08, -0.36], [0.1, -0.34]], feet: [[0.26, 0], [0.32, 0]], mood: 'sleep', nod: 0.35 },
  knit: { hip: [-0.05, -0.32], neck: [-0.07, -0.64], hands: [[0.12, -0.48], [0.14, -0.5]], feet: [[0.2, 0], [0.26, 0]], mood: 'smile', nod: 0.15 },
  floor: { hip: [0, -0.06], neck: [-0.02, -0.38], hands: [[0.18, -0.26], [0.2, -0.2]], feet: [[0.3, -0.03], [0.36, 0]], mood: 'smile' },
  listen: { hip: [0, -0.06], neck: [0.02, -0.38], hands: [[0.16, -0.36], [0.18, -0.34]], feet: [[0.2, 0], [0.26, 0]], mood: 'open' },
  stoke: { hip: [-0.1, -0.27], neck: [0.06, -0.55], hands: [[0.34, -0.32], [0.3, -0.26]], feet: [[-0.34, -0.03], [0.1, 0]], legs: [-1, -1], mood: 'puff' },
  bring: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.2, -0.54], [0.24, -0.56]], feet: [[-0.14, -0.02], [0.13, 0]], mood: 'smile' },
} satisfies Record<string, Pose>;

type Tool = (pen: Pen) => void;

interface Corner {
  /** Stands on the floor and looks to the stove, which is on the right */
  pen: Pen;
  room: Room;
  /** Three rolls of this corner */
  luck: readonly number[];
  person(x: number, y: number, k: number, pose: keyof typeof POSES, guest?: { size?: number; child?: boolean; old?: boolean; hat?: Hat; held?: readonly [Tool | null, Tool | null]; chest?: Tool; legs?: Wear['legs'] }): void;
}

const chair = (pen: Pen, room: Room, x: number, rock: boolean) => {
  const { line, wood, red } = room;
  for (const [w, tone] of [[0.044, line], [0.024, wood]] as const) {
    pen.line(tone, w, [x - 0.17, -0.62], [x - 0.13, -0.2]);
    pen.line(tone, w, [x - 0.13, -0.2], [x - 0.15, -0.02]);
    pen.line(tone, w, [x + 0.12, -0.2], [x + 0.14, -0.02]);
    pen.line(tone, w, [x - 0.15, -0.2], [x + 0.14, -0.2]);
    if (rock) pen.curve(tone, w, [[x - 0.26, -0.05], [x - 0.12, 0.0], [x + 0.08, 0.005], [x + 0.24, -0.05]]);
  }
  pen.limb(red, [[x - 0.09, -0.215], [x + 0.09, -0.215]], [0.022, 0.022], 0.018);
};

/** What goes on next to a stove. Every corner is about 0.5 wide. */
const CORNERS: readonly ((corner: Corner) => void)[] = [
  // Grandmother tells something in the rocking chair, and a mouse listens
  ({ pen, room, person }) => {
    const { look, steel } = room;
    chair(pen, room, -0.06, true);
    person(-0.04, 0, 0, 'tell', { old: true, legs: 'skirt' });
    pen.blob(steel, [[0.2, 0], [0.18, -0.06], [0.23, -0.1], [0.29, -0.05], [0.29, 0]], 0.016);
    for (const s of [0.2, 0.25]) pen.ball(steel, s, -0.115, 0.022, 0.022, 0, 0.012);
    pen.disc(look.ink, 0.21, -0.075, 0.007);
    pen.curve(steel, 0.012, [[0.29, -0.01], [0.35, 0], [0.38, -0.05]]);
  },
  // Children listen
  ({ person }) => {
    person(-0.14, 0, 0, 'listen', { child: true });
    person(0.12, 0.02, 1, 'floor', { child: true });
  },
  // A dog dreams on the rug
  ({ pen, room, luck }) => {
    const { look, wood, paints, cream, line } = room;
    const coat = lerpColor(wood, look.pale, 0.35);
    pen.ball(pick(paints, luck[0]), 0, 0.02, 0.34, 0.05, 0, 0.018);
    pen.stroke(cream, 0.014, (c) => c.ellipse(0, 0.02, 0.27, 0.034, 0, 0, TAU));
    pen.blob(coat, [[-0.24, 0], [-0.26, -0.12], [-0.1, -0.2], [0.1, -0.17], [0.18, -0.06], [0.14, 0]], 0.022);
    pen.limb(coat, [[-0.22, -0.04], [-0.32, -0.02], [-0.36, -0.08]], [0.03, 0.026, 0.014], 0.02);
    pen.limb(coat, [[-0.12, -0.01], [0.02, 0.01]], [0.03, 0.028], 0.02);
    pen.blob(coat, [[0.04, -0.02], [0.03, -0.12], [0.12, -0.16], [0.2, -0.1], [0.32, -0.06], [0.32, -0.005], [0.18, 0.012]], 0.022);
    pen.disc(line, 0.32, -0.05, 0.022, 0.018);
    pen.blob(deep(look, coat, 0.35), [[0.07, -0.13], [0.0, -0.09], [0.0, 0.0], [0.07, -0.02], [0.11, -0.09]], 0.018);
    pen.arc(line, 0.014, 0.185, -0.075, 0.022, 0.2, Math.PI - 0.2);
  },
  // Somebody naps in the armchair with a cat on the knees
  ({ pen, room, person, luck }) => {
    const { look, paints } = room;
    const cover = pick(paints, luck[0]);
    pen.box(cover, -0.28, -0.6, 0.18, 0.56, [0.09, 0.05, 0, 0], 0.024);
    pen.box(deep(look, cover, 0.14), -0.26, -0.26, 0.42, 0.22, 0.03, 0.024);
    person(-0.02, 0.0, 0, 'doze', { old: true });
    pen.box(cover, -0.2, -0.3, 0.32, 0.28, [0.07, 0.07, 0.02, 0.02], 0.024);
    pen.disc(lerpColor(cover, look.pale, 0.3), -0.04, -0.17, 0.07);
    for (const x of [-0.16, 0.08]) pen.box(room.wood, x - 0.02, -0.03, 0.045, 0.04, 0.01, 0.016);
    pen.at(0.13, -0.24, 0.72, (p) => cat(p, room, pick([room.steel, room.wood, look.pale], luck[1]), 1), 0, false, 0.02);
  },
  // The snowman came in to warm up a little
  ({ pen, room }) => {
    const { look, cream, gold, red, line, wood, dusk } = room;
    const snow = lerpColor(cream, look.pale, 0.6);
    const shade = lerpColor(snow, dusk, 0.35);
    pen.blob(withAlpha(lerpColor(dusk, look.pale, 0.45), 0.9), [[-0.3, 0.02], [-0.1, -0.02], [0.2, -0.01], [0.34, 0.03], [0.1, 0.065], [-0.18, 0.06]], 0.012);
    for (const [y, rx, ry] of [[-0.14, 0.19, 0.16], [-0.38, 0.14, 0.13], [-0.57, 0.105, 0.1]]) {
      pen.ball(shade, 0, y, rx, ry, 0, 0.022);
      pen.disc(snow, -rx * 0.1, y - ry * 0.1, rx * 0.86, ry * 0.85);
    }
    for (const [x, y] of [[-0.12, -0.02], [0.1, 0.0], [0.17, -0.06]]) pen.ball(shade, x, y, 0.02, 0.035, 0, 0.012);
    pen.line(wood, 0.024, [0.12, -0.42], [0.27, -0.46]);
    for (const y of [-0.52, -0.42]) pen.line(wood, 0.016, [0.24, -0.455], [0.31, y]);
    pen.line(wood, 0.024, [-0.12, -0.42], [-0.25, -0.34]);
    pen.poly(gold, [[0.05, -0.59], [0.2, -0.555], [0.05, -0.545]], 0.014);
    for (const x of [-0.005, 0.065]) pen.arc(line, 0.014, x, -0.61, 0.018, Math.PI, TAU);
    pen.arc(line, 0.014, 0.035, -0.545, 0.045, 0.5, Math.PI - 0.6);
    pen.limb(red, [[-0.12, -0.475], [0.0, -0.45], [0.12, -0.48]], [0.028, 0.03, 0.028], 0.018);
    pen.limb(red, [[-0.08, -0.45], [-0.1, -0.28]], [0.028, 0.03], 0.018);
    // A pot for a hat
    pen.box(room.steel, -0.09, -0.79, 0.18, 0.14, [0.02, 0.02, 0.04, 0.04], 0.02);
    pen.box(room.steel, -0.11, -0.8, 0.22, 0.03, 0.012, 0.016);
  },
  // More wood for the fire
  ({ pen, room, person }) => {
    const { look, wood, line } = room;
    const log = (x: number, y: number) => {
      pen.ball(lerpColor(wood, look.pale, 0.5), x, y, 0.042, 0.042, 0, 0.018);
      pen.arc(wood, 0.01, x, y, 0.022, 0, TAU);
    };
    for (const [x, y] of [[-0.3, -0.045], [-0.21, -0.045], [-0.255, -0.12]]) log(x, y);
    person(0.02, 0, 0, 'stoke', { held: [null, (h) => {
      h.limb(line, [[-0.1, -0.04], [0.16, -0.04]], [0.04, 0.04], 0);
      h.limb(wood, [[-0.1, -0.04], [0.15, -0.04]], [0.032, 0.032], 0);
      h.disc(lerpColor(wood, look.pale, 0.5), 0.15, -0.04, 0.02, 0.032);
    }] });
  },
  // The scarf gets too long
  ({ pen, room, person, luck }) => {
    const { line, wood, paints, cream } = room;
    const wool = pick(paints, luck[0]);
    for (const [w, tone] of [[0.04, line], [0.022, wood]] as const) for (const x of [-0.2, 0.1]) pen.line(tone, w, [x, -0.2], [x - 0.01, 0]);
    pen.box(wood, -0.24, -0.23, 0.38, 0.045, 0.012, 0.02);
    person(-0.04, 0, 0, 'knit', { held: [null, (h) => {
      for (const t of [-0.6, 0.5]) h.line(line, 0.018, [0, 0], [Math.cos(t - 1.2) * 0.17, Math.sin(t - 1.2) * 0.17]);
    }] });
    const path: readonly Dot[] = [[0.08, -0.3], [0.19, -0.14], [0.23, 0.0], [0.05, 0.04], [-0.2, 0.03], [-0.34, 0.05]];
    pen.limb(wool, path, [0.04, 0.045, 0.045, 0.036, 0.036, 0.036], 0.02);
    const spots = sampleLimb(path, [1], 3);
    for (let i = 1; i < spots.length - 1; i += 2) {
      const a = Math.atan2(spots[i + 1][1] - spots[i - 1][1], spots[i + 1][0] - spots[i - 1][0]) + Math.PI / 2;
      pen.line(cream, 0.02, polar(0.028, a, spots[i][0], spots[i][1]), polar(-0.028, a, spots[i][0], spots[i][1]));
    }
  },
  // The bear sleeps through the winter
  ({ pen, room, luck }) => {
    const { look, wood, line, paints, cream } = room;
    const fur = deep(look, lerpColor(wood, look.pale, 0.1), 0.12);
    const cap = pick(paints, luck[0]);
    pen.blob(fur, [[-0.32, 0], [-0.35, -0.2], [-0.16, -0.36], [0.06, -0.3], [0.16, -0.12], [0.12, 0]], 0.026);
    pen.ball(fur, -0.2, -0.02, 0.075, 0.05, 0, 0.022);
    pen.blob(fur, [[0.0, -0.02], [-0.02, -0.17], [0.1, -0.23], [0.24, -0.17], [0.34, -0.08], [0.33, -0.01], [0.16, 0.015]], 0.024);
    pen.ball(fur, 0.05, -0.21, 0.042, 0.042, 0, 0.02);
    pen.blob(lerpColor(fur, look.pale, 0.4), [[0.24, -0.02], [0.24, -0.09], [0.33, -0.09], [0.345, -0.02]], 0);
    pen.disc(line, 0.335, -0.085, 0.024, 0.018);
    pen.arc(line, 0.016, 0.19, -0.1, 0.024, 0.2, Math.PI - 0.2);
    pen.blob(cap, [[0.06, -0.2], [0.14, -0.26], [0.23, -0.18], [0.14, -0.18]], 0.02);
    pen.limb(cap, [[0.12, -0.235], [0.02, -0.34], [-0.1, -0.3]], [0.05, 0.034, 0.014], 0.02);
    pen.ball(cream, -0.11, -0.29, 0.03, 0.03, 0, 0.016);
  },
  // Fox and goose, side by side
  ({ pen, room }) => {
    const { look, gold, red, cream, line } = room;
    const fox = lerpColor(red, gold, 0.45);
    pen.blob(fox, [[-0.33, 0], [-0.32, -0.12], [-0.16, -0.18], [0.0, -0.12], [0.02, 0]], 0.022);
    pen.poly(fox, [[-0.29, -0.13], [-0.32, -0.24], [-0.22, -0.18]], 0.02);
    pen.poly(fox, [[-0.2, -0.17], [-0.17, -0.27], [-0.12, -0.16]], 0.02);
    pen.blob(fox, [[-0.32, -0.12], [-0.2, -0.19], [-0.1, -0.13], [-0.13, -0.04], [-0.22, 0.015], [-0.3, -0.05]], 0.02);
    pen.facet(cream, [-0.28, -0.05], [-0.22, 0.01], [-0.15, -0.045], [-0.215, -0.07]);
    pen.disc(line, -0.225, 0.005, 0.016, 0.013);
    for (const x of [-0.265, -0.165]) pen.arc(line, 0.013, x, -0.095, 0.018, 0.1, Math.PI - 0.1);
    pen.limb(fox, [[-0.02, -0.03], [0.04, 0.02], [-0.1, 0.03]], [0.035, 0.045, 0.012], 0.02);
    pen.disc(cream, -0.08, 0.028, 0.03, 0.015);
    // The goose hides its head under a wing
    pen.blob(cream, [[0.06, 0], [0.05, -0.12], [0.15, -0.2], [0.27, -0.16], [0.36, -0.2], [0.33, -0.05], [0.24, 0]], 0.022);
    pen.limb(cream, [[0.1, -0.14], [0.08, -0.28], [0.15, -0.32], [0.21, -0.2]], [0.036, 0.03, 0.032, 0.03], 0.02);
    pen.blob(deep(look, cream, 0.12), [[0.14, -0.05], [0.16, -0.16], [0.28, -0.15], [0.32, -0.08], [0.24, -0.03]], 0.018);
    for (const x of [0.16, 0.22]) pen.line(gold, 0.018, [x, 0], [x + 0.03, 0.012]);
  },
  // Cocoa for everybody
  ({ room, person }) => {
    const { look, steel, cream, wood, paints } = room;
    person(-0.06, 0, 0, 'bring', { held: [null, (h) => {
      h.box(steel, -0.14, 0.01, 0.3, 0.03, 0.012, 0.016);
      for (const [i, x] of [-0.07, 0.07].entries()) {
        h.arc(paints[i % paints.length], 0.018, x + 0.05, -0.04, 0.025, -1.4, 1.4);
        h.box(paints[i % paints.length], x - 0.045, -0.08, 0.09, 0.09, [0.01, 0.01, 0.03, 0.03], 0.016);
        h.disc(deep(look, wood, 0.2), x, -0.08, 0.036, 0.012);
        h.curve(withAlpha(cream, 0.8), 0.016, [[x, -0.12], [x + 0.02, -0.16], [x - 0.01, -0.2], [x + 0.015, -0.25]]);
      }
    }] });
  },
];

/** The evening outside, with somebody who would like to come in */
function windowOf(pen: Pen, room: Room, visitor: number, luck: readonly number[]) {
  const { look, dusk, cream, gold, line, plank, wood, red } = room;
  const snow = lerpColor(cream, look.pale, 0.6);
  const [w, h] = [0.38, 0.52];
  pen.box(plank, -w / 2 - 0.035, -h - 0.035, w + 0.07, h + 0.07, 0.015, 0.024);
  const glass = (c: Ctx) => c.rect(-w / 2, -h, w, h);
  pen.form(dusk, glass, 0.014);
  pen.clip(glass, () => {
    pen.disc(lerpColor(dusk, snow, 0.35), -0.12, 0.02, 0.24, 0.16);
    pen.disc(lerpColor(dusk, snow, 0.55), 0.14, 0.05, 0.24, 0.15);
    for (const x of [-0.11, 0.13]) for (let k = 0; k < 3; k++) pen.facet(deep(look, dusk, 0.35), [x - 0.06 + k * 0.012, -0.1 - k * 0.055], [x + 0.06 - k * 0.012, -0.1 - k * 0.055], [x, -0.2 - k * 0.055]);
    if (visitor === 0) {
      // A deer
      const coat = lerpColor(wood, look.pale, 0.2);
      for (const s of [-1, 1]) {
        pen.curve(line, 0.018, [[s * 0.03, -0.27], [s * 0.08, -0.36], [s * 0.06, -0.44]]);
        pen.line(line, 0.016, [s * 0.075, -0.35], [s * 0.12, -0.41]);
        pen.limb(coat, [[s * 0.05, -0.24], [s * 0.12, -0.26]], [0.026, 0.01], 0.014);
      }
      pen.limb(coat, [[0, 0.05], [0, -0.12]], [0.08, 0.06], 0.018);
      pen.blob(coat, [[-0.066, -0.23], [0, -0.28], [0.066, -0.23], [0.04, -0.12], [0, -0.08], [-0.04, -0.12]], 0.018);
      for (const s of [-1, 1]) pen.disc(line, s * 0.036, -0.2, 0.011);
      pen.disc(line, 0, -0.1, 0.024, 0.017);
    } else if (visitor === 1) {
      // A snowman presses his nose against the pane
      pen.ball(snow, 0, -0.02, 0.17, 0.13, 0, 0.018);
      pen.ball(snow, 0, -0.18, 0.115, 0.105, 0, 0.018);
      pen.box(line, -0.08, -0.39, 0.16, 0.12, 0.01, 0);
      pen.box(line, -0.12, -0.285, 0.24, 0.024, 0.01, 0);
      for (const s of [-1, 1]) pen.disc(line, s * 0.042, -0.205, 0.012);
      pen.ball(gold, 0, -0.165, 0.027, 0.024, 0, 0.012);
      pen.arc(line, 0.012, 0, -0.15, 0.05, 0.5, Math.PI - 0.5);
      for (const s of [-1, 1]) pen.limb(red, [[s * 0.15, 0.02], [s * 0.13, -0.07]], [0.026, 0.03], 0.014);
    } else if (visitor === 2) {
      // Two sparrows have pulled in their heads
      for (const [i, x] of [-0.07, 0.07].entries()) {
        const coat = i ? lerpColor(wood, look.pale, 0.3) : room.steel;
        pen.ball(coat, x, -0.07, 0.068, 0.075, 0, 0.018);
        pen.disc(cream, x, -0.045, 0.042, 0.045);
        for (const s of [-1, 1]) pen.disc(line, x + s * 0.024, -0.1, 0.009);
        pen.poly(gold, [[x - 0.012, -0.088], [x + 0.012, -0.088], [x, -0.066]], 0.008);
      }
    }
    for (let i = 0; i < 16; i++) {
      const [a, b] = [(i * 0.618 + luck[0]) % 1, (i * 0.377 + luck[1]) % 1];
      pen.disc(snow, (a - 0.5) * w, -h + b * h * 0.86, 0.007 + (i % 3) * 0.003);
    }
    pen.blob(snow, [[-0.24, 0.05], [-0.2, -0.05], [-0.1, -0.03], [0, -0.045], [0.1, -0.025], [0.2, -0.06], [0.24, 0.05]], 0);
  });
  pen.line(line, 0.034, [0, -h], [0, 0]);
  pen.line(line, 0.034, [-w / 2, -h * 0.56], [w / 2, -h * 0.56]);
  pen.line(plank, 0.022, [0, -h], [0, 0]);
  pen.line(plank, 0.022, [-w / 2, -h * 0.56], [w / 2, -h * 0.56]);
  pen.box(plank, -w / 2 - 0.06, 0.02, w + 0.12, 0.045, 0.012, 0.022);
}

// scheme-mode: semantic — bg mixed into the walls, foregrounds for glazes, clothes and rugs
export const tiledStoveCorners: PatternGenerator = {
  name: 'tiled-stove-corners',
  displayName: 'Tiled Stove Corners',
  description:
    'Old tiled stoves with cornices, towers, benches and relief tiles warm the winter rooms: cats sleep on every ledge, socks dry, apples bake, a grandmother tells a story, and a snowman looks in through the window.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stoveSize = getParam(options, paramDefs, 'stoveSize');
    const relief = getParam(options, paramDefs, 'relief');
    const cosy = getParam(options, paramDefs, 'cosiness');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4, 96);
    const [slideX, slideY, firstStove, firstPaint, firstCorner, cornerStep] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.84, 1.92];
    const [offX, offY] = [(slideX - 0.5) * across, 0.8 + (slideY - 0.5) * 0.3];
    const line = lerpColor(ink, pale, night ? 0.02 : 0.05);
    const tone = (level: number) => toned(look, look.brights[0], level);
    const paints = single ? [look.brights[1], look.brights[0], look.brights[2]] : look.brights.map((color) => vivid(look, color));
    const wood = single ? tone(0.42) : near(look, 28, 0.42);
    const room: Room = {
      look,
      line,
      paints,
      cream: lerpColor(pale, near(look, 44, 0.85), single ? 0 : 0.18),
      gold: single ? tone(0.8) : near(look, 44, 0.72),
      red: single ? tone(0.36) : near(look, 6, 0.48),
      green: single ? tone(0.5) : near(look, 130, 0.5),
      wood,
      plank: single ? tone(night ? 0.34 : 0.54) : near(look, 30, night ? 0.36 : 0.52),
      brass: single ? tone(0.68) : lerpColor(near(look, 44, 0.66), wood, 0.15),
      steel: lerpColor(ink, pale, 0.66),
      dusk: single ? tone(night ? 0.2 : 0.34) : near(look, 222, night ? 0.3 : 0.4),
      relief,
      cosy,
    };
    const { cream, gold, plank } = room;
    const cats = [lerpColor(ink, pale, 0.2), lerpColor(room.gold, room.red, single ? 0.3 : 0.4), room.steel, lerpColor(cream, pale, 0.4), lerpColor(wood, pale, 0.25)];
    const stride = pick([1, 2, 3], cornerStep);

    const rows = [Math.floor((-halfY - offY) / down), Math.ceil((halfY - offY + 1.7) / down)];
    for (let row = rows[0]; row <= rows[1]; row++) {
      const floor = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const cols = [Math.floor((-halfX - shift) / across - 0.5), Math.ceil((halfX - shift) / across + 0.5)];
      const cells = Array.from({ length: cols[1] - cols[0] + 1 }, (_, i) => {
        const col = cols[0] + i;
        const serial = col + row * 2;
        return { col, serial, x: shift + col * across, luck: rolls(placeAt(row, col), 14), paintIndex: wrap(serial + Math.floor(firstPaint * paints.length), paints.length) };
      });
      const wallOf = (paintIndex: number) => (single ? lerpColor(tone(night ? 0.18 : 0.86), bg, 0.3) : lerpColor(toned(look, paints[wrap(paintIndex + 2, paints.length)], night ? 0.2 : 0.8), bg, 0.3));
      for (const { x, luck, paintIndex } of cells) {
        const wall = wallOf(paintIndex);
        const [left, top] = [x - across / 2, floor - down + 0.2];
        pen.flat(wall, left, top, across + 0.01, down);
        // Wallpaper
        const print = deep(look, wall, night ? 0 : 0.1);
        const mark = night ? lerpColor(wall, pale, 0.08) : print;
        for (let i = 0; i < 9; i++) for (let j = 0; j < 7; j++) {
          const [px, py] = [left + (i + 0.5 + (j % 2) * 0.5) * (across / 9), top + 0.12 + j * 0.19];
          if (px > left + across - 0.03) continue;
          if (luck[8] < 0.5) pen.at(px, py, 0.075, (p) => p.form(mark, MOTIFS[luck[8] < 0.25 ? 4 : 0], 0));
          else if (j === 0) pen.flat(mark, px - 0.03, top, 0.06, down);
        }
        // Panels below, floor, and light on it
        pen.box(lerpColor(plank, wall, 0.35), left, floor - 0.5, across, 0.42, 0, 0.018);
        for (let i = 0; i < 8; i++) pen.line(deep(look, lerpColor(plank, wall, 0.35), 0.25), 0.014, [left + (i + 0.5) * (across / 8), floor - 0.48], [left + (i + 0.5) * (across / 8), floor - 0.1]);
        pen.box(lerpColor(plank, wall, 0.1), left - 0.01, floor - 0.53, across + 0.02, 0.045, 0.01, 0.018);
        const ground = deep(look, plank, night ? 0.35 : 0.12);
        pen.box(ground, left, floor - 0.11, across, 0.24, 0, 0.018);
        for (let i = 0; i < 5; i++) pen.line(deep(look, ground, 0.25), 0.012, [left + ((i + luck[9]) * across) / 5, floor - 0.1], [left + ((i + luck[9]) * across) / 5 + (i - 2) * 0.04, floor + 0.12]);

        // The window goes where the stove leaves room
        const side = luck[3] < 0.5 ? -1 : 1;
        pen.at(x + side * 0.67, floor - 0.78, 0.86, (p) => windowOf(p, room, Math.floor(luck[4] * 3.6), [luck[5], luck[6]]), 0, false, 0.02);
        // Something hangs on the wall on the other side: a copper pan, a wreath or a coat
        const wallThing = luck[7];
        pen.at(x - side * 0.7, floor - 0.98, 1, (p) => {
          p.disc(line, 0, -0.14, 0.014);
          if (wallThing < 0.34) {
            p.line(room.brass, 0.03, [0, -0.13], [0, 0.02]);
            p.ball(room.brass, 0, 0.12, 0.12, 0.12, 0, 0.022);
            p.disc(lerpColor(room.brass, pale, 0.3), -0.02, 0.1, 0.085);
          } else if (wallThing < 0.67) {
            for (let i = 0; i < 12; i++) p.ball(i % 2 ? room.green : deep(look, room.green, 0.15), ...polar(0.11, (i / 12) * TAU, 0, 0), 0.045, 0.028, (i / 12) * TAU + 0.7, 0.014);
            for (let i = 0; i < 5; i++) p.disc(room.red, ...polar(0.115, i * 1.256 + 0.4), 0.014);
            for (const s of [-1, 1]) p.poly(room.red, [[0, 0.1], [s * 0.08, 0.06], [s * 0.08, 0.15]], 0.014);
          } else {
            const coat = paints[wrap(paintIndex + 1, paints.length)];
            p.blob(coat, [[0, -0.12], [0.1, -0.04], [0.14, 0.3], [0, 0.33], [-0.14, 0.3], [-0.1, -0.04]], 0.022);
            p.line(deep(look, coat, 0.4), 0.014, [0, -0.08], [0.01, 0.31]);
            p.limb(cream, [[-0.09, -0.06], [0, -0.02], [0.09, -0.06]], [0.03, 0.032, 0.03], 0.016);
          }
        });

        // The post between two rooms
        pen.box(plank, left - 0.045, top, 0.09, down - 0.18, 0, 0.02);
      }

      for (const { x, luck, paintIndex, serial } of cells) {
        const stove = STOVES[wrap(serial + Math.floor(firstStove * STOVES.length), STOVES.length)];
        const color = paints[paintIndex];
        const bright = luck[0] < 0.3 ? toned(look, cream, single ? 0.92 : 0.86) : color;
        const glaze: Glaze = {
          color: bright,
          trim: luck[0] < 0.3 ? color : luck[0] < 0.62 ? toned(look, cream, 0.84) : deep(look, color, 0.22),
          motifs: [0, 1, 2].map((k) => Math.floor(((luck[1] + k * 0.382) % 1) * MOTIFS.length)),
        };
        const open = luck[2] < 0.35 + cosy * 0.3;

        const side = luck[3] < 0.5 ? -1 : 1;
        // Glow on the wall and the floor
        const warm = withAlpha(lerpColor(gold, pale, 0.2), (night ? 0.07 : 0.13) * cosy);
        for (const k of [1, 0.78, 0.56]) pen.disc(warm, x, floor - 0.55, 0.84 * k, 0.86 * k);
        pen.disc(withAlpha(ink, 0.3), x + 0.02, floor - 0.075, (stove.foot + 0.08) * stoveSize, 0.03);
        pen.at(x, floor - 0.085, stoveSize, (p) => stove.draw(p, room, glaze, open), 0, false, 0.02);
        for (const k of [1, 0.66]) pen.disc(withAlpha(lerpColor(gold, pale, 0.25), 0.3 * (0.4 + cosy * 0.6)), x, floor + 0.035, (stove.foot + 0.24) * k, 0.075 * k);

        // Cats, kettles and mittens on the ledges
        for (const [i, [lx, ly, lw]] of stove.ledges.entries()) {
          const [there, kind, coat, dx] = [(luck[10] + i * 0.29) % 1, (luck[11] + i * 0.37) % 1, (luck[12] + i * 0.41) % 1, (luck[13] + i * 0.53) % 1];
          if (there > cosy * 1.05) continue;
          const size = Math.min(1, 0.62 + lw * 0.8);
          pen.at(x + (lx + (dx - 0.5) * Math.max(0, lw - 0.3)) * stoveSize, floor - 0.085 + ly * stoveSize, size, (p) => {
            if (kind < 0.76) cat(p, room, pick(cats, coat), Math.floor((kind / 0.76) * CATS));
            else {
              p.box(room.brass, -0.09, -0.14, 0.18, 0.14, [0.06, 0.06, 0.02, 0.02], 0.02);
              p.limb(room.brass, [[0.08, -0.07], [0.14, -0.14]], [0.022, 0.012], 0.018);
              p.arc(line, 0.022, 0, -0.14, 0.06, Math.PI, TAU);
              for (const s of [0, 1]) p.curve(withAlpha(pale, 0.75), 0.016, [[0.16 + s * 0.03, -0.17], [0.18 + s * 0.03, -0.22], [0.15 + s * 0.03, -0.27], [0.18 + s * 0.03, -0.33]]);
            }
          }, 0, lx > 0, 0.02);
        }

        // Socks dry on a cord from the stove to the wall
        const cord = (t: number): Dot => [x - side * mix(stove.foot * 0.4, across / 2, t), floor - 1.4 + Math.sin(t * Math.PI) * 0.09 - t * 0.06];
        if (luck[6] < cosy) {
          pen.curve(line, 0.014, [0, 0.25, 0.5, 0.75, 1].map(cord));
        }
        for (let i = 0; i < 5; i++) {
          const [sx, sy] = cord(0.34 + i * 0.135);
          const roll = (luck[5] + i * 0.31) % 1;
          if (luck[6] < cosy) sock(pen, room, sx, sy + 0.01, paints[Math.floor(roll * paints.length)], (luck[4] + i * 0.47) % 1, 0.95);
        }

      }

      // Two corners with company
      for (const { x, col, serial, paintIndex } of cells) {
        const stove = STOVES[wrap(serial + Math.floor(firstStove * STOVES.length), STOVES.length)];
        for (const way of [-1, 1]) {
          const index = wrap((serial * 2 + (way > 0 ? 1 : 0)) * stride + Math.floor(firstCorner * CORNERS.length), CORNERS.length);
          const [there, a, b, c] = rolls(placeAt(row, col, way + 5), 4);
          if (there > 0.25 + cosy * 0.75) continue;
          pen.at(x + way * Math.max(0.62, (stove.foot * stoveSize + across / 2) / 2 + 0.03), floor + 0.02, 1, (p) => CORNERS[index]({
            pen: p,
            room,
            luck: [a, b, c],
            person(px, py, k, pose, { size = 0.68, child = false, old = false, hat = 'none', held, chest, legs } = {}) {
              const wear = wearOf(look, guestAt(row, col, way, k), wallOf(paintIndex), paints);
              wear.child = child;
              wear.hat = hat;
              if (child && wear.style === 6) wear.style = 5;
              if (old) Object.assign(wear, { hair: distinct(wear.skin, [lerpColor(ink, pale, 0.78), ink], 60), style: wear.style === 6 ? 6 : 2 });
              if (legs) wear.legs = legs;
              p.disc(withAlpha(ink, 0.22), px + 0.04, py + 0.005, 0.16 * size, 0.03 * size);
              p.at(px, py, child ? 0.52 : size, (q) => drawPerson(q, wear, POSES[pose], { held, chest }), 0, false, 0.03);
            },
          }), 0, way > 0, 0.02);
        }
      }
      // Ceiling beam of this row, floor beam of the one above
      pen.box(deep(look, plank, 0.2), -halfX - 0.1, floor + 0.12, halfX * 2 + 0.2, 0.09, 0, 0.022);
    }
    ctx.restore();
  },
};
