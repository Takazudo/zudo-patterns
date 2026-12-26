import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'peakSize', label: 'Peak Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'echoes', label: 'Echoes', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'callers', label: 'Callers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Animals ─────────

type Beast = 'cat' | 'mouse' | 'bear' | 'rabbit' | 'dog' | 'frog' | 'pig' | 'fox' | 'goat';

/** The head of an animal from the front, with a radius of one */
function beastHead(pen: Pen, kind: Beast, fur: string, mood: Mood = 'smile') {
  const { look } = pen;
  const dark = distinct(fur, [look.ink, look.pale], 90);
  const soft = lerpColor(fur, look.pale, 0.55);
  const pink = lerpColor(near(look, 355, 0.62), look.pale, 0.2);
  const eyes = (gap: number, y: number, r = 0.13) => {
    for (const side of [-1, 1]) {
      if (mood === 'shut' || mood === 'laugh') pen.arc(dark, 0.11, side * gap, y + 0.08, 0.17, Math.PI + 0.2, TAU - 0.2);
      else if (mood === 'sleep') pen.arc(dark, 0.11, side * gap, y - 0.06, 0.17, 0.2, Math.PI - 0.2);
      else pen.disc(dark, side * gap, y, r, r * 1.3);
    }
  };
  const mouth = (y: number, w = 0.24) => {
    if (mood === 'open') pen.disc(dark, 0, y + 0.14, 0.14, 0.18);
    else if (mood === 'laugh') pen.form(dark, (c) => {
      c.moveTo(-w, y);
      c.quadraticCurveTo(0, y + 0.08, w, y);
      c.quadraticCurveTo(0, y + 0.56, -w, y);
    }, 0);
    else if (mood === 'puff') pen.line(dark, 0.09, [-0.1, y + 0.1], [0.1, y + 0.1]);
    else for (const side of [-1, 1]) pen.arc(dark, 0.08, side * w * 0.5, y, w * 0.5, 0.1, Math.PI - 0.1);
  };
  if (kind === 'frog') {
    for (const side of [-1, 1]) pen.ball(fur, side * 0.52, -0.62, 0.42);
    pen.ball(fur, 0, 0.06, 1.16, 0.86);
    pen.disc(fur, 0, -0.3, 0.8, 0.4);
    pen.disc(soft, 0, 0.5, 0.78, 0.36);
    for (const side of [-1, 1]) {
      if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(dark, 0.11, side * 0.52, -0.62, 0.2, mood === 'sleep' ? 0.2 : Math.PI + 0.2, mood === 'sleep' ? Math.PI - 0.2 : TAU - 0.2);
      else {
        pen.disc(lerpColor(near(look, 48, 0.76), look.pale, 0.3), side * 0.52, -0.64, 0.27);
        pen.disc(look.ink, side * 0.5, -0.62, 0.12, 0.2);
      }
      pen.disc(lerpColor(fur, pink, 0.6), side * 0.82, 0.16, 0.16, 0.12);
    }
    if (mood === 'open' || mood === 'laugh') mouth(0.2, 0.46);
    else pen.arc(dark, 0.09, 0, -0.32, 0.72, 0.3, Math.PI - 0.3);
    return;
  }
  if (kind === 'rabbit') for (const side of [-1, 1]) {
    pen.at(side * 0.4, -0.7, 1, (ear) => {
      ear.ball(fur, 0, -0.72, 0.27, 0.84);
      ear.disc(pink, 0, -0.66, 0.12, 0.6);
    }, side * 0.16);
  } else if (kind === 'mouse') for (const side of [-1, 1]) {
    pen.ball(fur, side * 0.86, -0.72, 0.62);
    pen.disc(pink, side * 0.86, -0.7, 0.4);
  } else if (kind === 'bear') for (const side of [-1, 1]) {
    pen.ball(fur, side * 0.72, -0.72, 0.38);
    pen.disc(soft, side * 0.72, -0.7, 0.2);
  } else if (kind === 'cat' || kind === 'fox' || kind === 'pig') for (const side of [-1, 1]) {
    const high = kind === 'pig' ? -1.12 : -1.42;
    pen.poly(fur, [[side * 0.98, -0.2], [side * 0.92, high], [side * 0.2, -0.8]]);
    pen.facet(kind === 'fox' ? dark : pink, [side * 0.86, -0.56], [side * 0.84, high * 0.84], [side * 0.46, -0.76]);
  } else if (kind === 'goat') for (const side of [-1, 1]) {
    pen.limb(near(look, 38, 0.5), [[side * 0.32, -0.8], [side * 0.5, -1.3], [side * 0.86, -1.5]], [0.17, 0.13, 0.04]);
    pen.limb(fur, [[side * 0.8, -0.4], [side * 1.4, -0.2]], [0.2, 0.08]);
  }
  if (kind === 'fox') {
    pen.blob(fur, [[0, -0.92], [0.82, -0.66], [1.08, 0], [0.56, 0.56], [0, 1.04], [-0.56, 0.56], [-1.08, 0], [-0.82, -0.66]]);
    for (const side of [-1, 1]) pen.blob(look.pale, [[side * 0.1, 0.3], [side * 0.6, 0.02], [side * 0.98, 0.1], [side * 0.54, 0.56], [side * 0.04, 0.98]], 0);
  } else if (kind === 'goat') pen.blob(fur, [[0, -0.95], [0.66, -0.7], [0.72, 0], [0.5, 0.66], [0, 0.96], [-0.5, 0.66], [-0.72, 0], [-0.66, -0.7]]);
  else pen.ball(fur, 0, 0, 1, 0.92);
  if (kind === 'dog') for (const side of [-1, 1]) pen.blob(deep(look, fur, 0.4), [[side * 0.6, -0.86], [side * 1.05, -0.6], [side * 1.3, 0.2], [side * 1.04, 0.6], [side * 0.82, 0.1]]);
  if (kind === 'bear' || kind === 'dog') pen.disc(soft, 0, 0.36, 0.46, 0.38);
  if (kind === 'goat') pen.disc(soft, 0, 0.56, 0.38, 0.32);
  if (kind === 'cat') for (const x of [-0.26, 0, 0.26]) pen.line(deep(look, fur, 0.45), 0.09, [x, -0.84], [x * 0.8, -0.54]);
  eyes(kind === 'pig' || kind === 'goat' ? 0.44 : 0.4, kind === 'goat' ? -0.24 : -0.1);
  if (kind === 'pig') {
    pen.ball(lerpColor(fur, pink, 0.5), 0, 0.26, 0.36, 0.26, 0, 0.06);
    for (const side of [-1, 1]) pen.disc(dark, side * 0.13, 0.26, 0.06, 0.1);
    mouth(0.6, 0.2);
    return;
  }
  const nose = kind === 'fox' ? 0.8 : kind === 'goat' ? 0.44 : 0.2;
  pen.form(kind === 'cat' || kind === 'mouse' || kind === 'rabbit' ? deep(look, pink, 0.2) : dark, (c) => c.ellipse(0, nose, 0.16, 0.11, 0, 0, TAU), 0);
  if (kind !== 'fox') mouth(nose + 0.16);
  if (kind === 'rabbit') pen.flat(look.pale, -0.11, nose + 0.26, 0.22, 0.2, 0.04);
  if ((kind === 'cat' || kind === 'mouse') && pen.pixel > 10) for (const side of [-1, 1]) for (const dy of [0.24, 0.44]) pen.line(dark, 0.045, [side * 0.6, dy], [side * 1.3, dy + (dy - 0.34) * 0.8]);
  if (kind === 'goat') pen.blob(soft, [[-0.2, 0.86], [0.2, 0.86], [0.06, 1.4]], 0.04);
}

