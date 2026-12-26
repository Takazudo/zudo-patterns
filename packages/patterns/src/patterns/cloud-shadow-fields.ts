import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs = [
  { key: 'landSize', label: 'Land Size', type: 'slider', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { key: 'shadows', label: 'Shadows', type: 'slider', min: 0.35, max: 1, step: 0.05, defaultValue: 0.85 },
  { key: 'villagers', label: 'Villagers', type: 'slider', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

/** One band between two zigzag lines */
function zigzagRow(ctx: Ctx, x0: number, x1: number, y: number, step: number, rise: number, thick: number) {
  const from = Math.floor(x0 / step) - 1;
  const to = Math.ceil(x1 / step) + 1;
  for (let i = from; i <= to; i++) ctx.lineTo(i * step, y + (i & 1 ? rise : 0));
  for (let i = to; i >= from; i--) ctx.lineTo(i * step, y + thick + (i & 1 ? rise : 0));
  ctx.closePath();
}

// ── Shadows. Each is built like a cloud from puffs along a few lines, about 1.2 units long. ─────────

/** x, y and radius of a puff; the puffs between two of them are filled in */
type Puff = readonly [number, number, number];

interface Shade {
  strands: readonly (readonly Puff[])[];
  /** A spot of sunlight that makes the eye */
  eye?: Puff;
}

const SHADES = {
  whale: {
    strands: [
      [[-0.52, 0.03, 0.13], [-0.34, -0.02, 0.24], [-0.06, 0, 0.28], [0.2, 0.05, 0.2], [0.42, -0.02, 0.11], [0.58, -0.15, 0.07]],
      [[0.58, -0.15, 0.06], [0.56, -0.29, 0.06], [0.46, -0.37, 0.04]],
      [[0.58, -0.15, 0.06], [0.72, -0.21, 0.06], [0.82, -0.17, 0.035]],
      [[-0.1, 0.2, 0.08], [-0.02, 0.34, 0.06], [0.08, 0.4, 0.035]],
      [[-0.36, -0.28, 0.025], [-0.37, -0.38, 0.03], [-0.46, -0.45, 0.045]],
      [[-0.36, -0.36, 0.03], [-0.3, -0.45, 0.045]],
    ],
    eye: [-0.44, -0.04, 0.032],
  },
  hand: {
    strands: [
      [[0.62, 0.3, 0.15], [0.42, 0.2, 0.17], [0.2, 0.1, 0.22], [0.1, 0, 0.2]],
      [[0.12, 0.14, 0.09], [-0.12, 0.24, 0.07], [-0.34, 0.26, 0.055]],
      [[0.06, 0.02, 0.09], [-0.22, 0.05, 0.075], [-0.52, 0.04, 0.06]],
      [[0.04, -0.08, 0.09], [-0.2, -0.16, 0.075], [-0.5, -0.24, 0.06]],
      [[0.08, -0.14, 0.09], [-0.08, -0.3, 0.07], [-0.28, -0.44, 0.055]],
      [[0.26, -0.02, 0.1], [0.3, -0.24, 0.08], [0.26, -0.42, 0.06]],
    ],
  },
  hare: {
    strands: [
      [[0.24, 0.2, 0.24], [0.08, 0.14, 0.2], [-0.12, 0, 0.13]],
      [[-0.24, -0.1, 0.15], [-0.36, -0.06, 0.1]],
      [[-0.2, -0.2, 0.05], [-0.1, -0.38, 0.07], [0.06, -0.52, 0.045]],
      [[-0.26, -0.22, 0.05], [-0.28, -0.42, 0.07], [-0.24, -0.6, 0.045]],
      [[-0.08, 0.22, 0.07], [-0.16, 0.4, 0.05], [-0.26, 0.42, 0.045]],
      [[0.1, 0.42, 0.06], [0.34, 0.42, 0.06]],
      [[0.5, 0.18, 0.09], [0.54, 0.16, 0.08]],
    ],
    eye: [-0.3, -0.13, 0.028],
  },
  cat: {
    strands: [
      [[0.02, -0.04, 0.16], [0.04, 0.16, 0.23], [0.06, 0.32, 0.23]],
      [[-0.04, -0.26, 0.17], [0.04, -0.26, 0.17]],
      [[-0.13, -0.36, 0.07], [-0.17, -0.5, 0.022]],
      [[0.13, -0.36, 0.07], [0.17, -0.5, 0.022]],
      [[0.18, 0.46, 0.08], [0.42, 0.46, 0.07], [0.56, 0.32, 0.06], [0.52, 0.12, 0.05], [0.4, 0.06, 0.045]],
      [[-0.12, 0.46, 0.08], [-0.2, 0.5, 0.05]],
    ],
  },
  crocodile: {
    strands: [
      [[-0.84, 0.16, 0.02], [-0.6, 0.12, 0.06], [-0.34, 0.03, 0.12], [-0.08, 0, 0.16], [0.16, -0.02, 0.13]],
      [[0.22, -0.08, 0.11], [0.44, -0.2, 0.075], [0.7, -0.32, 0.045]],
      [[0.2, 0.08, 0.08], [0.46, 0.15, 0.06], [0.72, 0.17, 0.035]],
      [[-0.28, 0.12, 0.06], [-0.34, 0.28, 0.05], [-0.24, 0.33, 0.045]],
      [[0.04, 0.12, 0.06], [0, 0.3, 0.05], [0.1, 0.35, 0.045]],
      [[0.18, -0.2, 0.05], [0.2, -0.22, 0.05]],
    ],
    eye: [0.22, -0.19, 0.028],
  },
  duck: {
    strands: [
      [[-0.32, 0.1, 0.1], [-0.12, 0.16, 0.2], [0.12, 0.14, 0.2], [0.24, 0.04, 0.13]],
      [[0.26, -0.02, 0.09], [0.3, -0.22, 0.14], [0.3, -0.24, 0.14]],
      [[0.42, -0.2, 0.05], [0.58, -0.17, 0.038]],
      [[-0.36, 0.04, 0.08], [-0.5, -0.12, 0.04]],
      [[0.02, 0.34, 0.03], [0.02, 0.48, 0.025], [0.1, 0.5, 0.028]],
      [[-0.12, 0.34, 0.03], [-0.12, 0.48, 0.025], [-0.04, 0.5, 0.028]],
    ],
    eye: [0.33, -0.28, 0.026],
  },
  elephant: {
    strands: [
      [[-0.2, -0.02, 0.24], [0.08, -0.04, 0.24]],
      [[0.34, -0.14, 0.18], [0.44, -0.1, 0.13], [0.54, 0.06, 0.07], [0.56, 0.24, 0.055], [0.62, 0.38, 0.05], [0.74, 0.38, 0.04]],
      [[-0.3, 0.16, 0.09], [-0.31, 0.42, 0.085]],
      [[-0.1, 0.18, 0.08], [-0.09, 0.42, 0.08]],
      [[0.18, 0.16, 0.09], [0.19, 0.42, 0.085]],
      [[-0.42, -0.06, 0.03], [-0.52, 0.12, 0.025], [-0.5, 0.2, 0.035]],
    ],
    eye: [0.42, -0.18, 0.026],
  },
  teapot: {
    strands: [
      [[-0.04, 0.12, 0.26], [0.06, 0.12, 0.26]],
      [[0.01, -0.14, 0.12], [0.01, -0.27, 0.05], [0.01, -0.29, 0.05]],
      [[0.26, 0.16, 0.09], [0.44, 0.04, 0.06], [0.52, -0.16, 0.05], [0.6, -0.22, 0.04]],
      [[-0.24, -0.04, 0.045], [-0.42, -0.1, 0.045], [-0.54, 0.02, 0.045], [-0.5, 0.2, 0.045], [-0.3, 0.27, 0.045]],
    ],
  },
  snail: {
    strands: [
      [[-0.62, 0.36, 0.03], [-0.36, 0.32, 0.08], [0.1, 0.32, 0.09], [0.42, 0.28, 0.09], [0.52, 0.1, 0.09]],
      [[-0.12, 0, 0.3], [-0.06, -0.02, 0.3]],
      [[0.5, 0.02, 0.025], [0.46, -0.14, 0.03]],
      [[0.56, 0.02, 0.025], [0.64, -0.12, 0.03]],
    ],
  },
} satisfies Record<string, Shade>;

/** All puffs run the same way round, so they fill as one shape with a scalloped edge. */
function tracePuffs(c: Ctx, strands: Shade['strands']) {
  const add = (x: number, y: number, r: number) => {
    c.moveTo(x + r, y);
    c.arc(x, y, r, 0, TAU);
  };
  for (const strand of strands) for (let i = 0; i < strand.length - 1; i++) {
    const [[x0, y0, r0], [x1, y1, r1]] = [strand[i], strand[i + 1]];
    const count = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0) / (Math.min(r0, r1) * 0.42 + 0.02)));
    for (let s = i ? 1 : 0; s <= count; s++) {
      const t = s / count;
      // Every second puff is a little smaller, which gives the edge its waves
      add(mix(x0, x1, t), mix(y0, y1, t), mix(r0, r1, t) * (s & 1 ? 0.93 : 1.04));
    }
  }
}

