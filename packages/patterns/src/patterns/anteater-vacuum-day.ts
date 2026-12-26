import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'anteaterSize', label: 'Anteater Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dust', label: 'Dust', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'household', label: 'Household', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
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
  limb(color: string | CanvasGradient, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string | CanvasGradient, more: number) => {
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
    if (rim > 0) paint(typeof color === 'string' ? deep(look, color, 0.72) : look.ink, Math.max(rim, 1.2 / pixel) / 2);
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

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

// ── Cloth, tiles and other ornament ─────────

type Print = 'plain' | 'stripes' | 'bars' | 'checks' | 'dots' | 'zigzag' | 'diamonds' | 'waves' | 'scales' | 'stars' | 'flowers' | 'tartan' | 'crosses' | 'rings';
const PRINTS: readonly Print[] = ['stripes', 'dots', 'zigzag', 'checks', 'diamonds', 'scales', 'bars', 'stars', 'waves', 'flowers', 'rings', 'tartan', 'crosses'];

const starTrace = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) {
    const [px, py] = polar(i % 2 ? r * inner : r, turn + (i / points) * Math.PI, x, y);
    if (i) c.lineTo(px, py);
    else c.moveTo(px, py);
  }
  c.closePath();
};

/** Fills an area with ornament in one colour. Clip it first. The parts never get finer than some pixels. */
function printArea(pen: Pen, print: Print, [x0, y0, x1, y1]: Area, color: string, size: number, second = color) {
  if (print === 'plain') return;
  const { ctx, pixel } = pen;
  const g = Math.max(size, 6 / pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / g) + 1, Math.ceil((y1 - y0) / g) + 1];
  if (cols * rows > 6000) return;
  const each = (draw: (x: number, y: number, i: number, j: number) => void, fill = color) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) draw(x0 + (i + 0.5) * g, y0 + (j + 0.5) * g, i, j);
    ctx.fill();
  };
  const lines = (width: number, trace: (x: number, y: number, i: number) => void, upright: boolean, tone = color) => pen.stroke(tone, width, () => {
    for (let i = 0; i < (upright ? cols : rows); i++) trace(x0 + (i + 0.5) * g, y0 + (i + 0.5) * g, i);
  });
  if (print === 'stripes') for (let i = 0; i < cols; i++) pen.flat(i % 2 ? second : color, x0 + (i + 0.25) * g, y0, g * 0.5, y1 - y0);
  else if (print === 'bars') for (let j = 0; j < rows; j++) pen.flat(j % 2 ? second : color, x0, y0 + (j + 0.25) * g, x1 - x0, g * 0.5);
  else if (print === 'checks') each((x, y, i, j) => { if ((i + j) % 2) ctx.rect(x - g / 2, y - g / 2, g, g); });
  else if (print === 'dots') each((x, y, i, j) => {
    const cx = x + (j % 2 ? g / 2 : 0);
    ctx.moveTo(cx + g * 0.26, y);
    ctx.arc(cx, y, g * 0.26, 0, TAU);
  });
  else if (print === 'zigzag' || print === 'waves') lines(g * 0.3, (_, y) => {
    ctx.moveTo(x0, y);
    for (let k = 1; k <= cols * 2; k++) {
      const [x, up] = [x0 + (k * g) / 2, k % 2 ? -g * 0.42 : 0];
      if (print === 'zigzag') ctx.lineTo(x, y + up);
      else ctx.quadraticCurveTo(x - g / 4, y + (k % 2 ? -g * 0.34 : g * 0.34), x, y);
    }
  }, false);
  else if (print === 'diamonds') each((x, y, _, j) => {
    const cx = x + (j % 2 ? g / 2 : 0);
    ctx.moveTo(cx, y - g * 0.5);
    ctx.lineTo(cx + g * 0.34, y);
    ctx.lineTo(cx, y + g * 0.5);
    ctx.lineTo(cx - g * 0.34, y);
    ctx.closePath();
  });
  else if (print === 'scales') pen.stroke(color, g * 0.14, () => {
    for (let j = 0; j < rows * 2; j++) for (let i = 0; i <= cols; i++) {
      const [cx, cy] = [x0 + (i + (j % 2) * 0.5) * g, y0 + (j * g) / 2];
      ctx.moveTo(cx + g / 2, cy);
      ctx.arc(cx, cy, g / 2, 0, Math.PI);
    }
  });
  else if (print === 'stars') each((x, y, _, j) => starTrace(ctx, x + (j % 2 ? g / 2 : 0), y, g * 0.42));
  else if (print === 'rings') pen.stroke(color, g * 0.15, () => {
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const [cx, cy] = [x0 + (i + 0.5 + (j % 2) * 0.5) * g, y0 + (j + 0.5) * g];
      ctx.moveTo(cx + g * 0.3, cy);
      ctx.arc(cx, cy, g * 0.3, 0, TAU);
    }
  });
  else if (print === 'flowers') {
    each((x, y, _, j) => {
      const cx = x + (j % 2 ? g / 2 : 0);
      for (let k = 0; k < 5; k++) {
        const [px, py] = polar(g * 0.22, (k / 5) * TAU, cx, y);
        ctx.moveTo(px + g * 0.15, py);
        ctx.arc(px, py, g * 0.15, 0, TAU);
      }
    });
    each((x, y, _, j) => {
      const cx = x + (j % 2 ? g / 2 : 0);
      ctx.moveTo(cx + g * 0.11, y);
      ctx.arc(cx, y, g * 0.11, 0, TAU);
    }, second === color ? pen.look.pale : second);
  } else if (print === 'tartan') {
    for (let i = 0; i < cols; i++) pen.flat(withAlpha(color, 0.55), x0 + (i + 0.2) * g, y0, g * 0.42, y1 - y0);
    for (let j = 0; j < rows; j++) pen.flat(withAlpha(color, 0.55), x0, y0 + (j + 0.2) * g, x1 - x0, g * 0.42);
  } else if (print === 'crosses') pen.stroke(color, g * 0.16, () => {
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const [cx, cy, r] = [x0 + (i + 0.5 + (j % 2) * 0.5) * g, y0 + (j + 0.5) * g, g * 0.22];
      ctx.moveTo(cx - r, cy - r);
      ctx.lineTo(cx + r, cy + r);
      ctx.moveTo(cx + r, cy - r);
      ctx.lineTo(cx - r, cy + r);
    }
  });
}

