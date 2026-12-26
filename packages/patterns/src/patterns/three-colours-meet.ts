import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shapeSize', label: 'Shape Size', min: 0.75, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'mixing', label: 'Mixing', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'meeting', label: 'Meeting', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.75 }),
];


const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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

/** The far half of a figure that is only a few pixels tall needs no fingers. */
function drawTinyPerson(pen: Pen, wear: Wear, { hip, neck, hands, feet }: Pose) {
  const { skin, top, low, hair, hat, hatColor, shoe } = wear;
  for (const foot of feet) pen.line(wear.legs === 'bare' ? skin : low, 0.1, hip, foot);
  for (const foot of feet) pen.disc(shoe, foot[0], foot[1], 0.06, 0.04);
  for (const hand of hands) pen.line(top, 0.075, [neck[0], neck[1] + 0.06], hand);
  pen.line(top, 0.17, [neck[0], neck[1] + 0.08], hip);
  const [x, y] = [neck[0] + (neck[0] - hip[0]) * 0.3, neck[1] - 0.12];
  pen.disc(hair, x, y - 0.02, 0.125);
  pen.disc(skin, x, y + 0.02, 0.1);
  if (hat !== 'none') pen.flat(hatColor, x - 0.13, y - 0.13, 0.26, 0.09, 0.04);
}

const person = (pen: Pen, x: number, y: number, size: number, wear: Wear, pose: Pose, mirror = false, extra?: Extras, turn = 0) =>
  pen.at(x, y, size, (p) => (p.pixel < 17 ? drawTinyPerson(p, wear, pose) : drawPerson(p, wear, pose, extra)), turn, mirror, 0.045);

