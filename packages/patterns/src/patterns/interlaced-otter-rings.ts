import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, tossLayout, withoutColor, type Rand, type TossItem } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'otterSize', label: 'Otter Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'interlace', label: 'Interlace (loose to dense)', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'river', label: 'River (calm to busy)', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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

/** A rolled up line, from the outside to the middle */
const scroll = (pen: Pen, color: string, width: number, x: number, y: number, r: number, from: number, turns = 1.6, way = 1) =>
  pen.stroke(color, width, (c) => {
    const steps = Math.ceil(turns * 14);
    for (let i = 0; i <= steps; i++) c.lineTo(...polar(r * (1 - (i / steps) * 0.88), from + (way * i * turns * TAU) / steps, x, y));
  });

// ── Knots: long bodies as lines that cross over and under ─────────

interface Strand {
  spots: readonly Dot[];
  /** Direction at every spot, from head to tail */
  heading: readonly number[];
  /** Half the thickness at every spot */
  wide: readonly number[];
  /** Length of the way up to every spot */
  along: readonly number[];
  long: number;
  /** The side of the belly, seen from head to tail: 1 is on the right */
  belly: 1 | -1;
}
interface Crossing {
  /** The strand on top and the one below, with the numbers of their spots */
  over: number;
  at: number;
  under: number;
  below: number;
  /** How much of the upper body to paint again, in spots */
  reach: number;
}
interface Knot {
  strands: readonly Strand[];
  crossings: readonly Crossing[];
}

/** Thickness from the neck over shoulders and hips to the tip of the tail */
const FIGURE: readonly Dot[] = [[0, 0.84], [0.07, 0.88], [0.16, 1.04], [0.32, 0.95], [0.52, 1.04], [0.62, 1.1], [0.7, 0.86], [0.8, 0.62], [0.92, 0.46], [1, 0.26]];
function girth(t: number): number {
  const i = Math.max(1, FIGURE.findIndex(([at]) => at >= t));
  const [[a, from], [b, to]] = [FIGURE[i - 1], FIGURE[i]];
  const k = (t - a) / (b - a);
  return mix(from, to, k * k * (3 - 2 * k));
}

function strandOf(path: (t: number) => Dot, thick: number, belly: 1 | -1): Strand {
  const count = 150;
  // Even steps along the way, so that ornaments keep their distance
  const raw = Array.from({ length: 601 }, (_, i) => path(i / 600));
  const lengths = [0];
  for (let i = 1; i < raw.length; i++) lengths.push(lengths[i - 1] + Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1]));
  const long = lengths[600];
  let k = 1;
  const spots = Array.from({ length: count + 1 }, (_, i): Dot => {
    const want = (i / count) * long;
    while (k < 600 && lengths[k] < want) k++;
    return between(raw[k - 1], raw[k], (want - lengths[k - 1]) / (lengths[k] - lengths[k - 1] || 1));
  });
  return {
    spots,
    heading: spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(count, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    }),
    wide: spots.map((_, i) => girth(i / count) * thick),
    along: spots.map((_, i) => (i / count) * long),
    long,
    belly,
  };
}

