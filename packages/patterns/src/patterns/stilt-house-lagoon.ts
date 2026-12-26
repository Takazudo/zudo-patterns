import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs = [
  { key: 'houseSize', label: 'House Size', type: 'slider', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { key: 'stilts', label: 'Stilts', type: 'slider', min: 0.7, max: 1.7, step: 0.05, defaultValue: 1 },
  { key: 'lagoon', label: 'Lagoon Life', type: 'slider', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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
  if (hat === 'cone') {
    // A pointed hat of palm leaves
    pen.form(color, (c) => {
      c.moveTo(-1.75, -0.3);
      c.quadraticCurveTo(-0.7, -0.95, 0, -1.75);
      c.quadraticCurveTo(0.7, -0.95, 1.75, -0.3);
      c.quadraticCurveTo(0, -0.62, -1.75, -0.3);
    });
    for (const x of [-0.9, -0.35, 0.3, 0.85]) pen.line(deep(look, color, 0.35), 0.06, [x * 0.2, -1.55], [x * 1.1, -0.52]);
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
  if (hat === 'band') pen.stroke(color, 0.24, (c) => {
    c.moveTo(-0.98, -0.36);
    c.quadraticCurveTo(0, -0.74, 0.94, -0.42);
  });
  if (hat === 'flower') {
    for (let k = 0; k < 5; k++) pen.ball(color, ...polar(0.26, (k / 5) * TAU, front ? 0.72 : -0.42, -0.6), 0.2, 0.2, 0, 0.05);
    pen.disc(distinct(color, [look.pale, near(look, 45, 0.8), look.ink], 80), front ? 0.72 : -0.42, -0.6, 0.15);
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
type Print = (pen: Pen, inks: Inks, area: Area, step: number) => void;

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

const printChevrons: Print = (pen, [ground, mark, second], [x0, y0, x1, y1], s) => {
  pen.flat(ground, x0, y0, x1 - x0, y1 - y0);
  let k = 0;
  for (let y = Math.floor(y0 / s - 1) * s; y < y1; y += s * 0.75) pen.form(k++ % 2 ? second : mark, (c) => {
    c.moveTo((Math.floor(x0 / s / 0.6) - 1) * s * 0.6, y);
    zigzagRow(c, x0, x1, y, s * 0.6, s * 0.55, s * 0.34);
  }, 0);
};

const printChecks: Print = (pen, [ground, mark, second], area, s) => {
  pen.flat(ground, area[0], area[1], area[2] - area[0], area[3] - area[1]);
  eachCell(area, s, s, false, (x, y, i, j) => {
    if ((i + j) & 1) pen.flat(mark, x - s / 2, y - s / 2, s, s);
    else pen.disc(second, x, y, s * 0.2);
  });
};

const printDiamonds: Print = (pen, [ground, mark, second], area, s) => {
  pen.flat(ground, area[0], area[1], area[2] - area[0], area[3] - area[1]);
  eachCell(area, s, s * 0.7, true, (x, y) => {
    pen.facet(mark, [x, y - s * 0.62], [x + s * 0.42, y], [x, y + s * 0.62], [x - s * 0.42, y]);
    pen.facet(ground, [x, y - s * 0.4], [x + s * 0.27, y], [x, y + s * 0.4], [x - s * 0.27, y]);
    pen.facet(second, [x, y - s * 0.22], [x + s * 0.14, y], [x, y + s * 0.22], [x - s * 0.14, y]);
  });
};

/** Rows of triangles between lines */
const printTeeth: Print = (pen, [ground, mark, second], area, s) => {
  const [x0, y0, x1, y1] = area;
  pen.flat(ground, x0, y0, x1 - x0, y1 - y0);
  eachCell(area, s, s * 1.25, false, (x, y, i, j) => {
    pen.facet(mark, [x - s * 0.5, y + s * 0.45], [x, y - s * 0.4], [x + s * 0.5, y + s * 0.45]);
    pen.facet(second, [x - s * 0.2, y + s * 0.36], [x, y - s * 0.02], [x + s * 0.2, y + s * 0.36]);
    if (i === 0) pen.flat(j & 1 ? second : mark, x0, y + s * 0.55, x1 - x0, s * 0.18);
  });
};

/** Woven strips that go over and under */
const printBasket: Print = (pen, [ground, mark, second], area, s) => {
  pen.flat(ground, area[0], area[1], area[2] - area[0], area[3] - area[1]);
  eachCell(area, s, s, false, (x, y, i, j) => {
    const across = ((i + j) & 1) === 0;
    for (const k of [-0.28, 0, 0.28]) {
      if (across) pen.flat(mark, x - s * 0.46, y + (k - 0.1) * s, s * 0.92, s * 0.2, s * 0.06);
      else pen.flat(second, x + (k - 0.1) * s, y - s * 0.46, s * 0.2, s * 0.92, s * 0.06);
    }
  });
};

/** Herringbone twill */
const printHerring: Print = (pen, [ground, mark, second], area, s) => {
  pen.flat(ground, area[0], area[1], area[2] - area[0], area[3] - area[1]);
  for (const tone of [mark, second]) pen.stroke(tone, s * 0.2, (c) => eachCell(area, s * 0.6, s * 0.42, false, (x, y, i, j) => {
    if ((j & 1 ? second : mark) !== tone) return;
    const lean = i & 1 ? 1 : -1;
    c.moveTo(x - s * 0.24, y + lean * s * 0.2);
    c.lineTo(x + s * 0.24, y - lean * s * 0.2);
  }));
};

/** Bands of different height with dots and bars */
const printBands: Print = (pen, [ground, mark, second], area, s) => {
  const [x0, y0, x1, y1] = area;
  pen.flat(ground, x0, y0, x1 - x0, y1 - y0);
  eachCell(area, s * 0.6, s * 1.9, true, (x, y, i) => {
    if (i === 0) {
      pen.flat(mark, x0, y - s * 0.42, x1 - x0, s * 0.84);
      pen.flat(second, x0, y + s * 0.62, x1 - x0, s * 0.16);
      pen.flat(second, x0, y - s * 0.78, x1 - x0, s * 0.16);
    }
  });
  eachCell(area, s * 0.6, s * 1.9, true, (x, y) => {
    pen.disc(ground, x, y, s * 0.19);
    pen.flat(mark, x - s * 0.05, y + s * 0.84, s * 0.1, s * 0.26);
  });
};

/** Crenellated steps */
const printSteps: Print = (pen, [ground, mark, second], area, s) => {
  const [x0, y0, x1, y1] = area;
  pen.flat(ground, x0, y0, x1 - x0, y1 - y0);
  eachCell(area, s, s * 0.9, false, (x, y, i, j) => {
    const tone = j & 1 ? second : mark;
    for (const [k, w] of [0.9, 0.56, 0.22].entries()) pen.flat(tone, x - (s * w) / 2, y + s * (0.12 - k * 0.18), s * w, s * 0.2);
  });
};

// ── The village. A house stands with its legs in the water at y = 0. ─────────

interface Village {
  look: Look;
  line: string;
  wood: string;
  plank: string;
  water: string;
  clear: string;
  depth: string;
  dark: string;
  lamp: string;
  leaf: string;
  /** Clothes and roofs that stand out from the water */
  brights: readonly string[];
}

/** Somebody from the village, standing on (x, y) */
type Somebody = (x: number, y: number, pose: Pose, more?: Partial<Wear> & { mirror?: boolean; size?: number; extra?: Extras }) => void;

const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.13, -0.48], [0.13, -0.48]], feet: [[-0.06, 0], [0.06, 0]], face: 0 };
const WAVE: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.5], [0.24, -1.02]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'laugh' };
const POINT: Pose = { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.1, -0.54], [0.32, -0.72]], feet: [[-0.08, 0], [0.08, 0]] };
const WALK: Pose = { hip: [0, -0.46], neck: [0.03, -0.77], hands: [[0.18, -0.55], [-0.14, -0.52]], feet: [[0.17, -0.01], [-0.18, -0.02]] };
const RUN: Pose = { hip: [0, -0.46], neck: [0.09, -0.76], hands: [[0.3, -0.72], [-0.18, -0.62]], feet: [[-0.28, -0.12], [0.22, 0]], mood: 'laugh' };
const CARRY: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.12, -1.06], [0.12, -1.06]], feet: [[0.14, -0.01], [-0.15, -0.01]], arms: [1, -1] };
const PERCH: Pose = { hip: [0, -0.06], neck: [-0.03, -0.38], hands: [[0.16, -0.1], [0.13, -0.13]], feet: [[0.24, 0.24], [0.19, 0.27]] };
const SIT: Pose = { hip: [0, -0.06], neck: [0, -0.38], hands: [[0.14, -0.16], [0.18, -0.14]] };
const PADDLE: Pose = { hip: [0, -0.05], neck: [0.05, -0.37], hands: [[0.2, -0.36], [0.22, -0.16]] };
const SWIM: Pose = { hip: [-0.34, 0.03], neck: [-0.04, -0.06], hands: [[0.24, -0.14], [0.2, 0.02]], nod: -0.9, mood: 'laugh' };

