import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';
const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'handSize', label: 'Hand Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'shadowPlay', label: 'Shadow Play (tame to alive)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'audience', label: 'Audience', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.75 }),
];
const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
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
    /** Makes flat drawings larger all round */
    readonly grow = 0,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor, grow } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor, grow / size));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    if (flatColor && this.grow > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = this.grow * 2;
      ctx.strokeStyle = flatColor;
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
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
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 300 ? 16 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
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
      ctx.fillStyle = color.startsWith('#') ? deep(look, color, 0.72) : look.ink;
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(this.grow);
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
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel) + this.grow * 2;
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

// ── Hands. A hand is about 0.57 long from the wrist to the tip of the middle finger. ─────────

/** Knuckle, joint and tip, then the half width */
type Finger = readonly [Dot, Dot, Dot, number?];

interface Hand {
  /** Elbow side, optional bend, wrist */
  arm: readonly Dot[];
  back?: readonly Finger[];
  palm: readonly Dot[];
  front?: readonly Finger[];
  /** Folds in the skin */
  folds?: readonly (readonly Dot[])[];
}

interface Paint {
  skin: string;
  sleeve: string;
  cuff: string;
  /** Stripes, dots or a plain sleeve */
  cloth: number;
}

function drawHand(pen: Pen, { arm, back = [], palm, front = [], folds = [] }: Hand, { skin, sleeve, cuff, cloth }: Paint) {
  const { look, pixel } = pen;
  const crease = deep(look, skin, 0.45);
  const finger = ([a, b, c, w = 0.034]: Finger, inFront: boolean) => {
    pen.limb(skin, [a, b, c], [w * 1.16, w * 1.1, w * 0.9]);
    if (inFront) pen.disc(skin, a[0] - (b[0] - a[0]) * 0.12, a[1] - (b[1] - a[1]) * 0.12, w * 1.26);
    if (pen.flatColor || pixel < 130) return;
    const turn = Math.atan2(c[1] - b[1], c[0] - b[0]);
    pen.disc(lerpColor(skin, look.pale, 0.42), c[0] - Math.cos(turn) * w * 0.12, c[1] - Math.sin(turn) * w * 0.12, w * 0.5, w * 0.4, turn);
    const across = turn + Math.PI / 2;
    const [mx, my] = between(b, c, 0.12);
    pen.curve(crease, 0.006, [[mx - Math.cos(across) * w * 0.5, my - Math.sin(across) * w * 0.5], [mx + Math.cos(turn) * w * 0.14, my + Math.sin(turn) * w * 0.14], [mx + Math.cos(across) * w * 0.5, my + Math.sin(across) * w * 0.5]]);
  };
  const last = arm.length - 1;
  const wrist = arm[last];
  const start = arm[0];
  for (const f of back) finger(f, false);
  pen.limb(skin, arm, arm.map((_, i) => mix(0.1, 0.068, i / last)));
  pen.blob(skin, palm);
  // The wrist runs into the palm without a line
  const middle = palm.reduce<Dot>((sum, [x, y]) => [sum[0] + x / palm.length, sum[1] + y / palm.length], [0, 0]);
  pen.limb(skin, [between(arm[last - 1], wrist, 0.75), wrist, between(wrist, middle, 0.55)], [0.064, 0.064, 0.075], 0);
  for (const f of front) finger(f, true);
  if (!pen.flatColor) for (const fold of folds) pen.curve(crease, 0.008, fold);
  // Pyjama sleeve
  const end = between(arm[last - 1], wrist, last > 1 ? 0.1 : 0.52);
  const sleeves = last > 1 ? [start, arm[last - 1], end] : [start, end];
  pen.limb(sleeve, sleeves, sleeves.map((_, i) => mix(0.128, 0.112, i / (sleeves.length - 1))));
  const from = sleeves[sleeves.length - 2];
  const turn = Math.atan2(end[1] - from[1], end[0] - from[0]);
  if (!pen.flatColor) {
    const long = Math.hypot(end[0] - start[0], end[1] - start[1]);
    pen.at(end[0], end[1], 1, (s) => {
      if (cloth === 1) for (let x = 0.03; x < long * 0.96; x += 0.085) s.line(cuff, 0.028, [-x, -0.105], [-x - 0.012, 0], [-x, 0.105]);
      if (cloth === 2) for (let i = 0; i * 0.06 < long; i++) s.disc(cuff, -0.02 - i * 0.06, ((i % 3) - 1) * 0.062, 0.018);
    }, turn);
  }
  pen.at(end[0], end[1], 1, (s) => {
    s.box(cuff, -0.02, -0.124, 0.066, 0.248, 0.03);
    if (!s.flatColor && pixel > 90) for (const y of [-0.07, -0.02, 0.03, 0.08]) s.line(deep(look, cuff, 0.3), 0.007, [0, y], [0.03, y]);
  }, turn);
}

// ── What the hands show, facing right. The origin is the middle of the figure. ─────────

interface Act {
  hands: readonly Hand[];
  /** The eye: a hole in the shadow */
  eye?: readonly [number, number, number];
  /** What the shadow adds when it feels free */
  alive?: (dark: Pen, hole: Pen) => void;
}

const fan = (x: number, y: number, r: number, long: number, angles: readonly number[], w = 0.034, bend = 0): Finger[] => angles.map((a): Finger => {
  const p = (d: number, t: number): Dot => [x + Math.cos(t) * d, y + Math.sin(t) * d];
  return [p(r, a), p(r + long * 0.52, a + bend * 0.4), p(r + long, a + bend), w];
});

