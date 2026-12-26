import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ringSize', label: 'Ring Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'penLines', label: 'Pen Lines', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'desk', label: 'Desk', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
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
}
const heartPath = (r: number) => (c: Ctx) => {
  c.moveTo(0, r);
  c.bezierCurveTo(-r * 1.9, -r * 0.2, -r * 0.9, -r * 1.5, 0, -r * 0.45);
  c.bezierCurveTo(r * 0.9, -r * 1.5, r * 1.9, -r * 0.2, 0, r);
};
/** Points to the right, starts at the origin */
const leafPath = (long: number, wide: number) => (c: Ctx) => {
  c.moveTo(0, 0);
  c.quadraticCurveTo(long * 0.4, -wide, long, 0);
  c.quadraticCurveTo(long * 0.4, wide, 0, 0);
};

// ── Coffee. A wet edge dries darker than the middle. ─────────

interface Brew {
  /** Washes from thin to strong, then the dried edge */
  thin: string;
  mid: string;
  strong: string;
  edge: string;
}

/** An uneven closed line around the origin */
const wobbly = (r: number, seed: number, rough: number, squash = 1): Dot[] =>
  Array.from({ length: 22 }, (_, i) => {
    const a = (i / 22) * TAU;
    const by = 1 + (Math.sin(a * 2 + seed * 9) * 0.5 + Math.sin(a * 5 + seed * 23) * 0.32 + Math.sin(a * 9 + seed * 41) * 0.18) * rough;
    return [Math.cos(a) * r * by, Math.sin(a) * r * by * squash];
  });

/** The mark of a cup, thicker on one side, with a gap or a second try */
function ring(pen: Pen, brew: Brew, r: number, seed: number, second = true) {
  const { ctx } = pen;
  const heavy = seed * TAU;
  if (second) pen.stroke(withAlpha(brew.mid, 0.4), 0.05, (c) => traceSmooth(c, wobbly(r * 1.03, seed + 0.3, 0.02).map(([x, y]) => [x + Math.cos(heavy) * 0.09, y + Math.sin(heavy) * 0.09])));
  const band = (inner: number, outer: number) => {
    ctx.beginPath();
    traceSmooth(ctx, wobbly(r, seed, 0.018).map(([x, y], i) => {
      const k = 1 + (outer * (0.72 + 0.5 * Math.cos((i / 22) * TAU - heavy))) / r;
      return [x * k, y * k];
    }));
    traceSmooth(ctx, wobbly(r, seed + 0.1, 0.022).map(([x, y], i) => {
      const k = 1 - (inner * (0.72 + 0.5 * Math.cos((i / 22) * TAU - heavy))) / r;
      return [x * k, y * k];
    }));
    ctx.fill('evenodd');
  };
  ctx.fillStyle = brew.edge;
  band(0.105, 0.105);
  ctx.fillStyle = brew.mid;
  band(0.07, 0.066);
  ctx.fillStyle = brew.strong;
  band(0.02, 0.034);
}

/** A flat puddle in steps, with a dark rim */
function puddle(pen: Pen, brew: Brew, points: readonly Dot[], heart?: readonly Dot[]) {
  pen.form(brew.thin, (c) => traceSmooth(c, points), 0.065, brew.edge);
  if (heart) pen.form(brew.mid, (c) => traceSmooth(c, heart), 0);
}

/** A splash with arms that end in drops */
function splash(pen: Pen, brew: Brew, r: number, seed: number, arms: readonly (readonly [number, number])[]) {
  const all: Dot[] = [];
  arms.forEach(([a, long], i) => {
    const next = arms[(i + 1) % arms.length][0] + (i === arms.length - 1 ? TAU : 0);
    all.push(polar(r * 0.9, a - 0.2), polar(long * 0.72, a - 0.075), polar(long, a - 0.09), polar(long * 1.07, a), polar(long, a + 0.09), polar(long * 0.72, a + 0.075), polar(r * 0.9, a + 0.2), polar(r * 0.8, (a + next) / 2));
  });
  puddle(pen, brew, all, wobbly(r * 0.62, seed, 0.1));
  arms.forEach(([a, long], i) => {
    if (i % 2 === 0) pen.ball(brew.mid, ...polar(long * 1.32, a + 0.06), 0.045, 0.045, 0, 0.03);
  });
}

const drops = (pen: Pen, brew: Brew, seed: number, near2: number, count = 6) => {
  for (let i = 0; i < count; i++) {
    const [x, y] = polar(near2 + wrap(i * 0.618 + seed, 1) * 0.3, (i / count) * TAU + seed * 5);
    const r = 0.03 + wrap(i * 0.737 + seed, 1) * 0.04;
    pen.form(brew.mid, (c) => c.arc(x, y, r, 0, TAU), 0.025, brew.edge);
  }
};

// ── What the pen saw in it ─────────

