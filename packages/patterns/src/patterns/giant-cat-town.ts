import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'catSize', label: 'Cat Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'townScale', label: 'Town Scale', min: 0.7, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'mischief', label: 'Mischief', min: 0.25, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

/** Dots on a slanted grid. `full` gives their size from 0 to 0.7, and they never sit closer than some pixels. */
function screenTone(pen: Pen, color: string, [x0, y0, x1, y1]: Area, full: (x: number, y: number) => number, gap = 0.02) {
  const { ctx } = pen;
  const step = Math.max(gap, 4.4 / pen.pixel);
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let j = Math.floor(y0 / step); j * step <= y1; j++) for (let i = Math.floor(x0 / step); i * step <= x1; i++) {
    const [x, y] = [(i + (j % 2 ? 0.5 : 0)) * step, j * step];
    const r = Math.min(0.66, full(x, y)) * step;
    if (r < step * 0.1) continue;
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  }
  ctx.fill();
}

// ── Cats. One unit is about as high as a cat that sits. ─────────

interface Fur {
  base: string;
  mark: string;
  second: string;
  belly: string;
  /** Ears, paws and the end of the tail */
  tips: string;
  kind: 'plain' | 'tabby' | 'patches' | 'spots' | 'mask' | 'bib';
  eye: string;
  pink: string;
  line: string;
  shade: string;
}
type CatMood = 'calm' | 'happy' | 'sleep' | 'keen';

/** Fur with its marks and a tone on the side away from the light */
function pelt(pen: Pen, fur: Fur, points: readonly Dot[], [x0, y0, x1, y1]: Area, lying = true, more?: () => void) {
  const trace = (c: Ctx) => traceSmooth(c, points);
  const [w, h] = [x1 - x0, y1 - y0];
  pen.form(fur.base, trace, pen.rim, fur.line);
  pen.clip(trace, () => {
    if (fur.kind === 'tabby') {
      const count = Math.round((lying ? w : h) / 0.115);
      for (let i = 0; i < count; i++) {
        const t = (i + 0.4) / count;
        if (lying) pen.limb(fur.mark, [[x0 + w * t, y0 - 0.02], [x0 + w * t + 0.025, y0 + h * 0.24], [x0 + w * t - 0.015, y0 + h * (0.44 + (i % 2) * 0.12)]], [0.026, 0.02, 0.003], 0);
        else for (const s of [0, 1]) pen.limb(fur.mark, [[s ? x1 : x0, y0 + h * t], [mix(s ? x1 : x0, x0 + w / 2, 0.42), y0 + h * t + 0.02], [mix(s ? x1 : x0, x0 + w / 2, 0.72), y0 + h * t]], [0.026, 0.02, 0.003], 0);
      }
    }
    if (fur.kind === 'patches') for (const [x, y, rx, ry, which] of [[0.2, 0.2, 0.2, 0.34, 0], [0.62, 0.12, 0.17, 0.28, 1], [0.9, 0.55, 0.16, 0.34, 0], [0.42, 0.72, 0.1, 0.14, 1]]) {
      pen.blob(which ? fur.second : fur.mark, Array.from({ length: 7 }, (_, i): Dot => polar(1 + (i % 2 ? 0.16 : -0.12), (i / 7) * TAU + x * 5)).map(([a, b]): Dot => [x0 + w * x + a * w * rx, y0 + h * y + b * h * ry]), 0);
    }
    if (fur.kind === 'spots') for (let j = 0; j * 0.1 < h; j++) for (let i = 0; i * 0.13 < w; i++) pen.disc(fur.mark, x0 + i * 0.13 + (j % 2) * 0.065, y0 + 0.03 + j * 0.1, 0.027 + ((i * 3 + j) % 3) * 0.007, 0.021, i + j);
    more?.();
    screenTone(pen, fur.shade, [x0, y0, x1, y1], (x, y) => ((y - y0) / h - 0.42) * 0.62 + ((x - x0) / w - 0.5) * 0.34);
  });
}

function furLimb(pen: Pen, fur: Fur, points: readonly Dot[], widths: readonly number[], tail = false, far = false) {
  const base = far ? lerpColor(fur.base, fur.line, 0.2) : fur.base;
  pen.limb(base, points, widths);
  const spots = sampleLimb(points, widths, 5);
  if (fur.kind === 'tabby' || (tail && fur.kind === 'spots')) for (let i = 2; i < spots.length - 1; i += tail ? 2 : 3) {
    const [[x, y, r], [nx, ny]] = [spots[i], spots[i + 1]];
    const a = Math.atan2(ny - y, nx - x) + Math.PI / 2;
    pen.line(far ? deep(pen.look, fur.mark, 0.2) : fur.mark, 0.032, [x + Math.cos(a) * r * 0.92, y + Math.sin(a) * r * 0.92], tail ? [x - Math.cos(a) * r * 0.92, y - Math.sin(a) * r * 0.92] : [x + Math.cos(a) * r * 0.1, y + Math.sin(a) * r * 0.1]);
  }
  if (fur.tips !== fur.base) {
    const from = Math.floor(spots.length * (tail ? 0.72 : 0.7));
    pen.limb(far ? lerpColor(fur.tips, fur.line, 0.2) : fur.tips, spots.slice(from).map(([x, y]): Dot => [x, y]), spots.slice(from).map(([, , r]) => r), 0);
  }
}

function paw(pen: Pen, fur: Fur, x: number, y: number, r = 0.062, turn = 0) {
  pen.at(x, y, r, (p) => {
    p.form(fur.tips, (c) => c.ellipse(0.15, 0, 1.32, 0.86, 0, 0, TAU), 0.17, fur.line);
    for (const k of [0.45, 0.95]) p.line(fur.tips === fur.line ? pen.look.pale : fur.line, 0.13, [k, 0.02], [k + 0.08, 0.56]);
  }, turn);
}

