import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'leopardSize', label: 'Leopard Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spots', label: 'Spots (chalk marks to finished)', min: 0.15, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'workshop', label: 'Workshop (rails, boxes, tailors)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const nth = <T,>(list: readonly T[], index: number): T => list[wrapIndex(index, list.length)];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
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

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const all = [bg, ...fgColors];
  // A palette without any contrast gets black or white as its second tone
  const flat = all.every((color) => contrastRatio(color, bg) < 1.4);
  const byLight = (flat ? [...all, contrastingColor(bg, ['#ffffff', '#111111'])] : all).sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  return {
    bg,
    ink,
    pale,
    brights: single ? [0.62, 0.34, 0.8].map((by) => lerpColor(ink, pale, by)) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp(Math.log(lightness(color) / lightness(ink)) / span, 0, 1);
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

// ── Spots ─────────

/** 0 a rosette, 1 a flower, 2 a plain dot, 3 a ring, 4 a star */
type SpotKind = 0 | 1 | 2 | 3 | 4;

interface Coat {
  base: string;
  belly: string;
  /** The dark part of a spot and what shines through it */
  dark: string;
  tint: string;
  line: string;
  eye: string;
  nose: string;
  kind: SpotKind | 'all';
}

function drawSpot(pen: Pen, { dark, tint }: Pick<Coat, 'dark' | 'tint'>, x: number, y: number, r: number, turn: number, kind: SpotKind) {
  const { ctx } = pen;
  if (kind === 0) {
    pen.disc(tint, x, y, r * 0.72);
    ctx.lineCap = 'round';
    ctx.lineWidth = r * 0.52;
    ctx.strokeStyle = dark;
    for (const [from, to] of [[0, 1.35], [2.05, 3.3], [4, 5.45]]) {
      ctx.beginPath();
      ctx.arc(x, y, r * 0.78, turn + from, turn + to);
      ctx.stroke();
    }
  } else if (kind === 1) {
    for (let i = 0; i < 5; i++) pen.disc(dark, ...polar(r * 0.6, turn + (i / 5) * TAU, x, y), r * 0.44);
    pen.disc(tint, x, y, r * 0.38);
  } else if (kind === 2) pen.disc(dark, x, y, r * 0.62);
  else if (kind === 3) {
    pen.disc(dark, x, y, r);
    pen.disc(tint, x, y, r * 0.5);
  } else pen.facet(dark, ...Array.from({ length: 10 }, (_, i): Dot => polar(i % 2 ? r * 0.48 : r * 1.1, turn + (i / 10) * TAU, x, y)));
}

type Spot = readonly [x: number, y: number, r: number];

/** Spots on one part of a body. What is not finished yet is a circle of chalk. */
function sew(pen: Pen, coat: Coat, trace: (c: Ctx) => void, spots: readonly Spot[], done: (index: number, spot: Spot) => boolean) {
  const chalk = contrastRatio(coat.base, pen.look.pale) > 1.5 ? pen.look.pale : coat.dark;
  pen.clip(trace, () => spots.forEach((spot, i) => {
    const [x, y, r] = spot;
    if (done(i, spot)) drawSpot(pen, coat, x, y, r, i * 2.4, coat.kind === 'all' ? (((i * 3) % 5) as SpotKind) : coat.kind);
    else if (pen.pixel > 50) for (let k = 0; k < 5; k++) pen.arc(withAlpha(chalk, 0.9), 0.012, x, y, r * 0.85, (k / 5) * TAU, (k / 5) * TAU + 0.75);
  }));
}

// ── Cats ─────────
// One unit is the height of a sitting leopard. They stand on y = 0 and look to the right.

type Mood = 'calm' | 'shut' | 'cross' | 'glad';

/** A face with a half width of one, turned to the right by `dir` (0 to 1) */
function drawFace(pen: Pen, coat: Coat, mood: Mood, dir = 0, slim = false) {
  const { base, belly, dark, line, eye, nose } = coat;
  const { look } = pen;
  const x = dir * 0.26;
  for (const side of [-1, 1]) {
    pen.ball(base, side * 0.68 - x * 0.4, -0.7, 0.32, 0.31);
    pen.disc(dark, side * 0.7 - x * 0.4, -0.72, 0.18, 0.17);
    pen.disc(belly, side * 0.7 - x * 0.4, -0.62, 0.1, 0.08);
  }
  pen.blob(base, [[0, -0.84], [0.5, -0.76], [0.84, -0.3], [0.9, 0.18], [0.62, 0.6], [0.3, 0.86], [0, 0.9], [-0.3, 0.86], [-0.62, 0.6], [-0.9, 0.18], [-0.84, -0.3], [-0.5, -0.76]]);
  pen.disc(belly, x, 0.68, 0.3, 0.2);
  for (const side of [-1, 1]) {
    pen.disc(belly, x + side * 0.24, 0.42, 0.3, 0.24);
    pen.disc(belly, x * 0.8 + side * 0.42, -0.32, 0.17, 0.09, side * 0.3);
  }
  // Small spots on the brow and the cheeks
  if (coat.kind !== 'all') for (const [sx, sy, r] of [[0, -0.62, 0.075], [0.2, -0.58, 0.07], [0.12, -0.42, 0.06], [0.36, -0.56, 0.06], [0.68, -0.2, 0.07], [0.7, 0.24, 0.065], [0.58, 0.44, 0.055]]) for (const side of sx ? [-1, 1] : [1]) pen.disc(dark, x * 0.6 + side * sx, sy, r, r * 0.8);
  for (const side of [-1, 1]) {
    const ex = x * 0.85 + side * 0.4;
    if (mood === 'shut' || mood === 'glad') pen.arc(line, 0.09, ex, mood === 'glad' ? 0.03 : -0.1, 0.16, mood === 'glad' ? Math.PI * 1.1 : Math.PI * 0.1, mood === 'glad' ? Math.PI * 1.9 : Math.PI * 0.9);
    else {
      pen.form(line, (c) => c.ellipse(ex, -0.05, 0.2, 0.17, side * -0.3, 0, TAU), 0);
      pen.disc(eye, ex, -0.05, 0.135, 0.13);
      pen.disc(look.ink, ex + dir * 0.03, -0.04, 0.06, 0.1);
      pen.disc(look.pale, ex + 0.05, -0.09, 0.03);
      if (mood === 'cross') pen.form(base, (c) => {
        c.moveTo(ex - side * 0.24, -0.16);
        c.lineTo(ex + side * 0.26, -0.3);
        c.lineTo(ex - side * 0.2, -0.32);
        c.closePath();
      }, 0);
    }
    if (slim) pen.curve(line, 0.08, [[ex - side * 0.12, 0.06], [x * 0.9 + side * 0.24, 0.26], [x + side * 0.27, 0.5]]);
    for (const [dx, dy] of [[0.24, 0.38], [0.34, 0.46], [0.22, 0.5]]) pen.disc(line, x + side * dx, dy, 0.022);
    if (pen.pixel > 24) for (const k of [0, 1]) pen.line(withAlpha(line, 0.7), 0.02, [x + side * 0.42, 0.42 + k * 0.09], [x + side * 0.98, 0.36 + k * 0.17]);
  }
  pen.form(nose, (c) => traceSmooth(c, [[x - 0.17, 0.14], [x, 0.11], [x + 0.17, 0.14], [x + 0.05, 0.3], [x - 0.05, 0.3]]), 0.04);
  pen.line(line, 0.05, [x, 0.3], [x, 0.4]);
  const smile = mood === 'cross' ? -1 : 1;
  for (const side of [-1, 1]) pen.curve(line, 0.05, [[x, smile > 0 ? 0.4 : 0.46], [x + side * 0.1, 0.46 + (smile > 0 ? 0.03 : -0.06)], [x + side * 0.2, smile > 0 ? 0.42 : 0.52]]);
}

const faceAt = (pen: Pen, x: number, y: number, size: number, coat: Coat, mood: Mood, dir = 0, turn = 0, slim = false) => pen.at(x, y, size, (p) => drawFace(p, coat, mood, dir, slim), turn, false, 0.09);

function drawTail(pen: Pen, coat: Coat, points: readonly Dot[], done = true) {
  pen.limb(coat.base, points, [0.05, 0.046, 0.044, 0.04]);
  const spots = sampleLimb(points, [1], 4);
  spots.forEach(([x, y], i) => {
    if (i > 1 && i < spots.length - 1 && done) pen.disc(coat.dark, x, y, 0.026, 0.024);
  });
  const [ax, ay] = spots[spots.length - 2];
  const [bx, by] = spots[spots.length - 1];
  pen.limb(coat.dark, [[ax, ay], [bx, by]], [0.04, 0.04], 0);
}

const pawAt = (pen: Pen, coat: Coat, x: number, y: number) => {
  pen.ball(coat.base, x, y - 0.035, 0.068, 0.04);
  for (const k of [-0.02, 0.022]) pen.line(coat.line, 0.01, [x + k, y - 0.045], [x + k + 0.003, y - 0.01]);
};

type Done = (index: number, spot: Spot) => boolean;

/** Sits upright, seen from the side, with a long tail */
function sitting(pen: Pen, coat: Coat, mood: Mood, done: Done, { slim = false, dir = 0.4, turn = 0, cape }: { slim?: boolean; dir?: number; turn?: number; cape?: (pen: Pen, body: (c: Ctx) => void) => void } = {}) {
  const thin = slim ? 0.8 : 1;
  drawTail(pen, coat, [[-0.24, -0.06], [-0.46, -0.03], [-0.6, -0.16], [-0.56, -0.36]]);
  pen.at(0, 0, 1, (p) => {
    p.limb(deep(p.look, coat.base, 0.14), [[0.18, -0.42], [0.27, -0.2], [0.27, -0.05]], [0.075 * thin, 0.055, 0.048]);
    pawAt(p, coat, 0.31, 0);
    const outline: Dot[] = [[0.08, -0.84], [-0.06 * thin, -0.66], [-0.22 * thin, -0.44], [-0.34 * thin, -0.2], [-0.3 * thin, -0.03], [-0.12, 0], [0.1, -0.01], [0.17, -0.18], [0.25, -0.38], [0.27, -0.62], [0.22, -0.8]];
    const body = (c: Ctx) => traceSmooth(c, outline);
    p.form(coat.base, body);
    p.clip(body, () => p.blob(coat.belly, [[0.3, -0.72], [0.17, -0.6], [0.14, -0.34], [0.2, -0.1], [0.34, -0.3]], 0));
    const small = slim ? 0.6 : 1;
    sew(p, coat, body, [[-0.02, -0.68, 0.055 * small], [0.09, -0.61, 0.05 * small], [-0.12, -0.55, 0.066 * small], [0.01, -0.5, 0.062 * small], [-0.23, -0.4, 0.068 * small], [-0.09, -0.4, 0.07 * small], [0.05, -0.37, 0.058 * small], [-0.3, -0.25, 0.06 * small], [0.1, -0.74, 0.04 * small], [0.05, -0.25, 0.045 * small]], done);
    const haunch = (c: Ctx) => c.ellipse(-0.1, -0.17, 0.2 * thin, 0.16, -0.15, 0, TAU);
    p.form(coat.base, haunch, 0.018);
    sew(p, coat, haunch, [[-0.2, -0.22, 0.055 * small], [-0.08, -0.25, 0.058 * small], [0.03, -0.2, 0.048 * small], [-0.15, -0.11, 0.05 * small], [-0.03, -0.12, 0.05 * small], [-0.24, -0.12, 0.04 * small]], (i, spot) => done(i + 10, spot));
    pawAt(p, coat, 0.07, 0);
    p.limb(coat.base, [[0.13, -0.46], [0.19, -0.24], [0.17, -0.05]], [0.085 * thin, 0.058, 0.05]);
    pawAt(p, coat, 0.21, 0.005);
    for (const [k, [x, y]] of [[0.14, -0.38], [0.18, -0.27], [0.17, -0.17]].entries()) if (done(k + 16, [x, y, 0.02])) p.disc(coat.dark, x, y, 0.022 * (slim ? 0.8 : 1));
    cape?.(p, body);
  });
  faceAt(pen, 0.2, -0.93, slim ? 0.145 : 0.185, coat, mood, dir, turn, slim);
}

/** On all fours, long and low */
function standing(pen: Pen, coat: Coat, mood: Mood, done: Done) {
  const far = deep(pen.look, coat.base, 0.16);
  drawTail(pen, coat, [[-0.6, -0.56], [-0.82, -0.44], [-0.92, -0.58], [-0.84, -0.76]]);
  for (const [x, foot] of [[-0.4, -0.3], [0.32, 0.42]]) {
    pen.limb(far, [[x, -0.38], [x + (foot - x) * 0.3 - 0.03, -0.2], [foot, -0.05]], [0.09, 0.06, 0.05]);
    pen.ball(far, foot + 0.03, -0.035, 0.066, 0.038);
  }
  const outline: Dot[] = [[-0.62, -0.48], [-0.54, -0.66], [-0.3, -0.66], [0, -0.62], [0.26, -0.7], [0.5, -0.76], [0.58, -0.6], [0.46, -0.4], [0.3, -0.27], [0, -0.28], [-0.24, -0.32], [-0.46, -0.24], [-0.6, -0.32]];
  const body = (c: Ctx) => traceSmooth(c, outline);
  pen.form(coat.base, body);
  pen.clip(body, () => pen.disc(coat.belly, 0.02, -0.24, 0.42, 0.075));
  const list: Spot[] = [];
  for (let i = 0; i < 8; i++) for (let j = 0; j < 3; j++) {
    const x = -0.53 + i * 0.137 + (j % 2) * 0.068;
    list.push([x, -0.59 - Math.max(0, x - 0.15) * 0.22 + j * 0.115 + (x < -0.4 ? 0.03 : 0), [0.056, 0.062, 0.046][j]]);
  }
  sew(pen, coat, body, list, done);
  for (const [x, foot] of [[-0.5, -0.54], [0.36, 0.28]]) {
    pen.limb(coat.base, [[x, -0.4], [x + (foot - x) * 0.4 + (x < 0 ? -0.05 : 0.02), -0.2], [foot, -0.05]], [0.105, 0.064, 0.052]);
    pawAt(pen, coat, foot + 0.035, 0);
    for (const [k, y] of [-0.36, -0.25, -0.16].entries()) if (done(24 + k, [x, y, 0.02])) pen.disc(coat.dark, x + (foot - x) * (-y < 0.3 ? 0.6 : 0.1) + (k % 2) * 0.03 - 0.02, y, 0.024);
  }
  faceAt(pen, 0.62, -0.84, 0.185, coat, mood, 0.4);
}

/** Lies on a table with one paw over the edge */
function lying(pen: Pen, coat: Coat, mood: Mood, done: Done) {
  drawTail(pen, coat, [[-0.56, -0.08], [-0.74, -0.06], [-0.82, 0.14], [-0.74, 0.32]]);
  const outline: Dot[] = [[-0.62, -0.1], [-0.56, -0.32], [-0.34, -0.42], [-0.05, -0.34], [0.24, -0.38], [0.44, -0.3], [0.5, -0.06], [0.2, 0], [-0.4, 0]];
  const body = (c: Ctx) => traceSmooth(c, outline);
  pen.form(coat.base, body);
  const list: Spot[] = [];
  for (let i = 0; i < 7; i++) for (let j = 0; j < 3; j++) list.push([-0.5 + i * 0.145 + (j % 2) * 0.07, -0.32 + j * 0.12, [0.052, 0.058, 0.046][j]]);
  sew(pen, coat, body, list, done);
  const haunch = (c: Ctx) => c.ellipse(-0.38, -0.17, 0.2, 0.16, 0.1, 0, TAU);
  pen.form(coat.base, haunch, 0.018);
  sew(pen, coat, haunch, [[-0.46, -0.24, 0.05], [-0.34, -0.24, 0.054], [-0.4, -0.13, 0.05], [-0.28, -0.12, 0.046]], (i, spot) => done(i + 21, spot));
  pen.limb(coat.base, [[-0.36, -0.05], [-0.16, -0.04]], [0.055, 0.05]);
  pen.limb(coat.base, [[0.3, -0.16], [0.42, 0], [0.42, 0.18]], [0.08, 0.058, 0.054]);
  pawAt(pen, coat, 0.43, 0.24);
  pen.limb(coat.base, [[0.34, -0.08], [0.6, -0.05]], [0.06, 0.054]);
  faceAt(pen, 0.52, -0.22, 0.18, coat, mood, 0.3, 0.12);
}

/** On the hind legs with the arms out, like anybody who is being measured */
function measured(pen: Pen, coat: Coat, mood: Mood, done: Done) {
  drawTail(pen, coat, [[0.05, -0.2], [0.26, -0.12], [0.4, 0.02], [0.36, 0.18]]);
  for (const side of [-1, 1]) {
    pen.limb(coat.base, [[side * 0.09, -0.28], [side * 0.13, -0.14], [side * 0.11, -0.04]], [0.1, 0.066, 0.055]);
    pawAt(pen, coat, side * 0.12 + 0.01, 0);
    pen.limb(coat.base, [[side * 0.12, -0.66], [side * 0.32, -0.62], [side * 0.5, -0.7]], [0.068, 0.054, 0.05]);
    pen.ball(coat.base, side * 0.52, -0.71, 0.06, 0.055);
    for (const [k, x] of [0.22, 0.31, 0.4].entries()) if (done(20 + k, [side * x, -0.64, 0.02])) pen.disc(coat.dark, side * x, -0.635 - (k % 2) * 0.03, 0.024);
  }
  const outline: Dot[] = [[0, -0.8], [0.14, -0.72], [0.18, -0.5], [0.2, -0.28], [0.12, -0.13], [-0.12, -0.13], [-0.2, -0.28], [-0.18, -0.5], [-0.14, -0.72]];
  const body = (c: Ctx) => traceSmooth(c, outline);
  pen.form(coat.base, body);
  pen.clip(body, () => pen.disc(coat.belly, 0, -0.4, 0.085, 0.27));
  sew(pen, coat, body, [[-0.13, -0.66, 0.05], [0.13, -0.66, 0.05], [-0.14, -0.53, 0.054], [0.14, -0.53, 0.054], [-0.15, -0.4, 0.056], [0.15, -0.4, 0.056], [-0.15, -0.27, 0.054], [0.15, -0.27, 0.054], [0, -0.7, 0.036], [-0.05, -0.16, 0.04], [0.06, -0.17, 0.04]], (i, spot) => spot[0] < 0 || done(i, spot));
  faceAt(pen, 0, -0.92, 0.185, coat, mood);
}

// ── Tailors ─────────

interface Kit {
  look: Look;
  coat: (index: number, kind?: SpotKind | 'all') => Coat;
  /** Clothes and boxes */
  cloth: string[];
  furs: string[];
  wood: string;
  metal: string;
  paper: string;
  gold: string;
  red: string;
  /** Finished share, 0 to 1 */
  finish: number;
  workshop: number;
}

type Held = 'needle' | 'tape' | 'spot' | 'chalk' | 'scissors' | 'flower';

/** A mouse in a waistcoat, half a unit tall */
function mouse(pen: Pen, kit: Kit, id: number, held: Held, reach: Dot = [0.2, -0.3]) {
  const { look, metal } = kit;
  const fur = nth(kit.furs, id);
  const vest = distinct(fur, [nth(kit.cloth, id), nth(kit.cloth, id + 1)], 80);
  const skin = lerpColor(fur, kit.red, 0.35);
  const line = deep(look, fur, 0.78);
  pen.curve(skin, 0.02, [[-0.08, -0.03], [-0.2, -0.01], [-0.28, -0.08], [-0.24, -0.16]]);
  for (const x of [-0.04, 0.05]) pen.ball(skin, x + 0.015, -0.015, 0.045, 0.02);
  pen.blob(fur, [[0, -0.3], [0.085, -0.2], [0.1, -0.08], [0.05, -0.01], [-0.06, -0.01], [-0.1, -0.08], [-0.08, -0.2]]);
  pen.blob(vest, [[-0.01, -0.29], [0.08, -0.21], [0.1, -0.1], [0, -0.075], [-0.1, -0.1], [-0.08, -0.21]]);
  for (const y of [-0.2, -0.14]) pen.disc(kit.gold, 0.035, y, 0.012);
  // What it holds
  const [hx, hy] = reach;
  if (held === 'tape') {
    pen.curve(kit.gold, 0.024, [[hx, hy], [0.12, hy + 0.12], [0.02, -0.28], [-0.07, -0.2], [-0.05, -0.02]]);
  } else if (held === 'needle') {
    pen.line(metal, 0.016, [hx - 0.09, hy + 0.05], [hx + 0.1, hy - 0.06]);
    pen.curve(kit.red, 0.01, [[hx - 0.09, hy + 0.05], [hx - 0.2, hy + 0.14], [hx - 0.24, hy + 0.02], [hx - 0.36, hy + 0.08]]);
  } else if (held === 'chalk') pen.line(look.pale, 0.03, [hx, hy], [hx + 0.05, hy - 0.04]);
  else if (held === 'scissors') {
    for (const k of [-1, 1]) {
      pen.line(metal, 0.018, [hx, hy], [hx + 0.14, hy - 0.05 + k * 0.03]);
      pen.arc(kit.red, 0.014, hx - 0.03, hy + k * 0.03, 0.024, 0, TAU);
    }
  } else pen.at(hx + 0.05, hy - 0.03, 1, (p) => drawSpot(p, { dark: deep(look, kit.coat(0).dark, 0), tint: kit.gold }, 0, 0, 0.075, id, held === 'flower' ? 1 : 0));
  pen.limb(fur, [[0.04, -0.22], [mix(0.04, hx, 0.5) + 0.02, mix(-0.22, hy, 0.5) + 0.04], reach], [0.026, 0.022, 0.02]);
  for (const x of [-0.07, 0.06]) {
    pen.ball(fur, x, -0.45, 0.066);
    pen.disc(skin, x, -0.45, 0.042);
  }
  pen.blob(fur, [[-0.09, -0.34], [-0.03, -0.42], [0.07, -0.4], [0.17, -0.31], [0.1, -0.265], [-0.03, -0.265]]);
  pen.disc(line, 0.17, -0.31, 0.018);
  pen.arc(kit.gold, 0.012, 0.075, -0.345, 0.03, 0, TAU);
  pen.disc(line, 0.078, -0.343, 0.013);
}

/** A monkey with an apron. Its feet are at the origin. */
function monkey(pen: Pen, kit: Kit, id: number, held: Held, reach: Dot = [0.24, -0.42]) {
  const { look } = kit;
  const fur = nth(kit.furs, id + 1);
  const face = lerpColor(fur, look.pale, 0.62);
  const line = deep(look, fur, 0.8);
  const apron = distinct(fur, [nth(kit.cloth, id + 2), nth(kit.cloth, id)], 80);
  pen.curve(fur, 0.034, [[-0.06, -0.1], [-0.24, -0.06], [-0.32, -0.22], [-0.24, -0.32], [-0.18, -0.24]]);
  for (const x of [-0.05, 0.06]) pen.limb(fur, [[x, -0.16], [x * 1.5, -0.08], [x * 1.3, -0.02]], [0.045, 0.036, 0.03]);
  pen.blob(fur, [[0, -0.42], [0.1, -0.32], [0.12, -0.18], [0.05, -0.1], [-0.05, -0.1], [-0.12, -0.18], [-0.1, -0.32]]);
  pen.blob(apron, [[0.01, -0.36], [0.1, -0.24], [0.1, -0.1], [-0.05, -0.09], [-0.06, -0.26]]);
  pen.disc(look.pale, 0.03, -0.2, 0.02);
  const [hx, hy] = reach;
  if (held === 'spot' || held === 'flower') pen.at(hx + 0.04, hy - 0.05, 1, (p) => drawSpot(p, { dark: kit.coat(0).dark, tint: kit.gold }, 0, 0, 0.08, 0.4, held === 'flower' ? 1 : 0));
  else if (held === 'needle') {
    pen.line(kit.metal, 0.018, [hx - 0.06, hy + 0.05], [hx + 0.12, hy - 0.08]);
    pen.curve(kit.red, 0.011, [[hx - 0.06, hy + 0.05], [hx - 0.12, hy + 0.2], [hx - 0.02, hy + 0.26]]);
  }
  pen.limb(fur, [[0.05, -0.32], [mix(0.05, hx, 0.5) + 0.04, mix(-0.32, hy, 0.5) + 0.05], reach], [0.036, 0.03, 0.028]);
  for (const side of [-1, 1]) {
    pen.ball(fur, side * 0.13 + 0.01, -0.5, 0.045);
    pen.disc(face, side * 0.13 + 0.01, -0.5, 0.026);
  }
  pen.ball(fur, 0.01, -0.52, 0.125, 0.115);
  pen.blob(face, [[0.02, -0.565], [0.1, -0.59], [0.12, -0.5], [0.09, -0.43], [0.02, -0.41], [-0.05, -0.43], [-0.08, -0.5], [-0.06, -0.59]], 0);
  for (const x of [-0.02, 0.06]) pen.disc(line, x, -0.525, 0.016);
  pen.arc(line, 0.012, 0.02, -0.475, 0.032, 0.15 * Math.PI, 0.85 * Math.PI);
  pen.form(apron, (c) => {
    c.ellipse(0.01, -0.61, 0.09, 0.05, 0, Math.PI, TAU);
    c.closePath();
  }, 0.014);
}

/** A box full of spots, the lid leans on it */
function boxOf(pen: Pen, kit: Kit, id: number, x: number, y: number, size = 1) {
  pen.at(x, y, size, (p) => {
    const color = nth(kit.cloth, id);
    const { dark } = kit.coat(0);
    for (const [k, [dx, dy]] of [[-0.1, -0.22], [0.02, -0.25], [0.12, -0.21]].entries()) drawSpot(p, { dark, tint: kit.gold }, dx, dy, 0.07, k + id, ((k + id) % 5) as SpotKind);
    p.box(color, -0.19, -0.2, 0.38, 0.2, 0.012);
    p.flat(light(kit.look, color, 0.6), -0.09, -0.14, 0.18, 0.09, 0.01);
    drawSpot(p, { dark, tint: kit.gold }, 0, -0.095, 0.034, 0.5, ((id + 1) % 4) as SpotKind);
  });
}

function stool(pen: Pen, kit: Kit, w: number, h: number) {
  pen.box(nth(kit.cloth, 1), -w, -h, w * 2, 0.06, 0.03);
  for (const side of [-1, 1]) pen.line(kit.wood, 0.036, [side * w * 0.72, -h + 0.07], [side * w * 0.86, 0]);
}

// ── Scenes ─────────

type Scene = (pen: Pen, kit: Kit, id: number) => void;

const partly = (kit: Kit, id: number): Done => (i) => ((i * 7 + id * 3) % 10) / 10 < kit.finish;

const SCENES: readonly Scene[] = [
  // Being measured
  (pen, kit, id) => {
    stool(pen, kit, 0.24, 0.2);
    pen.at(0, -0.2, 1, (p) => measured(p, kit.coat(id), 'calm', (i) => i % 4 < kit.finish * 3 - 1.2));
    // The tape goes from paw to paw
    pen.curve(kit.gold, 0.03, [[-0.54, -0.98], [-0.3, -0.72], [0, -0.66], [0.3, -0.72], [0.54, -0.98]]);
    for (let i = 1; i < 12; i++) {
      const t = i / 12;
      pen.line(kit.wood, 0.01, [mix(-0.5, 0.5, t), -0.94 + Math.sin(t * Math.PI) * 0.27], [mix(-0.5, 0.5, t), -0.915 + Math.sin(t * Math.PI) * 0.27]);
    }
    pen.at(0.52, 0, 1, (p) => mouse(p, kit, id, 'chalk', [0.18, -0.34]), 0, true);
    pen.at(-0.54, 0, 1, (p) => mouse(p, kit, id + 1, 'spot', [0.19, -0.26]));
  },
  // The front half is finished, the rest is chalk
  (pen, kit, id) => {
    standing(pen, kit.coat(id), 'glad', (_, [x]) => x > 0.5 - kit.finish * 0.95);
    pen.at(-0.16, -0.63, 0.86, (p) => mouse(p, kit, id, 'needle', [0.2, -0.16]), 0, true);
    pen.at(-0.02, 0, 0.94, (p) => mouse(p, kit, id + 2, 'spot', [0.16, -0.36]));
  },
  // Wanted stars and got flowers
  (pen, kit, id) => {
    const { look, paper } = kit;
    sitting(pen, kit.coat(id, 1), 'cross', partly(kit, id), { dir: 0.3 });
    pen.at(0.66, 0, 1, (p) => monkey(p, kit, id, 'flower', [0.2, -0.4]), 0, true);
    pen.form(paper, (c) => {
      c.ellipse(-0.42, -1.1, 0.25, 0.18, 0, 0.55, TAU + 0.25);
      c.lineTo(-0.06, -1);
      c.closePath();
    });
    drawSpot(pen, { dark: kit.gold, tint: look.ink }, -0.42, -1.1, 0.11, -Math.PI / 2, 4);
  },
  // A cheetah asks for something slimmer
  (pen, kit, id) => {
    sitting(pen, kit.coat(id + 1, 2), 'calm', () => true, { slim: true, dir: 0.7 });
    pen.at(0.68, 0, 1.06, (p) => mouse(p, kit, id, 'chalk', [0.13, -0.24]), 0, true);
    pen.at(0.47, -0.5, 1, (p) => {
      p.box(kit.paper, -0.13, -0.3, 0.3, 0.42, 0.02);
      for (const [y, r] of [[-0.23, 0.05], [-0.12, 0.038], [-0.03, 0.027], [0.05, 0.018]]) for (const x of [-0.05, 0.08]) p.disc(kit.coat(0).dark, x, y, r);
    }, 0.08);
  },
  // Rather pleased with the back
  (pen, kit, id) => {
    const { look, wood, gold } = kit;
    const coat = kit.coat(id);
    const glass = lerpColor(kit.paper, near(look, 205, 0.6), 0.3);
    pen.at(0.36, 0, 1, (p) => {
      for (const side of [-1, 1]) p.line(wood, 0.04, [side * 0.12, -0.12], [side * 0.26, 0]);
      p.ball(gold, 0, -0.68, 0.34, 0.6);
      p.ball(glass, 0, -0.68, 0.28, 0.53);
      p.clip((c) => c.ellipse(0, -0.68, 0.28, 0.53, 0, 0, TAU), () => {
        p.at(-0.1, -0.14, 0.86, (q) => {
          q.blob(coat.base, [[0, -0.72], [0.16, -0.5], [0.24, -0.1], [0, 0.05], [-0.24, -0.1], [-0.16, -0.5]]);
          q.disc(coat.belly, 0, -0.36, 0.09, 0.26);
          faceAt(q, 0, -0.8, 0.185, coat, 'glad', -0.2);
        });
        p.facet(withAlpha(look.pale, 0.4), [0.05, -1.3], [0.2, -1.3], [-0.12, -0.1], [-0.27, -0.1]);
      });
    });
    pen.at(-0.24, 0.02, 1, (p) => {
      drawTail(p, coat, [[-0.02, -0.08], [-0.3, 0], [-0.44, -0.12], [-0.4, -0.32]]);
      const back: Dot[] = [[0, -0.8], [0.13, -0.66], [0.2, -0.4], [0.27, -0.14], [0.2, 0], [-0.2, 0], [-0.27, -0.14], [-0.2, -0.4], [-0.13, -0.66]];
      const body = (c: Ctx) => traceSmooth(c, back);
      p.form(coat.base, body);
      const list: Spot[] = [];
      for (let j = 0; j < 6; j++) for (let i = -2; i <= 2; i++) if ((i + j) % 2 === 0) list.push([i * 0.095, -0.66 + j * 0.115, 0.042 + j * 0.004]);
      sew(p, coat, body, list, partly(kit, id));
      p.at(0, -0.9, 0.185, (q) => {
        for (const side of [-1, 1]) {
          q.ball(coat.base, side * 0.68, -0.7, 0.32, 0.31);
          q.disc(coat.dark, side * 0.68, -0.72, 0.2, 0.18);
        }
        const skull = (c: Ctx) => c.ellipse(0, 0, 0.9, 0.84, 0, 0, TAU);
        q.form(coat.base, skull);
        sew(q, coat, skull, [[0, -0.5, 0.17], [-0.42, -0.3, 0.18], [0.42, -0.3, 0.18], [0, -0.04, 0.2], [-0.5, 0.2, 0.18], [0.5, 0.2, 0.18], [0, 0.46, 0.2]], () => true);
      }, 0.06, false, 0.09);
    });
    pen.at(0.8, 0, 0.94, (p) => mouse(p, kit, id + 1, 'tape', [0.16, -0.3]), 0, true);
  },
  // The kitten has put on all the leftovers
  (pen, kit, id) => {
    boxOf(pen, kit, id, -0.5, 0, 1.25);
    pen.at(0.02, 0, 0.72, (p) => sitting(p, kit.coat(id + 2, 'all'), 'glad', () => true, { dir: 0.2 }), 0, false, 0.026);
    for (const [k, [x, y]] of [[0.36, -0.06], [0.52, -0.08], [0.44, -0.2], [-0.2, -0.05], [0.7, -0.05]].entries()) drawSpot(pen, { dark: kit.coat(k).dark, tint: nth(kit.cloth, k) }, x, y, 0.06, k, ((k + 1) % 5) as SpotKind);
    pen.at(0.62, 0, 0.9, (p) => mouse(p, kit, id + 1, 'scissors', [0.17, -0.3]), 0, true);
  },
  // Asleep on the table while two of them sew
  (pen, kit, id) => {
    const { wood, look } = kit;
    pen.box(wood, -0.86, -0.42, 1.66, 0.07, 0.02);
    for (const x of [-0.74, 0.68]) pen.box(deep(look, wood, 0.12), x - 0.03, -0.35, 0.07, 0.35);
    pen.at(-0.04, -0.42, 1, (p) => lying(p, kit.coat(id), 'shut', (_, [x]) => x < -0.42 + kit.finish * 0.95));
    pen.at(-0.02, -0.76, 0.8, (p) => mouse(p, kit, id, 'needle', [0.2, -0.14]));
    boxOf(pen, kit, id + 1, -0.3, 0, 1);
    pen.at(0.18, 0, 0.94, (p) => mouse(p, kit, id + 2, 'spot', [0.18, -0.36]));
  },
  // A coat on the stand, and its owner waits in a dressing gown
  (pen, kit, id) => {
    const { look, wood } = kit;
    const coat = kit.coat(id);
    const gown = nth(kit.cloth, id + 1);
    const plain = { ...coat, dark: lerpColor(coat.base, coat.dark, 0.25), tint: coat.base };
    pen.at(-0.36, 0, 0.96, (p) => sitting(p, plain, 'shut', () => false, { dir: 0.5, turn: -0.06, cape: (q, body) => {
      q.form(gown, body);
      q.clip(body, () => {
        for (let i = 0; i < 7; i++) q.line(light(look, gown, 0.5), 0.032, [-0.5, -0.78 + i * 0.13], [0.4, -0.9 + i * 0.13]);
      });
      q.limb(gown, [[0.08, -0.52], [0.2, -0.36], [0.32, -0.42]], [0.08, 0.066, 0.06]);
      q.ball(coat.base, 0.36, -0.44, 0.05);
      q.form(kit.paper, (c) => c.roundRect(0.36, -0.55, 0.12, 0.11, [0.01, 0.01, 0.04, 0.04]), 0.016);
      q.arc(look.night ? look.pale : deep(look, kit.paper, 0.4), 0.012, 0.42, -0.64, 0.03, 1.2, 4);
    } }));
    pen.at(0.44, 0, 1, (p) => {
      p.line(wood, 0.045, [0, -0.2], [0, 0]);
      p.line(wood, 0.045, [-0.16, 0], [0.16, 0]);
      const outline: Dot[] = [[0, -0.96], [0.1, -0.92], [0.2, -0.74], [0.17, -0.5], [0.25, -0.22], [0.1, -0.16], [0, -0.2], [-0.1, -0.16], [-0.25, -0.22], [-0.17, -0.5], [-0.2, -0.74], [-0.1, -0.92]];
      const body = (c: Ctx) => traceSmooth(c, outline);
      for (const side of [-1, 1]) p.limb(coat.base, [[side * 0.15, -0.8], [side * 0.3, -0.62], [side * 0.3, -0.42]], [0.065, 0.052, 0.05]);
      p.form(coat.base, body);
      const list: Spot[] = [];
      for (let j = 0; j < 6; j++) for (const x of j % 2 ? [-0.15, 0, 0.15] : [-0.08, 0.08]) list.push([x, -0.85 + j * 0.115, 0.05]);
      sew(p, coat, body, list, (_, [x, y]) => -y - x * 0.4 > 0.95 - kit.finish * 0.72);
      p.ball(wood, 0, -1.02, 0.05);
    });
    pen.at(0.86, 0, 1, (p) => monkey(p, kit, id, 'needle', [0.22, -0.44]), 0, true);
  },
];

// scheme-mode: semantic
export const leopardSpotTailors: PatternGenerator = {
  name: 'leopard-spot-tailors',
  displayName: 'Leopard Spot Tailors',
  description: 'Leopards have their spots looked after by mice and monkeys: rosettes hang on a rail, a coat is half finished, one wanted stars and got flowers, a cheetah asks for something slimmer, a kitten wears the leftovers',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const leopardSize = getParam(options, paramDefs, 'leopardSize');
    const spots = getParam(options, paramDefs, 'spots');
    const workshop = getParam(options, paramDefs, 'workshop');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.28 * leopardSize ** 0.5, 56);
    const [slideX, slideY, firstScene, strideRoll, firstCoat, firstWall] = rolls(forkRand(rand), 6);
    const sceneAt = forkPlaces(rand);
    const thingAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const level = (day: number, dark: number) => (night ? dark : day);

    // ── Colours
    const strong = (single ? [0.36, 0.56, 0.72] : [...brights]).map((color) => (typeof color === 'number' ? toned(look, brights[0], color) : toned(look, color, level(0.5, 0.56))));
    const gold = near(look, 42, level(0.74, 0.78));
    const bases = [near(look, 40, level(0.74, 0.72)), lerpColor(near(look, 32, 0.84), pale, 0.4), lerpColor(near(look, 24, level(0.66, 0.64)), gold, 0.35), toned(look, lerpColor(pale, near(look, 220, 0.7), 0.25), level(0.88, 0.8))];
    const dark = lerpColor(ink, near(look, 20, 0.2), 0.3);
    const kit: Kit = {
      look,
      coat: (index, kind = 0) => {
        const base = nth(bases, index + Math.floor(firstCoat * 4));
        return {
          base,
          belly: light(look, base, 0.66),
          dark: kind === 1 ? near(look, 345, level(0.42, 0.36)) : dark,
          tint: kind === 1 ? light(look, gold, 0.3) : lerpColor(base, near(look, 18, 0.4), single ? 0.4 : 0.55),
          line: lerpColor(ink, base, 0.1),
          eye: near(look, 90, 0.72),
          nose: near(look, 5, 0.54),
          kind,
        };
      },
      cloth: strong,
      furs: [toned(look, lerpColor(pale, ink, 0.4), level(0.62, 0.66)), near(look, 26, level(0.42, 0.44)), lerpColor(pale, near(look, 30, 0.7), 0.25)],
      wood: near(look, 26, level(0.34, 0.5)),
      metal: lerpColor(ink, pale, level(0.35, 0.8)),
      paper: toned(look, pale, level(0.99, 0.92)),
      gold,
      red: near(look, 4, level(0.5, 0.6)),
      finish: spots,
      workshop,
    };

    // ── Rooms: a papered wall with a rail, and a floor
    const [across, down] = [1.84, 1.56];
    const [offX, offY] = [(slideX - 0.5) * across, 0.42 + (slideY - 0.5) * 0.4];
    const stride = pick([1, 3, 5, 7], strideRoll);
    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const top = ground + 0.2 - down;
      const hue = near(look, nth([200, 345, 150, 265], row + Math.floor(firstWall * 4)), 0.6);
      const wall = night ? toned(look, lerpColor(bg, hue, 0.5), 0.2) : lerpColor(bg, hue, single ? 0.2 : 0.42);
      const paperMark = night ? light(look, wall, 0.1) : lerpColor(wall, hue, single ? 0.24 : 0.36);
      pen.flat(wall, -halfX, top, halfX * 2, down);
      // The wallpaper is made of spots too
      const step = 0.36;
      for (let j = 0; j < 5; j++) for (let i = Math.floor((-halfX - offX) / step) - 1; offX + i * step < halfX + step; i++) {
        const [x, y] = [offX + (i + (j % 2) * 0.5) * step, top + 0.1 + j * 0.285];
        const kind = wrapIndex(i + j * 2, 7);
        drawSpot(pen, { dark: paperMark, tint: lerpColor(wall, paperMark, 0.35) }, x, y, 0.082, i * 1.7 + j, kind === 0 ? 1 : 0);
      }
      const floor = night ? toned(look, lerpColor(bg, kit.wood, 0.6), 0.3) : lerpColor(bg, kit.wood, single ? 0.4 : 0.46);
      pen.box(floor, -halfX - 1, ground - 0.09, halfX * 2 + 2, 0.32, 0);
      for (let i = Math.floor((-halfX - offX) / 0.3) - 1; offX + i * 0.3 < halfX + 0.3; i++) pen.facet(i % 2 === 0 ? light(look, floor, 0.32) : deep(look, floor, 0.2), [offX + i * 0.3, ground + 0.1], [offX + (i + 0.5) * 0.3, ground + 0.03], [offX + (i + 1) * 0.3, ground + 0.1], [offX + (i + 0.5) * 0.3, ground + 0.17]);

      // Rail with spots on pegs
      const rail = top + 0.1;
      pen.line(kit.wood, 0.034, [-halfX - 1, rail], [halfX + 1, rail]);
      const [from, to] = [Math.floor((-halfX - offX) / across) - 1, Math.ceil((halfX - offX) / across) + 1];
      for (let i = Math.floor((-halfX - offX) / 0.225) - 1; offX + i * 0.225 < halfX + 0.3; i++) {
        const own = rolls(thingAt(row, i), 5);
        if (own[0] > 0.15 + workshop * 0.75) continue;
        const x = offX + (i + (own[1] - 0.5) * 0.4) * 0.225;
        const long = 0.1 + own[2] * 0.17;
        const color = own[3] < 0.62 ? dark : nth(strong, Math.floor(own[4] * 9));
        pen.line(night ? pale : ink, 0.01, [x, rail], [x, rail + long]);
        pen.at(x, rail + long + 0.07, 1, (p) => {
          p.disc(withAlpha(look.pale, night ? 0.14 : 0.55), 0, 0, 0.098);
          drawSpot(p, { dark: color, tint: gold }, 0, 0, 0.082, own[1] * 6, own[3] < 0.7 ? 0 : own[3] < 0.86 ? 1 : 3);
        });
        pen.box(kit.red, x - 0.014, rail - 0.014, 0.028, 0.06, 0.008, 0.008);
      }
      const spotsOf = (col: number) => offX + (col + wrapIndex(row, 2) * 0.5) * across;
      // Boxes, reels and a pin cushion between the scenes
      for (let col = from; col <= to; col++) {
        const own = rolls(thingAt(row, col, 1), 5);
        const x = spotsOf(col) + across * 0.5;
        if (own[0] < workshop) {
          boxOf(pen, kit, Math.floor(own[1] * 9), x - 0.08, ground - 0.05, 1);
          if (own[2] < 0.6) boxOf(pen, kit, Math.floor(own[1] * 9) + 1, x - 0.06, ground - 0.25, 0.8);
        } else pen.at(x, ground - 0.04, 1, (p) => {
          p.ball(kit.red, 0, -0.1, 0.13, 0.1);
          for (const [dx, dy] of [[-0.07, -0.24], [0, -0.29], [0.08, -0.25]]) {
            p.line(kit.metal, 0.012, [dx * 0.6, -0.16], [dx, dy]);
            p.disc(gold, dx, dy, 0.022);
          }
        });
      }
      for (let col = from; col <= to; col++) {
        const x = spotsOf(col);
        if (Math.abs(x) > halfX + 1.2) continue;
        const own = rolls(sceneAt(row, col), 3);
        const scene = nth(SCENES, (col * 3 + row * 5) * stride + Math.floor(firstScene * SCENES.length));
        pen.disc(withAlpha(ink, night ? 0.36 : 0.2), x, ground, 0.8, 0.055);
        pen.at(x, ground, 0.98 * leopardSize ** 0.5, (p) => scene(p, kit, col * 2 + row * 3 + 40), 0, own[0] < 0.4);
      }
    }
    ctx.restore();
  },
};
