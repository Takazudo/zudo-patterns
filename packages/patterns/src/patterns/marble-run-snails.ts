import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'slideSize', label: 'Slide Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'turns', label: 'Turns of the Slides', min: 1.4, max: 3.2, step: 0.2, defaultValue: 2.2 },
  { type: 'slider', key: 'snails', label: 'Snails', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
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

/** A place on a slide with the direction of travel. A rider stands to the left of it. */
interface Rail { x: number; y: number; turn: number }
/** The corner of the platform where all slides begin */
const TOP: Dot = [-1.02, -0.86];
function bezier(a: Dot, b: Dot, c: Dot, d: Dot, steps: number): Dot[] {
  return Array.from({ length: steps }, (_, i) => {
    const t = i / steps;
    const [p, q, r, s] = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
    return [a[0] * p + b[0] * q + c[0] * r + d[0] * s, a[1] * p + b[1] * q + c[1] * r + d[1] * s] as Dot;
  });
}
/** Puts the points of a line at equal distances */
function railsOf(points: readonly Dot[], gap: number): Rail[] {
  const rails: Rail[] = [];
  let left = 0;
  for (let i = 1; i < points.length; i++) {
    const [[x0, y0], [x1, y1]] = [points[i - 1], points[i]];
    const long = Math.hypot(x1 - x0, y1 - y0);
    const turn = Math.atan2(y1 - y0, x1 - x0);
    for (; left < long; left += gap) rails.push({ x: x0 + ((x1 - x0) * left) / long, y: y0 + ((y1 - y0) * left) / long, turn });
    left -= long;
  }
  return rails;
}
const WIDE = 0.066;
/** One piece of a slide: a dark underside, the body, and a light lip where the riders go */
function piece(pen: Pen, rails: readonly Rail[], color: string, joint: string, dim = false) {
  if (rails.length < 2) return;
  const { ctx, look } = pen;
  const side = (off: number) => {
    ctx.beginPath();
    for (const { x, y, turn } of rails) ctx.lineTo(x + Math.sin(turn) * off, y - Math.cos(turn) * off);
  };
  const paint = (tone: string, width: number, off = 0) => {
    side(off);
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    ctx.lineWidth = width;
    ctx.strokeStyle = tone;
    ctx.stroke();
  };
  const body = dim ? deep(look, color, 0.4) : color;
  paint(deep(look, color, 0.8), WIDE * 2 + 0.035);
  paint(body, WIDE * 2);
  paint(deep(look, body, 0.35), WIDE * 0.75, -WIDE * 0.62);
  paint(light(look, body, dim ? 0.25 : 0.62), WIDE * 0.5, WIDE * 0.72);
  if (pen.pixel > 40) for (let i = 6; i < rails.length - 2; i += 9) {
    const { x, y, turn } = rails[i];
    pen.line(joint, 0.022, [x + Math.sin(turn) * WIDE * 0.35, y - Math.cos(turn) * WIDE * 0.35], [x - Math.sin(turn) * WIDE * 0.9, y + Math.cos(turn) * WIDE * 0.9]);
  }
}
function bigLeaf(pen: Pen, color: string, long: number, wide: number) {
  const vein = deep(pen.look, color, 0.22);
  pen.form(color, (c) => {
    c.moveTo(0, 0);
    c.bezierCurveTo(long * 0.12, -wide * 1.25, long * 0.7, -wide * 0.95, long, 0);
    c.bezierCurveTo(long * 0.7, wide * 0.95, long * 0.12, wide * 1.25, 0, 0);
  }, 0.02, vein);
  pen.line(vein, 0.028, [-0.12, 0], [long * 0.94, 0]);
  for (let i = 1; i < 7; i++) for (const s of [-1, 1]) {
    const x = (i / 7.6) * long;
    pen.stroke(vein, 0.016, (c) => {
      c.moveTo(x, 0);
      c.quadraticCurveTo(x + long * 0.07, s * wide * 0.3, x + long * 0.15, s * wide * Math.sin((i / 7.6) * Math.PI) ** 0.7 * 0.62);
    });
  }
}
function dew(pen: Pen, x: number, y: number, r: number) {
  const { look } = pen;
  const water = lerpColor(near(look, 200, 0.76), look.pale, 0.4);
  pen.ball(water, x, y, r, r * 0.94, 0, 0.012);
  pen.disc(look.pale, x - r * 0.35, y - r * 0.38, r * 0.3, r * 0.22, -0.6);
}
function mushroom(pen: Pen, color: string) {
  const { look } = pen;
  const stalk = distinct(color, [look.pale, light(look, near(look, 40, 0.7), 0.6)], 60);
  pen.limb(stalk, [[0, 0], [0.012, -0.12], [0, -0.24]], [0.06, 0.045, 0.045]);
  const cap = (c: Ctx) => {
    c.moveTo(-0.23, -0.2);
    c.bezierCurveTo(-0.21, -0.46, 0.21, -0.46, 0.23, -0.2);
    c.quadraticCurveTo(0, -0.14, -0.23, -0.2);
    c.closePath();
  };
  pen.form(color, cap);
  pen.clip(cap, () => {
    for (const [x, y, r] of [[-0.12, -0.27, 0.036], [0.02, -0.33, 0.045], [0.14, -0.25, 0.034], [0, -0.2, 0.026]]) pen.disc(stalk, x, y, r);
  });
}
function moss(pen: Pen, x: number, y: number, r: number, color: string) {
  const { look } = pen;
  for (const [dx, dy, k] of [[-0.75, 0.12, 0.42], [0.75, 0.12, 0.42], [-0.35, -0.1, 0.5], [0.38, -0.08, 0.5], [0, 0.16, 0.7]]) pen.ball(color, x + dx * r, y + dy * r, k * r, k * r * 0.72);
  for (let i = 0; i < 9; i++) pen.disc(i % 3 ? light(look, color, 0.4) : deep(look, color, 0.35), x + (i / 8 - 0.5) * r * 1.8, y + Math.sin(i * 2.4) * r * 0.16 + r * 0.12, 0.02);
}
const stopwatch = (gold: string) => (pen: Pen) => {
  pen.flat(pen.look.ink, -0.02, -0.16, 0.04, 0.05);
  pen.ball(gold, 0, 0, 0.12);
  pen.disc(pen.look.pale, 0, 0, 0.085);
  pen.line(pen.look.ink, 0.02, [0, 0], [0.035, -0.055]);
};
// scheme-mode: semantic
export const marbleRunSnails: PatternGenerator = {
  name: 'marble-run-snails',
  displayName: 'Marble Run Snails',
  description: 'The snails have built the longest slide there is, curling in spirals, loops and corkscrews from leaf to leaf: some go down inside their shells, one climbs the wrong way, a queue waits at the top, a beetle holds the stopwatch and at the end there is moss.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const look = lookOf(bg, fgColors);
    const scale = getParam(options, paramDefs, 'slideSize');
    const turns = getParam(options, paramDefs, 'turns');
    const crowd = getParam(options, paramDefs, 'snails');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.305, 66) * scale;
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.018);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, 3);
    const shells = deckOf(rand, 9);
    const [shiftX, shiftY] = rolls(forkRand(rand), 2);
    const [cell, row] = [2.72, 2.42];

    const back = look.single ? lerpColor(look.ink, look.pale, look.night ? 0.12 : 0.92) : lerpColor(toned(look, near(look, 150, 0.5), look.night ? 0.14 : 0.9), look.night ? look.ink : look.pale, 0.35);
    const leaves = [0.24, 0.38, 0.16].map((by, k) => lerpColor(back, look.single ? (look.night ? look.pale : look.ink) : near(look, [125, 160, 95][k], 0.5), by * (look.night ? 1.1 : 1.15)));
    const mossTone = distinct(back, [near(look, 105, look.night ? 0.62 : 0.5), look.ink], 60);
    ctx.fillStyle = back;
    ctx.fillRect(-hx, -hy, hx * 2, hy * 2);

    const spots: { x: number; y: number; i: number; j: number }[] = [];
    for (let j = Math.floor(-hy / row) - 2; j * row < hy + 3; j++) for (let i = Math.floor(-hx / cell) - 2; i * cell < hx + 3; i++) {
      const spot = { x: (i + shiftX + wrap(j, 2) * 0.5) * cell, y: (j + shiftY) * row, i, j };
      if (see(spot.x, spot.y, 2.1)) spots.push(spot);
    }
    // Great leaves behind everything
    for (const { x, y, i, j } of spots) {
      const own = rolls(place(i, j, 1), 8);
      for (let k = 0; k < 4; k++) pen.at(x + (own[k] - 0.5) * 2.2, y + 1 - k * 0.6, 1, (p) => bigLeaf(p, leaves[(k + wrap(i + j, 3)) % 3], 1.7 + own[k + 4] * 0.5, 0.46), -Math.PI / 2 + (k % 2 ? 1 : -1) * (0.35 + own[k + 4] * 0.9));
      for (let k = 0; k < 5; k++) dew(pen, x + (own[k] - 0.5) * 2.7, y + (own[k + 3] - 0.5) * 2.3, 0.025 + own[7 - k] * 0.035);
    }

    for (const { x, y, i, j } of spots) {
      const own = rolls(place(i, j, 2), 8);
      const more = place(i, j, 3);
      const kind = dealt(deck, i + j * 2);
      const start = Math.floor(own[0] * look.brights.length);
      const color = distinct(back, [look.brights[start], ...look.brights, look.ink], 110);
      const second = distinct(back, [look.brights[(start + 1) % look.brights.length], deep(look, color, 0.5)], 90);
      const joint = deep(look, color, 0.45);
      const skins = [near(look, 42, 0.82), near(look, 20, 0.74), look.pale, near(look, 75, 0.7)].map((tone) => distinct(back, [distinct(color, [tone, light(look, tone, 0.6), deep(look, tone, 0.4)], 70)], 0));
      let dealtShell = i * 4 + j * 7;
      const snail = (p: Pen, sx: number, sy: number, turn: number, size: number, way: 'ride' | 'shell' | 'wrong' | 'wait') => {
        const mine = rolls(more, 4);
        const skin = distinct(back, [skins[Math.floor(mine[0] * 4)], near(look, 32, 0.62), near(look, 340, 0.6), look.pale, look.ink], 48);
        const shell = distinct(back, [distinct(skin, [look.brights[Math.floor(mine[1] * look.brights.length)], ...look.brights, look.ink], 80), look.ink], 60);
        const mark = distinct(shell, [look.pale, look.ink], 100);
        const style = dealt(shells, dealtShell++);
        p.at(sx, sy, size, (s) => {
          if (way === 'shell') {
            for (const [k, long] of [0.3, 0.42, 0.26].entries()) s.line(withAlpha(deep(look, color, 0.5), 0.75), 0.03, [-0.42, -0.14 - k * 0.17], [-0.42 - long, -0.14 - k * 0.17]);
            s.at(0, -0.31, 0.31, (q) => snailShell(q, shell, mark, style), mine[2] * TAU);
          } else drawSnail(s, skin, shell, mark, style, way === 'ride' ? (mine[3] < 0.6 ? 'laugh' : 'smile') : way === 'wrong' ? 'shut' : 'smile');
        }, turn, way === 'wrong', 0.032);
      };

      pen.at(x, y, 1, (p) => {
        // The way of the slide
        const steps = pen.pixel > 50 ? 46 : 26;
        let end: Dot;
        let size = 0.46;
        let points: Dot[];
        /** For a corkscrew: the phase of every point */
        const phases: number[] = [];
        if (kind === 0) {
          const [cx, cy, r] = [0.16, 0.06, 1.0];
          points = bezier(TOP, [-0.9, -0.84], [cx - r, -0.55], [cx - r, cy], 14);
          const far = (r - 0.3) / turns;
          size = Math.min(0.46, (far - 0.1) / 0.62);
          const count = Math.ceil(turns * steps);
          for (let k = 0; k <= count; k++) points.push(polar(r - (r - 0.3) * (k / count), Math.PI - (k / count) * turns * TAU, cx, cy));
          end = [cx, cy + 0.06];
        } else if (kind === 1) {
          const loops = Math.max(1, Math.round(turns));
          const r = Math.min(0.56, 0.36 + 0.34 / loops);
          const drift = (1.55 - r * 0.4) / loops;
          points = bezier(TOP, [-0.8, -0.84], [-1.0, 0.3], [-0.52, 0.3], 14);
          const count = loops * steps;
          for (let k = 0; k <= count; k++) {
            const turn = (k / steps) * TAU;
            const big = r * (1 - (k / count) * 0.18);
            points.push([-0.52 + (drift * k) / steps + Math.sin(turn) * big, 0.3 - big + (k / count) * 0.42 + Math.cos(turn) * big]);
          }
          const last = points[points.length - 1];
          points.push([last[0] + 0.12, last[1] + 0.02]);
          end = [last[0] + 0.24, last[1] + 0.1];
          size = Math.min(0.42, r * 0.8);
        } else {
          const n = Math.round(turns) + 0.5;
          const [cx, wide, from] = [0.14, 0.78, -0.62];
          points = bezier(TOP, [-0.94, -0.84], [cx - wide, -0.8], [cx - wide, from], 10);
          for (let k = 0; k < 10; k++) phases.push(-1.6);
          const count = Math.ceil(n * steps);
          for (let k = 0; k <= count; k++) {
            const turn = -Math.PI / 2 + (k / count) * n * TAU;
            points.push([cx + Math.sin(turn) * wide, from + (k / count) * 1.42 + Math.cos(turn) * 0.17]);
            phases.push(turn);
          }
          end = [cx + wide + 0.04, from + 1.54];
          size = Math.min(0.44, (1.42 / n - 0.13) / 0.66);
        }
        const rails = railsOf(points, 0.035);

        // What holds the slide up
        const stem = distinct(back, [near(look, 140, look.night ? 0.5 : 0.36), look.ink], 50);
        if (kind !== 2) for (const at of kind === 0 ? [0.2, 0.3, 0.36] : [0.2, 0.55, 0.85]) {
          const rail = rails[Math.floor(rails.length * at)];
          p.limb(stem, [[rail.x, rail.y], [rail.x + 0.05, (rail.y + 1.2) / 2], [rail.x - 0.04, 1.24]], [0.024, 0.03, 0.04]);
          p.ball(mossTone, rail.x - 0.04, 1.27, 0.13, 0.055);
        }
        if (kind === 2) {
          // Back of the corkscrew, the stalk, then the front
          const behind = (rail: Rail) => Math.abs(rail.turn) > Math.PI / 2;
          const runs: Rail[][] = [];
          for (const rail of rails) {
            const run = runs[runs.length - 1];
            if (run && behind(run[run.length - 1]) === behind(rail)) run.push(rail);
            else runs.push(run ? [run[run.length - 1], rail] : [rail]);
          }
          const front = (run: Rail[]) => !behind(run[run.length - 1]);
          for (const run of runs) if (!front(run)) piece(p, run.map((rail) => ({ ...rail, turn: rail.turn > 0 ? rail.turn - Math.PI : rail.turn + Math.PI })), color, joint, true);
          p.limb(stem, [[0.1, 1.28], [0.16, 0.5], [0.12, -0.4], [0.16, -1.0]], [0.09, 0.075, 0.07, 0.05]);
          p.ball(mossTone, 0.1, 1.3, 0.24, 0.07);
          for (const s of [-1, 1]) p.at(0.15, -0.92, 0.42, (q) => bigLeaf(q, stem, 1, 0.3), -Math.PI / 2 + s * 0.9);
          for (const run of runs) if (front(run)) piece(p, run, color, joint);
          // Sleeves where the front meets the back
          for (const run of runs.slice(1)) p.ball(joint, run[0].x, run[0].y, WIDE * 0.95, WIDE * 1.35);
        } else for (let k = 0; k < rails.length - 1; k += 18) piece(p, rails.slice(k, k + 20), color, joint);

        // Moss at the end, with one who has arrived
        moss(p, end[0], end[1] + 0.06, kind === 0 ? 0.2 : 0.3, mossTone);
        if (own[1] < crowd + 0.15) snail(p, end[0], end[1], 0, Math.min(size, 0.4), 'wait');

        // Riders
        const seats = kind === 2 ? rails.filter((rail) => Math.abs(rail.turn) < 0.5) : rails.slice(12, -8);
        const count = Math.round((kind === 0 ? 8 : 6) * crowd * (0.55 + turns * 0.2));
        const wrongAt = Math.floor(own[2] * count);
        for (let k = 0; k < count; k++) {
          const rail = seats[Math.floor(((k + 0.35 + own[3] * 0.3) / count) * seats.length)];
          const way = k === wrongAt && own[4] < 0.6 ? 'wrong' : (k + Math.floor(own[5] * 3)) % 3 === 0 ? 'shell' : 'ride';
          snail(p, rail.x + Math.sin(rail.turn) * WIDE * 0.9, rail.y - Math.cos(rail.turn) * WIDE * 0.9, rail.turn, size, way);
        }

        // The platform with the queue
        p.at(TOP[0] + 0.1, TOP[1] + 0.05, 1, (q) => bigLeaf(q, stem, 0.92, 0.13), Math.PI + 0.06);
        const queue = 1 + Math.round(crowd * 1.4);
        for (let k = 0; k < queue; k++) snail(p, TOP[0] - 0.02 - k * 0.36, TOP[1] + 0.03 + k * 0.02, 0.05, 0.42, 'wait');

        // The beetle with the stopwatch, on a toadstool
        const [bx, by] = kind === 0 ? [-1.04, 1.16] : [-0.86, 1.18];
        p.at(bx, by, 0.95, (q) => mushroom(q, second));
        p.at(bx, by - 0.37, 0.56, (q) => drawBug(q, bugOf(look, more, own[6] < 0.6 ? 'beetle' : 'ladybird', back), { hands: [[-0.3, -0.72], [0.3, -0.86]], held: [null, stopwatch(near(look, 46, 0.7))], mood: 'open', turn: 0.5 }, { hat: 'cap', hatColor: color }), 0, false, 0.026);
        for (const [mx, my, s] of [[1.12, 1.18, 0.62], [0.88, 1.24, 0.42]]) if (own[7] < 0.75) p.at(mx, my, s, (q) => mushroom(q, second));
      });
    }
    ctx.restore();
  },
};
