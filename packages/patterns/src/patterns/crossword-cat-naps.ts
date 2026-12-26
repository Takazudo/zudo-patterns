import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'squareSize', label: 'Square Size', min: 0.85, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cats', label: 'Cats', min: 0.5, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'puzzle', label: 'Puzzle Things', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}


// ── The puzzle: grids that look the same upside down, and who sleeps where ─────────

type Nap = 'one' | 'row' | 'long' | 'back' | 'rug' | 'ell' | 'over' | 'hang' | 'pencil';
interface Puzzle {
  /** `#` is a black square. Every row is the row on the other side, read backwards. */
  rows: readonly string[];
  /** Column, row, who sleeps there, and how many squares are filled */
  naps: readonly (readonly [number, number, Nap, number])[];
  /** Middle of a cup, an eraser and a pair of glasses */
  things: readonly [Dot, Dot, Dot];
  /** Empty squares that mice cross from corner to corner */
  mice: readonly (readonly [number, number, 1 | -1])[];
}

const [COLUMNS, ROWS] = [12, 8];
const PUZZLES: readonly Puzzle[] = [
  {
    rows: ['....#.....#.', '.#.#..#.#...', '.....#....#.', '#.#....#.#..', '..#.#....#.#', '.#....#.....', '...#.#..#.#.', '.#.....#....'],
    naps: [
      [0, 0, 'long', 4], [5, 0, 'one', 1], [7, 0, 'row', 3], [11, 0, 'rug', 3], [0, 1, 'rug', 2], [2, 1, 'over', 3], [9, 2, 'hang', 1], [2, 2, 'back', 3], [6, 2, 'pencil', 2], [1, 3, 'one', 1], [3, 3, 'ell', 3],
      [10, 3, 'long', 2], [0, 4, 'long', 2], [6, 4, 'back', 3], [10, 4, 'one', 1], [2, 5, 'long', 3], [7, 5, 'long', 5], [0, 6, 'row', 3], [4, 6, 'one', 1], [6, 6, 'rug', 2], [2, 7, 'back', 4], [8, 7, 'long', 2],
    ],
    things: [[10.95, 7.05], [7.5, 1.5], [0.5, 5.5]],
    mice: [[10, 1, 1], [9, 6, -1]],
  },
  {
    rows: ['#....#......', '..#....#.#..', '.#.#.....#..', '......##....', '....##......', '..#.....#.#.', '..#.#....#..', '......#....#'],
    naps: [
      [1, 0, 'long', 4], [6, 0, 'row', 3], [9, 0, 'hang', 1], [0, 1, 'long', 2], [3, 1, 'back', 3], [8, 1, 'one', 1], [11, 1, 'rug', 3], [0, 2, 'one', 1], [2, 2, 'one', 1], [4, 2, 'pencil', 2], [7, 2, 'long', 2],
      [0, 3, 'long', 5], [8, 3, 'ell', 2], [0, 4, 'long', 2], [3, 4, 'one', 1], [6, 4, 'back', 3], [1, 5, 'over', 3], [5, 5, 'long', 2], [7, 5, 'rug', 2], [11, 5, 'rug', 2], [0, 6, 'long', 2], [3, 6, 'one', 1], [0, 7, 'back', 3], [7, 7, 'row', 4],
    ],
    things: [[9.5, 5.02], [5.5, 3.5], [10.5, 1.55]],
    mice: [[4, 7, 1], [10, 6, 1]],
  },
  {
    rows: ['.......#....', '.#.#.#...#.#', '....#.......', '..#..#...#..', '..#...#..#..', '.......#....', '#.#...#.#.#.', '....#.......'],
    naps: [
      [0, 0, 'long', 5], [5, 0, 'long', 2], [8, 0, 'row', 3], [0, 1, 'one', 1], [2, 1, 'over', 3], [6, 1, 'back', 3], [10, 1, 'one', 1], [0, 2, 'back', 3], [5, 2, 'pencil', 2], [8, 2, 'long', 2], [10, 2, 'rug', 2],
      [0, 3, 'long', 2], [3, 3, 'long', 2], [7, 3, 'one', 1], [11, 3, 'rug', 2], [0, 4, 'one', 1], [3, 4, 'ell', 3], [7, 4, 'long', 2], [0, 5, 'long', 4], [8, 5, 'row', 3], [6, 5, 'hang', 1], [1, 6, 'one', 1], [3, 6, 'long', 2], [9, 6, 'one', 1], [0, 7, 'row', 4], [5, 7, 'long', 5],
    ],
    things: [[11.0, 7.0], [1.5, 4.5], [10.5, 4.5]],
    mice: [[3, 2, 1], [7, 6, -1]],
  },
];

// ── Cats ─────────

interface Coat {
  fur: string;
  mark: string;
  soft: string;
  pink: string;
  kind: 'tabby' | 'patches' | 'socks' | 'points' | 'plain';
}
type Mind = 'sleep' | 'dream' | 'peek' | 'grin';

