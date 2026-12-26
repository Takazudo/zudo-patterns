import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'clipSize', label: 'Clip Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'linking', label: 'Linking (loose to finished)', min: 0.7, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'desk', label: 'Desk (how much lies on it)', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const fract = (value: number) => value - Math.floor(value);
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

// ── Wire ─────────

interface Wire {
  color: string;
  dark: string;
  shine: string;
  /** Half the length of a clip, half its width, thickness of the wire */
  a: number;
  b: number;
  thick: number;
}

/** A round wire: dark edge, colour and a light along its upper side */
function wire(pen: Pen, { color, dark, shine, thick }: Wire, trace: (ctx: Ctx) => void) {
  pen.stroke(dark, thick + Math.max(0.014, 2 / pen.pixel), trace);
  pen.stroke(color, thick, trace);
  pen.ctx.save();
  pen.ctx.translate(-thick * 0.14, -thick * 0.2);
  pen.stroke(shine, thick * 0.26, trace);
  pen.ctx.restore();
}

/** One clip that lies along x, wound three times */
const clipShape = (a: number, b: number) => (c: Ctx) => {
  c.moveTo(-a * 0.35, b);
  c.lineTo(a - b, b);
  c.arc(a - b, 0, b, Math.PI / 2, -Math.PI / 2, true);
  c.lineTo(-a + b * 0.85, -b);
  c.arc(-a + b * 0.85, -b * 0.18, b * 0.82, -Math.PI / 2, Math.PI / 2, true);
  c.lineTo(a - b * 1.75, b * 0.64);
  c.arc(a - b * 1.75, b * 0.05, b * 0.59, Math.PI / 2, -Math.PI / 2, true);
  c.lineTo(-a * 0.4, -b * 0.54);
};

interface Spot {
  x: number;
  y: number;
  turn: number;
}

/** Places at the same distance along a smooth line */
function along(points: readonly Dot[], closed: boolean, step: number): Spot[] {
  const line = closed ? [points[points.length - 1], ...points, points[0], points[1]] : points;
  const all = sampleLimb(line, [0], 14);
  const dense = closed ? all.slice(14, all.length - 14) : all;
  const lengths = [0];
  for (let i = 1; i < dense.length; i++) lengths.push(lengths[i - 1] + Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]));
  const total = lengths[lengths.length - 1];
  const count = Math.max(closed ? 4 : 1, Math.round(total / step));
  const at = (d: number): Dot => {
    const i = Math.max(1, lengths.findIndex((l) => l >= d - 1e-6));
    const t = (d - lengths[i - 1]) / Math.max(1e-6, lengths[i] - lengths[i - 1]);
    return [mix(dense[i - 1][0], dense[i][0], t), mix(dense[i - 1][1], dense[i][1], t)];
  };
  return Array.from({ length: count }, (_, k) => {
    const [p, q] = [at((k / count) * total), at(((k + 1) / count) * total)];
    return { x: (p[0] + q[0]) / 2, y: (p[1] + q[1]) / 2, turn: Math.atan2(q[1] - p[1], q[0] - p[0]) };
  });
}

/** Clips that hold each other: every one goes over its neighbour on one side and under it on the other */
function chain(pen: Pen, metals: readonly Wire[], spots: readonly Spot[], closed: boolean) {
  const one = (k: number) => {
    const spot = spots[k];
    const metal = metals[k % metals.length];
    pen.at(spot.x, spot.y, 1, (p) => wire(p, metal, clipShape(metal.a, metal.b)), spot.turn);
  };
  const over = (k: number, other: number, end: number) => {
    const { x, y, turn } = spots[k];
    const { a, b } = metals[0];
    const { ctx } = pen;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    ctx.beginPath();
    ctx.rect(end < 0 ? -a * 1.35 : a * 0.35, 0, a, b * 2.4);
    ctx.rotate(-turn);
    ctx.translate(-x, -y);
    ctx.clip();
    one(other);
    ctx.restore();
  };
  spots.forEach((_, k) => {
    one(k);
    if (k > 0) over(k, k - 1, -1);
  });
  if (closed && spots.length > 2) over(spots.length - 1, 0, 1);
}

