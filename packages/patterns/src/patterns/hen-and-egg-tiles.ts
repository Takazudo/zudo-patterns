import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'plumageDesigns', label: 'Plumage Designs', min: 1, max: 8, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'eggDesigns', label: 'Egg Designs', min: 1, max: 8, step: 1, defaultValue: 8 },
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

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

type Tone = (hue: number, level: number, plain?: number) => string;
/** Tints by hue and brightness. A palette with few hues takes `plain` as the brightness, so that parts still differ. */
function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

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

// ── The two tiles ─────────

/** Hens stand side by side at (WIDE, 0). Every second row looks the other way: x turns into LEAN + WIDE - x. */
const WIDE = 1.5;
const HIGH = 1.28;
const LEAN = 0.06;

/** Comb and neck, from the place between two hens to the egg on the back */
const COMB: readonly Corner[] = [[0, 0, 1], [0.03, -0.17], [0.13, -0.31], [0.27, -0.35], [0.41, -0.27], [0.48, -0.13], [0.5, 0, 1]];
/** The hollow back is the lower end of an egg, the bay under a hen is the upper end */
const SADDLE: readonly Corner[] = [[0.5, 0, 1], [0.53, 0.15], [0.66, 0.28], [0.85, 0.32], [1.04, 0.28], [1.17, 0.15], [1.2, 0, 1]];
const BAY: readonly Corner[] = [[0.5, 0, 1], [0.545, -0.22], [0.67, -0.44], [0.85, -0.54], [1.03, -0.44], [1.155, -0.22], [1.2, 0, 1]];
const TAIL: readonly Corner[] = [[1.2, 0, 1], [1.19, -0.14], [1.25, -0.3, 1], [1.37, -0.24], [1.45, -0.13], [1.5, 0, 1]];
/** Beak and breast, which are the back of the hen in front */
const FRONT: readonly Corner[] = [[0, 0, 1], [-0.07, 0.07], [-0.2, 0.14, 1], [-0.05, 0.22, 1], [-0.15, 0.4], [-0.23, 0.6], [-0.17, 0.82], [-0.02, 0.98], [LEAN + 0.015, 1.12], [LEAN, HIGH, 1]];

const mirrored = (corners: readonly Corner[]): Corner[] => corners.map(([x, y, sharp]) => [LEAN + WIDE - x, y + HIGH, sharp]);
/** Clockwise: the back, the hen behind, then the heads and the egg below, and the breast */
const HEN_CORNERS = [
  ...COMB, ...SADDLE.slice(1), ...TAIL.slice(1), ...shifted(FRONT, WIDE, 0).slice(1),
  ...mirrored(COMB).slice(1), ...mirrored(BAY).slice(1), ...mirrored(TAIL).slice(1), ...backwards(FRONT).slice(1, -1),
];
const EGG_CORNERS = [...BAY, ...backwards(SADDLE).slice(1, -1)];

/** Smooth ones, and coarser ones for small tiles */
const HENS = [8, 3].map((steps) => outlineOf(HEN_CORNERS, steps));
const EGGS = [8, 3].map((steps) => outlineOf(EGG_CORNERS, steps));

interface Hen {
  coat: string;
  mark: string;
  third: string;
  wing: string;
  line: string;
}
interface Coop {
  red: string;
  gold: string;
  white: string;
  dark: string;
  sky: string;
  pool: readonly string[];
  small: boolean;
}