function knotOf(strands: readonly Strand[]): Knot {
  interface Meeting { a: number; i: number; b: number; j: number; aOver?: boolean }
  const meetings: Meeting[] = [];
  strands.forEach((one, a) => strands.forEach((two, b) => {
    if (b < a) return;
    const step = 2;
    for (let i = 0; i + step < one.spots.length; i += step) for (let j = a === b ? i + 12 : 0; j + step < two.spots.length; j += step) {
      const [[ax, ay], [bx, by], [cx, cy], [dx, dy]] = [one.spots[i], one.spots[i + step], two.spots[j], two.spots[j + step]];
      if (Math.abs(ax - cx) > 0.12 || Math.abs(ay - cy) > 0.12) continue;
      const det = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
      if (Math.abs(det) < 1e-9) continue;
      const s = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / det;
      const t = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / det;
      if (s >= 0 && s < 1 && t >= 0 && t < 1) meetings.push({ a, i: Math.round(i + s * step), b, j: Math.round(j + t * step) });
    }
  }));
  // Every body goes over and under by turns. Start with one and follow all that it meets.
  const visits = strands.map((_, n) => meetings.flatMap((m) => [...(m.a === n ? [{ m, at: m.i, first: true }] : []), ...(m.b === n ? [{ m, at: m.j, first: false }] : [])]).sort((p, q) => p.at - q.at));
  const isOver = ({ m, first }: { m: Meeting; first: boolean }) => (m.aOver === undefined ? undefined : m.aOver === first);
  const todo = strands.map((_, n) => n);
  while (todo.length > 0) {
    const next = Math.max(0, todo.findIndex((n) => visits[n].some((visit) => isOver(visit) !== undefined)));
    const [n] = todo.splice(next, 1);
    const known = visits[n].findIndex((visit) => isOver(visit) !== undefined);
    const start = known < 0 ? true : isOver(visits[n][known])! === (known % 2 === 0);
    visits[n].forEach((visit, k) => {
      if (isOver(visit) === undefined) visit.m.aOver = (k % 2 === 0 ? start : !start) === visit.first;
    });
  }
  return {
    strands,
    crossings: meetings.map(({ a, i, b, j, aOver }) => {
      const [over, at, under, below] = aOver ? [a, i, b, j] : [b, j, a, i];
      const turn = Math.abs(Math.sin(strands[over].heading[at] - strands[under].heading[below]));
      const spacing = strands[over].long / 150;
      const others = visits[over].map((visit) => Math.abs(visit.at - at)).filter((far) => far > 0);
      return { over, at, under, below, reach: Math.min((strands[under].wide[below] * 1.5) / Math.max(0.45, turn) / spacing + 2, Math.min(60, ...others) * 0.62) };
    }),
  };
}

type Weave = (thick: number, dense: number) => Strand[];

/** Several otters around a ring. Each one ends where the next but one begins. */
const wreath = (count: number, waves: readonly [number, number, number], radius: number, swings: readonly [number, number, number]): Weave => (thick, dense) => {
  const [lobes, swing] = [waves[Math.round(dense * 2)], swings[Math.round(dense * 2)]];
  const span = (2 * TAU) / count - (thick * 3.3) / radius;
  return Array.from({ length: count }, (_, n) => strandOf((t) => {
    const angle = (n / count) * TAU + t * span;
    return polar(radius + swing * Math.cos(lobes * angle + Math.PI * n), angle);
  }, thick, 1));
};

const WEAVES: readonly Weave[] = [
  wreath(3, [2.5, 3.5, 4.5], 0.74, [0.2, 0.175, 0.15]),
  // One otter in a flower, with its own tail in its paws
  (thick, dense) => {
    const [lobes, swing] = dense < 0.35 ? [1.5, 0.29] : dense > 0.75 ? [3.5, 0.165] : [2.5, 0.225];
    return [strandOf((t) => {
      const angle = t * (2 * TAU - thick * 3.6);
      return polar(0.72 + swing * Math.cos(lobes * angle), angle);
    }, thick, 1)];
  },
  wreath(4, [3, 4, 5], 0.76, [0.19, 0.165, 0.145]),
  // Four that are rings themselves, each through its neighbours
  (thick, dense) => Array.from({ length: 4 }, (_, n) => {
    const [x, y] = polar(0.5 - dense * 0.06, (n / 4) * TAU + TAU / 8);
    return strandOf((t) => polar(0.42, (n / 4) * TAU + TAU / 8 + 2.2 + t * (TAU - thick * 7.4), x, y), thick * 0.94, 1);
  }),
  wreath(2, [2, 3, 4], 0.72, [0.23, 0.2, 0.17]),
  // Three loops, each held by the next
  (thick, dense) => Array.from({ length: 3 }, (_, n) => {
    const middle = (n / 3) * TAU - 0.3;
    return strandOf((t) => {
      const a = 0.35 + t * (TAU - thick * 6.6);
      const [x, y] = [0.42 + Math.cos(a) * 0.52, Math.sin(a) * (0.42 + dense * 0.1)];
      return [Math.cos(middle) * x - Math.sin(middle) * y, Math.sin(middle) * x + Math.cos(middle) * y];
    }, thick * 0.96, 1);
  }),
];
const LONERS: readonly Weave[] = [
  // Curled up
  (thick) => [strandOf((t) => polar(0.7, t * (TAU - thick * 4.2)), thick, 1)],
  // An eight
  (thick) => [strandOf((t) => {
    const a = 0.5 + t * (TAU - thick * 3.6);
    return [0.86 * Math.sin(a), 0.52 * Math.sin(2 * a)];
  }, thick, 1)],
];

