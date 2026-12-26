import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bagSize', label: 'Bag Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spill', label: 'Spill', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'secrets', label: 'Secrets', min: 0.1, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.8 }),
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

/** A colour that is only changed when it is darker or brighter than this range */
function within(look: Look, color: string, low: number, high: number): string {
  const span = Math.log(lightness(look.pale) / lightness(look.ink));
  if (span < 0.05) return color;
  const now = Math.log(lightness(color) / lightness(look.ink)) / span;
  return now < low ? toned(look, color, low) : now > high ? toned(look, color, high) : color;
}

/** The palette's colour closest to a hue, at a given brightness */
const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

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

// ── Things, seen from above. Each one fits into a circle with a radius of one. ─────────

interface Stuff {
  look: Look;
  /** Two colours of this thing */
  a: string;
  b: string;
  cream: string;
  wood: string;
  metal: string;
}
type Thing = (pen: Pen, stuff: Stuff) => void;
const eyes = (pen: Pen, x: number, y: number, gap: number, r: number) => {
  for (const s of [-1, 1]) pen.disc(pen.look.ink, x + s * gap, y, r, r * 1.2);
};
const smile = (pen: Pen, x: number, y: number, r: number) => pen.arc(pen.look.ink, 0.07, x, y, r, 0.3, Math.PI - 0.3);
const HAND: readonly Dot[] = [[-0.42, 0.9], [-0.46, 0.3], [-0.92, -0.06], [-0.84, -0.32], [-0.6, -0.3], [-0.38, -0.14], [-0.4, -0.72], [-0.24, -0.8], [-0.14, -0.7], [-0.1, -0.96], [0.08, -1], [0.16, -0.86], [0.3, -0.9], [0.4, -0.76], [0.42, -0.5], [0.6, -0.56], [0.68, -0.38], [0.5, 0.3], [0.44, 0.9]];
const glove = (kind: number): Thing => (pen, { look, a, b, cream }) => {
  const color = [a, b, cream][kind];
  const mark = kind === 2 ? a : cream;
  pen.blob(color, HAND);
  pen.clip((c) => traceSmooth(c, HAND), () => {
    if (kind === 0) for (const y of [-0.6, -0.25, 0.1, 0.45]) pen.line(mark, 0.14, [-1, y], [1, y]);
    if (kind === 1) for (let i = 0; i < 9; i++) pen.disc(mark, -0.24 + (i % 3) * 0.3, -0.5 + Math.floor(i / 3) * 0.36, 0.08);
    if (kind === 2) pen.facet(mark, [0, -0.36], [0.24, -0.02], [0, 0.32], [-0.24, -0.02]);
  });
  pen.box(deep(look, color, 0.25), -0.5, 0.62, 1.0, 0.36, 0.1);
};
const stick = (pen: Pen, color: string, w: number, from: number, to: number) => pen.box(color, from, -w, to - from, w * 2, w * 0.3);

