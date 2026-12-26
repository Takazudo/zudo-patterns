import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shapeSize', label: 'Shape Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'acts', label: 'Acts', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'spareness', label: 'Spareness', min: 0, max: 1, step: 0.05, defaultValue: 0.35 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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

// ── Animals ─────────

type Mood = 'smile' | 'joy' | 'oh' | 'calm' | 'cross' | 'proud' | 'dizzy';
type Side = -1 | 1;

/** The three colours of the troupe on one ground */
interface Troupe {
  ground: string;
  circle: string;
  triangle: string;
  square: string;
  /** Limbs, ropes and all that is thin */
  thin: string;
  extra: string;
  floor: string;
}

const FLOOR = 0.7;

/** Two eyes and a mouth. `r` is half the width of the face. */
function face(pen: Pen, on: string, x: number, y: number, r: number, mood: Mood, turn = 0) {
  const color = distinct(on, [pen.look.ink, pen.look.pale], 110);
  pen.at(x, y, r, (p) => {
    for (const s of [-1, 1]) {
      const ex = s * 0.5;
      if (mood === 'joy') p.arc(color, 0.15, ex, 0.04, 0.19, Math.PI, TAU);
      else if (mood === 'calm' || mood === 'proud') p.arc(color, 0.15, ex, -0.1, 0.19, 0, Math.PI);
      else if (mood === 'dizzy') for (const k of [-1, 1]) p.line(color, 0.13, [ex - 0.17, -0.17 * k], [ex + 0.17, 0.17 * k]);
      else p.disc(color, ex, 0, 0.16, mood === 'oh' ? 0.22 : 0.19);
      if (mood === 'cross') p.line(color, 0.13, [s * 0.8, -0.46], [s * 0.28, -0.28]);
    }
    if (mood === 'oh' || mood === 'dizzy') p.disc(color, 0, 0.56, 0.17, 0.2);
    else if (mood === 'cross') p.line(color, 0.14, [-0.24, 0.56], [0.24, 0.56]);
    else if (mood === 'joy') p.form(color, (c) => {
      c.arc(0, 0.36, 0.34, 0, Math.PI);
      c.closePath();
    }, 0);
    else p.arc(color, 0.14, mood === 'proud' ? 0.1 : 0, 0.3, 0.24, 0.25, Math.PI - 0.25);
  }, turn, false, 0.09);
}

/** Bodies stand with their lowest point on y */
const round = (pen: Pen, color: string, x: number, y: number, r: number, mood?: Mood, turn = 0) => {
  pen.disc(color, x, y - r, r);
  if (mood) face(pen, color, x, y - r, r * 0.6, mood, turn);
};
const block = (pen: Pen, color: string, x: number, y: number, r: number, mood?: Mood) => {
  pen.flat(color, x - r, y - r * 2, r * 2, r * 2);
  if (mood) face(pen, color, x, y - r * 1.08, r * 0.62, mood);
};
const peak = (pen: Pen, color: string, x: number, y: number, r: number, mood?: Mood) => {
  pen.facet(color, [x - r * 1.12, y], [x + r * 1.12, y], [x, y - r * 1.95]);
  if (mood) face(pen, color, x, y - r * 0.62, r * 0.46, mood);
};
const limb = (pen: Pen, color: string, ...points: Dot[]) => pen.curve(color, 0.045, points);
const legs = (pen: Pen, color: string, x: number, y: number, wide: number, long: number) => {
  for (const s of [-1, 1]) pen.line(color, 0.045, [x + s * wide, y - 0.02], [x + s * wide, y + long - 0.02], [x + s * (wide + 0.07), y + long - 0.02]);
};
/** Both arms from the sides of a body, up or down */
const arms = (pen: Pen, color: string, x: number, y: number, wide: number, up: number) => {
  for (const s of [-1, 1]) limb(pen, color, [x + s * wide, y], [x + s * (wide + 0.13), y - up * 0.08], [x + s * (wide + 0.12), y - up * 0.3]);
};
const half = (pen: Pen, color: string, x: number, y: number, r: number, from: number) => pen.form(color, (c) => {
  c.arc(x, y, r, from, from + Math.PI);
  c.closePath();
}, 0);

// ── The acts. Each fits into -0.9 … 0.9, the floor is at 0.7. ─────────

