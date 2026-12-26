import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gourdSize', label: 'Gourd Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'paintings', label: 'Paintings', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'birds', label: 'Birds', min: 0.1, max: 1, step: 0.05, defaultValue: 0.75 },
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
  /** An animal in clothes: it gets this head */
  beast?: Beast;
  coat?: Coat;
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
  const size = wear.beast ? 0.135 : wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    if (wear.beast && wear.coat) drawBeast(head, wear.beast, wear.coat, face, mood);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

/** A shuffled copy. Give it a stream of its own. */
function shuffled<T>(list: readonly T[], rand: Rand): T[] {
  const result = [...list];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

// ── Animals ─────────

type Beast = 'mouse' | 'cat' | 'dog' | 'bear' | 'rabbit' | 'frog' | 'pig' | 'fox' | 'duck' | 'penguin';

interface Coat {
  fur: string;
  belly: string;
  mark: string;
}

/** The head of an animal with a radius of one. It looks to us, or a little to one side. */
function drawBeast(pen: Pen, beast: Beast, { fur, belly, mark }: Coat, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawBeast(other, beast, { fur, belly, mark }, 1, mood), 0, true);
    return;
  }
  const { look } = pen;
  const dx = face * 0.22;
  const pink = lerpColor(near(look, 355, 0.6), look.pale, 0.2);
  const bill = near(look, 32, 0.66);
  const eyes = (x: number, y: number, r = 0.12, base = fur) => {
    const feature = distinct(base, [look.ink, look.pale], 90);
    for (const side of [-1, 1]) {
      if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(feature, 0.1, dx + side * x, y, r * 1.25, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
      else pen.disc(feature, dx + side * x, y, r, r * 1.25);
    }
  };
  const snout = (y: number, rx: number, ry: number, nose: string, base = belly) => {
    pen.disc(base, dx * 1.7, y, rx, ry);
    pen.disc(nose, dx * 2, y - ry * 0.5, rx * 0.36, ry * 0.34);
    const feature = distinct(base, [look.ink, look.pale], 90);
    if (mood === 'open') pen.disc(feature, dx * 1.9, y + ry * 0.42, 0.13, 0.17);
    else for (const side of [-1, 1]) pen.arc(feature, 0.08, dx * 1.9 + side * 0.15, y + ry * 0.1, 0.15, 0.1, Math.PI - 0.1);
  };
  if (beast === 'mouse') {
    for (const side of [-1, 1]) {
      pen.ball(fur, side * 0.86 - dx, -0.72, 0.6);
      pen.disc(pink, side * 0.86 - dx, -0.7, 0.38);
    }
    pen.blob(fur, [[0, -0.94], [0.86, -0.5], [0.92, 0.2], [0.5, 0.78], [dx * 2, 0.98], [-0.5, 0.78], [-0.92, 0.2], [-0.86, -0.5]]);
    eyes(0.38, -0.1);
    snout(0.46, 0.4, 0.32, pink);
  } else if (beast === 'cat' || beast === 'fox') {
    for (const side of [-1, 1]) {
      pen.poly(fur, [[side * 0.95, 0], [side * 0.92, -1.42], [side * 0.18, -0.8]]);
      pen.facet(beast === 'fox' ? mark : pink, [side * 0.82, -0.6], [side * 0.8, -1.12], [side * 0.42, -0.8]);
    }
    if (beast === 'fox') {
      pen.blob(fur, [[0, -0.92], [0.8, -0.6], [1.12, 0.12], [0.5, 0.62], [dx * 2, 1.02], [-0.5, 0.62], [-1.12, 0.12], [-0.8, -0.6]]);
      for (const side of [-1, 1]) pen.facet(belly, [side * 1.02, 0.14], [dx * 2, 0.96], [dx, 0.24]);
    } else {
      pen.ball(fur, 0, 0, 1.05, 0.93);
      for (const x of [-0.24, 0, 0.24]) pen.line(mark, 0.11, [x + dx * 0.5, -0.84], [x * 0.8 + dx * 0.6, -0.5]);
    }
    eyes(0.42, -0.08);
    if (beast === 'cat') {
      snout(0.38, 0.4, 0.27, pink);
      for (const side of [-1, 1]) for (const k of [0, 1]) pen.line(mark, 0.045, [side * 0.55 + dx, 0.34 + k * 0.14], [side * 1.25 + dx, 0.24 + k * 0.28]);
    } else pen.disc(look.ink, dx * 2, 0.86, 0.17, 0.13);
  } else if (beast === 'dog') {
    pen.ball(fur, 0, 0, 0.94, 0.98);
    pen.disc(belly, dx * 1.2, -0.42, 0.2, 0.5);
    eyes(0.4, -0.12);
    snout(0.42, 0.5, 0.4, look.ink);
    for (const side of [-1, 1]) pen.blob(mark, [[side * 0.55, -0.92], [side * 1.12, -0.7], [side * 1.3, 0.2], [side * 1.05, 0.62], [side * 0.8, 0.1]]);
  } else if (beast === 'bear') {
    for (const side of [-1, 1]) {
      pen.ball(fur, side * 0.74, -0.74, 0.36);
      pen.disc(belly, side * 0.74, -0.72, 0.19);
    }
    pen.ball(fur, 0, 0, 1.02, 0.96);
    eyes(0.4, -0.14);
    snout(0.34, 0.44, 0.35, look.ink);
  } else if (beast === 'rabbit') {
    for (const side of [-1, 1]) {
      pen.ball(fur, side * 0.42 - dx, -1.5, 0.29, 0.86, side * 0.16);
      pen.disc(pink, side * 0.42 - dx, -1.46, 0.13, 0.6, side * 0.16);
    }
    pen.ball(fur, 0, 0, 0.94, 0.92);
    eyes(0.4, -0.1);
    snout(0.38, 0.38, 0.28, pink);
  } else if (beast === 'frog') {
    for (const side of [-1, 1]) pen.ball(fur, side * 0.56 + dx * 0.6, -0.68, 0.4);
    pen.ball(fur, 0, 0.06, 1.12, 0.84);
    pen.disc(belly, dx, 0.52, 0.76, 0.32);
    const feature = distinct(fur, [look.ink, look.pale], 90);
    for (const side of [-1, 1]) {
      const x = side * 0.56 + dx;
      if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(feature, 0.1, x, -0.68, 0.18, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
      else pen.disc(feature, x, -0.7, 0.15, 0.18);
    }
    if (mood === 'open') pen.disc(feature, dx, 0.3, 0.2, 0.17);
    else pen.arc(feature, 0.1, dx, -0.12, 0.6, 0.18 * Math.PI, 0.82 * Math.PI);
  } else if (beast === 'pig') {
    for (const side of [-1, 1]) pen.poly(fur, [[side * 0.94, -0.3], [side * 1, -1.14], [side * 0.26, -0.84]]);
    pen.ball(fur, 0, 0, 1.03, 0.94);
    eyes(0.46, -0.16);
    pen.ball(lerpColor(fur, mark, 0.3), dx * 1.8, 0.28, 0.4, 0.29);
    for (const side of [-1, 1]) pen.disc(mark, dx * 1.8 + side * 0.15, 0.28, 0.07, 0.1);
    pen.arc(mark, 0.08, dx * 1.8, 0.5, 0.24, 0.2 * Math.PI, 0.8 * Math.PI);
  } else if (beast === 'duck') {
    pen.ball(fur, 0, 0, 0.92, 0.95);
    pen.curve(fur, 0.14, [[0, -0.9], [-0.1, -1.24], [-0.36, -1.3]]);
    eyes(0.4, -0.18);
    pen.ball(bill, dx * 2, 0.3, 0.5, 0.24);
    pen.arc(lerpColor(bill, look.ink, 0.5), 0.07, dx * 2, 0.08, 0.42, 0.22 * Math.PI, 0.78 * Math.PI);
  } else {
    pen.ball(fur, 0, 0, 0.96, 0.98);
    for (const side of [-1, 1]) pen.disc(belly, dx + side * 0.34, 0.1, 0.42, 0.56);
    eyes(0.36, -0.02, 0.12, belly);
    pen.poly(bill, [[dx * 1.6 - 0.24, 0.24], [dx * 1.6 + 0.24, 0.24], [dx * 2.4, 0.66]], 0.05);
  }
}

// ── Gourds ─────────

type Shape = (c: Ctx) => void;
/** The belly is a circle of 0.42 around 0, 0; the neck goes up to -0.86 */
const GOURD: Shape = (c) => {
  c.moveTo(-0.05, -0.86);
  c.bezierCurveTo(-0.17, -0.8, -0.17, -0.62, -0.13, -0.52);
  c.bezierCurveTo(-0.13, -0.42, -0.42, -0.34, -0.43, 0);
  c.bezierCurveTo(-0.43, 0.26, -0.24, 0.42, 0, 0.42);
  c.bezierCurveTo(0.24, 0.42, 0.43, 0.26, 0.43, 0);
  c.bezierCurveTo(0.42, -0.34, 0.13, -0.42, 0.13, -0.52);
  c.bezierCurveTo(0.17, -0.62, 0.17, -0.8, 0.05, -0.86);
  c.closePath();
};

const saw = (pen: Pen, color: string, y: number, tall: number, teeth: number, from = -0.45) => {
  const size = (-from * 2) / teeth;
  for (let i = 0; i < teeth; i++) pen.facet(color, [from + i * size, y], [from + (i + 1) * size, y], [from + (i + 0.5) * size, y + tall]);
};
const band = (pen: Pen, color: string, y: number, h: number) => {
  // A ring around a round thing hangs a little in the middle
  pen.curve(color, h, [[-0.46, y - 0.03], [-0.2, y + 0.012], [0, y + 0.02], [0.2, y + 0.012], [0.46, y - 0.03]]);
};
const zig = (pen: Pen, color: string, y: number, tall: number, w: number, count = 8) => {
  const points: Dot[] = [];
  for (let i = 0; i <= count; i++) points.push([-0.46 + (i * 0.92) / count, y + (i % 2 ? tall / 2 : -tall / 2)]);
  pen.line(color, w, ...points);
};

type Paint = (pen: Pen, a: string, b: string, base: string) => void;
const PAINTS: readonly Paint[] = [
  // The sun looks out of the door
  (pen, a, b) => {
    for (let k = 0; k < 14; k++) pen.facet(k % 2 ? a : b, polar(0.13, (k * TAU) / 14), polar(0.36, ((k + 0.5) * TAU) / 14), polar(0.13, ((k + 1) * TAU) / 14));
  },
  (pen, a, b) => {
    for (const [y, color] of [[-0.28, a], [-0.16, b], [0.18, a], [0.3, b]] as const) zig(pen, color, y, 0.09, 0.05);
  },
  (pen, a, b) => {
    band(pen, b, -0.24, 0.1);
    band(pen, b, 0.24, 0.1);
    for (let i = 0; i < 7; i++) for (const y of [-0.24, 0.24]) pen.disc(a, -0.36 + i * 0.12, y + 0.015 - Math.abs(i - 3) * 0.008, 0.032);
    for (let i = 0; i < 4; i++) for (const s of [-1, 1]) pen.disc(a, s * (0.2 + (i % 2) * 0.12), -0.1 + i * 0.07, 0.03);
  },
  (pen, a, b) => {
    saw(pen, a, -0.32, 0.2, 7);
    saw(pen, b, 0.36, -0.2, 7);
  },
  // Chequers
  (pen, a, b) => {
    for (let j = 0; j < 7; j++) for (let i = 0; i < 9; i++) if ((i + j) % 2) pen.flat(j % 4 < 2 ? a : b, -0.5 + i * 0.11, -0.36 + j * 0.11, 0.11, 0.11);
  },
  // Rings about the door
  (pen, a, b) => {
    for (const [r, color] of [[0.4, a], [0.31, b], [0.22, a]] as const) pen.stroke(color, 0.05, (c) => c.ellipse(0, 0, r, r, 0, 0, TAU));
  },
  (pen, a, b) => {
    for (let i = -4; i <= 4; i++) pen.curve(i % 2 ? a : b, 0.05, [[i * 0.03, -0.5], [i * 0.115, 0], [i * 0.03, 0.44]]);
  },
  // Diamonds
  (pen, a, b) => {
    for (const y of [-0.24, 0.24]) for (let i = -2; i <= 2; i++) {
      pen.facet(a, [i * 0.18 - 0.085, y], [i * 0.18, y - 0.11], [i * 0.18 + 0.085, y], [i * 0.18, y + 0.11]);
      pen.facet(b, [i * 0.18 - 0.04, y], [i * 0.18, y - 0.055], [i * 0.18 + 0.04, y], [i * 0.18, y + 0.055]);
    }
    for (const x of [-0.28, 0.28]) pen.disc(b, x, 0, 0.045);
  },
  // Leaves climb up on both sides
  (pen, a, b) => {
    for (const side of [-1, 1]) {
      pen.curve(b, 0.026, [[side * 0.08, 0.38], [side * 0.28, 0.1], [side * 0.22, -0.26]]);
      for (const [x, y, turn] of [[0.18, 0.28, 0.4], [0.31, 0.1, 1.1], [0.2, 0.06, -0.6], [0.31, -0.1, 1.5], [0.19, -0.18, -0.4]]) pen.ball(a, side * x, y, 0.075, 0.034, side * turn, 0);
    }
  },
  // Fish swim around it
  (pen, a, b) => {
    for (const [y, dir] of [[-0.24, 1], [0.24, -1]]) for (const x of [-0.3, -0.02, 0.26]) {
      pen.ball(a, x, y, 0.09, 0.05, 0, 0);
      pen.facet(a, [x - dir * 0.06, y], [x - dir * 0.14, y - 0.05], [x - dir * 0.14, y + 0.05]);
      pen.disc(b, x + dir * 0.045, y - 0.01, 0.014);
    }
    band(pen, b, -0.13, 0.024);
    band(pen, b, 0.13, 0.024);
  },
  // Waves
  (pen, a, b) => {
    for (let j = 0; j < 7; j++) for (let i = 0; i < 6; i++) pen.stroke(j % 2 ? a : b, 0.034, (c) => c.ellipse(-0.44 + i * 0.18 + (j % 2) * 0.09, -0.36 + j * 0.115, 0.07, 0.07, 0, Math.PI, TAU));
  },
  // Two halves
  (pen, a, b) => {
    pen.flat(b, 0, -0.5, 0.5, 1);
    for (const [x, y] of [[-0.24, -0.14], [-0.3, 0.06], [-0.2, 0.2], [-0.1, -0.24], [-0.08, 0.32]]) pen.disc(a, x, y, 0.045);
    for (const y of [-0.22, -0.08, 0.06, 0.2, 0.34]) pen.line(a, 0.036, [0, y], [0.44, y - 0.08]);
  },
  // Steps
  (pen, a, b) => {
    for (const side of [-1, 1]) for (let k = 0; k < 4; k++) {
      pen.flat(a, side > 0 ? 0.1 + k * 0.08 : -0.18 - k * 0.08, 0.32 - k * 0.12, 0.08, 0.2);
      pen.flat(b, side > 0 ? 0.1 + k * 0.08 : -0.18 - k * 0.08, -0.4 + k * 0.09, 0.08, 0.1);
    }
  },
  // A flower with the door for a heart
  (pen, a, b) => {
    for (let k = 0; k < 8; k++) pen.at(0, 0, 1, (p) => p.ball(k % 2 ? a : b, 0.25, 0, 0.115, 0.07, 0, 0), (k * TAU) / 8);
    for (let k = 0; k < 8; k++) pen.disc(a, ...polar(0.37, ((k + 0.5) * TAU) / 8), 0.024);
  },
];

interface Skin {
  base: string;
  a: string;
  b: string;
}

function gourd(pen: Pen, { base, a, b }: Skin, paint: Paint, painted: boolean, stripes: number) {
  const { ink, pale } = pen.look;
  pen.form(base, GOURD, 0.024);
  pen.clip(GOURD, () => {
    if (painted) paint(pen, a, b, base);
    else for (const y of [-0.22, 0.22]) band(pen, a, y, 0.03);
    // The neck
    if (stripes < 0.35) for (const y of [-0.76, -0.68, -0.6]) band(pen, y === -0.68 ? b : a, y, 0.034);
    else if (stripes < 0.7) zig(pen, a, -0.66, 0.09, 0.036, 14);
    else pen.flat(b, -0.3, -0.9, 0.6, 0.24);
    band(pen, a, -0.47, 0.03);
    // Round: the side away from the sun is darker
    pen.form(withAlpha(ink, 0.16), (c) => {
      c.moveTo(0.1, 0.5);
      c.bezierCurveTo(0.44, 0.2, 0.34, -0.2, 0.08, -0.5);
      c.lineTo(0.6, -0.5);
      c.lineTo(0.6, 0.5);
      c.closePath();
    }, 0);
    pen.curve(withAlpha(pale, 0.55), 0.03, [[-0.36, -0.06], [-0.33, -0.18], [-0.24, -0.28]]);
  });
}

const doorOf = (pen: Pen, rim: string) => {
  pen.ball(rim, 0, 0, 0.155, 0.155);
  pen.disc(pen.look.ink, 0, 0, 0.115);
};

// ── Birds ─────────

interface Bird {
  back: string;
  belly: string;
  throat: string;
  beak: string;
}

const face = (pen: Pen, x: number, y: number) => {
  pen.disc(pen.look.pale, x, y, 0.024);
  pen.disc(pen.look.ink, x + 0.006, y, 0.013);
};

/** A swallow in the air, going right */
function flying(pen: Pen, bird: Bird, up: boolean, post = 0) {
  const { look } = pen;
  pen.blob(bird.back, up ? [[-0.02, -0.03], [-0.16, -0.24], [-0.3, -0.38], [-0.08, -0.32], [0.1, -0.06]] : [[-0.02, 0], [-0.2, 0.16], [-0.36, 0.22], [-0.14, 0.24], [0.1, 0.04]], 0.013);
  pen.poly(bird.back, [[-0.14, -0.03], [-0.44, -0.12], [-0.27, 0.01], [-0.42, 0.1], [-0.12, 0.05]], 0.013);
  pen.blob(bird.back, [[-0.18, 0], [0, -0.08], [0.16, -0.1], [0.24, -0.02], [0.14, 0.07], [-0.04, 0.08]], 0.016);
  pen.blob(bird.belly, [[-0.12, 0.03], [0.04, 0.02], [0.16, 0.03], [0.1, 0.07], [-0.02, 0.075]], 0);
  pen.ball(bird.throat, 0.18, 0.02, 0.05, 0.035, 0.3, 0);
  pen.poly(bird.beak, [[0.23, -0.04], [0.33, -0.01], [0.23, 0.015]], 0.01);
  face(pen, 0.17, -0.045);
  pen.blob(lerpColor(bird.back, look.ink, 0.24), up ? [[0.06, -0.04], [0.02, -0.26], [-0.08, -0.46], [0.14, -0.28], [0.16, -0.05]] : [[0.08, -0.02], [0, 0.2], [-0.12, 0.36], [0.14, 0.2], [0.17, 0]], 0.013);
  if (post > 0) {
    // A straw for the bed, or breakfast
    if (post < 2) pen.curve(near(look, 46, 0.66), 0.02, [[0.2, 0.06], [0.32, 0], [0.46, 0.04]]);
    else pen.ball(near(look, 6, 0.54), 0.35, 0.01, 0.036, 0.036, 0, 0.01);
  }
}

/** A swallow on something, the feet on y = 0 */
function sitting(pen: Pen, bird: Bird, open = false) {
  pen.poly(bird.back, [[-0.12, -0.12], [-0.2, 0.18], [-0.13, 0.08], [-0.08, 0.2], [-0.02, -0.06]], 0.013);
  pen.blob(bird.belly, [[-0.1, -0.12], [-0.06, -0.28], [0.06, -0.32], [0.12, -0.16], [0.04, -0.02], [-0.07, -0.02]], 0.016);
  pen.blob(bird.back, [[-0.13, -0.08], [-0.1, -0.26], [0, -0.28], [0, -0.12], [-0.1, 0.02]], 0.013);
  pen.ball(bird.back, 0.03, -0.34, 0.1, 0.09, 0, 0.016);
  pen.ball(bird.throat, 0.07, -0.28, 0.05, 0.034, 0, 0);
  if (open) {
    pen.poly(bird.beak, [[0.11, -0.38], [0.23, -0.42], [0.13, -0.33]], 0.01);
    pen.poly(bird.beak, [[0.11, -0.33], [0.21, -0.29], [0.11, -0.3]], 0.01);
  } else pen.poly(bird.beak, [[0.11, -0.37], [0.22, -0.33], [0.11, -0.3]], 0.01);
  face(pen, 0.06, -0.36);
}

/** Who looks out of the door at 0, 0 */
const TENANTS: readonly ((pen: Pen, bird: Bird) => void)[] = [
  (pen, bird) => {
    pen.ball(bird.back, 0, -0.01, 0.1, 0.095, 0, 0.016);
    pen.ball(bird.throat, 0, 0.06, 0.06, 0.036, 0, 0);
    for (const x of [-0.04, 0.04]) face(pen, x, -0.03);
    pen.poly(bird.beak, [[-0.035, 0.005], [0.035, 0.005], [0, 0.065]], 0.01);
  },
  // Three with one opinion
  (pen, bird) => {
    for (const [x, y] of [[-0.06, 0.05], [0.06, 0.05], [0, -0.04]]) {
      pen.ball(lerpColor(bird.back, pen.look.pale, 0.2), x, y, 0.055, 0.055, 0, 0.012);
      pen.poly(bird.beak, [[x - 0.034, y + 0.0], [x + 0.034, y + 0.0], [x, y - 0.05]], 0.008);
      pen.facet(near(pen.look, 6, 0.5), [x - 0.018, y - 0.004], [x + 0.018, y - 0.004], [x, y - 0.032]);
    }
  },
  // Out to the shopping
  (pen, bird) => {
    pen.blob(bird.back, [[-0.08, 0.05], [-0.06, -0.09], [0.08, -0.12], [0.2, -0.12], [0.22, -0.02], [0.08, 0.08]], 0.016);
    pen.ball(bird.throat, 0.16, 0, 0.055, 0.036, 0, 0);
    pen.poly(bird.beak, [[0.21, -0.1], [0.33, -0.06], [0.21, -0.03]], 0.01);
    face(pen, 0.15, -0.08);
  },
  // Nobody at home
  () => {},
];

/** Let to a bee, with everything that goes with it */
function beeHome(pen: Pen) {
  const { look } = pen;
  const honey = near(look, 42, 0.68);
  pen.form(honey, (c) => {
    c.moveTo(-0.11, 0.06);
    c.quadraticCurveTo(0, 0.13, 0.11, 0.06);
    c.quadraticCurveTo(0.13, 0.22, 0.08, 0.24);
    c.quadraticCurveTo(0.04, 0.24, 0.04, 0.16);
    c.quadraticCurveTo(0, 0.14, -0.01, 0.3);
    c.quadraticCurveTo(-0.06, 0.38, -0.08, 0.28);
    c.closePath();
  }, 0.014);
  const bee = (x: number, y: number, size: number) => pen.at(x, y, size, (p) => {
    for (const a of [-0.5, 0.35]) p.ball(look.pale, a * 0.1 - 0.01, -0.1, 0.04, 0.075, a, 0.01);
    p.ball(near(look, 48, 0.76), 0, 0, 0.12, 0.08, 0, 0.014);
    for (const a of [-0.05, 0.01]) p.line(look.ink, 0.028, [a, -0.065], [a, 0.065]);
    face(p, 0.08, -0.015);
  });
  pen.ball(near(look, 48, 0.76), 0, -0.01, 0.085, 0.08, 0, 0.014);
  for (const x of [-0.035, 0.035]) {
    face(pen, x, -0.02);
    pen.line(look.ink, 0.014, [x, -0.08], [x * 2, -0.15]);
  }
  pen.stroke(look.ink, 0.012, (c) => c.ellipse(0, 0.012, 0.03, 0.022, 0, 0.2, 2.9));
  bee(0.44, -0.3, 0.9);
  bee(-0.5, 0.2, 0.8);
  pen.curve(withAlpha(look.ink, 0.5), 0.012, [[0.12, -0.12], [0.26, -0.12], [0.24, -0.24], [0.34, -0.28]]);
}

/** The weaver bird lives next door in its own work, and has something to say */
function weaver(pen: Pen) {
  const { look } = pen;
  const straw = near(look, 48, look.night ? 0.6 : 0.64);
  const yellow = near(look, 50, 0.76);
  const nest: Shape = (c) => {
    c.moveTo(0, -0.8);
    c.bezierCurveTo(-0.1, -0.62, -0.38, -0.5, -0.36, -0.1);
    c.bezierCurveTo(-0.34, 0.2, -0.06, 0.26, 0.06, 0.14);
    c.lineTo(0.28, 0.16);
    c.bezierCurveTo(0.42, -0.1, 0.34, -0.5, 0, -0.8);
  };
  for (const [x, y, a] of [[-0.32, 0.08, 2.4], [-0.16, 0.16, 1.8], [0.08, 0.14, 1.7], [0.18, 0.14, 1.4], [0.27, 0.13, 1.1], [0.34, -0.2, 0.3], [-0.34, -0.3, 3.5]]) pen.line(straw, 0.022, [x, y], polar(0.13, a, x, y));
  pen.form(straw, nest, 0.02);
  pen.clip(nest, () => {
    // Over and under
    for (let j = 0; j < 9; j++) for (let i = 0; i < 7; i++) {
      const [x, y] = [-0.36 + i * 0.12 + (j % 2) * 0.06, -0.72 + j * 0.115];
      pen.line(lerpColor(straw, look.ink, 0.4), 0.02, [x - 0.04, y + (i % 2 ? 0.035 : -0.035)], [x + 0.04, y + (i % 2 ? -0.035 : 0.035)]);
    }
  });
  pen.ball(lerpColor(straw, look.ink, 0.3), 0.17, 0.12, 0.15, 0.08);
  pen.disc(look.ink, 0.17, 0.12, 0.11, 0.05);
  // Beside it on the rope the owner stands with both wings up
  pen.at(0.3, -0.74, 0.95, (p) => {
    p.poly(lerpColor(yellow, look.ink, 0.2), [[-0.1, -0.08], [-0.24, 0.06], [-0.06, -0.02]], 0.012);
    p.blob(yellow, [[-0.12, -0.1], [-0.06, -0.26], [0.08, -0.28], [0.12, -0.1], [0, 0]], 0.016);
    p.blob(lerpColor(yellow, look.ink, 0.24), [[-0.08, -0.2], [-0.26, -0.3], [-0.34, -0.44], [-0.16, -0.4], [-0.02, -0.26]], 0.012);
    p.blob(lerpColor(yellow, look.ink, 0.24), [[0.08, -0.2], [0.26, -0.2], [0.38, -0.3], [0.2, -0.32], [0.06, -0.26]], 0.012);
    p.ball(yellow, 0.04, -0.36, 0.11, 0.1, 0, 0.016);
    p.ball(look.ink, 0.09, -0.34, 0.07, 0.07, 0, 0);
    face(p, 0.08, -0.37);
    p.poly(near(look, 24, 0.5), [[0.14, -0.38], [0.28, -0.43], [0.15, -0.33]], 0.01);
    p.poly(near(look, 24, 0.5), [[0.14, -0.33], [0.25, -0.27], [0.13, -0.29]], 0.01);
    for (const a of [-0.5, -0.05, 0.4]) p.line(look.ink, 0.018, polar(0.32, a, 0.05, -0.36), polar(0.42, a, 0.05, -0.36));
  });
}

/** The post comes up the pole, head first. Around x = 0 from 0.3 to -0.4 */
function lizard(pen: Pen) {
  const { look } = pen;
  const green = near(look, 150, look.night ? 0.62 : 0.52);
  pen.curve(green, 0.05, [[0, 0.2], [0.1, 0.36], [0.02, 0.5], [0.12, 0.6]]);
  for (const [x, y, side] of [[0, -0.12, -1], [0, -0.1, 1], [0, 0.12, -1], [0, 0.14, 1]]) pen.limb(green, [[x, y], [side * 0.17, y + 0.03], [side * 0.16, y - 0.1]], [0.032, 0.026, 0.03]);
  pen.blob(green, [[-0.07, -0.14], [0, -0.2], [0.07, -0.14], [0.08, 0.1], [0, 0.24], [-0.08, 0.1]], 0.016);
  for (const y of [-0.08, 0.02, 0.12]) pen.disc(near(look, 48, 0.76), 0, y, 0.022);
  pen.blob(green, [[-0.08, -0.24], [0, -0.38], [0.08, -0.24], [0, -0.17]], 0.016);
  for (const x of [-0.055, 0.055]) face(pen, x, -0.27);
  // The bag and a letter
  pen.line(look.ink, 0.018, [-0.07, -0.12], [0.1, 0.02]);
  pen.box(near(look, 6, 0.5), 0.05, 0, 0.18, 0.14, 0.02, 0.014);
  pen.poly(look.pale, [[0.08, -0.08], [0.2, -0.05], [0.18, 0.03], [0.07, 0]], 0.012);
  pen.disc(near(look, 6, 0.5), 0.15, -0.04, 0.014);
}

// ── People ─────────

interface Yard {
  look: Look;
  wood: string;
  wear: (change?: Partial<Wear>) => Wear;
  skins: readonly Skin[];
  bird: Bird;
}

/** Under the gourds: y = 0 is the ground, room from -0.62 to 0.62 */
const FOLK: readonly ((pen: Pen, yard: Yard) => void)[] = [
  // The next house gets its paint
  (pen, yard) => {
    const { look, wood, wear, skins } = yard;
    pen.at(0.3, -0.3, 0.66, (p) => {
      gourd(p, skins[1], PAINTS[0], true, 0.2);
      doorOf(p, skins[1].b);
    });
    pen.box(wood, 0.06, -0.06, 0.48, 0.07, 0.02);
    for (const [x, hue] of [[0.56, 6], [0.68, 212]]) {
      pen.box(lerpColor(look.pale, look.ink, 0.12), x - 0.05, -0.12, 0.1, 0.13, 0.02, 0.012);
      pen.ball(near(look, hue, 0.54), x, -0.12, 0.05, 0.02, 0, 0.01);
    }
    pen.box(wood, -0.42, -0.22, 0.3, 0.05, 0.02);
    for (const x of [-0.38, -0.17]) pen.line(wood, 0.036, [x, -0.18], [x, 0]);
    pen.at(-0.26, -0.18, 0.94, (p) => drawPerson(p, wear({ style: 5, legs: 'skirt', child: true }), { hip: [0, -0.08], neck: [0.06, -0.4], hands: [[0.12, -0.12], [0.33, -0.34]], feet: [[0.18, 0.16], [0.26, 0.17]], face: 1, mood: 'smile', legs: [-1, -1] }, { held: [null, (q) => {
      q.line(wood, 0.026, [-0.03, 0.04], [0.1, -0.03]);
      q.ball(near(look, 6, 0.54), 0.13, -0.045, 0.036, 0.02, -0.4, 0.01);
    }] }));
  },
  // A new house on the way
  (pen, { wear, skins }) => {
    pen.at(0, 0, 0.94, (p) => drawPerson(p, wear({ legs: 'skirt', hat: 'none' }), { hip: [0, -0.44], neck: [0.01, -0.72], hands: [[-0.2, -1.02], [0.34, -0.5]], feet: [[-0.12, -0.02], [0.18, -0.02]], face: 1, mood: 'smile' }));
    pen.at(-0.01, -1.16, 0.4, (p) => {
      gourd(p, skins[2], PAINTS[3], true, 0.8);
      doorOf(p, skins[2].b);
    }, 1.35);
  },
  // Grandfather cuts the door
  (pen, { look, wood, wear, skins }) => {
    pen.box(wood, -0.34, -0.26, 0.4, 0.06, 0.02);
    for (const x of [-0.28, 0]) pen.line(wood, 0.04, [x, -0.22], [x, 0]);
    pen.at(-0.14, -0.22, 0.94, (p) => drawPerson(p, wear({ style: 6, hair: lerpColor(look.ink, look.pale, 0.78), legs: 'trousers', hat: 'cap' }), { hip: [0, -0.08], neck: [0.05, -0.4], hands: [[0.24, -0.2], [0.34, -0.36]], feet: [[0.18, 0.2], [0.34, 0.2]], face: 1, mood: 'shut', legs: [-1, -1] }));
    pen.at(0.27, -0.42, 0.48, (p) => {
      gourd(p, skins[0], PAINTS[2], false, 0.4);
      p.disc(look.ink, 0, 0, 0.1);
    }, 0.3);
    pen.line(lerpColor(look.pale, look.ink, 0.3), 0.03, [0.21, -0.56], [0.27, -0.44]);
    for (const [x, y] of [[0.36, -0.1], [0.46, -0.02], [0.3, -0.01]]) pen.stroke(wood, 0.018, (c) => c.ellipse(x, y, 0.035, 0.03, 0, 0, 4));
  },
  // A child counts, and one has landed on the hat
  (pen, { wear, bird }) => {
    pen.at(0, 0, 0.8, (p) => {
      drawPerson(p, wear({ child: true, hat: 'none', legs: 'shorts' }), { hip: [0, -0.4], neck: [0, -0.68], hands: [[-0.24, -0.5], [0.34, -0.96]], feet: [[-0.12, -0.02], [0.14, -0.02]], face: 1, mood: 'laugh' });
      p.at(-0.02, -1.0, 0.8, (q) => sitting(q, bird, true));
    });
  },
  // Millet for everybody
  (pen, { look, wood, wear, bird }) => {
    pen.at(-0.06, 0, 0.94, (p) => drawPerson(p, wear({ legs: 'skirt' }), { hip: [0, -0.44], neck: [0.02, -0.72], hands: [[-0.2, -0.44], [0.4, -0.62]], feet: [[-0.14, -0.02], [0.14, -0.02]], face: 1, mood: 'smile' }, { held: [(q) => {
      q.poly(wood, [[-0.18, -0.06], [0.14, -0.06], [0.08, 0.08], [-0.12, 0.08]], 0.014);
      q.ball(near(look, 46, 0.74), -0.02, -0.06, 0.16, 0.05, 0, 0.012);
    }, null] }));
    for (const [x, y] of [[0.4, -0.46], [0.46, -0.32], [0.38, -0.24], [0.5, -0.14], [0.42, -0.04], [0.56, -0.02], [0.3, -0.01]]) pen.disc(near(look, 40, 0.6), x, y, 0.018);
    pen.at(0.56, 0, 0.8, (p) => sitting(p, bird), 0, true);
  },
  // Who hauls, whistles
  (pen, { look, wear }) => {
    pen.curve(lerpColor(near(look, 40, 0.7), look.ink, 0.1), 0.026, [[0.14, -1.66], [0.26, -1.1], [0.24, -0.8], [0.2, -0.5], [0.4, -0.02], [0.56, -0.03], [0.44, -0.06]]);
    pen.at(-0.12, 0, 0.94, (p) => drawPerson(p, wear({ legs: 'trousers', hat: 'straw' }), { hip: [-0.06, -0.4], neck: [-0.04, -0.69], hands: [[0.36, -0.72], [0.36, -0.54]], feet: [[-0.26, -0.02], [0.18, -0.03]], face: 1, mood: 'open' }));
  },
];

// scheme-mode: semantic
export const gourdBirdHouses: PatternGenerator = {
  name: 'gourd-bird-houses',
  displayName: 'Gourd Bird Houses',
  description: 'Gourds hang from tall poles as a town for swallows. Each has its own painted pattern and one round door: a weaver bird complains about the neighbours, one is let to a bee, a lizard brings the post, and a girl paints the next one.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const gourdSize = getParam(options, paramDefs, 'gourdSize');
    const paintings = getParam(options, paramDefs, 'paintings');
    const birds = getParam(options, paramDefs, 'birds');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.215, 44);
    const place = forkPlaces(rand);
    const [slideX, slideY] = rolls(place(0), 2);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const paints = shuffled(PAINTS.map((_, i) => i), place(1));
    const folk = shuffled(FOLK.map((_, i) => i), place(2));

    const size = 0.98 * gourdSize;
    const bay = 3.2 * (0.2 + gourdSize * 0.8);
    const down = 3.3;
    const airs = single ? [0.95, 0.86, 0.9].map((t) => lerpColor(ink, bg, night ? t - 0.16 : t)) : [near(look, 44, night ? 0.2 : 0.9), lerpColor(near(look, 22, night ? 0.24 : 0.88), night ? ink : pale, 0.35), near(look, 96, night ? 0.22 : 0.88)];
    const wood = near(look, 24, night ? 0.56 : 0.38);
    const rope = lerpColor(near(look, 38, 0.6), night ? pale : ink, 0.25);

    // Fired, dried and dyed gourds, with two colours of paint each
    const bases = single ? (night ? [0.86, 0.5, 0.7, 0.34] : [0.1, 0.4, 0.24, 0.8]).map((t) => lerpColor(ink, pale, t)) : [near(look, 24, night ? 0.6 : 0.52), near(look, 40, 0.72), near(look, 12, night ? 0.5 : 0.36), near(look, 34, 0.86), near(look, 212, night ? 0.52 : 0.4), near(look, 150, night ? 0.54 : 0.44)];
    const skins = bases.map((base, i): Skin => ({
      base,
      a: distinct(base, [[pale, near(look, 350, 0.42), near(look, 46, 0.8), near(look, 212, 0.36), pale, pale][i % 6], pale, ink], 100),
      b: distinct(base, [[near(look, 46, 0.76), ink, pale, near(look, 6, 0.5), near(look, 40, 0.72), near(look, 46, 0.76)][i % 6], ink, pale], 80),
    }));

    const firstRow = Math.floor(-halfY / down) - 1;
    let started = false;
    for (let row = firstRow; row * down < halfY + 4.4; row++) {
      const ground = (row + (slideY - 0.5) * 0.3) * down;
      if (ground + 0.6 < -halfY || ground - 4.2 > halfY) continue;
      const air = airs[wrap(row, 3)];
      if (!started) pen.flat(air, -halfX, -halfY, halfX * 2, halfY * 2);
      started = true;
      const shift = (slideX + wrap(row * 0.382, 1)) * bay;
      const first = Math.floor((-halfX - shift) / bay) - 1;
      const last = Math.ceil((halfX - shift) / bay) + 1;
      const hill = (x: number) => ground - 0.62 + Math.sin(x * 0.55 + row * 2.1) * 0.13 + Math.sin(x * 0.23 + row) * 0.1;

      // Fields, with furrows that all run to one place
      const earth = single ? lerpColor(ink, bg, night ? 0.6 : 0.72) : near(look, [64, 34, 88][wrap(row, 3)], night ? 0.34 : 0.74);
      const far: Dot[] = [];
      const start = Math.floor(-halfX / 0.4) - 1;
      for (let i = start; i * 0.4 < halfX + 0.8; i++) far.push([i * 0.4, hill(i * 0.4)]);
      const end = far[far.length - 1][0];
      const field = (c: Ctx) => {
        c.moveTo(far[0][0], ground + 0.28);
        for (const [x, y] of far) c.lineTo(x, y);
        // The yard ends in a soft edge
        for (let i = far.length - 1; i > 0; i--) c.quadraticCurveTo(far[i][0] - 0.2, ground + (wrap(i + start, 2) ? 0.34 : 0.22), far[i - 1][0], ground + 0.28);
        c.closePath();
      };
      // Huts and trees stand on the hill
      for (let i = first * 3; i <= last * 3; i++) {
        const [show, dx, tall, hueRoll] = rolls(place(11, row, i), 4);
        const x = ((i + dx * 0.6) * bay) / 3 + shift;
        if (show < 0.34) pen.at(x, hill(x) + 0.05, 0.8 + tall * 0.3, (p) => {
          p.box(lerpColor(near(look, [24, 40, 12][Math.floor(hueRoll * 3)], night ? 0.46 : 0.62), air, 0.24), -0.19, -0.26, 0.38, 0.3, 0.02, 0.014);
          p.box(lerpColor(ink, air, 0.4), -0.05, -0.18, 0.1, 0.2, 0.03, 0);
          for (const y of [-0.21]) for (let k = 0; k < 6; k++) p.facet(lerpColor(pale, air, 0.1), [-0.18 + k * 0.06, y], [-0.12 + k * 0.06, y], [-0.15 + k * 0.06, y + 0.05]);
          p.poly(lerpColor(near(look, 44, night ? 0.5 : 0.66), air, 0.15), [[-0.27, -0.23], [0, -0.52], [0.27, -0.23]], 0.014);
        });
        else if (show < 0.62) pen.at(x, hill(x) + 0.05, 0.8 + tall * 0.4, (p) => {
          const green = lerpColor(near(look, 100, night ? 0.42 : 0.58), air, 0.2);
          p.line(lerpColor(wood, air, 0.3), 0.045, [0, 0], [0, -0.3]);
          p.ball(green, 0, -0.42, 0.34, 0.1, 0, 0.014);
          p.ball(green, 0.03, -0.5, 0.2, 0.08, 0, 0.014);
        });
      }
      pen.flat(airs[wrap(row + 1, 3)], -halfX, ground, halfX * 2, down);
      pen.form(earth, field, 0.016);
      pen.clip(field, () => {
        for (let i = Math.floor(-halfX / 0.42) - 6; i * 0.42 < halfX + 3; i++) pen.line(lerpColor(earth, ink, 0.13), 0.035, [i * 0.42, ground - 1], [i * 0.42 - 0.9, ground + 0.5]);
        // The yard under the poles is swept
        pen.flat(lerpColor(earth, pale, night ? 0.12 : 0.4), -halfX, ground - 0.16, halfX * 2, 2);
      });

      const poleX = (i: number) => i * bay + shift;
      const topOf = (i: number) => ground - 3.02 - rolls(place(12, row, i), 1)[0] * 0.18;
      // Where the rope hangs
      const slack = (a: Dot, b: Dot, sag: number, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t) + sag * 4 * t * (1 - t)];
      const lines = (i: number) => {
        const [sagA, sagB, tilt] = rolls(place(13, row, i), 3);
        const [x0, x1] = [poleX(i), poleX(i + 1)];
        return [
          { a: [x0, topOf(i)] as Dot, b: [x1, topOf(i + 1)] as Dot, sag: 0.1 + sagA * 0.12, ts: [0.19, 0.5, 0.81] },
          { a: [x0, ground - 1.86 + (tilt - 0.5) * 0.24] as Dot, b: [x1, ground - 1.86 - (tilt - 0.5) * 0.24] as Dot, sag: 0.08 + sagB * 0.1, ts: [0.19, 0.81] },
        ];
      };
      for (let i = first; i <= last; i++) for (const { a, b, sag } of lines(i)) {
        const points: Dot[] = [];
        for (let k = 0; k <= 10; k++) points.push(slack(a, b, sag, k / 10));
        pen.curve(rope, 0.03, points);
      }

      // Poles with rings of paint
      for (let i = first; i <= last; i++) {
        const [ringRoll, guest] = rolls(place(14, row, i), 2);
        const [x, top] = [poleX(i), topOf(i) - 0.16];
        pen.disc(withAlpha(ink, 0.16), x + 0.2, ground + 0.01, 0.34, 0.05);
        pen.box(wood, x - 0.055, top, 0.11, ground - top + 0.02, 0.03);
        for (let k = 0; k < 4; k++) pen.flat(k % 2 ? pale : near(look, [6, 212, 46][Math.floor(ringRoll * 3)], 0.54), x - 0.046, top + 0.3 + k * 0.075, 0.092, 0.07);
        pen.ball(near(look, 46, 0.74), x, top, 0.085, 0.075);
        if (guest < 0.5) pen.at(x, ground - 1.24 - ringRoll * 0.3, 1.05, lizard);
      }

      for (let i = first; i <= last; i++) {
        lines(i).forEach(({ a, b, sag, ts }, tier) => ts.forEach((t, k) => {
          const own = place(5 + tier, row, i * 3 + k);
          const [sway, tenant, colorRoll, neckRoll, plain, special, kindRoll, seat, scale] = rolls(own, 9);
          const [x, y] = slack(a, b, sag, t);
          const index = i * 5 + tier * 3 + k + row * 4;
          const s = size * (0.9 + scale * 0.12);
          const cord = 0.08;
          const bird: Bird = {
            back: single ? lerpColor(ink, pale, night ? 0.3 : 0.06) : near(look, [226, 250, 200][Math.floor(kindRoll * 3)], night ? 0.5 : 0.3),
            belly: pale,
            throat: near(look, 12, 0.54),
            beak: near(look, 34, 0.68),
          };
          const nest = tier === 1 && k === wrap(i, 2) && special < 0.34;
          pen.at(x, y, 1, (p) => {
            p.line(rope, 0.026, [0, 0], [0, cord + 0.04]);
            if (nest) p.at(0, cord + 0.74, 0.94, weaver, 0, k === 1);
            else p.at(0, cord + 0.84 * s, s, (q) => {
              const skin = skins[wrap(index + Math.floor(colorRoll * 2), skins.length)];
              gourd(q, skin, PAINTS[paints[wrap(index, PAINTS.length)]], plain < paintings, neckRoll);
              doorOf(q, skin.b);
              if (special > 0.88) beeHome(q);
              // In one colour a head at the side would leave a crescent of the door
              else TENANTS[tenant < birds * 0.3 ? 0 : tenant < birds * 0.52 ? 1 : tenant < birds * 0.8 ? (single ? 0 : 2) : 3](q, single ? { ...bird, back: lerpColor(ink, pale, 0.62) } : bird);
            });
          }, (sway - 0.5) * 0.12);
          // On the rope between the houses
          if (seat < birds * 0.62) {
            const [sx, sy] = slack(a, b, sag, t + (k === ts.length - 1 ? -1 : 1) * (tier ? 0.17 : 0.155));
            pen.at(sx, sy, 0.78, (p) => sitting(p, bird, seat < 0.16), 0, seat * 7 % 1 < 0.5);
          }
        }));

        // In the air
        for (let k = 0; k < 3; k++) {
          const [show, dx, dy, load, kindRoll] = rolls(place(8, row, i * 3 + k), 5);
          const bird: Bird = { back: single ? lerpColor(ink, pale, night ? 0.3 : 0.06) : near(look, [226, 250, 200][Math.floor(kindRoll * 3)], night ? 0.5 : 0.3), belly: pale, throat: near(look, 12, 0.54), beak: near(look, 34, 0.68) };
          if (show < birds) pen.at(poleX(i) + bay * ([0.36, 0.64, 0.5][k] + (dx - 0.5) * 0.06), ground - [1.3, 1.62, 3.32][k] + (dy - 0.5) * 0.16, 0.8, (p) => flying(p, bird, dy < 0.5, load < 0.3 ? 1 : load < 0.5 ? 2 : 0), (dx - 0.5) * 0.7, load * 3 % 1 < 0.5);
        }

        const own = place(9, row, i);
        const people = forkRand(own);
        const [flip] = rolls(own, 1);
        const yard: Yard = {
          look, wood,
          skins: [skins[1], skins[wrap(i, skins.length)], skins[wrap(i + 2, skins.length)]],
          bird: { back: single ? ink : near(look, 226, night ? 0.5 : 0.3), belly: pale, throat: near(look, 12, 0.54), beak: near(look, 34, 0.68) },
          wear: (change = {}) => {
            const wear = wearOf(look, people, earth, look.brights.map((color) => toned(look, color, night ? 0.68 : 0.44)));
            return { ...wear, ...(wear.legs === 'bare' ? { legs: 'trousers' as const } : {}), ...change };
          },
        };
        pen.disc(withAlpha(ink, 0.14), poleX(i) + bay / 2 + 0.1, ground + 0.02, 0.6, 0.05);
        pen.at(poleX(i) + bay / 2, ground, 1, (p) => FOLK[folk[wrap(i + row * 2, FOLK.length)]](p, yard), 0, flip < 0.5);
      }
    }
    ctx.restore();
  },
};