/** An outline with ornament inside */
function printed(pen: Pen, base: string, trace: (c: Ctx) => void, area: Area, print: Print, color: string, size: number, second = color) {
  pen.form(base, trace);
  pen.clip(trace, () => printArea(pen, print, area, color, size, second));
}

/** Speed or wonder strokes around a place */
function sparks(pen: Pen, color: string, x: number, y: number, r: number, count: number, from = 0, to = TAU, width = 0.02) {
  for (let i = 0; i < count; i++) {
    const a = mix(from, to, count > 1 ? i / (count - (to - from >= TAU ? 0 : 1)) : 0.5);
    pen.line(color, width, polar(r, a, x, y), polar(r * 1.35, a, x, y));
  }
}

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

// ── Anteaters. One is about 1.4 units long from the nose to the tail and stands on y = 0. ─────────

interface Fur {
  base: string;
  band: string;
  edge: string;
  tail: string;
  arm: string;
  pink: string;
}

interface Body {
  /** From the root of the tail to the back of the head */
  spine: readonly Dot[];
  /** Half widths along the spine */
  fat: readonly number[];
  /** From the head to the tip of the nose */
  nose: readonly Dot[];
  tail: readonly Dot[];
  tailFat?: number;
  /** Feet: far hind, near hind, far fore, near fore */
  feet: readonly [Dot, Dot, Dot, Dot];
  /** The black stripe over the shoulder, from the throat to the back */
  band: readonly Dot[];
  /** Which way elbows and knees bend */
  bend?: readonly [number, number];
  eye?: 'open' | 'shut' | 'aside';
  ear?: number;
}

const BODIES = {
  sweep: {
    spine: [[-0.34, -0.42], [-0.1, -0.5], [0.16, -0.46], [0.34, -0.38]], fat: [0.13, 0.18, 0.165, 0.1],
    nose: [[0.34, -0.38], [0.5, -0.25], [0.68, -0.1], [0.8, -0.03]],
    tail: [[-0.36, -0.44], [-0.6, -0.5], [-0.84, -0.32], [-1, -0.12]], feet: [[-0.22, -0.02], [-0.36, 0], [0.22, -0.02], [0.08, 0]],
    band: [[0.32, -0.27], [0.12, -0.42], [-0.12, -0.6]],
  },
  reach: {
    spine: [[-0.12, -0.18], [-0.1, -0.42], [0, -0.66], [0.06, -0.84]], fat: [0.19, 0.2, 0.15, 0.09],
    nose: [[0.06, -0.86], [0.2, -1], [0.32, -1.14], [0.38, -1.3]],
    tail: [[-0.2, -0.14], [-0.44, -0.06], [-0.7, -0.14], [-0.84, -0.34]], feet: [[0.1, -0.02], [-0.02, 0], [0.32, -0.76], [0.26, -0.6]],
    band: [[0.12, -0.76], [0, -0.6], [-0.17, -0.46]], bend: [-1, -1],
  },
  sit: {
    spine: [[-0.16, -0.17], [-0.14, -0.36], [-0.02, -0.56], [0.08, -0.7]], fat: [0.19, 0.2, 0.15, 0.09],
    nose: [[0.08, -0.72], [0.26, -0.7], [0.44, -0.6], [0.56, -0.46]],
    tail: [[-0.24, -0.12], [-0.5, -0.1], [-0.72, -0.24], [-0.74, -0.48]], feet: [[0.2, -0.04], [0.16, 0], [0.26, -0.36], [0.2, -0.28]],
    band: [[0.13, -0.6], [0, -0.48], [-0.2, -0.36]], bend: [-1, 1],
  },
  sleep: {
    spine: [[-0.42, -0.16], [-0.14, -0.24], [0.14, -0.2], [0.34, -0.12]], fat: [0.13, 0.18, 0.15, 0.09],
    nose: [[0.34, -0.12], [0.5, -0.09], [0.66, -0.06], [0.78, -0.04]],
    tail: [[-0.46, -0.16], [-0.64, -0.3], [-0.44, -0.46], [-0.06, -0.42]], tailFat: 0.13, feet: [[-0.22, -0.03], [-0.3, 0], [0.4, -0.02], [0.32, 0]],
    band: [[0.28, -0.1], [0.12, -0.2], [-0.06, -0.38]], eye: 'shut',
  },
} satisfies Record<string, Body>;

