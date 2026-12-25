import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hornSize', label: 'Horn Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'players', label: 'Players', min: 0.4, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'shine', label: 'Shine', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mod = (value: number, by: number) => ((value % by) + by) % by;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** Room for one player, in shares of the canvas's short side. */
const COL = 0.56;
const ROW = 0.68;
/** From a player's waist to the top of the head */
const TALL = 0.44;

interface Look {
  bg: string;
  ink: string;
  pale: string;
  gold: string;
  brights: string[];
  /** Dark, middle and bright metal */
  metal: { dark: string; low: string; base: string; high: string; line: string };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** A smooth closed line through the points. */
function traceBlob(ctx: Ctx, points: readonly Dot[]) {
  const n = points.length;
  ctx.moveTo(...points[0]);
  for (let i = 0; i < n; i++) {
    const [a, b, c, d] = [points[(i + n - 1) % n], points[i], points[(i + 1) % n], points[(i + 2) % n]];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  ctx.closePath();
}

/** A pen for things drawn about their own origin. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
  ) {}
  form(color: string, trace: (ctx: Ctx) => void, rim = 0.05) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(rim, 1.3 / pixel);
    ctx.strokeStyle = deep(look, color, 0.74);
    ctx.stroke();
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
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    this.ctx.roundRect(x, y, w, h, r);
    this.ctx.fill();
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    this.ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
    this.ctx.fill();
  }
  facet(color: string, ...points: Dot[]) {
    const { ctx } = this;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const point of points) ctx.lineTo(...point);
    ctx.fill();
  }
  line(color: string, width: number, ...points: Dot[]) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const point of points) ctx.lineTo(...point);
    ctx.stroke();
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceBlob(ctx, points), rim);
  }
  curve(color: string, width: number, a: Dot, b: Dot, c: Dot, d: Dot) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(...a);
    ctx.bezierCurveTo(...b, ...c, ...d);
    ctx.stroke();
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(x, y, r, from, to);
    ctx.stroke();
  }
}

/** A smooth open line through a few points. */
function through(points: readonly Dot[], per = 10): Dot[] {
  const result: Dot[] = [points[0]];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(points.length - 1, i + 2)]];
    for (let s = 1; s <= per; s++) {
      const t = s / per;
      const spline = (p: number, q: number, r: number, e: number) =>
        0.5 * (2 * q + (r - p) * t + (2 * p - 5 * q + 4 * r - e) * t * t + (3 * q - p - 3 * r + e) * t * t * t);
      result.push([spline(a[0], b[0], c[0], d[0]), spline(a[1], b[1], c[1], d[1])]);
    }
  }
  return result;
}

/** Points on an ellipse from one angle to another. */
const bend = (x: number, y: number, rx: number, ry: number, from: number, to: number, steps = 18): Dot[] =>
  Array.from({ length: steps + 1 }, (_, i) => {
    const a = from + ((to - from) * i) / steps;
    return [x + Math.cos(a) * rx, y + Math.sin(a) * ry] as const;
  });

// ── Brass ───────────────────────────────────────────────────────────────────

/** A shining pipe: dark below, a bright line above, whichever way it runs. */
function pipe(pen: Pen, points: readonly Dot[], width: number) {
  const { ctx, look, pixel } = pen;
  const { dark, low, base, high, line } = look.metal;
  const angle = Math.atan2(ctx.getTransform().b, ctx.getTransform().a);
  const flip = Math.sign(ctx.getTransform().a * ctx.getTransform().d - ctx.getTransform().b * ctx.getTransform().c) || 1;
  // Light comes from the upper left of the picture, also on turned and mirrored horns.
  const [lx, ly] = [-Math.cos(angle) * 0.6 - Math.sin(angle) * 0.8, (Math.sin(angle) * 0.6 - Math.cos(angle) * 0.8) * flip];
  const pass = (color: string, w: number, shift = 0) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    ctx.beginPath();
    points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x + lx * shift, y + ly * shift) : ctx.lineTo(x + lx * shift, y + ly * shift)));
    ctx.stroke();
  };
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  pass(line, width + Math.max(0.036, 2.4 / pixel));
  pass(base, width);
  if (width * pixel < 3) return;
  pass(low, width * 0.42, -width * 0.24);
  pass(dark, width * 0.18, -width * 0.36);
  pass(high, width * 0.24, width * 0.2);
}

/** Collar where two pipes meet */
function ferrule(pen: Pen, x: number, y: number, angle: number, width: number, long = 0.05) {
  const { ctx, look } = pen;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  pen.box(look.metal.base, -long / 2, -width * 0.66, long, width * 1.32, 0.01, 0.028);
  pen.flat(look.metal.high, -long / 2, -width * 0.42, long, width * 0.3);
  ctx.restore();
}

