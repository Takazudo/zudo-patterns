import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'skeletonSize', label: 'Skeleton Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'hanging', label: 'Hanging', min: 0, max: 1, step: 0.05, defaultValue: 0.45 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Motifs shrink more slowly than the control grows, so they stay readable at its
 * far end. The backing scale is folded in here, so the oversample law is `none`.
 */
const zoomOf = (granularity: number, options: PatternOptions) => (granularity > 1 ? granularity ** 0.68 : granularity) * getOversampleScale(options);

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
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86', '#6d4430'] : tones([0.98, 0.7, 0.84]),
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

const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

/** How far two colours are from each other, 0 to 441 */
function apart(a: string, b: string): number {
  const [[r, g, b1], [r2, g2, b2]] = [hexToRgb(a), hexToRgb(b)];
  return Math.hypot(r - r2, g - g2, b1 - b2);
}

/** The first colour that is easy to tell from `base`, by hue or by brightness */
function distinct(base: string, candidates: readonly string[], far = 105): string {
  return candidates.find((color) => apart(base, color) >= far) ?? contrastingColor(base, candidates);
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
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
    ctx.fill();
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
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
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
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
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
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

// ── People, one unit tall, their feet at y = 0 ─────────

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  /** Trousers, or a skirt whose hem swings */
  skirt: boolean;
  /** Which hair, 0 to 7 */
  style: number;
}

interface Stance {
  hip: Dot;
  neck: Dot;
  /** Knee and ankle: the leg behind, then the leg in front */
  legs: readonly [readonly [Dot, Dot], readonly [Dot, Dot]];
  /** Elbow and hand: the arm behind, then the arm in front */
  arms: readonly [readonly [Dot, Dot], readonly [Dot, Dot]];
  /** Where the face looks: -1 left, 1 right, 0 to us */
  face: number;
  /** How far the skirt swings, and how wide it opens */
  swing?: number;
  flare?: number;
  /** Turns of the two feet; 0 points where the face looks */
  feet?: readonly [number, number];
}

function drawHead(pen: Pen, { skin, hair, style }: Wear, face: number) {
  const { look, pixel } = pen;
  const long = style === 2 || style === 5;
  if (long) {
    const drop = style === 2 ? 0.17 : 0.1;
    for (const side of [-1, 1]) pen.form(hair, (c) => {
      c.moveTo(side * 0.03, -0.06);
      c.lineTo(side * 0.074, -0.03);
      c.bezierCurveTo(side * 0.105, drop * 0.5, side * 0.075, drop * 0.8, side * 0.1, drop);
      c.quadraticCurveTo(side * 0.05, drop * 1.12, side * 0.034, drop * 0.72);
      c.closePath();
    });
  }
  if (style === 3) pen.ball(hair, -face * 0.045, -0.1, 0.038);
  if (style === 6) pen.limb(hair, [[-face * 0.06, -0.03], [-face * 0.12, 0.0], [-face * 0.13, 0.09]], [0.03, 0.034, 0.012]);
  if (style === 4) for (let i = 0; i < 9; i++) pen.ball(hair, Math.cos(i * 0.52 + 2.6) * 0.07, -0.02 + Math.sin(i * 0.52 + 2.6) * 0.075, 0.032);
  pen.ball(skin, 0, 0, 0.066, 0.075);
  if (style === 7) {
    // A beard and a bare crown
    pen.form(hair, (c) => {
      c.moveTo(-0.066, 0.0);
      c.bezierCurveTo(-0.07, 0.12, 0.07, 0.12, 0.066, 0.0);
      c.quadraticCurveTo(face * 0.02, 0.05, -0.066, 0.0);
    });
  } else {
    pen.form(hair, (c) => {
      c.moveTo(-0.07, 0.012 + face * 0.014);
      c.bezierCurveTo(-0.09, -0.105, 0.09, -0.105, 0.07, 0.012 - face * 0.014);
      c.quadraticCurveTo(0.045, -0.036, face * 0.03, -0.034);
      c.quadraticCurveTo(-0.04, -0.03, -0.07, 0.012 + face * 0.014);
    });
  }
  if (pixel < 42) return;
  const fx = face * 0.02;
  for (const side of [-1, 1]) {
    pen.disc(look.ink, fx + side * 0.024, 0.005, 0.0075, 0.0095);
    pen.disc(near(look, 8, 0.6), fx + side * 0.04, 0.026, 0.011, 0.008);
  }
  if (style !== 7) pen.arc(look.ink, 0.0075, fx, 0.026, 0.018, 0.12 * Math.PI, 0.88 * Math.PI);
}

function drawPerson(pen: Pen, wear: Wear, stance: Stance, extra?: { head?: (pen: Pen) => void; torso?: (pen: Pen) => void }) {
  const { skin, top, low, trim, shoe, skirt } = wear;
  const { hip, neck, legs, arms, face, swing = 0, flare = 0.15, feet = [0, 0] } = stance;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  /** A place on the torso: along the spine from neck (0) to hip (1), and across it */
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const way = face < 0 ? -1 : 1;
  const arm = (i: 0 | 1) => {
    const shoulder = at(0.1, (i ? 1 : -1) * (face ? 0.045 * way : 0.075));
    const [elbow, hand] = arms[i];
    pen.limb(skin, [shoulder, elbow, hand], [0.03, 0.025, 0.017]);
    pen.ball(skin, hand[0], hand[1], 0.023, 0.023, 0, pen.rim * 0.7);
    pen.limb(top, [shoulder, elbow, between(elbow, hand, 0.55)], [0.037, 0.032, 0.028]);
  };
  const leg = (i: 0 | 1) => {
    const [knee, ankle] = legs[i];
    const root = at(0.98, (i ? 1 : -1) * 0.03);
    if (skirt) pen.limb(skin, [root, knee, ankle], [0.048, 0.034, 0.021]);
    else pen.limb(low, [root, knee, between(knee, ankle, 0.93)], [0.055, 0.044, 0.034]);
    pen.at(ankle[0], ankle[1], 1, (foot) => foot.form(shoe, (c) => {
      c.moveTo(-0.026, -0.022);
      c.lineTo(0.022, -0.022);
      c.quadraticCurveTo(0.05, 0.004, 0.088, 0.014);
      c.quadraticCurveTo(0.1, 0.034, 0.08, 0.036);
      c.lineTo(-0.03, 0.036);
      c.closePath();
    }), feet[i], way < 0);
  };
  arm(0);
  leg(0);
  leg(1);
  if (skirt) {
    const [a, b] = [at(0.62, -0.064), at(0.62, 0.064)];
    const drop = 0.27;
    const hem = (t: number): Dot => [hip[0] + swing * 0.8 + (t - 0.5) * 2 * flare, hip[1] + drop - Math.abs(swing) * 0.22 * (0.5 + (t - 0.5) * Math.sign(swing || 1)) + Math.sin(t * Math.PI * 5) * 0.012];
    pen.form(low, (c) => {
      c.moveTo(...a);
      c.quadraticCurveTo(hip[0] - 0.09, hip[1] + 0.02, ...hem(0));
      for (let i = 1; i <= 10; i++) c.lineTo(...hem(i / 10));
      c.quadraticCurveTo(hip[0] + 0.09, hip[1] + 0.02, ...b);
      c.closePath();
    });
    pen.curve(trim, 0.016, Array.from({ length: 11 }, (_, i): Dot => between(hem(i / 10), hip, 0.12)));
    if (pen.pixel > 130) for (const t of [0.22, 0.5, 0.78]) pen.line(deep(pen.look, low, 0.3), 0.007, between(hem(t), hip, 0.2), between(hem(t), hip, 0.72));
  }
  pen.limb(skin, [at(0.05, 0), [neck[0] + face * 0.006, neck[1] - 0.035]], [0.026, 0.024]);
  pen.blob(top, [at(0, -0.035), at(0.07, -0.082), at(0.35, -0.076), at(0.66, -0.058), at(1.02, -0.07), at(1.08, 0), at(1.02, 0.07), at(0.66, 0.058), at(0.35, 0.076), at(0.07, 0.082), at(0, 0.035), at(0.03, 0)]);
  if (!skirt) pen.line(trim, 0.014, at(0.98, -0.066), at(0.98, 0.066));
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  if (extra?.torso) pen.at(neck[0], neck[1], 1, extra.torso, axis);
  pen.at(neck[0] + face * 0.012, neck[1] - 0.092, 1, (head) => {
    drawHead(head, wear, face);
    extra?.head?.(head);
  }, axis * 0.6);
  arm(1);
}


// ── Bones: every animal is one unit long and looks to the left ─────────

/** A place on a backbone; `t` runs from the skull (0) to the end of the tail (1) */
interface Joint {
  x: number;
  y: number;
  ux: number;
  uy: number;
  t: number;
  step: number;
}

function jointsOf(path: readonly Dot[], count: number): Joint[] {
  const spots = sampleLimb(path, path.map(() => 0), 10);
  const run = [0];
  for (let i = 1; i < spots.length; i++) run.push(run[i - 1] + Math.hypot(spots[i][0] - spots[i - 1][0], spots[i][1] - spots[i - 1][1]));
  const long = run[run.length - 1];
  let k = 1;
  return Array.from({ length: count }, (_, i) => {
    const t = i / (count - 1);
    while (k < run.length - 1 && run[k] < t * long) k++;
    const [a, b] = [spots[k - 1], spots[k]];
    const part = (t * long - run[k - 1]) / (run[k] - run[k - 1]);
    const size = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return { x: mix(a[0], b[0], part), y: mix(a[1], b[1], part), ux: (b[0] - a[0]) / size, uy: (b[1] - a[1]) / size, t, step: long / (count - 1) };
  });
}

/** Along the backbone, and down from it */
const beside = ({ x, y, ux, uy }: Joint, along: number, down: number): Dot => [x + ux * along - uy * down, y + uy * along + ux * down];

interface Bones {
  pen: Pen;
  bone: string;
  /** Bones on the far side */
  far: string;
  hole: string;
  accent: string;
}