interface Quill {
  /** A line with a dry repeat beside it */
  line: (points: readonly Dot[], width?: number) => void;
  loop: (x: number, y: number, rx: number, ry?: number, turn?: number) => void;
  dot: (x: number, y: number, r?: number, ry?: number) => void;
  /** Eyes that look somewhere */
  eyes: (x: number, y: number, gap: number, r?: number) => void;
  smile: (x: number, y: number, r: number) => void;
}

function quillOf(pen: Pen, ink: string, white: string, loose: number, seed: number): Quill {
  const shift = 0.006 + loose * 0.022;
  const stroke = (points: readonly Dot[], width: number, closed: boolean) => {
    pen.curve(ink, width, points, closed);
    // The hand goes over it once more and misses a little
    if (loose > 0.3) pen.curve(ink, width * 0.45, points.map(([x, y], i) => [x + Math.sin(i * 2.4 + seed * 9) * shift * 2, y + Math.cos(i * 3.1 + seed * 7) * shift * 2]), closed);
  };
  const quill: Quill = {
    line: (points, width = 0.052) => stroke(points, width * (0.7 + loose * 0.45), false),
    loop: (x, y, rx, ry = rx, turn = 0) => stroke(Array.from({ length: 10 }, (_, i) => {
      const [px, py] = [Math.cos((i / 10) * TAU) * rx, Math.sin((i / 10) * TAU) * ry];
      return [x + px * Math.cos(turn) - py * Math.sin(turn), y + px * Math.sin(turn) + py * Math.cos(turn)];
    }), 0.05 * (0.7 + loose * 0.45), true),
    dot: (x, y, r = 0.05, ry = r) => pen.disc(ink, x, y, r, ry),
    eyes: (x, y, gap, r = 0.1) => {
      for (const s of [-1, 1]) {
        pen.form(white, (c) => c.arc(x + s * gap, y, r, 0, TAU), 0.04, ink);
        pen.disc(ink, x + s * gap + r * 0.25, y + r * 0.15, r * 0.5);
      }
    },
    smile: (x, y, r) => pen.arc(ink, 0.05, x, y, r, 0.2, Math.PI - 0.2),
  };
  return quill;
}

type Scene = (pen: Pen, brew: Brew, q: Quill, r: number, seed: number, accent: string) => void;

