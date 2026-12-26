import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'robotSize', label: 'Robot Size', min: 0.8, max: 1.12, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'wiring', label: 'Wiring', min: 0.15, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'clinic', label: 'Clinic', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── Robots. They stand on y = 0. ─────────

interface Metal {
  base: string;
  light: string;
  dark: string;
  accent: string;
}
interface Style {
  line: string;
  pale: string;
  gold: string;
  red: string;
  inside: string;
  glow: string;
  leaf: string;
  steel: string;
}
interface Model {
  /** Half width, height and corner of the body */
  body: readonly [w: number, h: number, r: number];
  head: 'box' | 'dome' | 'screen' | 'tin' | 'propeller' | 'ball' | 'kettle' | 'drum' | 'twin' | 'radio';
  legs: 'pipes' | 'tracks' | 'wheel' | 'spring' | 'blocks';
}
const MODELS: readonly Model[] = [
  { body: [0.21, 0.42, 0.03], head: 'box', legs: 'blocks' },
  { body: [0.23, 0.4, 0.16], head: 'dome', legs: 'pipes' },
  { body: [0.2, 0.38, 0.05], head: 'screen', legs: 'tracks' },
  { body: [0.19, 0.44, 0.09], head: 'tin', legs: 'spring' },
  { body: [0.23, 0.38, 0.05], head: 'propeller', legs: 'pipes' },
  { body: [0.215, 0.42, 0.21], head: 'ball', legs: 'wheel' },
  { body: [0.23, 0.39, 0.1], head: 'kettle', legs: 'blocks' },
  { body: [0.2, 0.43, 0.02], head: 'drum', legs: 'tracks' },
  { body: [0.24, 0.38, 0.07], head: 'twin', legs: 'wheel' },
  { body: [0.21, 0.4, 0.12], head: 'radio', legs: 'spring' },
];
const FEET = 0.14;
type Feeling = 'glad' | 'worried' | 'love' | 'sleepy';

function face(pen: Pen, { line, pale, red }: Style, x: number, y: number, size: number, mood: Feeling) {
  pen.at(x, y, size, (p) => {
    for (const s of [-1, 1]) {
      if (mood === 'love') {
        p.at(s * 0.44, 0, 0.3, (q) => heart(q, red, 0));
        continue;
      }
      p.ball(pale, s * 0.44, 0, 0.27, 0.27, 0, 0.09);
      if (mood === 'sleepy') p.box(line, s * 0.44 - 0.25, -0.02, 0.5, 0.08, 0, 0);
      else p.disc(line, s * 0.44 + 0.05, mood === 'worried' ? 0.07 : -0.02, 0.12);
      if (mood === 'worried') p.line(line, 0.09, [s * 0.68, -0.32], [s * 0.26, -0.46]);
    }
    if (mood === 'worried') p.curve(line, 0.09, [[-0.34, 0.62], [-0.17, 0.52], [0, 0.62], [0.17, 0.52], [0.34, 0.62]]);
    else if (mood === 'sleepy') p.line(line, 0.09, [-0.16, 0.58], [0.16, 0.58]);
    else p.arc(line, 0.09, 0, 0.3, 0.34, 0.15 * Math.PI, 0.85 * Math.PI);
  });
}
function heart(pen: Pen, color: string, rim?: number) {
  pen.form(color, (c) => {
    c.moveTo(0, 0.95);
    c.bezierCurveTo(-1.5, -0.1, -0.9, -1.15, 0, -0.4);
    c.bezierCurveTo(0.9, -1.15, 1.5, -0.1, 0, 0.95);
    c.closePath();
  }, rim);
}
function gear(pen: Pen, color: string, hole: string, x: number, y: number, r: number, teeth: number, turn: number) {
  pen.poly(color, Array.from({ length: teeth * 4 }, (_, i): Dot => polar(i % 4 < 2 ? r : r * 0.76, ((i + 0.5) / (teeth * 4)) * TAU + turn, x, y)), 0.007);
  pen.disc(hole, x, y, r * 0.3);
}
function note(pen: Pen, color: string, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    p.line(color, 0.24, [0.32, 0], [0.32, -1.6], [1, -1.3]);
    p.disc(color, 0, 0, 0.42, 0.32, -0.3);
  });
}

