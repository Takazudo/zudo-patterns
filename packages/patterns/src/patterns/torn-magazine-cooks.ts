import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'paperSize', label: 'Paper Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tearing', label: 'Tearing', min: 0.4, max: 1.8, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'kitchen', label: 'Kitchen', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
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

// ── Printed paper ─────────

const PRINTS = ['plain', 'stripes', 'dots', 'checks', 'gingham', 'zigzag', 'waves', 'diamonds', 'lines', 'halftone', 'flowers', 'triangles', 'scales', 'bricks', 'leaves'] as const;
type Print = (typeof PRINTS)[number];

interface Paper {
  print: Print;
  base: string;
  mark: string;
  /** Width of one repeat */
  step: number;
  turn: number;
}

type Area = readonly [number, number, number, number];

/** What is printed on the paper. Repeats never get closer than some pixels. */
function printPaper(pen: Pen, { print, mark, step: wanted, turn }: Paper, [x0, y0, x1, y1]: Area) {
  if (print === 'plain') return;
  const { ctx } = pen;
  const step = Math.max(wanted, 6 / pen.pixel);
  const reach = Math.hypot(x1 - x0, y1 - y0) / 2;
  if (reach * pen.pixel < 5) return;
  ctx.save();
  ctx.translate((x0 + x1) / 2, (y0 + y1) / 2);
  ctx.rotate(turn);
  const n = Math.ceil(reach / step) + 1;
  const spots = (draw: (x: number, y: number, i: number, j: number) => void) => {
    for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) if (Math.hypot(i, j) < n + 0.7) draw(i * step, j * step, i, j);
  };
  const lines = (width: number, trace: (c: Ctx, y: number) => void) => {
    for (let j = -n; j <= n; j++) pen.stroke(mark, width, (c) => trace(c, j * step));
  };
  ctx.fillStyle = mark;
  ctx.beginPath();
  if (print === 'stripes') for (let j = -n; j <= n; j++) ctx.rect(-reach, j * step, reach * 2, step * 0.48);
  else if (print === 'dots') spots((x, y, _, j) => {
    ctx.moveTo(x + (j % 2) * step * 0.5 + step * 0.27, y);
    ctx.arc(x + (j % 2) * step * 0.5, y, step * 0.27, 0, TAU);
  });
  else if (print === 'checks') spots((x, y, i, j) => {
    if ((i + j) % 2 === 0) ctx.rect(x, y, step, step);
  });
  else if (print === 'triangles') spots((x, y, _, j) => {
    const a = x + (j % 2) * step * 0.5;
    ctx.moveTo(a, y);
    ctx.lineTo(a + step * 0.42, y + step * 0.72);
    ctx.lineTo(a - step * 0.42, y + step * 0.72);
  });
  else if (print === 'diamonds') spots((x, y, _, j) => {
    const a = x + (j % 2) * step * 0.5;
    ctx.moveTo(a, y - step * 0.62);
    ctx.lineTo(a + step * 0.34, y);
    ctx.lineTo(a, y + step * 0.62);
    ctx.lineTo(a - step * 0.34, y);
  });
  else if (print === 'halftone') spots((x, y, _, j) => {
    const r = step * 0.34 * Math.max(0.15, Math.min(1, 0.5 + y / reach / 1.4));
    ctx.moveTo(x * 0.7 + (j % 2) * step * 0.35 + r, y * 0.7);
    ctx.arc(x * 0.7 + (j % 2) * step * 0.35, y * 0.7, r, 0, TAU);
  });
  else if (print === 'flowers') spots((x, y, _, j) => {
    for (let k = 0; k < 5; k++) {
      const [a, b] = polar(step * 0.2, (k / 5) * TAU, x * 1.2 + (j % 2) * step * 0.6, y * 1.1);
      ctx.moveTo(a + step * 0.13, b);
      ctx.arc(a, b, step * 0.13, 0, TAU);
    }
  });
  else if (print === 'leaves') spots((x, y, i, j) => {
    ctx.moveTo(x + step * 0.42, y);
    ctx.ellipse(x, y, step * 0.42, step * 0.16, (i + j) % 2 ? 0.8 : -0.8, 0, TAU);
  });
  else if (print === 'bricks') for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) ctx.rect(i * step * 1.5 + (j % 2) * step * 0.75, j * step * 0.7, step * 1.32, step * 0.54);
  else if (print === 'lines') for (let j = -n * 2; j <= n * 2; j++) ctx.rect(-reach + wrap(j * 5, 4) * step * 0.5, j * step * 0.5, reach * 2 - wrap(j * 7, 5) * step, step * 0.18);
  ctx.fill();
  if (print === 'gingham') {
    ctx.fillStyle = withAlpha(mark, 0.55);
    for (let j = -n; j <= n; j++) {
      ctx.fillRect(-reach, j * step, reach * 2, step * 0.5);
      ctx.fillRect(j * step, -reach, step * 0.5, reach * 2);
    }
  } else if (print === 'zigzag') lines(step * 0.3, (c, y) => {
    for (let i = -n; i <= n; i++) c.lineTo(i * step * 0.6, y + (i % 2 ? step * 0.4 : 0));
  });
  else if (print === 'waves') lines(step * 0.26, (c, y) => {
    c.moveTo(-n * step, y);
    for (let i = -n; i < n; i++) c.quadraticCurveTo((i + 0.5) * step, y + (i % 2 ? step * 0.8 : -step * 0.8), (i + 1) * step, y);
  });
  else if (print === 'scales') for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) pen.arc(mark, step * 0.13, (i + (j % 2) * 0.5) * step, j * step * 0.55, step * 0.48, 0, Math.PI);
  ctx.restore();
}