/** Reed in rows, inside a roof */
function thatch(pen: Pen, trace: Trace, color: string, [x0, y0, x1, y1]: Area, courses: number) {
  const { look } = pen;
  pen.form(color, trace);
  pen.clip(trace, () => {
    const h = (y1 - y0) / courses;
    const step = Math.max(0.05, 5 / pen.pixel);
    for (let j = 0; j < courses; j++) {
      const y = y1 - j * h;
      const tone = j % 2 ? light(look, color, 0.22) : color;
      pen.form(tone, (c) => {
        c.moveTo(x0, y - h * 1.2);
        for (let x = x0, k = 0; x < x1; x += step, k++) {
          c.lineTo(x, y);
          c.quadraticCurveTo(x + step / 2, y + h * 0.34, x + step, y);
        }
        c.lineTo(x1, y - h * 1.2);
        c.closePath();
      }, 0.007, deep(look, color, 0.45));
      if (pen.pixel > 150) for (let x = x0 + (j % 2) * step * 0.5; x < x1; x += step) pen.line(deep(look, color, 0.3), 0.004, [x + step * 0.5, y - h * 0.62], [x + step * 0.5, y - h * 0.1]);
    }
  });
}

type Shape = 'gable' | 'saddle' | 'tiers' | 'cone';
interface House {
  shape: Shape;
  roof: string;
  trim: string;
  print: Print;
  inks: Inks;
  floor: number;
}

function drawRoof(pen: Pen, { shape, roof, trim, print, inks, floor }: House) {
  const eave = floor - 0.2;
  if (shape === 'gable') {
    const slope = (out: number, top: number): Trace => (c) => {
      c.moveTo(-0.2 - out, eave + out * 0.5);
      c.quadraticCurveTo(-0.09 - out * 0.2, eave - 0.14, 0, eave - top);
      c.quadraticCurveTo(0.09 + out * 0.2, eave - 0.14, 0.2 + out, eave + out * 0.5);
      if (out > 0.1) for (const x of [0.22, -0.22]) c.lineTo(x, eave + 0.008);
      c.closePath();
    };
    for (const s of [-1, 1]) pen.line(trim, 0.022, [s * -0.015, eave - 0.32], [s * 0.055, eave - 0.46]);
    thatch(pen, slope(0.15, 0.39), roof, [-0.36, eave - 0.4, 0.36, eave + 0.07], 6);
    const front = slope(0.02, 0.25);
    pen.form(inks[0], front, 0.014);
    pen.clip(front, () => print(pen, inks, [-0.24, eave - 0.26, 0.24, eave + 0.02], 0.062));
    pen.stroke(trim, 0.026, (c) => {
      c.moveTo(-0.24, eave + 0.02);
      c.quadraticCurveTo(-0.1, eave - 0.14, 0, eave - 0.27);
      c.quadraticCurveTo(0.1, eave - 0.14, 0.24, eave + 0.02);
    });
  } else if (shape === 'saddle') {
    // The ridge hangs like a rope between two high ends
    const trace: Trace = (c) => {
      c.moveTo(-0.31, eave + 0.04);
      c.quadraticCurveTo(-0.34, eave - 0.16, -0.45, eave - 0.36);
      c.quadraticCurveTo(0, eave - 0.16, 0.45, eave - 0.36);
      c.quadraticCurveTo(0.34, eave - 0.16, 0.31, eave + 0.04);
      c.closePath();
    };
    thatch(pen, trace, roof, [-0.47, eave - 0.37, 0.47, eave + 0.04], 6);
    pen.stroke(trim, 0.03, (c) => {
      c.moveTo(-0.46, eave - 0.37);
      c.quadraticCurveTo(0, eave - 0.165, 0.46, eave - 0.37);
    });
    for (const s of [-1, 1]) pen.ball(trim, s * 0.46, eave - 0.37, 0.022);
  } else if (shape === 'tiers') {
    for (const [w, y, h, top] of [[0.36, 0.04, 0.15, 0.2], [0.24, -0.1, 0.24, 0.03]]) {
      const trace: Trace = (c) => {
        c.moveTo(-w, eave + y);
        c.quadraticCurveTo(-top - (w - top) * 0.25, eave + y - h * 0.5, -top, eave + y - h);
        c.lineTo(top, eave + y - h);
        c.quadraticCurveTo(top + (w - top) * 0.25, eave + y - h * 0.5, w, eave + y);
        c.closePath();
      };
      thatch(pen, trace, w > 0.3 ? roof : trim, [-w, eave + y - h, w, eave + y], w > 0.3 ? 3 : 4);
    }
    pen.line(roof, 0.022, [0, eave - 0.34], [0, eave - 0.42]);
    pen.ball(roof, 0, eave - 0.42, 0.02);
  } else {
    const trace: Trace = (c) => {
      c.moveTo(-0.34, eave + 0.05);
      c.quadraticCurveTo(-0.13, eave - 0.1, 0, eave - 0.38);
      c.quadraticCurveTo(0.13, eave - 0.1, 0.34, eave + 0.05);
      c.quadraticCurveTo(0, eave + 0.11, -0.34, eave + 0.05);
    };
    thatch(pen, trace, roof, [-0.36, eave - 0.38, 0.36, eave + 0.08], 6);
    pen.form(trim, (c) => {
      c.moveTo(-0.055, eave - 0.27);
      c.quadraticCurveTo(-0.02, eave - 0.34, 0, eave - 0.44);
      c.quadraticCurveTo(0.02, eave - 0.34, 0.055, eave - 0.27);
      c.closePath();
    });
  }
}