function drawShade(pen: Pen, { strands, eye }: Shade, color: string) {
  const { ctx } = pen;
  ctx.save();
  if (eye) {
    ctx.beginPath();
    ctx.rect(-2, -2, 4, 4);
    ctx.moveTo(eye[0] + eye[2], eye[1]);
    ctx.arc(...eye, 0, TAU);
    ctx.clip('evenodd');
  }
  pen.form(color, (c) => tracePuffs(c, strands), 0);
  ctx.restore();
}

// ── Land ─────────

interface Land {
  look: Look;
  greens: readonly string[];
  brights: readonly string[];
  corn: string;
  soil: string;
  leaf: string;
  lane: string;
  water: string;
  wood: string;
  red: string;
  coat: string;
}

/** What a crop has to fill: a square of side `size` around the origin, of which only `seen` shows */
interface Plot {
  size: number;
  seen: Area;
}

/** Fills a field; the pen stands in its middle and is turned along its rows. All marks of one colour go into one path, because clipping is slow. */
type Crop = (pen: Pen, land: Land, plot: Plot, tone: number) => void;

const steps = (size: number, from: number, to: number, step: number, draw: (at: number, k: number) => void) => {
  const most = Math.ceil(size / 2 / step);
  for (let k = Math.max(-most, Math.floor(from / step) - 1); k <= Math.min(most, Math.ceil(to / step) + 1); k++) draw(k * step, k);
};
const rows = ({ size, seen }: Plot, s: number, draw: (y: number, k: number) => void) => steps(size, seen[1], seen[3], s, draw);
const spots = (plot: Plot, dx: number, dy: number, draw: (x: number, y: number, k: number) => void) =>
  rows(plot, dy, (y, j) => steps(plot.size, plot.seen[0], plot.seen[2], dx, (x, i) => draw(x + (j & 1 ? dx / 2 : 0), y, i + j)));
const ground = (pen: Pen, color: string, { size }: Plot) => pen.flat(color, -size / 2, -size / 2, size, size);
const addDisc = (c: Ctx, x: number, y: number, rx: number, ry = rx, turn = 0) => {
  c.moveTo(...polar(rx, turn, x, y));
  c.ellipse(x, y, rx, ry, turn, 0, TAU);
};