/** A bell that opens towards the viewer and mirrors the hall. */
function openBell(pen: Pen, x: number, y: number, r: number) {
  const { ctx, look, pixel } = pen;
  const { dark, low, base, high, line } = look.metal;
  ctx.save();
  ctx.translate(x, y);
  pen.disc(line, 0, 0, r + Math.max(0.02, 1.3 / pixel));
  pen.disc(high, 0, 0, r);
  pen.disc(dark, 0.004, 0.006, r * 0.93);
  pen.disc(base, 0, 0, r * 0.9);
  if (r * pixel > 9) {
    const ring = (color: string, from: number, to: number, a: number, b: number) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(0, 0, r * to, a * Math.PI, b * Math.PI);
      ctx.arc(0, 0, r * from, b * Math.PI, a * Math.PI, true);
      ctx.fill();
    };
    // Floor, ceiling and the bright windows of the hall
    ring(low, 0.3, 0.9, 0.04, 0.72);
    ring(dark, 0.3, 0.68, 0.1, 0.6);
    ring(high, 0.42, 0.86, 1.08, 1.3);
    ring(low, 0.44, 0.84, 1.36, 1.44);
    ring(high, 0.42, 0.82, 1.5, 1.62);
    ring(high, 0.74, 0.84, 0.16, 0.5);
    ring(low, 0.34, 0.5, 0.9, 1.9);
  }
  pen.disc(dark, 0, 0, r * 0.36);
  pen.disc(line, r * 0.02, r * 0.03, r * 0.27);
  pen.arc(base, r * 0.05, 0, 0, r * 0.31, 1.05 * Math.PI, 1.6 * Math.PI);
  ctx.restore();
}

/** A bell from the side, along +x from (0, 0). `open` is how far it turns to the viewer. */
function sideBell(pen: Pen, length: number, neck: number, r: number, open: number) {
  const { ctx, look, pixel } = pen;
  const { dark, low, base, high, line } = look.metal;
  const half = (t: number) => neck / 2 + (r - neck / 2) * t ** 3.4;
  const steps = 16;
  const edge = (part: number) => Array.from({ length: steps + 1 }, (_, i): Dot => [(i / steps) * length, half(i / steps) * part]);
  const strip = (color: string, a: number, b: number) => pen.facet(color, ...edge(a), ...edge(b).reverse());
  const rim = Math.max(0.018, 1.2 / pixel);
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const point of [...edge(-1), ...edge(1).reverse()]) ctx.lineTo(...point);
  ctx.closePath();
  ctx.strokeStyle = line;
  ctx.lineWidth = rim * 2;
  ctx.stroke();
  strip(base, -1, 1);
  strip(low, 0.3, 1);
  strip(dark, 0.62, 0.86);
  strip(high, -0.72, -0.34);
  pen.ball(high, length, 0, r * open, r, 0, rim * 2);
  pen.disc(dark, length + r * open * 0.08, 0, r * open * 0.82, r * 0.86);
  pen.disc(low, length - r * open * 0.02, r * 0.1, r * open * 0.62, r * 0.68);
  pen.disc(line, length - r * open * 0.14, 0, r * open * 0.42, r * 0.42);
  pen.arc(high, r * 0.05, length, 0, r * open * 0.66, 0.9 * Math.PI, 1.5 * Math.PI);
}

function valves(pen: Pen, x: number, top: number, bottom: number, gap: number, width: number, button: string) {
  const { look } = pen;
  for (let i = 0; i < 3; i++) {
    const at = x + i * gap;
    pen.line(look.metal.line, width * 0.42, [at, top - width * 0.55], [at, top]);
    pen.ball(button, at, top - width * 0.62 - (i === 1 ? 0 : 0.012), width * 0.46, width * 0.24, 0, 0.022);
    pen.box(look.metal.base, at - width / 2, top, width, bottom - top, width * 0.18, 0.026);
    pen.flat(look.metal.high, at - width * 0.34, top + 0.01, width * 0.22, bottom - top - 0.02, 0.005);
    pen.flat(look.metal.low, at + width * 0.12, top + 0.01, width * 0.28, bottom - top - 0.02, 0.005);
    for (const y of [top + 0.02, bottom - 0.03]) pen.line(look.metal.dark, 0.012, [at - width * 0.46, y], [at + width * 0.46, y]);
  }
}

function mouthpiece(pen: Pen, x: number, y: number, angle: number) {
  const { ctx, look } = pen;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  pen.poly(look.metal.base, [[-0.005, -0.034], [0.022, -0.032], [0.09, -0.014], [0.09, 0.014], [0.022, 0.032], [-0.005, 0.034]], 0.024);
  pen.line(look.metal.high, 0.014, [0.008, -0.016], [0.07, -0.007]);
  ctx.restore();
}

/** Trumpet with its mouthpiece at (0, 0), pointing right. */
function trumpet(pen: Pen, button: string) {
  const { ctx } = pen;
  const w = 0.058;
  pipe(pen, [[0.05, 0], [0.7, 0], ...bend(0.7, 0.1, 0.09, 0.1, -Math.PI / 2, Math.PI / 2), [0.25, 0.2], ...bend(0.25, 0.1, 0.09, 0.1, Math.PI / 2, Math.PI * 1.5), [0.4, 0]], w);
  ctx.save();
  ctx.translate(0.56, -0.004);
  sideBell(pen, 0.62, w, 0.175, 0.34);
  ctx.restore();
  valves(pen, 0.37, -0.065, 0.265, 0.092, 0.075, button);
  for (const x of [0.2, 0.66]) ferrule(pen, x, 0, 0, w);
  ferrule(pen, 0.66, 0.2, 0, w);
  mouthpiece(pen, 0, 0, 0);
}

