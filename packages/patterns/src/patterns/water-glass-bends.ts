import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'glassSize', label: 'Glass Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bending', label: 'Bending', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'table', label: 'Table (bare to laid)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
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

function catSit(pen: Pen, fur: Fur, mood: CatMood, push = false) {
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
}

// ── Glasses. A profile lists height and half width from the rim down to the bottom. ─────────

interface Vessel {
  profile: readonly Dot[];
  /** Height of the water line */
  water: number;
  /** Round bodies bend up and down as well */
  round?: boolean;
  behind?: (pen: Pen, edge: string) => void;
  foot?: (pen: Pen, edge: string, clear: string) => void;
}

const VESSELS = {
  tumbler: { profile: [[-0.52, 0.21], [-0.26, 0.2], [-0.03, 0.185], [0, 0.17]], water: -0.42 },
  tall: { profile: [[-0.74, 0.165], [-0.4, 0.155], [-0.04, 0.142], [0, 0.13]], water: -0.42 },
  bowl: { profile: [[-0.55, 0.15], [-0.51, 0.145], [-0.45, 0.21], [-0.32, 0.285], [-0.2, 0.28], [-0.08, 0.2], [0, 0.13]], water: -0.44, round: true },
  jar: {
    profile: [[-0.7, 0.23], [-0.62, 0.23], [-0.56, 0.29], [-0.3, 0.305], [-0.05, 0.3], [0, 0.27]],
    water: -0.37,
    foot: (pen, edge) => {
      for (const y of [-0.685, -0.66, -0.635]) pen.curve(edge, 0.007, [[-0.23, y], [0, y + 0.026], [0.23, y]]);
    },
  },
  goblet: {
    profile: [[-0.74, 0.19], [-0.62, 0.225], [-0.48, 0.23], [-0.35, 0.17], [-0.28, 0.05], [-0.26, 0.02]],
    water: -0.62,
    round: true,
    foot: (pen, edge, clear) => {
      pen.form(clear, (c) => {
        c.moveTo(-0.022, -0.28);
        c.quadraticCurveTo(-0.012, -0.12, -0.02, -0.05);
        c.quadraticCurveTo(-0.06, -0.03, -0.17, -0.012);
        c.quadraticCurveTo(0, 0.045, 0.17, -0.012);
        c.quadraticCurveTo(0.06, -0.03, 0.02, -0.05);
        c.quadraticCurveTo(0.012, -0.12, 0.022, -0.28);
        c.closePath();
      }, 0.013, edge);
    },
  },
  cone: {
    profile: [[-0.7, 0.235], [-0.4, 0.17], [-0.08, 0.1], [-0.04, 0.09]],
    water: -0.55,
    foot: (pen, edge, clear) => pen.form(clear, (c) => {
      c.moveTo(-0.09, -0.045);
      c.quadraticCurveTo(-0.1, -0.02, -0.14, -0.01);
      c.quadraticCurveTo(0, 0.04, 0.14, -0.01);
      c.quadraticCurveTo(0.1, -0.02, 0.09, -0.045);
      c.closePath();
    }, 0.013, edge),
  },
  mug: {
    profile: [[-0.5, 0.215], [-0.25, 0.22], [-0.04, 0.215], [0, 0.2]],
    water: -0.4,
    behind: (pen, edge) => {
      for (const [color, w] of [[edge, 0.062], [lerpColor(edge, pen.look.pale, 0.78), 0.036]] as const) pen.curve(color, w, [[0.2, -0.41], [0.32, -0.41], [0.37, -0.26], [0.31, -0.12], [0.2, -0.1]]);
    },
  },
  carafe: { profile: [[-0.82, 0.115], [-0.76, 0.09], [-0.6, 0.08], [-0.46, 0.14], [-0.3, 0.235], [-0.12, 0.25], [-0.02, 0.215], [0, 0.19]], water: -0.42, round: true },
} satisfies Record<string, Vessel>;
type VesselName = keyof typeof VESSELS;

/** Half width of a glass at one height */
function widthAt(profile: readonly Dot[], y: number): number {
  const i = Math.max(1, profile.findIndex(([py]) => py >= y));
  const [[y0, w0], [y1, w1]] = [profile[i - 1], profile[i]];
  return mix(w0, w1, Math.max(0, Math.min(1, (y - y0) / (y1 - y0))));
}