/** Tears shapes out of printed paper and glues them on. */
class Tearer {
  constructor(
    readonly pen: Pen,
    readonly rand: Rand,
    readonly rough: number,
    readonly fibre: string,
    readonly shadow: string,
  ) {}
  within(x: number, y: number, size: number, draw: (tear: Tearer) => void, turn = 0, mirror = false) {
    this.pen.at(x, y, size, (pen) => draw(new Tearer(pen, this.rand, this.rough / size, this.fibre, this.shadow)), turn, mirror);
  }
  /** One piece: a soft shadow, the white torn edge and the print */
  piece(paper: Paper, points: readonly Dot[], smooth = true, edge = 1) {
    const { pen, rand } = this;
    const { ctx, pixel } = pen;
    const rough = this.rough * edge;
    const gap = Math.max(0.024, 3.4 / pixel);
    const spots: Dot[] = [];
    const n = points.length;
    for (let i = 0; i < n; i++) {
      const [a, b, c, d] = [points[(i + n - 1) % n], points[i], points[(i + 1) % n], points[(i + 2) % n]];
      const steps = Math.max(1, Math.min(40, Math.round(Math.hypot(c[0] - b[0], c[1] - b[1]) / gap)));
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        const at = (k: 0 | 1) => (smooth ? 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t) : mix(b[k], c[k], t));
        spots.push([at(0), at(1)]);
      }
    }
    const count = spots.length;
    let area = 0;
    spots.forEach(([x, y], i) => {
      const [x2, y2] = spots[(i + 1) % count];
      area += x * y2 - x2 * y;
    });
    const way = area > 0 ? 1 : -1;
    let [drift, pale] = [0, 0.5];
    const inner: Dot[] = [];
    const outer: Dot[] = [];
    spots.forEach(([x, y], i) => {
      const [before, after] = [spots[(i + count - 1) % count], spots[(i + 1) % count]];
      const [dx, dy] = [after[0] - before[0], after[1] - before[1]];
      const far = Math.hypot(dx, dy) || 1;
      drift = drift * 0.6 + (rand() - 0.5) * 0.9;
      pale = pale * 0.55 + rand() * 0.6;
      const [out, width] = [drift * rough * 0.75, Math.max(0.9 / pixel, pale * rough)];
      const [nx, ny] = [(dy / far) * way, (-dx / far) * way];
      inner.push([x + nx * out, y + ny * out]);
      outer.push([x + nx * (out + width), y + ny * (out + width)]);
    });
    const trace = (list: readonly Dot[], shift = 0) => {
      ctx.beginPath();
      for (const [x, y] of list) ctx.lineTo(x + shift, y + shift * 1.4);
      ctx.closePath();
    };
    ctx.fillStyle = this.shadow;
    trace(outer, Math.max(0.012, 1.4 / pixel));
    ctx.fill();
    ctx.fillStyle = this.fibre;
    trace(outer);
    ctx.fill();
    ctx.fillStyle = paper.base;
    trace(inner);
    ctx.fill();
    if (paper.print === 'plain') return;
    const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
    ctx.save();
    trace(inner);
    ctx.clip();
    printPaper(pen, paper, [Math.min(...xs) - 0.03, Math.min(...ys) - 0.03, Math.max(...xs) + 0.03, Math.max(...ys) + 0.03]);
    ctx.restore();
  }
  oval(paper: Paper, x: number, y: number, rx: number, ry = rx, turn = 0, edge = 1) {
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    this.piece(paper, Array.from({ length: 8 }, (_, i): Dot => {
      const [a, b] = [Math.cos((i / 8) * TAU) * rx, Math.sin((i / 8) * TAU) * ry];
      return [x + a * cos - b * sin, y + a * sin + b * cos];
    }), true, edge);
  }
  sheet(paper: Paper, x: number, y: number, w: number, h: number, edge = 1) {
    this.piece(paper, [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], false, edge);
  }
  /** An arm or a handle: a bent strip with its own width at each point */
  strip(paper: Paper, points: readonly Dot[], widths: readonly number[], edge = 0.8) {
    const spots = sampleLimb(points, widths, points.length > 2 ? 3 : 1);
    const last = spots.length - 1;
    const side = (sign: number) => spots.map(([x, y, w], i): Dot => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      const heading = Math.atan2(b[1] - a[1], b[0] - a[0]);
      return [x + Math.sin(heading) * w * sign, y - Math.cos(heading) * w * sign];
    });
    this.piece(paper, [...side(1), ...side(-1).reverse()], true, edge);
  }
}