/** Separate vertebrae, each with its spine on top and small bones below the tail */
function backbone({ pen, bone }: Bones, line: readonly Joint[], body: (t: number) => number, up: (t: number) => number, down: (t: number) => number = () => 0, lean = 0.5) {
  pen.form(bone, (c) => {
    for (const joint of line) {
      const { t, step } = joint;
      const [w, h, s] = [body(t), up(t), step];
      const at = (along: number, deep1: number) => beside(joint, along * s, deep1);
      c.moveTo(...at(-0.4, -w));
      c.lineTo(...at(-0.24, -w));
      c.lineTo(...beside(joint, -0.1 * s + lean * h, -w - h));
      c.lineTo(...beside(joint, 0.24 * s + lean * h, -w - h * 0.94));
      c.lineTo(...at(0.2, -w));
      c.lineTo(...at(0.4, -w));
      c.quadraticCurveTo(...at(0.28, 0), ...at(0.4, w));
      c.quadraticCurveTo(...at(0, w * 0.55), ...at(-0.4, w));
      c.quadraticCurveTo(...at(-0.28, 0), ...at(-0.4, -w));
      c.closePath();
      const d = down(t);
      if (d > 0.004) {
        c.moveTo(...at(-0.24, w * 1.15));
        c.lineTo(...at(0.24, w * 1.15));
        c.lineTo(...beside(joint, 0.2 * s + d * 0.4, w * 1.15 + d));
        c.lineTo(...beside(joint, d * 0.4, w * 1.15 + d));
        c.closePath();
      }
    }
  });
}

/** Ribs that swing back from the spine and come forward again, thin at both ends */
function ribs({ pen }: Bones, color: string, line: readonly Joint[], from: number, to: number, long: (u: number) => number, wide: number, shift = 0) {
  pen.form(color, (c) => {
    for (const [i, joint] of line.entries()) {
      if (joint.t < from || joint.t > to || (line.length > 24 && i % 2)) continue;
      const u = (joint.t - from) / (to - from);
      const l = long(u);
      const w = wide * (0.75 + 0.5 * Math.sin(u * Math.PI));
      const at = (along: number, down: number) => beside(joint, along * l + shift, down * l);
      c.moveTo(...beside(joint, shift - w * 0.4, 0));
      c.bezierCurveTo(...beside(joint, shift + l * 0.2 - w * 0.2, l * 0.2), ...beside(joint, shift + l * 0.32 - w * 0.9, l * 0.7), ...at(0.08, 1));
      c.bezierCurveTo(...beside(joint, shift + l * 0.32 + w * 0.9, l * 0.74), ...beside(joint, shift + l * 0.24 + w, l * 0.2), ...beside(joint, shift + w * 0.7, 0));
      c.closePath();
    }
  });
}

function traceBone(c: Ctx, [ax, ay]: Dot, [bx, by]: Dot, w: number, waist = 0.42) {
  const long = Math.hypot(bx - ax, by - ay) || 1;
  const [ux, uy] = [(bx - ax) / long, (by - ay) / long];
  const at = (along: number, side: number): Dot => [ax + ux * along - uy * side, ay + uy * along + ux * side];
  const thin = (w / 2) * waist;
  c.moveTo(...at(0, w / 2));
  c.bezierCurveTo(...at(long * 0.2, thin), ...at(long * 0.8, thin), ...at(long, w / 2));
  c.bezierCurveTo(...at(long + w * 0.55, w * 0.45), ...at(long + w * 0.55, -w * 0.45), ...at(long, -w / 2));
  c.bezierCurveTo(...at(long * 0.8, -thin), ...at(long * 0.2, -thin), ...at(0, -w / 2));
  c.bezierCurveTo(...at(-w * 0.55, -w * 0.45), ...at(-w * 0.55, w * 0.45), ...at(0, w / 2));
  c.closePath();
}

function oval(c: Ctx, x: number, y: number, rx: number, ry = rx, turn = 0) {
  c.moveTo(x + rx * Math.cos(turn), y + rx * Math.sin(turn));
  c.ellipse(x, y, rx, ry, turn, 0, TAU);
}

/** The hand inside a flipper, one unit long: upper arm, forearm, wrist and fingers of many small bones */
function hand({ pen }: Bones, color: string, x: number, y: number, size: number, turn: number, fingers: readonly number[], spread = 0.13) {
  pen.at(x, y, size, (one) => {
    one.form(color, (c) => {
      traceBone(c, [0.04, 0], [0.22, 0], 0.13, 0.7);
      traceBone(c, [0.31, -0.055], [0.47, -0.065], 0.075, 0.6);
      traceBone(c, [0.31, 0.05], [0.46, 0.06], 0.065, 0.6);
      const middle = (fingers.length - 1) / 2;
      for (const [i, count] of fingers.entries()) {
        const angle = (i - middle) * spread;
        const root: Dot = [0.55 + Math.cos(angle) * 0.02, (i - middle) * 0.055];
        oval(c, root[0], root[1], 0.026, 0.024);
        let run = 0.045;
        for (let j = 0; j < count; j++) {
          const part = 0.088 * 0.87 ** j;
          const bend = angle + 0.05 * j;
          oval(c, root[0] + Math.cos(bend) * (run + part / 2), root[1] + Math.sin(bend) * (run + part / 2), part * 0.45, 0.0225 * 0.93 ** j, bend);
          run += part * 1.06;
        }
      }
    });
  }, turn, false, pen.rim / size);
}

function teeth({ pen, bone }: Bones, from: Dot, to: Dot, count: number, high: number, rim = 0.0018) {
  pen.form(bone, (c) => {
    for (let i = 0; i < count; i++) {
      const [x, y] = between(from, to, (i + 0.5) / count);
      const half = (Math.hypot(to[0] - from[0], to[1] - from[1]) / count) * 0.34;
      c.moveTo(x - half, y);
      c.lineTo(x + high * 0.15, y + high);
      c.lineTo(x + half, y);
      c.closePath();
    }
  }, rim);
}

interface Animal {
  /** The living animal, as its shadow falls on the wall */
  shadow: readonly (readonly Dot[])[];
  /** Where the cables hold it */
  hooks: readonly Dot[];
  /** Where guide lines point */
  marks: readonly Dot[];
  /** How far below the middle of the animal the top of a ladder ends */
  ladder: number;
  draw: (b: Bones) => void;
}

const bump = (t: number, middle: number, wide: number) => Math.exp(-(((t - middle) / wide) ** 2));

const BLUE_WHALE: Animal = {
  shadow: [
    [[-0.52, 0.0], [-0.44, -0.07], [-0.28, -0.1], [0, -0.105], [0.22, -0.06], [0.27, -0.09], [0.29, -0.05], [0.42, -0.03], [0.5, -0.04], [0.42, 0.02], [0.24, 0.07], [0, 0.13], [-0.25, 0.15], [-0.46, 0.09]],
    [[0.41, -0.02], [0.5, -0.1], [0.56, -0.1], [0.51, -0.02], [0.56, 0.05], [0.49, 0.04]],
  ],
  hooks: [[-0.34, -0.06], [-0.1, -0.08], [0.14, -0.07], [0.36, -0.02]],
  marks: [[-0.42, 0.075], [-0.02, 0.07], [-0.1, 0.17]],
  ladder: 0.11,
  draw(b) {
    const { pen, bone, far, hole, accent } = b;
    const line = jointsOf([[-0.235, -0.028], [-0.1, -0.05], [0.1, -0.04], [0.3, 0.0], [0.5, -0.01]], 33);
    hand(b, far, -0.17, 0.05, 0.2, 1.9, [4, 6, 6, 4]);
    ribs(b, far, line, 0.03, 0.42, (u) => 0.14 + 0.03 * Math.sin(u * 3) - u * 0.05, 0.008, 0.017);
    ribs(b, bone, line, 0.03, 0.42, (u) => 0.165 + 0.035 * Math.sin(u * 3) - u * 0.07, 0.0125);
    backbone(b, line, (t) => 0.0125 * (1 - t ** 3 * 0.75), (t) => 0.008 + 0.034 * bump(t, 0.5, 0.33) * (1 - t ** 4), (t) => (t > 0.6 ? 0.026 * (1 - t) * 2.3 : 0));
    // Far jaw, baleen, upper jaw, near jaw
    pen.blob(far, [[-0.25, 0.03], [-0.33, 0.066], [-0.42, 0.058], [-0.49, 0.012], [-0.42, 0.04], [-0.33, 0.045]]);
    pen.form(accent, (c) => {
      for (let i = 0; i < 17; i++) {
        const u = i / 16;
        const [x, y] = [mix(-0.3, -0.475, u), mix(0.0, 0.004, u) - Math.sin(u * Math.PI) * 0.022];
        const drop = 0.062 * (1 - u * 0.72);
        c.moveTo(x, y);
        c.lineTo(x + 0.009, y);
        c.lineTo(x + 0.012, y + drop);
        c.lineTo(x + 0.005, y + drop * 0.94);
      }
    }, 0.0014);
    pen.blob(bone, [[-0.225, -0.05], [-0.27, -0.075], [-0.33, -0.062], [-0.42, -0.04], [-0.505, 0.008], [-0.42, -0.012], [-0.34, -0.02], [-0.3, 0.0], [-0.265, 0.028], [-0.225, 0.005]]);
    pen.disc(hole, -0.282, -0.008, 0.015, 0.011);
    pen.curve(far, 0.003, [[-0.29, -0.055], [-0.36, -0.045], [-0.45, -0.018]]);
    pen.blob(bone, [[-0.238, 0.02], [-0.262, 0.05], [-0.34, 0.098], [-0.43, 0.085], [-0.512, 0.016], [-0.43, 0.056], [-0.34, 0.066], [-0.27, 0.022], [-0.255, 0.005]]);
    pen.blob(bone, [[-0.205, 0.015], [-0.15, -0.012], [-0.115, 0.012], [-0.15, 0.052], [-0.17, 0.058]]);
    hand(b, bone, -0.158, 0.056, 0.25, 1.35, [4, 7, 7, 4]);
  },
};