/** Legs, body and head. The chest stays free for the heart. */
function drawRobot(pen: Pen, style: Style, { body: [w, h, r], head, legs }: Model, { base, light: bright, dark, accent }: Metal, mood: Feeling) {
  const { line, steel, glow, pale } = style;
  const low = -FEET;
  const top = low - h;
  if (legs === 'blocks') for (const s of [-1, 1]) {
    pen.box(steel, s * w * 0.5 - 0.04, low - 0.02, 0.08, 0.12, 0);
    pen.box(dark, s * w * 0.55 - 0.085, -0.065, 0.17, 0.065, [0.03, 0.03, 0, 0]);
  } else if (legs === 'pipes') for (const s of [-1, 1]) {
    pen.limb(steel, [[s * w * 0.45, low - 0.02], [s * w * 0.5, -0.03]], [0.026, 0.026]);
    pen.ball(accent, s * w * 0.48, -0.085, 0.036);
    pen.form(dark, (c) => {
      c.arc(s * w * 0.6, 0, 0.075, Math.PI, TAU);
      c.closePath();
    });
  } else if (legs === 'tracks') {
    pen.box(dark, -w * 1.08, low + 0.005, w * 2.16, 0.135, 0.067);
    for (const k of [-0.75, -0.25, 0.25, 0.75]) {
      pen.ball(steel, k * w, low + 0.073, 0.04);
      pen.disc(line, k * w, low + 0.073, 0.012);
    }
  } else if (legs === 'wheel') {
    pen.poly(steel, [[-w * 0.4, low - 0.01], [w * 0.4, low - 0.01], [0.03, -0.07], [-0.03, -0.07]]);
    pen.ball(dark, 0, -0.072, 0.072);
    pen.ball(accent, 0, -0.072, 0.032);
  } else {
    for (let i = 0; i < 4; i++) pen.line(i % 2 ? steel : line, 0.018, [-0.07, low + 0.01 + i * 0.026], [0.07, low + 0.022 + i * 0.026]);
    pen.box(dark, -0.14, -0.04, 0.28, 0.04, [0.02, 0.02, 0, 0]);
  }
  // Neck and head
  pen.box(steel, -0.05, top - 0.05, 0.1, 0.07, 0);
  const y = top - 0.04;
  if (head === 'box') {
    pen.line(line, 0.012, [0, y - 0.2], [0, y - 0.29]);
    pen.ball(glow, 0, y - 0.3, 0.026);
    for (const s of [-1, 1]) pen.box(accent, s * 0.155 - 0.02, y - 0.14, 0.04, 0.07, 0.01);
    pen.box(base, -0.145, y - 0.205, 0.29, 0.205, 0.025);
    face(pen, style, 0, y - 0.13, 0.125, mood);
  } else if (head === 'dome') {
    for (const s of [-1, 1]) {
      pen.line(line, 0.011, [s * 0.05, y - 0.15], [s * 0.12, y - 0.27]);
      pen.ball(accent, s * 0.12, y - 0.275, 0.022);
    }
    pen.form(base, (c) => {
      c.arc(0, y - 0.03, 0.17, Math.PI, TAU);
      c.lineTo(0.17, y);
      c.lineTo(-0.17, y);
      c.closePath();
    });
    pen.box(accent, -0.185, y - 0.03, 0.37, 0.035, 0.012);
    face(pen, style, 0, y - 0.115, 0.105, mood);
  } else if (head === 'screen') {
    for (const s of [-1, 1]) pen.line(line, 0.011, [0, y - 0.2], [s * 0.09, y - 0.3]);
    pen.box(base, -0.2, y - 0.215, 0.4, 0.215, 0.05);
    pen.box(glow, -0.165, y - 0.185, 0.33, 0.155, 0.035);
    face(pen, style, 0, y - 0.125, 0.11, mood);
  } else if (head === 'tin') {
    pen.box(base, -0.12, y - 0.24, 0.24, 0.24, 0);
    pen.ball(bright, 0, y - 0.24, 0.12, 0.028);
    pen.form(accent, (c) => {
      c.moveTo(0.02, y - 0.25);
      c.bezierCurveTo(0.05, y - 0.38, 0.22, y - 0.36, 0.2, y - 0.25);
      c.lineTo(0.12, y - 0.23);
      c.closePath();
    });
    for (const d of [0.05, 0.02]) pen.line(dark, 0.01, [-0.12, y - d], [0.12, y - d]);
    face(pen, style, 0, y - 0.155, 0.105, mood);
  } else if (head === 'propeller') {
    pen.line(line, 0.014, [0, y - 0.17], [0, y - 0.255]);
    for (const side of [-1, 1]) pen.ball(steel, side * 0.085, y - 0.262, 0.085, 0.022, side * -0.14);
    pen.ball(accent, 0, y - 0.262, 0.024);
    pen.box(base, -0.14, y - 0.18, 0.28, 0.18, 0.06);
    face(pen, style, 0, y - 0.115, 0.115, mood);
  } else if (head === 'ball') {
    pen.ball(base, 0, y - 0.12, 0.15);
    pen.box(accent, -0.165, y - 0.255, 0.33, 0.03, 0.012);
    pen.box(accent, -0.09, y - 0.33, 0.18, 0.08, [0.03, 0.03, 0, 0]);
    face(pen, style, 0, y - 0.125, 0.11, mood);
  } else if (head === 'kettle') {
    pen.limb(steel, [[0.13, y - 0.07], [0.2, y - 0.1], [0.23, y - 0.2]], [0.035, 0.026, 0.018]);
    pen.stroke(line, 0.034, (c) => c.arc(0, y - 0.18, 0.1, Math.PI * 1.08, Math.PI * 1.92));
    pen.stroke(accent, 0.018, (c) => c.arc(0, y - 0.18, 0.1, Math.PI * 1.08, Math.PI * 1.92));
    pen.blob(base, [[-0.17, y], [-0.16, y - 0.13], [0, y - 0.21], [0.16, y - 0.13], [0.17, y]]);
    face(pen, style, 0, y - 0.105, 0.105, mood);
  } else if (head === 'drum') {
    pen.box(base, -0.17, y - 0.19, 0.34, 0.19, 0.095);
    pen.box(line, -0.135, y - 0.15, 0.27, 0.075, 0.037, 0);
    for (const s of [-1, 1]) {
      if (mood === 'love') pen.at(s * 0.06, y - 0.115, 0.032, (q) => heart(q, glow, 0));
      else pen.disc(glow, s * 0.06, y - 0.112, 0.024, mood === 'sleepy' ? 0.008 : 0.024);
    }
    pen.arc(line, 0.01, 0, y - 0.07, 0.035, 0.2, Math.PI - 0.2);
    pen.poly(accent, [[0, y - 0.19], [-0.07, y - 0.27], [0, y - 0.24], [0.07, y - 0.27]]);
  } else if (head === 'twin') {
    for (const s of [-1, 1]) {
      pen.limb(steel, [[s * 0.04, y], [s * 0.1, y - 0.12]], [0.018, 0.018]);
      pen.ball(base, s * 0.105, y - 0.16, 0.09);
      pen.ball(pale, s * 0.105, y - 0.16, 0.06);
      pen.disc(line, s * 0.105 + 0.012, y - 0.155, 0.03, mood === 'sleepy' ? 0.01 : 0.03);
      pen.disc(pale, s * 0.105 + 0.022, y - 0.168, 0.009);
    }
    pen.arc(line, 0.012, 0, y + 0.035, 0.07, 0.3, Math.PI - 0.3);
  } else {
    pen.box(base, -0.18, y - 0.2, 0.36, 0.2, [0.1, 0.1, 0.02, 0.02]);
    for (const s of [-1, 1]) {
      pen.ball(accent, s * 0.185, y - 0.1, 0.035, 0.055);
      for (const k of [0, 1]) pen.arc(line, 0.008, s * 0.2, y - 0.1, 0.05 + k * 0.03, s > 0 ? -0.7 : Math.PI - 0.7, s > 0 ? 0.7 : Math.PI + 0.7);
    }
    for (const k of [-0.05, 0, 0.05]) pen.line(line, 0.008, [k - 0.03, y - 0.022], [k + 0.03, y - 0.022]);
    face(pen, style, 0, y - 0.125, 0.105, mood);
  }
  // Body: flat, with a dark side and rivets
  const trunk = (c: Ctx) => c.roundRect(-w, top, w * 2, h, r);
  pen.form(base, trunk);
  pen.clip(trunk, () => {
    pen.flat(dark, w * 0.76, top, w, h);
    pen.flat(bright, -w, top, w * 0.14, h);
    pen.flat(accent, -w, low - 0.045, w * 2, 0.018);
  });
  pen.stroke(deep(pen.look, base, 0.72), pen.rim, trunk);
  for (const s of [-1, 1]) pen.disc(line, s * w * 0.7, top + 0.03, 0.007);
}

