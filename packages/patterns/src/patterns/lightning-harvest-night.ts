import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boltSize', label: 'Bolt Size', min: 0.7, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'branching', label: 'Branching', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'harvest', label: 'Harvest', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.8 }),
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

// ── Lightning that divides again and again ─────────

interface Twig {
  points: Dot[];
  /** Width at the root */
  wide: number;
  level: number;
}
type Fork = (id: number) => Rand;

/** One branch and all that grows from it. Every branch has its own numbers, so fewer branches leave the others alone. */
function growTwig(twigs: Twig[], fork: Fork, id: number, from: Dot, heading: number, long: number, wide: number, level: number, branching: number) {
  const joints = level === 1 ? 5 : level === 2 ? 4 : 3;
  const own = rolls(fork(id), joints * 3 + 1);
  const points: Dot[] = [from];
  let [x, y] = from;
  let side = own[0] < 0.5 ? 1 : -1;
  for (let i = 0; i < joints; i++) {
    const step = (long / joints) * (0.7 + own[i * 3 + 1] * 0.6);
    // Zigzag, with a slow pull downwards
    const way = heading + side * (0.26 + own[i * 3 + 2] * 0.34) + (Math.PI / 2 - heading) * 0.1 * i;
    [x, y] = [x + Math.cos(way) * step, y + Math.sin(way) * step];
    points.push([x, y]);
    if (level < 4 && i < joints - 1 && own[i * 3 + 3] < branching * (0.95 - level * 0.1)) growTwig(twigs, fork, id * 5 + i + 1, [x, y], way + side * (0.12 + own[i * 3 + 1] * 0.5), long * (0.66 - i * 0.07), wide * (0.72 - i * 0.08), level + 1, branching);
    side = -side;
  }
  twigs.push({ points, wide, level });
}
function growBolt(fork: Fork, from: Dot, to: Dot, wide: number, spread: number, branching: number): Twig[] {
  const twigs: Twig[] = [];
  const joints = 9;
  const own = rolls(fork(0), joints * 3);
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const points: Dot[] = [from];
  for (let i = 1; i < joints; i++) {
    const t = i / joints + (own[i * 3] - 0.5) * 0.05;
    const off = (i % 2 ? 1 : -1) * (0.035 + own[i * 3 + 1] * 0.08) * Math.min(1, (joints - i) / 3);
    const point: Dot = [from[0] + dx * t - dy * off, from[1] + dy * t + dx * off];
    points.push(point);
    if (i < 7 && own[i * 3 + 2] < branching + 0.05) {
      // Outwards at every corner, the upper ones reach far to the side
      const side = i % 2 ? 1 : -1;
      growTwig(twigs, fork, i, point, Math.atan2(dy, dx) + side * (1.05 - i * 0.05 + own[i * 3] * 0.3), spread * (1.12 - i * 0.11), wide * (0.62 - i * 0.04), 1, branching);
    }
  }
  points.push(to);
  twigs.push({ points, wide, level: 0 });
  return twigs;
}
/** A splinter: wide at its root, a point at its end */
const splinter = (points: readonly Dot[], wide: number, end: number) => (c: Ctx) => {
  const last = points.length - 1;
  const at = (i: number, side: number): Dot => {
    const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(last, i + 1)]];
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const w = (mix(wide, end, i / last) / 2) * side;
    return [points[i][0] - Math.sin(turn) * w, points[i][1] + Math.cos(turn) * w];
  };
  c.moveTo(...at(0, 1));
  for (let i = 1; i <= last; i++) c.lineTo(...at(i, 1));
  for (let i = last; i >= 0; i--) c.lineTo(...at(i, -1));
  c.closePath();
};
function drawBolt(pen: Pen, twigs: readonly Twig[], color: string, core: string, glow: string) {
  const { ctx } = pen;
  for (const [more, alpha] of [[0.3, 0.16], [0.13, 0.24]]) {
    ctx.strokeStyle = withAlpha(glow, alpha);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = more;
    ctx.beginPath();
    for (const { points, level } of twigs) if (level < (more > 0.2 ? 2 : 3)) points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point)));
    ctx.stroke();
  }
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const { points, wide, level } of twigs) splinter(points, Math.max(wide, 0.9 / pen.pixel), level ? Math.min(wide * 0.3, 0.012) : wide * 0.62)(ctx);
  ctx.fill();
  ctx.fillStyle = core;
  ctx.beginPath();
  for (const { points, wide, level } of twigs) if (level < 2) splinter(points, wide * 0.42, wide * (level ? 0.1 : 0.3))(ctx);
  ctx.fill();
}

