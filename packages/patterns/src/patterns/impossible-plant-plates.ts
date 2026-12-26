import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'plantSize', label: 'Plant Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'detail', label: 'Detail Drawings', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'invention', label: 'Invention (plain to impossible)', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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

// ── Parts of plants. A sheet is about one unit wide, the soil is at y = 0.3 ─────────

interface Sap {
  green: string;
  dark: string;
  root: string;
  a: string;
  b: string;
  c: string;
  metal: string;
  paper: string;
  /** Is the i-th fruit as strange as it can be? */
  odd: (i: number) => boolean;
}
type Sketch = (pen: Pen, sap: Sap) => void;
interface Plant {
  main: Sketch;
  /** The fruit cut open, within a radius of one */
  cut: Sketch;
  /** Seed or bud, within a radius of one */
  seed: Sketch;
  /** Where the thin lines point to: at the fruit and at the seed */
  marks: readonly [Dot, Dot];
}

/** A leaf from its foot to its tip, with a midrib and veins */
function leaf(pen: Pen, x: number, y: number, long: number, wide: number, turn: number, color: string) {
  pen.at(x, y, 1, (p) => {
    p.form(color, (c) => {
      c.moveTo(0, 0);
      c.bezierCurveTo(long * 0.25, -wide, long * 0.7, -wide * 0.9, long, 0);
      c.bezierCurveTo(long * 0.7, wide * 0.6, long * 0.25, wide * 0.8, 0, 0);
    });
    const vein = deep(p.look, color, 0.45);
    p.line(vein, 0.005, [0, 0], [long * 0.92, 0]);
    for (const t of [0.25, 0.42, 0.59, 0.75]) for (const side of [-1, 1]) p.line(vein, 0.0035, [long * t, 0], [long * (t + 0.11), side * wide * 0.44 * (1.15 - t * 0.7)]);
  }, turn);
}
const stem = (pen: Pen, color: string, points: readonly Dot[], from = 0.014, to = 0.009) => pen.limb(color, points, points.map((_, i) => mix(from, to, i / (points.length - 1))));
/** Fine roots that fork */
function roots(pen: Pen, color: string, x: number, y: number, wide: number, long: number) {
  for (let i = -3; i <= 3; i++) {
    const far = long * (1 - Math.abs(i) * 0.13);
    const tip: Dot = [x + i * wide * 0.33 + (i % 2) * 0.015, y + far];
    pen.curve(color, 0.009, [[x, y], [x + i * wide * 0.23, y + far * 0.34], tip]);
    const mid: Dot = [x + i * wide * 0.268, y + far * 0.52];
    pen.curve(color, 0.005, [mid, [mid[0] + 0.03, mid[1] + far * 0.16], [mid[0] + 0.035, mid[1] + far * 0.34]]);
    pen.curve(color, 0.005, [mid, [mid[0] - 0.025, mid[1] + far * 0.12], [mid[0] - 0.045, mid[1] + far * 0.22]]);
  }
}
const bud = (pen: Pen, x: number, y: number, r: number, color: string, green: string, turn = 0) => pen.at(x, y, r, (p) => {
  p.blob(color, [[0, 0.2], [-0.62, -0.5], [-0.2, -1.5], [0, -1.8], [0.2, -1.5], [0.62, -0.5]], pen.rim / r);
  p.blob(green, [[-0.62, -0.5], [-0.3, -0.7], [0, -0.35], [0.3, -0.7], [0.62, -0.5], [0.3, 0.24], [-0.3, 0.24]], pen.rim / r);
}, turn);

const spoon = (pen: Pen, x: number, y: number, long: number, turn: number, metal: string) => pen.at(x, y, 1, (p) => {
  p.limb(metal, [[0, 0], [0, -long * 0.7]], [0.008, 0.007]);
  p.ball(metal, 0, -long * 0.84, long * 0.12, long * 0.18);
  p.stroke(light(p.look, metal, 0.8), 0.006, (c) => c.ellipse(0, -long * 0.84, long * 0.07, long * 0.12, 0, Math.PI, Math.PI * 1.6));
}, turn);
const key = (pen: Pen, x: number, y: number, r: number, turn: number, metal: string) => pen.at(x, y, r, (p) => {
  const line = deep(p.look, metal, 0.72);
  for (const [color, more] of [[line, 0.14], [metal, 0]] as const) {
    p.stroke(color, 0.24 + more, (c) => c.arc(0, -0.62, 0.32, 0, TAU));
    p.line(color, 0.2 + more, [0, -0.3], [0, 1]);
    p.line(color, 0.17 + more, [0, 0.9], [0.34, 0.9]);
    p.line(color, 0.17 + more, [0, 0.56], [0.27, 0.56]);
  }
}, turn);
const lightBulb = (pen: Pen, x: number, y: number, r: number, turn: number, glow: string, metal: string) => pen.at(x, y, r, (p) => {
  const rim = pen.rim / r;
  p.box(metal, -0.32, -0.42, 0.64, 0.46, 0.06, rim);
  for (const h of [-0.28, -0.12]) p.line(deep(p.look, metal, 0.5), 0.05, [-0.32, h], [0.32, h - 0.06]);
  p.blob(glow, [[-0.3, -0.42], [-0.74, -1.12], [-0.5, -1.74], [0, -1.94], [0.5, -1.74], [0.74, -1.12], [0.3, -0.42]], rim);
  p.stroke(deep(p.look, glow, 0.6), 0.055, (c) => {
    for (const [px, py] of [[-0.14, -0.42], [-0.24, -1.06], [-0.08, -0.92], [0, -1.12], [0.08, -0.92], [0.24, -1.06], [0.14, -0.42]]) c.lineTo(px, py);
  });
  p.arc(p.look.pale, 0.08, 0, -1.2, 0.52, Math.PI * 1.08, Math.PI * 1.4);
}, turn);
const sock = (pen: Pen, x: number, y: number, r: number, turn: number, color: string, trim: string, mirror = false) => pen.at(x, y, r, (p) => {
  const rim = pen.rim / r;
  const shape = (c: Ctx) => {
    c.moveTo(-0.3, 0);
    c.lineTo(0.3, 0);
    c.lineTo(0.32, 0.9);
    c.quadraticCurveTo(0.5, 1.12, 0.98, 1.2);
    c.quadraticCurveTo(1.24, 1.5, 0.94, 1.66);
    c.lineTo(0.1, 1.66);
    c.quadraticCurveTo(-0.34, 1.56, -0.3, 1.1);
    c.closePath();
  };
  p.form(color, shape, rim);
  p.clip(shape, () => {
    for (const h of [0.36, 0.7, 1.04]) p.flat(trim, -0.5, h, 1.02, 0.14);
    p.disc(trim, 1.06, 1.48, 0.3);
    p.disc(trim, -0.2, 1.5, 0.26);
  });
  p.box(trim, -0.36, -0.06, 0.72, 0.22, 0.06, rim);
}, turn, mirror);
const umbrella = (pen: Pen, x: number, y: number, r: number, turn: number, color: string, other: string, stick: string) => pen.at(x, y, r, (p) => {
  const rim = pen.rim / r;
  p.stroke(stick, 0.09, (c) => {
    c.moveTo(0, -0.9);
    c.lineTo(0, 0.72);
    c.arc(-0.16, 0.72, 0.16, 0, Math.PI);
  });
  const dome = (c: Ctx) => {
    c.moveTo(-1, 0);
    c.bezierCurveTo(-0.96, -1.16, 0.96, -1.16, 1, 0);
    for (const from of [1, 0.5, 0, -0.5]) c.quadraticCurveTo(from - 0.25, -0.2, from - 0.5, 0);
    c.closePath();
  };
  p.form(color, dome, rim);
  p.clip(dome, () => {
    p.facet(other, [0, -0.88], [-0.5, 0.05], [0, 0.05]);
    p.facet(other, [0, -0.88], [0.5, 0.05], [1.1, 0.05]);
  });
  p.line(stick, 0.08, [0, -0.86], [0, -1.04]);
}, turn);
const teapot = (pen: Pen, x: number, y: number, r: number, turn: number, color: string, trim: string, mirror = false) => pen.at(x, y, r, (p) => {
  const rim = pen.rim / r;
  p.stroke(deep(p.look, color, 0.7), 0.26, (c) => c.arc(-0.86, -0.06, 0.4, Math.PI * 0.55, Math.PI * 1.5));
  p.stroke(color, 0.15, (c) => c.arc(-0.86, -0.06, 0.4, Math.PI * 0.5, Math.PI * 1.55));
  p.limb(color, [[0.6, 0.2], [1.06, 0], [1.28, -0.5]], [0.24, 0.16, 0.1], rim);
  p.ball(color, 0, 0, 0.94, 0.78, 0, rim);
  p.blob(color, [[-0.5, -0.62], [0, -0.94], [0.5, -0.62], [0, -0.54]], rim);
  p.ball(trim, 0, -0.98, 0.13, 0.13, 0, rim);
  for (const dx of [-0.42, 0, 0.42]) p.disc(trim, dx, 0.06, 0.15, 0.21);
  p.curve(trim, 0.07, [[-0.84, 0.36], [0, 0.56], [0.84, 0.36]]);
}, turn, mirror);