/** Head with a radius of one */
function catHead(pen: Pen, fur: Fur, mood: CatMood, gaze: Dot = [0, 0]) {
  const { look } = pen;
  const { base, mark, second, belly, tips, kind, eye, pink, line } = fur;
  for (const s of [-1, 1]) {
    const tone = kind === 'mask' ? tips : kind === 'patches' ? (s < 0 ? mark : second) : base;
    pen.form(tone, (c) => {
      c.moveTo(s * 1.0, 0);
      c.quadraticCurveTo(s * 1.14, -0.8, s * 1.0, -1.26);
      c.quadraticCurveTo(s * 0.52, -1.08, s * 0.16, -0.74);
      c.closePath();
    }, pen.rim, line);
    pen.facet(pink, [s * 0.84, -0.5], [s * 0.9, -1.02], [s * 0.44, -0.8]);
  }
  const skull: Dot[] = [[0, -0.84], [0.56, -0.76], [0.98, -0.26], [1.12, 0.2], [0.76, 0.66], [0, 0.82], [-0.76, 0.66], [-1.12, 0.2], [-0.98, -0.26], [-0.56, -0.76]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  pen.form(base, trace, pen.rim, line);
  pen.clip(trace, () => {
    if (kind === 'tabby') {
      for (const x of [-0.28, 0, 0.28]) pen.limb(mark, [[x * 1.2, -0.95], [x * 0.8, -0.44]], [0.1, 0.03], 0);
      for (const s of [-1, 1]) for (const y of [0, 0.26]) pen.limb(mark, [[s * 1.2, y - 0.05], [s * 0.74, y + 0.04]], [0.075, 0.02], 0);
    }
    if (kind === 'patches') {
      pen.disc(mark, -0.62, -0.42, 0.56, 0.6, 0.4);
      pen.disc(second, 0.78, -0.56, 0.42, 0.44);
    }
    if (kind === 'spots') for (const [x, y] of [[-0.3, -0.62], [0, -0.68], [0.3, -0.62], [-0.84, 0.1], [0.84, 0.1], [-0.72, 0.34], [0.72, 0.34]]) pen.disc(mark, x, y, 0.09, 0.07);
    if (kind === 'mask') pen.disc(tips, 0, 0.16, 0.66, 0.6);
    if (kind === 'bib') pen.facet(belly, [0, -0.6], [0.34, 0.2], [0.8, 1], [-0.8, 1], [-0.34, 0.2]);
    screenTone(pen, fur.shade, [-1.2, -0.2, 1.2, 0.9], (x, y) => (y - 0.2) * 0.62 + x * 0.2, 0.1);
  });
  const muzzle = kind === 'mask' ? lerpColor(tips, base, 0.3) : belly;
  for (const s of [-1, 1]) pen.disc(muzzle, s * 0.2, 0.36, 0.3, 0.25);
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.46, -0.06];
    const dark = distinct(kind === 'patches' ? (s < 0 ? mark : base) : kind === 'mask' ? tips : base, [look.ink, look.pale], 95);
    if (mood === 'calm' || mood === 'keen') {
      const r = mood === 'keen' ? 0.29 : 0.25;
      pen.ball(eye, x, y, r, r * 1.04, 0, 0.07);
      pen.disc(look.ink, x + gaze[0] * 0.08, y + gaze[1] * 0.06, mood === 'keen' ? 0.2 : 0.1, mood === 'keen' ? 0.22 : 0.21);
      pen.disc(look.pale, x + gaze[0] * 0.08 - 0.07, y + gaze[1] * 0.06 - 0.1, 0.065);
    } else pen.arc(dark, 0.095, x, y + (mood === 'happy' ? 0.12 : -0.08), 0.22, mood === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, mood === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
  }
  const lip = distinct(muzzle, [look.ink, look.pale], 95);
  pen.form(pink, (c) => {
    c.moveTo(-0.13, 0.17);
    c.quadraticCurveTo(0, 0.12, 0.13, 0.17);
    c.quadraticCurveTo(0.08, 0.3, 0, 0.31);
    c.quadraticCurveTo(-0.08, 0.3, -0.13, 0.17);
  }, 0.03, look.ink);
  pen.curve(lip, 0.055, [[-0.26, 0.4], [-0.12, 0.49], [0, 0.32], [0.12, 0.49], [0.26, 0.4]]);
  for (const s of [-1, 1]) for (const k of [-1, 0, 1]) pen.line(withAlpha(look.ink, 0.85), 0.03, [s * 0.62, 0.34 + k * 0.09], [s * 1.5, 0.3 + k * 0.24]);
}
const headAt = (pen: Pen, fur: Fur, x: number, y: number, r: number, mood: CatMood, turn = 0, gaze: Dot = [0, 0]) => pen.at(x, y, r, (head) => catHead(head, fur, mood, gaze), turn, false, 0.07);

const POSES = {
  sit(pen: Pen, fur: Fur, mood: CatMood, push = false) {
    furLimb(pen, fur, [[0.22, -0.08], [0.5, -0.03], [0.68, -0.14], [0.6, -0.3]], [0.06, 0.06, 0.055, 0.03], true);
    pelt(pen, fur, [[0, -0.74], [0.18, -0.64], [0.28, -0.4], [0.35, -0.12], [0.26, 0], [-0.26, 0], [-0.35, -0.12], [-0.28, -0.4], [-0.18, -0.64]], [-0.36, -0.76, 0.36, 0.02], false, () => {
      if (fur.belly !== fur.base) pen.disc(fur.belly, 0, -0.42, 0.13, 0.24);
    });
    for (const s of [-1, 1]) {
      pen.curve(fur.line, 0.012, [[s * 0.2, -0.27], [s * 0.31, -0.18], [s * 0.3, -0.05]]);
      paw(pen, fur, s * 0.25, -0.035, 0.05);
    }
    if (push) {
      furLimb(pen, fur, [[0.06, -0.44], [0.07, -0.24], [0.06, -0.06]], [0.07, 0.056, 0.052]);
      paw(pen, fur, 0.05, -0.035);
      furLimb(pen, fur, [[-0.12, -0.56], [-0.34, -0.5], [-0.52, -0.6]], [0.075, 0.06, 0.055]);
      paw(pen, fur, -0.54, -0.61, 0.058, 3.4);
    } else for (const s of [-1, 1]) {
      furLimb(pen, fur, [[s * 0.09, -0.46], [s * 0.085, -0.24], [s * 0.075, -0.06]], [0.066, 0.056, 0.052]);
      paw(pen, fur, s * 0.07 - 0.01, -0.035);
    }
    headAt(pen, fur, push ? -0.03 : 0, -0.84, 0.215, mood, push ? -0.12 : 0, push ? [-0.9, 0.4] : [0, 0]);
  },
  walk(pen: Pen, fur: Fur, mood: CatMood) {
    furLimb(pen, fur, [[-0.5, -0.56], [-0.72, -0.68], [-0.77, -0.92], [-0.62, -1.04]], [0.05, 0.05, 0.048, 0.03], true);
    furLimb(pen, fur, [[-0.28, -0.4], [-0.24, -0.2], [-0.14, -0.04]], [0.1, 0.062, 0.05], false, true);
    furLimb(pen, fur, [[0.26, -0.4], [0.36, -0.24], [0.5, -0.12]], [0.085, 0.06, 0.05], false, true);
    pelt(pen, fur, [[-0.53, -0.44], [-0.49, -0.62], [-0.28, -0.69], [0.08, -0.65], [0.36, -0.71], [0.48, -0.55], [0.42, -0.33], [0.14, -0.26], [-0.2, -0.26], [-0.46, -0.3]], [-0.54, -0.72, 0.5, -0.24], true, () => {
      if (fur.belly !== fur.base) pen.disc(fur.belly, 0.05, -0.25, 0.36, 0.08);
    });
    furLimb(pen, fur, [[-0.4, -0.42], [-0.5, -0.22], [-0.46, -0.05]], [0.13, 0.07, 0.054]);
    paw(pen, fur, -0.44, -0.04);
    furLimb(pen, fur, [[0.35, -0.46], [0.28, -0.22], [0.2, -0.05]], [0.1, 0.065, 0.054]);
    paw(pen, fur, 0.22, -0.04);
    headAt(pen, fur, 0.52, -0.8, 0.215, mood, 0.05, [0.6, 0.4]);
  },
  sleep(pen: Pen, fur: Fur) {
    pelt(pen, fur, [[-0.7, -0.08], [-0.68, -0.3], [-0.42, -0.5], [-0.02, -0.54], [0.34, -0.44], [0.54, -0.2], [0.5, 0], [-0.54, 0]], [-0.7, -0.55, 0.56, 0.02], true);
    pen.curve(fur.line, 0.013, [[-0.2, -0.3], [-0.42, -0.34], [-0.55, -0.16], [-0.4, -0.02]]);
    furLimb(pen, fur, [[-0.62, -0.12], [-0.54, -0.02], [-0.2, 0], [0.14, -0.03]], [0.06, 0.066, 0.06, 0.036], true);
    furLimb(pen, fur, [[0.2, -0.14], [0.4, -0.03], [0.7, -0.03]], [0.07, 0.058, 0.052]);
    paw(pen, fur, 0.74, -0.03);
    headAt(pen, fur, 0.47, -0.24, 0.215, 'sleep', 0.16);
  },
  reach(pen: Pen, fur: Fur, mood: CatMood) {
    furLimb(pen, fur, [[-0.24, -0.16], [-0.46, -0.05], [-0.62, -0.2], [-0.56, -0.4]], [0.06, 0.058, 0.05, 0.03], true);
    furLimb(pen, fur, [[0.02, -0.28], [0.14, -0.14], [0.08, -0.05]], [0.12, 0.07, 0.05], false, true);
    paw(pen, fur, 0.13, -0.035);
    furLimb(pen, fur, [[0.1, -0.74], [0.28, -0.72], [0.4, -0.84]], [0.07, 0.056, 0.05], false, true);
    pelt(pen, fur, [[0.03, -0.88], [0.17, -0.78], [0.17, -0.52], [0.15, -0.28], [0, -0.12], [-0.22, -0.1], [-0.32, -0.28], [-0.24, -0.56], [-0.12, -0.8]], [-0.33, -0.9, 0.19, -0.08], false, () => {
      if (fur.belly !== fur.base) pen.disc(fur.belly, 0.13, -0.5, 0.09, 0.3, 0.05);
    });
    furLimb(pen, fur, [[-0.16, -0.28], [-0.02, -0.16], [-0.14, -0.05]], [0.14, 0.09, 0.055]);
    paw(pen, fur, -0.09, -0.035, 0.066);
    furLimb(pen, fur, [[0.05, -0.74], [0.24, -0.86], [0.34, -1.04]], [0.08, 0.062, 0.052]);
    paw(pen, fur, 0.35, -1.07, 0.056, -1.1);
    headAt(pen, fur, 0.04, -0.97, 0.205, mood, -0.1, [0.9, -0.6]);
  },
  drink(pen: Pen, fur: Fur) {
    furLimb(pen, fur, [[-0.56, -0.5], [-0.74, -0.62], [-0.76, -0.86], [-0.6, -0.94]], [0.05, 0.052, 0.048, 0.03], true);
    furLimb(pen, fur, [[-0.3, -0.34], [-0.22, -0.18], [-0.3, -0.05]], [0.1, 0.07, 0.05], false, true);
    pelt(pen, fur, [[-0.62, -0.32], [-0.58, -0.56], [-0.36, -0.67], [-0.04, -0.58], [0.26, -0.46], [0.46, -0.26], [0.36, -0.1], [0.08, -0.12], [-0.3, -0.16], [-0.54, -0.18]], [-0.63, -0.68, 0.48, -0.08], true);
    furLimb(pen, fur, [[-0.42, -0.36], [-0.32, -0.18], [-0.46, -0.05]], [0.14, 0.085, 0.054]);
    paw(pen, fur, -0.42, -0.04);
    furLimb(pen, fur, [[0.16, -0.26], [0.1, -0.12], [0.24, -0.04]], [0.08, 0.06, 0.05]);
    paw(pen, fur, 0.28, -0.035);
    pen.form(fur.pink, (c) => c.ellipse(0.62, 0.02, 0.028, 0.075, 0.1, 0, TAU), 0.01);
    headAt(pen, fur, 0.55, -0.22, 0.21, 'happy', 0.3);
  },
  /** Seen from behind; the tail is a slide */
  slide(pen: Pen, fur: Fur) {
    pelt(pen, fur, [[0, -0.76], [0.19, -0.66], [0.3, -0.42], [0.38, -0.14], [0.3, 0], [-0.3, 0], [-0.38, -0.14], [-0.3, -0.42], [-0.19, -0.66]], [-0.39, -0.78, 0.39, 0.02], false);
    for (const s of [-1, 1]) pen.curve(fur.line, 0.012, [[s * 0.18, -0.24], [s * 0.33, -0.18], [s * 0.34, -0.03]]);
    furLimb(pen, fur, SLIDE, [0.075, 0.082, 0.08, 0.074, 0.066, 0.05], true);
    headAt(pen, fur, 0.02, -0.86, 0.215, 'calm', 0.1, [1, 0.7]);
  },
  belly(pen: Pen, fur: Fur) {
    furLimb(pen, fur, [[-0.5, -0.1], [-0.76, -0.04], [-0.96, -0.12], [-1.02, -0.28]], [0.055, 0.055, 0.05, 0.028], true);
    furLimb(pen, fur, [[-0.24, -0.34], [-0.2, -0.56], [-0.08, -0.62]], [0.1, 0.066, 0.05], false, true);
    furLimb(pen, fur, [[0.34, -0.3], [0.42, -0.5], [0.52, -0.5]], [0.07, 0.054, 0.05], false, true);
    pelt(pen, fur, [[-0.56, -0.04], [-0.6, -0.22], [-0.42, -0.4], [-0.02, -0.46], [0.34, -0.38], [0.54, -0.18], [0.5, 0], [-0.4, 0.01]], [-0.62, -0.47, 0.56, 0.02], true, () => pen.disc(lerpColor(fur.belly, fur.base, 0.12), 0, -0.42, 0.46, 0.17));
    furLimb(pen, fur, [[-0.4, -0.26], [-0.44, -0.54], [-0.3, -0.64]], [0.13, 0.075, 0.054]);
    paw(pen, fur, -0.27, -0.66, 0.058, -0.6);
    furLimb(pen, fur, [[0.2, -0.32], [0.18, -0.54], [0.3, -0.58]], [0.08, 0.06, 0.05]);
    paw(pen, fur, 0.33, -0.585, 0.056, 0.4);
    headAt(pen, fur, 0.68, -0.27, 0.215, 'happy', 1.75);
  },
  /** Only the face and two paws come over the roofs */
  peek(pen: Pen, fur: Fur, mood: CatMood) {
    pelt(pen, fur, [[0, -0.6], [0.34, -0.46], [0.46, -0.1], [0.4, 0.06], [-0.4, 0.06], [-0.46, -0.1], [-0.34, -0.46]], [-0.47, -0.6, 0.47, 0.06], false);
    headAt(pen, fur, 0, -0.62, 0.3, mood, 0, [0.4, 0.9]);
    for (const s of [-1, 1]) {
      furLimb(pen, fur, [[s * 0.42, -0.06], [s * 0.46, -0.22], [s * 0.4, -0.27]], [0.1, 0.085, 0.074]);
      pen.at(s * 0.4, -0.27, 0.088, (p) => {
        p.form(fur.tips, (c) => c.ellipse(0, 0, 1.05, 0.9, 0, 0, TAU), 0.15, fur.line);
        for (const k of [-0.34, 0.34]) p.line(fur.line, 0.11, [k, 0.12], [k, 0.72]);
      });
    }
  },
};
const SLIDE: readonly Dot[] = [[0.16, -0.12], [0.3, -0.48], [0.56, -0.62], [0.82, -0.42], [1.02, -0.14], [1.28, -0.05]];

