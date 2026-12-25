import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bottleSize', label: 'Bottle Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'weather', label: 'Weather (calm to wild)', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'workshop', label: 'Workshop', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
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


// ── Ships. The water line is y = 0; a ship is about two units long and 1.3 tall. ─────────

interface Paint {
  hull: string;
  band: string;
  sail: string;
  stripe: string;
  wood: string;
}
type Ship = (pen: Pen, paint: Paint) => void;

/** A square sail full of wind */
function squareSail(pen: Pen, x: number, top: number, bottom: number, w1: number, w2: number, color: string, stripe?: string) {
  const belly = (w2 + w1) * 0.12;
  const path = (c: Ctx) => {
    c.moveTo(x - w1 / 2, top);
    c.quadraticCurveTo(x - w2 / 2 + belly * 0.4, (top + bottom) / 2, x - w2 / 2, bottom);
    c.quadraticCurveTo(x + belly, bottom - (bottom - top) * 0.3, x + w2 / 2, bottom);
    c.quadraticCurveTo(x + w2 / 2 + belly, (top + bottom) / 2, x + w1 / 2, top);
    c.closePath();
  };
  pen.form(color, path);
  if (stripe) pen.clip(path, () => {
    for (let i = -2; i < 3; i++) pen.flat(stripe, x + (i - 0.25) * w2 * 0.27, top - 0.05, w2 * 0.135, bottom - top + 0.1);
  });
  pen.curve(deep(pen.look, color, 0.22), 0.016, [[x - w2 * 0.28, bottom - (bottom - top) * 0.2], [x, bottom - (bottom - top) * 0.34], [x + w2 * 0.3, bottom - (bottom - top) * 0.2]]);
  pen.line(pen.look.ink, 0.022, [x - w1 * 0.56, top], [x + w1 * 0.56, top]);
}
const triSail = (pen: Pen, color: string, a: Dot, b: Dot, c: Dot, puff = 0.08) => pen.form(color, (ctx) => {
  ctx.moveTo(...a);
  ctx.quadraticCurveTo((a[0] + b[0]) / 2 + puff, (a[1] + b[1]) / 2, ...b);
  ctx.quadraticCurveTo((b[0] + c[0]) / 2, (b[1] + c[1]) / 2 - puff * 0.5, ...c);
  ctx.closePath();
});
const pennant = (pen: Pen, color: string, x: number, y: number, long = 0.24) => pen.form(color, (c) => {
  c.moveTo(x, y - 0.045);
  c.quadraticCurveTo(x - long * 0.5, y - 0.09, x - long, y - 0.02);
  c.quadraticCurveTo(x - long * 0.5, y + 0.0, x, y + 0.045);
  c.closePath();
});
const mast = (pen: Pen, x: number, top: number, wood: string, w = 0.032) => pen.line(wood, w, [x, 0], [x, top]);
const portholes = (pen: Pen, y: number, from: number, to: number, count: number, color: string, r = 0.026) => {
  for (let i = 0; i < count; i++) pen.disc(color, mix(from, to, i / (count - 1)), y, r);
};

