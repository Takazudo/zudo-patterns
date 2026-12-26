import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, paintBlend, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'printSize', label: 'Print Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'paintAmount', label: 'Paint Amount', min: 0.1, max: 1, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'parade', label: 'Parade', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.75 }),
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

/** A shuffled copy. Give it a stream of its own. */
function shuffled<T>(list: readonly T[], rand: Rand): T[] {
  const result = [...list];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

// ── Prints of hands and fingers ─────────

type Pad = readonly [x: number, y: number, rx: number, ry: number, turn: number];

/** Presses paint on paper. Where two prints meet, their colours mix. */
class Paint {
  constructor(
    readonly pen: Pen,
    readonly paper: string,
    /** 0.1 is nearly dry, 1 is much too much */
    readonly amount: number,
    readonly rand: Rand,
  ) {}
  on(pen: Pen) {
    return new Paint(pen, this.paper, this.amount, this.rand);
  }
  /** One print made of several pads: all of them leave the paper at once */
  press(color: string, pads: readonly Pad[]) {
    const { pen, paper, amount, rand } = this;
    const { ctx, pixel } = pen;
    const shapes = pads.map(([x, y, rx, ry, turn]) => {
      const bumps = rolls(rand, 8);
      return bumps.map((bump, i): Dot => {
        const a = (i / 8) * TAU;
        const grow = 0.95 + bump * 0.1 + amount * 0.04;
        const [px, py] = [Math.cos(a) * rx * grow, Math.sin(a) * ry * grow];
        return [x + px * Math.cos(turn) - py * Math.sin(turn), y + px * Math.sin(turn) + py * Math.cos(turn)];
      });
    });
    const trace = (c: Ctx) => {
      for (const shape of shapes) traceSmooth(c, shape);
    };
    ctx.save();
    ctx.globalCompositeOperation = paintBlend(color, paper);
    ctx.fillStyle = color;
    ctx.beginPath();
    trace(ctx);
    ctx.fill();
    ctx.restore();
    // The paint is squeezed to the edge
    const thick = deep(pen.look, color, 0.34);
    pen.clip(trace, () => pen.stroke(withAlpha(thick, 0.35 + amount * 0.5), 0.012 + amount * 0.022, trace));
    pads.forEach(([x, y, rx, ry, turn]) => {
      const size = Math.min(rx, ry) * pixel;
      if (size < 5) return;
      // Lines of the skin run in loops about a point below the tip
      const rings = size < 11 ? 3 : size < 20 ? 5 : 7;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.beginPath();
      ctx.ellipse(0, 0, rx * 0.93, ry * 0.93, 0, 0, TAU);
      ctx.clip();
      ctx.beginPath();
      for (let k = 0; k < rings; k++) {
        const r = (k + 0.5) / rings;
        const [ex, ey] = [rx * r * 1.05, ry * r * 0.92];
        ctx.moveTo(-ex, ry * 0.3 + ry);
        ctx.lineTo(-ex, ry * 0.25);
        ctx.ellipse(0, ry * 0.25, ex, ey, 0, Math.PI, TAU);
        ctx.lineTo(ex, ry * 0.3 + ry);
      }
      ctx.lineWidth = Math.max((rx / rings) * (0.62 - amount * 0.38), 0.7 / pixel);
      ctx.strokeStyle = withAlpha(paper, 0.72 - amount * 0.32);
      ctx.stroke();
      ctx.restore();
      if (amount > 0.35 && size > 9) pen.disc(withAlpha(light(pen.look, color, 0.75), 0.55), x - rx * 0.42, y - ry * 0.5, rx * 0.13, ry * 0.09, turn - 0.5);
    });
  }
  tip(color: string, x: number, y: number, r: number, turn = 0) {
    this.press(color, [[x, y, r * 0.82, r, turn]]);
  }
  /** A finger drawn over the paper: streaks along the way */
  smear(color: string, points: readonly Dot[], width: number) {
    const { pen, paper, amount } = this;
    const { ctx } = pen;
    ctx.save();
    ctx.globalCompositeOperation = paintBlend(color, paper);
    pen.limb(color, points, [width, width * 1.04, width * 0.96, width].slice(0, Math.max(2, Math.min(4, points.length))).concat(Array(Math.max(0, points.length - 4)).fill(width * 0.95)), 0);
    ctx.restore();
    if (width * pen.pixel < 4) return;
    const thick = deep(pen.look, color, 0.34);
    const side = (off: number): Dot[] => points.map((point, i) => {
      const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(points.length - 1, i + 1)]];
      const heading = Math.atan2(b[1] - a[1], b[0] - a[0]);
      return [point[0] - Math.sin(heading) * width * off, point[1] + Math.cos(heading) * width * off];
    });
    for (const off of [-0.88, 0.88]) pen.curve(withAlpha(thick, 0.35 + amount * 0.4), width * 0.13, side(off));
    for (const off of [-0.45, 0, 0.42]) pen.curve(withAlpha(paper, 0.62 - amount * 0.35), width * 0.1, side(off));
  }
  /** A line with a brush for the few things that a finger cannot do */
  line(color: string, width: number, ...points: Dot[]) {
    this.pen.curve(color, width, points);
  }
}

