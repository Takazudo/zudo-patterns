import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lineWeight', label: 'Line Weight', min: 0.7, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wanderings', label: 'Wanderings', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'calm', label: 'Calm', min: 0, max: 1, step: 0.05, defaultValue: 0.25 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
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

/** A shuffled copy. Give it a stream of its own. */
function shuffled<T>(list: readonly T[], rand: Rand): T[] {
  const result = [...list];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

// ── What the line can be ─────────

/** A place the line passes. With a third value the line has a sharp corner there. */
type Step = readonly [number, number, 1?];

interface Figure {
  /** How far the line gets on, in units about as high as the figure */
  wide: number;
  steps: readonly Step[];
  /** Colour behind it: the steps from `from` to `to` closed to an area */
  area?: readonly [from: number, to: number];
  eyes?: readonly Dot[];
  /** Hue of the area */
  hue: number;
  /** Must not be turned around */
  fixed?: boolean;
  extra?: (pen: Pen, paint: (hue: number) => string) => void;
}

const SPIRAL: Step[] = Array.from({ length: 17 }, (_, i) => {
  const [x, y] = polar(0.36 * (1 - i / 19), Math.PI * 0.75 - i * 0.62, 0.5, -0.46);
  return [x, y];
});
const KNOT: Step[] = Array.from({ length: 41 }, (_, i) => {
  const a = Math.PI / 2 - (i / 40) * TAU * 3;
  const [x, y] = polar(0.44 * (0.62 + 0.38 * Math.cos((a - 0.4) * 1.67)), a, 0.66 + (i / 40 - 0.5) * 0.12, -0.48);
  return [x, y];
});

const FIGURES: readonly Figure[] = [
  // Hills
  { wide: 1.4, hue: 135, area: [0, 7], steps: [[0, 0], [0.2, -0.3], [0.34, -0.42], [0.52, -0.2], [0.8, -0.76], [1, -0.66], [1.2, -0.12], [1.4, 0]], extra: (pen, paint) => pen.disc(paint(46), 0.42, -0.74, 0.17) },
  // A face with a long nose
  { wide: 1.12, hue: 20, area: [1, 17], eyes: [[0.62, -0.66]], steps: [[0, 0], [0.26, -0.02, 1], [0.22, -0.2], [0.06, -0.46], [0.12, -0.84], [0.42, -1.02], [0.72, -0.92], [0.77, -0.74], [0.75, -0.66], [1.02, -0.5], [0.8, -0.44, 1], [0.87, -0.35], [0.8, -0.31, 1], [0.86, -0.25], [0.78, -0.2], [0.76, -0.09], [0.58, -0.1], [0.56, 0, 1], [1.12, 0]] },
  // A teapot
  { wide: 1.3, hue: 212, area: [1, 21], steps: [[0, 0], [0.42, 0, 1], [0.3, -0.12], [0.16, -0.36], [0, -0.5, 1], [0.14, -0.56, 1], [0.32, -0.42], [0.42, -0.56], [0.56, -0.62], [0.6, -0.66, 1], [0.56, -0.76], [0.65, -0.84], [0.74, -0.76], [0.7, -0.66, 1], [0.86, -0.56], [0.94, -0.46, 1], [1.14, -0.56], [1.24, -0.36], [1.04, -0.18], [0.99, -0.2, 1], [0.94, -0.08], [0.86, 0, 1], [1.3, 0]] },
  // Lost in a knot
  { wide: 1.3, hue: 340, steps: [[0, 0], ...KNOT, [1.16, -0.1], [1.3, 0]] },
  // It waits at a crossing
  { wide: 1.8, hue: 0, fixed: true, steps: [[0, 0], [1.2, 0, 1], [1.2, -0.42, 1], [1.08, -0.42, 1], [1.08, -1.04, 1], [1.42, -1.04, 1], [1.42, -0.42, 1], [1.3, -0.42, 1], [1.3, 0, 1], [1.8, 0]], extra: (pen, paint) => {
    [8, 46, 135].forEach((hue, i) => pen.disc(paint(hue), 1.25, -0.9 + i * 0.175, 0.072));
    for (let i = 0; i < 5; i++) pen.facet(paint(46), [0.12 + i * 0.18, 0.06], [0.22 + i * 0.18, 0.06], [0.17 + i * 0.18, 0.22], [0.05 + i * 0.18, 0.22]);
  } },
  // For a moment, a cat
  { wide: 1.42, hue: 32, area: [1, 13], eyes: [[0.44, -0.72], [0.64, -0.72]], steps: [[0, 0], [0.24, 0, 1], [0.18, -0.26], [0.32, -0.5], [0.3, -0.66], [0.27, -1.02, 1], [0.44, -0.88, 1], [0.64, -0.88, 1], [0.82, -1.02, 1], [0.8, -0.66], [0.75, -0.5], [0.86, -0.26], [0.84, -0.04], [0.7, 0], [1.06, 0], [1.26, -0.12], [1.22, -0.36], [1.06, -0.36], [1.08, -0.2], [1.42, 0]], extra: (pen) => pen.disc(pen.look.ink, 0.54, -0.63, 0.032, 0.024) },
  // A whale
  { wide: 1.5, hue: 212, area: [0, 14], eyes: [[0.26, -0.24]], steps: [[0, 0], [0.04, -0.28], [0.26, -0.5], [0.6, -0.52], [0.9, -0.3], [1.06, -0.26], [1.12, -0.44], [0.98, -0.66, 1], [1.18, -0.6, 1], [1.4, -0.7, 1], [1.34, -0.42], [1.24, -0.2], [1.1, -0.06], [1.22, 0], [1.5, 0]], extra: (pen, paint) => { for (const [x, y] of [[0.3, -0.72], [0.2, -0.86], [0.42, -0.88]]) pen.disc(paint(212), x, y, 0.045, 0.06); } },
  // A snail
  { wide: 1.4, hue: 300, area: [2, 13], steps: [[0, 0], [0.12, -0.02], ...SPIRAL, [0.9, -0.24], [1.02, -0.5], [0.98, -0.76], [1.06, -0.55], [1.16, -0.76], [1.16, -0.46], [1.14, -0.14], [1.02, -0.02], [1.4, 0]] },
  // A swan
  { wide: 1.3, hue: 46, area: [1, 15], eyes: [[0.92, -0.9]], steps: [[0, 0], [0.24, 0, 1], [0.08, -0.18], [0, -0.46, 1], [0.24, -0.34], [0.5, -0.4], [0.7, -0.34], [0.72, -0.56], [0.7, -0.86], [0.88, -1.02], [1.03, -0.92], [1.2, -0.82, 1], [1, -0.79], [0.9, -0.74], [0.94, -0.46], [0.94, -0.18], [0.76, 0, 1], [1.3, 0]] },
  // An elephant
  { wide: 1.52, hue: 230, area: [1, 24], eyes: [[1.03, -0.76]], steps: [[0, 0], [0.12, 0, 1], [0.12, -0.36], [0.16, -0.72], [0.44, -0.86], [0.72, -0.8], [0.92, -0.98], [1.14, -0.9], [1.22, -0.62], [1.24, -0.3], [1.36, -0.2], [1.46, -0.3], [1.42, -0.1], [1.26, -0.07], [1.12, -0.2], [1.08, -0.46], [0.98, -0.42], [0.94, 0, 1], [0.76, 0, 1], [0.72, -0.28], [0.42, -0.28], [0.36, 0, 1], [0.12, 0, 1], [0.12, 0], [1.52, 0]] },
  // A tree
  { wide: 1.1, hue: 120, area: [2, 13], steps: [[0, 0], [0.46, 0, 1], [0.48, -0.38, 1], [0.24, -0.36], [0.12, -0.56], [0.24, -0.74], [0.26, -0.98], [0.52, -1.06], [0.72, -0.98], [0.86, -0.84], [0.98, -0.62], [0.88, -0.42], [0.62, -0.38, 1], [0.64, 0, 1], [1.1, 0]] },
  // Somebody lives there
  { wide: 1.24, hue: 8, area: [1, 11], fixed: true, steps: [[0, 0], [0.2, 0, 1], [0.2, -0.5, 1], [0.06, -0.5, 1], [0.6, -1, 1], [0.8, -0.82, 1], [0.8, -1.02, 1], [0.94, -1.02, 1], [0.94, -0.69, 1], [1.14, -0.5, 1], [1, -0.5, 1], [1, 0, 1], [0.7, 0, 1], [0.7, -0.32, 1], [0.48, -0.32, 1], [0.48, 0, 1], [1.24, 0]], extra: (pen, paint) => pen.flat(paint(46), 0.52, -0.62, 0.17, 0.15) },
  // A boat
  { wide: 1.4, hue: 8, area: [4, 6], steps: [[0, 0], [0.3, 0, 1], [0.1, -0.22, 1], [0.6, -0.22, 1], [0.6, -1.06, 1], [1.14, -0.34, 1], [0.6, -0.34, 1], [0.6, -0.22, 1], [1.24, -0.22, 1], [1.02, 0, 1], [1.4, 0]], extra: (pen, paint) => pen.facet(paint(212), [0.12, -0.18], [1.26, -0.18], [1.04, 0.04], [0.32, 0.04]) },
  // A fish looks for the water
  { wide: 1.36, hue: 180, area: [2, 12], eyes: [[1.02, -0.5]], steps: [[0, 0], [0.3, 0], [0.46, -0.2], [0.34, -0.44], [0.12, -0.72, 1], [0.16, -0.46], [0.1, -0.22, 1], [0.34, -0.42], [0.7, -0.72], [1.06, -0.62], [1.24, -0.42, 1], [1, -0.22], [0.66, -0.16], [0.7, 0, 1], [1.36, 0]] },
  // Up the stairs and down the slide
  { wide: 1.7, hue: 46, area: [1, 11], fixed: true, steps: [[0, 0], [0.14, 0, 1], [0.14, -0.2, 1], [0.28, -0.2, 1], [0.28, -0.4, 1], [0.42, -0.4, 1], [0.42, -0.6, 1], [0.56, -0.6, 1], [0.56, -0.8, 1], [0.8, -0.8], [1.06, -0.46], [1.36, -0.08], [1.7, 0]] },
  // It waves
  { wide: 1.14, hue: 20, area: [1, 25], steps: [[0, 0], [0.36, 0, 1], [0.37, -0.28], [0.18, -0.46], [0.08, -0.6], [0.18, -0.66], [0.38, -0.5], [0.33, -0.86], [0.39, -0.97], [0.46, -0.88], [0.49, -0.6, 1], [0.51, -0.98], [0.58, -1.07], [0.65, -0.98], [0.63, -0.6, 1], [0.72, -0.92], [0.8, -0.98], [0.85, -0.89], [0.77, -0.54, 1], [0.9, -0.74], [0.99, -0.74], [0.98, -0.62], [0.84, -0.34], [0.76, -0.2], [0.74, 0, 1], [1.14, 0]] },
  // A rabbit listens
  { wide: 1.26, hue: 330, area: [1, 18], eyes: [[0.83, -0.5]], steps: [[0, 0], [0.3, 0], [0.16, -0.1], [0.08, -0.18], [0.18, -0.3], [0.36, -0.5], [0.58, -0.56, 1], [0.46, -0.88], [0.53, -1.1], [0.65, -0.9], [0.69, -0.64, 1], [0.76, -0.98], [0.9, -1.06], [0.92, -0.84], [0.84, -0.62, 1], [1.01, -0.46], [0.96, -0.34], [0.82, -0.3], [0.86, -0.06], [0.98, 0], [1.26, 0]] },
  // A very long dog
  { wide: 1.84, hue: 32, area: [1, 21], eyes: [[1.42, -0.62]], steps: [[0, 0], [0.2, 0, 1], [0.18, -0.24], [0.14, -0.42], [0, -0.64, 1], [0.24, -0.5], [0.7, -0.46], [1.1, -0.48], [1.18, -0.68], [1.32, -0.78], [1.5, -0.72], [1.72, -0.58], [1.7, -0.46], [1.46, -0.44], [1.36, -0.34], [1.32, 0, 1], [1.16, 0, 1], [1.12, -0.18], [0.42, -0.18], [0.36, 0, 1], [0.2, 0, 1], [1.84, 0]] },
  // A wave turns over
  { wide: 1.5, hue: 200, area: [0, 10], steps: [[0, 0], [0.26, -0.12], [0.44, -0.46], [0.74, -0.86], [1.1, -0.86], [1.28, -0.6], [1.16, -0.42], [1, -0.5], [1.02, -0.62], [0.84, -0.42], [0.92, -0.12], [1.5, 0]] },
  // A camel
  { wide: 1.6, hue: 38, area: [1, 21], eyes: [[1.27, -0.92]], steps: [[0, 0], [0.18, 0, 1], [0.16, -0.36], [0.24, -0.6], [0.36, -0.88], [0.5, -0.64], [0.64, -0.88], [0.78, -0.58], [0.94, -0.5], [1.04, -0.74], [1.12, -1], [1.28, -1.02], [1.46, -0.9], [1.42, -0.8], [1.24, -0.78], [1.16, -0.46], [1.04, -0.26], [1.02, 0, 1], [0.86, 0, 1], [0.82, -0.28], [0.38, -0.28], [0.36, 0, 1], [0.18, 0, 1], [1.6, 0]] },
  // It is in love
  { wide: 1.2, hue: 350, area: [1, 9], steps: [[0, 0], [0.6, -0.04, 1], [0.3, -0.36], [0.2, -0.66], [0.4, -0.84], [0.6, -0.64, 1], [0.8, -0.84], [1, -0.66], [0.9, -0.36], [0.6, -0.04, 1], [1.2, 0]] },
];

const CURL: readonly Step[] = [[0, 0], [0.24, 0], [0.42, -0.14], [0.33, -0.32], [0.18, -0.18], [0.3, 0], [0.56, 0]];
const DOUBLE_CURL: readonly Step[] = [[0, 0], [0.2, 0], [0.34, -0.12], [0.26, -0.26], [0.15, -0.13], [0.3, 0], [0.52, 0], [0.7, -0.17], [0.6, -0.36], [0.45, -0.17], [0.6, 0], [0.84, 0]];
const SWING: readonly Step[] = [[0, 0], [0.14, -0.12], [0.3, 0.02], [0.46, -0.12], [0.62, 0]];
const BUMP: readonly Step[] = [[0, 0], [0.16, 0, 1], [0.24, -0.16], [0.36, -0.2], [0.48, -0.16], [0.56, 0, 1], [0.7, 0]];

/** Adds the line through the steps to the path. Between corners it is smooth. */
function walk(ctx: Ctx, steps: readonly Step[]) {
  let first = 0;
  for (let i = 1; i < steps.length; i++) {
    if (!steps[i][2] && i < steps.length - 1) continue;
    const part = steps.slice(first, i + 1);
    const at = (k: number) => part[Math.max(0, Math.min(part.length - 1, k))];
    if (first === 0) ctx.lineTo(part[0][0], part[0][1]);
    for (let k = 0; k < part.length - 1; k++) {
      const [a, b, c, d] = [at(k - 1), at(k), at(k + 1), at(k + 2)];
      ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
    }
    first = i;
  }
}

// scheme-mode: semantic
export const wanderingLineStory: PatternGenerator = {
  name: 'wandering-line-story',
  displayName: 'Wandering Line Story',
  description: 'One single line walks through the whole picture and never stops: it is a hill, a nose, a teapot, a very long dog, it gets lost in a knot, waits at a crossing, is a cat for a moment and turns back at every edge.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const lineWeight = getParam(options, paramDefs, 'lineWeight');
    const wanderings = getParam(options, paramDefs, 'wanderings');
    const calm = getParam(options, paramDefs, 'calm');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.19, 30);
    const place = forkPlaces(rand);
    const { width, height } = enterVisibleFrame(ctx, options);

    // The rows fill the height, and the line turns round at the edges
    const rows = Math.max(1, Math.round(height / unit / 1.32));
    const shares = Array.from({ length: rows }, (_, row) => 0.72 + place(3, row)() * 0.75);
    const total = shares.reduce((sum, share) => sum + share, 0);
    const size = Math.min(unit, height / rows / 1.32);
    const reach = width / size;
    const heights = shares.map((share) => ((share / total) * height) / size);
    const bases = heights.map((_, row) => heights.slice(0, row + 1).reduce((sum, h) => sum + h, 0) - 0.13 * heights[row]);
    const turnAfter = (row: number) => (row < 0 || row >= rows - 1 ? 0 : (bases[row + 1] - bases[row]) / 2);
    const deck = shuffled(FIGURES.map((_, i) => i), place(0));
    const line = night ? lerpColor(pale, ink, 0.03) : ink;
    const paint = (hue: number) => {
      const color = look.single ? lerpColor(look.brights[0], pale, night ? 0 : 0.25) : nearestHue(look.brights, hue);
      return night ? toned(look, color, look.single ? 0.42 : 0.5) : toned(look, color, 0.72);
    };
    const pen = new Pen(ctx, { ...look, ink: line }, size, 0);

    /** Everything the line does, from the first row to the last */
    const story: Step[] = [];
    const colours: (() => void)[] = [];
    const eyes: (() => void)[] = [];
    let next = 0;
    for (let row = 0; row < rows; row++) {
      const base = bases[row];
      const grow = Math.min(heights[row] / 1.3, reach * 0.42);
      const back = row % 2 === 1;
      // Room for the turns: the line comes from the row above and goes on to the one below
      const [inner, outer] = [turnAfter(row - 1) + 0.1, turnAfter(row) + 0.1];
      const enter = row === 0 ? -0.2 : back ? reach - inner : inner;
      const leave = row === rows - 1 ? (back ? -0.2 : reach + 0.2) : back ? outer : reach - outer;
      const [left, right] = [Math.min(enter, leave), Math.max(enter, leave)];
      type Piece = { steps: Step[]; wide: number; figure?: Figure; mirror?: boolean; tall?: number };
      const pieces: Piece[] = [];
      let used = 0;
      for (let k = 0; k < 400; k++) {
        const own = place(1, row, k);
        const [way, big, gapRoll, linkRoll, there] = rolls(own, 5);
        const figure = FIGURES[deck[next % deck.length]];
        const tall = grow * (0.88 + big * 0.14);
        const mirror = way < 0.5 && !figure.fixed;
        const flat = grow * (0.04 + calm * (0.2 + gapRoll * 0.8));
        const link = there < wanderings ? pick([CURL, SWING, DOUBLE_CURL, BUMP], linkRoll) : null;
        const linkWide = link ? link[link.length - 1][0] * grow : 0;
        const wide = figure.wide * tall + flat * 2 + linkWide;
        if (used + wide > right - left && pieces.length > 0) break;
        const steps = figure.steps.map(([x, y, sharp]): Step => (mirror ? [(figure.wide - x) * tall, y * tall, sharp] : [x * tall, y * tall, sharp]));
        if (mirror) steps.reverse();
        pieces.push({ steps, wide: figure.wide * tall, figure, mirror, tall });
        pieces.push({ steps: [], wide: flat });
        if (link) pieces.push({ steps: link.map(([x, y, sharp]): Step => [x * grow, y * grow, sharp]), wide: linkWide });
        pieces.push({ steps: [], wide: flat });
        used += wide;
        next++;
        if (used > right - left) break;
      }
      // What is left over goes into the calm parts
      const quiet = pieces.filter((piece) => piece.steps.length === 0).length;
      const spare = Math.max(0, right - left - used) / (quiet + 1);
      const rowSteps: Step[] = [[left, base]];
      let x = left + spare / 2;
      for (const { steps, wide, figure, mirror, tall = 1 } of pieces) {
        if (steps.length === 0) {
          x += wide + spare;
          rowSteps.push([x - (wide + spare) / 2, base]);
          continue;
        }
        const x0 = x;
        for (const [sx, sy, sharp] of steps) rowSteps.push([x0 + sx, base + sy, sharp]);
        x += wide;
        if (!figure) continue;
        const inPlace = (draw: (p: Pen) => void) => () => pen.at(mirror ? x0 + wide : x0, base, tall, draw, 0, mirror);
        // The colour lies a little beside the line, as in a hurried print
        colours.push(inPlace((p) => {
          p.at(mirror ? -0.05 : 0.05, 0.045, 1, (q) => {
            const { area } = figure;
            if (area) q.form(paint(figure.hue), (c) => walk(c, figure.steps.slice(area[0], area[1] + 1)), 0);
            figure.extra?.(q, paint);
          });
        }));
        if (figure.eyes) eyes.push(inPlace((p) => { for (const [ex, ey] of figure.eyes!) p.disc(line, ex, ey, 0.038 * Math.max(1, lineWeight * 0.9), 0.048 * Math.max(1, lineWeight * 0.9)); }));
      }
      rowSteps.push([right, base]);
      if (back) rowSteps.reverse();
      story.push(...rowSteps);
      if (row < rows - 1) {
        const side = back ? -1 : 1;
        const turnRadius = turnAfter(row);
        const [cx, cy] = [leave, base + turnRadius];
        for (let i = 1; i < 8; i++) story.push([cx + Math.sin((i / 8) * Math.PI) * turnRadius * side * 0.92, cy - Math.cos((i / 8) * Math.PI) * turnRadius]);
      }
    }
    ctx.scale(size, size);
    // Large quiet fields far behind
    for (let k = 0; k < rows * Math.ceil(reach / 7); k++) {
      const [x, y, r, hue] = rolls(place(4, k), 4);
      const [column, row] = [Math.floor(k / rows), k % rows];
      pen.disc(lerpColor(bg, paint(hue * 360), 0.2), (column + 0.15 + x * 0.7) * 7, bases[row] - (0.3 + y * 0.4) * heights[row], heights[row] * (0.5 + r * 0.35));
    }
    for (const draw of colours) draw();
    ctx.strokeStyle = line;
    ctx.lineWidth = Math.max(0.056 * lineWeight, 1.5 / size);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    walk(ctx, story);
    ctx.stroke();
    for (const draw of eyes) draw();
    ctx.restore();
  },
};