/** All of them fill about 1.1 around the origin. The stain comes first. */
const SCENES: readonly Scene[] = [
  (pen, brew, q, r, seed) => { // A ring is a lion
    ring(pen, brew, r * 0.68, seed);
    for (let i = 0; i < 19; i++) {
      const a = (i / 19) * TAU;
      q.line([polar(r * 0.82, a), polar(r * 0.98, a + 0.1), polar(r * (1.12 + (i % 2) * 0.08), a + 0.04)]);
    }
    q.eyes(0, -0.14, 0.2, 0.1);
    pen.poly(brew.edge, [[-0.12, 0.08], [0.12, 0.08], [0, 0.2]], 0);
    q.line([[-0.2, 0.3], [-0.08, 0.34], [0, 0.2], [0.08, 0.34], [0.2, 0.3]]);
    for (const s of [-1, 1]) for (const y of [0.14, 0.22]) q.line([[s * 0.2, y], [s * 0.44, y + (y - 0.18) * 0.8]], 0.03);
  },
  (pen, brew, q, r, seed) => { // A splash is a dancer
    splash(pen, brew, 0.34 * r, seed, [[0.35, 0.72 * r], [1.25, 0.6 * r], [2.1, 0.68 * r], [2.9, 0.76 * r], [4.0, 0.5 * r], [5.4, 0.52 * r]]);
    q.loop(0.02, -0.72, 0.16, 0.18);
    q.dot(-0.03, -0.73, 0.022);
    q.dot(0.08, -0.73, 0.022);
    q.smile(0.03, -0.69, 0.06);
    q.loop(0.02, -0.96, 0.08);
    q.line([[0.02, -0.54], [0, -0.3]]);
    q.line([[0, -0.46], [0.34, -0.62], [0.52, -0.96]]);
    q.line([[0, -0.46], [-0.36, -0.44], [-0.62, -0.66]]);
    q.line([[0.04, 0.3], [0.1, 0.66], [0.06, 1.06], [0.2, 1.1]]);
    q.line([[-0.1, 0.28], [-0.36, 0.56], [-0.1, 0.72]]);
  },
  (pen, brew, q, r, seed, accent) => { // A run is a giraffe
    puddle(pen, brew, [[0.16, -0.72], [0.28, -0.6], [0.24, -0.2], [0.26, 0.16], [0.36, 0.4], [0.2, 0.62], [-0.3, 0.66], [-0.6, 0.48], [-0.5, 0.26], [-0.1, 0.2], [0.06, -0.1], [0.05, -0.56]].map(([x, y]): Dot => [x * r, y * r]), [[-0.4, 0.44], [0, 0.34], [0.2, 0.46], [-0.1, 0.56]]);
    q.line([[0.1, -0.7], [0.3, -0.84], [0.62, -0.74], [0.64, -0.6], [0.3, -0.56]]);
    q.dot(0.32, -0.72, 0.035);
    for (const x of [0.16, 0.28]) {
      q.line([[x, -0.8], [x - 0.02, -0.98]]);
      q.dot(x - 0.02, -1, 0.045);
    }
    q.line([[0.12, -0.76], [-0.1, -0.84]]);
    for (const x of [-0.44, -0.24, 0.1, 0.26]) q.line([[x, 0.58], [x - 0.02, 0.84], [x + 0.01, 1.08]]);
    q.line([[-0.56, 0.42], [-0.76, 0.6], [-0.72, 0.8]]);
    for (const [x, y] of [[0.14, -0.4], [0.18, -0.12], [0.16, 0.14], [-0.02, 0.4], [-0.3, 0.44], [0.2, 0.42]]) q.loop(x, y, 0.055, 0.07);
    // It eats the only leaf
    pen.at(0.66, -0.66, 1, (p) => p.form(accent, leafPath(0.3, 0.13), 0.025), -0.4);
  },
  (pen, brew, q, r, seed, accent) => { // Two rings are a bicycle
    for (const s of [-1, 1]) pen.at(s * 0.6, 0.4, 1, (p) => ring(p, brew, r * 0.42, seed + s * 0.2, false));
    q.line([[-0.6, 0.4], [-0.2, -0.16], [0.4, -0.18], [0, 0.42], [-0.6, 0.4]].map(([x, y]): Dot => [x, y]));
    q.line([[0, 0.42], [-0.24, -0.3]]);
    q.line([[0.6, 0.4], [0.38, -0.32], [0.56, -0.44]]);
    q.line([[-0.38, -0.32], [-0.1, -0.31]], 0.09);
    for (const s of [-1, 1]) for (let i = 0; i < 4; i++) q.line([[s * 0.6 + Math.cos(i * 0.785) * 0.34 * r, 0.4 + Math.sin(i * 0.785) * 0.34 * r], [s * 0.6 - Math.cos(i * 0.785) * 0.34 * r, 0.4 - Math.sin(i * 0.785) * 0.34 * r]], 0.02);
    // The rider is a small drop
    pen.form(brew.thin, (c) => traceSmooth(c, wobbly(0.17, seed, 0.06).map(([x, y]) => [x + 0.02, y - 0.82])), 0.05, brew.edge);
    q.dot(-0.02, -0.84, 0.022);
    q.dot(0.09, -0.84, 0.022);
    q.smile(0.04, -0.8, 0.06);
    q.line([[0, -0.64], [-0.22, -0.34]]);
    q.line([[-0.02, -0.56], [0.3, -0.5], [0.52, -0.44]]);
    q.line([[-0.22, -0.34], [0.1, 0], [0.04, 0.42]]);
    q.line([[-0.14, -0.74], [-0.4, -0.76], [-0.56, -0.66]]);
    pen.poly(accent, [[-0.12, -0.7], [-0.44, -0.86], [-0.42, -0.62]], 0.03);
  },
  (pen, brew, q, r, seed) => { // A snail
    pen.at(-0.12, -0.1, 1, (p) => ring(p, brew, r * 0.6, seed));
    q.line(Array.from({ length: 22 }, (_, i): Dot => [-0.12 + Math.cos(i * 0.6) * (0.44 - i * 0.019) * r, -0.1 + Math.sin(i * 0.6) * (0.44 - i * 0.019) * r]));
    q.line([[-0.86, 0.66], [-0.3, 0.6], [0.4, 0.62], [0.56, 0.3], [0.7, 0.02], [0.92, 0.08], [0.9, 0.36], [0.76, 0.68], [0.3, 0.76], [-0.86, 0.66]]);
    for (const [x, t] of [[0.76, 0.66], [0.9, 1.04]]) {
      q.line([[x, 0.02], [t, -0.32]]);
      q.dot(t, -0.36, 0.055);
    }
    q.smile(0.8, 0.2, 0.08);
  },
  (pen, brew, q, r, seed) => { // An octopus
    puddle(pen, brew, wobbly(0.52 * r, seed, 0.05).map(([x, y]) => [x, y - 0.32]), wobbly(0.26 * r, seed, 0.1).map(([x, y]) => [x - 0.1, y - 0.42]));
    drops(pen, brew, seed, 0.86, 5);
    for (let i = 0; i < 6; i++) {
      const s = i - 2.5;
      q.line([[s * 0.13, 0.12], [s * 0.26, 0.42], [s * 0.3 + (i % 2 ? 0.1 : -0.1), 0.74], [s * 0.36, 0.96], [s * 0.36 + (i % 2 ? 0.14 : -0.14), 0.88]]);
    }
    q.eyes(0, -0.26, 0.19, 0.12);
    q.smile(0, -0.08, 0.12);
  },
  (pen, brew, q, r, seed, accent) => { // A cat curled up in a ring
    ring(pen, brew, r * 0.74, seed);
    q.line([[-0.5, 0.1], [-0.44, -0.3], [0, -0.5], [0.44, -0.3], [0.52, 0.14], [0.2, 0.44], [-0.26, 0.42]]);
    q.line([[0.5, 0.2], [0.3, 0.56], [-0.2, 0.58], [-0.42, 0.36]]);
    q.line([[-0.56, 0.12], [-0.58, -0.2], [-0.42, -0.1], [-0.22, -0.1], [-0.08, -0.22], [-0.06, 0.12], [-0.2, 0.36], [-0.44, 0.34], [-0.56, 0.12]]);
    for (const x of [-0.42, -0.2]) q.line([[x - 0.06, 0.1], [x, 0.14], [x + 0.06, 0.1]], 0.036);
    pen.poly(accent, [[-0.36, 0.2], [-0.26, 0.2], [-0.31, 0.26]], 0.02);
    for (const x of [0.1, 0.24, 0.36]) q.line([[x, -0.4], [x + 0.04, -0.22]], 0.036);
  },
  (pen, brew, q, r, seed) => { // A splash is a bird in flight
    splash(pen, brew, 0.32 * r, seed, [[0.1, 0.5 * r], [0.9, 0.46 * r], [2.2, 0.5 * r], [3.3, 0.94 * r], [4.3, 0.96 * r], [5.3, 0.9 * r]]);
    q.line([[0.4, -0.16], [0.66, -0.3], [0.86, -0.12], [0.76, 0.1], [0.44, 0.14]]);
    q.line([[0.86, -0.16], [1.12, -0.08], [0.84, 0]]);
    q.dot(0.7, -0.12, 0.04);
    for (const [a, b] of [[4.2, 0.86], [4.4, 0.7], [5.2, 0.8], [5.45, 0.66]]) q.line([polar(0.36, a), polar(b, a + 0.12)], 0.036);
    for (const x of [0, 0.16]) q.line([[x, 0.34], [x - 0.14, 0.68], [x - 0.02, 0.72]]);
    q.line([[-0.14, 0.68], [-0.26, 0.7]]);
  },
  (pen, brew, q, r, seed) => { // This one only wants to be a stain
    puddle(pen, brew, wobbly(0.6 * r, seed, 0.09, 0.8), wobbly(0.36 * r, seed + 0.2, 0.1, 0.76));
    drops(pen, brew, seed, 0.76, 7);
    for (const s of [-1, 1]) q.line([[s * 0.3, -0.14], [s * 0.18, -0.1], [s * 0.08, -0.12]]);
    q.line([[-0.13, 0.12], [0, 0.08], [0.13, 0.12]]);
    // The pen has to stay outside
    for (const s of [-1, 1]) q.line([[s * 0.62, 0.04], [s * 0.84, -0.1], [s * 0.94, -0.34]]);
    for (const s of [-1, 1]) for (const k of [-0.3, 0, 0.3]) q.line([[s * 0.94, -0.34], [s * 0.94 + k * 0.3, -0.5 + Math.abs(k) * 0.2]], 0.034);
  },
  (pen, brew, q, r, seed, accent) => { // A dry one has been framed
    const wood = accent;
    pen.box(wood, -0.86, -0.72, 1.72, 1.5, 0.05, 0.05);
    pen.box(pen.look.pale, -0.68, -0.54, 1.36, 1.14, 0.02, 0.04);
    pen.at(0, 0.03, 0.62, (p) => ring(p, brew, r * 0.62, seed));
    for (const s of [-1, 1]) q.line([[s * 0.7, -0.72], [0, -1.04]], 0.036);
    q.dot(0, -1.06, 0.055);
    q.dot(-0.1, 0, 0.034);
    q.dot(0.12, 0, 0.034);
    q.smile(0.01, 0.07, 0.11);
  },
  (pen, brew, q, r, seed) => { // A whale spouts
    puddle(pen, brew, [[-0.86, 0.1], [-0.56, -0.24], [0, -0.32], [0.46, -0.12], [0.7, 0.14], [0.5, 0.44], [0, 0.56], [-0.6, 0.48]].map(([x, y]): Dot => [x * r, y * r]), [[-0.6, 0.14], [-0.1, -0.06], [0.3, 0.12], [-0.1, 0.26]]);
    q.line([[0.62, 0.2], [0.84, -0.02], [0.8, -0.3], [0.62, -0.42]]);
    q.line([[0.8, -0.3], [1.04, -0.42], [1.12, -0.24], [0.84, -0.02]]);
    q.line([[-0.84, 0.24], [-0.5, 0.32], [-0.24, 0.22]]);
    q.eyes(-0.42, 0.04, 0.001, 0.09);
    for (const [x, t] of [[-0.3, -0.62], [-0.2, -0.2], [-0.1, 0.24]]) q.line([[-0.2, -0.36], [x, -0.7], [t, -0.9], [t + (t + 0.2) * 0.3, -0.74]]);
    for (const x of [-0.5, -0.2, 0.1]) q.line([[x, 0.44], [x + 0.2, 0.4]], 0.034);
  },
  (pen, brew, q, r, seed, accent) => { // A ring is a clown of an owl
    for (const s of [-1, 1]) pen.at(s * 0.38, -0.26, 1, (p) => ring(p, brew, r * 0.31, seed + s * 0.3, false));
    for (const s of [-1, 1]) q.dot(s * 0.34, -0.24, 0.12);
    q.line([[-0.76, -0.4], [-0.86, -0.94], [-0.4, -0.72], [0, -0.66], [0.4, -0.72], [0.86, -0.94], [0.76, -0.4], [0.8, 0.3], [0.44, 0.84], [0, 0.94], [-0.44, 0.84], [-0.8, 0.3], [-0.76, -0.4]]);
    pen.poly(accent, [[-0.12, -0.06], [0.12, -0.06], [0, 0.18]], 0.035);
    for (let j = 0; j < 3; j++) for (let i = -2 + (j % 2 ? 0.5 : 0); i <= 2; i++) if (Math.abs(i) < 2.2 - j * 0.5) q.line([[i * 0.22 - 0.08, 0.36 + j * 0.15], [i * 0.22, 0.44 + j * 0.15], [i * 0.22 + 0.08, 0.36 + j * 0.15]], 0.036);
    for (const s of [-1, 1]) q.line([[s * 0.32, 0.9], [s * 0.26, 1.06], [s * 0.4, 1.06]]);
  },
  (pen, brew, q, r, seed) => { // A run with legs is a dachshund
    puddle(pen, brew, [[-0.8, -0.06], [-0.5, -0.2], [0.3, -0.18], [0.62, -0.24], [0.74, 0.02], [0.6, 0.24], [0.1, 0.26], [-0.5, 0.28], [-0.82, 0.16]].map(([x, y]): Dot => [x * r, y * r]), [[-0.6, 0.02], [0, -0.04], [0.5, 0.02], [0, 0.12]]);
    q.line([[0.54, -0.2], [0.6, -0.54], [0.84, -0.58], [1.12, -0.38], [1.08, -0.26], [0.8, -0.2], [0.72, -0.02]]);
    q.dot(1.12, -0.36, 0.055);
    q.dot(0.84, -0.42, 0.035);
    q.line([[0.64, -0.54], [0.44, -0.44], [0.46, -0.14], [0.62, -0.16], [0.7, -0.42]]);
    for (const x of [-0.66, -0.46, 0.36, 0.56]) q.line([[x, 0.24], [x, 0.5], [x + 0.13, 0.52]]);
    q.line([[-0.8, 0], [-1, -0.2], [-0.96, -0.46]]);
  },
  (pen, brew, q, r, seed, accent) => { // A flower for the desk
    ring(pen, brew, r * 0.36, seed);
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * TAU;
      q.line([polar(r * 0.46, a - 0.26), polar(r * 0.82, a - 0.22), polar(r * 0.92, a), polar(r * 0.82, a + 0.22), polar(r * 0.46, a + 0.26)]);
    }
    q.dot(-0.1, -0.05, 0.04);
    q.dot(0.12, -0.05, 0.04);
    q.smile(0.01, 0.02, 0.13);
    pen.at(0.72, 0.84, 1, (p) => { // A bee has heard of it
      p.ball(accent, 0, 0, 0.15, 0.11, 0, 0.035);
      for (const x of [-0.05, 0.05]) p.line(p.look.ink, 0.035, [x, -0.09], [x, 0.09]);
    }, -0.4);
    q.loop(0.64, 0.68, 0.06, 0.09, -0.4);
    q.loop(0.76, 0.68, 0.06, 0.09, 0.4);
  },
  (pen, brew, q, r, seed) => { // A hedgehog
    puddle(pen, brew, [[-0.66, 0.36], [-0.74, 0], [-0.44, -0.4], [0.04, -0.5], [0.46, -0.24], [0.58, 0.12], [0.96, 0.3], [0.5, 0.44], [-0.2, 0.46]].map(([x, y]): Dot => [x * r, y * r]), wobbly(0.3, seed, 0.1).map(([x, y]) => [x - 0.2, y]));
    for (let i = 0; i < 17; i++) {
      const a = Math.PI * (0.98 + i * 0.052);
      q.line([[-0.1 + Math.cos(a) * 0.5 * r, 0.08 + Math.sin(a) * 0.44 * r], [-0.1 + Math.cos(a) * (0.86 + (i % 2) * 0.12) * r, 0.08 + Math.sin(a) * (0.76 + (i % 2) * 0.12) * r]]);
    }
    q.dot(0.98 * r, 0.28 * r, 0.07);
    q.dot(0.6, 0.14, 0.045);
    q.line([[0.54, 0.34], [0.68, 0.38], [0.78, 0.32]], 0.04);
    for (const x of [-0.4, -0.2, 0.2, 0.4]) q.line([[x, 0.46], [x + 0.02, 0.62], [x + 0.12, 0.63]]);
  },
  (pen, brew, q, r, seed, accent) => { // A splash is a spider with one shoe
    splash(pen, brew, 0.3 * r, seed, [[0.5, 0.42 * r], [1.57, 0.44 * r], [2.6, 0.42 * r], [3.8, 0.4 * r], [5.4, 0.42 * r]]);
    for (const s of [-1, 1]) for (let k = 0; k < 4; k++) q.line([[s * 0.2, -0.1 + k * 0.1], [s * (0.56 + (k % 3) * 0.06), -0.52 + k * 0.26], [s * (0.86 - (k % 2) * 0.05), -0.1 + k * 0.3]]);
    q.eyes(0, -0.06, 0.12, 0.1);
    q.smile(0, 0.08, 0.1);
    pen.form(accent, (c) => c.roundRect(0.72, 0.74, 0.3, 0.13, 0.06), 0.035);
    q.line([[0, -0.36], [0, -1.1]], 0.03);
  },
  (pen, brew, q, r, seed) => { // Rings in the water: a fish
    pen.at(-0.14, 0, 1, (p) => ring(p, brew, r * 0.6, seed));
    q.line([[0.46, -0.12], [0.76, -0.4], [1.02, -0.5], [0.92, 0], [1.02, 0.5], [0.76, 0.4], [0.46, 0.12]]);
    for (const [x, y] of [[0.1, -0.26], [0.1, 0.02], [0.1, 0.28], [0.3, -0.12], [0.3, 0.16], [-0.1, -0.12], [-0.1, 0.16]]) q.line([[x - 0.08, y - 0.1], [x + 0.04, y], [x - 0.08, y + 0.1]], 0.036);
    q.eyes(-0.46, -0.14, 0.001, 0.1);
    q.line([[-0.76, 0.1], [-0.56, 0.18], [-0.44, 0.12]]);
    q.line([[-0.4, -0.64], [-0.1, -0.94], [0.2, -0.8], [0.22, -0.54]]);
    q.loop(-0.94, -0.36, 0.06);
    q.loop(-1, -0.6, 0.08);
  },
  (pen, brew, q, r, seed, accent) => { // Steam rises from a small dragon
    puddle(pen, brew, [[-0.5, 0.6], [-0.56, 0.2], [-0.3, -0.1], [-0.06, -0.3], [0.1, -0.62], [0.46, -0.66], [0.72, -0.46], [0.56, -0.28], [0.3, -0.24], [0.3, 0.1], [0.42, 0.46], [0.24, 0.66]].map(([x, y]): Dot => [x * r, y * r]), [[-0.36, 0.4], [-0.1, 0.06], [0.14, 0.2], [0.1, 0.5]]);
    for (const [x, y, a] of [[-0.02, -0.5, -2.4], [-0.14, -0.26, -2.5], [-0.34, -0.06, -2.4], [-0.54, 0.16, -2.7]]) q.line([[x - 0.06, y + 0.09], polar(0.2, a, x, y), [x + 0.08, y - 0.07]]);
    q.line([[-0.5, 0.56], [-0.86, 0.66], [-1.02, 0.42], [-0.92, 0.26]]);
    q.line([[0.02, 0.06], [-0.24, -0.34], [-0.66, -0.52], [-0.56, -0.28], [-0.7, -0.14], [-0.46, -0.08], [-0.1, 0.16]]);
    q.dot(0.36, -0.5, 0.045);
    q.line([[0.68, -0.38], [0.5, -0.36]], 0.04);
    for (const x of [-0.24, 0.16]) q.line([[x, 0.62], [x + 0.02, 0.82], [x + 0.2, 0.82]]);
    for (const [y, l] of [[-0.6, 0.2], [-0.46, 0.3], [-0.32, 0.18]]) pen.at(0.8, y, 1, (p) => p.form(accent, leafPath(l + 0.06, 0.08), 0.025), (y + 0.46) * 1.6);
  },
];

