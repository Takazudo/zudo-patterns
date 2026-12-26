import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pocketSize', label: 'Pocket Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'fabric', label: 'Fabric (smooth to coarse weave)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'lodgers', label: 'Lodgers', min: 0.25, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Area = readonly [number, number, number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/** Deals a list out over rows and columns in a random order, so that nothing stands near its double */
function dealer<T>(list: readonly T[], rand: Rand, perRow: number): (row: number, col: number) => T {
  const order = list.map((item) => ({ item, key: rand() })).sort((a, b) => a.key - b.key);
  return (row, col) => order[wrap(col + row * perRow, order.length)].item;
}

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
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37', '#b5754d'] : tones([0.98, 0.72, 0.6, 0.86, 0.66, 0.8]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02, 0.38, 0.2]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Brightness of a colour between ink (0) and pale (1) */
const levelOf = ({ ink, pale }: Look, color: string) => Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / Math.max(0.05, Math.log(lightness(pale) / lightness(ink)))));

/** Any colour with a brightness between ink (0) and pale (1) */
function toned(look: Look, color: string, level: number): string {
  const { ink, pale } = look;
  if (lightness(pale) / lightness(ink) < 1.05) return color;
  const now = levelOf(look, color);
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
  /** A line with a dark rim on both sides, such as a stick or a rope */
  rod(color: string, width: number, points: readonly Dot[], rim = this.rim) {
    this.curve(deep(this.look, color, 0.72), Math.max(width, 0.7 / this.pixel) + Math.max(rim, 1.2 / this.pixel), points);
    this.curve(color, width, points);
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

// ── Cloth ─────────

/** 0 plain, 1 stripes, 2 dots, 3 zigzags, 4 diamonds, 5 checks, 6 flowers, 7 upright stripes, 8 scales, 9 combs */
function weave(pen: Pen, cloth: number, color: string, other: string, [x0, y0, x1, y1]: Area, size = 0.07) {
  const { ctx, pixel } = pen;
  const s = Math.max(size, 4.5 / pixel);
  if (cloth <= 0 || cloth > 9) return;
  const cells = (w: number, h: number, draw: (x: number, y: number, i: number, j: number) => void) => {
    for (let j = Math.floor(y0 / h); j * h < y1 + h; j++) for (let i = Math.floor(x0 / w); i * w < x1 + w; i++) draw(i * w, j * h, i, j);
  };
  ctx.fillStyle = color;
  ctx.beginPath();
  if (cloth === 1) for (let j = Math.floor(y0 / s); j * s < y1; j++) ctx.rect(x0, j * s, x1 - x0, s * 0.42);
  if (cloth === 7) for (let i = Math.floor(x0 / s); i * s < x1; i++) ctx.rect(i * s, y0, s * 0.42, y1 - y0);
  if (cloth === 2) cells(s, s * 0.8, (x, y, _, j) => {
    const cx = x + (wrap(j, 2) ? s / 2 : 0);
    ctx.moveTo(cx + s * 0.2, y);
    ctx.arc(cx, y, s * 0.2, 0, TAU);
  });
  if (cloth === 3) for (let j = Math.floor(y0 / s); j * s < y1 + s; j++) {
    const [from, to] = [Math.floor(x0 / s), Math.ceil(x1 / s)];
    for (let i = from; i <= to; i++) ctx.lineTo(i * s, j * s + (wrap(i, 2) ? s * 0.45 : 0));
    for (let i = to; i >= from; i--) ctx.lineTo(i * s, j * s + (wrap(i, 2) ? s * 0.45 : 0) + s * 0.36);
    ctx.closePath();
  }
  if (cloth === 4) cells(s, s * 0.75, (x, y, _, j) => {
    const cx = x + (wrap(j, 2) ? s / 2 : 0);
    ctx.moveTo(cx - s * 0.34, y);
    ctx.lineTo(cx, y - s * 0.4);
    ctx.lineTo(cx + s * 0.34, y);
    ctx.lineTo(cx, y + s * 0.4);
    ctx.closePath();
  });
  if (cloth === 5) cells(s * 0.6, s * 0.6, (x, y, i, j) => {
    if (wrap(i + j, 2)) ctx.rect(x, y, s * 0.6, s * 0.6);
  });
  if (cloth === 6) cells(s * 1.3, s, (x, y, _, j) => {
    const cx = x + (wrap(j, 2) ? s * 0.65 : 0);
    for (let k = 0; k < 5; k++) {
      const [px, py] = polar(s * 0.2, (k / 5) * TAU, cx, y);
      ctx.moveTo(px + s * 0.15, py);
      ctx.arc(px, py, s * 0.15, 0, TAU);
    }
  });
  if (cloth === 9) cells(s, s, (x, y) => {
    ctx.moveTo(x, y + s * 0.7);
    ctx.lineTo(x + s * 0.5, y);
    ctx.lineTo(x + s, y + s * 0.7);
    ctx.closePath();
  });
  ctx.fill();
  if (cloth === 8) {
    ctx.strokeStyle = color;
    ctx.lineWidth = s * 0.16;
    ctx.beginPath();
    cells(s, s * 0.5, (x, y, _, j) => {
      const cx = x + (wrap(j, 2) ? s / 2 : 0);
      for (const r of [0.44, 0.18]) {
        ctx.moveTo(cx - s * r, y);
        ctx.arc(cx, y, s * r, Math.PI, 0, true);
      }
    });
    ctx.stroke();
  }
  if (cloth !== 6 && cloth !== 4) return;
  ctx.fillStyle = other;
  ctx.beginPath();
  if (cloth === 6) cells(s * 1.3, s, (x, y, _, j) => {
    const cx = x + (wrap(j, 2) ? s * 0.65 : 0);
    ctx.moveTo(cx + s * 0.11, y);
    ctx.arc(cx, y, s * 0.11, 0, TAU);
  });
  else cells(s, s * 0.75, (x, y, _, j) => {
    const cx = x + (wrap(j, 2) ? s / 2 : 0);
    ctx.moveTo(cx + s * 0.1, y);
    ctx.arc(cx, y, s * 0.1, 0, TAU);
  });
  ctx.fill();
}

// ── Animals ─────────

/** A small round bird that looks to the right, about one unit long */
function smallBird(pen: Pen, color: string, belly: string, beak: string, legs = true) {
  const { look } = pen;
  if (legs) for (const x of [-0.04, 0.1]) pen.line(deep(look, beak, 0.4), 0.035, [x, -0.2], [x + 0.02, 0], [x + 0.1, 0]);
  pen.poly(deep(look, color, 0.25), [[-0.28, -0.36], [-0.68, -0.5], [-0.62, -0.32], [-0.24, -0.22]]);
  const body: Dot[] = [[-0.34, -0.36], [-0.12, -0.56], [0.06, -0.74], [0.26, -0.78], [0.4, -0.62], [0.36, -0.36], [0.18, -0.16], [-0.12, -0.16]];
  pen.poly(beak, [[0.38, -0.68], [0.6, -0.59], [0.38, -0.54]]);
  pen.blob(color, body);
  pen.clip((c) => traceSmooth(c, body), () => pen.disc(belly, 0.24, -0.26, 0.24, 0.22));
  pen.blob(deep(look, color, 0.25), [[-0.3, -0.36], [-0.08, -0.5], [0.1, -0.38], [-0.02, -0.24], [-0.24, -0.26]]);
  pen.disc(distinct(color, [look.ink, look.pale], 90), 0.26, -0.64, 0.04, 0.045);
}

/** One unit long, looks to the right */
function hedgehog(pen: Pen, spines: string, face: string) {
  const { look } = pen;
  for (const x of [-0.2, 0.16]) pen.ball(deep(look, face, 0.2), x, -0.02, 0.07, 0.04);
  pen.blob(face, [[0.1, -0.36], [0.3, -0.28], [0.5, -0.12], [0.5, -0.06], [0.3, -0.02], [0, -0.02]]);
  pen.form(spines, (c) => {
    c.moveTo(0.26, -0.03);
    for (let i = 0; i <= 11; i++) {
      const a = -0.55 - (i / 11) * 2.7;
      const [bx, by] = polar(1, a);
      const [tx, ty] = polar(1.24, a - 0.1);
      c.lineTo(-0.08 + bx * 0.38, -0.1 + by * 0.3);
      c.lineTo(-0.08 + tx * 0.38, -0.1 + ty * 0.3);
    }
    c.lineTo(-0.44, -0.03);
    c.closePath();
  });
  for (let i = 0; i < 9; i++) {
    const [x, y] = [-0.34 + (i % 5) * 0.12 + (i > 4 ? 0.06 : 0), i > 4 ? -0.26 : -0.14];
    pen.line(light(look, spines, 0.45), 0.02, [x, y], [x - 0.05, y - 0.06]);
  }
  pen.disc(look.ink, 0.5, -0.1, 0.035);
  pen.disc(distinct(face, [look.ink, look.pale], 90), 0.32, -0.18, 0.026);
  pen.ball(face, 0.16, -0.27, 0.06);
}

// ── Cloth ─────────

interface Cloth {
  base: string;
  /** Lines of the weave: a lighter and a darker one */
  up: string;
  down: string;
  other: string;
  thread: string;
}

type Weave = 'denim' | 'tweed' | 'cord' | 'plaid' | 'knit' | 'gingham' | 'dots' | 'pinstripe' | 'felt' | 'quilt' | 'linen';

/** Fills the area with a weave. All of it is drawn in a few paths. */
function weaveCloth(pen: Pen, kind: Weave, { base, up, down, other }: Cloth, [x0, y0, x1, y1]: Area) {
  const { ctx } = pen;
  const many = (color: string, width: number, draw: (c: Ctx) => void) => pen.stroke(color, width, draw);
  const seg = (c: Ctx, ax: number, ay: number, bx: number, by: number) => {
    c.moveTo(ax, ay);
    c.lineTo(bx, by);
  };
  const rects = (color: string, list: readonly (readonly [number, number, number, number])[]) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const [x, y, w, h] of list) ctx.rect(x, y, w, h);
    ctx.fill();
  };
  const [w, h] = [x1 - x0, y1 - y0];
  // Threads that would lie closer than two pixels are drawn wider apart
  const loose = pen.pixel < 48 ? 1.8 : 1;
  const steps = (from: number, to: number, step: number) => Array.from({ length: Math.ceil((to - from) / step) + 1 }, (_, i) => from + i * step);
  if (kind === 'denim') {
    many(up, 0.012, (c) => { for (const x of steps(x0 - h, x1, 0.042 * loose)) seg(c, x, y1, x + h, y0); });
    many(down, 0.008, (c) => { for (const y of steps(y0, y1, 0.06)) seg(c, x0, y, x1, y); });
  } else if (kind === 'tweed') {
    const s = 0.075 * loose;
    many(up, 0.018, (c) => { for (const [i, x] of steps(x0, x1, s).entries()) for (const y of steps(y0 - s, y1, 0.042 * loose)) seg(c, x, y + (i % 2 ? s * 0.7 : 0), x + s, y + (i % 2 ? 0 : s * 0.7)); });
    many(other, 0.02, (c) => { for (const [i, x] of steps(x0, x1, 0.19).entries()) for (const y of steps(y0 + (i % 3) * 0.08, y1, 0.27)) seg(c, x, y, x + 0.012, y + 0.01); });
  } else if (kind === 'cord') {
    rects(down, steps(x0, x1, 0.066).map((x) => [x, y0, 0.02, h]));
    rects(up, steps(x0 + 0.032, x1, 0.066).map((x) => [x, y0, 0.014, h]));
  } else if (kind === 'plaid') {
    const s = 0.34;
    rects(withAlpha(other, 0.5), steps(x0, x1, s).map((x) => [x, y0, 0.12, h]));
    rects(withAlpha(other, 0.5), steps(y0, y1, s).map((y) => [x0, y, w, 0.12]));
    rects(withAlpha(down, 0.8), steps(x0 + 0.21, x1, s).map((x) => [x, y0, 0.03, h]));
    rects(withAlpha(down, 0.8), steps(y0 + 0.21, y1, s).map((y) => [x0, y, w, 0.03]));
    rects(withAlpha(up, 0.9), steps(x0 + 0.055, x1, s).map((x) => [x, y0, 0.012, h]));
    rects(withAlpha(up, 0.9), steps(y0 + 0.055, y1, s).map((y) => [x0, y, w, 0.012]));
  } else if (kind === 'knit') {
    const [sx, sy] = [0.082 * loose, 0.066 * loose];
    many(down, 0.012, (c) => { for (const x of steps(x0, x1, sx)) seg(c, x, y0, x, y1); });
    many(up, 0.024, (c) => {
      for (const x of steps(x0, x1, sx)) for (const y of steps(y0, y1, sy)) {
        c.moveTo(x + 0.014, y);
        c.lineTo(x + sx / 2, y + sy * 0.62);
        c.lineTo(x + sx - 0.014, y);
      }
    });
  } else if (kind === 'gingham') {
    const s = 0.12;
    rects(withAlpha(other, 0.5), steps(x0, x1, s * 2).map((x) => [x, y0, s, h]));
    rects(withAlpha(other, 0.5), steps(y0, y1, s * 2).map((y) => [x0, y, w, s]));
  } else if (kind === 'dots') {
    ctx.fillStyle = other;
    ctx.beginPath();
    for (const [i, y] of steps(y0, y1, 0.13).entries()) for (const x of steps(x0 + (i % 2) * 0.075, x1, 0.15)) {
      ctx.moveTo(x + 0.032, y);
      ctx.arc(x, y, 0.032, 0, TAU);
    }
    ctx.fill();
  } else if (kind === 'pinstripe') {
    many(up, 0.014, (c) => { for (const x of steps(x0, x1, 0.1)) seg(c, x, y0, x, y1); });
    many(down, 0.008, (c) => { for (const y of steps(y0, y1, 0.045)) seg(c, x0, y, x1, y); });
  } else if (kind === 'felt') {
    // Embroidered sprigs
    for (const [i, y] of steps(y0 + 0.1, y1, 0.3).entries()) for (const x of steps(x0 + 0.1 + (i % 2) * 0.17, x1, 0.34)) {
      many(up, 0.02, (c) => { for (const d of [-0.05, 0, 0.05]) seg(c, x, y + 0.05, x + d, y - 0.03); });
      for (const d of [-0.055, 0, 0.055]) pen.disc(d ? other : up, x + d, y - 0.045, 0.02);
    }
  } else if (kind === 'quilt') {
    const s = 0.24;
    many(down, 0.02, (c) => {
      for (const x of steps(x0 - h, x1, s)) seg(c, x, y1, x + h, y0);
      for (const x of steps(x0, x1 + h, s)) seg(c, x, y1, x - h, y0);
    });
    many(up, 0.01, (c) => {
      for (const x of steps(x0 - h + 0.024, x1, s)) seg(c, x, y1, x + h, y0);
      for (const x of steps(x0 + 0.024, x1 + h, s)) seg(c, x, y1, x - h, y0);
    });
  } else {
    many(down, 0.012, (c) => { for (const y of steps(y0, y1, 0.05 * loose)) seg(c, x0, y, x1, y); });
    many(up, 0.012, (c) => { for (const x of steps(x0, x1, 0.05 * loose)) seg(c, x, y0, x, y1); });
  }
  void base;
}

