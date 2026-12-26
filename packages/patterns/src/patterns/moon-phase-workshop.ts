import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'moonSize', label: 'Moon Size', min: 0.8, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crew', label: 'Night Crew', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'nightSky', label: 'Night Sky', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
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

// ── The workshop in the clouds ─────────

interface Shop {
  look: Look;
  sky: string;
  /** Lit ground of the moon, its shade and its craters */
  moon: string;
  shade: string;
  crater: string;
  dark: string;
  cloth: string;
  clothFold: string;
  hem: string;
  wood: string;
  woodDark: string;
  rope: string;
  iron: string;
  gold: string;
  red: string;
  green: string;
  white: string;
  line: string;
  /** Strong colours, never empty */
  paints: string[];
}

/** Radius of the moon at its middle */
const R = 0.48;
const MIDDLE = -0.8;

const CRATERS: readonly (readonly [number, number, number])[] = [
  [0.34, -0.42, 0.17],
  [-0.28, -0.56, 0.1],
  [0.6, 0.14, 0.13],
  [0.08, 0.08, 0.2],
  [-0.48, -0.06, 0.15],
  [-0.14, 0.58, 0.15],
  [0.38, 0.6, 0.11],
  [-0.62, -0.42, 0.08],
  [0.8, -0.2, 0.08],
  [-0.56, 0.46, 0.1],
  [0.02, -0.24, 0.06],
  [-0.8, 0.14, 0.07],
  [0.68, 0.46, 0.06],
  [0.02, -0.82, 0.08],
];

/** Keeps a colour of the palette as it is, unless it is very dark or very pale */
function vivid(look: Look, color: string): string {
  const level = Math.log(lightness(color) / lightness(look.ink)) / Math.max(0.05, Math.log(lightness(look.pale) / lightness(look.ink)));
  return level < 0.42 ? toned(look, color, 0.44) : level > 0.76 ? toned(look, color, 0.7) : color;
}

type Trace = (c: Ctx) => void;

/** The lit part. `phase` counts eighths of the month: 0 is new, 2 the first quarter, 4 full, 6 the last quarter. */
const litPart = (phase: number, r = R): Trace => (c) => {
  const k = Math.cos((phase / 8) * TAU);
  const side = phase < 4 ? 1 : -1;
  c.arc(0, 0, r, -Math.PI / 2, Math.PI / 2, side < 0);
  // The edge of the light goes back up as half an ellipse
  const right = side * k > 0;
  c.ellipse(0, 0, Math.max(0.0001, Math.abs(k) * r), r, 0, Math.PI / 2, right ? -Math.PI / 2 : Math.PI * 1.5, right);
  c.closePath();
};

function moonFace(pen: Pen, shop: Shop, shape: Trace, rim = 0.018) {
  pen.form(shop.moon, shape, rim, shop.line);
  pen.clip(shape, () => {
    const { ctx } = pen;
    ctx.beginPath();
    ctx.arc(0, 0, R * 1.3, 0, TAU);
    ctx.arc(-R * 0.13, -R * 0.13, R * 0.98, 0, TAU, true);
    ctx.fillStyle = shop.shade;
    ctx.fill();
    for (const [x, y, r] of CRATERS) {
      pen.disc(shop.crater, x * R, y * R, r * R, r * R * 0.92);
      pen.disc(shop.shade, (x + r * 0.16) * R, (y + r * 0.18) * R, r * R * 0.74, r * R * 0.68);
    }
  });
}

/** A crater seen from the front, open and deep */
function hole(pen: Pen, shop: Shop, x: number, y: number, r: number, filled: number) {
  pen.ball(lerpColor(shop.moon, shop.look.pale, 0.5), x, y, r * 1.22, r * 1.1, 0, 0.012);
  pen.disc(shop.dark, x, y, r, r * 0.88);
  pen.clip((c) => c.ellipse(x, y, r, r * 0.88, 0, 0, TAU), () => {
    pen.form(shop.white, (c) => {
      c.moveTo(x - r, y + r * (1 - filled * 2));
      c.quadraticCurveTo(x, y + r * (0.7 - filled * 2), x + r, y + r * (1.25 - filled * 2));
      c.lineTo(x + r, y + r);
      c.lineTo(x - r, y + r);
      c.closePath();
    }, 0.008);
  });
}

/** The cloth over the dark part: hangs over the edge of the moon on its side */
function cover(pen: Pen, shop: Shop, phase: number) {
  const k = Math.cos((phase / 8) * TAU);
  const side = phase < 4 ? -1 : 1;
  const out = R * 1.05;
  const hem: Dot[] = Array.from({ length: 9 }, (_, i) => {
    const t = i / 8;
    return [side * mix(out * 1.05, R * 0.04, t), mix(R * 0.86, R * 1.14, t ** 0.8) + (i % 2 ? 0.03 : -0.012)];
  });
  const shape: Trace = (c) => {
    c.moveTo(0, -out);
    c.ellipse(0, 0, out, out, 0, -Math.PI / 2, side > 0 ? 0 : -Math.PI, side < 0);
    c.lineTo(...hem[0]);
    for (let i = 1; i < hem.length; i++) c.quadraticCurveTo(...between(hem[i - 1], hem[i], 0.5).map((v, axis) => v + (axis ? 0.02 : 0)) as [number, number], ...hem[i]);
    const right = -side * k > 0;
    c.ellipse(0, 0, Math.max(0.0001, Math.abs(k) * R), R * 1.04, 0, Math.PI / 2, right ? -Math.PI / 2 : Math.PI * 1.5, right);
    c.closePath();
  };
  pen.form(shop.cloth, shape, 0.018);
  pen.clip(shape, () => {
    for (const t of [0.22, 0.45, 0.68, 0.88]) pen.curve(shop.clothFold, 0.022, [[side * R * 0.04, -out], [side * out * t * 0.9, -R * 0.2], [side * out * t * 1.05, R * 0.6], [side * out * t * 1.06, R * 1.3]]);
    // A patch with stitches
    pen.at(side * R * (0.5 - k * 0.16), R * 0.24, 1, (p) => {
      p.box(shop.hem, -0.055, -0.05, 0.11, 0.1, 0.01, 0.008);
      for (const s of [-1, 1]) for (const v of [-0.03, 0, 0.03]) p.line(shop.rope, 0.008, [s * 0.045, v], [s * 0.068, v]);
    }, side * 0.24);
  });
  // The seam along the light
  pen.stroke(shop.hem, 0.026, (c) => c.ellipse(0, 0, Math.max(0.0001, Math.abs(k) * R), R * 1.03, 0, Math.PI / 2, -side * k > 0 ? -Math.PI / 2 : Math.PI * 1.5, -side * k > 0));
}

