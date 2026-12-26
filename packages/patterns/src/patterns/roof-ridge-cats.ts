import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'roofSize', label: 'Roof Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cats', label: 'Cats', min: 0.25, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'night', label: 'Night', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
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

/** The palette's strong colours, none of them too dark or too pale for a painted thing */
function paintsOf(look: Look, low = 0.36, high = 0.74): string[] {
  const { ink, pale, brights, single } = look;
  if (single) return [0.36, 0.66, 0.5].map((level) => toned(look, brights[0], level));
  const span = Math.log(lightness(pale) / lightness(ink)) + 0.001;
  return brights.map((color) => toned(look, color, Math.max(low, Math.min(high, Math.log(lightness(color) / lightness(ink)) / span))));
}

interface Coat {
  fur: string;
  second: string;
  /** 0 plain, 1 tabby, 2 patches, 3 white bib and paws, 4 dark points, 5 spots */
  mark: number;
  eye: string;
  dark: string;
  nose: string;
}
type CatMood = 'look' | 'shut' | 'sing' | 'side';

function catHead(pen: Pen, { fur, second, mark, eye, dark, nose }: Coat, x: number, y: number, mood: CatMood, turn = 0, size = 0.24) {
  const { look } = pen;
  pen.at(x, y, size, (h) => {
    const ears: readonly Dot[] = [[-0.98, -0.1], [-0.92, -1.4], [-0.22, -0.86], [0.22, -0.86], [0.92, -1.4], [0.98, -0.1]];
    h.poly(mark === 4 ? second : fur, ears);
    for (const s of [-1, 1]) h.facet(lerpColor(nose, fur, 0.35), [s * 0.8, -1.08], [s * 0.78, -0.62], [s * 0.42, -0.82]);
    h.ball(fur, 0, 0, 1.04, 0.88);
    h.facet(fur, [-0.84, -0.3], [-0.5, -0.86], [0.5, -0.86], [0.84, -0.3]);
    h.clip((c) => c.ellipse(0, 0, 1, 0.84, 0, 0, TAU), () => {
      if (mark === 1) for (const [px, w] of [[-0.3, 0.12], [0, 0.15], [0.3, 0.12]]) h.line(second, w, [px, -0.95], [px * 0.7, -0.45]);
      if (mark === 2) h.disc(second, 0.62, -0.42, 0.62, 0.56);
      if (mark === 3) h.facet(second, [0, -0.5], [0.5, 0.3], [0.7, 1], [-0.7, 1], [-0.5, 0.3]);
      if (mark === 4) h.disc(second, 0, 0.3, 0.62, 0.62);
      if (mark === 5) for (const [px, py] of [[-0.5, -0.5], [0.1, -0.62], [0.55, -0.42]]) h.disc(second, px, py, 0.13);
    });
    if (mood === 'shut' || mood === 'sing') for (const s of [-1, 1]) h.arc(distinct(fur, [dark, look.pale], 70), 0.12, s * 0.44, mood === 'sing' ? 0.02 : -0.1, 0.21, mood === 'sing' ? Math.PI + 0.2 : 0.2, mood === 'sing' ? TAU - 0.2 : Math.PI - 0.2);
    else for (const s of [-1, 1]) {
      h.ball(eye, s * 0.44, -0.06, 0.25, 0.27, 0, 0.09);
      h.disc(dark, s * 0.44 + (mood === 'side' ? 0.1 : 0), -0.05, 0.09, 0.21);
    }
    h.facet(nose, [-0.14, 0.24], [0.14, 0.24], [0, 0.4]);
    const mouth = distinct(mark === 3 || mark === 4 ? second : fur, [dark, look.pale], 70);
    if (mood === 'sing') h.ball(dark, 0, 0.6, 0.2, 0.24, 0, 0);
    else if (h.pixel > 12) for (const s of [-1, 1]) h.arc(mouth, 0.08, s * 0.14, 0.42, 0.14, 0.2, Math.PI - 0.4);
    if (h.pixel > 14) for (const s of [-1, 1]) for (const dy of [0.2, 0.4]) h.line(look.pale, 0.045, [s * 0.6, dy], [s * 1.35, dy + (dy - 0.3) * 0.9]);
  }, turn, false, 0.12);
}
/** Marks inside the outline of a body that lies along x */
function catMarks(pen: Pen, { second, mark }: Coat, trace: (c: Ctx) => void, [x0, y0, x1, y1]: readonly number[]) {
  if (mark === 0 || mark === 4) return;
  const at = (u: number, v: number): Dot => [mix(x0, x1, u), mix(y0, y1, v)];
  pen.clip(trace, () => {
    if (mark === 1) for (const u of [0.14, 0.32, 0.5, 0.68, 0.86]) pen.curve(second, 0.045, [at(u, -0.1), at(u + 0.05, 0.3), at(u - 0.02, 0.62)]);
    if (mark === 2) for (const [u, v, r] of [[0.16, 0.2, 0.17], [0.62, 0.36, 0.14], [0.98, 0.8, 0.14]]) pen.disc(second, ...at(u, v), r, r * 0.86);
    if (mark === 5) for (let i = 0; i < 12; i++) pen.disc(second, ...at((i % 6) / 5.4 + (i > 5 ? 0.08 : 0), i > 5 ? 0.62 : 0.22), 0.036, 0.03);
  });
}
/** About one unit long, on y = 0. Faces to the right. */
const CATS = {
  walk(pen: Pen, coat: Coat, mood: CatMood = 'look', tail = 0) {
    const { fur, second, mark } = coat;
    const { look } = pen;
    const paw = mark === 3 || mark === 4 ? second : fur;
    pen.limb(mark === 4 ? second : fur, [[-0.4, -0.42], [-0.62, -0.54], [-0.66, -0.8 - tail], [-0.52, -0.96 - tail]], [0.055, 0.055, 0.05, 0.036]);
    for (const [x, to] of [[-0.3, -0.42], [0.22, 0.36]]) pen.limb(deep(look, fur, 0.24), [[x, -0.34], [to, -0.03]], [0.075, 0.05]);
    const body: readonly Dot[] = [[-0.44, -0.48], [-0.1, -0.54], [0.36, -0.56], [0.42, -0.34], [0.06, -0.24], [-0.4, -0.24]];
    const trace = (c: Ctx) => traceSmooth(c, body);
    pen.form(fur, trace);
    catMarks(pen, coat, trace, [-0.44, -0.56, 0.4, -0.24]);
    for (const [x, to] of [[-0.3, -0.2], [0.27, 0.16]]) {
      pen.limb(fur, [[x, -0.34], [to, -0.03]], [0.085, 0.052]);
      if (paw !== fur) pen.disc(paw, to, -0.04, 0.05);
    }
    if (mark === 3) pen.disc(second, 0.36, -0.42, 0.1, 0.12);
    catHead(pen, coat, 0.48, -0.68, mood);
  },
  sit(pen: Pen, coat: Coat, mood: CatMood = 'look', tail = 0) {
    const { fur, second, mark } = coat;
    pen.limb(mark === 4 ? second : fur, tail ? [[-0.2, -0.06], [-0.44, 0.06], [-0.46, 0.34], [-0.34, 0.5]] : [[-0.22, -0.08], [-0.5, -0.06], [-0.56, -0.3], [-0.46, -0.42]], [0.06, 0.06, 0.055, 0.036]);
    const trace = (c: Ctx) => {
      c.moveTo(-0.3, 0);
      c.bezierCurveTo(-0.46, -0.4, -0.12, -0.5, -0.04, -0.78);
      c.lineTo(0.22, -0.78);
      c.quadraticCurveTo(0.3, -0.4, 0.26, 0);
      c.closePath();
    };
    pen.form(fur, trace);
    catMarks(pen, coat, trace, [-0.32, -0.7, 0.2, -0.04]);
    if (mark === 3) pen.blob(second, [[0.0, -0.66], [0.2, -0.68], [0.24, -0.3], [0.12, -0.24], [0.04, -0.4]], 0);
    pen.line(coat.dark, 0.02, [0.12, -0.01], [0.12, -0.26]);
    if (mark >= 3 && mark < 5) for (const x of [0.06, 0.19]) pen.disc(second, x, -0.035, 0.06, 0.04);
    catHead(pen, coat, 0.1, -0.88, mood);
  },
  /** From behind */
  back(pen: Pen, coat: Coat, tail: readonly Dot[]) {
    const { fur, second, mark } = coat;
    const trace = (c: Ctx) => {
      c.moveTo(-0.3, 0);
      c.bezierCurveTo(-0.42, -0.42, -0.16, -0.5, -0.15, -0.78);
      c.lineTo(0.15, -0.78);
      c.bezierCurveTo(0.16, -0.5, 0.42, -0.42, 0.3, 0);
      c.closePath();
    };
    pen.form(fur, trace);
    catMarks(pen, coat, trace, [-0.26, -0.72, 0.26, -0.04]);
    pen.at(0, -0.88, 0.24, (h) => {
      h.poly(mark === 4 ? second : fur, [[-0.98, -0.1], [-0.92, -1.4], [-0.22, -0.86], [0.22, -0.86], [0.92, -1.4], [0.98, -0.1]]);
      h.ball(fur, 0, 0, 1.02, 0.88);
      h.facet(fur, [-0.84, -0.3], [-0.5, -0.86], [0.5, -0.86], [0.84, -0.3]);
      if (mark === 2) h.disc(second, -0.4, -0.2, 0.4, 0.34);
      if (mark === 1) for (const x of [-0.3, 0, 0.3]) h.line(second, 0.13, [x, -0.7], [x * 1.1, -0.1]);
    }, 0, false, 0.12);
    pen.limb(mark === 4 ? second : fur, tail, [0.06, 0.06, 0.055, 0.036]);
  },
  jump(pen: Pen, coat: Coat) {
    const { fur, second, mark } = coat;
    const { look } = pen;
    pen.limb(mark === 4 ? second : fur, [[-0.42, -0.1], [-0.68, -0.04], [-0.86, -0.18], [-0.98, -0.12]], [0.055, 0.055, 0.05, 0.036]);
    pen.limb(deep(look, fur, 0.24), [[-0.34, -0.06], [-0.6, 0.12], [-0.74, 0.12]], [0.08, 0.055, 0.045]);
    pen.limb(deep(look, fur, 0.24), [[0.3, -0.14], [0.56, -0.16], [0.68, -0.08]], [0.075, 0.05, 0.05]);
    const body: readonly Dot[] = [[-0.46, -0.12], [-0.2, -0.26], [0.2, -0.32], [0.42, -0.24], [0.34, -0.04], [0, 0.02], [-0.36, 0.06]];
    const trace = (c: Ctx) => traceSmooth(c, body);
    pen.form(fur, trace);
    catMarks(pen, coat, trace, [-0.44, -0.3, 0.4, 0.04]);
    pen.limb(fur, [[-0.3, 0], [-0.52, 0.22], [-0.66, 0.26]], [0.085, 0.06, 0.046]);
    pen.limb(fur, [[0.28, -0.08], [0.52, 0], [0.62, 0.1]], [0.08, 0.052, 0.05]);
    catHead(pen, coat, 0.52, -0.36, 'look', 0.12);
  },
  sleep(pen: Pen, coat: Coat) {
    const { fur, second, mark } = coat;
    const trace = (c: Ctx) => c.ellipse(0, -0.24, 0.52, 0.25, 0, 0, TAU);
    pen.form(fur, trace);
    catMarks(pen, coat, trace, [-0.46, -0.5, 0.4, -0.04]);
    pen.limb(mark === 4 ? second : fur, [[-0.42, -0.14], [-0.4, -0.03], [0.05, -0.02], [0.26, -0.05]], [0.06, 0.07, 0.065, 0.05]);
    catHead(pen, coat, 0.4, -0.26, 'shut');
  },
};