const SPERM_WHALE: Animal = {
  shadow: [
    [[-0.54, -0.1], [-0.42, -0.15], [-0.2, -0.14], [0.05, -0.12], [0.2, -0.1], [0.3, -0.05], [0.45, -0.02], [0.45, 0.02], [0.25, 0.08], [0.02, 0.12], [-0.18, 0.12], [-0.32, 0.075], [-0.52, 0.04]],
    [[-0.26, 0.06], [-0.46, 0.055], [-0.48, 0.085], [-0.28, 0.12]],
    [[0.42, -0.0], [0.52, -0.09], [0.57, -0.07], [0.52, 0.01], [0.58, 0.08], [0.5, 0.06]],
  ],
  hooks: [[-0.2, -0.13], [-0.02, -0.07], [0.18, -0.06], [0.38, -0.01]],
  marks: [[-0.36, 0.0], [0.05, 0.05], [-0.4, 0.075]],
  ladder: 0.11,
  draw(b) {
    const { pen, bone, far, hole } = b;
    const line = jointsOf([[-0.15, -0.015], [0, -0.04], [0.16, -0.03], [0.34, 0.01], [0.51, 0.0]], 29);
    hand(b, far, -0.08, 0.05, 0.16, 1.8, [3, 5, 5, 4]);
    ribs(b, far, line, 0.03, 0.42, (u) => 0.14 + 0.03 * Math.sin(u * 3) - u * 0.05, 0.009, 0.019);
    ribs(b, bone, line, 0.03, 0.42, (u) => 0.165 + 0.035 * Math.sin(u * 3) - u * 0.07, 0.014);
    backbone(b, line, (t) => 0.015 * (1 - t ** 2.5 * 0.78), (t) => 0.01 + 0.036 * bump(t, 0.45, 0.34) * (1 - t ** 4), (t) => (t > 0.58 ? 0.028 * (1 - t) * 2.3 : 0));
    // The jaw hangs a little open
    pen.at(-0.18, 0.055, 1, (jaw) => {
      teeth({ ...b, pen: jaw }, [-0.07, 0.022], [-0.3, 0.01], 15, -0.02);
      jaw.limb(far, [[0, 0], [-0.1, 0.026], [-0.31, 0.012]], [0.012, 0.007, 0.005]);
      jaw.limb(bone, [[0, 0.008], [-0.1, 0.034], [-0.31, 0.018]], [0.017, 0.009, 0.006]);
    }, -0.09);
    pen.blob(bone, [[-0.15, -0.155], [-0.19, -0.135], [-0.225, -0.06], [-0.3, -0.008], [-0.42, 0.012], [-0.51, 0.026], [-0.42, 0.04], [-0.28, 0.046], [-0.2, 0.062], [-0.148, 0.04], [-0.128, -0.04], [-0.13, -0.12]]);
    pen.form(lerpColor(bone, far, 0.55), (c) => {
      c.moveTo(-0.16, -0.135);
      c.quadraticCurveTo(-0.17, -0.02, -0.4, 0.018);
      c.quadraticCurveTo(-0.24, -0.0, -0.2, -0.09);
      c.closePath();
    }, 0);
    pen.disc(hole, -0.198, 0.026, 0.017, 0.012);
    pen.disc(hole, -0.262, 0.012, 0.012, 0.005, 0.15);
    pen.blob(bone, [[-0.115, 0.02], [-0.07, -0.015], [-0.03, 0.01], [-0.06, 0.055], [-0.08, 0.06]]);
    hand(b, bone, -0.068, 0.058, 0.2, 1.3, [4, 6, 6, 4]);
  },
};

const PLESIOSAUR: Animal = {
  shadow: [
    [[-0.52, -0.105], [-0.46, -0.16], [-0.38, -0.15], [-0.24, -0.085], [-0.1, -0.075], [0.08, -0.1], [0.24, -0.075], [0.4, 0.0], [0.52, 0.04], [0.38, 0.055], [0.22, 0.09], [0.04, 0.11], [-0.1, 0.07], [-0.24, 0.0], [-0.38, -0.085], [-0.45, -0.09]],
    [[-0.08, 0.04], [0.0, 0.05], [-0.08, 0.2], [-0.19, 0.25], [-0.16, 0.14]],
    [[0.18, 0.04], [0.26, 0.04], [0.3, 0.17], [0.26, 0.24], [0.2, 0.14]],
  ],
  hooks: [[-0.4, -0.13], [-0.16, -0.05], [0.08, -0.07], [0.32, -0.01]],
  marks: [[-0.29, -0.075], [0.09, 0.08], [-0.13, 0.17]],
  ladder: 0.0,
  draw(b) {
    const { pen, bone, far, hole } = b;
    const line = jointsOf([[-0.425, -0.118], [-0.34, -0.1], [-0.21, -0.035], [-0.07, -0.025], [0.08, -0.05], [0.23, -0.02], [0.38, 0.03], [0.51, 0.045]], 47);
    hand(b, far, -0.02, 0.06, 0.22, 1.25, [5, 8, 8, 6]);
    hand(b, far, 0.23, 0.055, 0.2, 0.85, [5, 7, 7, 6]);
    ribs(b, far, line, 0.41, 0.71, (u) => 0.06 + 0.075 * Math.sin(u * Math.PI), 0.0075, 0.012);
    ribs(b, bone, line, 0.41, 0.71, (u) => 0.068 + 0.082 * Math.sin(u * Math.PI), 0.0105);
    // Belly bones
    pen.stroke(deep(pen.look, bone, 0.5), 0.017, (c) => c.ellipse(0.105, 0.045, 0.125, 0.062, 0, 0.35, Math.PI - 0.3));
    pen.stroke(bone, 0.011, (c) => c.ellipse(0.105, 0.045, 0.125, 0.062, 0, 0.35, Math.PI - 0.3));
    backbone(b, line, (t) => 0.0065 + 0.0065 * bump(t, 0.55, 0.25), (t) => 0.007 + 0.022 * bump(t, 0.56, 0.17), (t) => (t > 0.74 ? 0.016 * (1 - t) * 3 : t < 0.4 ? 0.006 : 0), 0.25);
    teeth(b, [-0.45, -0.112], [-0.512, -0.098], 7, 0.013, 0.0014);
    pen.limb(bone, [[-0.424, -0.098], [-0.46, -0.092], [-0.51, -0.083]], [0.008, 0.0055, 0.004]);
    pen.blob(bone, [[-0.416, -0.135], [-0.445, -0.14], [-0.48, -0.126], [-0.522, -0.103], [-0.51, -0.096], [-0.46, -0.108], [-0.42, -0.104]]);
    pen.disc(hole, -0.462, -0.123, 0.009, 0.007, -0.3);
    pen.disc(hole, -0.434, -0.123, 0.008, 0.006);
    pen.blob(bone, [[-0.05, 0.05], [-0.01, 0.025], [0.03, 0.05], [0.0, 0.082], [-0.035, 0.078]]);
    pen.blob(bone, [[0.18, 0.03], [0.225, 0.02], [0.245, 0.05], [0.21, 0.076], [0.18, 0.062]]);
    hand(b, bone, -0.018, 0.068, 0.26, 2.15, [6, 9, 9, 7], 0.1);
    hand(b, bone, 0.215, 0.066, 0.23, 1.3, [5, 8, 8, 6], 0.1);
  },
};

const MOSASAUR: Animal = {
  shadow: [
    [[-0.53, 0.0], [-0.42, -0.06], [-0.28, -0.08], [-0.08, -0.09], [0.12, -0.09], [0.3, -0.04], [0.42, 0.0], [0.5, -0.06], [0.52, -0.02], [0.47, 0.05], [0.55, 0.15], [0.46, 0.12], [0.36, 0.07], [0.16, 0.07], [-0.05, 0.11], [-0.24, 0.09], [-0.42, 0.055]],
    [[-0.16, 0.06], [-0.08, 0.07], [-0.11, 0.18], [-0.18, 0.19]],
    [[0.13, 0.04], [0.2, 0.04], [0.21, 0.14], [0.15, 0.16]],
  ],
  hooks: [[-0.32, -0.05], [-0.08, -0.05], [0.14, -0.06], [0.36, 0.01]],
  marks: [[-0.44, 0.045], [0.0, 0.05], [0.42, 0.045]],
  ladder: 0.08,
  draw(b) {
    const { pen, bone, far, hole } = b;
    const line = jointsOf([[-0.265, -0.015], [-0.14, -0.025], [0.0, -0.028], [0.14, -0.045], [0.28, -0.015], [0.42, 0.025], [0.475, 0.075], [0.53, 0.14]], 47);
    hand(b, far, -0.13, 0.045, 0.13, 1.1, [4, 5, 5, 4, 3], 0.2);
    hand(b, far, 0.16, 0.015, 0.12, 0.9, [4, 5, 5, 4], 0.2);
    ribs(b, far, line, 0.09, 0.47, (u) => 0.055 + 0.055 * Math.sin(u * 2.6 + 0.4) - u * 0.03, 0.0065, 0.012);
    ribs(b, bone, line, 0.09, 0.47, (u) => 0.06 + 0.06 * Math.sin(u * 2.6 + 0.4) - u * 0.034, 0.0095);
    backbone(b, line, (t) => 0.0105 * (1 - t ** 2 * 0.72), (t) => 0.01 + 0.012 * bump(t, 0.3, 0.3) + 0.018 * bump(t, 0.84, 0.09), (t) => (t > 0.52 ? 0.01 + 0.016 * bump(t, 0.8, 0.12) : 0));
    pen.at(-0.29, 0.02, 1, (jaw) => {
      teeth({ ...b, pen: jaw }, [-0.07, 0.024], [-0.21, 0.012], 11, -0.019);
      jaw.blob(bone, [[0.025, -0.004], [0.01, 0.026], [-0.06, 0.044], [-0.225, 0.02], [-0.22, 0.01], [-0.08, 0.02], [-0.01, 0.0]]);
      jaw.curve(far, 0.0025, [[-0.02, 0.022], [-0.08, 0.032], [-0.2, 0.017]]);
    }, -0.13);
    teeth(b, [-0.36, 0.006], [-0.512, 0.004], 12, 0.021);
    pen.blob(bone, [[-0.255, -0.035], [-0.3, -0.055], [-0.36, -0.045], [-0.44, -0.022], [-0.525, 0.0], [-0.44, 0.012], [-0.35, 0.013], [-0.29, 0.026], [-0.262, 0.012]]);
    pen.disc(hole, -0.342, -0.02, 0.017, 0.013, -0.1);
    pen.disc(hole, -0.292, -0.022, 0.014, 0.009);
    pen.disc(hole, -0.415, -0.013, 0.016, 0.0045, -0.18);
    hand(b, bone, -0.152, 0.045, 0.15, 1.6, [4, 6, 6, 5, 3], 0.2);
    hand(b, bone, 0.145, 0.015, 0.135, 1.4, [4, 5, 5, 4], 0.2);
  },
};