/** Legs, floor and ladder */
function drawFrame(pen: Pen, { wood, plank, line }: Village, floor: number, ladder: -1 | 0 | 1) {
  const legs = [-0.3, -0.18, -0.06, 0.06, 0.18, 0.3];
  pen.line(deep(pen.look, wood, 0.3), 0.012, [-0.3, floor * 0.9], [0.3, floor * 0.25]);
  pen.line(deep(pen.look, wood, 0.3), 0.012, [0.3, floor * 0.9], [-0.3, floor * 0.25]);
  for (const [i, x] of legs.entries()) pen.poly(i % 2 ? wood : deep(pen.look, wood, 0.18), [[x - 0.011, floor], [x + 0.011, floor], [x * 1.04 + 0.01, 0.03], [x * 1.04 - 0.01, 0.03]], 0.008);
  pen.box(plank, -0.38, floor - 0.004, 0.76, 0.03, 0.004, 0.012);
  if (pen.pixel > 130) for (let i = 0; i < 9; i++) pen.line(line, 0.004, [-0.32 + i * 0.08, floor], [-0.32 + i * 0.08, floor + 0.024]);
  if (ladder) {
    const [x0, x1] = [ladder * 0.31, ladder * 0.4];
    const count = Math.max(3, Math.round((0.05 - floor) / 0.045));
    for (const dx of [-0.032, 0.032]) pen.line(line, 0.022, [x0 + dx, floor - 0.05], [x1 + dx, 0.06]);
    for (const dx of [-0.032, 0.032]) pen.line(light(pen.look, wood, 0.3), 0.011, [x0 + dx, floor - 0.05], [x1 + dx, 0.06]);
    for (let i = 0; i < count; i++) {
      const [x, y] = between([x0, floor], [x1, 0.06], (i + 0.5) / count);
      pen.line(light(pen.look, wood, 0.3), 0.011, [x - 0.036, y], [x + 0.036, y]);
    }
  }
}

/** The house again in the water, as broken bands */
function drawMirror(pen: Pen, village: Village, house: House, depth: number) {
  const { look, water, wood } = village;
  const eave = 0.2 - house.floor;
  const gap = Math.max(0.034, 4 / pen.pixel);
  const tint = (color: string) => lerpColor(color, water, look.single ? 0.55 : 0.42);
  for (let y = gap * 0.6, k = 0; y < depth; y += gap, k++) {
    const height = (y / depth) * (eave + 0.36);
    const shake = ((k * 7) % 5) * 0.009 - 0.018;
    const thick = gap * 0.56;
    if (height < -house.floor - 0.02) for (const x of [-0.3, -0.18, -0.06, 0.06, 0.18, 0.3]) pen.flat(tint(wood), x - 0.02 + shake, y, 0.04, thick, thick / 2);
    else {
      const half = height < eave ? 0.25 : 0.34 * (1 - (height - eave) / 0.38) + 0.02;
      const tone = tint(height < eave - 0.02 ? house.inks[0] : house.roof);
      const cut = ((k * 5) % 7) / 7 - 0.5;
      pen.flat(tone, -half + shake, y, half * (1 + cut * 0.6) - 0.012, thick, thick / 2);
      pen.flat(tone, half * cut * 0.6 + shake + 0.012, y, half * (1 - cut * 0.6) - 0.012, thick, thick / 2);
    }
  }
}

/** A tree that stands in the water on its roots */
function drawTree(pen: Pen, { look, wood, leaf }: Village, tall: number, sway: number) {
  const top = -tall - 0.26;
  const lean = (sway - 0.5) * 0.1;
  for (const [x, out] of [[-0.13, -0.07], [-0.06, -0.04], [0.05, 0.03], [0.12, 0.07]]) pen.limb(wood, [[x, 0.03], [out, -tall * 0.75], [0, -tall - 0.04]], [0.007, 0.009, 0.012], 0.008);
  pen.limb(wood, [[0, -tall], [lean, top]], [0.017, 0.01], 0.009);
  for (const [k, [x, y, r]] of [[-0.11, 0.02, 0.085], [0.12, -0.01, 0.08], [0, -0.09, 0.1], [0.02, 0.05, 0.07]].entries()) {
    const tone = k % 2 ? light(look, leaf, 0.14) : leaf;
    pen.form(tone, (c) => {
      for (let i = 0; i < 9; i++) c.arc(...polar(r * 0.8, (i / 9) * TAU, lean + x, top + y), r * 0.36, (i / 9) * TAU - 1.2, (i / 9) * TAU + 1.2);
      c.closePath();
    }, 0.009);
    for (let i = 0; i < 5; i++) pen.disc(light(look, tone, 0.25), ...polar(r * 0.5, i * 1.3 + k, lean + x, top + y), 0.017, 0.009, i);
  }
}

function drawBoat(pen: Pen, color: string, trim: string, long: number) {
  const { look } = pen;
  const trace: Trace = (c) => {
    c.moveTo(-long * 0.56, -0.075);
    c.quadraticCurveTo(-long * 0.36, -0.03, 0, -0.026);
    c.quadraticCurveTo(long * 0.36, -0.03, long * 0.56, -0.075);
    c.quadraticCurveTo(long * 0.44, 0.045, long * 0.2, 0.045);
    c.lineTo(-long * 0.2, 0.045);
    c.quadraticCurveTo(-long * 0.44, 0.045, -long * 0.56, -0.075);
  };
  pen.form(color, trace, 0.014);
  pen.clip(trace, () => {
    pen.stroke(trim, 0.017, (c) => {
      c.moveTo(-long * 0.56, -0.05);
      c.quadraticCurveTo(-long * 0.36, -0.004, 0, 0);
      c.quadraticCurveTo(long * 0.36, -0.004, long * 0.56, -0.05);
    });
    pen.flat(deep(look, color, 0.3), -long, 0.028, long * 2, 0.03);
  });
}