/** Stitches along a line */
function stitches(pen: Pen, color: string, points: readonly Dot[], width = 0.017, length = 0.05) {
  pen.stroke(color, width, (c) => {
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1], points[i]];
      const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / (length * (pen.pixel < 48 ? 3 : 1.7))));
      for (let k = 0; k < n; k++) {
        c.moveTo(...between(a, b, (k + 0.2) / n));
        c.lineTo(...between(a, b, (k + 0.8) / n));
      }
    }
  });
}

function button(pen: Pen, color: string, x: number, y: number, r: number, holes = 4) {
  const { look } = pen;
  pen.ball(color, x, y, r);
  pen.stroke(deep(look, color, 0.3), r * 0.18, (c) => c.arc(x, y, r * 0.7, 0, TAU));
  for (let i = 0; i < holes; i++) pen.disc(deep(look, color, 0.75), ...polar(r * 0.27, (i / holes) * TAU + 0.785, x, y), r * 0.13);
}

// ── Lodgers. They look over the edge of a pocket at y = 0 ─────────

interface Home {
  look: Look;
  paints: readonly string[];
  rose: string;
  wood: string;
  gold: string;
  steel: string;
}

interface Lodger {
  draw: (pen: Pen, home: Home, k: number) => void;
  /** What hangs over the edge, in front of the pocket */
  over?: (pen: Pen, home: Home, k: number) => void;
}

