import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, pictureTest, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'snakeWidth', label: 'Snake Width', type: 'slider', min: 0.75, max: 1.25, step: 0.01, defaultValue: 1 },
  { key: 'tangle', label: 'Tangle', type: 'slider', min: 0, max: 1, step: 0.01, defaultValue: 0.55 },
  { key: 'scales', label: 'Scales', type: 'slider', min: 0, max: 1, step: 0.01, defaultValue: 0.8 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (x: number, y: number, r: number, angle: number): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Motifs shrink more slowly than the control grows, so they stay readable at its
 * far end. The backing scale is folded in here, so the oversample law is `none`.
 */
const zoomOf = (granularity: number, options: PatternOptions) => (granularity > 1 ? granularity ** 0.68 : granularity) * getOversampleScale(options);

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.25);
  const single = strong.every((color) => color === ink || color === pale);
  return {
    bg,
    ink,
    pale,
    brights: single ? [0.62, 0.34, 0.8].map((by) => lerpColor(ink, pale, by)) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
  };
}
const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp01(Math.log(lightness(color) / lightness(ink)) / span);
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}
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
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.1 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
    ctx.fill();
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), 0);
  }
  /** Many small discs of one colour */
  dots(color: string, r: number, spots: readonly Dot[]) {
    this.form(
      color,
      (ctx) => {
        for (const [x, y] of spots) {
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, TAU);
        }
      },
      0,
    );
  }
  facet(color: string, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 70 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const trace = (more: number) => {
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
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = deep(look, color, 0.72);
      trace(Math.max(rim, 1.1 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
  }
  /** Many short lines of one colour */
  lines(color: string, width: number, list: readonly (readonly [Dot, Dot])[]) {
    this.stroke(color, width, (ctx) => {
      for (const [from, to] of list) {
        ctx.moveTo(...from);
        ctx.lineTo(...to);
      }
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
    ctx.strokeStyle = this.flatColor ?? color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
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
// ── Knots. A knot fills a circle of radius 1 and holds one or two snakes, tail first. ─────────

type Prop = 'none' | 'pot' | 'teapot' | 'hoops';

interface Shape {
  strands: Dot[][];
  /** Half the width of the thickest part */
  body: number;
  prop: Prop;
  /** Whether the snake passes behind the prop at this joint */
  behind?: (joint: Joint) => boolean;
  /** Where the hoops stand, 0 to 1 along the strand */
  hoops?: readonly number[];
}

/** A closed curve becomes a snake: it opens at its outermost point and the head leans out. */
function open(at: (t: number) => Dot, gap: number, lean = 0.16): Dot[] {
  const count = 480;
  let far = 0;
  const all = Array.from({ length: count }, (_, i) => at((i / count) * TAU));
  all.forEach((p, i) => {
    if (Math.hypot(...p) > Math.hypot(...all[far]) + 1e-6) far = i;
  });
  const used = Math.round(count * (1 - gap));
  return Array.from({ length: used }, (_, i) => {
    const [x, y] = all[(far + i) % count];
    const end = clamp01((i / used - 0.94) / 0.06);
    const out = 1 + lean * end * end;
    return [x * out, y * out];
  });
}

const smooth = (points: readonly Dot[]): Dot[] => sampleLimb(points, [1], 14).map(([x, y]) => [x, y]);

type Knot = (level: number) => Shape;

const KNOTS: Record<string, Knot> = {
  // Loops that weave like a carpet
  weave: (level) => {
    const [a, b] = ([[1, 2], [3, 2], [4, 3], [5, 4]] as Dot[])[level];
    const [sx, sy] = level === 0 ? [0.5, 0.86] : [0.76, 0.7];
    return { strands: [open((t) => [sx * Math.sin(a * t), sy * Math.sin(b * t)], [0.1, 0.055, 0.04, 0.03][level], 0.2)], body: [0.13, 0.112, 0.09, 0.07][level], prop: 'none' };
  },
  // A ring that is plaited with itself
  ring: (level) => {
    const [p, q] = ([[2, 3], [2, 5], [3, 5], [3, 7]] as Dot[])[level];
    const [middle, swing] = level < 2 ? [0.56, 0.3] : [0.59, 0.27];
    return { strands: [open((t) => polar(0, 0, middle + swing * Math.cos(q * t), p * t), [0.075, 0.06, 0.04, 0.035][level])], body: [0.12, 0.105, 0.082, 0.07][level], prop: 'none' };
  },
  // A flower of loops
  bloom: (level) => {
    const n = 3 + level;
    return { strands: [open((t) => [0.5 * Math.cos(t) + 0.36 * Math.cos((n - 1) * t), 0.5 * Math.sin(t) - 0.36 * Math.sin((n - 1) * t)], [0.07, 0.06, 0.05, 0.045][level])], body: [0.115, 0.1, 0.09, 0.078][level], prop: 'none' };
  },
  // Rolled up for a nap
  coil: (level) => {
    const turns = 2.1 + level * 0.45;
    const count = Math.round(turns * 40);
    return { strands: [Array.from({ length: count + 1 }, (_, i) => polar(0, 0, mix(0.86, 0.14, (i / count) ** 0.92), (i / count) * turns * TAU))], body: 0.14 - level * 0.017, prop: 'none' };
  },
  // Two that climb around each other
  pair: (level) => {
    const twists = 2 + Math.round(level * 0.7);
    const strand = (s: number): Dot[] => smooth([
      ...Array.from({ length: twists * 4 + 1 }, (_, i): Dot => {
        const u = i / (twists * 4);
        return [s * 0.25 * Math.sin(u * twists * Math.PI + 0.25), mix(0.88, -0.42, u)];
      }),
      [(twists % 2 ? -1 : 1) * s * 0.4, -0.66],
      [(twists % 2 ? -1 : 1) * s * 0.52, -0.85],
      [(twists % 2 ? -1 : 1) * s * 0.28, -0.9],
    ]);
    return { strands: [strand(1), strand(-1)], body: 0.1 - level * 0.006, prop: 'none' };
  },
  // Loops in a row, like handwriting without a word
  scroll: (level) => {
    const loops = 2 + level;
    const wide = 0.92;
    return { strands: [Array.from({ length: loops * 48 }, (_, i): Dot => {
      const u = i / (loops * 48 - 1);
      const t = (u * loops + 0.5) * TAU;
      const r = [0.4, 0.34, 0.28, 0.25][level];
      return [mix(-wide, wide, u) - r * 1.05 * Math.sin(t) * Math.sin(Math.PI * clamp01(u * 1.06)) ** 0.3, r * 1.3 * Math.cos(t) + Math.sin(u * TAU) * 0.08];
    })], body: [0.115, 0.1, 0.085, 0.072][level], prop: 'none' };
  },
  // A heart, its two tails twisted together
  heart: (level) => {
    const turns = 1 + Math.min(2, level);
    const strand = (s: number): Dot[] => {
      const side = turns % 2 ? -s : s;
      return smooth([
        [s * 0.3, 0.97],
        ...Array.from({ length: turns * 2 + 1 }, (_, i): Dot => [s * 0.13 * Math.cos((i / 2) * Math.PI), mix(0.88, 0.5, i / (turns * 2))]),
        [side * 0.42, 0.24], [side * 0.72, -0.04], [side * 0.86, -0.34], [side * 0.72, -0.66], [side * 0.42, -0.76], [side * 0.21, -0.58], [side * 0.15, -0.36],
      ]);
    };
    return { strands: [strand(1), strand(-1)], body: 0.088, prop: 'none' };
  },
  // Up and around a flower pot
  pot: (level) => {
    const turns = 1.5 + level * 0.5;
    const count = Math.round(turns * 40);
    const top = -0.24;
    const path: Dot[] = Array.from({ length: count + 1 }, (_, i) => {
      const u = i / count;
      return [Math.sin(u * turns * TAU) * mix(0.5, 0.62, u), mix(0.78, top, u)];
    });
    const side = Math.sin(turns * TAU) >= -0.01 && Math.cos(turns * TAU) > 0 ? 1 : -1;
    const tail: Dot[] = smooth([[-0.9, 0.62], [-0.62, 0.86], [-0.3, 0.84], [0, 0.78]]);
    const neck: Dot[] = smooth([[0, top], [side * 0.5, top - 0.1], [side * 0.72, top - 0.32], [side * 0.62, top - 0.56], [side * 0.36, top - 0.6]]);
    const strand = [...tail.slice(0, -1), ...path, ...neck.slice(1)];
    // It climbs to the right in front of the pot and back to the left behind it
    return { strands: [strand], body: 0.1 - level * 0.008, prop: 'pot', behind: ({ y, ny }) => ny > 0 && y > top + 0.01 && y < 0.79 };
  },
  // Into a teapot and out at the spout
  teapot: () => ({
    strands: [
      smooth([[-0.5, 0.92], [0.0, 0.84], [0.5, 0.9], [0.9, 0.66], [0.98, 0.2], [0.86, -0.36], [0.6, -0.74], [0.24, -0.86], [0.02, -0.66], [0.02, -0.3], [0.02, 0.1]]),
      smooth([[-0.44, 0.24], [-0.58, 0.02], [-0.72, -0.2], [-0.86, -0.42], [-0.84, -0.66], [-0.62, -0.76]]),
    ],
    body: 0.1,
    prop: 'teapot',
  }),
  // Through three hoops
  hoops: (level) => ({
    strands: [Array.from({ length: 140 }, (_, i): Dot => {
      const u = i / 139;
      return [mix(-0.95, 0.95, u), Math.sin(u * TAU * (1 + level * 0.25) + 0.4) * (0.26 + level * 0.05) - 0.05];
    })],
    body: 0.1,
    prop: 'hoops',
    hoops: [0.2, 0.47, 0.74],
  }),
};

interface Joint {
  x: number;
  y: number;
  nx: number;
  ny: number;
  w: number;
}
interface Strand {
  joints: Joint[];
  /** Length between two joints */
  step: number;
  body: number;
}
interface Piece {
  strand: number;
  from: number;
  to: number;
  over: boolean;
  /** Joint of the crossing */
  at: number;
}
interface Tied {
  strands: Strand[];
  pieces: Piece[];
  shape: Shape;
}

const STEP = 0.028;

function makeStrand(points: readonly Dot[], body: number, width: number): Strand {
  const steps = points.slice(1).map((p, i) => Math.hypot(p[0] - points[i][0], p[1] - points[i][1]));
  const total = steps.reduce((sum, step) => sum + step, 0);
  const count = Math.max(8, Math.round(total / STEP));
  const spots: Dot[] = [];
  let [i, walked] = [0, 0];
  for (let k = 0; k <= count; k++) {
    const goal = (k / count) * total;
    while (i < steps.length - 1 && walked + steps[i] < goal) walked += steps[i++];
    spots.push(between(points[i], points[i + 1], clamp01((goal - walked) / Math.max(1e-6, steps[i]))));
  }
  const full = body * width;
  const joints = spots.map(([x, y], k): Joint => {
    const [a, b] = [spots[Math.max(0, k - 1)], spots[Math.min(count, k + 1)]];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const tail = clamp01((k * (total / count)) / Math.min(1.5, total * 0.4));
    const neck = clamp01(((count - k) * (total / count)) / (body * 4));
    return { x, y, nx: (b[1] - a[1]) / length, ny: -(b[0] - a[0]) / length, w: full * (0.1 + 0.9 * Math.sin((tail * Math.PI) / 2)) * (0.8 + 0.2 * neck) };
  });
  return { joints, step: total / count, body: full };
}

/** Finds every crossing and lets each snake go over and under in turn. */
function tie(shape: Shape, width: number): Tied {
  const strands = shape.strands.map((points) => makeStrand(points, shape.body, width));
  interface Visit {
    strand: number;
    at: number;
    id: number;
  }
  const visits: Visit[] = [];
  let id = 0;
  strands.forEach((p, a) => strands.forEach((q, b) => {
    if (b < a) return;
    for (let i = 0; i < p.joints.length - 1; i++) {
      const [p0, p1] = [p.joints[i], p.joints[i + 1]];
      for (let j = a === b ? i + 3 : 0; j < q.joints.length - 1; j++) {
        const q0 = q.joints[j];
        if (Math.abs(q0.x - p0.x) + Math.abs(q0.y - p0.y) > 0.1) continue;
        const q1 = q.joints[j + 1];
        const [rx, ry, sx, sy] = [p1.x - p0.x, p1.y - p0.y, q1.x - q0.x, q1.y - q0.y];
        const d = rx * sy - ry * sx;
        if (Math.abs(d) < 1e-9) continue;
        const [t, u] = [((q0.x - p0.x) * sy - (q0.y - p0.y) * sx) / d, ((q0.x - p0.x) * ry - (q0.y - p0.y) * rx) / d];
        if (t < 0 || t >= 1 || u < 0 || u >= 1) continue;
        visits.push({ strand: a, at: i + t, id }, { strand: b, at: j + u, id });
        id++;
      }
    }
  }));
  const above = new Map<number, { strand: number; at: number; over: boolean }>();
  const pieces: Piece[] = [];
  strands.forEach(({ joints }, strand) => {
    const own = visits.filter((visit) => visit.strand === strand).sort((a, b) => a.at - b.at);
    let over = strand === 1;
    const last = joints.length - 1;
    if (!own.length) pieces.push({ strand, from: 0, to: last, over: false, at: -1 });
    own.forEach((visit, k) => {
      const met = above.get(visit.id);
      over = met ? !met.over : !over;
      if (!met) above.set(visit.id, { strand, at: visit.at, over });
      pieces.push({
        strand,
        from: k ? Math.floor((own[k - 1].at + visit.at) / 2) : 0,
        to: k < own.length - 1 ? Math.floor((own[k + 1].at + visit.at) / 2) : last,
        over,
        at: visit.at,
      });
    });
  });
  if (shape.behind) {
    // The prop decides instead: cut wherever the snake goes behind it or comes back
    pieces.length = 0;
    const { joints } = strands[0];
    const last = joints.length - 1;
    let from = 0;
    for (let k = 1; k <= last; k++) {
      const [was, is] = [shape.behind(joints[k - 1]), shape.behind(joints[k])];
      if (was === is && k < last) continue;
      pieces.push({ strand: 0, from, to: k, over: !was, at: -1 });
      from = k;
    }
  }
  return { strands, pieces, shape };
}

// ── Skins ─────────

interface Skin {
  base: string;
  mark: string;
  third: string;
  /** One of PATTERNS, or -1 for a plain skin */
  pattern: number;
}
const PATTERNS = 12;

function drawPiece(pen: Pen, strand: Strand, skin: Skin, from: number, to: number, detail: number, shadowAt = -1) {
  const { look, pixel } = pen;
  const { joints, step, body } = strand;
  const last = joints.length - 1;
  const side = (more: number, plus = 0, a = Math.max(0, from), b = Math.min(last, to + 1)) => (c: Ctx) => {
    for (let i = a; i <= b; i++) c.lineTo(joints[i].x + joints[i].nx * (joints[i].w * more + plus), joints[i].y + joints[i].ny * (joints[i].w * more + plus));
    for (let i = b; i >= a; i--) c.lineTo(joints[i].x - joints[i].nx * (joints[i].w * more + plus), joints[i].y - joints[i].ny * (joints[i].w * more + plus));
    c.closePath();
  };
  if (shadowAt >= 0) {
    const reach = Math.round((body * 1.25) / step);
    const [a, b] = [Math.max(from, Math.floor(shadowAt - reach)), Math.min(to, Math.ceil(shadowAt + reach))];
    for (const more of [1.7, 1.42]) pen.form(withAlpha(look.ink, 0.24), side(more, 0.012, a, b), 0);
  }
  const rim = Math.max(0.014, 1 / pixel);
  pen.form(deep(look, skin.base, 0.78), side(1, rim), 0);
  pen.form(skin.base, side(1), 0);

  /** Along the body in half widths, across it from -1 to 1 */
  const at = (s: number, t: number): Dot => {
    const k = Math.max(0, Math.min(last, (s * body) / step));
    const i = Math.min(last - 1, Math.floor(k));
    const [p, q, f] = [joints[i], joints[i + 1], k - i];
    const w = mix(p.w, q.w, f) * t;
    return [mix(p.x, q.x, f) + mix(p.nx, q.nx, f) * w, mix(p.y, q.y, f) + mix(p.ny, q.ny, f) * w];
  };
  const unit = body / step;
  const every = (period: number, draw: (s: number, k: number) => void) => {
    for (let k = Math.floor((from / unit - 2) / period); k * period < to / unit + 2; k++) if (k >= 0) draw(k * period, k);
  };
  const { mark, third, pattern } = skin;
  const patch = (color: string, ...points: Dot[]) => pen.poly(color, points.map(([s, t]) => at(s, t)), 0);
  if (pixel * body < 2.6) {
    if (pattern < 0) return;
    // Too small for the real skin: plain bands still tell the snakes apart
    const wide = pattern % 3 === 1 ? 1 : 0.6;
    pen.form(mark, (c) => every(3.2, (s) => {
      c.moveTo(...at(s, -wide));
      for (const [a, b] of [[s, wide], [s + 1.6, wide], [s + 1.6, -wide]]) c.lineTo(...at(a, b));
      c.closePath();
    }), 0);
    return;
  }
  pen.clip(side(1), () => {
    if (pattern < 0) every(1, (s) => patch(light(look, skin.base, 0.16), [s, -0.2], [s + 1.05, -0.2], [s + 1.05, 0.2], [s, 0.2]));
    else if (pattern === 0) every(2.6, (s) => {
      patch(mark, [s, 0], [s + 0.55, 0.62], [s + 1.1, 1], [s + 1.65, 0.62], [s + 2.2, 0], [s + 1.65, -0.62], [s + 1.1, -1], [s + 0.55, -0.62]);
      patch(third, [s + 0.62, 0], [s + 1.1, 0.42], [s + 1.58, 0], [s + 1.1, -0.42]);
    });
    else if (pattern === 1) every(3, (s) => {
      patch(mark, [s, -1.1], [s, 1.1], [s + 1.5, 1.1], [s + 1.5, -1.1]);
      patch(third, [s + 0.3, -1.1], [s + 0.3, 1.1], [s + 0.55, 1.1], [s + 0.55, -1.1]);
      patch(third, [s + 0.95, -1.1], [s + 0.95, 1.1], [s + 1.2, 1.1], [s + 1.2, -1.1]);
    });
    else if (pattern === 2) every(2, (s) => patch(mark, [s - 0.3, -0.5], [s + 1, 0.25], [s + 2, -0.5], [s + 2.3, -0.05], [s + 1, 0.85], [s - 0.3, -0.05]));
    else if (pattern === 3) every(2.5, (s, k) => pen.blob(k % 3 === 2 ? third : mark, ([[s, 0.1], [s + 0.6, 0.72], [s + 1.5, 0.66], [s + 1.9, -0.05], [s + 1.3, -0.7], [s + 0.5, -0.6]] as Dot[]).map(([a, b]) => at(a, b)), 0));
    else if (pattern === 4) every(1, (s) => {
      patch(mark, [s, 0.34], [s + 1.05, 0.34], [s + 1.05, 0.74], [s, 0.74]);
      patch(mark, [s, -0.34], [s + 1.05, -0.34], [s + 1.05, -0.74], [s, -0.74]);
      patch(third, [s, -0.1], [s + 1.05, -0.1], [s + 1.05, 0.1], [s, 0.1]);
    });
    else if (pattern === 5) every(4.4, (s) => {
      patch(mark, [s, -1.1], [s, 1.1], [s + 1.9, 1.1], [s + 1.9, -1.1]);
      for (const by of [0.42, 1.1]) patch(third, [s + 1.9 + by - 0.42, -1.1], [s + 1.9 + by - 0.42, 1.1], [s + 2.14 + by - 0.42, 1.1], [s + 2.14 + by - 0.42, -1.1]);
    });
    else if (pattern === 6) every(1.7, (s, k) => {
      pen.dots(mark, body * 0.36, [at(s, k % 2 ? 0.44 : -0.44)]);
      pen.dots(third, body * 0.15, [at(s, k % 2 ? 0.44 : -0.44), at(s, k % 2 ? -0.62 : 0.62)]);
    });
    else if (pattern === 7) every(0.8, (s, k) => {
      for (let j = 0; j < 4; j++) if ((k + j) % 2) patch(j === 1 || j === 2 ? mark : third, [s, -1.1 + j * 0.55], [s + 0.82, -1.1 + j * 0.55], [s + 0.82, -0.55 + j * 0.55], [s, -0.55 + j * 0.55]);
    });
    else if (pattern === 8) every(1.35, (s, k) => patch(k % 2 ? third : mark, [s, -1.1], [s + 0.9, 0], [s, 1.1], [s + 0.62, 1.1], [s + 1.52, 0], [s + 0.62, -1.1]));
    else if (pattern === 9) every(2.8, (s) => {
      patch(mark, [s, 1.1], [s + 0.55, 0.14], [s + 0.55, -0.14], [s, -1.1], [s + 1.9, -1.1], [s + 1.35, -0.14], [s + 1.35, 0.14], [s + 1.9, 1.1]);
      pen.dots(third, body * 0.2, [at(s + 2.35, 0)]);
    });
    else if (pattern === 10) every(2.4, (s, k) => {
      pen.dots(k % 2 ? mark : third, body * 0.24, Array.from({ length: 5 }, (_, i) => {
        const [a, b] = polar(s + 1, 0, 0.42, i * 1.257);
        return at(a, b);
      }));
      pen.dots(k % 2 ? third : mark, body * 0.22, [at(s + 1, 0)]);
    });
    else every(2.2, (s) => {
      patch(mark, [s, 1.1], [s + 1.1, 0.05], [s + 2.2, 1.1]);
      patch(third, [s + 1.1, -1.1], [s + 2.2, -0.05], [s + 3.3, -1.1]);
    });
    // The net of small scales, finest on the calmest skins
    if (detail > 0.02 && pixel * body > 6) pen.stroke(withAlpha(look.ink, 0.1 + detail * 0.2), 0.006, (c) => {
      const gap = 0.52;
      const first = Math.floor(from / unit / gap);
      for (let k = first - 4; k * gap < to / unit + 0.1; k++) for (const way of [1, -1]) {
        if (k < 0) continue;
        for (let n = 0; n <= 4; n++) {
          const [x, y] = at((k + n) * gap, way * (-1 + n * 0.5));
          if (n) c.lineTo(x, y);
          else c.moveTo(x, y);
        }
      }
    });
    // Round: light on one side, shade on the other
    const strip = (color: string, a: number, b: number) => pen.form(color, (c) => {
      for (let i = Math.max(0, from); i <= Math.min(last, to + 1); i++) c.lineTo(joints[i].x + joints[i].nx * joints[i].w * a, joints[i].y + joints[i].ny * joints[i].w * a);
      for (let i = Math.min(last, to + 1); i >= Math.max(0, from); i--) c.lineTo(joints[i].x + joints[i].nx * joints[i].w * b, joints[i].y + joints[i].ny * joints[i].w * b);
      c.closePath();
    }, 0);
    strip(withAlpha(look.ink, 0.2), -0.5, -1.1);
    if (pixel * body > 6) {
      strip(withAlpha(look.ink, 0.16), -0.76, -1.1);
      strip(withAlpha(look.ink, 0.1), 0.84, 1.1);
    }
    strip(withAlpha(look.pale, 0.34), 0.34, 0.6);
  });
}

function drawHead(pen: Pen, skin: Skin, mood: number, tongue: string, wear: number, cloth: string) {
  const { look } = pen;
  const { base, mark, third } = skin;
  // The tongue first, then the head over it
  pen.stroke(tongue, 0.2, (c) => {
    c.moveTo(2.5, 0);
    c.quadraticCurveTo(3.1, 0.25, 3.5, 0);
    c.lineTo(3.95, -0.34);
    c.moveTo(3.5, 0);
    c.lineTo(3.98, 0.24);
  });
  pen.blob(base, [[-0.35, -0.82], [0.5, -1.12], [1.4, -1.32], [2.2, -1.08], [2.72, -0.5], [2.84, 0], [2.72, 0.5], [2.2, 1.08], [1.4, 1.32], [0.5, 1.12], [-0.35, 0.82]], 0.16);
  pen.blob(mark, [[-0.3, 0], [0.15, -0.5], [0.9, -0.34], [1.3, 0], [0.9, 0.34], [0.15, 0.5]], 0);
  pen.disc(third, 0.42, 0, 0.24, 0.18);
  pen.blob(light(look, base, 0.45), [[2.1, -0.75], [2.55, -0.45], [2.7, 0], [2.55, 0.45], [2.1, 0.75], [2.3, 0]], 0);
  for (const s of [-1, 1]) {
    pen.disc(withAlpha(tongue, 0.5), 2.0, s * 0.98, 0.26, 0.17);
    pen.disc(look.ink, 2.55, s * 0.2, 0.07);
    if (mood === 1) pen.stroke(look.ink, 0.13, (c) => {
      c.moveTo(1.35, s * 0.98);
      c.quadraticCurveTo(1.85, s * 0.68, 1.35, s * 0.4);
    });
    else if (mood === 2) pen.stroke(look.ink, 0.13, (c) => {
      c.moveTo(1.7, s * 0.98);
      c.quadraticCurveTo(1.25, s * 0.68, 1.7, s * 0.4);
    });
    else {
      pen.ball(look.pale, 1.5, s * 0.68, 0.46, 0.44, 0, 0.13);
      pen.disc(look.ink, 1.62, s * 0.64, 0.25, 0.27);
      pen.disc(look.pale, 1.7, s * 0.72 - 0.08, 0.09);
    }
  }
  pen.stroke(deep(look, base, 0.8), 0.1, (c) => {
    c.moveTo(2.12, -0.92);
    c.quadraticCurveTo(2.62, -0.62, 2.42, -0.36);
    c.moveTo(2.12, 0.92);
    c.quadraticCurveTo(2.62, 0.62, 2.42, 0.36);
  });
  if (wear === 1) {
    // A flower behind the eyes
    for (let k = 0; k < 5; k++) pen.ball(cloth, ...polar(0.1, -0.35, 0.5, k * 1.257), 0.36, 0.36, 0, 0.1);
    pen.ball(look.pale, 0.1, -0.35, 0.26, 0.26, 0, 0.08);
  } else if (wear === 2) {
    // A bow around the neck
    for (const s of [-1, 1]) pen.blob(cloth, [[-0.75, s * 0.1], [-0.25, s * 0.95], [-0.5, s * 1.7], [-1.0, s * 1.7], [-1.25, s * 0.95]], 0.12);
    pen.ball(light(look, cloth, 0.3), -0.75, 0, 0.36, 0.36, 0, 0.1);
  } else if (wear === 3) {
    // A straw hat for the sun, seen from above
    pen.ball(cloth, 0.0, 0, 1.05, 1.3, 0, 0.12);
    pen.arc(deep(look, cloth, 0.3), 0.09, 0, 0, 0.92, 0, TAU);
    pen.ball(light(look, cloth, 0.25), 0, 0, 0.6, 0.7, 0, 0.1);
    pen.arc(tongue, 0.17, 0, 0, 0.64, 0, TAU);
  }
}

// ── The garden ─────────

interface Paint {
  clay: string;
  leaf: string;
  leaf2: string;
  petals: readonly string[];
  gold: string;
  china: string;
  chinaMark: string;
  metal: string;
  wood: string;
  soil: string;
  red: string;
}

function drawFlower(pen: Pen, color: string, center: string, x: number, y: number, r: number, count = 6) {
  for (let k = 0; k < count; k++) pen.at(x, y, 1, (petal) => petal.ball(color, r * 0.62, 0, r * 0.44, r * 0.32, 0, 0.012), (k / count) * TAU);
  pen.ball(center, x, y, r * 0.32, r * 0.32, 0, 0.01);
}

function drawPlant(pen: Pen, paint: Paint, kind: number, top: number, turn: number) {
  const petal = paint.petals[(kind + Math.floor(turn * 7)) % paint.petals.length];
  if (kind % 3 === 0) {
    for (const [x, y] of [[-0.24, -0.34], [0.03, -0.5], [0.26, -0.3]]) {
      pen.limb(paint.leaf, [[x * 0.3, top], [x * 0.7, top + y * 0.5], [x, top + y]], [0.02, 0.018, 0.014], 0.012);
      drawFlower(pen, petal, paint.gold, x, top + y, 0.15);
    }
    for (const s of [-1, 1]) pen.blob(paint.leaf, [[0, top], [s * 0.2, top - 0.14], [s * 0.36, top - 0.1], [s * 0.2, top - 0.02]], 0.014);
  } else if (kind % 3 === 1) {
    // Tulips
    for (const [x, y] of [[-0.2, -0.3], [0.2, -0.32], [0, -0.44]]) {
      pen.line(paint.leaf, 0.03, [x * 0.4, top], [x, top + y]);
      pen.blob(petal, [[x - 0.09, top + y - 0.12], [x - 0.04, top + y - 0.06], [x, top + y - 0.14], [x + 0.04, top + y - 0.06], [x + 0.09, top + y - 0.12], [x + 0.08, top + y + 0.05], [x, top + y + 0.1], [x - 0.08, top + y + 0.05]], 0.014);
    }
    for (const s of [-1, 1]) pen.blob(paint.leaf2, [[s * 0.03, top], [s * 0.16, top - 0.24], [s * 0.32, top - 0.3], [s * 0.2, top - 0.1]], 0.014);
  } else {
    // A cactus with a flower
    pen.box(paint.leaf, -0.11, top - 0.44, 0.22, 0.5, 0.11, 0.014);
    pen.limb(paint.leaf, [[0.1, top - 0.14], [0.24, top - 0.16], [0.25, top - 0.32]], [0.05, 0.052, 0.05], 0.014);
    pen.limb(paint.leaf, [[-0.1, top - 0.2], [-0.22, top - 0.22], [-0.23, top - 0.36]], [0.045, 0.045, 0.042], 0.014);
    pen.lines(light(pen.look, paint.leaf, 0.6), 0.012, [-0.04, 0.04].flatMap((x) => [0.06, 0.18, 0.3].map((y): [Dot, Dot] => [[x - 0.012, top - y], [x + 0.012, top - y - 0.03]])));
    drawFlower(pen, petal, paint.gold, 0, top - 0.46, 0.1, 7);
  }
}

function drawPot(pen: Pen, paint: Paint, kind: number, turn: number) {
  const { look } = pen;
  drawPlant(pen, paint, kind, -0.3, turn);
  pen.ball(paint.soil, 0, -0.3, 0.38, 0.05, 0, 0.012);
  pen.poly(paint.clay, [[-0.38, -0.16], [0.38, -0.16], [0.28, 0.78], [-0.28, 0.78]], 0.02);
  pen.facet(withAlpha(look.ink, 0.12), [0.16, -0.16], [0.38, -0.16], [0.28, 0.78], [0.12, 0.78]);
  pen.box(light(look, paint.clay, 0.14), -0.43, -0.3, 0.86, 0.17, 0.03, 0.02);
  pen.lines(light(look, paint.clay, 0.45), 0.02, [-0.24, -0.08, 0.08, 0.24].map((x): [Dot, Dot] => [[x * 0.95 - 0.05, 0.3], [x * 0.95 + 0.05, 0.42]]));
}

function drawTeapot(pen: Pen, paint: Paint, part: 'back' | 'front', turn: number) {
  const { look } = pen;
  if (part === 'back') {
    pen.arc(deep(look, paint.china, 0.72), 0.13, 0.52, 0.18, 0.24, -1.5, 1.7);
    pen.arc(paint.china, 0.09, 0.52, 0.18, 0.24, -1.5, 1.7);
    pen.ball(deep(look, paint.china, 0.7), 0.02, -0.26, 0.29, 0.075, 0, 0.02);
    return;
  }
  // Spout and belly hide what is inside
  pen.blob(paint.china, [[-0.36, 0.36], [-0.56, 0.2], [-0.66, -0.02], [-0.79, -0.13], [-0.66, -0.27], [-0.54, -0.18], [-0.44, 0.0], [-0.26, 0.04]], 0.02);
  pen.form(paint.china, (c) => {
    c.moveTo(-0.27, -0.26);
    c.bezierCurveTo(-0.66, -0.12, -0.66, 0.62, -0.22, 0.7);
    c.lineTo(0.26, 0.7);
    c.bezierCurveTo(0.7, 0.62, 0.7, -0.12, 0.31, -0.26);
    c.quadraticCurveTo(0.02, -0.12, -0.27, -0.26);
    c.closePath();
  }, 0.02);
  pen.curve(light(look, paint.china, 0.6), 0.03, [[-0.29, -0.23], [-0.14, -0.175], [0.02, -0.162], [0.18, -0.175], [0.33, -0.23]]);
  drawFlower(pen, paint.chinaMark, paint.gold, 0.02, 0.27, 0.19, 8);
  for (const s of [-1, 1]) {
    pen.blob(paint.leaf, [[0.02 + s * 0.2, 0.3], [0.02 + s * 0.3, 0.19], [0.02 + s * 0.42, 0.22], [0.02 + s * 0.32, 0.33]], 0.012);
    pen.dots(paint.chinaMark, 0.025, [[0.02 + s * 0.3, 0.44], [0.02 + s * 0.2, 0.53], [0.02 + s * 0.36, 0.07]]);
  }
  pen.box(deep(look, paint.china, 0.12), -0.24, 0.68, 0.52, 0.07, 0.02, 0.018);
  // The lid leans against the pot
  pen.at(0.42, 0.76, 1, (lid) => {
    lid.blob(paint.china, [[-0.26, 0.04], [-0.18, -0.09], [0, -0.14], [0.18, -0.09], [0.26, 0.04]], 0.018);
    lid.ball(paint.chinaMark, 0, -0.18, 0.055, 0.055, 0, 0.016);
  }, -0.5 + turn * 0.1);
}

function drawSprig(pen: Pen, color: string) {
  pen.curve(deep(pen.look, color, 0.25), 0.07, [[-0.8, 0.5], [-0.1, 0.05], [0.75, -0.5]]);
  for (const [k, t] of [0.12, 0.34, 0.56, 0.78].entries()) for (const s of [-1, 1]) {
    const [x, y] = [mix(-0.7, 0.7, t), mix(0.42, -0.46, t)];
    pen.at(x, y, 0.52 - k * 0.06, (leaf) => leaf.blob(color, [[0, 0], [0.4, -0.22], [0.95, 0], [0.4, 0.22]], 0.08), -0.56 + s * 0.95);
  }
}

function drawTrowel(pen: Pen, paint: Paint) {
  pen.blob(paint.metal, [[0, -0.95], [0.27, -0.55], [0.26, -0.14], [0, -0.04], [-0.26, -0.14], [-0.27, -0.55]], 0.07);
  pen.line(light(pen.look, paint.metal, 0.6), 0.05, [0, -0.75], [0, -0.25]);
  pen.line(deep(pen.look, paint.metal, 0.6), 0.13, [0, -0.08], [0, 0.22]);
  pen.box(paint.red, -0.12, 0.2, 0.24, 0.68, 0.11, 0.07);
}

// scheme-mode: categorical — every snake wears two strong palette colours and a pale one, the garden stays in one quiet green
export const snakeKnotGarden: PatternGenerator = {
  name: 'snake-knot-garden',
  displayName: 'Snake Knot Garden',
  description:
    'Friendly snakes have tied themselves into rings, rosettes, hearts and woven knots, over and under in turn, up a flower pot, through hoops and out of a teapot. Twelve scale patterns follow every bend of their round bodies.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const snakeWidth = getParam(options, paramDefs, 'snakeWidth');
    const tangle = getParam(options, paramDefs, 'tangle');
    const scales = getParam(options, paramDefs, 'scales');

    const look = lookOf(bg, fgColors);
    const { night, single, brights } = look;
    const unit = Math.min(width, height) / granularity;
    const inPicture = pictureTest(options, { unit });
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const place = forkPlaces(rand);
    const heroRand = forkRand(rand);
    const [heroX, heroY, knotRoll, colorTurn, patternTurn] = rolls(heroRand, 5);

    const green = single ? brights[0] : nearestHue(brights, 118);
    const ground = toned(look, green, night ? 0.2 : single ? 0.9 : 0.82);
    const brown = single ? brights[1] : lerpColor(nearestHue(brights, 38), nearestHue(brights, 14), 0.5);
    const flowers = withoutColor(brights, green);
    const paint: Paint = {
      clay: toned(look, lerpColor(brown, nearestHue(brights, 16), 0.5), 0.56),
      leaf: toned(look, green, night ? 0.58 : 0.46),
      leaf2: toned(look, green, night ? 0.68 : 0.36),
      petals: (flowers.length ? flowers : brights).map((color) => toned(look, color, 0.66)),
      gold: near(look, 46, 0.78),
      china: light(look, near(look, 210, 0.84), 0.6),
      chinaMark: near(look, 215, 0.44),
      metal: light(look, near(look, 210, 0.66), 0.25),
      wood: toned(look, brown, 0.5),
      soil: toned(look, brown, 0.24),
      red: near(look, 6, 0.5),
    };

    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.008);

    // ── Lawn: mown stripes, tufts and daisies
    const stripe = 0.36;
    const reach = Math.hypot(halfX, halfY) + 0.2;
    ctx.save();
    ctx.rotate(-0.5 + colorTurn * 0.2);
    for (let i = -Math.ceil(reach / stripe); i <= reach / stripe; i += 1) if (i % 2) pen.flat(withAlpha(toned(look, green, night ? 0.3 : 0.7), 0.4), i * stripe, -reach, stripe, reach * 2);
    ctx.restore();
    const tuft = 0.1;
    for (let j = -Math.ceil(halfY / tuft) - 1; j <= halfY / tuft + 1; j++) for (let i = -Math.ceil(halfX / tuft) - 1; i <= halfX / tuft + 1; i++) {
      const [dx, dy, kind, tone] = rolls(place(0, i, j), 4);
      const [x, y] = [(i + dx) * tuft, (j + dy) * tuft];
      if (kind < 0.55) pen.lines(toned(look, green, night ? 0.34 : 0.62), 0.006, [-1, 0, 1].map((k): [Dot, Dot] => [[x + k * 0.006, y], [x + k * 0.016, y - 0.022 - (k ? 0 : 0.01)]]));
      else if (kind < 0.68) {
        pen.dots(tone < 0.6 ? light(look, ground, night ? 0.6 : 0.8) : pick(paint.petals, (tone - 0.6) / 0.4), 0.0068, Array.from({ length: 5 }, (_, k) => polar(x, y, 0.0095, k * 1.257)));
        pen.dots(paint.gold, 0.0062, [[x, y]]);
      }
    }

    // ── Knots
    const names = Object.keys(KNOTS);
    const tied = new Map<string, Tied>();
    const knotOf = (name: string, level: number) => {
      const key = name + level;
      const known = tied.get(key) ?? tie(KNOTS[name](level), snakeWidth);
      tied.set(key, known);
      return known;
    };
    const hero = { x: width / 2 + (heroX - 0.5) * 0.62 * unit, y: height / 2 + (heroY - 0.5) * 0.12 * unit, r: 0.4 * unit };
    const tossed = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0,
      accept: (x, y, r) => Math.hypot(x - hero.x, y - hero.y) > (hero.r + r) * 0.94,
      tiers: [
        { radius: 0.265, jitter: 0.08 },
        { radius: 0.205, jitter: 0.1 },
        { radius: 0.16, jitter: 0.08 },
        { radius: 0.12, jitter: 0.1 },
        { radius: 0.108, jitter: 0.06 },
        { radius: 0.052, jitter: 0.2, fill: 0.85 },
      ],
    });
    const levelOfColor = single ? [0.5, 0.3, 0.68] : night ? [0.64, 0.56, 0.72] : [0.56, 0.48, 0.64];
    const skinOf = (index: number, pattern: number): Skin => {
      const base = toned(look, brights[index % brights.length], levelOfColor[index % 3]);
      const second = toned(look, brights[(index + 1 + (index % 2)) % brights.length], index % 2 ? 0.28 : 0.86);
      return {
        base,
        mark: distinct(base, [second, toned(look, brights[(index + 2) % brights.length], 0.24), look.ink, look.pale], 110),
        third: distinct(base, [light(look, near(look, 46, 0.86), 0.4), look.pale, look.ink], 90),
        pattern: pattern % PATTERNS,
      };
    };
    const first = Math.floor(knotRoll * names.length);
    const spin = Math.floor(patternTurn * PATTERNS);
    const hue = Math.floor(colorTurn * brights.length);
    for (const { x: px, y: py, r: pr, tier, rand: own } of [{ ...hero, tier: 0, rand: heroRand }, ...tossed].reverse()) {
      const [x, y, r] = [(px - width / 2) / unit, (py - height / 2) / unit, pr / unit];
      const [kindRoll, turnRoll, mirrorRoll, moodRoll, wearRoll, levelRoll, colorRoll] = rolls(own, 7);
      if (!inPicture(x, y, r * 1.2)) continue;
      const petal = pick(paint.petals, colorRoll);
      if (tier === 5) {
        pen.at(x, y, r * 0.95, (item) => {
          if (kindRoll < 0.34) drawSprig(item, colorRoll < 0.5 ? paint.leaf : paint.leaf2);
          else if (kindRoll < 0.62) {
            for (const a of [0.6, 2.4, 4.6]) item.at(0, 0, 1, (leaf) => leaf.blob(paint.leaf, [[0.3, 0], [0.7, -0.2], [1.1, 0], [0.7, 0.2]], 0.06), a);
            for (let k = 0; k < 7; k++) item.at(0, 0, 1, (leaf) => leaf.ball(petal, 0.46, 0, 0.33, 0.2, 0, 0.055), k * 0.898);
            item.ball(paint.gold, 0, 0, 0.24, 0.24, 0, 0.05);
          } else if (kindRoll < 0.8) {
            // A ladybird
            item.lines(look.ink, 0.07, [-0.3, 0.05, 0.38].flatMap((k): [Dot, Dot][] => [[[-0.62, k - 0.1], [0, k]], [[0.62, k - 0.1], [0, k]]]));
            item.ball(look.ink, 0, -0.42, 0.26, 0.22, 0, 0.04);
            item.ball(paint.red, 0, 0.05, 0.48, 0.52, 0, 0.06);
            item.line(look.ink, 0.07, [0, -0.44], [0, 0.55]);
            item.dots(look.ink, 0.1, [[-0.24, -0.12], [0.24, -0.12], [-0.22, 0.26], [0.22, 0.26]]);
          } else drawTrowel(item, paint);
        }, turnRoll * TAU, mirrorRoll < 0.5, 0.06);
        continue;
      }
      // Neighbours are far apart in this count, so they differ in knot, pattern and colour
      const step = Math.abs(Math.round(x / 0.34) * 5 + Math.round(y / 0.3) * 3 + tier * 2);
      const small = tier >= 3;
      const name = small ? pick(['coil', 'ring', 'weave', 'pot', 'bloom', 'coil'], kindRoll) : names[(first + step * 3) % names.length];
      const level = Math.max(0, Math.min(small ? 1 : 3, Math.round(tangle * 3.2 + (levelRoll - 0.5) * 1.1 + (tier === 0 && pr === hero.r ? 0.5 : 0) - (small ? 0.6 : 0))));
      const { strands, pieces, shape } = knotOf(name, level);
      const upright = shape.prop !== 'none' || name === 'pair' || name === 'heart';
      const skins = strands.map((_, k) => {
        const skin = shape.prop === 'teapot' ? skinOf(hue + step, spin + step * 5) : skinOf(hue + step + k * 2, spin + step * 5 + k * 3);
        // The slider dresses one snake after the other
        return (step * 0.618 + 0.3) % 1 < scales * 1.12 ? skin : { ...skin, pattern: -1 };
      });
      pen.at(x, y, r * (upright ? 1.08 : 1.04), (knot) => {
        const { step: pace, joints } = strands[0];
        // A soft shadow holds the knot to the lawn
        for (const { joints: all } of strands) knot.stroke(withAlpha(look.ink, 0.13), shape.body * snakeWidth * 2.3, (c) => {
          for (let i = Math.round(0.3 / pace); i < all.length; i += 2) c.lineTo(all[i].x + 0.03, all[i].y + 0.045);
        });
        const hoops = (near0: boolean) => {
          for (const u of shape.hoops ?? []) {
            const { x: hx, y: hy, nx, ny } = joints[Math.round(u * (joints.length - 1))];
            knot.at(hx, hy, 1, (hoop) => {
              const [a, b] = near0 ? [Math.PI * 0.5, Math.PI * 1.5] : [-Math.PI * 0.5, Math.PI * 0.5];
              if (!near0) {
                hoop.line(deep(look, paint.wood, 0.5), 0.075, [0, 0.33], [0, 0.86 - hy]);
                hoop.line(paint.wood, 0.045, [0, 0.33], [0, 0.86 - hy]);
              }
              for (const [color, w] of [[look.ink, 0.085], [petal, 0.055]] as const) hoop.stroke(color, w, (c) => c.ellipse(0, 0, 0.13, 0.33, 0, a, b));
              hoop.dots(look.pale, 0.017, [0.14, 0.38, 0.62, 0.86].map((t): Dot => [Math.cos(mix(a, b, t)) * 0.13, Math.sin(mix(a, b, t)) * 0.33]));
            }, Math.atan2(-nx, ny) * 0.16);
          }
        };
        if (shape.prop === 'teapot') drawTeapot(knot, paint, 'back', turnRoll);
        hoops(false);
        for (const over of [false, true]) {
          if (over && shape.prop === 'pot') drawPot(knot, paint, Math.floor(colorRoll * 5), turnRoll);
          for (const piece of pieces) if (piece.over === over) drawPiece(knot, strands[piece.strand], skins[piece.strand], piece.from, piece.to, scales, over && piece.at >= 0 ? piece.at : -1);
        }
        if (shape.prop === 'teapot') drawTeapot(knot, paint, 'front', turnRoll);
        hoops(true);
        for (const [k, { joints: all, body }] of strands.entries()) {
          if (shape.prop === 'teapot' && k === 0) continue;
          const end = all[all.length - 1];
          const wear = Math.floor(wearRoll * 6 + k * 1.7) % 6;
          const cloth = wear === 3 ? paint.gold : distinct(skins[k].base, [pick(paint.petals, (moodRoll + k * 0.4) % 1), ...paint.petals, look.pale]);
          knot.at(end.x, end.y, body * 0.98, (head) => drawHead(head, skins[k], Math.floor(moodRoll * 5 + k) % 5, paint.red, wear, cloth), Math.atan2(end.nx, -end.ny), false, 0.16);
        }
      }, upright ? (turnRoll - 0.5) * 0.24 : turnRoll * TAU, mirrorRoll < 0.5, 0.02);
    }
    ctx.restore();
  },
};