const PLAIN: readonly Thing[] = [
  (pen, { a, look }) => { // Ruler
    stick(pen, near(look, 45, 0.76), 0.24, -1.35, 1.35);
    for (let i = 0; i < 12; i++) pen.line(look.ink, 0.045, [-1.2 + i * 0.22, -0.22], [-1.2 + i * 0.22, i % 3 ? -0.08 : 0.04]);
    pen.disc(a, 1.12, 0.06, 0.08);
  },
  (pen, { a, wood, look }) => { // Pencil
    stick(pen, a, 0.17, -1.0, 0.7);
    pen.line(light(look, a, 0.45), 0.07, [-0.95, 0], [0.66, 0]);
    pen.poly(light(look, wood, 0.6), [[0.7, -0.17], [1.2, 0], [0.7, 0.17]]);
    pen.facet(look.ink, [1.02, -0.06], [1.22, 0], [1.02, 0.06]);
    stick(pen, near(look, 350, 0.65), 0.17, -1.24, -1.0);
  },
  (pen, { a, cream, look }) => { // Exercise book
    pen.box(cream, -0.72, -0.92, 1.5, 1.88, 0.06);
    pen.box(a, -0.8, -0.98, 1.5, 1.88, 0.06);
    pen.flat(deep(look, a, 0.3), -0.8, -0.98, 0.24, 1.88, 0.05);
    pen.box(cream, -0.36, -0.66, 0.84, 0.5, 0.06, 0.05);
    pen.line(look.ink, 0.05, [-0.2, -0.46], [0, -0.52], [0.16, -0.42], [0.32, -0.48]);
  },
  (pen, { a, b, cream }) => { // Eraser with a paper sleeve
    pen.box(cream, -0.8, -0.42, 1.6, 0.84, 0.14);
    pen.box(a, -0.8, -0.44, 1.02, 0.88, 0.08);
    pen.flat(b, -0.34, -0.42, 0.24, 0.84);
  },
  (pen, { a, wood, metal, look }) => { // Sharpener and its curl
    pen.blob(light(look, wood, 0.5), [[0.2, 0.1], [0.7, -0.2], [1.1, 0.2], [0.94, 0.72], [0.4, 0.8], [0.52, 0.42]]);
    pen.arc(a, 0.1, 0.7, 0.3, 0.42, -0.6, 2);
    pen.box(a, -0.92, -0.52, 1.1, 0.9, 0.14);
    pen.poly(metal, [[-0.8, -0.36], [0.06, -0.24], [0.06, 0.12], [-0.8, 0.24]]);
    pen.disc(look.ink, -0.36, -0.06, 0.09);
  },
  (pen, { a, metal }) => { // Scissors
    for (const s of [-1, 1]) {
      pen.poly(metal, [[-0.1, s * 0.08], [1.2, s * -0.34], [1.24, s * -0.24], [0.1, s * -0.2]]);
      pen.form(a, (c) => {
        c.ellipse(-0.68, s * 0.42, 0.46, 0.32, s * -0.4, 0, TAU);
        c.moveTo(-0.5, s * 0.42);
        c.ellipse(-0.68, s * 0.42, 0.26, 0.15, s * -0.4, 0, TAU, true);
      });
    }
    pen.disc(pen.look.ink, 0, 0, 0.07);
  },
  (pen, { a, cream, look }) => { // Glue
    stick(pen, cream, 0.34, -0.9, 0.4);
    pen.flat(a, -0.7, -0.33, 0.7, 0.66);
    stick(pen, near(look, 5, 0.5), 0.24, 0.4, 0.62);
    pen.poly(near(look, 5, 0.5), [[0.62, -0.18], [1.02, -0.06], [1.02, 0.06], [0.62, 0.18]]);
    pen.blob(cream, [[1.0, -0.05], [1.2, -0.12], [1.36, 0.06], [1.22, 0.2], [1.04, 0.08]]);
  },
  (pen, { cream, look }) => { // Paint box
    pen.box(cream, -1.05, -0.6, 2.1, 1.2, 0.12);
    [5, 30, 48, 120, 205, 285, 340, 175].forEach((hue, i) => pen.ball(near(look, hue, 0.5 + (i % 2) * 0.12), -0.72 + (i % 4) * 0.48, i < 4 ? -0.26 : 0.26, 0.18, undefined, 0, 0.05));
  },
  (pen, { a, metal, wood, look }) => { // Brush
    stick(pen, wood, 0.08, -1.3, 0.5);
    stick(pen, metal, 0.12, 0.4, 0.72);
    pen.blob(a, [[0.7, -0.14], [0.96, -0.2], [1.36, 0], [0.96, 0.2], [0.7, 0.14]]);
    pen.disc(light(look, a, 0.5), 0.92, -0.05, 0.1, 0.05);
  },
  (pen, { look, a, b }) => { // Marbles
    for (const [x, y, r, c] of [[-0.42, -0.2, 0.42, a], [0.46, -0.3, 0.32, b], [0.1, 0.48, 0.36, near(look, 175, 0.55)]] as const) {
      pen.ball(c, x, y, r);
      pen.limb(light(look, c, 0.6), [[x - r * 0.6, y + r * 0.2], [x, y - r * 0.1], [x + r * 0.6, y + r * 0.3]], [0.02, 0.1, 0.02], 0);
      pen.disc(look.pale, x - r * 0.35, y - r * 0.45, r * 0.18);
    }
  },
  (pen, { cream, look }) => { // Paper plane
    pen.poly(cream, [[-1, -0.78], [1.15, 0], [-1, 0.78], [-0.66, 0.1], [-0.66, -0.1]]);
    pen.facet(deep(look, cream, 0.25), [-0.66, -0.1], [1.1, 0], [-0.66, 0.1], [-0.8, 0]);
  },
  (pen, { cream, look }) => { // A first draft
    pen.poly(cream, [[-0.7, -0.3], [-0.3, -0.76], [0.24, -0.66], [0.72, -0.34], [0.66, 0.24], [0.76, 0.5], [0.1, 0.74], [-0.42, 0.62], [-0.78, 0.2]]);
    for (const line of [[[-0.3, -0.7], [0, -0.1], [0.68, -0.3]], [[0, -0.1], [-0.6, 0.1]], [[0, -0.1], [0.2, 0.4], [0.06, 0.7]], [[0.2, 0.4], [0.6, 0.24]]] as const) pen.line(deep(look, cream, 0.35), 0.06, ...line);
  },
  (pen, { look, cream }) => { // Banana skin
    const yellow = near(look, 48, 0.78);
    for (const [a, bend] of [[0.2, 0.5], [1.5, -0.4], [2.9, 0.4], [4.6, -0.3]]) pen.limb(yellow, [polar(0.12, a), polar(0.62, a + bend * 0.3), polar(1.1, a + bend)], [0.22, 0.26, 0.08]);
    pen.ball(cream, 0, 0, 0.22);
    pen.disc(near(look, 30, 0.35), 0, 0, 0.08);
  },
  (pen, { a, b, cream, look }) => { // Juice
    pen.box(a, -0.72, -0.5, 1.44, 1, 0.05);
    pen.flat(light(look, a, 0.5), 0.36, -0.48, 0.34, 0.96);
    pen.ball(b, -0.22, 0, 0.3);
    pen.limb(near(look, 125, 0.45), [[-0.22, -0.28], [-0.02, -0.4]], [0.05, 0.08]);
    pen.line(look.ink, 0.17, [0.72, -0.2], [1.04, -0.2], [1.24, 0.06]);
    pen.line(cream, 0.09, [0.72, -0.2], [1.04, -0.2], [1.24, 0.06]);
  },
  (pen, { a, cream, look }) => { // One sock
    pen.limb(a, [[-0.86, -0.42], [0.1, -0.42], [0.46, -0.1], [0.5, 0.62]], [0.32, 0.32, 0.36, 0.34]);
    for (const x of [-0.56, -0.24]) pen.line(cream, 0.13, [x, -0.72], [x, -0.12]);
    pen.disc(light(look, a, 0.4), 0.5, 0.68, 0.24);
  },
  (pen, { a, b }) => { // Yo-yo
    pen.curve(pen.look.ink, 0.07, [[0.2, 0.3], [0.9, 0.7], [1.1, 0.1], [0.8, -0.3], [1.1, -0.7]]);
    pen.ball(a, -0.16, 0, 0.74);
    pen.ball(b, -0.16, 0, 0.4);
    pen.disc(pen.look.pale, -0.16, 0, 0.12);
  },
  (pen, { a, b, cream, look }) => { // Dice without any luck
    for (const [x, y, c, t] of [[-0.4, -0.2, a, 0.3], [0.5, 0.36, cream, -0.4]] as const) pen.at(x, y, 1, (p) => {
      p.box(c, -0.42, -0.42, 0.84, 0.84, 0.14);
      for (const [dx, dy] of [[-0.2, -0.2], [0.2, 0.2], [0, 0]]) p.disc(c === a ? look.pale : b, dx, dy, 0.09);
    }, t);
  },
  (pen, { a, b, look }) => { // Sweets in paper
    for (const [x, y, c, d, t] of [[-0.3, -0.36, a, b, 0.5], [0.34, 0.42, b, a, -0.3]] as const) pen.at(x, y, 1, (p) => {
      for (const s of [-1, 1]) p.poly(light(look, c, 0.4), [[s * 0.3, 0], [s * 0.78, -0.28], [s * 0.7, 0], [s * 0.78, 0.28]]);
      p.ball(c, 0, 0, 0.4, 0.32);
      p.arc(d, 0.09, 0, 0, 0.17, 0, 4.5);
    }, t);
  },
  (pen, { a, cream }) => { // Lollipop
    pen.line(pen.look.ink, 0.17, [0.2, 0.1], [1.25, 0.6]);
    pen.line(cream, 0.09, [0.2, 0.1], [1.25, 0.6]);
    pen.ball(a, -0.22, -0.1, 0.66);
    pen.stroke(cream, 0.13, (c) => {
      for (let t = 0; t < 14; t += 0.4) c.lineTo(...polar(0.04 + t * 0.036, t, -0.22, -0.1));
    });
  },
  (pen, { cream, look }) => { // Tennis ball
    const felt = near(look, 72, 0.74);
    pen.ball(felt, 0, 0, 0.74);
    pen.clip((c) => c.arc(0, 0, 0.72, 0, TAU), () => {
      for (const s of [-1, 1]) pen.arc(cream, 0.12, s * 0.98, 0, 0.66, 0, TAU);
    });
  },
  (pen, { wood, look, cream }) => { // Recorder
    stick(pen, light(look, wood, 0.25), 0.19, -1.3, 1.1);
    for (const x of [-0.82, 0.72]) pen.box(cream, x, -0.22, 0.14, 0.44, 0.02, 0.05);
    for (let i = 0; i < 5; i++) pen.disc(look.ink, -0.46 + i * 0.24, 0, 0.07);
    pen.box(light(look, wood, 0.25), 1.08, -0.27, 0.26, 0.54, 0.1);
  },
  (pen, { a, cream, look }) => { // Calculator that knows no figures
    pen.box(a, -0.66, -0.96, 1.32, 1.92, 0.14);
    pen.box(near(look, 95, 0.74), -0.48, -0.78, 0.96, 0.42, 0.05, 0.05);
    eyes(pen, 0, -0.62, 0.16, 0.05);
    smile(pen, 0, -0.58, 0.11);
    for (let i = 0; i < 9; i++) pen.flat(i === 8 ? near(look, 5, 0.5) : cream, -0.46 + (i % 3) * 0.34, -0.18 + Math.floor(i / 3) * 0.34, 0.24, 0.24, 0.06);
  },
  (pen, { look }) => { // Leaves from the way to school
    for (const [x, y, c, t] of [[-0.3, 0.1, near(look, 22, 0.52), 0.4], [0.46, -0.1, near(look, 90, 0.5), 2]] as const) pen.at(x, y, 1, (p) => {
      p.blob(c, [[0, -0.86], [0.42, -0.3], [0.34, 0.36], [0, 0.62], [-0.34, 0.36], [-0.42, -0.3]]);
      p.line(deep(look, c, 0.45), 0.06, [0, -0.66], [0, 0.94]);
      for (const y2 of [-0.3, 0, 0.3]) for (const s of [-1, 1]) p.line(deep(look, c, 0.45), 0.045, [0, y2 + 0.1], [s * 0.24, y2 - 0.08]);
    }, t);
  },
  (pen, { a, metal, look }) => { // Magnifier
    stick(pen, a, 0.15, 0.42, 1.3);
    pen.ball(metal, -0.2, 0, 0.74);
    pen.ball(lerpColor(look.pale, near(look, 205, 0.7), 0.4), -0.2, 0, 0.56, undefined, 0, 0.05);
    pen.arc(look.pale, 0.1, -0.2, 0, 0.38, 3.3, 4.6);
  },
  (pen, { a, b, look, cream }) => { // Toy car
    for (const x of [-0.6, 0.6]) for (const y of [-0.5, 0.5]) pen.box(look.ink, x - 0.2, y - 0.12, 0.4, 0.24, 0.06);
    pen.box(a, -1.05, -0.5, 2.1, 1, 0.26);
    pen.box(lerpColor(look.pale, near(look, 205, 0.7), 0.4), -0.44, -0.4, 0.96, 0.8, 0.14, 0.05);
    pen.box(b, -0.24, -0.38, 0.5, 0.76, 0.06, 0.05);
    for (const y of [-0.3, 0.3]) pen.disc(cream, 0.94, y, 0.08, 0.12);
  },
  (pen, { a, b, metal }) => { // Pins and clips
    for (const [x, y, c] of [[-0.5, -0.4, a], [0.1, 0.5, b]] as const) {
      pen.ball(c, x, y, 0.26);
      pen.ball(light(pen.look, c, 0.35), x, y, 0.12, undefined, 0, 0.04);
    }
    pen.stroke(metal, 0.1, (c) => {
      c.moveTo(0.3, 0.1);
      c.lineTo(0.3, -0.7);
      c.arc(0.48, -0.7, 0.18, Math.PI, 0);
      c.lineTo(0.66, 0.06);
      c.arc(0.55, 0.06, 0.11, 0, Math.PI);
      c.lineTo(0.44, -0.56);
    });
  },
];