interface Beast {
  fur: string;
  face: string;
  ears: 'round' | 'long' | 'cat' | 'small' | 'tufts' | 'leaves';
  snout?: number;
  asleep?: boolean;
  shirt?: string;
  /** Where the head is */
  x?: number;
  y?: number;
  turn?: number;
  arms?: readonly [Dot, Dot];
}

/** A furry one, from the front */
function beast(pen: Pen, home: Home, { fur, face, ears, snout = 0.5, asleep = false, shirt, x = 0, y = -0.36, turn = 0, arms }: Beast) {
  const { look, rose } = home;
  pen.blob(shirt ?? fur, [[x - 0.13, y + 0.1], [x + 0.13, y + 0.1], [0.24, 0.02], [0.24, 0.3], [-0.24, 0.3], [-0.24, 0.02]]);
  if (!shirt) pen.disc(face, 0, 0.04, 0.12, 0.16);
  else for (const dy of [0.02, 0.1]) pen.line(light(look, shirt, 0.5), 0.022, [-0.2, dy], [0.2, dy]);
  if (arms) for (const [i, hand] of arms.entries()) pen.limb(shirt ?? fur, [[(i ? 1 : -1) * 0.18, y + 0.2], [(hand[0] + (i ? 0.3 : -0.3)) / 2, (hand[1] + y + 0.34) / 2], hand], [0.055, 0.048, 0.042]);
  pen.at(x, y, 0.21, (p) => {
    for (const s of [-1, 1]) {
      if (ears === 'round') {
        p.ball(fur, s * 0.86, -0.8, 0.52);
        p.disc(rose, s * 0.86, -0.78, 0.3);
      } else if (ears === 'long') {
        p.limb(fur, [[s * 0.4, -0.7], [s * 0.56, -1.5], [s * (s > 0 ? 1.0 : 0.62), s > 0 ? -1.95 : -2.3]], [0.26, 0.3, 0.12]);
        p.limb(rose, [[s * 0.44, -0.9], [s * 0.55, -1.5]], [0.1, 0.13], 0);
      } else if (ears === 'cat') {
        p.poly(fur, [[s * 0.98, 0], [s * 1.02, -1.3], [s * 0.2, -0.8]]);
        p.facet(rose, [s * 0.86, -0.4], [s * 0.88, -1.0], [s * 0.44, -0.74]);
      } else if (ears === 'leaves') {
        p.limb(fur, [[s * 0.42, -0.6], [s * 0.74, -1.25], [s * 0.96, -1.85]], [0.2, 0.32, 0.04]);
        p.limb(rose, [[s * 0.5, -0.8], [s * 0.76, -1.3]], [0.08, 0.14], 0);
      } else if (ears === 'tufts') {
        p.limb(fur, [[s * 0.6, -0.7], [s * 0.8, -1.2], [s * 0.86, -1.6]], [0.26, 0.2, 0.03]);
      } else p.ball(fur, s * 0.78, -0.66, 0.26);
    }
    if (ears === 'leaves') p.blob(fur, [[0, -0.92], [0.7, -0.7], [0.86, -0.1], [0.62, 0.7], [0, 1.0], [-0.62, 0.7], [-0.86, -0.1], [-0.7, -0.7]]);
    else p.ball(fur, 0, 0, 1.05, 0.94);
    p.disc(face, 0, 0.4, 0.56, 0.5);
    const eye = distinct(fur, [look.ink, look.pale], 90);
    for (const s of [-1, 1]) {
      p.disc(withAlpha(rose, 0.7), s * 0.66, 0.3, 0.18, 0.13);
      if (asleep) p.arc(eye, 0.11, s * 0.44, -0.08, 0.2, 0.25, Math.PI - 0.25);
      else p.disc(eye, s * 0.42, -0.06, 0.115, 0.15);
    }
    p.ball(look.ink, 0, 0.18, 0.17 * (0.6 + snout), 0.13 * (0.6 + snout), 0, 0);
    p.stroke(distinct(face, [look.ink, look.pale], 90), 0.075, (c) => {
      c.arc(-0.15, 0.4, 0.15, 0.1, Math.PI - 0.2);
      c.moveTo(0.3, 0.4);
      c.arc(0.15, 0.4, 0.15, 0.1, Math.PI - 0.2);
    });
  }, turn, false, 0.11);
}

const paws = (color: (home: Home, k: number) => string, spots: readonly number[] = [-0.2, 0.2]) => (pen: Pen, home: Home, k: number) => {
  for (const x of spots) {
    pen.ball(color(home, k), x, 0.015, 0.065, 0.055);
    for (const d of [-0.022, 0.022]) pen.line(deep(home.look, color(home, k), 0.4), 0.011, [x + d, 0.03], [x + d, 0.055]);
  }
};

const greyFur = ({ look }: Home) => lerpColor(look.ink, look.pale, 0.6);
const brownFur = ({ look, wood }: Home) => light(look, wood, 0.16);
const foxFur = ({ look }: Home) => near(look, 20, 0.56);
const paleFur = ({ look }: Home) => light(look, near(look, 36, 0.76), 0.55);