const furrows: Crop = (pen, { look, soil }, plot) => {
  const half = plot.size / 2;
  ground(pen, soil, plot);
  for (const odd of [0, 1]) pen.stroke(odd ? deep(look, soil, 0.26) : light(look, soil, 0.24), 0.02, (c) => rows(plot, 0.052, (y, k) => {
    if ((k & 1) !== odd) return;
    c.moveTo(-half, y);
    c.bezierCurveTo(-half * 0.4, y - 0.05, half * 0.4, y + 0.05, half, y);
  }));
};
const wheat: Crop = (pen, { look, corn }, plot) => {
  ground(pen, corn, plot);
  pen.stroke(deep(look, corn, 0.2), 0.012, (c) => spots(plot, 0.05, 0.052, (x, y) => {
    c.moveTo(x - 0.014, y - 0.016);
    c.lineTo(x, y + 0.012);
    c.lineTo(x + 0.014, y - 0.016);
  }));
};
const sunflowers: Crop = (pen, { look, greens, corn }, plot) => {
  ground(pen, deep(look, greens[1], 0.1), plot);
  pen.form(near(look, 46, 0.76), (c) => spots(plot, 0.115, 0.1, (x, y) => {
    for (let a = 0; a < 3; a++) addDisc(c, x, y, 0.046, 0.017, (a * Math.PI) / 3);
  }), 0);
  pen.form(deep(look, corn, 0.62), (c) => spots(plot, 0.115, 0.1, (x, y) => addDisc(c, x, y, 0.021)), 0);
};
const cabbages: Crop = (pen, { look, greens, soil }, plot) => {
  ground(pen, deep(look, soil, 0.12), plot);
  for (const [color, r] of [[greens[0], 0.045], [light(look, greens[0], 0.42), 0.028], [greens[1], 0.011]] as const) pen.form(color, (c) => spots(plot, 0.105, 0.095, (x, y) => addDisc(c, x, y, r)), 0);
};
const ribbons: Crop = (pen, { look, brights, greens }, plot, tone) => {
  ground(pen, greens[0], plot);
  const colors = [nth(brights, tone), light(look, nth(brights, tone), 0.6), nth(brights, tone + 1)];
  rows(plot, 0.09, (y, k) => pen.flat(nth(colors, k), -plot.size / 2, y - 0.032, plot.size, 0.064));
};
const bales: Crop = (pen, { look, corn }, plot) => {
  const stubble = light(look, corn, 0.4);
  ground(pen, stubble, plot);
  pen.stroke(deep(look, stubble, 0.13), 0.01, (c) => rows(plot, 0.05, (y) => {
    c.moveTo(-plot.size / 2, y);
    c.lineTo(plot.size / 2, y);
  }));
  pen.form(corn, (c) => spots(plot, 0.21, 0.155, (x, y) => addDisc(c, x, y, 0.042)), 0.011);
  pen.stroke(deep(look, corn, 0.4), 0.01, (c) => spots(plot, 0.21, 0.155, (x, y) => addDisc(c, x, y, 0.022)));
};
const meadow: Crop = (pen, { look, greens, brights }, plot, tone) => {
  ground(pen, greens[2], plot);
  pen.stroke(deep(look, greens[2], 0.2), 0.01, (c) => spots(plot, 0.17, 0.11, (x, y) => {
    c.moveTo(x - 0.02, y - 0.02);
    c.lineTo(x - 0.008, y + 0.01);
    c.lineTo(x + 0.004, y - 0.024);
  }));
  for (const [i, color] of [look.pale, nth(brights, tone), light(look, nth(brights, tone + 1), 0.3)].entries()) pen.form(color, (c) => spots(plot, 0.17, 0.11, (x, y, k) => {
    if (wrapIndex(k, 3) === i) addDisc(c, x + 0.06, y - 0.01, 0.015);
  }), 0);
};
const vines: Crop = (pen, { look, greens, soil }, plot) => {
  const half = plot.size / 2;
  ground(pen, light(look, soil, 0.36), plot);
  const along = (draw: (x: number) => void) => {
    for (let x = -half + Math.max(0, Math.floor((plot.seen[0] + half) / 0.08) - 1) * 0.08; x < Math.min(half, plot.seen[2] + 0.08); x += 0.08) draw(x);
  };
  pen.stroke(greens[1], 0.052, (c) => rows(plot, 0.105, (y) => along((x) => {
    c.moveTo(x, y);
    c.quadraticCurveTo(x + 0.04, y - 0.03, x + 0.08, y);
  })));
  pen.form(near(look, 310, 0.32), (c) => rows(plot, 0.105, (y) => along((x) => addDisc(c, x + 0.03, y + 0.022, 0.014))), 0);
};
const orchard: Crop = (pen, { look, greens, red }, plot) => {
  ground(pen, light(look, greens[0], 0.3), plot);
  pen.form(deep(look, greens[1], 0.2), (c) => spots(plot, 0.155, 0.135, (x, y) => addDisc(c, x + 0.012, y + 0.014, 0.056)), 0);
  pen.form(greens[1], (c) => spots(plot, 0.155, 0.135, (x, y) => addDisc(c, x, y, 0.053)), 0);
  pen.form(red, (c) => spots(plot, 0.155, 0.135, (x, y) => {
    for (const a of [0.4, 2.3, 4.4]) addDisc(c, ...polar(0.028, a, x, y), 0.011);
  }), 0);
};
const zigzags: Crop = (pen, { greens, look }, plot) => {
  ground(pen, light(look, greens[0], 0.46), plot);
  const [x0, , x1] = plot.seen;
  pen.form(greens[0], (c) => rows(plot, 0.13, (y) => {
    const first = Math.floor(x0 / 0.09) - 1;
    c.moveTo(first * 0.09, y + (first & 1 ? 0.06 : 0));
    zigzagRow(c, x0, x1, y, 0.09, 0.06, 0.055);
  }), 0);
};
const checks: Crop = (pen, { look, greens, corn }, plot) => {
  ground(pen, light(look, corn, 0.55), plot);
  pen.form(greens[0], (c) => spots(plot, 0.18, 0.09, (x, y) => c.rect(x - 0.045, y - 0.045, 0.09, 0.09)), 0);
};
const lavender: Crop = (pen, { look, greens }, plot) => {
  const half = plot.size / 2;
  const violet = near(look, 285, 0.5);
  ground(pen, light(look, greens[2], 0.35), plot);
  pen.form(violet, (c) => rows(plot, 0.095, (y) => c.roundRect(-half, y - 0.028, plot.size, 0.056, 0.02)), 0);
  const first = -half + Math.max(0, Math.floor((plot.seen[0] + half) / 0.045) - 1) * 0.045;
  pen.stroke(light(look, violet, 0.5), 0.014, (c) => rows(plot, 0.095, (y) => {
    for (let x = first; x < Math.min(half, plot.seen[2] + 0.045); x += 0.045) {
      c.moveTo(x, y + 0.012);
      c.lineTo(x + 0.014, y - 0.014);
    }
  }));
};
const contours: Crop = (pen, { look, greens }, plot) => {
  const { size } = plot;
  ground(pen, greens[1], plot);
  pen.stroke(light(look, greens[1], 0.42), 0.016, (c) => {
    for (let r = 0.05; r < Math.hypot(size, size) * 0.7; r += 0.062) addDisc(c, -size * 0.18, size * 0.1, r);
  });
};

const CROPS: readonly Crop[] = [furrows, wheat, sunflowers, meadow, cabbages, ribbons, orchard, bales, vines, zigzags, wheat, lavender, contours, meadow, checks];

function drawBush(pen: Pen, land: Land, x: number, y: number, r: number, tone: number) {
  const color = tone < 0.5 ? land.leaf : deep(land.look, land.leaf, 0.16);
  if (r * pen.pixel < 3.6) {
    pen.ball(color, x, y, r);
    return;
  }
  pen.form(color, (c) => {
    for (let k = 0; k < 6; k++) {
      const [px, py] = polar(r * 0.52, k * 1.05 + tone * 3, x, y);
      c.moveTo(px + r * 0.56, py);
      c.arc(px, py, r * 0.56, 0, TAU);
    }
  });
  pen.arc(light(land.look, color, 0.3), r * 0.16, x - r * 0.1, y - r * 0.1, r * 0.5, Math.PI, Math.PI * 1.6);
}

function drawHouse(pen: Pen, land: Land, x: number, y: number, size: number, wall: string, roof: string, tall = 1) {
  const { look } = land;
  pen.at(x, y, size, (p) => {
    const h = 0.5 * tall;
    p.box(wall, -0.42, -h, 0.84, h);
    p.poly(roof, [[-0.54, -h + 0.04], [-0.3, -h - 0.42], [0.3, -h - 0.42], [0.54, -h + 0.04]]);
    for (const k of [0, 1]) p.line(deep(look, roof, 0.24), 0.03, [-0.46 + k * 0.09, -h - 0.1 - k * 0.15], [0.46 - k * 0.09, -h - 0.1 - k * 0.15]);
    p.box(roof, 0.12, -h - 0.62, 0.13, 0.24);
    p.flat(deep(look, wall, 0.62), -0.08, -0.28, 0.17, 0.28, [0.08, 0.08, 0, 0]);
    for (const wx of [-0.32, 0.18]) p.flat(deep(look, wall, 0.5), wx, -h * 0.72, 0.15, 0.16);
  }, 0, false, 0.05);
}
const lightWindows = (pen: Pen, land: Land, x: number, y: number, size: number, tall = 1) => {
  for (const wx of [-0.32, 0.18]) pen.flat(near(land.look, 48, 0.86), x + wx * size, y - 0.5 * tall * 0.72 * size, 0.15 * size, 0.16 * size);
};

// ── Animals, one unit long, on y = 0, looking to the right ─────────

function drawSheep(pen: Pen, land: Land, coat = land.coat, asleep = false) {
  const { look } = land;
  const dark = lerpColor(look.ink, coat, 0.16);
  if (pen.pixel < 14) {
    pen.ball(coat, 0, -0.38, 0.45, 0.32);
    pen.disc(dark, 0.44, -0.46, 0.15, 0.18, 0.25);
    return;
  }
  if (!asleep) for (const x of [-0.24, -0.1, 0.14, 0.28]) pen.line(dark, 0.07, [x, -0.2], [x, 0]);
  pen.form(coat, (c) => {
    for (const [x, y, r] of [[-0.3, -0.36, 0.17], [-0.14, -0.5, 0.18], [0.1, -0.52, 0.18], [0.28, -0.38, 0.17], [0.08, -0.3, 0.2], [-0.14, -0.28, 0.19]] as const) {
      c.moveTo(x + r, y);
      c.arc(x, y, r, 0, TAU);
    }
  });
  pen.arc(deep(look, coat, 0.26), 0.035, -0.08, -0.38, 0.1, 0.4, 3.6);
  pen.ball(dark, 0.44, -0.46, 0.13, 0.16, 0.25);
  pen.limb(dark, [[0.36, -0.54], [0.24, -0.5]], [0.04, 0.05], 0.02);
  if (asleep) pen.line(coat, 0.03, [0.44, -0.46], [0.52, -0.44]);
  else pen.disc(coat, 0.47, -0.5, 0.03);
}

