import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bulbSize', label: 'Bulb Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'growth', label: 'Growth', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'current', label: 'Current', min: 0.1, max: 1, step: 0.05, defaultValue: 0.7 },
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

// ── Bulbs: grow upwards from (0, 0), one unit long ─────────

const BUD = 0;
const DARK = 1;
const LIT = 2;
type State = typeof BUD | typeof DARK | typeof LIT;

/** The right side of a glass from its neck to the top, mirrored for the left side */
const glassOf = (...side: Dot[]): Trace => (c) => traceSmooth(c, [...side, ...side.filter(([x]) => x > 0.001).map(([x, y]): Dot => [-x, y]).reverse()]);

interface GlassForm {
  glass: Trace;
  /** Centre and half width of the light inside */
  heart: readonly [number, number];
  wire: number;
  ribs?: (pen: Pen, color: string) => void;
}

const FORMS: readonly GlassForm[] = [
  // Pear
  { glass: glassOf([0.13, -0.24], [0.17, -0.36], [0.32, -0.54], [0.36, -0.72], [0.25, -0.93], [0, -1.0]), heart: [-0.68, 0.17], wire: 0 },
  // Globe
  { glass: glassOf([0.12, -0.24], [0.2, -0.3], [0.41, -0.5], [0.44, -0.68], [0.31, -0.96], [0, -1.07]), heart: [-0.66, 0.22], wire: 1 },
  // Candle flame
  { glass: glassOf([0.11, -0.24], [0.2, -0.38], [0.23, -0.56], [0.14, -0.84], [0.03, -1.06], [0, -1.12]), heart: [-0.58, 0.1], wire: 2 },
  // Long drop with a tip
  { glass: glassOf([0.12, -0.24], [0.17, -0.36], [0.28, -0.66], [0.27, -0.92], [0.12, -1.09], [0.03, -1.12], [0, -1.17]), heart: [-0.7, 0.16], wire: 3 },
  // Tube
  { glass: (c) => c.roundRect(-0.15, -1.12, 0.3, 0.9, [0.15, 0.15, 0.04, 0.04]), heart: [-0.68, 0.075], wire: 2 },
  // Two bellies
  { glass: glassOf([0.12, -0.24], [0.26, -0.36], [0.31, -0.5], [0.19, -0.68], [0.23, -0.84], [0.17, -1.0], [0, -1.07]), heart: [-0.56, 0.13], wire: 0 },
  // Broad mushroom
  { glass: glassOf([0.12, -0.24], [0.15, -0.38], [0.3, -0.56], [0.46, -0.68], [0.43, -0.84], [0.22, -0.95], [0, -0.97]), heart: [-0.68, 0.2], wire: 4 },
  // Tulip with ribs
  {
    glass: (c) => {
      c.moveTo(0.12, -0.24);
      c.bezierCurveTo(0.42, -0.36, 0.4, -0.7, 0.33, -1.04);
      c.quadraticCurveTo(0.22, -0.94, 0.16, -0.86);
      c.quadraticCurveTo(0.08, -0.96, 0, -1.1);
      c.quadraticCurveTo(-0.08, -0.96, -0.16, -0.86);
      c.quadraticCurveTo(-0.22, -0.94, -0.33, -1.04);
      c.bezierCurveTo(-0.4, -0.7, -0.42, -0.36, -0.12, -0.24);
      c.closePath();
    },
    heart: [-0.58, 0.14],
    wire: 1,
    ribs: (pen, color) => {
      for (const s of [-1, 1]) pen.curve(color, 0.02, [[s * 0.05, -0.27], [s * 0.18, -0.5], [s * 0.16, -0.84]]);
    },
  },
  // Coil
  {
    glass: (c) => {
      for (let i = 0; i < 4; i++) {
        const [y, w] = [-0.36 - i * 0.2, 0.27 - i * 0.025];
        c.roundRect(-w, y - 0.12, w * 2, 0.155, 0.078);
      }
      c.roundRect(-0.12, -0.32, 0.24, 0.1, 0.02);
    },
    heart: [-0.66, 0],
    wire: -1,
    ribs: (pen, color) => {
      for (let i = 0; i < 3; i++) pen.line(color, 0.03, [-0.2 + i * 0.02, -0.42 - i * 0.2], [0.2 - i * 0.02, -0.47 - i * 0.2]);
    },
  },
  // Rose of cut glass
  {
    glass: (c) => {
      const points = Array.from({ length: 18 }, (_, i) => on(i % 2 ? 0.34 : 0.43, (i / 18) * TAU + Math.PI / 2, 0, -0.66));
      points.forEach((point, i) => (i ? c.lineTo(...point) : c.moveTo(...point)));
      c.closePath();
      c.rect(-0.12, -0.32, 0.24, 0.1);
    },
    heart: [-0.66, 0.13],
    wire: 3,
    ribs: (pen, color) => {
      for (let i = 0; i < 9; i++) pen.line(color, 0.018, on(0.2, (i / 9) * TAU, 0, -0.66), on(0.34, (i / 9) * TAU + 0.18, 0, -0.66));
    },
  },
];

/** Glowing threads, from the two posts and back, about (0, 0) with half width 1 */
const WIRES: readonly Dot[][] = [
  [[-1, 0.7], [-0.9, -0.5], [-0.45, 0.35], [0, -0.6], [0.45, 0.35], [0.9, -0.5], [1, 0.7]],
  [[-1, 0.8], [-0.95, -0.4], [-0.3, -0.75], [-0.05, -0.1], [-0.45, 0.1], [-0.5, -0.5], [0.05, -0.85], [0.55, -0.5], [0.45, 0.1], [0.05, -0.1], [0.3, -0.75], [0.95, -0.4], [1, 0.8]],
  [[-0.7, 1.2], [-0.8, -1.4], [0, -2.2], [0.8, -1.4], [0.7, 1.2]],
  [[-0.9, 1.0], [-1, -1.1], [-0.5, -1.2], [-0.4, 0.7], [0, 0.8], [0.1, -1.2], [0.5, -1.2], [0.6, 0.7], [1, 0.8], [0.95, -1.1]],
  [[-0.7, 0.9], [-0.55, 0.1], [-1.1, -0.35], [-0.7, -0.8], [0, -0.35], [0.7, -0.8], [1.1, -0.35], [0.55, 0.1], [0.7, 0.9]],
];

interface Tones {
  /** A glass without current */
  cold: string;
  lit: string;
  core: string;
  hot: string;
  brass: string;
  leaf: string;
  stem: string;
  line: string;
}