const LODGERS: readonly Lodger[] = [
  { // A mouse who knits
    draw: (pen, home, k) => {
      const wool = home.paints[(k + 1) % home.paints.length];
      beast(pen, home, { fur: greyFur(home), face: light(home.look, greyFur(home), 0.6), ears: 'round', shirt: home.paints[k % home.paints.length], y: -0.38, arms: [[-0.1, -0.1], [0.1, -0.1]] });
      pen.box(wool, -0.11, -0.1, 0.22, 0.24, 0.02);
      for (let i = 0; i < 4; i++) pen.line(light(home.look, wool, 0.5), 0.016, [-0.09, -0.06 + i * 0.05], [0.09, -0.06 + i * 0.05]);
      for (const s of [-1, 1]) {
        pen.rod(home.gold, 0.02, [[s * 0.02, -0.08], [s * -0.24, -0.26]]);
        pen.ball(home.rose, s * -0.24, -0.26, 0.025);
      }
    },
  },
  { // A mole with a book
    draw: (pen, home, k) => {
      const { look, paints } = home;
      beast(pen, home, { fur: lerpColor(look.ink, look.pale, 0.24), face: light(look, home.rose, 0.3), ears: 'small', snout: 0.9, asleep: true, y: -0.4 });
      for (const s of [-1, 1]) pen.stroke(home.gold, 0.02, (c) => c.arc(s * 0.088, -0.41, 0.062, 0, TAU));
      const cover = paints[(k + 2) % paints.length];
      pen.poly(cover, [[-0.27, -0.18], [0, -0.13], [0.27, -0.18], [0.27, 0.12], [-0.27, 0.12]]);
      for (const s of [-1, 1]) pen.poly(look.pale, [[0, -0.12], [s * 0.24, -0.17], [s * 0.24, 0.1], [0, 0.12]]);
      for (const s of [-1, 1]) for (const y of [-0.09, -0.04]) pen.line(lerpColor(look.ink, look.pale, 0.6), 0.012, [s * 0.05, y - 0.005], [s * 0.19, y - 0.03]);
    },
    over: paws(({ look, rose }) => light(look, rose, 0.2), [-0.25, 0.25]),
  },
  { // A bird whose bed is a handkerchief
    draw: (pen, home, k) => {
      const { look, paints } = home;
      const feather = paints[k % paints.length];
      pen.ball(look.pale, 0, -0.18, 0.3, 0.13, -0.08);
      pen.at(0.02, -0.27, 0.2, (p) => {
        for (const s of [-0.2, 0, 0.2]) p.limb(feather, [[s * 0.4, -0.8], [s * 1.6, -1.5]], [0.12, 0.05]);
        p.ball(feather, 0, 0, 1.0, 0.92);
        p.disc(light(look, feather, 0.6), 0, 0.3, 0.6, 0.5);
        for (const s of [-1, 1]) p.arc(distinct(feather, [look.ink, look.pale], 90), 0.12, s * 0.44, -0.1, 0.2, 0.25, Math.PI - 0.25);
        p.poly(home.gold, [[-0.24, 0.1], [0.24, 0.1], [0, 0.46]]);
      }, 0.1, false, 0.11);
      pen.form(look.pale, (c) => {
        c.moveTo(-0.34, 0.1);
        c.quadraticCurveTo(-0.38, -0.12, -0.24, -0.15);
        c.quadraticCurveTo(0, -0.06, 0.26, -0.16);
        c.quadraticCurveTo(0.38, -0.1, 0.34, 0.1);
        c.closePath();
      });
    },
    over: (pen, home, k) => {
      const cloth = light(home.look, home.paints[(k + 1) % home.paints.length], 0.5);
      pen.poly(cloth, [[-0.32, -0.05], [0.32, -0.05], [0.2, 0.12], [0.05, 0.05], [-0.1, 0.2], [-0.2, 0.08]]);
      stitches(pen, home.look.pale, [[-0.27, -0.015], [0.27, -0.015]], 0.014, 0.035);
    },
  },
  { // The snail has moved in with the coins
    draw: (pen, home, k) => {
      const { look, gold, paints } = home;
      const shell = paints[k % paints.length];
      for (const [x, y, r] of [[-0.24, -0.04, 0.12], [0.24, -0.05, 0.13], [0.02, -0.02, 0.12]]) {
        pen.ball(gold, x, y, r);
        pen.stroke(deep(look, gold, 0.3), 0.016, (c) => c.arc(x, y, r * 0.7, 0, TAU));
        pen.poly(deep(look, gold, 0.24), Array.from({ length: 10 }, (_, i) => polar(i % 2 ? r * 0.2 : r * 0.45, (i / 10) * TAU - Math.PI / 2, x, y)), 0);
      }
      const skin = near(look, 90, 0.66);
      pen.limb(skin, [[-0.22, -0.12], [0.06, -0.13], [0.22, -0.2], [0.24, -0.4]], [0.04, 0.07, 0.07, 0.075]);
      for (const d of [-0.05, 0.09]) {
        pen.rod(skin, 0.022, [[0.24, -0.42], [0.24 + d, -0.58]]);
        pen.ball(look.ink, 0.24 + d, -0.59, 0.024);
      }
      pen.arc(look.ink, 0.016, 0.26, -0.4, 0.035, 0.2, Math.PI - 0.4);
      pen.ball(shell, -0.04, -0.3, 0.2);
      pen.stroke(light(look, shell, 0.55), 0.028, (c) => { for (let i = 0; i < 30; i++) c.lineTo(...polar(0.17 * (1 - i / 33), 0.5 + i * 0.36, -0.04, -0.3)); });
    },
    over: (pen, { gold, look }) => {
      pen.ball(gold, 0.16, 0.0, 0.1);
      pen.stroke(deep(look, gold, 0.3), 0.016, (c) => c.arc(0.16, 0, 0.07, 0, TAU));
    },
  },
  { // A kangaroo thinks that this is normal
    draw: (pen, home, k) => {
      const { look, paints } = home;
      const fur = light(look, home.wood, 0.3);
      beast(pen, home, { fur, face: light(look, fur, 0.5), ears: 'leaves', snout: 0.9, y: -0.42, arms: [[-0.12, -0.12], [0.16, -0.16]] });
      const cup = paints[(k + 1) % paints.length];
      pen.stroke(cup, 0.026, (c) => c.arc(0.26, -0.18, 0.045, -1.4, 1.4));
      pen.box(cup, 0.11, -0.26, 0.15, 0.14, [0.01, 0.01, 0.05, 0.05]);
      for (const x of [0.15, 0.21]) pen.curve(withAlpha(look.pale, 0.85), 0.014, [[x, -0.3], [x + 0.02, -0.36], [x - 0.01, -0.42]]);
    },
    over: paws(({ look, wood }) => light(look, wood, 0.3), [-0.16]),
  },
  { // A cat has found the wool
    draw: (pen, home, k) => {
      const wool = home.paints[(k + 2) % home.paints.length];
      beast(pen, home, { fur: foxFur(home), face: home.look.pale, ears: 'cat', y: -0.36 });
      for (const x of [-0.05, 0.0, 0.05]) pen.line(deep(home.look, foxFur(home), 0.4), 0.022, [x, -0.55], [x * 0.7, -0.48]);
      pen.ball(wool, -0.2, -0.1, 0.13);
      for (const r of [0.4, 0.9, 1.4]) pen.arc(light(home.look, wool, 0.45), 0.014, -0.2, -0.1, 0.09, r, r + 1.8);
    },
    over: (pen, home, k) => {
      const wool = home.paints[(k + 2) % home.paints.length];
      pen.curve(wool, 0.022, [[-0.12, -0.04], [-0.08, 0.12], [-0.18, 0.24], [-0.06, 0.34], [0.04, 0.28]]);
      paws(foxFur, [0.18])(pen, home, k);
    },
  },
  { // Inside it rains, says the frog
    draw: (pen, home, k) => {
      const { look, paints } = home;
      const skin = near(look, 125, 0.58);
      pen.blob(skin, [[-0.26, 0.2], [-0.27, -0.1], [-0.14, -0.26], [0.14, -0.26], [0.27, -0.1], [0.26, 0.2]]);
      for (const s of [-1, 1]) {
        pen.ball(skin, s * 0.14, -0.28, 0.085);
        pen.ball(home.gold, s * 0.14, -0.285, 0.055, undefined, 0, 0.014);
        pen.disc(look.ink, s * 0.14, -0.285, 0.04, 0.02);
      }
      pen.arc(look.ink, 0.018, 0, -0.17, 0.14, 0.25, Math.PI - 0.25);
      const cloth = paints[k % paints.length];
      pen.rod(home.wood, 0.024, [[0.24, 0.02], [0.2, -0.6]]);
      for (let i = 0; i < 4; i++) pen.form(i % 2 ? look.pale : cloth, (c) => {
        const [a, b] = [-0.3 + i * 0.24, -0.06 + i * 0.24];
        c.moveTo(0.18, -0.74);
        c.quadraticCurveTo(a * 0.9 + 0.02, -0.68, a, -0.48);
        c.quadraticCurveTo((a + b) / 2, -0.55, b, -0.48);
        c.quadraticCurveTo(b * 0.9 + 0.02, -0.68, 0.18, -0.74);
      });
    },
    over: paws(({ look }) => near(look, 125, 0.58), [-0.18, 0.22]),
  },
  { // A hedgehog has always wanted to be a pincushion
    draw: (pen, home, k) => {
      const { look, paints } = home;
      const spines = near(look, 26, 0.36);
      pen.poly(spines, Array.from({ length: 27 }, (_, i) => polar(i % 2 ? 0.36 : 0.28, Math.PI * (0.95 + (i / 26) * 1.1), 0, -0.14)));
      const face = light(look, home.wood, 0.55);
      pen.blob(face, [[-0.2, 0.1], [-0.2, -0.2], [0, -0.32], [0.2, -0.2], [0.2, 0.1]]);
      for (const s of [-1, 1]) {
        pen.disc(look.ink, s * 0.09, -0.16, 0.022, 0.028);
        pen.disc(withAlpha(home.rose, 0.7), s * 0.14, -0.09, 0.036, 0.026);
      }
      pen.disc(look.ink, 0, -0.11, 0.032, 0.026);
      pen.arc(look.ink, 0.014, 0, -0.08, 0.05, 0.3, Math.PI - 0.3);
      for (const [i, a] of [1.16, 1.32, 1.5, 1.68, 1.84].entries()) {
        const [tip, root] = [polar(0.56 - (i % 2) * 0.06, Math.PI * a, 0, -0.14), polar(0.3, Math.PI * a, 0, -0.14)];
        pen.line(home.steel, 0.014, root, tip);
        pen.ball(paints[(k + i) % paints.length], ...tip, 0.04);
      }
    },
    over: paws(({ look, wood }) => light(look, wood, 0.55), [-0.17, 0.17]),
  },
  { // An owl reads with a lamp
    draw: (pen, home, k) => {
      const { look, gold, paints } = home;
      const feather = light(look, home.wood, 0.1);
      pen.disc(withAlpha(gold, 0.35), 0.26, -0.44, 0.24);
      for (const s of [-1, 1]) pen.poly(feather, [[s * 0.23, -0.4], [s * 0.25, -0.66], [s * 0.06, -0.54]]);
      pen.blob(feather, [[-0.24, 0.2], [-0.27, -0.3], [0, -0.58], [0.27, -0.3], [0.24, 0.2]]);
      pen.disc(light(look, feather, 0.5), 0, 0, 0.16, 0.2);
      for (const s of [-1, 1]) {
        pen.ball(light(look, gold, 0.3), s * 0.11, -0.34, 0.1);
        pen.disc(look.ink, s * 0.1, -0.33, 0.045);
      }
      pen.poly(near(look, 26, 0.6), [[-0.04, -0.3], [0.04, -0.3], [0, -0.2]]);
      pen.rod(home.steel, 0.02, [[0.32, 0.05], [0.36, -0.3], [0.28, -0.52]]);
      pen.poly(paints[k % paints.length], [[0.2, -0.56], [0.32, -0.6], [0.36, -0.46], [0.16, -0.42]]);
      pen.ball(gold, 0.26, -0.42, 0.045, 0.03);
    },
    over: (pen, home) => {
      for (const x of [-0.16, 0.16]) for (const d of [-0.03, 0, 0.03]) pen.ball(near(home.look, 26, 0.6), x + d, 0.02, 0.018, 0.04);
    },
  },
  { // A rabbit who has packed for a long winter
    draw: (pen, home) => {
      const { look } = home;
      for (const [x, t] of [[-0.24, -0.3], [0.26, 0.26], [0.16, 0.1]]) pen.at(x, 0.02, 1, (p) => {
        for (const d of [-0.05, 0, 0.05]) p.limb(near(look, 125, 0.5), [[0, -0.18], [d, -0.34]], [0.016, 0.014]);
        p.poly(near(look, 24, 0.6), [[-0.06, -0.19], [0.06, -0.19], [0.03, 0.2], [-0.03, 0.2]]);
      }, t);
      beast(pen, home, { fur: paleFur(home), face: look.pale, ears: 'long', y: -0.34 });
    },
    over: paws(paleFur),
  },
  { // A squirrel and only a few nuts
    draw: (pen, home) => {
      const { look } = home;
      const fur = near(look, 14, 0.44);
      pen.limb(fur, [[0.2, 0.1], [0.36, -0.2], [0.34, -0.5], [0.2, -0.62]], [0.1, 0.13, 0.12, 0.05]);
      pen.curve(light(look, fur, 0.3), 0.024, [[0.28, 0.0], [0.38, -0.24], [0.33, -0.5]]);
      beast(pen, home, { fur, face: light(look, fur, 0.6), ears: 'tufts', x: -0.05, y: -0.36, arms: [[-0.12, -0.12], [0.06, -0.12]] });
      for (const [x, y] of [[-0.05, -0.12], [-0.22, -0.02], [0.14, -0.02], [-0.05, 0.02]]) {
        pen.ball(light(look, home.wood, 0.3), x, y, 0.06, 0.07);
        pen.form(deep(look, home.wood, 0.2), (c) => c.ellipse(x, y - 0.035, 0.07, 0.045, 0, Math.PI, TAU));
      }
    },
  },
  { // A fox sleeps late
    draw: (pen, home, k) => {
      const cap = home.paints[(k + 1) % home.paints.length];
      beast(pen, home, { fur: foxFur(home), face: home.look.pale, ears: 'cat', asleep: true, y: -0.25, turn: 0.18 });
      pen.form(cap, (c) => {
        c.moveTo(-0.17, -0.4);
        c.quadraticCurveTo(-0.02, -0.66, 0.3, -0.56);
        c.lineTo(0.38, -0.3);
        c.quadraticCurveTo(0.28, -0.42, 0.19, -0.33);
        c.closePath();
      });
      pen.rod(home.look.pale, 0.05, [[-0.17, -0.4], [0.02, -0.42], [0.2, -0.32]]);
      pen.ball(home.look.pale, 0.38, -0.29, 0.05);
    },
    over: (pen, home) => pen.limb(foxFur(home), [[0.1, -0.03], [0.24, 0.06], [0.22, 0.2]], [0.05, 0.055, 0.045]),
  },
  { // The tortoise calls it a second home
    draw: (pen, home, k) => {
      const { look, paints } = home;
      const skin = near(look, 100, 0.62);
      const shell = near(look, 130, 0.42);
      pen.blob(shell, [[-0.32, 0.2], [-0.3, -0.12], [-0.1, -0.28], [0.12, -0.28], [0.3, -0.12], [0.32, 0.2]]);
      for (const [x, y] of [[-0.18, -0.08], [0.18, -0.08], [0, -0.2]]) pen.poly(light(look, shell, 0.3), Array.from({ length: 6 }, (_, i) => polar(0.075, (i / 6) * TAU, x, y)));
      pen.limb(skin, [[0, 0.1], [0.02, -0.14], [0, -0.4]], [0.075, 0.07, 0.1]);
      pen.ball(skin, 0, -0.42, 0.14, 0.12);
      for (const s of [-1, 1]) {
        pen.disc(look.ink, s * 0.055, -0.44, 0.018, 0.022);
        pen.stroke(home.gold, 0.014, (c) => c.arc(s * 0.056, -0.44, 0.042, 0, TAU));
      }
      pen.arc(look.ink, 0.014, 0, -0.4, 0.045, 0.3, Math.PI - 0.3);
      const hat = paints[k % paints.length];
      pen.form(hat, (c) => c.ellipse(0, -0.52, 0.1, 0.12, 0, Math.PI, TAU));
      pen.ball(hat, 0, -0.52, 0.18, 0.025);
    },
    over: paws(({ look }) => near(look, 100, 0.62), [-0.2, 0.2]),
  },
  { // An octopus collects buttons
    draw: (pen, home, k) => {
      const { look, paints } = home;
      const skin = near(look, 345, 0.56);
      for (const [s, up] of [[-1, 0.5], [1, 0.56]] as const) {
        pen.limb(skin, [[s * 0.1, 0.02], [s * 0.3, -0.1], [s * 0.3, -up + 0.1], [s * 0.2, -up]], [0.06, 0.05, 0.035, 0.014]);
        button(pen, paints[wrap(k + s, paints.length)], s * 0.2, -up - 0.03, 0.07);
      }
      pen.blob(skin, [[-0.18, 0.1], [-0.17, -0.12], [-0.22, -0.34], [0, -0.52], [0.22, -0.34], [0.17, -0.12], [0.18, 0.1]]);
      for (const s of [-1, 1]) {
        pen.disc(look.ink, s * 0.08, -0.22, 0.024, 0.032);
        pen.disc(withAlpha(near(look, 5, 0.46), 0.5), s * 0.13, -0.15, 0.034, 0.024);
      }
      pen.arc(look.ink, 0.016, 0, -0.17, 0.05, 0.3, Math.PI - 0.3);
      for (const [x, y] of [[-0.08, -0.4], [0.07, -0.42], [0, -0.34]]) pen.disc(light(look, skin, 0.35), x, y, 0.024);
    },
    over: (pen, home, k) => {
      const skin = near(home.look, 345, 0.56);
      for (const [x, d] of [[-0.12, -0.08], [0.1, 0.1]]) pen.limb(skin, [[x, -0.05], [x + d * 0.4, 0.1], [x + d * 1.6, 0.16], [x + d * 1.5, 0.08]], [0.045, 0.045, 0.03, 0.01]);
      button(pen, home.paints[(k + 2) % home.paints.length], 0.02, 0.17, 0.055);
    },
  },
  { // Twins, who were one mouse when they moved in
    draw: (pen, home, k) => {
      for (const [i, s] of [-1, 1].entries()) pen.at(s * 0.15, 0.02, 0.76, (p) => beast(p, home, { fur: i ? brownFur(home) : greyFur(home), face: home.look.pale, ears: 'round', shirt: home.paints[(k + i) % home.paints.length], y: -0.32 - i * 0.1, turn: s * 0.14 }), 0, false, pen.rim / 0.76);
    },
    over: paws(greyFur, [-0.24, -0.1]),
  },
  { // A bear cub in a pocket for a phone
    draw: (pen, home, k) => {
      const { look, paints } = home;
      beast(pen, home, { fur: brownFur(home), face: light(look, home.wood, 0.6), ears: 'round', y: -0.36, shirt: paints[(k + 1) % paints.length], arms: [[-0.14, -0.08], [0.22, -0.5]] });
      pen.at(0.23, -0.52, 0.2, (p) => { // A biscuit star
        p.poly(home.gold, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.34 : 0.7, (i / 10) * TAU - Math.PI / 2)));
        p.disc(home.rose, 0, 0, 0.16);
      }, 0.2, false, 0.08);
    },
  },
];