/** The body from one height to the bottom. Rim and water line are flat ellipses. */
function traceBody(c: Ctx, profile: readonly Dot[], top: number, straight = false) {
  const w = widthAt(profile, top);
  const lower = profile.filter(([y]) => y > top + 0.01);
  const side = (s: number): Dot[] => [[s * w, top], ...lower.map(([y, half]): Dot => [s * half, y])];
  const [right, left] = [side(1), side(-1).reverse()];
  const along = (points: readonly Dot[]) => {
    for (let i = 0; i < points.length - 1; i++) {
      const [a, b, d, e] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(points.length - 1, i + 2)]];
      c.bezierCurveTo(b[0] + (d[0] - a[0]) / 6, b[1] + (d[1] - a[1]) / 6, d[0] - (e[0] - b[0]) / 6, d[1] - (e[1] - b[1]) / 6, d[0], d[1]);
    }
  };
  c.moveTo(...right[0]);
  along(right);
  const last = profile[profile.length - 1];
  c.quadraticCurveTo(0, last[0] + last[1] * 0.2, ...left[0]);
  along(left);
  if (straight) c.closePath();
  else c.ellipse(0, top, w, w * 0.13, 0, Math.PI, 0, true);
}

// ── Walls with bold patterns, drawn from -1 to 1 across and from -1.2 to 0 ─────────

type Wall = (pen: Pen, a: string, b: string, c: string) => void;
const WALLS: readonly Wall[] = [
  (pen, a, b) => { // Slanting stripes
    pen.flat(a, -1, -1.2, 2, 1.2);
    for (let i = -14; i < 14; i++) pen.facet(b, [i * 0.17, 0], [i * 0.17 + 0.085, 0], [i * 0.17 + 0.965, -1.2], [i * 0.17 + 0.88, -1.2]);
  },
  (pen, a, b) => { // Checks
    pen.flat(a, -1, -1.2, 2, 1.2);
    for (let j = 0; j < 11; j++) for (let i = -9; i < 9; i++) if (wrap(i + j, 2)) pen.flat(b, i * 0.115, -1.2 + j * 0.115, 0.116, 0.116);
  },
  (pen, a, b, c) => { // Zigzag
    pen.flat(a, -1, -1.2, 2, 1.2);
    for (let j = -1; j < 8; j++) pen.stroke(j % 2 ? b : c, 0.062, (path) => {
      for (let i = -10; i <= 10; i++) path.lineTo(i * 0.12, -1.16 + j * 0.17 + (wrap(i, 2) ? 0.1 : 0));
    });
  },
  (pen, a, b, c) => { // Rings
    pen.flat(a, -1, -1.2, 2, 1.2);
    for (let i = 11; i > 0; i--) pen.disc(i % 2 ? b : i % 4 ? a : c, 0.26, -0.6, i * 0.105);
  },
  (pen, a, b, c) => { // Steep colour bars
    [a, b, a, c].forEach((color, k) => {
      for (let i = -3; i < 4; i++) pen.flat(color, i * 0.36 + k * 0.09, -1.2, 0.091, 1.2);
    });
  },
  (pen, a, b, c) => { // Diamonds
    pen.flat(a, -1, -1.2, 2, 1.2);
    for (let j = 0; j < 9; j++) for (let i = -7; i < 8; i++) if (wrap(i + j, 2)) pen.facet(j % 2 ? c : b, [i * 0.13 - 0.13, -1.12 + j * 0.15], [i * 0.13, -1.27 + j * 0.15], [i * 0.13 + 0.13, -1.12 + j * 0.15], [i * 0.13, -0.97 + j * 0.15]);
  },
  (pen, a, b) => { // Waves
    pen.flat(a, -1, -1.2, 2, 1.2);
    for (let j = 0; j < 9; j++) pen.stroke(b, 0.055, (path) => {
      for (let i = -24; i <= 24; i++) path.lineTo(i * 0.045, -1.16 + j * 0.14 + Math.sin(i * 0.78) * 0.035);
    });
  },
];

// ── Stories. The glass stands at x = 0, y = 0; behind the table everything ends at BACK. ─────────

const BACK = -0.1;
/** How water changes what is behind it: stretched, turned around, or moved aside */
interface Bend {
  x: number;
  y?: number;
  shift?: number;
}
interface Table {
  pen: Pen;
  look: Look;
  line: string;
  water: string;
  wear: (k: number) => Wear;
  fur: Fur;
  own: readonly number[];
}
interface Story {
  glass: VesselName;
  /** Preferred wall, or any */
  wall?: number;
  /** 'flip' for things far behind the glass, 'wide' for things close to it, 'aside' for a glass seen from the side */
  bend: 'flip' | 'wide' | 'aside';
  behind?: (table: Table) => void;
  /** In the glass, after the water: `level` is the height of the water line */
  inside?: (table: Table, level: number) => void;
  /** Colour of a drink */
  drink?: number;
  /** Sticks out of the glass, drawn before it */
  out?: (table: Table, level: number) => void;
}

const bust = (table: Table, k: number, pose: Partial<Pose>, size: number, neck: number, wear: Partial<Wear> = {}, extra?: Extras) => {
  const { pen } = table;
  pen.at(0, neck + 0.78 * size, size, (p) => drawPerson(p, { ...table.wear(k), ...wear }, { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.17, -0.46], [0.17, -0.46]], feet: [[-0.06, 0], [0.06, 0]], face: 0, ...pose }, extra), 0, false, 0.012);
};