interface Yard {
  look: Look;
  line: string;
  wood: string;
  gold: string;
  glow: string;
  glass: string;
  steel: string;
  red: string;
  coats: readonly string[];
  sparks: readonly string[];
  wear: (k: number) => Wear;
}

/** A small one, for jars and bundles. It stands on y = 0 and is one unit high. */
function spark(pen: Pen, color: string, dark: string, x: number, y: number, size: number, turn = 0) {
  pen.at(x, y, size, (p) => {
    const bolt: Dot[] = [[0.06, -1], [-0.22, -0.44], [-0.02, -0.46], [-0.14, 0], [0.26, -0.62], [0.06, -0.6], [0.26, -1]];
    const twigs: Dot[][] = [[[-0.14, -0.46], [-0.3, -0.32], [-0.25, -0.2], [-0.36, -0.06]], [[0.18, -0.52], [0.34, -0.38], [0.28, -0.24], [0.4, -0.1]]];
    for (const twig of twigs) p.form(dark, splinter(twig, 0.16, 0.08), 0);
    p.form(color, (c) => {
      for (const point of bolt) c.lineTo(...point);
      c.closePath();
    }, 0.09, dark);
    for (const twig of twigs) p.form(color, splinter(twig, 0.08, 0.02), 0);
  }, turn);
}
const shine = (pen: Pen, glow: string, x: number, y: number, r: number) => {
  pen.disc(withAlpha(glow, 0.13), x, y, r);
  pen.disc(withAlpha(glow, 0.2), x, y, r * 0.62);
};
/** A glass with light in it; it stands on y = 0 */
function jar(pen: Pen, { look, glass, glow, steel, line }: Yard, color: string, x: number, y: number, size: number, lid = true) {
  shine(pen, glow, x, y - size * 0.5, size * 1.15);
  pen.at(x, y, size, (p) => {
    p.box(glass, -0.36, -0.86, 0.72, 0.86, [0.16, 0.16, 0.12, 0.12], 0.05);
    spark(p, color, line, 0.02, -0.08, 0.68);
    p.line(look.pale, 0.05, [-0.25, -0.66], [-0.25, -0.26]);
    if (lid) p.box(steel, -0.3, -1, 0.6, 0.16, 0.05, 0.05);
    else p.ball(look.pale, 0, -0.86, 0.32, 0.06, 0, 0.05);
  });
}
function sheaf(pen: Pen, { sparks, line, red }: Yard, x: number, y: number, size: number, turn = 0) {
  pen.at(x, y, size, (p) => {
    for (const [i, a] of [-0.5, 0.48, -0.26, 0.24, 0].entries()) spark(p, sparks[i % sparks.length], line, a * 0.12, 0, 1 - Math.abs(a) * 0.3, a);
    p.box(red, -0.14, -0.36, 0.28, 0.11, 0.04, 0.03);
    for (const s of [-1, 1]) p.poly(red, [[0, -0.3], [s * 0.2, -0.4], [s * 0.2, -0.2]], 0.03);
  }, turn);
}

// ── The farmers: raincoat, gloves, rubber boots. Nobody gets a shock. ─────────

const STAND: Pose = { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.2, -0.5], [0.24, -0.56]], feet: [[-0.09, 0], [0.1, 0]] };

