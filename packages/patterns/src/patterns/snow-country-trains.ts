import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'trainSize', label: 'Train Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'snowDepth', label: 'Snow Depth', min: 0.5, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'passengers', label: 'Passengers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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
  /** Another head instead of the human one, with a radius of one */
  skull?: (pen: Pen) => void;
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
    if (extra.skull) extra.skull(head);
    else drawHead(head, wear, face, mood);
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
/** Ways to stand and sit. Seats are as high as the hip. */
const STANCES = {
  sit: { hip: [-0.02, -0.02], neck: [0, -0.35], hands: [[0.16, -0.12], [0.2, -0.1]], feet: [[0.27, 0.22], [0.3, 0.24]] },
  sitUp: { hip: [0, -0.02], neck: [0, -0.35], hands: [[-0.09, -0.05], [0.09, -0.05]], feet: [[-0.1, 0.26], [0.1, 0.26]], face: 0 },
  hold: { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.2, -0.66], [0.24, -0.62]], feet: [[-0.07, 0], [0.09, 0]] },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.98], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
} satisfies Record<string, Pose>;

// ── Animals dressed like people. The head has a radius of one. ─────────

type BeastKind = 'cat' | 'mouse' | 'hedgehog' | 'badger' | 'mole' | 'fox' | 'owl' | 'rabbit' | 'bear' | 'frog' | 'bat' | 'sheep';

interface Coat {
  base: string;
  /** Stripes, prickles, the back of the head */
  mark: string;
  belly: string;
  pink: string;
}

function coatOf(look: Look, kind: BeastKind): Coat {
  const { ink, pale, single } = look;
  const grey = (level: number) => lerpColor(ink, pale, level);
  const hue = (at: number, level: number, blend = 0) => (single ? grey(level) : lerpColor(near(look, at, level), grey(level), blend));
  const pink = single ? grey(0.5) : near(look, 6, 0.66);
  const coats: Record<BeastKind, readonly [string, string, string]> = {
    cat: [hue(30, 0.66), hue(18, 0.4), pale],
    mouse: [hue(30, 0.68, 0.62), hue(30, 0.5, 0.5), grey(0.94)],
    hedgehog: [lerpColor(hue(36, 0.8), pale, 0.4), hue(26, 0.36, 0.4), pale],
    badger: [grey(0.94), grey(0.16), grey(0.62)],
    mole: [hue(250, 0.4, 0.6), grey(0.2), hue(20, 0.7, 0.4)],
    fox: [hue(18, 0.56), hue(14, 0.32), pale],
    owl: [hue(28, 0.5, 0.25), hue(24, 0.32, 0.2), lerpColor(hue(40, 0.82), pale, 0.4)],
    rabbit: [hue(34, 0.78, 0.55), hue(30, 0.6, 0.4), pale],
    bear: [hue(24, 0.42, 0.25), hue(20, 0.26, 0.2), hue(34, 0.72, 0.2)],
    frog: [hue(125, 0.56), hue(140, 0.36), hue(80, 0.84)],
    bat: [hue(280, 0.36, 0.4), hue(280, 0.22, 0.3), hue(330, 0.6, 0.4)],
    sheep: [grey(0.4), pale, grey(0.5)],
  };
  const [base, mark, belly] = coats[kind];
  return { base, mark, belly, pink };
}