/** An arm like a hose, with a grip at its end */
function arm(pen: Pen, { steel, line }: Style, color: string, from: Dot, by: Dot, to: Dot) {
  const spine = [from, by, to];
  pen.limb(steel, spine, [0.026, 0.024, 0.022]);
  sampleLimb(spine, [0.024], 5).forEach(([x, y], i, all) => {
    const [bx, b] = all[Math.min(all.length - 1, i + 1)];
    const a = Math.atan2(b - y, bx - x) + Math.PI / 2;
    if (i < all.length - 1) pen.line(line, 0.006, polar(0.022, a, x, y), polar(-0.022, a, x, y));
  });
  pen.ball(color, from[0], from[1], 0.042);
  for (const d of [-0.7, 0.7]) pen.arc(color, 0.022, to[0], to[1], 0.03, d - 0.9 + (d > 0 ? Math.PI : 0), d + 0.9 + (d > 0 ? Math.PI : 0));
  pen.ball(color, to[0], to[1], 0.021);
}

// ── Hearts. The chest is 0.24 wide and 0.24 high, with its middle at zero. ─────────

type Beat = (pen: Pen, style: Style, look: Look) => void;
const HEARTS: readonly Beat[] = [
  (pen, { gold, steel, red, inside, pale }) => { // Gears; the small one skips
    gear(pen, gold, inside, -0.032, 0.022, 0.066, 9, 0);
    gear(pen, steel, inside, 0.052, -0.045, 0.046, 7, 0.3);
    gear(pen, red, inside, 0.064, 0.058, 0.03, 6, 0.1);
    for (const a of [-0.3, 0.4]) pen.line(pale, 0.007, polar(0.04, a, 0.064, 0.058), polar(0.055, a, 0.064, 0.058));
  },
  (pen, { gold, leaf, red, pale, line }) => { // A nest of screws
    pen.ball(red, 0.0, -0.022, 0.044, 0.04);
    pen.ball(red, 0.036, -0.058, 0.028);
    pen.poly(gold, [[0.058, -0.066], [0.09, -0.054], [0.058, -0.046]], 0.005);
    pen.disc(line, 0.044, -0.064, 0.006);
    for (const x of [-0.05, 0.062]) pen.ball(pale, x, 0.018, 0.022, 0.028);
    pen.form(leaf, (c) => {
      c.moveTo(-0.1, 0.02);
      c.quadraticCurveTo(0, 0.05, 0.1, 0.02);
      c.quadraticCurveTo(0.08, 0.11, 0, 0.11);
      c.quadraticCurveTo(-0.08, 0.11, -0.1, 0.02);
    });
    for (let i = 0; i < 9; i++) pen.at(-0.075 + i * 0.019, 0.05 + (i % 3) * 0.02, 1, (p) => {
      p.line(i % 2 ? gold : pale, 0.008, [-0.026, 0], [0.026, 0]);
      p.line(i % 2 ? gold : pale, 0.01, [0.026, -0.01], [0.026, 0.01]);
    }, (i % 4) * 0.7 - 1);
  },
  (pen, { gold, steel, red, line, pale }) => { // A music box
    pen.box(red, -0.092, 0.03, 0.184, 0.055, 0.008);
    pen.box(gold, -0.075, -0.045, 0.13, 0.07, 0.01);
    for (let i = 0; i < 10; i++) pen.disc(line, -0.062 + (i % 5) * 0.026, -0.03 + Math.floor(i / 5) * 0.034 + (i % 2) * 0.008, 0.006);
    for (let i = 0; i < 7; i++) pen.line(steel, 0.008, [-0.068 + i * 0.019, 0.026], [-0.068 + i * 0.019, 0.045 + i * 0.004]);
    pen.line(steel, 0.012, [0.055, -0.01], [0.092, -0.01], [0.092, -0.05]);
    pen.ball(red, 0.092, -0.056, 0.013);
    note(pen, pale, -0.03, -0.068, 0.022);
  },
  (pen, { red, pale }) => { // It beats too fast
    for (const [k, a] of [[0.092, 0.25], [0.077, 0.5]] as const) pen.at(0, 0, k, (p) => heart(p, withAlpha(red, a), 0));
    pen.at(0, 0, 0.06, (p) => heart(p, red, 0.12));
    pen.disc(pale, -0.026, -0.022, 0.011);
    for (const a of [-2.6, -2.2, -0.9, -0.5]) pen.line(pale, 0.009, polar(0.088, a), polar(0.108, a));
  },
  (pen, { glow, steel, gold, line }) => { // A lamp for a heart
    for (let i = 0; i < 8; i++) pen.line(gold, 0.01, polar(0.082, (i / 8) * TAU, 0, -0.02), polar(0.102, (i / 8) * TAU, 0, -0.02));
    pen.ball(glow, 0, -0.022, 0.062);
    for (const x of [-0.018, 0.018]) pen.line(line, 0.007, [x * 0.7, 0.036], [x, -0.012]);
    for (const x of [-0.018, 0, 0.018]) pen.stroke(line, 0.007, (c) => c.arc(x, -0.022, 0.011, 0, TAU));
    pen.box(steel, -0.026, 0.036, 0.052, 0.045, 0.006);
    for (const y of [0.05, 0.065]) pen.line(line, 0.006, [-0.026, y], [0.026, y]);
  },
  (pen, { red, pale, line }) => { // A plaster holds it together
    pen.at(0, 0, 0.088, (p) => heart(p, red, 0.1));
    pen.line(line, 0.01, [0.008, -0.04], [-0.016, -0.012], [0.016, 0.012], [-0.006, 0.05]);
    for (const a of [0.6, -0.6]) pen.at(0.006, 0.006, 1, (p) => {
      p.box(pale, -0.056, -0.015, 0.112, 0.03, 0.014, 0.005);
      for (const x of [-0.008, 0.008]) p.disc(line, x, 0, 0.003);
    }, a);
  },
  (pen, { leaf, red, pale, gold }) => { // Something grows
    pen.curve(leaf, 0.014, [[0, 0.05], [0.006, 0.0], [-0.004, -0.045]]);
    for (const [s, y] of [[-1, 0.012], [1, -0.008]]) pen.ball(leaf, s * 0.036, y, 0.036, 0.016, s * -0.5);
    for (let i = 0; i < 6; i++) pen.disc(pale, ...polar(0.028, (i / 6) * TAU, -0.004, -0.06), 0.019);
    pen.disc(gold, -0.004, -0.06, 0.017);
    pen.poly(red, [[-0.05, 0.045], [0.05, 0.045], [0.036, 0.1], [-0.036, 0.1]]);
  },
  (pen, { steel, gold, line, pale }, look) => { // The cat has found a warm place
    const fur = distinct(line, [toned(look, near(look, 28, 0.5), 0.6), pale], 70);
    pen.ball(fur, 0, 0.034, 0.09, 0.055);
    pen.curve(lerpColor(fur, line, 0.4), 0.012, [[0.085, 0.03], [0.05, 0.078], [-0.03, 0.074]]);
    for (const s of [-1, 1]) pen.poly(fur, [[-0.035 + s * 0.034, -0.005], [-0.035 + s * 0.03, -0.05], [-0.035 + s * 0.006, -0.028]], 0.006);
    pen.ball(fur, -0.035, 0.012, 0.042, 0.036);
    for (const s of [-1, 1]) pen.arc(line, 0.007, -0.035 + s * 0.017, 0.006, 0.01, 0.2, Math.PI - 0.2);
    pen.line(steel, 0.01, [-0.1, -0.09], [0.1, -0.09]);
    for (const x of [-0.06, 0, 0.06]) pen.disc(gold, x, -0.09, 0.012);
  },
  (pen, { gold, line, pale, red }) => { // It runs like a clock
    pen.ball(gold, 0, 0, 0.09);
    pen.ball(pale, 0, 0, 0.07, 0.07, 0, 0.006);
    for (let i = 0; i < 12; i++) pen.disc(line, ...polar(0.057, (i / 12) * TAU), i % 3 ? 0.004 : 0.008);
    pen.line(line, 0.012, [0, 0], [-0.024, -0.03]);
    pen.line(line, 0.009, [0, 0], [0.038, -0.022]);
    pen.at(0, 0.004, 0.016, (p) => heart(p, red, 0));
  },
  (pen, { steel, glow, gold, pale }) => { // Lightning between two poles
    for (const s of [-1, 1]) {
      pen.box(steel, s * 0.07 - 0.012, -0.02, 0.024, 0.11, 0);
      pen.ball(gold, s * 0.07, -0.036, 0.026);
    }
    pen.poly(glow, [[0.012, -0.09], [-0.038, 0.012], [-0.006, 0.012], [-0.018, 0.09], [0.038, -0.022], [0.006, -0.022], [0.03, -0.09]], 0.006);
    for (const s of [-1, 1]) for (const a of [-0.6, 0, 0.6]) pen.line(pale, 0.007, polar(0.032, a - Math.PI / 2, s * 0.07, -0.036), polar(0.045, a - Math.PI / 2, s * 0.07, -0.036));
  },
];
const BUSY = 0.125;