// ── The town ─────────

interface Town {
  pen: Pen;
  look: Look;
  scale: number;
  /** Paper of this row, for walls and clouds */
  paper: string;
  roofs: readonly string[];
  line: string;
  lit: string;
  green: string;
  /** Clothes for tiny people */
  person: (x: number, y: number, k: number, pose?: keyof typeof STANCES, mirror?: boolean, size?: number) => void;
}

const STANCES = {
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.98], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.28, -0.96]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  slide: { hip: [-0.08, -0.08], neck: [-0.14, -0.4], hands: [[-0.28, -0.66], [0.04, -0.7]], feet: [[0.32, -0.06], [0.33, -0.02]], arms: [-1, -1], mood: 'laugh' },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.26, -0.88], [0.28, -0.72]], feet: [[0.05, -0.1], [-0.02, 0]] },
} satisfies Record<string, Pose>;

/** A roof of grey tiles with a bent eave; the wall ends at y = 0 */
function tiledRoof(pen: Pen, color: string, line: string, w: number, h: number) {
  const top = w * 0.32;
  const eave = 0.035;
  const trace = (c: Ctx) => {
    c.moveTo(-w / 2 - eave, 0);
    c.quadraticCurveTo(-w / 2 + 0.01, -h * 0.4, -top, -h);
    c.lineTo(top, -h);
    c.quadraticCurveTo(w / 2 - 0.01, -h * 0.4, w / 2 + eave, 0);
    c.closePath();
  };
  pen.form(color, trace, pen.rim, line);
  if (pen.pixel * w > 26) pen.clip(trace, () => {
    const count = Math.max(4, Math.round(w / 0.034));
    for (let i = 1; i < count; i++) {
      const t = (i / count) * 2 - 1;
      pen.line(withAlpha(line, 0.6), 0.005, [t * top, -h], [t * (w / 2 + eave * 0.4), 0]);
    }
    for (const k of [0.36, 0.68]) pen.line(withAlpha(line, 0.35), 0.005, [-w, -h * k], [w, -h * k]);
  });
  pen.box(light(pen.look, color, 0.3), -top - 0.012, -h - 0.018, top * 2 + 0.024, 0.026, 0.01, 0.007);
  const dots = Math.max(4, Math.round(w / 0.04));
  if (pen.pixel * w > 40) for (let i = 0; i <= dots; i++) pen.disc(light(pen.look, color, 0.45), mix(-w / 2 - eave * 0.6, w / 2 + eave * 0.6, i / dots), 0.002, 0.009);
}