const NARWHAL: Animal = {
  shadow: [
    [[-0.29, 0.0], [-0.26, -0.085], [-0.14, -0.125], [0.08, -0.12], [0.3, -0.06], [0.48, -0.02], [0.47, 0.03], [0.26, 0.09], [0.04, 0.125], [-0.18, 0.11], [-0.27, 0.06]],
    [[0.45, 0.0], [0.53, -0.09], [0.59, -0.08], [0.55, 0.01], [0.59, 0.09], [0.52, 0.08]],
    [[-0.28, 0.01], [-0.62, -0.06], [-0.28, 0.03]],
  ],
  hooks: [[-0.16, -0.06], [0.16, -0.06]],
  marks: [[-0.46, -0.028], [0.05, 0.08]],
  ladder: 0.1,
  draw(b) {
    const { pen, bone, far, hole, accent } = b;
    const line = jointsOf([[-0.12, -0.03], [0.02, -0.055], [0.2, -0.035], [0.38, 0.005], [0.55, 0.0]], 27);
    hand(b, far, -0.06, 0.05, 0.17, 1.8, [3, 4, 4, 3]);
    ribs(b, far, line, 0.03, 0.42, (u) => 0.15 + 0.03 * Math.sin(u * 3) - u * 0.06, 0.0095, 0.021);
    ribs(b, bone, line, 0.03, 0.44, (u) => 0.17 + 0.035 * Math.sin(u * 3) - u * 0.08, 0.0145);
    backbone(b, line, (t) => 0.0165 * (1 - t ** 2.5 * 0.8), (t) => 0.012 + 0.032 * bump(t, 0.45, 0.34) * (1 - t ** 4), (t) => (t > 0.6 ? 0.026 * (1 - t) * 2.3 : 0));
    // The tusk is a long twisted tooth
    const tip: Dot = [-0.66, -0.075];
    pen.poly(bone, [[-0.27, 0.0], tip, [-0.265, 0.028]]);
    for (let i = 1; i < 15; i++) {
      const [x, y] = between([-0.27, 0.014], tip, i / 15.5);
      const w = 0.0135 * (1 - i / 16);
      pen.line(accent, 0.0045, [x - 0.007, y - w], [x + 0.007, y + w]);
    }
    pen.limb(bone, [[-0.125, 0.045], [-0.19, 0.072], [-0.27, 0.052]], [0.016, 0.011, 0.007]);
    pen.blob(bone, [[-0.11, -0.05], [-0.145, -0.085], [-0.2, -0.07], [-0.235, -0.02], [-0.29, -0.006], [-0.3, 0.026], [-0.23, 0.04], [-0.15, 0.045], [-0.11, 0.02]]);
    pen.disc(hole, -0.19, 0.005, 0.02, 0.015);
    pen.disc(hole, -0.215, -0.035, 0.01, 0.014, 0.6);
    pen.blob(bone, [[-0.09, 0.02], [-0.045, -0.015], [0.0, 0.01], [-0.03, 0.055], [-0.055, 0.062]]);
    hand(b, bone, -0.04, 0.06, 0.2, 1.3, [3, 5, 5, 3], 0.18);
  },
};

const ICHTHYOSAUR: Animal = {
  shadow: [
    [[-0.52, 0.04], [-0.32, 0.0], [-0.2, -0.09], [0.0, -0.13], [0.05, -0.2], [0.13, -0.21], [0.12, -0.11], [0.3, -0.04], [0.42, 0.01], [0.42, 0.05], [0.24, 0.09], [0.02, 0.12], [-0.18, 0.09], [-0.32, 0.055]],
    [[0.4, 0.02], [0.48, -0.16], [0.54, -0.18], [0.51, -0.02], [0.56, 0.19], [0.49, 0.17]],
  ],
  hooks: [[-0.12, -0.07], [0.18, -0.06]],
  marks: [[-0.255, 0.0], [0.02, 0.06]],
  ladder: 0.1,
  draw(b) {
    const { pen, bone, far, hole, accent } = b;
    const line = jointsOf([[-0.17, -0.03], [-0.02, -0.065], [0.16, -0.05], [0.34, 0.0], [0.45, 0.05], [0.53, 0.17]], 45);
    hand(b, far, -0.12, 0.06, 0.17, 1.2, [6, 7, 7, 7, 5], 0.05);
    ribs(b, far, line, 0.05, 0.5, (u) => 0.1 + 0.05 * Math.sin(u * 2.8 + 0.2) - u * 0.055, 0.0065, 0.013);
    ribs(b, bone, line, 0.05, 0.5, (u) => 0.112 + 0.06 * Math.sin(u * 2.8 + 0.2) - u * 0.065, 0.0095);
    backbone(b, line, (t) => 0.012 * (1 - t ** 2 * 0.75), (t) => 0.007 + 0.024 * bump(t, 0.32, 0.27), (t) => (t > 0.56 && t < 0.9 ? 0.012 : 0));
    teeth(b, [-0.31, 0.024], [-0.51, 0.036], 16, -0.0, 0.001);
    pen.limb(bone, [[-0.175, 0.055], [-0.28, 0.056], [-0.52, 0.05]], [0.016, 0.01, 0.003]);
    teeth(b, [-0.3, 0.03], [-0.51, 0.036], 17, 0.013, 0.0012);
    pen.blob(bone, [[-0.155, -0.05], [-0.2, -0.075], [-0.265, -0.055], [-0.32, -0.002], [-0.53, 0.032], [-0.53, 0.039], [-0.32, 0.034], [-0.23, 0.044], [-0.16, 0.036]]);
    // The ring of little plates around its huge eye
    pen.disc(hole, -0.248, -0.006, 0.036, 0.034);
    for (let i = 0; i < 12; i++) pen.disc(bone, -0.248 + Math.cos(i * 0.5236) * 0.0265, -0.006 + Math.sin(i * 0.5236) * 0.025, 0.006);
    pen.disc(accent, -0.248, -0.006, 0.011);
    hand(b, bone, -0.13, 0.07, 0.2, 1.55, [6, 8, 8, 8, 5], 0.05);
    hand(b, bone, 0.17, 0.03, 0.12, 1.25, [5, 6, 6, 5], 0.06);
  },
};

/** Seen from below, with its great open shell */
const TURTLE: Animal = {
  shadow: [
    [[-0.27, 0], [-0.22, -0.16], [-0.04, -0.27], [0.17, -0.22], [0.34, -0.08], [0.4, 0], [0.34, 0.08], [0.17, 0.22], [-0.04, 0.27], [-0.22, 0.16]],
    [[-0.24, -0.06], [-0.4, -0.07], [-0.5, -0.02], [-0.5, 0.02], [-0.4, 0.07], [-0.24, 0.06]],
    [[-0.22, -0.14], [-0.1, -0.24], [-0.02, -0.4], [0.1, -0.5], [-0.12, -0.42], [-0.26, -0.26]],
    [[-0.22, 0.14], [-0.1, 0.24], [-0.02, 0.4], [0.1, 0.5], [-0.12, 0.42], [-0.26, 0.26]],
  ],
  hooks: [[-0.14, -0.2], [0.18, -0.2]],
  marks: [[0.06, 0.12], [-0.42, 0.02]],
  ladder: 0.1,
  draw(b) {
    const { pen, bone, far, hole, accent } = b;
    const rimAt = (a: number, k: number): Dot => [0.06 + Math.cos(a) * 0.325 * k + (Math.cos(a) > 0 ? 0.04 * Math.cos(a) ** 6 * k : 0), Math.sin(a) * 0.255 * k * (1 - 0.18 * Math.cos(a))];
    for (const s of [-1, 1]) {
      hand(b, bone, -0.17, s * 0.13, 0.42, s * 1.0, [4, 7, 8, 7, 4], 0.09);
      hand(b, bone, 0.27, s * 0.13, 0.24, s * 0.75, [3, 4, 4, 4], 0.14);
      // Ribs grow out of flat plates
      for (let i = 0; i < 8; i++) {
        const a = Math.PI - 0.5 - i * 0.31;
        const root: Dot = [-0.15 + i * 0.056, s * 0.02];
        const [x, y] = rimAt(a, 0.95);
        const plate = between(root, [x, s * Math.abs(y)], 0.56);
        pen.limb(bone, [root, plate, [x, s * Math.abs(y)]], [0.021, 0.02, 0.006]);
      }
    }
    // The edge is a ring of plates
    pen.form(bone, (c) => {
      for (let i = 0; i < 24; i++) {
        const [a0, a1] = [(i + 0.07) * (TAU / 24), (i + 0.93) * (TAU / 24)];
        c.moveTo(...rimAt(a0, 1.02));
        c.lineTo(...rimAt((a0 + a1) / 2, 1.05));
        c.lineTo(...rimAt(a1, 1.02));
        c.lineTo(...rimAt(a1, 0.92));
        c.lineTo(...rimAt(a0, 0.92));
        c.closePath();
      }
    });
    backbone(b, jointsOf([[-0.32, 0], [0.1, 0], [0.47, 0]], 21), (t) => 0.017 * (1 - t * 0.6), () => 0, () => 0);
    pen.blob(bone, [[-0.31, -0.05], [-0.38, -0.066], [-0.44, -0.046], [-0.505, 0.0], [-0.44, 0.046], [-0.38, 0.066], [-0.31, 0.05], [-0.29, 0]]);
    for (const s of [-1, 1]) {
      pen.disc(hole, -0.425, s * 0.026, 0.017, 0.012, s * -0.4);
      pen.disc(hole, -0.352, s * 0.032, 0.022, 0.013, s * 0.2);
      pen.limb(far, [[-0.17, s * 0.07], [-0.1, s * 0.03]], [0.014, 0.008]);
    }
    pen.disc(accent, -0.488, 0, 0.006);
  },
};