function face(pen: Pen, coat: Coat, x: number, y: number, r: number, turn = 0, mind: Mind = 'sleep') {
  const { fur, mark, soft, pink, kind } = coat;
  pen.at(x, y, r, (p) => {
    const { look } = p;
    const line = deep(look, fur, 0.78);
    const ears = kind === 'points' ? mark : fur;
    for (const s of [-1, 1]) {
      p.form(kind === 'patches' && s > 0 ? mark : ears, (c) => {
        c.moveTo(s * 0.98, -0.08);
        c.quadraticCurveTo(s * 1.02, -0.8, s * 0.86, -1.16);
        c.quadraticCurveTo(s * 0.5, -1.02, s * 0.14, -0.66);
        c.closePath();
      });
      p.facet(pink, [s * 0.84, -0.5], [s * 0.8, -0.95], [s * 0.42, -0.66]);
    }
    const skull = (c: Ctx) => c.ellipse(0, 0, 1.06, 0.84, 0, 0, TAU);
    p.form(fur, skull);
    if (kind !== 'plain' && kind !== 'tabby') p.clip(skull, () => {
      if (kind === 'patches') p.disc(mark, 0.66, -0.4, 0.62, 0.56, 0.4);
      if (kind === 'points') p.disc(mark, 0, 0.26, 0.6, 0.62);
      if (kind === 'socks') p.blob(soft, [[0, -0.8], [0.18, -0.1], [0.62, 0.34], [0.5, 0.9], [-0.5, 0.9], [-0.62, 0.34], [-0.18, -0.1]], 0);
    });
    if (kind === 'tabby') {
      for (const [dx, long] of [[-0.24, 0.24], [0, 0.32], [0.24, 0.24]]) p.line(mark, 0.12, [dx, -0.74], [dx * 0.8, -0.74 + long]);
      for (const s of [-1, 1]) for (const dy of [0.02, 0.26]) p.line(mark, 0.09, [s * 1.0, dy], [s * 0.76, dy + 0.03]);
    }
    if (kind !== 'points') for (const s of [-1, 1]) p.disc(kind === 'socks' ? soft : light(look, soft, 0.2), s * 0.18, 0.36, 0.25, 0.2);
    const dark = kind === 'points' ? light(look, mark, 0.75) : line;
    // Eyes
    for (const s of [-1, 1]) {
      if (mind === 'peek' && s > 0) {
        p.disc(look.pale, 0.44, -0.02, 0.22, 0.19);
        p.disc(line, 0.36, 0, 0.09, 0.15);
        p.arc(line, 0.09, 0.44, 0.0, 0.23, Math.PI * 1.08, Math.PI * 1.92);
      } else if (mind === 'grin') p.arc(dark, 0.1, s * 0.45, 0.1, 0.19, Math.PI * 1.1, Math.PI * 1.9);
      else p.arc(dark, 0.1, s * 0.45, -0.04, 0.2, 0.12 * Math.PI, 0.88 * Math.PI);
    }
    p.facet(pink, [-0.12, 0.16], [0.12, 0.16], [0, 0.31]);
    if (mind === 'dream') {
      p.disc(line, 0, 0.5, 0.15, 0.17);
      p.disc(pink, 0, 0.58, 0.1, 0.08);
    } else for (const s of [-1, 1]) p.arc(dark, 0.07, s * 0.12, 0.33, 0.12, s > 0 ? 0.05 * Math.PI : 0.1 * Math.PI, s > 0 ? 0.9 * Math.PI : 0.95 * Math.PI);
    if (p.pixel > 13) for (const s of [-1, 1]) for (const [a, b] of [[0.2, 0.06], [0.34, 0.34]]) p.line(withAlpha(line, 0.8), 0.045, [s * 0.6, a], [s * 1.3, b]);
  }, turn, false, 0.075);
}

/** A soft body along a line. The back is on the left hand of the way. */
function trunk(pen: Pen, coat: Coat, way: readonly Dot[], widths: readonly number[], belly = true) {
  const { look } = pen;
  const { fur, mark, soft, kind } = coat;
  const spots = sampleLimb(way, widths, pen.pixel > 90 ? 8 : 5);
  const n = spots.length - 1;
  const across = spots.map((_, i): Dot => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(n, i + 1)]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[1] - a[1]) / long, -(b[0] - a[0]) / long];
  });
  /** A point at `t` of the way, `side` half widths to the left */
  const at = (t: number, side: number): Dot => {
    const f = Math.max(0, Math.min(n, t * n));
    const i = Math.min(n - 1, Math.floor(f));
    const [x, y, w] = [0, 1, 2].map((k) => mix(spots[i][k], spots[i + 1][k], f - i));
    return [x + across[i][0] * w * side, y + across[i][1] * w * side];
  };
  const trace = (c: Ctx) => {
    spots.forEach(([x, y, w], i) => c.lineTo(x + across[i][0] * w, y + across[i][1] * w));
    const [x1, y1, w1] = spots[n];
    const end = Math.atan2(across[n][1], across[n][0]);
    c.arc(x1, y1, w1, end, end + Math.PI);
    for (let i = n; i >= 0; i--) c.lineTo(spots[i][0] - across[i][0] * spots[i][2], spots[i][1] - across[i][1] * spots[i][2]);
    const [x0, y0, w0] = spots[0];
    const start = Math.atan2(across[0][1], across[0][0]);
    c.arc(x0, y0, w0, start + Math.PI, start + TAU);
    c.closePath();
  };
  pen.form(fur, trace);
  let long = 0;
  for (let i = 1; i <= n; i++) long += Math.hypot(spots[i][0] - spots[i - 1][0], spots[i][1] - spots[i - 1][1]);
  pen.clip(trace, () => {
    const steps = Math.max(3, Math.round(long / 0.3));
    if (belly && kind !== 'plain') pen.curve(soft, widths[0] * 0.7, Array.from({ length: steps + 1 }, (_, i) => at(i / steps, -0.92)));
    if (kind === 'tabby') {
      const count = Math.max(3, Math.round(long / 0.17));
      for (let i = 0; i <= count; i++) {
        const t = i / count;
        const deepest = belly ? 0.12 + 0.2 * (i % 2) : -0.5;
        pen.poly(mark, [at(t - 0.034 / long, 1.1), at(t + 0.034 / long, 1.1), at(t + 0.012 / long, deepest), at(t - 0.012 / long, deepest)], 0);
      }
    } else if (kind === 'patches') {
      const count = Math.max(2, Math.round(long / 0.62));
      for (let i = 0; i < count; i++) {
        const [x, y] = at((i + 0.6) / count, i % 2 ? 0.2 : 0.75);
        pen.disc(i % 3 === 1 ? deep(look, mark, 0.45) : mark, x, y, 0.2 - (i % 2) * 0.05, 0.16, i);
      }
    }
  });
  return at;
}

