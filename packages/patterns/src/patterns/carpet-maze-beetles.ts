import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pathWidth', label: 'Path Width', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'beetles', label: 'Beetles', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'carpetPlans', label: 'Carpet Plans', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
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

/** Corners of a star, or of a cog with a high `inner` */
const starDots = (x: number, y: number, r: number, inner = 0.45, points = 5, turn = -Math.PI / 2): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, turn + (i * Math.PI) / points, x, y));

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

// ── The maze. One cell is one unit wide. ─────────

const COLS = 9;
const ROWS = 5;
const STEPS: readonly Dot[] = [[1, 0], [0, 1], [-1, 0], [0, -1]];

interface Maze {
  /** For each cell the ways that are open: right, down, left, up */
  open: boolean[][];
  /** The one way from the first column to the last, as cells */
  route: number[];
}

/** Every place can be reached, and in one way only. */
function mazeOf(rand: Rand): Maze {
  const open = Array.from({ length: COLS * ROWS }, () => [false, false, false, false]);
  const seen = new Set<number>([Math.floor(rand() * ROWS) * COLS]);
  const start = [...seen][0];
  const from = new Map<number, number>();
  const stack = [start];
  while (stack.length > 0) {
    const cell = stack[stack.length - 1];
    const [x, y] = [cell % COLS, Math.floor(cell / COLS)];
    const ways = [0, 1, 2, 3].filter((way) => {
      const [nx, ny] = [x + STEPS[way][0], y + STEPS[way][1]];
      return nx >= 0 && ny >= 0 && nx < COLS && ny < ROWS && !seen.has(ny * COLS + nx);
    });
    if (ways.length === 0) {
      stack.pop();
      continue;
    }
    const way = ways[Math.floor(rand() * ways.length)];
    const next = (y + STEPS[way][1]) * COLS + x + STEPS[way][0];
    open[cell][way] = true;
    open[next][(way + 2) % 4] = true;
    seen.add(next);
    from.set(next, cell);
    stack.push(next);
  }
  const route = [Math.floor(rand() * ROWS) * COLS + COLS - 1];
  while (route[0] !== start) route.unshift(from.get(route[0]) as number);
  return { open, route };
}

// ── Beetles, one unit long, seen from above, on their way to the right ─────────

interface Kind {
  hue: number;
  level: number;
  second: number;
  /** 0 dots, 1 stripes, 2 a cross band, 3 plain and shiny, 4 zigzags, 5 glowing tail, 6 flecks, 7 rings */
  print: number;
  horn: 'short' | 'stag' | 'rhino' | 'long' | 'snout' | 'fan';
  /** Half the width of the back */
  wide: number;
}
const KINDS: readonly Kind[] = [
  { hue: 5, level: 0.5, second: -1, print: 0, horn: 'short', wide: 0.32 },
  { hue: 25, level: 0.34, second: 40, print: 3, horn: 'stag', wide: 0.24 },
  { hue: 150, level: 0.46, second: 60, print: 3, horn: 'fan', wide: 0.29 },
  { hue: 45, level: 0.76, second: -1, print: 1, horn: 'short', wide: 0.28 },
  { hue: 210, level: 0.44, second: 45, print: 6, horn: 'long', wide: 0.2 },
  { hue: 300, level: 0.4, second: 40, print: 3, horn: 'rhino', wide: 0.28 },
  { hue: 230, level: 0.3, second: 55, print: 5, horn: 'short', wide: 0.2 },
  { hue: 120, level: 0.56, second: 10, print: 2, horn: 'snout', wide: 0.24 },
  { hue: 20, level: 0.6, second: 220, print: 4, horn: 'long', wide: 0.24 },
];

type Load = 'none' | 'crumb' | 'lamp' | 'button' | 'thread' | 'suitcase' | 'leaf';

interface Rug {
  look: Look;
  line: string;
  crumb: string;
  shade: string;
  glow: string;
  tones: readonly string[];
}