function shroud(pen: Pen, shop: Shop) {
  const out = R * 1.06;
  const shape: Trace = (c) => {
    c.arc(0, 0, out, Math.PI, 0);
    c.lineTo(out * 1.04, R * 0.8);
    for (let i = 0; i < 8; i++) {
      const [a, b] = [mix(out * 1.04, -out * 1.04, i / 8), mix(out * 1.04, -out * 1.04, (i + 1) / 8)];
      c.quadraticCurveTo((a + b) / 2, R * (i % 2 ? 0.78 : 1.06), b, R * 0.86);
    }
    c.closePath();
  };
  // Light leaks out below
  pen.disc(shop.moon, 0, 0, R, R);
  pen.stroke(shop.line, 0.012, (c) => c.arc(0, 0, R, 0, TAU));
  pen.form(shop.cloth, shape, 0.018);
  pen.clip(shape, () => {
    for (const t of [-0.9, -0.66, -0.38, -0.12, 0.16, 0.42, 0.7, 0.92]) pen.curve(shop.clothFold, 0.022, [[t * 0.12, -out], [t * out * 0.8, -R * 0.3], [t * out, R * 0.4], [t * out, R * 1.2]]);
    pen.at(-0.2, 0.02, 1, (p) => {
      p.box(shop.hem, -0.06, -0.055, 0.12, 0.11, 0.01, 0.008);
      for (const s of [-1, 1]) for (const v of [-0.035, 0, 0.035]) p.line(shop.rope, 0.008, [s * 0.05, v], [s * 0.074, v]);
    }, -0.2);
  });
  // Tied with a rope
  pen.curve(shop.line, 0.036, [[-out, 0.16], [0, 0.25], [out, 0.16]]);
  pen.curve(shop.rope, 0.022, [[-out, 0.16], [0, 0.25], [out, 0.16]]);
  for (const s of [-1, 1]) {
    pen.ball(shop.rope, 0.12 + s * 0.05, 0.235, 0.05, 0.026, s * -0.4, 0.012);
    rope(pen, shop, [0.12, 0.24], [0.12 + s * 0.05, 0.36]);
  }
  pen.ball(shop.rope, 0.12, 0.24, 0.022, 0.022, 0, 0.012);
}

// ── Tools of the night crew ─────────

function rope(pen: Pen, shop: Shop, ...points: Dot[]) {
  pen.curve(shop.line, 0.026, points);
  pen.curve(shop.rope, 0.014, points);
}

function pole(pen: Pen, shop: Shop, a: Dot, b: Dot, wide = 0.03) {
  pen.line(shop.line, wide + 0.02, a, b);
  pen.line(shop.wood, wide, a, b);
  // Knots of the cane
  const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const count = Math.floor(long / 0.2);
  const [nx, ny] = [(-(b[1] - a[1]) / long) * wide * 0.5, ((b[0] - a[0]) / long) * wide * 0.5];
  for (let i = 1; i <= count; i++) {
    const [x, y] = between(a, b, (i - 0.4) / (count + 0.2));
    pen.line(shop.woodDark, 0.01, [x - nx, y - ny], [x + nx, y + ny]);
  }
}

/** Rope around a crossing of two poles */
function lash(pen: Pen, shop: Shop, x: number, y: number) {
  pen.ball(shop.rope, x, y, 0.027, 0.027, 0, 0.012);
  for (const s of [-1, 1]) pen.line(shop.woodDark, 0.007, [x - 0.016, y - 0.012 * s], [x + 0.016, y + 0.012 * s]);
}

function board(pen: Pen, shop: Shop, x0: number, x1: number, y: number) {
  pen.box(shop.wood, x0, y, x1 - x0, 0.04, 0.008, 0.014);
  pen.line(shop.woodDark, 0.008, [x0 + 0.04, y + 0.02], [mix(x0, x1, 0.4), y + 0.02]);
  pen.line(shop.woodDark, 0.008, [mix(x0, x1, 0.55), y + 0.022], [x1 - 0.05, y + 0.022]);
}

function ladder(pen: Pen, shop: Shop, [x0, y0]: Dot, [x1, y1]: Dot, wide = 0.12) {
  const long = Math.hypot(x1 - x0, y1 - y0);
  const [nx, ny] = [(-(y1 - y0) / long) * wide * 0.5, ((x1 - x0) / long) * wide * 0.5];
  const count = Math.max(3, Math.round(long / 0.105));
  for (let i = 0; i < count; i++) {
    const [x, y] = between([x0, y0], [x1, y1], (i + 0.6) / (count + 0.1));
    pen.line(shop.line, 0.036, [x - nx, y - ny], [x + nx, y + ny]);
    pen.line(shop.wood, 0.02, [x - nx, y - ny], [x + nx, y + ny]);
  }
  for (const s of [-1, 1]) {
    pen.line(shop.line, 0.044, [x0 + nx * s, y0 + ny * s], [x1 + nx * s, y1 + ny * s]);
    pen.line(shop.wood, 0.026, [x0 + nx * s, y0 + ny * s], [x1 + nx * s, y1 + ny * s]);
  }
}

function pulley(pen: Pen, shop: Shop, x: number, y: number, r = 0.045) {
  pen.ball(shop.gold, x, y, r, r, 0, 0.014);
  pen.disc(shop.woodDark, x, y, r * 0.5);
  pen.disc(shop.white, x, y, r * 0.2);
}

function hook(pen: Pen, shop: Shop, x: number, y: number) {
  const trace: Trace = (c) => {
    c.moveTo(x, y - 0.03);
    c.lineTo(x, y + 0.02);
    c.arc(x - 0.028, y + 0.05, 0.036, -0.6, Math.PI * 0.95);
  };
  pen.stroke(shop.line, 0.036, trace);
  pen.stroke(shop.iron, 0.02, trace);
  pen.ball(shop.iron, x, y - 0.04, 0.02, 0.02, 0, 0.012);
}

function lantern(pen: Pen, shop: Shop, x: number, y: number, size = 1) {
  pen.at(x, y, size, (p) => {
    p.disc(withAlpha(shop.gold, 0.2), 0, 0.08, 0.17);
    p.disc(withAlpha(shop.gold, 0.26), 0, 0.08, 0.105);
    p.arc(shop.line, 0.012, 0, 0.02, 0.03, Math.PI, TAU);
    p.box(shop.gold, -0.036, 0.03, 0.072, 0.09, 0.012, 0.014);
    p.disc(shop.white, 0, 0.078, 0.014, 0.024);
    p.box(shop.iron, -0.044, 0.014, 0.088, 0.024, 0.008, 0.012);
    p.box(shop.iron, -0.044, 0.112, 0.088, 0.022, 0.008, 0.012);
  });
}