/** Clothes for an animal that stands and works like a person */
const furred = (wear: Wear, fur: string): Wear => ({ ...wear, skin: fur, hat: 'none', shoe: fur });

/** A cow from the side, about one unit long, standing on y = 0 */
function drawCow(pen: Pen, coat: string, patch: string, pink: string, sits = false) {
  const { look } = pen;
  const hoof = deep(look, patch, 0.5);
  const leg = (x: number, far: boolean) => {
    const to = sits ? x + 0.1 : x;
    pen.limb(far ? deep(look, coat, 0.2) : coat, [[x, -0.34], [to, sits ? -0.12 : -0.05]], [0.065, 0.045]);
    pen.box(hoof, to - 0.05, sits ? -0.13 : -0.06, 0.1, 0.07, 0.015);
  };
  pen.curve(deep(look, coat, 0.6), 0.03, [[-0.48, -0.56], [-0.6, -0.5], [-0.58, -0.28]]);
  pen.ball(patch, -0.58, -0.24, 0.035, 0.06);
  leg(-0.28, true);
  leg(0.34, true);
  pen.ball(pink, -0.1, -0.25, 0.12, 0.09);
  const trace = (c: Ctx) => traceSmooth(c, [[-0.5, -0.56], [-0.2, -0.64], [0.2, -0.62], [0.44, -0.68], [0.46, -0.4], [0.3, -0.26], [-0.2, -0.26], [-0.48, -0.32]]);
  pen.form(coat, trace);
  pen.clip(trace, () => {
    pen.disc(patch, -0.3, -0.58, 0.19, 0.14, 0.3);
    pen.disc(patch, 0.08, -0.34, 0.16, 0.12, -0.3);
    pen.disc(patch, 0.4, -0.62, 0.12, 0.12);
  });
  leg(-0.38, false);
  leg(0.26, false);
  for (const s of [-1, 1]) pen.limb(near(look, 40, 0.7), [[0.56 + s * 0.08, -0.84], [0.56 + s * 0.15, -0.95]], [0.028, 0.01]);
  for (const s of [-1, 1]) pen.ball(s < 0 ? patch : coat, 0.56 + s * 0.17, -0.77, 0.08, 0.04, s * 0.3);
  pen.blob(coat, [[0.44, -0.82], [0.56, -0.87], [0.68, -0.82], [0.69, -0.62], [0.56, -0.52], [0.43, -0.62]]);
  pen.ball(pink, 0.56, -0.57, 0.13, 0.085);
  for (const s of [-1, 1]) {
    pen.disc(hoof, 0.56 + s * 0.045, -0.59, 0.016, 0.022);
    pen.disc(look.ink, 0.56 + s * 0.06, -0.74, 0.02, 0.027);
  }
}

