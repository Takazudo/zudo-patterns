import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'elephantSize', label: 'Elephant Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'coats', label: 'Coats', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'friendship', label: 'Friendship', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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

// ── Two shapes that fill the plane ─────────
// Rows of elephants 1.2 wide and mice 0.5 wide, one unit high. Every second row is moved by half a period.
// So a mouse has an elephant on each side, and its head fits between the legs of the one above.

const PERIOD = 1.7;
/** The line between two rows, from the left end of an elephant's top to the next elephant */
const HEAD: readonly Dot[] = [[0.02, 0.03], [0.09, -0.045], [0.2, -0.07], [0.3, -0.035], [0.36, 0.035]];
const BACK: readonly Dot[] = [[0.36, 0.035], [0.45, 0.075], [0.54, 0.08], [0.605, 0.035], [0.67, 0.08], [0.76, 0.07], [0.85, 0]];
const RUMP: readonly Dot[] = [[0.85, 0], [0.95, -0.035], [1.08, -0.02], [1.2, 0.07]];
const EARS: readonly Dot[] = [[1.2, 0.07], [1.185, -0.03], [1.2, -0.12], [1.145, -0.2], [1.16, -0.32], [1.27, -0.365], [1.365, -0.3], [1.395, -0.2], [1.46, -0.18], [1.525, -0.2], [1.555, -0.3], [1.65, -0.365], [1.76, -0.32], [1.775, -0.2], [1.72, -0.12], [1.735, -0.03], [1.72, 0.03]];
/** The front of an elephant with its trunk, from top to bottom */
const FRONT: readonly Dot[] = [[0.02, 0.03], [-0.055, 0.13], [-0.075, 0.28], [-0.065, 0.42], [-0.085, 0.56], [-0.15, 0.66], [-0.235, 0.655], [-0.275, 0.735], [-0.2, 0.81], [-0.08, 0.78], [-0.02, 0.8], [0, 0.88], [0, 1]];
const REAR: readonly Dot[] = [[1.2, 0.07], [1.265, 0.2], [1.27, 0.4], [1.225, 0.6], [1.21, 0.8], [1.21, 1.035]];

const moved = (points: readonly Dot[], dx: number, dy: number) => points.map(([x, y]): Dot => [x + dx, y + dy]);
const backwards = (points: readonly Dot[]) => [...points].reverse();

/** A smooth line through all points. Backwards it is the same line, so two neighbours share it exactly. */
function side(c: Ctx, points: readonly Dot[]) {
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, d, e] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(points.length - 1, i + 2)]];
    c.bezierCurveTo(b[0] + (d[0] - a[0]) / 6, b[1] + (d[1] - a[1]) / 6, d[0] - (e[0] - b[0]) / 6, d[1] - (e[1] - b[1]) / 6, d[0], d[1]);
  }
}
const half = PERIOD / 2;
const elephantShape = (c: Ctx) => {
  c.moveTo(...HEAD[0]);
  for (const part of [HEAD, BACK, RUMP, REAR]) side(c, part);
  // Along its soles and its belly: that is the line between the rows, one row lower
  side(c, moved(backwards(HEAD), half, 1));
  side(c, moved(backwards(EARS), half - PERIOD, 1));
  side(c, moved(backwards(RUMP), half - PERIOD, 1));
  side(c, backwards(FRONT));
  c.closePath();
};
const mouseShape = (c: Ctx) => {
  c.moveTo(...EARS[0]);
  side(c, EARS);
  side(c, moved(FRONT, PERIOD, 0));
  side(c, moved(backwards(BACK), half, 1));
  side(c, backwards(REAR));
  c.closePath();
};

type Feeling = 'fear' | 'breath' | 'friend' | 'calm' | 'sleep' | 'proud';

interface Ground {
  look: Look;
  line: string;
  white: string;
  pink: string;
}

