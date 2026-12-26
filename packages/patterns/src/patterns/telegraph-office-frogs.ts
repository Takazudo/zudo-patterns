import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'officeSize', label: 'Office Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wires', label: 'Wires', min: 1, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'messages', label: 'Messages', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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

// ── Frogs, about one unit tall, sitting on y = 0 ─────────

interface Frog {
  skin: string;
  belly: string;
  spot: string;
  cap: string;
  hat: 'visor' | 'cap' | 'veil' | 'top' | 'night' | 'phones';
}
type Face = 'smile' | 'open' | 'shut' | 'sleep' | 'tongue';

/** `hands` are where the arms end. With `feetUp` the frog leans back and types with its toes. */
function drawFrog(pen: Pen, frog: Frog, hands: readonly [Dot, Dot], face: Face, { feetUp, gaze = 0 }: { feetUp?: readonly [Dot, Dot]; gaze?: number } = {}) {
  const { look, pixel } = pen;
  const { skin, belly, spot, cap, hat } = frog;
  const dark = deep(look, skin, 0.24);
  if (hat === 'veil') pen.blob(look.pale, [[0, -1.08], [0.42, -0.9], [0.52, -0.3], [0.6, 0.02], [-0.6, 0.02], [-0.52, -0.3], [-0.42, -0.9]]);
  // Hind legs
  if (!feetUp) for (const s of [-1, 1]) {
    pen.limb(dark, [[s * 0.2, -0.12], [s * 0.42, -0.3], [s * 0.36, -0.03]], [0.12, 0.09, 0.05]);
    for (const k of [-0.08, 0, 0.08]) pen.limb(dark, [[s * 0.36, -0.03], [s * 0.42 + k, 0.03]], [0.035, 0.03], 0.012);
  }
  pen.blob(skin, [[0, -0.6], [0.24, -0.48], [0.3, -0.16], [0.18, 0.01], [-0.18, 0.01], [-0.3, -0.16], [-0.24, -0.48]]);
  pen.blob(belly, [[0, -0.5], [0.15, -0.38], [0.19, -0.14], [0, -0.03], [-0.19, -0.14], [-0.15, -0.38]], 0);
  if (hat === 'top' || hat === 'visor') for (const s of [-1, 1]) pen.poly(cap, [[0, -0.42], [s * 0.13, -0.48], [s * 0.13, -0.35]], 0.014);
  if (feetUp) for (const [i, foot] of feetUp.entries()) {
    const s = i ? 1 : -1;
    pen.limb(skin, [[s * 0.16, -0.08], elbow([s * 0.16, -0.08], foot, 0.33, 0.33, -s), foot], [0.11, 0.08, 0.05]);
    for (const k of [-0.5, 0, 0.5]) {
      const tip = polar(0.13, Math.PI / 2 + k, ...foot);
      pen.limb(skin, [foot, tip], [0.032, 0.026], 0.012);
      pen.ball(skin, ...tip, 0.036, 0.036, 0, 0.012);
    }
  }
  // Head with eyes on top
  pen.at(0, -0.68, 1, (head) => {
    for (const s of [-1, 1]) {
      head.ball(skin, s * 0.21, -0.17, 0.135);
      head.ball(look.pale, s * 0.21, -0.18, 0.1, 0.1, 0, 0.012);
      if (face === 'sleep' || face === 'shut') {
        head.disc(skin, s * 0.21, -0.18, 0.1);
        head.arc(deep(look, skin, 0.7), 0.026, s * 0.21, face === 'sleep' ? -0.21 : -0.15, 0.075, face === 'sleep' ? 0.2 : Math.PI + 0.2, face === 'sleep' ? Math.PI - 0.2 : TAU - 0.2);
      } else head.ball(look.ink, s * 0.21 + gaze * 0.045, -0.17, 0.052, 0.062, 0, 0);
    }
    head.blob(skin, [[0, -0.16], [0.28, -0.14], [0.4, 0.03], [0.28, 0.18], [0, 0.22], [-0.28, 0.18], [-0.4, 0.03], [-0.28, -0.14]]);
    head.blob(lerpColor(skin, belly, 0.5), [[0, 0.06], [0.33, 0.05], [0.24, 0.16], [0, 0.2], [-0.24, 0.16], [-0.33, 0.05]], 0);
    if (pixel > 40) for (const [x, y, r] of [[-0.27, -0.05, 0.034], [0.24, -0.07, 0.04], [0.31, 0.0, 0.022]]) head.disc(spot, x, y, r);
    const mouth = deep(look, skin, 0.75);
    if (face === 'open' || face === 'tongue') {
      head.form(mouth, (c) => {
        c.moveTo(-0.22, 0.04);
        c.quadraticCurveTo(0, 0.0, 0.22, 0.04);
        c.quadraticCurveTo(0, 0.24, -0.22, 0.04);
      }, 0);
      if (face === 'open') head.disc(near(look, 352, 0.6), 0, 0.12, 0.08, 0.035);
    } else head.stroke(mouth, 0.026, (c) => {
      c.moveTo(-0.27, 0.03);
      c.quadraticCurveTo(0, face === 'sleep' ? 0.1 : 0.17, 0.27, 0.03);
    });
    for (const s of [-1, 1]) head.disc(mouth, s * 0.04, -0.06, 0.012);
    if (hat === 'visor') {
      head.limb(deep(look, cap, 0.25), [[-0.37, -0.1], [0, -0.17], [0.37, -0.1]], [0.035, 0.035, 0.035], 0.014);
      head.form(withAlpha(cap, 0.9), (c) => {
        c.moveTo(-0.34, -0.12);
        c.quadraticCurveTo(0, -0.2, 0.34, -0.12);
        c.quadraticCurveTo(0.24, 0.02, 0, 0.02);
        c.quadraticCurveTo(-0.24, 0.02, -0.34, -0.12);
      }, 0.016, deep(look, cap, 0.6));
    } else if (hat === 'cap') {
      head.form(cap, (c) => {
        c.moveTo(-0.17, -0.2);
        c.quadraticCurveTo(-0.24, -0.44, 0, -0.44);
        c.quadraticCurveTo(0.24, -0.44, 0.17, -0.2);
        c.closePath();
      });
      head.limb(deep(look, cap, 0.3), [[-0.2, -0.19], [0, -0.15], [0.2, -0.19]], [0.03, 0.04, 0.03]);
      head.disc(near(look, 46, 0.8), 0, -0.31, 0.04);
    } else if (hat === 'top') {
      head.box(look.ink, -0.13, -0.52, 0.26, 0.32, 0.02, 0.02);
      head.box(look.ink, -0.21, -0.23, 0.42, 0.055, 0.025, 0.02);
      head.flat(cap, -0.13, -0.3, 0.26, 0.06);
    } else if (hat === 'veil') {
      for (const x of [-0.14, -0.05, 0.05, 0.14]) head.ball(cap, x, -0.27 + Math.abs(x) * 0.3, 0.05, 0.05, 0, 0.012);
    } else if (hat === 'night') {
      head.blob(cap, [[-0.24, -0.22], [-0.08, -0.42], [0.2, -0.46], [0.46, -0.3], [0.5, -0.12], [0.3, -0.26], [0.18, -0.18], [0, -0.21]]);
      head.ball(look.pale, 0.5, -0.09, 0.055);
    } else {
      head.arc(cap, 0.05, 0, -0.04, 0.42, Math.PI * 1.08, Math.PI * 1.92);
      for (const s of [-1, 1]) head.box(cap, s * 0.4 - 0.06, -0.13, 0.12, 0.2, 0.05);
    }
  });
  for (const [i, hand] of hands.entries()) {
    const s = i ? 1 : -1;
    pen.limb(skin, [[s * 0.21, -0.42], elbow([s * 0.21, -0.42], hand, 0.24, 0.24, -s), hand], [0.06, 0.05, 0.04]);
    for (const k of [-0.6, 0, 0.6]) pen.ball(skin, ...polar(0.055, Math.PI / 2 + k, ...hand), 0.032, 0.032, 0, 0.01);
  }
}

