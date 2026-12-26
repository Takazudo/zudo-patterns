import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pianoSize', label: 'Piano Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'height', label: 'Height', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'movers', label: 'Movers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

/** The palette's strong colours, none of them too dark or too pale for a painted thing */
function paintsOf(look: Look, low = 0.36, high = 0.74): string[] {
  const { ink, pale, brights, single } = look;
  if (single) return [0.36, 0.66, 0.5].map((level) => toned(look, brights[0], level));
  const span = Math.log(lightness(pale) / lightness(ink)) + 0.001;
  return brights.map((color) => toned(look, color, Math.max(low, Math.min(high, Math.log(lightness(color) / lightness(ink)) / span))));
}

function drawCat(pen: Pen, fur: string, dark: string, pose: 'sit' | 'sleep' | 'walk' | 'reach') {
  const { look } = pen;
  const head = (x: number, y: number, shut = false) => pen.at(x, y, 0.24, (h) => {
    h.poly(fur, [[-0.95, -0.2], [-0.85, -1.35], [-0.2, -0.85], [0.2, -0.85], [0.85, -1.35], [0.95, -0.2]]);
    h.ball(fur, 0, 0, 1.02, 0.86);
    h.facet(fur, [-0.8, -0.2], [-0.7, -0.95], [0.7, -0.95], [0.8, -0.2]);
    if (shut) for (const side of [-1, 1]) h.arc(dark, 0.12, side * 0.42, -0.08, 0.2, 0.2, Math.PI - 0.2);
    else for (const side of [-1, 1]) h.disc(dark, side * 0.42, -0.02, 0.13, 0.2);
    h.facet(near(look, 350, 0.6), [-0.13, 0.22], [0.13, 0.22], [0, 0.38]);
    if (h.pixel > 16) for (const side of [-1, 1]) for (const dy of [0.22, 0.42]) h.line(dark, 0.05, [side * 0.55, dy], [side * 1.25, dy + (dy - 0.32) * 0.8]);
  }, 0, false, 0.1);
  if (pose === 'sleep') {
    pen.ball(fur, 0, -0.24, 0.52, 0.25);
    for (const x of [-0.14, 0.04, 0.22]) pen.curve(dark, 0.04, [[x, -0.47 + Math.abs(x) * 0.05], [x + 0.05, -0.38], [x + 0.03, -0.3]]);
    pen.limb(fur, [[-0.42, -0.14], [-0.4, -0.03], [0.05, -0.02], [0.26, -0.05]], [0.06, 0.07, 0.065, 0.05]);
    head(0.4, -0.24, true);
  } else if (pose === 'sit') {
    pen.limb(fur, [[-0.24, -0.08], [-0.5, -0.06], [-0.56, -0.3], [-0.46, -0.42]], [0.06, 0.06, 0.055, 0.04]);
    pen.form(fur, (c) => {
      c.moveTo(-0.3, 0);
      c.bezierCurveTo(-0.46, -0.4, -0.12, -0.5, -0.04, -0.78);
      c.lineTo(0.22, -0.78);
      c.quadraticCurveTo(0.3, -0.4, 0.26, 0);
      c.closePath();
    });
    pen.line(dark, 0.02, [0.12, 0], [0.12, -0.26]);
    head(0.1, -0.88);
  } else if (pose === 'walk') {
    pen.limb(fur, [[-0.4, -0.42], [-0.62, -0.56], [-0.6, -0.86], [-0.48, -0.94]], [0.05, 0.05, 0.05, 0.035]);
    for (const [x, to] of [[-0.3, -0.38], [0.22, 0.32]]) pen.limb(deep(look, fur, 0.2), [[x, -0.34], [to, 0]], [0.07, 0.05]);
    pen.blob(fur, [[-0.42, -0.5], [0, -0.52], [0.36, -0.56], [0.36, -0.3], [0, -0.24], [-0.4, -0.26]]);
    for (const [x, to] of [[-0.28, -0.2], [0.26, 0.18]]) pen.limb(fur, [[x, -0.34], [to, 0]], [0.075, 0.05]);
    for (const x of [-0.2, -0.02, 0.16]) pen.line(dark, 0.04, [x, -0.52], [x + 0.02, -0.4]);
    head(0.46, -0.68);
  } else {
    // Stands on its hind legs with a paw up
    pen.limb(fur, [[-0.1, -0.12], [-0.4, -0.04], [-0.6, -0.16], [-0.58, -0.36]], [0.05, 0.05, 0.05, 0.035]);
    pen.limb(fur, [[-0.04, -0.2], [0, 0]], [0.11, 0.06]);
    pen.limb(fur, [[0.08, -0.7], [0.32, -0.98], [0.36, -1.18]], [0.06, 0.05, 0.055]);
    pen.limb(fur, [[-0.06, -0.24], [0.02, -0.52], [0.06, -0.78]], [0.17, 0.14, 0.11]);
    pen.limb(fur, [[0.06, -0.7], [0.24, -0.6], [0.32, -0.7]], [0.06, 0.05, 0.05]);
    head(0.02, -0.98);
  }
}