function farmer(pen: Pen, yard: Yard, k: number, pose: Pose, held: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null] = [null, null], child = false) {
  const { look, line, coats, red } = yard;
  const wear = yard.wear(k);
  const coat = coats[k % coats.length];
  const boot = coats[(k + 2) % coats.length];
  const glove = distinct(coat, [red, look.pale, line], 85);
  const front = pose.face === 0;
  drawPerson(pen, { ...wear, hat: 'none', top: coat, low: deep(look, coat, 0.45), cloth: 0, legs: 'trousers', sleeve: 0.95, shoe: boot, child, build: 1.05 }, { mood: 'smile', ...pose }, {
    chest: (p) => {
      p.form(coat, (c) => {
        c.moveTo(-0.07, 0.01);
        c.quadraticCurveTo(-0.12, 0.2, -0.16, 0.48);
        c.quadraticCurveTo(0, 0.53, 0.16, 0.48);
        c.quadraticCurveTo(0.12, 0.2, 0.07, 0.01);
        c.closePath();
      });
      p.line(light(look, coat, 0.7), 0.036, [-0.14, 0.4], [0, 0.43], [0.14, 0.4]);
      for (const y of [0.12, 0.22, 0.32]) p.disc(line, front ? 0 : 0.07, y, 0.015);
    },
    head: (h) => {
      h.form(coat, (c) => {
        c.moveTo(front ? -1.4 : -1.75, 0.02);
        c.quadraticCurveTo(-1.1, -0.36, -1.04, -0.56);
        c.bezierCurveTo(-1, -1.66, 0.96, -1.66, 1, -0.56);
        c.quadraticCurveTo(1.16, -0.44, 1.42, front ? 0.02 : -0.34);
        c.quadraticCurveTo(0.2, front ? -0.62 : -0.56, front ? -1.4 : -1.75, 0.02);
      });
      h.curve(deep(look, coat, 0.3), 0.09, [[-1.04, -0.5], [0, -0.8], [1, -0.6]]);
    },
    held: [0, 1].map((i) => (p: Pen) => {
      held[i]?.(p);
      p.ball(glove, 0, 0, 0.042);
    }) as [(pen: Pen) => void, (pen: Pen) => void],
  });
  const way = pose.face === -1 ? -1 : 1;
  for (const [i, [x, y]] of pose.feet.entries()) {
    const toe = front ? (i ? 1 : -1) : way;
    pen.form(boot, (c) => {
      c.moveTo(x - 0.05, y - 0.19);
      c.lineTo(x + 0.05, y - 0.19);
      c.lineTo(x + 0.048, y - 0.05);
      c.quadraticCurveTo(x + (toe > 0 ? 0.13 : 0.05), y - 0.045, x + (toe > 0 ? 0.13 : 0.05), y + 0.035);
      c.lineTo(x - (toe > 0 ? 0.05 : 0.13), y + 0.035);
      c.quadraticCurveTo(x - (toe > 0 ? 0.05 : 0.13), y - 0.045, x - 0.05, y - 0.05);
      c.closePath();
    });
    pen.line(light(look, boot, 0.5), 0.022, [x - 0.04, y - 0.165], [x + 0.04, y - 0.165]);
  }
}

