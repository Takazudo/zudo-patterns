import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs = [
  { key: 'cloudSize', label: 'Cloud Size', type: 'slider', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { key: 'layers', label: 'Layers', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  { key: 'weather', label: 'Weather', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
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
  if (hat === 'bobble') {
    pen.form(color, dome(-0.4, -1.7));
    pen.limb(light(look, color, 0.4), [[-1.02, -0.46], [0, -0.62], [1, -0.5]], [0.17, 0.17, 0.17]);
    pen.ball(light(look, color, 0.5), 0, -1.5, 0.3);
  }
  if (hat === 'hood') pen.form(color, (c) => {
    c.moveTo(front ? 0.9 : 0.72, 0.82);
    c.bezierCurveTo(1.7, -0.5, 0.9, -1.55, 0, -1.4);
    c.bezierCurveTo(-1.4, -1.5, -1.6, 0.3, -0.9, 1.05);
    c.quadraticCurveTo(-0.4, 1.1, -0.5, 0.6);
    c.bezierCurveTo(-1.05, -0.2, -0.6, -0.95, 0.1, -0.9);
    c.bezierCurveTo(0.9, -0.95, 1.1, 0, 0.6, 0.6);
    c.closePath();
  });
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

// ── Clouds. The height of a plate is one unit; a cloud has its middle at the origin. ─────────

interface Air {
  look: Look;
  sky: string;
  /** Three tones of the cloud, from light to dark */
  tones: Inks;
  line: string;
  brights: readonly string[];
  red: string;
  yellow: string;
  wood: string;
  water: string;
  /** Rings in each puff, 1 to 4 */
  rings: number;
}

/** x, y and radius */
type Puff = readonly [number, number, number];

const tracePuffs = (puffs: readonly Puff[], more = 0) => (c: Ctx) => {
  for (const [x, y, r] of puffs) {
    c.moveTo(x + r + more, y);
    c.arc(x, y, r + more, 0, TAU);
  }
};

/** Round heaps with rings, painted from the back to the front */
function drawPuffs(pen: Pen, { tones, line, rings }: Air, puffs: readonly Puff[], cut?: Trace) {
  const draw = () => {
    pen.form(tones[1], tracePuffs(puffs), 0.03, line);
    for (const [x, y, r] of puffs) {
      pen.disc(tones[2], x, y, r);
      pen.disc(tones[0], x, y - r * 0.05, r * 0.93);
      for (let k = 1; k < rings; k++) pen.disc(tones[k & 1 ? 1 : 0], x, y + r * 0.03 * k, r * (0.93 - k * 0.235));
    }
  };
  if (cut) pen.clip(cut, draw);
  else draw();
}

/** A long bar with round ends */
function drawBar(pen: Pen, { tones, rings }: Air, x: number, y: number, w: number, h: number, tone: number) {
  pen.box(tones[tone], x - w / 2, y - h / 2, w, h, h / 2, 0.022);
  if (rings > 1) pen.line(tones[tone ? 0 : 1], h * 0.2, [x - w * 0.36, y - h * 0.08], [x + w * 0.2, y - h * 0.08]);
  if (rings > 2) pen.line(tones[tone ? 0 : 1], h * 0.2, [x + w * 0.28, y - h * 0.08], [x + w * 0.34, y - h * 0.08]);
}

const EYES = (pen: Pen, { look }: Air, x: number, y: number, s: number, asleep = false) => {
  for (const side of [-1, 1]) {
    if (asleep) pen.arc(look.ink, s * 0.2, x + side * s, y - s * 0.1, s * 0.4, 0.1, Math.PI - 0.1);
    else pen.disc(look.ink, x + side * s, y, s * 0.24, s * 0.32);
    pen.disc(lerpColor(look.pale, near(look, 8, 0.6), 0.6), x + side * s * 1.7, y + s * 0.8, s * 0.42, s * 0.26);
  }
  pen.arc(look.ink, s * 0.2, x, y + s * 0.45, s * 0.42, 0.25, Math.PI - 0.25);
};

type Who = Partial<Wear> & { size?: number; mirror?: boolean; extra?: Extras };

interface Plate {
  pen: Pen;
  air: Air;
  own: readonly number[];
  who: (pen: Pen, x: number, y: number, pose: Pose, more?: Who) => void;
}

type Fall = 'rain' | 'drizzle' | 'snow' | 'hail' | 'flash' | 'sun' | 'wind' | 'socks' | 'wool' | 'none';

interface Form {
  /** Width of the plate */
  wide: number;
  fall: Fall;
  draw: (plate: Plate) => void;
  /** How far the weather falls from: bottom of the cloud */
  base?: number;
  /** Takes the place of the walker with the umbrella */
  below?: (plate: Plate) => void;
}

const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.13, -0.48], [0.13, -0.48]], feet: [[-0.06, 0], [0.06, 0]], face: 0 };
const SHELTER: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.12, -0.48], [0.13, -0.74]], feet: [[-0.06, 0], [0.06, 0]], face: 0 };
const STROLL: Pose = { hip: [0, -0.46], neck: [0.03, -0.77], hands: [[-0.14, -0.52], [0.16, -0.76]], feet: [[0.17, -0.01], [-0.18, -0.02]] };
const HOLD: Pose = { hip: [0, -0.46], neck: [-0.05, -0.77], hands: [[0.26, -0.72], [0.22, -0.62]], feet: [[0.14, 0], [-0.12, 0]], nod: -0.25, mood: 'laugh' };
const LOOK_UP: Pose = { hip: [0, -0.46], neck: [-0.02, -0.78], hands: [[-0.12, -0.5], [0.12, -0.96]], feet: [[-0.08, 0], [0.08, 0]], nod: -0.3, mood: 'open' };

