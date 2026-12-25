import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'vaneSize', label: 'Vane Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wind', label: 'Wind', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'rooftops', label: 'Rooftops', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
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


const on = (r: number, turn: number, x = 0, y = 0): Dot => [x + Math.cos(turn) * r, y + Math.sin(turn) * r];
type Trace = (c: Ctx) => void;

const smooth = (...points: Dot[]): Trace => (c) => traceSmooth(c, points);
const corners = (...points: Dot[]): Trace => (c) => {
  points.forEach((point, i) => (i ? c.lineTo(...point) : c.moveTo(...point)));
  c.closePath();
};
const oval = (x: number, y: number, rx: number, ry = rx, turn = 0): Trace => (c) => {
  c.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  c.ellipse(x, y, rx, ry, turn, 0, TAU);
};
const ring = (x: number, y: number, r: number, wide: number): Trace => (c) => {
  c.moveTo(x + r, y);
  c.arc(x, y, r, 0, TAU);
  c.moveTo(x + r - wide, y);
  c.arc(x, y, r - wide, TAU, 0, true);
};
/** A strip with its own half width at each point */
const strip = (points: readonly Dot[], widths: readonly number[]): Trace => (c) => {
  const spots = sampleLimb(points, widths, points.length < 3 ? 1 : 7);
  const last = spots.length - 1;
  const side = (i: number, s: number): Dot => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
    return [spots[i][0] + Math.sin(turn) * spots[i][2] * s, spots[i][1] - Math.cos(turn) * spots[i][2] * s];
  };
  c.moveTo(...side(0, 1));
  for (let i = 1; i <= last; i++) c.lineTo(...side(i, 1));
  for (let i = last; i >= 0; i--) c.lineTo(...side(i, -1));
  c.closePath();
  for (const i of [0, last]) oval(spots[i][0], spots[i][1], spots[i][2])(c);
};
const quad = (...[a, b, c1, d]: Dot[]): Trace => corners(a, b, c1, d);

// ── Cut metal: one unit long, looks right, stands on y = 0 ─────────

class Sheet {
  readonly shapes: Trace[] = [];
  readonly painted: [number, Trace][] = [];
  readonly holes: Trace[] = [];
  readonly slots: [number, Dot[]][] = [];
  add(...traces: Trace[]) {
    this.shapes.push(...traces);
  }
  paint(color: number, ...traces: Trace[]) {
    for (const trace of traces) this.painted.push([color, trace]);
  }
  hole(...traces: Trace[]) {
    this.holes.push(...traces);
  }
  slot(width: number, ...points: Dot[]) {
    this.slots.push([width, points]);
  }
  /** One plate: a dark edge around all of it, a shine across it, and the sky in the holes */
  draw(pen: Pen, metal: string, paints: readonly string[], sky: string) {
    const { look } = pen;
    const edge = deep(look, metal, 0.72);
    const shine = light(look, metal, 0.42);
    const rim = Math.max(0.034, 2.2 / pen.pixel);
    const plate = (traces: readonly Trace[], color: string, glint: string) => {
      for (const trace of traces) pen.stroke(edge, rim, trace);
      for (const trace of traces) pen.form(color, trace, 0);
      for (const trace of traces) pen.clip(trace, () => {
        for (const [x, w] of [[-0.42, 0.09], [-0.27, 0.03], [0.2, 0.12], [0.38, 0.035]]) pen.facet(glint, [x, 0.1], [x + w, 0.1], [x + w + 0.5, -1.1], [x + 0.5, -1.1]);
      });
    };
    pen.at(-0.018, 0.022, 1, (back) => {
      for (const trace of [...this.shapes, ...this.painted.map(([, trace]) => trace)]) {
        back.stroke(edge, rim, trace);
        back.form(edge, trace, 0);
      }
    });
    plate(this.shapes, metal, shine);
    for (const [k, trace] of this.painted) plate([trace], paints[k % paints.length], light(look, paints[k % paints.length], 0.35));
    for (const trace of this.holes) {
      pen.form(sky, trace, 0);
      pen.stroke(edge, 0.012, trace);
    }
    for (const [width, points] of this.slots) {
      if (width * pen.pixel < 0.8) continue;
      pen.curve(edge, width * 1.5, points);
      pen.curve(sky, width * 0.8, points);
    }
  }
}

const legsOf = (s: Sheet, w: number, ...legs: Dot[][]) => {
  for (const leg of legs) s.add(strip(leg, leg.map((_, i) => w * (1 - (i / leg.length) * 0.65))));
};