/** Leg with a paw at its end */
function leg(pen: Pen, coat: Coat, points: readonly Dot[], thick = 0.085, beans = false) {
  const { fur, mark, soft, pink, kind } = coat;
  pen.limb(fur, points, [thick, thick * 0.92]);
  const [x, y] = points[points.length - 1];
  const paw = kind === 'socks' ? soft : kind === 'points' ? mark : light(pen.look, fur, 0.14);
  const [px, py] = points[points.length - 2];
  const turn = Math.atan2(y - py, x - px);
  pen.ball(paw, x, y, thick * 1.28, thick * 1.12, turn);
  if (beans) {
    pen.disc(pink, x, y, thick * 0.5);
    for (const a of [-0.9, 0, 0.9]) pen.disc(pink, ...polar(thick * 0.86, turn + a, x, y), thick * 0.24);
  } else for (const s of [-0.4, 0.4]) {
    const [tx, ty] = polar(thick * 1.2, turn + s, x, y);
    pen.line(deep(pen.look, paw, 0.6), 0.013, [tx, ty], [mix(tx, x, 0.5), mix(ty, y, 0.5)]);
  }
}

const tail = (pen: Pen, coat: Coat, points: readonly Dot[], thick = 0.07) => {
  const { fur, mark, soft, kind } = coat;
  pen.limb(kind === 'points' ? mark : fur, points, [thick, thick, thick * 0.9]);
  const [x, y] = points[points.length - 1];
  if (kind === 'tabby' || kind === 'socks') pen.disc(kind === 'tabby' ? mark : soft, x, y, thick * 0.86);
  if (kind === 'tabby') for (let i = 1; i < points.length; i++) pen.disc(mark, ...between(points[i - 1], points[i], 0.6), thick * 0.5);
};

const shadow = (pen: Pen, trace: (c: Ctx) => void) => {
  const { ctx, look } = pen;
  ctx.save();
  ctx.translate(0.05, 0.075);
  ctx.fillStyle = withAlpha(look.ink, look.night ? 0.42 : 0.2);
  ctx.beginPath();
  trace(ctx);
  ctx.fill();
  ctx.restore();
};

/** Cats for one square. Each one fills it from 0 to 1. */
const ONES: readonly ((pen: Pen, coats: readonly Coat[], mind: Mind) => void)[] = [
  (p, [coat], mind) => { // Exactly as square as the square
    shadow(p, (c) => c.roundRect(0.05, 0.08, 0.9, 0.88, 0.26));
    tail(p, coat, [[0.9, 0.8], [1.06, 0.62], [1.02, 0.36], [1.12, 0.2]]);
    const body = (c: Ctx) => c.roundRect(0.05, 0.1, 0.9, 0.86, [0.34, 0.34, 0.2, 0.2]);
    p.form(coat.fur, body);
    p.clip(body, () => {
      if (coat.kind === 'tabby') for (const s of [0, 1]) for (const y of [0.42, 0.58, 0.74]) p.facet(coat.mark, [s, y - 0.035], [s, y + 0.035], [s ? 0.76 : 0.24, y + 0.01]);
      if (coat.kind === 'patches') p.disc(coat.mark, 0.1, 0.8, 0.26, 0.3);
      if (coat.kind !== 'plain') p.disc(coat.soft, 0.5, 0.94, 0.24, 0.22);
    });
    for (const x of [0.36, 0.64]) p.ball(coat.kind === 'socks' ? coat.soft : coat.kind === 'points' ? coat.mark : coat.fur, x, 0.9, 0.11, 0.075);
    face(p, coat, 0.5, 0.43, 0.34, 0, mind);
  },
  (p, [coat], mind) => { // Curled up
    shadow(p, (c) => c.ellipse(0.5, 0.52, 0.45, 0.43, 0, 0, TAU));
    const body = (c: Ctx) => c.ellipse(0.5, 0.5, 0.45, 0.43, 0, 0, TAU);
    p.form(coat.fur, body);
    p.clip(body, () => {
      if (coat.kind === 'tabby') for (let i = 0; i < 8; i++) {
        const a = -3.3 + i * 0.42;
        p.facet(coat.mark, polar(0.5, a - 0.08, 0.5, 0.5), polar(0.5, a + 0.08, 0.5, 0.5), polar(0.24, a, 0.5, 0.5));
      }
      if (coat.kind === 'patches') for (const [a, r] of [[-2.4, 0.2], [-0.7, 0.17]]) p.disc(coat.mark, ...polar(0.32, a, 0.5, 0.5), r);
      if (coat.kind !== 'plain') p.disc(coat.soft, 0.5, 0.62, 0.2, 0.15);
    });
    p.curve(deep(p.look, coat.fur, 0.5), 0.02, [[0.82, 0.34], [0.68, 0.44], [0.66, 0.62]]);
    tail(p, coat, [[0.92, 0.56], [0.82, 0.84], [0.52, 0.94], [0.26, 0.86]], 0.08);
    face(p, coat, 0.36, 0.58, 0.27, -0.24, mind);
  },
  (p, [coat], mind) => { // All four paws in the air
    shadow(p, (c) => c.ellipse(0.5, 0.56, 0.4, 0.42, 0, 0, TAU));
    tail(p, coat, [[0.5, 0.9], [0.66, 1.06], [0.9, 1.0]]);
    trunk(p, { ...coat, kind: coat.kind === 'patches' ? 'patches' : 'plain' }, [[0.5, 0.4], [0.5, 0.7]], [0.3, 0.34], false);
    p.disc(coat.soft, 0.5, 0.64, 0.2, 0.27);
    for (const s of [-1, 1]) {
      leg(p, coat, [[0.5 + s * 0.2, 0.52], [0.5 + s * 0.3, 0.4], [0.5 + s * 0.17, 0.33]], 0.072);
      leg(p, coat, [[0.5 + s * 0.24, 0.86], [0.5 + s * 0.4, 0.78], [0.5 + s * 0.36, 0.62]], 0.08, true);
    }
    face(p, coat, 0.5, 0.2, 0.27, 0.12, mind === 'sleep' ? 'dream' : mind);
  },
  (p, coats) => { // Three kittens in one square
    shadow(p, (c) => c.roundRect(0.08, 0.3, 0.88, 0.62, 0.3));
    for (const [k, x, y, turn] of [[0, 0.32, 0.34, 0.2], [1, 0.7, 0.4, -0.3], [2, 0.46, 0.7, 0.06]] as const) {
      const coat = coats[k % coats.length];
      trunk(p, coat, [[x + 0.1, y + 0.1], [x + (k === 1 ? 0.05 : 0.26), y + 0.14]], [0.16, 0.17]);
      tail(p, coat, [[x + 0.34 - k * 0.1, y + 0.18], [x + 0.4 - k * 0.1, y + 0.04]], 0.04);
      face(p, coat, x, y, 0.2, turn, k === 1 ? 'grin' : 'sleep');
    }
  },
  (p, [coat], mind) => { // The square is a hole, and the edge is a pillow
    p.flat(deep(p.look, coat.mark, 0.5), 0.02, 0.02, 0.96, 0.96);
    p.flat(withAlpha(p.look.ink, 0.35), 0.02, 0.02, 0.96, 0.2);
    p.clip((c) => c.rect(-0.2, 0.02, 1.4, 1.2), () => trunk(p, coat, [[0.5, 0.4], [0.5, 0.86]], [0.34, 0.4], false));
    face(p, coat, 0.5, 0.72, 0.33, 0.05, mind);
    for (const s of [-1, 1]) leg(p, coat, [[0.5 + s * 0.3, 0.86], [0.5 + s * 0.3, 1.02]], 0.085);
  },
  (p, [coat, second]) => { // A mother and a kitten on top
    ONES[1](p, [coat], 'grin');
    trunk(p, second, [[0.66, 0.26], [0.82, 0.32]], [0.15, 0.16]);
    tail(p, second, [[0.94, 0.36], [1.04, 0.5], [0.98, 0.62]], 0.04);
    face(p, second, 0.6, 0.24, 0.17, -0.1);
  },
];