/** A person, or an animal that works like one */
interface Folk {
  wear: Wear;
  beast: Beast | null;
}

const FURS: readonly (readonly [Beast, number, number])[] = [['bear', 26, 0.44], ['pig', 350, 0.74], ['cat', 34, 0.7], ['mouse', 230, 0.66], ['rabbit', 40, 0.88], ['fox', 20, 0.58], ['frog', 120, 0.58], ['dog', 30, 0.76], ['goat', 44, 0.86]];

function folkOf(look: Look, rand: Rand, behind: string, colors: readonly string[], animals: number): Folk {
  const wear = wearOf(look, rand, behind, colors);
  const [a, b, c] = rolls(rand, 3);
  const [beast, hue, level] = FURS[Math.floor(b * FURS.length)];
  if (a < animals) return { wear: furred(wear, near(look, hue, level)), beast };
  return { wear: { ...wear, child: c > 0.8, hat: pick(['none', 'straw', 'none', 'scarf', 'none', 'cap', 'none', 'straw', 'bow'] as const, b) }, beast: null };
}

const STANDS = { hip: [-0.01, -0.47], neck: [-0.01, -0.79], feet: [[-0.085, -0.035], [0.075, -0.035]] } as const;

/** Stands on y = 0, one unit tall; elbows point away from the face when a hand goes up */
function drawFolk(pen: Pen, { wear, beast }: Folk, pose: Partial<Pose> & Pick<Pose, 'hands'>, extra: Extras = {}) {
  const { hands, face = 0, mood = 'smile' } = pose;
  const high = pose.neck ? pose.neck[1] : STANDS.neck[1];
  drawPerson(pen, wear, { ...STANDS, arms: face ? undefined : [hands[0][1] < high ? -1 : 1, hands[1][1] < high ? 1 : -1], ...pose, face, mood }, {
    ...extra,
    mask: beast ? (h) => h.at(0, -0.1, 1.2, (b) => beastHead(b, beast, wear.skin, mood), 0, false, 0.11) : undefined,
  });
}

interface Tones {
  sky: string;
  far: string;
  rock: readonly string[];
  snow: string;
  grass: string;
  fir: string;
  wood: string;
  gold: string;
  line: string;
  paper: string;
  papers: readonly string[];
  cloths: readonly string[];
}

// ── What is shouted. Drawn into a space of one to each side. ─────────

type Thing = (pen: Pen, tones: Tones) => void;

