import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bellowsSize', label: 'Bellows Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stretch', label: 'Stretch', min: 0.6, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'players', label: 'Players', min: 0.5, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Squeezeboxes ─────────

/** A bent line through four control points, with places and headings along it */
interface Bend {
  points: readonly [Dot, Dot, Dot, Dot];
  length: number;
}
const bend = (...points: [Dot, Dot, Dot, Dot]): Bend => {
  let length = 0;
  for (let i = 1; i <= 12; i++) {
    const [a, b] = [spot(points, (i - 1) / 12), spot(points, i / 12)];
    length += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return { points, length };
};
function spot(points: Bend['points'], t: number): { x: number; y: number; turn: number } {
  const u = 1 - t;
  const at = (k: 0 | 1) => u * u * u * points[0][k] + 3 * u * u * t * points[1][k] + 3 * u * t * t * points[2][k] + t * t * t * points[3][k];
  const slope = (k: 0 | 1) => u * u * (points[1][k] - points[0][k]) + 2 * u * t * (points[2][k] - points[1][k]) + t * t * (points[3][k] - points[2][k]);
  return { x: at(0), y: at(1), turn: Math.atan2(slope(1), slope(0)) };
}

interface Box {
  /** Which instrument, 0 to 6 */
  design: number;
  shell: string;
  fold: string;
  trim: string;
  metal: string;
}

/** Half thickness of the bellows of each design, and how long its two ends are */
const SIZES: readonly (readonly [number, number, number])[] = [
  [0.19, 0.1, 0.13],
  [0.16, 0.09, 0.11],
  [0.13, 0.05, 0.05],
  [0.145, 0.075, 0.075],
  [0.19, 0.1, 0.12],
  [0.155, 0.075, 0.09],
  [0.14, 0.055, 0.055],
];

/** Every pleat has a lit side and a dark side; the outer curve opens, the inner one closes. */
function drawBellows(pen: Pen, line: Bend, half: number, { design, fold, trim, metal }: Box) {
  const { ctx, look, pixel } = pen;
  const pleats = Math.max(4, Math.min(34, Math.round(line.length / Math.max(0.047, 7 / pixel))));
  const edge = (i: number) => {
    const t = i / (pleats * 2);
    const { x, y, turn } = spot(line.points, t);
    const [before, after] = [spot(line.points, Math.max(0, t - 0.02)), spot(line.points, Math.min(1, t + 0.02))];
    const swing = Math.atan2(Math.sin(after.turn - before.turn), Math.cos(after.turn - before.turn));
    // The inner curve never folds back over itself
    const room = (0.86 * Math.hypot(after.x - before.x, after.y - before.y)) / Math.max(0.001, Math.abs(swing));
    const h = i % 2 ? half : half * 0.87;
    const [up, low] = [swing < 0 ? h : Math.min(h, room), swing > 0 ? h : Math.min(h, room)];
    return [[x + Math.sin(turn) * low, y - Math.cos(turn) * low], [x - Math.sin(turn) * up, y + Math.cos(turn) * up]] as const;
  };
  const rows = Array.from({ length: pleats * 2 + 1 }, (_, i) => edge(i));
  pen.form(deep(look, fold, 0.5), (c) => {
    for (const [a] of rows) c.lineTo(...a);
    for (const [, b] of [...rows].reverse()) c.lineTo(...b);
    c.closePath();
  });
  const side = (first: number, color: string) => {
    ctx.fillStyle = pen.flatColor ?? color;
    ctx.beginPath();
    for (let i = first; i < pleats * 2; i += 2) {
      const [[a, b], [c, d]] = [rows[i], rows[i + 1]];
      ctx.moveTo(...a);
      ctx.lineTo(...c);
      ctx.lineTo(...d);
      ctx.lineTo(...b);
      ctx.closePath();
    }
    ctx.fill();
  };
  side(0, light(look, fold, 0.14));
  side(1, deep(look, fold, 0.36));
  // Paper pattern along the middle
  if (pixel > 95) {
    ctx.fillStyle = trim;
    ctx.beginPath();
    for (let i = 0; i < pleats * 2; i += 2) for (const v of design % 3 === 0 ? [0.5] : design % 3 === 1 ? [0.3, 0.7] : [0.22, 0.5, 0.78]) {
      const [[a, b], [c, d]] = [rows[i], rows[i + 1]];
      const [p, q] = [between(a, b, v), between(c, d, v)];
      const m = between(p, q, 0.5);
      const [r1, r2] = [between(between(a, c, 0.5), between(b, d, 0.5), v - 0.055), between(between(a, c, 0.5), between(b, d, 0.5), v + 0.055)];
      ctx.moveTo(...between(m, p, 0.7));
      ctx.lineTo(...r1);
      ctx.lineTo(...between(m, q, 0.7));
      ctx.lineTo(...r2);
      ctx.closePath();
    }
    ctx.fill();
  }
  // Ridges, and metal corners at both of their ends
  ctx.strokeStyle = pen.flatColor ?? trim;
  ctx.lineWidth = Math.max(0.006, 0.7 / pixel);
  ctx.beginPath();
  for (let i = 1; i < pleats * 2; i += 2) {
    ctx.moveTo(...rows[i][0]);
    ctx.lineTo(...rows[i][1]);
  }
  ctx.stroke();
  ctx.fillStyle = pen.flatColor ?? metal;
  ctx.beginPath();
  for (let i = 1; i < pleats * 2; i += 2) for (const k of [0, 1] as const) {
    const [top, other] = [rows[i][k], rows[i][1 - k]];
    for (const next of [rows[i - 1][k], rows[i + 1][k]]) {
      ctx.moveTo(...top);
      ctx.lineTo(...between(top, next, 0.75));
      ctx.lineTo(...between(top, other, 0.11));
      ctx.closePath();
    }
  }
  ctx.fill();
  if (design === 3) for (const t of [1 / 3, 2 / 3]) {
    const { x, y, turn } = spot(line.points, t);
    pen.at(x, y, 1, (frame) => frame.box(metal, -0.013, -half * 1.03, 0.026, half * 2.06, 0.006), turn);
  }
}

/** The bass end: it grows to the left of (0, 0). `long` is its depth, `h` its half height. */
function drawBass(pen: Pen, h: number, long: number, { design, shell, trim, metal }: Box) {
  const { look } = pen;
  if (design === 2 || design === 6) return drawRound(pen, h, long, design, shell, trim, metal);
  pen.box(shell, -long, -h, long + 0.012, h * 2, design === 4 ? 0.05 : 0.018);
  pen.flat(metal, -0.012, -h * 0.98, 0.014, h * 1.96);
  const rows = design === 4 || design === 0 ? 7 : 4;
  for (let i = 0; i < rows; i++) for (let k = 0; k < (design === 3 ? 3 : 2); k++) {
    pen.ball(look.pale, -long * (0.4 + k * 0.23), mix(-h * 0.72, h * 0.72, i / (rows - 1)) + k * 0.007, 0.0105, undefined, 0, 0.006);
  }
  pen.line(deep(look, trim, 0.45), 0.034, [-long * 1.02, -h * 0.8], [-long * 1.32, 0], [-long * 1.02, h * 0.8]);
  pen.line(trim, 0.022, [-long * 1.02, -h * 0.8], [-long * 1.32, 0], [-long * 1.02, h * 0.8]);
}

/** Six-sided or round ends with pierced plates, for concertinas */
function drawRound(pen: Pen, h: number, long: number, design: number, shell: string, trim: string, metal: string) {
  const { look } = pen;
  const squash = 0.52;
  const plate = (r: number) => (c: Ctx) => {
    if (design === 6) c.ellipse(-long, 0, r * squash, r, 0, 0, TAU);
    else {
      for (let i = 0; i < 6; i++) c.lineTo(-long + Math.cos((i / 6) * TAU + TAU / 12) * r * squash * 1.1, Math.sin((i / 6) * TAU + TAU / 12) * r * 1.08);
      c.closePath();
    }
  };
  pen.box(deep(look, shell, 0.25), -long, -h * 0.98, long + 0.01, h * 1.96, 0.01);
  pen.flat(metal, -0.012, -h, 0.014, h * 2);
  pen.form(shell, plate(h));
  pen.form(trim, plate(h * 0.8), 0.006);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU;
    pen.disc(deep(look, shell, 0.45), -long + Math.cos(a) * h * squash * 0.52, Math.sin(a) * h * 0.52, h * 0.09, h * 0.15, -a * 0.2);
  }
  for (const [x, y] of [[-0.2, -0.16], [0.2, -0.16], [0, 0.02], [-0.2, 0.22], [0.2, 0.22]]) pen.ball(look.pale, -long + x * h * squash * 1.2, y * h, h * 0.055, h * 0.075, 0, 0.005);
}