const FIGURES: readonly ((s: Sheet) => void)[] = [
  // Rooster
  (s) => {
    s.add(
      strip([[-0.1, -0.3], [-0.24, -0.62], [-0.44, -0.68], [-0.56, -0.48]], [0.07, 0.07, 0.05, 0.008]),
      strip([[-0.12, -0.28], [-0.32, -0.5], [-0.47, -0.45], [-0.53, -0.3]], [0.07, 0.06, 0.04, 0.008]),
      strip([[-0.1, -0.24], [-0.28, -0.34], [-0.4, -0.28], [-0.44, -0.16]], [0.07, 0.055, 0.035, 0.008]),
      smooth([0.32, -0.42], [0.22, -0.2], [0.02, -0.11], [-0.16, -0.18], [-0.24, -0.34], [-0.1, -0.4], [0.05, -0.44], [0.13, -0.62], [0.2, -0.74], [0.32, -0.72], [0.33, -0.58]),
      strip([[0.0, -0.14], [0.01, 0]], [0.03, 0.018]),
      strip([[0.1, -0.14], [0.13, 0]], [0.03, 0.018]),
      strip([[-0.05, 0], [0.22, 0]], [0.016, 0.016]),
    );
    s.paint(0, smooth([0.12, -0.74], [0.1, -0.86], [0.17, -0.81], [0.21, -0.91], [0.26, -0.82], [0.34, -0.87], [0.32, -0.75], [0.22, -0.72]), oval(0.33, -0.54, 0.04, 0.062));
    s.paint(1, corners([0.33, -0.7], [0.46, -0.645], [0.33, -0.61]));
    s.hole(oval(0.25, -0.67, 0.026));
    s.slot(0.022, [-0.12, -0.28], [0.0, -0.2], [0.16, -0.26], [0.18, -0.36]);
    s.slot(0.018, [-0.05, -0.31], [0.04, -0.26], [0.12, -0.32]);
  },
  // Ship under full sail
  (s) => {
    for (const [x, y] of [[-0.2, -0.82], [0.1, -0.92], [0.34, -0.66]]) s.add(strip([[x, -0.2], [x, y]], [0.014, 0.01]));
    s.add(strip([[0.34, -0.24], [0.64, -0.42]], [0.016, 0.008]), smooth([-0.5, -0.36], [-0.42, -0.26], [-0.1, -0.22], [0.3, -0.24], [0.5, -0.34], [0.4, -0.1], [0.26, -0.03], [-0.3, -0.03], [-0.42, -0.12]));
    for (const [x, y0, y1, w] of [[-0.2, -0.52, -0.28, 0.15], [-0.2, -0.76, -0.55, 0.11], [0.1, -0.56, -0.28, 0.16], [0.1, -0.84, -0.6, 0.12], [0.34, -0.58, -0.32, 0.1]]) s.paint(2, (c) => {
      c.moveTo(x - w, y0);
      c.lineTo(x + w * 0.8, y0);
      c.quadraticCurveTo(x + w * 0.3, (y0 + y1) / 2, x + w * 0.8, y1);
      c.lineTo(x - w, y1);
      c.quadraticCurveTo(x - w * 1.65, (y0 + y1) / 2, x - w, y0);
      c.closePath();
    });
    s.paint(0, corners([0.1, -0.93], [-0.1, -0.89], [0.1, -0.86]), corners([-0.2, -0.83], [-0.38, -0.79], [-0.2, -0.77]));
    for (const x of [-0.24, -0.08, 0.08, 0.24]) s.hole(oval(x, -0.14, 0.026));
  },
  // Whale
  (s) => {
    s.add(
      smooth([0.5, -0.24], [0.47, -0.42], [0.3, -0.54], [0.04, -0.5], [-0.18, -0.36], [-0.36, -0.28], [-0.4, -0.18], [-0.22, -0.1], [0.04, -0.04], [0.34, -0.05]),
      strip([[-0.3, -0.22], [-0.42, -0.28], [-0.48, -0.44]], [0.09, 0.06, 0.035]),
      smooth([-0.48, -0.4], [-0.6, -0.46], [-0.7, -0.6], [-0.54, -0.58], [-0.48, -0.52], [-0.4, -0.62], [-0.27, -0.63], [-0.38, -0.47]),
    );
    s.paint(1, strip([[0.24, -0.54], [0.23, -0.7], [0.14, -0.79], [0.05, -0.7]], [0.022, 0.026, 0.022, 0.008]), strip([[0.24, -0.6], [0.28, -0.78], [0.38, -0.83], [0.44, -0.74]], [0.02, 0.024, 0.02, 0.008]));
    s.hole(oval(0.32, -0.29, 0.026), smooth([0.08, -0.16], [0.16, -0.12], [0.02, 0.02], [-0.08, -0.02]));
    s.slot(0.022, [0.49, -0.22], [0.36, -0.18], [0.22, -0.22]);
    for (const x of [0.12, 0.22, 0.32]) s.slot(0.014, [x, -0.1], [x + 0.03, -0.05]);
  },
  // Witch's cat on a broom
  (s) => {
    s.add(
      strip([[-0.24, -0.07], [0.62, -0.13]], [0.02, 0.018]),
      strip([[-0.24, -0.44], [-0.42, -0.6], [-0.34, -0.84], [-0.2, -0.86]], [0.05, 0.045, 0.04, 0.02]),
      strip([[0.2, -0.42], [0.04, -0.58], [-0.14, -0.55], [-0.24, -0.36]], [0.08, 0.095, 0.1, 0.09]),
      oval(0.29, -0.47, 0.125, 0.115),
      corners([0.18, -0.52], [0.17, -0.68], [0.28, -0.57]),
      corners([0.3, -0.57], [0.41, -0.67], [0.41, -0.5]),
    );
    legsOf(s, 0.045, [[-0.28, -0.36], [-0.3, -0.2], [-0.24, -0.08]], [[-0.18, -0.36], [-0.17, -0.2], [-0.1, -0.08]], [[0.16, -0.4], [0.1, -0.22], [0.13, -0.1]], [[0.22, -0.38], [0.24, -0.22], [0.27, -0.12]]);
    s.paint(0, smooth([-0.22, -0.13], [-0.4, -0.17], [-0.64, -0.13], [-0.58, -0.05], [-0.66, 0.0], [-0.4, 0.03], [-0.22, -0.02]));
    s.paint(1, corners([0.16, -0.58], [0.24, -0.64], [0.2, -0.86], [0.1, -0.92], [0.28, -0.93], [0.36, -0.62], [0.45, -0.58], [0.3, -0.555]));
    s.hole(oval(0.27, -0.47, 0.022, 0.032), oval(0.36, -0.465, 0.02, 0.03));
    s.slot(0.014, [0.36, -0.42], [0.5, -0.45]);
    s.slot(0.014, [0.36, -0.4], [0.5, -0.38]);
    s.slot(0.016, [-0.3, -0.09], [-0.56, -0.09]);
  },
  // Rider on a high wheel
  (s) => {
    s.add(ring(0.14, -0.29, 0.29, 0.042), ring(-0.4, -0.11, 0.11, 0.036), oval(0.14, -0.29, 0.04));
    for (let i = 0; i < 6; i++) s.add(strip([on(0.27, (i / 6) * Math.PI + 0.2, 0.14, -0.29), on(-0.27, (i / 6) * Math.PI + 0.2, 0.14, -0.29)], [0.008, 0.008]));
    s.add(
      strip([[0.12, -0.62], [-0.04, -0.62], [-0.24, -0.4], [-0.4, -0.12]], [0.022, 0.024, 0.02, 0.016]),
      strip([[0.12, -0.6], [0.14, -0.29]], [0.018, 0.018]),
      strip([[0.16, -0.7], [0.24, -0.72]], [0.016, 0.016]),
    );
    s.paint(2, strip([[-0.02, -0.66], [0.13, -0.56], [0.12, -0.38]], [0.055, 0.045, 0.026]), strip([[0.1, -0.37], [0.2, -0.37]], [0.022, 0.018]));
    s.paint(0, strip([[-0.03, -0.66], [0.02, -0.88]], [0.075, 0.065]), strip([[0.02, -0.88], [0.12, -0.8], [0.2, -0.73]], [0.036, 0.03, 0.024]), strip([[0.0, -0.95], [-0.2, -0.95], [-0.34, -1.01], [-0.46, -0.95]], [0.03, 0.026, 0.024, 0.02]));
    s.add(oval(0.055, -1.04, 0.08), corners([-0.05, -1.09], [0.17, -1.09], [0.17, -1.115], [0.12, -1.12], [0.12, -1.27], [-0.01, -1.27], [-0.01, -1.12], [-0.05, -1.115]));
  },
  // Pig with wings
  (s) => {
    s.add(oval(-0.02, -0.36, 0.33, 0.2), oval(0.3, -0.42, 0.15, 0.14), strip([[0.38, -0.4], [0.49, -0.39]], [0.075, 0.068]), corners([0.2, -0.5], [0.17, -0.67], [0.33, -0.55]));
    legsOf(s, 0.062, [[0.16, -0.24], [0.26, -0.13], [0.36, -0.12]], [[0.06, -0.22], [0.1, -0.09], [0.2, -0.04]], [[-0.2, -0.24], [-0.28, -0.12], [-0.4, -0.1]], [[-0.12, -0.22], [-0.16, -0.08], [-0.27, -0.03]]);
    s.add(strip([[-0.33, -0.4], [-0.43, -0.45], [-0.45, -0.36], [-0.38, -0.36], [-0.42, -0.47], [-0.54, -0.5]], [0.018, 0.016, 0.015, 0.014, 0.012, 0.006]));
    s.paint(1, smooth([0.08, -0.42], [0.08, -0.62], [-0.04, -0.82], [-0.26, -0.96], [-0.24, -0.86], [-0.4, -0.84], [-0.32, -0.75], [-0.42, -0.69], [-0.28, -0.63], [-0.32, -0.55], [-0.14, -0.51], [-0.08, -0.42]));
    s.hole(oval(0.32, -0.46, 0.022), oval(0.46, -0.41, 0.014, 0.022), oval(0.51, -0.4, 0.014, 0.022));
    s.slot(0.016, [-0.02, -0.52], [-0.12, -0.7], [-0.24, -0.78]);
    s.slot(0.016, [0.0, -0.46], [-0.12, -0.57], [-0.24, -0.62]);
    s.slot(0.018, [0.3, -0.33], [0.37, -0.3], [0.42, -0.33]);
  },
  // Galloping horse
  (s) => {
    s.add(strip([[-0.28, -0.42], [0, -0.38], [0.2, -0.42]], [0.12, 0.105, 0.125]), strip([[0.18, -0.44], [0.3, -0.6], [0.36, -0.72]], [0.12, 0.085, 0.06]), strip([[0.35, -0.72], [0.52, -0.61]], [0.066, 0.042]), corners([0.29, -0.75], [0.33, -0.87], [0.38, -0.76]));
    legsOf(s, 0.052, [[0.24, -0.36], [0.43, -0.36], [0.54, -0.22]], [[0.18, -0.34], [0.34, -0.22], [0.27, -0.08]], [[-0.32, -0.38], [-0.4, -0.2], [-0.58, -0.16]], [[-0.26, -0.34], [-0.26, -0.16], [-0.42, -0.04]]);
    s.paint(1, smooth([0.36, -0.8], [0.24, -0.84], [0.12, -0.76], [0.18, -0.74], [0.02, -0.68], [0.1, -0.64], [-0.04, -0.56], [0.1, -0.52], [0.24, -0.6]), smooth([-0.36, -0.5], [-0.5, -0.62], [-0.68, -0.56], [-0.6, -0.5], [-0.72, -0.42], [-0.56, -0.38], [-0.4, -0.42]));
    s.hole(oval(0.41, -0.71, 0.02));
    s.slot(0.018, [0.12, -0.5], [0.12, -0.38], [0.2, -0.32]);
    s.slot(0.018, [-0.18, -0.5], [-0.16, -0.4], [-0.24, -0.32]);
  },
  // Fish
  (s) => {
    s.add(smooth([0.52, -0.33], [0.36, -0.48], [0.1, -0.56], [-0.2, -0.44], [-0.38, -0.36], [-0.38, -0.26], [-0.2, -0.17], [0.1, -0.08], [0.38, -0.18]));
    s.paint(1, smooth([-0.34, -0.31], [-0.48, -0.42], [-0.64, -0.6], [-0.58, -0.32], [-0.64, -0.06], [-0.48, -0.2]), smooth([0.2, -0.53], [0.06, -0.72], [-0.2, -0.68], [-0.16, -0.46], [0.04, -0.52]), smooth([0.12, -0.1], [0.02, 0.03], [-0.14, 0.0], [-0.08, -0.13]));
    s.hole(oval(0.35, -0.36, 0.034));
    s.slot(0.018, [0.22, -0.5], [0.16, -0.32], [0.23, -0.14]);
    for (const [x, y] of [[0.04, -0.42], [0.04, -0.3], [0.04, -0.18], [-0.1, -0.36], [-0.1, -0.24], [-0.24, -0.3]]) s.slot(0.018, [x + 0.05, y - 0.05], [x - 0.02, y], [x + 0.05, y + 0.05]);
    s.slot(0.016, [0.5, -0.31], [0.4, -0.27]);
  },
  // Wild goose
  (s) => {
    s.add(smooth([-0.4, -0.34], [-0.2, -0.44], [0.08, -0.46], [0.24, -0.4], [0.14, -0.28], [-0.12, -0.24], [-0.34, -0.27], [-0.58, -0.24], [-0.56, -0.36]), strip([[0.14, -0.38], [0.32, -0.42], [0.46, -0.54]], [0.07, 0.042, 0.036]), oval(0.5, -0.57, 0.06, 0.052));
    s.paint(2, smooth([0.12, -0.4], [0.1, -0.62], [-0.06, -0.84], [-0.3, -0.98], [-0.26, -0.86], [-0.42, -0.84], [-0.33, -0.74], [-0.44, -0.68], [-0.3, -0.62], [-0.34, -0.52], [-0.14, -0.4]), smooth([0.06, -0.32], [0.04, -0.16], [-0.12, 0.0], [-0.3, 0.05], [-0.26, -0.04], [-0.34, -0.1], [-0.2, -0.16], [-0.14, -0.3]));
    s.paint(0, corners([0.54, -0.6], [0.68, -0.555], [0.54, -0.53]));
    s.hole(oval(0.51, -0.585, 0.014));
    s.slot(0.016, [-0.02, -0.5], [-0.12, -0.7], [-0.26, -0.82]);
    s.slot(0.016, [-0.02, -0.44], [-0.14, -0.57], [-0.27, -0.66]);
  },
  // Fox
  (s) => {
    s.add(strip([[-0.22, -0.34], [0, -0.35], [0.18, -0.38]], [0.1, 0.085, 0.1]), corners([0.2, -0.5], [0.22, -0.7], [0.32, -0.57], [0.4, -0.67], [0.42, -0.5], [0.58, -0.38], [0.44, -0.35], [0.28, -0.33], [0.16, -0.36]));
    legsOf(s, 0.045, [[0.2, -0.33], [0.36, -0.24], [0.48, -0.12]], [[0.14, -0.32], [0.24, -0.18], [0.32, -0.05]], [[-0.24, -0.3], [-0.34, -0.18], [-0.48, -0.1]], [[-0.2, -0.3], [-0.2, -0.16], [-0.32, -0.04]]);
    s.add(smooth([-0.24, -0.38], [-0.38, -0.52], [-0.58, -0.56], [-0.66, -0.46], [-0.52, -0.36], [-0.34, -0.32]));
    s.paint(2, smooth([-0.56, -0.57], [-0.72, -0.5], [-0.8, -0.4], [-0.66, -0.41], [-0.54, -0.44]), corners([0.42, -0.42], [0.58, -0.38], [0.44, -0.35], [0.28, -0.33], [0.32, -0.4]));
    s.hole(oval(0.38, -0.48, 0.02));
    s.slot(0.018, [0.08, -0.45], [0.08, -0.35], [0.16, -0.28]);
  },
  // Dragon
  (s) => {
    s.add(strip([[0.4, -0.66], [0.3, -0.72], [0.2, -0.56], [0.24, -0.34], [0.06, -0.18], [-0.12, -0.3], [-0.28, -0.42], [-0.42, -0.24], [-0.6, -0.2]], [0.05, 0.06, 0.075, 0.1, 0.11, 0.085, 0.06, 0.036, 0.01]), smooth([0.28, -0.76], [0.42, -0.79], [0.6, -0.71], [0.58, -0.63], [0.42, -0.58], [0.3, -0.62]), corners([0.3, -0.75], [0.16, -0.9], [0.36, -0.77]), corners([-0.56, -0.2], [-0.62, -0.3], [-0.76, -0.17], [-0.6, -0.1]));
    legsOf(s, 0.045, [[0.2, -0.2], [0.3, -0.12], [0.26, 0]], [[-0.02, -0.16], [0.02, -0.06], [-0.04, 0]]);
    s.paint(1, smooth([0.12, -0.38], [0.06, -0.6], [-0.12, -0.86], [-0.34, -0.94], [-0.3, -0.76], [-0.42, -0.68], [-0.28, -0.62], [-0.32, -0.5], [-0.14, -0.48], [-0.08, -0.36]));
    s.paint(0, smooth([0.6, -0.69], [0.74, -0.8], [0.84, -0.74], [0.94, -0.76], [0.86, -0.66], [0.92, -0.58], [0.78, -0.6], [0.7, -0.56], [0.59, -0.65]));
    s.hole(oval(0.42, -0.71, 0.022));
    s.slot(0.016, [0.04, -0.46], [-0.08, -0.68], [-0.24, -0.82]);
    s.slot(0.016, [0.04, -0.42], [-0.12, -0.54], [-0.26, -0.6]);
    for (const [x, y] of [[0.26, -0.44], [0.22, -0.3], [0.08, -0.2]]) s.slot(0.016, [x - 0.05, y - 0.02], [x + 0.03, y + 0.05]);
  },
  // Steam engine
  (s) => {
    s.add(strip([[-0.52, -0.02], [0.52, -0.02]], [0.012, 0.012]), corners([-0.46, -0.2], [-0.46, -0.66], [-0.5, -0.66], [-0.5, -0.72], [-0.12, -0.72], [-0.12, -0.66], [-0.16, -0.66], [-0.16, -0.2]), corners([-0.2, -0.2], [-0.2, -0.5], [0.36, -0.5], [0.4, -0.45], [0.4, -0.2]), corners([0.36, -0.2], [0.56, -0.04], [0.32, -0.04]));
    s.paint(1, corners([0.22, -0.49], [0.2, -0.7], [0.16, -0.76], [0.38, -0.76], [0.34, -0.7], [0.32, -0.49]), oval(0.03, -0.51, 0.06, 0.07));
    s.paint(0, ring(-0.28, -0.13, 0.13, 0.04), ring(0.0, -0.13, 0.13, 0.04), ring(0.24, -0.1, 0.095, 0.034));
    s.add(oval(-0.28, -0.13, 0.03), oval(0, -0.13, 0.03), oval(0.24, -0.1, 0.026), strip([[-0.28, -0.13], [0.0, -0.13]], [0.013, 0.013]));
    s.paint(2, oval(0.14, -0.88, 0.075), oval(0.0, -0.95, 0.095), oval(-0.2, -0.96, 0.11), oval(-0.42, -0.9, 0.09));
    s.hole(corners([-0.4, -0.6], [-0.22, -0.6], [-0.22, -0.42], [-0.4, -0.42]));
    for (const x of [-0.06, 0.12, 0.3]) s.slot(0.016, [x, -0.48], [x, -0.24]);
  },
  // Dachshund
  (s) => {
    s.add(strip([[-0.44, -0.2], [0, -0.17], [0.32, -0.22]], [0.105, 0.095, 0.115]), strip([[0.33, -0.24], [0.43, -0.4]], [0.09, 0.07]), oval(0.46, -0.43, 0.105, 0.09), strip([[0.48, -0.42], [0.72, -0.36]], [0.064, 0.034]), strip([[-0.5, -0.24], [-0.62, -0.38], [-0.68, -0.54]], [0.042, 0.026, 0.01]));
    legsOf(s, 0.052, [[0.36, -0.16], [0.4, -0.02], [0.45, -0.01]], [[0.24, -0.14], [0.24, -0.02], [0.3, -0.01]], [[-0.44, -0.14], [-0.44, -0.02], [-0.38, -0.01]], [[-0.32, -0.12], [-0.3, -0.02], [-0.24, -0.01]]);
    s.paint(0, quad([-0.24, -0.295], [0.18, -0.29], [0.19, -0.07], [-0.24, -0.075]));
    s.paint(1, strip([[0.42, -0.47], [0.3, -0.55], [0.16, -0.5]], [0.038, 0.058, 0.042]));
    s.hole(oval(0.51, -0.46, 0.02), oval(0.71, -0.37, 0.018));
    for (const x of [-0.14, -0.03, 0.08]) s.slot(0.018, [x, -0.275], [x, -0.09]);
  },
  // Leaping hare
  (s) => {
    s.add(strip([[-0.3, -0.36], [-0.06, -0.46], [0.16, -0.42]], [0.14, 0.13, 0.1]), oval(0.32, -0.52, 0.12, 0.095, 0.3), strip([[0.26, -0.58], [0.08, -0.72], [-0.12, -0.78]], [0.034, 0.05, 0.012]), strip([[0.3, -0.6], [0.16, -0.8], [-0.02, -0.92]], [0.034, 0.048, 0.012]), oval(-0.45, -0.42, 0.06));
    legsOf(s, 0.05, [[0.16, -0.38], [0.36, -0.32], [0.54, -0.32]], [[0.12, -0.36], [0.3, -0.24], [0.46, -0.2]], [[-0.34, -0.3], [-0.26, -0.18], [-0.48, -0.1], [-0.64, -0.12]], [[-0.26, -0.28], [-0.14, -0.16], [-0.34, -0.04], [-0.5, -0.03]]);
    s.hole(oval(0.36, -0.55, 0.022));
    s.slot(0.02, [-0.16, -0.5], [-0.14, -0.36], [-0.26, -0.26], [-0.4, -0.3]);
    s.slot(0.014, [0.4, -0.48], [0.52, -0.44]);
    s.slot(0.014, [0.4, -0.5], [0.53, -0.5]);
  },
  // Snail
  (s) => {
    s.add(smooth([-0.62, -0.02], [-0.4, -0.12], [0.0, -0.14], [0.2, -0.16], [0.3, -0.36], [0.42, -0.46], [0.54, -0.38], [0.48, -0.16], [0.36, -0.02], [0, 0]), strip([[0.42, -0.42], [0.46, -0.62]], [0.02, 0.014]), strip([[0.48, -0.42], [0.6, -0.58]], [0.02, 0.014]), oval(0.46, -0.64, 0.03), oval(0.615, -0.6, 0.03));
    s.paint(0, oval(-0.08, -0.4, 0.33, 0.31));
    s.slot(0.026, ...Array.from({ length: 22 }, (_, i) => on(0.03 + i * 0.0112, i * 0.72, -0.08, -0.4)));
    s.slot(0.016, [0.52, -0.28], [0.46, -0.24], [0.42, -0.27]);
  },
  // Stag
  (s) => {
    s.add(strip([[-0.26, -0.42], [0, -0.42], [0.18, -0.45]], [0.115, 0.1, 0.115]), strip([[0.18, -0.48], [0.28, -0.66]], [0.09, 0.055]), strip([[0.28, -0.69], [0.45, -0.63]], [0.06, 0.036]), strip([[0.24, -0.7], [0.12, -0.72]], [0.026, 0.01]), corners([-0.34, -0.5], [-0.46, -0.56], [-0.38, -0.42]));
    legsOf(s, 0.045, [[0.2, -0.38], [0.36, -0.32], [0.32, -0.16]], [[0.14, -0.38], [0.14, -0.18], [0.12, 0]], [[-0.28, -0.38], [-0.32, -0.2], [-0.28, 0]], [[-0.2, -0.36], [-0.18, -0.2], [-0.12, 0]]);
    for (const k of [0, 1]) {
      const x = 0.27 + k * 0.06;
      s.paint(1, strip([[x, -0.73], [x - 0.12 + k * 0.1, -0.9], [x - 0.02 + k * 0.12, -1.08]], [0.02, 0.02, 0.008]), strip([[x - 0.1 + k * 0.08, -0.86], [x - 0.24 + k * 0.32, -0.94], [x - 0.24 + k * 0.36, -1.03]], [0.016, 0.014, 0.006]), strip([[x - 0.08 + k * 0.09, -0.97], [x - 0.17 + k * 0.24, -1.05]], [0.014, 0.006]));
    }
    s.hole(oval(0.33, -0.7, 0.02));
    s.slot(0.018, [0.08, -0.52], [0.09, -0.42], [0.17, -0.37]);
  },
  // Walker with an umbrella
  (s) => {
    s.add(strip([[0.1, -0.52], [0.4, -0.66]], [0.012, 0.012]));
    s.paint(1, (c) => {
      c.moveTo(0.16, -1.02);
      c.bezierCurveTo(0.5, -1.0, 0.68, -0.64, 0.5, -0.32);
      c.quadraticCurveTo(0.45, -0.44, 0.39, -0.47);
      c.quadraticCurveTo(0.41, -0.6, 0.33, -0.7);
      c.quadraticCurveTo(0.29, -0.84, 0.21, -0.86);
      c.quadraticCurveTo(0.22, -0.96, 0.16, -1.02);
      c.closePath();
    });
    legsOf(s, 0.048, [[-0.06, -0.32], [0.08, -0.2], [0.12, -0.02]], [[-0.12, -0.32], [-0.22, -0.17], [-0.38, -0.06]]);
    s.add(strip([[0.1, -0.015], [0.2, -0.015]], [0.028, 0.02]), strip([[-0.4, -0.06], [-0.34, 0.0]], [0.026, 0.018]));
    s.paint(0, smooth([0.02, -0.72], [0.1, -0.6], [0.06, -0.42], [0.04, -0.26], [-0.16, -0.24], [-0.38, -0.32], [-0.52, -0.28], [-0.36, -0.44], [-0.14, -0.62], [-0.08, -0.72]), strip([[-0.04, -0.66], [0.06, -0.54], [0.18, -0.55]], [0.042, 0.034, 0.024]));
    s.add(oval(0.02, -0.81, 0.085), corners([-0.1, -0.86], [0.13, -0.83], [0.12, -0.87], [0.08, -0.88], [0.09, -0.98], [-0.05, -0.99], [-0.06, -0.89], [-0.1, -0.89]));
    s.slot(0.014, [0.45, -0.8], [0.36, -0.68]);
    s.slot(0.014, [0.53, -0.58], [0.42, -0.5]);
  },
  // Double-decker plane
  (s) => {
    s.add(smooth([0.44, -0.44], [0.4, -0.55], [0.1, -0.58], [-0.24, -0.5], [-0.52, -0.44], [-0.5, -0.36], [-0.2, -0.3], [0.2, -0.28], [0.42, -0.34]), corners([-0.36, -0.46], [-0.52, -0.7], [-0.62, -0.68], [-0.54, -0.42]), strip([[0.18, -0.3], [0.24, -0.1]], [0.016, 0.016]), strip([[0.02, -0.3], [-0.02, -0.1]], [0.016, 0.016]), ring(0.2, -0.08, 0.075, 0.035), ring(0.0, -0.08, 0.075, 0.035));
    for (const x of [0.02, 0.24]) s.add(strip([[x, -0.36], [x + 0.03, -0.8]], [0.012, 0.012]));
    s.paint(0, strip([[-0.1, -0.8], [0.38, -0.83]], [0.034, 0.028]), strip([[-0.14, -0.36], [0.32, -0.38]], [0.034, 0.028]));
    s.add(oval(-0.12, -0.6, 0.066), strip([[-0.14, -0.54], [-0.28, -0.6], [-0.42, -0.57]], [0.024, 0.02, 0.014]));
    s.paint(1, strip([[0.47, -0.7], [0.49, -0.44], [0.47, -0.18]], [0.014, 0.026, 0.014]), oval(0.48, -0.44, 0.04));
    s.hole(oval(-0.36, -0.42, 0.034));
  },
];