interface HandShape {
  /** Directions of the four fingers, from the index finger to the little one. 0 is straight up. */
  fingers?: readonly number[];
  /** Direction of the thumb */
  thumb?: number;
  /** Length of each finger, 1 is normal, 0 leaves it out */
  long?: readonly number[];
  thumbLong?: number;
}

/** Pads of a whole hand about the middle of its palm, fingers up, thumb on the left. It is about one unit high. */
function handPads({ fingers = [-0.2, -0.02, 0.15, 0.36], thumb = -1, long = [1, 1, 1, 1], thumbLong = 1 }: HandShape = {}): Pad[] {
  const pads: Pad[] = [[-0.09, 0.03, 0.115, 0.2, -0.12], [0.09, 0.05, 0.125, 0.2, 0.1], [0.01, -0.13, 0.19, 0.085, 0.06]];
  const lengths = [0.4, 0.45, 0.41, 0.32];
  fingers.forEach((turn, i) => {
    if (!long[i]) return;
    const base: Dot = [-0.165 + i * 0.112, -0.19 + Math.abs(i - 1.2) * 0.018];
    const width = 0.058 - (i === 3 ? 0.008 : 0);
    const length = lengths[i] * long[i];
    const along = (r: number): Dot => [base[0] + Math.sin(turn) * r, base[1] - Math.cos(turn) * r];
    for (const [r, half] of [[0.17, 0.155], [0.49, 0.145], [0.83, 0.18]]) pads.push([...along(length * r), width, length * half, turn]);
  });
  if (thumbLong) {
    const along = (r: number): Dot => [-0.13 + Math.sin(thumb) * r, 0.06 - Math.cos(thumb) * r];
    pads.push([...along(0.18 * thumbLong), 0.068, 0.1 * thumbLong, thumb], [...along(0.38 * thumbLong), 0.07, 0.105 * thumbLong, thumb]);
  }
  return pads;
}

// ── The parade ─────────

interface March {
  paint: Paint;
  ink: string;
  pale: string;
  /** Colours for this group, never equal to the paper */
  a: string;
  b: string;
  c: string;
  gold: string;
  red: string;
}

const eyeDot = ({ paint, ink, pale }: March, x: number, y: number, r = 0.026) => {
  paint.pen.disc(pale, x, y, r * 1.7);
  paint.pen.disc(ink, x + r * 0.3, y, r);
};

/** Presses a hand at a place, turned and scaled */
const hand = ({ paint }: March, color: string, x: number, y: number, size: number, turn = 0, mirror = false, shape?: HandShape) =>
  paint.pen.at(x, y, size, (pen) => paint.on(pen).press(color, handPads(shape)), turn, mirror);