// ── Animals, standing on y = 0, facing right ─────────

interface Beast {
  /** Filled softly behind the wire */
  body?: readonly Dot[];
  /** Lines of clips: legs, necks, tails */
  lines: readonly (readonly Dot[])[];
  /** Heads and other shapes from a single bent wire */
  bent: readonly { points: readonly Dot[]; open?: boolean }[];
  eyes: readonly Dot[];
}

const oval = (x: number, y: number, rx: number, ry: number, turn = 0, n = 10): Dot[] => Array.from({ length: n }, (_, k): Dot => {
  const a = (k / n) * TAU - Math.PI;
  const [px, py] = [Math.cos(a) * rx, Math.sin(a) * ry];
  return [x + px * Math.cos(turn) - py * Math.sin(turn), y + px * Math.sin(turn) + py * Math.cos(turn)];
});

const BEASTS = {
  giraffe: {
    body: oval(-0.12, -0.55, 0.26, 0.13, -0.12),
    lines: [[[0.06, -0.62], [0.14, -0.86], [0.2, -1.12]], [[-0.32, -0.46], [-0.34, -0.02]], [[-0.2, -0.44], [-0.18, -0.02]], [[0.02, -0.46], [0, -0.02]], [[0.13, -0.5], [0.17, -0.02]], [[-0.38, -0.56], [-0.46, -0.4]]],
    bent: [{ points: [[0.14, -1.2], [0.26, -1.27], [0.46, -1.16], [0.44, -1.09], [0.26, -1.1], [0.16, -1.12]] }, { points: [[0.19, -1.24], [0.16, -1.38]], open: true }, { points: [[0.25, -1.26], [0.25, -1.4]], open: true }],
    eyes: [[0.28, -1.19]],
  },
  crocodile: {
    body: oval(-0.1, -0.2, 0.36, 0.12, 0, 12),
    lines: [[[-0.44, -0.2], [-0.62, -0.13], [-0.82, -0.06]], [[-0.32, -0.12], [-0.4, -0.02]], [[0.12, -0.12], [0.2, -0.02]]],
    bent: [{ points: [[0.24, -0.28], [0.36, -0.38], [0.46, -0.34], [0.84, -0.42], [0.86, -0.35], [0.5, -0.24], [0.3, -0.22]] }, { points: [[0.26, -0.22], [0.5, -0.17], [0.86, -0.17], [0.84, -0.1], [0.4, -0.08], [0.24, -0.14]] }, { points: [[0.5, -0.25], [0.55, -0.2], [0.6, -0.26], [0.65, -0.21], [0.7, -0.29], [0.75, -0.22], [0.8, -0.33]], open: true }],
    eyes: [[0.38, -0.31]],
  },
  snake: {
    lines: [[[-0.62, -0.06], [-0.44, -0.3], [-0.24, -0.08], [-0.02, -0.3], [0.2, -0.09], [0.36, -0.34], [0.42, -0.6]]],
    bent: [{ points: [[0.36, -0.66], [0.42, -0.76], [0.56, -0.74], [0.64, -0.66], [0.54, -0.6], [0.42, -0.6]] }, { points: [[0.64, -0.66], [0.74, -0.63], [0.78, -0.68]], open: true }],
    eyes: [[0.51, -0.69]],
  },
  elephant: {
    body: oval(-0.1, -0.48, 0.33, 0.24, 0, 12),
    lines: [[[-0.32, -0.3], [-0.32, -0.02]], [[-0.18, -0.26], [-0.16, -0.02]], [[0.02, -0.26], [0.02, -0.02]], [[0.15, -0.3], [0.17, -0.02]], [[0.5, -0.5], [0.56, -0.28], [0.7, -0.2], [0.78, -0.34]], [[-0.43, -0.5], [-0.52, -0.32]]],
    bent: [{ points: [[0.2, -0.62], [0.32, -0.79], [0.5, -0.72], [0.54, -0.54], [0.44, -0.42], [0.26, -0.44]] }, { points: [[0.24, -0.76], [0.06, -0.82], [0, -0.6], [0.1, -0.42], [0.24, -0.5]] }, { points: [[0.42, -0.42], [0.54, -0.38], [0.6, -0.46]], open: true }],
    eyes: [[0.41, -0.62]],
  },
  cat: {
    body: oval(-0.06, -0.42, 0.26, 0.15, 0.05),
    lines: [[[-0.24, -0.32], [-0.28, -0.02]], [[-0.14, -0.3], [-0.1, -0.02]], [[0.08, -0.3], [0.04, -0.02]], [[0.16, -0.32], [0.2, -0.02]], [[-0.3, -0.48], [-0.46, -0.66], [-0.4, -0.88], [-0.28, -0.92]]],
    bent: [{ points: [[0.12, -0.6], [0.11, -0.86], [0.22, -0.76], [0.34, -0.76], [0.45, -0.86], [0.45, -0.6], [0.36, -0.5], [0.2, -0.5]] }, { points: [[0.44, -0.6], [0.6, -0.64]], open: true }, { points: [[0.44, -0.57], [0.6, -0.55]], open: true }],
    eyes: [[0.22, -0.64], [0.35, -0.64]],
  },
  dachshund: {
    body: oval(-0.1, -0.29, 0.42, 0.12, 0, 12),
    lines: [[[-0.4, -0.2], [-0.42, -0.02]], [[-0.3, -0.18], [-0.27, -0.02]], [[0.12, -0.18], [0.1, -0.02]], [[0.22, -0.2], [0.25, -0.02]], [[-0.5, -0.34], [-0.64, -0.52]], [[0.26, -0.36], [0.36, -0.54]]],
    bent: [{ points: [[0.3, -0.62], [0.42, -0.72], [0.56, -0.64], [0.76, -0.57], [0.74, -0.49], [0.52, -0.48], [0.36, -0.5]] }, { points: [[0.36, -0.67], [0.26, -0.62], [0.22, -0.4], [0.32, -0.42], [0.39, -0.56]] }],
    eyes: [[0.5, -0.6]],
  },
  heron: {
    body: oval(-0.06, -0.62, 0.25, 0.13, -0.3),
    lines: [[[0.0, -0.5], [0.04, -0.26], [0.0, -0.02]], [[-0.08, -0.48], [-0.24, -0.34], [-0.04, -0.3]], [[0.12, -0.7], [0.26, -0.86], [0.1, -1.02], [0.18, -1.16]], [[-0.26, -0.54], [-0.44, -0.44]]],
    bent: [{ points: [[0.12, -1.2], [0.2, -1.31], [0.32, -1.27], [0.66, -1.17], [0.32, -1.16], [0.2, -1.13]] }, { points: [[0.16, -1.29], [0.02, -1.3], [-0.06, -1.24]], open: true }],
    eyes: [[0.26, -1.22]],
  },
  rabbit: {
    body: oval(-0.08, -0.26, 0.26, 0.22, -0.1),
    lines: [[[-0.2, -0.08], [0.02, -0.03]], [[0.12, -0.2], [0.18, -0.02]], [[0.16, -0.7], [0.08, -1.04]], [[0.26, -0.7], [0.3, -1.06]]],
    bent: [{ points: [[0.08, -0.56], [0.16, -0.7], [0.32, -0.68], [0.42, -0.55], [0.34, -0.44], [0.16, -0.44]] }, { points: [[-0.33, -0.2], [-0.46, -0.26], [-0.44, -0.13], [-0.34, -0.12]] }],
    eyes: [[0.29, -0.58]],
  },
  hedgehog: {
    body: oval(-0.06, -0.24, 0.32, 0.2, 0, 12),
    lines: [[[-0.34, -0.32], [-0.52, -0.42]], [[-0.26, -0.4], [-0.38, -0.58]], [[-0.12, -0.44], [-0.17, -0.65]], [[0.04, -0.44], [0.07, -0.65]], [[0.16, -0.38], [0.28, -0.55]], [[-0.16, -0.08], [-0.16, -0.0]], [[0.08, -0.08], [0.08, -0.0]]],
    bent: [{ points: [[0.2, -0.3], [0.32, -0.32], [0.54, -0.16], [0.5, -0.1], [0.26, -0.08]] }],
    eyes: [[0.36, -0.21]],
  },
  bird: {
    body: oval(-0.04, -0.3, 0.22, 0.14, -0.35),
    lines: [[[-0.2, -0.2], [-0.42, -0.1]], [[-0.02, -0.16], [-0.03, -0.0]], [[0.08, -0.18], [0.09, -0.0]], [[-0.08, -0.38], [-0.24, -0.62], [-0.32, -0.7]]],
    bent: [{ points: [[0.06, -0.48], [0.14, -0.6], [0.28, -0.56], [0.42, -0.48], [0.28, -0.42], [0.12, -0.4]] }],
    eyes: [[0.22, -0.51]],
  },
} satisfies Record<string, Beast>;