const heart: Thing = (pen) => pen.form(near(pen.look, 355, 0.54), (c) => {
  c.moveTo(0, 0.72);
  c.bezierCurveTo(-1.1, 0.02, -0.72, -0.82, -0.02, -0.34);
  c.bezierCurveTo(0.72, -0.82, 1.1, 0.02, 0, 0.72);
});
const cow: Thing = (pen, tones) => pen.at(0, 0.66, 1.15, (p) => drawCow(p, lerpColor(tones.paper, pen.look.pale, 0.6), near(pen.look, 24, 0.36), near(pen.look, 355, 0.68)), 0, false, 0.035);
const soup: Thing = (pen, { line, cloths, gold }) => {
  for (const x of [-0.3, 0.06, 0.42]) pen.curve(line, 0.07, [[x, -0.34], [x + 0.12, -0.52], [x - 0.02, -0.7], [x + 0.08, -0.86]]);
  pen.ball(gold, 0, -0.1, 0.8, 0.16, 0, 0.06);
  pen.form(cloths[0], (c) => {
    c.moveTo(-0.84, -0.08);
    c.bezierCurveTo(-0.7, 0.9, 0.7, 0.9, 0.84, -0.08);
    c.quadraticCurveTo(0, 0.22, -0.84, -0.08);
  }, 0.06);
  for (const x of [-0.36, 0, 0.36]) pen.disc(pen.look.pale, x, 0.34, 0.09);
};
const sock: Thing = (pen, { cloths }) => {
  const [a, b] = [cloths[1], pen.look.pale];
  const shape = (c: Ctx) => {
    c.moveTo(-0.3, -0.8);
    c.lineTo(0.24, -0.8);
    c.lineTo(0.24, 0.0);
    c.bezierCurveTo(0.4, 0.2, 0.94, 0.12, 0.9, 0.48);
    c.bezierCurveTo(0.86, 0.8, 0.2, 0.74, -0.1, 0.62);
    c.bezierCurveTo(-0.44, 0.46, -0.3, 0.1, -0.3, -0.8);
  };
  pen.form(a, shape, 0.06);
  pen.clip(shape, () => {
    for (const y of [-0.42, -0.08]) pen.flat(b, -0.5, y, 1, 0.16);
    pen.disc(b, 0.92, 0.42, 0.26);
    pen.disc(b, -0.26, 0.5, 0.22);
  });
  pen.box(b, -0.36, -0.9, 0.66, 0.2, 0.05, 0.05);
};
const storm: Thing = (pen, { cloths, gold }) => {
  pen.poly(gold, [[0.06, 0.1], [-0.3, 0.56], [-0.04, 0.56], [-0.18, 0.96], [0.36, 0.4], [0.08, 0.4], [0.3, 0.1]], 0.05);
  const dark = lerpColor(cloths[2 % cloths.length], pen.look.ink, 0.5);
  pen.form(dark, (c) => {
    c.arc(-0.46, -0.06, 0.32, Math.PI / 2, Math.PI * 1.5);
    c.arc(-0.12, -0.38, 0.4, Math.PI * 1.05, Math.PI * 1.9);
    c.arc(0.42, -0.14, 0.36, -Math.PI / 2, Math.PI / 2);
    c.closePath();
  }, 0.05);
};
const cheese: Thing = (pen, { gold }) => {
  pen.poly(gold, [[-0.86, 0.1], [0.7, -0.5], [0.84, 0.0], [0.84, 0.6], [-0.86, 0.6]], 0.06);
  pen.facet(light(pen.look, gold, 0.4), [-0.82, 0.1], [0.7, -0.46], [0.82, 0.02]);
  for (const [x, y, r] of [[-0.4, 0.34, 0.13], [0.16, 0.42, 0.1], [0.5, 0.24, 0.14]]) pen.disc(deep(pen.look, gold, 0.3), x, y, r);
};
const boot: Thing = (pen, { cloths, line }) => {
  pen.blob(near(pen.look, 24, 0.4), [[-0.3, -0.76], [0.16, -0.78], [0.2, -0.1], [0.76, 0.12], [0.84, 0.5], [-0.32, 0.52], [-0.36, 0]], 0.06);
  pen.box(line, -0.4, 0.46, 1.28, 0.16, 0.05, 0);
  for (const y of [-0.5, -0.26, -0.02]) pen.line(cloths[1], 0.08, [-0.02, y], [0.24, y + 0.05]);
};
const sun: Thing = (pen, { gold, line }) => {
  for (let i = 0; i < 10; i++) pen.line(gold, 0.13, polar(0.66, (i * TAU) / 10), polar(0.9, (i * TAU) / 10));
  pen.ball(gold, 0, 0, 0.5, 0.5, 0, 0.06);
  for (const s of [-1, 1]) pen.arc(line, 0.07, s * 0.18, -0.04, 0.1, Math.PI, TAU);
  pen.arc(line, 0.07, 0, 0.1, 0.16, 0.2, Math.PI - 0.2);
};
const fish: Thing = (pen, { cloths, line }) => {
  pen.poly(cloths[1], [[-0.4, 0], [-0.94, -0.42], [-0.8, 0], [-0.94, 0.42]], 0.05);
  pen.ball(cloths[0], 0.12, 0, 0.7, 0.42, 0, 0.06);
  for (const x of [-0.16, 0.1]) pen.arc(pen.look.pale, 0.06, x - 0.14, 0, 0.24, -0.9, 0.9);
  pen.disc(line, 0.48, -0.1, 0.075);
  pen.arc(line, 0.05, 0.62, 0.16, 0.12, Math.PI * 0.6, Math.PI * 1.2);
};
const tune: Thing = (pen, { cloths }) => {
  for (const [x, y, k] of [[-0.5, 0.3, 0], [0.34, 0.12, 1]]) {
    pen.line(cloths[k], 0.12, [x + 0.2, y], [x + 0.2, y - 0.86], [x + 0.5, y - 0.7]);
    pen.disc(cloths[k], x, y, 0.26, 0.2, -0.3);
  }
};
const THINGS: readonly Thing[] = [heart, cow, soup, sock, storm, cheese, boot, sun, fish, tune];

// ── Balloons ─────────

type Shape = 'round' | 'cloud' | 'loud' | 'thin';

/** A balloon whose tail leads to `tip`. Both are one form. */
function balloon(pen: Pen, color: string, [x, y]: Dot, rx: number, ry: number, tip: Dot, shape: Shape) {
  const angle = Math.atan2((tip[1] - y) / ry, (tip[0] - x) / rx);
  const on = (a: number, k = 0.9): Dot => [x + Math.cos(a) * rx * k, y + Math.sin(a) * ry * k];
  pen.form(color, (c) => {
    const [a, b] = [on(angle - 0.26), on(angle + 0.26)];
    const bend = between(on(angle), tip, 0.5);
    c.moveTo(...a);
    c.quadraticCurveTo(bend[0], bend[1] + 0.05, ...tip);
    c.quadraticCurveTo(bend[0] + 0.02, bend[1] + 0.05, ...b);
    c.closePath();
    if (shape === 'cloud') {
      const count = 9;
      for (let i = 0; i < count; i++) {
        const [px, py] = on((i * TAU) / count, 0.74);
        c.moveTo(px + rx * 0.36, py);
        c.ellipse(px, py, rx * 0.36, ry * 0.4, 0, 0, TAU);
      }
      c.moveTo(x + rx * 0.8, y);
      c.ellipse(x, y, rx * 0.8, ry * 0.8, 0, 0, TAU);
    } else if (shape === 'loud') {
      const count = 13;
      for (let i = 0; i < count * 2; i++) {
        const p = on((i * Math.PI) / count + 0.1, i % 2 ? 1.16 : 0.92);
        if (i) c.lineTo(...p);
        else c.moveTo(...p);
      }
      c.closePath();
    } else {
      const k = shape === 'thin' ? 0.62 : 0.86;
      c.roundRect(x - rx, y - ry, rx * 2, ry * 2, Math.min(rx, ry) * k);
    }
  });
}