// ── Offices. The desk stands at the frog's feet. ─────────

interface Office {
  pen: Pen;
  look: Look;
  frog: (k: number, hat?: Frog['hat']) => Frog;
  brass: string;
  copper: string;
  wood: string;
  paper: string;
  lit: string;
  tones: string[];
  busy: number;
  pad: string;
}

function lily({ pen, look, pad }: Office, x: number, y: number, r: number, notch = 0.7) {
  const flat = 0.36;
  pen.at(x, y, 1, (p) => {
    p.ctx.scale(1, flat);
    p.form(withAlpha(look.ink, 0.22), (c) => c.ellipse(0.02, 0.18, r * 1.05, r * 1.05, 0, 0, TAU), 0);
    const leaf = (c: Ctx, size: number) => {
      c.moveTo(0, 0);
      c.arc(0, 0, size, notch, notch + TAU - 0.42);
      c.closePath();
    };
    p.form(deep(look, pad, 0.3), (c) => {
      c.translate(0, 0.12);
      leaf(c, r);
      c.translate(0, -0.12);
    }, 0.03);
    p.form(pad, (c) => leaf(c, r), 0.03);
    for (let i = 0; i < 8; i++) p.line(light(look, pad, 0.3), 0.02, polar(r * 0.16, notch + 0.35 + i * 0.7), polar(r * 0.86, notch + 0.35 + i * 0.7));
  });
}