function drawBeetle(pen: Pen, rug: Rug, which: number, load: Load, step: number) {
  const { look, pixel } = pen;
  const { hue, level, second, print, horn, wide } = KINDS[which % KINDS.length];
  const base = look.single ? toned(look, look.brights[0], level) : near(look, hue, level);
  const mark = second < 0 ? distinct(base, [rug.line, look.pale], 90) : distinct(base, [near(look, second, level > 0.5 ? 0.34 : 0.76), look.pale, rug.line], 80);
  const dark = rug.line;
  const rim = distinct(base, [look.pale, look.ink], 60);
  pen.disc(rug.shade, 0.02, 0.07, 0.5, wide * 1.15);
  // Six legs in the order of real ones
  for (const s of [-1, 1]) for (const [k, x] of [0.2, -0.02, -0.24].entries()) {
    const reach = ((k + (s > 0 ? 1 : 0)) % 2 ? 1 : -1) * step * 0.07;
    const end: Dot = [x + (1 - k) * 0.16 + reach, s * (wide + 0.2)];
    pen.line(dark, 0.055, [x, s * wide * 0.6], [x + (1 - k) * 0.12 + reach * 0.5, s * (wide + 0.1)], end);
    if (pixel > 40) pen.line(dark, 0.04, end, [end[0] + (k < 2 ? 0.05 : -0.05), end[1] + s * 0.03]);
  }
  // Head with what it carries on it
  if (horn === 'stag') for (const s of [-1, 1]) {
    pen.limb(mark, [[0.42, s * 0.07], [0.56, s * 0.2], [0.72, s * 0.13], [0.74, s * 0.04]], [0.035, 0.045, 0.035, 0.014], 0.016);
    pen.line(mark, 0.03, [0.6, s * 0.19], [0.62, s * 0.08]);
  }
  if (horn === 'rhino') pen.limb(mark, [[0.4, 0], [0.62, 0], [0.76, 0]], [0.07, 0.045, 0.014], 0.016);
  if (horn === 'snout') pen.limb(base, [[0.4, 0], [0.62, 0]], [0.07, 0.045]);
  if (horn === 'long') for (const s of [-1, 1]) pen.curve(dark, 0.034, [[0.44, s * 0.06], [0.66, s * 0.2], [0.5, s * 0.38], [0.16, s * 0.46], [-0.1, s * 0.44]]);
  if (horn === 'short' || horn === 'fan' || horn === 'snout') for (const s of [-1, 1]) {
    pen.curve(dark, 0.03, [[0.44, s * 0.06], [0.55, s * 0.13], [0.62, s * 0.24]]);
    if (horn === 'fan') for (const k of [-0.5, 0, 0.5]) pen.line(mark, 0.03, [0.62, s * 0.23], polar(0.1, s * 1.1 + k, 0.62, s * 0.23));
    else pen.disc(dark, 0.62, s * 0.24, 0.035);
  }
  pen.ball(dark, 0.38, 0, 0.12, 0.14, 0, 0.02);
  for (const s of [-1, 1]) {
    pen.disc(look.pale, 0.43, s * 0.085, 0.048);
    pen.disc(look.ink, 0.447, s * 0.08, 0.024);
  }
  const collar = print === 0 || print === 3 ? deep(look, base, 0.36) : base;
  pen.ball(collar, 0.24, 0, 0.13, wide * 0.8);
  const back: Dot[] = [[0.18, 0], [0.12, wide * 0.8], [-0.12, wide], [-0.36, wide * 0.74], [-0.47, 0], [-0.36, -wide * 0.74], [-0.12, -wide], [0.12, -wide * 0.8]];
  const shell = (c: Ctx) => traceSmooth(c, back);
  if (print === 5) pen.ball(rug.glow, -0.44, 0, 0.13, 0.13);
  pen.form(base, shell, 0.032);
  pen.clip(shell, () => {
    if (print === 0) for (const s of [-1, 1]) for (const [x, y, r] of [[0.02, 0.5, 0.07], [-0.18, 0.72, 0.065], [-0.22, 0.3, 0.06], [-0.36, 0.45, 0.05]]) pen.disc(mark, x, s * y * wide, r);
    else if (print === 1) for (const y of [-0.74, -0.38, 0.38, 0.74]) pen.line(mark, 0.05, [0.2, y * wide * 0.7], [-0.14, y * wide], [-0.5, y * wide * 0.5]);
    else if (print === 2) pen.flat(mark, -0.22, -1, 0.14, 2);
    else if (print === 4) for (const x of [0.04, -0.14, -0.32]) pen.line(mark, 0.05, ...Array.from({ length: 9 }, (_, i): Dot => [x + (i % 2) * 0.07, (i - 4) * wide * 0.27]));
    else if (print === 6) for (let i = 0; i < 9; i++) pen.disc(mark, 0.1 - Math.floor(i / 2) * 0.13, (i % 2 ? 1 : -1) * wide * (0.35 + (i % 3) * 0.18), 0.04);
    else for (const s of [-1, 1]) pen.curve(light(look, base, 0.45), 0.045, [[0.08, s * wide * 0.52], [-0.12, s * wide * 0.66], [-0.3, s * wide * 0.5]]);
    pen.line(distinct(base, [deep(look, base, 0.6), look.pale], 50), 0.026, [0.2, 0], [-0.5, 0]);
  });
  if (pixel < 26 && load !== 'crumb' && load !== 'lamp') return;
  if (load === 'crumb') {
    pen.blob(rug.crumb, [[-0.02, -0.2], [0.12, -0.05], [0.06, 0.16], [-0.12, 0.2], [-0.3, 0.12], [-0.3, -0.1], [-0.18, -0.22]]);
    for (const [x, y] of [[-0.05, -0.04], [-0.18, 0.06], [-0.16, -0.1]]) pen.disc(deep(look, rug.crumb, 0.3), x, y, 0.026);
  } else if (load === 'lamp') {
    pen.disc(withAlpha(rug.glow, 0.3), 0.72, 0, 0.42);
    pen.disc(withAlpha(rug.glow, 0.45), 0.72, 0, 0.24);
    pen.line(dark, 0.035, [0.4, 0], [0.7, 0]);
    pen.ball(rug.glow, 0.74, 0, 0.09, 0.09);
  } else if (load === 'button') {
    const tone = distinct(base, rug.tones, 90);
    pen.ball(tone, -0.12, 0, 0.21, 0.21);
    pen.arc(deep(look, tone, 0.3), 0.024, -0.12, 0, 0.15, 0, TAU);
    for (const [x, y] of [[-0.05, -0.05], [0.05, -0.05], [-0.05, 0.05], [0.05, 0.05]]) pen.disc(dark, x - 0.12, y, 0.026);
  } else if (load === 'thread') {
    const tone = distinct(base, [...rug.tones].reverse(), 90);
    pen.box(near(look, 34, 0.7), -0.28, -0.2, 0.32, 0.4, 0.04);
    pen.flat(tone, -0.26, -0.13, 0.28, 0.26);
    for (const y of [-0.07, 0, 0.07]) pen.line(deep(look, tone, 0.35), 0.016, [-0.26, y - 0.02], [0.02, y + 0.02]);
    pen.curve(tone, 0.034, [[-0.26, 0.1], [-0.5, 0.2], [-0.66, 0.02], [-0.86, 0.14]]);
  } else if (load === 'suitcase') {
    const tone = distinct(base, [...rug.tones.slice(1), rim], 90);
    pen.box(tone, -0.3, -0.16, 0.36, 0.32, 0.05);
    for (const x of [-0.22, -0.05]) pen.flat(light(look, tone, 0.5), x, -0.15, 0.04, 0.3);
  } else if (load === 'leaf') {
    const tone = distinct(base, [near(look, 120, 0.5), near(look, 100, 0.74)], 60);
    pen.blob(tone, [[0.24, -0.02], [0.02, -0.28], [-0.34, -0.26], [-0.56, 0.04], [-0.3, 0.2], [0.04, 0.18]]);
    pen.line(deep(look, tone, 0.4), 0.026, [0.2, -0.02], [-0.5, 0.02]);
  }
}

