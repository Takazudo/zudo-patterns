import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dragonSize', label: 'Dragon Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'scales', label: 'Scale Size', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'townLife', label: 'Town Life', min: 0.15, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Dragons ─────────

interface Hide {
  /** Head, neck and tail */
  skin: string;
  /** The back, where scales have become tiles */
  tile: string;
  crest: string;
  belly: string;
  line: string;
}
interface Body {
  spine: readonly Dot[];
  widths: readonly number[];
  /** The head sits at the end of the spine, turned by this */
  nod: number;
  /** Middles of the houses below */
  houses: readonly number[];
  /** Where a nest fits */
  nest: Dot;
  /** From where a paw hangs down */
  paw: readonly number[];
}

/** The ground is at y = 0; the head is on the right */
const BODIES: readonly Body[] = [
  {
    spine: [[-1.4, -1.24], [-1.47, -1.36], [-1.63, -1.32], [-1.7, -1.06], [-1.5, -0.8], [-1.2, -0.82], [-0.88, -1.0], [-0.52, -1.08], [-0.18, -0.92], [0.08, -0.78], [0.36, -0.88], [0.66, -0.98], [0.94, -0.86], [1.14, -0.68], [1.3, -0.62]],
    widths: [0.02, 0.04, 0.062, 0.09, 0.125, 0.17, 0.225, 0.24, 0.225, 0.2, 0.21, 0.21, 0.18, 0.145, 0.13],
    nod: 0.1,
    houses: [-1.24, -0.74, -0.24, 0.26, 0.76, 1.42],
    nest: [-1.54, -1.44],
    paw: [0.6, -0.86],
  },
  {
    spine: [[-1.5, -0.5], [-1.64, -0.48], [-1.7, -0.64], [-1.42, -0.84], [-1.02, -1.0], [-0.58, -1.16], [-0.12, -1.16], [0.3, -0.98], [0.62, -0.82], [0.92, -0.86], [1.12, -1.06], [1.18, -1.3], [1.3, -1.46]],
    widths: [0.02, 0.05, 0.085, 0.14, 0.205, 0.25, 0.26, 0.235, 0.2, 0.17, 0.145, 0.13, 0.125],
    nod: 0.3,
    houses: [-1.12, -0.62, -0.12, 0.38, 0.88, 1.36],
    nest: [-0.36, -1.42],
    paw: [0.34, -0.9],
  },
  {
    spine: [[-1.2, -1.42], [-1.34, -1.44], [-1.42, -1.28], [-1.38, -1.0], [-1.16, -0.82], [-0.86, -0.92], [-0.6, -1.0], [-0.34, -0.86], [-0.1, -0.78], [0.16, -0.94], [0.44, -1.06], [0.74, -0.96], [1.0, -0.66], [1.16, -0.36], [1.34, -0.24]],
    widths: [0.02, 0.045, 0.07, 0.1, 0.145, 0.19, 0.2, 0.185, 0.18, 0.21, 0.23, 0.205, 0.16, 0.135, 0.125],
    nod: 0.0,
    houses: [-1.22, -0.72, -0.24, 0.22, 0.72],
    nest: [-1.36, -1.55],
    paw: [0.36, -0.8],
  },
];

const smooth = (t: number) => {
  const k = Math.max(0, Math.min(1, t));
  return k * k * (3 - 2 * k);
};

interface Trace {
  at: (u: number, v: number) => Dot;
  /** Half of the thickness */
  half: (u: number) => number;
  yAt: (x: number) => number;
  /** Steps along the back that suit the thickness */
  steps: number[];
}
function traceBody(body: Body, size: number, rows: number): Trace {
  const spots = sampleLimb(body.spine, body.widths, 8);
  const last = spots.length - 1;
  const normals = spots.map((_, i): Dot => {
    const [a, b] = [spots[Math.max(0, i - 2)], spots[Math.min(last, i + 2)]];
    const far = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[1] - a[1]) / far, -(b[0] - a[0]) / far];
  });
  const read = (u: number) => {
    const s = Math.max(0, Math.min(0.9999, u)) * last;
    const i = Math.floor(s);
    const f = s - i;
    return { x: mix(spots[i][0], spots[i + 1][0], f), y: mix(spots[i][1], spots[i + 1][1], f), r: mix(spots[i][2], spots[i + 1][2], f) * size, nx: mix(normals[i][0], normals[i + 1][0], f), ny: mix(normals[i][1], normals[i + 1][1], f) };
  };
  const steps: number[] = [0.02];
  let walked = 0;
  for (let i = 1; i <= last; i++) {
    walked += Math.hypot(spots[i][0] - spots[i - 1][0], spots[i][1] - spots[i - 1][1]);
    const pitch = Math.max(0.035, (spots[i][2] * size * 2 * 1.14) / rows);
    if (walked >= pitch) {
      steps.push(i / last);
      walked -= pitch;
      if (walked > pitch) walked = 0;
    }
  }
  return {
    // Rows sit closer together near the ridge, as on something round
    at: (u, v) => {
      const { x, y, r, nx, ny } = read(u);
      const k = Math.cos(Math.max(0, v) * Math.PI * 0.94) * (v > 1 ? 1 + (v - 1) : 1);
      return [x + nx * r * k, y + ny * r * k];
    },
    half: (u) => read(u).r,
    yAt: (x) => {
      let best = spots[0];
      for (const spot of spots) if (spot[2] > 0.11 && Math.abs(spot[0] - x) < Math.abs(best[0] - x)) best = spot;
      return best[1];
    },
    steps,
  };
}