const ORNAMENTS: readonly ((c: Ctx) => void)[] = [
  oval(0, 0, 0.42),
  corners([0, -0.62], [0.5, 0], [0, 0.62], [-0.5, 0]),
  smooth([-0.5, 0], [0.0, -0.42], [0.85, 0], [0.0, 0.42]),
  (c) => {
    for (const [x, y] of [[0.42, 0], [0, -0.36], [0, 0.36]] as const) oval(x, y, 0.34)(c);
  },
  (c) => {
    c.moveTo(-0.5, 0);
    c.bezierCurveTo(-0.1, -0.9, 0.75, -0.6, 0.35, 0);
    c.bezierCurveTo(0.75, 0.6, -0.1, 0.9, -0.5, 0);
    c.closePath();
  },
  ring(0.1, 0, 0.46, 0.2),
];

/** Rod, cross of arms, arrow and figure; stands on y = 0 and points right */
function drawVane(pen: Pen, figure: number, metal: string, paints: readonly string[], sky: string, roll: number, astray: boolean) {
  const { look } = pen;
  const iron = distinct(sky, [deep(look, metal, 0.5), look.ink, look.pale], 100);
  const gold = paints[1];
  const [arms, bar] = [-0.24, -0.5];
  const rodAt = (y0: number, y1: number, w: number) => pen.form(iron, (c) => c.rect(-w / 2, y0, w, y1 - y0), 0.014);
  const turn = 0.32 + ((roll * 7) % 1) * 0.36;
  const [first, second] = [Math.floor(roll * ORNAMENTS.length), Math.floor(((roll * 13) % 1) * ORNAMENTS.length)];
  const arm = (k: number) => {
    const a = turn + (k * Math.PI) / 2;
    const [x, y] = [Math.cos(a) * 0.4, Math.sin(a) * 0.15];
    pen.line(iron, 0.034, [0, arms], [x, arms + y]);
    pen.at(x * 1.1, arms + y * 1.1, 0.085 + Math.sin(a) * 0.012, (one) => one.form(k % 2 ? metal : gold, ORNAMENTS[k % 2 ? second : first], 0.22), Math.atan2(y, x));
  };
  // Two arms go away from us, two come nearer
  arm(2);
  arm(3);
  rodAt(-0.5, 0.02, 0.042);
  // Scrolls between the rod and its foot
  for (const s of [-1, 1]) pen.curve(iron, 0.022, [[0, -0.15], [s * 0.1, -0.13], [s * 0.13, -0.05], [s * 0.07, -0.03], [s * 0.06, -0.08]]);
  pen.ball(gold, 0, -0.32, 0.055, 0.055, 0, 0.02);
  pen.ball(metal, 0, 0, 0.075, 0.05, 0, 0.02);
  arm(0);
  arm(1);
  pen.ball(iron, 0, arms, 0.045, 0.045, 0, 0.014);
  pen.disc(light(look, gold, 0.6), -0.018, -0.335, 0.016);
  pen.at(0, bar, 1, (top) => {
    const s = new Sheet();
    // The arrow: its tip looks for the wind
    s.add(strip([[-0.6, 0.035], [0.62, 0.035]], [0.018, 0.018]));
    s.paint(1, corners([0.8, 0.035], [0.58, -0.055], [0.63, 0.035], [0.58, 0.125]), corners([-0.76, -0.06], [-0.56, -0.06], [-0.48, 0.035], [-0.56, 0.13], [-0.76, 0.13], [-0.66, 0.035]));
    s.draw(top, metal, paints, sky);
    const plate = new Sheet();
    FIGURES[figure](plate);
    plate.draw(top, metal, paints, sky);
  }, astray ? 0 : Math.sin(roll * 40) * 0.025, astray);
}