/** `turn` moves the face to one side, from -1 to 1. */
function beastHead(pen: Pen, kind: BeastKind, { base, mark, belly, pink }: Coat, turn = 0, mood: Mood = 'smile') {
  const { look } = pen;
  const s = turn * 0.3;
  const both = (draw: (side: number) => void) => [-1, 1].forEach(draw);
  const eyeAt = (side: number): Dot => [s + side * 0.42, -0.06];
  const eyes = (behind: string, size = 0.13, lift = 0) => both((side) => {
    const [x, y] = eyeAt(side);
    const tone = distinct(behind, [look.ink, look.pale], 90);
    if (mood === 'shut' || mood === 'sleep' || mood === 'laugh') {
      const up = mood === 'laugh';
      pen.arc(tone, 0.11, x, y + lift + (up ? 0.08 : -0.06), 0.17, up ? Math.PI + 0.2 : 0.2, up ? TAU - 0.2 : Math.PI - 0.2);
    } else {
      pen.disc(tone, x, y + lift, size, size * 1.25);
      pen.disc(distinct(tone, [look.pale, look.ink], 90), x + size * 0.3, y + lift - size * 0.45, size * 0.36);
    }
  });
  const mouth = (behind: string, y: number, w = 0.17) => {
    const tone = distinct(behind, [look.ink, look.pale], 90);
    if (mood === 'open' || mood === 'laugh') pen.form(tone, (c) => {
      c.moveTo(s * 1.3 - w * 1.2, y);
      c.quadraticCurveTo(s * 1.3, y + 0.06, s * 1.3 + w * 1.2, y);
      c.quadraticCurveTo(s * 1.3, y + w * 2.8, s * 1.3 - w * 1.2, y);
    }, 0);
    else both((side) => pen.arc(tone, 0.085, s * 1.3 + side * w * 0.8, y - 0.02, w * 0.8, 0.1, Math.PI - 0.1));
  };
  const nose = (color: string, y: number, r = 0.14) => pen.ball(color, s * 1.4, y, r, r * 0.76, 0, 0);
  const whiskers = (behind: string) => both((side) => {
    for (const k of [-0.1, 0.12]) pen.line(distinct(behind, [look.ink, look.pale], 90), 0.05, [s + side * 0.62, 0.42 + k * 0.6], [s + side * 1.22, 0.38 + k * 1.8]);
  });
  const skull = (color: string, rx = 1, ry = 0.94) => pen.blob(color, [[0, -ry], [rx * 0.76, -ry * 0.68], [rx, 0.1], [rx * 0.66, 0.78], [0, 0.98], [-rx * 0.66, 0.78], [-rx, 0.1], [-rx * 0.76, -ry * 0.68]]);
  if (kind === 'cat' || kind === 'fox') {
    const tall = kind === 'fox' ? 1.66 : 1.42;
    both((side) => {
      pen.blob(base, [[side * 0.94, -0.1], [side * 0.92, -tall * 0.8], [side * 0.8, -tall], [side * 0.5, -tall * 0.76], [side * 0.14, -0.7]]);
      pen.facet(kind === 'fox' ? mark : pink, [side * 0.82, -0.5], [side * 0.78, -tall + 0.24], [side * 0.36, -0.76]);
    });
    skull(base);
    if (kind === 'fox') both((side) => pen.blob(belly, [[s * 1.3, 0.34], [s + side * 0.5, 0.2], [side * 0.96, 0.24], [side * 0.62, 0.78], [s * 0.6, 0.95]], 0));
    else {
      for (const k of [-1, 0, 1]) pen.line(mark, 0.12, [s * 0.6 + k * 0.24, -0.84], [s * 0.8 + k * 0.17, -0.5]);
      both((side) => pen.line(mark, 0.12, [side * 0.92, 0.16], [side * 0.66, 0.2]));
      pen.disc(belly, s * 1.2, 0.5, 0.42, 0.32);
    }
    eyes(base);
    nose(kind === 'fox' ? look.ink : pink, 0.32, kind === 'fox' ? 0.17 : 0.12);
    mouth(belly, 0.5);
    if (kind === 'cat') whiskers(base);
  } else if (kind === 'mouse') {
    both((side) => {
      pen.ball(base, side * 0.86, -0.82, 0.62);
      pen.disc(pink, side * 0.86, -0.78, 0.38);
    });
    pen.blob(base, [[0, -0.86], [0.76, -0.56], [0.92, 0.1], [0.5 + s, 0.72], [s * 1.4, 0.98], [-0.5 + s, 0.72], [-0.92, 0.1], [-0.76, -0.56]]);
    pen.disc(belly, s * 1.3, 0.6, 0.36, 0.3);
    eyes(base);
    nose(pink, 0.44, 0.17);
    mouth(belly, 0.62, 0.13);
    whiskers(base);
  } else if (kind === 'hedgehog') {
    pen.form(mark, (c) => {
      for (let i = 0; i <= 30; i++) c.lineTo(...polar(i % 2 ? 1.5 : 1.16, Math.PI * (0.78 + (i / 30) * 1.44), 0, 0));
      c.closePath();
    });
    both((side) => pen.ball(base, side * 0.74, -0.5, 0.24));
    pen.blob(base, [[0, -0.42], [0.5, -0.66], [0.88, -0.1], [0.72, 0.56], [s * 0.8, 0.96], [-0.72, 0.56], [-0.88, -0.1], [-0.5, -0.66]]);
    eyes(base);
    both((side) => pen.disc(pink, s + side * 0.56, 0.34, 0.15, 0.1));
    nose(look.ink, 0.38, 0.19);
    mouth(base, 0.6, 0.14);
  } else if (kind === 'badger') {
    both((side) => {
      pen.ball(mark, side * 0.78, -0.72, 0.32);
      pen.disc(belly, side * 0.78, -0.7, 0.15);
    });
    skull(base);
    both((side) => pen.blob(mark, [[side * 0.3 + s * 0.4, -0.92], [side * 0.72, -0.6], [side * 0.72 + s * 0.8, 0], [side * 0.3 + s * 1.2, 0.46], [side * 0.2 + s, -0.1]], 0));
    eyes(mark, 0.11);
    nose(look.ink, 0.5, 0.2);
    mouth(base, 0.68);
  } else if (kind === 'mole') {
    skull(base, 0.96);
    pen.blob(belly, [[s * 0.8 - 0.3, 0.06], [s * 0.8 + 0.3, 0.06], [s * 1.3 + 0.36, 0.5], [s * 1.2, 0.8], [s * 1.3 - 0.36, 0.5]]);
    pen.ball(pink, s * 1.8, 0.24, 0.3, 0.24);
    eyes(base, 0.09, -0.14);
    mouth(belly, 0.56, 0.12);
  } else if (kind === 'owl') {
    both((side) => pen.blob(base, [[side * 0.3, -0.8], [side * 0.86, -1.4], [side * 1, -0.3]]));
    skull(base, 1.04, 0.96);
    both((side) => pen.ball(belly, s + side * 0.42, -0.02, 0.47, 0.5, 0, 0.07));
    eyes(belly, 0.2);
    pen.poly(look.single ? look.pale : near(look, 42, 0.72), [[s * 1.3 - 0.17, 0.16], [s * 1.3 + 0.17, 0.16], [s * 1.4, 0.56]], 0.07);
    for (const k of [-0.36, 0, 0.36]) pen.arc(mark, 0.08, k + s * 0.5, 0.66, 0.14, 0.2, Math.PI - 0.2);
  } else if (kind === 'rabbit') {
    both((side) => {
      pen.limb(base, [[side * 0.36, -0.6], [side * 0.5, -1.4], [side * 0.66, -2.05]], [0.24, 0.32, 0.2]);
      pen.limb(pink, [[side * 0.4, -0.9], [side * 0.5, -1.4], [side * 0.63, -1.9]], [0.1, 0.15, 0.08], 0);
    });
    skull(base, 0.92);
    pen.disc(belly, s * 1.2, 0.5, 0.4, 0.3);
    eyes(base);
    nose(pink, 0.32, 0.13);
    mouth(belly, 0.48);
  } else if (kind === 'bear') {
    both((side) => {
      pen.ball(base, side * 0.76, -0.76, 0.38);
      pen.disc(belly, side * 0.76, -0.74, 0.2);
    });
    skull(base, 1.02);
    pen.ball(belly, s * 1.2, 0.42, 0.46, 0.36, 0, 0);
    eyes(base);
    nose(look.ink, 0.28, 0.18);
    mouth(belly, 0.5, 0.14);
  } else if (kind === 'frog') {
    both((side) => pen.ball(base, side * 0.56, -0.7, 0.4));
    pen.blob(base, [[0, -0.6], [0.7, -0.5], [1.18, 0.2], [0.7, 0.8], [0, 0.92], [-0.7, 0.8], [-1.18, 0.2], [-0.7, -0.5]]);
    both((side) => {
      const lid = mood === 'shut' || mood === 'sleep';
      pen.disc(lid ? mark : look.pale, side * 0.56 + s * 0.2, -0.72, 0.25);
      if (!lid) pen.disc(look.ink, side * 0.56 + s * 0.5, -0.72, 0.13);
    });
    if (mood === 'open' || mood === 'laugh') pen.form(distinct(base, [look.ink, look.pale], 90), (c) => {
      c.moveTo(-0.74, 0.16);
      c.quadraticCurveTo(0, 0.4, 0.74, 0.16);
      c.quadraticCurveTo(0, 1.16, -0.74, 0.16);
    }, 0);
    else pen.arc(distinct(base, [look.ink, look.pale], 90), 0.1, 0, -0.22, 0.8, 0.2 * Math.PI, 0.8 * Math.PI);
  } else if (kind === 'bat') {
    both((side) => {
      pen.blob(base, [[side * 0.2, -0.7], [side * 0.74, -1.56], [side * 1.16, -1.5], [side * 1.1, -0.5], [side * 0.8, 0]]);
      pen.blob(belly, [[side * 0.5, -0.7], [side * 0.82, -1.26], [side * 0.98, -1.2], [side * 0.88, -0.5]], 0);
    });
    skull(base, 0.92, 0.84);
    eyes(base);
    pen.ball(belly, s * 1.3, 0.34, 0.26, 0.2, 0, 0.06);
    mouth(base, 0.56, 0.16);
    if (mood !== 'shut' && mood !== 'sleep') both((side) => pen.facet(look.pale, [s * 1.3 + side * 0.08, 0.58], [s * 1.3 + side * 0.22, 0.58], [s * 1.3 + side * 0.15, 0.78]));
  } else {
    for (const side of [-1, 1]) pen.limb(base, [[side * 0.7, -0.1], [side * 1.4, 0.16]], [0.2, 0.17]);
    pen.blob(base, [[0, -0.7], [0.7, -0.4], [0.66, 0.4], [0.4 + s, 0.94], [-0.4 + s, 0.94], [-0.66, 0.4], [-0.7, -0.4]]);
    for (let i = 0; i < 7; i++) pen.ball(mark, ...polar(0.76, Math.PI * (1.02 + i * 0.16), 0, -0.3), 0.32);
    pen.disc(mark, 0, -0.7, 0.62, 0.4);
    eyes(base);
    nose(belly, 0.5, 0.16);
    mouth(base, 0.68, 0.14);
  }
}