function bucket(pen: Pen, shop: Shop, x: number, y: number, color: string, size = 1, full = shop.white) {
  pen.at(x, y, size, (p) => {
    p.arc(shop.line, 0.012, 0, -0.1, 0.055, Math.PI, TAU);
    p.poly(color, [[-0.06, -0.1], [0.06, -0.1], [0.045, 0], [-0.045, 0]], 0.014);
    p.ball(full, 0, -0.1, 0.06, 0.016, 0, 0.012);
  });
}

function broom(pen: Pen, shop: Shop, long: number) {
  // Held at its middle, the brush points up
  pen.line(shop.line, 0.036, [0, long * 0.5], [0, -long * 0.5]);
  pen.line(shop.wood, 0.02, [0, long * 0.5], [0, -long * 0.5]);
  pen.form(shop.red, (c) => {
    c.moveTo(-0.03, -long * 0.5);
    c.lineTo(0.03, -long * 0.5);
    c.quadraticCurveTo(0.09, -long * 0.5 - 0.06, 0.085, -long * 0.5 - 0.12);
    c.lineTo(-0.085, -long * 0.5 - 0.12);
    c.quadraticCurveTo(-0.09, -long * 0.5 - 0.06, -0.03, -long * 0.5);
  }, 0.016);
}

function cup(pen: Pen, shop: Shop, color: string) {
  pen.arc(shop.line, 0.016, 0.034, -0.03, 0.018, -1.4, 1.4);
  pen.form(color, (c) => {
    c.moveTo(-0.036, -0.055);
    c.lineTo(0.036, -0.055);
    c.quadraticCurveTo(0.034, 0, 0, 0);
    c.quadraticCurveTo(-0.034, 0, -0.036, -0.055);
  }, 0.012);
}

function steam(pen: Pen, shop: Shop, x: number, y: number) {
  for (const s of [-1, 1]) pen.curve(withAlpha(shop.white, 0.8), 0.011, [[x + s * 0.016, y], [x + s * 0.016 + 0.014, y - 0.035], [x + s * 0.016 - 0.012, y - 0.07], [x + s * 0.016 + 0.006, y - 0.105]]);
}

/** Guard of the night, looks to us */
function owl(pen: Pen, shop: Shop, coat: string, kind: number) {
  const { look, gold, red, white, iron, line, wood } = shop;
  if (kind === 0) {
    pen.line(line, 0.05, [0.52, 0.02], [0.52, -1.16]);
    pen.line(wood, 0.03, [0.52, 0.02], [0.52, -1.16]);
    pen.poly(iron, [[0.45, -1.14], [0.52, -1.36], [0.59, -1.14]], 0.03);
    pen.poly(red, [[0.53, -1.08], [0.76, -1.0], [0.53, -0.9]], 0.02);
  }
  for (const s of [-1, 1]) pen.poly(coat, [[s * 0.1, -0.84], [s * 0.3, -1.04], [s * 0.34, -0.72]], 0.04);
  pen.form(coat, (c) => {
    c.moveTo(-0.34, -0.62);
    c.bezierCurveTo(-0.34, -0.98, 0.34, -0.98, 0.34, -0.62);
    c.bezierCurveTo(0.42, -0.2, 0.26, 0, 0, 0);
    c.bezierCurveTo(-0.26, 0, -0.42, -0.2, -0.34, -0.62);
  }, 0.045);
  pen.ball(light(look, coat, 0.45), 0, -0.24, 0.2, 0.22, 0, 0);
  for (const [x, y] of [[-0.08, -0.32], [0.08, -0.32], [0, -0.22], [-0.09, -0.14], [0.09, -0.14]]) pen.stroke(coat, 0.026, (c) => c.arc(x, y - 0.03, 0.04, 0.3, Math.PI - 0.3));
  for (const s of [-1, 1]) {
    pen.form(deep(look, coat, 0.25), (c) => c.ellipse(s * 0.33, -0.34, 0.1, 0.25, s * -0.24, 0, TAU), 0.03);
    pen.ball(gold, s * 0.145, -0.64, 0.135, 0.135, 0, 0.034);
    if (kind === 2) pen.arc(line, 0.034, s * 0.145, -0.66, 0.08, 0.2, Math.PI - 0.2);
    else {
      pen.disc(line, s * 0.13, -0.63, 0.066);
      pen.disc(white, s * 0.13 + 0.024, -0.655, 0.02);
    }
    pen.line(gold, 0.034, [s * 0.09, 0], [s * 0.15, 0.03]);
  }
  pen.poly(red, [[-0.045, -0.58], [0.045, -0.58], [0, -0.47]], 0.022);
  // The cap of a guard
  pen.box(red, -0.2, -0.96, 0.4, 0.13, [0.08, 0.08, 0, 0], 0.034);
  pen.box(iron, -0.25, -0.86, 0.5, 0.045, 0.02, 0.026);
  pen.disc(gold, 0, -0.91, 0.034);
}

// ── The crew ─────────

const POSES = {
  pull: { hip: [-0.1, -0.41], neck: [-0.25, -0.69], hands: [[0.14, -0.74], [0.02, -0.68]], feet: [[0.17, 0], [0.02, 0]], nod: 0.2 },
  haul: { hip: [-0.04, -0.45], neck: [-0.05, -0.77], hands: [[0.12, -1.02], [0.1, -0.86]], feet: [[0.1, 0], [-0.1, 0]], nod: -0.2 },
  reach: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.2, -1.03], [0.13, -1.06]], feet: [[-0.09, 0], [0.09, 0]], nod: -0.2 },
  scrub: { hip: [0, -0.46], neck: [0.05, -0.77], hands: [[0.3, -0.7], [0.28, -0.92]], feet: [[-0.1, 0], [0.09, 0]] },
  push: { hip: [-0.1, -0.42], neck: [0.08, -0.7], hands: [[0.31, -0.63], [0.33, -0.55]], feet: [[-0.3, -0.02], [-0.02, 0]], nod: -0.2 },
  crank: { hip: [-0.03, -0.45], neck: [0.05, -0.76], hands: [[0.27, -0.6], [0.31, -0.5]], feet: [[-0.16, 0], [0.1, 0]] },
  perch: { hip: [0, -0.06], neck: [-0.02, -0.38], hands: [[0.17, -0.26], [0.19, -0.33]], feet: [[0.18, 0.24], [0.26, 0.21]] },
  lamp: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.08, -0.47], [0.25, -0.88]], feet: [[-0.07, 0], [0.08, 0]], nod: -0.15 },
  climb: { hip: [-0.03, -0.42], neck: [0.02, -0.74], hands: [[0.17, -0.94], [0.17, -0.78]], feet: [[0.14, 0], [0.11, -0.13]], nod: -0.15 },
  shh: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[-0.1, -0.47], [0.13, -0.86]], feet: [[-0.07, 0], [0.08, 0]] },
  doze: { hip: [0, -0.07], neck: [-0.24, -0.28], hands: [[-0.02, -0.17], [0, -0.14]], feet: [[0.4, 0.02], [0.36, -0.08]], mood: 'sleep', nod: 0.25 },
  sit: { hip: [0, -0.28], neck: [-0.01, -0.6], hands: [[0.18, -0.48], [0.21, -0.55]], feet: [[0.2, 0], [0.26, 0]] },
} satisfies Record<string, Pose>;