// ── Roofs: top at y = 0, `h` down to the bottom of the row ─────────

/** Rows of tiles inside a roof */
function tiles(pen: Pen, trace: Trace, color: string, other: string, x0: number, y0: number, x1: number, y1: number, kind: number) {
  const { look } = pen;
  pen.form(color, trace, 0.006);
  const step = 0.024;
  const line = deep(look, color, 0.32);
  pen.clip(trace, () => {
    const [cols, rows] = [Math.ceil((x1 - x0) / step) + 1, Math.ceil((y1 - y0) / (step * 0.8)) + 1];
    if (kind === 1) {
      pen.stroke(line, 0.0036, (c) => {
        for (let i = 0; i <= cols; i++) {
          c.moveTo(x0 + i * step, y0);
          c.lineTo(x0 + i * step, y1);
        }
      });
      return;
    }
    const spots = (visit: (x: number, y: number, i: number, j: number) => void) => {
      for (let j = 0; j < rows; j++) for (let i = -1; i < cols; i++) visit(x0 + (i + (j % 2) / 2) * step, y0 + j * step * 0.8, i, j);
    };
    pen.form(other, (c) => spots((x, y, i, j) => {
      if (kind === 3 ? (i + Math.floor(j / 2)) % 4 === 0 : j % 5 === 2) c.rect(x, y, step, step * 0.8);
    }), 0);
    pen.stroke(line, 0.0034, (c) => spots((x, y) => {
      if (kind === 0 || kind === 3) {
        c.moveTo(x, y);
        c.bezierCurveTo(x, y + step, x + step, y + step, x + step, y);
      } else {
        c.moveTo(x, y);
        c.lineTo(x + step, y);
        c.lineTo(x + step, y + step * 0.8);
      }
    }));
  });
}