// ── The desk around it, from above ─────────

function cupFromAbove(pen: Pen, china: string, stripe: string, brew: Brew) {
  const { look } = pen;
  pen.disc(withAlpha(look.ink, 0.2), 0.08, 0.1, 0.92);
  pen.ball(china, 0, 0, 0.9, 0.9, 0, 0.045);
  pen.stroke(stripe, 0.07, (c) => c.arc(0, 0, 0.76, 0, TAU));
  pen.at(0, 0, 1, (p) => {
    p.stroke(look.ink, 0.2, (c) => c.ellipse(0.62, 0, 0.2, 0.15, 0, -1.9, 1.9));
    p.stroke(china, 0.13, (c) => c.ellipse(0.62, 0, 0.2, 0.15, 0, -1.9, 1.9));
  }, 0.7);
  pen.ball(china, 0, 0, 0.56, 0.56, 0, 0.045);
  pen.ball(brew.edge, 0, 0, 0.46, 0.46, 0, 0.03);
  pen.disc(brew.strong, 0.02, 0.03, 0.4);
  // Milk in it, in the form of a heart
  pen.at(0, 0.02, 1, (p) => {
    p.form(brew.thin, heartPath(0.27), 0);
    p.form(look.pale, heartPath(0.17), 0);
  }, 0.3);
}