const ACTS: readonly Act[] = [
  { // Rabbit: two fingers are the ears, the thumb holds the others
    hands: [{
      arm: [[-0.1, 0.62], [-0.02, 0.14]],
      back: [[[-0.07, -0.2], [-0.14, -0.38], [-0.24, -0.53], 0.036], [[0.03, -0.21], [0.03, -0.41], [0.0, -0.6], 0.037]],
      palm: [[-0.11, 0.06], [-0.14, -0.08], [-0.11, -0.22], [0.02, -0.25], [0.12, -0.2], [0.13, -0.05], [0.07, 0.08]],
      front: [[[0.1, -0.17], [0.21, -0.13], [0.2, -0.04], 0.037], [[0.1, -0.06], [0.19, -0.03], [0.17, 0.05], 0.033], [[-0.07, 0.02], [0.04, -0.06], [0.16, -0.075], 0.036]],
      folds: [[[-0.08, -0.06], [-0.03, -0.13], [0.04, -0.13]]],
    }],
    eye: [0.07, -0.13, 0.024],
    alive: (dark) => {
      for (const k of [-1, 0, 1]) dark.line('', 0.008, [0.2, -0.05 + k * 0.02], [0.4, -0.07 + k * 0.06]);
      dark.limb('', [[0.2, -0.02], [0.24, 0.05]], [0.022, 0.018]);
    },
  },
  { // Dog: the thumb is the ear, the little finger the jaw
    hands: [{
      arm: [[-0.5, 0.58], [-0.17, 0.12]],
      back: [[[-0.03, -0.1], [-0.07, -0.25], [-0.15, -0.35], 0.039]],
      palm: [[-0.21, 0.06], [-0.16, -0.08], [-0.02, -0.15], [0.12, -0.13], [0.16, 0], [0.08, 0.09], [-0.08, 0.17]],
      front: [[[0.1, 0.06], [0.21, 0.13], [0.33, 0.14], 0.03], [[0.12, 0.0], [0.28, 0.015], [0.42, 0.02], 0.033], [[0.12, -0.045], [0.31, -0.035], [0.47, -0.02], 0.035], [[0.08, -0.1], [0.21, -0.12], [0.36, -0.075], 0.036]],
      folds: [[[-0.1, -0.02], [-0.04, 0.03], [0.01, 0.09]]],
    }],
    eye: [0.09, -0.07, 0.022],
    alive: (dark, hole) => {
      dark.ball('', 0.48, -0.06, 0.04);
      dark.blob('', [[-0.06, -0.12], [0.02, -0.23], [0.12, -0.22], [0.2, -0.11], [0.06, -0.06]]);
      dark.limb('', [[-0.13, -0.33], [-0.2, -0.3], [-0.21, -0.2]], [0.045, 0.05, 0.034]);
      for (const k of [0, 1, 2]) dark.arc('', 0.014, 0.44, 0.09, 0.09 + k * 0.05, -0.35, 0.45);
      hole.blob('', [[0.24, 0.075], [0.36, 0.07], [0.35, 0.085], [0.25, 0.09]], 0);
    },
  },
  { // Swan: one arm is the neck, the other hand a wing
    hands: [{
      arm: [[0.12, 0.66], [-0.13, 0.3]],
      back: fan(-0.2, 0.2, 0.1, 0.27, [-3.35, -2.98, -2.62, -2.24], 0.034, 0.18),
      palm: [[-0.11, 0.36], [-0.24, 0.34], [-0.32, 0.22], [-0.27, 0.1], [-0.14, 0.09], [-0.06, 0.2]],
      front: [[[-0.12, 0.14], [-0.07, 0.03], [-0.09, -0.07], 0.036]],
    }, {
      arm: [[0.3, 0.68], [0.1, 0.18], [0.07, -0.28]],
      palm: [[0.02, -0.27], [0.01, -0.39], [0.09, -0.46], [0.19, -0.43], [0.22, -0.34], [0.14, -0.27]],
      front: [[[0.12, -0.3], [0.22, -0.28], [0.33, -0.25], 0.032], [[0.17, -0.33], [0.29, -0.3], [0.41, -0.245], 0.032], [[0.15, -0.39], [0.28, -0.365], [0.39, -0.3], 0.033]],
    }],
    eye: [0.13, -0.385, 0.018],
    alive: (dark) => {
      dark.poly('', [[0.03, -0.46], [0.0, -0.58], [0.06, -0.53], [0.09, -0.61], [0.12, -0.53], [0.19, -0.57], [0.16, -0.45]]);
      for (const k of [0, 1]) dark.curve('', 0.018, [[-0.45 + k * 0.1, 0.42 + k * 0.07], [-0.3 + k * 0.1, 0.39 + k * 0.07], [-0.1, 0.43 + k * 0.07], [0.15, 0.39 + k * 0.07], [0.4 - k * 0.1, 0.43 + k * 0.07]]);
    },
  },
  { // Snail: a fist rides on a flat hand
    hands: [{
      arm: [[-0.72, 0.52], [-0.36, 0.2]],
      back: [[[0.16, 0.11], [0.29, 0.02], [0.32, -0.12], 0.028], [[0.2, 0.13], [0.35, 0.07], [0.43, -0.05], 0.029]],
      palm: [[-0.38, 0.27], [-0.32, 0.13], [-0.1, 0.09], [0.14, 0.08], [0.24, 0.14], [0.2, 0.23], [-0.08, 0.27]],
      front: [[[0.12, 0.17], [0.27, 0.17], [0.37, 0.2], 0.036], [[0.08, 0.22], [0.22, 0.235], [0.33, 0.255], 0.032]],
    }, {
      arm: [[-0.42, 0.62], [-0.24, 0.08]],
      palm: [[-0.26, 0.1], [-0.31, -0.08], [-0.22, -0.23], [-0.05, -0.26], [0.1, -0.18], [0.14, -0.03], [0.06, 0.1], [-0.1, 0.13]],
      front: [[[0.06, -0.17], [0.12, -0.06], [0.04, 0.0], 0.038], [[0.08, -0.08], [0.1, 0.03], [0.0, 0.06], 0.036], [[-0.2, -0.0], [-0.1, -0.09], [0.0, -0.06], 0.038]],
      folds: [[[-0.2, -0.13], [-0.09, -0.19], [0.03, -0.14]]],
    }],
    alive: (dark, hole) => {
      dark.disc('', 0.33, -0.15, 0.04);
      dark.disc('', 0.45, -0.08, 0.04);
      hole.curve('', 0.016, Array.from({ length: 15 }, (_, k): Dot => [-0.08 + Math.cos(k * 0.75) * (0.155 - k * 0.01), -0.06 + Math.sin(k * 0.75) * (0.145 - k * 0.01)]));
      dark.limb('', [[-0.3, 0.26], [-0.6, 0.285]], [0.03, 0.01]);
    },
  },
  { // Wolf: two hands, two thumbs, a long muzzle
    hands: [{
      arm: [[-0.36, 0.66], [-0.13, 0.12]],
      back: [[[0.02, -0.12], [0.03, -0.28], [0.0, -0.4], 0.036]],
      palm: [[-0.16, 0.08], [-0.1, -0.12], [0.06, -0.17], [0.18, -0.1], [0.14, 0.06], [0, 0.12]],
      front: [[[0.1, -0.09], [0.3, -0.11], [0.46, -0.08], 0.034]],
    }, {
      arm: [[-0.62, 0.6], [-0.22, 0.12]],
      back: [[[-0.09, -0.1], [-0.12, -0.27], [-0.18, -0.39], 0.038]],
      palm: [[-0.27, 0.08], [-0.21, -0.08], [-0.05, -0.16], [0.09, -0.13], [0.14, 0], [0.06, 0.1], [-0.12, 0.19]],
      front: [[[0.06, 0.09], [0.17, 0.2], [0.31, 0.24], 0.032], [[0.1, 0.01], [0.27, 0.05], [0.42, 0.05], 0.033], [[0.11, -0.04], [0.31, -0.02], [0.5, -0.02], 0.035], [[0.05, -0.1], [0.17, -0.15], [0.25, -0.08], 0.036]],
      folds: [[[-0.15, -0.01], [-0.08, 0.04], [-0.02, 0.11]]],
    }],
    eye: [0.09, -0.085, 0.022],
    alive: (dark, hole) => {
      dark.facet('', [-0.2, -0.36], [-0.17, -0.52], [-0.08, -0.3]);
      dark.facet('', [-0.04, -0.38], [0.02, -0.53], [0.08, -0.3]);
      for (const k of [0, 1, 2, 3]) hole.facet('', [0.21 + k * 0.07, 0.08], [0.26 + k * 0.07, 0.08], [0.235 + k * 0.07, 0.135]);
      hole.facet('', [0.04, -0.12], [0.15, -0.075], [0.07, -0.065]);
      for (let k = 0; k < 5; k++) dark.facet('', [-0.2 - k * 0.05, -0.08 + k * 0.09], [-0.34 - k * 0.05, -0.05 + k * 0.1], [-0.24 - k * 0.05, 0.04 + k * 0.09]);
    },
  },
  { // Bird: hooked thumbs, spread fingers
    hands: [-1, 1].map((s): Hand => ({
      arm: [[s * 0.24, 0.64], [s * 0.11, 0.18]],
      back: fan(s * 0.18, 0.0, 0.1, 0.32, s < 0 ? [-3.2, -2.86, -2.52, -2.18] : [0.06, -0.28, -0.62, -0.96], 0.034, s * -0.28),
      palm: [[s * 0.04, 0.2], [s * 0.05, 0.02], [s * 0.14, -0.13], [s * 0.27, -0.09], [s * 0.3, 0.04], [s * 0.18, 0.21]],
      front: [[[s * 0.07, 0.04], [s * 0.01, -0.08], [s * -0.03 + 0.01, -0.2], 0.037]],
    })),
    eye: [0.03, -0.17, 0.014],
    alive: (dark) => {
      dark.facet('', [0.03, -0.22], [0.13, -0.18], [0.04, -0.14]);
      dark.disc('', 0, -0.18, 0.062);
      for (const k of [-1, 0, 1]) dark.limb('', [[k * 0.03, 0.14], [k * 0.1, 0.34]], [0.04, 0.03]);
    },
  },
  { // Fox: two fingers are ears, the others a pointed nose
    hands: [{
      arm: [[-0.2, 0.62], [-0.06, 0.14]],
      back: [[[0.06, -0.14], [0.09, -0.27], [0.1, -0.38], 0.032]],
      palm: [[-0.14, 0.09], [-0.17, -0.06], [-0.1, -0.18], [0.06, -0.19], [0.14, -0.08], [0.1, 0.06], [0.0, 0.11]],
      front: [[[-0.1, -0.14], [-0.13, -0.3], [-0.12, -0.43], 0.036], [[0.04, 0.03], [0.18, 0.05], [0.35, 0.0], 0.036], [[0.08, -0.08], [0.24, -0.09], [0.41, -0.02], 0.036], [[0.04, -0.13], [0.2, -0.14], [0.38, -0.06], 0.036]],
      folds: [[[-0.1, 0.02], [-0.06, -0.05], [0.0, -0.08]]],
    }],
    eye: [0.09, -0.085, 0.022],
    alive: (dark) => {
      dark.facet('', [-0.17, -0.4], [-0.11, -0.54], [-0.07, -0.36]);
      dark.facet('', [0.06, -0.34], [0.12, -0.48], [0.14, -0.33]);
      dark.blob('', [[-0.2, 0.36], [-0.44, 0.3], [-0.6, 0.02], [-0.5, -0.16], [-0.36, 0.0], [-0.3, 0.18]]);
    },
  },
  { // Crocodile: both arms, wide open
    hands: [{
      arm: [[-0.68, 0.6], [-0.27, 0.27]],
      palm: [[-0.3, 0.33], [-0.27, 0.2], [-0.1, 0.17], [0.06, 0.2], [0.07, 0.29], [-0.1, 0.35]],
      front: [[[-0.1, 0.2], [-0.02, 0.13], [0.06, 0.08], 0.033], [[0.04, 0.29], [0.2, 0.33], [0.35, 0.32], 0.032], [[0.04, 0.25], [0.24, 0.28], [0.42, 0.27], 0.033], [[0.02, 0.22], [0.22, 0.22], [0.4, 0.2], 0.034]],
    }, {
      arm: [[-0.78, 0.36], [-0.3, 0.02]],
      back: [[[-0.1, -0.1], [0.03, -0.22], [0.12, -0.13], 0.036]],
      palm: [[-0.34, 0.08], [-0.28, -0.08], [-0.1, -0.17], [0.06, -0.16], [0.09, -0.06], [-0.08, 0.05], [-0.22, 0.12]],
      front: [[[0.02, -0.06], [0.2, -0.13], [0.24, -0.02], 0.032], [[0.04, -0.09], [0.25, -0.2], [0.35, -0.12], 0.034], [[0.04, -0.12], [0.27, -0.26], [0.45, -0.25], 0.036]],
      folds: [[[-0.2, 0.0], [-0.14, 0.03], [-0.08, 0.02]]],
    }],
    eye: [0.0, -0.17, 0.02],
    alive: (dark, hole) => {
      for (let k = 0; k < 5; k++) dark.facet('', [0.1 + k * 0.066, 0.24], [0.15 + k * 0.066, 0.24], [0.125 + k * 0.066, 0.14]);
      for (let k = 0; k < 6; k++) dark.facet('', [-0.2 - k * 0.09, -0.1 + k * 0.065], [-0.27 - k * 0.09, -0.17 + k * 0.065], [-0.3 - k * 0.09, -0.02 + k * 0.065]);
      hole.disc('', 0.43, -0.265, 0.013);
    },
  },
  { // Elephant: one finger is the trunk, the others walk
    hands: [{
      arm: [[-0.74, 0.52], [-0.3, -0.02]],
      back: [[[-0.02, 0.04], [0.0, 0.16], [-0.01, 0.28], 0.034], [[0.08, 0.04], [0.11, 0.17], [0.1, 0.29], 0.034]],
      palm: [[-0.33, 0.04], [-0.3, -0.12], [-0.12, -0.22], [0.09, -0.2], [0.19, -0.08], [0.14, 0.07], [-0.08, 0.11], [-0.24, 0.12]],
      front: [[[0.14, -0.09], [0.31, -0.07], [0.41, 0.09], 0.036], [[-0.14, 0.05], [-0.13, 0.18], [-0.15, 0.31], 0.037], [[-0.22, 0.04], [-0.27, 0.17], [-0.28, 0.29], 0.034]],
      folds: [[[-0.02, -0.14], [0.03, -0.07], [0.02, 0.02]]],
    }],
    eye: [0.14, -0.1, 0.018],
    alive: (dark, hole) => {
      hole.curve('', 0.014, [[0.05, -0.17], [-0.08, -0.13], [-0.09, 0.03], [0.03, 0.06], [0.07, -0.04]]);
      dark.limb('', [[0.4, 0.07], [0.44, 0.17], [0.54, 0.15]], [0.03, 0.026, 0.022]);
      hole.limb('', [[0.2, 0.0], [0.28, 0.07], [0.33, 0.04]], [0.014, 0.012, 0.004], 0);
      for (const x of [-0.28, -0.15, 0.0, 0.1]) dark.disc('', x, 0.3, 0.05, 0.03);
    },
  },
  { // Spider: eight fingers, two small thumbs
    hands: [-1, 1].map((s): Hand => ({
      arm: [[s * 0.2, 0.68], [s * 0.05, 0.2]],
      back: ([[[0.12, -0.08], [0.25, -0.31], [0.4, -0.2]], [[0.15, -0.02], [0.34, -0.17], [0.47, 0.0]], [[0.15, 0.04], [0.33, -0.01], [0.44, 0.17]], [[0.12, 0.1], [0.25, 0.13], [0.32, 0.29]]] as const).map((f): Finger => [[s * f[0][0], f[0][1]], [s * f[1][0], f[1][1]], [s * f[2][0], f[2][1]], 0.031]),
      palm: [[s * -0.04, 0.2], [s * -0.03, 0.0], [s * 0.05, -0.12], [s * 0.17, -0.1], [s * 0.19, 0.04], [s * 0.12, 0.19]],
      front: [[[s * 0.04, -0.06], [s * 0.05, -0.15], [s * 0.02, -0.22], 0.034]],
    })),
    alive: (dark, hole) => {
      dark.line('', 0.01, [0, -0.2], [0, -1.2]);
      for (const s of [-1, 1]) for (const [x, y, r] of [[0.03, -0.1, 0.02], [0.075, -0.075, 0.014]]) hole.disc('', s * x, y, r);
    },
  },
  { // Cockatoo: a ring of two fingers, three for the crest
    hands: [{
      arm: [[-0.18, 0.62], [-0.05, 0.16]],
      back: [[[-0.11, -0.1], [-0.2, -0.24], [-0.29, -0.33], 0.031], [[-0.06, -0.15], [-0.11, -0.33], [-0.19, -0.47], 0.034], [[0.01, -0.17], [0.0, -0.37], [-0.05, -0.54], 0.036]],
      palm: [[-0.13, 0.12], [-0.17, -0.04], [-0.11, -0.17], [0.05, -0.19], [0.09, -0.08], [0.06, 0.04], [0.02, 0.13]],
      front: [[[0.0, 0.05], [0.16, 0.06], [0.26, -0.03], 0.038], [[0.04, -0.13], [0.21, -0.18], [0.28, -0.05], 0.036]],
      folds: [[[-0.11, 0.0], [-0.05, -0.05], [0.01, -0.05]]],
    }],
    alive: (dark) => {
      dark.form('', (c) => {
        c.moveTo(0.2, -0.17);
        c.bezierCurveTo(0.36, -0.2, 0.42, -0.06, 0.33, 0.08);
        c.quadraticCurveTo(0.3, 0.0, 0.2, 0.03);
      });
      for (const [k, a] of [[0, -0.5], [1, 0], [2, 0.5]]) dark.line('', 0.015, [0.47 + (k % 2) * 0.03, -0.05 + a * 0.2], [0.56 + (k % 2) * 0.04, -0.05 + a * 0.36]);
    },
  },
  { // Moose: one hand is the head, the other one the antlers
    hands: [{
      arm: [[-0.46, 0.66], [-0.17, 0.0]],
      back: fan(-0.08, -0.16, 0.12, 0.28, [-2.75, -2.25, -1.78, -1.3], 0.033, 0.12),
      palm: [[-0.23, 0.03], [-0.24, -0.14], [-0.13, -0.28], [0.03, -0.26], [0.06, -0.12], [-0.06, 0.05]],
      front: [[[0.0, -0.17], [0.13, -0.26], [0.26, -0.29], 0.035]],
    }, {
      arm: [[-0.3, 0.7], [-0.05, 0.2]],
      palm: [[-0.12, 0.17], [-0.13, 0.02], [-0.02, -0.07], [0.12, -0.05], [0.17, 0.06], [0.1, 0.17], [-0.02, 0.22]],
      front: [[[0.06, 0.15], [0.2, 0.25], [0.32, 0.25], 0.034], [[0.1, 0.09], [0.27, 0.15], [0.41, 0.2], 0.034], [[0.11, 0.04], [0.3, 0.07], [0.45, 0.13], 0.035], [[0.07, -0.01], [0.24, -0.01], [0.39, 0.05], 0.035]],
      folds: [[[-0.07, 0.07], [0.0, 0.1], [0.05, 0.16]]],
    }],
    eye: [0.1, 0.03, 0.019],
    alive: (dark) => {
      dark.limb('', [[0.12, 0.2], [0.16, 0.34]], [0.03, 0.022]);
      dark.disc('', 0.42, 0.14, 0.07, 0.06);
      dark.facet('', [-0.06, 0.0], [-0.17, 0.05], [-0.08, 0.09]);
    },
  },
  { // Giraffe: the whole arm is a neck
    hands: [{
      arm: [[-0.28, 0.74], [-0.13, 0.16], [-0.02, -0.28]],
      back: [[[0.03, -0.42], [0.01, -0.51], [0.0, -0.57], 0.026], [[-0.03, -0.4], [-0.08, -0.48], [-0.1, -0.53], 0.024]],
      palm: [[-0.06, -0.25], [-0.09, -0.37], [-0.02, -0.46], [0.1, -0.45], [0.16, -0.37], [0.1, -0.27]],
      front: [[[0.06, -0.3], [0.18, -0.26], [0.29, -0.22], 0.031], [[0.08, -0.35], [0.22, -0.31], [0.35, -0.24], 0.034], [[0.07, -0.4], [0.22, -0.38], [0.35, -0.29], 0.035]],
    }],
    eye: [0.08, -0.385, 0.018],
    alive: (dark, hole) => {
      dark.disc('', 0.0, -0.59, 0.034);
      dark.disc('', -0.1, -0.555, 0.032);
      for (let k = 0; k < 7; k++) hole.blob('', [[-0.1 - k * 0.018 + (k % 2) * 0.05, -0.16 + k * 0.1], [-0.05 - k * 0.018 + (k % 2) * 0.05, -0.19 + k * 0.1], [-0.02 - k * 0.018 + (k % 2) * 0.05, -0.13 + k * 0.1], [-0.07 - k * 0.018 + (k % 2) * 0.05, -0.1 + k * 0.1]], 0);
      dark.curve('', 0.014, [[0.36, -0.22], [0.42, -0.3], [0.5, -0.32]]);
      for (const [x, y, a] of [[0.44, -0.36, -1.2], [0.5, -0.27, 0.5], [0.56, -0.34, -0.3]]) dark.disc('', x, y, 0.05, 0.024, a);
    },
  },
  { // Goose: it has something to say
    hands: [{
      arm: [[-0.24, 0.7], [-0.16, 0.2], [-0.05, -0.16]],
      palm: [[-0.1, -0.13], [-0.13, -0.25], [-0.05, -0.35], [0.07, -0.34], [0.12, -0.25], [0.06, -0.15]],
      front: [[[0.0, -0.18], [0.14, -0.12], [0.27, -0.07], 0.038], [[0.05, -0.26], [0.2, -0.28], [0.35, -0.29], 0.033], [[0.05, -0.31], [0.21, -0.345], [0.38, -0.36], 0.036]],
      folds: [[[-0.07, -0.18], [-0.02, -0.23], [0.04, -0.23]]],
    }, {
      arm: [[-0.62, 0.72], [-0.36, 0.34]],
      back: fan(-0.36, 0.26, 0.1, 0.27, [-3.3, -2.9, -2.5, -2.1], 0.033, 0.14),
      palm: [[-0.33, 0.4], [-0.46, 0.36], [-0.5, 0.24], [-0.42, 0.14], [-0.28, 0.16], [-0.24, 0.3]],
      front: [[[-0.3, 0.2], [-0.2, 0.18], [-0.12, 0.22], 0.035]],
    }],
    eye: [0.03, -0.28, 0.018],
    alive: (dark) => {
      for (const [k, a] of [[0, -0.42], [1, 0], [2, 0.42]]) dark.limb('', [[0.43, -0.22 + a * 0.26], [0.57, -0.22 + a * 0.62]], [0.012 + (k % 2) * 0.004, 0.018]);
      dark.blob('', [[-0.3, 0.3], [-0.1, 0.24], [0.06, 0.36], [0.02, 0.52], [-0.3, 0.52]]);
    },
  },
  { // Turtle: a cupped hand, the thumb looks out
    hands: [{
      arm: [[-0.72, 0.5], [-0.34, 0.12]],
      back: [[[0.1, 0.07], [0.3, 0.06], [0.42, -0.03], 0.04]],
      palm: [[-0.37, 0.17], [-0.32, -0.02], [-0.16, -0.16], [0.03, -0.17], [0.17, -0.07], [0.22, 0.07], [0.12, 0.13], [-0.1, 0.15], [-0.26, 0.2]],
      front: [[[0.14, 0.07], [0.2, 0.16], [0.17, 0.24], 0.034], [[0.04, 0.09], [0.07, 0.18], [0.04, 0.25], 0.035], [[-0.09, 0.09], [-0.09, 0.19], [-0.12, 0.25], 0.035], [[-0.21, 0.1], [-0.24, 0.19], [-0.28, 0.24], 0.032]],
      folds: [[[-0.2, 0.02], [-0.06, -0.06], [0.1, 0.0]]],
    }],
    eye: [0.41, -0.045, 0.013],
    alive: (dark, hole) => {
      dark.disc('', 0.42, -0.035, 0.056, 0.05);
      for (const [x, y] of [[-0.16, -0.03], [-0.02, -0.07], [0.1, 0.0]]) hole.curve('', 0.012, Array.from({ length: 6 }, (_, k): Dot => [x + Math.cos(k * 1.047) * 0.055, y + Math.sin(k * 1.047) * 0.05]), true);
      dark.facet('', [-0.34, 0.16], [-0.46, 0.22], [-0.3, 0.22]);
    },
  },
];

