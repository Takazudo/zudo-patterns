import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'clothLength', label: 'Cloth Length', min: 0.7, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'breeze', label: 'Breeze', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'riverLife', label: 'River Life', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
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

// ── Cloth. `s` runs along it in cloth widths, `v` across it from 0 to 1. ─────────

type Warp = (s: number, v: number) => Dot;

interface Dye {
  base: string;
  border: string;
  motif: string;
  accent: string;
  end: string;
}

/** Points on a line at equal steps, `wide` being one step of `s` */
function ribbon(points: readonly Dot[], wide: number) {
  const line = sampleLimb(points, [0], 9);
  const reach = [0];
  for (let i = 1; i < line.length; i++) reach.push(reach[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
  const total = reach[reach.length - 1];
  const place = (s: number) => {
    const target = s * wide;
    let i = 1;
    while (i < line.length - 1 && reach[i] < target) i++;
    const step = reach[i] - reach[i - 1] || 1;
    const t = (target - reach[i - 1]) / step;
    const [ux, uy] = [(line[i][0] - line[i - 1][0]) / step, (line[i][1] - line[i - 1][1]) / step];
    return { x: mix(line[i - 1][0], line[i][0], t), y: mix(line[i - 1][1], line[i][1], t), ux, uy };
  };
  return { long: total / wide, place };
}

/** Prints shapes on a cloth, whatever way it lies */
class Print {
  constructor(
    readonly pen: Pen,
    readonly at: Warp,
    readonly dye: Dye,
    /** Whether small things can be seen */
    readonly fine: boolean,
  ) {}
  ink(color: string, draw: (c: Ctx) => void) {
    this.pen.form(color, draw, 0);
  }
  shape(c: Ctx, points: readonly Dot[], s: number, v: number, size: number, { turn = 0, flip = false, soft = false } = {}) {
    const [cos, sin] = [Math.cos(turn) * size, Math.sin(turn) * size];
    const spots = points.map(([px, y]): Dot => {
      const x = flip ? -px : px;
      return this.at(s + x * cos - y * sin, v + x * sin + y * cos);
    });
    if (!soft) {
      for (const [i, spot] of spots.entries()) c[i ? 'lineTo' : 'moveTo'](...spot);
    } else {
      c.moveTo(...between(spots[spots.length - 1], spots[0], 0.5));
      for (const [i, spot] of spots.entries()) c.quadraticCurveTo(...spot, ...between(spot, spots[(i + 1) % spots.length], 0.5));
    }
    c.closePath();
  }
  /** A strip between two heights */
  band(c: Ctx, from: number, to: number, low: number, high: number) {
    const n = Math.max(1, Math.ceil((to - from) * 5));
    for (let i = 0; i <= n; i++) c[i ? 'lineTo' : 'moveTo'](...this.at(mix(from, to, i / n), low));
    for (let i = n; i >= 0; i--) c.lineTo(...this.at(mix(from, to, i / n), high));
    c.closePath();
  }
  /** Repeats something along the cloth; the first place is the same however long it is */
  row(from: number, to: number, step: number, draw: (s: number, i: number) => void, shift = 0) {
    for (let i = 0, s = from + step * (0.5 + shift); s < to - step * 0.3; i++, s += step) draw(s, i);
  }
}

const blossom = (petals: number, inner = 0.22): Dot[] => Array.from({ length: petals * 2 }, (_, i) => polar(i % 2 ? inner : 0.56, (i * Math.PI) / petals));
const ROUND: readonly Dot[] = Array.from({ length: 8 }, (_, i) => polar(0.54, (i * TAU) / 8));
const LOZENGE: readonly Dot[] = [[0, -0.5], [0.5, 0], [0, 0.5], [-0.5, 0]];
const PAISLEY: readonly Dot[] = [[0.02, 0.54], [0.38, 0.34], [0.42, -0.06], [0.2, -0.4], [-0.12, -0.6], [-0.44, -0.5], [-0.4, -0.3], [-0.16, -0.26], [-0.18, 0], [-0.38, 0.24], [-0.28, 0.48]];
const STEPPED: readonly Dot[] = [[-0.12, -0.5], [0.12, -0.5], [0.12, -0.31], [0.3, -0.31], [0.3, -0.12], [0.5, -0.12], [0.5, 0.12], [0.3, 0.12], [0.3, 0.31], [0.12, 0.31], [0.12, 0.5], [-0.12, 0.5], [-0.12, 0.31], [-0.3, 0.31], [-0.3, 0.12], [-0.5, 0.12], [-0.5, -0.12], [-0.3, -0.12], [-0.3, -0.31], [-0.12, -0.31]];
const PARROT: readonly Dot[] = [[-0.62, 0.36], [-0.2, 0.04], [-0.06, -0.3], [0.14, -0.5], [0.36, -0.44], [0.52, -0.22], [0.34, -0.2], [0.32, 0.04], [0.1, 0.26], [-0.16, 0.24]];
const WING: readonly Dot[] = [[-0.3, 0.2], [0, -0.16], [0.2, -0.12], [0.16, 0.1]];
const ELEPHANT: readonly Dot[] = [[-0.6, 0.12], [-0.52, -0.2], [-0.34, -0.36], [-0.06, -0.38], [0.08, -0.3], [0.18, -0.44], [0.38, -0.44], [0.48, -0.26], [0.5, 0], [0.56, 0.18], [0.72, 0.14], [0.74, 0.26], [0.58, 0.34], [0.44, 0.24], [0.36, 0], [0.26, 0.04], [0.27, 0.46], [0.07, 0.46], [0.05, 0.18], [-0.18, 0.18], [-0.2, 0.46], [-0.4, 0.46], [-0.46, 0.04]];
const EAR: readonly Dot[] = [[0.1, -0.32], [0.28, -0.3], [0.3, -0.12], [0.2, 0.04], [0.08, -0.08]];
const FISH: readonly Dot[] = [[-0.54, -0.22], [-0.26, -0.04], [0, -0.24], [0.3, -0.18], [0.54, 0], [0.3, 0.18], [0, 0.24], [-0.26, 0.04], [-0.54, 0.22], [-0.42, 0]];
const LEAF: readonly Dot[] = [[0, 0.56], [0.24, 0.15], [0.2, -0.2], [0, -0.6], [-0.2, -0.2], [-0.24, 0.15]];
const TOOTH: readonly Dot[] = [[-0.5, 0], [0.5, 0], [0, -1]];
const SPARK: readonly Dot[] = blossom(8, 0.24);
const ROSETTE = blossom(6);
const LOTUS = blossom(8, 0.3);

type Field = (print: Print, from: number, to: number) => void;

/** What is printed between the borders */
const FIELDS: readonly Field[] = [
  // Tie-dyed dots in lozenges
  (p, from, to) => {
    p.ink(p.dye.motif, (c) => p.row(from, to, 0.13, (s, i) => {
      for (let k = 0; k < 5; k++) if ((i + k) % 6 < 4 && (i - k + 60) % 6 < 5) p.shape(c, LOZENGE, s, 0.27 + k * 0.115, 0.075);
    }));
    p.ink(p.dye.accent, (c) => p.row(from, to, 0.78, (s) => p.shape(c, ROUND, s, 0.5, 0.2, { soft: true })));
  },
  // Paisleys
  (p, from, to) => {
    p.ink(p.dye.motif, (c) => p.row(from, to, 0.4, (s, i) => p.shape(c, PAISLEY, s, i % 2 ? 0.63 : 0.37, 0.34, { soft: true, turn: i % 2 ? 0.4 : Math.PI + 0.4 })));
    if (p.fine) p.ink(p.dye.accent, (c) => p.row(from, to, 0.4, (s, i) => p.shape(c, PAISLEY, s, i % 2 ? 0.65 : 0.35, 0.17, { soft: true, turn: i % 2 ? 0.4 : Math.PI + 0.4 })));
  },
  // Checks
  (p, from, to) => {
    p.ink(withAlpha(p.dye.accent, 0.72), (c) => {
      p.band(c, from, to, 0.27, 0.4);
      p.band(c, from, to, 0.6, 0.73);
    });
    p.ink(withAlpha(p.dye.motif, 0.72), (c) => p.row(from, to, 0.36, (s) => p.band(c, s - 0.07, s + 0.07, 0.17, 0.83)));
  },
  // Stepped lozenges
  (p, from, to) => {
    p.ink(p.dye.motif, (c) => p.row(from, to, 0.62, (s) => p.shape(c, STEPPED, s, 0.5, 0.6)));
    p.ink(p.dye.accent, (c) => p.row(from, to, 0.62, (s) => p.shape(c, STEPPED, s, 0.5, 0.36)));
    p.ink(p.dye.base, (c) => p.row(from, to, 0.62, (s) => p.shape(c, STEPPED, s, 0.5, 0.15)));
  },
  // Slanted waves of tie-dye
  (p, from, to) => {
    for (const [color, shift] of [[p.dye.motif, 0], [p.dye.accent, 0.5]] as const) p.ink(color, (c) => p.row(from, to - 0.4, 0.36, (s) => p.shape(c, [[-0.3, -0.33], [0.08, 0], [-0.3, 0.33], [-0.18, 0.33], [0.2, 0], [-0.18, -0.33]], s + 0.2, 0.5, 1), shift));
  },
  // Little flowers
  (p, from, to) => {
    p.ink(p.dye.motif, (c) => p.row(from, to, 0.27, (s, i) => {
      for (const v of i % 2 ? [0.5] : [0.3, 0.7]) p.shape(c, ROSETTE, s, v, 0.23, { soft: true });
    }));
    if (p.fine) p.ink(p.dye.accent, (c) => p.row(from, to, 0.27, (s, i) => {
      for (const v of i % 2 ? [0.5] : [0.3, 0.7]) p.shape(c, ROUND, s, v, 0.075);
    }));
  },
  // Parrots
  (p, from, to) => {
    p.ink(p.dye.motif, (c) => p.row(from, to, 0.6, (s, i) => p.shape(c, PARROT, s, 0.5, 0.52, { soft: true, flip: i % 2 > 0 })));
    p.ink(p.dye.accent, (c) => p.row(from, to, 0.6, (s, i) => p.shape(c, WING, s, 0.5, 0.52, { soft: true, flip: i % 2 > 0 })));
  },
  // Rows of teeth from both borders
  (p, from, to) => {
    p.ink(p.dye.accent, (c) => p.row(from, to, 0.26, (s) => {
      p.shape(c, TOOTH, s, 0.82, 0.25);
      p.shape(c, TOOTH, s, 0.18, 0.25, { turn: Math.PI });
    }));
    p.ink(p.dye.motif, (c) => p.row(from, to, 0.26, (s) => p.shape(c, LOZENGE, s, 0.5, 0.13), 0.5));
  },
  // A climbing vine
  (p, from, to) => {
    const sway = (s: number) => 0.5 + Math.sin(s * 4) * 0.14;
    p.pen.stroke(p.dye.accent, 0.004, (c) => p.row(from - 0.1, to + 0.1, 0.1, (s, i) => c[i ? 'lineTo' : 'moveTo'](...p.at(s, sway(s)))));
    p.ink(p.dye.accent, (c) => p.row(from, to, 0.26, (s, i) => p.shape(c, LEAF, s, sway(s) + (i % 2 ? 0.13 : -0.13), 0.24, { soft: true, turn: i % 2 ? 2.4 : 0.7 })));
    p.ink(p.dye.motif, (c) => p.row(from, to, 0.785, (s) => p.shape(c, ROSETTE, s + 0.1, 0.5, 0.36, { soft: true })));
  },
  // Elephants
  (p, from, to) => {
    p.ink(p.dye.motif, (c) => p.row(from, to, 0.8, (s) => p.shape(c, ELEPHANT, s, 0.49, 0.62)));
    p.ink(p.dye.accent, (c) => p.row(from, to, 0.8, (s) => {
      p.shape(c, [[-0.36, -0.36], [-0.06, -0.38], [-0.04, 0], [-0.34, 0.02]], s, 0.49, 0.62);
      p.shape(c, EAR, s, 0.49, 0.62, { soft: true });
    }));
  },
  // Fish between ripples
  (p, from, to) => {
    p.ink(p.dye.motif, (c) => p.row(from, to, 0.34, (s, i) => p.shape(c, FISH, s, i % 2 ? 0.64 : 0.36, 0.4, { soft: true })));
    p.ink(p.dye.accent, (c) => p.row(from, to, 0.34, (s, i) => p.shape(c, [[-0.5, 0], [0, -0.16], [0.5, 0], [0, -0.05]], s, i % 2 ? 0.33 : 0.72, 0.3)));
  },
  // Big lotus flowers
  (p, from, to) => {
    p.ink(p.dye.motif, (c) => p.row(from, to, 0.66, (s) => p.shape(c, LOTUS, s, 0.5, 0.54, { soft: true })));
    p.ink(p.dye.accent, (c) => p.row(from, to, 0.66, (s, i) => {
      p.shape(c, LOTUS, s, 0.5, 0.28, { soft: true, turn: 0.39 });
      if (p.fine) for (const v of [0.26, 0.74]) p.shape(c, LOZENGE, s + 0.33, v, 0.1, { turn: i });
    }));
  },
  // Blocks of colour with gold threads
  (p, from, to) => {
    p.ink(p.dye.accent, (c) => p.row(from, to, 0.8, (s) => p.band(c, s - 0.2, s + 0.2, 0.17, 0.83)));
    p.ink(p.dye.motif, (c) => {
      p.row(from, to, 0.4, (s) => p.band(c, s - 0.215, s - 0.185, 0.17, 0.83));
      p.row(from, to, 0.4, (s) => p.shape(c, SPARK, s, 0.5, 0.2));
    });
  },
  // A stem with paired leaves
  (p, from, to) => {
    p.ink(p.dye.accent, (c) => p.band(c, from, to, 0.485, 0.515));
    p.ink(p.dye.motif, (c) => p.row(from, to, 0.24, (s) => {
      for (const side of [-1, 1]) p.shape(c, LEAF, s, 0.5 + side * 0.16, 0.32, { soft: true, turn: side < 0 ? -0.75 : -2.4 });
    }));
  },
  // Rings
  (p, from, to) => {
    for (const [color, size] of [[p.dye.motif, 0.42], [p.dye.base, 0.3], [p.dye.accent, 0.2]] as const) p.ink(color, (c) => p.row(from, to, 0.34, (s, i) => p.shape(c, ROUND, s, i % 2 ? 0.63 : 0.37, size, { soft: true })));
  },
  // Stars
  (p, from, to) => {
    p.ink(p.dye.motif, (c) => p.row(from, to, 0.42, (s) => p.shape(c, SPARK, s, 0.5, 0.42)));
    p.ink(p.dye.accent, (c) => p.row(from, to, 0.42, (s) => {
      for (const v of [0.27, 0.73]) p.shape(c, LOZENGE, s, v, 0.15);
    }, 0.5));
  },
];

interface Sheet {
  at: Warp;
  long: number;
  /** -1 in a deep fold, 1 on a sunny ridge */
  shade: (s: number, v: number) => number;
  /** Folds across the cloth, for sheets that hang down */
  across?: boolean;
  /** One corner is turned over and shows the back */
  corner?: boolean;
  wide: number;
}

function weaveCloth(pen: Pen, { at, long, shade, across = false, corner = false, wide }: Sheet, dye: Dye, field: Field, own: number, from = 0, to = long) {
  const { look } = pen;
  const print = new Print(pen, at, dye, pen.pixel * wide > 42);
  const [a, b] = [0.95, 0.78];
  const folded = corner && from === 0;
  const outline = (c: Ctx) => {
    const n = Math.max(3, Math.ceil((to - from) * 6));
    const start = folded ? a : from;
    for (let i = 0; i <= n; i++) c[i ? 'lineTo' : 'moveTo'](...at(mix(start, to, i / n), 0));
    for (const v of [0.33, 0.66]) c.lineTo(...at(to, v));
    for (let i = n; i >= 0; i--) c.lineTo(...at(mix(from, to, i / n), 1));
    if (folded) c.lineTo(...at(0, b));
    else for (const v of [0.66, 0.33]) c.lineTo(...at(from, v));
    c.closePath();
  };
  // Tassels
  if (to === long) pen.stroke(dye.motif, wide * 0.035, (c) => {
    for (let i = 0; i < 9; i++) {
      c.moveTo(...at(to, 0.04 + i * 0.115));
      c.lineTo(...at(to + 0.13, 0.03 + i * 0.118));
    }
  });
  pen.form(dye.base, outline, wide * 0.045);
  const endAt = long - Math.min(1.3, long * 0.36);
  pen.clip(outline, () => {
    print.ink(dye.border, (c) => {
      print.band(c, from, to, 0, 0.145);
      print.band(c, from, to, 0.855, 1);
    });
    if (print.fine) print.ink(dye.motif, (c) => {
      print.band(c, from, to, 0.158, 0.176);
      print.band(c, from, to, 0.824, 0.842);
      print.row(from, to, 0.17, (s) => {
        print.shape(c, own < 0.5 ? TOOTH : LOZENGE, s, own < 0.5 ? 0.115 : 0.073, own < 0.5 ? 0.095 : 0.085);
        print.shape(c, own < 0.5 ? TOOTH : LOZENGE, s, own < 0.5 ? 0.885 : 0.927, own < 0.5 ? 0.095 : 0.085, { turn: own < 0.5 ? Math.PI : 0 });
      });
    });
    field(print, from + 0.06, Math.min(to, endAt));
    if (to === long) {
      // The rich end
      print.ink(dye.end, (c) => print.band(c, endAt, to, 0, 1));
      print.ink(dye.border, (c) => {
        print.band(c, endAt + 0.06, endAt + 0.17, 0, 1);
        print.band(c, to - 0.2, to - 0.04, 0, 1);
      });
      const mid = (endAt + to) / 2;
      const size = Math.min(0.4, (to - endAt) * 0.42);
      const big = own < 0.34 ? PAISLEY : own < 0.67 ? LOTUS : STEPPED;
      print.ink(dye.motif, (c) => {
        print.band(c, endAt, endAt + 0.035, 0, 1);
        print.band(c, to - 0.26, to - 0.225, 0, 1);
        for (const v of [0.2, 0.5, 0.8]) print.shape(c, big, mid, v, size, { soft: own < 0.67, turn: own < 0.34 ? 1.57 : 0 });
        if (print.fine) for (let i = 0; i < 6; i++) print.shape(c, TOOTH, endAt + 0.2, 0.085 + i * 0.166, 0.14, { turn: Math.PI / 2 });
      });
      print.ink(dye.accent, (c) => {
        for (const v of [0.2, 0.5, 0.8]) print.shape(c, big, mid, v, size * 0.5, { soft: own < 0.67, turn: own < 0.34 ? 1.57 : 0 });
      });
    }
    // Folds
    const [ns, nv] = across ? [4, 12] : [Math.max(2, Math.ceil((to - from) * 5)), 1];
    const cells: [string, (value: number) => boolean][] = [
      [withAlpha(look.ink, 0.36), (value) => value < -0.55],
      [withAlpha(look.ink, 0.17), (value) => value < -0.12 && value >= -0.55],
      [withAlpha(look.pale, 0.3), (value) => value > 0.5],
    ];
    for (const [color, inside] of cells) pen.form(color, (c) => {
      for (let i = 0; i < ns; i++) for (let k = 0; k < nv; k++) {
        const [s0, s1, v0, v1] = [mix(from, to, i / ns), mix(from, to, (i + 1) / ns), k / nv, (k + 1) / nv];
        if (!inside(shade((s0 + s1) / 2, (v0 + v1) / 2))) continue;
        for (const [j, [s, v]] of [[s0, v0], [s1, v0], [s1, v1], [s0, v1]].entries()) c[j ? 'lineTo' : 'moveTo'](...at(s, v));
        c.closePath();
      }
    }, 0);
  });
  if (folded) {
    const flap = 2 / (1 / (a * a) + 1 / (b * b));
    const back = light(look, dye.base, 0.5);
    const tip = at(flap / a, flap / b);
    pen.poly(back, [at(a, 0), tip, at(0, b)], wide * 0.045);
    pen.facet(light(look, dye.border, 0.45), tip, between(tip, at(0, b), 1), between(tip, at(0, b), 1), between(at(0, b), at(a, 0), 0.16), between(tip, at(a, 0), 0.14));
  }
}

// ── People in long clothes, one unit tall, feet at y = 0, they look to the right ─────────

interface Folk {
  skin: string;
  hair: string;
  robe: string;
  top: string;
  trim: string;
  /** A sari, or a long shirt over trousers */
  sari: boolean;
  /** 0 to 4: bun, plait, scarf, turban, short hair */
  head: number;
}

interface Doing {
  /** How far the body bends forward */
  lean: number;
  /** Hip height: 0.5 standing, less when crouching */
  hip?: number;
  arms: readonly [readonly [Dot, Dot], readonly [Dot, Dot]];
  wind: number;
}

function drawFolk(pen: Pen, { skin, hair, robe, top, trim, sari, head }: Folk, { lean, hip = 0.5, arms, wind }: Doing) {
  const { look } = pen;
  const waist: Dot = [0, -hip];
  const up = (along: number, aside: number): Dot => [Math.sin(lean) * along + Math.cos(lean) * aside, -hip - Math.cos(lean) * along + Math.sin(lean) * aside];
  const neck = up(0.31, 0);
  const crouch = hip < 0.4;
  const limb = (i: 0 | 1) => {
    const shoulder = up(0.27, i ? 0.02 : -0.02);
    const [elbow, hand] = arms[i];
    pen.limb(skin, [shoulder, elbow, hand], [0.036, 0.03, 0.021]);
    pen.ball(skin, hand[0], hand[1], 0.028, 0.026, 0, pen.rim * 0.7);
    pen.limb(top, [shoulder, between(shoulder, elbow, 0.8)], [0.044, 0.04]);
  };
  // The free end of the sari flies
  if (sari) pen.blob(deep(look, robe, 0.16), [up(0.3, -0.03), up(0.26, -0.12), [up(0.2, 0)[0] - 0.2 - wind * 0.12, -hip - 0.18 - wind * 0.1], [up(0.2, 0)[0] - 0.24 - wind * 0.2, -hip - 0.02 - wind * 0.12], [up(0.1, 0)[0] - 0.14, -hip + 0.04], up(0.02, -0.06)]);
  limb(0);
  for (const x of crouch ? [0.12, 0.2] : [-0.045, 0.06]) pen.ball(skin, x + 0.025, -0.012, 0.05, 0.022);
  if (sari) {
    const back = crouch ? -0.17 : -0.13;
    const front = crouch ? 0.2 : 0.13;
    const skirt = (c: Ctx) => {
      c.moveTo(waist[0] - 0.066, waist[1] - 0.02);
      c.bezierCurveTo(-0.12 - (crouch ? 0.08 : 0), -hip * 0.7, back - 0.01, -hip * 0.3, back - wind * 0.03, -0.03);
      c.quadraticCurveTo(0, 0.012, front, -0.03);
      c.bezierCurveTo(front - 0.01, -hip * 0.4, 0.12 + (crouch ? 0.12 : 0), -hip * 0.8, waist[0] + 0.07, waist[1] - 0.02);
      c.closePath();
    };
    pen.form(robe, skirt);
    pen.clip(skirt, () => {
      pen.stroke(deep(look, robe, 0.3), 0.012, (c) => {
        for (const x of [-0.06, 0, 0.06]) {
          c.moveTo(x * 0.5, waist[1]);
          c.quadraticCurveTo(x, -hip * 0.5, x * 1.5, 0);
        }
      });
      pen.curve(trim, 0.045, [[back - 0.04, -0.05], [0, -0.012], [front + 0.02, -0.05]]);
    });
  } else {
    const pale = light(look, robe, 0.75);
    if (crouch) pen.limb(pale, [[0, -hip + 0.02], [0.2, -hip * 0.9], [0.13, -0.05]], [0.07, 0.06, 0.04]);
    else for (const x of [-0.045, 0.055]) pen.limb(pale, [[x * 0.6, -hip], [x, -0.05]], [0.055, 0.04]);
    const shirt: readonly Dot[] = crouch ? [[-0.075, -hip - 0.02], [-0.16, -hip * 0.4], [0.03, -hip * 0.42], [0.08, -hip - 0.02]] : [[-0.075, -hip - 0.02], [-0.115 - wind * 0.03, -0.25], [0, -0.235], [0.105, -0.25], [0.075, -hip - 0.02]];
    pen.poly(robe, shirt);
    pen.line(trim, 0.022, ...shirt.slice(1, -1));
  }
  pen.limb(skin, [up(0.28, 0), up(0.35, 0.004)], [0.03, 0.028]);
  pen.blob(sari ? top : robe, [up(0.31, -0.035), up(0.28, -0.085), up(0.12, -0.075), up(-0.03, -0.075), up(-0.03, 0.075), up(0.12, 0.072), up(0.28, 0.08), up(0.31, 0.035)]);
  if (sari) {
    pen.poly(robe, [up(0.31, -0.07), up(0.3, 0.012), up(0.04, 0.085), up(-0.04, 0.075), up(-0.03, -0.075), up(0.05, -0.078)]);
    pen.line(trim, 0.02, up(0.3, 0.008), up(0.04, 0.083));
  } else pen.line(trim, 0.016, up(0.29, 0.02), up(0.1, 0.03));
  const crown = up(0.405, 0.012);
  pen.at(crown[0], crown[1], 1.06, (p) => {
    const wear: Wear = { skin, hair, top, low: robe, trim, shoe: skin, skirt: sari, style: head === 0 ? 3 : 0 };
    if (head === 1) p.limb(hair, [[-0.05, 0], [-0.1, 0.12], [-0.09, 0.26]], [0.036, 0.03, 0.014]);
    drawHead(p, wear, 1);
    if (head === 2) p.form(robe, (c) => {
      c.moveTo(0.05, -0.055);
      c.bezierCurveTo(0.0, -0.13, -0.11, -0.1, -0.1, 0.0);
      c.quadraticCurveTo(-0.12, 0.08, -0.07, 0.12);
      c.quadraticCurveTo(-0.03, 0.06, -0.03, -0.02);
      c.quadraticCurveTo(0.0, -0.05, 0.05, -0.055);
      c.closePath();
    });
    if (head === 3) {
      p.blob(top, [[-0.085, -0.01], [-0.1, -0.08], [-0.02, -0.135], [0.07, -0.1], [0.084, -0.03], [0, -0.045]]);
      p.curve(trim, 0.016, [[-0.09, -0.045], [-0.01, -0.09], [0.075, -0.06]]);
    }
  }, lean * 0.5);
  limb(1);
}

// ── Animals, boats and things of the bank ─────────

function goat(pen: Pen, own: readonly number[], bell: string) {
  const { look } = pen;
  const coat = look.single ? lerpColor(look.ink, look.pale, 0.9) : pick([lerpColor(look.ink, look.pale, 0.92), near(look, 25, 0.42), lerpColor(look.ink, look.pale, 0.28)], own[0]);
  const spot = distinct(coat, [near(look, 25, 0.4), look.pale], 60);
  pen.disc(withAlpha(look.ink, 0.25), 0.05, 0.01, 0.55, 0.07);
  for (const [x, t] of [[-0.3, -0.04], [-0.2, 0.05], [0.18, -0.05], [0.28, 0.04]]) pen.limb(coat, [[x, -0.42], [x + t, -0.2], [x + t * 0.6, -0.02]], [0.07, 0.045, 0.036]);
  pen.blob(coat, [[-0.45, -0.6], [-0.1, -0.68], [0.28, -0.68], [0.4, -0.5], [0.26, -0.34], [-0.1, -0.3], [-0.4, -0.36]]);
  pen.disc(spot, -0.16, -0.52, 0.17, 0.12, 0.3);
  pen.limb(coat, [[-0.44, -0.58], [-0.56, -0.68]], [0.05, 0.03]);
  pen.limb(coat, [[0.28, -0.56], [0.42, -0.76]], [0.13, 0.09]);
  pen.curve(deep(look, coat, 0.6), 0.05, [[0.42, -0.9], [0.32, -1.04], [0.18, -1.02]]);
  pen.blob(coat, [[0.34, -0.88], [0.5, -0.94], [0.66, -0.78], [0.76, -0.62], [0.66, -0.56], [0.5, -0.64], [0.36, -0.72]]);
  pen.blob(deep(look, coat, 0.25), [[0.4, -0.84], [0.24, -0.78], [0.2, -0.68], [0.36, -0.74]]);
  pen.disc(look.ink, 0.54, -0.8, 0.03);
  pen.facet(deep(look, coat, 0.35), [0.6, -0.58], [0.7, -0.56], [0.6, -0.44]);
  pen.line(bell, 0.06, [0.24, -0.62], [0.44, -0.62]);
  pen.ball(near(look, 48, 0.76), 0.36, -0.54, 0.05, 0.05, 0, 0.02);
}

function buffalo(pen: Pen, water: string) {
  const { look } = pen;
  const hide = lerpColor(look.ink, look.pale, look.night ? 0.42 : 0.2);
  pen.blob(hide, [[-0.6, 0.06], [-0.46, -0.16], [-0.1, -0.2], [0.24, -0.12], [0.3, 0.06], [-0.1, 0.1]]);
  for (const s of [-1, 1]) pen.curve(lerpColor(look.ink, look.pale, 0.62), 0.07, [[0.52 + s * 0.08, -0.22], [0.52 + s * 0.27, -0.24], [0.52 + s * 0.3, -0.4], [0.52 + s * 0.2, -0.46]]);
  pen.blob(hide, [[0.4, -0.24], [0.64, -0.24], [0.66, -0.08], [0.62, 0.08], [0.42, 0.08], [0.38, -0.08]]);
  pen.ball(light(look, hide, 0.4), 0.52, 0.03, 0.12, 0.07);
  for (const s of [-1, 1]) pen.disc(look.pale, 0.52 + s * 0.07, -0.12, 0.026);
  pen.stroke(light(look, water, 0.6), 0.03, (c) => {
    c.moveTo(-0.76, 0.08);
    c.quadraticCurveTo(-0.1, 0.17, 0.34, 0.09);
    c.moveTo(0.34, 0.13);
    c.quadraticCurveTo(0.54, 0.18, 0.78, 0.1);
  });
  // An egret rides along
  pen.at(-0.2, -0.18, 1, (p) => {
    p.line(near(look, 40, 0.6), 0.025, [0, 0], [0, -0.14]);
    p.blob(look.pale, [[-0.2, -0.16], [0.02, -0.3], [0.12, -0.24], [0.04, -0.12]], 0.025);
    p.curve(look.pale, 0.05, [[0.08, -0.25], [0.15, -0.38], [0.07, -0.46], [0.12, -0.54]]);
    p.poly(near(look, 40, 0.6), [[0.12, -0.57], [0.27, -0.53], [0.12, -0.51]], 0.012);
  });
}

function boat(pen: Pen, colors: readonly [string, string, string], man: (pen: Pen) => void, water: string, load: number) {
  const { look } = pen;
  const [hull, stripe, mat] = colors;
  pen.form(withAlpha(look.ink, 0.22), (c) => c.ellipse(0.02, 0.16, 0.5, 0.07, 0, 0, TAU), 0);
  // Inside, load, roof, front side
  pen.form(deep(look, hull, 0.5), (c) => {
    c.moveTo(-0.56, -0.16);
    c.quadraticCurveTo(0, -0.02, 0.56, -0.16);
    c.quadraticCurveTo(0, 0.2, -0.56, -0.16);
  });
  for (const [i, x] of [-0.36, -0.29, 0.2].entries()) pen.box(pick(look.brights, i * 0.37), x, -0.14 - (i % 2) * 0.03, 0.13, 0.15, 0.03);
  if (load < 0.5) {
    const roof = (c: Ctx) => {
      c.moveTo(-0.2, 0.03);
      c.bezierCurveTo(-0.22, -0.34, 0.14, -0.34, 0.14, 0.03);
      c.closePath();
    };
    pen.form(mat, roof);
    pen.clip(roof, () => pen.stroke(deep(look, mat, 0.32), 0.012, (c) => {
      for (let i = -5; i < 9; i++) {
        c.moveTo(i * 0.06 - 0.2, 0.05);
        c.lineTo(i * 0.06 + 0.05, -0.32);
        c.moveTo(i * 0.06 + 0.05, 0.05);
        c.lineTo(i * 0.06 - 0.2, -0.32);
      }
    }));
  } else {
    // A heap of washing, and a dog on top of it
    for (const [i, [x, y, r]] of ([[-0.14, -0.04, 0.12], [0.08, -0.05, 0.13], [-0.03, -0.15, 0.13]] as const).entries()) {
      const cloth = pick(look.brights, (load * 7 + i * 0.29) % 1);
      pen.blob(cloth, Array.from({ length: 9 }, (_, k): Dot => polar(r * (k % 2 ? 0.9 : 1.08), (k * TAU) / 9 + i, x, y)));
      pen.curve(deep(look, cloth, 0.35), 0.012, [[x - r * 0.6, y - r * 0.1], [x, y - r * 0.4], [x + r * 0.6, y]]);
    }
    if (load > 0.75) {
      const coat = lerpColor(look.ink, look.pale, 0.9);
      pen.blob(coat, [[-0.14, -0.26], [-0.02, -0.33], [0.08, -0.28], [0.06, -0.22], [-0.12, -0.21]]);
      pen.ball(coat, 0.1, -0.35, 0.055, 0.05);
      pen.blob(mat, [[0.06, -0.38], [0.03, -0.34], [0.045, -0.29], [0.08, -0.33]]);
      pen.disc(look.ink, 0.15, -0.345, 0.013);
      pen.disc(look.ink, 0.11, -0.365, 0.009);
    }
  }
  man(pen);
  const side = (c: Ctx) => {
    c.moveTo(-0.58, -0.18);
    c.quadraticCurveTo(0, 0.13, 0.58, -0.18);
    c.bezierCurveTo(0.5, 0.06, 0.3, 0.17, 0, 0.17);
    c.bezierCurveTo(-0.3, 0.17, -0.5, 0.06, -0.58, -0.18);
    c.closePath();
  };
  pen.form(hull, side);
  pen.clip(side, () => {
    pen.stroke(stripe, 0.035, (c) => {
      c.moveTo(-0.58, -0.15);
      c.quadraticCurveTo(0, 0.17, 0.58, -0.15);
    });
    pen.stroke(deep(look, hull, 0.35), 0.01, (c) => {
      c.moveTo(-0.5, -0.05);
      c.quadraticCurveTo(0, 0.24, 0.5, -0.05);
    });
  });
  for (const s of [-1, 1]) {
    pen.ball(look.pale, s * 0.44, -0.055, 0.03, 0.026, 0, 0.008);
    pen.disc(look.ink, s * 0.44 + 0.008, -0.055, 0.013);
  }
  pen.stroke(light(look, water, 0.65), 0.018, (c) => {
    c.moveTo(-0.5, 0.15);
    c.quadraticCurveTo(0, 0.25, 0.5, 0.15);
  });
}

function vat(pen: Pen, clay: string, dye: string, cloth: string) {
  const { look } = pen;
  pen.disc(withAlpha(look.ink, 0.26), 0.12, 0.42, 0.62, 0.16);
  pen.form(clay, (c) => {
    c.moveTo(-0.46, -0.1);
    c.bezierCurveTo(-0.62, 0.2, -0.4, 0.48, 0, 0.48);
    c.bezierCurveTo(0.4, 0.48, 0.62, 0.2, 0.46, -0.1);
    c.closePath();
  });
  pen.arc(light(look, clay, 0.5), 0.05, 0, 0.1, 0.38, 2.4, 3.1);
  pen.ball(light(look, clay, 0.3), 0, -0.12, 0.5, 0.19);
  pen.ball(dye, 0, -0.11, 0.42, 0.14, 0, 0.02);
  pen.stroke(light(look, dye, 0.5), 0.03, (c) => c.ellipse(-0.05, -0.12, 0.26, 0.07, 0, 2.6, 5));
  // Cloth over the rim
  pen.blob(cloth, [[0.1, -0.16], [0.36, -0.2], [0.56, -0.04], [0.52, 0.32], [0.38, 0.28], [0.3, 0.02]]);
  pen.curve(deep(look, cloth, 0.35), 0.025, [[0.28, -0.12], [0.44, 0.02], [0.44, 0.24]]);
}

function stack(pen: Pen, dyes: readonly Dye[]) {
  const { look } = pen;
  pen.disc(withAlpha(look.ink, 0.26), 0.08, 0.02, 0.62, 0.12);
  for (const [i, { base, border }] of dyes.entries()) {
    const y = -i * 0.17;
    const w = 0.5 - i * 0.025;
    pen.box(base, -w + (i % 2) * 0.03, y - 0.17, w * 2, 0.17, 0.07);
    pen.flat(border, -w * 0.5, y - 0.165, 0.1, 0.16);
    pen.flat(border, w * 0.4, y - 0.165, 0.1, 0.16);
    pen.line(deep(look, base, 0.4), 0.018, [-w * 0.94, y - 0.08], [w * 0.94, y - 0.08]);
  }
}

function waterPot(pen: Pen, brass: string) {
  const { look } = pen;
  pen.disc(withAlpha(look.ink, 0.26), 0.08, 0, 0.4, 0.09);
  pen.ball(brass, 0, -0.32, 0.4, 0.33);
  pen.box(brass, -0.16, -0.74, 0.32, 0.14, 0.03);
  pen.ball(light(look, brass, 0.3), 0, -0.76, 0.25, 0.075);
  pen.disc(deep(look, brass, 0.6), 0, -0.76, 0.17, 0.04);
  pen.arc(light(look, brass, 0.65), 0.05, 0, -0.32, 0.26, 3.3, 4.4);
}

type Act = 'spread' | 'sail' | 'dye' | 'long' | 'fold' | 'rack';
/** What happens along the sand, with half its width */
const ACTS: readonly [Act, number][] = [
  ['spread', 0.46], ['sail', 0.42], ['dye', 0.25], ['spread', 0.46], ['rack', 0.33], ['long', 0.48], ['fold', 0.27], ['spread', 0.46], ['sail', 0.42], ['long', 0.48], ['dye', 0.25], ['rack', 0.33], ['spread', 0.46], ['fold', 0.27], ['sail', 0.42],
];

// scheme-mode: semantic — hues pick the dyes, the river and the sand, the darkest and palest colours draw folds and light
export const sariDryingRiver: PatternGenerator = {
  name: 'sari-drying-river',
  displayName: 'Sari Drying River',
  description:
    'Washing day at an Indian river. Long saris with rich borders, paisleys, elephants and parrots dry on the steps and the sand, fly up like sails between two people, are dyed and folded, among boats, goats and running children.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const clothLength = getParam(options, paramDefs, 'clothLength');
    const breeze = getParam(options, paramDefs, 'breeze');
    const riverLife = getParam(options, paramDefs, 'riverLife');
    const granularity = getParam(options, paramDefs, 'granularity');
    const scene = rolls(forkRand(rand), 6);
    const place = forkPlaces(rand);
    const { width, height } = options;

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights, single } = look;
    const warm = lerpColor(nearestHue(brights, 44), nearestHue(brights, 14), 0.25);
    const sand = single ? lerpColor(bg, night ? pale : ink, night ? 0.14 : 0.1) : night ? lerpColor(bg, toned(look, warm, 0.5), 0.42) : lerpColor(pale, toned(look, warm, 0.74), 0.36);
    const water = single ? lerpColor(bg, night ? pale : ink, night ? 0.3 : 0.46) : near(look, 200, night ? 0.4 : 0.56);
    const stone = night ? lerpColor(bg, pale, 0.34) : lerpColor(lerpColor(pale, ink, 0.2), warm, 0.2);
    const wood = toned(look, warm, night ? 0.5 : 0.42);
    const golds = near(look, 48, night ? 0.8 : 0.76);

    const dyeOf = (own: readonly number[]): Dye => {
      const base = own[0] < 0.88 ? pick(brights, own[0] / 0.88) : light(look, pick(brights, own[1]), 0.85);
      const border = distinct(base, [pick(brights, own[1]), golds, ink, pale], 110);
      const motif = distinct(base, [own[2] < 0.6 ? pale : golds, golds, pale, ink], 120);
      return { base, border, motif, accent: distinct(base, [pick(brights, own[3]), golds, border], 90), end: distinct(base, [pick(brights, own[4]), border, ink], 80) };
    };
    const backOf = (dye: Dye): Dye => ({ base: light(look, dye.base, 0.5), border: light(look, dye.border, 0.5), motif: light(look, dye.base, 0.72), accent: light(look, dye.base, 0.3), end: light(look, dye.end, 0.5) });
    const folkOf = (own: readonly number[], sari: boolean): Folk => {
      const skin = pick(look.skins, own[0]);
      const robe = distinct(skin, [pick(brights, own[1]), pick(brights, own[2]), pale], 70);
      const top = distinct(robe, [pick(brights, own[3]), pale, ink], 80);
      return { skin, hair: pick(look.hairs.slice(0, 3), own[4]), robe, top, trim: distinct(robe, [golds, pale, ink], 80), sari, head: sari ? Math.floor(own[5] * 3) : 3 + Math.floor(own[5] * 2) };
    };

    // The bank shrinks more slowly than the control grows and stops at a few pixels.
    const over = getOversampleScale(options);
    const short = Math.min(width, height) / over;
    const unit = Math.max(short / (granularity > 1 ? granularity ** 0.6 : granularity), Math.min(short, 72));
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.0035);

    pen.flat(sand, -w, -h, w * 2, h * 2);
    for (let row = Math.floor(-h / 0.16) - 1; row <= h / 0.16 + 1; row++) for (let col = Math.floor(-w / 0.16) - 1; col <= w / 0.16 + 1; col++) {
      const own = rolls(place(1, row, col), 8);
      const [x, y] = [(col + own[0]) * 0.16, (row + own[1]) * 0.16];
      pen.stroke(own[2] < 0.5 ? deep(look, sand, 0.13) : light(look, sand, night ? 0.13 : 0.5), 0.004, (c) => {
        c.moveTo(x - 0.03, y);
        c.quadraticCurveTo(x, y - 0.012, x + 0.03 + own[3] * 0.03, y + 0.003);
        for (const i of [4, 6]) {
          c.moveTo(x + own[i] * 0.1, y + own[i + 1] * 0.1);
          c.lineTo(x + own[i] * 0.1 + 0.004, y + own[i + 1] * 0.1);
        }
      });
      if (own[6] > 0.86) pen.at(x, y, 0.036, (p) => {
        const grass = near(look, 110, night ? 0.5 : 0.48);
        for (const t of [-0.9, -0.45, 0, 0.45, 0.9]) p.at(0, 0, 1, (q) => q.poly(grass, [[-0.12, 0], [0, -1.05 + Math.abs(t) * 0.3], [0.12, 0]], 0.05), t);
        if (own[7] < 0.5) for (const [dx, dy] of [[-0.5, -0.75], [0.35, -0.95], [0.75, -0.5]]) p.ball(near(look, 38, 0.72), dx, dy, 0.24, 0.22, 0, 0.06);
      });
      else if (own[6] < 0.09) pen.at(x, y, 0.045, (p) => {
        // A pigeon looks for crumbs
        const feather = lerpColor(ink, pale, 0.55);
        p.disc(withAlpha(ink, 0.2), 0, 0.02, 0.6, 0.1);
        p.line(near(look, 10, 0.55), 0.07, [0, -0.2], [0.02, 0]);
        p.blob(feather, [[-0.85, -0.28], [-0.3, -0.52], [0.2, -0.62], [0.44, -0.36], [0.1, -0.12], [-0.3, -0.18]], 0.07);
        p.ball(deep(look, feather, 0.35), 0.44, -0.66, 0.2, 0.19, 0, 0.07);
        p.facet(golds, [0.6, -0.7], [0.84, -0.6], [0.6, -0.56]);
      }, 0, own[7] < 0.5);
    }

    const wide = 0.118;
    const pace = 1.3;
    const middle = scene[0] < 0.55 ? mix(-0.44, -0.14, scene[0] / 0.55) : mix(0.1, 0.4, (scene[0] - 0.55) / 0.45);
    const phase = scene[1] * TAU;
    const walk = Math.floor(scene[2] * ACTS.length);
    const patterns = Math.floor(scene[3] * FIELDS.length);
    const fieldAt = (n: number) => FIELDS[(((n * 5 + patterns) % FIELDS.length) + FIELDS.length) % FIELDS.length];
    const child = (p: Pen, own: readonly number[]) => {
      const skin = pick(look.skins, own[0]);
      const top = distinct(skin, [pick(brights, own[1]), pale], 80);
      const low = distinct(top, [pick(brights, own[2]), pale, ink], 80);
      const step = own[3] < 0.5;
      drawPerson(p, { skin, hair: pick(look.hairs.slice(0, 3), own[4]), top, low, trim: distinct(low, [pale, golds]), shoe: deep(look, low, 0.3), skirt: false, style: [0, 3, 2, 0][Math.floor(own[5] * 4)] }, {
        hip: [0, -0.46], neck: [0.06, -0.75], face: 1,
        legs: step ? [[[-0.14, -0.28], [-0.3, -0.2]], [[0.17, -0.32], [0.14, -0.06]]] : [[[0.1, -0.26], [-0.04, -0.06]], [[-0.02, -0.25], [-0.2, -0.12]]],
        arms: [[[-0.12, -0.66], [-0.2, -0.78]], [[0.2, -0.78], [0.32, -0.92]]],
      });
    };

    for (let reach = Math.floor((-h - middle) / pace) - 1; reach * pace + middle < h + 0.6; reach++) {
      const bend = (x: number) => reach * pace + middle + Math.sin(x * 1.5 + phase) * 0.05 + Math.sin(x * 3.7 + phase * 2) * 0.014;
      const along = (from: number, to: number) => (c: Ctx) => {
        const n = Math.ceil(w * 2 / 0.07);
        for (let i = 0; i <= n; i++) c.lineTo(-w + (i / n) * w * 2, bend(-w + (i / n) * w * 2) + from);
        for (let i = n; i >= 0; i--) c.lineTo(-w + (i / n) * w * 2, bend(-w + (i / n) * w * 2) + to);
        c.closePath();
      };
      const line = (y: number) => (c: Ctx) => {
        for (let x = -w; x < w + 0.07; x += 0.07) c.lineTo(x, bend(x) + y);
      };

      // ── River
      const [top, bottom] = [-0.13, 0.125];
      pen.form(deep(look, sand, 0.2), along(top - 0.022, bottom), 0);
      pen.form(water, along(top, bottom + 0.01), 0);
      pen.form(deep(look, water, 0.16), along(top + 0.07, bottom - 0.055), 0);
      pen.stroke(light(look, water, 0.7), 0.007, line(top + 0.004));
      for (let k = Math.floor(-w / 0.09) - 1; k * 0.09 < w + 0.1; k++) {
        const own = rolls(place(2, reach, k), 8);
        for (const i of [0, 3]) {
          const [x, y] = [(k + own[i]) * 0.09, mix(top + 0.02, bottom - 0.02, own[i + 1])];
          pen.curve(light(look, water, own[i + 2] < 0.5 ? 0.35 : 0.62), 0.0045, [[x - 0.03, bend(x) + y], [x - 0.012, bend(x) + y - 0.006], [x + 0.01, bend(x) + y + 0.003], [x + 0.034, bend(x) + y - 0.002]]);
        }
        if (own[6] < 0.2) {
          const [x, y] = [(k + 0.5) * 0.09, top + 0.03 + own[7] * 0.03];
          for (const [dx, dy, r] of [[0, 0, 0.024], [0.034, 0.008, 0.017]]) pen.at(x + dx, bend(x) + y + dy, r, (p) => p.form(near(look, 130, night ? 0.5 : 0.44), (c) => {
            c.moveTo(0, 0);
            c.ellipse(0, 0, 1, 0.5, 0, 0.4, TAU - 0.1);
            c.closePath();
          }, 0.1));
          if (own[7] < 0.5) pen.at(x, bend(x) + y - 0.012, 0.016, (p) => {
            for (const t of [-0.9, 0.9, -0.4, 0.4, 0]) p.at(0, 0.3, 1, (q) => q.blob(near(look, 345, 0.72), [[0, 0], [0.26, -0.5], [0, -1.1], [-0.26, -0.5]], 0.1), t);
          });
        }
      }

      // ── Steps down to the water
      const step = 0.037;
      for (let i = 0; i < 4; i++) {
        pen.form(deep(look, stone, 0.36), along(bottom + i * step, bottom + i * step + 0.017), 0);
        pen.form(i % 2 ? stone : light(look, stone, night ? 0.08 : 0.25), along(bottom + i * step + 0.014, bottom + (i + 1) * step), 0);
        pen.stroke(deep(look, stone, 0.3), 0.003, (c) => {
          for (let k = Math.floor(-w / 0.13) - 1; k * 0.13 < w; k++) {
            const x = (k + (i % 2) * 0.5) * 0.13;
            c.moveTo(x, bend(x) + bottom + i * step + 0.016);
            c.lineTo(x, bend(x) + bottom + (i + 1) * step);
          }
        });
      }
      pen.form(withAlpha(ink, 0.18), along(bottom + 4 * step, bottom + 4 * step + 0.012), 0);
      pen.stroke(light(look, water, 0.75), 0.006, line(bottom + 0.004));

      // ── On the water
      for (let k = Math.floor(-w / 0.72) - 1; k * 0.72 < w + 0.72; k++) {
        const own = rolls(place(3, reach, k), 16);
        const x = (k + 0.3 + own[0] * 0.4) * 0.72;
        const y = bend(x) + 0.0;
        if (own[1] < riverLife * 0.8) pen.at(x, y - 0.012, 0.4, (p) => boat(p, [pick(brights, own[2]), distinct(pick(brights, own[2]), [pale, golds], 80), toned(look, warm, 0.68)], (q) => q.at(0.32, 0.0, 0.5, (f) => {
          drawFolk(f, folkOf(own.slice(4), false), { lean: 0.12, arms: [[[0.12, -0.66], [0.2, -0.78]], [[0.16, -0.58], [0.23, -0.5]]], wind: breeze });
          f.line(wood, 0.03, [0.12, -1.2], [0.42, 0.46]);
        }), water, own[14]), 0, own[3] < 0.5, 0.012);
        else if (own[1] > 0.86 - riverLife * 0.06) pen.at(x, y + 0.01, 0.2, (p) => buffalo(p, water), 0, own[3] < 0.5, 0.016);
      }

      // ── On the steps: washing, and cloths across the stairs
      for (let k = Math.floor(-w / 0.33) - 1; k * 0.33 < w + 0.33; k++) {
        const own = rolls(place(4, reach, k), 18);
        const x = (k + 0.35 + own[0] * 0.3) * 0.33;
        const y = bend(x) + bottom;
        if (own[1] < 0.46) {
          const way = own[2] < 0.5 ? 1 : -1;
          const { long, place: on } = ribbon([[x - way * 0.13, y + 0.004], [x, y + 0.06], [x + way * 0.15 * clothLength, y + 0.14]], wide * 0.8);
          const sheet: Sheet = {
            wide: wide * 0.8,
            long,
            at: (s, v) => {
              const spot = on(s);
              const [px, py] = [spot.x + (v - 0.5) * way * wide * 0.75, spot.y - (v - 0.5) * wide * 0.32];
              const fall = (((py - bend(px) - bottom) % step) + step) % step;
              return [px, py + (fall < 0.014 ? 0.004 : 0)];
            },
            shade: (s, v) => {
              const spot = on(s);
              const fall = (((spot.y - (v - 0.5) * wide * 0.32 - bend(spot.x) - bottom) % step) + step) % step;
              return fall < 0.016 ? -0.7 : 0.1;
            },
          };
          weaveCloth(pen, sheet, dyeOf(own.slice(3)), fieldAt(k * 3 + reach + 1), own[9]);
        } else if (own[1] < 0.46 + riverLife * 0.4) {
          // Rubs a cloth on the lowest step
          const cloth = pick(brights, own[3]);
          pen.at(x, y + 0.062, 0.21, (p) => {
            p.blob(cloth, [[0.22, -0.2], [0.42, -0.24], [0.66, -0.12], [0.8, 0.02], [0.52, 0.02], [0.24, -0.06]]);
            p.curve(deep(look, cloth, 0.35), 0.014, [[0.34, -0.16], [0.5, -0.12], [0.66, -0.04]]);
            drawFolk(p, folkOf(own.slice(4), own[10] < 0.7), { lean: 0.55, hip: 0.29, arms: [[[0.2, -0.36], [0.36, -0.22]], [[0.24, -0.32], [0.42, -0.2]]], wind: breeze });
            for (const [dx, dy, r] of [[0.5, -0.24, 0.024], [0.6, -0.3, 0.034], [0.66, -0.2, 0.02], [0.44, -0.3, 0.018]]) p.ball(light(look, water, 0.85), dx, dy, r, r, 0, 0.008);
          }, 0, own[2] < 0.5, 0.017);
        } else if (own[1] > 0.93) pen.at(x, y + 0.1, 0.075, (p) => waterPot(p, golds), 0, false, 0.04);
      }

      // ── On the sand, two lanes
      for (const lane of [0, 1]) {
        const roof = bottom + 4 * step + 0.03 + lane * 0.435;
        const start = rolls(place(5, reach, lane), 2);
        interface Turn {
          x: number;
          act: Act;
          k: number;
          own: readonly number[];
          random: Rand;
        }
        const turns: Turn[] = [];
        const add = (k: number, edge: number, way: 1 | -1) => {
          const [act, half] = ACTS[(((k + walk + lane * 7 + reach * 4) % ACTS.length) + ACTS.length) % ACTS.length];
          const random = place(6 + lane, reach, k);
          const x = edge + way * half;
          if (Math.abs(x) - half < w + 0.15) turns.push({ x, act, k, own: rolls(random, 24), random });
          return edge + way * half * 2;
        };
        const seam = (start[0] - 0.5) * 0.8;
        for (let k = 0, x = seam; x < w + 0.15; k++) x = add(k, x, 1);
        for (let k = -1, x = seam; x > -w - 0.15; k--) x = add(k, x, -1);

        for (const { x, act, k, own, random } of turns) {
          const y = bend(x) + roof;
          const seedAt = k * 4 + lane * 2 + reach;
          const dyes = [0, 1, 2, 3].map(() => dyeOf(rolls(random, 5)));
          const more = rolls(random, 24);
          const lively = own[5] < riverLife;
          /** A cloth on the ground, its loose side lifted by the wind */
          const lay = (points: readonly Dot[], side: Dot, i: number, corner: boolean) => {
            const { long, place: on } = ribbon(points, wide);
            const [beat, turn] = [1.15 + own[i + 6] * 0.5, own[i + 10] * TAU];
            const puff = (s: number) => Math.max(0, Math.sin(s * beat + turn)) ** 1.4 * breeze;
            const flat: Warp = (s, v) => {
              const spot = on(s);
              return [spot.x + side[0] * wide * v, spot.y + side[1] * wide * v];
            };
            const at: Warp = (s, v) => {
              const [px, py] = flat(s, v);
              return [px + puff(s) * wide * 0.16 * v + Math.sin(s * 2.7 + turn + v) * wide * 0.035, py - puff(s) * wide * (0.12 + 0.62 * v)];
            };
            pen.form(withAlpha(ink, night ? 0.4 : 0.2), (c) => {
              for (let s = 0; s <= long; s += 0.5) c.lineTo(flat(s, 0)[0] + 0.012, flat(s, 0)[1] + 0.016);
              for (let s = long; s >= 0; s -= 0.5) c.lineTo(flat(s, 1)[0] + 0.02, flat(s, 1)[1] + 0.016);
              c.closePath();
            }, 0);
            weaveCloth(pen, { at, long, wide, corner, shade: (s) => Math.cos(s * beat + turn) * (0.3 + breeze * 0.75) }, dyes[i], fieldAt(seedAt + i), more[i]);
          };

          if (act === 'spread') {
            const way = own[0] < 0.5 ? 1 : -1;
            const slope = 0.62 + own[1] * 0.2;
            const [dx, dy] = [Math.cos(slope) * way, Math.sin(slope)];
            const length = (0.4 / dy) * clothLength;
            const gap = 0.185;
            for (let i = 0; i < 4; i++) {
              const px = x + (i - 1.5) * gap - dx * length * 0.5 + (own[2 + i] - 0.5) * 0.02;
              const py = y + 0.21 - dy * length * 0.5 + (own[(i * 3) % 7 + 2] - 0.5) * 0.05;
              lay([[px, py], [px + dx * length * 0.33 + 0.012, py + dy * length * 0.33], [px + dx * length * 0.67 - 0.012, py + dy * length * 0.67], [px + dx * length, py + dy * length]], [-dy * -way * 1.0, -Math.abs(dx) * 0.9], i, own[14 + i] < 0.45);
            }
            if (lively) {
              const gx = x + way * 0.36;
              if (own[18] < 0.5) pen.at(gx, y + 0.12, 0.13, (p) => goat(p, more.slice(5), pick(brights, more[7])), 0, way > 0, 0.03);
              else pen.at(gx, y + 0.13, 0.16, (p) => child(p, more.slice(5)), 0, way > 0, 0.02);
            }
          } else if (act === 'long') {
            for (let i = 0; i < 2; i++) {
              const length = 0.84 * clothLength;
              const px = x - length / 2 + (i - 0.5) * 0.06;
              const py = y + 0.2 + i * 0.19;
              const slip = (own[i] - 0.5) * 0.08;
              lay([[px, py], [px + length * 0.3, py + slip], [px + length * 0.65, py - slip], [px + length, py + slip * 0.4]], [0.12, -1], i, own[14 + i] < 0.6);
            }
            if (lively) pen.at(x - 0.42 - own[18] * 0.03, y + 0.3, 0.155, (p) => child(p, more.slice(5)), 0, own[19] < 0.5, 0.02);
            if (own[20] < riverLife * 0.6) pen.at(x + 0.46, y + 0.27, 0.13, (p) => goat(p, more.slice(9), pick(brights, more[3])), 0, true, 0.03);
          } else if (act === 'sail') {
            const reachOut = 0.29 * (0.55 + clothLength * 0.45);
            const [left, right]: [Dot, Dot] = [[x - reachOut, y + 0.215], [x + reachOut, y + 0.225 + (own[0] - 0.5) * 0.04]];
            const rise = 0.05 + breeze * 0.27;
            const drift = breeze * 0.09;
            const sail: Dot[] = Array.from({ length: 9 }, (_, i): Dot => {
              const u = i / 8;
              const lift = Math.sin(u * Math.PI) ** 0.8;
              return [mix(left[0], right[0], u) + drift * lift + Math.sin(u * 9 + own[1] * 6) * 0.012 * breeze, mix(left[1], right[1], u) - rise * lift + Math.sin(u * 13 + own[2] * 6) * 0.01];
            });
            const { long, place: on } = ribbon(sail, wide * 1.12);
            const twist = long * (0.68 + own[3] * 0.1);
            const open = (s: number) => Math.max(-1, Math.min(1, (twist - s) * 1.6));
            const at: Warp = (s, v) => {
              const { x: px, y: py, ux, uy } = on(s);
              const off = (v - 0.5) * open(s) * wide * 1.12;
              return [px - uy * off, py + ux * off];
            };
            const flying = own[4] < 0.6;
            const sheet: Sheet = { at, long, wide: wide * 1.12, shade: (s) => Math.sin(s * 2.1 + own[2] * 6) * 0.9 - (Math.abs(s - twist) < 0.4 ? 0.7 : 0) };
            pen.disc(withAlpha(ink, night ? 0.36 : 0.17), x + 0.03, y + 0.36, reachOut * 0.92, 0.024);
            for (const [i, [hx]] of [left, right].entries()) {
              const s = i ? -1 : 1;
              /** The corners of the cloth as the person sees them */
              const grips = [0.1, 0.9].map((v): Dot => {
                const [gx, gy] = at(i ? long : 0, v);
                return [((gx - hx) * s + 0.055) / 0.215, (gy - y - 0.37) / 0.215];
              }).sort((p, q) => p[1] - q[1]);
              pen.disc(withAlpha(ink, 0.24), hx - s * 0.04, y + 0.372, 0.05, 0.01);
              pen.at(hx - s * 0.055, y + 0.37, 0.215, (p) => {
                const reachFor = (hand: Dot): [Dot, Dot] => [[hand[0] * 0.5 + 0.02, mix(-0.74, hand[1], 0.5) + 0.05], hand];
                drawFolk(p, folkOf(more.slice(i * 6 + 1), more[i * 6] < 0.62), { lean: -0.08, arms: [reachFor(grips[0]), reachFor(grips[1])], wind: breeze * (i ? -0.3 : 1) });
              }, 0, i > 0, 0.017);
            }
            if (flying) {
              weaveCloth(pen, sheet, backOf(dyes[0]), fieldAt(seedAt), more[0], twist, long);
              weaveCloth(pen, sheet, dyes[0], fieldAt(seedAt), more[0], 0, twist);
            } else weaveCloth(pen, { ...sheet, at: (s, v) => {
              const { x: px, y: py, ux, uy } = on(s);
              return [px - uy * (v - 0.5) * wide * 1.12, py + ux * (v - 0.5) * wide * 1.12];
            }, shade: (s) => Math.sin(s * 2.1 + own[2] * 6) * 0.95 }, dyes[0], fieldAt(seedAt), more[0]);
            if (lively) pen.at(x + (own[18] - 0.5) * 0.12, y + 0.375, 0.15, (p) => child(p, more.slice(13)), 0, own[19] < 0.5, 0.02);
          } else if (act === 'dye') {
            const pots = [dyes[0].base, dyes[1].base, dyes[2].base];
            for (const [i, [px, py]] of ([[-0.14, 0.17], [0.13, 0.18], [0.02, 0.3]] as const).entries()) {
              if (i === 2) pen.at(x - 0.17, y + 0.36, 0.215, (p) => {
                drawFolk(p, folkOf(more.slice(1), more[0] < 0.5), { lean: 0.3, arms: [[[0.24, -0.6], [0.4, -0.66]], [[0.28, -0.52], [0.46, -0.52]]], wind: breeze });
                p.line(wood, 0.032, [0.3, -0.98], [0.76, -0.22]);
              }, 0, false, 0.017);
              pen.at(x + px, y + py, 0.12, (p) => vat(p, toned(look, warm, 0.5 - i * 0.05), pots[i], light(look, pots[i], 0.2)), 0, false, 0.028);
            }
            pen.at(x + 0.17, y + 0.36, 0.13, (p) => stack(p, dyes.slice(0, 3)), 0, false, 0.028);
          } else if (act === 'fold') {
            const cloth = dyes[0];
            const [left, right]: [Dot, Dot] = [[x - 0.13, y + 0.21], [x + 0.13, y + 0.21]];
            const { long, place: on } = ribbon([left, [x - 0.06, y + 0.262], [x + 0.06, y + 0.266], right], wide);
            for (const i of [0, 1]) {
              const s = i ? -1 : 1;
              pen.disc(withAlpha(ink, 0.24), x - s * 0.17, y + 0.362, 0.05, 0.01);
              pen.at(x - s * 0.18, y + 0.36, 0.215, (p) => drawFolk(p, folkOf(more.slice(i * 6 + 1), more[i * 6] < 0.6), { lean: 0.06, arms: [[[0.12, -0.6], [0.23, -0.82]], [[0.14, -0.54], [0.23, -0.58]]], wind: breeze }), 0, i > 0, 0.017);
            }
            weaveCloth(pen, { wide, long, at: (s, v) => [on(s).x, on(s).y + (v - 0.55) * wide * 0.8], shade: (s) => Math.sin(s * 3.4 + own[1] * 6) }, cloth, fieldAt(seedAt), more[0]);
            pen.at(x + (own[2] - 0.5) * 0.06, y + 0.4, 0.13, (p) => stack(p, dyes), 0, false, 0.028);
          } else {
            // Bamboo rack with cloths hung over it
            const beam = y + 0.09;
            for (const s of [-1, 1]) {
              pen.line(deep(look, wood, 0.2), 0.012, [x + s * 0.27 - 0.045, y + 0.36], [x + s * 0.27 + 0.012, beam - 0.03]);
              pen.line(wood, 0.012, [x + s * 0.27 + 0.045, y + 0.37], [x + s * 0.27 - 0.012, beam - 0.03]);
            }
            pen.line(deep(look, wood, 0.5), 0.018, [x - 0.31, beam], [x + 0.31, beam]);
            pen.line(wood, 0.012, [x - 0.31, beam], [x + 0.31, beam]);
            const size = 0.15;
            for (let i = 0; i < 3; i++) {
              const px = x - 0.25 + i * 0.172;
              const drop = (0.2 + own[2 + i] * 0.05) * clothLength;
              const [waveA, waveB] = [own[6 + i] * TAU, own[9 + i] * TAU];
              const long = drop / size;
              pen.disc(withAlpha(ink, night ? 0.36 : 0.18), px + size / 2 + breeze * 0.08, y + 0.375, 0.07, 0.013);
              weaveCloth(pen, {
                wide: size, long, across: true,
                at: (s, v) => {
                  const t = s / long;
                  return [px + v * size * (1 - t * 0.06) + breeze * 0.11 * t * t + Math.sin(v * 9 + waveA) * 0.004 * t, beam - 0.006 + s * size - breeze * 0.035 * t * t + Math.sin(v * 9 + waveB) * 0.011 * t];
                },
                shade: (s, v) => Math.sin(v * 15 + waveA + s * 0.5) * (0.35 + 0.65 * Math.min(1, s)) - (s < 0.1 ? 0.2 : 0),
              }, dyes[i], fieldAt(seedAt + i), more[i]);
            }
            if (lively) pen.at(x + 0.02 + own[18] * 0.1, y + 0.4, own[19] < 0.5 ? 0.13 : 0.075, (p) => (own[19] < 0.5 ? goat(p, more.slice(5), pick(brights, more[8])) : waterPot(p, golds)), 0, own[20] < 0.5, 0.03);
          }
        }
      }
    }
    ctx.restore();
  },
};
