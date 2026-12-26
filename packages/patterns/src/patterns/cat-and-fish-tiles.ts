import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'catPlans', label: 'Cat Plans', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'fishPlans', label: 'Fish Plans', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.75 }),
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

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

// ── Outlines that fit together ─────────

type Corner = readonly [x: number, y: number, sharp?: 1];
const shifted = (corners: readonly Corner[], dx: number, dy: number): Corner[] => corners.map(([x, y, sharp]) => [x + dx, y + dy, sharp]);
const backwards = (corners: readonly Corner[]) => [...corners].reverse();

/** A closed outline, smooth between its sharp corners */
function outlineOf(corners: readonly Corner[], steps = 8): Dot[] {
  const first = corners.findIndex(([, , sharp]) => sharp);
  const loop = [...corners.slice(first), ...corners.slice(0, first + 1)];
  const result: Dot[] = [];
  let run: Corner[] = [loop[0]];
  for (const corner of loop.slice(1)) {
    run.push(corner);
    if (!corner[2]) continue;
    result.push(...sampleLimb(run.map(([x, y]): Dot => [x, y]), [0], steps).slice(0, -1).map(([x, y]): Dot => [x, y]));
    run = [corner];
  }
  return result;
}
const traceStraight = (ctx: Ctx, points: readonly Dot[], dx = 0, dy = 0) => {
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x + dx, y + dy) : ctx.moveTo(x + dx, y + dy)));
  ctx.closePath();
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

// ── The two tiles ─────────

/** Cats repeat at (WIDE, 0). Every second row is turned by half, about the corners of the tiles. */
const WIDE = 2;
const HIGH = 1;

/** Back and ears of a cat. Turned about (1, 0) it is the back of a fish: its fin stands between two ears. */
const TOP: readonly Corner[] = [[0, 0, 1], [0.1, -0.07], [0.24, -0.09], [0.35, -0.03, 1], [0.38, -0.2], [0.45, -0.34, 1], [0.54, -0.2], [0.62, -0.12, 1], [0.74, -0.12, 1], [0.82, -0.2], [0.91, -0.34, 1], [0.97, -0.16], [1, 0, 1]];

/** Two folded paws. Turned about (1, 1) it is the belly of a fish, with a small fin. */
const BOTTOM: readonly Corner[] = [[0, 1, 1], [0.12, 1.09], [0.3, 1.12], [0.44, 1.05], [0.52, 0.89, 1], [0.6, 1.05], [0.74, 1.11], [0.9, 1.08], [1, 1, 1]];

/** The tail of a fish in the back of a cat */
const TAIL: readonly Corner[] = [[0, 0, 1], [-0.1, 0.14], [-0.2, 0.27], [-0.2, 0.41, 1], [-0.02, 0.36], [0.13, 0.22, 1], [0.12, 0.38], [0.05, 0.5, 1], [0.12, 0.64], [0.12, 0.8, 1], [-0.02, 0.66], [-0.2, 0.6, 1], [-0.2, 0.74], [-0.09, 0.86], [0, 1, 1]];

/** Cheek of a cat, mouth of a fish */
const FACE: readonly Corner[] = [[1, 0, 1], [0.995, 0.14], [0.99, 0.28], [0.94, 0.41], [0.88, 0.5, 1], [0.91, 0.56, 1], [0.87, 0.62, 1], [0.93, 0.78], [1, 0.9], [1, 1, 1]];

const halfTurn = (corners: readonly Corner[], x: number, y: number): Corner[] => corners.map(([a, b, sharp]) => [2 * x - a, 2 * y - b, sharp]);
const CAT_CORNERS = [...TOP, ...FACE.slice(1), ...backwards(BOTTOM).slice(1), ...backwards(TAIL).slice(1, -1)];
const FISH_CORNERS = [...backwards(halfTurn(TOP, 1, 0)), ...shifted(TAIL, WIDE, 0).slice(1), ...halfTurn(BOTTOM, 1, 1).slice(1), ...backwards(FACE).slice(1, -1)];