/** Where the bolt ends, above the feet of the one who catches it, and the drawing */
type Catcher = readonly [Dot, (pen: Pen, yard: Yard) => void];
const CATCHERS: readonly Catcher[] = [
  // In a jar
  [[0, -1.38], (pen, yard) => {
    farmer(pen, yard, 0, { ...STAND, neck: [0, -0.78], hands: [[-0.16, -1.08], [0.16, -1.08]], face: 0, arms: [1, -1], mood: 'laugh' });
    jar(pen, yard, yard.sparks[0], 0, -1.04, 0.46, false);
    for (const s of [-1, 1]) pen.ball(yard.red, s * 0.16, -1.1, 0.045);
  }],
  // In a butterfly net
  [[0.56, -1.2], (pen, yard) => {
    const { look, line, wood, sparks } = yard;
    farmer(pen, yard, 1, { ...STAND, hip: [-0.02, -0.45], neck: [0.05, -0.76], hands: [[0.16, -0.66], [0.26, -0.8]], feet: [[-0.2, 0], [0.16, 0]], mood: 'laugh' }, [null, (p) => {
      p.line(line, 0.05, [-0.16, 0.22], [0.2, -0.28]);
      p.line(wood, 0.028, [-0.16, 0.22], [0.2, -0.28]);
    }]);
    pen.form(withAlpha(look.pale, 0.34), (c) => {
      c.moveTo(0.36, -1.18);
      c.bezierCurveTo(0.42, -0.6, 0.86, -0.44, 0.96, -0.56);
      c.bezierCurveTo(1.0, -0.76, 0.8, -1.0, 0.78, -1.1);
    });
    for (const [x, y, t] of [[0.58, -0.86, 0.3], [0.76, -0.66, -0.7]]) spark(pen, sparks[1 % sparks.length], line, x, y + 0.14, 0.3, t);
    for (const [a, b] of [[[0.44, -0.96], [0.84, -0.94]], [[0.56, -0.74], [0.94, -0.74]], [[0.56, -1.12], [0.78, -0.56]], [[0.7, -1.12], [0.94, -0.62]]] as const) pen.line(look.pale, 0.012, a, b);
    pen.stroke(line, 0.06, (c) => c.ellipse(0.57, -1.14, 0.22, 0.09, 0.1, 0, TAU));
    pen.stroke(wood, 0.034, (c) => c.ellipse(0.57, -1.14, 0.22, 0.09, 0.1, 0, TAU));
  }],
  // In an umbrella, the wrong way round
  [[0.1, -1.4], (pen, yard) => {
    const { look, line, red, sparks, wood, glow } = yard;
    farmer(pen, yard, 2, { ...STAND, hands: [[0.12, -0.62], [0.16, -0.74]], mood: 'open' });
    pen.at(0, -0.24, 1, (up) => {
      up.line(line, 0.042, [0.14, -0.3], [0.1, -1.0]);
      up.line(wood, 0.022, [0.14, -0.3], [0.1, -1.0]);
      shine(up, glow, 0.1, -1.2, 0.4);
      for (const [x, t] of [[-0.12, -0.4], [0.3, 0.4], [0.1, 0]]) spark(up, sparks[2 % sparks.length], line, x, -1.02, 0.32, t);
      up.form(red, (c) => {
        c.moveTo(-0.36, -1.24);
        c.quadraticCurveTo(-0.24, -0.88, 0.1, -0.86);
        c.quadraticCurveTo(0.44, -0.88, 0.56, -1.24);
        c.quadraticCurveTo(0.44, -1.12, 0.34, -1.16);
        c.quadraticCurveTo(0.2, -1.06, 0.1, -1.12);
        c.quadraticCurveTo(0, -1.06, -0.12, -1.16);
        c.quadraticCurveTo(-0.24, -1.12, -0.36, -1.24);
      });
      for (const x of [-0.12, 0.34]) up.curve(look.pale, 0.024, [[x, -1.14], [mix(x, 0.1, 0.4), -0.98], [0.1, -0.87]]);
    });
    pen.ball(yard.coats[1 % yard.coats.length], 0.16, -0.74, 0.042);
  }],
  // From a ladder, with scissors, like pears
  [[0.42, -1.62], (pen, yard) => {
    const { line, wood, steel, sparks } = yard;
    for (const s of [-1, 1]) for (const [color, w] of [[line, 0.055], [wood, 0.03]] as const) pen.line(color, w, [s * 0.15 - 0.05, 0.02], [s * 0.1 + 0.08, -1.16]);
    for (let i = 0; i < 6; i++) pen.line(wood, 0.03, [-0.17 + i * 0.024, -0.14 - i * 0.18], [0.12 + i * 0.012, -0.14 - i * 0.18]);
    pen.at(0, -0.5, 1, (p) => farmer(p, yard, 3, { ...STAND, hip: [-0.02, -0.45], neck: [0.06, -0.76], hands: [[-0.14, -0.4], [0.32, -1.0]], feet: [[-0.06, -0.02], [0.05, 0.0]], mood: 'smile' }, [(q) => {
      q.line(line, 0.03, [-0.1, 0.14], [0, 0], [0.1, 0.14]);
      for (const [x, t] of [[-0.06, -0.4], [0.06, 0.3], [0, 0]]) spark(q, sparks[0], line, x, 0.2, 0.26, t);
      q.poly(wood, [[-0.15, 0.13], [0.15, 0.13], [0.11, 0.32], [-0.11, 0.32]], 0.026);
      for (const y of [0.19, 0.25]) q.line(line, 0.012, [-0.12, y], [0.12, y]);
    }, (q) => {
      for (const s of [-1, 1]) {
        q.line(steel, 0.03, [s * 0.03, -0.02], [s * -0.05, -0.18]);
        q.arc(steel, 0.024, s * 0.04, 0.0, 0.03, 0, TAU);
      }
    }]));
  }],
  // In a basket on the back
  [[-0.24, -1.12], (pen, yard) => {
    const { line, wood, sparks, look, glow } = yard;
    shine(pen, glow, -0.26, -0.98, 0.36);
    for (const [x, t, h] of [[-0.36, -0.42, 0.42], [-0.16, 0.3, 0.42], [-0.26, 0, 0.5]]) spark(pen, sparks[1 % sparks.length], line, x, -0.7, h, t);
    const basket = (c: Ctx) => {
      c.moveTo(-0.46, -0.84);
      c.lineTo(-0.06, -0.84);
      c.lineTo(-0.1, -0.36);
      c.lineTo(-0.38, -0.36);
      c.closePath();
    };
    pen.form(wood, basket);
    pen.clip(basket, () => {
      for (let j = 0; j < 5; j++) for (let i = 0; i < 5; i++) if ((i + j) % 2) pen.flat(light(look, wood, 0.35), -0.46 + i * 0.09, -0.8 + j * 0.095, 0.085, 0.06);
    });
    pen.line(line, 0.05, [-0.46, -0.84], [-0.06, -0.84]);
    farmer(pen, yard, 4, { ...STAND, hip: [0.02, -0.45], neck: [0.1, -0.76], hands: [[0.06, -0.56], [0.2, -0.6]], feet: [[-0.14, 0], [0.2, 0]], mood: 'laugh' });
  }],
];

