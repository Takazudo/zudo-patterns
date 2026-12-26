import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'toucanSize', label: 'Toucan Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'billPattern', label: 'Bill Pattern (bold to rich)', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'rainforest', label: 'Rainforest', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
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

// ── Bills. They start at x = 0, point to the right and are `long` and `tall`. ─────────

/** Three colours for one bill: the ground, the pattern and a third one for details */
type Paints = readonly [string, string, string];

const upperBill = (long: number, tall: number) => (c: Ctx) => {
  c.moveTo(0, -tall * 0.5);
  c.bezierCurveTo(long * 0.3, -tall * 0.98, long * 0.92, -tall * 0.92, long, tall * 0.34);
  c.bezierCurveTo(long * 0.86, tall * 0.02, long * 0.4, tall * 0.1, 0, tall * 0.1);
  c.closePath();
};
const lowerBill = (long: number, tall: number) => (c: Ctx) => {
  c.moveTo(0, tall * 0.08);
  c.bezierCurveTo(long * 0.4, tall * 0.1, long * 0.82, tall * 0.02, long * 0.94, tall * 0.26);
  c.bezierCurveTo(long * 0.7, tall * 0.62, long * 0.24, tall * 0.62, 0, tall * 0.5);
  c.closePath();
};

/** Each ornament fills the box from (0, -tall) to (long, tall * 0.7). `rich` runs from 0 to 1. */
type Ornament = (pen: Pen, long: number, tall: number, paints: Paints, rich: number) => void;

const across = (pen: Pen, color: string, x: number, w: number, tall: number, lean = 0) =>
  pen.form(color, (c) => {
    c.moveTo(x + lean, -tall);
    c.quadraticCurveTo(x + w * 0.5 + tall * 0.24, 0, x - lean, tall * 0.7);
    c.lineTo(x + w - lean, tall * 0.7);
    c.quadraticCurveTo(x + w * 1.5 + tall * 0.24, 0, x + w + lean, -tall);
    c.closePath();
  }, 0);

const ORNAMENTS: readonly Ornament[] = [
  // Rings
  (pen, long, tall, [, b, d], rich) => {
    const n = 4 + Math.round(rich * 4);
    for (let i = 0; i < n; i++) {
      const x = ((i + 0.35) / n) * long;
      across(pen, i % 2 ? d : b, x, (long / n) * 0.56, tall);
    }
  },
  // Dots that get smaller towards the tip
  (pen, long, tall, [, b, d], rich) => {
    const n = 5 + Math.round(rich * 4);
    for (let i = 0; i < n; i++) for (let j = -3; j < 4; j++) {
      const r = (long / n) * (0.36 - (i / n) * 0.16);
      const [x, y] = [((i + (j % 2 ? 0.95 : 0.45)) / n) * long, j * tall * 0.2 * (1.25 - rich * 0.35)];
      pen.disc(b, x, y, r);
      if (rich > 0.3) pen.disc(d, x, y, r * 0.45);
    }
  },
  // Flames
  (pen, long, tall, [, b, d], rich) => {
    const n = 3 + Math.round(rich * 2);
    for (const [tone, reach, thick] of [[b, 0.86, 1], [d, 0.56, 0.6]] as const) for (let i = 0; i < n; i++) {
      const y = mix(-tall * 0.66, tall * 0.42, i / (n - 1));
      const h = (tall / n) * 0.72 * thick;
      const l = long * reach * (i % 2 ? 0.72 : 1);
      pen.form(tone, (c) => {
        c.moveTo(-0.02, y - h);
        c.bezierCurveTo(l * 0.4, y - h * 1.5, l * 0.55, y + h * 0.9, l, y - h * 0.2);
        c.bezierCurveTo(l * 0.7, y + h * 1.4, l * 0.3, y + h * 0.8, -0.02, y + h);
        c.closePath();
      }, 0);
    }
  },
  // Zigzags along the bill
  (pen, long, tall, [, b, d], rich) => {
    const n = 5 + Math.round(rich * 4);
    [-0.5, -0.16, 0.18, 0.5].forEach((y, k) => pen.line(k % 2 ? d : b, tall * 0.13, ...Array.from({ length: n * 2 + 1 }, (_, i): Dot => [(i / (n * 2)) * long, (y + (i % 2 ? 0.1 : -0.1)) * tall])));
  },
  // Checks
  (pen, long, tall, [, b, d], rich) => {
    const step = tall * (0.32 - rich * 0.12);
    for (let i = 0; i * step < long; i++) for (let j = -5; j < 4; j++) if ((i + j) % 2 === 0) pen.flat(i % 4 === 0 ? d : b, i * step, j * step, step, step);
  },
  // Scales
  (pen, long, tall, [a, b, d], rich) => {
    const step = tall * (0.36 - rich * 0.12);
    for (let i = Math.ceil(long / step) + 1; i >= 0; i--) for (let j = -5; j < 5; j++) {
      const [x, y] = [i * step * 0.8, (j + (i % 2) / 2) * step];
      pen.ball(i % 3 ? b : d, x - step * 0.2, y, step * 0.52, step * 0.5, 0, 0);
      pen.arc(a, tall * 0.045, x - step * 0.2, y, step * 0.5, -1.5, 1.5);
    }
  },
  // A chain of diamonds
  (pen, long, tall, [a, b, d], rich) => {
    const n = 4 + Math.round(rich * 2);
    for (let i = 0; i < n; i++) {
      const [x, y, w, h] = [((i + 0.5) / n) * long, -tall * 0.24 + (i / n) ** 2 * tall * 0.3, (long / n) * 0.52, tall * 0.34 * (1 - i * 0.07)];
      pen.facet(b, [x - w, y], [x, y - h], [x + w, y], [x, y + h]);
      pen.facet(d, [x - w * 0.5, y], [x, y - h * 0.5], [x + w * 0.5, y], [x, y + h * 0.5]);
      if (rich > 0.3) pen.disc(a, x, y, w * 0.16);
    }
    for (let i = 0; i < n * 2; i++) pen.disc(d, ((i + 0.5) / (n * 2)) * long, tall * 0.3, tall * 0.05);
  },
  // Waves
  (pen, long, tall, [, b, d], rich) => {
    const n = 3 + Math.round(rich * 2);
    for (let k = -4; k < 4; k++) pen.stroke(k % 2 ? b : d, tall * 0.13, (c) => {
      const y = k * tall * 0.24;
      c.moveTo(-0.05, y);
      for (let i = 0; i < n * 2; i++) c.quadraticCurveTo(((i + 0.5) / (n * 2)) * long, y + (i % 2 ? 0.26 : -0.26) * tall, ((i + 1) / (n * 2)) * long, y);
    });
  },
  // Bands along the bill
  (pen, long, tall, [, b, d], rich) => {
    const n = 2 + Math.round(rich * 2);
    for (let k = 0; k < n; k++) pen.stroke(k % 2 ? d : b, (tall / n) * 0.34, (c) => {
      const y = mix(-tall * 0.55, tall * 0.34, n > 1 ? k / (n - 1) : 0.5);
      c.moveTo(-0.05, y);
      c.bezierCurveTo(long * 0.4, y - tall * 0.3, long * 0.85, y - tall * 0.2, long * 1.02, tall * 0.34);
    });
  },
  // Targets
  (pen, long, tall, [a, b, d], rich) => {
    const n = 3 + Math.round(rich);
    for (let i = 0; i < n; i++) {
      const [x, y, r] = [((i + 0.52) / n) * long, i % 2 ? tall * 0.02 : -tall * 0.2, tall * (0.4 - i * 0.055)];
      [b, a, d, a].forEach((tone, k) => pen.disc(tone, x, y, r * (1 - k * 0.27)));
    }
  },
  // Feathers: arrow bands towards the tip
  (pen, long, tall, [, b, d], rich) => {
    const n = 5 + Math.round(rich * 3);
    for (let i = 0; i < n; i++) {
      const x = ((i + 0.2) / n) * long;
      const w = (long / n) * 0.5;
      pen.facet(i % 2 ? d : b, [x - w, -tall], [x, -tall], [x + w * 1.5, -tall * 0.1], [x, tall * 0.7], [x - w, tall * 0.7], [x + w * 0.5, -tall * 0.1]);
    }
  },
  // Teeth from both edges
  (pen, long, tall, [, b, d], rich) => {
    const n = 5 + Math.round(rich * 3);
    for (let i = 0; i < n; i++) {
      const [x, w] = [(i / n) * long, long / n];
      pen.facet(b, [x, -tall], [x + w, -tall], [x + w / 2, -tall * 0.16]);
      pen.facet(d, [x + w / 2, tall * 0.6], [x + w * 1.5, tall * 0.6], [x + w, -tall * 0.08]);
    }
  },
  // Slanted like a sweet
  (pen, long, tall, [, b, d], rich) => {
    const n = 5 + Math.round(rich * 4);
    for (let i = -2; i < n; i++) {
      const [x, w] = [(i / n) * long, (long / n) * 0.55];
      pen.facet(i % 2 ? d : b, [x + tall * 0.8, -tall], [x + tall * 0.8 + w, -tall], [x + w, tall * 0.7], [x, tall * 0.7]);
    }
  },
  // Petals on a stem
  (pen, long, tall, [, b, d], rich) => {
    const n = 4 + Math.round(rich * 2);
    pen.stroke(b, tall * 0.06, (c) => {
      c.moveTo(0, -tall * 0.16);
      c.quadraticCurveTo(long * 0.6, -tall * 0.4, long, tall * 0.3);
    });
    for (let i = 0; i < n; i++) for (const s of [-1, 1]) {
      const x = ((i + 0.6) / n) * long * 0.94;
      pen.disc(i % 2 ? d : b, x, -tall * 0.2 + s * tall * 0.24 + (i / n) ** 2 * tall * 0.2, (long / n) * 0.44, tall * 0.12, s * 0.6);
    }
  },
];

