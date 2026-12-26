import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bottleSize', label: 'Bottle Size', min: 0.8, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'masonry', label: 'Masonry (little to much clay)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.35 },
  { type: 'slider', key: 'residents', label: 'Residents', min: 0.25, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.75 }),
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

/** One of eight coats */
function furOf(look: Look, k: number): Fur {
  const { ink, pale } = look;
  const line = lerpColor(ink, look.brights[0], 0.06);
  const orange = lerpColor(near(look, 14, 0.62), near(look, 42, 0.76), 0.5);
  const [dark, grey] = [lerpColor(ink, pale, 0.1), lerpColor(ink, pale, 0.6)];
  const cream = lerpColor(pale, near(look, 40, 0.8), look.single ? 0 : 0.3);
  const brown = lerpColor(near(look, 24, 0.34), ink, 0.2);
  const sand = lerpColor(near(look, 40, 0.68), pale, 0.2);
  const coats: readonly Pick<Fur, 'base' | 'mark' | 'second' | 'belly' | 'tips' | 'kind'>[] = [
    { base: orange, mark: lerpColor(near(look, 14, 0.42), near(look, 30, 0.4), 0.4), second: dark, belly: pale, tips: pale, kind: 'tabby' },
    { base: pale, mark: orange, second: dark, belly: pale, tips: pale, kind: 'patches' },
    { base: dark, mark: dark, second: dark, belly: pale, tips: pale, kind: 'bib' },
    { base: grey, mark: lerpColor(ink, pale, 0.28), second: dark, belly: lerpColor(grey, pale, 0.7), tips: grey, kind: 'tabby' },
    { base: dark, mark: dark, second: dark, belly: dark, tips: dark, kind: 'plain' },
    { base: cream, mark: brown, second: brown, belly: cream, tips: brown, kind: 'mask' },
    { base: sand, mark: brown, second: brown, belly: pale, tips: sand, kind: 'spots' },
    { base: pale, mark: pale, second: pale, belly: pale, tips: pale, kind: 'plain' },
  ];
  const coat = coats[wrap(k, coats.length)];
  const clear = contrastRatio(coat.base, line) >= 1.6;
  return {
    ...coat,
    eye: near(look, 62, 0.84),
    pink: look.single ? lerpColor(pale, ink, 0.3) : near(look, 352, 0.66),
    line: clear ? line : lerpColor(ink, pale, 0.52),
    shade: clear ? withAlpha(line, 0.36) : withAlpha(pale, 0.22),
  };
}

// ── Pictures made of bottles. Coordinates reach from -1 to 1 around the picture's middle. ─────────

/** Hue and brightness of the glass at a place, or null for the wall's own glass */
type Glass = readonly [hue: number, level: number];
type Picture = (x: number, y: number, roll: number) => Glass | null;

const PICTURES: readonly { wall: readonly [Glass, Glass]; large?: readonly [x: number, y: number, r: number, glass: Glass][]; at: Picture }[] = [
  { // A fish in blue water
    wall: [[205, 0.7], [195, 0.8]],
    large: [[0.42, -0.1, 0.15, [48, 0.95]]],
    at: (x, y, roll) => {
      if ((x / 0.72) ** 2 + (y / 0.46) ** 2 < 1) return x > 0.3 ? [30, 0.66] : roll < 0.5 ? [6, 0.46] : [16, 0.56];
      if (x < -0.56 && x > -1.02 && Math.abs(y) < (-0.42 - x) * 1.05 + 0.06) return [34, 0.68];
      if (y < -0.3 && y > -0.68 && x > -0.34 && x < 0.18) return [34, 0.68];
      return null;
    },
  },
  { // The sun
    wall: [[214, 0.34], [214, 0.42]],
    large: [[0, 0, 0.26, [46, 0.88]]],
    at: (x, y, roll) => {
      const r = Math.hypot(x, y);
      if (r < 0.56) return roll < 0.5 ? [46, 0.84] : [44, 0.78];
      return r > 0.64 && r < 1.06 && Math.cos(Math.atan2(y, x) * 8) > 0 ? [8, 0.5] : null;
    },
  },
  { // A fruit tree
    wall: [[44, 0.88], [40, 0.8]],
    at: (x, y, roll) => {
      if (Math.abs(x - y * 0.06) < 0.13 && y > 0.1) return [22, 0.3];
      const crown = [[0, -0.52, 0.42], [-0.44, -0.16, 0.38], [0.44, -0.18, 0.38], [0, -0.06, 0.4]].some(([cx, cy, r]) => Math.hypot(x - cx, y - cy) < r);
      if (crown) return roll < 0.17 ? [4, 0.5] : roll < 0.6 ? [140, 0.42] : [115, 0.56];
      return y > 0.84 ? [100, 0.6] : null;
    },
  },
  { // A flower
    wall: [[280, 0.32], [280, 0.4]],
    large: [[0, 0, 0.2, [46, 0.86]]],
    at: (x, y, roll) => {
      const [r, a] = [Math.hypot(x, y), Math.atan2(y, x)];
      if (r < 0.3) return [46, 0.8];
      if (r < 0.7 + 0.34 * Math.cos(a * 5 + Math.PI / 2)) return roll < 0.5 ? [350, 0.66] : [350, 0.58];
      return r > 1.05 && roll < 0.24 ? [46, 0.76] : null;
    },
  },
  { // A rainbow over the door
    wall: [[195, 0.84], [48, 0.92]],
    at: (x, y) => {
      const r = Math.hypot(x, y - 0.8);
      const band = Math.floor((r - 0.72) / 0.185);
      return band >= 0 && band < 5 ? ([[280, 0.44], [210, 0.46], [135, 0.5], [46, 0.78], [6, 0.48]] as const)[band] : null;
    },
  },
  { // Waves
    wall: [[195, 0.8], [185, 0.7]],
    at: (x, y, roll) => {
      const band = wrap(Math.floor((y + Math.sin(x * 4.4) * 0.15) / 0.24), 4);
      return band === 0 ? [214, 0.42] : band === 2 ? (roll < 0.5 ? [150, 0.52] : [165, 0.6]) : null;
    },
  },
  { // The coil of a snail shell
    wall: [[44, 0.86], [40, 0.8]],
    large: [[0, 0, 0.18, [350, 0.56]]],
    at: (x, y) => {
      const turn = Math.log(Math.max(0.08, Math.hypot(x, y))) * 1.05 - Math.atan2(y, x) / TAU;
      const part = turn - Math.floor(turn);
      return part < 0.3 ? [10, 0.42] : part < 0.52 ? [350, 0.52] : null;
    },
  },
];
const COIL = PICTURES.length - 1;