/** The melody end: it grows to the right of (0, 0). */
function drawTreble(pen: Pen, h: number, long: number, box: Box) {
  const { design, shell, trim, metal } = box;
  const { look, pixel } = pen;
  if (design === 2 || design === 6) return pen.at(0, 0, 1, (end) => drawRound(end, h, long, design, shell, trim, metal), 0, true);
  pen.box(shell, -0.012, -h * 1.04, long + 0.012, h * 2.08, design === 4 ? [0.02, 0.07, 0.07, 0.02] : [0.01, 0.03, 0.03, 0.01]);
  pen.flat(metal, -0.002, -h * 0.98, 0.014, h * 1.96);
  // Sound holes under a pierced plate
  const holes = 5;
  pen.box(trim, long * 0.22, -h * 0.84, long * 0.42, h * 1.68, 0.02, 0.007);
  for (let i = 0; i < holes; i++) {
    const y = mix(-h * 0.66, h * 0.66, i / (holes - 1));
    if (design === 1 || design === 5) pen.disc(deep(look, shell, 0.45), long * 0.43, y, long * 0.12, h * 0.09);
    else pen.facet(deep(look, shell, 0.45), [long * 0.29, y], [long * 0.43, y - h * 0.12], [long * 0.57, y], [long * 0.43, y + h * 0.12]);
  }
  if (design === 0) {
    // Piano keys
    const [x, w, n] = [long * 0.86, 0.105, 12];
    pen.box(look.pale, x, -h * 1.12, w, h * 2.24, 0.012);
    for (let i = 1; i < n; i++) {
      const y = mix(-h * 1.12, h * 1.12, i / n);
      if (pixel > 90) pen.line(deep(look, look.pale, 0.55), 0.004, [x, y], [x + w, y]);
      if (i % 7 !== 3 && i % 7 !== 0) pen.flat(look.ink, x, y - h * 0.055, w * 0.6, h * 0.11, [0, 0.005, 0.005, 0]);
    }
  } else if (design === 3) {
    for (let i = 0; i < 6; i++) for (let k = 0; k < 3; k++) pen.ball(look.pale, long * (0.74 + k * 0.17), mix(-h * 0.74, h * 0.74, i / 5) + k * 0.008, 0.011, undefined, 0, 0.006);
  } else {
    // A fingerboard with round buttons
    const rows = design === 4 ? 3 : design === 1 ? 2 : 1;
    const [x, w] = [long * 0.94, 0.03 + rows * 0.026];
    pen.box(deep(look, shell, 0.4), x, -h * 0.9, w, h * 1.8, 0.02);
    const n = design === 4 ? 8 : 6;
    for (let k = 0; k < rows; k++) for (let i = 0; i < n; i++) pen.ball(k === 1 ? trim : look.pale, x + 0.027 + k * 0.026, mix(-h * 0.74, h * 0.74, (i + (k % 2) * 0.5) / (n - 0.5)), 0.0125, undefined, 0, 0.005);
    if (design === 5) for (let i = 0; i < 3; i++) {
      pen.line(metal, 0.012, [long * (0.25 + i * 0.25), -h * 1.02], [long * (0.25 + i * 0.25), -h * 1.02 - 0.045]);
      pen.ball(look.pale, long * (0.25 + i * 0.25), -h * 1.02 - 0.055, 0.0165, undefined, 0, 0.007);
    }
  }
}

function drawSqueezebox(pen: Pen, line: Bend, thick: number, box: Box) {
  const [half, bass, treble] = SIZES[box.design];
  const h = half * thick;
  drawBellows(pen, line, h, box);
  const [a, b] = [spot(line.points, 0), spot(line.points, 1)];
  pen.at(a.x, a.y, 1, (end) => drawBass(end, h * 1.04, bass, box), a.turn);
  pen.at(b.x, b.y, 1, (end) => drawTreble(end, h * 1.04, treble, box), b.turn);
}

// ── Heads, one unit tall about (0, 0) ─────────

interface Cast {
  skin: string;
  hair: string;
  coat: string;
  extra: string;
  joy: number;
}
type Head = (pen: Pen, cast: Cast) => void;