/** A brass key on a board */
function morseKey({ pen, look, brass, wood }: Office, x: number, y: number, s = 1) {
  pen.at(x, y, s, (p) => {
    p.box(wood, -0.24, -0.05, 0.48, 0.07, 0.02);
    p.box(brass, -0.16, -0.12, 0.05, 0.08, 0.01);
    p.box(brass, 0.02, -0.13, 0.05, 0.09, 0.01);
    p.limb(brass, [[-0.2, -0.12], [0.18, -0.16]], [0.02, 0.022]);
    p.ball(look.ink, 0.19, -0.19, 0.065, 0.035);
  });
}
function coil({ pen, look, copper, wood, brass }: Office, x: number, y: number) {
  pen.box(wood, x - 0.13, y - 0.04, 0.26, 0.06, 0.015);
  for (const s of [-1, 1]) {
    pen.box(copper, x + s * 0.06 - 0.045, y - 0.27, 0.09, 0.23, 0.02);
    for (let i = 0; i < 5; i++) pen.line(deep(look, copper, 0.4), 0.012, [x + s * 0.06 - 0.045, y - 0.235 + i * 0.042], [x + s * 0.06 + 0.045, y - 0.225 + i * 0.042]);
  }
  pen.box(brass, x - 0.13, y - 0.31, 0.26, 0.045, 0.012);
}
function lampOn({ pen, look, lit, brass }: Office, x: number, y: number, tone: string) {
  pen.disc(withAlpha(lit, 0.3), x + 0.02, y - 0.24, 0.24, 0.2);
  pen.limb(brass, [[x, y], [x - 0.03, y - 0.24], [x + 0.06, y - 0.36]], [0.022, 0.018, 0.018]);
  pen.ball(lit, x + 0.09, y - 0.3, 0.05);
  pen.form(tone, (c) => {
    c.moveTo(x - 0.05, y - 0.3);
    c.quadraticCurveTo(x - 0.02, y - 0.43, x + 0.09, y - 0.43);
    c.quadraticCurveTo(x + 0.2, y - 0.43, x + 0.23, y - 0.3);
    c.closePath();
  });
  pen.disc(look.ink, x, y, 0.05, 0.018);
}
/** Paper tape with dots and dashes that say nothing */
function tape({ pen, look, paper }: Office, points: readonly Dot[], wide = 0.055) {
  pen.limb(paper, points, [wide], 0.014);
  const spots = sampleLimb(points, [0], 6);
  for (let i = 1; i < spots.length - 1; i += 2) {
    const [x, y] = spots[i];
    const [x2, y2] = spots[i + 1];
    if (i % 4 === 1) pen.disc(look.ink, x, y, 0.016);
    else pen.line(look.ink, 0.022, [x, y], [mix(x, x2, 0.8), mix(y, y2, 0.8)]);
  }
}
function desk({ pen, look, wood }: Office, wide: number, high = 0.24) {
  for (const s of [-1, 1]) pen.box(deep(look, wood, 0.25), s * wide * 0.42 - 0.035, -high + 0.02, 0.07, high + 0.06, 0.01);
  pen.box(wood, -wide / 2, -high - 0.05, wide, 0.085, 0.02);
}
const fly = (pen: Pen, look: Look, x: number, y: number, s = 1) => pen.at(x, y, s, (p) => {
  for (const k of [-1, 1]) p.ball(light(look, near(look, 205, 0.8), 0.6), k * 0.06, -0.06, 0.055, 0.075, k * 0.7, 0.012);
  p.ball(look.ink, 0, 0, 0.055, 0.045, 0, 0);
});