const SHIPS: readonly Ship[] = [
  // Three-master
  (pen, { hull, band, sail, wood }) => {
    for (const [x, top] of [[-0.52, -1.08], [0, -1.28], [0.48, -1.12]]) mast(pen, x, top, wood);
    pen.line(wood, 0.036, [0.7, -0.22], [1.2, -0.44]);
    triSail(pen, sail, [0.55, -0.98], [0.78, -0.3], [1.16, -0.44]);
    triSail(pen, light(pen.look, sail, 0.4), [0.53, -0.72], [0.62, -0.28], [0.95, -0.35]);
    for (const [x, top, s] of [[-0.52, -1.02, 0.86], [0, -1.2, 1], [0.48, -1.05, 0.9]]) {
      squareSail(pen, x, top + 0.58 * s, -0.24, 0.42 * s, 0.46 * s, sail);
      squareSail(pen, x, top + 0.27 * s, top + 0.55 * s, 0.36 * s, 0.42 * s, sail);
      squareSail(pen, x, top + 0.02, top + 0.24 * s, 0.24 * s, 0.34 * s, sail);
      pennant(pen, band, x, top - 0.05);
    }
    triSail(pen, sail, [-0.56, -0.62], [-0.62, -0.26], [-0.98, -0.36], -0.02);
    pen.form(hull, (c) => {
      c.moveTo(-0.98, -0.3);
      c.lineTo(-0.78, -0.2);
      c.quadraticCurveTo(0, -0.12, 0.92, -0.28);
      c.quadraticCurveTo(0.76, 0.12, 0.6, 0.16);
      c.lineTo(-0.8, 0.16);
      c.quadraticCurveTo(-0.92, 0, -0.98, -0.3);
    });
    pen.curve(band, 0.055, [[-0.9, -0.13], [0, -0.055], [0.8, -0.14]]);
    portholes(pen, -0.075, -0.66, 0.5, 8, pen.look.ink, 0.02);
  },
  // Galleon with a high stern
  (pen, { hull, band, sail, stripe, wood }) => {
    for (const [x, top] of [[-0.42, -1.08], [0.2, -1.26]]) mast(pen, x, top, wood, 0.045);
    pen.line(wood, 0.04, [0.7, -0.3], [1.14, -0.56]);
    squareSail(pen, -0.42, -0.98, -0.5, 0.42, 0.56, sail, stripe);
    squareSail(pen, 0.2, -0.76, -0.24, 0.6, 0.72, sail, stripe);
    squareSail(pen, 0.2, -1.18, -0.82, 0.4, 0.54, sail);
    triSail(pen, stripe, [0.98, -0.46], [0.9, -0.2], [0.6, -0.34], 0.03);
    pennant(pen, band, 0.2, -1.28, 0.34);
    pennant(pen, stripe, -0.42, -1.1, 0.26);
    pen.form(hull, (c) => {
      c.moveTo(-1, -0.66);
      c.lineTo(-0.56, -0.56);
      c.lineTo(-0.56, -0.36);
      c.lineTo(-0.3, -0.33);
      c.lineTo(-0.3, -0.2);
      c.quadraticCurveTo(0.2, -0.12, 0.5, -0.22);
      c.lineTo(0.5, -0.36);
      c.lineTo(0.92, -0.42);
      c.quadraticCurveTo(0.78, 0.06, 0.56, 0.16);
      c.lineTo(-0.74, 0.16);
      c.quadraticCurveTo(-0.96, -0.1, -1, -0.66);
    });
    pen.curve(band, 0.05, [[-0.92, -0.26], [-0.2, -0.1], [0.74, -0.18]]);
    pen.curve(band, 0.035, [[-0.96, -0.5], [-0.58, -0.42]]);
    for (const x of [-0.86, -0.72]) pen.box(near(pen.look, 48, 0.88), x, -0.42, 0.08, 0.1, 0.02, 0.014);
    portholes(pen, -0.02, -0.56, 0.42, 5, pen.look.ink, 0.032);
    pen.ball(near(pen.look, 48, 0.88), -1.0, -0.76, 0.05, 0.065);
  },
  // Paddle steamer
  (pen, { hull, band, sail, stripe }) => {
    const { look } = pen;
    const smoke = lerpColor(look.pale, look.ink, 0.22);
    for (const [x, y, r] of [[-0.24, -1.12, 0.1], [-0.42, -1.2, 0.13], [-0.66, -1.16, 0.11]]) pen.disc(smoke, x, y, r);
    for (const x of [-0.14, 0.2]) {
      pen.box(stripe, x - 0.055, -1.0, 0.11, 0.56, 0.01);
      pen.box(look.ink, x - 0.07, -1.03, 0.14, 0.1, 0.01);
    }
    pen.box(sail, -0.58, -0.5, 1.12, 0.16, 0.02);
    pen.box(sail, -0.78, -0.35, 1.5, 0.2, 0.02);
    for (let i = 0; i < 9; i++) pen.flat(near(look, 205, 0.4), -0.7 + i * 0.158, -0.29, 0.07, 0.08, 0.015);
    for (let i = 0; i < 6; i++) pen.flat(near(look, 205, 0.4), -0.5 + i * 0.17, -0.45, 0.07, 0.07, 0.015);
    pen.box(band, 0.36, -0.66, 0.2, 0.17, 0.02);
    pen.form(hull, (c) => {
      c.moveTo(-0.98, -0.2);
      c.lineTo(0.98, -0.24);
      c.quadraticCurveTo(0.88, 0.1, 0.74, 0.16);
      c.lineTo(-0.82, 0.16);
      c.quadraticCurveTo(-0.96, 0.02, -0.98, -0.2);
    });
    pen.form(band, (c) => {
      c.arc(0, 0.06, 0.32, Math.PI, TAU);
      c.closePath();
    });
    for (let i = 1; i < 8; i++) pen.line(sail, 0.02, [Math.cos((i / 8) * Math.PI) * 0.1, 0.05 - Math.sin((i / 8) * Math.PI) * 0.1], [Math.cos((i / 8) * Math.PI) * 0.27, 0.05 - Math.sin((i / 8) * Math.PI) * 0.27]);
  },
  // Longship with shields and oars
  (pen, { hull, band, sail, stripe, wood }) => {
    mast(pen, 0, -1.2, wood, 0.045);
    squareSail(pen, 0, -1.08, -0.38, 0.92, 1.0, sail, stripe);
    pennant(pen, band, 0, -1.2, 0.26);
    for (let i = 0; i < 6; i++) pen.line(wood, 0.024, [-0.44 + i * 0.18, -0.1], [-0.62 + i * 0.18, 0.2]);
    pen.form(hull, (c) => {
      c.moveTo(-1.0, -0.62);
      c.bezierCurveTo(-1.16, -0.7, -1.16, -0.46, -1.0, -0.48);
      c.bezierCurveTo(-0.9, -0.2, -0.6, -0.17, 0, -0.16);
      c.bezierCurveTo(0.6, -0.17, 0.86, -0.2, 0.92, -0.62);
      c.lineTo(1.18, -0.6);
      c.lineTo(1.14, -0.72);
      c.lineTo(0.94, -0.8);
      c.quadraticCurveTo(0.8, -0.78, 0.8, -0.6);
      c.bezierCurveTo(1.06, -0.2, 0.8, 0.16, 0.5, 0.17);
      c.lineTo(-0.5, 0.17);
      c.bezierCurveTo(-0.9, 0.16, -1.02, -0.2, -1.0, -0.62);
    });
    pen.disc(pen.look.ink, 0.97, -0.69, 0.022);
    for (let i = 0; i < 7; i++) {
      const tint = i % 2 ? stripe : band;
      pen.ball(tint, -0.54 + i * 0.18, -0.12, 0.085);
      pen.disc(pen.look.pale, -0.54 + i * 0.18, -0.12, 0.028);
    }
  },
  // Junk with ribbed sails
  (pen, { hull, band, sail, wood }) => {
    const batten = (x: number, top: number, w: number, h: number) => {
      const path = (c: Ctx) => {
        c.moveTo(x - w * 0.36, top + h * 0.12);
        c.quadraticCurveTo(x + w * 0.1, top - h * 0.1, x + w * 0.34, top + h * 0.02);
        c.quadraticCurveTo(x + w * 0.78, top + h * 0.5, x + w * 0.6, top + h);
        c.lineTo(x - w * 0.4, top + h * 0.96);
        c.closePath();
      };
      pen.form(sail, path);
      pen.clip(path, () => {
        for (let i = 1; i < 6; i++) pen.line(deep(pen.look, sail, 0.45), 0.024, [x - w * 0.5, top + (h * i) / 5.6 + h * 0.06], [x + w * 0.85, top + (h * i) / 6.2 - h * 0.02]);
      });
    };
    mast(pen, -0.6, -0.96, wood);
    mast(pen, 0.0, -1.26, wood, 0.042);
    mast(pen, 0.6, -0.94, wood);
    batten(-0.62, -0.9, 0.4, 0.56);
    batten(0.0, -1.2, 0.62, 0.96);
    batten(0.6, -0.88, 0.4, 0.6);
    pennant(pen, band, 0, -1.27, 0.22);
    pen.form(hull, (c) => {
      c.moveTo(-1, -0.5);
      c.lineTo(-0.6, -0.42);
      c.lineTo(-0.56, -0.24);
      c.quadraticCurveTo(0.1, -0.12, 0.96, -0.36);
      c.quadraticCurveTo(0.86, 0.06, 0.62, 0.16);
      c.lineTo(-0.66, 0.16);
      c.quadraticCurveTo(-0.92, 0, -1, -0.5);
    });
    pen.curve(band, 0.045, [[-0.9, -0.2], [0, -0.05], [0.84, -0.18]]);
    pen.disc(pen.look.pale, 0.74, -0.18, 0.05);
    pen.disc(pen.look.ink, 0.755, -0.18, 0.026);
  },
  // Fishing boat with its net
  (pen, { hull, band, sail, stripe, wood }) => {
    const { look } = pen;
    mast(pen, -0.3, -1.12, wood, 0.045);
    pen.line(wood, 0.035, [-0.3, -0.42], [-0.92, -0.96]);
    pen.line(look.ink, 0.014, [-0.3, -1.08], [-0.92, -0.96], [-0.86, -0.2]);
    const net = (c: Ctx) => {
      c.moveTo(-0.92, -0.96);
      c.quadraticCurveTo(-1.16, -0.46, -0.86, -0.3);
      c.quadraticCurveTo(-0.6, -0.42, -0.92, -0.96);
    };
    pen.form(lerpColor(sail, look.ink, 0.18), net);
    pen.clip(net, () => {
      for (let i = -3; i < 6; i++) {
        pen.line(look.ink, 0.012, [-1.3 + i * 0.1, -1], [-0.7 + i * 0.1, -0.2]);
        pen.line(look.ink, 0.012, [-0.7 + i * 0.1, -1], [-1.3 + i * 0.1, -0.2]);
      }
    });
    pen.box(sail, 0.0, -0.66, 0.5, 0.46, 0.03);
    pen.box(stripe, -0.05, -0.74, 0.6, 0.1, 0.03);
    for (const x of [0.06, 0.22, 0.36]) pen.box(near(look, 205, 0.45), x, -0.57, 0.1, 0.14, 0.02, 0.014);
    pen.box(band, 0.08, -0.94, 0.12, 0.2, 0.02);
    pen.form(hull, (c) => {
      c.moveTo(-0.92, -0.2);
      c.quadraticCurveTo(0.3, -0.12, 0.98, -0.48);
      c.quadraticCurveTo(0.9, 0.04, 0.66, 0.16);
      c.lineTo(-0.78, 0.16);
      c.quadraticCurveTo(-0.9, 0.02, -0.92, -0.2);
    });
    pen.curve(sail, 0.035, [[-0.88, -0.1], [0.3, -0.04], [0.9, -0.3]]);
    for (const x of [-0.56, -0.2, 0.16]) pen.ball(band, x, 0.0, 0.06, undefined, 0, 0.02);
  },
  // Schooner
  (pen, { hull, band, sail, stripe, wood }) => {
    mast(pen, -0.34, -1.12, wood);
    mast(pen, 0.24, -1.26, wood);
    pen.line(wood, 0.03, [0.8, -0.2], [1.24, -0.32]);
    for (const [x, top, w] of [[-0.34, -1.04, 0.56], [0.24, -1.16, 0.5]]) {
      pen.form(sail, (c) => {
        c.moveTo(x - 0.02, top + 0.16);
        c.lineTo(x - w * 0.6, top + 0.02);
        c.quadraticCurveTo(x - w * 1.0, top * 0.5, x - w * 1.08, -0.27);
        c.quadraticCurveTo(x - w * 0.5, -0.22, x - 0.02, -0.25);
        c.closePath();
      });
      pen.curve(deep(pen.look, sail, 0.25), 0.015, [[x - w * 0.2, top + 0.2], [x - w * 0.42, -0.6], [x - w * 0.46, -0.3]]);
    }
    triSail(pen, stripe, [0.28, -1.16], [0.5, -0.28], [0.98, -0.28], 0.1);
    triSail(pen, sail, [0.46, -0.94], [0.84, -0.3], [1.22, -0.33], 0.09);
    pennant(pen, band, 0.24, -1.28, 0.24);
    pen.form(hull, (c) => {
      c.moveTo(-0.98, -0.24);
      c.quadraticCurveTo(0, -0.1, 1.0, -0.28);
      c.quadraticCurveTo(0.72, 0.12, 0.4, 0.16);
      c.lineTo(-0.6, 0.16);
      c.quadraticCurveTo(-0.84, 0.08, -0.98, -0.24);
    });
    pen.curve(band, 0.034, [[-0.88, -0.15], [0, -0.045], [0.84, -0.17]]);
  },
  // Tug
  (pen, { hull, band, sail, stripe, wood }) => {
    const { look } = pen;
    for (const [x, y, r] of [[-0.34, -1.1, 0.12], [-0.56, -1.16, 0.14], [-0.8, -1.08, 0.1]]) pen.disc(lerpColor(look.pale, look.ink, 0.26), x, y, r);
    pen.box(stripe, -0.38, -0.96, 0.27, 0.6, 0.02);
    pen.box(look.ink, -0.41, -1.0, 0.33, 0.13, 0.03);
    pen.flat(sail, -0.38, -0.78, 0.27, 0.1);
    pen.box(sail, -0.5, -0.42, 1.0, 0.3, 0.03);
    pen.box(sail, 0.0, -0.78, 0.44, 0.4, 0.03);
    pen.box(band, -0.05, -0.87, 0.54, 0.12, 0.04);
    for (const x of [0.05, 0.25]) pen.box(near(look, 205, 0.45), x, -0.7, 0.14, 0.17, 0.02, 0.016);
    portholes(pen, -0.29, -0.38, 0.36, 5, near(look, 205, 0.45), 0.045);
    mast(pen, 0.62, -0.64, wood);
    pennant(pen, band, 0.62, -0.6, 0.2);
    pen.form(hull, (c) => {
      c.moveTo(-0.94, -0.26);
      c.quadraticCurveTo(0.2, -0.06, 0.94, -0.4);
      c.quadraticCurveTo(1.02, 0.02, 0.76, 0.17);
      c.lineTo(-0.76, 0.17);
      c.quadraticCurveTo(-0.98, 0.1, -0.94, -0.26);
    });
    for (let i = 0; i < 5; i++) {
      const [x, y] = [-0.66 + i * 0.32, -0.04 - (i === 4 ? 0.08 : 0)];
      pen.stroke(look.ink, 0.055, (c) => c.arc(x, y, 0.07, 0, TAU));
      pen.stroke(lerpColor(look.ink, look.pale, 0.4), 0.014, (c) => c.arc(x, y, 0.07, 0, TAU));
    }
  },
  // Dhow with slanting sails
  (pen, { hull, band, sail, stripe, wood }) => {
    pen.line(wood, 0.045, [0.18, 0], [0.26, -0.98]);
    pen.line(wood, 0.036, [-0.56, 0], [-0.52, -0.74]);
    const lateen = (a: Dot, b: Dot, c: Dot, color: string) => {
      const path = (ctx: Ctx) => {
        ctx.moveTo(...a);
        ctx.lineTo(...b);
        ctx.quadraticCurveTo((b[0] + c[0]) / 2 - 0.16, (b[1] + c[1]) / 2 + 0.04, ...c);
        ctx.quadraticCurveTo((a[0] + c[0]) / 2, c[1] - 0.06, ...a);
        ctx.closePath();
      };
      pen.form(color, path);
      pen.clip(path, () => {
        for (let i = 1; i < 4; i++) pen.line(stripe, 0.035, between(a, c, i / 4), between(b, c, i / 4 - 0.02));
      });
      pen.line(wood, 0.04, between(a, b, -0.05), between(a, b, 1.06));
    };
    lateen([-0.28, -0.5], [-0.86, -1.02], [-0.96, -0.32], sail);
    lateen([0.88, -0.3], [-0.12, -1.3], [-0.3, -0.26], sail);
    pennant(pen, band, -0.16, -1.34, 0.22);
    pen.form(hull, (c) => {
      c.moveTo(-0.98, -0.44);
      c.lineTo(-0.64, -0.34);
      c.quadraticCurveTo(0, -0.1, 0.62, -0.2);
      c.lineTo(1.12, -0.46);
      c.quadraticCurveTo(0.8, 0.12, 0.48, 0.16);
      c.lineTo(-0.7, 0.16);
      c.quadraticCurveTo(-0.92, 0.02, -0.98, -0.44);
    });
    pen.curve(band, 0.05, [[-0.88, -0.2], [0, -0.03], [0.72, -0.14]]);
    for (let i = 0; i < 6; i++) pen.facet(sail, [-0.62 + i * 0.2, 0.07], [-0.55 + i * 0.2, 0.0], [-0.48 + i * 0.2, 0.07]);
  },
];

