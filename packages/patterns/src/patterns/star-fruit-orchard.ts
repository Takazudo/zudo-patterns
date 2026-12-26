import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs = [
  { key: 'fruitSize', label: 'Fruit Size', type: 'slider', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { key: 'slices', label: 'Slices', type: 'slider', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { key: 'orchard', label: 'Orchard', type: 'slider', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Fruit ─────────

interface Fruit {
  skin: string;
  flesh: string;
  /** Lines and pockets in the flesh */
  vein: string;
  pip: string;
}

interface Grove {
  look: Look;
  leaves: readonly string[];
  fruits: readonly Fruit[];
  brights: readonly string[];
  wood: string;
  red: string;
  gold: string;
  blue: string;
  grass: string;
}

/** The outline of a cut: five round lobes */
const lobes = (size: number, slim = 0): Dot[] => Array.from({ length: 5 }, (_, k): Dot[] => {
  const a = (k * TAU) / 5 - Math.PI / 2;
  return [polar(size * (0.47 - slim), a - TAU / 10), polar(size * 0.8, a - 0.21), polar(size, a - 0.07), polar(size, a + 0.07), polar(size * 0.8, a + 0.21)];
}).flat();

/** A cut of the fruit with a radius of one */
function drawSlice(pen: Pen, { skin, flesh, vein, pip }: Fruit) {
  const { look, pixel } = pen;
  const rim = Math.max(0.07, 1.3 / pixel);
  pen.blob(skin, lobes(1), rim);
  pen.blob(lerpColor(flesh, look.pale, 0.45), lobes(0.86, 0.02), 0);
  pen.blob(flesh, lobes(0.78, 0.04), 0);
  if (pixel < 9) {
    pen.disc(pip, 0, 0, 0.16);
    return;
  }
  for (let k = 0; k < 5; k++) {
    const a = (k * TAU) / 5 - Math.PI / 2;
    const [c, s] = [Math.cos(a), Math.sin(a)];
    pen.line(vein, 0.045, [c * 0.5, s * 0.5], [c * 0.7, s * 0.7]);
    if (pixel > 26) for (const t of [-0.2, 0.2]) pen.line(vein, 0.03, polar(0.5, a + t), polar(0.64, a + t * 0.55));
    // The pocket with its pip
    pen.disc(lerpColor(flesh, look.pale, 0.7), c * 0.29, s * 0.29, 0.17, 0.1, a);
    pen.form(pip, (p) => {
      p.moveTo(c * 0.17, s * 0.17);
      p.quadraticCurveTo(...polar(0.32, a - 0.34), c * 0.42, s * 0.42);
      p.quadraticCurveTo(...polar(0.32, a + 0.34), c * 0.17, s * 0.17);
    }, 0);
    if (pixel > 34) pen.disc(lerpColor(pip, look.pale, 0.5), ...polar(0.31, a - 0.08), 0.022, 0.04, a + Math.PI / 2);
  }
  pen.disc(vein, 0, 0, 0.065);
}

/** Half the width of the fruit at `t` from the stem (0) to the tip (1) */
const girth = (t: number) => 0.29 * Math.sin(Math.PI * clamp(t * 0.94 + 0.05)) ** 0.62;

/** A whole fruit, one unit long, with the stem on the left. `cut` shows the star at the end. */
function drawWhole(pen: Pen, grove: Grove, fruit: Fruit, cut: boolean) {
  const { look } = pen;
  const { skin } = fruit;
  const band = (from: number, to: number): Trace => (c) => {
    for (let i = 0; i <= 12; i++) c.lineTo(i / 12 - 0.5, girth(i / 12) * from);
    for (let i = 12; i >= 0; i--) c.lineTo(i / 12 - 0.5, girth(i / 12) * to);
    c.closePath();
  };
  pen.limb(grove.wood, [[-0.46, 0], [-0.62, -0.03], [-0.72, 0.03]], [0.026, 0.022, 0.03], 0.02);
  pen.form(deep(look, skin, 0.22), band(-1, 1), 0.035);
  pen.form(skin, band(-0.72, 0.62), 0);
  pen.form(light(look, skin, 0.38), band(-0.5, -0.06), 0);
  pen.form(deep(look, skin, 0.14), band(0.3, 0.62), 0);
  for (const k of [-0.72, -0.06, 0.62]) pen.stroke(deep(look, skin, 0.42), 0.018, (c) => {
    for (let i = 0; i <= 12; i++) c.lineTo(i / 12 - 0.5, girth(i / 12) * k);
  });
  pen.curve(look.pale, 0.03, [[-0.26, -0.1], [-0.12, -0.115], [0.02, -0.115]]);
  pen.disc(look.pale, 0.1, -0.11, 0.02);
  if (cut) {
    const { ctx } = pen;
    ctx.save();
    ctx.translate(0.36, 0);
    ctx.scale(0.5, 1);
    pen.at(0, 0, 0.31, (p) => drawSlice(p, fruit), 0.3);
    ctx.restore();
  }
}

/** A leaf one unit long that grows to the right */
function drawLeaf(pen: Pen, color: string, veins: number, rim = 0.035) {
  const { look } = pen;
  const half = (s: number): Trace => (c) => {
    c.moveTo(0, 0);
    c.bezierCurveTo(0.22, s * 0.3, 0.62, s * 0.3, 1, 0);
    c.closePath();
  };
  pen.form(color, (c) => {
    c.moveTo(0, 0);
    c.bezierCurveTo(0.22, -0.3, 0.62, -0.3, 1, 0);
    c.bezierCurveTo(0.62, 0.3, 0.22, 0.3, 0, 0);
    c.closePath();
  }, rim);
  pen.form(deep(look, color, 0.16), half(1), 0);
  if (veins === 0) return;
  const line = light(look, color, 0.36);
  pen.line(line, 0.028, [-0.06, 0], [0.86, 0]);
  for (let k = 0; k < veins; k++) for (const s of [-1, 1]) {
    const x = 0.2 + (k * 0.56) / veins;
    pen.line(line, 0.02, [x, 0], [x + 0.13, s * (0.15 - Math.abs(x - 0.4) * 0.12)]);
  }
}

// ── Animals, one unit tall on y = 0, looking to the right ─────────

function drawGoat(pen: Pen, grove: Grove) {
  const { look, gold, wood } = grove;
  const coat = lerpColor(look.ink, grove.blue, 0.35);
  const far = lerpColor(coat, look.ink, 0.3);
  const leg = (color: string, x: number, bend: number) => {
    pen.limb(color, [[x, -0.42], [x + bend, -0.22], [x, -0.02]], [0.07, 0.04, 0.032]);
    pen.disc(gold, x + 0.01, -0.02, 0.042, 0.028);
  };
  leg(far, -0.2, 0.02);
  leg(far, 0.24, 0.02);
  pen.limb(coat, [[-0.38, -0.62], [-0.5, -0.74], [-0.46, -0.82]], [0.05, 0.04, 0.02]);
  const body: Trace = (c) => traceSmooth(c, [[-0.42, -0.5], [-0.34, -0.7], [0, -0.72], [0.28, -0.74], [0.4, -0.58], [0.3, -0.38], [-0.04, -0.3], [-0.36, -0.36]]);
  pen.limb(coat, [[0.26, -0.6], [0.4, -0.78], [0.44, -0.9]], [0.14, 0.1, 0.08]);
  pen.form(coat, body);
  leg(coat, -0.32, -0.02);
  leg(coat, 0.14, 0.02);
  // The constellation inside
  const stars: readonly Dot[] = [[-0.32, -0.56], [-0.18, -0.42], [-0.04, -0.6], [0.1, -0.45], [0.26, -0.62], [0.38, -0.82]];
  pen.line(light(look, gold, 0.4), 0.012, ...stars);
  for (const [k, [x, y]] of stars.entries()) pen.at(x, y, k & 1 ? 0.05 : 0.068, (p) => p.poly(gold, Array.from({ length: 10 }, (_, i) => polar(i & 1 ? 0.45 : 1, (i * Math.PI) / 5 - Math.PI / 2)), 0));
  // It shines a little
  for (const [x, y, a] of [[-0.3, -0.84, -2], [-0.08, -0.86, -1.7], [0.14, -0.88, -1.4]]) pen.line(gold, 0.022, [x, y], polar(0.09, a, x, y));
  // Head
  pen.limb(wood, [[0.44, -1], [0.34, -1.18], [0.18, -1.22]], [0.035, 0.028, 0.014]);
  pen.limb(coat, [[0.46, -0.95], [0.6, -0.92], [0.7, -0.86]], [0.095, 0.08, 0.06]);
  pen.limb(coat, [[0.42, -0.98], [0.28, -0.94]], [0.03, 0.04]);
  pen.facet(look.pale, [0.62, -0.84], [0.66, -0.7], [0.71, -0.82]);
  pen.disc(look.pale, 0.53, -0.97, 0.028);
  pen.disc(look.ink, 0.538, -0.968, 0.015);
  pen.curve(look.pale, 0.014, [[0.74, -0.85], [0.68, -0.825], [0.62, -0.84]]);
}

/** Hangs from y = 0 */
function drawBat(pen: Pen, grove: Grove, hat: Fruit) {
  const { look } = grove;
  const fur = lerpColor(look.ink, near(look, 300, 0.4), 0.45);
  const wing = lerpColor(look.ink, near(look, 300, 0.4), 0.2);
  for (const x of [-0.06, 0.06]) pen.line(look.ink, 0.03, [x, 0], [x, 0.14]);
  for (const s of [-1, 1]) {
    pen.form(wing, (c) => {
      c.moveTo(s * 0.03, 0.16);
      c.quadraticCurveTo(s * 0.34, 0.1, s * 0.34, 0.42);
      c.quadraticCurveTo(s * 0.35, 0.62, s * 0.2, 0.74);
      c.quadraticCurveTo(s * 0.19, 0.62, s * 0.11, 0.66);
      c.quadraticCurveTo(s * 0.08, 0.5, 0, 0.58);
      c.closePath();
    });
    pen.curve(lerpColor(wing, look.pale, 0.24), 0.014, [[s * 0.06, 0.2], [s * 0.2, 0.36], [s * 0.2, 0.7]]);
  }
  pen.ball(fur, 0, 0.4, 0.13, 0.2);
  for (const s of [-1, 1]) pen.poly(fur, [[s * 0.05, 0.84], [s * 0.2, 0.96], [s * 0.15, 0.74]]);
  pen.ball(fur, 0, 0.72, 0.155, 0.14);
  // Upside down, so the smile is above the eyes
  for (const s of [-1, 1]) {
    pen.disc(look.pale, s * 0.062, 0.755, 0.04);
    pen.disc(look.ink, s * 0.062, 0.76, 0.022);
  }
  pen.arc(look.pale, 0.016, 0, 0.7, 0.05, Math.PI * 1.15, Math.PI * 1.85);
  pen.at(0, 0.87, 0.2, (p) => drawSlice(p, hat), 0.2);
}

function drawMonkey(pen: Pen, grove: Grove) {
  const { look } = grove;
  const fur = near(look, 26, 0.34);
  const face = lerpColor(near(look, 30, 0.7), look.pale, 0.3);
  pen.curve(deep(look, fur, 0.6), 0.075, [[-0.18, -0.1], [-0.5, -0.12], [-0.56, -0.44], [-0.38, -0.5]]);
  pen.curve(fur, 0.05, [[-0.18, -0.1], [-0.5, -0.12], [-0.56, -0.44], [-0.38, -0.5]]);
  for (const s of [-1, 1]) pen.limb(fur, [[s * 0.1, -0.18], [s * 0.26, -0.16], [s * 0.2, -0.02]], [0.08, 0.065, 0.045]);
  pen.ball(fur, 0, -0.32, 0.19, 0.24);
  pen.disc(face, 0, -0.28, 0.11, 0.15);
  for (const s of [-1, 1]) pen.limb(fur, [[s * 0.14, -0.46], [s * 0.34, -0.5], [s * 0.36, -0.72]], [0.055, 0.045, 0.04]);
  for (const s of [-1, 1]) pen.ball(face, s * 0.2, -0.72, 0.07);
  pen.ball(fur, 0, -0.7, 0.2, 0.19);
  pen.disc(face, -0.065, -0.72, 0.085, 0.09);
  pen.disc(face, 0.065, -0.72, 0.085, 0.09);
  pen.disc(face, 0, -0.63, 0.12, 0.085);
  for (const s of [-1, 1]) pen.disc(look.ink, s * 0.06, -0.72, 0.023, 0.03);
  pen.arc(look.ink, 0.018, 0, -0.65, 0.06, 0.2, Math.PI - 0.2);
}

function drawBird(pen: Pen, grove: Grove, color: string) {
  const { look, gold, wood } = grove;
  for (const x of [-0.06, 0.08]) pen.line(wood, 0.05, [x, -0.16], [x, 0]);
  pen.poly(deep(look, color, 0.25), [[-0.3, -0.4], [-0.86, -0.2], [-0.8, -0.44], [-0.3, -0.6]], 0.05);
  pen.blob(color, [[-0.4, -0.4], [-0.1, -0.66], [0.12, -0.94], [0.4, -0.92], [0.42, -0.6], [0.24, -0.2], [-0.14, -0.14]], 0.05);
  pen.disc(deep(look, color, 0.25), -0.06, -0.42, 0.2, 0.13, 0.4);
  pen.facet(gold, [0.42, -0.86], [0.66, -0.74], [0.42, -0.66]);
  pen.disc(look.ink, 0.28, -0.8, 0.045);
}

// ── Scenes in the openings between the leaves. The ground is at `GROUND`. ─────────

const TALL = 0.42;
const GROUND = 0.25;
const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.13, -0.48], [0.13, -0.48]], feet: [[-0.06, 0], [0.06, 0]], face: 0 };
const POINT: Pose = { hip: [0, -0.46], neck: [-0.01, -0.78], hands: [[0.12, -0.52], [0.3, -0.96]], feet: [[-0.08, 0], [0.08, 0]], nod: -0.25, mood: 'open' };
const PUSH: Pose = { hip: [0, -0.46], neck: [0.12, -0.76], hands: [[0.36, -0.52], [0.34, -0.48]], feet: [[-0.2, -0.02], [0.12, 0]] };
const HAUL: Pose = { hip: [-0.04, -0.44], neck: [-0.12, -0.75], hands: [[0.24, -0.68], [0.22, -0.56]], feet: [[-0.14, 0], [0.12, 0]], nod: -0.3, mood: 'open' };

type Who = Partial<Wear> & { size?: number; mirror?: boolean; extra?: Extras };

interface Stage {
  pen: Pen;
  grove: Grove;
  own: readonly number[];
  fruit: (k: number) => Fruit;
  who: (x: number, y: number, pose: Pose, more?: Who) => void;
  slice: (x: number, y: number, size: number, turn: number, k?: number) => void;
  whole: (x: number, y: number, size: number, turn: number, k?: number) => void;
}

function drawBasket(pen: Pen, grove: Grove, x: number, y: number, w: number) {
  const { look, wood } = grove;
  const straw = near(look, 38, 0.62);
  const h = w * 0.62;
  const trace: Trace = (c) => {
    c.moveTo(x - w / 2, y - h);
    c.lineTo(x + w / 2, y - h);
    c.quadraticCurveTo(x + w * 0.42, y, x + w * 0.3, y);
    c.lineTo(x - w * 0.3, y);
    c.quadraticCurveTo(x - w * 0.42, y, x - w / 2, y - h);
  };
  pen.form(straw, trace);
  pen.clip(trace, () => {
    for (let j = 0; j < 3; j++) for (let i = 0; i < 6; i++) if ((i + j) & 1) pen.flat(wood, x - w / 2 + (i * w) / 6, y - h + 0.02 + j * h * 0.3, w / 6, h * 0.22);
  });
  pen.limb(straw, [[x - w * 0.5, y - h], [x + w * 0.5, y - h]], [w * 0.055, w * 0.055], 0.01);
}

/** Lines behind something that flies */
const swish = (pen: Pen, color: string, x: number, y: number, r: number, angle: number) => {
  for (const k of [-0.45, 0, 0.45]) pen.arc(color, 0.011, x, y, r * (1.2 + Math.abs(k) * 0.1), angle + k - 0.14, angle + k + 0.14);
};

const SCENES: readonly ((stage: Stage) => void)[] = [
  // A long hook
  ({ pen, grove, who, whole }) => {
    const { wood, look } = grove;
    const [a, b]: [Dot, Dot] = [[0.3, GROUND + 0.02], [0.08, -0.46]];
    for (const s of [-0.065, 0.065]) pen.limb(wood, [[a[0] + s, a[1]], [b[0] + s, b[1]]], [0.014, 0.013], 0.009);
    for (let k = 1; k < 8; k++) {
      const [x, y] = between(a, b, k / 8);
      pen.line(wood, 0.02, [x - 0.066, y], [x + 0.066, y]);
    }
    whole(-0.34, -0.42, 0.26, 1.7, 0);
    pen.line(deep(look, wood, 0.4), 0.021, [0.12, -0.18], [-0.27, -0.52]);
    pen.arc(deep(look, wood, 0.4), 0.021, -0.3, -0.5, 0.036, -0.6, 2.6);
    who(0.19, 0.03, { hip: [0, -0.46], neck: [0.05, -0.77], hands: [[0.16, -0.62], [0.28, -0.8]], feet: [[0.05, 0.0], [0.0, -0.12]], nod: -0.3, mood: 'open' }, { mirror: true, hat: 'straw', extra: { back: (p) => p.limb(near(look, 38, 0.62), [[-0.13, 0.05], [-0.14, 0.24]], [0.08, 0.06], 0.03) } });
    who(-0.2, GROUND, { ...STAND, hands: [[-0.12, -0.6], [0.12, -0.6]], nod: 0.1, mood: 'laugh' }, { child: true });
    drawBasket(pen, grove, -0.2, GROUND - 0.115, 0.17);
    whole(-0.24, GROUND - 0.225, 0.12, 0.2, 1);
    whole(-0.16, GROUND - 0.225, 0.12, -0.5, 2);
  },
  // A net for what falls
  ({ pen, grove, who, slice, whole, own }) => {
    const { look } = grove;
    const [y, sag] = [0.03, 0.16];
    const cloth: Trace = (c) => {
      c.moveTo(-0.27, y);
      c.quadraticCurveTo(0, y + sag * 2, 0.27, y);
      c.quadraticCurveTo(0, y + sag * 1.1, -0.27, y);
    };
    slice(0.02, y + 0.02, 0.095, own[0] * 6, 0);
    slice(-0.12, -0.2, 0.09, own[1] * 6, 1);
    whole(0.12, -0.3, 0.2, 1.2, 2);
    swish(pen, look.ink, -0.12, -0.2, 0.09, -Math.PI / 2);
    swish(pen, look.ink, 0.12, -0.3, 0.11, -Math.PI / 2);
    pen.form(withAlpha(look.pale, 0.8), cloth, 0.012, look.ink);
    pen.clip(cloth, () => {
      for (let k = -6; k < 7; k++) for (const s of [-1, 1]) pen.line(grove.red, 0.009, [k * 0.055, y - 0.05], [k * 0.055 + s * 0.3, y + 0.32]);
    });
    who(-0.4, GROUND, HAUL, { hat: 'scarf' });
    who(0.4, GROUND, HAUL, { mirror: true, hat: 'straw', style: 6 });
  },
  // A sky on the table
  ({ pen, grove, who, slice }) => {
    const { wood, blue, look } = grove;
    who(-0.12, 0.13, { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[-0.22, -0.4], [0.24, -0.42]], face: 0, nod: 0.12, mood: 'smile' }, { child: true, size: 1.1 });
    for (const x of [-0.33, 0.3]) pen.limb(wood, [[x, 0.08], [x * 1.08, GROUND + 0.02]], [0.02, 0.014], 0.01);
    const top: Trace = (c) => c.roundRect(-0.42, -0.06, 0.82, 0.25, 0.05);
    pen.form(blue, top);
    const sky: readonly Dot[] = [[-0.34, 0.02], [-0.21, 0.11], [-0.06, 0.02], [0.08, 0.11], [0.2, 0.0], [0.33, 0.09]];
    pen.line(look.pale, 0.009, ...sky);
    for (const [k, [x, y]] of sky.entries()) slice(x, y, k % 3 === 1 ? 0.062 : 0.048, k * 0.7, k);
    for (const [x, y] of [[-0.28, 0.14], [0.02, -0.02], [0.15, 0.14], [0.3, -0.02], [-0.14, 0.15]]) pen.disc(look.pale, x, y, 0.007);
    who(0.52, GROUND, POINT, { mirror: true, style: 6 });
  },
  // The bat with a hat
  ({ pen, grove, who, fruit }) => {
    pen.limb(grove.wood, [[-0.6, -0.34], [-0.2, -0.38], [0.3, -0.35], [0.56, -0.41]], [0.035, 0.028, 0.024, 0.016], 0.012);
    for (const [x, turn] of [[-0.42, 1.2], [0.34, 1.9], [0.46, 0.7]]) pen.at(x, -0.36, 0.15, (p) => drawLeaf(p, grove.leaves[2], 3, 0.05), turn);
    pen.at(-0.1, -0.36, 0.56, (p) => drawBat(p, grove, fruit(0)), 0.06, false, 0.02);
    who(0.32, GROUND, POINT, { mirror: true, child: true });
    who(-0.44, GROUND, { ...STAND, mood: 'laugh' }, { legs: 'skirt' });
  },
  // The goat that shines
  ({ pen, grove, who, slice, own }) => {
    pen.at(-0.14, GROUND, 0.42, (p) => drawGoat(p, grove), 0, false, 0.02);
    slice(0.2, -0.08, 0.075, own[0] * 6, 0);
    who(0.42, GROUND, { ...STAND, hands: [[-0.2, -0.99], [0.2, -0.99]], arms: [-1, 1], mood: 'open' }, { hat: 'straw' });
  },
  // A cart on two slices
  ({ pen, grove, who, slice, whole, own }) => {
    const { wood, red } = grove;
    for (const [k, [x, y]] of [[0.0, -0.1], [0.12, -0.15], [0.24, -0.11], [0.34, -0.09], [0.18, -0.05], [0.06, -0.04]].entries()) whole(x, y, 0.19, k * 0.9 - 0.8, k);
    pen.poly(red, [[-0.07, -0.05], [0.46, -0.05], [0.4, 0.12], [0, 0.12]], 0.014);
    for (const y of [0.0, 0.06]) pen.line(deep(grove.look, red, 0.3), 0.01, [-0.04, y], [0.43, y]);
    pen.line(wood, 0.024, [0, 0.06], [-0.24, -0.01]);
    slice(0.09, 0.16, 0.12, own[0] * 6, 1);
    slice(0.33, 0.16, 0.12, own[0] * 6 + 0.6, 2);
    who(-0.38, GROUND, PUSH, { hat: 'cap' });
    pen.at(0.12, -0.2, 0.13, (p) => drawBird(p, grove, grove.blue));
  },
  // Slices roll off the board
  ({ pen, grove, who, slice, whole, own }) => {
    const { wood, look } = grove;
    pen.box(wood, -0.36, 0.06, 0.34, 0.035, 0.01);
    for (const x of [-0.32, -0.07]) pen.line(wood, 0.026, [x, 0.09], [x, GROUND]);
    whole(-0.26, 0.015, 0.2, 0, 0);
    who(-0.47, GROUND, { ...STAND, face: 1, neck: [0.04, -0.77], hands: [[0.32, -0.56], [0.36, -0.82]], mood: 'laugh' }, {
      style: 2,
      hair: lerpColor(look.ink, look.pale, 0.78),
      legs: 'skirt',
      extra: { held: [null, (p) => {
        p.poly(lerpColor(look.pale, look.ink, 0.14), [[0.02, -0.03], [0.05, 0.02], [0.27, 0.16], [0.28, 0.05]], 0.02);
        p.line(look.ink, 0.04, [-0.03, -0.03], [0.04, 0]);
      }] },
    });
    for (const [k, [x, y, r]] of [[-0.09, -0.08, 0.075], [0.07, -0.21, 0.085], [0.26, -0.22, 0.08]].entries()) {
      slice(x, y, r, own[k] * 6, k);
      swish(pen, look.ink, x, y, r, Math.PI * (0.8 + k * 0.12));
    }
    who(0.44, GROUND, { ...HAUL, hands: [[0.26, -0.72], [0.2, -0.66]], mood: 'laugh' }, {
      mirror: true,
      style: 6,
      extra: { held: [(p) => p.ball(look.pale, 0.04, -0.03, 0.15, 0.04, -0.15, 0.02), null] },
    });
  },
  // A nap with a slice on the eyes
  ({ pen, grove, who, slice, own }) => {
    const { wood, look, red } = grove;
    for (const s of [-1, 1]) pen.limb(wood, [[s * 0.5, GROUND + 0.02], [s * 0.46, -0.05], [s * 0.52, -0.38]], [0.034, 0.028, 0.02], 0.012);
    for (const s of [-1, 1]) for (const k of [0, 1, 2]) pen.line(look.ink, 0.007, [s * 0.47, -0.16], [s * 0.36, -0.1 + k * 0.03]);
    who(0.06, 0.035, { hip: [0.1, -0.1], neck: [-0.28, -0.16], hands: [[-0.06, -0.14], [-0.02, -0.2]], feet: [[0.5, -0.24], [0.54, -0.18]], legs: [-1, -1], nod: 0.5, mood: 'sleep' }, { size: 1.05, hat: 'none' });
    const cloth: Trace = (c) => {
      c.moveTo(-0.38, -0.1);
      c.quadraticCurveTo(0, 0.12, 0.38, -0.1);
      c.quadraticCurveTo(0, 0.38, -0.38, -0.1);
    };
    pen.form(red, cloth);
    pen.clip(cloth, () => {
      for (let k = -5; k < 6; k++) pen.flat(k & 1 ? look.pale : grove.gold, k * 0.08, -0.2, 0.03, 0.5);
    });
    slice(-0.135, -0.1, 0.045, own[0] * 6, 0);
    pen.at(0.18, 0.02, 0.11, (p) => drawBird(p, grove, grove.gold), 0, own[1] < 0.5);
    who(0.35, GROUND + 0.05, { hip: [0, -0.1], neck: [0, -0.42], hands: [[-0.16, -0.24], [0.14, -0.36]], face: 0, feet: [[-0.2, 0.02], [0.2, 0.02]], mood: 'laugh', legs: [-1, 1] }, { child: true });
    slice(0.28, GROUND - 0.055, 0.05, 1, 1);
  },
  // The fastest wheels of all
  ({ pen, grove, who, slice, own }) => {
    const { red, look, wood } = grove;
    const [back, front]: [Dot, Dot] = [[-0.23, 0.13], [0.21, 0.13]];
    swish(pen, look.ink, ...back, 0.14, Math.PI);
    slice(...back, 0.14, own[0] * 6, 0);
    slice(...front, 0.14, own[0] * 6 + 0.5, 1);
    const frame: readonly (readonly Dot[])[] = [[back, [-0.13, -0.05], [0.13, -0.06], [-0.02, 0.13], back], [[-0.02, 0.13], [-0.14, -0.08]], [front, [0.12, -0.13]]];
    for (const line of frame) pen.line(deep(look, red, 0.6), 0.036, ...line);
    for (const line of frame) pen.line(red, 0.022, ...line);
    pen.line(look.ink, 0.024, [0.08, -0.14], [0.17, -0.13]);
    pen.limb(wood, [[-0.18, -0.085], [-0.1, -0.085]], [0.016, 0.014], 0.008);
    who(-0.13, -0.07, { hip: [0, -0.05], neck: [0.18, -0.32], hands: [[0.66, -0.16], [0.68, -0.18]], feet: [[0.16, 0.42], [0.34, 0.3]], mood: 'laugh', nod: -0.1 }, { size: 1.04, hat: 'none', style: 5, legs: 'shorts' });
    pen.at(0.47, GROUND + 0.02, 0.13, (p) => drawBird(p, grove, grove.blue));
  },
  // The monkey that throws, and a swing
  ({ pen, grove, who, slice, own }) => {
    const { wood, look } = grove;
    pen.limb(wood, [[-0.6, -0.4], [0, -0.42], [0.58, -0.38]], [0.034, 0.026, 0.02], 0.012);
    for (const x of [-0.41, -0.23]) pen.line(look.ink, 0.01, [x + 0.12, -0.4], [x, 0.1]);
    pen.box(wood, -0.45, 0.09, 0.26, 0.028, 0.008);
    who(-0.33, 0.1, { hip: [0, -0.06], neck: [-0.08, -0.38], hands: [[-0.14, -0.5], [0.24, -0.5]], feet: [[0.34, -0.06], [0.36, 0.02]], legs: [-1, -1], mood: 'laugh' }, { child: true });
    pen.at(0.3, GROUND, 0.4, (p) => drawMonkey(p, grove), 0, false, 0.025);
    for (let k = 0; k < 4; k++) slice(...polar(0.23, Math.PI * (1.02 + k * 0.32), 0.3, -0.04), 0.062, own[0] * 6 + k, k);
  },
];