/** Smooth ones, and coarser ones for small tiles */
const CATS = [7, 3].map((steps) => outlineOf(CAT_CORNERS, steps));
const FISH = [7, 3].map((steps) => outlineOf(FISH_CORNERS, steps));

type Mood = 'smile' | 'shut' | 'open' | 'up' | 'sour' | 'sly';

interface Fur {
  base: string;
  mark: string;
  muzzle: string;
  line: string;
  lip: string;
  wool: string;
  wool2: string;
}

function eyes(pen: Pen, x: number, y: number, gap: number, mood: Mood, line: string, iris: string, r = 0.055) {
  const { look } = pen;
  const ink = toned(look, look.ink, 0.04);
  for (const s of [-1, 1]) {
    const ex = x + s * gap;
    if (mood === 'shut') pen.arc(line, 0.026, ex, y - 0.015, r * 0.9, 0.15, Math.PI - 0.15);
    else if (mood === 'sour') pen.line(line, 0.026, [ex - s * r, y - 0.035], [ex + s * r * 0.8, y], [ex - s * r, y + 0.035]);
    else {
      pen.ball(iris, ex, y, r, r * 1.08, 0, 0.018);
      pen.disc(ink, ex + (mood === 'sly' ? 0.022 : 0), y + (mood === 'up' ? -0.02 : 0.004), r * 0.42, r * 0.74);
      pen.disc(look.pale, ex - r * 0.22, y - r * 0.4, r * 0.2);
    }
  }
}