/** The open chest with its door on the left */
function chest(pen: Pen, style: Style, look: Look, metal: Metal, y: number, beat: Beat) {
  const { inside, line, gold } = style;
  pen.at(0, y, 1, (p) => {
    p.box(inside, -BUSY, -BUSY, BUSY * 2, BUSY * 2, 0.02, 0.012);
    p.stroke(metal.accent, 0.012, (c) => c.roundRect(-BUSY - 0.008, -BUSY - 0.008, BUSY * 2 + 0.016, BUSY * 2 + 0.016, 0.026));
    beat(p, style, look);
    const door: Dot[] = [[-BUSY - 0.01, -BUSY], [-BUSY - 0.13, -BUSY - 0.045], [-BUSY - 0.13, BUSY + 0.045], [-BUSY - 0.01, BUSY]];
    p.poly(metal.light, door);
    p.poly(metal.base, [[-BUSY - 0.03, -BUSY + 0.03], [-BUSY - 0.112, -BUSY - 0.002], [-BUSY - 0.112, BUSY + 0.002], [-BUSY - 0.03, BUSY - 0.03]], 0.006);
    p.disc(gold, -BUSY - 0.095, 0, 0.012);
    for (const s of [-1, 1]) p.line(line, 0.012, [-BUSY - 0.008, s * 0.08 - 0.012], [-BUSY - 0.008, s * 0.08 + 0.012]);
  });
}