// ── Mountains: a flat top at y = 0, they grow wide downwards ─────────

function mountain(pen: Pen, tones: Tones, color: string, top: number, tall: number, slope: number, awake: number) {
  const { look } = pen;
  const wide = top + tall * slope;
  const at = (t: number, side: number): Dot => [side * mix(top, wide, t), tall * t];
  pen.poly(color, [at(0, -1), at(0, 1), at(0.34, 1.06), at(0.36, 1.12), at(0.7, 1.04), at(1, 1.1), at(1, -1.1), at(0.62, -1.04), at(0.6, -1.12), at(0.3, -1.06)]);
  // Steps of light and shadow
  pen.facet(deep(look, color, 0.17), at(0, 0.3), at(0, 1), at(0.34, 1.06), at(0.36, 1.12), at(0.7, 1.04), at(1, 1.1), at(1, 0.2), at(0.72, 0.42), at(0.5, 0.24), at(0.24, 0.5));
  pen.facet(light(look, color, 0.2), at(0.3, -1.06), at(0.6, -1.12), at(0.52, -0.5), at(0.36, -0.62));
  pen.facet(tones.snow, at(0, -1), at(0, 1), at(0.2, 1.03), at(0.13, 0.66), at(0.25, 0.36), at(0.14, 0.02), at(0.28, -0.34), at(0.15, -0.6), at(0.22, -1.04));
  if (awake > 0) pen.at(-0.5 * top, tall * 0.42, 0.2, (p) => {
    // The mountain that answers
    const dark = distinct(color, [look.ink, look.pale], 90);
    for (const s of [-1, 1]) {
      if (awake > 1) p.arc(dark, 0.13, s * 0.5, -0.1, 0.2, 0.1, Math.PI - 0.1);
      else p.disc(dark, s * 0.5, -0.1, 0.14, 0.19);
      p.line(dark, 0.13, [s * 0.76, -0.5], [s * 0.3, -0.46]);
    }
    if (awake > 1) p.line(dark, 0.13, [-0.2, 0.5], [0.2, 0.5]);
    else p.ball(look.ink, 0, 0.52, 0.28, 0.22, 0, 0.03);
  });
}

function fir(pen: Pen, { fir: green, wood }: Tones) {
  pen.box(wood, -0.05, -0.16, 0.1, 0.18, 0);
  for (const [y, w] of [[-0.12, 0.3], [-0.38, 0.24], [-0.62, 0.17]]) pen.poly(green, [[-w, y], [w, y], [0, y - 0.38]]);
}

/** Brace, hat with a feather: everybody wears something from up here */
function drawCaller(pen: Pen, tones: Tones, folk: Folk, roll: number, pose: 'shout' | 'whisper' | 'listen' | 'ears' | 'cheer', face: -1 | 0 | 1 = 0) {
  const { wear, beast } = folk;
  const reach: Record<typeof pose, readonly [Dot, Dot]> = {
    shout: [[-0.155, -0.86], [0.155, -0.86]],
    whisper: [[-0.02, -0.62], [0.13, -0.8]],
    listen: [[-0.13, -0.5], [0.17, -0.92]],
    ears: [[-0.15, -0.94], [0.15, -0.94]],
    cheer: [[-0.24, -1.06], [0.25, -1.04]],
  };
  const hands = reach[pose];
  const hatless = beast ? { ...folk, wear: { ...wear, hat: 'none' as const } } : { wear: { ...wear, hat: roll < 0.6 ? ('none' as const) : wear.hat }, beast };
  const felt = distinct(beast ? wear.skin : wear.hair, [tones.cloths[Math.floor(roll * 97) % tones.cloths.length], ...tones.cloths, tones.paper], 70);
  drawFolk(pen, hatless, { hands, face, mood: pose === 'shout' ? 'open' : pose === 'ears' ? 'shut' : pose === 'cheer' ? 'laugh' : 'smile' }, {
    chest: (p) => {
      for (const s of [-1, 1]) p.line(wear.trim, 0.024, [s * 0.05, 0.03], [s * 0.05, 0.29]);
      p.line(wear.trim, 0.024, [-0.05, 0.13], [0.05, 0.13]);
    },
    head: roll < 0.6 ? (p) => {
      p.poly(felt, [[-0.62, -0.62], [-0.42, -1.3], [0.1, -1.18], [0.46, -1.24], [0.62, -0.62]], 0.07);
      p.ball(felt, 0, -0.62, 1.12, 0.17, -0.04, 0.07);
      p.limb(tones.snow, [[0.44, -0.78], [0.66, -1.3], [0.6, -1.7]], [0.07, 0.15, 0.03], 0.05);
    } : undefined,
  });
}