interface Bill {
  ornament: number;
  paints: Paints;
  long: number;
  tall: number;
  /** How far the bill is open, in radians */
  open?: number;
  /** Where the paint ends, from 0 to 1, for the bill that is not finished */
  done?: number;
}

function drawBill(pen: Pen, { ornament, paints, long, tall, open = 0, done = 1 }: Bill, rich: number) {
  const { look } = pen;
  const dark = lerpColor(look.ink, paints[1], 0.12);
  const raw = lerpColor(look.pale, look.ink, 0.06);
  const half = (trace: (c: Ctx) => void, lower: boolean, which: Paints) => {
    pen.form(done < 1 ? raw : which[0], trace, 0.034, look.ink);
    pen.clip(trace, () => {
      const paint = () => {
        pen.flat(which[0], -0.1, -tall, long + 0.2, tall * 2);
        ORNAMENTS[ornament % ORNAMENTS.length](pen, long, tall, which, rich);
        if (done === 1) pen.form(dark, (c) => {
          c.moveTo(long * 0.86, -tall);
          c.quadraticCurveTo(long * 0.82, -tall * 0.2, long * 0.9, tall);
          c.lineTo(long * 1.1, tall);
          c.lineTo(long * 1.1, -tall);
        }, 0);
      };
      if (done < 1) {
        // Pencil lines wait for the brush
        for (let i = 1; i < 7; i++) pen.arc(lerpColor(raw, look.ink, 0.35), 0.008, i * long * 0.16 - 0.2, 0, tall * 0.8, -1.2, 1.2);
        pen.clip((c) => {
          c.moveTo(0, -tall);
          for (let k = 0; k <= 8; k++) c.lineTo(long * (done + (k % 2 ? 0.035 : -0.02)), mix(-tall, tall, k / 8));
          c.lineTo(0, tall);
        }, paint);
      } else paint();
      // Light from above and shade below
      if (!lower) pen.stroke(withAlpha(look.pale, 0.5), tall * 0.07, (c) => {
        c.moveTo(long * 0.1, -tall * 0.53);
        c.bezierCurveTo(long * 0.34, -tall * 0.78, long * 0.66, -tall * 0.76, long * 0.8, -tall * 0.5);
      });
      else pen.flat(withAlpha(look.ink, 0.2), 0, tall * 0.36, long, tall * 0.4);
      pen.flat(dark, -0.05, -tall, 0.085, tall * 2);
    });
  };
  pen.at(0, 0, 1, (p) => {
    if (open > 0) p.form(lerpColor(near(look, 5, 0.42), look.ink, 0.3), (c) => {
      c.moveTo(0, 0);
      c.lineTo(long * 0.46, tall * 0.1);
      c.lineTo(long * 0.4, tall * 0.32);
      c.lineTo(0, tall * 0.3);
    }, 0);
  });
  const [a, b, d] = paints;
  pen.at(0, 0, 1, () => half(lowerBill(long, tall), true, [b, a, d]), open);
  pen.at(0, 0, 1, () => half(upperBill(long, tall), false, [a, b, d]), -open * 0.6);
}

// ── Toucans. Feet on y = 0, about one unit tall, looking to the right. ─────────

interface Coat {
  body: string;
  /** Rim that keeps the black body apart from a dark forest */
  edge: string;
  wing: string;
  bib: string;
  collar: string;
  rump: string;
  ring: string;
  iris: string;
  foot: string;
}

