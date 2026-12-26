import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs = [
  { key: 'tentSize', label: 'Tent Size', type: 'slider', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { key: 'nesting', label: 'Nesting', type: 'slider', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
  { key: 'campers', label: 'Campers', type: 'slider', min: 0.35, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.75 }),
] satisfies ParamDef[];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;

/** Left, top, right, bottom */
type Area = readonly [number, number, number, number];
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
  }
  if (hat === 'bobble') {
    pen.form(color, dome(-0.4, -1.7));
    pen.limb(light(look, color, 0.4), [[-1.02, -0.46], [0, -0.62], [1, -0.5]], [0.17, 0.17, 0.17]);
    pen.ball(light(look, color, 0.5), 0, -1.5, 0.3);
  }
  if (hat === 'scout') {
    pen.ball(color, 0, -0.52, 1.7, 0.3, front ? 0 : -0.06);
    pen.form(color, (c) => {
      c.moveTo(-0.8, -0.56);
      c.quadraticCurveTo(-0.8, -1.3, -0.34, -1.52);
      c.quadraticCurveTo(0, -1.3, 0.34, -1.52);
      c.quadraticCurveTo(0.8, -1.3, 0.8, -0.6);
      c.quadraticCurveTo(0, -0.42, -0.8, -0.56);
    });
    pen.line(deep(look, color, 0.5), 0.16, [-0.78, -0.7], [0, -0.58], [0.78, -0.72]);
  }
  if (hat === 'scarf' || hat === 'veil') {
    pen.form(color, (c) => {
      c.moveTo(front ? 1.02 : 0.8, -0.36);
      c.bezierCurveTo(1, -1.5, -0.7, -1.6, -1.12, -0.5);
      c.quadraticCurveTo(-1.34, 0.4, -0.9, front ? 0.3 : 0.95);
      c.quadraticCurveTo(-0.8, 0, front ? -0.72 : -0.5, -0.3);
      c.quadraticCurveTo(0.1, -0.74, front ? 1.02 : 0.8, -0.36);
    });
    if (hat === 'scarf') pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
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

// ── Ornament. Each fills an area and leaves the clipping to the caller. ─────────

/** Ground, main mark, second mark */
type Inks = readonly [string, string, string];

/** Visits a grid that starts at the middle of the area, with every second row moved by half a step when `brick` is set. */
function eachCell([x0, y0, x1, y1]: Area, dx: number, dy: number, brick: boolean, visit: (x: number, y: number, i: number, j: number) => void) {
  const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
  const [cols, rows] = [Math.ceil((x1 - x0) / 2 / dx) + 1, Math.ceil((y1 - y0) / 2 / dy) + 1];
  for (let j = -rows; j <= rows; j++) for (let i = -cols; i <= cols; i++) visit(cx + (i + (brick && j & 1 ? 0.5 : 0)) * dx, cy + j * dy, i, j);
}

/** One band between two zigzag lines */
function zigzagRow(ctx: Ctx, x0: number, x1: number, y: number, step: number, rise: number, thick: number) {
  const from = Math.floor(x0 / step) - 1;
  const to = Math.ceil(x1 / step) + 1;
  for (let i = from; i <= to; i++) ctx.lineTo(i * step, y + (i & 1 ? rise : 0));
  for (let i = to; i >= from; i--) ctx.lineTo(i * step, y + thick + (i & 1 ? rise : 0));
  ctx.closePath();
}

// ── The tent and its rule: in each stand nine, two behind, three in the middle, four in front. ─────────

/** Size of a tent inside a tent */
const RATIO = 0.192;
const NINE: readonly Dot[] = [
  [-0.098, -0.312], [0.098, -0.312],
  [-0.196, -0.17], [0, -0.17], [0.196, -0.17],
  [-0.27, -0.022], [-0.09, -0.022], [0.09, -0.022], [0.27, -0.022],
];

const OUTSIDE: readonly Dot[] = [[-0.5, 0], [-0.46, -0.17], [-0.2, -0.56], [0, -0.9], [0.2, -0.56], [0.46, -0.17], [0.5, 0]];
const OPENING: readonly Dot[] = [[-0.385, 0], [-0.36, -0.15], [-0.16, -0.46], [0, -0.72], [0.16, -0.46], [0.36, -0.15], [0.385, 0]];

const tracePoly = (points: readonly Dot[]): Trace => (c) => {
  for (const point of points) c.lineTo(...point);
  c.closePath();
};

interface Camp {
  look: Look;
  brights: readonly string[];
  /** Lamplight, and the floor in it */
  inside: string;
  floor: string;
  grass: string;
  wood: string;
  rope: string;
  red: string;
  gold: string;
  water: string;
  green: string;
  nesting: number;
}

/** Colours and cloth of one tent, from its number */
function clothOf(camp: Camp, serial: number): Inks {
  const { look, brights } = camp;
  const ground = nth(brights, serial);
  const mark = distinct(ground, [wrapIndex(serial, 3) === 0 ? nth(brights, serial + 2) : look.pale, look.pale, look.ink], 90);
  return [ground, mark, distinct(ground, [nth(brights, serial + 1), camp.gold, look.ink], 80)];
}

/** Ornament of the big tents. It follows the slope of the cloth. */
function drawSkin(pen: Pen, [ground, mark, second]: Inks, kind: number, rich: boolean) {
  const { look } = pen;
  const n = rich ? 9 : 5;
  pen.flat(ground, -0.6, -1, 1.2, 1.1);
  if (kind === 0 || (kind === 3 && !rich)) for (let k = 0; k < n; k++) {
    // Stripes that meet at the top
    const [a, b] = [(-0.62 + (k * 1.24) / n), (-0.62 + ((k + 0.5) * 1.24) / n)];
    pen.facet(mark, [0, -0.96], [a, 0.02], [b, 0.02]);
    if (rich) pen.facet(second, [0, -0.96], [b + 0.022, 0.02], [b + 0.04, 0.02]);
  } else if (kind === 1) for (let k = 0; k < (rich ? 7 : 4); k++) {
    const [y, s] = [-0.02 - k * (rich ? 0.135 : 0.23), rich ? 0.085 : 0.15];
    pen.form(k & 1 ? second : mark, (c) => {
      c.moveTo(-1.2, y);
      zigzagRow(c, -0.6, 0.6, y - s, s, s * 0.7, s * 0.62);
    }, 0);
  } else if (kind === 2) eachCell([-0.55, -0.95, 0.55, 0.05], rich ? 0.12 : 0.2, rich ? 0.075 : 0.125, true, (x, y, i, j) => {
    const r = rich ? 0.06 : 0.1;
    pen.disc(deep(look, ground, 0.35), x, y, r * 1.04);
    pen.disc((i + j) & 1 ? mark : ground, x, y - r * 0.06, r * 0.9);
    if (rich) pen.disc(second, x, y - r * 0.05, r * 0.42);
  });
  else if (kind === 3) eachCell([-0.55, -0.95, 0.55, 0.05], 0.125, 0.115, true, (x, y) => {
    pen.facet(mark, [x, y - 0.1], [x + 0.056, y], [x, y + 0.1], [x - 0.056, y]);
    pen.facet(second, [x, y - 0.05], [x + 0.028, y], [x, y + 0.05], [x - 0.028, y]);
  });
  else for (let k = 0; k < (rich ? 8 : 4); k++) {
    // Broad and narrow bands
    const y = -0.04 - k * (rich ? 0.115 : 0.23);
    pen.flat(k & 1 ? second : mark, -0.6, y - (rich ? 0.055 : 0.1), 1.2, rich ? 0.055 : 0.1);
    if (rich) for (let i = -5; i <= 5; i++) pen.disc(k & 1 ? mark : second, i * 0.1 + (k & 1) * 0.05, y + 0.03, 0.014);
  }
}

/**
 * A tent one unit wide on y = 0, with everything in it.
 * `rain` tells that it rains between the tents inside.
 */
function drawTent(pen: Pen, camp: Camp, serial: number, level: number, guests?: (pen: Pen) => void) {
  const { look, inside, floor, wood, rope, nesting } = camp;
  const inks = clothOf(camp, serial);
  const [ground, mark, second] = inks;
  const { pixel } = pen;
  const open = level === 0 || frac(serial * 0.618 + 0.31) < nesting;
  const rim = level === 0 ? 0.009 : level === 1 ? 0.02 : 0.035;
  const outside = tracePoly(OUTSIDE);
  // Ropes and pegs
  if (level < 2) for (const s of [-1, 1]) {
    pen.line(rope, level ? 0.016 : 0.007, [s * 0.45, -0.18], [s * (level ? 0.56 : 0.62), 0.01]);
    if (!level) {
      pen.line(rope, 0.007, [s * 0.2, -0.56], [s * 0.7, -0.03]);
      for (const [x, y] of [[0.62, 0.01], [0.7, -0.03]]) pen.line(wood, 0.016, [s * (x - 0.012), y - 0.03], [s * (x + 0.012), y + 0.022]);
    }
  }
  if (level < 2) for (const s of [-1, 1]) pen.line(wood, level ? 0.03 : 0.018, [0, -0.86], [s * 0.05, -0.98]);
  pen.form(ground, outside, rim);
  if (level < 2) pen.clip(outside, () => {
    drawSkin(pen, inks, wrapIndex(Math.floor(serial * 1.7), 5), level === 0);
    // The side that turns away
    pen.facet(withAlpha(look.ink, 0.16), [0, -0.92], [0.2, -0.56], [0.48, -0.17], [0.52, 0.02], [0.385, 0.02], [0.36, -0.15], [0.16, -0.46], [0, -0.72]);
  });
  else for (const s of [-1, 1]) pen.facet(mark, [0, -0.9], [s * 0.3, -0.4], [s * 0.42, 0], [s * 0.34, 0]);
  if (!open) {
    pen.form(light(look, ground, 0.3), tracePoly(OPENING), rim);
    pen.line(deep(look, ground, 0.5), level ? 0.03 : 0.012, [0, -0.7], [0, -0.02]);
    for (let k = 0; k < 3; k++) pen.disc(second, 0.04, -0.16 - k * 0.15, level ? 0.026 : 0.016);
    return;
  }
  pen.form(inside, tracePoly(OPENING), rim);
  // The floor, and a wedge of light on it
  pen.facet(floor, [-0.38, 0], [-0.36, -0.15], [-0.262, -0.3], [0.262, -0.3], [0.36, -0.15], [0.38, 0]);
  if (level < 2) pen.facet(lerpColor(floor, look.pale, 0.45), [-0.1, -0.3], [0.1, -0.3], [0.27, 0], [-0.27, 0]);

  // The lamp
  if (pixel > 14) {
    pen.line(look.ink, level ? 0.018 : 0.006, [0, -0.72], [0, -0.63]);
    if (level < 2) {
      pen.box(camp.red, -0.034, -0.635, 0.068, 0.022, 0.008, rim);
      pen.box(look.pale, -0.027, -0.613, 0.054, 0.062, 0.016, rim);
      pen.disc(camp.gold, 0, -0.582, 0.015, 0.021);
      pen.box(camp.red, -0.034, -0.551, 0.068, 0.016, 0.006, rim);
    } else pen.disc(camp.red, 0, -0.58, 0.05);
  }

  // Nine more
  const next = pixel * RATIO;
  if (next > 13) for (const [i, [x, y]] of NINE.entries()) {
    pen.at(x, y, RATIO, (p) => drawTent(p, camp, serial * 3 + i * 2 + 1 + (i > 4 ? 1 : 0), level + 1));
    if (i === 4 || i === 8) {
      if (i === 8 && level === 0) guests?.(pen);
    }
  } else if (next > 1.6) {
    // The small ones are only a cloth and a bright door
    const [cloth, dots] = [nth(camp.brights, serial + 1), nth(camp.brights, serial + 2)];
    for (const [x, y] of NINE) {
      pen.facet(cloth, [x - 0.092, y], [x - 0.085, y - 0.04], [x, y - 0.172], [x + 0.085, y - 0.04], [x + 0.092, y]);
      pen.facet(inside, [x - 0.05, y], [x, y - 0.115], [x + 0.05, y]);
      // One step further: four dots stand for nine tents
      if (next > 5) for (const k of [-0.026, 0, 0.026]) pen.disc(dots, x + k, y - 0.012, 0.0105, 0.017);
    }
  }
  if (level === 1) {
    // It rains in the third layer
    if (pixel > 60) {
      const wet = lerpColor(camp.water, look.ink, 0.3);
      pen.stroke(wet, 0.02, (c) => {
        for (let k = 0; k < 10; k++) {
          const [x, y] = [-0.27 + k * 0.06, -0.42 + frac(k * 0.618 + serial * 0.3) * 0.36];
          const room = 0.34 * (1 - Math.max(0, -y - 0.12) / 0.62);
          if (Math.abs(x) > room) continue;
          c.moveTo(x + 0.008, y - 0.034);
          c.lineTo(x - 0.008, y + 0.026);
        }
      });
      pen.form(look.pale, (c) => {
        for (const [x, y, r] of [[-0.085, -0.475, 0.04], [-0.03, -0.505, 0.052], [0.04, -0.5, 0.048], [0.09, -0.472, 0.036], [0, -0.47, 0.042]]) {
          c.moveTo(x + r, y);
          c.arc(x, y, r, 0, TAU);
        }
      }, 0.014);
    }
  }
  // Curtains, tied back
  if (level < 2) for (const s of [-1, 1]) {
    pen.form(level ? mark : light(look, ground, 0.35), (c) => {
      c.moveTo(0, -0.725);
      c.quadraticCurveTo(s * 0.13, -0.42, s * 0.31, -0.2);
      c.quadraticCurveTo(s * 0.3, -0.1, s * 0.335, 0);
      c.lineTo(s * 0.4, 0);
      c.lineTo(s * 0.372, -0.155);
      c.lineTo(s * 0.165, -0.47);
      c.closePath();
    }, rim);
    pen.line(second, level ? 0.03 : 0.016, [s * 0.3, -0.198], [s * 0.38, -0.176]);
  }
  if (level === 0) {
    // Scallops along the eaves, and the seam
    for (const s of [-1, 1]) for (let k = 0; k < 9; k++) {
      const [x, y] = between([s * 0.455, -0.175], [s * 0.02, -0.865], k / 9);
      pen.ball(k & 1 ? mark : second, x + s * 0.004, y + 0.012, 0.026, 0.026, 0, 0.007);
    }
    pen.ball(second, 0, -0.985, 0.022, 0.022, 0, 0.008);
  }
}

// ── Tents from other sides ─────────

/** Seen from the side, with somebody's shadow on the cloth */
function drawSideTent(pen: Pen, camp: Camp, serial: number, kind: number) {
  const { look, rope, wood } = camp;
  const inks = clothOf(camp, serial);
  const [ground, mark, second] = inks;
  if (kind === 0) {
    for (const s of [-1, 1]) pen.line(rope, 0.012, [s * 0.4, -0.6], [s * 0.72, 0.02]);
    const roof: Trace = tracePoly([[-0.4, -0.64], [0.4, -0.64], [0.56, -0.14], [-0.56, -0.14]]);
    pen.box(deep(look, ground, 0.25), -0.52, -0.16, 1.04, 0.16, 0, 0.014);
    pen.form(ground, roof, 0.014);
    pen.clip(roof, () => {
      for (let k = 0; k < 7; k++) pen.facet(k & 1 ? mark : ground, [-0.4 + k * 0.115, -0.66], [-0.285 + k * 0.115, -0.66], [-0.4 + k * 0.16, -0.12], [-0.56 + k * 0.16, -0.12]);
      // The shadow of a rabbit made with two hands
      const dark = withAlpha(look.ink, 0.5);
      pen.form(dark, (c) => {
        c.ellipse(0.02, -0.3, 0.085, 0.1, 0, 0, TAU);
        c.moveTo(0.02, -0.4);
        c.ellipse(-0.03, -0.46, 0.028, 0.09, -0.2, 0, TAU);
        c.moveTo(0.1, -0.4);
        c.ellipse(0.075, -0.46, 0.028, 0.09, 0.25, 0, TAU);
      }, 0);
      pen.disc(light(look, ground, 0.4), 0.05, -0.32, 0.013);
    });
    for (let k = 0; k < 11; k++) pen.ball(k & 1 ? second : mark, -0.51 + k * 0.102, -0.135, 0.05, 0.036, 0, 0.01);
    for (const x of [-0.4, 0.4]) pen.line(wood, 0.024, [x, -0.62], [x, -0.72]);
  } else if (kind === 1) {
    // A round tent with a window
    const dome: Trace = (c) => {
      c.moveTo(-0.52, 0);
      c.bezierCurveTo(-0.5, -0.8, 0.5, -0.8, 0.52, 0);
      c.closePath();
    };
    pen.form(ground, dome, 0.014);
    pen.clip(dome, () => {
      for (const s of [-1, 1]) for (const k of [0, 1]) pen.form(k ? ground : mark, (c) => {
        c.moveTo(0, -0.62);
        c.bezierCurveTo(s * (0.34 - k * 0.12), -0.6, s * (0.44 - k * 0.14), -0.3, s * (0.42 - k * 0.12), 0.02);
        c.lineTo(-s * 0.01, 0.02);
        c.lineTo(-s * 0.01, -0.62);
        c.closePath();
      }, 0);
      pen.flat(second, -0.6, -0.055, 1.2, 0.06);
    });
    pen.ball(camp.inside, 0, -0.32, 0.135, 0.12, 0, 0.016);
    for (const [x, y] of [[-0.05, -0.3], [0.055, -0.29]]) {
      pen.ball(nth(look.skins, serial + (x > 0 ? 1 : 0)), x, y, 0.05, 0.056, 0, 0.012);
      pen.form(nth(look.hairs, serial + (x > 0 ? 2 : 0)), (c) => {
        c.arc(x, y - 0.008, 0.052, Math.PI, TAU);
        c.quadraticCurveTo(x, y - 0.042, x - 0.052, y - 0.008);
      }, 0);
      for (const e of [-0.017, 0.017]) pen.disc(look.ink, x + e, y + 0.004, 0.007);
    }
    pen.line(second, 0.02, [-0.135, -0.21], [0.135, -0.21]);
  } else {
    // From behind: laced up, with patches
    pen.at(0, 0, 0.76, (p) => {
      for (const s of [-1, 1]) p.line(rope, 0.014, [s * 0.3, -0.42], [s * 0.72, 0.02]);
      for (const s of [-1, 1]) p.line(wood, 0.03, [0, -0.86], [s * 0.05, -0.98]);
      const outside = tracePoly(OUTSIDE);
      p.form(ground, outside, 0.018);
      p.clip(outside, () => {
        for (let k = 0; k < 6; k++) p.facet(mark, [0, -0.96], [-0.62 + k * 0.207, 0.02], [-0.52 + k * 0.207, 0.02]);
      });
      p.line(deep(look, ground, 0.65), 0.014, [0, -0.86], [0, -0.06]);
      for (let k = 0; k < 8; k++) p.line(look.pale, 0.016, [-0.03, -0.7 + k * 0.082], [0.03, -0.66 + k * 0.082]);
      for (const [x, y, t] of [[-0.24, -0.2, 0.2], [0.2, -0.36, -0.3], [0.28, -0.12, 0.1]]) p.at(x, y, 0.13, (q) => {
        q.box(second, -0.5, -0.5, 1, 1, 0.08, 0.1);
        for (const k of [-0.25, 0.1, 0.4]) q.line(look.pale, 0.08, [k, -0.56], [k, -0.36]);
      }, t);
    });
  }
}

/** A fir with a bold pattern, one unit tall */
function drawFir(pen: Pen, camp: Camp, tone: number) {
  const { look, wood, green } = camp;
  const color = toned(look, green, 0.24 + tone * 0.16);
  pen.box(wood, -0.035, -0.12, 0.07, 0.13, 0, 0.012);
  for (let k = 0; k < 4; k++) {
    const [y, w] = [-0.1 - k * 0.2, 0.27 - k * 0.055];
    const tier: Trace = (c) => {
      c.moveTo(0, y - 0.34);
      c.quadraticCurveTo(w * 0.35, y - 0.12, w, y);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(w * (0.75 - i * 0.5), y + 0.05, w * (0.5 - i * 0.5), y);
      c.quadraticCurveTo(-w * 0.35, y - 0.12, 0, y - 0.34);
    };
    pen.form(k & 1 ? light(look, color, 0.12) : color, tier, 0.012);
    for (const i of [-0.5, 0, 0.5]) pen.line(light(look, color, 0.34), 0.014, [i * w * 0.7, y - 0.1 + Math.abs(i) * 0.05], [i * w * 0.95, y - 0.04]);
  }
}

// ── Campers ─────────

const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.13, -0.48], [0.13, -0.48]], feet: [[-0.06, 0], [0.06, 0]], face: 0 };
const WAVE: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.5], [0.24, -1.02]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'laugh' };
const COUNT: Pose = { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.17, -0.54], [0.36, -0.74]], feet: [[-0.08, 0], [0.08, 0]], mood: 'open' };
const WALK: Pose = { hip: [0, -0.46], neck: [0.05, -0.77], hands: [[0.2, -0.55], [-0.13, -0.52]], feet: [[0.17, -0.01], [-0.18, -0.02]] };
const SIT: Pose = { hip: [0, -0.16], neck: [0.02, -0.48], hands: [[0.24, -0.34], [0.22, -0.28]], feet: [[0.26, 0], [0.18, 0]], legs: [-1, -1] };
const PRONE: Pose = { hip: [-0.28, -0.08], neck: [0.02, -0.2], hands: [[0.2, -0.03], [0.26, -0.22]], feet: [[-0.62, -0.04], [-0.52, -0.34]], legs: [1, -1], nod: -0.6, mood: 'open' };
const HEADSTAND: Pose = { hip: [0, -0.62], neck: [0, -0.3], hands: [[-0.17, -0.02], [0.17, -0.02]], feet: [[-0.09, -1.04], [0.12, -1.02]], face: 0, arms: [-1, 1], mood: 'laugh' };

