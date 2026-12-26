import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'octopusSize', label: 'Octopus Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'knots', label: 'Knots (simple to artful)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'lesson', label: 'Lesson (few to many pupils)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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
  /** Another head instead of a human one, with a radius of one */
  mask?: (pen: Pen) => void;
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
    if (extra.mask) extra.mask(head);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── True knots. A strand is a line in space: what is higher runs over what is lower. ─────────

type Spot = readonly [x: number, y: number, z: number];
type Knot = (t: number) => Spot;

/** A torus knot: `turns` times around the middle while it swings in and out `waves` times */
const torus = (turns: number, waves: number, fat = 2.2): Knot => (t) => {
  const r = (fat + Math.cos(waves * t * TAU)) / (fat + 1);
  return [r * Math.cos(turns * t * TAU), r * Math.sin(turns * t * TAU), Math.sin(waves * t * TAU)];
};
/** Closed lines inside a circle with a radius of one; at t = 0 each is at its outer edge, so that it can be cut open there */
const KNOTS: readonly Knot[] = [
  torus(2, 3, 2),
  (t) => [((2 + Math.cos(2 * t * TAU)) * Math.cos(3 * t * TAU)) / 3, ((2 + Math.cos(2 * t * TAU)) * Math.sin(3 * t * TAU)) / 3, Math.sin(4 * t * TAU)],
  torus(2, 5),
  (t) => [((2 + Math.cos(4 * t * TAU)) * Math.cos(3 * t * TAU)) / 3, ((2 + Math.cos(4 * t * TAU)) * Math.sin(3 * t * TAU)) / 3, Math.sin(8 * t * TAU)],
  torus(2, 7, 2.5),
  torus(3, 4, 1.7),
  torus(3, 5, 1.8),
  torus(2, 9, 2.8),
];

interface Strand {
  spots: readonly Spot[];
  color: string;
  mark: string;
  sucker: string;
  /** Width from t = 0 to 1 */
  width: (t: number) => number;
}

/** Draws strands piece by piece from the lowest to the highest, so that every crossing is right */
function tie(pen: Pen, strands: readonly Strand[]) {
  const { ctx, look, pixel } = pen;
  const step = 2;
  const pieces: { z: number; from: number; to: number; strand: Strand; dot?: boolean }[] = [];
  for (const strand of strands) for (let i = 0; i < strand.spots.length - 1; i += step) {
    const to = Math.min(strand.spots.length - 1, i + step);
    const height = (k: number) => (strand.spots[Math.max(0, k)][2] + strand.spots[Math.min(strand.spots.length - 1, Math.max(0, k) + step)]?.[2]) / 2;
    pieces.push({ z: height(i), from: i, to, strand });
    // A sucker comes after the pieces on both sides, or they would cut it
    if (i + 2 * step < strand.spots.length) pieces.push({ z: Math.max(height(i - step), height(i), height(i + step)) + 1e-6, from: i, to, strand, dot: true });
  }
  pieces.sort((a, b) => a.z - b.z);
  const run = (spots: readonly Spot[], from: number, to: number, color: string, wide: number, cap: CanvasLineCap) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = wide;
    ctx.lineCap = cap;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (let i = Math.max(0, from); i <= Math.min(spots.length - 1, to); i++) ctx.lineTo(spots[i][0], spots[i][1]);
    ctx.stroke();
  };
  for (const { from, to, strand, dot } of pieces) {
    const { spots, color, mark, sucker, width } = strand;
    const last = spots.length - 1;
    const wide = width((from + to) / 2 / last);
    const cap = to === last ? 'round' : 'butt';
    if (!dot) {
      run(spots, from - 1, to + 1, deep(look, color, 0.72), wide + Math.max(0.03, 2.4 / pixel), cap);
      run(spots, from - 1, to + 1, color, wide, cap);
      if (wide * pixel >= 5 && (from / step) % 4 < 2) run(spots, from, to + 0.4, mark, wide, 'butt');
      continue;
    }
    if (wide * pixel < 5) continue;
    const [a, b] = [spots[from], spots[to]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const [x, y] = [(a[0] + b[0]) / 2 - ((b[1] - a[1]) / long) * wide * 0.26, (a[1] + b[1]) / 2 + ((b[0] - a[0]) / long) * wide * 0.26];
    ctx.fillStyle = sucker;
    ctx.beginPath();
    ctx.arc(x, y, wide * 0.19, 0, TAU);
    ctx.fill();
  }
}

/** Evenly spaced spots on a smooth line */
const along = (points: readonly Dot[], z: number, steps: number): Spot[] => sampleLimb(points, points.map(() => 0), steps).map(([x, y]): Spot => [x, y, z]);