interface Stance {
  bill: Bill;
  eye?: 'open' | 'shut' | 'cross' | 'up';
  nod?: number;
  /** The head lies on the back */
  asleep?: boolean;
  wing?: 'fold' | 'lift';
  head?: Dot;
}

function toucanHead(pen: Pen, coat: Coat, { bill, eye = 'open', asleep }: Stance, rich: number) {
  const { look } = pen;
  const skull = (c: Ctx) => c.ellipse(0, 0, 0.215, 0.205, 0, 0, TAU);
  pen.form(coat.body, skull, pen.rim, coat.edge);
  pen.clip(skull, () => {
    pen.blob(coat.bib, [[-0.02, 0.05], [0.12, 0], [0.3, -0.05], [0.3, 0.3], [-0.04, 0.3], [-0.12, 0.17]], 0);
  });
  pen.at(0.13, 0.02, 1, (p) => drawBill(p, bill, rich));
  // Bare skin and a calm eye
  pen.blob(coat.ring, [[-0.1, -0.05], [-0.03, -0.14], [0.09, -0.13], [0.14, -0.03], [0.07, 0.06], [-0.05, 0.05]], 0.016);
  const [ex, ey] = [0.02, -0.045];
  if (eye === 'shut' || asleep) {
    pen.disc(lerpColor(coat.ring, look.pale, 0.3), ex, ey, 0.058);
    pen.arc(look.ink, 0.02, ex, ey - 0.01, 0.048, 0.15, Math.PI - 0.15);
    return;
  }
  pen.ball(coat.iris, ex, ey, 0.06, undefined, 0, 0.018);
  const [gx, gy] = eye === 'cross' ? [0.024, 0.014] : eye === 'up' ? [0.018, -0.022] : [0.012, 0];
  pen.disc(look.ink, ex + gx, ey + gy, 0.033);
  pen.disc(look.pale, ex + gx - 0.012, ey + gy - 0.013, 0.012);
}

const BODY: readonly Dot[] = [[0.06, -0.96], [-0.09, -0.88], [-0.19, -0.7], [-0.31, -0.44], [-0.33, -0.19], [-0.19, -0.04], [0.06, -0.02], [0.23, -0.13], [0.32, -0.36], [0.3, -0.6], [0.26, -0.82], [0.18, -0.95]];

function toucan(pen: Pen, coat: Coat, stance: Stance, rich: number) {
  const { look } = pen;
  const { asleep, nod = 0, wing = 'fold', head = [0.09, -0.87] } = stance;
  // Tail behind the branch
  for (const [x, w] of [[-0.05, 0.05], [0.02, 0.05], [-0.015, 0.055]]) pen.form(coat.body, (c) => {
    c.moveTo(-0.24, -0.24);
    c.lineTo(-0.36 + x - w, 0.3);
    c.quadraticCurveTo(-0.36 + x, 0.4, -0.33 + x + w, 0.31);
    c.lineTo(-0.1, -0.12);
    c.closePath();
  }, 0.02, coat.edge);
  pen.blob(coat.rump, [[-0.29, -0.2], [-0.2, -0.03], [-0.06, 0.01], [-0.14, 0.12], [-0.28, 0.08], [-0.34, -0.04]], 0.018);
  const trace = (c: Ctx) => traceSmooth(c, BODY);
  pen.form(coat.body, trace, pen.rim, coat.edge);
  pen.clip(trace, () => {
    pen.blob(coat.collar, [[-0.07, -0.96], [0.3, -1], [0.36, -0.6], [0.2, -0.42], [0.04, -0.52], [-0.04, -0.72]], 0);
    pen.blob(coat.bib, [[-0.03, -0.98], [0.3, -1], [0.34, -0.64], [0.2, -0.49], [0.075, -0.57], [0, -0.75]], 0);
    for (let i = 0; i < 4; i++) pen.curve(lerpColor(coat.bib, look.ink, 0.16), 0.01, [[0.07 + i * 0.045, -0.64 + i * 0.02], [0.09 + i * 0.045, -0.61 + i * 0.02], [0.11 + i * 0.045, -0.64 + i * 0.02]]);
  });
  if (wing === 'lift') {
    const plume = (c: Ctx) => traceSmooth(c, [[0, -0.6], [-0.2, -0.84], [-0.5, -1.04], [-0.76, -1.08], [-0.74, -0.92], [-0.66, -0.76], [-0.5, -0.56], [-0.28, -0.38], [-0.06, -0.36]]);
    pen.form(coat.wing, plume, 0.022, coat.edge);
    pen.clip(plume, () => {
      for (let i = 0; i < 6; i++) pen.line(coat.edge, 0.011, [-0.28 - i * 0.03, -0.44 - i * 0.05], [-0.5 - i * 0.06, -0.52 - i * 0.095]);
      for (let i = 0; i < 5; i++) pen.arc(coat.edge, 0.011, -0.08 - i * 0.08, -0.58 - i * 0.07, 0.055, 0.8, 3.4);
    });
  }
  else {
    const plume = (c: Ctx) => traceSmooth(c, [[-0.1, -0.7], [0.03, -0.55], [0.03, -0.34], [-0.1, -0.16], [-0.34, 0.02], [-0.33, -0.2], [-0.25, -0.5]]);
    pen.form(coat.wing, plume, 0.02, coat.edge);
    pen.clip(plume, () => {
      for (let j = 0; j < 3; j++) for (let i = 0; i < 4; i++) pen.arc(coat.edge, 0.011, -0.2 + i * 0.085 - j * 0.05, -0.56 + j * 0.11, 0.05, 0.2, Math.PI - 0.2);
      for (const k of [0, 1, 2]) pen.line(coat.edge, 0.011, [-0.06 - k * 0.07, -0.26 + k * 0.03], [-0.27 - k * 0.015, -0.07 + k * -0.03]);
    });
  }
  // Two toes to the front
  for (const x of [-0.03, 0.12]) {
    pen.limb(coat.foot, [[x - 0.02, -0.06], [x, 0]], [0.024, 0.022], 0.014);
    for (const dx of [-0.02, 0.035]) pen.limb(coat.foot, [[x, -0.005], [x + dx, 0.025], [x + dx, 0.06]], [0.02, 0.02, 0.012], 0.014);
  }
  if (asleep) pen.at(0, -0.87, 1, (p) => toucanHead(p, coat, stance, rich), -0.62 + nod, true);
  else pen.at(head[0], head[1], 1, (p) => toucanHead(p, coat, stance, rich), nod);
}

// ── Leaves, fruit and nests ─────────

type LeafKind = 'split' | 'long' | 'fan' | 'heart';
const LEAVES: readonly LeafKind[] = ['split', 'long', 'heart', 'fan'];