/** A goose in flight to the right, two units wide */
function goose(pen: Pen, color: string, dark: string, up: boolean) {
  pen.poly(dark, up ? [[-0.1, -0.05], [-0.34, -0.8], [0.26, -0.12]] : [[-0.1, 0], [-0.4, 0.6], [0.26, 0.04]]);
  pen.blob(color, [[-0.9, 0.02], [-0.5, -0.12], [0.1, -0.18], [0.5, -0.14], [0.86, -0.16], [0.94, -0.06], [0.5, 0.04], [0.1, 0.16], [-0.4, 0.12]]);
  pen.facet(dark, [0.88, -0.14], [1.14, -0.06], [0.88, -0.03]);
  pen.poly(color, up ? [[-0.2, 0], [-0.62, -0.66], [0.2, -0.06]] : [[-0.2, 0.02], [-0.16, 0.76], [0.24, 0.02]]);
}

function dachshund(pen: Pen, look: Look, coat: string, ear: string) {
  pen.limb(coat, [[-0.72, -0.3], [-0.92, -0.42], [-0.98, -0.62]], [0.04, 0.035, 0.018]);
  for (const x of [-0.6, 0.24]) pen.limb(deep(look, coat, 0.18), [[x, -0.16], [x + 0.02, 0]], [0.07, 0.05]);
  pen.blob(coat, [[-0.76, -0.24], [-0.68, -0.4], [-0.2, -0.38], [0.3, -0.42], [0.5, -0.5], [0.58, -0.3], [0.44, -0.13], [-0.1, -0.12], [-0.66, -0.12]]);
  for (const x of [-0.52, 0.34]) pen.limb(coat, [[x, -0.18], [x + 0.02, 0]], [0.08, 0.055]);
  pen.poly(near(look, 6, 0.46), [[0.38, -0.52], [0.6, -0.36], [0.56, -0.28], [0.34, -0.44]]);
  pen.blob(coat, [[0.34, -0.62], [0.44, -0.78], [0.62, -0.78], [0.72, -0.66], [0.96, -0.6], [0.98, -0.5], [0.72, -0.47], [0.48, -0.46]]);
  pen.ball(look.ink, 0.97, -0.585, 0.045, 0.035);
  pen.disc(look.ink, 0.66, -0.67, 0.026, 0.032);
  pen.curve(look.ink, 0.014, [[0.94, -0.52], [0.84, -0.5], [0.74, -0.54]]);
  pen.blob(ear, [[0.42, -0.76], [0.54, -0.72], [0.56, -0.5], [0.46, -0.36], [0.36, -0.46], [0.36, -0.62]]);
}