function spoon(pen: Pen, metal: string, brew: Brew) {
  pen.limb(metal, [[0.02, 0], [0.5, 0.02], [0.92, -0.01]], [0.035, 0.03, 0.06]);
  pen.ball(metal, -0.16, 0, 0.23, 0.155);
  pen.disc(brew.mid, -0.17, 0.01, 0.15, 0.09);
  pen.arc(pen.look.pale, 0.03, -0.17, 0, 0.15, Math.PI * 1.1, Math.PI * 1.5);
}

function biscuit(pen: Pen, brown: string, brew: Brew) {
  const bitten = (c: Ctx) => {
    c.arc(0, 0, 0.32, 0.3, 5.2);
    c.quadraticCurveTo(0.02, -0.14, 0.14, -0.06);
    c.quadraticCurveTo(0.12, 0.06, 0.3, 0.1);
    c.closePath();
  };
  pen.disc(withAlpha(pen.look.ink, 0.18), 0.03, 0.05, 0.32);
  pen.form(brown, bitten, 0.04);
  for (const [x, y] of [[-0.16, -0.12], [-0.06, 0.14], [-0.2, 0.08], [0.1, 0.18], [0, -0.2], [-0.02, -0.02]]) pen.disc(brew.strong, x, y, 0.045);
}