/** What a corner of the desk shows */
const SHOWS = ['giraffe', 'crocodile', 'straight', 'elephant', 'snake', 'magnet', 'cat', 'bird', 'heron', 'dachshund', 'rabbit', 'hedgehog'] as const;

// scheme-mode: semantic — bg tints the evening wall, foregrounds for the coated clips and the desk things
export const paperclipChainAnimals: PatternGenerator = {
  name: 'paperclip-chain-animals',
  displayName: 'Paperclip Chain Animals',
  description:
    'In the evening the paper clips on the desk link themselves into animals: a tall giraffe, a crocodile, a far too easy snake and a bird on a pencil, while one clip stays straight and all of them fear the magnet.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const clipSize = getParam(options, paramDefs, 'clipSize');
    const linking = getParam(options, paramDefs, 'linking');
    const desk = getParam(options, paramDefs, 'desk');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.45, 66);
    const [slideX, slideY, firstShow, firstHue, firstBack] = rolls(forkRand(rand), 5);
    const deskAt = forkPlaces(rand);
    const clipAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.01);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const hues = single ? look.brights : look.brights.map((color) => toned(look, color, night ? 0.6 : 0.44));
    const walls = (single ? [look.brights[2], look.brights[1]] : [near(look, 212, 0.55), near(look, 20, 0.6), near(look, 160, 0.55)]).map((color) => (night ? lerpColor(bg, color, 0.16) : lerpColor(lerpColor(bg, pale, 0.3), color, 0.4)));
    const wood = night ? lerpColor(bg, near(look, 28, 0.5), 0.5) : lerpColor(near(look, 28, 0.5), pale, 0.3);
    const glow = lerpColor(near(look, 46, 0.8), pale, 0.45);
    const shade = withAlpha(ink, night ? 0.34 : 0.17);
    const calm = (color: string, wall: string) => lerpColor(color, wall, night ? 0.62 : 0.52);
    const wireOf = (color: string): Wire => {
      const a = 0.105 * clipSize;
      return { color, dark: deep(look, color, 0.7), shine: lerpColor(color, pale, 0.68), a, b: a * 0.42, thick: 0.0215 * clipSize };
    };

    const bay = 1.26;
    const down = 1.56;
    const [offX, offY] = [(slideX - 0.5) * bay, (slideY - 0.5) * 0.3 + 0.62];
    const [i0, i1] = [Math.floor((-halfX - offX) / bay) - 1, Math.ceil((halfX - offX) / bay) + 1];
    const [j0, j1] = [Math.floor((-halfY - offY) / down), Math.ceil((halfY - offY + 1.6) / down)];

    for (let j = j0; j <= j1; j++) {
      const floor = offY + j * down;
      const shift = offX + wrap(j, 2) * bay * 0.5;
      const wall = walls[wrap(j + Math.floor(firstBack * 3), walls.length)];
      pen.flat(wall, -halfX - 0.1, floor - down + 0.14, halfX * 2 + 0.2, down);

      // ── Calm things of the desk ──
      for (let i = i0; i <= i1; i++) {
        const own = deskAt(i, j);
        const there = rolls(own, 5);
        const [tint, what] = rolls(own, 2);
        const x = shift + i * bay;
        const colour = (k: number) => calm(hues[wrap(i + k + j * 2 + Math.floor(tint * 3), hues.length)], wall);
        if (wrap(i + j, 2) === 0 && there[0] < desk * 1.2) {
          // A lamp and its light
          const lamp = colour(1);
          pen.facet(withAlpha(glow, night ? 0.2 : 0.55), [x + 0.05, floor - 1.13], [x + 0.37, floor - 1.05], [x + 0.95, floor], [x - 0.42, floor]);
          pen.limb(lamp, [[x - 0.24, floor], [x - 0.34, floor - 0.62]], [0.024, 0.024], 0);
          pen.limb(lamp, [[x - 0.34, floor - 0.62], [x + 0.1, floor - 1.2]], [0.024, 0.024], 0);
          pen.disc(deep(look, lamp, 0.2), x - 0.34, floor - 0.62, 0.045);
          pen.flat(lamp, x - 0.42, floor - 0.05, 0.36, 0.05, [0.03, 0.03, 0, 0]);
          pen.facet(lamp, [x + 0.12, floor - 1.33], [x + 0.26, floor - 1.29], [x + 0.39, floor - 1.03], [x + 0.03, floor - 1.12]);
          pen.disc(glow, x + 0.2, floor - 1.07, 0.08, 0.035, 0.24);
        } else if (there[1] < desk) {
          // A cup with pencils and a ruler
          for (const [k, [dx, lean, long]] of ([[-0.09, -0.16, 0.66], [0.0, 0.04, 0.82], [0.09, 0.18, 0.7]] as const).entries()) pen.at(x + dx, floor - 0.2, 1, (p) => {
            const tone = colour(k + 2);
            p.flat(tone, -0.032, -long + 0.2, 0.064, long - 0.1);
            p.facet(lerpColor(wood, pale, 0.4), [-0.032, -long + 0.2], [0.032, -long + 0.2], [0, -long + 0.09]);
            p.facet(deep(look, tone, 0.35), [-0.012, -long + 0.13], [0.012, -long + 0.13], [0, -long + 0.09]);
          }, lean);
          pen.flat(colour(0), x - 0.17, floor - 0.36, 0.34, 0.36, [0.02, 0.02, 0.05, 0.05]);
          pen.flat(deep(look, colour(0), 0.14), x - 0.17, floor - 0.28, 0.34, 0.05);
        }
        const mid = x + bay * 0.62;
        if (there[2] < desk * 0.9 && what < 0.5) {
          // Books and a roll of tape
          for (const [k, [w, h, dx]] of ([[0.86, 0.1, 0], [0.74, 0.08, 0.04], [0.8, 0.09, -0.03]] as const).entries()) {
            const y = floor - [0, 0.1, 0.18][k] - h;
            pen.flat(colour(k + 1), mid - w / 2 + dx, y, w, h, 0.012);
            pen.flat(lerpColor(pale, wall, 0.4), mid + w / 2 + dx - 0.05, y + 0.018, 0.05, h - 0.036);
          }
        } else if (there[3] < desk * 0.9) {
          pen.flat(calm(pale, wall), mid - 0.42, floor - 1.12, 0.62, 0.74, 0.01);
          pen.disc(colour(1), mid - 0.11, floor - 1.07, 0.03);
          for (let k = 0; k < 9; k++) pen.flat(lerpColor(wall, colour(2), 0.5), mid - 0.34 + (k % 3) * 0.17, floor - 0.98 + Math.floor(k / 3) * 0.18, 0.13, 0.13, 0.012);
        }
      }

      pen.flat(wood, -halfX - 0.1, floor - 0.015, halfX * 2 + 0.2, 0.18);
      pen.flat(deep(look, wood, 0.2), -halfX - 0.1, floor + 0.12, halfX * 2 + 0.2, 0.06);

      // ── The animals ──
      for (let i = i0; i <= i1; i++) {
        const own = clipAt(i, j);
        const [flip, tint, wander, size] = rolls(own, 4);
        const x = shift + (i + 0.5) * bay + (wander - 0.5) * 0.12;
        const show = SHOWS[wrap(i * 5 + j * 3 + Math.floor(firstShow * SHOWS.length), SHOWS.length)];
        const order = wrap(i * 2 + j * 3 + Math.floor(firstHue * 9 + tint * 2), hues.length);
        // Easy to tell from the wall
        const paints = [...hues.slice(order), ...hues.slice(0, order)].filter((color) => contrastRatio(color, wall) > 1.7);
        const main = paints[0] ?? ink;
        const other = paints[1] ?? lerpColor(main, ink, 0.35);
        const metals = [wireOf(main), wireOf(lerpColor(main, other, 0.0)), wireOf(other)];
        const step = metals[0].a * 1.56;
        const mirror = flip < 0.5;
        const y = floor + 0.05;

        const loose = (p: Pen, px: number, py: number, turn: number, metal: Wire) => p.at(px, py, 1, (q) => wire(q, metal, clipShape(metal.a, metal.b)), turn);
        const beast = (p: Pen, name: keyof typeof BEASTS, colors: readonly Wire[] = metals) => {
          const { body, lines, bent, eyes }: Beast = BEASTS[name];
          const soft = withAlpha(colors[0].color, night ? 0.42 : 0.42);
          if (body) p.blob(soft, body, 0);
          const away = (spots: Spot[], from: number) => {
            // Those that have not found their place yet lie on the desk
            const kept: Spot[] = [];
            for (const [k, spot] of spots.entries()) {
              const roll = fract((from + k) * 0.618 + tint * 5);
              if (roll < linking * 1.06) kept.push(spot);
              else loose(p, spot.x * 1.25 + (roll - 0.7) * 0.4, 0.02 - fract(roll * 7) * 0.05, (roll - 0.8) * 2.5, colors[k % colors.length]);
            }
            return kept;
          };
          lines.forEach((line, n) => chain(p, colors, away(along(line, false, step), n * 7 + 3), false));
          if (body) {
            const spots = away(along(body, true, step), 0);
            chain(p, colors, spots, linking > 0.94);
          }
          for (const { points, open } of bent) {
            if (!open) p.blob(lerpColor(night ? wall : lerpColor(wall, pale, 0.75), colors[0].color, 0.2), points, 0);
            wire(p, colors[0], (c) => traceSmooth(c, points, !open));
          }
          for (const [ex, ey] of eyes) p.disc(night ? pale : ink, ex, ey, 0.024, 0.03);
        };

        pen.disc(shade, x, y + 0.005, 0.5, 0.032);
        if (show === 'straight') {
          // It wants to stay as it is, and two others look at it
          const proud = wireOf(paints[1] ?? ink);
          pen.at(x + 0.02, y, 1, (p) => {
            wire(p, { ...proud, thick: proud.thick * 1.25 }, (c) => {
              c.moveTo(0, 0);
              c.lineTo(0, -1.12);
            });
            p.disc(lerpColor(wall, pale, 0.8), 0, -1.0, 0.085, 0.08);
            p.disc(ink, -0.03, -1.01, 0.014, 0.018);
            p.disc(ink, 0.03, -1.01, 0.014, 0.018);
            p.line(ink, 0.012, [-0.025, -0.965], [0.025, -0.965]);
          });
          for (const s of [-1, 1]) {
            pen.at(x + s * 0.46, y, 1, (p) => {
              chain(p, [metals[0]], along([[0.02, 0], [0.0, -0.36]], false, step), false);
              wire(p, metals[0], (c) => traceSmooth(c, oval(0.03, -0.5, 0.13, 0.11, -0.2, 8)));
              p.blob(lerpColor(wall, pale, night ? 0.2 : 0.7), oval(0.03, -0.5, 0.115, 0.095, -0.2, 8), 0);
              p.disc(night ? pale : ink, 0.05, -0.53, 0.018, 0.022);
              p.disc(night ? pale : ink, 0.11, -0.54, 0.018, 0.022);
              p.disc(night ? pale : ink, 0.09, -0.46, 0.02, 0.024);
              wire(p, metals[0], (c) => traceSmooth(c, [[0.0, -0.3], [0.16, -0.26], [0.28, -0.36]], false));
            }, 0, s > 0);
          }
        } else if (show === 'magnet') {
          pen.at(x - 0.36, y - 0.3, 1, (p) => {
            const red = single ? look.brights[1] : near(look, 4, 0.42);
            p.form(red, (c) => {
              c.arc(0, 0, 0.28, Math.PI / 2, Math.PI * 1.5);
              c.lineTo(0.26, -0.28);
              c.lineTo(0.26, -0.11);
              c.lineTo(0, -0.11);
              c.arc(0, 0, 0.11, Math.PI * 1.5, Math.PI / 2, true);
              c.lineTo(0.26, 0.11);
              c.lineTo(0.26, 0.28);
              c.closePath();
            }, 0.014);
            for (const top of [-0.28, 0.11]) p.box(lerpColor(pale, ink, 0.12), 0.2, top, 0.13, 0.17, 0.01, 0.014);
            p.stroke(withAlpha(pale, 0.5), 0.03, (c) => c.arc(0, 0, 0.22, Math.PI * 0.95, Math.PI * 1.4));
            for (const s of [-1, 1]) p.disc(ink, -0.2 + s * 0.03, -0.02 - s * 0.012, 0.016, 0.022);
            for (const r of [0.13, 0.21, 0.29]) p.arc(distinct(wall, [ink, pale], 60), 0.012, 0.32, 0, r, -0.7, 0.7);
          }, 0, false, 0.014);
          // Two are caught already
          loose(pen, x + 0.05, y - 0.5, -0.3, metals[0]);
          loose(pen, x + 0.07, y - 0.13, 0.25, metals[2]);
          // The rest runs
          for (const [k, [dx, tall]] of ([[0.34, 0.34], [0.54, 0.46], [0.74, 0.3]] as const).entries()) pen.at(x + dx, y, 1, (p) => {
            const metal = metals[k % 2 ? 2 : 0];
            wire(p, metal, (c) => {
              c.moveTo(-0.13, -0.05);
              c.quadraticCurveTo(-0.02, -0.06, 0, -0.16);
              c.lineTo(0.09, -0.02);
            });
            wire(p, metal, (c) => {
              c.moveTo(-0.02, -tall * 0.62);
              c.lineTo(0.15, -tall * 0.78);
            });
            p.at(0.01, -0.12 - tall * 0.5, 1, (q) => wire(q, { ...metal, a: tall * 0.45, b: 0.07 }, clipShape(tall * 0.5, 0.068)), -Math.PI / 2 + 0.22);
            for (const s of [0, 1]) p.disc(night ? pale : ink, 0.05 + s * 0.055, -0.1 - tall * 0.92, 0.014, 0.019);
          });
        } else {
          const lift = show === 'bird' ? 0.26 : 0;
          if (show === 'bird') {
            // A pencil on two rubbers
            for (const s of [-1, 1]) {
              pen.box(lerpColor(hues[wrap(order + 1, hues.length)], pale, 0.3), x + s * 0.36 - 0.11, y - 0.17, 0.22, 0.17, 0.025);
              pen.flat(lerpColor(pale, wall, 0.2), x + s * 0.36 - 0.05, y - 0.165, 0.1, 0.16);
            }
            const pencil = near(look, 46, 0.72);
            pen.box(pencil, x - 0.52, y - 0.255, 0.9, 0.085);
            pen.flat(lerpColor(pencil, ink, 0.18), x - 0.51, y - 0.2, 0.88, 0.028);
            pen.poly(lerpColor(pale, wood, 0.3), [[x + 0.38, y - 0.255], [x + 0.56, y - 0.212], [x + 0.38, y - 0.17]]);
            pen.facet(ink, [x + 0.5, y - 0.227], [x + 0.56, y - 0.212], [x + 0.5, y - 0.197]);
            pen.box(near(look, 4, 0.55), x - 0.62, y - 0.255, 0.1, 0.085, 0.02);
          }
          const scale = (show === 'giraffe' || show === 'heron' || show === 'snake' ? 0.98 : show === 'crocodile' ? 0.82 : show === 'elephant' || show === 'dachshund' ? 1 : 1.12) * (0.97 + size * 0.06);
          pen.at(x - (mirror ? -0.06 : 0.06), y - lift, scale, (p) => beast(p, show), 0, mirror);
        }
      }
    }
    ctx.restore();
  },
};