const STORIES: readonly Story[] = [
  { // The wall turns around
    glass: 'tumbler',
    wall: 0,
    bend: 'flip',
    inside: ({ pen, look, line }, level) => {
      for (const [x, y, turn] of [[-0.07, level + 0.045, 0.3], [0.08, level + 0.06, -0.24], [0, level + 0.13, 0.7]]) pen.at(x, y, 1, (p) => {
        p.box(withAlpha(look.pale, 0.5), -0.05, -0.05, 0.1, 0.1, 0.014, 0.008);
        p.line(withAlpha(line, 0.35), 0.006, [-0.025, 0.025], [0.02, -0.028]);
      }, turn);
    },
  },
  { // And here it turns around twice
    glass: 'carafe',
    wall: 2,
    bend: 'flip',
  },
  { // The straw is broken, says the water
    glass: 'tall',
    wall: 1,
    bend: 'flip',
    drink: 46,
    out: (table, level) => straw(table, [0.02, level], [0.18, -1.04], 0.05),
    inside: (table, level) => {
      const { pen, look } = table;
      straw(table, [-0.075, -0.05], [-0.045, level], 0.062);
      const slice = near(look, 46, 0.8);
      pen.ball(slice, -0.165, -0.73, 0.1, 0.1, 0, 0.012);
      pen.ball(light(look, slice, 0.6), -0.165, -0.73, 0.078, 0.078, 0, 0);
      for (let i = 0; i < 6; i++) pen.line(slice, 0.012, [-0.165, -0.73], polar(0.076, (i / 6) * TAU, -0.165, -0.73));
    },
  },
  { // A very wide cat
    glass: 'jar',
    bend: 'wide',
    behind: ({ pen, fur }) => pen.at(0, -0.03, 0.53, (cat) => catSit(cat, fur, 'happy')),
  },
  { // His head is not above his neck
    glass: 'tall',
    wall: 4,
    bend: 'aside',
    behind: (table) => bust(table, 0, { mood: 'open' }, 1.36, -0.46, { style: 6, build: 1.2, cloth: 1, hat: 'top', child: false }, {
      chest: (p) => {
        const tie = near(table.look, 4, 0.42);
        for (const s of [-1, 1]) p.poly(tie, [[0, 0.05], [s * 0.07, 0.015], [s * 0.07, 0.09]], 0.01);
        p.ball(tie, 0, 0.05, 0.018, 0.018, 0, 0.01);
      },
    }),
  },
  { // One spoon above the water, two below
    glass: 'mug',
    wall: 5,
    bend: 'flip',
    drink: 24,
    out: ({ pen, look, line }, level) => {
      const steel = lerpColor(look.pale, line, 0.3);
      pen.limb(steel, [[0.0, level], [0.1, -0.82]], [0.014, 0.022]);
      pen.ball(steel, 0.105, -0.85, 0.032, 0.04, 0.2, 0.011);
    },
    inside: ({ pen, look, line }, level) => {
      const steel = lerpColor(look.pale, line, 0.22);
      for (const s of [-1, 1]) {
        pen.limb(steel, [[s * 0.055, level + 0.005], [s * 0.1, -0.17]], [0.016, 0.018]);
        pen.ball(steel, s * 0.108, -0.11, 0.05, 0.072, s * -0.2, 0.012);
        pen.disc(light(look, steel, 0.7), s * 0.1, -0.13, 0.018, 0.03, s * -0.2);
      }
    },
  },
  { // An arrow of geese flies the other way
    glass: 'bowl',
    wall: -1,
    bend: 'flip',
    behind: ({ pen, look, line }) => {
      const flock: readonly Dot[] = [[0.35, -0.46], [0.18, -0.6], [0.16, -0.33], [0, -0.73], [-0.04, -0.21], [-0.18, -0.86], [-0.36, -0.99], [-0.36, -0.52]];
      flock.forEach(([x, y], i) => pen.at(x, y, 0.105, (p) => goose(p, look.pale, line, i % 2 === 0), 0, false, 0.1));
    },
  },
  { // The fish has nothing to complain about
    glass: 'bowl',
    bend: 'flip',
    inside: ({ pen, look, line }) => {
      const [red, fin] = [near(look, 4, 0.5), near(look, 34, 0.68)];
      const green = near(look, 135, 0.46);
      for (const [x, h, lean] of [[-0.12, 0.2, -0.03], [-0.07, 0.27, 0.03], [0.13, 0.16, 0.02]]) pen.limb(green, [[x, -0.03], [x + lean, -h * 0.5], [x - lean, -h]], [0.012, 0.014, 0.004], 0.006);
      for (let i = 0; i < 9; i++) pen.disc(i % 2 ? near(look, 40, 0.7) : lerpColor(look.pale, line, 0.2), -0.12 + i * 0.03, -0.02 + (i % 3) * 0.006, 0.02, 0.014);
      pen.at(0.02, -0.24, 0.17, (p) => {
        p.blob(fin, [[-0.6, 0], [-1.1, -0.56], [-1.24, -0.2], [-1.08, 0.04], [-1.26, 0.34], [-1.06, 0.6]]);
        p.blob(fin, [[-0.4, -0.46], [-0.1, -0.86], [0.34, -0.74], [0.36, -0.44]]);
        p.blob(red, [[-0.72, 0], [-0.3, -0.5], [0.3, -0.6], [0.82, -0.28], [0.94, 0.08], [0.64, 0.42], [0.1, 0.56], [-0.4, 0.4]]);
        p.blob(fin, [[-0.02, 0.1], [-0.36, 0.2], [-0.42, 0.48], [0, 0.36]]);
        p.arc(look.ink, 0.08, 0.5, -0.06, 0.13, Math.PI * 1.1, Math.PI * 1.9);
        p.arc(look.ink, 0.07, 0.66, 0.08, 0.2, 0.1 * Math.PI, 0.72 * Math.PI);
        p.disc(near(look, 350, 0.62), 0.42, 0.14, 0.1, 0.07);
      });
      for (const [x, y, r] of [[0.21, -0.32, 0.012], [0.19, -0.37, 0.016], [0.22, -0.41, 0.01]]) pen.arc(withAlpha(look.pale, 0.9), 0.007, x, y, r, 0, TAU);
    },
  },
  { // A girl shows how large a smile can be
    glass: 'bowl',
    bend: 'wide',
    behind: (table) => bust(table, 1, { mood: 'laugh' }, 1.3, -0.12, { child: true, style: 5, hat: 'none', cloth: 2 }),
  },
  { // The dog looks after itself
    glass: 'goblet',
    bend: 'flip',
    behind: ({ pen, look, own }) => {
      const coat = own[6] < 0.5 ? near(look, 26, look.night ? 0.52 : 0.38) : near(look, 36, 0.62);
      pen.at(-0.24, 0, 0.72, (dog) => dachshund(dog, look, coat, deep(look, coat, 0.3)));
    },
  },
  { // Stalks that do not meet
    glass: 'cone',
    wall: 6,
    bend: 'flip',
    out: ({ pen, look }, level) => {
      const green = near(look, 135, look.night ? 0.58 : 0.44);
      for (const [x, tx, ty, hue] of [[-0.05, -0.19, -0.98, 6], [0.03, 0.02, -1.08, 46], [0.1, 0.24, -0.94, 340]]) {
        pen.curve(green, 0.022, [[x, level], [mix(x, tx, 0.5), -0.76], [tx, ty]]);
        const petal = near(look, hue, hue === 46 ? 0.78 : look.night ? 0.62 : 0.52);
        pen.at(tx, ty, 0.09, (f) => {
          f.blob(deep(look, petal, 0.2), [[0, 0.5], [-0.24, -0.2], [0, -0.96], [0.24, -0.2]], 0.1);
          for (const s of [-1, 1]) f.blob(petal, [[0, 0.62], [s * 0.6, 0.3], [s * 0.66, -0.36], [s * 0.5, -0.86], [s * 0.14, -0.2]], 0.1);
        }, (tx - x) * 0.9);
      }
    },
    inside: ({ pen, look }, level) => {
      const green = near(look, 135, look.night ? 0.58 : 0.44);
      for (const [x, foot] of [[-0.1, -0.03], [-0.01, 0.02], [0.13, 0.05]]) pen.line(green, 0.028, [x, level + 0.01], [foot, -0.09]);
    },
  },
  { // She came for the biscuits and saw two sides of the matter
    glass: 'tumbler',
    wall: 2,
    bend: 'aside',
    behind: (table) => bust(table, 2, { mood: 'smile' }, 1.42, -0.4, { style: 4, hat: 'none', cloth: 4 }, {
      head: (h) => {
        for (const s of [-1, 1]) {
          const rim = near(table.look, 6, 0.46);
          h.arc(rim, 0.09, s * 0.36, 0.02, 0.25, 0, TAU);
          h.disc(withAlpha(near(table.look, 200, 0.6), 0.32), s * 0.36, 0.02, 0.22);
        }
        h.line(near(table.look, 6, 0.46), 0.09, [-0.11, 0], [0.11, 0]);
      },
    }),
  },
  { // A penguin, delivered with the ice
    glass: 'jar',
    wall: 3,
    bend: 'wide',
    behind: ({ pen, look }) => pen.at(0, -0.03, 0.55, (p) => {
      const [dark, belly, beak] = [lerpColor(look.ink, look.pale, 0.08), look.pale, near(look, 36, 0.68)];
      for (const s of [-1, 1]) p.blob(dark, [[s * 0.3, -0.72], [s * 0.5, -0.4], [s * 0.46, -0.16], [s * 0.3, -0.3]]);
      p.blob(dark, [[0, -1.2], [0.24, -1.12], [0.32, -0.86], [0.42, -0.4], [0.34, 0], [-0.34, 0], [-0.42, -0.4], [-0.32, -0.86], [-0.24, -1.12]], 0.02);
      p.blob(belly, [[0, -0.86], [0.2, -0.98], [0.24, -0.78], [0.3, -0.36], [0.24, -0.02], [-0.24, -0.02], [-0.3, -0.36], [-0.24, -0.78], [-0.2, -0.98]], 0);
      for (const s of [-1, 1]) p.disc(look.ink, s * 0.1, -0.88, 0.03, 0.038);
      p.poly(beak, [[-0.07, -0.82], [0.07, -0.82], [0, -0.7]], 0.014);
      for (const s of [-1, 1]) p.disc(near(look, 350, 0.62), s * 0.19, -0.8, 0.04, 0.03);
      const scarf = near(look, 6, 0.46);
      p.limb(scarf, [[-0.3, -0.62], [0, -0.56], [0.3, -0.62]], [0.05, 0.055, 0.05]);
      p.poly(scarf, [[0.12, -0.56], [0.24, -0.58], [0.26, -0.3], [0.14, -0.3]]);
    }),
  },
];