function anteater(pen: Pen, fur: Fur, body: Body, noseOver?: () => void) {
  const { look, pixel } = pen;
  const { spine, fat, nose, tail, feet, band, tailFat = 0.17 } = body;
  const [knee, joint] = body.bend ?? [-1, 1];
  const claws = lerpColor(look.ink, look.pale, 0.72);
  const hip = spine[0];
  const chest = spine[spine.length - 2];
  // Tail: a broom of long hair
  const wide = tail.map((_, i) => tailFat * [0.5, 1, 1, 0.55][i]);
  pen.limb(fur.tail, tail, wide);
  const rope = sampleLimb(tail, wide, 6);
  for (let i = 1; i < rope.length - 1; i++) {
    const [x, y, w] = rope[i];
    const [nx, ny] = rope[Math.min(rope.length - 1, i + 3)];
    const a = Math.atan2(ny - y, nx - x);
    for (const s of pixel > 90 ? [-0.92, -0.45, 0, 0.45, 0.92] : [-0.6, 0.6]) {
      const from: Dot = [x - Math.sin(a) * w * s, y + Math.cos(a) * w * s];
      pen.line(i % 2 ? light(look, fur.tail, 0.22) : deep(look, fur.tail, 0.35), 0.014, from, [from[0] + Math.cos(a) * 0.1 - Math.sin(a) * s * 0.05, from[1] + Math.sin(a) * 0.1 + Math.cos(a) * s * 0.05]);
    }
  }
  const leg = (to: Dot, from: Dot, far: boolean, fore: boolean) => {
    const color = fore ? fur.arm : fur.base;
    const tone = far ? deep(look, color, 0.22) : color;
    const mid = elbow(from, to, 0.24, 0.22, fore ? joint : knee);
    pen.limb(tone, [from, mid, to], fore ? [0.095, 0.072, 0.052] : [0.115, 0.085, 0.056]);
    if (fore) pen.limb(fur.band, [between(mid, to, 0.55), between(mid, to, 0.74)], [0.062, 0.058], 0);
    for (const k of [-0.022, 0.008, 0.038]) pen.limb(claws, [[to[0] + k, to[1] - 0.008], [to[0] + k + 0.045, to[1] + 0.012]], [0.012, 0.006], 0.008);
  };
  leg(feet[0], [hip[0] + 0.06, hip[1] + 0.02], true, false);
  leg(feet[2], [chest[0] + 0.05, chest[1] + 0.04], true, true);
  pen.limb(fur.base, spine, fat);
  // Band with its pale border, inside the body
  pen.limb(fur.edge, band, [0.05, 0.085, 0.03], 0);
  pen.limb(fur.band, band, [0.034, 0.058, 0.014], 0);
  const back = sampleLimb(spine, fat, 5);
  if (pixel > 90) for (const [x, y, w] of back.slice(1, -4)) pen.line(deep(look, fur.base, 0.3), 0.012, [x, y + w * 0.35], [x - 0.05, y + w * 0.55]);
  leg(feet[1], hip, false, false);
  leg(feet[3], [chest[0] - 0.01, chest[1] + 0.03], false, true);
  // Head and the very long nose
  const [hx, hy] = nose[0];
  const turn = Math.atan2(nose[1][1] - hy, nose[1][0] - hx);
  noseOver?.();
  pen.limb(fur.arm, [[hx - Math.cos(turn) * 0.05, hy - Math.sin(turn) * 0.05], ...nose], [0.095, 0.1, 0.066, 0.042, 0.03]);
  const tip = nose[nose.length - 1];
  pen.disc(fur.band, tip[0], tip[1], 0.024, 0.022);
  pen.at(hx, hy, 1, (p) => {
    p.ball(fur.base, -0.055, -0.095, 0.042, 0.05);
    p.disc(fur.pink, -0.052, -0.09, 0.022, 0.028);
    const eye = distinct(fur.arm, [look.ink, look.pale], 95);
    if (body.eye === 'shut') p.arc(eye, 0.015, 0.05, -0.03, 0.026, 0.1, Math.PI - 0.1);
    else {
      p.disc(look.pale, 0.05, -0.03, 0.03, 0.032);
      p.disc(look.ink, body.eye === 'aside' ? 0.034 : 0.056, -0.028, 0.018, 0.021);
    }
    p.disc(lerpColor(fur.arm, fur.pink, 0.6), 0.07, 0.03, 0.022, 0.015);
  }, turn * 0.8);
}

// ── Ants and their move ─────────