type HouseKind = 'home' | 'shop' | 'tall' | 'store' | 'flat';
function house(town: Town, x: number, y: number, w: number, kind: HouseKind, k: number, faint = 0) {
  const { look, paper, roofs, line, lit, scale } = town;
  const dim = (color: string) => (faint ? lerpColor(color, paper, faint) : color);
  const stroke = dim(line);
  const wall = dim(lerpColor(look.pale, roofs[(k + 1) % roofs.length], 0.1));
  const roof = dim(roofs[k % roofs.length]);
  const glass = dim(k % 3 ? lit : lerpColor(look.ink, look.pale, 0.35));
  town.pen.at(x, y, scale, (pen) => {
    const window = (cx: number, cy: number, ww: number, wh: number) => {
      pen.form(glass, (c) => c.rect(cx - ww / 2, cy - wh / 2, ww, wh), 0.007, stroke);
      pen.line(stroke, 0.005, [cx, cy - wh / 2], [cx, cy + wh / 2]);
      pen.line(stroke, 0.005, [cx - ww / 2, cy], [cx + ww / 2, cy]);
    };
    const body = (h: number) => pen.form(wall, (c) => c.rect(-w / 2, -h, w, h), pen.rim, stroke);
    if (kind === 'home' || kind === 'tall') {
      const upper = kind === 'tall';
      if (upper) {
        pen.form(wall, (c) => c.rect(-w * 0.4, -0.25, w * 0.8, 0.14), pen.rim, stroke);
        window(-w * 0.18, -0.19, w * 0.22, 0.05);
        window(w * 0.18, -0.19, w * 0.22, 0.05);
        pen.at(0, -0.245, 1, (p) => tiledRoof(p, roof, stroke, w * 0.84, 0.085));
      }
      body(0.12);
      pen.form(dim(lerpColor(look.ink, look.pale, 0.45)), (c) => c.rect(-w / 2, -0.035, w, 0.035), 0.006, stroke);
      window(-w * 0.24, -0.072, w * 0.28, 0.046);
      pen.form(dim(lerpColor(roofs[(k + 2) % roofs.length], look.ink, 0.25)), (c) => c.rect(w * 0.08, -0.088, w * 0.26, 0.088), 0.007, stroke);
      pen.line(stroke, 0.005, [w * 0.21, -0.088], [w * 0.21, 0]);
      pen.at(0, -0.115, 1, (p) => tiledRoof(p, roof, stroke, w, upper ? 0.045 : 0.085));
    } else if (kind === 'shop') {
      body(0.17);
      window(-w * 0.2, -0.13, w * 0.24, 0.04);
      window(w * 0.2, -0.13, w * 0.24, 0.04);
      pen.form(dim(lerpColor(look.ink, look.pale, 0.2)), (c) => c.rect(-w * 0.4, -0.068, w * 0.8, 0.068), 0.006, stroke);
      const cloth = dim(roofs[(k + 1) % roofs.length]);
      for (let i = 0; i < 6; i++) pen.form(i % 2 ? dim(look.pale) : cloth, (c) => {
        const [a, b] = [-w * 0.46 + (i * w * 0.92) / 6, -w * 0.46 + ((i + 1) * w * 0.92) / 6];
        c.moveTo(a * 0.94, -0.1);
        c.lineTo(b * 0.94, -0.1);
        c.lineTo(b, -0.06);
        c.quadraticCurveTo((a + b) / 2, -0.042, a, -0.06);
        c.closePath();
      }, 0.005, stroke);
      pen.at(0, -0.168, 1, (p) => tiledRoof(p, roof, stroke, w, 0.06));
    } else if (kind === 'store') {
      // White storehouse with a tile lattice
      pen.form(dim(look.pale), (c) => c.rect(-w * 0.4, -0.2, w * 0.8, 0.2), pen.rim, stroke);
      pen.form(dim(lerpColor(look.ink, look.pale, 0.3)), (c) => c.rect(-w * 0.4, -0.075, w * 0.8, 0.075), 0.006, stroke);
      for (let i = 0; i < 7; i++) for (const s of [-1, 1]) pen.line(dim(look.pale), 0.007, [-w * 0.4 + (i * w * 0.8) / 7 + (s < 0 ? 0 : 0.03), -0.075], [-w * 0.4 + (i * w * 0.8) / 7 + (s < 0 ? 0.045 : -0.015), 0]);
      window(0, -0.14, w * 0.26, 0.055);
      pen.at(0, -0.196, 1, (p) => tiledRoof(p, roof, stroke, w * 0.84, 0.075));
    } else {
      // Block of flats with balconies
      const h = 0.38;
      body(h);
      for (let j = 0; j < 5; j++) for (const s of [-1, 1]) {
        window(s * w * 0.24, -h + 0.045 + j * 0.07, w * 0.32, 0.036);
        pen.form(dim(roofs[(k + 1) % roofs.length]), (c) => c.rect(s * w * 0.24 - w * 0.2, -h + 0.058 + j * 0.07, w * 0.4, 0.02), 0.005, stroke);
      }
      pen.form(roof, (c) => c.rect(-w * 0.54, -h - 0.016, w * 1.08, 0.022), 0.007, stroke);
      pen.form(dim(look.pale), (c) => c.roundRect(-w * 0.2, -h - 0.07, w * 0.3, 0.055, 0.012), 0.007, stroke);
    }
  }, 0, false, 0.009);
}

function tree({ pen, green, line, scale }: Town, x: number, y: number, size: number, pine: boolean) {
  pen.at(x, y, size * scale, (p) => {
    p.limb(lerpColor(line, pen.look.pale, 0.3), [[0, 0], [0.01, -0.1], [-0.012, -0.2]], [0.016, 0.012, 0.01], 0.008);
    if (pine) for (const [cx, cy, r] of [[-0.045, -0.12, 0.06], [0.05, -0.17, 0.056], [-0.01, -0.23, 0.05]]) p.form(green, (c) => {
      c.moveTo(cx - r * 1.3, cy);
      c.bezierCurveTo(cx - r * 1.2, cy - r * 1.1, cx + r * 1.2, cy - r * 1.1, cx + r * 1.3, cy);
      c.quadraticCurveTo(cx, cy + r * 0.35, cx - r * 1.3, cy);
    }, 0.009, line);
    else p.form(green, (c) => {
      for (let i = 0; i < 8; i++) c.arc(...polar(0.05, (i / 8) * TAU, 0, -0.2), 0.034, (i / 8) * TAU - 1.1, (i / 8) * TAU + 1.1);
      c.closePath();
    }, 0.009, line);
  });
}

function car({ pen, look, roofs, line, scale }: Town, x: number, y: number, k: number, mirror = false, truck = false) {
  pen.at(x, y, scale, (p) => {
    const paint = roofs[k % roofs.length];
    if (truck) p.form(look.pale, (c) => c.roundRect(-0.09, -0.085, 0.11, 0.07, 0.006), 0.009, line);
    p.form(paint, (c) => {
      if (truck) c.roundRect(0.02, -0.08, 0.065, 0.065, [0.01, 0.025, 0.006, 0.006]);
      else traceSmooth(c, [[-0.08, -0.014], [-0.084, -0.042], [-0.05, -0.05], [-0.03, -0.082], [0.028, -0.082], [0.05, -0.05], [0.084, -0.04], [0.08, -0.014]]);
    }, 0.009, line);
    p.facet(lerpColor(look.pale, near(look, 205, 0.7), 0.4), ...(truck ? [[0.045, -0.07], [0.075, -0.07], [0.08, -0.044], [0.045, -0.044]] as Dot[] : [[-0.034, -0.05], [-0.02, -0.073], [0.018, -0.073], [0.034, -0.05]] as Dot[]));
    for (const s of [-1, 1]) {
      p.disc(line, s * 0.048, -0.012, 0.018);
      p.disc(look.pale, s * 0.048, -0.012, 0.007);
    }
  }, 0, mirror);
}

// ── What the cats are up to. The pen stands on the ground, in the middle of the scene. ─────────

interface Scene {
  behind?: (town: Town) => void;
  cat: (pen: Pen, fur: Fur) => void;
  /** Where the cat stands and how large it is, 1 for the normal size */
  at?: Dot;
  before?: (town: Town, size: number) => void;
}