/** Hands that show their shadow has gone */
const EMPTY: readonly Hand[] = [-1, 1].map((s): Hand => ({
  arm: [[s * 0.36, 0.62], [s * 0.21, 0.16]],
  back: fan(s * 0.23, -0.06, 0.12, 0.27, s < 0 ? [-2.2, -1.86, -1.55, -1.24] : [-0.94, -1.28, -1.59, -1.9], 0.034),
  palm: [[s * 0.13, 0.12], [s * 0.1, -0.04], [s * 0.13, -0.17], [s * 0.27, -0.18], [s * 0.37, -0.1], [s * 0.36, 0.04], [s * 0.28, 0.15]],
  front: [[[s * 0.14, 0.03], [s * 0.06, -0.06], [s * 0.01, -0.17], 0.037]],
  folds: [[[s * 0.15, 0.02], [s * 0.23, -0.05], [s * 0.33, -0.05]]],
}));

// ── Shadows that have run away, about 0.6 long, on their way to the right ─────────

const RUNAWAYS: readonly ((dark: Pen, hole: Pen) => void)[] = [
  (dark, hole) => { // Rabbit in a leap
    dark.blob('', [[-0.24, -0.16], [-0.12, -0.27], [0.06, -0.26], [0.17, -0.2], [0.12, -0.1], [-0.08, -0.08], [-0.22, -0.08]]);
    dark.ball('', 0.2, -0.27, 0.085, 0.07, 0.2);
    dark.limb('', [[0.16, -0.31], [0.08, -0.42], [-0.04, -0.47]], [0.028, 0.036, 0.018]);
    dark.limb('', [[0.19, -0.32], [0.15, -0.46], [0.06, -0.54]], [0.028, 0.036, 0.018]);
    dark.limb('', [[-0.17, -0.13], [-0.31, -0.08], [-0.4, 0.0]], [0.06, 0.034, 0.024]);
    dark.limb('', [[0.1, -0.14], [0.22, -0.1], [0.32, -0.12]], [0.036, 0.026, 0.02]);
    dark.disc('', -0.26, -0.2, 0.046);
    hole.disc('', 0.225, -0.285, 0.014);
  },
  (dark, hole) => { // Dog with a slipper
    dark.blob('', [[-0.22, -0.3], [0.0, -0.31], [0.16, -0.35], [0.2, -0.24], [0.06, -0.17], [-0.12, -0.2], [-0.24, -0.18]]);
    dark.blob('', [[0.14, -0.4], [0.24, -0.48], [0.34, -0.43], [0.46, -0.39], [0.45, -0.33], [0.3, -0.31], [0.18, -0.29]]);
    dark.limb('', [[0.2, -0.45], [0.11, -0.41], [0.08, -0.32]], [0.03, 0.04, 0.026]);
    dark.limb('', [[-0.21, -0.27], [-0.34, -0.38], [-0.4, -0.5]], [0.026, 0.02, 0.013]);
    for (const [x, kx, ky, fx, fy] of [[-0.18, -0.3, -0.12, -0.42, -0.06], [-0.14, -0.14, -0.1, -0.24, 0.0], [0.1, 0.22, -0.12, 0.34, -0.09], [0.06, 0.08, -0.09, 0.18, 0.0]]) dark.limb('', [[x, -0.22], [kx, ky], [fx, fy]], [0.05, 0.028, 0.02]);
    dark.blob('', [[0.4, -0.36], [0.52, -0.36], [0.6, -0.27], [0.56, -0.22], [0.44, -0.26]]);
    hole.disc('', 0.29, -0.42, 0.014);
  },
  (dark, hole) => { // Bird
    dark.blob('', [[-0.28, -0.26], [-0.06, -0.33], [0.16, -0.38], [0.26, -0.34], [0.18, -0.26], [0.0, -0.21]]);
    dark.facet('', [0.24, -0.38], [0.36, -0.33], [0.23, -0.31]);
    dark.blob('', [[0.04, -0.3], [-0.02, -0.5], [-0.2, -0.64], [-0.16, -0.5], [-0.26, -0.5], [-0.16, -0.42], [-0.22, -0.38], [-0.1, -0.29]]);
    dark.facet('', [-0.2, -0.3], [-0.42, -0.32], [-0.36, -0.25], [-0.42, -0.19], [-0.2, -0.24]);
    hole.disc('', 0.2, -0.345, 0.012);
  },
  (dark, hole) => { // Fox on tiptoe
    dark.blob('', [[-0.2, -0.29], [0.02, -0.31], [0.16, -0.34], [0.2, -0.24], [0.02, -0.19], [-0.2, -0.19]]);
    dark.facet('', [0.12, -0.42], [0.28, -0.44], [0.46, -0.31], [0.24, -0.25], [0.12, -0.28]);
    dark.facet('', [0.13, -0.4], [0.12, -0.55], [0.22, -0.43]);
    dark.facet('', [0.22, -0.42], [0.25, -0.56], [0.31, -0.4]);
    dark.blob('', [[-0.18, -0.24], [-0.34, -0.23], [-0.5, -0.34], [-0.6, -0.5], [-0.46, -0.46], [-0.34, -0.4]]);
    for (const [x, k, f] of [[-0.16, -0.2, -0.13], [-0.1, -0.08, -0.02], [0.08, 0.13, 0.08], [0.14, 0.24, 0.2]]) dark.limb('', [[x, -0.23], [k, -0.12], [f, 0]], [0.04, 0.022, 0.017]);
    hole.disc('', 0.27, -0.365, 0.013);
  },
  (dark, hole) => { // Elephant in a hurry
    dark.blob('', [[-0.32, -0.24], [-0.26, -0.46], [-0.02, -0.52], [0.16, -0.46], [0.2, -0.26], [0.06, -0.17], [-0.2, -0.15]]);
    dark.ball('', 0.24, -0.43, 0.13, 0.12);
    dark.limb('', [[0.32, -0.4], [0.43, -0.28], [0.52, -0.36], [0.56, -0.48]], [0.05, 0.034, 0.028, 0.02]);
    for (const [x, k, f, y] of [[-0.24, -0.34, -0.42, -0.04], [-0.14, -0.13, -0.18, 0], [0.04, 0.05, 0.0, 0], [0.12, 0.24, 0.32, -0.05]]) dark.limb('', [[x, -0.24], [k, -0.12], [f, y]], [0.075, 0.055, 0.045]);
    dark.limb('', [[-0.3, -0.38], [-0.4, -0.42], [-0.46, -0.34]], [0.016, 0.012, 0.016]);
    hole.curve('', 0.012, [[0.22, -0.52], [0.1, -0.52], [0.08, -0.36], [0.17, -0.3], [0.21, -0.38]]);
    hole.disc('', 0.29, -0.46, 0.014);
  },
  (dark, hole) => { // Snail, at its own speed
    dark.blob('', [[-0.42, 0], [-0.2, -0.07], [0.12, -0.07], [0.22, -0.2], [0.34, -0.21], [0.36, -0.1], [0.26, 0]]);
    dark.ball('', -0.05, -0.23, 0.2, 0.19);
    for (const [x, y] of [[0.3, -0.36], [0.42, -0.31]]) {
      dark.limb('', [[0.29, -0.19], [x, y]], [0.02, 0.014]);
      dark.disc('', x, y, 0.028);
    }
    hole.curve('', 0.016, Array.from({ length: 15 }, (_, k): Dot => [-0.05 + Math.cos(k * 0.75) * (0.15 - k * 0.0095), -0.23 + Math.sin(k * 0.75) * (0.14 - k * 0.009)]));
  },
];