function pane(pen: Pen, x: number, y: number, w: number, h: number, lit: boolean, arched = true) {
  const { look } = pen;
  const glass = lit ? near(look, 48, 0.76) : near(look, 215, 0.24);
  pen.box(light(look, look.brights[0], 0.75), x - w * 0.68, y - h * 0.62, w * 1.36, h * 1.2, arched ? [w * 0.68, w * 0.68, 0, 0] : 0.002, 0.004);
  pen.flat(glass, x - w / 2, y - h / 2, w, h, arched ? [w / 2, w / 2, 0, 0] : 0);
  pen.line(light(look, look.brights[0], 0.75), 0.004, [x, y - h / 2], [x, y + h / 2]);
  pen.line(light(look, look.brights[0], 0.75), 0.004, [x - w / 2, y], [x + w / 2, y]);
}

interface Paints {
  roof: string;
  tile: string;
  wall: string;
  trim: string;
}
type Roof = (pen: Pen, h: number, paints: Paints, roll: number) => void;

const shadeSide = (pen: Pen, trace: Trace, x: number, y0: number, w: number, h: number) => pen.clip(trace, () => pen.form(withAlpha(pen.look.ink, 0.2), (c) => c.rect(x, y0, w, h), 0));

const ROOFS: readonly Roof[] = [
  // Round tower with a pointed roof
  (pen, h, { roof, tile, wall, trim }, roll) => {
    const body: Trace = (c) => c.rect(-0.095, 0.17, 0.19, h);
    pen.form(wall, body, 0.006);
    shadeSide(pen, body, 0.03, 0.17, 0.07, h);
    pen.box(trim, -0.105, 0.17, 0.21, 0.018, 0.004, 0.005);
    pane(pen, -0.02, 0.235, 0.034, 0.05, roll < 0.6);
    const cone: Trace = (c) => {
      c.moveTo(0, 0);
      c.quadraticCurveTo(0.03, 0.12, 0.13, 0.175);
      c.quadraticCurveTo(0, 0.2, -0.13, 0.175);
      c.quadraticCurveTo(-0.03, 0.12, 0, 0);
      c.closePath();
    };
    tiles(pen, cone, roof, tile, -0.14, 0, 0.14, 0.2, Math.floor(roll * 40) % 4);
    shadeSide(pen, cone, 0.022, 0, 0.12, 0.2);
  },
  // Onion dome
  (pen, h, { roof, tile, wall, trim }, roll) => {
    const { look } = pen;
    const body: Trace = (c) => c.rect(-0.09, 0.19, 0.18, h);
    pen.form(wall, body, 0.006);
    shadeSide(pen, body, 0.03, 0.19, 0.07, h);
    for (const x of [-0.05, 0.0, 0.05]) pane(pen, x, 0.25, 0.022, 0.05, (roll * 9 + x * 40) % 1 > 0.4);
    const onion: Trace = (c) => {
      c.moveTo(0, -0.005);
      c.bezierCurveTo(0.012, 0.06, 0.15, 0.06, 0.13, 0.13);
      c.bezierCurveTo(0.12, 0.165, 0.09, 0.17, 0.085, 0.185);
      c.lineTo(-0.085, 0.185);
      c.bezierCurveTo(-0.09, 0.17, -0.12, 0.165, -0.13, 0.13);
      c.bezierCurveTo(-0.15, 0.06, -0.012, 0.06, 0, -0.005);
      c.closePath();
    };
    pen.form(roof, onion, 0.006);
    pen.clip(onion, () => {
      for (let i = -3; i <= 3; i++) {
        const [a, b] = [i * 0.04, (i + 0.55) * 0.04];
        pen.form(tile, (c) => {
          c.moveTo(0, 0);
          c.bezierCurveTo(a * 0.2, 0.06, a * 1.3, 0.06, a * 1.1, 0.19);
          c.lineTo(b * 1.1, 0.19);
          c.bezierCurveTo(b * 1.3, 0.06, b * 0.2, 0.06, 0, 0);
        }, 0);
      }
    });
    shadeSide(pen, onion, 0.045, 0, 0.12, 0.2);
    pen.curve(light(look, roof, 0.6), 0.008, [[-0.07, 0.075], [-0.1, 0.105], [-0.098, 0.135]]);
    pen.box(trim, -0.1, 0.182, 0.2, 0.02, 0.005, 0.005);
  },
  // Timbered gable
  (pen, h, { roof, wall, trim }, roll) => {
    const { look } = pen;
    const wood = near(look, 28, 0.25);
    const front: Trace = corners([0, 0.02], [0.14, 0.17], [0.14, h], [-0.14, h], [-0.14, 0.17]);
    pen.form(light(look, wall, 0.4), front, 0.006);
    pen.clip(front, () => {
      for (const y of [0.17, 0.27]) pen.line(wood, 0.011, [-0.15, y], [0.15, y]);
      for (const x of [-0.13, -0.045, 0.045, 0.13]) pen.line(wood, 0.01, [x, x === 0.13 || x === -0.13 ? 0.15 : 0.1], [x, h]);
      for (const s of [-1, 1]) pen.line(wood, 0.009, [s * 0.13, 0.27], [s * 0.05, 0.17]);
    });
    pane(pen, 0, 0.215, 0.05, 0.056, roll > 0.3, false);
    pen.ball(trim, 0, 0.105, 0.026, 0.026, 0, 0.005);
    pen.disc(near(look, 215, 0.24), 0, 0.105, 0.017);
    for (const s of [-1, 1]) {
      pen.poly(roof, [[0, -0.006], [s * 0.175, 0.18], [s * 0.15, 0.2], [0, 0.036]], 0.006);
      pen.curve(trim, 0.007, [[s * 0.15, 0.196], [s * 0.164, 0.212], [s * 0.178, 0.198], [s * 0.168, 0.188]]);
    }
  },
  // Bell tower with a pyramid roof
  (pen, h, { roof, tile, wall, trim }, roll) => {
    const { look } = pen;
    const body: Trace = (c) => c.rect(-0.1, 0.14, 0.2, h);
    pen.form(wall, body, 0.006);
    shadeSide(pen, body, 0.045, 0.14, 0.07, h);
    pen.form(near(look, 215, 0.16), (c) => c.roundRect(-0.058, 0.168, 0.116, 0.115, [0.058, 0.058, 0, 0]), 0.006);
    const bell = near(look, 45, 0.66);
    pen.at(0, 0.185, 1, (one) => {
      one.ball(deep(look, bell, 0.5), 0.004, 0.074, 0.011, 0.011, 0, 0.003);
      one.form(bell, (c) => {
        c.moveTo(-0.012, 0.004);
        c.bezierCurveTo(-0.03, 0.02, -0.022, 0.05, -0.04, 0.068);
        c.lineTo(0.04, 0.068);
        c.bezierCurveTo(0.022, 0.05, 0.03, 0.02, 0.012, 0.004);
        c.closePath();
      }, 0.005);
      one.curve(light(look, bell, 0.7), 0.006, [[-0.012, 0.016], [-0.016, 0.034], [-0.021, 0.052]]);
    }, Math.sin(roll * 30) * 0.3);
    pen.box(trim, -0.112, 0.282, 0.224, 0.016, 0.003, 0.005);
    const kind = Math.floor(roll * 40) % 3;
    tiles(pen, corners([0, 0], [0.13, 0.15], [-0.13, 0.15]), roof, tile, -0.14, 0, 0.14, 0.16, kind === 1 ? 2 : kind);
    pen.facet(withAlpha(look.ink, 0.24), [0, 0], [0.13, 0.15], [0.06, 0.15]);
  },
  // Light tower
  (pen, h, { roof, tile, wall }, roll) => {
    const { look } = pen;
    const glow = near(look, 50, 0.85);
    const body = corners([-0.075, 0.165], [0.075, 0.165], [0.1, 0.165 + h], [-0.1, 0.165 + h]);
    pen.form(light(look, wall, 0.6), body, 0.006);
    pen.clip(body, () => {
      for (let y = 0.2; y < h; y += 0.11) pen.form(tile, (c) => c.rect(-0.12, y, 0.24, 0.055), 0);
    });
    shadeSide(pen, body, 0.025, 0.16, 0.09, h);
    pen.box(glow, -0.052, 0.07, 0.104, 0.095, 0.006, 0.006);
    pen.disc(look.pale, 0, 0.115, 0.024);
    for (const x of [-0.026, 0.026]) pen.line(deep(look, wall, 0.6), 0.006, [x, 0.07], [x, 0.165]);
    pen.form(roof, (c) => {
      c.moveTo(-0.075, 0.075);
      c.bezierCurveTo(-0.07, 0.01, -0.02, 0.012, 0, -0.004);
      c.bezierCurveTo(0.02, 0.012, 0.07, 0.01, 0.075, 0.075);
      c.closePath();
    }, 0.006);
    pen.curve(light(look, roof, 0.55), 0.007, [[-0.054, 0.06], [-0.045, 0.036], [-0.02, 0.022]]);
    pen.stroke(deep(look, wall, 0.6), 0.005, (c) => {
      c.moveTo(-0.096, 0.135);
      c.lineTo(0.096, 0.135);
      for (let i = 0; i <= 8; i++) {
        c.moveTo(-0.096 + i * 0.024, 0.135);
        c.lineTo(-0.096 + i * 0.024, 0.166);
      }
    });
    pen.box(roof, -0.105, 0.164, 0.21, 0.014, 0.004, 0.005);
    if (roll > 0.4) pane(pen, 0.0, 0.29, 0.03, 0.045, true);
  },
  // Stepped gable
  (pen, h, { roof, wall, trim }, roll) => {
    const { look } = pen;
    const steps: Dot[] = [];
    for (let i = 0; i < 4; i++) steps.push([-0.03 - i * 0.036, 0.04 * i], [-0.03 - i * 0.036, 0.04 * (i + 1)]);
    const shape: Dot[] = [...steps, [-0.138, h], [0.138, h], ...steps.map(([x, y]): Dot => [-x, y]).reverse()];
    const front = corners(...shape);
    pen.form(wall, front, 0.006);
    pen.clip(front, () => pen.stroke(deep(look, wall, 0.2), 0.0032, (c) => {
      for (let j = 0; j < h / 0.016; j++) {
        c.moveTo(-0.15, j * 0.016);
        c.lineTo(0.15, j * 0.016);
        for (let i = 0; i < 9; i++) {
          c.moveTo(-0.15 + (i + (j % 2) / 2) * 0.036, j * 0.016);
          c.lineTo(-0.15 + (i + (j % 2) / 2) * 0.036, (j + 1) * 0.016);
        }
      }
    }));
    for (let i = 0; i < 4; i++) for (const s of [-1, 1]) pen.box(trim, s < 0 ? -0.034 - i * 0.036 : i ? 0.026 + (i - 1) * 0.036 : 0, 0.04 * i - 0.006, i ? 0.044 : 0.034, 0.012, 0.003, 0.004);
    pane(pen, 0, 0.1, 0.034, 0.05, roll < 0.5);
    for (const x of [-0.065, 0.065]) pane(pen, x, 0.225, 0.04, 0.062, (roll * 5 + x * 9) % 1 > 0.5);
    pen.flat(roof, -0.11, 0.268, 0.22, 0.012);
  },
];