// ── The kitchen. One unit is a little less than half of the picture's height. ─────────

interface Kitchen {
  look: Look;
  /** Paper with a print, by number; it stands out from what lies below it */
  paper: (roll: number, below?: string, print?: Print) => Paper;
  plain: (color: string) => Paper;
  dark: string;
}

const HAND: readonly Dot[] = [[-0.34, 1.05], [-0.5, 0.35], [-0.92, -0.26], [-0.74, -0.46], [-0.34, -0.04], [-0.46, -0.82], [-0.2, -0.9], [-0.08, -0.14], [0, -1.04], [0.27, -1.04], [0.2, -0.12], [0.5, -0.86], [0.74, -0.74], [0.5, 0.1], [0.98, -0.12], [1.12, 0.1], [0.56, 0.66], [0.34, 1.05]];
const FIST: readonly Dot[] = [[-0.4, 0.9], [-0.7, 0.2], [-0.62, -0.42], [-0.1, -0.62], [0.5, -0.52], [0.74, 0], [0.42, 0.9]];
/** Signs that belong to no alphabet: lists of strokes in a box from -1 to 1 */
const SIGNS: readonly (readonly (readonly Dot[])[])[] = [
  [[[-0.6, 0.5], [-0.5, -0.5], [0.3, -0.6], [0.5, 0.1], [0, 0.3], [-0.1, -0.1]], [[0.4, 0.7], [0.7, 0.6]]],
  [[[-0.7, 0.1], [-0.4, -0.5], [-0.05, 0], [0.3, -0.5], [0.7, 0.1]], [[-0.3, 0.6], [-0.26, 0.64]], [[0.3, 0.6], [0.34, 0.64]]],
  [[[-0.3, 0.1], [0, -0.25], [0.3, 0.1], [0, 0.4], [-0.3, 0.1]], [[-0.6, -0.5], [-0.75, -0.7]], [[0.05, -0.65], [0.05, -0.85]], [[0.6, -0.4], [0.8, -0.6]]],
  [[[-0.6, 0.1], [0, -0.6], [0.6, 0.1], [0, 0.6], [-0.6, 0.1]], [[0, 0], [0.05, 0.05]], [[0.5, -0.7], [0.8, -0.8]]],
];

function sign(tear: Tearer, kitchen: Kitchen, x: number, y: number, size: number, roll: number, turn: number) {
  tear.within(x, y, size, (bit) => {
    const paper = kitchen.paper(roll * 7.3, undefined, 'plain');
    bit.piece(paper, [[-1, -0.9], [0.9, -1.05], [1.05, 0.9], [-0.85, 1]], false);
    const tone = distinct(paper.base, [kitchen.look.ink, kitchen.look.pale]);
    for (const stroke of pick(SIGNS, roll)) bit.pen.curve(tone, 0.24, stroke);
  }, turn);
}

/** Pots and pans stand on y = 0 */
function pot(tear: Tearer, kitchen: Kitchen, x: number, w: number, h: number, roll: number, soup: string, more: (tear: Tearer) => void = () => undefined) {
  tear.within(x, 0, 1, (t) => {
    const body = kitchen.paper(roll * 9);
    for (const s of [-1, 1]) t.strip(kitchen.plain(kitchen.dark), [[s * w * 0.48, -h * 0.66], [s * w * 0.68, -h * 0.72], [s * w * 0.64, -h * 0.42], [s * w * 0.48, -h * 0.4]], [0.018, 0.018, 0.018, 0.018], 0.4);
    t.oval(kitchen.plain(kitchen.dark), 0, -h, w * 0.54, w * 0.15, 0, 0.7);
    t.oval(kitchen.plain(soup), 0, -h + 0.008, w * 0.47, w * 0.11, 0, 0.3);
    more(t);
    t.piece(body, [[-w * 0.52, -h], [-w * 0.3, -h + w * 0.1], [0, -h + w * 0.13], [w * 0.3, -h + w * 0.1], [w * 0.52, -h], [w * 0.5, -h * 0.4], [w * 0.42, -0.01], [0, 0.02], [-w * 0.42, -0.01], [-w * 0.5, -h * 0.4]]);
  });
}

function carrot(tear: Tearer, kitchen: Kitchen, x: number, y: number, size: number, turn: number) {
  const { look } = kitchen;
  tear.within(x, y, size, (t) => {
    for (const a of [-0.5, 0, 0.5]) t.oval({ ...kitchen.plain(near(look, 135, 0.42)), print: 'stripes', mark: near(look, 135, 0.3), step: 0.12 }, Math.sin(a) * 0.4, -0.72 - Math.cos(a) * 0.2, 0.1, 0.32, a);
    t.piece({ ...kitchen.plain(near(look, 24, 0.56)), print: 'zigzag', mark: near(look, 14, 0.42), step: 0.22 }, [[-0.26, -0.5], [0, -0.6], [0.26, -0.5], [0.2, 0], [0, 0.9], [-0.18, 0]]);
  }, turn);
}