// ── The audience sits on the bed and has its back to us, one unit tall ─────────

interface Guest {
  skin: string;
  hair: string;
  cloth: string;
  trim: string;
  /** Hair or nightcap */
  style: number;
  /** 0 quiet, 1 points, 2 has a snack, 3 hides */
  deed: number;
}

function drawGuest(pen: Pen, { skin, hair, cloth, trim, style, deed }: Guest, print: number) {
  const { look } = pen;
  if (deed === 3) {
    // Only the eyes look out of the blanket
    const hood = (c: Ctx) => traceSmooth(c, [[-0.5, 0.06], [-0.44, -0.4], [-0.2, -0.76], [0.08, -0.82], [0.32, -0.62], [0.46, -0.3], [0.54, 0.06]]);
    pen.form(cloth, hood);
    pen.clip(hood, () => {
      for (let k = -4; k < 6; k++) pen.line(trim, 0.05, [k * 0.2 - 0.3, 0.1], [k * 0.2, -0.9]);
    });
    const line = distinct(skin, [look.ink, look.pale], 55);
    pen.ball(hair, 0.13, -0.5, 0.21, 0.2);
    pen.ball(skin, 0.13, -0.45, 0.18, 0.155, 0, 0);
    for (const x of [0.07, 0.19]) pen.disc(line, x, -0.47, 0.02, 0.028);
    pen.disc(line, 0.13, -0.385, 0.022, 0.026);
    pen.limb(cloth, [[-0.1, -0.29], [0.13, -0.26], [0.36, -0.29]], [0.05, 0.055, 0.05]);
    for (const x of [0.02, 0.24]) pen.ball(skin, x, -0.28, 0.045);
    return;
  }
  const back: Dot[] = [[-0.42, 0.04], [-0.4, -0.16], [-0.27, -0.42], [-0.1, -0.52], [0.1, -0.52], [0.27, -0.42], [0.4, -0.16], [0.42, 0.04]];
  if (deed === 1) {
    pen.limb(cloth, [[0.2, -0.4], [0.42, -0.5], [0.58, -0.7]], [0.09, 0.08, 0.07]);
    pen.limb(skin, [[0.6, -0.72], [0.65, -0.78], [0.72, -0.9]], [0.055, 0.045, 0.024]);
  }
  pen.blob(cloth, back);
  pen.clip((c) => traceSmooth(c, back), () => {
    if (print === 0) for (let k = 0; k < 5; k++) pen.curve(trim, 0.045, [[-0.5, -0.02 - k * 0.12], [0, -0.07 - k * 0.12], [0.5, -0.02 - k * 0.12]]);
    else if (print === 1) for (let k = 0; k < 14; k++) pen.disc(trim, -0.33 + (k % 5) * 0.165 + (Math.floor(k / 5) % 2) * 0.08, -0.06 - Math.floor(k / 5) * 0.16, 0.034);
    else for (let k = -3; k < 4; k++) pen.line(trim, 0.03, [k * 0.13, 0.1], [k * 0.1, -0.6]);
  });
  if (deed === 2) {
    pen.poly(look.pale, [[0.28, -0.02], [0.52, -0.02], [0.57, -0.24], [0.23, -0.24]]);
    for (const x of [0.3, 0.4, 0.5]) pen.flat(trim, x - 0.02, -0.23, 0.035, 0.2);
    for (const [x, y] of [[0.28, -0.26], [0.37, -0.3], [0.46, -0.28], [0.53, -0.25], [0.41, -0.36]]) pen.ball(light(look, near(look, 46, 0.86), 0.4), x, y, 0.05);
    pen.limb(cloth, [[0.24, -0.4], [0.4, -0.3], [0.4, -0.2]], [0.085, 0.075, 0.06]);
  }
  pen.limb(skin, [[0, -0.48], [0, -0.6]], [0.075, 0.075]);
  pen.limb(trim, [[-0.1, -0.5], [0.1, -0.5]], [0.035, 0.035]);
  for (const s of [-1, 1]) pen.ball(skin, s * 0.21, -0.72, 0.05, 0.06);
  const strand = deep(look, hair, 0.35);
  if (style === 0) { // Nightcap
    pen.ball(hair, 0, -0.72, 0.2, 0.2);
    pen.blob(trim, [[-0.21, -0.78], [-0.14, -0.96], [0.06, -1.06], [0.3, -0.98], [0.42, -0.76], [0.34, -0.72], [0.22, -0.86], [0.2, -0.76], [0, -0.73]]);
    pen.ball(cloth, 0.38, -0.7, 0.06);
    pen.limb(cloth, [[-0.19, -0.78], [0, -0.74], [0.19, -0.78]], [0.035, 0.035, 0.035]);
  } else if (style === 1) { // Two bunches
    for (const s of [-1, 1]) {
      pen.blob(hair, [[s * 0.18, -0.82], [s * 0.36, -0.88], [s * 0.4, -0.66], [s * 0.3, -0.52], [s * 0.24, -0.7]]);
      pen.ball(trim, s * 0.21, -0.81, 0.036);
    }
    pen.ball(hair, 0, -0.74, 0.2, 0.21);
    pen.line(strand, 0.014, [0, -0.94], [0, -0.55]);
  } else if (style === 2) { // Curls
    for (let k = 0; k < 11; k++) pen.ball(hair, Math.cos(k * 0.5 + 2.7) * 0.19, -0.75 + Math.sin(k * 0.5 + 2.7) * 0.19, 0.085);
    pen.disc(hair, 0, -0.73, 0.2, 0.2);
  } else if (style === 3) { // Long hair
    pen.blob(hair, [[-0.21, -0.78], [-0.1, -0.94], [0.1, -0.94], [0.21, -0.78], [0.25, -0.36], [0.1, -0.3], [-0.1, -0.3], [-0.25, -0.36]]);
    for (const x of [-0.1, 0, 0.1]) pen.curve(strand, 0.012, [[x * 0.6, -0.86], [x * 1.2, -0.6], [x * 1.3, -0.36]]);
  } else { // Short, with a tuft
    pen.ball(hair, 0, -0.74, 0.2, 0.2);
    pen.blob(hair, [[-0.08, -0.92], [-0.1, -1.04], [0.0, -0.98], [0.07, -1.08], [0.09, -0.9]]);
    pen.disc(hair, 0, -0.76, 0.19, 0.19);
    pen.curve(strand, 0.012, [[-0.13, -0.6], [0, -0.56], [0.13, -0.6]]);
  }
}

