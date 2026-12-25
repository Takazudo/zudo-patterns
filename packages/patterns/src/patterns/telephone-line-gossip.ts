import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'houseSize', label: 'House Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lines', label: 'Telephone Lines', min: 1, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'rumours', label: 'Rumours', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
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
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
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
  if (pixel < 90) return;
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

// ── The rumours: every house makes more of what it heard. Pictures are about one unit wide. ─────────

type Picture = (pen: Pen, a: string, b: string) => void;
const smile = (pen: Pen, x: number, y: number, r: number) => pen.arc(pen.look.ink, 0.03, x, y, r, 0.3, Math.PI - 0.3);
const eyeDots = (pen: Pen, x: number, y: number, gap: number, r = 0.035) => {
  for (const side of [-1, 1]) pen.disc(pen.look.ink, x + side * gap, y, r, r * 1.25);
};
const heartPath = (c: Ctx) => {
  c.moveTo(0, 0.42);
  c.bezierCurveTo(-0.75, -0.05, -0.42, -0.62, 0, -0.24);
  c.bezierCurveTo(0.42, -0.62, 0.75, -0.05, 0, 0.42);
  c.closePath();
};
const flames = (pen: Pen, x: number, y: number, size: number, turn: number) => pen.at(x, y, size, (fire) => {
  fire.blob(near(fire.look, 12, 0.5), [[0, 0], [0.35, -0.3], [0.8, -0.24], [0.62, -0.06], [1.1, 0], [0.62, 0.08], [0.78, 0.28], [0.35, 0.26]]);
  fire.disc(near(fire.look, 48, 0.85), 0.36, 0, 0.26, 0.12);
}, turn);