function drawBulb(pen: Pen, form: number, state: State, tones: Tones, tint: string) {
  const { look } = pen;
  const { glass, heart, wire, ribs } = FORMS[form];
  const [heartY, wide] = heart;
  if (state === BUD) {
    // Only a tip of glass looks out of the green leaves
    pen.at(0, 0, 0.62, (one) => {
      one.form(tones.cold, glassOf([0.2, -0.2], [0.26, -0.5], [0.15, -0.86], [0, -1.0]), 0.05);
      one.curve(look.pale, 0.045, [[-0.12, -0.58], [-0.09, -0.75], [-0.03, -0.86]]);
      for (const s of [-1, 1]) one.form(tones.leaf, (c) => traceSmooth(c, [[0, -0.02], [s * 0.26, -0.12], [s * 0.35, -0.42], [s * 0.2, -0.78], [s * 0.12, -0.46]]), 0.05);
      one.form(tones.leaf, (c) => traceSmooth(c, [[0, 0.02], [0.17, -0.2], [0, -0.66], [-0.17, -0.2]]), 0.05);
    });
    return;
  }
  const lit = state === LIT;
  pen.form(lit ? tones.lit : tones.cold, glass, 0.045);
  pen.clip(glass, () => {
    if (lit) {
      pen.disc(lerpColor(tones.lit, tones.core, 0.55), 0, heartY, 0.27, 0.3);
      pen.disc(tones.core, 0, heartY, 0.17, 0.19);
    } else pen.form(lerpColor(tones.cold, look.ink, 0.16), (c) => c.ellipse(0.24, -0.5, 0.2, 0.62, 0.1, 0, TAU), 0);
    if (lit && tint !== tones.lit) pen.form(tint, (c) => c.ellipse(0, -0.2, 0.6, 0.2, 0, 0, TAU), 0);
  });
  ribs?.(pen, lerpColor(lit ? tones.lit : tones.cold, look.ink, 0.35));
  if (wire >= 0) {
    // Two posts on a glass foot carry the thread
    const thread = lit ? tones.hot : lerpColor(tones.cold, look.ink, 0.62);
    const points = WIRES[wire].map(([x, y]): Dot => [x * wide, heartY + y * Math.min(0.13, wide)]);
    pen.poly(lerpColor(lit ? tones.lit : tones.cold, look.pale, 0.4), [[-0.05, -0.22], [0.05, -0.22], [0.025, heartY + 0.24], [-0.025, heartY + 0.24]], 0.014);
    for (const [s, end] of [[-1, points[0]], [1, points[points.length - 1]]] as const) pen.line(lerpColor(tones.cold, look.ink, 0.7), 0.02, [s * 0.02, heartY + 0.25], end);
    pen.curve(thread, lit ? 0.04 : 0.028, points);
  }
  // Shine on the glass
  pen.clip(glass, () => pen.curve(look.pale, 0.05, [[-0.22, -0.5], [-0.25, -0.68], [-0.17, -0.85]]));
  // Screw base
  pen.box(tones.brass, -0.135, -0.27, 0.27, 0.21, 0.025, 0.04);
  pen.flat(lerpColor(tones.brass, look.pale, 0.55), -0.095, -0.262, 0.05, 0.19);
  for (const y of [-0.22, -0.165, -0.11]) pen.line(deep(look, tones.brass, 0.55), 0.022, [-0.14, y + 0.012], [0.14, y - 0.012]);
  // Leaves hold it
  for (const s of [-1, 1]) pen.form(tones.leaf, (c) => traceSmooth(c, [[0, 0.03], [s * 0.15, 0.0], [s * 0.27, -0.13], [s * 0.3, -0.3], [s * 0.14, -0.14]]), 0.035);
  pen.form(tones.leaf, (c) => c.ellipse(0, -0.02, 0.12, 0.06, 0, 0, TAU), 0.035);
}

// ── Plants: root at (0, 0), y up is negative ─────────

interface Bloom {
  at: Dot;
  turn: number;
  size: number;
  form: number;
  state: State;
}
interface Stem {
  points: Dot[];
  width: number;
}
interface Plant {
  stems: Stem[];
  leaves: { at: Dot; turn: number; size: number; mirror: boolean }[];
  blooms: Bloom[];
  /** Sticks and pots behind the plant */
  frame?: (pen: Pen) => void;
}

interface Seedbed {
  /** 0 to 1 */
  growth: number;
  bulb: number;
  roll: (k: number) => number;
  state: (k: number) => State;
  form: (k: number) => number;
}

const PLANTS: readonly ((bed: Seedbed) => Plant)[] = [
  // One proud flower
  ({ growth, bulb, roll, state, form }) => {
    const h = 0.26 + growth * 0.17;
    const lean = (roll(1) - 0.5) * 0.08;
    const tip: Dot = [lean, -h];
    return {
      stems: [{ points: [[0, 0], [-lean * 0.8, -h * 0.4], tip], width: 0.0095 }],
      leaves: Array.from({ length: 2 + Math.round(growth * 2) }, (_, i) => ({ at: [-lean * 0.7 * Math.sin((i + 1) * 0.8), -h * (0.16 + i * 0.17)], turn: -0.5 + roll(i + 5) * 0.25, size: 0.13 - i * 0.012, mirror: i % 2 === 0 })),
      blooms: [{ at: tip, turn: lean * 2, size: 0.27 * bulb, form: form(0), state: state(0) === BUD ? DARK : state(0) }],
    };
  },
  // Bells on a bow
  ({ growth, bulb, roll, state, form }) => {
    const h = 0.42 + growth * 0.16;
    const bow: Dot[] = [[0, 0], [-0.045, -h * 0.5], [0.01, -h * 0.9], [0.12, -h], [0.215, -h * 0.86]];
    const spots = sampleLimb(bow, [0], 8).slice(11);
    const count = 3 + Math.round(growth * 2);
    const blooms = Array.from({ length: count }, (_, i): Bloom => {
      const [x, y] = spots[Math.round(((i + 0.3) / (count - 0.7)) * (spots.length - 1))];
      return { at: [x + (i === 0 ? -0.03 : 0.004), y + 0.035], turn: Math.PI + (i === 0 ? 0.5 : 0.24 - i * 0.12), size: (0.15 - i * 0.008) * bulb, form: form(0), state: state(i) };
    });
    return {
      stems: [{ points: bow, width: 0.009 }, ...blooms.map(({ at }, i): Stem => {
        const [x, y] = spots[Math.round(((i + 0.3) / (count - 0.7)) * (spots.length - 1))];
        return { points: [[x, y], at], width: 0.0055 };
      })],
      leaves: [0, 1, 2].map((i) => ({ at: [-0.02 - i * 0.012, -h * (0.12 + i * 0.16)], turn: -0.6 + roll(i + 5) * 0.3, size: 0.15 - i * 0.02, mirror: i % 2 === 1 })),
      blooms,
    };
  },
  // Bush with many arms
  ({ growth, bulb, roll, state, form }) => {
    const count = 4 + Math.round(growth * 3);
    const blooms = Array.from({ length: count }, (_, i): Bloom => {
      const t = i / (count - 1) - 0.5;
      const far = (0.27 + growth * 0.09) * (0.86 + 0.2 * Math.cos(t * 3) + (i % 2) * 0.17);
      return { at: [Math.sin(t * 2.0) * far * 0.8, -0.11 - Math.cos(t * 1.7) * far], turn: t * 1.1, size: 0.145 * bulb, form: form(i % 2), state: state(i) };
    });
    return {
      stems: [{ points: [[0, 0], [0, -0.12]], width: 0.0125 }, ...blooms.map(({ at: [x, y] }): Stem => ({ points: [[0, -0.07], [x * 0.45, y * 0.45 - 0.015], [x, y]], width: 0.0068 }))],
      leaves: blooms.filter((_, i) => i % 2 === 0 || growth > 0.6).map(({ at: [x, y] }, i) => ({ at: [x * 0.55, y * 0.55], turn: -0.3 + roll(i + 5) * 0.4, size: 0.085, mirror: x < 0 })),
      blooms,
    };
  },
  // Climber on sticks
  ({ growth, bulb, roll, state, form }) => {
    const h = 0.6;
    const long = 0.5 + growth * 0.5;
    const vine = (side: number): Dot[] => Array.from({ length: Math.round(9 * long) }, (_, i) => {
      const t = i / 8;
      return [Math.cos(i * 1.45 + side) * 0.105 * (1 - t * 0.72), -t * h * 0.98];
    });
    const [one, two] = [vine(0), vine(Math.PI)];
    const blooms = [...one.slice(2), ...two.slice(2)].filter(([x], i) => Math.abs(x) > 0.03 || i % 3 === 0).map(([x, y], i): Bloom => ({ at: [x * 1.35, y], turn: Math.sign(x || 1) * (0.9 + roll(i) * 0.6), size: 0.088 * bulb, form: form(i % 3), state: state(i) }));
    return {
      stems: [{ points: [[0, 0], ...one.slice(1)], width: 0.0068 }, { points: [[0, 0], ...two.slice(1)], width: 0.0068 }],
      leaves: one.slice(1).map(([x, y], i) => ({ at: [-x, y - 0.025], turn: -0.2 + roll(i + 5) * 0.4, size: 0.062, mirror: x > 0 })),
      blooms,
      frame: (pen) => {
        const wood = near(pen.look, 30, 0.46);
        for (const s of [-1, 0, 1]) pen.line(deep(pen.look, wood, 0.25 * (1 - Math.abs(s))), 0.0095, [s * 0.13, 0.01], [-s * 0.02, -h - 0.05]);
        for (const t of [0.3, 0.6]) pen.line(wood, 0.007, [-0.13 * (1 - t) - 0.012, -h * t], [0.13 * (1 - t) + 0.012, -h * t]);
        pen.line(near(pen.look, 12, 0.5), 0.02, [-0.012, -h + 0.02], [0.012, -h + 0.02]);
      },
    };
  },
  // Three straight tulips
  ({ growth, bulb, roll, state, form }) => {
    const heights = [0.2 + growth * 0.12, 0.29 + growth * 0.17, 0.17 + growth * 0.1];
    const blooms = heights.map((h, i): Bloom => ({ at: [(i - 1) * 0.115 + (roll(i) - 0.5) * 0.02, -h], turn: (i - 1) * 0.16, size: 0.185 * bulb, form: form(0), state: state(i) }));
    return {
      stems: blooms.map(({ at: [x, y] }) => ({ points: [[0, 0], [x * 0.75, y * 0.45], [x, y]], width: 0.0085 })),
      leaves: [[-0.05, -0.02, true, 0.17], [0.05, -0.02, false, 0.18], [0, -0.03, false, 0.13]].map(([x, y, mirror, size]) => ({ at: [x as number, y as number], turn: -1.05, size: size as number, mirror: mirror as boolean })),
      blooms,
    };
  },
  // Big fruit on the ground
  ({ growth, bulb, roll, state, form }) => {
    const long = 0.085 + growth * 0.04;
    const [big, small] = [0.21 * bulb, 0.17 * bulb];
    const vine: Dot[] = [[0, 0], [0.02, -0.1], [long * 0.8, -0.12], [long, -0.03 - small * 0.3]];
    const back: Dot[] = [[0, 0], [-0.03, -0.11], [-long * 0.8, -0.13], [-long - 0.01, -0.03 - big * 0.3]];
    const blooms: Bloom[] = [
      { at: [-long - 0.01, -0.03 - big * 0.3], turn: -1.75, size: big, form: roll(3) < 0.5 ? 1 : 9, state: state(0) },
      { at: [long, -0.03 - small * 0.3], turn: 1.75, size: small, form: roll(3) < 0.5 ? 1 : 9, state: state(1) },
      { at: [0.0, -0.16], turn: 0.15, size: 0.15 * bulb, form: form(1), state: state(2) },
    ];
    return {
      stems: [{ points: [[0, 0], [0.0, -0.08], [0.0, -0.16]], width: 0.008 }, { points: vine, width: 0.0085 }, { points: back, width: 0.0085 }],
      leaves: [0, 1, 2, 3].map((i) => ({ at: [(i - 1.5) * 0.045, -0.055 - (i % 2) * 0.02], turn: -0.75 + roll(i + 5) * 0.4, size: 0.12, mirror: i < 2 })),
      blooms,
    };
  },
  // A tree
  ({ growth, bulb, roll, state, form }) => {
    const h = 0.33 + growth * 0.05;
    const count = 6 + Math.round(growth * 4);
    const blooms = Array.from({ length: count }, (_, i): Bloom => {
      const a = i * 2.4 + roll(20) * 6;
      const r = 0.05 + 0.15 * Math.sqrt((i + 0.4) / count);
      return { at: [Math.cos(a) * r * 1.15, -h - 0.13 + Math.sin(a) * r * 0.72], turn: Math.PI + (roll(i) - 0.5) * 0.5, size: 0.1 * bulb, form: form(i % 2), state: state(i) };
    });
    return {
      stems: [{ points: [[0, 0], [0.012, -h * 0.5], [0, -h]], width: 0.017 }, ...[-1, -0.35, 0.4, 1].map((s): Stem => ({ points: [[0, -h * 0.75], [s * 0.07, -h * 1.05], [s * 0.12, -h - 0.13 + Math.abs(s) * 0.04]], width: 0.0095 })), ...blooms.map(({ at: [x, y] }): Stem => ({ points: [[x * 0.6, y - 0.06], [x, y]], width: 0.0045 }))],
      leaves: Array.from({ length: 13 + Math.round(growth * 6) }, (_, i) => {
        const a = i * 2.4;
        const r = 0.2 * Math.sqrt((i + 0.6) / 18);
        return { at: [Math.cos(a) * r, -h - 0.14 + Math.sin(a) * r * 0.75], turn: -0.7 + roll(i + 5) * 0.8, size: 0.105, mirror: Math.cos(a) < 0 };
      }),
      blooms,
    };
  },
];