/** Feathers, painted over the whole hen */
function plumage(pen: Pen, { coat, mark, third }: Hen, design: number) {
  const [x0, x1, y0, y1] = [-0.3, 1.6, -0.36, 1.3];
  const grid = (step: number, high: number, draw: (x: number, y: number, i: number, k: number) => void) => {
    for (let k = 0; y0 + k * high < y1 + high; k++) for (let i = 0; x0 + i * step < x1 + step; i++) draw(x0 + (i + (k % 2) / 2) * step, y0 + k * high, i, k);
  };
  if (design === 0) pen.form(mark, (c) => grid(0.2, 0.15, (x, y) => {
    c.moveTo(x + 0.046, y);
    c.arc(x, y, 0.046, 0, TAU);
  }), 0);
  else if (design === 1) pen.stroke(mark, 0.035, (c) => grid(0.2, 0.13, (x, y) => {
    // Scales
    c.moveTo(x + 0.1, y);
    c.arc(x, y, 0.1, 0, Math.PI);
  }));
  else if (design === 2) pen.stroke(mark, 0.07, (c) => {
    for (let i = 0; i < 16; i++) {
      c.moveTo(-0.5 + i * 0.17, y0);
      c.quadraticCurveTo(-0.72 + i * 0.17, 0.5, -0.3 + i * 0.17, y1);
    }
  });
  else if (design === 3) pen.form(mark, (c) => {
    for (let k = 0; k < 14; k++) for (let i = k % 2; i < 15; i += 2) c.rect(x0 + i * 0.13, y0 + k * 0.13, 0.13, 0.13);
  }, 0);
  else if (design === 4) pen.form(mark, (c) => grid(0.26, 0.19, (x, y) => {
    c.moveTo(x, y + 0.07);
    c.bezierCurveTo(x - 0.13, y - 0.02, x - 0.06, y - 0.11, x, y - 0.035);
    c.bezierCurveTo(x + 0.06, y - 0.11, x + 0.13, y - 0.02, x, y + 0.07);
  }), 0);
  else if (design === 5) pen.stroke(mark, 0.05, (c) => {
    for (let k = 0; k < 9; k++) for (let i = 0; i < 20; i++) (i ? c.lineTo : c.moveTo).call(c, x0 + i * 0.1, y0 + k * 0.2 + (i % 2) * 0.1);
  });
  else if (design === 6) grid(0.3, 0.2, (x, y, i, k) => {
    // Flowers
    for (let a = 0; a < 5; a++) pen.disc((i + k) % 2 ? mark : third, ...polar(0.052, (a / 5) * TAU, x, y), 0.04);
    pen.disc(coat, x, y, 0.028);
  });
  else for (let k = 0; k < 5; k++) {
    // Broad bands with a thin one between
    pen.flat(mark, x0, y0 + 0.1 + k * 0.36, 2.2, 0.15);
    pen.flat(third, x0, y0 + 0.31 + k * 0.36, 2.2, 0.045);
  }
}

type Mind = 'open' | 'shut' | 'proud' | 'squint';
const MINDS: readonly Mind[] = ['open', 'shut', 'proud', 'open', 'squint', 'open', 'shut'];

function drawHen(pen: Pen, coop: Coop, hen: Hen, design: number, mind: Mind, dress: number) {
  const { look } = pen;
  const { coat, mark, third, wing, line } = hen;
  const { red, gold, white, dark, small } = coop;
  pen.flat(coat, -0.4, -0.5, 2.1, 1.9);
  plumage(pen, hen, design);
  // Tail feathers
  pen.blob(wing, [[1.16, -0.4], [1.6, -0.3], [1.52, 0.06], [1.32, 0.16], [1.18, 0.04]], 0.026);
  for (const [a, b, c, d] of [[1.3, 0.1, 1.27, -0.2], [1.38, 0.1, 1.37, -0.17], [1.45, 0.08, 1.45, -0.08]]) pen.line(third, 0.036, [a, b], [c, d]);
  // The wing is folded over the egg below
  const fold: Dot[] = [[0.4, 0.44], [0.6, 0.4], [0.9, 0.45], [1.2, 0.34], [1.4, 0.2], [1.36, 0.36], [1.26, 0.45], [1.28, 0.54], [1.12, 0.6], [1.08, 0.7], [0.88, 0.72], [0.62, 0.74], [0.44, 0.62]];
  pen.blob(wing, fold);
  if (!small) pen.stroke(third, 0.034, (c) => {
    for (const [i, x] of [0.62, 0.8, 0.98].entries()) {
      c.moveTo(x + 0.02, 0.52);
      c.quadraticCurveTo(x + 0.1, 0.62, x + 0.22, 0.6 - i * 0.02);
    }
  });
  // Head: plain, so that the face stays clear
  pen.blob(coat, [[-0.3, -0.1], [0.04, -0.24], [0.4, -0.2], [0.56, 0.0], [0.44, 0.24], [0.2, 0.36], [-0.04, 0.32], [-0.24, 0.24]], 0.024);
  pen.poly(gold, [[-0.3, 0.14], [-0.04, -0.02], [0.02, 0.1], [-0.02, 0.24], [-0.1, 0.26]], 0.024);
  pen.line(deep(look, gold, 0.5), 0.022, [-0.16, 0.14], [-0.01, 0.13]);
  pen.blob(red, [[0.02, 0.22], [0.09, 0.24], [0.1, 0.38], [0.03, 0.43], [-0.03, 0.36]], 0.024);
  for (const [x, y, r] of [[0.06, -0.24, 0.12], [0.23, -0.29, 0.14], [0.39, -0.2, 0.11]]) pen.disc(red, x, y, r);
  pen.disc(lerpColor(coat, look.single ? look.ink : red, 0.34), 0.28, 0.14, 0.066, 0.05);
  const [x, y] = [0.15, 0.03];
  if (mind === 'shut') pen.arc(line, 0.034, x, y - 0.02, 0.055, 0.1, Math.PI - 0.1);
  else if (mind === 'proud') pen.arc(line, 0.034, x, y + 0.03, 0.055, Math.PI + 0.1, TAU - 0.1);
  else {
    pen.disc(white, x, y, 0.074);
    pen.disc(dark, x - 0.02, y + 0.005, 0.04, 0.046);
    if (mind === 'squint') pen.line(line, 0.036, [x - 0.1, y - 0.05], [x + 0.08, y - 0.1]);
  }
  if (dress === 1) {
    // Spectacles, to see which was first
    for (const s of [0, 0.17]) pen.stroke(line, 0.022, (c) => c.arc(x + s, y, 0.085, 0, TAU));
  } else if (dress === 2) {
    pen.limb(mark, [[-0.12, 0.44], [0.12, 0.5], [0.4, 0.34]], [0.055, 0.065, 0.055], 0.024);
    pen.limb(mark, [[0.1, 0.52], [0.06, 0.76]], [0.05, 0.06], 0.024);
  } else if (dress === 3) for (let i = 0; i < 6; i++) pen.ball(white, -0.1 + i * 0.1, 0.42 + Math.sin(i * 0.63) * 0.07 - i * 0.012, 0.045, 0.045, 0, 0.02);
}