type Who = Partial<Wear> & { size?: number; mirror?: boolean; extra?: Extras };

interface Stage {
  pen: Pen;
  camp: Camp;
  own: readonly number[];
  /** Leaves somebody out when there are few campers */
  who: (x: number, y: number, pose: Pose, more?: Who) => void;
}

function drawDog(pen: Pen, camp: Camp, coat: string) {
  const { look } = camp;
  pen.limb(coat, [[-0.4, -0.12], [-0.62, -0.08], [-0.5, -0.02]], [0.07, 0.05, 0.03]);
  pen.blob(coat, [[-0.5, -0.02], [-0.44, -0.3], [-0.1, -0.38], [0.3, -0.28], [0.42, -0.02]]);
  pen.limb(coat, [[0.3, -0.2], [0.52, -0.09]], [0.16, 0.08]);
  pen.limb(deep(look, coat, 0.4), [[0.24, -0.3], [0.18, -0.08]], [0.05, 0.07]);
  pen.disc(look.ink, 0.6, -0.1, 0.035);
  pen.arc(look.ink, 0.025, 0.4, -0.19, 0.04, 0.2, Math.PI - 0.2);
}

const SCENES: readonly ((stage: Stage) => void)[] = [
  // The leader comes to another number every time
  ({ pen, camp, who, own }) => {
    const { look } = camp;
    who(-0.44, 0.02, COUNT, {
      hat: 'scout',
      hatColor: camp.wood,
      legs: 'shorts',
      child: false,
      size: 1.14,
      extra: {
        held: [(p) => {
          p.box(look.pale, -0.02, -0.14, 0.17, 0.2, 0.02, 0.02);
          for (const k of [0, 1, 2, 3]) p.line(look.ink, 0.014, [0.02 + k * 0.03, -0.1], [0.02 + k * 0.03, -0.02]);
          p.line(camp.red, 0.016, [0.005, -0.03], [0.13, -0.09]);
        }, null],
        chest: (p) => p.facet(camp.red, [-0.07, 0.03], [0.07, 0.03], [0.02, 0.16]),
      },
    });
    const poses = [STAND, WAVE, HEADSTAND, STAND, { ...WAVE, hands: [[-0.24, -1.02], [0.15, -0.5]] as [Dot, Dot] }];
    for (let k = 0; k < 5; k++) who(-0.17 + k * 0.145, 0.01 + (k & 1) * 0.045, nth(poses, k + own[0] * 5), { child: true, size: 1.02, hat: nth(['scout', 'cap', 'none', 'bobble', 'none'], k + own[1] * 5) });
  },
  // Soup on the fire
  ({ pen, camp, who }) => {
    const { look } = camp;
    for (const [x0, x1] of [[-0.1, 0.1], [0.1, -0.1]]) pen.limb(camp.wood, [[x0, 0.03], [x1, -0.02]], [0.018, 0.018], 0.008);
    pen.form(camp.red, (c) => traceSmooth(c, [[-0.075, 0], [-0.08, -0.07], [-0.035, -0.05], [-0.01, -0.13], [0.035, -0.06], [0.075, -0.08], [0.075, 0]]), 0.008);
    pen.blob(camp.gold, [[-0.04, 0], [-0.035, -0.035], [0, -0.075], [0.035, -0.035], [0.04, 0]], 0);
    for (const s of [-1, 1]) pen.line(camp.wood, 0.012, [s * 0.15, 0.03], [s * 0.02, -0.29]);
    pen.line(look.ink, 0.006, [0, -0.27], [0, -0.2]);
    pen.form(lerpColor(look.ink, look.pale, 0.2), (c) => {
      c.moveTo(-0.062, -0.2);
      c.lineTo(0.062, -0.2);
      c.quadraticCurveTo(0.066, -0.12, 0, -0.115);
      c.quadraticCurveTo(-0.066, -0.12, -0.062, -0.2);
    }, 0.008);
    for (const [k, x] of [-0.02, 0.02].entries()) pen.curve(look.pale, 0.009, [[x, -0.22], [x + 0.014, -0.25], [x - 0.008, -0.28], [x + 0.008, -0.31 - k * 0.02]]);
    for (const x of [-0.33, 0.33]) pen.limb(camp.wood, [[x - 0.09, 0.02], [x + 0.09, 0.02]], [0.03, 0.03], 0.009);
    // One plays, one stirs, one waits with a bowl
    who(-0.34, 0.03, { ...SIT, hands: [[0.27, -0.42], [0.06, -0.26]], mood: 'laugh' }, {
      hat: 'cap',
      extra: { chest: (p) => {
        p.limb(camp.wood, [[0.02, 0.22], [0.28, 0.06]], [0.018, 0.014], 0.012);
        p.ball(camp.gold, -0.01, 0.23, 0.075, 0.062, -0.5, 0.016);
        p.ball(camp.gold, 0.055, 0.19, 0.052, 0.046, -0.5, 0.016);
        p.disc(look.ink, 0.03, 0.205, 0.018);
      } },
    });
    who(0.34, 0.03, { ...SIT, hands: [[0.22, -0.36], [0.19, -0.3]] }, { mirror: true, child: true, extra: { held: [null, (p) => p.form(look.pale, (c) => {
      c.arc(0.03, 0, 0.07, 0, Math.PI);
      c.closePath();
    }, 0.02)] } });
    who(0.2, -0.02, { ...COUNT, hands: [[0.12, -0.52], [0.34, -0.66]], mood: 'smile' }, {
      mirror: true,
      hat: 'scarf',
      child: false,
      extra: { held: [null, (p) => p.line(camp.wood, 0.024, [-0.08, -0.12], [0.18, 0.2])] },
    });
    who(-0.56, 0.05, WAVE, { child: true });
  },
  // A tent for a flea
  ({ pen, camp, who }) => {
    const { look } = camp;
    pen.blob(light(look, camp.grass, 0.35), [[-0.02, 0.07], [0.02, 0.02], [0.2, 0.01], [0.32, 0.03], [0.3, 0.075], [0.14, 0.09]], 0.006);
    who(-0.06, 0.05, PRONE, {
      child: true,
      size: 1.3,
      hat: 'none',
      extra: { held: [null, (p) => {
        p.line(camp.wood, 0.03, [0, 0], [0.07, -0.05]);
        p.ball(withAlpha(look.pale, 0.35), 0.15, -0.1, 0.09, 0.09, 0, 0.03);
      }] },
    });
    pen.at(0.2, 0.055, 0.13, (p) => drawTent(p, camp, 5, 1));
    pen.at(0.285, 0.05, 0.02, (p) => {
      p.ball(look.ink, 0, -0.4, 0.42, 0.34, 0, 0);
      for (const k of [-0.3, 0, 0.3]) p.line(look.ink, 0.12, [k, -0.2], [k * 1.6, 0.2]);
      p.ball(camp.red, 0.36, -0.72, 0.22, 0.12, 0, 0);
    });
    who(0.46, 0.04, { ...STAND, hands: [[-0.14, -0.5], [0.09, -0.86]], mood: 'puff' }, {
      child: false,
      style: 6,
      extra: { held: [(p) => p.box(camp.water, -0.05, -0.02, 0.1, 0.11, 0.02, 0.02), (p) => p.line(look.pale, 0.026, [0.06, 0.05], [-0.07, -0.03])] },
    });
    pen.at(-0.5, 0.05, 0.2, (p) => drawDog(p, camp, near(look, 30, 0.6)), 0, false, 0.035);
  },
  // Pegs, and a sleeping bag that walks
  ({ pen, camp, who, own }) => {
    const { look } = camp;
    pen.line(camp.wood, 0.02, [-0.3, 0], [-0.28, 0.06]);
    pen.curve(camp.rope, 0.008, [[-0.3, 0.005], [-0.16, -0.12], [-0.1, -0.3]]);
    who(-0.46, 0.05, { hip: [0, -0.38], neck: [0.13, -0.64], hands: [[0.3, -0.32], [0.22, -0.92]], feet: [[-0.16, 0], [0.16, 0]], nod: 0.3, mood: 'puff' }, {
      child: false,
      extra: { held: [null, (p) => {
        p.line(camp.wood, 0.03, [-0.02, 0.06], [0.03, -0.17]);
        p.box(lerpColor(look.ink, look.pale, 0.3), -0.06, -0.23, 0.18, 0.09, 0.02, 0.02);
      }] },
    });
    const bag = nth(camp.brights, own[2] * 7);
    who(0.02, 0.03, { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[-0.05, -0.5], [0.05, -0.5]], face: 0, mood: 'laugh' }, { child: true, size: 1.2, hat: 'bobble' });
    pen.at(0.02, 0.045, 0.27, (p) => {
      p.limb(bag, [[0, -0.62], [0.02, -0.38], [-0.02, -0.12]], [0.115, 0.13, 0.115], 0.03);
      for (const y of [-0.55, -0.4, -0.25, -0.1]) p.curve(distinct(bag, [look.pale, look.ink], 80), 0.022, [[-0.11, y], [0, y + 0.03], [0.12, y]]);
    });
    for (const x of [-0.055, 0.095]) pen.curve(look.pale, 0.007, [[x - 0.012, 0.055], [x, 0.045], [x + 0.012, 0.055]]);
    who(0.32, 0.04, WALK, { child: false, mirror: true, extra: { back: (p) => {
      p.limb(camp.red, [[-0.12, 0.03], [-0.13, 0.26]], [0.075, 0.085], 0.02);
      p.limb(camp.gold, [[-0.2, -0.05], [-0.05, -0.05]], [0.045, 0.045], 0.02);
    } } });
    who(0.54, 0.05, STAND, { child: true });
  },
  // An old one in a chair, and a cat
  ({ pen, camp, who }) => {
    const { look } = camp;
    for (const [a, b] of [[[-0.48, 0.05], [-0.33, -0.09]], [[-0.34, 0.05], [-0.5, -0.09]]] as const) pen.line(camp.wood, 0.013, a, b);
    pen.poly(camp.red, [[-0.53, -0.22], [-0.49, -0.22], [-0.46, -0.075], [-0.31, -0.085], [-0.31, -0.06], [-0.5, -0.045]], 0.008);
    who(-0.41, 0.02, { hip: [0, -0.38], neck: [-0.08, -0.68], hands: [[0.2, -0.52], [0.18, -0.5]], feet: [[0.27, 0.06], [0.22, 0.08]], legs: [-1, -1], mood: 'shut' }, {
      child: false,
      style: 2,
      hair: lerpColor(look.ink, look.pale, 0.8),
      hat: 'none',
      extra: { held: [null, (p) => p.box(look.pale, -0.01, -0.07, 0.09, 0.09, 0.02, 0.02)] },
    });
    pen.at(-0.17, 0.06, 0.17, (p) => {
      const coat = near(look, 28, 0.56);
      p.limb(coat, [[-0.3, -0.08], [-0.55, -0.2], [-0.5, -0.5]], [0.07, 0.06, 0.05]);
      p.blob(coat, [[-0.34, 0], [-0.3, -0.42], [0, -0.66], [0.2, -0.5], [0.24, 0]]);
      p.poly(coat, [[-0.02, -0.78], [0, -1.02], [0.12, -0.9], [0.26, -0.9], [0.38, -1.02], [0.38, -0.76]]);
      p.ball(coat, 0.18, -0.72, 0.22, 0.19);
      for (const x of [0.13, 0.28]) p.arc(look.ink, 0.035, x, -0.73, 0.045, 0.1, Math.PI - 0.1);
      for (const y of [-0.5, -0.34]) p.line(deep(look, coat, 0.35), 0.05, [-0.26, y], [-0.1, y - 0.04]);
    }, 0, false, 0.05);
    // Two carry a rolled tent
    who(0.1, 0.03, { ...WALK, hands: [[0.12, -0.98], [-0.02, -0.98]], arms: [1, 1] }, { child: false, hat: 'cap' });
    who(0.52, 0.03, { ...WALK, hands: [[0.12, -1.18], [-0.02, -1.18]], arms: [1, 1] }, { child: true });
    pen.limb(camp.water, [[-0.02, -0.268], [0.32, -0.262], [0.66, -0.256]], [0.034, 0.038, 0.034], 0.009);
    for (const x of [0.13, 0.5]) pen.line(camp.gold, 0.013, [x, -0.302], [x, -0.226]);
  },
];