/** Turns a plant into cables, leaves and bulbs */
function drawPlant(pen: Pen, plant: Plant, tones: Tones, braid: string, tints: readonly string[], live: boolean) {
  const { look } = pen;
  plant.frame?.(pen);
  const cable = ({ points, width }: Stem) => {
    pen.limb(tones.stem, points, points.map((_, i) => width * (1 - (i / points.length) * 0.25)), Math.max(0.005, 1.2 / pen.pixel));
    // Woven cover
    if (width * pen.pixel < 2.6) return;
    const spots = sampleLimb(points, [width], points.length < 3 ? 12 : 7);
    pen.stroke(braid, width * 0.5, (c) => spots.forEach(([x, y], i) => {
      if (i === 0 || i % 2) return;
      const turn = Math.atan2(y - spots[i - 1][1], x - spots[i - 1][0]) + 0.75;
      c.moveTo(...on(-width * 0.62, turn, x, y));
      c.lineTo(...on(width * 0.62, turn, x, y));
    }));
  };
  // A leaf whose veins are the lines of a circuit board
  const leaf = ({ at, turn, size, mirror }: Plant['leaves'][number], k: number) => pen.at(at[0], at[1], size, (one) => {
    const color = k % 3 === 1 ? light(look, tones.leaf, 0.18) : tones.leaf;
    one.form(color, (c) => {
      c.moveTo(0, 0);
      c.bezierCurveTo(0.2, -0.42, 0.7, -0.4, 1, -0.04);
      c.bezierCurveTo(0.7, 0.3, 0.24, 0.32, 0, 0);
      c.closePath();
    }, 0.05);
    const vein = tones.brass;
    if (one.pixel < 22) return one.curve(vein, 0.05, [[0.05, 0], [0.5, -0.04], [0.86, -0.04]]);
    one.stroke(vein, 0.038, (c) => {
      c.moveTo(0.05, 0);
      c.lineTo(0.84, -0.04);
      for (const [x, s] of [[0.24, -1], [0.38, 1], [0.52, -1]]) {
        c.moveTo(x, -0.02);
        c.lineTo(x + 0.1, s * 0.12 - 0.02);
        c.lineTo(x + 0.19, s * 0.12 - 0.02);
      }
    });
    for (const [x, y] of [[0.43, -0.14], [0.57, 0.1], [0.71, -0.14], [0.86, -0.04]]) one.disc(vein, x, y, 0.045);
  }, mirror ? -turn : turn, mirror);
  plant.stems.forEach(cable);
  plant.leaves.forEach(leaf);
  for (const { at, turn, size, form, state } of plant.blooms) pen.at(at[0], at[1], size, (one) => drawBulb(one, form, live || state === BUD ? state : DARK, tones, tints[form % tints.length]), turn, false, 0.04);
}

// ── Garden life ─────────

const SPARK: Dot[] = [[0.1, -0.5], [-0.28, 0.08], [-0.04, 0.06], [-0.14, 0.5], [0.28, -0.1], [0.04, -0.08], [0.3, -0.46]];

function drawSparks(pen: Pen, spots: readonly Dot[], size: number, { hot, lit }: Tones) {
  for (const [i, [x, y]] of spots.entries()) pen.at(x, y, size * (0.8 + (i % 3) * 0.2), (one) => one.poly(i % 3 === 1 ? hot : lit, SPARK, 0.14), (i % 4) * 0.3 - 0.4);
}

