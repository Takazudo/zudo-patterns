import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs = [
  { key: 'riverWidth', label: 'River Width', type: 'slider', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { key: 'rapids', label: 'Rapids', type: 'slider', min: 0.15, max: 1, step: 0.05, defaultValue: 0.7 },
  { key: 'crews', label: 'Crews', type: 'slider', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.75 }),
] satisfies ParamDef[];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const frac = (value: number) => value - Math.floor(value);
const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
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
  // At most seven tenths of the full size, so that the granularity still works on small pictures
  return Math.max(full / (granularity > 1 ? granularity ** 0.66 : granularity), Math.min(full * 0.7, smallest));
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
  const now = clamp(Math.log(lightness(color) / lightness(ink)) / span);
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

/** Points along a smooth line, with a half width at each of them */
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
  form(color: string, trace: Trace, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = pixel * rim < 1.6 ? 'bevel' : 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => (r ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h)), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 8 : pixel > 50 ? 5 : 3);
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
  arc(color: string, width: number, x: number, y: number, r: number, from = 0, to = TAU) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: Trace) {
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
  clip(trace: Trace, draw: () => void) {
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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'helmet' | 'turban' | 'veil' | 'bow' | 'cone' | 'scout' | 'flower' | 'hood';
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
  /** Left out when something hides the legs */
  feet?: readonly [Dot, Dot];
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  /** Looks to the left (-1), to us (0) or to the right (1) */
  face?: -1 | 0 | 1;
  /** Turn of the head */
  nod?: number;
  mood?: Mood;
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
function drawHead(pen: Pen, wear: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor'>, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawHead(other, wear, 1, mood), 0, true);
    return;
  }
  const { skin, hair, style, hat, hatColor } = wear;
  const { look } = pen;
  const front = face === 0;
  const under = hat === 'helmet' || hat === 'turban' || hat === 'hood';
  const small = pen.pixel < 5;
  // What hangs down behind
  if (hat === 'veil') pen.blob(hatColor, [[0.3, -1.2], [-0.9, -1.05], [-1.35, 0], [-1.45, 1.5], [-0.5, 1.9], [front ? 0.5 : 0, 1.5], [front ? 1.35 : 0.6, 0.6], [front ? 1.3 : 0.8, -0.6]]);
  else if (style === 1) pen.blob(hair, front ? [[0, -1.15], [1.05, -0.7], [1.2, 0.5], [1.05, 1.5], [0, 1.2], [-1.05, 1.5], [-1.2, 0.5], [-1.05, -0.7]] : [[-0.1, -1.12], [-1.05, -0.7], [-1.35, 0.3], [-1.3, 1.4], [-0.55, 1.45], [0, 0.8]]);
  else if (style === 7) pen.blob(hair, front ? [[0, -1.15], [1.1, -0.6], [1.15, 0.6], [0.6, 0.9], [-0.6, 0.9], [-1.15, 0.6], [-1.1, -0.6]] : [[-0.1, -1.12], [-1.1, -0.6], [-1.22, 0.5], [-0.7, 0.95], [0, 0.7]]);
  else if (style === 2 && !under) pen.ball(hair, front ? 0 : -0.62, -1.12, 0.46);
  else if (style === 3) pen.limb(hair, front ? [[0.5, -0.7], [1.25, -0.4], [1.3, 0.6]] : [[-0.7, -0.5], [-1.5, -0.3], [-1.6, 0.7]], [0.3, 0.36, 0.1]);
  else if (style === 5) for (const side of front ? [-1, 1] : [-1]) pen.limb(hair, [[side * 0.75, 0.1], [side * 1.12, 0.7], [side * 1.05, 1.45]], [0.3, 0.27, 0.12]);
  if (style === 4 && !under) for (let i = 0; i < 9; i++) pen.ball(hair, ...polar(0.92, Math.PI * (0.86 + i * 0.16), front ? 0 : -0.14, -0.1), 0.36);
  if (front && !small) for (const side of [-1, 1]) pen.ball(skin, side * 0.98, 0.12, 0.18, 0.24);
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
    else pen.disc(feature, x, 0, 0.1, 0.135);
    if (!small && (front || side < 0)) pen.disc(cheek, front ? side * 0.6 : 0.12, 0.36, 0.19, 0.13);
  }
  if (!small && (style !== 6 || mood !== 'smile')) {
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
  if (hat === 'straw') {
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
  }
  if (hat === 'helmet') {
    pen.form(color, dome(-0.28, -1.66));
    for (const x of [-0.45, 0, 0.45]) pen.line(deep(look, color, 0.45), 0.13, [x * 0.8, -1.12], [x, -0.8]);
    pen.line(deep(look, color, 0.5), 0.08, [front ? 0.95 : 0.1, -0.35], [front ? 0.6 : 0.1, 0.8]);
  }
}

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look, pixel } = pen;
  const { hip, neck, hands, feet, face = 1, nod = 0, mood } = pose;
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
  const leg = (i: 0 | 1, [ankleX, ankleY]: Dot) => {
    const start = at(1, (i ? 1 : -1) * (front ? 0.044 * build : 0.022 * way));
    const ankle: Dot = [ankleX, ankleY];
    const knee = elbow(start, ankle, 0.228, 0.222, legs[i]);
    const wide = [0.058 * thin, 0.047 * thin, 0.034 * thin];
    if (wear.legs === 'trousers') pen.limb(i || front ? low : deep(look, low, 0.16), [start, knee, between(knee, ankle, 0.96)], wide);
    else {
      pen.limb(skin, [start, knee, ankle], [0.052 * thin, 0.04 * thin, 0.028 * thin]);
      if (wear.legs === 'shorts') pen.limb(low, [start, between(start, knee, 0.8)], [0.062 * thin, 0.056 * thin]);
    }
    const shin = Math.atan2(ankle[1] - knee[1], ankle[0] - knee[0]);
    const toe = front ? (i ? 1 : -1) : way;
    pen.at(ankle[0], ankle[1], 1, (foot) => foot.form(shoe, (c) => {
      c.moveTo(-0.02, -0.036);
      c.lineTo(0.03, -0.036);
      c.lineTo(0.034, 0.08);
      c.quadraticCurveTo(0.012, 0.1, 0, 0.07);
      c.quadraticCurveTo(-0.012, 0.03, -0.024, 0.026);
      c.closePath();
    }), shin + (front ? toe * 0.5 : 0), toe < 0 ? false : true);
  };

  if (extra.back) pen.at(neck[0], neck[1], 1, extra.back, axis);
  arm(0);
  if (feet) for (const i of [0, 1] as const) leg(i, feet[i]);
  if (wear.legs === 'skirt' && feet) {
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
  const size = wear.child ? 0.132 : 0.11;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── The river. Every corner is sharp: at each multiple of LONG it turns from down to up. ─────────

const LONG = 0.98;
const RISE = 0.4;
const SLOPE = Math.atan2(RISE, LONG);
/** Height of the zigzag line at x */
const bend = (x: number) => {
  const t = x / LONG;
  const i = Math.floor(t);
  const f = t - i;
  return RISE * (i & 1 ? 1 - f : f);
};
/** The zigzag line itself from one side of the picture to the other, moved down by dy */
function zigzag(c: Ctx, x0: number, x1: number, dy: number, back = false) {
  const xs = [x0];
  for (let i = Math.floor(x0 / LONG) + 1; i * LONG < x1; i++) xs.push(i * LONG);
  xs.push(x1);
  if (back) xs.reverse();
  for (const x of xs) c.lineTo(x, bend(x) + dy);
}

interface Canyon {
  look: Look;
  line: string;
  water: string;
  shine: string;
  depth: string;
  foam: string;
  wood: string;
  brights: readonly string[];
}
type Crew = (x: number, y: number, pose: Pose, more?: Partial<Wear> & { mirror?: boolean; size?: number; extra?: Extras }) => void;
/** One story on the water. The pen lies on the stream, which runs to the right. */
interface Ride {
  pen: Pen;
  canyon: Canyon;
  crew: Crew;
  color: string;
  trim: string;
}

const HIGH: Pose = { hip: [0, -0.05], neck: [0.04, -0.37], hands: [[0.2, -0.5], [0.22, -0.34]] };
const PULL: Pose = { hip: [0, -0.05], neck: [0.1, -0.34], hands: [[0.24, -0.36], [0.24, -0.12]] };
const LAZY: Pose = { hip: [0.05, -0.05], neck: [-0.12, -0.32], hands: [[-0.24, -0.44], [0.14, -0.4]], arms: [-1, 1], feet: [[0.42, -0.14], [0.44, -0.09]], legs: [-1, -1] };
const REACH: Pose = { hip: [0, -0.06], neck: [0.17, -0.31], hands: [[0.44, -0.3], [0.42, -0.22]], mood: 'open' };
const CHEER: Pose = { hip: [0, -0.05], neck: [0.02, -0.37], hands: [[0.18, -0.68], [-0.14, -0.68]], mood: 'laugh', arms: [1, -1] };

const paddle = (color: string, turn: number, long = 0.8) => (pen: Pen) => pen.at(0, 0, 1, (p) => {
  p.line(p.look.ink, 0.056, [0, -long * 0.32], [0, long * 0.5]);
  p.line(p.look.pale, 0.03, [0, -long * 0.32], [0, long * 0.5]);
  p.line(p.look.ink, 0.056, [-0.05, -long * 0.33], [0.05, -long * 0.33]);
  p.box(color, -0.066, long * 0.44, 0.132, 0.26, 0.05, 0.03);
}, turn);
/** Over the shoulders of everybody on the water */
const vest = (color: string, trim: string) => (pen: Pen) => {
  pen.box(color, -0.076, 0.03, 0.152, 0.24, 0.05, 0.022);
  pen.flat(trim, -0.07, 0.12, 0.14, 0.03);
  pen.flat(trim, -0.07, 0.19, 0.14, 0.03);
};

function drawFoam(pen: Pen, color: string, x: number, y: number, r: number) {
  pen.form(color, (c) => {
    c.moveTo(x + r * 1.5, y + r * 0.3);
    for (const [dx, dy, s] of [[1, 0, 0.55], [0.3, -0.4, 0.62], [-0.5, -0.3, 0.55], [-1.15, 0, 0.45]]) c.arc(x + dx * r, y + dy * r, s * r, 0.2, -Math.PI, true);
    c.lineTo(x - r * 1.6, y + r * 0.3);
    c.quadraticCurveTo(x, y + r * 0.6, x + r * 1.5, y + r * 0.3);
  }, 0);
  for (const [dx, dy, s] of [[0.9, -1.2, 0.2], [0.1, -1.6, 0.26], [-0.8, -1.3, 0.18]]) pen.disc(color, x + dx * r, y + dy * r, s * r);
}

/** An air raft: the far tube, the crew, the near tube */
function drawRaft({ pen, canyon, color, trim }: Ride, long: number, crew: () => void) {
  const { look, line } = canyon;
  const tube = (dy: number, tone: string) => {
    const trace: Trace = (c) => {
      c.moveTo(-long * 0.5, dy - 0.075);
      c.quadraticCurveTo(-long * 0.4, dy - 0.02, -long * 0.3, dy - 0.02);
      c.lineTo(long * 0.28, dy - 0.02);
      c.quadraticCurveTo(long * 0.42, dy - 0.025, long * 0.54, dy - 0.1);
      c.quadraticCurveTo(long * 0.61, dy - 0.05, long * 0.52, dy + 0.01);
      c.quadraticCurveTo(long * 0.42, dy + 0.07, long * 0.26, dy + 0.07);
      c.lineTo(-long * 0.32, dy + 0.07);
      c.quadraticCurveTo(-long * 0.5, dy + 0.06, -long * 0.56, dy - 0.03);
      c.quadraticCurveTo(-long * 0.56, dy - 0.075, -long * 0.5, dy - 0.075);
    };
    pen.form(tone, trace, 0.013);
    return trace;
  };
  tube(-0.06, deep(look, color, 0.26));
  crew();
  const near1 = tube(0, color);
  pen.clip(near1, () => {
    pen.flat(trim, -long, 0.012, long * 2, 0.02);
    for (const x of [-0.3, 0, 0.28]) pen.line(deep(look, color, 0.35), 0.009, [x * long, -0.04], [x * long, 0.08]);
    pen.flat(deep(look, color, 0.24), -long, 0.05, long * 2, 0.04);
  });
  pen.curve(line, 0.008, [[-long * 0.3, 0.0], [-long * 0.15, 0.028], [0, 0.0], [long * 0.14, 0.028], [long * 0.28, 0.0]]);
}

function drawKayak({ pen, canyon, color, trim }: Ride, long: number, crew: () => void) {
  crew();
  const trace: Trace = (c) => {
    c.moveTo(-long * 0.56, -0.065);
    c.quadraticCurveTo(-long * 0.3, -0.035, 0, -0.045);
    c.quadraticCurveTo(long * 0.3, -0.035, long * 0.58, -0.08);
    c.quadraticCurveTo(long * 0.36, 0.045, 0, 0.045);
    c.quadraticCurveTo(-long * 0.36, 0.045, -long * 0.56, -0.065);
  };
  pen.form(color, trace, 0.013);
  pen.clip(trace, () => {
    pen.stroke(trim, 0.018, (c) => {
      c.moveTo(-long * 0.56, -0.045);
      c.quadraticCurveTo(0, 0.025, long * 0.58, -0.055);
    });
    pen.flat(deep(canyon.look, color, 0.28), -long, 0.026, long * 2, 0.04);
  });
}

function drawBear(pen: Pen, color: string, cap: string) {
  const { look } = pen;
  const face = light(look, color, 0.45);
  pen.limb(color, [[-0.2, -0.62], [-0.38, -0.42], [-0.34, -0.2]], [0.11, 0.1, 0.085]);
  pen.blob(color, [[-0.2, -0.74], [0.16, -0.76], [0.32, -0.45], [0.36, 0.04], [-0.38, 0.04], [-0.34, -0.45]]);
  pen.disc(face, 0.02, -0.25, 0.2, 0.26);
  for (const s of [-1, 1]) {
    pen.ball(color, s * 0.21, -1.13, 0.09);
    pen.disc(face, s * 0.21, -1.13, 0.045);
  }
  pen.ball(color, 0, -0.95, 0.28, 0.25);
  pen.ball(face, 0.06, -0.86, 0.14, 0.105);
  pen.disc(look.ink, 0.07, -0.91, 0.052, 0.038);
  pen.arc(look.ink, 0.022, 0.07, -0.87, 0.06, 0.3, Math.PI - 0.3);
  for (const x of [-0.08, 0.19]) pen.disc(distinct(color, [look.ink, look.pale], 80), x, -0.99, 0.028, 0.034);
  // The cap of somebody on duty
  pen.form(cap, (c) => {
    c.moveTo(-0.2, -1.12);
    c.quadraticCurveTo(-0.26, -1.36, 0, -1.36);
    c.quadraticCurveTo(0.28, -1.36, 0.22, -1.12);
    c.closePath();
  });
  pen.box(look.ink, -0.2, -1.16, 0.52, 0.055, 0.025, 0.02);
  pen.disc(near(look, 46, 0.8), 0.02, -1.25, 0.04);
  // One paw takes, and the fingers show
  pen.limb(color, [[0.2, -0.64], [0.44, -0.56], [0.62, -0.68]], [0.115, 0.1, 0.085]);
  for (const k of [-1, 0, 1]) pen.ball(face, 0.68 + k * 0.03, -0.72 + k * 0.055, 0.032, 0.026, 0.3, 0.018);
}

function drawOtter(pen: Pen, color: string) {
  const { look } = pen;
  const face = light(look, color, 0.5);
  pen.limb(color, [[-0.5, -0.02], [-0.78, -0.02], [-1, -0.12]], [0.1, 0.075, 0.03]);
  for (const x of [-0.5, -0.4]) pen.ball(deep(look, color, 0.2), x, -0.19, 0.07, 0.11, -0.3);
  pen.blob(color, [[-0.55, -0.04], [-0.3, -0.2], [0.1, -0.22], [0.36, -0.12], [0.34, 0.08], [-0.4, 0.1]]);
  pen.blob(face, [[-0.36, -0.12], [0, -0.19], [0.3, -0.12], [0, -0.06]], 0);
  pen.ball(color, 0.48, -0.17, 0.2, 0.18);
  pen.ball(color, 0.42, -0.35, 0.05);
  pen.ball(face, 0.55, -0.16, 0.11, 0.09);
  pen.disc(look.ink, 0.62, -0.21, 0.036, 0.03);
  pen.arc(look.ink, 0.022, 0.47, -0.24, 0.035, 0.2, Math.PI - 0.2);
  pen.arc(look.ink, 0.02, 0.6, -0.17, 0.045, 0.4, Math.PI - 0.5);
  // A shell on the belly, as a table
  pen.limb(color, [[0.24, -0.16], [0.1, -0.28], [0.02, -0.26]], [0.055, 0.05, 0.045]);
  pen.form(near(look, 18, 0.66), (c) => {
    c.moveTo(-0.14, -0.22);
    c.arc(-0.03, -0.22, 0.11, Math.PI, TAU);
    c.closePath();
  });
}

const RIDES: readonly ((ride: Ride) => void)[] = [
  (ride) => { // All paddles to one side
    drawRaft(ride, 0.72, () => {
      for (let k = 0; k < 4; k++) ride.crew(-0.24 + k * 0.145, -0.03, { ...HIGH, mood: k % 2 ? 'laugh' : 'smile' }, { extra: { held: [null, paddle(ride.trim, 2.6, 0.72)] } });
    });
  },
  (ride) => { // Then all to the other side
    const { pen, trim } = ride;
    drawRaft(ride, 0.68, () => {
      for (let k = 0; k < 3; k++) ride.crew(-0.2 + k * 0.18, -0.03, PULL, { size: 1.05 });
    });
    for (let k = 0; k < 3; k++) pen.at(-0.2 + k * 0.18 + 0.066, -0.075, 0.27, (p) => paddle(trim, 0.42, 0.78)(p), 0, false, 0.04);
  },
  (ride) => { // Backwards, for the view
    const { canyon: { look, line } } = ride;
    drawRaft(ride, 0.6, () => {
      ride.crew(0.17, -0.05, LAZY, { mirror: true, legs: 'shorts', extra: { head: (p) => {
        p.ball(withAlpha(near(look, 210, 0.3), 0.92), 0.3, 0, 0.24, 0.2, 0, 0.1);
        p.ball(withAlpha(near(look, 210, 0.3), 0.92), 0.78, 0, 0.18, 0.2, 0, 0.1);
      } } });
      ride.crew(-0.1, -0.03, { ...HIGH, hands: [[0.17, -0.5], [0.19, -0.44]] }, { mirror: true, child: true, extra: { held: [null, (p) => {
        p.box(line, -0.04, -0.09, 0.12, 0.07, 0.02, 0.02);
        p.disc(near(look, 200, 0.7), 0.09, -0.055, 0.025);
      }] } });
    });
    ride.pen.line(line, 0.012, [0.29, -0.06], [0.31, -0.24]);
    ride.pen.poly(ride.trim, [[0.31, -0.24], [0.19, -0.2], [0.305, -0.15]], 0.01);
  },
  (ride) => { // The bear wants to see a ticket
    const { pen, canyon: { look, foam } } = ride;
    pen.at(0.33, 0.06, 0.4, (p) => {
      drawBear(p, toned(look, near(look, 26, 0.36), 0.36), near(look, 215, 0.4));
      for (const x of [-0.5, 0, 0.5]) drawFoam(p, foam, x, 0.04, 0.13);
    }, -SLOPE * 0.2, true, 0.035);
    pen.at(-0.24, 0, 1, (p) => drawKayak({ ...ride, pen: p }, 0.5, () => ride.crew(0.02, -0.03, { ...REACH, neck: [0.08, -0.36], hands: [[0.42, -0.52], [0.24, -0.2]], mood: 'smile' }, { extra: { held: [(q) => {
      q.box(look.pale, 0, -0.1, 0.17, 0.11, 0.01, 0.022);
      q.line(near(look, 8, 0.5), 0.02, [0.035, -0.07], [0.035, -0.02]);
    }, null] } })));
  },
  (ride) => { // The hat goes its own way
    const { pen, canyon: { look, foam } } = ride;
    pen.at(-0.14, 0, 1, (p) => drawRaft({ ...ride, pen: p }, 0.56, () => {
      ride.crew(-0.13, -0.03, CHEER, { child: true });
      ride.crew(0.1, -0.03, REACH, { hat: 'none', style: 0 });
    }));
    pen.at(0.42, 0, 0.115, (p) => {
      drawHat(p, 'straw', near(look, 46, 0.8), true);
      drawFoam(p, foam, 0, -0.2, 0.5);
    }, 0.15, false, 0.1);
  },
  (ride) => { // A quiet otter does it best
    const { pen, canyon: { look, foam } } = ride;
    pen.at(0.24, 0.01, 0.36, (p) => drawOtter(p, toned(look, near(look, 26, 0.42), 0.42)), 0, false, 0.035);
    for (const x of [0.02, 0.24, 0.42]) pen.line(foam, 0.014, [x - 0.05, 0.05], [x + 0.05, 0.048]);
    pen.at(-0.3, 0, 1, (p) => drawKayak({ ...ride, pen: p }, 0.42, () => ride.crew(0, -0.03, { ...PULL, mood: 'open' }, { child: true, extra: { held: [null, paddle(ride.trim, 0.5, 0.75)] } })));
  },
  (ride) => { // Logs, a hut and somebody at the steering oar
    const { pen, canyon: { look, wood, line } } = ride;
    pen.line(line, 0.03, [-0.36, -0.2], [-0.5, 0.09]);
    pen.line(light(look, wood, 0.4), 0.017, [-0.36, -0.2], [-0.5, 0.09]);
    ride.crew(-0.27, -0.03, { hip: [0, -0.46], neck: [0.03, -0.77], hands: [[-0.2, -0.56], [-0.24, -0.64]], feet: [[-0.08, 0], [0.1, 0]], arms: [-1, -1] }, {});
    pen.box(light(look, wood, 0.25), -0.15, -0.19, 0.25, 0.17, 0, 0.012);
    pen.box(lerpColor(look.ink, wood, 0.3), -0.08, -0.13, 0.08, 0.11, [0.04, 0.04, 0, 0], 0.01);
    pen.poly(ride.color, [[-0.19, -0.18], [-0.1, -0.31], [0.05, -0.31], [0.14, -0.18]], 0.013);
    pen.box(wood, 0.0, -0.36, 0.035, 0.07, 0, 0.01);
    for (const [x, y, r] of [[-0.005, -0.4, 0.022], [-0.05, -0.44, 0.03], [-0.11, -0.47, 0.036]]) pen.disc(look.pale, x, y, r);
    ride.crew(0.22, -0.03, PULL, { extra: { held: [null, paddle(ride.trim, 0.4, 0.7)] } });
    for (const x of [-0.34, 0.33]) pen.ball(light(look, wood, 0.5), x, 0.005, 0.03, 0.034, 0, 0.011);
    pen.box(light(look, wood, 0.12), -0.34, -0.03, 0.67, 0.068, 0.03, 0.013);
    pen.line(deep(look, wood, 0.2), 0.008, [-0.3, 0.004], [0.29, 0.004]);
    for (const x of [-0.2, 0.18]) pen.line(near(look, 44, 0.8), 0.018, [x, -0.028], [x, 0.036]);
  },
  (ride) => { // A canoe with a dog in front
    const { pen, canyon: { look } } = ride;
    drawKayak(ride, 0.8, () => {
      ride.crew(-0.26, -0.02, PULL, { extra: { held: [null, paddle(ride.trim, 0.4)] } });
      ride.crew(0.02, -0.02, { ...HIGH, mood: 'laugh' }, { extra: { held: [null, paddle(ride.trim, 0.5)] } });
      pen.at(0.27, -0.02, 0.17, (d) => {
        const fur = near(look, 34, 0.7);
        d.blob(fur, [[-0.4, 0], [-0.44, -0.3], [-0.1, -0.62], [0.2, -0.74], [0.3, -0.4], [0.16, 0]]);
        d.ball(fur, 0.22, -0.86, 0.28, 0.24);
        d.ball(light(look, fur, 0.5), 0.44, -0.8, 0.17, 0.12);
        d.disc(look.ink, 0.58, -0.84, 0.055, 0.045);
        d.disc(look.ink, 0.28, -0.92, 0.036);
        d.limb(deep(look, fur, 0.45), [[0.08, -1], [-0.16, -0.9], [-0.3, -0.98]], [0.09, 0.1, 0.05]);
      }, 0, false, 0.06);
    });
  },
  (ride) => { // A tyre is a good armchair
    const { pen, color, trim, canyon: { look } } = ride;
    for (const [x, way] of [[-0.21, false], [0.21, true]] as const) {
      pen.ball(deep(look, color, 0.25), x, -0.055, 0.17, 0.05, 0, 0.013);
      ride.crew(x + (way ? 0.05 : -0.05), -0.07, { ...LAZY, mood: way ? 'laugh' : 'shut' }, { mirror: way, size: 0.92, legs: 'shorts' });
      const ring: Trace = (c) => {
        c.moveTo(x - 0.18, -0.045);
        c.quadraticCurveTo(x, 0.035, x + 0.18, -0.045);
        c.quadraticCurveTo(x + 0.19, 0.055, x, 0.06);
        c.quadraticCurveTo(x - 0.19, 0.055, x - 0.18, -0.045);
      };
      pen.form(way ? trim : color, ring, 0.013);
      pen.clip(ring, () => {
        for (let k = -2; k <= 2; k++) pen.line(way ? color : trim, 0.026, [x + k * 0.08, -0.06], [x + k * 0.08, 0.08]);
      });
    }
  },
];

function drawTree(pen: Pen, kind: number, tone: string, trunk: string) {
  const { look } = pen;
  const lit = light(look, tone, 0.24);
  pen.box(trunk, -0.05, -0.18, 0.1, 0.18, 0, 0.04);
  if (kind === 0) {
    for (const [k, [y, w]] of [[-0.12, 0.34], [-0.4, 0.27], [-0.66, 0.19]].entries()) {
      pen.poly(k % 2 ? lit : tone, [[-w, y], [0, y - 0.46], [w, y]], 0.045);
      pen.facet(deep(look, k % 2 ? lit : tone, 0.2), [0, y - 0.44], [w * 0.92, y - 0.02], [w * 0.2, y - 0.02]);
    }
  } else if (kind === 1) {
    pen.ball(tone, 0, -0.55, 0.36, 0.4, 0, 0.045);
    for (const [x, y] of [[-0.16, -0.68], [0.05, -0.76], [0.18, -0.58], [-0.06, -0.52], [-0.2, -0.42], [0.1, -0.34]]) pen.disc(lit, x, y, 0.055);
  } else {
    pen.form(tone, (c) => {
      c.moveTo(0, -1.08);
      c.bezierCurveTo(0.34, -0.6, 0.3, -0.12, 0, -0.12);
      c.bezierCurveTo(-0.3, -0.12, -0.34, -0.6, 0, -1.08);
    }, 0.045);
    for (const y of [-0.74, -0.52, -0.3]) pen.line(lit, 0.045, [-0.13, y - 0.07], [0, y], [0.13, y - 0.07]);
  }
}

// scheme-mode: semantic — bg tints land and water, foregrounds for rafts, woods and clothes
export const rapidsRaftZigzags: PatternGenerator = {
  name: 'rapids-raft-zigzags',
  displayName: 'Rapids Raft Zigzags',
  description:
    'Rafts and canoes on a river that only knows corners, between patterned woods and striped cliffs. All paddles go left, then right, one crew floats backwards for the view, a bear in a cap takes tickets, a hat goes its own way, and a quiet otter does it best.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const riverWidth = getParam(options, paramDefs, 'riverWidth');
    const rapids = getParam(options, paramDefs, 'rapids');
    const crews = getParam(options, paramDefs, 'crews');
    const place = forkPlaces(rand);
    const crowd = forkPlaces(rand);
    const scene = rolls(place(0), 10);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.47, 108);
    const mirrored = scene[0] < 0.5;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(mirrored ? -unit : unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(scene[1] - 0.5) * LONG * 2, (scene[2] - 0.5) * 0.5];
    ctx.translate(offX, offY);
    const [x0, x1] = [-halfX - offX - 0.1, halfX - offX + 0.1];
    const [y0, y1] = [-halfY - offY, halfY - offY];

    const blue = single ? look.brights[0] : near(look, 205, 0.5);
    const water = toned(look, lerpColor(blue, bg, 0.06), night ? 0.36 : 0.52);
    const colors = look.brights.map((color) => toned(look, single ? color : lerpColor(color, ink, 0.03), night ? 0.6 : 0.54));
    const usable = colors.filter((color) => distinct(water, [color], 95) === color);
    const brights = usable.length > 2 ? usable : [toned(look, colors[0], 0.86), toned(look, colors[colors.length - 1], 0.2), toned(look, colors[0], 0.72)];
    const canyon: Canyon = {
      look,
      line: lerpColor(ink, near(look, 28, 0.3), 0.1),
      water,
      shine: lerpColor(water, pale, night ? 0.22 : 0.3),
      depth: lerpColor(water, ink, 0.2),
      foam: lerpColor(pale, water, 0.06),
      wood: toned(look, near(look, 28, 0.42), 0.42),
      brights,
    };
    const { line, foam } = canyon;
    const meadow = toned(look, lerpColor(near(look, 95, 0.6), bg, 0.25), night ? 0.24 : 0.76);
    const greens = [150, 120, 172].map((hue, i) => toned(look, near(look, hue, 0.4), (night ? 0.42 : 0.34) + i * 0.09));
    const autumns = [38, 16, 48].map((hue, i) => near(look, hue, (night ? 0.52 : 0.6) + i * 0.05));
    const rocks = [near(look, 24, 0.62), near(look, 14, 0.5), near(look, 40, 0.74)].map((color) => lerpColor(color, bg, 0.12));

    const wide = 0.47 * riverWidth;
    const down = wide + 0.47;
    const stride = pick([1, 2, 4, 5, 7], scene[3]);
    const band = (from: number, to: number): Trace => (c) => {
      zigzag(c, x0, x1, from);
      zigzag(c, x0, x1, to, true);
      c.closePath();
    };
    const [from, to] = [Math.floor((y0 - RISE) / down) - 1, Math.ceil(y1 / down)];

    for (let row = from; row <= to; row++) {
      const top = row * down;
      const low = top + wide;
      const [first, last] = [Math.floor(x0 / LONG), Math.floor(x1 / LONG)];
      const bits = place(1, row);
      const [slide] = rolls(bits, 1);

      // Water in bands that all turn together
      pen.form(water, band(top, low + 0.02), 0);
      pen.form(canyon.shine, band(top + wide * 0.3, top + wide * 0.44), 0);
      pen.form(canyon.depth, band(top + wide * 0.66, top + wide * 0.76), 0);
      pen.stroke(canyon.shine, 0.012, (c) => zigzag(c, x0, x1, top + wide * 0.56));
      pen.stroke(canyon.shine, 0.012, (c) => zigzag(c, x0, x1, top + wide * 0.88));
      // The far bank is a striped cliff
      pen.form(rocks[1], band(top - 0.02, top + 0.085), 0.013, line);
      pen.form(rocks[2], band(top + 0.012, top + 0.03), 0);
      pen.form(deep(look, rocks[1], 0.3), band(top + 0.054, top + 0.085), 0);
      pen.stroke(foam, 0.02 + rapids * 0.014, (c) => zigzag(c, x0, x1, top + 0.1));

      // White crests, rocks and the corners where the water hits the land
      for (let i = first - 1; i <= last + 1; i++) {
        const r = rolls(place(2, row, i), 14);
        const up = (i & 1) === 1;
        const turn = up ? -SLOPE : SLOPE;
        for (let k = 0; k < 7; k++) {
          const [t, across, size] = [frac(r[0] + k * 0.382), frac(r[1] + k * 0.618), frac(r[2] + k * 0.27)];
          if (size > rapids * 1.15) continue;
          const x = (i + 0.08 + t * 0.84) * LONG;
          const y = bend(x) + top + wide * (0.3 + across * 0.6);
          const long = 0.07 + frac(size * 7) * 0.07;
          pen.at(x, y, 1, (p) => {
            p.form(foam, (c) => {
              c.moveTo(-long, 0.012);
              c.quadraticCurveTo(-long * 0.2, -0.055, long * 0.9, -0.03);
              c.quadraticCurveTo(long * 0.5, -0.018, long * 0.62, 0.008);
              c.quadraticCurveTo(0, -0.018, -long, 0.012);
            }, 0);
          }, turn);
        }
        const cornerX = (i + 1) * LONG;
        const base = bend(cornerX);
        const cornerY = base + (up ? top + 0.14 : low - 0.045);
        // Waves bend round the corner
        for (let k = 0; k < 2 + Math.round(rapids * 3); k++) {
          const reach = 0.15 - k * 0.02;
          const way = up ? 1 : -1;
          const y = cornerY + way * k * 0.034;
          pen.line(k % 2 ? canyon.shine : foam, 0.014, [cornerX - reach, y + (way * reach * RISE) / LONG], [cornerX, y], [cornerX + reach, y + (way * reach * RISE) / LONG]);
        }
        if (r[3] < 0.35 + rapids * 0.5) {
          const [rx, ry] = [cornerX + (r[4] - 0.5) * 0.1, base + (up ? top + 0.21 : low - 0.1)];
          const s = 0.05 + r[5] * 0.03;
          const stone = lerpColor(ink, pale, night ? 0.5 : 0.42);
          pen.blob(stone, [[rx - s * 1.4, ry + s * 0.3], [rx - s, ry - s * 0.7], [rx + s * 0.1, ry - s * 1.2], [rx + s * 1.1, ry - s * 0.5], [rx + s * 1.4, ry + s * 0.3]], 0.012);
          pen.facet(light(look, stone, 0.4), [rx - s * 0.7, ry - s * 0.5], [rx, ry - s * 0.98], [rx + s * 0.4, ry - s * 0.6], [rx - s * 0.2, ry - s * 0.35]);
          drawFoam(pen, foam, rx, ry + s * 0.35, s * 0.9);
        }
      }

      // Everybody on the water
      for (let i = first - 1; i <= last + 1; i++) {
        const r = rolls(place(3, row, i), 8);
        const serial = i + row * 4;
        if (r[0] > crews) continue;
        const x = (i + 0.5 + (r[1] - 0.5) * 0.12) * LONG;
        const y = bend(x) + top + wide * 0.6;
        if (y > y1 + 0.6 || y < y0 - 0.2) continue;
        const color = nth(brights, serial * 2 + scene[4] * 12 + (r[2] < 0.3 ? 1 : 0));
        const trim = distinct(color, [nth(brights, serial + 1 + scene[4] * 12), pale, ink], 95);
        const jacket = near(look, 28, night ? 0.64 : 0.6);
        pen.at(x, y, 1, (p) => {
          let k = 0;
          const crew: Crew = (px, py, pose, more = {}) => {
            const { mirror = false, size = 1, extra, ...wear } = more;
            const stream = crowd(row, i, k++);
            const [age] = rolls(stream, 1);
            const clothes: Wear = { ...wearOf(look, stream, water, brights), hat: 'helmet', child: age < 0.28, legs: 'trousers', ...wear };
            clothes.hatColor = distinct(clothes.skin, [nth(brights, serial + k), pale], 90);
            if (clothes.child) Object.assign(clothes, { hair: distinct(clothes.skin, [...look.hairs.slice(k % 3), ink], 60), style: clothes.style === 6 ? 0 : clothes.style, build: 1 });
            const own = distinct(clothes.top, [jacket, near(look, 46, 0.78), pale], 80);
            p.at(px, py, 0.27 * size * (clothes.child ? 0.84 : 1), (q) => drawPerson(q, clothes, pose, { chest: vest(own, distinct(own, [pale, ink], 80)), ...extra }), 0, mirror, 0.045);
          };
          p.disc(withAlpha(canyon.depth, 0.85), 0, 0.07, 0.4, 0.028);
          RIDES[wrapIndex(serial * stride + Math.floor(scene[5] * 45), RIDES.length)]({ pen: p, canyon, crew, color, trim });
          for (const [fx, fr] of [[0.4, 0.04], [-0.37, 0.026]]) if (r[3] < 0.3 + rapids) drawFoam(p, foam, fx, 0.065, fr * (0.7 + rapids * 0.5));
        }, (i & 1 ? -SLOPE : SLOPE) * 0.86);
      }

      // The land below the river, up to the next cliff
      const next = top + down;
      pen.form(meadow, band(low, next), 0.013, line);
      pen.stroke(foam, 0.016 + rapids * 0.012, (c) => zigzag(c, x0, x1, low - 0.02));
      const deepLand = next - low;
      const things: [number, () => void][] = [];
      for (let i = first - 1; i <= last + 1; i++) {
        const r = rolls(place(4, row, i), 10);
        const kind = Math.floor(frac(r[0] + slide) * 5);
        const step = 0.163;
        const count = 6;
        const mine: Trace = (c) => {
          const [a, b] = [i * LONG, (i + 1) * LONG];
          c.moveTo(a, bend(a) + low);
          c.lineTo(b, bend(b) + low);
          c.lineTo(b, bend(b) + next);
          c.lineTo(a, bend(a) + next);
          c.closePath();
        };
        if (kind === 0) pen.clip(mine, () => {
          // Bare rock in layers
          for (let k = 0; k < 8; k++) pen.form(rocks[wrapIndex(k * 2 + Math.floor(r[1] * 3), 3)], band(low + 0.015 + (k * deepLand) / 8, low + ((k + 0.72) * deepLand) / 8), 0);
        });
        if (kind === 1) {
          // A meadow with a tent and somebody who waves
          const x = (i + 0.36) * LONG;
          const y = bend(x) + low + deepLand * 0.62;
          things.push([y, () => {
            const color = nth(brights, i + row * 3 + 1);
            pen.poly(color, [[x - 0.13, y], [x - 0.02, y - 0.19], [x + 0.14, y - 0.19], [x + 0.2, y]], 0.013);
            pen.poly(lerpColor(ink, color, 0.3), [[x - 0.13, y], [x - 0.02, y - 0.19], [x + 0.06, y]], 0.01);
            pen.poly(light(look, color, 0.45), [[x - 0.13, y], [x - 0.02, y - 0.19], [x - 0.05, y]], 0.008);
          }]);
          const px = (i + 0.66) * LONG;
          const py = bend(px) + low + deepLand * 0.6;
          things.push([py, () => {
            const wear = { ...wearOf(look, crowd(row, i, 30), meadow, brights) };
            pen.at(px, py, 0.23, (q) => drawPerson(q, wear, { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -1], [0.22, -1.02]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' }), 0, false, 0.045);
          }]);
        }
        for (let j = 0; j < 3; j++) for (let k = 0; k < count; k++) {
          const own = frac(r[3] * 9 + k * 0.618 + j * 0.31);
          const x = (i + (k + 0.5 + (j % 2) * 0.5 - 0.25) / count) * LONG;
          const t = (x / LONG) - i;
          if (kind === 1 && t > 0.14 && t < 0.78) continue;
          if (kind === 0 && (own < 0.72 || j === 1)) continue;
          const y = bend(x) + low + 0.13 + (j * (deepLand - 0.15)) / 2;
          const tones = kind === 3 ? autumns : greens;
          const shape = kind === 3 ? 1 : kind === 4 ? 2 : kind === 0 ? 0 : (k + j) % 4 === 3 ? 1 : 0;
          things.push([y, () => pen.at(x, y, step * (1.12 + own * 0.3), (p) => drawTree(p, shape, tones[(k + j) % 3], canyon.wood), 0, false, 0.045)]);
        }
      }
      things.sort((a, b) => a[0] - b[0]);
      for (const [, draw] of things) draw();
    }
    ctx.restore();
  },
};