interface House {
  look: Look;
  line: string;
  sky: string;
  roof: string;
  trim: string;
  wall: string;
  glow: string;
  brick: string;
  red: string;
  gold: string;
  /** Height of the ridge above the gutters */
  h: number;
  coat: (k: number) => Coat;
  wear: (k: number) => Wear;
}
/** On the edge of the roof: 0 is the ridge, 1 the gutter, to the left (-1) or to the right */
const onRoof = (pen: Pen, { h }: House, side: number, t: number, size: number, draw: (pen: Pen) => void, mirror = false) => pen.at(side * t, -h + t * h, size, draw, side * Math.atan(h), mirror, 0.026 / size);
const upright = (pen: Pen, { h }: House, side: number, t: number, size: number, draw: (pen: Pen) => void, mirror = false) => pen.at(side * t, -h + t * h, size, draw, 0, mirror, 0.026 / size);
const song = (pen: Pen, color: string, x: number, y: number) => {
  for (const k of [0, 1, 2]) pen.arc(color, 0.028, x, y, 0.1 + k * 0.1, -0.95, 0.25);
};
/** A brick chimney that stands on the slope; its top is at y = 0, the slope is `down` below */
function chimney(pen: Pen, house: House, side: number, w: number, down: number, pot: boolean) {
  const { h } = house;
  pen.clip((c) => {
    for (const x of [-1, 1]) c.lineTo(x * w, -1);
    for (const x of [1, -1]) c.lineTo(x * w, down + side * h * x * w + 0.02);
    c.closePath();
  }, () => stack(pen, house, w, down + w * 0.7 * h, pot));
}
function stack(pen: Pen, { look, brick, line, roof }: House, w: number, down: number, pot: boolean) {
  pen.box(brick, -w / 2, 0, w, down, 0);
  const pale = lerpColor(brick, look.pale, 0.35);
  for (let j = 0; j * 0.095 < down; j++) {
    pen.line(pale, 0.012, [-w / 2 + 0.01, 0.04 + j * 0.095], [w / 2 - 0.01, 0.04 + j * 0.095]);
    for (let i = 0; i < 3; i++) pen.line(pale, 0.012, [-w / 2 + ((i + (j % 2) * 0.5) * w) / 2.5, 0.04 + j * 0.095], [-w / 2 + ((i + (j % 2) * 0.5) * w) / 2.5, 0.04 + Math.max(0, j - 1) * 0.095]);
  }
  pen.box(lerpColor(brick, line, 0.35), -w / 2 - 0.05, -0.06, w + 0.1, 0.09, 0.01);
  if (pot) pen.poly(lerpColor(roof, brick, 0.6), [[-0.13, -0.05], [-0.1, -0.3], [0.1, -0.3], [0.13, -0.05]]);
}