const smile = ({ paint, ink }: March, x: number, y: number, r: number) => paint.pen.arc(ink, 0.016, x, y, r, 0.15 * Math.PI, 0.85 * Math.PI);

/** Everybody walks to the right and stands on y = 0. A group is about 1.1 wide and 1 high. */
const MARCHERS: readonly ((march: March) => void)[] = [
  // An elephant is a hand upside down
  (m) => {
    const { paint, a, b, ink, gold } = m;
    hand(m, a, -0.02, -0.56, 1.16, Math.PI, false, { fingers: [-0.28, -0.08, 0.12, 0.34], long: [1.02, 0.86, 0.92, 1.16], thumb: -1.16, thumbLong: 1.4 });
    paint.press(a, [[0.17, -0.76, 0.13, 0.14, 0]]);
    paint.press(b, [[0.06, -0.73, 0.075, 0.12, 0.3]]);
    eyeDot(m, 0.22, -0.8);
    paint.line(ink, 0.022, [-0.26, -0.62], [-0.38, -0.54], [-0.4, -0.42]);
    paint.press(gold, [[-0.1, -0.86, 0.13, 0.05, 0]]);
    for (const x of [-0.18, -0.1, -0.02]) paint.tip(b, x, -0.95, 0.045);
  },
  // Five fingertips are a caterpillar
  (m) => {
    const { paint, a, b, c, ink, red } = m;
    [-0.46, -0.27, -0.08, 0.11].forEach((x, i) => {
      for (const dx of [-0.04, 0.04]) paint.line(ink, 0.02, [x + dx, -0.1], [x + dx * 1.2, 0]);
      paint.tip([a, b, c, a][i], x, -0.19 - (i % 2) * 0.05, 0.135, i * 0.4 - 0.5);
    });
    paint.tip(red, 0.33, -0.32, 0.17);
    for (const side of [-1, 1]) {
      paint.line(ink, 0.018, [0.33 + side * 0.05, -0.46], [0.33 + side * 0.09, -0.6]);
      paint.tip(b, 0.33 + side * 0.1, -0.62, 0.035);
    }
    eyeDot(m, 0.29, -0.36, 0.02);
    eyeDot(m, 0.4, -0.36, 0.02);
    smile(m, 0.35, -0.29, 0.05);
  },
  // A fist is a snail
  (m) => {
    const { paint, a, b, gold, ink, pale } = m;
    paint.smear(gold, [[-0.52, -0.05], [0, -0.07], [0.32, -0.1], [0.46, -0.36]], 0.075);
    paint.tip(gold, 0.47, -0.44, 0.1);
    paint.press(a, [[-0.06, -0.38, 0.3, 0.27, 0]]);
    paint.press(b, [[-0.02, -0.4, 0.17, 0.155, 0]]);
    paint.pen.stroke(withAlpha(pale, 0.9), 0.026, (k) => {
      for (let i = 0; i <= 30; i++) k.lineTo(...polar(0.25 * (1 - i / 34), i * 0.45, -0.05, -0.39));
    });
    for (const x of [0.43, 0.53]) {
      paint.line(ink, 0.018, [x, -0.5], [x + 0.03, -0.66]);
      paint.pen.disc(ink, x + 0.03, -0.67, 0.026);
    }
    smile(m, 0.5, -0.43, 0.05);
  },
  // A big hand and a small one: a duck with its child
  (m) => {
    const { paint, a, red, ink } = m;
    const duck = (x: number, size: number, color: string) => paint.pen.at(x, 0, size, (pen) => {
      const own = { ...m, paint: paint.on(pen) };
      for (const dx of [-0.05, 0.07]) {
        pen.line(red, 0.028, [dx, -0.16], [dx, -0.01]);
        pen.line(red, 0.032, [dx - 0.03, -0.01], [dx + 0.09, -0.01]);
      }
      hand(own, color, 0, -0.36, 0.98, -1.38, false, { thumb: 1.95 - Math.PI, thumbLong: 0, long: [0.72, 0.8, 0.74, 0.7], fingers: [-0.1, 0.06, 0.22, 0.4] });
      own.paint.smear(color, [[0.14, -0.4], [0.24, -0.56], [0.25, -0.7]], 0.07);
      own.paint.tip(color, 0.27, -0.78, 0.125, 0.2);
      own.paint.press(red, [[0.42, -0.76, 0.075, 0.035, 0.1]]);
      eyeDot(own, 0.29, -0.82, 0.022);
    });
    duck(0.1, 0.98, a);
    duck(-0.52, 0.42, a);
    void ink;
  },
  // Two hands make a crab with a drum
  (m) => {
    const { paint, a, b, ink, pale } = m;
    for (const side of [-1, 1]) hand(m, a, side * 0.19, -0.3, 0.72, side * 1.45, side < 0, { fingers: [-0.34, -0.08, 0.2, 0.48], thumbLong: 0 });
    paint.press(a, [[0, -0.32, 0.2, 0.16, 0]]);
    for (const side of [-1, 1]) {
      paint.smear(a, [[side * 0.08, -0.42], [side * 0.1, -0.62]], 0.04);
      paint.tip(a, side * 0.1, -0.68, 0.07);
      eyeDot(m, side * 0.1, -0.69, 0.024);
    }
    smile(m, 0, -0.34, 0.09);
    paint.press(b, [[0.02, -0.08, 0.17, 0.085, 0]]);
    paint.pen.disc(pale, 0.02, -0.12, 0.12, 0.035);
    paint.line(ink, 0.018, [-0.2, -0.26], [-0.04, -0.14]);
    paint.line(ink, 0.018, [0.26, -0.26], [0.09, -0.14]);
  },
  // A peacock opens its fingers
  (m) => {
    const { paint, a, b, c, gold, ink } = m;
    hand(m, a, -0.08, -0.38, 1.24, -0.28, false, { fingers: [-0.72, -0.25, 0.22, 0.7], long: [1.02, 1.02, 1.02, 1.15], thumbLong: 0 });
    for (const t of [-1, -0.53, -0.06, 0.42]) paint.tip(c, ...polar(0.62, t - Math.PI / 2 + 0, -0.12, -0.52), 0.055, t);
    paint.smear(b, [[0.02, -0.26], [0.14, -0.44], [0.16, -0.62]], 0.075);
    paint.tip(b, 0.18, -0.7, 0.1);
    paint.press(gold, [[0.3, -0.69, 0.05, 0.027, 0.15]]);
    eyeDot(m, 0.2, -0.73, 0.02);
    for (const x of [0.12, 0.17, 0.22]) paint.line(ink, 0.012, [0.17, -0.79], [x, -0.89]);
    for (const x of [-0.06, 0.04]) paint.line(gold, 0.024, [x, -0.18], [x, -0.01], [x + 0.07, -0.01]);
  },
  // The neck of the giraffe took a whole arm
  (m) => {
    const { paint, gold, red, ink } = m;
    hand(m, gold, -0.12, -0.44, 0.94, Math.PI, false, { fingers: [-0.34, -0.1, 0.12, 0.38], long: [1.02, 0.9, 0.94, 1.16], thumbLong: 0 });
    paint.smear(gold, [[0.02, -0.5], [0.16, -0.76], [0.26, -1.02]], 0.07);
    paint.press(gold, [[0.33, -1.08, 0.13, 0.075, 0.25]]);
    for (const [x, y] of [[-0.24, -0.5], [-0.1, -0.42], [0, -0.56], [0.12, -0.7], [0.19, -0.86], [-0.16, -0.6]]) paint.tip(red, x, y, 0.04, x * 5);
    for (const x of [0.26, 0.32]) {
      paint.line(ink, 0.018, [x, -1.13], [x - 0.02, -1.23]);
      paint.pen.disc(ink, x - 0.02, -1.24, 0.024);
    }
    eyeDot(m, 0.32, -1.1, 0.018);
    paint.line(ink, 0.018, [-0.3, -0.52], [-0.4, -0.4], [-0.38, -0.3]);
  },
  // A lion in a ring of fingertips
  (m) => {
    const { paint, gold, red, b, ink } = m;
    hand(m, gold, -0.2, -0.34, 0.78, Math.PI, false, { fingers: [-0.34, -0.1, 0.12, 0.38], long: [1, 0.84, 0.9, 1.1], thumbLong: 0 });
    paint.line(ink, 0.022, [-0.36, -0.42], [-0.5, -0.5], [-0.52, -0.64]);
    paint.tip(red, -0.52, -0.68, 0.055);
    for (let i = 0; i < 12; i++) paint.press(i % 2 ? red : b, [[...polar(0.235, (i * TAU) / 12, 0.16, -0.56), 0.055, 0.095, (i * TAU) / 12 + Math.PI / 2]]);
    paint.press(gold, [[0.16, -0.56, 0.185, 0.19, 0]]);
    eyeDot(m, 0.1, -0.61, 0.021);
    eyeDot(m, 0.24, -0.61, 0.021);
    paint.pen.disc(ink, 0.17, -0.54, 0.03, 0.022);
    smile(m, 0.17, -0.53, 0.06);
  },
  // Somebody's sleeve has wiped out the tuba
  (m) => {
    const { paint, a, gold, red, ink } = m;
    paint.press(a, [[-0.24, -0.3, 0.17, 0.24, 0]]);
    for (const x of [-0.32, -0.16]) paint.tip(a, x, -0.05, 0.06, 1.5);
    paint.tip(a, -0.34, -0.8, 0.065);
    paint.tip(a, -0.1, -0.8, 0.065);
    paint.press(a, [[-0.22, -0.66, 0.15, 0.15, 0]]);
    eyeDot(m, -0.24, -0.7, 0.02);
    eyeDot(m, -0.12, -0.7, 0.02);
    paint.tip(red, -0.08, -0.6, 0.04);
    paint.smear(a, [[-0.12, -0.4], [0.04, -0.34]], 0.045);
    paint.smear(gold, [[-0.02, -0.58], [0.1, -0.22], [0.3, -0.24], [0.26, -0.56], [0.24, -0.82]], 0.05);
    paint.press(gold, [[0.25, -0.92, 0.2, 0.08, 0]]);
    // Wiped away to the right
    const { pen, paper } = paint;
    for (let i = 0; i < 9; i++) {
      const y = -0.9 + i * 0.085;
      const start = 0.16 + ((i * 5) % 4) * 0.03;
      pen.curve(withAlpha(paper, 0.82), 0.05, [[start, y], [0.5, y - 0.03], [0.8 + ((i * 7) % 5) * 0.03, y + 0.02]]);
      pen.curve(withAlpha(gold, 0.45), 0.028, [[start + 0.06, y + 0.03], [0.5, y], [0.78 + ((i * 3) % 5) * 0.045, y + 0.04]]);
      pen.curve(withAlpha(gold, 0.3), 0.012, [[start + 0.1, y - 0.02], [0.5, y - 0.04], [0.86 - ((i * 3) % 4) * 0.05, y]]);
    }
    void ink;
  },
  // A hedgehog, all fingers
  (m) => {
    const { paint, a, b, c, ink } = m;
    for (let i = 0; i < 11; i++) {
      const turn = Math.PI * (0.92 + i * 0.085);
      paint.press(i % 2 ? a : b, [[...polar(0.34, turn, -0.08, -0.16), 0.055, 0.15, turn + Math.PI / 2]]);
    }
    paint.press(c, [[-0.06, -0.21, 0.27, 0.17, 0]]);
    paint.press(c, [[0.27, -0.17, 0.12, 0.085, 0.1]]);
    paint.pen.disc(ink, 0.39, -0.17, 0.035);
    eyeDot(m, 0.25, -0.22, 0.021);
    for (const x of [-0.2, -0.04, 0.12]) paint.tip(c, x, -0.03, 0.045, 1.5);
  },
  // Two fingers up: a rabbit
  (m) => {
    const { paint, c, red, a, ink } = m;
    hand(m, c, 0, -0.52, 1, 0, false, { fingers: [-0.2, 0.16, 0, 0], long: [1.05, 1.02, 0, 0], thumbLong: 0 });
    paint.press(c, [[0.02, -0.22, 0.17, 0.2, 0]]);
    for (const side of [-1, 1]) paint.tip(c, 0.02 + side * 0.11, -0.04, 0.07, 1.5);
    eyeDot(m, -0.05, -0.58, 0.022);
    eyeDot(m, 0.09, -0.58, 0.022);
    paint.tip(red, 0.02, -0.5, 0.034);
    smile(m, 0.02, -0.48, 0.06);
    // Cymbals
    for (const side of [-1, 1]) {
      paint.smear(c, [[0.02 + side * 0.14, -0.3], [0.02 + side * 0.28, -0.36]], 0.04);
      paint.press(a, [[0.02 + side * 0.34, -0.4, 0.045, 0.14, side * 0.3]]);
    }
    void ink;
  },
  // A flamingo is a hand on two long strokes
  (m) => {
    const { paint, red, b, ink } = m;
    paint.line(ink, 0.024, [-0.08, -0.46], [-0.1, -0.24], [-0.05, -0.01], [0.04, -0.01]);
    paint.line(ink, 0.024, [0.02, -0.46], [0.16, -0.3], [0.02, -0.24]);
    hand(m, red, -0.08, -0.6, 0.72, -1.3, false, { fingers: [-0.14, 0.04, 0.2, 0.38], long: [0.8, 0.86, 0.8, 0.7], thumbLong: 0 });
    paint.smear(red, [[0.06, -0.6], [0.26, -0.72], [0.14, -0.94], [0.22, -1.08]], 0.05);
    paint.tip(red, 0.27, -1.1, 0.085, 1.4);
    paint.press(b, [[0.38, -1.06, 0.06, 0.032, 0.7]]);
    eyeDot(m, 0.28, -1.12, 0.018);
  },
  // A turtle carries the palm
  (m) => {
    const { paint, a, b, c, ink } = m;
    for (const [x, turn] of [[-0.3, 0.3], [-0.14, 0.1], [0.12, -0.1], [0.28, -0.3]]) paint.press(b, [[x, -0.09, 0.055, 0.1, turn]]);
    paint.press(b, [[0.44, -0.36, 0.12, 0.1, -0.2]]);
    paint.press(a, [[-0.01, -0.33, 0.36, 0.22, 0]]);
    for (const [x, y] of [[-0.18, -0.34], [0, -0.42], [0, -0.26], [0.18, -0.34]]) paint.tip(c, x, y, 0.06, x * 6);
    eyeDot(m, 0.47, -0.39, 0.021);
    smile(m, 0.48, -0.36, 0.05);
    paint.line(ink, 0.018, [-0.1, -0.52], [-0.1, -0.86]);
    paint.press(c, [[0.03, -0.78, 0.13, 0.07, 0.1]]);
  },
  // A dragon made by the whole family
  (m) => {
    const { paint, a, b, c, gold, ink } = m;
    paint.smear(a, [[-0.62, -0.2], [-0.36, -0.42], [-0.08, -0.2], [0.18, -0.4], [0.32, -0.56]], 0.1);
    for (const [x, y, k] of [[-0.44, -0.52, 0], [-0.3, -0.54, 1], [-0.02, -0.36, 2], [0.12, -0.5, 0]]) paint.tip([b, c, gold][k], x, y, 0.065, (x + 0.2) * 1.5);
    for (const [x, y] of [[-0.42, -0.24], [-0.02, -0.1], [0.1, -0.22]]) {
      paint.line(ink, 0.022, [x, y], [x, -0.01]);
      paint.line(ink, 0.022, [x, -0.01], [x + 0.07, -0.01]);
    }
    paint.press(a, [[0.42, -0.66, 0.19, 0.14, -0.1]]);
    hand(m, b, 0.32, -0.76, 0.34, -0.5, false, { thumbLong: 0 });
    eyeDot(m, 0.46, -0.72, 0.026);
    paint.tip(gold, 0.6, -0.68, 0.04);
    smile(m, 0.5, -0.64, 0.08);
  },
];