/** Ten ways to weave a blanket. The pen is at the middle of the back, the blanket goes from -0.36 to 0.36 and down to 0.5. */
function blanket(pen: Pen, base: string, a: string, b: string, kind: number) {
  pen.flat(base, -0.5, -0.2, 1, 0.9);
  if (kind === 1) for (let i = -4; i <= 4; i++) pen.flat(i % 2 ? a : b, i * 0.09 - 0.022, -0.2, 0.044, 0.9);
  if (kind === 2) for (let j = 0; j < 5; j++) for (let i = -4; i <= 4; i++) pen.disc(j % 2 ? b : a, i * 0.1 + (j % 2) * 0.05, 0.03 + j * 0.095, 0.03);
  if (kind === 3) for (let j = -1; j < 4; j++) pen.stroke(j % 2 ? a : b, 0.04, (c) => {
    for (let i = 0; i <= 16; i++) c.lineTo(-0.4 + i * 0.05, 0.06 + j * 0.12 + (i % 2) * 0.05);
  });
  if (kind === 4) for (let j = 0; j < 3; j++) for (let i = -3; i <= 3; i++) {
    const [x, y] = [i * 0.14 + (j % 2) * 0.07, 0.06 + j * 0.15];
    pen.facet(a, [x - 0.065, y], [x, y - 0.075], [x + 0.065, y], [x, y + 0.075]);
    pen.facet(b, [x - 0.03, y], [x, y - 0.035], [x + 0.03, y], [x, y + 0.035]);
  }
  if (kind === 5) for (let j = 0; j < 6; j++) for (let i = 0; i < 9; i++) if ((i + j) % 2) pen.flat(i % 3 ? a : b, -0.4 + i * 0.09, -0.06 + j * 0.09, 0.09, 0.09);
  if (kind === 6) for (let k = 5; k > 0; k--) pen.disc(k % 2 ? a : k === 2 ? base : b, 0, 0.18, k * 0.072);
  if (kind === 7) for (let j = -1; j < 5; j++) for (let i = -4; i <= 4; i++) pen.arc(j % 2 ? a : b, 0.022, i * 0.12 + (wrap(j, 2)) * 0.06, 0.04 + j * 0.1, 0.05, 0, Math.PI);
  if (kind === 8) for (const [x, y] of [[-0.25, 0.08], [0, 0.17], [0.25, 0.08], [-0.17, 0.32], [0.17, 0.32]]) {
    for (let i = 0; i < 5; i++) pen.disc(a, ...polar(0.045, i * 1.257, x, y), 0.032);
    pen.disc(b, x, y, 0.026);
  }
  if (kind === 9) for (const [x, w] of [[-0.24, 0.07], [0, 0.11], [0.24, 0.07]]) {
    pen.flat(a, x - w / 2, -0.2, w, 0.9);
    pen.flat(b, -0.5, 0.18 + x * 0.6 - w / 4, 1, w / 2);
  }
}