/** A leaf that grows from (0, 0) to the right, one unit long */
function leaf(pen: Pen, kind: LeafKind, color: string, vein: string, rim: number, dark: string) {
  if (kind === 'long') {
    const trace = (c: Ctx) => {
      c.moveTo(0, 0);
      c.bezierCurveTo(0.2, -0.24, 0.7, -0.22, 1, 0);
      c.bezierCurveTo(0.7, 0.2, 0.2, 0.22, 0, 0);
    };
    pen.form(color, trace, rim);
    pen.clip(trace, () => {
      pen.form(dark, (c) => {
        c.moveTo(0, 0);
        c.quadraticCurveTo(0.5, -0.03, 1, 0);
        c.lineTo(1, 0.3);
        c.lineTo(0, 0.3);
      }, 0);
      for (let i = 1; i < 9; i++) for (const s of [-1, 1]) pen.line(vein, 0.01, [i * 0.1, 0], [i * 0.1 + 0.11, s * 0.2]);
    });
    pen.line(vein, 0.02, [0, 0], [0.96, 0]);
  } else if (kind === 'fan') {
    for (let i = 0; i < 9; i++) {
      const a = (i / 8 - 0.5) * 2.5;
      const l = 0.98 - Math.abs(i - 4) * 0.06;
      const tip = polar(l, a);
      const [p, q] = [polar(l * 0.6, a - 0.13), polar(l * 0.6, a + 0.13)];
      pen.form(i % 2 ? color : dark, (c) => {
        c.moveTo(0, 0);
        c.quadraticCurveTo(p[0], p[1], tip[0], tip[1]);
        c.quadraticCurveTo(q[0], q[1], 0, 0);
      }, rim * 0.7);
      pen.line(vein, 0.01, [0, 0], polar(l * 0.86, a));
    }
  } else {
    const trace = (c: Ctx) => {
      c.moveTo(0.1, 0);
      c.bezierCurveTo(-0.1, -0.26, 0.12, -0.5, 0.4, -0.42);
      c.bezierCurveTo(0.7, -0.34, 0.9, -0.14, 1, 0);
      c.bezierCurveTo(0.9, 0.14, 0.7, 0.34, 0.4, 0.42);
      c.bezierCurveTo(0.12, 0.5, -0.1, 0.26, 0.1, 0);
      if (kind === 'split') for (const s of [-1, 1]) for (const [x, y, r] of [[0.36, 0.17, 0.05], [0.52, 0.15, 0.04]]) {
        c.moveTo(x + r, s * y);
        c.ellipse(x, s * y, r * 1.2, r * 0.55, s * 0.7, 0, TAU, true);
      }
    };
    pen.form(color, trace, rim);
    pen.clip(trace, () => {
      pen.form(dark, (c) => c.rect(0, 0, 1, 0.5), 0);
      for (const s of [-1, 1]) for (let i = 0; i < 5; i++) pen.curve(vein, 0.012, [[0.12 + i * 0.16, 0], [0.24 + i * 0.16, s * 0.16], [0.3 + i * 0.17, s * 0.4]]);
    });
    pen.line(vein, 0.022, [0.08, 0], [0.95, 0]);
  }
}

const fig = (pen: Pen, color: string, x: number, y: number, r: number, turn = 0) => pen.at(x, y, r, (p) => {
  const trace = (c: Ctx) => traceSmooth(c, [[0, -1.1], [0.34, -0.72], [0.95, 0.06], [0.72, 0.8], [0, 1], [-0.72, 0.8], [-0.95, 0.06], [-0.34, -0.72]]);
  p.form(color, trace, 0.16);
  p.clip(trace, () => {
    p.disc(withAlpha(p.look.ink, 0.22), 0.5, 0.5, 0.8, 0.9);
    for (const k of [-0.5, 0, 0.5]) p.curve(light(p.look, color, 0.4), 0.07, [[k * 0.3, -0.8], [k * 0.9, 0], [k * 0.7, 0.7]]);
  });
  p.line(deep(p.look, color, 0.6), 0.2, [0, -1.05], [0.12, -1.4]);
}, turn);

/** A long woven bag with a door and somebody at home */
function nest(pen: Pen, straw: string, rim: number, lodger?: string) {
  const { look } = pen;
  const trace = (c: Ctx) => traceSmooth(c, [[0, 0], [0.05, 0.2], [0.1, 0.42], [0.2, 0.62], [0.17, 0.84], [0, 0.92], [-0.17, 0.84], [-0.2, 0.62], [-0.1, 0.42], [-0.05, 0.2]]);
  pen.form(straw, trace, rim);
  pen.clip(trace, () => {
    for (let j = 0; j < 12; j++) for (let i = 0; i < 6; i++) pen.line(j % 2 ? deep(look, straw, 0.28) : light(look, straw, 0.35), 0.014, [-0.22 + i * 0.08 + (j % 2) * 0.03, 0.06 + j * 0.075], [-0.17 + i * 0.08 + (j % 2) * 0.03, 0.1 + j * 0.075]);
  });
  pen.ball(deep(look, straw, 0.75), 0.02, 0.63, 0.085, 0.095, 0, rim);
  if (lodger) {
    pen.ball(lodger, 0.02, 0.655, 0.06, 0.06, 0, 0.012);
    pen.facet(near(look, 40, 0.7), [0.005, 0.66], [0.035, 0.66], [0.02, 0.7]);
    for (const s of [-1, 1]) pen.disc(look.ink, 0.02 + s * 0.026, 0.638, 0.009);
  }
}

// ── The contest. Each scene stands on the branch, about its middle. ─────────

interface Stage {
  coat: Coat;
  rich: number;
  bill: (more?: Partial<Bill>) => Bill;
  /** Another bill for a second toucan */
  other: (more?: Partial<Bill>) => Bill;
  green: string;
  fruit: string;
  brown: string;
}