/** Cat, teddy or dog, seen from behind as well */
function drawPet(pen: Pen, kind: number, fur: string, inner: string) {
  const { look } = pen;
  const dark = deep(look, fur, 0.4);
  if (kind === 0) {
    pen.limb(fur, [[0.18, -0.04], [0.42, -0.06], [0.5, -0.3], [0.38, -0.44]], [0.05, 0.05, 0.045, 0.035]);
    pen.blob(fur, [[-0.24, 0.03], [-0.24, -0.2], [-0.11, -0.44], [0.11, -0.44], [0.24, -0.2], [0.24, 0.03]]);
    pen.blob(fur, [[-0.2, -0.78], [-0.08, -0.68], [0.08, -0.68], [0.2, -0.78], [0.2, -0.52], [0, -0.4], [-0.2, -0.52]]);
    for (const y of [-0.12, -0.22, -0.32]) pen.curve(dark, 0.03, [[-0.1, y], [0, y - 0.03], [0.1, y]]);
    for (const x of [-0.06, 0, 0.06]) pen.line(dark, 0.022, [x, -0.66], [x * 0.8, -0.56]);
  } else if (kind === 1) {
    for (const s of [-1, 1]) {
      pen.ball(fur, s * 0.18, -0.72, 0.085);
      pen.ball(fur, s * 0.26, -0.26, 0.08, 0.14, s * -0.5);
      pen.ball(fur, s * 0.17, -0.01, 0.12, 0.08);
    }
    pen.ball(fur, 0, -0.2, 0.24, 0.24);
    pen.ball(fur, 0, -0.55, 0.2, 0.19);
    pen.line(dark, 0.016, [0, -0.38], [0, 0]);
    for (const y of [-0.3, -0.2, -0.1]) pen.line(dark, 0.014, [-0.03, y], [0.03, y]);
    pen.limb(inner, [[-0.13, -0.39], [0.13, -0.39]], [0.04, 0.04]);
  } else {
    pen.limb(fur, [[0.16, -0.05], [0.36, -0.08], [0.44, -0.24]], [0.045, 0.04, 0.025]);
    pen.blob(fur, [[-0.24, 0.03], [-0.22, -0.24], [-0.1, -0.46], [0.1, -0.46], [0.22, -0.24], [0.24, 0.03]]);
    pen.ball(fur, 0, -0.6, 0.19, 0.18);
    const ear = light(look, fur, 0.3);
    for (const s of [-1, 1]) pen.blob(ear, [[s * 0.1, -0.76], [s * 0.24, -0.72], [s * 0.33, -0.5], [s * 0.25, -0.42], [s * 0.18, -0.58]]);
    pen.limb(inner, [[-0.12, -0.43], [0.12, -0.43]], [0.035, 0.035]);
    pen.curve(ear, 0.02, [[-0.08, -0.02], [-0.11, -0.12], [-0.04, -0.2]]);
    pen.curve(ear, 0.02, [[0.08, -0.02], [0.11, -0.12], [0.04, -0.2]]);
  }
}