const OFFICES: readonly ((office: Office) => void)[] = [
  (office) => { // Taps and reads the tape
    const { pen, frog, tones } = office;
    lily(office, 0, 0.1, 0.86);
    drawFrog(pen, frog(0, 'visor'), [[-0.3, -0.34], [0.2, -0.4]], 'smile', { gaze: 0.6 });
    pen.at(0, 0.18, 1, (p) => {
      const front = { ...office, pen: p };
      desk(front, 1.16);
      tape(front, [[-0.2, -0.36], [-0.42, -0.3], [-0.6, -0.12], [-0.5, 0.06], [-0.24, 0.04]]);
      coil(front, -0.36, -0.3);
      morseKey(front, 0.1, -0.31);
      lampOn(front, 0.42, -0.29, tones[0]);
    });
    drawHands(office, [[0.2, -0.36]]);
  },
  (office) => { // Taps with both feet
    const { pen, frog, look } = office;
    lily(office, 0, 0.1, 0.88);
    pen.box(office.wood, -0.3, -0.1, 0.6, 0.14, 0.03);
    drawFrog(pen, frog(0, 'phones'), [[-0.44, -0.72], [0.44, -0.72]], 'open', { feetUp: [[-0.44, -0.24], [0.44, -0.24]] });
    for (const s of [-1, 1]) {
      pen.at(s * 0.44, 0.04, 1, (p) => desk({ ...office, pen: p }, 0.5, 0.1), 0, s < 0);
      pen.at(s * 0.44, -0.08, 1, (p) => morseKey({ ...office, pen: p }, 0, 0), 0, s < 0);
      for (const k of [0, 1]) pen.line(look.pale, 0.022, [s * (0.68 + k * 0.05), -0.3 - k * 0.1], [s * (0.78 + k * 0.05), -0.36 - k * 0.12]);
    }
  },
  (office) => { // The message arrives as a fly
    const { pen, frog, look, tones } = office;
    lily(office, 0, 0.1, 0.84);
    drawFrog(pen, frog(0, 'cap'), [[-0.3, -0.34], [0.3, -0.36]], 'tongue', { gaze: 1 });
    pen.limb(near(look, 352, 0.58), [[0.02, -0.57], [0.36, -0.55], [0.6, -0.84]], [0.045, 0.034, 0.03]);
    pen.ball(near(look, 352, 0.58), 0.62, -0.87, 0.06);
    fly(pen, look, 0.63, -0.93, 1.3);
    pen.at(0, 0.18, 1, (p) => {
      const front = { ...office, pen: p };
      desk(front, 1.1);
      coil(front, 0.34, -0.3);
      morseKey(front, -0.14, -0.31);
      lampOn(front, -0.46, -0.29, tones[1 % tones.length]);
    });
    drawHands(office, [[-0.12, -0.36]]);
  },
  (office) => { // A wedding by wire
    const { pen, frog, look } = office;
    const pink = near(look, 350, 0.55);
    lily(office, -0.5, 0.08, 0.52, 2.2);
    lily(office, 0.5, 0.08, 0.52);
    pen.curve(office.copper, 0.03, [[-0.32, -0.38], [-0.14, -0.1], [0.14, -0.1], [0.32, -0.38]]);
    for (const [s, hat] of [[-1, 'veil'], [1, 'top']] as const) pen.at(s * 0.52, 0.04, 0.84, (p) => {
      drawFrog(p, frog(s > 0 ? 1 : 0, hat), [[-0.12, -0.24], [0.42, -0.62]], 'shut');
      p.limb(look.ink, [[0.44, -0.76], [0.46, -0.52]], [0.05, 0.03]);
      for (const [a, b] of [[-0.18, -0.22], [-0.06, -0.24], [-0.12, -0.32]]) p.ball(s < 0 ? pink : near(look, 46, 0.76), a, b, 0.055, 0.055, 0, 0.012);
    }, 0, s > 0);
    for (const [x, y, r] of [[0, -0.52, 0.13], [-0.14, -0.82, 0.08], [0.12, -0.9, 0.07]]) pen.form(pink, (c) => {
      c.moveTo(x, y + r);
      c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.45);
      c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
    });
  },
  (office) => { // The heron is always connected last
    const { pen, look, frog, brass } = office;
    const feather = lerpColor(near(look, 215, 0.6), look.pale, 0.35);
    lily(office, -0.42, 0.12, 0.6, 2.4);
    for (const x of [0.36, 0.52]) {
      pen.limb(near(look, 40, 0.6), [[x, 0.14], [x + 0.03, -0.18], [x - 0.02, -0.5]], [0.022, 0.028, 0.024]);
      pen.stroke(light(look, feather, 0.6), 0.016, (c) => c.ellipse(x, 0.14, 0.12, 0.04, 0, 0, TAU));
    }
    pen.blob(feather, [[0.16, -0.66], [0.4, -0.88], [0.66, -0.78], [0.94, -0.4], [0.62, -0.42], [0.32, -0.42]]);
    pen.blob(deep(look, feather, 0.3), [[0.38, -0.76], [0.64, -0.7], [0.92, -0.42], [0.62, -0.5]]);
    pen.limb(feather, [[0.3, -0.68], [0.12, -0.92], [0.34, -1.14], [0.2, -1.32]], [0.1, 0.065, 0.055, 0.06]);
    pen.ball(light(look, feather, 0.7), 0.19, -1.34, 0.12, 0.1);
    pen.limb(look.ink, [[0.24, -1.4], [0.42, -1.4], [0.56, -1.32]], [0.04, 0.03, 0.01]);
    pen.poly(near(look, 44, 0.74), [[0.1, -1.4], [-0.3, -1.27], [0.1, -1.27]]);
    pen.disc(look.ink, 0.15, -1.37, 0.022);
    pen.line(look.ink, 0.022, [0.09, -1.42], [0.19, -1.405]);
    // Holds a plug that nobody takes
    pen.curve(office.copper, 0.03, [[-0.2, -1.24], [-0.1, -0.9], [0.05, -0.4], [0.24, 0.1]]);
    pen.box(brass, -0.27, -1.33, 0.12, 0.1, 0.02);
    drawFrogAt(office, -0.46, 0.06, 0.72, frog(0, 'visor'), [[-0.4, -0.36], [0.24, -0.86]], 'sleep');
  },
  (office) => { // Fell asleep in the tape
    const { pen, frog } = office;
    lily(office, 0, 0.1, 0.88, 2.6);
    drawFrog(pen, frog(0, 'night'), [[-0.32, -0.3], [0.32, -0.3]], 'sleep');
    pen.at(0, 0.18, 1, (p) => {
      const front = { ...office, pen: p };
      desk(front, 1.14);
      coil(front, 0.38, -0.3);
      tape(front, [[0.26, -0.34], [0.02, -0.4], [-0.22, -0.3], [-0.42, -0.4], [-0.56, -0.24], [-0.46, -0.04], [-0.2, -0.1], [0.04, 0.04], [0.3, -0.04], [0.52, 0.06]], 0.06);
    });
  },
  (office) => { // Runs with a telegram
    const { pen, frog, look, paper, tones } = office;
    lily(office, -0.46, 0.12, 0.42, 2);
    lily(office, 0.5, 0.06, 0.46);
    pen.stroke(withAlpha(look.pale, 0.8), 0.03, (c) => {
      c.setLineDash([0.06, 0.07]);
      c.moveTo(-0.62, 0);
      c.quadraticCurveTo(-0.44, -0.6, -0.12, -0.62);
    });
    pen.ctx.setLineDash([]);
    pen.at(0.16, -0.38, 0.86, (p) => {
      const own = frog(0, 'cap');
      p.limb(deep(look, own.skin, 0.24), [[-0.12, -0.12], [-0.42, 0.04], [-0.28, 0.24], [-0.68, 0.32]], [0.12, 0.08, 0.06, 0.035]);
      p.limb(own.skin, [[0.06, -0.08], [-0.2, 0.16], [0, 0.32], [-0.32, 0.46]], [0.12, 0.08, 0.06, 0.035]);
      drawFrog(p, own, [[-0.34, -0.5], [0.48, -0.74]], 'open', { feetUp: [[-0.3, 0.32], [0.02, 0.36]], gaze: 1 });
      p.at(0.54, -0.82, 1, (letter) => {
        letter.box(paper, -0.18, -0.13, 0.36, 0.25, 0.015);
        letter.line(deep(look, paper, 0.4), 0.018, [-0.17, -0.12], [0, 0.02], [0.17, -0.12]);
        letter.disc(tones[0], 0, 0.02, 0.045);
      }, 0.2);
    }, 0.24);
  },
];

