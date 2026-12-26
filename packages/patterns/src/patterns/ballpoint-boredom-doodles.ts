import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'doodleSize', label: 'Doodle Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'density', label: 'Density (calm to crowded)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'boredom', label: 'Boredom (cubes to dragons)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Woven, printed and painted patterns. The caller clips them to a shape. ─────────

type Motif = (c: Ctx, x: number, y: number, r: number, i: number, j: number) => void;
const spot: Motif = (c, x, y, r) => {
  c.moveTo(x + r, y);
  c.arc(x, y, r, 0, TAU);
};

// ── The ballpoint pen: every line trembles a little and closed shapes hide what lies behind. ─────

class Biro {
  constructor(
    readonly pen: Pen,
    readonly rand: Rand,
    readonly ink: string,
    /** The other pen on the table */
    readonly other: string,
    readonly paper: string,
    readonly width = 0.017,
  ) {}
  get fine() {
    return this.pen.pixel > 85;
  }
  at(x: number, y: number, size: number, draw: (biro: Biro) => void, turn = 0, mirror = false) {
    this.pen.at(x, y, size, (pen) => draw(new Biro(pen, this.rand, this.ink, this.other, this.paper, this.width / size)), turn, mirror);
  }
  with(ink: string, draw: (biro: Biro) => void) {
    draw(new Biro(this.pen, this.rand, ink, ink === this.ink ? this.other : this.ink, this.paper, this.width));
  }
  private shake([x, y]: Dot, by = 0.011): Dot {
    return [x + (this.rand() - 0.5) * by, y + (this.rand() - 0.5) * by];
  }
  /** Straight pieces, a little bent, that overshoot at the corners */
  line(...points: Dot[]) {
    const spots = points.map((point) => this.shake(point));
    this.pen.stroke(this.ink, this.width, (c) => {
      c.moveTo(...spots[0]);
      for (let i = 1; i < spots.length; i++) c.quadraticCurveTo(...this.shake(between(spots[i - 1], spots[i], 0.5), 0.02), ...spots[i]);
    });
  }
  curve(points: readonly Dot[], closed = false, fill?: string) {
    const spots = points.map((point) => this.shake(point));
    if (closed && fill) this.pen.form(fill, (c) => traceSmooth(c, spots), 0);
    this.pen.curve(this.ink, this.width, closed ? [...spots, this.shake(spots[0], 0.024)] : spots);
    if (closed && this.fine) this.pen.curve(this.ink, this.width * 0.6, spots.slice(0, 4).map((spot) => this.shake(spot, 0.022)));
  }
  shape(points: readonly Dot[], fill = this.paper) {
    this.pen.facet(fill, ...points);
    this.line(...points, points[0]);
  }
  ring(x: number, y: number, rx: number, ry = rx, fill: string | null = this.paper) {
    const from = this.rand() * TAU;
    const n = rx > 0.09 ? 9 : 6;
    if (fill) this.pen.disc(fill, x, y, rx, ry);
    this.pen.curve(this.ink, this.width, Array.from({ length: n + 2 }, (_, i): Dot => {
      const a = from + (i / n) * TAU;
      const r = 1 + (this.rand() - 0.5) * 0.07;
      return [x + Math.cos(a) * rx * r, y + Math.sin(a) * ry * r];
    }));
  }
  dot(x: number, y: number, rx: number, ry = rx) {
    this.pen.disc(this.ink, x, y, rx, ry, this.rand() * 0.4);
  }
  /** Quick parallel strokes inside an outline */
  hatch(trace: (c: Ctx) => void, [x0, y0, x1, y1]: readonly [number, number, number, number], angle = -0.9, step = 0.036, width = 0.65) {
    const { pen } = this;
    const gap = Math.max(step, 3.4 / pen.pixel);
    const [cx, cy, reach] = [(x0 + x1) / 2, (y0 + y1) / 2, Math.hypot(x1 - x0, y1 - y0) / 2];
    const [ux, uy] = [Math.cos(angle), Math.sin(angle)];
    pen.clip(trace, () => pen.stroke(this.ink, this.width * width, (c) => {
      for (let d = -reach; d < reach; d += gap) {
        const e = d + (this.rand() - 0.5) * gap * 0.5;
        c.moveTo(cx - uy * d - ux * reach, cy + ux * d - uy * reach);
        c.lineTo(cx - uy * e + ux * reach, cy + ux * e + uy * reach);
      }
    }));
  }
  shade(points: readonly Dot[], angle?: number, step?: number, smooth = false) {
    const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
    this.hatch((c) => {
      if (smooth) traceSmooth(c, points);
      else for (const point of points) c.lineTo(...point);
      c.closePath();
    }, [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], angle, step);
  }
  eye(x: number, y: number, r: number, look = 0.3) {
    this.ring(x, y, r, r);
    this.dot(x + r * look, y + r * 0.12, r * 0.45);
  }
  smile(x: number, y: number, r: number) {
    this.curve([[x - r, y], [x, y + r * 0.62], [x + r, y - r * 0.1]]);
  }
  cube(x: number, y: number, s: number, h = s) {
    const [dx, dy] = [s * 0.46, -s * 0.3];
    this.shape([[x, y], [x + s, y], [x + s, y - h], [x, y - h]]);
    this.shape([[x + s, y], [x + s + dx, y + dy], [x + s + dx, y + dy - h], [x + s, y - h]]);
    this.shade([[x + s, y], [x + s + dx, y + dy], [x + s + dx, y + dy - h], [x + s, y - h]], -1.1, 0.03);
    this.shape([[x, y - h], [x + s, y - h], [x + s + dx, y - h + dy], [x + dx, y - h + dy]]);
  }
  spiral(x: number, y: number, r: number, turns = 3) {
    this.pen.curve(this.ink, this.width, Array.from({ length: turns * 8 + 1 }, (_, i): Dot => this.shake(polar((r * (i + 1)) / (turns * 8), i * 0.785, x, y), 0.008)));
  }
}

type Doodle = (b: Biro) => void;

