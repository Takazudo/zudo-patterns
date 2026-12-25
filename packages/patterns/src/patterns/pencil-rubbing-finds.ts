import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, tornEdge, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sheetSize', label: 'Sheet Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pressure', label: 'Pressure', min: 0.5, max: 1.3, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'finds', label: 'Finds (few to many)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86', '#7d4e37'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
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
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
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
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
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
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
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

// ── Raised surfaces. Every outline runs clockwise, so overlapping parts add up. ─────────

function closed(c: Ctx, points: readonly Dot[], smooth = true) {
  let area = 0;
  points.forEach(([x, y], i) => {
    const [nx, ny] = points[(i + 1) % points.length];
    area += x * ny - nx * y;
  });
  const list = area < 0 ? [...points].reverse() : points;
  if (smooth) traceSmooth(c, list);
  else {
    list.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    c.closePath();
  }
}

/** A raised line with a width at each point */
function ridge(c: Ctx, points: readonly Dot[], widths: readonly number[]) {
  const path = sampleLimb(points, widths, points.length > 2 ? 5 : 1);
  const [left, right]: [Dot[], Dot[]] = [[], []];
  path.forEach(([x, y, w], i) => {
    const [a, b] = [path[Math.max(0, i - 1)], path[Math.min(path.length - 1, i + 1)]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const [nx, ny] = [(-(b[1] - a[1]) / long) * w, ((b[0] - a[0]) / long) * w];
    left.push([x + nx, y + ny]);
    right.push([x - nx, y - ny]);
  });
  closed(c, [...left, ...right.reverse()], false);
}
const round = (c: Ctx, x: number, y: number, rx: number, ry = rx, turn = 0) => {
  c.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  c.ellipse(x, y, rx, ry, turn, 0, TAU);
};
const hollow = (c: Ctx, x: number, y: number, r: number, ry = r) => {
  c.moveTo(x + r, y);
  c.ellipse(x, y, r, ry, 0, TAU, 0, true);
};
const ringOf = (c: Ctx, x: number, y: number, r: number, w: number) => {
  round(c, x, y, r);
  hollow(c, x, y, r - w);
};
const mirrored = (half: readonly Dot[]): Dot[] => [...half, ...[...half].reverse().filter(([x]) => Math.abs(x) > 0.001).map(([x, y]): Dot => [-x, y])];
const rimOf = (c: Ctx, points: readonly Dot[], w: number, smooth = true) => {
  for (let i = 0; i < points.length; i++) {
    const next = points[(i + 1) % points.length];
    if (!smooth) ridge(c, [points[i], next], [w]);
  }
  if (smooth) ridge(c, [...points, points[0], points[1]], [w]);
};

/** One thing under the paper, inside a square from -1 to 1 */
interface Find {
  /** Raised a little */
  area: (c: Ctx) => void;
  /** Raised most: rims, veins, bones */
  edge: (c: Ctx) => void;
  /** Half width and half height of the patch that gets rubbed */
  patch: Dot;
  /** Outline to cut along, for the collages */
  cut?: readonly Dot[];
}

const OAK_LEAF = mirrored([[0, -0.96], [0.17, -0.88], [0.3, -0.72], [0.22, -0.56], [0.27, -0.46], [0.5, -0.46], [0.53, -0.26], [0.34, -0.16], [0.34, -0.06], [0.6, 0.02], [0.56, 0.22], [0.3, 0.27], [0.26, 0.37], [0.42, 0.52], [0.3, 0.66], [0.1, 0.7], [0, 0.86]]);
const MAPLE_LEAF = mirrored([[0, -1], [0.12, -0.74], [0.26, -0.8], [0.22, -0.42], [0.4, -0.54], [0.46, -0.66], [0.52, -0.5], [0.92, -0.52], [0.8, -0.32], [0.94, -0.18], [0.6, 0.04], [0.68, 0.18], [0.36, 0.2], [0.42, 0.38], [0.05, 0.3], [0, 0.5]]);
const GINKGO_LEAF: Dot[] = [[0, 0.52], [-0.5, 0.16], [-0.95, -0.06], [-0.92, -0.48], [-0.52, -0.78], [-0.14, -0.76], [-0.03, -0.4], [0.1, -0.78], [0.52, -0.78], [0.93, -0.46], [0.95, -0.04], [0.5, 0.16]];
const SHELL: Dot[] = [[-0.2, 0.72], [-0.52, 0.42], [-0.9, -0.05], [-0.86, -0.4], [-0.6, -0.68], [-0.28, -0.82], [0, -0.86], [0.28, -0.82], [0.6, -0.68], [0.86, -0.4], [0.9, -0.05], [0.52, 0.42], [0.2, 0.72]];
const SOLE: Dot[] = [[0.02, -0.98], [0.34, -0.8], [0.42, -0.4], [0.28, 0.02], [0.24, 0.4], [0.3, 0.72], [0.02, 0.98], [-0.24, 0.72], [-0.22, 0.36], [-0.3, 0], [-0.4, -0.42], [-0.3, -0.8]];
const FEATHER: Dot[] = [[0.02, -1], [0.2, -0.7], [0.27, -0.2], [0.2, 0.3], [0.03, 0.62], [-0.18, 0.36], [-0.26, -0.1], [-0.18, -0.66]];

const coin = (motif: (c: Ctx) => void): Find => ({
  patch: [1, 1],
  area: (c) => {
    round(c, 0, 0, 0.97);
  },
  edge: (c) => {
    ringOf(c, 0, 0, 0.98, 0.1);
    for (let i = 0; i < 30; i++) round(c, Math.cos((i / 30) * TAU) * 0.77, Math.sin((i / 30) * TAU) * 0.77, 0.03);
    motif(c);
  },
});

const FINDS: Record<string, Find> = {
  oak: {
    patch: [0.72, 1.05],
    cut: OAK_LEAF,
    area: (c) => closed(c, OAK_LEAF),
    edge: (c) => {
      rimOf(c, OAK_LEAF, 0.014);
      ridge(c, [[0, -0.9], [0.01, 0.2], [0.05, 1.04]], [0.012, 0.03, 0.045]);
      for (const [y, x, up] of [[0.5, 0.33, 0.52], [0.24, 0.48, 0.1], [-0.1, 0.42, -0.34], [-0.4, 0.22, -0.68]]) for (const side of [-1, 1]) ridge(c, [[0, y], [side * x * 0.5, mix(y, up, 0.36)], [side * x, up]], [0.022, 0.017, 0.008]);
    },
  },
  maple: {
    patch: [1, 1.02],
    cut: MAPLE_LEAF,
    area: (c) => closed(c, MAPLE_LEAF, false),
    edge: (c) => {
      rimOf(c, MAPLE_LEAF, 0.014, false);
      ridge(c, [[0, -0.92], [0, 0.3], [0.08, 1.02]], [0.01, 0.034, 0.045]);
      for (const side of [-1, 1]) {
        ridge(c, [[0, 0.3], [side * 0.3, -0.06], [side * 0.86, -0.46]], [0.03, 0.022, 0.008]);
        ridge(c, [[0, 0.3], [side * 0.28, 0.2], [side * 0.58, 0.13]], [0.024, 0.018, 0.008]);
        for (const [x, y, ex, ey] of [[0, -0.2, 0.2, -0.5], [0, -0.5, 0.16, -0.72], [0.4, -0.14, 0.46, -0.52], [0.5, -0.2, 0.8, -0.18]]) ridge(c, [[side * x, y], [side * ex, ey]], [0.015, 0.006]);
      }
    },
  },
  ginkgo: {
    patch: [1.02, 0.96],
    cut: GINKGO_LEAF,
    area: (c) => closed(c, GINKGO_LEAF),
    edge: (c) => {
      rimOf(c, GINKGO_LEAF, 0.015);
      for (let i = 0; i < 23; i++) {
        const angle = -Math.PI * (0.13 + (0.74 * i) / 22);
        const far = i === 11 ? 0.8 : 1.14 - 0.26 * Math.abs(i - 11) / 11;
        ridge(c, [[0, 0.5], [Math.cos(angle) * far, 0.45 + Math.sin(angle) * far]], [0.007, 0.014]);
      }
      ridge(c, [[0, 0.44], [0.03, 0.74], [0.16, 0.98]], [0.035, 0.028, 0.034]);
    },
  },
  fern: {
    patch: [0.7, 1.04],
    area: (c) => {
      for (let i = 0; i < 12; i++) for (const side of [-1, 1]) {
        const long = 0.62 * Math.sin((0.16 + (i / 12) * 0.84) * Math.PI) ** 0.8 * (i < 9 ? 1 : 0.75);
        const y = 0.72 - i * 0.145;
        ridge(c, [[side * 0.02, y], [side * long * 0.5, y - long * 0.24], [side * long, y - long * 0.62]], [0.05, 0.062, 0.008]);
      }
    },
    edge: (c) => {
      ridge(c, [[0.03, 1.02], [0, 0.4], [0.02, -0.96]], [0.034, 0.028, 0.012]);
      for (let i = 0; i < 12; i++) for (const side of [-1, 1]) {
        const long = 0.62 * Math.sin((0.16 + (i / 12) * 0.84) * Math.PI) ** 0.8 * (i < 9 ? 1 : 0.75);
        const y = 0.72 - i * 0.145;
        ridge(c, [[0, y], [side * long * 0.5, y - long * 0.24], [side * long * 0.94, y - long * 0.58]], [0.016, 0.014, 0.006]);
      }
    },
  },
  feather: {
    patch: [0.42, 1.06],
    cut: FEATHER,
    area: (c) => closed(c, FEATHER),
    edge: (c) => {
      ridge(c, [[0.02, -0.96], [0, 0], [-0.04, 0.6], [-0.1, 1.04]], [0.01, 0.022, 0.03, 0.02]);
      for (let i = 0; i < 20; i++) for (const side of [-1, 1]) {
        const y = -0.8 + i * 0.068;
        const w = 0.25 * Math.sin(Math.min(1, (i + 3) / 14) * Math.PI * 0.5) * (i > 15 ? 1 - (i - 15) * 0.16 : 1);
        ridge(c, [[0, y + 0.1], [side * w, y - 0.07]], [0.013, 0.006]);
      }
    },
  },
  birdCoin: coin((c) => {
    closed(c, [[-0.6, 0.12], [-0.3, -0.06], [-0.06, -0.12], [0.1, -0.3], [0.32, -0.32], [0.42, -0.2], [0.58, -0.16], [0.4, -0.08], [0.3, 0.12], [0.08, 0.24], [-0.2, 0.18]]);
    closed(c, [[-0.02, -0.06], [-0.24, -0.5], [0.02, -0.44], [0.18, -0.1]]);
    ridge(c, [[-0.44, 0.46], [0, 0.4], [0.46, 0.48]], [0.02, 0.03, 0.015]);
    for (const x of [-0.26, 0, 0.26]) round(c, x, 0.36, 0.09, 0.035, -0.5);
  }),
  shipCoin: coin((c) => {
    closed(c, [[-0.5, 0.18], [0.54, 0.14], [0.36, 0.4], [-0.32, 0.4]], false);
    ridge(c, [[0, 0.16], [0.02, -0.58]], [0.025]);
    closed(c, [[0.06, -0.5], [0.44, 0.06], [0.06, 0.08]], false);
    closed(c, [[-0.05, -0.4], [-0.05, 0.08], [-0.38, 0.09]], false);
    ridge(c, [[-0.52, 0.52], [-0.26, 0.47], [0, 0.53], [0.26, 0.47], [0.5, 0.53]], [0.022]);
  }),
  treeCoin: coin((c) => {
    ridge(c, [[0, 0.56], [0, 0]], [0.06, 0.03]);
    for (const [x, y, r] of [[0, -0.32, 0.2], [-0.24, -0.16, 0.17], [0.24, -0.16, 0.17], [-0.12, 0.02, 0.15], [0.14, 0.03, 0.15]]) round(c, x, y, r);
    ridge(c, [[-0.46, 0.56], [0.46, 0.56]], [0.026]);
  }),
  grate: {
    patch: [1, 1],
    area: (c) => {
      ringOf(c, 0, 0, 0.97, 0.2);
      for (let i = -3; i <= 3; i++) {
        const [at, far] = [i * 0.22, Math.sqrt(0.72 - (i * 0.22) ** 2)];
        ridge(c, [[at, -far], [at, far]], [0.05]);
        ridge(c, [[-far, at], [far, at]], [0.05]);
      }
    },
    edge: (c) => {
      ringOf(c, 0, 0, 0.98, 0.05);
      ringOf(c, 0, 0, 0.8, 0.04);
      for (let i = 0; i < 12; i++) round(c, Math.cos((i / 12) * TAU) * 0.875, Math.sin((i / 12) * TAU) * 0.875, 0.035);
      for (let i = -3; i <= 3; i++) for (let k = -3; k <= 3; k++) if (Math.hypot(i, k) < 3.6) round(c, i * 0.22, k * 0.22, 0.045);
    },
  },
  bones: {
    patch: [1.06, 0.56],
    area: (c) => {
      closed(c, [[-1, 0.02], [-0.86, -0.22], [-0.58, -0.32], [-0.5, 0], [-0.56, 0.3], [-0.84, 0.22]]);
      hollow(c, -0.76, -0.06, 0.055);
      closed(c, [[0.72, 0], [1.02, -0.36], [0.94, 0], [1.02, 0.36]], false);
    },
    edge: (c) => {
      ridge(c, [[-0.54, 0], [0.1, -0.04], [0.78, 0]], [0.045, 0.036, 0.024]);
      ringOf(c, -0.76, -0.06, 0.09, 0.03);
      for (let i = 0; i < 10; i++) {
        const [x, long] = [-0.4 + i * 0.115, 0.38 * Math.sin((0.3 + (i / 10) * 0.66) * Math.PI)];
        round(c, x, -0.03, 0.04);
        for (const side of [-1, 1]) ridge(c, [[x, -0.03], [x + 0.03, side * long * 0.55], [x + 0.12, side * long]], [0.022, 0.018, 0.008]);
      }
      for (const y of [-0.26, -0.12, 0.12, 0.26]) ridge(c, [[0.76, 0], [0.96, y]], [0.012, 0.018]);
      ridge(c, [[-0.98, 0.04], [-0.8, 0.1]], [0.014]);
    },
  },
  fork: {
    patch: [0.36, 1.06],
    area: (c) => {
      ridge(c, [[0, -0.14], [0, 0.3], [0, 0.98]], [0.05, 0.045, 0.1]);
      closed(c, [[-0.24, -0.56], [0.24, -0.56], [0.22, -0.3], [0.06, -0.12], [-0.06, -0.12], [-0.22, -0.3]]);
      for (const x of [-0.195, -0.065, 0.065, 0.195]) ridge(c, [[x, -0.5], [x, -0.98]], [0.044, 0.024]);
    },
    edge: (c) => {
      for (const x of [-0.195, -0.065, 0.065, 0.195]) ridge(c, [[x + 0.02, -0.46], [x + 0.012, -0.98]], [0.018, 0.012]);
      for (const side of [-1, 1]) ridge(c, [[side * 0.22, -0.52], [side * 0.18, -0.24], [side * 0.05, -0.1], [side * 0.035, 0.3], [side * 0.09, 0.84], [0, 1]], [0.014]);
      round(c, 0, 0.82, 0.03, 0.08);
      for (const side of [-1, 1]) ridge(c, [[0, 0.72], [side * 0.045, 0.6]], [0.012]);
    },
  },
  spoon: {
    patch: [0.36, 1.06],
    area: (c) => {
      round(c, 0, -0.62, 0.27, 0.36);
      ridge(c, [[0, -0.28], [0, 0.3], [0, 0.98]], [0.05, 0.045, 0.1]);
    },
    edge: (c) => {
      for (const side of [-1, 1]) ridge(c, [[0, -0.98], [side * 0.22, -0.84], [side * 0.255, -0.56], [side * 0.12, -0.3], [side * 0.036, 0.1], [side * 0.09, 0.84], [0, 1]], [0.016]);
      ridge(c, [[-0.1, -0.84], [-0.14, -0.6], [-0.06, -0.42]], [0.01, 0.022, 0.01]);
      for (const [x, y] of [[0, 0.86], [-0.045, 0.8], [0.045, 0.8], [0, 0.73]]) round(c, x, y, 0.028);
    },
  },
  key: {
    patch: [0.44, 1.05],
    area: (c) => {
      for (const [x, y] of [[0, -0.8], [-0.21, -0.56], [0.21, -0.56]]) ringOf(c, x, y, 0.21, 0.095);
      ridge(c, [[0, -0.5], [0, 0.98]], [0.058]);
      closed(c, [[0.03, 0.56], [0.36, 0.56], [0.36, 0.7], [0.2, 0.7], [0.2, 0.78], [0.36, 0.78], [0.36, 0.94], [0.03, 0.94]], false);
    },
    edge: (c) => {
      for (const [x, y] of [[0, -0.8], [-0.21, -0.56], [0.21, -0.56]]) ringOf(c, x, y, 0.215, 0.032);
      for (const y of [-0.34, -0.27, 0.4]) ridge(c, [[-0.1, y], [0.1, y]], [0.03]);
      ridge(c, [[0.035, -0.2], [0.035, 0.96]], [0.016]);
      ridge(c, [[0.35, 0.56], [0.35, 0.7]], [0.016]);
      ridge(c, [[0.35, 0.78], [0.35, 0.94]], [0.016]);
    },
  },
  lace: {
    patch: [1, 1],
    area: (c) => {
      for (let i = 0; i < 14; i++) ringOf(c, Math.cos((i / 14) * TAU) * 0.8, Math.sin((i / 14) * TAU) * 0.8, 0.19, 0.075);
      ringOf(c, 0, 0, 0.68, 0.1);
      round(c, 0, 0, 0.3);
    },
    edge: (c) => {
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * TAU;
        ringOf(c, Math.cos(a) * 0.8, Math.sin(a) * 0.8, 0.19, 0.03);
        round(c, Math.cos(a) * 0.8, Math.sin(a) * 0.8, 0.045);
        ridge(c, [[Math.cos(a) * 0.3, Math.sin(a) * 0.3], [Math.cos(a + 0.12) * 0.46, Math.sin(a + 0.12) * 0.46], [Math.cos(a + 0.224) * 0.6, Math.sin(a + 0.224) * 0.6]], [0.018]);
        ridge(c, [[Math.cos(a) * 0.3, Math.sin(a) * 0.3], [Math.cos(a - 0.12) * 0.46, Math.sin(a - 0.12) * 0.46], [Math.cos(a - 0.224) * 0.6, Math.sin(a - 0.224) * 0.6]], [0.018]);
      }
      for (const r of [0.67, 0.6, 0.32]) ringOf(c, 0, 0, r, 0.03);
      for (let i = 0; i < 7; i++) round(c, Math.cos((i / 7) * TAU) * 0.17, Math.sin((i / 7) * TAU) * 0.17, 0.085, 0.045, (i / 7) * TAU);
    },
  },
  shell: {
    patch: [0.98, 0.92],
    cut: SHELL,
    area: (c) => closed(c, SHELL),
    edge: (c) => {
      rimOf(c, SHELL, 0.018);
      for (let i = 0; i < 11; i++) {
        const angle = -Math.PI * (0.12 + (0.76 * i) / 10);
        const far = 1.42 - 0.36 * (Math.abs(i - 5) / 5) ** 1.6;
        ridge(c, [[Math.cos(angle) * 0.14, 0.66 + Math.sin(angle) * 0.14], [Math.cos(angle) * far, 0.6 + Math.sin(angle) * far]], [0.014, 0.046]);
      }
      closed(c, [[-0.3, 0.6], [0.3, 0.6], [0.24, 0.84], [-0.24, 0.84]], false);
    },
  },
  gear: {
    patch: [1, 1],
    area: (c) => {
      ringOf(c, 0, 0, 0.8, 0.28);
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * TAU;
        ridge(c, [[Math.cos(a) * 0.76, Math.sin(a) * 0.76], [Math.cos(a) * 0.98, Math.sin(a) * 0.98]], [0.12, 0.075]);
      }
      for (let i = 0; i < 5; i++) ridge(c, [[Math.cos((i / 5) * TAU) * 0.2, Math.sin((i / 5) * TAU) * 0.2], [Math.cos((i / 5) * TAU) * 0.56, Math.sin((i / 5) * TAU) * 0.56]], [0.075, 0.06]);
      ringOf(c, 0, 0, 0.26, 0.14);
    },
    edge: (c) => {
      for (const [r, w] of [[0.8, 0.035], [0.55, 0.035], [0.26, 0.04], [0.13, 0.03]]) ringOf(c, 0, 0, r, w);
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * TAU;
        ridge(c, [[Math.cos(a - 0.085) * 0.97, Math.sin(a - 0.085) * 0.97], [Math.cos(a + 0.085) * 0.97, Math.sin(a + 0.085) * 0.97]], [0.022]);
      }
    },
  },
  comb: {
    patch: [1.04, 0.52],
    area: (c) => {
      closed(c, [[-0.98, -0.12], [-0.8, -0.4], [0, -0.46], [0.8, -0.4], [0.98, -0.12], [0.96, 0.02], [-0.96, 0.02]]);
      for (let i = 0; i < 20; i++) ridge(c, [[-0.9 + i * 0.0948, 0], [-0.9 + i * 0.0948, 0.46]], [0.032, 0.018]);
    },
    edge: (c) => {
      ridge(c, [[-0.92, -0.06], [0.92, -0.06]], [0.022]);
      ridge(c, [[-0.94, -0.16], [-0.76, -0.38], [0, -0.44], [0.76, -0.38], [0.94, -0.16]], [0.018]);
      for (let i = 0; i < 7; i++) round(c, -0.6 + i * 0.2, -0.24, 0.05);
      for (const x of [-0.9, 0.9]) ridge(c, [[x, 0], [x, 0.46]], [0.03, 0.02]);
    },
  },
  sole: {
    patch: [0.52, 1.06],
    cut: SOLE,
    area: (c) => closed(c, SOLE),
    edge: (c) => {
      rimOf(c, SOLE, 0.022);
      for (let i = 0; i < 9; i++) {
        const y = -0.78 + i * 0.105;
        const w = 0.27 - (i > 5 ? (i - 5) * 0.025 : i < 1 ? 0.07 : 0);
        ridge(c, [[-w, y], [-w * 0.33, y - 0.05], [w * 0.33, y + 0.02], [w, y - 0.03]].map(([x, z]): Dot => [x + 0.01, z]), [0.02]);
      }
      for (let i = 0; i < 4; i++) ridge(c, [[-0.13, 0.52 + i * 0.1], [0.18, 0.52 + i * 0.1]], [0.024]);
      ringOf(c, 0, 0.2, 0.12, 0.03);
    },
  },
  button: {
    patch: [0.94, 0.94],
    area: (c) => {
      round(c, 0, 0, 0.9);
      for (const [x, y] of [[-0.2, -0.2], [0.2, -0.2], [-0.2, 0.2], [0.2, 0.2]]) hollow(c, x, y, 0.1);
    },
    edge: (c) => {
      ringOf(c, 0, 0, 0.92, 0.11);
      ringOf(c, 0, 0, 0.62, 0.05);
      for (const [x, y] of [[-0.2, -0.2], [0.2, -0.2], [-0.2, 0.2], [0.2, 0.2]]) ringOf(c, x, y, 0.14, 0.04);
    },
  },
};
/** Surfaces without an outline of their own */
const SURFACES: Record<string, Find> = {
  wood: {
    patch: [1, 1],
    area: (c) => {
      for (let i = -7; i <= 7; i++) {
        const y = i * 0.16;
        const push = (x: number) => Math.sign(i + 0.01) * 0.2 * Math.exp(-((x - 0.2) ** 2) * 7 - Math.abs(y) * 1.4) + Math.sin(x * 3 + i * 0.8) * 0.018;
        ridge(c, [-1.1, -0.7, -0.35, -0.05, 0.2, 0.45, 0.75, 1.1].map((x): Dot => [x, y + push(x)]), [0.03, 0.05, 0.035, 0.028, 0.026, 0.03, 0.05, 0.04]);
      }
      round(c, 0.2, 0, 0.16, 0.085);
    },
    edge: (c) => {
      for (let i = -7; i <= 7; i++) {
        const y = i * 0.16;
        const push = (x: number) => Math.sign(i + 0.01) * 0.2 * Math.exp(-((x - 0.2) ** 2) * 7 - Math.abs(y) * 1.4) + Math.sin(x * 3 + i * 0.8) * 0.018;
        ridge(c, [-1.1, -0.7, -0.35, -0.05, 0.2, 0.45, 0.75, 1.1].map((x): Dot => [x, y - 0.025 + push(x)]), [0.012, 0.02, 0.012, 0.01, 0.01, 0.012, 0.02, 0.014]);
      }
      round(c, 0.2, 0, 0.07, 0.035);
    },
  },
  brick: {
    patch: [1, 1],
    area: (c) => {
      for (let row = -5; row < 5; row++) for (let i = -3; i < 3; i++) closed(c, [[i * 0.42 + (row % 2 ? 0.21 : 0) + 0.02, row * 0.21 + 0.018], [i * 0.42 + (row % 2 ? 0.21 : 0) + 0.4, row * 0.21 + 0.018], [i * 0.42 + (row % 2 ? 0.21 : 0) + 0.4, row * 0.21 + 0.19], [i * 0.42 + (row % 2 ? 0.21 : 0) + 0.02, row * 0.21 + 0.19]], false);
    },
    edge: (c) => {
      for (let row = -5; row < 5; row++) for (let i = -3; i < 3; i++) {
        const [x, y] = [i * 0.42 + (row % 2 ? 0.21 : 0), row * 0.21];
        ridge(c, [[x + 0.03, y + 0.03], [x + 0.39, y + 0.03]], [0.013]);
        ridge(c, [[x + 0.03, y + 0.03], [x + 0.03, y + 0.18]], [0.013]);
      }
    },
  },
  scales: {
    patch: [1, 1],
    area: (c) => {
      for (let row = -5; row <= 5; row++) for (let i = -5; i <= 5; i++) round(c, (i + (row % 2 ? 0.5 : 0)) * 0.24, row * 0.2, 0.1, 0.085);
    },
    edge: (c) => {
      for (let row = -5; row <= 5; row++) for (let i = -5; i <= 5; i++) {
        const [x, y] = [(i + (row % 2 ? 0.5 : 0)) * 0.24, row * 0.2];
        ridge(c, [[x - 0.11, y - 0.03], [x - 0.07, y + 0.075], [x, y + 0.105], [x + 0.07, y + 0.075], [x + 0.11, y - 0.03]], [0.012, 0.018, 0.02, 0.018, 0.012]);
      }
    },
  },
  weave: {
    patch: [1, 1],
    area: (c) => {
      for (let row = -6; row <= 6; row++) for (let i = -6; i <= 6; i++) {
        const [x, y] = [i * 0.17, row * 0.17];
        if ((row + i) % 2) ridge(c, [[x - 0.09, y], [x + 0.09, y]], [0.062]);
        else ridge(c, [[x, y - 0.09], [x, y + 0.09]], [0.062]);
      }
    },
    edge: (c) => {
      for (let row = -6; row <= 6; row++) for (let i = -6; i <= 6; i++) {
        const [x, y] = [i * 0.17, row * 0.17];
        if ((row + i) % 2) for (const k of [-1, 1]) ridge(c, [[x - 0.08, y + k * 0.022], [x + 0.08, y + k * 0.022]], [0.013]);
        else for (const k of [-1, 1]) ridge(c, [[x + k * 0.022, y - 0.08], [x + k * 0.022, y + 0.08]], [0.013]);
      }
    },
  },
  ribs: {
    patch: [1, 1],
    area: (c) => {
      for (let i = -9; i <= 9; i++) ridge(c, [[-1.1, i * 0.12], [1.1, i * 0.12]], [0.034]);
    },
    edge: (c) => {
      for (let i = -9; i <= 9; i++) ridge(c, [[-1.1, i * 0.12 - 0.015], [1.1, i * 0.12 - 0.015]], [0.014]);
    },
  },
};
const FIND_NAMES = Object.keys(FINDS);