function drawUmbrella(pen: Pen, color: string, second: string, closed = false) {
  const { look } = pen;
  if (closed) {
    pen.limb(color, [[0, -0.3], [0, 0.16]], [0.035, 0.02]);
    return;
  }
  pen.line(look.ink, 0.03, [0, 0.03], [0, -0.52]);
  const dome: Trace = (c) => {
    c.moveTo(-0.42, -0.36);
    c.bezierCurveTo(-0.38, -0.84, 0.38, -0.84, 0.42, -0.36);
    for (let k = 0; k < 4; k++) c.quadraticCurveTo(0.315 - k * 0.21, -0.45, 0.21 - k * 0.21, -0.36);
    c.closePath();
  };
  pen.form(color, dome);
  pen.clip(dome, () => {
    for (const s of [-1, 1]) pen.form(second, (c) => {
      c.moveTo(s * 0.21, -0.34);
      c.quadraticCurveTo(s * 0.18, -0.64, 0, -0.74);
      c.quadraticCurveTo(s * 0.02, -0.6, 0, -0.34);
    }, 0);
  });
  pen.line(look.ink, 0.03, [0, -0.72], [0, -0.79]);
}

const HEAP: readonly Puff[] = [[-0.3, 0.0, 0.12], [-0.14, -0.15, 0.15], [0.08, -0.19, 0.17], [0.27, -0.03, 0.14], [-0.4, 0.1, 0.09], [0.4, 0.09, 0.1], [-0.02, -0.02, 0.14], [-0.25, 0.1, 0.1], [0.16, 0.08, 0.12], [-0.06, 0.12, 0.1], [0.3, 0.12, 0.08]];
const FLAT_BASE: Trace = (c) => c.rect(-1, -1, 2, 1.14);