function drawCow(pen: Pen, land: Land) {
  const { look } = land;
  const coat = look.pale;
  const patch = near(look, 22, 0.34);
  for (const x of [-0.34, -0.2, 0.16, 0.3]) pen.box(coat, x - 0.035, -0.26, 0.08, 0.26);
  const body = (c: Ctx) => c.roundRect(-0.42, -0.6, 0.84, 0.4, 0.14);
  pen.form(coat, body);
  pen.clip(body, () => {
    pen.disc(patch, -0.2, -0.56, 0.17, 0.15);
    pen.disc(patch, 0.16, -0.32, 0.14, 0.12);
  });
  pen.curve(patch, 0.035, [[-0.42, -0.52], [-0.52, -0.4], [-0.5, -0.2]]);
  for (const s of [-1, 1]) pen.line(near(look, 44, 0.6), 0.05, [0.5, -0.72], [0.5 + s * 0.12, -0.84]);
  pen.box(patch, 0.38, -0.76, 0.24, 0.34, 0.1);
  pen.box(light(look, near(look, 10, 0.7), 0.2), 0.4, -0.54, 0.26, 0.15, 0.07);
  pen.disc(look.ink, 0.54, -0.64, 0.028);
}

function drawDog(pen: Pen, land: Land, coat: string, running = false) {
  const { look } = land;
  const leg = (x: number, to: number) => pen.limb(coat, [[x, -0.34], [x + to, -0.02]], [0.07, 0.05]);
  for (const [x, to] of running ? [[-0.28, -0.22], [-0.2, 0.14], [0.2, 0.26], [0.26, -0.1]] : [[-0.28, 0], [-0.18, 0.02], [0.18, 0], [0.28, 0.02]]) leg(x, to);
  pen.limb(coat, [[-0.32, -0.44], [-0.5, -0.62], [-0.48, -0.78]], [0.06, 0.045, 0.03]);
  pen.limb(coat, [[-0.3, -0.42], [0, -0.42], [0.28, -0.46]], [0.13, 0.12, 0.14]);
  pen.limb(coat, [[0.36, -0.68], [0.56, -0.62]], [0.14, 0.07]);
  pen.limb(deep(look, coat, 0.45), [[0.3, -0.78], [0.22, -0.56]], [0.05, 0.07]);
  pen.disc(look.ink, 0.62, -0.65, 0.035);
  pen.disc(look.ink, 0.43, -0.71, 0.025);
}

function drawHen(pen: Pen, land: Land, coat: string) {
  const { look, red, corn } = land;
  for (const x of [-0.05, 0.1]) pen.line(corn, 0.05, [x, -0.2], [x, 0]);
  pen.blob(coat, [[-0.5, -0.76], [-0.18, -0.52], [0.12, -0.6], [0.2, -0.92], [0.42, -0.9], [0.42, -0.5], [0.2, -0.16], [-0.2, -0.16], [-0.42, -0.42]]);
  pen.disc(red, 0.3, -1, 0.12, 0.08);
  pen.facet(corn, [0.42, -0.84], [0.62, -0.75], [0.42, -0.68]);
  pen.disc(look.ink, 0.33, -0.82, 0.035);
}

function drawTractor(pen: Pen, land: Land, color: string) {
  const { look } = land;
  const dark = lerpColor(look.ink, look.pale, 0.12);
  pen.box(color, 0.02, -0.52, 0.5, 0.28, 0.05);
  pen.line(dark, 0.05, [0.38, -0.52], [0.38, -0.72]);
  pen.box(light(look, land.water, 0.5), -0.34, -0.86, 0.34, 0.4);
  pen.box(color, -0.4, -0.94, 0.46, 0.1, 0.03);
  pen.box(color, -0.4, -0.5, 0.44, 0.24, 0.04);
  for (const [x, r] of [[-0.24, 0.26], [0.4, 0.17]]) {
    pen.ball(dark, x, -r, r);
    pen.disc(near(look, 46, 0.78), x, -r, r * 0.45);
  }
}

function drawPond(pen: Pen, land: Land, w: number, h: number) {
  const { look, water } = land;
  const shore: readonly Dot[] = [[-w, 0], [-w * 0.6, -h * 0.9], [w * 0.1, -h * 0.8], [w * 0.7, -h], [w, 0], [w * 0.5, h], [-w * 0.3, h * 0.8]];
  pen.blob(water, shore, 0.03);
  for (const [x, y] of [[-0.5, -0.2], [0.1, 0.3], [0.4, -0.35]]) pen.line(light(look, water, 0.6), 0.012, [x * w, y * h], [x * w + w * 0.3, y * h]);
}

// ── Stories. The pen stands in the middle of a shadow that looks to the right. ─────────

const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.13, -0.48], [0.13, -0.48]], feet: [[-0.06, 0], [0.06, 0]], face: 0 };
const WAVE: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.5], [0.24, -1.02]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'laugh' };
const POINT: Pose = { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.1, -0.54], [0.32, -0.92]], feet: [[-0.08, 0], [0.08, 0]], nod: -0.25, mood: 'open' };
const WALK: Pose = { hip: [0, -0.46], neck: [0.03, -0.77], hands: [[0.18, -0.55], [-0.14, -0.52]], feet: [[0.17, -0.01], [-0.18, -0.02]] };
const RUN: Pose = { hip: [0, -0.46], neck: [0.09, -0.76], hands: [[0.3, -0.72], [-0.2, -0.6]], feet: [[-0.3, -0.14], [0.24, 0]], mood: 'laugh' };
const PUSH: Pose = { hip: [0, -0.46], neck: [0.1, -0.76], hands: [[0.32, -0.56], [0.3, -0.52]], feet: [[-0.2, -0.02], [0.12, 0]] };
const SIT: Pose = { hip: [0, -0.28], neck: [-0.03, -0.6], hands: [[0.18, -0.38], [0.2, -0.34]], feet: [[0.24, 0], [0.2, 0]] };
const LIE: Pose = { hip: [0.06, -0.07], neck: [-0.26, -0.13], hands: [[-0.38, -0.2], [-0.05, -0.14]], feet: [[0.46, -0.05], [0.42, -0.16]], legs: [-1, -1], nod: 0.55, mood: 'sleep' };

type Who = Partial<Wear> & { size?: number; mirror?: boolean; extra?: Extras };

interface Stage {
  pen: Pen;
  land: Land;
  own: readonly number[];
  who: (x: number, y: number, pose: Pose, more?: Who) => void;
  /** Like `pen.at` for a thing that stands on y, but only when it is in the picture */
  put: Pen['at'];
}

interface Tale {
  shade: keyof typeof SHADES;
  /** On the ground, so that the shadow falls on it */
  low: (stage: Stage) => void;
  /** Lights and things in the air */
  high?: (stage: Stage) => void;
}

const VILLAGE: readonly (readonly [number, number, number, number])[] = [[-0.42, -0.08, 0.22, 1], [-0.17, -0.13, 0.24, 1.35], [0.1, -0.1, 0.21, 1], [-0.3, 0.17, 0.24, 1.2], [-0.02, 0.15, 0.23, 1], [0.24, 0.17, 0.2, 1.3]];