// ── Little seas. One unit is the radius of the bottle; the scene runs from x = -2 to 1.6. ─────────

const SEA = 0.3;
interface Weather {
  wild: boolean;
  sky: (look: Look) => string;
  sea: (look: Look) => string;
  /** Height of the waves */
  swell: number;
  tilt: number;
  back?: (pen: Pen, sky: string, sea: string) => void;
  front?: (pen: Pen, sea: string) => void;
}

/** The surface sinks towards both ends, as everything does inside round glass. */
const bow = (x: number) => 0.05 * x * x * (Math.abs(x) > 1 ? 1.25 : 1);
function drawWaves(pen: Pen, color: string, level: number, swell: number, phase: number, crests: string) {
  const step = 0.36 + swell * 1.1;
  const count = Math.ceil(2.7 / step);
  const crest = (i: number): Dot => [(i + phase) * step, level + bow((i + phase) * step) - swell];
  const curl = Math.min(1, swell / 0.16);
  const face = (c: Ctx, i: number) => {
    const [x, y] = crest(i);
    const [nx, ny] = crest(i + 1);
    const low = (y + ny) / 2 + swell * 1.25;
    // Down the steep side, then a long climb to the next crest
    c.bezierCurveTo(x + step * (0.1 + curl * 0.12), y + swell * 0.02, x + step * (0.12 + curl * 0.02), y + swell * (0.7 - curl * 0.1), x + step * (0.2 - curl * 0.04), y + swell * 0.8);
    c.bezierCurveTo(x + step * 0.3, low + swell * 0.1, x + step * 0.68, low, nx, ny);
  };
  pen.form(color, (c) => {
    c.moveTo(-2.9, 1.3);
    c.lineTo(...crest(-count));
    for (let i = -count; i < count; i++) face(c, i);
    c.lineTo(2.9, 1.3);
    c.closePath();
  }, 0.022);
  for (let i = -count; i < count; i++) {
    const [x, y] = crest(i);
    pen.curve(crests, 0.02 + swell * 0.17, [[x - step * 0.22, y + swell * 0.52 + 0.018], [x - step * 0.06, y + swell * 0.16 + 0.012], [x + step * (0.04 + curl * 0.05), y + swell * 0.1 + 0.008]]);
    if (swell > 0.1) for (const [dx, dy, r] of [[0.16, 0.02, 0.028], [0.24, -0.22, 0.02], [0.1, -0.24, 0.016]]) pen.disc(crests, x + step * dx, y + swell * dy, r);
  }
}
const cloudAt = (pen: Pen, color: string, x: number, y: number, s: number) => {
  for (const [dx, dy, r] of [[-0.24, 0.02, 0.13], [-0.06, -0.06, 0.18], [0.16, -0.02, 0.15], [0.32, 0.04, 0.09]]) pen.disc(color, x + dx * s, y + dy * s, r * s);
  pen.flat(color, x - 0.33 * s, y + 0.02 * s, 0.7 * s, 0.11 * s, 0.05 * s);
};
const fromHue = (hue: number, level: number) => (look: Look) => near(look, hue, level);