/** A cat on its side, as long as it has to be */
function longCat(p: Pen, coat: Coat, n: number, mind: Mind, sag = 0) {
  const end = n - 0.42;
  const way: Dot[] = [[0.6, 0.56]];
  for (let k = 1; k < n; k++) way.push([mix(0.6, end, k / n), 0.55 - sag * Math.sin((k / n) * Math.PI)]);
  way.push([end, 0.58]);
  const widths = way.map((_, k) => (k === way.length - 1 ? 0.31 : 0.27));
  shadow(p, (c) => {
    c.roundRect(0.3, 0.3 - sag, n - 0.4, 0.6 + sag, 0.3);
  });
  tail(p, coat, [[end + 0.18, 0.5], [end + 0.46, 0.4], [end + 0.4, 0.12], [end + 0.56, -0.02]]);
  leg(p, coat, [[0.86, 0.7], [0.72, 0.88], [0.46, 0.93]], 0.08);
  leg(p, coat, [[end - 0.16, 0.78], [end - 0.4, 0.92], [end - 0.62, 0.92]], 0.085);
  const at = trunk(p, coat, way, widths);
  // A thigh, and an arm for a pillow
  p.curve(deep(p.look, coat.fur, 0.5), 0.022, [[end - 0.2, 0.82], [end - 0.26, 0.56], [end - 0.02, 0.42]]);
  leg(p, coat, [[end - 0.02, 0.84], [end - 0.2, 0.94], [end - 0.4, 0.94]], 0.085);
  leg(p, coat, [[0.7, 0.76], [0.42, 0.9], [0.14, 0.88]], 0.085);
  face(p, coat, 0.4, 0.5, 0.33, -0.12, mind);
  return at;
}

/** On its back, paws as far apart as they go */
function backCat(p: Pen, coat: Coat, n: number, mind: Mind) {
  const end = n - 0.95;
  shadow(p, (c) => c.roundRect(0.3, 0.24, n - 0.9, 0.62, 0.3));
  tail(p, coat, [[end + 0.2, 0.52], [end + 0.5, 0.6], [end + 0.76, 0.46], [end + 0.92, 0.56]]);
  for (const s of [-1, 1]) {
    leg(p, coat, [[0.95, 0.5 + s * 0.2], [0.5, 0.5 + s * 0.38], [0.12, 0.5 + s * 0.3]], 0.08, true);
    leg(p, coat, [[end, 0.5 + s * 0.2], [end + 0.36, 0.5 + s * 0.36], [end + 0.72, 0.5 + s * 0.32]], 0.09, true);
  }
  trunk(p, coat, [[0.85, 0.5], [(0.85 + end) / 2, 0.5], [end, 0.5]], [0.26, 0.28, 0.3], false);
  p.limb(coat.kind === 'plain' ? light(p.look, coat.fur, 0.25) : coat.soft, [[1.0, 0.5], [end + 0.02, 0.5]], [0.14, 0.17], 0);
  p.arc(deep(p.look, coat.fur, 0.4), 0.018, end - 0.1, 0.5, 0.05, 0.4, 3.6);
  face(p, coat, 0.58, 0.5, 0.31, -Math.PI / 2 + 0.2, mind === 'sleep' ? 'dream' : mind);
}

/** Flat on the belly, seen from above, from square to square downwards */
function rugCat(p: Pen, coat: Coat, n: number, mind: Mind) {
  const end = n - 0.5;
  shadow(p, (c) => c.roundRect(0.2, 0.25, 0.6, n - 0.45, 0.3));
  tail(p, coat, [[0.5, end + 0.2], [0.44, end + 0.4], [0.62, end + 0.56], [0.56, end + 0.74]]);
  for (const s of [-1, 1]) {
    leg(p, coat, [[0.5 + s * 0.16, 0.74], [0.5 + s * 0.38, 0.62], [0.5 + s * 0.4, 0.3]], 0.08);
    leg(p, coat, [[0.5 + s * 0.2, end - 0.02], [0.5 + s * 0.42, end + 0.02], [0.5 + s * 0.4, end + 0.3]], 0.085);
  }
  const at = trunk(p, coat, [[0.5, 0.7], [0.5, (0.7 + end) / 2], [0.5, end]], [0.24, 0.27, 0.3], false);
  p.curve(coat.kind === 'plain' ? deep(p.look, coat.fur, 0.25) : coat.mark, 0.05, [at(0.05, 0), at(0.5, 0), at(0.96, 0)]);
  face(p, coat, 0.5, 0.42, 0.33, 0, mind);
}