interface Hand {
  pen: Pen;
  wear: Wear;
  tones: Tones;
  roll: number;
  a: string;
  b: string;
  ground: string;
}

/** Straw hat, dungarees and rubber gloves: this is electric work */
function drawGardener({ pen, wear, a, b, roll }: Hand, stance: Stance) {
  const { look } = pen;
  const straw = near(look, 44, 0.74);
  const glove = distinct(wear.top, [near(look, 48, 0.7), a, look.pale], 70);
  const hat = Math.floor(((roll * 13) % 1) * 3);
  drawPerson(pen, wear, stance, {
    head: (one) => {
      if (hat === 0) {
        one.ball(straw, 0, -0.045, 0.155, 0.036);
        one.form(straw, (c) => c.roundRect(-0.072, -0.135, 0.144, 0.092, [0.05, 0.05, 0, 0]));
        one.flat(b, -0.072, -0.072, 0.144, 0.024);
      } else if (hat === 1) {
        // Scarf around the hair
        one.form(a, (c) => {
          c.moveTo(-0.088, -0.02);
          c.bezierCurveTo(-0.1, -0.15, 0.1, -0.15, 0.088, -0.03);
          c.quadraticCurveTo(0, -0.075, -0.088, -0.02);
          c.closePath();
        });
        for (const [x, y] of [[-0.04, -0.08], [0.01, -0.095], [0.05, -0.075]]) one.disc(b, x, y, 0.011);
      }
    },
    torso: wear.skirt ? undefined : (one) => {
      const bib = wear.low;
      one.box(bib, -0.052, 0.12, 0.104, 0.18, 0.014, 0.01);
      for (const s of [-1, 1]) one.line(bib, 0.018, [s * 0.042, 0.13], [s * 0.052, 0.02]);
      one.flat(lerpColor(bib, look.pale, 0.35), -0.028, 0.155, 0.056, 0.036, 0.006);
    },
  });
  for (const [, hand] of stance.arms) pen.ball(glove, hand[0], hand[1], 0.029, 0.029, 0, 0.012);
}

const legsAt = (x = 0): Stance['legs'] => [[[x - 0.035, -0.26], [x - 0.045, -0.036]], [[x + 0.045, -0.26], [x + 0.05, -0.036]]];
const reach = (shoulder: Dot, hand: Dot, bend = 0.05): readonly [Dot, Dot] => {
  const middle = between(shoulder, hand, 0.5);
  return [[middle[0] + bend * 0.4, middle[1] + bend], hand];
};

/** A small sprout with two leaves and a bulb no bigger than a berry */
function drawSprout(pen: Pen, x: number, size: number, tones: Tones, lit: boolean, form: number) {
  pen.at(x, 0, size, (one) => {
    one.limb(tones.stem, [[0, 0.05], [0.05, -0.3], [0, -0.55]], [0.055, 0.045, 0.04], 0.04);
    for (const s of [-1, 1]) one.form(tones.leaf, (c) => traceSmooth(c, [[0, -0.26], [s * 0.2, -0.46], [s * 0.52, -0.46], [s * 0.3, -0.24]]), 0.045);
    one.at(0, -0.52, 0.62, (bulb) => drawBulb(bulb, form, lit ? LIT : BUD, tones, tones.lit), 0, false, 0.06);
  });
}

function drawBasket(pen: Pen, tones: Tones, weave: string) {
  const { look } = pen;
  pen.arc(deep(look, weave, 0.3), 0.022, 0, -0.17, 0.16, Math.PI * 1.02, Math.PI * 1.98);
  for (const [x, y, turn, form, state] of [[-0.09, -0.15, -0.5, 0, LIT], [0.09, -0.15, 0.5, 1, LIT], [0.0, -0.17, 0.05, 3, LIT], [-0.045, -0.12, -0.2, 7, DARK], [0.05, -0.12, 0.25, 5, LIT]] as const) pen.at(x * 0.7, y + 0.07, 0.19, (one) => drawBulb(one, form, state, tones, tones.lit), turn, false, 0.05);
  pen.poly(weave, [[-0.17, -0.17], [0.17, -0.17], [0.13, 0], [-0.13, 0]], 0.012);
  pen.stroke(deep(look, weave, 0.4), 0.009, (c) => {
    for (const k of [0.33, 0.66]) {
      c.moveTo(-0.17 + k * 0.04, -0.17 + k * 0.17);
      c.lineTo(0.17 - k * 0.04, -0.17 + k * 0.17);
    }
    for (let i = -3; i <= 3; i++) {
      c.moveTo(i * 0.046, -0.17);
      c.lineTo(i * 0.036, 0);
    }
  });
  pen.box(light(look, weave, 0.3), -0.18, -0.185, 0.36, 0.032, 0.014, 0.01);
}