/** A low house along the street: ridge at y = 0 */
function drawHouse(pen: Pen, w: number, h: number, { roof, tile, wall, trim }: Paints, roll: number) {
  const { look } = pen;
  const deepth = Math.min(0.12, h * 0.75);
  const body: Trace = (c) => c.rect(-w / 2 + 0.012, deepth - 0.01, w - 0.024, h);
  pen.form(wall, body, 0.006);
  const count = Math.max(2, Math.round(w / 0.085));
  for (let i = 0; i < count; i++) pane(pen, -w / 2 + (w * (i + 0.5)) / count, deepth + 0.045, 0.034, 0.046, (roll * 7 + i * 0.618) % 1 < 0.45, false);
  tiles(pen, corners([-w / 2 + 0.03, 0], [w / 2 - 0.03, 0], [w / 2, deepth], [-w / 2, deepth]), roof, tile, -w / 2, 0, w / 2, deepth, Math.floor(roll * 60) % 4);
  pen.box(deep(look, roof, 0.25), -w / 2 + 0.024, -0.008, w - 0.048, 0.014, 0.006, 0.004);
  pen.line(trim, 0.008, [-w / 2, deepth + 0.002], [w / 2, deepth + 0.002]);
}

// ── What the wind carries ─────────

/** All of these fly to the left; one unit long */
const FLYERS: readonly ((pen: Pen, colors: readonly string[]) => void)[] = [
  // Leaves
  (pen, [a]) => {
    pen.form(a, smooth([-0.5, 0.05], [-0.1, -0.26], [0.4, -0.1], [0.5, 0.02], [0.2, 0.22], [-0.2, 0.2]), 0.05);
    pen.curve(deep(pen.look, a, 0.45), 0.045, [[-0.4, 0.05], [0.1, 0.0], [0.66, 0.08]]);
  },
  (pen, [a]) => {
    // Oak leaf
    pen.form(a, smooth([0.5, 0.0], [0.3, 0.12], [0.24, 0.27], [0.06, 0.14], [-0.04, 0.3], [-0.2, 0.15], [-0.34, 0.22], [-0.52, 0.0], [-0.34, -0.22], [-0.2, -0.15], [-0.04, -0.3], [0.06, -0.14], [0.24, -0.27], [0.3, -0.12]), 0.05);
    pen.line(deep(pen.look, a, 0.45), 0.045, [-0.3, 0], [0.72, 0.04]);
  },
  // Hat with a ribbon
  (pen, [a, b]) => {
    pen.ball(a, 0, 0.12, 0.52, 0.13, 0, 0.05);
    pen.form(a, (c) => c.roundRect(-0.27, -0.28, 0.54, 0.4, [0.12, 0.12, 0, 0]), 0.05);
    pen.flat(b, -0.27, -0.03, 0.54, 0.13);
    pen.limb(b, [[-0.22, 0.03], [-0.5, -0.06], [-0.7, 0.04]], [0.06, 0.05, 0.02], 0.03);
  },
  // Kite
  (pen, [a, b]) => {
    pen.curve(deep(pen.look, b, 0.3), 0.03, [[0, 0.55], [-0.2, 0.75], [-0.05, 0.95], [-0.3, 1.2]]);
    for (const [x, y] of [[-0.17, 0.75], [-0.1, 1.0]]) pen.poly(b, [[x - 0.13, y - 0.08], [x + 0.13, y + 0.08], [x + 0.13, y - 0.08], [x - 0.13, y + 0.08]], 0.03);
    pen.poly(a, [[0, -0.6], [0.4, -0.1], [0, 0.55], [-0.4, -0.1]], 0.05);
    pen.facet(b, [0, -0.6], [0.4, -0.1], [0, -0.1]);
    pen.facet(b, [0, 0.55], [-0.4, -0.1], [0, -0.1]);
  },
  // Umbrella that got away
  (pen, [a, b]) => {
    pen.curve(pen.look.ink, 0.05, [[0, -0.3], [0, 0.42], [0.09, 0.52], [0.17, 0.42]]);
    pen.form(a, (c) => {
      c.moveTo(-0.55, 0.02);
      c.bezierCurveTo(-0.5, -0.65, 0.5, -0.65, 0.55, 0.02);
      for (const x of [0.37, 0, -0.37]) c.quadraticCurveTo(x, -0.16, x - 0.18, 0.02);
      c.closePath();
    }, 0.05);
    pen.form(b, (c) => {
      c.moveTo(-0.18, 0.02);
      c.quadraticCurveTo(-0.18, -0.4, 0, -0.48);
      c.quadraticCurveTo(0.18, -0.4, 0.18, 0.02);
      c.quadraticCurveTo(0, -0.16, -0.18, 0.02);
    }, 0);
  },
];

/** A gust: parallel lines that roll up at the front */
function drawGust(pen: Pen, color: string, width: number, long: number, lines: number, roll: number) {
  for (let k = 0; k < lines; k++) {
    const y = k * width * 2.6;
    const start = long * (0.5 + ((roll * 7 + k * 0.377) % 1) * 0.5);
    pen.stroke(color, width, (c) => {
      c.moveTo(start, y);
      c.bezierCurveTo(start * 0.7, y - 0.04, start * 0.4, y + 0.04, 0, y);
      if (k > 0) {
        c.quadraticCurveTo(-0.02, y - 0.003, -0.035, y - 0.012);
        return;
      }
      const r = 0.036 + roll * 0.02;
      c.bezierCurveTo(-r * 1.5, y - 0.004, -r * 2.2, y - r * 1.9, -r * 1.0, y - r * 2.1);
      c.bezierCurveTo(r * 0.1, y - r * 2.1, r * 0.1, y - r * 0.8, -r * 0.7, y - r * 0.75);
      c.bezierCurveTo(-r * 1.2, y - r * 0.8, -r * 1.1, y - r * 1.4, -r * 0.75, y - r * 1.4);
    });
  }
}

function drawCloud(pen: Pen, color: string, shade: string, stretch: number, roll: number) {
  const puffs = roll < 0.5 ? [[-0.3, -0.02, 0.16], [-0.08, -0.12, 0.23], [0.2, -0.05, 0.17]] : [[-0.34, 0.01, 0.13], [-0.16, -0.08, 0.19], [0.08, -0.13, 0.21], [0.28, 0.0, 0.13]];
  // Its tail hangs behind in the wind
  const shape: Trace = (c) => {
    for (const [x, y, r] of puffs) oval(x, y, r)(c);
    c.moveTo(-0.42, 0.14);
    c.lineTo(0.3, 0.14);
    c.quadraticCurveTo(0.5 + stretch * 0.5, 0.12, 0.55 + stretch, 0.03);
    c.quadraticCurveTo(0.4, 0.06, 0.3, -0.06);
    c.lineTo(-0.42, 0.0);
    c.closePath();
  };
  pen.form(color, shape, 0);
  pen.clip(shape, () => pen.form(shade, (c) => {
    c.moveTo(-0.6, 0.08);
    c.bezierCurveTo(-0.3, 0.0, 0.0, 0.14, 0.4, 0.075);
    c.lineTo(1.6, 0.05);
    c.lineTo(1.6, 0.3);
    c.lineTo(-0.6, 0.3);
    c.closePath();
  }, 0));
}