// ── Lamps, one unit tall. The light leaves at (0, -0.7). ─────────

const LAMPS: readonly ((pen: Pen, body: string, glow: string) => void)[] = [
  (pen, body, glow) => { // Desk lamp
    const { look } = pen;
    pen.box(deep(look, body, 0.3), -0.24, -0.08, 0.48, 0.12, 0.05);
    pen.limb(deep(look, body, 0.4), [[0, -0.06], [-0.24, -0.4], [-0.04, -0.72]], [0.035, 0.035, 0.035]);
    pen.ball(body, -0.24, -0.4, 0.055);
    pen.at(0, -0.74, 1, (p) => {
      p.ball(glow, 0.15, 0, 0.09, 0.2);
      p.form(body, (c) => {
        c.moveTo(0.16, -0.25);
        c.quadraticCurveTo(-0.2, -0.2, -0.24, 0);
        c.quadraticCurveTo(-0.2, 0.2, 0.16, 0.25);
        c.quadraticCurveTo(0.06, 0, 0.16, -0.25);
      });
    }, -0.75);
  },
  (pen, body, glow) => { // Torch on a pile of books
    const { look } = pen;
    const [a, b] = [look.brights[0], look.brights[look.brights.length - 1]];
    for (const [k, w, color] of [[0, 0.56, a], [1, 0.48, body], [2, 0.52, b]] as const) {
      pen.box(color, -w / 2, -0.08 - k * 0.13, w, 0.13, 0.025);
      pen.flat(look.pale, w / 2 - 0.07, -0.055 - k * 0.13, 0.07, 0.08);
    }
    pen.at(0, -0.56, 1, (p) => {
      p.limb(body, [[-0.3, 0], [0.04, 0]], [0.085, 0.085]);
      p.poly(deep(look, body, 0.35), [[0.02, -0.1], [0.2, -0.17], [0.2, 0.17], [0.02, 0.1]]);
      p.ball(glow, 0.21, 0, 0.05, 0.165);
      p.box(look.pale, -0.14, -0.1, 0.1, 0.05, 0.02);
    }, -0.75);
  },
  (pen, body, glow) => { // Candle
    const { look } = pen;
    pen.arc(body, 0.05, 0.27, -0.06, 0.1, -1.6, 1.8);
    pen.ball(body, 0, 0, 0.3, 0.085);
    pen.box(look.pale, -0.095, -0.46, 0.19, 0.46, 0.03);
    pen.limb(look.pale, [[0.08, -0.42], [0.09, -0.26]], [0.035, 0.03]);
    pen.line(look.ink, 0.024, [0, -0.46], [0, -0.55]);
    pen.disc(withAlpha(glow, 0.35), 0, -0.68, 0.24, 0.27);
    pen.blob(near(look, 40, 0.72), [[0, -0.92], [0.09, -0.7], [0.07, -0.54], [-0.07, -0.54], [-0.09, -0.68]]);
    pen.disc(glow, 0, -0.62, 0.04, 0.07);
  },
  (pen, body, glow) => { // Bedside lamp, its shade tilted
    const { look } = pen;
    pen.ball(deep(look, body, 0.2), 0, 0, 0.2, 0.07);
    pen.blob(body, [[-0.07, -0.04], [-0.17, -0.22], [-0.05, -0.4], [0.05, -0.4], [0.17, -0.22], [0.07, -0.04]]);
    pen.disc(light(look, body, 0.5), -0.06, -0.26, 0.035, 0.07, 0.3);
    pen.line(look.ink, 0.04, [0, -0.4], [0.02, -0.55]);
    pen.at(0.04, -0.64, 1, (p) => {
      p.ball(glow, 0, -0.2, 0.17, 0.06);
      p.form(near(look, 42, 0.8), (c) => {
        c.moveTo(-0.17, -0.2);
        c.quadraticCurveTo(0, -0.14, 0.17, -0.2);
        c.lineTo(0.28, 0.14);
        c.quadraticCurveTo(0, 0.24, -0.28, 0.14);
        c.closePath();
      });
      for (const s of [-1, 0, 1]) p.line(deep(look, near(look, 42, 0.8), 0.25), 0.018, [s * 0.09, -0.165], [s * 0.15, 0.18]);
    }, 0.4);
  },
];