// ── Otters ─────────

interface Coat {
  fur: string;
  dark: string;
  mark: string;
  throat: string;
  nose: string;
}
type Act = 'hold' | 'sleep' | 'juggle' | 'laugh';

/** One body between two of its spots. The cut ends have no outline, so a piece can be painted over a crossing. */
function drawBand(pen: Pen, strand: Strand, coat: Coat, from: number, to: number, water: string, halo: boolean) {
  const { spots, heading, wide, along, belly } = strand;
  const [first, last] = [Math.max(0, Math.floor(from)), Math.min(spots.length - 1, Math.ceil(to))];
  if (last - first < 1) return;
  const side = (i: number, k: number): Dot => [spots[i][0] - Math.sin(heading[i]) * wide[i] * k, spots[i][1] + Math.cos(heading[i]) * wide[i] * k];
  const every = pen.pixel > 90 ? 1 : 2;
  const trace = (c: Ctx, k0: number, k1: number, a = first, b = last) => {
    for (let i = a; i < b; i += every) c.lineTo(...side(i, k0));
    c.lineTo(...side(b, k0));
    c.lineTo(...side(b, k1));
    for (let i = b; i > a; i -= every) c.lineTo(...side(i, k1));
    c.lineTo(...side(a, k1));
    c.closePath();
  };
  const { ctx } = pen;
  if (halo) {
    // A gap of water keeps the lower body away
    const inner = Math.max(1, Math.round((last - first) * 0.12));
    ctx.fillStyle = water;
    ctx.beginPath();
    const gap = 1 + 0.026 / Math.max(0.03, wide[Math.floor((first + last) / 2)]);
    trace(ctx, gap, -gap, first + inner, Math.max(first + inner + 1, last - inner));
    ctx.fill();
  }
  const edge = (k: number, color: string, width: number) => {
    ctx.beginPath();
    for (let i = first; i < last; i += every) ctx.lineTo(...side(i, k));
    ctx.lineTo(...side(last, k));
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(width, 0.8 / pen.pixel);
    ctx.strokeStyle = color;
    ctx.stroke();
  };
  for (const k of [1, -1]) edge(k, coat.dark, 0.034);
  ctx.fillStyle = coat.fur;
  ctx.beginPath();
  trace(ctx, 1, -1);
  ctx.fill();
  // The pale throat runs out along the belly
  const end = Math.min(last + 1, 62);
  if (first < end) {
    ctx.fillStyle = coat.throat;
    ctx.beginPath();
    const start = Math.max(0, first - 1);
    for (let i = start; i <= end; i++) ctx.lineTo(...side(i, belly * 0.97));
    for (let i = end; i >= start; i--) ctx.lineTo(...side(i, belly * mix(-0.05, 0.97, Math.max(0, i / 62) ** 1.7)));
    ctx.fill();
  }
  if (pen.pixel < 44) return;
  // Lines that follow the back, and strokes of fur between them
  edge(-belly * 0.66, coat.mark, 0.012);
  const pitch = 0.062;
  const tufts = (c: Ctx) => {
    for (let n = Math.ceil(along[first] / pitch); n * pitch <= along[last]; n++) {
      const i = Math.min(149, Math.round((n * pitch * 150) / strand.long));
      if (i < 6 || i > 140) continue;
      for (const [k, shift] of n % 2 ? [[-0.36, 0], [0.34, 0]] : [[0, 0]]) {
        const across = belly * k;
        if (i < 62 && k > 0.2) continue;
        const [x, y] = side(i, across);
        const [cos, sin] = [Math.cos(heading[i]), Math.sin(heading[i])];
        c.moveTo(x + cos * shift, y + sin * shift);
        c.quadraticCurveTo(x + cos * 0.022 + sin * 0.012 * belly, y + sin * 0.022 - cos * 0.012 * belly, x + cos * 0.05, y + sin * 0.05);
      }
    }
  };
  pen.stroke(coat.mark, 0.013, tufts);
}