// ── Rubbing ─────────

/** Parallel pencil strokes across a box, with ragged ends and places where the pencil slipped. */
function hatch(pen: Pen, rand: Rand, [halfW, halfH]: Dot, angle: number, pitch: number, width: number, color: string, ragged: number, gaps: number) {
  const { ctx, pixel } = pen;
  const step = Math.max(pitch, 1.5 / pixel);
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const reach = Math.abs(halfW * sin) + Math.abs(halfH * cos);
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(width, 0.9 / pixel);
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let o = -reach + step / 2; o < reach; o += step * (0.8 + rand() * 0.4)) {
    // The part of this line that lies inside the box
    const [bx, by] = [-sin * o, cos * o];
    const span = (at: number, way: number, half: number): Dot => (Math.abs(way) < 0.001 ? (Math.abs(at) < half ? [-9, 9] : [9, -9]) : [(-half * Math.sign(way) - at) / way, (half * Math.sign(way) - at) / way]);
    const [[x0, x1], [y0, y1]] = [span(bx, cos, halfW), span(by, sin, halfH)];
    let t = Math.max(x0, y0) + (rand() - 0.65) * ragged;
    const end = Math.min(x1, y1) + (rand() - 0.35) * ragged;
    const sway = (rand() - 0.5) * step * 0.9;
    while (t < end) {
      const next = Math.min(end, t + 0.2 + rand() * 0.9);
      ctx.moveTo(bx + cos * t, by + sin * t);
      ctx.lineTo(bx + cos * next - sin * sway, by + sin * next + cos * sway);
      t = next + rand() ** 3 * gaps;
    }
  }
  ctx.stroke();
}