// ── The staff ─────────

const POSES = {
  repair: { hip: [0, -0.46], neck: [0.04, -0.77], hands: [[0.24, -0.98], [0.32, -0.86]], feet: [[-0.1, 0], [0.09, 0]], arms: [-1, 1], mood: 'smile' },
  listen: { hip: [0, -0.45], neck: [0.05, -0.75], hands: [[0.1, -0.5], [0.33, -0.92]], feet: [[-0.13, 0], [0.09, 0]], arms: [-1, 1], mood: 'shut' },
  find: { hip: [0, -0.46], neck: [0, -0.77], hands: [[-0.04, -0.56], [0.31, -0.93]], feet: [[-0.1, 0], [0.1, 0]], arms: [-1, 1], mood: 'open' },
  light: { hip: [0, -0.46], neck: [0.02, -0.77], hands: [[-0.14, -0.48], [0.26, -1.06]], feet: [[-0.09, 0], [0.09, 0]], arms: [1, 1], mood: 'laugh' },
  write: { hip: [0, -0.46], neck: [0.01, -0.77], hands: [[0.16, -0.6], [0.2, -0.64]], feet: [[-0.08, 0], [0.08, 0]], arms: [1, 1], mood: 'smile' },
} satisfies Record<string, Pose>;
type Job = keyof typeof POSES;
const TOOLS: Record<Job, (style: Style, look: Look) => Extras> = {
  repair: ({ steel, red }) => ({ held: [null, (h) => {
    h.limb(red, [[-0.03, 0.03], [0.04, -0.03]], [0.022, 0.022], 0.015);
    h.line(steel, 0.02, [0.04, -0.03], [0.14, -0.11]);
  }] }),
  listen: ({ steel, line }) => ({
    held: [null, (h) => h.ball(steel, 0.03, -0.02, 0.045, 0.045, 0, 0.016)],
    chest: (p) => p.curve(line, 0.018, [[0.02, -0.04], [0.12, 0.12], [0.22, 0.1], [0.3, -0.06], [0.31, -0.14]]),
  }),
  find: ({ steel, gold }) => ({ held: [null, (h) => {
    h.line(steel, 0.02, [0, 0], [0.1, -0.06]);
    h.ball(gold, 0.13, -0.08, 0.035, 0.035, 0, 0.012);
  }] }),
  light: ({ steel, glow }) => ({ held: [null, (h) => {
    h.poly(withAlpha(glow, 0.45), [[0.08, -0.02], [0.42, 0.1], [0.36, 0.36]], 0);
    h.limb(steel, [[-0.04, -0.05], [0.08, 0.03]], [0.026, 0.036], 0.014);
  }] }),
  write: ({ pale, line, steel }) => ({ held: [null, (h) => {
    h.box(pale, -0.02, -0.16, 0.19, 0.22, 0.015, 0.014);
    h.box(steel, 0.04, -0.18, 0.07, 0.035, 0.01, 0.01);
    h.line(line, 0.012, [0.01, -0.05], [0.05, -0.05], [0.065, -0.1], [0.085, -0.02], [0.1, -0.05], [0.14, -0.05]);
  }] }),
};
const JOBS: readonly Job[] = ['repair', 'listen', 'find', 'light', 'write'];