/** A giraffe one unit high; its feet stand at y = 0 */
function drawGiraffe(b: Bones) {
  const { pen, bone, far, hole } = b;
  const leg = (color: string, points: readonly Dot[], blade?: readonly Dot[]) => {
    if (blade) pen.blob(color, blade);
    pen.form(color, (c) => {
      for (let i = 0; i < points.length - 1; i++) traceBone(c, between(points[i], points[i + 1], 0.05), between(points[i], points[i + 1], 0.95), i === 0 ? 0.036 : 0.029, 0.5);
    });
    const [x, y] = points[points.length - 1];
    pen.poly(color, [[x - 0.012, y], [x + 0.012, y], [x + 0.014, 0], [x - 0.026, 0]]);
  };
  leg(far, [[-0.05, -0.47], [-0.01, -0.385], [-0.075, -0.23], [-0.085, -0.03]]);
  leg(far, [[0.23, -0.48], [0.18, -0.36], [0.255, -0.24], [0.235, -0.03]]);
  const back = jointsOf([[-0.115, -0.6], [-0.03, -0.625], [0.1, -0.585], [0.235, -0.52]], 17);
  ribs(b, bone, back, 0.08, 0.7, (u) => 0.16 + 0.045 * Math.sin(u * 3) - u * 0.05, 0.0085);
  backbone(b, back, () => 0.0115, (t) => 0.014 + 0.045 * bump(t, 0.16, 0.2), () => 0);
  backbone(b, jointsOf([[0.255, -0.51], [0.29, -0.46], [0.3, -0.38], [0.295, -0.3]], 11), (t) => 0.007 * (1 - t * 0.6), () => 0);
  // Only seven bones, but what long ones
  const neck = jointsOf([[-0.125, -0.6], [-0.165, -0.68], [-0.2, -0.79], [-0.215, -0.93]], 15);
  for (let i = 0; i < 14; i += 2) {
    const [a, c, d] = [neck[i], neck[i + 1], neck[i + 2]];
    pen.form(bone, (t) => traceBone(t, [mix(a.x, d.x, 0.06), mix(a.y, d.y, 0.06)], [mix(a.x, d.x, 0.92), mix(a.y, d.y, 0.92)], 0.038 - i * 0.0009, 0.62));
    pen.poly(bone, [[c.x + 0.007, c.y - 0.02], [c.x + 0.03, c.y - 0.002], [c.x + 0.009, c.y + 0.02]]);
  }
  pen.blob(bone, [[0.2, -0.535], [0.27, -0.55], [0.275, -0.5], [0.24, -0.46], [0.2, -0.47]]);
  leg(bone, [[-0.105, -0.47], [-0.06, -0.38], [-0.105, -0.225], [-0.105, -0.03]], [[-0.02, -0.625], [0.02, -0.6], [-0.08, -0.46], [-0.115, -0.48], [-0.09, -0.55]]);
  leg(bone, [[0.235, -0.48], [0.165, -0.375], [0.225, -0.23], [0.2, -0.03]]);
  // Long face, two knobs on top
  pen.limb(bone, [[-0.215, -0.92], [-0.25, -0.895], [-0.33, -0.868]], [0.011, 0.0075, 0.005]);
  for (const s of [0, 1]) pen.limb(s ? bone : far, [[-0.225 + s * 0.012, -0.965], [-0.212 + s * 0.016, -1.005]], [0.008, 0.0065]);
  pen.blob(bone, [[-0.195, -0.955], [-0.23, -0.982], [-0.265, -0.955], [-0.335, -0.905], [-0.35, -0.885], [-0.335, -0.878], [-0.26, -0.91], [-0.21, -0.918]]);
  pen.disc(hole, -0.246, -0.944, 0.0125, 0.0105);
  pen.disc(hole, -0.312, -0.905, 0.012, 0.0045, -0.6);
}

// ── People, one unit tall, their feet at y = 0 ─────────

const STAND: Stance = {
  hip: [0, -0.48],
  neck: [0.005, -0.79],
  legs: [[[-0.035, -0.26], [-0.05, -0.036]], [[0.045, -0.26], [0.05, -0.036]]],
  arms: [[[-0.12, -0.64], [-0.1, -0.5]], [[0.13, -0.64], [0.1, -0.5]]],
  face: 1,
};
const POINTING: Stance = { ...STAND, neck: [-0.01, -0.79], arms: [[[-0.12, -0.64], [-0.11, -0.5]], [[0.12, -0.84], [0.24, -1.0]]] };
const WALKING: Stance = {
  hip: [0, -0.48],
  neck: [0.02, -0.79],
  legs: [[[-0.05, -0.27], [-0.15, -0.06]], [[0.08, -0.27], [0.1, -0.036]]],
  arms: [[[-0.1, -0.64], [-0.14, -0.52]], [[0.1, -0.64], [0.19, -0.56]]],
  face: 1,
};

type Dress = (seed: number) => Wear;

interface Scene {
  dress: Dress;
  bones: Omit<Bones, 'pen'>;
  floor: string;
  hues: string[];
  roll: number;
}

function drawBag(pen: Pen, color: string) {
  pen.box(color, -0.17, 0.0, 0.11, 0.17, 0.035);
  pen.line(deep(pen.look, color, 0.4), 0.014, [-0.15, 0.09], [-0.08, 0.09]);
}