function drawDuck(pen: Pen, body: string, head: string, bill: string, swims = true) {
  const { look } = pen;
  if (!swims) for (const x of [-0.05, 0.1]) pen.line(bill, 0.05, [x, -0.05], [x, 0.06], [x + 0.08, 0.06]);
  pen.blob(body, [[-0.5, -0.42], [-0.2, -0.32], [0.16, -0.34], [0.34, -0.18], [0.22, 0], [-0.22, 0], [-0.42, -0.14]], 0.05);
  pen.blob(deep(look, body, 0.22), [[-0.3, -0.24], [0, -0.28], [0.12, -0.14], [-0.12, -0.08]], 0);
  pen.limb(head, [[0.22, -0.24], [0.28, -0.42], [0.3, -0.54]], [0.1, 0.075, 0.13]);
  pen.poly(bill, [[0.4, -0.6], [0.62, -0.5], [0.4, -0.46]], 0.04);
  pen.disc(distinct(head, [look.ink, look.pale], 90), 0.33, -0.58, 0.03);
}

function drawFish(pen: Pen, color: string, mark: string) {
  pen.form(color, (c) => {
    c.moveTo(0.5, 0);
    c.quadraticCurveTo(0.18, -0.3, -0.24, -0.06);
    c.lineTo(-0.5, -0.22);
    c.lineTo(-0.42, 0);
    c.lineTo(-0.5, 0.22);
    c.lineTo(-0.24, 0.06);
    c.quadraticCurveTo(0.18, 0.3, 0.5, 0);
  }, 0);
  for (const x of [-0.04, 0.12]) pen.line(mark, 0.05, [x, -0.11], [x - 0.03, 0.11]);
  pen.disc(mark, 0.32, -0.03, 0.035);
}

/** What goes on in, below and in front of a house. The pen stands on the water in the middle of the house. */
interface Spot {
  pen: Pen;
  village: Village;
  house: House;
  who: Somebody;
  own: readonly number[];
}
interface Story {
  shape?: Shape;
  /** The front wall is open and shows a dark room */
  open?: boolean;
  /** No walls at all */
  hall?: boolean;
  ladder?: -1 | 0 | 1;
  below?: (spot: Spot) => void;
  inside?: (spot: Spot) => void;
  porch?: (spot: Spot) => void;
  water?: (spot: Spot) => void;
}

const oar = (color: string, turn: number, long = 0.9) => (pen: Pen) => pen.at(0, 0, 1, (p) => {
  p.line(p.look.ink, 0.06, [0, -long * 0.35], [0, long * 0.55]);
  p.line(color, 0.032, [0, -long * 0.35], [0, long * 0.55]);
  p.ball(color, 0, long * 0.62, 0.06, 0.13);
}, turn);

const splash = (pen: Pen, color: string, x: number, y: number, r: number) => {
  for (const [dx, h] of [[-1, 0.7], [-0.55, 1.2], [0, 1.5], [0.55, 1.15], [1, 0.75]]) pen.curve(color, r * 0.22, [[x + dx * r * 0.5, y], [x + dx * r * 0.85, y - h * r * 0.6], [x + dx * r * 1.25, y - h * r]]);
};