function drawPaw(pen: Pen, coat: Coat, [x, y]: Dot, angle: number, size: number) {
  pen.at(x, y, size, (p) => {
    for (const a of [-0.62, -0.2, 0.22, 0.64]) p.limb(coat.fur, [[0, 0], polar(0.62, a)], [0.2, 0.17], 0.16);
    p.ball(coat.fur, 0, 0, 0.36, 0.33, 0, 0);
    if (p.pixel > 16) for (const a of [-0.62, -0.2, 0.22, 0.64]) p.disc(coat.dark, ...polar(0.74, a), 0.07);
  }, angle, false, 0.16);
}

/** Looks to the right. The neck is a little less than two units thick and ends at the origin. */
function drawOtterHead(pen: Pen, coat: Coat, act: Act) {
  const { fur, dark, throat, nose } = coat;
  const { look } = pen;
  pen.ball(fur, -0.24, -0.86, 0.24, 0.24);
  const skull: readonly Dot[] = [[-0.62, -0.66], [0, -1.0], [0.62, -1.02], [1.14, -0.72], [1.56, -0.42], [1.82, 0.04], [1.62, 0.56], [1.02, 0.84], [0.3, 0.92], [-0.62, 0.7]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  pen.form(fur, trace);
  pen.clip(trace, () => pen.blob(throat, [[-1.2, 0.02], [-0.3, 0.14], [0.5, 0.3], [0.86, -0.06], [1.3, -0.24], [2, -0.2], [2.2, 0.9], [0.6, 1.4], [-1.2, 1.2]], 0));
  // The cut end of the neck goes under the fur of the body
  pen.facet(fur, [-0.78, -0.6], [-0.4, -0.72], [-0.4, 0.14], [-0.78, 0.04]);
  pen.facet(throat, [-0.78, 0.04], [-0.4, 0.14], [-0.4, 0.72], [-0.78, 0.6]);
  pen.ball(fur, 0.06, -0.94, 0.25, 0.27, 0.2);
  pen.disc(dark, 0.08, -0.9, 0.11, 0.13);
  // A broad muzzle with whiskers
  if (pen.pixel > 13) for (const [dx, dy] of [[-0.62, 0.5], [-0.42, 0.82], [-0.08, 0.98]]) pen.line(nose, 0.045, [1.28 + dx * 0.15, 0.22], [1.28 + dx * 1.2, 0.2 + dy]);
  pen.ball(throat, 1.36, 0.16, 0.42, 0.36, 0.2, 0);
  if (pen.pixel > 13) for (const [x, y] of [[1.2, 0.12], [1.32, 0.24], [1.14, 0.28]]) pen.disc(nose, x, y, 0.04);
  pen.ball(nose, 1.7, -0.2, 0.27, 0.2, 0.5, 0);
  pen.disc(look.pale, 1.64, -0.3, 0.09, 0.05, 0.4);
  if (act === 'laugh' || act === 'juggle') pen.form(nose, (c) => {
    c.moveTo(1.7, 0.36);
    c.quadraticCurveTo(1.36, 0.52, 0.94, 0.4);
    c.quadraticCurveTo(1.06, 0.86, 1.36, 0.78);
    c.quadraticCurveTo(1.62, 0.68, 1.7, 0.36);
  }, 0);
  else pen.curve(nose, 0.09, [[1.74, 0.12], [1.6, 0.42], [1.3, 0.5], [1.04, 0.42]]);
  if (act === 'sleep' || act === 'laugh') pen.arc(nose, 0.12, 0.76, act === 'sleep' ? -0.44 : -0.24, 0.22, act === 'sleep' ? 0.2 : Math.PI * 1.1, act === 'sleep' ? Math.PI - 0.2 : Math.PI * 1.9);
  else {
    pen.disc(nose, 0.78, -0.36, 0.18, 0.21);
    pen.disc(look.pale, 0.84, -0.43, 0.07);
  }
}

const pebble = (pen: Pen, color: string, x: number, y: number, r: number) => {
  pen.ball(color, x, y, r, r * 0.82, 0.3);
  pen.disc(light(pen.look, color, 0.45), x - r * 0.3, y - r * 0.3, r * 0.3, r * 0.2, 0.4);
};

/** A fish with a carved pattern, about one unit long, head to the right */
function drawFish(pen: Pen, color: string, trim: string) {
  const dark = deep(pen.look, color, 0.72);
  pen.blob(trim, [[-0.3, 0], [-0.62, -0.22], [-0.56, 0], [-0.62, 0.22]]);
  pen.blob(trim, [[-0.08, -0.14], [0.02, -0.28], [0.18, -0.14]]);
  const body: readonly Dot[] = [[-0.38, 0], [-0.1, -0.15], [0.22, -0.16], [0.46, 0], [0.22, 0.16], [-0.1, 0.15]];
  pen.blob(color, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    for (const x of [-0.24, -0.1, 0.04]) for (const y of [-0.08, 0.03, 0.14]) pen.arc(trim, 0.022, x, y - 0.02, 0.07, -1.2, 1.2);
    pen.disc(trim, 0.52, 0, 0.3, 0.3);
  });
  pen.disc(dark, 0.34, -0.03, 0.032);
  pen.curve(dark, 0.022, [[0.2, -0.12], [0.15, 0], [0.2, 0.12]]);
}