const WEATHERS: readonly Weather[] = [
  // A calm morning
  { wild: false, sky: (look) => light(look, near(look, 205, 0.86), 0.3), sea: fromHue(205, 0.5), swell: 0.05, tilt: 0.02, back: (pen, sky) => {
    pen.disc(near(pen.look, 46, 0.86), -1.15, -0.42, 0.24);
    cloudAt(pen, light(pen.look, sky, 0.75), 0.75, -0.52, 0.9);
    cloudAt(pen, light(pen.look, sky, 0.75), -0.4, -0.7, 0.6);
  } },
  // Harbour
  { wild: false, sky: fromHue(28, 0.88), sea: fromHue(170, 0.46), swell: 0.045, tilt: 0, back: (pen, _, sea) => {
    const { look } = pen;
    const walls = [near(look, 8, 0.6), near(look, 46, 0.8), look.pale, near(look, 130, 0.62), near(look, 205, 0.6)];
    for (let i = 0; i < 9; i++) {
      const [x, h] = [-1.9 + i * 0.36, 0.4 + ((i * 5) % 7) * 0.05];
      const y = SEA + bow(x) - h;
      pen.box(walls[i % 5], x, y, 0.35, h + 0.15);
      pen.poly(deep(look, walls[(i + 2) % 5], 0.35), [[x - 0.02, y], [x + 0.175, y - 0.19], [x + 0.37, y]]);
      for (const dx of [0.07, 0.2]) pen.flat(deep(look, sea, 0.5), x + dx, y + 0.09, 0.075, 0.11);
    }
  }, front: (pen) => {
    const wood = near(pen.look, 26, 0.4);
    for (let i = 0; i < 4; i++) pen.box(wood, 0.92 + i * 0.2, 0.2, 0.07, 0.7, 0.02);
    pen.box(light(pen.look, wood, 0.25), 0.84, 0.16, 1.0, 0.09, 0.02);
  } },
  // Ice
  { wild: false, sky: fromHue(205, 0.93), sea: fromHue(195, 0.55), swell: 0.03, tilt: -0.03, back: (pen, sky) => {
    const { look } = pen;
    const ice = light(look, look.pale, 0.2);
    const blue = lerpColor(ice, near(look, 205, 0.6), 0.45);
    for (const [x, w, h] of [[-1.35, 0.75, 0.75], [1.05, 0.8, 0.92], [0.4, 0.5, 0.4]]) {
      const y = SEA + bow(x) + 0.05;
      pen.poly(ice, [[x - w / 2, y], [x - w * 0.36, y - h * 0.62], [x - w * 0.08, y - h], [x + w * 0.16, y - h * 0.72], [x + w * 0.34, y - h * 0.5], [x + w / 2, y]]);
      pen.facet(blue, [x - w * 0.08, y - h], [x + w * 0.16, y - h * 0.72], [x + w * 0.34, y - h * 0.5], [x + w / 2, y], [x + w * 0.08, y], [x + w * 0.02, y - h * 0.5]);
    }
    cloudAt(pen, light(look, sky, 0.8), -0.4, -0.72, 0.7);
  }, front: (pen) => {
    const { look } = pen;
    const ice = light(look, look.pale, 0.2);
    for (const [x, y, w] of [[-1.3, 0.52, 0.7], [0.0, 0.66, 0.6], [1.1, 0.5, 0.55]]) {
      pen.poly(lerpColor(ice, near(look, 205, 0.5), 0.5), [[x - w / 2, y], [x + w / 2, y], [x + w * 0.38, y + 0.12], [x - w * 0.4, y + 0.13]]);
      pen.poly(ice, [[x - w / 2, y], [x - w * 0.3, y - 0.07], [x + w * 0.34, y - 0.08], [x + w / 2, y], [x + w * 0.1, y + 0.05], [x - w * 0.3, y + 0.045]]);
    }
    for (const x of [-1.4, -1.2, 1.12]) pen.at(x, x > 0 ? 0.45 : 0.47, 0.26, (bird) => {
      bird.ball(look.ink, 0, -0.42, 0.21, 0.42, 0, 0.05);
      bird.disc(look.pale, 0.05, -0.36, 0.13, 0.3);
      bird.facet(near(look, 40, 0.65), [0.16, -0.72], [0.36, -0.66], [0.16, -0.6]);
    });
  } },
  // Night with a moon
  { wild: false, sky: fromHue(235, 0.17), sea: fromHue(215, 0.34), swell: 0.05, tilt: 0.02, back: (pen, sky) => {
    const moon = near(pen.look, 48, 0.93);
    pen.disc(lerpColor(sky, moon, 0.22), -1.0, -0.42, 0.42);
    pen.disc(moon, -1.0, -0.42, 0.28);
    pen.disc(lerpColor(moon, sky, 0.18), -1.08, -0.48, 0.06);
    pen.disc(lerpColor(moon, sky, 0.18), -0.92, -0.34, 0.08);
    for (let i = 0; i < 14; i++) pen.disc(moon, -1.8 + ((i * 1.37) % 3.4), -0.85 + ((i * 0.53) % 0.8), 0.014 + (i % 3) * 0.008);
  }, front: (pen) => {
    for (let i = 0; i < 4; i++) pen.line(near(pen.look, 48, 0.9), 0.028, [-1.16 + (i % 2) * 0.08, 0.44 + i * 0.1], [-0.86 + (i % 2) * 0.08, 0.44 + i * 0.1]);
  } },
  // Island with palms
  { wild: false, sky: fromHue(48, 0.9), sea: fromHue(175, 0.6), swell: 0.05, tilt: 0.02, back: (pen) => {
    const { look } = pen;
    pen.disc(near(look, 18, 0.62), -1.3, -0.3, 0.26);
    const x = 1.05;
    pen.form(near(look, 42, 0.8), (c) => {
      c.moveTo(x - 0.75, SEA + 0.1);
      c.quadraticCurveTo(x, SEA - 0.36, x + 0.8, SEA + 0.12);
      c.closePath();
    });
    for (const [px, lean, h] of [[x - 0.1, -0.18, 0.72], [x + 0.14, 0.2, 0.55]]) {
      const [tx, ty] = [px + lean, SEA - 0.1 - h];
      pen.limb(near(look, 26, 0.42), [[px, SEA - 0.06], [px + lean * 0.3, SEA - 0.1 - h * 0.5], [tx, ty]], [0.045, 0.035, 0.028]);
      for (const a of [-2.7, -2.0, -1.2, -0.4, 0.25, 2.9]) pen.limb(near(look, 135, 0.42), [[tx, ty], [tx + Math.cos(a) * 0.18, ty + Math.sin(a) * 0.14 - 0.05], [tx + Math.cos(a) * 0.36, ty + Math.sin(a) * 0.2 + 0.09]], [0.03, 0.045, 0.006]);
      for (const dx of [-0.03, 0.04]) pen.ball(near(look, 26, 0.3), tx + dx, ty + 0.04, 0.035);
    }
  } },
  // Sunset
  { wild: false, sky: fromHue(18, 0.72), sea: fromHue(280, 0.36), swell: 0.06, tilt: 0.03, back: (pen, sky) => {
    const sun = near(pen.look, 46, 0.9);
    pen.disc(lerpColor(sky, sun, 0.4), 0.7, 0.12, 0.62);
    pen.disc(sun, 0.7, 0.12, 0.42);
    for (let i = 0; i < 3; i++) pen.flat(lerpColor(sky, near(pen.look, 340, 0.5), 0.4), -1.9 + i * 0.5, -0.5 + i * 0.16, 1.5, 0.05, 0.025);
  } },
  // Storm
  { wild: true, sky: fromHue(235, 0.3), sea: fromHue(205, 0.42), swell: 0.2, tilt: -0.2, back: (pen, sky) => {
    const { look } = pen;
    for (const [x, y, s] of [[-1.35, -0.62, 1.2], [0.1, -0.78, 1.3], [1.2, -0.56, 1.05]]) cloudAt(pen, lerpColor(sky, look.pale, 0.24), x, y, s);
    for (const x of [-1.2, 1.15]) pen.poly(near(look, 50, 0.9), [[x, -0.55], [x - 0.17, -0.12], [x - 0.04, -0.14], [x - 0.15, 0.22], [x + 0.16, -0.25], [x + 0.03, -0.24], [x + 0.13, -0.55]]);
    for (let i = 0; i < 22; i++) {
      const [x, y] = [-1.9 + ((i * 0.83) % 3.6), -0.5 + ((i * 0.37) % 0.75)];
      pen.line(lerpColor(sky, look.pale, 0.5), 0.016, [x, y], [x - 0.06, y + 0.16]);
    }
  } },
  // Chased by a squid
  { wild: true, sky: fromHue(165, 0.8), sea: fromHue(210, 0.38), swell: 0.11, tilt: 0.12, back: (pen) => {
    const skin = near(pen.look, 350, 0.52);
    pen.form(skin, (c) => {
      c.moveTo(-1.86, 0.6);
      c.bezierCurveTo(-1.92, -0.2, -1.62, -0.62, -1.42, -0.72);
      c.bezierCurveTo(-1.14, -0.6, -0.9, -0.2, -0.98, 0.6);
      c.closePath();
    });
    for (const x of [-1.52, -1.22]) {
      pen.ball(pen.look.pale, x, 0.02, 0.12, 0.13);
      pen.disc(pen.look.ink, x + 0.04, 0.03, 0.055, 0.07);
    }
    pen.limb(skin, [[-1.0, 0.6], [-0.82, 0.0], [-0.98, -0.5], [-0.72, -0.72]], [0.12, 0.085, 0.055, 0.02]);
  }, front: (pen) => {
    const skin = near(pen.look, 350, 0.52);
    const arms: readonly Dot[][] = [[[-0.75, 0.95], [-0.5, 0.42], [-0.68, 0.0], [-0.36, -0.2]], [[0.5, 1.0], [0.66, 0.4], [0.42, 0.02], [0.72, -0.22]], [[1.15, 0.95], [1.05, 0.4], [1.3, 0.05], [1.12, -0.3]]];
    for (const arm of arms) {
      pen.limb(skin, arm, [0.13, 0.09, 0.055, 0.018]);
      for (const [x, y, w] of sampleLimb(arm, [0.13, 0.09, 0.055, 0.018], 3).slice(1, -1)) pen.disc(light(pen.look, skin, 0.6), x + w * 0.4, y, w * 0.32);
    }
  } },
  // Whale
  { wild: true, sky: fromHue(190, 0.84), sea: fromHue(215, 0.36), swell: 0.09, tilt: 0.1, back: (pen, sky) => {
    cloudAt(pen, light(pen.look, sky, 0.75), 0.7, -0.6, 0.85);
    const skin = near(pen.look, 215, 0.25);
    pen.form(skin, (c) => {
      c.moveTo(-1.24, 0.7);
      c.bezierCurveTo(-1.26, 0.2, -1.3, -0.1, -1.38, -0.28);
      c.bezierCurveTo(-1.6, -0.24, -1.86, -0.4, -1.88, -0.68);
      c.bezierCurveTo(-1.64, -0.72, -1.42, -0.62, -1.3, -0.44);
      c.bezierCurveTo(-1.16, -0.68, -0.94, -0.76, -0.72, -0.72);
      c.bezierCurveTo(-0.74, -0.42, -0.98, -0.26, -1.2, -0.28);
      c.bezierCurveTo(-1.08, -0.06, -0.9, 0.3, -0.78, 0.7);
      c.closePath();
    });
  }, front: (pen) => {
    for (const [x, y, r] of [[-1.42, 0.3, 0.09], [-1.28, 0.36, 0.12], [-0.98, 0.34, 0.12], [-0.8, 0.32, 0.08]]) pen.disc(pen.look.pale, x, y, r, r * 0.7);
  } },
  // Whirlpool
  { wild: true, sky: fromHue(265, 0.5), sea: fromHue(190, 0.44), swell: 0.07, tilt: 0.24, back: (pen, sky) => {
    for (const [x, y, s] of [[-0.9, -0.68, 1.1], [0.9, -0.62, 1.2]]) cloudAt(pen, lerpColor(sky, pen.look.pale, 0.35), x, y, s);
  }, front: (pen, sea) => {
    for (let i = 0; i < 4; i++) pen.stroke(i % 2 ? deep(pen.look, sea, 0.35) : light(pen.look, sea, 0.6), 0.05, (c) => c.ellipse(-0.1 + i * 0.03, 0.66, 1.25 - i * 0.3, 0.22 - i * 0.05, 0, 0.1 + i * 0.7, 5.2 + i * 0.7));
  } },
  // The edge of the world
  { wild: true, sky: fromHue(330, 0.78), sea: fromHue(200, 0.5), swell: 0.08, tilt: 0.16, back: (pen) => {
    for (let i = 0; i < 6; i++) pen.arc([near(pen.look, 5, 0.6), near(pen.look, 30, 0.7), near(pen.look, 50, 0.85), near(pen.look, 130, 0.6), near(pen.look, 210, 0.55), near(pen.look, 285, 0.5)][i], 0.075, -0.75, 0.42, 1.05 - i * 0.07, Math.PI, TAU);
  }, front: (pen, sea) => {
    const { look } = pen;
    pen.form(light(look, sea, 0.25), (c) => {
      c.moveTo(0.82, 0.32);
      c.quadraticCurveTo(1.18, 0.3, 1.24, 1.2);
      c.lineTo(1.9, 1.2);
      c.lineTo(1.9, 0.2);
      c.closePath();
    });
    for (let i = 0; i < 4; i++) pen.curve(look.pale, 0.035, [[0.94 + i * 0.16, 0.36 + i * 0.01], [1.2 + i * 0.13, 0.5], [1.3 + i * 0.13, 0.95]]);
    for (const [x, y, r] of [[1.12, 0.88, 0.1], [1.3, 0.92, 0.13], [1.5, 0.88, 0.11]]) pen.disc(light(look, look.pale, 0.2), x, y, r);
  } },
];

