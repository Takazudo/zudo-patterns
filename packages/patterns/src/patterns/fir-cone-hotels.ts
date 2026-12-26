import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'coneSize', label: 'Cone Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'rooms', label: 'Open Rooms', min: 0.15, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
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

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

// ── Guests. One is a unit tall, stands on y = 0 and looks to us or a little to the right. ─────────

type Bug = 'beetle' | 'ladybird' | 'ant' | 'bee' | 'caterpillar' | 'butterfly' | 'grasshopper' | 'stag';
const BUGS: readonly Bug[] = ['ladybird', 'bee', 'caterpillar', 'beetle', 'butterfly', 'ant', 'grasshopper', 'stag'];

function bugFace(pen: Pen, x: number, y: number, r: number, on: string, happy: boolean) {
  const { look } = pen;
  const dark = distinct(on, [look.ink, look.pale], 95);
  for (const s of [-1, 1]) {
    pen.disc(look.pale, x + s * r * 0.42, y - r * 0.05, r * 0.32);
    pen.disc(look.ink, x + s * r * 0.4 + r * 0.05, y - r * 0.02, r * 0.17);
  }
  if (happy) pen.disc(dark, x, y + r * 0.5, r * 0.2, r * 0.16);
  else pen.arc(dark, r * 0.12, x, y + r * 0.3, r * 0.3, 0.2 * Math.PI, 0.8 * Math.PI);
}

function insect(pen: Pen, kind: Bug, tone: string, up = false) {
  const { look } = pen;
  const ink = lerpColor(look.ink, look.pale, 0.1);
  const feeler = (x: number, y: number, r: number) => {
    for (const s of [-1, 1]) {
      pen.curve(ink, 0.026, [[x + s * r * 0.4, y - r * 0.8], [x + s * r * 0.7, y - r * 1.5], [x + s * r * 1.25, y - r * 1.75]]);
      pen.disc(ink, x + s * r * 1.25, y - r * 1.75, 0.04);
    }
  };
  const legs = (color: string, y: number, w: number) => {
    for (const s of [-1, 1]) {
      pen.limb(color, [[s * w * 0.4, y + 0.16], [s * w * 0.6, 0]], [0.034, 0.03]);
      pen.limb(color, [[s * w * 0.8, y - 0.06], up ? [s * (w + 0.2), y - 0.36] : [s * (w + 0.12), y + 0.12]], [0.034, 0.03]);
    }
  };
  if (kind === 'caterpillar') {
    const green = near(look, 90, 0.64);
    const spots: [number, number, number][] = [[-0.34, -0.14, 0.15], [-0.12, -0.16, 0.17], [0.08, -0.26, 0.18], [0.12, -0.46, 0.18]];
    for (const [i, [x, y, r]] of spots.entries()) {
      pen.ball(i % 2 ? tone : green, x, y, r);
      pen.limb(ink, [[x - 0.03, y + r * 0.7], [x - 0.03, y + r + 0.04]], [0.022, 0.022], 0);
    }
    feeler(0.1, -0.74, 0.2);
    pen.ball(green, 0.1, -0.74, 0.22, 0.2);
    bugFace(pen, 0.13, -0.74, 0.2, green, up);
    return;
  }
  if (kind === 'butterfly') for (const s of [-1, 1]) {
    pen.blob(tone, [[s * 0.06, -0.5], [s * 0.3, -0.86], [s * 0.58, -0.8], [s * 0.5, -0.46], [s * 0.44, -0.16], [s * 0.18, -0.2]]);
    pen.disc(light(look, tone, 0.6), s * 0.38, -0.64, 0.09);
    pen.disc(deep(look, tone, 0.4), s * 0.3, -0.32, 0.06);
  }
  if (kind === 'bee') for (const s of [-1, 1]) pen.ball(withAlpha(look.pale, 0.85), s * 0.34, -0.56, 0.12, 0.24, s * 0.7);
  const slim = kind === 'ant' || kind === 'butterfly' || kind === 'grasshopper';
  const body = kind === 'ant' ? lerpColor(near(look, 10, 0.34), look.ink, 0.35) : kind === 'grasshopper' ? near(look, 105, 0.6) : kind === 'bee' ? near(look, 46, 0.76) : kind === 'ladybird' ? near(look, 4, 0.5) : kind === 'butterfly' ? ink : tone;
  const [w, y, h] = [slim ? 0.13 : 0.27, -0.33, slim ? 0.24 : 0.28];
  if (kind === 'grasshopper') for (const s of [-1, 1]) pen.limb(body, [[s * 0.1, -0.24], [s * 0.34, -0.56], [s * 0.4, 0]], [0.06, 0.05, 0.028]);
  legs(kind === 'grasshopper' || kind === 'ant' ? body : ink, y, w);
  pen.ball(body, 0, y, w, h);
  if (kind === 'bee') pen.clip((c) => c.ellipse(0, y, w, h, 0, 0, TAU), () => { for (const k of [-0.42, -0.24]) pen.flat(ink, -0.4, k, 0.8, 0.09); });
  else if (kind === 'ladybird') {
    pen.line(ink, 0.028, [0, y - h], [0, y + h]);
    for (const s of [-1, 1]) for (const [dx, dy] of [[0.13, -0.1], [0.14, 0.08]]) pen.disc(ink, s * dx, y + dy, 0.05);
  } else if (kind === 'beetle' || kind === 'stag') {
    pen.line(deep(look, body, 0.5), 0.026, [0, y - h * 0.8], [0, y + h]);
    pen.arc(light(look, body, 0.6), 0.03, -0.04, y, 0.17, Math.PI * 0.95, Math.PI * 1.3);
  }
  const head = kind === 'beetle' || kind === 'ladybird' ? ink : kind === 'bee' ? light(look, body, 0.15) : kind === 'butterfly' ? light(look, tone, 0.35) : body;
  const hy = -0.72;
  if (kind === 'stag') for (const s of [-1, 1]) pen.limb(ink, [[s * 0.12, hy - 0.12], [s * 0.26, hy - 0.3], [s * 0.1, hy - 0.44]], [0.05, 0.045, 0.014]);
  else feeler(0, hy, 0.2);
  pen.ball(head, 0, hy, 0.21, 0.19);
  bugFace(pen, 0.02, hy, 0.2, head, up);
}