/** What happens to the harvest */
const HELPERS: readonly ((pen: Pen, yard: Yard) => void)[] = [
  // Tied in bundles
  (pen, yard) => {
    for (const [x, h] of [[0.3, 0.5], [0.52, 0.44]]) sheaf(pen, yard, x, 0.02, h);
    pen.at(0, 0, 0.94, (p) => farmer(p, yard, 5, { ...STAND, hip: [-0.06, -0.38], neck: [0.1, -0.66], hands: [[0.24, -0.32], [0.3, -0.26]], feet: [[-0.12, 0], [0.12, 0]], mood: 'smile', nod: 0.2 }));
  },
  // A barrow full of light
  (pen, yard) => {
    const { look, line, wood, steel, glow } = yard;
    shine(pen, glow, 0.62, -0.5, 0.5);
    for (const [x, t, h] of [[0.42, -0.5, 0.5], [0.82, 0.5, 0.5], [0.62, 0.05, 0.6]]) sheaf(pen, yard, x, -0.24, h, t);
    pen.line(line, 0.05, [0.2, -0.46], [0.5, -0.2], [0.94, -0.12]);
    pen.line(wood, 0.028, [0.2, -0.46], [0.5, -0.2], [0.94, -0.12]);
    pen.poly(yard.red, [[0.34, -0.42], [0.98, -0.42], [0.86, -0.16], [0.46, -0.16]]);
    pen.line(look.pale, 0.02, [0.42, -0.32], [0.9, -0.32]);
    pen.ball(line, 0.86, -0.08, 0.1);
    pen.disc(steel, 0.86, -0.08, 0.05);
    pen.at(-0.02, 0, 0.98, (p) => farmer(p, yard, 6, { ...STAND, hip: [-0.02, -0.44], neck: [0.06, -0.75], hands: [[0.2, -0.46], [0.24, -0.46]], feet: [[-0.2, -0.02], [0.14, 0]], mood: 'laugh' }));
  },
  // Lamps for sale
  (pen, yard) => {
    const { look, line, wood, red, sparks } = yard;
    for (const x of [-0.06, 0.94]) pen.line(line, 0.04, [x, 0], [x, -1.24]);
    pen.at(0.42, -0.08, 0.98, (p) => farmer(p, yard, 7, { ...STAND, face: 0, hands: [[-0.2, -0.5], [0.24, -0.86]], arms: [1, -1], mood: 'laugh' }));
    for (const [i, x] of [0.06, 0.78].entries()) {
      pen.line(line, 0.012, [x, -1.2], [x, -1.02]);
      jar(pen, yard, sparks[i % sparks.length], x, -0.76, 0.26);
    }
    pen.box(wood, -0.1, -0.36, 1.08, 0.36, 0.02);
    for (const y of [-0.24, -0.12]) pen.line(deep(look, wood, 0.35), 0.014, [-0.08, y], [0.96, y]);
    for (const [i, x] of [0.06, 0.3, 0.6, 0.84].entries()) jar(pen, yard, sparks[(i + 1) % sparks.length], x, -0.36, 0.2 + (i % 2) * 0.05);
    pen.form(red, (c) => {
      c.moveTo(-0.16, -1.2);
      c.lineTo(-0.02, -1.4);
      c.lineTo(0.9, -1.4);
      c.lineTo(1.04, -1.2);
      for (let i = 0; i < 6; i++) c.arc(0.94 - i * 0.2, -1.2, 0.1, 0, Math.PI);
      c.closePath();
    });
    for (let i = 0; i < 3; i++) pen.form(look.pale, (c) => {
      const x = 0.04 + i * 0.4;
      c.moveTo(x + 0.02, -1.4);
      c.lineTo(x + 0.18, -1.4);
      c.lineTo(x + 0.2, -1.2);
      c.arc(x + 0.1, -1.2, 0.1, 0, Math.PI);
      c.closePath();
    }, 0);
  },
  // A child takes a small one home
  (pen, yard) => {
    pen.at(0.05, 0, 0.72, (p) => farmer(p, yard, 8, { ...STAND, hands: [[-0.14, -0.5], [0.3, -0.56]], feet: [[-0.14, 0], [0.16, 0]], mood: 'laugh' }, [null, (q) => q.line(yard.line, 0.022, [0, 0], [0, 0.08])], true));
    jar(pen, yard, yard.sparks[0], 0.27, -0.1, 0.26);
    pen.at(0.7, 0, 0.98, (p) => farmer(p, yard, 9, { ...STAND, hands: [[0.2, -0.62], [0.08, -0.5]], mood: 'smile' }), 0, true);
  },
  // The cat did not wear gloves
  (pen, yard) => {
    const { look, line, gold, sparks } = yard;
    pen.at(0.36, 0, 0.62, (p) => {
      const fur = near(look, 30, 0.6);
      const bristle = (x: number, y: number, rx: number, ry: number, count: number) => p.poly(fur, Array.from({ length: count * 2 }, (_, i) => {
        const [cx, cy] = polar(1, (i / (count * 2)) * TAU);
        const far = i % 2 ? 0.8 : 1.24 + (i % 3) * 0.08;
        return [x + cx * rx * far, y + cy * ry * far] as Dot;
      }));
      p.poly(fur, Array.from({ length: 17 }, (_, i): Dot => [-0.34 - i * 0.012 - (i % 2 ? 0.1 : -0.02), -0.2 - i * 0.055]).concat(Array.from({ length: 17 }, (_, i): Dot => [-0.5 + i * 0.016 + (i % 2 ? 0.1 : -0.02), -1.08 + i * 0.055])));
      for (const x of [-0.24, -0.08, 0.16, 0.3]) p.limb(fur, [[x, -0.24], [x * 1.1, 0]], [0.05, 0.045]);
      bristle(0, -0.42, 0.4, 0.26, 17);
      for (const s of [-1, 1]) p.poly(fur, [[0.3 + s * 0.05, -0.92], [0.3 + s * 0.22, -1.2], [0.3 + s * 0.27, -0.84]]);
      bristle(0.3, -0.74, 0.25, 0.22, 14);
      for (const s of [-1, 1]) {
        p.ball(gold, 0.3 + s * 0.1, -0.76, 0.075, 0.085, 0, 0.03);
        p.disc(line, 0.3 + s * 0.1, -0.76, 0.024, 0.036);
      }
      p.facet(near(look, 350, 0.6), [0.26, -0.67], [0.34, -0.67], [0.3, -0.63]);
      for (const s of [-1, 1]) for (const dy of [-0.03, 0.04]) p.line(line, 0.014, [0.3 + s * 0.12, -0.65 + dy], [0.3 + s * 0.34, -0.67 + dy * 2]);
    });
    for (const [x, y, t] of [[0.02, -0.5, -0.8], [0.84, -0.62, 0.7], [0.4, -0.94, 0]]) spark(pen, sparks[1 % sparks.length], line, x, y, 0.16, t);
  },
  // Rows of jars on a shelf, and somebody counts them
  (pen, yard) => {
    const { look, line, wood, sparks } = yard;
    for (const x of [0.28, 1.0]) pen.line(wood, 0.05, [x, 0], [x, -0.86]);
    for (const [row, y] of [-0.12, -0.5].entries()) {
      pen.box(wood, 0.22, y, 0.84, 0.05, 0.01);
      for (let i = 0; i < 3; i++) jar(pen, yard, sparks[(i + row) % sparks.length], 0.4 + i * 0.24, y, 0.27);
    }
    pen.at(0, 0, 0.96, (p) => farmer(p, yard, 10, { ...STAND, hands: [[0.16, -0.48], [0.28, -0.72]], mood: 'smile' }, [(q) => {
      q.box(look.pale, -0.06, -0.12, 0.16, 0.2, 0.01, 0.022);
      for (const y of [-0.06, -0.01, 0.04]) q.line(line, 0.012, [-0.02, y], [0.06, y]);
    }, null]));
  },
];