const STAND: Stance = {
  hip: [0, -0.48],
  neck: [0.0, -0.79],
  legs: [[[-0.035, -0.26], [-0.05, -0.036]], [[0.045, -0.26], [0.05, -0.036]]],
  arms: [[[-0.12, -0.64], [-0.1, -0.5]], [[0.13, -0.68], [0.28, -0.76]]],
  face: 1,
};

function drawRoofCat(pen: Pen, color: string) {
  pen.limb(color, [[-0.3, -0.1], [-0.52, -0.2], [-0.62, -0.46]], [0.06, 0.05, 0.035]);
  pen.blob(color, [[-0.36, 0], [-0.36, -0.24], [-0.12, -0.42], [0.12, -0.56], [0.3, -0.5], [0.28, -0.2], [0.3, 0]]);
  pen.poly(color, [[0.04, -0.68], [0.04, -0.94], [0.2, -0.82]]);
  pen.poly(color, [[0.26, -0.82], [0.44, -0.92], [0.42, -0.64]]);
  pen.ball(color, 0.23, -0.66, 0.21, 0.19);
  for (const x of [0.2, 0.34]) pen.disc(light(pen.look, near(pen.look, 60, 0.8), 0.2), x, -0.68, 0.036, 0.046);
}

function drawPigeon(pen: Pen, color: string) {
  const { look } = pen;
  for (const x of [-0.05, 0.08]) pen.line(near(look, 12, 0.5), 0.05, [x, -0.16], [x, 0]);
  pen.blob(color, [[0.34, -0.62], [0.36, -0.42], [0.14, -0.16], [-0.16, -0.18], [-0.6, -0.12], [-0.34, -0.36], [-0.04, -0.46], [0.08, -0.66], [0.22, -0.74]], 0.05);
  pen.blob(deep(look, color, 0.3), [[0.12, -0.42], [0.08, -0.26], [-0.34, -0.18], [-0.14, -0.36]], 0);
  pen.poly(near(look, 45, 0.7), [[0.33, -0.62], [0.48, -0.56], [0.34, -0.53]], 0.03);
  pen.disc(look.ink, 0.23, -0.62, 0.035);
}