// ── Big things of the people who live here ─────────

/** Its toe points up and lies on the carpet */
function slipper(pen: Pen, rug: Rug, cloth: string, second: string) {
  const { look } = pen;
  const sole: Dot[] = [[0, -1.32], [0.5, -1.12], [0.62, -0.5], [0.44, 0.2], [0.46, 0.8], [0.26, 1.16], [0, 1.22], [-0.24, 1.14], [-0.42, 0.78], [-0.36, 0.2], [-0.52, -0.5], [-0.44, -1.1]];
  pen.at(0.12, 0.14, 1, (p) => p.blob(rug.shade, sole, 0));
  pen.blob(deep(look, cloth, 0.4), sole);
  pen.blob(light(look, near(look, 35, 0.8), 0.3), sole.map(([x, y]): Dot => [x * 0.84 + 0.005, y * 0.9 + 0.01]), 0);
  const upper = (c: Ctx) => {
    c.moveTo(-0.44, 0.02);
    c.bezierCurveTo(-0.66, -0.6, -0.62, -1.36, 0.02, -1.36);
    c.bezierCurveTo(0.7, -1.36, 0.74, -0.6, 0.52, 0.02);
    c.quadraticCurveTo(0.04, -0.34, -0.44, 0.02);
  };
  pen.form(cloth, upper);
  pen.clip(upper, () => {
    for (let i = -3; i < 4; i++) pen.flat(withAlpha(second, 0.6), i * 0.24 - 0.05, -1.5, 0.1, 1.7);
    for (let i = 0; i < 7; i++) pen.flat(withAlpha(second, 0.6), -0.8, -1.32 + i * 0.24, 1.6, 0.1);
  });
  pen.curve(look.pale, 0.11, [[-0.44, 0.02], [-0.2, -0.13], [0.04, -0.17], [0.28, -0.13], [0.52, 0.02]]);
  pen.form(look.pale, (c) => {
    for (let i = 0; i < 9; i++) c.arc(...polar(0.17, (i / 9) * TAU, 0.02, -0.66), 0.085, (i / 9) * TAU - 1.4, (i / 9) * TAU + 1.4);
    c.closePath();
  });
  pen.disc(withAlpha(deep(look, look.pale, 0.2), 0.6), 0.02, -0.66, 0.1);
}