function chick(pen: Pen, coop: Coop, x: number, y: number, size: number, open = false) {
  const { gold, red, dark } = coop;
  const down = light(pen.look, gold, 0.3);
  pen.at(x, y, size, (p) => {
    p.ball(down, 0, 0, 0.5, 0.48, 0, 0.09);
    for (const a of [-0.1, 0.08]) p.line(deep(pen.look, gold, 0.4), 0.07, [a * 0.4, -0.46], [a, -0.64]);
    for (const s of [-1, 1]) p.disc(dark, s * 0.19, -0.08, 0.075, 0.09);
    if (open) {
      p.poly(deep(pen.look, red, 0.3), [[-0.13, 0.08], [0.13, 0.08], [0, 0.3]], 0.05);
      p.poly(red, [[-0.14, 0.08], [0, -0.04], [0.14, 0.08]], 0.05);
    }
    else p.poly(red, [[-0.12, 0.04], [0.12, 0.04], [0, 0.2]], 0.05);
  });
}

interface Shell {
  base: string;
  mark: string;
  third: string;
  line: string;
}

function drawEgg(pen: Pen, coop: Coop, { base, mark, third, line }: Shell, design: number, guest: number) {
  const { look } = pen;
  const { white, gold, dark } = coop;
  const X = 0.85;
  if (guest === 1) {
    // A crack with a view: somebody looks out
    pen.flat(dark, 0.4, -0.6, 0.9, 1);
    chick(pen, coop, X, -0.1, 0.46, true);
    pen.poly(base, [[0.4, 0.5], [0.4, 0.0], [0.62, 0.1], [0.74, 0.0], [0.86, 0.12], [0.98, 0.0], [1.1, 0.1], [1.3, 0.0], [1.3, 0.5]]);
    pen.poly(base, [[0.4, -0.7], [0.4, -0.3], [0.62, -0.24], [0.72, -0.36], [0.86, -0.28], [0.98, -0.38], [1.08, -0.26], [1.3, -0.32], [1.3, -0.7]]);
    pen.disc(mark, X, 0.22, 0.05);
    for (const s of [-1, 1]) pen.disc(mark, X + s * 0.15, 0.2, 0.035);
    return;
  }
  if (guest === 2) {
    // A fried one has slipped in
    pen.flat(deep(look, coop.sky, 0.3), 0.4, -0.6, 0.9, 1);
    pen.blob(white, [[X, -0.46], [1.06, -0.34], [1.05, -0.12], [1.13, 0.04], [0.98, 0.22], [0.82, 0.2], [0.66, 0.24], [0.58, 0.04], [0.65, -0.14], [0.62, -0.34]], 0.026);
    pen.ball(gold, X, -0.08, 0.17, 0.17, 0, 0.026);
    pen.arc(light(look, gold, 0.7), 0.034, X, -0.08, 0.11, 3.4, 4.5);
    for (const s of [-1, 1]) pen.disc(dark, X + s * 0.06, -0.09, 0.022, 0.028);
    pen.arc(dark, 0.022, X, -0.04, 0.04, 0.3, Math.PI - 0.3);
    return;
  }
  if (guest === 3) {
    // Two chicks count, on a slate
    pen.flat(deep(look, coop.sky, 0.55), 0.4, -0.6, 0.9, 1);
    for (let i = 0; i < 5; i++) pen.line(white, 0.028, [0.72 + i * 0.065, -0.4], [0.71 + i * 0.065, -0.29]);
    chick(pen, coop, 0.71, 0.06, 0.3);
    chick(pen, coop, 0.99, 0.06, 0.3, true);
    pen.limb(light(look, gold, 0.3), [[0.94, -0.02], [0.9, -0.2]], [0.035, 0.025], 0.02);
    return;
  }
  pen.flat(base, 0.4, -0.6, 0.9, 1);
  const band = (y: number, high: number, color: string) => pen.flat(color, 0.4, y, 0.9, high);
  if (design === 0) for (const [y, color] of [[-0.42, mark], [-0.22, third], [-0.02, mark], [0.17, third]] as const) band(y, 0.1, color);
  else if (design === 1) for (let k = 0; k < 5; k++) for (let i = 0; i < 5; i++) pen.disc(k % 2 ? third : mark, 0.5 + i * 0.18 + (k % 2) * 0.09, -0.42 + k * 0.17, 0.05);
  else if (design === 2) {
    for (const [y, color] of [[-0.24, mark], [-0.06, third], [0.12, mark]] as const) pen.line(color, 0.06, ...Array.from({ length: 11 }, (_, i): Dot => [0.45 + i * 0.08, y + (i % 2 ? 0.05 : -0.05)]));
  } else if (design === 3) {
    band(-0.26, 0.36, mark);
    for (let i = 0; i < 4; i++) {
      const x = 0.58 + i * 0.18;
      for (let a = 0; a < 5; a++) pen.disc(third, ...polar(0.048, (a / 5) * TAU, x, -0.08), 0.036);
      pen.disc(mark, x, -0.08, 0.026);
    }
  } else if (design === 4) {
    for (let k = 0; k < 4; k++) for (let i = 0; i < 7; i++) if ((i + k) % 2) pen.flat(k % 3 ? mark : third, 0.43 + i * 0.12, -0.3 + k * 0.12, 0.12, 0.12);
  } else if (design === 5) {
    pen.form(mark, (c) => {
      c.moveTo(X, 0.18);
      c.bezierCurveTo(X - 0.42, -0.1, X - 0.18, -0.42, X, -0.16);
      c.bezierCurveTo(X + 0.18, -0.42, X + 0.42, -0.1, X, 0.18);
    }, 0);
    for (const [x, y] of [[0.68, -0.32], [1.02, -0.32], [0.62, 0.12], [1.08, 0.12], [X, -0.42]]) pen.disc(third, x, y, 0.035);
  } else if (design === 6) {
    // It has a face as well
    for (const s of [-1, 1]) pen.disc(line, X + s * 0.11, -0.12, 0.032, 0.042);
    pen.arc(line, 0.032, X, -0.05, 0.08, 0.3, Math.PI - 0.3);
    for (const s of [-1, 1]) pen.disc(mark, X + s * 0.21, -0.04, 0.045, 0.032);
    band(0.1, 0.07, mark);
    band(0.21, 0.04, third);
  } else {
    for (const [r, color] of [[0.34, mark], [0.25, base], [0.17, third], [0.08, base]] as const) pen.form(color, (c) => {
      for (let i = 0; i < 16; i++) c.lineTo(...polar(r * (i % 2 ? 0.66 : 1), (i / 16) * TAU - Math.PI / 2, X, -0.09));
    }, 0);
  }
  pen.curve(light(look, base, 0.6), 0.036, [[0.63, -0.24], [0.68, -0.36], [0.75, -0.44]]);
}