function ant(pen: Pen, color: string, x: number, y: number, size: number, step = 0) {
  pen.at(x, y, size, (p) => {
    for (const [k, dx] of [-0.24, 0, 0.24].entries()) for (const s of [-1, 1]) p.line(color, 0.07, [dx * 0.4, -0.3], [dx + s * 0.05 + 0.08 * Math.sin(step + k), -0.16], [dx * 1.5 + s * 0.09, 0]);
    p.disc(color, -0.36, -0.36, 0.27, 0.2, 0.2);
    p.disc(color, 0, -0.33, 0.16, 0.13);
    p.disc(color, 0.3, -0.42, 0.17, 0.16);
    p.stroke(color, 0.05, (c) => {
      for (const s of [0, 0.12]) {
        c.moveTo(0.36, -0.52);
        c.quadraticCurveTo(0.42 + s, -0.76, 0.58 + s, -0.72);
      }
    });
    p.disc(p.look.pale, 0.35, -0.45, 0.05);
  });
}

/** What an ant takes along; the load stands on y = 0 and one unit is one ant */
const LOADS: readonly ((pen: Pen, tones: readonly string[], line: string) => void)[] = [
  (p, [a, b], line) => { p.box(a, -0.42, -0.6, 0.84, 0.6, 0.08); p.flat(b, -0.24, -0.6, 0.1, 0.6); p.flat(b, 0.14, -0.6, 0.1, 0.6); p.arc(line, 0.08, 0, -0.62, 0.13, Math.PI, TAU); },
  (p, [, b, c], line) => { p.line(line, 0.09, [0, 0], [0, -0.7]); p.poly(c, [[-0.36, -0.6], [-0.18, -1.05], [0.18, -1.05], [0.36, -0.6]]); p.box(b, -0.2, -0.08, 0.4, 0.08); },
  (p, [a, b, c]) => { for (const [i, tone] of [a, b, c].entries()) p.box(tone, -0.4 + i * 0.04, -0.2 - i * 0.2, 0.76, 0.2, 0.03); },
  (p, [a, , c]) => { p.box(a, -0.3, -0.36, 0.6, 0.36, 0.05); for (const [x, y] of [[-0.2, -0.56], [0.04, -0.72], [0.22, -0.52]]) p.ball(c, x, y, 0.17, 0.2); },
];

// ── The rooms ─────────

interface Room {
  pen: Pen;
  look: Look;
  line: string;
  fur: Fur;
  size: number;
  tones: readonly string[];
  wood: string;
  floor: string;
  dusty: string;
  black: string;
  print: Print;
  glow: string;
}

function sofa(room: Room, x: number, y: number, w: number, color: string, part: 'back' | 'front') {
  const { pen, look, print, wood } = room;
  const soft = light(look, color, 0.45);
  pen.at(x, y, 1, (p) => {
    if (part === 'back') {
      printed(p, color, (c) => c.roundRect(-w / 2, -0.56, w, 0.42, [0.12, 0.12, 0, 0]), [-w / 2, -0.56, w / 2, -0.14], print, soft, 0.11);
      return;
    }
    for (const s of [-1, 1]) p.box(wood, s * (w / 2 - 0.05) - 0.022, -0.12, 0.044, 0.12, 0.01);
    for (const s of [-1, 0]) p.box(light(look, color, 0.16), (s * w) / 2 + (s ? 0.05 : 0), -0.31, w / 2 - 0.05, 0.12, 0.04);
    p.box(color, -w / 2 + 0.02, -0.2, w - 0.04, 0.1, 0.02);
    for (const s of [-1, 1]) {
      p.box(color, s * (w / 2) - 0.07, -0.4, 0.14, 0.31, [0.07, 0.07, 0.02, 0.02]);
      p.ball(soft, s * (w / 2), -0.35, 0.04);
    }
    p.at(-w * 0.24, -0.4, 1, (q) => q.box(room.tones[1], -0.08, -0.08, 0.16, 0.16, 0.03), 0.3);
  });
}

function vase(pen: Pen, look: Look, color: string, trim: string, x: number, y: number, h: number, turn = 0) {
  pen.at(x, y, h, (p) => {
    const trace = (c: Ctx) => {
      c.moveTo(-0.16, -1);
      c.lineTo(0.16, -1);
      c.bezierCurveTo(0.06, -0.8, 0.44, -0.66, 0.4, -0.4);
      c.bezierCurveTo(0.38, -0.14, 0.18, -0.08, 0.2, 0);
      c.lineTo(-0.2, 0);
      c.bezierCurveTo(-0.18, -0.08, -0.38, -0.14, -0.4, -0.4);
      c.bezierCurveTo(-0.44, -0.66, -0.06, -0.8, -0.16, -1);
      c.closePath();
    };
    p.form(color, trace);
    p.clip(trace, () => {
      printArea(p, 'zigzag', [-0.5, -0.6, 0.5, -0.36], trim, 0.17);
      p.flat(trim, -0.5, -0.7, 1, 0.06);
      p.flat(trim, -0.5, -0.24, 1, 0.06);
      p.disc(withAlpha(look.pale, 0.45), -0.24, -0.5, 0.05, 0.14);
    });
  }, turn);
}