// ── Bottles ─────────

interface End {
  x: number;
  y: number;
  r: number;
  color: string;
  letter?: boolean;
  /** Part of a picture: the clay around it is coloured too */
  picture?: boolean;
}

/** Round bottle ends in clay: a dark ring, see-through glass, the dent in the middle and a light spot */
function bottleEnds(pen: Pen, ends: readonly End[], lamp: string | null, line: string, bed = 1) {
  const { ctx, look } = pen;
  const groups = new Map<string, End[]>();
  for (const end of ends) {
    const group = groups.get(end.color);
    if (group) group.push(end);
    else groups.set(end.color, [end]);
  }
  const discs = (list: readonly End[], fill: string, scale: number, dx = 0, dy = 0) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    for (const { x, y, r } of list) {
      ctx.moveTo(x + (dx + scale) * r, y + dy * r);
      ctx.arc(x + dx * r, y + dy * r, scale * r, 0, TAU);
    }
    ctx.fill();
  };
  for (const [color, list] of groups) {
    const inside = list.filter(({ picture }) => picture);
    if (inside.length > 0) discs(inside, lerpColor(color, look.ink, lamp ? 0.2 : 0.3), bed);
  }
  if (pen.pixel * (ends[0]?.r ?? 0) < 2.6) {
    // A few pixels have no room for more than the glass and its edge
    for (const [color, list] of groups) discs(list, lerpColor(lamp ? lerpColor(color, lamp, 0.24) : color, look.ink, 0.12), 0.95);
    return;
  }
  discs(ends, withAlpha(line, 0.3), 1.1, 0.05, 0.09);
  for (const [color, list] of groups) {
    const body = lamp ? lerpColor(color, lamp, 0.24) : color;
    discs(list, lerpColor(body, look.ink, lamp ? 0.34 : 0.42), 1);
    discs(list, body, 0.84);
    if (pen.pixel * list[0].r > 3.2) {
      discs(list, lamp ? lerpColor(color, lamp, 0.55) : light(look, color, 0.24), 0.62);
      discs(list, lamp ? lerpColor(color, lamp, 0.3) : light(look, color, 0.04), 0.36);
    }
  }
  discs(ends, withAlpha(look.pale, 0.88), 0.17, -0.42, -0.42);
  for (const { x, y, r, letter } of ends) if (letter) pen.at(x, y, r, (p) => {
    p.box(look.pale, -0.62, -0.32, 1.24, 0.64, 0.3, 0.12);
    p.box(near(look, 4, 0.46), -0.13, -0.36, 0.26, 0.72, 0.08, 0.06);
  }, -0.35);
}

/** A whole bottle that stands on y = 0; its height is one */
function bottle(pen: Pen, color: string, filled = 0.5, cork?: string) {
  const { look } = pen;
  const shape = (c: Ctx) => {
    c.moveTo(-0.2, -0.04);
    c.quadraticCurveTo(-0.2, 0, -0.15, 0);
    c.lineTo(0.15, 0);
    c.quadraticCurveTo(0.2, 0, 0.2, -0.04);
    c.lineTo(0.2, -0.52);
    c.bezierCurveTo(0.2, -0.68, 0.08, -0.66, 0.08, -0.8);
    c.lineTo(0.08, -0.94);
    c.lineTo(-0.08, -0.94);
    c.lineTo(-0.08, -0.8);
    c.bezierCurveTo(-0.08, -0.66, -0.2, -0.68, -0.2, -0.52);
    c.closePath();
  };
  pen.form(light(look, color, 0.3), shape);
  pen.clip(shape, () => pen.flat(color, -0.3, -0.62 * filled, 0.6, 0.7));
  pen.line(withAlpha(look.pale, 0.8), 0.04, [-0.12, -0.5], [-0.12, -0.16]);
  pen.box(deep(look, color, 0.2), -0.1, -1, 0.2, 0.08, 0.02);
  if (cork) pen.box(cork, -0.06, -1.1, 0.12, 0.11, 0.02);
}

// ── Houses, about one unit wide, on y = 0 ─────────

interface House {
  /** The wall from the lower left over the top to the lower right */
  wall: readonly Dot[];
  door: readonly [x: number, w: number, h: number];
  windows: readonly (readonly [x: number, y: number, r: number])[];
  /** Middle and size of the picture */
  picture: readonly [x: number, y: number, r: number];
  coil?: boolean;
  /** Where bottles stand on the roof as organ pipes */
  pipes?: readonly [x: number, y: number, count: number];
  roof?: (pen: Pen, tone: string, line: string) => void;
}

function thatch(pen: Pen, tone: string, points: readonly Dot[], tip: Dot, low: number) {
  const { look } = pen;
  pen.blob(tone, points);
  pen.clip((c) => traceSmooth(c, points), () => {
    for (let i = -8; i <= 8; i++) pen.line(deep(look, tone, 0.24), 0.008, [tip[0] + i * 0.008, tip[1]], [tip[0] + i * 0.066, low]);
  });
}