/** Round the corner: one word across, one word down */
function ellCat(p: Pen, coat: Coat, down: number, mind: Mind) {
  shadow(p, (c) => {
    c.roundRect(0.3, 0.28, 2.5, 0.58, 0.28);
    c.roundRect(2.2, 0.5, 0.58, down - 0.55, 0.28);
  });
  const end = down - 0.45;
  tail(p, coat, [[2.52, end + 0.16], [2.6, end + 0.42], [2.42, end + 0.56], [2.5, end + 0.74]]);
  leg(p, coat, [[2.4, end - 0.08], [2.16, end + 0.06], [2.12, end + 0.3]], 0.085);
  leg(p, coat, [[2.62, end - 0.06], [2.86, end + 0.06], [2.86, end + 0.28]], 0.085);
  leg(p, coat, [[0.86, 0.7], [0.72, 0.88], [0.46, 0.93]], 0.08);
  trunk(p, coat, [[0.6, 0.55], [1.5, 0.52], [2.16, 0.52], [2.47, 0.82], ...(down > 2 ? [[2.5, 1.6] as const] : []), [2.5, end]], [0.27, 0.27, 0.27, 0.27, 0.28, 0.3]);
  leg(p, coat, [[0.7, 0.76], [0.42, 0.9], [0.14, 0.88]], 0.085);
  face(p, coat, 0.4, 0.5, 0.33, -0.1, mind);
}

/** Asleep on the edge of a black square, arms and tail hang down over it */
function hangCat(p: Pen, coat: Coat, mind: Mind) {
  shadow(p, (c) => c.ellipse(0.5, 0.66, 0.44, 0.32, 0, 0, TAU));
  const body = (c: Ctx) => c.ellipse(0.5, 0.62, 0.45, 0.36, 0, 0, TAU);
  p.form(coat.fur, body);
  p.clip(body, () => {
    if (coat.kind === 'tabby') for (const dx of [-0.24, -0.08, 0.08, 0.24]) p.facet(coat.mark, [0.47 + dx, 0.24], [0.53 + dx, 0.24], [0.5 + dx, 0.42]);
    if (coat.kind === 'patches') p.disc(coat.mark, 0.8, 0.42, 0.24, 0.2);
  });
  tail(p, coat, [[0.88, 0.8], [1.0, 1.06], [0.9, 1.36], [1.0, 1.56]]);
  leg(p, coat, [[0.2, 0.9], [0.16, 1.2], [0.2, 1.52]], 0.088);
  leg(p, coat, [[0.68, 0.94], [0.7, 1.2], [0.66, 1.42]], 0.088);
  face(p, coat, 0.44, 0.76, 0.34, -0.06, mind);
}

// ── Things on the paper ─────────

function pencil(p: Pen, x: number, y: number, long: number, turn: number, colors: readonly [string, string, string]) {
  const { look } = p;
  const [paint, metal, wood] = colors;
  p.at(x, y, 1, (q) => {
    shadow(q, (c) => c.rect(-long / 2, -0.06, long * 0.95, 0.14));
    q.box(near(look, 350, 0.62), -long / 2 - 0.16, -0.075, 0.2, 0.15, 0.05);
    q.box(metal, -long / 2, -0.08, 0.16, 0.16);
    q.box(paint, -long / 2 + 0.16, -0.08, long - 0.46, 0.16);
    q.flat(light(look, paint, 0.4), -long / 2 + 0.17, -0.07, long - 0.48, 0.045);
    q.flat(deep(look, paint, 0.24), -long / 2 + 0.17, 0.03, long - 0.48, 0.04);
    q.poly(wood, [[long / 2 - 0.3, -0.08], [long / 2, 0], [long / 2 - 0.3, 0.08]]);
    q.facet(look.ink, [long / 2 - 0.1, -0.028], [long / 2, 0], [long / 2 - 0.1, 0.028]);
  }, turn);
}

/** Cup of tea from above */
function cup(p: Pen, x: number, y: number, tone: string, tea: string) {
  const { look } = p;
  p.at(x, y, 1, (q) => {
    shadow(q, (c) => c.arc(0, 0, 0.66, 0, TAU));
    q.ball(look.night ? light(look, tone, 0.35) : look.pale, 0, 0, 0.66);
    q.arc(tone, 0.045, 0, 0, 0.57, 0, TAU);
    q.limb(tone, [[0.3, 0.24], [0.52, 0.38], [0.62, 0.26]], [0.07, 0.06, 0.05]);
    q.ball(tone, 0, 0, 0.42);
    q.ball(tea, 0, 0.01, 0.34);
    q.arc(light(look, tea, 0.45), 0.035, 0, 0.01, 0.26, 3.5, 4.7);
    // Steam, seen from above, curls
    for (const [dx, dy] of [[-0.05, -0.05], [0.1, 0.1]]) q.curve(withAlpha(look.pale, 0.75), 0.035, [[dx - 0.08, dy], [dx, dy - 0.07], [dx + 0.05, dy + 0.02], [dx + 0.13, dy - 0.05]]);
  });
}

function eraser(p: Pen, x: number, y: number, tone: string, sleeve: string, turn: number) {
  p.at(x, y, 1, (q) => {
    shadow(q, (c) => c.roundRect(-0.36, -0.18, 0.72, 0.36, 0.07));
    q.box(tone, -0.36, -0.18, 0.72, 0.36, 0.09);
    q.box(sleeve, -0.04, -0.19, 0.4, 0.38, 0.02);
    q.flat(q.look.pale, 0.05, -0.18, 0.06, 0.36);
    q.flat(q.look.pale, 0.2, -0.18, 0.06, 0.36);
  }, turn);
}