// ── Bottles that lie on their side, the neck to the right ─────────

interface Flask {
  /** Outline of the glass, grown by `more` */
  trace: (c: Ctx, more: number) => void;
  /** Where the neck ends, and its half width */
  mouth: number;
  neck: number;
  /** Where the glass touches the shelf */
  low: number;
}
const flask = (left: number, corner: number, shoulder: number, neckFrom: number, mouth: number, neck: number, bulge = 0): Flask => ({
  mouth,
  neck,
  low: 1 + bulge,
  trace: (c, more) => {
    const [l, r, n] = [left - more, 1 + more, neck + more];
    c.moveTo(l + corner, -r);
    c.quadraticCurveTo((l + shoulder) / 2, -r - bulge * 1.4, shoulder, -r);
    c.bezierCurveTo(shoulder + (neckFrom - shoulder) * 0.62, -r, neckFrom - (neckFrom - shoulder) * 0.42, -n, neckFrom, -n);
    c.lineTo(mouth, -n);
    c.lineTo(mouth, n);
    c.lineTo(neckFrom, n);
    c.bezierCurveTo(neckFrom - (neckFrom - shoulder) * 0.42, n, shoulder + (neckFrom - shoulder) * 0.62, r, shoulder, r);
    c.quadraticCurveTo((l + shoulder) / 2, r + bulge * 1.4, l + corner, r);
    c.quadraticCurveTo(l, r, l, r - corner);
    c.lineTo(l, -r + corner);
    c.quadraticCurveTo(l, -r, l + corner, -r);
    c.closePath();
  },
});
const FLASKS: readonly Flask[] = [flask(-2.05, 0.22, 1.1, 1.78, 2.42, 0.27), flask(-2.0, 0.34, 1.0, 1.95, 2.45, 0.25, 0.06), flask(-1.95, 0.16, 1.28, 1.6, 2.35, 0.3), flask(-1.95, 0.75, 0.75, 1.85, 2.4, 0.26, 0.09)];

function drawCork(pen: Pen, x: number, half: number, cork: string, wax: string) {
  const { look } = pen;
  pen.poly(cork, [[x - 0.12, -half * 0.86], [x + 0.26, -half * 0.98], [x + 0.26, half * 0.98], [x - 0.12, half * 0.86]]);
  for (const [dx, y] of [[0.05, -0.1], [0.16, 0.08], [0.1, 0.15], [0.2, -0.06], [0.0, 0.05]]) pen.disc(deep(look, cork, 0.3), x + dx, y * (half / 0.27), 0.018, 0.026);
  pen.box(wax, x - 0.2, -half - 0.055, 0.12, half * 2 + 0.11, 0.05);
  for (const s of [-1, 1]) pen.curve(wax, 0.04, [[x - 0.14, half], [x - 0.14 + s * 0.07, half + 0.14], [x - 0.14 + s * 0.13, half + 0.24]]);
}