function drawFrogAt(office: Office, x: number, y: number, size: number, frog: Frog, hands: readonly [Dot, Dot], face: Face) {
  office.pen.at(x, y, size, (p) => drawFrog(p, frog, hands, face));
}
/** The fingers on the key, over the desk */
function drawHands({ pen, frog }: Office, places: readonly Dot[]) {
  const { skin } = frog(0);
  for (const [x, y] of places) for (const k of [-0.05, 0, 0.05]) pen.ball(skin, x + k, y + 0.02 - Math.abs(k) * 0.2, 0.034, 0.045, 0, 0.012);
}

function dragonfly(pen: Pen, look: Look, body: string) {
  const wing = withAlpha(light(look, near(look, 200, 0.8), 0.5), 0.85);
  for (const [a, long] of [[-0.5, 0.44], [-0.95, 0.38], [-2.6, 0.44], [-2.15, 0.38]]) pen.ball(wing, Math.cos(a) * long * 0.62, Math.sin(a) * long * 0.62 - 0.03, long * 0.56, 0.07, a, 0.014);
  pen.limb(body, [[0.02, -0.02], [-0.1, 0.12], [-0.34, 0.3]], [0.06, 0.035, 0.022]);
  for (const [x, y] of [[-0.12, 0.14], [-0.2, 0.2], [-0.28, 0.255]]) pen.disc(look.pale, x, y, 0.016);
  pen.ball(body, 0.08, -0.08, 0.075);
  for (const [x, y] of [[0.06, -0.12], [0.13, -0.07]]) pen.ball(near(look, 4, 0.5), x, y, 0.038, 0.038, 0, 0.01);
  // Magnifying glass
  pen.line(look.ink, 0.024, [0.14, 0.02], [0.2, 0.08]);
  pen.ball(near(look, 46, 0.76), 0.25, 0.14, 0.075);
  pen.disc(light(look, near(look, 200, 0.8), 0.5), 0.25, 0.14, 0.05);
}