function lizard(pen: Pen, { green }: Stage, brush: string) {
  const { look } = pen;
  const skin = lerpColor(green, look.pale, 0.12);
  pen.limb(skin, [[-0.02, -0.52], [0.06, -0.4], [-0.02, -0.27], [0, -0.16]], [0.012, 0.022, 0.032, 0.05], 0.018);
  for (const [s, y] of [[-1, -0.12], [1, -0.1]]) pen.limb(skin, [[s * 0.03, y], [s * 0.1, y - 0.03], [s * 0.12, y - 0.1]], [0.018, 0.016, 0.014], 0.014);
  pen.blob(skin, [[0, -0.2], [0.055, -0.1], [0.05, 0.05], [0, 0.12], [-0.05, 0.05], [-0.055, -0.1]], 0.018);
  for (let i = 0; i < 4; i++) pen.disc(near(look, 50, 0.75), 0, -0.13 + i * 0.055, 0.014, 0.016);
  pen.limb(skin, [[-0.04, 0.05], [-0.1, 0.08], [-0.08, 0.15]], [0.016, 0.014, 0.014], 0.014);
  pen.line(look.ink, 0.034, [0.12, 0.05], [0.02, 0.27]);
  pen.line(near(look, 35, 0.6), 0.02, [0.12, 0.05], [0.02, 0.27]);
  pen.blob(brush, [[0.035, 0.24], [0.005, 0.24], [-0.015, 0.32], [0, 0.37], [0.03, 0.31]], 0.014);
  pen.limb(skin, [[0.04, 0.04], [0.11, 0.06], [0.08, 0.14]], [0.016, 0.014, 0.016], 0.014);
  pen.blob(skin, [[0, 0.08], [0.06, 0.13], [0.045, 0.22], [0, 0.26], [-0.045, 0.22], [-0.06, 0.13]], 0.018);
  for (const s of [-1, 1]) {
    pen.ball(look.pale, s * 0.045, 0.14, 0.024, undefined, 0, 0.012);
    pen.disc(look.ink, s * 0.045, 0.148, 0.011);
  }
  // A beret, of course
  pen.ball(near(look, 5, 0.48), 0.01, 0.1, 0.07, 0.03, 0.1, 0.014);
}

function frog(pen: Pen, color: string) {
  const { look } = pen;
  const dark = deep(look, color, 0.2);
  pen.limb(dark, [[-0.06, -0.09], [-0.2, -0.13], [-0.13, 0], [-0.2, 0.005]], [0.04, 0.03, 0.02, 0.014], 0.016);
  pen.blob(color, [[-0.13, -0.08], [-0.06, -0.19], [0.06, -0.24], [0.15, -0.2], [0.14, -0.1], [0.02, -0.03]], 0.018);
  pen.limb(color, [[-0.05, -0.07], [-0.13, -0.15], [-0.04, -0.01], [0.02, 0]], [0.045, 0.036, 0.022, 0.014], 0.016);
  pen.limb(color, [[0.07, -0.09], [0.11, -0.04], [0.15, 0]], [0.026, 0.02, 0.016], 0.014);
  pen.blob(light(look, color, 0.55), [[0.02, -0.06], [0.13, -0.1], [0.15, -0.15], [0.06, -0.12]], 0);
  pen.ball(color, 0.08, -0.25, 0.042, undefined, 0, 0.016);
  pen.disc(look.pale, 0.085, -0.255, 0.028);
  pen.disc(look.ink, 0.092, -0.255, 0.015);
  pen.arc(look.ink, 0.01, 0.1, -0.2, 0.05, 0.3, 1.6);
}

/** Small and brown, with the prize */
function judge(pen: Pen, { brown }: Stage) {
  const { look } = pen;
  const wood = near(look, 28, 0.5);
  pen.form(wood, (c) => c.rect(-0.13, -0.2, 0.26, 0.22), 0.02);
  pen.ball(light(look, wood, 0.4), 0, -0.2, 0.14, 0.04, 0, 0.02);
  pen.arc(wood, 0.012, 0, -0.2, 0.05, 0, TAU);
  pen.at(0, -0.21, 1, (p) => {
    p.form(brown, (c) => {
      c.moveTo(0.06, -0.06);
      c.lineTo(0.24, -0.12);
      c.lineTo(0.22, -0.04);
      c.lineTo(0.05, -0.01);
    }, 0.016);
    p.blob(brown, [[-0.02, -0.33], [0.07, -0.29], [0.11, -0.14], [0.06, -0.02], [-0.05, 0], [-0.12, -0.08], [-0.12, -0.2], [-0.1, -0.3]], 0.02);
    p.blob(light(look, brown, 0.6), [[-0.09, -0.17], [-0.03, -0.18], [0, -0.07], [-0.05, -0.02], [-0.1, -0.08]], 0);
    p.facet(near(look, 42, 0.72), [-0.1, -0.265], [-0.18, -0.235], [-0.1, -0.215]);
    p.disc(look.pale, -0.055, -0.255, 0.025);
    p.disc(look.ink, -0.06, -0.255, 0.014);
    p.form(brown, (c) => c.ellipse(-0.07, -0.15, 0.1, 0.045, -0.5, 0, TAU), 0.016);
    for (const x of [-0.03, 0.03]) p.line(look.ink, 0.014, [x, -0.01], [x, 0.02]);
  });
  // Rosette on a ribbon
  const gold = near(look, 46, 0.78);
  pen.at(-0.2, -0.33, 1, (p) => {
    const red = near(look, 5, 0.5);
    for (const s of [-1, 1]) p.poly(red, [[0, 0], [s * 0.035, 0.17], [s * 0.05, 0.15], [s * 0.075, 0.16], [s * 0.05, 0]], 0.014);
    p.form(red, (c) => {
      for (let i = 0; i <= 24; i++) c.lineTo(...polar(i % 2 ? 0.075 : 0.1, (i / 24) * TAU));
      c.closePath();
    }, 0.018);
    p.ball(gold, 0, 0, 0.055, undefined, 0, 0.014);
  });
}