const TILES = 7;
/** One tile between two steps along the back. It hangs over the row below. */
function tile(pen: Pen, trace: Trace, kind: number, u0: number, u1: number, v: number, dv: number, color: string, mark: string, line: string, detailed: boolean) {
  const { ctx } = pen;
  const { at } = trace;
  const u = (u0 + u1) / 2;
  const low = v + dv * (kind === 1 || kind === 3 ? 1.75 : 1.5);
  const [a, b, c, d, e] = [at(u0, v), at(u1, v), at(u1, v + dv * 0.8), at(u, low), at(u0, v + dv * 0.8)];
  ctx.beginPath();
  ctx.moveTo(...a);
  ctx.lineTo(...b);
  if (kind === 1) {
    ctx.lineTo(...at(u1, v + dv * 0.6));
    ctx.quadraticCurveTo(...at(u1, v + dv * 1.2), ...d);
    ctx.quadraticCurveTo(...at(u0, v + dv * 1.2), ...at(u0, v + dv * 0.6));
  } else if (kind === 2) {
    ctx.lineTo(...at(u1, v + dv * 1.16));
    ctx.quadraticCurveTo(...at(u1, v + dv * 1.45), ...at(mix(u0, u1, 0.72), v + dv * 1.45));
    ctx.lineTo(...at(mix(u0, u1, 0.28), v + dv * 1.45));
    ctx.quadraticCurveTo(...at(u0, v + dv * 1.45), ...at(u0, v + dv * 1.16));
  } else if (kind === 3) {
    ctx.lineTo(...at(u1, v + dv * 0.7));
    ctx.lineTo(...d);
    ctx.lineTo(...at(u0, v + dv * 0.7));
  } else if (kind === 5) {
    ctx.lineTo(...at(u1, v + dv * 0.9));
    ctx.lineTo(...at(mix(u0, u1, 0.7), v + dv * 1.5));
    ctx.lineTo(...at(mix(u0, u1, 0.3), v + dv * 1.5));
    ctx.lineTo(...at(u0, v + dv * 0.9));
  } else {
    ctx.lineTo(...c);
    ctx.quadraticCurveTo(...at(u1, low), ...d);
    ctx.quadraticCurveTo(...at(u0, low), ...e);
  }
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = lerpColor(line, color, detailed ? 0.12 : 0.35);
  ctx.lineWidth = Math.max(0.0075, 0.9 / pen.pixel);
  ctx.stroke();
  if (!detailed) return;
  if (kind === 0 || kind === 6) pen.stroke(mark, 0.009, (p) => {
    p.moveTo(...at(mix(u0, u1, 0.2), v + dv * 0.8));
    p.quadraticCurveTo(...at(mix(u0, u1, 0.24), v + dv * 1.24), ...at(u, v + dv * 1.24));
    p.quadraticCurveTo(...at(mix(u0, u1, 0.76), v + dv * 1.24), ...at(mix(u0, u1, 0.8), v + dv * 0.8));
  });
  else if (kind === 1) pen.line(mark, 0.009, at(u, v + dv * 0.7), at(u, v + dv * 1.45));
  else if (kind === 2) pen.line(mark, 0.013, at(mix(u0, u1, 0.3), v + dv * 0.62), at(mix(u0, u1, 0.3), v + dv * 1.24));
  else if (kind === 3) pen.facet(mark, at(mix(u0, u1, 0.28), v + dv * 0.86), at(u, v + dv * 0.7), at(mix(u0, u1, 0.72), v + dv * 0.86), at(u, v + dv * 1.32));
  else if (kind === 4) pen.disc(mark, ...at(u, v + dv * 1.04), trace.half(u) * dv * 0.46);
}