/** Each stands on y = 0; a person is one unit tall. `glow` places are lit up before they are drawn. */
const SCENES: readonly { glow: readonly (readonly [number, number, number])[]; draw: (hand: Hand) => void }[] = [
  // Waters the seedlings with sparks
  {
    glow: [[0.52, -0.2, 0.26]],
    draw: (hand) => {
      const { pen, tones, a, b, roll } = hand;
      drawGardener(hand, { hip: [-0.16, -0.48], neck: [-0.13, -0.78], legs: legsAt(-0.16), arms: [reach([-0.12, -0.72], [0.1, -0.56]), reach([-0.09, -0.72], [0.14, -0.66], 0.03)], face: 1 });
      const tin = distinct(hand.ground, [b, a, pen.look.pale], 80);
      pen.at(0.19, -0.56, 1, (can) => {
        can.stroke(deep(pen.look, tin, 0.4), 0.02, (c) => c.arc(-0.035, -0.08, 0.09, Math.PI * 0.85, Math.PI * 1.95));
        can.limb(tin, [[0.07, 0.05], [0.16, -0.02], [0.24, -0.1]], [0.028, 0.02, 0.017], 0.012);
        can.poly(tin, [[0.2, -0.13], [0.29, -0.13], [0.255, -0.06]], 0.012);
        can.box(tin, -0.085, -0.07, 0.17, 0.17, 0.022, 0.014);
        can.poly(tones.lit, [...SPARK].map(([x, y]): Dot => [x * 0.13, y * 0.13 + 0.015]), 0.008);
      }, 0.72);
      drawSparks(pen, [[0.41, -0.5], [0.5, -0.5], [0.46, -0.42], [0.55, -0.41], [0.42, -0.34], [0.52, -0.32], [0.6, -0.33], [0.47, -0.25], [0.57, -0.23]], 0.075, tones);
      for (const [i, x] of [0.36, 0.5, 0.64].entries()) drawSprout(pen, x, 0.17 + ((roll * 7 + i * 0.4) % 1) * 0.05, tones, i === 1, [0, 1, 2][i]);
    },
  },
  // Carries the harvest home
  {
    glow: [[0.0, -0.62, 0.3], [0.42, -0.16, 0.24]],
    draw: (hand) => {
      const { pen, tones } = hand;
      const weave = near(pen.look, 34, 0.56);
      drawGardener(hand, { hip: [-0.02, -0.48], neck: [0, -0.78], legs: [[[-0.07, -0.27], [-0.18, -0.06]], [[0.07, -0.27], [0.1, -0.036]]], arms: [reach([-0.08, -0.72], [-0.16, -0.48], 0.02), reach([0.08, -0.72], [0.2, -0.5], 0.02)], face: 1 });
      pen.at(0.02, -0.44, 1.05, (one) => drawBasket(one, tones, weave));
      const glove = distinct(hand.wear.top, [near(pen.look, 48, 0.7), hand.a, pen.look.pale], 70);
      for (const x of [-0.16, 0.2]) pen.ball(glove, x, -0.5, 0.032, 0.032, 0, 0.012);
      pen.at(0.44, 0, 1.0, (one) => drawBasket(one, tones, deep(pen.look, weave, 0.15)));
    },
  },
  // Pulls the big switch
  {
    glow: [[0.3, -0.86, 0.2]],
    draw: (hand) => {
      const { pen, tones, a, b } = hand;
      const { look } = pen;
      pen.box(near(look, 30, 0.4), 0.24, -0.8, 0.09, 0.82, 0.01);
      pen.box(distinct(hand.ground, [a, b, look.pale], 80), 0.14, -0.74, 0.29, 0.4, 0.03);
      pen.poly(tones.lit, SPARK.map(([x, y]): Dot => [0.36 + x * 0.12, -0.46 + y * 0.16]), 0.01);
      for (const y of [-0.68, -0.44]) for (const x of [0.2, 0.28]) pen.box(tones.brass, x - 0.017, y, 0.034, 0.05, 0.006, 0.01);
      for (const x of [0.2, 0.28]) pen.line(tones.brass, 0.02, [x, -0.44], [x - 0.05, -0.6]);
      pen.line(near(look, 8, 0.5), 0.042, [0.12, -0.61], [0.26, -0.61]);
      pen.at(0.285, -0.8, 0.22, (one) => drawBulb(one, 1, LIT, tones, tones.lit), 0, false, 0.05);
      drawGardener(hand, { hip: [-0.14, -0.48], neck: [-0.13, -0.78], legs: legsAt(-0.14), arms: [reach([-0.18, -0.72], [-0.26, -0.5], 0.0), reach([-0.09, -0.72], [0.12, -0.62])], face: 1 });
    },
  },
  // Picks a ripe one from the ladder
  {
    glow: [[0.36, -1.28, 0.3], [0.62, -0.98, 0.26], [-0.32, -0.16, 0.22]],
    draw: (hand) => {
      const { pen, tones } = hand;
      const { look } = pen;
      const wood = near(look, 34, 0.55);
      // Tall stem with two bulbs
      pen.limb(tones.stem, [[0.46, 0.03], [0.5, -0.5], [0.42, -0.9], [0.36, -1.12]], [0.034, 0.03, 0.026, 0.02], 0.014);
      pen.limb(tones.stem, [[0.49, -0.55], [0.58, -0.68], [0.62, -0.82]], [0.022, 0.02, 0.018], 0.014);
      for (const [x, y, s] of [[0.49, -0.3, 1], [0.47, -0.42, -1], [0.45, -0.8, 1]]) pen.form(tones.leaf, (c) => traceSmooth(c, [[x, y], [x + s * 0.14, y - 0.13], [x + s * 0.34, y - 0.1], [x + s * 0.18, y + 0.03]]), 0.014);
      pen.at(0.36, -1.1, 0.34, (one) => drawBulb(one, 0, LIT, tones, tones.lit), -0.15, false, 0.04);
      pen.at(0.62, -0.8, 0.29, (one) => drawBulb(one, 3, LIT, tones, tones.lit), 0.2, false, 0.04);
      pen.line(deep(look, wood, 0.3), 0.024, [0.16, -0.62], [0.26, 0]);
      for (const x of [-0.12, 0.08]) pen.line(wood, 0.028, [x, 0], [x + 0.06, -0.66]);
      for (const k of [0.14, 0.32, 0.5]) pen.line(wood, 0.024, [-0.12 + k * 0.09, -k], [0.08 + k * 0.09, -k]);
      pen.at(0.03, -0.32, 1, (up) => drawGardener({ ...hand, pen: up }, { hip: [0, -0.48], neck: [0.03, -0.78], legs: legsAt(0), arms: [reach([-0.02, -0.72], [0.12, -0.5]), reach([0.1, -0.74], [0.29, -0.8])], face: 1 }));
      pen.at(-0.32, 0, 0.92, (one) => drawBasket(one, tones, near(look, 34, 0.56)));
    },
  },
  // Kneels and plants a plug
  {
    glow: [[0.52, -0.3, 0.2]],
    draw: (hand) => {
      const { pen, tones } = hand;
      const { look } = pen;
      drawGardener(hand, { hip: [-0.12, -0.27], neck: [0.0, -0.54], legs: [[[-0.02, -0.06], [-0.2, -0.03]], [[0.06, -0.23], [0.05, -0.036]]], arms: [reach([0.02, -0.48], [0.2, -0.22]), reach([0.04, -0.48], [0.24, -0.16])], face: 1, feet: [0.5, 0] });
      // A young plant that is still to be plugged in
      pen.curve(tones.stem, 0.026, [[0.23, -0.1], [0.24, -0.26], [0.3, -0.36]]);
      for (const s of [-1, 1]) pen.form(tones.leaf, (c) => traceSmooth(c, [[0.24, -0.24], [0.24 + s * 0.06, -0.34], [0.24 + s * 0.17, -0.34], [0.24 + s * 0.08, -0.23]]), 0.012);
      pen.at(0.3, -0.35, 0.16, (one) => drawBulb(one, 0, BUD, tones, tones.lit), 0.3, false, 0.05);
      drawPlug(pen, 0.23, -0.1, 0.75, near(look, 8, 0.5), tones.brass);
      drawSprout(pen, 0.52, 0.24, tones, true, 1);
      // Little spade
      pen.line(near(look, 34, 0.55), 0.024, [-0.4, -0.26], [-0.4, -0.09]);
      pen.form(near(look, 215, 0.55), (c) => traceSmooth(c, [[-0.44, -0.1], [-0.36, -0.1], [-0.365, 0.0], [-0.4, 0.05], [-0.435, 0.0]]), 0.012);
    },
  },
  // Wheelbarrow full of light, and a child who helps
  {
    glow: [[0.32, -0.42, 0.36]],
    draw: (hand) => {
      const { pen, tones, a, roll } = hand;
      const { look } = pen;
      for (const [x, y, turn, form, state] of [[0.18, -0.3, -0.5, 6, LIT], [0.46, -0.3, 0.5, 1, LIT], [0.33, -0.36, 0.05, 0, LIT], [0.25, -0.3, -0.2, 3, DARK], [0.41, -0.3, 0.3, 2, LIT]] as const) pen.at(x, y + 0.06, 0.26, (one) => drawBulb(one, form, state, tones, tones.lit), turn, false, 0.05);
      const tray = distinct(hand.ground, [a, hand.b, look.pale], 80);
      pen.line(near(look, 34, 0.45), 0.026, [0.44, -0.11], [0.1, -0.24], [-0.08, -0.42]);
      pen.line(near(look, 34, 0.35), 0.022, [0.2, -0.16], [0.17, -0.01]);
      pen.poly(tray, [[0.06, -0.32], [0.6, -0.32], [0.48, -0.13], [0.18, -0.13]], 0.014);
      pen.line(light(look, tray, 0.5), 0.014, [0.11, -0.28], [0.54, -0.28]);
      pen.ball(look.ink, 0.5, -0.09, 0.09);
      pen.ball(tones.brass, 0.5, -0.09, 0.042, 0.042, 0, 0.01);
      drawGardener(hand, { hip: [-0.28, -0.48], neck: [-0.24, -0.78], legs: [[[-0.32, -0.27], [-0.42, -0.06]], [[-0.21, -0.27], [-0.17, -0.036]]], arms: [reach([-0.24, -0.72], [-0.08, -0.44]), reach([-0.2, -0.72], [-0.05, -0.41])], face: 1 });
      if (roll > 0.5) drawSprout(pen, -0.52, 0.2, tones, true, 2);
    },
  },
  // Children by a flower that has just opened
  {
    glow: [[0.06, -0.5, 0.34]],
    draw: (hand) => {
      const { pen, tones, wear, a, b, roll } = hand;
      pen.limb(tones.stem, [[0.06, 0.03], [0.04, -0.2], [0.06, -0.36]], [0.03, 0.026, 0.022], 0.014);
      for (const s of [-1, 1]) pen.form(tones.leaf, (c) => traceSmooth(c, [[0.05, -0.08], [0.05 + s * 0.1, -0.2], [0.05 + s * 0.24, -0.2], [0.05 + s * 0.12, -0.07]]), 0.014);
      pen.at(0.06, -0.34, 0.4, (one) => drawBulb(one, 7, LIT, tones, tones.lit), 0, false, 0.04);
      pen.at(-0.32, 0, 0.72, (kid) => drawPerson(kid, wear, { hip: [0, -0.46], neck: [0.03, -0.76], legs: legsAt(), arms: [reach([0, -0.7], [0.18, -0.6]), reach([0.05, -0.7], [0.24, -0.66])], face: 1 }));
      const other: Wear = { ...wear, top: distinct(hand.ground, [wear.top === a ? b : a, pen.look.pale], 60), skirt: !wear.skirt, style: Math.floor(((roll * 23) % 1) * 8) };
      pen.at(0.42, 0, 0.66, (kid) => drawPerson(kid, other, { hip: [0, -0.46], neck: [-0.03, -0.76], legs: legsAt(), arms: [reach([0, -0.7], [-0.12, -0.92], 0), reach([-0.05, -0.7], [-0.2, -0.86], 0)], face: -1 }));
    },
  },
];