/** The thunder. Its mouth points up. */
function vacuum(pen: Pen, rug: Rug, body: string) {
  const { look } = pen;
  const steel = lerpColor(look.ink, look.pale, 0.62);
  pen.at(0.1, 0.12, 1, (p) => {
    p.box(rug.shade, -0.92, -0.42, 1.84, 0.5, 0.12, 0);
    p.box(rug.shade, -0.14, 0, 0.28, 3.4, 0.1, 0);
  });
  pen.box(steel, -0.13, 0.2, 0.26, 3.2, 0.1);
  for (let k = 0; k < 9; k++) pen.line(deep(look, steel, 0.35), 0.035, [-0.12, 0.62 + k * 0.3], [0.12, 0.62 + k * 0.3]);
  pen.poly(body, [[-0.24, 0.34], [-0.4, 0.0], [0.4, 0.0], [0.24, 0.34]]);
  pen.box(body, -0.92, -0.42, 1.84, 0.48, [0.14, 0.14, 0.2, 0.2]);
  pen.flat(deep(look, body, 0.6), -0.82, -0.42, 1.64, 0.1, 0.04);
  pen.flat(light(look, body, 0.4), -0.72, -0.2, 1.44, 0.07, 0.03);
  // Eyes that never sleep, and the pull
  for (const s of [-1, 1]) {
    pen.ball(rug.glow, s * 0.52, -0.05, 0.075, 0.075);
    pen.line(deep(look, body, 0.6), 0.04, [s * 0.4, -0.13], [s * 0.64, -0.1]);
  }
  for (const [k, x] of [-0.72, -0.36, 0, 0.36, 0.72].entries()) {
    const high = 0.34 + (k % 2) * 0.16;
    pen.line(rug.glow, 0.05, [x, -0.5], [x + 0.07, -0.5 - high * 0.45], [x - 0.05, -0.5 - high * 0.55], [x + 0.03, -0.5 - high]);
  }
  for (const [x, y] of [[-0.54, -0.66], [0.18, -0.72], [0.54, -0.6], [-0.16, -0.62]]) pen.ball(rug.crumb, x, y, 0.045, 0.045, 0, 0.012);
}