const ACTS: readonly ((pen: Pen, t: Troupe, side: Side) => void)[] = [
  // The square lifts all of them. Nobody says thank you.
  (pen, t) => {
    legs(pen, t.thin, 0, FLOOR - 0.12, 0.14, 0.12);
    block(pen, t.square, 0, FLOOR - 0.12, 0.27, 'cross');
    for (const s of [-1, 1]) limb(pen, t.thin, [s * 0.27, 0.34], [s * 0.45, 0.24], [s * 0.4, 0.0]);
    pen.line(t.thin, 0.05, [-0.56, -0.02], [0.56, -0.02]);
    round(pen, t.circle, -0.26, -0.04, 0.22, 'joy');
    peak(pen, t.triangle, 0.28, -0.04, 0.22, 'smile');
    pen.line(t.thin, 0.045, [-0.36, -0.5], [0.4, -0.5]);
    round(pen, t.extra, 0.02, -0.52, 0.14, 'proud');
    for (const s of [-1, 1]) pen.disc(t.extra, s * 0.42, 0.14 + s * 0.02, 0.026, 0.04);
  },
  // The triangle is the tent and holds everything
  (pen, t) => {
    peak(pen, t.triangle, 0, FLOOR, 0.72);
    face(pen, t.triangle, 0, -0.12, 0.17, 'calm');
    pen.facet(t.ground, [-0.36, FLOOR], [0.36, FLOOR], [0, 0.12]);
    round(pen, t.circle, -0.1, FLOOR, 0.15, 'joy');
    block(pen, t.square, 0.16, FLOOR, 0.1, 'smile');
    pen.line(t.thin, 0.04, [0, -0.7], [0, -0.9]);
    pen.facet(t.circle, [0.01, -0.92], [0.24, -0.84], [0.01, -0.75]);
  },
  // Juggling. One of the balls is the little brother.
  (pen, t) => {
    legs(pen, t.thin, 0, FLOOR - 0.13, 0.1, 0.13);
    round(pen, t.circle, 0, FLOOR - 0.12, 0.29, 'smile');
    arms(pen, t.thin, 0, 0.26, 0.28, 1);
    for (let i = 0; i < 5; i++) {
      const [x, y] = polar(0.62, Math.PI + 0.36 + i * 0.605, 0, 0.06);
      const tiny = i === 3;
      pen.disc([t.triangle, t.square, t.extra][i % 3], x, y * 1.12, tiny ? 0.13 : 0.1);
      if (tiny) face(pen, [t.triangle, t.square, t.extra][i % 3], x, y * 1.12, 0.07, 'oh');
    }
  },
  // A seesaw that is already decided
  (pen, t) => {
    peak(pen, t.triangle, 0, FLOOR, 0.2, 'cross');
    pen.line(t.thin, 0.06, [-0.8, 0.62], [0.8, 0.0]);
    round(pen, t.circle, -0.48, 0.46, 0.34, 'proud');
    pen.at(0.64, -0.36, 1, (p) => {
      block(p, t.square, 0, 0, 0.13, 'oh');
      arms(p, t.thin, 0, -0.14, 0.13, 0.6);
    }, 0.3);
    for (const x of [0.52, 0.64, 0.76]) pen.line(t.thin, 0.03, [x, -0.16], [x + 0.02, -0.06]);
  },
  // On the rope with an umbrella of half a circle
  (pen, t) => {
    for (const s of [-1, 1]) {
      block(pen, t.square, s * 0.76, FLOOR, 0.14, s < 0 ? 'cross' : 'calm');
      limb(pen, t.thin, [s * 0.76, 0.43], [s * 0.76, 0.3], [s * 0.76, 0.18]);
    }
    pen.curve(t.thin, 0.035, [[-0.76, 0.18], [0, 0.27], [0.76, 0.18]]);
    pen.facet(t.triangle, [0, 0.26], [-0.3, -0.26], [0.3, -0.26]);
    face(pen, t.triangle, 0, -0.12, 0.13, 'oh');
    limb(pen, t.thin, [0.22, -0.12], [0.36, -0.2], [0.42, -0.42]);
    limb(pen, t.thin, [-0.22, -0.12], [-0.38, -0.08], [-0.48, -0.2]);
    pen.line(t.thin, 0.03, [0.42, -0.36], [0.42, -0.62]);
    half(pen, t.circle, 0.42, -0.58, 0.26, Math.PI);
  },
  // The clown. The front row sleeps.
  (pen, t) => {
    pen.disc(t.circle, 0, 0.12, 0.42);
    face(pen, t.circle, 0, 0.08, 0.24, 'joy');
    pen.disc(t.extra, 0, 0.09, 0.07);
    pen.facet(t.triangle, [-0.24, -0.24], [0.24, -0.24], [0, -0.76]);
    pen.disc(t.square, 0, -0.78, 0.075);
    for (const s of [-1, 1]) {
      pen.disc(t.extra, s * 0.44, 0.0, 0.13);
      half(pen, t.triangle, s * 0.2, FLOOR, 0.17, Math.PI);
    }
    block(pen, t.square, 0.72, FLOOR, 0.13, 'calm');
    peak(pen, t.square, -0.72, FLOOR, 0.13, 'calm');
  },
  // The trapeze, a little too late
  (pen, t) => {
    for (const [x, by] of [[-0.62, 0.22], [0.62, -0.1]]) for (const s of [-1, 1]) pen.line(t.thin, 0.026, [x + s * 0.12, -1.3], [x + by + s * 0.12, -0.32]);
    for (const x of [-0.4, 0.52]) pen.line(t.thin, 0.05, [x - 0.16, -0.32], [x + 0.16, -0.32]);
    // Hangs by the legs
    for (const s of [-1, 1]) {
      pen.line(t.thin, 0.045, [-0.4 + s * 0.07, -0.32], [-0.4 + s * 0.07, -0.16]);
      limb(pen, t.thin, [-0.4 + s * 0.15, 0.12], [-0.34 + s * 0.15, 0.3], [-0.2 + s * 0.1, 0.42]);
    }
    pen.disc(t.circle, -0.4, 0.06, 0.23);
    face(pen, t.circle, -0.4, 0.06, 0.12, 'oh', Math.PI);
    pen.at(0.34, 0.5, 1, (p) => {
      peak(p, t.triangle, 0, 0, 0.22, 'oh');
      for (const s of [-1, 1]) limb(p, t.thin, [s * 0.12, -0.2], [s * 0.28, -0.3], [s * 0.26, -0.5]);
    }, 0.42);
    block(pen, t.square, 0.5, FLOOR + 0.24, 0.13);
    pen.flat(t.floor, 0.3, FLOOR, 0.4, 0.3);
  },
  // Down the slide, and somebody has to catch
  (pen, t) => {
    pen.facet(t.triangle, [-0.9, FLOOR], [0.34, FLOOR], [-0.9, -0.44]);
    face(pen, t.triangle, -0.6, 0.4, 0.14, 'calm');
    pen.disc(t.circle, -0.2, -0.06, 0.25);
    face(pen, t.circle, -0.2, -0.06, 0.13, 'joy', 0.7);
    for (const [x, y] of [[-0.66, -0.52], [-0.54, -0.4], [-0.72, -0.36]]) pen.line(t.thin, 0.03, [x, y], [x + 0.13, y + 0.1]);
    legs(pen, t.thin, 0.64, FLOOR - 0.12, 0.09, 0.12);
    block(pen, t.square, 0.64, FLOOR - 0.12, 0.18, 'oh');
    for (const y of [0.32, 0.44]) limb(pen, t.thin, [0.46, y], [0.36, y - 0.08], [0.26, y - 0.18]);
  },
  // Tonight the square bows first
  (pen, t) => {
    round(pen, t.circle, -0.62, FLOOR, 0.19, 'joy');
    peak(pen, t.triangle, 0.62, FLOOR, 0.2, 'joy');
    for (const x of [-0.62, 0.62]) for (const s of [-1, 1]) limb(pen, t.thin, [x + s * 0.17, 0.5], [x + s * 0.24, 0.36], [x + s * 0.08, 0.26]);
    for (const s of [-1, 1]) pen.line(t.thin, 0.045, [s * 0.12, 0.3], [s * 0.12, FLOOR - 0.02], [s * 0.2, FLOOR - 0.02]);
    pen.at(0.02, 0.28, 1, (p) => {
      block(p, t.square, 0, 0.04, 0.3, 'proud');
      limb(p, t.thin, [-0.3, -0.24], [-0.46, -0.34], [-0.6, -0.26]);
      limb(p, t.thin, [0.3, -0.24], [0.4, -0.04], [0.14, -0.04]);
    }, 0.22);
    for (const [x, y] of [[-0.6, -0.36], [-0.3, -0.7], [0.1, -0.58], [0.44, -0.8], [0.68, -0.32]]) {
      pen.line(t.thin, 0.026, [x, y], [x - 0.05, y + 0.16]);
      half(pen, t.extra, x, y - 0.02, 0.085, 0);
      pen.disc(t.circle, x, y - 0.03, 0.05);
    }
  },
  // Through the hoop. Nearly.
  (pen, t) => {
    pen.arc(t.circle, 0.09, 0.06, -0.1, 0.4, 0, TAU);
    pen.facet(t.triangle, [-0.56, -0.44], [-0.56, 0.24], [0.76, -0.1]);
    face(pen, t.triangle, -0.12, -0.1, 0.13, 'cross');
    for (const s of [-1, 1]) limb(pen, t.thin, [-0.56, -0.1 + s * 0.2], [-0.7, -0.1 + s * 0.24], [-0.8, -0.1 + s * 0.14]);
    pen.arc(t.circle, 0.09, 0.06, -0.1, 0.4, -Math.PI / 2, Math.PI / 2);
    legs(pen, t.thin, 0.06, FLOOR - 0.06, 0.08, 0.06);
    block(pen, t.square, 0.06, FLOOR - 0.06, 0.13, 'calm');
    for (const s of [-1, 1]) limb(pen, t.thin, [0.06 + s * 0.13, 0.5], [0.06 + s * 0.26, 0.44], [0.06 + s * 0.24, 0.26]);
  },
  // A pyramid in which one has to sneeze
  (pen, t) => {
    for (const [i, mood] of (['calm', 'dizzy', 'cross'] as const).entries()) block(pen, i === 1 ? t.extra : t.square, -0.46 + i * 0.46, FLOOR, 0.21, mood);
    for (const [i, mood] of (['smile', 'oh'] as const).entries()) round(pen, t.circle, -0.23 + i * 0.46, FLOOR - 0.42, 0.21, mood);
    peak(pen, t.triangle, 0, FLOOR - 0.8, 0.2, 'joy');
    arms(pen, t.thin, 0, FLOOR - 0.94, 0.14, 1);
  },
  // Sawn in two. Both halves are well.
  (pen, t) => {
    for (const s of [-1, 1]) {
      const x = -0.34 + s * 0.13;
      half(pen, t.circle, x, 0.2, 0.32, s < 0 ? Math.PI / 2 : -Math.PI / 2);
      face(pen, t.circle, x + s * 0.13, 0.18, 0.085, s < 0 ? 'joy' : 'oh');
    }
    block(pen, t.square, -0.58, FLOOR, 0.09);
    block(pen, t.square, -0.1, FLOOR, 0.09);
    peak(pen, t.triangle, 0.56, FLOOR, 0.25, 'proud');
    pen.flat(t.thin, 0.45, 0.05, 0.22, 0.2);
    pen.flat(t.thin, 0.37, 0.21, 0.38, 0.045);
    limb(pen, t.thin, [0.42, 0.46], [0.24, 0.38], [0.24, 0.12]);
    pen.line(t.extra, 0.035, [0.24, 0.12], [0.1, -0.3]);
    for (const [x, y] of [[0.0, -0.48], [0.2, -0.46], [0.1, -0.62]]) pen.disc(t.extra, x, y, 0.04);
  },
  // A ride on the circle, who is the wheel
  (pen, t) => {
    round(pen, t.circle, 0, FLOOR, 0.36, 'dizzy', 0.5);
    for (const s of [-1, 1]) pen.line(t.thin, 0.045, [s * 0.1, -0.12], [s * 0.15, 0.04], [s * 0.15 + 0.09, 0.03]);
    pen.at(0, -0.12, 1, (p) => {
      block(p, t.square, 0, 0, 0.23, 'joy');
      limb(p, t.thin, [-0.23, -0.24], [-0.42, -0.3], [-0.54, -0.22]);
      limb(p, t.thin, [0.23, -0.24], [0.42, -0.2], [0.54, -0.32]);
      peak(p, t.triangle, 0, -0.45, 0.13);
    }, -0.12);
    for (const s of [-1, 1]) pen.arc(t.thin, 0.03, 0, FLOOR - 0.36, 0.46, s < 0 ? 2.6 : -0.5, s < 0 ? 3.6 : 0.5);
  },
  // A table on one leg, with the smallest one on top of all
  (pen, t) => {
    peak(pen, t.triangle, 0, FLOOR, 0.26, 'oh');
    pen.at(0, FLOOR - 0.5, 1, (p) => {
      p.flat(t.thin, -0.6, -0.04, 1.2, 0.05);
      block(p, t.square, -0.36, -0.04, 0.17, 'smile');
      round(p, t.circle, 0.34, -0.04, 0.2, 'cross');
      p.line(t.thin, 0.045, [-0.5, -0.44], [0.48, -0.46]);
      peak(p, t.extra, 0.0, -0.46, 0.15, 'proud');
    }, 0.06);
  },
];