function drawGoat(pen: Pen, tones: Tones, fur: string) {
  const { look } = pen;
  const dark = deep(look, fur, 0.4);
  for (const x of [-0.32, -0.2, 0.14, 0.26]) pen.limb(x === -0.2 || x === 0.14 ? deep(look, fur, 0.16) : fur, [[x, -0.42], [x, -0.05]], [0.055, 0.04]);
  for (const x of [-0.32, -0.2, 0.14, 0.26]) pen.box(dark, x - 0.05, -0.08, 0.1, 0.08, 0.02);
  pen.blob(fur, [[-0.42, -0.6], [-0.1, -0.64], [0.3, -0.66], [0.36, -0.42], [0.1, -0.3], [-0.36, -0.32]]);
  pen.limb(fur, [[-0.42, -0.56], [-0.5, -0.68]], [0.045, 0.03]);
  pen.limb(fur, [[0.26, -0.52], [0.38, -0.84]], [0.13, 0.1]);
  pen.at(0.42, -0.98, 0.2, (p) => {
    beastHead(p, 'goat', fur, 'smile');
    // Not amused at all
    for (const s of [-1, 1]) p.line(tones.line, 0.13, [s * 0.66, -0.36], [s * 0.2, -0.24]);
  }, 0, false, 0.08);
  for (const s of [-1, 1]) pen.ball(tones.cloths[0], 0.42 + s * 0.2, -0.98, 0.07, 0.1);
  pen.arc(tones.cloths[0], 0.035, 0.42, -0.99, 0.22, Math.PI * 1.08, Math.PI * 1.92);
}

const WIDE = 3.6;
const DOWN = 2.5;