/** What lies in a pocket that nobody has rented */
const THINGS: readonly ((pen: Pen, home: Home, k: number) => void)[] = [
  (pen, { look, paints }, k) => { // A handkerchief in points
    const cloth = light(look, paints[k % paints.length], 0.55);
    for (const [x, y, t] of [[-0.18, -0.2, -0.3], [0.18, -0.22, 0.3], [0, -0.32, 0]]) pen.at(x * 0.6, 0.05, 1, (p) => {
      p.poly(cloth, [[-0.16, 0.05], [0, y - 0.06], [0.16, 0.05]]);
      stitches(p, paints[k % paints.length], [[-0.11, 0.01], [0, y], [0.11, 0.01]], 0.014, 0.03);
    }, t);
  },
  (pen, { look, wood, steel, paints }, k) => { // Pencil, comb and scissors
    pen.poly(paints[k % paints.length], [[-0.24, 0.1], [-0.24, -0.3], [-0.19, -0.42], [-0.14, -0.3], [-0.14, 0.1]]);
    pen.facet(light(look, wood, 0.5), [-0.24, -0.3], [-0.19, -0.42], [-0.14, -0.3]);
    for (const s of [-1, 1]) {
      pen.stroke(deep(look, steel, 0.5), 0.05, (c) => c.ellipse(0.12 + s * 0.08, -0.2, 0.06, 0.09, s * 0.3, 0, TAU));
      pen.stroke(near(look, 5, 0.5), 0.032, (c) => c.ellipse(0.12 + s * 0.08, -0.2, 0.06, 0.09, s * 0.3, 0, TAU));
      pen.line(steel, 0.03, [0.12 + s * 0.05, -0.12], [0.12 - s * 0.03, 0.08]);
    }
  },
];