/** Rugs lie on the floor, seen from above at a slant */
function rug(room: Room, x: number, y: number, w: number, color: string, print: Print) {
  const { pen, look } = room;
  const pale = light(look, color, 0.6);
  const trace = (k: number) => (c: Ctx) => {
    c.moveTo(x - w * 0.46 * k, y - 0.075 * k);
    c.lineTo(x + w * 0.46 * k, y - 0.075 * k);
    c.lineTo(x + w * 0.54 * k, y + 0.085 * k);
    c.lineTo(x - w * 0.54 * k, y + 0.085 * k);
    c.closePath();
  };
  for (const s of [-1, 1]) for (let k = 0; k < 6; k++) pen.line(pale, 0.012, [x + s * w * (0.46 + k * 0.016), y - 0.07 + k * 0.03], [x + s * w * (0.49 + k * 0.016), y - 0.066 + k * 0.03]);
  pen.form(color, trace(1));
  printed(pen, deep(look, color, 0.25), trace(0.82), [x - w * 0.5, y - 0.08, x + w * 0.5, y + 0.09], print, pale, 0.09);
}

/** The jobs of the day. The nose of the sweeping one reaches x = 0.8. */
const JOBS: readonly { path: readonly Dot[]; act: (room: Room, ants: (x: number, y: number, size: number, step?: number) => void) => void }[] = [
  { path: [[-1.4, 0.1], [-0.6, 0.06], [0.1, 0.12], [0.82, 0.02]], act: ({ pen, fur, size }) => { // Up and down the room, the small one rides along
    pen.at(0, 0, size, (p) => {
      anteater(p, fur, BODIES.sweep);
      p.at(-0.12, -0.6, 0.4, (q) => anteater(q, fur, { ...BODIES.sleep, eye: 'open', tail: [[-0.46, -0.16], [-0.64, -0.2], [-0.8, -0.1], [-0.94, 0.04]] }), -0.1);
    });
  } },
  { path: [[-0.9, 0.05], [-0.2, 0.02], [0.5, 0.04], [1.02, 0.06]], act: (room) => { // Under every sofa
    const { pen, fur, size, tones } = room;
    sofa(room, 0.34, 0, 0.92, tones[0], 'back');
    pen.at(-0.36, 0.02, size, (p) => anteater(p, fur, { ...BODIES.sweep, spine: [[-0.3, -0.42], [-0.06, -0.4], [0.16, -0.26], [0.36, -0.14]], nose: [[0.36, -0.13], [0.7, -0.08], [1, -0.05], [1.32, -0.03]], band: [[0.3, -0.06], [0.14, -0.22], [-0.06, -0.5]], feet: [[-0.2, -0.02], [-0.34, 0], [0.24, -0.02], [0.12, 0]] }));
    sofa(room, 0.34, 0, 0.92, tones[0], 'front');
    pen.at(0.98, -0.02, 1, (p) => sparks(p, room.black, 0, 0, 0.05, 4, -1.2, 0.8, 0.012));
  } },
  { path: [[-1, 0.06], [-0.6, 0.05], [-0.3, 0.05], [-0.1, 0.04]], act: ({ pen, fur, size, look, tones, black }) => { // Stuck in the vase
    pen.at(-0.1, 0, size, (p) => {
      anteater(p, fur, { ...BODIES.sit, nose: [[0.08, -0.72], [0.24, -0.76], [0.36, -0.76], [0.46, -0.74]], feet: [[0.2, -0.04], [0.16, 0], [0.42, -0.62], [0.36, -0.56]], eye: 'aside' });
      vase(p, look, tones[1], light(look, tones[1], 0.7), 0.76, -0.68, 0.56, -Math.PI / 2 - 0.04);
      for (const f of [[0.42, -0.62], [0.37, -0.56]] as Dot[]) p.ball(fur.arm, f[0], f[1], 0.045);
      sparks(p, black, 0.62, -0.72, 0.27, 4, -2.3, -0.9, 0.014);
    });
  } },
  { path: [[-0.9, 0.05], [-0.4, 0.08], [0.2, 0.1], [0.86, 0.08]], act: ({ pen, fur, size, look, wood, line }, ants) => { // Sorts ants by size
    pen.at(-0.42, 0, size, (p) => anteater(p, fur, { ...BODIES.sit, eye: 'aside' }));
    pen.box(wood, 0.12, 0.045, 0.78, 0.035, 0.008);
    pen.box(light(look, wood, 0.5), 0.12, -0.36, 0.045, 0.41, 0.006);
    for (let i = 0; i < 7; i++) pen.line(line, 0.008, [0.12, -0.31 + i * 0.05], [0.12 + (i % 2 ? 0.02 : 0.03), -0.31 + i * 0.05]);
    for (let i = 0; i < 5; i++) ants(0.24 + i * 0.1 + i * i * 0.013, 0.045, 0.05 + i * 0.021, i);
  } },
  { path: [[-1.2, 0.08], [-0.9, 0.05], [-0.7, 0.06], [-0.5, 0.05]], act: ({ pen, fur, size, look, tones, wood }) => { // Has found a cake and says nothing
    pen.box(wood, 0.3, -0.34, 0.46, 0.035, 0.01);
    for (const x of [0.35, 0.7]) pen.limb(wood, [[x, -0.31], [x, 0.02]], [0.018, 0.014]);
    const cream = lerpColor(look.pale, near(look, 350, 0.7), look.single ? 0.1 : 0.2);
    pen.ball(look.pale, 0.53, -0.355, 0.2, 0.03);
    for (const [k, w] of [0.17, 0.12].entries()) {
      const y = -0.38 - k * 0.13;
      pen.box(near(look, 28, 0.5), 0.53 - w, y - 0.12, w * 2, 0.13, 0.015);
      pen.form(cream, (c) => {
        c.moveTo(0.53 - w - 0.01, y - 0.1);
        c.lineTo(0.53 - w - 0.01, y - 0.14);
        c.lineTo(0.53 + w + 0.01, y - 0.14);
        c.lineTo(0.53 + w + 0.01, y - 0.1);
        for (let i = 0; i < 6; i++) c.arc(0.53 + w - ((i + 0.5) * w) / 3, y - 0.1, w / 6, 0, Math.PI);
        c.closePath();
      });
    }
    for (const x of [-0.07, 0, 0.07]) pen.ball(near(look, 4, 0.5), 0.53 + x, -0.66, 0.027);
    pen.at(-0.24, 0, size, (p) => {
      anteater(p, fur, { ...BODIES.sit, nose: [[0.08, -0.72], [0.28, -0.73], [0.46, -0.68], [0.62, -0.58]], eye: 'aside' });
      p.ball(cream, 0.61, -0.575, 0.04, 0.034, 0, 0.01);
    });
    void tones;
  } },
  { path: [[-0.9, 0.07], [-0.5, 0.03], [-0.1, 0.07], [0.3, 0.05]], act: ({ pen, fur, size, look, wood, glow, line, tones }) => { // The lamp needs it too
    size *= 0.76;
    const top = -0.16 - 1.24 * size;
    pen.line(line, 0.014, [0.42 * size - 0.02, top - 0.3], [0.42 * size - 0.02, top - 0.06]);
    pen.poly(tones[1], [[0.42 * size - 0.16, top + 0.06], [0.42 * size - 0.07, top - 0.08], [0.42 * size + 0.03, top - 0.08], [0.42 * size + 0.12, top + 0.06]]);
    pen.ball(glow, 0.42 * size - 0.02, top + 0.075, 0.04);
    for (const s of [-0.18, 0.12]) pen.limb(wood, [[s, -0.12], [s * 1.15, 0.02]], [0.02, 0.016]);
    pen.box(tones[0], -0.24, -0.17, 0.44, 0.05, 0.02);
    pen.at(-0.02, -0.16, size, (p) => anteater(p, fur, BODIES.reach));
    void look;
  } },
  { path: [[-1, 0.04], [-0.8, 0.08], [-0.6, 0.05], [-0.4, 0.07]], act: ({ pen, fur, size, look, black }) => { // Break. The broom is also the blanket
    pen.at(0, 0.03, size * 1.08, (p) => anteater(p, fur, BODIES.sleep));
    for (const [k, r] of [0.018, 0.027, 0.04].entries()) pen.ball(look.pale, 0.72 + k * 0.05, -0.2 - k * 0.1, r);
    void black;
  } },
  { path: [[1.3, 0.12], [0.7, 0.05], [0.2, 0.13], [-0.4, 0.04]], act: ({ pen, fur, size }) => { // Two of them have met in the middle
    pen.at(-0.42, -0.03, size * 0.72, (p) => anteater(p, fur, BODIES.sweep));
    pen.at(0.76, 0.05, size * 0.72, (p) => anteater(p, fur, { ...BODIES.sweep, eye: 'shut' }), 0, true);
  } },
];