function elephant(pen: Pen, { look, line, white, pink }: Ground, skin: string, cloth: readonly [string, string, string], kind: number, dressed: boolean, feeling: Feeling, friends: boolean) {
  const dark = lerpColor(skin, line, 0.42);
  const soft = lerpColor(skin, white, 0.28);
  const thin = 0.016;
  pen.flat(skin, -0.4, -0.2, 1.8, 1.4);
  // The far legs are darker, the light falls from above
  pen.facet(lerpColor(skin, line, 0.14), [0.17, 0.72], [0.4, 0.62], [0.42, 1.1], [0.19, 1.1]);
  pen.facet(lerpColor(skin, line, 0.14), [0.84, 0.62], [1.02, 0.72], [1.01, 1.1], [0.84, 1.1]);
  pen.line(dark, thin, [0.18, 0.76], [0.19, 1.05]);
  pen.line(dark, thin, [1.02, 0.76], [1.01, 1.05]);
  for (const x of [0.045, 0.1, 0.255, 0.31, 0.9, 0.95, 1.07, 1.13, 1.18]) pen.disc(white, x, x < 0.85 ? 1 : 0.965, 0.02, 0.028);
  // Tail
  pen.curve(dark, 0.026, [[1.21, 0.2], [1.175, 0.36], [1.19, 0.52]]);
  pen.blob(dark, [[1.19, 0.5], [1.21, 0.58], [1.18, 0.64], [1.155, 0.57]], 0);
  // The blanket hangs over the back
  if (dressed) {
    const shape = (c: Ctx) => {
      c.moveTo(0.42, -0.1);
      c.bezierCurveTo(0.44, 0.2, 0.44, 0.36, 0.5, 0.5);
      c.quadraticCurveTo(0.78, 0.58, 1.08, 0.5);
      c.bezierCurveTo(1.13, 0.3, 1.12, 0.1, 1.08, -0.1);
      c.closePath();
    };
    pen.form(cloth[0], shape);
    pen.clip(shape, () => pen.at(0.78, 0.03, 1, (p) => blanket(p, cloth[0], cloth[1], cloth[2], kind)));
    pen.stroke(cloth[1], 0.045, (c) => {
      c.moveTo(0.5, 0.485);
      c.quadraticCurveTo(0.78, 0.565, 1.08, 0.485);
    });
    for (let i = 0; i <= 7; i++) {
      const t = i / 7;
      pen.line(cloth[2], 0.02, [mix(0.51, 1.07, t), 0.5 + Math.sin(t * Math.PI) * 0.045], [mix(0.505, 1.075, t), 0.555 + Math.sin(t * Math.PI) * 0.045]);
    }
  } else for (const [x, y] of [[0.62, 0.3], [0.72, 0.5], [0.95, 0.24]]) pen.arc(dark, thin, x, y, 0.05, 0.3, 1.9);
  // Trunk: rings, and the line that divides it from the leg
  pen.curve(dark, 0.022, [[0.055, 0.8], [0.05, 0.62], [0.09, 0.5], [0.16, 0.46]]);
  for (const [x, y, x2, y2] of [[-0.05, 0.52, 0.02, 0.55], [-0.075, 0.6, 0.0, 0.64], [-0.125, 0.69, -0.055, 0.74], [-0.2, 0.7, -0.17, 0.77]]) pen.line(dark, thin, [x, y], [x2, y2]);
  // Tusk
  pen.poly(white, [[0.085, 0.5], [0.13, 0.52], [0.075, 0.63], [0.02, 0.655], [0.055, 0.59]], 0.012);
  // Ear
  pen.blob(soft, [[0.235, 0.1], [0.36, 0.06], [0.5, 0.17], [0.52, 0.36], [0.42, 0.53], [0.32, 0.5], [0.26, 0.38], [0.215, 0.24]], 0.02);
  pen.blob(lerpColor(soft, pink, 0.42), [[0.28, 0.17], [0.37, 0.13], [0.455, 0.22], [0.46, 0.36], [0.4, 0.45], [0.32, 0.36]], 0);
  // Three hairs
  for (const x of [0.13, 0.18, 0.23]) pen.line(dark, thin, [x, -0.02], [x - 0.01, 0.035]);
  // Face
  const ink = distinct(skin, [look.ink, look.pale], 90);
  const [x, y] = [0.085, 0.25];
  pen.disc(lerpColor(skin, pink, feeling === 'friend' || feeling === 'breath' ? 0.75 : 0.4), 0.12, 0.38, feeling === 'breath' ? 0.07 : 0.055, feeling === 'breath' ? 0.06 : 0.04);
  if (feeling === 'friend' || feeling === 'sleep' || feeling === 'breath') {
    const up = feeling === 'friend';
    pen.arc(ink, 0.024, x, y + (up ? 0.02 : -0.015), 0.045, up ? Math.PI * 1.1 : Math.PI * 0.1, up ? Math.PI * 1.9 : Math.PI * 0.9);
  } else {
    const big = feeling === 'fear' ? 1.25 : 1;
    pen.disc(ink, x, y, 0.028 * big, 0.04 * big);
    pen.disc(white, x - 0.01, y - 0.016, 0.011 * big);
    if (feeling === 'proud') pen.line(ink, 0.024, [x - 0.05, y - 0.035], [x + 0.05, y - 0.035]);
  }
  if (feeling === 'fear') {
    pen.line(ink, 0.02, [x - 0.055, y - 0.085], [x + 0.03, y - 0.12]);
    // Beads of sweat
    for (const [sx, sy] of [[0.17, 0.13], [0.2, 0.2]]) pen.disc(look.single ? white : near(look, 200, 0.8), sx, sy, 0.013, 0.02, 0.3);
  } else if (feeling !== 'sleep') pen.arc(ink, 0.018, x, y - 0.03, 0.07, Math.PI * 1.25, Math.PI * 1.7);
  if (friends) {
    // Friends wear flowers, and the mouse beside them a heart
    for (const [i, [fx, fy]] of ([[0.05, 0.1], [0.14, 0.085], [0.235, 0.115], [0.3, 0.19]] as const).entries()) {
      const petal = i % 2 ? cloth[0] : cloth[1];
      for (let k = 0; k < 5; k++) pen.disc(distinct(skin, [petal, white], 70), ...polar(0.033, k * 1.257, fx, fy), 0.024);
      pen.disc(distinct(petal, [cloth[2], white], 60), fx, fy, 0.018);
    }
  }
}

function heart(pen: Pen, x: number, y: number, r: number, color: string) {
  pen.form(color, (c) => {
    c.moveTo(x, y + r);
    c.bezierCurveTo(x - r * 2, y - r * 0.3, x - r * 0.8, y - r * 1.6, x, y - r * 0.5);
    c.bezierCurveTo(x + r * 0.8, y - r * 1.6, x + r * 2, y - r * 0.3, x, y + r);
  }, 0);
}