/** The tin can that makes one heart run */
function tin(pen: Pen, { steel, red, line, pale }: Style, x: number, size: number) {
  pen.at(x, 0, size, (p) => {
    for (const s of [-1, 1]) p.ball(line, s * 0.22, -0.06, 0.09, 0.08, 0, 0.03);
    p.box(steel, -0.32, -0.95, 0.64, 0.87, 0.03);
    p.flat(red, -0.32, -0.72, 0.64, 0.42);
    p.ball(lerpColor(steel, pale, 0.5), 0, -0.95, 0.32, 0.08);
    p.poly(red, [[0, -1.06], [-0.24, -1.24], [-0.24, -0.96]], 0.03);
    p.poly(red, [[0, -1.06], [0.24, -1.24], [0.24, -0.96]], 0.03);
    for (const s of [-1, 1]) {
      p.arc(pale, 0.04, s * 0.13, -0.55, 0.07, Math.PI, TAU);
      for (const k of [-1, 0, 1]) p.line(pale, 0.025, [s * 0.13 + k * 0.06, -0.62], [s * 0.13 + k * 0.1, -0.68]);
    }
    p.arc(pale, 0.04, 0, -0.46, 0.09, 0.3, Math.PI - 0.3);
  }, 0, false, 0.04);
}

// scheme-mode: semantic
export const robotHeartRepair: PatternGenerator = {
  name: 'robot-heart-repair',
  displayName: 'Robot Heart Repair',
  description: 'A clinic for robots with heart trouble: chest doors stand open, gears skip a beat, a bird nests in screws, one heart is a music box, another races when a tin can passes, and wires lead from hand to hand.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const robotSize = getParam(options, paramDefs, 'robotSize');
    const wiring = getParam(options, paramDefs, 'wiring');
    const clinic = getParam(options, paramDefs, 'clinic');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.57, 135);
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights, single } = look;
    const [slideX, slideY, firstModel, firstHeart, firstHue, strideRoll] = rolls(rand, 6);
    const cellAt = forkPlaces(rand);
    const crewAt = forkPlaces(rand);
    const wireAt = forkPlaces(rand);
    const stride = pick([1, 3, 7, 9], strideRoll);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.01);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [0.92, 1.22];
    const offX = (slideX - 0.5) * across;
    const offY = 0.4 + (slideY - 0.5) * 0.24;
    const reach = halfX + 0.1;
    const line = lerpColor(ink, brights[0], 0.05);
    const metals = brights.map((color): Metal => {
      const level = single ? 0.5 : night ? 0.52 : 0.46;
      const base = toned(look, lerpColor(color, lerpColor(ink, pale, 0.55), 0.14), level);
      return { base, light: toned(look, base, level + 0.17), dark: toned(look, base, level - 0.14), accent: single ? toned(look, color, 0.82) : near(look, 45, 0.74) };
    });
    const style: Style = {
      line,
      pale,
      gold: single ? toned(look, brights[0], 0.78) : near(look, 45, 0.72),
      red: single ? toned(look, brights[0], 0.6) : near(look, 6, 0.42),
      inside: lerpColor(ink, pale, night ? 0.04 : 0.1),
      glow: single ? pale : lerpColor(near(look, 48, 0.86), pale, 0.25),
      leaf: toned(look, single ? brights[0] : near(look, 130, 0.5), 0.55),
      steel: lerpColor(pale, line, 0.3),
    };
    const { gold, red, steel, glow } = style;

    const [topRow, lowRow] = [Math.floor((-halfY - offY) / down), Math.ceil((halfY - offY) / down) + 1];
    for (let row = topRow; row <= lowRow; row++) {
      const floor = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const hue = brights[wrap(row * 2 + Math.floor(firstHue * brights.length), brights.length)];
      const wall = night ? toned(look, hue, 0.17) : toned(look, lerpColor(pale, hue, single ? 0.22 : 0.42), single ? 0.84 : 0.8);
      const lower = night ? toned(look, hue, 0.24) : lerpColor(wall, hue, 0.26);
      const top = floor - down + 0.11;
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      pen.box(wall, -reach, top, reach * 2, down, 0, 0);
      pen.box(lower, -reach, floor - 0.38, reach * 2, 0.4, 0, 0);
      for (let i = Math.floor((-reach - shift) / 0.115); shift + i * 0.115 < reach; i++) pen.line(wall, 0.007, [shift + i * 0.115, floor - 0.37], [shift + i * 0.115, floor]);
      pen.line(wall, 0.007, [-reach, floor - 0.19], [reach, floor - 0.19]);
      // One line of beats runs along the whole wall
      const beatY = floor - 0.62;
      const trail: Dot[] = [];
      for (let col = from; col <= to; col++) {
        const x = shift + (col + 0.5) * across;
        for (const [dx, dy] of [[-0.2, 0], [-0.1, 0], [-0.07, -0.05], [-0.035, 0.03], [0, -0.17], [0.035, 0.1], [0.065, -0.03], [0.09, 0], [0.2, 0]]) trail.push([x + dx, beatY + dy]);
      }
      pen.line(night ? toned(look, hue, 0.36) : lerpColor(wall, pale, 0.72), 0.03, ...trail);
      pen.box(steel, -reach, floor - 0.392, reach * 2, 0.02, 0);
      // Floor of checks
      pen.box(night ? toned(look, hue, 0.12) : lerpColor(line, hue, 0.3), -reach, floor - 0.005, reach * 2, 0.116, 0, 0);
      for (let i = Math.floor((-reach - shift) / 0.1) - 1; shift + i * 0.1 < reach; i++) pen.facet(lerpColor(steel, hue, 0.25), [shift + (i + 0.5) * 0.1, floor + 0.05 * wrap(i, 2)], [shift + (i + 1.5) * 0.1, floor + 0.05 * wrap(i, 2)], [shift + (i + 1.5) * 0.1, floor + 0.05 * wrap(i, 2) + 0.05], [shift + (i + 0.5) * 0.1, floor + 0.05 * wrap(i, 2) + 0.05]);
      pen.box(steel, -reach, floor + 0.1, reach * 2, 0.02, 0);

      const patientOf = (col: number) => {
        const serial = wrap(col + row * 3, 10);
        const [hueRoll, stoop] = rolls(cellAt(row, col), 2);
        const model = MODELS[wrap(serial * stride + Math.floor(firstModel * 10), 10)];
        const h = model.body[1];
        const x = shift + col * across;
        const place = ([px, py]: Dot): Dot => [x + px * robotSize, floor + py * robotSize];
        const shoulder = -FEET - h + 0.075;
        const lift = wrap(col, 2) ? 0.02 : -0.05;
        return {
          serial, model, x, place, shoulder, stoop,
          metal: metals[wrap(col * 2 + row + Math.floor(hueRoll * 2), metals.length)],
          beat: wrap(serial * stride + Math.floor(firstHeart * 10), 10),
          heartY: -FEET - h * 0.53,
          left: [-model.body[0] - 0.105, shoulder + 0.2 + lift] as Dot,
          right: [model.body[0] + 0.125, shoulder + 0.14 - lift] as Dot,
        };
      };
      const cable = (color: string, points: readonly Dot[], wide = 0.02) => {
        pen.curve(deep(look, color, 0.6), wide + 0.012, points);
        pen.curve(color, wide, points);
      };
      const wires = [red, gold, distinct(wall, [...metals.map(({ base }) => base), line], 90)].map((color) => distinct(wall, [color, line], 60));

      // Lamps hang between the patients. Wires go from the lamps to the hands.
      for (let col = from; col <= to; col++) {
        const [me, next] = [patientOf(col), patientOf(col + 1)];
        const [a, b, c1] = rolls(wireAt(row, col), 3);
        const lampX = shift + (col + 0.5) * across;
        const lampY = top + 0.17 + a * 0.06;
        const [p, q] = [me.place(me.right), next.place(next.left)];
        const sag = 0.05 + b * 0.05 + wiring * 0.11;
        cable(wires[wrap(col, 3)], [[lampX - 0.02, lampY], [lampX - 0.13, lampY + 0.12], [p[0] + 0.05, mix(lampY, p[1], 0.6)], p]);
        if (c1 < wiring) cable(wires[wrap(col + 1, 3)], [[lampX + 0.02, lampY], [lampX + 0.12 + b * 0.05, lampY + 0.16], [q[0] - 0.04, mix(lampY, q[1], 0.62)], q]);
        cable(wires[wrap(col + 2, 3)], [p, [mix(p[0], q[0], 0.3), mix(p[1], q[1], 0.3) + sag], [mix(p[0], q[0], 0.7), mix(p[1], q[1], 0.7) + sag], q]);
        if (b < wiring * 0.9) cable(wires[wrap(col, 3)], [me.place([0.06, me.heartY]), me.place([me.model.body[0] + 0.02, me.heartY + 0.1]), [mix(p[0], q[0], 0.5), floor - 0.09], next.place([-next.model.body[0], next.heartY + 0.17]), next.place([-0.02, next.heartY + 0.08])], 0.016);
        pen.line(line, 0.012, [lampX, top], [lampX, lampY - 0.06]);
        for (const r of [0.2, 0.14]) pen.disc(withAlpha(glow, night ? 0.14 : 0.3), lampX, lampY + 0.02, r);
        pen.ball(glow, lampX, lampY + 0.02, 0.058);
        pen.form(metals[wrap(col + 1, metals.length)].base, (c) => {
          c.moveTo(lampX - 0.115, lampY + 0.012);
          c.quadraticCurveTo(lampX - 0.09, lampY - 0.075, lampX, lampY - 0.08);
          c.quadraticCurveTo(lampX + 0.09, lampY - 0.075, lampX + 0.115, lampY + 0.012);
          c.closePath();
        });
      }

      for (let col = from; col <= to; col++) {
        const { model, x, metal, beat, heartY, shoulder, left, right, stoop } = patientOf(col);
        const mood: Feeling = beat === 3 ? 'love' : beat === 7 ? 'sleepy' : beat === 0 || beat === 5 || stoop < 0.2 ? 'worried' : 'glad';
        pen.disc(withAlpha(line, 0.25), x, floor + 0.004, 0.25 * robotSize, 0.022);
        pen.at(x, floor, robotSize, (spot) => {
          const [w] = model.body;
          drawRobot(spot, style, model, metal, mood);
          chest(spot, style, look, metal, heartY, HEARTS[beat]);
          arm(spot, style, metal.accent, [-w - 0.005, shoulder], [-w - 0.115, shoulder + 0.05], left);
          arm(spot, style, metal.accent, [w + 0.005, shoulder], [w + 0.1, shoulder + 0.02], right);
          if (beat === 2) for (const [nx, ny, k] of [[0.16, 0.12, 0.04], [0.24, 0.2, 0.032]]) note(spot, distinct(wall, [red, line], 90), w + nx - 0.06, shoulder - ny, k);
          if (beat === 3) for (const [nx, ny, k] of [[0.02, 0.2, 0.03], [0.1, 0.3, 0.04]]) spot.at(w + nx, shoulder - ny, k, (p) => heart(p, red, 0.16));
        });
      }
      // Doctors and nurses stand before the patients
      for (let col = from; col <= to; col++) {
        const { x, beat, serial } = patientOf(col);
        const own = crewAt(row, col, 1);
        const [here] = rolls(own, 1);
        if (beat === 3) pen.at(0, floor + 0.03, 1, (spot) => tin(spot, style, x + 0.36, 0.17));
        else if (here < clinic) {
          const wear = wearOf(look, own, lower, brights.map((color) => toned(look, color, 0.5)));
          const job: Job = beat === 1 ? 'find' : JOBS[wrap(serial * 2 + col, JOBS.length)];
          const coat = distinct(wear.skin, [pale, toned(look, near(look, 170, 0.6), 0.66)], 40);
          pen.at(x + 0.355, floor + 0.035, 0.43, (p) => drawPerson(p, { ...wear, top: coat, cloth: 0, trim: red, sleeve: 0.95, hat: wrap(serial, 3) === 0 ? 'helmet' : wrap(serial, 3) === 1 ? 'none' : 'band', hatColor: wrap(serial, 3) === 0 ? distinct(wear.hair, [toned(look, near(look, 170, 0.6), 0.6), pale], 60) : red }, POSES[job], TOOLS[job](style, look)), 0, true, 0.024);
        }
      }
    }
    ctx.restore();
  },
};