const RUMOURS: readonly (readonly [Picture, Picture, Picture, Picture])[] = [
  [
    // A mouse
    (pen, a) => {
      const grey = light(pen.look, a, 0.25);
      pen.curve(deep(pen.look, a, 0.4), 0.045, [[-0.32, 0.2], [-0.5, 0.12], [-0.46, -0.14], [-0.56, -0.24]]);
      pen.form(grey, (c) => {
        c.moveTo(-0.36, 0.28);
        c.bezierCurveTo(-0.46, -0.16, 0.06, -0.26, 0.26, -0.08);
        c.quadraticCurveTo(0.5, 0.06, 0.54, 0.16);
        c.quadraticCurveTo(0.4, 0.3, -0.36, 0.28);
      });
      pen.ball(grey, 0.12, -0.2, 0.16);
      pen.disc(near(pen.look, 5, 0.65), 0.12, -0.2, 0.09);
      pen.disc(pen.look.ink, 0.32, 0.03, 0.035);
      pen.disc(pen.look.ink, 0.53, 0.15, 0.04);
    },
    // A cat
    (pen, a) => {
      pen.poly(a, [[-0.38, 0], [-0.4, -0.5], [-0.14, -0.3], [0.14, -0.3], [0.4, -0.5], [0.38, 0]]);
      pen.ball(a, 0, 0.04, 0.42, 0.36);
      for (const side of [-1, 1]) {
        pen.ball(near(pen.look, 60, 0.9), side * 0.17, -0.02, 0.085, 0.1, 0, 0.022);
        pen.disc(pen.look.ink, side * 0.17, -0.02, 0.028, 0.075);
        for (const dy of [0, 0.08]) pen.line(pen.look.ink, 0.02, [side * 0.22, 0.17 + dy * 0.6], [side * 0.54, 0.12 + dy * 1.6]);
      }
      pen.facet(near(pen.look, 5, 0.6), [-0.06, 0.12], [0.06, 0.12], [0, 0.18]);
      for (const side of [-1, 1]) pen.arc(pen.look.ink, 0.024, side * 0.06, 0.18, 0.06, 0.2, Math.PI - 0.2);
    },
    // A tiger
    (pen, a) => {
      const fur = near(pen.look, 32, 0.68);
      for (const side of [-1, 1]) {
        pen.ball(fur, side * 0.32, -0.32, 0.15);
        pen.disc(a, side * 0.32, -0.32, 0.075);
      }
      pen.ball(fur, 0, 0, 0.47, 0.42);
      pen.ball(pen.look.pale, 0, 0.19, 0.24, 0.17, 0, 0);
      for (const side of [-1, 1]) {
        for (const [x, y, dx, dy] of [[0.45, -0.06, 0.28, -0.03], [0.44, 0.1, 0.3, 0.09], [0.36, 0.26, 0.26, 0.21], [0.13, -0.4, 0.09, -0.22]]) pen.limb(pen.look.ink, [[side * x, y], [side * dx, dy]], [0.035, 0.006], 0);
        pen.ball(pen.look.pale, side * 0.17, -0.1, 0.075, 0.075, 0, 0.022);
        pen.disc(pen.look.ink, side * 0.16, -0.09, 0.032);
        pen.line(pen.look.ink, 0.035, [side * 0.27, -0.24], [side * 0.09, -0.18]);
      }
      pen.line(pen.look.ink, 0.05, [0, -0.38], [0, -0.24]);
      pen.facet(pen.look.ink, [-0.08, 0.05], [0.08, 0.05], [0, 0.13]);
      pen.form(pen.look.ink, (c) => c.ellipse(0, 0.17, 0.15, 0.17, 0, 0, Math.PI), 0);
      for (const side of [-1, 1]) pen.facet(pen.look.pale, [side * 0.13, 0.17], [side * 0.05, 0.17], [side * 0.09, 0.26]);
    },
    // A dragon
    (pen, a, b) => {
      const scale = near(pen.look, 130, 0.42);
      flames(pen, 0.26, 0.14, 0.42, 0.2);
      pen.curve(deep(pen.look, scale, 0.72), 0.27, [[-0.46, 0.5], [-0.5, 0.14], [-0.2, -0.04]]);
      pen.curve(scale, 0.22, [[-0.46, 0.5], [-0.5, 0.14], [-0.2, -0.04]]);
      for (const [x, y, turn] of [[-0.63, 0.32, -1.5], [-0.58, 0.1, -1.1], [-0.42, -0.08, -0.6]]) pen.at(x, y, 1, (spike) => spike.poly(b, [[-0.08, 0.03], [0.08, 0.03], [0, -0.16]]), turn);
      for (const x of [-0.24, -0.08]) pen.limb(near(pen.look, 48, 0.85), [[x, -0.2], [x - 0.07, -0.38], [x - 0.02, -0.55]], [0.05, 0.035, 0.005]);
      pen.form(scale, (c) => {
        c.moveTo(-0.36, 0.08);
        c.bezierCurveTo(-0.44, -0.32, 0.02, -0.34, 0.1, -0.14);
        c.bezierCurveTo(0.22, -0.2, 0.42, -0.14, 0.4, 0.06);
        c.lineTo(0.12, 0.1);
        c.lineTo(0.34, 0.24);
        c.quadraticCurveTo(0.1, 0.36, -0.2, 0.26);
        c.quadraticCurveTo(-0.34, 0.2, -0.36, 0.08);
      });
      for (const x of [0.2, 0.3]) pen.facet(pen.look.pale, [x - 0.04, 0.085], [x + 0.04, 0.065], [x, 0.16]);
      pen.ball(near(pen.look, 60, 0.9), -0.08, -0.1, 0.075, 0.075, 0, 0.022);
      pen.disc(pen.look.ink, -0.06, -0.1, 0.03, 0.055);
      pen.disc(pen.look.ink, 0.32, -0.04, 0.025);
      pen.disc(a, -0.2, 0.08, 0.045, 0.03);
    },
  ],
  [
    // A small fish
    (pen, a) => {
      pen.poly(a, [[-0.2, 0], [-0.5, -0.24], [-0.44, 0], [-0.5, 0.24]]);
      pen.ball(a, 0.1, 0, 0.38, 0.25);
      pen.disc(pen.look.pale, 0.3, -0.06, 0.06);
      pen.disc(pen.look.ink, 0.31, -0.06, 0.03);
      for (const x of [-0.08, 0.05]) pen.arc(light(pen.look, a, 0.5), 0.035, x, 0, 0.11, -1, 1);
    },
    // A fish with teeth
    (pen, a) => {
      const color = deep(pen.look, a, 0.18);
      pen.poly(color, [[-0.28, 0.02], [-0.56, -0.32], [-0.46, 0.02], [-0.56, 0.34]]);
      pen.poly(color, [[-0.1, -0.24], [0.02, -0.54], [0.18, -0.22]]);
      pen.form(color, (c) => {
        c.moveTo(-0.38, 0.02);
        c.bezierCurveTo(-0.2, -0.42, 0.34, -0.4, 0.54, -0.08);
        c.lineTo(0.2, 0.08);
        c.lineTo(0.46, 0.22);
        c.bezierCurveTo(0.24, 0.42, -0.2, 0.38, -0.38, 0.02);
      });
      for (let i = 0; i < 3; i++) {
        pen.facet(pen.look.pale, [0.28 + i * 0.08, 0.04 - i * 0.038], [0.36 + i * 0.08, 0.002 - i * 0.038], [0.33 + i * 0.07, 0.1 - i * 0.03]);
        if (i < 2) pen.facet(pen.look.pale, [0.25 + i * 0.09, 0.11 + i * 0.045], [0.33 + i * 0.09, 0.155 + i * 0.045], [0.32 + i * 0.08, 0.06 + i * 0.045]);
      }
      pen.disc(pen.look.pale, 0.2, -0.15, 0.065);
      pen.disc(pen.look.ink, 0.22, -0.14, 0.033);
      pen.line(pen.look.ink, 0.035, [0.1, -0.25], [0.29, -0.19]);
    },
    // A whale
    (pen, a, b) => {
      pen.form(a, (c) => {
        c.moveTo(0.5, 0.08);
        c.bezierCurveTo(0.5, -0.36, -0.04, -0.34, -0.2, -0.04);
        c.quadraticCurveTo(-0.3, 0.1, -0.4, -0.06);
        c.quadraticCurveTo(-0.62, -0.1, -0.58, -0.3);
        c.quadraticCurveTo(-0.44, -0.3, -0.4, -0.2);
        c.quadraticCurveTo(-0.34, -0.34, -0.2, -0.32);
        c.quadraticCurveTo(-0.24, -0.1, -0.3, 0);
        c.bezierCurveTo(-0.36, 0.42, 0.44, 0.44, 0.5, 0.08);
      });
      pen.form(light(pen.look, a, 0.7), (c) => {
        c.moveTo(0.48, 0.12);
        c.quadraticCurveTo(0.14, 0.2, -0.12, 0.3);
        c.bezierCurveTo(0.14, 0.42, 0.42, 0.36, 0.48, 0.12);
      }, 0);
      pen.disc(pen.look.ink, 0.3, 0.02, 0.035);
      for (const side of [-1, 1]) pen.curve(b, 0.05, [[0.2, -0.28], [0.2 + side * 0.04, -0.46], [0.2 + side * 0.17, -0.5], [0.2 + side * 0.22, -0.4]]);
    },
    // A sea monster with a ship
    (pen, a, b) => {
      const skin = near(pen.look, 340, 0.45);
      for (const [x, far, up] of [[-0.3, -0.56, -0.3], [-0.18, -0.34, 0.38], [0.18, 0.34, 0.38], [0.3, 0.52, 0.2]] as const) pen.limb(skin, [[x * 0.6, 0.12], [x, 0.34], [far * 0.95, 0.36 + (up > 0 ? 0.1 : -0.1)], [far, up]], [0.1, 0.085, 0.06, 0.025]);
      pen.limb(skin, [[0.12, 0.1], [0.36, 0.14], [0.46, -0.1], [0.36, -0.26]], [0.09, 0.075, 0.05, 0.03]);
      pen.at(0.34, -0.3, 0.3, (ship) => {
        ship.line(ship.look.ink, 0.1, [0, 0], [0, -0.8]);
        ship.poly(ship.look.pale, [[0.06, -0.75], [0.5, -0.2], [0.06, -0.14]], 0.09);
        ship.poly(b, [[-0.55, 0], [0.55, 0], [0.36, 0.34], [-0.36, 0.34]], 0.09);
      }, -0.4);
      pen.form(skin, (c) => {
        c.moveTo(-0.24, 0.18);
        c.bezierCurveTo(-0.52, -0.56, 0.32, -0.62, 0.14, 0.18);
        c.quadraticCurveTo(-0.05, 0.3, -0.24, 0.18);
      });
      for (const x of [-0.16, 0.04]) {
        pen.ball(pen.look.pale, x, -0.04, 0.075, 0.075, 0, 0.022);
        pen.disc(pen.look.ink, x + 0.01, -0.03, 0.035);
      }
      pen.line(pen.look.ink, 0.035, [-0.25, -0.17], [-0.09, -0.11]);
      pen.line(pen.look.ink, 0.035, [0.13, -0.17], [-0.03, -0.11]);
      pen.disc(a, -0.06, -0.3, 0.05, 0.035);
    },
  ],
  [
    // A flower
    (pen, a, b) => {
      const green = near(pen.look, 130, 0.42);
      pen.curve(green, 0.06, [[0, -0.05], [0.05, 0.24], [0, 0.52]]);
      pen.limb(green, [[0.03, 0.34], [0.26, 0.18]], [0.02, 0.08], 0);
      for (let i = 0; i < 6; i++) pen.ball(a, Math.cos(i * 1.047) * 0.21, -0.16 + Math.sin(i * 1.047) * 0.21, 0.14);
      pen.ball(b, 0, -0.16, 0.13);
    },
    // Two hearts
    (pen, a, b) => {
      pen.at(-0.14, -0.06, 0.78, (one) => one.form(a, heartPath, 0.05), -0.2);
      pen.at(0.22, 0.16, 0.55, (two) => two.form(b, heartPath, 0.07), 0.25);
    },
    // A ring
    (pen, a) => {
      const gold = near(pen.look, 47, 0.8);
      pen.form(gold, (c) => {
        c.arc(0, 0.16, 0.34, 0, TAU);
        c.moveTo(0.23, 0.16);
        c.arc(0, 0.16, 0.23, 0, TAU, true);
      });
      pen.poly(light(pen.look, a, 0.4), [[-0.2, -0.34], [-0.1, -0.5], [0.1, -0.5], [0.2, -0.34], [0, -0.1]]);
      pen.facet(light(pen.look, a, 0.8), [-0.2, -0.34], [-0.06, -0.34], [0, -0.1]);
      pen.line(deep(pen.look, a, 0.5), 0.02, [-0.2, -0.34], [0.2, -0.34]);
      for (const [x, y] of [[-0.38, -0.3], [0.4, -0.34], [0.46, 0.0]]) pen.at(x, y, 0.1, (spark) => spark.facet(gold, [0, -1], [0.25, -0.25], [1, 0], [0.25, 0.25], [0, 1], [-0.25, 0.25], [-1, 0], [-0.25, -0.25]));
    },
    // A pram with three babies
    (pen, a, b) => {
      for (const [i, x] of [-0.28, -0.04, 0.2].entries()) {
        pen.ball(pick(pen.look.skins, i / 3), x, -0.1 - (i % 2) * 0.05, 0.135);
        pen.form([b, pen.look.pale, b][i], (c) => c.ellipse(x, -0.14 - (i % 2) * 0.05, 0.14, 0.13, 0, Math.PI, TAU));
        eyeDots(pen, x, -0.08 - (i % 2) * 0.05, 0.045, 0.016);
        smile(pen, x, -0.06 - (i % 2) * 0.05, 0.035);
      }
      pen.curve(pen.look.ink, 0.045, [[0.44, 0.02], [0.52, -0.16], [0.62, -0.18]]);
      pen.form(a, (c) => {
        c.moveTo(-0.48, 0);
        c.lineTo(0.46, 0);
        c.bezierCurveTo(0.42, 0.34, -0.42, 0.34, -0.48, 0);
      });
      pen.line(light(pen.look, a, 0.6), 0.05, [-0.45, 0.07], [0.42, 0.07]);
      for (const x of [-0.25, 0.23]) {
        pen.ball(pen.look.pale, x, 0.36, 0.13, 0.13, 0, 0.05);
        pen.disc(pen.look.ink, x, 0.36, 0.035);
      }
    },
  ],
  [
    // An egg
    (pen, a) => {
      pen.form(light(pen.look, a, 0.6), (c) => {
        c.moveTo(0, -0.46);
        c.bezierCurveTo(0.24, -0.46, 0.36, -0.06, 0.36, 0.12);
        c.bezierCurveTo(0.36, 0.52, -0.36, 0.52, -0.36, 0.12);
        c.bezierCurveTo(-0.36, -0.06, -0.24, -0.46, 0, -0.46);
      });
      for (const [x, y, r] of [[-0.12, -0.14, 0.06], [0.14, 0.02, 0.08], [-0.14, 0.2, 0.07], [0.08, 0.28, 0.05], [0.06, -0.28, 0.045]]) pen.disc(a, x, y, r);
    },
    // A chick
    (pen) => {
      const yellow = near(pen.look, 48, 0.8);
      const orange = near(pen.look, 28, 0.55);
      for (const x of [-0.1, 0.1]) pen.line(orange, 0.05, [x, 0.28], [x, 0.48], [x + 0.08, 0.48]);
      pen.ball(yellow, -0.02, 0.08, 0.34, 0.28);
      pen.poly(yellow, [[-0.28, 0.02], [-0.52, -0.1], [-0.3, 0.18]]);
      pen.ball(yellow, 0.16, -0.24, 0.21);
      pen.poly(orange, [[0.34, -0.3], [0.54, -0.22], [0.34, -0.15]]);
      pen.disc(pen.look.ink, 0.22, -0.28, 0.035);
      pen.limb(deep(pen.look, yellow, 0.18), [[0.02, 0.06], [-0.22, 0.1]], [0.1, 0.03], 0);
    },
    // A big bird that runs
    (pen, a) => {
      const leg = near(pen.look, 20, 0.6);
      for (const [x0, x1, y1, x2, y2] of [[-0.02, 0.2, 0.3, 0.06, 0.52], [-0.12, -0.24, 0.34, -0.42, 0.4]]) pen.line(leg, 0.055, [x0, 0.12], [x1, y1], [x2, y2], [x2 + 0.1, y2]);
      pen.limb(leg, [[0.12, 0], [0.3, -0.12], [0.22, -0.34], [0.32, -0.44]], [0.05, 0.04, 0.035, 0.04]);
      pen.ball(leg, 0.32, -0.45, 0.09, 0.08);
      pen.poly(near(pen.look, 40, 0.7), [[0.38, -0.49], [0.56, -0.42], [0.38, -0.39]]);
      pen.disc(pen.look.ink, 0.33, -0.47, 0.025);
      const points = Array.from({ length: 22 }, (_, i): Dot => [-0.08 + Math.cos((i / 22) * TAU) * (i % 2 ? 0.35 : 0.28), Math.sin((i / 22) * TAU) * (i % 2 ? 0.26 : 0.2)]);
      pen.blob(a, points);
      for (const y of [-0.12, 0.02]) pen.limb(pen.look.pale, [[-0.32, y], [-0.54, y - 0.12]], [0.08, 0.05]);
    },
    // A dinosaur
    (pen, a, b) => {
      const skin = near(pen.look, 150, 0.5);
      pen.limb(skin, [[-0.1, 0.22], [-0.36, 0.34], [-0.6, 0.18]], [0.17, 0.09, 0.01]);
      for (const x of [-0.12, 0.08]) pen.limb(skin, [[x, 0.2], [x + 0.02, 0.44], [x + 0.12, 0.47]], [0.11, 0.07, 0.045]);
      for (const [x, y, turn] of [[-0.42, 0.2, -0.5], [-0.27, 0.05, -0.75], [-0.2, -0.13, -1.05], [-0.15, -0.32, -1.2]]) pen.at(x, y, 1, (spike) => spike.poly(b, [[-0.08, 0.04], [0.08, 0.04], [0, -0.15]]), turn);
      pen.limb(skin, [[-0.06, 0.24], [-0.04, 0], [0.0, -0.22]], [0.2, 0.17, 0.12]);
      pen.form(skin, (c) => {
        c.moveTo(-0.14, -0.26);
        c.bezierCurveTo(-0.16, -0.62, 0.22, -0.56, 0.5, -0.4);
        c.lineTo(0.48, -0.28);
        c.lineTo(0.18, -0.26);
        c.lineTo(0.4, -0.14);
        c.quadraticCurveTo(0.1, -0.06, -0.14, -0.26);
      });
      for (let i = 0; i < 3; i++) pen.facet(pen.look.pale, [0.23 + i * 0.09, -0.265], [0.31 + i * 0.09, -0.27], [0.27 + i * 0.09, -0.19]);
      pen.ball(pen.look.pale, 0.1, -0.42, 0.055, 0.055, 0, 0.02);
      pen.disc(pen.look.ink, 0.12, -0.415, 0.026);
      pen.limb(skin, [[0.08, -0.02], [0.24, 0.04], [0.28, -0.05]], [0.045, 0.035, 0.03]);
      pen.disc(a, -0.02, 0.12, 0.06, 0.09);
    },
  ],
];