/** The fox who is a root: curled up, with the nose under the tail */
function foxRoot(pen: Pen, x: number, y: number, r: number, fur: string, paper: string) {
  pen.at(x, y, r, (p) => {
    const rim = pen.rim / r;
    const { look } = p;
    const line = deep(look, fur, 0.72);
    p.blob(fur, [[-0.94, 0.1], [-0.66, -0.6], [0.05, -0.8], [0.76, -0.56], [1, 0.12], [0.66, 0.66], [-0.1, 0.78], [-0.76, 0.56]], rim);
    p.curve(line, 0.035, [[0.3, -0.5], [0.62, -0.18], [0.5, 0.24]]);
    p.limb(fur, [[0.8, 0.36], [0.3, 0.72], [-0.3, 0.66], [-0.66, 0.36]], [0.2, 0.27, 0.26, 0.08], rim);
    p.blob(paper, [[-0.34, 0.48], [-0.24, 0.62], [-0.34, 0.86], [-0.6, 0.6], [-0.72, 0.32]], 0);
    for (const [ex, tx] of [[-0.52, -0.62], [-0.02, 0.12]] as const) {
      p.poly(fur, [[ex - 0.17, -0.2], [tx, -0.66], [ex + 0.19, -0.22]], rim);
      p.facet(deep(look, fur, 0.5), [ex - 0.07, -0.25], [tx, -0.54], [ex + 0.1, -0.26]);
    }
    p.blob(fur, [[-0.76, -0.12], [-0.28, -0.34], [0.2, -0.12], [0.02, 0.2], [-0.24, 0.46], [-0.52, 0.22]], rim);
    p.blob(paper, [[-0.7, 0], [-0.4, 0.1], [-0.25, 0.42], [-0.5, 0.24]], 0);
    p.blob(paper, [[0.12, 0], [-0.12, 0.1], [-0.25, 0.42], [-0.02, 0.22]], 0);
    for (const ex of [-0.48, -0.06]) p.arc(look.ink, 0.045, ex, -0.04, 0.1, 0.3, Math.PI - 0.3);
    p.disc(look.ink, -0.25, 0.41, 0.08, 0.06);
  });
}