/** What happens on the floor, about three units wide */
const SCENES: readonly ((pen: Pen, scene: Scene) => void)[] = [
  // A class holds hands behind its teacher
  (pen, { dress, hues, roll }) => {
    const count = 5;
    drawPerson(pen, dress(0), { ...POINTING, arms: [[[-0.15, -0.66], [-0.27, -0.52]], [[0.1, -0.88], [0.15, -1.06]]] });
    pen.line(pen.look.ink, 0.014, [0.15, -0.98], [0.15, -1.42]);
    pen.form(hues[1], (c) => {
      c.moveTo(0.15, -1.42);
      c.quadraticCurveTo(0.27, -1.42, 0.42, -1.33);
      c.quadraticCurveTo(0.27, -1.3, 0.15, -1.24);
      c.closePath();
    });
    for (let i = count - 1; i >= 0; i--) {
      const x = -0.42 - i * 0.29;
      const up = (i + Math.floor(roll * 5)) % 3 === 0;
      pen.at(x, 0, 0.64 + ((i * 7) % 3) * 0.035, (kid) => drawPerson(kid, dress(i + 1), {
        ...(i % 2 ? WALKING : STAND),
        arms: [[[-0.13, -0.68], [-0.23, -0.62]], up ? [[0.1, -0.86], [0.17, -1.02]] : [[0.12, -0.68], [0.23, -0.62]]],
      }, { torso: (bag) => drawBag(bag, hues[(i + 2) % hues.length]) }));
    }
  },
  // The guard sleeps, and so does the cat
  (pen, { dress, bones, hues }) => {
    const wood = near(pen.look, 28, 0.4);
    for (const x of [-0.2, 0.16]) pen.line(wood, 0.04, [x, -0.4], [x * 1.12, 0]);
    pen.box(wood, -0.26, -0.44, 0.46, 0.06, 0.02);
    pen.box(wood, -0.29, -0.92, 0.055, 0.52, 0.02);
    const guard = { ...dress(3), top: near(pen.look, 225, 0.2), low: near(pen.look, 225, 0.14), trim: hues[0], skirt: false, style: 7, hair: lerpColor(pen.look.pale, pen.look.ink, 0.16) };
    drawPerson(pen, guard, { hip: [-0.12, -0.5], neck: [-0.17, -0.83], legs: [[[0.14, -0.48], [0.2, -0.036]], [[0.17, -0.46], [0.3, -0.036]]], arms: [[[-0.05, -0.62], [0.08, -0.6]], [[-0.02, -0.6], [0.1, -0.58]]], face: 1 }, {
      head: (head) => {
        head.box(guard.top, -0.085, -0.1, 0.17, 0.07, [0.05, 0.05, 0, 0]);
        head.box(hues[0], -0.085, -0.045, 0.17, 0.018, 0);
        head.form(bones.hole, (c) => c.ellipse(0.05, -0.022, 0.085, 0.022, 0, 0, TAU));
      },
    });
    pen.at(0.09, -0.52, 0.3, (cat) => {
      const fur = near(pen.look, 28, 0.62);
      cat.ball(fur, 0, -0.12, 0.42, 0.24);
      cat.ball(fur, 0.28, -0.2, 0.17, 0.15);
      cat.poly(fur, [[0.16, -0.3], [0.2, -0.46], [0.28, -0.34]]);
      cat.poly(fur, [[0.3, -0.34], [0.4, -0.44], [0.42, -0.28]]);
      cat.limb(fur, [[-0.36, -0.1], [-0.1, 0.06], [0.2, -0.02]], [0.06, 0.06, 0.05]);
    }, 0, false, 0.06);
    // Breath
    for (const [i, r] of [0.03, 0.045, 0.065].entries()) pen.ball(pen.look.pale, 0.14 + i * 0.1, -1.05 - i * 0.13, r);
  },
  // A child on its father's shoulders, another with a whale balloon
  (pen, { dress, hues }) => {
    drawPerson(pen, dress(1), { ...STAND, arms: [[[-0.14, -0.7], [-0.07, -0.72]], [[0.14, -0.7], [0.08, -0.72]]] });
    pen.at(0.0, -0.62, 0.56, (kid) => drawPerson(kid, { ...dress(5), skirt: false }, { hip: [0, -0.42], neck: [0, -0.74], legs: [[[-0.09, -0.34], [-0.1, -0.12]], [[0.09, -0.34], [0.1, -0.12]]], arms: [[[-0.13, -0.6], [-0.09, -0.5]], [[0.13, -0.82], [0.27, -0.98]]], face: 1 }));
    pen.at(0.5, 0, 0.62, (kid) => drawPerson(kid, dress(6), { ...STAND, face: -1, arms: [[[-0.12, -0.66], [-0.14, -0.5]], [[0.12, -0.82], [0.13, -0.98]]] }));
    pen.curve(pen.look.pale, 0.01, [[0.58, -0.62], [0.62, -0.9], [0.56, -1.14]]);
    pen.blob(hues[0], [[0.24, -1.26], [0.34, -1.42], [0.56, -1.44], [0.74, -1.3], [0.88, -1.42], [0.94, -1.34], [0.86, -1.24], [0.93, -1.14], [0.8, -1.18], [0.6, -1.12], [0.36, -1.13]]);
    pen.disc(pen.look.ink, 0.36, -1.28, 0.02);
    pen.arc(light(pen.look, hues[0], 0.6), 0.02, 0.5, -1.28, 0.1, Math.PI * 1.1, Math.PI * 1.6);
  },
  // Somebody draws the bones
  (pen, { dress, bones }) => {
    const wood = near(pen.look, 28, 0.5);
    pen.line(wood, 0.028, [0.36, -0.92], [0.22, 0]);
    pen.line(wood, 0.028, [0.4, -0.92], [0.58, 0]);
    pen.box(pen.look.pale, 0.19, -1.0, 0.44, 0.54, 0.015);
    pen.box(wood, 0.17, -0.46, 0.48, 0.035, 0.01);
    pen.at(0.41, -0.72, 0.36, (one) => SPERM_WHALE.draw({ ...bones, pen: one, bone: pen.look.ink, far: near(pen.look, 215, 0.55), hole: pen.look.pale }), 0, false, 0);
    pen.box(wood, -0.27, -0.38, 0.28, 0.05, 0.02);
    for (const x of [-0.23, -0.04]) pen.line(wood, 0.03, [x, -0.34], [x * 1.1, 0]);
    drawPerson(pen, dress(2), { hip: [-0.13, -0.42], neck: [-0.08, -0.75], legs: [[[0.08, -0.4], [0.04, -0.036]], [[0.1, -0.38], [0.12, -0.036]]], arms: [[[-0.02, -0.56], [0.05, -0.5]], [[0.06, -0.6], [0.17, -0.7]]], face: 1 }, {
      head: (head) => {
        head.ball(bones.accent, -0.015, -0.06, 0.09, 0.034, -0.15);
        head.line(bones.accent, 0.014, [-0.015, -0.09], [-0.01, -0.11]);
      },
    });
  },
  // The jaws of a giant shark, with a child in them
  (pen, { dress, bones, hues }) => {
    pen.box(hues[2 % hues.length], -0.62, -0.1, 1.24, 0.1, 0.015);
    const jaw = (c: Ctx) => {
      c.ellipse(0, -0.58, 0.5, 0.48, 0, 0, TAU);
      c.moveTo(0.37, -0.57);
      c.ellipse(0, -0.57, 0.37, 0.36, 0, TAU, 0, true);
    };
    pen.at(0, -0.1, 0.62, (kid) => drawPerson(kid, dress(4), { ...STAND, face: 0, arms: [[[-0.16, -0.86], [-0.25, -1.0]], [[0.16, -0.86], [0.25, -1.0]]] }));
    pen.form(bones.bone, jaw);
    pen.form(bones.bone, (c) => {
      for (let i = 0; i < 22; i++) {
        const a = (i / 22) * TAU;
        const at = (k: number, turn: number): Dot => [Math.cos(a + turn) * 0.37 * k, -0.57 + Math.sin(a + turn) * 0.36 * k];
        c.moveTo(...at(1.03, -0.1));
        c.lineTo(...at(0.74, 0));
        c.lineTo(...at(1.03, 0.1));
        c.closePath();
      }
    }, 0.014);
    drawPerson(pen, dress(7), { ...STAND, hip: [0.98, -0.48], neck: [0.97, -0.79], legs: [[[0.94, -0.26], [0.95, -0.036]], [[1.02, -0.26], [1.02, -0.036]]], arms: [[[0.87, -0.68], [0.83, -0.85]], [[1.06, -0.68], [0.9, -0.84]]], face: -1 });
    pen.box(pen.look.ink, 0.79, -0.95, 0.12, 0.085, 0.015);
    pen.disc(light(pen.look, hues[0], 0.5), 0.81, -0.905, 0.025);
  },
  // An ammonite as big as a cartwheel
  (pen, { dress, bones, hues }) => {
    pen.box(hues[1 % hues.length], -0.42, -0.34, 0.84, 0.34, 0.02);
    pen.flat(light(pen.look, hues[1 % hues.length], 0.35), -0.42, -0.34, 0.84, 0.045, 0.02);
    const stone = lerpColor(bones.bone, near(pen.look, 28, 0.6), 0.5);
    pen.ball(stone, 0, -0.75, 0.42, 0.4);
    pen.stroke(deep(pen.look, stone, 0.6), 0.022, (c) => {
      for (let i = 0; i <= 60; i++) {
        const a = i * 0.29;
        const r = 0.4 * 0.86 ** (a / 1.1);
        c.lineTo(Math.cos(a) * r, -0.75 + Math.sin(a) * r * 0.96);
      }
    });
    pen.stroke(deep(pen.look, stone, 0.4), 0.014, (c) => {
      for (let i = 0; i < 46; i++) {
        const a = i * 0.235;
        const r = 0.4 * 0.86 ** (a / 1.1);
        c.moveTo(Math.cos(a) * r * 0.97, -0.75 + Math.sin(a) * r * 0.93);
        c.lineTo(Math.cos(a + 0.1) * r * 0.52, -0.75 + Math.sin(a + 0.1) * r * 0.5);
      }
    });
    pen.at(0.66, 0, 0.66, (kid) => drawPerson(kid, dress(8), { ...STAND, face: -1, arms: [[[-0.14, -0.7], [-0.27, -0.76]], [[0.12, -0.64], [0.1, -0.5]]] }));
    pen.arc(pen.look.ink, 0.022, 0.42, -0.56, 0.07, 0, TAU);
    pen.disc(withAlpha(light(pen.look, hues[0], 0.6), 0.6), 0.42, -0.56, 0.06);
  },
  // A dog has found just the right thing, the guard comes too late
  (pen, { dress, bones, hues }) => {
    pen.at(0.34, 0, 0.5, (dog) => {
      const fur = near(pen.look, 30, 0.5);
      dog.limb(fur, [[-0.42, -0.42], [-0.62, -0.62], [-0.6, -0.78]], [0.05, 0.04, 0.025]);
      for (const [x, d] of [[-0.36, -0.2], [0.2, 0.22]]) dog.limb(deep(pen.look, fur, 0.3), [[x, -0.36], [x + d * 0.6, -0.2], [x + d, -0.06]], [0.08, 0.055, 0.045]);
      dog.blob(fur, [[-0.48, -0.44], [-0.3, -0.58], [0.1, -0.56], [0.32, -0.62], [0.34, -0.4], [0.1, -0.3], [-0.3, -0.28]]);
      for (const [x, d] of [[-0.3, -0.24], [0.26, 0.26]]) dog.limb(fur, [[x, -0.4], [x + d * 0.5, -0.2], [x + d, -0.03]], [0.08, 0.055, 0.045]);
      dog.blob(fur, [[0.24, -0.72], [0.4, -0.84], [0.54, -0.78], [0.72, -0.66], [0.68, -0.56], [0.46, -0.54], [0.28, -0.56]]);
      dog.blob(deep(pen.look, fur, 0.45), [[0.3, -0.82], [0.22, -0.68], [0.26, -0.52], [0.36, -0.6], [0.4, -0.78]]);
      dog.disc(pen.look.ink, 0.52, -0.71, 0.022);
      dog.form(bones.bone, (c) => traceBone(c, [0.6, -0.4], [0.7, -0.76], 0.16, 0.45));
    }, 0, false, 0.034);
    const guard = { ...dress(9), top: near(pen.look, 225, 0.2), low: near(pen.look, 225, 0.14), trim: hues[0], skirt: false };
    drawPerson(pen, guard, { hip: [-0.5, -0.48], neck: [-0.42, -0.78], legs: [[[-0.6, -0.3], [-0.76, -0.2]], [[-0.38, -0.3], [-0.34, -0.036]]], arms: [[[-0.5, -0.62], [-0.58, -0.5]], [[-0.3, -0.72], [-0.17, -0.76]]], face: 1 }, {
      head: (head) => {
        head.box(guard.top, -0.08, -0.1, 0.16, 0.06, [0.05, 0.05, 0, 0]);
        head.form(pen.look.ink, (c) => c.ellipse(0.05, -0.036, 0.08, 0.018, 0, 0, TAU));
      },
    });
  },
];

const HEROES: readonly Animal[] = [BLUE_WHALE, PLESIOSAUR, SPERM_WHALE, MOSASAUR];
const SMALL: readonly Animal[] = [TURTLE, NARWHAL, ICHTHYOSAUR];

function drawNest(pen: Pen, feather: string, twig: string) {
  const { look } = pen;
  pen.limb(feather, [[-0.2, -0.3], [-0.62, -0.66]], [0.16, 0.08]);
  pen.blob(feather, [[-0.4, -0.3], [-0.2, -0.66], [0.24, -0.78], [0.5, -1.0], [0.8, -0.92], [0.78, -0.62], [0.5, -0.3], [0.1, -0.12]]);
  pen.blob(light(look, feather, 0.45), [[-0.3, -0.4], [0.1, -0.62], [0.3, -0.4], [0.0, -0.22]]);
  pen.poly(near(look, 40, 0.62), [[0.8, -0.86], [1.05, -0.74], [0.78, -0.7]]);
  pen.disc(look.ink, 0.64, -0.82, 0.06);
  pen.form(twig, (c) => {
    c.moveTo(-0.8, -0.3);
    c.bezierCurveTo(-0.7, 0.34, 0.7, 0.34, 0.8, -0.3);
    c.quadraticCurveTo(0, -0.06, -0.8, -0.3);
  });
  for (const [a, b] of [[[-0.95, -0.22], [0.3, 0.1]], [[-0.4, 0.14], [0.95, -0.2]], [[-0.7, -0.02], [0.75, -0.1]]] as const) pen.line(deep(look, twig, 0.5), 0.05, a, b);
}

interface Hung {
  animal: Animal;
  x: number;
  y: number;
  size: number;
  turn: number;
  mirror: boolean;
  phase: number;
}