const HOUSES: readonly House[] = [
  { // A beehive
    wall: [[-0.54, 0], [-0.56, -0.3], [-0.42, -0.68], [0, -0.9], [0.42, -0.68], [0.56, -0.3], [0.54, 0]],
    door: [0.3, 0.2, 0.36],
    windows: [[-0.35, -0.2, 0.075]],
    picture: [-0.04, -0.47, 0.42],
    pipes: [0, -0.88, 5],
  },
  { // A round tower
    wall: [[-0.36, 0], [-0.39, -0.3], [-0.33, -0.66], [-0.36, -0.94], [0.36, -0.94], [0.33, -0.66], [0.39, -0.3], [0.36, 0]],
    door: [0, 0.2, 0.34],
    windows: [[0.0, -0.86, 0.055], [0.23, -0.86, 0.055], [-0.23, -0.86, 0.055]],
    picture: [0, -0.56, 0.3],
    roof: (pen, tone) => thatch(pen, tone, [[0.02, -1.34], [0.2, -1.1], [0.48, -0.88], [0.2, -0.93], [-0.2, -0.93], [-0.48, -0.88], [-0.18, -1.1]], [0.02, -1.34], -0.86),
  },
  { // Two humps
    wall: [[-0.68, 0], [-0.7, -0.28], [-0.52, -0.56], [-0.26, -0.5], [-0.08, -0.5], [0.12, -0.78], [0.44, -0.84], [0.66, -0.5], [0.68, 0]],
    door: [-0.42, 0.2, 0.35],
    windows: [[-0.12, -0.28, 0.08]],
    picture: [0.32, -0.42, 0.38],
    pipes: [-0.3, -0.51, 5],
  },
  { // A snail
    wall: [[-0.66, 0], [-0.68, -0.4], [-0.5, -0.82], [-0.1, -1.0], [0.27, -0.84], [0.41, -0.52], [0.52, -0.46], [0.68, -0.48], [0.78, -0.34], [0.76, 0]],
    door: [0.58, 0.17, 0.32],
    windows: [],
    picture: [-0.12, -0.49, 0.45],
    coil: true,
    roof: (pen, tone) => {
      for (const [x, tip] of [[0.56, 0.5], [0.7, 0.8]]) {
        pen.limb(tone, [[x, -0.45], [mix(x, tip, 0.6), -0.58], [tip, -0.68]], [0.02, 0.015, 0.013]);
        pen.ball(tone, tip, -0.69, 0.03);
      }
    },
  },
  { // A pear with a chimney
    wall: [[-0.42, 0], [-0.49, -0.24], [-0.38, -0.54], [-0.24, -0.76], [-0.15, -1.0], [0.02, -1.08], [0.16, -0.98], [0.22, -0.74], [0.38, -0.52], [0.49, -0.24], [0.42, 0]],
    door: [-0.2, 0.2, 0.35],
    windows: [[0.02, -0.92, 0.07], [0.27, -0.16, 0.07]],
    picture: [0.02, -0.52, 0.33],
    pipes: [0.02, -1.07, 3],
  },
  { // A long house with a garden on its roof
    wall: [[-0.76, 0], [-0.78, -0.34], [-0.66, -0.56], [-0.3, -0.62], [0.3, -0.62], [0.66, -0.56], [0.78, -0.34], [0.76, 0]],
    door: [0.5, 0.2, 0.36],
    windows: [[-0.6, -0.34, 0.075]],
    picture: [-0.06, -0.33, 0.33],
    roof: (pen) => {
      const { look } = pen;
      const green = near(look, 130, 0.46);
      pen.blob(green, [[-0.7, -0.55], [-0.6, -0.66], [-0.42, -0.65], [-0.24, -0.71], [0, -0.66], [0.22, -0.71], [0.42, -0.65], [0.6, -0.67], [0.7, -0.55], [0.3, -0.61], [-0.3, -0.61]]);
      for (const [x, h, k] of [[-0.5, 0.12, 0], [-0.32, 0.16, 1], [0.1, 0.13, 2], [0.36, 0.17, 0], [0.54, 0.1, 1]]) {
        pen.line(green, 0.013, [x, -0.66], [x + 0.01, -0.68 - h]);
        for (let i = 0; i < 6; i++) pen.disc(look.brights[k % look.brights.length], ...polar(0.03, (i / 6) * TAU, x + 0.01, -0.69 - h), 0.02);
        pen.disc(near(look, 48, 0.86), x + 0.01, -0.69 - h, 0.018);
      }
    },
  },
];

/** The wall as a chain of short lines, for finding the place of each bottle */
const outlineOf = (wall: readonly Dot[]): Dot[] => sampleLimb(wall, wall.map(() => 0), 6).map(([x, y]): Dot => [x, y]);

/** Inside a polygon, and how far from its edge */
function depthIn(outline: readonly Dot[], x: number, y: number): number {
  let inside = false;
  let nearest = Infinity;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const [[ax, ay], [bx, by]] = [outline[i], outline[j]];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
    const [dx, dy] = [bx - ax, by - ay];
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / Math.max(1e-9, dx * dx + dy * dy)));
    nearest = Math.min(nearest, (x - ax - dx * t) ** 2 + (y - ay - dy * t) ** 2);
  }
  return inside ? Math.sqrt(nearest) : -1;
}

interface Site {
  pen: Pen;
  look: Look;
  line: string;
  clay: string;
  wood: string;
  /** The colour of the light inside, at night only */
  lamp: string | null;
}