function drawDog(pen: Pen, fur: string, dark: string, collar: string, sits = false) {
  const { look } = pen;
  if (sits) {
    pen.limb(fur, [[-0.26, -0.1], [-0.46, -0.16], [-0.54, -0.36]], [0.05, 0.05, 0.03]);
    pen.form(fur, (c) => {
      c.moveTo(-0.34, 0);
      c.bezierCurveTo(-0.42, -0.4, -0.06, -0.46, 0, -0.74);
      c.lineTo(0.24, -0.74);
      c.quadraticCurveTo(0.3, -0.36, 0.24, 0);
      c.closePath();
    });
  } else {
    pen.limb(fur, [[-0.42, -0.5], [-0.6, -0.66], [-0.62, -0.84]], [0.05, 0.045, 0.025]);
    for (const [x, to] of [[-0.34, -0.46], [0.24, 0.36]]) pen.limb(deep(look, fur, 0.22), [[x, -0.36], [to, 0]], [0.08, 0.05]);
    pen.blob(fur, [[-0.46, -0.56], [0, -0.56], [0.36, -0.66], [0.4, -0.36], [0.02, -0.28], [-0.42, -0.28]]);
    for (const [x, to] of [[-0.32, -0.24], [0.28, 0.18]]) pen.limb(fur, [[x, -0.38], [to, 0]], [0.085, 0.05]);
  }
  const [hx, hy] = sits ? [0.14, -0.86] : [0.46, -0.82];
  pen.line(collar, 0.07, [hx - 0.16, hy + 0.18], [hx + 0.06, hy + 0.2]);
  pen.blob(fur, [[hx - 0.2, hy - 0.12], [hx, hy - 0.22], [hx + 0.16, hy - 0.1], [hx + 0.42, hy - 0.02], [hx + 0.42, hy + 0.1], [hx + 0.1, hy + 0.18], [hx - 0.18, hy + 0.12]]);
  pen.ball(dark, hx + 0.42, hy, 0.05, 0.04, 0, 0);
  pen.disc(dark, hx + 0.1, hy - 0.06, 0.028, 0.036);
  pen.limb(deep(look, fur, 0.4), [[hx - 0.1, hy - 0.14], [hx - 0.2, hy + 0.04], [hx - 0.16, hy + 0.2]], [0.05, 0.075, 0.05]);
}

// ── A slanted view of a street: x runs along the houses, y away from us, z up ─────────

type V = readonly [number, number, number];
const [ALONG_X, ALONG_Y, AWAY_X, AWAY_Y] = [0.95, 0.27, 0.6, -0.36];
const flatOf = ([x, y, z]: V): Dot => [ALONG_X * x + AWAY_X * y, ALONG_Y * x + AWAY_Y * y - z];
/** Along this line one looks into the picture */
const VIEW: V = [-0.632, 1, -0.531];
const spun = (yaw: number) => ([x, y, z]: V): V => [x * Math.cos(yaw) - y * Math.sin(yaw), x * Math.sin(yaw) + y * Math.cos(yaw), z];
const dotOf = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

interface Face {
  /** A corner and two edges */
  at: V;
  s: V;
  t: V;
  normal: V;
  tone: string;
  deco?: (pen: Pen, place: (s: number, t: number) => Dot) => void;
}
type Deco = Partial<Record<'front' | 'top' | 'right', Face['deco']>>;
function block(look: Look, [x0, y0, z0]: V, [x1, y1, z1]: V, color: string, deco: Deco = {}): Face[] {
  const [dx, dy, dz] = [x1 - x0, y1 - y0, z1 - z0];
  return [
    { at: [x0, y0, z0], s: [dx, 0, 0], t: [0, 0, dz], normal: [0, -1, 0], tone: color, deco: deco.front },
    { at: [x1, y1, z0], s: [-dx, 0, 0], t: [0, 0, dz], normal: [0, 1, 0], tone: deep(look, color, 0.3) },
    { at: [x1, y0, z0], s: [0, dy, 0], t: [0, 0, dz], normal: [1, 0, 0], tone: deep(look, color, 0.34), deco: deco.right },
    { at: [x0, y1, z0], s: [0, -dy, 0], t: [0, 0, dz], normal: [-1, 0, 0], tone: light(look, color, 0.1) },
    { at: [x0, y0, z1], s: [dx, 0, 0], t: [0, dy, 0], normal: [0, 0, 1], tone: light(look, color, 0.3), deco: deco.top },
  ];
}
function paintFaces(pen: Pen, faces: readonly Face[], yaw: number) {
  const turn = spun(yaw);
  const shown = faces
    .map((face) => ({ face, at: turn(face.at), s: turn(face.s), t: turn(face.t), normal: turn(face.normal) }))
    .filter(({ normal }) => dotOf(normal, VIEW) < -0.02)
    .map((one) => ({ ...one, far: dotOf([one.at[0] + (one.s[0] + one.t[0]) / 2, one.at[1] + (one.s[1] + one.t[1]) / 2, one.at[2] + (one.s[2] + one.t[2]) / 2], VIEW) }))
    .sort((a, b) => b.far - a.far);
  for (const { face, at, s, t } of shown) {
    const place = (i: number, j: number) => flatOf([at[0] + s[0] * i + t[0] * j, at[1] + s[1] * i + t[1] * j, at[2] + s[2] * i + t[2] * j]);
    pen.poly(face.tone, [place(0, 0), place(1, 0), place(1, 1), place(0, 1)]);
    face.deco?.(pen, place);
  }
}

interface Yard {
  look: Look;
  line: string;
  rope: string;
  gold: string;
  steel: string;
  red: string;
  wood: string;
  colors: readonly string[];
  /** The piano */
  paint: string;
  wall: string;
  wear: (k: number) => Wear;
}
const keys = (pale: string, line: string) => (pen: Pen, place: (s: number, t: number) => Dot) => {
  pen.facet(pale, place(0.03, 0.08), place(0.97, 0.08), place(0.97, 0.94), place(0.03, 0.94));
  if (pen.pixel < 34) return;
  for (let i = 1; i < 21; i++) {
    const s = 0.03 + (i / 21) * 0.94;
    pen.line(lerpColor(pale, line, 0.5), 0.008, place(s, 0.08), place(s, 0.94));
    if (![0, 3].includes(i % 7)) pen.facet(line, place(s - 0.014, 0.42), place(s + 0.014, 0.42), place(s + 0.014, 0.94), place(s - 0.014, 0.94));
  }
};
const shine = (color: string, from: number) => (pen: Pen, place: (s: number, t: number) => Dot) => {
  pen.facet(color, place(from, 0.04), place(from + 0.09, 0.04), place(from + 0.24, 0.96), place(from + 0.15, 0.96));
  pen.facet(color, place(from + 0.13, 0.04), place(from + 0.16, 0.04), place(from + 0.31, 0.96), place(from + 0.28, 0.96));
};