/** Head on its side, with a length of about two; the neck comes from the left */
function dragonHead(pen: Pen, { skin, crest, belly, line }: Hide, kind: number, awake: boolean) {
  const { look } = pen;
  const horn = lerpColor(near(look, 44, 0.8), look.pale, 0.4);
  // Horns and ears behind
  if (kind % 4 === 0) for (const [x, k] of [[-0.62, 0.86], [-0.32, 1]]) pen.limb(horn, [[x, -0.56], [x - 0.42 * k, -0.98 * k], [x - 1.0 * k, -1.02 * k]], [0.16 * k, 0.12 * k, 0.03]);
  else if (kind % 4 === 1) pen.poly(crest, [[-0.3, -0.5], [-0.66, -1.2], [-0.86, -0.92], [-1.24, -1.04], [-1.22, -0.68], [-1.6, -0.54], [-1.2, -0.26], [-0.7, 0]]);
  else if (kind % 4 === 2) for (const [x, k] of [[-0.66, 0.8], [-0.4, 1]]) pen.limb(horn, [[x, -0.5], [x - 0.16, -1.06 * k], [x + 0.24, -1.44 * k], [x + 0.1, -1.12 * k]], [0.16, 0.13, 0.07, 0.02]);
  else for (const [x, y, r] of [[-0.98, -0.6, 0.3], [-0.66, -0.86, 0.33], [-0.26, -0.92, 0.3]]) pen.ball(crest, x, y, r);
  // Lower jaw, then the head
  pen.blob(belly, [[-0.7, 0.24], [0.2, 0.34], [1.1, 0.3], [1.2, 0.5], [0.5, 0.64], [-0.4, 0.6]]);
  pen.blob(skin, [[-1.0, -0.1], [-0.8, -0.62], [-0.2, -0.78], [0.3, -0.5], [0.76, -0.4], [1.12, -0.52], [1.44, -0.3], [1.48, 0.14], [1.1, 0.4], [0.2, 0.42], [-0.7, 0.46]]);
  pen.curve(line, 0.055, [[1.42, 0.2], [1.0, 0.3], [0.3, 0.32], [-0.14, 0.2], [-0.24, 0.02]]);
  pen.facet(look.pale, [0.98, 0.29], [1.12, 0.27], [1.06, 0.48]);
  // Nostril
  pen.ball(skin, 1.22, -0.36, 0.22, 0.18, 0, 0.05);
  pen.disc(line, 1.27, -0.36, 0.09, 0.065);
  // Eyelid with lashes
  if (awake) {
    pen.ball(near(look, 48, 0.86), 0.0, -0.3, 0.27, 0.25);
    pen.disc(line, 0.05, -0.27, 0.12, 0.17);
    pen.disc(look.pale, 0.01, -0.34, 0.045);
    pen.arc(line, 0.07, 0, -0.3, 0.27, Math.PI + 0.1, TAU - 0.1);
    pen.arc(line, 0.05, 0.02, -0.52, 0.26, Math.PI + 0.5, TAU - 0.5);
  } else {
    pen.ball(deep(look, skin, 0.22), 0, -0.28, 0.3, 0.26, 0, 0.05);
    pen.arc(line, 0.075, 0, -0.32, 0.29, 0.12, Math.PI - 0.12);
    for (const a of [0.5, 1.1, 1.75]) pen.line(line, 0.05, polar(0.29, a, 0, -0.32), polar(0.45, a - 0.12, 0, -0.32));
  }
  pen.limb(crest, [[-0.42, -0.56], [0.02, -0.72], [0.36, -0.5]], [0.05, 0.1, 0.04]);
  pen.disc(lerpColor(skin, look.single ? belly : near(look, 8, 0.6), 0.55), 0.46, 0.04, 0.17, 0.12);
  for (const [x, y] of [[-0.6, 0.02], [-0.42, 0.2], [-0.72, 0.24], [-0.5, -0.24]]) pen.arc(withAlpha(line, 0.65), 0.04, x, y, 0.1, 0.1, Math.PI - 0.1);
  if (kind % 3 === 0) for (const s of [0, 1]) pen.curve(crest, 0.06, [[1.36, 0.06 + s * 0.08], [1.66, 0.12 + s * 0.2], [1.9, -0.06 + s * 0.3]]);
}

function crestAlong(pen: Pen, trace: Trace, { crest }: Hide, kind: number) {
  const count = 26;
  for (let i = 1; i < count; i++) {
    const u = (i + 0.5) / (count + 1);
    const long = (0.035 + trace.half(u) * 0.42) * (kind === 4 && i % 2 ? 0.6 : 1);
    const gap = 0.5 / count;
    const [a, b, top, out] = [trace.at(u - gap, 0.06), trace.at(u + gap, 0.06), trace.at(u - gap * 0.7, 0), trace.at(u - gap * 0.7, 0.5)];
    const [nx, ny] = [top[0] - out[0], top[1] - out[1]];
    const far = Math.hypot(nx, ny) || 1;
    const tip: Dot = [top[0] + (nx / far) * long, top[1] + (ny / far) * long];
    // No room for a spike on the inner side of a tight curl
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < long * 0.42) continue;
    if (kind % 5 === 1) pen.ball(crest, (top[0] + tip[0]) / 2, (top[1] + tip[1]) / 2, long * 0.5, undefined, 0, 0.011);
    else if (kind % 5 === 2) pen.form(crest, (c) => {
      c.moveTo(...a);
      c.quadraticCurveTo(a[0] + (nx / far) * long * 1.4, a[1] + (ny / far) * long * 1.4, ...tip);
      c.quadraticCurveTo(b[0] + (nx / far) * long * 0.2, b[1] + (ny / far) * long * 0.2, ...b);
      c.closePath();
    }, 0.011);
    else pen.poly(crest, [a, tip, b], 0.011);
  }
}

function smoke(pen: Pen, x: number, y: number, size: number, color: string, line: string) {
  let [px, py] = [x, y];
  for (let i = 0; i < 6; i++) {
    const r = size * (0.3 + i * 0.15);
    px += size * (0.16 + (i % 2) * 0.24);
    py -= size * (0.5 + i * 0.12);
    pen.ball(color, px, py, r, r * 0.86, 0, 0.009);
  }
  pen.arc(withAlpha(line, 0.6), 0.009, px, py, size * 0.55, 2.6, 5);
}

