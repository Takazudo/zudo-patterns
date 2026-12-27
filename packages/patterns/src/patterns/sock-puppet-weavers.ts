import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'loomSize', label: 'Loom Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'sockDesigns', label: 'Sock Designs', min: 4, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'weavers', label: 'Weavers', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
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

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

/** The whole numbers from the first to the last place of a row that can show */
function span(from: number, to: number, step: number, shift: number, margin = 1): number[] {
  const first = Math.floor((from - shift) / step) - margin;
  const last = Math.ceil((to - shift) / step) + margin;
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
}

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

/** The colours of `list` from a place on, clear of what lies behind first */
function turned(list: readonly string[], from: number): string[] {
  const start = wrap(Math.floor(from), list.length);
  return [...list.slice(start), ...list.slice(0, start)];
}

type Mien = Mood | 'angry' | 'worried';

/** A small face around (x, y) for things that have come alive */
function smallFace(pen: Pen, on: string, x: number, y: number, gap: number, mood: Mien, size = 1) {
  const { look } = pen;
  const line = distinct(on, [look.ink, look.pale], 90);
  const closed = mood === 'shut' || mood === 'laugh' || mood === 'sleep';
  for (const s of [-1, 1]) {
    const ex = x + s * gap;
    if (closed) pen.arc(line, 0.024 * size, ex, y + (mood === 'sleep' ? -0.02 : 0.02) * size, 0.036 * size, mood === 'sleep' ? 0 : Math.PI, mood === 'sleep' ? Math.PI : TAU);
    else pen.disc(line, ex, y, 0.027 * size, 0.037 * size);
    if (mood === 'angry') pen.line(line, 0.026 * size, [ex - s * 0.045 * size, y - 0.05 * size], [ex + s * 0.05 * size, y - 0.095 * size]);
    if (mood === 'worried') pen.line(line, 0.022 * size, [ex - s * 0.035 * size, y - 0.1 * size], [ex + s * 0.05 * size, y - 0.07 * size]);
    pen.disc(withAlpha(look.single ? line : near(look, 5, 0.58), look.single ? 0.2 : 0.5), ex + s * 0.055 * size, y + 0.07 * size, 0.034 * size, 0.022 * size);
  }
  const my = y + 0.085 * size;
  if (mood === 'open') pen.disc(line, x, my + 0.02 * size, 0.032 * size, 0.042 * size);
  else if (mood === 'laugh') pen.form(line, (c) => {
    c.arc(x, my - 0.012 * size, 0.055 * size, 0, Math.PI);
    c.closePath();
  }, 0);
  else if (mood === 'angry' || mood === 'worried') pen.arc(line, 0.022 * size, x, my + 0.045 * size, 0.045 * size, Math.PI + 0.35, TAU - 0.35);
  else if (mood === 'puff' || mood === 'sleep') pen.line(line, 0.022 * size, [x - 0.025 * size, my], [x + 0.025 * size, my]);
  else pen.arc(line, 0.022 * size, x, my - 0.03 * size, 0.05 * size, 0.3, Math.PI - 0.3);
}

/** A closed outline with straight edges */
const outline = (points: readonly Dot[]) => (c: Ctx) => {
  c.moveTo(...points[0]);
  for (const point of points.slice(1)) c.lineTo(...point);
  c.closePath();
};

/** The outline of a limb, to clip its ornament */
function tube(points: readonly Dot[], widths: readonly number[], steps = 6): (c: Ctx) => void {
  const spots = sampleLimb(points, widths, steps);
  const last = spots.length - 1;
  const sides = spots.map(([x, y, w], i): readonly [Dot, Dot] => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
    return [[x + Math.sin(turn) * w, y - Math.cos(turn) * w], [x - Math.sin(turn) * w, y + Math.cos(turn) * w]];
  });
  return outline([...sides.map(([a]) => a), ...sides.map(([, b]) => b).reverse()]);
}

// ── This pattern ─────────

interface Mill {
  look: Look;
  white: string;
  wood: string;
  yarns: readonly string[];
}