// ── Pockets ─────────

interface Pocket {
  /** Half width, and depth under the mouth */
  half: number;
  deep: number;
  trace: (c: Ctx, w: number, d: number) => void;
  /** Stitched outline, from the left end of the mouth round to the right end */
  seam: (w: number, d: number) => Dot[];
  after?: (pen: Pen, cloth: Cloth, w: number, d: number, k: number) => void;
}

const POCKETS: readonly Pocket[] = [
  { // Pointed, as on trousers
    half: 0.4,
    deep: 0.66,
    trace: (c, w, d) => [[-w, 0], [w, 0], [w * 0.94, d * 0.76], [0, d], [-w * 0.94, d * 0.76]].forEach(([x, y]) => c.lineTo(x, y)),
    seam: (w, d) => [[-w, 0], [-w * 0.94, d * 0.76], [0, d], [w * 0.94, d * 0.76], [w, 0]],
    after: (pen, { thread }, w, d) => {
      stitches(pen, thread, [[-w * 0.8, d * 0.34], [0, d * 0.56], [w * 0.8, d * 0.34]]);
      stitches(pen, thread, [[-w * 0.8, d * 0.44], [0, d * 0.66], [w * 0.8, d * 0.44]]);
      for (const s of [-1, 1]) pen.ball(near(pen.look, 30, 0.6), s * w * 0.9, 0.045, 0.026);
    },
  },
  { // Rounded, with a button
    half: 0.38,
    deep: 0.6,
    trace: (c, w, d) => {
      c.moveTo(-w, 0);
      c.lineTo(w, 0);
      c.lineTo(w, d * 0.6);
      c.quadraticCurveTo(w, d, w * 0.5, d);
      c.lineTo(-w * 0.5, d);
      c.quadraticCurveTo(-w, d, -w, d * 0.6);
    },
    seam: (w, d) => [[-w, 0], [-w, d * 0.66], [-w * 0.86, d * 0.9], [-w * 0.5, d], [w * 0.5, d], [w * 0.86, d * 0.9], [w, d * 0.66], [w, 0]],
    after: (pen, { base, other }, w, d, k) => {
      const strap = deep(pen.look, base, 0.24);
      pen.poly(strap, [[-0.06, -0.02], [0.06, -0.02], [0.06, 0.18], [0, 0.24], [-0.06, 0.18]]);
      button(pen, distinct(base, [other, pen.look.pale], 90), 0, 0.15, 0.05, k % 2 ? 2 : 4);
      void w;
      void d;
    },
  },
  { // A pouch as wide as a smile
    half: 0.44,
    deep: 0.56,
    trace: (c, w, d) => {
      c.moveTo(-w * 0.86, 0);
      c.lineTo(w * 0.86, 0);
      c.bezierCurveTo(w * 0.94, d * 0.3, w * 1.04, d * 0.36, w * 1.04, d);
      c.lineTo(-w * 1.04, d);
      c.bezierCurveTo(-w * 1.04, d * 0.36, -w * 0.94, d * 0.3, -w * 0.86, 0);
    },
    seam: (w, d) => [[-w * 0.86, 0], [-w * 0.98, d * 0.4], [-w * 1.04, d], [w * 1.04, d], [w * 0.98, d * 0.4], [w * 0.86, 0]],
  },
  { // Pleated, for a coat
    half: 0.4,
    deep: 0.64,
    trace: (c, w, d) => c.roundRect(-w, 0, w * 2, d, [0, 0, 0.06, 0.06]),
    seam: (w, d) => [[-w, 0], [-w, d], [w, d], [w, 0]],
    after: (pen, { base }, w, d) => {
      const dark = deep(pen.look, base, 0.45);
      for (const s of [-1, 1]) pen.line(dark, 0.016, [s * 0.07, 0.06], [s * 0.07, d - 0.01]);
      pen.flat(withAlpha(pen.look.ink, 0.16), -0.07, 0.06, 0.14, d - 0.07);
      void w;
    },
  },
];

/** The hole with a view */
function hole(pen: Pen, cloth: Cloth, home: Home, k: number) {
  const { look, paints } = home;
  const rim = Array.from({ length: 18 }, (_, i) => polar(i % 2 ? 0.36 : 0.41, (i / 18) * TAU, 0, 0.12));
  const open = (c: Ctx) => rim.forEach(([x, y]) => c.lineTo(x, y));
  pen.form(near(look, 205, 0.76), (c) => {
    open(c);
    c.closePath();
  });
  pen.clip(open, () => {
    pen.ball(home.gold, 0.16, -0.08, 0.085);
    pen.disc(look.pale, -0.16, -0.12, 0.1, 0.03);
    pen.blob(near(look, 130, 0.6), [[-0.6, 0.3], [-0.2, 0.06], [0.1, 0.24], [0.6, 0.1], [0.6, 0.7], [-0.6, 0.7]]);
    pen.blob(near(look, 120, 0.46), [[-0.6, 0.4], [-0.1, 0.36], [0.2, 0.22], [0.6, 0.3], [0.6, 0.8], [-0.6, 0.8]]);
    pen.box(look.pale, 0.06, 0.12, 0.13, 0.12);
    pen.poly(near(look, 5, 0.5), [[0.03, 0.13], [0.125, 0.04], [0.22, 0.13]]);
    pen.box(home.wood, 0.11, 0.17, 0.035, 0.07, 0);
    pen.curve(light(look, near(look, 44, 0.8), 0.3), 0.034, [[0.13, 0.25], [0.02, 0.32], [0.1, 0.42], [0.0, 0.56]]);
    pen.at(-0.2, 0.34, 0.16, (p) => smallBird(p, paints[k % paints.length], look.pale, home.gold));
  });
  pen.stroke(cloth.up, 0.02, (c) => {
    for (let i = 0; i < 26; i++) {
      const a = (i / 26) * TAU;
      c.moveTo(...polar(0.4, a, 0, 0.12));
      c.lineTo(...polar(0.29 + ((i * 7) % 5) * 0.012, a + 0.07, 0, 0.12));
    }
  });
}

/** A patch as a front door */
function doorPatch(pen: Pen, cloth: Cloth, home: Home, k: number) {
  const { look, paints } = home;
  pen.box(deep(look, cloth.base, 0.8), -0.28, -0.26, 0.56, 0.78, 0.03);
  pen.disc(withAlpha(home.gold, 0.35), 0.02, 0.2, 0.22, 0.3);
  pen.clip((c) => c.rect(-0.28, -0.6, 0.56, 1.12), () => pen.at(0.02, 0.42, 0.98, (p) => beast(p, home, { fur: greyFur(home), face: light(look, greyFur(home), 0.6), ears: 'round', shirt: paints[(k + 1) % paints.length], y: -0.34, arms: [[-0.12, -0.02], [0.24, -0.34]] })));
  const cloth2 = paints[(k + 2) % paints.length];
  const leaf = (c: Ctx) => [[-0.28, -0.26], [-0.56, -0.18], [-0.56, 0.62], [-0.28, 0.52]].forEach(([x, y]) => c.lineTo(x, y));
  pen.form(cloth2, (c) => {
    leaf(c);
    c.closePath();
  });
  pen.clip(leaf, () => weaveCloth(pen, 'gingham', { base: cloth2, up: look.pale, down: look.ink, other: look.pale, thread: look.pale }, [-0.6, -0.3, -0.26, 0.64]));
  stitches(pen, look.pale, [[-0.32, -0.2], [-0.52, -0.14], [-0.52, 0.56], [-0.32, 0.48]], 0.016, 0.035);
  button(pen, home.gold, -0.5, 0.2, 0.034, 2);
  stitches(pen, cloth.thread, [[-0.3, -0.31], [0.33, -0.31], [0.33, 0.57], [-0.25, 0.57]]);
  pen.box(home.wood, -0.34, 0.54, 0.72, 0.05, 0.01);
}

