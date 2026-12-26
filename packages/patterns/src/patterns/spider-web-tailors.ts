import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'webSize', label: 'Web Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'orders', label: 'Orders (few to busy)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'customers', label: 'Customers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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
// ── The plane ─────────

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}
/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}
/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}
const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];
/** Bold ornament over an area, for cloth, shells and tiles. Clip first. */
function ornament(pen: Pen, kind: number, color: string, second: string, [x0, y0, x1, y1]: readonly [number, number, number, number], step: number) {
  const gap = Math.max(step, 3.2 / pen.pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / gap), Math.ceil((y1 - y0) / gap)];
  const way = wrap(kind, 8);
  if (way === 0) for (let i = 0; i <= rows; i++) pen.flat(i % 4 === 2 ? second : color, x0, y0 + i * gap, x1 - x0, gap * 0.45);
  else if (way === 1) for (let i = 0; i <= cols; i++) pen.flat(i % 4 === 2 ? second : color, x0 + i * gap, y0, gap * 0.45, y1 - y0);
  else if (way === 3) for (let j = 0; j <= rows; j++) pen.stroke(j % 2 ? color : second, gap * 0.3, (c) => {
    for (let i = 0; i <= cols * 2; i++) c.lineTo(x0 + i * gap * 0.5, y0 + (j + (i % 2 ? 0 : 0.5)) * gap);
  });
  else for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
    const [x, y] = [x0 + (i + (j % 2 ? 0.5 : 0)) * gap, y0 + (j + 0.3) * gap];
    const tone = (i + j) % 3 ? color : second;
    if (way === 2) pen.disc(tone, x, y, gap * 0.27);
    else if (way === 4) { if ((i + j) % 2) pen.flat(color, x0 + i * gap, y0 + j * gap, gap, gap); }
    else if (way === 5) pen.facet(tone, [x, y - gap * 0.42], [x + gap * 0.32, y], [x, y + gap * 0.42], [x - gap * 0.32, y]);
    else if (way === 6) {
      for (let k = 0; k < 5; k++) pen.disc(color, ...polar(gap * 0.22, (k / 5) * TAU - 1.57, x, y), gap * 0.13);
      pen.disc(second, x, y, gap * 0.11);
    } else {
      pen.arc(color, gap * 0.13, x, y, gap * 0.42, 0, Math.PI);
      pen.arc(second, gap * 0.1, x, y, gap * 0.18, 0, Math.PI);
    }
  }
}
/** The bend of an arm or a leg that points out and down */
function bent(from: Dot, to: Dot, upper: number, lower: number, side: number, way?: number): Dot {
  if (way) return elbow(from, to, upper, lower, way);
  const [a, b] = [elbow(from, to, upper, lower, 1), elbow(from, to, upper, lower, -1)];
  return a[0] * side + a[1] * 0.8 > b[0] * side + b[1] * 0.8 ? a : b;
}
interface Gear {
  /** Cloth on the body */
  top?: string;
  /** Ornament on the cloth */
  cloth?: number;
  trim?: string;
  apron?: string;
  scarf?: string;
  hat?: Hat;
  hatColor?: string;
  glasses?: string;
}
interface BeastPose {
  hands: readonly [Dot, Dot];
  hip?: Dot;
  neck?: Dot;
  feet?: readonly [Dot, Dot];
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  turn?: number;
  nod?: number;
  mood?: Mood;
  /** Shown before everything, about the hand */
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  tail?: boolean;
}
/** Tinted glass in a coloured frame, on a head with a radius of one */
function spectacles(pen: Pen, color: string, dx = 0, y = -0.08, gap = 0.44, r = 0.3) {
  for (const s of [-1, 1]) {
    pen.disc(withAlpha(near(pen.look, 200, 0.75), 0.35), dx + s * gap, y, r);
    pen.arc(color, 0.09, dx + s * gap, y, r, 0, TAU);
  }
  pen.line(color, 0.09, [dx - gap + r, y], [dx + gap - r, y]);
}
// ── Insects on two legs, one unit tall, standing on y = 0 ─────────