const SECRET: readonly Thing[] = [
  (pen, { look, cream, wood }) => { // An apple with a history: a bite, a plaster and a tenant
    const red = near(look, 5, 0.48);
    pen.line(wood, 0.12, [0, -0.6], [0.12, -0.98]);
    pen.ball(near(look, 125, 0.45), 0.36, -0.86, 0.26, 0.12, -0.3);
    pen.blob(red, [[0, -0.62], [0.42, -0.72], [0.8, -0.3], [0.7, 0.4], [0.3, 0.8], [0, 0.7], [-0.3, 0.8], [-0.7, 0.4], [-0.8, -0.3], [-0.42, -0.72]]);
    pen.ball(cream, 0.66, 0.02, 0.27, 0.34, 0, 0.06);
    pen.at(-0.26, 0.24, 1, (p) => {
      p.box(light(look, wood, 0.65), -0.38, -0.12, 0.76, 0.24, 0.1, 0.05);
      p.flat(cream, -0.13, -0.1, 0.26, 0.2);
    }, -0.6);
    const worm = near(look, 90, 0.66);
    pen.limb(worm, [[-0.3, -0.36], [-0.5, -0.72], [-0.84, -0.7]], [0.11, 0.12, 0.15]);
    eyes(pen, -0.87, -0.74, 0.07, 0.035);
  },
  (pen, { look }) => { // Frog
    const green = near(look, 118, 0.5);
    for (const s of [-1, 1]) {
      pen.limb(green, [[-0.3, s * 0.3], [-0.9, s * 0.62], [-0.5, s * 0.86], [-1.05, s * 1.0]], [0.22, 0.18, 0.12, 0.09]);
      pen.limb(green, [[0.36, s * 0.34], [0.5, s * 0.74], [0.86, s * 0.84]], [0.14, 0.1, 0.09]);
    }
    pen.blob(green, [[-0.74, 0], [-0.46, -0.42], [0.2, -0.46], [0.82, -0.28], [0.98, 0], [0.82, 0.28], [0.2, 0.46], [-0.46, 0.42]]);
    for (const [x, y, r] of [[-0.3, -0.12, 0.13], [0, 0.18, 0.1], [-0.42, 0.18, 0.08], [0.1, -0.2, 0.08]]) pen.disc(deep(look, green, 0.3), x, y, r);
    for (const s of [-1, 1]) {
      pen.ball(light(look, green, 0.5), 0.56, s * 0.32, 0.2);
      pen.disc(look.ink, 0.6, s * 0.34, 0.1);
    }
  },
  (pen, { cream, look, a }) => { // The teacher as a dragon
    pen.poly(cream, [[-0.98, -0.8], [0.96, -0.86], [1.0, 0.8], [-0.94, 0.86]]);
    const green = near(look, 135, 0.45);
    pen.limb(green, [[-0.78, 0.6], [-0.4, 0.44], [-0.1, 0.5], [0.12, 0.1], [0.1, -0.34]], [0.05, 0.13, 0.26, 0.18, 0.13], 0.05);
    for (const [x, y] of [[-0.4, 0.26], [-0.2, 0.2], [-0.1, 0], [-0.08, -0.22]]) pen.facet(a, [x - 0.08, y + 0.04], [x - 0.1, y - 0.18], [x + 0.08, y - 0.02]);
    pen.poly(a, [[-0.12, 0.2], [-0.66, -0.42], [-0.3, -0.36], [-0.24, -0.6], [0.02, 0.08]], 0.05);
    pen.ball(green, 0.24, -0.44, 0.27, 0.18, 0, 0.05);
    // The glasses and the bun
    pen.ball(lerpColor(look.ink, look.pale, 0.4), 0.02, -0.68, 0.13, undefined, 0, 0.04);
    for (const x of [0.18, 0.4]) pen.stroke(look.ink, 0.05, (c) => c.arc(x, -0.48, 0.09, 0, TAU));
    for (const [y, l] of [[-0.42, 0.86], [-0.3, 0.8], [-0.2, 0.66]]) pen.limb(near(look, 22, 0.58), [[0.5, -0.36], [l, y]], [0.06, 0.02], 0);
    pen.line(look.ink, 0.05, [0.56, 0.7], [0.8, 0.3]);
    pen.disc(near(look, 5, 0.5), -0.86, -0.72, 0.09);
  },
  glove(0),
  glove(1),
  glove(2),
  (pen, { look, cream }) => { // A love note
    pen.box(cream, -0.96, -0.66, 1.92, 1.32, 0.06);
    pen.line(deep(look, cream, 0.4), 0.06, [-0.94, -0.62], [0, 0.12], [0.94, -0.62]);
    pen.form(near(look, 350, 0.52), (c) => {
      c.moveTo(0, 0.52);
      c.bezierCurveTo(-0.76, 0, -0.4, -0.5, 0, -0.1);
      c.bezierCurveTo(0.4, -0.5, 0.76, 0, 0, 0.52);
    });
  },
  (pen, { look, cream }) => { // A sandwich that is older than the bag
    const mould = near(look, 140, 0.55);
    pen.poly(light(look, near(look, 32, 0.5), 0.4), [[-0.9, 0.5], [0.06, -0.9], [0.96, 0.56]]);
    pen.limb(near(look, 100, 0.6), [[-0.94, 0.62], [-0.3, 0.7], [0.3, 0.62], [1.0, 0.68]], [0.1, 0.14, 0.12, 0.09]);
    for (const [x, y, r] of [[-0.3, 0.2, 0.26], [0.34, 0.12, 0.2], [0.04, -0.34, 0.16]]) {
      for (let i = 0; i < 8; i++) pen.disc(mould, ...polar(r, i * 0.785, x, y), r * 0.36);
      pen.disc(light(look, mould, 0.35), x, y, r * 0.8);
    }
    eyes(pen, 0.02, 0.18, 0.2, 0.08);
    pen.line(look.ink, 0.06, [-0.1, 0.42], [0.02, 0.36], [0.14, 0.42]);
    for (const [x, y] of [[-0.8, -0.5], [0.78, -0.4]]) {
      for (const s of [-1, 1]) pen.disc(withAlpha(cream, 0.9), x + s * 0.09, y - 0.08, 0.1, 0.05, s * -0.6);
      pen.disc(look.ink, x, y, 0.07);
    }
  },
  (pen, { look }) => { // The key to nothing
    const gold = near(look, 46, 0.68);
    pen.poly(gold, [[-0.2, -0.1], [1.1, -0.1], [1.1, 0.44], [0.92, 0.44], [0.92, 0.2], [0.76, 0.2], [0.76, 0.36], [0.58, 0.36], [0.58, 0.1], [-0.2, 0.1]]);
    for (const [x, y] of [[-0.86, -0.22], [-0.86, 0.22], [-0.5, -0.3], [-0.5, 0.3]]) pen.ball(gold, x, y, 0.28);
    pen.disc(gold, -0.62, 0, 0.36);
    pen.ball(deep(look, gold, 0.6), -0.64, 0, 0.17, undefined, 0, 0.03);
  },
  (pen, { look }) => { // Crab
    const red = near(look, 12, 0.52);
    for (const s of [-1, 1]) {
      for (const k of [0, 1, 2]) pen.limb(red, [[s * 0.4, 0.1 + k * 0.12], [s * 0.86, 0.1 + k * 0.22], [s * 0.96, 0.36 + k * 0.24]], [0.07, 0.06, 0.02]);
      pen.limb(red, [[s * 0.44, -0.12], [s * 0.82, -0.36], [s * 0.72, -0.66]], [0.09, 0.1, 0.12]);
      pen.poly(red, [[s * 0.5, -0.7], [s * 0.52, -1.12], [s * 0.72, -0.86], [s * 0.98, -1.04], [s * 0.94, -0.62]]);
    }
    pen.ball(red, 0, 0.1, 0.62, 0.44);
    eyes(pen, 0, -0.06, 0.18, 0.08);
    smile(pen, 0, 0.08, 0.16);
  },
  (pen, { a, look, cream }) => { // Shell
    const pink = light(look, a, 0.35);
    pen.form(pink, (c) => {
      c.moveTo(-0.2, 0.7);
      for (let i = 0; i < 6; i++) {
        const [x, y] = polar(0.98, Math.PI * (1.08 + i * 0.168), 0, 0.34);
        const [mx, my] = polar(1.18, Math.PI * (1.0 + i * 0.168), 0, 0.34);
        c.quadraticCurveTo(mx, my, x, y);
      }
      c.lineTo(0.2, 0.7);
      c.closePath();
    });
    for (let i = 0; i < 5; i++) pen.line(cream, 0.07, [0, 0.56], polar(0.84, Math.PI * (1.12 + i * 0.19), 0, 0.34));
  },
  (pen, { look }) => { // Starfish
    const orange = near(look, 26, 0.6);
    pen.blob(orange, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.44 : 1.04, (i / 10) * TAU - Math.PI / 2)));
    for (let i = 0; i < 5; i++) for (const r of [0.42, 0.64]) pen.disc(light(look, orange, 0.5), ...polar(r, (i / 5) * TAU - Math.PI / 2), 0.07);
    eyes(pen, 0, -0.06, 0.15, 0.06);
    smile(pen, 0, 0.02, 0.12);
  },
  (pen, { a, b, wood, look }) => { // Bucket and spade
    pen.poly(b, [[-0.95, -0.34], [0.12, -0.5], [0.12, 0.5], [-0.95, 0.34]]);
    pen.ball(light(look, b, 0.4), 0.12, 0, 0.2, 0.52);
    pen.disc(near(look, 42, 0.76), 0.14, 0, 0.13, 0.42);
    pen.arc(look.ink, 0.06, 0.06, 0, 0.62, -1.4, 1.4);
    pen.line(wood, 0.13, [-0.6, 0.84], [0.5, 0.74]);
    pen.blob(a, [[0.42, 0.52], [0.9, 0.5], [1.16, 0.68], [0.9, 0.9], [0.46, 0.94]]);
  },
  (pen, { look, a }) => { // Snail
    const skin = near(look, 40, 0.7);
    pen.limb(skin, [[-0.96, 0.3], [-0.2, 0.36], [0.6, 0.3], [0.9, 0]], [0.05, 0.18, 0.2, 0.18]);
    for (const [x, y] of [[0.98, -0.42], [1.2, -0.26]]) {
      pen.line(look.ink, 0.06, [0.94, -0.08], [x, y]);
      pen.disc(look.ink, x, y, 0.07);
    }
    pen.ball(a, -0.16, -0.12, 0.58);
    pen.stroke(light(look, a, 0.6), 0.1, (c) => {
      for (let t = 0; t < 12; t += 0.4) c.lineTo(...polar(0.05 + t * 0.036, t, -0.16, -0.12));
    });
  },
  (pen, { look }) => { // Mouse with a crumb
    const grey = lerpColor(look.ink, look.pale, 0.56);
    pen.curve(grey, 0.1, [[-0.6, 0], [-1.0, 0.3], [-1.2, -0.1], [-1.4, 0.1]]);
    pen.blob(grey, [[-0.74, 0], [-0.4, -0.42], [0.2, -0.36], [0.92, 0], [0.2, 0.36], [-0.4, 0.42]]);
    for (const s of [-1, 1]) {
      pen.ball(light(look, near(look, 350, 0.6), 0.3), 0.14, s * 0.38, 0.23);
      pen.disc(look.ink, 0.54, s * 0.13, 0.06);
    }
    pen.ball(near(look, 350, 0.6), 0.94, 0, 0.09);
    pen.ball(near(look, 46, 0.8), 1.2, 0.05, 0.16);
  },
  (pen, { look, b }) => { // Spider with shoes on
    for (const s of [-1, 1]) for (const k of [-1.5, -0.5, 0.5, 1.5]) {
      const foot: Dot = [k * 0.56, s * 0.94];
      pen.curve(look.ink, 0.075, [[k * 0.16, s * 0.2], [k * 0.46, s * 0.62], foot]);
      pen.ball(b, foot[0], foot[1], 0.13, 0.1);
    }
    const body = lerpColor(look.ink, look.pale, 0.24);
    pen.ball(body, -0.24, 0, 0.46, 0.4);
    pen.ball(body, 0.32, 0, 0.27);
    for (const s of [-1, 1]) pen.disc(look.pale, 0.42, s * 0.1, 0.07);
  },
  (pen, { a, look, cream }) => { // Dinosaur
    pen.limb(a, [[-1.15, 0.3], [-0.6, 0.12], [0, 0], [0.5, -0.36], [0.66, -0.72]], [0.05, 0.22, 0.4, 0.22, 0.17]);
    for (const x of [-0.34, 0.2]) pen.limb(a, [[x, 0.2], [x, 0.72]], [0.17, 0.14]);
    pen.limb(a, [[0.6, -0.74], [0.96, -0.68]], [0.2, 0.15]);
    for (const [x, y] of [[-0.6, -0.16], [-0.24, -0.4], [0.12, -0.44], [0.38, -0.66]]) pen.poly(light(look, a, 0.55), [[x - 0.14, y + 0.08], [x - 0.04, y - 0.26], [x + 0.16, y + 0.02]], 0.05);
    pen.disc(look.ink, 0.72, -0.8, 0.06);
    pen.disc(cream, -0.02, 0.1, 0.12);
  },
  (pen, { look, cream }) => { // Feather
    const blue = near(look, 210, 0.55);
    pen.blob(blue, [[-0.7, 0.3], [-0.2, -0.24], [0.6, -0.56], [1.15, -0.5], [0.8, 0.02], [0.1, 0.4]]);
    pen.curve(cream, 0.07, [[-1.15, 0.6], [-0.4, 0.2], [1.0, -0.46]]);
    for (const [x, y] of [[0.1, -0.02], [0.5, -0.2]]) pen.line(look.ink, 0.05, [x, y], [x + 0.12, y - 0.24]);
  },
  (pen, { look, wood }) => { // Chestnut and acorn
    const nut = lerpColor(near(look, 20, 0.36), look.ink, 0.1);
    pen.blob(nut, [[-0.9, 0], [-0.6, -0.5], [0, -0.46], [0.16, 0.1], [-0.3, 0.5], [-0.8, 0.36]]);
    pen.disc(light(look, wood, 0.6), -0.4, 0.26, 0.3, 0.14, -0.2);
    pen.at(0.6, 0.3, 1, (p) => {
      p.blob(near(look, 38, 0.62), [[-0.3, 0], [0.3, 0], [0.24, 0.42], [0, 0.64], [-0.24, 0.42]]);
      p.blob(nut, [[-0.38, 0.06], [-0.3, -0.24], [0, -0.32], [0.3, -0.24], [0.38, 0.06]]);
      p.line(look.ink, 0.08, [0, -0.32], [0.06, -0.52]);
    }, -0.5);
  },
  (pen, { a, b, metal, look }) => { // A robot that wanted to stay secret
    for (const s of [-1, 1]) {
      pen.line(metal, 0.12, [s * 0.4, 0.1], [s * 0.86, -0.24]);
      pen.ball(b, s * 0.9, -0.28, 0.13);
      pen.box(b, s * 0.26 - 0.13, 0.62, 0.26, 0.34, 0.06);
    }
    pen.box(a, -0.46, -0.06, 0.92, 0.74, 0.1);
    pen.box(metal, -0.38, -0.8, 0.76, 0.64, 0.12);
    eyes(pen, 0, -0.52, 0.16, 0.09);
    pen.line(look.ink, 0.07, [-0.16, -0.3], [0.16, -0.3]);
    pen.line(metal, 0.07, [0, -0.8], [0, -1.02]);
    pen.ball(b, 0, -1.06, 0.1);
  },
  (pen, { look }) => { // A small ghost out of the lost and found
    pen.blob(lerpColor(look.pale, look.ink, 0.05), [[0, -0.92], [0.56, -0.6], [0.62, 0.2], [0.78, 0.8], [0.4, 0.62], [0.14, 0.9], [-0.14, 0.62], [-0.44, 0.88], [-0.64, 0.4], [-0.56, -0.6]]);
    eyes(pen, 0, -0.34, 0.2, 0.1);
    pen.disc(look.ink, 0, 0.02, 0.1, 0.15);
    for (const s of [-1, 1]) pen.disc(near(look, 350, 0.65), s * 0.38, -0.08, 0.1, 0.07);
  },
  (pen, { a, b, look }) => { // Moth
    for (const s of [-1, 1]) {
      pen.blob(a, [[0.1, s * 0.08], [0.6, s * 0.86], [0.02, s * 1.04], [-0.34, s * 0.4]]);
      pen.blob(b, [[-0.1, s * 0.08], [-0.3, s * 0.7], [-0.8, s * 0.62], [-0.6, s * 0.16]]);
      pen.disc(look.pale, 0.16, s * 0.66, 0.16);
      pen.disc(look.ink, 0.16, s * 0.66, 0.08);
      pen.curve(look.ink, 0.05, [[0.5, s * 0.05], [0.8, s * 0.14], [0.92, s * 0.36]]);
    }
    pen.ball(lerpColor(look.ink, look.pale, 0.3), 0, 0, 0.58, 0.15);
  },
];
/** The crab, the shell, the star and the bucket belong to the bag with the beach */
const BEACH = [9, 10, 11, 12];