/** A striped straw between two points */
function straw({ pen, look, line }: Pick<Table, 'pen' | 'look' | 'line'>, from: Dot, to: Dot, w: number) {
  const red = near(look, 4, 0.48);
  const a = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const long = Math.hypot(to[0] - from[0], to[1] - from[1]);
  pen.at(from[0], from[1], 1, (p) => {
    p.box(look.pale, 0, -w / 2, long, w, 0, 0.011);
    p.clip((c) => c.rect(0, -w / 2, long, w), () => {
      for (let i = 0; i * 0.085 < long + 0.1; i++) p.facet(red, [i * 0.085, -w / 2], [i * 0.085 + 0.04, -w / 2], [i * 0.085 + 0.01, w / 2], [i * 0.085 - 0.03, w / 2]);
    });
    p.stroke(line, 0.006, (c) => c.rect(0, -w / 2, long, w));
  }, a);
}

/** One place at the table: the wall and what stands before it, the glass, and the same again through the water */
function drawPlace(table: Table, story: Story, wall: (pen: Pen) => void, cloth: string, size: number, bending: number) {
  const { pen, look, line, water } = table;
  const { ctx } = pen;
  const vessel: Vessel = VESSELS[story.glass];
  const { profile, round } = vessel;
  const level = vessel.water;
  const scene = (p: Pen) => {
    p.clip((c) => c.rect(-3, -3, 6, 3 + BACK), () => {
      wall(p);
      story.behind?.({ ...table, pen: p });
    });
    p.flat(cloth, -1.2, BACK, 2.4, 0.4);
    p.line(line, 0.011, [-1.2, BACK], [1.2, BACK]);
  };
  const bend: Bend = story.bend === 'wide'
    ? { x: 1.1 + bending * 0.85, y: round ? 1.1 + bending * 0.4 : 1 }
    : story.bend === 'aside'
      ? { x: 1.12, shift: 0.05 + bending * 0.16 }
      : { x: -(1.5 - bending * 0.85), y: round && story.glass !== 'goblet' ? -1 : 1 };

  // Shade and a bright spot on the table
  pen.disc(withAlpha(line, 0.22), 0.13 * size, 0.012, 0.26 * size, 0.034);
  pen.disc(withAlpha(look.pale, 0.55), 0.17 * size, 0.014, 0.12 * size, 0.016);
  pen.at(0, 0, size, (g) => {
    const edge = line;
    const clear = lerpColor(look.pale, water, 0.25);
    vessel.behind?.(g, edge);
    // Glass above the water is nearly invisible
    g.clip((c) => traceBody(c, profile, profile[0][0]), () => g.flat(withAlpha(look.pale, 0.2), -1, -1.2, 2, 1.3));
    const [rimY, rimW] = profile[0];
    g.stroke(edge, 0.01, (c) => c.ellipse(0, rimY, rimW, rimW * 0.13, 0, Math.PI, TAU));
    story.out?.({ ...table, pen: g }, level);
    (vessel.foot as Vessel['foot'])?.(g, edge, clear);
  });
  ctx.save();
  ctx.scale(size, size);
  ctx.beginPath();
  traceBody(ctx, profile, level);
  ctx.clip();
  ctx.scale(1 / size, 1 / size);
  // The same wall and the same figures, seen through the water
  ctx.save();
  const mid = (level * 0.52 + profile[profile.length - 1][0] * 0.48) * size;
  ctx.translate(bend.shift ?? 0, mid);
  ctx.scale(bend.x, bend.y ?? 1);
  ctx.translate(0, -mid);
  if ((bend.y ?? 1) < 0) {
    // A round body turns the world upside down, but the table stays below
    ctx.beginPath();
    ctx.rect(-3, -3, 6, 6);
    ctx.clip();
    wall(pen);
    story.behind?.(table);
  } else scene(pen);
  ctx.restore();
  ctx.restore();
  pen.at(0, 0, size, (g) => {
    const body = (c: Ctx) => traceBody(c, profile, level);
    const top = widthAt(profile, level);
    g.clip(body, () => {
      g.flat(withAlpha(story.drink === undefined ? water : near(look, story.drink, 0.7), story.drink === undefined ? 0.2 : 0.36), -1, level - 0.1, 2, 1.2);
      // Near its edge the glass is thick and dark, the bottom is heavy
      g.stroke(withAlpha(line, 0.24), 0.056, body);
      const low = profile[profile.length - 1];
      if (!vessel.foot || story.glass === 'jar') {
        g.disc(withAlpha(look.pale, 0.5), 0, low[0] - 0.012, low[1] * 1.1, low[1] * 0.2);
        g.arc(withAlpha(line, 0.4), 0.008, 0, low[0] - low[1] * 0.9, low[1] * 0.96, Math.PI * 0.2, Math.PI * 0.8);
      }
    });
    g.ball(withAlpha(lerpColor(look.pale, story.drink === undefined ? water : near(look, story.drink, 0.7), 0.35), 0.8), 0, level, top, top * 0.13, 0, 0.011);
    story.inside?.({ ...table, pen: g }, level);
    // The front of the water line and the outline
    g.stroke(line, 0.012, (c) => c.ellipse(0, level, top, top * 0.13, 0, 0, Math.PI));
    g.stroke(line, 0.019, (c) => {
      const [rimY, rimW] = profile[0];
      traceBody(c, profile, rimY);
      c.moveTo(rimW, rimY);
      c.ellipse(0, rimY, rimW, rimW * 0.13, 0, 0, Math.PI);
    });
    // Light runs down the side
    const [h0, h1] = [profile[0][0] + 0.07, profile[profile.length - 1][0] - 0.09];
    const shine = (from: number, to: number, share: number, w: number) => g.curve(withAlpha(look.pale, 0.86), w, Array.from({ length: 7 }, (_, i): Dot => {
      const y = mix(h0, h1, mix(from, to, i / 6));
      return [-widthAt(profile, y) * share, y];
    }));
    shine(0.02, 0.72, 0.78, 0.022);
    shine(0.8, 0.88, 0.78, 0.022);
    shine(0.1, 0.4, -0.84, 0.01);
  });
}