const happyEyes = (pen: Pen, on: string, x: number, y: number, joy: number, r = 0.05) => {
  const color = contrastingColor(on, [pen.look.ink, pen.look.pale], 2.2);
  for (const side of [-1, 1]) {
    if (joy < 0.5) pen.arc(color, 0.038, side * x, y + 0.03, r * 1.15, Math.PI * 1.12, Math.PI * 1.88);
    else pen.disc(color, side * x, y, r * 0.82, r);
  }
};
const grin = (pen: Pen, on: string, x: number, y: number, r: number) => {
  const dark = contrastingColor(on, [pen.look.ink, pen.look.pale], 2.2);
  pen.form(dark, (c) => {
    c.moveTo(x - r, y);
    c.quadraticCurveTo(x, y + r * 0.25, x + r, y);
    c.quadraticCurveTo(x + r * 0.7, y + r * 1.15, x, y + r * 1.15);
    c.quadraticCurveTo(x - r * 0.7, y + r * 1.15, x - r, y);
  }, 0);
  pen.disc(near(pen.look, 5, 0.6), x, y + r * 0.82, r * 0.42, r * 0.26);
};
const cheeks = (pen: Pen, x: number, y: number) => {
  for (const side of [-1, 1]) pen.disc(withAlpha(near(pen.look, 8, 0.55), 0.55), side * x, y, 0.075, 0.055);
};
const ears = (pen: Pen, color: string, inner: string, points: readonly Dot[]) => {
  for (const side of [-1, 1]) {
    pen.blob(color, points.map(([x, y]): Dot => [side * x, y]));
    const [cx, cy] = points.reduce(([sx, sy], [x, y]) => [sx + x / points.length, sy + y / points.length], [0, 0]);
    pen.blob(inner, points.map(([x, y]): Dot => [side * mix(cx, x, 0.55), mix(cy, y, 0.55)]), 0);
  }
};
const human = (pen: Pen, { skin, joy }: Cast) => {
  for (const side of [-1, 1]) pen.ball(skin, side * 0.36, 0.05, 0.075, 0.1);
  pen.blob(skin, [[-0.34, -0.12], [0, -0.42], [0.34, -0.12], [0.31, 0.2], [0, 0.44], [-0.31, 0.2]]);
  cheeks(pen, 0.21, 0.15);
  happyEyes(pen, skin, 0.14, 0.02, joy);
  pen.arc(deep(pen.look, skin, 0.4), 0.035, 0, 0.09, 0.04, 0.2, Math.PI - 0.2);
  grin(pen, skin, 0, 0.2, 0.11);
};