// scheme-mode: semantic — bg tints the pond, foregrounds for frogs, caps and lamps
export const telegraphOfficeFrogs: PatternGenerator = {
  name: 'telegraph-office-frogs',
  displayName: 'Telegraph Office Frogs',
  description:
    'Frogs run the telegraph across a pond from offices on lily pads, with wires from reed to reed: one taps with both feet, a message arrives as a fly and is eaten, a dragonfly inspects the line, two marry by wire and the heron waits.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const officeSize = getParam(options, paramDefs, 'officeSize');
    const wires = Math.round(getParam(options, paramDefs, 'wires'));
    const messages = getParam(options, paramDefs, 'messages');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const [slideX, slideY, firstOffice, firstFrog] = rolls(forkRand(rand), 4);
    const officeAt = forkPlaces(rand);
    const lineAt = forkPlaces(rand);

    ctx.save();
    const { pen, halfX, halfY } = stage(ctx, options, look, 0.27, 44, getParam(options, paramDefs, 'granularity'), 0.02);
    const water = single ? lerpColor(bg, night ? pale : ink, night ? 0.1 : 0.2) : near(look, 195, night ? 0.2 : 0.7);
    const deepWater = lerpColor(water, ink, 0.1);
    const shine = lerpColor(water, pale, night ? 0.24 : 0.45);
    const leaf = single ? lerpColor(ink, pale, night ? 0.4 : 0.42) : near(look, 135, night ? 0.42 : 0.44);
    const reed = single ? lerpColor(ink, pale, 0.5) : near(look, 90, night ? 0.44 : 0.4);
    const skins = single
      ? [lerpColor(ink, pale, night ? 0.82 : 0.76), lerpColor(ink, pale, night ? 0.66 : 0.9)]
      : [near(look, 130, 0.62), near(look, 48, 0.72), near(look, 95, 0.7), near(look, 200, 0.66), near(look, 20, 0.6)];
    const tones = brights.map((color) => toned(look, color, single ? 0.36 : night ? 0.52 : 0.44));
    const line = night ? lerpColor(ink, pale, 0.72) : lerpColor(ink, pale, 0.08);
    const lit = lerpColor(near(look, 48, 0.88), pale, 0.3);
    const [across, down] = [1.96, 1.5];
    const [ox, oy] = [(slideX - 0.5) * across, (slideY - 0.5) * down * 0.5 + 0.45];
    const placeOf = (row: number, col: number): Dot => {
      const [dx, dy] = rolls(lineAt(row, col), 2);
      return [ox + (col + (wrap(row, 2) ? 0.14 : 0)) * across + (dx - 0.5) * 0.2, oy + row * down + (dy - 0.5) * 0.2];
    };
    const poleOf = (row: number, col: number): Dot => {
      const [x, y] = placeOf(row, col);
      return [x + across * 0.5, y + 0.02];
    };
    const HIGH = 1.28;

    pen.flat(water, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    const [row0, row1] = [Math.floor((-halfY - oy) / down) - 1, Math.ceil((halfY - oy) / down) + 1];
    const cols = (row: number) => {
      const shift = ox + (wrap(row, 2) ? across * 0.14 : 0);
      return [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1] as const;
    };
    // Rings and light on the water
    for (let row = row0; row <= row1; row++) for (let col = cols(row)[0]; col <= cols(row)[1]; col++) {
      const [x, y] = placeOf(row, col);
      pen.disc(deepWater, x + 0.1, y + 0.18, 1.12, 0.36);
      for (const r of [1.0, 1.18]) pen.stroke(shine, 0.02, (c) => c.ellipse(x, y + 0.14, r, r * 0.36, 0, 0.35, Math.PI - 0.5));
      const [a, b, d] = rolls(lineAt(row, col, 1), 3);
      const [rx, ry] = [x + across * 0.5 + (a - 0.5) * 0.4, y - 0.44 - b * 0.3];
      for (const r of [0.07, 0.15]) pen.stroke(shine, 0.018, (c) => c.ellipse(rx, ry, r, r * 0.38, 0, 0, TAU));
      pen.limb(shine, [[rx + 0.3, ry + 0.15], [rx + 0.55 + d * 0.2, ry + 0.15]], [0.012, 0.012], 0);
    }
    for (let row = row0; row <= row1; row++) {
      const [from, to] = cols(row);
      // Reeds carry the wires
      for (let col = from; col <= to; col++) {
        const [px, py] = poleOf(row, col);
        const [a, b] = rolls(lineAt(row, col, 2), 2);
        for (const [dx, h, bend] of [[-0.13, 0.75, -0.16], [0.12, 0.92, 0.12], [0.2, 0.55, 0.24]]) pen.limb(reed, [[px + dx, py + 0.1], [px + dx + bend * 0.3, py - h * 0.5], [px + dx + bend, py - h - a * 0.12]], [0.035, 0.03, 0.006], 0.014);
        pen.stroke(shine, 0.018, (c) => c.ellipse(px, py + 0.1, 0.28, 0.08, 0, 0, TAU));
        pen.limb(deep(look, reed, 0.1), [[px, py + 0.1], [px + 0.01, py - HIGH]], [0.032, 0.022]);
        pen.limb(near(look, 24, 0.36), [[px + 0.01, py - HIGH - 0.04], [px + 0.01, py - HIGH - 0.34]], [0.062, 0.058]);
        for (let k = 0; k < Math.min(3, wires); k++) {
          const y = py - HIGH + 0.1 + k * 0.13;
          pen.box(near(look, 28, 0.46), px - 0.17, y, 0.35, 0.035, 0.01, 0.014);
          for (const s of [-1, 1]) pen.box(lit, px + s * 0.14 - 0.025, y - 0.06, 0.05, 0.065, 0.02, 0.012);
        }
        if (b < 0.35) fly(pen, look, px + 0.3, py - HIGH - 0.1, 1);
      }
      for (let col = from; col <= to; col++) {
        const [a, b] = [poleOf(row, col), poleOf(row, col + 1)];
        const next = poleOf(row + 1, col);
        const own = rolls(lineAt(row, col, 3), 12);
        const span = (from2: Dot, to2: Dot, k: number, sag: number, bright: number) => {
          const [y0, y1] = [from2[1] - HIGH + 0.06 + k * 0.13, to2[1] - HIGH + 0.06 + k * 0.13];
          const on = (t: number): Dot => [mix(from2[0] + 0.14, to2[0] - 0.14, t), mix(y0, y1, t) + Math.sin(t * Math.PI) * sag];
          pen.stroke(line, 0.024, (c) => {
            for (let i = 0; i <= 14; i++) c.lineTo(...on(i / 14));
          });
          // A message on its way: a light with a tail
          if (own[bright] < messages) {
            const t = 0.15 + own[bright + 1] * 0.65;
            for (let i = 4; i > 0; i--) pen.disc(withAlpha(lit, 0.75 - i * 0.14), ...on(t - i * 0.028), 0.05 - i * 0.007);
            pen.disc(withAlpha(lit, 0.32), ...on(t), 0.13);
            pen.ball(lit, ...on(t), 0.055, 0.055, 0, 0.014);
          }
          return on;
        };
        for (let k = 0; k < Math.min(3, wires); k++) span(a, b, k, 0.13 + k * 0.02, k * 2);
        if (wires > 3) span(a, next, 1, 0.12, 6);
        if (wires > 4) span(next, b, 2, 0.12, 8);
        if (own[10] < 0.24) {
          const t = 0.3 + own[11] * 0.3;
          pen.at(mix(a[0], b[0], t), mix(a[1], b[1], t) - HIGH + 0.06 + Math.sin(t * Math.PI) * 0.13 - 0.14, 0.95, (p) => dragonfly(p, look, tones[Math.floor(own[11] * tones.length)]));
        }
      }
      for (let col = from; col <= to; col++) {
        const [x, y] = placeOf(row, col);
        if (y < -halfY - 0.6) continue;
        const [side, tint, capRoll, more] = rolls(officeAt(row, col), 4);
        const serial = Math.floor(firstOffice * OFFICES.length) + col * 2 + row * 3;
        const scene = OFFICES[wrap(serial, OFFICES.length)];
        pen.at(x, y, officeSize, (p) => scene({
          pen: p,
          look,
          brass: near(look, 44, 0.7),
          copper: near(look, 20, 0.5),
          wood: near(look, 28, night ? 0.44 : 0.46),
          paper: lerpColor(pale, near(look, 46, 0.86), 0.15),
          lit,
          tones: [tones[Math.floor(tint * tones.length)], tones[Math.floor(capRoll * tones.length)]],
          busy: messages,
          pad: lerpColor(leaf, more < 0.5 ? pale : ink, more * 0.16),
          frog: (k, hat = 'visor') => {
            const skin = skins[wrap(col + row * 2 + k * 2 + Math.floor(firstFrog * 5) + (more < 0.3 ? 1 : 0), skins.length)];
            return { skin, belly: light(look, skin, 0.6), spot: deep(look, skin, 0.35), cap: distinct(skin, [tones[wrap(Math.floor(capRoll * 9) + k, tones.length)], ...tones, ink], 90), hat };
          },
        }), 0, side < 0.4);
      }
    }
    ctx.restore();
  },
};