interface Crewman {
  mirror?: boolean;
  mood?: Mood;
  held?: Extras['held'];
  size?: number;
}

interface Site {
  /** The boards are at y = 0, the middle is x = 0 */
  pen: Pen;
  shop: Shop;
  /** Somebody of the crew. A higher rank stays at home first. */
  person(rank: number, x: number, y: number, pose: keyof typeof POSES, more?: Crewman): void;
  owl(rank: number, x: number, y: number, kind: number, size?: number): void;
  /** Runs only if this rank is at work */
  with(rank: number, draw: () => void): void;
}

/** Two frames of cane beside the moon with a beam on top */
function gantry(pen: Pen, shop: Shop, half: number, top: number) {
  for (const s of [-1, 1]) {
    pole(pen, shop, [s * half, 0], [s * half, top]);
    pole(pen, shop, [s * (half + 0.13), 0], [s * half, top * 0.42], 0.022);
    lash(pen, shop, s * half, top * 0.42);
  }
  pole(pen, shop, [-half - 0.09, top], [half + 0.09, top], 0.034);
  for (const s of [-1, 1]) lash(pen, shop, s * half, top);
}

/** Holds a round moon from below */
function cradle(pen: Pen, shop: Shop) {
  for (const s of [-1, 1]) {
    pole(pen, shop, [s * 0.16, 0.0], [s * 0.36, MIDDLE + 0.34], 0.034);
    pole(pen, shop, [s * 0.4, 0.0], [s * 0.2, MIDDLE + 0.45], 0.028);
  }
  board(pen, shop, -0.36, 0.36, -0.15);
}

type Scene = (site: Site) => void;