// ── The stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Strong colours, or tones when the palette has one colour only */
  colors: string[];
  halfX: number;
  halfY: number;
}

/** Fills the ground and puts the origin into the middle. The pattern calls `ctx.restore()` at its end. */
function openStage(ctx: Ctx, options: PatternOptions, granularity: number, share: number, smallest: number, rim: number): Stage {
  const { bg, fgColors } = setupPatternRender(ctx, options);
  const look = lookOf(bg, fgColors);
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), look, colors: look.brights, halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

/** Light around a lamp, in clear steps */
function halo(pen: Pen, color: string, x: number, y: number, r: number, strength = 0.2, steps = 3) {
  for (let k = 0; k < steps; k++) pen.disc(withAlpha(color, strength), x, y, r * (1 - k / (steps + 0.6)));
}

/** A line that rolls in on itself. It starts at (x, y) and first runs towards `angle`. */
function curl(x: number, y: number, r: number, angle: number, way: number, turns = 1.5): Dot[] {
  const [cx, cy] = polar(r, angle + (way * Math.PI) / 2, x, y);
  const steps = Math.ceil(turns * 9);
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    return polar(r * (1 - 0.8 * t), angle - (way * Math.PI) / 2 + way * t * turns * TAU, cx, cy);
  });
}

/** A small animal that sits upright, one unit tall with its feet on y = 0 */
function sittingBeast(pen: Pen, kind: BeastKind, mood: Mood = 'smile', turn = 0.5, extra?: (pen: Pen) => void) {
  const coat = coatOf(pen.look, kind);
  if (kind === 'cat' || kind === 'fox') pen.limb(kind === 'fox' ? coat.base : coat.mark, [[-0.2, -0.08], [-0.5, -0.06], [-0.62, -0.3], [-0.5, -0.5]], kind === 'fox' ? [0.08, 0.13, 0.14, 0.05] : [0.06, 0.07, 0.07, 0.05]);
  if (kind === 'mouse') pen.limb(coat.pink, [[-0.2, -0.04], [-0.5, -0.02], [-0.66, -0.2]], [0.035, 0.03, 0.015]);
  pen.blob(kind === 'hedgehog' ? coat.mark : coat.base, [[0, -0.66], [0.2, -0.5], [0.3, -0.16], [0.22, 0], [-0.22, 0], [-0.32, -0.18], [-0.2, -0.5]]);
  pen.disc(coat.belly, 0.05, -0.22, 0.15, 0.2);
  for (const side of [-1, 1]) pen.ball(coat.base, 0.06 + side * 0.13, -0.035, 0.1, 0.055);
  extra?.(pen);
  pen.at(0.02, -0.7, 0.26, (head) => beastHead(head, kind, coat, turn, mood), 0, false, 0.12);
}

interface Winter {
  look: Look;
  line: string;
  snow: string;
  shade: string;
  glow: string;
  mist: string;
  wood: string;
  /** Thickness of the snow, around 1 */
  deepness: number;
}

/** A thick scarf with a pattern; the pen stands at the neck of a person */
const scarf = (main: string, trim: string, kind: number): ((pen: Pen) => void) => (pen) => {
  const tail: Dot[] = [[0.03, 0.02], [0.05, 0.12], [0.035, 0.21]];
  pen.limb(main, tail, [0.032, 0.036, 0.036]);
  if (kind === 1) for (const y of [0.09, 0.13, 0.17]) pen.line(trim, 0.014, [0.018, y], [0.074, y]);
  else if (kind === 2) for (const [x, y] of [[0.035, 0.08], [0.055, 0.12], [0.03, 0.155], [0.05, 0.19]]) pen.disc(trim, x, y, 0.011);
  else if (kind === 3) pen.facet(trim, [0.05, 0.08], [0.075, 0.135], [0.045, 0.19], [0.018, 0.135]);
  else pen.line(trim, 0.024, [0.016, 0.2], [0.066, 0.2]);
  pen.limb(main, [[-0.07, -0.03], [0, 0.012], [0.075, -0.03]], [0.036, 0.042, 0.036]);
  if (kind % 2) for (const x of [-0.05, -0.01, 0.03, 0.07]) pen.line(trim, 0.013, [x - 0.006, -0.055 + Math.abs(x) * -0.2], [x + 0.006, 0.03 - Math.abs(x) * 0.3]);
  else for (const x of [-0.05, 0, 0.05]) pen.disc(trim, x, -0.005 - Math.abs(x) * 0.4, 0.011);
};

/** Head and shoulders behind glass. The head has a radius of one. */
function passenger(pen: Pen, wear: Wear, mood: Mood, face: number, main: string, trim: string, kind: number) {
  pen.blob(wear.top, [[-2, 4], [-1.75, 1.7], [-0.7, 1.05], [0.7, 1.05], [1.75, 1.7], [2, 4]]);
  drawHead(pen, wear, face, mood);
  pen.limb(main, [[-0.95, 0.85], [0, 1.28], [0.95, 0.85]], [0.36, 0.44, 0.36]);
  if (kind % 2) for (const x of [-0.7, -0.25, 0.2, 0.65]) pen.line(trim, 0.16, [x, 0.78 + (0.7 - Math.abs(x)) * 0.3], [x + 0.06, 1.35 + (0.7 - Math.abs(x)) * 0.4]);
  else for (const x of [-0.65, -0.22, 0.22, 0.65]) pen.disc(trim, x, 1.2 - Math.abs(x) * 0.26, 0.14);
}

/** A heavy cap of snow on anything flat: its lower edge hangs down in lobes */
function snowCap(pen: Pen, { snow, line, shade }: Winter, x0: number, x1: number, y: number, thick: number, hang = 0.4) {
  const w = x1 - x0;
  const lobes = Math.max(2, Math.round(w / 0.13));
  const shape = (c: Ctx) => {
    c.moveTo(x0, y);
    c.bezierCurveTo(x0 - thick * 0.3, y - thick * 0.9, x0 + w * 0.12, y - thick * 1.1, x0 + w * 0.3, y - thick);
    c.bezierCurveTo(x0 + w * 0.5, y - thick * 0.9, x0 + w * 0.6, y - thick * 1.25, x0 + w * 0.78, y - thick * 1.05);
    c.bezierCurveTo(x1 - w * 0.06, y - thick * 0.96, x1 + thick * 0.3, y - thick * 0.7, x1, y);
    for (let k = lobes; k > 0; k--) c.quadraticCurveTo(x0 + (w * (k - 0.5)) / lobes, y + thick * hang * (1 + 0.8 * Math.sin(k * 2.3 + x0 * 5)), x0 + (w * (k - 1)) / lobes, y);
    c.closePath();
  };
  pen.form(snow, shape, 0.011, line);
  pen.line(shade, 0.016, [x0 + w * 0.12, y - thick * 0.25], [x0 + w * 0.42, y - thick * 0.2]);
}