interface Chalk {
  color: string;
  paper: string;
  pressure: number;
  /** Direction of the strokes on the sheet */
  angle: number;
  rand: Rand;
  /** Without the light strokes around the find */
  bare?: boolean;
}

/** Rub over a find: light strokes everywhere, dark ones where it is raised, darkest on its edges. */
function rub(pen: Pen, find: Find, { color, paper, pressure, angle, rand, bare }: Chalk) {
  const { ctx } = pen;
  const force = Math.min(1, pressure);
  const [low, mid, high] = [lerpColor(paper, color, 0.14 + force * 0.12), lerpColor(paper, color, 0.3 + force * 0.22), lerpColor(paper, color, 0.64 + force * 0.36)];
  const [base, body, rims, slip] = [forkRand(rand), forkRand(rand), forkRand(rand), rand()];
  const fat = 0.75 + pressure * 0.35;
  if (!bare) hatch(pen, base, [find.patch[0] * 1.1, find.patch[1] * 1.08], angle, 0.052, 0.034 * fat, low, 0.26, 0.2);
  // Strokes finer than the pixels only make the tone, so a small find is filled in one go
  const coarse = pen.pixel < 46;
  const inside = (trace: (c: Ctx) => void, tone: string, veil: number, pitch: number, width: number, stream: Rand) => {
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    if (coarse) {
      ctx.fillStyle = withAlpha(tone, Math.min(0.94, veil * 1.7));
      ctx.fill();
      ctx.restore();
      return;
    }
    ctx.clip();
    ctx.fillStyle = withAlpha(tone, veil);
    ctx.fillRect(-1.3, -1.3, 2.6, 2.6);
    hatch(pen, stream, [1.2, 1.2], angle, pitch, width, tone, 0.1, 0.12);
    ctx.restore();
  };
  // Now and then the paper slipped, and the find shows twice
  if (slip < 0.35 && !coarse) pen.at(0.07, 0.045, 1, () => inside(find.edge, mid, 0.12, 0.06, 0.03, forkRand(() => slip)));
  inside(find.area, mid, 0.34, 0.044, 0.03 * fat, body);
  inside(find.edge, high, 0.62, 0.036, 0.026 * fat, rims);
}