const HEADS: readonly Head[] = [
  // Fox
  (pen, { joy }) => {
    const { look } = pen;
    const fur = near(look, 18, 0.5);
    const white = light(look, look.pale, 0.2);
    pen.poly(fur, [[-0.4, -0.05], [-0.42, -0.62], [-0.08, -0.32]]);
    pen.poly(fur, [[0.4, -0.05], [0.42, -0.62], [0.08, -0.32]]);
    for (const side of [-1, 1]) pen.facet(look.ink, [side * 0.35, -0.24], [side * 0.375, -0.5], [side * 0.18, -0.32]);
    pen.blob(fur, [[0, -0.36], [0.32, -0.24], [0.48, 0.06], [0.2, 0.26], [0, 0.44], [-0.2, 0.26], [-0.48, 0.06], [-0.32, -0.24]]);
    pen.form(white, (c) => {
      c.moveTo(-0.46, 0.07);
      c.quadraticCurveTo(-0.18, 0.04, -0.06, 0.2);
      c.quadraticCurveTo(0, 0.1, 0.06, 0.2);
      c.quadraticCurveTo(0.18, 0.04, 0.46, 0.07);
      c.quadraticCurveTo(0.22, 0.26, 0, 0.44);
      c.quadraticCurveTo(-0.22, 0.26, -0.46, 0.07);
    }, 0);
    happyEyes(pen, fur, 0.17, -0.04, joy);
    pen.ball(look.ink, 0, 0.4, 0.07, 0.05, 0, 0);
  },
  // Sailor
  (pen, cast) => {
    const { look } = pen;
    human(pen, cast);
    if (cast.extra === look.pale || cast.joy > 0.3) pen.form(cast.hair, (c) => {
      c.moveTo(-0.33, 0.06);
      c.bezierCurveTo(-0.36, 0.66, 0.36, 0.66, 0.33, 0.06);
      c.quadraticCurveTo(0.2, 0.18, 0.13, 0.16);
      c.quadraticCurveTo(0, 0.11, -0.13, 0.16);
      c.quadraticCurveTo(-0.2, 0.18, -0.33, 0.06);
    });
    if (cast.joy > 0.3) grin(pen, cast.hair, 0, 0.23, 0.09);
    pen.blob(light(look, look.pale, 0.3), [[-0.4, -0.26], [-0.48, -0.44], [-0.2, -0.56], [0.26, -0.56], [0.5, -0.42], [0.4, -0.25], [0, -0.2]]);
    pen.box(cast.coat, -0.36, -0.29, 0.72, 0.12, 0.04);
    pen.ball(cast.extra, 0.02, -0.58, 0.07);
  },
  // Grandmother
  (pen, cast) => {
    const { look } = pen;
    const grey = lerpColor(look.pale, look.ink, 0.22);
    pen.ball(grey, 0, -0.52, 0.19, 0.16);
    pen.blob(grey, [[-0.42, 0.06], [-0.36, -0.3], [0, -0.48], [0.36, -0.3], [0.42, 0.06], [0.2, 0.0], [-0.2, 0.0]]);
    human(pen, cast);
    pen.form(grey, (c) => {
      c.moveTo(-0.37, 0.02);
      c.bezierCurveTo(-0.46, -0.52, 0.46, -0.52, 0.37, 0.02);
      c.quadraticCurveTo(0.24, -0.24, 0, -0.27);
      c.quadraticCurveTo(-0.24, -0.24, -0.37, 0.02);
    });
    for (const side of [-1, 1]) {
      pen.disc(withAlpha(look.pale, 0.35), side * 0.15, 0.025, 0.115, 0.11);
      pen.stroke(look.ink, 0.034, (c) => c.ellipse(side * 0.15, 0.025, 0.115, 0.11, 0, 0, TAU));
    }
    pen.line(cast.extra, 0.04, [-0.14, -0.6], [0.2, -0.46]);
  },
  // Bear
  (pen, { joy, extra }) => {
    const fur = near(pen.look, 28, 0.34);
    ears(pen, fur, light(pen.look, fur, 0.4), [[0.22, -0.3], [0.25, -0.5], [0.44, -0.46], [0.42, -0.22]]);
    pen.blob(fur, [[-0.42, -0.06], [0, -0.42], [0.42, -0.06], [0.34, 0.28], [0, 0.42], [-0.34, 0.28]]);
    pen.ball(light(pen.look, fur, 0.55), 0, 0.17, 0.2, 0.17, 0, 0.001);
    happyEyes(pen, fur, 0.18, -0.06, joy);
    pen.disc(pen.look.ink, 0, 0.09, 0.075, 0.055);
    grin(pen, light(pen.look, fur, 0.55), 0, 0.2, 0.075);
    pen.at(0.02, -0.42, 1, (hat) => {
      hat.poly(extra, [[-0.17, 0.02], [0.02, -0.34], [0.17, 0.02]]);
      hat.ball(pen.look.pale, 0.02, -0.34, 0.055);
    }, 0.18);
  },
  // Frog
  (pen, { joy }) => {
    const skin = near(pen.look, 130, 0.48);
    for (const side of [-1, 1]) {
      pen.ball(skin, side * 0.23, -0.28, 0.15);
      pen.ball(pen.look.pale, side * 0.23, -0.3, 0.1, undefined, 0, 0.001);
      pen.disc(pen.look.ink, side * 0.23, joy < 0.5 ? -0.27 : -0.31, 0.052, 0.062);
    }
    pen.blob(skin, [[-0.46, 0.06], [-0.24, -0.2], [0.24, -0.2], [0.46, 0.06], [0.3, 0.34], [0, 0.4], [-0.3, 0.34]]);
    pen.curve(deep(pen.look, skin, 0.75), 0.04, [[-0.36, 0.06], [-0.18, 0.2], [0, 0.23], [0.18, 0.2], [0.36, 0.06]]);
    cheeks(pen, 0.33, 0.2);
  },
  // Woman with a flower in her hair
  (pen, cast) => {
    pen.ball(cast.hair, 0.02, -0.46, 0.2, 0.17);
    human(pen, cast);
    pen.form(cast.hair, (c) => {
      c.moveTo(-0.37, 0.14);
      c.bezierCurveTo(-0.5, -0.56, 0.5, -0.56, 0.37, 0.14);
      c.bezierCurveTo(0.34, -0.12, 0.16, -0.24, 0.04, -0.28);
      c.bezierCurveTo(-0.1, -0.2, -0.3, -0.16, -0.37, 0.14);
    });
    for (let i = 0; i < 5; i++) pen.ball(cast.extra, 0.3 + Math.cos(i * 1.257) * 0.09, -0.32 + Math.sin(i * 1.257) * 0.09, 0.075, undefined, 0, 0.018);
    pen.disc(near(pen.look, 48, 0.85), 0.3, -0.32, 0.05);
    for (const side of [-1, 1]) pen.ball(near(pen.look, 48, 0.7), side * 0.38, 0.2, 0.045);
  },
  // Cat
  (pen, { joy, extra, coat }) => {
    const { look } = pen;
    const fur = distinct(coat, [lerpColor(look.ink, look.pale, 0.16), lerpColor(look.pale, look.ink, 0.12)], 110);
    for (const side of [-1, 1]) {
      pen.poly(fur, [[side * 0.4, 0], [side * 0.4, -0.52], [side * 0.08, -0.32]]);
      pen.facet(near(look, 8, 0.6), [side * 0.34, -0.2], [side * 0.345, -0.4], [side * 0.18, -0.29]);
    }
    pen.blob(fur, [[-0.43, 0.02], [-0.2, -0.33], [0.2, -0.33], [0.43, 0.02], [0.28, 0.32], [0, 0.38], [-0.28, 0.32]]);
    happyEyes(pen, fur, 0.18, 0, joy, 0.062);
    pen.facet(near(look, 8, 0.6), [-0.05, 0.12], [0.05, 0.12], [0, 0.18]);
    const line = contrastingColor(fur, [look.ink, look.pale], 2);
    pen.curve(line, 0.026, [[-0.1, 0.22], [-0.04, 0.25], [0, 0.18], [0.04, 0.25], [0.1, 0.22]]);
    for (const side of [-1, 1]) for (const k of [0, 1]) pen.line(line, 0.016, [side * 0.24, 0.14 + k * 0.07], [side * 0.54, 0.1 + k * 0.12]);
    pen.poly(extra, [[-0.16, 0.42], [0, 0.35], [0.16, 0.42], [0.16, 0.55], [0, 0.44], [-0.16, 0.55]]);
  },
  // Farmer in a straw hat
  (pen, cast) => {
    human(pen, cast);
    for (const side of [-1, 1]) pen.blob(cast.hair, [[0, 0.16], [side * 0.14, 0.11], [side * 0.28, 0.2], [side * 0.36, 0.14], [side * 0.26, 0.29], [side * 0.08, 0.25]]);
    const straw = near(pen.look, 45, 0.74);
    pen.form(straw, (c) => {
      c.moveTo(-0.26, -0.22);
      c.bezierCurveTo(-0.26, -0.66, 0.26, -0.66, 0.26, -0.22);
      c.closePath();
    });
    pen.box(cast.extra, -0.27, -0.34, 0.54, 0.11, 0.02);
    pen.ball(straw, 0, -0.2, 0.6, 0.1);
    pen.curve(deep(pen.look, straw, 0.3), 0.02, [[-0.5, -0.19], [0, -0.14], [0.5, -0.19]]);
  },
  // Rabbit
  (pen, { joy, extra }) => {
    const fur = light(pen.look, pen.look.pale, 0.1);
    pen.at(-0.14, -0.28, 1, (ear) => {
      ear.ball(fur, 0, -0.24, 0.1, 0.3);
      ear.disc(near(pen.look, 8, 0.72), 0, -0.24, 0.05, 0.2);
    }, -0.2);
    pen.at(0.14, -0.28, 1, (ear) => {
      ear.blob(fur, [[-0.08, 0], [-0.1, -0.3], [0.06, -0.46], [0.36, -0.3], [0.38, -0.1], [0.14, -0.22], [0.08, 0]]);
    }, 0.1);
    pen.blob(fur, [[-0.35, 0], [0, -0.36], [0.35, 0], [0.32, 0.26], [0, 0.4], [-0.32, 0.26]]);
    happyEyes(pen, fur, 0.16, -0.02, joy);
    cheeks(pen, 0.24, 0.14);
    pen.facet(near(pen.look, 5, 0.5), [-0.05, 0.1], [0.05, 0.1], [0, 0.17]);
    grin(pen, fur, 0, 0.2, 0.08);
    pen.box(fur, -0.045, 0.19, 0.09, 0.09, 0.01, 0.014);
    pen.poly(extra, [[-0.2, 0.42], [0, 0.35], [0.2, 0.42], [0.2, 0.56], [0, 0.45], [-0.2, 0.56]]);
  },
  // Old man with a long beard and a beret
  (pen, cast) => {
    const { look } = pen;
    const grey = lerpColor(look.pale, look.ink, 0.1);
    human(pen, cast);
    pen.form(grey, (c) => {
      c.moveTo(-0.35, 0.02);
      c.bezierCurveTo(-0.42, 0.5, -0.14, 0.66, 0.02, 0.92);
      c.bezierCurveTo(0.14, 0.66, 0.42, 0.5, 0.35, 0.02);
      c.quadraticCurveTo(0.24, 0.17, 0.12, 0.13);
      c.quadraticCurveTo(0, 0.09, -0.12, 0.13);
      c.quadraticCurveTo(-0.24, 0.17, -0.35, 0.02);
    });
    grin(pen, grey, 0, 0.22, 0.085);
    pen.blob(cast.extra, [[-0.36, -0.2], [-0.52, -0.4], [-0.14, -0.56], [0.34, -0.48], [0.4, -0.24], [0, -0.3]]);
    pen.line(cast.extra, 0.05, [0, -0.52], [0.05, -0.62]);
  },
  // Girl with braids
  (pen, cast) => {
    for (const side of [-1, 1]) {
      for (let i = 0; i < 4; i++) pen.ball(cast.hair, side * (0.42 + i * 0.085), 0.08 + i * i * 0.028, 0.09 - i * 0.006, 0.085);
      pen.ball(cast.extra, side * 0.74, 0.34, 0.055);
      pen.limb(cast.hair, [[side * 0.76, 0.36], [side * 0.84, 0.46]], [0.05, 0.02]);
    }
    human(pen, cast);
    pen.form(cast.hair, (c) => {
      c.moveTo(-0.38, 0.1);
      c.bezierCurveTo(-0.5, -0.56, 0.5, -0.56, 0.38, 0.1);
      c.bezierCurveTo(0.36, -0.1, 0.26, -0.18, 0, -0.17);
      c.bezierCurveTo(-0.26, -0.18, -0.36, -0.1, -0.38, 0.1);
    });
  },
  // Goat
  (pen, { joy, extra }) => {
    const { look } = pen;
    const fur = lerpColor(look.pale, near(look, 35, 0.6), 0.3);
    for (const side of [-1, 1]) {
      pen.limb(lerpColor(look.ink, look.pale, 0.35), [[side * 0.13, -0.3], [side * 0.22, -0.58], [side * 0.44, -0.66]], [0.065, 0.05, 0.015]);
      pen.blob(fur, [[side * 0.24, -0.16], [side * 0.56, -0.14], [side * 0.6, 0.02], [side * 0.28, 0]]);
    }
    pen.limb(lerpColor(look.ink, look.pale, 0.3), [[0, 0.38], [0.02, 0.56], [-0.03, 0.72]], [0.1, 0.07, 0.01]);
    pen.blob(fur, [[-0.27, -0.2], [0, -0.38], [0.27, -0.2], [0.2, 0.2], [0.14, 0.42], [-0.14, 0.42], [-0.2, 0.2]]);
    happyEyes(pen, fur, 0.17, -0.1, joy);
    pen.disc(look.ink, -0.055, 0.28, 0.025);
    pen.disc(look.ink, 0.055, 0.28, 0.025);
    pen.curve(look.ink, 0.026, [[-0.09, 0.35], [0, 0.38], [0.09, 0.35]]);
    pen.blob(extra, [[-0.2, -0.3], [-0.1, -0.44], [0.12, -0.44], [0.2, -0.3], [0, -0.25]]);
  },
];
const SKIRTS = [2, 5, 10];