// scheme-mode: semantic — bg is the paper, foregrounds for sheets and small accents, coffee stays coffee
export const coffeeStainCreatures: PatternGenerator = {
  name: 'coffee-stain-creatures',
  displayName: 'Coffee Stain Creatures',
  description:
    'Somebody put the cup down too often, and a loose pen has done the rest: a ring is a lion, a splash a dancer, a run a giraffe, two rings are a bicycle. One stain only wants to be a stain, and a dry one has been framed.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ringSize = getParam(options, paramDefs, 'ringSize');
    const penLines = getParam(options, paramDefs, 'penLines');
    const desk = getParam(options, paramDefs, 'desk');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.152, 24);
    const [slideX, slideY, firstHue, strideRoll, firstScene] = rolls(forkRand(rand), 5);
    const spotAt = forkPlaces(rand);
    const deskAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.034);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.62, 2.42];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    const colors = single ? [0.42, 0.56, 0.72].map((level) => toned(look, look.brights[0], level)) : look.brights;
    const stride = pick([1, 5, 7, 11], strideRoll);
    const table = night ? toned(look, lerpColor(bg, colors[0], 0.12), 0.17) : lerpColor(lerpColor(bg, pale, 0.3), near(look, 32, 0.7), 0.26);
    const warm = hasWarmth(fgColors) && !single;
    const metal = lerpColor(ink, pale, 0.72);

    // The table top with its grain
    pen.flat(table, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    for (let k = Math.floor((-halfY - offY) / 0.3); k * 0.3 + offY < halfY + 0.3; k++) pen.stroke(lerpColor(table, night ? pale : ink, 0.07), 0.035, (c) => {
      for (let x = -halfX - 0.5; x < halfX + 0.8; x += 0.4) c.lineTo(x, offY + k * 0.3 + Math.sin(x * 0.6 + k * 1.7) * 0.07);
    });

    const from = Math.floor((-halfX - offX) / across) - 1;
    const to = Math.ceil((halfX - offX) / across) + 1;
    const rows: number[] = [];
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + down; row++) rows.push(row);
    const place = (row: number, col: number): Dot => [offX + (col + wrap(row, 2) * 0.5) * across, offY + row * down];

    for (const layer of [0, 1, 2]) for (const row of rows) for (let col = from; col <= to; col++) {
      const [x, y] = place(row, col);
      if (Math.abs(x) > halfX + 2 || Math.abs(y) > halfY + 2) continue;
      const [a, b, turn, seed, kindRoll, dx, dy] = rolls(spotAt(row, col), 7);
      const cell = col + row * 5;
      const [cx, cy] = [x + (dx - 0.5) * 0.2, y + (dy - 0.5) * 0.16];
      const hue = wrap(cell * 2 + row + Math.floor(firstHue * colors.length), colors.length);
      // Sheets in different colours, some of them on top of each other
      const sheet = a < 0.42 ? lerpColor(pale, ink, 0.02 + b * 0.02) : lerpColor(pale, colors[hue], single ? 0.18 : 0.3 + (b - 0.5) * 0.12);
      const roast = warm ? '#5b3522' : lerpColor(near(look, 24, 0.4), ink, single ? 0.1 : 0.04);
      const amber = warm ? '#b87333' : near(look, 34, 0.6);
      const brew: Brew = {
        thin: lerpColor(sheet, amber, 0.6 + b * 0.16),
        mid: lerpColor(sheet, lerpColor(amber, roast, 0.4), 0.82),
        strong: lerpColor(amber, roast, 0.62),
        edge: roast,
      };
      if (layer === 0) {
        pen.at(cx, cy, 1, (p) => {
          const [w, h] = [2.42 + (kindRoll - 0.5) * 0.2, 2.34];
          p.flat(withAlpha(ink, 0.17), -w / 2 + 0.06, -h / 2 + 0.08, w, h, 0.03);
          p.box(sheet, -w / 2, -h / 2, w, h, 0.03, 0.025);
          const rule = lerpColor(sheet, colors[wrap(hue + 1, colors.length)], single ? 0.2 : 0.3);
          if (kindRoll < 0.3) for (let k = 1; k < 9; k++) p.line(rule, 0.022, [-w / 2, -h / 2 + k * 0.26], [w / 2, -h / 2 + k * 0.26]);
          else if (kindRoll < 0.5) for (let k = 1; k < 9; k++) {
            p.line(rule, 0.016, [-w / 2, -h / 2 + k * 0.26], [w / 2, -h / 2 + k * 0.26]);
            p.line(rule, 0.016, [-w / 2 + k * 0.28, -h / 2], [-w / 2 + k * 0.28, h / 2]);
          } else if (kindRoll < 0.66) for (let k = 0; k < 7; k++) p.disc(table, -w / 2 + 0.12, -h / 2 + 0.24 + k * 0.32, 0.05);
        }, (turn - 0.5) * 0.2);
      } else if (layer === 1) {
        const scene = SCENES[wrap(cell * stride + Math.floor(firstScene * SCENES.length), SCENES.length)];
        const accent = distinct(sheet, [toned(look, colors[wrap(hue + 2, colors.length)], 0.52), toned(look, colors[wrap(hue + 1, colors.length)], 0.5), ink], 80);
        pen.at(cx, cy, 0.98, (p) => scene(p, brew, quillOf(p, ink === roast ? ink : lerpColor(ink, near(look, 225, 0.2), 0.3), pale, penLines, seed), ringSize, seed, accent), (turn - 0.5) * 0.24);
      } else {
        // What still lies about, at the corners between four sheets
        const [what, tx, ty, spin, t2] = rolls(deskAt(row, col), 5);
        const [gx, gy] = [x + across * (tx < 0.5 ? 0.27 : 0.73) + (tx - 0.5) * 0.1, y + down * 0.5 + (ty - 0.5) * 0.16];
        const china = distinct(table, [pick([pale, toned(look, colors[wrap(hue + 1, colors.length)], 0.62)], t2), pale, ink], 40);
        if (wrap(cell * 0.618 + what * 0.12, 1) > desk) continue;
        const item = wrap(cell * 3 + Math.floor(what * 2), 6);
        if (item === 0 || item === 3) pen.at(gx, gy, 0.56, (p) => cupFromAbove(p, china, distinct(china, [toned(look, colors[wrap(hue + 3, colors.length)], 0.48), ink], 80), brew), spin * TAU);
        else if (item === 1 || item === 4) pen.at(gx, gy, 0.86, (p) => spoon(p, metal, brew), spin * TAU);
        else if (item === 2) pen.at(gx, gy, 1, (p) => biscuit(p, near(look, 32, 0.62), brew), spin * TAU);
        else pen.at(gx, gy, 1, (p) => {
          // The pen that did it
          const barrel = toned(look, colors[wrap(hue + 2, colors.length)], 0.46);
          p.flat(withAlpha(ink, 0.18), -0.6, 0.03, 1.2, 0.12, 0.05);
          p.box(barrel, -0.6, -0.07, 0.86, 0.14, 0.06);
          p.box(metal, 0.2, -0.065, 0.14, 0.13, 0.01);
          p.poly(ink, [[0.34, -0.06], [0.62, 0], [0.34, 0.06]], 0);
        }, spin * TAU);
        for (let k = 0; k < 6; k++) {
          const [px, py] = polar(0.44 + wrap(k * 0.618 + spin, 1) * 0.36, k * 1.05 + spin * 6, gx, gy);
          pen.form(amber, (c) => c.arc(px, py, 0.024 + (k % 3) * 0.013, 0, TAU), 0.018, roast);
        }
      }
    }
    ctx.restore();
  },
};