/** Trombone with its mouthpiece at (0, 0); the slide runs out to the right. */
function trombone(pen: Pen, reach: number) {
  const { ctx } = pen;
  const w = 0.05;
  pipe(pen, [[0.1, 0.16], [-0.24, 0.16], ...bend(-0.24, -0.02, 0.17, 0.18, Math.PI / 2, Math.PI * 1.5), [0.2, -0.2]], w * 1.2);
  ctx.save();
  ctx.translate(0.12, -0.2);
  sideBell(pen, 0.62, w * 1.25, 0.21, 0.36);
  ctx.restore();
  pipe(pen, [[0.05, 0], [reach, 0], ...bend(reach, 0.08, 0.075, 0.08, -Math.PI / 2, Math.PI / 2), [0.08, 0.16]], w);
  pipe(pen, [[0.14, -0.2], [0.14, 0.16]], w * 0.7);
  pipe(pen, [[0.32, 0], [0.32, 0.16]], w * 0.7);
  pipe(pen, [[reach * 0.72, 0], [reach * 0.72, 0.16]], w * 0.7);
  for (const y of [0, 0.16]) ferrule(pen, reach * 0.66, y, 0, w);
  ferrule(pen, -0.12, 0.16, 0, w * 1.2);
  mouthpiece(pen, 0, 0, 0);
}

/** French horn about (0, 0); its mouthpiece is at (-0.06, -0.52). */
function frenchHorn(pen: Pen, button: string) {
  const w = 0.062;
  pipe(pen, through([[0.0, -0.46], [0.08, -0.36], [0.26, -0.24], [0.3, 0.02]]), w * 0.8);
  pipe(pen, bend(0, 0, 0.31, 0.31, 0.6, 0.6 + TAU, 40), w * 1.15);
  pipe(pen, bend(0.0, -0.01, 0.225, 0.225, 0.6, 0.6 + TAU, 34), w);
  pipe(pen, [[-0.13, -0.09], [0.02, -0.13], ...bend(0.04, -0.075, 0.055, 0.055, -Math.PI / 2, Math.PI / 2, 8), [-0.12, 0.01]], w * 0.72);
  pipe(pen, [[-0.14, 0.04], [0.0, 0.0], ...bend(0.0, 0.055, 0.055, 0.055, -Math.PI / 2, Math.PI / 2, 8), [-0.12, 0.13]], w * 0.72);
  for (const [i, y] of [-0.1, 0.01, 0.12].entries()) {
    pen.ball(pen.look.metal.base, -0.16 + i * 0.012, y, 0.055, 0.055, 0, 0.026);
    pen.disc(button, -0.16 + i * 0.012, y, 0.028);
  }
  pipe(pen, through([[-0.2, 0.24], [-0.06, 0.32], [0.06, 0.3], [0.13, 0.2]]), w * 1.5);
  openBell(pen, 0.19, 0.17, 0.26);
  mouthpiece(pen, -0.06, -0.52, 0.85);
}

/** Upright tuba about (0, 0); its mouthpiece is at (0.12, -0.5). */
function tuba(pen: Pen, button: string) {
  const { ctx } = pen;
  const w = 0.13;
  pipe(pen, through([[0.12, -0.46], [0.3, -0.38], [0.36, -0.1], [0.24, 0.02]]), 0.045);
  pipe(pen, [[-0.24, -0.3], [-0.24, 0.24], ...bend(0, 0.24, 0.24, 0.22, Math.PI, 0), [0.24, -0.14], ...bend(0.09, -0.14, 0.15, 0.14, 0, -Math.PI), [-0.06, 0.1]], w);
  pipe(pen, [[0.05, 0.12], ...bend(-0.02, 0.18, 0.08, 0.08, 0, Math.PI), [-0.1, -0.02]], 0.05);
  pipe(pen, [[0.12, 0.05], [0.12, 0.2], ...bend(0.06, 0.24, 0.06, 0.06, 0, Math.PI), [0.0, 0.1]], 0.045);
  valves(pen, -0.02, -0.12, 0.13, 0.085, 0.072, button);
  ctx.save();
  ctx.translate(-0.24, -0.28);
  ctx.rotate(-Math.PI / 2 - 0.06);
  sideBell(pen, 0.62, w, 0.34, 0.46);
  ctx.restore();
  ferrule(pen, -0.24, -0.26, Math.PI / 2, w, 0.06);
  ferrule(pen, 0.24, 0.1, Math.PI / 2, w, 0.05);
  mouthpiece(pen, 0.12, -0.5, 0.6);
}

// ── Players, seen from the front. Waist at (0, 0), chin at about y = -0.68. ──

interface Player {
  coat: string;
  trim: string;
  hat: string;
  plume: string;
  skin: string;
  hair: string;
  kind: number;
}

const HEAD: Dot = [0, -0.83];