const STORIES: readonly Story[] = [
  { // Grandmother fishes from the bed
    shape: 'gable', open: true, ladder: -1,
    inside: ({ pen, village, house, who }) => {
      const { look, line, wood } = village;
      const y = house.floor;
      pen.box(wood, -0.2, y - 0.12, 0.022, 0.12, 0, 0.008);
      pen.box(look.pale, -0.18, y - 0.1, 0.1, 0.05, 0.016, 0.008);
      who(-0.075, y - 0.03, { hip: [0, -0.02], neck: [-0.06, -0.33], hands: [[0.26, -0.2], [0.3, -0.16]], mood: 'smile' }, {
        size: 1.05,
        style: 2, hair: lerpColor(look.ink, look.pale, 0.78), hat: 'none', child: false, build: 1.2,
        extra: { head: (p) => p.arc(line, 0.09, 0.72, 0, 0.24) },
      });
      pen.box(near(look, 8, 0.52), -0.16, y - 0.056, 0.35, 0.056, [0.02, 0.03, 0, 0], 0.01);
      for (let i = 0; i < 8; i++) pen.flat(i % 2 ? near(look, 45, 0.78) : look.pale, -0.135 + i * 0.04, y - 0.046 + (i % 2) * 0.02, 0.026, 0.018);
      pen.box(wood, 0.18, y - 0.08, 0.022, 0.08, 0, 0.008);
    },
    porch: ({ pen, village, house }) => {
      const { line, look } = village;
      const y = house.floor;
      pen.curve(line, 0.011, [[-0.06, y - 0.07], [0.2, y - 0.13], [0.48, y - 0.15]]);
      pen.line(look.pale, 0.006, [0.48, y - 0.15], [0.48, 0.1]);
      pen.ball(near(look, 8, 0.55), 0.48, 0.105, 0.02, 0.02, 0, 0.007);
    },
  },
  { // The school has oars
    shape: 'saddle', hall: true, ladder: 0,
    inside: ({ pen, village, house, who }) => {
      const { look, line, plank } = village;
      const y = house.floor;
      pen.box(deep(look, near(look, 150, 0.3), 0.3), -0.12, y - 0.175, 0.3, 0.1, 0.006, 0.012);
      pen.curve(look.pale, 0.009, [[-0.08, y - 0.12], [-0.05, y - 0.15], [-0.01, y - 0.12], [0.03, y - 0.15], [0.07, y - 0.12]]);
      pen.curve(look.pale, 0.007, [[0.1, y - 0.14], [0.13, y - 0.13], [0.15, y - 0.14]]);
      who(-0.25, y, POINT, { hat: 'none', child: false, extra: { held: [null, (p) => p.line(line, 0.03, [0, 0], [0.3, -0.12])] } });
      pen.flat(plank, -0.14, y - 0.045, 0.46, 0.012);
    },
    porch: ({ village, house, who }) => {
      const y = house.floor;
      for (let k = 0; k < 4; k++) who(-0.12 + k * 0.125, y - 0.012, { ...PADDLE, feet: PERCH.feet, face: -1, legs: [1, 1], hands: [[-0.2, -0.3], [-0.14, -0.12]], mood: k % 2 ? 'laugh' : 'smile' }, { child: true, size: 0.86, legs: 'shorts', extra: { held: [null, oar(light(village.look, village.wood, 0.4), 0.3, 1.5 - house.floor * 2)] } });
    },
  },
  { // The shop comes by boat
    shape: 'tiers', ladder: 1,
    porch: ({ house, who }) => who(-0.02, house.floor, WAVE, {}),
    water: ({ pen, village, who }) => {
      const { look, brights, line } = village;
      pen.at(0.02, 0.2, 1, (b) => {
        who(-0.33, -0.005, PADDLE, { hat: 'cone', child: false, extra: { held: [null, oar(light(look, village.wood, 0.4), 0.25, 1.1)] } });
        b.box(village.wood, -0.17, -0.27, 0.014, 0.24, 0, 0.008);
        b.box(village.wood, 0.26, -0.27, 0.014, 0.24, 0, 0.008);
        // Goods
        for (const [k, x] of [-0.12, -0.03, 0.06, 0.15, 0.23].entries()) {
          b.ball(nth(brights, k * 2 + 1), x, -0.07, 0.042, 0.034, 0, 0.01);
          b.ball(nth(brights, k + 2), x + 0.03, -0.1, 0.03, 0.03, 0, 0.01);
        }
        for (const [k, x] of [-0.1, 0, 0.1, 0.19].entries()) {
          b.line(line, 0.006, [x, -0.26], [x, -0.22]);
          if (k % 2) b.ball(near(look, 45, 0.7), x, -0.195, 0.026, 0.026, 0, 0.01);
          else b.box(nth(brights, k + 1), x - 0.02, -0.22, 0.04, 0.05, 0.012, 0.01);
        }
        for (let i = 0; i < 7; i++) b.form(i % 2 ? look.pale : near(look, 10, 0.5), (c) => {
          const [a, e] = [-0.22 + i * 0.077, -0.22 + (i + 1) * 0.077];
          c.moveTo(a * 0.86 + 0.01, -0.33);
          c.lineTo(e * 0.86 + 0.01, -0.33);
          c.lineTo(e, -0.265);
          c.quadraticCurveTo((a + e) / 2, -0.235, a, -0.265);
          c.closePath();
        }, 0.008, line);
        drawBoat(b, near(look, 30, 0.42), near(look, 45, 0.75), 1);
      });
    },
  },
  { // Ducks live downstairs
    shape: 'gable', ladder: 0,
    below: ({ pen, village, house }) => {
      const { look, plank, line, lamp, wood } = village;
      const y = house.floor;
      const deck = Math.min(-0.03, y * 0.16);
      pen.flat(lerpColor(look.ink, lamp, 0.24), -0.29, y, 0.58, deck - y);
      for (const x of [-0.18, 0.12]) pen.box(lerpColor(look.pale, near(look, 45, 0.8), 0.4), x, y + 0.045, 0.06, 0.05, 0, 0.012);
      for (const x of [-0.15, 0.15]) pen.disc(near(look, 200, 0.5), x, y + 0.07, 0.014);
      pen.line(line, 0.006, [0, y], [0, y + 0.05]);
      pen.poly(lamp, [[-0.035, y + 0.08], [-0.015, y + 0.045], [0.015, y + 0.045], [0.035, y + 0.08]], 0.009);
      pen.box(plank, -0.33, deck, 0.66, 0.026, 0, 0.01);
      const drake = [look.pale, near(look, 145, 0.42), near(look, 38, 0.7)] as const;
      pen.at(-0.17, deck, 0.13, (d) => drawDuck(d, drake[0], drake[1], drake[2], false), 0, false, 0.05);
      pen.at(0.19, deck, 0.13, (d) => drawDuck(d, near(look, 28, 0.56), near(look, 28, 0.56), drake[2], false), 0, true, 0.05);
      pen.box(wood, -0.05, deck - 0.03, 0.1, 0.03, 0, 0.009);
      for (const [x, k] of [[-0.02, 0], [0.02, 1]]) pen.disc(k ? near(look, 8, 0.55) : look.pale, x, deck - 0.036, 0.014, 0.01);
    },
    porch: ({ house, who }) => who(0.27, house.floor, PERCH, { child: true, mirror: true }),
    water: ({ pen, village }) => {
      const { look } = village;
      for (const [k, x] of [0.02, 0.12, 0.21, 0.29].entries()) pen.at(x - 0.1, 0.13 + (k % 2) * 0.012, k ? 0.07 : 0.12, (d) => drawDuck(d, k ? near(look, 48, 0.82) : near(look, 28, 0.56), k ? near(look, 48, 0.82) : near(look, 28, 0.56), near(look, 30, 0.62)), 0, true, 0.06);
    },
  },
  { // A friend comes swimming
    shape: 'cone', ladder: 1,
    porch: ({ house, who }) => who(0.24, house.floor, WAVE, { child: true, hat: 'band' }),
    water: ({ pen, village, who }) => {
      const { look } = village;
      who(-0.03, 0.17, SWIM, { child: true, size: 1.35, hat: 'none', top: near(look, 48, 0.76), sleeve: 0 });
      for (const [x, w] of [[-0.2, 0.12], [0.03, 0.18]]) pen.line(look.pale, 0.012, [x - w / 2, 0.19], [x + w / 2, 0.19]);
      splash(pen, look.pale, -0.12, 0.17, 0.04);
      for (const k of [1, 2, 3]) pen.line(look.pale, 0.008, [-0.16 - k * 0.07, 0.2 - 0.012 * k], [-0.12 - k * 0.07, 0.2 - 0.012 * k]);
    },
  },
  { // Nets dry, and the cat counts the fish
    shape: 'saddle', ladder: -1,
    porch: ({ pen, village, house, who }) => {
      const { look, line, wood } = village;
      const y = house.floor;
      pen.line(wood, 0.018, [0.37, y], [0.4, y - 0.3]);
      pen.line(wood, 0.018, [0.1, y], [0.09, y - 0.3]);
      const net: Trace = (c) => {
        c.moveTo(0.09, y - 0.28);
        c.quadraticCurveTo(0.25, y - 0.2, 0.4, y - 0.28);
        c.quadraticCurveTo(0.38, y - 0.08, 0.33, y + 0.07);
        c.quadraticCurveTo(0.22, y + 0.11, 0.12, y + 0.05);
        c.closePath();
      };
      pen.form(withAlpha(look.pale, 0.3), net, 0.008, look.pale);
      pen.clip(net, () => {
        for (let i = -6; i < 14; i++) for (const s of [-1, 1]) pen.line(look.pale, 0.006, [0.1 + i * 0.045, y - 0.3], [0.1 + i * 0.045 + s * 0.3, y + 0.12]);
      });
      for (let k = 0; k < 5; k++) pen.ball(near(look, 14, 0.56), 0.13 + k * 0.05, y + 0.06 + Math.sin(k * 0.8) * 0.022, 0.014, 0.014, 0, 0.006);
      who(-0.06, y, POINT, { hat: 'cone', child: false });
      pen.at(-0.24, y, 0.1, (cat) => {
        const fur = distinct(village.water, [near(look, 24, 0.62), look.pale], 80);
        cat.limb(fur, [[-0.35, -0.05], [-0.7, -0.2], [-0.7, -0.7]], [0.09, 0.08, 0.05]);
        cat.blob(fur, [[0, -0.85], [0.3, -0.5], [0.36, 0], [-0.36, 0], [-0.32, -0.5]], 0.08);
        for (const s of [-1, 1]) cat.poly(fur, [[s * 0.08, -1.2], [s * 0.34, -1.5], [s * 0.38, -1.02]], 0.08);
        cat.ball(fur, 0, -1, 0.38, 0.32, 0, 0.08);
        for (const s of [-1, 1]) cat.disc(line, s * 0.15, -1.02, 0.055, 0.075);
        cat.disc(near(look, 350, 0.6), 0, -0.9, 0.05, 0.035);
        cat.curve(line, 0.035, [[-0.12, -0.84], [-0.05, -0.8], [0, -0.87], [0.05, -0.8], [0.12, -0.84]]);
      });
    },
  },
  { // Washing day, and a hammock below the floor
    shape: 'tiers', ladder: 0,
    below: ({ pen, village, house, who }) => {
      const y = house.floor;
      const low = Math.min(-0.03, y * 0.22);
      pen.stroke(village.line, 0.02, (c) => {
        c.moveTo(-0.29, y + 0.03);
        c.quadraticCurveTo(0, low * 2 - y * 0.6, 0.29, y + 0.03);
      });
      who(0.05, (y + low) / 2 + 0.03, { hip: [0.1, 0.02], neck: [-0.2, -0.05], hands: [[-0.1, 0.06], [0.02, -0.02]], feet: [[0.42, -0.1], [0.46, -0.06]], legs: [-1, -1], mood: 'sleep', nod: 0.5 }, { size: 0.9, hat: 'none' });
      pen.form(near(village.look, 45, 0.74), (c) => {
        c.moveTo(-0.24, y + 0.06);
        c.quadraticCurveTo(0, low * 1.5 - y * 0.35, 0.24, y + 0.06);
        c.quadraticCurveTo(0, low * 2 - y * 0.6 + 0.04, -0.24, y + 0.06);
      }, 0.01);
    },
    porch: ({ pen, village, house, who, own }) => {
      const { look, line, brights } = village;
      const y = house.floor - 0.18;
      pen.line(village.wood, 0.016, [0.56, 0.03], [0.55, y - 0.04]);
      pen.stroke(line, 0.007, (c) => {
        c.moveTo(0.2, y);
        c.quadraticCurveTo(0.4, y + 0.05, 0.55, y);
      });
      for (const [k, x] of [0.27, 0.36, 0.45].entries()) {
        const color = nth(brights, k + own[2] * 6);
        const top = y + 0.03 - Math.abs(k - 1) * 0.008;
        if (k === 1) pen.poly(color, [[x - 0.03, top], [x + 0.03, top], [x + 0.036, top + 0.09], [x + 0.008, top + 0.09], [x, top + 0.03], [x - 0.008, top + 0.09], [x - 0.036, top + 0.09]], 0.01);
        else {
          pen.poly(color, [[x - 0.05, top + 0.016], [x - 0.02, top], [x + 0.02, top], [x + 0.05, top + 0.016], [x + 0.04, top + 0.045], [x + 0.026, top + 0.036], [x + 0.026, top + 0.1], [x - 0.026, top + 0.1], [x - 0.026, top + 0.036], [x - 0.04, top + 0.045]], 0.01);
          pen.line(look.pale, 0.012, [x - 0.02, top + 0.06], [x + 0.02, top + 0.06]);
        }
      }
      who(0.22, house.floor, { ...WAVE, hands: [[0.12, -1.1], [0.24, -1]], face: 1, arms: [-1, -1], mood: 'smile' }, { hat: 'scarf', child: false });
    },
  },
  { // The wall is not ready yet
    shape: 'gable', open: true, ladder: 1,
    inside: ({ pen, house, village }) => {
      const y = house.floor;
      const part: Trace = (c) => {
        c.moveTo(-0.2, y);
        c.lineTo(-0.2, y - 0.18);
        c.lineTo(-0.06, y - 0.18);
        c.lineTo(-0.03, y - 0.12);
        c.lineTo(0.03, y - 0.09);
        c.lineTo(0.05, y);
        c.closePath();
      };
      pen.form(house.inks[0], part, 0.01);
      pen.clip(part, () => house.print(pen, house.inks, [-0.2, y - 0.19, 0.2, y], 0.05));
      for (let k = 0; k < 4; k++) pen.line(village.lamp, 0.01, [0.02 + k * 0.012, y - 0.1 + k * 0.022], [0.1 + k * 0.012, y - 0.13 + k * 0.026]);
    },
    porch: ({ house, who }) => {
      who(0.13, house.floor, { ...POINT, hands: [[0.24, -0.62], [0.26, -0.78]] }, { mirror: true, child: false, hat: 'flower' });
      who(-0.29, house.floor, PERCH, { child: true, mirror: true });
    },
  },
  { // Jump!
    shape: 'cone', ladder: -1,
    porch: ({ pen, village, house, who }) => {
      const y = house.floor;
      who(0.16, y, { ...WAVE, face: 1, hands: [[-0.2, -0.98], [0.22, -1.02]] }, { child: true });
      who(0.5, y * 0.55 - 0.02, { hip: [0, -0.34], neck: [0.02, -0.62], hands: [[-0.26, -0.76], [0.26, -0.8]], feet: [[-0.16, -0.16], [0.18, -0.2]], face: 0, arms: [1, -1], legs: [1, -1], mood: 'laugh' }, { child: true, legs: 'shorts' });
      splash(pen, village.look.pale, 0.53, 0.1, 0.055);
    },
  },
];