// ── Garments ─────────

interface Garment {
  weave: Weave;
  hue: number;
  level: number;
  /** Trimmings, in an area that is 1.5 wide and 1.64 high around (0, 0) */
  trim: (pen: Pen, cloth: Cloth, home: Home, k: number) => void;
}

/** Buttons down one side, on a band of its own */
const placket = (side: number, big: number) => (pen: Pen, { base, thread, other }: Cloth) => {
  const x = side * 0.62;
  pen.box(deep(pen.look, base, 0.1), x - 0.09, -0.86, 0.18, 1.72, 0, 0.008);
  for (const s of [-1, 1]) stitches(pen, thread, [[x + s * 0.07, -0.84], [x + s * 0.07, 0.84]], 0.012, 0.036);
  for (let i = 0; i < 4; i++) button(pen, distinct(base, [other, pen.look.pale, pen.look.ink], 100), x, -0.62 + i * 0.4, big);
};

const GARMENTS: readonly Garment[] = [
  { weave: 'denim', hue: 215, level: 0.42, trim: (pen, { base, thread }) => { // Trousers from behind
    pen.box(deep(pen.look, base, 0.14), -0.85, -0.86, 1.7, 0.2, 0, 0.01);
    for (const y of [-0.69, -0.83]) stitches(pen, thread, [[-0.8, y], [0.8, y]]);
    for (const x of [-0.5, 0.5]) {
      pen.box(base, x - 0.045, -0.87, 0.09, 0.26, 0.01);
      stitches(pen, thread, [[x - 0.025, -0.84], [x - 0.025, -0.64]], 0.012, 0.03);
    }
    for (const x of [0.68, 0.73]) stitches(pen, thread, [[x, -0.62], [x + 0.02, 0.84]]);
  } },
  { weave: 'tweed', hue: 32, level: 0.42, trim: (pen, { base, other, thread }) => { // A jacket with a lapel
    pen.poly(deep(pen.look, base, 0.16), [[-0.85, -0.86], [-0.3, -0.86], [-0.56, -0.38], [-0.7, -0.44], [-0.85, -0.2]]);
    stitches(pen, thread, [[-0.35, -0.82], [-0.58, -0.43], [-0.7, -0.48]], 0.013, 0.034);
    for (const y of [0.1, 0.56]) button(pen, deep(pen.look, other, 0.2), -0.66, y, 0.068);
  } },
  { weave: 'knit', hue: 5, level: 0.52, trim: (pen, cloth, home, k) => { // A cardigan with ribs
    placket(k % 2 ? 1 : -1, 0.075)(pen, cloth);
    pen.box(deep(pen.look, cloth.base, 0.14), -0.86, 0.68, 1.72, 0.2, 0, 0.01);
    pen.stroke(cloth.down, 0.022, (c) => {
      for (let x = -0.82; x < 0.86; x += 0.07) {
        c.moveTo(x, 0.7);
        c.lineTo(x, 0.86);
      }
    });
    void home;
  } },
  { weave: 'cord', hue: 48, level: 0.6, trim: (pen, { base, thread }) => { // Corduroy dungarees
    pen.box(deep(pen.look, base, 0.2), 0.4, -0.88, 0.2, 0.34, 0.02);
    pen.box(lerpColor(pen.look.ink, pen.look.pale, 0.7), 0.36, -0.62, 0.28, 0.16, 0.03);
    pen.flat(base, 0.42, -0.57, 0.16, 0.06, 0.01);
    for (const y of [0.76, 0.81]) stitches(pen, thread, [[-0.8, y], [0.8, y]]);
  } },
  { weave: 'plaid', hue: 130, level: 0.44, trim: placket(1, 0.05) },
  { weave: 'gingham', hue: 350, level: 0.62, trim: (pen, { other, base }) => { // An apron with a frill
    pen.form(light(pen.look, base, 0.4), (c) => {
      c.moveTo(-0.86, 0.7);
      for (let i = 0; i < 9; i++) c.quadraticCurveTo(-0.86 + (i + 0.5) * 0.191, 0.94, -0.86 + (i + 1) * 0.191, 0.76);
      c.lineTo(0.86, 0.68);
      c.closePath();
    });
    pen.line(other, 0.03, [-0.86, 0.7], [0.86, 0.7]);
  } },
  { weave: 'dots', hue: 290, level: 0.42, trim: (pen, { other, base }) => { // A dress with a round collar
    for (const s of [-1, 1]) pen.form(light(pen.look, base, 0.7), (c) => {
      c.moveTo(s * 0.02, -0.9);
      c.quadraticCurveTo(s * 0.04, -0.62, s * 0.3, -0.62);
      c.quadraticCurveTo(s * 0.5, -0.64, s * 0.5, -0.9);
      c.closePath();
    });
    button(pen, other, 0, -0.7, 0.045, 2);
  } },
  { weave: 'pinstripe', hue: 230, level: 0.24, trim: (pen, { base, thread }, { gold }) => { // A waistcoat with a watch chain
    pen.line(deep(pen.look, base, 0.6), 0.02, [-0.6, -0.86], [-0.6, 0.86]);
    for (let i = 0; i < 4; i++) button(pen, light(pen.look, base, 0.4), -0.68, -0.6 + i * 0.4, 0.05);
    pen.stroke(gold, 0.024, (c) => {
      for (let i = 0; i <= 10; i++) {
        const t = i / 10;
        const [x, y] = [mix(-0.68, -0.3, t), mix(0.2, 0.0, t) + Math.sin(t * Math.PI) * 0.24];
        c.moveTo(x + 0.022, y);
        c.arc(x, y, 0.022, 0, TAU);
      }
    });
    void thread;
  } },
  { weave: 'felt', hue: 175, level: 0.4, trim: (pen, { base, other }, { wood }) => { // A coat with toggles
    for (const y of [-0.5, 0.1, 0.62]) {
      pen.curve(distinct(base, [other, pen.look.pale], 80), 0.03, [[0.82, y], [0.6, y - 0.05], [0.5, y], [0.6, y + 0.05], [0.82, y]]);
      pen.limb(light(pen.look, wood, 0.3), [[0.62, y - 0.09], [0.63, y + 0.09]], [0.04, 0.04]);
    }
  } },
  { weave: 'quilt', hue: 12, level: 0.42, trim: (pen, { base }, { steel }) => { // A padded jacket with a zip
    pen.box(deep(pen.look, base, 0.4), -0.7, -0.86, 0.1, 1.72, 0, 0.008);
    pen.stroke(steel, 0.03, (c) => {
      for (let y = -0.84; y < 0.86; y += 0.056) {
        c.moveTo(-0.672, y);
        c.lineTo(-0.628, y);
      }
    });
    pen.box(steel, -0.69, -0.3, 0.08, 0.1, 0.02);
    pen.box(steel, -0.67, -0.2, 0.04, 0.12, 0.02);
  } },
  { weave: 'linen', hue: 44, level: 0.74, trim: (pen, { thread }, home, k) => { // Linen with a border in cross stitch
    for (const y of [-0.74, 0.74]) for (let i = 0; i < 12; i++) {
      const x = -0.77 + i * 0.14;
      pen.stroke(home.paints[(k + (i % 2)) % home.paints.length], 0.022, (c) => {
        for (const s of [-1, 1]) {
          c.moveTo(x - 0.035, y - s * 0.035);
          c.lineTo(x + 0.035, y + s * 0.035);
        }
      });
    }
    stitches(pen, thread, [[-0.82, -0.82], [0.82, -0.82]]);
  } },
];