/** A ship on the stocks with its ribs showing, and the smallest shipwright in the world */
function drawYard(pen: Pen, paint: Paint, wear: Wear, stage: number) {
  const { look } = pen;
  const wood = near(look, 32, 0.62);
  const dark = deep(look, wood, 0.42);
  pen.flat(near(look, 40, 0.72), -2.6, 0.56, 5, 1);
  for (let i = 0; i < 8; i++) pen.line(deep(look, near(look, 40, 0.72), 0.25), 0.02, [-1.8 + i * 0.44, 0.66 + (i % 2) * 0.12], [-1.55 + i * 0.44, 0.66 + (i % 2) * 0.12]);
  for (const x of [-0.95, -0.3, 0.35]) {
    pen.poly(dark, [[x - 0.14, 0.62], [x - 0.05, 0.4], [x + 0.05, 0.4], [x + 0.14, 0.62]]);
  }
  mast(pen, -0.3, -0.76, wood, 0.05);
  const hull = (c: Ctx) => {
    c.moveTo(-1.32, -0.26);
    c.quadraticCurveTo(-0.3, -0.04, 0.8, -0.3);
    c.quadraticCurveTo(0.68, 0.28, 0.36, 0.44);
    c.lineTo(-0.98, 0.44);
    c.quadraticCurveTo(-1.26, 0.2, -1.32, -0.26);
  };
  pen.form(deep(look, wood, 0.68), hull);
  pen.clip(hull, () => {
    for (let i = 0; i < 12; i++) pen.curve(wood, 0.05, [[-1.3 + i * 0.19, -0.34], [-1.22 + i * 0.176, 0.1], [-1.05 + i * 0.145, 0.46]]);
    // Planks go on from the keel up
    for (let i = 0; i < 2 + Math.floor(stage * 3); i++) pen.form(i % 2 ? paint.hull : light(look, paint.hull, 0.2), (c) => {
      const y = 0.46 - i * 0.12;
      c.moveTo(-1.5, y - 0.17);
      c.quadraticCurveTo(-0.3, y - 0.02, 1.0, y - 0.19);
      c.lineTo(1.0, y - 0.05);
      c.quadraticCurveTo(-0.3, y + 0.1, -1.5, y - 0.04);
      c.closePath();
    }, 0.02);
  });
  pen.stroke(dark, 0.05, (c) => {
    c.moveTo(-1.32, -0.26);
    c.quadraticCurveTo(-0.3, -0.04, 0.8, -0.3);
  });
  // Ladder and shipwright with a hammer
  for (const s of [-0.07, 0.07]) pen.line(dark, 0.03, [0.92 + s, 0.6], [0.74 + s, -0.22]);
  for (let i = 0; i < 6; i++) pen.line(dark, 0.024, [0.83 - i * 0.034, 0.48 - i * 0.13], [0.97 - i * 0.034, 0.48 - i * 0.13]);
  pen.at(0.98, 0.28, 0.92, (small) => {
    drawPerson(small, wear, { hip: [0, -0.42], neck: [-0.05, -0.76], legs: [[[-0.1, -0.24], [-0.09, -0.05]], [[0.07, -0.22], [0.03, -0.036]]], arms: [[[-0.18, -0.62], [-0.28, -0.52]], [[0.1, -0.88], [-0.06, -1.06]]], face: -1 });
    small.line(near(look, 26, 0.45), 0.032, [-0.05, -1.07], [-0.22, -1.2]);
    small.box(lerpColor(look.pale, look.ink, 0.35), -0.3, -1.29, 0.12, 0.15, 0.02);
  });
  for (const [x, y] of [[-1.65, 0.6], [-1.5, 0.66]]) pen.box(wood, x - 0.16, y - 0.06, 0.32, 0.055, 0.01);
  pen.line(look.ink, 0.02, [-1.45, -1.1], [-1.45, -0.62]);
  pen.poly(paint.band, [[-1.52, -0.64], [-1.38, -0.64], [-1.3, -0.46], [-1.6, -0.46]]);
  pen.disc(near(look, 48, 0.94), -1.45, -0.45, 0.075);
}

interface Bottle {
  flask: Flask;
  weather: Weather;
  swell: number;
  ship: Ship;
  paint: Paint;
  glass: string;
  cork: string;
  wax: string;
  phase: number;
  yard?: { wear: Wear; stage: number };
}

function drawBottle(pen: Pen, { flask: shape, weather, swell, ship, paint, glass, cork, wax, phase, yard }: Bottle) {
  const { look } = pen;
  const inside = (c: Ctx) => shape.trace(c, -0.075);
  const sky = yard ? lerpColor(near(look, 42, 0.86), look.pale, 0.35) : weather.sky(look);
  const sea = weather.sea(look);
  const sheen = light(look, look.pale, 0.6);
  if (!yard) drawCork(pen, shape.mouth, shape.neck, cork, wax);
  pen.form(lerpColor(glass, look.pale, 0.35), (c) => shape.trace(c, 0), 0.035, deep(look, glass, 0.62));
  pen.clip(inside, () => {
    pen.flat(sky, -2.6, -1.2, 5.4, 2.4);
    if (yard) drawYard(pen, paint, yard.wear, yard.stage);
    else {
      weather.back?.(pen, sky, sea);
      const foam = light(look, sea, 0.7);
      drawWaves(pen, light(look, sea, 0.24), SEA, swell * 0.8, phase, foam);
      pen.at(-0.32, SEA + 0.12 - swell * 0.4, 1.02, (one) => ship(one, paint), weather.tilt * (0.5 + swell * 3), false, 0.024);
      drawWaves(pen, sea, SEA + 0.2, swell, phase + 0.45, foam);
      weather.front?.(pen, sea);
      drawWaves(pen, deep(look, sea, 0.22), SEA + 0.48, swell * 0.7, phase + 0.1, light(look, sea, 0.35));
    }
    // The picture is squeezed where the glass curves away
    for (const [side, alpha] of [[-1, 0.2], [1, 0.16]]) pen.form(withAlpha(look.ink, alpha), (c) => {
      c.rect(-2.6, side < 0 ? -1.2 : 0.8, 5.4, 0.4);
    }, 0);
    pen.stroke(withAlpha(glass, 0.6), 0.13, (c) => shape.trace(c, -0.08));
  });
  // Thick base, a rim of light and long highlights
  const left = shape === FLASKS[3] ? -1.95 : -2;
  pen.curve(withAlpha(sheen, 0.8), 0.05, [[left + 0.17, -0.6], [left + 0.3, -0.25], [left + 0.3, 0.25], [left + 0.17, 0.6]]);
  pen.curve(withAlpha(deep(look, glass, 0.45), 0.7), 0.035, [[left + 0.1, -0.5], [left + 0.2, 0], [left + 0.1, 0.5]]);
  pen.form(withAlpha(sheen, 0.82), (c) => {
    c.moveTo(-1.62, -0.8);
    c.quadraticCurveTo(-0.3, -0.9, 0.62, -0.8);
    c.quadraticCurveTo(0.74, -0.74, 0.6, -0.71);
    c.quadraticCurveTo(-0.4, -0.78, -1.58, -0.68);
    c.quadraticCurveTo(-1.74, -0.72, -1.62, -0.8);
  }, 0);
  pen.ball(withAlpha(sheen, 0.82), 0.9, -0.74, 0.09, 0.04, 0.25, 0);
  pen.curve(withAlpha(sheen, 0.6), 0.04, [[-1.2, 0.86], [-0.2, 0.89], [0.8, 0.82]]);
  pen.line(withAlpha(sheen, 0.8), 0.045, [shape.mouth - 0.52, -shape.neck * 0.5], [shape.mouth - 0.16, -shape.neck * 0.5]);
  const lip = shape.neck + 0.075;
  pen.box(lerpColor(glass, look.pale, 0.45), shape.mouth - 0.09, -lip, 0.13, lip * 2, 0.05, 0.03);
}

// ── Things from the workshop. They stand on y = 0, one unit is a hand wide. ─────────

