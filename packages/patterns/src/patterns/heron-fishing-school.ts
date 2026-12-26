import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'birdSize', label: 'Bird Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'reedShare', label: 'Reed Share', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'pupils', label: 'Pupils', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Paint = string | CanvasGradient;
type Trace = (ctx: Ctx) => void;
type Dot = readonly [number, number];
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
  form(color: Paint, trace: Trace, rim = this.rim, edge?: string) {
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
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number, edge?: string) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim, edge);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
      edge,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim, edge);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number, edge?: string) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim, edge);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: Paint, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim, edge?: string) {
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
    if (rim > 0) paint(edge ?? deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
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
  stroke(color: string, width: number, trace: Trace) {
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
  clip(trace: Trace, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}
// ── Tones ─────────

/** The colours a scene is painted with: palette colours near a hue, or steps of the single one */
function huesOf(look: Look) {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const tone = (hue: number, level: number, mono: number) => (single ? by(mono) : near(look, hue, level));
  const white = lerpColor(pale, '#ffffff', single ? 0 : 0.45);
  const brown = single ? by(0.32) : lerpColor(near(look, 24, 0.36), ink, 0.12);
  return {
    white,
    line: lerpColor(ink, tone(20, 0.2, 0.1), 0.25),
    red: tone(4, 0.5, 0.42),
    orange: single ? by(0.66) : lerpColor(near(look, 8, 0.54), near(look, 46, 0.72), 0.5),
    gold: tone(44, 0.7, 0.78),
    green: tone(152, 0.42, 0.36),
    leaf: tone(130, 0.54, 0.54),
    blue: tone(212, 0.4, 0.28),
    sky: lerpColor(tone(205, 0.72, 0.84), white, single ? 0 : 0.2),
    plum: tone(310, 0.42, 0.48),
    rose: tone(352, 0.7, 0.72),
    brown,
    sand: lerpColor(tone(38, 0.8, 0.88), white, single ? 0 : 0.3),
    grey: by(0.56),
    dark: lerpColor(ink, brown, 0.22),
  };
}
type Hues = ReturnType<typeof huesOf>;
const brightsOf = ({ red, gold, blue, green, plum, orange }: Hues) => [red, gold, blue, green, plum, orange];
// ── Herons: they stand on y = 0, look to the right, and a pupil is one unit tall ─────────

interface Plumage {
  body: string;
  wing: string;
  neck: string;
  crest: string;
  beak: string;
  leg: string;
  line: string;
  white: string;
  red: string;
}
interface Stance {
  /** From the chest to the head, the last point is the head */
  neck: readonly Dot[];
  /** Direction of the beak, 0 is straight ahead */
  gaze: number;
  /** Knee and foot of both legs; without a foot the leg is pulled up */
  legs: 'one' | 'both' | 'wide' | 'step' | 'sit';
  lean?: number;
  open?: boolean;
  eye?: 'shut' | 'wide' | 'happy';
  wing?: 'up' | 'spread';
}
const STANCES: Record<string, Stance> = {
  wait: { neck: [[0.16, -0.52], [0.29, -0.66], [0.17, -0.8], [0.25, -0.95]], gaze: 0.12, legs: 'one' },
  stare: { neck: [[0.16, -0.52], [0.34, -0.62], [0.4, -0.78], [0.52, -0.72]], gaze: 1.05, legs: 'both', eye: 'wide' },
  asleep: { neck: [[0.16, -0.52], [0.24, -0.66], [0.13, -0.74], [0.04, -0.68]], gaze: 2.75, legs: 'one', eye: 'shut' },
  proud: { neck: [[0.16, -0.52], [0.25, -0.7], [0.2, -0.86], [0.24, -1.02]], gaze: -0.5, legs: 'one', eye: 'happy' },
  wobble: { neck: [[0.16, -0.52], [0.31, -0.62], [0.24, -0.8], [0.35, -0.9]], gaze: -0.25, legs: 'one', lean: 0.24, open: true, eye: 'wide', wing: 'spread' },
  peek: { neck: [[0.16, -0.52], [0.34, -0.58], [0.4, -0.72], [0.5, -0.8]], gaze: 0.35, legs: 'step' },
  stretch: { neck: [[0.14, -0.52], [0.23, -0.74], [0.2, -0.96], [0.25, -1.14]], gaze: -0.1, legs: 'both', eye: 'wide' },
  dive: { neck: [[0.16, -0.5], [0.36, -0.58], [0.5, -0.4], [0.52, -0.16]], gaze: 1.5, legs: 'wide', eye: 'shut' },
  preen: { neck: [[0.16, -0.52], [0.31, -0.68], [0.22, -0.82], [0.1, -0.7]], gaze: 2.2, legs: 'both', eye: 'shut' },
  yawn: { neck: [[0.16, -0.52], [0.28, -0.66], [0.17, -0.82], [0.21, -0.96]], gaze: -0.75, legs: 'one', open: true, eye: 'shut' },
  ask: { neck: [[0.16, -0.52], [0.28, -0.66], [0.19, -0.82], [0.26, -0.98]], gaze: -0.15, legs: 'both', open: true, wing: 'up' },
  lookBack: { neck: [[0.16, -0.52], [0.3, -0.66], [0.24, -0.84], [0.17, -0.96]], gaze: 3.0, legs: 'one' },
  sit: { neck: [[0.16, -0.52], [0.28, -0.66], [0.17, -0.78], [0.25, -0.92]], gaze: 0.4, legs: 'sit', eye: 'wide' },
};

function heron(pen: Pen, c: Plumage, pose: Stance, dress: (pen: Pen, head: Dot) => void) {
  const low = pose.legs === 'sit' ? 0.26 : 0;
  const px = pen.pixel;
  const thin = Math.max(0.013, 1 / px);
  pen.at(0, low, 1, (p) => {
    const hip: Dot = [0.0, -0.4];
    const leg = (knee: Dot, foot: Dot | undefined) => {
      p.limb(c.leg, foot ? [hip, knee, foot] : [hip, knee], [thin], 0);
      p.disc(c.leg, ...knee, thin * 1.7);
      if (foot) for (const dx of [-0.05, 0.05, 0.08]) p.line(c.leg, thin * 1.4, foot, [foot[0] + dx, foot[1] + 0.012]);
    };
    if (pose.legs === 'one') {
      leg([0.17, -0.27], [0.04, -0.2]);
      leg([-0.02, -0.21], [0, 0]);
    } else if (pose.legs === 'both') {
      leg([-0.07, -0.2], [-0.05, 0]);
      leg([0.05, -0.2], [0.07, 0]);
    } else if (pose.legs === 'wide') {
      leg([-0.14, -0.2], [-0.16, 0]);
      leg([0.1, -0.2], [0.14, 0]);
    } else if (pose.legs === 'step') {
      leg([-0.05, -0.2], [-0.03, 0]);
      leg([0.2, -0.3], [0.2, -0.12]);
    } else for (const x of [0.2, 0.32]) leg([x, -0.42], [x + 0.13, -0.26]);
    p.at(0, -0.4, 1, (q) => q.at(0, 0.4, 1, (b) => {
      if (pose.wing === 'spread') b.blob(c.wing, [[0, -0.58], [-0.12, -0.78], [-0.36, -0.94], [-0.33, -0.72], [-0.14, -0.5]]);
      // Tail and body
      b.blob(c.wing, [[-0.14, -0.5], [-0.4, -0.34], [-0.36, -0.28], [-0.1, -0.36]]);
      b.blob(c.body, [[-0.26, -0.44], [-0.1, -0.6], [0.12, -0.63], [0.23, -0.52], [0.14, -0.38], [-0.06, -0.33]]);
      // Neck and head
      const head = pose.neck[pose.neck.length - 1];
      b.limb(c.neck, pose.neck, [0.085, 0.055, 0.042, 0.042]);
      if (px > 60) for (const [k, t] of [0.18, 0.32, 0.46, 0.6].entries()) {
        const [a, z] = [pose.neck[Math.floor(t * 3)], pose.neck[Math.floor(t * 3) + 1]];
        b.line(c.wing, 0.014, between(a, z, (t * 3) % 1), [between(a, z, (t * 3) % 1)[0] + 0.012, between(a, z, (t * 3) % 1)[1] + 0.03 + k * 0.001]);
      }
      const back = Math.abs(pose.gaze) > Math.PI / 2;
      b.at(...head, 1, (h) => h.at(0, 0, 1, (f) => {
        f.limb(c.crest, [[-0.02, -0.04], [-0.12, -0.05], [-0.21, 0.0]], [0.026, 0.018, 0.006], 0);
        const gap = pose.open ? 0.045 : 0;
        f.poly(c.beak, [[0.04, 0.0], [0.05, 0.035], [0.29, 0.02 + gap * 1.6], [0.3, 0.012 + gap * 1.5]]);
        f.poly(c.beak, [[0.04, -0.035], [0.31, 0.008 - gap], [0.3, 0.016 - gap], [0.04, 0.018]]);
        f.ball(c.neck, 0, 0, 0.072, 0.06);
        f.form(c.crest, (t) => {
          t.ellipse(0, -0.012, 0.072, 0.05, 0, Math.PI * 1.02, Math.PI * 1.9);
          t.closePath();
        }, 0);
        if (pose.eye === 'shut') f.arc(c.line, 0.014, 0.022, -0.006, 0.02, 0.1, Math.PI - 0.1);
        else if (pose.eye === 'happy') f.arc(c.line, 0.014, 0.022, 0.006, 0.02, Math.PI + 0.1, TAU - 0.1);
        else {
          f.ball(c.white, 0.022, -0.004, pose.eye === 'wide' ? 0.029 : 0.024, undefined, 0, 0.007, c.line);
          f.disc(c.line, 0.028, -0.004, 0.012);
        }
      }, back ? Math.PI - pose.gaze : pose.gaze), 0, back);
      // Wing over the body
      if (pose.wing === 'up') b.blob(c.wing, [[-0.02, -0.5], [0.02, -0.66], [-0.1, -0.92], [-0.16, -1.02], [-0.2, -0.9], [-0.17, -0.6]]);
      else if (pose.wing === 'spread') b.blob(c.wing, [[0.06, -0.52], [-0.02, -0.72], [-0.16, -0.98], [-0.26, -1.0], [-0.24, -0.74], [-0.12, -0.5]]);
      else {
        b.blob(c.wing, [[0.13, -0.54], [-0.08, -0.57], [-0.32, -0.36], [-0.12, -0.38], [0.08, -0.42]]);
        if (px > 60) for (const dx of [0, 0.08]) b.curve(c.line, 0.01, [[0.04 - dx, -0.47], [-0.08 - dx, -0.44], [-0.18 - dx * 0.6, -0.385]]);
      }
      dress(b, head);
    }), pose.lean ?? 0);
  });
}

function fishAt(pen: Pen, x: number, y: number, size: number, color: string, line: string, white: string, mirror = false) {
  pen.at(x, y, size, (p) => {
    p.poly(color, [[-0.3, 0], [-0.52, -0.16], [-0.48, 0], [-0.52, 0.16]], 0.05);
    p.ball(color, 0, 0, 0.38, 0.2, 0, 0.05);
    p.arc(line, 0.04, 0.08, 0, 0.15, -0.9, 0.9);
    p.disc(white, 0.23, -0.05, 0.06);
    p.disc(line, 0.24, -0.05, 0.03);
  }, 0, mirror);
}

// scheme-mode: semantic — bg tints the water, foregrounds for reeds, birds and school things
export const heronFishingSchool: PatternGenerator = {
  name: 'heron-fishing-school',
  displayName: 'Heron Fishing School',
  description:
    'The young herons learn to stand on one leg and to wait. One has fallen asleep, one has caught the hat of the teacher, the frog is the caretaker, and a fish at the back takes notes.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const birdSize = getParam(options, paramDefs, 'birdSize');
    const reedShare = getParam(options, paramDefs, 'reedShare');
    const pupils = getParam(options, paramDefs, 'pupils');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const hues = huesOf(look);
    const { white, line, red, gold, green, leaf, blue, sky, brown, sand, grey, orange } = hues;
    const brights = brightsOf(hues);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.38, 78);
    const [slideX, slideY, firstPose, firstBag] = rolls(forkRand(rand), 4);
    const placeAt = forkPlaces(rand);
    const reedAt = forkPlaces(rand);
    const waveAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [0.78, 1.16];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    const water = night ? lerpColor(bg, single ? pale : blue, 0.24) : lerpColor(lerpColor(sky, white, single ? 0.3 : 0.1), bg, 0.3);
    const depth = lerpColor(water, single ? ink : blue, night ? 0.4 : 0.26);
    const shine = lerpColor(water, night ? pale : white, night ? 0.3 : 0.65);
    pen.flat(water, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const reed = distinct(water, [green, leaf, night ? pale : ink], 50);
    const reed2 = distinct(water, [leaf, green, lerpColor(night ? pale : ink, water, 0.3)], 40);
    const legs = distinct(water, [single ? lerpColor(ink, pale, night ? 0.7 : 0.25) : orange, line, white], 90);
    const kinds = Object.keys(STANCES);
    const coats = single ? [[0.72, 0.4], [0.9, 0.55], [0.56, 0.24]].map((pair) => pair.map((k) => lerpColor(ink, pale, k))) : [[lerpColor(grey, white, 0.45), lerpColor(blue, grey, 0.4)], [white, lerpColor(grey, white, 0.3)], [lerpColor(sand, white, 0.2), lerpColor(brown, sand, 0.3)], [lerpColor(blue, white, 0.5), deep(look, blue, 0.75)]];

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 1.6 < halfY; row++) {
      const base = row * down + offY + 0.5;
      const shift = offX + wrap(row, 2) * across * 0.5;
      // One wave after the other, and the deep water in front of the class
      const from = Math.floor((-halfX - shift) / across) - 2;
      const bank: Dot[] = [];
      for (let i = from * 4; (i / 4) * across + shift < halfX + 1; i++) bank.push([(i / 4) * across + shift, base + 0.035 + (i % 2 ? 0.02 : -0.02)]);
      const low = bank.map(([x, y]): Dot => [x, y + 0.3 + (y - base) * 1.5]).reverse();
      pen.form(depth, (c) => traceSmooth(c, [...bank, ...low]), 0);
      const spots = Array.from({ length: Math.ceil((halfX * 2) / across) + 5 }, (_, i) => from + i);
      // Reeds stand behind everybody
      for (const col of spots) for (let k = 0; k < 5; k++) {
        const mine = rolls(reedAt(row, col, k), 6);
        if (mine[0] > 0.12 + reedShare * 0.75) continue;
        const x = shift + (col + (k + mine[1]) / 5) * across;
        const tall = 0.55 + mine[2] * 0.42;
        const bend = (mine[3] - 0.5) * 0.2;
        const tone = mine[4] < 0.5 ? reed : reed2;
        pen.limb(tone, [[x, base + 0.03], [x + bend * 0.2, base - tall * 0.5], [x + bend, base - tall]], [0.013, 0.012, 0.007], 0);
        pen.limb(tone, [[x, base + 0.03], [x - bend * 0.5 - 0.03, base - tall * 0.35], [x - bend - 0.1, base - tall * 0.62]], [0.012, 0.018, 0.002], 0);
        if (mine[5] < 0.6) pen.limb(brown, [[x + bend * 0.75, base - tall * 0.84], [x + bend * 0.98, base - tall * 0.99]], [0.028, 0.026], 0.012);
      }
      for (const col of spots) {
        const x = shift + col * across;
        if (Math.abs(x) > halfX + 1) continue;
        const own = rolls(placeAt(row, col), 9);
        const place = col + row * 3 + Math.floor(firstPose * 26);
        const turn = wrap(place, 6);
        const teacher = turn === 0;
        const flip = own[0] < 0.16 && !teacher;
        const kind = kinds[wrap(col * 5 + row * 4 + Math.floor(firstPose * 13), 13)];
        // Broken reflections
        for (let k = 0; k < 4; k++) {
          const mine = rolls(waveAt(row, col, k), 3);
          const y = base + 0.08 + k * 0.055;
          pen.line(k % 2 ? shine : lerpColor(depth, white, 0.35), 0.014, [x - 0.12 + mine[0] * 0.08, y], [x + 0.02 + mine[1] * 0.12, y]);
          pen.line(shine, 0.012, [x + 0.3 + mine[2] * 0.1, y + 0.02], [x + 0.4 + mine[1] * 0.12, y + 0.02]);
        }
        for (const r of [0.1, 0.17]) pen.stroke(shine, 0.012, (c) => c.ellipse(x, base + 0.015, r, r * 0.22, 0, 0, TAU));
        const bag = distinct(water, [brights[wrap(col * 2 + row + Math.floor(firstBag * 6), 6)], ...brights, ink], 60);
        if (!teacher && own[1] > pupils) {
          // The place is empty, only the bag is there, on its lily pad
          pen.ball(leaf, x, base + 0.02, 0.24, 0.05);
          pen.box(bag, x - 0.12, base - 0.2, 0.24, 0.19, 0.03);
          pen.flat(deep(look, bag, 0.7), x - 0.12, base - 0.2, 0.24, 0.07, 0.03);
          fishAt(pen, x + 0.01, base - 0.07, 0.15, white, line, white);
        } else {
          const [body, wing] = coats[wrap(teacher ? row : col + row * 2, coats.length)];
          const hat = distinct(water, [red, gold, ink], 60);
          const plumage: Plumage = { body, wing, neck: lerpColor(body, white, 0.6), crest: distinct(body, [line, blue], 90), beak: gold, leg: legs, line, white, red };
          const hatOn = (p: Pen, hx: number, hy: number, lean: number) => p.at(hx, hy, 1, (h) => {
            h.box(hat, -0.09, -0.15, 0.17, 0.14, 0.02);
            h.flat(line, -0.09, -0.06, 0.17, 0.035);
            h.ball(hat, 0, 0, 0.155, 0.024);
          }, lean);
          if (teacher) {
            // The lesson is on the board: fish, wave, patience
            pen.at(x + 0.44, base, 1, (p) => {
              for (const s of [-1, 1]) p.line(brown, 0.024, [s * 0.1, 0.02], [s * 0.05, -0.82]);
              p.box(single ? lerpColor(ink, pale, 0.12) : deep(look, green, 0.5), -0.21, -0.8, 0.42, 0.34, 0.015, 0.03, brown);
              fishAt(p, 0.04, -0.68, 0.24, white, line, white);
              p.curve(white, 0.014, [[-0.15, -0.55], [-0.08, -0.58], [0, -0.54], [0.08, -0.58], [0.15, -0.55]]);
            });
            pen.at(x - 0.14, base, 1.04 * birdSize, (p) => heron(p, plumage, STANCES[own[2] < 0.5 ? 'wait' : 'ask'], (b, [hx, hy]) => {
              b.stroke(line, 0.012, (c) => {
                c.arc(hx + 0.024, hy, 0.045, 0, TAU);
                c.moveTo(hx - 0.02, hy);
                c.lineTo(hx - 0.07, hy - 0.01);
              });
              if (own[3] < 0.6) hatOn(b, hx - 0.01, hy - 0.05, -0.1);
              b.poly(red, [[0.2, -0.56], [0.13, -0.48], [0.18, -0.45], [0.25, -0.53]]);
            }));
          } else {
            const pose = STANCES[kind];
            pen.at(x, base, (0.78 + own[4] * 0.12) * birdSize, (p) => {
              if (kind === 'dive') for (const dx of [-0.13, -0.05, 0.05, 0.13]) p.curve(shine, 0.022, [[0.53 + dx * 0.5, 0.0], [0.53 + dx, -0.12 - (Math.abs(dx) < 0.1 ? 0.05 : 0)], [0.53 + dx * 1.7, -0.05]]);
              heron(p, plumage, pose, (b, [hx, hy]) => {
                const thing = own[5];
                if (kind === 'proud') {
                  // Caught: the teacher's hat
                  hatOn(b, hx + 0.25, hy - 0.02, 0.5);
                  for (const s of [0, 1, 2]) b.disc(shine, hx + 0.22 + s * 0.05, hy + 0.09 + s * 0.05, 0.012, 0.02);
                } else if (kind === 'stretch') {
                  // The frog uses the best place for looking after everybody
                  const f = b.at.bind(b);
                  f(hx - 0.01, hy - 0.06, 0.1, (q) => {
                    q.ball(leaf, 0, -0.35, 0.8, 0.55, 0, 0.12);
                    for (const s of [-1, 1]) {
                      q.ball(leaf, s * 0.42, -0.9, 0.26, 0.26, 0, 0.12);
                      q.disc(white, s * 0.42, -0.92, 0.18);
                      q.disc(line, s * 0.42, -0.9, 0.09);
                    }
                    q.arc(line, 0.12, 0, -0.45, 0.35, 0.3, Math.PI - 0.3);
                    q.box(red, -0.5, -1.4, 0.95, 0.32, 0.1, 0.1);
                  });
                } else if (thing < 0.55) {
                  // School bag with a fish on it
                  b.curve(deep(look, bag, 0.7), 0.022, [[0.15, -0.6], [0.05, -0.5], [-0.09, -0.4]]);
                  b.box(bag, -0.2, -0.45, 0.22, 0.17, 0.025);
                  b.flat(deep(look, bag, 0.72), -0.2, -0.45, 0.22, 0.055, 0.025);
                  fishAt(b, -0.08, -0.34, 0.14, white, line, white);
                } else if (thing < 0.75) {
                  // A slate round the neck, with the homework
                  b.line(line, 0.012, [0.12, -0.6], [0.2, -0.42], [0.25, -0.6]);
                  b.box(line, 0.08, -0.44, 0.24, 0.18, 0.01, 0.024, brown);
                  fishAt(b, 0.21, -0.35, 0.16, white, line, line);
                } else b.limb(bag, [[0.13, -0.6], [0.2, -0.54], [0.29, -0.62]], [0.035]);
                if (kind === 'asleep' && b.pixel > 40) for (const s of [0, 1, 2]) b.stroke(distinct(water, [white, line], 60), 0.012, (c) => c.arc(hx - 0.14 - s * 0.07, hy - 0.12 - s * 0.08, 0.018 + s * 0.012, 0, TAU));
              });
            }, 0, flip);
          }
        }
        // Who looks out of the water in the front row
        if (own[6] < 0.6) {
          const fish = distinct(depth, [brights[wrap(col + row * 2 + 1 + Math.floor(firstBag * 6), 6)], ...brights, white], 70);
          const [fx, fy] = [x + across * 0.5, base + 0.25];
          const notes = own[6] < 0.2;
          pen.at(fx, fy, 1, (p) => {
            const half: Trace = (c) => c.rect(-0.4, -0.6, 0.8, 0.6);
            p.clip(half, () => {
              p.blob(fish, [[-0.08, 0.1], [-0.09, -0.08], [0, -0.2], [0.09, -0.08], [0.08, 0.1]]);
              for (const s of [-1, 1]) {
                p.ball(white, s * 0.042, -0.105, 0.032, 0.036, 0, 0.008, line);
                p.disc(line, s * 0.042 + 0.006, -0.112, 0.016);
              }
              if (notes) p.arc(line, 0.012, 0, -0.055, 0.022, 0.2, Math.PI - 0.2);
              else p.disc(line, 0, -0.045, 0.014);
              p.poly(fish, [[-0.02, -0.18], [0.03, -0.26], [0.05, -0.15]]);
            });
            if (notes) {
              // This one takes notes
              p.box(white, 0.09, -0.15, 0.16, 0.13, 0.01, 0.014, line);
              for (const dy of [-0.11, -0.08, -0.05]) p.line(blue, 0.009, [0.12, dy], [0.2, dy]);
              p.line(gold, 0.022, [0.2, -0.07], [0.28, -0.2]);
              p.line(fish, 0.035, [0.07, -0.03], [0.2, -0.05]);
              p.stroke(line, 0.01, (c) => {
                c.arc(-0.042, -0.105, 0.045, 0, TAU);
                c.moveTo(0.087, -0.105);
                c.arc(0.042, -0.105, 0.045, 0, TAU);
              });
            }
            p.stroke(shine, 0.014, (c) => c.ellipse(0, 0, 0.15, 0.025, 0, 0, TAU));
          }, 0, own[7] < 0.5);
        } else if (own[6] < 0.78) {
          // The caretaker with a broom, on a lily pad
          pen.at(x + across * 0.5, base + 0.24, 0.13, (p) => {
            p.ball(distinct(depth, [leaf, green, white], 60), 0, 0.1, 1.6, 0.34, 0, 0.08);
            p.line(brown, 0.14, [0.95, -1.9], [0.8, -0.3]);
            p.poly(gold, [[0.62, -0.5], [1.0, -0.46], [1.15, 0.05], [0.4, 0.02]], 0.08);
            p.ball(green, 0, -0.45, 0.62, 0.55, 0, 0.08);
            p.ball(white, 0, -0.35, 0.36, 0.38, 0, 0);
            p.limb(green, [[0.4, -0.7], [0.7, -0.75], [0.87, -1.0]], [0.1], 0.06);
            p.ball(green, 0, -1.1, 0.62, 0.42, 0, 0.08);
            for (const s of [-1, 1]) {
              p.ball(green, s * 0.34, -1.48, 0.22, 0.22, 0, 0.08);
              p.disc(white, s * 0.34, -1.5, 0.15);
              p.disc(line, s * 0.34 + 0.03, -1.48, 0.08);
            }
            p.arc(line, 0.08, 0, -1.12, 0.3, 0.3, Math.PI - 0.3);
            p.box(blue, -0.42, -2.0, 0.84, 0.3, [0.14, 0.14, 0, 0], 0.08);
            p.box(blue, 0.1, -1.76, 0.6, 0.1, 0.04, 0.06);
          }, 0, own[7] < 0.5);
        }
      }
    }
    ctx.restore();
  },
};