function drawChair(pen: Pen, color: string) {
  pen.line(color, 0.035, [-0.12, -0.62], [-0.1, 0]);
  pen.line(color, 0.035, [0.14, -0.28], [0.15, 0]);
  pen.line(color, 0.05, [-0.11, -0.28], [0.16, -0.28]);
  for (const y of [-0.56, -0.44]) pen.line(color, 0.045, [-0.12, y], [-0.115, y - 0.001]);
  pen.box(color, -0.14, -0.62, 0.045, 0.3, 0.01, 0.015);
}

const TALES: readonly Tale[] = [
  {
    // A whale over the village: they put the lights on
    shade: 'whale',
    low: ({ pen, land, own, who, put }) => {
      for (const [i, [x, y, size, tall]] of VILLAGE.entries()) drawHouse(pen, land, x, y, size, nth([land.look.pale, light(land.look, land.corn, 0.5), light(land.look, land.red, 0.62)], i), nth([land.red, land.wood, land.brights[0], land.red], i + Math.floor(own[0] * 4)), tall);
      who(0.42, 0.42, POINT, { mirror: true });
      who(-0.52, 0.43, WAVE, { child: true });
      put(-0.7, 0.36, 0.13, (p) => drawDog(p, land, land.wood));
    },
    high: ({ pen, land }) => {
      for (const [x, y, size, tall] of VILLAGE) lightWindows(pen, land, x, y, size, tall);
    },
  },
  {
    // A hand that covers the church
    shade: 'hand',
    low: ({ pen, land, who, put }) => {
      const wall = land.look.pale;
      put(-0.02, 0.2, 0.52, (p) => {
        p.box(wall, -0.12, -0.42, 0.62, 0.42);
        p.poly(land.red, [[-0.16, -0.4], [-0.04, -0.7], [0.44, -0.7], [0.56, -0.4]]);
        for (const x of [0.1, 0.24, 0.38]) p.flat(deep(land.look, wall, 0.55), x - 0.035, -0.32, 0.07, 0.2, [0.035, 0.035, 0, 0]);
        p.box(wall, -0.38, -0.8, 0.27, 0.8);
        p.poly(land.red, [[-0.43, -0.78], [-0.245, -1.24], [-0.06, -0.78]]);
        p.ball(light(land.look, land.corn, 0.5), -0.245, -0.6, 0.075);
        p.line(land.look.ink, 0.02, [-0.245, -0.65], [-0.245, -0.6], [-0.21, -0.58]);
        p.flat(deep(land.look, wall, 0.6), -0.3, -0.22, 0.11, 0.22, [0.05, 0.05, 0, 0]);
        p.line(land.look.ink, 0.02, [-0.245, -1.24], [-0.245, -1.36]);
        p.at(-0.245, -1.34, 0.17, (q) => drawHen(q, land, near(land.look, 44, 0.7)));
      }, 0, false, 0.03);
      drawBush(pen, land, 0.34, 0.24, 0.07, 0.2);
      drawBush(pen, land, -0.3, 0.2, 0.055, 0.8);
      // One shakes a fist at the sky, one holds the hat
      who(-0.62, 0.36, { ...POINT, hands: [[0.06, -0.52], [0.2, -1.06]], mood: 'open' }, { style: 6, legs: 'trousers' });
      who(-0.36, 0.5, { ...STAND, hands: [[-0.14, -0.94], [0.14, -0.5]], mood: 'open' }, { hat: 'straw', legs: 'skirt' });
      who(0.24, 0.5, WALK, { child: true });
    },
  },
  {
    // The chair moves on whenever the hare comes nearer
    shade: 'hare',
    low: ({ pen, land, who, put }) => {
      const wood = land.wood;
      // Where the chair has been before
      for (const [k, x] of [-0.05, -0.27, -0.48].entries()) for (const dx of [-0.03, 0.03]) pen.disc(deep(land.look, land.soil, 0.5), x + dx, 0.36 - k * 0.02, 0.012);
      who(-0.66, 0.3, { ...WALK, neck: [-0.06, -0.77], hands: [[0.14, -0.66], [0.17, -0.6]], mood: 'puff' }, {
        hat: 'straw',
        mirror: true,
        style: 6,
        extra: { held: [null, (p) => p.at(0.1, 0.22, 0.95, (q) => drawChair(q, wood), 0.3)] },
      });
      put(-0.88, 0.32, 0.14, (p) => drawDog(p, land, land.look.pale), 0, true);
      who(0.68, -0.12, SIT);
      put(0.68, -0.12, 0.23, (p) => drawChair(p, wood), 0, false, 0.05);
      for (const [x, y] of [[0.08, 0.2], [0.26, 0.28], [0.3, 0.08]]) put(x, y, 0.11, (p) => drawHen(p, land, light(land.look, land.red, 0.2)), 0, x > 0.2);
    },
  },
  {
    // The flock fits into the shade of a cat
    shade: 'cat',
    low: ({ pen, land, who, put }) => {
      const flock: readonly Dot[] = [[-0.02, -0.2], [0.02, 0], [-0.08, 0.14], [0.14, 0.15], [-0.08, 0.29], [0.13, 0.3], [-0.02, 0.44], [0.22, 0.45], [0.46, 0.46]];
      for (const [i, [x, y]] of flock.entries()) put(x, y, 0.21, (p) => drawSheep(p, land, i === 4 ? lerpColor(land.look.ink, land.coat, 0.25) : land.coat, i % 3 === 1), 0, i % 2 === 1);
      who(-0.46, 0.4, { ...STAND, hands: [[-0.2, -0.6], [0.14, -0.94]], mood: 'puff' }, {
        hat: 'straw',
        extra: { held: [(p) => {
          p.line(land.wood, 0.035, [0, -0.5], [0, 0.6]);
          p.arc(land.wood, 0.035, 0.06, -0.5, 0.06, Math.PI, TAU);
        }, null] },
      });
      put(-0.66, 0.42, 0.14, (p) => drawDog(p, land, lerpColor(land.look.ink, land.look.pale, 0.25)));
      // One comes late
      put(0.8, 0.3, 0.2, (p) => drawSheep(p, land), -0.08, true);
    },
  },
  {
    // Faster than a crocodile
    shade: 'crocodile',
    low: ({ pen, land, who, put }) => {
      who(0.86, 0.12, RUN, { child: true, size: 1.12, hat: 'none' });
      put(0.66, -0.06, 0.03, (p) => {
        p.ball(land.red, 0, 0, 1.7, 0.4);
        p.ball(land.red, 0, -0.5, 0.9, 0.7);
      }, -0.5);
      for (const y of [-0.12, -0.02, 0.06]) pen.line(land.look.pale, 0.014, [0.6 - y * 0.3, y], [0.72 - y * 0.3, y]);
      put(1.06, 0.2, 0.17, (p) => drawDog(p, land, land.wood, true));
      who(0.26, 0.5, WAVE, { child: true });
      who(-0.4, 0.5, POINT, {});
      for (const [x, y] of [[-0.3, 0.06], [0, -0.04]]) put(x, y + 0.08, 0.22, (p) => drawCow(p, land));
    },
  },
  {
    // A duck over the pond: the real ones look up
    shade: 'duck',
    low: ({ pen, land, who, put }) => {
      drawPond(pen, land, 0.44, 0.24);
      const yellow = near(land.look, 48, 0.82);
      for (const [i, [x, y]] of [[-0.2, -0.04], [0.05, 0.02], [0.22, 0.1], [-0.05, 0.13]].entries()) put(x, y, 0.13, (p) => {
        p.blob(i ? yellow : land.look.pale, [[-0.5, -0.5], [-0.2, -0.32], [0.1, -0.36], [0.14, -0.72], [0.36, -0.86], [0.5, -0.66], [0.4, -0.4], [0.36, -0.1], [0, 0], [-0.36, -0.08]]);
        p.facet(land.red, [0.42, -0.86], [0.66, -0.98], [0.52, -0.7]);
        p.disc(land.look.ink, 0.32, -0.7, 0.04);
      });
      who(-0.6, 0.2, { ...SIT, hands: [[0.24, -0.46], [0.27, -0.42]] }, {
        hat: 'straw',
        extra: { held: [null, (p) => {
          p.line(land.wood, 0.026, [-0.08, 0.06], [0.42, -0.36]);
          p.line(land.look.pale, 0.012, [0.42, -0.36], [0.56, 0.16]);
        }] },
      });
      pen.box(land.wood, -0.67, 0.13, 0.11, 0.07, 0.01, 0.008);
      who(0.62, 0.36, POINT, { mirror: true, child: true });
      who(0.78, 0.36, { ...STAND, mood: 'laugh' }, { legs: 'skirt' });
    },
  },
  {
    // A picnic that has to be pulled back into the sun
    shade: 'elephant',
    low: ({ pen, land, who, put }) => {
      const { look } = land;
      const cloth = (c: Ctx) => {
        c.moveTo(-0.78, 0.3);
        c.lineTo(-0.4, 0.28);
        c.lineTo(-0.3, 0.5);
        c.lineTo(-0.74, 0.53);
        c.closePath();
      };
      pen.form(look.pale, cloth);
      pen.clip(cloth, () => {
        for (let k = 0; k < 5; k++) pen.flat(withAlpha(land.red, 0.7), -0.78 + k * 0.11, 0.2, 0.05, 0.4);
        for (let k = 0; k < 3; k++) pen.flat(withAlpha(land.red, 0.5), -0.8, 0.31 + k * 0.08, 0.6, 0.035);
      });
      pen.ball(land.corn, -0.5, 0.4, 0.055, 0.035, 0, 0.01);
      pen.ball(land.red, -0.6, 0.37, 0.025, 0.025, 0, 0.01);
      pen.box(land.wood, -0.45, 0.42, 0.1, 0.06, 0.01, 0.01);
      who(-0.94, 0.5, { ...PUSH, neck: [-0.12, -0.74], hands: [[0.2, -0.32], [0.24, -0.26]], feet: [[0.14, -0.02], [-0.1, 0]], mood: 'puff' }, {});
      who(-0.62, 0.29, { ...WAVE, mood: 'laugh' }, { child: true });
      for (const [x, y, m] of [[0.06, 0.12, 0], [-0.24, 0, 1]]) put(x, y, 0.27, (p) => drawCow(p, land), 0, m > 0);
      who(0.42, 0.6, LIE, { hat: 'straw' });
    },
  },
  {
    // Washing day under a teapot
    shade: 'teapot',
    low: ({ pen, land, own, who, put }) => {
      const { look } = land;
      const [x0, x1] = [-0.36, 0.42];
      for (const x of [x0, x1]) pen.limb(land.wood, [[x, 0.26], [x, -0.1]], [0.014, 0.012], 0.01);
      pen.curve(look.pale, 0.01, [[x0, -0.09], [0.03, -0.05], [x1, -0.09]]);
      for (let k = 0; k < 5; k++) {
        const x = x0 + 0.1 + k * 0.145;
        const color = nth(land.brights, k + own[0] * 6);
        put(x, -0.06, 0.16, (p) => {
          if (k % 3 === 0) p.poly(color, [[-0.36, 0], [0.36, 0], [0.3, 0.96], [0.04, 0.96], [0, 0.4], [-0.04, 0.96], [-0.3, 0.96]]);
          else if (k % 3 === 1) p.poly(light(look, color, 0.5), [[-0.3, 0], [0.3, 0], [0.62, 0.26], [0.46, 0.48], [0.3, 0.38], [0.3, 0.9], [-0.3, 0.9], [-0.3, 0.38], [-0.46, 0.48], [-0.62, 0.26]]);
          else p.box(look.pale, -0.36, 0, 0.72, 1.05);
        }, 0, false, 0.07);
      }
      who(-0.58, 0.36, { ...STAND, hands: [[-0.14, -0.46], [0.16, -0.46]], mood: 'puff', nod: -0.2 }, {
        legs: 'skirt',
        hat: 'scarf',
        extra: { held: [null, (p) => {
          p.blob(look.pale, [[-0.28, -0.06], [-0.2, -0.17], [-0.06, -0.13], [0.02, -0.06]]);
          p.poly(land.wood, [[-0.32, -0.08], [0.04, -0.08], [0, 0.12], [-0.28, 0.12]]);
        }] },
      });
      who(0.66, 0.4, { ...STAND, hands: [[-0.2, -1.02], [0.2, -1.02]], mood: 'laugh' }, { child: true });
      put(0.14, 0.42, 0.13, (p) => drawHen(p, land, look.pale));
      put(-0.1, 0.44, 0.12, (p) => drawHen(p, land, land.red), 0, true);
    },
  },
  {
    // The shadow of a snail is slow enough to draw round it
    shade: 'snail',
    low: ({ pen, land, who, put }) => {
      const { look } = land;
      pen.ctx.setLineDash([0.05, 0.035]);
      pen.arc(look.pale, 0.022, -0.115, -0.01, 0.45, Math.PI * 0.95, Math.PI * 1.8);
      pen.ctx.setLineDash([]);
      who(-0.6, 0.12, { ...PUSH, hands: [[0.32, -0.42], [0.3, -0.38]] }, {
        extra: { held: [null, (p) => {
          p.line(land.wood, 0.04, [-0.02, 0], [0.26, 0.26]);
          p.box(land.red, 0.16, 0.16, 0.24, 0.16, 0.02);
          p.ball(look.ink, 0.2, 0.36, 0.05);
          p.ball(look.ink, 0.37, 0.36, 0.05);
        }] },
      });
      who(0.72, 0.5, { ...STAND, mood: 'smile' }, { hat: 'straw' });
      for (const [x, y] of [[-0.1, 0.06], [0.08, 0.2], [-0.24, 0.22]]) put(x, y, 0.2, (p) => drawSheep(p, land, land.coat, x > 0));
      put(0.3, 0.46, 0.15, (p) => drawDog(p, land, land.corn));
    },
  },
];