/** All otters of a knot. The outer radius is one. */
function drawKnot(pen: Pen, knot: Knot, coats: readonly Coat[], acts: readonly Act[], water: string, toys: readonly string[], fish?: readonly [string, string]) {
  const { strands, crossings } = knot;
  const thick = strands[0].wide[24];
  // Legs first: they come out from under the bodies
  strands.forEach((strand, n) => {
    for (const [at, ahead] of [[25, -0.5], [92, 0.55]]) for (const side of [1, -1]) {
      const a = strand.heading[at] + (side * Math.PI) / 2;
      const [x, y] = strand.spots[at];
      const foot = polar(thick * 2, a - side * ahead, x, y);
      pen.limb(coats[n].fur, [[x, y], foot], [thick * 0.56, thick * 0.4], 0.034);
      drawPaw(pen, coats[n], foot, a - side * ahead * 1.6, thick * 1.12);
    }
  });
  if (fish) pen.at(0.02, 0.04, thick * 4.4, (p) => drawFish(p, ...fish), -0.5, false, 0.04);
  strands.forEach((strand, n) => {
    const [tip, r] = [strand.spots[150], strand.wide[150]];
    pen.disc(coats[n].dark, ...tip, r + 0.017);
    drawBand(pen, strand, coats[n], 0, 150, water, false);
    pen.disc(coats[n].fur, ...tip, r);
  });
  for (const { over, at, reach } of crossings) drawBand(pen, strands[over], coats[over], at - reach, at + reach, water, true);
  strands.forEach((strand, n) => {
    const coat = coats[n];
    // A carved joint at shoulder and hip
    if (pen.pixel > 44) for (const [i, r, way] of [[24, 0.74, 1], [93, 0.8, -1]]) {
      if (crossings.some(({ over, at, under, below, reach }) => (under === n && Math.abs(below - i) < 11) || (over === n && Math.abs(at - i) < reach * 0.2))) continue;
      pen.disc(coat.fur, ...strand.spots[i], thick * r * 0.94);
      scroll(pen, coat.mark, 0.02, ...strand.spots[i], thick * r * 0.86, strand.heading[i] + (way > 0 ? Math.PI : 0), 1.7, strand.belly * way);
    }
  });
  strands.forEach((strand, n) => {
    const coat = coats[n];
    const act = acts[n % acts.length];
    const [x, y] = strand.spots[0];
    const face = strand.heading[0] + Math.PI;
    const s = strand.belly;
    /** A place in front of the chest: ahead of the neck and out to the belly's side */
    const place = (ahead: number, out: number): Dot => [x + Math.cos(face) * ahead * thick - Math.sin(face) * -s * out * thick, y + Math.sin(face) * ahead * thick + Math.cos(face) * -s * out * thick];
    // The nearest tail, no matter whose
    let tail: Dot | undefined;
    let near = thick * 3.8;
    for (const other of strands) for (const i of [130, 136, 142]) {
      const far = Math.hypot(other.spots[i][0] - place(1.6, 0.6)[0], other.spots[i][1] - place(1.6, 0.6)[1]);
      if (far < near) [near, tail] = [far, other.spots[i]];
    }
    const shoulder = strand.spots[13];
    const showHead = () => pen.at(...place(0.25, 0), thick * 1.3, (head) => drawOtterHead(head, coat, act), strand.heading[0], true, 0.034 / (thick * 1.3));
    if (act === 'juggle') {
      const hand = place(1.7, 2.1);
      for (const [k, [ahead, out]] of [[2.6, 2.3], [3.5, 1.4], [3.7, 0.1]].entries()) pebble(pen, toys[k % toys.length], ...place(ahead, out), thick * 0.36);
      pen.limb(coat.fur, [shoulder, place(0.5, 1.9), hand], [thick * 0.5, thick * 0.4, thick * 0.34], 0.034);
      showHead();
      drawPaw(pen, coat, hand, face, thick * 1.05);
    } else if (tail) {
      const [hx, hy] = tail;
      const bend = between(place(0.3, 1.5), tail, 0.25);
      pen.limb(coat.fur, [shoulder, bend, tail], [thick * 0.5, thick * 0.4, thick * 0.34], 0.034);
      drawPaw(pen, coat, [hx, hy], Math.atan2(hy - bend[1], hx - bend[0]), thick * 1.05);
      showHead();
      if (Math.hypot(hx - place(1.4, 0)[0], hy - place(1.4, 0)[1]) > thick * 1.1) drawPaw(pen, coat, [hx, hy], Math.atan2(hy - bend[1], hx - bend[0]), thick * 1.05);
    } else showHead();
    if (act === 'sleep' && pen.pixel > 50) for (const [ahead, out, r] of [[2.7, -0.9, 0.14], [3.2, -1.6, 0.2], [3.9, -2.5, 0.28]]) pen.arc(coat.throat, 0.018, ...place(ahead, out), thick * r, 0, TAU);
  });
}