/** A fingertip with arms and a flag */
function fellow(m: March, kind: number) {
  const { paint, a, b, c, ink, gold } = m;
  paint.tip(a, 0, -0.17, 0.115);
  for (const side of [-1, 1]) paint.line(ink, 0.018, [side * 0.04, -0.07], [side * 0.06, 0]);
  eyeDot(m, -0.02, -0.21, 0.016);
  eyeDot(m, 0.055, -0.21, 0.016);
  smile(m, 0.018, -0.17, 0.035);
  paint.line(ink, 0.018, [0.08, -0.14], [0.17, -0.22]);
  if (kind === 0) {
    paint.line(ink, 0.016, [0.17, -0.08], [0.17, -0.52]);
    paint.press(b, [[0.28, -0.46, 0.11, 0.065, 0.1]]);
  } else if (kind === 1) {
    paint.line(ink, 0.01, [0.17, -0.22], [0.2, -0.46]);
    paint.tip(c, 0.21, -0.57, 0.12);
  } else if (kind === 2) {
    paint.press(gold, [[0.19, -0.26, 0.035, 0.1, 0.9]]);
    paint.tip(gold, 0.28, -0.33, 0.06, 0.9);
  } else {
    paint.press(b, [[0.02, -0.31, 0.1, 0.035, 0]]);
    paint.press(b, [[0.02, -0.37, 0.055, 0.06, 0]]);
  }
}