function drawHouse({ pen, look, line, clay, wood, lamp }: Site, house: House, picture: (typeof PICTURES)[number], size: number, gap: number, own: readonly number[], wallAt: (...place: number[]) => Rand, seen: readonly [left: number, top: number, right: number, bottom: number]) {
  const { ctx } = pen;
  const outline = outlineOf(house.wall);
  const trace = (c: Ctx) => {
    outline.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    c.closePath();
  };
  const glasses = new Map<string, string>();
  const glass = ([hue, level]: Glass) => {
    const key = `${hue} ${level}`;
    const color = glasses.get(key) ?? near(look, hue, level);
    glasses.set(key, color);
    return color;
  };
  const [left, right] = [Math.min(...outline.map(([x]) => x)), Math.max(...outline.map(([x]) => x))];
  const roof = Math.min(...outline.map(([, y]) => y));
  if (house.pipes) {
    // The wind plays on these
    const [x, y, count] = house.pipes;
    for (let i = 0; i < count; i++) pen.at(x + (i - (count - 1) / 2) * 0.085, y + 0.05 + Math.abs(i - (count - 1) / 2) ** 2 * 0.012, 0.2 + ((i * 3 + 1) % 4) * 0.03, (b) => bottle(b, glass(([[6, 0.48], [205, 0.52], [130, 0.5], [46, 0.76], [280, 0.46]] as const)[i % 5]), 0.25 + ((i * 2) % 5) * 0.16), (i - (count - 1) / 2) * 0.07, false, 0.05);
  }
  pen.form(clay, trace, 0.018, line);
  ctx.save();
  ctx.beginPath();
  trace(ctx);
  ctx.clip();
  // Finger marks in the clay
  if (pen.pixel > 120) for (let i = 0; i < 46; i++) {
    const [fx, fy, turn] = rolls(wallAt(i), 3);
    pen.arc(lerpColor(clay, line, 0.16), 0.006, -0.78 + fx * 1.56, -fy * 1.05, 0.022, turn * TAU, turn * TAU + 1.3);
  }
  const [px, py, pr] = house.picture;
  const [doorX, doorW, doorH] = house.door;
  const free = (x: number, y: number, r: number) => {
    if (Math.hypot(x - doorX, Math.max(0, -y - doorH + doorW / 2)) < doorW / 2 + 0.05 + r) return false;
    return house.windows.every(([wx, wy, wr]) => Math.hypot(x - wx, y - wy) > wr + 0.045 + r);
  };
  const ends: End[] = [];
  const large = (picture.large ?? []).map(([x, y, r, tone]): End => ({ x: px + x * pr, y: py + y * pr, r: r * pr, color: glass(tone) }));
  const step = size * 2 * gap;
  const rows = Math.ceil(1.1 / (step * 0.87));
  for (let j = 0; j < rows; j++) for (let i = -Math.ceil(0.8 / step); i * step < 0.8; i++) {
    // Neither beside the wall nor outside the picture
    const [nearX, nearY] = [(i + (j % 2) * 0.5) * step, -size * 1.4 - j * step * 0.87];
    if (nearX < Math.max(left, seen[0] - 0.05) || nearX > Math.min(right, seen[2] + 0.05) || nearY < Math.max(roof, seen[1] - 0.05) || nearY > seen[3] + 0.05) continue;
    const [roll, wobbleX, wobbleY, tint, post] = rolls(wallAt(i, j, 1), 5);
    const [x, y] = [nearX + (wobbleX - 0.5) * size * 0.3, nearY + (wobbleY - 0.5) * size * 0.3];
    const r = size * (0.9 + tint * 0.14);
    if (!free(x, y, r) || depthIn(outline, x, y) < r + 0.014) continue;
    if (large.some((one) => Math.hypot(one.x - x, one.y - y) < one.r + r + 0.008)) continue;
    const part = picture.at((x - px) / pr, (y - py) / pr, roll);
    ends.push({ x, y, r, color: glass(part ?? picture.wall[roll < 0.5 ? 0 : 1]), letter: post < 0.022, picture: part !== null });
  }
  bottleEnds(pen, [...ends, ...large.filter((one) => free(one.x, one.y, one.r))], lamp, line, 1.02 + gap * 0.24);
  // The wall is round: light from the left, shade on the right
  const shade = ctx.createLinearGradient(-0.75, 0, 0.75, 0);
  shade.addColorStop(0, withAlpha(look.pale, lamp ? 0 : 0.2));
  shade.addColorStop(0.35, withAlpha(look.pale, 0));
  shade.addColorStop(0.6, withAlpha(look.ink, 0));
  shade.addColorStop(1, withAlpha(look.ink, 0.3));
  ctx.fillStyle = shade;
  ctx.fillRect(-0.9, -1.2, 1.8, 1.2);
  ctx.restore();
  pen.stroke(line, 0.012, (c) => outline.forEach(([x, y]) => c.lineTo(x, y)));

  const lit = lamp ?? lerpColor(near(look, 46, 0.86), look.pale, 0.2);
  const rim = light(look, clay, lamp ? 0.1 : 0.28);
  house.windows.forEach(([x, y, r], i) => {
    pen.ball(rim, x, y, r + 0.035, r + 0.035, 0, 0.012);
    pen.ball(own[1 + i] < 0.5 ? lit : lerpColor(line, near(look, 210, 0.4), 0.4), x, y, r, r, 0, 0.012);
    if (r > 0.06 && own[1 + i] < 0.42) pen.clip((c) => c.arc(x, y, r, 0, TAU), () => {
      // Someone is at home
      pen.at(x, y + r * 0.5, r * 0.85, (p) => headAt(p, furOf(look, Math.floor(own[3] * 8)), 0, 0, 0.8, 'calm'));
    });
    else pen.line(rim, 0.014, [x - r, y], [x + r, y]);
    if (r <= 0.06 || own[1 + i] >= 0.42) pen.line(rim, 0.014, [x, y - r], [x, y + r]);
  });
  const arch = (more: number) => (c: Ctx) => {
    const w = doorW / 2 + more;
    c.moveTo(doorX - w, 0);
    c.lineTo(doorX - w, -doorH + doorW / 2);
    c.arc(doorX, -doorH + doorW / 2, w, Math.PI, TAU);
    c.lineTo(doorX + w, 0);
    c.closePath();
  };
  pen.form(rim, arch(0.045), 0.012);
  const plank = look.brights[Math.floor(own[4] * look.brights.length) % look.brights.length];
  const panel = toned(look, lerpColor(plank, wood, 0.25), 0.36);
  pen.form(panel, arch(0), 0.012);
  for (const t of [-0.25, 0, 0.25]) pen.line(deep(look, panel, 0.4), 0.007, [doorX + t * doorW, 0], [doorX + t * doorW, -doorH + 0.03 + Math.abs(t) * 0.12]);
  pen.ball(lit, doorX, -doorH + doorW * 0.55, 0.034, 0.034, 0, 0.01);
  pen.disc(near(look, 46, 0.8), doorX + doorW * 0.32, -doorH * 0.42, 0.012);
  house.roof?.(pen, house.coil ? rim : near(look, 42, lamp ? 0.5 : 0.68), line);
}

/** A lizard from above, one unit long with its tail */
function lizard(pen: Pen, color: string, spot: string) {
  for (const s of [-1, 1]) for (const [x, y] of [[0.2, 0.18], [-0.08, 0.18]]) {
    pen.limb(color, [[x, 0], [x + 0.08, s * 0.13], [x + (x > 0 ? 0.17 : -0.06), s * y]], [0.045, 0.033, 0.022]);
    for (const a of [-0.6, 0, 0.6]) pen.line(color, 0.02, [x + (x > 0 ? 0.17 : -0.06), s * y], [x + (x > 0 ? 0.23 : -0.08) + a * 0.05, s * (y + 0.06)]);
  }
  pen.limb(color, [[0.44, 0.02], [0.3, 0], [0.08, -0.02], [-0.16, 0.02], [-0.4, 0.1], [-0.56, -0.02], [-0.46, -0.12], [-0.38, -0.05]], [0.05, 0.085, 0.1, 0.075, 0.045, 0.03, 0.02, 0.012]);
  for (const [x, y] of [[0.16, 0.02], [0.04, -0.03], [-0.08, 0.02], [-0.2, 0.0], [-0.32, 0.06]]) pen.disc(spot, x, y, 0.028);
  for (const s of [-1, 1]) pen.ball(pen.look.pale, 0.35, s * 0.066, 0.026);
  for (const s of [-1, 1]) pen.disc(pen.look.ink, 0.355, s * 0.07, 0.014);
}