// ── Collages, inside a frame of 1 by 0.72 (half sizes) ─────────

interface Cutting {
  /** A surface or a find */
  of: string;
  /** Which of the three crayons */
  color: 0 | 1 | 2;
  /** Outline of the piece, or place, size and turn of a find that is cut out whole */
  shape?: readonly Dot[];
  place?: readonly [number, number, number, number];
  smooth?: boolean;
  angle?: number;
  /** Size of the surface on the piece */
  scale?: number;
}
const box = (x: number, y: number, w: number, h: number): Dot[] => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];

const COLLAGES: readonly { cuts: readonly Cutting[]; lines?: (pen: Pen, ink: string, paper: string) => void }[] = [
  { // A town
    cuts: [
      { of: 'birdCoin', color: 1, place: [0.62, -0.46, 0.17, 0] },
      { of: 'wood', color: 2, shape: box(-0.88, -0.02, 0.34, 0.58), angle: 1.2 },
      { of: 'shell', color: 0, shape: [[-0.95, 0], [-0.71, -0.34], [-0.47, 0]] },
      { of: 'weave', color: 1, shape: box(-0.16, -0.12, 0.4, 0.68) },
      { of: 'ribs', color: 2, shape: [[-0.23, -0.1], [0.04, -0.52], [0.31, -0.1]] },
      { of: 'brick', color: 0, shape: box(-0.54, -0.34, 0.38, 0.9) },
      { of: 'scales', color: 1, shape: [[-0.6, -0.32], [-0.35, -0.68], [-0.1, -0.32]] },
      { of: 'ribs', color: 0, shape: box(0.5, 0.04, 0.42, 0.52), angle: 0.2 },
      { of: 'wood', color: 1, shape: [[0.42, 0.06], [0.52, -0.22], [0.9, -0.22], [0.99, 0.06]] },
      { of: 'oak', color: 2, place: [0.38, 0.2, 0.38, 0.1] },
    ],
    lines: (pen, ink, paper) => {
      for (const [x, y, w, h] of [[-0.44, -0.2, 0.09, 0.13], [-0.29, -0.2, 0.09, 0.13], [-0.44, 0.02, 0.09, 0.13], [-0.29, 0.02, 0.09, 0.13], [-0.8, 0.1, 0.1, 0.12], [-0.06, 0.02, 0.09, 0.12], [0.08, 0.02, 0.09, 0.12], [0.58, 0.18, 0.1, 0.12], [0.76, 0.18, 0.1, 0.12]]) {
        pen.box(paper, x, y, w, h, 0.01, 0.014);
        pen.line(ink, 0.009, [x + w / 2, y], [x + w / 2, y + h]);
      }
      for (const [x, y] of [[-0.35, 0.3], [0.05, 0.3], [-0.68, 0.32]]) pen.box(ink, x - 0.055, y, 0.11, 0.26, [0.055, 0.055, 0, 0], 0);
      pen.line(ink, 0.016, [-0.98, 0.565], [0.98, 0.565]);
    },
  },
  { // An elephant
    cuts: [
      { of: 'wood', color: 0, shape: box(-0.32, 0.12, 0.2, 0.46), angle: 1.5 },
      { of: 'wood', color: 0, shape: box(0.5, 0.12, 0.2, 0.46), angle: 1.5 },
      { of: 'wood', color: 0, shape: [[-0.42, -0.2], [-0.16, -0.46], [0.3, -0.5], [0.68, -0.36], [0.82, 0], [0.7, 0.28], [0.2, 0.34], [-0.28, 0.3]], smooth: true },
      { of: 'wood', color: 0, shape: box(-0.12, 0.2, 0.2, 0.4), angle: 1.6 },
      { of: 'wood', color: 0, shape: box(0.3, 0.2, 0.2, 0.4), angle: 1.6 },
      { of: 'ribs', color: 0, shape: [[-0.3, -0.46], [-0.6, -0.42], [-0.78, -0.12], [-0.8, 0.24], [-0.94, 0.32], [-0.9, 0.46], [-0.7, 0.42], [-0.6, 0.2], [-0.54, 0.04], [-0.32, 0.12], [-0.14, -0.14]], smooth: true, angle: 0.3 },
      { of: 'ginkgo', color: 1, place: [-0.16, -0.14, 0.36, 2.1] },
      { of: 'button', color: 2, place: [-0.55, -0.2, 0.062, 0] },
      { of: 'lace', color: 2, shape: [[0.12, -0.52], [0.46, -0.5], [0.52, -0.06], [0.1, -0.06]] },
    ],
    lines: (pen, ink, paper) => {
      pen.poly(paper, [[-0.56, 0.06], [-0.74, 0.12], [-0.5, 0.16]], 0.014);
      pen.curve(ink, 0.018, [[0.77, -0.16], [0.92, 0.02], [0.88, 0.2]]);
      pen.line(ink, 0.014, [-0.96, 0.61], [0.96, 0.61]);
    },
  },
  { // A bird on a branch
    cuts: [
      { of: 'wood', color: 2, shape: [[-0.98, 0.42], [-0.3, 0.36], [0.4, 0.42], [0.98, 0.3], [0.98, 0.42], [0.4, 0.54], [-0.3, 0.48], [-0.98, 0.54]] },
      { of: 'feather', color: 1, place: [-0.66, 0.06, 0.38, -2.05] },
      { of: 'feather', color: 2, place: [-0.68, -0.08, 0.36, -1.8] },
      { of: 'scales', color: 0, shape: [[-0.42, -0.06], [-0.1, -0.32], [0.16, -0.4], [0.3, -0.62], [0.52, -0.62], [0.66, -0.42], [0.6, -0.12], [0.36, 0.2], [0.02, 0.3], [-0.3, 0.16]], smooth: true, scale: 0.6 },
      { of: 'fern', color: 1, place: [-0.1, -0.02, 0.4, -2.2] },
      { of: 'treeCoin', color: 1, place: [0.46, -0.42, 0.1, 0] },
      { of: 'maple', color: 1, place: [0.8, 0.24, 0.2, 0.5] },
      { of: 'oak', color: 2, place: [-0.82, 0.3, 0.2, -0.6] },
    ],
    lines: (pen, ink, paper) => {
      pen.poly(ink, [[0.64, -0.46], [0.92, -0.36], [0.63, -0.3]], 0);
      for (const x of [0.02, 0.18]) pen.line(ink, 0.022, [x, 0.27], [x + 0.03, 0.44]);
      pen.disc(paper, 0.47, -0.43, 0.03);
      pen.disc(ink, 0.475, -0.43, 0.02);
    },
  },
  { // A fish
    cuts: [
      { of: 'shell', color: 1, place: [0.74, 0, 0.32, -1.57] },
      { of: 'feather', color: 2, place: [-0.02, -0.46, 0.3, 1.2] },
      { of: 'fern', color: 2, place: [0, 0.42, 0.24, 1.9] },
      { of: 'scales', color: 0, shape: [[-0.86, 0.02], [-0.6, -0.3], [-0.14, -0.44], [0.3, -0.3], [0.6, 0], [0.3, 0.3], [-0.14, 0.42], [-0.6, 0.3]], smooth: true, scale: 0.7 },
      { of: 'weave', color: 1, shape: [[-0.86, 0.02], [-0.62, -0.28], [-0.4, -0.36], [-0.3, 0], [-0.4, 0.36], [-0.62, 0.28]], smooth: true },
      { of: 'shipCoin', color: 2, place: [-0.55, -0.08, 0.11, 0] },
      { of: 'ginkgo', color: 1, place: [0.04, 0.06, 0.2, -1.7] },
      { of: 'button', color: 2, place: [-0.88, -0.36, 0.07, 0] },
      { of: 'button', color: 1, place: [-0.76, -0.54, 0.05, 0] },
    ],
    lines: (pen, ink, paper) => {
      pen.disc(paper, -0.56, -0.08, 0.042);
      pen.disc(ink, -0.565, -0.08, 0.026);
      pen.curve(ink, 0.018, [[-0.84, 0.08], [-0.72, 0.13], [-0.62, 0.1]]);
      for (const y of [0.6, 0.66]) pen.curve(ink, 0.013, Array.from({ length: 9 }, (_, i): Dot => [-0.92 + i * 0.23, y - (i % 2) * 0.03]));
    },
  },
  { // A cat
    cuts: [
      { of: 'feather', color: 1, place: [0.8, -0.18, 0.44, 0.35] },
      { of: 'brick', color: 0, shape: [[-0.22, 0], [0.1, -0.16], [0.5, -0.14], [0.74, 0.1], [0.76, 0.58], [-0.3, 0.58]], smooth: false },
      { of: 'brick', color: 0, shape: [[-0.72, -0.58], [-0.52, -0.42], [-0.26, -0.42], [-0.06, -0.58], [0, -0.14], [-0.12, 0.08], [-0.38, 0.16], [-0.66, 0.08], [-0.78, -0.14]] },
      { of: 'grate', color: 1, place: [0.42, 0.24, 0.22, 0.4] },
      { of: 'birdCoin', color: 2, place: [-0.55, -0.16, 0.09, 0] },
      { of: 'birdCoin', color: 2, place: [-0.23, -0.16, 0.09, 0] },
      { of: 'lace', color: 1, shape: [[-0.5, 0.14], [-0.2, 0.12], [-0.06, 0.4], [-0.32, 0.5], [-0.46, 0.36]] },
    ],
    lines: (pen, ink) => {
      for (const x of [-0.55, -0.23]) pen.disc(ink, x, -0.16, 0.022, 0.062);
      pen.poly(ink, [[-0.43, -0.05], [-0.35, -0.05], [-0.39, 0]], 0);
      pen.curve(ink, 0.014, [[-0.48, 0.04], [-0.43, 0.06], [-0.39, 0.01], [-0.35, 0.06], [-0.3, 0.04]]);
      for (const side of [-1, 1]) for (const y of [-0.02, 0.03]) pen.line(ink, 0.009, [-0.39 + side * 0.18, y], [-0.39 + side * 0.44, y * 1.8 - 0.02]);
      pen.line(ink, 0.014, [-0.96, 0.59], [0.96, 0.59]);
    },
  },
  { // A dragon
    cuts: [
      { of: 'maple', color: 1, place: [0.08, -0.4, 0.34, 0.2] },
      { of: 'maple', color: 2, place: [0.34, -0.34, 0.28, 0.5] },
      ...[-0.22, 0.02, 0.26, 0.5].map((x): Cutting => ({ of: 'ribs', color: 1, shape: [[x, 0.02], [x + 0.11, -0.2], [x + 0.22, 0.02]] })),
      { of: 'scales', color: 0, shape: [[-0.4, -0.04], [0, -0.06], [0.5, -0.02], [0.78, 0.2], [0.98, 0.04], [0.92, 0.36], [0.6, 0.42], [-0.1, 0.42], [-0.42, 0.26]], smooth: true, scale: 0.6 },
      { of: 'wood', color: 0, shape: box(-0.26, 0.3, 0.16, 0.3), angle: 1.5 },
      { of: 'wood', color: 0, shape: box(0.4, 0.3, 0.16, 0.3), angle: 1.5 },
      { of: 'weave', color: 0, shape: [[-0.3, 0.16], [-0.42, -0.2], [-0.5, -0.4], [-0.74, -0.38], [-0.96, -0.2], [-0.94, -0.08], [-0.66, -0.08], [-0.64, 0.12], [-0.5, 0.32]], smooth: true },
      { of: 'button', color: 2, place: [-0.62, -0.25, 0.06, 0] },
      { of: 'oak', color: 1, place: [-0.52, -0.5, 0.17, 0.5] },
    ],
    lines: (pen, ink, paper) => {
      for (let i = 0; i < 3; i++) pen.poly(paper, [[-0.92 + i * 0.08, -0.1], [-0.88 + i * 0.08, -0.02], [-0.84 + i * 0.08, -0.1]], 0.01);
      pen.disc(ink, -0.89, -0.2, 0.016);
      pen.line(ink, 0.014, [-0.96, 0.61], [0.96, 0.61]);
    },
  },
];