/** An arm runs from `base` to the knot, all the way through it and ends in a curl */
function armSpots(base: Dot, bend: Dot, [x, y]: Dot, r: number, knot: Knot, curl: number, pixel: number): Spot[] {
  const facing = Math.atan2(bend[1] - y, bend[0] - x);
  const count = pixel > 150 ? 124 : pixel > 90 ? 84 : 52;
  const cut = 0.022;
  const inside = Array.from({ length: count + 1 }, (_, i): Spot => {
    const [a, b, z] = knot(mix(cut, 1 - cut, i / count));
    const [cos, sin] = [Math.cos(facing), Math.sin(facing)];
    return [x + (a * cos - b * sin) * r, y + (a * sin + b * cos) * r, z];
  });
  const [first, last] = [inside[0], inside[count]];
  const lead = along([base, bend, [first[0], first[1]]], -2, pixel > 150 ? 14 : 8);
  const back = facing + curl * 0.5;
  const mid = polar(r * 1.34, back, x, y);
  const far = polar(r * 1.52, facing + curl * 1.05, x, y);
  const tip = polar(r * 1.24, facing + curl * 1.34, x, y);
  return [...lead.slice(0, -1), ...inside, ...along([[last[0], last[1]], mid, far, tip], -3, pixel > 150 ? 8 : 4).slice(1)];
}

const closed = (knot: Knot, x: number, y: number, r: number, steps: number, turn = 0): Spot[] => Array.from({ length: steps + 1 }, (_, i) => {
  const [a, b, z] = knot(i / steps);
  return [x + (a * Math.cos(turn) - b * Math.sin(turn)) * r, y + (a * Math.sin(turn) + b * Math.cos(turn)) * r, z];
});

// ── The teacher ─────────

interface Tones {
  line: string;
  white: string;
  water: string;
  sand: string;
  wood: string;
  slate: string;
  chalk: string;
  rope: string;
  weed: string;
  pink: string;
  hues: readonly string[];
}

/** Places of the four knots on one side, from the top to the bottom, with a bend on the way */
const PLACES: readonly { base: Dot; bend: Dot; at: Dot; curl: number }[] = [
  { base: [0.3, 0.02], bend: [0.56, -0.12], at: [0.68, -0.56], curl: -1.5 },
  { base: [0.27, 0.1], bend: [0.72, 0.09], at: [1.13, -0.17], curl: 1.4 },
  { base: [0.2, 0.17], bend: [0.52, 0.26], at: [0.92, 0.43], curl: 1.5 },
  { base: [0.09, 0.2], bend: [0.12, 0.34], at: [0.33, 0.62], curl: 1.5 },
];
const KNOT = 0.24;