/** A plug with its two prongs down; (0, 0) is where the cable goes in */
function drawPlug(pen: Pen, x: number, y: number, size: number, color: string, brass: string, turn = 0) {
  pen.at(x, y, size, (one) => {
    for (const s of [-1, 1]) one.box(brass, s * 0.022 - 0.007, 0.055, 0.014, 0.045, 0.004, 0.006);
    one.form(color, (c) => {
      c.moveTo(-0.014, -0.012);
      c.lineTo(0.014, -0.012);
      c.bezierCurveTo(0.018, 0.012, 0.044, 0.012, 0.046, 0.04);
      c.lineTo(0.046, 0.058);
      c.lineTo(-0.046, 0.058);
      c.lineTo(-0.046, 0.04);
      c.bezierCurveTo(-0.044, 0.012, -0.018, 0.012, -0.014, -0.012);
      c.closePath();
    }, 0.01);
    one.line(light(one.look, color, 0.5), 0.007, [-0.03, 0.036], [-0.02, 0.022]);
  }, turn);
}

/** A moth that works like a bee; flies to the right */
function drawMoth(pen: Pen, wing: string, spot: string, fur: string) {
  const { look } = pen;
  for (const [turn, size] of [[-2.05, 0.8], [-1.25, 1]] as const) pen.at(-0.02, -0.06, size, (one) => {
    one.blob(wing, [[0, 0], [0.24, -0.26], [0.6, -0.26], [0.7, 0.02], [0.46, 0.2], [0.18, 0.12]], 0.05);
    one.blob(spot, [[0.42, -0.17], [0.58, -0.13], [0.56, 0.0], [0.44, 0.04]], 0);
    one.line(deep(look, wing, 0.4), 0.03, [0.12, -0.02], [0.4, -0.06]);
  }, turn);
  pen.ball(fur, -0.1, 0.02, 0.29, 0.15, 0.12, 0.05);
  pen.clip((c) => c.ellipse(-0.1, 0.02, 0.29, 0.15, 0.12, 0, TAU), () => {
    for (const x of [-0.3, -0.14, 0.02]) pen.flat(look.ink, x, -0.2, 0.075, 0.45);
  });
  pen.ball(fur, 0.24, -0.01, 0.12, 0.12, 0, 0.05);
  pen.disc(look.ink, 0.28, -0.03, 0.035);
  for (const [x, y] of [[0.42, -0.26], [0.5, -0.18]]) pen.curve(look.ink, 0.035, [[0.28, -0.1], [0.36, y + 0.04], [x, y]]);
}