function limb(pen: Pen, color: string, width: number, ...points: Dot[]) {
  pen.line(deep(pen.look, color, 0.74), width + Math.max(0.04, 2.4 / pen.pixel), ...points);
  pen.line(color, width, ...points);
}

function drawTorso(pen: Pen, { coat, trim }: Player) {
  const { ctx, look, pixel } = pen;
  const shape: readonly Dot[] = [[-0.17, -0.63], [-0.29, -0.52], [-0.29, -0.2], [-0.25, 0.08], [-0.3, 0.55], [0.3, 0.55], [0.25, 0.08], [0.29, -0.2], [0.29, -0.52], [0.17, -0.63]];
  pen.blob(coat, shape, 0.04);
  if (pixel < 26) return;
  ctx.save();
  ctx.beginPath();
  traceBlob(ctx, shape);
  ctx.clip();
  pen.flat(deep(look, coat, 0.22), 0.13, -0.8, 0.3, 1.5);
  // Braid across the chest
  for (let i = 0; i < 5; i++) {
    const y = -0.5 + i * 0.115;
    pen.line(trim, 0.024, [-0.15 + i * 0.012, y], [0, y + 0.03], [0.15 - i * 0.012, y]);
    for (const x of [-0.15 + i * 0.012, 0, 0.15 - i * 0.012]) pen.disc(trim, x, y + (x === 0 ? 0.03 : 0), 0.024);
  }
  pen.flat(trim, -0.4, 0.04, 0.8, 0.07);
  pen.flat(look.pale, -0.05, 0.03, 0.1, 0.09, 0.015);
  ctx.restore();
  pen.box(trim, -0.115, -0.7, 0.23, 0.1, 0.03, 0.03);
  for (const side of [-1, 1]) {
    // Epaulettes with a fringe
    for (let i = 0; i < 4; i++) pen.line(trim, 0.028, [side * (0.2 + i * 0.038), -0.57 + i * 0.012], [side * (0.215 + i * 0.045), -0.49 + i * 0.014]);
    pen.blob(trim, [[side * 0.14, -0.62], [side * 0.25, -0.64], [side * 0.34, -0.55], [side * 0.2, -0.56]], 0.026);
  }
}

/** Head with full cheeks. `turn` shifts the face to the right (positive) or left. */
function drawHead(pen: Pen, player: Player, turn: number, blow: boolean) {
  const { ctx, look, pixel } = pen;
  const { skin, hair, hat, plume, trim, kind } = player;
  ctx.save();
  ctx.translate(...HEAD);
  pen.line(deep(look, skin, 0.74), 0.15, [0, 0.08], [0, 0.17]);
  pen.disc(hair, -turn * 0.3, -0.02, 0.185, 0.175);
  pen.ball(skin, 0, 0, 0.168, 0.175, 0, 0.036);
  for (const side of [-1, 1]) pen.ball(skin, side * 0.17 - turn * 0.25, 0.0, 0.032, 0.042, 0, 0.024);
  pen.disc(skin, 0, 0, 0.165, 0.172);
  const blush = lerpColor(skin, nearestHue(look.brights, 5), 0.36);
  if (blow) {
    // Blown-up cheeks bulge past the outline of the face.
    for (const side of [-1, 1]) {
      pen.ball(skin, side * 0.108 + turn, 0.075, 0.088, 0.08, 0, 0.03);
      pen.disc(blush, side * 0.112 + turn, 0.072, 0.064, 0.056);
      pen.disc(light(look, skin, 0.6), side * 0.112 + turn - 0.024, 0.05, 0.02, 0.014);
    }
    pen.disc(skin, turn, 0.05, 0.06, 0.085);
  } else {
    for (const side of [-1, 1]) pen.disc(blush, side * 0.1 + turn, 0.06, 0.036, 0.026);
    pen.curve(deep(look, skin, 0.72), 0.022, [turn - 0.055, 0.075], [turn - 0.02, 0.12], [turn + 0.02, 0.12], [turn + 0.055, 0.075]);
  }
  if (pixel > 20) {
    const line = deep(look, skin, 0.82);
    for (const side of [-1, 1]) {
      const x = side * 0.068 + turn;
      if (kind % 3 === 0) pen.curve(line, 0.022, [x - 0.03, -0.022], [x - 0.015, 0.004], [x + 0.015, 0.004], [x + 0.03, -0.022]);
      else {
        pen.disc(look.pale, x, -0.022, 0.032, 0.034);
        pen.disc(look.ink, x + turn * 0.12, -0.016, 0.018, 0.022);
      }
      pen.line(hair, 0.024, [x - 0.03, -0.078 - (kind % 2) * 0.01], [x + 0.03, -0.084 + side * 0.008]);
    }
    if (kind % 4 === 1) pen.curve(hair, 0.034, [turn - 0.09, 0.05], [turn - 0.04, 0.0], [turn + 0.04, 0.0], [turn + 0.09, 0.05]);
  }
  pen.ball(lerpColor(skin, look.ink, 0.08), turn * 1.25, 0.028, 0.026, 0.022, 0, 0.016);
  // Hat
  if (kind % 2 === 0) {
    // Feather plume
    pen.form(plume, (c) => {
      c.moveTo(-0.025, -0.38);
      c.bezierCurveTo(-0.12, -0.5, -0.09, -0.66, 0.02, -0.74);
      c.bezierCurveTo(0.12, -0.66, 0.11, -0.5, 0.025, -0.38);
      c.closePath();
    }, 0.036);
    pen.curve(deep(look, plume, 0.3), 0.018, [0, -0.4], [0, -0.5], [0.0, -0.6], [0.02, -0.68]);
    for (const y of [-0.62, -0.55, -0.48]) {
      pen.line(deep(look, plume, 0.3), 0.014, [0.005, y + 0.03], [-0.05, y]);
      pen.line(deep(look, plume, 0.3), 0.014, [0.005, y + 0.03], [0.06, y]);
    }
    pen.poly(hat, [[-0.165, -0.1], [-0.18, -0.4], [0.18, -0.4], [0.165, -0.1]], 0.036);
    pen.facet(deep(look, hat, 0.25), [0.07, -0.1], [0.08, -0.4], [0.18, -0.4], [0.165, -0.1]);
    pen.box(trim, -0.195, -0.42, 0.39, 0.055, 0.015, 0.028);
    pen.curve(trim, 0.024, [-0.17, -0.34], [-0.1, -0.2], [0.1, -0.2], [0.17, -0.34]);
    pen.ball(trim, 0, -0.27, 0.045, 0.045, 0, 0.02);
  } else {
    pen.poly(hat, [[-0.18, -0.12], [-0.21, -0.29], [0.21, -0.29], [0.18, -0.12]], 0.036);
    pen.ball(light(look, hat, 0.12), 0, -0.29, 0.21, 0.05, 0, 0.03);
    pen.line(trim, 0.03, [-0.185, -0.15], [0.185, -0.15]);
    pen.ball(trim, 0, -0.215, 0.034, 0.034, 0, 0.018);
  }
  pen.form(look.ink, (c) => {
    c.moveTo(-0.17, -0.1);
    c.quadraticCurveTo(0, -0.14, 0.17, -0.1);
    c.quadraticCurveTo(0.1 + turn, -0.045, turn, -0.045);
    c.quadraticCurveTo(-0.1 + turn, -0.045, -0.17, -0.1);
  }, 0.02);
  ctx.restore();
}