// ── Cones. They stand on y = 0 and are one unit high. ─────────

interface Wood {
  look: Look;
  scale: string;
  second: string;
  glow: string;
  dark: string;
}

/** Half the width of a cone at a height from the tip (0) to the foot (1) */
const girth = (t: number) => 0.33 * Math.sin(Math.min(1, 0.1 + t * 0.95) * Math.PI * 0.72) ** 0.8;
const ROWS = 6;
const TURN = Math.PI / 4.4;

interface Room {
  /** Number of the scale, from the tip */
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  front: number;
}

/** Scales in spiral rows from the tip to the foot, those at the side before those in the middle */
function scalesOf(spin: number, rows: number): Room[] {
  const result: Room[] = [];
  for (let k = 0; k < rows; k++) {
    const t = (k + 0.7) / rows;
    const w = girth(t);
    const row: Room[] = [];
    for (let j = -3; j <= 3; j++) {
      const angle = (j + (k % 2) * 0.5 + spin * 0.5 - 0.25) * TURN;
      if (Math.abs(angle) > 1.42) continue;
      const front = Math.cos(angle);
      // The rows climb to one side, as the spirals of a cone do
      row.push({ id: k * 7 + j + 3, x: Math.sin(angle) * w * 0.94, y: -1 + t * 0.97 + Math.sin(angle) * 0.05, w: w * TURN * 1.24 * (0.36 + 0.64 * front), h: (1.62 / rows) * (0.72 + t * 0.28), front });
    }
    result.push(...row.sort((a, b) => a.front - b.front));
  }
  return result;
}

const shell = (w: number, h: number, sink = 0) => (c: Ctx) => {
  c.moveTo(-w / 2, sink - h * 0.3);
  c.bezierCurveTo(-w * 0.56, sink - h * 0.78, -w * 0.2, sink - h * 0.88, 0, sink - h);
  c.bezierCurveTo(w * 0.2, sink - h * 0.88, w * 0.56, sink - h * 0.78, w / 2, sink - h * 0.3);
  c.quadraticCurveTo(w * 0.34, sink + 0.02, 0, sink + 0.03);
  c.quadraticCurveTo(-w * 0.34, sink + 0.02, -w / 2, sink - h * 0.3);
};