function drawPlane(pen: Pen, land: Land, color: string, flat?: string) {
  const { look } = land;
  const rim = flat ? 0 : pen.rim;
  const paint = (tone: string) => flat ?? tone;
  // Seen from above, so that its shadow has the same outline
  if (flat) {
    pen.form(flat, (c) => {
      c.roundRect(-0.5, -0.07, 1, 0.14, 0.07);
      c.roundRect(-0.02, -0.56, 0.24, 1.12, 0.08);
      c.roundRect(-0.5, -0.22, 0.14, 0.44, 0.05);
    }, 0);
    return;
  }
  pen.box(paint(light(look, color, 0.3)), -0.02, -0.56, 0.24, 1.12, 0.08, rim);
  for (const y of [-0.4, 0.28]) pen.flat(look.pale, -0.02, y, 0.24, 0.12);
  pen.box(paint(light(look, color, 0.3)), -0.5, -0.22, 0.14, 0.44, 0.05, rim);
  pen.box(paint(color), -0.5, -0.07, 1, 0.14, 0.07, rim);
  pen.ball(near(look, 30, 0.7), 0.05, 0, 0.085);
  pen.arc(look.ink, 0.03, 0.05, 0, 0.05, -1, 1);
  pen.curve(land.red, 0.045, [[0, 0.02], [-0.16, 0.1], [-0.28, 0.05], [-0.4, 0.12]]);
  pen.ball(land.red, 0.5, 0, 0.05, 0.05);
  pen.line(look.ink, 0.03, [0.53, -0.2], [0.53, 0.2]);
}