/** Two thumbs are a butterfly */
function butterfly(m: March, size: number) {
  const { paint, a, b, ink } = m;
  paint.pen.at(0, 0, size, (pen) => {
    const own = paint.on(pen);
    for (const side of [-1, 1]) {
      own.press(a, [[side * 0.42, -0.24, 0.3, 0.46, side * 0.75]]);
      own.press(b, [[side * 0.32, 0.3, 0.2, 0.3, side * 2.2]]);
    }
    pen.line(ink, 0.13, [0, -0.3], [0, 0.42]);
    for (const side of [-1, 1]) pen.curve(ink, 0.05, [[0, -0.32], [side * 0.1, -0.6], [side * 0.28, -0.7]]);
  });
}

// scheme-mode: semantic
export const fingerPaintParade: PatternGenerator = {
  name: 'finger-paint-parade',
  displayName: 'Finger Paint Parade',
  description: 'A parade painted with hands: a palm upside down is an elephant, two thumbs a butterfly, five fingertips a caterpillar, a fist a snail, a big and a small hand a duck with its child, and a sleeve has wiped out the tuba.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const printSize = getParam(options, paramDefs, 'printSize');
    const amount = getParam(options, paramDefs, 'paintAmount');
    const parade = getParam(options, paramDefs, 'parade');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 62);
    const place = forkPlaces(rand);
    const [slideX, slideY, wave, firstColour] = rolls(place(0), 4);
    const deck = shuffled(MARCHERS, place(1));
    const paper = bg;
    const line = night ? pale : ink;
    // Paints that show on the paper and are still different from each other
    const colours = (single ? [0.75, 0.5, 0.62].map((t) => lerpColor(bg, look.brights[0] === bg ? line : fgColors[0], t)) : look.brights).map((color) => distinct(paper, [color, line], 70));
    const hued = (hue: number, step: number) => (single ? colours[step % colours.length] : distinct(paper, [nearestHue(look.brights, hue), line], 70));

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.42, 1.42];
    const bend = (x: number, row: number) => Math.sin(x * 0.85 + wave * TAU + row * 1.9) * 0.13;

    for (let row = Math.floor((-halfY - 0.6) / down) - 1; row * down < halfY + 1.8; row++) {
      const base = (row + 0.5 + (slideY - 0.5) * 0.4) * down + 0.4;
      if (base < -halfY - 0.5 || base - 1.5 > halfY) continue;
      const shift = (slideX + wrap(row, 2) * 0.5) * across;
      // The street: four fingers drawn along together
      const street = colours[wrap(row * 2 + Math.floor(firstColour * 8), colours.length)];
      const first = Math.floor(-halfX / 0.2) - 2;
      const steps = Array.from({ length: Math.ceil(halfX / 0.1) + 5 }, (_, i) => (first + i) * 0.2);
      for (let k = 0; k < 4; k++) {
        const points = steps.map((x): Dot => [x, base + 0.05 + k * 0.052 + bend(x, row)]);
        pen.curve(lerpColor(paper, street, 0.36), 0.044, points);
        if (unit > 90) pen.curve(lerpColor(paper, street, 0.62), 0.007, points.map(([x, y]): Dot => [x, y - 0.016]));
      }
      const from = Math.floor((-halfX - shift) / across) - 1;
      for (let col = from; col * across + shift < halfX + 1.2; col++) {
        const own = place(2, row, col);
        const [sizeRoll, lift, there, kind, there2, fly, flyHue] = rolls(own, 7);
        const serial = col + row * 5;
        const tone = (k: number) => colours[wrap(serial * 2 + k + Math.floor(firstColour * 8), colours.length)];
        const march = (p: Pen, turn = 0): March => ({
          paint: new Paint(p, paper, amount, place(3, row, col, turn)),
          ink: line,
          pale: night ? ink : pale,
          a: tone(turn), b: tone(turn + 1), c: tone(turn + 2),
          gold: hued(46, 0),
          red: hued(6, 1),
        });
        const spot = (x: number, size: number, draw: (p: Pen) => void) => {
          if (Math.abs(x) > halfX + size) return;
          const slope = Math.atan((bend(x + 0.05, row) - bend(x - 0.05, row)) / 0.1);
          pen.at(x, base + bend(x, row) + 0.02, size, draw, slope * 0.8);
        };
        const x = col * across + shift;
        spot(x, printSize * (0.98 + sizeRoll * 0.16), (p) => deck[wrap(serial, deck.length)](march(p)));
        if (there < parade) spot(x + across * 0.52, printSize * (0.8 + lift * 0.25), (p) => fellow(march(p, 1), Math.floor(kind * 4)));
        // In the air: butterflies, dabs of paint and a hand that says hello
        const [ax, ay] = [x + across * (0.35 + fly * 0.35), base - 1.02 - lift * 0.14 + bend(x + across * 0.5, row)];
        if (there2 < parade * 0.75) pen.at(ax, ay, 1, (p) => butterfly({ ...march(p, 3) }, 0.14 + flyHue * 0.05), (fly - 0.5) * 1.2);
        for (let k = 0; k < 5; k++) {
          const [dx, dy, r, c, show] = rolls(place(4, row, col, k), 5);
          if (show < parade * 0.85) new Paint(pen, paper, amount, place(5, row, col, k)).tip(colours[Math.floor(c * colours.length)], x + (dx - 0.1) * across, base - 0.95 - dy * 0.3 + bend(x, row), 0.018 + r * 0.02, r * 6);
        }
        // Too much paint runs and drips
        if (amount > 0.6 && kind < (amount - 0.5) * 1.6) {
          const color = tone(2);
          const [bx, by] = [x + across * 0.3, base - 0.62];
          pen.limb(color, [[bx, by], [bx, by + 0.08 + lift * 0.1]], [0.034, 0.02]);
          for (const [dx, dy, r] of [[-0.05, -0.05, 0.03], [0.06, -0.02, 0.02], [0.02, 0.03, 0.04]]) pen.disc(color, bx + dx, by + dy, r);
        }
      }
    }
    ctx.restore();
  },
};