/** Knitted stripes along a tube from one end to the other. The tones run over [0, 1]. */
type Knit = (pen: Pen, box: readonly [number, number, number, number], a: string, b: string, c: string) => void;
const zigzag = (pen: Pen, color: string, x0: number, x1: number, y: number, step: number, tall: number, width: number) => pen.line(color, width, ...Array.from({ length: Math.ceil((x1 - x0) / step) + 2 }, (_, i): Dot => [x0 + i * step, y + (i % 2 ? tall : -tall)]));
const KNITS: readonly Knit[] = [
  // Broad stripes
  (pen, [x0, y0, x1, y1], a, b) => {
    for (let i = 0; y0 + i * 0.15 < y1; i++) if (i % 2) pen.flat(i % 4 === 1 ? a : b, x0, y0 + i * 0.15, x1 - x0, 0.15);
  },
  // Zigzag
  (pen, [x0, y0, x1, y1], a, b) => {
    for (let i = 0; y0 + i * 0.17 < y1 + 0.2; i++) zigzag(pen, i % 2 ? a : b, x0, x1, y0 + i * 0.17, 0.09, 0.045, 0.06);
  },
  // Dots
  (pen, [x0, y0, x1, y1], a, b) => {
    for (let j = 0; y0 + j * 0.15 < y1 + 0.1; j++) for (let i = 0; x0 + i * 0.17 < x1 + 0.1; i++) pen.disc((i + j) % 2 ? a : b, x0 + (i + (j % 2) / 2) * 0.17, y0 + j * 0.15, 0.048);
  },
  // Diamonds with a thin line
  (pen, [x0, y0, x1, y1], a, b) => {
    for (let j = 0; y0 + j * 0.2 < y1 + 0.2; j++) for (let i = 0; x0 + i * 0.22 < x1 + 0.2; i++) {
      const [x, y] = [x0 + (i + (j % 2) / 2) * 0.22, y0 + j * 0.2];
      pen.facet(j % 2 ? a : b, [x, y - 0.18], [x + 0.1, y], [x, y + 0.18], [x - 0.1, y]);
    }
  },
  // Checks
  (pen, [x0, y0, x1, y1], a, b) => {
    for (let j = 0; y0 + j * 0.13 < y1; j++) for (let i = 0; x0 + i * 0.13 < x1; i++) if ((i + j) % 2) pen.flat(j % 4 < 2 ? a : b, x0 + i * 0.13, y0 + j * 0.13, 0.13, 0.13);
  },
  // Thin stripes in pairs
  (pen, [x0, y0, x1, y1], a, b) => {
    for (let i = 0; y0 + i * 0.075 < y1; i++) if (i % 4 < 2) pen.flat(i % 4 ? a : b, x0, y0 + i * 0.075, x1 - x0, 0.045);
  },
  // Hearts
  (pen, [x0, y0, x1, y1], a, b) => {
    for (let j = 0; y0 + j * 0.2 < y1 + 0.2; j++) for (let i = 0; x0 + i * 0.22 < x1 + 0.2; i++) {
      const [x, y] = [x0 + (i + (j % 2) / 2) * 0.22, y0 + j * 0.2];
      for (const s of [-1, 1]) pen.disc((i + j) % 2 ? a : b, x + s * 0.034, y - 0.02, 0.042);
      pen.facet((i + j) % 2 ? a : b, [x - 0.07, y], [x + 0.07, y], [x, y + 0.085]);
    }
  },
  // Up and down
  (pen, [x0, y0, x1, y1], a, b) => {
    for (let i = 0; x0 + i * 0.1 < x1; i++) if (i % 2) pen.flat(i % 4 === 1 ? a : b, x0 + i * 0.1, y0, 0.06, y1 - y0);
  },
  // Steps
  (pen, [x0, y0, x1, y1], a, b) => {
    for (let j = 0; y0 + j * 0.24 < y1 + 0.2; j++) for (let i = 0; x0 + i * 0.24 < x1 + 0.2; i++) {
      const [x, y] = [x0 + i * 0.24, y0 + j * 0.24];
      pen.flat(a, x - 0.1, y, 0.2, 0.05);
      pen.flat(b, x - 0.06, y - 0.05, 0.12, 0.05);
      pen.flat(a, x - 0.025, y - 0.1, 0.05, 0.05);
    }
  },
  // Waves with dots
  (pen, [x0, y0, x1, y1], a, b) => {
    for (let j = 0; y0 + j * 0.22 < y1 + 0.2; j++) {
      pen.curve(a, 0.055, Array.from({ length: Math.ceil((x1 - x0) / 0.09) + 2 }, (_, i): Dot => [x0 + i * 0.09, y0 + j * 0.22 + (i % 2 ? 0.035 : -0.035)]));
      for (let i = 0; x0 + i * 0.18 < x1 + 0.1; i++) pen.disc(b, x0 + i * 0.18, y0 + j * 0.22 + 0.11, 0.028);
    }
  },
  // Stripes with teeth
  (pen, [x0, y0, x1, y1], a, b) => {
    for (let j = 0; y0 + j * 0.26 < y1; j++) {
      pen.flat(a, x0, y0 + j * 0.26, x1 - x0, 0.09);
      for (let i = 0; x0 + i * 0.09 < x1; i++) pen.facet(b, [x0 + i * 0.09, y0 + j * 0.26 + 0.11], [x0 + (i + 1) * 0.09, y0 + j * 0.26 + 0.11], [x0 + (i + 0.5) * 0.09, y0 + j * 0.26 + 0.2]);
    }
  },
  // Snow crystals
  (pen, [x0, y0, x1, y1], a, b) => {
    for (let j = 0; y0 + j * 0.24 < y1 + 0.2; j++) for (let i = 0; x0 + i * 0.26 < x1 + 0.2; i++) {
      const [x, y] = [x0 + (i + (j % 2) / 2) * 0.26, y0 + j * 0.24];
      for (let k = 0; k < 3; k++) pen.line(a, 0.026, polar(0.085, (k / 3) * Math.PI, x, y), polar(-0.085, (k / 3) * Math.PI, x, y));
      pen.disc(b, x, y, 0.03);
    }
  },
];

