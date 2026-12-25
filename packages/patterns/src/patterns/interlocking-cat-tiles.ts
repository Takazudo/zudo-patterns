import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'catSize', label: 'Cat Size', type: 'slider', min: 0.85, max: 1.25, step: 0.01, defaultValue: 1 },
  { key: 'coats', label: 'Coats', type: 'slider', min: 0.1, max: 1, step: 0.01, defaultValue: 0.85 },
  { key: 'mischief', label: 'Mischief', type: 'slider', min: 0, max: 1, step: 0.01, defaultValue: 0.6 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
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
/** A corner point ends one smooth run and starts the next */
type Mark = readonly [x: number, y: number, corner?: 1];

function smoothRuns(marks: readonly Mark[]): Dot[] {
  const result: Dot[] = [];
  let run: Dot[] = [];
  marks.forEach(([x, y, corner], i) => {
    run.push([x, y]);
    if ((!corner || i === 0) && i < marks.length - 1) return;
    result.push(...sampleLimb(run, [1], RUN).slice(result.length ? 1 : 0).map(([a, b]): Dot => [a, b]));
    run = [[x, y]];
  });
  return result;
}

// Four kinds of edge, all shared by two cats. A walking cat fills one unit of its row:
// `BACKS` run over its tail, back and head, `CHEST` is its front and the rump of the next
// one, `BELLIES` run along feet and belly and are also the head of the cat below.
const RUN = 6;
const ROW = 1.45;
const TIP = 4;
const CHEST = smoothRuns([[1, -0.86], [1.03, -0.72], [1.0, -0.6], [0.935, -0.51], [0.915, -0.4], [0.94, -0.26], [0.985, -0.13], [1, -0.04]]);
const TAIL: readonly Mark[] = [[0, -0.86], [-0.03, -0.98], [-0.02, -1.1], [0.045, -1.18], [0.11, -1.14], [0.1, -1.06]];
const BACKS = [
  // Level, arched, hollow, and with the ears turned out
  smoothRuns([...TAIL, [0.075, -1.0], [0.09, -0.88], [0.16, -0.79], [0.3, -0.755], [0.44, -0.755], [0.55, -0.79], [0.59, -0.88], [0.61, -1.12, 1], [0.71, -0.99], [0.8, -0.98], [0.89, -0.99], [0.985, -1.12, 1], [1, -0.86]]),
  smoothRuns([...TAIL, [0.07, -1.0], [0.095, -0.92], [0.17, -0.89], [0.29, -0.9], [0.42, -0.875], [0.54, -0.83], [0.585, -0.89], [0.615, -1.1, 1], [0.71, -0.98], [0.8, -0.965], [0.89, -0.98], [0.98, -1.1, 1], [1, -0.86]]),
  smoothRuns([...TAIL, [0.075, -0.98], [0.085, -0.84], [0.17, -0.74], [0.31, -0.69], [0.45, -0.7], [0.56, -0.77], [0.59, -0.88], [0.6, -1.14, 1], [0.7, -1.01], [0.8, -1.0], [0.9, -1.01], [0.99, -1.14, 1], [1, -0.86]]),
  smoothRuns([...TAIL, [0.08, -1.0], [0.09, -0.88], [0.16, -0.8], [0.3, -0.77], [0.44, -0.765], [0.54, -0.8], [0.565, -0.9], [0.555, -1.06, 1], [0.68, -0.985], [0.79, -0.975], [0.89, -0.99], [0.985, -1.12, 1], [1, -0.86]]),
];
const FEET_LEFT: readonly Mark[] = [[0, -0.04], [0.03, 0], [0.1, 0.03], [0.24, 0.025], [0.295, -0.02], [0.25, -0.07]];
const FEET_RIGHT: readonly Mark[] = [[0.735, -0.07], [0.74, 0], [0.8, 0.03], [0.92, 0.028], [0.985, 0], [1, -0.04]];
const BELLIES = [
  smoothRuns([...FEET_LEFT, [0.232, -0.16], [0.25, -0.27], [0.285, -0.36], [0.3, -0.5, 1], [0.4, -0.42], [0.5, -0.41], [0.6, -0.42], [0.7, -0.5, 1], [0.72, -0.36], [0.752, -0.27], [0.76, -0.16], ...FEET_RIGHT]),
  smoothRuns([...FEET_LEFT, [0.232, -0.16], [0.248, -0.27], [0.27, -0.35], [0.275, -0.47, 1], [0.38, -0.415], [0.49, -0.415], [0.6, -0.435], [0.71, -0.525, 1], [0.727, -0.37], [0.752, -0.27], [0.76, -0.16], ...FEET_RIGHT]),
  smoothRuns([...FEET_LEFT, [0.23, -0.16], [0.246, -0.27], [0.262, -0.36], [0.25, -0.46, 1], [0.38, -0.43], [0.5, -0.425], [0.62, -0.43], [0.75, -0.46, 1], [0.738, -0.36], [0.754, -0.27], [0.76, -0.16], ...FEET_RIGHT]),
];
const EARS: readonly (readonly [Dot, Dot])[] = [[[-0.2, -0.5], [0.2, -0.5]], [[-0.225, -0.47], [0.21, -0.525]], [[-0.25, -0.46], [0.25, -0.46]]];
const HEAD_EARS: readonly (readonly [Dot, Dot])[] = [[[0.61, -1.12], [0.985, -1.12]], [[0.615, -1.1], [0.98, -1.1]], [[0.6, -1.14], [0.99, -1.14]], [[0.555, -1.06], [0.985, -1.12]]];

interface Fur {
  base: string;
  mark: string;
  mark2: string;
  soft: string;
  line: string;
  coat: number;
  dark: boolean;
}

interface Cat {
  walks: boolean;
  fur: Fur;
  outline: Dot[];
  ears: readonly [Dot, Dot];
  /** From the cat's own plane to the picture */
  to: (x: number, y: number) => Dot;
  mood: number;
  act: number;
  extra: number;
  tint: number;
}

const COATS = 9;

/** The plane of a cat around one point, bent the same way as its outline there */
function on(pen: Pen, cat: Cat, x: number, y: number, draw: (pen: Pen) => void, turn = 0) {
  const { ctx } = pen;
  const h = 0.05;
  const [o, r, l, d, u] = [cat.to(x, y), cat.to(x + h, y), cat.to(x - h, y), cat.to(x, y + h), cat.to(x, y - h)];
  ctx.save();
  ctx.transform((r[0] - l[0]) / 2 / h, (r[1] - l[1]) / 2 / h, (d[0] - u[0]) / 2 / h, (d[1] - u[1]) / 2 / h, ...o);
  if (turn) ctx.rotate(turn);
  draw(pen);
  ctx.restore();
}

function drawCoat(pen: Pen, cat: Cat) {
  const { fur, walks, to, extra } = cat;
  const { look } = pen;
  const blob = (color: string, ...points: Dot[]) => pen.blob(color, points.map((p) => to(...p)), 0);
  const band = (color: string, w: number, ...points: Dot[]) => {
    const spots = points.map((p) => to(...p));
    pen.limb(color, spots, spots.map((_, i) => w * (i === 0 || i === spots.length - 1 ? 0.45 : 1)), 0);
  };
  const socks = (color: string) => {
    if (walks) {
      blob(color, [-0.05, -0.12], [0.12, -0.15], [0.3, -0.1], [0.34, 0.08], [-0.05, 0.08]);
      blob(color, [0.68, -0.1], [0.84, -0.15], [1.05, -0.11], [1.05, 0.08], [0.68, 0.08]);
    } else {
      blob(color, [-0.75, -0.1], [-0.4, -0.06], [-0.34, 0.12], [-0.4, 0.3], [-0.75, 0.4]);
      blob(color, [0.8, -0.1], [0.52, -0.06], [0.46, 0.14], [0.47, 0.36], [0.6, 0.6], [0.9, 0.5]);
    }
  };
  const chest = (color: string) => {
    if (walks) blob(color, [0.8, -0.66], [0.98, -0.66], [0.99, -0.52], [0.93, -0.36], [0.84, -0.42], [0.76, -0.56]);
    else blob(color, [-0.13, -0.05], [0.13, -0.05], [0.18, 0.2], [0.14, 0.46], [0, 0.55], [-0.14, 0.46], [-0.18, 0.2]);
  };
  const blaze = (color: string) => {
    const [x, y] = walks ? [0.795, -0.78] : [0, -0.22];
    blob(color, [x, y - 0.17], [x + 0.045, y - 0.03], [x + 0.13, y + 0.07], [x + 0.08, y + 0.17], [x - 0.08, y + 0.17], [x - 0.13, y + 0.07], [x - 0.045, y - 0.03]);
  };
  const tailTip = (color: string) => walks && blob(color, [-0.08, -1.04], [0.03, -1.02], [0.15, -1.04], [0.16, -1.25], [-0.08, -1.25]);
  const body = walks ? { x: 0.42, y: -0.6 } : { x: 0.02, y: 0.28 };

  switch (fur.coat) {
    case 0:
      chest(fur.soft);
      socks(fur.soft);
      blaze(fur.soft);
      tailTip(fur.soft);
      break;
    case 1:
      // Tabby
      if (walks) {
        for (let k = 0; k < 6; k++) {
          const x = 0.15 + k * 0.075;
          band(fur.mark, 0.017, [x - 0.01, -0.95], [x + 0.02, -0.7], [x + (k % 2 ? 0.05 : 0.02), k % 2 ? -0.52 : -0.6]);
        }
        for (let k = 0; k < 3; k++) {
          band(fur.mark, 0.016, [-0.05, -0.96 - k * 0.075], [0.03, -0.985 - k * 0.07], [0.15, -0.96 - k * 0.07]);
          band(fur.mark, 0.014, [-0.05, -0.4 + k * 0.1], [0.06, -0.37 + k * 0.1], [0.15, -0.4 + k * 0.1]);
          band(fur.mark, 0.014, [1.02, -0.34 + k * 0.09], [0.9, -0.31 + k * 0.09], [0.82, -0.34 + k * 0.09]);
        }
      } else {
        for (const s of [-1, 1]) {
          for (let k = 0; k < 3; k++) {
            band(fur.mark, 0.016, [s * (0.3 + k * 0.1), -0.08], [s * (0.33 + k * 0.1), 0.06], [s * (0.3 + k * 0.1), 0.17]);
            band(fur.mark, 0.017, [s * 0.4, 0.3 + k * 0.1], [s * 0.2, 0.32 + k * 0.1], [s * 0.11, 0.29 + k * 0.1]);
          }
        }
      }
      for (const k of [-1, 0, 1]) {
        const [x, y] = walks ? [0.795, -0.9] : [0, -0.345];
        band(fur.mark, 0.014, [x + k * 0.055, y - 0.1], [x + k * 0.05, y - 0.02], [x + k * 0.035, y + (k ? 0.01 : 0.035)]);
        if (k) {
          band(fur.mark, 0.012, [x + k * 0.24, y + 0.11], [x + k * 0.17, y + 0.12], [x + k * 0.14, y + 0.135]);
          band(fur.mark, 0.012, [x + k * 0.24, y + 0.17], [x + k * 0.17, y + 0.175], [x + k * 0.14, y + 0.18]);
        }
      }
      break;
    case 2:
      // Calico
      if (walks) {
        blob(fur.mark, [0.1, -0.95], [0.34, -0.95], [0.38, -0.66], [0.24, -0.55], [0.08, -0.68]);
        blob(fur.mark2, [0.42, -0.72], [0.6, -0.76], [0.62, -0.52], [0.48, -0.42], [0.38, -0.52]);
        blob(fur.mark, [0.5, -1.2], [0.75, -1.2], [0.77, -0.86], [0.66, -0.74], [0.52, -0.8]);
        blob(fur.mark2, [0.86, -1.2], [1.1, -1.2], [1.1, -0.9], [0.92, -0.87]);
        blob(fur.mark2, [-0.1, -0.5], [0.14, -0.46], [0.18, -0.26], [-0.1, -0.22]);
        tailTip(fur.mark);
      } else {
        blob(fur.mark, [-0.4, -0.6], [-0.05, -0.6], [-0.03, -0.3], [-0.12, -0.2], [-0.36, -0.22]);
        blob(fur.mark2, [0.1, -0.6], [0.4, -0.6], [0.36, -0.3], [0.17, -0.33]);
        blob(fur.mark2, [-0.6, -0.1], [-0.3, -0.08], [-0.24, 0.12], [-0.4, 0.26], [-0.7, 0.3]);
        blob(fur.mark, [0.14, 0.1], [0.4, 0.02], [0.46, 0.22], [0.3, 0.44], [0.12, 0.36]);
        blob(fur.mark2, [-0.3, 0.44], [-0.1, 0.46], [-0.06, 0.75], [-0.34, 0.75]);
      }
      break;
    case 3:
      // Points: mask, feet and tail
      blob(fur.mark, ...(walks ? ([[0.715, -0.81], [0.795, -0.9], [0.875, -0.81], [0.89, -0.72], [0.795, -0.66], [0.7, -0.72]] as Dot[]) : ([[-0.085, -0.26], [0, -0.36], [0.085, -0.26], [0.105, -0.16], [0, -0.09], [-0.105, -0.16]] as Dot[])));
      socks(fur.mark);
      if (walks) blob(fur.mark, [-0.1, -0.86], [0.1, -0.9], [0.18, -1.04], [0.16, -1.25], [-0.1, -1.25]);
      for (const [x, y] of cat.ears) blob(fur.mark, [x - 0.1, y - 0.03], [x + 0.1, y - 0.03], [x + 0.06, y + 0.12], [x - 0.06, y + 0.12]);
      break;
    case 4:
      // Rings and spots of a wild cat
      for (let j = -5; j <= 5; j++) {
        for (let i = -6; i <= 6; i++) {
          const [x, y] = [body.x + (i + (j % 2 ? 0.5 : 0)) * 0.115, body.y + j * 0.095];
          if (walks ? x > 0.6 && y < -0.62 : Math.abs(x) < 0.24 && y < 0.02) continue;
          on(pen, cat, x, y, (spot) => {
            spot.disc(fur.mark, 0, 0, 0.034, 0.026, i + j);
            spot.disc(lerpColor(fur.base, fur.mark, 0.3), 0.004, 0, 0.015, 0.011, i + j);
          });
        }
      }
      for (const k of [-1.5, -0.5, 0.5, 1.5]) on(pen, cat, (walks ? 0.795 : 0) + k * 0.05, (walks ? -0.93 : -0.375) + Math.abs(k) * 0.01, (spot) => spot.disc(fur.mark, 0, 0, 0.014, 0.022));
      break;
    case 5:
      // Two halves
      if (walks) {
        blob(fur.mark, [0.795, -1.2], [1.1, -1.2], [1.1, -0.6], [0.795, -0.62]);
        blob(fur.mark, [-0.1, -1.3], [0.2, -1.3], [0.36, -0.74], [0.26, -0.44], [0.32, 0.1], [-0.1, 0.1]);
      } else {
        blob(fur.mark, [0, -0.6], [0.4, -0.6], [0.32, -0.04], [0, -0.02]);
        blob(fur.mark, [-0.8, -0.1], [-0.14, -0.05], [-0.06, 0.2], [-0.2, 0.42], [-0.1, 0.8], [-0.8, 0.8]);
      }
      break;
    case 6:
      // Marbled
      for (const [x, y, r] of (walks ? [[0.33, -0.6, 0.13], [0.1, -0.5, 0.09], [0.86, -0.36, 0.07]] : [[-0.28, 0.1, 0.1], [0.3, 0.16, 0.13], [0.0, 0.44, 0.1]])) {
        for (const k of [1, 0.45]) pen.curve(fur.mark, 0.022, Array.from({ length: 11 }, (_, i) => polar(x, y, r * (k + i * 0.02), i * 0.52 + extra * 6)).map((p) => to(...p)));
      }
      for (const k of [-1, 1]) band(fur.mark, 0.016, [(walks ? 0.795 : 0) + k * 0.03, walks ? -1.0 : -0.44], [(walks ? 0.795 : 0) + k * 0.05, walks ? -0.92 : -0.37], [(walks ? 0.795 : 0) + k * 0.1, walks ? -0.93 : -0.37]);
      tailTip(fur.mark);
      break;
    case 7:
      // One heart on the side
      on(pen, cat, walks ? 0.36 : 0.0, walks ? -0.61 : 0.3, (spot) => spot.form(fur.mark, (c) => {
        c.moveTo(0, 0.1);
        c.bezierCurveTo(-0.17, 0, -0.1, -0.13, 0, -0.055);
        c.bezierCurveTo(0.1, -0.13, 0.17, 0, 0, 0.1);
      }, 0));
      socks(fur.mark);
      tailTip(fur.mark);
      break;
    default:
      // Cap and saddle over pale fur
      if (walks) {
        blob(fur.mark, [0.05, -1.0], [0.6, -1.0], [0.6, -0.68], [0.42, -0.56], [0.2, -0.58], [0.04, -0.7]);
        blob(fur.mark, [0.5, -1.25], [1.08, -1.25], [1.08, -0.86], [0.9, -0.85], [0.795, -0.93], [0.69, -0.85], [0.52, -0.84]);
        tailTip(fur.mark);
      } else {
        blob(fur.mark, [-0.4, -0.6], [0.4, -0.6], [0.32, -0.26], [0.13, -0.27], [0, -0.37], [-0.13, -0.27], [-0.32, -0.26]);
        for (const s of [-1, 1]) blob(fur.mark, [s * 0.18, -0.02], [s * 0.42, -0.1], [s * 0.42, 0.16], [s * 0.26, 0.28], [s * 0.15, 0.16]);
      }
  }
  // Round shade below, under the chin and along the belly
  const shade = withAlpha(look.ink, fur.dark ? 0.2 : 0.11);
  if (walks) blob(shade, [0.24, -0.5], [0.5, -0.47], [0.76, -0.5], [0.74, -0.3], [0.24, -0.3]);
  else blob(shade, [-0.24, -0.12], [0, -0.03], [0.24, -0.12], [0.3, 0.02], [0, 0.09], [-0.3, 0.02]);
}

function drawFace(pen: Pen, cat: Cat, pink: string, iris: string, tip: string) {
  const { fur, mood, walks } = cat;
  const { look } = pen;
  const line = fur.line;
  const eye = (x: number, kind: 'open' | 'smile' | 'sleep' | 'wide' | 'half', glance = 0) => {
    if (kind === 'smile') pen.arc(line, 0.014, x, 0.012, 0.034, Math.PI * 1.1, Math.PI * 1.9);
    else if (kind === 'sleep') pen.arc(line, 0.014, x, -0.012, 0.034, Math.PI * 0.12, Math.PI * 0.88);
    else {
      const r = kind === 'wide' ? 0.046 : 0.04;
      pen.ball(iris, x, 0, r, r * 1.04, 0, 0.012);
      pen.disc(look.ink, x + glance * 0.014, 0.002, kind === 'wide' ? 0.026 : 0.019, r * 0.86);
      pen.disc(look.pale, x + glance * 0.014 + 0.01, -0.014, 0.01);
      if (kind === 'half') pen.form(fur.base, (c) => {
        c.arc(x, 0, r * 1.12, Math.PI, TAU);
        c.closePath();
      }, 0.01);
    }
  };
  // Muzzle
  const soft = fur.coat === 3 ? fur.mark : fur.soft;
  if (fur.coat !== 5) for (const s of [-1, 1]) pen.disc(soft, s * 0.032, 0.072, 0.044, 0.035);
  const kinds = (['open', 'smile', 'open', 'wide', 'open', 'sleep', 'half', 'smile'] as const);
  const kind = cat.act === 2 ? 'sleep' : kinds[mood % 8];
  const glance = mood % 8 === 0 ? 0 : mood % 8 === 2 ? 1 : -1;
  eye(-0.085, kind, glance);
  eye(0.085, mood % 8 === 4 && cat.act !== 2 ? 'smile' : kind, glance);
  if (mood % 8 === 6) for (const s of [-1, 1]) pen.line(line, 0.013, [s * 0.125, -0.07], [s * 0.05, -0.048]);
  const on = fur.coat === 5 ? fur.line : distinct(soft, [look.ink, look.pale], 200);
  if (cat.tint < 0.35 && kind !== 'sleep') {
    pen.blob(pink, [[-0.018, 0.092], [0.018, 0.092], [0.02, 0.125], [0, 0.138], [-0.02, 0.125]], 0.008);
  }
  pen.stroke(on, 0.0105, (c) => {
    c.moveTo(-0.044, 0.082);
    c.quadraticCurveTo(-0.02, 0.105, 0, 0.078);
    c.quadraticCurveTo(0.02, 0.105, 0.044, 0.082);
  });
  pen.poly(tip, [[-0.021, 0.042], [0.021, 0.042], [0, 0.066]], 0.012);
  if (!fur.dark) for (const s of [-1, 1]) pen.disc(withAlpha(pink, 0.5), s * 0.145, 0.055, 0.028, 0.018);
  pen.lines(withAlpha(fur.dark ? look.pale : look.ink, 0.75), 0.0055, [-1, 1].flatMap((s) => [0, 1, 2].map((k): [Dot, Dot] => [[s * 0.105, 0.062 + k * 0.014], [s * (walks ? 0.215 : 0.245), 0.03 + k * 0.034]])));
}

/** A paw with its toes, or with the pads turned to us */
function drawPaw(pen: Pen, cat: Cat, x: number, y: number, turn: number, pads?: string, r = 0.062) {
  const { fur } = cat;
  const sock = fur.coat === 0 ? fur.soft : fur.coat === 3 || fur.coat === 7 ? fur.mark : fur.base;
  on(pen, cat, x, y, (paw) => {
    paw.ball(sock, 0, 0, r, r * 0.86, 0, 0.013);
    if (pads) {
      paw.disc(pads, 0, r * 0.25, r * 0.42, r * 0.32);
      paw.dots(pads, r * 0.17, [[-r * 0.55, -r * 0.2], [-r * 0.2, -r * 0.48], [r * 0.2, -r * 0.48], [r * 0.55, -r * 0.2]]);
    } else paw.lines(distinct(sock, [paw.look.ink, paw.look.pale], 150), 0.01, [[[-r * 0.3, r * 0.3], [-r * 0.32, r * 0.72]], [[r * 0.3, r * 0.3], [r * 0.32, r * 0.72]]]);
  }, turn);
}

function drawToes(pen: Pen, cat: Cat, spots: readonly Dot[]) {
  const color = cat.fur.coat === 0 ? cat.fur.line === pen.look.pale ? pen.look.ink : cat.fur.line : cat.fur.coat === 3 || cat.fur.coat === 7 ? distinct(cat.fur.mark, [pen.look.ink, pen.look.pale], 150) : cat.fur.line;
  pen.lines(color, 0.011, spots.map(([x, y]) => [cat.to(x, y - 0.045), cat.to(x + 0.004, y)]));
}

function drawArm(pen: Pen, cat: Cat, points: readonly Dot[], w = 0.055) {
  const { fur, to } = cat;
  pen.limb(fur.coat === 5 || fur.coat === 8 ? fur.mark : fur.base, points.map((p) => to(...p)), [w * 1.15, w, w * 0.92], 0.014);
}

interface Things {
  pink: string;
  gold: string;
  yarn: string;
  milk: string;
  fish: string;
  leaf: string;
  collar: string;
}

function drawBow(pen: Pen, color: string, gold: string, bell: boolean) {
  if (bell) {
    pen.ball(gold, 0, 0.03, 0.036, 0.036, 0, 0.012);
    pen.line(deep(pen.look, gold, 0.7), 0.009, [-0.028, 0.032], [0.028, 0.032]);
    pen.disc(deep(pen.look, gold, 0.7), 0, 0.05, 0.008);
    return;
  }
  for (const s of [-1, 1]) pen.blob(color, [[0, 0.02], [s * 0.085, -0.035], [s * 0.1, 0.03], [s * 0.08, 0.075]], 0.012);
  pen.ball(light(pen.look, color, 0.3), 0, 0.022, 0.022, 0.024, 0, 0.01);
}

function drawToy(pen: Pen, kind: number, t: Things) {
  const { look } = pen;
  if (kind === 0) {
    // A ball of wool with its thread
    pen.curve(t.yarn, 0.014, [[0.06, 0.06], [0.15, 0.09], [0.13, 0.16], [0.22, 0.17], [0.27, 0.11]]);
    pen.ball(t.yarn, 0, 0, 0.09, 0.09, 0, 0.013);
    const thread = distinct(t.yarn, [light(look, t.yarn, 0.5), look.pale, look.ink], 70);
    for (const k of [-1, 0, 1]) {
      pen.curve(thread, 0.01, [[-0.07, k * 0.03 - 0.02], [0, k * 0.04 - 0.035], [0.075, k * 0.03]]);
      pen.curve(thread, 0.008, [[k * 0.03 - 0.02, 0.03], [k * 0.03, 0.055], [k * 0.02 + 0.02, 0.08]]);
    }
  } else if (kind === 1) {
    // A stolen fish
    pen.poly(t.fish, [[0.08, 0], [0.17, -0.06], [0.155, 0], [0.17, 0.06]], 0.013);
    pen.ball(t.fish, 0, 0, 0.11, 0.055, 0, 0.013);
    pen.arc(deep(look, t.fish, 0.55), 0.01, -0.09, 0, 0.05, -0.8, 0.8);
    pen.disc(look.pale, -0.075, -0.012, 0.016);
    pen.disc(look.ink, -0.077, -0.012, 0.008);
    for (const k of [0, 1, 2]) pen.arc(light(look, t.fish, 0.5), 0.008, -0.015 + k * 0.034, 0, 0.026, -1, 1);
  } else if (kind === 2) {
    // A cup of milk
    pen.arc(t.collar, 0.02, 0.085, 0, 0.034, -1.4, 1.4);
    pen.blob(t.collar, [[-0.085, -0.06], [0.085, -0.06], [0.07, 0.05], [0, 0.075], [-0.07, 0.05]], 0.013);
    pen.ball(t.milk, 0, -0.058, 0.086, 0.024, 0, 0.012);
    pen.dots(distinct(t.collar, [t.milk, t.gold, look.ink]), 0.012, [[-0.04, 0], [0, 0.02], [0.04, 0]]);
  } else if (kind === 3) {
    // A flower pulled out with its stalk
    pen.curve(t.leaf, 0.017, [[0.02, 0.15], [-0.01, 0.07], [0, 0]]);
    pen.blob(t.leaf, [[0, 0.1], [0.06, 0.05], [0.09, 0.08], [0.04, 0.12]], 0.01);
    for (let k = 0; k < 6; k++) pen.ball(t.pink, ...polar(0, -0.02, 0.055, k * 1.047), 0.032, 0.032, 0, 0.01);
    pen.disc(t.gold, 0, -0.02, 0.032);
  } else {
    // A slipper
    pen.blob(t.yarn, [[-0.13, 0.02], [-0.07, -0.055], [0.03, -0.04], [0.12, 0.0], [0.14, 0.05], [0, 0.06], [-0.12, 0.055]], 0.013);
    pen.blob(deep(look, t.yarn, 0.5), [[0.01, -0.028], [0.07, -0.012], [0.11, 0.02], [0.04, 0.02]], 0);
    pen.dots(t.gold, 0.02, [[-0.065, -0.012]]);
  }
}

function drawWalker(pen: Pen, cat: Cat, t: Things, busy: boolean) {
  const { fur, to, extra, act } = cat;
  const line = withAlpha(fur.line, fur.dark ? 0.6 : 0.72);
  const path = (...points: Dot[]) => pen.curve(line, 0.0125, points.map((p) => to(...p)));
  path([0.3, -0.6], [0.31, -0.46], [0.27, -0.36], [0.21, -0.3]);
  path([0.7, -0.56], [0.69, -0.47], [0.73, -0.36]);
  drawToes(pen, cat, [[0.17, 0.012], [0.23, 0.01], [0.86, 0.016], [0.92, 0.012]]);
  const catches = busy && act !== 3 && act !== 4;
  if (extra < 0.62 || catches) {
    pen.limb(t.collar, ([[0.6, -0.72], [0.68, -0.625], [0.8, -0.585], [0.95, -0.6]] as Dot[]).map((p) => to(...p)), [0.02, 0.023, 0.024, 0.02], 0.012);
    if (!catches) on(pen, cat, 0.8, -0.585, (spot) => drawBow(spot, t.collar, t.gold, extra < 0.34));
  }
  on(pen, cat, 0.795, -0.775, (face) => drawFace(face, cat, t.pink, act % 2 ? t.gold : t.leaf, t.pink), (extra - 0.5) * 0.12);
  if (!busy) return;
  if (catches) on(pen, cat, 0.795, -0.645, (toy) => drawToy(toy, act < 2 ? 1 : act < 6 ? 4 : 3, t), act === 6 ? 1.9 : 0.06);
  else {
    // A front paw reaches out to tap the neighbour
    drawArm(pen, cat, [[0.86, -0.42], [1.0, -0.44], [1.13, -0.53]], 0.05);
    drawPaw(pen, cat, 1.14, -0.54, 0.6, undefined, 0.056);
  }
}

function drawSitter(pen: Pen, cat: Cat, t: Things, busy: boolean, toy: number) {
  const { fur, to, extra, act } = cat;
  const line = withAlpha(fur.line, fur.dark ? 0.6 : 0.72);
  const path = (...points: Dot[]) => pen.curve(line, 0.0125, points.map((p) => to(...p)));
  const tail = (...points: Dot[]) => pen.limb(fur.coat === 0 || fur.coat === 4 ? fur.base : fur.mark, points.map((p) => to(...p)), [0.036, 0.04, 0.038, 0.034], 0.013);
  const face = (y = -0.235, turn = (extra - 0.5) * 0.16) => on(pen, cat, 0, y, (at) => drawFace(at, cat, t.pink, act % 2 ? t.leaf : t.gold, t.pink), turn);
  const collar = () => {
    if (extra > 0.7) return;
    pen.limb(t.collar, ([[-0.225, -0.035], [-0.1, 0.035], [0.1, 0.035], [0.225, -0.035]] as Dot[]).map((p) => to(...p)), [0.02, 0.024, 0.024, 0.02], 0.012);
    on(pen, cat, 0, 0.045, (spot) => drawBow(spot, t.collar, t.gold, extra < 0.4));
  };
  // Hips and the knees of the sitting cat
  path([-0.22, 0.3], [-0.13, 0.36], [-0.1, 0.48], [-0.13, 0.58]);
  path([0.22, 0.3], [0.13, 0.36], [0.1, 0.48], [0.13, 0.58]);
  if (act === 0) {
    // On its back: arms wide, all pads up
    drawPaw(pen, cat, -0.37, 0.09, -0.7, t.pink, 0.07);
    drawPaw(pen, cat, 0.46, 0.13, 0.7, t.pink, 0.07);
    tail([0.02, 0.62], [0.06, 0.54], [0.0, 0.46], [-0.05, 0.4]);
    drawPaw(pen, cat, -0.11, 0.55, -0.15, t.pink, 0.075);
    drawPaw(pen, cat, 0.11, 0.55, 0.15, t.pink, 0.075);
    collar();
    face();
  } else if (act === 1) {
    // Washing a paw
    tail([0.18, 0.6], [0.08, 0.63], [-0.06, 0.62], [-0.16, 0.56]);
    drawPaw(pen, cat, -0.38, 0.1, -0.7);
    collar();
    face(-0.235, 0.14);
    drawArm(pen, cat, [[0.3, 0.12], [0.27, -0.02], [0.12, -0.1]], 0.052);
    drawPaw(pen, cat, 0.1, -0.11, -0.6, t.pink, 0.06);
  } else if (act === 2) {
    // Asleep on folded arms
    tail([0.2, 0.56], [0.08, 0.62], [-0.08, 0.6], [-0.17, 0.5]);
    face(-0.225, 0.1);
    drawArm(pen, cat, [[0.33, 0.12], [0.14, 0.12], [-0.05, 0.06]], 0.056);
    drawArm(pen, cat, [[-0.33, 0.1], [-0.14, 0.13], [0.06, 0.1]], 0.056);
    drawPaw(pen, cat, 0.08, 0.095, 0.1);
    on(pen, cat, 0.075, -0.2, (dream) => {
      dream.disc(dream.look.ink, 0.045, 0.02, 0.056);
      dream.disc(light(dream.look, t.fish, 0.75), 0.045, 0.02, 0.047);
      dream.disc(dream.look.pale, 0.03, 0.0, 0.012);
    });
  } else if (act === 3) {
    // Stretching both arms down
    drawArm(pen, cat, [[-0.2, 0.14], [-0.13, 0.34], [-0.1, 0.56]], 0.058);
    drawArm(pen, cat, [[0.2, 0.14], [0.13, 0.34], [0.1, 0.56]], 0.058);
    drawPaw(pen, cat, -0.1, 0.58, 0, undefined, 0.07);
    drawPaw(pen, cat, 0.1, 0.58, 0, undefined, 0.07);
    collar();
    face();
  } else {
    // Holding what it has taken, or only its own tail
    drawPaw(pen, cat, -0.1, 0.59, 0, undefined, 0.066);
    drawPaw(pen, cat, 0.1, 0.59, 0, undefined, 0.066);
    collar();
    face();
    if (busy) on(pen, cat, 0, 0.24, (at) => at.at(0, 0, 1.25, (big) => drawToy(big, toy, t), 0, false, 0.012));
    else tail([0.14, 0.5], [0.12, 0.34], [0.02, 0.26], [-0.08, 0.3]);
    drawArm(pen, cat, [[-0.3, 0.08], [-0.22, 0.2], [-0.12, 0.26]], 0.05);
    drawArm(pen, cat, [[0.3, 0.08], [0.22, 0.2], [0.12, 0.26]], 0.05);
    drawPaw(pen, cat, -0.105, 0.265, 0.5, undefined, 0.055);
    drawPaw(pen, cat, 0.105, 0.265, -0.5, undefined, 0.055);
  }
}

function drawMouse(pen: Pen, fur: string, pink: string, cheese: string) {
  const { look } = pen;
  pen.curve(pink, 0.05, [[-0.5, 0.42], [-0.9, 0.36], [-0.95, 0.0], [-1.2, -0.1]]);
  pen.blob(fur, [[-0.55, 0.45], [-0.5, 0.05], [-0.1, -0.2], [0.3, 0.0], [0.4, 0.45], [0, 0.5]], 0.07);
  pen.ball(fur, -0.02, -0.62, 0.24, 0.26, 0, 0.07);
  pen.disc(pink, -0.02, -0.6, 0.14, 0.16);
  pen.blob(fur, [[-0.1, -0.15], [0.05, -0.5], [0.4, -0.52], [0.78, -0.18], [0.4, 0.02], [0.05, 0.05]], 0.07);
  pen.ball(fur, 0.3, -0.6, 0.2, 0.24, 0, 0.07);
  pen.disc(pink, 0.3, -0.58, 0.12, 0.14);
  pen.disc(pink, 0.79, -0.19, 0.07);
  pen.disc(look.ink, 0.47, -0.28, 0.06);
  pen.disc(look.pale, 0.49, -0.3, 0.02);
  pen.poly(cheese, [[0.32, 0.36], [0.86, 0.3], [0.8, 0.02]], 0.07);
  pen.dots(deep(look, cheese, 0.35), 0.05, [[0.65, 0.23], [0.72, 0.13]]);
  pen.limb(fur, [[0.2, 0.1], [0.36, 0.18], [0.46, 0.16]], [0.06, 0.05, 0.05], 0.06);
  pen.ball(pink, 0.1, 0.48, 0.16, 0.06, 0, 0.05);
}

// scheme-mode: tonal — furs are set at fixed steps between the darkest and the lightest palette colour, so that touching cats always differ
export const interlockingCatTiles: PatternGenerator = {
  name: 'interlocking-cat-tiles',
  displayName: 'Interlocking Cat Tiles',
  description:
    'Two kinds of cats that fit together without a gap: the tail and back of one draw the next one above it. They prowl, stretch, wash, sleep and steal in tabby, calico, spotted and marbled coats, and one mouse has not been noticed yet.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const catSize = getParam(options, paramDefs, 'catSize');
    const coats = getParam(options, paramDefs, 'coats');
    const mischief = getParam(options, paramDefs, 'mischief');

    const look = lookOf(bg, fgColors);
    const { brights, single } = look;
    const unit = (Math.min(width, height) / granularity) * 0.345 * catSize;
    const inPicture = pictureTest(options, { unit });
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const backing = getOversampleScale(options);

    const placeRand = forkPlaces(rand);
    const [startX, startY, startTurn, lensX, lensY, waveA, waveB, colorTurn, coatTurn, mouseRoll] = rolls(forkRand(rand), 10);

    // ── The plane is bent a little, which keeps the tiling whole and makes some cats larger
    const slope = (startTurn - 0.5) * 0.3;
    const [cos, sin] = [Math.cos(slope), Math.sin(slope)];
    const lens: Dot = [(lensX - 0.5) * Math.min(3.4, halfX / backing), (lensY - 0.5) * Math.min(1.6, halfY / backing)];
    const bend = (x: number, y: number): Dot => {
      const [dx, dy] = [x - lens[0], y - lens[1]];
      const swell = 0.42 * Math.exp(-(dx * dx + dy * dy) / 3.2);
      const px = x + dx * swell + Math.sin(y * 1.1 + waveA * TAU) * 0.13;
      const py = y + dy * swell + Math.sin(x * 0.95 + waveB * TAU) * 0.16;
      return [px * cos - py * sin, px * sin + py * cos];
    };

    // ── Rows look left or right, and every row is pushed so that heads and bellies meet
    const rows = Math.ceil((halfY * 1.15 + halfX * 0.18) / ROW) + 2;
    const facing = (r: number) => (placeRand(0, r)() < 0.5 ? -1 : 1);
    const push = (r: number) => 0.16 * facing(r + 1) - (placeRand(1, r)() - 0.5) * 0.16;
    const offsets = new Map<number, number>([[0, startX - 1]]);
    for (let r = 0; r <= rows; r++) offsets.set(r + 1, offsets.get(r)! + push(r));
    for (let r = 0; r >= -rows; r--) offsets.set(r - 1, offsets.get(r)! - push(r - 1));
    const top = (startY - 0.5) * ROW;
    const variant = (kind: number, r: number, i: number, count: number) => Math.floor(placeRand(kind, r, i)() * count);
    const place = (r: number, i: number) => {
      const [f, o] = [facing(r), offsets.get(r)!];
      return (x: number, y: number) => bend(o + f * (i + x), top + r * ROW + y);
    };
    const backOf = (r: number, i: number) => BACKS[variant(2, r, i, BACKS.length)].map((p) => place(r, i)(...p));
    const bellyOf = (r: number, i: number) => BELLIES[variant(3, r, i, BELLIES.length)].map((p) => place(r, i)(...p));
    const chestOf = (r: number, i: number) => CHEST.map((p) => place(r, i)(...p));
    const tipIndex = TIP * RUN;
    /** The line between two sitting cats, from the feet above to the tail below */
    const sideOf = (r: number, k: number) => {
      const from: Dot = [offsets.get(r)! + k, top + r * ROW - 0.04];
      const to: Dot = [offsets.get(r + 1)! + k + 0.11 * facing(r + 1), top + (r + 1) * ROW - 1.14];
      const s = Math.sign(to[0] - from[0]);
      return smoothRuns([from, [mix(from[0], to[0], 0.12) - s * 0.03, mix(from[1], to[1], 0.3)], [mix(from[0], to[0], 0.6) - s * 0.02, mix(from[1], to[1], 0.55)], [mix(from[0], to[0], 1) + s * 0.02, mix(from[1], to[1], 0.8)], to]).map((p) => bend(...p));
    };

    // ── Four groups of furs: cats that touch never take theirs from the same group
    const at = (i: number) => brights[(i + Math.floor(colorTurn * brights.length)) % brights.length];
    const levels = single ? [0.5, 0.93, 0.26, 0.72, 0.4, 0.84, 0.12, 0.62] : [0.6, 0.95, 0.34, 0.76, 0.5, 0.88, 0.17, 0.68];
    const furs = levels.map((level, i) => toned(look, at(i), level));
    const kinds = Math.round(mix(2, COATS, coats));
    const furOf = (group: number, r: number, i: number): Fur => {
      const [swap, coatRoll] = rolls(placeRand(4, r, i, group), 2);
      const index = group + (swap < 0.5 ? 0 : 4);
      const base = furs[index];
      const level = levels[index];
      const dark = level < 0.45;
      const coat = (Math.floor(coatRoll * kinds) + Math.floor(coatTurn * COATS)) % COATS;
      const other = at(index + 2 + Math.floor(coatRoll * 97) % 3);
      const mark = coat === 3 ? (dark ? light(look, base, 0.62) : deep(look, base, 0.62)) : coat === 1 || coat === 4 || coat === 6 ? (dark ? light(look, base, 0.42) : deep(look, toned(look, base, level - 0.22), 0.25)) : toned(look, other, dark ? 0.72 : level > 0.8 ? 0.46 : 0.26);
      return {
        base,
        mark,
        mark2: toned(look, at(index + 4), dark ? 0.9 : level > 0.8 ? 0.22 : 0.9),
        soft: light(look, base, dark ? 0.86 : 0.78),
        line: dark ? light(look, base, 0.75) : deep(look, base, 0.8),
        coat,
        dark,
      };
    };

    // ── All cats that can be seen
    const cats: { cat: Cat; r: number; i: number }[] = [];
    const columns = Math.ceil(halfX * 1.15 + halfY * 0.18) + 2;
    for (let r = -rows; r < rows; r++) {
      for (let c = -columns; c <= columns; c++) {
        const f = facing(r);
        const base = -Math.round(offsets.get(r)!);
        const [mood, act, extra, tint] = rolls(placeRand(5, r, c + base), 4);
        const i = f * (c + base);
        const to = place(r, i);
        if (inPicture(...to(0.5, -0.5), 1.1)) {
          const kind = variant(2, r, i, BACKS.length);
          cats.push({ r, i, cat: {
            walks: true,
            fur: furOf(Math.abs(i % 2), r, i),
            outline: [...backOf(r, i), ...chestOf(r, i), ...bellyOf(r, i).reverse(), ...chestOf(r, i - 1).reverse()],
            ears: HEAD_EARS[kind],
            to,
            mood: Math.floor(mood * 8),
            act: Math.floor(act * 7),
            extra,
            tint,
          } });
        }
        const k = c + base;
        const above = f > 0 ? k : -k - 1;
        const [x0, y0] = [offsets.get(r)! + k + 0.5, top + r * ROW];
        const g = facing(r + 1);
        const dip = offsets.get(r + 1)! + k + (g > 0 ? 0.34 : 0.66) - x0;
        const sit = (x: number, y: number) => {
          const t = clamp01((y - 0.05) / 0.45);
          return bend(x0 + x + dip * t * t * (3 - 2 * t), y0 + y);
        };
        if (!inPicture(...sit(0, 0.1), 1.1)) continue;
        const [mood2, act2, extra2, tint2] = rolls(placeRand(6, r, k), 4);
        const floor = g > 0
          ? [...backOf(r + 1, k).slice(tipIndex), ...backOf(r + 1, k + 1).slice(0, tipIndex + 1)]
          : [...backOf(r + 1, -k).slice(0, tipIndex + 1).reverse(), ...backOf(r + 1, -k - 1).slice(tipIndex).reverse()];
        const head = bellyOf(r, above);
        const kind = variant(3, r, above, BELLIES.length);
        const ears = EARS[kind];
        cats.push({ r, i: k, cat: {
          walks: false,
          fur: furOf(2 + Math.abs(k % 2), r, k),
          outline: [...(f > 0 ? head : head.reverse()), ...sideOf(r, k + 1), ...floor.reverse(), ...sideOf(r, k).reverse()],
          ears: f > 0 ? ears : [[-ears[1][0], ears[1][1]], [-ears[0][0], ears[0][1]]],
          to: sit,
          mood: Math.floor(mood2 * 8),
          act: Math.floor(act2 * 6),
          extra: extra2,
          tint: tint2,
        } });
      }
    }

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const pink = near(look, 350, single ? 0.62 : 0.68);
    const outline = (c: Ctx, { outline: points }: Cat) => {
      for (const point of points) c.lineTo(...point);
      c.closePath();
    };

    // ── Fur first, then every shared line once, then faces, paws and loot
    for (const { cat } of cats) {
      pen.form(cat.fur.base, (c) => outline(c, cat), 0.01, cat.fur.base);
      pen.clip((c) => outline(c, cat), () => {
        drawCoat(pen, cat);
        const inner = cat.fur.dark ? pink : lerpColor(pink, cat.fur.base, 0.25);
        const center = cat.walks ? 0.795 : 0;
        for (const [x, y] of cat.ears) {
          const s = Math.sign(center - x);
          pen.poly(inner, ([[x + s * 0.012, y + 0.045], [x + s * 0.075, y + 0.125], [x + s * 0.008, y + 0.155]] as Dot[]).map((p) => cat.to(...p)), 0);
        }
      });
    }
    for (const { cat } of cats) pen.stroke(look.ink, 0.019, (c) => outline(c, cat));
    let mouse: { cat: Cat; far: number } | undefined;
    for (const { cat, r, i } of cats) {
      const [busyRoll, toyRoll, a, c, d] = rolls(placeRand(7, r, i, cat.walks ? 0 : 1), 5);
      const on = cat.fur.base;
      const things: Things = {
        pink,
        gold: distinct(on, [near(look, 46, 0.72), look.pale, look.ink], 70),
        yarn: distinct(on, [pick(brights, a), ...brights, look.pale, look.ink]),
        milk: look.pale,
        fish: distinct(on, [near(look, 205, 0.6), ...brights, look.pale, look.ink]),
        leaf: distinct(on, [near(look, 130, 0.52), near(look, 130, 0.78), look.pale], 60),
        collar: distinct(on, [pick(brights, c), pick(brights, d), ...brights, look.pale, look.ink]),
      };
      const busy = busyRoll < mischief;
      if (cat.walks) drawWalker(pen, cat, things, busy);
      else drawSitter(pen, cat, things, busy, Math.floor(toyRoll * 5));
      if (cat.walks) {
        const [x, y] = cat.to(0.34, -0.85);
        const far = Math.hypot(x - (mouseRoll - 0.5) * 1.6, y);
        if (!mouse || far < mouse.far) mouse = { cat, far };
      }
    }

    // ── The one mouse, on the back of a walking cat
    if (mouse) on(pen, mouse.cat, 0.33, -0.84, (spot) => spot.at(0, 0, 0.13, (small) => drawMouse(small, toned(look, near(look, 215, 0.6), 0.66), pink, near(look, 46, 0.78)), 0, false, 0.07));
    ctx.restore();
  },
};