// scheme-mode: semantic — bg tints the stormy sky, foregrounds paint bolts and raincoats
export const lightningHarvestNight: PatternGenerator = {
  name: 'lightning-harvest-night',
  displayName: 'Lightning Harvest Night',
  description:
    'Stormy night on the lightning farm: happy farmers in raincoats and rubber boots catch branching bolts in jars, umbrellas and a butterfly net, tie them in bundles and sell small ones as lamps, while a cat bristles.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boltSize = getParam(options, paramDefs, 'boltSize');
    const branching = getParam(options, paramDefs, 'branching');
    const harvest = getParam(options, paramDefs, 'harvest');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.255, 60);
    const [slideX, slideY, firstCatcher, firstHelper, firstCoat, firstSpark, helperStep] = rolls(forkRand(rand), 7);
    const cellAt = forkPlaces(rand);
    const boltAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const airAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.36, 2.24];
    const [offX, offY] = [(slideX - 0.5) * across, 1.2 + (slideY - 0.5) * 0.7];
    const colors = look.single ? [0.5, 0.72, 0.36].map((level) => toned(look, look.brights[0], level)) : look.brights.map((color, i) => toned(look, color, 0.56 + [0, 0.12, -0.06][i % 3]));
    const blue = look.single ? look.brights[0] : nearestHue(look.brights, 235);
    // It is always night here, also with a light palette
    const sky = toned(look, look.night ? lerpColor(bg, blue, 0.5) : blue, look.single ? 0.14 : 0.2);
    const line = lerpColor(ink, sky, 0.2);
    const gold = near(look, 48, 0.86);
    const dusk = look.single ? toned(look, look.brights[0], 0.18) : lerpColor(sky, toned(look, nearestHue(look.brights, 290), 0.2), 0.55);
    const soil = [lerpColor(toned(look, look.single ? look.brights[0] : nearestHue(look.brights, 110), 0.3), sky, 0.2), lerpColor(toned(look, look.single ? look.brights[0] : nearestHue(look.brights, 25), 0.3), sky, 0.25)];
    const sparks = [gold, light(look, look.single ? look.brights[0] : nearestHue(look.brights, 195), 0.62), light(look, look.single ? look.brights[0] : nearestHue(look.brights, 330), 0.55)];
    const coats = [near(look, 46, 0.72), ...colors.map((color) => distinct(sky, [color, light(look, color, 0.4), pale], 90))];
    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const stride = pick([1, 5], helperStep);
    for (let r = Math.floor((-halfY - offY) / down) - 1; r <= Math.ceil((halfY - offY) / down) + 1; r++) {
      const base = offY + r * down;
      const shift = offX + wrap(r, 2) * across * 0.5;
      const mirror = wrap(r, 2) === 1;
      const cols = Array.from({ length: Math.ceil((halfX * 2) / across) + 4 }, (_, i) => Math.floor((-halfX - shift) / across) - 1 + i);
      const ground = (x: number) => base + Math.sin(x * 1.3 + r * 2.1) * 0.05 + Math.sin(x * 0.6 - r) * 0.05;
      const air = wrap(r, 2) ? sky : dusk;
      // Sky and clouds hide the end of the field behind
      pen.form(air, (c) => {
        for (let i = Math.floor(-halfX / 0.4) - 2; i * 0.4 < halfX + 1; i++) {
          const [lift, wide] = rolls(airAt(r, i, 0), 2);
          const [x, rx] = [i * 0.4, 0.34 + wide * 0.16];
          c.moveTo(x + rx, base - 1.94 + lift * 0.08);
          c.ellipse(x, base - 1.94 + lift * 0.08, rx, 0.13, 0, 0, TAU);
        }
        c.rect(-halfX - 1, base - 1.92, halfX * 2 + 2, down);
      }, 0);
      const cloudy = [lerpColor(air, pale, 0.22), lerpColor(air, pale, 0.13), lerpColor(air, ink, 0.25)];
      const cloud = (k: number) => pen.form(cloudy[2 - k], (c) => {
        for (let i = Math.floor(-halfX / 0.44) - 2; i * 0.44 < halfX + 1; i++) {
          const [lift, wide, high] = rolls(airAt(r, i, 1 + k), 3);
          const [x, y, rx, ry] = [(i + k * 0.4) * 0.44, base - 1.72 - k * 0.08 + lift * 0.1, 0.3 + wide * 0.2, 0.12 + high * 0.1];
          c.moveTo(x + rx, y);
          c.ellipse(x, y, rx, ry, 0, 0, TAU);
        }
        c.rect(-halfX - 1, base - 1.92, halfX * 2 + 2, 0.18 - k * 0.08);
      }, 0);
      cloud(0);
      cloud(1);

      // Rain far away
      const rain = (near: boolean) => pen.stroke(withAlpha(light(look, blue, 0.6), near ? 0.4 : 0.26), near ? 0.016 : 0.012, (c) => {
        for (let i = Math.floor(-halfX / 0.3) - 2; i * 0.3 < halfX + 1; i++) for (let j = 0; j < 4; j++) {
          const [dx, dy, long] = rolls(airAt(r, i, near ? 20 + j : 10 + j), 3);
          const [x, y] = [(i + dx) * 0.3, base - 1.66 + ((j + dy) / 4) * 1.75];
          c.moveTo(x, y);
          c.lineTo(x - 0.05 - long * 0.04, y + 0.14 + long * 0.12);
        }
      });
      rain(false);

      const cells = cols.map((col) => {
        const [dx, from, hue, turn] = rolls(cellAt(r, col), 4);
        const serial = col + r * 2;
        const x = shift + col * across + (dx - 0.5) * 0.14;
        const flip = turn < 0.5;
        const [aim, draw] = CATCHERS[wrap(serial * 2 + Math.floor(firstCatcher * CATCHERS.length), CATCHERS.length)];
        const size = 0.66;
        const color = sparks[wrap(serial + Math.floor(firstSpark * 3 + hue * 0.8), 3)];
        const target: Dot = [x + (flip ? -aim[0] : aim[0]) * size, ground(x) + aim[1] * size];
        const start: Dot = [x + 0.2 + (from - 0.5) * 0.9, base - 1.82];
        return { col, serial, x, flip, draw, size, color, target, start };
      });
      // The bolts are the largest things in the picture
      for (const { col, color, target, start } of cells) {
        const twigs = growBolt((id) => boltAt(r, col, id), start, target, 0.125 * boltSize, 1.12 * boltSize, branching);
        pen.clip((c) => c.rect(-halfX - 1, base - 1.84, halfX * 2 + 2, 1.9), () => drawBolt(pen, twigs, color, pale, color));
      }
      cloud(2);
      for (let i = Math.floor(-halfX / 0.9) - 1; i * 0.9 < halfX + 1; i++) {
        const [dx, dy, size] = rolls(airAt(r, i, 5), 3);
        pen.arc(lerpColor(air, pale, 0.32), 0.024, (i + dx) * 0.9, base - 1.74 + dy * 0.1, 0.07 + size * 0.08, Math.PI * 1.05, Math.PI * 1.95);
      }
      // Field with furrows and puddles
      const field = soil[wrap(r, 2)];
      pen.form(field, (c) => {
        c.moveTo(-halfX - 0.3, base + 0.9);
        for (let i = 0; i <= 60; i++) {
          const x = mix(-halfX - 0.3, halfX + 0.3, i / 60);
          c.lineTo(x, ground(x));
        }
        c.lineTo(halfX + 0.3, base + 0.9);
        c.closePath();
      }, 0.024);
      for (const [k, d] of [0.09, 0.2, 0.33].entries()) pen.stroke(lerpColor(field, k % 2 ? pale : ink, 0.2), 0.03, (c) => {
        for (let i = 0; i <= 60; i++) {
          const x = mix(-halfX - 0.3, halfX + 0.3, i / 60);
          c.lineTo(x, ground(x) + d + Math.sin(x * 9 + k) * 0.012);
        }
      });
      const yardAt = (col: number, k: number, serial: number): Yard => ({
        look,
        line,
        wood: lerpColor(near(look, 28, 0.5), near(look, 36, 0.6), 0.4),
        gold,
        glow: gold,
        glass: lerpColor(sky, pale, 0.34),
        steel: lerpColor(ink, pale, 0.66),
        red: near(look, 5, 0.52),
        coats: coats.map((_, i) => coats[wrap(i + serial + Math.floor(firstCoat * coats.length), coats.length)]),
        sparks,
        wear: (n) => wearOf(look, wearAt(r, col, k * 20 + n), sky, colors),
      });
      for (const { col, serial, x, flip, draw, size, color } of cells) {
        const [there, dx, puddle] = rolls(cellAt(r, col, 1), 3);
        pen.disc(withAlpha(color, 0.3), x, ground(x) + 0.05, 0.5, 0.05);
        pen.disc(lerpColor(field, pale, 0.3), x + across * (0.3 + puddle * 0.1), ground(x) + 0.26, 0.2 + puddle * 0.1, 0.03);
        const other = x + across * 0.5 + (dx - 0.5) * 0.1;
        if (there < harvest) pen.at(other - (mirror ? -0.26 : 0.26), ground(other) + 0.12, size, (p) => HELPERS[wrap(serial * stride + Math.floor(firstHelper * HELPERS.length), HELPERS.length)](p, yardAt(col, 1, serial + 2)), 0, mirror, 0.03);
        else for (const d of [-0.2, 0.1, 0.34]) spark(pen, color, line, other + d, ground(other + d) + 0.05, 0.16 + Math.abs(d) * 0.2, d * 0.4);
        pen.at(x, ground(x) + 0.05, size, (p) => draw(p, yardAt(col, 0, serial)), 0, flip, 0.03);
      }
      rain(true);
    }
    ctx.restore();
  },
};