interface Yarn {
  knit: Knit;
  base: string;
  a: string;
  b: string;
  /** Heel, toe and cuff */
  end: string;
}
function yarnOf({ look, yarns, white }: Mill, knit: number, at: number, behind: string): Yarn {
  const base = distinct(behind, [wrap(at, 4) === 1 ? white : yarns[wrap(at, yarns.length)], ...turned(yarns, at + 1), white, look.ink], 60);
  const a = distinct(base, [...turned(yarns, at + 2), white, look.ink], 90);
  const b = distinct(base, [white, ...turned(yarns, at + 1), look.ink].filter((color) => color !== a), 70);
  return { knit: KNITS[knit], base, a, b, end: distinct(base, [...turned(yarns, at + 3).filter((color) => color !== a), look.ink, white], 80) };
}

type Act = 'weave' | 'heel' | 'veteran' | 'spool' | 'nap';
/**
 * A sock that lives: a long tube bent at the heel. The foot is the head and
 * looks to the right, the cuff stands on y = 0. Nearly 1.4 units tall.
 */
function sock(pen: Pen, mill: Mill, yarn: Yarn, act: Act, at: number, mood: Mien) {
  const { look, white, yarns } = mill;
  const { knit, base, a, b, end } = yarn;
  const leg: Dot[] = act === 'nap' ? [[-0.06, 0], [-0.1, -0.4], [0.02, -0.72]] : [[0, 0], [-0.07, -0.5], [0, -1.02]];
  const [hx, hy] = leg[2];
  const width = [0.24, 0.215, 0.235];
  const foot: Dot[] = [[hx - 0.02, hy - 0.02], [hx + 0.2, hy - 0.05], [hx + 0.52, hy + 0.05]];
  const wide = [0.255, 0.245, 0.2];
  pen.limb(base, leg, width);
  pen.limb(base, foot, wide);
  pen.limb(base, leg, width, 0);
  const plain = pen.pixel < 30;
  pen.clip(tube(leg, width), () => (plain ? pen.flat(a, -0.4, -0.62, 0.8, 0.2) : knit(pen, [-0.36, hy, 0.36, 0], a, b, end)));
  // Jaw and cheeks stay plain, so that the face can be read
  pen.disc(base, hx + 0.12, hy + 0.02, 0.26, 0.24);
  pen.clip(tube(foot, wide), () => {
    pen.disc(end, hx + 0.7, hy + 0.08, 0.26, 0.4);
    pen.disc(end, hx - 0.26, hy - 0.05, 0.13, 0.26);
  });
  pen.curve(deep(look, base, 0.55), 0.03, [[hx + 0.68, hy + 0.13], [hx + 0.46, hy + 0.12], [hx + 0.3, hy + (mood === 'angry' || mood === 'worried' ? 0.15 : 0.06)]]);
  // The cuff
  pen.box(end, -0.28, -0.16, 0.56, 0.2, 0.05);
  if (!plain) for (let k = 0; k < 6; k++) pen.line(deep(look, end, 0.4), 0.02, [-0.22 + k * 0.09, -0.13], [-0.22 + k * 0.09, 0.01]);
  // Button eyes
  const button = distinct(base, [white, look.ink, ...yarns], 90);
  const hole = distinct(button, [look.ink, look.pale], 90);
  for (const [k, x] of [0.06, 0.32].entries()) {
    const [ex, ey] = [hx + x, hy - 0.17 + k * 0.02];
    if (mood === 'sleep' || mood === 'shut') pen.arc(distinct(base, [look.ink, look.pale], 90), 0.035, ex, ey, 0.07, mood === 'sleep' ? 0.1 : Math.PI, mood === 'sleep' ? Math.PI - 0.1 : TAU);
    else {
      pen.ball(button, ex, ey, 0.095, 0.095, 0, 0.02);
      for (const [dx, dy] of [[-0.03, -0.03], [0.03, -0.03], [-0.03, 0.03], [0.03, 0.03]]) pen.disc(hole, ex + dx, ey + dy, 0.017);
    }
  }
  // A tuft of wool
  const tuft = distinct(base, [yarns[wrap(at + 2, yarns.length)], end], 60);
  if (wrap(at, 3) === 0) for (const k of [-1, 0, 1]) pen.limb(tuft, [[hx + 0.08, hy - 0.24], [hx + 0.08 + k * 0.09, hy - 0.4]], [0.03, 0.045]);
  else if (wrap(at, 3) === 1) {
    pen.form(end, (c) => {
      c.moveTo(hx - 0.14, hy - 0.2);
      c.bezierCurveTo(hx - 0.1, hy - 0.52, hx + 0.3, hy - 0.54, hx + 0.34, hy - 0.26);
      c.quadraticCurveTo(hx + 0.1, hy - 0.32, hx - 0.14, hy - 0.2);
    });
    pen.ball(white, hx + 0.1, hy - 0.46, 0.07);
  }
  if (act === 'veteran') {
    // The hole from the war with the big toe
    pen.ball(deep(look, base, 0.75), -0.06, -0.5, 0.11, 0.12);
    pen.poly(distinct(base, [yarns[wrap(at + 3, yarns.length)], white], 70), [[0.06, -0.36], [0.24, -0.32], [0.2, -0.16], [0.03, -0.2]]);
    for (const s of [-1, 1]) for (const k of [-1, 0, 1]) pen.line(white, 0.02, [-0.06 + s * 0.09, -0.5 + k * 0.07], [-0.06 + s * 0.16, -0.5 + k * 0.09]);
  }
}
/** Arms are thin threads with mittens */
const thread = (pen: Pen, color: string, from: Dot, to: Dot, bend: number) => {
  const mid: Dot = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2 + bend];
  pen.limb(color, [from, mid, to], [0.05, 0.042, 0.04]);
  pen.ball(color, ...to, 0.07);
};