const FORMS: readonly Form[] = [
  {
    // The heap
    wide: 1.04,
    fall: 'sun',
    draw: ({ pen, air }) => {
      drawPuffs(pen, air, HEAP, FLAT_BASE);
      pen.line(air.line, 0.022, [-0.465, 0.14], [0.475, 0.14]);
    },
  },
  {
    // The tower, with a balcony
    wide: 0.84,
    fall: 'flash',
    base: 0.24,
    draw: ({ pen, air, who, own }) => {
      const anvil: Trace = (c) => {
        c.moveTo(-0.44, -0.3);
        c.bezierCurveTo(-0.2, -0.42, 0.3, -0.42, 0.5, -0.3);
        c.bezierCurveTo(0.34, -0.22, 0.24, -0.2, 0.2, -0.1);
        c.lineTo(-0.2, -0.1);
        c.bezierCurveTo(-0.22, -0.2, -0.3, -0.24, -0.44, -0.3);
      };
      pen.form(air.tones[0], anvil, 0.03, air.line);
      pen.clip(anvil, () => {
        for (let k = 0; k < air.rings + 1; k++) pen.curve(air.tones[1], 0.018, [[-0.4, -0.29 + k * 0.045], [0, -0.36 + k * 0.05], [0.46, -0.29 + k * 0.045]]);
      });
      drawPuffs(pen, air, [[-0.13, -0.12, 0.12], [0.12, -0.13, 0.12], [-0.18, 0.04, 0.13], [0.17, 0.05, 0.13], [0, -0.05, 0.13], [-0.24, 0.18, 0.12], [0.24, 0.19, 0.12], [0, 0.14, 0.16]]);
      // Door and balcony
      pen.box(air.look.ink, -0.055, -0.045, 0.11, 0.15, [0.055, 0.055, 0, 0], 0.01);
      who(pen, 0, 0.1, { ...STAND, hands: [[-0.15, -0.5], [0.2, -1]], mood: 'laugh' }, { size: 0.86 });
      pen.box(air.red, -0.12, 0.085, 0.24, 0.024, 0.008, 0.01);
      for (let k = 0; k < 6; k++) pen.line(air.red, 0.011, [-0.105 + k * 0.042, 0.03], [-0.105 + k * 0.042, 0.09]);
      pen.line(air.red, 0.016, [-0.115, 0.026], [0.115, 0.026]);
      if (own[0] < 0.6) pen.at(0.075, 0.03, 0.05, (p) => p.ball(near(air.look, 140, 0.4), 0, -0.4, 0.4, 0.5));
    },
  },
  {
    // Combed ice: hooks
    wide: 1.08,
    fall: 'wind',
    draw: ({ pen, air }) => {
      for (const [j, [x, y, s]] of [[0.02, -0.19, 0.92], [0.1, 0.0, 1.05], [-0.04, 0.16, 0.85]].entries()) {
        const count = 3 + air.rings * 2;
        // Each strand starts in the curl and ends further down in the comb
        const strands = Array.from({ length: count }, (_, k): Dot[] => {
          const t = k / (count - 1);
          const curl = 0.028 + t * 0.075;
          return [[-0.5 + t * 0.1, 0.02 + t * 0.13], [-0.22, -0.01 + t * 0.09], [0.1, -0.05 + t * 0.055], [0.25 + curl * 0.4, -0.1 + curl * 0.35], [0.25 + curl, -0.13], [0.25, -0.13 - curl], [0.25 - curl * 0.9, -0.14]].map(([a, b]): Dot => [x + a * s, y + b * s]);
        });
        for (const points of strands) pen.curve(air.line, 0.044, points);
        for (const [k, points] of strands.entries()) pen.curve(air.tones[(k + j) % 2 ? 1 : 0], 0.024, points);
      }
    },
  },
  {
    // The sheep
    wide: 0.96,
    fall: 'wool',
    base: 0.2,
    draw: ({ pen, air }) => {
      for (const x of [-0.2, -0.09, 0.12, 0.23]) pen.limb(air.look.ink, [[x, 0.08], [x + 0.01, 0.25]], [0.022, 0.018], 0);
      drawPuffs(pen, air, [[-0.24, -0.06, 0.12], [-0.1, -0.17, 0.13], [0.08, -0.18, 0.13], [0.22, -0.08, 0.12], [-0.27, 0.05, 0.1], [-0.02, -0.03, 0.13], [-0.13, 0.08, 0.11], [0.05, 0.09, 0.11], [0.21, 0.05, 0.11]]);
      const face = lerpColor(air.look.ink, air.look.pale, 0.1);
      pen.limb(face, [[0.27, -0.15], [0.18, -0.12]], [0.022, 0.032], 0.012);
      pen.ball(face, 0.35, -0.08, 0.075, 0.1, -0.35);
      for (const x of [0.345, 0.395]) pen.disc(air.look.pale, x, -0.1, 0.013, 0.017);
      pen.arc(air.look.pale, 0.008, 0.385, -0.05, 0.022, 0.2, Math.PI - 0.4);
      drawPuffs(pen, air, [[0.3, -0.19, 0.055], [0.36, -0.2, 0.05]]);
      pen.ball(air.tones[0], -0.37, -0.02, 0.045, 0.045, 0, 0.018);
    },
  },
  {
    // Layers
    wide: 1.12,
    fall: 'drizzle',
    draw: ({ pen, air }) => {
      const bars = [[0.02, -0.24, 0.5, 0], [-0.1, -0.15, 0.72, 1], [0.08, -0.06, 0.86, 0], [-0.04, 0.03, 0.9, 1], [0.07, 0.12, 0.7, 0]] as const;
      for (const [x, y, w, tone] of bars) drawBar(pen, air, x, y, w, 0.105, tone);
      pen.ball(air.yellow, 0.2, -0.33, 0.075, 0.075, 0, 0.02);
      drawBar(pen, air, 0.02, -0.24, 0.5, 0.105, 0);
    },
  },
  {
    // The one that waits for someone
    wide: 0.98,
    fall: 'drizzle',
    base: 0.32,
    draw: ({ pen, air }) => {
      const { look, wood, red } = air;
      // A lamp and a bench in the middle of the sky
      pen.line(look.ink, 0.018, [-0.38, 0.22], [-0.38, -0.26]);
      pen.poly(air.yellow, [[-0.42, -0.25], [-0.34, -0.25], [-0.355, -0.33], [-0.405, -0.33]], 0.014);
      for (const y of [-0.1, -0.03]) pen.box(wood, -0.3, y, 0.62, 0.035, 0.01, 0.012);
      for (const x of [-0.24, 0.25]) pen.line(wood, 0.024, [x, -0.1], [x, 0.24]);
      drawPuffs(pen, air, [[-0.13, -0.08, 0.11], [0.0, -0.17, 0.14], [0.14, -0.07, 0.11], [-0.16, 0.04, 0.09], [0.16, 0.04, 0.09], [0, 0, 0.14]]);
      EYES(pen, air, 0, -0.06, 0.04);
      pen.box(wood, -0.32, 0.09, 0.66, 0.045, 0.01, 0.014);
      for (const x of [-0.07, 0.06]) {
        pen.limb(look.ink, [[x, 0.1], [x + 0.05, 0.16], [x + 0.04, 0.24]], [0.014, 0.013, 0.012], 0);
        pen.ball(red, x + 0.055, 0.25, 0.034, 0.02, 0, 0.01);
      }
      // Flowers
      pen.limb(look.ink, [[0.12, 0.03], [0.2, 0.06], [0.24, 0]], [0.013, 0.012, 0.012], 0);
      for (const [x, y] of [[0.2, -0.13], [0.28, -0.15], [0.33, -0.09]]) {
        pen.line(near(look, 140, 0.4), 0.012, [0.245, 0.02], [x, y]);
        pen.ball(red, x, y, 0.032, 0.032, 0, 0.012);
        pen.disc(air.yellow, x, y, 0.012);
      }
      pen.poly(look.pale, [[0.2, -0.04], [0.3, -0.03], [0.25, 0.06]], 0.012);
    },
  },
  {
    // Bags that hang down
    wide: 1.06,
    fall: 'hail',
    draw: ({ pen, air }) => {
      const bags: Puff[] = [];
      for (let j = 0; j < 3; j++) for (let i = 0; i < 6 - j; i++) bags.push([-0.36 + j * 0.07 + i * 0.145, -0.1 + j * 0.09, 0.088 - j * 0.004]);
      drawPuffs(pen, air, bags);
      const top: Trace = (c) => {
        c.moveTo(-0.5, -0.1);
        c.bezierCurveTo(-0.46, -0.3, 0.46, -0.3, 0.5, -0.1);
        c.closePath();
      };
      pen.form(air.tones[0], top, 0.026, air.line);
      pen.clip(top, () => {
        for (let k = 0; k < air.rings; k++) pen.curve(air.tones[1], 0.018, [[-0.44, -0.13 - k * 0.012], [0, -0.225 + k * 0.034], [0.44, -0.13 - k * 0.012]]);
      });
    },
  },
  {
    // The wardrobe
    wide: 0.92,
    fall: 'socks',
    base: 0.24,
    draw: ({ pen, air }) => {
      const { look, brights } = air;
      drawPuffs(pen, air, [[-0.2, -0.2, 0.11], [0, -0.25, 0.14], [0.2, -0.19, 0.11], [-0.29, -0.06, 0.11], [0.29, -0.06, 0.11], [-0.3, 0.1, 0.11], [0.3, 0.1, 0.11], [-0.14, 0.17, 0.1], [0.14, 0.17, 0.1], [0, 0.18, 0.1]]);
      pen.box(deep(look, air.wood, 0.45), -0.19, -0.2, 0.38, 0.36, 0.015, 0.016);
      pen.line(look.pale, 0.01, [-0.18, -0.155], [0.18, -0.155]);
      for (let k = 0; k < 5; k++) {
        const color = nth(brights, k + (k > 2 ? 1 : 0));
        pen.at(-0.135 + k * 0.068, -0.15, 0.085, (p) => {
          p.line(look.pale, 0.1, [0, -0.1], [0, 0.1]);
          p.poly(k % 2 ? light(look, color, 0.45) : color, [[-0.14, 0.1], [0.14, 0.1], [0.5, 0.5], [0.36, 1.3], [0.3, k % 2 ? 2.4 : 1.8], [-0.3, k % 2 ? 2.4 : 1.8], [-0.36, 1.3], [-0.5, 0.5]], 0.12);
          p.line(deep(look, color, 0.4), 0.08, [0, 0.3], [0, 1.5]);
        });
      }
      for (const s of [-1, 1]) {
        pen.poly(air.wood, [[s * 0.19, -0.21], [s * 0.35, -0.25], [s * 0.35, 0.21], [s * 0.19, 0.165]], 0.016);
        pen.poly(light(look, air.wood, 0.25), [[s * 0.22, -0.17], [s * 0.32, -0.2], [s * 0.32, -0.02], [s * 0.22, -0.02]], 0);
        pen.poly(light(look, air.wood, 0.25), [[s * 0.22, 0.02], [s * 0.32, 0.03], [s * 0.32, 0.16], [s * 0.22, 0.13]], 0);
        pen.disc(air.yellow, s * 0.205, -0.01, 0.011);
      }
    },
  },
  {
    // Lenses
    wide: 1.06,
    fall: 'wind',
    draw: ({ pen, air }) => {
      for (const [i, [x, y, w, h]] of [[0.02, 0.1, 0.46, 0.085], [-0.03, 0.01, 0.4, 0.085], [0.03, -0.085, 0.33, 0.08], [0, -0.17, 0.24, 0.07], [0.02, -0.24, 0.14, 0.05]].entries()) {
        const lens: Trace = (c) => {
          c.moveTo(x - w, y);
          c.quadraticCurveTo(x, y - h * 2.2, x + w, y);
          c.quadraticCurveTo(x, y + h * 1.2, x - w, y);
        };
        pen.form(air.tones[i & 1], lens, 0.024, air.line);
        pen.clip(lens, () => {
          for (let k = 0; k < air.rings; k++) pen.stroke(air.tones[i & 1 ? 0 : 1], 0.014, (c) => {
            c.moveTo(x - w, y + 0.01);
            c.quadraticCurveTo(x, y - h * (1.5 - k * 0.55), x + w, y + 0.01);
          });
        });
      }
    },
  },
  {
    // The one with a window
    wide: 0.96,
    fall: 'rain',
    draw: ({ pen, air, who }) => {
      const { look, red, yellow } = air;
      drawPuffs(pen, air, HEAP.map(([x, y, r]) => [x * 0.94, y * 1.05 + 0.02, r * 1.06] as const));
      pen.box(look.pale, -0.15, -0.2, 0.3, 0.27, 0.012, 0.016);
      pen.flat(yellow, -0.13, -0.18, 0.26, 0.23);
      who(pen, 0, 0.125, { hip: [0, -0.46], neck: [0, -0.8], hands: [[-0.2, -0.72], [0.22, -0.98]], face: 0, mood: 'smile' }, { size: 1.24 });
      for (const s of [-1, 1]) pen.form(red, (c) => {
        c.moveTo(s * 0.135, -0.185);
        c.lineTo(s * 0.03, -0.185);
        c.quadraticCurveTo(s * 0.05, -0.08, s * 0.135, -0.04);
        c.closePath();
      }, 0.01);
      pen.box(look.pale, -0.165, 0.045, 0.33, 0.035, 0.008, 0.012);
      for (let k = 0; k < 5; k++) {
        pen.disc(near(look, 140, 0.4), -0.12 + k * 0.06, 0.04, 0.032, 0.026);
        pen.disc(k & 1 ? yellow : red, -0.12 + k * 0.06, 0.025, 0.014);
      }
    },
  },
  {
    // Mackerel scales
    wide: 1.1,
    fall: 'sun',
    draw: ({ pen, air }) => {
      for (let j = 0; j < 5; j++) for (let i = 0; i < 7 - (j & 1); i++) {
        const [x, y] = [-0.39 + (i + (j & 1) * 0.5) * 0.13, -0.24 + j * 0.095 + Math.sin(i * 0.9) * 0.018];
        const size = 0.058 * (1 - Math.abs(j - 2) * 0.1) * (1 - Math.abs(i - 3 + (j & 1) * 0.5) * 0.06);
        pen.form(air.tones[1], tracePuffs([[x - size * 0.6, y, size * 0.72], [x + size * 0.55, y, size * 0.75], [x, y - size * 0.4, size * 0.8]]), 0.02, air.line);
        pen.disc(air.tones[0], x, y - size * 0.34, size * 0.7);
        if (air.rings > 2) pen.disc(air.tones[1], x, y - size * 0.22, size * 0.34);
      }
    },
  },
  {
    // A small one on a lead
    wide: 0.86,
    fall: 'none',
    draw: ({ pen, air }) => {
      drawPuffs(pen, air, [[-0.17, -0.04, 0.1], [-0.05, -0.13, 0.12], [0.1, -0.09, 0.11], [0.19, 0.01, 0.09], [-0.08, 0.02, 0.1], [0.07, 0.03, 0.1]]);
      EYES(pen, air, 0.06, -0.05, 0.034);
      pen.ball(air.tones[0], -0.27, -0.1, 0.045, 0.045, 0, 0.018);
      pen.curve(air.red, 0.026, [[-0.13, 0.08], [0.0, 0.125], [0.13, 0.09]]);
      pen.ball(air.yellow, 0.0, 0.145, 0.02, 0.02, 0, 0.01);
    },
    below: ({ pen, air, who }) => {
      pen.curve(air.red, 0.012, [[0, 0.02], [0.03, 0.14], [-0.03, 0.24], [0.008, 0.3]]);
      who(pen, -0.05, 0.42, HOLD, { size: 1.1 });
      who(pen, 0.24, 0.43, LOOK_UP, { mirror: true, child: true });
      pen.ball(air.red, 0.35, 0.41, 0.02, 0.02, 0, 0.008);
    },
  },
  {
    // Waves that break
    wide: 1.12,
    fall: 'wind',
    draw: ({ pen, air }) => {
      for (const [j, y] of [-0.09, 0.08].entries()) {
        const trace: Trace = (c) => {
          c.moveTo(-0.5, y + 0.09);
          for (let k = 0; k < 4; k++) {
            const x = -0.5 + k * 0.25 + j * 0.03;
            c.bezierCurveTo(x + 0.06, y + 0.04, x + 0.03, y - 0.15, x + 0.15, y - 0.15);
            c.bezierCurveTo(x + 0.27, y - 0.15, x + 0.26, y - 0.01, x + 0.17, y - 0.02);
            c.bezierCurveTo(x + 0.13, y - 0.03, x + 0.14, y - 0.08, x + 0.18, y - 0.075);
            c.bezierCurveTo(x + 0.13, y - 0.11, x + 0.1, y - 0.02, x + 0.15, y + 0.03);
            c.bezierCurveTo(x + 0.18, y + 0.06, x + 0.22, y + 0.07, x + 0.25, y + 0.06);
          }
          c.quadraticCurveTo(0.52, y + 0.12, 0.44, y + 0.13);
          c.lineTo(-0.42, y + 0.13);
          c.closePath();
        };
        pen.form(air.tones[j], trace, 0.026, air.line);
        for (let k = 0; k < 4; k++) for (let n = 0; n < air.rings; n++) pen.arc(air.tones[j ? 0 : 1], 0.014, -0.5 + k * 0.25 + j * 0.03 + 0.155, y - 0.072, 0.066 - n * 0.02, Math.PI * 0.9, Math.PI * 1.7);
      }
    },
  },
  {
    // A ball of wool that is still being knitted
    wide: 0.94,
    fall: 'snow',
    base: 0.2,
    draw: ({ pen, air }) => {
      for (const [a, b] of [[[-0.36, -0.28], [0.2, 0.1]], [[0.36, -0.3], [-0.2, 0.08]]] as const) {
        pen.limb(air.wood, [a, b], [0.012, 0.012], 0.01);
        pen.ball(air.red, a[0], a[1], 0.026, 0.026, 0, 0.01);
      }
      const ball: Trace = (c) => c.arc(0, -0.03, 0.225, 0, TAU);
      pen.form(air.tones[0], ball, 0.03, air.line);
      pen.clip(ball, () => {
        for (const [turn, tone] of [[0.4, 1], [2.3, 2], [4.4, 1]] as const) for (let k = 0; k < 3 + air.rings; k++) {
          const [x, y] = polar(0.27, turn, 0, -0.03);
          pen.arc(air.tones[tone], 0.013, x, y, 0.09 + k * 0.034);
        }
      });
      pen.curve(air.line, 0.034, [[0.14, 0.15], [0.3, 0.17], [0.4, 0.06], [0.44, 0.15]]);
      pen.curve(air.tones[0], 0.018, [[0.14, 0.15], [0.3, 0.17], [0.4, 0.06], [0.44, 0.15]]);
    },
  },
  {
    // The whirl
    wide: 1,
    fall: 'rain',
    draw: ({ pen, air }) => {
      const arm = (turn: number, tone: number) => {
        const points: Dot[] = [];
        const widths: number[] = [];
        for (let k = 0; k <= 12; k++) {
          const t = k / 12;
          points.push([Math.cos(turn + t * 5.4) * (0.05 + t * 0.4), -0.05 + Math.sin(turn + t * 5.4) * (0.03 + t * 0.21)]);
          widths.push(0.022 + Math.sin(t * Math.PI) * 0.034);
        }
        pen.limb(air.line, points, widths.map((w) => w + 0.012), 0);
        pen.limb(air.tones[tone], points, widths, 0);
        if (air.rings > 1) pen.curve(air.tones[tone ? 0 : 1], 0.014, points.slice(2, 11));
      };
      for (const k of [0, 1, 2]) arm((k * TAU) / 3, k === 1 ? 1 : 0);
      pen.ball(air.sky, 0, -0.05, 0.045, 0.026, 0, 0.018);
    },
  },
];