const outlineOf = (cut: Cutting): Dot[] => {
  if (cut.shape) return [...cut.shape];
  const [x, y, size, turn] = cut.place ?? [0, 0, 1, 0];
  const find = FINDS[cut.of];
  const [w, h] = find.patch;
  const local = find.cut?.map(([px, py]): Dot => [px * 1.12, py * 1.1]) ?? Array.from({ length: 14 }, (_, i): Dot => [Math.cos((i / 14) * TAU) * w * 1.08, Math.sin((i / 14) * TAU) * h * 1.06]);
  return local.map(([px, py]): Dot => [x + (px * Math.cos(turn) - py * Math.sin(turn)) * size, y + (px * Math.sin(turn) + py * Math.cos(turn)) * size]);
};

/** Pieces cut out of rubbed sheets, glued one over the other */
function drawCollage(pen: Pen, design: number, colors: readonly [string, string, string], paper: string, pressure: number, angle: number, rand: Rand) {
  const { ctx, look } = pen;
  const { cuts, lines } = COLLAGES[design];
  const seeds = forkPlaces(rand);
  for (const [i, cut] of cuts.entries()) {
    const outline = outlineOf(cut);
    const smooth = cut.smooth ?? Boolean(cut.place);
    const trace = (c: Ctx) => closed(c, outline, smooth);
    pen.at(0.012, 0.018, 1, (shadow) => shadow.form(withAlpha(look.ink, 0.28), trace, 0));
    pen.form(paper, trace, 0.022, lerpColor(paper, look.ink, 0.12));
    pen.form(paper, trace, 0);
    const chalk = { color: colors[cut.color], paper, pressure: pressure * 1.04, rand: seeds(i), bare: Boolean(cut.shape) };
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    if (cut.shape) {
      const [xs, ys] = [outline.map(([x]) => x), outline.map(([, y]) => y)];
      const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      const turn = cut.angle ?? 0;
      // A light layer first, so the paper never looks empty
      pen.flat(lerpColor(paper, colors[cut.color], 0.16), x0, y0, x1 - x0, y1 - y0);
      pen.at((x0 + x1) / 2, (y0 + y1) / 2, (Math.max(x1 - x0, y1 - y0) / 2) * 1.16, (piece) => rub(piece, SURFACES[cut.of] ?? FINDS[cut.of], { ...chalk, angle: angle - turn }), turn);
    } else {
      const [x, y, size, turn] = cut.place ?? [0, 0, 1, 0];
      pen.at(x, y, size, (piece) => rub(piece, FINDS[cut.of], { ...chalk, angle: angle - turn }), turn);
    }
    ctx.restore();
  }
  lines?.(pen, look.ink, paper);
}