const BIRD = RUNAWAYS[2];
const ACROSS = 1.14;
const DOWN = 1.2;

// scheme-mode: semantic — bg for the light on the wall, foregrounds for walls, sleeves and pyjamas
export const handShadowZoo: PatternGenerator = {
  name: 'hand-shadow-zoo',
  displayName: 'Hand Shadow Zoo',
  description:
    'Hands in front of a lamp throw animal shadows on the bedroom wall: rabbit, dog, swan, snail, elephant and a wolf that frightens its own hands. Some shadows run away, and children in pyjamas watch. Shadow play, bedtime.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const handSize = getParam(options, paramDefs, 'handSize');
    const shadowPlay = getParam(options, paramDefs, 'shadowPlay');
    const audience = getParam(options, paramDefs, 'audience');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.6, 104);
    const scene = rolls(forkRand(rand), 8);
    const cellAt = forkPlaces(rand);
    const seatAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const lampLight = look.single ? pale : lerpColor(near(look, 46, 0.92), pale, night ? 0.45 : 0.62);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.008);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(scene[0] - 0.5) * ACROSS, 0.52 + (scene[1] - 0.5) * 0.16];
    const stride = pick([2, 4, 7, 8, 11, 13], scene[2]);

    for (let row = Math.floor((-halfY - offY) / DOWN); row <= Math.ceil((halfY - offY) / DOWN) + 1; row++) {
      const bed = offY + row * DOWN;
      if (bed - DOWN > halfY + 0.2 || bed + 0.2 < -halfY) continue;
      const top = bed - DOWN + 0.185;
      const hue = brights[wrap(row + Math.floor(scene[3] * 7), brights.length)];
      const wall = toned(look, hue, look.single ? (night ? 0.36 : 0.52) : night ? 0.3 : 0.5);
      const print = lerpColor(wall, night ? pale : ink, 0.1);
      const shade = toned(look, lerpColor(hue, ink, 0.3), night ? 0.08 : 0.13);
      const pool = look.single ? pale : lerpColor(lampLight, wall, 0.06);
      const ring = lerpColor(wall, lampLight, 0.42);

      // ── Wallpaper
      const room = (c: Ctx) => c.rect(-halfX - 0.1, top, halfX * 2 + 0.2, bed - top + 0.06);
      pen.form(wall, room, 0);
      const paper = wrap(row + Math.floor(scene[4] * 4), 4);
      const step = 0.16;
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      pen.clip(room, () => {
        for (let i = Math.floor((-halfX - offX) / step) - 1; i * step + offX < halfX + step; i++) {
        const x = i * step + offX;
        if (paper === 0) pen.flat(print, x, top, step * 0.42, bed - top + 0.04);
        else for (let j = 0; j < 8; j++) {
          const [px, py] = [x + (j % 2) * step * 0.5, bed - 0.05 - j * step * 0.92];
          if (paper === 1) pen.facet(print, [px, py - 0.045], [px + 0.03, py], [px, py + 0.045], [px - 0.03, py]);
          else if (paper === 2) for (const a of [0, 2.09, 4.19]) pen.disc(print, px + Math.cos(a) * 0.018, py + Math.sin(a) * 0.018, 0.02, 0.011, a);
          else pen.arc(print, 0.01, px, py, step * 0.46, Math.PI, TAU);
        }
        }
      });

      const [from, to] = [Math.floor((-halfX - shift) / ACROSS) - 1, Math.ceil((halfX - shift) / ACROSS) + 1];
      const cells = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const own = rolls(cellAt(row, col), 16);
        // Two neighbours never lose their shadows
        const [before, after] = [cellAt(row, col - 1)(), cellAt(row, col + 1)()];
        const gone = own[0] < shadowPlay * 0.42 && own[0] < before && own[0] < after;
        const act = ACTS[wrap(col * stride + row * 5 + Math.floor(scene[5] * ACTS.length), ACTS.length)];
        const sleeve = distinct(wall, [pick(brights, own[1]), pick(brights, own[2]), ...brights, pale, ink], 80);
        return {
          col,
          own,
          act,
          gone,
          x: shift + (col + 0.5) * ACROSS,
          mirror: own[3] < 0.5,
          paint: {
            skin: distinct(pool, [pick(look.skins, own[4]), ...look.skins], 45),
            sleeve,
            cuff: distinct(sleeve, [pale, pick(brights, own[5]), ink], 90),
            cloth: Math.floor(own[6] * 3),
          } satisfies Paint,
        };
      });

      // ── Light on the wall
      for (const { x, own } of cells) {
        pen.disc(ring, x, bed - 0.51, 0.555, 0.515);
        pen.disc(pool, x, bed - 0.51, 0.49 + own[7] * 0.02, 0.465);
      }

      // ── Shadows, with a soft edge
      const soft = [0.032, 0.022, 0.012, 0] as const;
      for (const { x, own, act, gone, mirror, paint } of cells) {
        const wolf = act === ACTS[4];
        // Tame shadows stand still and small, the others grow and lean
        const size = (wolf ? 0.84 : 0.7) * mix(1, handSize, 0.7) * (0.92 + shadowPlay * 0.1);
        const lean = (own[15] - 0.5) * shadowPlay * 0.2;
        const alive = own[8] < shadowPlay;
        const cx = x + (mirror ? -0.05 : 0.05);
        if (gone) continue;
        pen.clip(room, () => soft.forEach((grow, k) => {
          const tone = lerpColor(shade, pool, [0.86, 0.62, 0.32, 0][k]);
          const dark = new Pen(ctx, look, unit, 0, tone, grow + 0.009);
          dark.at(cx, bed - (wolf ? 0.57 : 0.52), size, (p) => {
            for (const hand of act.hands) drawHand(p, hand, paint);
            const hole = new Pen(ctx, look, p.pixel, 0, pool);
            if (alive) act.alive?.(p, k === 3 ? hole : new Pen(ctx, look, p.pixel, 0, tone));
            if (act.eye && k === 3) hole.disc('', ...act.eye);
          }, lean, mirror);
        }));
      }

      // ── The ones that ran away
      for (const { x, own, gone, mirror } of cells) {
        if (!gone) continue;
        const which = pick(RUNAWAYS, own[10]);
        const side = mirror ? -1 : 1;
        const [rx, ry, size] = [x + side * 0.36, bed - (which === BIRD ? 0.42 : 0.24) - own[11] * 0.12, 0.62];
        const tone = lerpColor(shade, wall, night ? 0.05 : 0.12);
        soft.slice(2).forEach((grow, k) => {
          const color = k ? tone : lerpColor(tone, wall, 0.5);
          new Pen(ctx, look, unit, 0, color, grow + 0.004).at(rx, ry, size, (p) => which(p, new Pen(ctx, look, p.pixel, 0, k ? lampLight : color)), (own[12] - 0.5) * 0.24, mirror);
        });
        for (const [k, long] of [[0, 0.09], [1, 0.14], [2, 0.07]]) pen.line(lerpColor(shade, pool, 0.35), 0.01, [rx - side * 0.31, ry - 0.26 - k * 0.05], [rx - side * (0.31 + long), ry - 0.26 - k * 0.05]);
      }

      // ── Lamps with a faint beam, then the hands
      for (const { x, own, act, gone, mirror, paint } of cells) {
        const side = mirror ? -1 : 1;
        const [lx, ly, size] = [x - side * 0.47, bed + 0.03, 0.27];
        pen.at(lx, ly, size, (p) => LAMPS[Math.floor(own[13] * LAMPS.length)](p, distinct(wall, [pick(brights, own[14]), ...brights, pale, ink], 85), lampLight), 0, mirror, 0.028);
        const hands = gone ? EMPTY : act.hands;
        const scared = gone || act === ACTS[4];
        const [hx, hy] = [x - side * 0.13, bed - 0.215];
        const close = 0.43 * handSize;
        for (const hand of hands) pen.at(hx, hy, close, (p) => drawHand(p, hand, paint), 0, mirror, 0.018);
        if (scared) for (const s of [-1, 1]) for (const k of [0, 1]) {
          const [a, r] = [-Math.PI / 2 + s * (0.95 + k * 0.32), 0.27 * handSize];
          for (const [color, w] of [[ink, 0.02], [pale, 0.009]] as const) pen.line(color, w, [hx + Math.cos(a) * r, hy - 0.02 + Math.sin(a) * r], [hx + Math.cos(a) * (r + 0.055), hy - 0.02 + Math.sin(a) * (r + 0.055)]);
        }
      }

      // ── The bed: a patchwork quilt with a wavy edge
      const patch = 0.19;
      const edgeY = (x: number) => bed + 0.012 * Math.sin(x * 9 + row * 2) + 0.008 * Math.sin(x * 23 + row);
      const quilt = (c: Ctx) => {
        c.moveTo(-halfX - 0.1, bed + 0.3);
        for (let x = -halfX - 0.1; x <= halfX + 0.14; x += 0.06) c.lineTo(x, edgeY(x));
        c.lineTo(halfX + 0.14, bed + 0.3);
        c.closePath();
      };
      const cover = toned(look, brights[wrap(row + 1 + Math.floor(scene[3] * 7), brights.length)], night ? 0.5 : 0.62);
      pen.form(cover, quilt);
      pen.clip(quilt, () => {
        for (let i = Math.floor((-halfX - offX) / patch) - 1; i * patch + offX < halfX + patch; i++) {
          const x = i * patch + offX;
          const roll = rolls(seatAt(row, i, 1), 2);
          const color = roll[0] < 0.4 ? light(look, cover, 0.45) : toned(look, pick(brights, (roll[0] * 7.3) % 1), night ? 0.55 : 0.66);
          pen.flat(color, x, bed - 0.05, patch, 0.3);
          const mark = distinct(color, [light(look, color, 0.5), deep(look, color, 0.35)], 40);
          const kind = Math.floor(roll[1] * 4);
          if (kind === 0) for (const k of [0, 1, 2, 3]) pen.disc(mark, x + 0.05 + (k % 2) * 0.09, bed + 0.05 + Math.floor(k / 2) * 0.05, 0.014);
          else if (kind === 1) for (const k of [0, 1, 2]) pen.flat(mark, x + 0.03 + k * 0.055, bed - 0.05, 0.022, 0.3);
          else if (kind === 2) pen.facet(mark, [x + patch / 2, bed + 0.02], [x + patch - 0.03, bed + 0.075], [x + patch / 2, bed + 0.13], [x + 0.03, bed + 0.075]);
          pen.line(withAlpha(ink, 0.3), 0.006, [x, bed - 0.05], [x, bed + 0.3]);
        }
        pen.flat(withAlpha(ink, 0.12), -halfX - 0.1, bed + 0.085, halfX * 2 + 0.2, 0.1);
      });

      // ── The audience, between the hands
      for (const { col, x, mirror } of cells) for (const [seat, dx] of [[0, 0.24], [1, 0.42]] as const) {
        const own = rolls(seatAt(row, col, 2 + seat), 11);
        if (own[0] >= audience * (seat ? 0.75 : 0.95)) continue;
        const side = mirror ? -1 : 1;
        const [gx, gy] = [x + side * (dx + own[1] * 0.05), bed + 0.075 + seat * 0.012];
        const cloth = distinct(pool, [pick(brights, own[2]), pick(brights, own[3]), ...brights, ink], 80);
        if (own[4] < 0.24) pen.at(gx, gy, 0.24, (p) => drawPet(p, Math.floor(own[5] * 3), distinct(pool, [pick([near(look, 28, 0.45), ink, near(look, 28, 0.62), deep(look, cloth, 0.2)], own[6]), ink], 90), cloth), 0, side > 0, 0.03);
        else pen.at(gx, gy, 0.28 + own[7] * 0.045, (p) => drawGuest(p, {
          skin: distinct(pool, [pick(look.skins, own[8]), ...look.skins], 45),
          hair: pick(look.hairs, own[9]),
          cloth,
          trim: distinct(cloth, [pick(brights, own[3] * 0.7), pale, ink], 90),
          style: Math.floor(own[10] * 5),
          deed: own[5] < 0.2 ? 1 : own[5] < 0.42 ? 2 : own[5] < 0.56 ? 3 : 0,
        }, Math.floor(own[6] * 3)), 0, side > 0, 0.03);
      }

      // ── Picture rail above the wall, and the frame of the bed below
      const wood = toned(look, look.single ? hue : near(look, 28, 0.4), night ? 0.36 : 0.3);
      pen.flat(wood, -halfX - 0.1, bed + 0.12, halfX * 2 + 0.2, 0.05);
      pen.flat(light(look, wood, 0.3), -halfX - 0.1, bed + 0.12, halfX * 2 + 0.2, 0.012);
      pen.flat(deep(look, wood, 0.6), -halfX - 0.1, bed + 0.165, halfX * 2 + 0.2, 0.02);
    }
    ctx.restore();
  },
};