function ball(pen: Pen, { look }: Mill, color: string, x: number, y: number, r: number) {
  pen.ball(color, x, y - r, r);
  pen.clip((c) => c.arc(x, y - r, r, 0, TAU), () => {
    for (const k of [-0.5, 0, 0.5]) {
      pen.curve(deep(look, color, 0.35), r * 0.12, [[x - r, y - r + k * r], [x + k * r * 0.5, y - r * 1.4 + k * r], [x + r, y - r * 0.6 + k * r]]);
      pen.curve(light(look, color, 0.35), r * 0.1, [[x + k * r, y - r * 2], [x + k * r * 1.4 + r * 0.2, y - r], [x + k * r, y]]);
    }
  });
}
function spool(pen: Pen, { wood, look }: Mill, color: string, x: number, y: number) {
  pen.box(color, x - 0.1, y - 0.36, 0.2, 0.3, 0.03);
  for (let k = 0; k < 4; k++) pen.line(deep(look, color, 0.35), 0.018, [x - 0.1, y - 0.31 + k * 0.07], [x + 0.1, y - 0.28 + k * 0.07]);
  for (const dy of [-0.42, -0.08]) pen.box(wood, x - 0.14, y + dy, 0.28, 0.08, 0.02);
}

const PITCH = 3.5;
const ROW = 2.5;
const BAND = 1.06;