/** An upright piano about 1.25 wide around the origin; ropes end at the hook, `hook` above */
function upright(pen: Pen, yard: Yard, yaw: number, hook: number, ropes = true) {
  const { look, paint, gold, line, rope } = yard;
  const gloss = withAlpha(look.pale, 0.24);
  const dark = deep(look, paint, 0.25);
  const faces = [
    ...block(look, [-0.64, -0.28, -0.55], [0.64, 0.34, -0.46], dark),
    ...block(look, [-0.62, 0, -0.46], [0.62, 0.32, 0.56], paint, {
      front: (p, place) => {
        p.poly(dark, [place(0.07, 0.62), place(0.93, 0.62), place(0.93, 0.92), place(0.07, 0.92)], 0.014);
        p.poly(dark, [place(0.07, 0.08), place(0.93, 0.08), place(0.93, 0.38), place(0.07, 0.38)], 0.014);
        shine(gloss, 0.12)(p, place);
        p.poly(look.pale, [place(0.38, 0.64), place(0.62, 0.64), place(0.62, 0.84), place(0.38, 0.84)], 0.014);
        p.line(lerpColor(look.pale, line, 0.5), 0.012, place(0.5, 0.64), place(0.5, 0.84));
        for (const s of [0.46, 0.54]) p.line(gold, 0.03, place(s, 0.02), place(s, 0.1));
      },
      right: shine(gloss, 0.2),
    }),
    ...block(look, [-0.6, -0.28, -0.02], [0.6, 0, 0.1], paint, { top: keys(look.pale, line) }),
    ...block(look, [-0.62, -0.29, -0.03], [-0.55, 0.02, 0.17], paint),
    ...block(look, [0.55, -0.29, -0.03], [0.62, 0.02, 0.17], paint),
    ...block(look, [-0.58, -0.26, -0.46], [-0.5, -0.18, -0.02], paint),
    ...block(look, [0.5, -0.26, -0.46], [0.58, -0.18, -0.02], paint),
    ...block(look, [-0.65, -0.03, 0.56], [0.65, 0.35, 0.62], paint, { top: shine(gloss, 0.3) }),
  ];
  const turn = spun(yaw);
  const tie = (v: V) => flatOf(turn(v));
  const top: Dot = [0, -hook];
  const twice = (...points: Dot[]) => {
    pen.line(line, 0.042, ...points);
    pen.line(rope, 0.024, ...points);
  };
  if (ropes) for (const x of [-0.42, 0.42]) twice(top, tie([x, 0.34, 0.62]));
  paintFaces(pen, faces, yaw);
  if (ropes) for (const x of [-0.42, 0.42]) {
    twice(top, tie([x, -0.03, 0.62]), tie([x, -0.02, 0.17]), tie([x, -0.29, 0.1]), tie([x, -0.29, -0.55]));
  }
}

/** A grand piano with its lid up */
function grand(pen: Pen, yard: Yard, yaw: number, hook: number) {
  const { look, paint, gold, line, rope } = yard;
  const turn = spun(yaw);
  const gloss = withAlpha(look.pale, 0.26);
  const twice = (...points: Dot[]) => {
    pen.line(line, 0.042, ...points);
    pen.line(rope, 0.024, ...points);
  };
  const outline: Dot[] = [[-0.62, -0.58], [0.62, -0.58], [0.62, -0.08], [0.6, 0.1], [0.5, 0.26], [0.36, 0.38], [0.24, 0.52], [0.16, 0.68], [0.04, 0.8], [-0.14, 0.87], [-0.38, 0.87], [-0.54, 0.82], [-0.62, 0.7]];
  const [low, high] = [-0.12, 0.16];
  const put = (x: number, y: number, z: number) => flatOf(turn([x, y - 0.12, z]));
  const top: Dot = [0, -hook];
  twice(top, put(-0.5, 0.8, high));
  twice(top, put(0.2, 0.6, high));
  // Legs and pedals
  paintFaces(pen, [
    ...[[-0.52, -0.56], [0.44, -0.56], [-0.34, 0.56]].flatMap(([x, y]) => [
      ...block(look, [x, y, -0.62], [x + 0.1, y + 0.1, low], paint),
      ...block(look, [x + 0.02, y + 0.02, -0.68], [x + 0.08, y + 0.08, -0.62], gold),
    ]),
    ...block(look, [-0.05, -0.5, -0.6], [0.05, -0.42, low], paint),
  ], yaw);
  for (const x of [-0.05, 0.05]) pen.line(gold, 0.03, put(x, -0.4, -0.56), put(x, -0.56, -0.58));
  // The curved side
  for (let i = 0; i < outline.length; i++) {
    const [a, b] = [outline[i], outline[(i + 1) % outline.length]];
    const normal = turn([b[1] - a[1], a[0] - b[0], 0]);
    if (dotOf(normal, VIEW) >= 0) continue;
    const slope = normal[0] / Math.hypot(normal[0], normal[1]);
    pen.poly(slope > 0.2 ? deep(look, paint, 0.16 + slope * 0.24) : paint, [put(a[0], a[1], low), put(b[0], b[1], low), put(b[0], b[1], high), put(a[0], a[1], high)], i > 1 && i < 11 ? 0.008 : undefined);
  }
  pen.facet(gloss, put(-0.4, -0.58, low + 0.02), put(-0.28, -0.58, low + 0.02), put(-0.2, -0.58, high - 0.02), put(-0.32, -0.58, high - 0.02));
  // Inside
  pen.poly(light(look, paint, 0.24), outline.map(([x, y]) => put(x, y, high)));
  const inner = outline.map(([x, y]): Dot => [x * 0.9, Math.max(-0.22, y * 0.9 + 0.01)]);
  pen.poly(gold, inner.map(([x, y]) => put(x, y, high)), 0.018);
  if (pen.pixel > 40) for (let i = 0; i < 11; i++) {
    const x = -0.5 + i * 0.095;
    pen.line(deep(look, gold, 0.5), 0.01, put(x, -0.2, high), put(x - i * 0.012, Math.max(-0.08, 0.7 - i * 0.075), high));
  }
  keys(look.pale, line)(pen, (s, t) => put(-0.62 + s * 1.24, -0.57 + t * 0.2, high));
  pen.poly(paint, [put(-0.6, -0.34, high), put(0.6, -0.34, high), put(0.6, -0.25, high + 0.05), put(-0.6, -0.25, high + 0.05)], 0.016);
  // The lid stands on its stick
  const lean = 0.95;
  const lid = outline.filter(([, y]) => y > -0.3).concat([[-0.62, -0.24]]);
  const raised = [[0.62, -0.24] as Dot, ...lid].map(([x, y]) => put(-0.62 + (x + 0.62) * Math.cos(lean), y, high + 0.02 + (x + 0.62) * Math.sin(lean)));
  pen.line(line, 0.035, put(0.5, 0.0, high), put(-0.62 + 1.0 * Math.cos(lean), 0.0, high + Math.sin(lean)));
  pen.poly(light(look, paint, 0.12), raised, 0.034);
  pen.clip((c) => {
    for (const point of raised) c.lineTo(...point);
    c.closePath();
  }, () => {
    const [a, b] = [put(-0.3, -0.24, high + 0.4), put(-0.1, 0.8, high + 0.7)];
    pen.facet(gloss, [a[0] - 0.1, a[1] + 0.6], [a[0] + 0.05, a[1] + 0.6], [b[0] + 0.05, b[1] - 0.6], [b[0] - 0.1, b[1] - 0.6]);
  });
  twice(top, put(-0.56, -0.5, high));
  twice(top, put(0.58, -0.5, high));
  return put;
}