// scheme-mode: semantic — bg becomes the sky, foregrounds peaks, balloons and dress
export const mountainYodelShouts: PatternGenerator = {
  name: 'mountain-yodel-shouts',
  displayName: 'Mountain Yodel Shouts',
  description:
    'Somebody shouts into the mountains and the echo has its own opinion: it answers with a cow. A balloon is stuck between two peaks, a shy one whispers and gets a whisper, two echoes talk all night, and the goat is not amused.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const peakSize = getParam(options, paramDefs, 'peakSize');
    const echoes = getParam(options, paramDefs, 'echoes');
    const callers = getParam(options, paramDefs, 'callers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.315, 84);
    const [slideX, slideY, first, side, hue] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const folkAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = single ? [0.36, 0.56, 0.76].map((level) => toned(look, look.brights[0], level)) : look.brights;
    const pool = (colors.length < 3 ? [...colors, ...colors, ...colors] : colors).map((color, i) => toned(look, color, 0.54 + [0, 0.13, -0.08][i % 3]));
    const sky = night ? lerpColor(near(look, 235, 0.2), bg, 0.3) : lerpColor(near(look, 200, 0.84), bg, 0.5);
    const rock = [0, 1, 2].map((k) => lerpColor(toned(look, colors[wrap(k + Math.floor(hue * colors.length), colors.length)], (night ? 0.42 : 0.6) + k * 0.05), night ? ink : pale, 0.1));
    const paper = lerpColor(pale, near(look, 45, 0.88), 0.2);
    const tones: Tones = {
      sky,
      far: lerpColor(sky, rock[0], 0.34),
      rock,
      snow: lerpColor(pale, night ? near(look, 220, 0.6) : pale, night ? 0.2 : 0),
      grass: near(look, 110, night ? 0.4 : 0.6),
      fir: near(look, 140, night ? 0.34 : 0.42),
      wood: near(look, 28, 0.42),
      gold: near(look, 46, 0.76),
      line: ink,
      paper,
      papers: [paper, lerpColor(pale, pool[0], 0.26), lerpColor(pale, pool[1], 0.3), lerpColor(pale, near(look, 50, 0.84), 0.6)],
      cloths: pool,
    };
    const base = new Pen(ctx, look, unit, 0.015);
    base.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const offX = (slideX - 0.5) * WIDE;
    const offY = (slideY - 0.5) * DOWN * 0.8 + 0.9;
    const [r0, r1] = [Math.floor((-halfY - offY) / DOWN), Math.ceil((halfY - offY + 2.3) / DOWN)];
    for (let row = r0; row <= r1; row++) {
      const y = offY + row * DOWN;
      const flip = wrap(row, 2) === (side < 0.5 ? 0 : 1);
      base.at(0, y, 1, (pen) => {
        const slide = (flip ? -offX : offX) + wrap(row, 3) * WIDE * 0.38;
        const [from, to] = [Math.floor((-halfX - slide) / WIDE) - 1, Math.ceil((halfX - slide) / WIDE) + 1];
        const plots = Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => {
          const col = from + i;
          const [a, b, c, d] = rolls(placeAt(row, col), 4);
          return { col, x: slide + col * WIDE, scene: wrap(col * 3 + row * 2 + Math.floor(first * 8), 8), a, b, c, d };
        });
        // Far away
        pen.form(tones.far, (c) => {
          c.moveTo(-halfX - 4, 0.4);
          for (const { x, a } of plots) for (const [dx, h] of [[0, 0.5], [0.7, 1.3 + a * 0.3], [1.3, 0.7], [2.0, 1.5 - a * 0.3], [2.9, 0.6]]) c.lineTo(x + dx, -h);
          c.lineTo(halfX + 4.5, 0.4);
          c.closePath();
        }, 0);
        const wide = 0.27 * peakSize;
        const volume = 0.48 + echoes * 0.55;
        for (const { col, x, scene, b } of plots) {
          const color = (k: number) => rock[wrap(col + row + k, 3)];
          const answers = scene !== 3;
          pen.at(x + 2.45, -1.14, 1, (p) => mountain(p, tones, color(1), wide * 1.1, 1.6, 0.56 * peakSize, // Without an echo the mountain sleeps
            answers ? (b < echoes ? 1 : 2) : 0));
          pen.at(x + 0.55, -1.0, 1, (p) => mountain(p, tones, color(0), wide, 1.46, 0.56 * peakSize, 0));
        }
        // Meadow in front
        pen.form(tones.grass, (c) => {
          c.moveTo(-halfX - 4, 0.6);
          c.lineTo(plots[0].x, 0.12);
          for (const { x } of plots) {
            c.quadraticCurveTo(x + 0.9, -0.12, x + 1.8, 0.12);
            c.quadraticCurveTo(x + 2.7, 0.3, x + WIDE, 0.12);
          }
          c.lineTo(halfX + 5, 0.6);
          c.closePath();
        }, 0);

        for (const { col, x, scene, b, c, d } of plots) {
          const person = (k: number) => folkOf(look, folkAt(row, col, k), k ? tones.grass : sky, pool, 0.35);
          const rolled = (k: number) => rolls(folkAt(row, col, 40 + k), 1)[0];
          const thing = (k: number) => THINGS[wrap(col * 3 + row * 4 + k * 3 + Math.floor(first * 10), THINGS.length)];
          const paperOf = (k: number) => tones.papers[wrap(col + row + k, 4)];
          const echo = b < echoes;
          const size = 0.8;
          const mouth: Dot = [x + 0.6, -1.0 - 0.855 * size];
          const cliff: Dot = [x + 2.45 - wide * 0.55 - 0.03, -1.14 + 1.6 * 0.42 + 0.1];
          const say = (k: number, at: Dot, rx: number, ry: number, tip: Dot, shape: Shape, what: Thing, fill = 0.8) => {
            // The echo is louder or softer, the first call is not
            const loud = k ? volume : 1;
            balloon(pen, paperOf(k), at, rx * loud, ry * loud, tip, shape);
            pen.at(at[0], at[1], Math.min(rx, ry) * fill * loud, (p) => what(p, { ...tones, paper: paperOf(k) }));
          };
          const main = (pose: Parameters<typeof drawCaller>[4], face: -1 | 0 | 1 = 0, s = size) => pen.at(x + 0.55, -0.97, s, (p) => drawCaller(p, tones, person(0), rolled(0), pose, face));

          if (scene === 0 || scene === 5) {
            // A question, and an answer that nobody had expected
            say(0, [x + 1.46, -1.84], 0.52, 0.4, mouth, scene ? 'round' : 'loud', scene ? soup : heart);
            if (echo) say(1, [x + 1.5, -0.72], 0.48, 0.4, cliff, 'cloud', scene ? sock : cow, 0.72);
            main('shout');
          } else if (scene === 1) {
            // Stuck between two peaks. One pushes from below.
            main('shout');
            pen.form(paperOf(0), (g) => {
              g.moveTo(...mouth);
              g.quadraticCurveTo(x + 0.84, -1.62, x + 1.1, -1.5);
              g.bezierCurveTo(x + 1.1, -2.1, x + 1.9, -2.1, x + 1.96, -1.5);
              g.bezierCurveTo(x + 1.98, -1.2, x + 1.78, -1.0, x + 1.76, -0.72);
              g.bezierCurveTo(x + 1.86, -0.2, x + 1.2, -0.2, x + 1.26, -0.72);
              g.bezierCurveTo(x + 1.26, -1.0, x + 1.12, -1.2, x + 1.1, -1.38);
              g.quadraticCurveTo(x + 0.84, -1.54, ...mouth);
            });
            pen.at(x + 1.53, -1.52, 0.3, (p) => thing(0)(p, tones));
            for (const [s, px] of [[-1, 1.1], [1, 1.92]]) for (const dy of [-0.96, -0.82]) pen.line(tones.line, 0.026, [x + px, dy], [x + px + s * 0.1, dy + 0.02]);
            pen.at(x + 1.5, 0.12, 0.6, (p) => drawCaller(p, tones, person(3), rolled(3), 'cheer'));
          } else if (scene === 2) {
            // A whisper gets a whisper
            main('whisper', 1, 0.68);
            const lips: Dot = [x + 0.65, -1.55];
            say(0, [x + 1.1, -1.8], 0.22, 0.17, lips, 'round', heart, 0.66);
            if (echo) say(1, [x + 1.9, -0.98], 0.18, 0.14, cliff, 'round', heart, 0.66);
            for (let i = 0; i < Math.round(echoes * 5); i++) pen.at(x + 1.2 + i * 0.14, -1.46 + i * 0.075, 0.062, (p) => heart(p, tones), i % 2 ? 0.3 : -0.3, false, 0.1);
          } else if (scene === 3) {
            // Two echoes met and have not stopped since
            for (const [k, dx, dy, s] of [[1, 1.1, -1.62, 1], [2, 1.88, -1.7, -1]]) {
              balloon(pen, paperOf(k), [x + dx, dy], 0.38 * volume, 0.36 * volume, [x + (s > 0 ? 1.0 : 1.98), s > 0 ? -0.6 : -0.66], 'cloud');
              pen.at(x + dx + s * 0.06, dy - 0.03, 0.2 * volume, (p) => {
                for (const t of [-1, 1]) {
                  if (k === 1) p.arc(tones.line, 0.12, t * 0.44, -0.1, 0.18, Math.PI, TAU);
                  else p.disc(tones.line, t * 0.44, -0.12, 0.13, 0.18);
                  p.disc(near(look, 355, 0.66), t * 0.84, 0.24, 0.17, 0.12);
                }
                p.form(near(look, 355, 0.46), (g) => {
                  g.arc(0, 0.2, 0.34, 0, Math.PI);
                  g.closePath();
                }, 0.06);
              });
              pen.at(x + dx + s * 0.3, dy + 0.3 * volume, 0.1, (p) => {
                p.arc(pool[k], 0.24, 0.74, 0, 0.32, -1.4, 1.4);
                p.box(pool[k], -0.7, -0.7, 1.4, 1.4, [0.1, 0.1, 0.5, 0.5], 0.12);
              }, 0, s < 0);
            }
            main('ears');
            pen.at(x + 1.48, -1.0, 0.13, (p) => p.form(tones.gold, (g) => {
              g.arc(0, 0, 1, 0.6, 5);
              g.arc(0.5, -0.16, 0.86, 4.4, 1.0, true);
              g.closePath();
            }, 0));
          } else if (scene === 4) {
            // The goat lives here
            pen.at(x + 0.5, -0.98, 0.72, (p) => drawGoat(p, tones, lerpColor(near(look, 40, 0.86), pale, 0.4)));
            say(0, [x + 1.62, -1.7], 0.54, 0.4, [x + 2.42, -1.14 - 0.855 * size], 'loud', tune);
            pen.at(x + 2.45, -1.11, size, (p) => drawCaller(p, tones, person(0), rolled(0), 'shout'));
            if (echo) say(1, [x + 1.44, -0.66], 0.4, 0.34, cliff, 'round', thing(1));
          } else if (scene === 6) {
            // It bounces and gets smaller each time
            const what = thing(0);
            say(0, [x + 1.4, -1.8], 0.46, 0.36, mouth, 'round', what);
            if (echo) {
              say(1, [x + 1.68, -1.0], 0.33, 0.27, cliff, 'round', what);
              say(2, [x + 1.24, -0.52], 0.23, 0.19, [x + 0.98, -0.4], 'round', what);
              say(3, [x + 1.68, -0.2], 0.16, 0.13, [x + 1.92, -0.16], 'round', what);
            }
            main('shout');
          } else {
            // With the long horn
            main('whisper', 1);
            const [hx, hy] = [x + 0.66, -1.0 - 0.83 * size];
            pen.limb(tones.wood, [[hx, hy], [hx + 0.5, hy + 0.34], [hx + 0.92, hy + 0.58], [hx + 1.12, hy + 0.5]], [0.022, 0.036, 0.056, 0.11]);
            for (const t of [0.3, 0.62]) pen.disc(pool[0], hx + t, hy + t * 0.68, 0.05);
            pen.ball(tones.gold, hx + 1.16, hy + 0.47, 0.055, 0.12, 0.9);
            say(0, [x + 1.66, -1.94], 0.46, 0.34, [hx + 1.17, hy + 0.4], 'cloud', thing(0), 0.7);
            if (echo) say(1, [x + 1.36, -0.5], 0.42, 0.34, cliff, 'round', thing(1));
          }
          // Those further down, and firs
          if (c < callers && scene !== 4) pen.at(x + 2.47, -1.11, 0.7, (p) => drawCaller(p, tones, person(1), rolled(1), d < 0.4 ? 'listen' : d < 0.7 ? 'cheer' : 'ears'));
          if (d < callers) {
            pen.at(x + 3.3, 0.24, 0.74, (p) => drawCaller(p, tones, person(2), rolled(2), c < 0.5 ? 'cheer' : 'listen'));
            if (c < 0.6) pen.at(x + 0.22, 0.2, 0.56, (p) => drawCaller(p, tones, person(4), rolled(4), 'listen'));
          }
          for (const [dx, dy, s] of [[2.86, 0.24, 0.6], [0.66, 0.1, 0.5], [1.98, 0.24, 0.5]]) pen.at(x + dx, dy, s, (p) => fir(p, tones));
        }
      }, 0, flip);
    }
    ctx.restore();
  },
};