type BugKind = 'beetle' | 'fly' | 'bee' | 'ant' | 'cricket' | 'butterfly' | 'ladybird' | 'moth';
interface Bug {
  kind: BugKind;
  skin: string;
  shell: string;
  mark: string;
  wing: string;
}
const BUGS: readonly BugKind[] = ['beetle', 'fly', 'bee', 'ant', 'cricket', 'butterfly', 'ladybird', 'moth'];
function bugOf(look: Look, rand: Rand, kind: BugKind, behind: string): Bug {
  const own = rolls(rand, 3);
  const natural = { beetle: [170, 0.4], fly: [215, 0.36], bee: [46, 0.72], ant: [15, 0.36], cricket: [115, 0.5], butterfly: [280, 0.3], ladybird: [5, 0.48], moth: [35, 0.5] }[kind];
  const wanted = own[0] < 0.6 ? near(look, natural[0], natural[1]) : pick(look.brights, own[1]);
  const shell = distinct(behind, [wanted, ...look.brights, look.pale, look.ink], 70);
  // Faces are never dark, so that their eyes are never white
  const skin = lightness(shell) > 7 && (kind === 'cricket' || kind === 'bee' || kind === 'ant') ? shell : distinct(behind, [toned(look, shell, 0.74), toned(look, shell, 0.86), look.pale], 45);
  return { kind, skin, shell, mark: distinct(shell, [look.ink, look.pale], 90), wing: distinct(behind, [light(look, pick(look.brights, own[2]), 0.45), look.pale, look.ink], 60) };
}
/** A bug's head with a radius of one */
function bugHead(pen: Pen, skin: string, mood: Mood = 'smile', turn = 0, feelers = 1) {
  const { look } = pen;
  const line = distinct(skin, [look.ink, look.pale], 90);
  const dx = turn * 0.3;
  const rod = distinct(look.bg, [deep(look, skin, 0.4), light(look, skin, 0.4)], 60);
  for (const s of [-1, 1]) {
    pen.curve(rod, 0.13, [[s * 0.3 + dx, -0.8], [s * 0.5 + dx, -1.4 * feelers - 0.1], [s * 1.0 + dx, -1.75 * feelers]]);
    pen.disc(rod, s * 1.0 + dx, -1.75 * feelers, 0.17);
  }
  pen.ball(skin, 0, 0, 1.02, 0.96);
  for (const s of [-1, 1]) {
    const x = s * 0.42 + dx;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(line, 0.12, x, mood === 'sleep' ? -0.16 : 0.06, 0.2, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else {
      pen.disc(line, x, -0.08, 0.17, 0.22);
      pen.disc(distinct(line, [look.pale, look.ink], 90), x - 0.05, -0.16, 0.065);
    }
    pen.disc(withAlpha(near(look, 5, 0.6), 0.5), s * 0.68 + dx, 0.28, 0.18, 0.12);
  }
  if (mood === 'laugh') pen.form(line, (c) => {
    c.moveTo(dx - 0.3, 0.32);
    c.quadraticCurveTo(dx, 0.4, dx + 0.3, 0.32);
    c.bezierCurveTo(dx + 0.24, 0.82, dx - 0.24, 0.82, dx - 0.3, 0.32);
  }, 0);
  else if (mood === 'open') pen.disc(line, dx, 0.46, 0.14, 0.19);
  else if (mood === 'puff' || mood === 'sleep') pen.line(line, 0.1, [dx - 0.14, 0.44], [dx + 0.14, 0.44]);
  else pen.arc(line, 0.1, dx, 0.18, 0.3, 0.2 * Math.PI, 0.8 * Math.PI);
}
function drawBug(pen: Pen, bug: Bug, pose: BeastPose, gear: Gear = {}) {
  const { look, pixel } = pen;
  const { kind, skin, shell, mark, wing } = bug;
  const { hands, hip = [0, -0.26], neck = [0, -0.6], feet = [[-0.1, 0], [0.1, 0]], arms, legs, turn = 0, nod = 0, mood = 'smile', held } = pose;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const thin = distinct(look.bg, [deep(look, skin, 0.35), light(look, skin, 0.35)], 55);
  pen.at(...neck, 1, (b) => {
    if (kind === 'butterfly' || kind === 'moth') for (const s of [-1, 1]) {
      const upper: Dot[] = [[s * 0.03, 0.12], [s * 0.2, -0.24], [s * 0.46, -0.26], [s * 0.44, 0.06], [s * 0.2, 0.2]];
      const lower: Dot[] = [[s * 0.03, 0.14], [s * 0.3, 0.12], [s * 0.38, 0.32], [s * 0.2, 0.46], [s * 0.06, 0.3]];
      b.blob(kind === 'moth' ? wing : shell, lower);
      b.blob(wing, upper);
      b.disc(mark, s * 0.34, -0.1, 0.07);
      b.disc(shell, s * 0.34, -0.1, 0.035);
      b.disc(mark, s * 0.25, 0.3, 0.045);
    }
    else if (kind === 'fly' || kind === 'bee') for (const s of [-1, 1]) b.ball(lerpColor(wing, look.pale, 0.4), s * 0.22, 0.08, 0.2, 0.1, s * -0.6);
    else if (kind === 'beetle' || kind === 'ladybird') {
      b.ball(shell, 0, spine * 0.62, 0.235, spine * 0.78);
      if (kind === 'ladybird') for (const s of [-1, 1]) for (const y of [0.25, 0.65, 1.02]) b.disc(mark, s * (0.2 - Math.abs(y - 0.6) * 0.1), spine * y, 0.04);
    } else if (kind === 'cricket') for (const s of [-1, 1]) b.limb(shell, [[s * 0.08, spine * 0.8], [s * 0.3, spine * 0.2], [s * 0.3, spine + 0.24]], [0.05, 0.045, 0.018]);
  }, axis);
  for (const i of [0, 1] as const) {
    const start = at(1, (i ? 1 : -1) * 0.06);
    const foot = feet[i];
    pen.limb(thin, [start, bent(start, foot, 0.15, 0.15, i ? 1 : -1, legs?.[i]), foot], [0.026, 0.024, 0.022], 0);
    pen.ball(gear.trim ?? mark, foot[0] + (i ? 0.02 : -0.02), foot[1] - 0.02, 0.05, 0.026);
  }
  // The lower pair of arms rests on the hips
  for (const s of [-1, 1]) pen.curve(thin, 0.036, [at(0.5, s * 0.08), at(0.52, s * 0.24), at(0.82, s * 0.13)]);
  const slim = kind === 'ant' ? 0.75 : 1;
  const body = [at(-0.04, 0), at(0.08, 0.08 * slim), at(0.45, 0.115 * slim), at(0.85, 0.13), at(1.2, 0.085), at(1.32, 0), at(1.2, -0.085), at(0.85, -0.13), at(0.45, -0.115 * slim), at(0.08, -0.08 * slim)];
  const shape = (c: Ctx) => traceSmooth(c, body);
  const belly = kind === 'beetle' || kind === 'ladybird' ? light(look, skin, 0.25) : kind === 'butterfly' || kind === 'moth' ? skin : shell;
  pen.form(belly, shape);
  pen.clip(shape, () => pen.at(...neck, 1, (b) => {
    if (kind === 'bee') for (const y of [0.35, 0.72, 1.08]) b.flat(mark, -0.2, spine * y, 0.4, spine * 0.17);
    else for (const y of [0.55, 0.8, 1.05]) b.stroke(withAlpha(deep(look, belly, 0.7), 0.6), 0.012, (c) => {
      c.moveTo(-0.16, spine * y);
      c.quadraticCurveTo(0, spine * (y + 0.12), 0.16, spine * y);
    });
    if (gear.top) {
      b.flat(gear.top, -0.3, -0.1, 0.6, spine * 1.0 + 0.1);
      if (gear.cloth !== undefined && pixel > 30) ornament(b, gear.cloth, gear.trim ?? look.pale, gear.trim ?? look.pale, [-0.18, 0, 0.18, spine], 0.06);
    }
    if (gear.apron) b.box(gear.apron, -0.09, 0.08, 0.18, spine * 1.1, 0.03);
  }, axis));
  const lean = axis * 0.6 + nod;
  pen.at(neck[0] + Math.sin(lean) * 0.13, neck[1] - Math.cos(lean) * 0.13, 0.155, (head) => {
    bugHead(head, skin, mood, turn, kind === 'cricket' ? 1.4 : 1);
    if (gear.glasses) spectacles(head, gear.glasses, turn * 0.3);
    if (gear.hat && gear.hat !== 'none') head.at(0, -0.06, 0.94, (h) => drawHat(h, gear.hat as Hat, gear.hatColor ?? look.pale, true));
  }, lean, false, 0.15);
  if (gear.scarf) pen.limb(gear.scarf, [at(0, -0.09), at(0.08, 0), at(0, 0.09)], [0.03, 0.036, 0.03]);
  for (const i of [0, 1] as const) {
    const start = at(0.2, (i ? 1 : -1) * 0.08);
    const joint = bent(start, hands[i], 0.17, 0.16, i ? 1 : -1, arms?.[i]);
    pen.limb(thin, [start, joint, hands[i]], [0.026, 0.024, 0.022], 0);
    if (gear.top) pen.limb(gear.top, [start, between(start, joint, 0.9)], [0.042, 0.038]);
    const thing = held?.[i];
    if (thing) pen.at(...hands[i], 1, thing);
    pen.ball(gear.trim ?? thin, ...hands[i], 0.034);
  }
}
// ── A snail that glides to the right on y = 0, about one unit long ─────────

function drawSnail(pen: Pen, skin: string, shell: string, mark: string, style: number, mood: Mood = 'smile', look2 = 0) {
  const { look } = pen;
  const line = distinct(skin, [look.ink, look.pale], 90);
  for (const [x, k] of [[0.36, -0.06], [0.44, 0.08]] as const) {
    pen.limb(skin, [[x, -0.36], [x + k * 0.5, -0.5], [x + k + 0.02, -0.6]], [0.026, 0.02, 0.018]);
    pen.ball(skin, x + k + 0.02, -0.61, 0.036);
    pen.disc(line, x + k + 0.03, -0.615, 0.018);
  }
  pen.blob(skin, [[-0.58, 0], [-0.4, -0.07], [-0.1, -0.13], [0.14, -0.16], [0.27, -0.36], [0.4, -0.43], [0.53, -0.34], [0.5, -0.16], [0.38, 0], [0, 0.005]]);
  pen.at(-0.1, -0.31, 0.29, (s) => snailShell(s, shell, mark, style), look2);
  if (mood === 'sleep' || mood === 'shut' || mood === 'laugh') pen.arc(line, 0.016, 0.44, -0.29, 0.03, Math.PI, TAU);
  pen.arc(line, 0.016, 0.455, -0.265, 0.045, 0.15, 2.2);
  pen.disc(withAlpha(near(look, 5, 0.6), 0.6), 0.38, -0.24, 0.026, 0.02);
}
/** A round shell with a radius of one and nine kinds of marks */
function snailShell(pen: Pen, shell: string, mark: string, style: number) {
  const { look } = pen;
  const rim = deep(look, shell, 0.72);
  const spiral = (width: number, color: string, shift = 0) => pen.stroke(color, width, (c) => {
    for (let i = 0; i <= 44; i++) c.lineTo(...polar(0.94 * (1 - i / 47), 0.9 + (i / 44) * TAU * 2.1 + shift, 0.02, 0.02));
  });
  pen.ball(shell, 0, 0, 1, 1, 0, 0.11);
  pen.clip((c) => c.arc(0, 0, 1, 0, TAU), () => {
    const way = wrap(style, 9);
    if (way === 0) spiral(0.2, mark);
    else if (way === 1) for (let i = 0; i < 12; i++) pen.limb(mark, [polar(0.15, (i / 12) * TAU), polar(0.6, (i / 12) * TAU + 0.25), polar(1.05, (i / 12) * TAU + 0.35)], [0.02, 0.07, 0.13], 0);
    else if (way === 2) for (let i = 0; i < 9; i++) pen.disc(mark, ...polar(0.72, (i / 9) * TAU), 0.14);
    else if (way === 3) for (const r of [0.86, 0.5]) pen.stroke(mark, 0.12, (c) => {
      for (let i = 0; i <= 28; i++) c.lineTo(...polar(r + (i % 2 ? 0.1 : -0.1), (i / 28) * TAU));
    });
    else if (way === 4) for (let i = 0; i < 8; i++) pen.facet(mark, [0, 0], polar(1.2, (i / 8) * TAU), polar(1.2, ((i + 0.5) / 8) * TAU));
    else if (way === 5) for (let i = 0; i < 7; i++) {
      const [x, y] = polar(0.68, (i / 7) * TAU);
      for (let k = 0; k < 5; k++) pen.disc(mark, ...polar(0.13, (k / 5) * TAU, x, y), 0.08);
    }
    else if (way === 6) for (const r of [0.96, 0.66, 0.36]) pen.arc(mark, 0.13, 0, 0, r, 0, TAU);
    else if (way === 7) ornament(pen, 4, mark, mark, [-1, -1, 1, 1], 0.3);
    else ornament(pen, 7, mark, mark, [-1, -1, 1, 1], 0.42);
    if (way) spiral(0.075, rim);
    pen.arc(withAlpha(look.pale, 0.5), 0.09, 0, 0, 0.8, Math.PI * 1.05, Math.PI * 1.45);
  });
}

// ── Webs like lace ─────────

const SPOKES = 12;
const LACES = 9;
/** A web around the origin with a radius of one. It hangs on longer threads that end at the twigs. */
function web(pen: Pen, thread: string, pearl: string, lace: number, own: readonly number[]) {
  const width = Math.max(0.026, 1.35 / pen.pixel);
  const turn = own[0] * 0.5;
  const angle = (i: number) => (i / SPOKES) * TAU + turn;
  const on = (r: number, i: number): Dot => polar(r, angle(i));
  const line = (w: number, trace: (c: Ctx) => void) => pen.stroke(thread, Math.max(width * w, 1.2 / pen.pixel), trace);
  const veil = withAlpha(thread, 0.2);
  /** Threads from spoke to spoke that hang through to the middle (sag > 0) or bulge out */
  const ring = (r: number, sag: number, w = 1) => line(w, (c) => {
    c.moveTo(...on(r, 0));
    for (let i = 0; i < SPOKES; i++) c.quadraticCurveTo(...on(r * (1 - sag), i + 0.5), ...on(r, i + 1));
  });
  const petals = (r0: number, r1: number, fat: number, fill: string, step = 1, shift = 0) => {
    for (let i = 0; i < SPOKES; i += step) pen.form(fill, (c) => {
      const a = i + shift;
      c.moveTo(...on(r0, a));
      c.quadraticCurveTo(...on(mix(r0, r1, 0.55), a - fat), ...on(r1, a));
      c.quadraticCurveTo(...on(mix(r0, r1, 0.55), a + fat), ...on(r0, a));
    }, width, thread);
  };
  pen.disc(veil, 0, 0, 0.98);
  // The long threads
  for (let i = 0; i < SPOKES; i++) line(i % 3 ? 0.8 : 1.15, (c) => {
    c.moveTo(...on(0, i));
    c.lineTo(...on(i % 3 ? 1.04 : 1.7, i));
  });
  const kind = wrap(lace, LACES);
  if (kind === 0) for (const r of [0.2, 0.36, 0.52, 0.68, 0.84]) ring(r, 0.2, 1.3);
  else if (kind === 1) {
    petals(0.16, 0.6, 0.62, withAlpha(thread, 0.55));
    petals(0.5, 0.94, 0.5, veil, 1, 0.5);
    ring(0.16, 0, 1.3);
  } else if (kind === 2) for (const [k, r] of [0.28, 0.46, 0.64, 0.82].entries()) for (let i = 0; i < SPOKES; i++) {
    const a = i + (k % 2) / 2;
    pen.form(k % 2 ? withAlpha(thread, 0.5) : veil, (c) => {
      c.moveTo(...on(r, a));
      c.bezierCurveTo(...on(r + 0.24, a), ...on(r + 0.24, a + 1), ...on(r, a + 1));
    }, width, thread);
  } else if (kind === 3) {
    for (const [k, r] of [0.3, 0.52, 0.74].entries()) for (let i = 0; i < SPOKES; i++) {
      const spot = on(r, i + (k % 2) / 2);
      pen.disc(withAlpha(thread, 0.35), ...spot, 0.05 + k * 0.032);
      pen.arc(thread, width * 1.2, ...spot, 0.055 + k * 0.034, 0, TAU);
    }
    ring(0.92, 0, 1);
  } else if (kind === 4) {
    for (const [r0, r1, fill] of [[0.62, 0.94, 0.25], [0.3, 0.66, 0.6]] as const) pen.form(withAlpha(thread, fill), (c) => {
      for (let i = 0; i < SPOKES * 2; i++) c.lineTo(...on(i % 2 ? r0 : r1, i / 2));
      c.closePath();
    }, width * 1.2, thread);
    ring(0.2, 0, 1.4);
  } else if (kind === 5) { // Hearts
    for (let i = 0; i < SPOKES; i += 2) pen.at(...on(0.64, i + 1), 1, (p) => p.form(withAlpha(thread, 0.6), (c) => {
      c.moveTo(0, 0.22);
      c.bezierCurveTo(-0.34, -0.02, -0.17, -0.26, 0, -0.08);
      c.bezierCurveTo(0.17, -0.26, 0.34, -0.02, 0, 0.22);
    }, width * 1.2, thread), angle(i + 1) + Math.PI / 2);
    for (const r of [0.18, 0.34, 0.92]) ring(r, r > 0.9 ? 0 : 0.14, 1.2);
  } else if (kind === 6) { // Ferns
    for (let i = 0; i < SPOKES; i++) for (const r of [0.34, 0.5, 0.66, 0.82]) for (const s of [-1, 1]) line(1.7, (c) => {
      c.moveTo(...on(r - 0.08, i));
      c.quadraticCurveTo(...on(r + 0.03, i + s * 0.12), ...on(r + 0.05, i + (s * 0.34) / (r + 0.35)));
    });
    ring(0.2, 0, 1.4);
    ring(0.95, -0.02, 1);
  } else if (kind === 7) { // Blocks
    for (let k = 0; k < 4; k++) for (let i = 0; i < SPOKES; i++) if ((i + k) % 2) pen.form(withAlpha(thread, 0.55), (c) => {
      const [r0, r1] = [0.18 + k * 0.19, 0.37 + k * 0.19];
      c.moveTo(...on(r0, i));
      c.lineTo(...on(r1, i));
      c.lineTo(...on(r1, i + 1));
      c.lineTo(...on(r0, i + 1));
      c.closePath();
    }, 0);
    for (const r of [0.18, 0.37, 0.56, 0.75, 0.94]) ring(r, 0.03, 1);
  } else { // One line round and round, with loops
    line(1.5, (c) => {
      for (let i = 0; i <= 96; i++) c.lineTo(...on(0.12 + (i / 96) * 0.6, i / 2));
    });
    petals(0.72, 0.96, 0.7, withAlpha(thread, 0.4));
  }
  // The scalloped edge with dew
  line(1.6, (c) => {
    c.moveTo(...on(0.98, 0));
    for (let i = 0; i < SPOKES * 2; i++) c.quadraticCurveTo(...on(1.13, i / 2 + 0.25), ...on(0.98, i / 2 + 0.5));
  });
  for (let i = 0; i < SPOKES; i++) {
    pearlAt(pen, pearl, ...on(1.0, i), 0.036);
    if (i % 3 === 0) for (const r of [1.22, 1.4]) pearlAt(pen, pearl, ...on(r, i), 0.03);
  }
}
function pearlAt(pen: Pen, color: string, x: number, y: number, r: number) {
  const size = Math.max(r, 1.5 / pen.pixel);
  pen.disc(deep(pen.look, color, 0.55), x, y, size * 1.25);
  pen.disc(color, x, y, size);
  if (pen.pixel * r > 3) pen.disc(pen.look.pale, x - size * 0.3, y - size * 0.35, size * 0.35);
}
// ── Spiders ─────────

interface Tailor {
  body: string;
  mark: string;
  second: string;
  rims: string;
  hat: Hat;
  hatColor: string;
  back: number;
}
/** A round spider. The body is the origin; `hands` are its two front legs, the others hold on. */
function spider(pen: Pen, me: Tailor, hands: readonly [Dot, Dot], mood: Mood, held?: BeastPose['held'], turn = 0, grip = 0.42) {
  const { look } = pen;
  const leg = deep(look, me.body, 0.3);
  for (const s of [-1, 1]) for (let i = 0; i < 3; i++) {
    const end: Dot = [s * (grip - Math.abs(i - 1) * 0.05), [-0.27, -0.02, 0.24][i]];
    pen.limb(leg, [[s * 0.12, -0.05 + i * 0.05], [s * 0.3, [-0.3, -0.14, 0.03][i]], end], [0.024, 0.02, 0.014], 0.012);
    pen.disc(me.mark, ...end, 0.024);
  }
  pen.ball(me.body, 0, -0.06, 0.225, 0.215);
  pen.clip((c) => c.ellipse(0, -0.06, 0.225, 0.215, 0, 0, TAU), () => {
    ornament(pen, [2, 0, 6, 3, 5, 7, 4, 1][me.back % 8], me.mark, me.second, [-0.24, -0.3, 0.24, 0.17], 0.085);
    pen.arc(withAlpha(look.pale, 0.45), 0.024, 0, -0.06, 0.18, Math.PI * 1.1, Math.PI * 1.45);
  });
  pen.at(0, 0.09, 0.135, (head) => {
    head.ball(light(look, me.body, 0.42), 0, 0, 1.08, 0.94);
    const face = light(look, me.body, 0.42);
    const line = distinct(face, [look.ink, look.pale], 90);
    const dx = turn * 0.28;
    for (const s of [-1, 1]) {
      if (mood === 'shut' || mood === 'sleep' || mood === 'laugh') head.arc(line, 0.12, s * 0.42 + dx, mood === 'sleep' ? -0.2 : 0, 0.19, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
      else head.disc(line, s * 0.42 + dx, -0.08, 0.13, 0.17);
      head.disc(withAlpha(near(look, 5, 0.6), 0.55), s * 0.76 + dx, 0.32, 0.17, 0.11);
    }
    if (mood === 'laugh' || mood === 'open') head.disc(line, dx, 0.5, 0.17, 0.2);
    else head.arc(line, 0.1, dx, 0.2, 0.28, 0.2 * Math.PI, 0.8 * Math.PI);
    spectacles(head, me.rims, dx, -0.08, 0.42, 0.33);
  }, 0, false, 0.12);
  if (me.hat !== 'none') pen.at(0, -0.13, 0.2, (p) => drawHat(p, me.hat, me.hatColor, true), 0, false, 0.09);
  ([0, 1] as const).forEach((i) => {
    const start: Dot = [(i ? 1 : -1) * 0.14, 0.02];
    pen.limb(me.body, [start, bent(start, hands[i], 0.2, 0.2, i ? 1 : -1), hands[i]], [0.03, 0.026, 0.02], 0.014);
    const thing = held?.[i];
    if (thing) pen.at(...hands[i], 1, thing);
    pen.disc(me.mark, ...hands[i], 0.03);
  });
}
// ── The shop ─────────

interface Room {
  look: Look;
  own: readonly number[];
  rand: Rand;
  night: string;
  tones: readonly string[];
  thread: string;
  pearl: string;
  me: Tailor;
  /** Whether somebody comes */
  guest: boolean;
}
const needle = (room: Room, to: Dot) => (pen: Pen) => {
  pen.line(lerpColor(room.look.ink, room.look.pale, 0.8), 0.016, [-0.05, 0.05], [0.06, -0.08]);
  pen.stroke(room.pearl, 0.011, (c) => {
    c.moveTo(-0.05, 0.05);
    c.quadraticCurveTo(-0.02, 0.2, ...to);
  });
};
/** A tape with marks from a to b */
function tape(pen: Pen, room: Room, points: readonly Dot[]) {
  const color = near(room.look, 48, 0.8);
  pen.curve(deep(room.look, color, 0.6), 0.052, points);
  pen.curve(color, 0.034, points);
  if (pen.pixel > 60) for (const [i, [x, y]] of sampleLimb(points, points.map(() => 0), 6).entries()) if (i % 2) pen.disc(room.look.ink, x, y, 0.009);
}
/** White stitches along a line: this is not finished yet */
const basting = (pen: Pen, room: Room, points: readonly Dot[]) => sampleLimb(points, points.map(() => 0), 6).forEach(([x, y], i, all) => {
  if (i % 2 && all[i + 1]) pen.line(room.look.pale, 0.014, [x, y], [mix(x, all[i + 1][0], 0.8), mix(y, all[i + 1][1], 0.8)]);
});
/** An open coat, larger than who wears it. One sleeve is still missing. Neck at (0, -0.6), feet at y = 0 */
function coat(pen: Pen, room: Room, color: string, lining: string, long = 0.5) {
  for (const s of [-1, 1]) {
    const flap: Dot[] = [[s * 0.03, -0.6], [s * 0.15, -0.58], [s * 0.2, -0.4], [s * 0.26, -0.6 + long], [s * 0.08, -0.58 + long], [s * 0.06, -0.38]];
    pen.poly(color, flap);
    pen.facet(lining, [s * 0.03, -0.6], [s * 0.13, -0.54], [s * 0.07, -0.42]);
    basting(pen, room, [[s * 0.17, -0.53], [s * 0.2, -0.35], [s * 0.21, -0.63 + long]]);
    pen.disc(room.pearl, s * 0.075, -0.33, 0.018);
  }
}
const guest = (pen: Pen, room: Room, kind: BugKind, x: number, size: number, pose: Partial<BeastPose> = {}, gear: Gear = {}, over?: (pen: Pen) => void) => {
  const bug = bugOf(room.look, room.rand, kind, room.night);
  pen.at(x, 0, size, (p) => {
    drawBug(p, bug, { hands: [[-0.3, -0.62], [0.3, -0.62]], ...pose }, gear);
    over?.(p);
  });
};
/** What happens at a web. The branch is y = 0, the web hangs around (0, -0.72). */
type Story = (pen: Pen, room: Room) => void;
const boss = (pen: Pen, room: Room, x: number, y: number, hands: readonly [Dot, Dot], mood: Mood = 'smile', held?: BeastPose['held'], turn = 0) => pen.at(x, y, 0.88, (p) => spider(p, room.me, hands.map(([a, b]): Dot => [a * 1.12, b * 1.12]) as [Dot, Dot], mood, held, turn));
const STORIES: readonly Story[] = [
  (pen, room) => { // The fly comes back, because she trusts them
    boss(pen, room, -0.12, -0.86, [[-0.1, 0.36], [0.3, 0.32]], 'smile', [needle(room, [0.12, 0.22]), null], 0.4);
    if (room.guest) guest(pen, room, 'fly', 0.16, 0.7, { mood: 'shut', hands: [[-0.34, -0.56], [0.34, -0.56]] }, {}, (p) => coat(p, room, room.tones[0], room.tones[1], 0.42));
  },
  (pen, room) => { // A coat for the beetle
    boss(pen, room, 0.2, -0.88, [[-0.16, 0.24], [0.22, 0.3]], 'smile', undefined, -0.4);
    if (room.guest) guest(pen, room, 'beetle', -0.24, 0.8, { mood: 'laugh', turn: 0.3 }, {}, (p) => coat(p, room, room.tones[1], room.tones[2], 0.56));
    tape(pen, room, [[0.04, -0.64], [-0.06, -0.42], [0.02, -0.08]]);
  },
  (pen, room) => { // A hammock for the boss
    const { look, pearl, tones } = room;
    pen.form(withAlpha(look.pale, 0.9), (c) => {
      c.moveTo(-0.56, -0.92);
      c.quadraticCurveTo(0, -0.34, 0.56, -0.92);
      c.quadraticCurveTo(0, -0.62, -0.56, -0.92);
    }, 0.018);
    for (let i = 1; i < 10; i++) pearlAt(pen, pearl, -0.5 + i * 0.1, -0.88 + Math.sin((i / 10) * Math.PI) * 0.25, 0.018);
    pen.at(0.02, -0.78, 1, (p) => spider(p, room.me, [[-0.1, 0.18], [0.12, 0.18]], 'sleep'), 0.2);
    for (const [x, y, r] of [[0.2, -1.08, 0.03], [0.28, -1.18, 0.042], [0.38, -1.3, 0.055]]) pen.arc(look.pale, 0.016, x, y, r, 0, TAU);
    if (room.guest) guest(pen, room, 'ant', -0.02, 0.56, { mood: 'open', hands: [[-0.1, -0.5], [0.3, -0.74]] }, { hat: 'cap', hatColor: tones[0] });
  },
  (pen, room) => { // A lace collar
    boss(pen, room, -0.24, -0.88, [[-0.1, 0.3], [0.26, 0.26]], 'smile', undefined, 0.5);
    if (room.guest) guest(pen, room, 'moth', 0.2, 0.74, { mood: 'shut' }, { top: room.tones[0] }, (p) => {
      for (let i = 0; i < 9; i++) p.ball(room.look.pale, ...polar(0.17, Math.PI * (0.02 + (i / 8) * 0.96), 0, -0.6), 0.055, undefined, 0, 0.012);
      p.ball(room.look.pale, 0, -0.57, 0.15, 0.05, 0, 0.012);
    });
  },
  (pen, room) => { // Dew is sewn on by hand
    boss(pen, room, 0, -0.84, [[-0.26, 0.32], [0.24, 0.18]], 'shut', [null, needle(room, [-0.2, 0.2])]);
    const cloth: Dot[] = [[-0.5, -0.36], [-0.2, -0.46], [0.14, -0.42], [0.46, -0.5], [0.54, -0.04], [0.1, 0.03], [-0.52, 0]];
    pen.blob(room.tones[0], cloth);
    for (let j = 0; j < 3; j++) for (let i = 0; i < 7 - j; i++) pearlAt(pen, room.pearl, -0.4 + i * 0.135 + j * 0.05, -0.33 + j * 0.115 - i * 0.012, 0.024);
  },
  (pen, room) => { // At the mirror
    const { look, tones } = room;
    pen.at(0.44, 0.02, 1, (p) => {
      p.ball(tones[1], 0, -0.4, 0.16, 0.32);
      p.ball(lerpColor(near(look, 200, 0.75), look.pale, 0.4), 0, -0.4, 0.12, 0.27, 0, 0.012);
      p.line(look.pale, 0.024, [-0.05, -0.38], [0.04, -0.54]);
      for (const s of [-1, 1]) p.limb(tones[1], [[0, -0.1], [s * 0.12, 0]], [0.02, 0.018], 0.014);
    });
    boss(pen, room, -0.16, -0.92, [[-0.12, 0.28], [0.28, 0.2]], 'laugh', undefined, 0.4);
    if (room.guest) guest(pen, room, 'butterfly', -0.08, 0.7, { turn: 0.7, mood: 'smile', hands: [[-0.26, -0.34], [0.26, -0.34]] }, { hat: 'bow', hatColor: tones[2] }, (p) => {
      p.form(tones[0], (c) => {
        c.moveTo(-0.09, -0.44);
        c.lineTo(0.09, -0.44);
        c.quadraticCurveTo(0.2, -0.24, 0.27, -0.06);
        for (let i = 0; i < 5; i++) c.quadraticCurveTo(0.216 - i * 0.108, 0.02, 0.162 - i * 0.108, -0.06);
        c.closePath();
      });
      basting(p, room, [[-0.17, -0.18], [0, -0.14], [0.17, -0.18]]);
    });
  },
  (pen, room) => { // A pullover for a caterpillar
    const { look, tones } = room;
    boss(pen, room, 0.1, -0.88, [[-0.24, 0.32], [0.26, 0.36]], 'open', undefined, -0.3);
    const skin = near(look, 100, 0.58);
    for (let i = 0; i < 7; i++) {
      const [x, y] = [0.5 - i * 0.145, -0.13 - Math.abs(Math.sin(i * 0.9)) * 0.08];
      for (const s of [-0.035, 0.035]) pen.ball(tones[2], x + s, -0.01, 0.03, 0.022, 0, 0.01);
      const trace = (c: Ctx) => c.ellipse(x, y, 0.105, 0.13, 0, 0, TAU);
      pen.form(i === 0 ? skin : tones[0], trace);
      if (i) pen.clip(trace, () => {
        for (const k of [-0.05, 0.03]) pen.flat(i % 2 ? look.pale : tones[1], x + k, y - 0.2, 0.034, 0.4);
      });
    }
    pen.at(-0.46, -0.32, 0.125, (h) => bugHead(h, skin, 'laugh', -0.3));
    tape(pen, room, [[-0.16, -0.54], [0.1, -0.3], [0.36, -0.52]]);
  },
  (pen, room) => { // At the machine
    const { look, tones } = room;
    boss(pen, room, -0.18, -0.6, [[-0.12, 0.26], [0.3, 0.2]], 'smile', undefined, 0.5);
    pen.box(near(look, 30, 0.45), -0.56, -0.3, 1.12, 0.055, 0.01);
    for (const x of [-0.46, 0.42]) pen.box(near(look, 30, 0.36), x, -0.25, 0.045, 0.26, 0.01);
    pen.blob(tones[0], [[-0.4, -0.33], [-0.1, -0.36], [0.2, -0.33], [0.5, -0.36], [0.62, -0.1], [0.5, 0.02], [0.44, -0.22], [0, -0.3], [-0.38, -0.29]]);
    const iron = distinct(room.night, [lerpColor(look.ink, look.pale, 0.36), look.pale], 60);
    pen.form(iron, (c) => {
      c.moveTo(0.02, -0.34);
      c.lineTo(0.02, -0.56);
      c.lineTo(0.4, -0.58);
      c.lineTo(0.4, -0.34);
      c.lineTo(0.3, -0.34);
      c.lineTo(0.3, -0.48);
      c.lineTo(0.1, -0.47);
      c.lineTo(0.1, -0.34);
      c.closePath();
    });
    pen.ball(tones[1], 0.46, -0.52, 0.075);
    pen.disc(look.pale, 0.46, -0.52, 0.03);
    pen.box(tones[2], 0.17, -0.67, 0.07, 0.09, 0.01, 0.012);
  },
  (pen, room) => { // A suit on the stand, and a bee who had ordered stripes
    const { look, tones } = room;
    boss(pen, room, -0.04, -0.92, [[-0.18, 0.26], [0.22, 0.22]], 'open');
    pen.at(-0.32, 0, 1, (p) => {
      p.line(lerpColor(look.ink, look.pale, 0.4), 0.034, [0, -0.2], [0, 0]);
      p.limb(near(look, 30, 0.45), [[-0.12, 0], [0.12, 0]], [0.02, 0.02], 0.012);
      const bust: Dot[] = [[0, -0.62], [0.14, -0.55], [0.13, -0.38], [0.14, -0.16], [-0.14, -0.16], [-0.13, -0.38], [-0.14, -0.55]];
      p.blob(tones[0], bust);
      p.clip((c) => traceSmooth(c, bust), () => ornament(p, 4, tones[1], tones[1], [-0.16, -0.7, 0.16, 0], 0.07));
      basting(p, room, [[0, -0.6], [0, -0.17]]);
      p.ball(near(look, 30, 0.45), 0, -0.655, 0.035, undefined, 0, 0.012);
    });
    if (room.guest) guest(pen, room, 'bee', 0.28, 0.7, { mood: 'open', hands: [[-0.36, -0.5], [0.1, -0.44]] });
  },
  (pen, room) => { // The sleeves are too long
    boss(pen, room, 0.24, -0.9, [[-0.3, 0.2], [0.16, 0.3]], 'laugh', undefined, -0.5);
    if (room.guest) guest(pen, room, 'cricket', -0.16, 0.78, { mood: 'open', hands: [[-0.3, -0.42], [0.3, -0.42]] }, { top: room.tones[0], cloth: 0, trim: room.tones[1] }, (p) => {
      for (const s of [-1, 1]) p.limb(room.tones[0], [[s * 0.2, -0.47], [s * 0.32, -0.4], [s * 0.38, -0.1]], [0.045, 0.055, 0.075]);
      for (const s of [-1, 1]) basting(p, room, [[s * 0.31, -0.17], [s * 0.44, -0.14]]);
    });
  },
  (pen, room) => { // A cosy for the shell
    boss(pen, room, 0.02, -0.88, [[-0.22, 0.28], [0.2, 0.32]], 'smile', [needle(room, [0, 0.2]), null]);
    pen.at(0.04, 0, 0.82, (p) => {
      drawSnail(p, near(room.look, 60, 0.7), room.tones[0], room.tones[1], 7);
      p.ball(room.tones[2], -0.1, -0.63, 0.07);
    });
  },
  (pen, room) => { // Ladybirds in line for hats
    boss(pen, room, 0.02, -0.9, [[-0.2, 0.3], [0.22, 0.28]], 'shut');
    if (room.guest) for (const [i, x] of [-0.36, 0.02, 0.38].entries()) guest(pen, room, 'ladybird', x, 0.52 + (i % 2) * 0.08, { mood: i === 1 ? 'laugh' : 'smile', hands: [[-0.26, -0.36], [0.24, -0.8]] }, { hat: (['top', 'bow', 'straw'] as const)[i], hatColor: room.tones[i], top: room.tones[(i + 1) % 3] });
  },
];
const VISITORS: readonly Story[] = [
  (pen, room) => guest(pen, room, pick(BUGS, room.own[2]), 0, 0.62, { mood: 'smile', hands: [[-0.28, -0.36], [0.28, -0.3]], held: [null, (h) => {
    h.box(room.tones[1], -0.09, 0, 0.2, 0.2, 0.01, 0.016);
    h.arc(room.tones[1], 0.018, 0.01, 0, 0.05, Math.PI, TAU);
  }] }, { top: room.tones[0], cloth: 2 }),
  (pen, room) => guest(pen, room, pick(BUGS, room.own[2]), 0, 0.6, { mood: 'laugh', hands: [[-0.3, -0.8], [0.3, -0.8]] }, { hat: 'straw', hatColor: room.tones[0], scarf: room.tones[1] }),
  (pen, room) => { // Bobbins and a cushion for pins
    for (const [x, y, k] of [[-0.16, 0, 0], [0.12, 0, 1], [-0.02, -0.2, 2]]) {
      pen.box(near(room.look, 32, 0.6), x - 0.1, y - 0.2, 0.2, 0.035, 0.01, 0.014);
      pen.box(near(room.look, 32, 0.6), x - 0.1, y - 0.035, 0.2, 0.035, 0.01, 0.014);
      pen.box(room.tones[k], x - 0.075, y - 0.165, 0.15, 0.13, 0.02, 0.014);
      for (const dy of [0.12, 0.08]) pen.line(withAlpha(room.look.pale, 0.6), 0.012, [x - 0.07, y - dy - 0.01], [x + 0.07, y - dy + 0.01]);
    }
  },
];
// scheme-mode: semantic
export const spiderWebTailors: PatternGenerator = {
  name: 'spider-web-tailors',
  displayName: 'Spider Web Tailors',
  description: 'Spiders with spectacles keep a tailor shop between the branches: a fly comes back for a second fitting because she trusts them, a beetle gets a coat, one web is only a hammock for the boss, and dew is sewn on by hand.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const look = lookOf(bg, fgColors);
    const size = getParam(options, paramDefs, 'webSize');
    const orders = getParam(options, paramDefs, 'orders');
    const crowd = getParam(options, paramDefs, 'customers');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.375, 76);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.018);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, STORIES.length);
    const laces = deckOf(rand, LACES);
    const [shiftX, shiftY, tint] = rolls(forkRand(rand), 3);

    // Evening among the leaves
    const green = near(look, pick([160, 200, 130, 265], tint), 0.24);
    const night = look.single ? lerpColor(look.ink, look.pale, 0.1) : lerpColor(green, look.ink, 0.25);
    const leafTones = [0.14, 0.24, 0.34].map((by) => lerpColor(night, near(look, 130, 0.5), by));
    ctx.fillStyle = night;
    ctx.fillRect(-hx, -hy, hx * 2, hy * 2);
    const thread = distinct(night, [look.pale, light(look, near(look, 200, 0.8), 0.5)], 120);
    const pearl = distinct(night, [near(look, 48, 0.84), look.pale], 100);
    const wood = distinct(night, [near(look, 26, 0.42), light(look, near(look, 26, 0.42), 0.3), look.pale], 70);

    for (let j = Math.floor(-hy / 0.42) - 1; j * 0.42 < hy + 0.5; j++) for (let i = Math.floor(-hx / 0.5) - 1; i * 0.5 < hx + 0.5; i++) {
      const own = rolls(place(i, j, 1), 5);
      const long = 0.3 + own[3] * 0.24;
      pen.at((i + own[0]) * 0.5, (j + own[1]) * 0.42, long, (p) => {
        const tone = leafTones[Math.floor(own[4] * 3)];
        p.blob(tone, [[-1, 0], [-0.3, -0.42], [0.5, -0.32], [1.05, 0], [0.5, 0.32], [-0.3, 0.42]], 0);
        p.line(night, 0.05, [-0.9, 0], [0.9, 0]);
      }, own[2] * TAU);
    }

    const [cell, row] = [1.42, 1.32];
    const sy = shiftY * 0.6;
    const branchY = (x: number, j: number) => j * row + sy + 0.62 + Math.sin(x * 0.9 + j * 2.1) * 0.05 + Math.sin(x * 2.3 + j) * 0.025;
    const rows = [Math.floor((-hy - sy) / row) - 1, Math.ceil((hy - sy) / row) + 1];
    // The branches
    for (let j = rows[0]; j <= rows[1]; j++) {
      const bark = (from: number, to: number, color: string, extra: number) => {
        ctx.beginPath();
        for (let x = -hx - 0.2; x <= hx + 0.2; x += 0.12) ctx.lineTo(x, branchY(x, j) + from - extra);
        for (let x = hx + 0.2; x >= -hx - 0.2; x -= 0.12) ctx.lineTo(x, branchY(x, j) + to + Math.sin(x * 3.1 + j) * 0.014 + extra);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
      };
      for (let i = Math.floor(-hx / 0.71) - 2; i * 0.71 < hx + 1; i++) {
        const own = rolls(place(i, j, 2), 5);
        const x = (i + own[0] * 0.4) * 0.71;
        const y = branchY(x, j) + 0.03;
        const up = own[1] < 0.55 ? -1 : 1;
        const way = own[2] < 0.5 ? -1 : 1;
        const tip: Dot = [x + way * (0.3 + own[3] * 0.2), y + up * (0.28 + own[4] * 0.24)];
        pen.limb(wood, [[x, y], [x + way * 0.12, y + up * 0.12], tip], [0.04, 0.026, 0.012]);
        for (const k of [0.45, 0.75, 1]) {
          const [lx, ly] = between([x, y], tip, k);
          pen.at(lx, ly, 0.15, (p) => {
            const tone = distinct(night, [near(look, k > 0.8 ? 60 : 125, 0.55), look.pale], 45);
            p.blob(tone, [[0, 0], [0.4, -0.36], [1.05, 0], [0.4, 0.3]], 0.1);
          }, k * 5 + own[3] * 3);
        }
      }
      bark(-0.012, 0.115, deep(look, wood, 0.7), 0.014);
      bark(-0.012, 0.115, wood, 0);
      bark(-0.012, 0.03, light(look, wood, 0.28), 0);
      for (let i = Math.floor(-hx / 0.3) - 1; i * 0.3 < hx + 0.3; i++) {
        const x = (i + place(i, j, 3)() * 0.7) * 0.3;
        pen.line(deep(look, wood, 0.4), 0.014, [x, branchY(x, j) + 0.065], [x + 0.11, branchY(x + 0.11, j) + 0.07]);
      }
    }
    // Webs first, then everyone in front of them
    const each = (draw: (x: number, y: number, i: number, j: number) => void) => {
      for (let j = rows[0]; j <= rows[1]; j++) {
        const shift = shiftX + wrap(j, 2) * 0.5;
        for (let i = Math.floor(-hx / cell - shift) - 1; (i + shift) * cell < hx + 1; i++) {
          const x = (i + shift) * cell;
          if (see(x, branchY(x, j) - 0.6, 1)) draw(x, branchY(x, j), i, j);
        }
      }
    };
    each((x, y, i, j) => {
      const own = rolls(place(i, j, 4), 3);
      if (dealt(deck, i + j * 5) !== 2) pen.at(x + (own[0] - 0.5) * 0.12, y - 0.79, 0.56 * size, (p) => web(p, thread, pearl, dealt(laces, i + j * 4), own));
    });
    each((x, y, i, j) => {
      const stream = place(i, j, 5);
      const own = rolls(stream, 9);
      const start = Math.floor(own[0] * look.brights.length);
      const tones = [0, 1, 2, 3].map((k) => distinct(night, [look.brights[(start + k) % look.brights.length], light(look, look.brights[(start + k) % look.brights.length], 0.4), look.pale], 80));
      const body = tones[3];
      const me: Tailor = { body, mark: distinct(body, [look.pale, look.ink], 90), second: distinct(body, [tones[0], look.ink, look.pale], 80), rims: distinct(body, [tones[1], look.ink], 80), hat: pick(['none', 'cap', 'none', 'top', 'scarf', 'band', 'bobble'] as const, own[4]), hatColor: distinct(body, [tones[2], look.pale], 70), back: Math.floor(own[5] * 8) };
      const room: Room = { look, own, rand: stream, night, tones, thread, pearl, me, guest: own[6] < crowd + 0.05 };
      const story = dealt(deck, i + j * 5);
      if (own[7] < orders + 0.05 || story === 2) pen.at(x, y, 1, (p) => STORIES[story](p, room), 0, own[1] < 0.4);
      else pen.at(x, y - 0.76, 0.9, (p) => spider(p, me, [[-0.3, 0.3], [0.3, 0.3]], 'smile'));
      if (own[8] < crowd) {
        const side = x + cell / 2;
        pen.at(side, branchY(side, j), 0.86, (p) => VISITORS[wrap(i + j * 2, VISITORS.length)](p, { ...room, rand: place(i, j, 6) }), 0, own[2] < 0.5);
      }
    });
    ctx.restore();
  },
};