// ── Bags lie on their backs with the mouth to the right. The mouth is at x = 0. ─────────

type Bag = (pen: Pen, stuff: Stuff) => void;
/** The dark inside with a lining */
function mouth(pen: Pen, { look, b }: Stuff, half: number, deepness = 0.15) {
  pen.ball(light(look, b, 0.35), 0, 0, deepness, half);
  pen.ball(lerpColor(look.ink, b, 0.12), 0.015, 0, deepness * 0.66, half * 0.86, 0, 0.008);
}
const strap = (pen: Pen, color: string, points: readonly Dot[], w = 0.045) => pen.limb(color, points, points.map(() => w));
const buckle = (pen: Pen, metal: string, x: number, y: number) => {
  pen.box(metal, x - 0.05, y - 0.055, 0.1, 0.11, 0.015);
  pen.flat(pen.look.ink, x - 0.026, y - 0.03, 0.052, 0.06, 0.008);
};
const BAGS: readonly Bag[] = [
  (pen, stuff) => { // Satchel with a flap thrown back
    const { a, look, metal, wood } = stuff;
    strap(pen, wood, [[-0.8, -0.42], [-1.02, -0.62], [-0.7, -0.74], [-0.2, -0.62], [-0.1, -0.42]], 0.035);
    pen.box(a, -0.98, -0.5, 1, 1, [0.12, 0.05, 0.05, 0.12]);
    pen.box(deep(look, a, 0.18), -1.06, -0.46, 0.5, 0.92, [0.2, 0.03, 0.03, 0.2]);
    for (const y of [-0.24, 0.24]) {
      pen.box(wood, -0.96, y - 0.045, 0.86, 0.09, 0.02);
      buckle(pen, metal, -0.34, y);
    }
    mouth(pen, stuff, 0.47);
  },
  (pen, stuff) => { // Rucksack with a pocket
    const { a, b, look, metal } = stuff;
    for (const s of [-1, 1]) strap(pen, deep(look, a, 0.35), [[-0.2, s * 0.4], [-0.44, s * 0.66], [-0.86, s * 0.62], [-0.96, s * 0.34]]);
    pen.box(a, -1, -0.48, 1.02, 0.96, [0.3, 0.12, 0.12, 0.3]);
    pen.box(b, -0.9, -0.34, 0.52, 0.68, [0.18, 0.06, 0.06, 0.18]);
    pen.line(metal, 0.025, [-0.46, -0.28], [-0.46, 0.28]);
    pen.box(metal, -0.5, 0.14, 0.06, 0.13, 0.02, 0.01);
    pen.stroke(deep(look, a, 0.4), 0.035, (c) => c.arc(-1.02, 0, 0.1, 1.8, 4.5));
    for (const s of [-1, 1]) pen.line(light(look, a, 0.4), 0.02, [-0.3, s * 0.42], [-0.06, s * 0.42]);
    mouth(pen, stuff, 0.46);
  },
  (pen, stuff) => { // The hard box for small backs
    const { a, look, metal } = stuff;
    for (const s of [-1, 1]) strap(pen, deep(look, a, 0.3), [[-0.16, s * 0.3], [-0.3, s * 0.68], [-0.74, s * 0.7], [-0.9, s * 0.36]], 0.06);
    pen.box(deep(look, a, 0.25), -1.0, -0.47, 1.02, 0.94, 0.07);
    pen.box(a, -0.96, -0.42, 0.92, 0.84, 0.14);
    pen.stroke(light(look, a, 0.55), 0.018, (c) => c.roundRect(-0.9, -0.36, 0.8, 0.72, 0.1));
    for (const s of [-1, 1]) buckle(pen, metal, -0.72, s * 0.24);
    pen.ball(light(look, a, 0.55), -0.42, 0, 0.13);
    pen.disc(a, -0.42, 0, 0.06);
    mouth(pen, stuff, 0.44, 0.17);
  },
  (pen, stuff) => { // Gym sack on a cord
    const { a, look, cream } = stuff;
    const sack: Dot[] = [[-0.02, -0.34], [-0.3, -0.44], [-0.7, -0.52], [-1.04, -0.3], [-1.04, 0.3], [-0.7, 0.52], [-0.3, 0.44], [-0.02, 0.34]];
    pen.curve(look.ink, 0.045, [[-0.04, -0.3], [-0.3, -0.72], [-0.8, -0.72], [-1.12, -0.44], [-1.02, -0.26]]);
    pen.curve(cream, 0.022, [[-0.04, -0.3], [-0.3, -0.72], [-0.8, -0.72], [-1.12, -0.44], [-1.02, -0.26]]);
    pen.blob(a, sack);
    pen.clip((c) => traceSmooth(c, sack), () => {
      for (const x of [-0.98, -0.78, -0.58]) pen.flat(cream, x, -0.6, 0.1, 1.2);
      for (const y of [-0.24, -0.08, 0.08, 0.24]) pen.limb(withAlpha(look.ink, 0.25), [[0, y], [-0.3, y * 1.2]], [0.02, 0.002], 0);
    });
    mouth(pen, stuff, 0.36, 0.13);
  },
  (pen, stuff) => { // Cloth bag with a whale
    const { a, b, look, cream } = stuff;
    for (const y of [-0.26, 0.26]) strap(pen, deep(look, a, 0.25), [[-0.08, y - 0.12], [-0.4, y - 0.2 + (y > 0 ? 0.62 : -0.26)], [-0.14, y + (y > 0 ? 0.5 : -0.36)], [-0.02, y + 0.12]], 0.028);
    pen.poly(a, [[0.02, -0.5], [-1.02, -0.44], [-1.02, 0.44], [0.02, 0.5]]);
    pen.at(-0.54, 0.02, 0.3, (p) => {
      p.blob(b, [[-0.9, 0.1], [-0.6, -0.5], [0.2, -0.62], [0.86, -0.1], [0.6, 0.5], [-0.4, 0.54]]);
      p.poly(b, [[0.72, 0.1], [1.2, -0.44], [1.24, 0], [1.5, 0.24], [0.9, 0.3]]);
      p.disc(cream, -0.3, 0.34, 0.5, 0.16);
      p.disc(look.ink, -0.5, -0.06, 0.07);
      for (const s of [-1, 1]) p.curve(look.pale, 0.08, [[-0.2, -0.62], [-0.2 + s * 0.12, -0.96], [-0.2 + s * 0.36, -0.94]]);
    }, 0, false, 0.05);
    pen.line(light(look, a, 0.5), 0.02, [-0.1, -0.46], [-0.1, 0.46]);
    mouth(pen, stuff, 0.47, 0.12);
  },
  (pen, stuff) => { // A monster that only plays the bag
    const { a, b, look, cream } = stuff;
    for (const s of [-1, 1]) {
      pen.poly(b, [[-0.5, s * 0.42], [-0.62, s * 0.74], [-0.78, s * 0.4]]);
      strap(pen, deep(look, a, 0.35), [[-0.86, s * 0.34], [-1.12, s * 0.5], [-1.1, s * 0.16]], 0.035);
    }
    pen.blob(a, [[0.04, -0.5], [-0.4, -0.54], [-0.9, -0.42], [-1.04, 0], [-0.9, 0.42], [-0.4, 0.54], [0.04, 0.5]]);
    for (const [x, y, r] of [[-0.86, -0.18, 0.05], [-0.8, 0.2, 0.065], [-0.94, 0.04, 0.035]]) pen.disc(deep(look, a, 0.25), x, y, r);
    for (const s of [-1, 1]) {
      pen.ball(cream, -0.46, s * 0.2, 0.15);
      pen.disc(look.ink, -0.4, s * 0.18, 0.07);
    }
    mouth(pen, stuff, 0.48, 0.2);
    for (let i = 0; i < 6; i++) pen.poly(cream, [[-0.17 + Math.abs(i - 2.5) * 0.035, -0.36 + i * 0.13], [-0.02, -0.3 + i * 0.13], [-0.17 + Math.abs(i - 2.5) * 0.035, -0.25 + i * 0.13]], 0.012);
  },
  (pen, stuff) => { // Checked bag that rolls
    const { a, look, metal, cream } = stuff;
    for (const y of [-0.2, 0.2]) pen.line(metal, 0.035, [-0.9, y], [-1.34, y]);
    pen.box(look.ink, -1.4, -0.26, 0.09, 0.52, 0.04);
    for (const s of [-1, 1]) pen.box(look.ink, -0.24, s * 0.52 - 0.07, 0.2, 0.14, 0.05);
    pen.box(a, -1, -0.47, 1.02, 0.94, 0.1);
    pen.clip((c) => c.roundRect(-1, -0.47, 1.02, 0.94, 0.1), () => {
      const line = withAlpha(cream, 0.5);
      for (const k of [-0.84, -0.54, -0.24]) pen.flat(line, k, -0.5, 0.13, 1);
      for (const k of [-0.36, -0.06, 0.24]) pen.flat(line, -1, k, 1.1, 0.13);
    });
    pen.line(metal, 0.022, [-0.12, -0.44], [-0.12, 0.44]);
    mouth(pen, stuff, 0.44);
  },
];