/** The great works of a long meeting, inside a circle with a radius of about a half */
const GREAT: Record<string, Doodle> = {
  cubes(b) {
    b.cube(-0.12, 0.02, 0.2, 0.44);
    b.cube(0.16, 0.1, 0.15, 0.28);
    b.cube(-0.38, 0.14, 0.2, 0.3);
    b.cube(-0.1, 0.24, 0.17, 0.2);
    b.cube(0.18, 0.36, 0.17, 0.32);
    b.cube(-0.32, 0.4, 0.15, 0.13);
    b.cube(-0.05, 0.42, 0.11, 0.09);
    for (const [x, y] of [[-0.33, -0.08], [-0.26, 0.0], [0.23, 0.12], [0.29, 0.22], [-0.07, -0.34], [0.0, -0.26], [-0.06, 0.12]]) b.shape([[x, y], [x + 0.05, y], [x + 0.05, y + 0.06], [x, y + 0.06]], b.other);
    b.line([0.02, -0.5], [0.03, -0.62]);
    b.with(b.other, (r) => r.shape([[0.03, -0.62], [0.16, -0.58], [0.03, -0.54]], r.ink));
  },
  spiral(b) {
    // It eats the agenda
    b.shape([[-0.5, -0.28], [-0.12, -0.36], [-0.04, 0.12], [-0.42, 0.2]]);
    for (const k of [0, 1, 2, 3]) b.curve([[-0.42 + k * 0.012, -0.2 + k * 0.09], [-0.34, -0.23 + k * 0.09], [-0.28, -0.2 + k * 0.09], [-0.2, -0.24 + k * 0.09]]);
    b.ring(0.14, 0.0, 0.33);
    b.spiral(0.14, 0, 0.32, 5);
    b.shape([[-0.24, -0.14], [0.02, -0.02], [-0.2, 0.14]]);
    for (const k of [0, 1, 2]) b.line([-0.2 + k * 0.07, -0.12 + k * 0.035], [-0.16 + k * 0.06, -0.04 + k * 0.012], [-0.13 + k * 0.05, -0.085 + k * 0.03]);
    b.eye(0.02, -0.3, 0.075, -0.4);
    b.eye(0.2, -0.33, 0.085, -0.4);
    for (const x of [0.06, 0.24]) b.line([x, 0.33], [x - 0.02, 0.46], [x - 0.1, 0.46]);
  },
  boss(b) {
    b.shape([[-0.34, 0.46], [-0.28, 0.2], [-0.06, 0.12], [0.12, 0.12], [0.3, 0.2], [0.36, 0.46]]);
    b.shade([[-0.34, 0.46], [-0.28, 0.2], [-0.06, 0.12], [-0.02, 0.46]], -0.9);
    b.shade([[0.36, 0.46], [0.3, 0.2], [0.12, 0.12], [0.06, 0.46]], -2.2);
    b.with(b.other, (r) => r.shape([[0.0, 0.14], [0.07, 0.14], [0.09, 0.36], [0.03, 0.44], [-0.02, 0.36]], r.ink));
    b.curve([[-0.2, -0.3], [0.02, -0.4], [0.2, -0.3], [0.21, -0.12], [0.18, 0.08], [0.02, 0.16], [-0.16, 0.08], [-0.21, -0.1]], true, b.paper);
    // The nose is as long as the meeting, straight as a stick and with a round tip
    b.shape([[0.14, -0.14], [0.56, -0.22], [0.57, -0.15], [0.15, -0.04]]);
    b.shade([[0.14, -0.09], [0.56, -0.18], [0.57, -0.15], [0.15, -0.04]], -1.2, 0.026);
    b.ring(0.6, -0.19, 0.055, 0.055, b.other);
    b.eye(-0.02, -0.18, 0.055);
    b.eye(0.12, -0.2, 0.05);
    b.curve([[-0.1, -0.27], [-0.03, -0.3], [0.03, -0.27]]);
    b.curve([[0.08, -0.29], [0.14, -0.31], [0.2, -0.27]]);
    b.smile(0.05, 0.04, 0.06);
    for (const x of [-0.14, -0.08, -0.02, 0.04]) b.curve([[x, -0.36], [x + 0.02, -0.47], [x + 0.08, -0.5]]);
    b.curve([[-0.2, -0.12], [-0.28, -0.14], [-0.28, -0.02], [-0.19, 0.0]]);
  },
  dragon(b) {
    // Smoke, wings, a long bent back with spikes
    b.with(b.other, (r) => {
      r.curve([[0.48, -0.34], [0.58, -0.42], [0.54, -0.5], [0.66, -0.48], [0.62, -0.38], [0.7, -0.32], [0.58, -0.3], [0.48, -0.27]], true, r.paper);
      r.curve([[0.51, -0.34], [0.58, -0.36], [0.62, -0.42]]);
    });
    b.shape([[-0.06, -0.06], [-0.2, -0.46], [-0.08, -0.36], [0.02, -0.5], [0.08, -0.34], [0.2, -0.4], [0.12, -0.04]]);
    b.shade([[-0.06, -0.06], [-0.2, -0.46], [-0.08, -0.36], [0.02, -0.02]], -1.9, 0.034);
    b.line([-0.08, -0.36], [0.0, -0.05], [0.08, -0.34]);
    const back: Dot[] = [[0.24, -0.34], [0.14, -0.18], [0.12, -0.04], [-0.04, -0.04], [-0.2, 0.02], [-0.32, 0.16], [-0.46, 0.18], [-0.52, 0.02], [-0.46, -0.1]];
    for (const [i, [x, y]] of back.slice(0, 7).entries()) {
      const [nx, ny] = back[i + 1];
      const a = Math.atan2(ny - y, nx - x) + Math.PI / 2;
      b.shape([[x, y], [(x + nx) / 2 + Math.cos(a) * 0.09, (y + ny) / 2 + Math.sin(a) * 0.09], [nx, ny]], b.other);
    }
    const body: Dot[] = [[0.24, -0.34], [0.16, -0.18], [0.14, -0.04], [-0.04, -0.03], [-0.2, 0.03], [-0.32, 0.17], [-0.46, 0.19], [-0.52, 0.02], [-0.4, 0.3], [-0.22, 0.3], [-0.1, 0.26], [0.12, 0.28], [0.28, 0.14], [0.34, -0.06], [0.36, -0.18]];
    b.curve(body, true, b.paper);
    b.shade([[-0.4, 0.3], [-0.22, 0.3], [-0.1, 0.26], [0.12, 0.28], [0.28, 0.14], [0.34, -0.06], [0.22, 0.02], [0.1, 0.14], [-0.2, 0.18]], -0.5, 0.032);
    if (b.fine) for (let i = 0; i < 9; i++) b.curve([[-0.24 + i * 0.045, 0.07 + (i % 2) * 0.05], [-0.22 + i * 0.045, 0.1 + (i % 2) * 0.05], [-0.2 + i * 0.045, 0.07 + (i % 2) * 0.05]]);
    for (const x of [-0.16, 0.14]) b.curve([[x - 0.05, 0.24], [x - 0.05, 0.42], [x + 0.1, 0.43], [x + 0.06, 0.36], [x + 0.06, 0.22]], false);
    b.curve([[0.2, -0.38], [0.3, -0.44], [0.48, -0.36], [0.54, -0.3], [0.48, -0.24], [0.34, -0.2], [0.22, -0.24]], true, b.paper);
    b.curve([[0.24, -0.42], [0.18, -0.54], [0.12, -0.54]]);
    b.curve([[0.3, -0.43], [0.27, -0.54], [0.22, -0.58]]);
    b.eye(0.32, -0.38, 0.05);
    b.line([0.53, -0.28], [0.4, -0.27], [0.34, -0.29]);
    b.dot(0.48, -0.34, 0.012);
  },
  eyes(b) {
    for (const [x, y, r, look] of [[-0.24, -0.16, 0.19, 0.4], [0.2, -0.2, 0.15, -0.4], [0.02, 0.18, 0.2, 0.1], [-0.36, 0.2, 0.1, 0.4], [0.36, 0.1, 0.12, -0.4], [0.0, -0.4, 0.09, 0], [0.3, 0.36, 0.08, -0.2], [-0.24, 0.4, 0.07, 0.3]] as const) {
      const lid: Dot[] = [[x - r * 1.3, y], [x - r * 0.4, y - r * 0.85], [x + r * 0.5, y - r * 0.8], [x + r * 1.3, y], [x + r * 0.4, y + r * 0.8], [x - r * 0.5, y + r * 0.8]];
      b.curve(lid, true, b.paper);
      b.ring(x + look * r * 0.7, y, r * 0.6, r * 0.6, b.other);
      b.dot(x + look * r * 0.7, y, r * 0.3);
      for (const k of [-0.8, -0.3, 0.2, 0.7]) b.line([x + k * r, y - r * (1.0 - Math.abs(k) * 0.35)], [x + k * r * 1.35, y - r * 1.35]);
    }
  },
  cat(b) {
    b.curve([[-0.44, 0.34], [-0.4, 0.02], [-0.14, -0.12], [0.16, -0.08], [0.36, 0.1], [0.42, 0.34], [0, 0.4]], true, b.paper);
    for (let i = 0; i < 5; i++) b.shade([[-0.3 + i * 0.13, -0.1], [-0.24 + i * 0.13, -0.12], [-0.2 + i * 0.14, 0.12], [-0.26 + i * 0.14, 0.14]], 0.2, 0.024);
    b.curve([[0.4, 0.28], [0.56, 0.32], [0.5, 0.42], [0.1, 0.42], [-0.02, 0.36], [0.1, 0.34], [0.38, 0.35]], true, b.paper);
    b.shape([[-0.44, 0.02], [-0.46, -0.2], [-0.32, -0.08], [-0.2, -0.08], [-0.06, -0.18], [-0.08, 0.06]]);
    b.curve([[-0.44, 0.0], [-0.26, -0.09], [-0.08, 0.0], [-0.04, 0.16], [-0.14, 0.28], [-0.38, 0.28], [-0.48, 0.16]], true, b.paper);
    for (const x of [-0.36, -0.16]) b.curve([[x - 0.045, 0.1], [x, 0.135], [x + 0.045, 0.1]]);
    b.with(b.other, (r) => r.shape([[-0.29, 0.16], [-0.23, 0.16], [-0.26, 0.2]], r.ink));
    for (const s of [-1, 1]) for (const k of [0, 1]) b.line([-0.26 + s * 0.08, 0.19 + k * 0.03], [-0.26 + s * 0.27, 0.16 + k * 0.07]);
    for (const k of [0, 1, 2]) b.ring(-0.02 + k * 0.1, -0.24 - k * 0.09, 0.03 + k * 0.014);
  },
  castle(b) {
    b.shape([[-0.24, 0.2], [-0.24, -0.16], [0.24, -0.16], [0.24, 0.2]]);
    for (const [x, h] of [[-0.3, 0.42], [0.18, 0.5], [-0.07, 0.64]] as const) {
      b.shape([[x, 0.2], [x, 0.2 - h], [x + 0.14, 0.2 - h], [x + 0.14, 0.2]]);
      b.shade([[x + 0.08, 0.2], [x + 0.08, 0.2 - h], [x + 0.14, 0.2 - h], [x + 0.14, 0.2]], -1, 0.03);
      b.shape([[x - 0.04, 0.2 - h], [x + 0.07, -0.02 - h], [x + 0.18, 0.2 - h]], b.other);
      b.dot(x + 0.05, 0.28 - h, 0.02, 0.034);
    }
    b.curve([[-0.06, 0.2], [-0.06, 0.06], [0.0, 0.0], [0.06, 0.06], [0.06, 0.2]], false);
    b.shade([[-0.06, 0.2], [-0.06, 0.06], [0.0, 0.0], [0.06, 0.06], [0.06, 0.2]], 0.7, 0.02);
    b.curve([[-0.46, 0.26], [-0.36, 0.14], [-0.22, 0.2], [-0.08, 0.14], [0.08, 0.2], [0.24, 0.13], [0.36, 0.2], [0.48, 0.26], [0.4, 0.4], [0.2, 0.36], [0.02, 0.44], [-0.18, 0.36], [-0.4, 0.4]], true, b.paper);
  },
  rocket(b) {
    b.at(0, 0, 1, (r) => {
      r.with(r.other, (f) => {
        f.curve([[-0.1, 0.26], [-0.14, 0.4], [-0.04, 0.36], [0, 0.52], [0.05, 0.36], [0.14, 0.4], [0.1, 0.26]], true, f.paper);
        f.line([0, 0.3], [0, 0.4]);
      });
      r.shape([[-0.12, 0.05], [-0.28, 0.26], [-0.26, 0.34], [-0.1, 0.25]], r.other);
      r.shape([[0.12, 0.05], [0.28, 0.26], [0.26, 0.34], [0.1, 0.25]], r.other);
      const hull: Dot[] = [[0, -0.52], [0.13, -0.28], [0.15, 0.02], [0.1, 0.27], [-0.1, 0.27], [-0.15, 0.02], [-0.13, -0.28]];
      r.curve(hull, true, r.paper);
      r.shade([[0, -0.52], [0.13, -0.28], [0.15, 0.02], [0.1, 0.27], [0.03, 0.27], [0.06, 0]], -0.8, 0.028);
      r.ring(-0.02, -0.12, 0.08);
      r.eye(-0.04, -0.13, 0.026);
      r.eye(0.02, -0.13, 0.026);
      r.curve([[-0.13, -0.28], [0, -0.24], [0.13, -0.28]]);
      r.curve([[-0.14, 0.1], [0, 0.14], [0.14, 0.1]]);
    }, 0.5);
  },
  octopus(b) {
    for (let i = 0; i < 7; i++) {
      const x = -0.3 + i * 0.1;
      const s = i % 2 ? 1 : -1;
      b.curve([[x * 0.7, 0.05], [x * 1.1 + s * 0.05, 0.22], [x * 1.4 - s * 0.03, 0.34], [x * 1.5 + s * 0.05, 0.44], [x * 1.5 + s * 0.1, 0.36]]);
      b.curve([[x * 0.7 + 0.055, 0.05], [x * 1.1 + 0.05 + s * 0.05, 0.2], [x * 1.4 + 0.035 - s * 0.03, 0.34], [x * 1.5 + s * 0.05, 0.44]]);
    }
    b.curve([[-0.26, 0.06], [-0.34, -0.2], [-0.18, -0.44], [0.1, -0.46], [0.32, -0.26], [0.28, 0.06], [0, 0.14]], true, b.paper);
    b.shade([[0.1, -0.46], [0.32, -0.26], [0.28, 0.06], [0.1, 0.12], [0.2, -0.18]], -0.8, 0.032);
    b.eye(-0.11, -0.12, 0.075);
    b.eye(0.08, -0.12, 0.075);
    b.smile(-0.01, 0.01, 0.06);
    b.with(b.other, (r) => {
      r.shape([[-0.22, -0.42], [0.14, -0.5], [0.12, -0.42], [-0.18, -0.34]], r.ink);
      r.shape([[-0.12, -0.42], [-0.12, -0.62], [0.06, -0.66], [0.08, -0.46]], r.ink);
    });
  },
  snail(b) {
    b.curve([[-0.5, 0.34], [-0.2, 0.26], [0.12, 0.26], [0.28, 0.12], [0.3, -0.08], [0.42, -0.1], [0.46, 0.06], [0.4, 0.28], [0.24, 0.4], [-0.2, 0.42]], true, b.paper);
    b.ring(-0.08, 0.0, 0.3, 0.3);
    b.spiral(-0.08, 0.0, 0.29, 4);
    b.line([0.34, -0.08], [0.3, -0.28]);
    b.line([0.41, -0.08], [0.46, -0.26]);
    b.eye(0.3, -0.31, 0.045);
    b.eye(0.47, -0.29, 0.045);
    b.smile(0.38, 0.06, 0.04);
    // Somebody lives on top
    b.shape([[-0.2, -0.28], [-0.2, -0.44], [0.04, -0.44], [0.04, -0.28]]);
    b.shape([[-0.25, -0.44], [-0.08, -0.6], [0.09, -0.44]], b.other);
    b.dot(-0.08, -0.35, 0.025, 0.04);
  },
  fish(b) {
    b.shape([[0.24, 0.0], [0.5, -0.22], [0.44, 0.02], [0.5, 0.24]]);
    b.shade([[0.24, 0.0], [0.5, -0.22], [0.44, 0.02], [0.5, 0.24]], 0.1, 0.034);
    b.curve([[-0.16, -0.24], [0.02, -0.42], [0.16, -0.32], [0.14, -0.18]], true, b.other);
    const body: Dot[] = [[-0.5, 0.02], [-0.34, -0.2], [-0.04, -0.27], [0.18, -0.14], [0.3, 0.0], [0.18, 0.16], [-0.04, 0.27], [-0.34, 0.2]];
    b.curve(body, true, b.paper);
    if (b.fine) for (let row = 0; row < 5; row++) for (let i = 0; i < 4 - Math.abs(row - 2) * 0.6; i++) b.curve([[-0.1 + i * 0.1 + (row % 2) * 0.04, -0.2 + row * 0.08], [-0.05 + i * 0.1 + (row % 2) * 0.04, -0.16 + row * 0.08], [-0.1 + i * 0.1 + (row % 2) * 0.04, -0.12 + row * 0.08]]);
    b.curve([[-0.18, -0.24], [-0.12, 0], [-0.18, 0.24]]);
    b.eye(-0.32, -0.05, 0.07, -0.3);
    b.line([-0.49, 0.05], [-0.36, 0.1]);
    for (const [x, y, r] of [[-0.52, -0.2, 0.04], [-0.44, -0.34, 0.055], [-0.55, -0.42, 0.03]]) b.ring(x, y, r);
  },
  cactus(b) {
    b.curve([[-0.12, 0.2], [-0.14, -0.3], [0, -0.48], [0.14, -0.3], [0.12, 0.2]], true, b.paper);
    b.shade([[0.04, 0.2], [0.05, -0.42], [0.14, -0.3], [0.12, 0.2]], -0.9, 0.03);
    b.curve([[-0.13, 0.04], [-0.32, 0.02], [-0.36, -0.2], [-0.27, -0.24], [-0.24, -0.08], [-0.13, -0.08]], true, b.paper);
    b.curve([[0.13, -0.04], [0.3, -0.06], [0.34, -0.3], [0.25, -0.34], [0.22, -0.17], [0.13, -0.16]], true, b.paper);
    for (const [x, y] of [[-0.06, -0.3], [0.0, -0.18], [-0.07, 0.08], [0.0, 0.13], [-0.31, -0.12], [0.29, -0.2]]) for (const a of [0.6, 1.57, 2.5]) b.line([x, y], polar(0.04, -a, x, y));
    b.with(b.other, (r) => {
      for (let k = 0; k < 5; k++) r.ring(...polar(0.055, k * 1.26, 0.0, -0.52), 0.035);
    });
    for (const x of [-0.055, 0.045]) b.dot(x, -0.07, 0.018, 0.026);
    b.smile(-0.005, -0.02, 0.045);
    b.shape([[-0.22, 0.18], [0.22, 0.18], [0.17, 0.46], [-0.17, 0.46]]);
    b.line([-0.2, 0.26], [-0.12, 0.36], [-0.04, 0.26], [0.04, 0.36], [0.12, 0.26], [0.2, 0.34]);
  },
  ship(b) {
    b.line([0, 0.12], [0.02, -0.52]);
    b.shape([[0.04, -0.46], [0.36, 0.04], [0.05, 0.06]]);
    b.shape([[-0.02, -0.4], [-0.32, 0.04], [-0.01, 0.06]]);
    for (const k of [0, 1, 2]) b.shade([[0.05, -0.36 + k * 0.15], [0.12 + k * 0.09, -0.32 + k * 0.14], [0.16 + k * 0.09, -0.26 + k * 0.14], [0.05, -0.29 + k * 0.15]], 0.3, 0.02);
    b.shape([[-0.44, 0.1], [0.46, 0.1], [0.32, 0.32], [-0.3, 0.32]]);
    b.shade([[-0.42, 0.14], [0.44, 0.14], [0.32, 0.32], [-0.3, 0.32]], 0.02, 0.04);
    for (const x of [-0.2, 0, 0.2]) b.ring(x, 0.2, 0.04);
    b.with(b.other, (r) => {
      r.shape([[0.02, -0.52], [0.2, -0.47], [0.02, -0.42]], r.ink);
      for (const y of [0.34, 0.42]) r.curve(Array.from({ length: 11 }, (_, i): Dot => [-0.5 + i * 0.1, y + (i % 2 ? 0.035 : -0.02)]));
    });
  },
  ghost(b) {
    b.curve([[-0.26, 0.4], [-0.28, -0.1], [-0.16, -0.4], [0.08, -0.44], [0.24, -0.2], [0.28, 0.4], [0.18, 0.3], [0.08, 0.42], [-0.02, 0.3], [-0.12, 0.42]], true, b.paper);
    b.shade([[0.08, -0.44], [0.24, -0.2], [0.28, 0.4], [0.18, 0.3], [0.14, -0.1]], -0.9, 0.032);
    b.dot(-0.1, -0.18, 0.035, 0.055);
    b.dot(0.06, -0.19, 0.035, 0.055);
    b.ring(-0.02, -0.04, 0.045, 0.06, b.other);
    b.curve([[-0.26, 0.02], [-0.42, -0.08], [-0.44, 0.02], [-0.27, 0.14]]);
    b.shape([[0.26, 0.08], [0.46, 0.0], [0.5, 0.18], [0.3, 0.26]]);
    b.curve([[0.3, 0.14], [0.36, 0.1], [0.44, 0.09]]);
    b.curve([[0.32, 0.19], [0.4, 0.17], [0.45, 0.13]]);
  },
  triangle(b) {
    // It cannot be built
    const at = (k: number, r: number, turn = 0): Dot => polar(r, -Math.PI / 2 + (k * TAU) / 3 + turn, 0, 0.08);
    for (const k of [0, 1, 2]) {
      const bar: Dot[] = [at(k, 0.52, 0.13), at(k + 1, 0.52, -0.13), at(k + 1, 0.52, 0.13), at(k, 0.19), at(k + 2, 0.19), at(k, 0.33, -0.02)];
      b.shape([bar[0], bar[1], at(k + 1, 0.35), at(k + 1, 0.17), at(k, 0.17)]);
      b.shade([bar[0], bar[1], at(k + 1, 0.35), at(k + 1, 0.17), at(k, 0.17)], k * 1.05, 0.034 + k * 0.016);
      b.line(at(k, 0.34), at(k + 1, 0.35));
    }
    b.ring(0.02, 0.07, 0.05, 0.05, b.other);
  },
  coffee(b) {
    b.ring(-0.04, 0.38, 0.4, 0.08);
    b.curve([[0.22, 0.02], [0.44, 0.0], [0.42, 0.22], [0.18, 0.24]]);
    b.curve([[0.22, 0.07], [0.36, 0.06], [0.35, 0.17], [0.19, 0.19]]);
    b.curve([[-0.36, -0.1], [-0.32, 0.22], [-0.18, 0.38], [0.1, 0.38], [0.22, 0.22], [0.27, -0.1]], false);
    b.shape([[-0.35, -0.08], [-0.31, 0.22], [-0.18, 0.37], [0.1, 0.37], [0.22, 0.22], [0.26, -0.08]]);
    b.shade([[0.06, -0.08], [0.02, 0.37], [0.1, 0.37], [0.22, 0.22], [0.26, -0.08]], -0.9, 0.032);
    b.ring(-0.05, -0.1, 0.31, 0.09);
    b.with(b.other, (r) => {
      r.hatch((c) => c.ellipse(-0.05, -0.09, 0.27, 0.065, 0, 0, TAU), [-0.32, -0.16, 0.22, -0.02], 0.1, 0.022, 1);
    });
    // Somebody swims
    b.ring(-0.06, -0.18, 0.055);
    b.dot(-0.08, -0.18, 0.009);
    b.dot(-0.045, -0.18, 0.009);
    b.curve([[-0.02, -0.11], [0.04, -0.22], [0.1, -0.13]]);
    for (const x of [-0.24, 0.16]) b.curve([[x, -0.24], [x + 0.05, -0.32], [x - 0.03, -0.4], [x + 0.03, -0.5]]);
  },
  clock(b) {
    b.ring(0, 0, 0.4);
    b.ring(0, 0, 0.34);
    for (let k = 0; k < 12; k++) b.line(polar(0.32, k * 0.5236), polar(k % 3 ? 0.29 : 0.25, k * 0.5236));
    b.with(b.other, (r) => {
      r.curve([[0, 0], [0.04, 0.1], [-0.03, 0.17], [0.03, 0.24]]);
      r.curve([[0, 0], [-0.1, -0.04], [-0.17, 0.03], [-0.23, 0.0]]);
    });
    for (const s of [-1, 1]) {
      b.curve([[s * 0.11 - 0.055, -0.13], [s * 0.11, -0.09], [s * 0.11 + 0.055, -0.13]]);
      b.ring(s * 0.26, -0.4, 0.1, 0.08);
      b.line([s * 0.22, 0.35], [s * 0.3, 0.48]);
    }
    b.ring(0.09, 0.09, 0.035, 0.045);
  },
  elephant(b) {
    b.curve([[-0.44, 0.0], [-0.34, -0.26], [0, -0.3], [0.2, -0.2], [0.2, 0.14], [0.16, 0.4], [0.04, 0.4], [0.02, 0.2], [-0.2, 0.2], [-0.22, 0.4], [-0.36, 0.4], [-0.38, 0.18]], true, b.paper);
    b.curve([[0.06, -0.24], [0.26, -0.38], [0.44, -0.24], [0.46, 0.0], [0.5, 0.2], [0.58, 0.18], [0.58, 0.28], [0.46, 0.32], [0.36, 0.2], [0.32, 0.06], [0.14, 0.04]], true, b.paper);
    b.curve([[0.16, -0.26], [0.0, -0.3], [-0.08, -0.08], [0.06, 0.1], [0.18, 0.0]], true, b.other);
    b.dot(0.32, -0.16, 0.024);
    b.curve([[-0.44, 0.0], [-0.52, 0.1], [-0.5, 0.2]]);
    b.shape([[-0.34, -0.26], [-0.06, -0.31], [-0.04, -0.06], [-0.32, -0.02]]);
    b.line([-0.33, -0.2], [-0.27, -0.12], [-0.21, -0.22], [-0.15, -0.13], [-0.09, -0.23], [-0.05, -0.15]);
    for (const [x, y] of [[-0.3, -0.42], [-0.14, -0.44]]) {
      b.ring(x + 0.04, y, 0.05);
      b.line([x + 0.04, y + 0.05], [x + 0.05, y + 0.14]);
      b.line([x, y + 0.07], [x + 0.1, y + 0.09]);
    }
  },
  robot(b) {
    b.shape([[-0.22, -0.02], [0.22, -0.02], [0.2, 0.32], [-0.2, 0.32]]);
    b.shade([[0.08, -0.02], [0.22, -0.02], [0.2, 0.32], [0.08, 0.32]], -0.9, 0.032);
    b.shape([[-0.17, -0.38], [0.17, -0.38], [0.17, -0.08], [-0.17, -0.08]]);
    b.eye(-0.07, -0.25, 0.055);
    b.eye(0.08, -0.25, 0.055);
    b.shape([[-0.1, -0.16], [0.1, -0.16], [0.1, -0.12], [-0.1, -0.12]], b.other);
    b.line([0, -0.38], [0.02, -0.5]);
    b.ring(0.02, -0.53, 0.035, 0.035, b.other);
    for (const s of [-1, 1]) {
      b.curve([[s * 0.22, 0.04], [s * 0.36, 0.1], [s * 0.4, -0.04], [s * 0.42, -0.14]]);
      b.curve([[s * 0.48, -0.22], [s * 0.46, -0.13], [s * 0.38, -0.13], [s * 0.35, -0.22]]);
      b.line([s * 0.1, 0.32], [s * 0.1, 0.44], [s * 0.2, 0.45]);
    }
    b.ring(-0.08, 0.08, 0.035);
    b.with(b.other, (r) => r.shape([[-0.14, 0.18], [0.02, 0.18], [0.02, 0.26], [-0.14, 0.26]], r.paper));
  },
  balloon(b) {
    b.line([-0.14, 0.16], [-0.08, 0.34]);
    b.line([0.14, 0.16], [0.08, 0.34]);
    b.curve([[0, -0.52], [0.24, -0.42], [0.33, -0.16], [0.16, 0.14], [0, 0.2], [-0.16, 0.14], [-0.33, -0.16], [-0.24, -0.42]], true, b.paper);
    b.curve([[0, -0.52], [0.12, -0.2], [0.04, 0.2]]);
    b.curve([[0, -0.52], [-0.12, -0.2], [-0.04, 0.2]]);
    b.shade([[0, -0.52], [0.1, -0.2], [0.04, 0.18], [-0.04, 0.18], [-0.1, -0.2]], 0, 0.028);
    b.shade([[0.05, -0.5], [0.24, -0.42], [0.33, -0.16], [0.16, 0.14], [0.13, -0.2]], -0.9, 0.034);
    b.shape([[-0.1, 0.33], [0.1, 0.33], [0.08, 0.48], [-0.08, 0.48]], b.other);
    b.ring(0.0, 0.27, 0.04);
  },
  mushroom(b) {
    b.curve([[-0.13, 0.0], [-0.12, 0.3], [-0.18, 0.44], [0.18, 0.44], [0.12, 0.3], [0.13, 0.0]], true, b.paper);
    b.curve([[-0.46, 0.02], [-0.38, -0.26], [-0.1, -0.44], [0.2, -0.4], [0.42, -0.18], [0.46, 0.04], [0.2, 0.0], [0, 0.06], [-0.22, 0.0]], true, b.other);
    for (const [x, y, r] of [[-0.24, -0.16, 0.08], [0.02, -0.3, 0.07], [0.1, -0.1, 0.06], [0.3, -0.14, 0.07]]) b.ring(x, y, r);
    b.shape([[-0.05, 0.44], [-0.05, 0.24], [0.05, 0.24], [0.05, 0.44]]);
    b.shade([[-0.05, 0.44], [-0.05, 0.24], [0.05, 0.24], [0.05, 0.44]], 1, 0.022);
    b.ring(0.0, 0.14, 0.04);
    for (const x of [-0.4, -0.3, 0.28, 0.38]) b.line([x, 0.44], [x + 0.03, 0.3]);
  },
  telephone(b) {
    b.curve([[-0.3, 0.36], [-0.24, 0.08], [-0.1, -0.06], [0.1, -0.06], [0.24, 0.08], [0.3, 0.36]], true, b.other);
    b.ring(0, 0.16, 0.13);
    for (let k = 0; k < 8; k++) b.ring(...polar(0.088, k * 0.785, 0, 0.16), 0.018);
    b.curve([[-0.44, -0.04], [-0.46, -0.2], [-0.2, -0.32], [0.2, -0.32], [0.46, -0.2], [0.44, -0.04], [0.28, -0.04], [0.22, -0.18], [-0.22, -0.18], [-0.28, -0.04]], true, b.paper);
    b.shade([[-0.2, -0.32], [0.2, -0.32], [0.22, -0.18], [-0.22, -0.18]], -0.9, 0.028);
    b.pen.curve(b.ink, b.width, Array.from({ length: 40 }, (_, i): Dot => [0.3 + i * 0.006 + Math.cos(i * 0.9) * 0.035, 0.3 + i * 0.004 + Math.sin(i * 0.9) * 0.045]));
  },
  umbrella(b) {
    b.curve([[0, -0.2], [0.01, 0.28], [0.08, 0.36], [0.15, 0.28]]);
    b.curve([[-0.44, -0.08], [-0.34, -0.34], [0, -0.48], [0.34, -0.34], [0.44, -0.08], [0.3, -0.14], [0.15, -0.08], [0, -0.14], [-0.15, -0.08], [-0.3, -0.14]], true, b.paper);
    b.shade([[0, -0.48], [-0.15, -0.08], [0, -0.14], [0.15, -0.08]], 0, 0.03);
    b.shade([[0.04, -0.47], [0.34, -0.34], [0.44, -0.08], [0.3, -0.14]], -0.9, 0.03);
    b.with(b.other, (r) => {
      for (const [x, y] of [[-0.38, 0.08], [-0.24, 0.2], [0.28, 0.06], [0.4, 0.2], [-0.4, 0.32], [0.3, 0.38], [-0.14, 0.06]]) r.curve([[x, y - 0.07], [x + 0.03, y], [x, y + 0.03], [x - 0.03, y]], true, r.ink);
    });
    b.ring(-0.12, 0.2, 0.06);
    b.line([-0.12, 0.26], [-0.12, 0.4]);
    b.line([-0.18, 0.5], [-0.12, 0.4], [-0.06, 0.5]);
    b.line([-0.2, 0.36], [-0.12, 0.3], [0.0, 0.26]);
  },
};