// ── People at work ─────────

const STAND: Pose = { hip: [0, -0.45], neck: [0.01, -0.77], hands: [[-0.18, -0.5], [0.18, -0.5]], feet: [[-0.06, -0.02], [0.06, 0]] };
const RIM = 0.028;
const MOVER = 0.88;
/** Leans back and pulls at a rope that comes from the upper right */
const puller = (pen: Pen, wear: Wear, x: number, y: number, mood: Mood, high = 0) => pen.at(x, y, MOVER, (p) => drawPerson(p, { ...wear, hat: 'cap', legs: 'trousers', sleeve: 0.45 }, { hip: [-0.08, -0.36], neck: [-0.22, -0.66], hands: [[0.12, -0.68 - high], [0.02, -0.6 - high * 0.6]], feet: [[0.2, -0.01], [0.06, 0]], legs: [-1, -1], arms: [1, 1], mood, nod: 0.14 }), 0, false, RIM / MOVER);

type Team = (pen: Pen, yard: Yard, wheel: Dot) => void;
const pullRope = (pen: Pen, { rope, line }: Yard, wheel: Dot, ...points: Dot[]) => {
  for (const [color, w] of [[line, 0.044], [rope, 0.026]] as const) pen.line(color, w, wheel, ...points);
};
/** The origin is on the pavement below the pulley. `wheel` is the left edge of the pulley's wheel. */
const TEAMS: readonly Team[] = [
  // Three pull, and one knows how
  (pen, yard, wheel) => {
    puller(pen, yard.wear(0), -1.36, -0.1, 'puff');
    puller(pen, yard.wear(1), -0.98, 0.02, 'open', 0.04);
    pullRope(pen, yard, wheel, [-0.52, -0.62], [-0.96, -0.52], [-1.34, -0.62], [-1.62, -0.3], [-1.56, -0.12]);
    puller(pen, yard.wear(2), -0.6, 0.12, 'puff', 0.06);
    pen.at(0.36, 0.5, MOVER, (p) => drawPerson(p, { ...yard.wear(3), hat: 'top', hatColor: yard.line, build: 1.2 }, { ...STAND, hands: [[0.3, -0.98], [-0.26, -0.92]], arms: [1, -1], face: -1, mood: 'open' }), 0, false, RIM);
  },
  // The winch
  (pen, yard, wheel) => {
    const { wood, line, steel } = yard;
    const at: Dot = [-0.86, -0.34];
    pullRope(pen, yard, wheel, [at[0] + 0.1, at[1]]);
    for (const x of [-0.18, 0.18]) pen.line(line, 0.09, [at[0] + x, at[1] - 0.06], [at[0] + x * 1.4, 0.14]);
    for (const x of [-0.18, 0.18]) pen.line(wood, 0.056, [at[0] + x, at[1] - 0.06], [at[0] + x * 1.4, 0.14]);
    pen.box(wood, at[0] - 0.22, at[1] - 0.12, 0.44, 0.2, 0.08);
    for (let i = 0; i < 5; i++) pen.line(yard.rope, 0.03, [at[0] - 0.12 + i * 0.06, at[1] - 0.11], [at[0] - 0.1 + i * 0.06, at[1] + 0.07]);
    pen.line(steel, 0.045, [at[0] - 0.24, at[1] - 0.02], [at[0] - 0.36, at[1] - 0.2], [at[0] - 0.46, at[1] - 0.2]);
    pen.at(at[0] - 0.72, 0.04, MOVER, (p) => drawPerson(p, { ...yard.wear(0), hat: 'cap' }, { ...STAND, hip: [-0.06, -0.42], neck: [0.04, -0.72], hands: [[0.3, -0.62], [0.32, -0.6]], feet: [[-0.2, 0], [0.14, 0]], mood: 'puff' }), 0, false, RIM);
    pen.at(0.4, 0.5, MOVER, (p) => drawPerson(p, yard.wear(1), { ...STAND, hands: [[0.12, -0.94], [-0.2, -0.86]], arms: [1, -1], face: -1, mood: 'open' }), 0, false, RIM);
  },
  // Two pull, and a neighbour brings a cushion
  (pen, yard, wheel) => {
    puller(pen, yard.wear(0), -1.1, 0, 'puff');
    pullRope(pen, yard, wheel, [-0.64, -0.56], [-1.06, -0.52], [-1.38, -0.24], [-1.28, -0.04]);
    puller(pen, yard.wear(1), -0.72, 0.1, 'puff', 0.06);
    pen.at(0.42, 0.48, MOVER, (p) => {
      drawPerson(p, { ...yard.wear(4), style: 2, hat: 'none', legs: 'skirt' }, { ...STAND, hands: [[-0.12, -0.62], [-0.32, -0.58]], face: -1, mood: 'open', nod: -0.12 });
      p.blob(yard.red, [[-0.62, -0.72], [-0.34, -0.66], [-0.06, -0.72], [-0.1, -0.56], [-0.08, -0.42], [-0.34, -0.48], [-0.6, -0.42], [-0.58, -0.56]]);
      p.line(light(yard.look, yard.red, 0.5), 0.02, [-0.52, -0.62], [-0.18, -0.52]);
      p.ball(yard.wear(4).skin, -0.18, -0.46, 0.032);
    }, 0, false, RIM);
  },
  // The children take the small one, the dog helps
  (pen, yard, wheel) => {
    pullRope(pen, yard, wheel, [-0.5, -0.42], [-0.86, -0.36], [-1.12, -0.32]);
    pen.at(-0.94, 0.02, 0.64, (p) => drawPerson(p, { ...yard.wear(0), child: true, legs: 'shorts' }, { hip: [-0.08, -0.36], neck: [-0.22, -0.66], hands: [[0.14, -0.62], [0.04, -0.58]], feet: [[0.2, -0.01], [0.06, 0]], legs: [-1, -1], arms: [1, 1], mood: 'laugh' }), 0, false, 0.042);
    pen.at(-0.56, 0.1, 0.64, (p) => drawPerson(p, { ...yard.wear(1), child: true }, { hip: [-0.08, -0.36], neck: [-0.22, -0.66], hands: [[0.14, -0.72], [0.04, -0.66]], feet: [[0.2, -0.01], [0.06, 0]], legs: [-1, -1], arms: [1, 1], mood: 'puff' }), 0, false, 0.042);
    pen.at(-1.48, -0.04, 0.5, (p) => drawDog(p, near(yard.look, 34, 0.68), yard.line, yard.red), 0, false, 0.055);
    pen.at(0.4, 0.48, MOVER, (p) => drawPerson(p, yard.wear(5), { ...STAND, hands: [[0.02, -0.62], [-0.02, -0.6]], face: -1, mood: 'laugh' }), 0, false, RIM);
  },
];