type Tool = (pen: Pen, a: string, b: string) => void;
const steelOf = ({ pale, ink }: Look) => lerpColor(pale, ink, 0.3);
const TOOLS: readonly Tool[] = [
  // Corks
  (pen) => {
    const cork = near(pen.look, 32, 0.68);
    const one = (x: number, y: number, turn: number) => pen.at(x, y, 1, (c) => {
      c.poly(cork, [[-0.15, -0.36], [0.15, -0.36], [0.12, 0], [-0.12, 0]]);
      for (const [dx, dy] of [[-0.05, -0.1], [0.05, -0.2], [-0.03, -0.28], [0.06, -0.06]]) c.disc(deep(pen.look, cork, 0.3), dx, dy, 0.018);
    }, turn);
    one(-0.24, 0, 0);
    one(0.1, 0, 0);
    one(-0.06, -0.37, 0.12);
    one(0.32, -0.13, 1.57);
  },
  // Spools of thread
  (pen, a, b) => {
    const wood = near(pen.look, 32, 0.6);
    for (const [x, y, color, h] of [[-0.2, 0, a, 0.42], [0.22, 0, b, 0.36], [-0.02, -0.45, b, 0.34]] as const) {
      pen.box(color, x - 0.13, y - h + 0.04, 0.26, h - 0.08, 0.02);
      for (let i = 1; i < 5; i++) pen.line(deep(pen.look, color, 0.3), 0.014, [x - 0.12, y - h + 0.04 + (i * (h - 0.08)) / 5], [x + 0.12, y - h + 0.06 + (i * (h - 0.08)) / 5]);
      pen.box(wood, x - 0.18, y - h, 0.36, 0.06, 0.02);
      pen.box(wood, x - 0.18, y - 0.06, 0.36, 0.06, 0.02);
    }
  },
  // Glue pot and brush
  (pen, a, b) => {
    pen.line(near(pen.look, 32, 0.6), 0.055, [0.02, -0.5], [0.26, -1.02]);
    pen.box(a, -0.26, -0.5, 0.52, 0.5, [0.04, 0.04, 0.1, 0.1]);
    pen.box(light(pen.look, a, 0.4), -0.3, -0.56, 0.6, 0.09, 0.03);
    pen.box(pen.look.pale, -0.17, -0.36, 0.34, 0.22, 0.02);
    pen.disc(b, 0, -0.25, 0.07);
    pen.limb(light(pen.look, pen.look.pale, 0.2), [[-0.18, -0.5], [-0.2, -0.36], [-0.19, -0.26]], [0.045, 0.035, 0.03], 0.015);
  },
  // Tweezers and small tools in a mug
  (pen, a, b) => {
    const steel = steelOf(pen.look);
    for (const [x, s] of [[-0.1, -0.05], [-0.1, 0.03]]) pen.limb(steel, [[x, -0.3], [x + s * 1.6, -0.75], [x + s * 0.3 - 0.06, -1.14]], [0.03, 0.028, 0.012]);
    pen.line(b, 0.06, [0.08, -0.3], [0.15, -0.86]);
    pen.poly(steel, [[0.11, -0.86], [0.2, -0.88], [0.2, -1.1], [0.15, -1.16]]);
    pen.line(near(pen.look, 32, 0.6), 0.05, [0.0, -0.3], [0.02, -0.94]);
    pen.ball(b, 0.02, -0.98, 0.06, 0.09);
    pen.stroke(deep(pen.look, a, 0.7), 0.09, (c) => c.arc(0.25, -0.25, 0.12, -1.4, 1.4));
    pen.stroke(a, 0.055, (c) => c.arc(0.25, -0.25, 0.12, -1.4, 1.4));
    pen.box(a, -0.25, -0.46, 0.5, 0.46, [0.02, 0.02, 0.07, 0.07]);
    pen.flat(light(pen.look, a, 0.5), -0.25, -0.34, 0.5, 0.07);
  },
  // A small lighthouse model
  (pen, a, b) => {
    pen.poly(pen.look.pale, [[-0.19, 0], [-0.12, -0.72], [0.12, -0.72], [0.19, 0]]);
    for (const [t1, t2] of [[0.12, 0.36], [0.6, 0.84]]) {
      const w = (t: number) => mix(0.19, 0.12, t) - 0.012;
      pen.facet(a, [-w(t1), -0.72 * t1], [w(t1), -0.72 * t1], [w(t2), -0.72 * t2], [-w(t2), -0.72 * t2]);
    }
    pen.box(near(pen.look, 48, 0.9), -0.09, -0.9, 0.18, 0.18, 0.01);
    pen.box(pen.look.ink, -0.16, -0.76, 0.32, 0.05, 0.01);
    pen.poly(b, [[-0.14, -0.9], [0, -1.06], [0.14, -0.9]]);
  },
  // Rolled plans
  (pen, a) => {
    const paper = near(pen.look, 205, 0.62);
    pen.box(paper, -0.4, -0.2, 0.74, 0.2, 0.1);
    pen.ball(light(pen.look, paper, 0.5), 0.34, -0.1, 0.05, 0.1);
    pen.box(light(pen.look, paper, 0.3), -0.3, -0.38, 0.66, 0.19, 0.09);
    pen.ball(light(pen.look, paper, 0.7), 0.36, -0.285, 0.045, 0.095);
    pen.flat(a, -0.1, -0.2, 0.06, 0.2);
    pen.flat(a, 0.02, -0.38, 0.06, 0.19);
  },
];

/** Knots tied in thick cord, for the wall; each fits a circle with a radius of one half */
const KNOTS: ((t: number) => Dot)[] = [
  (t) => [(Math.sin(t) + 2 * Math.sin(2 * t)) * 0.33, (2 * Math.cos(2 * t) - Math.cos(t)) * 0.33],
  (t) => [Math.sin(2 * t + 0.4) * 0.95, Math.cos(3 * t) * 0.85],
  (t) => [Math.cos(2 * t) * (0.66 + 0.32 * Math.cos(5 * t)), Math.sin(2 * t) * (0.66 + 0.32 * Math.cos(5 * t))],
];
/** A closed cord knot around (0, 0); at each crossing the cord passes over and under in turn. */
function drawKnot(pen: Pen, kind: number, cord: string) {
  const turn = KNOTS[kind];
  const count = 120;
  const path = Array.from({ length: count }, (_, i) => turn((i / count) * Math.PI * 2));
  const at = (i: number) => path[((i % count) + count) % count];
  const crossings: number[] = [];
  for (let i = 0; i < count; i++) {
    const [[ax, ay], [bx, by]] = [at(i), at(i + 1)];
    for (let j = 0; j < count; j++) {
      const apart = Math.abs(i - j);
      if (Math.min(apart, count - apart) < 3) continue;
      const [[cx, cy], [dx, dy]] = [at(j), at(j + 1)];
      const cross = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
      const u = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / cross;
      const v = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / cross;
      if (u >= 0 && u < 1 && v >= 0 && v < 1) crossings.push(i);
    }
  }
  const rim = deep(pen.look, cord, 0.68);
  const lay = (points: Dot[]) => {
    pen.curve(rim, 0.3, points);
    pen.curve(cord, 0.2, points);
    pen.curve(light(pen.look, cord, 0.5), 0.045, points);
  };
  pen.curve(cord, 0.1, [[0, -1.7], [-0.12, -1.3], [0, -0.7]]);
  for (const s of [-1, 1]) pen.curve(cord, 0.16, [[s * 0.1, 0.7], [s * 0.16, 1.1], [s * 0.3, 1.5]]);
  lay([...path, path[0], path[1]]);
  crossings.forEach((i, k) => k % 2 === 0 && lay([-4, -2, 0, 1, 3, 5].map((step) => at(i + step))));
}

