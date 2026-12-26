import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'barWidth', label: 'Bar Width', min: 0.75, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'animals', label: 'Animals', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'scanBeam', label: 'Scan Beam (thin to bright)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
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

// ── Animals from the side, looking to the right, feet at y = 0 ─────────

interface Beast {
  /** Outlines of body, neck and head */
  body: readonly Dot[];
  /** Place, half width and upper end of each leg */
  legs: readonly (readonly [number, number, number])[];
  /** Half the room it takes */
  half: number;
  details: (pen: Pen, tone: Tones) => void;
}
interface Tones {
  base: string;
  dark: string;
  line: string;
  paper: string;
  red: string;
}

const eye = (pen: Pen, { line, paper }: Tones, x: number, y: number, r = 0.018) => {
  pen.disc(paper, x, y, r * 1.5);
  pen.disc(line, x + r * 0.25, y, r);
};

const BEASTS: Record<string, Beast> = {
  zebra: {
    body: [[-0.33, -0.46], [-0.1, -0.52], [0.13, -0.53], [0.24, -0.72], [0.34, -0.83], [0.44, -0.76], [0.58, -0.62], [0.55, -0.55], [0.42, -0.61], [0.35, -0.5], [0.29, -0.32], [0.06, -0.26], [-0.18, -0.27], [-0.34, -0.33]],
    legs: [[-0.29, 0.026, -0.34], [-0.19, 0.022, -0.3], [0.13, 0.022, -0.3], [0.23, 0.026, -0.34]],
    half: 0.5,
    details: (pen, t) => {
      pen.poly(t.base, [[0.29, -0.8], [0.29, -0.93], [0.36, -0.82]], 0.012);
      pen.limb(t.line, [[0.1, -0.56], [0.2, -0.74], [0.29, -0.85]], [0.012, 0.028, 0.016], 0);
      pen.limb(t.line, [[-0.34, -0.42], [-0.42, -0.32], [-0.41, -0.16]], [0.01, 0.012, 0.028], 0);
      pen.disc(t.line, 0.56, -0.585, 0.035, 0.03);
      eye(pen, t, 0.4, -0.72);
    },
  },
  giraffe: {
    body: [[-0.26, -0.78], [-0.04, -0.9], [0.1, -1], [0.2, -1.36], [0.26, -1.7], [0.33, -1.78], [0.42, -1.74], [0.56, -1.63], [0.52, -1.57], [0.37, -1.6], [0.33, -1.4], [0.26, -1], [0.22, -0.72], [0.04, -0.6], [-0.18, -0.58], [-0.28, -0.64]],
    legs: [[-0.23, 0.026, -0.66], [-0.14, 0.022, -0.62], [0.09, 0.022, -0.62], [0.18, 0.026, -0.7]],
    half: 0.46,
    details: (pen, t) => {
      for (const x of [0.3, 0.36]) {
        pen.line(t.line, 0.02, [x, -1.76], [x - 0.01, -1.88]);
        pen.disc(t.line, x - 0.01, -1.89, 0.022);
      }
      pen.poly(t.base, [[0.29, -1.74], [0.17, -1.79], [0.25, -1.68]], 0.012);
      pen.limb(t.line, [[-0.27, -0.74], [-0.34, -0.6], [-0.33, -0.42]], [0.008, 0.01, 0.024], 0);
      eye(pen, t, 0.38, -1.69);
      pen.line(t.line, 0.012, [0.44, -1.62], [0.53, -1.61]);
    },
  },
  elephant: {
    body: [[-0.5, -0.58], [-0.3, -0.82], [0.02, -0.85], [0.24, -0.82], [0.42, -0.9], [0.6, -0.78], [0.68, -0.56], [0.7, -0.3], [0.78, -0.12], [0.88, -0.16], [0.86, -0.06], [0.72, -0.04], [0.61, -0.18], [0.57, -0.38], [0.46, -0.44], [0.36, -0.34], [0.05, -0.24], [-0.3, -0.25], [-0.5, -0.36]],
    legs: [[-0.41, 0.062, -0.36], [-0.22, 0.055, -0.3], [0.08, 0.055, -0.3], [0.27, 0.062, -0.38]],
    half: 0.72,
    details: (pen, t) => {
      pen.blob(t.base, [[0.38, -0.82], [0.2, -0.88], [0.06, -0.7], [0.12, -0.46], [0.28, -0.42], [0.4, -0.6]]);
      pen.limb(t.paper, [[0.54, -0.44], [0.66, -0.36], [0.8, -0.42]], [0.03, 0.026, 0.008]);
      pen.limb(t.line, [[-0.5, -0.54], [-0.58, -0.4], [-0.56, -0.26]], [0.01, 0.01, 0.024], 0);
      eye(pen, t, 0.5, -0.66, 0.02);
    },
  },
  oryx: {
    body: [[-0.32, -0.46], [-0.08, -0.5], [0.14, -0.54], [0.26, -0.68], [0.34, -0.76], [0.46, -0.68], [0.57, -0.56], [0.52, -0.51], [0.4, -0.58], [0.33, -0.46], [0.27, -0.32], [0.04, -0.27], [-0.18, -0.26], [-0.33, -0.32]],
    legs: [[-0.29, 0.02, -0.34], [-0.2, 0.017, -0.3], [0.13, 0.017, -0.3], [0.22, 0.02, -0.34]],
    half: 0.48,
    details: (pen, t) => {
      for (const x of [0.29, 0.345]) pen.form(t.line, (c) => {
        c.moveTo(x - 0.016, -0.72);
        c.lineTo(x - 0.05, -1.32);
        c.lineTo(x + 0.018, -0.74);
        c.closePath();
      }, 0);
      pen.poly(t.base, [[0.31, -0.71], [0.18, -0.74], [0.27, -0.65]], 0.012);
      pen.line(t.line, 0.036, [0.42, -0.71], [0.47, -0.55]);
      pen.limb(t.line, [[-0.33, -0.42], [-0.39, -0.3], [-0.37, -0.14]], [0.008, 0.012, 0.026], 0);
      eye(pen, t, 0.375, -0.665, 0.014);
    },
  },
  rhino: {
    body: [[-0.5, -0.44], [-0.3, -0.58], [0, -0.55], [0.22, -0.62], [0.4, -0.54], [0.56, -0.44], [0.72, -0.34], [0.74, -0.22], [0.6, -0.16], [0.42, -0.22], [0.28, -0.2], [0, -0.16], [-0.3, -0.17], [-0.51, -0.26]],
    legs: [[-0.4, 0.052, -0.26], [-0.24, 0.045, -0.2], [0.1, 0.045, -0.2], [0.26, 0.052, -0.26]],
    half: 0.66,
    details: (pen, t) => {
      pen.form(t.paper, (c) => {
        c.moveTo(0.64, -0.4);
        c.quadraticCurveTo(0.76, -0.5, 0.79, -0.68);
        c.quadraticCurveTo(0.86, -0.46, 0.75, -0.3);
        c.closePath();
      });
      pen.poly(t.paper, [[0.54, -0.46], [0.62, -0.58], [0.63, -0.41]]);
      pen.poly(t.base, [[0.3, -0.56], [0.29, -0.72], [0.4, -0.57]]);
      eye(pen, t, 0.52, -0.36, 0.017);
      pen.curve(t.line, 0.014, [[0.2, -0.56], [0.24, -0.4], [0.2, -0.24]]);
      pen.line(t.line, 0.014, [0.6, -0.22], [0.7, -0.24]);
    },
  },
  ostrich: {
    body: [[-0.4, -0.62], [-0.2, -0.72], [0.04, -0.7], [0.13, -0.8], [0.13, -1.08], [0.16, -1.22], [0.24, -1.26], [0.31, -1.19], [0.25, -1.13], [0.2, -1.06], [0.21, -0.76], [0.17, -0.56], [0, -0.44], [-0.22, -0.47]],
    legs: [[-0.09, 0.018, -0.48], [0.02, 0.018, -0.48]],
    half: 0.4,
    details: (pen, t) => {
      for (const [dx, dy] of [[-0.48, -0.74], [-0.52, -0.62], [-0.48, -0.5]] as const) pen.blob(t.paper, [[-0.3, -0.62], [dx, dy - 0.04], [dx - 0.05, dy + 0.02], [-0.28, -0.52]]);
      pen.poly(t.red, [[0.29, -1.21], [0.44, -1.16], [0.28, -1.14]], 0.012);
      eye(pen, t, 0.235, -1.2, 0.02);
      for (const x of [-0.09, 0.02]) pen.line(t.line, 0.03, [x, -0.01], [x + 0.1, -0.005]);
    },
  },
  crane: {
    body: [[-0.34, -0.46], [-0.1, -0.56], [0.06, -0.54], [0.1, -0.66], [0.06, -0.82], [0.12, -0.92], [0.21, -0.89], [0.2, -0.83], [0.14, -0.8], [0.18, -0.64], [0.14, -0.46], [-0.02, -0.38], [-0.18, -0.4]],
    legs: [[-0.02, 0.012, -0.4]],
    half: 0.3,
    details: (pen, t) => {
      pen.limb(t.line, [[0.02, -0.4], [0.14, -0.27], [0.02, -0.2]], [0.011, 0.012, 0.009], 0);
      pen.poly(t.line, [[0.2, -0.9], [0.38, -0.85], [0.2, -0.85]], 0);
      for (const a of [-2.3, -1.9, -1.5]) pen.line(t.red, 0.014, [0.1, -0.91], [0.1 + Math.cos(a) * 0.11, -0.91 + Math.sin(a) * 0.11]);
      eye(pen, t, 0.155, -0.88, 0.012);
    },
  },
  meerkat: {
    body: [[0.01, -0.52], [0.1, -0.48], [0.18, -0.41], [0.1, -0.37], [0.09, -0.24], [0.11, -0.08], [0.05, -0.02], [-0.07, -0.02], [-0.11, -0.12], [-0.07, -0.3], [-0.07, -0.44]],
    legs: [[-0.05, 0.024, -0.1], [0.05, 0.024, -0.1]],
    half: 0.2,
    details: (pen, t) => {
      pen.limb(t.line, [[-0.08, -0.05], [-0.18, -0.05], [-0.28, 0]], [0.022, 0.016, 0.008], 0);
      pen.limb(t.base, [[0.04, -0.3], [0.12, -0.24], [0.08, -0.18]], [0.02, 0.018, 0.014]);
      pen.disc(t.line, 0.07, -0.43, 0.035, 0.026);
      pen.disc(t.paper, 0.075, -0.435, 0.013);
      pen.disc(t.line, 0.18, -0.415, 0.016);
    },
  },
};