function drawTeacher(pen: Pen, tones: Tones, color: string, second: string, knotOf: (arm: number) => Knot, glasses: boolean, mood: number, spots: number) {
  const { look } = pen;
  const sucker = lerpColor(color, look.pale, 0.72);
  const strands: Strand[] = [];
  for (const s of [-1, 1]) PLACES.forEach(({ base, bend, at, curl }, i) => {
    const tone = (i + (s > 0 ? 1 : 0)) % 2 ? color : deep(look, color, 0.17);
    const mirrored = ([x, y]: Dot): Dot => [x * s, y];
    strands.push({
      spots: armSpots(mirrored(base), mirrored(bend), mirrored(at), KNOT, knotOf(i + (s > 0 ? 4 : 0)), curl * s, pen.pixel),
      color: tone,
      mark: lerpColor(tone, second, 0.5),
      sucker,
      width: (t) => (t < 0.18 ? mix(0.13, 0.06, t / 0.18) : t > 0.9 ? mix(0.06, 0.028, (t - 0.9) / 0.1) : 0.06),
    });
  });
  tie(pen, strands);
  // Head over the arms
  const trace = (c: Ctx) => traceSmooth(c, [[0, -0.92], [0.33, -0.78], [0.43, -0.45], [0.31, -0.14], [0.36, 0.06], [0.2, 0.2], [0, 0.23], [-0.2, 0.2], [-0.36, 0.06], [-0.31, -0.14], [-0.43, -0.45], [-0.33, -0.78]]);
  pen.form(color, trace);
  pen.clip(trace, () => {
    const mark = lerpColor(color, second, 0.6);
    const own = [[-0.22, -0.76, 0.085], [0.06, -0.83, 0.07], [0.27, -0.66, 0.08], [-0.02, -0.62, 0.055], [-0.36, -0.5, 0.07], [0.39, -0.42, 0.06], [-0.14, -0.55, 0.035], [0.16, -0.54, 0.04]] as const;
    for (const [x, y, r] of own) {
      if (spots === 0) pen.disc(mark, x, y, r);
      else if (spots === 1) pen.stroke(mark, 0.026, (c) => c.arc(x, y, r * 0.8, 0, TAU));
    }
    if (spots === 2) for (let i = 0; i < 4; i++) pen.curve(mark, 0.04, [[-0.44, -0.6 - i * 0.09], [-0.2, -0.66 - i * 0.09], [0, -0.58 - i * 0.09], [0.2, -0.66 - i * 0.09], [0.44, -0.6 - i * 0.09]]);
    pen.disc(withAlpha(look.pale, 0.24), -0.2, -0.7, 0.07, 0.13, 0.5);
  });
  // Face
  const white = lerpColor(look.pale, tones.sand, 0.1);
  for (const s of [-1, 1]) {
    pen.ball(white, s * 0.15, -0.26, 0.115, 0.125);
    if (mood === 2) {
      pen.clip((c) => c.ellipse(s * 0.15, -0.26, 0.115, 0.125, 0, 0, TAU), () => pen.flat(deep(look, color, 0.18), s * 0.15 - 0.2, -0.42, 0.4, 0.17));
      pen.disc(look.ink, s * 0.15 + 0.02, -0.2, 0.05, 0.04);
    } else pen.disc(look.ink, s * 0.15 + (mood ? 0.03 : -0.03), -0.24, 0.055, 0.07);
    pen.disc(lerpColor(color, tones.pink, 0.7), s * 0.27, -0.1, 0.055, 0.035);
    pen.limb(deep(look, color, 0.6), [[s * 0.07, -0.42 - (mood === 1 ? 0.03 : 0)], [s * 0.24, -0.43 + (mood === 1 ? 0.03 : 0)]], [0.014, 0.014], 0);
    if (glasses) pen.stroke(tones.line, 0.026, (c) => c.arc(s * 0.15, -0.26, 0.145, 0, TAU));
  }
  if (glasses) pen.line(tones.line, 0.026, [-0.02, -0.28], [0.02, -0.28]);
  if (mood === 1) pen.disc(deep(look, color, 0.7), 0, -0.02, 0.05, 0.06);
  else pen.arc(deep(look, color, 0.7), 0.026, 0, -0.1, 0.09, 0.25, Math.PI - 0.25);
  // A mortarboard, because this is a school
  pen.poly(tones.line, [[-0.17, -0.89], [0.17, -0.89], [0.15, -0.99], [-0.15, -0.99]]);
  pen.poly(lerpColor(tones.line, look.pale, 0.14), [[0, -1.12], [0.34, -1.02], [0, -0.93], [-0.34, -1.02]]);
  pen.curve(tones.rope, 0.02, [[0, -1.02], [0.22, -1.0], [0.27, -0.86]]);
  pen.limb(tones.rope, [[0.27, -0.88], [0.275, -0.8]], [0.018, 0.03]);
}

// ── The class. Everybody is about half a unit tall and sits on y = 0. ─────────

const eyesOn = (pen: Pen, x: number, y: number, gap: number, r: number, away = 0) => {
  for (const s of [-1, 1]) {
    pen.ball(pen.look.pale, x + s * gap, y, r, r * 1.08, 0, 0.012);
    pen.disc(pen.look.ink, x + s * gap + away * r * 0.4, y, r * 0.5, r * 0.6);
  }
};
/** A plain rope as one strand */
const ropeOf = (tones: Tones, spots: readonly Spot[], width: number, color = tones.rope): Strand => ({ spots, color, mark: lerpColor(color, tones.wood, 0.4), sucker: lerpColor(color, tones.white, 0.5), width: () => width });
/** An overhand knot in a line that comes from the left and leaves to the right */
const overhand = (x: number, y: number, r: number): Spot[] => Array.from({ length: 49 }, (_, i): Spot => {
  const t = (i / 48 - 0.5) * 4.24;
  return [x + ((t ** 3 - 3 * t) / 3) * r, y - ((t ** 4 - 4 * t * t) / 4) * r, (t ** 5 - 10 * t) / 12];
});