// ── The carpet ─────────

const EDGE = 0.86;
const FRINGE = 0.46;
const GAP_X = 1.0;
const GAP_Y = 1.0;
const WIDE = COLS + EDGE * 2 + GAP_X;
const HIGH = ROWS + EDGE * 2 + FRINGE * 2 + GAP_Y;

interface Plan {
  /** Walls, path, line beside the path, figures, border, border figures */
  colors: readonly [string, string, string, string, string, string];
  figure: number;
  border: number;
}

const figure = (pen: Pen, kind: number, x: number, y: number, r: number, color: string, heart2: string) => {
  if (kind === 0) {
    pen.facet(color, [x, y - r], [x + r, y], [x, y + r], [x - r, y]);
    pen.facet(heart2, [x, y - r * 0.45], [x + r * 0.45, y], [x, y + r * 0.45], [x - r * 0.45, y]);
  } else if (kind === 1) {
    pen.facet(color, ...starDots(x, y, r * 1.1, 0.6, 8, 0));
    pen.disc(heart2, x, y, r * 0.36);
  } else if (kind === 2) {
    for (let k = 0; k < 4; k++) pen.disc(color, ...polar(r * 0.5, (k * TAU) / 4 + TAU / 8, x, y), r * 0.42);
    pen.disc(heart2, x, y, r * 0.32);
  } else {
    pen.flat(color, x - r * 0.72, y - r * 0.72, r * 1.44, r * 1.44);
    pen.facet(heart2, [x, y - r * 0.6], [x + r * 0.6, y], [x, y + r * 0.6], [x - r * 0.6, y]);
  }
};