/** Quiet things under the lower arches; an arch is one unit wide and stands on y = 0 */
const FURNITURE: readonly ((pen: Pen, shade: (by: number) => string, hue: string) => void)[] = [
  // A cabinet of shells and eggs
  (pen, shade) => {
    pen.box(shade(-0.34), -0.27, -0.98, 0.54, 0.98, 0.02);
    for (let i = 0; i < 3; i++) {
      pen.flat(shade(0.03), -0.23, -0.93 + i * 0.3, 0.46, 0.25, 0.01);
      for (let j = 0; j < 3; j++) {
        const [x, y] = [-0.15 + j * 0.15, -0.7 + i * 0.3];
        if ((i + j) % 3 === 0) pen.ball(shade(0.55), x, y - 0.055, 0.04, 0.055, 0, 0.006);
        else if ((i + j) % 3 === 1) {
          pen.ball(shade(0.42), x, y - 0.05, 0.05, 0.05, 0, 0.006);
          pen.arc(shade(-0.2), 0.012, x, y - 0.05, 0.024, 0, 5);
        } else pen.form(shade(0.5), (c) => {
          c.moveTo(x, y);
          c.bezierCurveTo(x - 0.09, y - 0.05, x - 0.05, y - 0.12, x, y - 0.12);
          c.bezierCurveTo(x + 0.05, y - 0.12, x + 0.09, y - 0.05, x, y);
        }, 0.006);
      }
    }
  },
  // A palm in a pot
  (pen, _shade, hue) => {
    const green = near(pen.look, 130, 0.34);
    for (let i = 0; i < 7; i++) {
      const a = -Math.PI / 2 + (i - 3) * 0.42;
      pen.limb(i % 2 ? green : deep(pen.look, green, 0.25), [[0, -0.3], [Math.cos(a) * 0.2, -0.36 + Math.sin(a) * 0.36], [Math.cos(a) * 0.36, -0.34 + Math.sin(a) * 0.4 + Math.abs(i - 3) * 0.05]], [0.02, 0.055, 0.006]);
    }
    pen.poly(toned(pen.look, hue, 0.45), [[-0.13, -0.3], [0.13, -0.3], [0.09, 0], [-0.09, 0]]);
  },
  // A framed picture of a living whale
  (pen, shade, hue) => {
    pen.box(near(pen.look, 40, 0.5), -0.29, -0.92, 0.58, 0.46, 0.012);
    pen.flat(shade(0.45), -0.25, -0.88, 0.5, 0.38);
    pen.blob(toned(pen.look, hue, 0.35), [[-0.2, -0.68], [-0.12, -0.8], [0.04, -0.79], [0.14, -0.7], [0.2, -0.8], [0.22, -0.68], [0.12, -0.61], [-0.1, -0.59]], 0.008);
    pen.curve(shade(0.1), 0.012, [[-0.23, -0.55], [-0.12, -0.57], [0, -0.55], [0.12, -0.57], [0.23, -0.55]]);
  },
  // A door into the next hall
  (pen, shade) => {
    pen.form(shade(-0.38), (c) => {
      c.moveTo(-0.24, 0);
      c.lineTo(-0.24, -0.72);
      c.arc(0, -0.72, 0.24, Math.PI, TAU);
      c.lineTo(0.24, 0);
    }, 0);
    pen.form(shade(0.4), (c) => {
      c.moveTo(-0.19, 0);
      c.lineTo(-0.19, -0.7);
      c.arc(0, -0.7, 0.19, Math.PI, TAU);
      c.lineTo(0.19, 0);
    }, 0);
    pen.at(0.01, -0.44, 0.34, (one) => {
      for (const part of PLESIOSAUR.shadow) one.form(shade(-0.1), (c) => traceSmooth(c, part), 0);
    });
  },
];

/** A cleaner high on a ladder, who reaches for the bones with a feather duster */
function drawCleaner(pen: Pen, high: number, reach: Dot, wear: Wear, duster: string) {
  const { look } = pen;
  const wood = near(look, 28, 0.55);
  const at = (t: number, side: number): Dot => [side * (0.1 + t * 0.09), -high + t * high];
  for (const side of [-1, 1]) pen.line(deep(look, wood, 0.5), 0.05, at(0, side * 0.9), [side * 0.3, 0]);
  for (const side of [-1, 1]) pen.line(wood, 0.036, at(0, side), at(1, side));
  for (let i = 1; i * 0.14 < high; i++) pen.line(wood, 0.03, at((i * 0.14) / high, -1), at((i * 0.14) / high, 1));
  const foot = -high + 0.28;
  pen.at(0, foot, 1, (one) => {
    const hand1: Dot = [reach[0] * 0.3 + 0.05, -0.98];
    drawPerson(one, wear, { hip: [0, -0.48], neck: [0.02, -0.79], legs: [[[-0.05, -0.27], [-0.05, -0.036]], [[0.07, -0.33], [0.05, -0.176]]], arms: [[[-0.1, -0.64], [-0.06, -0.52]], [[0.12, -0.84], hand1]], face: reach[0] < 0 ? -1 : 1 }, {
      head: (head) => head.form(duster, (c) => {
        c.moveTo(-0.08, -0.01);
        c.bezierCurveTo(-0.09, -0.12, 0.09, -0.12, 0.08, -0.01);
        c.quadraticCurveTo(0, -0.06, -0.08, -0.01);
      }),
    });
    const tip: Dot = [reach[0], reach[1] - foot];
    pen.line(wood, 0.022, hand1, tip);
    for (let i = 0; i < 7; i++) {
      const a = Math.atan2(tip[1] - hand1[1], tip[0] - hand1[0]) + (i - 3) * 0.42;
      pen.limb(duster, [tip, [tip[0] + Math.cos(a) * 0.13, tip[1] + Math.sin(a) * 0.13]], [0.026, 0.04], 0.01);
    }
  });
}