export const nestedTentCamp: PatternGenerator = {
  name: 'nested-tent-camp',
  displayName: 'Nested Tent Camp',
  description:
    'In every big tent stand nine tents, and in each of them nine more, down to a tent for a flea. A lamp hangs in all of them, it rains in the third layer, and a scout leader counts the children and never gets the same number twice.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tentSize = getParam(options, paramDefs, 'tentSize');
    const nesting = getParam(options, paramDefs, 'nesting');
    const campers = getParam(options, paramDefs, 'campers');
    const place = forkPlaces(rand);
    const crowd = forkPlaces(rand);
    const scene = rolls(place(0), 8);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.74 * tentSize, 190);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.006);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const grass = toned(look, lerpColor(single ? look.brights[0] : near(look, 150, 0.4), ink, 0.1), night ? 0.24 : 0.4);
    const inside = lerpColor(near(look, 46, 0.84), pale, single ? 0.8 : 0.35);
    const colors = look.brights.map((color) => toned(look, single ? color : lerpColor(color, ink, 0.03), night ? 0.54 : 0.46));
    const usable = colors.filter((color) => distinct(inside, [color], 85) === color);
    const camp: Camp = {
      look,
      brights: usable.length > 2 ? usable : [toned(look, colors[0], 0.3), toned(look, colors[colors.length - 1], 0.56), toned(look, colors[0], 0.14)],
      inside,
      floor: lerpColor(inside, near(look, 30, 0.5), 0.34),
      grass,
      wood: near(look, 26, night ? 0.42 : 0.34),
      rope: lerpColor(pale, grass, 0.12),
      red: near(look, 6, 0.48),
      gold: near(look, 45, 0.78),
      water: near(look, 210, 0.5),
      green: near(look, 140, 0.44),
      nesting,
    };

    // ── Grass, mown in broad bands ─────────
    pen.flat(grass, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let j = Math.floor(-halfY / 0.2) - 1; j * 0.2 < halfY; j++) {
      if (j & 1) pen.flat(lerpColor(grass, pale, 0.06), -halfX - 0.1, j * 0.2, halfX * 2 + 0.2, 0.2);
      for (let i = Math.floor(-halfX / 0.17) - 1; i * 0.17 < halfX + 0.1; i++) {
        const [a, b, kind] = rolls(place(3, i, j), 3);
        const [x, y] = [(i + a) * 0.17, (j + b) * 0.2];
        pen.stroke(lerpColor(grass, kind < 0.6 ? pale : ink, 0.24), 0.006, (c) => {
          for (const k of [-1, 0, 1]) {
            c.moveTo(x + k * 0.006, y);
            c.lineTo(x + k * 0.015, y - 0.024 + Math.abs(k) * 0.006);
          }
        });
        if (kind > 0.86) for (const k of [0, 1]) {
          pen.disc(k ? camp.gold : pale, x + 0.04 + k * 0.03, y + k * 0.012, 0.0085);
        }
      }
    }

    const [dx, dy] = [1.5, 1.06];
    const [offX, offY] = [(scene[0] - 0.5) * dx, 0.3 + (scene[1] - 0.5) * 0.36];
    const [rowFrom, rowTo] = [Math.floor((-halfY - offY - 0.45) / dy), Math.ceil((halfY - offY + 1.05) / dy)];
    const [colFrom, colTo] = [Math.floor((-halfX - offX - 0.8) / dx) - 1, Math.ceil((halfX - offX + 0.8) / dx) + 1];
    for (let row = rowFrom; row <= rowTo; row++) {
      const spots = Array.from({ length: colTo - colFrom + 1 }, (_, k) => {
        const col = colFrom + k;
        const own = rolls(place(1, row, col), 12);
        return { col, own, x: offX + (col + (row & 1) * 0.5) * dx + (own[0] - 0.5) * 0.08, y: offY + row * dy + (own[1] - 0.5) * 0.06 };
      }).filter(({ x }) => Math.abs(x) < halfX + 1.35);
      // The edge of the wood
      for (const { x, y, own } of spots) for (const [k, [ax, ay, size]] of [[-0.3, -0.24, 0.48], [0.32, -0.26, 0.5], [0.02, -0.2, 0.56], [-0.17, -0.14, 0.46], [0.2, -0.13, 0.43]].entries()) {
        if (frac(own[9] * 9 + k * 0.618) < 0.86) pen.at(x + dx / 2 + ax + (frac(own[10] * 7 + k * 0.38) - 0.5) * 0.1, y + ay, size, (p) => drawFir(p, camp, frac(own[11] * 5 + k * 0.45)));
      }
      // Tents from other sides stand in the gaps, a little further back
      for (const { x, y, col, own } of spots) pen.at(x + dx / 2, y - 0.05, 0.56 + own[2] * 0.06, (p) => drawSideTent(p, camp, col * 2 + row * 3 + Math.floor(scene[2] * 9), wrapIndex(col + row * 2 + Math.floor(scene[3] * 3), 3)), 0, own[3] < 0.5, 0.012);
      for (const { x, y, col, own } of spots) {
        const people = (p: Pen, tall: number, from: number): Stage['who'] => {
          let k = from;
          return (px, py, pose, more = {}) => {
            const { mirror = false, size = 1, extra, ...wear } = more;
            const stream = crowd(row, col, k++);
            const [hat, age, here] = rolls(stream, 3);
            if (here > campers + 0.05 && k > from + 1) return;
            const clothes = { ...wearOf(look, stream, from ? inside : grass, colors), hat: hat < 0.2 ? 'cap' as const : hat < 0.36 ? 'bobble' as const : hat < 0.5 ? 'scout' as const : 'none' as const, child: age < 0.4, ...wear };
            if (clothes.hat === 'scout') clothes.hatColor = near(look, 34, 0.5);
            if (clothes.child) Object.assign(clothes, { hair: distinct(clothes.skin, [...look.hairs.slice(k % 3), ink], 60), style: clothes.style === 6 ? 0 : clothes.style, build: 1 });
            const high = tall * size * (clothes.child ? 0.78 : 1);
            p.at(px, py, high, (q) => drawPerson(q, clothes, pose, extra), 0, mirror, 0.045);
          };
        };
        pen.at(x, y, 1, (p) => drawTent(p, camp, col * 2 + row * 5 + Math.floor(scene[4] * 30), 0, (inner) => {
          const who = people(inner, 0.092, 20);
          who(-0.18, 0.004, COUNT, { hat: 'scout', child: false, size: 1.08 });
          who(0.005, 0.004, nth([WAVE, HEADSTAND, STAND], own[5] * 3), { child: true });
          who(0.18, 0.004, nth([STAND, WALK, WAVE], own[6] * 3), {});
          who(0.225, 0.006, { ...COUNT, mood: 'smile' }, { mirror: true, child: true });
          who(-0.335, 0.006, STAND, { child: true });
        }), 0, false, 0.009);
        const act = nth(SCENES, col * 2 + row * 3 + scene[5] * 20);
        pen.at(x + (own[7] - 0.5) * 0.12, y + 0.2, 1, (p) => act({ pen: p, camp, own: own.slice(8), who: people(p, 0.25, 0) }), 0, own[8] < 0.4);
      }
    }
    ctx.restore();
  },
};
