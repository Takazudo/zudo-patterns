import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'glassSize', label: 'Glass Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bubbles', label: 'Bubbles (calm to wild)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'toppings', label: 'Toppings', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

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
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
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
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 70 ? 6 : 3);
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
  /** Which hair, 0 to 6 */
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
}

function drawHead(pen: Pen, { skin, hair, style }: Wear, face: number) {
  const { look, pixel } = pen;
  if (style === 2 || style === 5) {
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
  if (style === 4) for (let i = 0; i < 9; i++) pen.ball(hair, Math.cos(i * 0.52 + 2.6) * 0.07, -0.02 + Math.sin(i * 0.52 + 2.6) * 0.075, 0.032);
  pen.ball(skin, 0, 0, 0.066, 0.075);
  if (style === 6) pen.form(hair, (c) => {
    c.moveTo(-0.066, 0);
    c.bezierCurveTo(-0.07, 0.12, 0.07, 0.12, 0.066, 0);
    c.quadraticCurveTo(face * 0.02, 0.05, -0.066, 0);
  });
  else pen.form(hair, (c) => {
    c.moveTo(-0.07, 0.012 + face * 0.014);
    c.bezierCurveTo(-0.09, -0.105, 0.09, -0.105, 0.07, 0.012 - face * 0.014);
    c.quadraticCurveTo(0.045, -0.036, face * 0.03, -0.034);
    c.quadraticCurveTo(-0.04, -0.03, -0.07, 0.012 + face * 0.014);
  });
  if (pixel < 60) return;
  const fx = face * 0.02;
  for (const side of [-1, 1]) {
    pen.disc(look.ink, fx + side * 0.024, 0.005, 0.0085, 0.0105);
    pen.disc(near(look, 8, 0.6), fx + side * 0.04, 0.026, 0.011, 0.008);
  }
  if (style !== 6) pen.arc(look.ink, 0.0075, fx, 0.026, 0.018, 0.12 * Math.PI, 0.88 * Math.PI);
}

function drawPerson(pen: Pen, wear: Wear, { hip, neck, legs, arms, face }: Stance, extra?: { head?: (pen: Pen) => void; torso?: (pen: Pen) => void }) {
  const { skin, top, low, trim, shoe, skirt } = wear;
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
    }), 0, way < 0);
  };
  arm(0);
  leg(0);
  leg(1);
  if (skirt) {
    const hem = (t: number): Dot => [hip[0] + (t - 0.5) * 0.3, hip[1] + 0.27 + Math.sin(t * Math.PI * 5) * 0.012];
    pen.form(low, (c) => {
      c.moveTo(...at(0.62, -0.064));
      c.quadraticCurveTo(hip[0] - 0.09, hip[1] + 0.02, ...hem(0));
      for (let i = 1; i <= 10; i++) c.lineTo(...hem(i / 10));
      c.quadraticCurveTo(hip[0] + 0.09, hip[1] + 0.02, ...at(0.62, 0.064));
      c.closePath();
    });
    pen.curve(trim, 0.016, Array.from({ length: 11 }, (_, i): Dot => between(hem(i / 10), hip, 0.12)));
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

// ── Glasses. One unit tall, they stand on y = 0. ─────────

interface Glass {
  /** Height above the ground and half width, from the bottom of the bowl to its rim */
  bowl: readonly Dot[];
  /** Half width of the foot; glasses with a foot have a stem up to the bowl */
  foot?: number;
  tall: number;
  ribs: 'flutes' | 'cuts' | 'rings' | 'plain';
  handle?: boolean;
}

const GLASSES: readonly Glass[] = [
  // Straight and tall
  { bowl: [[0.015, 0.155], [0.3, 0.165], [0.65, 0.182], [1, 0.2]], tall: 0.95, ribs: 'cuts' },
  // The soda fountain classic
  { bowl: [[0.2, 0.05], [0.26, 0.105], [0.5, 0.135], [0.78, 0.17], [1, 0.225]], foot: 0.15, tall: 1.08, ribs: 'flutes' },
  // Pear shape
  { bowl: [[0.17, 0.04], [0.24, 0.13], [0.4, 0.185], [0.6, 0.15], [0.76, 0.135], [1, 0.205]], foot: 0.15, tall: 1.06, ribs: 'plain' },
  // Narrow and tall, on a stem
  { bowl: [[0.32, 0.02], [0.4, 0.075], [0.62, 0.105], [0.86, 0.108], [1, 0.1]], foot: 0.135, tall: 1.18, ribs: 'cuts' },
  // Mug
  { bowl: [[0.015, 0.2], [0.2, 0.215], [0.6, 0.205], [1, 0.225]], tall: 0.72, ribs: 'rings', handle: true },
  // Round, on a stem
  { bowl: [[0.34, 0.03], [0.4, 0.15], [0.56, 0.245], [0.74, 0.262], [0.9, 0.225], [1, 0.19]], foot: 0.16, tall: 0.94, ribs: 'plain' },
  // Low with a heavy bottom
  { bowl: [[0.02, 0.24], [0.4, 0.262], [1, 0.295]], tall: 0.55, ribs: 'cuts' },
  // Ruffled milkshake glass
  { bowl: [[0.14, 0.07], [0.2, 0.13], [0.44, 0.15], [0.72, 0.185], [1, 0.215]], foot: 0.17, tall: 1.0, ribs: 'rings' },
];

type Shape = readonly Dot[];
const STEPS = 26;

/** The half widths at even heights, smoothly joined */
function profile(keys: readonly Dot[]): Shape {
  const curve = sampleLimb(keys, [0], 12);
  const [from, to] = [keys[0][0], keys[keys.length - 1][0]];
  return Array.from({ length: STEPS + 1 }, (_, i): Dot => {
    const y = mix(from, to, i / STEPS);
    let k = 1;
    while (k < curve.length - 1 && curve[k][0] < y) k++;
    const [a, b] = [curve[k - 1], curve[k]];
    return [y, mix(a[1], b[1], Math.max(0, Math.min(1, (y - a[0]) / Math.max(1e-6, b[0] - a[0]))))];
  });
}
const SHAPES = GLASSES.map(({ bowl }) => profile(bowl));

const widthAt = (shape: Shape, y: number) => {
  const t = Math.max(0, Math.min(STEPS, ((y - shape[0][0]) / (shape[STEPS][0] - shape[0][0])) * STEPS));
  const i = Math.min(STEPS - 1, Math.floor(t));
  return mix(shape[i][1], shape[i + 1][1], t - i);
};

/** Closed path of the bowl between two heights, `thin` inside its outline */
const bowlPath = (shape: Shape, thin = 0, low = shape[0][0], high = shape[STEPS][0]) => (c: Ctx) => {
  const inside = shape.filter(([y]) => y > low && y < high);
  const side: Dot[] = [[low, widthAt(shape, low)], ...inside, [high, widthAt(shape, high)]];
  const round = Math.min(0.03, (high - low) * 0.2);
  c.moveTo(0, -low + 0.012);
  c.quadraticCurveTo(side[0][1] - thin, -low + 0.012, side[0][1] - thin, -low - round * 0.4);
  for (const [y, r] of side) if (y > low + round * 0.4) c.lineTo(r - thin, -y);
  for (const [y, r] of [...side].reverse()) if (y > low + round * 0.4) c.lineTo(-r + thin, -y);
  c.quadraticCurveTo(-side[0][1] + thin, -low + 0.012, 0, -low + 0.012);
  c.closePath();
};

// ── Drinks ─────────

interface Bar {
  red: string;
  pink: string;
  orange: string;
  gold: string;
  lime: string;
  green: string;
  blue: string;
  violet: string;
  brown: string;
  cream: string;
}

/** Colours from the bottom to the surface */
const DRINKS: readonly ((bar: Bar, look: Look) => readonly string[])[] = [
  ({ green, lime }) => [green, lime],
  ({ red, pink }) => [red, pink],
  ({ red, orange, gold }) => [gold, orange, red],
  ({ blue }, look) => [deep(look, blue, 0.35), blue, light(look, blue, 0.35)],
  ({ gold }, look) => [gold, light(look, gold, 0.35)],
  ({ violet, pink }) => [violet, violet, pink],
  ({ brown, orange }, look) => [deep(look, brown, 0.45), brown, lerpColor(brown, orange, 0.45)],
  ({ blue, violet, pink }) => [blue, violet, pink],
  ({ orange, gold }) => [orange, gold],
  ({ lime, gold, pink }) => [lime, gold, pink],
  ({ pink, cream }) => [pink, lerpColor(pink, cream, 0.6)],
  ({ blue, lime, gold }) => [blue, lime, gold],
];

interface Bubble {
  x: number;
  y: number;
  r: number;
}

/** Many bubbles at once: a thin skin, a see-through middle and a glint */
function drawBubbles(pen: Pen, list: readonly Bubble[], skin: string, glint: string, body = 0.22) {
  const { ctx, pixel } = pen;
  const small = list.filter(({ r }) => r * pixel < 1.6 && r * pixel > 0.42);
  const large = list.filter(({ r }) => r * pixel >= 1.6);
  const circles = (set: readonly Bubble[], more = 0) => (c: Ctx) => {
    for (const { x, y, r } of set) {
      c.moveTo(x + r + more, y);
      c.arc(x, y, r + more, 0, TAU);
    }
  };
  pen.form(withAlpha(glint, pixel < 120 ? 0.6 : 0.85), circles(small.map(({ x, y, r }) => ({ x, y, r: Math.max(r, 0.75 / pixel) }))), 0);
  pen.form(withAlpha(glint, body), circles(large), 0);
  ctx.strokeStyle = skin;
  ctx.lineWidth = Math.max(0.0032, 0.9 / pixel);
  ctx.beginPath();
  circles(large)(ctx);
  ctx.stroke();
  pen.form(glint, circles(large.map(({ x, y, r }) => ({ x: x - r * 0.34, y: y - r * 0.36, r: r * 0.24 }))), 0);
}

function foamHeap(pen: Pen, x: number, y: number, wide: number, high: number, tone: string, random: Rand, part: 'back' | 'front') {
  const { look } = pen;
  const bubbles: Bubble[] = [];
  const n = 34;
  for (let i = 0; i < n; i++) {
    const [a, b, c] = [random(), random(), random()];
    const across = (a - 0.5) * 2;
    const up = part === 'back' ? 0.25 + b * 0.75 : b * 0.42;
    bubbles.push({ x: x + across * wide, y: y - up * high * Math.sqrt(Math.max(0, 1 - across * across * 0.85)), r: 0.014 + c * c * 0.03 });
  }
  bubbles.sort((p, q) => p.y - q.y);
  const edge = deep(look, tone, 0.32);
  pen.form(edge, (c) => {
    for (const b of bubbles) {
      c.moveTo(b.x + b.r + 0.004, b.y);
      c.arc(b.x, b.y, b.r + 0.004, 0, TAU);
    }
  }, 0);
  for (const { x: bx, y: by, r } of bubbles) {
    pen.disc(tone, bx, by, r);
    pen.stroke(deep(look, tone, 0.16), 0.003, (c) => c.arc(bx, by, r * 0.86, 0.1, 1.9));
    pen.disc(look.pale, bx - r * 0.3, by - r * 0.34, r * 0.24);
  }
}

// ── What goes on top. Drawn about the middle of the surface, in units of the glass's height. ─────────

function cherry(pen: Pen, bar: Bar, x: number, y: number, r = 0.036) {
  pen.curve(deep(pen.look, bar.green, 0.25), 0.007, [[x, y - r * 0.7], [x + r * 0.6, y - r * 2], [x + r * 1.7, y - r * 2.7]]);
  pen.ball(bar.red, x, y, r, r * 0.95);
  pen.disc(withAlpha(pen.look.pale, 0.85), x - r * 0.35, y - r * 0.35, r * 0.26, r * 0.18, -0.6);
}

function wheel(pen: Pen, x: number, y: number, r: number, color: string, turn = 0) {
  const { look } = pen;
  pen.at(x, y, r, (p) => {
    p.ball(color, 0, 0, 1);
    p.disc(light(look, color, 0.85), 0, 0, 0.84);
    for (let i = 0; i < 8; i++) p.form(light(look, color, 0.3), (c) => {
      const a = (i * TAU) / 8;
      c.moveTo(...polar(0.13, a + 0.39));
      c.arc(0, 0, 0.75, a + 0.07, a + 0.71);
      c.closePath();
    }, 0);
  }, turn, false, 0.07);
}

function straw(pen: Pen, from: Dot, to: Dot, bend: number, colors: readonly [string, string]) {
  const [main, stripe] = colors;
  const tip: Dot = [to[0] + bend, to[1] - Math.abs(bend) * 0.25];
  const path = bend ? [from, to, tip] : [from, to];
  const trace = (c: Ctx) => {
    for (const point of path) c.lineTo(...point);
  };
  const { ctx, look, pixel } = pen;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  for (const [color, wide] of [[deep(look, main, 0.7), 0.036 + 2.4 / pixel], [main, 0.036]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = wide;
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  ctx.strokeStyle = stripe;
  ctx.lineWidth = 0.036;
  ctx.setLineDash([0.026, 0.03]);
  ctx.beginPath();
  trace(ctx);
  ctx.stroke();
  ctx.setLineDash([]);
}

function parasol(pen: Pen, x: number, y: number, size: number, turn: number, colors: readonly [string, string]) {
  const { look } = pen;
  pen.at(x, y, size, (p) => {
    p.line(near(look, 30, 0.55), 0.05, [0, -0.1], [0, 1.25]);
    const cover = (c: Ctx) => {
      c.moveTo(-1, 0.1);
      c.quadraticCurveTo(-0.6, -0.36, 0, -0.62);
      c.quadraticCurveTo(0.6, -0.36, 1, 0.1);
      for (let i = 3; i >= 0; i--) c.quadraticCurveTo(-0.75 + i * 0.5, -0.02, -1 + i * 0.5, 0.1);
      c.closePath();
    };
    p.form(colors[0], cover);
    p.clip(cover, () => {
      for (const [a, b] of [[-0.5, 0], [0.5, 1]]) p.facet(colors[1], [0, -0.64], [a, 0.2], [b, 0.2]);
      p.stroke(deep(look, colors[0], 0.45), 0.03, (c) => {
        for (const a of [-0.5, 0, 0.5]) {
          c.moveTo(0, -0.62);
          c.lineTo(a, 0.12);
        }
      });
    });
    p.ball(colors[1], 0, -0.66, 0.07);
  }, turn, false, 0.05);
}

function mint(pen: Pen, bar: Bar, x: number, y: number, size: number) {
  for (const [i, turn] of [-1.0, 0.95, -0.35, 0.4].entries()) pen.at(x, y, size, (p) => {
    const leaf = i % 2 ? bar.green : deep(p.look, bar.green, 0.2);
    p.blob(leaf, [[0, 0], [0.24, -0.3], [0.2, -0.66], [0, -0.96], [-0.2, -0.66], [-0.24, -0.3]]);
    p.line(light(p.look, leaf, 0.35), 0.04, [0, -0.1], [0, -0.78]);
  }, turn, false, 0.06);
}

function scoop(pen: Pen, x: number, y: number, r: number, color: string, own: number) {
  const { look } = pen;
  const outline: Dot[] = Array.from({ length: 13 }, (_, i): Dot => polar(r, Math.PI + (i / 12) * Math.PI, x, y));
  for (let i = 0; i < 7; i++) outline.push([x + r * (1.08 - i * 0.36), y + r * (i % 2 ? 0.16 : 0.3)]);
  pen.blob(color, outline);
  pen.arc(light(look, color, 0.55), r * 0.12, x, y, r * 0.72, Math.PI * 1.12, Math.PI * 1.42);
  const fleck = own < 0.5 ? deep(look, color, 0.45) : light(look, color, 0.6);
  for (const [dx, dy] of [[-0.35, -0.2], [0.1, -0.6], [0.45, -0.3], [0.05, -0.15], [-0.1, -0.38], [0.6, -0.02]]) pen.disc(fleck, x + dx * r, y + dy * r, r * 0.06, r * 0.05);
}

/** Whipped cream, swirled to a point */
function creamSwirl(pen: Pen, bar: Bar, y: number, r: number, own: readonly number[]) {
  const { look } = pen;
  for (const [i, wide] of [1, 0.8, 0.58, 0.34].entries()) {
    const top = y - i * r * 0.36;
    pen.blob(bar.cream, [[-wide * r, top], [-wide * r * 0.86, top - r * 0.26], [0, top - r * 0.4], [wide * r * 0.92, top - r * 0.3], [wide * r, top - r * 0.06], [wide * r * 0.4, top + r * 0.12], [-wide * r * 0.5, top + r * 0.14]]);
    pen.curve(deep(look, bar.cream, 0.2), 0.006, [[-wide * r * 0.7, top - r * 0.02], [0, top - r * 0.14], [wide * r * 0.8, top - r * 0.18]]);
  }
  for (let i = 0; i < 9; i++) {
    const a = own[i % own.length] * 9 + i;
    pen.at((((i * 0.37) % 1) - 0.5) * r * 1.4, y - ((i * 0.61) % 1) * r * 1.1, r, (p) => p.line(pick(look.brights, (a * 0.37) % 1), 0.075, [-0.06, 0], [0.06, 0]), a);
  }
}

// ── Tiny people who bathe in the foam ─────────

function bather(pen: Pen, x: number, y: number, size: number, own: readonly number[], pose: 'wave' | 'jump' | 'ring') {
  const { look } = pen;
  const suit = pick(look.brights, own[0]);
  const skin = distinct(suit, [pick(look.skins, own[1]), ...look.skins], 60);
  const cap = distinct(skin, [pick(look.brights, own[2]), look.pale], 80);
  const wear: Wear = { skin, hair: cap, top: suit, low: suit, trim: distinct(suit, [look.pale, look.ink]), shoe: skin, skirt: false, style: 0 };
  const stripes = (p: Pen) => {
    for (const at of [0.08, 0.16, 0.24]) p.line(wear.trim, 0.02, [-0.06, at], [0.06, at]);
  };
  if (pose === 'jump') {
    pen.at(x, y, size, (p) => drawPerson(p, wear, {
      hip: [0, -0.46], neck: [0.02, -0.76], face: 0,
      legs: [[[-0.16, -0.34], [-0.13, -0.12]], [[0.17, -0.36], [0.27, -0.18]]],
      arms: [[[-0.18, -0.88], [-0.26, -1.06]], [[0.2, -0.86], [0.31, -1.02]]],
    }, { torso: stripes }), (own[3] - 0.5) * 0.9, own[4] < 0.5, 0.022);
    return;
  }
  pen.at(x, y, size, (p) => {
    drawPerson(p, wear, {
      hip: [0, -0.5], neck: [0, -0.8], face: 0,
      legs: [[[-0.05, -0.27], [-0.06, -0.03]], [[0.05, -0.27], [0.06, -0.03]]],
      arms: pose === 'wave' ? [[[-0.16, -0.88], [-0.2, -1.06]], [[0.17, -0.72], [0.27, -0.66]]] : [[[-0.17, -0.7], [-0.25, -0.62]], [[0.17, -0.7], [0.25, -0.62]]],
    }, { torso: stripes });
    if (pose === 'ring') {
      const buoy = distinct(suit, [pick(look.brights, own[4]), look.pale], 90);
      p.form(buoy, (c) => {
        c.ellipse(0, -0.56, 0.27, 0.115, 0, 0, TAU);
        c.moveTo(0.13, -0.6);
        c.ellipse(0, -0.6, 0.13, 0.04, 0, 0, TAU, true);
      });
      for (const a of [0.5, 1.57, 2.64]) p.limb(look.pale, [[Math.cos(a) * 0.15, -0.575 + Math.sin(a) * 0.045], [Math.cos(a) * 0.25, -0.565 + Math.sin(a) * 0.1]], [0.026, 0.032], 0);
    }
  }, (own[5] - 0.5) * 0.3, false, 0.022);
}

// ── One drink from the shadow to the drops on the glass ─────────

interface Order {
  kind: number;
  drink: number;
  own: readonly number[];
  random: Rand;
}

function serve(pen: Pen, bar: Bar, { kind, drink, own, random }: Order, bubbles: number, toppings: number) {
  const { ctx, look } = pen;
  const { ink, pale, night } = look;
  const glass = GLASSES[kind];
  const shape = SHAPES[kind];
  const colors = DRINKS[drink % DRINKS.length](bar, look);
  const surface = colors[colors.length - 1];
  const [base, rimY] = [shape[0][0], shape[STEPS][0]];
  const rim = shape[STEPS][1];
  const flat = 0.16;
  const outline = night ? lerpColor(ink, surface, 0.32) : deep(look, surface, 0.72);
  const clear = night ? lerpColor(look.bg, pale, 0.34) : lerpColor(pale, surface, 0.12);
  const line = Math.max(0.012, 1.5 / pen.pixel);
  const [streamA, streamB, streamC, streamD] = [forkRand(random), forkRand(random), forkRand(random), forkRand(random)];

  // Foot, stem and handle
  if (glass.foot) {
    const { foot } = glass;
    const stem = shape[0][1];
    pen.form(clear, (c) => {
      c.moveTo(-foot, -0.012);
      c.bezierCurveTo(-foot * 0.7, -0.05, -stem * 0.7, -0.04, -stem * 0.62, -base * 0.6);
      c.quadraticCurveTo(-stem * 0.6, -base * 0.9, -stem, -base - 0.02);
      c.lineTo(stem, -base - 0.02);
      c.quadraticCurveTo(stem * 0.6, -base * 0.9, stem * 0.62, -base * 0.6);
      c.bezierCurveTo(stem * 0.7, -0.04, foot * 0.7, -0.05, foot, -0.012);
      c.quadraticCurveTo(0, 0.03, -foot, -0.012);
      c.closePath();
    }, line, outline);
    pen.curve(withAlpha(pale, 0.9), 0.009, [[-foot * 0.72, -0.016], [-foot * 0.2, 0.002], [foot * 0.3, 0]]);
    pen.ball(clear, 0, -base * 0.72, stem * 0.9, 0.018, 0, line * 0.7);
  }
  if (glass.handle) for (const [color, wide] of [[outline, 0.07 + line], [clear, 0.07], [pale, 0.014]] as const) pen.stroke(color, wide, (c) => c.ellipse(rim * 0.93, -0.52, 0.15, 0.24, 0, -Math.PI * 0.46, Math.PI * 0.46));

  // The bowl and its back rim
  const wall = bowlPath(shape);
  pen.form(clear, wall, line, outline);
  pen.form(clear, (c) => c.ellipse(0, -rimY, rim, rim * flat, 0, 0, TAU), line * 0.8, outline);

  // Drink
  const level = mix(base, rimY, 0.88);
  const floor = base + (glass.foot ? 0.025 : 0.055);
  const liquid = bowlPath(shape, 0.016, floor, level);
  const wide = widthAt(shape, level) - 0.016;
  const blend = ctx.createLinearGradient(0, -floor, 0, -level);
  colors.forEach((color, i) => blend.addColorStop(i / Math.max(1, colors.length - 1), color));
  pen.form(blend, liquid, 0);
  const strawColors: readonly [string, string] = [pale, distinct(pale, [pick(look.brights, own[0]), ink], 90)];
  const lean = (own[1] - 0.5) * 0.2;
  const hasStraw = own[2] < 0.35 + toppings * 0.4;
  const strawFrom: Dot = [-lean * 0.6, -floor - 0.06];
  const strawTo: Dot = [lean * 1.4 + Math.sign(lean) * rim * 0.42, -rimY - 0.24];
  const ices: { x: number; y: number; size: number; turn: number }[] = [];
  for (let i = 0; i < 4; i++) {
    const [a, b, c, d] = rolls(streamA, 4);
    const y = mix(level - 0.05, mix(floor, level, 0.42), (i + b * 0.6) / 4);
    ices.push({ x: (a - 0.5) * widthAt(shape, y) * 1.1, y: -y, size: 0.05 + c * 0.018, turn: d * 1.4 });
  }
  pen.clip(liquid, () => {
    if (hasStraw) {
      ctx.globalAlpha = 0.6;
      straw(pen, strawFrom, [strawTo[0] * 0.8, strawTo[1]], 0, strawColors);
      ctx.globalAlpha = 1;
    }
    if (own[3] < 0.7) for (const { x, y, size, turn } of ices) pen.at(x, y, size, (p) => {
      p.box(lerpColor(surface, pale, 0.34), -0.9, -0.9, 1.8, 1.8, 0.35, 0.09);
      p.form(lerpColor(surface, pale, 0.54), (c) => c.roundRect(-0.6, -0.62, 1.05, 1.05, 0.25), 0);
      p.line(pale, 0.16, [-0.6, -0.42], [-0.6, 0.1]);
    }, turn);
    if (own[4] < 0.45) for (let i = 0; i < 3; i++) wheel(pen, (own[5 + i] - 0.5) * wide * 1.2, -mix(floor + 0.08, level - 0.06, (i + 0.3) / 2.8), 0.055, i % 2 ? bar.gold : bar.lime, own[6] * 3 + i);
    // Chains of bubbles, each from one point, that swell and spread on their way up
    const list: Bubble[] = [];
    const chains = 22;
    for (let k = 0; k < chains; k++) {
      const [a, b, c, d] = rolls(streamB, 4);
      if (k >= chains * bubbles) continue;
      const start = mix(floor + 0.01, level - 0.18, a * a);
      const side = (b - 0.5) * 2;
      let y = start;
      for (let i = 0; y < level && i < 40; i++) {
        const risen = y - start;
        const r = 0.0034 + risen * (0.008 + c * 0.012);
        const limit = Math.max(0.004, widthAt(shape, y) - 0.02 - r);
        list.push({ x: Math.max(-limit, Math.min(limit, side * widthAt(shape, start) * 0.86 * (1 + risen * 0.25) + Math.sin(y * 24 + d * TAU) * 0.007)), y: -y, r });
        y += 0.017 + r * 2.3;
      }
    }
    // A crowd of bubbles under the surface
    for (let k = 0; k < 40; k++) {
      const [a, b, c] = rolls(streamC, 3);
      if (k < 40 * bubbles) list.push({ x: (a - 0.5) * 2 * wide, y: -level + b * b * 0.11, r: 0.006 + c * c * 0.017 });
    }
    drawBubbles(pen, list, withAlpha(light(look, surface, 0.72), 0.9), pale, 0.14);
    // Shade at the right-hand side
    pen.form(withAlpha(ink, 0.13), (c) => {
      c.moveTo(wide * 0.55, -level - 0.1);
      c.quadraticCurveTo(wide * 0.6, -mix(base, level, 0.4), 0, -base + 0.02);
      c.lineTo(0.5, -base + 0.1);
      c.lineTo(0.5, -level - 0.1);
      c.closePath();
    }, 0);
  });

  // Surface and foam
  pen.disc(light(look, surface, 0.4), 0, -level, wide, wide * flat);
  const foam = lerpColor(pale, surface, night ? 0.22 : 0.14);
  const heap = 0.05 + bubbles * 0.09;
  const party = own[7] < 0.16 + toppings * 0.2;
  const top = Math.floor(own[8] * 5);
  const hasTop = own[9] < 0.25 + toppings * 0.75;
  if (hasStraw) straw(pen, [mix(strawFrom[0], strawTo[0], 0.72), mix(strawFrom[1], strawTo[1], 0.72)], strawTo, own[10] < 0.6 ? Math.sign(strawTo[0] || 1) * 0.1 : 0, strawColors);
  if (hasTop && top === 1) parasol(pen, -Math.sign(strawTo[0] || 1) * rim * 0.72, -rimY - 0.17, 0.15, -Math.sign(strawTo[0] || 1) * 0.38, [pick(look.brights, own[11]), distinct(pick(look.brights, own[11]), [pick(look.brights, own[12]), pale], 80)]);
  foamHeap(pen, 0, -level - 0.01, rim * 0.92, heap + 0.05, foam, streamD, 'back');
  if (party) {
    bather(pen, -rim * 0.5, -rimY + 0.07, 0.28, own.slice(5), 'wave');
    bather(pen, rim * 0.36, -rimY + 0.06, 0.29, own.slice(6), 'ring');
  } else if (hasTop) {
    const y = -rimY - 0.02;
    if (top === 0) {
      scoop(pen, -rim * 0.12, y - 0.035, rim * 0.72, pick([bar.cream, bar.pink, light(look, bar.lime, 0.35), bar.brown], own[11]), own[12]);
      cherry(pen, bar, -rim * 0.05, y - 0.035 - rim * 0.78);
    } else if (top === 2) {
      creamSwirl(pen, bar, y - 0.01, rim * 0.86, own.slice(8));
      cherry(pen, bar, rim * 0.04, y - rim * 1.42);
    } else if (top === 3) {
      mint(pen, bar, rim * 0.1, y + 0.0, 0.17);
      for (const [dx, dy] of [[-0.45, 0.0], [-0.22, -0.035], [-0.3, 0.035]]) pen.ball(own[11] < 0.5 ? bar.red : bar.violet, dx * rim, y + dy, 0.031, 0.031);
    }
  }
  foamHeap(pen, 0, -level - 0.005, rim * 0.93, heap, foam, streamD, 'front');
  if (own[13] < 0.3 + toppings * 0.3) wheel(pen, -Math.sign(strawTo[0] || 1) * rim * 0.9, -rimY - 0.02, 0.085, pick([bar.gold, bar.orange, bar.lime], own[12]), own[11]);
  else if (!party && !(hasTop && top % 2 === 0) && own[13] > 0.94 - toppings * 0.3) bather(pen, Math.sign(strawTo[0] || 1) * rim * (hasTop ? 0.2 : -0.45), -rimY - 0.1, 0.25, own.slice(4), 'jump');

  // The glass in front: rim, facets, glints and drops
  pen.stroke(outline, line * 0.7, (c) => c.ellipse(0, -rimY, rim, rim * flat, 0, 0.02, Math.PI - 0.02));
  pen.stroke(withAlpha(pale, 0.9), 0.007, (c) => c.ellipse(0, -rimY + 0.008, rim - 0.008, rim * flat, 0, 0.1, Math.PI - 0.1));
  pen.clip(wall, () => {
    const height = rimY - base;
    if (glass.ribs === 'flutes') for (let i = -3; i <= 3; i++) {
      const t = i / 3.6;
      pen.stroke(withAlpha(i < 0 ? pale : ink, i < 0 ? 0.42 : 0.16), 0.011, (c) => {
        for (const [y, r] of shape) c.lineTo(Math.sin(t * 1.4) * r, -y);
      });
    } else if (glass.ribs === 'cuts') {
      // Cut diamonds round the lower part
      const rows = 3;
      const size = height * 0.085;
      for (let row = 0; row < rows; row++) for (let i = -4; i <= 4; i++) {
        const y = base + 0.06 + row * size * 1.5;
        const r = widthAt(shape, y);
        const [a, b] = [((i + (row % 2) * 0.5 - 0.36) / 3.2) * 1.4, ((i + (row % 2) * 0.5 + 0.36) / 3.2) * 1.4];
        if (Math.abs(a + b) > 2.9) continue;
        const [x0, x1] = [Math.sin(a) * r, Math.sin(b) * r];
        pen.facet(withAlpha(pale, 0.4), [x0, -y], [(x0 + x1) / 2, -y - size], [(x0 + x1) / 2, -y]);
        pen.facet(withAlpha(ink, 0.16), [x1, -y], [(x0 + x1) / 2, -y + size], [(x0 + x1) / 2, -y]);
        pen.facet(withAlpha(pale, 0.2), [x1, -y], [(x0 + x1) / 2, -y - size], [(x0 + x1) / 2, -y]);
      }
    } else if (glass.ribs === 'rings') for (const t of [0.12, 0.2, 0.28]) {
      const y = base + height * t;
      const r = widthAt(shape, y);
      pen.stroke(withAlpha(pale, 0.55), 0.012, (c) => c.ellipse(0, -y, r, r * flat, 0, 0, Math.PI));
      pen.stroke(withAlpha(ink, 0.16), 0.008, (c) => c.ellipse(0, -y + 0.012, r, r * flat, 0, 0, Math.PI));
    }
    pen.stroke(withAlpha(pale, 0.75), 0.02, (c) => {
      for (const [y, r] of shape) if (y > base + height * 0.42 && y < base + height * 0.86) c.lineTo(-r * 0.76, -y);
    });
    pen.stroke(withAlpha(pale, 0.75), 0.02, (c) => {
      for (const [y, r] of shape) if (y > base + height * 0.28 && y < base + height * 0.35) c.lineTo(-r * 0.76, -y);
    });
    // Drops of water outside
    for (let i = 0; i < 9; i++) {
      const [a, b, c] = rolls(streamC, 3);
      const y = base + height * (0.12 + b * 0.68);
      const x = (a - 0.5) * 1.6 * widthAt(shape, y);
      const r = 0.007 + c * 0.008;
      pen.disc(withAlpha(ink, 0.3), x + 0.002, -y + 0.004, r, r * 1.25);
      pen.disc(lerpColor(surface, pale, 0.55), x, -y, r, r * 1.25);
      pen.disc(pale, x - r * 0.3, -y - r * 0.4, r * 0.34);
    }
  });
}

/** A cork in flight with a trail of spray */
function cork(pen: Pen, bar: Bar, own: readonly number[]) {
  const { look } = pen;
  const wood = near(look, 32, look.night ? 0.72 : 0.62);
  const spray = look.night ? look.pale : lerpColor(look.pale, pick(look.brights, own[0]), 0.45);
  for (let i = 0; i < 9; i++) {
    const t = (i + 1) / 9;
    pen.disc(withAlpha(spray, 1 - t * 0.6), Math.sin(i * 2.4) * 0.5 * t, 0.9 + t * 1.6, 0.13 * (1.2 - t));
  }
  pen.form(wood, (c) => {
    c.moveTo(-0.34, 0.6);
    c.lineTo(-0.36, -0.05);
    c.quadraticCurveTo(-0.62, -0.12, -0.56, -0.45);
    c.quadraticCurveTo(0, -0.85, 0.56, -0.45);
    c.quadraticCurveTo(0.62, -0.12, 0.36, -0.05);
    c.lineTo(0.34, 0.6);
    c.quadraticCurveTo(0, 0.74, -0.34, 0.6);
    c.closePath();
  });
  pen.curve(light(look, wood, 0.5), 0.08, [[-0.36, -0.42], [0, -0.58], [0.3, -0.46]]);
  for (const [x, y] of [[-0.12, 0.1], [0.14, 0.3], [-0.08, 0.44], [0.12, -0.12]]) pen.disc(deep(look, wood, 0.4), x, y, 0.06, 0.04);
  pen.line(pick([bar.red, bar.gold, bar.blue], own[1]), 0.1, [-0.35, 0.02], [0.35, 0.02]);
}

// scheme-mode: semantic — bg tints the wall, hues pick the drinks, the darkest and palest colours draw the glass
export const sodaFountainFizz: PatternGenerator = {
  name: 'soda-fountain-fizz',
  displayName: 'Soda Fountain Fizz',
  description:
    'A bar crowded with tall glasses of fizzy lemonade, melon soda and cola. Bubbles rise in chains and pile up as foam where tiny swimmers bathe, under ice cream, cherries, straws, citrus wheels, paper umbrellas and flying corks.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const glassSize = getParam(options, paramDefs, 'glassSize');
    const bubbles = getParam(options, paramDefs, 'bubbles');
    const toppings = getParam(options, paramDefs, 'toppings');
    const granularity = getParam(options, paramDefs, 'granularity');
    const scene = rolls(forkRand(rand), 5);
    const place = forkPlaces(rand);
    const { width, height } = options;

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights, single } = look;
    const tone = (hue: number, level: number, dark = level + 0.08) => near(look, hue, (night ? dark : level) * (single && !night ? 0.72 : 1));
    const bar: Bar = {
      red: tone(2, 0.44, 0.56),
      pink: tone(350, 0.7),
      orange: tone(24, 0.62),
      gold: tone(48, 0.78, 0.84),
      lime: tone(88, 0.72),
      green: tone(140, 0.48, 0.58),
      blue: tone(205, 0.5, 0.56),
      violet: tone(290, 0.46, 0.54),
      brown: tone(22, 0.3, 0.38),
      cream: lerpColor(pale, near(look, 45, 0.8), 0.12),
    };

    // Glasses shrink more slowly than the control grows and stop at a few pixels.
    const over = getOversampleScale(options);
    const short = Math.min(width, height) / over;
    const unit = Math.max(short / (granularity > 1 ? granularity ** 0.6 : granularity), Math.min(short, 72));
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.004);

    // ── The wall: a field of big and small bubbles
    const hue = brights[Math.floor(scene[0] * brights.length)];
    const wall = single ? lerpColor(bg, night ? pale : ink, night ? 0.1 : 0.14) : night ? lerpColor(bg, hue, 0.2) : lerpColor(pale, light(look, hue, 0.12), 0.42);
    pen.flat(wall, -w, -h, w * 2, h * 2);
    const grid = 0.085;
    const spots: [Bubble[], Bubble[]] = [[], []];
    for (let row = Math.floor(-h / grid) - 1; row <= h / grid + 1; row++) for (let col = Math.floor(-w / grid) - 1; col <= w / grid + 1; col++) {
      const own = rolls(place(1, row, col), 4);
      const big = own[3] < 0.16;
      spots[big ? 0 : 1].push({ x: (col + own[0]) * grid, y: (row + own[1]) * grid, r: big ? 0.028 + own[2] * 0.04 : 0.004 + own[2] * own[2] * 0.016 });
    }
    const pearl = night ? light(look, wall, 0.12) : light(look, wall, 0.42);
    for (const set of spots) pen.form(pearl, (c) => {
      for (const { x, y, r } of set) {
        c.moveTo(x + r, y);
        c.arc(x, y, r, 0, TAU);
      }
    }, 0);
    for (const { x, y, r } of spots[0]) {
      pen.disc(night ? light(look, wall, 0.2) : light(look, wall, 0.75), x - r * 0.3, y - r * 0.32, r * 0.24);
      pen.arc(night ? light(look, wall, 0.2) : light(look, wall, 0.75), 0.004, x, y, r * 0.78, 0.2, 1.4);
    }

    // ── Counters, one below the other, each crowded with glasses
    const tier = 0.68;
    const pitch = 0.262 * glassSize;
    const slide = (scene[1] - 0.5) * tier;
    const wood = lerpColor(near(look, 22, night ? 0.4 : 0.46), look.ink, 0.08);
    const marble = night ? lerpColor(bg, pale, 0.5) : lerpColor(pale, ink, 0.05);
    const menu = Math.floor(scene[2] * DRINKS.length);
    for (let row = Math.floor((-h - slide) / tier); row * tier + slide < h + 0.9 * glassSize; row++) {
      const y = row * tier + slide;
      const shift = place(2, row)();
      const lineUp = (back: boolean) => {
        const size = 0.5 * glassSize * (back ? 0.86 : 1);
        const ground = y - (back ? 0.046 : 0.012);
        const first = Math.floor(-w / pitch - shift) - 1;
        for (let k = first; (k + shift) * pitch < w + pitch; k++) {
          const random = place(back ? 3 : 4, row, k);
          const own = rolls(random, 18);
          if (back && own[14] > 0.62) continue;
          const order: Order = { kind: Math.floor(own[15] * GLASSES.length), drink: (((k * 5 + row * 3 + menu + Math.floor(own[16] * 2) + (back ? 6 : 0)) % DRINKS.length) + DRINKS.length) % DRINKS.length, own, random };
          const tall = size * GLASSES[order.kind].tall;
          const x = (k + shift + (back ? 0.5 : 0) + (own[17] - 0.5) * 0.16) * pitch;
          if (ground - tall * 1.75 > h || ground < -h - 0.05) continue;
          pen.disc(withAlpha(ink, night ? 0.4 : 0.24), x + 0.02, ground + 0.004, tall * 0.26, 0.014);
          pen.at(x, ground, tall, (p) => serve(p, bar, order, bubbles, toppings), 0, own[13] > 0.5 && own[12] < 0.5, 0.01);
        }
      };
      pen.flat(withAlpha(ink, night ? 0.35 : 0.16), -w, y + 0.03, w * 2, 0.05);
      pen.flat(marble, -w, y - 0.062, w * 2, 0.076);
      pen.flat(light(look, marble, 0.5), -w, y - 0.062, w * 2, 0.008);
      for (let k = Math.floor(-w / 0.42) - 1; k * 0.42 < w + 0.42; k++) {
        const own = rolls(place(5, row, k), 6);
        if (own[0] < 0.25 + bubbles * 0.65) pen.at((k + own[1]) * 0.42, y - 0.56 - own[2] * 0.05, 0.036, (p) => cork(p, bar, own.slice(3)), (own[3] - 0.5) * 1.8, false, 0.13);
      }
      lineUp(true);
      lineUp(false);
      // The front of the counter lies before the feet of the glasses
      pen.flat(deep(look, marble, 0.35), -w, y + 0.012, w * 2, 0.011);
      pen.flat(wood, -w, y + 0.022, w * 2, 0.036);
      pen.stroke(light(look, wood, 0.28), 0.004, (c) => {
        for (let k = Math.floor(-w / 0.05); k * 0.05 < w; k++) {
          c.moveTo(k * 0.05, y + 0.03);
          c.lineTo(k * 0.05 + 0.025, y + 0.05);
          c.lineTo(k * 0.05 + 0.05, y + 0.03);
        }
      });
    }
    ctx.restore();
  },
};