// scheme-mode: semantic — bg for the wall, foregrounds for seas, sails, hulls and tools
export const shipInBottleShelf: PatternGenerator = {
  name: 'ship-in-bottle-shelf',
  displayName: 'Ship in Bottle Shelf',
  description:
    'Bottles lie on shelves with whole ships inside: a galleon in a storm, a steamer in harbour, a junk among ice, a tug chased by a squid, and a tiny shipwright who still works in one. Corks, sailor knots, tweezers, model boats.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const bottleSize = getParam(options, paramDefs, 'bottleSize');
    const wildness = getParam(options, paramDefs, 'weather');
    const workshop = getParam(options, paramDefs, 'workshop');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = Math.min(width, height) / granularity;
    const [slideX, slideY, firstShip, firstWeather, firstFlask, firstWall, firstYard, firstTool] = rolls(forkRand(rand), 8);
    const bottleAt = forkPlaces(rand);
    const toolAt = forkPlaces(rand);
    const wallAt = forkPlaces(rand);
    const wrap = (value: number, count: number) => ((value % count) + count) % count;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.004);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const radius = 0.176 * bottleSize;
    const [across, down] = [0.18 + radius * 4.66, 0.15 + radius * 1.85];
    const [offX, offY] = [(slideX - 0.5) * across, 0.46 + (slideY - 0.5) * 0.06];
    const colors = look.single ? [look.brights[0], ink, look.brights[1]] : look.brights;
    const reach = halfX + 0.1;
    const wood = look.single ? toned(look, look.brights[0], look.night ? 0.5 : 0.4) : near(look, 24, look.night ? 0.46 : 0.42);
    const cord = near(look, 42, 0.84);
    const calm = WEATHERS.filter((weather) => !weather.wild);
    const wild = WEATHERS.filter((weather) => weather.wild);

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const shelf = offY + row * down;
      const top = shelf - down + 0.045;
      if (top > halfY || shelf < -halfY - 0.06) continue;
      const hue = colors[wrap(row + Math.floor(firstWall * 7), colors.length)];
      const wall = look.single ? lerpColor(bg, look.night ? pale : ink, 0.05 + wrap(row, 2) * 0.05) : look.night ? toned(look, lerpColor(bg, hue, 0.26), 0.17) : lerpColor(bg, hue, 0.24);
      const seam = lerpColor(wall, look.night ? pale : ink, 0.11);
      pen.flat(wall, -reach, top - 0.01, reach * 2, down);
      // Tongue-and-groove boards behind the shelf
      const board = 0.115;
      for (let i = Math.floor(-reach / board); i * board < reach; i++) pen.flat(seam, i * board, top, 0.005, down);
      pen.flat(withAlpha(ink, look.night ? 0.35 : 0.16), -reach, top - 0.01, reach * 2, 0.026);

      const shift = offX + wrap(row, 2) * across * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const slot = across - radius * 4.7;
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        if (Math.abs(x) > halfX + across) continue;
        const own = bottleAt(row, col);
        const [pickRoll, wildRoll, hullRoll, bandRoll, stripeRoll, sailRoll, glassRoll, phase, swellRoll, mirrorRoll, topRoll, skinRoll, hairRoll, stage] = rolls(own, 14);
        const serial = col + row * 3;
        const paint: Paint = {
          hull: distinct(near(look, 205, 0.45), [toned(look, pick(colors, hullRoll), 0.36), ...colors.map((color) => toned(look, color, 0.3)), ink], 60),
          band: pick(colors, bandRoll),
          sail: sailRoll < 0.6 ? light(look, pale, 0.2) : light(look, pick(colors, sailRoll * 2 - 1), 0.62),
          stripe: pick(colors, stripeRoll),
          wood: near(look, 24, 0.4),
        };
        paint.band = distinct(paint.hull, [paint.band, ...colors, pale], 90);
        const list = wildRoll < wildness ? wild : calm;
        const weather = list[wrap(serial * 2 + Math.floor(firstWeather * 30) + Math.floor(pickRoll * 2), list.length)];
        const yard = wrap(serial - Math.floor(firstYard * 7), 7);
        const isYard = (yard === 0 && phase < 0.2 + workshop * 0.9) || (yard === 3 && phase < workshop * 2.4 - 1.5);
        const shirt = pick(colors, topRoll);
        const skin = pick(look.skins, skinRoll);
        const mirror = mirrorRoll < 0.5;
        const shape = FLASKS[wrap(serial + Math.floor(firstFlask * FLASKS.length), FLASKS.length)];
        const glass = look.single ? light(look, look.brights[0], 0.4) : toned(look, nearestHue(colors, glassRoll < 0.6 ? 165 : glassRoll < 0.8 ? 205 : 45), 0.7);
        const size = radius * 0.985;
        const lift = 0.022 + size * shape.low;
        const middle = x - (mirror ? -1 : 1) * size * 0.18;
        // Soft shadow on the wall, then the cradle, then the glass
        pen.at(middle + 0.012, shelf - lift + 0.014, size, (shade) => shade.form(withAlpha(ink, look.night ? 0.3 : 0.14), (c) => shape.trace(c, 0.02), 0), 0, mirror);
        const cradle = distinct(wall, [wood, light(look, wood, 0.3)], 50);
        pen.at(middle, shelf - lift, size, (bottle) => drawBottle(bottle, {
          flask: shape,
          weather,
          swell: weather.swell * (0.55 + wildness * 0.75) * (0.8 + swellRoll * 0.4),
          ship: SHIPS[wrap(serial * 2 + Math.floor(firstShip * SHIPS.length), SHIPS.length)],
          paint,
          glass,
          cork: near(look, 32, 0.66),
          wax: paint.stripe,
          phase,
          yard: isYard ? { stage, wear: { skin, hair: pick(look.hairs, hairRoll), top: shirt, low: distinct(shirt, [ink, ...colors], 80), trim: pale, shoe: ink, skirt: false, style: Math.floor(hairRoll * 7.9) } } : undefined,
        }), 0, mirror);
        for (const at of [-1.35, 0.75]) pen.at(middle + (mirror ? -at : at) * size, shelf, size, (block) => {
          block.form(cradle, (c) => {
            c.moveTo(-0.36, 0);
            c.lineTo(-0.3, -0.5);
            c.quadraticCurveTo(-0.2, -0.24, 0, -0.17);
            c.quadraticCurveTo(0.2, -0.24, 0.3, -0.5);
            c.lineTo(0.36, 0);
            c.closePath();
          }, 0.03);
          block.disc(paint.band, 0, -0.08, 0.045);
        });
        if (isYard) {
          // Long tweezers bring the next mast through the neck
          const way = mirror ? -1 : 1;
          pen.at(middle + way * size * (shape.mouth - 0.6), shelf - lift, size, (tool) => {
            const steel = steelOf(look);
            tool.line(near(look, 24, 0.45), 0.045, [-0.5, 0.04], [0.02, 0.0]);
            for (const s of [-1, 1]) tool.limb(steel, [[-0.1, s * 0.012], [0.3, s * 0.05], [0.85, s * 0.17 - 0.03], [1.4, s * 0.06 - 0.06], [1.6, -0.075]], [0.014, 0.026, 0.036, 0.034, 0.034], 0.024);
          }, 0, mirror);
        }

        // Tools fill the space beside each bottle
        const gap = x + across / 2;
        for (const k of [0, 1]) {
          const [there, dx, aRoll, bRoll, sort] = rolls(toolAt(row, col, k), 5);
          if (there > workshop * 0.75 + (k ? 0 : 0.3)) continue;
          const [a, b] = [distinct(wall, [pick(colors, aRoll), ...colors, ink], 80), distinct(wall, [pick(colors, bRoll), ...colors, pale], 80)];
          const s = Math.min(0.15, slot * 0.62) * (k ? 0.9 : 1) * (0.68 + workshop * 0.5);
          pen.at(gap + (k ? 0.3 : -0.16) * slot + (dx - 0.5) * 0.02, shelf, s, (tool) => TOOLS[wrap(serial * 2 + k * 3 + Math.floor(firstTool * 6 + sort * 1.5), TOOLS.length)](tool, a, b), 0, dx < 0.5, 0.026);
        }
        // Knots on the wall above them
        const [hang, knotRoll, tint, dip] = rolls(wallAt(row, col), 4);
        if (hang < 0.25 + workshop * 0.75) {
          const y = top + 0.128 + dip * 0.02;
          pen.disc(look.ink, gap, y - 0.068, 0.007);
          pen.at(gap, y, 0.04, (knot) => drawKnot(knot, Math.floor(knotRoll * KNOTS.length), tint < 0.6 ? cord : distinct(wall, [pick(colors, (tint - 0.6) * 2.5), cord], 80)));
        }
      }

      // The shelf itself
      pen.flat(withAlpha(ink, look.night ? 0.4 : 0.2), -reach, shelf + 0.03, reach * 2, 0.022);
      pen.box(wood, -reach, shelf, reach * 2, 0.034, 0, 0.004);
      pen.flat(light(look, wood, 0.3), -reach, shelf + 0.001, reach * 2, 0.008);
      for (let i = Math.floor(-reach / 0.31); i * 0.31 < reach; i++) pen.line(deep(look, wood, 0.25), 0.003, [i * 0.31, shelf + 0.021], [i * 0.31 + 0.19, shelf + 0.021]);
    }
    ctx.restore();
  },
};
