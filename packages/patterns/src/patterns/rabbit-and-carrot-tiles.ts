import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'patternPlay', label: 'Pattern Play (fur and roots)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'garden', label: 'Garden Life', min: 0.15, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Paint = string | CanvasGradient;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;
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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a', '#d9a077'] : tones([0.96, 0.74, 0.58, 0.86, 0.66, 0.8]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e', '#cfc6bd'] : tones([0.08, 0.3, 0.02, 0.4, 0.18, 0.5]),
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
  form(color: Paint, trace: Trace, rim = this.rim, edge?: string) {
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
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number, edge?: string) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim, edge);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
      edge,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim, edge);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number, edge?: string) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim, edge);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim, edge?: string) {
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
    if (rim > 0) paint(edge ?? deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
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
  stroke(color: string, width: number, trace: Trace) {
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
  clip(trace: Trace, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

// ── The two tiles ─────────
// Rabbits repeat at (LONG, 0) and (SHIFT, -HIGH). What they leave free is a carrot, so
// every edge is written down once and used from both sides.

type Corner = readonly [x: number, y: number, sharp?: 1];
const LONG = 2.2;
const HIGH = 1.2;
const SHIFT = 0.2;

const shifted = (corners: readonly Corner[], dx: number, dy: number): Corner[] => corners.map(([x, y, sharp]) => [x + dx, y + dy, sharp]);
const backwards = (corners: readonly Corner[]) => [...corners].reverse();

/** Here the forehead, the tail of the next rabbit and a leaf meet. */
const FOREHEAD: Corner = [0.94, -0.39, 1];
/** Here the front paws, the toes of the next rabbit and the lowest leaf meet. */
const TOES: Corner = [1.2, 0.4, 1];
/** Tail, back and ears. Seen from above: the lower side of a carrot and three of its leaves */
const BACK: readonly Corner[] = [
  [-1.15, -0.45], [-1.03, -0.47], [-0.93, -0.39], [-0.87, -0.32, 1], [-0.75, -0.38], [-0.56, -0.39], [-0.34, -0.31], [-0.12, -0.22], [0.06, -0.22], [0.26, -0.27], [0.46, -0.24, 1],
  [0.36, -0.36], [0.22, -0.43], [0.04, -0.44, 1], [0.18, -0.56], [0.38, -0.54], [0.58, -0.39, 1], [0.53, -0.53], [0.44, -0.67], [0.28, -0.82, 1], [0.52, -0.79], [0.67, -0.66], [0.74, -0.49], [0.84, -0.45],
];
/** Nose, chest and front paws. For the next rabbit it is the space between tail and foot. */
const NOSE: readonly Corner[] = [[1.04, -0.29], [1.11, -0.17], [1.1, -0.07], [1.0, -0.01], [0.9, 0.03], [0.88, 0.09, 1], [0.99, 0.12], [1.16, 0.13], [1.32, 0.13], [1.39, 0.2], [1.33, 0.29]];
/** Foot, thigh, belly and foreleg. For the carrot below: its upper side, a shoulder and the top leaf */
const BELLY: readonly Corner[] = [
  [-0.84, 0.43], [-0.64, 0.43], [-0.48, 0.38], [-0.36, 0.29], [-0.27, 0.2], [-0.16, 0.17], [-0.06, 0.21, 1], [0.14, 0.27], [0.34, 0.29], [0.44, 0.34, 1], [0.58, 0.34], [0.78, 0.36], [0.98, 0.41],
];
/** Between two carrots: the tip of one is in the leaves of the other. */
const TIP: readonly Corner[] = [[0.9, -0.5], [0.85, -0.61, 1], [1.02, -0.7], [1.22, -0.77]];

/** Smooth between the sharp corners */
function outlineOf(corners: readonly Corner[]): Dot[] {
  const first = corners.findIndex(([, , sharp]) => sharp);
  const result: Dot[] = [];
  let run: Dot[] = [];
  for (const [x, y, sharp] of [...corners.slice(first), ...corners.slice(0, first + 1)]) {
    run.push([x, y]);
    if (!sharp || run.length < 2) continue;
    result.push(...sampleLimb(run, [0], 4).slice(0, -1).map(([a, b]): Dot => [a, b]));
    run = [[x, y]];
  }
  return result;
}
const RABBIT = outlineOf([...shifted([FOREHEAD], -LONG, 0), ...BACK, FOREHEAD, ...NOSE, TOES, ...backwards(BELLY), ...shifted([TOES], -LONG, 0), ...shifted(backwards(NOSE), -LONG, 0)]);
const CARROT = outlineOf([
  ...shifted([FOREHEAD], -LONG, 0), ...shifted(TIP, -LONG, 0), ...shifted([TOES], SHIFT - LONG, -HIGH), ...shifted(BELLY, SHIFT, -HIGH),
  ...shifted([TOES], SHIFT, -HIGH), ...backwards(TIP), FOREHEAD, ...backwards(BACK),
]);
const traceTile = (points: readonly Dot[]): Trace => (c) => {
  for (const point of points) c.lineTo(...point);
  c.closePath();
};

// ── Patterns ─────────

interface Coat {
  base: string;
  mark: string;
  extra: string;
}
/** A pattern fills the area from x0, y0 to x1, y1 and is cut off at the edge of the tile. */
type Weave = (pen: Pen, coat: Coat, x0: number, y0: number, x1: number, y1: number) => void;

type Mark = (c: Ctx, x: number, y: number, i: number, j: number) => void;
/** Every other row is shifted by half a step. */
const grid = (c: Ctx, [x0, y0, x1, y1]: readonly number[], dx: number, dy: number, draw: Mark) => {
  for (let j = 0; y0 + j * dy <= y1; j++) for (let i = 0; x0 + i * dx <= x1; i++) draw(c, x0 + (i + (j % 2) * 0.5) * dx, y0 + j * dy, i, j);
};
const dot = (c: Ctx, x: number, y: number, rx: number, ry = rx, turn = 0) => {
  c.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  c.ellipse(x, y, rx, ry, turn, 0, TAU);
};
/** All marks of one colour are one path, which is much faster inside a clip. */
const fills = (pen: Pen, color: string, area: readonly number[], dx: number, dy: number, draw: Mark) => pen.form(color, (c) => grid(c, area, dx, dy, draw), 0);
const lines = (pen: Pen, color: string, width: number, area: readonly number[], dx: number, dy: number, draw: Mark) => pen.stroke(color, width, (c) => grid(c, area, dx, dy, draw));

const WEAVES: readonly Weave[] = [
  // Dots with a heart
  (p, { mark, extra }, ...area) => {
    fills(p, mark, area, 0.2, 0.13, (c, x, y) => dot(c, x, y, 0.056));
    fills(p, extra, area, 0.2, 0.13, (c, x, y, i, j) => (i + j) % 2 && dot(c, x, y, 0.024));
  },
  // Scales
  (p, { mark, extra }, ...area) => {
    for (const k of [0, 1]) lines(p, k ? extra : mark, 0.026, area, 0.16, 0.1, (c, x, y, _, j) => {
      if (Number(j % 3 === 1) !== k) return;
      c.moveTo(...polar(0.076, 0.15, x, y));
      c.arc(x, y, 0.076, 0.15, Math.PI - 0.15);
    });
  },
  // Harlequin
  (p, { mark, extra }, ...area) => {
    for (const k of [0, 1]) fills(p, k ? mark : extra, area, 0.2, 0.14, (c, x, y, _, j) => {
      if (j % 2 !== k) return;
      c.moveTo(x, y - 0.13);
      c.lineTo(x + 0.09, y);
      c.lineTo(x, y + 0.13);
      c.lineTo(x - 0.09, y);
      c.closePath();
    });
  },
  // Zigzag
  (p, { mark, extra }, x0, y0, x1, y1) => {
    for (const k of [0, 1]) p.stroke(k ? extra : mark, 0.05, (c) => {
      for (let x = x0 + k * 0.16; x <= x1; x += 0.32) {
        c.moveTo(x, y0);
        for (let j = 1; y0 + j * 0.1 <= y1 + 0.1; j++) c.lineTo(x + (j % 2) * 0.09, y0 + j * 0.1);
      }
    });
  },
  // Meadow
  (p, { mark, extra, base }, ...area) => {
    for (const k of [0, 1]) fills(p, k ? mark : extra, area, 0.27, 0.17, (c, x, y, i, j) => {
      const kind = (i + j) % 3;
      if (kind === 2 && k) dot(c, x, y, 0.03);
      if (kind === k) for (let n = 0; n < 5; n++) dot(c, ...polar(0.05, (n / 5) * TAU, x, y), 0.037, 0.029, (n / 5) * TAU);
    });
    fills(p, base, area, 0.27, 0.17, (c, x, y, i, j) => (i + j) % 3 < 2 && dot(c, x, y, 0.022));
  },
  // Checked cloth
  (p, { mark, extra }, x0, y0, x1, y1) => {
    p.stroke(mark, 0.07, (c) => {
      for (let x = x0; x <= x1; x += 0.2) {
        c.moveTo(x, y0);
        c.lineTo(x + 0.12, y1);
      }
    });
    p.stroke(extra, 0.035, (c) => {
      for (let y = y0; y <= y1; y += 0.17) {
        c.moveTo(x0, y);
        c.lineTo(x1, y + 0.05);
      }
    });
  },
  // Rays
  (p, { mark, extra }, x0, y0, x1, y1) => {
    const [cx, cy] = [mix(x0, x1, 0.36), mix(y0, y1, 0.55)];
    for (const k of [0, 1]) p.stroke(k ? extra : mark, 0.052, (c) => {
      for (let r = 0.09 + k * 0.12; r < x1 - x0; r += 0.24) dot(c, cx, cy, r, r * 0.82);
    });
  },
];
/** Fur or skin without a pattern still has its small marks. */
const plainMarks: Weave = (p, { mark }, ...area) => lines(p, mark, 0.022, area, 0.3, 0.19, (c, x, y, i, j) => {
  c.moveTo(x, y);
  c.lineTo(x + 0.05 + ((i + j) % 2) * 0.03, y + 0.012);
});

// ── Rabbits ─────────

type Face = 'keen' | 'happy' | 'aside' | 'wink' | 'scared';
interface Bunny {
  coat: Coat;
  weave: Weave | null;
  /** Colours of the waistcoat, if there is one */
  vest: Coat | null;
  vestWeave: Weave;
  pink: string;
  white: string;
  line: string;
  face: Face;
  specs: boolean;
}

function rabbit(pen: Pen, b: Bunny) {
  const { coat: { base }, line, white, pink } = b;
  const shade = lerpColor(base, line, 0.24);
  pen.form(base, traceTile(RABBIT), 0);
  pen.clip(traceTile(RABBIT), () => {
    (b.weave ?? plainMarks)(pen, b.coat, -1.0, -0.4, 0.62, 0.46);
    if (b.vest) {
      const cut: Trace = (c) => {
        c.moveTo(-0.22, -0.6);
        c.quadraticCurveTo(-0.02, 0, -0.14, 0.5);
        c.lineTo(0.52, 0.5);
        c.quadraticCurveTo(0.34, 0, 0.5, -0.32);
        c.lineTo(0.3, -0.35);
        c.closePath();
      };
      pen.form(b.vest.base, cut, 0.03, line);
      pen.clip(cut, () => {
        b.vestWeave(pen, b.vest!, -0.3, -0.36, 0.55, 0.46);
        pen.limb(b.vest!.mark, [[-0.12, 0.5], [0.02, 0.18], [0.44, 0.2]], [0.02, 0.028, 0.02], 0);
      });
      pen.box(b.vest.mark, -0.02, -0.04, 0.17, 0.11, 0.02, 0.018, line);
      pen.curve(white, 0.016, [[0.06, -0.02], [0.14, 0.1], [0.26, 0.05]]);
      pen.ball(white, 0.28, 0.05, 0.04, 0.04, 0, 0.014, line);
    }
    // Head and front leg are free of the pattern
    pen.form(base, (c) => {
      c.moveTo(0.42, -0.24);
      c.bezierCurveTo(0.44, 0.0, 0.62, 0.12, 0.92, 0.08);
      c.lineTo(1.3, -0.1);
      c.lineTo(1, -0.9);
      c.lineTo(0, -0.9);
      c.lineTo(-0.02, -0.4);
      c.closePath();
    }, 0);
    pen.curve(shade, 0.028, [[0.44, -0.2], [0.5, -0.03], [0.66, 0.07], [0.86, 0.09]]);
    pen.form(base, (c) => {
      c.moveTo(0.42, 0.5);
      c.bezierCurveTo(0.36, 0.12, 0.62, 0.08, 0.9, 0.09);
      c.lineTo(1.5, 0.05);
      c.lineTo(1.5, 0.5);
      c.closePath();
    }, 0.028, shade);
    pen.curve(shade, 0.03, [[-0.2, 0.24], [-0.14, -0.02], [-0.34, -0.2], [-0.62, -0.18], [-0.8, 0.02]]);
    // White socks, white tail, white chin
    pen.form(white, (c) => {
      c.moveTo(1.16, 0.0);
      c.quadraticCurveTo(1.1, 0.2, 1.14, 0.5);
      c.lineTo(1.6, 0.5);
      c.lineTo(1.6, 0);
    }, 0);
    pen.form(white, (c) => {
      c.moveTo(-0.76, 0.5);
      c.quadraticCurveTo(-0.7, 0.34, -0.84, 0.28);
      c.lineTo(-1.3, 0.3);
      c.lineTo(-1.2, 0.6);
    }, 0);
    for (const y of [0.18, 0.25]) pen.line(line, 0.02, [1.3, y], [1.42, y + 0.005]);
    for (const y of [0.35, 0.4]) pen.line(line, 0.018, [-1.02, y - 0.01], [-0.92, y]);
    pen.blob(white, [[-1.4, -0.3], [-1.2, -0.6], [-0.94, -0.52], [-0.86, -0.34], [-0.92, -0.2], [-1.04, -0.16], [-1.2, -0.12]], 0);
    for (const [x, y] of [[-1.16, -0.32], [-1.04, -0.36], [-1.08, -0.24]]) pen.arc(lerpColor(white, line, 0.3), 0.02, x, y, 0.045, 0.3, 2.6);
    pen.disc(white, 1.03, 0.0, 0.15, 0.1, -0.5);
    // Ears
    pen.limb(pink, [[0.43, -0.31], [0.3, -0.4], [0.14, -0.435]], [0.03, 0.04, 0.012], 0);
    pen.limb(pink, [[0.62, -0.51], [0.54, -0.65], [0.4, -0.765]], [0.036, 0.046, 0.014], 0);
    pen.disc(pink, 0.76, -0.05, 0.062, 0.045);
    pen.disc(pink, 1.1, -0.16, 0.045, 0.055, -0.3);
  });
  // Face
  pen.curve(line, 0.022, [[1.08, -0.1], [1.0, -0.075], [0.95, b.face === 'scared' ? -0.06 : -0.1]]);
  if (b.face === 'scared') pen.ball(line, 1.0, -0.05, 0.03, 0.036, 0, 0);
  for (const y of [-0.04, 0.03]) pen.line(line, 0.012, [0.94, -0.13 + y * 0.5], [0.72, -0.14 + y]);
  const [x, y] = [0.86, -0.24];
  if (b.face === 'happy' || b.face === 'wink') pen.arc(line, 0.03, x, y + 0.03, 0.065, Math.PI * 1.08, Math.PI * 1.92);
  else {
    const r = b.face === 'scared' ? 0.092 : 0.078;
    pen.ball(white, x, y, r, r * 1.05, 0, 0.02, line);
    const [gx, gy] = b.face === 'aside' ? [-0.03, -0.012] : b.face === 'scared' ? [-0.034, 0.01] : [0.022, 0.008];
    pen.disc(line, x + gx, y + gy, b.face === 'scared' ? 0.036 : 0.048);
    pen.disc(white, x + gx - 0.014, y + gy - 0.018, 0.014);
  }
  if (b.face === 'scared') pen.line(line, 0.026, [0.76, -0.36], [0.86, -0.39]);
  if (b.specs) {
    pen.stroke(line, 0.024, (c) => c.ellipse(x, y, 0.115, 0.115, 0, 0, TAU));
    pen.line(line, 0.024, [x - 0.115, y], [0.6, -0.27]);
  }
}

// ── Carrots ─────────

interface Root {
  coat: Coat;
  weave: Weave | null;
  leaf: string;
  vein: string;
  core: string;
  white: string;
  line: string;
  bitten: boolean;
  mended: boolean;
  /** This one has seen the rabbits. */
  runs: boolean;
}

const VEINS: readonly (readonly Dot[])[] = [
  [[0.02, -0.34], [0.24, -0.34], [0.4, -0.27]],
  [[0.08, -0.5], [0.3, -0.49], [0.5, -0.43]],
  [[0.12, -0.74], [0.36, -0.88], [0.62, -0.83], [0.78, -0.6], [0.9, -0.46]],
  [[0.16, -0.92], [0.5, -0.9], [0.86, -0.82], [1.24, -0.8]],
];

function carrot(pen: Pen, r: Root) {
  const { line } = r;
  const tile = traceTile(CARROT);
  pen.form(r.leaf, tile, 0);
  const plain = pen.pixel < 40; // tiny tiles do without the smallest veins
  const root: Trace = (c) => {
    c.moveTo(-0.02, -0.1);
    c.bezierCurveTo(0.03, -0.4, 0.02, -0.56, 0.1, -0.76);
    c.quadraticCurveTo(0.16, -0.94, 0.14, -1.2);
    c.lineTo(-1.6, -1.2);
    c.lineTo(-1.6, -0.1);
    c.closePath();
  };
  pen.clip(tile, () => {
    // The leaves
    for (const [i, vein] of VEINS.entries()) {
      pen.curve(r.vein, 0.03, vein);
      const spots = sampleLimb(vein, [0.02], 3);
      if (!plain) pen.stroke(r.vein, 0.018, (c) => spots.slice(1, -1).forEach(([x, y], k) => {
        const [nx, ny] = spots[k + 2];
        const a = Math.atan2(ny - y, nx - x);
        for (const s of [-1, 1]) {
          c.moveTo(x, y);
          c.lineTo(...polar(i > 1 ? 0.1 : 0.06, a + s * 0.8, x, y));
        }
      }));
    }
    pen.curve(lerpColor(r.leaf, line, 0.45), 0.026, [[0.86, -0.61], [0.72, -0.8], [0.42, -0.86], [0.14, -0.84]]);
    pen.form(r.coat.base, root, 0.034, line);
    pen.clip(root, () => {
      if (r.weave) r.weave(pen, r.coat, -1.3, -0.98, 0.16, -0.14);
      else for (let i = 0; i < 9; i++) {
        const x = -0.02 - i * 0.13;
        const y = i % 2 ? -0.34 - i * 0.012 : -0.72 + i * 0.022;
        pen.curve(r.coat.mark, 0.028, [[x, y - 0.08], [x + 0.035, y], [x + 0.02, y + 0.08]]);
      }
      // Light along the upper side
      pen.curve(lerpColor(r.coat.base, r.white, 0.45), 0.04, [[-0.02, -0.92], [-0.1, -0.88], [-0.2, -0.8]]);
    });
    if (r.bitten) {
      const bite: Trace = (c) => {
        for (const [x, y, s] of [[-0.62, -0.74, 0.1], [-0.5, -0.66, 0.1], [-0.36, -0.68, 0.1], [-0.25, -0.78, 0.11], [-0.46, -0.84, 0.2]]) {
          c.moveTo(x + s, y);
          c.arc(x, y, s, 0, TAU);
        }
      };
      pen.form(r.core, bite, 0.05, line);
      pen.form(lerpColor(r.core, r.coat.base, 0.5), (c) => c.ellipse(-0.44, -0.76, 0.1, 0.06, -0.2, 0, TAU), 0);
    }
    if (r.mended) pen.at(-0.3, -0.5, 1, (p) => {
      p.box(r.core, -0.17, -0.055, 0.34, 0.11, 0.05, 0.02, line);
      p.flat(lerpColor(r.core, line, 0.18), -0.055, -0.055, 0.11, 0.11);
      for (const [x, y] of [[-0.02, -0.02], [0.02, 0.02], [0.02, -0.02], [-0.02, 0.02]]) p.disc(line, x, y, 0.009);
    }, -0.5);
  });
  if (r.runs) {
    // Eyes in the back of the head would help
    for (const x of [-0.36, -0.14]) {
      pen.ball(r.white, x, -0.6, 0.085, 0.095, 0, 0.022, line);
      pen.disc(line, x + 0.02, -0.565, 0.038);
      pen.line(line, 0.028, [x - 0.07 * (x < -0.2 ? 1 : -1), -0.71], [x + 0.05 * (x < -0.2 ? 1 : -1), -0.76]);
    }
    pen.ball(line, -0.23, -0.41, 0.055, 0.05, 0, 0);
    pen.disc(r.core, -0.23, -0.385, 0.032, 0.02);
  }
}

// ── The garden ─────────

interface Plot {
  earth: string;
  mole: string;
  pink: string;
  white: string;
  red: string;
  gold: string;
  blue: string;
  leaf: string;
  line: string;
}
/** Things stand on y = 0 */
const GARDEN: readonly { at: Dot; draw: (pen: Pen, g: Plot) => void }[] = [
  { at: [1.2, 0.5], draw: (p, g) => { // A mole, right in the seam
    p.form(g.earth, (c) => {
      c.moveTo(-0.42, 0.04);
      c.bezierCurveTo(-0.36, -0.16, -0.2, -0.2, 0, -0.2);
      c.bezierCurveTo(0.2, -0.2, 0.36, -0.16, 0.42, 0.04);
      c.quadraticCurveTo(0, 0.14, -0.42, 0.04);
    }, 0.03, g.line);
    p.form(g.mole, (c) => {
      c.moveTo(-0.2, 0);
      c.bezierCurveTo(-0.26, -0.5, 0.26, -0.5, 0.2, 0);
      c.quadraticCurveTo(0, 0.07, -0.2, 0);
    }, 0.03, g.line);
    p.ball(lerpColor(g.mole, g.white, 0.35), 0, -0.17, 0.11, 0.075, 0, 0);
    p.ball(g.pink, 0, -0.21, 0.052, 0.042, 0, 0.018, g.line);
    for (const s of [-1, 1]) {
      p.stroke(g.white, 0.024, (c) => c.ellipse(s * 0.085, -0.285, 0.055, 0.05, 0, 0, TAU));
      p.disc(g.white, s * 0.085, -0.285, 0.02);
      p.blob(g.pink, [[s * 0.18, -0.1], [s * 0.3, -0.15], [s * 0.38, -0.05], [s * 0.3, 0.04], [s * 0.19, 0.01]], 0.022, g.line);
      for (const k of [0, 1]) p.line(g.line, 0.014, [s * (0.25 + k * 0.05), 0.0], [s * (0.25 + k * 0.05), -0.06]);
    }
    p.line(g.white, 0.024, [-0.035, -0.29], [0.035, -0.29]);
    p.curve(g.line, 0.018, [[-0.045, -0.12], [0, -0.1], [0.045, -0.12]]);
    for (const [x, y, r] of [[-0.34, -0.02, 0.026], [0.02, 0.05, 0.022], [0.12, 0.06, 0.016], [-0.12, 0.055, 0.02]]) p.disc(lerpColor(g.earth, g.line, 0.4), x, y, r);
  } },
  { at: [-0.5, -0.37], draw: (p, g) => { // A snail is not in a hurry
    p.form(g.gold, (c) => {
      c.moveTo(-0.24, 0.01);
      c.bezierCurveTo(-0.1, -0.05, 0.1, -0.04, 0.17, -0.18);
      c.bezierCurveTo(0.2, -0.24, 0.3, -0.2, 0.28, -0.12);
      c.bezierCurveTo(0.26, 0, 0.16, 0.03, -0.24, 0.01);
    }, 0.026, g.line);
    for (const x of [0.22, 0.3]) {
      p.line(g.line, 0.02, [0.24, -0.18], [x, -0.29]);
      p.disc(g.line, x, -0.29, 0.02);
    }
    p.ball(g.blue, -0.02, -0.14, 0.14, 0.13, 0, 0.026, g.line);
    p.arc(g.white, 0.028, -0.02, -0.13, 0.075, 0, TAU * 0.8);
    p.disc(g.white, -0.02, -0.13, 0.024);
  } },
  { at: [-0.62, -0.37], draw: (p, g) => { // A robin takes the ride
    p.limb(g.line, [[-0.02, -0.06], [-0.02, 0.02]], [0.008, 0.008], 0);
    p.limb(g.line, [[0.05, -0.06], [0.05, 0.02]], [0.008, 0.008], 0);
    p.poly(g.earth, [[-0.12, -0.14], [-0.34, -0.12], [-0.33, -0.06], [-0.1, -0.07]], 0.024, g.line);
    p.blob(g.earth, [[-0.14, -0.16], [-0.04, -0.3], [0.1, -0.36], [0.2, -0.28], [0.17, -0.12], [0.04, -0.04], [-0.1, -0.06]], 0.024, g.line);
    p.blob(g.red, [[0.08, -0.3], [0.19, -0.26], [0.17, -0.12], [0.06, -0.06], [0.03, -0.18]], 0);
    p.poly(g.gold, [[0.19, -0.28], [0.28, -0.25], [0.19, -0.22]], 0.02, g.line);
    p.disc(g.line, 0.12, -0.28, 0.02);
    p.blob(lerpColor(g.earth, g.line, 0.3), [[-0.14, -0.14], [-0.02, -0.22], [0.02, -0.12], [-0.08, -0.07]], 0);
  } },
  { at: [0.52, -0.84], draw: (p, g) => { // A butterfly on an ear
    for (const s of [-1, 1]) {
      p.blob(g.blue, [[s * 0.02, -0.14], [s * 0.12, -0.32], [s * 0.26, -0.3], [s * 0.24, -0.16]], 0.024, g.line);
      p.blob(g.gold, [[s * 0.02, -0.12], [s * 0.18, -0.13], [s * 0.2, -0.02], [s * 0.08, 0.0]], 0.024, g.line);
      p.disc(g.white, s * 0.18, -0.24, 0.03);
      p.curve(g.line, 0.014, [[0, -0.2], [s * 0.03, -0.3], [s * 0.08, -0.33]]);
    }
    p.limb(g.line, [[0, -0.2], [0, 0.0]], [0.024, 0.014], 0);
  } },
  { at: [0.62, -0.86], draw: (p, g) => { // A ladybird on the greens
    p.disc(g.line, 0.14, -0.05, 0.05);
    p.ball(g.red, 0, -0.06, 0.13, 0.1, 0, 0.024, g.line);
    p.line(g.line, 0.018, [-0.12, -0.07], [0.1, -0.07]);
    for (const [x, y] of [[-0.05, -0.11], [0.04, -0.105], [-0.05, -0.02], [0.05, -0.02]]) p.disc(g.line, x, y, 0.02);
  } },
];

// scheme-mode: semantic — bg tints one coat, foregrounds for fur, roots, leaves and waistcoats
export const rabbitAndCarrotTiles: PatternGenerator = {
  name: 'rabbit-and-carrot-tiles',
  displayName: 'Rabbit and Carrot Tiles',
  description:
    'Leaping rabbits and leafy carrots fit together without a gap. The back of a rabbit is the side of a carrot and its ears part the greens. Some wear waistcoats, some roots are bitten, one row runs away and moles look out of the seams.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const patternPlay = getParam(options, paramDefs, 'patternPlay');
    const garden = getParam(options, paramDefs, 'garden');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.225 * getParam(options, paramDefs, 'tileSize'), 34);
    const [slideX, slideY, wayRoll, leanRoll, firstCoat, firstRoot, firstWeave, firstRow, firstThing, firstVest] = rolls(forkRand(rand), 10);
    const tileAt = forkPlaces(rand);

    const line = lerpColor(ink, look.brights[0], 0.05);
    const white = lerpColor(pale, near(look, 45, 0.9), single ? 0 : 0.05);
    const tone = (hue: number, level: number, mono: number) => (single ? lerpColor(ink, pale, mono) : near(look, hue, level));
    const calm = (color: string, by: number) => (single ? color : lerpColor(color, lerpColor(ink, pale, 0.5), by));
    const coatOf = (base: string, mark: string, extra: string): Coat => ({ base, mark, extra });
    const brown = lerpColor(tone(24, 0.4, 0.34), ink, 0.12);
    const blue = calm(tone(212, 0.5, 0.4), 0.3);
    const rose = tone(348, 0.72, 0.8);
    const sand = lerpColor(tone(38, 0.74, 0.86), white, 0.4);
    const coats: Coat[] = [
      coatOf(white, calm(tone(212, 0.62, 0.7), 0.15), tone(350, 0.62, 0.55)),
      coatOf(brown, lerpColor(brown, white, 0.42), sand),
      coatOf(blue, lerpColor(blue, white, 0.55), lerpColor(blue, ink, 0.45)),
      coatOf(sand, lerpColor(sand, brown, 0.55), white),
      coatOf(lerpColor(rose, white, 0.35), calm(tone(330, 0.5, 0.45), 0.1), white),
    ];
    // Between the palette's red and its yellow
    const orange = single ? tone(27, 0.6, 0.62) : lerpColor(near(look, 8, 0.54), near(look, 46, 0.72), 0.5);
    const red = single ? tone(12, 0.5, 0.5) : lerpColor(near(look, 8, 0.48), orange, 0.3);
    const yellow = tone(46, 0.78, 0.76);
    const roots: Coat[] = [
      coatOf(orange, lerpColor(orange, red, 0.75), yellow),
      coatOf(red, lerpColor(red, ink, 0.3), lerpColor(orange, white, 0.3)),
      coatOf(orange, lerpColor(orange, white, 0.6), red),
      coatOf(yellow, orange, lerpColor(yellow, white, 0.6)),
      coatOf(lerpColor(orange, red, 0.45), yellow, lerpColor(red, ink, 0.3)),
    ];
    const leaves = [tone(140, 0.4, 0.2), tone(120, 0.48, 0.28), tone(160, 0.34, 0.14)];
    const vests: Coat[] = look.brights.map((color, i) => {
      const base = toned(look, color, 0.42);
      return coatOf(base, lerpColor(base, white, 0.65), toned(look, look.brights[(i + 2) % look.brights.length], 0.72));
    });
    const plot: Plot = {
      earth: lerpColor(brown, sand, 0.25),
      mole: lerpColor(ink, tone(260, 0.4, 0.4), 0.4),
      pink: rose,
      white,
      red: tone(6, 0.46, 0.4),
      gold: tone(48, 0.8, 0.86),
      blue: tone(215, 0.5, 0.5),
      leaf: leaves[1],
      line,
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    const lean = -0.1 - leanRoll * 0.24;
    ctx.scale(wayRoll < 0.5 ? -unit : unit, unit);
    ctx.rotate(lean);
    const pen = new Pen(ctx, look, unit, 0.034);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [cos, sin] = [Math.cos(lean), Math.sin(lean)];
    const [offX, offY] = [(slideX - 0.5) * LONG, (slideY - 0.5) * HIGH];
    interface Tile {
      x: number;
      y: number;
      i: number;
      j: number;
    }
    const tiles: Tile[] = [];
    const [reachX, reachY] = [halfX * cos - halfY * sin, halfY * cos - halfX * sin];
    for (let j = -Math.ceil(reachY / HIGH) - 2; j <= Math.ceil(reachY / HIGH) + 2; j++) {
      const y = offY + j * HIGH;
      const shift = offX - j * SHIFT;
      for (let i = Math.floor((-reachX - shift) / LONG) - 1; i <= Math.ceil((reachX - shift) / LONG) + 1; i++) {
        const x = shift + i * LONG;
        // The tile's place in the picture, which is turned
        const [px, py] = [x * cos - y * sin, x * sin + y * cos];
        if (Math.abs(px) < halfX + 1.5 && Math.abs(py - 0.35) < halfY + 0.95) tiles.push({ x, y, i, j });
      }
    }

    const things: (() => void)[] = [];
    for (const { x, y, i, j } of tiles) pen.at(x, y, 1, (p) => {
      const [faceRoll, vestRoll, playRoll, rootPlay, biteRoll, leafRoll, specsRoll, furRoll] = rolls(tileAt(i, j), 8);
      const serial = i + j * 2;
      const runs = wrap(j + Math.floor(firstRow * 5), 5) === 2;
      const coat = coats[wrap(serial + Math.floor(firstCoat * 5), 5)];
      const own = roots[wrap(serial * 2 + Math.floor(firstRoot * 5), 5)];
      const weaveOf = (n: number) => WEAVES[wrap(n + Math.floor(firstWeave * 7), 7)];
      carrot(p, {
        coat: own,
        weave: rootPlay < patternPlay * 0.8 && !runs ? weaveOf(serial * 3 + 2) : null,
        leaf: pick(leaves, leafRoll),
        vein: lerpColor(pick(leaves, leafRoll), single ? pale : tone(110, 0.75, 0.6), 0.55),
        core: lerpColor(yellow, white, 0.6),
        white,
        line,
        bitten: !runs && biteRoll < garden * 0.45,
        mended: runs ? biteRoll < 0.3 : biteRoll > 1 - garden * 0.2,
        runs,
      });
      const vest = wrap(serial + Math.floor(firstVest * 3), 3) === 0;
      rabbit(p, {
        coat,
        weave: playRoll < patternPlay ? weaveOf(serial * 2 + (furRoll < 0.5 ? 0 : 3)) : null,
        vest: vest ? pick(vests.filter((v) => distinct(coat.base, [v.base], 90) === v.base && contrastRatio(v.base, coat.base) > 1.25).concat(vests[0]), vestRoll * 0.999) : null,
        vestWeave: pick([WEAVES[0], WEAVES[5], WEAVES[3], WEAVES[2]], furRoll),
        pink: single ? lerpColor(coat.base, contrastRatio(coat.base, white) < 1.6 ? ink : white, 0.3) : lerpColor(rose, coat.base, 0.15),
        white: contrastRatio(coat.base, white) < 1.15 ? lerpColor(white, ink, 0.08) : white,
        line,
        face: runs ? 'scared' : pick(['keen', 'happy', 'aside', 'keen', 'wink'] as const, faceRoll),
        specs: specsRoll < 0.16 && !runs,
      });
      // One seam line for both, over everything
      p.stroke(line, 0.05, traceTile(RABBIT));
      p.stroke(line, 0.05, traceTile(CARROT));
    });
    for (const { x, y, i, j } of tiles) {
      const [here, size] = rolls(tileAt(i, j, 1), 2);
      const kind = wrap(i * 2 + j * 3 + Math.floor(firstThing * 7), 7);
      if (here > garden) continue;
      const thing = GARDEN[[0, 3, 1, 0, 4, 2, 3][kind]];
      // They stand upright, whatever the tiles do
      things.push(() => pen.at(x + thing.at[0], y + thing.at[1], (kind === 0 || kind === 3 ? 0.94 : 0.92) + size * 0.16, (p) => thing.draw(p, plot), -lean * 0.8));
    }
    for (const draw of things) draw();
    ctx.restore();
  },
};