// ── The river ─────────

function drawReeds(pen: Pen, green: string, brown: string, own: Rand, count: number) {
  const { look } = pen;
  for (let i = 0; i < count; i++) {
    const [lean, high, bend, kind] = rolls(own, 4);
    const x = ((i + 0.5) / count - 0.5) * 1.1;
    const tip: Dot = [x + (lean - 0.5) * 0.7, -0.75 - high * 0.75];
    const mid: Dot = [x + (lean - 0.5) * 0.2, tip[1] * 0.5];
    const tone = lerpColor(green, i % 2 ? look.pale : look.ink, 0.14);
    if (kind < 0.42) {
      pen.curve(tone, 0.055, [[x, 0.1], mid, tip]);
      pen.limb(brown, [[tip[0], tip[1] + 0.06], [tip[0] + (lean - 0.5) * 0.1, tip[1] - 0.26]], [0.075, 0.07], 0.05);
      pen.line(tone, 0.035, [tip[0] + (lean - 0.5) * 0.1, tip[1] - 0.34], [tip[0] + (lean - 0.5) * 0.14, tip[1] - 0.48]);
    } else pen.limb(tone, [[x, 0.1], mid, [tip[0] + (bend - 0.5) * 0.7, tip[1] * (0.8 + bend * 0.3)]], [0.07, 0.065, 0.006], 0.045);
  }
  pen.blob(lerpColor(green, look.ink, 0.3), [[-0.7, 0.14], [-0.3, -0.06], [0.3, -0.05], [0.7, 0.14], [0, 0.26]], 0.045);
}

function drawLily(pen: Pen, green: string, flower: string, turn: number) {
  const { look } = pen;
  const pad = (c: Ctx) => {
    c.moveTo(0, 0);
    c.arc(0, 0, 0.9, turn + 0.3, turn + TAU - 0.3);
    c.closePath();
  };
  pen.form(green, pad);
  for (let i = 1; i < 7; i++) pen.line(lerpColor(green, look.ink, 0.35), 0.04, polar(0.14, turn + 0.3 + i * 0.81), polar(0.7, turn + 0.3 + i * 0.81));
  for (let ring = 0; ring < 2; ring++) for (let i = 0; i < 7 - ring * 2; i++) pen.at(0, 0, 1 - ring * 0.35, (p) => p.blob(ring ? light(look, flower, 0.4) : flower, [[0, 0], [0.16, -0.24], [0, -0.52], [-0.16, -0.24]]), (i / (7 - ring * 2)) * TAU + ring);
  pen.disc(distinct(flower, [look.pale, look.ink], 80), 0, 0, 0.1);
}