function fish(tear: Tearer, kitchen: Kitchen, x: number, y: number, size: number, roll: number, turn = 0) {
  const { look } = kitchen;
  tear.within(x, y, size, (t) => {
    const body = kitchen.paper(roll * 5 + 1, undefined, 'stripes');
    const tail = kitchen.paper(roll * 5 + 2.4, body.base, 'checks');
    t.piece({ ...tail, step: 0.13 }, [[0.6, 0], [1.16, -0.44], [1.02, 0], [1.16, 0.44]], false);
    t.piece(kitchen.paper(roll * 3 + 3, body.base), [[-0.2, -0.3], [0.05, -0.62], [0.42, -0.24]]);
    t.piece({ ...body, turn: 1.57, step: 0.2 }, [[-0.92, 0.02], [-0.5, -0.34], [0.1, -0.38], [0.72, -0.08], [0.72, 0.08], [0.1, 0.38], [-0.5, 0.34]]);
    t.piece(kitchen.paper(roll * 3 + 5, body.base, 'dots'), [[-0.98, 0.02], [-0.62, -0.32], [-0.4, 0], [-0.62, 0.32]]);
    t.oval(kitchen.plain(look.pale), -0.66, -0.08, 0.1, 0.1, 0, 0.3);
    t.pen.disc(look.ink, -0.67, -0.07, 0.05);
    t.pen.curve(look.ink, 0.04, [[-0.95, 0.06], [-0.82, 0.12], [-0.74, 0.08]]);
  }, turn);
}

/** An eye that looks out of the pan */
function eyePan(tear: Tearer, kitchen: Kitchen, x: number, roll: number) {
  const { look } = kitchen;
  tear.within(x, -0.1, 1, (t) => {
    t.strip(kitchen.paper(roll * 4, undefined, 'stripes'), [[0.2, -0.02], [0.52, -0.1]], [0.03, 0.036]);
    t.oval(kitchen.plain(kitchen.dark), 0, 0, 0.26, 0.17);
    t.oval(kitchen.plain(look.pale), 0, -0.02, 0.2, 0.115);
    t.oval({ ...kitchen.plain(near(look, 200, 0.5)), print: 'stripes', mark: near(look, 170, 0.34), step: 0.04, turn: 0.7 }, 0.02, -0.03, 0.08, 0.08, 0, 0.4);
    t.pen.disc(look.ink, 0.03, -0.035, 0.04);
    t.pen.disc(look.pale, 0.015, -0.055, 0.014);
    for (let i = 0; i < 6; i++) t.strip(kitchen.plain(look.ink), [polar(0.17, -2.5 + i * 0.37, 0, 0.02), polar(0.26, -2.56 + i * 0.4, 0, 0.02)], [0.014, 0.004], 0.25);
  });
}

type Task = 'stir' | 'fish' | 'salt' | 'pan' | 'chop' | 'cake' | 'glue' | 'taste';
const TASKS: readonly Task[] = ['stir', 'salt', 'fish', 'pan', 'cake', 'chop', 'glue', 'taste'];