function plainScale(pen: Pen, wood: Wood, { w, h, id }: Room, shutters: boolean) {
  const { look } = pen;
  const base = id % 3 === 0 ? wood.second : wood.scale;
  pen.form(base, shell(w, h));
  if (w * pen.pixel < 7) return;
  pen.facet(deep(look, base, 0.26), [0, -h * 0.97], [w * 0.3, -h * 0.8], [w * 0.48, -h * 0.4], [w * 0.3, -h * 0.05], [0, 0.0]);
  pen.form(light(look, base, 0.45), (c) => {
    c.moveTo(-w * 0.4, -h * 0.62);
    c.quadraticCurveTo(-w * 0.2, -h * 0.84, 0, -h * 0.95);
    c.quadraticCurveTo(w * 0.2, -h * 0.84, w * 0.4, -h * 0.62);
    c.quadraticCurveTo(0, -h * 0.76, -w * 0.4, -h * 0.62);
  }, 0);
  if (shutters && w * pen.pixel > 24) for (const y of [0.48, 0.36, 0.24]) pen.line(deep(look, base, 0.5), 0.008, [-w * 0.24, -h * y], [w * 0.24, -h * y]);
}

interface Hotel {
  wood: Wood;
  spin: number;
  open: (id: number) => boolean;
  guest?: (pen: Pen, id: number, w: number, h: number) => void;
}

/** A cone, and on its tip a smaller one built the same way */
function cone(pen: Pen, { wood, spin, open, guest }: Hotel, level: number) {
  const { look } = pen;
  const rows = level === 0 ? ROWS : level === 1 ? 5 : 4;
  if (level < 2 && pen.pixel * 0.36 > 13) pen.at(0, -0.93, level ? 0.42 : 0.36, (p) => cone(p, { wood, spin: 1 - spin, open: (id) => open(id * 3 + 50) }, level + 1), 0, false, 0.03);
  pen.blob(deep(look, wood.scale, 0.5), Array.from({ length: 16 }, (_, i): Dot => {
    const t = i < 8 ? i / 7 : (15 - i) / 7;
    return [(i < 8 ? 1 : -1) * girth(t) * 0.92, -1 + t * 0.98];
  }));
  for (const room of scalesOf(spin, rows)) {
    const { id, x, y, w, h, front } = room;
    const lit = open(id) && front > 0.74 && (level > 0 || id > 6);
    pen.at(x, y, 1, (p) => {
      if (!lit) return plainScale(p, wood, room, level === 0 && open(id + 200));
      // The scale comes down as a balcony, and behind it is a room with light
      p.form(deep(look, wood.scale, 0.3), shell(w * 1.04, h * 1.06));
      p.form(wood.glow, shell(w * 0.84, h * 0.92, -0.015));
      if (guest) p.clip(shell(w * 0.84, h * 1.3, -0.015), () => guest(p, id, w, h));
      const base = id % 2 ? wood.second : wood.scale;
      p.form(light(look, base, 0.18), (c) => {
        c.moveTo(-w * 0.5, -h * 0.32);
        c.quadraticCurveTo(0, -h * 0.2, w * 0.5, -h * 0.32);
        c.quadraticCurveTo(w * 0.36, h * 0.03, 0, h * 0.07);
        c.quadraticCurveTo(-w * 0.36, h * 0.03, -w * 0.5, -h * 0.32);
      });
      if (w * p.pixel > 24) p.stroke(deep(look, base, 0.3), 0.01, (c) => { c.moveTo(-w * 0.36, -h * 0.17); c.quadraticCurveTo(0, -h * 0.06, w * 0.36, -h * 0.17); });
    });
  }
}

function squirrel(pen: Pen) {
  const { look } = pen;
  const red = near(look, 20, 0.5);
  pen.limb(red, [[-0.12, -0.1], [-0.44, -0.12], [-0.5, -0.56], [-0.3, -0.84], [-0.5, -0.96]], [0.06, 0.14, 0.17, 0.15, 0.05]);
  pen.limb(light(look, red, 0.3), [[-0.4, -0.2], [-0.47, -0.56], [-0.32, -0.78]], [0.04, 0.07, 0.04], 0);
  pen.blob(red, [[-0.14, -0.42], [0.06, -0.52], [0.2, -0.28], [0.16, -0.02], [-0.2, 0], [-0.26, -0.2]]);
  pen.disc(look.pale, 0.09, -0.24, 0.08, 0.15);
  pen.limb(red, [[-0.08, -0.06], [0.16, 0]], [0.09, 0.045]);
  for (const x of [0.0, 0.17]) pen.poly(red, [[x - 0.06, -0.72], [x + 0.03, -0.95], [x + 0.07, -0.7]]);
  pen.ball(red, 0.09, -0.62, 0.17, 0.15);
  pen.disc(look.pale, 0.19, -0.56, 0.085, 0.07);
  pen.disc(look.ink, 0.27, -0.6, 0.026);
  pen.disc(look.ink, 0.12, -0.66, 0.03);
  pen.arc(look.ink, 0.018, 0.2, -0.56, 0.05, 0.3, 2.2);
  pen.limb(red, [[0.06, -0.38], [0.24, -0.36], [0.32, -0.48]], [0.055, 0.045, 0.04]);
}