function glasses(p: Pen, x: number, y: number, tone: string, turn: number) {
  p.at(x, y, 1, (q) => {
    for (const s of [-1, 1]) {
      q.line(tone, 0.045, [s * 0.4, -0.04], [s * 0.34, -0.36], [s * 0.26, -0.42]);
      q.disc(withAlpha(near(q.look, 200, 0.75), 0.5), s * 0.22, 0, 0.17, 0.155);
      q.arc(tone, 0.05, s * 0.22, 0, 0.17, 0, TAU);
      q.line(withAlpha(q.look.pale, 0.9), 0.025, [s * 0.22 - 0.07, 0.02], [s * 0.22 + 0.01, -0.08]);
    }
    q.arc(tone, 0.045, 0, 0.0, 0.055, Math.PI, TAU);
  }, turn);
}

/** On tiptoe from corner to corner, with a crumb of cheese */
function mouse(p: Pen, x: number, y: number, way: 1 | -1, fur: string, gold: string, pink: string) {
  p.at(x, y, 1, (q) => {
    const { look } = q;
    const line = deep(look, fur, 0.78);
    q.curve(pink, 0.026, [[-0.2, 0.08], [-0.36, 0.14], [-0.46, 0.02], [-0.6, 0.08]]);
    for (const [dx, dy] of [[-0.1, 0.16], [0.08, 0.17]]) q.limb(pink, [[dx, dy - 0.05], [dx + 0.05, dy + 0.02]], [0.022, 0.026], 0.012);
    q.blob(fur, [[0.32, 0.04], [0.14, -0.1], [-0.1, -0.12], [-0.26, 0.04], [-0.12, 0.14], [0.14, 0.14]]);
    for (const [ex, ey] of [[0.06, -0.13], [0.15, -0.1]]) {
      q.ball(fur, ex, ey, 0.075);
      q.disc(pink, ex, ey, 0.042);
    }
    q.disc(line, 0.2, -0.0, 0.02);
    q.disc(pink, 0.33, 0.035, 0.026);
    q.poly(gold, [[0.3, 0.1], [0.48, 0.02], [0.46, 0.17]]);
  }, way > 0 ? 0.7 : -0.7, false, 0.02);
}

/** Small pencil drawings where others write */
const DOODLES: readonly ((c: Ctx) => void)[] = [
  (c) => { // Fish
    c.moveTo(0.24, 0);
    c.quadraticCurveTo(0, -0.24, -0.16, 0);
    c.lineTo(-0.3, -0.13);
    c.lineTo(-0.28, 0.14);
    c.lineTo(-0.16, 0);
    c.quadraticCurveTo(0, 0.24, 0.24, 0);
    c.moveTo(0.13, -0.03);
    c.arc(0.12, -0.03, 0.015, 0, TAU);
  },
  (c) => { // Paw
    c.ellipse(0, 0.08, 0.13, 0.1, 0, 0, TAU);
    for (const [x, y] of [[-0.18, -0.04], [-0.065, -0.14], [0.065, -0.14], [0.18, -0.04]]) {
      c.moveTo(x + 0.045, y);
      c.ellipse(x, y, 0.045, 0.06, 0, 0, TAU);
    }
  },
  (c) => { // Heart
    c.moveTo(0, 0.2);
    c.bezierCurveTo(-0.34, -0.04, -0.2, -0.28, 0, -0.1);
    c.bezierCurveTo(0.2, -0.28, 0.34, -0.04, 0, 0.2);
  },
  (c) => { // Fish bone
    c.moveTo(-0.18, 0);
    c.lineTo(0.14, 0);
    for (const x of [-0.08, 0, 0.08]) {
      c.moveTo(x, -0.1);
      c.lineTo(x, 0.1);
    }
    c.moveTo(0.14, -0.1);
    c.quadraticCurveTo(0.34, 0, 0.14, 0.1);
    c.closePath();
    c.moveTo(-0.28, -0.1);
    c.lineTo(-0.18, 0);
    c.lineTo(-0.28, 0.1);
  },
  (c) => { // Ball of wool
    c.arc(0, 0, 0.19, 0, TAU);
    c.moveTo(-0.17, -0.06);
    c.quadraticCurveTo(0, 0.1, 0.17, -0.06);
    c.moveTo(-0.13, -0.13);
    c.quadraticCurveTo(0.06, 0, 0.04, 0.18);
    c.moveTo(0.1, 0.16);
    c.quadraticCurveTo(0.2, 0.26, 0.32, 0.18);
  },
];