// scheme-mode: semantic — bg tints the evening skies, foregrounds become leaves, cables, soil and light
export const lightBulbGardens: PatternGenerator = {
  name: 'light-bulb-gardens',
  displayName: 'Light Bulb Gardens',
  description:
    'Garden beds where light bulbs grow on woven cables: plugs for roots in sockets under the soil, leaves with circuit lines, bells, tulips, climbers and bulb trees, gardeners who water seedlings with sparks, striped moths as bees and baskets of glowing harvest.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const bulbSize = getParam(options, paramDefs, 'bulbSize');
    const growth = getParam(options, paramDefs, 'growth');
    const current = getParam(options, paramDefs, 'current');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = Math.min(width, height) / granularity;
    const [slideX, slideY, firstPlant, firstScene, firstHue, firstForm] = rolls(forkRand(rand), 6);
    const slotAt = forkPlaces(rand);
    const bloomAt = forkPlaces(rand);
    const soilAt = forkPlaces(rand);
    const airAt = forkPlaces(rand);
    const wrap = (value: number, count: number) => ((value % count) + count) % count;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.005);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = look.single ? [look.brights[1], look.brights[0], look.brights[2]] : look.brights;
    const hueAt = (k: number) => colors[wrap(k, colors.length)];

    const pitch = 0.37;
    const down = 0.97;
    const offY = -0.44 + (slideY - 0.5) * 0.14;
    const [firstRow, lastRow] = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down)];
    const hueOf = (row: number) => Math.floor(firstHue * 20) + row;
    const skyOf = (row: number) => (look.single ? bg : lerpColor(bg, hueAt(hueOf(row)), night ? 0.14 : 0.22));
    // Each sky begins behind the soil of the bed above it
    for (let row = firstRow; row <= lastRow; row++) pen.form(skyOf(row), (c) => c.rect(-halfX - 0.1, offY + row * down - 0.12, halfX * 2 + 0.2, down + 0.02), 0);

    // From the lowest bed to the highest: the soil hides the glow of the plants below it
    for (let row = lastRow; row >= firstRow; row--) {
      const top = offY + row * down;
      const ground = top + down * 0.75;
      if (top - 0.05 > halfY || top + down + 0.12 < -halfY) continue;
      const shift = (slideX - 0.5) * pitch + wrap(row, 2) * pitch * 0.5;
      const [hue, sky] = [hueOf(row), skyOf(row)];
      const [from, to] = [Math.floor((-halfX - shift) / pitch) - 1, Math.ceil((halfX - shift) / pitch) + 1];

      // Hills with rows of far lights
      const far = lerpColor(sky, look.single ? hueAt(0) : hueAt(hue + 1), night ? 0.2 : 0.17);
      const farther = lerpColor(sky, far, 0.5);
      const hill = (base: number, lift: number, phase: number): Trace => (c) => {
        c.moveTo(-halfX - 0.1, ground + 0.05);
        for (let x = -halfX - 0.1; x < halfX + 0.16; x += 0.05) c.lineTo(x, ground - base - lift * Math.sin((x - shift) * (TAU / pitch) * 0.25 + phase) - lift * 0.5 * Math.sin((x - shift) * (TAU / pitch) * 0.5 + phase * 2));
        c.lineTo(halfX + 0.16, ground + 0.05);
        c.closePath();
      };
      const dusk = near(look, 46, 0.8);
      pen.form(farther, hill(0.3, 0.06, row * 1.7), 0);
      pen.clip(hill(0.17, 0.045, row * 2.3 + 2), () => {
        pen.form(far, (c) => c.rect(-halfX - 0.1, ground - 0.4, halfX * 2 + 0.3, 0.5), 0);
        pen.form(lerpColor(far, dusk, 0.5), (c) => {
          for (let j = 0; j < 7; j++) for (let x = Math.floor((-halfX - shift) / 0.07) * 0.07; x < halfX - shift + 0.1; x += 0.07) {
            const y = ground - 0.27 + j * 0.036;
            c.moveTo(shift + x + (j % 2) * 0.035 + 0.006, y);
            c.arc(shift + x + (j % 2) * 0.035, y, 0.0045 + j * 0.0007, 0, TAU);
          }
        }, 0);
      });

      const leafColors = [near(look, 130, night ? 0.56 : 0.38), near(look, 165, night ? 0.64 : 0.48), near(look, 125, night ? 0.68 : 0.56)];
      const litGlass = near(look, 48, 0.8);
      const tonesOf = (k: number): Tones => {
        const leaf = distinct(sky, [leafColors[wrap(k, 3)], leafColors[0], ink, pale], 70);
        return {
          cold: lerpColor(near(look, 205, night ? 0.62 : 0.72), sky, 0.25),
          lit: litGlass,
          core: light(look, litGlass, 0.75),
          hot: near(look, 16, 0.5),
          brass: near(look, 40, night ? 0.72 : 0.64),
          leaf,
          stem: distinct(sky, [deep(look, leaf, 0.22), hueAt(k), ink, pale], 80),
          line: near(look, 8, 0.48),
        };
      };

      // Plan the bed: two plants, then somebody who looks after them
      const beds = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const [dx, kindRoll, socket, roll, hueRoll, plugged] = rolls(slotAt(row, col), 6);
        const serial = col + row * 2;
        const own = rolls(bloomAt(row, col), 30);
        const x = shift + (col + (dx - 0.5) * 0.1) * pitch;
        const live = plugged > 0.1;
        const mirror = roll < 0.5;
        const scene = wrap(serial, 3) === 2 ? wrap(Math.floor(serial / 3) + Math.floor(firstScene * SCENES.length), SCENES.length) : -1;
        const plants = Math.floor(serial / 3) * 2 + wrap(serial, 3);
        const plantKind = wrap(plants * 3 + Math.floor(firstPlant * PLANTS.length) + Math.floor(kindRoll * 1.6), PLANTS.length);
        const bed: Seedbed = {
          growth,
          bulb: bulbSize,
          roll: (k) => own[wrap(k, 30)],
          state: (k) => {
            const value = (own[wrap(k + 9, 30)] * 7) % 1;
            if (own[wrap(k + 17, 30)] < (1 - growth) * 0.5) return BUD;
            return value < 0.27 + current * 0.73 ? LIT : DARK;
          },
          form: (k) => wrap(plants * 3 + Math.floor(firstForm * FORMS.length) + k * 4, FORMS.length),
        };
        return { col, x, scene, live, mirror, roll, socket, k: col + Math.floor(hueRoll * 3), plant: scene < 0 ? PLANTS[plantKind](bed) : undefined };
      });

      // The light in the air comes first, so that it lies behind everything
      const people = 0.3;
      const lights: [number, number, number][] = [];
      for (const { x, scene, live, mirror, plant } of beds) {
        const s = mirror ? -1 : 1;
        if (plant && live) for (const { at, turn, size, form, state } of plant.blooms) {
          if (state !== LIT) continue;
          const far2 = -FORMS[form].heart[0] * size;
          lights.push([x + s * (at[0] + Math.sin(turn) * far2), ground + at[1] - Math.cos(turn) * far2, size]);
        }
        if (scene >= 0) for (const [gx, gy, r] of SCENES[scene].glow) lights.push([x + s * gx * people, ground + gy * people, r * people * 1.15]);
      }
      const strong = 0.72 + current * 0.42;
      const warm = near(look, 44, night ? 0.6 : 0.86);
      for (const [far2, by] of [[1.12, night ? 0.16 : 0.32], [0.8, night ? 0.36 : 0.66]] as const) pen.form(lerpColor(sky, warm, by), (c) => {
        for (const [x, y, r] of lights) {
          c.moveTo(x + r * far2 * strong, y);
          c.arc(x, y, r * far2 * strong, 0, TAU);
        }
      }, 0);
      pen.stroke(lerpColor(sky, night ? litGlass : near(look, 36, 0.6), 0.75), 0.0042, (c) => {
        for (const [x, y, r] of lights) {
          if (r < 0.085) continue;
          const count = 14;
          for (let i = 0; i < count; i++) {
            const a = (i / count) * TAU + 0.2;
            c.moveTo(...on(r * (0.92 * strong), a, x, y));
            c.lineTo(...on(r * (i % 2 ? 1.02 : 1.12) * strong, a, x, y));
          }
        }
      });

      // ── Under the ground ─────────
      const earth = near(look, 26, night ? 0.36 : 0.36);
      const soil = look.single ? earth : distinct(sky, [earth, deep(look, earth, 0.4), light(look, earth, 0.4)], 60);
      const bumps = (y: number, size: number, k: number): Dot[] => {
        const list: Dot[] = [];
        for (let col = from; col <= to; col++) for (let n = 0; n < 2; n++) {
          const [dx, dy] = rolls(soilAt(row, col, n + k), 2);
          list.push([shift + (col + n / 2 + (dx - 0.5) * 0.2) * pitch, y + (dy - 0.5) * size + (n ? size * 0.5 : 0)]);
        }
        return list;
      };
      const bottom = bumps(ground + 0.2, 0.04, 0);
      const mass = (edge: readonly Dot[]): Trace => (c) => {
        traceSmooth(c, edge, false);
        c.lineTo(halfX + 1, ground);
        c.lineTo(-halfX - 1, ground);
        c.closePath();
      };
      // Roots that look for a socket in the air
      for (const [i, [x, y]] of bottom.entries()) if (i % 3 === 0) {
        const long = 0.025 + ((i * 0.618) % 1) * 0.03;
        pen.curve(deep(look, soil, 0.3), 0.005, [[x, y - 0.02], [x + 0.012, y + long * 0.5], [x - 0.006, y + long]]);
      }
      pen.form(deep(look, soil, 0.32), mass(bottom), 0.006);
      pen.form(soil, mass(bumps(ground + 0.125, 0.03, 2)), 0);
      for (let col = from; col <= to; col++) for (let n = 0; n < 5; n++) {
        const [dx, dy, big, turn] = rolls(soilAt(row, col, n + 6), 4);
        pen.ball(n % 2 ? light(look, soil, 0.3) : lerpColor(light(look, soil, 0.45), hueAt(col + n), 0.3), shift + (col + dx) * pitch, ground + 0.035 + dy * 0.14, 0.006 + big * 0.01, 0.005 + big * 0.006, turn * 3, 0.003);
      }
      // The main line: every socket hangs on it
      const mainAt = (x: number) => ground + 0.158 + Math.sin(x * 9 + row) * 0.007;
      const main: Dot[] = [];
      for (let x = -halfX - 0.06; x < halfX + 0.12; x += 0.06) main.push([x, mainAt(x)]);
      const mainColor = distinct(deep(look, soil, 0.32), [near(look, 8, 0.52), hueAt(hue + 2), pale], 70);
      pen.curve(deep(look, mainColor, 0.7), 0.021, main);
      pen.curve(mainColor, 0.013, main);
      pen.stroke(litGlass, 0.006, (c) => {
        // Current on its way
        for (let k = Math.floor(-halfX / 0.034); k * 0.034 < halfX; k++) {
          if (((k * 0.618) % 1 + 1) % 1 > current * 0.8) continue;
          const x = k * 0.034;
          c.moveTo(x, mainAt(x));
          c.lineTo(x + 0.013, mainAt(x + 0.013));
        }
      });
      const plate = distinct(soil, [pale, light(look, hueAt(hue), 0.7), ink], 90);
      for (const { x, scene, live, socket, k } of beds) {
        const tones = tonesOf(k);
        const color = distinct(soil, [hueAt(k + 1), hueAt(k + 2), pale], 70);
        if (scene >= 0) {
          // A battery feeds the line, or a mole has a look at it
          if (wrap(scene, 2) === 0) {
            pen.at(x, mainAt(x), 1, (one) => {
              one.box(ink, -0.058, -0.027, 0.108, 0.054, 0.009);
              one.flat(litGlass, 0.012, -0.027, 0.032, 0.054);
              one.box(tones.brass, 0.05, -0.012, 0.013, 0.024, 0.003);
              one.line(pale, 0.006, [-0.043, 0], [-0.027, 0]);
              one.line(ink, 0.006, [0.02, 0], [0.036, 0]);
              one.line(ink, 0.006, [0.028, -0.008], [0.028, 0.008]);
            });
          } else {
            const burrow = deep(look, soil, 0.62);
            pen.form(burrow, (c) => c.ellipse(x, ground + 0.092, 0.115, 0.044, 0, 0, TAU), 0);
            pen.at(x - 0.02, ground + 0.132, 1, (one) => {
              const fur = distinct(burrow, [near(look, 270, 0.46), light(look, ink, 0.35), pale], 60);
              one.form(withAlpha(litGlass, 0.5), (c) => {
                c.moveTo(0.052, -0.062);
                c.lineTo(0.128, -0.072);
                c.lineTo(0.12, -0.012);
                c.closePath();
              }, 0);
              one.form(fur, (c) => {
                c.moveTo(-0.07, 0);
                c.bezierCurveTo(-0.075, -0.06, 0.03, -0.085, 0.06, -0.03);
                c.quadraticCurveTo(0.08, -0.022, 0.07, -0.01);
                c.lineTo(0.05, 0);
                c.closePath();
              });
              one.ball(near(look, 350, 0.62), 0.076, -0.018, 0.0085, 0.0085, 0, 0.003);
              one.disc(ink, 0.044, -0.034, 0.0045);
              one.line(mainColor, 0.009, [0.0, -0.062], [0.045, -0.052]);
              one.ball(litGlass, 0.047, -0.06, 0.012, 0.012, 0, 0.004);
              one.limb(near(look, 350, 0.62), [[0.02, -0.012], [0.05, 0.0]], [0.011, 0.012], 0.004);
            });
          }
          continue;
        }
        // Socket
        const sx = x + (socket - 0.5) * 0.06;
        const sy = ground + 0.108;
        pen.line(deep(look, mainColor, 0.7), 0.014, [sx, sy + 0.01], [sx, mainAt(sx)]);
        pen.line(mainColor, 0.008, [sx, sy + 0.01], [sx, mainAt(sx)]);
        pen.box(plate, sx - 0.046, sy - 0.008, 0.092, 0.034, 0.008);
        for (const s of [-1, 1]) pen.disc(ink, sx + s * 0.02, sy + 0.004, 0.006);
        pen.disc(live ? litGlass : near(look, 8, 0.5), sx + 0.036, sy + 0.015, 0.0045);
        // Roots: the thick one ends in the plug
        const root = tones.stem;
        for (const [n, s] of [[0, -1], [1, 1]] as const) pen.curve(root, 0.0055, [[x, ground + 0.005], [x + s * 0.045, ground + 0.035], [x + s * (0.09 + socket * 0.02), ground + 0.03 + n * 0.02], [x + s * 0.115, ground + 0.06 + n * 0.012]]);
        const end: Dot = live ? [sx, sy - 0.058] : [x + (socket < 0.5 ? 0.075 : -0.075), ground + 0.055];
        pen.curve(deep(look, root, 0.6), 0.019, [[x, ground - 0.006], [(x + end[0]) / 2 + 0.008, ground + 0.022], end]);
        pen.curve(root, 0.012, [[x, ground - 0.006], [(x + end[0]) / 2 + 0.008, ground + 0.022], end]);
        drawPlug(pen, end[0], end[1], 0.8, color, tones.brass, live ? 0 : socket < 0.5 ? -1.1 : 1.1);
      }
      // Grass, with small coils among the blades
      const turf = distinct(sky, [leafColors[0], leafColors[1], ink, pale], 60);
      pen.form(turf, (c) => {
        c.moveTo(-halfX - 0.1, ground + 0.016);
        const blade = 0.0165;
        for (let k = Math.floor((-halfX - 0.1 - shift) / blade); k * blade + shift < halfX + 0.1; k++) {
          const x = k * blade + shift;
          const tall = 0.012 + 0.014 * (0.5 + 0.5 * Math.sin(k * 2.4) * Math.cos(k * 0.7));
          c.lineTo(x, ground - 0.004);
          c.lineTo(x + blade * (0.5 + 0.3 * Math.sin(k)), ground - tall);
        }
        c.lineTo(halfX + 0.1, ground - 0.004);
        c.lineTo(halfX + 0.1, ground + 0.016);
        c.closePath();
      }, 0.004);

      // ── Above the ground ─────────
      for (const { x, scene, live, mirror, plant, k } of beds) {
        if (!plant || scene >= 0) continue;
        const tones = tonesOf(k);
        const tints = [tones.lit, tones.lit, lerpColor(tones.lit, hueAt(k + 1), 0.55), tones.lit];
        pen.at(x, ground, 1, (one) => drawPlant(one, plant, tones, light(look, tones.stem, 0.45), tints, live), 0, mirror);
      }
      for (const { x, scene, mirror, roll, k } of beds) {
        if (scene < 0) continue;
        pen.at(x, ground, people, (one) => SCENES[scene].draw({ pen: one, wear: dress(roll, sky), tones: tonesOf(k), roll, a: hueAt(k + 1), b: hueAt(k + 3), ground: sky }), 0, mirror, 0.018);
      }
      for (const { col, x, roll, k } of beds) {
        const [there, dx, roll2, kind, size] = rolls(airAt(row, col, 1), 5);
        const px = x + pitch * (0.42 + dx * 0.16);
        const tones = tonesOf(k + 1);
        if (there < 0.3 + growth * 0.5) {
          pen.at(px, ground, 1, (one) => {
            if (kind < 0.6) drawSprout(one, 0, 0.075 + size * 0.03, tones, roll2 < current * 0.8, Math.floor(roll2 * 40) % FORMS.length);
            else if (kind < 0.8) {
              // A sign that shows what grows here
              one.box(near(look, 32, 0.45), -0.005, -0.09, 0.01, 0.1, 0.002);
              one.box(near(look, 38, 0.72), -0.036, -0.125, 0.072, 0.056, 0.006);
              one.at(0, -0.08, 0.04, (sign) => drawBulb(sign, Math.floor(roll * 40) % FORMS.length, DARK, { ...tones, cold: pale }, tones.lit), 0, false, 0.06);
            } else {
              // Snail with a bulb for a house
              one.at(-0.005, -0.016, 0.062, (house) => drawBulb(house, 1, roll2 < current ? LIT : DARK, tones, tones.lit), -0.9, false, 0.05);
              one.form(near(look, 24, 0.62), (c) => traceSmooth(c, [[-0.05, 0.002], [-0.02, -0.013], [0.02, -0.015], [0.034, -0.042], [0.05, -0.04], [0.048, -0.01], [0.03, 0.002]]), 0.004);
              for (const s of [0.036, 0.049]) one.line(near(look, 24, 0.45), 0.004, [s, -0.038], [s + 0.006, -0.058]);
            }
          });
        }
      }
      // Moths and their flight
      const wing = distinct(sky, [hueAt(hue + 2), hueAt(hue + 3), pale, ink], 85);
      for (const { col, x } of beds) for (let n = 0; n < 2; n++) {
        const [there, dx, dy, roll, size] = rolls(airAt(row, col, n + 2), 5);
        if (there > 0.32 + current * 0.35) continue;
        const [mx, my] = [x + (dx - 0.1) * pitch, ground - 0.4 - ((dy + n) / 2) * 0.24];
        const s = roll < 0.5 ? -1 : 1;
        const path: Dot[] = [[-0.2, 0.05], [-0.14, 0.012], [-0.1, 0.045], [-0.13, 0.066], [-0.145, 0.03], [-0.08, 0.0], [-0.035, 0.004]];
        const dots = sampleLimb(path, [0], 4);
        pen.form(distinct(sky, [light(look, sky, 0.8), deep(look, sky, 0.5)], 70), (c) => {
          for (const [px, py] of dots) {
            c.moveTo(mx + s * px + 0.0028, my + py);
            c.arc(mx + s * px, my + py, 0.0028, 0, TAU);
          }
        }, 0);
        const own = n ? distinct(sky, [hueAt(col), hueAt(col + 1), pale], 85) : wing;
        pen.at(mx, my, 0.062 + size * 0.022, (one) => drawMoth(one, own, distinct(own, [litGlass, pale], 60), near(look, 46, 0.8)), (roll - 0.5) * 0.3, s < 0, 0.05);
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