function glove(pen: Pen, x: number, y: number, color: string) {
  pen.ball(color, x, y, 0.062, 0.055, 0, 0.034);
}

type Act = (pen: Pen, player: Player, size: number, roll: number) => void;

/** Draw a horn made about its mouthpiece so that it meets the lips. */
function atLips(pen: Pen, turn: number, angle: number, size: number, from: Dot, draw: (pen: Pen) => void) {
  const { ctx, look, pixel } = pen;
  ctx.save();
  ctx.translate(HEAD[0] + turn, HEAD[1] + 0.09);
  ctx.rotate(angle);
  ctx.scale(size, size);
  ctx.translate(-from[0], -from[1]);
  draw(new Pen(ctx, look, pixel * size));
  ctx.restore();
}

const playTrumpet: Act = (pen, player, size, roll) => {
  const glovePaint = pen.look.pale;
  const angle = roll < 0.4 ? 0.26 + roll * 0.4 : -0.2 - roll * 0.32;
  drawTorso(pen, player);
  const [cos, sin] = [Math.cos(angle) * size, Math.sin(angle) * size];
  const on = (x: number, y: number): Dot => [0.05 + x * cos - y * sin, HEAD[1] + 0.09 + x * sin + y * cos];
  const [near, far] = [on(0.34, 0.3), on(0.46, -0.16)];
  limb(pen, deep(pen.look, player.coat, 0.18), 0.125, [0.22, -0.53], [0.42, -0.4], [far[0] + 0.01, far[1] + 0.12]);
  drawHead(pen, player, 0.05, true);
  atLips(pen, 0.05, angle, size, [0, 0], (p) => trumpet(p, player.trim));
  glove(pen, far[0], far[1] + 0.02, glovePaint);
  limb(pen, player.coat, 0.135, [-0.2, -0.52], [-0.12, -0.24], [near[0] - 0.05, near[1] + 0.05]);
  glove(pen, near[0], near[1], glovePaint);
};

const playTrombone: Act = (pen, player, size, roll) => {
  const reach = 0.8 + roll * 0.4;
  const angle = roll < 0.5 ? 0.3 + roll * 0.24 : -0.14 - roll * 0.26;
  drawTorso(pen, player);
  const [cos, sin] = [Math.cos(angle) * size, Math.sin(angle) * size];
  const on = (x: number, y: number): Dot => [0.05 + x * cos - y * sin, HEAD[1] + 0.09 + x * sin + y * cos];
  const [grip, slide] = [on(0.14, 0.12), on(reach * 0.72, 0.1)];
  drawHead(pen, player, 0.05, true);
  limb(pen, player.coat, 0.13, [0.22, -0.53], [mix(0.3, slide[0], 0.45), mix(-0.3, slide[1], 0.3)], [slide[0] - 0.05, slide[1] + 0.05]);
  atLips(pen, 0.05, angle, size, [0, 0], (p) => trombone(p, reach));
  glove(pen, ...slide, pen.look.pale);
  limb(pen, player.coat, 0.135, [-0.2, -0.52], [-0.1, -0.3], [grip[0] - 0.04, grip[1] + 0.05]);
  glove(pen, ...grip, pen.look.pale);
};