/** What holds the picture: a small round balloon that ends as a burst */
function balloonPath(stage: number): (c: Ctx) => void {
  if (stage === 0) return (c) => c.ellipse(0, 0, 0.92, 0.84, 0, 0, TAU);
  const around = (n: number, r: (i: number) => number) => Array.from({ length: n }, (_, i): Dot => [Math.cos((i / n) * TAU) * r(i), Math.sin((i / n) * TAU) * r(i) * 0.9]);
  if (stage === 1) return (c) => c.roundRect(-0.98, -0.82, 1.96, 1.64, 0.5);
  if (stage === 2) return (c) => traceSmooth(c, around(36, (i) => (i % 4 < 2 ? 1.05 : 0.94)));
  return (c) => {
    for (const point of around(30, (i) => (i % 2 ? 1.2 + ((i * 7) % 5) * 0.03 : 0.95))) c.lineTo(...point);
    c.closePath();
  };
}

// ── The village ─────────

interface Home {
  kind: number;
  wall: string;
  roof: string;
  door: string;
  phone: string;
  wear: Wear;
  gesture: number;
}
const HOUSE = 0.245;

function drawHome(pen: Pen, { kind, wall, roof, door, phone, wear, gesture }: Home, lit: string) {
  const { look } = pen;
  const ridge = kind === 3 ? -1.46 : kind === 2 ? -1.24 : -1.2;
  const beam = deep(look, wall, 0.55);
  // Chimney with smoke
  if (kind !== 3) {
    pen.box(deep(look, roof, 0.3), 0.26, ridge + 0.04, 0.13, 0.34);
    for (const [x, y, r] of [[0.36, ridge - 0.06, 0.05], [0.43, ridge - 0.15, 0.065], [0.4, ridge - 0.27, 0.085]]) pen.disc(withAlpha(look.pale, look.night ? 0.3 : 0.75), x, y, r);
  }
  pen.box(wall, -0.55, -0.82, 1.1, 0.84);
  if (kind === 1) {
    for (const x of [-0.53, 0.53]) pen.line(beam, 0.05, [x, -0.8], [x, 0]);
    pen.line(beam, 0.045, [0.12, -0.8], [0.12, 0]);
    pen.line(beam, 0.045, [0.14, -0.46], [0.52, -0.46]);
    pen.line(beam, 0.04, [0.14, -0.46], [0.52, -0.78]);
  } else if (kind === 5) for (let i = 1; i < 11; i++) pen.line(deep(look, wall, 0.2), 0.018, [-0.55 + i * 0.1, -0.8], [-0.55 + i * 0.1, 0]);
  else if (kind === 0) for (const [x, y] of [[0.32, -0.66], [0.44, -0.58], [-0.5, -0.12], [-0.42, -0.06], [0.48, -0.5]]) pen.flat(deep(look, wall, 0.18), x - 0.05, y, 0.1, 0.045, 0.01);
  // Roof with rows of tiles
  const roofPath = (c: Ctx) => {
    if (kind === 2) {
      c.moveTo(-0.68, -0.7);
      c.bezierCurveTo(-0.5, -1.0, -0.3, ridge, 0, ridge);
      c.bezierCurveTo(0.3, ridge, 0.5, -1.0, 0.68, -0.7);
      for (let i = 0; i < 6; i++) c.quadraticCurveTo(0.68 - (i + 0.5) * 0.2267, -0.62, 0.68 - (i + 1) * 0.2267, -0.72);
    } else if (kind === 3) {
      c.moveTo(-0.64, -0.74);
      c.lineTo(0, ridge);
      c.lineTo(0.64, -0.74);
    } else if (kind === 5) {
      c.moveTo(-0.62, -0.76);
      c.lineTo(-0.46, -1.06);
      c.lineTo(0, ridge);
      c.lineTo(0.46, -1.06);
      c.lineTo(0.62, -0.76);
    } else {
      c.moveTo(-0.66, -0.74);
      c.lineTo(-0.42, ridge + 0.04);
      c.lineTo(0.42, ridge + 0.04);
      c.lineTo(0.66, -0.74);
    }
    c.closePath();
  };
  pen.form(roof, roofPath);
  pen.clip(roofPath, () => {
    const shade = deep(look, roof, 0.24);
    if (kind === 2) for (let i = -7; i <= 7; i++) pen.line(shade, 0.022, [i * 0.035, ridge + 0.05], [i * 0.1, -0.66]);
    else for (let row = 0; row < 6; row++) pen.stroke(shade, 0.02, (c) => {
      for (let i = -6; i <= 6; i++) c.arc(i * 0.12 + (row % 2) * 0.06, ridge + 0.1 + row * 0.115, 0.06, 0, Math.PI);
    });
  });
  if (kind === 3) {
    pen.line(look.ink, 0.025, [0, ridge], [0, ridge - 0.22]);
    pen.poly(door, [[0, ridge - 0.22], [0.2, ridge - 0.16], [0, ridge - 0.1]], 0.02);
  }
  // Door
  pen.box(door, 0.21, -0.42, 0.24, 0.43, kind === 2 ? [0.12, 0.12, 0, 0] : [0.02, 0.02, 0, 0]);
  pen.disc(look.pale, 0.4, -0.2, 0.022);
  pen.flat(lit, 0.27, -0.35, 0.12, 0.09, 0.02);
  // Somebody leans out of the window with the telephone
  pen.box(lit, -0.46, -0.76, 0.52, 0.5, kind === 2 ? 0.1 : 0.02);
  const phoneAt: Dot = [0.03, -0.295];
  pen.clip((c) => c.rect(-1.2, -2, 2.4, 1.735), () => {
    pen.at(-0.2, -0.265 + 0.61 * 1.62, 1.62, (person) => {
      const far: readonly [Dot, Dot] = gesture < 0.34 ? [[-0.15, -0.72], [-0.22, -0.9]] : gesture < 0.67 ? [[-0.13, -0.68], [-0.05, -0.8]] : [[-0.16, -0.66], [-0.27, -0.68]];
      drawPerson(person, wear, { hip: [0, -0.5], neck: [0, -0.8], face: 1, legs: [[[0, -0.3], [0, -0.1]], [[0, -0.3], [0, -0.1]]], arms: [far, [[0.13, -0.7], [0.085, -0.85]]] });
      // The receiver lies between ear and mouth
      person.limb(phone, [[0.072, -0.94], [0.1, -0.89], [0.078, -0.83]], [0.013, 0.012, 0.013], 0.014);
      for (const [x, y] of [[0.066, -0.946], [0.07, -0.824]]) person.ball(phone, x, y, 0.024, 0.02, 0.5, 0.012);
    }, 0, false, 0.018);
  });
  pen.curve(look.ink, 0.016, [[-0.07, -0.61], [0.0, -0.53], [0.05, -0.46], [0.02, -0.38]]);
  pen.poly(phone, [[phoneAt[0] - 0.09, phoneAt[1] + 0.03], [phoneAt[0] + 0.09, phoneAt[1] + 0.03], [phoneAt[0] + 0.05, phoneAt[1] - 0.09], [phoneAt[0] - 0.05, phoneAt[1] - 0.09]]);
  pen.disc(look.pale, phoneAt[0], phoneAt[1] - 0.025, 0.032);
  pen.box(deep(look, wall, 0.4), -0.5, -0.27, 0.62, 0.05, 0.01);
  // Flowers under the window
  for (let i = 0; i < 6; i++) {
    pen.disc(near(look, 130, 0.42), -0.41 + i * 0.08, -0.215, 0.05);
    if (i % 2) pen.disc(i % 4 === 1 ? roof : look.pale, -0.41 + i * 0.08, -0.235, 0.032);
  }
  pen.box(near(look, 26, 0.44), -0.44, -0.2, 0.48, 0.075, 0.01);
}