function drawCat(pen: Pen, fur: Fur, plan: number, mood: Mood, dress: number, iris: string) {
  const { look } = pen;
  const { base, mark, muzzle, line, lip, wool, wool2 } = fur;
  const fold = deep(look, base, 0.5);
  pen.flat(base, -0.35, -0.45, 1.6, 1.7);
  if (plan === 1) for (const [x, y, t] of [[-0.06, 0.12, 0.5], [0.06, 0.06, 0.7], [0.2, 0.02, 1.1], [-0.14, 0.24, 0.2]]) pen.limb(mark, [[x, y], polar(0.2, t, x, y)], [0.036, 0.01], 0);
  else if (plan === 2) for (const [x, y, rx, ry] of [[0.06, 0.04, 0.2, 0.16], [0.02, 0.92, 0.22, 0.13], [0.98, 0.98, 0.16, 0.14]]) pen.disc(mark, x, y, rx, ry, 0.4);
  else if (plan === 3) for (const [x, y] of [[-0.12, 0.2], [0.02, 0.1], [0.16, 0.0], [0.24, 0.3], [0.1, 0.94], [-0.1, 0.84]]) pen.arc(mark, 0.034, x, y, 0.045, 0, 5);
  // A jumper with a fish on it, a tape for the diet
  if (dress === 1) {
    const body: Dot[] = [[-0.3, 0.02], [0.2, -0.14], [0.36, 0.3], [0.3, 0.52], [0.42, 0.78], [0.3, 1.0], [-0.3, 1.0]];
    pen.facet(wool, ...body);
    for (const y of [0.12, 0.88]) for (let i = 0; i < 6; i++) pen.facet(wool2, [-0.22 + i * 0.11, y + 0.04], [-0.165 + i * 0.11, y - 0.05], [-0.11 + i * 0.11, y + 0.04]);
    for (const [x, y] of [[0.24, 0.32], [0.2, 0.7], [0.0, 0.24]]) {
      pen.disc(wool2, x, y, 0.062, 0.04);
      pen.facet(wool2, [x + 0.04, y], [x + 0.11, y - 0.045], [x + 0.11, y + 0.045]);
      pen.disc(wool, x - 0.03, y - 0.01, 0.01);
    }
    pen.curve(deep(look, wool, 0.35), 0.05, [[0.34, 0.06], [0.33, 0.3], [0.32, 0.5]]);
  } else if (dress === 2) {
    pen.curve(deep(look, wool, 0.6), 0.115, [[0.14, -0.14], [0.22, 0.3], [0.24, 0.6], [0.3, 1.16]]);
    pen.curve(wool, 0.085, [[0.14, -0.14], [0.22, 0.3], [0.24, 0.6], [0.3, 1.16]]);
    for (let i = 0; i < 11; i++) pen.line(wool2, 0.02, [0.13 + i * 0.012, -0.04 + i * 0.11], [0.19 + i * 0.012, -0.045 + i * 0.11]);
  }
  // Curled up: haunch and the tail that comes round to the front
  pen.curve(fold, 0.026, [[0.16, 0.86], [0.06, 0.72], [0.12, 0.5], [0.3, 0.5]]);
  const tail: Dot[] = [[-0.12, 0.8], [0.06, 1.0], [0.34, 1.0], [0.6, 0.9], [0.74, 0.8]];
  pen.limb(base, tail, [0.07, 0.085, 0.085, 0.08, 0.06], 0.026);
  if (plan > 0) for (const [x, y] of [[0.2, 1.02], [0.36, 1.0], [0.52, 0.94]]) pen.limb(plan === 2 ? base : mark, [[x - 0.02, y - 0.075], [x + 0.02, y + 0.075]], [0.024, 0.024], 0);
  pen.limb(plan === 2 ? mark : muzzle, [tail[3], tail[4]], [0.078, 0.06], 0);
  // A paw under the chin
  pen.limb(base, [[0.98, 0.78], [0.9, 0.7], [0.78, 0.66]], [0.1, 0.085, 0.075], 0.026);
  for (const y of [0.63, 0.68]) pen.line(fold, 0.016, [0.72, y], [0.77, y + 0.005]);
  // The head
  const hx = 0.68;
  const skull: Dot[] = [[hx - 0.36, -0.02], [hx - 0.25, -0.12], [hx, -0.16], [hx + 0.25, -0.12], [hx + 0.36, 0.02], [hx + 0.37, 0.22], [hx + 0.27, 0.42], [hx, 0.5], [hx - 0.27, 0.42], [hx - 0.38, 0.22]];
  pen.stroke(fold, 0.034, (c) => traceSmooth(c, skull));
  pen.blob(base, skull, 0);
  pen.clip((c) => traceSmooth(c, skull), () => {
    if (plan === 1 || plan === 3) for (const x of [-0.1, 0, 0.1]) pen.limb(mark, [[hx + x * 1.1, -0.2], [hx + x * 0.8, 0.0]], [0.032, 0.01], 0);
    if (plan === 1) for (const s of [-1, 1]) for (const y of [0.16, 0.25]) pen.limb(mark, [[hx + s * 0.4, y], [hx + s * 0.24, y + 0.02]], [0.024, 0.008], 0);
    if (plan === 2) pen.disc(mark, hx - 0.2, 0.0, 0.24, 0.24, 0.3);
    if (plan === 4) pen.disc(mark, hx, 0.3, 0.24, 0.2);
  });
  for (const s of [-1, 1]) {
    pen.facet(base, [hx + s * 0.32, 0.02], [hx + s * 0.23, -0.36], [hx + s * 0.05, -0.08]);
    pen.facet(plan === 4 ? mark : lerpColor(base, look.single ? look.pale : near(look, 355, 0.66), 0.6), [hx + s * 0.265, -0.04], [hx + s * 0.225, -0.27], [hx + s * 0.12, -0.1]);
  }
  const under = plan === 2 ? distinct(mark, [line, look.pale], 80) : line;
  eyes(pen, hx, 0.13, 0.155, mood, mood === 'sour' || mood === 'shut' ? under : line, iris);
  if (plan !== 4) for (const s of [-1, 1]) pen.disc(muzzle, hx + s * 0.06, 0.31, 0.082, 0.068);
  const lips = plan === 4 ? distinct(mark, [toned(look, look.ink, 0.04), look.pale], 90) : lip;
  pen.facet(lips, [hx - 0.04, 0.235], [hx + 0.04, 0.235], [hx, 0.28]);
  if (mood === 'open') pen.disc(lips, hx, 0.36, 0.035, 0.045);
  else for (const s of [-1, 1]) pen.arc(lips, 0.021, hx + s * 0.042, 0.3, 0.042, s < 0 ? 0.2 : 0.5, s < 0 ? Math.PI - 0.5 : Math.PI - 0.2);
  for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(line, 0.012, [hx + s * 0.15, 0.31 + k * 0.022], [hx + s * 0.33, 0.29 + k * 0.05]);
}