/** For every phase of the month its works, in the true order */
const WORKS: readonly (readonly Scene[])[] = [
  [ // New moon: covered and tied
    ({ pen, shop, person, owl, with: at }) => {
      cradle(pen, shop);
      pen.at(0, MIDDLE, 1, (p) => shroud(p, shop));
      owl(0.6, 0.06, MIDDLE - R * 1.05, 2, 0.24);
      rope(pen, shop, [R, MIDDLE + 0.16], [0.6, -0.5], [0.66, -0.36]);
      person(0, 0.72, 0, 'pull', { mirror: true });
      at(0.45, () => rope(pen, shop, [-R, MIDDLE + 0.16], [-0.6, -0.5], [-0.66, -0.36]));
      person(0.45, -0.72, 0, 'pull');
    },
    ({ pen, shop, person, owl }) => {
      cradle(pen, shop);
      pen.at(0, MIDDLE, 1, (p) => shroud(p, shop));
      ladder(pen, shop, [0.68, 0], [0.42, -1.04]);
      person(0.35, 0.665, -0.36, 'climb', { mirror: true });
      person(0, -0.68, 0, 'lamp', { held: [null, (p) => p.at(0, 0, 1.9, (q) => lantern(q, shop, 0, 0))] });
      owl(0.7, 0.3, -0.0, 0, 0.24);
    },
  ],
  [ // Waxing crescent: hung on a hook, or somebody sits in it
    ({ pen, shop, person, owl }) => {
      pole(pen, shop, [-0.42, 0], [-0.42, -1.4], 0.04);
      pole(pen, shop, [-0.42, -1.36], [0.34, -1.36], 0.036);
      pole(pen, shop, [-0.42, -1.02], [-0.12, -1.36], 0.026);
      lash(pen, shop, -0.42, -1.36);
      rope(pen, shop, [-0.36, -0.36], [-0.36, -1.34], [0.02, -1.4], [0.06, -1.3], [0.06, -1.22]);
      pulley(pen, shop, 0.02, -1.36);
      pulley(pen, shop, -0.4, -1.36);
      pen.at(0.0, MIDDLE + 0.12, 1, (p) => moonFace(p, shop, litPart(1)), 0.1);
      hook(pen, shop, 0.07, -1.18);
      // The winch
      pen.box(shop.woodDark, -0.46, -0.36, 0.2, 0.36, 0.02, 0.016);
      pen.ball(shop.rope, -0.36, -0.3, 0.09, 0.09, 0, 0.016);
      pen.ball(shop.iron, -0.36, -0.3, 0.04, 0.04, 0, 0.012);
      pen.line(shop.line, 0.034, [-0.36, -0.3], [-0.47, -0.25]);
      pen.line(shop.red, 0.018, [-0.36, -0.3], [-0.47, -0.25]);
      person(0, -0.64, 0, 'crank', { });
      ladder(pen, shop, [0.68, 0], [0.5, -0.72]);
      person(0.4, 0.68, -0.18, 'scrub', { mirror: true });
      owl(0.72, 0.12, 0, 1, 0.24);
    },
    ({ pen, shop, person, owl }) => {
      gantry(pen, shop, 0.56, -1.42);
      rope(pen, shop, [0.04, -1.4], [0.04, -1.22]);
      rope(pen, shop, [0.36, -1.4], [0.36, MIDDLE - 0.3]);
      pulley(pen, shop, 0.04, -1.42);
      pulley(pen, shop, 0.36, -1.42);
      pen.at(0, MIDDLE + 0.1, 1, (p) => moonFace(p, shop, litPart(1)));
      hook(pen, shop, 0.04, -1.2);
      person(0, 0.08, MIDDLE + 0.5, 'perch', { mirror: true, held: [null, (p) => p.at(0, 0, 1.7, (q) => cup(q, shop, shop.red))] });
      person(0.5, -0.3, 0, 'lamp', { held: [null, (p) => p.at(0, 0, 1.9, (q) => lantern(q, shop, 0, 0))] });
      owl(0.65, 0.34, 0, 0, 0.24);
    },
  ],
  [ // First quarter: rolls on a cart, or its flat side is planed
    ({ pen, shop, person, owl }) => {
      pen.box(shop.wood, -0.3, -0.24, 0.86, 0.07, 0.015, 0.018);
      for (const x of [-0.18, 0.42]) {
        pen.ball(shop.red, x, -0.11, 0.11, 0.11, 0, 0.02);
        for (let i = 0; i < 4; i++) pen.line(shop.white, 0.012, polar(0.09, i * 0.785, x, -0.11), polar(-0.09, i * 0.785, x, -0.11));
        pen.ball(shop.gold, x, -0.11, 0.03, 0.03, 0, 0.012);
      }
      pen.at(-0.1, -0.24 - R, 1, (p) => moonFace(p, shop, litPart(2)));
      for (const s of [-1, 1]) pen.poly(shop.woodDark, [[s * 0.2 - 0.01, -0.24], [s * 0.2 + 0.1, -0.24], [s * 0.2 + (s > 0 ? 0.1 : 0.0), -0.32]], 0.014);
      rope(pen, shop, [0.56, -0.2], [0.66, -0.3], [0.73, -0.34]);
      person(0, -0.44, 0, 'push');
      person(0.5, 0.86, 0, 'pull', { mirror: true, size: 0.92 });
      owl(0.6, -0.02, -0.24 - 2 * R, 1, 0.26);
    },
    ({ pen, shop, person, owl }) => {
      pole(pen, shop, [0.02, 0], [0.02, -0.34], 0.034);
      pole(pen, shop, [0.36, 0], [0.24, -0.4], 0.034);
      pole(pen, shop, [0.2, 0], [0.36, -0.44], 0.026);
      board(pen, shop, -0.06, 0.42, -0.14);
      pen.at(0, MIDDLE, 1, (p) => moonFace(p, shop, litPart(2)));
      // A platform beside the flat side
      pole(pen, shop, [-0.66, 0], [-0.66, -0.78], 0.028);
      pole(pen, shop, [-0.12, 0], [-0.12, -0.42], 0.028);
      pole(pen, shop, [-0.64, -0.02], [-0.14, -0.38], 0.02);
      board(pen, shop, -0.74, -0.05, -0.42);
      // Curls of moon
      for (const [x, y] of [[-0.2, -0.46], [-0.34, -0.45], [-0.5, -0.46], [-0.06, -0.03], [-0.26, -0.03], [0.5, -0.04]]) {
        const curl = Array.from({ length: 15 }, (_, i) => polar(0.008 + i * 0.0026, x * 9 + i * 0.7, x, y - 0.018));
        pen.curve(shop.line, 0.024, curl);
        pen.curve(shop.moon, 0.012, curl);
      }
      person(0, -0.27, -0.42, 'scrub', { held: [null, (p) => {
        p.box(shop.wood, -0.07, -0.13, 0.09, 0.26, 0.02, 0.026);
        p.box(shop.iron, 0.0, -0.05, 0.045, 0.09, 0.01, 0.02);
      }] });
      person(0.45, 0.62, 0, 'lamp', { mirror: true, held: [null, (p) => p.at(0, 0, 1.9, (q) => lantern(q, shop, 0, 0))] });
      owl(0.7, -0.5, 0, 0, 0.24);
    },
  ],
  [ // Waxing gibbous: the cloth comes off
    ({ pen, shop, person, owl, with: at }) => {
      cradle(pen, shop);
      pen.at(0, MIDDLE, 1, (p) => {
        moonFace(p, shop, (c) => c.arc(0, 0, R, 0, TAU));
        cover(p, shop, 3);
      });
      rope(pen, shop, [-R * 1.08, MIDDLE + R * 0.84], [-0.6, -0.36], [-0.72, -0.34]);
      person(0, -0.68, 0, 'pull', { mirror: true });
      at(0.4, () => rope(pen, shop, [-R * 0.9, MIDDLE - R * 0.4], [-0.62, -0.96], [-0.7, -0.5], [-0.8, -0.4]));
      ladder(pen, shop, [0.7, 0], [0.44, -0.9]);
      person(0.45, 0.69, -0.28, 'scrub', { mirror: true, held: [null, (p) => p.ball(shop.red, 0.02, 0, 0.07, 0.05, 0.5, 0.024)] });
      owl(0.65, 0.12, MIDDLE - R, 1, 0.24);
    },
    ({ pen, shop, person, owl }) => {
      gantry(pen, shop, 0.62, -1.44);
      for (const x of [-0.26, 0.26]) rope(pen, shop, [x, -1.42], [x * 0.9, MIDDLE - 0.38]);
      pen.at(0, MIDDLE, 1, (p) => {
        moonFace(p, shop, (c) => c.arc(0, 0, R, 0, TAU));
        cover(p, shop, 3);
      });
      rope(pen, shop, [-R * 0.55, MIDDLE - R * 0.5], [-0.5, -1.4], [-0.56, -1.0], [-0.52, -0.52]);
      pulley(pen, shop, -0.48, -1.44);
      person(0, -0.6, 0, 'haul');
      person(0.4, 0.4, 0, 'reach', { mirror: true, held: [null, (p) => p.at(0, -0.04, 1, (q) => broom(q, shop, 0.42), -0.3)] });
      bucket(pen, shop, 0.62, 0, shop.red, 1.1);
      owl(0.7, -0.2, 0, 0, 0.24);
    },
  ],
  [ // Full: polished
    ({ pen, shop, person, owl, with: at }) => {
      gantry(pen, shop, 0.64, -1.46);
      cradle(pen, shop);
      pen.at(0, MIDDLE, 1, (p) => moonFace(p, shop, (c) => c.arc(0, 0, R, 0, TAU)));
      // Seats on ropes
      const seat = (x: number, y: number) => {
        for (const s of [-1, 1]) rope(pen, shop, [x + s * 0.01, -1.44], [x + s * 0.075, y]);
        pulley(pen, shop, x, -1.46, 0.036);
      };
      seat(-0.4, -0.78);
      pen.box(shop.wood, -0.49, -0.78, 0.18, 0.03, 0.008, 0.014);
      person(0, -0.41, -0.76, 'perch', { held: [null, (p) => p.ball(shop.red, 0.03, 0, 0.075, 0.055, 0.3, 0.024)] });
      at(0.35, () => {
        seat(0.42, -0.98);
        pen.box(shop.wood, 0.33, -0.98, 0.18, 0.03, 0.008, 0.014);
      });
      person(0.35, 0.43, -0.96, 'perch', { mirror: true, held: [null, (p) => p.ball(shop.green, 0.03, 0, 0.075, 0.055, 0.3, 0.024)] });
      person(0.55, 0.5, 0, 'reach', { mirror: true, held: [null, (p) => p.at(0, -0.04, 1, (q) => broom(q, shop, 0.44), -0.36)] });
      bucket(pen, shop, 0.2, 0, shop.red, 1.1);
      owl(0.7, -0.52, 0, 0, 0.26);
    },
    ({ pen, shop, person, owl }) => {
      cradle(pen, shop);
      ladder(pen, shop, [-0.72, 0], [-0.34, -1.12]);
      pen.at(0, MIDDLE, 1, (p) => moonFace(p, shop, (c) => c.arc(0, 0, R, 0, TAU)));
      person(0, 0.06, MIDDLE - R + 0.015, 'shh', { mirror: true, size: 0.86, held: [null, (p) => p.at(0.1, 0.42, 1, (q) => broom(q, shop, 0.66), Math.PI - 0.35)] });
      person(0.4, -0.66, -0.3, 'scrub', { held: [null, (p) => p.ball(shop.red, 0.03, 0, 0.075, 0.055, 0.3, 0.024)] });
      person(0.6, 0.62, 0, 'scrub', { mirror: true, held: [null, (p) => p.ball(shop.green, 0.03, 0, 0.075, 0.055, 0.3, 0.024)] });
      bucket(pen, shop, 0.46, 0, shop.red, 1.1);
      owl(0.7, -0.46, 0, 1, 0.24);
    },
  ],
  [ // Waning gibbous: a crater gets a patch
    ({ pen, shop, person, owl }) => {
      cradle(pen, shop);
      pen.at(0, MIDDLE, 1, (p) => {
        moonFace(p, shop, (c) => c.arc(0, 0, R, 0, TAU));
        cover(p, shop, 5);
        hole(p, shop, -0.17, -0.05, 0.13, 0.45);
      });
      pole(pen, shop, [-0.74, 0], [-0.74, -0.66], 0.028);
      pole(pen, shop, [-0.34, 0], [-0.34, -0.42], 0.028);
      pole(pen, shop, [-0.72, -0.02], [-0.36, -0.38], 0.02);
      board(pen, shop, -0.8, -0.27, -0.42);
      person(0, -0.5, -0.42, 'scrub', { held: [null, (p) => {
        p.line(shop.line, 0.05, [0, 0], [0.05, -0.02]);
        p.poly(shop.iron, [[0.05, -0.06], [0.19, -0.03], [0.06, 0.04]], 0.026);
      }] });
      bucket(pen, shop, -0.7, -0.42, shop.red, 0.9);
      person(0.42, 0.68, 0, 'pull', { mirror: true });
      rope(pen, shop, [R * 1.08, MIDDLE + R * 0.84], [0.55, -0.36], [0.62, -0.35]);
      owl(0.7, -0.52, 0, 2, 0.24);
    },
    ({ pen, shop, person, owl, with: at }) => {
      gantry(pen, shop, 0.64, -1.46);
      cradle(pen, shop);
      pen.at(0, MIDDLE, 1, (p) => {
        moonFace(p, shop, (c) => c.arc(0, 0, R, 0, TAU));
        cover(p, shop, 5);
        hole(p, shop, -0.12, 0.05, 0.12, 0.3);
      });
      ladder(pen, shop, [-0.5, 0], [-0.24, -0.94]);
      person(0, -0.44, -0.33, 'scrub', { held: [null, (p) => {
        p.line(shop.line, 0.05, [0, 0], [0.05, -0.02]);
        p.poly(shop.iron, [[0.05, -0.06], [0.19, -0.03], [0.06, 0.04]], 0.026);
      }] });
      at(0.4, () => {
        rope(pen, shop, [0.52, -0.42], [0.52, -1.44], [0.46, -1.46], [0.42, -0.98]);
        bucket(pen, shop, 0.42, -0.8, shop.red, 1.1);
      });
      pulley(pen, shop, 0.47, -1.46);
      person(0.4, 0.62, 0, 'haul', { mirror: true });
      owl(0.7, 0.18, 0, 0, 0.24);
    },
  ],
  [ // Last quarter: tea on the scaffold
    ({ pen, shop, person, owl }) => {
      pole(pen, shop, [-0.36, 0], [-0.24, -0.4], 0.034);
      pole(pen, shop, [-0.2, 0], [-0.36, -0.44], 0.026);
      pen.at(-0.02, MIDDLE, 1, (p) => moonFace(p, shop, litPart(6)));
      for (const x of [0.02, 0.66]) pole(pen, shop, [x, 0], [x, -1.4], 0.03);
      pole(pen, shop, [0.04, -0.04], [0.64, -0.42], 0.022);
      pole(pen, shop, [-0.04, -1.34], [0.72, -1.34], 0.028);
      for (const x of [0.02, 0.66]) {
        lash(pen, shop, x, -1.34);
        lash(pen, shop, x, -0.45);
      }
      lantern(pen, shop, 0.34, -1.3, 1.2);
      board(pen, shop, -0.1, 0.76, -0.5);
      person(0, 0.14, -0.5, 'perch', { held: [null, (p) => p.at(0, 0.02, 1.8, (q) => cup(q, shop, shop.red))], size: 1 });
      person(0.3, 0.6, -0.5, 'perch', { mirror: true, held: [null, (p) => p.at(0, 0.02, 1.8, (q) => cup(q, shop, shop.white))] });
      // The pot
      pen.at(0.375, -0.5, 1, (p) => {
        p.arc(shop.line, 0.018, -0.05, -0.05, 0.03, 1.4, 4.9);
        p.limb(shop.green, [[0.03, -0.045], [0.07, -0.06], [0.085, -0.095]], [0.016, 0.012, 0.009], 0.014);
        p.ball(shop.green, 0, -0.05, 0.052, 0.048, 0, 0.014);
        p.disc(shop.gold, 0, -0.105, 0.014);
        steam(p, shop, 0.09, -0.12);
      });
      owl(0.55, 0.4, 0, 1, 0.24);
      owl(0.75, -0.2, MIDDLE - R * 0.92, 2, 0.24);
    },
    ({ pen, shop, person, owl }) => {
      pen.box(shop.wood, -0.62, -0.24, 0.8, 0.07, 0.015, 0.018);
      for (const x of [-0.48, 0.04]) {
        pen.ball(shop.green, x, -0.11, 0.11, 0.11, 0, 0.02);
        for (let i = 0; i < 4; i++) pen.line(shop.white, 0.012, polar(0.09, i * 0.785, x, -0.11), polar(-0.09, i * 0.785, x, -0.11));
        pen.ball(shop.gold, x, -0.11, 0.03, 0.03, 0, 0.012);
      }
      pen.at(0, -0.24 - R, 1, (p) => moonFace(p, shop, litPart(6)));
      pen.poly(shop.woodDark, [[-0.4, -0.24], [-0.5, -0.24], [-0.46, -0.34]], 0.014);
      // A table of boxes
      pen.box(shop.woodDark, 0.34, -0.24, 0.26, 0.24, 0.012, 0.016);
      pen.line(shop.wood, 0.02, [0.36, -0.12], [0.58, -0.12]);
      for (const x of [0.2, 0.74]) pen.box(shop.red, x - 0.07, -0.14, 0.14, 0.14, 0.03, 0.016);
      person(0, 0.19, 0, 'sit', { held: [null, (p) => p.at(0, 0.02, 1.8, (q) => cup(q, shop, shop.gold))] });
      person(0.4, 0.75, 0, 'sit', { mirror: true, held: [null, (p) => p.at(0, 0.02, 1.8, (q) => cup(q, shop, shop.white))] });
      pen.at(0.47, -0.24, 1, (p) => {
        p.ball(shop.gold, 0, -0.05, 0.052, 0.048, 0, 0.014);
        p.limb(shop.gold, [[0.03, -0.045], [0.07, -0.06], [0.085, -0.095]], [0.016, 0.012, 0.009], 0.014);
        p.disc(shop.red, 0, -0.105, 0.014);
        steam(p, shop, 0.09, -0.12);
      });
      owl(0.6, -0.2, -0.24 - R * 1.92, 0, 0.26);
    },
  ],
  [ // Waning crescent: a bed for a nap, or goes into its box
    ({ pen, shop, person, owl }) => {
      gantry(pen, shop, 0.58, -1.42);
      rope(pen, shop, [-0.04, -1.4], [-0.04, -1.22]);
      rope(pen, shop, [-0.4, -1.4], [-0.38, MIDDLE - 0.2]);
      pulley(pen, shop, -0.04, -1.42);
      pulley(pen, shop, -0.4, -1.42);
      pen.at(0, MIDDLE + 0.1, 1, (p) => moonFace(p, shop, litPart(7)));
      pen.at(-0.04, 0, 1, (p) => hook(p, shop, 0, -1.2), 0, true);
      person(0, -0.08, MIDDLE + 0.49, 'doze');
      person(0.45, 0.42, 0, 'shh', { mirror: true });
      owl(0.65, -0.34, 0, 2, 0.24);
    },
    ({ pen, shop, person, owl }) => {
      pole(pen, shop, [0.46, 0], [0.46, -1.42], 0.04);
      pole(pen, shop, [0.46, -1.38], [-0.32, -1.38], 0.036);
      pole(pen, shop, [0.46, -1.04], [0.16, -1.38], 0.026);
      lash(pen, shop, 0.46, -1.38);
      rope(pen, shop, [0.4, -0.5], [0.42, -1.36], [0.0, -1.42], [-0.05, -1.3], [-0.05, -1.2]);
      pulley(pen, shop, 0, -1.38);
      pulley(pen, shop, 0.44, -1.38);
      pen.at(0.0, MIDDLE + 0.16, 1, (p) => moonFace(p, shop, litPart(7)), -0.08);
      pen.at(-0.05, 0, 1, (p) => hook(p, shop, 0, -1.15), 0, true);
      // Straw in the box
      for (let i = 0; i < 16; i++) pen.line(i % 2 ? shop.gold : shop.rope, 0.016, [-0.44 + i * 0.037, -0.22], [-0.47 + i * 0.041 + (i % 3) * 0.02, -0.31 - (i % 4) * 0.018]);
      pen.box(shop.wood, -0.52, -0.26, 0.68, 0.26, 0.012, 0.018);
      for (const y of [-0.17, -0.09]) pen.line(shop.woodDark, 0.012, [-0.51, y], [0.15, y]);
      for (const x of [-0.46, 0.1]) pen.line(shop.woodDark, 0.034, [x, -0.24], [x, -0.02]);
      person(0, 0.62, 0, 'haul', { mirror: true });
      person(0.45, -0.68, 0, 'scrub');
      owl(0.7, 0.3, 0, 1, 0.24);
    },
  ],
];