// ── Small things on the table ─────────

const THINGS: readonly ((pen: Pen, look: Look, line: string, tone: string) => void)[] = [
  (pen, look) => { // A lemon and a half
    const lemon = near(look, 48, 0.78);
    pen.blob(lemon, [[-0.09, -0.04], [-0.04, -0.09], [0.04, -0.09], [0.085, -0.055], [0.105, -0.045], [0.08, -0.02], [0.03, 0.005], [-0.05, 0]], 0.012);
    pen.ball(lemon, 0.09, 0.02, 0.06, 0.052, 0, 0.012);
    pen.disc(light(look, lemon, 0.65), 0.09, 0.02, 0.046, 0.039);
    for (let i = 0; i < 6; i++) pen.line(lemon, 0.008, [0.09, 0.02], polar(0.038, (i / 6) * TAU, 0.09, 0.02));
  },
  (pen, look, line) => { // Biscuits on a plate, one bitten
    pen.ball(look.pale, 0, 0.012, 0.15, 0.036, 0, 0.012);
    pen.disc(lerpColor(look.pale, line, 0.12), 0, 0.008, 0.1, 0.02);
    const biscuit = near(look, 32, 0.6);
    for (const [x, y] of [[-0.05, -0.005], [0.045, -0.01], [0, -0.035]]) {
      pen.ball(biscuit, x, y, 0.06, 0.026, 0, 0.011);
      for (const d of [-0.025, 0, 0.026]) pen.disc(deep(look, biscuit, 0.5), x + d, y - 0.004 + Math.abs(d) * 0.2, 0.007, 0.005);
    }
  },
  (pen, look, _line, tone) => { // A cup
    pen.ball(light(look, tone, 0.5), 0, 0.02, 0.13, 0.03, 0, 0.011);
    pen.arc(tone, 0.02, 0.085, -0.06, 0.032, -1.4, 1.5);
    pen.box(tone, -0.08, -0.11, 0.16, 0.125, [0.008, 0.008, 0.055, 0.055], 0.012);
    pen.disc(near(look, 24, 0.34), 0, -0.108, 0.07, 0.012);
    for (const x of [-0.045, 0, 0.045]) pen.disc(light(look, tone, 0.6), x, -0.055, 0.013);
  },
  (pen, look) => { // Cherries
    const red = near(look, 354, look.night ? 0.56 : 0.42);
    for (const [x, y] of [[-0.045, -0.03], [0.05, -0.028]]) {
      pen.curve(near(look, 120, 0.42), 0.01, [[x, y], [x * 0.7, -0.12], [0.02, -0.17]]);
      pen.ball(red, x, y, 0.042, 0.04, 0, 0.011);
      pen.disc(withAlpha(look.pale, 0.8), x - 0.015, y - 0.014, 0.01);
    }
    pen.blob(near(look, 130, 0.46), [[0.02, -0.17], [0.07, -0.2], [0.13, -0.165], [0.07, -0.15]], 0.009);
  },
  (pen, look, line) => { // Sugar
    for (const [x, y] of [[-0.05, 0], [0.035, 0.01], [-0.01, -0.055]]) {
      pen.box(look.pale, x - 0.035, y - 0.045, 0.06, 0.055, 0.004, 0.01);
      pen.facet(lerpColor(look.pale, line, 0.16), [x + 0.025, y - 0.045], [x + 0.04, y - 0.058], [x + 0.04, y - 0.004], [x + 0.025, y + 0.01]);
    }
  },
];