function mouse(pen: Pen, { look, line, white, pink }: Ground, coat: string, mark: string, kind: number, scarf: string, feeling: Feeling, own: readonly number[]) {
  const mid = 1.46;
  const dark = lerpColor(coat, line, 0.45);
  const belly = lerpColor(coat, white, 0.6);
  pen.flat(coat, 1.1, -0.4, 0.75, 1.6);
  if (kind === 1) for (let i = 0; i < 6; i++) pen.flat(mark, 1.1, 0.24 + i * 0.13, 0.75, 0.05);
  if (kind === 2) for (const [x, y, r] of [[1.28, -0.03, 0.09], [1.62, 0.34, 0.1], [1.3, 0.6, 0.09], [1.46, 0.93, 0.08]]) pen.disc(mark, x, y, r, r * 0.86);
  if (kind === 3) pen.flat(mark, 1.1, 0.24, 0.75, 0.36);
  if (kind === 4) for (let i = 0; i < 24; i++) pen.disc(mark, 1.2 + wrap(i * 0.618, 1) * 0.55, -0.12 + i * 0.047, 0.017);
  if (kind === 5) pen.facet(mark, [mid - 0.06, -0.3], [mid + 0.06, -0.3], [mid + 0.03, 0.05], [mid - 0.03, 0.05]);
  pen.blob(belly, [[1.4, 0.32], [1.52, 0.36], [1.5, 0.6], [1.48, 0.84], [1.38, 0.88], [1.3, 0.76], [1.32, 0.5]], 0);
  // Ears
  for (const s of [-1, 1]) pen.disc(lerpColor(coat, pink, 0.62), mid + s * 0.205, -0.245, 0.07, 0.072);
  // Tail round the feet
  pen.curve(dark, 0.026, [[1.25, 0.72], [1.28, 0.9], [1.42, 0.935], [1.56, 0.9]]);
  for (const s of [-1, 1]) for (const t of [-1, 0, 1]) pen.line(dark, 0.014, [mid + s * 0.115 + t * 0.026, 0.985], [mid + s * 0.115 + t * 0.03, 1.02]);
  // Arms
  const ink = distinct(coat, [look.ink, look.pale], 90);
  const holding = own[4] < 0.45;
  for (const s of [-1, 1]) {
    pen.curve(dark, 0.018, [[mid - 0.03 + s * 0.13, 0.36], [mid - 0.03 + s * 0.12, 0.46], [mid - 0.03 + s * 0.045, 0.48]]);
    pen.disc(lerpColor(coat, pink, 0.6), mid - 0.03 + s * 0.035, 0.475, 0.024);
  }
  if (feeling === 'friend') heart(pen, mid - 0.07, 0.63, 0.062, pink);
  if (holding) {
    const cheese = look.single ? white : near(look, 48, 0.72);
    pen.poly(cheese, [[mid - 0.12, 0.46], [mid + 0.06, 0.38], [mid + 0.06, 0.47]], 0.012);
    pen.disc(lerpColor(cheese, line, 0.3), mid + 0.02, 0.44, 0.011);
  }
  // Scarf
  pen.limb(scarf, [[mid - 0.17, 0.2], [mid, 0.265], [mid + 0.17, 0.2]], [0.03, 0.036, 0.03], 0.012);
  pen.limb(scarf, [[mid + 0.06, 0.25], [mid + 0.09, 0.37]], [0.028, 0.032], 0.012);
  // Face
  const face = coat;
  pen.disc(lerpColor(face, white, 0.5), mid, 0.1, 0.1, 0.07);
  for (const s of [-1, 1]) {
    const [x, y] = [mid + s * 0.095, -0.03];
    if (feeling === 'sleep' || feeling === 'friend') pen.arc(ink, 0.02, x, y + (feeling === 'friend' ? 0.015 : -0.01), 0.032, feeling === 'friend' ? Math.PI * 1.1 : 0.3, feeling === 'friend' ? Math.PI * 1.9 : Math.PI - 0.3);
    else {
      pen.disc(ink, x, y, 0.023, 0.032);
      pen.disc(white, x - 0.008, y - 0.012, 0.009);
    }
    pen.disc(lerpColor(coat, pink, 0.6), mid + s * 0.16, 0.055, 0.03, 0.022);
    for (const t of [-0.012, 0.018]) pen.line(ink, 0.008, [mid + s * 0.085, 0.09 + t], [mid + s * 0.2, 0.085 + t * 2.4]);
  }
  pen.disc(pink, mid, 0.05, 0.026, 0.02);
  if (feeling === 'fear') pen.disc(ink, mid, 0.125, 0.02, 0.025);
  else pen.curve(ink, 0.014, [[mid - 0.05, 0.1], [mid - 0.022, 0.123], [mid, 0.09], [mid + 0.022, 0.123], [mid + 0.05, 0.1]]);
}