/** Thin paper with one torn side, half width and half height given */
function drawSheet(pen: Pen, w: number, h: number, paper: string, torn: number, rand: Rand) {
  const { look } = pen;
  const corners: Dot[] = [[-w, -h], [w, -h], [w, h], [-w, h]];
  const [from, to] = [corners[torn], corners[(torn + 1) % 4]];
  const tear = tornEdge(rand, { from: { x: from[0], y: from[1] }, to: { x: to[0], y: to[1] }, roughness: 0.022, fibreWidth: 0.012 });
  const outline = (rim: readonly { x: number; y: number }[]) => corners.flatMap((corner, i) => (i === torn ? rim.map(({ x, y }): Dot => [x, y]) : i === (torn + 1) % 4 ? [] : [corner]));
  pen.at(0.012, 0.018, 1, (shadow) => shadow.poly(withAlpha(look.ink, look.night ? 0.5 : 0.24), outline(tear.fibre), 0));
  pen.poly(lerpColor(paper, look.pale, 0.7), outline(tear.fibre), 0.004);
  pen.poly(paper, outline(tear.edge), 0);
}

function drawTape(pen: Pen, x: number, y: number, turn: number, color: string) {
  pen.at(x, y, 1, (tape) => {
    const teeth = [-0.026, -0.013, 0, 0.013, 0.026];
    tape.poly(withAlpha(color, 0.62), [...teeth.map((ty, i): Dot => [-0.07 - (i % 2) * 0.007, ty]), ...[...teeth].reverse().map((ty, i): Dot => [0.07 + (i % 2) * 0.007, ty])], 0);
    tape.line(withAlpha(pen.look.pale, 0.5), 0.004, [-0.06, -0.014], [0.05, -0.016]);
  }, turn);
}