// scheme-mode: semantic — bg and foregrounds pair up on the walls, foregrounds for figures and drinks
export const waterGlassBends: PatternGenerator = {
  name: 'water-glass-bends',
  displayName: 'Water Glass Bends',
  description:
    'What a glass of water does to the world behind it: stripes turn around, a straw breaks, a cat becomes very wide, a gentleman loses touch with his collar, geese fly back, and one fish is content.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const glassSize = getParam(options, paramDefs, 'glassSize');
    const bending = getParam(options, paramDefs, 'bending');
    const laid = getParam(options, paramDefs, 'table');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.45, 86);
    const [slideX, slideY, firstStory, firstWall, firstHue, storyStep] = rolls(forkRand(rand), 6);
    const stride = pick([1, 5, 7, 11], storyStep);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, wallHigh, front] = [0.92, 1.17, 0.17];
    const down = wallHigh + front;
    const [offX, offY] = [(slideX - 0.5) * across, 0.56 + (slideY - 0.5) * 0.4];
    const colors = look.brights;
    const line = lerpColor(ink, colors[0], 0.06);
    const water = single ? lerpColor(pale, ink, 0.35) : near(look, 200, 0.66);
    const hueAt = (k: number) => colors[wrap(k + Math.floor(firstHue * colors.length), colors.length)];

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const base = offY + row * down;
      if (base - wallHigh > halfY || base + front < -halfY) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const cloth = toned(look, single ? colors[0] : lerpColor(hueAt(row * 2 + 1), bg, night ? 0.2 : 0.35), night ? 0.36 : 0.74);
      const from = Math.floor((-halfX - shift) / across) - 1;
      const to = Math.ceil((halfX - shift) / across) + 1;
      const places: { x: number; own: readonly number[]; story: Story; table: Omit<Table, 'pen'>; wall: (pen: Pen) => void; tone: string }[] = [];
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        if (Math.abs(x) > halfX + across) continue;
        const own = rolls(cellAt(row, col), 9);
        const serial = col + row * 5;
        const story = STORIES[wrap(serial * stride + Math.floor(firstStory * STORIES.length), STORIES.length)];
        const [h1, h2] = [hueAt(serial), hueAt(serial * 2 + 1 + row)];
        // Two tones that are far apart in brightness, so that a turned wall is seen at once
        const quiet = story.behind !== undefined && story.wall !== -1;
        const a = night ? toned(look, h1, quiet ? 0.26 : 0.3) : toned(look, lerpColor(h1, pale, 0.55), 0.88);
        const b = night ? toned(look, h1, quiet ? 0.42 : 0.56) : toned(look, h1, quiet ? 0.72 : single ? 0.44 : 0.52);
        const c = night ? toned(look, h2, quiet ? 0.36 : 0.62) : toned(look, h2, quiet ? 0.76 : 0.6);
        const draw = WALLS[story.wall !== undefined && story.wall >= 0 && own[0] < 0.7 ? story.wall : wrap(serial * 3 + Math.floor(firstWall * WALLS.length), WALLS.length)];
        const sky = night ? toned(look, single ? colors[0] : near(look, 215, 0.4), 0.3) : toned(look, single ? colors[0] : near(look, 205, 0.6), 0.66);
        const wall = (p: Pen) => {
          if (story.wall === -1) {
            p.flat(sky, -1.2, -1.3, 2.4, 1.3);
            for (const [cx, cy, r] of [[-0.3, -0.42, 0.07], [0.3, -0.98, 0.06], [0.42, -0.2, 0.05]]) for (const [dx, dy, k] of [[-1.2, 0.2, 0.7], [0, -0.1, 1], [1.2, 0.2, 0.75]]) p.disc(lerpColor(sky, pale, 0.5), cx + dx * r, cy + dy * r, r * k * 1.3, r * k * 0.8);
          } else draw(p, a, b, c);
        };
        const table: Omit<Table, 'pen'> = {
          look,
          line,
          water,
          own,
          fur: furOf(look, Math.floor(own[1] * 8)),
          wear: (k) => ({ ...wearOf(look, crowdAt(row, col, k), b, colors.map((color) => toned(look, color, night ? 0.6 : 0.44))), legs: 'trousers' }),
        };
        places.push({ x, own, story, table, wall, tone: toned(look, h2, night ? 0.6 : 0.44) });
      }
      const reach = halfX + 0.1;
      const seam = lerpColor(pale, ink, night ? 0.3 : 0.1);
      for (const { x, story, table, wall } of places) {
        pen.at(x, base, 1, (spot) => spot.clip((path) => path.rect(-across / 2, -wallHigh, across, wallHigh + BACK), () => {
          wall(spot);
          story.behind?.({ ...table, pen: spot });
        }));
        pen.box(seam, x + across / 2 - 0.02, base - wallHigh, 0.04, wallHigh + BACK, 0, 0.011);
      }
      pen.flat(cloth, -reach, base + BACK, reach * 2, 0.25);
      pen.line(line, 0.011, [-reach, base + BACK], [reach, base + BACK]);
      for (const { x, own, story, table, wall } of places) pen.at(x, base, 1, (spot) => drawPlace({ ...table, pen: spot }, story, wall, cloth, glassSize * (0.97 + own[2] * 0.06), bending));
      for (const { x, own, tone } of places) if (own[3] < laid) pen.at(x + across / 2 + (own[5] - 0.5) * 0.06, base + 0.03, 1.12, (spot) => pick(THINGS, own[4])(spot, look, line, tone), 0, own[6] < 0.5);
      // The cloth hangs over the front edge
      const hem = night ? toned(look, cloth, 0.24) : lerpColor(cloth, ink, 0.12);
      pen.flat(hem, -reach, base + 0.085, reach * 2, front - 0.08);
      pen.line(line, 0.011, [-reach, base + 0.085], [reach, base + 0.085]);
      const step = 0.115;
      for (let i = Math.floor((-halfX - shift) / step) - 1; i * step + shift < reach; i++) pen.disc(lerpColor(cloth, pale, night ? 0.35 : 0.6), shift + i * step, base + 0.13, 0.021);
      pen.line(line, 0.014, [-reach, base + front], [reach, base + front]);
    }
    ctx.restore();
  },
};