function drawFall(pen: Pen, air: Air, fall: Fall, wide: number, top: number, bottom: number, amount: number, roll: number) {
  const { look } = air;
  const count = Math.round((4 + wide * 9) * amount);
  if (fall === 'none' || (count === 0 && fall !== 'sun')) return;
  const spot = (k: number): Dot => [(((k + 0.5) / count - 0.5) * wide) * 0.66, mix(top + 0.03, bottom, frac(k * 0.618 + roll))];
  const drop = lerpColor(air.sky, air.look.pale, 0.75);
  if (fall === 'sun') {
    const [x, y] = [wide * 0.5 - 0.15, -0.3];
    for (let k = 0; k < 10; k++) pen.line(air.yellow, 0.014, polar(0.085, k * 0.628, x, y), polar(0.105 + amount * 0.03, k * 0.628, x, y));
    pen.ball(air.yellow, x, y, 0.062, 0.062, 0, 0.014);
  }
  for (let k = 0; k < count; k++) {
    const [x, y] = spot(k);
    if (fall === 'rain') pen.line(drop, 0.011, [x + 0.012, y - 0.03], [x - 0.012, y + 0.03]);
    if (fall === 'drizzle') pen.line(drop, 0.011, [x, y - 0.012], [x, y + 0.006]);
    if (fall === 'snow') for (const a of [0, 1.05, 2.09]) pen.line(look.pale, 0.007, polar(0.017, a, x, y), polar(-0.017, a, x, y));
    if (fall === 'hail') pen.ball(look.pale, x, y, 0.013, 0.013, 0, 0.006);
    if (fall === 'wool') pen.arc(look.pale, 0.012, x, y, 0.014, k, k + 4.2);
    if (fall === 'wind' && k % 3 === 0) pen.curve(drop, 0.01, [[x - 0.1, y], [x - 0.02, y - 0.012], [x + 0.05, y + 0.006], [x + 0.1, y - 0.006]]);
    if (fall === 'socks' && k % 2 === 0) pen.at(x, y, 0.07, (p) => p.poly(nth(air.brights, k / 2), [[-0.18, -0.5], [0.18, -0.5], [0.2, 0.1], [0.55, 0.3], [0.5, 0.5], [-0.05, 0.5], [-0.2, 0.2]], 0.1), frac(k * 0.37) * 1.2 - 0.6);
    if (fall === 'flash' && k % 4 === 0) pen.at(x, y, 0.13, (p) => p.poly(air.yellow, [[0.1, -0.6], [-0.3, 0.1], [-0.02, 0.1], [-0.14, 0.62], [0.3, -0.14], [0.02, -0.14], [0.3, -0.6]], 0.07));
    if (fall === 'flash' && k % 4 !== 0) pen.line(drop, 0.011, [x + 0.01, y - 0.028], [x - 0.01, y + 0.028]);
  }
}