// ── Dancing bodies, one unit tall, the ground at y = 0 ─────────

interface Dress {
  top: string;
  low: string;
  shoe: string;
  limb: string;
  trim: string;
  skirt: boolean;
  stripes: boolean;
}

/** Knee, foot and the turn of the foot, for both legs */
const STEPS: readonly (readonly (readonly [Dot, Dot, number])[])[] = [
  [[[-0.14, -0.22], [-0.1, -0.03], 0], [[0.2, -0.3], [0.3, -0.13], -0.5]],
  [[[-0.24, -0.3], [-0.38, -0.18], 0.7], [[0.1, -0.21], [0.09, -0.03], 0]],
  [[[-0.17, -0.24], [-0.05, -0.05], 0.1], [[0.17, -0.24], [0.06, -0.03], 0]],
  [[[-0.2, -0.24], [-0.3, -0.03], 0.1], [[0.2, -0.24], [0.3, -0.03], -0.1]],
  [[[-0.12, -0.21], [-0.12, -0.03], 0], [[0.12, -0.36], [0.02, -0.2], 0.25]],
];

function drawShoe(pen: Pen, x: number, y: number, turn: number, right: boolean, shoe: string, trim: string, heel: boolean) {
  pen.at(x, y, 1, (foot) => {
    if (heel) foot.box(deep(pen.look, shoe, 0.4), -0.035, 0, 0.026, 0.036, 0.004);
    foot.form(shoe, (c) => {
      c.moveTo(-0.042, -0.045);
      c.lineTo(0.026, -0.048);
      c.quadraticCurveTo(0.05, -0.016, 0.1, -0.012);
      c.quadraticCurveTo(0.135, 0.004, 0.125, 0.022);
      c.lineTo(-0.045, 0.02);
      c.closePath();
    });
    foot.facet(trim, [0.085, -0.014], [0.12, 0], [0.122, 0.018], [0.082, 0.018]);
    foot.ball(trim, 0.036, -0.036, 0.016, undefined, 0, 0.006);
  }, right ? turn : -turn, !right);
}