export const starFruitOrchard: PatternGenerator = {
  name: 'star-fruit-orchard',
  displayName: 'Star Fruit Orchard',
  description:
    'Ribbed fruit that are stars when they are cut, among bold leaves. Pickers use ladders and long hooks, slices serve as wheels, a bat hangs with a slice for a hat, a child lays a sky on the table, and a goat has eaten a whole constellation.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fruitSize = getParam(options, paramDefs, 'fruitSize');
    const slices = getParam(options, paramDefs, 'slices');
    const orchard = getParam(options, paramDefs, 'orchard');
    const place = forkPlaces(rand);
    const crowd = forkPlaces(rand);
    const scene = rolls(place(0), 8);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.45, 104);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const green = single ? look.brights[0] : near(look, 150, 0.4);
    const ground = toned(look, lerpColor(green, ink, 0.1), night ? 0.12 : 0.16);
    const colors = look.brights.map((color) => toned(look, single ? color : lerpColor(color, ink, 0.03), night ? 0.54 : 0.48));
    const fruitOf = (hue: number, level: number, orange: number): Fruit => {
      const skin = near(look, hue, level);
      const flesh = lerpColor(near(look, orange, 0.8), pale, single ? 0.6 : 0.3);
      return { skin, flesh, vein: lerpColor(flesh, skin, 0.62), pip: deep(look, near(look, 24, 0.3), 0.35) };
    };
    const grove: Grove = {
      look,
      leaves: [0.27, 0.34, 0.42].map((level) => toned(look, green, night ? level * 0.86 : level)),
      fruits: single
        ? [fruitOf(0, 0.8, 0), fruitOf(0, 0.68, 0), fruitOf(0, 0.9, 0)]
        : [fruitOf(45, 0.7, 48), fruitOf(45, 0.7, 48), fruitOf(20, 0.6, 46), fruitOf(45, 0.7, 48), fruitOf(8, 0.5, 40)],
      brights: colors,
      wood: near(look, 26, 0.4),
      red: near(look, 6, 0.48),
      gold: near(look, 45, 0.78),
      blue: near(look, 215, night ? 0.36 : 0.34),
      grass: toned(look, green, 0.56),
    };
    const skies = single
      ? [lerpColor(pale, look.brights[0], 0.08), lerpColor(pale, look.brights[0], 0.2)]
      : [lerpColor(near(look, 40, 0.86), pale, 0.68), lerpColor(near(look, 205, 0.8), pale, 0.35), lerpColor(near(look, 12, 0.8), pale, 0.4)].map((color) => (night ? lerpColor(color, ink, 0.12) : color));

    // ── A wall of leaves ─────────
    pen.flat(ground, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [lx, ly] = [0.215, 0.17];
    for (let j = Math.floor(-halfY / ly) - 1; j * ly < halfY + 0.2; j++) for (let i = Math.floor(-halfX / lx) - 1; i * lx < halfX + 0.2; i++) {
      const [a, b, turn, tone, size] = rolls(place(1, i, j), 5);
      const heading = (j & 1 ? 0.5 : Math.PI - 0.5) + (turn - 0.5) * 1.5;
      const [x, y] = [(i + 0.5 + (a - 0.5) * 0.5) * lx, (j + 0.5 + (b - 0.5) * 0.5) * ly];
      const long = 0.25 + size * 0.09;
      pen.at(x - Math.cos(heading) * long * 0.5, y - Math.sin(heading) * long * 0.5, long, (p) => drawLeaf(p, grove.leaves[tone < 0.45 ? 0 : tone < 0.8 ? 1 : 2], 3), heading);
    }

    // ── Openings with a scene, and bunches of fruit between them ─────────
    const [dx, dy] = [1.13, 0.7];
    const [offX, offY] = [(scene[0] - 0.5) * dx * 2, (scene[1] - 0.5) * dy];
    const stride = pick([1, 3, 7, 9], scene[2]);
    const [rowFrom, rowTo] = [Math.floor((-halfY - offY) / dy) - 1, Math.ceil((halfY - offY) / dy) + 1];
    const [colFrom, colTo] = [Math.floor((-halfX - offX) / dx) - 1, Math.ceil((halfX - offX) / dx) + 1];
    const cells: { x: number; y: number; row: number; col: number; own: number[]; open: boolean; serial: number }[] = [];
    for (let row = rowFrom; row <= rowTo; row++) for (let col = colFrom; col <= colTo; col++) {
      const own = rolls(place(2, row, col), 16);
      const open = wrapIndex(col + row, 2) === 0;
      const serial = (col - row) / 2 + row * 3;
      cells.push({ x: offX + (col + (own[0] - 0.5) * 0.1) * dx, y: offY + (row + (own[1] - 0.5) * 0.12) * dy, row, col, own, open, serial });
    }
    const fruitAt = (k: number) => nth(grove.fruits, k);
    // The branch that carries a row of fruit
    for (const { x, y, own, open } of cells) if (!open) {
      const points: Dot[] = [[x - dx, y - 0.2 + own[2] * 0.1], [x - dx * 0.4, y - 0.34], [x, y - 0.27], [x + dx * 0.45, y - 0.36], [x + dx, y - 0.2]];
      pen.limb(grove.wood, points, [0.016, 0.026, 0.032, 0.024, 0.014], 0.012);
    }
    for (const { x, y, row, col, own, open, serial } of cells) {
      if (!open) continue;
      const [w, h] = [0.57 + own[2] * 0.04, 0.35 + own[3] * 0.02];
      const edge = Array.from({ length: 12 }, (_, k): Dot => {
        const r = 1 + (frac(own[4] * 7 + k * 0.618) - 0.5) * 0.14;
        const [c, s] = [Math.cos((k * TAU) / 12), Math.sin((k * TAU) / 12)];
        return [Math.sign(c) * Math.abs(c) ** 0.8 * w * r, Math.sign(s) * Math.abs(s) ** 0.8 * h * r];
      });
      const trace: Trace = (c) => traceSmooth(c, edge);
      pen.at(x, y, 1, (p) => {
        const sky = nth(skies, serial + scene[3] * 9);
        p.form(sky, trace, 0.02, ground);
        p.clip(trace, () => {
          p.form(grove.grass, (c) => {
            c.moveTo(-0.8, 0.6);
            c.lineTo(-0.8, GROUND - 0.05);
            c.bezierCurveTo(-0.3, GROUND - 0.12, 0.2, GROUND, 0.8, GROUND - 0.07);
            c.lineTo(0.8, 0.6);
            c.closePath();
          }, 0);
          p.stroke(deep(look, grove.grass, 0.3), 0.008, (c) => {
            for (let k = 0; k < 12; k++) {
              const [gx, gy] = [-0.55 + k * 0.1, GROUND - 0.02 + frac(k * 0.618 + own[5]) * 0.09];
              c.moveTo(gx - 0.012, gy - 0.02);
              c.lineTo(gx, gy);
              c.lineTo(gx + 0.012, gy - 0.02);
            }
          });
        });
        // Leaves lean over the edge
        for (let k = 0; k < 26; k++) {
          const t = (k / 26) * 12;
          const [px, py] = between(edge[Math.floor(t)], edge[(Math.floor(t) + 1) % 12], frac(t));
          const out = Math.atan2(py / h, px / w) + (frac(own[6] * 5 + k * 0.618) - 0.5) * 1.1 + (k & 1 ? 0.5 : -0.5);
          const long = 0.15 + frac(own[7] * 3 + k * 0.38) * 0.07;
          p.at(px - Math.cos(out) * 0.035, py - Math.sin(out) * 0.035, long, (q) => drawLeaf(q, grove.leaves[(k + serial) & 1 ? 1 : 2], 2, 0.05), out);
        }
      });
      if (own[8] > orchard + 0.02 && wrapIndex(serial, 3) !== 0) {
        // Only a basket, full to the brim
        pen.at(x, y + 0.22, 1, (p) => {
          for (const [k, [px, py]] of [[-0.1, -0.24], [0.08, -0.26], [0, -0.3], [0.13, -0.2], [-0.02, -0.2]].entries()) p.at(px, py, 0.24, (q) => drawWhole(q, grove, fruitAt(k), false), k * 1.1 - 1);
          drawBasket(p, grove, 0, 0.02, 0.36);
          p.at(0.32, -0.06, 0.12, (q) => drawSlice(q, fruitAt(1)), own[9] * 6);
        });
        continue;
      }
      let people = 0;
      const mirror = own[9] < 0.45;
      pen.at(x, y, 1, (p) => nth(SCENES, serial * stride + scene[4] * 50)({
        pen: p,
        grove,
        own: own.slice(10),
        fruit: fruitAt,
        who: (px, py, pose, more = {}) => {
          const { mirror: flip = false, size = 1, extra, ...wear } = more;
          const stream = crowd(row, col, people++);
          const [hat, age] = rolls(stream, 2);
          const clothes = { ...wearOf(look, stream, skies[0], colors), hat: hat < 0.2 ? 'straw' as const : hat < 0.32 ? 'scarf' as const : 'none' as const, child: age < 0.16, ...wear };
          if (clothes.hat === 'straw') clothes.hatColor = near(look, 44, 0.76);
          if (clothes.child) Object.assign(clothes, { hair: distinct(clothes.skin, [...look.hairs.slice(people % 3), ink], 60), style: clothes.style === 6 ? 0 : clothes.style, build: 1 });
          p.at(px, py, TALL * size * (clothes.child ? 0.8 : 1), (q) => drawPerson(q, clothes, pose, extra), 0, flip, 0.035);
        },
        slice: (px, py, size, turn, k = 0) => p.at(px, py, size, (q) => drawSlice(q, fruitAt(k + serial)), turn),
        whole: (px, py, size, turn, k = 0) => p.at(px, py, size, (q) => drawWhole(q, grove, fruitAt(k + serial), false), turn, false, 0.04),
      }), 0, mirror);
    }
    for (const { x, y, own, open, serial } of cells) {
      if (open) continue;
      const cut = (k: number) => frac(own[10] * 3 + k * 0.381) < slices;
      const side = own[3] < 0.5 ? -1 : 1;
      const piece = (k: number, px: number, py: number, size: number, turn: number) => {
        // A cut where there are many slices, a whole fruit where there are few
        if (k === 0 || cut(k)) pen.at(x + px, y + py, size * 0.62 * fruitSize, (p) => drawSlice(p, fruitAt(serial + k)), turn * 3);
        else pen.at(x + px, y + py, size * 1.16 * fruitSize, (p) => drawWhole(p, grove, fruitAt(serial + k), frac(own[11] * 5 + k * 0.45) < 0.4), Math.PI / 2 + (turn - 1) * 0.8);
      };
      for (let k = 0; k < 5; k++) pen.at(x + side * 0.1, y - 0.25, 0.24 + frac(own[4] + k * 0.3) * 0.08, (p) => drawLeaf(p, grove.leaves[2 - (k & 1)], 4), 0.2 + k * 0.72 + own[5] * 0.4);
      piece(1, -side * 0.33, 0.12, 0.27, own[7] * 2);
      piece(2, side * 0.36, -0.15, 0.24, own[8] * 2);
      piece(3, side * 0.3, 0.24, 0.2, own[12] * 2);
      piece(4, -side * 0.3, -0.2, 0.2, own[13] * 2);
      piece(0, side * 0.03, 0.02, 0.44, own[6] * 2);
    }
    ctx.restore();
  },
};