/** On or at the piano; the origin is its middle */
const GUESTS: readonly ((pen: Pen, yard: Yard, hook: number) => void)[] = [
  // Will not stop playing
  (pen, yard, hook) => {
    for (const x of [-0.98, -0.62]) pen.line(yard.line, 0.022, [x, 0.36], [0, -hook]);
    pen.box(yard.wood, -1.02, 0.33, 0.46, 0.07, 0.02);
    pen.at(-0.8, 0.36, 0.82, (p) => drawPerson(p, { ...yard.wear(6), top: yard.line, legs: 'trousers', style: 1 }, { hip: [0, -0.1], neck: [0.02, -0.42], hands: [[0.34, -0.36], [0.3, -0.26]], feet: [[0.28, 0.1], [0.24, 0.16]], legs: [-1, -1], mood: 'shut', nod: -0.2 }), 0, false, 0.034);
  },
  () => {},
];

// scheme-mode: semantic — bg tints the water, foregrounds paint houses, pianos and people
export const pianoHoistMovers: PatternGenerator = {
  name: 'piano-hoist-movers',
  displayName: 'Piano Hoist Movers',
  description:
    'Pianos hang on ropes and pulleys before tall slanted houses: movers pull, one only directs, a pianist will not stop playing in the air, a neighbour holds a cushion, a cat looks out of the lid and a grand piano turns slowly.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pianoSize = getParam(options, paramDefs, 'pianoSize');
    const lift = getParam(options, paramDefs, 'height');
    const movers = getParam(options, paramDefs, 'movers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.162, 44);
    const [slideX, slideY, firstJob, firstWall, firstWindow, jobStep, side] = rolls(forkRand(rand), 7);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    // The street falls to the right or to the left
    ctx.scale(side < 0.5 ? -unit : unit, unit);
    const pen = new Pen(ctx, look, unit, RIM);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const line = lerpColor(ink, look.brights[0], 0.05);
    const colors = paintsOf(look, 0.4, 0.74);
    const cold = look.single ? look.brights[0] : nearestHue(look.brights, 205);
    const water = night ? toned(look, lerpColor(cold, bg, 0.3), 0.26) : toned(look, lerpColor(cold, bg, 0.35), 0.72);
    pen.flat(water, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const [wide, floor, floors] = [2.16, 1.0, 3];
    const down = 5.55;
    const slope = ALONG_Y / ALONG_X;
    const [offX, offY] = [(slideX - 0.5) * wide, slideY * down];
    const reach = halfY + slope * halfX;
    const stride = pick([1, 3, 5, 7], jobStep);
    const pavement = night ? lerpColor(ink, pale, 0.36) : lerpColor(pale, ink, 0.12);
    for (let row = Math.floor((-reach - offY) / down) - 1; row <= Math.ceil((reach + 6 - offY) / down) + 1; row++) {
      const base = row * down + offY;
      const ground = (x: number, y: number, z = 0): Dot => {
        const [px, py] = flatOf([x, y, z]);
        return [px + offX, py + base];
      };
      // Only the part of the street that crosses the picture
      const [left, right] = [Math.max(-halfX, (-halfY - 2.4 - base) / slope + offX), Math.min(halfX, (halfY + 5.8 - base) / slope + offX)];
      if (left > right) continue;
      const [from, to] = [Math.floor((left - offX) / ALONG_X / wide) - 2, Math.ceil((right - offX) / ALONG_X / wide) + 2];
      const [x0, x1] = [from * wide - 1, (to + 1) * wide + 1];
      const quad = (color: string, ya: number, yb: number, za = 0, zb = za) => pen.facet(color, ground(x0, ya, za), ground(x1, ya, za), ground(x1, yb, zb), ground(x0, yb, zb));
      // Quay, water with a few flat waves
      quad(lerpColor(water, line, 0.18), -2.05, -2.05, -0.62, 0);
      for (let i = from * 3; i < to * 3; i++) {
        const [dx, dy, w] = rolls(cellAt(row, i, 9), 3);
        const [a, b] = [ground((i + dx) * wide * 0.33, -2.1 - dy * 1.6, -0.62), 0.24 + w * 0.3];
        pen.line(lerpColor(water, pale, night ? 0.2 : 0.4), 0.03, a, [a[0] + b * ALONG_X, a[1] + b * ALONG_Y]);
      }
      quad(pavement, -2.05, 0.6);
      quad(lerpColor(pavement, line, 0.4), -2.05, -2.05, -0.12, 0);
      quad(lerpColor(pavement, line, 0.12), -2.05, -1.86);
      for (let i = from * 2; i < to * 2 + 2; i++) pen.line(lerpColor(pavement, line, 0.2), 0.018, ground(i * wide * 0.5, 0), ground(i * wide * 0.5, -1.86));

      const houseAt = (col: number) => {
        const [setback, top, tint, tall] = rolls(cellAt(row, col), 4);
        const wall = colors[wrap(col + row * 2 + Math.floor(firstWall * colors.length), colors.length)];
        return {
          back: setback < 0.4 ? 0.34 : 0,
          gable: Math.floor(top * 4),
          tall: tall < 0.4 ? 0.3 : 0,
          wall: night ? lerpColor(wall, lerpColor(bg, line, 0.4), 0.46) : lerpColor(wall, pale, 0.42),
          trim: lerpColor(pale, wall, 0.1),
          door: distinct(wall, [colors[Math.floor(tint * colors.length)], ...colors], 90),
        };
      };
      const order = Array.from({ length: to - from + 1 }, (_, i) => from + i).sort((a, b) => houseAt(b).back - houseAt(a).back || a - b);
      for (const col of order) {
        const { back, gable, tall, wall, trim, door } = houseAt(col);
        const x = col * wide;
        const top = floors * floor + 0.18 + tall;
        const corner = ground(x, back);
        if (corner[0] > halfX + 1.2 || corner[0] + wide < -halfX - 1.2) continue;
        // Gables: steps, a bell, a point, a neck
        const h = top;
        const fronts: readonly (readonly Dot[])[] = [
          [[0, -h], [0.3, -h], [0.3, -h - 0.28], [0.6, -h - 0.28], [0.6, -h - 0.56], [0.86, -h - 0.56], [0.86, -h - 0.82], [wide - 0.86, -h - 0.82], [wide - 0.86, -h - 0.56], [wide - 0.6, -h - 0.56], [wide - 0.6, -h - 0.28], [wide - 0.3, -h - 0.28], [wide - 0.3, -h], [wide, -h]],
          [[0, -h], [0.12, -h - 0.16], [0.42, -h - 0.26], [0.6, -h - 0.6], [0.74, -h - 0.78], [wide - 0.74, -h - 0.78], [wide - 0.6, -h - 0.6], [wide - 0.42, -h - 0.26], [wide - 0.12, -h - 0.16], [wide, -h]],
          [[0, -h], [wide / 2 - 0.14, -h - 0.84], [wide / 2 + 0.14, -h - 0.84], [wide, -h]],
          [[0, -h], [0.5, -h - 0.12], [0.56, -h - 0.62], [0.8, -h - 0.72], [wide / 2, -h - 0.92], [wide - 0.8, -h - 0.72], [wide - 0.56, -h - 0.62], [wide - 0.5, -h - 0.12], [wide, -h]],
        ];
        const front = fronts[gable];
        const round = gable % 2 === 1;
        const edge = round ? sampleLimb(front, [0], 4).map(([u, v]): Dot => [u, v]) : front;
        const shape: Dot[] = [[0, 0.02], ...edge, [wide, 0.02]];
        // Side and roof behind the front
        const thick: Dot = [AWAY_X * 0.9, AWAY_Y * 0.9];
        const on = ([u, v]: Dot): Dot => [corner[0] + u * ALONG_X, corner[1] + u * ALONG_Y + v];
        const roof = deep(look, distinct(wall, [door, ...colors], 60), 0.3);
        for (let i = shape.length - 2; i >= 0; i--) {
          const [a, b] = [on(shape[i]), on(shape[i + 1])];
          const curved = round && i < shape.length - 2;
          const tone = i === shape.length - 2 ? deep(look, wall, 0.36) : round ? lerpColor(roof, line, Math.max(0, Math.min(0.5, 0.3 + (b[1] - a[1]) * 2))) : i % 2 ? roof : deep(look, roof, 0.16);
          pen.form(tone, (c) => {
            for (const point of [a, b, [b[0] + thick[0], b[1] + thick[1]], [a[0] + thick[0], a[1] + thick[1]]] as const) c.lineTo(point[0], point[1]);
            c.closePath();
          }, curved ? 0.02 : 0.016, curved ? tone : undefined);
        }
        ctx.save();
        ctx.transform(ALONG_X, ALONG_Y, 0, 1, corner[0], corner[1]);
        pen.poly(wall, shape);
        pen.line(trim, 0.07, ...edge);
        pen.flat(lerpColor(wall, line, 0.3), 0, -0.14, wide, 0.16);
        if (pen.pixel > 40) for (let j = 0; j < 9; j++) {
          const [u, v] = rolls(cellAt(row, col, 30 + j), 2);
          for (const k of [0, 1]) pen.flat(lerpColor(wall, line, 0.14), 0.1 + u * (wide - 0.4) + k * 0.1, -0.3 - v * (h - 0.4) + k * 0.075, 0.16, 0.055);
        }
        for (let f = 1; f < floors; f++) pen.flat(trim, 0, -f * floor - 0.12, wide, 0.05);
        pen.ball(lerpColor(line, pale, 0.12), wide / 2, -h - 0.14, 0.17, 0.2);
        // Windows
        for (let f = 0; f < floors; f++) for (const s of [0, 1]) {
          const cx = wide * (s ? 0.75 : 0.25);
          const foot = -f * floor - 0.24;
          if (f === 0 && s === 0) {
            pen.box(door, cx - 0.24, -0.88, 0.48, 0.9, [0.24, 0.24, 0, 0], 0.03);
            pen.box(lerpColor(look.pale, near(look, 46, 0.8), 0.5), cx - 0.12, -0.72, 0.24, 0.2, [0.12, 0.12, 0, 0], 0.016);
            pen.disc(trim, cx + 0.16, -0.36, 0.03);
            pen.flat(lerpColor(pavement, line, 0.3), cx - 0.32, -0.04, 0.64, 0.08);
            continue;
          }
          const [lit, what, pose] = rolls(cellAt(row, col, 10 + f * 2 + s), 3);
          const glass = lit < (night ? 0.6 : 0.3) ? lerpColor(near(look, 46, 0.86), pale, 0.2) : lerpColor(line, cold, 0.3);
          const [w, tallness] = [0.56, 0.68];
          pen.box(glass, cx - w / 2, foot - tallness, w, tallness, f === 2 ? [0.28, 0.28, 0, 0] : 0.02, 0.03);
          const wear = wearOf(look, wearAt(row, col, 50 + f * 2 + s), glass, colors);
          pen.clip((c) => c.rect(cx - w / 2, foot - tallness, w, tallness), () => {
            if (what < movers * 0.62 && pen.pixel < 28) {
              // Too small for a face
              pen.box(wear.top, cx - 0.13, foot - 0.24, 0.26, 0.3, 0.08, 0);
              pen.disc(wear.hair, cx, foot - 0.37, 0.12);
              pen.disc(wear.skin, cx, foot - 0.33, 0.09);
            } else if (what < movers * 0.62) pen.at(cx, foot + 0.4, 0.86, (p) => {
              // Straightened, so that nobody leans with the wall
              p.ctx.transform(1 / ALONG_X, -ALONG_Y / ALONG_X, 0, 1, 0, 0);
              drawPerson(p, { ...wear, child: pose > 0.85 }, { hip: [0, -0.5], neck: [0, -0.74], hands: pose < 0.4 ? [[-0.14, -0.62], [0.24, -0.98]] : [[-0.1, -0.6], [0.12, -0.6]], feet: [[0, 0], [0, 0]], arms: [-1, 1], face: pose < 0.6 ? 0 : s ? -1 : 1, mood: pose < 0.4 ? 'open' : pose < 0.7 ? 'laugh' : 'smile' });
            }, 0, false, 0.034);
            else if (what < 0.8) {
              const cloth = distinct(glass, [door, ...colors], 80);
              for (const d of [-1, 1]) pen.blob(cloth, [[cx + d * 0.3, foot - 0.72], [cx + d * 0.04, foot - 0.72], [cx + d * 0.14, foot - 0.36], [cx + d * 0.24, foot + 0.02], [cx + d * 0.32, foot + 0.02]], 0.018);
            } else {
              pen.poly(near(look, 14, 0.5), [[cx - 0.09, foot - 0.16], [cx + 0.09, foot - 0.16], [cx + 0.06, foot], [cx - 0.06, foot]], 0.018);
              for (const t of [-0.8, -0.3, 0.3, 0.8]) pen.ball(near(look, 140, 0.44), cx + Math.sin(t) * 0.12, foot - 0.2 - Math.cos(t) * 0.12, 0.045, 0.14, t, 0.014);
            }
          });
          pen.stroke(trim, 0.05, (c) => c.roundRect(cx - w / 2 - 0.02, foot - tallness - 0.02, w + 0.04, tallness + 0.04, f === 2 ? [0.3, 0.3, 0, 0] : 0.02));
          if (what >= movers * 0.62) pen.line(trim, 0.028, [cx, foot - tallness], [cx, foot]);
          pen.box(trim, cx - w / 2 - 0.08, foot, w + 0.16, 0.07, 0.01, 0.02);
        }
        ctx.restore();
      }
      // Beams, ropes and pianos hang before the fronts
      for (let col = from; col <= to; col++) {
        const { back, tall } = houseAt(col);
        const [swing, far, turn, tone, , busy, stuff] = rolls(cellAt(row, col, 1), 7);
        const job = wrap((col + row * 3) * stride + Math.floor(firstJob * 8), 8);
        const x = (col + 0.5) * wide;
        const paint = wrap(job, 3) === 0 ? lerpColor(ink, pale, 0.07) : distinct(houseAt(col).wall, [colors[Math.floor(tone * colors.length)], ...colors, ink], 100);
        const yard: Yard = {
          look,
          line,
          rope: lerpColor(near(look, 40, 0.8), pale, 0.4),
          gold: near(look, 45, 0.78),
          steel: lerpColor(ink, pale, 0.66),
          red: near(look, 5, 0.5),
          wood: lerpColor(near(look, 28, 0.5), near(look, 36, 0.62), 0.4),
          colors,
          paint,
          wall: houseAt(col).wall,
          wear: (k) => wearOf(look, wearAt(row, col, k), pavement, colors),
        };
        const top = floors * floor + 0.62 + tall;
        const out = -0.86;
        const [root, tip] = [ground(x, back, top), ground(x, out - 0.1, top)];
        for (const [color, w] of [[line, 0.15], [yard.wood, 0.1]] as const) pen.line(color, w, root, tip);
        for (const [color, w] of [[line, 0.09], [yard.wood, 0.05]] as const) pen.line(color, w, ground(x, back, top - 0.42), between(root, tip, 0.6));
        const pulley: Dot = [tip[0] + 0.04, tip[1] + 0.2];
        pen.line(line, 0.05, tip, pulley);
        const foot = ground(x, out);
        // The rope runs over the wheel: on one side the piano, on the other the crew
        const small = job % 4 === 3 ? 0.62 : 1;
        const size = 0.94 * pianoSize * small;
        const hook = 1.24;
        const lowest = foot[1] - 0.7 * size - 0.12;
        const highest = pulley[1] + 0.34 + hook * size;
        const y = mix(lowest, Math.min(lowest, highest), Math.max(0, Math.min(1, lift * 1.1 - 0.05 + (far - 0.5) * 0.55)));
        const px = pulley[0] + 0.1;
        const team = (p: Pen) => TEAMS[job % 4](p, yard, [pulley[0] - 0.1 - foot[0], pulley[1] - foot[1]]);
        pen.disc(withAlpha(line, 0.3), foot[0] + 0.1, foot[1] + 0.06, 0.66 * size, 0.2 * size, 0.1);
        for (const [color, w] of [[line, 0.046], [yard.rope, 0.028]] as const) pen.line(color, w, [px, pulley[1]], [px, y - hook * size]);
        if (busy < 0.3 + movers) pen.at(foot[0], foot[1], 1, team);
        else pullRope(pen, yard, [pulley[0] - 0.1, pulley[1]], [foot[0] - 0.7, foot[1] - 0.1], [foot[0] - 0.9, foot[1] + 0.06]);
        pen.ball(yard.steel, pulley[0], pulley[1], 0.115);
        pen.ball(line, pulley[0], pulley[1], 0.04, 0.04, 0, 0);
        pen.at(px, y, size, (p) => {
          const yaw = (turn - 0.5) * 0.9;
          p.arc(line, 0.05, 0, -hook + 0.05, 0.07, -1.4, 2.6);
          if (job % 2) upright(p, yard, yaw, hook - 0.1);
          else grand(p, yard, yaw * 1.3 - 0.1, hook - 0.1);
          if (job === 0 || job === 5) GUESTS[0](p, yard, hook - 0.1);
          if (job === 1 || job === 7) {
            // It was warm in there
            const [cx, cy] = flatOf(spun(yaw)([0.05, 0.14, 0.62]));
            p.poly(line, ([[-0.18, 0.04], [0.28, 0.04], [0.28, 0.26], [-0.18, 0.26]] as const).map(([u, v]) => flatOf(spun(yaw)([u, v, 0.62]))), 0.02);
            p.at(cx, cy + 0.36, 0.6, (q) => q.clip((c) => c.rect(-1, -2, 2, 1.4), () => drawCat(q, distinct(paint, [near(look, 28, 0.66), pale], 90), line, 'sit')), 0, false, 0.05);
          }
          if (job === 3) {
            const [cx, cy] = flatOf(spun(yaw)([0, 0.1, 0.62]));
            p.at(cx, cy + 0.04, 0.9, (q) => drawPerson(q, { ...yard.wear(8), hat: 'cap' }, { hip: [0, -0.08], neck: [0, -0.4], hands: [[-0.24, -0.68], [0.3, -0.3]], feet: [[0.02, 0.3], [0.16, 0.3]], legs: [-1, -1], arms: [-1, 1], mood: 'laugh' }), 0, false, 0.032);
          }
        }, (swing - 0.5) * 0.14);
        // What stands around
        if (stuff < 0.55) {
          const spot = ground(x + wide * 0.46, -1.72);
          if (stuff < 0.28) {
            pen.box(yard.wood, spot[0] - 0.2, spot[1] - 0.34, 0.4, 0.34, 0.01);
            for (const s of [-1, 1]) pen.line(deep(look, yard.wood, 0.4), 0.03, [spot[0] - 0.18, spot[1] - 0.17 + s * 0.14], [spot[0] + 0.18, spot[1] - 0.17 - s * 0.14]);
          } else {
            pen.box(line, spot[0] - 0.2, spot[1] - 0.32, 0.4, 0.09, 0.04);
            pen.line(line, 0.04, [spot[0], spot[1] - 0.24], [spot[0], spot[1] - 0.06]);
            for (const s of [-1, 1]) pen.line(line, 0.035, [spot[0], spot[1] - 0.08], [spot[0] + s * 0.14, spot[1]]);
          }
        }
      }
    }
    ctx.restore();
  },
};