/** A lion from the front, about half a unit tall. He believes that nobody sees him. */
function hiddenLion(pen: Pen, t: Tones, mane: string) {
  pen.blob(t.base, [[-0.16, -0.36], [0.16, -0.36], [0.24, -0.12], [0.2, 0], [-0.2, 0], [-0.24, -0.12]]);
  for (const x of [-0.12, 0.12]) pen.ball(t.base, x, -0.03, 0.08, 0.045);
  const ring = (n: number, a: number, b: number): Dot[] => Array.from({ length: n * 2 }, (_, i) => polar(i % 2 ? a : b, (i / n) * Math.PI, 0, -0.46));
  pen.blob(mane, ring(9, 0.25, 0.32));
  for (const x of [-0.17, 0.17]) pen.ball(t.base, x, -0.64, 0.055);
  pen.ball(t.base, 0, -0.45, 0.19, 0.18);
  for (const x of [-0.075, 0.075]) {
    pen.disc(t.line, x, -0.49, 0.022, 0.03);
    pen.line(t.line, 0.012, [x * 0.5, -0.555], [x * 1.5, -0.57]);
  }
  pen.poly(t.line, [[-0.035, -0.425], [0.035, -0.425], [0, -0.39]], 0);
  pen.stroke(t.line, 0.014, (c) => {
    c.arc(-0.035, -0.39, 0.035, 0, Math.PI * 0.8);
    c.moveTo(0.07, -0.39);
    c.arc(0.035, -0.39, 0.035, 0, Math.PI * 0.8);
  });
}