// scheme-mode: semantic — bg is the paper, ink fills the black squares, foregrounds make the coats
export const crosswordCatNaps: PatternGenerator = {
  name: 'crossword-cat-naps',
  displayName: 'Crossword Cat Naps',
  description:
    'Cats have found a giant crossword and fallen asleep in it: curled into single squares, stretched over whole words, around a corner and across the black ones, while a paw holds the pencil and mice tiptoe from corner to corner.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const squareSize = getParam(options, paramDefs, 'squareSize');
    const cats = getParam(options, paramDefs, 'cats');
    const puzzle = getParam(options, paramDefs, 'puzzle');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.172, 34) * squareSize;
    const [slideX, slideY, lean, firstPuzzle, firstCoat, firstPose] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    const tilt = (0.055 + Math.abs(lean - 0.5) * 0.12) * (lean < 0.5 ? -1 : 1);
    ctx.rotate(tilt);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.024);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [cos, sin] = [Math.cos(tilt), Math.sin(tilt)];
    const [spanX, spanY] = [halfX * cos + halfY * Math.abs(sin), halfY * cos + halfX * Math.abs(sin)];
    const inside = (x: number, y: number, r: number) => Math.abs(x * cos - y * sin) < halfX + r && Math.abs(x * sin + y * cos) < halfY + r;

    // Colours
    const colors = brights;
    const gold = single ? toned(look, colors[0], 0.74) : near(look, 44, 0.74);
    const pink = single ? toned(look, colors[0], 0.66) : near(look, 355, 0.68);
    const paper = night ? toned(look, single ? bg : lerpColor(bg, near(look, 230, 0.4), 0.4), single ? 0.28 : 0.34) : lerpColor(bg, pale, 0.45);
    const block = night ? deep(look, bg, 0.72) : lerpColor(ink, single ? ink : near(look, 230, 0.2), 0.35);
    const rule = night ? lerpColor(paper, ink, 0.6) : lerpColor(paper, ink, 0.62);
    const graphite = lerpColor(paper, night ? pale : ink, 0.42);
    const coats: Coat[] = ([
      [single ? toned(look, colors[0], 0.62) : near(look, 28, 0.62), 'tabby'],
      [lerpColor(pale, gold, 0.16), 'patches'],
      [lerpColor(ink, pale, night ? 0.5 : 0.46), 'socks'],
      [lerpColor(pale, single ? ink : near(look, 30, 0.5), 0.2), 'points'],
      [lerpColor(ink, single ? pale : near(look, 230, 0.5), night ? 0.5 : 0.36), 'tabby'],
      [single ? toned(look, colors[0], 0.8) : near(look, 40, 0.76), 'plain'],
      [single ? toned(look, colors[0], night ? 0.56 : 0.36) : near(look, 16, 0.42), 'socks'],
      [lerpColor(pale, ink, 0.24), 'tabby'],
      [single ? toned(look, colors[0], night ? 0.66 : 0.5) : near(look, 200, 0.52), 'plain'],
      [single ? toned(look, colors[0], 0.7) : near(look, 24, 0.7), 'patches'],
    ] as const).map(([fur, kind]) => ({
      fur,
      kind,
      mark: kind === 'patches' ? (single ? toned(look, colors[0], 0.42) : near(look, 24, 0.5)) : kind === 'points' ? lerpColor(ink, single ? colors[0] : near(look, 24, 0.4), 0.4) : deep(look, fur, 0.4),
      soft: light(look, fur, 0.72),
      pink: distinct(fur, [pink, gold, ink], 40),
    }));

    ctx.fillStyle = paper;
    ctx.fillRect(-spanX, -spanY, spanX * 2, spanY * 2);
    const [offX, offY] = [slideX * COLUMNS, slideY * ROWS];
    const tiles: { bx: number; by: number; left: number; top: number; sheet: Puzzle }[] = [];
    for (let by = Math.floor((-spanY + offY) / ROWS); by * ROWS - offY < spanY; by++) for (let bx = Math.floor((-spanX + offX) / COLUMNS); bx * COLUMNS - offX < spanX; bx++) {
      const [left, top] = [bx * COLUMNS - offX, by * ROWS - offY];
      tiles.push({ bx, by, left, top, sheet: PUZZLES[wrap(bx + by * 2 + Math.floor(firstPuzzle * PUZZLES.length), PUZZLES.length)] });
    }

    // Warm light through a window with four panes
    const shine = night ? near(look, 44, 0.8) : lerpColor(gold, pale, 0.35);
    ctx.beginPath();
    const lap = 9.4;
    for (let i = Math.floor((-spanX - spanY) / lap) - 1; i * lap < spanX + spanY; i++) for (const [pane, wide] of [[0, 2.3], [2.6, 2.3]]) for (let j = Math.floor(-spanY / 7) - 1; j * 7 < spanY; j++) for (const row of [0, 3]) {
      const y = j * 7 + row + slideX * 5 + i * 1.7;
      const x = i * lap + pane + slideY * 6;
      const slant = 0.42;
      ctx.moveTo(x - y * slant, y);
      ctx.lineTo(x + wide - y * slant, y);
      ctx.lineTo(x + wide - (y + 2.7) * slant, y + 2.7);
      ctx.lineTo(x - (y + 2.7) * slant, y + 2.7);
      ctx.closePath();
    }
    ctx.fillStyle = withAlpha(shine, night ? 0.16 : 0.34);
    ctx.fill();

    // Black squares
    ctx.fillStyle = block;
    ctx.beginPath();
    for (const { left, top, sheet } of tiles) sheet.rows.forEach((row, y) => [...row].forEach((cell, x) => {
      if (cell === '#' && inside(left + x + 0.5, top + y + 0.5, 0.8)) ctx.rect(left + x, top + y, 1, 1);
    }));
    ctx.fill();
    // Lines
    ctx.strokeStyle = rule;
    ctx.lineWidth = Math.max(0.028, 1 / unit);
    ctx.beginPath();
    for (let x = Math.ceil(-spanX + wrap(offX, 1)) - wrap(offX, 1); x < spanX; x++) {
      ctx.moveTo(x, -spanY);
      ctx.lineTo(x, spanY);
    }
    for (let y = Math.ceil(-spanY + wrap(offY, 1)) - wrap(offY, 1); y < spanY; y++) {
      ctx.moveTo(-spanX, y);
      ctx.lineTo(spanX, y);
    }
    ctx.stroke();

    // What lies flat: pencil drawings, crumbs and the tracks of mice
    const covered = (sheet: Puzzle, x: number, y: number) =>
      sheet.naps.some(([nx, ny, nap, n]) => (nap === 'rug' ? x === nx && y >= ny && y < ny + n : nap === 'ell' ? (y === ny && x >= nx && x < nx + 3) || (x === nx + 2 && y >= ny && y < ny + n) : y === ny && x >= nx && x < nx + n));
    for (const { bx, by, left, top, sheet } of tiles) {
      sheet.rows.forEach((row, y) => [...row].forEach((cell, x) => {
        const [cx, cy] = [left + x + 0.5, top + y + 0.5];
        if (!inside(cx, cy, 0.8)) return;
        const [there, kind, dx, dy, turn] = rolls(placeAt(1, by * ROWS + y, bx * COLUMNS + x), 5);
        if (cell === '#') {
          // A black cat believes that nobody can see it
          if (there < 0.16 * cats && !sheet.naps.some(([nx, ny, nap]) => (nap === 'hang' && nx === x && ny === y - 1) || (nap === 'over' && nx === x - 1 && ny === y))) pen.at(cx, cy + 0.02, 0.42, (p) => {
            for (const s of [-1, 1]) p.poly(block, [[s * 1.0, -0.9], [s * 0.86, -1.62], [s * 0.3, -1.1]], 0);
            for (const s of [-1, 1]) {
              if (kind < 0.5) p.arc(gold, 0.13, s * 0.48, -0.1, 0.24, 0.12 * Math.PI, 0.88 * Math.PI);
              else {
                p.disc(gold, s * 0.48, 0, 0.27, 0.2);
                p.disc(block, s * 0.48 + 0.06, 0.01, 0.08, 0.17);
              }
              for (const k of [0.3, 0.5]) p.line(withAlpha(pale, 0.7), 0.05, [s * 0.5, k], [s * 1.0, k * 1.5 - 0.22]);
            }
            p.facet(pink, [-0.13, 0.28], [0.13, 0.28], [0, 0.42]);
          });
          return;
        }
        if (there < puzzle * 0.8 && !covered(sheet, x, y)) pen.at(cx + (dx - 0.5) * 0.14, cy + (dy - 0.5) * 0.14, 1, (p) => p.stroke(graphite, 0.034, pick(DOODLES, kind)), (turn - 0.5) * 0.7);
      }));
      // Crumbs around the eraser
      const [ex, ey] = sheet.things[1];
      const random = placeAt(2, by, bx);
      for (let k = 0; k < 16; k++) {
        const [a, r, long] = rolls(random, 3);
        if (k < 16 * puzzle * 1.2) pen.limb(pink, [polar(0.45 + r * 0.6, a * TAU, left + ex, top + ey), polar(0.45 + r * 0.6 + 0.05 + long * 0.05, a * TAU + 0.05, left + ex, top + ey)], [0.018, 0.012], 0.01);
      }
      for (const [mx, my, way] of sheet.mice) for (let k = 1; k < 6; k++) for (const s of [-1, 1]) {
        const along = -0.12 - k * 0.2;
        pen.disc(graphite, left + mx + 0.5 + along - s * 0.055 * way, top + my + 0.5 + along * way + s * 0.055, 0.034);
      }
    }

    // Cats, from the top down
    const mindOf = (roll: number): Mind => (roll < 0.62 ? 'sleep' : roll < 0.78 ? 'dream' : roll < 0.9 ? 'grin' : 'peek');
    const tools = [single ? toned(look, colors[0], 0.6) : near(look, 48, 0.7), lerpColor(ink, pale, 0.66), light(look, single ? colors[0] : near(look, 30, 0.6), 0.5)] as const;
    for (const { bx, by, left, top, sheet } of tiles) {
      const number = bx * 5 + by * 11 + Math.floor(firstCoat * coats.length);
      sheet.naps.forEach(([x, y, nap, n], k) => {
        const [there, mood, flip, more] = rolls(placeAt(3, by * ROWS + y, bx * COLUMNS + x), 4);
        const down = nap === 'rug' ? n : nap === 'ell' ? n : 1;
        const [cx, cy] = [left + x + (nap === 'rug' ? 0.5 : nap === 'ell' ? 1.5 : n / 2), top + y + down / 2];
        if (there > cats || !inside(cx, cy, Math.max(n, down) * 0.55 + 0.6)) return;
        const coatOf = (i: number) => coats[wrap(number + k * 3 + i * 7, coats.length)];
        // Nobody disappears on a black square
        const own = nap === 'over' || nap === 'hang' ? [0, 1, 2, 3].map(coatOf).find(({ fur }) => contrastRatio(fur, block) > (night ? 3 : 3.4)) ?? coatOf(0) : coatOf(0);
        const mind = mindOf(mood);
        const mirror = flip < 0.5 && nap !== 'pencil';
        const wide = nap === 'rug' || nap === 'hang' || nap === 'one' ? 1 : nap === 'ell' ? 3 : n;
        const straight = nap === 'ell' || nap === 'row';
        pen.at(left + x + (mirror && !straight ? wide : 0), top + y, 1, (p) => {
          if (nap === 'one') ONES[wrap(Math.floor(firstPose * ONES.length) + k + bx + by * 2, ONES.length)](p, [own, coatOf(1), coatOf(2)], mind);
          else if (nap === 'row') for (let i = 0; i < n; i++) p.at(i, 0, 1, (q) => ONES[i === Math.floor(more * n) ? 2 : 0](q, [coatOf(i)], i === Math.floor(mood * n) ? 'peek' : 'sleep'));
          else if (nap === 'long') longCat(p, own, n, mind);
          else if (nap === 'over') longCat(p, own, n, mind, 0.2);
          else if (nap === 'back') backCat(p, own, n, mind);
          else if (nap === 'rug') rugCat(p, own, n, mind);
          else if (nap === 'ell') ellCat(p, own, n, mind);
          else if (nap === 'hang') hangCat(p, own, mind);
          else {
            longCat(p, own, n, 'sleep');
            pencil(p, 1.5, 0.16, 2.5, -0.34 + more * 0.12, tools);
            leg(p, own, [[0.86, 0.62], [1.12, 0.52], [1.3, 0.27]], 0.09);
          }
        }, 0, mirror && !straight);
      });
    }

    // Things on top, and mice
    for (const { bx, by, left, top, sheet } of tiles) {
      const [a, b, c, tone, turn] = rolls(placeAt(4, by, bx), 5);
      const [[cx, cy], [ex, ey], [gx, gy]] = sheet.things;
      const some = (i: number) => single ? toned(look, colors[0], [night ? 0.8 : 0.4, 0.66][wrap(i, 2)]) : toned(look, colors[wrap(Math.floor(tone * 7) + i, colors.length)], 0.5);
      if (a < puzzle * 1.3 && inside(left + cx, top + cy, 0.8)) cup(pen, left + cx, top + cy, some(0), single ? toned(look, colors[0], 0.3) : near(look, 26, 0.4));
      if (b < puzzle * 1.3 && inside(left + ex, top + ey, 0.6)) eraser(pen, left + ex, top + ey, pink, some(1), -0.4 + turn);
      if (c < puzzle * 1.3 && inside(left + gx, top + gy, 0.6)) glasses(pen, left + gx, top + gy, some(2), (turn - 0.5) * 0.5);
      for (const [mx, my, way] of sheet.mice) if (inside(left + mx + 0.5, top + my + 0.5, 0.6)) mouse(pen, left + mx + 0.5, top + my + 0.5, way, lerpColor(ink, pale, night ? 0.6 : 0.5), gold, pink);
    }
    ctx.restore();
  },
};