/** A cook behind the table, whose top is at y = 0 */
function cook(tear: Tearer, kitchen: Kitchen, task: Task, own: readonly number[]) {
  const { look, paper, plain, dark } = kitchen;
  const { pen } = tear;
  const skin = pick(look.skins, own[0]);
  const other = look.skins[(look.skins.indexOf(skin) + 1 + Math.floor(own[1] * 2)) % look.skins.length];
  const cloth = paper(own[2] * 11, skin);
  const sleeve = paper(own[3] * 11 + 1, cloth.base);
  const wide = 0.19 + own[4] * 0.07;
  const tall = 0.2 + own[5] * 0.06;
  const lean = (own[6] - 0.5) * 0.4;
  const [hx, hy] = [lean * 0.5, -0.45 - tall];
  const hand = (x: number, y: number, size: number, turn: number, shape = FIST, mirror = false) => tear.within(x, y, size, (t) => t.piece(plain(skin), shape, true, 0.6), turn, mirror);

  // The far arm, the body and the apron
  tear.strip(sleeve, [[-0.17, -0.36], [-0.34, -0.22], [-0.3, -0.08]], [0.062, 0.058, 0.05]);
  hand(-0.29, -0.04, 0.066, 2.9);
  tear.piece(cloth, [[-0.12, -0.46], [0.12, -0.46], [0.24, -0.36], [0.22, 0.02], [-0.22, 0.02], [-0.24, -0.36]]);
  tear.piece(paper(own[7] * 5 + 2, cloth.base, 'plain'), [[-0.1, -0.33], [0.1, -0.33], [0.14, 0.02], [-0.14, 0.02]], false);
  tear.strip(paper(own[8] * 9, skin, own[8] < 0.5 ? 'dots' : 'checks'), [[-0.14, -0.43], [0, -0.38], [0.14, -0.43]], [0.026, 0.045, 0.026], 0.6);

  // A head out of two papers that do not quite meet
  tear.within(hx, hy, 0.84 + own[22] * 0.34, (t) => {
    const hair = pick(look.hairs, own[9]);
    for (const s of [-1, 1]) {
      t.oval(plain(hair), s * wide * 0.86, 0.01, 0.055, 0.11, 0, 0.6);
      t.oval(plain(s < 0 ? skin : other), s * wide * 1.02, 0.03, 0.035, 0.05, 0, 0.5);
    }
    const shape: Dot[] = own[10] < 0.34 ? [[0, -tall], [wide * 0.9, -tall * 0.7], [wide * 0.86, tall * 0.2], [wide * 0.5, tall * 0.9], [0, tall * 1.04], [-wide * 0.5, tall * 0.9], [-wide * 0.86, tall * 0.2], [-wide * 0.9, -tall * 0.7]]
      : own[10] < 0.67 ? [[0, -tall * 0.94], [wide * 0.62, -tall * 0.8], [wide * 0.92, tall * 0.1], [wide * 1.02, tall * 0.66], [0, tall * 1.02], [-wide * 1.02, tall * 0.66], [-wide * 0.92, tall * 0.1], [-wide * 0.62, -tall * 0.8]]
        : [[0, -tall], [wide * 0.8, -tall * 0.72], [wide, 0], [wide * 0.72, tall * 0.72], [0, tall], [-wide * 0.72, tall * 0.72], [-wide, 0], [-wide * 0.8, -tall * 0.72]];
    t.piece(plain(skin), shape);
    const split = (own[11] - 0.4) * wide * 0.5;
    t.piece({ ...plain(other), print: 'halftone', mark: lerpColor(other, look.ink, 0.13), step: 0.03 }, [[split, -tall * 0.96], ...shape.slice(1, 4), [split + 0.02, tall]], true, 0.6);
    // Two eyes that come from different pages
    const eyes = tall * -0.12;
    const [big, small] = [0.05 + own[12] * 0.014, 0.03 + own[13] * 0.01];
    const flip = own[14] < 0.5 ? 1 : -1;
    const iris = near(look, own[12] * 360, 0.62);
    for (const s of [-1, 1]) {
      const r = s === flip ? big : small;
      const x = s * wide * 0.44;
      t.oval(plain(lerpColor(iris, look.pale, 0.35)), x, eyes, r * 1.25, r * 0.86, s * 0.1, 0.4);
      t.pen.disc(look.ink, x + r * 0.15, eyes + r * 0.12, r * 0.52);
      t.pen.curve(look.ink, 0.013, [[x - r * 1.35, eyes + r * 0.1], [x, eyes - r * 0.9], [x + r * 1.35, eyes + r * 0.1]]);
      t.strip(plain(hair), [[x - r * 1.3, eyes - r * 1.7 + s * 0.012], [x + r * 1.3, eyes - r * 1.8 - s * 0.016]], [0.012, 0.016], 0.4);
    }
    t.piece(paper(own[15] * 7, skin, 'plain'), [[-0.01, eyes - 0.01], [0.045 + own[4] * 0.02, tall * 0.34], [-0.05, tall * 0.36]], false, 0.5);
    if (own[16] < 0.36) t.piece(plain(hair), [[0, tall * 0.42], [0.09, tall * 0.4], [0.17, tall * 0.24], [0.11, tall * 0.6], [0, tall * 0.54], [-0.11, tall * 0.6], [-0.17, tall * 0.24], [-0.09, tall * 0.4]], true, 0.6);
    else {
      const lips = near(look, 4, 0.36);
      t.piece(plain(distinct(skin, [lips, look.ink], 60)), [[-0.08, tall * 0.52], [0, tall * 0.58], [0.09, tall * 0.48], [0.03, tall * 0.76], [-0.04, tall * 0.76]], true, 0.4);
    }
    // The hat
    const white = own[17] < 0.62 ? { ...plain(look.pale), print: 'stripes' as Print, mark: lerpColor(look.pale, look.ink, 0.13), step: 0.05, turn: 1.57 } : paper(own[17] * 12, other);
    const high = 0.17 + own[18] * 0.08;
    const band = () => t.strip(paper(own[19] * 8 + 3, white.base, 'plain'), [[-wide * 0.84, -tall * 0.72], [0, -tall * 0.64], [wide * 0.84, -tall * 0.72]], [0.03, 0.03, 0.03], 0.6);
    const cloth2 = paper(own[17] * 12, other);
    if (own[21] < 0.5) {
      t.piece(white, [[-wide * 0.8, -tall * 0.72], [-wide * 0.86, -tall - high * 0.4], [-wide * 1.1, -tall - high * 0.8], [-wide * 0.5, -tall - high * 1.1], [0, -tall - high * 0.98], [wide * 0.55, -tall - high * 1.12], [wide * 1.12, -tall - high * 0.72], [wide * 0.86, -tall - high * 0.36], [wide * 0.8, -tall * 0.72]]);
      band();
    } else if (own[21] < 0.66) {
      // A chimney of a hat that bends
      t.piece(white, [[-wide * 0.8, -tall * 0.7], [-wide * 0.7, -tall - high * 0.7], [-wide * 0.3, -tall - high * 1.5], [wide * 0.5, -tall - high * 1.62], [wide * 0.9, -tall - high * 1.1], [wide * 0.62, -tall - high * 0.6], [wide * 0.8, -tall * 0.7]]);
      band();
    } else if (own[21] < 0.84) {
      // A knotted scarf over the hair
      t.piece(cloth2, [[wide * 0.8, -tall * 0.82], [wide * 1.5, -tall * 1.2], [wide * 1.36, -tall * 0.7], [wide * 1.5, -tall * 0.36]]);
      t.piece(cloth2, [[-wide * 1.02, -tall * 0.3], [-wide * 0.96, -tall * 0.9], [0, -tall * 1.32], [wide * 0.96, -tall * 0.9], [wide * 1.02, -tall * 0.3], [wide * 0.5, -tall * 0.62], [-wide * 0.5, -tall * 0.62]]);
    } else {
      // Hair in a tower, with a spoon in it
      t.strip(paper(own[18] * 9, hair, 'plain'), [[-wide * 0.9, -tall * 1.6], [wide * 0.9, -tall * 1.2]], [0.014, 0.014], 0.4);
      for (const [x, y, r] of [[-0.5, -0.82, 0.075], [0.5, -0.82, 0.075], [0, -1, 0.1], [-0.1, -1.36, 0.09], [0.1, -1.68, 0.06]]) t.oval({ ...plain(hair), print: 'waves', mark: light(look, hair, 0.25), step: 0.035 }, x * wide, y * tall, r * 1.15, r, 0, 0.7);
    }
  }, lean);

  // What the cook does
  const reach = (elbowAt: Dot, to: Dot) => tear.strip(sleeve, [[0.18, -0.37], elbowAt, to], [0.066, 0.06, 0.05]);
  const spoon = (from: Dot, to: Dot, bowl = 0.045) => {
    tear.strip(paper(own[8] * 7 + 4, undefined, 'plain'), [from, to], [0.012, 0.015], 0.4);
    tear.oval(plain(near(look, 40, 0.66)), to[0], to[1], bowl, bowl * 0.8, 0, 0.5);
  };
  const soup = near(look, own[3] < 0.5 ? 14 : 46, 0.62);
  if (task === 'stir') {
    spoon([0.36, -0.5], [0.14, -0.22]);
    pot(tear, kitchen, 0.1, 0.42, 0.22, own[13], soup, (t) => [0, 1, 2].forEach((i) => sign(t, kitchen, -0.12 + i * 0.12, -0.23 - (i % 2) * 0.03, 0.042, wrap(own[14] + i * 0.29, 1), i - 0.7)));
    reach([0.42, -0.34], [0.38, -0.47]);
    hand(0.36, -0.5, 0.07, 0.3);
    [0, 1, 2].forEach((i) => sign(tear, kitchen, 0.0 + i * 0.13, -0.36 - i * 0.1 - (i % 2) * 0.06, 0.034, wrap(own[15] + i * 0.31, 1), i));
  } else if (task === 'salt') {
    pot(tear, kitchen, 0.02, 0.36, 0.15, own[13], soup);
    reach([0.5, -0.5], [0.46, -0.68]);
    for (let i = 0; i < 12; i++) pen.disc(i % 3 ? look.pale : look.ink, 0.2 + wrap(i * 0.37, 1) * 0.22 - (i / 12) * 0.2, -0.36 + (i / 12) * 0.2, Math.max(0.009, 1.1 / pen.pixel));
    tear.within(0.37, -0.5, 0.18, (t) => t.piece(plain(skin), HAND, true, 0.6), 3.5);
  } else if (task === 'fish') {
    tear.sheet(paper(own[14] * 6, undefined, 'lines'), -0.34, -0.08, 0.72, 0.1);
    fish(tear, kitchen, 0.02, -0.17, 0.3, own[13], own[14] < 0.5 ? 0.08 : -0.08);
    reach([0.42, -0.3], [0.32, -0.34]);
    spoon([0.32, -0.38], [0.1, -0.52], 0.05);
    hand(0.31, -0.38, 0.072, -0.6);
  } else if (task === 'pan') {
    eyePan(tear, kitchen, -0.02, own[13]);
    reach([0.52, -0.34], [0.46, -0.24]);
    hand(0.45, -0.19, 0.072, 3.2);
  } else if (task === 'cake') {
    tear.oval(plain(look.pale), 0.04, -0.02, 0.27, 0.05, 0, 0.6);
    for (const k of [0, 1, 2]) tear.sheet(paper(own[13] * 7 + k * 2.3), -0.17 + k * 0.045, -0.13 - k * 0.1, 0.42 - k * 0.09, 0.1);
    tear.oval(plain(near(look, 2, 0.45)), 0.04, -0.37, 0.036, 0.036, 0, 0.5);
    reach([0.44, -0.42], [0.36, -0.52]);
    hand(0.33, -0.55, 0.074, -0.3);
    for (let i = 0; i < 7; i++) pen.disc(near(look, i * 70, 0.56), 0.16 + wrap(i * 0.41, 1) * 0.14, -0.47 + i * 0.03, Math.max(0.011, 1.2 / pen.pixel));
  } else if (task === 'chop') {
    tear.sheet(paper(own[14] * 6 + 2, undefined, 'lines'), -0.36, -0.07, 0.74, 0.09);
    carrot(tear, kitchen, -0.1, -0.12, 0.19, -1.5);
    for (const k of [0, 1, 2]) tear.oval(plain(near(look, 24, 0.6)), 0.16 + k * 0.08, -0.08 - (k % 2) * 0.03, 0.036, 0.036, 0, 0.5);
    reach([0.42, -0.3], [0.28, -0.3]);
    tear.sheet({ ...plain(lerpColor(look.pale, look.ink, 0.25)), print: 'halftone', mark: lerpColor(look.pale, look.ink, 0.5), step: 0.024 }, 0.0, -0.33, 0.19, 0.12);
    hand(0.25, -0.31, 0.072, -1.4);
  } else if (task === 'glue') {
    pot(tear, kitchen, -0.04, 0.24, 0.17, own[13], look.pale);
    reach([0.46, -0.44], [0.36, -0.56]);
    tear.strip(paper(own[8] * 9, undefined, 'plain'), [[0.3, -0.66], [0.1, -0.34]], [0.014, 0.014], 0.4);
    tear.sheet({ ...plain(dark), print: 'stripes', mark: look.pale, step: 0.03, turn: 1.57 }, 0.03, -0.36, 0.11, 0.1);
    pen.limb(lerpColor(look.pale, look.bg, 0.12), [[0.08, -0.26], [0.06, -0.16]], [0.02, 0.028], 0.006);
    hand(0.32, -0.6, 0.074, -0.4);
  } else {
    pot(tear, kitchen, -0.14, 0.32, 0.2, own[13], soup);
    reach([0.46, -0.3], [0.38, -0.42]);
    spoon([0.4, -0.46], [hx + wide * 0.55, hy + tall * 0.95], 0.05);
    hand(0.38, -0.46, 0.072, 0.4);
  }
  if (own[20] < 0.5) carrot(tear, kitchen, 0.42, -0.06, 0.12, 1.3 + own[20]);
}