// scheme-mode: semantic — bg tints the walls, foregrounds for paper, rugs, furniture and dust
export const anteaterVacuumDay: PatternGenerator = {
  name: 'anteater-vacuum-day',
  displayName: 'Anteater Vacuum Day',
  description:
    'Anteaters do the cleaning and leave clear paths in the dust: one goes under the sofa, one is stuck in a vase, one sorts ants by size, one has found a cake and says nothing, and the ants move out with a tiny piano.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const anteaterSize = getParam(options, paramDefs, 'anteaterSize');
    const dust = getParam(options, paramDefs, 'dust');
    const household = getParam(options, paramDefs, 'household');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.315, 56);
    const [slideX, slideY, firstJob, jobStep, firstWall] = rolls(forkRand(rand), 5);
    const stride = pick([1, 3, 5, 7], jobStep);
    const roomAt = forkPlaces(rand);
    const dustAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.013);

    const colors = look.brights;
    const line = lerpColor(ink, colors[0], 0.06);
    const black = lerpColor(ink, pale, 0.05);
    const grey = lerpColor(single ? toned(look, colors[0], 0.5) : lerpColor(near(look, 24, 0.44), lerpColor(ink, pale, 0.5), 0.55), pale, night ? 0.12 : 0.05);
    const fur: Fur = {
      base: grey,
      band: black,
      edge: pale,
      tail: lerpColor(grey, ink, 0.42),
      arm: lerpColor(grey, pale, 0.55),
      pink: single ? lerpColor(pale, ink, 0.3) : near(look, 8, 0.64),
    };
    const wood = single ? toned(look, colors[0], 0.36) : lerpColor(near(look, 26, 0.42), ink, 0.08);
    const glow = lerpColor(single ? pale : near(look, 48, 0.86), pale, 0.2);
    const across = 1.92;
    const down = 1.36;
    const [offX, offY] = [(slideX - 0.5) * across, 0.46 + (slideY - 0.5) * 0.2];

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const base = offY + row * down;
      const top = base + 0.34 - down;
      if (top > halfY || base + 0.4 < -halfY) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [c0, c1] = span(halfX, shift, across);
      for (let col = c0; col <= c1; col++) {
        const x = shift + col * across;
        const [wallRoll, printRoll, turn, thingA, thingB, rugPrint, pic] = rolls(roomAt(row, col), 7);
        const serial = col + row * 3;
        const tones = [0, 1, 2].map((k) => toned(look, colors[wrap(serial + k + Math.floor(firstWall * 7), colors.length)], single ? [0.42, 0.62, 0.3][k] : 0.5));
        const paper = colors[wrap(serial * 2 + Math.floor(wallRoll * 2 + firstWall * 7), colors.length)];
        const wall = night ? toned(look, lerpColor(bg, paper, 0.5), 0.24) : lerpColor(bg, toned(look, paper, 0.66), single ? 0.26 : 0.46);
        const mark = night ? light(look, wall, 0.14) : lerpColor(wall, pale, 0.42);
        const floor = night ? toned(look, lerpColor(bg, near(look, 30, 0.4), 0.5), 0.36) : lerpColor(pale, single ? ink : near(look, 34, 0.66), single ? 0.12 : 0.34);
        const dusty = night ? lerpColor(floor, pale, 0.5) : lerpColor(floor, ink, 0.42);
        const [left, right] = [x - across / 2, x + across / 2];
        const horizon = base - 0.27;
        printed(pen, wall, (c) => c.rect(left, top, across, horizon - top), [left, top, right, horizon], PRINTS[Math.floor(printRoll * PRINTS.length)], mark, 0.17);
        pen.box(floor, left, horizon, across, base + 0.34 - horizon);
        pen.box(lerpColor(pale, wall, 0.2), left, horizon - 0.055, across, 0.06);
        const room: Room = { pen, look, line, fur, size: anteaterSize, tones, wood, floor, dusty, black, print: pick(PRINTS, rugPrint), glow };

        // Furniture at the wall
        if (pic < household) for (const [k, dx] of [-0.3, 0.12].entries()) { // Ancestors
          const [px, py, w, h] = [x + dx, top + 0.34, 0.24, 0.3 - k * 0.05];
          pen.box(near(look, 44, night ? 0.6 : 0.66), px - w / 2 - 0.025, py - h / 2 - 0.025, w + 0.05, h + 0.05, 0.01);
          pen.box(lerpColor(tones[2], pale, 0.45), px - w / 2, py - h / 2, w, h, 0, 0.008);
          pen.clip((c) => c.rect(px - w / 2, py - h / 2, w, h), () => {
            if (k) {
              pen.disc(glow, px + 0.05, py - 0.03, 0.03);
              pen.facet(tones[0], [px - 0.13, py + 0.14], [px - 0.04, py - 0.02], [px + 0.13, py + 0.14]);
            } else pen.at(px - 0.03, py + 0.36, 0.42, (p) => anteater(p, fur, BODIES.sit));
          });
        }
        if (thingA < household) {
          const dx = left + 0.13;
          pen.box(wood, dx - 0.1, horizon + 0.05 - 0.78, 0.24, 0.78, 0.01); // Bookcase
          for (let s = 0; s < 4; s++) {
            pen.flat(deep(look, wood, 0.5), dx - 0.08, horizon + 0.05 - 0.75 + s * 0.185, 0.2, 0.155);
            for (let b = 0; b < 5; b++) pen.flat(wrap(b * 3 + s + serial, 4) ? tones[(b + s) % 3] : pale, dx - 0.075 + b * 0.037, horizon + 0.05 - 0.6 + s * 0.185 - 0.1 - ((b * 7 + s) % 3) * 0.014, 0.03, 0.1 + ((b * 7 + s) % 3) * 0.014);
          }
        } else if (thingA < household + 0.2) vase(pen, look, tones[2], pale, left + 0.14, horizon + 0.08, 0.36);
        if (thingB < household) { // Standard lamp and a plant
          const dx = right - 0.17;
          pen.limb(line, [[dx, horizon + 0.06], [dx, horizon - 0.5]], [0.012, 0.01]);
          pen.ball(line, dx, horizon + 0.06, 0.08, 0.02);
          pen.poly(tones[1], [[dx - 0.15, horizon - 0.44], [dx - 0.08, horizon - 0.64], [dx + 0.08, horizon - 0.64], [dx + 0.15, horizon - 0.44]]);
          pen.facet(glow, [dx - 0.14, horizon - 0.43], [dx + 0.14, horizon - 0.43], [dx + 0.12, horizon - 0.39], [dx - 0.12, horizon - 0.39]);
        }

        // Dust in dots, with a clean path behind the nose
        const mirror = turn < 0.5;
        const job = JOBS[wrap(serial * stride + Math.floor(firstJob * JOBS.length), JOBS.length)];
        if (rugPrint < household) rug(room, x + (mirror ? 0.2 : -0.2), base + 0.02, 0.9, tones[2], room.print);
        const gap = Math.max(0.052, 5 / unit);
        pen.clip((c) => c.rect(left, horizon + 0.01, across, 0.62), () => {
          const { ctx: canvas } = pen;
          canvas.fillStyle = dusty;
          canvas.beginPath();
          for (let j = 0; j * gap * 0.62 < 0.6; j++) for (let i = 0; i * gap < across; i++) {
            const [px, py] = [left + (i + (j % 2) * 0.5) * gap, horizon + 0.02 + j * gap * 0.62];
            const [there, big] = rolls(dustAt(row * 64 + j, col * 128 + i), 2);
            const r = gap * (0.1 + dust * 0.2) * (0.6 + big * 0.7);
            if (there > 0.35 + dust * 0.65) continue;
            canvas.moveTo(px + r, py);
            canvas.ellipse(px, py, r, r * 0.7, 0, 0, TAU);
          }
          canvas.fill();
          const path = job.path.map(([px, py]): Dot => [x + (mirror ? -px : px), base + py]);
          pen.limb(light(look, floor, 0.35), path, [0.085], 0.01);
          for (const s of [-0.04, 0.04]) pen.curve(floor, 0.012, path.map(([px, py]): Dot => [px, py + s]));
        });
        pen.at(x, base, 1, (p) => {
          p.disc(withAlpha(line, 0.2), 0, 0.03, 0.6 * anteaterSize, 0.05);
          job.act({ ...room, pen: p }, (ax, ay, s, step = 0) => ant(p, black, ax, ay, s, step));
        }, 0, mirror);
        // Fluff that hopes to be overlooked
        for (let k = 0; k < 2; k++) {
          const [a, b] = rolls(dustAt(row, col, 5 + k), 2);
          if (a > dust) continue;
          const [fx, fy] = [left + across * (k ? 0.95 : 0.03) + b * 0.04, base - 0.06 + b * 0.05];
          pen.form(dusty, (c) => starTrace(c, fx, fy - 0.05, 0.07, 11, 0.72, b * 3), 0.008);
          for (const s of [-1, 1]) {
            pen.disc(pale, fx + s * 0.022, fy - 0.06, 0.017);
            pen.disc(ink, fx + s * 0.022, fy - 0.056, 0.008);
          }
        }
        pen.box(lerpColor(pale, line, 0.3), right - 0.022, top, 0.044, horizon - top + 0.02, 0);
      }

      // The ants have packed: a long line along the front edge
      const edge = base + 0.275;
      const pace = 0.158;
      const [a0, a1] = span(halfX, shift, pace);
      for (let i = a0; i <= a1; i++) {
        const [load, lag, tone] = rolls(dustAt(row, i, 9), 3);
        const ax = shift + (i + lag * 0.2) * pace;
        const place = wrap(i, 15);
        const loads = [0, 1, 2].map((k) => toned(look, colors[wrap(Math.floor(tone * 9) + k, colors.length)], 0.52));
        if (place === 4) pen.at(ax + pace * 0.9, edge - 0.07, 0.24, (p) => { // The piano, four of them below
          p.form(black, (c) => { c.moveTo(-0.62, 0); c.lineTo(-0.62, -0.34); c.lineTo(0.3, -0.34); c.quadraticCurveTo(0.7, -0.3, 0.66, 0); c.closePath(); }, 0.05, pale);
          p.poly(black, [[-0.5, -0.36], [0.5, -0.86], [0.62, -0.78], [0.3, -0.34]]);
          p.flat(pale, -0.6, -0.16, 0.36, 0.1);
          for (let k = 0; k < 4; k++) p.flat(line, -0.55 + k * 0.085, -0.16, 0.03, 0.06);
        });
        ant(pen, black, ax, edge, place > 2 && place < 7 ? 0.085 : 0.1, i);
        if (place < 3 || place > 7) if (load < 0.62) pen.at(ax - 0.02, edge - 0.052, 0.1, (p) => LOADS[Math.floor(load * 6.4) % LOADS.length](p, loads, line), Math.sin(i * 2) * 0.08, false, 0.06);
      }
      pen.box(deep(look, wood, 0.15), -halfX - 0.1, base + 0.29, halfX * 2 + 0.2, 0.055);
    }
    ctx.restore();
  },
};