// scheme-mode: semantic — bg tints the wood, foregrounds for cones, needles and guests
export const firConeHotels: PatternGenerator = {
  name: 'fir-cone-hotels',
  displayName: 'Fir Cone Hotels',
  description:
    'In the hotel of the fir cone every scale is a room: a beetle at the desk hands out keys, a caterpillar has booked a long one, the top suite is a small cone with rooms of its own, and a squirrel is a danger to the house.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const coneSize = getParam(options, paramDefs, 'coneSize');
    const rooms = getParam(options, paramDefs, 'rooms');
    const guests = getParam(options, paramDefs, 'guests');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.42, 74);
    const [slideX, slideY, firstBug, firstTone] = rolls(forkRand(rand), 4);
    const coneAt = forkPlaces(rand);
    const roomAt = forkPlaces(rand);
    const branchAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.01);

    const colors = look.brights;
    const across = 0.92;
    const down = 1.62;
    const wide = halfX + 0.1;
    const [offX, offY] = [(slideX - 0.5) * across, 0.52 + (slideY - 0.5) * 0.4];
    const toneAt = (k: number, level: number) => toned(look, colors[wrap(Math.floor(firstTone * colors.length) + k, colors.length)], level);
    const airs = [0, 1].map((k) => night ? lerpColor(bg, near(look, k ? 150 : 205, 0.3), 0.36) : lerpColor(bg, near(look, k ? 140 : 200, 0.72), single ? 0.2 : 0.42));
    const needle = near(look, 145, night ? 0.4 : 0.38);
    const bark = single ? toned(look, colors[0], 0.2) : lerpColor(near(look, 24, 0.34), ink, 0.1);
    const glow = near(look, 46, 0.84);
    const browns = single ? [toned(look, colors[0], 0.4), toned(look, colors[0], 0.56)] : [near(look, 24, 0.44), near(look, 34, 0.54), lerpColor(near(look, 14, 0.44), ink, 0.08), near(look, 150, 0.5), near(look, 18, 0.55)];

    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const base = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [c0, c1] = span(halfX, shift, across);
      const air = airs[wrap(row, 2)];
      pen.flat(air, -wide, base - down + 0.2, wide * 2, down);
      // Quiet firs far behind
      for (let col = c0; col <= c1; col++) {
        const [a, size] = rolls(branchAt(row, col, 1), 2);
        const far = lerpColor(air, needle, night ? 0.28 : 0.2);
        const x = shift + (col + a * 0.5) * across;
        const h = 1 + size * 0.36;
        for (const t of [0, 0.3, 0.6]) pen.facet(far, [x, base + 0.1 - h + t * h * 0.62], [x + 0.13 + t * 0.34, base + 0.1 - h * 0.62 + t * h * 0.62], [x - 0.13 - t * 0.34, base + 0.1 - h * 0.62 + t * h * 0.62]);
      }
      // The branch that carries them
      const wave = (x: number) => base + 0.02 + 0.035 * Math.sin(x * 1.7 + row * 2);
      const needles = (front: boolean) => {
        const gap = Math.max(0.055, 3.6 / unit);
        const [n0, n1] = span(halfX, shift, gap, 3);
        const width = Math.max(0.014, 1.5 / unit);
        for (const tone of [0, 1]) pen.stroke(tone ? light(look, needle, 0.22) : needle, width, (c) => {
          for (let i = n0; i <= n1; i++) {
            if (wrap(i, 2) !== tone) continue;
            const [a, long] = rolls(branchAt(row, i, front ? 2 : 3), 2);
            const x = shift + i * gap;
            const l = 0.12 + long * 0.08;
            c.moveTo(x, wave(x));
            c.lineTo(x + 0.07 + a * 0.05, wave(x) + (front ? l : -l));
          }
        });
      };
      needles(false);
      pen.stroke(deep(look, bark, 0.6), 0.082, (c) => { for (let x = -wide; x < wide + 0.1; x += 0.1) c.lineTo(x, wave(x)); });
      pen.stroke(bark, 0.062, (c) => { for (let x = -wide; x < wide + 0.1; x += 0.1) c.lineTo(x, wave(x)); });

      for (let col = c0; col <= c1; col++) {
        const [spin, tint, lean, size, visitor, side, way] = rolls(coneAt(row, col), 7);
        const x0 = shift + (col + 0.5) * across;
        if (Math.abs(x0) > halfX + 0.8) continue;
        const scale = browns[wrap(col + row * 2 + Math.floor(tint * 2), browns.length)];
        const wood: Wood = { look, scale, second: lerpColor(scale, distinct(scale, [browns[wrap(col + row * 2 + 1, browns.length)], pale], 40), 0.4), glow, dark: deep(look, scale, 0.6) };
        const height = (1.1 + size * 0.1) * coneSize;
        const tone = (k: number) => toneAt(col + row * 3 + k, 0.52);
        pen.at(x0, wave(x0) - 0.01, height, (p) => {
          cone(p, {
            wood,
            spin,
            open: (id) => rolls(roomAt(row, col, id), 1)[0] < (id >= 200 ? 0.4 : rooms * 0.92),
            guest: (q, id, w, h) => {
              const [, kind, there, up, color] = rolls(roomAt(row, col, id), 5);
              q.at(w * 0.27, -h * 0.94, 1, (l) => l.disc(pale, 0, 0, 0.012));
              if (there > guests) return;
              const bug = BUGS[wrap(id + col * 3 + row + Math.floor(firstBug * 8) + Math.floor(kind * 2), BUGS.length)];
              q.at(0, -h * 0.02, w * 0.74, (b) => insect(b, bug, tone(Math.floor(color * 6)), up < 0.4), 0, up > 0.7, 0.05);
            },
          }, 0);
        }, (lean - 0.5) * 0.1);

        // Between the cones: arrivals, the desk, and the danger to the house
        const px = x0 + across / 2;
        const y = wave(px) - 0.02;
        if (visitor > guests * 1.04) continue;
        if (visitor < 0.2) { // The desk with the keys
          pen.at(px, y, 1, (p) => {
            p.box(bark, -0.14, -0.42, 0.28, 0.2, 0.01);
            for (let i = 0; i < 6; i++) {
              p.disc(glow, -0.09 + (i % 3) * 0.09, -0.385 + Math.floor(i / 3) * 0.085, 0.014);
              p.line(glow, 0.01, [-0.09 + (i % 3) * 0.09, -0.38 + Math.floor(i / 3) * 0.085], [-0.09 + (i % 3) * 0.09, -0.34 + Math.floor(i / 3) * 0.085]);
            }
            p.at(0, -0.05, 0.26, (b) => insect(b, 'beetle', tone(1), true), 0, false, 0.045);
            printed(p, tone(3), (c) => c.roundRect(-0.15, -0.11, 0.3, 0.12, 0.01), [-0.15, -0.11, 0.15, 0.01], 'diamonds', glow, 0.07);
            p.box(light(look, bark, 0.4), -0.17, -0.13, 0.34, 0.03, 0.008);
            p.form(glow, (c) => { c.arc(0.08, -0.13, 0.026, Math.PI, 0); c.closePath(); });
          });
        } else if (visitor < 0.36) pen.at(px, y + 0.02, 0.44, (p) => squirrel(p), 0, way < 0.5, 0.026);
        else if (visitor < 0.72) for (const k of [0, 1]) { // New guests with their cases
          const bug = BUGS[wrap(col * 5 + row * 3 + k * 3, BUGS.length)];
          pen.at(px - 0.1 + k * 0.17, y, 0.21 - k * 0.02, (p) => {
            insect(p, bug, tone(k + 1), k === 1);
            p.arc(ink, 0.04, 0.42, -0.34, 0.07, Math.PI, TAU);
            printed(p, tone(k + 4), (c) => c.roundRect(0.22, -0.33, 0.4, 0.3, 0.04), [0.22, -0.33, 0.62, -0.03], pick(PRINTS, side), pale, 0.12);
          }, 0, false, 0.045);
        } else { // Arrives by air
          pen.at(px, base - 0.72 - side * 0.3, 0.2, (p) => insect(p, way < 0.5 ? 'bee' : 'butterfly', tone(2), true), (way - 0.5) * 0.6, false, 0.045);
          pen.stroke(withAlpha(night ? pale : ink, 0.4), 0.01, (c) => { for (let i = 0; i < 5; i++) { c.moveTo(px - 0.05 - i * 0.035, base - 0.62 - side * 0.3 + i * 0.06); c.lineTo(px - 0.065 - i * 0.035, base - 0.6 - side * 0.3 + i * 0.06); } });
        }
      }
      needles(true);
    }
    ctx.restore();
  },
};