function paw(pen: Pen, hide: Hide, x: number, y: number, drop: number, size: number) {
  const { look } = pen;
  pen.limb(hide.skin, [[x - 0.05, y], [x + 0.05, y + drop * 0.5], [x, y + drop]], [0.12 * size, 0.082 * size, 0.068 * size], 0.015);
  for (let i = 0; i < 3; i++) pen.arc(withAlpha(hide.line, 0.7), 0.009, x + 0.01, y + drop * (0.42 + i * 0.16), 0.03, 0.1, Math.PI - 0.1);
  for (const k of [-1, 0, 1]) {
    pen.limb(lerpColor(near(look, 44, 0.8), look.pale, 0.5), [[x + k * 0.056 * size, y + drop + 0.045], [x + k * 0.064 * size, y + drop + 0.115 * size + 0.02]], [0.024, 0.005], 0.01);
    pen.ball(hide.skin, x + k * 0.055 * size, y + drop + 0.025, 0.036 * size, 0.046 * size, 0, 0.012);
  }
}

// ── The town ─────────

interface Town {
  look: Look;
  line: string;
  lit: string;
  walls: readonly string[];
  bright: readonly string[];
  wood: string;
}

function house(pen: Pen, town: Town, x: number, w: number, topAt: (x: number) => number, kind: number, seed: number) {
  const { look, line, lit, walls, bright, wood } = town;
  const wall = walls[wrap(kind, walls.length)];
  const [x0, x1] = [x - w / 2, x + w / 2];
  const shape = (c: Ctx) => {
    c.moveTo(x0, 0);
    for (let i = 0; i <= 8; i++) c.lineTo(mix(x0, x1, i / 8), topAt(mix(x0, x1, i / 8)));
    c.lineTo(x1, 0);
    c.closePath();
  };
  pen.form(wall, shape, 0.014, line);
  const high = -Math.max(topAt(x0), topAt(x1));
  const pane = (cx: number, cy: number, ww: number, wh: number, arch = false) => {
    pen.disc(withAlpha(lit, 0.3), cx, cy, ww * 0.95, wh * 0.95);
    pen.form(lit, (c) => (arch ? c.roundRect(cx - ww / 2, cy - wh / 2, ww, wh, [ww / 2, ww / 2, 0, 0]) : c.rect(cx - ww / 2, cy - wh / 2, ww, wh)), 0.013, line);
    pen.line(line, 0.009, [cx, cy - wh / 2], [cx, cy + wh / 2]);
    pen.line(line, 0.009, [cx - ww / 2, cy], [cx + ww / 2, cy]);
  };
  pen.clip(shape, () => {
    if (kind % 3 === 0) for (const [a, b] of [[[x0, -0.36], [x1, -0.36]], [[x0, -0.7], [x1, -0.7]], [[x0, -0.36], [x, -0.7]], [[x1, -0.36], [x, -0.7]], [[x0 + 0.015, 0], [x0 + 0.015, -1.4]], [[x1 - 0.015, 0], [x1 - 0.015, -1.4]]] as [Dot, Dot][]) {
      pen.line(line, 0.04, a, b);
      pen.line(wood, 0.024, a, b);
    } else if (kind % 3 === 1) for (let j = 0; j < 11; j++) for (let i = 0; i < 6; i++) if ((i * 7 + j * 5 + seed) % 4 === 0) pen.flat(deep(look, wall, 0.16), x0 + (i + (j % 2) * 0.5) * 0.1, -0.1 - j * 0.085, 0.075, 0.034);
    pen.flat(deep(look, wall, 0.2), x0, -0.055, w, 0.06);
  });
  const door = bright[wrap(kind + seed, bright.length)];
  const [dx, wx] = kind % 2 ? [x - w * 0.22, x + w * 0.2] : [x + w * 0.22, x - w * 0.2];
  pen.form(door, (c) => c.roundRect(dx - 0.055, -0.24, 0.11, 0.24, kind % 3 === 2 ? [0.055, 0.055, 0, 0] : 0), 0.013, line);
  pen.flat(lit, dx - 0.03, -0.205, 0.06, 0.055);
  pen.disc(lit, dx + 0.035, -0.11, 0.009);
  pane(wx, -0.2, 0.13, 0.13);
  // Flower box
  pen.box(wood, wx - 0.08, -0.13, 0.16, 0.03, 0, 0.009);
  for (let i = 0; i < 4; i++) pen.disc(bright[wrap(i + seed, bright.length)], wx - 0.06 + i * 0.04, -0.143, 0.021);
  if (high > 0.52) for (const s of [-1, 1]) {
    pane(x + s * w * 0.22, -0.47, 0.11, 0.14, kind % 2 === 0);
    if (kind % 2) for (const k of [-1, 1]) pen.box(door, x + s * w * 0.22 + k * 0.08 - 0.022, -0.54, 0.044, 0.14, 0, 0.009);
  }
}