type Story = (pen: Pen, house: House) => void;
const STORIES: readonly Story[] = [
  // The evening walk
  (pen, house) => {
    onRoof(pen, house, -1, 0.62, 0.6, (p) => CATS.walk(p, house.coat(0)));
    onRoof(pen, house, 1, 0.5, 0.6, (p) => CATS.walk(p, house.coat(1), 'look', 0.06));
  },
  // The great aria
  (pen, house) => {
    upright(pen, house, 1, 0.42, 1, (p) => {
      p.at(0, -0.42, 1, (q) => chimney(q, house, 1, 0.36, 0.42, false));
      p.at(-0.03, -0.48, 0.62, (q) => {
        CATS.sit(q, house.coat(0), 'sing');
        song(q, house.gold, 0.32, -0.98);
      }, 0, false, 0.042);
    });
  },
  // On the dormer, whiskers to whiskers
  (pen, house) => {
    const { look, line, glow, trim, wall } = house;
    upright(pen, house, -1, 0.5, 1, (p) => {
      p.poly(lerpColor(wall, trim, 0.3), [[-0.26, 0.42], [-0.26, 0.0], [0.26, 0.0], [0.26, 0.42]]);
      p.box(glow, -0.15, 0.06, 0.3, 0.3, 0.01);
      p.line(line, 0.022, [0, 0.06], [0, 0.36]);
      p.poly(trim, [[-0.4, 0.05], [-0.34, -0.1], [0.34, -0.1], [0.4, 0.05]]);
      p.line(light(look, trim, 0.4), 0.025, [-0.33, -0.08], [0.33, -0.08]);
      p.at(-0.25, -0.11, 0.5, (q) => CATS.sit(q, house.coat(0), 'shut'), 0, false, 0.05);
      p.at(0.25, -0.11, 0.5, (q) => CATS.sit(q, house.coat(1), 'shut'), 0, true, 0.05);
    });
  },
  // Over the gap
  (pen, house) => {
    const { h, look, sky } = house;
    pen.at(0.94, -h * 0.72, 0.68, (p) => CATS.jump(p, house.coat(0)), 0.04, false, 0.038);
    for (const [x, y, w] of [[0.3, -0.8, 0.12], [0.24, -0.66, 0.18], [0.34, -0.54, 0.1]]) pen.line(lerpColor(sky, look.pale, 0.5), 0.022, [x - w, y * h + 0.02], [x, y * h]);
  },
  // It is not stuck. It likes it here
  (pen, house) => {
    upright(pen, house, -1, 0.4, 1, (p) => {
      const coat = house.coat(0);
      p.at(0, -0.36, 1, (q) => {
        chimney(q, house, -1, 0.38, 0.36, true);
        q.at(0, -0.3, 0.74, (r) => {
          r.limb(coat.fur, [[0.06, -0.06], [0.0, -0.12]], [0.14, 0.12]);
          catHead(r, coat, 0, -0.24, 'side', -0.14, 0.25);
          for (const s of [-1, 1]) r.limb(coat.mark >= 3 && coat.mark < 5 ? coat.second : coat.fur, [[s * 0.12, 0.0], [s * 0.2, 0.12]], [0.055, 0.06]);
        }, 0, false, 0.036);
      });
    });
  },
  // The weathercock has seen nothing
  (pen, house) => {
    const { line, gold, red, h } = house;
    pen.at(0, -h, 1, (p) => {
      p.line(line, 0.045, [0, 0.02], [0, -0.62]);
      p.line(line, 0.035, [-0.24, -0.34], [0.24, -0.34]);
      p.facet(line, [0.22, -0.41], [0.36, -0.34], [0.22, -0.27]);
      p.facet(line, [-0.32, -0.41], [-0.2, -0.34], [-0.32, -0.27]);
      p.blob(gold, [[-0.3, -0.92], [-0.16, -0.76], [0.02, -0.8], [0.12, -0.98], [0.22, -0.96], [0.2, -0.72], [0.06, -0.6], [-0.12, -0.6], [-0.24, -0.72]]);
      p.blob(gold, [[-0.38, -1.02], [-0.2, -0.98], [-0.12, -0.76], [-0.24, -0.72]]);
      for (const x of [0.11, 0.17, 0.23]) p.disc(red, x, -1.02, 0.036);
      p.facet(red, [0.23, -0.96], [0.35, -0.92], [0.23, -0.88]);
      p.arc(line, 0.02, 0.18, -0.94, 0.03, 0.1, Math.PI - 0.1);
      p.disc(red, 0.21, -0.84, 0.026, 0.04);
    });
    upright(pen, house, -1, 0.56, 0.6, (p) => CATS.sit(p, house.coat(0), 'side'));
  },
  // Family outing
  (pen, house) => {
    onRoof(pen, house, 1, 0.24, 0.62, (p) => CATS.walk(p, house.coat(0)), true);
    for (const [k, t] of [0.62, 0.84].entries()) onRoof(pen, house, 1, t, 0.34, (p) => CATS.walk(p, house.coat(k + 1), 'look', 0.1 * k), true);
    onRoof(pen, house, -1, 0.42, 0.34, (p) => CATS.walk(p, house.coat(3), 'side', 0.12), true);
  },
  // Two tails
  (pen, house) => {
    const { h } = house;
    pen.at(-0.2, -h + 0.13, 0.62, (p) => CATS.back(p, house.coat(0), [[0.06, -0.06], [0.24, 0.14], [0.16, 0.36], [0.3, 0.48]]), -0.08, false, 0.042);
    pen.at(0.2, -h + 0.13, 0.62, (p) => CATS.back(p, house.coat(1), [[-0.06, -0.06], [-0.2, 0.14], [-0.12, 0.36], [-0.26, 0.48]]), 0.08, false, 0.042);
  },
  // Hangs over the ridge like a cloth
  (pen, house) => {
    const { h } = house;
    const coat = house.coat(0);
    const paw = coat.mark >= 3 && coat.mark < 5 ? coat.second : coat.fur;
    pen.at(0, -h, 0.66, (p) => {
      p.limb(coat.mark === 4 ? coat.second : coat.fur, [[-0.52, 0.32], [-0.7, 0.52], [-0.64, 0.74], [-0.74, 0.86]], [0.055, 0.055, 0.05, 0.034]);
      for (const [x, y] of [[-0.42, 0.62], [0.46, 0.62]]) p.limb(deep(p.look, coat.fur, 0.24), [[x * 0.9, y - 0.3], [x * 1.05, y]], [0.075, 0.05]);
      const body: readonly Dot[] = [[-0.62, 0.36], [-0.42, 0.02], [0, -0.24], [0.4, 0.0], [0.56, 0.3], [0.4, 0.42], [0, 0.06], [-0.42, 0.46]];
      const trace = (c: Ctx) => traceSmooth(c, body);
      p.form(coat.fur, trace);
      catMarks(p, coat, trace, [-0.56, -0.12, 0.56, 0.4]);
      for (const [x, y] of [[-0.58, 0.58], [0.6, 0.6]]) p.limb(paw, [[x * 0.92, y - 0.28], [x, y]], [0.08, 0.052]);
      catHead(p, coat, 0.6, 0.16, 'shut', 0.5);
    }, 0, false, 0.04);
  },
  // Patience
  (pen, house) => {
    const { look, line, h } = house;
    pen.at(-0.04, -h + 0.05, 0.62, (p) => {
      CATS.sit(p, house.coat(0), 'side', 1);
      p.line(line, 0.05, [0.1, -0.46], [0.96, -1.06]);
      p.line(look.pale, 0.02, [0.96, -1.06], [0.98, 0.16]);
      p.limb(house.coat(0).fur, [[0.02, -0.5], [0.2, -0.44], [0.26, -0.54]], [0.06, 0.05, 0.055]);
      p.at(0.98, 0.18, 0.32, (q) => {
        q.ball(house.gold, 0, 0.24, 0.3, 0.26);
        q.disc(house.sky, 0.08, 0.16, 0.07);
        q.disc(house.sky, -0.12, 0.3, 0.05);
      }, 0, false, 0.1);
    }, 0, false, 0.042);
  },
  // First the hind legs, then the front ones
  (pen, house) => {
    onRoof(pen, house, 1, 0.52, 0.64, (p) => {
      const coat = house.coat(0);
      p.limb(coat.fur, [[-0.42, -0.5], [-0.56, -0.74], [-0.44, -0.96]], [0.055, 0.05, 0.036]);
      p.limb(deep(p.look, coat.fur, 0.24), [[-0.32, -0.42], [-0.4, -0.02]], [0.085, 0.05]);
      const body: readonly Dot[] = [[-0.46, -0.58], [-0.24, -0.64], [0.1, -0.36], [0.36, -0.22], [0.34, -0.06], [0, -0.14], [-0.3, -0.36]];
      const trace = (c: Ctx) => traceSmooth(c, body);
      p.form(coat.fur, trace);
      catMarks(p, coat, trace, [-0.46, -0.6, 0.36, -0.1]);
      p.limb(coat.fur, [[-0.28, -0.44], [-0.24, -0.02]], [0.09, 0.052]);
      for (const y of [-0.08, -0.03]) p.limb(coat.fur, [[0.26, -0.12], [0.7, y]], [0.06, 0.05]);
      catHead(p, coat, 0.46, -0.3, 'shut', 0.1);
    }, true);
  },
  // Asleep behind the chimney, where it is warm
  (pen, house) => {
    upright(pen, house, 1, 0.34, 1, (p) => {
      p.at(0, -0.36, 1, (q) => chimney(q, house, 1, 0.42, 0.36, false));
      p.at(0, -0.41, 0.62, (q) => CATS.sleep(q, house.coat(0)), 0, false, 0.042);
      for (const [x, y, r] of [[0.02, -0.86, 0.05], [0.1, -1.0, 0.07], [0.02, -1.18, 0.09]]) p.disc(lerpColor(house.sky, house.look.pale, 0.42), x, y, r);
    });
    onRoof(pen, house, -1, 0.6, 0.56, (p) => CATS.walk(p, house.coat(1), 'side'));
  },
];