/** Things on the table, inside a circle of radius one */
function drawTool(pen: Pen, kind: number, color: string, other: string) {
  const { look } = pen;
  const wood = lerpColor(look.pale, near(look, 35, 0.62), 0.6);
  if (kind === 0) {
    // Pencil
    pen.box(color, -0.72, -0.13, 1.24, 0.26, 0.02);
    pen.flat(light(look, color, 0.4), -0.72, -0.13, 1.24, 0.075);
    pen.flat(deep(look, color, 0.3), -0.72, 0.055, 1.24, 0.075);
    pen.poly(wood, [[0.52, -0.13], [0.86, -0.035], [0.86, 0.035], [0.52, 0.13], [0.56, 0.05], [0.5, 0], [0.56, -0.05]]);
    pen.poly(other, [[0.84, -0.045], [1.0, 0], [0.84, 0.045]]);
    pen.box(lerpColor(look.pale, look.ink, 0.35), -0.86, -0.13, 0.15, 0.26);
    pen.box(near(look, 5, 0.7), -1, -0.12, 0.15, 0.24, 0.06);
  } else if (kind === 1) {
    // Wax crayon in its paper
    pen.box(color, -0.8, -0.16, 1.4, 0.32, 0.03);
    pen.poly(color, [[0.6, -0.12], [0.88, -0.06], [0.92, 0], [0.88, 0.06], [0.6, 0.12]]);
    pen.box(light(look, color, 0.42), -0.62, -0.165, 1.04, 0.33, 0);
    for (const x of [-0.56, 0.3]) pen.flat(deep(look, color, 0.35), x, -0.165, 0.055, 0.33);
    pen.curve(deep(look, color, 0.2), 0.03, Array.from({ length: 7 }, (_, i): Dot => [-0.42 + i * 0.1, i % 2 ? 0.05 : -0.05]));
    pen.flat(withAlpha(look.pale, 0.45), -0.78, -0.1, 1.36, 0.05);
  } else if (kind === 2) {
    // A leaf that has not been rubbed yet
    pen.poly(color, MAPLE_LEAF);
    pen.line(deep(look, color, 0.45), 0.05, [0, -0.8], [0, 0.4], [0.08, 0.96]);
    for (const side of [-1, 1]) {
      pen.line(deep(look, color, 0.45), 0.035, [0, 0.3], [side * 0.8, -0.42]);
      pen.line(deep(look, color, 0.45), 0.03, [0, 0.3], [side * 0.54, 0.12]);
    }
  } else if (kind === 3) {
    // Scissors
    const steel = lerpColor(look.pale, look.ink, 0.22);
    for (const side of [-1, 1]) {
      pen.at(0, 0.05, 1, (half) => {
        half.poly(side < 0 ? deep(look, steel, 0.14) : steel, [[-0.07, 0.1], [0.07, 0.1], [0.05, -0.5], [0, -1.02], [-0.06, -0.4]]);
        half.stroke(deep(look, color, 0.6), 0.2, (c) => c.ellipse(side * -0.12, 0.52, 0.16, 0.26, 0, 0, TAU));
        half.stroke(color, 0.13, (c) => c.ellipse(side * -0.12, 0.52, 0.16, 0.26, 0, 0, TAU));
      }, side * 0.24);
    }
    pen.ball(look.ink, 0, 0.05, 0.05, 0.05, 0, 0);
  } else if (kind === 4) {
    // A roll of tape
    pen.ball(light(look, color, 0.3), 0, 0, 0.72);
    pen.arc(deep(look, color, 0.2), 0.03, 0, 0, 0.62, 0, TAU);
    pen.ball(wood, 0, 0, 0.46);
    pen.disc(deep(look, wood, 0.72), 0, 0, 0.38);
    pen.poly(light(look, color, 0.4), [[0.2, -0.7], [0.98, -0.76], [0.94, -0.62], [0.99, -0.5], [0.52, -0.5]], 0.02);
  } else {
    // A coin
    pen.ball(color, 0, 0, 0.6);
    pen.arc(light(look, color, 0.5), 0.05, 0, 0, 0.5, 2.4, 5.2);
    pen.arc(deep(look, color, 0.4), 0.05, 0, 0, 0.5, -0.7, 1.9);
    pen.form(deep(look, color, 0.45), (c) => {
      round(c, 0, -0.14, 0.17);
      round(c, -0.17, 0.02, 0.14);
      round(c, 0.17, 0.02, 0.14);
      c.rect(-0.035, 0.05, 0.07, 0.3);
    }, 0);
  }
}