const note = (pen: Pen, color: string, x: number, y: number, r: number, two: boolean) => {
  pen.disc(color, x, y, r, r * 0.76, -0.4);
  pen.line(color, r * 0.4, [x + r * 0.8, y - r * 0.2], [x + r * 0.95, y - r * 3.2]);
  if (two) {
    pen.disc(color, x + r * 2.8, y - r * 0.5, r, r * 0.76, -0.4);
    pen.line(color, r * 0.4, [x + r * 3.6, y - r * 0.7], [x + r * 3.75, y - r * 3.7]);
    pen.line(color, r * 0.8, [x + r * 0.95, y - r * 3.1], [x + r * 3.75, y - r * 3.6]);
  } else pen.curve(color, r * 0.45, [[x + r * 0.95, y - r * 3.2], [x + r * 1.9, y - r * 2.6], [x + r * 1.8, y - r * 1.7]]);
};

// ── Work and leisure between the houses ─────────

interface Life extends Site {
  wear: (k: number) => Wear;
  person: (x: number, y: number, k: number, pose: Pose, options?: { mirror?: boolean; size?: number; wear?: Partial<Wear>; extra?: Extras }) => void;
  tint: (k: number) => string;
}
const SIZE = 0.5;
const barrel = ({ pen, wood, line }: Life, x: number, y: number, s: number) => pen.at(x, y, s, (p) => {
  p.blob(wood, [[-0.42, 0], [-0.52, -0.5], [-0.42, -1], [0.42, -1], [0.52, -0.5], [0.42, 0]]);
  for (const t of [-0.2, -0.8]) p.curve(line, 0.07, [[-0.47, t], [0, t + 0.05], [0.47, t]]);
});