// scheme-mode: background tints the hills, roofs, rumours and clothes take turns through the palette
export const telephoneLineGossip: PatternGenerator = {
  name: 'telephone-line-gossip',
  displayName: 'Telephone Line Gossip',
  description:
    'A hillside village linked by telephone lines, where people lean from their windows with old telephones and gossip grows from house to house: a mouse becomes a cat, a tiger and a dragon, a flower ends as a pram, an egg as a dinosaur.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const houseSize = getParam(options, paramDefs, 'houseSize');
    const lines = Math.round(getParam(options, paramDefs, 'lines'));
    const rumours = getParam(options, paramDefs, 'rumours');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = (Math.min(width, height) * houseSize) / granularity;
    const plan = forkRand(rand);
    const [slideX, slideY, firstHill, firstTopic, firstStage] = rolls(plan, 5);
    const homeAt = forkPlaces(rand);
    const gardenAt = forkPlaces(rand);
    const wireAt = forkPlaces(rand);
    const colors = look.single ? [look.brights[0], ink, look.brights[1]] : look.brights;
    const inside = look.night ? lerpColor(pale, ink, 0.04) : lerpColor(pale, '#ffffff', 0.35);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.005);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [down, across] = [0.5, 0.415];
    const [offX, offY] = [(slideX - 0.5) * across, down * 0.86 + (slideY - 0.5) * 0.1];
    const hues = look.single ? [look.brights[0]] : [nearestHue(look.brights, 130), nearestHue(look.brights, 45), nearestHue(look.brights, 205), nearestHue(look.brights, 20)];
    const hills = hues.map((color) => (look.single ? lerpColor(bg, look.night ? pale : ink, 0.12) : look.night ? toned(look, lerpColor(bg, color, 0.36), 0.2) : lerpColor(bg, color, 0.32)));
    const lit = look.night ? near(look, 48, 0.86) : lerpColor(ink, near(look, 48, 0.9), 0.28);
    const pole = near(look, 26, look.night ? 0.42 : 0.36);
    const wire = look.night ? lerpColor(ink, pale, 0.55) : lerpColor(ink, pale, 0.12);
    const topicColors = [0, 1, 2, 3].map((i) => distinct(inside, [colors[(i + Math.floor(firstTopic * 7)) % colors.length], ...colors, ink], 120));

    const firstRow = Math.floor((-halfY - offY) / down) - 1;
    const lastRow = Math.ceil((halfY - offY) / down) + 1;
    const from = Math.floor((-halfX - offX) / across) - 2;
    const to = Math.ceil((halfX - offX) / across) + 2;
    const slopeOf = (row: number) => (x: number) => Math.sin(x * 2.3 + row * 2.1) * 0.032 + Math.sin(x * 5.1 + row) * 0.01;
    const shiftOf = (row: number) => (Math.abs(row) % 2) * 0.5;
    const poleHead = (row: number, i: number): Dot => {
      const x = offX + (i + shiftOf(row)) * across;
      return [x, offY + row * down + slopeOf(row)(x) - 0.355];
    };
    const sag = (a: Dot, b: Dot, drop: number, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t) + drop * 4 * t * (1 - t)];
    const hang = (color: string, thick: number, a: Dot, b: Dot, drop: number) => pen.stroke(color, thick, (c) => {
      c.moveTo(...a);
      c.quadraticCurveTo((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + drop * 2, ...b);
    });

    for (let row = firstRow; row <= lastRow; row++) {
      const ground = offY + row * down;
      const slope = slopeOf(row);
      const count = hills.length;
      const hill = lerpColor(hills[(((row + Math.floor(firstHill * count)) % count) + count) % count], ink, row % 2 ? 0.05 : 0);
      const strong = lerpColor(hill, look.night ? pale : ink, 0.13);
      const steps = Math.ceil(halfX / 0.05) + 1;
      const crest = (c: Ctx, dy: number) => {
        for (let i = -steps; i <= steps; i++) c.lineTo(i * 0.05, ground - 0.085 + dy + slope(i * 0.05));
      };
      // Lines that run from this village down to the next one
      for (let i = from; i <= to; i++) if (wireAt(row, i)() < 0.55) hang(wire, 0.0035, poleHead(row, i), poleHead(row + 1, i + (wireAt(row, i + 5000)() < 0.5 ? 0 : 1)), 0.05);
      pen.form(hill, (c) => {
        c.moveTo(-steps * 0.05, ground + down * 1.4);
        crest(c, 0);
        c.lineTo(steps * 0.05, ground + down * 1.4);
        c.closePath();
      }, 0);
      for (const dy of [0.1, 0.17, 0.24]) pen.stroke(strong, 0.006, (c) => crest(c, dy));

      // Trees and sheep behind
      for (let i = from; i <= to; i++) {
        const [there, dx, tall, sort] = rolls(gardenAt(row, i), 4);
        const x = offX + (i + shiftOf(row) + 0.06 + dx * 0.12) * across;
        const y = ground + slope(x) - 0.03;
        if (there < 0.62) pen.at(x, y, 0.075 + tall * 0.05, (tree) => {
          const green = toned(look, near(look, 130, 0.5), look.night ? 0.42 : 0.5);
          tree.line(deep(look, pole, 0.3), 0.12, [0, 0], [0, -0.7]);
          if (sort < 0.5) for (const [k, w] of [[-0.35, 0.62], [-0.8, 0.5], [-1.2, 0.36]]) tree.poly(green, [[-w, k], [w, k], [0, k - 0.75]], 0.05);
          else {
            tree.ball(green, 0, -1.05, 0.56, 0.62, 0, 0.05);
            for (const [k, l] of [[-0.2, -1.2], [0.2, -0.95], [-0.05, -0.75]]) tree.arc(deep(look, green, 0.3), 0.05, k, l, 0.13, 0.2, 2.6);
          }
        });
      }

      // Poles and the lines between them
      const spread = (k: number) => (lines > 1 ? k / (lines - 1) - 0.5 : 0);
      for (let i = from; i <= to; i++) {
        const [a, b] = [poleHead(row, i), poleHead(row, i + 1)];
        const [bird, where, size] = rolls(wireAt(row, i + 9000), 3);
        for (let k = 0; k < lines; k++) {
          const step = spread(k) * 0.09;
          hang(wire, 0.0038, [a[0] + step, a[1] + Math.abs(spread(k)) * 0.004], [b[0] + step, b[1]], 0.045 + k * 0.007);
        }
        const count = bird < 0.6 ? 1 + Math.floor(size * 3) : 0;
        for (let k = 0; k < count; k++) {
          const [x, y] = sag([a[0] - (lines > 1 ? 0.045 : 0), a[1]], [b[0] - (lines > 1 ? 0.045 : 0), b[1]], 0.0245, 0.1 + where * 0.12 + k * 0.075);
          pen.at(x, y, 0.024, (small) => {
            small.limb(lerpColor(ink, pale, 0.12), [[-0.5, 0.35], [-0.1, -0.45], [0.05, -0.75]], [0.08, 0.36, 0.25], 0);
            small.facet(near(look, 40, 0.7), [0.22, -0.95], [0.6, -0.8], [0.22, -0.68]);
            small.disc(pale, 0.1, -0.85, 0.06);
          }, 0, where > 0.5);
        }
      }
      for (let i = from; i <= to; i++) {
        const [x, y] = poleHead(row, i);
        pen.at(x, y, 1, (post) => {
          post.box(pole, -0.0085, -0.02, 0.017, 0.36, 0.003);
          post.box(pole, -0.062, -0.008, 0.124, 0.014, 0.003);
          post.line(deep(look, pole, 0.4), 0.006, [-0.045, 0.006], [0, 0.05]);
          post.line(deep(look, pole, 0.4), 0.006, [0.045, 0.006], [0, 0.05]);
          for (const dx of [-0.045, 0.045]) post.box(pale, dx - 0.006, -0.026, 0.012, 0.02, 0.004, 0.003);
        });
      }

      // Houses, and what their people make of the news
      const talks: (() => void)[] = [];
      for (let i = from; i <= to; i++) {
        const own = homeAt(row, i);
        const [kind, wallRoll, roofRoll, doorRoll, skinRoll, hairRoll, topRoll, style, gesture, jitter, turned, grown] = rolls(own, 12);
        const x = offX + (i + shiftOf(row) + 0.5 + (jitter - 0.5) * 0.06) * across;
        if (Math.abs(x) > halfX + 0.42) continue;
        const y = ground + slope(x) + 0.004;
        const place = i + row * 3 + Math.floor(firstStage * 4);
        const mirror = turned < 0.4;
        const tall = HOUSE * mix(0.93, 1.06, grown);
        const stage = ((place % 4) + 4) % 4;
        const series = Math.floor(place / 4);
        const topic = (((series + row * 2 + Math.floor(firstTopic * 4)) % 4) + 4) % 4;
        const tint = topicColors[topic];
        const wall = look.single ? lerpColor(pale, ink, look.night ? 0.42 : 0.06) : lerpColor(toned(look, pick(colors, wallRoll), look.night ? 0.62 : 0.86), pale, look.night ? 0.1 : 0.4);
        const roof = look.single ? pick([ink, lerpColor(pale, ink, 0.6)], roofRoll) : distinct(hill, [pick(colors, roofRoll), ...colors], 90);
        const skin = pick(look.skins, skinRoll);
        const top = distinct(skin, [pick(colors, topRoll), ...colors, ink], 80);
        pen.disc(withAlpha(ink, look.night ? 0.35 : 0.16), x, y, HOUSE * 0.68, 0.017);
        pen.at(x, y, tall, (home) => drawHome(home, {
          kind: Math.floor(kind * 6),
          wall,
          roof,
          door: distinct(wall, [pick(withoutColor(colors, roof), doorRoll), ...colors, ink], 90),
          phone: distinct(lit, [tint, ink, pale], 60),
          wear: { skin, hair: pick(look.hairs, hairRoll), top, low: top, trim: pale, shoe: ink, skirt: false, style: Math.floor(style * 8) },
          gesture,
        }, lit), 0, mirror, 0.02);

        // The news runs on in the colour of its rumour, louder at every house.
        const [here, next] = [poleHead(row, i), poleHead(row, i + 1)];
        const lead: Dot = [x - 0.03, y - HOUSE * 1.16];
        talks.push(() => {
          hang(tint, 0.0075, lead, next, 0.012);
          if (stage > 0) hang(tint, 0.0075, here, lead, 0.012);
          for (let k = 0; k < 5; k++) {
            const t = (k + 0.7) / 5.4;
            const [px, py] = sag(lead, next, 0.012, t);
            pen.ball(tint, px, py, 0.0055 + stage * 0.0016 + k * 0.0004, undefined, 0, 0.003);
          }
        });
        const size = mix(0.074, 0.074 + 0.075 * rumours, stage / 3) * (0.86 + rumours * 0.18);
        const [bx, by] = [x + (mirror ? -1 : 1) * (stage === 3 ? -0.01 : 0.035), y - HOUSE * 1.2 - size * 0.86];
        const mouth: Dot = [x + (mirror ? -0.03 : 0.03) * tall, y - tall * 0.71];
        talks.push(() => {
          const reach = Math.hypot(mouth[0] - bx, mouth[1] - by);
          const [ux, uy] = [(mouth[0] - bx) / reach, (mouth[1] - by) / reach];
          const [start, end] = [size * 0.5, reach - 0.018];
          const point = (along: number, side: number): Dot => [bx + ux * along - uy * side, by + uy * along + ux * side];
          const tail = (wide: number, tip: number) => (c: Ctx) => {
            c.moveTo(...point(start, -wide));
            c.quadraticCurveTo(...point(size * 1.1, -wide * 0.5), ...point(tip, 0));
            c.quadraticCurveTo(...point(size * 1.1, wide * 1.1), ...point(start, wide));
            c.closePath();
          };
          pen.form(tint, tail(size * 0.34, end));
          pen.at(bx, by, size, (balloon) => {
            balloon.form(tint, balloonPath(stage), 0.06);
            balloon.at(0, 0, stage === 3 ? 0.88 : 0.85, (inner) => inner.form(inside, balloonPath(stage), 0));
          });
          pen.form(inside, tail(size * 0.2, end - size * 0.32), 0);
          const other = distinct(tint, [colors[(colors.indexOf(tint) + 1 + colors.length) % colors.length], ...colors, ink], 90);
          pen.at(bx, by, size * (stage === 3 ? 1.4 : 1.24), (picture) => RUMOURS[topic][stage](picture, tint, other), 0, false, 0.035);
        });
      }
      for (const paint of talks) paint();
    }
    ctx.restore();
  },
};