// scheme-mode: semantic — bg tints the skies, foregrounds become metals, roofs and walls
export const weatherVaneRooftops: PatternGenerator = {
  name: 'weather-vane-rooftops',
  displayName: 'Weather Vane Rooftops',
  description:
    'Shining weather vanes above spires, onion domes, gables and light towers: roosters, ships, whales, a witch’s cat, a high-wheel rider and a pig with wings all point into the same wind, except one, while clouds, smoke, washing, leaves and lost hats fly by.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const vaneSize = getParam(options, paramDefs, 'vaneSize');
    const wind = getParam(options, paramDefs, 'wind');
    const rooftops = getParam(options, paramDefs, 'rooftops');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = Math.min(width, height) / granularity;
    const [slideX, slideY, side, firstFigure, firstRoof, firstHue, stray] = rolls(forkRand(rand), 7);
    const vaneAt = forkPlaces(rand);
    const roofAt = forkPlaces(rand);
    const airAt = forkPlaces(rand);
    const wrap = (value: number, count: number) => ((value % count) + count) % count;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    // Everything is drawn for a wind from the right
    ctx.scale(side < 0.5 ? unit : -unit, unit);
    const pen = new Pen(ctx, look, unit, 0.006);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = look.single ? [look.brights[1], look.brights[0], look.brights[2]] : look.brights;
    const hueAt = (k: number) => colors[wrap(k, colors.length)];

    const pitch = 0.45 + Math.max(0, vaneSize - 1) * 0.3;
    const size = 0.27 * vaneSize;
    const down = 0.68 + (vaneSize - 1) * 0.36;
    const offY = -down / 2 + (slideY - 0.5) * 0.16;

    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down); row++) {
      const top = offY + row * down;
      const ground = top + down + 0.04;
      if (top - 0.16 > halfY || ground < -halfY) continue;
      const shift = (slideX - 0.5) * pitch + wrap(row, 2) * pitch * 0.5;
      const hue = Math.floor(firstHue * 20) + row;
      const sky = look.single ? bg : lerpColor(bg, hueAt(hue), night ? 0.16 : 0.2);
      const [from, to] = [Math.floor((-halfX - shift) / pitch) - 1, Math.ceil((halfX - shift) / pitch) + 1];

      // The sky starts as a stream of wind over the roofs of the row above
      const swell = (y: number, lift: number): Trace => (c) => {
        c.moveTo(-halfX - 0.1, y);
        for (let col = from; col <= to; col++) {
          const x = shift + col * pitch;
          c.bezierCurveTo(x + pitch * 0.2, y - lift, x + pitch * 0.35, y - lift, x + pitch * 0.5, y);
          c.bezierCurveTo(x + pitch * 0.65, y + lift * 0.7, x + pitch * 0.8, y + lift * 0.7, x + pitch, y);
        }
        c.lineTo(halfX + 0.1, ground + 0.02);
        c.lineTo(-halfX - 0.1, ground + 0.02);
        c.closePath();
      };
      const lift = 0.018 + wind * 0.05;
      const streams = [hueAt(hue + 1), lerpColor(sky, hueAt(hue), 0.55), light(look, sky, night ? 0.24 : 0.6)];
      streams.forEach((color, k) => pen.form(color, swell(top - 0.05 + k * 0.017, lift * (1 - k * 0.12)), 0));
      pen.form(sky, swell(top + 0.002, lift * 0.62), 0);
      const paler = light(look, sky, night ? 0.2 : 0.62);
      for (let col = from; col <= to; col += 1) {
        const [there, dx, dy, big, roll] = rolls(airAt(row, col), 5);
        const x = shift + (col + dx) * pitch;
        if (wrap(col + row * 2, 4) === 0) {
          const disc = near(look, 45, night ? 0.72 : 0.82);
          const [sunX, sunY] = [shift + (col + 0.46) * pitch, top + 0.2 + dx * 0.08];
          pen.disc(lerpColor(sky, disc, 0.5), sunX, sunY, 0.115 + big * 0.03);
          pen.disc(lerpColor(sky, disc, 0.86), sunX, sunY, 0.09 + big * 0.02);
        }
        if (there < 0.72) pen.at(x + pitch * 0.4, top + 0.1 + dy * 0.26, 0.17 + big * 0.1, (one) => drawCloud(one, paler, lerpColor(paler, hueAt(hue), 0.22), 0.1 + wind * 0.7, roll));
      }
      const breeze = distinct(sky, [light(look, sky, 0.85), lerpColor(sky, hueAt(hue), 0.6)], night ? 60 : 38);
      for (let col = from; col <= to; col++) for (let k = 0; k < 2; k++) {
        const [there, dx, dy, big, roll] = rolls(airAt(row, col, k + 5), 5);
        if (there > 0.25 + wind * 0.7) continue;
        pen.at(shift + (col + dx) * pitch, top + 0.09 + ((dy + k) / 2) * 0.36, 1, (one) => drawGust(one, breeze, 0.0075, 0.16 + wind * 0.2 + big * 0.1, big < 0.4 ? 3 : 2, roll));
      }

      const paintsOf = (k: number, roll: number): Paints => {
        const roof = distinct(sky, [hueAt(k), hueAt(k + 1), hueAt(k + 2), ink], 70);
        const wall = look.single ? light(look, hueAt(k + 1), 0.6) : light(look, hueAt(k + 2 + Math.floor(roll * 3)), night ? 0.5 : 0.62);
        return { roof, wall, tile: distinct(roof, [hueAt(k + 3), hueAt(k + 1), light(look, roof, 0.4), pale], 60), trim: distinct(wall, [light(look, roof, 0.75), deep(look, roof, 0.2), ink], 60) };
      };
      const cells = Array.from({ length: to - from + 2 }, (_, i) => {
        const col = from + i;
        const [dx, high, roofRoll, hueRoll, roll, metalRoll, paintRoll] = rolls(roofAt(row, col), 7);
        return { col, x: shift + (col + (dx - 0.5) * 0.14) * pitch, h: (wrap(col, 2) ? 0.17 : 0.235) + high * 0.055, roofRoll, k: Math.floor(hueRoll * 3) + col, roll, metalRoll, paintRoll };
      });

      // The rest of the town, far away; the more rooftops, the higher it climbs
      const far = lerpColor(sky, hueAt(hue + 1), night ? 0.24 : 0.26);
      const panes: Dot[] = [];
      pen.form(far, (c) => {
        for (let col = from; col <= to; col++) for (let n = 0; n < 4; n++) {
          const [dx, high, kind, wide] = rolls(roofAt(row, col, n + 10), 4);
          const [x, w, y] = [shift + (col + (n + dx * 0.6) / 4) * pitch, 0.045 + wide * 0.03, ground - 0.1 - (0.05 + high * 0.17) * (0.2 + rooftops * 1.25)];
          c.moveTo(x - w, ground);
          c.lineTo(x - w, y);
          if (kind < 0.35) c.lineTo(x, y - w * 0.95);
          else if (kind < 0.55) {
            c.lineTo(x - w * 0.6, y - w * 0.7);
            c.lineTo(x + w * 0.6, y - w * 0.7);
          } else if (kind < 0.75) c.bezierCurveTo(x - w, y - w, x + w, y - w, x + w, y);
          else c.lineTo(x, y - w * 2.4);
          c.lineTo(x + w, y);
          c.lineTo(x + w, ground);
          c.closePath();
          for (const s of [-0.45, 0.45]) for (const k of [0.022, 0.056]) if ((dx * 17 + s + k * 30) % 1 > 0.35) panes.push([x + s * w, y + k]);
        }
      }, 0);
      pen.form(lerpColor(far, near(look, 48, 0.8), 0.6), (c) => {
        for (const [x, y] of panes) c.rect(x - 0.007, y, 0.014, 0.018);
      }, 0);

      // Low houses, their smoke, washing and cats
      for (let i = 0; i < cells.length - 1; i++) {
        const [a, b] = [cells[i], cells[i + 1]];
        const [wide, high, roll, smoke, sit, dryer, kind, small] = rolls(roofAt(row, a.col, 1), 8);
        const x = (a.x + b.x) / 2;
        const w = pitch * (0.62 + wide * 0.25);
        const h = 0.1 + high * 0.045 + 0.04;
        const paints = paintsOf(a.k + 2, roll);
        if (smoke < 0.2 + rooftops * 0.6) {
          const px = x + (kind - 0.5) * w * 0.55;
          const bend = 0.25 + wind * 0.75;
          const plume: Dot[] = [[px, ground - h - 0.05], [px - 0.02 * bend - 0.005, ground - h - 0.1], [px - 0.1 * bend, ground - h - 0.17 + wind * 0.045], [px - 0.25 * bend, ground - h - 0.25 + wind * 0.1]];
          const fume = light(look, sky, night ? 0.34 : 0.8);
          for (const [spots, grow] of [[plume, 0.006], [plume, 0]] as const) pen.limb(grow ? lerpColor(fume, hueAt(hue), 0.3) : fume, spots, [0.01 + grow, 0.016 + grow, 0.025 + grow, 0.008 + grow], 0);
          const brick = distinct(paints.roof, [near(look, 14, 0.5), light(look, paints.roof, 0.5), pale], 50);
          pen.box(brick, px - 0.02, ground - h - 0.05, 0.04, 0.08, 0.003, 0.006);
          pen.box(deep(look, brick, 0.25), px - 0.026, ground - h - 0.056, 0.052, 0.013, 0.004, 0.005);
        }
        pen.at(x, ground - h, 1, (one) => drawHouse(one, w, h + 0.02, paints, roll));
        const coat = distinct(sky, [hueAt(a.k + 4), ink, pale], 90);
        const spot = x - (kind - 0.5) * w * 0.55;
        if (sit < 0.1 + rooftops * 0.36) pen.at(spot, ground - h - 0.008, 0.075, (one) => drawRoofCat(one, distinct(sky, [pick([ink, near(look, 30, 0.5), hueAt(a.k + 1)], roll), pale], 90)), 0, false, 0.05);
        else if (sit < 0.1 + rooftops * 0.6) for (const s of [0, 1, 2]) pen.at(spot + (s - 1) * 0.046, ground - h - 0.008, 0.046, (one) => drawPigeon(one, coat), 0, false, 0.05);
        else if (small < 0.75) {
          const metal = distinct(sky, [hueAt(a.k + 3), hueAt(a.k + 4), ink, pale], 110);
          pen.at(spot, ground - h - 0.006, size * 0.42, (one) => drawVane(one, wrap(Math.floor(firstFigure * 18) + a.col * 7 + row * 5 + 4, FIGURES.length), metal, [hueAt(a.k), near(look, 45, 0.66), pale], sky, small, false));
        }
        if (dryer < rooftops * 0.62) {
          // Washing from tower to tower
          const [y0, y1] = [ground - a.h + 0.035, ground - b.h + 0.035];
          const cord = distinct(sky, [ink, pale], 80);
          const at = (t: number): Dot => [mix(a.x + 0.05, b.x - 0.05, t), mix(y0, y1, t) + 0.05 * t * (1 - t)];
          pen.curve(cord, 0.004, [at(0), at(0.25), at(0.5), at(0.75), at(1)]);
          for (let n = 0; n < 5; n++) {
            const [px, py] = at(0.2 + n * 0.15);
            const cloth = distinct(sky, [hueAt(n + a.k), hueAt(n + a.k + 1), pale], 60);
            const cuts: Dot[][] = [[[-0.2, 0], [0.2, 0], [0.5, 0.2], [0.38, 0.42], [0.24, 0.3], [0.24, 0.95], [-0.24, 0.95], [-0.24, 0.3], [-0.38, 0.42], [-0.5, 0.2]], [[-0.24, 0], [0.24, 0], [0.32, 1.05], [0.06, 1.05], [0, 0.4], [-0.06, 1.05], [-0.32, 1.05]], [[-0.4, 0], [0.4, 0], [0.4, 0.8], [-0.4, 0.8]]];
            pen.at(px, py, 0.05, (one) => one.poly(cloth, cuts[(n + Math.floor(dryer * 30)) % 3], 0.05), wind * 0.95 + Math.sin(n * 2 + dryer * 20) * 0.12);
          }
        }
      }

      // Towers with their vanes
      for (const { col, x, h, roofRoll, k, roll, metalRoll, paintRoll } of cells) {
        if (Math.abs(x) > halfX + 0.3) continue;
        const y = ground - h - 0.02;
        const serial = col + row * 4;
        const paints = paintsOf(k, roll);
        const kind = wrap(serial * 2 + Math.floor(firstRoof * ROOFS.length) + Math.floor(roofRoll * 2), ROOFS.length);
        pen.at(x, y, 1, (one) => ROOFS[kind](one, h + 0.04, paints, roll));
        const astray = wrap(serial + Math.floor(stray * 9), 9) === 0;
        const metals = [near(look, 24, night ? 0.68 : 0.5), near(look, 45, night ? 0.78 : 0.62), near(look, 160, night ? 0.72 : 0.46), near(look, 215, night ? 0.7 : 0.36), night ? pale : ink, near(look, 350, night ? 0.7 : 0.42)];
        const turnTo = wrap(serial + Math.floor(metalRoll * 2), metals.length);
        const metal = distinct(sky, [...metals.slice(turnTo), ...metals.slice(0, turnTo), pale], 125);
        const paint = [near(look, 8, night ? 0.64 : 0.5), near(look, 48, 0.76), pale, near(look, 200, night ? 0.66 : 0.5)].map((color, n) => distinct(metal, [color, hueAt(k + n), hueAt(k + n + 1), pale, ink].filter((one) => apart(sky, one) >= 60), 80));
        const figure = wrap(serial * 5 + Math.floor(firstFigure * FIGURES.length) + Math.floor(paintRoll * 3), FIGURES.length);
        const [there, , , , look2] = rolls(vaneAt(row, col), 5);
        pen.at(x, y + 0.006, size, (one) => drawVane(one, figure, metal, paint, sky, roll, astray));
        if (astray && kind !== 4) {
          // Somebody has noticed
          pen.at(x - 0.15, ground - 0.085, 0.17, (one) => drawPerson(one, dress(look2, sky), STAND), 0, false, 0.02);
          pen.box(paints.trim, x - 0.21, ground - 0.087, 0.12, 0.014, 0.003, 0.005);
        } else if (there < rooftops * 0.3) pen.at(x + 0.12, y + 0.162, 0.05, (one) => drawPigeon(one, distinct(sky, [hueAt(k + 2), pale, ink], 90)), 0, there * 40 % 1 < 0.5, 0.05);
      }

      // Things that fly by, in front of it all
      for (let col = from; col <= to; col++) for (let n = 0; n < 4; n++) {
        const [there, dx, dy, big, roll, kindRoll] = rolls(airAt(row, col, n + 20), 6);
        if (there > 0.12 + wind * 0.62) continue;
        const kind = n > 0 ? Math.floor(kindRoll * 2) : Math.floor(kindRoll * FLYERS.length);
        const colorsOf = [hueAt(col + n), hueAt(col + n + 2)].map((color) => distinct(sky, [color, hueAt(col + n + 1), pale, ink], 80));
        // Most of them pass between two vanes
        pen.at(shift + (col + 0.5 + (dx - 0.5) * 0.4) * pitch, top + 0.05 + dy * 0.34, (kind < 2 ? 0.034 : 0.062) + big * 0.014, (one) => FLYERS[kind](one, colorsOf), kind < 2 ? roll * TAU : 0.2 + roll * 0.4, false, 0.05);
      }
    }
    ctx.restore();

    function dress(roll: number, ground: string): Wear {
      const at = (k: number) => (roll * 97 + k * 0.377) % 1;
      const skin = pick(look.skins, at(1));
      const turn = Math.floor(at(2) * colors.length);
      const cloth = [...colors.slice(turn), ...colors.slice(0, turn), pale, ink];
      const upper = distinct(skin, [...cloth.filter((color) => apart(ground, color) >= 80), ink, pale], 95);
      return { skin, hair: pick(look.hairs, at(3)), top: upper, low: distinct(upper, [pick([ink, deep(look, colors[turn], 0.5), near(look, 220, 0.3)], at(4)), ink, pale], 70), trim: distinct(upper, [pale, ink], 90), shoe: ink, skirt: at(5) < 0.4, style: Math.floor(at(6) * 8) };
    }
  },
};