const LIFE: readonly ((life: Life) => void)[] = [
  (life) => { // The mason drinks up the next brick
    const { pen, clay, line, tint } = life;
    pen.blob(clay, [[-0.34, 0.06], [-0.3, -0.06], [-0.16, -0.12], [-0.04, -0.02], [0, 0.07]], 0.012);
    pen.line(line, 0.016, [-0.18, -0.1], [-0.08, -0.36]);
    for (let i = 0; i < 4; i++) pen.at(0.16 + i * 0.085, 0.08 + (i % 2) * 0.02, 0.2, (b) => bottle(b, tint(i), 0.02), 0, false, 0.05);
    life.person(0, 0.08, 0, { hip: [0, -0.46], neck: [-0.02, -0.77], hands: [[-0.14, -0.52], [0.13, -0.94]], feet: [[-0.09, 0], [0.08, 0]], arms: [1, 1], nod: -0.4, mood: 'shut' }, {
      wear: { hat: 'cap', cloth: 1 },
      extra: { held: [null, (h) => h.at(0.055, -0.1, 0.3, (b) => bottle(b, tint(1), 0.5), -2.0, false, 0.05)] },
    });
  },
  (life) => { // A new wall grows, bottle by bottle
    const { pen, clay, line, look, tint, lamp } = life;
    const wall = (c: Ctx) => {
      c.moveTo(-0.02, 0.09);
      c.lineTo(-0.02, -0.2);
      c.quadraticCurveTo(0.08, -0.24, 0.2, -0.17);
      c.quadraticCurveTo(0.3, -0.12, 0.42, -0.13);
      c.lineTo(0.42, 0.09);
      c.closePath();
    };
    pen.form(clay, wall, 0.013, line);
    const ends: End[] = [];
    for (let j = 0; j < 4; j++) for (let i = 0; i < 6; i++) {
      const [x, y] = [0.03 + i * 0.074 + (j % 2) * 0.02, 0.05 - j * 0.066];
      if (y < (x < 0.18 ? -0.17 : -0.08) || x > 0.4) continue;
      ends.push({ x, y, r: 0.031, color: tint(Math.floor((i + j) / 2)) });
    }
    bottleEnds(pen, ends, lamp, line);
    life.person(-0.2, 0.09, 0, { hip: [-0.02, -0.45], neck: [0.06, -0.76], hands: [[0.24, -0.62], [0.36, -0.64]], feet: [[-0.1, 0], [0.06, 0]], nod: 0.2 }, {
      wear: { hat: 'straw', cloth: 0 },
      extra: { held: [null, (h) => h.at(0.07, 0.02, 0.26, (b) => bottle(b, tint(2), 0.02), -1.5, false, 0.05)] },
    });
    pen.poly(lerpColor(look.ink, look.pale, 0.6), [[0.28, 0.11], [0.36, 0.09], [0.36, 0.14]], 0.01);
    pen.line(life.wood, 0.018, [0.28, 0.115], [0.23, 0.12]);
  },
  (life) => { // A wheelbarrow full of the week's bottles
    const { pen, line, look, tint, wood } = life;
    for (const [i, x, turn] of [[0, 0.12, -0.3], [1, 0.19, 0.1], [2, 0.26, -0.1], [3, 0.33, 0.35], [4, 0.24, 0.02]]) pen.at(x, -0.1 - (i === 4 ? 0.04 : 0), 0.22, (b) => bottle(b, tint(i), 0.02), turn, false, 0.05);
    for (const s of [0, 1]) pen.line(wood, 0.02, [-0.1, -0.13 - s * 0.012], [0.42, -0.02 - s * 0.012]);
    pen.poly(near(look, 6, 0.46), [[0.04, -0.2], [0.44, -0.2], [0.36, -0.03], [0.12, -0.03]], 0.013);
    pen.line(line, 0.018, [0.13, -0.04], [0.1, 0.08]);
    pen.ball(line, 0.42, 0.02, 0.065, 0.065, 0, 0.012);
    pen.ball(lerpColor(look.ink, look.pale, 0.6), 0.42, 0.02, 0.03, 0.03, 0, 0.008);
    life.person(-0.22, 0.08, 0, { hip: [-0.03, -0.44], neck: [0.05, -0.75], hands: [[0.24, -0.42], [0.25, -0.41]], feet: [[-0.2, -0.05], [0.12, 0]], nod: 0.08 }, { wear: { legs: 'trousers' } });
  },
  (life) => { // A letter has arrived
    const { pen, look, tint } = life;
    life.person(-0.12, 0.08, 0, { hip: [0, -0.46], neck: [0.0, -0.78], hands: [[0.2, -0.62], [0.24, -0.64]], feet: [[-0.06, 0], [0.06, 0]], nod: 0.24, mood: 'smile' }, {
      wear: { legs: 'skirt', style: 1 },
      extra: { held: [null, (h) => {
        h.box(look.pale, -0.01, -0.13, 0.15, 0.19, 0.01, 0.014);
        for (const y of [-0.09, -0.055, -0.02, 0.015]) h.line(withAlpha(look.ink, 0.6), 0.01, [0.015, y], [y > 0 ? 0.07 : 0.12, y]);
      }] },
    });
    pen.at(0.2, 0.09, 0.24, (b) => bottle(b, tint(1), 0.02), 1.45, false, 0.05);
    pen.box(near(look, 6, 0.46), 0.3, -0.17, 0.14, 0.12, [0.05, 0.05, 0, 0], 0.012);
    pen.line(life.wood, 0.024, [0.37, -0.05], [0.37, 0.09]);
    pen.disc(look.ink, 0.37, -0.11, 0.03, 0.008);
  },
  (life) => { // They dance to the organ on the roof
    life.person(-0.12, 0.08, 0, { hip: [0.02, -0.46], neck: [-0.04, -0.77], hands: [[-0.26, -0.98], [0.24, -0.84]], feet: [[-0.05, 0], [0.24, -0.16]], mood: 'laugh' }, { wear: { legs: 'skirt' } });
    life.person(0.2, 0.09, 1, { hip: [0.02, -0.46], neck: [-0.03, -0.77], hands: [[-0.24, -0.88], [0.26, -1]], feet: [[-0.06, 0], [0.18, -0.12]], mood: 'laugh' }, { mirror: true, wear: { hat: 'turban' } });
  },
  (life) => { // Clay wants to be trodden
    const { pen, clay, wood, line } = life;
    for (const [k, x] of [[0, -0.08], [1, 0.16]]) life.person(x, 0.02, k, { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.7], [0.2, -0.7]], feet: k ? [[-0.05, 0], [0.09, -0.12]] : [[-0.08, -0.1], [0.05, 0]], face: 0, mood: 'laugh' }, { size: 0.86, wear: { legs: 'shorts', child: true, shoe: clay } });
    pen.ball(deep(life.look, clay, 0.14), 0.04, 0.02, 0.27, 0.05, 0, 0.012);
    for (const [k, x] of [[0, -0.07], [1, 0.15]]) {
      const legs = life.wear(k);
      pen.limb(legs.skin, [[x, -0.05], [x, 0.01]], [0.016, 0.014]);
    }
    pen.form(wood, (c) => {
      c.moveTo(-0.24, 0.02);
      c.quadraticCurveTo(0.04, 0.12, 0.32, 0.02);
      c.lineTo(0.28, 0.12);
      c.quadraticCurveTo(0.04, 0.2, -0.2, 0.12);
      c.closePath();
    }, 0.013);
    pen.curve(line, 0.012, [[-0.23, 0.07], [0.04, 0.155], [0.31, 0.07]]);
  },
  (life) => { // The next house, seen through a bottle
    const { pen, look, tint } = life;
    const x = 0.02;
    life.person(x, 0.09, 0, { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.22, -0.88], [0.32, -0.92]], feet: [[-0.08, 0], [0.08, 0]], nod: -0.12, mood: 'smile' }, {
      size: 0.8,
      wear: { child: true, legs: 'shorts' },
      extra: { held: [null, (h) => h.at(-0.13, 0.015, 0.36, (b) => bottle(b, tint(0), 0.02), 1.42, false, 0.05)] },
    });
    const fur = near(look, 30, 0.56);
    pen.at(0.34, 0.1, 0.2, (hen) => {
      hen.blob(fur, [[-0.5, -0.86], [-0.3, -0.5], [0.16, -0.6], [0.3, -1], [0.52, -1.02], [0.56, -0.7], [0.4, -0.22], [-0.1, -0.16], [-0.44, -0.4]], 0.06);
      for (const s of [0.02, 0.2]) hen.line(near(look, 40, 0.66), 0.06, [s, -0.18], [s, 0]);
      hen.poly(near(look, 40, 0.7), [[0.54, -0.9], [0.72, -0.82], [0.55, -0.76]], 0.03);
      hen.blob(near(look, 4, 0.46), [[0.3, -1.02], [0.36, -1.2], [0.44, -1.1], [0.54, -1.16], [0.54, -1]], 0.03);
      hen.disc(look.ink, 0.44, -0.88, 0.05);
      hen.curve(deep(look, fur, 0.35), 0.05, [[-0.2, -0.5], [0.04, -0.34], [0.22, -0.52]]);
    });
  },
  (life) => { // Tea on the clay bench
    const { pen, clay, line, look } = life;
    pen.box(clay, -0.32, -0.1, 0.64, 0.2, [0.05, 0.05, 0.01, 0.01], 0.013);
    pen.curve(lerpColor(clay, line, 0.2), 0.008, [[-0.26, 0], [0, 0.02], [0.26, 0]]);
    const cup = (h: Pen) => h.box(look.pale, -0.035, -0.06, 0.07, 0.06, [0.005, 0.005, 0.02, 0.02], 0.014);
    life.person(-0.16, 0.12, 0, { hip: [0, -0.24], neck: [0, -0.56], hands: [[0.08, -0.3], [0.17, -0.42]], feet: [[0.2, 0], [0.14, 0.01]], mood: 'smile' }, { size: 1.02, wear: { style: 6, hat: 'none', hair: lerpColor(look.pale, look.ink, 0.2) }, extra: { held: [null, cup] } });
    life.person(0.16, 0.12, 1, { hip: [0, -0.24], neck: [0, -0.56], hands: [[0.08, -0.3], [0.17, -0.44]], feet: [[0.2, 0], [0.14, 0.01]], mood: 'laugh' }, { size: 1, mirror: true, wear: { style: 2, hat: 'scarf' }, extra: { held: [null, cup] } });
  },
];

function plant({ pen, look }: Site, x: number, y: number, k: number, s: number, green: string) {
  pen.at(x, y, s, (p) => {
    if (k === 0) { // Cactus
      p.limb(green, [[0, 0], [0.01, -0.2], [0, -0.42]], [0.075, 0.08, 0.07]);
      p.limb(green, [[0, -0.16], [0.17, -0.18], [0.18, -0.33]], [0.045, 0.048, 0.042]);
      p.limb(green, [[0, -0.22], [-0.16, -0.24], [-0.17, -0.36]], [0.042, 0.044, 0.038]);
      for (const dx of [-0.03, 0.03]) p.line(deep(look, green, 0.3), 0.008, [dx, -0.04], [dx, -0.42]);
      p.disc(look.brights[0], 0, -0.5, 0.045, 0.035);
    } else if (k === 1) for (const [a, long] of [[-1.2, 0.3], [1.2, 0.3], [-0.8, 0.36], [0.8, 0.36], [-0.4, 0.42], [0.4, 0.42], [0, 0.45]]) p.at(0, 0, 1, (leaf) => leaf.blob(green, [[-0.035, 0], [-0.05, -long * 0.4], [0, -long], [0.05, -long * 0.4], [0.035, 0]], 0.012), a);
    else { // Sunflowers
      for (const [dx, h] of [[-0.1, 0.36], [0.1, 0.46]]) {
        p.line(green, 0.022, [dx, 0], [dx * 1.2, -h]);
        p.blob(green, [[dx, -h * 0.4], [dx + 0.1, -h * 0.55], [dx + 0.14, -h * 0.42]], 0.01);
        for (let i = 0; i < 10; i++) p.ball(near(look, 46, 0.78), ...polar(0.07, (i / 10) * TAU, dx * 1.2, -h), 0.034, 0.02, (i / 10) * TAU, 0.006);
        p.ball(near(look, 24, 0.3), dx * 1.2, -h, 0.045, 0.045, 0, 0.01);
      }
    }
  }, 0, false, 0.014);
}