function drawCarpet(pen: Pen, rug: Rug, plan: Plan, maze: Maze, band: number, red: string, own: readonly number[]) {
  const { look, pixel } = pen;
  const [ground, path, line, extra, border, second] = plan.colors;
  const [w, h] = [COLS + EDGE * 2, ROWS + EDGE * 2];
  pen.at(-EDGE, -EDGE, 1, (p) => {
    p.flat(rug.shade, 0.1, -FRINGE + 0.12, w, h + FRINGE * 2);
    // Threads in knots
    const count = Math.max(8, Math.round(w / Math.max(0.17, 5 / pixel)));
    const cream = lerpColor(look.pale, near(look, 40, 0.8), 0.25);
    for (const s of [-1, 1]) {
      const y = s < 0 ? 0 : h;
      p.stroke(deep(look, cream, 0.62), 0.115, (c) => {
        for (let i = 0; i < count; i++) {
          const x = ((i + 0.5) / count) * w;
          c.moveTo(x, y);
          c.quadraticCurveTo(x + 0.02, y + s * FRINGE * 0.6, x + Math.sin(i * 2.4 + own[0] * 6) * 0.07, y + s * FRINGE);
        }
      });
      p.stroke(cream, 0.07, (c) => {
        for (let i = 0; i < count; i++) {
          const x = ((i + 0.5) / count) * w;
          c.moveTo(x, y);
          c.quadraticCurveTo(x + 0.02, y + s * FRINGE * 0.6, x + Math.sin(i * 2.4 + own[0] * 6) * 0.07, y + s * FRINGE);
        }
      });
    }
    p.box(border, 0, 0, w, h, 0.03);
    p.stroke(second, 0.05, (c) => c.rect(0.1, 0.1, w - 0.2, h - 0.2));
    p.stroke(extra, 0.09, (c) => c.rect(EDGE - 0.1, EDGE - 0.1, w - EDGE * 2 + 0.2, h - EDGE * 2 + 0.2));
    // Figures along the border
    const at = (i: number, n: number, long: number) => EDGE + ((i + 0.5) / n) * (long - EDGE * 2);
    const m = EDGE / 2 + 0.01;
    const rows: readonly [number, (i: number, n: number) => Dot, (i: number, n: number) => Dot, boolean][] = [
      [COLS * 2, (i, n) => [at(i, n, w), m], (i, n) => [at(i, n, w), h - m], false], [ROWS * 2, (i, n) => [m, at(i, n, h)], (i, n) => [w - m, at(i, n, h)], true],
    ];
    for (const [n, first, last, down] of rows) for (let i = 0; i < n; i++) for (const spot of [first, last]) {
      const [x, y] = spot(i, n);
      if (plan.border === 0) p.facet(i % 2 ? second : extra, down ? [x - 0.2, y] : [x, y - 0.2], down ? [x, y - 0.24] : [x + 0.24, y], down ? [x + 0.2, y] : [x, y + 0.2], down ? [x, y + 0.24] : [x - 0.24, y]);
      else if (plan.border === 1) {
        const s = i % 2 ? 1 : -1;
        p.facet(second, ...(down ? [[x - s * 0.2, y - 0.25], [x + s * 0.2, y], [x - s * 0.2, y + 0.25]] as Dot[] : [[x - 0.25, y - s * 0.2], [x, y + s * 0.2], [x + 0.25, y - s * 0.2]] as Dot[]));
        p.disc(extra, down ? x - s * 0.1 : x, down ? y : y - s * 0.1, 0.055);
      } else if (i % 2) p.disc(second, x, y, 0.09);
      else figure(p, 1, x, y, 0.21, second, extra);
    }
    for (const x of [m, w - m]) for (const y of [m, h - m]) {
      p.flat(extra, x - 0.33, y - 0.33, 0.66, 0.66);
      p.facet(border, ...starDots(x, y, 0.32, 0.62, 8, 0));
      p.disc(second, x, y, 0.12);
    }
    p.flat(ground, EDGE - 0.04, EDGE - 0.04, COLS + 0.08, ROWS + 0.08);
  });
  // The ways, as one broad band with a line on each side
  const ways = (c: Ctx) => {
    for (let i = 0; i < COLS * ROWS; i++) {
      const [x, y] = [(i % COLS) + 0.5, Math.floor(i / COLS) + 0.5];
      if (maze.open[i][0]) { c.moveTo(x, y); c.lineTo(x + 1, y); }
      if (maze.open[i][1]) { c.moveTo(x, y); c.lineTo(x, y + 1); }
      c.moveTo(x, y);
      c.lineTo(x + 0.001, y);
    }
  };
  const { ctx } = pen;
  for (const [color, width] of [[line, band + 0.12], [path, band]] as const) {
    ctx.beginPath();
    ways(ctx);
    ctx.lineCap = 'square';
    ctx.lineJoin = 'miter';
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.stroke();
  }
  // Figures where four walls meet
  const free = 1 - band - 0.12;
  for (let j = 1; j < ROWS; j++) for (let i = 1; i < COLS; i++) figure(pen, plan.figure, i, j, Math.max(free * 0.66, 2.4 / pixel), extra, ground);
  // A place to turn round at every dead end
  for (let i = 0; i < COLS * ROWS; i++) if (maze.open[i].filter(Boolean).length === 1) figure(pen, (plan.figure + 1) % 4, (i % COLS) + 0.5, Math.floor(i / COLS) + 0.5, band * 0.42, line, path);
  // The red line
  const track = (c: Ctx) => {
    c.moveTo(-0.1, Math.floor(maze.route[0] / COLS) + 0.5);
    for (const cell of maze.route) c.lineTo((cell % COLS) + 0.5, Math.floor(cell / COLS) + 0.5);
    c.lineTo(COLS + 0.1, Math.floor(maze.route[maze.route.length - 1] / COLS) + 0.5);
  };
  pen.stroke(red, 0.13, track);
  // Rows of knots
  if (pixel > 34) pen.stroke(withAlpha(look.ink, 0.09), 0.016, (c) => {
    for (let y = -EDGE + 0.09; y < ROWS + EDGE; y += 0.09) {
      c.moveTo(-EDGE, y);
      c.lineTo(COLS + EDGE, y);
    }
  });
}

const LOADS: readonly Load[] = ['none', 'crumb', 'lamp', 'button', 'none', 'thread', 'suitcase', 'crumb', 'leaf', 'none', 'lamp'];