/** Most toucans reach further to the front than to the back, so a scene also has a middle */
const SCENES: readonly (readonly [number, (pen: Pen, stage: Stage) => void])[] = [
  [0.3, (pen, s) => { // Proud, chest out
    toucan(pen, s.coat, { bill: s.bill(), nod: -0.12, eye: 'open' }, s.rich);
  }],
  [0.32, (pen, s) => { // The lizard has got to the middle
    const { look } = pen;
    toucan(pen, s.coat, { bill: s.bill({ done: 0.52, long: 0.86, tall: 0.31 }), eye: 'cross' }, s.rich);
    pen.at(0.8, -1.33, 1, (p) => lizard(p, s, s.bill().paints[1]));
    s.bill().paints.forEach((tone, i) => {
      const x = 0.42 + i * 0.17;
      pen.box(lerpColor(look.pale, look.ink, 0.25), x - 0.06, -0.12, 0.12, 0.13, 0.015, 0.016);
      pen.ball(tone, x, -0.12, 0.06, 0.022, 0, 0.016);
      pen.limb(tone, [[x - 0.03, -0.11], [x - 0.03, -0.05]], [0.014, 0.018], 0);
    });
  }],
  [0.32, (pen, s) => { // Three figs, and nobody may sneeze
    toucan(pen, s.coat, { bill: s.bill({ long: 0.78 }), eye: 'up' }, s.rich);
    const { look } = pen;
    const tones = [s.fruit, near(look, 5, 0.5), s.fruit];
    [[0.62, -1.18, 0.02], [0.645, -1.36, -0.1], [0.61, -1.53, 0.14]].forEach(([x, y, a], i) => fig(pen, tones[i], x, y, 0.092 - i * 0.006, a));
  }],
  [0.18, (pen, s) => { // Longer than the branch is wide: the frog is grateful
    const { look } = pen;
    pen.at(-0.42, 0, 1, (p) => toucan(p, s.coat, { bill: s.bill({ long: 1.36, tall: 0.27 }), eye: 'open', head: [0.09, -0.86] }, s.rich));
    const wood = near(look, 28, 0.42);
    pen.limb(wood, [[1.02, 0.1], [0.98, -0.3], [1.03, -0.72]], [0.05, 0.036, 0.03], 0.022);
    pen.limb(wood, [[1, -0.5], [1.14, -0.7]], [0.026, 0.018], 0.02);
    for (const [x, y, a] of [[1.14, -0.7, -0.4], [0.98, -0.32, 2.7]]) pen.at(x, y, 0.22, (p) => leaf(p, 'heart', s.green, light(look, s.green, 0.4), 0.09, deep(look, s.green, 0.14)), a);
    pen.at(0.42, -1.05, 1.02, (p) => frog(p, lerpColor(near(look, 90, 0.68), look.pale, 0.1)), 0.02);
    // A small bundle on a stick
    pen.line(look.ink, 0.026, [0.24, -1.17], [0.42, -1.33]);
    pen.ball(near(look, 5, 0.52), 0.22, -1.15, 0.055, 0.05, 0, 0.016);
  }],
  [0.1, (pen, s) => { // The prize
    pen.at(-0.2, 0, 1, (p) => toucan(p, s.coat, { bill: s.bill({ long: 0.7, tall: 0.33 }), nod: -0.2, eye: 'shut' }, s.rich));
    pen.at(0.72, 0, 1.1, (p) => judge(p, s));
  }],
  [0.42, (pen, s) => { // A last look
    const { look } = pen;
    toucan(pen, s.coat, { bill: s.bill({ long: 0.62 }), eye: 'open' }, s.rich);
    const [mx, my] = [1.06, -0.84];
    pen.line(look.ink, 0.014, [mx, -1.6], [mx, my - 0.3]);
    pen.at(mx, my, 1, (p) => {
      p.ball(near(look, 42, 0.68), 0, 0, 0.23, 0.3, 0, 0.026);
      const glass = (c: Ctx) => c.ellipse(0, 0, 0.18, 0.25, 0, 0, TAU);
      p.form(lerpColor(near(look, 200, 0.75), look.pale, 0.45), glass, 0.016);
      p.clip(glass, () => {
        p.at(0.24, 0.02, 0.9, (q) => toucanHead(q, s.coat, { bill: s.bill({ long: 0.62 }), eye: 'open' }, s.rich), 0, true);
        for (const k of [0, 0.07]) p.line(withAlpha(look.pale, 0.6), 0.025, [-0.2 + k, 0.1], [0.04 + k, -0.26]);
      });
    });
  }],
  [0.32, (pen, s) => { // Sings, and a berry comes in by mistake
    const { look } = pen;
    toucan(pen, s.coat, { bill: s.bill({ open: 0.3, long: 0.78 }), nod: -0.3, eye: 'shut', wing: 'lift' }, s.rich);
    for (const [x, y] of [[1.02, -0.98], [1.18, -1.12]]) pen.ball(near(look, 5, 0.5), x, y, 0.05, undefined, 0, 0.018);
    for (const k of [0, 1, 2]) pen.arc(pen.look.night ? look.pale : look.ink, 0.016, 0.8, -1.02, 0.16 + k * 0.09, -1.1, -0.35);
  }],
  [0.3, (pen, s) => { // Had bad luck with the colour, so there is a leaf over it
    const { look } = pen;
    toucan(pen, s.coat, { bill: s.bill({ long: 0.72 }), nod: 0.2, eye: 'open' }, s.rich);
    pen.at(0.09, -0.87, 1, (p) => {
      p.at(0.26, -0.03, 0.62, (q) => leaf(q, 'heart', s.green, light(look, s.green, 0.45), 0.034, deep(look, s.green, 0.14)), 0.1);
      const ribbon = near(look, 5, 0.52);
      p.stroke(ribbon, 0.045, (c) => {
        c.moveTo(0.52, -0.27);
        c.quadraticCurveTo(0.6, 0, 0.5, 0.22);
      });
      for (const m of [-1, 1]) p.blob(ribbon, [[0.52, -0.28], [0.52 + m * 0.07, -0.37], [0.52 + m * 0.14, -0.33], [0.52 + m * 0.1, -0.25]], 0.016);
      p.ball(ribbon, 0.52, -0.285, 0.028, undefined, 0, 0.014);
      p.disc(withAlpha(near(look, 5, 0.6), 0.6), 0.01, 0.075, 0.05, 0.03);
    }, 0.2);
  }],
  [0.12, (pen, s) => { // A chick with a cone of bark
    const { look } = pen;
    pen.at(-0.24, 0, 1, (p) => toucan(p, s.coat, { bill: s.bill({ long: 0.66 }), nod: 0.3, eye: 'open' }, s.rich));
    pen.at(0.66, 0, 1.06, (p) => {
      const down = lerpColor(s.coat.body, look.pale, 0.3);
      p.blob(down, [[0, -0.43], [0.13, -0.36], [0.16, -0.16], [0.08, -0.01], [-0.1, -0.01], [-0.17, -0.16], [-0.13, -0.36]], 0.022);
      for (let i = 0; i < 6; i++) p.line(light(look, down, 0.35), 0.012, [-0.1 + (i % 3) * 0.08, -0.2 + Math.floor(i / 3) * 0.08], [-0.09 + (i % 3) * 0.08, -0.16 + Math.floor(i / 3) * 0.08]);
      p.curve(down, 0.022, [[0, -0.42], [-0.03, -0.49], [-0.07, -0.5]]);
      p.ball(look.pale, 0.03, -0.29, 0.045, undefined, 0, 0.014);
      p.disc(look.ink, 0.042, -0.295, 0.026);
      const cone: Dot[] = [[0.09, -0.35], [0.44, -0.27], [0.1, -0.17]];
      p.poly(lerpColor(near(look, 35, 0.72), look.pale, 0.2), cone, 0.02);
      p.clip((c) => cone.forEach((q) => c.lineTo(...q)), () => [0.14, 0.22, 0.3].forEach((x, i) => p.flat(s.bill().paints[i], x, -0.4, 0.04, 0.3)));
      p.curve(look.ink, 0.012, [[0.1, -0.21], [0, -0.215], [-0.15, -0.25]]);
      for (const x of [-0.05, 0.05]) p.line(s.coat.foot, 0.025, [x, -0.01], [x + 0.015, 0.03]);
    });
  }],
  [-0.18, (pen, s) => { // Slept through his turn
    toucan(pen, s.coat, { bill: s.bill({ long: 0.72 }), asleep: true }, s.rich);
  }],
  [0.34, (pen, s) => { // The caterpillar measures
    const { look } = pen;
    toucan(pen, s.coat, { bill: s.bill({ long: 0.84, tall: 0.29 }), eye: 'cross' }, s.rich);
    const worm = near(look, 75, 0.7);
    pen.limb(worm, [[0.34, -1.03], [0.4, -1.14], [0.49, -1.27], [0.58, -1.14], [0.64, -1.06], [0.72, -1.05]], [0.03, 0.034, 0.036, 0.034, 0.034, 0.036], 0.018);
    for (const [x, y] of [[0.39, -1.12], [0.45, -1.24], [0.53, -1.23], [0.59, -1.11]]) pen.disc(near(look, 5, 0.5), x, y, 0.014);
    pen.disc(look.ink, 0.73, -1.065, 0.011);
    for (const s2 of [-1, 1]) pen.line(look.ink, 0.01, [0.72, -1.08], [0.74 + s2 * 0.02, -1.13]);
  }],
  [0, (pen, s) => { // Two friends compare
    pen.at(-0.6, 0, 0.94, (p) => toucan(p, s.coat, { bill: s.bill({ long: 0.68, tall: 0.33 }), nod: -0.16, eye: 'open' }, s.rich));
    pen.at(0.6, 0, 0.94, (p) => toucan(p, s.coat, { bill: s.other({ long: 0.7, tall: 0.33 }), nod: 0.1, eye: 'shut' }, s.rich), 0, true);
  }],
  [0.34, (pen, s) => { // A butterfly has chosen
    const { look } = pen;
    toucan(pen, s.coat, { bill: s.bill({ long: 0.8 }), eye: 'cross' }, s.rich);
    pen.at(0.9, -0.96, 1, (p) => {
      for (const m of [-1, 1]) {
        p.blob(near(look, 46, 0.76), [[0, -0.03], [m * 0.07, -0.2], [m * 0.2, -0.22], [m * 0.2, -0.09], [m * 0.08, -0.02]], 0.016);
        p.blob(near(look, 330, 0.6), [[0, -0.02], [m * 0.1, -0.03], [m * 0.15, 0.05], [m * 0.06, 0.08]], 0.016);
        p.disc(look.pale, m * 0.14, -0.15, 0.028);
        p.curve(look.ink, 0.009, [[0, -0.1], [m * 0.03, -0.17], [m * 0.06, -0.19]]);
      }
      p.limb(look.ink, [[0, -0.1], [0, 0.05]], [0.013, 0.01], 0);
    });
  }],
];