const STANCES = {
  stroll: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[-0.14, -0.5], [0.18, -0.52]], feet: [[-0.13, 0], [0.13, 0]], mood: 'smile' },
  rub: { hip: [-0.04, -0.46], neck: [0.03, -0.77], hands: [[0.2, -0.5], [0.27, -0.84]], feet: [[-0.02, -0.06], [0.04, 0]], mood: 'smile' },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.16, -0.5], [0.24, -1.02]], feet: [[-0.08, 0], [0.08, 0]], arms: [1, -1], face: 0, mood: 'laugh' },
  cheer: { hip: [0, -0.46], neck: [-0.02, -0.78], hands: [[0.24, -0.92], [0.28, -0.8]], feet: [[-0.1, 0], [0.08, 0]], mood: 'laugh' },
} satisfies Record<string, Pose>;

function stork(pen: Pen, look: Look, x: number, y: number, size: number, mirror: boolean) {
  const bill = near(look, 12, 0.54);
  const white = look.pale;
  pen.at(x, y, size, (p) => {
    p.line(bill, 0.05, [0.02, 0], [0.02, -0.5]);
    p.line(bill, 0.05, [0.02, -0.5], [-0.12, -0.36], [0.0, -0.26]);
    p.blob(white, [[-0.36, -0.52], [-0.1, -0.76], [0.2, -0.72], [0.26, -0.56], [0.04, -0.42]]);
    p.blob(look.ink, [[-0.5, -0.46], [-0.24, -0.62], [0, -0.6], [-0.1, -0.48]], 0.02);
    p.limb(white, [[0.18, -0.64], [0.32, -0.84], [0.26, -1.06]], [0.075, 0.05, 0.045]);
    p.ball(white, 0.28, -1.1, 0.085);
    p.poly(bill, [[0.35, -1.13], [0.72, -1.02], [0.35, -1.05]], 0.02);
    p.disc(look.ink, 0.3, -1.12, 0.018);
  }, 0, mirror, 0.035);
}
function nest(pen: Pen, look: Look, x: number, y: number, size: number) {
  const straw = near(look, 38, 0.6);
  pen.at(x, y, size, (p) => {
    for (const s of [-0.14, 0.14]) {
      p.ball(look.pale, s, -0.16, 0.085);
      p.poly(near(look, 12, 0.54), [[s - 0.03, -0.17], [s, -0.36], [s + 0.05, -0.18]], 0.018);
      p.disc(look.ink, s - 0.03, -0.18, 0.016);
    }
    p.blob(straw, [[-0.44, -0.12], [0, -0.06], [0.44, -0.12], [0.3, 0.12], [0, 0.17], [-0.3, 0.12]]);
    for (let i = 0; i < 9; i++) p.line(i % 2 ? deep(look, straw, 0.45) : light(look, straw, 0.4), 0.022, [-0.42 + i * 0.09, -0.08 + (i % 3) * 0.07], [-0.24 + i * 0.09, -0.02 + ((i + 1) % 3) * 0.05]);
  }, 0, false, 0.03);
}