interface Scale {
  base: string;
  mark: string;
  fin: string;
  belly: string;
  line: string;
}

/** The fish looks to the left. Its middle is (1.36, 0.5). */
function drawFish(pen: Pen, fish: Scale, plan: number, mood: Mood, whiskers: boolean) {
  const { look } = pen;
  const { base, mark, fin, belly, line } = fish;
  pen.flat(base, 0.7, -0.2, 1.7, 1.5);
  if (plan === 1) for (const x of [1.44, 1.6, 1.74]) pen.curve(mark, 0.075, [[x, 0], [x + 0.05, 0.3], [x + 0.05, 0.65], [x, 1]]);
  else if (plan === 2) pen.stroke(mark, 0.028, (c) => {
    for (let j = 0; j < 9; j++) for (let i = 0; i < 6; i++) {
      const [x, y] = [1.42 + i * 0.12 + (j % 2) * 0.06, 0.08 + j * 0.105];
      c.moveTo(x - 0.02, y - 0.055);
      c.arc(x, y, 0.06, -1.9, 1.9);
    }
  });
  else if (plan === 3) for (const [x, y, r] of [[1.5, 0.3, 0.06], [1.66, 0.42, 0.05], [1.48, 0.5, 0.045], [1.6, 0.6, 0.06], [1.46, 0.72, 0.05], [1.34, 0.22, 0.045], [1.72, 0.56, 0.03], [1.36, 0.82, 0.035]]) pen.disc(mark, x, y, r);
  else if (plan === 4) for (const x of [1.46, 1.6, 1.74]) pen.line(mark, 0.05, ...Array.from({ length: 11 }, (_, i): Dot => [x + (i % 2) * 0.07, 0 + i * 0.1]));
  else if (plan === 5) for (const y of [0.26, 0.42, 0.58, 0.74]) pen.curve(mark, 0.055, [[1.38, y], [1.6, y + (0.5 - y) * 0.2], [1.85, 0.5 + (y - 0.5) * 0.3]]);
  else if (plan === 6) for (const [x, y] of [[1.46, 0.3], [1.62, 0.44], [1.46, 0.6], [1.6, 0.68]]) for (let k = 0; k < 5; k++) pen.disc(mark, ...polar(0.042, (k / 5) * TAU, x, y), 0.026);
  pen.blob(belly, [[0.9, 0.7], [1.1, 0.78], [1.4, 0.84], [1.6, 0.8], [1.5, 1.05], [1, 1.05]], 0);
  // Fins with rays
  pen.facet(fin, [1.18, -0.1], [1.52, -0.1], [1.5, 0.12], [1.42, 0.19], [1.32, 0.17], [1.24, 0.2]);
  pen.facet(fin, [1.4, 1.2], [1.42, 0.92], [1.52, 0.9], [1.58, 1.2]);
  pen.facet(fin, [1.86, 0.3], [2.3, 0.1], [2.3, 0.9], [1.86, 0.72], [1.9, 0.5]);
  for (const [a, b] of [[0.42, 0.3], [0.5, 0.5], [0.58, 0.72]]) pen.line(deep(look, fin, 0.4), 0.022, [1.92, a], [2.1, b]);
  for (const x of [1.3, 1.38, 1.46]) pen.line(deep(look, fin, 0.4), 0.018, [x, 0.08], [x + 0.01, 0.14]);
  // Gill, side fin
  pen.arc(deep(look, base, 0.5), 0.028, 1.1, 0.52, 0.28, -0.95, 1.05);
  pen.blob(fin, [[1.36, 0.56], [1.5, 0.48], [1.62, 0.56], [1.58, 0.68], [1.46, 0.7]], 0.024);
  for (const [a, b] of [[1.58, 0.56], [1.56, 0.64]]) pen.line(deep(look, fin, 0.4), 0.018, [1.44, 0.59], [a, b]);
  // The face
  const ink = toned(look, look.ink, 0.04);
  if (mood === 'shut') pen.arc(line, 0.03, 1.14, 0.42, 0.08, Math.PI + 0.15, TAU - 0.15);
  else {
    pen.ball(look.pale, 1.14, 0.42, 0.112, 0.115, 0, 0.026);
    pen.disc(ink, 1.14 + (mood === 'up' ? 0.01 : -0.03), 0.42 + (mood === 'up' ? -0.035 : 0.01), 0.055, 0.062);
    pen.disc(look.pale, 1.13, 0.39, 0.018);
    if (mood === 'sly') pen.form(base, (c) => c.arc(1.14, 0.42, 0.118, Math.PI, TAU), 0.024);
  }
  pen.disc(lerpColor(base, look.single ? look.ink : near(look, 355, 0.58), 0.55), 1.2, 0.61, 0.055, 0.038);
  if (mood === 'open' || mood === 'up') pen.disc(line, 0.95, 0.6, 0.03, 0.045);
  else pen.curve(line, 0.03, [[0.89, 0.57], [0.97, 0.66], [1.08, 0.66]]);
  if (whiskers) for (const [a, b, c] of [[0.6, 1.2, 0.66], [0.64, 1.2, 0.74], [0.68, 1.16, 0.81]]) pen.line(ink, 0.016, [1.0, a], [b, c]);
}