// scheme-mode: semantic — bg for the sky, foregrounds for glass, clay and clothes
export const bottleWallHouses: PatternGenerator = {
  name: 'bottle-wall-houses',
  displayName: 'Bottle Wall Houses',
  description:
    'A village built from bottles and clay. Round glass ends make suns, fish and trees in the curved walls, a mason empties the next brick, lizards love the warm ones, and at night each house is a lamp.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bottleSize = getParam(options, paramDefs, 'bottleSize');
    const masonry = getParam(options, paramDefs, 'masonry');
    const residents = getParam(options, paramDefs, 'residents');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.43, 84);
    const [slideX, slideY, firstHouse, firstPicture, firstLife, houseStep, dayRoll] = rolls(forkRand(rand), 7);
    const houseStride = pick([1, 5], houseStep);
    const cellAt = forkPlaces(rand);
    const wallAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.95, 1.62];
    const [offX, offY] = [(slideX - 0.5) * across, 0.42 + (slideY - 0.5) * 0.3];
    const colors = look.brights;
    const line = lerpColor(ink, colors[0], 0.06);
    const size = 0.0246 * bottleSize;
    const gap = 1.03 + masonry * 0.36;
    const reach = halfX + 0.1;
    const wood = lerpColor(single ? toned(look, colors[0], 0.36) : near(look, 26, 0.38), ink, 0.12);
    const lampTone = lerpColor(near(look, 44, 0.84), pale, 0.16);

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const top = ground + 0.27 - down;
      if (top > halfY || ground + 0.3 < -halfY) continue;
      const dark = wrap(row + (dayRoll < 0.5 ? 0 : 1), 2) === 0;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const evening = look.night ? 0.44 : 0;
      const day = single ? toned(look, colors[0], 0.9 - evening) : toned(look, lerpColor(near(look, wrap(row, 4) < 2 ? 170 : 350, 0.8), pale, 0.3), 0.76 - evening * 0.9);
      const sky = dark ? toned(look, lerpColor(ink, single ? colors[0] : near(look, 225, 0.4), 0.5), 0.13) : day;
      const land = dark ? toned(look, lerpColor(sky, single ? colors[0] : near(look, 28, 0.4), 0.5), 0.2) : toned(look, single ? colors[1] : lerpColor(near(look, 40, 0.78), pale, 0.25), 0.76 - evening * 0.8);
      const clay = dark ? toned(look, single ? colors[0] : near(look, 22, 0.4), 0.3) : toned(look, single ? colors[0] : lerpColor(near(look, 20, 0.62), near(look, 40, 0.7), 0.4), 0.6 - evening * 0.24);
      const green = single ? toned(look, colors[0], dark ? 0.34 : 0.42) : near(look, 135, dark ? 0.34 : 0.46);
      const site: Omit<Site, 'pen'> = { look, line: dark ? lerpColor(ink, bg, 0) : line, clay, wood, lamp: dark ? lampTone : null };
      pen.flat(sky, -reach, top, reach * 2, down + 0.05);

      // Sky: a moon and stars, or a sun and clouds; hills behind
      for (let i = Math.floor((-halfX - shift) / 0.65) - 1; i * 0.65 + shift < halfX + 1; i++) {
        const [a, b, c, d] = rolls(cellAt(row, i, 9), 4);
        const x = shift + i * 0.65;
        if (dark) for (const [sx, sy, sr] of [[a, b, 0.008], [c, d, 0.006], [b, c, 0.01], [d, a, 0.005]]) pen.disc(withAlpha(pale, 0.85), x + sx * 0.65, top + 0.08 + sy * 0.6, sr);
        else if (a < 0.5) pen.form(lerpColor(sky, pale, look.night ? 0.35 : 0.75), (path) => {
          const [cx, cy, r] = [x + b * 0.3, top + 0.14 + c * 0.22, 0.05 + d * 0.025];
          path.moveTo(cx - r * 2.8, cy);
          path.arc(cx - r * 1.5, cy - r * 0.4, r * 0.9, Math.PI * 0.9, Math.PI * 1.6);
          path.arc(cx, cy - r * 0.9, r * 1.2, Math.PI * 1.1, Math.PI * 1.9);
          path.arc(cx + r * 1.7, cy - r * 0.4, r * 0.9, Math.PI * 1.4, Math.PI * 0.1);
          path.closePath();
        }, 0);
      }
      for (let i = Math.floor((-halfX - shift) / 0.8) - 1; i * 0.8 + shift < halfX + 1; i++) {
        const [a, b] = rolls(cellAt(row, i, 8), 2);
        pen.disc(lerpColor(sky, land, 0.42), shift + i * 0.8 + a * 0.3, ground + 0.04, 0.62, 0.3 + b * 0.22);
      }
      pen.form(land, (c) => {
        c.moveTo(-reach, ground + 0.6);
        c.lineTo(-reach, ground - 0.06);
        for (let i = 0; i <= 24; i++) {
          const x = mix(-reach, reach, i / 24);
          c.lineTo(x, ground - 0.075 + Math.sin((x - shift) * 2.1 + row) * 0.018);
        }
        c.lineTo(reach, ground + 0.6);
        c.closePath();
      }, 0.012, site.line);
      for (let i = Math.floor((-halfX - shift) / 0.3) - 1; i * 0.3 + shift < halfX; i++) {
        const [a, b, c] = rolls(cellAt(row, i, 7), 3);
        pen.disc(lerpColor(land, line, 0.16), shift + (i + a) * 0.3, ground + 0.02 + b * 0.22, 0.02 + c * 0.03, 0.007 + c * 0.006);
      }

      const from = Math.floor((-halfX - shift) / across) - 1;
      const to = Math.ceil((halfX - shift) / across) + 1;
      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col, 1), 9);
        const serial = col + row * 3;
        const house = HOUSES[wrap(serial * houseStride + Math.floor(firstHouse * HOUSES.length), HOUSES.length)];
        const picture = house.coil ? PICTURES[COIL] : PICTURES[wrap(serial + Math.floor(firstPicture * COIL), COIL)];
        const x = shift + col * across;
        // Wall, glow and wind reach no further than this
        if (Math.abs(x) > halfX + 1.35) continue;
        const mirror = own[0] < 0.5;
        pen.at(x, ground, 1.12, (spot) => {
          const here: Site = { ...site, pen: spot };
          if (dark) {
            // The house is a lamp
            const glow = ctx.createRadialGradient(0, -0.45, 0.2, 0, -0.45, 1.05);
            glow.addColorStop(0, withAlpha(lampTone, 0.62));
            glow.addColorStop(1, withAlpha(lampTone, 0));
            ctx.fillStyle = glow;
            ctx.fillRect(-1.1, -1.5, 2.2, 1.75);
          } else spot.disc(withAlpha(line, 0.22), 0.05, 0.01, 0.76, 0.05);
          drawHouse(here, house, picture, size, gap, own, (...place) => wallAt(row, col, ...place), [
            (mirror ? x - halfX : -halfX - x) / 1.12, (-halfY - ground) / 1.12, (mirror ? x + halfX : halfX - x) / 1.12, (halfY - ground) / 1.12,
          ]);
          // Lizards on the warm wall
          if (own[5] < 0.3 + residents * 0.6) {
            const [px, py, pr] = house.picture;
            const skin = near(look, 140, dark ? 0.62 : 0.56);
            spot.at(px + (own[6] - 0.5) * pr * 1.5, py - 0.72 * pr, 0.26, (l) => lizard(l, skin, deep(look, skin, 0.4)), -0.5 - own[6] * 1.2, false, 0.035);
          }
          if (house.pipes) {
            // The wind and its tune
            const [wx, wy] = house.pipes;
            const breeze = withAlpha(dark ? pale : line, 0.75);
            for (const [dy, long] of [[-0.3, 0.5], [-0.22, 0.36]]) spot.curve(breeze, 0.01, [[wx - 0.3 - long, wy + dy + 0.04], [wx - 0.34 - long * 0.4, wy + dy - 0.02], [wx - 0.28, wy + dy + 0.03], [wx - 0.22, wy + dy - 0.03], [wx - 0.27, wy + dy - 0.06], [wx - 0.3, wy + dy - 0.02]]);
            const tune = dark ? lampTone : near(look, 350, 0.42);
            note(spot, tune, wx + 0.28, wy - 0.16, 0.026, false);
            note(spot, tune, wx + 0.38, wy - 0.3, 0.024, true);
          }
        }, 0, mirror);
      }
      // Plants, then the people between the houses
      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col, 1), 9);
        const serial = col + row * 3;
        const x = shift + col * across;
        const between = x + across / 2;
        if (Math.abs(between) > halfX + 1.1) continue;
        plant({ ...site, pen }, between - 0.36 + own[7] * 0.06, ground + 0.03, Math.floor(own[6] * 3), 0.82, green);
        plant({ ...site, pen }, between + 0.36, ground + 0.02, Math.floor(own[8] * 3), 0.7, green);
        const scene = LIFE[wrap(serial * 3 + Math.floor(firstLife * LIFE.length), LIFE.length)];
        const turn = own[8] < 0.5;
        const tint = (k: number) => near(look, [130, 28, 205, 6, 280][wrap(k, 5)], [0.46, 0.42, 0.52, 0.48, 0.46][wrap(k, 5)]);
        const people = (place: number) => (spot: Pen): Life => {
          const wear = (k: number) => wearOf(look, crowdAt(row, col, place, k), dark ? sky : land, colors.map((color) => toned(look, color, dark ? 0.6 : 0.44)));
          return {
            ...site,
            pen: spot,
            tint,
            wear,
            person: (px, py, k, pose, { mirror: back = false, size: tall = 1, wear: more = {}, extra } = {}) => {
              spot.disc(withAlpha(line, 0.25), px, py + 0.005, 0.1, 0.018);
              spot.at(px, py, SIZE * tall, (p) => drawPerson(p, { ...wear(k), ...more }, pose, extra), 0, back, 0.022);
            },
          };
        };
        pen.at(between, ground + 0.03, 1.06, (spot) => {
          if (own[3] < 0.3 + residents * 0.75) scene(people(0)(spot));
          else barrel(people(0)(spot), 0, 0.08, 0.2);
        }, 0, turn);
        // Somebody walks home in front of the house
        if (own[2] < residents * 0.62) {
          const own2 = people(5)(pen);
          const pose: Pose = { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[-0.14, -0.5], [0.17, -0.52]], feet: [[-0.15, -0.03], [0.14, 0]], mood: 'smile' };
          own2.person(x - 0.2 + own[4] * 0.3, ground + 0.16, 0, pose, { mirror: own[4] < 0.5, extra: { held: [null, (h) => {
            h.box(wood, -0.08, 0.06, 0.17, 0.1, 0.02, 0.02);
            h.arc(wood, 0.016, 0, 0.06, 0.055, Math.PI, TAU);
            for (const [i, dx] of [[0, -0.04], [1, 0.04]]) h.at(dx, 0.1, 0.13, (b) => bottle(b, tint(i + 2), 0.02), 0, false, 0.06);
          }] } });
        }
      }
      // A low edge of upturned bottles ends the row
      const step = 0.088;
      for (let i = Math.floor((-halfX - shift) / step) - 1; i * step + shift < halfX + 0.1; i++) {
        const [a, b] = rolls(cellAt(row, i, 5), 2);
        const color = tintOf(look, Math.floor(a * 5), dark ? lampTone : null);
        const [x, h] = [shift + i * step, 0.1 + b * 0.025];
        pen.box(color, x - 0.034, ground + 0.3 - h, 0.068, h + 0.06, [0.022, 0.022, 0, 0], 0.011);
        if (unit > 100) pen.line(withAlpha(pale, 0.7), 0.009, [x - 0.017, ground + 0.325 - h], [x - 0.017, ground + 0.28]);
      }
    }
    ctx.restore();
  },
};

const tintOf = (look: Look, k: number, lamp: string | null) => {
  const color = near(look, [130, 28, 205, 6, 280][k], [0.5, 0.42, 0.56, 0.48, 0.46][k]);
  return lamp ? lerpColor(color, lamp, 0.12) : color;
};