/** Waits for the next entrance */
const ALONE: readonly ((pen: Pen, t: Troupe) => void)[] = [
  (pen, t) => {
    legs(pen, t.thin, 0, FLOOR - 0.14, 0.12, 0.14);
    round(pen, t.circle, 0, FLOOR - 0.13, 0.34, 'calm');
    arms(pen, t.thin, 0, 0.26, 0.33, -0.6);
  },
  (pen, t) => {
    legs(pen, t.thin, 0, FLOOR - 0.14, 0.15, 0.14);
    peak(pen, t.triangle, 0, FLOOR - 0.14, 0.38, 'smile');
    arms(pen, t.thin, 0, 0.2, 0.26, 0.8);
  },
  (pen, t) => {
    legs(pen, t.thin, 0, FLOOR - 0.14, 0.15, 0.14);
    block(pen, t.square, 0, FLOOR - 0.14, 0.3, 'proud');
    arms(pen, t.thin, 0, 0.28, 0.3, -0.7);
  },
];

const CELL = 2;

// scheme-mode: semantic — bg is one of the grounds, the first foregrounds are the three performers
export const circleTriangleCircus: PatternGenerator = {
  name: 'circle-triangle-circus',
  displayName: 'Circle, Triangle, Circus',
  description:
    'A circle, a triangle and a square run a circus with nothing but themselves: the circle is ball and clown, the triangle is the tent, the square lifts everybody and is never thanked, but tonight it may bow first.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shapeSize = getParam(options, paramDefs, 'shapeSize');
    const acts = getParam(options, paramDefs, 'acts');
    const spareness = getParam(options, paramDefs, 'spareness');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.27, 68);
    const [slideX, slideY, first, order, shift] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const start = Math.floor(order * brights.length);
    const own = [0, 1, 2, 3].map((k) => (single ? toned(look, brights[0], [0.62, 0.42, 0.78, 0.52][k]) : toned(look, brights[wrap(start + k, brights.length)], [0.6, 0.5, 0.68, 0.56][k])));
    const grounds = [
      night ? lerpColor(bg, pale, 0.04) : lerpColor(bg, pale, 0.4),
      lerpColor(night ? ink : pale, own[0], night ? 0.3 : 0.32),
      night ? lerpColor(pale, own[2], 0.3) : lerpColor(ink, own[1], 0.24),
      lerpColor(night ? ink : pale, own[1], night ? 0.34 : 0.3),
      lerpColor(night ? ink : pale, own[2], night ? 0.36 : 0.44),
    ];
    const troupes = grounds.map((ground, g): Troupe => {
      const on = (k: number) => distinct(ground, [own[k], light(look, own[k], 0.3), deep(look, own[k], 0.3), night ? pale : ink, ink, pale], 78);
      return {
        ground,
        circle: on(0),
        triangle: on(1),
        square: on(2),
        extra: brights.length > 3 ? on(3) : distinct(ground, [g % 2 ? pale : ink, pale, ink], 90),
        thin: distinct(ground, [ink, pale], 110),
        floor: lerpColor(ground, distinct(ground, [ink, pale], 110), 0.13),
      };
    });

    const base = new Pen(ctx, look, unit, 0.012);
    const offX = (slideX - 0.5) * CELL;
    const offY = (slideY - 0.5) * CELL;
    const [r0, r1] = [Math.floor((-halfY - offY - 1) / CELL), Math.ceil((halfY - offY + 1) / CELL)];
    for (let row = r0; row <= r1; row++) {
      const y = offY + row * CELL;
      const slide = offX + (wrap(row, 2) ? 1 : 0);
      const [from, to] = [Math.floor((-halfX - slide - 1) / CELL), Math.ceil((halfX - slide + 1) / CELL)];
      for (let col = from; col <= to; col++) {
        const [a, b, c, d] = rolls(placeAt(row, col), 4);
        const t = troupes[wrap(col * 2 + row * 3 + Math.floor(shift * 5), 5)];
        base.at(slide + col * CELL, y, 1, (pen) => {
          pen.flat(t.ground, -1, -1, 2.02, 2.02);
          pen.clip((g) => g.rect(-1, -1, 2, 2), () => {
            // A light on the act or only the sand of the ring
            if (b < 0.4) pen.disc(t.floor, 0, 0.02, 0.92);
            else pen.flat(t.floor, -1.01, FLOOR, 2.02, 0.32);
            const side: Side = d < 0.5 ? -1 : 1;
            const size = (0.97 - spareness * 0.2) * Math.min(1.04, shapeSize);
            const play = a < acts ? ACTS[wrap(col * 5 + row * 3 + Math.floor(first * ACTS.length), ACTS.length)] : ALONE[Math.floor(c * 3)];
            pen.at(0, FLOOR * (1 - size), size, (p) => play(p, t, side), 0, side < 0);
          });
        });
      }
    }
    ctx.restore();
  },
};