/** Snow that flies away from the plough, in curls */
function spray(pen: Pen, { snow, line, shade }: Winter, s: number) {
  const puffs: readonly (readonly [number, number, number])[] = [[0.1, -0.12, 0.1], [0.2, -0.24, 0.1], [0.17, -0.1, 0.09], [-0.02, -0.06, 0.09], [0.1, -0.02, 0.1], [0.22, -0.04, 0.085], [0.05, -0.2, 0.085], [0.18, -0.17, 0.09], [0.3, -0.14, 0.06], [0.14, -0.32, 0.075], [0.26, -0.29, 0.06], [0.24, -0.42, 0.045], [0.35, -0.36, 0.034]];
  pen.at(0, 0, s, (p) => {
    p.form(snow, (c) => {
      for (const [x, y, r] of puffs) {
        c.moveTo(x + r, y);
        c.arc(x, y, r, 0, TAU);
      }
    }, 0.02, line);
    for (const [x, y, r] of puffs.slice(3, 11)) p.curve(shade, 0.012, curl(x - r * 0.5, y + r * 0.25, r * 0.55, -1.6, 1, 0.8));
    for (const [x, y, r] of [[0.42, -0.24, 0.02], [0.38, -0.48, 0.022], [0.28, -0.54, 0.014], [0.46, -0.4, 0.012]]) p.ball(snow, x, y, r, r, 0, 0.01);
  });
}

/** A tree that is more snow than tree */
function snowTree(pen: Pen, { snow, line, shade }: Winter, green: string, x: number, y: number, s: number) {
  pen.at(x, y, s, (p) => {
    p.box(green, -0.03, -0.2, 0.06, 0.22, 0);
    for (const [k, w] of [0.3, 0.24, 0.16].entries()) {
      const top = -0.52 - k * 0.24;
      p.form(green, (c) => {
        c.moveTo(0, top - 0.1);
        c.lineTo(w, top + 0.36);
        c.lineTo(-w, top + 0.36);
        c.closePath();
      }, 0.02, line);
      p.form(snow, (c) => {
        c.moveTo(0, top - 0.12);
        c.quadraticCurveTo(w * 0.7, top + 0.1, w * 1.05, top + 0.26);
        for (const t of [0.5, 0, -0.5, -1.05]) c.quadraticCurveTo(w * (t + 0.27), top + 0.38, w * t, top + (t < -1 ? 0.26 : 0.24));
        c.quadraticCurveTo(-w * 0.7, top + 0.1, 0, top - 0.12);
      }, 0.02, line);
      p.line(shade, 0.018, [-w * 0.5, top + 0.18], [-w * 0.1, top + 0.02]);
    }
  });
}