/** Hills and small things below a cloud. The ground is at `GROUND`. */
const GROUND = 0.42;
const PLATE = 0.465;

function drawGround(pen: Pen, air: Air, wide: number, kind: number, own: readonly number[]) {
  const { look } = air;
  const green = near(look, 140, 0.44);
  const w = wide / 2 + 0.02;
  const hill = (color: string, y: number, rise: number, at: number) => pen.form(color, (c) => {
    c.moveTo(-w, PLATE + 0.02);
    c.lineTo(-w, y);
    c.bezierCurveTo(-w * 0.4 + at * 0.2, y - rise, w * 0.2 + at * 0.2, y + rise * 0.4, w, y - rise * 0.5);
    c.lineTo(w, PLATE + 0.02);
    c.closePath();
  }, 0.012);
  const house = (x: number, y: number, s: number, k: number) => {
    pen.box(look.pale, x - s, y - s * 1.2, s * 2, s * 1.3, 0, 0.01);
    pen.poly(k ? air.red : air.wood, [[x - s * 1.3, y - s * 1.15], [x, y - s * 2.2], [x + s * 1.3, y - s * 1.15]], 0.01);
    pen.flat(look.ink, x - s * 0.25, y - s * 0.6, s * 0.5, s * 0.7);
  };
  const tree = (x: number, y: number, s: number) => {
    pen.line(air.wood, 0.012, [x, y], [x, y - s]);
    pen.ball(deep(look, green, 0.25), x, y - s * 1.5, s * 0.75, s, 0, 0.01);
  };
  if (kind === 0) {
    hill(light(look, green, 0.3), 0.35, 0.09, own[0]);
    for (const [k, x] of [-0.3, -0.21, 0.31].entries()) house(x * wide, 0.36 + k * 0.012, 0.028, k & 1);
    hill(green, 0.4, 0.03, own[1]);
    tree(0.38 * wide, 0.42, 0.04);
  } else if (kind === 1) {
    // Mountains
    for (const [x, h] of [[-0.3, 0.16], [0.34, 0.2], [0.12, 0.11]]) {
      const [px, r] = [x * wide, h * 0.85];
      pen.poly(lerpColor(air.wood, look.pale, 0.2), [[px - r, 0.43], [px, 0.43 - h], [px + r, 0.43]], 0.012);
      pen.facet(look.pale, [px - r * 0.3, 0.43 - h * 0.7], [px, 0.43 - h], [px + r * 0.3, 0.43 - h * 0.7], [px + r * 0.1, 0.43 - h * 0.62], [px - r * 0.08, 0.43 - h * 0.56]);
    }
    hill(green, 0.4, 0.03, own[1]);
  } else if (kind === 2) {
    // The sea with a boat
    hill(air.water, 0.355, 0.012, 0);
    pen.poly(air.red, [[-0.34 * wide, 0.35], [-0.18 * wide, 0.35], [-0.2 * wide, 0.375], [-0.32 * wide, 0.375]], 0.01);
    pen.poly(look.pale, [[-0.265 * wide, 0.34], [-0.265 * wide, 0.26], [-0.19 * wide, 0.34]], 0.01);
    for (const [x, y] of [[0.06, 0.37], [0.26, 0.38], [0.34, 0.363]]) pen.line(light(look, air.water, 0.6), 0.008, [x * wide, y], [x * wide + 0.07, y]);
    hill(near(look, 44, 0.76), 0.405, 0.02, own[1]);
  } else if (kind === 3) {
    // A row of fields
    hill(near(look, 44, 0.7), 0.35, 0.05, own[0]);
    for (let k = 0; k < 6; k++) pen.line(deep(look, near(look, 44, 0.7), 0.25), 0.008, [(-0.5 + k * 0.16) * wide, 0.42], [(-0.38 + k * 0.13) * wide, 0.36]);
    for (const x of [-0.4, -0.33, 0.4]) tree(x * wide, 0.385, 0.035);
    hill(green, 0.405, 0.02, own[1]);
  } else {
    // Roofs of a town
    for (let k = 0; k < 8; k++) {
      const [x, h] = [(-0.46 + k * 0.125) * wide, 0.07 + frac(own[0] * 7 + k * 0.618) * 0.08];
      const color = k % 3 ? light(look, nth(air.brights, k), 0.4) : look.pale;
      pen.box(color, x, 0.43 - h, 0.115 * wide, h, 0, 0.01);
      pen.poly(k & 1 ? air.red : air.wood, [[x - 0.006, 0.43 - h], [x + 0.0575 * wide, 0.38 - h], [x + 0.115 * wide + 0.006, 0.43 - h]], 0.01);
      pen.flat(look.ink, x + 0.04 * wide, 0.45 - h, 0.024, 0.024);
    }
    hill(lerpColor(look.pale, look.ink, 0.25), 0.41, 0.01, 0);
  }
}