const playFrenchHorn: Act = (pen, player, size) => {
  const { ctx, look, pixel } = pen;
  drawTorso(pen, player);
  limb(pen, player.coat, 0.135, [0.2, -0.52], [0.46, -0.34], [0.34, -0.18]);
  drawHead(pen, player, 0.02, true);
  ctx.save();
  ctx.translate(HEAD[0] + 0.02, HEAD[1] + 0.09);
  ctx.scale(size, size);
  ctx.translate(0.06, 0.52);
  frenchHorn(new Pen(ctx, look, pixel * size), player.trim);
  ctx.restore();
  limb(pen, player.coat, 0.135, [-0.2, -0.52], [-0.42, -0.26], [-0.22, -0.17]);
  glove(pen, -0.17, -0.2 * size, look.pale);
};

const playTuba: Act = (pen, player, size) => {
  const { ctx, look, pixel } = pen;
  drawTorso(pen, player);
  limb(pen, player.coat, 0.135, [0.2, -0.52], [0.42, -0.25], [0.26, -0.08]);
  drawHead(pen, player, 0.03, true);
  ctx.save();
  ctx.translate(HEAD[0] + 0.03, HEAD[1] + 0.09);
  ctx.scale(size, size);
  ctx.translate(-0.12, 0.5);
  tuba(new Pen(ctx, look, pixel * size), player.trim);
  ctx.restore();
  glove(pen, 0.03, -0.34 * size, look.pale);
  limb(pen, player.coat, 0.135, [-0.22, -0.52], [-0.5, -0.2], [-0.34, 0.06]);
  glove(pen, -0.28, 0.08, look.pale);
};

const playSousaphone: Act = (pen, player, size) => {
  const { look } = pen;
  const r = 0.4 * size;
  const w = 0.12 * size;
  // Up behind the shoulder and into the bell, over the head
  pipe(pen, through([[-0.36, -0.2], [-0.42, -0.62], [-0.32, -1.05], [-0.14, -1.24]]), w * 1.25);
  pipe(pen, bend(0, -0.24, 0.4, 0.42, Math.PI * 1.02, Math.PI * 1.98), w);
  drawTorso(pen, player);
  drawHead(pen, player, 0, true);
  openBell(pen, 0.02, HEAD[1] - 0.44 - r * 0.76, r);
  pipe(pen, bend(0, -0.24, 0.4, 0.42, 0, Math.PI, 24), w);
  pipe(pen, through([[0.4, -0.3], [0.4, -0.58], [0.26, -0.72], [0.1, -0.73]]), w * 0.55);
  pipe(pen, through([[-0.2, 0.0], [-0.12, -0.16], [0.02, -0.12], [0.0, 0.02], [0.16, 0.04], [0.2, -0.08]]), w * 0.55);
  ferrule(pen, 0.4, -0.28, Math.PI / 2, w);
  ferrule(pen, -0.4, -0.24, Math.PI / 2, w);
  valves(pen, -0.1, -0.24, -0.02, 0.09, 0.075, player.trim);
  mouthpiece(pen, 0.02, HEAD[1] + 0.09, 0.1);
  limb(pen, player.coat, 0.135, [-0.24, -0.5], [-0.46, -0.28], [-0.16, -0.3]);
  glove(pen, -0.08, -0.31, look.pale);
  limb(pen, player.coat, 0.135, [0.24, -0.5], [0.5, -0.36], [0.36, -0.12]);
  glove(pen, 0.33, -0.08, look.pale);
};

const playDrum: Act = (pen, player, size, roll) => {
  const { ctx, look } = pen;
  const r = 0.43 * size;
  drawTorso(pen, player);
  drawHead(pen, player, 0, false);
  ctx.save();
  ctx.translate(0, -0.08);
  pen.ball(player.plume, 0.07, 0.015, r, r, 0, 0.045);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU;
    pen.line(look.gold, 0.03, [Math.cos(a) * r * 0.98, Math.sin(a) * r * 0.98], [Math.cos(a) * r + 0.07, Math.sin(a) * r + 0.015]);
  }
  pen.ball(player.trim, 0, 0, r, r, 0, 0.045);
  pen.ball(look.pale, 0, 0, r * 0.88, r * 0.88, 0, 0.026);
  pen.arc(lerpColor(look.pale, look.ink, 0.14), 0.02, 0, 0, r * 0.8, 0.05 * Math.PI, 0.5 * Math.PI);
  // Painted star in a ring
  pen.arc(player.coat, 0.03, 0, 0, r * 0.62, 0, TAU);
  pen.facet(player.coat, ...Array.from({ length: 10 }, (_, i) => [Math.sin((i / 10) * TAU) * r * (i % 2 ? 0.22 : 0.54), -Math.cos((i / 10) * TAU) * r * (i % 2 ? 0.22 : 0.54)] as const));
  pen.disc(player.plume, 0, 0, r * 0.12);
  ctx.restore();
  for (const side of [-1, 1]) {
    const up = side > 0 === roll > 0.5 ? 0.2 : 0;
    const hand: Dot = [side * 0.47, -0.36 - up];
    limb(pen, player.coat, 0.135, [side * 0.22, -0.52], [side * 0.46, -0.6 + up * 0.6], hand);
    const tip: Dot = [side * 0.3, -0.12 - up * 1.4];
    pen.line(deep(look, look.gold, 0.7), 0.055, hand, tip);
    pen.line(look.gold, 0.028, hand, tip);
    pen.ball(look.pale, ...tip, 0.07, 0.065, 0, 0.034);
    glove(pen, ...hand, look.pale);
  }
};