// scheme-mode: semantic — pale hens over dark eggs and dark hens over pale eggs, in all colours of the palette
export const henAndEggTiles: PatternGenerator = {
  name: 'hen-and-egg-tiles',
  displayName: 'Hen and Egg Tiles',
  description:
    'Which was first can be seen here: neither, they fit exactly. A true tessellation in which every hen sits on an egg and carries the next one on her back: one egg has a crack and a view, a fried one has slipped in, two chicks count.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const plumageDesigns = Math.round(getParam(options, paramDefs, 'plumageDesigns'));
    const eggDesigns = Math.round(getParam(options, paramDefs, 'eggDesigns'));
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const tone = toneOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.285, 50) * tileSize;
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const place = forkPlaces(rand);
    const henDeck = deckOf(rand, 8);
    const eggDeck = deckOf(rand, 8);

    const dark = toned(look, ink, 0.04);
    const strong = ([[8, 0.44, 0.34], [214, 0.36, 0.24], [150, 0.4, 0.4], [290, 0.38, 0.3], [28, 0.4, 0.36]] as const).map(([hue, level, plain]) => tone(hue, level, plain));
    const soft = ([[44, 0.86, 0.94], [20, 0.82, 0.86], [330, 0.84, 0.9], [200, 0.84, 0.82]] as const).map(([hue, level, plain]) => lerpColor(tone(hue, level, plain), pale, 0.35));
    const vivid = ([[45, 0.78, 0.84], [6, 0.58, 0.56], [340, 0.72, 0.76], [160, 0.62, 0.66], [210, 0.6, 0.6]] as const).map(([hue, level, plain]) => tone(hue, level, plain));
    const coop: Coop = { red: tone(4, 0.5, 0.42), gold: tone(44, 0.76, 0.8), white: pale, dark, sky: tone(210, 0.46, 0.36), pool: vivid, small: unit < 80 };

    ctx.fillStyle = strong[0];
    ctx.fillRect(0, 0, options.width, options.height);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.022);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH - 0.4];
    const smooth = unit > 80 ? 0 : 1;
    const start = Math.floor(first * 80);
    const origins: { x: number; y: number; back: boolean }[] = [];
    for (const row of repeats(offY, HIGH, hy, HIGH * 1.3)) for (const col of repeats(offX, WIDE, hx, WIDE * 1.3)) {
      const back = wrap(row, 2) === 1;
      const [x, y] = [offX + col * WIDE + (back ? LEAN + WIDE : 0), offY + row * HIGH];
      const side = back ? -1 : 1;
      if (!see(x + side * 0.7, y + 0.4, 1.25)) continue;
      origins.push({ x, y, back });
      const own = rolls(place(row, col), 6);
      const n = col * 3 + row * 5 + start;
      const bright = wrap(col + start, 2) === 0;
      const inside = (outline: readonly Dot[], draw: (tile: Pen) => void) => pen.at(x, y, 1, (tile) => tile.clip((c) => traceStraight(c, outline), () => draw(tile)), 0, back);
      const coat = bright ? soft[wrap(n, 4)] : strong[wrap(n, 5)];
      const mark = bright ? strong[wrap(n + Math.floor(own[0] * 3), 5)] : distinct(coat, [vivid[wrap(n + Math.floor(own[0] * 3), 5)], ...soft], 100);
      const hen: Hen = {
        coat,
        mark: distinct(coat, [lerpColor(mark, coat, 0.16), pale, dark], 70),
        third: distinct(mark, [vivid[wrap(n + 2, 5)], ...soft, dark], 90),
        wing: bright ? distinct(coat, [vivid[wrap(n + 1, 5)], ...strong], 80) : distinct(coat, [soft[wrap(n + 1, 4)], ...vivid], 80),
        line: distinct(coat, [dark, pale], 110),
      };
      hen.third = distinct(hen.wing, [hen.third, pale, dark], 80);
      inside(HENS[smooth], (tile) => drawHen(tile, coop, hen, dealt(henDeck, n) % plumageDesigns, MINDS[wrap(n, 7)], own[1] < 0.5 ? Math.floor(own[1] * 8) : 0));
      // The egg on her back has the other brightness
      const base = bright ? strong[wrap(n + 2, 5)] : soft[wrap(n + 2, 4)];
      const shell: Shell = {
        base,
        mark: distinct(base, bright ? [vivid[wrap(n, 5)], ...soft] : [vivid[wrap(n + 1, 5)], ...strong], 90),
        third: distinct(base, bright ? [soft[wrap(n, 4)], pale, dark] : [strong[wrap(n + 1, 5)], dark, pale], 90),
        line: distinct(base, [dark, pale], 110),
      };
      const guest = [1, 0, 0, 2, 0, 0, 3, 0, 0, 0, 1][wrap(col * 4 + row * 3 + start, 11)];
      inside(EGGS[smooth], (tile) => drawEgg(tile, coop, shell, dealt(eggDeck, n + Math.floor(own[2] * 2)) % eggDesigns, guest));
    }
    // One line for both neighbours
    const edge = night ? toned(look, ink, 0.02) : dark;
    for (const { x, y, back } of origins) pen.at(x, y, 1, (tile) => tile.stroke(edge, Math.max(0.036, 1.5 / unit), (c) => {
      traceStraight(c, HENS[smooth]);
      traceStraight(c, EGGS[smooth]);
    }), 0, back);
    ctx.restore();
  },
};