/** Rings of the fan: how far, how many things and how large */
const RINGS: readonly (readonly [far: number, count: number, size: number])[] = [[0.4, 3, 0.18], [0.82, 4, 0.215], [1.26, 5, 0.19], [1.66, 4, 0.155]];

// scheme-mode: semantic — the ground for the floor, foregrounds for the bags and what was in them
export const schoolBagSpill: PatternGenerator = {
  name: 'school-bag-spill',
  displayName: 'School Bag Spill',
  description:
    'What falls out of a school bag: an apple with a history, a ruler, a frog, the teacher as a dragon, three left gloves, a love note, a sandwich older than the bag, a key to nothing and last summer’s beach.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'bagSize');
    const spill = getParam(options, paramDefs, 'spill');
    const secrets = getParam(options, paramDefs, 'secrets');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33, 72);
    const [slideX, slideY, firstBag, firstPlain, firstSecret, firstHue] = rolls(forkRand(rand), 6);
    const bagAt = forkPlaces(rand);
    const thingAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [3.12, 1.74];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.8];

    const goods = brights.map((color) => within(look, color, night ? 0.42 : 0.4, night ? 0.76 : 0.68));
    const cream = lerpColor(pale, near(look, 44, 0.9), single ? 0 : 0.08);
    const wood = lerpColor(near(look, 28, 0.44), ink, 0.08);
    const metal = lerpColor(ink, pale, 0.66);
    const floor = toned(look, lerpColor(bg, near(look, 34, 0.6), night ? 0.2 : 0.34), night ? 0.1 : 0.86);
    const sand = toned(look, near(look, 42, 0.8), night ? 0.62 : 0.74);

    // Boards
    pen.flat(floor, -halfX, -halfY, halfX * 2, halfY * 2);
    const seam = deep(look, floor, night ? 0.4 : 0.1);
    const lighter = light(look, floor, night ? 0.05 : 0.35);
    const board = 0.36;
    for (let j = Math.floor(-halfY / board); j * board < halfY; j++) {
      if (wrap(j, 2)) pen.flat(lighter, -halfX, j * board, halfX * 2, board);
      pen.line(seam, 0.012, [-halfX, j * board], [halfX, j * board]);
      for (let x = Math.floor(-halfX / 1.9) * 1.9 + wrap(j * 0.77, 1.9); x < halfX; x += 1.9) pen.line(seam, 0.012, [x, j * board], [x, (j + 1) * board]);
    }

    for (let row = Math.floor((-halfY - offY) / down) - 1; (row - 1) * down + offY < halfY; row++) {
      const shift = offX + wrap(row, 3) * across * 0.36;
      for (let col = Math.floor((-halfX - shift) / across) - 1; (col - 1) * across + shift < halfX; col++) {
        const serial = row * 3 + col * 2;
        const own = rolls(bagAt(row, col), 4);
        const kind = wrap(serial + Math.floor(firstBag * BAGS.length), BAGS.length);
        const beach = wrap(serial, 5) === 2 && secrets > 0.3;
        const color = (k: number) => goods[wrap(k + Math.floor(firstHue * 9), goods.length)];
        const mirror = wrap(row, 2) === 1;
        const bend = own[0] < 0.5 ? 1 : -1;
        pen.at(col * across + shift, row * down + offY, 1, (p) => {
          // A place in the fan: how far from the mouth, and where between its edges (-1 to 1)
          const place = (far: number, side: number): Dot => {
            const y = side * Math.min(0.74, 0.2 + far * 0.52);
            return [far * 1.0 - y * y * 0.26, y + bend * 0.13 * far * far * (1.62 - far)];
          };
          if (beach) {
            const edge = Array.from({ length: 15 }, (_, i): Dot => {
              const a = (i / 14 - 0.5) * 2;
              const [x, y] = place(1.2 + 0.18 * Math.sin(i * 2.3) - a * a * 0.25, a * 1.02);
              return [x, y];
            });
            const shape: Dot[] = [[0, -0.3], place(0.5, -0.9), ...edge, place(0.5, 0.9), [0, 0.3]];
            p.at(0.02, 0.035, 1, (q) => q.blob(withAlpha(ink, 0.18), shape, 0));
            p.blob(sand, shape);
            p.clip((c) => traceSmooth(c, shape), () => {
              for (let i = 0; i < 70; i++) p.disc(i % 3 ? deep(look, sand, 0.25) : look.pale, ...place(((i * 0.618) % 1) * 1.4, (((i * 0.414) % 1) - 0.5) * 2), 0.011);
              for (const f of [0.62, 1.02]) p.curve(deep(look, sand, 0.16), 0.022, [-0.7, -0.35, 0, 0.35, 0.7].map((s, i) => place(f + (i % 2) * 0.05, s)));
            });
          } else {
            // A fan in stripes shows where everything came from
            const tint = color(serial + 1 + (serial % 2 ? 0 : 1));
            const reach = (side: number) => 1.52 - side * side * 0.16;
            for (let i = 0; i < 6; i++) {
              const [s0, s1] = [-1 + i / 3, -1 + (i + 1) / 3];
              const steps = Array.from({ length: 9 }, (_, k) => k / 8);
              p.poly(toned(look, tint, night ? 0.2 + (i % 2) * 0.06 : 0.84 - (i % 2) * 0.08), [...steps.map((t) => place(t * reach(s0), s0)), ...[0.25, 0.5, 0.75].map((t) => place(reach(mix(s0, s1, t)) + 0.05 * Math.sin(t * Math.PI), mix(s0, s1, t))), ...steps.map((t) => place((1 - t) * reach(s1), s1))], 0);
            }
          }
          const stuffOf = (k: number): Stuff => ({ look, a: color(k), b: color(k + 1 + (k % 2)), cream, wood, metal });
          p.at(0, 0, size, (bag) => {
            bag.ctx.save();
            bag.ctx.translate(0.03, 0.05);
            bag.box(withAlpha(ink, 0.22), -1.03, -0.5, 1.06, 1, 0.16, 0);
            bag.ctx.restore();
            BAGS[kind](bag, stuffOf(serial));
            if (own[1] < secrets * 0.75) for (const s of [-1, 1]) {
              // Somebody still lives in there
              bag.disc(near(look, 60, 0.86), 0.02, 0.22 * bend + s * 0.045, 0.024, 0.03);
              bag.disc(ink, 0.03, 0.22 * bend + s * 0.045, 0.01, 0.017);
            }
          }, (own[2] - 0.5) * 0.14);

          let slot = 0;
          for (const [ring, [far, count, scale]] of RINGS.entries()) for (let i = 0; i < count; i++, slot++) {
            const [here, hidden, turn, nudge, grow] = rolls(thingAt(row * 64 + col, slot), 5);
            if (here > spill * (1.25 - ring * 0.13)) continue;
            const side = count === 1 ? 0 : (i / (count - 1)) * 2 - 1;
            const [x, y] = place(far * (0.9 + size * 0.1) + ((i + ring) % 2) * 0.07 + (nudge - 0.5) * 0.06, side);
            const beachy = beach && (slot * 3) % 4 < 2;
            const secret = beachy || hidden < secrets * 0.68;
            const order = beachy ? BEACH[(slot >> 1) % 4] : wrap((secret ? firstSecret : firstPlain) * 97 + (serial * 9 + slot) * 7, secret ? SECRET.length : PLAIN.length);
            const thing = secret ? SECRET[Math.floor(order)] : PLAIN[Math.floor(order)];
            const s = scale * (0.92 + grow * 0.28);
            p.disc(withAlpha(ink, 0.16), x + 0.015, y + 0.035, s * 0.8, s * 0.7);
            const lean = secret ? (turn - 0.5) * 0.9 : (turn - 0.5) * 2.6 + side * 0.5;
            p.at(x, y, s, (q) => thing(q, stuffOf(serial + slot * 2 + 1)), lean, mirror && secret, 0.016 / s);
          }
        }, (own[3] - 0.5) * 0.1, mirror);
      }
    }
    ctx.restore();
  },
};