const PLANTS: readonly Plant[] = [
  { // A tulip with teaspoons
    main: (p, s) => {
      roots(p, s.root, 0, 0.42, 0.22, 0.15);
      p.blob(s.root, [[0, 0.26], [0.09, 0.34], [0.05, 0.43], [-0.05, 0.43], [-0.09, 0.34]]);
      for (const dx of [-0.035, 0.035]) p.curve(deep(p.look, s.root, 0.4), 0.005, [[0, 0.28], [dx, 0.35], [dx * 0.4, 0.43]]);
      stem(p, s.green, [[0, 0.27], [0.015, 0], [0, -0.2]], 0.016, 0.013);
      leaf(p, 0, 0.24, 0.44, 0.09, -2.02, s.green);
      leaf(p, 0, 0.24, 0.5, 0.1, -1.05, s.dark);
      for (const [i, turn] of [-0.42, -0.2, 0, 0.2, 0.42].entries()) {
        if (s.odd(i)) spoon(p, turn * 0.12, -0.3, 0.27 + (i % 2) * 0.05, turn, s.metal);
        else p.at(turn * 0.12, -0.3, 1, (q) => { q.line(s.b, 0.008, [0, 0], [0, -0.17]); q.disc(s.b, 0, -0.18, 0.014, 0.024); }, turn);
      }
      p.blob(deep(p.look, s.a, 0.22), [[-0.12, -0.42], [0, -0.38], [0.12, -0.42], [0.1, -0.24], [-0.1, -0.24]]);
      for (const side of [-1, 1]) p.blob(s.a, [[side * 0.01, -0.18], [side * 0.13, -0.24], [side * 0.17, -0.38], [side * 0.15, -0.5], [side * 0.05, -0.36]]);
      p.blob(light(p.look, s.a, 0.18), [[0, -0.17], [-0.09, -0.24], [-0.07, -0.36], [0, -0.45], [0.07, -0.36], [0.09, -0.24]]);
    },
    cut: (p, s) => {
      p.blob(s.root, [[0, -1], [0.7, -0.3], [0.56, 0.7], [-0.56, 0.7], [-0.7, -0.3]]);
      for (const k of [0.78, 0.54, 0.3]) p.blob(k === 0.54 ? s.root : s.paper, [[0, -k], [0.7 * k, -0.2 * k], [0.56 * k, 0.7 * k], [-0.56 * k, 0.7 * k], [-0.7 * k, -0.2 * k]], 0);
      p.box(s.a, -0.12, -0.02, 0.24, 0.24, 0.03);
    },
    seed: (p, s) => p.at(0, 0.8, 3.6, (q) => spoon(q, 0, 0, 0.5, 0.3, s.metal)),
    marks: [[-0.05, 0.37], [0.06, -0.52]],
  },
  { // A cactus full of light bulbs
    main: (p, s) => {
      roots(p, s.root, 0, 0.3, 0.3, 0.24);
      const spots: readonly (readonly [number, number, number, number])[] = [[0, -0.36, 0.1, 0], [-0.24, -0.2, 0.075, -0.1], [0.25, -0.28, 0.08, 0.1], [-0.31, 0.02, 0.055, -1.2], [0.33, -0.06, 0.055, 1.2], [0.1, 0.1, 0.05, 1.3], [-0.1, -0.12, 0.048, -1.25]];
      const flower = (i: number) => {
        const [x, y, r, turn] = spots[i];
        if (s.odd(i)) lightBulb(p, x, y, r, turn, s.b, s.metal);
        else bud(p, x, y, r * 0.8, s.a, s.dark, turn);
      };
      for (const i of [0, 1, 2]) flower(i);
      p.limb(s.green, [[0.02, 0.12], [0.24, 0.1], [0.25, -0.24]], [0.05, 0.055, 0.045]);
      p.limb(s.green, [[-0.02, 0.18], [-0.23, 0.15], [-0.24, -0.16]], [0.05, 0.055, 0.045]);
      p.limb(s.green, [[0, 0.3], [0, 0], [0, -0.28]], [0.085, 0.105, 0.085]);
      for (const i of [3, 4, 5, 6]) flower(i);
      const line = deep(p.look, s.green, 0.45);
      for (const dx of [-0.055, 0, 0.055]) {
        p.curve(line, 0.005, [[dx * 0.8, 0.28], [dx * 1.1, 0], [dx * 0.7, -0.3]]);
        for (let i = 0; i < 6; i++) for (const side of [-1, 1]) p.line(p.look.ink, 0.004, [dx, 0.22 - i * 0.09], [dx + side * 0.014, 0.205 - i * 0.09]);
      }
    },
    cut: (p, s) => {
      p.ball(s.green, 0, 0, 0.9);
      p.disc(light(p.look, s.green, 0.6), 0, 0, 0.72);
      for (let i = 0; i < 8; i++) p.line(s.green, 0.04, polar(0.2, i * 0.785), polar(0.72, i * 0.785));
      p.curve(s.a, 0.08, [[-0.5, 0.1], [-0.2, -0.24], [0.1, 0.2], [0.5, -0.1]]);
      p.ball(s.metal, 0, 0, 0.17);
    },
    seed: (p, s) => {
      p.curve(p.look.ink, 0.08, [[0, 0.1], [0.24, 0.5], [-0.2, 0.7], [0.1, 1]]);
      p.blob(s.a, [[-0.5, -0.34], [0.5, -0.34], [0.34, 0.3], [-0.34, 0.3]]);
      for (const x of [-0.22, 0.22]) p.box(s.metal, x - 0.07, -0.82, 0.14, 0.44, 0.03);
    },
    marks: [[0.03, 0.2], [0.02, -0.5]],
  },
  { // An umbrella fern
    main: (p, s) => {
      roots(p, s.root, 0, 0.32, 0.26, 0.22);
      const fronds: readonly (readonly [readonly Dot[], number, number])[] = [
        [[[0, 0.32], [-0.1, 0], [-0.26, -0.2]], 0.13, -0.35],
        [[[0, 0.32], [0.1, 0.02], [0.26, -0.1]], 0.12, 0.35],
        [[[0, 0.32], [0.02, 0], [0.03, -0.34]], 0.17, 0.05],
      ];
      for (const [i, [line, r, turn]] of fronds.entries()) {
        const spots = sampleLimb(line, [0.01], 9);
        spots.forEach(([x, y], k) => {
          if (k < 3 || k > spots.length - 4) return;
          const [px, py] = spots[k - 1];
          const way = Math.atan2(y - py, x - px);
          const long = 0.13 * Math.sin((k / spots.length) * Math.PI) + 0.025;
          for (const side of [-1, 1]) p.at(x, y, 1, (q) => q.blob(i === 1 ? s.dark : s.green, [[0, 0], [long * 0.4, -0.015], [long, 0], [long * 0.4, 0.015]], 0.004), way + side * 1.05);
        });
        stem(p, s.dark, line, 0.011, 0.007);
        const [x, y] = line[2];
        if (s.odd(i)) umbrella(p, x, y - 0.02, r, turn, i === 1 ? s.b : s.a, i === 1 ? s.c : s.b, s.root);
        else p.at(x, y, 1, (q) => q.curve(s.dark, 0.022, Array.from({ length: 12 }, (_, k) => polar(0.055 * (1 - k / 13), k * 0.75 + 1.57, 0, -0.055))), turn);
      }
      for (const [x, y] of [[-0.35, -0.02], [-0.2, 0.0], [0.34, 0.08], [0.2, 0.12]] as const) p.blob(near(p.look, 205, 0.6), [[x, y - 0.03], [x + 0.013, y], [x, y + 0.012], [x - 0.013, y]], 0.004);
    },
    cut: (p, s) => {
      p.ball(s.a, 0, 0, 0.92);
      for (let i = 0; i < 8; i += 2) p.form(s.b, (c) => { c.moveTo(0, 0); c.arc(0, 0, 0.88, i * 0.785, (i + 1) * 0.785); c.closePath(); }, 0);
      for (let i = 0; i < 8; i++) p.line(p.look.ink, 0.03, [0, 0], polar(0.9, i * 0.785));
      p.ball(s.metal, 0, 0, 0.12);
    },
    seed: (p, s) => {
      p.line(s.root, 0.09, [0, -0.9], [0, 0.8]);
      p.blob(s.b, [[0, -0.8], [0.26, 0.3], [0, 0.4], [-0.26, 0.3]]);
      p.curve(s.a, 0.06, [[-0.16, -0.1], [0, 0.02], [0.18, -0.04]]);
      p.arc(s.root, 0.09, -0.14, 0.8, 0.14, 0, Math.PI);
    },
    marks: [[0.02, -0.4], [0.26, -0.16]],
  },
  { // A root that is a sleeping fox
    main: (p, s) => {
      for (const [turn, long, color] of [[-2.5, 0.38, s.dark], [-0.64, 0.38, s.dark], [-2.05, 0.5, s.green], [-1.1, 0.5, s.green], [-1.57, 0.6, s.dark]] as const) {
        stem(p, s.a, [[0, 0.1], polar(0.13, turn, 0, 0.1)], 0.014, 0.01);
        leaf(p, ...polar(0.12, turn, 0, 0.1), long, 0.1, turn, color);
      }
      const orange = s.odd(0) ? near(p.look, 22, 0.63) : s.root;
      if (s.odd(0)) {
        for (const [x, dx] of [[-0.12, -0.04], [0.02, 0.02], [0.13, 0.05]] as const) p.curve(s.root, 0.007, [[x, 0.42], [x + dx, 0.48], [x + dx * 1.6, 0.56]]);
        foxRoot(p, 0, 0.27, 0.215, orange, s.paper);
      } else {
        p.blob(orange, [[-0.13, 0.12], [0, 0.07], [0.13, 0.12], [0.11, 0.3], [0, 0.55], [-0.11, 0.3]]);
        for (const y of [0.2, 0.28, 0.36]) p.curve(deep(p.look, orange, 0.4), 0.005, [[-0.07, y], [0, y + 0.012], [0.05, y]]);
      }
    },
    cut: (p, s) => {
      const fur = near(p.look, 22, 0.63);
      p.ball(fur, 0, 0, 0.9, 0.84);
      p.disc(s.paper, 0, 0, 0.72, 0.66);
      p.stroke(fur, 0.07, (c) => c.ellipse(0, 0, 0.5, 0.45, 0, 0, TAU));
      p.disc(s.a, 0, 0.12, 0.2, 0.17);
      for (const [x, y] of [[-0.24, -0.12], [-0.08, -0.24], [0.1, -0.24], [0.25, -0.12]] as const) p.disc(s.a, x, y, 0.075, 0.095);
    },
    seed: (p, s) => {
      p.blob(near(p.look, 22, 0.63), [[0, -0.9], [0.5, 0], [0.2, 0.7], [-0.2, 0.7], [-0.5, 0]]);
      p.blob(s.paper, [[0, -0.9], [0.24, -0.4], [0, -0.26], [-0.24, -0.4]], 0);
    },
    marks: [[0.12, 0.3], [0.18, 0.18]],
  },
  { // A sock bush, with pairs and singles
    main: (p, s) => {
      roots(p, s.root, 0, 0.32, 0.28, 0.22);
      const twigs: readonly (readonly Dot[])[] = [[[0, 0.32], [-0.02, 0.05], [0.02, -0.3], [0, -0.5]], [[0, 0.15], [-0.16, -0.02], [-0.32, -0.08]], [[0, 0.08], [0.17, -0.08], [0.33, -0.12]], [[0, -0.12], [-0.13, -0.3], [-0.27, -0.38]], [[0.01, -0.2], [0.14, -0.36], [0.27, -0.42]]];
      for (const [i, twig] of twigs.entries()) stem(p, s.root, twig, i ? 0.012 : 0.024, 0.007);
      for (const [x, y, turn] of [[-0.02, -0.5, -1.7], [0.02, -0.48, -0.9], [-0.27, -0.38, -2.6], [0.27, -0.42, -0.6], [-0.32, -0.08, -2.8], [0.33, -0.12, -0.3], [-0.12, -0.28, -2.2], [0.12, -0.33, -1.2], [-0.13, 0.02, -2.3], [0.15, -0.06, -1.1], [0, 0.2, -0.3], [0, 0.22, -2.8]] as const) leaf(p, x, y, 0.1, 0.03, turn, turn < -1.6 ? s.green : s.dark);
      const socks: readonly (readonly [number, number, number, string, string])[] = [[-0.3, -0.07, -0.1, s.a, s.b], [-0.22, -0.05, 0.08, s.a, s.b], [0.23, -0.1, -0.06, s.b, s.c], [0.31, -0.11, 0.1, s.b, s.c], [-0.22, -0.36, 0.06, s.c, s.metal], [0.2, -0.38, 0, s.metal, s.a], [-0.03, -0.3, 0.05, s.b, s.a], [0.06, 0.02, -0.05, s.c, s.a]];
      for (const [i, [x, y, turn, color, trim]] of socks.entries()) {
        if (s.odd(i)) sock(p, x, y, 0.105, turn, color, trim, i % 3 === 0);
        else p.ball(color, x, y + 0.04, 0.036, 0.042);
      }
    },
    cut: (p, s) => {
      p.ball(s.a, 0, 0, 0.86);
      for (const [from, r] of [[0.2, 0.68], [1.4, 0.5], [2.8, 0.72], [4, 0.44], [5.2, 0.6]] as const) p.arc(deep(p.look, s.a, 0.35), 0.05, 0, 0, r, from, from + 1.7);
      p.curve(s.a, 0.07, [[0.7, 0.5], [1, 0.8], [0.7, 1]]);
      for (const side of [-1, 1]) p.line(s.metal, 0.07, [side * -0.5, 0.6], [side * 0.8, -1]);
    },
    seed: (p, s) => p.at(-0.24, -0.86, 1.05, (q) => sock(q, 0, 0, 1, 0.1, s.b, s.c)),
    marks: [[0.05, 0.42], [0.31, 0.02]],
  },
  { // Pods with tiny keys, and a flower with a keyhole
    main: (p, s) => {
      roots(p, s.root, 0, 0.32, 0.24, 0.22);
      stem(p, s.green, [[0, 0.32], [-0.03, 0.1], [0.04, -0.12], [0, -0.32]], 0.018, 0.011);
      leaf(p, -0.02, 0.18, 0.34, 0.09, -2.7, s.green);
      leaf(p, 0.02, 0.02, 0.32, 0.085, -0.35, s.dark);
      leaf(p, 0.02, 0.24, 0.26, 0.07, -0.4, s.green);
      for (let i = 0; i < 8; i++) p.at(0, -0.4, 1, (q) => q.blob(i % 2 ? s.a : light(q.look, s.a, 0.22), [[0, -0.05], [0.055, -0.12], [0.035, -0.2], [-0.035, -0.2], [-0.055, -0.12]]), (i / 8) * TAU);
      p.ball(s.metal, 0, -0.4, 0.085);
      if (s.odd(0)) {
        p.disc(p.look.ink, 0, -0.42, 0.024);
        p.facet(p.look.ink, [-0.011, -0.42], [0.011, -0.42], [0.022, -0.355], [-0.022, -0.355]);
      } else for (let i = 0; i < 12; i++) p.disc(s.b, ...polar(i % 3 ? 0.05 : 0.02, i * 0.9, 0, -0.4), 0.01);
      for (const [side, x, y, long] of [[-1, -0.03, 0.02, 0.36], [1, 0.03, -0.14, 0.34]] as const) p.at(x, y, 1, (q) => {
        stem(q, s.green, [[0, 0], [0.05, -0.03]], 0.008, 0.008);
        q.blob(s.dark, [[0.04, -0.03], [long * 0.5, -0.11], [long, -0.05], [long * 0.55, 0.07]]);
        q.blob(light(q.look, s.green, 0.62), [[0.07, -0.03], [long * 0.5, -0.085], [long * 0.93, -0.05], [long * 0.55, 0.045]], 0);
        for (let i = 0; i < 4; i++) {
          if (s.odd(i + 1 + (side > 0 ? 4 : 0))) key(q, 0.1 + i * long * 0.2, -0.022, 0.033, i % 2 ? 0.2 : -0.2, s.metal);
          else q.ball(s.b, 0.1 + i * long * 0.2, -0.02, 0.026);
        }
      }, side * 0.24 - 0.1, side < 0);
    },
    cut: (p, s) => {
      p.ball(s.dark, 0, 0, 0.95, 0.62);
      p.disc(light(p.look, s.green, 0.62), 0, 0, 0.8, 0.47);
      key(p, -0.36, 0, 0.36, 0.1, s.metal);
      key(p, 0.3, 0, 0.36, -0.15, s.b);
    },
    seed: (p, s) => {
      for (const side of [-1, 1]) p.blob(s.paper, [[0, -0.1], [side * 0.6, -0.7], [side * 1, -0.4], [side * 0.6, 0]]);
      key(p, 0, 0.2, 0.75, 0, s.metal);
    },
    marks: [[-0.24, 0.02], [0.2, -0.16]],
  },
  { // Teapots on a vine, with cups in bloom
    main: (p, s) => {
      roots(p, s.root, -0.12, 0.34, 0.24, 0.2);
      stem(p, s.green, [[-0.12, 0.34], [-0.2, 0.06], [0.02, -0.1], [0.12, -0.32], [-0.08, -0.5], [-0.24, -0.42]], 0.018, 0.007);
      p.curve(s.green, 0.007, Array.from({ length: 14 }, (_, k) => polar(0.05 * (1 - k / 16), k * 0.8 + 3.2, -0.26, -0.37)));
      for (const [x, y, turn, dark] of [[-0.18, 0.18, -2.8, 0], [-0.17, 0.02, -2.2, 1], [0.08, -0.18, -0.5, 0], [0.12, -0.36, -0.3, 1], [-0.1, -0.5, -1.2, 0]] as const) leaf(p, x, y, 0.21, 0.09, turn, dark ? s.dark : s.green);
      for (const [i, [x, y, from, r, color]] of ([[0.2, 0.17, [-0.02, -0.08], 0.15, s.a], [-0.2, -0.17, [-0.1, -0.02], 0.1, s.b], [0.28, -0.12, [0.12, -0.28], 0.095, s.c]] as const).entries()) {
        stem(p, s.green, [from, [mix(from[0], x, 0.8), from[1] - 0.01], [x, y - r]], 0.007, 0.007);
        if (s.odd(i)) teapot(p, x, y, r, 0.06, color, s.paper, i === 1);
        else {
          p.ball(color, x, y, r * 0.8, r);
          for (const k of [-0.4, 0, 0.4]) p.curve(deep(p.look, color, 0.3), 0.005, [[x, y - r], [x + k * r * 1.5, y], [x, y + r]]);
        }
      }
      for (const [i, [x, y, turn]] of ([[0.02, -0.53, 0.3], [-0.34, 0.08, -0.5]] as const).entries()) p.at(x, y, 0.055, (q) => {
        const rim = p.rim / 0.055;
        if (s.odd(i + 3)) q.stroke(s.a, 0.16, (c) => c.arc(0.78, -0.5, 0.34, -1.6, 1.6));
        q.blob(s.a, [[-0.9, -1], [0.9, -1], [0.6, 0.1], [-0.6, 0.1]], rim);
        q.ball(s.root, 0, -0.98, 0.8, 0.2, 0, rim);
      }, turn);
    },
    cut: (p, s) => {
      p.at(-0.06, 0.1, 0.82, (q) => {
        teapot(q, 0, 0, 1, 0, s.a, s.a);
        q.disc(s.paper, 0, 0, 0.78, 0.62);
        q.form(s.root, (c) => { c.ellipse(0, 0, 0.78, 0.62, 0, 0.12, Math.PI - 0.12); c.closePath(); }, 0);
        for (const [x, y] of [[-0.3, 0.3], [0, 0.42], [0.3, 0.3]] as const) q.disc(s.metal, x, y, 0.07, 0.12);
      });
    },
    seed: (p, s) => {
      p.line(p.look.ink, 0.04, [0, -0.3], [0.3, -0.95]);
      p.box(s.b, 0.14, -1.05, 0.36, 0.3, 0.03);
      p.poly(s.paper, [[-0.5, -0.1], [-0.24, -0.34], [0.24, -0.34], [0.5, -0.1], [0.5, 0.8], [-0.5, 0.8]]);
      for (const [x, y] of [[-0.2, 0.5], [0.05, 0.35], [0.2, 0.6], [-0.05, 0.65]] as const) p.disc(s.root, x, y, 0.07);
    },
    marks: [[0.28, 0.2], [-0.14, -0.2]],
  },
  { // A sunflower that keeps the time
    main: (p, s) => {
      if (s.odd(1)) for (const [x, w] of [[-0.08, 0.05], [0.07, 0.045]] as const) p.curve(s.metal, 0.009, [[0, 0.33] as Dot, ...Array.from({ length: 26 }, (_, i): Dot => [x + Math.cos(i * 0.9) * w, 0.34 + i * 0.008 + Math.sin(i * 0.9) * 0.012])]);
      else roots(p, s.root, 0, 0.32, 0.24, 0.2);
      stem(p, s.green, [[0, 0.34], [0.03, 0.1], [-0.01, -0.12]], 0.02, 0.016);
      leaf(p, 0.02, 0.2, 0.32, 0.12, -0.4, s.green);
      leaf(p, 0.01, 0.12, 0.32, 0.12, -2.65, s.dark);
      const sun = near(p.look, 46, 0.84);
      for (let i = 0; i < 24; i++) p.at(0, -0.28, 1, (q) => q.blob(i % 2 ? sun : deep(q.look, sun, 0.16), [[0, -0.15], [0.038, -0.21], [0, i % 2 ? -0.29 : -0.31], [-0.038, -0.21]]), (i / 24) * TAU);
      p.ball(s.odd(0) ? s.paper : s.root, 0, -0.28, 0.172);
      if (s.odd(0)) {
        for (let i = 0; i < 12; i++) p.line(p.look.ink, i % 3 ? 0.006 : 0.012, polar(0.145, (i / 12) * TAU, 0, -0.28), polar(i % 3 ? 0.13 : 0.118, (i / 12) * TAU, 0, -0.28));
        p.limb(p.look.ink, [[0, -0.28], [-0.06, -0.35]], [0.01, 0.005], 0);
        p.limb(p.look.ink, [[0, -0.28], [0.03, -0.17]], [0.009, 0.004], 0);
        p.ball(s.a, 0, -0.28, 0.02);
      } else for (let i = 1; i < 60; i++) p.disc(deep(p.look, s.root, 0.5), ...polar(0.02 * Math.sqrt(i), i * 2.4, 0, -0.28), 0.007);
    },
    cut: (p, s) => {
      const cog = (x: number, y: number, r: number, color: string) => {
        for (let i = 0; i < 9; i++) p.at(x, y, 1, (q) => q.flat(color, -r * 0.16, -r * 1.24, r * 0.32, r * 0.5), (i / 9) * TAU);
        p.ball(color, x, y, r);
        p.ball(s.paper, x, y, r * 0.36);
      };
      p.ball(s.root, 0, 0, 0.95);
      p.disc(s.paper, 0, 0, 0.82);
      cog(-0.24, -0.16, 0.34, s.metal);
      cog(0.36, 0.2, 0.24, s.a);
      cog(-0.1, 0.5, 0.16, s.b);
    },
    seed: (p, s) => {
      p.blob(p.look.ink, [[0, -0.9], [0.44, 0.2], [0.2, 0.72], [-0.2, 0.72], [-0.44, 0.2]]);
      for (const x of [-0.18, 0, 0.18]) p.curve(s.paper, 0.06, [[x * 0.3, -0.7], [x * 1.2, 0.1], [x * 0.7, 0.62]]);
    },
    marks: [[0.1, -0.2], [0.02, 0.04]],
  },
  { // Peas asleep under a blanket
    main: (p, s) => {
      roots(p, s.root, 0, 0.34, 0.24, 0.2);
      stem(p, s.green, [[0, 0.34], [0.05, 0.1], [-0.05, -0.16], [0.03, -0.44]], 0.016, 0.008);
      for (const [x, y, turn, dark] of [[0.03, 0.2, -0.3, 0], [0.03, 0.2, -2.8, 1], [-0.03, -0.12, -2.5, 0], [0, -0.32, -0.5, 1]] as const) leaf(p, x, y, 0.22, 0.095, turn, dark ? s.dark : s.green);
      p.curve(s.green, 0.007, [[0.03, -0.44], [0.12, -0.54], [0.2, -0.46], [0.13, -0.42], [0.12, -0.5]]);
      for (const [x, y] of [[-0.05, -0.46], [-0.16, -0.36]] as const) {
        p.curve(s.green, 0.007, [[x, y], [x + 0.05, y + 0.07], [x < -0.1 ? -0.03 : 0.02, y + 0.12]]);
        for (const side of [-1, 1]) p.ball(s.a, x + side * 0.032, y, 0.044, 0.034, side * 0.6);
        p.ball(s.b, x, y + 0.012, 0.024);
      }
      for (const [k, [x, y, size, turn]] of ([[0.03, -0.02, 1, 0.12], [-0.04, 0.12, 0.72, Math.PI - 0.2]] as const).entries()) p.at(x, y, size, (q) => {
        q.at(0, 0, 1, (r) => {
          r.blob(s.dark, [[0, -0.02], [0.17, -0.1], [0.37, -0.06], [0.44, 0.0], [0.34, 0.09], [0.14, 0.09]]);
          for (let i = 0; i < 4; i++) {
            const px = 0.09 + i * 0.085;
            const pea = light(r.look, s.green, 0.3);
            r.ball(pea, px, -0.012, 0.044);
            if (!s.odd(k * 4 + i)) continue;
            for (const side of [-1, 1]) r.arc(r.look.ink, 0.005, px + side * 0.016, -0.02, 0.009, 0.2, Math.PI - 0.2);
            r.disc(r.look.ink, px, -0.002, 0.004);
            if (i % 2 === 0) {
              r.poly(s.a, [[px - 0.036, -0.036], [px + 0.036, -0.036], [px + 0.03, -0.085]], 0.005);
              r.disc(s.paper, px + 0.03, -0.088, 0.012);
            }
          }
          if (s.odd(k * 4)) {
            r.blob(s.b, [[0.04, 0.012], [0.12, 0.022], [0.24, 0.012], [0.38, 0.022], [0.37, 0.07], [0.15, 0.092], [0.05, 0.05]]);
            for (let i = 0; i < 6; i++) r.disc(s.c, 0.09 + i * 0.048, 0.045 + (i % 2) * 0.016, 0.009);
          } else r.curve(deep(r.look, s.dark, 0.4), 0.005, [[0.04, 0.03], [0.2, 0.06], [0.4, 0.02]]);
        });
      }, turn > 1 ? Math.PI - turn : turn, turn > 1);
    },
    cut: (p, s) => {
      p.ball(light(p.look, s.green, 0.3), 0, 0, 0.9);
      p.disc(light(p.look, s.green, 0.66), 0, 0, 0.74);
      p.box(s.root, -0.5, 0.06, 1, 0.12, 0.03);
      p.blob(s.paper, [[-0.46, 0.06], [-0.44, -0.12], [-0.16, -0.12], [-0.14, 0.06]]);
      p.blob(s.a, [[-0.14, 0.08], [-0.12, -0.14], [0.26, -0.12], [0.48, 0.08]]);
      for (const x of [-0.42, 0.42]) p.line(s.root, 0.07, [x, 0.12], [x, 0.36]);
    },
    seed: (p, s) => {
      p.ball(light(p.look, s.green, 0.3), 0, 0.2, 0.68);
      for (const side of [-1, 1]) p.arc(p.look.ink, 0.06, side * 0.24, 0.16, 0.13, 0.2, Math.PI - 0.2);
      p.poly(s.a, [[-0.56, -0.16], [0.56, -0.16], [0.5, -0.86]]);
      p.ball(s.paper, 0.5, -0.86, 0.15);
    },
    marks: [[0.36, 0.02], [0.14, -0.06]],
  },
  { // A cabbage of books
    main: (p, s) => {
      roots(p, s.root, 0, 0.36, 0.3, 0.2);
      p.limb(s.root, [[0, 0.38], [0, 0.22]], [0.03, 0.05]);
      for (const [turn, long, color] of [[-2.9, 0.42, s.dark], [-0.24, 0.42, s.dark], [-2.45, 0.46, s.green], [-0.7, 0.46, s.green]] as const) leaf(p, 0, 0.24, long, 0.17, turn, color);
      const colors = [s.a, s.b, s.c, s.a, s.b];
      for (const [i, [x, y, turn, size]] of ([[-0.17, -0.06, -0.5, 0.9], [0.17, -0.06, 0.5, 0.9], [-0.08, -0.16, -0.2, 1], [0.09, -0.15, 0.22, 1], [0, -0.08, 0, 1.1]] as const).entries()) p.at(x, y, size, (q) => {
        if (!s.odd(i)) {
          q.blob(i % 2 ? s.green : light(q.look, s.green, 0.24), [[0, 0.22], [-0.14, 0.08], [-0.12, -0.14], [0, -0.2], [0.12, -0.14], [0.14, 0.08]]);
          q.line(deep(q.look, s.green, 0.4), 0.006, [0, 0.2], [0, -0.14]);
          return;
        }
        q.poly(colors[i], [[0, 0.19], [-0.17, 0.13], [-0.17, -0.18], [0, -0.13], [0.17, -0.18], [0.17, 0.13]]);
        for (const side of [-1, 1]) {
          for (let k = 2; k >= 0; k--) q.form(k % 2 ? lerpColor(s.paper, q.look.ink, 0.12) : s.paper, (c) => {
            const w = 0.155;
            c.moveTo(0, 0.165 - k * 0.012);
            c.quadraticCurveTo(side * w * 0.5, 0.08 - k * 0.012, side * w, 0.115 - k * 0.012);
            c.lineTo(side * w, -0.175 - k * 0.01);
            c.quadraticCurveTo(side * w * 0.5, -0.2 - k * 0.01, 0, -0.125 - k * 0.01);
          }, 0.004);
          for (let k = 0; k < 6; k++) q.curve(lerpColor(s.paper, q.look.ink, 0.5), 0.004, [[side * 0.02, -0.1 + k * 0.035], [side * 0.075, -0.128 + k * 0.035], [side * 0.135, -0.124 + k * 0.035]]);
        }
      }, turn);
      leaf(p, 0, 0.3, 0.3, 0.13, -2.1, light(p.look, s.green, 0.2));
      leaf(p, 0, 0.3, 0.3, 0.13, -1.04, light(p.look, s.green, 0.2));
    },
    cut: (p, s) => {
      p.ball(s.green, 0, 0, 0.94, 0.86);
      p.disc(light(p.look, s.green, 0.6), 0, 0, 0.8, 0.72);
      for (let i = -3; i <= 3; i++) p.at(i * 0.19, 0.1, 1, (q) => q.box([s.a, s.b, s.c][wrap(i, 3)], -0.075, -0.48 + Math.abs(i) * 0.05, 0.15, 0.8 - Math.abs(i) * 0.1, 0.02), i * 0.03);
    },
    seed: (p, s) => {
      p.box(s.b, -0.54, -0.72, 1.08, 1.36, 0.06);
      p.flat(s.paper, -0.5, 0.42, 1, 0.16);
      p.line(deep(p.look, s.b, 0.5), 0.05, [-0.36, -0.7], [-0.36, 0.4]);
      leaf(p, -0.12, 0.16, 0.62, 0.22, -0.9, s.green);
    },
    marks: [[0.12, 0.12], [0.18, -0.2]],
  },
  { // Mushrooms that grow in cones
    main: (p, s) => {
      roots(p, s.root, 0, 0.36, 0.42, 0.18);
      const waffle = near(p.look, 34, 0.72);
      for (const [i, [x, y, r, color]] of ([[-0.25, 0.1, 0.13, s.b], [0.25, 0.04, 0.14, s.c], [0, -0.22, 0.22, s.a]] as const).entries()) {
        const foot = 0.38;
        if (s.odd(i)) {
          const cone = (c: Ctx) => { c.moveTo(x - r * 0.62, y); c.lineTo(x + r * 0.62, y); c.lineTo(x, foot); c.closePath(); };
          p.form(waffle, cone);
          p.clip(cone, () => { for (let k = -8; k < 14; k++) for (const side of [-1, 1]) p.line(deep(p.look, waffle, 0.35), 0.005, [x - 0.3, y + k * 0.05], [x + 0.3, y + k * 0.05 + side * 0.42]); });
        } else p.limb(s.paper, [[x, foot], [x, y - 0.02]], [r * 0.32, r * 0.24]);
        p.disc(lerpColor(s.paper, p.look.ink, 0.25), x, y, r * 0.9, r * 0.2);
        p.form(color, (c) => {
          c.moveTo(x - r, y);
          c.bezierCurveTo(x - r * 1.05, y - r * 1.5, x + r * 1.05, y - r * 1.5, x + r, y);
          if (s.odd(i)) for (const k of [1, 0.5, 0, -0.5]) c.quadraticCurveTo(x + (k - 0.25) * r, y + r * (k === 0.5 ? 0.62 : 0.3), x + (k - 0.5) * r, y);
          else c.quadraticCurveTo(x, y + r * 0.24, x - r, y);
        });
        for (const [dx, dy, k] of [[-0.45, -0.42, 0.16], [0.1, -0.8, 0.14], [0.5, -0.4, 0.13], [0, -0.32, 0.12]] as const) p.disc(s.paper, x + dx * r, y + dy * r, k * r, k * r * 0.85);
        if (i === 2 && s.odd(5)) {
          stem(p, s.green, [[x, y - r * 1.1], [x + 0.03, y - r * 1.5]], 0.005, 0.004);
          p.ball(near(p.look, 0, 0.42), x, y - r * 1.12, 0.042);
        }
      }
      for (const x of [-0.13, 0.13, 0.36, -0.38]) for (const k of [-0.5, 0, 0.5]) p.at(x, 0.38, 1, (q) => q.blob(s.green, [[0, 0], [-0.008, -0.05], [0, -0.09], [0.008, -0.05]], 0.004), k);
    },
    cut: (p, s) => {
      p.form(s.a, (c) => { c.moveTo(-0.9, 0.1); c.bezierCurveTo(-0.95, -1.2, 0.95, -1.2, 0.9, 0.1); c.closePath(); });
      p.form(s.paper, (c) => { c.moveTo(-0.72, 0); c.bezierCurveTo(-0.74, -0.92, 0.74, -0.92, 0.72, 0); c.closePath(); }, 0);
      for (const [x, color] of [[-0.36, s.b], [0, s.c], [0.36, s.root]] as const) p.disc(color, x, -0.28, 0.17, 0.2);
      p.poly(near(p.look, 34, 0.6), [[-0.46, 0.1], [0.46, 0.1], [0, 1]]);
    },
    seed: (p, s) => {
      for (const [x, y, turn, color] of [[-0.5, -0.4, 0.5, s.a], [0.1, -0.6, -0.4, s.b], [0.55, -0.1, 1.2, s.c], [-0.2, 0.1, -1, s.c], [0.3, 0.45, 0.2, s.a], [-0.55, 0.5, 0.9, s.b]] as const) p.at(x, y, 1, (q) => q.box(color, -0.22, -0.07, 0.44, 0.14, 0.07), turn);
    },
    marks: [[0.12, -0.3], [-0.1, -0.36]],
  },
  { // Lilies that are trumpets
    main: (p, s) => {
      roots(p, s.root, 0, 0.34, 0.24, 0.2);
      stem(p, s.green, [[0, 0.34], [-0.02, 0], [0.02, -0.26]], 0.018, 0.012);
      for (const [y, turn, dark] of [[0.26, -0.7, 0], [0.24, -2.4, 1], [0.1, -0.4, 1], [0.06, -2.75, 0]] as const) leaf(p, 0, y, 0.34, 0.05, turn, dark ? s.dark : s.green);
      for (const [i, [turn, size, y]] of ([[-1.15, 0.9, -0.1], [1.05, 0.95, -0.16], [0.06, 1.1, -0.24]] as const).entries()) p.at(0, y, size, (q) => {
        const horn = s.odd(i) ? s.metal : s.a;
        stem(q, s.green, [[0, 0], [0, -0.07]], 0.01, 0.01);
        if (s.odd(i)) {
          q.stroke(deep(q.look, horn, 0.7), 0.034, (c) => c.roundRect(-0.06, -0.21, 0.12, 0.12, 0.05));
          q.stroke(horn, 0.022, (c) => c.roundRect(-0.06, -0.21, 0.12, 0.12, 0.05));
          for (const dy of [-0.18, -0.15, -0.12]) {
            q.box(horn, 0.05, dy - 0.01, 0.055, 0.02, 0.004, 0.005);
            q.ball(s.a, 0.112, dy, 0.012, 0.014, 0, 0.004);
          }
        }
        q.form(horn, (c) => {
          c.moveTo(-0.018, -0.06);
          c.bezierCurveTo(-0.03, -0.25, -0.05, -0.28, -0.13, -0.35);
          c.quadraticCurveTo(0, -0.31, 0.13, -0.35);
          c.bezierCurveTo(0.05, -0.28, 0.03, -0.25, 0.018, -0.06);
          c.closePath();
        });
        q.ball(deep(q.look, horn, 0.3), 0, -0.348, 0.13, 0.034);
        for (const dx of [-0.035, 0, 0.035]) {
          q.line(s.green, 0.006, [dx * 0.5, -0.34], [dx * 1.5, -0.41]);
          q.disc(s.b, dx * 1.5, -0.415, 0.011, 0.016);
        }
      }, turn);
    },
    cut: (p, s) => {
      p.ball(s.metal, 0, 0, 0.94);
      p.disc(deep(p.look, s.metal, 0.35), 0, 0, 0.74);
      p.disc(deep(p.look, s.metal, 0.7), 0, 0, 0.3);
      for (let i = 0; i < 6; i++) {
        p.line(s.green, 0.05, [0, 0], polar(0.52, i * 1.047));
        p.disc(s.b, ...polar(0.55, i * 1.047), 0.1);
      }
    },
    seed: (p, s) => {
      for (const [i, x] of [-0.5, 0, 0.5].entries()) {
        p.box(s.metal, x - 0.15, -0.3 + i * 0.1, 0.3, 0.8, 0.04);
        p.line(p.look.ink, 0.05, [x, -0.3 + i * 0.1], [x, -0.62 + i * 0.1]);
        p.ball(s.a, x, -0.68 + i * 0.1, 0.16, 0.1);
      }
    },
    marks: [[0.02, -0.56], [0.17, -0.2]],
  },
];