type Sort = keyof typeof BEASTS;
const HERD: readonly (Sort | 'lion' | 'gap' | 'tree')[] = ['giraffe', 'gap', 'elephant', 'ostrich', 'lion', 'tree', 'oryx', 'giraffe', 'rhino', 'zebra', 'tree', 'ostrich', 'elephant', 'crane', 'oryx'];
const DOWN = 1.72;
const TOP = -1.16;
const ACROSS = 1.4;

// scheme-mode: semantic — bg for the paper, the far end of the palette for the bars, one warm colour for animals, a red beam
export const barcodeSavanna: PatternGenerator = {
  name: 'barcode-savanna',
  displayName: 'Barcode Savanna',
  description:
    'The savanna is printed as one long barcode, and the animals step out of it: legs are bars, giraffes are the highest ones, a zebra leaves a gap in its own shape, a lion hides behind four thin lines, and a red beam reads them all and beeps at the ostrich.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const barWidth = getParam(options, paramDefs, 'barWidth');
    const animals = getParam(options, paramDefs, 'animals');
    const scanBeam = getParam(options, paramDefs, 'scanBeam');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.35, 100);
    const scene = rolls(forkRand(rand), 8);
    const placeAt = forkPlaces(rand);
    const barAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(scene[0] - 0.5) * ACROSS, 0.62 + (scene[1] - 0.5) * 0.3];
    const reach = halfX + 0.3;

    const paper = night ? lerpColor(bg, pale, 0.04) : lerpColor(bg, pale, 0.4);
    const bar = night ? lerpColor(pale, ink, 0.12) : lerpColor(ink, near(look, 28, 0.3), single ? 0 : 0.18);
    const warm = near(look, pick([38, 44, 48], scene[2]), 0.6);
    const ground = night ? toned(look, lerpColor(bg, warm, 0.4), 0.26) : lerpColor(paper, warm, single ? 0.3 : 0.42);
    const red = distinct(paper, [near(look, 2, night ? 0.6 : 0.46), ink, pale], 90);
    const tones: Tones = { base: '', dark: '', line: night ? lerpColor(ink, pale, 0.04) : ink, paper: night ? pale : lerpColor(pale, '#ffffff', 0.4), red };
    const coat = night ? toned(look, warm, 0.76) : toned(look, warm, single ? 0.8 : 0.72);
    const stripe = night ? toned(look, warm, single ? 0.3 : 0.38) : toned(look, warm, single ? 0.26 : 0.3);
    const leaf = single ? stripe : lerpColor(near(look, 120, night ? 0.6 : 0.34), bar, 0.18);
    const herdShift = Math.floor(scene[3] * HERD.length);
    const stride = pick([4, 6, 11], scene[4]);
    const order = pick([1, 2, 7, 8, 13, 14], scene[5]);

    pen.flat(paper, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    const module = 0.0215 * barWidth;
    for (let row = Math.floor((-halfY - offY) / DOWN) - 1; row <= Math.ceil((halfY - offY) / DOWN) + 1; row++) {
      const y = offY + row * DOWN;
      if (y - 1.9 > halfY || y + 0.5 < -halfY) continue;
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;

      // ── The code itself: groups of bars with widths of one to five modules
      const bars: (readonly [x: number, w: number])[] = [];
      const tufts: number[] = [];
      const group = 48 * module;
      for (let g = Math.floor((-reach - shift) / group) - 1; g * group + shift < reach; g++) {
        const own = rolls(barAt(row, g), 24);
        const calm = own[23] < 0.3;
        for (let at = 0, k = 0; at < 44 && k < 11; k++) {
          const wide = Math.min(44 - at, calm ? (k % 3 === 2 ? 2 : 1) : [1, 1, 2, 3, 5, 6][Math.floor(own[k * 2] * 6)]);
          bars.push([shift + g * group + at * module, wide * module]);
          if (wrap(k + g * 3, 7) === 3) tufts.push(shift + g * group + (at + wide / 2) * module);
          at += wide + (calm ? 3 : [1, 1, 2, 2, 4][Math.floor(own[k * 2 + 1] * 5)]);
        }
      }
      const code = (color: string, top: number, bottom: number, from = -Infinity, to = Infinity) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        for (const [x, w] of bars) if (x + w > from && x < to) ctx.rect(x, top, w, bottom - top);
        ctx.fill();
      };

      // ── Ground with long shadows of the bars
      pen.flat(ground, -reach, y - 0.02, reach * 2, 0.27);
      pen.flat(lerpColor(ground, bar, night ? 0.2 : 0.3), -reach, y + 0.225, reach * 2, 0.025);
      ctx.fillStyle = lerpColor(ground, night ? bg : bar, night ? 0.4 : 0.16);
      ctx.beginPath();
      for (const [x, w] of bars) {
        ctx.moveTo(x, y - 0.02);
        ctx.lineTo(x + w, y - 0.02);
        ctx.lineTo(x + w + 0.16, y + 0.225);
        ctx.lineTo(x + 0.16, y + 0.225);
        ctx.closePath();
      }
      ctx.fill();
      code(bar, y + TOP, y - 0.02);
      // Grass is what the ends of the bars turn into
      pen.stroke(bar, 0.012, (c) => {
        for (const x of tufts) for (const lean of [-0.055, -0.02, 0.025, 0.06]) {
          c.moveTo(x, y + 0.03);
          c.quadraticCurveTo(x + lean * 0.2, y - 0.04, x + lean, y - 0.09 + Math.abs(lean) * 0.6);
        }
      });

      // ── Who steps out
      const cells: { x: number; col: number; own: number[]; what: (typeof HERD)[number] | undefined }[] = [];
      for (let col = Math.floor((-halfX - shift) / ACROSS) - 1; col <= Math.ceil((halfX - shift) / ACROSS) + 1; col++) {
        const own = rolls(placeAt(row, col), 10);
        const what = own[0] < animals || wrap(col + row, 3) === 0 ? HERD[wrap(col * order + row * stride + herdShift, HERD.length)] : undefined;
        cells.push({ x: shift + col * ACROSS + (own[1] - 0.5) * 0.12, col, own, what });
      }
      const standing = (sort: Sort, x: number, foot: number, size: number, mirror: boolean, kind: 'code' | 'white' = 'code') => {
        const beast = BEASTS[sort];
        const s = mirror ? -size : size;
        const place = ([px, py]: Dot): Dot => [x + px * s, foot + py * size];
        const outline = beast.body.map(place);
        const t: Tones = kind === 'white' ? { ...tones, base: tones.paper } : { ...tones, base: coat, dark: stripe };
        pen.disc(withAlpha(night ? ink : bar, 0.3), x + 0.07, foot + 0.012, beast.half * size * 0.8, 0.028);
        const from = x - beast.half * size * 1.4;
        const to = x + beast.half * size * 1.4;
        // A light edge cuts it out of the code
        pen.stroke(paper, 0.052, (c) => traceSmooth(c, outline));
        for (const [lx, lw, up] of beast.legs) {
          const [ax, ay] = place([lx, up]);
          pen.flat(paper, ax - lw * size - 0.022, ay + 0.06, lw * size * 2 + 0.044, foot - ay - 0.06);
        }
        for (const [k, [lx, lw, up]] of beast.legs.entries()) {
          const [ax, ay] = place([lx, up]);
          pen.box(kind === 'white' ? t.paper : k % 3 ? stripe : coat, ax - lw * size, ay, lw * size * 2, foot - ay, [0, 0, 0.01, 0.01]);
          pen.flat(t.line, ax - lw * size * 1.12, foot - 0.035 * size, lw * size * 2.24, 0.04 * size, 0.008);
          if (kind === 'white') for (const u of [0.25, 0.45, 0.65]) pen.flat(t.line, ax - lw * size, mix(ay, foot, u), lw * size * 2, 0.02);
        }
        pen.form(t.base, (c) => traceSmooth(c, outline), pen.rim * 1.4, night ? ink : lerpColor(bar, ink, 0.4));
        pen.clip((c) => traceSmooth(c, outline), () => {
          if (kind === 'white') for (let i = -9; i < 13; i++) pen.curve(t.line, 0.03, [[x + (i * 0.062 - 0.05) * s, foot - 1], [x + (i * 0.062 + 0.02) * s, foot - 0.46], [x + (i * 0.062 - 0.03) * s, foot - 0.16]]);
          else code(stripe, foot - 2, foot, from, to);
        });
        // The head stays free of lines, so that the face can be read
        if (kind === 'code') {
          const [hx, hy] = sort === 'elephant' ? [0.52, -0.66] : sort === 'rhino' ? [0.55, -0.36] : sort === 'giraffe' ? [0.42, -1.68] : sort === 'ostrich' ? [0.22, -1.18] : sort === 'crane' ? [0.14, -0.86] : sort === 'meerkat' ? [0.06, -0.43] : [0.44, -0.66];
          const r = sort === 'elephant' ? 0.2 : sort === 'rhino' ? 0.2 : sort === 'ostrich' ? 0.1 : sort === 'crane' ? 0.08 : sort === 'meerkat' ? 0.12 : 0.16;
          pen.clip((c) => traceSmooth(c, outline), () => pen.disc(coat, ...place([hx, hy]), r * size));
        }
        pen.at(x, foot, size, (p) => beast.details(p, t), 0, mirror);
      };

      const beeps: Dot[] = [];
      for (const { x, own, what, col } of cells) {
        const mirror = own[2] < 0.5;
        const foot = y + 0.07 + own[3] * 0.05;
        const size = 0.92 + own[4] * 0.14;
        if (what === 'tree') {
          const h = 1.27 + own[5] * 0.08;
          pen.flat(paper, x - 0.05, y + TOP - 0.01, 0.1, -TOP - 0.01);
          pen.limb(bar, [[x, foot], [x, y - 0.6], [x, y - h + 0.16]], [0.03, 0.024, 0.024], 0);
          for (const [dx, dy] of [[-0.36, -0.02], [-0.16, -0.05], [0.18, -0.05], [0.38, 0]] as const) pen.limb(bar, [[x, y - h + 0.34], [x + dx * 0.55, y - h + 0.16], [x + dx, y - h + dy]], [0.02, 0.016, 0.01], 0);
          for (const [dx, dy, w] of [[-0.26, 0, 0.32], [0.28, 0.01, 0.34], [0, -0.09, 0.34]] as const) pen.form(leaf, (c) => {
            c.moveTo(x + dx - w, y - h + dy + 0.02);
            c.bezierCurveTo(x + dx - w * 0.9, y - h + dy - 0.17, x + dx + w * 0.9, y - h + dy - 0.17, x + dx + w, y - h + dy + 0.02);
            c.quadraticCurveTo(x + dx, y - h + dy + 0.06, x + dx - w, y - h + dy + 0.02);
          }, 0.012, paper);
        } else if (what === 'lion') {
          const s = 1.32;
          pen.flat(paper, x - 0.44, y + TOP - 0.01, 0.88, -TOP - 0.01);
          pen.disc(withAlpha(night ? ink : bar, 0.3), x + 0.06, foot + 0.01, 0.34, 0.03);
          pen.at(x, foot, s, (p) => hiddenLion(p, { ...tones, base: coat }, stripe));
          for (const dx of [-0.33, -0.12, 0.13, 0.33]) pen.flat(bar, x + dx - 0.014, y + TOP, 0.028, -TOP - 0.02);
          for (const dx of [-0.33, 0.33]) pen.at(x + dx, y - 0.42, 1, (p) => {
            p.ball(coat, 0, 0, 0.066, 0.05);
            for (const k of [-1, 0, 1]) p.line(tones.line, 0.01, [k * 0.024, 0.012], [k * 0.026, 0.044]);
          });
        } else if (what === 'gap') {
          // The zebra has walked off, and its shape is missing in the code
          const s = 1.28 * size;
          const place = ([px, py]: Dot): Dot => [x + (mirror ? 0.36 : -0.36) + px * (mirror ? -s : s), y - 0.02 + py * s];
          pen.form(paper, (c) => traceSmooth(c, BEASTS.zebra.body.map(place)), 0);
          for (const [lx, lw, up] of BEASTS.zebra.legs) {
            const [ax, ay] = place([lx, up]);
            pen.flat(paper, ax - lw * s * 1.2, ay, lw * s * 2.4, y - 0.02 - ay);
          }
          pen.poly(paper, [place([0.27, -0.76]), place([0.29, -0.96]), place([0.38, -0.8])], 0);
          standing('zebra', x + (mirror ? -0.36 : 0.36), foot + 0.04, 1.02 * size, mirror, 'white');
        } else if (what) {
          const big = what === 'giraffe' ? 0.9 : what === 'elephant' ? 1.04 : what === 'crane' ? 1.1 : 1.06;
          standing(what, x, foot, big * size, mirror);
          if (what === 'ostrich') beeps.push([x + (mirror ? -0.22 : 0.22) * size, foot - 1.2 * size]);
        }
      }
      // Small ones between the big ones
      for (const { x, own, col } of cells) if (own[6] < animals * 0.75) {
          const sx = x + ACROSS / 2;
          if (own[7] < 0.62) for (const k of own[7] < 0.35 ? [0, 1, 2] : [0]) standing('meerkat', sx + (k - 1) * 0.17, y + 0.17 + (k % 2) * 0.02, 0.62 + own[8] * 0.1 - k * 0.04, wrap(k + col, 2) === 0);
          else standing('crane', sx, y + 0.16, 0.72, own[8] < 0.5);
      }

      // ── The red beam, and a beep where the reader does not believe it
      const beam = y - mix(0.5, 0.78, rolls(placeAt(row, 777), 1)[0]);
      const glow = 0.035 + scanBeam * 0.1;
      const tint = ctx.createLinearGradient(0, beam - glow, 0, beam + glow);
      tint.addColorStop(0, withAlpha(red, 0));
      tint.addColorStop(0.5, withAlpha(red, 0.35 + scanBeam * 0.35));
      tint.addColorStop(1, withAlpha(red, 0));
      pen.flat(tint, -reach, beam - glow, reach * 2, glow * 2);
      pen.flat(red, -reach, beam - 0.006 - scanBeam * 0.011, reach * 2, 0.012 + scanBeam * 0.022);
      for (const [bx, by] of beeps) for (let k = 0; k < 7; k++) {
        const a = -Math.PI / 2 + (k - 3) * 0.42;
        pen.line(red, 0.022, polar(0.17, a, bx, by), polar(k % 2 ? 0.25 : 0.29, a, bx, by));
      }
    }
    ctx.restore();
  },
};