// scheme-mode: semantic — bg tints the floor, foregrounds are the carpets, beetles and big things
export const carpetMazeBeetles: PatternGenerator = {
  name: 'carpet-maze-beetles',
  displayName: 'Carpet Maze Beetles',
  description:
    'For the beetles the carpet is a town of ways: a true maze of woven bands with one red line that everybody follows, a fringe that is a forest, a crumb carried in circles, a huge slipper, and a vacuum cleaner for thunder.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pathWidth = getParam(options, paramDefs, 'pathWidth');
    const beetles = getParam(options, paramDefs, 'beetles');
    const carpetPlans = getParam(options, paramDefs, 'carpetPlans');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.182, 44);
    const [slide, side, first, tint] = rolls(forkRand(rand), 4);
    const carpetAt = forkPlaces(rand);
    const beetleAt = forkPlaces(rand);

    const wood = night ? lerpColor(near(look, 28, 0.24), bg, 0.3) : lerpColor(near(look, 34, 0.72), bg, 0.25);
    const red = near(look, 4, 0.5);
    const shade = withAlpha(ink, night ? 0.5 : 0.3);
    const tone = (hue: number, level: number) => (single ? toned(look, look.brights[0], level) : near(look, hue, level));
    const cream = lerpColor(pale, near(look, 42, 0.84), 0.2);
    // Paths are pale and calm, so that every beetle stands out
    const sets: readonly Plan['colors'][] = [
      [tone(210, 0.3), lerpColor(tone(45, 0.84), pale, 0.4), tone(40, 0.7), tone(10, 0.56), tone(5, 0.42), cream],
      [tone(150, 0.32), lerpColor(tone(350, 0.82), pale, 0.45), tone(335, 0.62), tone(45, 0.74), tone(45, 0.66), tone(150, 0.26)],
      [tone(300, 0.32), lerpColor(tone(185, 0.84), pale, 0.4), tone(190, 0.62), tone(42, 0.76), tone(200, 0.36), tone(42, 0.8)],
      [tone(12, 0.36), lerpColor(tone(95, 0.84), pale, 0.45), tone(130, 0.58), tone(45, 0.78), tone(130, 0.32), cream],
    ];
    const rug: Rug = { look, line: toned(look, near(look, 250, 0.12), 0.09), crumb: near(look, 40, 0.78), shade, glow: lerpColor(near(look, 52, 0.9), pale, 0.2), tones: [near(look, 200, 0.6), red, cream, near(look, 130, 0.5)] };
    const { pen, hx, hy } = openScene(options, ctx, look, unit, 0.024);

    // Boards of the floor
    pen.flat(wood, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    for (const j of repeats(0, 0.62, hy)) {
      pen.flat(j % 2 ? deep(look, wood, 0.1) : light(look, wood, 0.06), -hx - 0.1, j * 0.62, hx * 2 + 0.2, 0.6);
      for (const i of repeats(wrap(j * 1.7, 4), 4, hx)) pen.flat(deep(look, wood, 0.36), wrap(j * 1.7, 4) + i * 4, j * 0.62, 0.03, 0.6);
    }
    // A fringe always shows, above or below the middle
    const offY = (side < 0.5 ? -1 : 1) * hyLimited(hy / getOversampleScale(options)) - (side < 0.5 ? 0 : HIGH);
    const offX = (slide - 0.5) * WIDE * 0.34 - WIDE / 2;
    const band = 0.6 * pathWidth;
    const start = Math.floor(first * 4);
    const big: { x: number; y: number; turn: number; kind: number; hue: number }[] = [];
    for (const row of repeats(offY, HIGH, hy, HIGH)) for (const col of repeats(offX + wrap(row, 2) * 1.4, WIDE, hx, WIDE)) {
      const x = offX + wrap(row, 2) * 1.4 + col * WIDE + GAP_X / 2 + EDGE;
      const y = offY + row * HIGH + GAP_Y / 2 + FRINGE + EDGE;
      if (Math.abs(x + COLS / 2) > hx + WIDE / 2 || Math.abs(y + ROWS / 2) > hy + HIGH / 2) continue;
      const own = rolls(carpetAt(row, col), 8);
      const maze = mazeOf(carpetAt(row, col, 1));
      const kind = own[1] < 0.15 + carpetPlans * 0.85 ? wrap(start + col + row * 2, 4) : start;
      const plan: Plan = { colors: sets[kind], figure: own[2] < carpetPlans ? Math.floor(own[3] * 4) : 0, border: own[4] < carpetPlans ? Math.floor(own[5] * 3) : 0 };
      pen.at(x, y, 1, (p) => {
        drawCarpet(p, rug, plan, maze, band, red, own);
        const place = new Map(maze.route.map((cell, i) => [cell, i]));
        for (let cell = 0; cell < COLS * ROWS; cell++) {
          const [a, b, c, d, e] = rolls(beetleAt(row, col, cell), 5);
          const [cx, cy] = [(cell % COLS) + 0.5, Math.floor(cell / COLS) + 0.5];
          if (Math.abs(x + cx) > hx + 0.8 || Math.abs(y + cy) > hy + 0.8) continue;
          const at = place.get(cell);
          const ends = maze.open[cell].filter(Boolean).length === 1;
          const which = Math.floor(b * KINDS.length);
          const load = LOADS[Math.floor(c * LOADS.length)];
          if (at !== undefined) {
            if (a > beetles * 0.72) continue;
            const next = maze.route[at + 1];
            const turn = next === undefined ? 0 : Math.atan2(Math.floor(next / COLS) - Math.floor(cell / COLS), (next % COLS) - (cell % COLS));
            p.at(cx, cy, 0.66, (q) => drawBeetle(q, rug, which, load, d * 2 - 1), turn);
          } else if (ends && d < 0.45) {
            // Three days, and always the same picture on the left
            if (a > beetles) continue;
            for (let k = 0; k < 9; k++) p.disc(rug.crumb, ...polar(0.27, k * 0.6 + e * 6, cx, cy), 0.03);
            const angle = e * 6 - 0.75;
            p.at(...polar(0.24, angle, cx, cy), 0.54, (q) => drawBeetle(q, rug, which, 'crumb', d), angle - Math.PI / 2);
          } else if (a < beetles * 0.42) {
            const ways = [0, 1, 2, 3].filter((way) => maze.open[cell][way]);
            p.at(cx, cy, 0.66, (q) => drawBeetle(q, rug, which, load, d * 2 - 1), ways[Math.floor(e * ways.length)] * (Math.PI / 2));
          }
        }
        // Walkers in the forest
        for (let k = 0; k < 6; k++) {
          const [a, b, c] = rolls(beetleAt(row, col, 100 + k), 3);
          if (a > beetles) continue;
          const low = k % 2;
          p.at(0.2 + ((k + b * 0.5) / 6) * COLS, low ? ROWS + EDGE + FRINGE * 0.72 : -EDGE - FRINGE * 0.72, 0.6, (q) => drawBeetle(q, rug, Math.floor(c * KINDS.length), k % 3 ? 'none' : 'lamp', b), low ? -0.5 + b * 0.6 : Math.PI * 0.8 + b * 0.6);
        }
      });
      const wideAt = own[6] * 1.4;
      big.push({ x: x + 1.2 + wideAt, y: y + ROWS + EDGE + FRINGE + 0.2, turn: -0.24 + own[7] * 0.4, kind: 0, hue: own[3] }, { x: x + 5.6 + wideAt, y: y + ROWS + EDGE + FRINGE + 0.62, turn: 0.2 - own[7] * 0.5, kind: 1, hue: own[5] });
    }
    for (const { x, y, turn, kind, hue } of big) {
      if (Math.abs(x) > hx + 2 || y < -hy - 4 || y > hy + 2) continue;
      if (kind) pen.at(x, y - 0.5, 0.94, (p) => vacuum(p, rug, near(look, hue < 0.5 ? 200 : 340, 0.46)), turn);
      else pen.at(x, y, 0.9, (p) => slipper(p, rug, near(look, hue < 0.5 ? 210 : 290, 0.42), tint < 0.5 ? near(look, 45, 0.76) : near(look, 5, 0.54)), turn);
    }
    ctx.restore();
  },
};

/** How far from the middle a gap between two carpets lies, so that it is always in the picture */
function hyLimited(hy: number): number {
  return Math.min(1.75, Math.max(1.1, hy * 0.62));
}