// scheme-mode: semantic — bg for the walls, foregrounds for the papers, the lightest tone for torn edges
export const tornMagazineCooks: PatternGenerator = {
  name: 'torn-magazine-cooks',
  displayName: 'Torn Magazine Cooks',
  description:
    'Cooks of torn printed paper cook with torn paper: a soup of invented signs, a fish with stripes and a checked tail, a hand far too large that salts, an eye in the frying pan, and glue that is still wet.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const paperSize = getParam(options, paramDefs, 'paperSize');
    const tearing = getParam(options, paramDefs, 'tearing');
    const amount = getParam(options, paramDefs, 'kitchen');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.46, 84) * paperSize;
    const [slideX, slideY, firstTask, step, hues] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const tearAt = forkPlaces(rand);
    const wallAt = forkPlaces(rand);

    const brights = look.single ? [...look.brights, toned(look, look.brights[0], 0.5)] : look.brights;
    const dark = lerpColor(ink, pale, 0.12);
    const plain = (color: string): Paper => ({ print: 'plain', base: color, mark: color, step: 0.05, turn: 0 });
    const kitchen: Kitchen = {
      look,
      dark,
      plain,
      paper: (roll, below, print) => {
        const at = Math.floor(roll * 3 + hues * 7);
        const base = brights[wrap(at, brights.length)];
        const chosen = below === undefined ? base : distinct(below, [base, ...brights.slice(at % brights.length), ...brights, pale, ink], 90);
        const mark = distinct(chosen, [brights[wrap(at * 3 + 2, brights.length)], wrap(at, 2) ? pale : ink, pale, ink], 110);
        return { print: print ?? PRINTS[1 + wrap(Math.floor(roll * 5.7), PRINTS.length - 1)], base: chosen, mark, step: 0.05 + wrap(roll * 0.37, 1) * 0.035, turn: wrap(roll * 1.9, 1) * 1.6 };
      },
    };
    const fibre = lerpColor(pale, '#ffffff', night ? 0.2 : 0.5);
    const shadow = withAlpha(ink, 0.38);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [0.98, 1.16];
    const offX = (slideX - 0.5) * across;
    const offY = 0.36 + (slideY - 0.5) * 0.3;
    const stride = pick([1, 3, 5, 7], step);

    for (let row = Math.floor((-halfY - offY) / down); row * down + offY - 1.05 < halfY; row++) {
      const y = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const from = Math.floor((-halfX - shift) / across) - 1;
      const to = Math.ceil((halfX - shift) / across) + 1;
      // Walls of large quiet sheets
      pen.flat(lerpColor(bg, brights[wrap(row, brights.length)], 0.2), -halfX - 0.1, y - down + 0.2, halfX * 2 + 0.2, down);
      for (let col = from; col <= to; col++) {
        const own = rolls(wallAt(row, col), 6);
        const tear = new Tearer(pen, tearAt(row, col, 1), 0.024 * tearing, lerpColor(bg, fibre, night ? 0.55 : 1), shadow);
        const base = lerpColor(bg, brights[wrap(col * 2 + row + Math.floor(own[0] * 2), brights.length)], night ? 0.3 : 0.34);
        const x = shift + (col + own[1] * 0.3) * across;
        tear.sheet({ print: PRINTS[1 + Math.floor(own[2] * 14)], base, mark: lerpColor(base, wrap(col, 2) ? pale : bg, 0.32), step: 0.1 + own[3] * 0.08, turn: own[4] * 1.5 }, x, y - down + 0.1 + own[5] * 0.12, across * 0.92, down, 1.4);
      }
      // Tools on a line
      const rail = y - 0.99;
      for (let col = from; col <= to; col++) {
        const own = rolls(wallAt(row, col, 5), 5);
        if (own[0] > amount) continue;
        const tear = new Tearer(pen, tearAt(row, col, 2), 0.012 * tearing, fibre, shadow);
        const x = shift + (col + 0.5) * across + (own[1] - 0.5) * 0.1;
        tear.within(x, rail + 0.24, 1, (t) => {
          const paper = kitchen.paper(own[2] * 9, bg);
          if (own[3] < 0.3) {
            t.strip(paper, [[0, -0.1], [0, 0.2]], [0.014, 0.018], 0.6);
            t.oval(kitchen.paper(own[4] * 9 + 2, bg), 0, 0.27, 0.075, 0.06);
          } else if (own[3] < 0.55) {
            t.strip(kitchen.plain(dark), [[0, -0.1], [0, 0.12]], [0.016, 0.02], 0.6);
            t.oval(paper, 0, 0.24, 0.12);
          } else if (own[3] < 0.8) for (const k of [-1, 0, 1]) carrot(t, kitchen, k * 0.08, 0.1 + (k ? 0 : 0.05), 0.12, k * -0.3);
          else fish(t, kitchen, 0, 0.12, 0.15, own[4], -1.45);
        }, (own[1] - 0.5) * 0.3);
      }
      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col), 23);
        const tear = new Tearer(pen, tearAt(row, col, 3), 0.015 * tearing, fibre, shadow);
        const task = TASKS[wrap((col + row * 3) * stride + Math.floor(firstTask * 8), 8)];
        tear.within(shift + col * across, y + (own[5] - 0.5) * 0.03, 1.04, (t) => cook(t, kitchen, task, own), 0, own[19] < 0.5);
      }
      // The table edge, in strips that overlap
      for (let col = from; col <= to; col++) {
        const own = rolls(wallAt(row, col, 9), 4);
        const tear = new Tearer(pen, tearAt(row, col, 4), 0.02 * tearing, fibre, shadow);
        const paper = kitchen.paper(row * 2.3 + (own[0] < 0.6 ? 0 : 1 + own[1]), undefined, own[0] < 0.6 ? 'checks' : 'gingham');
        tear.sheet({ ...paper, step: 0.075, turn: 0 }, shift + (col - 0.55) * across, y - 0.012, across * 1.12, 0.17);
        // Glue that is still wet
        if (own[2] < amount) {
          const gx = shift + (col - 0.3 + own[3] * 0.6) * across;
          const wet = lerpColor(pale, bg, night ? 0.1 : 0.05);
          pen.form(withAlpha(wet, 0.86), (c) => traceSmooth(c, [[gx - 0.13, y + 0.004], [gx, y - 0.008], [gx + 0.13, y + 0.006], [gx + 0.125, y + 0.05], [gx + 0.1, y + 0.115], [gx + 0.07, y + 0.05], [gx + 0.03, y + 0.045], [gx + 0.004, y + 0.145], [gx - 0.03, y + 0.05], [gx - 0.07, y + 0.05], [gx - 0.09, y + 0.09], [gx - 0.12, y + 0.05]]), 0.007, withAlpha(ink, 0.5));
          pen.line('#ffffff', 0.012, [gx - 0.08, y + 0.022], [gx + 0.02, y + 0.018]);
        }
      }
    }
    ctx.restore();
  },
};