const WEAVES: readonly Print[] = [printBasket, printHerring, printDiamonds, printSteps, printTeeth, printChevrons, printChecks, printBands];

function drawHouse(spot: Spot, story: Story) {
  const { pen, village, house, who, own } = spot;
  const { look, line, wood, dark, lamp } = village;
  const y = house.floor;
  drawFrame(pen, village, y, story.ladder ?? 1);
  story.below?.(spot);
  const wall: Trace = (c) => c.rect(-0.23, y - 0.21, 0.46, 0.21);
  if (story.hall) {
    pen.flat(lerpColor(dark, lamp, 0.2), -0.27, y - 0.19, 0.54, 0.16);
    for (const x of [-0.27, 0.27]) pen.box(wood, x - 0.012, y - 0.2, 0.024, 0.2, 0, 0.01);
    story.inside?.(spot);
  } else if (story.open) {
    pen.form(lerpColor(dark, lamp, 0.24), wall, 0.014);
    story.inside?.(spot);
    for (const x of [-0.23, 0.23]) pen.box(wood, x - 0.014, y - 0.2, 0.028, 0.2, 0, 0.01);
  } else {
    pen.form(house.inks[0], wall, 0.014);
    pen.clip(wall, () => house.print(pen, house.inks, [-0.23, y - 0.21, 0.23, y], 0.058));
    // A door with a curtain, and a window with somebody or a pot in it
    const door = own[0] < 0.5 ? -0.13 : 0.03;
    pen.box(dark, door, y - 0.155, 0.1, 0.155, 0.004, 0.014);
    pen.poly(house.trim, [[door, y - 0.155], [door + 0.05, y - 0.155], [door + 0.03, y - 0.06], [door + 0.012, y - 0.02], [door, y - 0.02]], 0.007);
    const sill = own[0] < 0.5 ? 0.06 : -0.17;
    pen.box(own[1] < 0.5 ? lamp : dark, sill, y - 0.14, 0.1, 0.075, 0, 0.014);
    if (own[1] < 0.5) pen.clip((c) => c.rect(sill, y - 0.14, 0.1, 0.075), () => who(sill + 0.05, y + 0.022, STAND, { extra: {}, size: 0.95 }));
    else {
      pen.box(near(look, 16, 0.5), sill + 0.03, y - 0.098, 0.04, 0.034, 0.008, 0.008);
      for (const dx of [-0.02, 0, 0.02]) pen.disc(village.leaf, sill + 0.05 + dx, y - 0.108 - Math.abs(dx) * -0.4, 0.016, 0.018);
    }
    pen.line(line, 0.02, [sill - 0.008, y - 0.062], [sill + 0.108, y - 0.062]);
  }
  drawRoof(pen, house);
  story.porch?.(spot);
}