// scheme-mode: semantic — bg for the water, foregrounds for fur, reeds and fish
export const interlacedOtterRings: PatternGenerator = {
  name: 'interlaced-otter-rings',
  displayName: 'Interlaced Otter Rings',
  description:
    'Otters play so close that they have become knotwork: long bodies loop over and under in wreaths and rings, paws hold a tail that may belong to somebody else, a fish swims through untouched and one has dozed off.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const otterSize = getParam(options, paramDefs, 'otterSize');
    const interlace = getParam(options, paramDefs, 'interlace');
    const river = getParam(options, paramDefs, 'river');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 1, 250);
    const [firstWeave, firstCoat, actRoll, tilt] = rolls(forkRand(rand), 4);
    const layoutRand = forkRand(rand);
    const lineAt = forkPlaces(rand);

    // Colours
    const flat = (onLight: number, onDark: number) => toned(look, brights[0], night ? onDark : onLight);
    const tint = single ? brights[0] : near(look, 195, 0.5);
    const water = night ? toned(look, lerpColor(bg, tint, 0.5), 0.17) : lerpColor(bg, tint, single ? 0.12 : 0.4);
    const current = lerpColor(water, night ? pale : tint, night ? 0.2 : 0.42);
    const gleam = lerpColor(water, pale, night ? 0.34 : 0.75);
    const throat = lerpColor(pale, single ? bg : near(look, 38, 0.8), single ? 0 : 0.22);
    const furs = single ? [flat(0.2, 0.7), flat(0.44, 0.46), flat(0.3, 0.86), flat(0.56, 0.58)]
      : [lerpColor(near(look, 20, 0.36), ink, 0.12), near(look, 12, night ? 0.56 : 0.48), near(look, 42, night ? 0.72 : 0.64), lerpColor(near(look, 214, 0.42), ink, 0.08), near(look, 330, night ? 0.56 : 0.46)];
    const line = lerpColor(ink, furs[0], 0.12);
    const coats = furs.map((fur): Coat => ({
      fur,
      dark: contrastRatio(line, water) > 1.5 ? line : lerpColor(ink, pale, 0.02),
      mark: distinct(fur, [lerpColor(fur, ink, 0.55), lerpColor(fur, pale, 0.6), pale], 60),
      throat,
      nose: ink,
    }));
    const green = single ? flat(0.36, 0.5) : near(look, 135, night ? 0.48 : 0.42);
    const brown = lerpColor(single ? flat(0.24, 0.7) : near(look, 18, 0.36), ink, 0.1);
    const toys = [lerpColor(ink, pale, 0.6), distinct(water, brights, 90), lerpColor(ink, pale, 0.45)];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.004);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    pen.flat(water, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    // Streams of the river, in pairs of broken lines
    const lift = (x: number, row: number) => 0.028 * Math.sin(x * 5.2 + row * 0.8 + tilt * 6) + 0.016 * Math.sin(x * 11 + row * 2.1);
    const gap = 0.052;
    for (let row = Math.floor(-halfY / gap) - 1; row * gap < halfY + 0.1; row++) {
      const cell = 0.34;
      for (let i = Math.floor(-halfX / cell) - 1; i * cell < halfX + cell; i++) {
        const [there, from, long, curl] = rolls(lineAt(row, i), 4);
        if (there > 0.24 + river * 0.62) continue;
        const [x0, x1] = [(i + from) * cell, (i + from + 0.35 + long * 0.75) * cell];
        const points: Dot[] = Array.from({ length: 7 }, (_, k) => {
          const x = mix(x0, x1, k / 6);
          return [x, row * gap + lift(x, row)];
        });
        const tone = wrap(row, 3) === 0 ? gleam : current;
        pen.curve(tone, 0.0062, points);
        if (curl < river * 0.42) {
          const [ex, ey] = points[6];
          scroll(pen, tone, 0.0062, ex, ey - 0.018, 0.018, Math.PI / 2, 1.4, -1);
        }
      }
    }

    const short = Math.min(width, height);
    const hero = 0.355 * mix(1, otterSize, 0.8);
    const items = tossLayout(layoutRand, {
      width,
      height,
      granularity: short / unit,
      tiers: [{ radius: hero, jitter: 0.05 }, { radius: 0.17, jitter: 0.1 }, { radius: 0.095, jitter: 0.16 }, { radius: 0.045, jitter: 0.2, fill: 0.35 + river * 0.65 }],
      gap: 0.006,
    });
    const thickness = 0.116 * mix(1, otterSize, 0.45);
    const knots = new Map<number, Knot>();
    const knotAt = (kind: number, alone: boolean): Knot => {
      const key = kind + (alone ? 100 : 0);
      const ready = knots.get(key) ?? knotOf(alone ? LONERS[kind](thickness * 1.75, interlace) : WEAVES[kind](thickness * (kind === 2 || kind === 0 ? 0.94 : 1), interlace));
      knots.set(key, ready);
      return ready;
    };
    const far = (item: TossItem) => Math.hypot(item.x - width / 2, item.y - height / 2);
    for (const tier of [3, 2, 1, 0]) {
      const same = items.filter((item) => item.tier === tier).sort((a, b) => far(a) - far(b));
      same.forEach((item, rank) => {
        const own = forkRand(item.rand);
        const [kind, turn, mirror, hue, more] = rolls(own, 5);
        const [x, y, r] = [(item.x - width / 2) / unit, (item.y - height / 2) / unit, item.r / unit];
        const spot = (size: number, draw: (p: Pen) => void, angle = 0, rim = 0.03, flip = mirror < 0.5) => pen.at(x, y, size, draw, angle, flip, rim);
        if (tier === 0) {
          const start = Math.floor(firstCoat * coats.length) + rank;
          const crew = [0, 1, 2, 3].map((n) => coats[wrap(start + n * (coats.length === 5 ? 2 : 1), coats.length)]);
          const list: Act[] = [['hold', 'sleep', 'hold', 'laugh'], ['laugh', 'hold', 'juggle', 'hold'], ['hold', 'juggle', 'sleep', 'hold'], ['sleep', 'hold', 'laugh', 'hold']][wrap(rank + Math.floor(actRoll * 4), 4)] as Act[];
          const weave = wrap(rank + Math.floor(firstWeave * WEAVES.length), WEAVES.length);
          const meal = more < 0.75 ? ([distinct(water, [brights[Math.floor(hue * brights.length)], ink], 90), pale] as const) : undefined;
          spot(r * 1.02, (p) => drawKnot(p, knotAt(weave, false), crew, list, water, toys, meal), turn * TAU);
        } else if (tier < 3) {
          if (tier === 1 && kind < 0.72) spot(r * 1.02, (p) => drawKnot(p, knotAt(wrap(rank, 2), true), [coats[wrap(rank + 1, coats.length)]], [hue < 0.4 ? 'sleep' : hue < 0.7 ? 'juggle' : 'hold'], water, toys), turn * TAU, 0.05);
          else if (kind < 0.4 || tier === 1) pen.at(x, y + r * 0.72, r * 1.05, (p) => drawReeds(p, green, brown, own, 9), 0, mirror < 0.5, 0.05);
          else if (kind < 0.72) for (const k of [0, 1, 2]) {
            const angle = turn * TAU + (k * TAU) / 3;
            const [fx, fy] = polar(r * 0.55, angle, x, y);
            pen.at(fx, fy, r * 0.95, (p) => drawFish(p, distinct(water, [brights[(k + rank) % brights.length], ink], 80), throat), angle + Math.PI / 2, false, 0.04);
          }
          else spot(r * 0.95, (p) => drawLily(p, green, distinct(green, [brights[rank % brights.length], pale], 90), turn * TAU), 0, 0.05);
        } else if (kind < 0.44) {
          for (const k of [0, 1, 2]) scroll(pen, gleam, 0.008, ...polar(r * 0.5, turn * TAU + (k * TAU) / 3, x, y), r * 0.46, turn * TAU + (k * TAU) / 3 + Math.PI, 1.6);
        } else if (kind < 0.62) pen.at(x, y + r * 0.6, r * 1.1, (p) => drawReeds(p, green, brown, own, 4), 0, false, 0.07);
        else if (kind < 0.8) spot(r * 0.8, (p) => drawLily(p, green, distinct(green, [brights[rank % brights.length], pale], 90), turn * TAU), 0, 0.07);
        else for (const [dx, dy, k] of [[-0.4, 0.1, 0.5], [0.35, 0.2, 0.42], [0.02, -0.3, 0.34]]) pebble(pen, toys[Math.round(k * 10) % 3], x + dx * r, y + dy * r, r * k);
      });
    }
    ctx.restore();
  },
};