// scheme-mode: semantic — bg tints the forest, foregrounds for bills, leaves and fruit
export const toucanBillStripes: PatternGenerator = {
  name: 'toucan-bill-stripes',
  displayName: 'Toucan Bill Contest',
  description:
    'Toucans in the rainforest hold a contest for the finest bill: striped, dotted and flamed ones, one half painted by a lizard, one with three figs on it, one long enough to be a bridge for a frog, and a small brown bird has the prize.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const toucanSize = getParam(options, paramDefs, 'toucanSize');
    const rich = getParam(options, paramDefs, 'billPattern');
    const rainforest = getParam(options, paramDefs, 'rainforest');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.305, 58);
    const [slideX, slideY, firstScene, firstBill, sceneStep, firstHue] = rolls(forkRand(rand), 6);
    const birdAt = forkPlaces(rand);
    const leafAt = forkPlaces(rand);
    const farAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.026);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // Colours of the forest
    const green = single ? toned(look, look.brights[0], 0.5) : near(look, 145, night ? 0.4 : 0.42);
    const ground = night ? toned(look, lerpColor(bg, green, 0.72), 0.17) : lerpColor(bg, green, single ? 0.26 : 0.36);
    const farTone = night ? toned(look, green, 0.29) : lerpColor(bg, green, single ? 0.42 : 0.56);
    const farther = lerpColor(ground, farTone, 0.45);
    const nearLeaf = [green, lerpColor(green, near(look, 60, 0.6), 0.32), lerpColor(green, near(look, 205, 0.4), 0.35)];
    const wood = lerpColor(near(look, 28, night ? 0.44 : 0.4), green, 0.12);
    const straw = lerpColor(near(look, 42, 0.68), pale, 0.15);
    const body = lerpColor(ink, near(look, 225, 0.3), single ? 0.05 : 0.22);
    const bright = single ? [look.brights[0], pale, look.brights[1]] : look.brights;
    const stage: Omit<Stage, 'bill' | 'other'> = {
      coat: {
        body,
        edge: night ? lerpColor(body, pale, 0.5) : ink,
        wing: lerpColor(body, pale, night ? 0.16 : 0.13),
        bib: lerpColor(pale, near(look, 48, 0.86), single ? 0 : 0.35),
        collar: single ? look.brights[0] : near(look, 5, 0.5),
        rump: single ? look.brights[2] : near(look, 5, 0.52),
        ring: single ? lerpColor(ink, pale, 0.7) : near(look, 200, 0.62),
        iris: single ? pale : near(look, 48, 0.85),
        foot: single ? lerpColor(ink, pale, 0.6) : lerpColor(near(look, 210, 0.55), pale, 0.2),
      },
      rich,
      green,
      fruit: single ? look.brights[1] : near(look, 310, 0.42),
      brown: single ? look.brights[1] : lerpColor(near(look, 26, 0.45), ink, 0.12),
    };

    pen.flat(ground, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    // Far leaves in two steps
    const farStep = 0.95;
    for (const depth of [0, 1]) for (let row = Math.floor(-halfY / farStep) - 1; row <= Math.ceil(halfY / farStep) + 1; row++) for (let col = Math.floor(-halfX / farStep) - 1; col <= Math.ceil(halfX / farStep) + 1; col++) {
      const [there, jx, jy, kind, turn, size] = rolls(farAt(depth, row, col), 6);
      if (there > 0.3 + rainforest * 0.62) continue;
      const tone = depth ? farTone : farther;
      const [x, y] = [(col + jx * 0.8 + depth * 0.4) * farStep, (row + jy * 0.8) * farStep];
      const grow = 0.8 + size * 0.5;
      if (Math.abs(x) > halfX + grow || Math.abs(y) > halfY + grow) continue;
      pen.at(x, y, grow, (p) => leaf(p, pick(LEAVES, kind), tone, lerpColor(tone, ground, 0.6), 0, lerpColor(tone, ground, 0.24)), Math.PI * (0.1 + turn * 0.8) + (jx < 0.5 ? 0 : Math.PI));
    }

    const [across, down] = [1.96, 1.54];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.3 - 0.16];
    const stride = pick([3, 4, 5, 7, 9, 10], sceneStep);
    const rowsFrom = Math.floor((-halfY - offY) / down) - 1;
    const rowsTo = Math.ceil((halfY - offY) / down) + 1;
    const branchY = (row: number, x: number) => offY + row * down + Math.sin(x * 0.55 + row * 2.1) * 0.12 + Math.sin(x * 1.3 + row) * 0.03;

    // Hanging nests in two depths behind the branches
    for (const close of [false, true]) for (let row = rowsFrom; row <= rowsTo; row++) for (let col = Math.floor(-halfX / 1.3) - 1; col <= Math.ceil(halfX / 1.3) + 1; col++) {
      const [there, jx, size, home] = rolls(farAt(close ? 6 : 5, row, col), 4);
      if (there > rainforest * (close ? 0.34 : 0.5)) continue;
      const x = (col + jx * 0.7) * 1.3;
      const y = branchY(row, x) + 0.05;
      const haze = close ? 0 : 0.5;
      pen.curve(lerpColor(wood, farTone, haze), 0.02, [[x, y - 0.1], [x + 0.02, y + 0.1], [x, y + 0.24]]);
      pen.at(x, y + 0.2, close ? 0.82 + size * 0.16 : 0.6 + size * 0.15, (p) => nest(p, lerpColor(straw, farTone, haze), close ? 0.022 : 0.012, home < 0.7 ? lerpColor(pick(bright, home / 0.7), farTone, haze * 0.7) : undefined));
    }

    for (let row = rowsFrom; row <= rowsTo; row++) {
      const shift = offX + wrap(row, 2) * across * 0.5;
      const step = 0.12;
      const [x0, x1] = [Math.floor((-halfX - 0.3) / step) * step, halfX + 0.3];
      // The branch: thicker and thinner, with moss and rings
      const bough = (c: Ctx) => {
        const thick = (x: number) => 0.075 + Math.sin(x * 0.9 + row * 3) * 0.022;
        for (let x = x0; x <= x1 + step; x += step) c.lineTo(x, branchY(row, x) - 0.005 + Math.sin(x * 7) * 0.005);
        for (let x = x1 + step; x >= x0; x -= step) c.lineTo(x, branchY(row, x) + thick(x) * 2 + Math.sin(x * 5) * 0.01);
        c.closePath();
      };
      pen.form(wood, bough, pen.rim);
      pen.clip(bough, () => {
        for (let k = 0; k < 3; k++) pen.stroke(k ? deep(look, wood, 0.26) : light(look, wood, 0.25), 0.018, (c) => {
          for (let x = x0; x <= x1; x += step) {
            const y = branchY(row, x) + 0.035 + k * 0.045 + Math.sin(x * 3 + k * 2) * 0.012;
            if (Math.sin(x * 2.3 + k * 1.7 + row) > -0.35) c.lineTo(x, y);
            else c.moveTo(x, y);
          }
        });
      });

      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      // Leaves that hang behind the birds
      for (let col = from * 2; col <= to * 2 + 1; col++) {
        const [there, kind, turn, size, tone, fruits] = rolls(leafAt(row, col), 6);
        const x = shift + (col + 0.5) * across * 0.5 + (turn - 0.5) * 0.2;
        if (there > 0.25 + rainforest * 0.7) continue;
        const y = branchY(row, x) + 0.1;
        const color = pick(nearLeaf, tone);
        const vein = light(look, color, 0.42);
        for (const k of [0, 1]) pen.at(x + k * 0.06, y, 0.42 + size * 0.2 - k * 0.08, (p) => leaf(p, pick(LEAVES, kind), color, vein, 0.045, deep(look, color, 0.16)), Math.PI * (0.32 + turn * 0.3) + k * (turn < 0.5 ? 0.85 : -0.85));
        if (fruits < 0.45 * rainforest + 0.1) for (const [dx, dy, r] of [[0.1, 0.2, 0.066], [-0.04, 0.24, 0.072], [0.05, 0.33, 0.066]]) {
          pen.line(deep(look, wood, 0.3), 0.012, [x + 0.03, y - 0.02], [x + dx, y + dy - r]);
          pen.ball(fruits < 0.2 ? near(look, 5, 0.5) : near(look, 40, 0.68), x + dx, y + dy, r, undefined, 0, 0.02);
          pen.disc(withAlpha(pale, 0.6), x + dx - r * 0.3, y + dy - r * 0.35, r * 0.22);
        }
      }
      for (let col = from; col <= to; col++) {
        const [side, tint, wobble] = rolls(birdAt(row, col), 3);
        const x = shift + col * across + (wobble - 0.5) * 0.12;
        const y = branchY(row, x);
        if (Math.abs(x) > halfX + 1.6 || y < -halfY - 0.5 || y > halfY + 1.8) continue;
        const serial = col + row * 5;
        const [middle, scene] = SCENES[wrap(serial * stride + Math.floor(firstScene * SCENES.length), SCENES.length)];
        const palette = (k: number): Paints => {
          const a = bright[wrap(serial * 2 + k + Math.floor((firstHue + tint * 0.3) * 7), bright.length)];
          const b = distinct(a, [...bright.slice(wrap(serial + k, bright.length)), ...bright, pale, ink], 120);
          const d = [pale, ...bright, ink].find((color) => distinct(a, [color], 90) === color && distinct(b, [color], 90) === color && contrastRatio(color, a) > 1.3 && contrastRatio(color, b) > 1.3) ?? pale;
          return [a, b, d];
        };
        const bill = (k: number) => (more: Partial<Bill> = {}): Bill => ({ ornament: wrap(serial * 5 + k * 7 + Math.floor(firstBill * ORNAMENTS.length), ORNAMENTS.length), paints: palette(k), long: 0.82, tall: 0.36, ...more });
        const coat = single ? stage.coat : { ...stage.coat, ring: near(look, pick([200, 45, 200, 130, 12], tint), 0.62), bib: lerpColor(pale, near(look, pick([48, 48, 20], wobble), 0.8), pick([0.35, 0.05, 0.6], tint)) };
        const way = side < 0.5 ? -1 : 1;
        pen.at(x - middle * way * toucanSize, y + 0.02, toucanSize, (p) => scene(p, { ...stage, coat, bill: bill(0), other: bill(1) }), 0, way < 0);
      }
    }
    ctx.restore();
  },
};