function drawDancer(pen: Pen, { top, low, shoe, limb, trim, skirt, stripes }: Dress, step: number, hands: readonly [Dot, Dot], up: boolean, paintHead: (pen: Pen) => void, tail?: string) {
  const { look } = pen;
  if (tail) pen.limb(tail, [[0.06, -0.38], [0.28, -0.3], [0.42, -0.42], [0.4, -0.6]], [0.03, 0.06, 0.07, 0.012]);
  for (const [i, [knee, foot, turn]] of STEPS[step].entries()) {
    const side = i ? 1 : -1;
    const ankle: Dot = [foot[0], foot[1] - 0.045];
    if (skirt) pen.limb(limb, [[side * 0.05, -0.36], knee, ankle], [0.046, 0.038, 0.026]);
    else {
      pen.limb(limb, [knee, ankle], [0.034, 0.027]);
      pen.limb(low, [[side * 0.05, -0.4], knee, between(knee, ankle, 0.78)], [0.072, 0.058, 0.05]);
    }
    drawShoe(pen, foot[0], foot[1], turn, i === 1, shoe, trim, skirt);
  }
  if (skirt) {
    const sway = [0.05, -0.06, 0.02, 0, 0.04][step];
    const hem = (t: number): Dot => [sway + (t - 0.5) * 0.56, -0.215 + Math.sin(t * Math.PI * 6) * 0.014 - Math.abs(t - 0.5) * 0.08];
    pen.form(low, (c) => {
      c.moveTo(-0.09, -0.46);
      c.quadraticCurveTo(-0.13, -0.32, ...hem(0));
      for (let i = 1; i <= 12; i++) c.lineTo(...hem(i / 12));
      c.quadraticCurveTo(0.13, -0.32, 0.09, -0.46);
      c.closePath();
    });
    pen.curve(trim, 0.018, Array.from({ length: 13 }, (_, i): Dot => [hem(i / 12)[0] * 0.97, hem(i / 12)[1] - 0.026]));
  }
  // The arms go behind the instrument
  for (const [i, hand] of hands.entries()) {
    const side = i ? 1 : -1;
    const shoulder: Dot = [side * 0.115, -0.68];
    const reach = Math.hypot(hand[0] - shoulder[0], hand[1] - shoulder[1]);
    const slack = Math.max(0.02, 0.2 - reach * 0.32);
    const elbow: Dot = [(shoulder[0] + hand[0]) / 2 + side * slack, (shoulder[1] + hand[1]) / 2 + (up ? 0.02 : slack * 0.9)];
    pen.limb(limb, [shoulder, elbow, hand], [0.04, 0.035, 0.028]);
    pen.limb(top, [shoulder, elbow, between(elbow, hand, 0.62)], [0.058, 0.05, 0.043]);
  }
  pen.limb(limb, [[0, -0.7], [0, -0.79]], [0.04, 0.038]);
  const torso: Dot[] = [[-0.05, -0.75], [-0.14, -0.71], [-0.13, -0.56], [-0.105, -0.44], [-0.115, -0.37], [0.115, -0.37], [0.105, -0.44], [0.13, -0.56], [0.14, -0.71], [0.05, -0.75]];
  pen.blob(top, torso);
  if (stripes) pen.clip((c) => traceSmooth(c, torso), () => {
    for (let i = 0; i < 6; i++) pen.flat(look.pale, -0.2, -0.72 + i * 0.062, 0.4, 0.026);
  });
  pen.at(0, -0.885, 0.28, paintHead);
}

const drawHand = (pen: Pen, [x, y]: Dot, turn: number, color: string) => pen.at(x, y, 1, (hand) => {
  hand.ball(color, 0, 0, 0.032, 0.03);
  for (const k of [-1, 0, 1]) hand.limb(color, [[0.006, k * 0.02], [0.036, k * 0.021]], [0.0125, 0.0105], 0.008);
}, turn);

function drawNote(pen: Pen, color: string, shape: number) {
  const heads: Dot[] = shape === 0 ? [[-0.12, 0.3]] : [[-0.36, 0.34], [0.28, 0.24]];
  for (const [x, y] of heads) {
    pen.ball(color, x, y, 0.19, 0.14, -0.35, 0);
    pen.line(color, 0.085, [x + 0.16, y - 0.05], [x + 0.16, y - 0.72]);
  }
  if (shape === 0) pen.limb(color, [[0.04, -0.42], [0.22, -0.24], [0.26, 0.02]], [0.08, 0.06, 0.015], 0);
  else pen.facet(color, [-0.235, -0.42], [0.48, -0.53], [0.48, -0.33], [-0.235, -0.22]);
}

// ── The dance hall ─────────

/** How a player holds the bellows: the line from the left hand to the right hand */
const HOLDS: readonly ((s: number) => Bend)[] = [
  (s) => bend([-0.36 * s, -0.63], [-0.2 * s, -0.4], [0.2 * s, -0.4], [0.36 * s, -0.63]),
  (s) => bend([-0.46 * s, -0.84], [-0.34 * s, -1.4], [0.34 * s, -1.4], [0.46 * s, -0.84]),
  (s) => bend([-0.46 * s, -0.5], [-0.16 * s, -0.82], [0.16 * s, -0.24], [0.46 * s, -0.6]),
  (s) => bend([-0.15 * s, -0.56], [-0.05 * s, -0.535], [0.05 * s, -0.535], [0.15 * s, -0.56]),
  (s) => bend([-0.4 * s, -0.38], [-0.14 * s, -0.36], [0.12 * s, -0.58], [0.38 * s, -0.82]),
  (s) => bend([-0.4 * s, -0.7], [-0.36 * s, -0.27], [0.36 * s, -0.27], [0.4 * s, -0.7]),
];
const OVERHEAD = 1;
const SQUEEZED = 3;