const ACTS: readonly Act[] = [playSousaphone, playTrumpet, playFrenchHorn, playTrombone, playDrum, playTuba, playTrumpet];

/** A horn on its own, about (0, 0) */
const HORNS: readonly ((pen: Pen, button: string) => void)[] = [
  (pen, button) => {
    pen.ctx.translate(-0.58, -0.1);
    trumpet(pen, button);
  },
  frenchHorn,
  (pen, button) => {
    pen.ctx.translate(0.05, 0.22);
    tuba(pen, button);
  },
  (pen) => {
    pen.ctx.translate(-0.4, 0);
    trombone(pen, 0.95);
  },
];

function drawNote(pen: Pen, color: string, kind: number) {
  const heads: readonly Dot[] = kind % 2 ? [[-0.24, 0.32], [0.3, 0.22]] : [[-0.1, 0.32]];
  for (const [x, y] of heads) {
    pen.disc(color, x, y, 0.17, 0.125, -0.35);
    pen.line(color, 0.075, [x + 0.14, y - 0.04], [x + 0.14, y - 0.72]);
  }
  if (kind % 2) pen.line(color, 0.14, [-0.1, -0.38], [0.44, -0.48]);
  else pen.curve(color, 0.09, [0.04, -0.4], [0.1, -0.24], [0.34, -0.2], [0.26, 0.04]);
}