/** What the windows show. The window is 0.6 wide and high, with its middle at the origin. */
const WINDOWS: readonly Story[] = [
  // Enough is enough
  (pen, house) => {
    const { red, line, wear } = house;
    pen.at(-0.04, 0.68, 0.86, (p) => drawPerson(p, { ...wear(0), hat: 'none', sleeve: 0.95 }, { hip: [0, -0.4], neck: [0, -0.68], hands: [[-0.16, -0.5], [0.3, -0.98]], feet: [[0, 0], [0, 0]], arms: [-1, 1], face: 1, mood: 'open' }, {
      head: (h) => {
        h.poly(red, [[-1, -0.4], [-0.5, -1.3], [-1.5, -1.5], [-1.9, -0.5], [-1.4, -0.9], [0.2, -1.3], [1, -0.5], [0, -0.75]]);
        h.ball(h.look.pale, -1.86, -0.4, 0.26);
      },
      held: [null, (q) => {
        q.form(line, (c) => {
          c.moveTo(-0.09, -0.03);
          c.lineTo(-0.03, -0.1);
          c.quadraticCurveTo(0.05, -0.03, 0.17, -0.02);
          c.quadraticCurveTo(0.2, 0.04, 0.16, 0.05);
          c.lineTo(-0.1, 0.03);
          c.closePath();
        }, 0.02, house.gold);
      }],
    }), 0, false, 0.028);
  },
  // Curtains and a plant
  (pen, { red, look, line }) => {
    for (const s of [-1, 1]) pen.blob(red, [[s * 0.3, -0.32], [s * 0.06, -0.32], [s * 0.14, -0.06], [s * 0.26, 0.32], [s * 0.32, 0.32]], 0.018);
    pen.poly(look.pale, [[-0.07, 0.18], [0.07, 0.18], [0.05, 0.3], [-0.05, 0.3]], 0.018);
    for (const t of [-0.6, 0, 0.6]) pen.ball(line, Math.sin(t) * 0.1, 0.12 - Math.cos(t) * 0.06, 0.03, 0.09, t, 0);
  },
  // Cannot sleep and does not want to
  (pen, { wear }) => pen.at(0, 0.56, 0.78, (p) => drawPerson(p, { ...wear(1), child: true }, { hip: [0, -0.36], neck: [0, -0.6], hands: [[-0.15, -0.44], [0.24, -0.76]], feet: [[0, 0], [0, 0]], face: 0, mood: 'smile' }), 0, false, 0.03),
  // A lamp, and the cat of the house
  (pen, house) => {
    pen.poly(house.red, [[0.02, -0.18], [0.24, -0.18], [0.28, 0.0], [-0.02, 0.0]], 0.018);
    pen.line(house.line, 0.025, [0.13, 0.0], [0.13, 0.3]);
    pen.at(-0.1, 0.31, 0.44, (p) => CATS.back(p, house.coat(7), [[0.1, -0.06], [0.3, -0.04], [0.36, -0.2], [0.3, -0.3]]), 0, false, 0.06);
  },
  // Already in bed
  (pen, { line, look, wear, red }) => {
    pen.flat(lerpColor(line, look.pale, 0.12), -0.3, -0.3, 0.6, 0.6);
    pen.box(look.pale, -0.28, 0.02, 0.3, 0.16, 0.07, 0.018);
    pen.at(-0.12, 0.04, 0.1, (p) => drawHead(p, { ...wear(2), hat: 'none' }, 0, 'sleep'), -0.3, false, 0.13);
    pen.blob(red, [[-0.3, 0.14], [0, 0.1], [0.3, 0.06], [0.34, 0.34], [-0.32, 0.34]], 0.018);
  },
];