// scheme-mode: semantic — every foreground becomes a cloth, bg and ink are light and shade
export const pocketCreaturePatches: PatternGenerator = {
  name: 'pocket-creature-patches',
  displayName: 'Pocket Creature Patches',
  description:
    'Pockets of every kind with somebody living in each: a mouse in denim, a mole in tweed, a bird with a handkerchief as a bed, a snail among coins, a kangaroo who thinks it is normal and a hole with a view.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pocketSize = getParam(options, paramDefs, 'pocketSize');
    const fabric = getParam(options, paramDefs, 'fabric');
    const lodgers = getParam(options, paramDefs, 'lodgers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.285, 60);
    const [slideX, slideY] = rolls(forkRand(rand), 2);
    const deal = forkRand(rand);
    const garmentAt = dealer(GARMENTS, deal, 3);
    const lodgerAt = dealer(LODGERS, deal, 3);
    const pocketAt = dealer(POCKETS, deal, 2);
    const cellAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.17 * pocketSize, 1.32 * pocketSize];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];

    const colors = single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const paints = colors.map((color) => toned(look, color, 0.54));
    const home: Home = {
      look,
      paints,
      rose: light(look, near(look, 350, 0.56), 0.35),
      wood: near(look, 28, 0.42),
      gold: near(look, 46, 0.76),
      steel: lerpColor(ink, pale, 0.66),
    };
    const clothOf = ({ hue, level }: Garment, shift: number): Cloth => {
      const base = toned(look, near(look, hue, level), Math.max(0.2, Math.min(0.8, level + (shift - 0.5) * 0.14)));
      const strength = 0.25 + fabric * 0.75;
      return {
        base,
        up: lerpColor(base, pale, 0.42 * strength),
        down: lerpColor(base, ink, 0.42 * strength),
        other: lerpColor(base, distinct(base, [pale, near(look, hue + 150, 0.7), ink], 90), 0.3 + 0.7 * strength),
        thread: distinct(base, [near(look, 40, 0.76), pale, ink], 110),
      };
    };

    const [firstRow, lastRow] = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 1];
    pen.flat(deep(look, near(look, 215, 0.3), 0.2), -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    // Every second piece lies on top of its neighbours
    for (let row = firstRow; row <= lastRow; row++) for (const layer of [0, 1]) {
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      for (let col = from; col <= to; col++) {
        if (wrap(col, 2) !== layer) continue;
        const own = cellAt(row, col);
        const [tilt, dx, dy, tone, serial, there, special, flip] = rolls(own, 8);
        const wobble = rolls(own, 8);
        const garment = garmentAt(row, col);
        const cloth = clothOf(garment, tone);
        const k = Math.floor(serial * 24);
        const [x, y] = [shift + (col + (dx - 0.5) * 0.07) * across, offY + (row + (dy - 0.5) * 0.06) * down];
        if (Math.abs(x) > halfX + 0.95 * pocketSize || Math.abs(y) > halfY + 1.05 * pocketSize) continue;
        pen.at(x, y, pocketSize, (piece) => {
          const corners: Dot[] = [[-0.72, -0.82], [0, -0.86], [0.72, -0.82], [0.76, 0], [0.72, 0.8], [0, 0.85], [-0.72, 0.8], [-0.76, 0]].map(([cx, cy], i) => [cx + (wobble[i] - 0.5) * 0.09, cy + (wobble[(i + 3) % 8] - 0.5) * 0.08]);
          const outline = (c: Ctx) => {
            corners.forEach((corner, i) => {
              const next = corners[(i + 1) % 8];
              if (i % 2 === 0) c.lineTo(...corner);
              else c.quadraticCurveTo(...corner, ...next);
            });
            c.closePath();
          };
          piece.at(0.05, 0.07, 1, (shadow) => shadow.form(withAlpha(ink, 0.34), outline, 0));
          piece.form(cloth.base, outline, 0.02);
          piece.clip(outline, () => {
            weaveCloth(piece, garment.weave, cloth, [-0.84, -0.94, 0.84, 0.94]);
            garment.trim(piece, cloth, home, k);
            // Folds: a dark valley with a light edge
            for (const [i, sx] of [-0.6, 0.52].entries()) {
              const bend = (wobble[i] - 0.5) * 0.4;
              const fold = (shift2: number, wide: number, color: string) => piece.form(color, (c) => {
                c.moveTo(sx + shift2, 0.96);
                c.bezierCurveTo(sx + shift2 + bend, 0.6, sx + shift2 - 0.06, 0.3, sx + shift2 + bend * 0.6, -0.1);
                c.bezierCurveTo(sx + shift2 + wide * 0.5, 0.3, sx + shift2 + wide + bend, 0.6, sx + shift2 + wide, 0.96);
                c.closePath();
              }, 0);
              fold(0, 0.17, withAlpha(ink, 0.2));
              fold(-0.05, 0.06, withAlpha(pale, 0.2));
            }
          });
          // Seam all around
          const inner = Array.from({ length: 9 }, (_, i): Dot => [corners[i % 8][0] * 0.94, corners[i % 8][1] * 0.94]);
          stitches(piece, cloth.thread, inner, 0.014, 0.042);

          const lodger = lodgerAt(row, col);
          const lives = there < lodgers + 0.06;
          if (special < 0.09) piece.at(0, 0, 1, (p) => hole(p, cloth, home, k), 0, flip < 0.5);
          else if (special < 0.18 && lives) piece.at(0.1, -0.06, 1, (p) => doorPatch(p, cloth, home, k), 0, false);
          else {
            const { half, deep: depth, trace, seam, after } = pocketAt(row, col);
            const top = -0.04;
            // The back of the pocket, then whoever lives there, then the front
            piece.poly(deep(look, cloth.base, 0.62), [[-half * 0.96, top + 0.05], [-half * 0.8, top - 0.05], [half * 0.8, top - 0.05], [half * 0.96, top + 0.05]]);
            piece.disc(withAlpha(ink, 0.24), 0.05, top + depth * 0.52, half * 1.06, depth * 0.6);
            const size = 1.06;
            piece.clip((c) => {
              c.rect(-1, top - 1.2, 2, 1.22);
              c.rect(-half * 0.95, top, half * 1.9, depth * 0.5);
            }, () => piece.at(0, top, size, (p) => (lives ? lodger.draw(p, home, k) : THINGS[k % THINGS.length](p, home, k)), 0, flip < 0.5));
            const front = (c: Ctx) => {
              trace(c, half, depth);
              c.closePath();
            };
            const own2: Cloth = { ...cloth, base: lerpColor(cloth.base, pale, 0.1), up: lerpColor(cloth.up, pale, 0.1) };
            piece.at(0, top, 1, (p) => {
              p.form(own2.base, front, 0.02);
              p.clip(front, () => {
                p.at(0.02, 0.02, 1, (q) => weaveCloth(q, garment.weave, own2, [-half * 1.1, -0.04, half * 1.1, depth + 0.04]));
                p.flat(deep(look, own2.base, 0.12), -half * 1.1, 0, half * 2.2, 0.085);
                // The light comes from the left
                p.facet(withAlpha(ink, 0.13), [half * 0.55, 0], [half * 1.1, 0], [half * 1.1, depth], [half * 0.2, depth]);
              });
              stitches(p, cloth.thread, [[-half * 0.96, 0.062], [half * 0.96, 0.062]]);
              const line = seam(half, depth).map(([px, py]): Dot => [px * 0.92, Math.min(py * 0.94, depth * 0.94) + 0.01]);
              stitches(p, cloth.thread, line);
              after?.(p, own2, half, depth, k);
              if (lives) p.at(0, 0, size, (q) => lodger.over?.(q, home, k), 0, flip < 0.5);
            });
          }
        }, (tilt - 0.5) * 0.16);
        // A needle has just been here
        const [needle, where, bend] = rolls(own, 3);
        if (needle < 0.12 + fabric * 0.16) {
          const color = pick(paints, where);
          pen.at(x + across * 0.42, y + down * 0.36, pocketSize, (p) => {
            stitches(p, light(look, color, 0.2), [[-0.5, 0.2], [-0.2, 0.12]], 0.024, 0.06);
            p.rod(light(look, color, 0.2), 0.02, [[-0.2, 0.12], [0.0, 0.2 + bend * 0.1], [0.12, 0.02], [-0.02, -0.08], [0.02, -0.2], [0.14, -0.24]]);
            p.limb(home.steel, [[0.1, -0.21], [0.3, -0.36], [0.46, -0.5]], [0.024, 0.018, 0.003]);
            p.line(ink, 0.012, [0.13, -0.23], [0.19, -0.275]);
          });
        }
      }
    }
    ctx.restore();
  },
};