// scheme-mode: semantic — brass from the most golden colour, one uniform colour per row, hall from the background
export const brassBandHorns: PatternGenerator = {
  name: 'brass-band-horns',
  displayName: 'Brass Band Horns',
  description:
    'A brass band in braided coats and plumed hats blows with full cheeks: trumpets, tubas, French horns, trombones and huge sousaphones with loops of shining pipe, valves and wide mirroring bells, kept in step by a big bass drum. Marching band, parade, music.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hornSize = getParam(options, paramDefs, 'hornSize');
    const players = getParam(options, paramDefs, 'players');
    const shine = getParam(options, paramDefs, 'shine');
    const unit = Math.min(width, height) / getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
    const single = strong.length === 0 || (strong.length === 1 && fgColors.length === 1);
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const brights = single ? [0.14, 0.5, 0.32].map((by) => lerpColor(ink, pale, night ? by + 0.1 : by)) : strong;
    const warm = hasWarmth(fgColors) && !single;
    const gold = single ? lerpColor(ink, pale, 0.72) : nearestHue(brights, 45);
    const look: Look = {
      bg,
      ink,
      pale,
      gold,
      brights,
      metal: {
        dark: lerpColor(gold, ink, 0.3 + shine * 0.36),
        low: lerpColor(gold, ink, 0.12 + shine * 0.2),
        base: gold,
        high: lerpColor(gold, pale, 0.2 + shine * 0.72),
        line: lerpColor(gold, ink, 0.82),
      },
    };
    const cloth = withoutColor(brights, gold);
    const skins = warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86'] : [0.88, 0.68, 0.78].map((by) => lerpColor(ink, pale, by));
    const hairs = warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#a8622f'] : [0.08, 0.26, 0.02].map((by) => lerpColor(ink, pale, by));
    const place = forkPlaces(rand);
    const [shiftX, shiftY, firstAct, firstColour, step] = rolls(place(0), 5);
    const stride = 2 + Math.floor(step * 3);
    const visible = pictureTest({ width, height }, { unit });

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const boxed = (x: number, y: number, size: number, turn: number, mirror: boolean, draw: (pen: Pen) => void) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(mirror ? -size : size, size);
      ctx.rotate(turn);
      draw(new Pen(ctx, look, size * unit));
      ctx.restore();
    };

    const [rows, cols] = [Math.ceil(halfY / ROW) + 2, Math.ceil(halfX / COL) + 2];
    for (let row = -rows; row <= rows; row++) {
      const base = (row + shiftY * 0.6 + 0.35) * ROW;
      if (base - 1 > halfY || base + ROW < -halfY) continue;
      const coat = cloth[mod(row + Math.floor(firstColour * 7), cloth.length)];
      // The next step of the bandstand: a rail with pleated fans of cloth hanging from it
      const rail = base - ROW + 0.105;
      const wall = lerpColor(bg, coat, night ? 0.17 + mod(row, 2) * 0.07 : 0.14 + mod(row, 2) * 0.09);
      ctx.fillStyle = wall;
      ctx.fillRect(-halfX, rail, halfX * 2, halfY - rail + 1);
      const swag = COL / 2;
      const r = swag * 0.485;
      const [first, second] = [lerpColor(coat, bg, 0.2), lerpColor(pick(withoutColor(cloth, coat), mod(firstColour * 7 + row * 0.37, 1)), bg, 0.2)];
      for (let i = Math.floor(-halfX / swag) - 1; i * swag < halfX + swag; i++) {
        const x = (i + shiftX) * swag;
        for (const [size, tint] of [[1, first], [0.74, lerpColor(pale, bg, night ? 0.35 : 0.1)], [0.5, second], [0.2, lerpColor(gold, bg, 0.15)]] as const) {
          ctx.fillStyle = tint;
          ctx.beginPath();
          ctx.arc(x, rail, r * size, 0, Math.PI);
          ctx.fill();
        }
        ctx.strokeStyle = withAlpha(ink, 0.2);
        ctx.lineWidth = Math.max(0.004, 0.8 / unit);
        ctx.beginPath();
        for (let k = 1; k < 9; k++) {
          ctx.moveTo(x + Math.cos((k / 9) * Math.PI) * r * 0.2, rail + Math.sin((k / 9) * Math.PI) * r * 0.2);
          ctx.lineTo(x + Math.cos((k / 9) * Math.PI) * r, rail + Math.sin((k / 9) * Math.PI) * r);
        }
        ctx.stroke();
      }
      ctx.fillStyle = lerpColor(gold, ink, 0.62);
      ctx.fillRect(-halfX, rail - 0.021, halfX * 2, 0.042);
      ctx.fillStyle = lerpColor(gold, bg, 0.15);
      ctx.fillRect(-halfX, rail - 0.015, halfX * 2, 0.03);
      ctx.fillStyle = lerpColor(gold, pale, 0.6);
      ctx.fillRect(-halfX, rail - 0.009, halfX * 2, 0.007);

      const band: { order: number; draw: () => void }[] = [];
      for (let i = -cols; i <= cols; i++) {
        const [dx, dy, chance, flip, roll, skin, hair, plume, face, tilt] = rolls(place(1, row, i), 10);
        const x = (i + shiftX + mod(row, 2) * 0.5 + (dx - 0.5) * 0.08) * COL;
        const y = base + (dy - 0.5) * 0.035;
        if (!visible(x, y - 0.32, 0.72)) continue;
        const act = mod(Math.floor(firstAct * 7) + i * stride + row * 3, 7);
        const solo = chance > players;
        const plumes = withoutColor([...brights, pale], coat);
        const player: Player = {
          coat,
          trim: contrastingColor(coat, [gold, pale, ink], 1.35),
          hat: face < 0.5 ? deep(look, coat, 0.35) : contrastingColor(coat, [pick(withoutColor(cloth, coat), plume), ink], 1.2),
          plume: pick(plumes, plume),
          skin: pick(skins, skin),
          hair: pick(hairs, hair),
          kind: Math.floor(face * 12),
        };
        const mirror = flip < 0.5;
        const long = act === 3;
        band.push({
          order: solo ? 2 : long ? 3 : act === 0 ? 0 : 1,
          draw: () => {
            if (solo) {
              boxed(x, y - 0.24, 0.6 * hornSize, (tilt - 0.5) * 0.9 - (act % 4 === 3 ? 0.5 : 0.15), mirror, (pen) => HORNS[act % HORNS.length](pen, player.trim));
              return;
            }
            boxed(x, y, TALL * (0.96 + tilt * 0.08), 0, mirror, (pen) => ACTS[act](pen, player, hornSize, roll));
          },
        });
        // Notes in the air between two players
        for (let k = 0; k < 2; k++) {
          const [a, b, c, d, e] = rolls(place(2, row, i, k), 5);
          const [nx, ny] = [x + COL * (0.5 + (a - 0.5) * 0.3), y - 0.42 - b * 0.12];
          const size = 0.055 + c * 0.04;
          band.push({ order: -1, draw: () => boxed(nx, ny, size, (e - 0.5) * 0.7, false, (pen) => drawNote(pen, pick(withoutColor([...brights, ink], coat), d), k + Math.floor(e * 4))) });
        }
      }
      band.sort((a, b) => a.order - b.order);
      for (const { draw } of band) draw();
      // Sparkles on the brass
      for (let i = -cols; i <= cols; i++) {
        const [a, b, c, chance] = rolls(place(3, row, i), 4);
        const r = 0.02 + c * 0.022;
        if (chance > shine * 0.9 || r * unit < 5) continue;
        const [x, y] = [(i + shiftX + a) * COL, base - 0.12 - b * 0.42];
        ctx.fillStyle = pale;
        ctx.beginPath();
        for (let k = 0; k < 8; k++) ctx.lineTo(x + Math.cos((k / 8) * TAU) * (k % 2 ? r * 0.22 : r), y + Math.sin((k / 8) * TAU) * (k % 2 ? r * 0.22 : r));
        ctx.fill();
      }
    }
    ctx.restore();
  },
};