// scheme-mode: semantic — bg tints the night sky, foregrounds for moonlight, wood, cloth and the crew
export const moonPhaseWorkshop: PatternGenerator = {
  name: 'moon-phase-workshop',
  displayName: 'Moon Phase Workshop',
  description:
    'A night crew makes the phases of the moon high up in the clouds: they tie a dark cloth over it, polish the full one, roll a half moon on a cart, patch a crater, hang the thin one on a hook and have tea on the scaffold, with owls as guards.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const moonSize = getParam(options, paramDefs, 'moonSize');
    const crew = getParam(options, paramDefs, 'crew');
    const nightSky = getParam(options, paramDefs, 'nightSky');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33, 92);
    const [slideX, slideY, , rowShift, firstPhase, workShift] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);
    const dustAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.62, 1.84];
    const paints = single ? [look.brights[1], look.brights[0], look.brights[2]] : look.brights.map((color) => vivid(look, color));
    const tone = (level: number) => toned(look, look.brights[0], level);
    const wash = (hue: number, level: number, plain: number) => (single ? tone(plain) : near(look, hue, level));
    const blue = (level: number) => (single ? tone(level) : near(look, 228, level));
    const sky = night ? lerpColor(bg, blue(0.24), 0.62) : blue(single ? 0.4 : 0.34);
    const gold = wash(46, 0.74, 0.76);
    const moon = lerpColor(pale, gold, 0.2);
    const shop: Shop = {
      look,
      sky,
      moon,
      shade: lerpColor(pale, gold, 0.55),
      crater: lerpColor(lerpColor(pale, gold, 0.62), ink, 0.14),
      dark: lerpColor(sky, ink, 0.5),
      cloth: ink,
      clothFold: ink,
      hem: wash(330, 0.5, 0.56),
      wood: wash(30, 0.6, 0.62),
      woodDark: wash(24, 0.36, 0.34),
      rope: lerpColor(pale, gold, 0.42),
      iron: lerpColor(ink, pale, 0.68),
      gold,
      red: wash(6, 0.52, 0.5),
      green: wash(150, 0.54, 0.6),
      white: lerpColor(pale, gold, 0.06),
      line: lerpColor(ink, night ? bg : sky, 0.12),
      paints,
    };

    const cloths = single ? [tone(night ? 0.34 : 0.24)] : [275, 350, 165].map((hue) => near(look, hue, night ? 0.42 : 0.25));

    pen.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const offY = (slideY - 0.5) * down * 0.6 + 0.62;
    const turn = 3 + Math.floor(rowShift * 13);
    const [top, end] = [Math.floor((-halfY - offY - 0.6) / down), Math.ceil((halfY - offY + 1.6) / down)];
    interface Station {
      x: number;
      y: number;
      phase: number;
      row: number;
      col: number;
      luck: number[];
    }
    const stations: Station[] = [];
    for (let row = top; row <= end; row++) {
      const offX = (slideX + row * 0.5) * across;
      for (let col = Math.floor((-halfX - offX - 1) / across); col <= Math.ceil((halfX - offX + 1) / across); col++) {
        const luck = rolls(placeAt(row, col), 8);
        stations.push({ x: offX + col * across, y: offY + row * down + (luck[0] - 0.5) * 0.12, phase: wrap(col + Math.floor(firstPhase * 8) + row * turn, 8), row, col, luck });
      }
    }

    // Dust of the night, kept away from the thin moons
    for (const { x, y, phase, row, col } of stations) {
      const spots = dustAt(row, col);
      for (let i = 0; i < 28; i++) {
        const [a, b, size, shown] = rolls(spots, 4);
        if (phase === 1 || phase === 7 || phase === 0 || shown > nightSky) continue;
        const [dx, dy] = [(a - 0.5) * across * 0.9, mix(-1.62, -0.2, b)];
        pen.disc(withAlpha(shop.white, 0.45 + size * 0.5), x + dx, y + dy, 0.008 + size * size * 0.018);
      }
    }
    // Veils of cloud high up
    for (const { x, y, luck } of stations) {
      if (luck[1] > nightSky) continue;
      const [cx, cy] = [x + across * 0.5 + (luck[2] - 0.5) * 0.3, y - 1.3 + luck[3] * 0.2];
      pen.form(withAlpha(lerpColor(sky, pale, 0.5), 0.34), (c) => {
        for (const [dx, dy, w, h] of [[0, 0, 0.34, 0.05], [-0.14, 0.05, 0.3, 0.04], [0.18, 0.06, 0.26, 0.036], [0.04, -0.045, 0.18, 0.04]]) {
          c.moveTo(cx + dx + w, cy + dy);
          c.ellipse(cx + dx, cy + dy, w, h, 0, 0, TAU);
        }
      }, 0);
    }
    // Light around the moons
    for (const { x, y, phase } of stations) {
      const lit = (1 - Math.cos((phase / 8) * TAU)) / 2;
      const my = y + MIDDLE * moonSize;
      for (const [r, a] of [[1.86, 0.09], [1.5, 0.12], [1.2, 0.16]]) pen.disc(withAlpha(shop.moon, a * (0.4 + lit * 0.6) * (night ? 0.9 : 1.15)), x, my, R * r * moonSize);
    }

    for (let row = top; row <= end; row++) {
      const line = stations.filter((station) => station.row === row);
      const { ctx: c } = pen;
      // A bank of clouds carries the row
      const y = offY + row * down;
      for (const [layer, [lift, tint, solid]] of ([[-0.07, night ? 0.2 : 0.26, 0.5], [0.06, night ? 0.36 : 0.5, 1]] as const).entries()) {
        const cloud = lerpColor(sky, pale, tint);
        const fade = c.createLinearGradient(0, y - 0.12, 0, y + 0.5);
        fade.addColorStop(0, cloud);
        fade.addColorStop(0.45, withAlpha(cloud, 0.72 * solid));
        fade.addColorStop(1, withAlpha(cloud, 0));
        pen.form(fade, (t) => {
          for (const { x, luck } of line) {
            t.moveTo(x - across / 2 - 0.02, y + 0.5);
            t.lineTo(x - across / 2 - 0.02, y + 0.12 + lift);
            // Puffs of different width, side by side
            const cuts = [0, 0.16 + luck[4] * 0.1, 0.4 + luck[5] * 0.08, 0.6 + luck[6] * 0.08, 0.82 + luck[7] * 0.06, 1].map((v) => (layer ? v : 1 - v)).sort((m, n) => m - n);
            for (let i = 0; i < 5; i++) {
              const [m, n] = [x + (cuts[i] - 0.5) * across, x + (cuts[i + 1] - 0.5) * across];
              t.ellipse((m + n) / 2, y + 0.12 + lift, (n - m) / 2 + 0.012, (n - m) * 0.52, 0, Math.PI, TAU);
            }
            t.lineTo(x + across / 2 + 0.02, y + 0.5);
            t.closePath();
          }
        }, 0);
      }
      // Ladders of rope to the next row
      for (const { x, y: at, luck, col } of line) {
        if (luck[5] > 0.36) continue;
        const lx = x + across * 0.5;
        const own = guestAt(row, col, 9);
        for (const s of [-1, 1]) rope(pen, shop, [lx + s * 0.055, at - down], [lx + s * 0.05, at - 0.9], [lx + s * 0.055, at + 0.06]);
        for (let i = 0; i < 17; i++) {
          pen.line(shop.line, 0.03, [lx - 0.06, at - down + 0.1 + i * 0.105], [lx + 0.06, at - down + 0.1 + i * 0.105]);
          pen.line(shop.wood, 0.016, [lx - 0.06, at - down + 0.1 + i * 0.105], [lx + 0.06, at - down + 0.1 + i * 0.105]);
        }
        const wear = wearOf(look, own, sky, paints);
        wear.hat = 'bobble';
        if (luck[6] < crew) pen.at(lx - 0.04, at - 0.5 - luck[7] * 0.4, 0.46, (p) => drawPerson(p, wear, POSES.climb), 0, false, 0.024);
      }
      for (const { x, y: at, luck, col, phase } of line) {
        const works = WORKS[phase];
        const cover = cloths[wrap(row + Math.floor(luck[3] * 2), cloths.length)];
        const own = { ...shop, cloth: cover, clothFold: lerpColor(cover, ink, 0.32) };
        const work = works[wrap(Math.floor(col / 8) + row + Math.floor(luck[2] + workShift * 3), works.length)];
        board(pen, shop, x - across * 0.45, x + across * 0.45, at);
        for (const dx of [-0.6, -0.2, 0.2, 0.6]) pen.line(shop.woodDark, 0.012, [x + dx, at + 0.004], [x + dx, at + 0.036]);
        pen.at(x, at, moonSize, (p) => {
          let count = 0;
          work({
            pen: p,
            shop: own,
            with: (rank, draw) => {
              if (rank <= crew) draw();
            },
            person(rank, px, py, pose, { mirror = false, mood, held, size = 1 } = {}) {
              const guest = guestAt(row, col, count++);
              const wear = wearOf(look, guest, sky, paints);
              const [hatRoll, moodRoll] = rolls(guest, 2);
              if (rank > crew) return;
              wear.hat = hatRoll < 0.42 ? 'bobble' : hatRoll < 0.72 ? 'helmet' : hatRoll < 0.86 ? 'scarf' : 'none';
              const plan: Pose = POSES[pose];
              p.at(px, py, 0.5 * size * moonSize ** -0.5, (q) => drawPerson(q, wear, { ...plan, mood: mood ?? plan.mood ?? (moodRoll < 0.4 ? 'smile' : moodRoll < 0.7 ? 'laugh' : 'puff') }, { held }), 0, mirror, 0.024);
            },
            owl(rank, px, py, kind, size = 0.24) {
              if (rank > crew) return;
              p.at(px, py, size, (q) => owl(q, shop, distinct(sky, [paints[wrap(row + col, paints.length)], shop.wood], 90), kind));
            },
          });
          // The light falls on everybody
          const lit = (1 - Math.cos((phase / 8) * TAU)) / 2;
          const glow = p.ctx.createRadialGradient(0, MIDDLE, R, 0, MIDDLE, R * 2);
          glow.addColorStop(0, withAlpha(shop.moon, 0));
          glow.addColorStop(0.3, withAlpha(shop.moon, 0.08 + 0.18 * lit));
          glow.addColorStop(1, withAlpha(shop.moon, 0));
          p.form(glow, (t) => {
            t.arc(0, MIDDLE, R * 2, 0, TAU);
            t.arc(0, MIDDLE, R, 0, TAU, true);
          }, 0);
        });
      }
    }
    ctx.restore();
  },
};