/** What the pen does on its own, radius about a quarter */
const LITTLE: Record<string, Doodle> = {
  cube: (b) => b.cube(-0.13, 0.12, 0.2, 0.2),
  stairs(b) {
    const steps: Dot[] = [];
    for (let i = 0; i < 5; i++) steps.push([-0.22 + i * 0.09, 0.2 - i * 0.09], [-0.22 + i * 0.09, 0.11 - i * 0.09]);
    b.shape([...steps, [0.23, -0.25], [0.23, 0.2]]);
    b.shade([...steps, [0.23, -0.25], [0.23, 0.2]], -0.7, 0.05);
  },
  whirl: (b) => b.spiral(0, 0, 0.2, 4),
  star(b) {
    b.shape(Array.from({ length: 10 }, (_, k) => polar(k % 2 ? 0.1 : 0.23, -Math.PI / 2 + (k * TAU) / 10)));
  },
  heart(b) {
    b.curve([[0, 0.2], [-0.2, 0], [-0.16, -0.17], [-0.02, -0.1], [0.12, -0.18], [0.2, -0.02]], true, b.other);
  },
  flower(b) {
    b.curve([[0, 0.02], [0.03, 0.18], [0, 0.28]]);
    for (let k = 0; k < 6; k++) b.ring(...polar(0.1, k * 1.047, 0, -0.06), 0.06);
    b.ring(0, -0.06, 0.05, 0.05, b.other);
  },
  bolt: (b) => b.shape([[0.04, -0.25], [-0.13, 0.03], [-0.01, 0.03], [-0.06, 0.25], [0.14, -0.05], [0.02, -0.05]], b.other),
  moon(b) {
    const moon: Dot[] = [[0.06, -0.22], [-0.14, -0.14], [-0.18, 0.06], [-0.04, 0.22], [0.14, 0.2], [0.0, 0.06], [-0.02, -0.1]];
    b.curve(moon, true, b.paper);
    b.shade(moon, -0.6, 0.04, true);
    for (const [x, y] of [[0.14, -0.1], [0.2, 0.06]]) b.ring(x, y, 0.02);
  },
  eye(b) {
    b.curve([[-0.24, 0], [-0.08, -0.15], [0.1, -0.14], [0.24, 0], [0.08, 0.14], [-0.1, 0.14]], true, b.paper);
    b.ring(0.02, 0, 0.09, 0.09, b.other);
    b.dot(0.02, 0, 0.045);
    for (const k of [-0.14, -0.04, 0.08, 0.18]) b.line([k, -0.14 + Math.abs(k) * 0.3], [k * 1.4, -0.24 + Math.abs(k) * 0.3]);
  },
  plane(b) {
    b.shape([[-0.25, -0.02], [0.26, -0.18], [-0.02, 0.1]]);
    b.shape([[0.26, -0.18], [-0.02, 0.1], [0.08, 0.2]]);
    b.shade([[0.26, -0.18], [-0.02, 0.1], [0.08, 0.2]], -1.2, 0.03);
    b.curve([[-0.1, 0.12], [-0.2, 0.2], [-0.12, 0.26], [-0.26, 0.28]]);
  },
  checks(b) {
    b.shape([[-0.2, -0.2], [0.2, -0.2], [0.2, 0.2], [-0.2, 0.2]]);
    for (let i = 0; i < 16; i++) if ((i + Math.floor(i / 4)) % 2) {
      const [x, y] = [-0.2 + (i % 4) * 0.1, -0.2 + Math.floor(i / 4) * 0.1];
      b.pen.facet(b.ink, [x, y], [x + 0.1, y], [x + 0.1, y + 0.1], [x, y + 0.1]);
    }
  },
  cloud(b) {
    b.curve([[-0.24, 0.06], [-0.18, -0.08], [-0.06, -0.06], [0.02, -0.18], [0.14, -0.1], [0.24, 0.0], [0.18, 0.1], [0, 0.08], [-0.16, 0.12]], true, b.paper);
    b.with(b.other, (r) => {
      for (const x of [-0.12, 0, 0.12]) r.line([x + 0.02, 0.15], [x - 0.02, 0.25]);
    });
  },
  sun(b) {
    for (let k = 0; k < 10; k++) b.line(polar(0.15, k * 0.628), polar(k % 2 ? 0.21 : 0.26, k * 0.628));
    b.ring(0, 0, 0.12, 0.12, b.other);
    b.dot(-0.04, -0.02, 0.014);
    b.dot(0.04, -0.02, 0.014);
    b.smile(0, 0.03, 0.04);
  },
  bird(b) {
    b.curve([[-0.22, 0.0], [-0.06, -0.12], [0.06, -0.14], [0.14, -0.2], [0.22, -0.12], [0.16, 0.0], [0.04, 0.12], [-0.1, 0.1]], true, b.paper);
    b.shade([[-0.12, -0.02], [0.06, -0.06], [0.0, 0.08]], 0.4, 0.024);
    b.shape([[0.22, -0.14], [0.3, -0.1], [0.21, -0.08]], b.other);
    b.dot(0.15, -0.12, 0.016);
    for (const x of [-0.02, 0.05]) b.line([x, 0.12], [x, 0.24], [x + 0.05, 0.24]);
  },
  man(b) {
    b.ring(0, -0.16, 0.075);
    b.line([0, -0.08], [0.01, 0.08], [-0.08, 0.25]);
    b.line([0.01, 0.08], [0.1, 0.24]);
    b.line([-0.16, -0.12], [0, 0.0], [0.16, -0.1]);
  },
  bulb(b) {
    b.curve([[-0.06, 0.1], [-0.15, -0.04], [-0.1, -0.2], [0.1, -0.2], [0.15, -0.04], [0.06, 0.1]], true, b.other);
    for (const y of [0.13, 0.18, 0.22]) b.line([-0.06, y], [0.06, y]);
    b.curve([[-0.04, 0.08], [-0.05, -0.06], [0, 0.0], [0.05, -0.06], [0.04, 0.08]]);
  },
  key(b) {
    b.ring(-0.13, -0.04, 0.1);
    b.ring(-0.13, -0.04, 0.045);
    b.line([-0.03, -0.03], [0.25, 0.02], [0.24, 0.12]);
    b.line([0.17, 0.01], [0.16, 0.1]);
  },
  worm(b) {
    b.pen.limb(b.ink, [[-0.22, 0.12], [-0.1, -0.06], [0.02, 0.1], [0.14, -0.08]], [0.045, 0.055, 0.055, 0.06], 0);
    b.pen.limb(b.paper, [[-0.22, 0.12], [-0.1, -0.06], [0.02, 0.1], [0.14, -0.08]], [0.03, 0.04, 0.04, 0.045], 0);
    b.dot(0.13, -0.1, 0.012);
    b.dot(0.17, -0.09, 0.012);
    b.ring(0.15, -0.18, 0.04, 0.03, b.other);
  },
  diamond(b) {
    b.shape([[-0.22, -0.06], [-0.12, -0.18], [0.12, -0.18], [0.22, -0.06], [0, 0.22]]);
    b.line([-0.22, -0.06], [0.22, -0.06]);
    b.line([-0.12, -0.18], [-0.07, -0.06], [0, 0.22], [0.07, -0.06], [0.12, -0.18]);
    b.shade([[0.07, -0.06], [0.22, -0.06], [0, 0.22]], -1, 0.028);
  },
  mouse(b) {
    b.curve([[-0.16, 0.12], [-0.12, -0.04], [0.04, -0.08], [0.2, 0.06], [0.16, 0.12]], true, b.paper);
    b.ring(0.04, -0.1, 0.06, 0.06, b.other);
    b.dot(0.12, 0.02, 0.014);
    b.dot(0.2, 0.07, 0.016);
    b.curve([[-0.16, 0.1], [-0.26, 0.06], [-0.24, -0.06], [-0.18, -0.1]]);
  },
};
const PLAIN = ['cubes', 'triangle', 'eyes', 'cactus', 'clock'];
const WILD = ['dragon', 'boss', 'spiral', 'octopus', 'castle', 'coffee', 'snail', 'rocket', 'elephant', 'telephone', 'cat', 'robot', 'fish', 'ghost', 'balloon', 'ship', 'mushroom', 'umbrella'];
const SMALL = Object.keys(LITTLE);
const ACROSS = 1.24;
const DOWN = 1.14;