// scheme-mode: semantic — bg tints the glass roof, foregrounds for walls and clothes, bones are always the palest tone
export const whaleSkeletonHall: PatternGenerator = {
  name: 'whale-skeleton-hall',
  displayName: 'Whale Skeleton Hall',
  description:
    'Museum halls under iron and glass roofs where great skeletons hang on cables: blue whale, sperm whale, narwhal, sea reptiles and a giant turtle, with a giraffe, school classes, a cleaner on a ladder, sleeping guards and a bird nesting in the ribs.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const skeletonSize = getParam(options, paramDefs, 'skeletonSize');
    const hanging = getParam(options, paramDefs, 'hanging');
    const visitors = getParam(options, paramDefs, 'visitors');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = Math.min(width, height) / granularity;
    const [slideX, slideY, firstHero, firstSmall, firstWall, firstScene] = rolls(forkRand(rand), 6);
    const heroAt = forkPlaces(rand);
    const smallAt = forkPlaces(rand);
    const sceneAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);
    const wrap = (value: number, count: number) => ((value % count) + count) % count;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.003);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = look.single ? [look.brights[0], look.brights[2], look.brights[1]] : look.brights;
    const down = 0.98;
    const bay = 1.24 * skeletonSize;
    const offY = 0.46 + (slideY - 0.5) * 0.12;

    const dressFrom = (roll: number, wall: string): Dress => (seed) => {
      const at = (k: number) => (roll * 97 + seed * 0.618 + k * 0.377) % 1;
      const skin = pick(look.skins, at(1));
      const turn = Math.floor(at(2) * colors.length);
      const cloth = [...colors.slice(turn), ...colors.slice(0, turn), pale, ink];
      const top = distinct(skin, [...cloth.filter((color) => apart(wall, color) >= 60), pale, ink], 95);
      const low = distinct(top, [pick([ink, deep(look, colors[turn], 0.5), near(look, 220, 0.3)], at(3)), pale, ink], 70);
      return { skin, hair: pick(look.hairs, at(4)), top, low, trim: distinct(top, [pale, ink], 90), shoe: ink, skirt: at(5) < 0.4, style: Math.floor(at(6) * 7) };
    };

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const top = ground - down + 0.045;
      if (top > halfY || ground < -halfY - 0.06) continue;
      const hue = colors[wrap(row + Math.floor(firstWall * 7), colors.length)];
      const wall = look.single ? lerpColor(bg, look.night ? pale : ink, look.night ? 0.2 : 0.72) : toned(look, lerpColor(bg, hue, look.night ? 0.42 : 0.8), look.night ? 0.24 : 0.36);
      const shade = (by: number) => lerpColor(wall, by > 0 ? pale : ink, Math.abs(by));
      const iron = shade(-0.55);
      const shift = (slideX - 0.5) * bay + wrap(row, 2) * bay * 0.47;
      const bones = { bone: look.single && !look.night ? pale : lerpColor(pale, near(look, 44, 0.85), 0.18), far: lerpColor(pale, wall, 0.44), hole: shade(-0.45), accent: look.single ? shade(-0.3) : distinct(pale, [...colors.slice(row & 1), ...colors], 110) };
      const balcony = ground - 0.42;

      // The wall: two rows of arches
      pen.flat(wall, -halfX, top - 0.01, halfX * 2, down);
      const arch = bay / 4;
      const [a0, a1] = [Math.floor((-halfX - shift) / arch) - 1, Math.ceil((halfX - shift) / arch) + 1];
      const arcade = (color: string, w: number, from: number, to: number) => pen.form(color, (c) => {
        for (let i = a0; i <= a1; i++) {
          const x = shift + (i + 0.5) * arch;
          c.moveTo(x - w, to);
          c.lineTo(x - w, from + w);
          c.arc(x, from + w, w, Math.PI, TAU);
          c.lineTo(x + w, to);
          c.closePath();
        }
      }, 0);
      arcade(shade(0.09), arch * 0.42, top + 0.14, balcony);
      arcade(shade(-0.09), arch * 0.36, top + 0.155, balcony);
      arcade(shade(0.09), arch * 0.42, balcony + 0.075, ground - 0.1);
      arcade(shade(-0.13), arch * 0.36, balcony + 0.09, ground - 0.1);

      // The glass roof on iron arches
      const glass = look.night ? toned(look, hue, 0.42) : light(look, hue, 0.6);
      const roof = 0.105;
      pen.flat(glass, -halfX, top, halfX * 2, roof);
      pen.stroke(iron, 0.004, (c) => {
        const pane = bay / 14;
        for (let i = Math.floor((-halfX - shift) / pane); i * pane + shift < halfX; i++) {
          c.moveTo(i * pane + shift, top);
          c.lineTo(i * pane + shift, top + roof);
        }
        c.moveTo(-halfX, top + roof * 0.48);
        c.lineTo(halfX, top + roof * 0.48);
      });
      const span = bay / 2;
      for (let i = Math.floor((-halfX - shift) / span) - 1; i * span + shift < halfX; i++) {
        const x = i * span + shift;
        pen.form(wall, (c) => {
          c.moveTo(x, top + roof + 0.002);
          c.lineTo(x, top + roof * 0.72);
          c.quadraticCurveTo(x + span / 2, top - roof * 0.35, x + span, top + roof * 0.72);
          c.lineTo(x + span, top + roof + 0.002);
          c.quadraticCurveTo(x + span / 2, top + roof * 0.06, x, top + roof + 0.002);
        }, 0);
        pen.stroke(iron, 0.009, (c) => {
          c.moveTo(x, top + roof * 0.95);
          c.quadraticCurveTo(x + span / 2, top - roof * 0.12, x + span, top + roof * 0.95);
        });
      }
      pen.flat(iron, -halfX, top + roof - 0.006, halfX * 2, 0.014);

      // What stands in the lower arches
      for (let i = a0; i <= a1; i++) {
        const kind = wrap(i * 3 + row + Math.floor(firstScene * 5), 5);
        pen.at(shift + (i + 0.5) * arch, ground - 0.1, arch, (one) => {
          if (kind < 4) FURNITURE[kind](one, shade, colors[wrap(i, colors.length)]);
        }, 0, wrap(i, 2) > 0, 0.012);
      }

      const [from, to] = [Math.floor((-halfX - shift) / bay) - 1, Math.ceil((halfX - shift) / bay) + 1];
      const beam = top + roof;
      const drop = 0.012 + hanging * 0.1;
      const bays = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const [turnRoll, dx, phase, bird, clean, cleanWear] = rolls(heroAt(row, col), 6);
        const [smallTurn, smallX, smallY, smallPhase] = rolls(smallAt(row, col), 4);
        const serial = col + row * 3;
        const left = shift + col * bay;
        const giraffe = wrap(serial, 2) === 0;
        const hero: Hung = {
          animal: HEROES[wrap(serial + Math.floor(firstHero * HEROES.length), HEROES.length)],
          x: left + bay / 2 + (dx - 0.5) * 0.04,
          y: top + 0.25 + drop,
          size: 0.98 * skeletonSize,
          turn: (turnRoll - 0.5) * hanging * 0.34,
          mirror: turnRoll > 0.5,
          phase,
        };
        const small: Hung = {
          animal: SMALL[wrap(serial * 2 + Math.floor(firstSmall * 3), 3)],
          x: left + (smallX - 0.5) * 0.06,
          y: ground - 0.45 + (smallY - 0.5) * 0.03 + drop * 0.4,
          size: 0.44 * skeletonSize,
          turn: (smallTurn - 0.5) * (0.1 + hanging * 0.35),
          mirror: smallTurn > 0.5,
          phase: smallPhase,
        };
        return { hero, small, giraffe, left, bird, clean, cleanWear, serial };
      });
      // On the wall fall the shadows of the living animals
      for (const { hero, small, giraffe } of bays) for (const { animal, x, y, size, turn, mirror } of giraffe ? [hero] : [hero, small]) pen.at(x + 0.035, y + 0.05, size, (one) => {
        for (const part of animal.shadow) one.form(shade(-0.24), (c) => traceSmooth(c, part), 0);
      }, turn, mirror);

      // People on the balcony, half hidden by its railing
      const seat = 0.13;
      for (let col = Math.floor((-halfX - shift) / seat) - 1; col * seat + shift < halfX + seat; col++) {
        const [there, dx, dressRoll, pose, tall] = rolls(guestAt(row, col), 5);
        if (there > visitors * 0.62) continue;
        const kid = tall < 0.3;
        pen.at(shift + (col + 0.3 + dx * 0.4) * seat, balcony + (kid ? 0.012 : 0.0), kid ? 0.08 : 0.115, (one) => drawPerson(one, dressFrom(dressRoll, wall)(0), pose < 0.45 ? POINTING : STAND), 0, dx < 0.5, 0.024);
      }
      pen.flat(shade(0.2), -halfX, balcony, halfX * 2, 0.026);
      pen.flat(shade(-0.3), -halfX, balcony + 0.026, halfX * 2, 0.008);
      pen.stroke(shade(0.32), 0.0035, (c) => {
        const bar = bay / 60;
        for (let i = Math.floor((-halfX - shift) / bar); i * bar + shift < halfX; i++) {
          c.moveTo(i * bar + shift, balcony - 0.05);
          c.lineTo(i * bar + shift, balcony);
        }
      });
      pen.flat(shade(0.4), -halfX, balcony - 0.056, halfX * 2, 0.009);

      // The floor: slabs in two tones that run towards us
      const floor = shade(look.night ? 0.16 : 0.42);
      pen.flat(floor, -halfX, ground - 0.1, halfX * 2, 0.11);
      const slab = bay / 10;
      pen.form(shade(look.night ? 0.24 : 0.54), (c) => {
        for (let i = Math.floor((-halfX - shift) / slab) - 1; i * slab + shift < halfX + slab; i++) for (const [j, y0, y1] of [[0, 0, 0.034], [1, 0.034, 0.1]]) {
          if (wrap(i + j, 2)) continue;
          const lean = (y: number, k: number) => shift + (i + k) * slab + (shift + (i + k) * slab) * y * 0.9;
          c.moveTo(lean(y0, 0), ground - 0.1 + y0);
          c.lineTo(lean(y0, 1), ground - 0.1 + y0);
          c.lineTo(lean(y1, 1), ground - 0.1 + y1);
          c.lineTo(lean(y1, 0), ground - 0.1 + y1);
          c.closePath();
        }
      }, 0);
      pen.flat(iron, -halfX, ground, halfX * 2, 0.045);
      pen.flat(shade(0.25), -halfX, ground, halfX * 2, 0.007);

      const hang = ({ animal, x, y, size, turn, mirror, phase }: Hung) => {
        const flip = mirror ? -1 : 1;
        const place = ([px, py]: Dot): Dot => [x + (px * flip * Math.cos(turn) - py * Math.sin(turn)) * size, y + (px * flip * Math.sin(turn) + py * Math.cos(turn)) * size];
        for (const hook of animal.hooks) {
          const [hx, hy] = place(hook);
          for (const s of [-1, 1]) pen.line(shade(0.62), 0.0032, [hx + s * 0.03, beam], [hx, hy]);
          pen.disc(iron, hx, hy, 0.007);
        }
        pen.at(x, y, size, (one) => animal.draw({ ...bones, pen: one }), turn, mirror, 0.0034);
        // Guide lines
        for (const [i, mark] of animal.marks.entries()) {
          const [mx, my] = place(mark);
          const [ex, ey] = [mx + ((i + Math.floor(phase * 9)) % 2 ? 0.045 : -0.045), my + 0.06 + (i % 2) * 0.02];
          pen.line(bones.accent, 0.0036, [mx, my], [ex, ey], [ex + Math.sign(ex - mx) * 0.035, ey]);
          pen.ball(bones.accent, mx, my, 0.0055, 0.0055, 0, 0.0025);
          pen.ball(pale, ex + Math.sign(ex - mx) * 0.043, ey, 0.0095, 0.0095, 0, 0.003);
          pen.disc(bones.accent, ex + Math.sign(ex - mx) * 0.043, ey, 0.005);
        }
      };

      for (const { hero, small, giraffe, left, bird, clean, cleanWear, serial } of bays) {
        const tall = 0.6 * Math.min(1.1, skeletonSize);
        const way = small.mirror ? -1 : 1;
        // The neck rises between two great animals
        if (!giraffe) hang(small);
        else pen.at(left + way * 0.25 * tall, ground - 0.05, tall, (one) => {
          one.box(shade(-0.35), -0.21, -0.012, 0.54, 0.065, 0.008);
          one.flat(shade(0.3), -0.21, -0.012, 0.54, 0.014);
          one.at(0, -0.012, 1, (body) => drawGiraffe({ ...bones, pen: body }));
        }, 0, way < 0, 0.0045);

        hang(hero);
        const { x, y, size, turn, mirror } = hero;
        const flip = mirror ? -1 : 1;
        if (bird < 0.75) pen.at(x - flip * 0.06 * size, y + 0.035 * size, 0.05, (one) => drawNest(one, bones.accent, near(look, 28, 0.45)), turn, mirror, 0.05);
        if (clean < 0.35 + visitors * 0.4) {
          const stand = ground - 0.075;
          const person = 0.135;
          const { ladder } = hero.animal;
          const reach: Dot = [flip * 0.35, (y + (ladder - 0.06) * size - stand) / person];
          pen.at(x - flip * 0.3 * size, stand, person, (one) => drawCleaner(one, (stand - y - ladder * size) / person, reach, dressFrom(cleanWear, wall)(2), colors[wrap(serial, colors.length)]), 0, false, 0.022);
        }
      }

      // Visitors on the floor
      const wide = 0.38;
      for (let col = Math.floor((-halfX - shift) / wide) - 1; col * wide + shift < halfX + wide; col++) {
        const [there, dx, dressRoll, side, roll, sizeRoll] = rolls(sceneAt(row, col), 6);
        if (there > 0.25 + visitors * 0.75) continue;
        const kind = wrap(col * 3 + row * 2 + Math.floor(firstScene * SCENES.length), SCENES.length);
        const turn = Math.floor(roll * colors.length);
        const hues = [...colors.slice(turn), ...colors.slice(0, turn)].map((color) => distinct(floor, [color, ...colors, ink], 60));
        pen.at(shift + (col + 0.5 + (dx - 0.5) * 0.12) * wide, ground - 0.02 - sizeRoll * 0.018, 0.145, (one) => SCENES[kind](one, { dress: dressFrom(dressRoll, wall), bones, floor, hues, roll }), 0, side > 0.5, 0.022);
      }
    }
    ctx.restore();
  },
};