/** The drawing plane of a pattern: the middle of the canvas is its origin. */
function stage(ctx: Ctx, options: PatternOptions, look: Look, share: number, smallest: number, granularity: number, rim: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

// ── Colours that mix like paint ─────────

const apart = (a: string, b: string) => {
  const [p, q] = [hexToRgb(a), hexToRgb(b)];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
};

/** Red, yellow and blue, or the three colours of the palette that come closest */
function threeOf(look: Look): string[] {
  const { brights, single, night } = look;
  const steps = night ? [0.5, 0.8, 0.36] : [0.42, 0.7, 0.24];
  if (single) return steps.map((step) => lerpColor(look.ink, look.pale, step));
  const found: string[] = [];
  [4, 48, 215].forEach((hue, i) => {
    const free = brights.filter((color) => found.every((other) => apart(color, other) > 70));
    found.push(free.length ? nearestHue(free, hue) : toned(look, brights[0], steps[i]));
  });
  return found.map((color) => (contrastRatio(color, look.bg) < 1.45 ? toned(look, color, night ? 0.6 : 0.62) : color));
}

/** Two paints meet halfway round the colour wheel: orange, green or violet. */
function halfway(a: string, b: string): string {
  const [p, q] = [rgbToHsl(...hexToRgb(a)), rgbToHsl(...hexToRgb(b))].sort((one, other) => one.h - other.h);
  const gap = q.h - p.h;
  // Red and blue are nearly opposite, they always meet in violet and never in green
  const back = gap > 180 || (gap > 144 && p.h < 36);
  const hue = Math.min(p.s, q.s) < 6 ? (p.s > q.s ? p.h : q.h) : wrap((p.h + q.h) / 2 + (back ? 180 : 0), 360);
  const strong = back || (hue > 70 && hue < 170);
  return rgbToHex(...hslToRgb(hue, Math.min(88, ((p.s + q.s) / 2) * (strong ? 0.68 : 1)), ((p.l + q.l) / 2) * (strong ? 0.94 : 1.04)));
}

/** What two or three paints become. All three together are brown. */
function blended(look: Look, colors: readonly string[], strength: number): string {
  const [a, b] = colors;
  if (colors.length > 2) {
    const middle = lerpColor(lerpColor(a, b, 0.5), colors[2], 1 / 3);
    return look.single || !hasWarmth(colors) ? deep(look, middle, 0.45) : toned(look, lerpColor(middle, '#7a4522', 0.75), look.night ? 0.42 : 0.36);
  }
  const mixed = halfway(a, b);
  const clear = distinct(a, [mixed, light(look, mixed, 0.3), deep(look, mixed, 0.35)], 46);
  const other = distinct(b, [clear, light(look, clear, 0.3), deep(look, clear, 0.35)], 46);
  return lerpColor(lerpColor(a, b, 0.5), other, strength);
}

// ── Soft shapes with faces ─────────

type Feel = 'smile' | 'laugh' | 'shy' | 'cross' | 'sleep' | 'whistle' | 'wonder' | 'worry';

interface Soft {
  x: number;
  y: number;
  r: number;
  color: string;
  /** 0 round, 1 square, 2 triangle, 3 pebble */
  shape: number;
}

function outline(ctx: Ctx, { x, y, r, shape }: Soft) {
  const kind = wrap(shape, 4);
  if (kind === 0) ctx.ellipse(x, y, r, r, 0, 0, TAU);
  else if (kind === 1) ctx.roundRect(x - r * 0.92, y - r * 0.86, r * 1.84, r * 1.86, r * 0.36);
  else if (kind === 2) {
    ctx.moveTo(x - r * 0.3, y - r * 0.86);
    ctx.quadraticCurveTo(x, y - r * 1.3, x + r * 0.3, y - r * 0.86);
    ctx.lineTo(x + r * 1.06, y + r * 0.52);
    ctx.quadraticCurveTo(x + r * 1.24, y + r, x + r * 0.76, y + r);
    ctx.lineTo(x - r * 0.76, y + r);
    ctx.quadraticCurveTo(x - r * 1.24, y + r, x - r * 1.06, y + r * 0.52);
    ctx.closePath();
  } else traceSmooth(ctx, [[x - r * 0.5, y - r * 0.86], [x + r * 0.55, y - r * 0.8], [x + r * 1.02, y + r * 0.1], [x + r * 0.7, y + r * 0.92], [x - r * 0.62, y + r * 0.94], [x - r * 1.04, y + r * 0.12]]);
}

interface Meeting {
  pen: Pen;
  look: Look;
  three: readonly string[];
  mixed: (...colors: string[]) => string;
  /** Half the distance between two shapes of radius one */
  half: number;
  shape: number;
  tint: number;
  white: string;
  line: string;
}

const markOn = (look: Look, color: string) => contrastingColor(color, [look.ink, look.pale]);

function face({ look }: Meeting, pen: Pen, x: number, y: number, size: number, color: string, feel: Feel, glance = 0) {
  const mark = markOn(look, color);
  const rose = lerpColor(color, near(look, 4, 0.55), 0.55);
  const blush = look.single || apart(rose, color) < 34 ? lerpColor(color, mark, 0.2) : rose;
  pen.at(x, y, size, (p) => {
    for (const s of [-1, 1]) {
      const ex = s * 0.36 + glance * 0.14;
      if (feel === 'sleep' || feel === 'laugh') p.arc(mark, 0.09, ex, feel === 'sleep' ? -0.04 : 0.08, 0.14, feel === 'sleep' ? 0.2 : Math.PI + 0.2, feel === 'sleep' ? Math.PI - 0.2 : TAU - 0.2);
      else p.disc(mark, ex, 0, 0.095, feel === 'wonder' ? 0.16 : 0.13);
      if (feel === 'cross') p.line(mark, 0.09, [s * 0.52, -0.36], [s * 0.2, -0.2]);
      if (feel === 'worry') p.line(mark, 0.07, [s * 0.5, -0.2], [s * 0.24, -0.34]);
      if (feel !== 'cross') p.disc(blush, s * 0.66 + glance * 0.1, 0.24, 0.17, 0.11);
    }
    const mx = glance * 0.14;
    if (feel === 'laugh') p.form(mark, (c) => {
      c.moveTo(mx - 0.24, 0.22);
      c.lineTo(mx + 0.24, 0.22);
      c.quadraticCurveTo(mx + 0.2, 0.55, mx, 0.55);
      c.quadraticCurveTo(mx - 0.2, 0.55, mx - 0.24, 0.22);
    }, 0);
    else if (feel === 'whistle' || feel === 'wonder') p.disc(mark, mx, 0.34, 0.09, 0.11);
    else if (feel === 'cross') p.disc(mark, mx, 0.36, 0.17, 0.13);
    else if (feel === 'worry') p.arc(mark, 0.08, mx, 0.48, 0.15, Math.PI + 0.3, TAU - 0.3);
    else if (feel === 'shy') p.arc(mark, 0.08, mx, 0.24, 0.1, 0.2, Math.PI - 0.2);
    else p.arc(mark, 0.09, mx, 0.16, 0.2, 0.3, Math.PI - 0.3);
  }, 0, false, 0);
}

const arm = ({ line }: Meeting, pen: Pen, ...points: Dot[]) => pen.curve(line, 0.024, points);

/** Feet reach the ground at y = 0 */
function legs({ line }: Meeting, pen: Pen, { x, y, r }: Soft, step = 0) {
  for (const s of [-1, 1]) {
    const [hip, foot] = [x + s * r * 0.36, x + s * (r * 0.36 + step)];
    pen.line(line, 0.024, [hip, y + r * 0.8], [foot, -0.012], [foot + 0.05, -0.012]);
  }
}

/** Shapes lie over each other like sheets of coloured glass, and every overlap gets its own tone. */
function overlap({ mixed }: Meeting, pen: Pen, softs: readonly Soft[]) {
  const { ctx } = pen;
  for (const soft of softs) pen.form(soft.color, (c) => outline(c, soft), 0);
  // First where two of them meet, then where three do
  for (const depth of [2, 3]) {
    const inside = (chain: readonly Soft[], from: number) => {
      for (let i = from; i < softs.length; i++) {
        const next = [...chain, softs[i]];
        if (chain.some(({ x, y, r }) => Math.hypot(softs[i].x - x, softs[i].y - y) > (softs[i].r + r) * 1.3)) continue;
        ctx.save();
        ctx.beginPath();
        outline(ctx, chain[chain.length - 1]);
        ctx.clip();
        if (next.length < depth) inside(next, i + 1);
        else {
          const colors = [...new Set(next.map(({ color }) => color))];
          ctx.beginPath();
          outline(ctx, softs[i]);
          ctx.fillStyle = colors.length > 1 ? mixed(...colors) : colors[0];
          ctx.fill();
        }
        ctx.restore();
      }
    };
    softs.forEach((soft, i) => inside([soft], i + 1));
  }
}

const HIGH = 0.13;
/** Two shapes that hold each other, and somebody new between them */
function couple(m: Meeting, a: string, b: string, feels: readonly [Feel, Feel, Feel], r = 0.28) {
  const { pen, half, shape } = m;
  const left: Soft = { x: -r * half, y: -HIGH - r, r, color: a, shape };
  const right: Soft = { x: r * half, y: -HIGH - r, r, color: b, shape: shape + 1 };
  const both = m.mixed(a, b);
  for (const soft of [left, right]) legs(m, pen, soft);
  overlap(m, pen, [left, right]);
  const portrait = (soft: Soft, s: number, feel: Feel) => {
    // A triangle has its room further down
    const pointed = wrap(soft.shape, 4) === 2;
    face(m, pen, soft.x + s * r * (pointed ? 0.32 : 0.42), soft.y + r * (pointed ? 0.24 : -0.2), r * (pointed ? 0.5 : 0.56), soft.color, feel, s * -0.8);
  };
  portrait(left, -1, feels[0]);
  portrait(right, 1, feels[1]);
  const small = r * Math.max(0.24, Math.min(0.46, (1 - half) * 0.98));
  face(m, pen, 0, left.y + r * 0.06, small, both, feels[2]);
  return { left, right, r, both, small, y: left.y };
}

const STORIES: readonly ((m: Meeting) => void)[] = [
  (m) => { // They shake hands, and somebody is there at once
    const [red, yellow] = m.three;
    const { left, right, r, y } = couple(m, red, yellow, ['laugh', 'smile', 'laugh']);
    arm(m, m.pen, [left.x - r * 0.6, y + r * 0.42], [left.x - r * 0.1, y + r * 0.72], [0, y + r * 0.62]);
    arm(m, m.pen, [right.x + r * 0.6, y + r * 0.42], [right.x + r * 0.1, y + r * 0.72], [0, y + r * 0.62]);
    for (const [a, k] of [[-1.95, 0.2], [-1.57, 0.24], [-1.19, 0.2]]) m.pen.line(m.line, 0.02, polar(0.11, a, 0, y - r * 0.85), polar(k, a, 0, y - r * 0.85));
  },
  (m) => { // Green is a shy baby
    const [, yellow, blue] = m.three;
    const { left, right, r, y, small } = couple(m, yellow, blue, ['smile', 'smile', 'shy']);
    for (const s of [-1, 1]) m.pen.line(m.line, 0.014, [s * small * 0.7, y + r * 0.44], [s * small * 0.5, y + r * 0.26]);
    arm(m, m.pen, [left.x - r * 0.8, y + r * 0.3], [left.x - r * 0.5, y + r * 0.8], [-0.02, y + r * 0.76]);
    arm(m, m.pen, [right.x + r * 0.8, y + r * 0.3], [right.x + r * 0.5, y + r * 0.8], [0.02, y + r * 0.76]);
  },
  (m) => { // Violet has opinions
    const [red, , blue] = m.three;
    const { left, right, r, y, both } = couple(m, red, blue, ['wonder', 'worry', 'cross']);
    const { pen } = m;
    arm(m, pen, [0.02, y + r * 0.45], [0.1, y + r * 0.2], [0.1, y - r * 0.55]);
    pen.disc(m.line, 0.1, y - r * 0.58, 0.021);
    pen.form(both, (c) => {
      c.roundRect(-0.13, y - r * 1.95, 0.42, 0.2, 0.09);
      c.moveTo(0, y - r * 1.95 + 0.17);
      c.lineTo(0.01, y - r * 1.02);
      c.lineTo(0.09, y - r * 1.95 + 0.17);
    }, 0);
    const mark = markOn(m.look, both);
    pen.line(mark, 0.022, ...Array.from({ length: 7 }, (_, i): Dot => [-0.06 + i * 0.047, y - r * 1.95 + (i % 2 ? 0.07 : 0.13)]));
    arm(m, pen, [left.x - r * 0.85, y + r * 0.3], [left.x - r * 1.15, y + r * 0.55], [left.x - r * 0.9, y + r * 0.75]);
    arm(m, pen, [right.x + r * 0.85, y + r * 0.3], [right.x + r * 1.15, y + r * 0.55], [right.x + r * 0.9, y + r * 0.75]);
  },
  (m) => { // The accident behind the door
    const { pen, look, three, line } = m;
    const [red, yellow] = three;
    const brown = m.mixed(...three);
    const wall = lerpColor(look.bg, look.night ? look.pale : look.ink, 0.16);
    pen.flat(wall, -0.08, -0.86, 0.52, 0.86, [0.26, 0.26, 0, 0]);
    pen.flat(deep(look, wall, look.night ? 0.5 : 0.55), -0.02, -0.79, 0.4, 0.79, [0.2, 0.2, 0, 0]);
    pen.blob(brown, [[-0.02, -0.02], [0.0, -0.3], [0.08, -0.48], [0.22, -0.44], [0.3, -0.2], [0.33, -0.01]], 0);
    for (const [a, b, r] of [[0.04, -0.6, 0.032], [0.13, -0.66, 0.022]]) pen.disc(brown, a, b, r);
    face(m, pen, 0.08, -0.3, 0.13, brown, 'worry', -0.6);
    const wood = lerpColor(three[2], look.pale, 0.12);
    pen.facet(wood, [0.17, -0.76], [0.5, -0.92], [0.5, 0.07], [0.17, 0]);
    pen.facet(light(look, wood, 0.25), [0.23, -0.66], [0.43, -0.75], [0.43, -0.48], [0.23, -0.44]);
    pen.facet(light(look, wood, 0.25), [0.23, -0.34], [0.43, -0.36], [0.43, -0.05], [0.23, -0.09]);
    pen.disc(yellow, 0.215, -0.39, 0.022);
    const guard: Soft = { x: -0.38, y: -HIGH - 0.25, r: 0.25, color: red, shape: m.shape };
    legs(m, pen, guard);
    overlap(m, pen, [guard]);
    face(m, pen, -0.42, -0.43, 0.16, red, 'whistle', -0.7);
    arm(m, pen, [-0.18, -0.32], [-0.08, -0.36], [-0.015, -0.42]);
    arm(m, pen, [-0.6, -0.32], [-0.68, -0.22], [-0.58, -0.17]);
    pen.disc(line, -0.72, -0.62, 0.025, 0.02);
    pen.curve(line, 0.018, [[-0.698, -0.62], [-0.698, -0.71], [-0.66, -0.69]]);
  },
  (m) => { // White waits to be asked
    const { pen, three, tint, line, white } = m;
    const [a, b] = [three[tint], three[(tint + 1) % 3]];
    pen.at(-0.24, 0, 0.8, (p) => {
      const pair = { ...m, pen: p };
      const { right, r, y } = couple(pair, a, b, ['laugh', 'smile', 'smile'], 0.27);
      arm(pair, p, [right.x + r * 0.8, y + r * 0.35], [right.x + r * 1.1, y + r * 0.6], [right.x + r * 0.85, y + r * 0.8]);
    });
    const guest: Soft = { x: 0.53, y: -HIGH - 0.17, r: 0.17, color: white, shape: 0 };
    legs(m, pen, guest, -0.02);
    pen.form(white, (c) => outline(c, guest), 0.02, line);
    face(m, pen, 0.52, -0.32, 0.11, white, 'shy', -0.6);
    arm(m, pen, [0.4, -0.22], [0.34, -0.2], [0.33, -0.27]);
    pen.line(line, 0.018, [0.33, -0.2], [0.33, -0.4]);
    for (let i = 0; i < 5; i++) pen.disc(three[2 - tint] === a ? b : three[2 - tint], ...polar(0.034, (i / 5) * TAU - 1.57, 0.33, -0.44), 0.024);
    pen.disc(white, 0.33, -0.44, 0.018);
  },
  (m) => { // All three at once
    const { pen, three, half, shape } = m;
    const r = 0.27;
    const d = r * half * 0.84;
    const low = -HIGH - r;
    const softs: Soft[] = [{ x: -d, y: low, r, color: three[0], shape }, { x: d, y: low, r, color: three[2], shape: shape * 2 + 1 }, { x: 0, y: low - d * 1.7, r, color: three[1], shape: 0 }];
    legs(m, pen, softs[0]);
    legs(m, pen, softs[1]);
    overlap(m, pen, softs);
    face(m, pen, -d - r * 0.42, low + r * 0.12, r * 0.5, three[0], 'laugh', 0.6);
    face(m, pen, d + r * 0.42, low + r * 0.12, r * 0.5, three[2], 'smile', -0.6);
    face(m, pen, 0, low - d * 1.7 - r * 0.38, r * 0.54, three[1], 'laugh');
    face(m, pen, 0, low - d * 0.56, r * 0.25, m.mixed(...three), 'wonder');
    arm(m, pen, [-r * 0.9, low - d * 1.7], [-r * 1.5, low - d * 2.1], [-r * 1.4, low - d * 2.7]);
    arm(m, pen, [r * 0.9, low - d * 1.7], [r * 1.5, low - d * 2.1], [r * 1.4, low - d * 2.7]);
  },
  (m) => { // Out with the pram
    const { pen, three, look, line } = m;
    const [, yellow, blue] = three;
    pen.at(-0.24, 0, 0.8, (p) => {
      const pair = { ...m, pen: p };
      const { right, r, y } = couple(pair, blue, yellow, ['smile', 'laugh', 'sleep'], 0.27);
      arm(pair, p, [right.x + r * 0.7, y + r * 0.4], [right.x + r * 1.2, y + r * 0.62], [right.x + r * 1.66, y + r * 0.34]);
    });
    const baby = m.mixed(yellow, blue);
    pen.line(line, 0.024, [0.25, -0.33], [0.36, -0.24]);
    pen.disc(baby, 0.5, -0.34, 0.115);
    face(m, pen, 0.5, -0.36, 0.075, baby, 'sleep');
    pen.form(three[0], (c) => {
      c.moveTo(0.33, -0.27);
      c.lineTo(0.68, -0.27);
      c.bezierCurveTo(0.68, -0.08, 0.36, -0.08, 0.33, -0.27);
    }, 0);
    pen.form(light(look, three[0], 0.3), (c) => {
      c.moveTo(0.52, -0.27);
      c.lineTo(0.68, -0.27);
      c.quadraticCurveTo(0.7, -0.5, 0.5, -0.51);
      c.quadraticCurveTo(0.61, -0.4, 0.52, -0.27);
    }, 0);
    for (const x of [0.42, 0.6]) {
      pen.ball(look.bg, x, -0.062, 0.05, 0.05, 0, 0.022);
      pen.disc(line, x, -0.062, 0.014);
    }
  },
  (m) => { // A long hug
    const [a, b] = [m.three[m.tint], m.three[(m.tint + 2) % 3]];
    const near = { ...m, half: m.half * 0.8 };
    const { left, right, r, y } = couple(near, a, b, ['sleep', 'sleep', 'sleep']);
    arm(m, m.pen, [left.x - r * 0.5, y + r * 0.5], [0, y + r * 0.74], [right.x + r * 0.5, y + r * 0.36]);
    arm(m, m.pen, [right.x + r * 0.4, y + r * 0.72], [0.02, y + r * 0.9], [left.x - r * 0.4, y + r * 0.68]);
  },
  (m) => { // Only the finger tips
    const { pen, three, tint, shape } = m;
    const [a, b] = [three[tint], three[(tint + 1) % 3]];
    const r = 0.23;
    const softs: Soft[] = [{ x: -0.42, y: -HIGH - r, r, color: a, shape }, { x: 0.42, y: -HIGH - r, r, color: b, shape: shape + 2 }];
    for (const soft of softs) legs(m, pen, soft);
    overlap(m, pen, softs);
    face(m, pen, -0.38, -0.42, 0.15, a, 'shy', 0.8);
    face(m, pen, 0.38, -0.38, 0.15, b, 'shy', -0.8);
    arm(m, pen, [-0.27, -0.27], [-0.16, -0.23], [-0.03, -0.31]);
    arm(m, pen, [0.27, -0.27], [0.16, -0.23], [0.03, -0.31]);
    const spark = m.mixed(a, b);
    pen.disc(spark, 0, -0.36, 0.062);
    face(m, pen, 0, -0.365, 0.045, spark, 'wonder');
    for (let i = 0; i < 5; i++) pen.line(spark, 0.018, polar(0.1, Math.PI * (1.1 + i * 0.2), 0, -0.36), polar(0.145, Math.PI * (1.1 + i * 0.2), 0, -0.36));
  },
  (m) => { // Up on the shoulders
    const { pen, three, tint, shape, half } = m;
    const [a, b] = [three[(tint + 1) % 3], three[tint]];
    const [r, s] = [0.29, 0.19];
    const base: Soft = { x: 0, y: -HIGH - r, r, color: a, shape: wrap(shape, 2) };
    const top: Soft = { x: 0.03, y: base.y - (r + s) * (0.5 + half * 0.44), r: s, color: b, shape: shape + 1 };
    legs(m, pen, base);
    overlap(m, pen, [base, top]);
    face(m, pen, 0, base.y + r * 0.22, r * 0.56, a, 'smile');
    face(m, pen, 0.03, top.y - s * 0.12, s * 0.6, b, 'laugh');
    arm(m, pen, [-r * 0.94, base.y + 0.02], [-r * 1.4, base.y - 0.08], [-s * 1.02, top.y + s * 0.5]);
    arm(m, pen, [r * 0.94, base.y + 0.02], [r * 1.4, base.y - 0.08], [s * 1.15, top.y + s * 0.5]);
    arm(m, pen, [-s * 0.8, top.y], [-s * 1.6, top.y - 0.06], [-s * 1.7, top.y - 0.2]);
    arm(m, pen, [s * 0.95, top.y], [s * 1.75, top.y - 0.06], [s * 1.85, top.y - 0.2]);
  },
  (m) => { // White has been asked
    const { pen, three, tint, white, line, look } = m;
    const a = three[tint];
    const r = 0.26;
    const pair: Soft[] = [{ x: -r * m.half, y: -HIGH - r, r, color: a, shape: m.shape }, { x: r * m.half, y: -HIGH - r, r, color: white, shape: 0 }];
    const child = light(look, a, 0.52);
    for (const soft of pair) legs(m, pen, soft);
    overlap({ ...m, mixed: () => child }, pen, pair);
    pen.stroke(line, 0.02, (c) => outline(c, pair[1]));
    face(m, pen, pair[0].x - r * 0.42, pair[0].y - r * 0.2, r * 0.54, a, 'laugh', 0.8);
    face(m, pen, pair[1].x + r * 0.42, pair[0].y - r * 0.2, r * 0.54, white, 'laugh', -0.8);
    face(m, pen, 0, pair[0].y + r * 0.1, r * Math.max(0.24, (1 - m.half) * 0.95), child, 'smile');
    arm(m, pen, [pair[1].x + r * 0.85, pair[1].y], [pair[1].x + r * 1.4, pair[1].y - 0.1], [pair[1].x + r * 1.35, pair[1].y - 0.27]);
    arm(m, pen, [pair[0].x - r * 0.9, pair[0].y], [pair[0].x - r * 1.4, pair[0].y - 0.1], [pair[0].x - r * 1.35, pair[0].y - 0.27]);
  },
  (m) => { // The party
    const { pen, three, tint, half, shape, line } = m;
    const r = 0.165;
    const d = r * 2 * mix(half, 1, 0.1);
    const softs = [-2, -1, 0, 1, 2].map((i): Soft => ({ x: i * d, y: -HIGH - r - (i % 2 ? 0.1 : 0), r, color: three[wrap(i + tint, 3)], shape: shape + i * 3 }));
    for (const soft of softs) legs(m, pen, soft, soft.y < -HIGH - r - 0.05 ? 0.03 : 0);
    overlap(m, pen, softs);
    softs.forEach((soft, i) => {
      face(m, pen, soft.x, soft.y - r * 0.12, r * 0.42, soft.color, (['laugh', 'smile', 'laugh', 'wonder', 'laugh'] as const)[i]);
      const top = soft.y - r * (wrap(soft.shape, 4) === 2 ? 1.02 : 0.84);
      pen.facet(three[wrap(i + tint, 3)], [soft.x - 0.055, top], [soft.x + 0.055, top], [soft.x + 0.01, top - 0.15]);
      pen.disc(m.white, soft.x + 0.01, top - 0.15, 0.021);
    });
    for (const s of [-1, 1]) arm(m, pen, [s * (d * 2 + r * 0.9), -HIGH - r], [s * (d * 2 + r * 1.5), -HIGH - r * 1.3], [s * (d * 2 + r * 1.5), -HIGH - r * 2.3]);
    pen.curve(line, 0.014, [[-0.66, -0.86], [-0.34, -0.76], [0, -0.74], [0.34, -0.76], [0.66, -0.86]]);
    [-0.52, -0.31, -0.1, 0.1, 0.31, 0.52].forEach((x, i) => {
      const y = -0.74 - x * x * 0.24;
      pen.facet(i % 2 ? m.mixed(three[i % 3], three[(i + 1) % 3]) : three[i % 3], [x - 0.06, y], [x + 0.06, y], [x, y + 0.105]);
    });
  },
  (m) => { // The dance
    const { pen, three, tint } = m;
    const [a, b] = [three[(tint + 1) % 3], three[(tint + 2) % 3]];
    pen.at(0, -0.02, 1, (p) => {
      const pair = { ...m, pen: p };
      const { left, right, r, y } = couple(pair, a, b, ['laugh', 'laugh', 'laugh'], 0.255);
      arm(pair, p, [left.x - r * 0.9, y], [left.x - r * 1.2, y - r * 0.9], [left.x - r * 0.7, y - r * 1.5]);
      arm(pair, p, [right.x + r * 0.9, y], [right.x + r * 1.2, y - r * 0.9], [right.x + r * 0.7, y - r * 1.5]);
      arm(pair, p, [-0.05, y - r * 0.5], [-0.07, y - r * 0.9], [-0.02, y - r * 1.2]);
    }, -0.13);
    for (const s of [-1, 1]) for (const k of [0, 1]) pen.arc(m.line, 0.017, 0, -0.38, 0.6 + k * 0.05, s < 0 ? Math.PI - 0.5 : -0.05, s < 0 ? Math.PI + 0.05 : 0.5);
  },
  (m) => { // Afterwards everybody sleeps
    const { pen, three, tint, half, line } = m;
    const r = 0.235;
    const softs: Soft[] = [{ x: -r * 2 * half, y: -r, r, color: three[tint], shape: 0 }, { x: r * 2 * half, y: -r, r, color: three[(tint + 1) % 3], shape: 3 }, { x: 0, y: -r * 1.15, r: r * 1.1, color: three[(tint + 2) % 3], shape: 0 }];
    overlap(m, pen, softs);
    face(m, pen, softs[0].x - r * 0.34, -r * 1.05, r * 0.5, softs[0].color, 'sleep');
    face(m, pen, softs[1].x + r * 0.34, -r * 1.0, r * 0.5, softs[1].color, 'sleep');
    face(m, pen, 0, -r * 1.5, r * 0.5, softs[2].color, 'sleep');
    [[0.12, -0.62, 0.028], [0.19, -0.7, 0.04], [0.29, -0.8, 0.056]].forEach(([x, y, s]) => pen.stroke(line, 0.017, (c) => c.arc(x, y, s, 0, TAU)));
  },
];

// scheme-mode: semantic — bg for the calm ground, three foregrounds for the ones who meet
export const threeColoursMeet: PatternGenerator = {
  name: 'three-colours-meet',
  displayName: 'Three Colours Meet',
  description:
    'Red, yellow and blue meet for the first time. Where they shake hands something new is born: green is a shy baby, violet has opinions, a brown accident hides behind the door, and white stands outside and waits to be asked.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shapeSize = getParam(options, paramDefs, 'shapeSize');
    const mixing = getParam(options, paramDefs, 'mixing');
    const meeting = getParam(options, paramDefs, 'meeting');
    const look = lookOf(bg, fgColors);
    const [slideX, slideY, firstStory] = rolls(forkRand(rand), 3);
    const placeAt = forkPlaces(rand);

    ctx.save();
    const { pen, halfX, halfY } = stage(ctx, options, look, 0.43, 74, getParam(options, paramDefs, 'granularity'), 0);
    pen.flat(bg, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    const three = threeOf(look);
    const known = new Map<string, string>();
    const mixed = (...colors: string[]) => {
      const key = [...colors].sort().join();
      let color = known.get(key);
      if (!color) known.set(key, (color = blended(look, [...colors].sort(), mixing)));
      return color;
    };
    const white = look.night || apart(look.pale, bg) > 24 ? look.pale : lerpColor(look.pale, '#ffffff', 0.7);
    const line = look.night ? look.pale : look.ink;
    const shade = lerpColor(bg, line, 0.09);

    const [across, down] = [1.62, 1.2];
    const [ox, oy] = [(slideX - 0.5) * across, 0.5 + (slideY - 0.5) * down * 0.7];
    for (let row = Math.floor((-halfY - oy) / down) - 1; row * down + oy < halfY + 1.15; row++) {
      for (let col = Math.floor((-halfX - ox) / across) - 2; col * across + ox < halfX + across; col++) {
        const [dx, dy, shape, tint, side] = rolls(placeAt(row, col), 5);
        const x = ox + (col + (wrap(row, 2) ? 0.5 : 0)) * across + (dx - 0.5) * 0.2;
        const y = oy + row * down + (dy - 0.5) * 0.14;
        if (Math.abs(x) > halfX + 0.95) continue;
        const story = STORIES[wrap(col * 3 + row * 5 + Math.floor(firstStory * STORIES.length), STORIES.length)];
        pen.at(x, y, shapeSize, (p) => {
          p.disc(shade, 0, 0.005, 0.66, 0.05);
          story({
            pen: p,
            look,
            three,
            mixed,
            half: mix(0.94, 0.52, meeting),
            shape: Math.floor(shape * 4),
            tint: Math.floor(tint * 3),
            white,
            line,
          });
        }, 0, side < 0.4);
      }
    }
    ctx.restore();
  },
};