// scheme-mode: semantic — bg for the hall, foregrounds for bellows, clothes and shoes
export const accordionBellowsBand: PatternGenerator = {
  name: 'accordion-bellows-band',
  displayName: 'Accordion Bellows Band',
  description:
    'Accordions, bandoneons and concertinas stretch, bend and squeeze, played by dancing foxes, sailors, grandmothers, bears and frogs. Pleated bellows with metal corners, buttons, piano keys, straps, dancing shoes.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const bellowsSize = getParam(options, paramDefs, 'bellowsSize');
    const stretch = getParam(options, paramDefs, 'stretch');
    const players = getParam(options, paramDefs, 'players');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = (Math.min(width, height) * 0.86) / granularity;
    const [slideX, slideY, firstHead, firstBox, firstHold, firstHue] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const noteAt = forkPlaces(rand);
    const wrap = (value: number, count: number) => ((value % count) + count) % count;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.005);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down, tall] = [0.66, 0.72, 0.6];
    const [offX, offY] = [(slideX - 0.5) * across, 0.47 + (slideY - 0.5) * 0.12];
    const colors = look.single ? [look.brights[0], ink, look.brights[1]] : look.brights;
    const silver = lerpColor(lerpColor(pale, ink, 0.16), near(look, 215, 0.6), 0.12);
    const gold = near(look, 45, 0.74);

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const floor = offY + row * down;
      const hue = colors[wrap(row + Math.floor(firstHue * 7), colors.length)];
      const base = look.single ? (look.night ? pale : ink) : hue;
      const wall = look.night ? toned(look, lerpColor(bg, base, 0.3), 0.2) : lerpColor(bg, base, look.single ? 0.05 : 0.26);
      const ground = look.night ? lerpColor(bg, base, 0.12) : lerpColor(wall, look.single ? ink : hue, look.single ? 0.18 : 0.4);
      const reach = halfX + 0.1;
      pen.flat(wall, -reach, floor - down + 0.03, reach * 2, down);
      // Folded paper garland along the wall
      const fold = 0.052;
      const garland = lerpColor(wall, look.night ? pale : base, look.night ? 0.12 : 0.2);
      for (let i = Math.floor(-reach / fold) - 1; i * fold < reach; i++) {
        const [x, y] = [i * fold, floor - 0.2];
        pen.facet(garland, [x, y], [x + fold / 2, y - 0.045], [x + fold / 2, y + 0.075], [x, y + 0.12]);
      }
      // Floor boards
      pen.flat(ground, -reach, floor - 0.075, reach * 2, 0.107);
      pen.flat(deep(look, ground, 0.3), -reach, floor - 0.078, reach * 2, 0.007);
      for (let i = Math.floor(-reach / 0.23) - 1; i * 0.23 < reach; i++) for (const k of [0, 1]) {
        pen.line(deep(look, ground, 0.2), 0.0035, [(i + k * 0.5) * 0.23, floor - 0.06 + k * 0.045], [(i + k * 0.5) * 0.23 + 0.14, floor - 0.06 + k * 0.045]);
      }
      // Lamps on a string
      const swag = across;
      const string = offX + wrap(row, 2) * swag * 0.5;
      for (let i = Math.floor((-reach - string) / swag); i * swag + string < reach; i++) {
        const [x0, y0] = [string + i * swag, floor - down + 0.05];
        const cord = lerpColor(wall, look.night ? pale : ink, 0.6);
        pen.stroke(cord, 0.004, (c) => {
          c.moveTo(x0, y0);
          c.quadraticCurveTo(x0 + swag / 2, y0 + 0.09, x0 + swag, y0);
        });
        for (let k = 0; k < 6; k++) {
          const t = (k + 0.5) / 6;
          const [x, y] = [x0 + t * swag, y0 + 0.09 * 2 * t * (1 - t)];
          pen.ball(distinct(wall, [colors[wrap(i * 6 + k + row, colors.length)], ...colors, pale], 70), x, y + 0.014, 0.0105, 0.0135, 0, 0.003);
        }
      }

      const shift = offX + wrap(row, 2) * across * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const notes: (() => void)[] = [];

      /** Everything about one place in the row that does not depend on the controls */
      const cell = (col: number) => {
        const [there, topRoll, lowRoll, shoeRoll, skinRoll, hairRoll, joy, stepRoll, boxRoll, foldRoll, trimRoll, stretchRoll, sizeRoll] = rolls(placeAt(row, col), 13);
        const serial = col + row * 5;
        const kind = wrap(serial * 5 + Math.floor(firstHead * HEADS.length), HEADS.length);
        const top = pick(colors, topRoll);
        const low = distinct(top, [pick(withoutColor(colors, top), lowRoll), ...withoutColor(colors, top), ink], 90);
        const skin = distinct(top, [pick(look.skins, skinRoll), ...look.skins], 60);
        const fur = [near(look, 18, 0.5), skin, skin, near(look, 28, 0.34), near(look, 130, 0.48), skin, lerpColor(ink, pale, 0.16), skin, light(look, pale, 0.1), skin, skin, lerpColor(pale, near(look, 35, 0.6), 0.3)][kind];
        const extra = distinct(fur, [near(look, [48, 5, 280, 5, 130, 5, 20, 5, 210, 5, 20, 210][kind], 0.55), ...colors], 90);
        const fold = distinct(top, [pick(withoutColor(colors, top), foldRoll), ...withoutColor(colors, top)], 95);
        const shell = distinct(fold, [pick([...colors, ink], boxRoll), ink, ...colors], 100);
        return {
          there,
          kind,
          serial,
          joy,
          step: Math.floor(stepRoll * STEPS.length),
          loose: stretchRoll,
          size: 0.94 + sizeRoll * 0.12,
          fur,
          dress: {
            top,
            low,
            shoe: distinct(ground, [pick([ink, ...colors], shoeRoll), ink, ...colors, pale], 90),
            limb: fur,
            trim: distinct(low, [pale, gold, ink], 90),
            skirt: SKIRTS.includes(kind),
            stripes: kind === 1,
          },
          cast: { skin, hair: distinct(skin, [pick(look.hairs, hairRoll), ...look.hairs, ink], 70), coat: top, extra, joy },
          tail: kind === 0 || kind === 6 ? fur : undefined,
          box: { design: wrap(serial * 3 + Math.floor(firstBox * SIZES.length), SIZES.length), shell, fold, trim: distinct(fold, [trimRoll < 0.5 ? pale : gold, pale, ink], 80), metal: silver } satisfies Box,
        };
      };
      const shadow = (x: number, w: number) => pen.disc(withAlpha(ink, look.night ? 0.35 : 0.2), x, floor + 0.002, w, 0.016);
      const played = (col: number) => cell(col).there < players;

      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const one = cell(col);
        const pair = wrap(col, 2) === 0 && wrap(Math.floor(col / 2) + row, 3) === Math.floor(firstHold * 3);
        const second = wrap(col, 2) === 1 && wrap(Math.floor((col - 1) / 2) + row, 3) === Math.floor(firstHold * 3);
        const partner = pair ? cell(col + 1) : undefined;
        const together = (pair && played(col) && played(col + 1)) || (second && played(col) && played(col - 1));
        if (together && second) continue;
        const s = stretch * (0.9 + one.loose * 0.2);
        const thick = bellowsSize * (one.box.design === 0 || one.box.design === 4 ? 0.98 : 1.08);
        if (together && partner) {
          // Two dancers share one long instrument
          const gap = across / tall;
          const [mid, lift] = [gap / 2, (stretch - 0.6) * 0.62];
          const line = one.loose < 0.6
            ? bend([0.3, -0.56], [0.26, -0.98 - lift], [gap - 0.26, -0.98 - lift], [gap - 0.3, -0.56])
            : bend([0.3, -0.74], [mid * 0.7, -0.9 - lift], [mid * 1.2, -0.42 + lift * 0.4], [gap - 0.3, -0.7]);
          pen.at(x, floor, tall, (duo) => {
            for (const [i, who] of [one, partner].entries()) {
              const end = spot(line.points, i);
              const [, bass, treble] = SIZES[one.box.design];
              const back = i ? treble + 0.03 : -bass - 0.02;
              const grip: Dot = [end.x + Math.cos(end.turn) * back - i * gap, end.y + Math.sin(end.turn) * back];
              const free: Dot = i ? [0.36, -0.86] : [-0.36, -0.88];
              duo.at(i * gap, 0, 1, (body) => {
                body.disc(withAlpha(ink, look.night ? 0.35 : 0.2), 0, 0.004, 0.3, 0.027);
                drawDancer(body, who.dress, who.step, i ? [grip, free] : [free, grip], true, (face) => HEADS[who.kind](face, who.cast), who.tail);
                drawHand(body, free, i ? -1.1 : -2, who.fur);
              });
            }
            drawSqueezebox(duo, line, thick, one.box);
            for (const [i, who] of [one, partner].entries()) {
              const end = spot(line.points, i);
              const back = i ? SIZES[one.box.design][2] + 0.03 : -SIZES[one.box.design][1] - 0.02;
              drawHand(duo, [end.x + Math.cos(end.turn) * back, end.y + Math.sin(end.turn) * back], end.turn + (i ? Math.PI : 0), who.fur);
            }
          });
        } else if (played(col)) {
          const hold = wrap(one.serial * 5 + Math.floor(firstHold * HOLDS.length), HOLDS.length);
          const line = HOLDS[hold](hold === SQUEEZED ? 0.75 + s * 0.35 : hold === OVERHEAD ? 0.55 + s * 0.45 : s);
          shadow(x, 0.17);
          pen.at(x, floor, tall * one.size, (body) => {
            const ends = [0, 1].map((t) => spot(line.points, t));
            const [, bass, treble] = SIZES[one.box.design];
            const backs = [-bass * 1.2, treble + (one.box.design === 0 ? 0.075 : 0.035)];
            const hands = ends.map(({ x: ex, y: ey, turn }, i): Dot => [ex + Math.cos(turn) * backs[i], ey + Math.sin(turn) * backs[i]]);
            drawDancer(body, one.dress, one.step, [hands[0], hands[1]], hold === OVERHEAD, (face) => HEADS[one.kind](face, one.cast), one.tail);
            if (hold === OVERHEAD) drawSqueezebox(body, line, thick * 0.86, one.box);
            else {
              drawSqueezebox(body, line, thick, one.box);
              // Shoulder straps of the big ones
              if (one.box.design === 0 || one.box.design === 4) for (const side of [-1, 1]) body.curve(ink, 0.02, [[side * 0.07, -0.745], [side * 0.1, -0.7], [side * 0.105, -0.63]]);
            }
            for (const i of [0, 1]) drawHand(body, hands[i], ends[i].turn + (i ? Math.PI : 0), one.fur);
          });
        } else {
          // Nobody holds this one: it dances alone, in shoes of its own
          const wide = 0.36 * (0.75 + s * 0.25);
          const shape = one.step % 3;
          const line = shape === 0
            ? bend([-wide, -0.3], [-wide * 0.6, -0.86 - s * 0.1], [wide * 0.6, -0.86 - s * 0.1], [wide, -0.3])
            : shape === 1
              ? bend([-wide * 0.9, -0.2], [-wide * 0.9, -0.95 - s * 0.12], [wide * 0.75, 0.12], [wide * 0.8, -0.62 - s * 0.08])
              : bend([-0.05, -0.2], [0.09, -0.38], [-0.14 * s, -0.48 - s * 0.08], [0.04 * s, -0.52 - s * 0.26]);
          const feet = shape === 0 ? [-wide - 0.02, wide + 0.02] : shape === 1 ? [-wide * 0.9, wide * 0.35] : [-0.14, 0.05];
          shadow(x, shape === 2 ? 0.14 : 0.24);
          pen.at(x, floor, tall, (alone) => {
            for (const [i, at] of feet.entries()) {
              const side = i ? 1 : -1;
              const hop = (one.step + one.kind + i) % 2 ? 0.07 : 0;
              drawShoe(alone, at - 0.07, -0.035, 0, false, one.dress.shoe, one.dress.trim, one.dress.skirt);
              drawShoe(alone, at + 0.09, -0.035 - hop, hop ? -0.4 : 0, true, one.dress.shoe, one.dress.trim, one.dress.skirt);
              if (hop) for (const k of [0, 1]) alone.arc(lerpColor(wall, ink, 0.6), 0.012, at + side * 0.14, -0.05, 0.13 + k * 0.045, side > 0 ? -1 : Math.PI + 0.35, side > 0 ? -0.35 : Math.PI + 1);
            }
            drawSqueezebox(alone, line, thick * 1.12, one.box);
          });
        }
      }
      for (let col = from; col <= to; col++) for (const k of [0, 1]) {
        const [there, dx, dy, shape, colorRoll] = rolls(noteAt(row, col, k), 5);
        if (there > 0.8) continue;
        const [x, y] = [shift + (col + 0.42 + dx * 0.16) * across, floor - tall * (0.92 + k * 0.17) + dy * 0.05];
        const color = distinct(wall, [pick([...colors, ink], colorRoll), ...colors, ink, pale], 95);
        notes.push(() => pen.at(x, y, 0.04 + dy * 0.016, (note) => drawNote(note, color, shape < 0.5 ? 0 : 1), (dx - 0.5) * 0.7));
      }
      for (const paint of notes) paint();
    }
    ctx.restore();
  },
};