export const cloudTypeAtlas: PatternGenerator = {
  name: 'cloud-type-atlas',
  displayName: 'Cloud Type Atlas',
  description:
    'Plates of an atlas with bold clouds, true ones and those that science left out: a sheep, a wardrobe that drops socks, one that waits with flowers, one with a window and a small one on a lead. Below each stands somebody with an umbrella.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cloudSize = getParam(options, paramDefs, 'cloudSize');
    const layers = getParam(options, paramDefs, 'layers');
    const weather = getParam(options, paramDefs, 'weather');
    const place = forkPlaces(rand);
    const crowd = forkPlaces(rand);
    const scene = rolls(place(0), 8);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.485, 112);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const colors = look.brights.map((color) => toned(look, single ? color : lerpColor(color, ink, 0.03), night ? 0.56 : 0.5));
    const blue = near(look, 215, night ? 0.4 : 0.5);
    const skies = (single
      ? [0.42, 0.56, 0.34, 0.5, 0.62].map((level) => toned(look, look.brights[0], night ? level * 0.7 : level + 0.06))
      : [blue, near(look, 165, night ? 0.38 : 0.48), near(look, 12, night ? 0.42 : 0.56), near(look, 205, night ? 0.3 : 0.62), near(look, 310, night ? 0.36 : 0.46), near(look, 44, night ? 0.5 : 0.66)]);
    const paper = night ? lerpColor(bg, pale, 0.12) : lerpColor(pale, near(look, 44, 0.8), single ? 0 : 0.16);
    const rule = distinct(paper, [lerpColor(ink, paper, 0.25), pale, ink], 90);

    pen.flat(paper, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const offY = (scene[0] - 0.5) * 1;
    const stride = pick([1, 2, 4, 7, 8], scene[1]);
    const gap = 0.055;
    const rowsFrom = Math.floor((-halfY - offY - 0.6));
    for (let row = rowsFrom; offY + row - 0.6 < halfY; row++) {
      const y = offY + row;
      if (y + 0.6 < -halfY) continue;
      const [slide] = rolls(place(1, row), 1);
      // Plates to the right and to the left of a first one
      const formAt = (col: number) => nth(FORMS, (col + row * 5) * stride + scene[2] * 60);
      const plates: { x: number; col: number }[] = [];
      for (let col = 0, x = slide * -0.9; x < halfX + 0.2; x += formAt(col).wide + gap, col++) plates.push({ x: x + formAt(col).wide / 2, col });
      for (let col = -1, x = slide * -0.9 - gap; x > -halfX - 0.2; x -= formAt(col).wide + gap, col--) plates.push({ x: x - formAt(col).wide / 2, col });
      const shown = plates.filter(({ x, col }) => Math.abs(x) < halfX + formAt(col).wide / 2 + 0.12);
      const airs = shown.map(({ col }) => {
        const own = rolls(place(2, row, col), 12);
        const sky = nth(skies, col * 2 + row * 3 + scene[3] * 30 + (own[0] < 0.3 ? 1 : 0));
        const white = lerpColor(pale, sky, 0.04);
        const rings = 1 + Math.round(layers * 3);
        const air: Air = {
          look,
          sky,
          tones: [white, lerpColor(sky, pale, night ? 0.42 : 0.5), lerpColor(sky, ink, 0.24)],
          line: lerpColor(ink, sky, 0.12),
          brights: colors,
          red: distinct(sky, [near(look, 6, 0.48), near(look, 6, 0.3), ink], 60),
          yellow: distinct(sky, [near(look, 46, 0.82), lerpColor(pale, near(look, 46, 0.8), 0.4)], 55),
          wood: near(look, 26, 0.42),
          water: near(look, 210, night ? 0.36 : 0.44),
          rings,
        };
        return { air, own };
      });
      // First all the plates, then the clouds, which may reach over the edge
      for (const [i, { x, col }] of shown.entries()) {
        const { air, own } = airs[i];
        const { wide } = formAt(col);
        const frame: Trace = (c) => c.rect(-wide / 2, -PLATE, wide, PLATE * 2);
        pen.at(x, y, 1, (p) => {
          p.form(air.sky, frame, 0.02, rule);
          p.clip(frame, () => {
            // Bands of air, one for each step of the scale
            for (let k = 0; k < 3; k++) p.flat(lerpColor(air.sky, k & 1 ? ink : pale, 0.05 + k * 0.035), -wide / 2, -PLATE + 0.2 + k * 0.2, wide, 0.5);
            drawGround(p, air, wide, Math.floor(own[1] * 5), own.slice(2));
          });
          p.stroke(rule, 0.012, frame);
          // The scale of heights
          const side = own[4] < 0.5 ? -1 : 1;
          const mark = distinct(air.sky, [pale, ink], 100);
          for (let k = 0; k < 13; k++) p.line(mark, k % 4 ? 0.006 : 0.011, [side * wide / 2, 0.3 - k * 0.06], [side * (wide / 2 - (k % 4 ? 0.03 : 0.06)), 0.3 - k * 0.06]);
          const at = -0.02 - own[5] * 0.2;
          p.facet(air.red, [side * (wide / 2 - 0.035), at], [side * (wide / 2 - 0.085), at - 0.026], [side * (wide / 2 - 0.085), at + 0.026]);
          // Two thin rules below, as if there was a name
          p.line(rule, 0.008, [-wide * 0.2, PLATE + 0.024], [wide * 0.2, PLATE + 0.024]);
        });
      }
      for (const [i, { x, col }] of shown.entries()) {
        const { air, own } = airs[i];
        const form = formAt(col);
        let k = 0;
        const who: Plate['who'] = (p, px, py, pose, more = {}) => {
          const { mirror = false, size = 1, extra, ...wear } = more;
          const stream = crowd(row, col, k++);
          const [hat, age] = rolls(stream, 2);
          const clothes = { ...wearOf(look, stream, near(look, 140, 0.44), colors), hat: hat < 0.24 ? 'hood' as const : hat < 0.4 ? 'bobble' as const : hat < 0.52 ? 'cap' as const : 'none' as const, child: age < 0.2, ...wear };
          if (clothes.child) Object.assign(clothes, { hair: distinct(clothes.skin, [...look.hairs.slice(k % 3), ink], 60), style: clothes.style === 6 ? 0 : clothes.style, build: 1 });
          p.at(px, py, 0.185 * size * (clothes.child ? 0.8 : 1), (q) => drawPerson(q, clothes, pose, extra), 0, mirror, 0.05);
        };
        const mirror = own[6] < 0.4;
        const scale = cloudSize * (0.96 + own[7] * 0.12);
        const top = (form.base ?? 0.15) * scale - 0.07;
        const plate: Plate = { pen, air, own: own.slice(8), who };
        pen.at(x, y, 1, (p) => {
          drawFall(p, air, form.fall, form.wide, top, 0.34, weather, own[9]);
          p.at(0, -0.09, scale, (q) => form.draw({ ...plate, pen: q }), 0, mirror);
          if (form.below) form.below({ ...plate, pen: p });
          else {
            const color = distinct(air.sky, [nth(colors, own[10] * 6), nth(colors, own[10] * 6 + 1), air.red, pale], 80);
            const px = (own[11] - 0.5) * form.wide * 0.36;
            const wet = form.fall !== 'wind';
            who(p, px, GROUND + 0.015, own[8] < 0.5 ? SHELTER : STROLL, {
              hat: own[8] < 0.25 ? 'hood' : 'none',
              size: 1.06,
              mirror: own[9] < 0.5,
              extra: { held: [null, (q) => q.at(0, 0, 1, (u) => drawUmbrella(u, color, light(look, color, 0.55)), wet ? 0 : 0.5)] },
            });
            if (own[10] < 0.4) who(p, px + 0.15, GROUND + 0.015, LOOK_UP, { child: true, mirror: own[9] < 0.5 });
          }
        });
      }
    }
    ctx.restore();
  },
};