// scheme-mode: semantic — bg tints the night sky, foregrounds paint roofs, windows and coats
export const roofRidgeCats: PatternGenerator = {
  name: 'roof-ridge-cats',
  displayName: 'Roof Ridge Cats',
  description:
    'At night the zigzag of the roofs belongs to the cats: they walk the ridges, sing on a chimney, jump the gap and meet on a dormer, one is stuck and says that it is not, and somebody opens a window with a shoe in hand.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const roofSize = getParam(options, paramDefs, 'roofSize');
    const cats = getParam(options, paramDefs, 'cats');
    const night = getParam(options, paramDefs, 'night');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.232, 58) * roofSize;
    const [slideX, slideY, firstStory, firstRoof, firstWindow, storyStep, firstMoon] = rolls(forkRand(rand), 7);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const skyAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.026);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = paintsOf(look, 0.34, 0.66);
    const blue = look.single ? look.brights[0] : nearestHue(look.brights, 235);
    const line = lerpColor(ink, blue, 0.08);
    const sky = toned(look, lerpColor(blue, bg, 0.12), mix(0.46, 0.2, night));
    const haze = lerpColor(sky, pale, mix(0.3, 0.16, night));
    const moon = lerpColor(near(look, 48, 0.9), pale, 0.45);
    const glow = lerpColor(near(look, 46, 0.86), pale, 0.15);

    // Three rows of roofs, one behind the other, then the sky above the next three
    const [wide, down, rows, air] = [2, 0.98, 3, 1.62];
    const strip = down * (rows - 1) + 1 + air;
    const [offX, offY] = [(slideX - 0.5) * wide, (slideY - 0.5) * strip * 0.5 + 0.7];
    const stride = pick([1, 5, 7, 11], storyStep);
    const [firstStrip, lastStrip] = [Math.floor((-halfY - offY) / strip) - 1, Math.ceil((halfY - offY) / strip) + 1];
    for (let s = firstStrip; s <= lastStrip; s++) {
      const far = s * strip + offY;
      const top = far - 1 - air;
      if (top > halfY || far + down * 2 + 2 < -halfY) continue;
      // Mist closes the rows above and becomes the sky
      const mist = (y: number, k: number) => (c: Ctx) => {
        c.moveTo(-halfX - 1, y + 3);
        for (let i = Math.floor((-halfX - 1) / 0.2) - 1; i * 0.2 < halfX + 1; i++) c.lineTo(i * 0.2, y + Math.sin(i * 0.2 * 1.3 + k * 2 + s) * 0.1 + Math.sin(i * 0.2 * 0.53 + k) * 0.12);
        c.lineTo(halfX + 1, y + 3);
        c.closePath();
      };
      pen.form(withAlpha(haze, 0.5), mist(top - 0.12, 0), 0);
      pen.form(haze, mist(top + 0.06, 1), 0);
      pen.form(sky, mist(top + 0.34, 2), 0);
      pen.flat(sky, -halfX - 0.1, top + 0.7, halfX * 2 + 0.2, strip);
      // Moon
      const span = 7.4;
      for (let i = Math.floor((-halfX - offX) / span) - 1; i * span + offX < halfX + 2; i++) {
        const [dx, dy] = rolls(skyAt(s, i), 2);
        const [x, y, r] = [offX + (i + wrap(s, 2) * 0.5 + firstMoon * 0.3) * span + (dx - 0.5) * 1.6, far - 1.18 + dy * 0.12, 0.92];
        pen.disc(lerpColor(sky, moon, 0.12), x, y, r * 1.42);
        pen.disc(lerpColor(sky, moon, 0.24), x, y, r * 1.18);
        pen.disc(moon, x, y, r);
        for (const [cx, cy, cr] of [[-0.34, -0.3, 0.17], [0.26, -0.42, 0.1], [0.4, 0.06, 0.2], [-0.12, 0.2, 0.12], [-0.5, 0.12, 0.08]]) pen.disc(lerpColor(moon, sky, 0.16), x + cx * r, y + cy * r, cr * r);
      }
      // Long thin clouds
      for (let i = Math.floor(-halfX / 2.7) - 1; i * 2.7 < halfX + 1; i++) {
        const [dx, dy, w] = rolls(skyAt(s, i, 1), 3);
        const [x, y, half] = [(i + dx) * 2.7, far - 2.1 + dy * 0.7, 0.4 + w * 0.5];
        pen.limb(haze, [[x - half, y], [x + half, y]], [0.045, 0.045], 0);
        pen.limb(haze, [[x - half * 0.3, y + 0.09], [x + half * 1.3, y + 0.09]], [0.04, 0.04], 0);
      }
      for (let row = 0; row < rows; row++) {
        const y = far + row * down;
        const dim = (rows - 1 - row) * 0.15 + 0.04;
        const shift = offX + (row % 2) * wide * 0.5 + wrap(s, 2) * wide * 0.5;
        const [from, to] = [Math.floor((-halfX - shift) / wide) - 1, Math.ceil((halfX - shift) / wide) + 1];
        const houseAt = (col: number): House => {
          const [height, tint] = rolls(cellAt(s, row, col), 2);
          const roof = lerpColor(colors[wrap(col + row * 2 + s + Math.floor(firstRoof * colors.length), colors.length)], sky, dim);
          return {
            look,
            line,
            sky,
            roof,
            trim: lerpColor(colors[wrap(col + row * 2 + s + 1 + Math.floor(firstRoof * colors.length), colors.length)], sky, dim * 0.6),
            wall: lerpColor(lerpColor(colors[Math.floor(tint * colors.length)], pale, 0.42), sky, mix(0.42, 0.62, night) + dim * 0.4),
            glow: lerpColor(glow, sky, dim * 0.3),
            brick: lerpColor(near(look, 14, 0.46), sky, dim * 0.7),
            red: near(look, 5, 0.5),
            gold: near(look, 45, 0.78),
            h: 0.94 + height * 0.2,
            coat: (k) => {
              const [a, b, eye] = rolls(wearAt(s * 8 + row, col, k), 3);
              const warm = !look.single;
              const furs: readonly Dot[] = [[0.92, 0.55], [0.72, 0.36], [0.12, 0.92], [0.5, 0.26], [0.84, 0.4], [0.3, 0.7]];
              const kind = Math.floor(a * 6);
              const [one, two] = furs[Math.floor(b * furs.length)];
              const hue = b < 0.55 ? 30 : 16;
              const fur = kind === 3 ? lerpColor(ink, pale, 0.1 + b * 0.3) : warm && one > 0.4 && one < 0.9 ? near(look, hue, one) : lerpColor(ink, pale, one);
              const second = kind === 3 ? pale : kind === 4 ? lerpColor(ink, pale, 0.2) : warm && two < 0.6 ? near(look, 24, two) : lerpColor(ink, pale, two);
              return {
                fur: kind === 4 ? lerpColor(pale, near(look, 36, 0.8), 0.3) : fur,
                second,
                mark: kind,
                eye: eye < 0.5 ? near(look, 50, 0.84) : lerpColor(near(look, 140, 0.76), pale, 0.2),
                dark: ink,
                nose: near(look, 0, 0.58),
              };
            },
            wear: (k) => wearOf(look, wearAt(s * 8 + row, col, 20 + k), glow, colors),
          };
        };
        for (let col = from; col <= to; col++) {
          const x = shift + col * wide;
          const house = houseAt(col);
          const { h, roof, wall, trim } = house;
          const [lit, windowRoll] = rolls(cellAt(s, row, col, 1), 2);
          pen.at(x, y, 1, (p) => {
            // Front with timber
            p.poly(wall, [[-1, 0.2], [0, -h + 0.1], [1, 0.2], [1, 2], [-1, 2]], 0);
            const beam = lerpColor(wall, line, 0.42);
            for (const s2 of [-1, 1]) {
              p.line(beam, 0.055, [s2 * 0.42, -0.2], [s2 * 0.42, 1.6]);
              p.line(beam, 0.05, [s2 * 0.42, 0.46], [s2 * 0.94, 0.02 + 0.44]);
              p.line(beam, 0.05, [s2 * 0.42, 0.9], [s2 * 0.8, 0.46]);
            }
            p.line(beam, 0.055, [-0.6, 0.46], [0.6, 0.46]);
            // Window
            const kind = lit < mix(0.5, 0.95, night) ? wrap(col + row * 2 + s + Math.floor(firstWindow * WINDOWS.length) + Math.floor(windowRoll * 2), WINDOWS.length) : -1;
            p.at(0, 0.08, 1, (w) => {
              if (kind >= 0) w.disc(withAlpha(house.glow, 0.16), 0, 0, 0.56);
              w.box(kind >= 0 ? house.glow : lerpColor(line, sky, 0.5), -0.3, -0.3, 0.6, 0.62, [0.3, 0.3, 0, 0], 0.03);
              if (kind >= 0) w.clip((c) => (kind === 0 ? c.rect(-0.5, -0.7, 1, 1.02) : c.roundRect(-0.3, -0.3, 0.6, 0.62, [0.3, 0.3, 0, 0])), () => WINDOWS[kind](w, house));
              if (kind !== 0) {
                w.line(line, 0.02, [0, -0.3], [0, 0.32]);
                w.line(line, 0.02, [-0.3, -0.02], [0.3, -0.02]);
              }
              w.stroke(trim, 0.05, (c) => c.roundRect(-0.32, -0.32, 0.64, 0.66, [0.32, 0.32, 0, 0]));
              w.box(trim, -0.4, 0.32, 0.8, 0.08, 0.02);
            });
            // Tiles in bold courses, down from the ridge on both sides
            const thick = 0.46;
            for (const side of [-1, 1]) {
              const slope = Math.atan(h);
              const long = Math.hypot(1, h) + 0.1;
              const band: Dot[] = [[0, -h - 0.02], [side * 1.05, 0.05 * h], [side * 1.05, 0.05 * h + thick], [0, -h + thick]];
              p.clip((c) => {
                for (const point of band) c.lineTo(...point);
                c.closePath();
              }, () => p.at(0, -h, 1, (q) => {
                const deepness = thick * Math.cos(slope);
                const course = deepness / 3;
                for (let j = 2; j >= 0; j--) {
                  q.form(j % 2 ? light(look, roof, 0.16) : side < 0 ? roof : deep(look, roof, 0.14), (c) => {
                    const step = 0.155;
                    c.moveTo(-0.2, j * course);
                    for (let i = -1; i * step < long + 0.2; i++) c.arc((i + 0.5 + (j % 2) * 0.5) * step, j * course + course * 0.72, step / 2, Math.PI, 0, true);
                    c.lineTo(long + 0.2, j * course);
                    c.closePath();
                  }, 0.02);
                }
              }, side * slope, side < 0));
              p.line(line, 0.03, band[3], band[2]);
            }
            p.line(line, 0.1, [-1, 0], [0, -h], [1, 0]);
            p.line(light(look, trim, 0.3), 0.055, [-1, 0], [0, -h], [1, 0]);
            for (const side of [-1, 1]) p.disc(line, side, 0.02, 0.05);
          });
        }
        for (let col = from; col <= to; col++) {
          const [there, mirror] = rolls(cellAt(s, row, col, 2), 2);
          if (there > cats) continue;
          const kind = wrap((col * 5 + row * 3 + s) * stride + Math.floor(firstStory * STORIES.length), STORIES.length);
          pen.at(shift + col * wide, y, 1, (p) => STORIES[kind](p, houseAt(col)), 0, mirror < 0.4);
        }
      }
    }
    ctx.restore();
  },
};