const wire = (pen: Pen, line: string, a: Dot, b: Dot, drop: number) => pen.stroke(line, 0.007, (c) => {
  c.moveTo(...a);
  c.quadraticCurveTo((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + drop, ...b);
});
const buzz = (pen: Pen, color: string, x: number, y: number, r: number, count = 8) => {
  for (let i = 0; i < count; i++) pen.line(color, 0.011, polar(r * 0.6, (i / count) * TAU, x, y), polar(r * (i % 2 ? 1 : 1.35), (i / count) * TAU, x, y));
};

const SCENES: readonly Scene[] = [
  { // Naps on the station; the train has to wait
    at: [0.06, -0.24],
    cat: (pen, fur) => POSES.sleep(pen, fur),
    behind: ({ pen, look, line, roofs }) => {
      for (const x of [-0.5, -0.17, 0.17, 0.5]) pen.box(lerpColor(look.ink, look.pale, 0.4), x - 0.016, -0.24, 0.032, 0.24, 0, 0.008);
      pen.form(lerpColor(look.pale, roofs[1 % roofs.length], 0.14), (c) => c.rect(-0.42, -0.2, 0.84, 0.2), 0.01, line);
      for (const x of [-0.32, 0.32]) pen.form(lerpColor(look.ink, look.pale, 0.25), (c) => c.rect(x - 0.06, -0.12, 0.12, 0.12), 0.008, line);
      pen.ball(look.pale, 0, -0.12, 0.05, undefined, 0, 0.012);
      pen.line(line, 0.008, [0, -0.15], [0, -0.12], [0.025, -0.11]);
      // The roof gives way a little
      pen.form(roofs[0], (c) => {
        c.moveTo(-0.72, -0.27);
        c.quadraticCurveTo(0, -0.2, 0.72, -0.27);
        c.lineTo(0.66, -0.2);
        c.quadraticCurveTo(0, -0.13, -0.66, -0.2);
        c.closePath();
      }, 0.012, line);
    },
    before: ({ pen, look, line, roofs, person }) => {
      pen.box(lerpColor(look.ink, look.pale, 0.55), -0.86, -0.03, 1.72, 0.05, 0.006, 0.01);
      for (const [x, front] of [[-1.02, false], [-0.68, true]] as const) {
        pen.form(roofs[2 % roofs.length], (c) => c.roundRect(x - 0.17, -0.17, 0.33, 0.16, front ? [0.02, 0.06, 0.01, 0.01] : 0.02), 0.011, line);
        for (let i = 0; i < 4; i++) pen.form(look.pale, (c) => c.roundRect(x - 0.145 + i * 0.072, -0.145, 0.052, 0.055, 0.008), 0.006, line);
        pen.line(look.pale, 0.014, [x - 0.16, -0.055], [x + 0.15, -0.055]);
        for (const k of [-0.1, 0.08]) pen.disc(line, x + k, -0.008, 0.022);
      }
      person(-0.42, -0.03, 0, 'point');
      person(0.2, -0.03, 1, 'stand');
      person(0.62, -0.03, 2, 'wave');
    },
  },
  { // Plays with the wire of the tram
    at: [-0.22, 0.02],
    cat: (pen, fur) => POSES.reach(pen, fur, 'keen'),
    before: ({ pen, look, line, roofs, person }, size) => {
      const [hx, hy] = [-0.22 + 0.36 * size, -1.05 * size];
      pen.line(line, 0.01, [-0.9, -0.62], [hx - 0.02, hy + 0.04]);
      pen.line(line, 0.01, [hx + 0.02, hy + 0.04], [0.9, -0.62]);
      for (const x of [-0.9, 0.9]) pen.box(lerpColor(look.ink, look.pale, 0.35), x - 0.014, -0.66, 0.028, 0.68, 0, 0.008);
      const spark = near(look, 48, 0.8);
      buzz(pen, spark, hx + 0.02, hy + 0.04, 0.075, 10);
      pen.at(0.47, 0.03, 1, (tram) => {
        tram.form(roofs[0], (c) => c.roundRect(-0.27, -0.27, 0.54, 0.25, 0.035), 0.012, line);
        tram.form(look.pale, (c) => c.roundRect(-0.25, -0.215, 0.5, 0.09, 0.012), 0.008, line);
        for (const x of [-0.13, 0, 0.13]) tram.line(line, 0.01, [x, -0.215], [x, -0.125]);
        tram.form(lerpColor(roofs[0], look.ink, 0.3), (c) => c.roundRect(-0.22, -0.3, 0.44, 0.035, 0.01), 0.008, line);
        tram.line(line, 0.011, [-0.05, -0.3], [0.05, -0.37], [-0.03, -0.44]);
        for (const x of [-0.15, 0.15]) tram.ball(lerpColor(look.ink, look.pale, 0.3), x, -0.012, 0.035, undefined, 0, 0.01);
        for (const [x, tone] of [[-0.19, 0.3], [-0.06, 0.6], [0.07, 0.2], [0.19, 0.5]]) tram.disc(lerpColor(look.ink, look.pale, tone), x, -0.145, 0.022, 0.026);
      });
      person(0.12, 0.05, 0, 'point', true);
      person(-0.62, 0.04, 1, 'wave');
    },
  },
  { // Drinks the swimming pool
    at: [-0.3, 0],
    cat: (pen, fur) => POSES.drink(pen, fur),
    behind: ({ pen, look, line }) => {
      const water = lerpColor(near(look, 200, 0.66), look.pale, 0.15);
      pen.poly(lerpColor(look.pale, look.ink, 0.12), [[0.0, -0.2], [0.94, -0.2], [1.0, 0.12], [-0.06, 0.12]], 0.011);
      pen.poly(water, [[0.06, -0.165], [0.89, -0.165], [0.94, 0.08], [0.01, 0.08]], 0.009);
      for (const k of [0.3, 0.55, 0.8]) for (let i = 0; i < 12; i++) pen.disc(i % 2 ? look.pale : near(look, 8, 0.52), mix(0.05, 0.9, i / 11), mix(-0.165, 0.08, k), 0.009);
      pen.box(lerpColor(look.ink, look.pale, 0.5), 0.86, -0.36, 0.02, 0.18, 0, 0.007);
      pen.box(look.pale, 0.72, -0.37, 0.16, 0.018, 0, 0.007);
      for (const r of [0.05, 0.085]) pen.stroke(look.pale, 0.009, (c) => c.ellipse(0.33, 0.02, r, r * 0.4, 0, 0, TAU));
      pen.line(line, 0.006, [0.06, -0.165], [0.89, -0.165]);
    },
    before: ({ pen, look, person, scale }) => {
      for (const [x, y, hue] of [[0.56, -0.02, 8], [0.76, 0.03, 48]]) pen.ball(near(look, hue, 0.6), x, y, 0.05 * scale, 0.022 * scale, 0, 0.009);
      person(0.56, 0.05, 0, 'wave', false, 0.9);
      person(0.93, -0.18, 1, 'point', true);
      person(0.72, -0.35, 2, 'wave');
    },
  },
  { // Gets brushed by the fire brigade
    at: [0, 0],
    cat: (pen, fur) => POSES.sit(pen, fur, 'happy'),
    before: ({ pen, look, line, person }, size) => {
      const red = near(look, 5, 0.46);
      const steel = lerpColor(look.ink, look.pale, 0.62);
      for (const s of [-1, 1]) {
        const base: Dot = [s * 0.72, -0.13];
        const tip: Dot = [s * 0.3 * size, (s < 0 ? -0.56 : -0.4) * size];
        for (const k of [-1, 1]) pen.line(line, 0.018, [base[0], base[1] + k * 0.022], [tip[0], tip[1] + k * 0.022]);
        for (const k of [-1, 1]) pen.line(steel, 0.01, [base[0], base[1] + k * 0.022], [tip[0], tip[1] + k * 0.022]);
        for (let i = 1; i < 11; i++) {
          const [x, y] = between(base, tip, i / 11);
          pen.line(steel, 0.009, [x, y - 0.022], [x, y + 0.022]);
        }
        // A brush as long as a house
        pen.at(tip[0] - s * 0.04, tip[1] - 0.02, 1, (brush) => {
          for (let i = 0; i < 9; i++) brush.line(line, 0.009, [-0.1 + i * 0.025, 0], [-0.105 + i * 0.026, 0.06]);
          brush.box(near(look, 30, 0.5), -0.12, -0.035, 0.24, 0.04, 0.014, 0.01);
        }, s * 1.05);
        person(tip[0] + s * 0.09, tip[1] + 0.03, s < 0 ? 0 : 1, 'climb', s > 0);
        pen.at(s * 0.76, 0.05, 1, (truck) => {
          truck.form(red, (c) => c.roundRect(-0.2, -0.17, 0.4, 0.15, 0.015), 0.012, line);
          truck.form(red, (c) => c.roundRect(0.08, -0.22, 0.14, 0.2, [0.02, 0.04, 0.01, 0.01]), 0.012, line);
          truck.form(look.pale, (c) => c.roundRect(0.115, -0.195, 0.08, 0.07, 0.012), 0.008, line);
          truck.flat(look.pale, -0.19, -0.085, 0.26, 0.018);
          truck.form(near(look, 215, 0.6), (c) => c.roundRect(0.12, -0.245, 0.05, 0.025, 0.01), 0.007, line);
          for (const x of [-0.12, 0.12]) {
            truck.ball(line, x, -0.015, 0.036, undefined, 0, 0);
            truck.disc(look.pale, x, -0.015, 0.015);
          }
        }, 0, s > 0);
      }
      // Loose fur
      for (const [x, y] of [[-0.44, -0.62], [0.46, -0.54], [0.4, -0.7], [-0.5, -0.44]]) pen.curve(line, 0.007, [[x * size, y * size], [x * size + 0.02, y * size - 0.03], [x * size + 0.045, y * size - 0.01], [x * size + 0.03, y * size + 0.015]]);
      person(-0.44, 0.07, 2, 'point');
    },
  },
  { // Lends its tail as a slide
    at: [-0.44, 0.01],
    cat: (pen, fur) => POSES.slide(pen, fur),
    before: ({ pen, look, person, line }, size) => {
      const on = (t: number): readonly [Dot, number] => {
        const spots = sampleLimb(SLIDE, [1], 8);
        const i = Math.round(t * (spots.length - 2));
        const [[x, y], [nx, ny]] = [spots[i], spots[i + 1]];
        return [[-0.44 + x * size, y * size - 0.07 * size], Math.atan2(ny - y, nx - x)];
      };
      ([[0.42, 0], [0.62, 1], [0.86, 2]] as const).forEach(([t, k]) => {
        const [[x, y], turn] = on(t);
        pen.at(x, y, 1, (p) => {
          p.ctx.rotate(turn);
          p.ctx.translate(-x, -y);
          person(x, y, k, 'slide');
        });
      });
      // The way up
      const [[tx, ty]] = on(0.3);
      const foot: Dot = [tx + 0.02, 0.05];
      for (const s of [-1, 1]) pen.line(lerpColor(look.ink, look.pale, 0.3), 0.012, [foot[0] + s * 0.035, foot[1]], [tx + s * 0.03, ty - 0.02]);
      for (let i = 1; i < 12; i++) pen.line(lerpColor(look.ink, look.pale, 0.3), 0.009, [tx - 0.034, mix(foot[1], ty, i / 12)], [tx + 0.034, mix(foot[1], ty, i / 12)]);
      person(tx - 0.01, mix(foot[1], ty, 0.42), 3, 'climb');
      person(tx + 0.18, 0.07, 4, 'wave');
      person(tx + 0.3, 0.07, 5, 'stand');
      for (const r of [0, 0.03]) pen.arc(line, 0.008, 0.98, -0.03, 0.07 + r, -0.7, 0.5);
    },
  },
  { // Strolls over the houses with washing round its leg
    at: [0, 0.02],
    cat: (pen, fur) => POSES.walk(pen, fur, 'calm'),
    before: ({ pen, look, person, line, roofs }, size) => {
      const [px, py] = [0.42 * size, -0.2 * size];
      pen.stroke(line, 0.009, (c) => {
        c.moveTo(px, py);
        c.bezierCurveTo(px - 0.24, py + 0.14, px - 0.36, py - 0.06, px - 0.74 * size, py + 0.02);
      });
      [[0.1, 0.045], [0.22, 0.06], [0.36, 0.035], [0.5, 0.0]].forEach(([dx, dy], i) => pen.at(px - dx, py + dy, 1, (cloth) => {
        const tone = i % 2 ? look.pale : roofs[i % roofs.length];
        if (i === 1) cloth.form(tone, (c) => {
          for (const [a, b] of [[-0.05, 0], [0.05, 0], [0.045, 0.1], [0.01, 0.1], [0, 0.05], [-0.01, 0.1], [-0.045, 0.1]]) c.lineTo(a, b);
          c.closePath();
        }, 0.009, line);
        else cloth.form(tone, (c) => c.rect(-0.045, 0, 0.09, 0.075), 0.009, line);
      }, 0.1 - i * 0.07));
      person(0.76, 0.05, 0, 'point', true);
      person(-0.2, 0.06, 1, 'run');
      person(-0.36, 0.06, 2, 'wave');
    },
  },
  { // Sleeps on the crossroads, belly up
    at: [-0.02, 0.06],
    cat: (pen, fur) => POSES.belly(pen, fur),
    behind: (town) => {
      for (const [x, k] of [[-0.95, 0], [0.98, 2]]) car(town, x, -0.06, k, x > 0);
    },
    before: (town, size) => {
      const { pen, look, person } = town;
      car(town, -0.86, 0.12, 1);
      car(town, 0.98, 0.12, 3, true, true);
      person(-0.62, 0.13, 0, 'wave');
      person(0.12, 0.14, 1, 'point');
      // Sound of a cat that is content
      const tone = near(look, 350, 0.55);
      for (const [x, y, r] of [[0.92, -0.42, 0.03], [1.02, -0.56, 0.04], [0.9, -0.7, 0.05]]) pen.form(tone, (c) => {
        const [hx, hy] = [x * size, y * size];
        c.moveTo(hx, hy + r);
        c.bezierCurveTo(hx - r * 1.9, hy - r * 0.2, hx - r * 0.9, hy - r * 1.5, hx, hy - r * 0.45);
        c.bezierCurveTo(hx + r * 0.9, hy - r * 1.5, hx + r * 1.9, hy - r * 0.2, hx, hy + r);
      }, 0.009);
    },
  },
  { // Looks into a house and holds its roof
    at: [0, 0],
    cat: (pen, fur) => POSES.peek(pen, fur, 'keen'),
    before: (town, size) => {
      const { pen, look, line, roofs, person, scale } = town;
      const top = -0.2 * size;
      pen.form(lerpColor(look.pale, roofs[1 % roofs.length], 0.12), (c) => c.rect(-0.27, top, 0.54, -top + 0.03), 0.012, line);
      pen.form(lerpColor(near(look, 45, 0.8), look.pale, 0.35), (c) => c.rect(-0.24, top + 0.025, 0.48, -top - 0.03), 0.008, line);
      person(-0.13, 0.0, 0, 'wave');
      person(0.13, 0.0, 1, 'wave');
      pen.box(near(look, 28, 0.42), -0.055 * scale, -0.05 * scale, 0.11 * scale, 0.05 * scale, 0.006, 0.008);
      pen.at(0.4 * size, top - 0.13 * size, 1, (roof) => tiledRoof(roof, roofs[0], line, 0.5, 0.1), 0.34, false, 0.011);
      for (const s of [-1, 1]) for (const k of [0.33, 0.6]) house(town, s * k, 0.04, 0.24, s * k > 0.5 ? 'tall' : k > 0.5 ? 'store' : 'home', Math.round(k * 9 + s));
    },
  },
  { // Rolls the round water tank away
    at: [0.12, 0.01],
    cat: (pen, fur) => POSES.sit(pen, fur, 'keen', true),
    before: ({ pen, look, line, roofs, person }, size) => {
      const [x, y, r] = [0.12 - 0.76 * size, -0.62 * size + 0.02, 0.17];
      for (const s of [-1, 1]) pen.line(lerpColor(look.ink, look.pale, 0.35), 0.022, [x + 0.06 + s * 0.07, y + 0.16], [x + 0.06 + s * 0.13, 0.04]);
      pen.line(lerpColor(look.ink, look.pale, 0.35), 0.014, [x - 0.02, -0.2], [x + 0.17, -0.12]);
      pen.line(lerpColor(look.ink, look.pale, 0.35), 0.014, [x + 0.15, -0.24], [x - 0.04, -0.08]);
      pen.box(lerpColor(look.ink, look.pale, 0.5), x - 0.04, y + 0.14, 0.2, 0.03, 0.006, 0.009);
      pen.at(x - 0.05, y, 1, (tank) => {
        tank.form(lerpColor(look.pale, roofs[0], 0.12), (c) => c.arc(0, 0, r, 0, TAU), 0.014, line);
        tank.clip((c) => c.arc(0, 0, r, 0, TAU), () => {
          tank.flat(roofs[0], -r, -0.035, r * 2, 0.07);
          screenTone(tank, withAlpha(line, 0.45), [-r, -r, r, r], (a, b) => (a + b) * 1.8 + 0.12);
        });
        tank.line(line, 0.014, [0, r], [0, r + 0.05]);
      }, -0.4);
      for (const k of [0, 0.04]) pen.arc(line, 0.009, x - 0.05, y, r + 0.05 + k, 2.4, 3.6);
      person(x + 0.1, 0.05, 0, 'run', true);
      person(0.56, 0.06, 1, 'point', true);
    },
  },
  { // Sharpens its claws on a block of flats
    at: [-0.2, 0.02],
    cat: (pen, fur) => POSES.reach(pen, fur, 'happy'),
    before: (town, size) => {
      const { pen, look, line, roofs, person } = town;
      const x = -0.2 + 0.46 * size;
      const h = 1.02 * size;
      pen.form(lerpColor(look.pale, roofs[1 % roofs.length], 0.2), (c) => c.rect(x, -h, 0.38, h + 0.03), 0.013, line);
      pen.form(roofs[2 % roofs.length], (c) => c.rect(x - 0.02, -h - 0.03, 0.42, 0.04), 0.01, line);
      for (let j = 0; j < 8; j++) for (const k of [0, 1]) {
        const y = -h + 0.06 + j * 0.115 * size;
        pen.form((j * 2 + k) % 3 ? town.lit : lerpColor(look.ink, look.pale, 0.35), (c) => c.rect(x + 0.09 + k * 0.14, y, 0.09, 0.05), 0.007, line);
        pen.form(roofs[0], (c) => c.rect(x + 0.08 + k * 0.14, y + 0.045, 0.11, 0.022), 0.006, line);
      }
      for (let i = 0; i < 4; i++) pen.curve(line, 0.012, [[x + 0.015 + i * 0.024, (-0.98 + i * 0.015) * size], [x + 0.025 + i * 0.024, -0.8 * size], [x + 0.012 + i * 0.024, (-0.62 - (i % 2) * 0.05) * size]]);
      person(x + 0.14, -h + 0.13, 0, 'wave', false, 0.7);
      person(x + 0.27, -h + 0.36 * size, 1, 'point', true, 0.7);
      person(0.86, 0.05, 2, 'point', true);
      for (const [dx, dy] of [[-0.05, -0.5], [-0.09, -0.36], [-0.03, -0.24]]) pen.facet(lerpColor(look.pale, roofs[1 % roofs.length], 0.2), [x + dx, dy], [x + dx + 0.03, dy - 0.012], [x + dx + 0.02, dy + 0.02]);
    },
  },
];

// scheme-mode: semantic — bg for the sky and the walls, foregrounds for fur, roofs and clothes
export const giantCatTown: PatternGenerator = {
  name: 'giant-cat-town',
  displayName: 'Giant Cat Town',
  description:
    'Cats as large as hills stroll through a small town in manga ink and screen tone: one naps on the station, one drinks the pool, one is brushed by the fire brigade, and children slide down a tail.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const catSize = getParam(options, paramDefs, 'catSize');
    const townScale = getParam(options, paramDefs, 'townScale');
    const mischief = getParam(options, paramDefs, 'mischief');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.385, 66);
    const [slideX, slideY, firstScene, firstFur, firstHue, sceneStep, furStep] = rolls(forkRand(rand), 7);
    const stride = pick([1, 3, 7, 9], sceneStep);
    const furStride = pick([1, 3, 5, 7], furStep);
    const cellAt = forkPlaces(rand);
    const townAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.015);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.42, 1.36];
    const [offX, offY] = [(slideX - 0.5) * across, 0.4 + (slideY - 0.5) * 0.24];
    const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const roofs = colors.map((color) => toned(look, look.single ? color : lerpColor(color, ink, 0.12), look.single ? 0.36 : night ? 0.48 : 0.46));
    const line = lerpColor(ink, colors[0], 0.06);
    const [orange, dark, grey] = [lerpColor(near(look, 14, 0.62), near(look, 42, 0.76), 0.5), lerpColor(ink, pale, 0.1), lerpColor(ink, pale, 0.6)];
    const cream = lerpColor(pale, near(look, 40, 0.8), look.single ? 0 : 0.3);
    const brown = lerpColor(near(look, 24, 0.34), ink, 0.2);
    const pink = look.single ? lerpColor(pale, ink, 0.3) : near(look, 352, 0.66);
    const eyes = near(look, 62, 0.84);
    const furs: Pick<Fur, 'base' | 'mark' | 'second' | 'belly' | 'tips' | 'kind'>[] = [
      { base: orange, mark: lerpColor(near(look, 14, 0.42), near(look, 30, 0.4), 0.4), second: dark, belly: pale, tips: pale, kind: 'tabby' },
      { base: pale, mark: orange, second: dark, belly: pale, tips: pale, kind: 'patches' },
      { base: dark, mark: dark, second: dark, belly: pale, tips: pale, kind: 'bib' },
      { base: grey, mark: lerpColor(ink, pale, 0.28), second: dark, belly: lerpColor(grey, pale, 0.7), tips: grey, kind: 'tabby' },
      { base: dark, mark: dark, second: dark, belly: dark, tips: dark, kind: 'plain' },
      { base: cream, mark: brown, second: brown, belly: cream, tips: brown, kind: 'mask' },
      { base: lerpColor(near(look, 40, 0.68), pale, 0.2), mark: brown, second: brown, belly: pale, tips: lerpColor(near(look, 40, 0.68), pale, 0.2), kind: 'spots' },
      { base: pale, mark: pale, second: pale, belly: pale, tips: pale, kind: 'plain' },
    ];
    const reach = halfX + 0.1;

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const top = ground + 0.31 - down;
      const hue = colors[wrap(row + Math.floor(firstHue * 7), colors.length)];
      const sky = night ? toned(look, lerpColor(bg, hue, 0.4), 0.13) : lerpColor(bg, hue, look.single ? 0.1 : 0.2);
      const haze = night ? toned(look, lerpColor(bg, hue, 0.5), 0.24) : lerpColor(bg, hue, look.single ? 0.3 : 0.44);
      const paper = lerpColor(sky, haze, 0.4);
      const land = night ? toned(look, lerpColor(bg, near(look, 95, 0.4), 0.5), 0.2) : lerpColor(bg, look.single ? hue : near(look, 90, 0.6), look.single ? 0.22 : 0.4);
      const road = night ? toned(look, lerpColor(bg, pale, 0.3), 0.32) : lerpColor(bg, ink, 0.14);
      const green = look.single ? toned(look, colors[0], 0.52) : near(look, 140, night ? 0.5 : 0.48);
      pen.flat(sky, -reach, top, reach * 2, down);
      screenTone(pen, haze, [-reach, top, reach, top + 0.6], (_, y) => 0.5 - (y - top) * 0.85, 0.026);

      // Clouds and hills
      for (let i = Math.floor((-halfX - shift) / 0.9) - 1; i * 0.9 + shift < halfX + 1; i++) {
        const [size, lift, there] = rolls(townAt(row, i, 9), 3);
        const [hx, hr] = [shift + i * 0.9, 0.42 + size * 0.24];
        pen.form(haze, (c) => c.ellipse(hx, ground, hr, hr * 0.72, 0, Math.PI, TAU), 0.009, lerpColor(haze, line, 0.35));
        if (there < 0.55) pen.form(lerpColor(sky, pale, night ? 0.2 : 0.8), (c) => {
          const [cx, cy, r] = [hx + 0.4, top + 0.16 + lift * 0.2, 0.05 + size * 0.03];
          c.moveTo(cx - r * 2.6, cy);
          c.arc(cx - r * 1.5, cy - r * 0.4, r * 0.9, Math.PI * 0.9, Math.PI * 1.6);
          c.arc(cx, cy - r * 0.9, r * 1.2, Math.PI * 1.1, Math.PI * 1.9);
          c.arc(cx + r * 1.6, cy - r * 0.4, r * 0.9, Math.PI * 1.4, Math.PI * 0.1);
          c.closePath();
        }, 0.008, lerpColor(sky, line, 0.45));
      }
      const base: Town = {
        pen,
        look,
        scale: townScale,
        paper,
        roofs,
        line,
        lit: lerpColor(near(look, 48, 0.88), pale, 0.4),
        green,
        person: () => undefined,
      };
      // A quiet row of houses far behind
      const step = 0.29 * townScale;
      pen.at(0, ground, 1, (far) => {
        const town = { ...base, pen: far };
        for (let i = Math.floor((-halfX - shift) / step) - 1; i * step + shift < halfX + 0.3; i++) {
          const [what, wide, tint] = rolls(townAt(row, i, 1), 3);
          house(town, shift + i * step, -0.06, 0.25 + wide * 0.05, what < 0.4 ? 'home' : what < 0.62 ? 'tall' : what < 0.8 ? 'shop' : what < 0.9 ? 'store' : 'flat', Math.floor(tint * 7), 0.52);
        }
      });
      pen.form(land, (c) => c.rect(-reach, ground - 0.07, reach * 2, 0.4), 0.009, line);
      pen.form(road, (c) => c.rect(-reach, ground + 0.1, reach * 2, 0.14), 0.009, line);
      for (let i = Math.floor((-halfX - shift) / 0.16) - 1; i * 0.16 + shift < halfX; i++) pen.flat(pale, shift + i * 0.16, ground + 0.165, 0.08, 0.011);

      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      for (let col = from; col <= to; col++) {
        const poleX = shift + (col + 0.5) * across + 0.27 * townScale;
        const tall = 0.62;
        const next = poleX + across;
        pen.box(lerpColor(ink, pale, 0.42), poleX - 0.012, ground + 0.1 - tall, 0.024, tall, 0, 0.008);
        for (const y of [0.05, 0.11]) pen.box(lerpColor(ink, pale, 0.42), poleX - 0.07, ground + 0.1 - tall + y, 0.14, 0.013, 0, 0.007);
        pen.box(lerpColor(ink, pale, 0.65), poleX + 0.015, ground + 0.1 - tall + 0.15, 0.04, 0.07, 0.01, 0.008);
        for (const [dx, y] of [[-0.06, 0.05], [0.06, 0.05], [0, 0.11]]) wire(pen, withAlpha(line, 0.85), [poleX + dx, ground + 0.1 - tall + y], [next + dx, ground + 0.1 - tall + y], 0.2);
      }
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const [there, side, sizeRoll] = rolls(cellAt(row, col), 3);
        const serial = col + row * 4;
        const present = wrap(col + row, 2) === 0 || there < mischief;
        const scene = SCENES[wrap(serial * stride + Math.floor(firstScene * SCENES.length), SCENES.length)];
        const coat = furs[wrap(serial * furStride + Math.floor(firstFur * furs.length), furs.length)];
        const fur: Fur = {
          ...coat,
          eye: eyes,
          pink,
          line: contrastRatio(coat.base, line) >= 1.6 ? line : lerpColor(ink, pale, 0.52),
          shade: contrastRatio(coat.base, line) >= 1.6 ? withAlpha(line, 0.36) : withAlpha(pale, 0.22),
        };
        const size = catSize * (0.94 + sizeRoll * 0.1);
        const mirror = side < 0.5;
        pen.at(x, ground, 1, (spot) => {
          const town: Town = {
            ...base,
            pen: spot,
            person: (px, py, k, pose = 'wave', turn = false, grow = 1) => {
              const own = crowdAt(row, col, k);
              const [, hatRoll] = rolls(own, 2);
              const wear = wearOf(look, own, land, colors.map((color) => toned(look, color, night ? 0.62 : 0.5)));
              wear.hat = hatRoll < 0.14 ? 'cap' : hatRoll < 0.24 ? 'straw' : 'none';
              if (pose === 'climb') Object.assign(wear, { hat: 'helmet', hatColor: near(look, 46, 0.76), top: near(look, 215, 0.36), cloth: 3, trim: near(look, 48, 0.84), legs: 'trousers' });
              wear.child = pose === 'slide' || pose === 'run';
              spot.at(px, py, 0.135 * townScale * grow, (p) => drawPerson(p, wear, STANCES[pose]), 0, turn, 0.05);
            },
          };
          if (!present) {
            // An ordinary part of town, with a park
            for (const [dx, k, kind] of [[-0.62, 1, 'shop'], [-0.3, 4, 'tall'], [0.36, 2, 'store'], [0.7, 5, 'home']] as const) house(town, dx, 0.02, 0.3, kind, k);
            for (const [dx, s] of [[-0.08, 1.5], [0.12, 1.1], [0.96, 1.3]]) tree(town, dx, 0.03, s, s > 1.2);
            town.person(0.02, 0.07, 0, 'stand');
            return;
          }
          spot.disc(withAlpha(line, 0.28), scene.at?.[0] ?? 0, (scene.at?.[1] ?? 0) + 0.02, 0.62 * size, 0.05);
          scene.behind?.(town);
          const [cx, cy] = scene.at ?? [0, 0];
          spot.at(cx, cy, size, (cat) => scene.cat(cat, fur));
          scene.before?.(town, size);
        }, 0, mirror);
      }

      // Small houses, gardens and poles between the scenes
      const town: Town = { ...base };
      for (let col = from; col <= to; col++) {
        const x = shift + (col + 0.5) * across;
        const [kindA, kindB, tint, green2, carRoll, k1] = rolls(townAt(row, col, 2), 6);
        const kinds: readonly HouseKind[] = ['home', 'tall', 'shop', 'store'];
        house(town, x - 0.15 * townScale, ground + 0.085, 0.27, pick(kinds, kindA), Math.floor(tint * 7));
        house(town, x + 0.13 * townScale, ground + 0.095, 0.26, pick(kinds, kindB), Math.floor(tint * 7) + 1);
        tree(town, x - 0.33 * townScale, ground + 0.09, 0.9 + green2 * 0.4, green2 < 0.5);
        if (carRoll < 0.6) car(town, x + (k1 - 0.5) * 0.9, ground + 0.22, Math.floor(tint * 9), carRoll < 0.3, k1 < 0.4);
        const own = crowdAt(row, col, 40);
        const walker = wearOf(look, own, road, colors.map((color) => toned(look, color, night ? 0.62 : 0.5)));
        const [wx, turn] = rolls(own, 2);
        pen.at(x + 0.5 + wx * 0.5, ground + 0.26, 0.14 * townScale, (p) => drawPerson(p, walker, wx < 0.5 ? STANCES.wave : STANCES.run), 0, turn < 0.5, 0.05);
      }
      // A hedge ends the row
      const hedge = lerpColor(green, line, 0.12);
      pen.form(hedge, (c) => {
        c.moveTo(-reach, ground + 0.36);
        const first = Math.floor((-halfX - shift) / 0.07) - 1;
        c.lineTo(shift + first * 0.07, ground + 0.28);
        for (let i = first; i * 0.07 + shift < reach; i++) c.quadraticCurveTo(shift + (i + 0.5) * 0.07, ground + 0.235, shift + (i + 1) * 0.07, ground + 0.28);
        c.lineTo(reach, ground + 0.36);
        c.closePath();
      }, 0.01, line);
    }
    ctx.restore();
  },
};