// scheme-mode: semantic — bg tints the evening sky, foregrounds for dragons, walls and windows
export const dragonScaleRoofs: PatternGenerator = {
  name: 'dragon-scale-roofs',
  displayName: 'Dragon Scale Roofs',
  description:
    'A town under sleeping dragons whose scales turn into roof tiles along their backs. Windows shine below, nostrils smoke like chimneys, storks nest on a tail and a roofer polishes a claw.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dragonSize = getParam(options, paramDefs, 'dragonSize');
    const scales = getParam(options, paramDefs, 'scales');
    const townLife = getParam(options, paramDefs, 'townLife');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.29, 58);
    const [slideX, slideY, firstKind, firstHue, firstTile, firstBody] = rolls(forkRand(rand), 6);
    const cellAt = forkPlaces(rand);
    const lifeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const skyAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.015);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [3.72, 1.92];
    const [offX, offY] = [(slideX - 0.5) * across, 0.62 + (slideY - 0.5) * 0.4];
    const colors = look.brights;
    const line = lerpColor(ink, colors[0], 0.05);
    const strong = colors.map((color, i) => toned(look, color, single ? [0.4, 0.62, 0.26][i % 3] : night ? 0.52 : 0.48));
    const town: Town = {
      look,
      line,
      lit: single ? (night ? pale : lerpColor(pale, bg, 0.3)) : near(look, 48, 0.84),
      walls: colors.map((color, i) => (night ? toned(look, lerpColor(bg, color, 0.6), 0.3 + (i % 2) * 0.06) : single ? toned(look, color, [0.8, 0.7, 0.88][i % 3]) : lerpColor(toned(look, color, 0.62), pale, 0.42))),
      bright: strong,
      wood: near(look, 26, night ? 0.42 : 0.36),
    };
    const rows = Math.max(2, Math.round(Math.min(6.6, (0.44 * dragonSize * unit) / 3.4) / scales));
    const detailed = (0.44 * dragonSize * unit) / rows > 7.5;
    const reach = halfX + 0.1;

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const top = ground + 0.24 - down;
      const hue = colors[wrap(row + Math.floor(firstHue * 7), colors.length)];
      const sky = night ? toned(look, lerpColor(bg, hue, 0.4), 0.13) : lerpColor(bg, hue, single ? 0.14 : 0.3);
      const far = night ? toned(look, lerpColor(bg, hue, 0.5), 0.21) : lerpColor(bg, hue, single ? 0.3 : 0.5);
      pen.flat(sky, -reach, top, reach * 2, down);
      for (let i = Math.floor((-halfX - shift) / 0.42) - 1; i * 0.42 + shift < halfX + 0.4; i++) {
        const [a, b, c0, kind] = rolls(skyAt(row, i), 4);
        const x = shift + i * 0.42;
        // Far roofs, and small lights over them
        const h = 0.62 + b * 0.3;
        pen.poly(far, [[x - 0.23, ground], [x - 0.23, ground - h], [x + (kind < 0.5 ? 0 : -0.23), ground - h - 0.2 - c0 * 0.14], [x + 0.23, ground - h], [x + 0.23, ground]], 0);
        if (a < 0.5) pen.flat(lerpColor(far, town.lit, 0.6), x - 0.03, ground - h + 0.02, 0.055, 0.07);
        if (kind > 0.7) pen.ball(lerpColor(sky, pale, night ? 0.5 : 0.8), x + a * 0.3, top + 0.12 + c0 * 0.5, 0.014, undefined, 0, 0);
        if (kind < 0.16) for (const [dx, dy, r] of [[0, 0, 0.2], [0.16, -0.035, 0.15], [-0.14, 0.012, 0.13]]) pen.disc(lerpColor(sky, pale, night ? 0.12 : 0.6), x + dx, top + 0.26 + c0 * 0.2 + dy, r, r * 0.26);
      }
      const street = night ? toned(look, lerpColor(bg, pale, 0.4), 0.26) : lerpColor(lerpColor(bg, ink, 0.16), hue, 0.12);

      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        if (Math.abs(x) > halfX + across * 0.75) continue;
        const [shade, size0, eye, seed0] = rolls(cellAt(row, col), 4);
        const serial = col + row * 2;
        const kind = wrap(serial * 3 + Math.floor(firstKind * 8), 8);
        const body = BODIES[wrap(col + row * 2 + Math.floor(firstBody * BODIES.length), BODIES.length)];
        const mirror = wrap(col + row, 2) === 1;
        const tone = wrap(serial + Math.floor(firstHue * 13), strong.length);
        const skin = strong[tone];
        const partner = strong[wrap(tone + 1 + (kind % 2), strong.length)];
        const hide: Hide = {
          skin,
          tile: distinct(skin, [partner, ...strong], 60),
          crest: distinct(skin, [strong[wrap(tone + 2, strong.length)], pale], 60),
          belly: lerpColor(skin, night ? ink : pale, 0.5),
          line,
        };
        const seed = Math.floor(seed0 * 50);
        const thick = dragonSize * (0.96 + size0 * 0.08);
        const trace = traceBody(body, thick, rows);
        const lives = lifeAt(row, col);
        const there = rolls(lives, 8).map((roll) => roll < townLife);
        const folk = (k: number) => {
          const wear = wearOf(look, wearAt(row, col, k), street, strong);
          return { ...wear, hat: (['cap', 'none', 'scarf', 'bobble', 'none'] as const)[wrap(serial + k, 5)] };
        };
        pen.at(x, ground, 1, (spot) => {
          const last = body.spine[body.spine.length - 1];
          body.houses.forEach((hx, i) => {
            const under = Math.abs(hx - last[0]) < 0.24;
            house(spot, town, hx, under ? 0.36 : 0.47, under ? () => last[1] - 0.06 : trace.yAt, i + seed + kind, i + seed);
          });
          paw(spot, hide, body.paw[0], body.paw[1], -body.paw[1] - 0.47, thick);
          crestAlong(spot, trace, hide, kind);
          // Rows of scales, from the eaves up to the ridge
          const dv = 1 / rows;
          const { steps } = trace;
          const pattern = wrap(kind + Math.floor(firstTile * TILES), TILES);
          for (let j = rows - 1; j >= 0; j--) for (let i = 0; i < steps.length - 1; i++) {
            const odd = j % 2;
            const u0 = odd ? steps[i] : (steps[i] + (steps[i - 1] ?? steps[i])) / 2;
            const u1 = odd ? steps[i + 1] : (steps[i] + steps[i + 1]) / 2;
            const u = (u0 + u1) / 2;
            const roof = smooth((u - 0.26) / 0.16) * smooth((0.9 - u) / 0.16);
            const speck = ((i * 7 + j * 13 + seed) % 9) / 9;
            const base = lerpColor(skin, hide.tile, roof);
            const lightened = lerpColor(base, speck < 0.5 ? pale : ink, (speck < 0.5 ? 0.18 : 0.14) * (speck < 0.5 ? 1 - speck * 2 : speck * 2 - 1) + (j < rows * 0.34 ? 0.08 : 0));
            const color = pattern === 6 && roof > 0.5 && (i + j) % 3 === 0 ? hide.crest : j > rows * 0.72 ? lerpColor(lightened, ink, 0.16) : lightened;
            tile(spot, trace, roof > 0.55 ? pattern : 0, u0, u1, j * dv, dv, color, lerpColor(color, roof > 0.5 && pattern > 2 ? pale : ink, 0.42), line, detailed);
          }
          // Windows in the roof
          for (const u of [0.45, 0.68]) {
            const [px, py] = trace.at(u, 0.44);
            const s = thick;
            spot.at(px, py + 0.03, s, (dormer) => {
              dormer.box(town.walls[wrap(seed, town.walls.length)], -0.075, -0.1, 0.15, 0.13, 0, 0.013);
              dormer.box(town.lit, -0.045, -0.075, 0.09, 0.085, 0, 0.011);
              dormer.line(line, 0.009, [0, -0.075], [0, 0.01]);
              dormer.poly(hide.crest, [[-0.115, -0.085], [0, -0.19], [0.115, -0.085]], 0.013);
            });
          }
          const [hx, hy] = last;
          spot.at(hx + 0.1, hy + 0.0, 0.2 * thick, (head) => dragonHead(head, hide, kind, eye < 0.24), body.nod, false, 0.07);
          const [nx, ny] = polar(0.2 * thick, body.nod, hx + 0.1, hy);
          smoke(spot, nx + 0.06, ny - 0.12, 0.11, night ? lerpColor(sky, pale, 0.45) : lerpColor(pale, sky, 0.15), line);

          // Life in the town
          const person = (k: number, px: number, py: number, pose: keyof typeof STANCES, turn = false, size = 0.3, extra?: Extras) => spot.at(px, py, size, (p) => drawPerson(p, folk(k), STANCES[pose], extra), 0, turn, 0.045);
          if (there[0]) {
            const [bx, by] = body.nest;
            nest(spot, look, bx, by + (1 - thick) * 0.1, 0.42);
            stork(spot, look, bx + 0.05, by - 0.02, 0.36, seed % 2 === 0);
          }
          if (there[1]) {
            // The roofer polishes a claw
            const [lx, ly] = [body.paw[0] - 0.19, -0.13];
            for (const s of [-0.05, 0.05]) spot.line(line, 0.026, [lx + s, 0.04], [lx + s + 0.02, -0.62]);
            for (const s of [-0.05, 0.05]) spot.line(near(look, 34, 0.62), 0.014, [lx + s, 0.04], [lx + s + 0.02, -0.62]);
            for (let i = 0; i < 7; i++) spot.line(line, 0.013, [lx - 0.05, 0.0 - i * 0.09], [lx + 0.055, 0.0 - i * 0.09]);
            person(0, lx, ly, 'rub', false, 0.3, { held: [null, (hand) => hand.poly(pale, [[-0.06, -0.09], [0.1, -0.1], [0.12, 0.04], [0.02, 0.0], [-0.05, 0.06]], 0.025)] });
            const [gx, gy] = [body.paw[0] + 0.12, -0.52];
            for (const [dx, dy, s] of [[0, 0, 0.05], [0.07, 0.06, 0.03]]) spot.facet(pale, [gx + dx, gy + dy - s], [gx + dx + s * 0.25, gy + dy - s * 0.25], [gx + dx + s, gy + dy], [gx + dx + s * 0.25, gy + dy + s * 0.25], [gx + dx, gy + dy + s], [gx + dx - s * 0.25, gy + dy + s * 0.25], [gx + dx - s, gy + dy], [gx + dx - s * 0.25, gy + dy - s * 0.25]);
          }
          if (there[2]) {
            // Washing between a horn and the crest
            const [ax, ay] = trace.at(0.56, 0);
            const [bx, by] = trace.at(0.8, 0);
            const rope = (t: number): Dot => [mix(ax, bx, t), mix(ay, by, t) - 0.16 + 0.07 * 4 * t * (1 - t)];
            for (const t of [0, 1]) spot.line(line, 0.018, [rope(t)[0], rope(t)[1] + 0.2], rope(t));
            spot.curve(line, 0.009, [0, 0.25, 0.5, 0.75, 1].map(rope));
            [0.2, 0.4, 0.6, 0.8].forEach((t, i) => {
              const [px, py] = rope(t);
              const cloth = [pale, strong[wrap(tone + 3, strong.length)], strong[wrap(tone + 2, strong.length)], pale][i];
              if (i % 2) spot.poly(cloth, [[px - 0.05, py], [px + 0.05, py], [px + 0.045, py + 0.12], [px + 0.01, py + 0.12], [px, py + 0.05], [px - 0.01, py + 0.12], [px - 0.045, py + 0.12]], 0.01);
              else spot.box(cloth, px - 0.045, py, 0.09, 0.09, 0, 0.01);
            });
          }
          if (there[3]) {
            // A cat on the warm ridge
            const [cx, cy] = trace.at(0.38, 0);
            spot.at(cx, cy - 0.01, 0.13, (cat) => {
              const fur = lerpColor(ink, pale, night ? 0.72 : 0.08);
              cat.limb(fur, [[0.5, -0.1], [0.96, -0.2], [0.98, -0.7]], [0.12, 0.1, 0.07]);
              cat.blob(fur, [[-0.5, 0], [-0.36, -0.86], [0.1, -0.9], [0.6, -0.36], [0.6, 0.02]]);
              cat.ball(fur, -0.3, -1.16, 0.42, 0.36);
              for (const s of [-1, 1]) cat.poly(fur, [[-0.3 + s * 0.4, -1.2], [-0.3 + s * 0.4, -1.72], [-0.3 + s * 0.08, -1.46]]);
              for (const s of [-1, 1]) cat.arc(near(look, 48, 0.86), 0.08, -0.3 + s * 0.17, -1.14, 0.09, 0.1, Math.PI - 0.1);
            }, 0, false, 0.07);
          }
          if (there[4] && !mirror) {
            // A small dragon learns to be a porch
            const px = -across / 2;
            const young = strong[wrap(tone + 2, strong.length)];
            const own: Hide = { skin: young, tile: hide.tile, crest: skin, belly: lerpColor(young, night ? ink : pale, 0.5), line };
            const arch: Body = { spine: [[-0.44, -0.44], [-0.42, -0.3], [-0.3, -0.24], [-0.16, -0.36], [0.02, -0.42], [0.18, -0.36], [0.27, -0.26]], widths: [0.015, 0.03, 0.055, 0.085, 0.09, 0.075, 0.06], nod: 0, houses: [], nest: [0, 0], paw: [] };
            const small = traceBody(arch, 1, 4);
            spot.at(px, 0.06, 1, (child) => {
              child.form(deep(look, town.walls[wrap(seed + 1, town.walls.length)], 0.12), (c) => c.rect(-0.14, -0.36, 0.28, 0.36), 0.013, line);
              child.form(town.lit, (c) => c.roundRect(-0.06, -0.24, 0.12, 0.24, [0.06, 0.06, 0, 0]), 0.012, line);
              for (const s of [-1, 1]) {
                child.limb(young, [[s * 0.15, -0.34], [s * 0.18, -0.16], [s * 0.17, -0.02]], [0.045, 0.036, 0.034], 0.013);
                child.ball(young, s * 0.17 + 0.015, -0.01, 0.05, 0.026, 0, 0.012);
              }
              crestAlong(child, small, own, 0);
              for (let j = 3; j >= 0; j--) for (let i = 0; i < small.steps.length - 1; i++) tile(child, small, 0, j % 2 ? small.steps[i] : (small.steps[i] + (small.steps[i - 1] ?? small.steps[i])) / 2, j % 2 ? small.steps[i + 1] : (small.steps[i] + small.steps[i + 1]) / 2, j / 4, 0.25, (i + j) % 3 ? young : light(look, young, 0.2), line, line, false);
              child.at(0.31, -0.28, 0.1, (head) => dragonHead(head, own, 3, true), 0.1, false, 0.1);
            });
            if (there[5]) person(1, px - 0.4, 0.12, 'cheer', false, 0.29);
          }
          if (there[6]) person(2, body.houses[1] + 0.05, 0.13, 'stroll', seed % 2 === 0, 0.3);
          if (there[7]) person(3, body.houses[2] + 0.22, 0.12, 'wave', false, 0.29);
        }, 0, mirror);
      }
      // The street in front, with lamps
      pen.form(street, (c) => c.rect(-reach - 0.1, ground + 0.13, reach * 2 + 0.2, 0.13), 0.011, line);
      for (let i = Math.floor((-halfX - shift) / 0.12) - 1; i * 0.12 + shift < halfX + 0.1; i++) for (const j of [0, 1]) pen.arc(lerpColor(street, line, 0.4), 0.009, shift + (i + j * 0.5) * 0.12, ground + 0.165 + j * 0.045, 0.045, 0.2, Math.PI - 0.2);
      for (let col = from * 2; col <= to * 2; col++) {
        const lx = shift + (col + 0.5) * across * 0.5 + 0.16;
        pen.disc(withAlpha(town.lit, 0.3), lx, ground - 0.37, 0.12);
        pen.line(line, 0.022, [lx, ground + 0.13], [lx, ground - 0.32]);
        pen.poly(town.lit, [[lx - 0.032, ground - 0.31], [lx + 0.032, ground - 0.31], [lx + 0.045, ground - 0.42], [lx - 0.045, ground - 0.42]], 0.012);
        pen.poly(line, [[lx - 0.06, ground - 0.42], [lx, ground - 0.475], [lx + 0.06, ground - 0.42]], 0);
        const [bush] = rolls(skyAt(row, col, 5), 1);
        for (const [dx, r] of [[-0.07, 0.05], [0.0, 0.065], [0.07, 0.048]]) pen.ball(near(look, 125, night ? 0.42 : 0.44), lx + 0.4 + bush * 0.3 + dx, ground + 0.12 - r * 0.6, r, undefined, 0, 0.011);
        pen.flat(street, lx + 0.25 + bush * 0.3, ground + 0.13, 0.3, 0.02);
      }
    }
    ctx.restore();
  },
};