// scheme-mode: semantic
export const impossiblePlantPlates: PatternGenerator = {
  name: 'impossible-plant-plates',
  displayName: 'Impossible Plant Plates',
  description:
    'Botanical plates of plants that do not exist: a tulip with teaspoons, a cactus full of light bulbs, an umbrella fern, a root that is a sleeping fox, a sock bush with pairs and singles, and seeds with tiny keys, cut open and drawn with great care.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const plantSize = getParam(options, paramDefs, 'plantSize');
    const detail = getParam(options, paramDefs, 'detail');
    const invention = getParam(options, paramDefs, 'invention');
    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.66, 92);

    const [slideX, slideY, hueFirst, plantFirst, strideRoll] = rolls(forkRand(rand), 5);
    const stride = pick([5, 7], strideRoll);
    const plateAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const hue = (i: number) => (single ? lerpColor(ink, pale, [0.42, 0.66, 0.24][wrap(i, 3)]) : brights[wrap(i + Math.floor(hueFirst * brights.length), brights.length)]);
    ctx.fillStyle = single ? lerpColor(bg, night ? pale : ink, night ? 0.12 : 0.3) : lerpColor(bg, hue(0), night ? 0.2 : 0.55);
    ctx.fillRect(-halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [across, down] = [1.06, 1.42];
    const offX = slideX * across;

    for (let col = Math.floor((-halfX - offX) / across); col * across + offX < halfX; col++) {
      const offY = slideY * down + wrap(col, 2) * down * 0.5 + (plateAt(col, 0, 7)() - 0.5) * 0.2;
      for (let row = Math.floor((-halfY - offY) / down); row * down + offY < halfY; row++) {
        const roll = rolls(plateAt(row, col, 0), 30);
        const [x, y] = [offX + (col + 0.5) * across, offY + (row + 0.5) * down];
        const serial = col * 2 + row * 3;
        const [w, h] = [across / 2 - 0.035, down / 2 - 0.035];
        const tint = hue(serial + 1);
        const paper = lerpColor(pale, tint, single ? 0.03 : wrap(serial, 3) === 0 ? 0.2 : 0.08);
        const line = lerpColor(paper, ink, 0.55);
        const pool = Array.from({ length: Math.max(3, brights.length) }, (_, i) => hue(serial + i)).filter((color) => contrastRatio(color, paper) >= 1.35);
        const green = single ? lerpColor(ink, pale, 0.52) : near(look, 135, 0.42);
        const bright = [...pool.filter((color) => color !== green), ...brights, ink];
        const a = distinct(green, bright, 90);
        const b = distinct(a, [...bright.slice(1), ...bright], 90);
        const sap: Sap = {
          green,
          dark: deep(look, green, 0.24),
          root: single ? lerpColor(ink, pale, 0.4) : lerpColor(look.hairs[1], look.skins[2], 0.55),
          a,
          b,
          c: distinct(b, [...bright.slice(2), ...bright].filter((color) => color !== a), 90),
          metal: near(look, 44, 0.82),
          paper: lerpColor(pale, paper, 0.3),
          odd: (i) => roll[8 + (i % 20)] < invention * 1.06,
        };
        const plant = PLANTS[wrap((col * 5 + row) * stride + Math.floor(plantFirst * PLANTS.length), PLANTS.length)];
        const pen = new Pen(ctx, look, unit, 0.0075);
        pen.at(x, y, 1, (p) => {
          ctx.globalAlpha = 0.25;
          p.flat(ink, -w + 0.012, -h + 0.018, w * 2, h * 2, 0.008);
          ctx.globalAlpha = 1;
          p.flat(paper, -w, -h, w * 2, h * 2, 0.008);
          // Rules: a strong one, a fine one, and a strip below that stays empty
          const frame = (inset: number, wide: number) => p.stroke(line, wide, (c) => c.rect(-w + inset, -h + inset, (w - inset) * 2, (h - inset) * 2));
          frame(0.035, 0.007);
          frame(0.05, 0.003);
          p.line(line, 0.003, [-w + 0.05, h - 0.12], [w - 0.05, h - 0.12]);
          p.line(line, 0.007, [-0.14, h - 0.085], [0.14, h - 0.085]);
          const mirror = roll[0] < 0.5;
          const m = mirror ? -1 : 1;
          p.clip((c) => c.rect(-w + 0.05, -h + 0.05, w * 2 - 0.1, h * 2 - 0.17), () => {
            const [cutAt, seedAt]: [Dot, Dot] = [[-0.325, 0.395], [0.325, 0.4]];
            const main = 0.93 * plantSize;
            const centre = -0.012;
            // Thin lines point from the plant to its parts
            const point = (to: Dot, from: Dot) => {
              const target: Dot = [m * from[0] * main, centre + from[1] * main];
              const [fx, fy] = [to[0], to[1] - 0.125];
              p.line(line, 0.004, [fx, fy], [fx, mix(fy, target[1], 0.4)], target);
              p.disc(line, ...target, 0.008);
            };
            const [cut, seed] = [roll[1] < detail * 1.1, roll[2] < detail * 1.1];
            p.at(0, centre, main, (q) => plant.main(q, sap), 0, mirror);
            const side = m * plant.marks[0][0] > m * plant.marks[1][0] ? -1 : 1;
            const spots: [Dot, Dot] = side < 0 ? [seedAt, cutAt] : [cutAt, seedAt];
            if (cut) {
              point(spots[0], plant.marks[0]);
              p.at(...spots[0], 0.095, (q) => plant.cut(q, sap), 0, false, 0.075);
            }
            if (seed) {
              point(spots[1], plant.marks[1]);
              p.at(...spots[1], 0.085, (q) => plant.seed(q, sap), 0, false, 0.08);
            }
            // A small scale and a row of tones, as on every careful plate
            if (roll[3] < detail) for (let i = 0; i < 4; i++) p.box([sap.a, sap.b, sap.green, sap.root][i], w - 0.12, -h + 0.09 + i * 0.055, 0.04, 0.04, 0, 0.004);
            if (roll[4] < detail) for (let i = 0; i < 9; i++) p.line(line, 0.004, [-w + 0.09, -h + 0.09 + i * 0.03], [-w + (i % 4 ? 0.11 : 0.125), -h + 0.09 + i * 0.03]);
          });
        });
      }
    }
    ctx.restore();
  },
};