// scheme-mode: semantic — bg tints the water, foregrounds for roofs, walls and clothes
export const stiltHouseLagoon: PatternGenerator = {
  name: 'stilt-house-lagoon',
  displayName: 'Stilt House Lagoon',
  description:
    'A village on thin legs in a green lagoon: steep reed roofs, woven walls, ladders into the water, a shop that comes by boat, a school with oars, a grandmother who fishes from her bed, and ducks that live downstairs.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const houseSize = getParam(options, paramDefs, 'houseSize');
    const stilts = getParam(options, paramDefs, 'stilts');
    const lagoon = getParam(options, paramDefs, 'lagoon');
    const place = forkPlaces(rand);
    const crowd = forkPlaces(rand);
    const scene = rolls(place(0), 10);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.485, 112);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const green = single ? look.brights[0] : near(look, 158, 0.5);
    const water = toned(look, lerpColor(green, bg, 0.2), night ? 0.3 : 0.66);
    const colors = look.brights.map((color) => toned(look, single ? color : lerpColor(color, ink, 0.05), night ? 0.56 : 0.5));
    const clearOfWater = colors.filter((color) => distinct(water, [color], 95) === color && contrastRatio(color, water) >= 1.18);
    const brights = clearOfWater.length > 1 ? clearOfWater : [toned(look, colors[0], 0.24), toned(look, colors[colors.length - 1], 0.86), toned(look, colors[0], 0.4)];
    const wood = toned(look, lerpColor(near(look, 28, 0.4), ink, 0.2), night ? 0.5 : 0.3);
    const village: Village = {
      look,
      line: lerpColor(ink, wood, 0.12),
      wood,
      plank: toned(look, near(look, 34, 0.6), 0.7),
      water,
      clear: lerpColor(water, pale, night ? 0.14 : 0.3),
      depth: lerpColor(water, ink, 0.16),
      dark: lerpColor(ink, wood, 0.35),
      lamp: lerpColor(near(look, 46, 0.84), pale, 0.25),
      leaf: toned(look, near(look, 110, 0.44), night ? 0.5 : 0.36),
      brights,
    };

    const across = 0.93 * houseSize;
    const tall = 0.17 * stilts;
    const down = (0.75 + tall) * (0.4 + houseSize * 0.6) + 0.1;
    const [offX, offY] = [(scene[0] - 0.5) * across, 0.42 + (scene[1] - 0.5) * 0.3];
    const stride = pick([1, 2, 4, 5, 7], scene[2]);
    const bigness = 0.182 * houseSize ** 0.5;
    const from = Math.floor((-halfY - offY) / down);
    const to = Math.ceil((halfY - offY + 0.9 * houseSize) / down);

    pen.flat(water, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let row = from; row <= to; row++) {
      const level = offY + row * down;
      const shift = offX + wrapIndex(row, 2) * across * 0.5 + (place(1, row)() - 0.5) * 0.16;
      const [first, last] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const own = (col: number) => rolls(place(2, row, col), 16);

      // Clear water in long bands
      for (let k = 0; k < 9; k++) {
        const y = level - down * 0.5 + ((k + 0.3) / 9) * down;
        const spots = place(3, row, k);
        const [slide, tone] = rolls(spots, 2);
        for (let x = -Math.ceil(halfX / 0.8) - 1; x * 0.8 < halfX + 0.8; x++) {
          const long = 0.16 + frac(slide * 7 + x * 0.618 + k * 0.29) * 0.42;
          pen.flat(tone < 0.6 ? village.clear : village.depth, (x + frac(slide + (x & 1) * 0.3)) * 0.8, y, long, 0.018 + frac(slide * 5 + k * 0.4) * 0.012, 0.012);
        }
      }

      const houses = new Map<number, { house: House; story: Story }>();
      for (let col = first; col <= last + 1; col++) {
        const r = own(col);
        const serial = col + row * 3;
        const story = nth(STORIES, serial * stride + scene[3] * 45);
        const roof = nth(brights, serial * 2 + scene[4] * 12 + (r[2] < 0.3 ? 1 : 0));
        const trim = distinct(roof, [nth(brights, serial + 1 + scene[4] * 12), near(look, 45, 0.76), pale], 90);
        const wall = lerpColor(pale, near(look, 42, 0.8), single ? 0.1 : 0.45);
        const mark = distinct(wall, [nth(brights, serial * 3 + scene[5] * 9), toned(look, brights[0], 0.35), ink], 110);
        const inks: Inks = [wall, mark, distinct(mark, [nth(brights, serial + 2 + scene[6] * 9), toned(look, near(look, 28, 0.4), 0.42), ink], 70)];
        const shape = story.shape ?? pick(['gable', 'saddle', 'tiers', 'cone'] as const, r[3]);
        houses.set(col, { story, house: { shape, roof, trim, print: nth(WEAVES, serial * 3 + scene[7] * 8), inks, floor: -tall * (0.9 + r[4] * 0.25) } });
      }

      const somebody = (at: Pen, col: number, first: number): Somebody => {
        let k = first;
        return (x, y, pose, more = {}) => {
          const { mirror = false, size = 1, extra, ...wear } = more;
          const stream = crowd(row, col, k++);
          const [hat, age, pale2] = rolls(stream, 3);
          const clothes = { ...wearOf(look, stream, water, brights), hat: hat < 0.2 ? 'cone' as const : hat < 0.3 ? 'scarf' as const : hat < 0.4 ? 'flower' as const : 'none' as const, child: age < 0.3, ...wear };
          if (clothes.child) Object.assign(clothes, { hair: distinct(clothes.skin, [...look.hairs.slice(k % 3), ink], 60), style: clothes.style === 6 ? 0 : clothes.style, build: 1 });
          if (clothes.hat === 'cone') clothes.hatColor = lerpColor(near(look, 44, 0.8), pale, 0.2 + pale2 * 0.2);
          const grow = bigness * size * (clothes.child ? 0.8 : 1);
          at.at(x, y, grow / houseSize, (p) => drawPerson(p, clothes, pose, extra), 0, mirror, 0.045);
        };
      };

      // Reflections first, then bridges, then houses
      for (const [col, { house }] of houses) {
        const x = shift + col * across;
        if (Math.abs(x) > halfX + 0.6) continue;
        pen.at(x, level, houseSize, (p) => drawMirror(p, village, house, 0.3 + tall * 0.4));
      }
      for (let col = first; col <= last; col++) {
        const [kind, size, sway] = own(col).slice(13);
        if (kind < 0.45) pen.at(shift + (col + 0.5) * across, level, houseSize * (0.9 + size * 0.3), (p) => drawTree(p, village, tall, sway));
      }
      for (let col = first; col <= last; col++) {
        const [a, b] = [houses.get(col)!, houses.get(col + 1)!];
        const r = own(col);
        const [x0, x1] = [shift + (col * 1 + 0) * across + 0.36 * houseSize, shift + (col + 1) * across - 0.36 * houseSize];
        const [y0, y1] = [level + a.house.floor * houseSize, level + b.house.floor * houseSize];
        if (x1 < -halfX - 0.1 || x0 > halfX + 0.1) continue;
        const sag = 0.02;
        pen.stroke(village.line, 0.036, (c) => {
          c.moveTo(x0, y0 + 0.012);
          c.quadraticCurveTo((x0 + x1) / 2, (y0 + y1) / 2 + sag * 2, x1, y1 + 0.012);
        });
        pen.stroke(village.plank, 0.02, (c) => {
          c.moveTo(x0, y0 + 0.012);
          c.quadraticCurveTo((x0 + x1) / 2, (y0 + y1) / 2 + sag * 2, x1, y1 + 0.012);
        });
        if (r[5] < 0.62) somebody(pen, col, 60)((x0 + x1) / 2, (y0 + y1) / 2 + sag, r[5] < 0.25 ? CARRY : r[5] < 0.45 ? WALK : RUN, {
          mirror: r[6] < 0.5,
          hat: 'none',
          size: houseSize,
          child: r[5] >= 0.45,
          extra: r[5] < 0.25 ? { head: (p) => {
            p.form(near(look, 40, 0.66), (c) => {
              c.moveTo(-1.2, -1.7);
              c.lineTo(1.2, -1.7);
              c.quadraticCurveTo(0.9, -1, 0, -1);
              c.quadraticCurveTo(-0.9, -1, -1.2, -1.7);
            });
            for (const [k, dx] of [-0.7, 0, 0.7].entries()) p.ball(nth(brights, k + col), dx, -1.85 - (k % 2) * 0.2, 0.42);
          } } : undefined,
        });
      }
      for (const [col, { house, story }] of houses) {
        const x = shift + col * across;
        if (Math.abs(x) > halfX + 0.6 * houseSize) continue;
        pen.at(x, level, houseSize, (p) => {
          const spot: Spot = { pen: p, village, house, who: somebody(p, col, 0), own: own(col).slice(7) };
          drawHouse(spot, story);
          for (const leg of [-0.31, -0.06, 0.19]) p.line(village.clear, 0.011, [leg - 0.03, 0.03], [leg + 0.05, 0.03]);
        });
      }

      // Life on and below the water, between the roofs of the next row
      for (const boats of [false, true]) for (const [col, { story, house }] of houses) {
        const x = shift + col * across;
        if (Math.abs(x) > halfX + 0.7) continue;
        const r = own(col);
        const spot: Spot = { pen, village, house, who: () => undefined, own: r };
        if (story.water && boats) pen.at(x, level, 1, (p) => story.water!({ ...spot, pen: p, who: (px, py, pose, more = {}) => somebody(p, col, 30 + Math.round((px + 1) * 10))(px, py, pose, { ...more, size: (more.size ?? 1) * houseSize }) }));
        else if (!story.water && !boats && r[8] < lagoon) {
          // Fish in the clear water
          const way = r[9] < 0.5 ? 1 : -1;
          for (let k = 0; k < 5; k++) pen.at(x + way * ((k % 3) * 0.1 - 0.14), level + 0.12 + Math.floor(k / 3) * 0.055 + (k % 3) * 0.012, 0.125 - (k % 2) * 0.025, (fish) => drawFish(fish, k === 2 ? near(look, 20, 0.6) : village.depth, village.clear), 0, way < 0);
        }
        // Lily pads and a boat between two houses
        const mid = x + across / 2;
        if (r[10] < lagoon * 0.8 && !boats) for (let k = 0; k < 4; k++) {
          const [px, py] = [mid + (frac(r[11] * 9 + k * 0.38) - 0.5) * 0.4, level + 0.03 + k * 0.035];
          pen.form(village.leaf, (c) => {
            c.moveTo(px, py);
            c.ellipse(px, py, 0.05, 0.018, 0, 0.5, TAU - 0.1);
            c.closePath();
          }, 0.007);
          if (k === 1) for (const d of [-0.012, 0, 0.012]) pen.ball(k ? lerpColor(near(look, 345, 0.7), pale, 0.4) : pale, px + d, py - 0.014, 0.009, 0.017, d * 30, 0.005);
        }
        if (r[10] >= lagoon * 0.8 && boats && r[12] < 0.75) {
          const who = somebody(pen, col, 80);
          who(mid - 0.1, level + 0.13, PADDLE, { size: houseSize, extra: { held: [null, oar(light(look, wood, 0.4), 0.3, 1)] } });
          pen.at(mid, level + 0.13, 0.78, (b) => {
            b.ball(near(look, 90, 0.56), 0.16, -0.07, 0.06, 0.05, 0, 0.012);
            b.ball(near(look, 14, 0.56), 0.26, -0.06, 0.05, 0.045, 0, 0.012);
            drawBoat(b, nth(brights, col + 1), pale, 0.8);
          });
        }
      }
    }
    ctx.restore();
  },
};