export const cloudShadowFields: PatternGenerator = {
  name: 'cloud-shadow-fields',
  displayName: 'Cloud Shadow Fields',
  description:
    'Sharp shadows of clouds travel over patterned fields: a whale over the village, a hand on the church, a crocodile behind a running child. A farmer moves a chair to stay in the sun, and the sheep fit into the shade of a cat.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const landSize = getParam(options, paramDefs, 'landSize');
    const shadows = getParam(options, paramDefs, 'shadows');
    const villagers = getParam(options, paramDefs, 'villagers');
    const place = forkPlaces(rand);
    const crowd = forkPlaces(rand);
    const scene = rolls(place(0), 10);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.43 * landSize, 100);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const up = night ? 0.08 : 0.24;
    const colors = look.brights.map((color) => toned(look, single ? color : lerpColor(color, ink, 0.03), night ? 0.64 : 0.62));
    const green = near(look, 140, 0.5);
    const land: Land = {
      look,
      greens: [toned(look, green, 0.52 + up), toned(look, green, 0.42 + up), toned(look, lerpColor(green, near(look, 60, 0.6), 0.3), 0.62 + up)],
      brights: colors,
      corn: near(look, 44, 0.66 + up * 0.6),
      soil: near(look, 24, 0.48 + up * 0.7),
      leaf: toned(look, green, night ? 0.44 : 0.48),
      lane: lerpColor(near(look, 40, 0.8), pale, 0.4),
      water: near(look, 210, night ? 0.6 : 0.66),
      wood: near(look, 26, 0.36),
      red: near(look, 6, 0.48),
      coat: pale,
    };
    if (night) land.lane = toned(look, land.lane, 0.72);

    // ── Fields: a slanted net with moved knots. Some fields are split, some are joined. ─────────
    const [fw, fh] = [0.66, 0.5];
    const slant = 0.16 + scene[0] * 0.14;
    const shift: Dot = [(scene[1] - 0.5) * fw, (scene[2] - 0.5) * fh];
    const knot = (i: number, j: number): Dot => {
      const [a, b] = rolls(place(1, i, j), 2);
      const [u, v] = [(i + (a - 0.5) * 0.5) * fw, (j + (b - 0.5) * 0.5) * fh];
      return [shift[0] + u - v * slant, shift[1] + v + u * slant + Math.sin(u * 0.9 + scene[3] * 6) * 0.1];
    };
    pen.flat(land.lane, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const reach = Math.hypot(halfX, halfY) + 0.8;
    const [iTo, jTo] = [Math.ceil(reach / fw) + 1, Math.ceil(reach / fh) + 1];
    const visible = ([x, y]: Dot, more: number) => Math.abs(x) < halfX + more && Math.abs(y) < halfY + more;
    const hedges: [number, number, number, number][] = [];
    // Small fields get fewer and larger marks, which would be less than a pixel otherwise
    const grain = Math.max(1, 100 / unit);
    const cropStart = Math.floor(scene[4] * CROPS.length);
    for (let j = -jTo; j <= jTo; j++) for (let i = -iTo; i <= iTo; i++) {
      const corners = [knot(i, j), knot(i + 1, j), knot(i + 1, j + 1), knot(i, j + 1)];
      const middle = between(between(corners[0], corners[2], 0.5), between(corners[1], corners[3], 0.5), 0.5);
      const xs = corners.map(([x]) => x);
      const ys = corners.map(([, y]) => y);
      const outside = Math.min(...xs) > halfX || Math.max(...xs) < -halfX || Math.min(...ys) > halfY || Math.max(...ys) < -halfY;
      // The hedges of a field reach a little further than the field
      if (!visible(middle, 0.62)) continue;
      const own = rolls(place(2, i, j), 5);
      const inset = corners.map((p) => {
        const [dx, dy] = [middle[0] - p[0], middle[1] - p[1]];
        const far = Math.hypot(dx, dy);
        return [p[0] + (dx / far) * 0.03, p[1] + (dy / far) * 0.03] as const;
      });
      const parts = own[0] < 0.3 ? 2 : 1;
      if (!outside) for (let part = 0; part < parts; part++) {
        const [t0, t1] = parts === 1 ? [0, 1] : part ? [0.515, 1] : [0, 0.485];
        const quad = [between(inset[0], inset[1], t0), between(inset[0], inset[1], t1), between(inset[3], inset[2], t1), between(inset[3], inset[2], t0)];
        const trace: Trace = (c) => {
          c.moveTo(...between(quad[0], quad[1], 0.5));
          for (let k = 1; k <= 4; k++) c.arcTo(...quad[k % 4], ...between(quad[k % 4], quad[(k + 1) % 4], 0.5), 0.035);
          c.closePath();
        };
        // Neighbours never share a crop
        const crop = nth(CROPS, cropStart + i * 4 + j * 7 + part * 5 + Math.floor(own[1] * 2) * 2);
        const heading = Math.atan2(quad[1][1] - quad[0][1], quad[1][0] - quad[0][0]) + (own[2] < 0.45 ? Math.PI / 2 : 0) + (own[3] - 0.5) * 0.3;
        const at = between(quad[0], quad[2], 0.5);
        const size = Math.max(Math.hypot(quad[2][0] - quad[0][0], quad[2][1] - quad[0][1]), Math.hypot(quad[3][0] - quad[1][0], quad[3][1] - quad[1][1])) + 0.06;
        // The part of the field that lies in the picture, seen along its rows
        const box: Area = [Math.max(-halfX, Math.min(...quad.map(([x]) => x))), Math.max(-halfY, Math.min(...quad.map(([, y]) => y))), Math.min(halfX, Math.max(...quad.map(([x]) => x))), Math.min(halfY, Math.max(...quad.map(([, y]) => y)))];
        if (box[0] >= box[2] || box[1] >= box[3]) continue;
        const turned = (points: readonly Dot[]): Area => {
          const seen = points.map(([x, y]) => polar(Math.hypot(x - at[0], y - at[1]), Math.atan2(y - at[1], x - at[0]) - heading));
          return [Math.min(...seen.map(([x]) => x)), Math.min(...seen.map(([, y]) => y)), Math.max(...seen.map(([x]) => x)), Math.max(...seen.map(([, y]) => y))];
        };
        const [inField, inPicture] = [turned(quad), turned([[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]])];
        const seen: Area = [Math.max(inField[0], inPicture[0]), Math.max(inField[1], inPicture[1]), Math.min(inField[2], inPicture[2]), Math.min(inField[3], inPicture[3])];
        pen.clip(trace, () => pen.at(at[0], at[1], grain, (p) => crop(p, land, { size: size / grain, seen: [seen[0] / grain, seen[1] / grain, seen[2] / grain, seen[3] / grain] }, Math.floor(own[4] * 6)), heading));
        pen.stroke(land.leaf, 0.01, trace);
      }
      if (own[4] < 0.5) hedges.push([i, j, own[4] < 0.24 ? 0 : 1, own[1]]);
    }
    for (const [i, j, way, tone] of hedges) {
      const [a, b] = [knot(i, j), way ? knot(i, j + 1) : knot(i + 1, j)];
      const count = Math.max(3, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.075));
      for (let k = 1; k < count; k++) {
        const spot = between(a, b, k / count);
        if ((k + Math.floor(tone * 9)) % 5 && visible(spot, 0.08)) drawBush(pen, land, ...spot, 0.036 + frac(k * 0.37 + tone) * 0.022, frac(k * 0.53 + tone));
      }
    }

    // ── Shadows and the people below them ─────────
    const [dx, dy] = [2.16, 1.2];
    const offset: Dot = [(scene[5] - 0.5) * dx, (scene[6] - 0.5) * dy];
    const stride = pick([1, 2, 4, 5, 7], scene[7]);
    const from: Dot = [Math.floor((-halfX - offset[0]) / dx) - 1, Math.floor((-halfY - offset[1]) / dy) - 1];
    const to: Dot = [Math.ceil((halfX - offset[0]) / dx) + 1, Math.ceil((halfY - offset[1]) / dy) + 1];
    const spotsOfTales: { x: number; y: number; tale: Tale; own: number[]; row: number; col: number; mirror: boolean }[] = [];
    for (let row = from[1]; row <= to[1]; row++) for (let col = from[0]; col <= to[0]; col++) {
      const own = rolls(place(3, row, col), 16);
      const x = offset[0] + (col + (row & 1) * 0.5 + (own[0] - 0.5) * 0.1) * dx;
      const y = offset[1] + (row + (own[1] - 0.5) * 0.12) * dy;
      if (!visible([x, y], 1.25)) continue;
      spotsOfTales.push({ x, y, own, row, col, tale: nth(TALES, (col + row * 2) * stride + scene[8] * 45), mirror: own[2] < 0.35 });
    }
    const stageOf = (p: Pen, [x, y]: Dot, mirrored: boolean, row: number, col: number, own: number[], start = 0): Stage => {
      let k = start;
      const shows = (px: number, py: number, far: number) => visible([x + (mirrored ? -px : px), y + py], far);
      return {
        pen: p,
        land,
        own: own.slice(3),
        put: (px, py, size, ...rest) => {
          if (shows(px, py, size * 1.5)) p.at(px, py, size, ...rest);
        },
        who: (px, py, pose, more = {}) => {
          const { mirror = false, size = 1, extra, ...wear } = more;
          const stream = crowd(row, col, k++);
          if (!shows(px, py, 0.4)) return;
          const [hat, age] = rolls(stream, 2);
          const clothes = { ...wearOf(look, stream, land.greens[0], colors), hat: hat < 0.2 ? 'straw' as const : hat < 0.34 ? 'cap' as const : hat < 0.46 ? 'scarf' as const : 'none' as const, child: age < 0.15, ...wear };
          if (clothes.hat === 'straw') clothes.hatColor = near(look, 46, 0.82);
          if (clothes.child) Object.assign(clothes, { hair: distinct(clothes.skin, [...look.hairs.slice(k % 3), ink], 60), style: clothes.style === 6 ? 0 : clothes.style, build: 1 });
          const tall = 0.26 * size * (clothes.child ? 0.8 : 1);
          p.disc(withAlpha(ink, 0.35), px + (mirror ? -0.03 : 0.03), py + 0.004, tall * 0.26, tall * 0.055);
          p.at(px, py, tall, (q) => drawPerson(q, clothes, pose, extra), 0, mirror, 0.045);
        },
      };
    };
    // Between the shadows: life in the sun
    for (const { x, y, own, row, col } of spotsOfTales) {
      const extras = rolls(place(4, row, col), 8);
      for (const [k, [ex, ey]] of [[dx * 0.5, 0.18], [dx * 0.26, dy * 0.67], [-dx * 0.26, dy * 0.67]].entries()) {
        if (extras[k] > villagers || !visible([x + ex, y + ey], 0.5)) continue;
        const kind = Math.floor(extras[k + 3] * 7);
        const flip = extras[k + 3] * 7 - kind < 0.5;
        const [px, py] = [x + ex + (extras[7] - 0.5) * 0.1, y + ey];
        if (kind === 0) pen.at(px, py, 0.34, (p) => drawTractor(p, land, nth(colors, extras[6] * 6)), 0, flip, 0.035);
        else if (kind === 1) pen.at(px, py, 0.26, (p) => drawCow(p, land), 0, flip, 0.04);
        else if (kind === 2) drawHouse(pen, land, px, py + 0.04, 0.3, pale, land.red, 1.1);
        else if (kind === 3) for (const [bx, by, r] of [[-0.1, 0, 0.09], [0.09, 0.02, 0.1], [0, -0.09, 0.09]]) drawBush(pen, land, px + bx, py + by, r, r * 5);
        else pen.at(px, py, 1, (p) => stageOf(p, [px, py], flip, row, col, own, 20 + k * 4).who(0, 0, nth([WALK, STAND, PUSH, WAVE], extras[6] * 4), kind === 4 ? { hat: 'straw' } : {}), 0, flip);
      }
    }
    const tint = lerpColor(ink, near(look, 225, 0.16), 0.4);
    const size = 0.98 + shadows * 0.36;
    for (const { x, y, own, row, col, tale, mirror } of spotsOfTales) pen.at(x, y, 1, (p) => tale.low(stageOf(p, [x, y], mirror, row, col, own)), 0, mirror);
    for (const { x, y, own, tale, mirror } of spotsOfTales) pen.at(x, y, size, (p) => drawShade(p, SHADES[tale.shade], withAlpha(tint, (night ? 0.5 : 0.44) + shadows * 0.26)), (own[12] - 0.5) * 0.16, mirror);
    for (const { x, y, own, row, col, tale, mirror } of spotsOfTales) pen.at(x, y, 1, (p) => tale.high?.(stageOf(p, [x, y], mirror, row, col, own)), 0, mirror);

    // ── In the air ─────────
    const cloudTone = lerpColor(pale, land.water, 0.24);
    for (const { x, y, own } of spotsOfTales) {
      if (own[13] < 0.62) pen.at(x - dx * 0.5 + (own[14] - 0.5) * 0.2, y - dy * 0.36, 0.5 + own[15] * 0.2, (p) => {
        const puffs: readonly Puff[] = [[-0.36, 0.02, 0.13], [-0.18, -0.09, 0.18], [0.08, -0.12, 0.21], [0.3, -0.02, 0.16], [0.44, 0.06, 0.1], [0.06, 0.06, 0.15], [-0.18, 0.07, 0.13]];
        const trace: Trace = (c) => {
          for (const [px, py, r] of puffs) {
            c.moveTo(px + r, py);
            c.arc(px, py, r, 0, TAU);
          }
        };
        p.form(cloudTone, trace, 0.025, lerpColor(ink, land.water, 0.4));
        p.clip(trace, () => {
          for (const [px, py, r] of puffs) p.disc(pale, px - 0.02, py - 0.05, r * 0.94);
        });
      }, 0, own[14] < 0.5);
      else if (own[13] < 0.8) {
        const [px, py, turn] = [x - dx * 0.5, y - dy * 0.4, -0.5 + own[14] * 0.7];
        pen.at(px + 0.16, py + 0.24, 0.4, (p) => drawPlane(p, land, '', withAlpha(tint, 0.55)), turn);
        pen.at(px, py, 0.46, (p) => drawPlane(p, land, nth(colors, own[15] * 6)), turn, false, 0.03);
      }
    }
    ctx.restore();
  },
};