type Pupil = (pen: Pen, tones: Tones, color: string, wear: Wear, other: string) => void;
const PUPILS: readonly Pupil[] = [
  // The small ones have become one ball
  (pen, tones, color, _wear, other) => {
    const third = distinct(color, [tones.pink, tones.weed, tones.white], 70);
    const strandOf = (tone: string, turn: number, k: number): Strand => ({ spots: closed(KNOTS[k], 0, -0.24, 0.27, 64, turn), color: tone, mark: tone, sucker: lerpColor(tone, tones.white, 0.7), width: () => 0.06 });
    tie(pen, [strandOf(color, 0, 0), strandOf(other, 1, 1), strandOf(third, 2.2, 0)]);
    for (const [x, y, tone, away] of [[-0.24, -0.46, color, 1], [0.23, -0.5, other, -1], [0.02, -0.2, third, 0]] as const) {
      pen.blob(tone, [[x, y - 0.17], [x + 0.12, y - 0.08], [x + 0.1, y + 0.08], [x, y + 0.11], [x - 0.1, y + 0.08], [x - 0.12, y - 0.08]]);
      eyesOn(pen, x, y - 0.01, 0.045, 0.034, away);
      pen.disc(pen.look.ink, x, y + 0.06, 0.018, 0.02);
    }
  },
  // The eel cheats by being a rope
  (pen, tones, color) => {
    const spots = overhand(0, -0.19, 0.2);
    const eel: Strand = { spots, color, mark: lerpColor(color, tones.line, 0.4), sucker: lerpColor(color, tones.white, 0.6), width: (t) => (t < 0.3 ? mix(0.03, 0.085, t / 0.3) : 0.085) };
    tie(pen, [eel]);
    const [x, y] = [spots[48][0], spots[48][1]];
    pen.at(x, y, 1, (p) => {
      p.blob(color, [[-0.06, 0.03], [-0.04, -0.09], [0.08, -0.15], [0.22, -0.09], [0.24, -0.02], [0.1, 0.03]]);
      p.ball(tones.white, 0.07, -0.08, 0.032);
      p.disc(p.look.ink, 0.08, -0.075, 0.016);
      p.curve(p.look.ink, 0.014, [[0.12, -0.02], [0.18, -0.025], [0.225, -0.06]]);
    });
  },
  // A sailor takes notes
  (pen, tones, _color, wear) => {
    pen.box(tones.wood, -0.16, -0.12, 0.26, 0.12, 0.02);
    pen.at(0, 0, 0.7, (p) => drawPerson(p, { ...wear, cloth: 1, trim: distinct(wear.top, [tones.white, tones.line], 90) }, { hip: [-0.06, -0.2], neck: [-0.02, -0.52], hands: [[0.2, -0.32], [0.22, -0.4]], feet: [[0.24, 0], [0.3, 0]], legs: [-1, -1], nod: 0.2, mood: 'puff' }, {
      head: (h) => {
        h.box(tones.white, -0.95, -1.12, 1.9, 0.46, 0.2);
        h.ball(tones.white, 0, -1.2, 0.86, 0.3);
      },
      held: [(q) => {
        q.poly(tones.white, [[-0.08, 0.04], [0.16, 0.0], [0.2, -0.2], [-0.03, -0.17]]);
        for (const k of [0, 1, 2]) q.line(tones.line, 0.014, [0, -0.02 - k * 0.045], [0.13, -0.045 - k * 0.045]);
      }, (q) => q.line(tones.pink, 0.022, [0, 0.03], [-0.05, -0.1])],
    }));
  },
  // The crab is caught in its own homework
  (pen, tones, color) => {
    for (const s of [-1, 1]) {
      for (const k of [0, 1, 2]) pen.limb(color, [[s * 0.16, -0.12], [s * (0.3 + k * 0.05), -0.15 + k * 0.03], [s * (0.33 + k * 0.06), 0]], [0.026, 0.022, 0.012]);
      pen.limb(color, [[s * 0.18, -0.2], [s * 0.34, -0.26], [s * 0.3, -0.4]], [0.034, 0.03, 0.03]);
      pen.limb(color, [[s * 0.06, -0.26], [s * 0.07, -0.4]], [0.014, 0.014]);
    }
    pen.blob(color, [[-0.26, -0.18], [-0.14, -0.3], [0.14, -0.3], [0.26, -0.18], [0.12, -0.05], [-0.12, -0.05]]);
    eyesOn(pen, 0, -0.42, 0.07, 0.04);
    pen.arc(pen.look.ink, 0.014, 0, -0.19, 0.05, 0.2, Math.PI - 0.2);
    tie(pen, [ropeOf(tones, [...along([[-0.3, -0.42], [-0.34, -0.62]], -2, 5), ...closed(KNOTS[0], 0, -0.62, 0.15, 40, Math.PI), ...along([[0.3, -0.58], [0.3, -0.42]], -2, 5)], 0.032)]);
    for (const s of [-1, 1]) {
      pen.form(color, (c) => {
        c.moveTo(s * 0.3, -0.36);
        c.bezierCurveTo(s * 0.16, -0.42, s * 0.18, -0.54, s * 0.27, -0.55);
        c.lineTo(s * 0.3, -0.45);
        c.lineTo(s * 0.35, -0.56);
        c.bezierCurveTo(s * 0.44, -0.52, s * 0.42, -0.4, s * 0.3, -0.36);
      });
    }
  },
  // A fish with a very neat bow
  (pen, tones, color, _wear, other) => {
    pen.line(tones.wood, 0.05, [0, 0], [0, -0.1]);
    pen.box(tones.wood, -0.15, -0.13, 0.3, 0.05, 0.02);
    pen.poly(other, [[-0.24, -0.3], [-0.46, -0.46], [-0.42, -0.29], [-0.46, -0.12]]);
    const body = (c: Ctx) => traceSmooth(c, [[-0.28, -0.3], [-0.06, -0.47], [0.2, -0.44], [0.36, -0.29], [0.2, -0.15], [-0.06, -0.13]]);
    pen.form(color, body);
    pen.clip(body, () => {
      for (const x of [-0.14, 0, 0.13]) pen.flat(other, x - 0.12, -0.5, 0.05, 0.4);
    });
    pen.poly(other, [[-0.06, -0.46], [0.02, -0.6], [0.16, -0.45]]);
    pen.ball(tones.white, 0.22, -0.33, 0.05);
    pen.disc(pen.look.ink, 0.235, -0.33, 0.026);
    pen.curve(pen.look.ink, 0.014, [[0.34, -0.26], [0.28, -0.24], [0.25, -0.26]]);
    for (const s of [-1, 1]) pen.blob(tones.rope, [[-0.27, -0.3], [-0.24 + s * 0.02, -0.3 + s * 0.15], [-0.36, -0.3 + s * 0.16]]);
    pen.ball(tones.rope, -0.27, -0.3, 0.035);
  },
  // A sea horse with a knot in the tail
  (pen, tones, color, _wear, other) => {
    const tail = [...along([[0.0, -0.4], [0.05, -0.3]], -2, 6), ...closed(torus(2, 3, 2), 0.02, -0.15, 0.13, 40, -1.2)];
    tie(pen, [{ spots: tail, color, mark: other, sucker: color, width: () => 0.05 }]);
    pen.poly(other, [[-0.08, -0.62], [-0.24, -0.56], [-0.2, -0.48], [-0.24, -0.4], [-0.06, -0.4]]);
    pen.limb(color, [[0.02, -0.78], [-0.05, -0.62], [0.04, -0.44], [0.03, -0.32]], [0.07, 0.085, 0.09, 0.04]);
    for (let i = 0; i < 4; i++) pen.line(other, 0.018, [0.0 + i * 0.006, -0.62 + i * 0.07], [0.1, -0.6 + i * 0.07]);
    pen.blob(color, [[-0.06, -0.86], [0.06, -0.9], [0.14, -0.82], [0.32, -0.78], [0.32, -0.72], [0.12, -0.7], [-0.02, -0.72]]);
    for (const [x, y] of [[-0.06, -0.9], [0.02, -0.95], [0.09, -0.92]]) pen.ball(other, x, y, 0.03);
    pen.ball(tones.white, 0.08, -0.81, 0.038);
    pen.disc(pen.look.ink, 0.09, -0.81, 0.02);
  },
  // A star with five ends and no idea which one to use
  (pen, tones, color) => {
    const ends = Array.from({ length: 10 }, (_, i): Dot => polar(i % 2 ? 0.16 : 0.36, -Math.PI / 2 + (i * TAU) / 10, 0, -0.31));
    pen.blob(color, ends);
    for (let i = 0; i < 5; i++) for (const r of [0.17, 0.25]) pen.disc(lerpColor(color, tones.white, 0.6), ...polar(r, -Math.PI / 2 + (i * TAU) / 5, 0, -0.31), 0.022);
    eyesOn(pen, 0, -0.35, 0.055, 0.042, 1);
    pen.disc(pen.look.ink, 0, -0.26, 0.022, 0.026);
    tie(pen, [ropeOf(tones, [...along([[-0.42, -0.36], [-0.3, -0.42], [-0.32, -0.54]], -2, 6), ...along([[-0.32, -0.54], [-0.44, -0.6], [-0.46, -0.4], [-0.3, -0.36], [-0.24, -0.2], [-0.4, -0.08]], 2, 6)], 0.034)]);
  },
  // A child in a diving suit with a proper trefoil
  (pen, tones, _color, wear) => {
    pen.at(0, 0, 0.66, (p) => drawPerson(p, { ...wear, child: true, legs: 'trousers', low: wear.top, build: 1.3, style: 0 }, { hip: [0, -0.42], neck: [0, -0.74], hands: [[-0.2, -0.5], [0.2, -0.5]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' }, {
      head: (h) => {
        h.stroke(tones.wood, 0.34, (c) => c.arc(0, 0, 1.25, 0, TAU));
        h.stroke(tones.rope, 0.22, (c) => c.arc(0, 0, 1.25, 0, TAU));
        h.disc(withAlpha(tones.water, 0.24), 0, 0, 1.12);
        for (let i = 0; i < 6; i++) h.disc(tones.wood, ...polar(1.25, (i / 6) * TAU + 0.5), 0.09);
      },
    }));
    tie(pen, [ropeOf(tones, [...along([[-0.13, -0.33], [-0.2, -0.24]], -2, 4), ...closed(KNOTS[0], 0, -0.24, 0.12, 40, Math.PI), ...along([[0.12, -0.26], [0.13, -0.33]], -2, 4)], 0.028)]);
  },
  // The turtle has packed itself
  (pen, tones, color, _wear, other) => {
    for (const x of [-0.2, 0.2]) pen.limb(color, [[x, -0.14], [x * 1.2, -0.02]], [0.055, 0.045]);
    pen.limb(color, [[0.24, -0.18], [0.36, -0.26], [0.4, -0.34]], [0.05, 0.045, 0.07]);
    pen.ball(tones.white, 0.42, -0.36, 0.028);
    pen.disc(pen.look.ink, 0.43, -0.36, 0.015);
    const shell = (c: Ctx) => {
      c.moveTo(-0.34, -0.1);
      c.bezierCurveTo(-0.34, -0.5, 0.32, -0.5, 0.32, -0.1);
      c.closePath();
    };
    pen.form(other, shell);
    pen.clip(shell, () => {
      for (const [x, y] of [[-0.18, -0.22], [0.02, -0.3], [0.2, -0.2]]) pen.disc(deep(pen.look, other, 0.25), x, y, 0.07, 0.06);
      pen.line(tones.line, 0.055, [0.0, -0.5], [-0.02, -0.08]);
      pen.line(tones.rope, 0.036, [0.0, -0.5], [-0.02, -0.08]);
      pen.line(tones.line, 0.055, [-0.4, -0.24], [0.4, -0.24]);
      pen.line(tones.rope, 0.036, [-0.4, -0.24], [0.4, -0.24]);
    });
    for (const s of [-1, 1]) pen.blob(tones.rope, [[0, -0.4], [s * 0.14, -0.53], [s * 0.18, -0.41]]);
    pen.ball(tones.rope, 0, -0.4, 0.032);
  },
  // Nobody knows whose arm this is
  (pen, tones, color) => {
    const spots = along([[-0.05, 0.04], [0.02, -0.3], [-0.12, -0.6], [0.08, -0.82], [0.22, -0.66], [0.12, -0.56]], 1, 8);
    tie(pen, [{ spots, color, mark: lerpColor(color, tones.white, 0.3), sucker: lerpColor(color, tones.white, 0.75), width: (t) => mix(0.13, 0.04, t) }]);
    pen.blob(tones.sand, [[-0.22, 0.05], [-0.1, -0.05], [0.08, -0.06], [0.2, 0.05]]);
  },
];

/** A slate on an easel with a chalk drawing of a knot */
function drawSlate(pen: Pen, tones: Tones, knot: Knot, turn: number) {
  for (const s of [-1, 1]) pen.line(tones.wood, 0.032, [s * 0.1, -0.66], [s * 0.22, 0]);
  pen.box(tones.wood, -0.31, -0.7, 0.62, 0.5, 0.03);
  pen.flat(tones.slate, -0.27, -0.66, 0.54, 0.42, 0.01);
  const { ctx } = pen;
  const spots = closed(knot, 0, -0.45, 0.17, 96, turn);
  const pieces = Array.from({ length: 48 }, (_, i) => i * 2).sort((a, b) => spots[a + 1][2] - spots[b + 1][2]);
  for (const from of pieces) for (const [color, wide] of [[tones.slate, 0.05], [tones.chalk, 0.02]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = wide;
    ctx.lineCap = 'butt';
    ctx.beginPath();
    for (let i = Math.max(0, from - 1); i <= Math.min(96, from + 3); i++) ctx.lineTo(spots[i][0], spots[i][1]);
    ctx.stroke();
  }
}

function drawWeed(pen: Pen, color: string, kind: number, sway: number) {
  if (kind === 0) for (const [x, high] of [[-0.12, 0.42], [0, 0.62], [0.12, 0.36]]) {
    pen.limb(color, [[x, 0.02], [x + sway * 0.08, -high * 0.35], [x - sway * 0.06, -high * 0.7], [x + sway * 0.05, -high]], [0.022, 0.045, 0.035, 0.008]);
  } else {
    for (const [x, y, turn] of [[-0.16, -0.36, -0.5], [0.02, -0.5, 0], [0.18, -0.34, 0.5]]) {
      pen.limb(color, [[0, 0.02], [x * 0.5, y * 0.5], [x, y]], [0.04, 0.035, 0.03]);
      pen.limb(color, [[x * 0.6, y * 0.6], polar(0.18, turn - 1.2, x * 0.6, y * 0.6)], [0.03, 0.026]);
    }
  }
}

const ACROSS = 3.0;
const DOWN = 2.56;

// scheme-mode: semantic — bg tints the water, foregrounds for octopuses, ropes and pupils
export const octopusKnotLesson: PatternGenerator = {
  name: 'octopus-knot-lesson',
  displayName: 'Octopus Knot Lesson',
  description:
    'Big octopuses teach knots with all they have: eight arms show eight true knots. In class the small ones have become a ball, an eel cheats by being a rope, a sailor takes notes, and nobody knows whose arm that is.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const octopusSize = getParam(options, paramDefs, 'octopusSize');
    const knots = getParam(options, paramDefs, 'knots');
    const lesson = getParam(options, paramDefs, 'lesson');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.335, 80);
    const [slideX, slideY, first, hue, strideRoll] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = single ? [0.34, 0.54, 0.72].map((level) => toned(look, look.brights[0], night ? level + 0.08 : level - 0.06)) : look.brights;
    const sea = near(look, 195, night ? 0.2 : 0.7);
    const water = night ? toned(look, lerpColor(bg, sea, 0.5), 0.13) : lerpColor(lerpColor(bg, sea, single ? 0.3 : 0.66), pale, 0.12);
    const hues = colors.map((color, i) => toned(look, color, (night ? 0.62 : 0.5) + [0, 0.1, -0.05][i % 3])).filter((color, i) => i === 0 || contrastRatio(color, water) >= 1.35);
    const tones: Tones = {
      line: lerpColor(ink, colors[0], 0.05),
      white: pale,
      water,
      sand: night ? toned(look, near(look, 40, 0.5), 0.34) : lerpColor(near(look, 42, 0.8), pale, 0.45),
      wood: near(look, 24, night ? 0.44 : 0.4),
      slate: lerpColor(ink, near(look, 160, 0.3), 0.3),
      chalk: pale,
      rope: near(look, 42, 0.74),
      weed: near(look, 140, night ? 0.42 : 0.46),
      pink: near(look, 2, 0.6),
      hues,
    };
    pen.flat(water, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const soft = night ? lerpColor(water, pale, 0.08) : lerpColor(water, pale, 0.3);
    const offX = (slideX - 0.5) * ACROSS;
    const offY = -0.3 + (slideY - 0.5) * 0.9;
    const stride = strideRoll < 0.5 ? 1 : 3;
    const [r0, r1] = [Math.floor((-halfY - offY) / DOWN) - 1, Math.ceil((halfY - offY) / DOWN) + 1];
    for (let row = r0; row <= r1; row++) {
      const y = offY + row * DOWN;
      const floor = y + 1.36;
      if (y - 1.3 > halfY || floor + 0.9 < -halfY) continue;
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / ACROSS) - 1, Math.ceil((halfX - shift) / ACROSS) + 1];
      // Light and dark water in wide waves
      for (const [dy, high] of [[-0.75, 0.16], [-0.1, 0.12], [0.5, 0.16]]) pen.form(soft, (c) => {
        const end = halfX + 0.8;
        c.moveTo(-end, y + dy);
        for (let x = Math.floor((-end - shift) / 0.75) * 0.75 + shift; x < end; x += 0.75) c.quadraticCurveTo(x + 0.375, y + dy - 0.14, x + 0.75, y + dy);
        for (let x = Math.ceil((end - shift) / 0.75) * 0.75 + shift; x > -end; x -= 0.75) c.quadraticCurveTo(x - 0.375, y + dy + high - 0.14, x - 0.75, y + dy + high);
        c.closePath();
      }, 0);
      // The floor of the classroom
      const ground = (lift: number, color: string) => pen.form(color, (c) => {
        const end = halfX + 0.8;
        c.moveTo(-end, floor + 0.3);
        for (let x = Math.floor((-end - shift) / 1.5) * 1.5 + shift; x <= end + 1.5; x += 0.75) c.quadraticCurveTo(x - 0.375, floor - lift - 0.05, x, floor - lift + (Math.round((x - shift) / 0.75) % 2 ? 0.03 : 0));
        c.lineTo(end, floor + 0.3);
        c.closePath();
      }, 0);
      for (let col = from; col <= to; col++) for (const k of [0, 1, 2]) {
        const [a, b, c, d] = rolls(placeAt(row, col, 30 + k), 4);
        pen.at(shift + (col + (k + a) / 3) * ACROSS, floor - 0.06, 0.75 + b * 0.5, (p) => drawWeed(p, c < 0.5 ? tones.weed : lerpColor(hues[Math.floor(d * hues.length)], water, 0.45), d < 0.6 ? 0 : 1, a < 0.5 ? 1 : -1), 0, false, 0);
      }
      ground(0.12, night ? lerpColor(tones.sand, water, 0.45) : lerpColor(tones.sand, water, 0.4));
      ground(0.0, tones.sand);
      pen.flat(tones.sand, -halfX - 0.1, floor + 0.12, halfX * 2 + 0.2, 0.2);
      for (let x = Math.floor((-halfX - shift) / 0.75) * 0.75 + shift; x < halfX + 1; x += 0.75) pen.form(water, (c) => c.ellipse(x, floor + 0.34, 0.4, 0.08, 0, Math.PI, TAU), 0);

      for (let col = from; col <= to; col++) {
        const x = shift + col * ACROSS;
        if (x < -halfX - 1.7 || x > halfX + 1.7) continue;
        const [face, artful, marks, lens, bubble, lift] = rolls(placeAt(row, col), 6);
        const serial = col * stride + row * 2;
        const color = hues[wrap(serial + Math.floor(hue * 7), hues.length)];
        const second = distinct(color, [hues[wrap(serial + 1 + Math.floor(hue * 7), hues.length)], ...hues, pale, ink], 90);
        const turn = Math.floor(artful * 8);
        const reach = Math.round(1 + (knots - 0.1) * 8);
        pen.at(x, y + (lift - 0.5) * 0.12, octopusSize, (p) => drawTeacher(p, tones, color, second, (arm) => KNOTS[wrap(arm * 3 + turn, 8) % reach], lens < 0.5, Math.floor(face * 3), Math.floor(marks * 3)));
        for (let k = 0; k < 5; k++) {
          const r = 0.03 + ((bubble * (k + 3) * 7) % 1) * 0.05;
          const [bx, by] = [x + ACROSS * 0.5 + (((bubble * (k + 2) * 13) % 1) - 0.5) * 0.36, y - 0.8 + k * 0.3];
          pen.stroke(lerpColor(water, pale, 0.7), 0.016, (c) => c.arc(bx, by, r, 0, TAU));
          pen.disc(lerpColor(water, pale, 0.7), bx - r * 0.35, by - r * 0.35, r * 0.2);
        }
      }
      const PLACE = 0.75;
      const [p0, p1] = [Math.floor((-halfX - shift) / PLACE) - 1, Math.ceil((halfX - shift) / PLACE) + 1];
      for (let i = p0; i <= p1; i++) {
        const x = shift + (i + 0.5) * PLACE;
        const [here, tint, other, flip, sink] = rolls(placeAt(row, i, 7), 5);
        const seat = wrap(i * 3 + row * 4 + Math.floor(first * 11), 11);
        const color = distinct(tones.sand, [hues[Math.floor(tint * hues.length)], ...hues, ink], 80);
        const wear = wearOf(look, wearAt(row, i), water, hues);
        if (here > lesson && seat !== 0) continue;
        pen.disc(withAlpha(ink, 0.16), x, floor + 0.09 + sink * 0.05, 0.3, 0.035);
        pen.at(x, floor + 0.08 + sink * 0.05, 1, (p) => {
          if (seat === 10) drawSlate(p, tones, KNOTS[Math.floor(tint * 5)], other * 3);
          else PUPILS[seat](p, tones, color, wear, distinct(color, [hues[Math.floor(other * hues.length)], ...hues, pale, ink], 90));
        }, 0, flip < 0.5 && seat !== 10);
      }
    }
    ctx.restore();
  },
};