// scheme-mode: semantic — bg is the paper, the palette gives the ink of two pens
export const ballpointBoredomDoodles: PatternGenerator = {
  name: 'ballpoint-boredom-doodles',
  displayName: 'Ballpoint Boredom Doodles',
  description:
    'A long meeting, drawn with a ballpoint pen on squared paper: cubes grow into a city, a spiral eats the agenda, a man with a very long nose is the boss, eyes look on from everywhere, a dragon has the best place, and a phone cord winds through it like a river.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const doodleSize = getParam(options, paramDefs, 'doodleSize');
    const density = getParam(options, paramDefs, 'density');
    const boredom = getParam(options, paramDefs, 'boredom');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.35, 118);
    const seed = rolls(forkRand(rand), 9);
    const placeAt = forkPlaces(rand);
    const shakeAt = forkPlaces(rand);
    const smallAt = forkPlaces(rand);
    const linkAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(seed[0] - 0.5) * ACROSS, (seed[1] - 0.5) * DOWN];
    const paper = lerpColor(bg, night ? ink : pale, 0.3);
    const blue = single ? (night ? pale : ink) : near(look, 222, night ? 0.78 : 0.24);
    const red = single ? lerpColor(ink, pale, night ? 0.62 : 0.5) : distinct(blue, [near(look, 6, night ? 0.66 : 0.5), near(look, 40, night ? 0.7 : 0.55), lerpColor(ink, pale, 0.5)], 70);
    pen.flat(paper, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);

    // ── Squared paper
    const square = 0.1;
    const grid = lerpColor(paper, single ? blue : near(look, 200, 0.55), night ? 0.2 : 0.24);
    if (square * unit > 5) pen.stroke(grid, 0.005, (c) => {
      for (let i = Math.floor(-halfX / square); i * square < halfX; i++) {
        c.moveTo(i * square, -halfY);
        c.lineTo(i * square, halfY);
      }
      for (let j = Math.floor(-halfY / square); j * square < halfY; j++) {
        c.moveTo(-halfX, j * square);
        c.lineTo(halfX, j * square);
      }
    });

    const wildShift = Math.floor(seed[2] * WILD.length);
    const plainShift = Math.floor(seed[3] * PLAIN.length);
    const smallShift = Math.floor(seed[4] * SMALL.length);
    const [order, stride] = [pick([1, 5, 7, 11, 13], seed[5]), pick([3, 4, 8, 10], seed[6])];
    const cord = Math.floor(seed[7] * 3);
    const rows = [Math.floor((-halfY - offY) / DOWN) - 1, Math.ceil((halfY - offY) / DOWN) + 1] as const;
    const cell = (row: number, col: number): Dot => {
      const own = rolls(placeAt(row, col), 2);
      return [offX + (wrap(row, 2) * 0.5 + col) * ACROSS + (own[0] - 0.5) * 0.12, offY + row * DOWN + (own[1] - 0.5) * 0.1];
    };
    const cols = (row: number) => [Math.floor((-halfX - offX) / ACROSS - wrap(row, 2) * 0.5) - 1, Math.ceil((halfX - offX) / ACROSS - wrap(row, 2) * 0.5) + 1] as const;
    const seen = (x: number, y: number, r: number) => Math.abs(x) - r < halfX && Math.abs(y) - r < halfY;

    // ── What joins the doodles: vines, footprints, ladders, loops
    for (let row = rows[0]; row <= rows[1]; row++) for (let col = cols(row)[0]; col <= cols(row)[1]; col++) {
      const own = rolls(linkAt(row, col), 4);
      if (own[0] > density * 1.05) continue;
      const a = cell(row, col);
      const odd = wrap(row, 2);
      const b = own[1] < 0.5 ? cell(row + 1, col + odd) : cell(row + 1, col + odd - 1);
      if (!seen((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 0.7)) continue;
      const biro = new Biro(pen, shakeAt(row, col, 1), own[2] < 0.25 ? red : blue, blue, paper);
      const lean = own[3] < 0.5 ? 0.14 : -0.14;
      const at = (t: number): Dot => [mix(a[0], b[0], t) + Math.sin(t * TAU) * lean, mix(a[1], b[1], t)];
      const kind = Math.floor(own[2] * 5);
      if (kind === 0) for (let i = 3; i < 14; i++) {
        const [x, y] = at(i / 16);
        const s = i % 2 ? 1 : -1;
        biro.dot(x + s * 0.03, y, 0.018, 0.03);
      }
      else if (kind === 1) {
        biro.curve([0.15, 0.3, 0.45, 0.6, 0.75, 0.9].map(at));
        for (let i = 3; i < 14; i++) {
          const [x, y] = at(i / 16);
          const s = i % 2 ? 1 : -1;
          biro.curve([[x, y], [x + s * 0.05, y - 0.05], [x + s * 0.11, y - 0.03], [x + s * 0.06, y + 0.01]], true, i % 3 ? paper : biro.ink);
        }
      } else if (kind === 2) {
        for (const s of [-1, 1]) biro.curve([0.15, 0.4, 0.65, 0.9].map((t): Dot => [at(t)[0] + s * 0.05, at(t)[1]]));
        for (let i = 2; i < 13; i++) biro.line([at(i / 14)[0] - 0.05, at(i / 14)[1]], [at(i / 14)[0] + 0.05, at(i / 14)[1]]);
      } else if (kind === 3) pen.curve(biro.ink, biro.width, Array.from({ length: 60 }, (_, i): Dot => {
        const [x, y] = at(0.12 + i * 0.013);
        return [x + Math.cos(i * 0.8) * 0.055, y + Math.sin(i * 0.8) * 0.055];
      }));
      else for (let i = 2; i < 13; i++) biro.ring(...at(i / 14), 0.02 + (i % 3) * 0.013, undefined, i % 3 === 1 ? biro.ink : paper);
    }

    // ── The phone cord is a river between hatched banks
    for (let row = rows[0]; row <= rows[1]; row++) {
      if (wrap(row + cord, 3) !== 0) continue;
      const y = offY + (row + 0.5) * DOWN;
      if (!seen(0, y, 0.4)) continue;
      const wave = (x: number) => y + Math.sin(x * 1.5 + seed[8] * TAU) * 0.13;
      pen.form(paper, (c) => {
        for (let x = -halfX - 0.2; x < halfX + 0.3; x += 0.1) c.lineTo(x, wave(x) - 0.13);
        for (let x = halfX + 0.3; x > -halfX - 0.2; x -= 0.1) c.lineTo(x, wave(x) + 0.13);
        c.closePath();
      }, 0);
      const [i0, i1] = [Math.floor((-halfX - 0.2) / 0.0115), Math.ceil((halfX + 0.2) / 0.0115)];
      pen.stroke(red, 0.018, (c) => {
        for (let i = i0; i <= i1; i++) {
          const x = i * 0.0115;
          c.lineTo(x + Math.cos(i * 0.62) * 0.06, wave(x) + Math.sin(i * 0.62) * 0.075);
        }
      });
      pen.stroke(blue, 0.013, (c) => {
        for (let i = Math.floor((-halfX - 0.2) / 0.05); i * 0.05 < halfX + 0.2; i++) for (const s of [-1, 1]) {
          const x = i * 0.05;
          const long = 0.045 + (Math.sin(i * 2.4 + s) + 1) * 0.022;
          c.moveTo(x, wave(x) + s * 0.115);
          c.lineTo(x + 0.03, wave(x) + s * (0.115 + long));
        }
      });
    }

    // ── The doodles, great ones in the middle of the cells and little ones between them
    for (const great of [false, true]) for (let row = rows[0]; row <= rows[1]; row++) for (let col = cols(row)[0]; col <= cols(row)[1]; col++) {
      const [x, y] = cell(row, col);
      const own = rolls(smallAt(row, col), 14);
      if (great) {
        if (!seen(x, y, 0.85)) continue;
        const wild = own[0] < boredom * 0.96;
        const name = wild ? WILD[wrap(col * order + row * stride + wildShift, WILD.length)] : PLAIN[wrap(col + row * 2 + plainShift, PLAIN.length)];
        const biro = new Biro(pen, shakeAt(row, col, 0), blue, night ? lerpColor(red, paper, 0.25) : lerpColor(red, paper, single ? 0.35 : 0.12), paper, 0.02);
        const turned = own[1] < 0.5 && name !== 'boss';
        biro.at(x, y, 0.98 * doodleSize, (b) => GREAT[name](b), (own[2] - 0.5) * 0.24, turned);
        continue;
      }
      const spots: readonly Dot[] = [[ACROSS * 0.5, -0.12], [ACROSS * 0.47, 0.25], [ACROSS * 0.24, 0.52], [-ACROSS * 0.24, 0.57]];
      for (const [k, [dx, dy]] of spots.entries()) {
        if (own[3 + k] > density * (k === 0 ? 1.1 : 0.72) || !seen(x + dx, y + dy, 0.3)) continue;
        const name = SMALL[wrap(col * 5 + row * 7 + k * 3 + smallShift, SMALL.length)];
        const biro = new Biro(pen, shakeAt(row, col, 2 + k), own[7 + k] < 0.24 ? red : blue, night ? lerpColor(red, paper, 0.25) : lerpColor(red, paper, 0.12), paper, 0.017);
        biro.at(x + dx + (own[11] - 0.5) * 0.06, y + dy + (own[12] - 0.5) * 0.06, (k === 0 ? 0.86 : 0.62) * doodleSize, (b) => LITTLE[name](b), (own[13] - 0.5) * 0.7);
      }
    }
    ctx.restore();
  },
};