// scheme-mode: semantic
export const sockPuppetWeavers: PatternGenerator = {
  name: 'sock-puppet-weavers',
  displayName: 'Sock Puppet Weavers',
  description:
    'The socks weave socks, so that the family will not die out: a heel is the hardest part, a hole tells of the war with the big toe, the loom is a radiator, and one is still only a cuff.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const loomSize = getParam(options, paramDefs, 'loomSize');
    const sockDesigns = getParam(options, paramDefs, 'sockDesigns');
    const weavers = getParam(options, paramDefs, 'weavers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.172 * loomSize, 36);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.024);
    const place = forkPlaces(rand);
    const designs = deckOf(rand, KNITS.length);
    const [shiftX, shiftY, hue, start] = rolls(forkRand(rand), 4);

    const mill: Mill = {
      look,
      white: lerpColor(pale, '#ffffff', single ? 0 : 0.35),
      wood: single ? lerpColor(ink, pale, 0.4) : near(look, 28, 0.44),
      yarns: single ? [0.9, 0.1, 0.55].map((by) => lerpColor(ink, pale, by)) : turned(look.brights.map((color) => toned(look, color, 0.48)), hue * 8),
    };
    const { white, wood, yarns } = mill;
    const wall = single ? lerpColor(ink, pale, night ? 0.18 : 0.74) : night ? lerpColor(bg, near(look, 200, 0.36), 0.5) : lerpColor(near(look, 170, 0.8), bg, 0.45);
    const stripe = lerpColor(wall, night ? ink : white, night ? 0.28 : 0.45);
    const floor = single ? lerpColor(ink, pale, night ? 0.3 : 0.56) : lerpColor(near(look, 30, night ? 0.36 : 0.62), wall, 0.12);
    const metal = lerpColor(white, single ? ink : near(look, 210, 0.5), 0.16);
    const knitAt = (at: number) => designs[wrap(at, Math.round(sockDesigns))];

    const [sx, sy] = [shiftX * PITCH, shiftY * ROW];
    for (const row of span(-hy, hy, ROW, sy, 1)) {
      const foot = sy + row * ROW;
      const lean = sx + wrap(row, 2) * PITCH * 0.5;
      const top = foot - ROW + 0.3;
      pen.flat(wall, -hx, top, hx * 2, ROW);
      for (const i of span(-hx, hx, 0.7, lean, 0)) pen.flat(stripe, lean + i * 0.7, top, 0.35, ROW);
      pen.flat(floor, -hx, foot - 0.2, hx * 2, 0.5);
      pen.flat(deep(look, floor, 0.3), -hx, foot - 0.24, hx * 2, 0.05);

      // One long web runs from loom to loom; every loom gives it another design
      const cols = span(-hx, hx, PITCH, lean, 1);
      const webTop = foot - 1.72;
      const sag = (x: number) => Math.sin(((x - lean) / PITCH) * TAU - Math.PI / 2) * 0.5 + 0.5;
      const web = (dy: number, from: number, to: number) => Array.from({ length: 17 }, (_, k): Dot => {
        const x = mix(from, to, k / 16);
        return [x, webTop + dy + sag(x) * 0.2];
      });
      for (const col of cols) {
        const x = lean + col * PITCH;
        if (!see(x + PITCH / 2, foot - 1.2, 2.6)) continue;
        const at = col * 5 + row * 3 + Math.floor(start * 60);
        // Paler than the socks in front of it
        const strong = yarnOf(mill, knitAt(at), at, wall);
        const calm = (color: string, by: number) => lerpColor(color, stripe, by);
        const cloth: Yarn = { ...strong, base: calm(strong.base, 0.62), a: calm(strong.a, 0.42), b: calm(strong.b, 0.62), end: calm(strong.end, 0.3) };
        const shape = outline([...web(0, x, x + PITCH), ...web(BAND, x, x + PITCH).reverse()]);
        pen.form(cloth.base, shape);
        pen.clip(shape, () => {
          pen.at(x, webTop, 1.75, (p) => cloth.knit(p, [0, 0.02, PITCH / 1.75, 0.76], cloth.a, cloth.b, cloth.end), 0, false, 0);
          for (const dy of [0.05, BAND - 0.05]) pen.line(cloth.end, 0.09, ...web(dy, x, x + PITCH));
        });
      }
      for (const col of cols) {
        const x = lean + col * PITCH;
        if (!see(x, foot - 1, 2.6)) continue;
        const own = rolls(place(col, row), 10);
        const at = col * 7 + row * 11 + Math.floor(start * 90);
        // The radiator is the loom, the web hangs over it
        const warp = yarns[wrap(at, yarns.length)];
        pen.limb(metal, [[x + 0.72, foot - 0.3], [x + 0.96, foot - 0.3], [x + 0.98, foot + 0.05]], [0.05, 0.05, 0.05]);
        pen.ball(yarns[wrap(at + 1, yarns.length)], x + 0.84, foot - 0.32, 0.11);
        for (let k = 0; k < 6; k++) {
          const px = x - 0.75 + k * 0.255;
          pen.box(metal, px, foot - 1.0, 0.225, 1.02, 0.1);
          pen.line(lerpColor(metal, ink, 0.25), 0.03, [px + 0.165, foot - 0.86], [px + 0.165, foot - 0.14]);
        }
        for (const s of [-1, 1]) pen.box(wood, x + s * 0.8 - 0.06, foot - 2.0, 0.12, 2.04, 0.03);
        pen.box(wood, x - 0.96, foot - 2.0, 1.92, 0.13, 0.05);
        pen.flat(lerpColor(wood, ink, 0.45), x - 0.76, foot - 1.9, 1.52, 0.96);
        for (let k = 0; k < 15; k++) pen.line(k % 2 ? white : warp, 0.02, [x - 0.68 + k * 0.097, foot - 1.88], [x - 0.68 + k * 0.097, foot - 0.94]);
        // The new sock on the loom, still open at the end
        const fresh = yarnOf(mill, knitAt(at + 5), at + 2, metal);
        const part = wrap(at, 4);
        const long = part === 0 ? 0.24 : part === 1 ? 0.56 : 0.78;
        const [cx, cy] = [x, foot - 1.74];
        const half: Dot[] = [[-0.27, 0], [0.27, 0], [0.27, long], [-0.27, long]];
        pen.poly(fresh.base, half.map(([dx, dy]): Dot => [cx + dx, cy + dy]));
        pen.clip(outline(half.map(([dx, dy]): Dot => [cx + dx, cy + dy])), () => {
          fresh.knit(pen, [cx - 0.3, cy + 0.16, cx + 0.3, cy + long], fresh.a, fresh.b, fresh.end);
          pen.flat(fresh.end, cx - 0.3, cy, 0.6, 0.16);
        });
        if (part >= 2) {
          // The heel, the hardest part
          pen.limb(fresh.base, [[cx, cy + long], [cx + 0.34, cy + long + 0.06]], [0.27, 0.2]);
          pen.disc(fresh.end, cx - 0.12, cy + long + 0.08, 0.15, 0.17);
        }
        if (part < 2) for (let k = 0; k < 6; k++) pen.line(fresh.end, 0.024, [cx - 0.24 + k * 0.095, cy + long], [cx - 0.25 + k * 0.1, cy + long + 0.12]);
        if (part === 0) smallFace(pen, fresh.end, cx, cy + 0.07, 0.09, 'smile', 0.9);
        pen.box(wood, x - 0.74, cy + long + 0.12, 1.48, 0.07, 0.03);

        // Two at each loom, one sits between the looms
        const seats = [[-1.2, 1, 0], [1.2, -1, 1]] as const;
        for (const [dx, s, k] of seats) {
          if (own[k] >= weavers) continue;
          const kind = wrap(at + k * 2, 5);
          const act: Act = kind === 1 ? 'veteran' : 'weave';
          const yarn = yarnOf(mill, knitAt(at + k * 3 + 1), at + k * 2 + 1, wall);
          const mood: Mien = part >= 2 && k === 0 ? 'worried' : own[3 + k] < 0.3 ? 'shut' : own[3 + k] < 0.4 ? 'angry' : 'smile';
          pen.at(x + dx, foot + 0.2, 1.14, (p) => {
            thread(p, yarn.end, [0.1, -0.62], [0.52, -0.96], -0.05);
            sock(p, mill, yarn, act, at + k, mood);
            thread(p, yarn.end, [0.04, -0.5], [0.56, -0.7], 0.12);
            if (k === 0) {
              // The shuttle
              p.at(0.62, -0.72, 1, (q) => {
                q.blob(wood, [[-0.24, 0], [0, -0.085], [0.24, 0], [0, 0.085]]);
                q.disc(warp, 0, 0, 0.09, 0.045);
              }, -0.12);
            } else {
              for (const n of [-1, 1]) p.line(wood, 0.035, [0.4, -0.72 + n * 0.12], [0.82, -0.72 - n * 0.16]);
            }
          }, 0, s < 0, 0.024);
        }
        const gap = x + PITCH / 2;
        const thing = wrap(at, 3);
        const tones = [0, 1, 2].map((k) => distinct(floor, [...turned(yarns, at + k), white], 60));
        if (own[5] < weavers && thing !== 2) {
          const yarn = yarnOf(mill, knitAt(at + 4), at + 5, wall);
          if (thing === 0) {
            // Still only a cuff, on a cushion
            pen.ball(tones[1], gap, foot + 0.08, 0.36, 0.12);
            pen.box(yarn.base, gap - 0.23, foot - 0.24, 0.46, 0.28, 0.06);
            for (let k = 0; k < 5; k++) pen.line(yarn.a, 0.03, [gap - 0.16 + k * 0.08, foot - 0.22], [gap - 0.16 + k * 0.08, foot - 0.15]);
            smallFace(pen, yarn.base, gap, foot - 0.08, 0.1, 'open', 1.2);
          } else {
            pen.at(gap - 0.14, foot + 0.24, 0.66, (p) => {
              sock(p, mill, yarn, 'nap', at, 'sleep');
            }, 0, own[6] < 0.5);
            ball(pen, mill, tones[0], gap + 0.32, foot + 0.24, 0.15);
          }
        } else for (const [k, [dx, dy, r]] of ([[-0.2, 0.1, 0.17], [0.16, 0.1, 0.19], [-0.02, -0.17, 0.15]] as const).entries()) ball(pen, mill, tones[k], gap + dx, foot + dy, r);
        if (own[7] < 0.7) spool(pen, mill, tones[2], x + (own[8] < 0.5 ? -0.42 : 0.4), foot + 0.24);
        // A thread wanders to the next loom
        pen.curve(tones[0], 0.035, [[x + 0.3, foot + 0.14], [x + 0.9, foot + 0.27], [x + 1.4, foot + 0.12], [gap + 0.3, foot + 0.2]]);
      }
    }
    ctx.restore();
  },
};