// scheme-mode: semantic — bg for the table, foregrounds for crayons and paper
export const pencilRubbingFinds: PatternGenerator = {
  name: 'pencil-rubbing-finds',
  displayName: 'Pencil Rubbing Finds',
  description:
    'Pencil and crayon rubbings on thin torn paper: leaves, coins, a fork, a key, lace, wood grain, a fish skeleton. Some rubbings are cut out and glued into an elephant, a cat, a dragon and a town. Frottage collage with tape and scissors.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const sheetSize = getParam(options, paramDefs, 'sheetSize');
    const pressure = getParam(options, paramDefs, 'pressure');
    const finds = getParam(options, paramDefs, 'finds');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 1.02, 88);
    const [firstDesign, firstFind, tableRoll, leftRoll, designStep, findStep] = rolls(forkRand(rand), 6);
    const colors = single ? [ink, lerpColor(ink, pale, 0.3), ink] : look.brights;
    const table = night ? toned(look, lerpColor(bg, pick(colors, tableRoll), 0.22), 0.16) : lerpColor(bg, single ? ink : pick(colors, tableRoll), single ? 0.16 : 0.34);
    ctx.fillStyle = table;
    ctx.fillRect(0, 0, width, height);

    const items = tossLayout(rand, {
      width,
      height,
      granularity: Math.min(width, height) / unit,
      gap: 0.012,
      tiers: [{ radius: 0.35, jitter: 0.06, fill: 0.92 }, { radius: 0.175, jitter: 0.16 }, { radius: 0.066, jitter: 0.2, fill: 0.35 + finds * 0.6 }],
    });
    const paper = (roll: number) => {
      const white = lerpColor(pale, bg, night ? 0.04 : 0.12);
      return roll < 0.68 ? white : lerpColor(white, pick(colors, (roll - 0.68) / 0.32), single ? 0.06 : 0.16);
    };
    /** Wax is pressed harder where its colour would drown in the paper */
    const strong = (color: string, sheet: string) => (contrastRatio(color, sheet) < 2.1 ? lerpColor(color, ink, single ? 0.5 : 0.26) : color);
    const crayon = (sheet: string, roll: number) => strong(distinct(sheet, [roll < 0.3 ? lerpColor(ink, sheet, 0.12) : pick(colors, (roll - 0.3) / 0.7), ...colors, ink], 120), sheet);
    const pen = new Pen(ctx, look, 1, 0);
    const lean = leftRoll < 0.3 ? -0.95 : -2.2;
    const [stepDesign, stepFind] = [1 + 4 * Math.round(designStep), pick([5, 7, 11, 13], findStep)];

    // A faint grid on the cutting mat
    const line = lerpColor(table, night ? pale : ink, 0.08);
    const pitch = unit * 0.16;
    for (let i = Math.ceil(-width / 2 / pitch); i * pitch < width / 2; i++) pen.line(line, i % 5 ? 1 : 2, [width / 2 + i * pitch, 0], [width / 2 + i * pitch, height]);
    for (let i = Math.ceil(-height / 2 / pitch); i * pitch < height / 2; i++) pen.line(line, i % 5 ? 1 : 2, [0, height / 2 + i * pitch], [width, height / 2 + i * pitch]);

    for (const { x, y, r, tier, rand: own } of items) {
      const far = r * (tier === 2 ? 1.8 : 1.65 * sheetSize);
      if (x < -far || y < -far || x > width + far || y > height + far) continue;
      const [turn, tone, a, b, c, torn, tapeA, tapeB, kind, extra, shape] = rolls(own, 11);
      const streams = forkPlaces(own);
      // The place in the plane picks the subject, so neighbours differ
      const cell = tier === 0 ? 0.712 : 0.362;
      const serial = Math.round((x - width / 2) / unit / cell) + (tier === 0 ? 2 : 5) * Math.round((y - height / 2) / unit / cell);
      if (tier === 0) {
        const sheet = paper(tone);
        const first = crayon(sheet, 0.3 + a * 0.7);
        const rest = withoutColor(colors, first);
        const chalks = [first, strong(distinct(sheet, [pick(rest, b), ...rest, ink], 100), sheet), strong(distinct(sheet, [pick(rest, c), ink], 100), sheet)] as const;
        pen.at(x, y, (r / 0.35) * sheetSize, (page) => {
          drawSheet(page, 0.44, 0.335, sheet, Math.floor(torn * 4), streams(1));
          page.at(0, 0.006, 0.405, (art) => drawCollage(art, wrap(serial * stepDesign + Math.floor(firstDesign * COLLAGES.length), COLLAGES.length), chalks, lerpColor(sheet, pale, 0.5), pressure, lean + (turn - 0.5) * 0.4, streams(2)));
          drawTape(page, -0.4, -0.3, -0.75 + tapeA * 0.4, pick(colors, tapeA));
          if (tapeB < 0.7) drawTape(page, 0.4, 0.3, -0.75 + tapeB * 0.4, pick(colors, tapeB));
        }, (turn - 0.5) * 0.3, false, 0.004);
      } else if (tier === 1) {
        const sheet = paper(1 - tone);
        const name = FIND_NAMES[wrap(serial * stepFind + Math.floor(firstFind * FIND_NAMES.length), FIND_NAMES.length)];
        const find = FINDS[name];
        const [fw, fh] = find.patch;
        const wide = fw > fh * 1.2;
        const half = 0.185;
        const [w, h] = fw / fh > 0.8 && !wide ? [half * 1.06, half * 1.12] : wide ? [half * 1.26, half * 0.86] : [half * 0.86, half * 1.3];
        const color = crayon(sheet, a);
        const more = extra < finds - 0.15;
        pen.at(x, y, (r / 0.175) * sheetSize, (page) => {
          drawSheet(page, w, h, sheet, Math.floor(torn * 4), streams(1));
          page.clip((path) => path.rect(-w, -h, w * 2, h * 2), () => {
            const size = Math.min((w * 0.84) / fw, (h * 0.84) / fh);
            const chalk = { paper: sheet, pressure, angle: lean + (turn - 0.5) * 0.5 };
            if (more && fw / fh < 0.8) {
              // A second, slimmer find beside the first
              page.at(-w * 0.42, -h * 0.05, size * 0.86, (art) => rub(art, find, { ...chalk, color, rand: streams(2) }), -0.12);
              page.at(w * 0.5, h * 0.12, size * 0.8, (art) => rub(art, FINDS[pick(['fork', 'spoon', 'key', 'feather', 'fern'], shape)], { ...chalk, color: crayon(sheet, b), rand: streams(3) }), 0.14);
            } else {
              page.at(0, 0, size, (art) => rub(art, find, { ...chalk, color, rand: streams(2) }), (shape - 0.5) * 0.3);
              if (more) page.at(w * 0.72, h * 0.74, half * 0.27, (art) => rub(art, FINDS[pick(['birdCoin', 'button', 'treeCoin', 'shipCoin'], shape)], { ...chalk, color: crayon(sheet, b), rand: streams(3) }));
            }
          });
          drawTape(page, (tapeA < 0.5 ? -1 : 1) * w * 0.86, -h * 0.92, (tapeA < 0.5 ? -1 : 1) * 0.7, pick(colors, tapeB));
        }, (turn - 0.5) * 0.7, false, 0.004);
      } else if (r > 5) {
        const color = distinct(table, [pick(colors, a), ...colors, pale], 90);
        const tool = Math.floor(kind * 6);
        const size = r * (tool < 2 ? 1.75 : 1.3);
        pen.at(x + r * 0.09, y + r * 0.13, size, (shadow) => drawTool(new Pen(ctx, look, size, 0, lerpColor(table, ink, night ? 0.6 : 0.24)), tool, color, color), turn * TAU, false, 0);
        pen.at(x, y, size, (thing) => drawTool(thing, tool, color, distinct(table, [pick(colors, b), ink], 60)), turn * TAU, false, 0.05);
      }
    }
  },
};