// scheme-mode: semantic
export const snowCountryTrains: PatternGenerator = {
  name: 'snow-country-trains',
  displayName: 'Snow Country Trains',
  description:
    'Small trains plough through deep snow at night. Passengers wipe holes into misted windows, the stationmaster shovels his own cap free, a fox waits with its suitcase, noodles steam on the platform, a student holds a letter and the snow swallows every sound.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const trainSize = getParam(options, paramDefs, 'trainSize');
    const snowDepth = getParam(options, paramDefs, 'snowDepth');
    const passengers = getParam(options, paramDefs, 'passengers');
    const { pen, look, colors, halfX, halfY } = openStage(ctx, options, getParam(options, paramDefs, 'granularity'), 0.49, 128, 0.01);
    const { ink, pale, single } = look;
    const [slideX, slideY, firstHue, firstType] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    const line = ink;
    const sky = single ? lerpColor(ink, pale, 0.2) : lerpColor(near(look, 225, 0.26), ink, 0.22);
    const gold = single ? lerpColor(ink, pale, 0.8) : near(look, 44, 0.78);
    const red = single ? lerpColor(ink, pale, 0.45) : near(look, 6, 0.5);
    const winter: Winter = {
      look,
      line,
      snow: pale,
      shade: lerpColor(pale, sky, 0.26),
      glow: gold,
      mist: lerpColor(gold, pale, 0.62),
      wood: single ? lerpColor(ink, pale, 0.36) : lerpColor(near(look, 26, 0.36), ink, 0.12),
      deepness: snowDepth,
    };
    const { snow, shade, wood, mist } = winter;
    const green = single ? lerpColor(ink, pale, 0.3) : lerpColor(near(look, 160, 0.3), ink, 0.2);
    const [wide, high] = [3.05, 1.16];
    const [offX, offY] = [(slideX - 0.5) * wide, 0.3 + (slideY - 0.5) * 0.4];
    const reach = halfX + 0.1;
    /** The upper edge of a drift, as a line over the whole width */
    const drift = (y: number, amp: number, phase: number, below: number) => (c: Ctx) => {
      for (let x = -reach; x <= reach + 0.08; x += 0.08) c.lineTo(x, y + (Math.sin((x - offX) * 2.06 + phase) + 0.5 * Math.sin((x - offX) * 4.12 + phase * 2.3)) * amp);
      c.lineTo(reach + 0.08, below);
      c.lineTo(-reach, below);
      c.closePath();
    };

    for (let row = Math.floor((-halfY - offY) / high) - 1; row <= Math.ceil((halfY - offY) / high) + 1; row++) {
      const base = offY + row * high;
      if (base - high > halfY || base + 0.5 < -halfY) continue;
      const shift = offX + wrap(row, 2) * wide * 0.5;
      const way = wrap(row, 2) ? -1 : 1;
      const [from, to] = [Math.floor((-halfX - shift) / wide - 0.6), Math.ceil((halfX - shift) / wide + 0.6)];
      const top = base - high + 0.3;
      const wall = 0.2 + 0.13 * snowDepth;

      // Night, with a little screen tone above the hills
      pen.flat(sky, -reach, top - 0.02, reach * 2, high);
      screenTone(pen, lerpColor(sky, pale, 0.2), [-reach, base - 0.72, reach, base - 0.3], (_, y) => Math.max(0, (y - base + 0.72) * 1.1), 0.03);
      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col, 1), 60);
        // Hills with a sleeping village
        for (const [k, x] of [-0.95, 0.35].entries()) {
          const [cx, cy, r] = [shift + col * wide + x + own[k] * 0.3, base - wall - 0.02, 0.52 + own[k + 2] * 0.14];
          pen.form(lerpColor(pale, sky, 0.12), (c) => {
            c.moveTo(cx - r * 1.5, cy + 0.1);
            c.bezierCurveTo(cx - r * 0.7, cy - 0.06, cx - r * 0.5, cy - r * 0.62, cx, cy - r * 0.62);
            c.bezierCurveTo(cx + r * 0.6, cy - r * 0.6, cx + r * 0.8, cy - 0.04, cx + r * 1.5, cy + 0.1);
          }, 0.01, line);
          for (const [dx, dy, long] of [[-0.4, -0.12, 0.13], [-0.26, -0.24, 0.16], [0.3, -0.2, -0.15], [0.12, -0.32, -0.1]]) pen.curve(shade, 0.011, [[cx + dx * r * 1.6, cy + dy * 0.8], [cx + dx * r * 1.6 + long * 0.4, cy + dy * 0.8 - 0.02], [cx + dx * r * 1.6 + long, cy + dy * 0.8 - 0.08]]);
          snowTree(pen, winter, green, cx - r * 0.62, cy + 0.03, 0.22 + own[k + 4] * 0.06);
          snowTree(pen, winter, green, cx - r * 0.86, cy + 0.05, 0.17);
          pen.at(cx + r * 0.62, cy + 0.04, 0.24, (house) => {
            house.box(wood, -0.3, -0.36, 0.6, 0.4, 0);
            house.box(winter.glow, -0.16, -0.26, 0.14, 0.15, 0.01);
            house.box(winter.glow, 0.05, -0.26, 0.14, 0.15, 0.01);
            house.form(snow, (c) => traceSmooth(c, [[-0.44, -0.3], [-0.3, -0.56], [-0.02, -0.76 - 0.1 * snowDepth], [0.3, -0.54], [0.44, -0.3], [0.2, -0.36], [-0.1, -0.33]]), 0.045, line);
          }, 0, false, 0.03);
        }
      }
      // The snow of the row above hangs over like a cornice
      const cornice = (c: Ctx) => {
        const last = Math.ceil((reach + 0.2 - offX) / 0.24);
        c.moveTo((last + 1) * 0.24 + offX, top + 0.015);
        for (let i = last; i * 0.24 + offX > -reach - 0.3; i--) {
          const x = i * 0.24 + offX;
          c.quadraticCurveTo(x + 0.12, top + 0.05 + 0.05 * snowDepth * (1 + Math.sin(i * 2.4 + row)), x, top + 0.015);
        }
      };
      pen.stroke(line, 0.012, cornice);
      pen.form(snow, (c) => {
        cornice(c);
        c.lineTo(-reach - 0.3, top - 0.03);
        c.lineTo(reach + 0.5, top - 0.03);
      }, 0);

      // Posts and wires under heavy snow
      const wire = base - 0.68;
      for (let i = Math.floor((-reach - shift) / (wide / 4)) - 1; i * (wide / 4) + shift < reach + wide / 4; i++) {
        const x = i * (wide / 4) + shift + 0.2;
        for (const [dy, dip] of [[0, 0.09], [0.06, 0.1]]) {
          for (const [tone, w, up] of [[line, 0.013, 0], [pale, 0.012, -0.011]] as const) pen.stroke(tone, w, (c) => {
            c.moveTo(x, wire + dy + up);
            c.quadraticCurveTo(x + wide / 8, wire + dy + dip * 2 + up, x + wide / 4, wire + dy + up);
          });
        }
        pen.box(wood, x - 0.014, wire - 0.07, 0.028, 0.72, 0, 0.009);
        pen.box(wood, x - 0.08, wire - 0.008, 0.16, 0.02, 0, 0.009);
        snowCap(pen, winter, x - 0.085, x + 0.085, wire - 0.006, 0.026 + 0.018 * snowDepth, 0.2);
        snowCap(pen, winter, x - 0.03, x + 0.03, wire - 0.066, 0.02 + 0.012 * snowDepth, 0.1);
      }

      // The wall of snow behind the rails, in layers
      pen.form(snow, drift(base - wall, 0.018 + 0.012 * snowDepth, row * 1.7, base + 0.2), 0.011, line);
      pen.stroke(shade, 0.009, (c) => {
        for (let i = Math.floor((-reach - shift) / 0.61) - 1; i * 0.61 + shift < reach + 0.6; i++) for (let k = 0; k < 2; k++) {
          const [x, y] = [i * 0.61 + shift + k * 0.27, base - wall + 0.09 + k * 0.09];
          c.moveTo(x, y);
          c.quadraticCurveTo(x + 0.12, y + 0.014, x + 0.26, y);
        }
      });

      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col), 24);
        const crowd = rolls(crowdAt(row, col, 0, 1), 40);
        const serial = col * 2 + row * 3 + Math.floor(firstHue * 12);
        const tone = (k: number, level: number) => (single ? lerpColor(ink, pale, level) : toned(look, colors[wrap(serial + k, colors.length)], level));
        const scarfOf = (k: number, against: string): [string, string, number] => {
          const main = distinct(against, [tone(k, 0.54), tone(k + 1, 0.54), red, gold], 90);
          return [main, distinct(main, [pale, gold, ink], 90), k % 4];
        };
        const wearAt = (k: number, behind: string): Wear => {
          const wear = wearOf(look, crowdAt(row, col, k), behind, colors.map((color) => toned(look, color, single ? 0.4 : 0.44)));
          const hat = (['bobble', 'none', 'cap', 'scarf', 'none', 'bobble'] as const)[wrap(k + serial, 6)];
          return { ...wear, hat, hatColor: distinct(wear.hair, [distinct(behind, [tone(k + 2, 0.5), tone(k + 1, 0.5), red], 70), gold, pale], 80), sleeve: 0.95, legs: wear.legs === 'shorts' ? 'trousers' : wear.legs, build: wear.build + 0.12 };
        };

        pen.at(shift + col * wide, base, 1, (scene) => {
          // ── The train, which runs to the right in its own plane ──
          scene.at(-0.02, 0, trainSize, (train) => {
            const paint = tone(0, 0.5);
            const band = distinct(paint, [lerpColor(gold, pale, 0.4), pale], 90);
            const lower = lerpColor(paint, ink, 0.3);
            const guestAt = (x: number, y: number, w: number, h: number, k: number) => {
              const pane = (c: Ctx) => c.roundRect(x, y, w, h, 0.03);
              train.box(lerpColor(paint, ink, 0.45), x - 0.016, y - 0.016, w + 0.032, h + 0.032, 0.04, 0.009);
              train.form(mist, pane, 0);
              const there = crowd[k] < passengers;
              const sort = Math.floor(own[3 + (k % 8)] * 5);
              train.clip(pane, () => {
                const [cx, cy] = [x + w * (0.5 + (own[(k * 3) % 20] - 0.5) * 0.12), y + h * 0.46];
                if (there) {
                  // The hole wiped into the mist
                  train.blob(winter.glow, [[cx - w * 0.44, cy + 0.02], [cx - w * 0.28, cy - h * 0.36], [cx + w * 0.1, cy - h * 0.42], [cx + w * 0.42, cy - h * 0.16], [cx + w * 0.4, cy + h * 0.3], [cx, cy + h * 0.5], [cx - w * 0.36, cy + h * 0.36]], 0);
                  const wear = wearAt(k, winter.glow);
                  const [main, trim, kind] = scarfOf(k, wear.top);
                  const child = sort === 3;
                  const r = child ? 0.057 : 0.061;
                  if (sort === 4) {
                    train.at(cx, y + h * 1.02, h * 0.92, (p) => sittingBeast(p, k % 2 ? 'cat' : 'rabbit', 'shut', 0.4, (q) => q.limb(main, [[-0.2, -0.5], [0.02, -0.44], [0.24, -0.5]], [0.05, 0.06, 0.05])), 0, false, 0.045);
                  } else {
                    train.at(cx, y + h * (child ? 0.62 : 0.5), r, (p) => passenger(p, { ...wear, child }, (['smile', 'open', 'sleep', 'laugh', 'smile'] as const)[sort], sort === 2 ? 1 : k % 3 ? 0 : 1, main, trim, kind), sort === 2 ? 0.2 : 0, false, 0.13);
                    // A mitten on the glass, or a bowl of noodles
                    if (sort === 1) {
                      train.form(paint, (c) => c.roundRect(cx + 0.02, y + h * 0.78, 0.09, 0.06, [0, 0, 0.04, 0.04]), 0.008, line);
                      for (const dx of [0.045, 0.08]) train.curve(pale, 0.009, [[cx + dx, y + h * 0.74], [cx + dx + 0.012, y + h * 0.62], [cx + dx - 0.006, y + h * 0.5]]);
                    } else if (sort !== 2) {
                      const mitten = distinct(main, [paint, red, gold], 60);
                      train.ball(mitten, cx - w * 0.32, cy - h * 0.13, 0.011, 0.016, 0.9, 0.008);
                      train.ball(mitten, cx - w * 0.41, cy - h * 0.16, 0.02, 0.028, 0.15, 0.008);
                    }
                  }
                } else for (const dx of [0.3, 0.62]) train.curve(lerpColor(mist, winter.glow, 0.7), 0.01, [[x + w * dx, y + 0.03], [x + w * dx + 0.01, y + h * 0.4], [x + w * dx - 0.005, y + h * 0.66]]);
              });
            };
            const wheels = (list: readonly number[]) => {
              train.flat(lerpColor(ink, pale, 0.12), list[0] - 0.06, -0.09, list[list.length - 1] - list[0] + 0.12, 0.07);
              for (const x of list) train.ball(lerpColor(ink, pale, 0.3), x, -0.03, 0.045);
            };
            // Coach
            const [x0, w0] = [-1.36, 0.96];
            wheels([x0 + 0.14, x0 + 0.26, x0 + 0.7, x0 + 0.82]);
            train.box(paint, x0, -0.52, w0, 0.46, [0.05, 0.05, 0.015, 0.015], 0.012);
            train.flat(lower, x0 + 0.006, -0.15, w0 - 0.012, 0.085);
            train.box(band, x0 + 0.004, -0.2, w0 - 0.008, 0.04, 0, 0.007);
            train.box(lerpColor(paint, ink, 0.5), x0 - 0.02, -0.56, w0 + 0.04, 0.06, 0.03, 0.009);
            for (let k = 0; k < 4; k++) guestAt(x0 + 0.055 + k * 0.222, -0.475, 0.182, 0.24, k + 1);
            snowCap(train, winter, x0 - 0.03, x0 + w0 + 0.03, -0.545, 0.05 + 0.05 * snowDepth, 0.36);
            train.box(lerpColor(ink, pale, 0.14), x0 + w0, -0.16, 0.06, 0.04, 0);
            // Engine: a railcar, an old steam engine or a rotary plough
            const kind = Math.floor(own[1] * 3);
            const e = x0 + w0 + 0.05;
            const nose = kind === 1 ? e + 0.74 : e + 0.62;
            wheels(kind === 1 ? [e + 0.1, e + 0.34, e + 0.47, e + 0.6] : [e + 0.12, e + 0.25, e + 0.46]);
            if (kind === 1) {
              const iron = lerpColor(ink, single ? pale : near(look, 220, 0.3), 0.3);
              for (const [x, y, r] of [[e + 0.56, -0.66, 0.05], [e + 0.48, -0.74, 0.07], [e + 0.36, -0.8, 0.085], [e + 0.22, -0.8, 0.07]]) train.ball(lerpColor(pale, sky, 0.1), x, y, r, r * 0.8, 0, 0.01);
              train.box(iron, e + 0.28, -0.36, 0.42, 0.27, [0.03, 0.12, 0.08, 0.02], 0.012);
              train.poly(iron, [[e + 0.54, -0.36], [e + 0.52, -0.52], [e + 0.65, -0.52], [e + 0.62, -0.36]]);
              train.ball(iron, e + 0.42, -0.37, 0.05, 0.05);
              for (const x of [e + 0.36, e + 0.5]) train.line(band, 0.012, [x, -0.35], [x, -0.11]);
              train.box(paint, e, -0.52, 0.3, 0.44, 0.02, 0.012);
              guestAt(e + 0.05, -0.475, 0.2, 0.23, 9);
              train.box(lerpColor(paint, ink, 0.5), e - 0.02, -0.56, 0.35, 0.05, 0.02, 0.009);
              snowCap(train, winter, e - 0.03, e + 0.33, -0.55, 0.045 + 0.04 * snowDepth, 0.36);
              snowCap(train, winter, e + 0.31, e + 0.52, -0.355, 0.024 + 0.02 * snowDepth, 0.2);
            } else {
              train.form(paint, (c) => {
                c.moveTo(e, -0.07);
                c.lineTo(e, -0.52);
                c.lineTo(e + 0.46, -0.52);
                c.quadraticCurveTo(e + 0.6, -0.5, e + 0.62, -0.28);
                c.lineTo(e + 0.63, -0.07);
                c.closePath();
              }, 0.012);
              train.flat(lower, e + 0.006, -0.15, 0.615, 0.075);
              train.box(band, e + 0.004, -0.2, 0.618, 0.04, 0, 0.007);
              guestAt(e + 0.05, -0.475, 0.182, 0.24, 9);
              guestAt(e + 0.3, -0.475, 0.2, 0.24, 10);
              train.form(lerpColor(paint, ink, 0.5), (c) => c.roundRect(e - 0.02, -0.56, 0.52, 0.055, 0.03), 0.009);
              snowCap(train, winter, e - 0.03, e + 0.5, -0.545, 0.05 + 0.045 * snowDepth, 0.36);
            }
            // Lamp and its light on the flakes
            const [lx, ly] = [nose + 0.005, kind === 1 ? -0.27 : -0.25];
            train.facet(withAlpha(gold, 0.26), [lx, ly - 0.02], [lx + 0.75, ly - 0.17], [lx + 0.75, ly + 0.17], [lx, ly + 0.02]);
            train.ball(lerpColor(gold, pale, 0.4), lx, ly, 0.032, 0.04, 0, 0.01);
            // The plough
            if (kind === 2) {
              train.box(red, nose - 0.02, -0.33, 0.1, 0.33, 0.02);
              train.at(nose + 0.11, -0.16, 0.18, (p) => {
                p.ball(lerpColor(ink, pale, 0.4), 0, 0, 0.42, 1, 0, 0.07);
                for (let k = 0; k < 8; k++) p.blob(k % 2 ? pale : red, [[0, 0], polar(0.36, (k / 8) * TAU - 0.2), polar(0.42, (k / 8) * TAU + 0.1), [0, 0.04]].map(([x, y]): Dot => [x, y * 2.3]), 0.04);
                p.ball(gold, 0, 0, 0.09, 0.2, 0, 0.05);
              });
              train.at(nose + 0.12, -0.27, 0.9, (p) => spray(p, winter, 1), -0.7);
            } else {
              train.form(red, (c) => {
                c.moveTo(nose - 0.03, -0.17);
                c.quadraticCurveTo(nose + 0.05, -0.09, nose + 0.2, -0.2);
                c.quadraticCurveTo(nose + 0.13, -0.04, nose + 0.24, 0.03);
                c.lineTo(nose - 0.03, 0.03);
                c.closePath();
              }, 0.012);
              train.at(nose + 0.18, -0.02, 0.9, (p) => spray(p, winter, 1));
            }
            // The whistle, which does not get far
            for (const k of [1, 2, 3]) train.arc(lerpColor(sky, pale, 0.7 - k * 0.15), 0.011, e + 0.42, -0.68 - (kind === 1 ? 0.02 : 0), k * 0.036, -1.1, 0.1);
          }, 0, false);

          // ── The station ──
          const [s0, s1] = [0.6, 1.6];
          const stage = -0.1;
          const kind = wrap(col + row + Math.floor(firstType * 2), 2);
          if (kind === 0) {
            // Wooden house with a heavy roof
            const wallTone = single ? lerpColor(ink, pale, 0.46) : lerpColor(wood, pale, 0.12);
            scene.box(wallTone, s0 + 0.1, -0.5, 0.56, 0.42, 0, 0.012);
            for (let k = 1; k < 6; k++) scene.line(lerpColor(wallTone, ink, 0.4), 0.007, [s0 + 0.1, -0.5 + k * 0.07], [s0 + 0.66, -0.5 + k * 0.07]);
            scene.box(winter.glow, s0 + 0.17, -0.4, 0.2, 0.17, 0.01, 0.012);
            scene.line(line, 0.009, [s0 + 0.27, -0.4], [s0 + 0.27, -0.23]);
            scene.line(line, 0.009, [s0 + 0.17, -0.315], [s0 + 0.37, -0.315]);
                        scene.box(tone(3, 0.4), s0 + 0.45, -0.38, 0.14, 0.29, 0.01, 0.012);
            scene.box(winter.glow, s0 + 0.475, -0.35, 0.09, 0.09, 0.01, 0.009);
            scene.poly(lerpColor(wood, ink, 0.2), [[s0 + 0.02, -0.47], [s0 + 0.14, -0.6], [s0 + 0.62, -0.6], [s0 + 0.74, -0.47]]);
            scene.form(snow, (c) => traceSmooth(c, [[s0 - 0.03, -0.46], [s0 + 0.04, -0.62], [s0 + 0.2, -0.67 - 0.07 * snowDepth], [s0 + 0.44, -0.66 - 0.09 * snowDepth], [s0 + 0.7, -0.62], [s0 + 0.79, -0.46], [s0 + 0.64, -0.5], [s0 + 0.5, -0.47], [s0 + 0.34, -0.505], [s0 + 0.18, -0.47]]), 0.012, line);
            scene.curve(shade, 0.013, [[s0 + 0.12, -0.58], [s0 + 0.3, -0.61], [s0 + 0.46, -0.59]]);
          } else {
            // An open shelter with a bench and a lamp
            for (const x of [s0 + 0.06, s0 + 0.74]) scene.box(wood, x, -0.56, 0.035, 0.5, 0, 0.01);
            scene.box(lerpColor(wood, pale, 0.2), s0 + 0.095, -0.4, 0.645, 0.32, 0, 0.01);
            for (let k = 1; k < 9; k++) scene.line(lerpColor(wood, ink, 0.1), 0.007, [s0 + 0.095 + k * 0.072, -0.4], [s0 + 0.095 + k * 0.072, -0.08]);
            scene.box(tone(3, 0.4), s0 + 0.02, -0.58, 0.8, 0.045, 0.01, 0.01);
            snowCap(scene, winter, s0, s0 + 0.84, -0.575, 0.07 + 0.06 * snowDepth, 0.3);
            scene.box(wood, s0 + 0.13, -0.215, 0.36, 0.03, 0.006, 0.01);
            for (const x of [s0 + 0.17, s0 + 0.43]) scene.box(wood, x, -0.2, 0.025, 0.12, 0, 0.009);
            scene.line(line, 0.01, [s0 + 0.62, -0.54], [s0 + 0.62, -0.49]);
            halo(scene, gold, s0 + 0.62, -0.46, 0.14, 0.22, 2);
            scene.ball(gold, s0 + 0.62, -0.46, 0.034, 0.04, 0, 0.01);
          }
          // The station clock, without numbers
          scene.box(line, s1 - 0.01, -0.62, 0.02, 0.56, 0, 0);
          scene.ball(pale, s1, -0.62, 0.075, 0.075, 0, 0.018);
          for (let k = 0; k < 12; k += 1) scene.disc(line, ...polar(0.058, (k / 12) * TAU, s1, -0.62), k % 3 ? 0.004 : 0.008);
          scene.line(line, 0.012, [s1, -0.62], polar(0.032, TAU * (5 / 12) - Math.PI / 2, s1, -0.62));
          scene.line(red, 0.009, [s1, -0.62], [s1, -0.668]);
          snowCap(scene, winter, s1 - 0.057, s1 + 0.057, -0.68, 0.028 + 0.02 * snowDepth, 0.1);
          // Platform
          scene.box(lerpColor(wood, pale, 0.12), s0 - 0.06, stage, s1 - s0 + 0.12, 0.12, 0.01, 0.012);
          for (let k = 0; k < 10; k++) scene.line(lerpColor(wood, ink, 0.3), 0.008, [s0 - 0.02 + k * 0.11, stage + 0.02], [s0 - 0.02 + k * 0.11, stage + 0.12]);
          const there = (k: number) => crowd[k] < passengers;
          const person = (k: number, x: number, tall: number, pose: Pose, extra: Extras, more: Partial<Wear> = {}, mirror = false, y = stage) => {
            const behind = lerpColor(wood, pale, 0.2);
            const wear = { ...wearAt(k, behind), ...more };
            const [main, trim, sort] = scarfOf(k, wear.top);
            scene.at(x, y, tall, (p) => drawPerson(p, wear, pose, { ...extra, chest: scarf(main, trim, sort) }), 0, mirror, 0.036);
          };
          if (kind === 0) {
            // The stationmaster digs for his cap
            const heapX = s0 + 0.87;
            scene.form(snow, (c) => traceSmooth(c, [[heapX - 0.17, stage + 0.01], [heapX - 0.1, stage - 0.08], [heapX, stage - 0.12 * (0.7 + snowDepth * 0.3)], [heapX + 0.12, stage - 0.07], [heapX + 0.18, stage + 0.01]]), 0.011, line);
            const blue = single ? lerpColor(ink, pale, 0.28) : near(look, 225, 0.32);
            scene.at(heapX + 0.02, stage - 0.085, 0.052, (p) => p.at(0, 0.75, 1, (q) => drawHat(q, 'cap', blue, false)), -0.24, false, 0.16);
            if (there(20)) person(20, s0 + 0.63, 0.37, { hip: [-0.04, -0.45], neck: [0.1, -0.74], hands: [[0.2, -0.5], [0.34, -0.36]], feet: [[-0.12, 0], [0.12, 0]], mood: 'puff' }, {
              held: [null, (q) => {
                q.line(wood, 0.026, [-0.2, -0.2], [0.14, 0.14]);
                q.poly(red, [[0.08, 0.14], [0.18, 0.06], [0.32, 0.22], [0.22, 0.31]]);
                q.ball(snow, 0.25, 0.14, 0.07, 0.05, 0.6, 0.02);
              }],
            }, { hat: 'none', top: blue, low: blue, trim: gold, cloth: 0, legs: 'trousers' });
            // Hot noodles
            if (there(21)) person(21, s0 + 0.33, 0.36, { ...STANCES.hold, mood: 'laugh' }, {}, { hat: 'scarf', hatColor: pale }, true);
            const potX = s0 + 0.17;
            scene.box(red, potX - 0.09, stage - 0.13, 0.19, 0.13, 0.01, 0.011);
            scene.box(lerpColor(ink, pale, 0.4), potX - 0.06, stage - 0.19, 0.13, 0.065, [0, 0, 0.02, 0.02], 0.01);
            for (const [k, dx] of [-0.03, 0.01, 0.05].entries()) scene.curve(k === 1 ? pale : lerpColor(sky, pale, 0.75), 0.016, [[potX + dx, stage - 0.21], [potX + dx + 0.022, stage - 0.27], [potX + dx - 0.016, stage - 0.33], [potX + dx + 0.016, stage - 0.4 - k * 0.02]]);
            if (there(22)) person(22, s0 + 0.0, 0.25, { ...STANCES.hold, mood: 'laugh', hands: [[0.17, -0.62], [0.24, -0.62]] }, { held: [null, (q) => q.form(gold, (c) => c.roundRect(-0.09, -0.06, 0.17, 0.11, [0, 0, 0.08, 0.08]), 0.02)] }, { child: true, hat: 'bobble' });
          } else {
            // Grandmother and child on the bench, a student with a letter
            if (there(23)) person(23, s0 + 0.24, 0.36, { ...STANCES.sit, feet: [[0.17, 0.25], [0.21, 0.26]], hands: [[0.12, -0.12], [0.16, -0.1]], mood: 'sleep', nod: 0.1 }, {}, { hat: 'scarf', legs: 'skirt', build: 1.3 }, false, -0.225);
            if (there(24)) person(24, s0 + 0.42, 0.27, { ...STANCES.sitUp, feet: [[-0.07, 0.24], [0.09, 0.22]], hands: [[-0.26, -0.48], [0.2, -0.2]], mood: 'laugh' }, {}, { hat: 'bobble', child: true }, false, -0.225);
            if (there(25)) person(25, s0 + 0.65, 0.38, { ...STANCES.hold, hands: [[0.17, -0.6], [0.2, -0.56]], nod: 0.24, mood: 'smile' }, {
              held: [null, (q) => q.at(0.03, -0.05, 1, (sheet) => {
                sheet.box(pale, -0.02, -0.11, 0.15, 0.17, 0.005, 0.022);
                sheet.ball(red, 0.055, -0.03, 0.02, 0.02, 0, 0);
              }, -0.2)],
            }, { hat: 'none', style: 7 });
            if (there(26)) person(26, s0 + 0.88, 0.37, { ...STANCES.wave, face: 0 }, {}, {}, false);
          }
        }, 0, way < 0);
      }

      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col, 3), 60);
        // Flakes, large and slow
        pen.form(pale, (c) => {
          for (let k = 0; k < 17; k++) {
            const [x, y, r] = [shift + (col + own[6 + k * 3] - 0.5) * wide, top + 0.1 + own[7 + k * 3] * 0.72, 0.007 + own[8 + k * 3] * 0.011];
            c.moveTo(x + r, y);
            c.arc(x, y, r, 0, TAU);
          }
        }, 0);
      }

      // Quiet snow in front of the rails
      const edge = (c: Ctx) => {
        for (let x = -reach; x <= reach + 0.06; x += 0.06) c.lineTo(x, base + 0.03 - 0.03 * snowDepth * (0.6 + 0.4 * Math.sin((x - offX) * 4.12 + row * 2.2)));
      };
      pen.stroke(line, 0.012, edge);
      pen.form(snow, (c) => {
        edge(c);
        c.lineTo(reach + 0.1, base + 0.33);
        c.lineTo(-reach, base + 0.33);
      }, 0);
      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col, 2), 8);
        const x = shift + col * wide;
        // Tracks of someone who went home, and soft shadows
        pen.stroke(shade, 0.011, (c) => {
          for (const [dx, dy, w] of [[-1.2, 0.12, 0.3], [-0.5, 0.2, 0.4], [0.3, 0.11, 0.24], [0.95, 0.22, 0.34]]) {
            c.moveTo(x + dx + own[0] * 0.2, base + dy);
            c.quadraticCurveTo(x + dx + own[0] * 0.2 + w / 2, base + dy - 0.03, x + dx + own[0] * 0.2 + w, base + dy + 0.006);
          }
        });
        for (let k = 0; k < 9; k++) pen.disc(shade, x + way * (-0.95 + k * 0.085), base + 0.24 - Math.sin(k * 0.3) * 0.05 + (k % 2) * 0.026, 0.016, 0.009);
        // The fox with its suitcase
        const foxX = x + way * (0.72 + own[1] * 0.75);
        if (own[2] < passengers) {
          pen.at(foxX, base + 0.215, 0.3, (p) => {
            const [main, trim] = own[3] < 0.5 && !single ? [near(look, 200, 0.5), pale] : [gold, ink];
            p.box(single ? lerpColor(ink, pale, 0.4) : toned(look, colors[wrap(col * 2 + row, colors.length)], 0.42), 0.34, -0.26, 0.36, 0.27, 0.03, 0.035);
            p.arc(line, 0.04, 0.52, -0.26, 0.07, Math.PI, TAU);
            sittingBeast(p, 'fox', 'smile', 0.5, (q) => {
              q.limb(main, [[0.1, -0.44], [0.14, -0.24]], [0.05, 0.05]);
              q.limb(main, [[-0.17, -0.5], [0.02, -0.43], [0.2, -0.5]], [0.05, 0.06, 0.05]);
              for (const x of [-0.1, 0.02, 0.14]) q.line(trim, 0.03, [x, -0.5], [x, -0.42]);
            });
          }, 0, own[4] < 0.5, 0.045);
        }
      }
    }
    ctx.restore();
  },
};