// scheme-mode: semantic — bg tints the outlines, foregrounds for blankets, greys and browns for animals
export const elephantAndMouseTiles: PatternGenerator = {
  name: 'elephant-and-mouse-tiles',
  displayName: 'Elephant and Mouse Tiles',
  description:
    'The elephant is afraid of the mouse, and yet they fit: the mice fill exactly what the elephants leave. One elephant holds its breath, and some have become friends across the seam.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const elephantSize = getParam(options, paramDefs, 'elephantSize');
    const coats = getParam(options, paramDefs, 'coats');
    const friendship = getParam(options, paramDefs, 'friendship');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4, 76) * elephantSize;
    const [slideX, slideY, firstCloth, firstSkin, firstCoat, mirror] = rolls(forkRand(rand), 6);
    const cellAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(mirror < 0.5 ? unit : -unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(slideX - 0.5) * PERIOD, slideY - 0.5];

    const by = (level: number) => lerpColor(ink, pale, level);
    const line = lerpColor(ink, near(look, 230, 0.2), 0.3);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.4);
    const pink = single ? by(0.55) : near(look, 355, 0.66);
    const ground: Ground = { look, line, white, pink };
    const bright = single ? [by(0.3), by(0.86), by(0.5), by(0.7), by(0.18)] : [near(look, 4, 0.5), near(look, 44, 0.66), near(look, 210, 0.38), near(look, 160, 0.42), near(look, 300, 0.4), near(look, 20, 0.64)];
    const slate = single ? by(0.62) : lerpColor(near(look, 215, 0.58), by(0.6), 0.55);
    const skins = [slate, lerpColor(slate, white, 0.3), lerpColor(slate, single ? line : near(look, 260, 0.4), 0.32), lerpColor(slate, single ? white : near(look, 190, 0.6), 0.45)];
    const furs = single ? [by(0.95), by(0.36), by(0.8), by(0.24)] : [near(look, 34, 0.84), near(look, 24, 0.42), near(look, 28, 0.66), lerpColor(pale, near(look, 200, 0.8), 0.55), near(look, 16, 0.56), lerpColor(ink, near(look, 20, 0.3), 0.3)];
    const rim = night ? lerpColor(line, pale, single ? 0 : 0.06) : line;

    for (let row = Math.floor(-halfY - offY) - 1; row + offY - 0.5 < halfY; row++) {
      const shift = offX + wrap(row, 2) * half;
      for (let col = Math.floor((-halfX - shift) / PERIOD) - 1; shift + col * PERIOD - 0.4 < halfX; col++) {
        const own = rolls(cellAt(row, col), 14);
        const place = col * 3 + row * 5;
        const kind = 1 + wrap(place + Math.floor(firstCloth * 9), 9);
        const hue = col + row * 2 + Math.floor(firstCloth * 40);
        const base = bright[wrap(hue, bright.length)];
        const first = distinct(base, [1, 2, 3].map((k) => bright[wrap(hue + k, bright.length)]).concat(white, line), 95);
        const second = distinct(base, [white, bright[wrap(hue + 4, bright.length)], line], 95);
        const friends = own[0] < friendship;
        // The trunk of the next elephant in the row reaches this mouse
        const reached = rolls(cellAt(row, col + 1), 1)[0] < friendship;
        const feeling: Feeling = friends ? (own[1] < 0.6 ? 'friend' : own[1] < 0.8 ? 'calm' : 'sleep') : own[1] < 0.45 ? 'fear' : own[1] < 0.7 ? 'breath' : own[1] < 0.88 ? 'calm' : 'proud';
        pen.at(shift + col * PERIOD, row + offY, 1, (p) => {
          p.clip(elephantShape, () => elephant(p, ground, skins[wrap(col + row * 3 + Math.floor(firstSkin * 4), 4)], [base, first, second], kind, own[2] < coats, feeling, friends));
          const f = wrap(col + row * 2 + Math.floor(firstCoat * furs.length), furs.length);
          const coat = furs[f];
          p.clip(mouseShape, () => mouse(p, ground, coat, distinct(coat, [furs[wrap(f + 1, furs.length)], white, line], 70), wrap(place + Math.floor(own[7] * 2), 6), distinct(coat, [bright[wrap(hue + 2, bright.length)], ...bright], 80), reached ? 'friend' : own[8] < 0.2 ? 'sleep' : own[8] < 0.4 ? 'fear' : 'calm', own.slice(8)));
          p.stroke(rim, 0.036, elephantShape);
          p.stroke(rim, 0.036, mouseShape);
        });
      }
    }
    ctx.restore();
  },
};