const CAT_MOODS: readonly Mood[] = ['shut', 'smile', 'sly', 'open', 'sour', 'up', 'smile'];
const FISH_MOODS: readonly Mood[] = ['smile', 'up', 'sly', 'shut', 'smile'];

// scheme-mode: semantic — cats in furs of the warm and grey tones, fish in all bright colours
export const catAndFishTiles: PatternGenerator = {
  name: 'cat-and-fish-tiles',
  displayName: 'Cat and Fish Tiles',
  description:
    'The cat ends where the fish begins, which is unpleasant for both. A true tessellation with every second row turned by half: one cat is on a diet, one wears a jumper with fish, one fish has whiskers, and most fish smile because they know the rules.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const catPlans = getParam(options, paramDefs, 'catPlans');
    const fishPlans = getParam(options, paramDefs, 'fishPlans');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.228, 40) * tileSize;
    const [slideX, slideY, order] = rolls(forkRand(rand), 3);
    const place = forkPlaces(rand);
    const furDeck = deckOf(rand, 6);
    const moodDeck = deckOf(rand, CAT_MOODS.length);

    const few = fewHues(look);
    const tone = (hue: number, level: number, plain: number) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
    const wools = [tone(5, 0.48, 0.34), tone(212, 0.42, 0.24), tone(165, 0.44, 0.7), tone(46, 0.8, 0.9)];
    const furs = [tone(28, 0.62, 0.62), lerpColor(ink, pale, 0.66), lerpColor(pale, tone(40, 0.85, 0.9), 0.15), tone(22, 0.4, 0.4), lerpColor(tone(38, 0.84, 0.86), pale, 0.45), lerpColor(ink, pale, 0.34)].map((base, k): Fur => {
      const line = distinct(base, [toned(look, ink, 0.04), pale], 95);
      const muzzle = light(look, base, 0.6);
      const wool = distinct(base, [wools[k % 4], ...wools, ink], 90);
      return { base, mark: k === 2 ? tone(26, 0.6, 0.6) : k === 4 ? tone(24, 0.36, 0.36) : deep(look, base, 0.36), muzzle, line, lip: distinct(muzzle, [toned(look, ink, 0.04), pale], 90), wool, wool2: distinct(wool, [pale, ink], 90) };
    });
    const fishes = ([[200, 0.56, 0.5], [6, 0.52, 0.32], [165, 0.5, 0.26], [46, 0.78, 0.8], [300, 0.46, 0.2], [345, 0.68, 0.68]] as const).map(([hue, level, plain], k): Scale => {
      const base = tone(hue, level, plain);
      return { base, mark: k % 2 ? light(look, base, 0.5) : deep(look, base, 0.34), fin: distinct(base, [tone([46, 40, 345, 6, 46, 212][k], [0.8, 0.8, 0.7, 0.5, 0.8, 0.44][k], [0.9, 0.8, 0.8, 0.3, 0.7, 0.24][k]), pale, ink], 80), belly: light(look, base, 0.55), line: distinct(base, [toned(look, ink, 0.04), pale], 95) };
    });

    ctx.fillStyle = furs[0].base;
    ctx.fillRect(0, 0, options.width, options.height);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.024);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH - 0.5];
    const smooth = unit > 66 ? 0 : 1;
    const start = Math.floor(order * 42);
    const origins: { x: number; y: number; turned: boolean }[] = [];
    for (const row of repeats(offY, HIGH, hy, HIGH * 1.5)) for (const col of repeats(offX, WIDE, hx, WIDE * 1.3)) {
      const turned = wrap(row, 2) === 1;
      // The corner (0, 0) of the pair, or where that corner lies after the half turn
      const [x, y] = [offX + col * WIDE, offY + (row + (turned ? 1 : 0)) * HIGH];
      const own = rolls(place(row, col), 8);
      const sign = turned ? -1 : 1;
      const turn = col + row * 2 + start;
      const inside = (outline: readonly Dot[], draw: (tile: Pen) => void) => pen.at(x, y, 1, (tile) => tile.clip((c) => traceStraight(c, outline), () => draw(tile)), turned ? Math.PI : 0);
      if (see(x + sign * 0.45, y + sign * 0.4, 0.95)) {
        origins.push({ x, y, turned });
        const kind = furDeck[wrap(turn + Math.floor(own[0] * 2), 6)];
        const fancy = own[1] < catPlans;
        const plan = kind === 4 ? 4 : !fancy ? 0 : kind === 2 ? 2 : [1, 3, 1][wrap(turn, 3)];
        const mood = CAT_MOODS[dealt(moodDeck, turn)];
        inside(CATS[smooth], (tile) => drawCat(tile, furs[kind], plan, mood, own[2] < catPlans * 0.34 ? 1 : own[2] < catPlans * 0.56 ? 2 : 0, tone(kind % 2 ? 90 : 48, 0.8, 0.9)));
      }
      if (see(x + sign * 1.45, y + sign * 0.5, 0.95)) {
        const kind = wrap(turn * 5 + Math.floor(own[3] * 2), fishPlans < 0.05 ? 2 : 6);
        inside(FISH[smooth], (tile) => drawFish(tile, fishes[kind], own[4] < fishPlans ? 1 + Math.floor(own[5] * 6) : 0, FISH_MOODS[Math.floor(own[6] * FISH_MOODS.length)], own[7] < fishPlans * 0.2));
      }
    }
    // Every edge belongs to a cat and to a fish, or to their neighbours in the next row
    const edge = night ? toned(look, ink, 0.02) : deep(look, tone(240, 0.12, 0.1), 0.6);
    pen.stroke(edge, Math.max(0.044, 1.6 / unit), (c) => {
      for (const { x, y, turned } of origins) for (const outline of [CATS[smooth], FISH[smooth]]) traceStraight(c, turned ? outline.map(([a, b]): Dot => [-a, -b]) : outline, x, y);
    });
    ctx.restore();
  },
};
